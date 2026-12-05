/**
 * convoySegment.ts - 末日车队 · 路段编排（fs 引擎挂载点）
 *
 * 职责：
 *   1. convoyRedirectLevel：fs 引擎任何"进图/切图"请求，在车队模式下一律重定向到当前路段。
 *   2. prepareConvoySegment：切图前确保宿主已拼装该路段（convoy_drive），segmentMap 生成
 *      横向卷轴 Tiled 地图并注册进地图包，宝箱（含伏击标记）送宿主落账。
 *   3. 路段背景图（segImage.mjs 生图结果）→ 渲染层读取；分叉变体各有一张（key "N#k"）。
 *   4. 预生成（pregenNextSegment）：进段后台生成下一段 meta+图；分叉段生成最多 3 个变体。
 *   5. 就绪闸门（isSegmentReady）：路段 meta+图都就绪才允许进入；没就绪提示"路段生成中"。
 */
import { sendTick } from "../bridge";
import { registerStoryMapFile } from "../storyMap";
import { buildSegmentTiled, isSegmentLevel, parseSegmentLevel, segmentLevelName, type BuiltSegment, type SegmentSpec } from "./segmentMap";
export { isSegmentLevel, segmentLevelName, segmentIndexOf, parseSegmentLevel, nextSegmentLevel } from "./segmentMap";
import { segmentIndexOf } from "./segmentMap";
import { segImageState } from "./segImage.mjs";
import { loadConvoyPack, packToBackendParams } from "./tbgPack";

const built = new Map<string, BuiltSegment>();
let inited = false;

/** 车队模式：把非路段关卡名重定向到当前路段（state.convoy.current，缺省 1） */
export function convoyRedirectLevel(levelName: string, s: any): string | null {
  if (!s || s.phase !== "playing") return null;
  if (isSegmentLevel(levelName)) return null;
  const cur = Number(s?.convoy?.current);
  return segmentLevelName(Number.isFinite(cur) && cur > 0 ? cur : 1);
}

function fallbackSpec(n: number): SegmentSpec {
  return {
    seg: n, templateId: "farmland", type: "郊野公路", weather: "阴", time: "黄昏", risk: "safe",
    narration: "荒草没过路面，远处传来低沉的嘶吼。",
    enemies: [{ id: "enemy_wanderer", name: "游荡变异体", count: 1, lv: 1, placement: "loot-ambush" }],
    chests: [{ tier: 1, loot: { exp: 10, money: 8, item: "干粮" } }],
  };
}

/** 宿主 state.convoy.window 的路段 key（"3" / "3#2"） */
function windowKey(seg: number, variant = 0): string {
  return variant > 0 ? `${seg}#${variant}` : `${seg}`;
}

/** 读宿主已拼装的路段 meta（window[key]，缺 variant 时回退主段） */
export function getSegMeta(s: any, seg: number, variant = 0): SegmentSpec | null {
  const w = s?.convoy?.window || {};
  const m = w[windowKey(seg, variant)] || (variant > 0 ? w[windowKey(seg)] : null) || null;
  return m && Number(m.seg) === seg ? m : null;
}

/** ★ 系统面板-路段页：背景图状态（key/状态/是否有图/是否兜底） */
export function segmentImageInfo(levelName: string): { key: string | null; status: string; hasImage: boolean; fallback: boolean } {
  void segImageState.rev; // 建立响应式依赖：图片 onload 后 rev++ 让本 computed 重算
  const key = imgKey(levelName);
  if (!key) return { key: null, status: "none", hasImage: false, fallback: true };
  const ref = parseSegmentLevel(levelName)!;
  const url = segImageState.cache[key] || segImageState.cache[String(ref.seg)];
  const img = url ? ensureImg(url) : null;
  const hasImage = !!img;
  const status = hasImage ? "done" : (segImageState.status[key] || segImageState.status[String(ref.seg)] || "none");
  return { key, status, hasImage, fallback: !hasImage };
}

/** ★ 系统面板-路段页：当前路段背景图 dataURL（面板缩略预览用；与 segmentImageInfo 同口径——图解码完成才算有） */
export function segmentBackgroundUrl(levelName: string): string | null {
  void segImageState.rev; // 建立响应式依赖
  const key = imgKey(levelName);
  if (!key) return null;
  const ref = parseSegmentLevel(levelName)!;
  const url = segImageState.cache[key] || segImageState.cache[String(ref.seg)] || null;
  if (!url) return null;
  return ensureImg(url) ? url : null;
}

/** ★ imgCache 统一入口：缺则建 Image，onload 后 bump segImageState.rev（响应式通知面板重算） */
function ensureImg(url: string): HTMLImageElement | null {
  let img = imgCache.get(url);
  if (!img) {
    img = new Image();
    img.src = url;
    imgCache.set(url, img);
    img.onload = () => { segImageState.rev++; };
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** ★ 系统面板-路段页：重新生图（清缓存 + 重发 ai_generate_segment_img） */
export function regenerateSegmentBackground(levelName: string): boolean {
  const key = imgKey(levelName);
  if (!key) return false;
  const ref = parseSegmentLevel(levelName)!;
  delete segImageState.cache[key];
  delete segImageState.cache[String(ref.seg)];
  try { (window as any).__segImgLog?.push?.(`${Date.now() % 1000000} regen clear ${key} (cacheKeys now: ${Object.keys(segImageState.cache).join(",") || "∅"})`); } catch { /* 调试探针 */ }
  const spec = getBuiltSegment(levelName)?.spec;
  if (!spec) return false;
  segImageState.status[key] = "pending";
  const prompt = `${spec.type}｜${spec.weather}｜${spec.time}。${spec.narration}`;
  sendTick("ai_generate_segment_img", {
    seg: key,
    prompt: prompt.endsWith(SKY_COMPOSE) ? prompt : prompt + SKY_COMPOSE,
    refImages: [],
  });
  return true;
}

/**
 * 切图前调用：保证路段（含变体）的地图已注册。返回 null 表示宿主未就绪（调用方应中止切图）。
 * 注意：只等 meta（6s）；图的等待走 isSegmentReady（闸门在 switchLevel）。
 */
export async function prepareConvoySegment(levelName: string, getS: () => any): Promise<BuiltSegment | null> {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return null;
  const { seg, variant } = ref;

  if (!inited) {
    inited = true;
    const pack = await loadConvoyPack();
    sendTick("convoy_init", { seedBase: String((window as any).__STORY__ || "convoy"), ...packToBackendParams(pack) });
  }
  // 宿主尚未拼到该段 → 发 convoy_drive（带变体标签），等 window[key] 出现（最长 6s）
  let s = getS();
  let meta = getSegMeta(s, seg, variant);
  if (!meta) {
    sendTick("convoy_drive", { target: seg, variant });
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      await new Promise((r) => setTimeout(r, 120));
      s = getS();
      meta = getSegMeta(s, seg, variant);
      if (meta) break;
    }
  }
  const spec: SegmentSpec = meta
    ? { ...meta, seed: Number(meta.seed || 0) + variant * 1019 }
    : fallbackSpec(seg);
  if (!built.has(levelName)) {
    const b = buildSegmentTiled(spec);
    built.set(levelName, b);
  }
  const b = built.get(levelName)!;
  registerStoryMapFile(b.levelName, b.tiled);
  // ★ 地形 agent：确定性拼装先行，agent 出图后异步合并覆盖（前景路径同样触发）
  void requestSegmentTerrain(levelName);
  // 宝箱（含安全段伏击标记）落宿主账本：开箱由宿主结算 / 刷怪
  sendTick("convoy_seg_enter", { seg, chests: b.chests });
  return b;
}

export function getBuiltSegment(levelName: string): BuiltSegment | null {
  return built.get(String(levelName ?? "")) || null;
}

// ---------- 路段背景图 ----------
const imgCache = new Map<string, HTMLImageElement>();
/** 图库 key：主段 "N"，变体 "N#k" */
function imgKey(levelName: string): string | null {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return null;
  return windowKey(ref.seg, ref.variant);
}
/** 当前路段背景（生图完成才有；否则 null → 渲染层画程序化天空） */
export function getSegmentBackground(levelName: string): HTMLImageElement | null {
  const key = imgKey(levelName);
  if (!key) return null;
  // 分叉变体没有专属图时复用主段图（同一条路，天空一致）
  const url = segImageState.cache[key] || segImageState.cache[String(parseSegmentLevel(levelName)!.seg)];
  if (!url) return null;
  return ensureImg(url);
}

/** 生图构图约束（design.背景图与地图结合.md）：只取上半幅当天空，下半留给像素地图 */
const SKY_COMPOSE = "。构图要求：地平线位于画面高度50%处，上半部分为天空与远景；下半部分为空旷的纯色地面，不画任何建筑、人物、车辆或地面细节。";

/** 触发路段背景生图（有 meta 且无图时；分叉变体带 "#k" key） */
export function requestSegmentBackground(levelName: string): void {
  const key = imgKey(levelName);
  if (!key) return;
  const st = segImageState.status[key];
  if (segImageState.cache[key] || st === "pending" || st === "failed") return;
  const spec = getBuiltSegment(levelName)?.spec;
  if (!spec) return;
  segImageState.status[key] = "pending";
  const prompt = `${spec.type}｜${spec.weather}｜${spec.time}。${spec.narration}`;
  sendTick("ai_generate_segment_img", {
    seg: key,
    prompt: prompt.endsWith(SKY_COMPOSE) ? prompt : prompt + SKY_COMPOSE,
    refImages: [],
  });
}

// ---------- 预生成：进段后台生成下一段（分叉最多 3 变体） ----------

/** 读当前段下一段的候选关卡名列表：普通段 1 个；分叉段最多 3 个（fork 选项） */
export function nextSegmentCandidates(levelName: string, getS: () => any): string[] {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return [];
  const s = getS();
  const cur = getSegMeta(s, ref.seg, ref.variant);
  const n = ref.seg + 1;
  if (cur && cur.encounter === "fork") {
    // 分叉段：读宿主 fork 选项（convoy_fork 已拼 db.fork → 镜像 state.fork），最多 3
    const forks = Array.isArray(s?.fork) ? s.fork : [];
    const labels = forks.slice(0, 3).map((f: any) => String(f?.name || f?.title || "岔路"));
    if (labels.length > 1) return labels.map((_: string, i: number) => segmentLevelName(n, i === 0 ? 0 : i));
  }
  return [segmentLevelName(n)];
}

/**
 * 后台预生成下一段（进段成功后调用，fire-and-forget）：
 *   - 普通段：convoy_drive target N+1 → meta + 生图；
 *   - 分叉段：convoy_fork 拿选项 → convoy_drive（带 variant）逐个拼装 → 各自生图（≤3 张）。
 */
export function pregenNextSegment(currentLevelName: string, getS: () => any): void {
  const ref = parseSegmentLevel(currentLevelName);
  if (!ref) return;
  const s = getS();
  const cur = getSegMeta(s, ref.seg, ref.variant);
  const n = ref.seg + 1;
  const isFork = !!cur && cur.encounter === "fork";
  const kick = () => {
    for (const lv of nextSegmentCandidates(currentLevelName, getS)) {
      void ensureSegmentMeta(lv, getS, true).then((b) => {
        if (b) requestSegmentBackground(lv);
      });
    }
  };
  if (isFork) {
    // 先拿 fork 选项（回包镜像 state.fork），再逐变体拼装
    sendTick("convoy_fork", { seed: ref.seg * 7919 });
    setTimeout(kick, 400);
  } else {
    kick();
  }
}

/** 确保某路段（含变体）meta+地图注册完成（不等图）。后台模式不动 current。 */
async function ensureSegmentMeta(levelName: string, getS: () => any, background = false): Promise<BuiltSegment | null> {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return null;
  if (built.has(levelName) && getSegMeta(getS(), ref.seg, ref.variant)) return built.get(levelName)!;
  if (!background) return prepareConvoySegment(levelName, getS);
  sendTick("convoy_drive", { target: ref.seg, variant: ref.variant, pregen: true });
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    await new Promise((r) => setTimeout(r, 120));
    if (getSegMeta(getS(), ref.seg, ref.variant)) break;
  }
  if (!getSegMeta(getS(), ref.seg, ref.variant)) return null;
  if (!built.has(levelName)) {
    const meta = getSegMeta(getS(), ref.seg, ref.variant)!;
    const spec: SegmentSpec = { ...meta, seed: Number(meta.seed || 0) + ref.variant * 1019 };
    built.set(levelName, buildSegmentTiled(spec));
  }
  const b = built.get(levelName)!;
  registerStoryMapFile(b.levelName, b.tiled);
  // ★ 地形 agent：确定性拼装先行（玩法零等待），agent 出图后异步合并覆盖
  void requestSegmentTerrain(levelName);
  return b;
}

// ---------- 就绪闸门 ----------

/**
 * 路段是否可进入：meta（window 里有）+ 地图已注册 + 背景图就绪或已放弃（failed）。
 * @param withImage true 时必须图就绪/失败才放行（开局首段用）；false 只查 meta
 */
export function isSegmentReady(levelName: string, getS: () => any, withImage: boolean): boolean {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return true;
  const s = getS();
  if (!getSegMeta(s, ref.seg, ref.variant)) return false;
  if (!built.has(levelName)) return false;
  if (!withImage) return true;
  const key = windowKey(ref.seg, ref.variant);
  const st = segImageState.status[key] || (ref.variant > 0 ? segImageState.status[String(ref.seg)] : undefined);
  return !!segImageState.cache[key] || st === "failed" || !!segImageState.cache[String(ref.seg)];
}

/**
 * 等待路段就绪（开局闸门用）：轮询直到 meta+图就绪或超时。
 * @returns true=就绪可进，false=超时（调用方决定是否降级放行）
 */
export async function waitSegmentReady(levelName: string, getS: () => any, timeoutMs = 45000): Promise<boolean> {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return true;
  const t0 = Date.now();
  // meta+地图先就绪
  const b = await ensureSegmentMeta(levelName, getS);
  if (!b) return false;
  requestSegmentBackground(levelName);
  while (Date.now() - t0 < timeoutMs) {
    if (isSegmentReady(levelName, getS, true)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return isSegmentReady(levelName, getS, true);
}

// ══════════ 路段地形 agent（convoy-doomsday-terrain）══════════
// 链路：路段生成（convoy_drive meta）→ terrain-list.json 挑参考地形 →
//       ai_generate_segment_terrain（真 LLM 出图块层）→ 合并回确定性拼装结果（保留对象层）→ 覆盖注册。
// 失败/超时/校验不过：保持确定性拼装结果，玩法零阻断。

import { onHostState } from "../bridge";
import { toonflowJsApi } from "../toonflowJsApi";
import { getStoryMapEntry } from "../storyMap";

interface TerrainRef { id: string; name?: string; palette?: Record<string, number>; [k: string]: any }

const terrainCache: { list: any[] | null; refs: Record<string, TerrainRef> } = { list: null, refs: {} };

function devStoryName(): string {
  try {
    return new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
  } catch { return ""; }
}

/** 读 terrain 文件：优先故事包（tbg 解包后的 bundle），退路 /story-data 直读 convoy workshops。
 *  ★ 2026-12-05 起文件在 maps/terrain/ 子目录（是给地形 agent 的说明，不是地图）；
 *    旧布局 maps/ 顶层仍回退兼容 —— 部署机 DB 里的旧 tbg 包内路径还是顶层。 */
async function readTerrainFile(file: string): Promise<any | null> {
  for (const path of [`maps/terrain/${file}`, `maps/${file}`]) {
    const entry = getStoryMapEntry(path);
    if (entry != null && typeof entry === "object") return entry;
  }
  const story = devStoryName();
  if (!story) return null;
  for (const dir of ["maps/terrain", "maps"]) {
    try {
      const r = await fetch(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/${dir}/${encodeURIComponent(file)}`);
      if (!r.ok) continue;
      const data = await r.json();
      if (data != null && typeof data === "object") return data;
    } catch { /* try next */ }
  }
  return null;
}

/** terrain-list.json + 命中参考地形（按 spec.type/weather 匹配，全不中用 grassland 兜底） */
export async function loadTerrainRef(spec: SegmentSpec): Promise<TerrainRef | null> {
  if (!terrainCache.list) {
    const list = await readTerrainFile("terrain-list.json");
    terrainCache.list = Array.isArray(list?.terrains) ? list.terrains : null;
  }
  if (!terrainCache.list?.length) return null;
  const type = String(spec.type || "");
  const weather = String(spec.weather || "");
  const hit = terrainCache.list.find((t: any) => {
    const m = t?.match || {};
    const okType = !Array.isArray(m.typesAny) || m.typesAny.some((x: string) => type.includes(String(x)));
    const okWeather = !Array.isArray(m.weatherAny) || m.weatherAny.some((x: string) => weather.includes(String(x)));
    const hasRule = Array.isArray(m.typesAny) || Array.isArray(m.weatherAny);
    return hasRule && okType && okWeather;
  }) || terrainCache.list.find((t: any) => String(t?.id) === "grassland")
    || terrainCache.list[terrainCache.list.length - 1];
  const id = String(hit?.id || "");
  const file = String(hit?.refFile || "");
  if (!id || !file) return null;
  if (!terrainCache.refs[id]) {
    const ref = await readTerrainFile(file);
    if (!ref) return null;
    terrainCache.refs[id] = ref;
  }
  return terrainCache.refs[id] || null;
}

/** 触发地形 agent：拿到参考地形后发 ai_generate_segment_terrain（带 spec 摘要与目标宽度） */
export async function requestSegmentTerrain(levelName: string): Promise<void> {
  const b = getBuiltSegment(levelName);
  const key = imgKey(levelName);
  if (!b || !key) return;
  const ref = loadTerrainRef(b.spec);
  let terrainRef: TerrainRef | null = null;
  try { terrainRef = await ref; } catch { terrainRef = null; }
  if (!terrainRef) return;
  if (terrainRequested.has(key)) return;
  terrainRequested.add(key);
  sendTick("ai_generate_segment_terrain", {
    seg: key,
    width: b.width,
    spec: { ...b.spec },
    terrainRef,
  });
}
const terrainRequested = new Set<string>();

const ALLOWED_GIDS = new Set<number>([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]);

/** agent 地形层合并回确定性拼装结果：agent 只出图块层（ground→Ground / decor→Props），
 *  对象层（SPAWN/PORTAL/宝箱/敌人/NPC）原样保留 → 重新注册进地图包。 */
async function mergeAgentTerrain(segKey: string, layers: any[]): Promise<void> {
  let levelName = "";
  for (const [lv, b] of built.entries()) {
    if (imgKey(lv) === segKey) { levelName = lv; break; }
  }
  if (!levelName) return;
  const b = built.get(levelName)!;
  const tiled: any = JSON.parse(JSON.stringify(b.tiled));
  const tileLayers = Array.isArray(tiled.layers) ? tiled.layers : [];
  for (const l of tileLayers) {
    if (l?.type !== "tilelayer") continue;
    const agent = layers.find((x: any) => String(x.name).toLowerCase() === (String(l.name).toLowerCase() === "ground" ? "ground" : "decor"));
    if (!agent) continue;
    if (Number(agent.width) !== b.width || !Array.isArray(agent.data) || agent.data.length !== b.width * b.height) continue;
    const data = agent.data.map((g: any) => { const n = Number(g) | 0; return ALLOWED_GIDS.has(n) ? n : 0; });
    l.data = data;
  }
  b.tiled = tiled;
  registerStoryMapFile(b.levelName, tiled);
}

/** 宿主回包监听：convoyTerrain done → 拉 pluginData 里的图层 → 合并覆盖 */
onHostState(({ state }) => {
  const info = state?.convoyTerrain;
  if (!info || typeof info !== "object" || info.status !== "done") return;
  const segKey = String(info.seg || "");
  if (terrainMerged.has(segKey)) return;
  terrainMerged.add(segKey);
  const layers = Array.isArray(info.layers) ? info.layers : null;
  const apply = (ls: any[]) => { void mergeAgentTerrain(segKey, ls); };
  if (layers) { apply(layers); return; }
  const ref = String(info.ref || "");
  if (!ref) return;
  void (async () => {
    try {
      const pd = toonflowJsApi?.pluginData;
      if (!pd?.get) return;
      const v = await pd.get(ref);
      const ls = Array.isArray(v?.layers) ? v.layers : null;
      if (ls?.length) apply(ls);
    } catch { /* 静默：保持确定性拼装结果 */ }
  })();
});
const terrainMerged = new Set<string>();
