/**
 * segmentMap.ts - 末日车队 · 路段 → 横向长卷轴 Tiled 地图生成器
 *
 * 定位：toonflow-field-survival 横板化 / 轻地图化。
 *   - 路段 meta（state.convoy.segment，由 convoy_drive 按模板拼装：模板/天气/时段/风险/敌人/宝箱）
 *     → 生成一张"横向长、纵向短"的 Tiled JSON（土路居中、草地纵深、上下边界），直接喂给 fs 引擎
 *     （mapConfig.normalizeTiledMap → 烘焙 / 碰撞 / 实体注入 / AI 托管全部沿用）。
 *   - 危险段：敌人 placement=entry → 地图对象层直接放怪（进段即有野怪）。
 *   - 安全段：敌人 placement=loot-ambush → 宝箱带 ambush 字段，开箱时由宿主刷 1~2 只野怪。
 *   - 路边 NPC / 可拾取物资 / 通往下一段的出口（LEVEL_TRANSITION → convoySeg{n+1}）。
 *
 * 坐标口径（与 mapConfig.normalizeTiledMap 一致）：1 格 = 1 米 = 32px，地图中心为世界原点。
 *   对象：wx = obj.x/32 - W/2，wz = obj.y/32 - 1 - H/2  →  obj.x = col*32，obj.y = (row+1)*32。
 */

export const SEG_LEVEL_PREFIX = "convoySeg";

/** 关卡名（= storyMap.mapFiles 的 key = 文件 slug）；分叉变体用 #2/#3 后缀 */
export function segmentLevelName(seg: number, variant = 0): string {
  return variant > 0 ? `${SEG_LEVEL_PREFIX}${seg}#${variant}` : `${SEG_LEVEL_PREFIX}${seg}`;
}
export interface SegRef { seg: number; variant: number }
/**
 * ★ 2026-12-12 路段储存位：段号支持**负数**（有符号段轴 … -2,-1,0,1,2 …，与宿主
 *   convoy_window.py「有符号整数段号」模型一致）。
 *   前向链 = 1,2,3…；后向链（往回走）= 0,-1,-2…，每一步都是从未存在过的**新路段**
 *   → 消除「$1 $2 反复循环」的鬼打墙。
 */
export function parseSegmentLevel(levelName: string | null | undefined): SegRef | null {
  const m = /^convoySeg(-?\d+)(?:#([1-3]))?$/.exec(String(levelName ?? ""));
  return m ? { seg: Number(m[1]), variant: Number(m[2] || 0) } : null;
}
export function segmentIndexOf(levelName: string | null | undefined): number | null {
  return parseSegmentLevel(levelName)?.seg ?? null;
}
export function isSegmentLevel(levelName: string | null | undefined): boolean {
  return parseSegmentLevel(levelName) !== null;
}

// ---------- 图集调色板（compiled_dawnlike，gid） ----------
const G = {
  grass: 7865, grassAlt: 7985, grassEdge: 7866,
  dirt: 9298, brick: 9305,
  wall: 7858, tree: 7356, water: 8298,
  chest: 58, portal: 7905,
};
/** 敌方图鉴 id → fs entity_types 已声明的类型（精灵 / 档案走地图集，名字用路段自己的） */
export const ARCH_TYPE: Record<string, string> = {
  enemy_wanderer: "ZOMBIE",
  enemy_raider: "ORC",
  enemy_hound: "GOBLIN",
  enemy_scout: "BAT",
};
/** 敌人原型 id → 中文名（副本编译时给刷出来的怪起名用） */
export const ARCH_NAME: Record<string, string> = {
  enemy_wanderer: "游荡变异体",
  enemy_raider: "路霸",
  enemy_hound: "荒野恶犬",
  enemy_scout: "暗哨",
};
/** 路边 NPC 候选（gid 取 mulberryTown 真人 NPC 贴图） */
const NPC_POOL = [
  { name: "拾荒的老陈", gid: 4693, desc: "蹲在路边翻一堆废铁，愿意用消息换口粮" },
  { name: "流浪商人阿岚", gid: 4816, desc: "背着大包，兜售来路不明的物资" },
  { name: "独行的麦琪", gid: 5173, desc: "警惕地打量车队，似乎在找同伴" },
  { name: "哑叔", gid: 3858, desc: "不说话，只用手势指了指前面的路" },
  { name: "小铃铛", gid: 5138, desc: "躲在废车后面的小孩" },
];
/** 可拾取物资（pickup_item 协议：不论 entity_type 都进 npcs[] → 实体层拾取） */
const LOOT_POOL = ["干粮", "生锈的零件", "荧光石", "生锈的钥匙"];

function rng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SegmentSpec {
  seg: number;
  templateId: string;
  type: string;
  weather: string;
  time: string;
  risk: "safe" | "danger";
  narration: string;
  enemies: Array<{ id?: string; name?: string; count?: number; lv?: number; hp?: number; placement?: string }>;
  chests: Array<{ tier?: number; loot?: { exp: number; money: number; item: string } }>;
  seed?: number;
}

export interface BuiltSegment {
  levelName: string;
  tiled: Record<string, unknown>;
  width: number;
  height: number;
  /** 世界坐标（米，地图中心原点）的宝箱清单 —— 送宿主落 state.chests（ambush 开箱刷怪） */
  chests: Array<{ x: number; y: number; tier: number; loot?: { exp: number; money: number; item: string }; ambush: number }>;
  /**
   * ★ 2026-12-08 基础拼装撒下的**可走带阻挡树**格位（"col,row"）。
   *   在 buildSegmentTiled 时就记下来：后续 agent / 样例地形合并会把 b.tiled 的图块
   *   换成别的图集编号（树就没了），只能靠这份快照把「树的位置」与「碰撞」一起搬过去。
   */
  baseTreeCells?: string[];
  spec: SegmentSpec;
}

// ★ 2026-12-09 布局配置化重构：行带全部改为「每段采样 + 写进 tiled.layout」，
//   本文件不再持有任何硬编码行号。下面两个常量只是**旧图回退口径**（无 layout 块时）。
import {
  SEGMENT_LAYOUT_CFG,
  layoutCenterCurve,
  layoutOfTiled,
  sampleSegmentLayout,
  sampleSegmentWidth,
  type SegmentLayout,
} from "./segmentLayout";

const H = SEGMENT_LAYOUT_CFG.height;   // 纵向 20 格（画布固定），行带划分见 segmentLayout.ts
/** 玩家出生列：原 3，左端加了「返回上一段」传送门（col 1）后挪到 5 —— 落点净距约束
 *  PORTAL_CLEARANCE_M=3（App.vue），col5 与 col1 差 4 格 ≥3，出生不触发回传送门 */
const SPAWN_COL = 5;
/** 左端「返回上一段路」传送门列（★ 2026-12-12 有符号段轴：所有段都有，后向链 0/-1/-2… 一直往回） */
const BACK_PORTAL_COL = 1;

/** 旧图回退口径（仅 legacy 掩码 / 旧测试用；新图一律读 tiled.layout） */
export const SEG_WALK_TOP = 7;
export const SEG_WALK_BOT = 14;

/** 图集里真正 blocked 的调色板图块（compiled_dawnlike：tree 7356 / water 8298）。
 *  wall 7858 与 brick 9305 在图集里是石地板 / 木地板，blocked=false —— 旧实现靠图集标志判碰撞，
 *  树墙带里掺的石砖不阻挡（实测 40 段全部能从路面走出可走带）；样例专属图集更是没有标志，
 *  切片编号还会撞上公共图集的 blocked id，在路面上留下看不见的墙。 */
const BLOCKING_GIDS = new Set<number>([G.tree, G.water]);

/** 行带掩码：可走带置 0，其外的行置 1。row-major，长度 w*h。
 *  walkTop/walkBot 缺省 = 旧图回退口径（7~14）；新图由 tiled.layout 提供采样结果 */
export function segmentBandMask(
  w: number,
  h: number = H,
  walkTop: number = SEG_WALK_TOP,
  walkBot: number = SEG_WALK_BOT,
): number[] {
  const mask = new Array<number>(w * h).fill(0);
  for (let r = 0; r < h; r++) {
    if (r >= walkTop && r <= walkBot) continue;
    mask.fill(1, r * w, r * w + w);
  }
  return mask;
}

/** 段地图的碰撞掩码（碰撞的唯一真相源）：行带掩码 ∪ 可走带内的阻挡图块（任一图块层命中即阻挡）。
 *  行带从 tiled.layout 读取（2026-12-09 配置化），缺 layout 块回退旧口径 7~14。
 *  @param blocking 可走带内算作障碍的图块；样例专属图集没有语义，传空集只留行带掩码 */
export function segmentBlockedCells(
  tiled: { width?: unknown; height?: unknown; layout?: unknown; layers?: any[] },
  blocking: ReadonlySet<number> = BLOCKING_GIDS,
): number[] {
  const w = Number(tiled.width) | 0;
  const h = Number(tiled.height) | 0;
  const { walkTop, walkBot } = layoutOfTiled(tiled as any);
  const mask = segmentBandMask(w, h, walkTop, walkBot);
  if (!blocking.size) return mask;
  const walkBotC = Math.min(walkBot, h - 1);
  for (const l of tiled.layers ?? []) {
    if (l?.type !== "tilelayer" || !Array.isArray(l.data)) continue;
    for (let r = walkTop; r <= walkBotC; r++) {
      for (let c = 0; c < w; c++) {
        if (blocking.has(Number(l.data[r * w + c]))) mask[r * w + c] = 1;
      }
    }
  }
  return mask;
}

/**
 * ★ 2026-12-08 基础障碍树位（可走带内的**真阻挡**树，gid = G.tree）。
 *   背景：agent / 样例地形合并会把 Props 图块换成 agent 自己的图集编号，
 *   而碰撞掩码按 BLOCKING_GIDS（tree=7356 / water=8298）判定 → agent 编号一概不认
 *   → 实机所有路段的**路面阻挡数恒为 0**（障碍物画在画面上却不挡人）。
 *   修法：合并时保留基础拼装撒的那批阻挡树（视觉仍是公共图集的树，不是隐形墙），
 *   并把它们的格位并进碰撞掩码。
 *   ★ 这批树是「安全撒法」：撒的时候避开路口感应圈（portal ±3 / 出生 ±2），
 *     撒完还跑 BFS 连通性兜底（不连通整批回滚）→ 挡人但不封路、不挡路口。
 *   返回 "col,row" 列表（按行优先）。
 */
export function baseBlockingTreeCells(tiled: { width?: unknown; height?: unknown; layers?: any[] }): string[] {
  const w = Number(tiled.width) | 0;
  const h = Number(tiled.height) | 0;
  if (!w || !h) return [];
  const { walkTop, walkBot } = layoutOfTiled(tiled as any);
  const walkBotC = Math.min(walkBot, h - 1);
  const out: string[] = [];
  for (const l of tiled.layers ?? []) {
    if (l?.type !== "tilelayer" || !Array.isArray(l.data)) continue;
    if (String(l.name).toLowerCase() !== "props") continue;
    for (let r = walkTop; r <= walkBotC; r++) {
      for (let c = 0; c < w; c++) {
        if (Number(l.data[r * w + c]) === G.tree) out.push(c + "," + r);
      }
    }
  }
  return out;
}

/**
 * 由路段 meta 生成横向卷轴 Tiled 地图。
 * @param spec   state.convoy.segment（或 window[seg]）
 */
export function buildSegmentTiled(spec: SegmentSpec): BuiltSegment {
  const seg = Number(spec.seg);
  // ★ 变体段（修正2 修复）：levelName 必须带变体后缀——之前恒返回 "convoySegN"，
  //   变体预生成时 built 键是 "convoySegN#1" 但注册键是 "convoySegN"（还把主段注册覆盖污染），
  //   走到变体岔路传送门时地图包里没有 "convoySegN#1" → 「地图文件缺失」加载失败（实测）。
  //   变体号来源：宿主拼变体时 meta 带 forkVariant；显式 variant 字段兼容。
  const variant = Math.max(0, Math.round(Number((spec as any).variant ?? (spec as any).forkVariant ?? 0)));
  const r = rng(Number(spec.seed) || seg * 7919 + 17);
  // ★ 2026-12-09 配置化：宽度 = 区间采样（spec.width 显式给定则夹进硬区间，上限 10000 米）
  const W = sampleSegmentWidth(r, (spec as any).width);
  const danger = spec.risk === "danger";
  // ★ 每段独立采样行带布局（可走带 / 路面 / 弯路全部逐段不同），结果写进 tiled.layout
  const layout: SegmentLayout = sampleSegmentLayout(r, W);
  const { walkTop, walkBot, roadHalf } = layout;
  const center = layoutCenterCurve(layout, W);      // 每列路面中心行（弯路时沿曲线摆动）
  const skyTop = SEGMENT_LAYOUT_CFG.skyRows;        // 天空带行 0..skyTop-1
  const wallRow = H - 1;                            // 底部密墙行
  /** 第 col 列的路肩行（紧贴路缘、仍在可走带内；上下路肩按种子挑一边） */
  const shoulderRow = (col: number, upper: boolean) =>
    Math.max(walkTop, Math.min(walkBot, upper ? center[col] - roadHalf - 1 : center[col] + roadHalf + 1));
  /** 第 col 列的路面随机行 */
  const roadRow = (col: number) =>
    center[col] - roadHalf + Math.floor(r() * (roadHalf * 2 + 1));

  // ---------- 图块层 ----------
  const ground = new Array(W * H).fill(0);
  const props = new Array(W * H).fill(0);
  const put = (layer: number[], col: number, row: number, gid: number) => {
    if (col < 0 || col >= W || row < 0 || row >= H) return;
    layer[row * W + col] = gid;
  };
  // ★ 段内沿 X 分主题 patch（每 ~25~35m 一段）：草地明暗/路面材质/边界密树比例各不相同，
  //   解决「一整个路段都是差不多的感觉」——横向看过去有明显的分区节奏。
  const PATCH_W = 25 + Math.floor(r() * 10);
  type PatchTheme = { grassAltP: number; edgeP: number; brickP: number; treeP: number; wallP: number; propP: number };
  const PATCH_THEMES: PatchTheme[] = [
    { grassAltP: 0.22, edgeP: 0.10, brickP: 0.10, treeP: 0.75, wallP: 0.25, propP: 0.9 },  // 草甸·密树
    { grassAltP: 0.05, edgeP: 0.18, brickP: 0.35, treeP: 0.45, wallP: 0.55, propP: 1.3 },  // 砖路·疏林
    { grassAltP: 0.30, edgeP: 0.06, brickP: 0.05, treeP: 0.85, wallP: 0.15, propP: 0.7 },  // 原野·浓密
    { grassAltP: 0.12, edgeP: 0.14, brickP: 0.55, treeP: 0.35, wallP: 0.65, propP: 1.5 },  // 石板·荒芜
    { grassAltP: 0.18, edgeP: 0.10, brickP: 0.15, treeP: 0.65, wallP: 0.35, propP: 1.1 },  // 混合·常态
  ];
  const patchThemes: PatchTheme[] = [];
  for (let p = 0; p < Math.ceil(W / PATCH_W); p++) {
    const base = PATCH_THEMES[(p + seg) % PATCH_THEMES.length];
    // 每个 patch 有 15% 概率被替换成随机主题，避免每段节奏完全一样
    patchThemes.push(r() < 0.15 ? PATCH_THEMES[Math.floor(r() * PATCH_THEMES.length)] : base);
  }
  // 地面铺满地面带（天空行不铺）：路面格按每列曲线中心 ± roadHalf 判定（直路 = 平直带，弯路 = 蜿蜒带）
  for (let row = skyTop; row < H; row++) {
    for (let col = 0; col < W; col++) {
      const th = patchThemes[Math.floor(col / PATCH_W)] || PATCH_THEMES[0];
      const onRoad = Math.abs(row - center[col]) <= roadHalf;
      let gid = G.grass;
      if (onRoad) gid = r() < (1 - th.brickP) ? G.dirt : G.brick;
      else if (r() < th.grassAltP) gid = G.grassAlt;
      else if (r() < th.edgeP) gid = G.grassEdge;
      put(ground, col, row, gid);
    }
  }
  // 纵深边界：可走带之外的地面带（skyTop..walkTop-1 与 walkBot+1..wallRow-1）铺密树/墙封死
  //   （可走带采样到 16 行满宽时这两条带自然消失 —— 宽窄由配置区间逐段决定）；底行恒为密墙
  for (let col = 0; col < W; col++) {
    const th = patchThemes[Math.floor(col / PATCH_W)] || PATCH_THEMES[0];
    for (let row = skyTop; row < walkTop; row++) put(props, col, row, r() < th.treeP ? G.tree : G.wall);
    for (let row = walkBot + 1; row < wallRow; row++) put(props, col, row, r() < (th.treeP - 0.1) ? G.tree : G.wall);
    put(props, col, wallRow, r() < th.wallP ? G.wall : G.tree);
  }
  // 路边零散景物（不占路面）：撒在路肩行 —— 数量按 patch 的 propP 加权
  for (let col = 0; col < W; col += 10) {
    const th = patchThemes[Math.floor(col / PATCH_W)] || PATCH_THEMES[0];
    const n = Math.max(0, Math.round(th.propP));
    for (let i = 0; i < n; i++) {
      const c = Math.min(W - 1, col + Math.floor(r() * 10));
      put(props, c, shoulderRow(c, r() < 0.5), G.tree);
    }
  }
  // 偶尔一滩积水（安全段才有）：落在路肩
  if (!danger && r() < 0.5) {
    const col = Math.min(W - 4, 10 + Math.floor(r() * Math.max(1, W - 20)));
    const row = shoulderRow(col, r() < 0.5);
    for (let dc = 0; dc < 3; dc++) put(ground, col + dc, row, G.water);
  }

  // ---------- 对象层 ----------
  const objects: any[] = [];
  let oid = 1;
  const obj = (col: number, row: number, extra: Record<string, unknown>) => {
    const o: any = { id: oid++, x: col * 32, y: (row + 1) * 32, width: 32, height: 32, rotation: 0, visible: true, ...extra };
    if (o.properties && !Array.isArray(o.properties)) {
      o.properties = Object.entries(o.properties).map(([name, value]) => ({ name, type: typeof value === "number" ? "int" : "string", value }));
    }
    objects.push(o);
    return o;
  };
  // 玩家出生点（路段左端）：落在出生列的路面中心行（弯路时随曲线走）
  obj(SPAWN_COL, center[SPAWN_COL], { name: "SPAWN_POINT", point: true, properties: { entity_type: "SPAWN_POINT" } });
  // ★ 向后走（2026-12-12 路段储存位）：**所有段**的左端都放「返回上一段路」传送门，
  //   目标恒为 seg-1（有符号段轴：seg=0 → convoySeg-1，seg=-1 → convoySeg-2 …）。
  //   后向链每一步都是**从未存在过的新路段** → 往回走不会在两段之间反复循环（鬼打墙）。
  //   有缓存/存档的段直接载入，没有就由 prepareConvoySegment → convoy_drive 现场拼装生成。
  obj(BACK_PORTAL_COL, center[BACK_PORTAL_COL], {
    name: "Level Transition", gid: G.portal,
    properties: { entity_type: "LEVEL_TRANSITION", portalID: segmentLevelName(seg - 1), full_name: "← 返回上一段路" },
  });
  // ★ 修正2（2026-12-06 用户定稿）：右端不弹窗选择——岔路骨架 1~3 条并排摆成多个传送门
  //   （路面行内上下错开，full_name=岔路名），玩家走过去即进入对应路段。
  //   行布局（随本段路面中心浮动）：3 条 [-2,0,+2] / 2 条 [-1,+1] / 1 条 [0]，夹进可走带。
  //   出口判定取「最近的传送门」（感应圈 2.5m > 行距 2m，用最近而非首个命中防串道）。
  const forkDefs: Array<Record<string, any>> = (Array.isArray((spec as any).forks) && (spec as any).forks.length)
    ? (spec as any).forks.slice(0, 3)
    : [{ branch: "f1", label: "→ 前往下一段路" }];
  const exitBase = center[W - 3];
  const exitOffsets = forkDefs.length >= 3 ? [-2, 0, 2] : forkDefs.length === 2 ? [-1, 1] : [0];
  const exitRows = exitOffsets.map((o) => Math.max(walkTop, Math.min(walkBot, exitBase + o)));
  forkDefs.forEach((f, i) => {
    const variant = i === 0 ? 0 : i;
    obj(W - 3, exitRows[i], {
      name: "Level Transition", gid: G.portal,
      properties: {
        entity_type: "LEVEL_TRANSITION",
        portalID: segmentLevelName(seg + 1, variant),
        full_name: String(f?.label || f?.name || f?.title || `岔路 ${i + 1}`),
      },
    });
  });

  // ★ 副本感应圈（2026-12-14 副本设计.详细.md §6.2）：路段中段最多 3 个副本入口。
  //   portalID 用 "dungeon:<presetId>" 前缀标记 —— 前端 localTick 看到前缀就走**副本进入流程**
  //   （普通岔路门是直接 switchLevel；副本门必须先经宿主记回程锚点，否则退出副本回不去原位）。
  const dungeonDefs: any[] = Array.isArray((spec as any).dungeons) ? (spec as any).dungeons.slice(0, 3) : [];
  const dungeonPortalCols: number[] = [];
  dungeonDefs.forEach((d: any, i: number) => {
    const presetId = String(d?.presetId || d?.id || "");
    if (!presetId) return;
    // 分布在中段（35% / 55% / 75%），避开左端返回门与右端岔路门
    const col = Math.max(6, Math.min(W - 6, Math.round(W * (0.35 + 0.2 * i))));
    dungeonPortalCols.push(col);
    obj(col, center[col], {
      name: "Level Transition", gid: G.portal,
      properties: {
        entity_type: "LEVEL_TRANSITION",
        portalID: `dungeon:${presetId}`,
        full_name: String(d?.title || d?.name || `副本 ${i + 1}`),
      },
    });
  });

  // 危险段：进段即有野怪（spread 在路段中后段）
  const enemyGroups = Array.isArray(spec.enemies) ? spec.enemies : [];
  if (danger) {
    for (const g of enemyGroups) {
      const n = Math.max(1, Number(g.count || 1));
      for (let i = 0; i < n; i++) {
        const col = 14 + Math.floor(r() * (W - 26));
        const name = String(g.name || "野怪");
        obj(col, roadRow(col), {
          name, gid: 7441,
          properties: {
            entity_type: ARCH_TYPE[String(g.id || "")] || "GOBLIN", camp: "hostile",
            level: Number(g.lv || 1),
            bounty: JSON.stringify(g.bounty || { exp: Math.round(10 + 6 * Number(g.lv || 1)), money: Math.round(8 + 5 * Number(g.lv || 1)) }),
            // ★ npc_ex（2026-12-07）：故事专属形象（独立 png）与数值透传——
            //   entity_type 用 arch id（camp=hostile 兜底进 mobs[]），游戏/编辑器按 sprite_img 画 png
            ...(g.sprite ? { sprite_img: String(g.sprite), arch_id: String(g.id || ""), arch_name: name } : {}),
            ...(g.is_boss ? { is_boss: true } : {}),
            ...(Number(g.hp) > 0 ? { hp: Number(g.hp), atk: Number(g.atk || 6), def: Number(g.def || 2) } : {}),
          },
        });
      }
    }
  }
  // ★ 剧情.路段·发言（2026-12-10 用户定调「额外再加」）：扩充野怪实体——宿主 makeSeg
  //   独立 50% 掷骰命中才有 spec.exEnemies；在基础野怪之外**追加**摆进路段
  //   （图鉴名字/数值透传；pack 图鉴暂无 sprite 字段 → 无 sprite_img 时画图集 tile，
  //   头顶图鉴名是辨识点；图鉴补 sprite 后自动走 npc_ex png 通路）。
  const exGroups: any[] = Array.isArray((spec as any).exEnemies) ? (spec as any).exEnemies : [];
  for (const g of exGroups) {
    const n = Math.max(1, Number(g.count || 1));
    for (let i = 0; i < n; i++) {
      const col = 22 + Math.floor(r() * Math.max(4, W - 36));   // 中后段，不与基础组挤出生点
      const name = String(g.name || "未知存在");
      const lv = Number(g.lv || g.level || 3);
      obj(col, roadRow(), {
        name, gid: 7441,
        properties: {
          entity_type: ARCH_TYPE[String(g.id || "")] || "GOBLIN", camp: "hostile",
          level: lv,
          // ★ full_name=图鉴名：前端头顶渲染「哥布林(游荡变异体)」——扩充野怪没有
          //   专属 png 时（pack 图鉴暂无 sprite 字段），头顶图鉴名是主要辨识点
          full_name: name,
          // ★ 扩充标记（2026-12-10 设计原文「浮标：扩充」）——mapConfig 透传 → 实体
          //   ex_pack:true → drawMonster 头顶「扩充」浮标
          ex_pack: true,
          bounty: JSON.stringify(g.bounty || { exp: Math.round(12 + 8 * lv), money: Math.round(10 + 6 * lv) }),
          ...(g.sprite ? { sprite_img: String(g.sprite), arch_id: String(g.id || ""), arch_name: name } : {}),
          ...(g.is_boss ? { is_boss: true } : {}),
          ...(Number(g.hp) > 0 ? { hp: Number(g.hp), atk: Number(g.atk || 8), def: Number(g.def || 3) } : {}),
        },
      });
    }
  }

  // 宝箱：危险段 0~1 个，安全段 1~2 个；安全段的宝箱可能伏击 1~2 只野怪（开箱刷怪由宿主执行）
  const chestDefs: BuiltSegment["chests"] = [];
  const ambushGroup = enemyGroups.find((g) => g.placement === "loot-ambush") || null;
  const chestN = Math.max(0, Math.min(3, Array.isArray(spec.chests) ? spec.chests.length : (danger ? 0 : 1)));
  const usedCols = new Set<number>(seg >= 1 ? [SPAWN_COL, W - 3, BACK_PORTAL_COL] : [SPAWN_COL, W - 3]);
  const pickCol = (from: number, to: number) => {
    for (let k = 0; k < 20; k++) {
      const c = from + Math.floor(r() * Math.max(1, to - from));
      if (!usedCols.has(c)) { usedCols.add(c); return c; }
    }
    return from;
  };
  for (let i = 0; i < chestN; i++) {
    const col = pickCol(8, W - 8);
    const row = shoulderRow(col, r() < 0.5);    // 路肩
    const cdef = (spec.chests || [])[i] || {};
    const tier = Number(cdef.tier || 1);
    const ambush = !danger && ambushGroup ? 1 + Math.floor(r() * 2) : 0;
    // 箱子本体由宿主 state.chests 渲染（走近自动开），地图对象层不再放 CHEST 以免重复
    chestDefs.push({
      x: col - W / 2, y: row - H / 2, tier,
      loot: cdef.loot || { exp: 10 * tier, money: 8 * tier, item: "干粮" },
      ambush,
    });
  }

  // 路边 NPC：安全段 1~2 位，危险段 0~1 位
  // ★ 2026-12-10 用户定调「额外再加」：基础 NPC 恒用内置 NPC_POOL（旧口径「故事图鉴
  //   100% 顶替内置」被否决——「非扩充的就不出？？？？」）；故事图鉴 NPC 改为宿主
  //   50% 掷骰命中后的 spec.exNpcPool **追加**摆放（desc 进 description；图鉴补
  //   sprite 字段后自动走 npc_ex png 通路）。
  const npcPoolSrc: Array<Record<string, any>> = NPC_POOL;
  const npcN = danger ? (r() < 0.4 ? 1 : 0) : 1 + Math.floor(r() * 2);
  for (let i = 0; i < npcN; i++) {
    const p = npcPoolSrc[Math.floor(r() * npcPoolSrc.length)];
    const col = pickCol(6, W - 6);
    obj(col, shoulderRow(col, r() < 0.5), {
      name: p.name, ...(p.gid ? { gid: p.gid } : {}),
      properties: {
        entity_type: "NPC", name: p.name, full_name: p.name, description: p.desc, wanders: false,
        ...(p.sprite ? { sprite_img: String(p.sprite), arch_id: String(p.id || "") } : {}),
      },
    });
  }
  // ★ 扩充 NPC 追加（50% 掷骰由宿主 makeSeg 决定，命中才有值）
  const exNpcs: any[] = Array.isArray((spec as any).exNpcPool) ? (spec as any).exNpcPool : [];
  for (const p of exNpcs) {
    const col = pickCol(6, W - 6);
    const name = String(p.name || p.id || "路人");
    obj(col, shoulderRow(col, r() < 0.5), {
      name,
      properties: {
        entity_type: "NPC", name, full_name: name,
        description: String(p.desc || p.description || "路段上遇到的故事人物。"), wanders: false,
        // ★ 扩充标记（设计原文「浮标：扩充」）→ 实体 ex_pack → drawEntity「扩充」浮标
        ex_pack: true,
        ...(p.sprite ? { sprite_img: String(p.sprite), arch_id: String(p.id || ""), arch_name: name } : {}),
      },
    });
  }

  // 散落物资（可拾取）
  const lootN = 1 + Math.floor(r() * 3);
  for (let i = 0; i < lootN; i++) {
    const col = pickCol(5, W - 5);
    const item = LOOT_POOL[Math.floor(r() * LOOT_POOL.length)];
    obj(col, roadRow(col), { name: item, gid: G.chest, properties: { entity_type: "PICKUP", pickup_item: item, full_name: item } });
  }

  // ★ 地形复杂化（2026-12-10 地形复杂化.md）：程序二次加工——样例/agent 拼的路段太规则。
  //   ★ 2026-12-10 用户口径补正：「不要挡住前进的路」= **不要把路全拦了过不去**，
  //   而不是「路面完全不放障碍 / 障碍可以直接穿过去」。因此：
  //     · 路面行 9~12 允许散落**真阻挡**的树（BLOCKING_GIDS），撒完 BFS 验证左右 portal
  //       连通，不通整批回滚——有障碍感但永远有路可走；
  //     · 路肩散障碍只用 G.tree（G.wall 是石地板贴图，不在 BLOCKING_GIDS，穿得过去的假障碍）；
  //     · 路口感应圈（portal ±3 / 出生 ±2）依旧不放任何东西。
  {
    // ★ 副本感应圈同样要净空（否则树把门堵住 → 玩家走不到 → 「副本进不去」）
    const portalCols = new Set<number>([BACK_PORTAL_COL, W - 3, ...dungeonPortalCols]);
    const nearProtected = (col: number): boolean => {
      for (const pc of portalCols) if (Math.abs(col - pc) <= 3) return true;
      if (Math.abs(col - SPAWN_COL) <= 2) return true;
      return false;
    };
    // ① 破坏原图障碍：树墙带（可走带之外的地面带 + 底边）与全可走带随机挖出豁口（~12%）
    //    ——树墙全封闭太假；挖掉的格子 props 置 0。（行带全部随本段 layout 走）
    for (let col = 0; col < W; col++) {
      for (let row = skyTop; row < H; row++) {
        if (props[row * W + col] === G.tree && r() < 0.12) put(props, col, row, 0);
      }
    }
    // ①b 清空路口感应圈：portal ±3 / 出生 ±2 列 × 可走带内的**原有**树一律清除——
    //    基础拼装的伏击树会落进保护窗（实测 ~1.3 棵/段），直接违背设计原文「不能挡住
    //    路口感应圈」；感应圈必须保持完全通畅。
    {
      const protCols = new Set<number>();
      for (const pc of portalCols) {
        for (let c = Math.max(0, pc - 3); c <= Math.min(W - 1, pc + 3); c++) protCols.add(c);
      }
      for (let c = Math.max(0, SPAWN_COL - 2); c <= Math.min(W - 1, SPAWN_COL + 2); c++) protCols.add(c);
      const walkBotP = Math.min(walkBot, H - 1);
      for (const c of protCols) {
        for (let row = walkTop; row <= walkBotP; row++) {
          if (props[row * W + c] === G.tree) put(props, c, row, 0);
        }
      }
    }
    // ② 路肩散落障碍（路面两侧路肩行，随每列曲线中心浮动）：少量**真阻挡**树（每段 2~4 个）
    //    ——直线冲刺被打破。避开门点/出生/已占用列。
    const jamN = 2 + Math.floor(r() * 3);
    for (let i = 0; i < jamN; i++) {
      const col = 8 + Math.floor(r() * Math.max(2, W - 14));
      if (nearProtected(col) || usedCols.has(col) || usedCols.has(col - 1) || usedCols.has(col + 1)) continue;
      const row = shoulderRow(col, r() < 0.5);
      if (props[row * W + col] !== 0) continue;
      put(props, col, row, G.tree);
    }
    // ③ 路面散落障碍（路面行随每列曲线中心，**真阻挡树**——能挡不能穿）：每段 3~6 棵。
    //    撒完 BFS 连通性兜底：入口=左 portal 列可走格，出口=右 portal 列可走格，
    //    只走非 BLOCKING_GIDS 格。不连通 → 整批回滚（不封路是硬约束）。
    const roadPlaced: Array<[number, number]> = [];
    const roadN = 3 + Math.floor(r() * 4);
    for (let i = 0; i < roadN; i++) {
      const col = 8 + Math.floor(r() * Math.max(2, W - 14));
      if (nearProtected(col) || usedCols.has(col) || usedCols.has(col - 1) || usedCols.has(col + 1)) continue;
      const row = roadRow(col);
      if (props[row * W + col] !== 0) continue;
      put(props, col, row, G.tree);
      roadPlaced.push([col, row]);
    }
    {
      const walkBotC = Math.min(walkBot, H - 1);
      const passable = (col: number, row: number): boolean => !BLOCKING_GIDS.has(props[row * W + col]);
      const srcRows: number[] = [];
      const dstRows: number[] = [];
      for (let row = walkTop; row <= walkBotC; row++) {
        if (passable(BACK_PORTAL_COL, row)) srcRows.push(row);
        if (passable(W - 3, row)) dstRows.push(row);
      }
      // BFS：从左 portal 列所有可走格出发，四向扩散（只走可走带内非阻挡格），
      // 命中右 portal 列任一格 = 连通。不连通 → 整批回滚路面树。
      let connected = false;
      if (srcRows.length && dstRows.length) {
        const dstSet = new Set(dstRows.map((row) => (W - 3) * H + row));
        const seen = new Set<number>();
        const q: number[] = srcRows.map((row) => BACK_PORTAL_COL * H + row);
        for (const s of q) seen.add(s);
        for (let qi = 0; qi < q.length && !connected; qi++) {
          const cur = q[qi];
          if (dstSet.has(cur)) { connected = true; break; }
          const c = Math.floor(cur / H);
          const rw = cur % H;
          for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Array<[number, number]>) {
            const nc = c + dc, nr = rw + dr;
            if (nc < 0 || nc >= W || nr < walkTop || nr > walkBotC) continue;
            if (!passable(nc, nr)) continue;
            const key = nc * H + nr;
            if (seen.has(key)) continue;
            seen.add(key);
            if (dstSet.has(key)) { connected = true; break; }
            q.push(key);
          }
        }
      }
      if (!connected) {
        for (const [c, rw] of roadPlaced) put(props, c, rw, 0);
      }
    }
    // ④ 路面装饰点缀（路面行随曲线，非阻挡草/碎石——与③互补：草石是视觉点缀，树是阻挡）：破规则感。
    for (let col = 4; col < W - 2; col++) {
      for (let row = center[col] - roadHalf; row <= center[col] + roadHalf; row++) {
        if (props[row * W + col] !== 0) continue;
        const roll = r();
        if (roll < 0.045) put(props, col, row, G.grassAlt);
        else if (roll < 0.075) put(props, col, row, G.grassEdge);
      }
    }
    // ⑤ 外围密带零散树（可走带之外的墙带行）：稀疏化外围，不再一整排墙。
    for (let i = 0; i < 6; i++) {
      const col = 2 + Math.floor(r() * Math.max(2, W - 4));
      const row = r() < 0.5
        ? skyTop + Math.floor(r() * Math.max(1, walkTop - skyTop))
        : walkBot + 1 + Math.floor(r() * Math.max(1, wallRow - walkBot - 1));
      if (props[row * W + col] !== 0) continue;
      if (r() < 0.5) put(props, col, row, G.tree);
    }
    // ⑥ 小动物（设计原文「散落…小动物」，2026-12-10 补做）：**纯装饰层 NPC**——
    //    无 name/dialog（mapConfig: interactable=false → 只进 decorations 装饰层，
    //    gid 贴图 + wanders 游走，不生成实体、无头顶名、不进碰撞）。贴图用末世血鼠
    //    （gid 2366，两帧 walk，末世主题贴合）。每段 1~2 只，散在草地纵深/路肩。
    const critterN = 1 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < critterN; i++) {
      const col = 6 + Math.floor(r() * Math.max(2, W - 12));
      const row = r() < 0.5
        ? walkTop + Math.floor(r() * Math.max(1, Math.round((center[Math.min(W - 1, col)] || center[col]) - walkTop)))
        : Math.round(center[Math.min(W - 1, col)] || center[col]);
      obj(col, Math.min(walkBot, Math.max(walkTop, row)), { gid: 2366, properties: { entity_type: "NPC", wanders: true } });
    }
  }

  const tiled: any = {
    type: "map", version: 1, tiledversion: "1.10.2", orientation: "orthogonal", renderorder: "right-down",
    width: W, height: H, tilewidth: 32, tileheight: 32, infinite: false, compressionlevel: -1, nextobjectid: oid,
    name: `${spec.type || "路段"}·${spec.time || ""}`,
    theme: spec.type, narration: spec.narration,
    tilesets: [{ firstgid: 1, source: "../compiled_dawnlike.json" }],
    // ★ 碰撞以地图级掩码为准，图集自带的 blocked 标志作废（见 segmentBlockedCells）
    ignoreTileFlags: true,
    // ★ 2026-12-09 布局配置化：本段采样出的行带随图携带 —— 掩码/编辑器后端/测试
    //   全部读 tiled.layout，不再依赖全局常量；缺块的旧图回退 legacy 7~14。
    layout: {
      walkTop, walkBot, roadHalf,
      curved: layout.curved, curveAmp: layout.curveAmp,
      skyRows: skyTop, height: H,
    },
    layers: [
      { id: 1, name: "Ground", type: "tilelayer", x: 0, y: 0, width: W, height: H, opacity: 1, visible: true, data: ground },
      { id: 2, name: "Props", type: "tilelayer", x: 0, y: 0, width: W, height: H, opacity: 1, visible: true, data: props },
      { id: 3, name: "Actors", type: "objectgroup", x: 0, y: 0, width: W, height: H, opacity: 1, visible: true, draworder: "topdown", objects },
    ],
  };
  tiled.blockedCells = segmentBlockedCells(tiled);
  // ★ 2026-12-08 记下基础撒的阻挡树格位（供 agent/样例合并时保留「树 + 阻挡」）
  const baseTreeCells = baseBlockingTreeCells(tiled);
  return { levelName: segmentLevelName(seg, variant), tiled, width: W, height: H, chests: chestDefs, baseTreeCells, spec };
}

/** 本段出口指向的关卡名 */
export function nextSegmentLevel(levelName: string): string {
  const n = segmentIndexOf(levelName);
  return n == null ? levelName : segmentLevelName(n + 1);
}
