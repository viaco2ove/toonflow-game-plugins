/**
 * ★ 2026-12-13（技能延迟阻塞·无阻塞方案 批次2）：受理型命令的结果等待。
 *
 * 背景：慢命令（LLM/生图）改为「受理即回执 + 后台执行」后，
 *   真实结论不再出现在 state.response（回执只有一句「已受理」），
 *   而是写进 state.pendingOps[opId]。前端按 opId 等结果。
 *
 * 为什么不用「等 response 文本」：回执只在推送那一瞬间存在（下一 tick 被清空），
 *   且连续两条同文案命令文本前后相等 → 永远等不到（仓库里已有 groupResult 的 reqId 归档先例）。
 */

/** 生成 opId（前端自带 → 宿主沿用，保证前后端对得上） */
export function newOpId(prefix = "op"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface OpResult {
  ok: boolean;
  status: string;
  response?: string;
  error?: string;
}

/**
 * 等一个受理型命令的结果。
 * @param getState 取当前插件 state（Vue ref 取 .value）
 * @param opId     请求时带的 opId
 * @param timeoutMs 超时（默认 90s，覆盖最慢的 L3 生图 150s 的前半段；调用方按需调大）
 */
export function awaitOpResult(
  getState: () => any,
  opId: string,
  timeoutMs = 90000,
): Promise<OpResult> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const timer = window.setInterval(() => {
      let rec: any = null;
      try {
        const ops = getState()?.pendingOps;
        if (ops && typeof ops === "object") rec = ops[opId] || null;
      } catch { /* ignore */ }
      if (rec && rec.status && rec.status !== "running") {
        window.clearInterval(timer);
        resolve({
          ok: rec.status === "done",
          status: String(rec.status),
          response: String(rec.response || ""),
          error: rec.error ? String(rec.error) : undefined,
        });
        return;
      }
      if (Date.now() - t0 > timeoutMs) {
        window.clearInterval(timer);
        resolve({ ok: false, status: "timeout" });
      }
    }, 200);
  });
}
