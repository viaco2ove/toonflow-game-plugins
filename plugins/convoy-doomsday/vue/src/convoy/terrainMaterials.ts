/**
 * terrainMaterials.ts —— 末日车队 · 路段「材质包」（设计 v2.1 第 ③ 层）
 *
 * 语义图 → 图块层。材质包可替换：
 *   A 包（本文件，零生图）：语义 → 地形 palette / tiles 表里的现成砖。
 *     · tiles 表（terrain.<id>.json 的 tiles 字段）给每个语义槽位多候选 gid，按 (列,行,seed)
 *       确定性挑一，解决「整片路一个砖」的单调；缺槽位回退 palette 单砖。
 *     · 路缘过渡砖（edge）只出现在草地与路面的交界格（修掉旧拼装器乱撒的碎片感）。
 *     · 地标优先用 tiles.landmark[kind] 的精灵（blocked sprite），底砖按覆盖前的底层语义铺。
 *   B 包（后续）：可平铺地面纹理条 + 透明地标精灵。
 *   C 包（过渡兼容）：现状样例整图，见 convoySegment.applySampleTerrain。
 *
 * 约定：ground 层行 4~19 满铺不透明砖（黑块在构造上不可能）；透明/阻挡精灵只进 props 层。
 */
import { SEM, mulberry, type ComposeResult } from "./terrainCompose";

export interface Palette {
  grass: number; grassAlt: number; grassEdge: number;
  dirt: number; dirtAlt: number; wall: number; tree: number; water: number;
  [k: string]: number;
}

/** tiles 表：语义槽位 → 候选 gid 列表；landmark 槽位按 kind 细分 */
export interface TilesTable {
  grass?: number[]; grassAlt?: number[]; edge?: number[];
  roadMain?: number[]; roadWorn?: number[]; crack?: number[]; band?: number[]; scatter?: number[];
  landmark?: Record<string, number[]>;
  [k: string]: any;
}

export interface MaterialOut { ground: number[]; props: number[] }

/** 路面主色 / 破损色：surface 枚举 → palette 键对 */
const SURFACE_PAIR: Record<string, [keyof Palette, keyof Palette]> = {
  dirt: ["dirt", "dirtAlt"],
  brick: ["dirtAlt", "dirt"],
  gravel: ["dirtAlt", "dirt"],
};

/** 无 tiles 表时地标 kind 的兜底画法（M1 口径） */
type Draw = "propsWall" | "propsTree" | "groundRubble" | "groundWater";
const LANDMARK_DRAW: Record<string, Draw> = {
  wall: "propsWall", fence: "propsWall", fenceWood: "propsWall", brokenWall: "propsWall",
  barricade: "propsWall", wreck: "propsWall", collapsedBuilding: "propsWall", sandbag: "propsWall",
  streetLamp: "propsWall", cart: "propsWall", silo: "propsWall", well: "propsWall",
  tractor: "propsWall", shrine: "propsWall", tent: "propsWall", watchtower: "propsWall",
  rock: "propsTree", boulder: "propsTree", treeCluster: "propsTree", bigTree: "propsTree",
  bush: "propsTree", stump: "propsTree", fallenLog: "propsTree", scarecrow: "propsTree", haystack: "propsTree",
  rubblePile: "groundRubble", crater: "groundRubble", campfire: "groundRubble",
  water: "groundWater", stream: "groundWater",
};

/** 确定性挑候选：同 (列,行,seed,槽位) 必同 gid */
function pick(arr: number[] | undefined, fallback: number, c: number, r: number, seed: number, salt: number): number {
  if (!arr || !arr.length) return fallback;
  if (arr.length === 1) return arr[0];
  const h = (Math.imul(c + 1, 2654435761) ^ Math.imul(r + 1, 40503) ^ Math.imul(seed | 0, 971) ^ Math.imul(salt, 6151)) >>> 0;
  return arr[h % arr.length];
}

/**
 * A 包上色。
 * @param res     compose 的语义图结果
 * @param pal     地形 palette（terrain.<id>.json，白名单单源之一）
 * @param surface 设计单的路面枚举
 * @param seed    噪声种子（与 compose 同种子亦可，确定性由调用方保证）
 * @param tiles   可选多候选表（terrain.<id>.json 的 tiles 字段）
 */
export function applyMaterialA(
  res: ComposeResult, pal: Palette, surface: string, seed: number, tiles?: TilesTable | null,
): MaterialOut {
  const { sem, base, width: W, height: H, landmarks } = res;
  const t = tiles || {};
  const ground = new Array<number>(W * H).fill(0);
  const props = new Array<number>(W * H).fill(0);
  const rng = mulberry(seed ^ 0x9e37);
  const [mainKey, wornKey] = SURFACE_PAIR[surface] || SURFACE_PAIR.dirt;
  const main = pal[mainKey] ?? pal.dirt;
  const worn = pal[wornKey] ?? pal.dirtAlt;
  const isRoad = (s: string) => s === SEM.ROAD || s === SEM.ROAD_WORN;

  const lmAt = new Map<number, { kind: string; sprite: number }>();
  for (const lm of landmarks) {
    // ★ 精灵带透明边：同一地标实例共用一个 gid（per-cell 挑会把sprite 切碎）
    const sprite = pick(t.landmark?.[lm.kind], 0, lm.col, lm.row, seed, 11);
    for (let i = 0; i < lm.len; i++) lmAt.set(lm.row * W + lm.col + i, { kind: lm.kind, sprite });
  }
  // ★ 密带精灵同理：整段共用一个 gid（墙/树族 per-cell 混挑 = 雪花噪点，实测教训）
  const bandGid = pick(t.band, pal.tree, 0, 0, seed, 6);

  const grassAt = (c: number, r: number, alt: boolean) =>
    alt ? pick(t.grassAlt, pal.grassAlt, c, r, seed, 2) : pick(t.grass, pal.grass, c, r, seed, 1);

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      const s = sem[i];
      if (s === SEM.SKY) continue;                                   // 行 0~3 留空
      const kind = lmAt.get(i)?.kind;
      if (s === SEM.LANDMARK && kind) {
        const sprite = lmAt.get(i)!.sprite;
        const under = base[i];
        // 底砖按覆盖前的底层语义铺（地标压在路面/草地上都不露洞）
        if (under === SEM.ROAD || under === SEM.ROAD_WORN) {
          ground[i] = under === SEM.ROAD ? pick(t.roadMain, main, c, r, seed, 3) : pick(t.roadWorn, worn, c, r, seed, 4);
        } else if (under === SEM.WATER) ground[i] = pal.water;
        else ground[i] = grassAt(c, r, under === SEM.GRASS_ALT);
        if (sprite) {
          props[i] = sprite;
        } else {
          const draw = LANDMARK_DRAW[kind] ?? "propsWall";
          if (draw === "propsWall") props[i] = pal.wall;
          else if (draw === "propsTree") props[i] = pal.tree;
          else if (draw === "groundRubble") ground[i] = pal.dirtAlt;
          else ground[i] = pal.water;
        }
        continue;
      }
      switch (s) {
        case SEM.HORIZON: ground[i] = pick(t.edge, pal.grassEdge, c, r, seed, 5); break;
        case SEM.WALL:
          ground[i] = grassAt(c, r, rng() < 0.2);
          props[i] = bandGid;
          break;
        case SEM.WALL_GAP:
        case SEM.GRASS:
        case SEM.GRASS_ALT: {
          // ★ 路缘归位：edge 只出现在与路面四邻接的草格；其余按 scatter 密度铺草
          const nearRoad = (c > 0 && isRoad(sem[i - 1])) || (c < W - 1 && isRoad(sem[i + 1]))
            || (r > 0 && isRoad(sem[i - W])) || (r < H - 1 && isRoad(sem[i + W]));
          if (nearRoad) ground[i] = pick(t.edge, pal.grassEdge, c, r, seed, 5);
          else ground[i] = grassAt(c, r, s === SEM.GRASS_ALT || rng() < 0.12);
          if (t.scatter?.length && rng() < 0.07) props[i] = pick(t.scatter, 0, c, r, seed, 7);
          break;
        }
        case SEM.ROAD: ground[i] = surface === "gravel" && rng() < 0.45
          ? pick(t.roadWorn, worn, c, r, seed, 4) : pick(t.roadMain, main, c, r, seed, 3); break;
        case SEM.ROAD_WORN: {
          // worn = 亮色变体为主 + 低概率暗裂（crack 槽）；暗色混进主路会像洞（实测教训）
          const baseW = surface === "gravel" && rng() < 0.45
            ? pick(t.roadMain, main, c, r, seed, 3) : pick(t.roadWorn, worn, c, r, seed, 4);
          ground[i] = rng() < 0.22 ? pick(t.crack, baseW, c, r, seed, 8) : baseW;
          break;
        }
        case SEM.RUBBLE: ground[i] = pal.dirtAlt; break;
        case SEM.WATER: ground[i] = pal.water; break;
        default: ground[i] = pal.grass; break;
      }
    }
  }
  return { ground, props };
}

/** gid 白名单单源：palette 全部值 ∪ tiles 表全部 gid（门闸 / 合并过滤共用） */
export function allowedGids(ref: { palette?: Record<string, number>; tiles?: TilesTable } | null | undefined): Set<number> {
  const out = new Set<number>([0]);
  for (const v of Object.values(ref?.palette || {})) if (typeof v === "number") out.add(v);
  const t = (ref?.tiles || {}) as TilesTable;
  for (const [k, v] of Object.entries(t)) {
    if (k === "landmark") {
      for (const arr of Object.values(v || {})) if (Array.isArray(arr)) for (const g of arr) out.add(Number(g));
    } else if (Array.isArray(v)) for (const g of v) out.add(Number(g));
  }
  return out;
}

// ───────────────────── B 包（2026-12-06 M4）：编译器布局 + 样例插画纹理池 ─────────────────────

/** materialB 声明（terrain.<id>.json 的 materialB 字段，由 build_material_atlas.py 生成） */
export interface MaterialB {
  atlas: string;                       // 专属图集（相对 maps/，如 ../images/terrain-materials/ruins.png）
  columns: number;                     // 图集列数（= 样例宽）
  rowsTotal: number;
  /** 图集行区间：road 路面 4 行 / shN 北肩 2 行 / shS 南肩 2 行 / bN 北带 2 行 / bS 南带 4 行 */
  rows: Record<string, [number, number]>;
  /** A 包地标 kind → B 图集内拷贝精灵的 gid */
  sprites: Record<string, number[]>;
}

/** B 包地图的 tilesets[0]：渲染层（sampleTilesetFor / 编辑器 activeTileset）检测到 image 即加载专属图集 */
export function makeTilesetB(mb: MaterialB) {
  return { firstgid: 1, image: mb.atlas, columns: mb.columns,
           imagewidth: mb.columns * 32, imageheight: mb.rowsTotal * 32 };
}

/**
 * B 包上色：语义图 → 样例插画条带（横向按图集列循环，接缝由渲染层镜像平铺吸收）。
 * ground 全部用 B 图集 gid（不透明插画块）；props 只放地标精灵（B 图集尾部的拷贝）。
 * 调用方负责把地图 tilesets[0] 换成 makeTilesetB(mb)。
 */
export function applyMaterialB(res: ComposeResult, mb: MaterialB, seed: number): MaterialOut {
  const { sem, width: W, height: H } = res;
  const cols = Math.max(1, mb.columns);
  const ground = new Array<number>(W * H).fill(0);
  const props = new Array<number>(W * H).fill(0);
  const rr = mb.rows;
  const band = (name: string) => rr[name] || [0, 0];
  const gidAt = (name: string, rel: number, c: number) => {
    const b = band(name);
    const r0 = b[0] + Math.max(0, Math.min(b[1] - b[0], rel));
    return 1 + r0 * cols + (((c % cols) + cols) % cols);
  };
  void seed; // B 包纹理天然随列变化，不需要额外噪声；保留参数保持签名一致

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      if (sem[i] === SEM.SKY) continue;                        // 行 0~3 留空
      let g: number;
      if (r === 4) g = gidAt("bN", 0, c);
      else if (r <= 6) g = gidAt("bN", r - 5, c);              // 北树墙带 5~6
      else if (r <= 8) g = gidAt("shN", r - 7, c);             // 北肩 7~8
      else if (r <= 12) g = gidAt("road", r - 9, c);           // 路面 9~12
      else if (r <= 14) g = gidAt("shS", r - 13, c);           // 南肩 13~14
      else if (r <= 18) g = gidAt("bS", r - 15, c);            // 南树墙带 15~18
      else g = gidAt("bS", (band("bS")[1] - band("bS")[0]), c); // 行 19 底边
      ground[i] = g;
      // ★ B 包不放像素地标精灵：插画面自带细节（废车/路灯/塌楼都在带纹理里），
      //   像素精灵压上去会风格混搭；地标的玩法意义由锚点（对象站位）承担
    }
  }
  return { ground, props };
}

/** 材质调度统一入口：material 显式指定优先；否则 terrainRef.materialB 存在走 B 包（插画纹理池），无则 A 包（像素砖）。
 *  ★ 2026-12-08（用户反馈「agent 生成后看见的依然是样例图」）：B 包图集切自样例插画，
 *  agent/默认设计单走 B 时观感≈样例图，AI 像白跑。现游戏与编辑器默认显式传 "A"，
 *  B 仅留给编辑器「插画材质」对比开关。 */
export function composeLayers(
  res: ComposeResult,
  ref: { palette?: Palette; tiles?: TilesTable; materialB?: MaterialB } | null | undefined,
  surface: string, seed: number,
  material?: "A" | "B",
): MaterialOut & { tilesetB?: ReturnType<typeof makeTilesetB> } {
  const useB = material ? material === "B" : !!ref?.materialB;
  if (useB && ref?.materialB) {
    const out = applyMaterialB(res, ref.materialB, seed);
    return { ...out, tilesetB: makeTilesetB(ref.materialB) };
  }
  return applyMaterialA(res, ref?.palette || ({} as Palette), surface, seed, ref?.tiles);
}
