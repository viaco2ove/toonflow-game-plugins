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

function postSafely(payload: Record<string, unknown>): void {
  if (!inHost) return;
  try {
    window.parent.postMessage(payload, "*");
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

export function initBridge(): () => void {
  if (inHost) {
    const onMessage = (e: MessageEvent) => {
      const d = e?.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "tf_plugin_state" && d.state) {
        broadcast(d.state);
      } else if (d.type === "tf_plugin_tick_halted") {
        console.warn("[werewolf] tick 已停止：", d.reason);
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
