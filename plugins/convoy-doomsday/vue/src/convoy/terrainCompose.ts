/**
 * terrainCompose.ts —— 末日车队 · 路段「布局编译器」（设计 v2.1 第 ② 层）
 *
 * 职责：把「路段设计单 blueprint」（枚举标签，零 gid）+ 地形模板 + seed 编译成
 *   - 语义图 sem[W×H]（每格一个语义 id，与素材无关，可直接画出来看布局）
 *   - 碰撞掩码 blockedCells（唯一真相源：行带掩码 ∪ 可走带内的阻挡语义）
 *   - 地标槽 landmarks 与对象锚点 anchors（M2 起 beats 驱动对象站位）
 * 材质上色在 terrainMaterials.ts（材质包可替换），本文件不出现任何 gid。
 *
 * 不变量（compose 内建断言，违反抛 ComposeError → 调用方回落默认设计单）：
 *   1. 行 skyRows~height-1 每格都有语义；天空行全 SKY；
 *   2. 每一列在可走带（tiled.layout 采样区间）内都有路面格（左右贯通的前提）；
 *   3. 从出生列洪泛可走格能到出口列（连通）；
 *   4. 出生点 / 出口 / 每个对象锚点所在格可走；
 *   5. 边界密封由行带掩码构造性保证（segmentMap.segmentBandMask，行带随本段 layout）。
 *
 * 纯函数、确定性：同 (blueprint, terrain, width, seed) 必同输出。无 DOM 依赖，
 * 游戏前端直接 import；编辑器经 esbuild→node 桥执行同一文件（两侧零漂移）。
 */
import { segmentBandMask } from "./segmentMap";
import { SEGMENT_LAYOUT_CFG, layoutCenterCurve, sampleSegmentLayout, type SegmentLayout } from "./segmentLayout";

// ---------- 语义 id ----------
export const SEM = {
  SKY: "SKY",
  HORIZON: "HORIZON",
  GRASS: "GRASS",
  GRASS_ALT: "GRASS_ALT",
  ROAD: "ROAD",
  ROAD_WORN: "ROAD_WORN",
  WATER: "WATER",
  RUBBLE: "RUBBLE",
  WALL: "WALL",          // 密带（树墙/建筑墙），视觉 + 行带掩码负责阻挡
  WALL_GAP: "WALL_GAP",  // 密带上的视线缺口（草地，仍被行带掩码挡住）
  LANDMARK: "LANDMARK",
} as const;
export type SemId = (typeof SEM)[keyof typeof SEM];

/** 可走带内算作障碍的语义（进碰撞掩码）：水 + 实体地标 */
const BLOCKING_SEM = new Set<string>([SEM.WATER, SEM.LANDMARK]);
/** 实体地标 kind（占路、阻挡）；其余 kind 只换色不阻挡 */
const SOLID_LANDMARKS = new Set<string>(["wall", "fence", "rock", "treeCluster"]);

// ---------- 设计单 schema（枚举型，version 2） ----------
export const ROAD_PATHS = ["narrow", "normal", "wide"] as const;
export const ROAD_SHAPES = ["straight", "gentle", "winding", "dip"] as const;
export const ROAD_SURFACES = ["dirt", "brick", "gravel"] as const;
export const ROAD_CONDITIONS = ["intact", "worn", "broken"] as const;
export const BAND_DENSITY = ["open", "gapped", "thick", "dense"] as const;
export const SCATTER = ["sparse", "normal", "lush"] as const;
export const LM_SIDES = ["north", "south", "road"] as const;
export const LM_SIZES = ["small", "medium", "large"] as const;
export const BEAT_WHO = ["npc", "chest", "ambush", "enemy", "trap"] as const;
export const BEAT_WHERE = ["roadside", "behind_cover", "open_road", "dead_end"] as const;

export interface BlueprintZone { span: [number, number]; north: string; south: string; scatter: string }
export interface BlueprintLandmark { at: number; kind: string; side: string; size: string }
export interface BlueprintBeat { at: number; who: string; where: string; near: number | null }
export interface Blueprint {
  version: number;
  road: { path: string; shape: string; surface: string; condition: string };
  zones: BlueprintZone[];
  landmarks: BlueprintLandmark[];
  beats: BlueprintBeat[];
  note?: string;
}

export interface ComposeAnchor { who: string; where: string; col: number; row: number; near: number | null }
export interface ComposeLandmark { kind: string; side: string; col: number; row: number; len: number; solid: boolean }
export interface ComposeResult {
  sem: string[];
  /** 地标覆盖前的底层语义（材质包给地标格选底砖用） */
  base: string[];
  blocked: number[];
  landmarks: ComposeLandmark[];
  anchors: ComposeAnchor[];
  /** 每列路面中心行（对象层沿同一条曲线放，保证路与对象对齐） */
  roadCenter: number[];
  /** ★ 2026-12-09 本段采样布局（随 tiled.layout 落盘，掩码/编辑器/测试读它） */
  layout: SegmentLayout;
  width: number;
  height: number;
}

export class ComposeError extends Error {}

/** 确定性 rng（与 segmentMap 同款 mulberry32） */
export function mulberry(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const H = SEGMENT_LAYOUT_CFG.height;
const SKY_ROWS = SEGMENT_LAYOUT_CFG.skyRows;

// ---------- schema 校验 / 归一 ----------

/** 校验设计单：返回违反项（空 = 合格）。只查枚举与区间，不做修复。 */
export function validateBlueprint(bp: unknown, landmarkKinds: ReadonlySet<string>): string[] {
  const bad: string[] = [];
  if (!bp || typeof bp !== "object") return ["非对象"];
  const b = bp as Blueprint;
  const road = b.road;
  if (!road || typeof road !== "object") return ["缺 road"];
  if (!ROAD_PATHS.includes(road.path as any)) bad.push(`road.path=${road.path}`);
  if (!ROAD_SHAPES.includes(road.shape as any)) bad.push(`road.shape=${road.shape}`);
  if (!ROAD_SURFACES.includes(road.surface as any)) bad.push(`road.surface=${road.surface}`);
  if (!ROAD_CONDITIONS.includes(road.condition as any)) bad.push(`road.condition=${road.condition}`);
  if (!Array.isArray(b.zones) || b.zones.length < 2 || b.zones.length > 4) bad.push("zones 数量");
  else {
    let end = 0;
    for (const z of b.zones) {
      const sp = z?.span;
      if (!Array.isArray(sp) || sp.length !== 2 || Math.abs(sp[0] - end) > 0.02 || !(sp[1] > sp[0])) bad.push("span 不相接");
      end = Array.isArray(sp) && sp.length === 2 ? Number(sp[1]) : end;
      if (!BAND_DENSITY.includes(z?.north as any) || !BAND_DENSITY.includes(z?.south as any)
        || !SCATTER.includes(z?.scatter as any)) bad.push("zone 枚举");
    }
    if (Math.abs(end - 1) > 0.02) bad.push("span 未到 1");
  }
  if (!Array.isArray(b.landmarks) || b.landmarks.length > 6) bad.push("landmarks");
  else for (const lm of b.landmarks) {
    if (!lm || typeof lm !== "object" || !landmarkKinds.has(lm.kind) || !LM_SIDES.includes(lm.side as any)
      || !LM_SIZES.includes(lm.size as any) || typeof lm.at !== "number" || lm.at < 0 || lm.at > 1) {
      bad.push(`landmark ${lm && (lm as any).kind}`);
    }
  }
  if (!Array.isArray(b.beats)) bad.push("beats");
  else for (const bt of b.beats) {
    const near = bt?.near;
    if (!bt || typeof bt !== "object" || !BEAT_WHO.includes(bt.who as any) || !BEAT_WHERE.includes(bt.where as any)
      || typeof bt.at !== "number" || bt.at < 0 || bt.at > 1
      || !(near === null || (Number.isInteger(near) && near >= 0 && near < (b.landmarks?.length ?? 0)))) {
      bad.push(`beat ${bt && (bt as any).who}`);
    }
  }
  return bad;
}

/** ★ 2026-12-08（编辑器「设计单不合规 beat chest」修复）：修 LLM 设计单的高频笔误后再校验。
 *  实测 MiniMax 等模型常把 chest/npc beat 的 near 漏写（undefined）或写越界地标序号 →
 *  整单被判不合规 → 游戏/编辑器双双回落默认设计单（AI 白跑）。这里只做**保守修补**：
 *   - near 缺省/非整数/越界 → null（不依托地标）；
 *   - where 不在枚举 → roadside；at 越界 → 夹进 [0,1]（缺省 0.5）；
 *   - who 不在枚举的 beat 直接丢弃。
 *  其余不合规项（zones/span/landmarks kind）不猜不修，照旧回落——游戏与编辑器共用本函数，口径一致。 */
export function repairBlueprint(bp: unknown): unknown {
  if (!bp || typeof bp !== "object") return bp;
  const b: any = { ...(bp as any) };
  if (Array.isArray(b.beats)) {
    const lmLen = Array.isArray(b.landmarks) ? b.landmarks.length : 0;
    b.beats = b.beats
      .filter((bt: any) => bt && typeof bt === "object" && (BEAT_WHO as readonly string[]).includes(String(bt.who)))
      .map((bt: any) => {
        const out: any = { ...bt };
        if (!(BEAT_WHERE as readonly string[]).includes(String(out.where))) out.where = "roadside";
        const at = Number(out.at);
        out.at = Number.isFinite(at) ? Math.max(0, Math.min(1, at)) : 0.5;
        const near = out.near;
        if (near === null || near === undefined) out.near = null;
        else {
          const n = Number(near);
          out.near = Number.isInteger(n) && n >= 0 && n < lmLen ? n : null;
        }
        return out;
      });
  }
  return b;
}

/** beats 计数以 meta 为准对齐（模型计数不可信：实测只会少排不会多排）：
 *  缺的按种子补在空闲 at 位，多的截掉。who 口径：ambush/enemy 都算敌人名额。 */
export function alignBeats(beats: BlueprintBeat[], meta: { enemies?: unknown; chests?: unknown; npcs?: number }, seed: number): BlueprintBeat[] {
  const rng = mulberry(seed ^ 0x51ab);
  const want = {
    enemy: Math.max(0, Array.isArray(meta.enemies)
      ? (meta.enemies as any[]).reduce((n, g) => n + Math.max(1, Number(g?.count || 1)), 0) : 0),
    chest: Math.max(0, Math.min(3, Array.isArray(meta.chests) ? meta.chests.length : 0)),
    npc: Math.max(0, Number(meta.npcs || 0)),
  };
  const bucket = (who: string) => (who === "ambush" || who === "enemy" ? "enemy" : who === "trap" ? "enemy" : who);
  const out = beats.filter((b) => b && typeof b === "object").slice();
  const have = { enemy: 0, chest: 0, npc: 0 };
  for (const b of out) have[bucket(b.who) as keyof typeof have] = (have[bucket(b.who) as keyof typeof have] || 0) + 1;
  // 多退：从尾部按桶截
  for (const key of Object.keys(want) as (keyof typeof want)[]) {
    while (have[key] > want[key] && out.length) {
      for (let i = out.length - 1; i >= 0; i--) {
        if (bucket(out[i].who) === key) { out.splice(i, 1); have[key]--; break; }
      }
    }
  }
  // 少补：at 均匀撒开 + 种子抖动
  for (const key of Object.keys(want) as (keyof typeof want)[]) {
    while (have[key] < want[key]) {
      const n = want[key];
      const slot = (have[key] + 0.5) / n;
      out.push({
        at: Math.max(0.05, Math.min(0.95, slot + (rng() - 0.5) * 0.12)),
        who: key === "enemy" ? "enemy" : key,
        where: key === "npc" ? "roadside" : key === "chest" ? "roadside" : "open_road",
        near: null,
      });
      have[key]++;
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------- 默认设计单（L0，零 LLM） ----------

type Preset = Omit<Blueprint, "beats" | "landmarks"> & { landmarks: BlueprintLandmark[] };

const PRESETS: Record<string, Preset> = {
  ruins: {
    version: 2,
    road: { path: "normal", shape: "winding", surface: "brick", condition: "broken" },
    zones: [
      { span: [0, 0.34], north: "thick", south: "thick", scatter: "sparse" },
      { span: [0.34, 0.7], north: "gapped", south: "gapped", scatter: "normal" },
      { span: [0.7, 1], north: "open", south: "thick", scatter: "lush" },
    ],
    landmarks: [
      { at: 0.12, kind: "collapsedBuilding", side: "north", size: "large" },
      { at: 0.3, kind: "brokenWall", side: "south", size: "medium" },
      { at: 0.46, kind: "rubblePile", side: "road", size: "medium" },
      { at: 0.72, kind: "wreck", side: "south", size: "medium" },
      { at: 0.88, kind: "barricade", side: "north", size: "medium" },
    ],
  },
  forest: {
    version: 2,
    road: { path: "narrow", shape: "winding", surface: "dirt", condition: "worn" },
    zones: [
      { span: [0, 0.4], north: "dense", south: "dense", scatter: "lush" },
      { span: [0.4, 0.7], north: "dense", south: "thick", scatter: "lush" },
      { span: [0.7, 1], north: "thick", south: "dense", scatter: "normal" },
    ],
    landmarks: [
      { at: 0.16, kind: "bigTree", side: "north", size: "large" },
      { at: 0.38, kind: "fallenLog", side: "south", size: "medium" },
      { at: 0.58, kind: "bush", side: "north", size: "medium" },
      { at: 0.82, kind: "stump", side: "south", size: "small" },
    ],
  },
  farmland: {
    version: 2,
    road: { path: "normal", shape: "gentle", surface: "dirt", condition: "intact" },
    zones: [
      { span: [0, 0.35], north: "gapped", south: "gapped", scatter: "normal" },
      { span: [0.35, 0.7], north: "open", south: "open", scatter: "normal" },
      { span: [0.7, 1], north: "gapped", south: "gapped", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.16, kind: "scarecrow", side: "north", size: "medium" },
      { at: 0.4, kind: "haystack", side: "south", size: "large" },
      { at: 0.62, kind: "cart", side: "north", size: "medium" },
      { at: 0.84, kind: "fenceWood", side: "south", size: "medium" },
    ],
  },
  wasteland: {
    version: 2,
    road: { path: "wide", shape: "straight", surface: "gravel", condition: "broken" },
    zones: [
      { span: [0, 0.35], north: "open", south: "open", scatter: "sparse" },
      { span: [0.35, 0.7], north: "open", south: "gapped", scatter: "sparse" },
      { span: [0.7, 1], north: "open", south: "open", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.2, kind: "wreck", side: "south", size: "medium" },
      { at: 0.5, kind: "rubblePile", side: "road", size: "medium" },
      { at: 0.78, kind: "rock", side: "north", size: "medium" },
    ],
  },
  grassland: {
    version: 2,
    road: { path: "normal", shape: "gentle", surface: "dirt", condition: "intact" },
    zones: [
      { span: [0, 0.4], north: "gapped", south: "gapped", scatter: "lush" },
      { span: [0.4, 0.75], north: "gapped", south: "thick", scatter: "normal" },
      { span: [0.75, 1], north: "thick", south: "gapped", scatter: "lush" },
    ],
    landmarks: [
      { at: 0.22, kind: "bigTree", side: "south", size: "large" },
      { at: 0.5, kind: "bush", side: "north", size: "medium" },
      { at: 0.8, kind: "rock", side: "south", size: "small" },
    ],
  },
  camp: {
    version: 2,
    road: { path: "normal", shape: "straight", surface: "dirt", condition: "worn" },
    zones: [
      { span: [0, 0.35], north: "gapped", south: "gapped", scatter: "normal" },
      { span: [0.35, 0.7], north: "thick", south: "gapped", scatter: "normal" },
      { span: [0.7, 1], north: "gapped", south: "thick", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.18, kind: "fenceWood", side: "north", size: "medium" },
      { at: 0.45, kind: "haystack", side: "south", size: "medium" },
      { at: 0.75, kind: "fenceWood", side: "south", size: "medium" },
    ],
  },
  // —— 2026-12-07 新增 6 地形预设（kind 与 terrain.<id>.json 的 tiles.landmark 键对齐）——
  town: {
    version: 2,
    road: { path: "normal", shape: "straight", surface: "brick", condition: "worn" },
    zones: [
      { span: [0, 0.35], north: "thick", south: "thick", scatter: "sparse" },
      { span: [0.35, 0.7], north: "gapped", south: "gapped", scatter: "sparse" },
      { span: [0.7, 1], north: "thick", south: "thick", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.1, kind: "streetLamp", side: "road", size: "small" },
      { at: 0.24, kind: "door", side: "north", size: "medium" },
      { at: 0.5, kind: "fountain", side: "road", size: "large" },
      { at: 0.68, kind: "barrel", side: "north", size: "small" },
      { at: 0.82, kind: "crate", side: "south", size: "small" },
      { at: 0.93, kind: "sign", side: "north", size: "small" },
    ],
  },
  village: {
    version: 2,
    road: { path: "normal", shape: "gentle", surface: "dirt", condition: "worn" },
    zones: [
      { span: [0, 0.35], north: "gapped", south: "gapped", scatter: "normal" },
      { span: [0.35, 0.7], north: "gapped", south: "open", scatter: "normal" },
      { span: [0.7, 1], north: "open", south: "gapped", scatter: "lush" },
    ],
    landmarks: [
      { at: 0.14, kind: "appleTree", side: "north", size: "medium" },
      { at: 0.3, kind: "fenceWood", side: "south", size: "medium" },
      { at: 0.46, kind: "well", side: "road", size: "medium" },
      { at: 0.62, kind: "haystack", side: "north", size: "large" },
      { at: 0.78, kind: "blossomTree", side: "south", size: "medium" },
      { at: 0.9, kind: "cart", side: "north", size: "small" },
    ],
  },
  haunt: {
    version: 2,
    road: { path: "normal", shape: "winding", surface: "brick", condition: "broken" },
    zones: [
      { span: [0, 0.4], north: "thick", south: "thick", scatter: "sparse" },
      { span: [0.4, 0.75], north: "thick", south: "dense", scatter: "sparse" },
      { span: [0.75, 1], north: "dense", south: "thick", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.12, kind: "torch", side: "road", size: "small" },
      { at: 0.26, kind: "cobweb", side: "north", size: "small" },
      { at: 0.42, kind: "grave", side: "south", size: "medium" },
      { at: 0.58, kind: "bones", side: "road", size: "small" },
      { at: 0.74, kind: "coffin", side: "north", size: "large" },
      { at: 0.9, kind: "altar", side: "road", size: "large" },
    ],
  },
  basement: {
    version: 2,
    road: { path: "narrow", shape: "gentle", surface: "brick", condition: "intact" },
    zones: [
      { span: [0, 0.35], north: "thick", south: "thick", scatter: "sparse" },
      { span: [0.35, 0.7], north: "thick", south: "gapped", scatter: "normal" },
      { span: [0.7, 1], north: "thick", south: "thick", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.12, kind: "torch", side: "road", size: "small" },
      { at: 0.28, kind: "barrel", side: "north", size: "small" },
      { at: 0.44, kind: "bookcase", side: "south", size: "medium" },
      { at: 0.6, kind: "crate", side: "north", size: "small" },
      { at: 0.76, kind: "sleepingBag", side: "south", size: "small" },
      { at: 0.9, kind: "table", side: "road", size: "small" },
    ],
  },
  snowfield: {
    version: 2,
    road: { path: "wide", shape: "gentle", surface: "gravel", condition: "worn" },
    zones: [
      { span: [0, 0.35], north: "open", south: "open", scatter: "sparse" },
      { span: [0.35, 0.7], north: "gapped", south: "open", scatter: "sparse" },
      { span: [0.7, 1], north: "open", south: "gapped", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.16, kind: "snowPine", side: "north", size: "medium" },
      { at: 0.36, kind: "drift", side: "road", size: "small" },
      { at: 0.56, kind: "iceRock", side: "south", size: "large" },
      { at: 0.76, kind: "drift", side: "north", size: "small" },
      { at: 0.9, kind: "campfire", side: "road", size: "small" },
    ],
  },
  void: {
    version: 2,
    road: { path: "normal", shape: "winding", surface: "brick", condition: "intact" },
    zones: [
      { span: [0, 0.35], north: "gapped", south: "gapped", scatter: "sparse" },
      { span: [0.35, 0.7], north: "open", south: "gapped", scatter: "normal" },
      { span: [0.7, 1], north: "gapped", south: "open", scatter: "sparse" },
    ],
    landmarks: [
      { at: 0.14, kind: "rift", side: "road", size: "small" },
      { at: 0.32, kind: "crystal", side: "north", size: "medium" },
      { at: 0.5, kind: "altar", side: "road", size: "large" },
      { at: 0.68, kind: "crystal", side: "south", size: "large" },
      { at: 0.86, kind: "portal", side: "road", size: "medium" },
    ],
  },
};

/** 默认设计单：按地形取预设，再按 risk/encounter 微调（危险段更破损、密带更厚、掩体更多）。 */
export function defaultBlueprint(terrainId: string, meta: { risk?: string; enemies?: unknown; chests?: unknown }, seed = 1): Blueprint {
  const base = PRESETS[terrainId] || PRESETS.grassland;
  const bp: Blueprint = JSON.parse(JSON.stringify(base));
  const danger = meta.risk === "danger";
  if (danger) {
    if (bp.road.condition === "intact") bp.road.condition = "worn";
    for (const z of bp.zones) {
      if (z.north === "open") z.north = "gapped";
      if (z.south === "open") z.south = "gapped";
    }
  }
  // 地标 at 加种子抖动，避免每段同款排布（保序）
  const rng = mulberry(seed ^ 0x77aa);
  const jitter = bp.landmarks.map(() => (rng() - 0.5) * 0.06);
  bp.landmarks = bp.landmarks
    .map((lm, i) => ({ ...lm, at: Math.max(0.04, Math.min(0.96, lm.at + jitter[i])) }))
    .sort((a, b) => a.at - b.at);
  bp.beats = alignBeats([], meta, seed);
  return bp;
}

// ---------- 编译 ----------

export interface ComposeCtx {
  width: number;
  height?: number;
  seed: number;
  /** 可走带内的实体地标 kind（阻挡）；不在此集合的 kind 只换色 */
  solidKinds?: ReadonlySet<string>;
}

function zoneAt(zones: BlueprintZone[], t: number): BlueprintZone {
  for (const z of zones) if (t >= z.span[0] && t < z.span[1]) return z;
  return zones[zones.length - 1];
}

/** 路面中心行曲线：由 sampleSegmentLayout 采样（50% 弯路、振幅逐段不同），
 *  再叠加设计单 shape 的形态；中心与振幅夹进可走带（路面两侧各留 ≥1 行路肩）。 */
function roadCenterCurve(shape: string, layout: SegmentLayout, width: number, roadHalf: number): number[] {
  const base = layoutCenterCurve(layout, width);
  const mid = (layout.walkTop + layout.walkBot) / 2;
  const out: number[] = [];
  for (let c = 0; c < width; c++) {
    const t = width <= 1 ? 0 : c / (width - 1);
    let off = 0;
    if (shape === "gentle") off = Math.sin(t * Math.PI + layout.curvePhase) * 0.7;
    else if (shape === "winding") off = Math.sin(t * Math.PI * 2.2 + layout.curvePhase) * 1.0 + Math.sin(t * Math.PI * 5.1 + layout.curvePhase * 2) * 0.3;
    else if (shape === "dip") off = Math.exp(-((t - 0.5) ** 2) / 0.02) * 1.2;
    const hi = layout.walkBot - roadHalf - 1, lo = layout.walkTop + roadHalf + 1;
    const clampLo = lo <= hi ? lo : Math.round(mid), clampHi = lo <= hi ? hi : Math.round(mid);
    out.push(Math.max(clampLo, Math.min(clampHi, Math.round(mid + off))));
  }
  // 直路（无形态摆动）时退回纯采样曲线，保证 50% 弯路口径在两条产线上一致
  return shape === "straight" ? base : out;
}

const PATH_HALF: Record<string, number> = { narrow: 1, normal: 2, wide: 3 };   // 中心 ±半宽 → 3/5/7 行？取核心行夹断
const WEAR_P: Record<string, number> = { intact: 0.06, worn: 0.16, broken: 0.3 };
const SCATTER_P: Record<string, number> = { sparse: 0.05, normal: 0.12, lush: 0.22 };
const LM_LEN: Record<string, [number, number]> = { small: [1, 2], medium: [2, 4], large: [4, 6] };

/** 编译设计单 → 语义图 + 掩码 + 地标槽 + 锚点。违反不变量抛 ComposeError。 */
export function compose(bp: Blueprint, ctx: ComposeCtx): ComposeResult {
  const W = Math.max(SEGMENT_LAYOUT_CFG.widthCols.min, Math.min(SEGMENT_LAYOUT_CFG.widthCols.max, ctx.width | 0));
  const Hh = ctx.height || H;
  const rng = mulberry(ctx.seed || 1);
  const solid = ctx.solidKinds || SOLID_LANDMARKS;
  const sem = new Array<string>(W * Hh).fill(SEM.SKY);
  const put = (c: number, r: number, s: string) => {
    if (c >= 0 && c < W && r >= 0 && r < Hh) sem[r * W + c] = s;
  };
  const at = (c: number, r: number) => sem[r * W + c];

  // ★ 2026-12-09 配置化：每段独立采样行带布局（可走带 8~16 行 / 50% 弯路 / 振幅逐段不同），
  //   独立种子不扰动主 rng 序列 —— 同 (blueprint, terrain, width, seed) 依旧必同输出
  const layout = sampleSegmentLayout(mulberry((ctx.seed || 1) ^ 0x51eed), W);
  const { walkTop, walkBot } = layout;
  const curvedShape = layout.curved ? (bp.road.shape === "straight" ? "gentle" : bp.road.shape) : "straight";
  const center = roadCenterCurve(curvedShape, layout, W, Math.min(PATH_HALF[bp.road.path] ?? 2, Math.max(1, Math.floor((walkBot - walkTop - 1) / 2))));
  const half = Math.min(PATH_HALF[bp.road.path] ?? 2, Math.max(1, Math.floor((walkBot - walkTop - 1) / 2)));
  const wearP = WEAR_P[bp.road.condition] ?? 0.15;

  // 1) 行带骨架 + 区段密带：可走带之外的地面带（skyTop..walkTop-1 / walkBot+1..Hh-2）
  //    按 zone 密度铺墙带（采样到 16 行满宽时自然消失），底行恒为 WALL
  for (let c = 0; c < W; c++) {
    const t = c / Math.max(1, W - 1);
    const z = zoneAt(bp.zones, t);
    put(c, SKY_ROWS, SEM.HORIZON);
    const band = (r: number, density: string, scatter: string) => {
      let s: string;
      if (density === "dense") s = SEM.WALL;
      else if (density === "thick") s = rng() < 0.9 ? SEM.WALL : SEM.WALL_GAP;
      else if (density === "gapped") s = (c % 9) < 6 ? SEM.WALL : SEM.WALL_GAP;
      else s = rng() < 0.25 ? SEM.WALL : SEM.WALL_GAP;                     // open
      if (s === SEM.WALL_GAP) s = rng() < SCATTER_P[scatter] ? SEM.GRASS_ALT : SEM.GRASS;
      put(c, r, s);
    };
    for (let r = SKY_ROWS + 1; r < walkTop; r++) band(r, z.north, z.scatter);
    for (let r = walkBot + 1; r < Hh - 1; r++) band(r, z.south, z.scatter);
    put(c, Hh - 1, SEM.WALL);
  }
  // 2) 可走带：草基调 + 路面（沿曲线） + 破损（破损按列成团：2~5 列一段，避免椒盐碎斑）
  const wearSeed = mulberry((ctx.seed || 1) ^ 0xbeef);
  const wearRun = new Array<boolean>(W).fill(false);
  {
    let c = 0;
    while (c < W) {
      const len = 2 + Math.floor(wearSeed() * 4);
      const on = wearSeed() < wearP;
      for (let i = 0; i < len && c + i < W; i++) wearRun[c + i] = on;
      c += len;
    }
  }
  for (let c = 0; c < W; c++) {
    const t = c / Math.max(1, W - 1);
    const z = zoneAt(bp.zones, t);
    const c0 = center[c];
    for (let r = walkTop; r <= Math.min(walkBot, Hh - 2); r++) {
      const onRoad = Math.abs(r - c0) <= half;
      if (onRoad) {
        const edge = Math.abs(r - c0) === half;              // 路缘行：少量啃边碎块
        const worn = wearRun[c] && (edge ? rng() < 0.5 : rng() < 0.8);
        put(c, r, worn ? SEM.ROAD_WORN : SEM.ROAD);
      } else {
        put(c, r, rng() < SCATTER_P[z.scatter] ? SEM.GRASS_ALT : SEM.GRASS);
      }
    }
  }
  // 3) 地标（at 保序重映射：乘种子节奏曲线制造疏密）
  const base = sem.slice();
  const landmarks: ComposeLandmark[] = [];
  const taken = new Set<number>();
  const rhythm = (x: number) => x + 0.04 * Math.sin(x * Math.PI * 3 + rng() * 0.0);
  for (const lm of bp.landmarks) {
    const [lo, hi] = LM_LEN[lm.size] || LM_LEN.medium;
    const len = lo + Math.floor(rng() * (hi - lo + 1));
    let col = Math.round(Math.max(0.02, Math.min(0.98, rhythm(lm.at))) * (W - len - 2)) + 1;
    for (let k = 0; k < 12 && [...Array(len)].some((_, i) => taken.has(col + i)); k++) {
      col = 1 + Math.floor(rng() * (W - len - 2));
    }
    const c0 = center[col] ?? 10;
    const row = lm.side === "north" ? c0 - half - 1 : lm.side === "south" ? c0 + half + 1 : c0;
    const solidLm = solid.has(lm.kind);
    for (let i = 0; i < len; i++) {
      put(col + i, row, SEM.LANDMARK);
      taken.add(col + i);
    }
    landmarks.push({ kind: lm.kind, side: lm.side, col, row, len, solid: solidLm });
  }
  // 4) 锚点（beats）：where → 相对路面位置；near → 贴地标靠路一侧
  const anchors: ComposeAnchor[] = [];
  for (const bt of bp.beats) {
    const col = Math.max(2, Math.min(W - 3, Math.round(bt.at * (W - 4)) + 2));
    const c0 = center[col] ?? 10;
    let row = c0;
    if (bt.where === "roadside") row = rng() < 0.5 ? c0 - half - 1 : c0 + half + 1;
    else if (bt.where === "behind_cover") {
      const near = bt.near != null ? landmarks[bt.near] : null;
      const base = near ? near.col + near.len : col;
      row = (near?.row ?? c0 - half - 1) + (near && near.row > c0 ? 1 : -1) * 0;
      anchors.push({ who: bt.who, where: bt.where, col: Math.max(2, Math.min(W - 3, base)), row: clampRow(near ? (near.side === "south" ? near.row - 1 : near.row + 1) : row), near: bt.near });
      continue;
    } else if (bt.where === "dead_end") row = c0 + half;
    anchors.push({ who: bt.who, where: bt.where, col, row: clampRow(row), near: bt.near });
  }
  function clampRow(r: number) { return Math.max(walkTop, Math.min(walkBot, r)); }

  // 5) 碰撞掩码：行带掩码（随本段 layout）∪ 可走带内的阻挡语义（实体地标 + 水）
  const blocked = segmentBandMask(W, Hh, walkTop, walkBot);
  for (let r = walkTop; r <= Math.min(walkBot, Hh - 1); r++) {
    for (let c = 0; c < W; c++) {
      const s = at(c, r);
      if (s === SEM.WATER) blocked[r * W + c] = 1;
      else if (s === SEM.LANDMARK) {
        const lm = landmarks.find((x) => c >= x.col && c < x.col + x.len && x.row === r);
        if (lm?.solid) blocked[r * W + c] = 1;
      }
    }
  }

  // ── 不变量 ──
  for (let r = SKY_ROWS; r < Hh; r++) {
    for (let c = 0; c < W; c++) if (!at(c, r)) throw new ComposeError(`行 ${r} 列 ${c} 无语义`);
  }
  for (let c = 0; c < W; c++) {
    let road = false;
    for (let r = walkTop; r <= walkBot; r++) {
      const s = at(c, r);
      if (s === SEM.ROAD || s === SEM.ROAD_WORN) { road = true; break; }
    }
    if (!road) throw new ComposeError(`列 ${c} 可走带内无路面`);
  }
  // 连通：出生列 → 出口列（可走格 = 可走带内非阻挡）
  const free = (c: number, r: number) => r >= walkTop && r <= walkBot && !blocked[r * W + c];
  const seen = new Uint8Array(W * Hh);
  const q: number[] = [];
  for (let r = walkTop; r <= walkBot; r++) if (free(2, r)) { seen[r * W + 2] = 1; q.push(r * W + 2); }
  for (let k = 0; k < q.length; k++) {
    const i = q[k], r = (i / W) | 0, c = i % W;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (!free(nc, nr) || seen[nr * W + nc]) continue;
      seen[nr * W + nc] = 1; q.push(nr * W + nc);
    }
  }
  let reachExit = false;
  for (let r = walkTop; r <= walkBot; r++) if (seen[r * W + (W - 3)]) reachExit = true;
  if (!reachExit) throw new ComposeError("出生列到出口列不连通");
  for (const a of anchors) {
    if (blocked[a.row * W + a.col]) throw new ComposeError(`锚点 ${a.who}@${a.col},${a.row} 落在阻挡格`);
  }
  return { sem, base, blocked, landmarks, anchors, roadCenter: center, layout, width: W, height: Hh };
}
