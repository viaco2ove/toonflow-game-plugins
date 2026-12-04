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

/** 生图完成回包：从 pluginData 拉图入缓存 */
async function fetchGenerated(ref, segKey) {
  const pd = await api();
  if (!pd || pendingFetch.has(ref)) return;
  pendingFetch.add(ref);
  try {
    const v = await pd.get(ref);
    const dataUrl = v?.dataUrl;
    if (dataUrl) {
      segImageState.cache[segKey] = dataUrl;
      segImageState.status[segKey] = "done";
      if (convoy.segment && String(convoy.segment.seg) === segKey) {
        segImageState.current = dataUrl;
      }
    }
  } catch { segImageState.status[segKey] = "failed"; }
  pendingFetch.delete(ref);
}

onHostState(({ state }) => {
  const info = state?.convoySegImg;
  if (!info || typeof info !== "object") return;
  const key = String(info.seg);
  if (info.status === "done" && info.ref) {
    fetchGenerated(info.ref, key);
  } else if (info.status === "failed") {
    segImageState.status[key] = "failed"; // 静默回落渐变
  }
});
