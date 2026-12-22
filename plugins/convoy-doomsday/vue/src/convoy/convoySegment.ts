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
import { buildSegmentTiled, isSegmentLevel, parseSegmentLevel, segmentBlockedCells, segmentLevelName, baseBlockingTreeCells, type BuiltSegment, type SegmentSpec } from "./segmentMap";
import { sliceProtoImage, type ProtoSliceResult } from "./protoSlice";
import { compose, ComposeError, defaultBlueprint } from "./terrainCompose";
import { allowedGids, applyMaterialA, composeLayers, type Palette } from "./terrainMaterials";
export { isSegmentLevel, segmentLevelName, segmentIndexOf, parseSegmentLevel, nextSegmentLevel } from "./segmentMap";
import { segmentIndexOf } from "./segmentMap";
import { segImageState, restoreSegmentImage } from "./segImage.mjs";
import { loadConvoyPack, packToBackendParams } from "./tbgPack";
// ★ 副本感应圈（2026-12-14）：预制副本清单 + 数量模式
import { listPresetDungeons } from "./dungeonFlow";
import { dungeonStore } from "./dungeonRuntime";

const built = new Map<string, BuiltSegment>();
let inited = false;

/** 车队模式：把非路段关卡名重定向到当前路段（state.convoy.current，缺省 1） */
export function convoyRedirectLevel(levelName: string, s: any): string | null {
  if (!s || s.phase !== "playing") return null;
  if (isSegmentLevel(levelName)) return null;
  const cur = Number(s?.convoy?.current);
  // ★ 2026-12-12 有符号段轴：current 可能是**负数**（后向链 convoySeg-1/-2…），
  //   原 `cur > 0 ? cur : 1` 会把后向段错误重定向回第 1 段（前后段错乱）。
  return segmentLevelName(Number.isFinite(cur) ? cur : 1);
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

/* ============================================================
   ★ 副本感应圈（2026-12-14 副本设计.详细.md §6.2）
   ------------------------------------------------------------
   抽取规则【已定】：**agent 在路段 spec 里指定优先**（spec.dungeons），
   没有就**程序兜底 0~3 个**（按段种子掷骰，同一段重进结果一致）。
   ============================================================ */

/** 按种子确定性抽 n 个预制副本 id（同一段每次结果一致，不会进进出出换副本） */
function pickDungeonIds(seed: number, count: number, ids: string[]): string[] {
  const out: string[] = [];
  const pool = ids.slice();
  let s = (Math.abs(Math.floor(seed)) || 1) >>> 0;
  for (let i = 0; i < count && pool.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const idx = s % pool.length;
    out.push(pool[idx]);
    pool.splice(idx, 1);
  }
  return out;
}

/**
 * 给路段 spec 补上副本感应圈清单（没有才补）。
 * 地图集里没有预制副本 → 本段没有副本感应圈（不影响路段本身）。
 */
export async function augmentSpecDungeons(spec: SegmentSpec): Promise<SegmentSpec> {
  const given = (spec as any).dungeons;
  if (Array.isArray(given) && given.length) return spec;
  const presets = await listPresetDungeons();
  if (!presets.length) return spec;
  const mode = await dungeonStore.getCountMode();
  let count = 0;
  if (mode === "fixed") {
    count = await dungeonStore.getFixedCount();
  } else {
    // 程序兜底：按段种子掷骰 0~3（危险段更容易出副本）
    const seed = Number(spec.seed) || (Number(spec.seg) * 7919 + 17);
    let s = (Math.abs(Math.floor(seed)) || 1) >>> 0;
    s = (s * 1664525 + 1013904223) >>> 0;
    const roll = (s % 1000) / 1000;                       // 0~1
    const bias = spec.risk === "danger" ? 0.25 : 0;        // 危险段 +25%
    count = Math.max(0, Math.min(3, Math.floor(roll * 3 + bias + 0.001)));
  }
  if (count <= 0) return spec;
  const picked = pickDungeonIds(Number(spec.seed) || 0, count, presets.map((p) => p.id));
  if (!picked.length) return spec;
  (spec as any).dungeons = picked.map((id) => {
    const p = presets.find((x) => x.id === id);
    return { presetId: id, title: p?.title || id };
  });
  convoyProbe(`augmentSpecDungeons(seg=${spec.seg}) → ${picked.length} 个副本感应圈`);
  return spec;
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
  // ★ 背景模式「兜底」= 用预置天空图（sky-*.jpg），画面上不会有 AI 图 → 面板如实报兜底
  if (getSegmentBgMode() === "fallback") return { key, status: "none", hasImage: false, fallback: true };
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

/** ★ 系统面板-路段页：重新生图（清缓存 + 重发 ai_generate_segment_img）
 *  ★ 2026-12-12 路段.生成模式.md：背景模式 fallback = 「用已生成的背景图」→
 *    指的是仓库里**已生成好的预置天空图**（convoy/assets/sky/sky-{day,dusk,night,wasteland}.jpg），
 *    不是「保留当前那张 AI 图不变」。所以兜底模式下点重绘 = 清掉该段 AI 图 → 画面切到预置天空，不发 AI 请求。 */
export function regenerateSegmentBackground(levelName: string): boolean {
  const key = imgKey(levelName);
  if (!key) return false;
  const ref = parseSegmentLevel(levelName)!;
  if (getSegmentBgMode() === "fallback") {
    // ★ 兜底：切到预置天空图（渲染层 getSegmentBackground 返回 null 即自动走 FALLBACK_SKIES），不发 AI 请求
    delete segImageState.cache[key];
    delete segImageState.cache[String(ref.seg)];
    segImageState.status[key] = "none";
    segImageState.status[String(ref.seg)] = "none";
    segImageState.rev++;                 // 通知面板与渲染层重算
    try { (window as any).__segImgLog?.push?.(`${Date.now() % 1000000} regen fallback ${key} → 预置天空`); } catch { /* 调试探针 */ }
    return true;
  }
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
  convoyProbe(`prepareConvoySegment(${levelName}) 进入`);

  if (!inited) {
    inited = true;
    const pack = await loadConvoyPack();
    // ★ 2026-12-12 修「概率生成的扩充实体全是普通形象」：npcPanelInject 三档列表为空时
    //   返回 {archetypes: undefined, ...}，直接展开会**覆盖** packToBackendParams 的
    //   图鉴（JS spread 对显式 undefined 也生效）→ 后端 Array.isArray 判不过 →
    //   图鉴回落内置/维持旧值（旧图鉴无 sprite 字段）→ 扩充野怪丢 sprite_img 画 tile。
    //   修法：面板条目**合并**进 pack 图鉴（缺省展开成空数组，不再置 undefined）。
    const packParams = packToBackendParams(pack);
    const inject = npcPanelInject();
    sendTick("convoy_init", {
      seedBase: String((window as any).__STORY__ || "convoy"),
      ...packParams,
      archetypes: [...(packParams.archetypes || []), ...(inject.archetypes || [])],
      npcArchetypes: [...(packParams.npcArchetypes || []), ...(inject.npcArchetypes || [])],
      bossArchetypes: [...(packParams.bossArchetypes || []), ...(inject.bossArchetypes || [])],
    });
    convoyProbe(`convoy_init 已发（pack=${pack ? "有" : "无"}）`);
  }
  // 宿主尚未拼到该段 → 发 convoy_drive（带变体标签），等 window[key] 出现（最长 6s）
  let s = getS();
  let meta = getSegMeta(s, seg, variant);
  if (!meta) {
    convoyProbe(`prepareConvoySegment(${levelName}) 无 meta → 发 convoy_drive`);
    sendTick("convoy_drive", { target: seg, variant });
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      await new Promise((r) => setTimeout(r, 120));
      s = getS();
      meta = getSegMeta(s, seg, variant);
      if (meta) break;
    }
    convoyProbe(`prepareConvoySegment(${levelName}) convoy_drive meta ${meta ? "就绪" : "6s 超时（用 fallbackSpec）"}`);
  }
  // seed 带手动重生成 bump（regenerateSegmentMap）：同一段点「重新生成」要出不同的图
  const spec: SegmentSpec = meta
    ? { ...meta, seed: Number(meta.seed || 0) + variant * 1019 + (segSeedBump.get(levelName) || 0) * 104729 }
    : fallbackSpec(seg);
  // ★ 副本感应圈（2026-12-14）：agent 没指定就程序兜底 0~3 个
  await augmentSpecDungeons(spec);
  if (!built.has(levelName)) {
    const b = buildSegmentTiled(spec);
    built.set(levelName, b);
  }
  const b = built.get(levelName)!;
  registerStoryMapFile(levelName, b.tiled);
  // ⚠ 这里**不要** bump segmentRev：此刻专属图集（B 包 / proto / 样例）的图片还没加载完，
  //   提前触发渲染重建会把空图集烘焙进缓存 → 实测整片橙色/物品栏拼图。
  //   各生成分支在覆盖注册（图集就绪）后自己会 bump；等待回包的分支（agent图）期间
  //   渲染层继续用旧地图（图层与图集自洽），回包覆盖时再生效。
  // ★ 地形 agent：确定性拼装先行，agent 出图后异步合并覆盖（前景路径同样触发）
  void requestSegmentTerrain(levelName);
  // ★ 路段信息 agent：叙述 + 分叉文案（失败静默回落确定性文案）
  requestRoadsectionInfo(levelName, getS);
  // ★ 修正2：进段即后台预生成上一段（向后走对称 pregenNextSegment）——
  //   玩家在本段走路的时间足够备好，到左端「← 返回上一段路」门口即就绪
  pregenPrevSegment(levelName, getS);
  // 宝箱（含安全段伏击标记）落宿主账本：开箱由宿主结算 / 刷怪
  // ★ 存档权威时序（2026-12-10）：先等存档判定再发账本——存档命中时 b.chests 已被
  //   存档坐标替换，宝箱不会按新 spec 的宽度错位。segSaveKnown 记忆「确认无存档」
  //   的段，首玩不重复白等（读库 race 上限 2.5s，命中通常 <300ms）。
  const saveKey0 = imgKey(levelName);
  // ★ 手动重新生成期间不读旧档（与 requestSegmentTerrain 同口径）
  if (saveKey0 && !regenNoSave.has(saveKey0) && !segSaveKnown.has(saveKey0)) await loadSavedSegmentMap(levelName, saveKey0);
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
  // ★ 背景模式「兜底」（2026-12-12 路段.生成模式.md）：用**已生成的预置天空图**
  //   （convoy/assets/sky/sky-{day,dusk,night,wasteland}.jpg，渲染层 FALLBACK_SKIES），
  //   不是「保留当前 AI 图」——这里返回 null 让渲染层走预置天空。
  if (getSegmentBgMode() === "fallback") return null;
  // 分叉变体没有专属图时复用主段图（同一条路，天空一致）
  const url = segImageState.cache[key] || segImageState.cache[String(parseSegmentLevel(levelName)!.seg)];
  if (!url) return null;
  return ensureImg(url);
}

/** 生图构图约束（design.背景图与地图结合.md）：只取上半幅当天空，下半留给像素地图 */
const SKY_COMPOSE = "。构图要求：地平线位于画面高度50%处，上半部分为天空与远景；下半部分为空旷的纯色地面，不画任何建筑、人物、车辆或地面细节。";

/** 触发路段背景生图（有 meta 且无图时；分叉变体带 "#k" key）
 *  ★ 2026-12-12 路段.生成模式.md：背景模式 fallback = 「用已生成的背景图」→ 不发 AI 请求，
 *    画面走**预置天空图**（sky-{day,dusk,night,wasteland}.jpg，见 getSegmentBackground）。 */
export async function requestSegmentBackground(levelName: string): Promise<void> {
  const key = imgKey(levelName);
  if (!key) return;
  const st = segImageState.status[key];
  if (segImageState.cache[key] || st === "pending" || st === "failed") return;
  if (getSegmentBgMode() === "fallback") return;      // 兜底：不调 AI，用预置天空图
  // ★ 2026-12-10：所有生图入口统一先读一次旧图（pluginData convoy_img:<seg>）。
  //   刷新/重进后 cache 是内存态全空，不恢复就会把已存的图当没图、重发 AI 生图。
  if (await restoreSegmentImage(key)) return;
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

/**
 * ★ 修正2（2026-12-06）后台预生成上一段（进段时调用，向后走对称 pregenNextSegment）：
 *   convoy_drive pregen 拉上一段 meta → 拼装注册 → 地形层/背景图后台备好。
 *   玩家走到左端「← 返回上一段路」时上一段已就绪（switchLevel 闸门兜底）。
 */
export function pregenPrevSegment(currentLevelName: string, getS: () => any): void {
  const ref = parseSegmentLevel(currentLevelName);
  // ★ 2026-12-12 有符号段轴：没有段号下限了——seg=0 的上一段是 convoySeg-1，
  //   seg=-1 的上一段是 convoySeg-2 …（后向链每一步都是新路段）。
  if (!ref) return;
  const lv = segmentLevelName(ref.seg - 1);
  if (built.has(lv)) return;                // 已备好（走过 / 预生成过 / 存档读回）
  void ensureSegmentMeta(lv, getS, true).then((b) => {
    if (b) requestSegmentBackground(lv);
  }).catch(() => { /* 预生成失败静默：左端触发时 switchLevel 兜底现场准备 */ });
}

/** 读当前段下一段的候选关卡名列表：岔路骨架 ≥2 条 → 主段+变体多候选；否则单候选直走 */
export function nextSegmentCandidates(levelName: string, getS: () => any): string[] {
  const ref = parseSegmentLevel(levelName);
  if (!ref) return [];
  const s = getS();
  const cur = getSegMeta(s, ref.seg, ref.variant);
  const n = ref.seg + 1;
  // ★ 修正2：宿主每段带 forks 骨架（1~3 条，meta.forks）→ 岔路信息恒有；
  //   数量 1 时单候选（右端直走不弹窗）；旧宿主无 meta.forks 回退 encounter==="fork" + state.fork
  const fr = Array.isArray(cur?.forks) && cur.forks.length
    ? cur.forks
    : (cur && cur.encounter === "fork" && Array.isArray(s?.fork) ? s.fork : []);
  const labels = fr.slice(0, 3).map((f: any) => String(f?.name || f?.label || f?.title || "岔路"));
  if (labels.length > 1) return labels.map((_: string, i: number) => segmentLevelName(n, i === 0 ? 0 : i));
  return [segmentLevelName(n)];
}

/**
 * 后台预生成下一段（进段成功后调用，fire-and-forget）：
 *   - 普通段：convoy_drive target N+1 → meta + 生图；
 *   - 分叉段：convoy_fork 拿选项 → convoy_drive（带 variant）逐个拼装 → 各自生图（≤3 张）。
 */
export function pregenNextSegment(currentLevelName: string, getS: () => any): void {  const ref = parseSegmentLevel(currentLevelName);
  if (!ref) return;
  const s = getS();
  const cur = getSegMeta(s, ref.seg, ref.variant);
  const n = ref.seg + 1;
  const isFork = !!cur && cur.encounter === "fork";
  const kick = () => {
    // ★ 修正2：登记预生成状态（岔路 UI 显示 生成中/就绪/失败，失败可单条重新生成）
    for (const lv of nextSegmentCandidates(currentLevelName, getS)) {
      trackForkPregen(lv, getS);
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
    const spec: SegmentSpec = { ...meta, seed: Number(meta.seed || 0) + ref.variant * 1019 + (segSeedBump.get(levelName) || 0) * 104729 };
    // ★ 副本感应圈（2026-12-14）：预生成路径同样要补齐，否则预生成的段没有副本入口
    await augmentSpecDungeons(spec);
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
  // ★ 2026-12-10：兜底模式（用预置天空图，根本不发 AI 生图）不该等图——
  //   旧逻辑这里死等 cache/status，而 fallback 下两者永远为空 → 白等满 45s。
  if (getSegmentBgMode() === "fallback") return true;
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
  // ★ 2026-12-10：requestSegmentBackground 内部已先读旧图（见该函数），命中则不再发 AI 生图。
  //   兜底模式下 isSegmentReady 跳过图判定，立即放行。
  await requestSegmentBackground(levelName);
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
import { dropFreshBySeg, npcPanelInject } from "./npcStore";
import { getStoryMapEntry } from "../storyMap";
import { resolveAssetPath } from "../assets";
import { ref } from "vue";

interface TerrainRef { id: string; name?: string; palette?: Record<string, number>; [k: string]: any }

const terrainCache: { list: any[] | null; refs: Record<string, TerrainRef> } = { list: null, refs: {} };

/** ★ 取证探针（2026-12-12）：全链路关键日志写 window.__convoyProbe（环形 200 条），
 *  bsk/控制台直接读，不用翻 console 过滤。 */
export function convoyProbe(msg: string): void {
  try {
    const w = window as any;
    if (!Array.isArray(w.__convoyProbe)) w.__convoyProbe = [];
    w.__convoyProbe.push(`${Date.now() % 1000000} ${msg}`);
    if (w.__convoyProbe.length > 200) w.__convoyProbe.splice(0, w.__convoyProbe.length - 200);
    console.info(`[convoy-probe] ${msg}`);
  } catch { /* 探针永不抛错 */ }
}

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
    if (entry != null && typeof entry === "object") {
      convoyProbe(`readTerrainFile(${file}) bundle 命中 ${path}`);
      return entry;
    }
  }
  const story = devStoryName();
  // ★ 路径按段编码（只编码各段，保留分隔符 "/"）：原来对整条 file 做 encodeURIComponent
  //   → "terrain-sample/index.json" 变成 "terrain-sample%2Findex.json"，
  //   服务端无法路由 → **terrain-sample/index.json 永远 404** → 多样例索引形同虚设
  //   （实测：明明有 3 张候选，却只用了单文件 void.json）。
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  if (story) {
    for (const dir of ["maps/terrain", "maps"]) {
      try {
        const r = await fetch(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/${dir}/${enc(file)}`);
        convoyProbe(`readTerrainFile(${file}) story-data ${dir} → HTTP ${r.status}`);
        if (!r.ok) continue;
        const data = await r.json();
        if (data != null && typeof data === "object") return data;
      } catch { /* try next */ }
    }
  }
  // ★ 2026-12-12 插件自带兜底地形（安装态修复，最后一道）：故事地图集里没有 maps/terrain/*
  //   （用户测试「通天传授-收徒系统」这种空地图集故事 → 404 →
  //    「路段地图生成失败：读不到地形参考（terrain-list.json 缺失或该段无匹配地形）」）。
  //   插件包内自带一份完整地形参考（vue/public/maps/ → 构建进 ui/ → 随插件安装），
  //   按插件内相对路径读（安装态走 getAsset 的 ui/ 前缀）。
  //   ★ 布局两套都要试：maps/terrain/<file>（地形参考）与 maps/<file>
  //     （样例 terrain-sample/*.json 在包内是 public/maps/terrain-sample/ 布局——
  //      之前只试 maps/terrain/ → 样例 json 安装态永远 miss →「该地形没有样例图」）。
  for (const p of [`maps/terrain/${file}`, `maps/${file}`]) {
    try {
      const url = resolveAssetPath(p);
      const r = await fetch(url);
      convoyProbe(`readTerrainFile(${file}) getAsset ${p} → HTTP ${r.status}`);
      if (!r.ok) continue;
      const data = await r.json();
      if (data != null && typeof data === "object") return data;
    } catch (e) {
      convoyProbe(`readTerrainFile(${file}) getAsset ${p} 异常 ${String(e)}`);
    }
  }
  convoyProbe(`readTerrainFile(${file}) 全部候选 miss`);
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

/** ★ M1（2026-12-06）L0：默认设计单（零 LLM）编译成图块层并覆盖注册。
 *  每个地形有自己的预设布局（路面材质/密带/地标），立刻替掉「裸拼装器六地形一个样」；
 *  agent（M2 起为设计单）结果到达后仍按原契约覆盖。编译断言失败 → 静默保持原图。 */
function applyComposedDefault(levelName: string, b: BuiltSegment, key: string, terrainRef: TerrainRef): boolean {
  const pal = (terrainRef.palette || {}) as Palette;
  if (!pal.grass || !pal.dirt || !pal.tree) return false;
  const seed = (Number(b.spec?.seed) || 0) ^ (String(terrainRef.id || "").length * 2654435761);
  try {
    const bp = defaultBlueprint(String(terrainRef.id || ""), b.spec as any, seed);
    const res = compose(bp, { width: b.width, height: b.height || 20, seed });
    const mats = composeLayers(res, terrainRef as any, bp.road.surface, seed, "A");
    const tiled: any = JSON.parse(JSON.stringify(b.tiled));
    if ((mats as any).tilesetB) tiled.tilesets = [(mats as any).tilesetB];   // ★ B 包：自带专属图集
    for (const l of Array.isArray(tiled.layers) ? tiled.layers : []) {
      if (l?.type !== "tilelayer") continue;
      const nm = String(l.name || "").toLowerCase();
      if (nm === "ground") l.data = mats.ground;
      else if (nm === "props" || nm === "decor") l.data = mats.props;
    }
    tiled.ignoreTileFlags = true;
    tiled.blockedCells = res.blocked;
    tiled.layout = (res as any).layout;   // ★ 布局随图携带（2026-12-09 配置化）
    applyAnchors(tiled, res.anchors);
    b.tiled = tiled;
    registerStoryMapFile(levelName, tiled);
    segmentRev.value++;
    console.info(`[convoy] 段 ${key} 使用 L0 默认设计单（terrain=${terrainRef.id}），agent 结果到达后再覆盖`);
    return true;
  } catch (e) {
    if (e instanceof ComposeError) console.warn(`[convoy] 段 ${key} L0 编译断言失败 → 保持拼装器原图：`, e.message);
    else console.warn(`[convoy] 段 ${key} L0 编译异常 → 保持拼装器原图：`, e);
    return false;
  }
}

/** 触发地形 agent：拿到参考地形后发 ai_generate_segment_terrain（带 spec 摘要与目标宽度）。
 *  ★ 2026-12-05 样例图概率：按「样例图概率」设置掷骰，命中且该地形有样例地图
 *  （maps/terrain-sample/<id>.json，插画切片）时直接用样例图块层（裁中间 20 行 + 横向循环
 *  平铺到段宽，对象层保留拼装产物），不调 LLM；未命中 / 无样例 / 校验不过 → 照旧发 agent。
 *  ★ 2026-12-12 路段.生成模式.md：新增「路段模式」全局设置（概率/agent/agent图/兜底/样例），
 *    非 auto 时**强制走指定路径**（不再掷骰），作用于重新生成与新路段生成。 */
export async function requestSegmentTerrain(levelName: string): Promise<void> {
  const b = getBuiltSegment(levelName);
  const key = imgKey(levelName);
  if (!b || !key) return;
  if (terrainRequested.has(key)) return;
  // ★ 地形参考（只读文件、零 LLM）提前加载并登记：存档命中时也会走到这里，
  //   否则面板「地形类型」在读档的段上永远显示「—」（2026-12-12 实测）。
  const refP = loadTerrainRef(b.spec);
  void refP.then((r) => {
    // ★ 只更新来源信息（地形类型），不碰 segmentRev（避免图集未就绪时触发渲染重建）
    if (r && !terrainRefByKey.has(key)) { terrainRefByKey.set(key, r); segSourceRev.value++; }
  }).catch(() => { /* 读不到就留空 */ });
  // ★ 数据库存档优先：该段已生成过成图 → 直接载入（刷新/重进不重新生成，观感一致零等待）
  //   ★ 2026-12-12：手动「重新生成路段地图」期间（regenNoSave）**不读档**——
  //   旧实现只靠 deleteSavedSegmentMap 删档，pluginData.remove 没生效（通道超时/失败）时
  //   会读回旧档直接 return → 重新生成实际没重新生成（实测：模式选「兜底」来源仍是 ai）。
  if (regenNoSave.has(key)) {
    regenNoSave.delete(key);
  } else {
    const saveHit = await loadSavedSegmentMap(levelName, key);
    if (saveHit === true) { terrainRequested.add(key); return; }
    if (saveHit === "timeout") return;   // 读取超时不下结论：本轮不生成（防覆盖真存档），下次再试
  }
  // 并发去重：prepareConvoySegment / ensureSegmentMeta（pregen）可能同段同发，只跑一次生成流
  const inflight = segGenInflight.get(key);
  if (inflight) return inflight;
  const run = (async () => {
    let terrainRef: TerrainRef | null = null;
    try { terrainRef = await refP; } catch { terrainRef = null; }
    if (!terrainRef) {
      // ★ 2026-12-12：没有地形参考 → 什么都不生成，必须让用户知道（原来静默 return）
      noteSegGenState(key, "failed", "读不到地形参考（terrain-list.json 缺失或该段无匹配地形）");
      return;
    }
    terrainRequested.add(key);
    terrainRefByKey.set(key, terrainRef);
    // ── 路段模式（2026-12-12 路段.生成模式.md）：非 auto 时强制走指定路径 ──
    const mode = await loadSegmentMapMode();
    if (mode === "sample") {
      const tid = String(terrainRef.id || "");
      if (await applySampleTerrain(levelName, b, key, tid)) {
        noteSegSource(key, "sample");
        persistSegmentMap(levelName, "sample");
        // ★ 说明用的是哪张样例 + 该地形有几张候选（只有 1 张时"重新生成"换不了图，要讲清）
        const nm = String(lastSampleByKey.get(key) || tid);
        const cnt = Number(lastSampleCountByKey.get(key) || 1);
        noteSegGenState(key, "ok", cnt > 1
          ? `已使用样例图 ${nm}（该地形共 ${cnt} 张候选）`
          : `已使用样例图 ${nm}（该地形仅此 1 张，重新生成会换布局但不换图）`);
        return;
      }
      // ★ 样例缺失要**明确报错**（用户原话：「失败了也不应该啥也不提示」）
      console.warn(`[convoy] 段 ${key} 指定「样例」模式但该地形无样例图 → 回落 agent 设计单`);
      noteSegGenState(key, "failed", `该地形「${tid || "未知"}」没有样例图（maps/terrain-sample/${tid}.json 缺失），已回落到 agent 设计单`);
      agentSheetTail(levelName, b, key, terrainRef);
      return;
    }
    if (mode === "proto") {
      // agent 图：宿主生 16:9 原型插画 → 前端切片 → 专属图集覆盖注册（失败静默回落 agent）
      protoPendingMeta.set(key, { levelName, b, terrainRef });
      protoPolledDone.delete(key);     // ★ 新一轮：允许再次轮询到本轮回包
      noteSegGenPending(key, "正在生成 agent 图（16:9 原型插画）…");
      sendTick("ai_generate_segment_proto", { seg: key, width: b.width, spec: { ...b.spec }, terrainRef });
      pollProtoStatus();               // ★ 启动 pluginData 轮询取回包（state 推送拿不到）
      return;
    }
    if (mode === "agent") {
      noteSegGenPending(key, "正在等待 agent 设计单…");
      agentSheetTail(levelName, b, key, terrainRef);
      return;
    }
    if (mode === "fallback") {
      // 兜底：只用确定性兜底方案（L0 默认设计单编译成图块层），**不调 LLM**
      noteSegGenState(key, "ok");
      if (applyComposedDefault(levelName, b, key, terrainRef)) {
        noteSegSource(key, "fallback");
        persistSegmentMap(levelName, "fallback");
      } else {
        noteSegSource(key, "fallback");   // 编译断言失败 → 保持拼装器原图（同样是兜底）
        persistSegmentMap(levelName, "fallback");
      }
      return;
    }
    // ── auto（概率，默认）：样例 40% → 原型切图 30% → agent 设计单（余量）──
    //   探针：__forceSample true/false 强制样例/agent；__forceProto true 强制原型切图
    const force = (window as any).__forceSample;
    const forceProto = (window as any).__forceProto;
    const rate = await loadSampleRate();
    const hit = force === true || (force !== false && forceProto !== true && Math.random() < rate);
    if (hit && await applySampleTerrain(levelName, b, key, String(terrainRef.id || ""))) {
      noteSegSource(key, "sample");
      persistSegmentMap(levelName, "sample");
      noteSegGenState(key, "ok");
      return;                                     // 样例已覆盖注册，不调 agent
    }
    if (forceProto === true || (force !== true && force !== false && rate < 1 && Math.random() < (await loadProtoRate()) / (1 - rate))) {
      // ★ 原型切图路径：宿主生 16:9 原型插画 → 前端 canvas 切片 → 专属图集覆盖注册；
      //   失败（回包 failed / 切片坏）静默回落 agent 设计单路径（protoPendingMeta 留回退上下文）
      protoPendingMeta.set(key, { levelName, b, terrainRef });
      protoPolledDone.delete(key);     // ★ 新一轮：允许再次轮询到本轮回包
      noteSegGenPending(key, "正在生成 agent 图（16:9 原型插画）…");
      sendTick("ai_generate_segment_proto", { seg: key, width: b.width, spec: { ...b.spec }, terrainRef });
      pollProtoStatus();               // ★ 启动 pluginData 轮询取回包（state 推送拿不到）
      return;
    }
    noteSegGenPending(key, "正在等待 agent 设计单…");
    agentSheetTail(levelName, b, key, terrainRef);
  })().catch((e) => {
    // ★ 生成流抛错 → 登记失败原因（原来完全静默）
    noteSegGenState(key, "failed", `生成流程异常：${String(e?.message || e)}`);
  }).finally(() => { segGenInflight.delete(key); });
  segGenInflight.set(key, run);
  return run;
}

/** ★ V2：agent 设计单路径尾段（L0 默认设计单先行 + 发 ai_generate_segment_terrain）；
 *  原型切图失败回落时也走这里 */
function agentSheetTail(levelName: string, b: BuiltSegment, key: string, terrainRef: TerrainRef): void {
  // ★ M3：白名单单源 = palette ∪ tiles（合并过滤用，避免新 gid 被清 0 出洞）
  terrainAllowed.set(key, allowedGids(terrainRef as any));
  // ★ M1：L0 默认设计单先覆盖（零 LLM、按地形分化）；agent 结果到达后按原契约再覆盖
  if (applyComposedDefault(levelName, b, key, terrainRef)) {
    const src = (b.tiled as any)?.tilesets?.[0]?.image ? "default+B" : "default";
    noteSegSource(key, src);
    persistSegmentMap(levelName, src);
  } else {
    noteSegSource(key, "default");
  }
  sendTick("ai_generate_segment_terrain", {
    seg: key,
    width: b.width,
    spec: { ...b.spec },
    terrainRef,
  });
}
/** proto 路径在途上下文（失败回落 agent 设计单用） */
const protoPendingMeta = new Map<string, { levelName: string; b: BuiltSegment; terrainRef: TerrainRef }>();
const terrainRequested = new Set<string>();
const segGenInflight = new Map<string, Promise<void>>();
/** ★ 手动「重新生成路段地图」期间的段 key：本轮生成流**不读旧存档**（2026-12-12） */
const regenNoSave = new Set<string>();
/**
 * ★ 手动「重新生成路段地图」的**起始时刻**（key → 毫秒时间戳）。
 *   该时刻之前落下的存档一律视为**过期档**，读档时直接忽略：
 *   根因——`pluginData.remove` 删档不可靠（通道超时/失败），旧档删不掉；
 *   而重新生成后的读档分支又会把它读回并 `registerStoryMapFile` 覆盖刚生成的新图
 *   （实测：样例模式点「重新生成路段地图」→ 新样例图生成成功后，
 *     紧接着「载入数据库存档（sample）」把旧图顶回去 → 看起来像"重新生成失败"）。
 *   时间戳判定不依赖删除是否成功，比「消费一次就作废」的标记可靠。
 */
const regenAt = new Map<string, number>();

/** ★ 路段地图生成状态（key → {state, reason, at}）：失败必须对用户可见，不能静默 */
export type SegGenState = "idle" | "pending" | "ok" | "failed";
const segGenStateMap = new Map<string, { state: SegGenState; reason: string; at: number }>();
/** 状态变化计数（Vue 响应式）：面板/提示读它刷新 */
export const segGenStateRev = ref(0);
/** 登记生成状态（ok / failed 带原因 / pending） */
function noteSegGenState(key: string, state: SegGenState, reason = ""): void {
  // 进入终态（ok/failed）→ 撤掉 pending 超时计时器
  if (state !== "pending") {
    const t = segGenPendingTimer.get(key);
    if (t) { window.clearTimeout(t); segGenPendingTimer.delete(key); }
  }
  segGenStateMap.set(key, { state, reason, at: Date.now() });
  segGenStateRev.value++;
}

/** ★ 等待类（pending）状态的超时兜底：agent/proto 通道若一直不回，
 *   状态不能永远停在「生成中」——超时后要明确说"没等到回包"。
 *   ★ 文案要点（2026-12-12）：这是**通道无回包**，不等于"生成失败"，
 *     要点明去哪儿看真实错误（宿主日志 / agentRun 接口），别让用户以为是 AI 拒绝。 */
const segGenPendingTimer = new Map<string, number>();
function noteSegGenPending(key: string, reason: string, timeoutMs = 90000): void {
  noteSegGenState(key, "pending", reason);
  const old = segGenPendingTimer.get(key);
  if (old) window.clearTimeout(old);
  segGenPendingTimer.set(key, window.setTimeout(() => {
    segGenPendingTimer.delete(key);
    const cur = segGenStateMap.get(key);
    if (cur && cur.state === "pending") {
      noteSegGenState(key, "failed",
        `${reason.replace(/…$/, "")}：${Math.round(timeoutMs / 1000)}s 内没收到宿主回包（通道未返回，不等于 AI 拒绝出图）。` +
        `请查宿主日志的 PluginAiChannel/image 段或 /plugin/agentRun 响应，或先改用其它路段模式`);
    }
  }, timeoutMs));
}
/** 读某段的生成状态（面板显示 + 失败提示用） */
export function getSegGenState(levelName: string): { state: SegGenState; reason: string } {
  const key = imgKey(levelName);
  const s = key ? segGenStateMap.get(key) : undefined;
  return { state: s?.state || "idle", reason: s?.reason || "" };
}
/** segKey → 命中的参考地形（agent 合并 / 图集降级时要按地形重上色） */
const terrainRefByKey = new Map<string, TerrainRef>();

/** ★ M3：segKey → gid 白名单（palette ∪ tiles 单源）；合并过滤用，缺失回退旧静态集合 */
const terrainAllowed = new Map<string, Set<number>>();

/** ★ 覆盖注册修订号（2026-12-06 M0）：任一路段的图块层被覆盖（样例/agent）即 +1。
 *  App.vue watch 它重建当前关卡的渲染与碰撞——registerStoryMapFile 只换地图包对象，
 *  getTiledRaw() / 烘焙缓存 / 碰撞网格还是旧数据，覆盖在进段后到达时新图永不生效（实测）。 */
export const segmentRev = ref(0);

/** 样例专属图集没有语义碰撞标志（切片 gid 会撞上公共图集 blocked id = 隐形墙）→ 只留行带掩码 */
const NO_BLOCKING = new Set<number>();

// ---------- 样例图概率（maps/terrain-sample/<地形id>.json 替代现场生成）----------

const SAMPLE_RATE_KEY = "convoy_settings";
let sampleRateCache: number | null = null;
let protoRateCache: number | null = null;

/** ★ V2（2026-12-08）：convoy_settings 读-改-写合并补丁——修复旧 setSampleRate 整对象覆盖
 *  抹掉 segCacheMax 的 bug；三字段（sampleRate/protoRate/segCacheMax）互不破坏。
 *  ★ 2026-12-12：路段模式/背景模式（字符串）也走这个 key，类型放宽为 any。 */
async function patchSettings(patch: Record<string, any>): Promise<void> {
  try {
    const pd = toonflowJsApi?.pluginData;
    const cur = ((await pd?.get?.(SAMPLE_RATE_KEY)) || {}) as Record<string, any>;
    await pd?.set?.(SAMPLE_RATE_KEY, { ...cur, ...patch });
  } catch { /* 静默 */ }
}

// ---------- ★ 路段生成模式 / 背景模式（2026-12-12 路段.生成模式.md）----------

/**
 * 路段模式（作用于「重新生成路段地图」与新路段生成）：
 *   auto     概率（默认）：样例 40% → 原型切图 30% → agent 设计单（余量）
 *   agent    强制 agent 生路段图 json（发 ai_generate_segment_terrain）
 *   proto    强制 agent 图（先原型插画后切图，ai_generate_segment_proto）
 *   fallback 兜底（确定性兜底方案，零 LLM）
 *   sample   样例（用该地形的样例图路段 json）
 */
export type SegmentMapMode = "auto" | "agent" | "proto" | "fallback" | "sample";
/** 背景模式：auto 概率（默认）/ agent 强制 AI 生成 / fallback 兜底（用已生成的背景图，不再生成） */
export type SegmentBgMode = "auto" | "agent" | "fallback";

const MAP_MODES: SegmentMapMode[] = ["auto", "agent", "proto", "fallback", "sample"];
const BG_MODES: SegmentBgMode[] = ["auto", "agent", "fallback"];
let mapModeCache: SegmentMapMode | null = null;
let bgModeCache: SegmentBgMode | null = null;

export async function loadSegmentMapMode(): Promise<SegmentMapMode> {
  if (mapModeCache) return mapModeCache;
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(SAMPLE_RATE_KEY);
    const m = String((v as any)?.mapMode || "") as SegmentMapMode;
    if (MAP_MODES.includes(m)) mapModeCache = m;
  } catch { /* 静默用默认 */ }
  return mapModeCache || "auto";
}
export function getSegmentMapMode(): SegmentMapMode { return mapModeCache || "auto"; }
export function setSegmentMapMode(m: SegmentMapMode): void {
  if (!MAP_MODES.includes(m)) return;
  mapModeCache = m;
  segSourceRev.value++;         // ★ 面板「路段模式（设置：x）」即时重算（不碰渲染重建）
  void patchSettings({ mapMode: m });
}
export async function loadSegmentBgMode(): Promise<SegmentBgMode> {
  if (bgModeCache) return bgModeCache;
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(SAMPLE_RATE_KEY);
    const m = String((v as any)?.bgMode || "") as SegmentBgMode;
    if (BG_MODES.includes(m)) bgModeCache = m;
  } catch { /* 静默用默认 */ }
  return bgModeCache || "auto";
}
export function getSegmentBgMode(): SegmentBgMode { return bgModeCache || "auto"; }
export function setSegmentBgMode(m: SegmentBgMode): void {
  if (!BG_MODES.includes(m)) return;
  bgModeCache = m;
  segSourceRev.value++;         // ★ 面板「路段背景模式（设置：x）」即时重算（不碰渲染重建）
  segImageState.rev++;          // ★ 面板「背景图/使用兜底图」与缩略图即时重算（切换立即反映到画面）
  void patchSettings({ bgMode: m });
}

// ---------- ★ 路段出生点安全区开关（2026-12-21 用户定：默认无安全区，设置里勾选才开）----------
// 开启后：路段出生点（PLAYER/SPAWN_POINT）周围 SEG_SPAWN_SAFE_R_M 米为安全区——
// 玩家在圈内野怪不追不攻、圈内的怪被推出、刷怪点被推离。App.activeSafeZones /
// publishSafeZones / localEnemiesPayload（宿主 entry.js AI）三处共用此开关。

let segSafeZoneCache: boolean | null = null;

export async function loadSegmentSafeZone(): Promise<boolean> {
  if (segSafeZoneCache != null) return segSafeZoneCache;
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(SAMPLE_RATE_KEY);
    segSafeZoneCache = (v as any)?.segSafeZone === true;
  } catch { /* 静默用默认（无安全区） */ }
  return segSafeZoneCache;
}
export function getSegmentSafeZone(): boolean { return segSafeZoneCache === true; }
export function setSegmentSafeZone(on: boolean): void {
  segSafeZoneCache = on === true;
  segSourceRev.value++;         // ★ 面板开关即时反映（与 mapMode/bgMode 同一刷新钩子）
  void patchSettings({ segSafeZone: on === true });
}

/** segKey → 该段**实际**用的路段图来源（样例/agent/agent图/兜底/默认设计单…），面板显示用 */
const segSourceByKey = new Map<string, string>();
/**
 * ★ 来源信息专用修订号（2026-12-12）：**不要**用 segmentRev 通知来源变化——
 *   segmentRev 会触发渲染层重建，而此刻专属图集（B 包 / proto / 样例）的图片往往还没加载完，
 *   提前重建会把半成品烘焙进缓存（实测：整片橙色 / 物品栏拼图 / B 包重复纹理）。
 */
export const segSourceRev = ref(0);
function noteSegSource(key: string, source: string): void {
  segSourceByKey.set(key, source);
  segSourceRev.value++;
}

/**
 * ★ 当前路段的来源信息（2026-12-12 路段.生成模式.md「增加显示的当前路段信息」）：
 *   地形类型 / 路段图名称 / 路段模式 / 路段背景模式
 */
export function segmentSourceInfo(levelName: string): {
  terrainId: string; terrainName: string;
  mapName: string; mapSource: string; mapMode: SegmentMapMode;
  bgSource: string; bgMode: SegmentBgMode;
} {
  void segImageState.rev;
  void segSourceRev.value;      // ★ 来源信息依赖专用修订号（不触发渲染重建）
  const key = imgKey(levelName);
  const ref = key ? parseSegmentLevel(levelName) : null;
  const tref = key ? terrainRefByKey.get(key) : null;
  const b = getBuiltSegment(levelName);
  const hasImg = key ? !!segmentImageInfo(levelName).hasImage : false;
  const imgStatus = key ? (segImageState.status[key] || segImageState.status[String(ref?.seg ?? "")] || "none") : "none";
  return {
    terrainId: String(tref?.id || ""),
    terrainName: String(tref?.name || ""),
    // 路段图名称：存档 key（#段·变体）+ 模板 id（宿主路段模板名）
    mapName: key ? `#${key}${b?.spec?.templateId ? ` · ${b.spec.templateId}` : ""}` : "",
    mapSource: key ? (segSourceByKey.get(key) || "") : "",
    mapMode: getSegmentMapMode(),
    bgSource: getSegmentBgMode() === "fallback" ? "fallback" : (hasImg ? "ai" : (imgStatus === "pending" ? "pending" : "fallback")),
    bgMode: getSegmentBgMode(),
  };
}

/** 读「样例图概率」（0~1，默认 0.4，V2 调整）：pluginData convoy_settings.sampleRate，module 级缓存 */
async function loadSampleRate(): Promise<number> {
  if (sampleRateCache != null) return sampleRateCache;
  try {
    const pd = toonflowJsApi?.pluginData;
    const v = await pd?.get?.(SAMPLE_RATE_KEY);
    const n = Number(v?.sampleRate);
    if (Number.isFinite(n) && n >= 0 && n <= 1) sampleRateCache = n;
  } catch { /* 静默用默认 */ }
  return sampleRateCache != null ? sampleRateCache : 0.4;
}

/** 保存样例图概率（SystemPanel 设置页调用；立即生效于后续路段） */
export function setSampleRate(rate: number): void {
  const n = Math.max(0, Math.min(1, Number(rate) || 0));
  sampleRateCache = n;
  void patchSettings({ sampleRate: n });
}

/** 读当前概率（设置 UI 回显用） */
export function getSampleRate(): number {
  return sampleRateCache != null ? sampleRateCache : 0.4;
}

/** ★ V2（2026-12-08）：「原型切图概率」（0~1，默认 0.3）：样例未命中后的第二掷（剩余空间折算整段 30%） */
async function loadProtoRate(): Promise<number> {
  if (protoRateCache != null) return protoRateCache;
  try {
    const pd = toonflowJsApi?.pluginData;
    const v = await pd?.get?.(SAMPLE_RATE_KEY);
    const n = Number(v?.protoRate);
    if (Number.isFinite(n) && n >= 0 && n <= 1) protoRateCache = n;
  } catch { /* 静默用默认 */ }
  return protoRateCache != null ? protoRateCache : 0.3;
}
export function setProtoRate(rate: number): void {
  const n = Math.max(0, Math.min(1, Number(rate) || 0));
  protoRateCache = n;
  void patchSettings({ protoRate: n });
}
export function getProtoRate(): number {
  return protoRateCache != null ? protoRateCache : 0.3;
}

// ---------- 缓存路段量（修正2：路段页签数字控制，存 convoy_settings.segCacheMax）----------

let segCacheMaxCache: number | null = null;

/** 读「缓存路段量」（1~30，默认 10）；module 级缓存 */
export async function loadSegCacheMax(): Promise<number> {
  if (segCacheMaxCache != null) return segCacheMaxCache;
  try {
    const pd = toonflowJsApi?.pluginData;
    const v = await pd?.get?.(SAMPLE_RATE_KEY);
    const n = Number(v?.segCacheMax);
    if (Number.isFinite(n) && n >= 1 && n <= 30) segCacheMaxCache = Math.round(n);
  } catch { /* 静默用默认 */ }
  return segCacheMaxCache != null ? segCacheMaxCache : SEG_SAVE_MAX_DEFAULT;
}

/** 保存缓存路段量（1~30 立即生效于后续淘汰）；合并写不破坏同 key 其它字段 */
export function setSegCacheMax(n: number): void {
  const v = Math.max(1, Math.min(30, Math.round(Number(n) || SEG_SAVE_MAX_DEFAULT)));
  segCacheMaxCache = v;
  void patchSettings({ segCacheMax: v });
}

/** 读当前缓存路段量（UI 回显用） */
export function getSegCacheMax(): number {
  return segCacheMaxCache != null ? segCacheMaxCache : SEG_SAVE_MAX_DEFAULT;
}

// ---------- 岔路（分叉变体）预生成状态（修正2：生成中/就绪/失败 + 单条重新生成）----------

export type ForkPregenStatus = "pending" | "ready" | "failed";
/** key = 变体关卡名（"convoySeg5#2"）→ 预生成状态 */
const forkPregen = new Map<string, ForkPregenStatus>();
/** 状态变化计数（Vue 响应式）：岔路 UI 读它刷新 */
export const forkPregenRev = ref(0);

/** 读某变体的预生成状态（未登记 → "pending"，说明还没被 pregen 触发过） */
export function getForkPregenStatus(levelName: string): ForkPregenStatus {
  return forkPregen.get(String(levelName || "")) || "pending";
}

/** 登记某变体的预生成：状态 pending → ready/failed（ensureSegmentMeta 完成/超时即更新） */
function trackForkPregen(levelName: string, getS: () => any): void {
  forkPregen.set(levelName, "pending");
  forkPregenRev.value++;
  void ensureSegmentMeta(levelName, getS, true).then((b) => {
    forkPregen.set(levelName, b ? "ready" : "failed");
    forkPregenRev.value++;
    if (b) {
      requestSegmentBackground(levelName);
      requestRoadsectionInfo(levelName, getS);
    }
  }).catch(() => {
    forkPregen.set(levelName, "failed");
    forkPregenRev.value++;
  });
}

/** 重新生成某条岔路（含变体地图与路段信息；失败重试按钮调用） */
export function regenerateFork(currentLevelName: string, forkIndex: number, getS: () => any): boolean {
  const ref = parseSegmentLevel(currentLevelName);
  if (!ref) return false;
  const n = ref.seg + 1;
  const variant = forkIndex <= 0 ? 0 : forkIndex;
  const lv = segmentLevelName(n, variant);
  const key = imgKey(lv);
  if (!key) return false;
  // ★ 换 seed：与 regenerateSegmentMap 同款 bump——否则点「重新生成」得到一模一样的
  //   确定性拼装图，按钮看起来像假的（agent 不来时尤其明显）
  segSeedBump.set(lv, (segSeedBump.get(lv) || 0) + 1);
  built.delete(lv);
  terrainRequested.delete(key);
  terrainMerged.delete(key);
  atlasDegraded.delete(key);
  segGenInflight.delete(key);   // 同款清并发闸：旧 inflight 还挂着时新请求会被去重吞掉
  void deleteSavedSegmentMap(key);
  void (async () => {
    try { await toonflowJsApi?.pluginData?.remove?.(`convoy_design:${key}`); } catch { /* 设计单重新出 */ }
    const bgKey = key;
    try { delete (segImageState.cache as any)[bgKey]; delete (segImageState.status as any)[bgKey]; } catch { /* 背景图缓存重建 */ }
    trackForkPregen(lv, getS);
  })();
  return true;
}

/** 样例图块层适配段宽：取样例中间 rows 行、横向循环平铺到 segW 列。
 *  ★ phase：横向平铺起点偏移（由段 seed 派生）——同一张样例图重新生成时地面观感也会变，
 *    否则「重新生成路段地图」出来和之前一模一样，用户会以为按钮没生效。 */
function fitSampleLayer(src: any, segW: number, rows: number, phase = 0): number[] | null {
  const data = Array.isArray(src?.data) ? src.data : null;
  const sw = Number(src?.width) | 0, sh = Number(src?.height) | 0;
  if (!data || !sw || !sh || data.length !== sw * sh) return null;
  const top = Math.max(0, Math.min(sh - rows, Math.floor((sh - rows) / 2)));   // 中间 rows 行
  const out: number[] = new Array(segW * rows);
  const off = ((phase % sw) + sw) % sw;
  for (let r = 0; r < rows; r++) {
    const srcRow = (top + r) * sw;
    for (let c = 0; c < segW; c++) {
      out[r * segW + c] = data[srcRow + ((c + off) % sw)] | 0;
    }
  }
  return out;
}

/**
 * ★ 样例/原型图路段的碰撞掩码（2026-12-12 修「路边空气墙」）
 *   根因：样例路径原来用 `segmentBlockedCells(tiled, NO_BLOCKING)` = **通用横向行带掩码**
 *   （行 7~14 可走、其余阻挡）。但插画切片的路面是**斜向/弯曲**的（异空间样例那条蓝色
 *   发光路面斜穿画面）→ 横向行带与视觉路面错位 → 玩家沿弯道走会撞上一堵**看不见的墙**
 *   （你反馈的「路边有空气墙」）。编辑器里看不到，是因为编辑器画的是**样例自带的
 *   blockedCells**（只有荒草甸有，异空间/营地/密林都没有 → 编辑器不画阻挡层）。
 *   修法：
 *     ① 样例自带 blockedCells（长度 = sw*sh）→ 按 fitSampleLayer 的裁剪/平铺规则映射到段网格；
 *     ② 样例没有 → 整幅可走，只挡地平线以上（行 0~1），**绝不再套横向行带**。
 */
function sampleBlockedMask(sample: any, segW: number, segH: number): number[] {
  const sw = Number(sample?.width) | 0;
  const sh = Number(sample?.height) | 0;
  const src = Array.isArray(sample?.blockedCells) ? (sample as any).blockedCells : null;
  const mask = new Array<number>(segW * segH).fill(0);
  if (src && sw > 0 && sh > 0 && src.length === sw * sh) {
    const top = Math.max(0, Math.min(sh - segH, Math.floor((sh - segH) / 2)));
    for (let r = 0; r < segH; r++) {
      const sr = top + r;
      for (let c = 0; c < segW; c++) mask[r * segW + c] = Number(src[sr * sw + (c % sw)]) ? 1 : 0;
    }
    return mask;
  }
  // 无自带掩码 → 只挡地平线（最上 2 行），其余全可走（插画切片本就没有碰撞语义）
  for (let c = 0; c < segW; c++) {
    mask[c] = 1;
    if (segW > 1) mask[segW + c] = 1;
  }
  return mask;
}

/** ★ 多样例索引（2026-12-12）：maps/terrain-sample/index.json（编辑器「另存为样例图」维护，
 *  terrainId → [样例名...]）。缺索引/缺条目回退单文件 <terrainId>.json（存量样例零破坏）。 */
async function sampleCandidates(terrainId: string): Promise<string[]> {
  try {
    const idx: any = await readTerrainFile("terrain-sample/index.json");
    const list = idx?.samples?.[terrainId];
    const names = Array.isArray(list) ? list.filter((x: unknown) => typeof x === "string" && x) : [];
    if (names.length) return names as string[];
  } catch { /* 索引缺失 → 回退旧单文件 */ }
  return [terrainId];
}

/** ★ 段 key → 上次用的样例名：手动「重新生成路段地图」时**避开**它，
 *   换一张候选（否则样例模式下重新生成出来的图和之前一模一样 → 用户以为"失败"）。 */
const lastSampleByKey = new Map<string, string>();
/** ★ 段 key → 该地形的样例候选总数（只有 1 张时重新生成无法换图，提示要说清） */
const lastSampleCountByKey = new Map<string, number>();

/** 用样例图块层覆盖路段：Ground/Props 裁行+循环平铺到段宽（插画切片 gid 不过白名单——
 *  它们指向地图自带图集，渲染层按 tilesets[0].image 加载），对象层保留拼装产物 → 重新注册。
 *  ★ 多样例（2026-12-12）：同地形存多个样例（地形id-时间戳命名，永不互相覆盖），
 *  命中样例图概率时从索引里**随机抽一个**——每段观感不再千篇一律。 */
async function applySampleTerrain(levelName: string, b: { width: number; height: number; tiled: any }, key: string, terrainId: string): Promise<boolean> {
  if (!terrainId) return false;
  const candidates = await sampleCandidates(terrainId);
  lastSampleCountByKey.set(key, candidates.length);
  // ★ 避开上次那张（候选>1 时换一张；只有 1 张则只能用同一张）
  //   —— 手动「重新生成路段地图」必须换图，否则生成的图和之前一模一样 → 用户以为"失败"。
  const avoid = String(lastSampleByKey.get(key) || "");
  const ordered = avoid && candidates.length > 1
    ? [...candidates.filter((c) => c !== avoid), ...candidates.filter((c) => c === avoid)]
    : candidates;
  const start = Math.floor(Math.random() * ordered.length);   // 随机起点 → 多样例均匀抽取
  let sample: any = null;
  let usedName = "";
  for (let i = 0; i < ordered.length; i++) {
    const nm = ordered[(start + i) % ordered.length];
    const s = await readTerrainFile(`terrain-sample/${nm}.json`);
    if (s && Array.isArray(s.layers)) { sample = s; usedName = nm; break; }
  }
  if (!sample || !Array.isArray(sample.layers)) {
    convoyProbe(`applySampleTerrain(${key}) 全部候选 miss（${JSON.stringify(ordered)}）`);
    return false;
  }
  convoyProbe(`applySampleTerrain(${key}) 命中样例 ${usedName}（候选 ${ordered.length} 张）`);
  const segH = b.height || 20;
  // ★ 平铺相位由段 seed 派生 → 同一张样例图在重新生成后地面观感也会变
  const phase = Number((b as any)?.spec?.seed || 0);
  const fitted: any[] = [];
  for (const l of sample.layers) {
    if (l?.type !== "tilelayer") continue;
    const nm = String(l.name || "").toLowerCase();
    if (nm !== "ground" && nm !== "props") continue;
    const data = fitSampleLayer(l, b.width, segH, phase);
    if (!data) return false;
    fitted.push({ name: nm === "ground" ? "Ground" : "Props", width: b.width, height: segH, data });
  }
  if (!fitted.length) return false;
  const tiled: any = JSON.parse(JSON.stringify(b.tiled));
  for (const l of Array.isArray(tiled.layers) ? tiled.layers : []) {
    if (l?.type !== "tilelayer") continue;
    const hit = fitted.find((x) => x.name === String(l.name));
    if (hit) l.data = hit.data;
  }
  // ★ 错乱修复（2026-12-06）：样例 gid 指向样例专属图集（tilesets[0].image，插画切片），
  //   必须把样例的 tilesets 一起带过来 —— 之前只拷图层，样例编号被公共图集解释，
  //   正好画到道具/武器图标行（实测：样例命中段错乱成「物品栏拼图」）。
  if (Array.isArray(sample.tilesets) && sample.tilesets.length && (sample.tilesets[0] as any)?.image) {
    tiled.tilesets = JSON.parse(JSON.stringify(sample.tilesets));
  }
  // ★ npc_ex（2026-12-07）：合并样例对象层实体进段——编辑器摆进地形样例图的
  //   怪/NPC/boss 由此真进场（此前 applySampleTerrain 只取图块层，对象层被丢弃）。
  //   只合并实体类对象（SPAWN/portal/CHEST 由拼装器同义提供，跳过防重复）；
  //   坐标映射与图块层同口径：行裁中间 segH 行、列居中偏移单实例。
  const sampleObjLayer = (sample.layers || []).find((l: any) => l?.type === "objectgroup");
  const asObjLayer = (tiled.layers || []).find((l: any) => l?.type === "objectgroup");
  if (sampleObjLayer && Array.isArray(sampleObjLayer.objects) && asObjLayer && Array.isArray(asObjLayer.objects)) {
    const sw = Number(sample.width) || 58;
    const sh = Number(sample.height) || 24;
    const top = Math.max(0, Math.min(sh - segH, Math.floor((sh - segH) / 2)));
    const colOff = Math.max(0, Math.floor((b.width - sw) / 2));
    const SKIP_TYPES = new Set(["SPAWN_POINT", "LEVEL_TRANSITION", "CHEST"]);
    let maxId = asObjLayer.objects.reduce((m: number, o: any) => Math.max(m, Number(o?.id || 0)), 0);
    for (const o of sampleObjLayer.objects as any[]) {
      const props = Object.fromEntries((o?.properties || []).map((p: any) => [p.name, p.value]));
      const et = String(props.entity_type || "");
      if (!et || SKIP_TYPES.has(et)) continue;
      const row = Math.floor(Number(o.y || 0) / 32) - 1;
      const col = Math.floor(Number(o.x || 0) / 32);
      const newRow = row - top;
      if (newRow < 0 || newRow >= segH) continue;
      maxId += 1;
      asObjLayer.objects.push({
        ...JSON.parse(JSON.stringify(o)),
        id: maxId,
        x: (col + colOff) * 32,
        y: (newRow + 1) * 32,
      });
    }
  }
  // ★ 碰撞以地图级掩码为唯一真相源：样例专属图集不带语义标志 →
  //   掩码用**样例自带的 blockedCells**（没有则整幅可走，只挡地平线），
  //   不再用通用横向行带（那会在斜向/弯曲路面上留下空气墙，见 sampleBlockedMask 注释）。
  tiled.ignoreTileFlags = true;
  tiled.blockedCells = sampleBlockedMask(sample, b.width, segH);
  // ★ 2026-12-08 样例路径**不改**：样例是插画切片（专属图集编号体系，gid 7355 不通用，
  //   硬塞会画成别的贴图 → 隐形墙）；样例路段的阻挡由样例自身语义与编译器掩码表达。
  b.tiled = tiled;
  registerStoryMapFile(levelName, tiled);
  segmentRev.value++;
  console.info(`[convoy] 段 ${key} 使用样例图（terrain-sample/${usedName || terrainId}），跳过地形 agent`);
  lastSampleByKey.set(key, usedName || terrainId);
  noteSegSource(key, "sample");
  persistSegmentMap(levelName, "sample");
  return true;
}

// ---------- V2（2026-12-08）原型切图路径：agent 先原型插画 → 前端 canvas 切片 → 专属图集覆盖 ----------

const protoMerged = new Set<string>();

/**
 * ★ 2026-12-12：处理 proto 回包（state 镜像与 pluginData 轮询共用同一入口）。
 *   st = { seg, status: "pending"|"done"|"failed", ref?, error? }
 */
function handleProtoStatus(segKey: string, st: any): void {
  if (!segKey || !st) return;
  const status = String(st.status || "");
  if (status !== "done" && status !== "failed") return;
  const pm = getSegmentMapMode();
  // ★ 非「概率」模式只接受自己来源：agent 模式下忽略在途原型切图回推（反之亦然）
  const skipProto = pm === "fallback" || pm === "sample" || pm === "agent";
  if (skipProto) {
    console.info(`[convoy] 段 ${segKey} 路段模式=${pm} → 忽略在途原型切图回推`);
    return;
  }
  if (status === "done") {
    const ref = String(st.ref || "");
    if (!ref || protoMerged.has(segKey)) return;
    protoMerged.add(segKey);
    const lv = levelNameOfSegKey(segKey);
    if (lv) void applyProtoSegment(lv, segKey, ref);
    return;
  }
  // failed
  const m = protoPendingMeta.get(segKey);
  if (!m) return;
  protoPendingMeta.delete(segKey);
  // ★ 失败原因要可见（原来静默回落 agent，用户只看到画面没变）
  //   带宿主回传的原始错误（agent 通道 4xx/超时都从这里冒出来），别只给一句「生成失败」。
  const raw = String(st.error || "").trim();
  noteSegGenState(segKey, "failed", raw
    ? `agent 图（16:9 原型插画）生成失败：${raw}（已回落到 agent 设计单）`
    : "agent 图（16:9 原型插画）生成失败，已回落到 agent 设计单");
  agentSheetTail(m.levelName, m.b, segKey, m.terrainRef);
}

/**
 * ★ 2026-12-12：pluginData 轮询 proto 回包。
 *   entry.ts 的 proto 分支是 fire-and-forget → state 快照推不到前端（见 handleProtoStatus 注释）。
 *   宿主把结果写进 `convoy_proto_status:<seg>`，这里每 2s 拉一次。
 *   只在有在途 proto 任务时轮询（protoPendingMeta 非空），处理完即停。
 */
const protoPollTimer = { id: 0 as number };
const protoPolledDone = new Set<string>();
function pollProtoStatus(): void {
  if (protoPollTimer.id) return;
  const tick = async () => {
    protoPollTimer.id = 0;
    try {
      const keys = Array.from(protoPendingMeta.keys());
      for (const segKey of keys) {
        if (protoPolledDone.has(segKey)) continue;
        const pd = toonflowJsApi?.pluginData;
        if (!pd?.get) continue;
        const st: any = await pd.get(`convoy_proto_status:${segKey}`);
        if (!st || typeof st !== "object") continue;
        const status = String(st.status || "");
        if (status !== "done" && status !== "failed") continue;
        protoPolledDone.add(segKey);
        handleProtoStatus(segKey, st);
      }
    } catch { /* 轮询失败不影响生成流 */ }
    // 还有在途任务就继续轮询
    if (protoPendingMeta.size > 0) {
      protoPollTimer.id = window.setTimeout(() => { void tick(); }, 2000);
    }
  };
  protoPollTimer.id = window.setTimeout(() => { void tick(); }, 1500);
}

/** 原型图集 grid-map 覆盖注册（口径同 applySampleTerrain：中间 20 行 + 横向循环平铺到段宽） */
function applyProtoTerrain(levelName: string, b: BuiltSegment, key: string, slice: ProtoSliceResult, atlasKey: string): boolean {
  const segH = b.height || 20;
  const ground = fitSampleLayer({ data: slice.ground, width: slice.cols, height: slice.rows }, b.width, segH);
  if (!ground) return false;
  const tiled: any = JSON.parse(JSON.stringify(b.tiled));
  for (const l of Array.isArray(tiled.layers) ? tiled.layers : []) {
    if (l?.type !== "tilelayer") continue;
    const nm = String(l.name || "").toLowerCase();
    if (nm === "ground") l.data = ground;
    else if (nm === "props" || nm === "decor") l.data = new Array(b.width * segH).fill(0);
  }
  // 专属图集契约（同样例 tilesets[0] 五字段）；image 走 pluginData 外置（大图不进 state/地图 json）
  tiled.tilesets = [{
    firstgid: 1,
    image: `plugindata:${atlasKey}`,
    imagewidth: slice.cols * 32,
    imageheight: slice.rows * 32,
    columns: slice.cols,
  }];
  tiled.ignoreTileFlags = true;
  // ★ 原型图同款修正：插画没有碰撞语义 → 整幅可走（只挡地平线），不套横向行带
  tiled.blockedCells = sampleBlockedMask(null, b.width, segH);
  b.tiled = tiled;
  registerStoryMapFile(levelName, tiled);
  segmentRev.value++;
  return true;
}

/** proto 回包消费：拉原型图 → canvas 切片 → 图集落 pluginData → 覆盖注册 → 存档 source=proto；
 *  任何一环失败静默回落 agent 设计单路径（玩法零阻断） */
async function applyProtoSegment(levelName: string, key: string, refKey: string): Promise<void> {
  const b = built.get(levelName);
  if (!b) {
    // ★ 没有已拼装的段体 → 不能静默返回（否则 pending 计时器到点自判「超时失败」）
    noteSegGenState(key, "failed", "原型切图落地失败（该段尚未拼装完成），已回落到 agent 设计单");
    const m0 = protoPendingMeta.get(key);
    protoPendingMeta.delete(key);
    if (m0) agentSheetTail(m0.levelName, m0.b, key, m0.terrainRef);
    return;
  }
  try {
    const pd = toonflowJsApi?.pluginData;
    const dataUrl = String((await pd?.get?.(refKey)) || "");
    if (!dataUrl.startsWith("data:")) throw new Error("原型图缺失或非 dataUrl");
    const slice = await sliceProtoImage(dataUrl);
    if (!slice) throw new Error("canvas 切片失败");
    const atlasKey = `convoy_proto_atlas:${key}`;
    await pd?.set?.(atlasKey, slice.atlasDataUrl);
    if (!applyProtoTerrain(levelName, b, key, slice, atlasKey)) throw new Error("覆盖注册失败");
    console.info(`[convoy] 段 ${key} 使用原型切图（专属图集 plugindata:${atlasKey}）`);
    noteSegSource(key, "proto");
    persistSegmentMap(levelName, "proto");
    protoPendingMeta.delete(key);
    // ★ 2026-12-12：proto 落地成功 → 必须显式置 ok。
    //   原来这里只 noteSegSource 不置终态 → noteSegGenPending 的 90s 计时器到点后
    //   自己判「超时（90s 没等到回包）」并弹失败提示 —— **图其实早生成好了**（假失败）。
    noteSegGenState(key, "ok", "已使用 agent 图（16:9 原型插画）并切片落地");
  } catch (e) {
    console.warn("[convoy][proto] 切图链失败 → 回落 agent 设计单:", e);
    const m = protoPendingMeta.get(key);
    protoPendingMeta.delete(key);
    // 失败原因先可见（随后 agent 设计单合并成功会再置 ok）
    noteSegGenState(key, "failed", `原型切图落地失败（${String(e?.message || e)}），已回落到 agent 设计单`);
    if (m) agentSheetTail(m.levelName, m.b, key, m.terrainRef);
  }
}

/** segKey（"3"/"3#1"/"-1"）→ 关卡名（★ 2026-12-12 有符号段轴：后向链段号可为负） */
function levelNameOfSegKey(segKey: string): string {
  const m = /^(-?\d+)(?:#(\d+))?$/.exec(String(segKey || ""));
  if (!m) return "";
  return segmentLevelName(Number(m[1]), Number(m[2] || 0));
}

/**
 * ★ 2026-12-12 路段储存位（md/curr_design/convoy-doomsday/地形设计/路段储存位.路段放入.md）：
 *   向后穿门落地后，**确保**目标段路头（左端）有一个「← 返回上一段路」门，目标恒为
 *   **目标段自己的 seg-1**（有符号段轴：seg=0 → convoySeg-1，seg=-1 → convoySeg-2 …）。
 *
 *   ★ 为什么不再把 portalID 改写成「来时段」：
 *     旧实现（2026-12-10）把左门指向来时段 → 从 seg1 后退到 seg0 后，seg0 的左门又指回
 *     seg1 → **鬼打墙**（$1 $2 反复循环），正是文档第 6~8 行明令禁止的。
 *     改为指向 seg-1 后，后向链 0 → -1 → -2 … 每一步都是**从未存在过的新路段**，
 *     永远不会回头；且来时段恒等于「后向段 + 1」，目标段右端岔路天然含来时段
 *     （文档「$4 有两个分叉路，其中一个必须是$1」）。
 *
 *   旧存档可能没有左门（早期只给 seg≥1 放门）→ 现场补一个。改动直接写 built.tiled 并
 *   重新注册（segmentRev++ 触发 mapCfg/装饰/碰撞重建，常显层立即画出）。
 */
export function ensureBackPortalDoor(levelName: string): void {
  try {
    const b = built.get(levelName);
    if (!b) return;
    const ref = parseSegmentLevel(levelName);
    if (!ref) return;
    const tiled: any = b.tiled;
    const W = Number(tiled.width) || b.width;
    const actors = (tiled.layers || []).find((l: any) => l.type === "objectgroup");
    if (!actors || !Array.isArray(actors.objects)) return;
    const read = (o: any) => Object.fromEntries(((o.properties || []) as any[]).map((p: any) => [p.name, p.value]));
    const want = segmentLevelName(ref.seg - 1);   // ★ 不指来时段，恒指本段 seg-1
    // 左半（x < 0）的 LEVEL_TRANSITION = 左端返回门
    const leftDoors = actors.objects.filter(
      (o: any) => read(o).entity_type === "LEVEL_TRANSITION" && Number(o.x) / 32 - W / 2 < 0,
    );
    if (leftDoors.length) {
      for (const o of leftDoors) {
        const pr = (o.properties || []).find((p: any) => p.name === "portalID");
        if (pr) pr.value = want;
        else (o.properties || []).push({ name: "portalID", type: "string", value: want });
        const fn = (o.properties || []).find((p: any) => p.name === "full_name");
        if (fn) fn.value = "← 返回上一段路";
      }
    } else {
      // 无左门（旧档）→ 现场插一个：col1、row10（路面带内）
      const maxId = actors.objects.reduce((m, o) => Math.max(m, Number(o?.id || 0)), 0) + 1;
      actors.objects.push({
        id: maxId, name: "Level Transition", gid: 7905,
        x: 32, y: 11 * 32, width: 32, height: 32, rotation: 0, visible: true,
        properties: [
          { name: "entity_type", type: "string", value: "LEVEL_TRANSITION" },
          { name: "portalID", type: "string", value: want },
          { name: "full_name", type: "string", value: "← 返回上一段路" },
        ],
      });
    }
    // 门旁 3 列 × 路面带（行 8~13）强制可走：老档掩码可能把路头封死
    const mask: any = tiled.blockedCells;
    const H = Number(tiled.height) || b.height || 20;
    if (Array.isArray(mask) && mask.length === W * H) {
      for (let c = 0; c < 3; c++) for (let r = 8; r <= Math.min(13, H - 1); r++) mask[r * W + c] = 0;
    }
    registerStoryMapFile(levelName, tiled);
    segmentRev.value++;
    console.info(`[convoy] 路头返回门就绪：${levelName} 左端 → ${want}（本段 seg-1，后向新段）`);
  } catch (e) {
    console.warn("[convoy] ensureBackPortalDoor 异常:", e);
  }
}


const ALLOWED_GIDS = new Set<number>([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]);

/** ★ M2（2026-12-06）：beats 锚点驱动对象站位（敌人 / NPC）。
 *  宝箱不动：宿主账本（state.chests）在进段时已送，事后改位会与渲染脱节。 */
function applyAnchors(tiled: any, anchors: any[] | undefined): void {
  if (!Array.isArray(anchors) || !anchors.length) return;
  const actors = (tiled.layers || []).find((l: any) => l.type === "objectgroup");
  if (!actors || !Array.isArray(actors.objects)) return;
  const ent = (o: any) => Object.fromEntries(((o?.properties || []) as any[]).map((p) => [p.name, p.value]));
  const ENEMY = new Set(["ZOMBIE", "ORC", "GOBLIN", "BAT"]);
  const enemies = actors.objects.filter((o: any) => ENEMY.has(String(ent(o).entity_type || "")));
  const npcs = actors.objects.filter((o: any) => ent(o).entity_type === "NPC");
  let ei = 0, ni = 0;
  for (const a of anchors) {
    const col = Math.round(Number(a?.col)), row = Math.round(Number(a?.row));
    if (!Number.isFinite(col) || !Number.isFinite(row)) continue;
    if (a.who === "enemy" || a.who === "ambush" || a.who === "trap") {
      if (ei < enemies.length) { enemies[ei].x = col * 32; enemies[ei].y = (row + 1) * 32; ei++; }
    } else if (a.who === "npc") {
      if (ni < npcs.length) { npcs[ni].x = col * 32; npcs[ni].y = (row + 1) * 32; ni++; }
    }
  }
}

/** agent 地形层合并回确定性拼装结果：agent 只出图块层（ground→Ground / decor|props→Props），
 *  对象层保留拼装产物（站位按 beats 锚点重摆）→ 重新注册进地图包。 */
async function mergeAgentTerrain(segKey: string, layers: any[], extra?: { blockedCells?: number[]; layout?: unknown; anchors?: any[]; tilesetB?: any }): Promise<void> {
  let levelName = "";
  for (const [lv, b] of built.entries()) {
    if (imgKey(lv) === segKey) { levelName = lv; break; }
  }
  if (!levelName) return;
  const b = built.get(levelName)!;
  // ★ 黑图守卫（2026-12-06）：地图当前挂着专属图集（L0 的 B 包已生效），而本次 agent 结果
  //   不带 tilesetB（部署机桥旧代码 / RLE 退路）——palette 大 gid（7000+）在 B 图集（~1470 格）
  //   上全部越界 → drawImage 画不出来 → 整片透明 = 黑图。先把地图退回 A 包（公共图集）重上色。
  if (!extra?.tilesetB && !!((b.tiled as any)?.tilesets?.[0] as any)?.image) {
    const tr = terrainRefByKey.get(segKey);
    if (tr && degradeToMaterialA(levelName, b, tr)) {
      console.info(`[convoy] 段 ${segKey} agent 结果无 B 图集 → 退回 A 包（公共图集）重上色`);
    }
  }
  const tiled: any = JSON.parse(JSON.stringify(b.tiled));
  //   ★ 安全撒法保证（segmentMap.buildSegmentTiled）：避开路口感应圈 + BFS 连通兜底
  //     → 挡人但不封路、不挡路口、不困住野怪（宿主 enemyNav 用同一掩码）。
  // ★ 2026-12-08 保留基础阻挡树（agent 合并前先取基础拼装时记下的阻挡树格位）：
  //   agent 图块用自己的图集编号，碰撞掩码按 BLOCKING_GIDS（7356/8298）判 → 全不认，
  //   实机路面阻挡数恒为 0（障碍物画着却不挡人）。这里把基础那批树原样写回 Props 层
  //   （视觉仍是公共图集的树，不是隐形墙），并并进掩码 → 挡人成立。
  //   ★ 取 b.baseTreeCells（构建时快照）而不是现扫 b.tiled——合并过一次后 b.tiled 里
  //     的树已经被 agent 编号盖掉，现扫会得到空集（合并二次生效即失效）。
  const baseTreeCells = Array.isArray((b as any).baseTreeCells)
    ? (b as any).baseTreeCells
    : baseBlockingTreeCells(b.tiled as any);
  // ★ B 包：编译器下发的专属图集（tilesets[0].image）→ gid 就是图集编号，白名单过滤不适用
  if (extra?.tilesetB) tiled.tilesets = [extra.tilesetB];
  const ownAtlas = !!((tiled.tilesets || [])[0] as any)?.image;
  const tileLayers = Array.isArray(tiled.layers) ? tiled.layers : [];
  for (const l of tileLayers) {
    if (l?.type !== "tilelayer") continue;
    const nm = String(l.name).toLowerCase();
    const wantSet = nm === "ground" ? ["ground"] : nm === "props" ? ["props", "decor"] : ["decor"];
    const agent = layers.find((x: any) => wantSet.includes(String(x.name).toLowerCase()));
    if (!agent) continue;
    if (Number(agent.width) !== b.width || !Array.isArray(agent.data) || agent.data.length !== b.width * b.height) continue;
    if (ownAtlas) {
      l.data = agent.data.map((g: any) => Number(g) | 0);
    } else {
      const allow = terrainAllowed.get(segKey) || ALLOWED_GIDS;
      l.data = agent.data.map((g: any) => { const n = Number(g) | 0; return allow.has(n) ? n : 0; });
    }
  }
  // ★ 2026-12-08 基础阻挡树写回 Props 层（视觉：公共图集的树；不是隐形墙）。
  //   必须在 agent 图块覆盖之后做——否则 agent 的 decor 会把这批树格盖掉。
  //   ⚠ 仅公共图集（A 包）可写回：gid 7356 = 公共图集的树；B 包/样例专属图集编号体系
  //   不同，写 7356 会画成别的贴图（历史上「切片 gid 撞公共图集」就是这么错乱的）——
  //   那两条路径靠编译器下发的 blockedCells（含地标阻挡）表达阻挡，不在这里塞 gid。
  if (baseTreeCells.length && !ownAtlas) {
    const propsLayer = tileLayers.find((l: any) => String(l.name).toLowerCase() === "props");
    if (propsLayer && Array.isArray(propsLayer.data)) {
      const W = b.width;
      for (const cell of baseTreeCells) {
        const [c0, r0] = cell.split(",").map(Number);
        const idx = r0 * W + c0;
        if (idx >= 0 && idx < propsLayer.data.length) propsLayer.data[idx] = 7356; // G.tree
      }
    }
  }
  // ★ 碰撞以地图级掩码为唯一真相源：编译器下发的掩码优先（含实体地标阻挡），缺失才按图块重算
  tiled.ignoreTileFlags = true;
  // ★ 2026-12-09 配置化：编译器下发的本段 layout 优先随图携带（掩码行带跟它走），
  //   缺失时保留 tiled 里已有的 layout（buildSegmentTiled 采样结果），都没有 → legacy 7~14
  if (extra?.layout && typeof extra.layout === "object") tiled.layout = extra.layout;
  tiled.blockedCells = Array.isArray(extra?.blockedCells) && extra!.blockedCells.length === b.width * b.height
    ? extra!.blockedCells
    : segmentBlockedCells(tiled);
  // ★ 2026-12-08：基础阻挡树格位并进掩码（编译器掩码可能不含基础那批树）——
  //   保证「障碍物挡人」在 agent 地形下同样成立。
  if (baseTreeCells.length) {
    const W = b.width;
    const mask = tiled.blockedCells;
    for (const cell of baseTreeCells) {
      const [c0, r0] = cell.split(",").map(Number);
      const idx = r0 * W + c0;
      if (idx >= 0 && idx < mask.length) mask[idx] = 1;
    }
  }
  applyAnchors(tiled, extra?.anchors);
  b.tiled = tiled;
  registerStoryMapFile(b.levelName, tiled);
  segmentRev.value++;
  noteSegSource(b.levelName ? imgKey(b.levelName) || "" : "", ownAtlas ? "ai+B" : "ai");
  persistSegmentMap(b.levelName, ownAtlas ? "ai+B" : "ai");
  // ★ agent 回包已合并 → 生成完成（原来 pending 状态永远不变，面板一直显示"生成中"）
  noteSegGenState(segKey, "ok", "agent 设计单已合并");
}

// ══════════ 路段储存位（pluginData，2026-12-06 起；2026-12-12 按文档改造）══════════
// 文档：md/curr_design/convoy-doomsday/地形设计/路段储存位.md + 路段储存位.路段放入.md
//   「$xx」= 储存位（数量固定，不改储存位数量都不变）
//   「#xx」= 路段数据（永远 +1，永不复用）
//   末尾增加 = 前向新段（进入路末 / 下一路口分叉路）→ push 到尾部，满时淘汰**头部**
//   头部增加 = 后向新段（「← 返回上一段路」）→ unshift 到头部，满时淘汰**尾部**
//   没有产生新的路段 → 储存位不发生变化（重复进入只就地更新，不挪位置）
// 进段时优先读存档 —— 刷新页面 / 重进段不再重新生成（观感一致、零等待、不重复花 LLM 钱）。

const SEG_SAVE_KEY_PREFIX = "convoy_segmap:";
const SEG_INDEX_KEY = "convoy_segmap_index";
/** 缓存路段量默认值；实际值用户可在路段页签调（1~30），存 convoy_settings.segCacheMax */
const SEG_SAVE_MAX_DEFAULT = 10;

/** 存档索引条目（「路段列表」UI 直接读它，一条一行） */
export interface SegSaveEntry {
  key: string;        // 图库 key："3" / "3#2" / "-1"（后向链段号可负）
  seg: number;
  variant: number;
  dataNo?: number;    // ★ 路段数据编号（永远 +1，永不复用；旧档缺失时按序回填）
  source: string;     // sample | default | default+B | ai | ai+B
  type: string;
  weather: string;
  time: string;
  risk: string;
  savedAt: number;
}

/** 路段数据编号计数器（存 convoy_settings.dataNoSeq，模块级缓存） */
let dataNoSeqCache: number | null = null;
async function loadDataNoSeq(): Promise<number> {
  if (dataNoSeqCache != null) return dataNoSeqCache;
  try {
    const v: any = await toonflowJsApi?.pluginData?.get?.(SAMPLE_RATE_KEY);
    const n = Number(v?.dataNoSeq);
    if (Number.isFinite(n) && n > 0) dataNoSeqCache = Math.floor(n);
  } catch { /* 用 0 起算 */ }
  return dataNoSeqCache ?? 0;
}
/** 取下一个路段数据编号（单调递增，永不复用） */
async function nextDataNo(): Promise<number> {
  const cur = await loadDataNoSeq();
  const n = cur + 1;
  dataNoSeqCache = n;
  void patchSettings({ dataNoSeq: n });
  return n;
}

/** 该段是「后向段」吗（seg ≤ 0 = 后向链：0/-1/-2…，只有往回走才会产生） */
function isBackwardSeg(seg: number): boolean { return Number(seg) <= 0; }

function segSaveKey(key: string): string { return SEG_SAVE_KEY_PREFIX + key; }

async function segIndex(): Promise<SegSaveEntry[]> {
  try {
    const pd = toonflowJsApi?.pluginData;
    if (!pd?.get) return [];
    const v = await pd.get(SEG_INDEX_KEY);
    const list = Array.isArray(v) ? v.filter((x: any) => x && typeof x.key === "string") : [];
    // ★ 存量兼容：旧记录没有 dataNo → 按索引现有顺序补 1..N（不改 key、不动位置）
    let maxNo = 0;
    for (const e of list) {
      const n = Number((e as any).dataNo);
      if (Number.isFinite(n) && n > maxNo) maxNo = n;
    }
    let fixed = false;
    for (const e of list) {
      if (!Number.isFinite(Number((e as any).dataNo))) { (e as any).dataNo = ++maxNo; fixed = true; }
    }
    // 存量回填后，计数器至少要高于已用的最大编号（否则新编号会与旧号重复）
    if (fixed && (dataNoSeqCache == null || dataNoSeqCache < maxNo)) dataNoSeqCache = maxNo;
    return list as SegSaveEntry[];
  } catch { return []; }
}

/**
 * ★ 2026-12-12 储存位改造：索引「读 → 改 → 写」必须**串行**。
 *   多段连续落档时各自快照索引再整体写回，后写的会覆盖先写的（新条目凭空消失，
 *   表现为「走过的段在储存位里不见了」）。这里用一条 Promise 链把写操作排队。
 */
let segIndexWriteChain: Promise<unknown> = Promise.resolve();
function withSegIndexLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = segIndexWriteChain.then(fn, fn);
  segIndexWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

/** 生成/合并成功后落档（800ms debounce 合并连续覆盖：L0 → agent 回包只写最后一版） */
function persistSegmentMap(levelName: string, source: string): void {
  const b = built.get(levelName);
  const key = imgKey(levelName);
  if (!b || !key) return;
  const t = segSaveWriteTimers.get(key);
  if (t) window.clearTimeout(t);
  segSaveWriteTimers.set(key, window.setTimeout(() => {
    segSaveWriteTimers.delete(key);
    void (async () => {
      try {
        const pd = toonflowJsApi?.pluginData;
        if (!pd?.set || !pd?.remove || !pd?.get) return;
        const tiled = b.tiled as any;
        const layers = Array.isArray(tiled?.layers) ? tiled.layers : [];
        const ok = Number(tiled?.width) > 0 && Number(tiled?.height) > 0
          && layers.some((l: any) => l?.type === "tilelayer" && Array.isArray(l.data));
        if (!ok) return;                       // 结构不完整不落档（坏档会顶掉好档）
        await pd.set(segSaveKey(key), {
          ver: 2, key, source, savedAt: Date.now(),
          tiled: JSON.parse(JSON.stringify(tiled)),
          // ★ 2026-12-10 存档权威配套：spec/chests 随图存——刷新载入时回填 b.spec /
          //   b.chests 并回写宿主窗口 meta，spec 重算（seedBase 变化）不再导致 HUD
          //   类型与图对不上、宝箱错位。
          spec: b.spec ? JSON.parse(JSON.stringify(b.spec)) : undefined,
          chests: Array.isArray(b.chests) ? JSON.parse(JSON.stringify(b.chests)) : undefined,
        });
        // ★ 新档已落库 → 过期判定窗口可以关闭（否则该段永远读不回档）
        regenAt.delete(key);
        const ref = parseSegmentLevel(levelName)!;
        const spec: any = b.spec || {};
        // ★ 2026-12-12 索引写串行（withSegIndexLock）：多段连续落档不再互相覆盖
        await withSegIndexLock(async () => {
        let list = await segIndex();
        const meta = {
          type: String(spec.type || ""), weather: String(spec.weather || ""),
          time: String(spec.time || ""), risk: String(spec.risk || ""),
        };
        // ★ 2026-12-12 路段储存位：插入方向 + 淘汰方向 + 数据编号 + 重复进入不挪位置
        //   前向段（seg ≥ 1）与下一路口分叉路 → **末尾**（push），满时淘汰**头部**
        //   后向段（seg ≤ 0，「← 返回上一段路」产生）→ **头部**（unshift），满时淘汰**尾部**
        //   已存在的段 → 就地更新，储存位位置不变（文档「没有产生新的路段，储存位不会发生变化」）
        const backward = isBackwardSeg(ref.seg);
        const at = list.findIndex((x) => x.key === key);
        if (at >= 0) {
          // 已存在 → 就地更新（保留原位置与原数据编号）
          const cur = list[at];
          list[at] = { ...cur, source, ...meta, savedAt: Date.now() };
        } else {
          const entry: SegSaveEntry = {
            key, seg: ref.seg, variant: ref.variant, dataNo: await nextDataNo(), source,
            ...meta, savedAt: Date.now(),
          };
          if (backward) list.unshift(entry);   // 头部增加
          else list.push(entry);                // 末尾增加
        }
        const max = await loadSegCacheMax();
        while (list.length > max) {
          // 对侧淘汰：末尾增加淘汰头部，头部增加淘汰尾部
          const old = backward ? list.pop()! : list.shift()!;
          if (old.key === key) continue;        // 理论上不会（刚插入的不该被立刻淘汰）
          try { await pd.remove(segSaveKey(old.key)); } catch { /* 单条失败不阻塞 */ }
        }
        await pd.set(SEG_INDEX_KEY, list);
        });
      } catch { /* 存档失败不影响游戏 */ }
    })();
  }, 800));
}
const segSaveWriteTimers = new Map<string, number>();

/** segKey → 是否有可用存档（进程内记忆：无档段进段时不再白等 2.5s 读库 race） */
const segSaveKnown = new Map<string, boolean>();

/**
 * 读某段存档并直接生效。★ 存档权威（2026-12-10 修「刷新后不是上一次的路段图」）：
 * 只要记录结构完整就采纳——宿主窗口 spec 由 seedBase 派生，convoy_init 注入故事名/
 * 会话维度变化都会让 spec 重算 → 新拼装宽度与存档不同；旧逻辑「宽度不等即丢」会把
 * 上次的图作废，且随后生成的新图经 persistSegmentMap **覆盖写回同一 key** → 存档
 * 形同虚设。存档就是「上一次那张图」的快照：宽高 / 宝箱坐标 / 段 spec 一并采纳回填。
 * @returns true=命中并生效；false=确认无档/坏档；'timeout'=读取超时（不下结论，
 *          调用方本轮不得跑生成流覆盖存档——实测启动期并发读库 >2.5s 会被误判成
 *          「无档」→ 永久记忆 + 生成新图覆盖旧存档，存档权威整条失效）。
 */
async function loadSavedSegmentMap(levelName: string, key: string): Promise<boolean | "timeout"> {
  try {
    const b = built.get(levelName);
    const pd = toonflowJsApi?.pluginData;
    if (!b || !pd?.get) return false;
    // 存档读取不挡进段（race 2.5s）；★ 超时返回 'timeout' 且不写 segSaveKnown——
    // 下次进段/预生成会再试，绝不能把「没读完」当成「没有档」。
    let done = false;
    const v: any = await new Promise((resolve) => {
      pd.get(segSaveKey(key)).then((r: any) => { done = true; resolve(r); }).catch(() => { done = true; resolve(null); });
      window.setTimeout(() => { if (!done) resolve(undefined); }, 2500);
    });
    if (v === undefined) {
      console.warn(`[convoy] 段 ${key} 存档读取超时（2.5s）——本轮按无档继续，不记忆、不覆盖`);
      convoyProbe(`loadSavedSegmentMap(${key}) 超时 2.5s`);
      return "timeout";
    }
    // ★ 2026-12-12 修「重新生成路段地图失败」：本次重新生成**之前**落下的存档是过期档，
    //   必须忽略——删档不可靠（pluginData.remove 通道可能超时/失败），旧档会被读回并
    //   registerStoryMapFile 覆盖刚生成的新图（实机日志：使用样例图 → 紧随载入数据库存档）。
    const regenT = regenAt.get(key);
    if (regenT != null && Number(v?.savedAt || 0) < regenT) {
      console.info(`[convoy] 段 ${key} 存档已过期（早于本次重新生成）→ 忽略，重新生成结果保留`);
      convoyProbe(`loadSavedSegmentMap(${key}) 过期档忽略（savedAt=${Number(v?.savedAt || 0)} < regenAt=${regenT}）`);
      segSaveKnown.set(key, false);
      return false;
    }
    segSaveKnown.set(key, !!v);                               // 无档/坏档记忆，进段账本不再白等
    const tiled = v?.tiled;
    if (!tiled || Number(v?.ver) !== 2 || v?.key !== key) return false;
    const layers = Array.isArray(tiled.layers) ? tiled.layers : [];
    if (!layers.some((l: any) => l?.type === "tilelayer" && Array.isArray(l.data))) return false;
    const w = Number(tiled.width) || 0, h = Number(tiled.height) || 0;
    if (w <= 0 || h <= 0) return false;
    // 采纳存档尺寸/宝箱/spec（宿主账本与渲染都吃 b 的这几样）
    b.width = w;
    b.height = h;
    if (Array.isArray(v.chests) && v.chests.length) b.chests = JSON.parse(JSON.stringify(v.chests));
    if (v.spec && typeof v.spec === "object") {
      b.spec = { ...(v.spec as any), seed: Number((v.spec as any).seed || b.spec?.seed || 0) };
      // ★ 回写宿主窗口 meta（HUD 类型/天气与存档图一致；宿主下拍回推可能覆盖，尽力而为）
      try {
        const s: any = (window as any).__FS_DEBUG__?.state;
        if (s?.convoy?.window) s.convoy.window[key] = JSON.parse(JSON.stringify(v.spec));
      } catch { /* 镜像不可写就算了 */ }
    }
    const clone: any = JSON.parse(JSON.stringify(tiled));
    clone.ignoreTileFlags = true;
    if (!Array.isArray(clone.blockedCells) || clone.blockedCells.length !== w * h) {
      clone.blockedCells = segmentBlockedCells(clone);
    }
    b.tiled = clone;
    registerStoryMapFile(levelName, clone);
    segmentRev.value++;
    noteSegSource(key, String(v.source || ""));      // 面板「路段模式」显示存档记录的真实来源
    // ★ 2026-12-12 自愈：存档命中但索引里没有这一条（历史并发写覆盖留下的悬空档）
    //   → 把该段补回储存位（后向段头部 / 前向段尾部），否则「路段列表」永远缺它。
    const ref0 = parseSegmentLevel(levelName);
    if (ref0) void ensureIndexEntry(key, ref0.seg, ref0.variant, String(v.source || ""), v.spec as any);
    console.info(`[convoy] 段 ${key} 载入数据库存档（${String(v.source || "?")}），跳过重新生成`);
    return true;
  } catch { return false; }
}

/**
 * ★ 2026-12-12：储存位索引自愈——存档（payload）存在但索引缺条目时补一条。
 *   插入方向与 persistSegmentMap 一致（后向段头部 / 前向段尾部）。
 */
async function ensureIndexEntry(key: string, seg: number, variant: number, source: string, spec: any): Promise<void> {
  const pd = toonflowJsApi?.pluginData;
  if (!pd?.set || !pd?.get) return;
  try {
    await withSegIndexLock(async () => {
      const list = await segIndex();
      if (list.some((x) => x.key === key)) return;      // 已在位，不用管
      const entry: SegSaveEntry = {
        key, seg, variant, dataNo: await nextDataNo(), source,
        type: String(spec?.type || ""), weather: String(spec?.weather || ""),
        time: String(spec?.time || ""), risk: String(spec?.risk || ""),
        savedAt: Date.now(),
      };
      if (isBackwardSeg(seg)) list.unshift(entry); else list.push(entry);
      const max = await loadSegCacheMax();
      while (list.length > max) {
        const old = isBackwardSeg(seg) ? list.pop()! : list.shift()!;
        if (old.key === key) continue;
        try { await pd.remove(segSaveKey(old.key)); } catch { /* 单条失败不阻塞 */ }
      }
      await pd.set(SEG_INDEX_KEY, list);
    });
  } catch { /* 自愈失败不影响游戏 */ }
}

/** 删除一段存档（数据 + 索引剔除）；重新生成路段地图前调用 */
export async function deleteSavedSegmentMap(key: string): Promise<void> {
  const pd = toonflowJsApi?.pluginData;
  if (!pd) return;
  try { await pd.remove?.(segSaveKey(key)); } catch { /* 单条失败不阻塞 */ }
  // ★ NPC 面板（2026-12-12 npc面板.md）：入侵种的实体形象属于路段 → 路段删除时一并删除
  try { dropFreshBySeg(key); } catch { /* 清不净也不阻断 */ }
  // ★ V2（2026-12-08）：proto 段的外置图集/原型图随存档一起淘汰（防 pluginData 胀）
  try { await pd.remove?.(`convoy_proto_atlas:${key}`); } catch { /* 静默 */ }
  try { await pd.remove?.(`convoy_proto_img:${key}`); } catch { /* 静默 */ }
  try {
    // ★ 2026-12-12 索引写串行：删除与落档排队，避免互相覆盖
    await withSegIndexLock(async () => {
      const list = (await segIndex()).filter((x) => x.key !== key);
      await pd.set?.(SEG_INDEX_KEY, list);
    });
  } catch { /* 索引失败不影响 */ }
}

/** 路段列表 UI 数据源（索引，含来源/场景/时间摘要） */
export async function listSavedSegmentMaps(): Promise<SegSaveEntry[]> {
  return segIndex();
}

// ── 专属图集加载失败 → A 包降级（部署机包里没有 terrain-materials/terrain-sample png 的兜底）──

/** 把 B 包（ownAtlas）地图退回 A 包（公共图集）重上色；原地写 b.tiled 并注册，成功返回 true */
function degradeToMaterialA(levelName: string, b: BuiltSegment, terrainRef: TerrainRef): boolean {
  const seed = (Number(b.spec?.seed) || 0) ^ (String(terrainRef.id || "").length * 2654435761);
  try {
    const bp = defaultBlueprint(String(terrainRef.id || ""), b.spec as any, seed);
    const res = compose(bp, { width: b.width, height: b.height || 20, seed });
    const mats = applyMaterialA(res, (terrainRef.palette || {}) as Palette, bp.road.surface, seed, (terrainRef as any).tiles);
    const tiled: any = JSON.parse(JSON.stringify(b.tiled));
    tiled.tilesets = [{ firstgid: 1, source: "../compiled_dawnlike.json" }];
    for (const l of Array.isArray(tiled.layers) ? tiled.layers : []) {
      if (l?.type !== "tilelayer") continue;
      const nm = String(l.name || "").toLowerCase();
      if (nm === "ground") l.data = mats.ground;
      else if (nm === "props" || nm === "decor") l.data = mats.props;
    }
    tiled.ignoreTileFlags = true;
    tiled.blockedCells = res.blocked;
    tiled.layout = (res as any).layout;   // ★ 布局随图携带（2026-12-09 配置化）
    applyAnchors(tiled, res.anchors);
    b.tiled = tiled;
    registerStoryMapFile(levelName, tiled);
    segmentRev.value++;
    return true;
  } catch { return false; }
}

const atlasDegraded = new Set<string>();   // 已降级过的段（防 onerror 反复触发重上色）

/** 专属图集（B 包/样例插画）加载失败：把所有挂专属图集的段退回 A 包（像素砖），保证有图可玩。
 *  App.vue 的 ensureSampleTileset onerror 调用；降级后 tilesets 无 image，顺带停掉图集重试请求风暴。 */
export function onSegmentAtlasMissing(): void {
  for (const [lv, b] of built.entries()) {
    const key = imgKey(lv);
    if (!key || atlasDegraded.has(key)) continue;
    if (!((b.tiled as any)?.tilesets?.[0] as any)?.image) continue;
    const tr = terrainRefByKey.get(key);
    if (!tr) {
      // ★ 2026-12-12：地形参考还没登记时不能静默跳过——那会留下「样例 gid + 公共图集」= 地面全黑。
      //   异步补读参考地形后再降级；读不到就放弃本轮（下一帧 ensureSampleTileset 会再触发）。
      void loadTerrainRef(b.spec).then((r) => {
        if (!r || atlasDegraded.has(key)) return;
        terrainRefByKey.set(key, r);
        if (degradeToMaterialA(lv, b, r)) {
          atlasDegraded.add(key);
          console.warn(`[convoy] 段 ${key} 专属图集加载失败 → 补读地形后降级 A 包（公共图集）重上色`);
        }
      }).catch(() => { /* 读不到就留待下次 */ });
      continue;
    }
    if (degradeToMaterialA(lv, b, tr)) {
      atlasDegraded.add(key);
      console.warn(`[convoy] 段 ${key} 专属图集加载失败 → 已降级 A 包（公共图集）重上色`);
    } else {
      console.error(`[convoy] 段 ${key} 专属图集加载失败且降级 A 包失败 —— 地面可能异常，请重新生成路段地图`);
    }
  }
}

// ── 重新生成路段地图（系统面板-路段页按钮）──

/** levelName → 手动重生成次数（每次 +1，seed 乘 104729 进布局 → 出不同的图） */
const segSeedBump = new Map<string, number>();

/** 重新生成当前路段地图：换 seed 重建布局 + 清存档/设计单缓存 + 重新走生成流（样例掷骰/L0/agent） */
export function regenerateSegmentMap(levelName: string, getS: () => any): boolean {
  const key = imgKey(levelName);
  if (!key || !built.has(levelName)) {
    convoyProbe(`regenerateSegmentMap(${levelName}) 拒绝：key=${key} built=${built.has(String(levelName))}（builtKeys=${[...built.keys()].join(",") || "∅"}）`);
    return false;
  }
  segSeedBump.set(levelName, (segSeedBump.get(levelName) || 0) + 1);
  built.delete(levelName);
  terrainRequested.delete(key);
  terrainMerged.delete(key);
  // ★ 2026-12-12：重新生成时也要清 proto 合并标记 + 在途上下文。
  //   否则第二轮的 proto「done」回包会被 protoMerged 判成「已处理」直接忽略
  //   → 状态永远停在 pending → 90s 后自判「超时失败」（第二轮其实早生成好了）。
  protoMerged.delete(key);
  protoPendingMeta.delete(key);
  protoPolledDone.delete(key);
  segGenInflight.delete(key);
  atlasDegraded.delete(key);
  segSourceByKey.delete(key);          // ★ 2026-12-12：清掉旧来源，面板在生成完成前显示「生成中」
  regenNoSave.add(key);                // ★ 2026-12-12：本轮不读旧存档（删档可能失败）
  // ★ 2026-12-12：记下本轮起点 —— 早于它的存档一律视为过期档（删档不可靠，
  //   旧档被读回会覆盖刚生成的新图 → 用户看到「重新生成失败」）。
  regenAt.set(key, Date.now());
  // 兜底：60s 后无条件放行过期判定（生成失败时旧档仍可读回，避免每次进段都重生成）
  window.setTimeout(() => { regenAt.delete(key); }, 60000);
  segSaveKnown.delete(key);
  noteSegGenPending(key, "正在重新生成路段地图…", 45000);
  // ⚠ 这里**不能** bump segmentRev：此刻 built 已删、新地图还没注册，渲染层重建会拿到
  //   半成品/旧图集 → 实测地面画成物品栏图标拼图。新图注册时各分支自己会 bump。
  void (async () => {
    await deleteSavedSegmentMap(key);            // 先删旧档，避免生成流读到刚删前的存档
    try { await toonflowJsApi?.pluginData?.remove?.(`convoy_design:${key}`); } catch { /* 让 agent 重新出设计单 */ }
    const b = await prepareConvoySegment(levelName, getS);
    if (b) requestSegmentBackground(levelName);
    else noteSegGenState(key, "failed", "路段未能在宿主拼装（meta 未就绪），请稍后重试");
  })().catch((e) => {
    // ★ 失败必须让用户看见（原来静默吞掉 → 用户只看到画面没变）
    noteSegGenState(key, "failed", `重新生成失败：${String(e?.message || e)}`);
    console.error(`[convoy] 段 ${key} 重新生成路段地图失败`, e);
  });
  return true;
}

/** 宿主回包监听：convoyTerrain done → 拉 pluginData 里的图层 → 合并覆盖 */
onHostState(({ state }) => {
  const info = state?.convoyTerrain;
  if (info && typeof info === "object" && info.status === "done") {
    const segKey = String(info.seg || "");
    // ★ 2026-12-12 路段.生成模式.md：非「概率」模式时**只接受自己来源的回推**——
    //   否则在途的其它来源回推会把图层换掉而图集体系对不上（实测：选 agent图(proto) 期间
    //   agent 地形回推合并进来 → 地面画成物品栏图标拼图；兜底/样例被 agent 覆盖同理）。
    //   概率模式（auto）保持原语义：谁先到用谁。
    const mode = getSegmentMapMode();
    const skipAgent = mode === "fallback" || mode === "sample" || mode === "proto";
    if (skipAgent) {
      console.info(`[convoy] 段 ${segKey} 路段模式=${mode} → 忽略在途 agent 地形回推`);
    } else if (!terrainMerged.has(segKey)) {
      terrainMerged.add(segKey);
      const layers = Array.isArray(info.layers) ? info.layers : null;
      const extra = { blockedCells: info.blockedCells, layout: (info as any).layout, anchors: info.anchors, tilesetB: info.tilesetB };
      const apply = (ls: any[]) => { void mergeAgentTerrain(segKey, ls, extra); };
      if (layers) { apply(layers); }
      else {
        const ref = String(info.ref || "");
        if (ref) {
          void (async () => {
            try {
              const pd = toonflowJsApi?.pluginData;
              if (!pd?.get) return;
              const v = await pd.get(ref);
              const ls = Array.isArray(v?.layers) ? v.layers : null;
              if (ls?.length) apply(ls);
            } catch { /* 静默：保持确定性拼装结果 */ }
          })();
        }
      }
    }
  }
  // ★ V2（2026-12-08）原型切图回包：convoySegmentProto done → 拉原型图切片覆盖注册；
  //   failed → 静默回落 agent 设计单路径（protoPendingMeta 留了回退上下文）
  // ★ 2026-12-12：回包来源改为**双通道**——state 镜像 + pluginData 轮询。
  //   原因：entry.ts 的 proto 分支是 fire-and-forget，宿主在 handle_action 返回那一刻
  //   就把 state 快照推走了，之后写进 s 的 done/failed 永远推不到前端
  //   → 前端停在「生成中」→ 90s 后自己判「超时失败」（图其实早生成好了）。
  //   pluginData 是前后端共用的持久存储，与 state 推送时序无关，故用轮询兜住。
  const pr = (state as any)?.convoySegmentProto;
  if (pr && typeof pr === "object" && pr.seg) handleProtoStatus(String(pr.seg), pr as any);
  pollProtoStatus();
  // ★ 路段信息 agent 回包：convoyInfo done → 缓存叙述/分叉文案（UI 读取点优先用它）
  const ri = state?.convoyInfo;
  if (ri && typeof ri === "object" && ri.status === "done") {
    const segKey = String(ri.seg || "");
    if (segKey && !roadInfoMerged.has(segKey)) {
      roadInfoMerged.add(segKey);
      const applyInfo = (doc: any) => {
        if (!doc || typeof doc !== "object") return;
        roadInfoCache.set(segKey, {
          narration: String(doc.narration || ""),
          mood: doc.mood ? String(doc.mood) : undefined,
          weather: doc.weather ? String(doc.weather) : undefined,
          time: doc.time ? String(doc.time) : undefined,
          hints: doc.hints ? String(doc.hints) : undefined,
          forks: Array.isArray(doc.forks) ? doc.forks : [],
        });
        roadInfoRev.value++;
      };
      if (ri.narration || Array.isArray(ri.forks)) applyInfo(ri);
      else {
        const ref = String(ri.ref || "");
        if (ref) {
          void (async () => {
            try {
              const pd = toonflowJsApi?.pluginData;
              if (!pd?.get) return;
              applyInfo(await pd.get(ref));
            } catch { /* 静默：回落确定性文案 */ }
          })();
        }
      }
    }
  }
});
const terrainMerged = new Set<string>();

// ---------- 路段信息 agent（convoy-doomsday-roadsection-info）----------
/** 修正2（2026-12-06）：叙述升级为多句详细版；新增 氛围/天气/时间/重要提示（可选，缺则前端回落 meta） */
export interface RoadInfo {
  narration: string;
  mood?: string;
  weather?: string;
  time?: string;
  hints?: string;
  forks: Array<{ branch: string; name: string; desc: string }>;
}
const roadInfoCache = new Map<string, RoadInfo>();
const roadInfoMerged = new Set<string>();
/** 回包计数（Vue 响应式）：UI computed 读它即可在 agent 文案到达时刷新 */
export const roadInfoRev = ref(0);

/** 取某段（key "N" / "N#k"）的 agent 路段信息；无则 null（UI 回落确定性文案） */
export function getRoadsectionInfo(segKey: string): RoadInfo | null {
  void roadInfoRev.value;   // 注册响应式依赖
  return roadInfoCache.get(String(segKey || "")) || null;
}

/** 触发路段信息 agent（预生成路径调用；按 segKey 去重，失败静默） */
export function requestRoadsectionInfo(levelName: string, getS: () => any): void {
  const b = getBuiltSegment(levelName);
  const key = imgKey(levelName);
  if (!b || !key || roadInfoMerged.has(key) || roadInfoCache.has(key)) return;
  roadInfoMerged.add(key);
  const s = getS();
  const ref2 = parseSegmentLevel(levelName);
  const curMeta = ref2 ? getSegMeta(s, ref2.seg, ref2.variant) : null;
  // ★ 修正2：岔路骨架优先取当前段 meta.forks（每段恒有）；旧宿主回退 state.fork
  const forks = Array.isArray(curMeta?.forks) && curMeta.forks.length
    ? curMeta.forks.slice(0, 3)
    : (Array.isArray(s?.fork) ? s.fork.slice(0, 3) : []);
  const spec: any = b.spec || {};
  sendTick("ai_generate_roadsection_info", {
    seg: key,
    meta: {
      seg: spec.seg, type: spec.type, weather: spec.weather, time: spec.time, risk: spec.risk,
      encounter: spec.encounter, narration: String(spec.narration || "").slice(0, 300),
      enemies: spec.enemies, chests: spec.chests,
    },
    forks: forks.map((f: any) => ({ branch: String(f?.branch || ""), label: String(f?.label || ""), desc: String(f?.desc || "") })),
  });
}
