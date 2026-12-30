/**
 * 插件 iframe ↔ 宿主通信桥
 *
 * 协议（window.postMessage）：
 *   iframe → 宿主: { type: "tf_plugin_action", action, params }
 *   宿主 → iframe: { type: "tf_plugin_state", state, actions, response }
 *
 * 兜底：宿主未监听时（本地直接打开 game.html 调试），
 *       走本地模拟模式，游戏仍可玩（演示用随机数推进）。
 */
import type { GameState, HandleResult } from "./types";
import { normalizeHostState, logStateHealth } from "./normalizeState";

export type SendAction = (action: string, params?: Record<string, unknown>) => void;

interface HostState {
  state: GameState;
  actions?: string[];
  response?: string;
}

let hostReady = false;

/** 当前是否处于 --conn 拟真模式（true = 真实宿主模式，不走 dispatchEvent 兜底） */
function isConnMode(): boolean {
  // ★ 独立预览（地图编辑器 window.open ?__standalone=1）：强制 standalone，
  //   即便 dev-host 启动注入了 __CONN__="1" / VITE_CONN=1 也忽略——
  //   否则 sendTick 会走 window.parent.postMessage 抛 DataCloneError（每帧刷屏）。
  try {
    if (typeof location !== "undefined" && /[?&]__standalone(=1)?(&|$)/.test(location.search)) return false;
  } catch { /* ignore */ }
  try {
    const v = (import.meta as any).env?.VITE_CONN;
    if (v && v !== "0" && v !== "false" && v !== "") return true;
  } catch { /* ignore */ }
  try {
    if (typeof __CONN__ !== "undefined" && __CONN__ && __CONN__ !== "0" && __CONN__ !== "false") return true;
  } catch { /* ignore */ }
  return false;
}

/**
 * ★ P2 协议分流（2026-11-01，网络通信机制 v2 §4）：
 *   宿主按 manifest.contributes.minigame.interaction 把协议形态拼进 iframe src：
 *     ?interaction=turn-based → 回合/指令型：**不发 tick**，只在玩家出招时发 action
 *     （缺省或 realtime）      → 实时动作型：保持 10Hz tick（+ O1-O4 优化）
 *   插件端读 location.search 判定；判定结果缓存，避免每帧读 URL。
 */
let interactionModeCache: string | null = null;

export function interactionMode(): string {
  if (interactionModeCache !== null) return interactionModeCache;
  let v = "realtime";
  try {
    if (typeof location !== "undefined" && location.search) {
      const m = /[?&]interaction=([^&]+)/.exec(location.search);
      if (m && m[1]) v = decodeURIComponent(m[1]);
    }
  } catch { /* ignore */ }
  interactionModeCache = v || "realtime";
  return interactionModeCache;
}

/** 是否回合/指令型（不发 tick） */
export function isTurnBased(): boolean {
  return interactionMode() === "turn-based";
}

export function sendToHost(action: string, params: Record<string, unknown> = {}): void {
  postSafely({ type: "tf_plugin_action", action, params });
}

/**
 * ★ 深拷贝成"可结构化克隆"的纯对象。
 *
 * 为什么需要：Vue 的响应式对象是 Proxy，而 **Proxy 不能被 postMessage 结构化克隆**
 * （DataCloneError: #<Object> could not be cloned）。一旦 payload 里混进 Proxy
 * （例如 ref 里的对象、`state.entities` 的嵌套字段被 `{...e}` 带出），postMessage 会抛错，
 * 旧代码在 catch 里只打了条 warn —— 整条 tick 被静默丢弃，表现为：
 *   宿主收不到 tick → 宿主侧 AI / 特效 life 衰减全停 →「野怪不动、技能特效留在原地不消失」。
 * 只在 postMessage 失败时降级调用一次，正常路径零开销。
 */
export function toCloneable(value: any, depth = 0): any {
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return undefined;
  if (Array.isArray(value)) return value.map((v) => toCloneable(v, depth + 1));
  if (value instanceof Uint8Array || value instanceof Date) return value; // 结构化克隆原生支持
  const out: Record<string, any> = {};
  for (const k of Object.keys(value)) out[k] = toCloneable((value as any)[k], depth + 1);
  return out;
}

/**
 * 统一的 iframe → 宿主投递：standalone 走同窗口 dispatchEvent（不克隆），
 * --conn/真实宿主走 postMessage；后者失败时用 toCloneable 深拷贝重试一次。
 */
function postSafely(msg: Record<string, unknown>): void {
  try {
    // ★ standalone（无父窗口且非 --conn）：postMessage 只会投递给当前窗口，
    //   与 dispatchEvent 兜底重复投递同一条消息（mockHost/宿主收到两份，
    //   有状态命令如卖出/排序可能被重复执行）——此处二者取其一，只走 dispatchEvent。
    if (!isConnMode() && window.parent === window) {
      window.dispatchEvent(new MessageEvent("message", { data: msg }));
      return;
    }
    window.parent.postMessage(msg, "*");
  } catch (err) {
    try {
      const plain = { ...msg, params: toCloneable((msg as any).params ?? {}) };
      window.parent.postMessage(plain, "*");
      console.warn(
        "[bridge] 载荷含不可克隆值（多为 Vue 响应式 Proxy），已深拷贝后重发：",
        (msg as any).action,
      );
    } catch (err2) {
      console.warn("[bridge] postMessage 失败（深拷贝后仍不可克隆）：", (msg as any).action, err, err2);
    }
  }
}

/**
 * 实时推进：iframe 与后端不同源（iframe 在 :60002，宿主页面在 :5173），
 * 且拿不到宿主 JWT，所以不能直接 fetch /plugin/tick，
 * 必须让宿主代发：iframe → postMessage → 宿主 → HTTP → 回推新状态。
 *
 * 兜底：standalone 模式（window.parent === window 且非 --conn）下 postMessage 不会触发自己的
 * message 事件；同时 dispatchEvent 把消息投递给同窗口的 mockHost，避免 start action 永远到不了。
 * --conn 模式：宿主必须在另一个窗口（iframe 包装），绝对不能 dispatchEvent 自消费（否则会和宿主竞争）。
 */
export function sendTick(action: string, params: Record<string, unknown> = {}): void {
  // ★ 调试提示：tick 是每帧高频消息，console.log 会刷屏；只对非 tick 动作打日志
  if (action !== "tick") console.log("[bridge] sendTick →", action, "params keys =", params ? Object.keys(params) : []);
  // ★ 投递统一走 postSafely：payload 里混入 Vue 响应式 Proxy 时（曾导致"点击寻路后
  //   宿主收不到 tick → 野怪不动 / 特效不消失"），会深拷贝成纯对象自动重试一次。
  postSafely({ type: "tf_plugin_tick", action, params });
}

/* ══════════════════════════════════════════════════════════════
   ★ 网络延迟（RTT）测量 —— 血条旁显示（2026-12-20 用户要求）
   ══════════════════════════════════════════════════════════════
   原理：**专用 ping**，一发一收 → 真实往返 RTT。
   ★ 为什么不能用 tick 测：宿主回推频率与客户端发 tick 的频率**不对应**
     （dev-host 是 50ms 服务器定时器驱动，客户端可能 60fps 发 tick）→
     按 FIFO 配对必然算出虚高的时延（实测永远超阈值 → 永远显示「—」）。
   流程：sendNetPing() 发 `sys_net_ping{id}` → 宿主回执 `pong:<id>`
        → 回执到达时 now − 发出时刻 = RTT → 通知订阅者。
*/
let pingSeq = 0;
/** 在途 ping：id → 发出时刻 */
const inflightPings = new Map<string, number>();
/** 最近 8 个 RTT 样本（显示取最小值，见 settleNetLatency 注释） */
const rttSamples: number[] = [];
let lastRttMs = -1;
const rttListeners = new Set<(v: number) => void>();

/** 发送一次 ping（宿主零状态改动，几微秒回执） */
export function sendNetPing(): void {
  const id = `p${Date.now().toString(36)}${(pingSeq++).toString(36)}`;
  inflightPings.set(id, Date.now());
  // 在途的 ping 超过 10 个说明回执丢了（后端没实现这个 action）→ 清空，避免无限增长
  if (inflightPings.size > 10) {
    const oldest = inflightPings.keys().next().value;
    if (oldest) inflightPings.delete(oldest);
  }
  try {
    postSafely({ type: "tf_plugin_tick", action: "sys_net_ping", params: { id } });
  } catch { /* ignore */ }
}

/** 当前网络延迟（毫秒）；-1 = 尚未测到 */
export function getNetLatencyMs(): number {
  return lastRttMs;
}

/* ══════════════════════════════════════════════════════════════
   ★ 动作队列「积压」指标（2026-12-20 用户要求：延迟旁边显示积压）
   ══════════════════════════════════════════════════════════════
   宿主/桩在回推状态时带上顶层 __rt：
     · waitMs = 本次动作入队 → 开始执行的等待时长（积压造成的排序等待）
     · execMs = 开始执行 → 完成的执行时长
     · depth  = 执行时队列里还排着几个（积压数量）
   占比 = waitMs / (waitMs + execMs) → 「这次操作有多少时间花在排队上」。 */
export interface RtMetrics { waitMs: number; execMs: number; depth: number; }
let lastRt: RtMetrics = { waitMs: 0, execMs: 0, depth: 0 };
/** ★ 排队等待的滑窗（8 个样本）：显示取**最大值** ——
 *   waitMs 是瞬时值（这次动作排了多久），队列一空就掉到 0 → 数字会闪。
 *   积压是「刚刚堵过」的状态，取窗口最大值更能代表积压严重程度。 */
const rtWaitSamples: number[] = [];
const rtListeners = new Set<(v: RtMetrics) => void>();

/** 当前积压指标 */
export function getRtMetrics(): RtMetrics {
  return lastRt;
}

/** 订阅积压指标变化（返回取消函数） */
export function onRtMetrics(cb: (v: RtMetrics) => void): () => void {
  rtListeners.add(cb);
  return () => rtListeners.delete(cb);
}

/** 订阅延迟变化（返回取消函数） */
export function onNetLatency(cb: (v: number) => void): () => void {
  rttListeners.add(cb);
  return () => rttListeners.delete(cb);
}

/** 回执里匹配 ping → 算出 RTT（内部用） */
function settleNetLatency(response: string): void {
  const resp = String(response || "");
  if (!resp.startsWith("pong:")) return;
  const id = resp.slice(5);
  const t0 = inflightPings.get(id);
  if (t0 == null) return;
  inflightPings.delete(id);
  const rtt = Date.now() - t0;
  if (rtt < 0 || rtt > 30000) return;
  // ★ 取**窗口最小值**而不是平均/最新：
  //   宿主动作队列繁忙时，回执会被排队拖慢（实测 dev-host 队列积压时一次 ping 达 7 秒），
  //   那属于「宿主忙」而不是「网络慢」→ 用最小值代表「网络能跑多快」更贴近玩家关心的事。
  //   窗口 8 个样本，最旧的丢掉。
  rttSamples.push(rtt);
  if (rttSamples.length > 8) rttSamples.shift();
  const min = Math.min(...rttSamples);
  lastRttMs = min;
  for (const cb of rttListeners) {
    try { cb(lastRttMs); } catch { /* ignore */ }
  }
}

let loadedNotifyTimer: number | null = null;

export function notifyLoaded(): void {
  try {
    const msg = { type: "tf_plugin_loaded" };
    // ★ 竞态兜底：dev-host / 宿主的 message listener 可能比 iframe 更晚注册，
    //   首条 tf_plugin_loaded 会被静默丢弃（log 一直空、选人页永远不出现）。
    //   在收到首条宿主回包（hostReady）之前，每 500ms 重发一次，最多 40 次（20 秒）。
    if (loadedNotifyTimer !== null) return;
    let attempts = 0;
    const send = () => {
      if (hostReady || attempts >= 40) {
        if (loadedNotifyTimer !== null) {
          window.clearInterval(loadedNotifyTimer);
          loadedNotifyTimer = null;
        }
        return;
      }
      attempts++;
      if (!isConnMode() && window.parent === window) {
        window.dispatchEvent(new MessageEvent("message", { data: msg }));
        return;
      }
      window.parent.postMessage(msg, "*");
    };
    send();
    loadedNotifyTimer = window.setInterval(send, 500);
  } catch {
    /* ignore */
  }
}

/**
 * ★ 2026-12-10 宿主回执序号。
 *
 * 为什么需要：回执（response）只在宿主推送的**那一瞬间**存在——下一个 tick 的
 * 推送就会把它清空（dev-host `post(lastState)` 置空；真宿主同理）。前端若靠
 * 轮询 `state.response` 文本变化来判定「收到回执了」，就有两个坑：
 *   ① 回执存在的时间窗（约一个 tick 周期）短于轮询间隔 → 直接漏收；
 *   ② 连续两条命令回执文案完全相同（如连打两辆车都回「支付 20 金」）→
 *      文本前后相等，永远等不到「变化」。
 * 实测：连打两辆车，第二次宿主已扣款但前端判为「支付失败（宿主无回执）」，
 *      金币扣了、车没进车库。
 *
 * 修法：在**推送入口**（这里，每条推送必计一次）给非空回执累一个单调递增的
 * 序号；调用方记录「发送时的序号」，等到序号变大即说明收到了新回执，
 * 与文案是否相同无关，也不怕错过那瞬间的值。
 */
let hostResponseSeq = 0;
/** 当前宿主回执序号（每收到一次非空 response 的推送 +1） */
export function getHostResponseSeq(): number {
  return hostResponseSeq;
}
/** 最近一次回执文本（配合 getHostResponseSeq 使用） */
let lastHostResponse = "";
export function getLastHostResponse(): string {
  return lastHostResponse;
}

/**
 * ★ 2026-12-30 回执归属：宿主每条回执都带请求自带的 opId（写在下发 state.__respOpId，
 * 与 response 在同一次推送里到达）。这里按到达顺序记一条短流水，等待方按自己的 opId 取回执——
 * 「下一条回执」不一定是自己的（HUD 延迟 ping 每 2s 一条且插队、敌方托管的 mob_intent 等）。
 */
const hostResponseLog: Array<{ op: string; text: string }> = [];
const HOST_RESPONSE_LOG_MAX = 12;
let sawRespOp = false;
/** 取指定 opId 的回执文本（流水里没有 → null） */
export function findHostResponse(opId: string): string | null {
  for (let i = hostResponseLog.length - 1; i >= 0; i--) {
    if (hostResponseLog[i].op === opId) return hostResponseLog[i].text;
  }
  return null;
}
/** 宿主是否已经按 opId 回执过（= 支持归属；老宿主/桩不带 → 调用方沿用老口径） */
export function hostEchoesRespOp(): boolean {
  return sawRespOp;
}

/**
 * ★ 2026-12-08：groupResult 回包归档（reqId → 结果）。
 *   宿主的 state.groupResult 只有**一个槽位**，弹幕/剧情/fresh 三条链并发时
 *   互相覆盖 → 等待方按 reqId 匹配不上 → 链静默失败（用户看到「弹幕时有时无」）。
 *   在 onHostState 入口归档每一条收到的 groupResult，等待方优先查归档。
 */
export const groupResultArchive = new Map<string, any>();

export function onHostState(handler: (data: HostState) => void): () => void {
  const listener = (event: MessageEvent) => {
    const d = event?.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "tf_plugin_state" && d.state) {
      hostReady = true;
      // ★ 网络延迟：ping 回执匹配（pong:<id>）→ 算出往返 RTT（血条旁显示）
      settleNetLatency(typeof d.response === "string" ? d.response : "");
      // ★ 动作队列积压指标（waitMs / execMs / depth）→ HUD 延迟旁显示
      const rt = (d as any).__rt;
      if (rt && typeof rt === "object") {
        const wait = Math.max(0, Math.round(Number(rt.waitMs) || 0));
        rtWaitSamples.push(wait);
        if (rtWaitSamples.length > 8) rtWaitSamples.shift();
        lastRt = {
          // 滑窗最大值（别让数字在 0 ↔ 5s 之间乱跳）
          waitMs: Math.max(...rtWaitSamples),
          execMs: Math.max(0, Math.round(Number(rt.execMs) || 0)),
          // ★ 深度扣掉「自己这一条」：队列里只有它 = 没积压
          depth: Math.max(0, Math.round(Number(rt.depth) || 0) - 1),
        };
        for (const cb of rtListeners) {
          try { cb(lastRt); } catch { /* ignore */ }
        }
      }
      // ★ 2026-12-08：groupResult 回包按 reqId 归档（宿主只有一个槽位）。
      //   弹幕链/剧情链/fresh 链并发时互相覆盖同一个 state.groupResult →
      //   等待方按 reqId 匹配失败 → 链静默失败（表现为「弹幕时有时无」）。
      //   在状态入口先把每条 groupResult 按 reqId 存下来，等待方查归档即可命中。
      const gr = (d.state as any)?.groupResult;
      if (gr && typeof gr === "object" && String((gr as any).reqId || "")) {
        groupResultArchive.set(String((gr as any).reqId), gr);
        if (groupResultArchive.size > 64) {
          const firstKey = groupResultArchive.keys().next().value;
          if (firstKey) groupResultArchive.delete(firstKey);
        }
      }
      // ★ 字段补齐（2026-10-21）：宿主下发的 state 可能缺 entities 等数组字段
      //   （编排路径 / 旧存档 / phase=select 精简态），App.vue 裸数组访问会抛
      //   "Cannot read properties of undefined (reading 'find')"。
      //   在 state 唯一入口统一补齐，并打字段体检日志（patched 非空=宿主缺字段）。
      const norm = normalizeHostState(d.state);
      logStateHealth(norm.state, norm.patched);
      // ★ 响应修复：宿主 postMessage 把 response 放在顶层 message 上（toonflow-game-web ScenePlay.vue:1647
      //   / vite.config.ts:311），state.value 收不到 → App.vue 行 501 的 watch(() => state.value?.response)
      //   永远拿不到值 → sysNotice 永远显示前端自己设的"正在刷新货源…"而看不到插件 response。
      //   把顶层 response 镜像到 state.response 上，watch 即能命中。
      const data: HostState = {
        state: typeof d.response === "string" && d.response
          ? { ...(norm.state as any), response: d.response }
          : norm.state,
        actions: d.actions,
        response: d.response,
      };
      // ★ 2026-12-10：回执序号累加（推送入口，每条推送必计一次）。
      //   调用方用「发送时的序号」比对，判定收到新回执——不依赖回执文本，
      //   也不依赖那瞬间的值还在不在 state 里（下一个 tick 就被清空）。
      if (typeof d.response === "string" && d.response) {
        hostResponseSeq++;
        lastHostResponse = d.response;
        // ★ 2026-12-30 回执归属流水：这条回执是哪个 opId 的（宿主不带 → 空串）
        const rop = String((d.state as any)?.__respOpId || (d as any).__respOpId || "");
        if (rop) sawRespOp = true;
        hostResponseLog.push({ op: rop, text: d.response });
        if (hostResponseLog.length > HOST_RESPONSE_LOG_MAX) hostResponseLog.shift();
      }
      // ★★ 2026-12-21：插件处理宿主态时抛异常不能让整条消息"静默蒸发"——
      //   异常会中断后续监听器（宿主推的下一帧状态也就丢了），且控制台看不到堆栈。
      //   这里兜住并打印：等价于"整帧丢弃但可见"。
      try {
        handler(data);
      } catch (e) {
        console.error("[bridge] onHostState handler 抛异常：", e);
      }
    }
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}

export function isHostReady(): boolean {
  return hostReady;
}

/**
 * ★ game.md 对话功能：向宿主发送聊天台词，同步到 Toonflow-game-web 聊天框。
 * 宿主接收后写入 web 聊天记录（插件侧只负责渲染到聊天面板）。
 * 消息结构兼容 toonflow-game-app 的 chat-message 消费格式。
 */
export function sendChat(speaker: string, text: string, avatar?: string): void {
  try {
    if (!isConnMode() && window.parent === window) {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "tf_plugin_chat", speaker, text, avatar } }));
      return;
    }
    window.parent.postMessage({ type: "tf_plugin_chat", speaker, text, avatar }, "*");
  } catch {
    /* ignore */
  }
}
