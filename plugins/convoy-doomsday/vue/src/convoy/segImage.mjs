// segImage.mjs - 路段背景生图链路（M7）
//
// 流程：路段 meta 就绪（有 prompt、无 imageUrl）→ 发 ai_generate_segment_img →
//       宿主 agent 生图 → 落 pluginData `convoy_img:<seg>` → 回包 state.convoySegImg.done
//       → 从 pluginData 读图 → 内存缓存 → ConvoyWorld 画背景。
// 失败（agent 通道不可用/超时）静默回落渐变天空，不阻断玩法。
import { reactive } from "vue";
import { sendToHost, onHostState } from "../bridge";
import { convoy } from "./convoyStore.mjs";

export const segImageState = reactive({
  /** seg → dataUrl 已就绪图 */
  cache: /** @type {Record<string, string>} */ ({}),
  /** seg → "pending" | "done" | "failed" */
  status: /** @type {Record<string, string>} */ ({}),
  /** 当前段应展示的图（ConvoyWorld 直接读） */
  current: "",
  /** ★ 图片解码完成计数器（imgCache 非响应式，onload 时 +1 让依赖它的 computed 重算） */
  rev: 0,
});

let pluginDataApi = null;
async function api() {
  if (pluginDataApi) return pluginDataApi;
  try {
    const mod = await import("../toonflowJsApi");
    pluginDataApi = mod.toonflowJsApi?.pluginData || null;
  } catch { pluginDataApi = null; }
  return pluginDataApi;
}

const pendingFetch = new Set();

/** 当前段：有拼装结果且无图 → 触发生图；有缓存 → 直接应用 */
export function syncSegmentImage() {
  const seg = convoy.segment;
  if (!seg || typeof seg.seg !== "number") return;
  const key = String(seg.seg);
  if (seg.imageUrl) { // 后端已登记图（历史段复进）
    segImageState.cache[key] ||= seg.imageUrl;
  }
  if (segImageState.cache[key]) {
    segImageState.current = segImageState.cache[key];
    segImageState.status[key] = "done";
    return;
  }
  if (segImageState.status[key] === "pending" || segImageState.status[key] === "failed") return;
  if (!seg.prompt) return;
  // ★ 构图约束（design.背景图与地图结合.md）：只取图的上半幅当天空，
  //   地平线固定在画面 50%，下半幅内容由像素地图渲染 → 提示词要求下半留空
  const COMPOSE = "。构图要求：地平线位于画面高度50%处，上半部分为天空与远景；下半部分为空旷的纯色地面，不画任何建筑、人物、车辆或地面细节。";
  const fullPrompt = seg.prompt.endsWith(COMPOSE) ? seg.prompt : seg.prompt + COMPOSE;
  segImageState.status[key] = "pending";
  sendToHost("ai_generate_segment_img", {
    seg: seg.seg, prompt: fullPrompt, refImages: seg.refImages || [],
  });
}

// ★ done 回包签名去重：state.convoySegImg 是常驻标记，宿主每次推送都会重触发本 handler；
//   不去重会把 pluginData 里的旧图反复灌回 cache（「重新生成背景图」清缓存后旧图立刻复活的根因）。
const appliedSig = /** @type {Record<string, string>} */ ({});

// ★ 调试探针：window.__segImageState（cache/status/current）+ window.__segImgLog（事件流水）
const segImgLog = /** @type {string[]} */ ([]);
function logSeg(msg) {
  segImgLog.push(`${Date.now() % 1000000} ${msg}`);
  if (segImgLog.length > 60) segImgLog.shift();
}
try {
  (window).__segImageState = segImageState;
  (window).__segImgLog = segImgLog;
} catch { /* SSR 安全 */ }

async function fetchGenerated(ref, segKey) {
  const pd = await api();
  if (!pd || pendingFetch.has(ref)) { logSeg(`fetch ${segKey} skip(ref=${ref} busy=${pendingFetch.has(ref)})`); return; }
  pendingFetch.add(ref);
  logSeg(`fetch ${segKey} start ref=${ref}`);
  try {
    const v = await pd.get(ref);
    const dataUrl = v?.dataUrl;
    logSeg(`fetch ${segKey} got len=${dataUrl ? dataUrl.length : 0}`);
    if (dataUrl) {
      segImageState.cache[segKey] = dataUrl;
      segImageState.status[segKey] = "done";
      segImageState.rev++;
      if (convoy.segment && String(convoy.segment.seg) === segKey) {
        segImageState.current = dataUrl;
      }
    }
  } catch (e) { segImageState.status[segKey] = "failed"; logSeg(`fetch ${segKey} ERR ${e}`); }
  pendingFetch.delete(ref);
}

/**
 * ★ 2026-12-10 修「重进旧路段还重新生图」：图早落在 pluginData `convoy_img:<seg>`，
 *   但刷新后 cache/status 是内存态全空、state.convoySegImg 又是瞬时标记 → 没人去读它。
 *   开局闸门调本函数主动读回旧图；命中返回 true，未命中返回 false（调用方才发 AI 生图）。
 *   与 fetchGenerated 共用去重锁，避免和 onHostState 的 done 回包重复读。
 */
export async function restoreSegmentImage(segKey) {
  const key = String(segKey || "");
  if (!key) return false;
  if (segImageState.cache[key]) { segImageState.status[key] = "done"; return true; }
  const ref = `convoy_img:${key}`;
  if (pendingFetch.has(ref)) return false;
  await fetchGenerated(ref, key);
  return !!segImageState.cache[key];
}

onHostState(({ state }) => {
  const info = state?.convoySegImg;
  if (!info || typeof info !== "object") return;
  const key = String(info.seg);
  if (info.status === "done" && info.ref) {
    const sig = `${info.ref}|${info.at ?? ""}`;
    if (appliedSig[key] === sig) return; // 旧回包，跳过（regen 后新 done 的 at 变化才会放行）
    appliedSig[key] = sig;
    logSeg(`done ${key} APPLY sig=${sig}`);
    fetchGenerated(info.ref, key);
  } else if (info.status === "failed") {
    segImageState.status[key] = "failed"; // 静默回落渐变
    logSeg(`failed ${key} ${info.error || ""}`);
  }
});
