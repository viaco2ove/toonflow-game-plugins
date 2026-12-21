/**
 * aiClock.ts —— AI 托管的独立心跳时钟（2026-12-21）
 * ================================================================
 * 根因（用户实测「开了 AI 托管，客人站在原地不动」）：
 *   AI 决策循环原本挂在 localTick() 里，而 localTick() 由**渲染循环 rAF** 驱动。
 *   页面一旦进入后台（切标签页 / 最小化 / 窗口被遮挡）：
 *     · 浏览器**冻结 rAF** → localTick 根本不跑；
 *     · 页面里唯一兜底的 hiddenTickTimer（setInterval）被浏览器**强节流**
 *       （Chrome 后台页：定时器被压到 1/10 ~ 1/60 频率）→ 本地推进只有约 0.1 倍速。
 *   结果：AI 的「感知 → 计划 → 行动」节奏被拉长十几倍，托管角色看起来完全不动。
 *
 * 修法（不是加超时、不是加兜底，是换掉被节流的那颗钟）：
 *   用 **Worker 里的 setInterval** 做心跳。Chrome 对专用 Worker 的定时器
 *   **不按页面可见性节流**（后台页的节流只作用于主线程定时器），
 *   所以 AI 决策与「页面是否可见」彻底解耦。
 *   Worker 不可用（CSP / 老浏览器）→ 退回主线程 setInterval（行为同现状，不倒退）。
 *
 * 注意：本地玩家移动仍由 rAF 驱动（渲染与手感相关），本模块**只**驱动 AI 托管。
 */

/** 心跳间隔（ms）：10Hz（与 localTick 同速，前台行为与现状一致） */
export const AI_CLOCK_INTERVAL_MS = 100;

export interface AiClockHandle {
  stop(): void;
  /** 实际驱动方式：worker = 不受页面可见性节流；timer = 兜底 */
  readonly driver: "worker" | "timer";
}

/** Worker 源码（内联，不依赖任何额外文件；Blob URL 用完即回收） */
const WORKER_SRC = `
let id = null;
self.onmessage = function (e) {
  const cmd = e && e.data;
  if (cmd === "start") {
    if (id === null) id = setInterval(function () { self.postMessage("tick"); }, ${AI_CLOCK_INTERVAL_MS});
  } else if (cmd === "stop") {
    if (id !== null) { clearInterval(id); id = null; }
  }
};
`;

let workerUrl: string | null = null;
function getWorkerUrl(): string | null {
  if (workerUrl) return workerUrl;
  try {
    const blob = new Blob([WORKER_SRC], { type: "application/javascript" });
    workerUrl = URL.createObjectURL(blob);
    return workerUrl;
  } catch {
    return null;
  }
}

/**
 * 启动 AI 心跳。
 * @param onTick 心跳回调（内部异常一律吞掉，不能因为一次异常停掉整颗钟）
 * @param intervalMs 心跳间隔
 */
export function startAiClock(onTick: () => void, intervalMs: number = AI_CLOCK_INTERVAL_MS): AiClockHandle {
  let stopped = false;
  const fire = () => {
    if (stopped) return;
    try {
      onTick();
    } catch (e) {
      console.warn("[ai-clock] 心跳异常（忽略）：", e);
    }
  };

  // ① 首选：Worker 心跳（不受页面可见性节流）
  const url = getWorkerUrl();
  if (url && typeof Worker !== "undefined") {
    try {
      const w = new Worker(url);
      w.onmessage = () => fire();
      w.onerror = () => {
        /* worker 异常：静默降级（不重启，避免双驱动） */
      };
      w.postMessage("start");
      console.info("[ai-clock] AI 心跳已启动（worker，不受后台节流）");
      return {
        driver: "worker",
        stop() {
          if (stopped) return;
          stopped = true;
          try { w.postMessage("stop"); } catch { /* ignore */ }
          try { w.terminate(); } catch { /* ignore */ }
        },
      };
    } catch (e) {
      console.warn("[ai-clock] worker 心跳不可用，退回主线程定时器：", e);
    }
  }

  // ② 兜底：主线程 setInterval（与现状同频，隐藏页会被浏览器节流）
  const timer = window.setInterval(fire, intervalMs);
  console.info("[ai-clock] AI 心跳已启动（timer 兜底，后台页会被浏览器节流）");
  return {
    driver: "timer",
    stop() {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
    },
  };
}
