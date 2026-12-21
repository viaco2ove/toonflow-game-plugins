/**
 * dungeonCompose.ts —— 副本房间编译器（设计单 → Tiled 地图，M2）
 * ============================================================
 * 设计文档：md/curr_design/convoy-doomsday/副本/副本设计.详细.md §2.2
 *
 * 分工（与路段地形同款铁律：**单 agent、两步走**）：
 *   agent 只出「设计单」（房间规格 / 敌人 / 宝箱 / 目标 / 奖励），**不碰 gid、像素、坐标**；
 *   本模块（纯程序、确定性、零 LLM）把设计单编译成：
 *     ① Tiled 图块层（Ground / Props）
 *     ② 碰撞（blockedCells）
 *     ③ 对象层（入口 SPAWN_POINT / 出口门 exit:dungeon / 宝箱 / 交互点）
 *     ④ 内容清单 spawns（敌人 / NPC）—— 交给宿主落成实体
 *
 * 材质：复用地形参考 terrain.<id>.json 的 palette（gid 单源），图集用公共
 * compiled_dawnlike.json（与路段 L0 兜底拼装同一套）。
 */
import { ARCH_NAME, ARCH_TYPE } from "./segmentMap";
import { normalizeInteract } from "./dungeonInteract";

/** 副本设计单（agent 输出，已被宿主校验过） */
export interface DungeonDesign {
  version?: number;
  room: { size: "small" | "medium" | "large"; layout: "chambers" | "open" | "corridor"; theme?: string };
  features?: Array<{ kind: string; at?: string; size?: string }>;
  enemies?: Array<{ arch: string; count: number }>;
  chests?: Array<{ tier: number }>;
  /** 目标；explore 可带 at 一点 / zone 一片（待补②） */
  objectives?: Array<{ type: string; count: number; desc?: string; at?: any; zone?: any }>;
  rewards?: Array<{ name: string; count: number }>;
  /** 交互点；action ∈ explore|talk|rest|shop|eat|drink|toggle|loot|truth|choice */
  interact?: Array<{ kind: string; desc?: string; action?: string; seq?: number; script?: string; init_state?: string; at?: any }>;
  /** ★ 诡异副本的规则（缺口①）：forbid ∈ noise/loot/touch/back/timer/area/count/state */
  rules?: Array<{ id?: string; text?: string; forbid: string; limit?: number; area?: any; point?: string; value?: string; carrier?: string; tell?: string; punish?: string; activeFrom?: number; activeUntil?: number }>;
  /** ★ 诡异副本的内容块（2026-12-15）：有它 → 房间固定 32×20 + 交互点可带落点 */
  weird?: any;
  title?: string;
  desc?: string;
  note?: string;
}

/** 材质 palette（terrain.<id>.json 的 palette 字段） */
export interface DungeonPalette {
  grass?: number; grassAlt?: number; grassEdge?: number;
  dirt?: number; dirtAlt?: number; wall?: number; tree?: number; water?: number;
  chest?: number; portal?: number;
  [k: string]: any;
}

/** 房间尺寸（格） */
const SIZE_DIMS: Record<string, { w: number; h: number }> = {
  small: { w: 24, h: 16 },
  medium: { w: 32, h: 20 },
  large: { w: 44, h: 26 },
};

/**
 * 房间尺寸（格）——**唯一真相**（2026-12-17）：切片网格必须与它完全一致，
 *   否则 composeDungeonRoom 会因为「图集比房间小」而丢弃原型图（用户实测：原型图生成了
 *   但进副本没用上，满屏公共图集图标）。
 */
export function roomDimsOfSize(size: string | undefined): { w: number; h: number } {
  return SIZE_DIMS[String(size || "small")] || SIZE_DIMS.small;
}

/**
 * ★ **最终房间尺寸**（唯一真相，2026-12-17）：切片网格必须与它完全一致，
 *   否则 composeDungeonRoom 的 `atlas.cols === W` 不成立 → **原型图被直接丢弃**
 *   （用户实测：原型图生成了、进副本却是满屏公共图集图标）。
 *   注意：诡异副本**固定 medium（32×20）**，与设计单里的 size 无关 ——
 *   之前切片按设计单 size、房间按固定 medium，两边对不上。
 */
export function finalRoomDims(design: any): { w: number; h: number } {
  const isWeird = !!(design as any)?.weird;
  const sizeKey = isWeird ? "medium" : String(design?.room?.size || "small");
  return SIZE_DIMS[sizeKey] || SIZE_DIMS.small;
}

/** 主题 → 地形参考 id（决定材质；找不到就用 grassland） */
const THEME_TERRAIN: Record<string, string> = {
  cellar: "basement", cave: "basement", crypt: "basement", basement: "basement",
  ruins: "ruins", ruin: "ruins", factory: "town", warehouse: "town", town: "town",
  camp: "camp", forest: "forest", woods: "forest", snow: "snowfield",
  void: "void", desert: "wasteland", wasteland: "wasteland", village: "village",
  field: "farmland", farmland: "farmland", grassland: "grassland", haunt: "haunt",
};

export function themeToTerrainId(theme: string): string {
  const t = String(theme || "").trim().toLowerCase();
  return THEME_TERRAIN[t] || "basement";
}

/** 确定性哈希（同 seed 同结果）
 *  ★ 取高位必须用**无符号**右移 `h >>> n`：本函数返回无符号 32 位数（约一半 ≥ 2³¹），
 *    用有符号 `h >> n` 会得到负数 → 行号为负 → 被当成墙 → 物件 / 宝箱 / 特征**静默丢失**
 *    （2026-12-19 实测：没拖过的交互点约一半不出现在副本里）。 */
function hash(c: number, r: number, seed: number, salt: number): number {
  return (Math.imul(c + 1, 2654435761) ^ Math.imul(r + 1, 40503) ^ Math.imul(seed | 0, 971) ^ Math.imul(salt, 6151)) >>> 0;
}

/** 特征 → 是否阻挡 + 画在哪层 */
const FEATURE_SPEC: Record<string, { layer: "ground" | "props"; solid: boolean }> = {
  rubble: { layer: "props", solid: false },
  debris: { layer: "props", solid: false },
  bones: { layer: "props", solid: false },
  crates: { layer: "props", solid: true },
  pillars: { layer: "props", solid: true },
  water: { layer: "ground", solid: false },
};

export interface ComposedDungeon {
  width: number;
  height: number;
  tiled: any;
  blockedCells: number[];
  /** 内容清单（交给宿主落成实体） */
  spawns: any[];
  /** 入口世界坐标（米） */
  entrance: { x: number; y: number };
  /** 出口世界坐标（米） */
  exit: { x: number; y: number };
}

/** ★ 可选的「原型切图图集」：agent_img 模式下用它当地面（插画即图集，每格 = 插画对应位置） */
export interface DungeonAtlas {
  /** 图集 dataUrl（浏览器可直接当 tileset.image 用） */
  dataUrl: string;
  /** 图集网格列数（= 房间宽） */
  cols: number;
  /** 图集网格行数（= 房间高） */
  rows: number;
}

/**
 * 把设计单编译成一张封闭房间地图。
 * @param design 设计单（agent 出）
 * @param pal    材质 palette（terrain.<id>.json）
 * @param seed   随机种子（同 seed 出同图）
 * @param opts.atlas 可选：原型切图图集（agent_img 模式）→ 地面直接用插画格
 */
export function composeDungeonRoom(
  design: DungeonDesign,
  pal: DungeonPalette,
  seed: number,
  opts?: {
    atlas?: DungeonAtlas | null;
    /** ★ 自定义障碍（副本编辑器画的）：图块坐标 [c,r][] */
    customWalls?: number[][];
    /** ★ 2026-12-20：**玩家消除掉的程序墙**（图块坐标 [c,r][]）。
     *   原型切图副本的程序墙（外墙 / 分隔墙）会把房间切成碎块 → 玩家需要在编辑器里
     *   「消除障碍」把红墙挖开打通动线。这批格在墙写完后统一挖掉：
     *   props 清 0（不画墙） + blocked 清 0（不阻挡）+ ground 补地面（不是空洞）。 */
    removedWalls?: number[][];
  },
): ComposedDungeon {
  const room = design?.room || { size: "small", layout: "open", theme: "cellar" };
  // ★ 诡异副本固定 32×20（诡异副本.增强.v2.详细.md §3.2：房间 32×20，模板落点按此设计）
  const isWeird = !!(design as any)?.weird;
  const sizeKey = isWeird ? "medium" : String(room.size);
  // ★ 尺寸唯一真相（finalRoomDims）——切片方（dungeonFlow）与这里必须同源
  const dim = finalRoomDims(design);
  const W = dim.w;
  const H = dim.h;
  const layout = String(room.layout || "open");

  const gidFloor = num(pal.dirt, 7737);
  const gidFloorAlt = num(pal.dirtAlt, 7741);
  const gidWall = num(pal.wall, 7406);
  const gidTree = num(pal.tree, 7406);
  const gidWater = num(pal.water, 7940);
  const gidChest = num(pal.chest, 58);
  const gidPortal = num(pal.portal, 7905);

  const ground = new Array(W * H).fill(0);
  const props = new Array(W * H).fill(0);
  const blocked = new Array(W * H).fill(0);

  const put = (arr: number[], c: number, r: number, v: number) => {
    if (c < 0 || r < 0 || c >= W || r >= H) return;
    arr[r * W + c] = v;
  };
  const at = (c: number, r: number) => (c < 0 || r < 0 || c >= W || r >= H) ? 0 : ground[r * W + c];
  const isWall = (c: number, r: number) => c < 0 || r < 0 || c >= W || r >= H || blocked[r * W + c] === 1;

  /**
   * ★ 副本编辑器拖动后的落点解析（2026-12-19）：世界坐标 → 图块坐标。
   *   落点压在墙上 → **就近找空地**（保持"大致在拖的位置"），
   *   而不是直接回退到随机位置（那会让玩家觉得"拖了没反应"）。
   *   实体（spawns）与对象层热点（dungeon_interact）都用它 → 两者位置一致。
   */
  const resolveAtSpot = (at: any): { c: number; r: number } | null => {
    if (!at || typeof at !== "object") return null;
    const cc = Math.round(num(at.x, 0) + W / 2);
    const rr = Math.round(num(at.y, 0) + H / 2);
    if (cc < 0 || rr < 0 || cc >= W || rr >= H) return null;
    if (!isWall(cc, rr)) return { c: cc, r: rr };
    for (let rad = 1; rad <= 6; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
          const c2 = cc + dc;
          const r2 = rr + dr;
          if (c2 < 0 || r2 < 0 || c2 >= W || r2 >= H) continue;
          if (!isWall(c2, r2)) return { c: c2, r: r2 };
        }
      }
    }
    return null;
  };

  /**
   * ★ 某格**旁边的空地**（2026-12-19）：给「NPC 改了交互类型后补的类型化热点」与
   *   「算到同一格的物件」用 —— 要紧挨原格，又不能和别的热点叠在一起
   *   （两个热点重叠 → 永远只摸得到第一个）。
   *   右 / 左 / 下 / 上四个方向各试 1~4 格（从 salt 推出起始方向与起始距离）；
   *   是墙或在 avoid 集合里（已被占）就换下一个；都不行才原格返回。
   */
  const nearFreeCell = (c0: number, r0: number, salt = 0, avoid?: Set<string>): { c: number; r: number } => {
    const rot = ((salt % 4) + 4) % 4;            // 起始方向：同一格上要放好几个时各走各的方向
    const start = Math.floor(salt / 4) + 1;       // 起始距离：四个方向都占满了再往外一圈
    for (let d = start; d <= start + 3; d++) {
      const cands = [[d, 0], [-d, 0], [0, d], [0, -d]];
      for (let k = 0; k < 4; k++) {
        const [dc, dr] = cands[(k + rot) % 4];
        const c = c0 + dc;
        const r = r0 + dr;
        if (isWall(c, r)) continue;
        if (avoid && avoid.has(`${c},${r}`)) continue;
        return { c, r };
      }
    }
    return { c: c0, r: r0 };
  };

  // ① 地板
  //   ★ agent_img 模式：地面直接用「原型插画切出来的图集」格（gid = 1 + row*cols + col，
  //     与 protoSlice.ts 的口径一致）→ 房间长什么样就是原型图长什么样。
  const atlas = opts?.atlas || null;
  // ★ 图集尺寸必须与房间**完全一致**才用（2026-12-17）：cols/rows 是切片网格，
  //   与房间不一致时 gid 映射会错位；小于房间时更会直接丢图（走公共图集）。
  if (atlas && atlas.cols === W && atlas.rows === H) {
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) put(ground, c, r, 1 + r * atlas.cols + c);
    }
  } else {
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const h = hash(c, r, seed, 11);
        put(ground, c, r, h % 7 === 0 ? gidFloorAlt : gidFloor);
      }
    }
  }

  // ② 外墙（两圈：大房间墙厚一点）
  const wallThick = sizeKey === "large" ? 2 : 1;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (c < wallThick || r < wallThick || c >= W - wallThick || r >= H - wallThick) {
        put(props, c, r, gidWall);
        put(blocked, c, r, 1);
      }
    }
  }
  // ★ ②b 自定义障碍（副本编辑器「增加/消除障碍」画的）—— 叠加在程序墙之上
  for (const cell of (opts?.customWalls || [])) {
    const c = Math.round(num((cell as any)?.[0], -1));
    const r = Math.round(num((cell as any)?.[1], -1));
    if (c < 0 || r < 0 || c >= W || r >= H) continue;
    put(props, c, r, gidWall);
    put(blocked, c, r, 1);
  }

  // ③ 内部分隔（按 layout）
  const doorGap = (wallCol: number, doorRow: number) => {
    // 门洞：把墙挖开一格，并清掉门洞两侧的阻挡
    put(props, wallCol, doorRow, 0);
    put(blocked, wallCol, doorRow, 0);
    put(ground, wallCol, doorRow, gidFloor);
  };
  if (layout === "chambers") {
    // 2~3 个房间：竖墙 + 门洞
    const splits = W >= 40 ? [Math.round(W / 3), Math.round((W * 2) / 3)] : [Math.round(W / 2)];
    for (const col of splits) {
      for (let r = wallThick; r < H - wallThick; r++) {
        put(props, col, r, gidWall);
        put(blocked, col, r, 1);
      }
      doorGap(col, Math.max(wallThick + 1, Math.round(H / 2) + ((hash(col, 0, seed, 23) % 3) - 1)));
    }
  } else if (layout === "corridor") {
    // 上下两条横墙，中间留走廊 + 壁龛
    const midTop = Math.round(H / 2) - 3;
    const midBot = Math.round(H / 2) + 3;
    for (const row of [midTop, midBot]) {
      for (let c = wallThick; c < W - wallThick; c++) {
        put(props, c, row, gidWall);
        put(blocked, c, row, 1);
      }
    }
    for (const col of [Math.round(W / 4), Math.round((W * 3) / 4)]) {
      doorGap(col, midTop);
      doorGap(col, midBot);
    }
  }

  // ④ 场景特征
  //   ★ 原型图模式（atlas 有图）不画 features 装饰（2026-12-17）：原型插画本身就画好了
  //     场景内容，再叠一层公共图集的物件图标只会更乱（用户实测「满屏乱七八糟的图标」）。
  const features = atlas
    ? []
    : (Array.isArray(design?.features) ? design.features : []).slice(0, 4);
  const featureAt = (f: any): { c: number; r: number } => {
    const where = String(f?.at || "random");
    if (where === "center") return { c: Math.round(W / 2), r: Math.round(H / 2) };
    if (where === "north") return { c: Math.round(W / 2), r: wallThick + 2 };
    if (where === "south") return { c: Math.round(W / 2), r: H - wallThick - 3 };
    if (where === "east") return { c: W - wallThick - 3, r: Math.round(H / 2) };
    if (where === "west") return { c: wallThick + 2, r: Math.round(H / 2) };
    const h = hash(features.indexOf(f), 0, seed, 37);
    return { c: wallThick + 2 + (h % Math.max(1, W - wallThick * 2 - 4)), r: wallThick + 2 + ((h >>> 8) % Math.max(1, H - wallThick * 2 - 4)) };
  };
  const featureR = (size: string): number => (size === "small" ? 1 : size === "large" ? 3 : 2);
  for (const f of features) {
    const spec = FEATURE_SPEC[String(f?.kind || "rubble")] || FEATURE_SPEC.rubble;
    const { c, r } = featureAt(f);
    const rad = featureR(String(f?.size || "medium"));
    const gid = spec.layer === "ground" ? gidWater : (String(f?.kind) === "crates" || String(f?.kind) === "pillars" ? gidWall : gidTree);
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.abs(dc) + Math.abs(dr) > rad + 1) continue;    // 菱形
        const cc = c + dc;
        const rr = r + dr;
        if (isWall(cc, rr)) continue;
        put(spec.layer === "ground" ? ground : props, cc, rr, gid);
        if (spec.solid) put(blocked, cc, rr, 1);
      }
    }
  }

  // ③b ★ 2026-12-20：**挖掉玩家消除的程序墙**（在所有墙写完之后统一处理）
  //   位置：外墙（②）、自定义障碍（②b）、内部分隔（③）、场景特征（④）之后 —— 玩家消除的
  //   意图必须**优先于所有程序墙**，所以放到最后统一挖。
  //   挖掉 = props 清 0（不画墙）+ blocked 清 0（不阻挡）+ ground 补地面（不留空洞）。
  //   ★ 用户报障「无法消除障碍物」：原型切图副本的程序墙（外墙/分隔墙）把房间切成碎块，
  //     而编辑器的「消除障碍」原本只能删**玩家自己加的橙墙** → 红墙怎么抹都抹不掉。
  for (const cell of (opts?.removedWalls || [])) {
    const c = Math.round(num((cell as any)?.[0], -1));
    const r = Math.round(num((cell as any)?.[1], -1));
    if (c < 0 || r < 0 || c >= W || r >= H) continue;
    put(props, c, r, 0);
    put(blocked, c, r, 0);
    // 地面补上（原型图模式下 ground 是插画格；公共图集下是 dirt）
    if (!ground[c * W + r]) put(ground, c, r, gidFloor);
  }

  // ⑤ 入口 / 出口（对象层）
  const objects: any[] = [];
  let oid = 1;
  const obj = (c: number, r: number, extra: Record<string, any>) => {
    const o: any = { id: oid++, x: c * 32, y: (r + 1) * 32, width: 32, height: 32, rotation: 0, visible: true, ...extra };
    objects.push(o);
    return o;
  };
  const entryCol = wallThick + 1;
  const entryRow = H - wallThick - 2;
  obj(entryCol, entryRow, { name: "出生点", point: true, properties: [{ name: "entity_type", type: "string", value: "SPAWN_POINT" }] });
  const exitCol = W - wallThick - 2;
  const exitRow = wallThick + 1;
  obj(exitCol, exitRow, {
    name: "离开副本", gid: gidPortal,
    properties: [
      { name: "entity_type", type: "string", value: "LEVEL_TRANSITION" },
      { name: "portalID", type: "string", value: "exit:dungeon" },
      { name: "full_name", type: "string", value: "离开副本" },
    ],
  });

  // ⑥ 宝箱（对象层 → 前端能画；奖励结算走 objectives）
  //   ★ 2026-12-19：哈希位压在墙上（内墙 / 玩家后涂的障碍）或与别的宝箱同格 → 就近挪，不再整只丢掉
  //     （实测：玩家在副本里涂了两格障碍后重编译，「宝箱1」正好算到障碍格上 → 副本里凭空少一个箱子）。
  const chests = (Array.isArray(design?.chests) ? design.chests : []).slice(0, 3);
  const _chestTaken = new Set<string>();
  chests.forEach((c: any, i: number) => {
    const h = hash(i, 3, seed, 53);
    let cc = wallThick + 3 + (h % Math.max(1, W - wallThick * 2 - 6));
    let rr = wallThick + 2 + ((h >>> 9) % Math.max(1, H - wallThick * 2 - 4));
    if (isWall(cc, rr) || _chestTaken.has(`${cc},${rr}`)) {
      const alt = nearFreeCell(cc, rr, i, _chestTaken);
      if (isWall(alt.c, alt.r)) return;
      cc = alt.c;
      rr = alt.r;
    }
    _chestTaken.add(`${cc},${rr}`);
    // ★ 2026-12-20：宝箱的**自定义形象**（design.chests[i].sprite）→ 写进对象属性 sprite_img
    //   → mapConfig 透传给 npcs[] → 前端注入实体时用 customSprite 画（默认 CHEST 图块不画，避免重影）
    const _chestSprite = String((c as any)?.sprite || "");
    obj(cc, rr, {
      name: `宝箱${i + 1}`, gid: gidChest,
      properties: [
        { name: "entity_type", type: "string", value: "CHEST" },
        { name: "tier", type: "int", value: Math.max(1, Math.min(3, Math.round(Number(c?.tier) || 1))) },
        ...(_chestSprite ? [{ name: "sprite_img", type: "string", value: _chestSprite }] : []),
      ],
    });
  });

  // ⑥a explore 检查点（待补②）→ 目标带 at/zone 时在地图上落一个标记
  //   （玩家得看得见目标在哪；走近才算「摸清」）
  const exploreObjs = (Array.isArray(design?.objectives) ? design.objectives : [])
    .filter((o: any) => String(o?.type) === "explore")
    .slice(0, 3);
  // 已占格：几个目标都没给 at 时会全部算到房间中心（标记叠成一堆、热点也叠在一起）
  const _markTaken = new Set<string>();
  const _hotTaken = new Set<string>();
  const markerSpots: Array<{ o: any; oi: number; c: number; r: number }> = [];
  exploreObjs.forEach((o: any, oi: number) => {
    const at0 = (o as any)?.at && typeof (o as any).at === "object" ? (o as any).at : null;
    const zn = (o as any)?.zone && typeof (o as any).zone === "object" ? (o as any).zone : null;
    const tx = at0 ? num(at0.x, W / 2) : (zn ? num(zn.x, W / 2) : Math.round(W / 2));
    const ty = at0 ? num(at0.y, H / 2) : (zn ? num(zn.y, H / 2) : Math.round(H / 2));
    let tc = Math.max(1, Math.min(W - 2, Math.round(tx)));
    let tr = Math.max(1, Math.min(H - 2, Math.round(ty)));
    if (isWall(tc, tr)) {
      // ★ 带落点却压在墙上（编辑器把 NPC 拖到了墙上 / 后来涂了障碍）→ 就近找空地，不把标记整个丢掉
      const alt = at0 ? resolveAtSpot({ x: tc - W / 2, y: tr - H / 2 }) : null;
      if (!alt) return;
      tc = alt.c;
      tr = alt.r;
    }
    // ★ 没给落点的第 2 个目标起挪到旁边空地（否则「乘客区」「报纸架」全叠在房间正中）
    if (oi > 0 && !at0 && !zn) {
      const mk = nearFreeCell(tc, tr, oi - 1, _markTaken);
      tc = mk.c;
      tr = mk.r;
    }
    _markTaken.add(`${tc},${tr}`);
    markerSpots.push({ o, oi, c: tc, r: tr });
    // ★ 2026-12-20：探查目标的自定义形象（design.objectives[].sprite）→ 对象属性 sprite_img
    //   → mapConfig 透传 npcs[] → 前端注入 mapnpc_* 时用 customSprite 画
    const _markSprite = String((o as any)?.sprite || "");
    obj(tc, tr, {
      name: String(o?.desc || "要去的地方"),
      properties: [
        { name: "entity_type", type: "string", value: "NPC" },
        { name: "dungeon_explore", type: "bool", value: true },
        { name: "dungeon_explore_desc", type: "string", value: String(o?.desc || "要去的地方") },
        { name: "full_name", type: "string", value: String(o?.desc || "要去的地方") },
        ...(_markSprite ? [{ name: "sprite_img", type: "string", value: _markSprite }] : []),
      ],
    });
  });
  // ★ 2026-12-19：NPC 的交互类型被玩家改过（副本内容面板 NPC 行的下拉 → design.objectives[].interactType）
  //   → 在它的探查标记旁边再落一个**类型化交互热点**（💬 交谈 / 🍎 拾取）；标记与它的 NPC 实体原样保留。
  //   不落这个热点 = 面板里改的类型只是存起来了，副本里没有任何变化（实测：改成拾取后走过去没按钮）。
  //   ★ 第二遍再放热点：此时**所有**标记都落定了 → 热点避让「全部标记格 + 已放热点」，
  //     不会压在别的 NPC 标记上（实测：乘客区的对话热点曾正好落在报纸架的标记格上）。
  markerSpots.forEach(({ o, oi, c, r }) => {
    const _npType = String((o as any)?.interactType || "");
    if (_npType !== "dialog" && _npType !== "loot") return;
    const avoid = new Set<string>([..._markTaken, ..._hotTaken]);
    const hs = nearFreeCell(c, r, oi, avoid);
    _hotTaken.add(`${hs.c},${hs.r}`);
    obj(hs.c, hs.r, {
      name: String(o?.desc || "要去的地方"),
      properties: [
        { name: "entity_type", type: "string", value: "NPC" },
        { name: "dungeon_interact", type: "bool", value: true },
        { name: "dungeon_interact_desc", type: "string", value: String(o?.desc || "") },
        { name: "dungeon_interact_action", type: "string", value: _npType === "loot" ? "loot" : "explore" },
        { name: "dungeon_interact_type", type: "string", value: _npType },
        { name: "dungeon_interact_say", type: "string", value: String((o as any)?.say || "") },
        { name: "dungeon_interact_items", type: "string", value: JSON.stringify(Array.isArray((o as any)?.items) ? (o as any).items : []) },
        { name: "full_name", type: "string", value: String(o?.desc || "要去的地方") },
      ],
    });
  });

  // ⑥b 交互点（物件 / 事件）→ 对象层的 NPC 标记
  //   ★ 不注入实体、不出现在画面上 —— 前端按「dungeon_interact」单独检测，
  //     靠近出「🔍 探查」按钮（画成 NPC 会很怪：插画图集里没有角色贴图）。
  //   ★ 2026-12-15：诡异副本的交互点更多（真相碎片 3~4 + 心结点 1 + 可开关物 1）→
  //     切片上限从 3 放宽到 8（否则 state 规则的载体被挤掉 → 规则永不触发）。
  //   ★ 2026-12-19 修三处截断/错位（实测「乘客/报纸/广告/食物/饮料」五类没法同时在场）：
  //     ① 热点上限：非诡异副本以前只取前 3 个 → 校验层放宽到 5 个物件后，第 4、5 个被静默吞掉
  //        （面板里列着、副本里没有）→ 统一 8 个。
  //     ② 没拖过的物件：热点按一套哈希、实体按另一套哈希各自找位置 → **看得见的实体**与
  //        **能交互的热点**不在同一格 → 改成两者共用同一份落点（interactSpots）。
  //     ③ 实体上限见 ⑦（以前只给前 2 个物件实体）。
  const interactAll: any[] = Array.isArray(design?.interact) ? design.interact : [];
  const interactSpots: Array<{ it: any; i: number; c: number; r: number }> = [];
  const _taken = new Set<string>();
  interactAll.slice(0, 8).forEach((it: any, i: number) => {
    // ★ 带落点的（编辑器拖过 / 诡异副本的真相碎片/心结点）→ 世界坐标换算成图块坐标，
    //   压墙时就近找空地（resolveAtSpot）。
    const at0 = (it as any)?.at;
    const _atSpot = resolveAtSpot(at0);
    let cc: number;
    let rr: number;
    if (_atSpot) {
      cc = _atSpot.c;
      rr = _atSpot.r;
    } else {
      const h = hash(i, 11, seed, 91);
      cc = wallThick + 2 + (h % Math.max(1, W - wallThick * 2 - 4));
      rr = wallThick + 2 + ((h >>> 13) % Math.max(1, H - wallThick * 2 - 4));
      // ★ 哈希位正好是墙（内墙 / 玩家后加的障碍）→ 就近找空地，而不是把这个物件整个丢掉
      const alt = isWall(cc, rr) ? resolveAtSpot({ x: cc - W / 2, y: rr - H / 2 }) : null;
      if (alt) { cc = alt.c; rr = alt.r; }
    }
    if (isWall(cc, rr)) return;
    // ★ 两个物件算到同一格 → 挪到旁边的空地（叠在一起的话永远只摸得到第一个）
    const _k = `${cc},${rr}`;
    if (_taken.has(_k)) {
      const alt = nearFreeCell(cc, rr, i, _taken);
      cc = alt.c;
      rr = alt.r;
    }
    _taken.add(`${cc},${rr}`);
    interactSpots.push({ it, i, c: cc, r: rr });
  });
  interactSpots.forEach(({ it, c, r }) => {
    // ★ 2026-12-18：交互点**类型化**（dialog 对话 / loot 拾取）+ 可读内容 + 掉落物
    const _it = normalizeInteract(it);
    obj(c, r, {
      name: String(it?.kind || "痕迹"),
      properties: [
        { name: "entity_type", type: "string", value: "NPC" },
        { name: "dungeon_interact", type: "bool", value: true },
        { name: "dungeon_interact_desc", type: "string", value: String(it?.desc || "") },
        { name: "dungeon_interact_action", type: "string", value: String(_it.action) },
        { name: "dungeon_interact_type", type: "string", value: String(_it.type) },
        { name: "dungeon_interact_say", type: "string", value: String(_it.say || "") },
        { name: "dungeon_interact_items", type: "string", value: JSON.stringify(_it.items || []) },
        // ★ 剧情触发器（待补④）：story 动作带序号，按顺序推进
        { name: "dungeon_story_seq", type: "int", value: Math.round(num((it as any)?.seq, 0)) },
        { name: "dungeon_story_script", type: "string", value: String((it as any)?.script || "") },
        { name: "full_name", type: "string", value: String(it?.kind || "痕迹") },
      ],
    });
  });

  // ⑦ 内容清单：敌人 / 交互 NPC（交给宿主落成实体）
  const spawns: any[] = [];
  /**
   * 找一个不在墙上的落点。
   * ★ 不能只试一次就放弃 —— 房间有内墙（chambers / corridor）与障碍物，
   *   一次命中墙就 `continue` 会**静默少刷怪**（实测 3 只只刷出 2 只）。
   *   这里按种子换 12 个候选位，全被占才放弃（确定性不变）。
   */
  const findFreeSpot = (salt: number, idx: number): { c: number; r: number } | null => {
    const spanC = Math.max(1, W - wallThick * 2 - 4);
    const spanR = Math.max(1, H - wallThick * 2 - 4);
    for (let k = 0; k < 12; k++) {
      const h = hash(salt, idx * 13 + k, seed, 71);
      const cc = wallThick + 2 + (h % spanC);
      const rr = wallThick + 2 + ((h >>> 11) % spanR);
      if (!isWall(cc, rr)) return { c: cc, r: rr };
    }
    // 兜底：线性扫一遍空地
    for (let rr = wallThick; rr < H - wallThick; rr++) {
      for (let cc = wallThick; cc < W - wallThick; cc++) {
        if (!isWall(cc, rr)) return { c: cc, r: rr };
      }
    }
    return null;
  };
  const enemyGroups = (Array.isArray(design?.enemies) ? design.enemies : []).slice(0, 3);
  enemyGroups.forEach((g: any, gi: number) => {
    const arch = String(g?.arch || "");
    const entityType = ARCH_TYPE[arch] || "GOBLIN";
    const name = ARCH_NAME[arch] || "副本怪";
    const count = Math.max(1, Math.min(4, Math.round(Number(g?.count) || 1)));
    for (let i = 0; i < count; i++) {
      const spot = findFreeSpot(gi, i);
      if (!spot) continue;
      spawns.push({
        kind: "enemy",
        id: `${arch || "mob"}_${gi}_${i}`,
        name,
        entityType,
        x: spot.c - W / 2,
        y: spot.r - H / 2,
        hp: 40 + gi * 12,
        atk: 6 + gi * 2,
        level: 2 + gi,
      });
    }
  });
  // ★ 实体上限 5 = 校验层 design.interact 的上限（乘客/报纸/广告/食物/饮料五类都要有身体）；
  //   诡异副本自动追加的真相碎片 / 心结点排在设计单物件之后，不占实体（它们本来就是纯热点）。
  //   以前只给前 2 个 → 第 3 个物件起「面板里有、地图上有热点、画面上却没有这个东西」。
  //   ★ 位置与热点**完全同格**（interactSpots）—— 以前实体另找位置，看得见的与摸得着的不是一个点。
  interactSpots.forEach(({ it, i, c, r }) => {
    if (i >= 5) return;
    spawns.push({
      kind: "npc",
      id: `it_${i}`,
      name: String(it?.kind || "痕迹"),
      side: "spectator",
      x: c - W / 2,
      y: r - H / 2,
      hp: 30,
      desc: String(it?.desc || ""),
      // ★ 2026-12-19：物件的**实体形象**（副本内容面板里改的）→ 渲染层用它画这个物件
      sprite: String(it?.sprite || ""),
    });
  });

  // ⑧ Tiled 组装
  const tiled = {
    type: "map",
    version: 1,
    tiledversion: "1.10.2",
    orientation: "orthogonal",
    renderorder: "right-down",
    infinite: false,
    width: W,
    height: H,
    tilewidth: 32,
    tileheight: 32,
    nextlayerid: 4,
    nextobjectid: oid + 1,
    name: String(design?.title || "副本"),
    tilesets: atlas
      ? [{ firstgid: 1, image: atlas.dataUrl, imagewidth: atlas.cols * 32, imageheight: atlas.rows * 32, columns: atlas.cols }]
      : [{ firstgid: 1, source: "../compiled_dawnlike.json" }],
    layers: [
      { type: "tilelayer", name: "Ground", width: W, height: H, data: ground },
      { type: "tilelayer", name: "Props", width: W, height: H, data: props },
      { type: "objectgroup", name: "Actors", objects },
    ],
    // ★ 2026-12-21：碰撞只信本图 compose 出来的 blocked 掩码。
    //   副本图集是切片/换皮图集（gid 1..N 与通用 compiled_dawnlike 编号体系不同）——
    //   不设 ignoreTileFlags 时 buildWalkGrid 拿通用图集的 blocked 标志套在副本 gid 上
    //   → 上半张图整片「空气墙」（实测 y<0.5 走不进去、托管客人也原地不动）。
    ignoreTileFlags: true,
    blockedCells: blocked,
  };

  return {
    width: W,
    height: H,
    tiled,
    blockedCells: blocked,
    spawns,
    entrance: { x: entryCol - W / 2, y: entryRow - H / 2 },
    exit: { x: exitCol - W / 2, y: exitRow - H / 2 },
  };
}

function num(v: any, def = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}
