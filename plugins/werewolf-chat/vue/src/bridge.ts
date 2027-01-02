/**
 * iframe ↔ 宿主（Toonflow-game）消息桥。
 *
 *   插件 → 宿主：tf_plugin_loaded / tf_plugin_tick / tf_plugin_action(done|abort)
 *   宿主 → 插件：{ type:"tf_plugin_state", state, actions, response, __rt? }
 *                { type:"tf_plugin_tick_halted", reason }
 *
 * 没有宿主时有两种兜底：
 *   ?demo=lobby|table|ask|night|result  → 静态假状态，只用来对版式 / 截图
 *   无参数                              → 直接把 entry.js 当后端跑，能真打一整局（npm run debug）
 */
import type { GameState } from "./types";
import { buildMockState, mockReduce, type MockKind } from "./mockHost";
import { localBoot, localSend } from "./localEngine";
import { fetchConnMapset, storyFromKey } from "./connMapset";

const inHost = typeof window !== "undefined" && window.parent && window.parent !== window;

export function hasHost(): boolean {
  return inHost;
}

const stateListeners = new Set<(s: GameState) => void>();
let mock: GameState | null = null;

function demoKind(): MockKind | "" {
  if (typeof location === "undefined") return "";
  const m = location.search.match(/demo=([a-z]+)/);
  return m ? (m[1] as MockKind) : "";
}

function broadcast(s: any): void {
  if (s) stateListeners.forEach((cb) => cb(s as GameState));
}

export function onHostState(cb: (s: GameState) => void): () => void {
  stateListeners.add(cb);
  return () => stateListeners.delete(cb);
}

/**
 * postMessage 只能传可结构化克隆的数据：Vue 的 reactive/ref 是 Proxy，
 * 直接把 `cast`、`options` 这类对象塞进 payload 会抛
 * 「could not be cloned」，宿主永远等不到 tick（表现就是点了「开始发牌」
 * 一直停在「发牌中…」）。所以发之前先过一遍 JSON 去 Proxy。
 */
function plain<T>(v: T): T {
  try {
    return JSON.parse(JSON.stringify(v)) as T;
  } catch {
    return v;
  }
}

function postSafely(payload: Record<string, unknown>): void {
  if (!inHost) return;
  try {
    window.parent.postMessage(plain(payload), "*");
  } catch (err) {
    console.error("[werewolf] postMessage 失败", err);
  }
}

/** 告诉宿主「我监听好了」，宿主会立刻补推一次当前状态 */
export function notifyLoaded(): void {
  postSafely({ type: "tf_plugin_loaded" });
}

/** 发一条动作：宿主代发 /plugin/tick 并把新状态推回来；本地模式直接调引擎 */
export function sendAction(action: string, params: Record<string, unknown> = {}): void {
  if (!inHost) {
    if (demoKind()) {
      mock = mockReduce(mock, action, params);
      broadcast(mock);
      return;
    }
    void localSend(action, params)
      .then((r) => broadcast(r && r.state))
      .catch((e) => console.error("[werewolf] 本地引擎报错", e));
    return;
  }
  postSafely({ type: "tf_plugin_tick", action, params });
}

/** 退出小游戏（宿主把它当 #退出 处理） */
export function requestExit(): void {
  if (!inHost) return;
  postSafely({ type: "tf_plugin_action", kind: "abort" });
}

/** 让面板铺满（宿主的 fullscreen 面板） */
export function requestFullscreen(fullscreen: boolean): void {
  postSafely({ type: "tf_plugin_fullscreen", fullscreen });
}

/** 把台词同步到宿主聊天框（可选能力，默认不用，避免刷屏） */
export function echoToChat(speaker: string, text: string, avatar?: string): void {
  if (!inHost) return;
  postSafely({ type: "tf_plugin_chat", speaker, text, avatar });
}

/* ───────────── 后端语音：请宿主用自己的语音模型合成 ─────────────
 * iframe → {type:"tf_plugin_tts", reqId, text, style:"judge|narr|role"}
 * 宿主   → {type:"tf_plugin_tts_result", reqId, ok, audioUrl, error}
 * 宿主没实现 / 超时 / 合成失败 → 调用方回落到浏览器朗读，不阻断对局。
 */
const pendingTts = new Map<string, { resolve: (r: HostTtsResult) => void; timer: number }>();

export interface HostTtsResult {
  ok: boolean;
  url?: string;
  error?: string;
}

export function hostTts(text: string, style: string, timeout = 6000): Promise<HostTtsResult> {
  if (!inHost) return Promise.resolve({ ok: false, error: "no-host" });
  const reqId = `ww_tts_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingTts.delete(reqId);
      resolve({ ok: false, error: "timeout" });
    }, timeout);
    pendingTts.set(reqId, { resolve, timer });
    postSafely({ type: "tf_plugin_tts", reqId, text, style });
  });
}

/* ───────────── 语音输入：请宿主用自己的语音模型识别 ─────────────
 * iframe → {type:"tf_plugin_asr", reqId, audio:"data:audio/webm;base64,…", lang}
 * 宿主   → {type:"tf_plugin_asr_result", reqId, ok, text, error}
 * 宿主没实现 / 超时 / 识别失败 → 调用方回落到浏览器实时识别，不阻断对局。
 */
const pendingAsr = new Map<string, { resolve: (r: HostAsrResult) => void; timer: number }>();

export interface HostAsrResult {
  ok: boolean;
  text?: string;
  error?: string;
}

export function hostAsr(audioDataUrl: string, lang = "zh", timeout = 60000): Promise<HostAsrResult> {
  if (!inHost) return Promise.resolve({ ok: false, error: "no-host" });
  const reqId = `ww_asr_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingAsr.delete(reqId);
      resolve({ ok: false, error: "timeout" });
    }, timeout);
    pendingAsr.set(reqId, { resolve, timer });
    postSafely({ type: "tf_plugin_asr", reqId, audio: audioDataUrl, lang });
  });
}

/* ───────────── 插件会话数据（t_plugin_session_data） ─────────────
 * 地图集存在这里（map_visual:<故事>）。宿主代发 /plugin/data：
 *   iframe → {type:"tf_plugin_data", reqId, op, dataKey, scope}
 *   宿主   → {type:"tf_plugin_data_result", reqId, ok, value}
 * 本地引擎 / demo 模式没有宿主 → 回落到 localStorage（放一份 mapset json 就能预览画风）。
 */
let reqSeq = 0;
/** kind: get 直接给 value；set 只关心 ok */
const pendingData = new Map<string, { kind: "get" | "set"; resolve: (ok: boolean, v: any) => void; timer: number }>();

function readLocal(key: string): any {
  try {
    const raw = localStorage.getItem(`wf_mapset:${key}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw; // 上传的 tbg 是裸 base64，不是 JSON
    }
  } catch {
    return null;
  }
}

/** 本地模式读地图集：优先 dev 中间件的本地 tbg，取不到再回退 localStorage */
async function localPluginDataGet(dataKey: string): Promise<any> {
  const b64 = await fetchConnMapset(storyFromKey(dataKey));
  if (b64) return b64;
  return readLocal(dataKey);
}

export function pluginDataGet(dataKey: string, scope?: string): Promise<any> {
  if (!inHost) return localPluginDataGet(dataKey);
  const reqId = `ww_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingData.delete(reqId);
      resolve(null);
    }, 6000);
    pendingData.set(reqId, { kind: "get", resolve: (_ok, v) => resolve(v), timer });
    postSafely({ type: "tf_plugin_data", reqId, op: "get", dataKey, sessionId: scope });
  });
}

/**
 * 写插件会话数据（地图集上传用）。宿主代发 /plugin/data op=set；
 * 跨会话共享走 sessionId="all"。本地模式写 localStorage，刷新后仍能读回。
 */
export function pluginDataSet(dataKey: string, value: any, scope?: string): Promise<boolean> {
  if (!inHost) {
    try {
      localStorage.setItem(`wf_mapset:${dataKey}`, typeof value === "string" ? value : JSON.stringify(value));
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }
  const reqId = `ww_set_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingData.delete(reqId);
      resolve(false);
    }, 20000);
    pendingData.set(reqId, { kind: "set", resolve: (ok: boolean) => resolve(ok), timer });
    postSafely({ type: "tf_plugin_data", reqId, op: "set", dataKey, sessionId: scope, value });
  });
}

/** 读跨会话模板（CLI -u 上传的地图集写在 sessionId="all"） */
export function pluginDataTemplate(dataKey: string): Promise<any> {
  return pluginDataGet(dataKey, "all");
}

export function initBridge(): () => void {
  if (inHost) {
    const onMessage = (e: MessageEvent) => {
      const d = e?.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "tf_plugin_state" && d.state) {
        broadcast(d.state);
      } else if (d.type === "tf_plugin_data_result") {
        const p = pendingData.get(String(d.reqId || ""));
        if (p) {
          pendingData.delete(String(d.reqId));
          window.clearTimeout(p.timer);
          p.resolve(d.ok === true, d.value ?? null);
        }
      } else if (d.type === "tf_plugin_tick_halted") {
        console.warn("[werewolf] tick 已停止：", d.reason);
      } else if (d.type === "tf_plugin_tts_result") {
        const p = pendingTts.get(String(d.reqId || ""));
        if (p) {
          pendingTts.delete(String(d.reqId));
          window.clearTimeout(p.timer);
          p.resolve({ ok: d.ok === true, url: typeof d.audioUrl === "string" ? d.audioUrl : "", error: d.error ? String(d.error) : "" });
        }
      } else if (d.type === "tf_plugin_asr_result") {
        const p = pendingAsr.get(String(d.reqId || ""));
        if (p) {
          pendingAsr.delete(String(d.reqId));
          window.clearTimeout(p.timer);
          p.resolve({ ok: d.ok === true, text: typeof d.text === "string" ? d.text : "", error: d.error ? String(d.error) : "" });
        }
      }
    };
    window.addEventListener("message", onMessage);
    notifyLoaded();
    return () => window.removeEventListener("message", onMessage);
  }

  const kind = demoKind();
  if (kind) {
    mock = buildMockState(kind);
    setTimeout(() => broadcast(mock), 0);
    return () => {};
  }

  void localBoot()
    .then((st) => broadcast(st))
    .catch((e) => console.error("[werewolf] 本地引擎启动失败", e));
  return () => {};
}
