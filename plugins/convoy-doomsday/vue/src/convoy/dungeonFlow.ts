/**
 * dungeonFlow.ts —— 副本的「解析 / 注册 / 进入 / 退出」流程（前端侧，M1a）
 * ============================================================
 * 设计文档：md/curr_design/convoy-doomsday/副本/副本设计.详细.md
 *
 * 分工（与路段同构）：
 *   · 副本的**地图与档案**由前端储存位持有（convoyDungeon.ts）
 *   · 副本的**世界状态**（回程锚点 / 实体 / 传送指令）由宿主持有（entry.ts 的
 *     sys_dungeon_enter / sys_dungeon_exit）
 *   · 本模块负责把两边接起来：读预制副本 → 注册进地图包 → 发 action → 等宿主切图
 *
 * 预制副本（"预制菜"）的来源：
 *   地图集 maps/dungeon/index.json（清单）+ maps/dungeon/<file>.json（Tiled JSON）
 *   读取顺序与路段地形一致：故事地图包 → /story-data 直读 → 插件包内 getAsset
 */
import { sendTick, getHostResponseSeq, getLastHostResponse } from "../bridge";
import { getStoryMapEntry, registerStoryMapFile, envInfo } from "../storyMap";
import { resolveAssetPath } from "../assets";
import { dungeonStore } from "./dungeonRuntime";
import type { DungeonSave } from "./convoyDungeon";
import { composeDungeonRoom, themeToTerrainId, roomDimsOfSize, finalRoomDims, type DungeonDesign, type DungeonPalette, type DungeonAtlas } from "./dungeonCompose";
import { newOpId, awaitOpResult } from "../pendingOps";
import { getVehicle as getVehicleCard } from "./vehicleStore";
// ★ agent图模式：原型插画切图成图集（与路段 proto 同一套切片口径）
import { sliceProtoImage } from "./protoSlice";
import { toonflowJsApi } from "../toonflowJsApi";
// ★ 副本类型矩阵与生成方式枚举
import { DEFAULT_VIEW_TYPE, DUNGEON_VIEW_TYPES, defaultTitleFor, findSubtype, type DungeonGenMode } from "./dungeonTypes";
// ★ 诡异副本内核（2026-12-15）：校验 + 自动补齐 + 兜底模板
import { validateWeirdDesign, weirdTemplates } from "./dungeonWeird";
import { normalizeInteracts } from "./dungeonInteract";

/** 预制副本清单文件名（与路段 terrain-sample/index.json 同款约定） */
const DUNGEON_INDEX_FILE = "index.json";
/** 副本关卡名前缀（与 mapConfig 的白名单一致，见 levelNameToFile） */
export const DUNGEON_LEVEL_PREFIX = "convoyDungeon";
/** 空间副本关卡名前缀 */
export const SPACE_LEVEL_PREFIX = "convoySpace";
/** 感应圈 portalID 前缀：dungeon:<presetId> —— 用来区分「副本入口」与普通岔路门 */
export const DUNGEON_PORTAL_PREFIX = "dungeon:";

export interface PresetDungeon {
  id: string;            // ASCII slug（关卡名由它派生）
  title: string;
  file: string;          // Tiled JSON 文件名（不含目录）
  type?: string;         // quest | pure_story | weird | cockpit | ...
  kind?: string;         // story | space
  desc?: string;
  weather?: string;
  time?: string;
  /** ★ 地图尺寸（格）——宿主靠它把 objectives.at / rules.area 归一化成世界坐标 */
  width?: number;
  height?: number;
  /** ★ 目标（预制副本带目标 → 退出时按 objectives 判定发奖励） */
  objectives?: Array<{ type: string; count: number; desc?: string }>;
  /** ★ 交互点（缺口②+④）：kind/desc/action
   *  ★ init_state：物件初始状态（"on"/"off"）——红烛这类「别点它」规则的对象要带 */
  interacts?: Array<{ kind: string; desc?: string; action?: string; init_state?: string }>;
  /** ★ 诡异副本的规则（缺口①） */
  rules?: Array<{ id?: string; text?: string; forbid: string }>;
  /** ★ 诡异副本的内容块（设定/真相/boss/怪/NPC/禁区/结局/剧情）——2026-12-15 */
  weird?: any;
  /** ★ 是不是「地点」（世界场所类：营地/基地/商店…，需要被发现才出现） */
  place?: boolean;
  /** ★ 走到第几段会自动发现这个地点（缺口③） */
  unlockSeg?: number;
  /** ★ 额外解锁条件（待补⑤）：任务 id / 等级 / 持有物 */
  unlockQuest?: string;
  unlockLevel?: number;
  unlockItem?: string;
  /** ★ 奖励（目标全达成才发） */
  rewards?: Array<{ name: string; count: number }>;
}

/** 关卡名只允许 ASCII 字母数字下划线（slug 规则吃符号的坑，见文档 §8 第 6 条） */
function slugOf(id: string): string {
  return String(id || "").replace(/[^0-9A-Za-z]+/g, "_").replace(/^_+|_+$/g, "");
}

/** 短哈希（base36）：slug 洗空时兜底，保证不同 id 不撞名 */
function hashOf(id: string): string {
  const s = String(id || "");
  if (!s) return "";
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * 预制副本 → 关卡名（登记在地图包里，loadLevelByName 直接认）。
 * ★ id 被"洗"过（slug ≠ 原 id，含纯中文这种洗成空串的情况）时必须补哈希后缀，
 *   否则不同 id 会落到同一个关卡名（后注册的覆盖前面的地图包 → 进错图）。
 */
export function dungeonLevelName(presetId: string): string {
  const raw = String(presetId || "");
  const slug = slugOf(raw);
  const lossy = slug !== raw;
  const h = lossy ? hashOf(raw) : "";
  return `${DUNGEON_LEVEL_PREFIX}Preset${slug || "d"}${h ? "_" + h : ""}`;
}

/** 读副本文件（清单 / 地图）：dev 走 story-data 实时读盘 → 故事包 → 插件包内 */
async function readDungeonFile(file: string): Promise<any | null> {
  let story = "";
  try {
    story = new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
  } catch { /* ignore */ }
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  // ★ 2026-12-15：dev/debug 态**优先**走 /story-data 实时读盘。
  //   以前 bundle（会话上传的 map_visual 包快照）排在前面 → 改 workshops 里的
  //   副本清单（objectives.at / rules.area）不生效，宿主一直拿旧坐标。
  //   安装态仍以故事包为准 —— 副本清单是地图集的一部分，随包走。
  if (story && envInfo().runtime === "debug") {
    for (const dir of ["maps/dungeon", "maps"]) {
      try {
        const r = await fetch(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/${dir}/${enc(file)}`);
        if (!r.ok) continue;
        const data = await r.json();
        if (data != null && typeof data === "object") return data;
      } catch { /* try next */ }
    }
  }
  for (const path of [`maps/dungeon/${file}`, `maps/${file}`]) {
    const entry = getStoryMapEntry(path);
    if (entry != null && typeof entry === "object") return entry;
  }
  if (story) {
    for (const dir of ["maps/dungeon", "maps"]) {
      try {
        const r = await fetch(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/${dir}/${enc(file)}`);
        if (!r.ok) continue;
        const data = await r.json();
        if (data != null && typeof data === "object") return data;
      } catch { /* try next */ }
    }
  }
  for (const p of [`maps/dungeon/${file}`, `maps/${file}`]) {
    try {
      const r = await fetch(resolveAssetPath(p));
      if (!r.ok) continue;
      const data = await r.json();
      if (data != null && typeof data === "object") return data;
    } catch { /* try next */ }
  }
  return null;
}

let presetCache: PresetDungeon[] | null = null;

/** 列出地图集里的预制副本（清单缺失 → 空数组，不报错） */
export async function listPresetDungeons(): Promise<PresetDungeon[]> {
  if (presetCache) return presetCache;
  const raw = await readDungeonFile(DUNGEON_INDEX_FILE);
  const list = Array.isArray(raw?.dungeons) ? raw.dungeons : [];
  presetCache = list
    .filter((d: any) => d && typeof d.id === "string" && typeof d.file === "string")
    .map((d: any) => ({
      id: String(d.id),
      title: String(d.title || d.id),
      file: String(d.file),
      type: d.type ? String(d.type) : undefined,
      kind: d.kind ? String(d.kind) : "story",
      desc: d.desc ? String(d.desc) : undefined,
      weather: d.weather ? String(d.weather) : undefined,
      time: d.time ? String(d.time) : undefined,
      // ★ 2026-12-15：地图尺寸（格）——没它宿主没法归一化 objectives.at / rules.area
      width: Number(d.width) > 0 ? Number(d.width) : undefined,
      height: Number(d.height) > 0 ? Number(d.height) : undefined,
      objectives: Array.isArray(d.objectives) ? d.objectives : undefined,
      rewards: Array.isArray(d.rewards) ? d.rewards : undefined,
      interacts: Array.isArray(d.interacts) ? d.interacts : undefined,
      rules: Array.isArray(d.rules) ? d.rules : undefined,
      // ★ 诡异副本的内容块（预制副本的 weird 块在清单里）
      weird: (d.weird && typeof d.weird === "object") ? d.weird : undefined,
      place: d.place === true,
      unlockSeg: Number(d.unlockSeg) > 0 ? Number(d.unlockSeg) : undefined,
      unlockQuest: d.unlockQuest ? String(d.unlockQuest) : undefined,
      unlockLevel: Number(d.unlockLevel) > 0 ? Number(d.unlockLevel) : undefined,
      unlockItem: d.unlockItem ? String(d.unlockItem) : undefined,
    }));
  return presetCache;
}

/** 清掉预制副本清单缓存（切故事 / 重新装载地图集后调用） */
export function clearPresetDungeonCache(): void {
  presetCache = null;
}

/** 从 Tiled JSON 里取玩家出生点（与 normalizeTiledMap 同一套换算：x/32 - W/2, y/32 - 1 - H/2） */
function spawnPointOf(tiled: any): { x: number; y: number } | null {
  const W = Number(tiled?.width) || 0;
  const H = Number(tiled?.height) || 0;
  if (!W || !H) return null;
  for (const layer of (tiled?.layers || [])) {
    if (layer?.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
    for (const o of layer.objects) {
      const props: Record<string, any> = Array.isArray(o.properties)
        ? Object.fromEntries(o.properties.map((p: any) => [p.name, p.value]))
        : {};
      if (props.entity_type === "SPAWN_POINT" || props.entity_type === "PLAYER") {
        return {
          x: Number(o.x) / 32 - W / 2,
          y: Number(o.y) / 32 - 1 - H / 2,
        };
      }
    }
  }
  return null;
}

/**
 * saveDungeon / registerSpace 的失败 reason → 人话（「为何无法进入」口径，2026-12-15）。
 */
export function dungeonSaveFailMsg(reason: string): string {
  if (reason === "archive_full") return "副本存档总量已满——先删除一些副本，或调大「存档总量上限」再进入";
  if (reason === "invalid") return "副本数据结构不完整，存不了档";
  if (reason === "write_failed") return "数据库写入失败——稍后再试";
  return `副本落档失败（${reason || "未知原因"}）`;
}

/**
 * 从 Tiled 对象层里找**宝箱**（entity_type=CHEST）。
 * ★ 为什么要有这个：loot / count 规则（「别开那些箱子」「最多只开一个箱」）的载体
 *   是地图上的宝箱 —— 但宝箱在**图**里，不在 spec.interact 里 → 宿主的载体校验
 *   会误判「没有载体」→ 把本来能触发的规则丢掉。
 *   所以把宝箱名补进 spec.interact（action=loot）—— 地图前端本来就把 CHEST
 *   当成探查点（action=loot），两边口径一致。
 */
function chestNamesOf(tiled: any): Array<{ kind: string; desc?: string; action: string }> {
  const out: Array<{ kind: string; desc?: string; action: string }> = [];
  for (const layer of (tiled?.layers || [])) {
    if (layer?.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
    for (const o of layer.objects) {
      const props: Record<string, any> = Array.isArray(o.properties)
        ? Object.fromEntries(o.properties.map((p: any) => [p.name, p.value]))
        : {};
      if (String(props.entity_type) !== "CHEST") continue;
      const nm = String(o.name || "箱子").slice(0, 20);
      if (out.some((x) => x.kind === nm)) continue;
      out.push({ kind: nm, desc: "落满灰的箱子", action: "loot" });
    }
  }
  return out;
}

/**
 * 旧档的 objectives/rewards/rules/interact 按地图集清单对齐（原地改 save.spec）。
 * 只在确实有差异时改（避免每次进入都产生写入）；用户在编辑弹窗里改的字段不在此列。
 */
export function alignPresetSpec(save: DungeonSave, preset: PresetDungeon): void {
  if (String(save?.presetId || "") !== String(preset.id)) return;   // 只对齐同源预制档
  const sp = (save.spec || {}) as Record<string, any>;
  const want: Record<string, any> = {
    objectives: Array.isArray(preset.objectives) ? preset.objectives : [],
    rewards: Array.isArray(preset.rewards) ? preset.rewards : [],
    rules: Array.isArray(preset.rules) ? preset.rules : [],
    // ★ 宝箱也要算进去 —— 宝箱在**图**里（entity_type=CHEST），不在清单的 interacts 里。
    //   loot / count 规则的载体就是宝箱 → 少了它，宿主的载体校验会把规则当"没载体"丢掉。
    interact: [
      ...(Array.isArray(preset.interacts) ? preset.interacts : []),
      ...chestNamesOf(save.tiled),
    ],
    // ★ 2026-12-15：地图尺寸也要对齐 —— 旧档没有它 → 宿主没法把 objectives.at
    //   （图块口径）归一化成世界坐标 → 探索目标落在图外 → 奖励永不发。
    width: Number(preset.width) > 0 ? Number(preset.width) : undefined,
    height: Number(preset.height) > 0 ? Number(preset.height) : undefined,
    // ★ 诡异副本的内容块也要对齐（旧档没有 weird → 拿不到设定/结局矩阵）
    weird: (preset.weird && typeof preset.weird === "object") ? preset.weird : undefined,
  };
  for (const k of Object.keys(want)) {
    if (JSON.stringify(sp[k]) !== JSON.stringify(want[k])) sp[k] = want[k];
  }
}

/**
 * ★ 2026-12-30：清掉调试期误写进预制副本档的「编译 spawns」（见 resolvePresetDungeonEx ①）。
 *   只在档里确实有这类条目时才改；返回是否改动过（调用方据此回写档——
 *   reattachDungeonMap 是直接读档发给宿主的，不回写的话下次复原又把这批放出来）。
 */
function dropDebugCompiledSpawns(save: DungeonSave, preset: PresetDungeon): boolean {
  const w: any = preset.weird;
  if (!w || typeof w !== "object" || !Array.isArray(save.spawns) || !save.spawns.length) return false;
  const nm = (v: any) => String(v ?? "").trim();
  const dup = new Set<string>();
  if (nm(w.boss?.name)) dup.add(nm(w.boss.name));
  for (const m of (Array.isArray(w.mobs) ? w.mobs : [])) if (nm(m?.name)) dup.add(nm(m.name));
  for (const n of (Array.isArray(w.npcs) ? w.npcs : [])) if (nm(n?.name)) dup.add(nm(n.name));
  const kept = save.spawns.filter((x: any) => {
    const id = String(x?.id ?? "");
    if (id.startsWith("t_") || id.startsWith("boss_")) return false;   // 调试期的 id 形态
    return !dup.has(nm(x?.name));
  });
  if (kept.length === save.spawns.length) return false;
  save.spawns = kept;
  return true;
}

/**
 * 解析一个预制副本（带失败原因版）：有档读档，没档就用地图集里的图生成一档并落库。
 * fail 是给人看的「为何进不去」（空串 = 成功）；2026-12-15 用户反馈失败提示要说明原因。
 */
export async function resolvePresetDungeonEx(presetId: string): Promise<{ save: DungeonSave | null; fail: string }> {
  const presets = await listPresetDungeons();
  const preset = presets.find((p) => p.id === presetId);
  if (!preset) {
    return { save: null, fail: `地图集（maps/dungeon/index.json）里没有 id=${presetId} 的副本——可能地图集还没加载，或副本已被改名/删除` };
  }
  const key = dungeonLevelName(presetId);

  // ① 已有档 → 直接用（零等待、零 LLM）
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status === "ok") {
    // ★ 配置对齐（2026-12-15 实测缺口）：地图集清单是 objectives/rewards/rules/interact
    //   的唯一真相。旧档（清单升级前落的）固化着缺 at 的旧目标 → 目标永远达不成、
    //   奖励永远不发。读档时按 presetId 对齐一次（只动这四个系统字段，用户的
    //   title/desc/props/events/weather/time 不碰）。
    alignPresetSpec(loaded.save, preset);
    await restoreDungeonAtlas(loaded.save.tiled);   // ★ 外置图集还原（2026-12-17）
    // ★ 地图对齐（2026-12-15）：预制图是静态资源，清单升级（补吊灯/守卫等对象层）后
    //   旧档的 tiled 固化着旧图 → 重进还是旧图。读档时以地图集源图为准对齐一次
    //   （「修改副本」不改地图的原则不受影响——那是用户编辑语义）。
    let resave = false;
    if (String(loaded.save.presetId || "") === String(preset.id)) {
      try {
        const fresh = await readDungeonFile(preset.file);
        if (fresh && typeof fresh === "object" && JSON.stringify(fresh) !== JSON.stringify(loaded.save.tiled)) {
          loaded.save.tiled = fresh;
          await restoreDungeonAtlas(loaded.save.tiled);
          // ★ 2026-12-30：对齐结果要**回写进档**。此前只改内存 → 储存位里永远是旧图；
          //   而 reattachDungeonMap（每次进入都会被前端发一次）是直接读档再注册地图
          //   → 刚对齐好的新图立刻被旧图顶掉。实测：狩猎委托的旧档固化着没加守卫的
          //   旧版 Tiled → 目标「清掉这里的守卫 ×3」永远达不成（图里一个敌人都没有）。
          resave = true;
        }
      } catch { /* 图读不到 → 用旧档图 */ }
    }
    // ★ 2026-12-30：诡异副本的 boss/野怪/NPC **只由宿主按 spec.weird 落地**（_w_ 实体，
    //   预制与 AI 生成同一条路），spawns 里不该再有它们的份。调试期曾把诡异块/交互物件
    //   编译进 spawns 落档 → 与宿主 _w_ 实体重复（双份守夜人/媒婆、物件上叠方块）。
    //   这里把那批误写进档的条目剔掉（只认诡异块同名 + 调试期的 id 形态，不碰玩家的物件实体 it_N）。
    //   命中就**等回写完成**再往下走：随后 reattachDungeonMap 会直接读档发给宿主，
    //   不回写（或回写没落盘）这一次进入就会把那批旧条目再放出来一遍。
    if (dropDebugCompiledSpawns(loaded.save, preset)) resave = true;
    if (resave) await dungeonStore.saveDungeon(loaded.save).catch(() => { });
    registerStoryMapFile(key, loaded.save.tiled);
    return { save: loaded.save, fail: "" };
  }
  if (loaded.status !== "missing") {
    const why = loaded.status === "invalid"
      ? "这个副本的存档损坏了（结构不完整）——从列表删除后重新进入即可重建"
      : loaded.status === "timeout"
        ? "读取副本存档超时——稍后再试"
        : `读取副本存档失败（${loaded.status}）`;
    return { save: null, fail: why };
  }

  // ② 没档 → 读预制图 → 落档
  const tiled = await readDungeonFile(preset.file);
  if (!tiled) {
    console.warn("[convoy] 预制副本图读不到：", preset.file);
    return { save: null, fail: `副本地图文件（maps/dungeon/${preset.file}）读不到——文件缺失或没随插件打包` };
  }
  // 入口 / 出口：从图的对象层读真实坐标（玩家落在门口，不是房间正中）
  const anchors = parseDungeonAnchors(tiled);
  const spec: any = {
    title: preset.title,
    kind: preset.kind || "story",
    subtype: preset.type || "quest",
    desc: preset.desc || "",
    weather: preset.weather || (tiled as any)?.dungeon?.weather || "阴",
    time: preset.time || (tiled as any)?.dungeon?.time || "黄昏",
    // ★ 预制副本带目标与奖励（退出时按 objectives 判定，全达成才发）
    objectives: Array.isArray(preset.objectives) ? preset.objectives : [],
    rewards: Array.isArray(preset.rewards) ? preset.rewards : [],
    // ★ 交互点与规则（缺口①②④）
    //   + 宝箱（loot/count 规则的载体 —— 宝箱在图里，不在清单里）
    interact: [
      ...(Array.isArray(preset.interacts) ? preset.interacts : []),
      ...chestNamesOf(tiled),
    ],
    rules: Array.isArray(preset.rules) ? preset.rules : [],
    // ★ 诡异副本的内容块（设定/真相/boss/怪/NPC/禁区/结局矩阵/剧情）
    weird: (preset.weird && typeof preset.weird === "object") ? preset.weird : undefined,
    // ★ 2026-12-15：地图尺寸（格）——宿主靠它把设计单里的坐标统一成世界坐标
    //   （老数据 objectives.at 混用了图块坐标，不带尺寸就没法归一化 → 目标落在图外 → 奖励永不发）
    width: Number(preset.width) || Number((tiled as any)?.width) || 0,
    height: Number(preset.height) || Number((tiled as any)?.height) || 0,
    entrance: anchors.entrance,
    exits: [{ levelName: "", x: anchors.exit.x, y: anchors.exit.y, label: "离开副本" }],
  };
  const save: DungeonSave = {
    ver: 2,
    key,
    kind: preset.kind === "space" ? "space" : "story",
    subtype: preset.type || "quest",
    source: "preset",
    title: preset.title,
    presetId: preset.id,
    savedAt: Date.now(),
    tiled,
    spec,
    spawns: [],
  };
  const res = await dungeonStore.saveDungeon(save);
  if (!res.ok) {
    console.warn("[convoy] 预制副本落档失败：", res.reason);
    return { save: null, fail: dungeonSaveFailMsg(String(res.reason || "")) };
  }
  registerStoryMapFile(key, tiled);
  return { save, fail: "" };
}

/** 解析一个预制副本：null = 不存在或读不到（人话原因见 resolvePresetDungeonEx） */
export async function resolvePresetDungeon(presetId: string): Promise<DungeonSave | null> {
  return (await resolvePresetDungeonEx(presetId)).save;
}

/**
 * ★ 防嵌套预检（2026-12-16 用户反馈）：已在副本里时，宿主会拒绝第二次进入，
 *   但那条拒绝走 state 回推，玩家看不见——只留一句「正在进入」没有然后。
 *   这里在发 action 之前就拦下，并明确告诉玩家「先离开副本」。
 */
function dungeonEnterGuard(): { ok: boolean; msg: string } | null {
  const st: any = (window as any).__FS_DEBUG__?.state;
  const cur = st?.dungeonContext;
  if (!cur) return null;
  const title = String(cur.title || "当前副本");
  return { ok: false, msg: `你正在副本「${title}」里——先点 HUD 的「🚪 离开副本」回到原路段，再进入其它副本` };
}

/**
 * ★ 原型图集压缩（2026-12-17）：宿主给的是 1K PNG base64（几 MB）——
 *   塞进 pluginData 会撑爆 dev-host 桩的 localStorage（读回 10s「宿主未响应」），
 *   落进存档又让每份副本档变成几 MB。先缩到房间宽度再 JPEG 编码，体积降 5~10 倍。
 */
async function compressAtlasImage(dataUrl: string, targetW: number): Promise<string> {
  try {
    const img = new Image();
    // ★ 不用 img.decode()（2026-12-17）：后台标签页里 decode() 可能永不 resolve
    //   → 生成链卡死。改 onload + 10s 超时兜底（超时用原图继续）。
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      img.onload = finish;
      img.onerror = finish;
      setTimeout(finish, 10000);
      img.src = dataUrl;
    });
    if (!img.naturalWidth) return dataUrl;   // 加载失败/超时 → 原图继续
    const srcW = img.naturalWidth || targetW;
    const srcH = img.naturalHeight || targetW;
    const w = Math.max(64, Math.min(targetW, srcW));
    const h = Math.max(64, Math.round(srcH * (w / srcW)));
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const g = cv.getContext("2d");
    if (!g) return dataUrl;
    g.drawImage(img, 0, 0, w, h);
    const out = cv.toDataURL("image/jpeg", 0.72);
    return out.length < dataUrl.length ? out : dataUrl;   // 压完更大就用原图
  } catch {
    return dataUrl;
  }
}

/**
 * ★ 图集外置（2026-12-17）：落档前把 tilesets[0].image 的 dataURL 存到 pluginData，
 *   存档里只留引用「convoy_dungeon_atlas:<key>」——否则每份副本档几 MB（100 份爆库）。
 */
const DUNGEON_ATLAS_PREFIX = "convoy_dungeon_atlas:";

async function externalizeDungeonAtlas(tiled: any, key: string): Promise<any> {
  try {
    const ts = (tiled as any)?.tilesets?.[0];
    const img = String(ts?.image || "");
    if (!img.startsWith("data:")) return tiled;
    // ★ 用渲染层认识的 `plugindata:` 格式（2026-12-17）：ensureSampleTileset 只认这个
    //   前缀，其它一律当相对路径 fetch → 失败 → 降级公共图集（满屏图标）。
    const dataKey = `${DUNGEON_ATLAS_PREFIX}${key}`;
    await toonflowJsApi.pluginData.set(dataKey, img);
    ts.image = `plugindata:${dataKey}`;
  } catch { /* 外置失败 → 保留 dataURL（体积大但仍能玩） */ }
  return tiled;
}

/**
 * ★ 图集引用还原（2026-12-17）：注册关卡前把外置引用**还原成 dataURL**——
 *   渲染层现在支持 data: 直读（零通道往返）。不还原的话大图读回要几十秒，
 *   期间一直用公共图集（用户实测「原型图生成了却满屏图标」）。
 *   读不到就保留 plugindata: 引用（渲染层会自己去 pluginData 取，仍可用）。
 */
export async function restoreDungeonAtlas(tiled: any): Promise<any> {
  try {
    const ts = (tiled as any)?.tilesets?.[0];
    const img = String(ts?.image || "");
    if (img.startsWith("data:")) return tiled;                    // 已是内存图集
    if (img.startsWith(DUNGEON_ATLAS_PREFIX) || img.startsWith("plugindata:")) {
      const dataKey = img.startsWith("plugindata:") ? img.slice("plugindata:".length) : img;
      const data = await toonflowJsApi.pluginData.get(dataKey, undefined, 60000);
      if (typeof data === "string" && data.startsWith("data:")) ts.image = data;
      else if (img.startsWith(DUNGEON_ATLAS_PREFIX)) ts.image = `plugindata:${img}`;  // 旧格式迁移
    }
  } catch { /* 保留原引用 */ }
  return tiled;
}

/**
 * 进入一个预制副本：解析 → 注册关卡 → 发 action（宿主记回程锚点并下发传送指令）。
 * 前端不直接切图：等宿主把 teleportTarget 推回来，App.vue 的 watch 会 switchLevel。
 */
export async function enterPresetDungeon(presetId: string): Promise<{ ok: boolean; msg: string }> {
  const guard = dungeonEnterGuard();
  if (guard) return guard;
  const id = String(presetId || "");
  if (!id) return { ok: false, msg: "无法进入：没有指定要进入的副本" };
  const { save, fail } = await resolvePresetDungeonEx(id);
  if (!save) return { ok: false, msg: `无法进入「${id}」：${fail}` };
  const key = save.key;
  // ★ 带玩家实时位姿（2026-12-15 实机发现）：回程锚点不能靠宿主镜像——
  //   宿主玩家实体坐标可能停在上一张图（hidden/弱网下位姿上报停 → 滞后），
  //   退出就会回到错坐标（实测回到副本出生点）。与载具召唤同款修法。
  const st0: any = (window as any).__FS_DEBUG__?.state;
  const me0 = st0?.entities?.find((e: any) => e.side === "player");
  sendTick("sys_dungeon_enter", {
    key,
    levelName: key,
    kind: save.kind || "story",
    title: save.title || key,
    spec: save.spec || {},
    spawns: save.spawns || [],
    entrance: (save.spec as any)?.entrance || { x: 0, y: 0 },
    fromX: Number(me0?.x),
    fromY: Number(me0?.y),
  });
  return { ok: true, msg: `正在进入「${save.title || key}」` };
}

/**
 * 退出副本：回原路段的**原坐标**。
 * 原路段是否还在储存位只有前端知道（listSavedSegmentMaps）→ 由前端决定回程点。
 */
export async function exitDungeon(opts?: { rewards?: any[]; state?: any }): Promise<{ ok: boolean; msg: string }> {
  const st: any = opts?.state || (window as any).__FS_DEBUG__?.state;
  const dc = st?.dungeonContext;
  if (!dc) return { ok: false, msg: "当前不在副本里" };
  const rp = dc.returnPoint || {};
  const fromLevel = String(rp.fromLevel || "");
  const x = Number(rp.fromX);
  const y = Number(rp.fromY);
  sendTick("sys_dungeon_exit", {
    mapName: fromLevel,
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    rewards: Array.isArray(opts?.rewards) ? opts.rewards : [],
  });
  return { ok: true, msg: "正在离开副本" };
}

/** portalID 是否是副本入口（"dungeon:<presetId>"） */
export function parseDungeonPortal(portalId: string): string | null {
  const s = String(portalId || "");
  if (!s.startsWith(DUNGEON_PORTAL_PREFIX)) return null;
  const id = s.slice(DUNGEON_PORTAL_PREFIX.length);
  return id || null;
}


/* ============================================================
   ★ 新鲜菜：AI 现场生成副本（M2）
   agent 出设计单 → 程序编译成图 → 落档 → 进入
   ============================================================ */

/**
 * 从 Tiled 地图的对象层解析**入口 / 出口**的世界坐标（米）。
 * 口径与 mapConfig.normalizeTiledMap 一致：wx = obj.x/32 - W/2，wz = obj.y/32 - 1 - H/2。
 * ★ 预制副本的入口不是 (0,0)（那在房间正中）—— 玩家应该落在出生点门口。
 */
function parseDungeonAnchors(tiled: any): { entrance: { x: number; y: number }; exit: { x: number; y: number } } {
  const W = Number(tiled?.width) || 0;
  const H = Number(tiled?.height) || 0;
  const fallback = {
    entrance: { x: 0, y: 0 },
    exit: { x: Math.max(0, W - 2 - W / 2), y: Math.min(0, 1 - H / 2) },
  };
  if (!W || !H) return fallback;
  let entrance: { x: number; y: number } | null = null;
  let exit: { x: number; y: number } | null = null;
  for (const layer of (tiled?.layers || [])) {
    if (layer?.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
    for (const o of layer.objects) {
      const props: Record<string, any> = Array.isArray(o.properties)
        ? Object.fromEntries(o.properties.map((p: any) => [p.name, p.value]))
        : {};
      const wx = Number(o.x) / 32 - W / 2;
      const wz = Number(o.y) / 32 - 1 - H / 2;
      if (props.entity_type === "SPAWN_POINT" || props.entity_type === "PLAYER") {
        entrance = { x: wx, y: wz };
      } else if (props.entity_type === "LEVEL_TRANSITION" && String(props.portalID || "") === "exit:dungeon") {
        exit = { x: wx, y: wz };
      }
    }
  }
  return {
    entrance: entrance || fallback.entrance,
    exit: exit || fallback.exit,
  };
}

/** 读地形参考（terrain.<id>.json → palette）：素材 gid 的唯一来源 */
async function readDungeonTerrain(file: string): Promise<any | null> {
  // ★ 超时兜底（2026-12-17）：地形参考只是「配色素材」，读不到用默认即可，
  //   但 fetch 挂住会把整个副本生成卡死（实测进度停在「补齐诡异设定…」——
  //   因为「拼装副本地图…」这条进度在读地形之后才发）。
  try {
    return await Promise.race([
      readDungeonTerrainInner(file),
      new Promise<null>((r) => setTimeout(() => r(null), 8000)),
    ]);
  } catch {
    return null;
  }
}

async function readDungeonTerrainInner(file: string): Promise<any | null> {
  for (const path of [`maps/terrain/${file}`, `maps/${file}`]) {
    const entry = getStoryMapEntry(path);
    if (entry != null && typeof entry === "object") return entry;
  }
  let story = "";
  try {
    story = new URLSearchParams(location.search).get("story") || (window as any).__STORY__ || "";
  } catch { /* ignore */ }
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  if (story) {
    for (const dir of ["maps/terrain", "maps"]) {
      try {
        const r = await fetch(`/story-data/convoy-doomsday/map_design/${encodeURIComponent(story)}/${dir}/${enc(file)}`);
        if (!r.ok) continue;
        const data = await r.json();
        if (data != null && typeof data === "object") return data;
      } catch { /* try next */ }
    }
  }
  for (const p of [`maps/terrain/${file}`, `maps/${file}`]) {
    try {
      const r = await fetch(resolveAssetPath(p));
      if (!r.ok) continue;
      const data = await r.json();
      if (data != null && typeof data === "object") return data;
    } catch { /* try next */ }
  }
  return null;
}

/**
 * 兜底设计单（agent 失败/超时用）：保证玩家进去也有一个房间，不至于进不去。
 * 内容按子类型与强度档给一套合理的默认值（零 LLM）。
 */
function fallbackDesign(title: string, kind: string, subtype: string, dangerLv: number, desc: string): DungeonDesign {
  const space = kind === "space";
  // ★ 诡异副本的兜底（2026-12-15）：agent 挂了也要「诡异」——
  //   用内置诡异模板（喜铺/医院/矿道）拼一整套：设定 + 真相 + boss + 怪 + NPC + 规则 + 结局 + 剧情。
  if (subtype === "weird" && !space) {
    const tpls = weirdTemplates();
    const tpl = tpls[Math.abs(Math.round(dangerLv * 7)) % tpls.length];
    return {
      version: 1,
      room: { size: "medium", layout: "chambers", theme: "cellar" },
      features: [{ kind: "rubble", at: "center", size: "medium" }],
      enemies: [],
      chests: [],
      objectives: [{ type: "explore", count: 1, desc: "摸清这里的规矩" }],
      rewards: [],
      interact: tpl.interact.map((it) => ({ ...it })),
      rules: tpl.rules.map((r) => ({ ...r })),
      weird: {
        setting: { origin: tpl.origin.origin, heart: tpl.origin.heart, truth: tpl.origin.truth.slice() },
        // ★ 2026-12-30：真相碎片**带上模板 at**——此前只拷 id/name/desc，
        //   落档后 at 全 null → 热点靠哈希乱落位（旧喜帖/铜镜堆在错误坐标，真相点找不齐）
        truths: tpl.truths.map((t) => ({ id: t.id, name: t.name, desc: t.desc, at: t.at ? { ...t.at } : undefined })),
        boss: { ...tpl.boss },
        mobs: tpl.mobs.map((m) => ({ ...m })),
        npcs: tpl.npcs.map((n) => ({ ...n })),
        areas: tpl.areas.map((a) => ({ ...a })),
        rules: tpl.rules.map((r) => ({ ...r })),
        endings: tpl.endings.map((e) => ({ ...e })),
        story: JSON.parse(JSON.stringify(tpl.story || {})),
        surviveSec: 60,
      },
      title: tpl.origin.title,
      desc: desc || tpl.origin.origin,
      note: "兜底拼装（诡异模板）",
    };
  }
  const mobCount = space ? 0 : Math.min(3, dangerLv);
  return {
    version: 1,
    room: {
      size: space ? "small" : (dangerLv >= 3 ? "medium" : "small"),
      layout: space ? "open" : "chambers",
      theme: findSubtype(kind, subtype)?.theme || "cellar",
    },
    features: [{ kind: "rubble", at: "center", size: "medium" }],
    enemies: mobCount > 0 ? [{ arch: "enemy_wanderer", count: mobCount }] : [],
    chests: [{ tier: 1 }],
    objectives: mobCount > 0 ? [{ type: "kill", count: mobCount, desc: "清掉这里的守卫" }] : [],
    rewards: [{ name: "废铁零件", count: dangerLv }],
    interact: space ? [{ kind: "stash", desc: "角落里有些旧物资" }] : [],
    title,
    desc: desc || "一段被废墟吞掉的旧空间，灰尘里还留着上一次来的人留下的痕迹。",
    note: "兜底拼装",
  };
}

/**
 * 现场生成一个副本（按生成方式分派）：
 *   agent     → 副本设计 agent 出设计单（内容：敌人/目标/奖励）→ 程序编译成房间
 *   agent_img → **先生成 16:9 原型插画，再切图成图集拼成房间**（地图外观）+ agent 设计单（内容）
 *   preset    → 直接用地图集预制副本图（零生成）
 *   sample    → 用插件自带的样例副本图
 *   fallback  → 确定性兜底拼装（零 LLM）
 *   auto      → 按概率在 agent / agent_img / preset / fallback 里挑
 */
export async function generateDungeon(opts?: {
  kind?: string;
  subtype?: string;
  genMode?: DungeonGenMode;
  /** ★ 生成方式=preset 时选中的地图集预制副本 id（2026-12-30；空 = 按类型随机挑） */
  presetId?: string;
  /** ★ 已经落在储存位里的预制副本 id（随机挑时优先避开，别每次都返回同一份已有档） */
  archivedPresetIds?: string[];
  title?: string;
  desc?: string;
  /** ★ 里面有什么物件 */
  props?: string;
  /** ★ 有什么事件 / 痕迹 */
  events?: string;
  /** ★ 副本提示词（2026-12-16 可空）：AI 以它为核心；落档 spec.prompt（修改弹窗可见可改） */
  prompt?: string;
  /** ★ 绑定的载具 id（2026-12-17）：空间副本可绑任意载具（含其他角色的车）；空 = 不绑定 */
  boundVehicleId?: string;
  weather?: string;
  time?: string;
  risk?: string;
  dangerLv?: number;
  /** ★ 背景图视角类型（2026-12-22 副本背景图.设计.md）：AI 原型插画的机位描述，见 DUNGEON_VIEW_TYPES */
  viewType?: string;
  /* ---------- ★ 诡异副本的诡异设定（2026-12-15） ---------- */
  weirdOrigin?: string;
  weirdHeart?: string;
  weirdTruthCount?: number;
  weirdRuleCount?: number;
  weirdHasBoss?: boolean;
  weirdMobCount?: number;
  weirdNpcCount?: number;
  weirdSurviveSec?: number;
  onProgress?: (t: string) => void;
  /** ★ 外部预生成的 key（储存位「生成中」占位条目已先落；不传则内部生成） */
  key?: string;
}): Promise<{ ok: boolean; msg: string; key?: string; degraded?: string }> {
  const seed = Math.floor(Math.random() * 1e6);
  const kind = String(opts?.kind || "story");
  const subtype = String(opts?.subtype || "quest");
  const title = String(opts?.title || defaultTitleFor(kind, subtype)).slice(0, 16);
  const desc = String(opts?.desc || "");
  const propText = String(opts?.props || "");
  const eventText = String(opts?.events || "");
  const promptText = String(opts?.prompt || "");
  const boundVehicleId = String(opts?.boundVehicleId || "");
  const weather = String(opts?.weather || "阴");
  const time = String(opts?.time || "黄昏");
  const risk = String(opts?.risk || "safe");
  const dangerLv = Math.max(1, Math.min(3, Math.round(Number(opts?.dangerLv) || 1)));
  // ★ 背景图视角类型（2026-12-22）：按表单值解析出 label/prompt，宿主生图时拼进 prompt。
  //   值不在表里（老档/AI 越界）→ 回退默认鸟瞰图。
  const viewType = String(opts?.viewType || DEFAULT_VIEW_TYPE);
  const viewOpt = DUNGEON_VIEW_TYPES.find((v) => v.value === viewType) || DUNGEON_VIEW_TYPES[0];
  const progress = (t: string) => { try { opts?.onProgress?.(t); } catch { /* ignore */ } };
  const mode = resolveGenMode(opts?.genMode, seed);
  progress(`生成方式：${mode}`);
  // ★ 2026-12-16：生成只落档不自动进入（进不进由玩家在储存位点「进入」）
  const enterHint = "已落档，可在储存位点「进入」";

  // ① preset：地图集预制副本（零生成）
  //   ★ 2026-12-30：可指定 presetId（弹窗里选的）；没指定 → 按 类型+子类型 挑一个**还没落档**的
  //   （此前固定取「类型匹配的第一个」→ 诡异副本永远落档诡夜回廊，表单里填什么都不算）。
  if (mode === "preset") {
    const all = await listPresetDungeons();
    const archived = new Set<string>((opts?.archivedPresetIds || []).map(String));
    const pickPool = (list: typeof all) => {
      const exact = list.filter((p) => p.kind === kind && p.type === subtype);
      const same = list.filter((p) => p.kind === kind);
      return exact.length ? exact : same.length ? same : list;
    };
    let preset = opts?.presetId ? all.find((p) => p.id === String(opts.presetId)) : undefined;
    if (!preset) {
      const pool = pickPool(all);
      preset = pool.find((p) => !archived.has(String(p.id))) || pool[0];
    }
    if (!preset) return { ok: false, msg: "地图集里还没有预制副本（maps/dungeon/index.json）" };
    const already = archived.has(String(preset.id));
    const save = await resolvePresetDungeon(preset.id);
    if (!save) return { ok: false, msg: "预制副本读取失败" };
    return {
      ok: true,
      msg: already ? `预制副本「${save.title}」已在储存位，直接点「进入」即可` : `预制副本「${save.title}」${enterHint}`,
      key: save.key,
    };
  }

  // ② sample：插件自带样例副本图
  if (mode === "sample") {
    const save = await resolvePresetDungeon("basementCellar");
    if (!save) return { ok: false, msg: "样例副本图读不到" };
    return { ok: true, msg: `样例副本「${save.title}」${enterHint}`, key: save.key };
  }

  // ③ agent / agent_img / fallback：先拿设计单（内容），agent_img 另加原型图（外观）
  const key = String(opts?.key || `${DUNGEON_LEVEL_PREFIX}Gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`);
  const wantProto = mode === "agent_img";
  /** ★ 失败原因透出（2026-12-16）：欠费/报错要说清，别静默兜底 */
  const fails: string[] = [];

  const designP = (async (): Promise<DungeonDesign | null> => {
    if (mode === "fallback") return fallbackDesign(title, kind, subtype, dangerLv, desc);
    progress("AI 出副本设计单…");
    try {
      const opId = newOpId("dgn");
      sendTick("sys_dungeon_generate", {
        opId, key, title, kind, subtype, desc, weather, time, risk, dangerLv, seed,
        props: propText, events: eventText,
        // ★ 副本提示词（2026-12-16）：有则 agent 以它为核心设计
        prompt: promptText,
        // ★ 诡异副本：把「来源/心结/规模」带进提示词（agent 照此写 setting）
        weirdOrigin: opts?.weirdOrigin || "",
        weirdHeart: opts?.weirdHeart || "",
        weirdTruthCount: opts?.weirdTruthCount ?? 3,
        weirdRuleCount: opts?.weirdRuleCount ?? 4,
        weirdHasBoss: opts?.weirdHasBoss !== false,
        weirdMobCount: opts?.weirdMobCount ?? 2,
        weirdNpcCount: opts?.weirdNpcCount ?? 1,
        weirdSurviveSec: opts?.weirdSurviveSec ?? 60,
      });
      const res = await awaitOpResult(() => (window as any).__FS_DEBUG__?.state, opId, 120000);
      if (res.ok && res.response) {
        try {
          const parsed = JSON.parse(res.response);
          if (parsed && parsed.room) return parsed as DungeonDesign;
          fails.push(`设计单格式不对（缺 room）`);
        } catch { fails.push("设计单不是合法 JSON"); }
      } else {
        fails.push(`AI 设计单失败（${res.error || res.status || "未知原因"}）`);
      }
    } catch (e: any) {
      console.warn("[convoy] 副本设计 agent 失败，走兜底拼装：", e);
      fails.push(`AI 设计单异常（${String(e?.message || e).slice(0, 40)}）`);
    }
    return fallbackDesign(title, kind, subtype, dangerLv, desc);
  })();

  const protoP = (async (dims: { w: number; h: number }): Promise<DungeonAtlas | null> => {
    if (!wantProto) return null;
    progress("AI 生成原型插画…");
    try {
      const opId = newOpId("dgp");
      sendTick("sys_dungeon_generate_proto", {
        opId, key, title, kind, subtype,
        theme: findSubtype(kind, subtype)?.theme || subtype,
        desc, weather, time, risk, dangerLv,
        props: propText, events: eventText,
        prompt: promptText,
        // ★ 背景图视角（2026-12-22）：值 + 解析好的描述（宿主不持有选项表，前端解析）
        viewType, viewLabel: viewOpt.label, viewPrompt: viewOpt.prompt,
      });
      const res = await awaitOpResult(() => (window as any).__FS_DEBUG__?.state, opId, 240000);
      if (!res.ok || !res.response) {
        fails.push(`原型插画失败（${res.error || res.status || "未知原因"}）`);
        return null;
      }
      const parsed = JSON.parse(res.response);
      const ref = String(parsed?.ref || "");
      if (!ref) {
        fails.push("原型插画回执缺图引用");
        return null;
      }
      progress("切图中…");
      // ★ 大图读取放宽到 120s（2026-12-17）：1K 原型图过一次通道要十几秒
      const img = await toonflowJsApi.pluginData.get(ref, undefined, 120000);
      const dataUrl = typeof img === "string" ? img : "";
      if (!dataUrl) {
        fails.push("原型插画图取不到（外置引用失效）");
        return null;
      }
      // ★ 切片网格 = **房间实际尺寸**（2026-12-17 用户实测：原型图生成了但没用上，
      //   因为这里按子类型预设尺寸切、房间按设计单 size 造 → 尺寸对不上 → 图被丢弃）
      const dim = dims || { w: 24, h: 16 };
      progress("压缩原型插画…");
      const small = await compressAtlasImage(dataUrl, Math.max(512, dim.w * 32));
      const sliced = await sliceProtoImage(small, dim.w, dim.h);
      if (!sliced) {
        fails.push("原型插画切图失败");
        return null;
      }
      return { dataUrl: sliced.atlasDataUrl, cols: sliced.cols, rows: sliced.rows };
    } catch (e: any) {
      console.warn("[convoy] 原型图链路失败，回落普通拼装：", e);
      fails.push(`原型插画异常（${String(e?.message || e).slice(0, 40)}）`);
      return null;
    }
  });   // ★ 惰性：等设计单出来、带房间尺寸后再调用（2026-12-17）

  // ★ 串行（2026-12-17）：原型图的切片网格依赖**设计单的房间尺寸** → 必须先出设计单
  //   （原来两条并发，切片只能用子类型预设尺寸 → 与房间对不上 → 原型图被丢弃）
  const design = await designP;
  // ★ 用**最终房间尺寸**切片（诡异副本固定 32×20）——与 composeDungeonRoom 同源
  const atlas = await protoP(finalRoomDims(design));

  // ★★★ 诡异副本：校验 + 自动补齐（2026-12-15）
  //   agent 出的 weird 块可能缺设定/缺规则/缺结局 → validateWeirdDesign 补齐，
  //   并做**载体校验**（没有载体的规则直接丢）→ 副本不会退化成「普通房间 + 几条禁令」。
  const isWeird = subtype === "weird";
  if (isWeird) {
    progress("补齐诡异设定…");
    const v = validateWeirdDesign(design, {
      title: String((design as any)?.title || title || ""),   // ★ 入场剧情同题（2026-12-17）
      origin: opts?.weirdOrigin || "",
      heart: opts?.weirdHeart || "",
      truthCount: opts?.weirdTruthCount ?? 3,
      ruleCount: opts?.weirdRuleCount ?? 4,
      hasBoss: opts?.weirdHasBoss !== false,
      mobCount: opts?.weirdMobCount ?? 2,
      npcCount: opts?.weirdNpcCount ?? 1,
      surviveSec: opts?.weirdSurviveSec ?? 60,
      seed,
      // ★ 2026-12-18：交互点落档前**归一化**（补 type/say/items）——
      //   宿主 sys_dungeon_interact 直接读 spec.interact（权威），老档没字段则按 kind 推断。
      interact: normalizeInteracts(design.interact),
    });
    (design as any).weird = v.weird;
    // ★ 交互点：真相碎片与心结点的探查点（action=truth / choice）
    const merged = (Array.isArray(design.interact) ? design.interact.slice() : []);
    for (const it of v.interact) {
      if (!merged.some((x: any) => String(x?.kind) === String(it.kind))) merged.push(it);
    }
    (design as any).interact = merged;
    (design as any).rules = v.weird.rules;
    console.info(`[convoy] 诡异副本诡异度 ${v.score.score}/15（${v.score.gaps.join("、") || "完整"}）`);
  }

  // ④ 编译成图
  const theme = design.room?.theme || "cellar";
  const terrainId = themeToTerrainId(theme);
  progress("拼装副本地图…");
  const ref2 = await readDungeonTerrain(`terrain.${terrainId}.json`);
  const pal: DungeonPalette = (ref2 && typeof ref2.palette === "object") ? ref2.palette : {};
  const room = composeDungeonRoom(design, pal, seed, { atlas });

  // ⑤ 落档 + 注册（★ 2026-12-16：不再自动进入；名字/描述用户填的优先——
  //    兜底模板的名字（如「被遗弃捕兽坑」）不得覆盖玩家起的名）
  const finalTitle = title || design.title || key;
  const finalDesc = desc || design.desc || "";
  const save: DungeonSave = {
    ver: 2,
    key,
    kind: kind === "space" ? "space" : "story",
    subtype: subtype,
    source: atlas ? "agent" : (mode === "fallback" ? "fallback" : "agent"),
    title: finalTitle,
    savedAt: Date.now(),
    tiled: room.tiled,
    spec: {
      title: finalTitle,
      kind,
      subtype,
      desc: finalDesc,
      note: design.note || "",
      // ★ 物件 / 事件：用户填的优先，agent 出的补位
      props: propText || (design as any)?.props || "",
      events: eventText || (design as any)?.events || "",
      // ★ 副本提示词（2026-12-16）：落档 → 修改弹窗可见可改；留空时用设计单 note 补一份
      prompt: promptText || (design as any)?.note || "",
      // ★ 诡异副本的规则（缺口①）：进副本时宿主会灌进 state.dungeonRules，触发即失败
      rules: Array.isArray((design as any)?.rules) ? (design as any).rules : [],
      // ★ 诡异副本的内容块（设定/真相/boss/怪/NPC/禁区/结局矩阵/剧情）
      weird: (design as any)?.weird || undefined,
      // ★ 强度档（宿主靠它算 boss/怪的数值 —— LLM 不给数值）
      dangerLv,
      // ★ 危险度档（2026-12-16 补：修改弹窗要回显「安全/高危」）
      risk,
      // ★ 生成方式（2026-12-17 补：修改弹窗要回显当初用的哪种生成方式，
      //   之前写死 preset → 用户看到的与自己选的不一致）
      genMode: mode,
      // ★ 背景图视角类型（2026-12-22）：落档 → 修改弹窗回显 + 「重新生成并切图」沿用
      viewType,
      // ★ 原型图引用（2026-12-16）：宿主在 sys_dungeon_generate_proto 里已把原图
      //   存到 pluginData「convoy_dungeon_proto_img:<key>」→ 这里只记引用，
      //   修改面板据此显示原图并支持「重新生成并切图」。
      protoRef: atlas ? `convoy_dungeon_proto_img:${key}` : "",
      // ★ 绑定载具（2026-12-17）：空间副本归属哪辆车（可为空 → 不绑定也能进）
      boundVehicleId,
      // ★ 设计单快照（2026-12-16）：「重新生成地图 json」用它重跑房间编译
      design: (design as any) || undefined,
      seed,
      weather,
      time,
      theme,
      objectives: design.objectives || [],
      rewards: design.rewards || [],
      interact: [
        ...(Array.isArray(design.interact) ? design.interact : []),
        // ★ 宝箱（loot/count 规则的载体）
        ...chestNamesOf(room.tiled),
      ],
      // ★ 2026-12-15：地图尺寸（格）——宿主靠它归一化坐标（at / area）
      width: Number((room.tiled as any)?.width) || 0,
      height: Number((room.tiled as any)?.height) || 0,
      entrance: room.entrance,
      exits: [{ levelName: "", x: room.exit.x, y: room.exit.y, label: "离开副本" }],
    },
    spawns: room.spawns,
  };
  // ★ 图集外置（2026-12-17）：存档只留引用，体积从几 MB 降到几十 KB
  await externalizeDungeonAtlas(room.tiled, key);
  const res2 = await dungeonStore.saveDungeon(save);
  if (!res2.ok) {
    return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res2 as any).reason || ""))}`, key };
  }
  await restoreDungeonAtlas(room.tiled);
  registerStoryMapFile(key, room.tiled);
  const degraded = fails.length ? fails.join("；") : undefined;
  return {
    ok: true,
    msg: degraded
      ? `已生成「${save.title}」（${degraded}；已用兜底外观/内容）——${enterHint}`
      : `已生成「${save.title}」——${enterHint}`,
    key,
    degraded,
  };
}

/**
 * ★ 进入一个**已落档**的副本（生成型没有 presetId，面板「进入」走这里）。
 * 与 enterPresetDungeon 同链：读档 → 注册关卡 → 发 action（带实时位姿）。
 */
export async function enterSavedDungeon(key: string): Promise<{ ok: boolean; msg: string }> {
  const guard = dungeonEnterGuard();
  if (guard) return guard;
  const k = String(key || "");
  if (!k) return { ok: false, msg: "无法进入：没有指定要进入的副本" };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") {
    const why = loaded.status === "missing" ? "这个副本还没有生成完成（或档案已被删除）"
      : loaded.status === "invalid" ? "存档损坏（结构不完整）——删除后重新生成即可"
        : loaded.status === "timeout" ? "读取存档超时——稍后再试"
          : `读取存档失败（${loaded.status}）`;
    return { ok: false, msg: `无法进入：${why}` };
  }
  const save = loaded.save;
  // ★ 2026-12-17 修「地图文件缺失」：把地图注册进地图包！
  //   生成型副本的地图只存在于存档里（不随故事地图包分发）→ 不注册的话，
  //   宿主切图后 loadLevelByName 找不到 → 「关卡 xxx 加载失败（地图文件缺失）」。
  //   （预制副本在 resolvePresetDungeon 里已经注册过，这里是同一条链的另一半。）
  if (save.tiled) {
    await restoreDungeonAtlas(save.tiled);   // ★ 外置图集还原（2026-12-17）
    registerStoryMapFile(save.key, save.tiled);
  }
  const st0: any = (window as any).__FS_DEBUG__?.state;
  const me0 = st0?.entities?.find((e: any) => e.side === "player");
  sendTick("sys_dungeon_enter", {
    key: save.key,
    levelName: save.key,
    kind: save.kind || "story",
    title: save.title || save.key,
    spec: save.spec || {},
    spawns: save.spawns || [],
    entrance: (save.spec as any)?.entrance || { x: 0, y: 0 },
    fromX: Number(me0?.x),
    fromY: Number(me0?.y),
  });
  return { ok: true, msg: `正在进入「${save.title || k}」` };
}

/**
 * ★ 2026-12-21 修「刷新后副本状态错乱」：
 *   玩家在副本里刷新页面 → 宿主把 levelName 复原成副本关卡并下发传送，
 *   但生成型副本的地图**只存在于副本储存位**（不随故事地图包分发）→
 *   不先注册进地图包，前端切图会报「关卡 xxx 加载失败（地图文件缺失）」。
 *   这里读档 → 还原图集 → 注册进地图包（与 enterSavedDungeon 的前半段同链）。
 */
export async function reattachDungeonMap(key: string, opts?: { notifyHost?: boolean }): Promise<{ ok: boolean; msg: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有副本标识" };
  try {
    const loaded = await dungeonStore.loadDungeon(k);
    if (loaded.status !== "ok") {
      return { ok: false, msg: `副本档读不出来（${loaded.status}）` };
    }
    const save = loaded.save;
    if (save.tiled) {
      await restoreDungeonAtlas(save.tiled);
      registerStoryMapFile(save.key, save.tiled);
    }
    // ★ 通知宿主重新落地副本实体与客人：刷新时宿主的 start 清空了实体表
    //   （副本上下文还在 → 不重新落地的话副本变空房、客人凭空消失）。
    //   ★ 只在「恢复路径」通知（notifyHost）：宿主回包会再下发一次传送 →
    //   若每次切到副本关卡都通知，就会自触发成环（传送 → 复原 → 传送 …）。
    if (opts?.notifyHost) {
      try {
        const st = (window as any).__FS_DEBUG__?.state;
        const dc = st?.dungeonContext;
        sendTick("sys_dungeon_reattach", {
          key: save.key,
          levelName: save.key,
          spec: save.spec || {},
          spawns: save.spawns || [],
          guests: Array.isArray(dc?.guests) ? dc.guests : [],
        });
      } catch (e) {
        console.warn("[convoy] 副本复原通知宿主失败：", e);
      }
    }
    return { ok: true, msg: `已回到副本「${save.title || k}」` };
  } catch (e) {
    return { ok: false, msg: `副本复原异常：${String((e as any)?.message || e)}` };
  }
}

/**
 * ★ 重新生成并切图（2026-12-16）：AI 原型图模式下换一张原型插画 → 重新切片 → 重新拼图。
 *   落档更新：tiled（地面换成新插画）+ protoRef（新原图引用）。
 */
export async function regenerateDungeonProto(key: string): Promise<{ ok: boolean; msg: string; image?: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return { ok: false, msg: "副本档读取失败，无法重新生成" };
  const save = loaded.save;
  const spec: any = save.spec || {};
  const design: any = spec.design;
  if (!design || !design.room) {
    return { ok: false, msg: "这个副本没有保存设计单（不是 AI 生成的），无法重新切图" };
  }
  const opId = newOpId("dgp");
  const dgn = newOpId("dgn");
  const title = String(save.title || k);
  // ★ 背景图视角类型（2026-12-22）：沿用存档里落档的值；老档没有 → 默认鸟瞰图
  const _viewType = String((spec as any).viewType || DEFAULT_VIEW_TYPE);
  const _viewOpt = DUNGEON_VIEW_TYPES.find((v) => v.value === _viewType) || DUNGEON_VIEW_TYPES[0];
  sendTick("sys_dungeon_generate_proto", {
    opId, key: k, title, kind: save.kind || "story", subtype: String(save.subtype || "quest"),
    theme: String(design.room?.theme || spec.theme || "cellar"),
    desc: String(spec.desc || ""), weather: String(spec.weather || "阴"), time: String(spec.time || "黄昏"),
    risk: String(spec.risk || "safe"), dangerLv: Math.max(1, Math.min(3, Math.round(Number(spec.dangerLv) || 1))),
    props: String(spec.props || ""), events: String(spec.events || ""), prompt: String(spec.prompt || ""),
    viewType: _viewType, viewLabel: _viewOpt.label, viewPrompt: _viewOpt.prompt,
  });
  const res = await awaitOpResult(() => (window as any).__FS_DEBUG__?.state, opId, 240000);
  if (!res.ok || !res.response) {
    return { ok: false, msg: `原型插画重新生成失败（${res.error || res.status || "未知原因"}）` };
  }
  let ref = "";
  try { ref = String(JSON.parse(res.response)?.ref || ""); } catch { /* ignore */ }
  if (!ref) return { ok: false, msg: "原型插画重新生成失败（没有拿到图引用）" };
  const raw = await toonflowJsApi.pluginData.get(ref, undefined, 120000);
  const dataUrl = typeof raw === "string" ? raw : "";
  if (!dataUrl) return { ok: false, msg: "原型插画读不回来（通道超时或为空）" };
  const dim = roomDimsOfSize((spec as any)?.design?.room?.size);
  const small = await compressAtlasImage(dataUrl, Math.max(512, dim.w * 32));
  const sliced = await sliceProtoImage(small, dim.w, dim.h);
  if (!sliced) return { ok: false, msg: "原型插画切图失败" };
  // 重新拼图（沿用原设计单 + 原 seed）
  const terrainId = themeToTerrainId(String(design.room?.theme || "cellar"));
  const ref2 = await readDungeonTerrain(`terrain.${terrainId}.json`);
  const pal: DungeonPalette = (ref2 && typeof ref2.palette === "object") ? ref2.palette : {};
  const room = composeDungeonRoom(design, pal, Math.round(Number(spec.seed) || 1) || 1, {
    atlas: { dataUrl: sliced.atlasDataUrl, cols: sliced.cols, rows: sliced.rows },
  });
  // 换图集引用 + 重新落档
  save.tiled = room.tiled;
  (save.spec as any).protoRef = ref;
  await externalizeDungeonAtlas(room.tiled, k);
  const res2 = await dungeonStore.saveDungeon(save);
  if (!res2.ok) return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res2 as any).reason || ""))}` };
  await restoreDungeonAtlas(room.tiled);
  registerStoryMapFile(k, room.tiled);
  return { ok: true, msg: "原型插画已重新生成并切图，地图已更新", image: ref };
}

/**
 * ★ 重新生成地图 json（2026-12-16）：用存档里的设计单重跑房间编译
 *   （房间布局/物件/出口重掷，外观仍用当前原型图集）。
 */
export async function regenerateDungeonMap(
  key: string,
  opts?: { keepSeed?: boolean; customWalls?: number[][]; removedWalls?: number[][] },
): Promise<{ ok: boolean; msg: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return { ok: false, msg: "副本档读取失败，无法重新生成" };
  const save = loaded.save;
  const spec: any = save.spec || {};
  const design: any = spec.design;
  if (!design || !design.room) {
    return { ok: false, msg: "这个副本没有保存设计单（不是 AI 生成的），无法重新生成地图" };
  }
  // 现有图集（若外置）先还原出来，重拼时继续用
  const tiled0: any = save.tiled;
  const ts0 = tiled0?.tilesets?.[0];
  let img0 = String(ts0?.image || "");
  let atlas: DungeonAtlas | null = null;
  if (img0.startsWith("data:")) {
    const dim = roomDimsOfSize((spec as any)?.design?.room?.size);
    atlas = { dataUrl: img0, cols: dim.w, rows: dim.h };
  } else if (img0.startsWith("plugindata:") || img0.startsWith(DUNGEON_ATLAS_PREFIX)) {
    // ★ 2026-12-19：这里原来调 `readExternalAtlas(img0)` —— **该函数在本文件里根本不存在**
    //   → 一进这条分支就 ReferenceError（「重新生成地图 json」/「保存摆放」直接炸，无任何提示）。
    //   改用统一的外置图集还原（把 plugindata: 引用取回成 dataURL）。
    await restoreDungeonAtlas(tiled0);
    img0 = String(tiled0?.tilesets?.[0]?.image || "");
    if (img0.startsWith("data:")) {
      const dim = roomDimsOfSize((spec as any)?.design?.room?.size);
      atlas = { dataUrl: img0, cols: dim.w, rows: dim.h };
    }
  }
  const terrainId = themeToTerrainId(String(design.room?.theme || "cellar"));
  const ref2 = await readDungeonTerrain(`terrain.${terrainId}.json`);
  const pal: DungeonPalette = (ref2 && typeof ref2.palette === "object") ? ref2.palette : {};
  // 换 seed → 布局/物件重掷（keepSeed：副本编辑器保存时保持原布局，只改障碍/落点）
  const seed = opts?.keepSeed
    ? (Math.round(Number((spec as any)?.seed)) || 1)
    : Math.floor(Math.random() * 1e6);
  const room = composeDungeonRoom(design, pal, seed, {
    atlas,
    // ★ 2026-12-19：副本编辑器画的障碍 → 叠加到程序墙之上
    customWalls: opts?.customWalls ?? (spec as any)?.customWalls ?? [],
    // ★ 2026-12-20：玩家消除掉的程序墙 → compose 里统一挖掉（优先级高于所有程序墙）
    removedWalls: opts?.removedWalls ?? (spec as any)?.removedWalls ?? [],
  });
  save.tiled = room.tiled;
  // ★ 2026-12-19：**spawns 也要跟着更新** —— 进副本时宿主用的是存档里的 `save.spawns`，
  //   不重新 compose（enterSavedDungeon: spawns: save.spawns || []）→
  //   只更新地图不更新 spawns 的话，摆放/改布局后物件仍在老位置。
  (save as any).spawns = room.spawns;
  (save.spec as any).seed = seed;
  await externalizeDungeonAtlas(room.tiled, k);
  const res2 = await dungeonStore.saveDungeon(save);
  if (!res2.ok) return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res2 as any).reason || ""))}` };
  await restoreDungeonAtlas(room.tiled);
  registerStoryMapFile(k, room.tiled);
  return { ok: true, msg: "地图 json 已重新生成" };
}

/**
 * ★ 写回副本实体形象（2026-12-17 纯函数）：把选定图片写进 spec.weird 的对应实体
 *   （boss / mobs[] / npcs[]）→ 落档后下次进副本生效。返回是否命中该实体。
 */
export function applyDungeonEntitySprite(spec: any, kind: string, id: string, image: string): boolean {
  // ★ 2026-12-20：image 允许为空串 = **清除形象**（clearDungeonEntitySprite 走这里）
  if (!spec) return false;
  const key = String(id || "");
  // ★ 2026-12-19：物件（prop）的形象写在 spec.interact[] 条目上（按 kind 名匹配）
  if (kind === "prop") {
    const list = Array.isArray(spec.interact) ? spec.interact : [];
    const hit = list.find((x: any) => String(x?.kind || "") === key);
    if (!hit) return false;
    hit.sprite = image;
    const d: any = spec.design;
    // ★ 2026-12-20：**宝箱**（chestNamesOf 补进 spec.interact 的「宝箱N」）的形象不写
    //   design.interact（那会占掉 interactAll 的 5 个实体名额），而是写 design.chests[i].sprite
    //   → compose 生成 CHEST 对象时带上 sprite_img → 地图上那个箱子显示自定义贴图。
    if (/^宝箱\d*$/.test(key) && d && Array.isArray(d.chests)) {
      const idx = Math.max(0, (Number(String(key).replace(/^宝箱/, "")) || 1) - 1);
      const dc = d.chests[idx];
      if (dc) dc.sprite = image;
      return true;
    }
    if (d && Array.isArray(d.interact)) {
      const di = d.interact.find((x: any) => String(x?.kind || "") === key);
      if (di) di.sprite = image;
    }
    return true;
  }
  // ★ 2026-12-20：**探查目标（explore 目标行）**的形象 —— 写在设计单 objectives 的对应项上
  //   （compose 生成 explore 标记对象时带上 sprite_img → 地图上那个 NPC 显示自定义贴图），
  //   同时同步 spec.interact 里那条 fromObjective 回写条目（面板缩略图读它）。
  if (kind === "npc") {
    const d: any = spec.design;
    const obj = d && Array.isArray(d.objectives)
      ? d.objectives.find((o: any) => String(o?.type || "") === "explore" && String(o?.desc || "") === key)
      : null;
    if (obj) {
      obj.sprite = image;
      const fo = (Array.isArray(spec.interact) ? spec.interact : [])
        .find((x: any) => x?.fromObjective && String(x?.kind || "") === key);
      if (fo) fo.sprite = image;
      else {
        // 没有回写条目就补一条（面板下次读得到）
        (spec.interact as any[]).push({ kind: key, type: String(obj.interactType || "explore"), fromObjective: true, sprite: image, desc: String(obj.desc || "") });
      }
      return true;
    }
  }
  const w: any = spec.weird || (spec.weird = {});
  if (kind === "boss") {
    if (!w.boss) return false;
    w.boss.sprite = image;
    return true;
  }
  const list = kind === "mob" ? w.mobs : kind === "npc" ? w.npcs : null;
  if (!Array.isArray(list)) return false;
  const hit = list.find((x: any) => String(x?.id) === key);
  if (!hit) return false;
  hit.sprite = image;
  return true;
}

/** ★ 清除副本实体形象（2026-12-17） */
export function clearDungeonEntitySprite(spec: any, kind: string, id: string): boolean {
  return applyDungeonEntitySprite(spec, kind, id, "");
}

/**
 * ★ AI 骰子（2026-12-16 用户要求）：骰子内容走 agent 生成（不再固定本地素材池）。
 * 失败带原因返回（ok=false + msg），调用方 toast 提示后走本地骰兜底。
 */
export async function rollDungeonFormAI(form: any): Promise<{ ok: boolean; msg: string; form?: any }> {
  try {
    const opId = newOpId("dgd");
    sendTick("sys_dungeon_dice", {
      opId,
      kind: String(form?.kind || "story"),
      subtype: String(form?.subtype || "quest"),
      dangerLv: Math.max(1, Math.min(3, Math.round(Number(form?.dangerLv) || 1))),
      // ★ 玩家已填的提示词（2026-12-16）：有则 AI 整份表单围绕它出
      prompt: String(form?.prompt || ""),
    });
    // ★ 超时 90s（2026-12-17）：AI 首 token 慢时别误判失败（60s 偶发超时）
    const res = await awaitOpResult(() => (window as any).__FS_DEBUG__?.state, opId, 90000);
    if (!res.ok || !res.response) {
      const why = res.status === "timeout" ? "AI 骰子超时（>90s）" : String(res.error || res.status || "未知原因");
      return { ok: false, msg: `AI 骰子失败（${why}）` };
    }
    const parsed = JSON.parse(res.response);
    if (!parsed || typeof parsed !== "object" || !parsed.title) {
      return { ok: false, msg: "AI 骰子返回的表单不完整" };
    }
    return { ok: true, msg: "AI 骰子完成", form: parsed };
  } catch (e: any) {
    return { ok: false, msg: `AI 骰子异常（${String(e?.message || e).slice(0, 40)}）` };
  }
}

/** 各子类型的房间尺寸（切片网格 = 房间尺寸） */
const ROOM_DIM: Record<string, { w: number; h: number }> = {
  quest: { w: 32, h: 20 },
  pure_story: { w: 24, h: 16 },
  weird: { w: 32, h: 20 },
  cockpit: { w: 24, h: 16 },
  cargo: { w: 32, h: 20 },
  passenger: { w: 24, h: 16 },
  activity: { w: 24, h: 16 },
  camp: { w: 32, h: 20 },
  base: { w: 44, h: 26 },
  personal: { w: 24, h: 16 },
  villa: { w: 32, h: 20 },
  community: { w: 44, h: 26 },
  shop: { w: 32, h: 20 },
  restaurant: { w: 32, h: 20 },
  cafe: { w: 24, h: 16 },
};

/** 按生成方式定实际走哪条（auto → 按种子在 agent / agent_img / preset / fallback 里挑） */
function resolveGenMode(mode: string | undefined, seed: number): DungeonGenMode {
  if (mode && mode !== "auto") return mode as DungeonGenMode;
  const r = (seed % 100) / 100;
  if (r < 0.45) return "agent";
  if (r < 0.7) return "agent_img";
  if (r < 0.85) return "preset";
  return "fallback";
}

/* ============================================================
   ★ 空间副本（2026-12-14 副本设计.详细.md §5.2 / §4.4，M3a）
   ------------------------------------------------------------
   口径【已定】：
     · **不常驻** = 不占 10 个储存位名额、不参与名额位 LRU 淘汰；
     · **存到数据库** = 内容照样落 pluginData（重进读回，不重新生成）；
     · **载具卖出 / 报废 → 其空间副本一并删除**（不留无主孤儿副本）。
   四个舱室按载具卡**派生**（不能按 kind 字符串硬编码车型——AI 图纸的 kind
   是自由文本，不在预设表时硬凑会重蹈「高达变红皮卡」的覆辙）。
   ============================================================ */

/** 四个舱室的定义（按载具卡有没有对应字段/技能派生） */
export interface CabinDef {
  kind: "cockpit" | "cargo" | "passenger" | "activity";
  title: string;
  /** 派生依据（true = 这辆车有这个舱室） */
  available: (veh: any) => boolean;
  /** 舱室一句话描述（进副本时的 HUD 副标题） */
  desc: (veh: any) => string;
}

export const CABIN_DEFS: CabinDef[] = [
  {
    kind: "cockpit",
    title: "驾驶舱",
    available: () => true,                       // 每辆车都有驾驶位
    desc: (v) => `${v?.name || "载具"}的驾驶位，方向盘上落了一层灰。`,
  },
  {
    kind: "cargo",
    title: "存储仓",
    available: (v) => Number(v?.cargoCap) > 0,   // 有载重就有货舱
    desc: (v) => `货舱（载重 ${v?.cargoCap ?? 0} 格），${(v?.cargo || []).length} 件物品堆在里面。`,
  },
  {
    kind: "passenger",
    title: "乘客仓",
    // 有常态乘客编制 或 载重较大（巴士/皮卡这类）才有独立乘客位
    available: (v) => (v?.passengersPerm || []).length > 0 || Number(v?.cargoCap) >= 5,
    desc: (v) => `乘客位，${(v?.passengersPerm || []).length} 个编制座位。`,
  },
  {
    kind: "activity",
    title: "活动仓",
    // 有「载具技能」的才算改装出活动空间（技能=改装，口径见载具功能设计.md）
    available: (v) => (v?.skills || []).length > 0,
    desc: (v) => `改装出来的活动空间：${(v?.skills || []).map((s: any) => s?.name).filter(Boolean).join("、") || "桌椅与灯"}。`,
  },
];

/** 空间副本的 spaceId / 关卡名 */
export function cabinSpaceId(vehicleId: string, cabin: string): string {
  return `${cabin}_${vehicleId}`;
}
export function cabinLevelName(vehicleId: string, cabin: string): string {
  return `convoySpace${cabin}_${vehicleId}`;
}

/**
 * 解析（并按需创建）某辆车的某个舱室空间副本。
 * · 已有档 → 直接读回（不重新生成）；
 * · 没档 → 用房间编译器按「载具卡派生的舱室模板」生成并落库（登记 convoy_spaces）。
 */
export async function resolveSpaceCabin(vehicleId: string, vehicleName: string, cabinKind: string): Promise<DungeonSave | null> {
  const def = CABIN_DEFS.find((d) => d.kind === cabinKind);
  if (!def) return null;
  const veh: any = getVehicleCard(vehicleId);
  if (!veh) return null;
  if (!def.available(veh)) return null;

  const spaceId = cabinSpaceId(vehicleId, cabinKind);
  // ★ 存储仓：把**真实货舱物品**写进场景描述（此前只有数量，是写死的文案）
  const cargoNames: string[] = Array.isArray((veh as any).cargo)
    ? (veh as any).cargo.map((c: any) => String(c?.name || "")).filter(Boolean).slice(0, 6)
    : [];
  const levelName = cabinLevelName(vehicleId, cabinKind);
  const key = levelName;

  // ① 已有档 → 读回 + 注册关卡
  const loaded = await dungeonStore.loadDungeon(key);
  if (loaded.status === "ok") {
    registerStoryMapFile(key, loaded.save.tiled);
    return loaded.save;
  }

  // ② 没档 → 舱室模板 → 编译 → 落库
  const theme = "cellar";   // 舱内固定用 basement 材质（室内光）
  const design: DungeonDesign = cabinTemplate(cabinKind, veh, vehicleName);
  const ref = await readDungeonTerrain(`terrain.${themeToTerrainId(theme)}.json`);
  const pal: DungeonPalette = (ref && typeof ref.palette === "object") ? ref.palette : {};
  const seed = hashSpaceSeed(spaceId);
  const room = composeDungeonRoom(design, pal, seed);
  // ★ 舱室是室内：出口门写在对象层（composeDungeonRoom 已带 exit:dungeon 门）

  const save: DungeonSave = {
    ver: 2,
    key,
    kind: "space",
    subtype: cabinKind,
    source: "preset",
    title: `${vehicleName}·${def.title}`,
    savedAt: Date.now(),
    tiled: room.tiled,
    spec: {
      title: `${vehicleName}·${def.title}`,
      kind: "space",
      subtype: cabinKind,
      desc: def.desc(veh),
      // 存储仓：物件里带上真实装载（其它舱室不写）
      props: cabinKind === "cargo" && cargoNames.length ? cargoNames.join("、") : "",
      weather: "室内",
      time: "灯光",
      objectives: [],
      rewards: [],
      interact: design.interact || [],
      // ★ 2026-12-15：地图尺寸（格）——宿主靠它归一化坐标
      width: Number((room.tiled as any)?.width) || 0,
      height: Number((room.tiled as any)?.height) || 0,
      entrance: room.entrance,
      exits: [{ levelName: "", x: room.exit.x, y: room.exit.y, label: "离开" }],
    },
    spawns: room.spawns,
  };
  // ★ registerSpace：映射表 + 存档一起落（不占名额，但参与总量淘汰）
  const r = await dungeonStore.registerSpace(
    {
      spaceId,
      levelName,
      kind: cabinKind,
      vehicleId,
      title: save.title,
      desc: def.desc(veh),
      mapKey: `convoy_dungeon_map:${levelName}`,
    },
    save,
  );
  if (!r.ok) return null;
  registerStoryMapFile(key, room.tiled);
  return save;
}

/** 舱室模板 → 设计单（纯程序，零 LLM：空间副本内容固定，不需要每次重掷） */
function cabinTemplate(cabinKind: string, veh: any, vehicleName: string): DungeonDesign {
  const base: DungeonDesign = {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    features: [],
    enemies: [],
    chests: [],
    objectives: [],
    rewards: [],
    interact: [],
    title: `${vehicleName}·${CABIN_DEFS.find((d) => d.kind === cabinKind)?.title || cabinKind}`,
    desc: "",
    note: "空间副本（载具内部）",
  };
  if (cabinKind === "cockpit") {
    base.room = { size: "small", layout: "corridor", theme: "cellar" };
    base.features = [{ kind: "crates", at: "north", size: "small" }];
    base.interact = [{ kind: "device", desc: "驾驶位与仪表盘" }, { kind: "stash", desc: "杂物格里的旧地图" }];
  } else if (cabinKind === "cargo") {
    base.room = { size: Number(veh?.cargoCap) >= 8 ? "medium" : "small", layout: "chambers", theme: "cellar" };
    base.features = [{ kind: "crates", at: "center", size: "large" }];
    base.interact = [{ kind: "stash", desc: `货舱堆着 ${(veh?.cargo || []).length} 件物品` }];
  } else if (cabinKind === "passenger") {
    base.room = { size: "small", layout: "open", theme: "cellar" };
    base.features = [{ kind: "debris", at: "south", size: "small" }];
    base.interact = [{ kind: "person", desc: "乘客座位" }];
  } else if (cabinKind === "activity") {
    base.room = { size: "small", layout: "open", theme: "cellar" };
    base.features = [{ kind: "pillars", at: "center", size: "small" }];
    base.interact = (veh?.skills || []).slice(0, 2).map((sk: any) => ({ kind: "device", desc: `改装：${sk?.name || "装置"}` }));
    base.interact.push({ kind: "note", desc: "墙上的留言板" });
  }
  return base;
}

/** 空间副本的确定性种子（同一辆车同一舱室永远同一张图） */
function hashSpaceSeed(spaceId: string): number {
  let h = 5381;
  for (let i = 0; i < spaceId.length; i++) h = ((h * 33) ^ spaceId.charCodeAt(i)) >>> 0;
  return h % 1000000;
}

/** 舱室不满足条件的原因（「为何无法进入」口径；与 CABIN_DEFS 的 available 一一对应） */
function cabinUnavailableReason(cabinKind: string, veh: any): string {
  if (cabinKind === "cargo") return "这辆车载重为 0（没有货舱）";
  if (cabinKind === "passenger") return "这辆车没有乘客编制，载重也够不上独立乘客位（巴士/皮卡这类才有）";
  if (cabinKind === "activity") return "这辆车没有任何改装技能（活动仓靠改装件撑起来）";
  return "舱室条件不满足";
}

/** 进入某辆车的某个舱室（解析 + 注册关卡 + 发 action；等宿主 teleportTarget 切图） */
export async function enterSpaceCabin(vehicleId: string, cabinKind: string): Promise<{ ok: boolean; msg: string }> {
  const guard = dungeonEnterGuard();
  if (guard) return guard;
  const veh: any = getVehicleCard(vehicleId);
  if (!veh) return { ok: false, msg: `无法进入：找不到载具（${vehicleId || "无 id"}）——可能已卖出或报废` };
  const def = CABIN_DEFS.find((d) => d.kind === cabinKind);
  if (!def) return { ok: false, msg: `无法进入：舱室类型「${cabinKind || "?"}」不认识` };
  if (!def.available(veh)) {
    return { ok: false, msg: `无法进入「${veh.name || "载具"}·${def.title}」：${cabinUnavailableReason(cabinKind, veh)}` };
  }
  const save = await resolveSpaceCabin(vehicleId, veh.name || "载具", cabinKind);
  if (!save) return { ok: false, msg: `无法进入「${veh.name || "载具"}·${def.title}」：舱室空间生成或落档失败——稍后再试` };
  const stC: any = (window as any).__FS_DEBUG__?.state;
  const meC = stC?.entities?.find((e: any) => e.side === "player");
  sendTick("sys_dungeon_enter", {
    key: save.key,
    levelName: save.key,
    kind: "space",
    title: save.title,
    spec: save.spec,
    spawns: save.spawns || [],
    entrance: (save.spec as any)?.entrance || { x: 0, y: 0 },
    fromX: Number(meC?.x),
    fromY: Number(meC?.y),
  });
  return { ok: true, msg: `正在进入「${save.title}」` };
}

/** 载具卖出 / 报废 → 其空间副本一并删除（不留无主孤儿副本）。返回删除的舱室名列表。 */
export async function removeVehicleSpaces(vehicleId: string): Promise<string[]> {
  const removed = await dungeonStore.removeSpacesByVehicle(vehicleId);
  return removed;
}

/* ============================================================
   ★ 地点发现（2026-12-14，缺口③）
   ------------------------------------------------------------
   世界场所类副本（营地 / 基地 / 个人异空间 / 别墅 / 小区 / 商店 / 餐馆 / 咖啡店）
   之前只能当「一个可进的场所」，没有载体 —— 现在它们是**地点**：
   玩家走到指定路段才会自动发现，之后才出现在「系统-副本」面板里。
   清单里用 place:true + unlockSeg:<段号> 声明（单一真相在地图集清单里）。
   ============================================================ */

/**
 * 当前所在路段能发现哪些地点 → 逐个通知宿主记进 state.dungeonPlaces。
 * @param levelName 当前关卡名（convoySegN）
 */
export async function discoverPlacesForSegment(levelName: string): Promise<string[]> {
  const m = /^convoySeg(-?\d+)$/.exec(String(levelName || ""));
  if (!m) return [];
  const seg = Math.abs(Number(m[1]));
  const presets = await listPresetDungeons();
  const found: string[] = [];
  for (const p of presets) {
    if (!p.place) continue;
    // 段号条件：有段号要求就必须在这一段
    if (p.unlockSeg && p.unlockSeg !== seg) continue;
    // ★ 待补⑤：其它解锁条件（任务 / 等级 / 持有物）——宿主侧还会复核一次
    const okLevel = !p.unlockLevel || playerLevel() >= p.unlockLevel;
    const okItem = !p.unlockItem || hasItem(p.unlockItem);
    const okQuest = !p.unlockQuest || questDone(p.unlockQuest);
    if (!okLevel || !okItem || !okQuest) continue;
    const resp = await sendTickAwait("sys_dungeon_place_discover", {
      placeId: p.id, title: p.title,
      needLevel: p.unlockLevel || 0,
      needItem: p.unlockItem || "",
    });
    if (resp && !/已发现过/.test(resp) && !/不够|还没有/.test(resp)) found.push(p.title || p.id);
  }
  return found;
}

/** 玩家等级（宿主参数卡） */
function playerLevel(): number {
  const s: any = (window as any).__FS_DEBUG__?.state;
  return Math.round(Number(s?.playerCard?.level ?? 0));
}

/** 背包里有没有某物 */
function hasItem(name: string): boolean {
  const s: any = (window as any).__FS_DEBUG__?.state;
  const items = (s?.playerCard?.items || []) as any[];
  return items.some((raw: any) => String(typeof raw === "string" ? raw.split("×")[0] : (raw?.name || "")).includes(String(name)));
}

/** 任务是否已完成（任务栏那套：status=turned/done 都算完成） */
function questDone(questId: string): boolean {
  const s: any = (window as any).__FS_DEBUG__?.state;
  const q = (s?.quests || {})[questId];
  if (!q) return false;
  const st = String(q.status || "");
  return st === "turned" || st === "done";
}

/** 小工具：发**同步型** action 并等回执文本（超时返回 ""）。
 *  ★ 2026-12-19 修：以前按 pendingOps[opId] 等结果 —— 那是**受理型**（两段式）命令的通道，
 *    同步型命令的回执只走 state.response（只在推送那一瞬间存在）→ 永远等不到 → 每次
 *    都干等 8 秒超时。「地点发现」因此从不上屏（宿主其实已经记下了发现）。 */
async function sendTickAwait(action: string, params: Record<string, unknown>, timeoutMs = 8000): Promise<string> {
  // ★ 判据用 bridge 的回执序号：每条带非空 response 的推送必 +1（不依赖文案、不怕错过瞬间值）
  const seqAt = getHostResponseSeq();
  sendTick(action, { ...params });
  return new Promise<string>((resolve) => {
    const t0 = Date.now();
    const timer = window.setInterval(() => {
      if (getHostResponseSeq() > seqAt) {
        window.clearInterval(timer);
        resolve(getLastHostResponse());
        return;
      }
      if (Date.now() - t0 > timeoutMs) {
        window.clearInterval(timer);
        resolve("");
      }
    }, 60);
  });
}


/* ============================================================
   ★ 副本内容编辑（2026-12-19 用户需求）
   ------------------------------------------------------------
   ① 改物件/NPC 的**交互类型**（对话 / 拾取 / 探查）
   ② 改物件的**实体形象**
   ③ 副本编辑器：拖动物件 + 增删障碍 → 保存
   ============================================================ */

/** 交互类型显示名 */
export const INTERACT_TYPE_LABEL: Record<string, string> = {
  dialog: "💬 对话",
  loot: "🍎 拾取",
  explore: "🔍 探查",
};

/** 找到 spec.interact 里某条（按 kind 名匹配） */
function findInteractEntry(spec: any, kind: string): any {
  const list = Array.isArray(spec?.interact) ? spec.interact : [];
  return list.find((it: any) => String(it?.kind || "") === String(kind || "")) || null;
}

/**
 * 改某个交互对象的**交互类型**。
 *   · 物件（spec.interact 条目）→ 改 type，落档即生效（宿主按 spec 判行为）
 *   · NPC（design.objectives 的 explore 目标）→ 改 interactType，需要重编译地图才落点
 */
export async function updateDungeonInteractType(
  key: string,
  target: { kind: string; scope: "prop" | "npc" },
  type: string,
): Promise<{ ok: boolean; msg: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const t = String(type || "");
  if (!INTERACT_TYPE_LABEL[t]) return { ok: false, msg: `未知的交互类型：${t}` };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return { ok: false, msg: "副本档读取失败" };
  const save = loaded.save;
  const spec: any = save.spec || {};
  if (target.scope === "prop") {
    const hit = findInteractEntry(spec, target.kind);
    if (!hit) return { ok: false, msg: `没找到物件「${target.kind}」` };
    hit.type = t;
    // ★ 落档后**同步设计单**（下次重新生成地图别把类型覆盖回去）
    const d: any = spec.design;
    if (d && Array.isArray(d.interact)) {
      const di = d.interact.find((x: any) => String(x?.kind || "") === String(target.kind));
      if (di) di.type = t;
    }
  } else {
    // NPC（explore 目标）→ 写在设计单的目标条目上
    const d: any = spec.design;
    const objs = Array.isArray(d?.objectives) ? d.objectives : [];
    const hit = objs.find((o: any) => String(o?.desc || "") === String(target.kind));
    if (!hit) return { ok: false, msg: `没找到 NPC「${target.kind}」` };
    hit.interactType = t;
    // 同时在 spec 里留一份（面板回显用）
    const list = Array.isArray(spec.interact) ? spec.interact : (spec.interact = []);
    if (!list.some((x: any) => String(x?.kind || "") === String(target.kind))) {
      list.push({ kind: String(target.kind), type: t, desc: String(hit.desc || ""), fromObjective: true });
    } else {
      const e2 = list.find((x: any) => String(x?.kind || "") === String(target.kind));
      if (e2) e2.type = t;
    }
  }
  save.spec = spec;
  const res = await dungeonStore.saveDungeon(save);
  if (!res.ok) return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res as any).reason || ""))}` };
  // ★ 改类型后**必须重编译地图**：对象层（dungeon_interact_type/say/items）也带着类型，
  //   不重编译的话按钮文案/图标还是旧类型（实测：改成拾取后按钮仍显示「查看」）。
  const rg = await regenerateDungeonMap(k, { keepSeed: true, customWalls: spec.customWalls || [], removedWalls: spec.removedWalls || [] });
  if (!rg.ok) return { ok: false, msg: `类型已保存，但地图重编译失败：${rg.msg}` };
  return { ok: true, msg: `「${target.kind}」的交互类型已改成 ${INTERACT_TYPE_LABEL[t]}` };
}

/** 改物件的**实体形象**（写 spec.interact[].sprite + 设计单同步） */
export async function updateDungeonInteractSprite(
  key: string,
  kind: string,
  sprite: string,
): Promise<{ ok: boolean; msg: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return { ok: false, msg: "副本档读取失败" };
  const save = loaded.save;
  const spec: any = save.spec || {};
  const hit = findInteractEntry(spec, kind);
  if (!hit) return { ok: false, msg: `没找到物件「${kind}」` };
  hit.sprite = String(sprite || "");
  const d: any = spec.design;
  if (d && Array.isArray(d.interact)) {
    const di = d.interact.find((x: any) => String(x?.kind || "") === String(kind));
    if (di) di.sprite = String(sprite || "");
  }
  save.spec = spec;
  const res = await dungeonStore.saveDungeon(save);
  if (!res.ok) return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res as any).reason || ""))}` };
  return { ok: true, msg: sprite ? `「${kind}」形象已更新` : `「${kind}」形象已清除` };
}

/**
 * ★ 副本编辑器保存：物件落点（世界坐标）+ 自定义障碍（格坐标）
 *   → 重编译房间（保持 seed）→ 落档 → 重新注册关卡
 */
export async function saveDungeonPlacement(
  key: string,
  edit: { interactAts?: Record<string, { x: number; y: number }>; customWalls?: number[][]; removedWalls?: number[][] },
): Promise<{ ok: boolean; msg: string }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") return { ok: false, msg: "副本档读取失败" };
  const save = loaded.save;
  const spec: any = save.spec || {};
  const d: any = spec.design;
  if (!d || !d.room) return { ok: false, msg: "这个副本没有设计单，无法摆放" };

  // ① 物件落点 → spec.interact[].at（世界坐标，compose 会按它落点）
  //    ★ NPC 探查点（设计单 objectives 里的 explore 目标）→ objectives[].at
  //    ★★ NPC 判定必须排在物件前面（2026-12-19 实测）：NPC 行改过交互类型后，spec.interact 里会有它的
  //      fromObjective 回写条目 → 按「名字」先命中它 → 当成物件写了世界坐标的 at，目标本身的 at 没动
  //      → 保存后 NPC 标记纹丝不动。所以先看名字对不对得上某个 explore 目标。
  const ats = edit.interactAts || {};
  const dim = finalRoomDims(d);
  for (const [kind, at] of Object.entries(ats)) {
    const wx = Number(at?.x || 0);
    const wy = Number(at?.y || 0);
    const obj = (Array.isArray(d.objectives) ? d.objectives : [])
      .find((o: any) => String(o?.type || "") === "explore" && String(o?.desc || "") === kind);
    if (obj) {
      // ★ 设计单里存**图块坐标**（compose ⑥a 按图块读标记位置）；
      //   spec.objectives 里存**世界坐标**（宿主 dungeonToWorld 把落在 ±半宽范围内的数一律当世界坐标，
      //   口径有歧义 —— 探查判定点必须给它无歧义的世界坐标，两处各存各的口径）。
      obj.at = { x: Math.round(wx + dim.w / 2), y: Math.round(wy + dim.h / 2) };
      const so = (Array.isArray(spec.objectives) ? spec.objectives : [])
        .find((o: any) => String(o?.type || "") === "explore" && String(o?.desc || "") === kind);
      if (so) so.at = { x: wx, y: wy, r: Math.max(1, Math.round(Number(so?.at?.r) || 3)) };
      // spec.interact 里它的回写条目也带上世界坐标（只是留档一致，宿主 / compose 都不读这里的 at）
      const fo = (Array.isArray(spec.interact) ? spec.interact : [])
        .find((x: any) => x?.fromObjective && String(x?.kind || "") === kind);
      if (fo) fo.at = { x: wx, y: wy };
      continue;
    }
    const hit = findInteractEntry(spec, kind);
    if (!hit) continue;
    hit.at = { x: wx, y: wy };
    const di = Array.isArray(d.interact) ? d.interact.find((x: any) => String(x?.kind || "") === kind) : null;
    if (di) di.at = { x: wx, y: wy };
  }
  // ② 自定义障碍 + ★ 消除掉的程序墙
  const walls = (edit.customWalls || []).map((c: any) => [Math.round(Number(c?.[0])), Math.round(Number(c?.[1]))]);
  spec.customWalls = walls;
  // ★ 2026-12-20：玩家在编辑器里「消除障碍」抹掉的**程序墙**（红墙）—— 落档成
  //   spec.removedWalls → 重编译时 compose 把这些格挖掉（不画墙 / 不阻挡 / 补地面）。
  //   真因：原型切图副本的程序墙把房间切成碎块，而编辑器原本只能删玩家自加的橙墙。
  const removed = (edit.removedWalls || []).map((c: any) => [Math.round(Number(c?.[0])), Math.round(Number(c?.[1]))]);
  spec.removedWalls = removed;
  save.spec = spec;

  // ③ ★ **先落档**再重编译：regenerateDungeonMap 会**重新读档**再 compose+落档，
  //   如果 at/customWalls 还在内存里没落档，就会被它读到的旧档覆盖回去（实测 at 全丢）。
  const res0 = await dungeonStore.saveDungeon(save);
  if (!res0.ok) return { ok: false, msg: `落档失败：${dungeonSaveFailMsg(String((res0 as any).reason || ""))}` };

  // ④ 重编译（保持 seed，只改障碍与落点）
  const rg = await regenerateDungeonMap(k, { keepSeed: true, customWalls: walls, removedWalls: removed });
  if (!rg.ok) return { ok: false, msg: `摆放保存失败：${rg.msg}` };
  return { ok: true, msg: `摆放已保存（物件 ${Object.keys(ats).length} 个 / 障碍 ${walls.length} 格 / 挖墙 ${removed.length} 格）` };
}


/**
 * ★ 副本编辑器数据（2026-12-19）：读档 → 房间尺寸 / 碰撞格 / 自定义障碍 / 物件落点
 *   walls        = 程序墙（只读，红框显示）
 *   customWalls  = 玩家加的障碍（可编辑）
 *   points       = 可摆放的物件（来自 spec.interact，带当前世界坐标）
 */
export interface DungeonEditData {
  width: number;
  height: number;
  walls: number[][];
  customWalls: number[][];
  /** ★ 2026-12-20：**玩家已消除的程序墙**（格坐标）—— 编辑器里红墙被挖开的位置。
   *   这批格在 compose 阶段被挖掉（props 清 0 / blocked 清 0 / 补地面）。 */
  removedWalls: number[][];
  points: Array<{ kind: string; x: number; y: number; type: string; desc: string; scope?: "prop" | "npc" }>;
  theme: string;
  /** ★ 能不能真的保存摆放（预制副本的地图来自地图集，没有设计单 → 只能看不能摆） */
  canPlace: boolean;
  /** 不能摆的原因（给 UI 提示用） */
  placeHint: string;
}
export async function loadDungeonEditData(key: string): Promise<{ ok: boolean; msg: string; data?: DungeonEditData }> {
  const k = String(key || "");
  if (!k) return { ok: false, msg: "没有指定副本" };
  const _probe = (ph: string, extra?: any) => {
    try { (window as any).__dpeProbe = { phase: ph, key: k, ...(extra || {}) }; } catch { /* ignore */ }
  };
  _probe("load-start");
  const loaded = await dungeonStore.loadDungeon(k);
  if (loaded.status !== "ok") { _probe("load-fail", { status: loaded.status }); return { ok: false, msg: "副本档读取失败" }; }
  const save = loaded.save;
  const spec: any = save.spec || {};
  const design: any = spec.design;
  _probe("loaded", { hasDesign: !!design?.room, interact: (spec.interact || []).length, tiled: !!save.tiled });
  // ★ 预制副本没有设计单（地图来自地图集）→ 仍可**查看**房间，但摆不了（存不进去）
  const tiledW = Math.round(Number(save.tiled?.width) || 0);
  const tiledH = Math.round(Number(save.tiled?.height) || 0);
  if (!design || !design.room) {
    if (!tiledW || !tiledH) return { ok: false, msg: "这个副本没有房间数据，无法打开编辑器" };
    // ★ 宝箱不算可摆物件（同下方生成型分支的口径）
    const _chest0 = new Set(chestNamesOf(save.tiled).map((c) => c.kind));
    const _p0 = (Array.isArray(spec.interact) ? spec.interact : []).filter((it: any) => it && !it.fromObjective && !_chest0.has(String(it?.kind)));
    return {
      ok: true,
      msg: "",
      data: {
        width: tiledW, height: tiledH,
        walls: [], customWalls: [],
        points: _p0.map((it: any, idx: number) => ({ kind: String(it?.kind || "物件"), x: Number(it?.at?.x ?? (idx - _p0.length / 2) * 4), y: Number(it?.at?.y ?? 0), type: String(it?.type || ""), desc: String(it?.desc || "") })),
        theme: "",
        canPlace: false,
        placeHint: "预制副本的地图来自地图集，不能在这里摆放（只支持 AI 生成的副本）",
      },
    };
  }
  const dim = finalRoomDims(design);
  const W = dim.w;
  const H = dim.h;
  // 碰撞格：从已保存地图的 Props 层取（gid = 调色板里的墙 gid）
  const themeId = themeToTerrainId(String(design.room?.theme || "cellar"));
  _probe("terrain-start", { themeId });
  const ref2 = await readDungeonTerrain(`terrain.${themeId}.json`);
  _probe("terrain-done", { hasPal: !!ref2 });
  const pal: DungeonPalette = (ref2 && typeof ref2.palette === "object") ? ref2.palette : {};
  const gidWall = Math.round(Number(pal.wall ?? 7406)) || 7406;
  // ★ 2026-12-20：玩家已消除的程序墙（spec.removedWalls）→ 这批格**不再显示为红墙**
  const removedWalls = (Array.isArray(spec.removedWalls) ? spec.removedWalls : [])
    .map((c: any) => [Math.round(Number(c?.[0])), Math.round(Number(c?.[1]))] as number[]);
  const removedSet = new Set(removedWalls.map((c) => `${c[0]},${c[1]}`));
  const walls: number[][] = [];
  const propsLayer = (save.tiled?.layers || []).find((l: any) => l?.name === "Props");
  const pdata = Array.isArray(propsLayer?.data) ? propsLayer.data : [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const gid = Number(pdata[r * W + c] || 0);
      if (gid && gid === gidWall && !removedSet.has(`${c},${r}`)) walls.push([c, r]);
    }
  }
  // ★ 被消除的格不该同时出现在「玩家自加障碍」里（否则编辑器显示矛盾、compose 也会重复写）
  const customWalls = (Array.isArray(spec.customWalls) ? spec.customWalls : [])
    .map((c: any) => [Math.round(Number(c?.[0])), Math.round(Number(c?.[1]))] as number[])
    .filter((c) => !removedSet.has(`${c[0]},${c[1]}`));
  // ★ 只有「物件」能摆（2026-12-19 修两处）：
  //   ① 宝箱不算 —— spec.interact 里混着 chestNamesOf 补进来的「宝箱N」（action=loot），
  //      它们是地图上的 CHEST 对象（按种子落点），拖了也不会动，列出来只会误导。
  //   ② 没拖过的物件也要给**真实落点** —— 以前给一个「错开的默认位」，而保存时会把
  //      编辑器里的所有位置写回 → 只涂了一面墙、没动过的物件也全搬到默认位（实测搬家）。
  //      真实落点：存档 spawns 里的实体坐标（= 画面上它在哪）→ 没有实体就取地图热点 → 都没有才给默认位。
  const _chestNames = new Set(chestNamesOf(save.tiled).map((c) => c.kind));
  const _pts = (Array.isArray(spec.interact) ? spec.interact : []).filter((it: any) => it && !it.fromObjective && !_chestNames.has(String(it?.kind)));
  const _posByName = new Map<string, { x: number; y: number }>();
  for (const sp of (Array.isArray(save.spawns) ? save.spawns : [])) {
    if (sp && String(sp.kind || "") === "npc" && String(sp.name || "") && Number.isFinite(Number(sp.x)) && Number.isFinite(Number(sp.y))) {
      _posByName.set(String(sp.name), { x: Number(sp.x), y: Number(sp.y) });
    }
  }
  const _markByName = new Map<string, { x: number; y: number }>();   // NPC 探查标记的实际位置
  for (const layer of (Array.isArray(save.tiled?.layers) ? save.tiled.layers : [])) {
    if (layer?.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
    for (const o of layer.objects) {
      const op: Record<string, any> = Array.isArray(o?.properties)
        ? Object.fromEntries((o.properties as any[]).map((p: any) => [p.name, p.value]))
        : {};
      const nm = String(o.name || "");
      if (!nm) continue;
      // 世界坐标：Tiled 对象 y 是 1-indexed（与 mapConfig.normalizeTiledMap 同口径）
      const wx = Number(o.x) / 32 - W / 2;
      const wy = Number(o.y) / 32 - 1 - H / 2;
      if (op.dungeon_interact === true && !_posByName.has(nm)) _posByName.set(nm, { x: wx, y: wy });
      if (op.dungeon_explore === true && !_markByName.has(nm)) _markByName.set(nm, { x: wx, y: wy });
    }
  }
  const points = _pts.map((it: any, idx: number) => {
    const nm = String(it?.kind || "物件");
    const real = _posByName.get(nm);
    const hasAt = !!real;
    const defX = (3 + (idx % 4) * 4) - W / 2;
    const defY = Math.round(H / 2) - H / 2;
    return {
      kind: nm,
      x: hasAt ? real!.x : defX,
      y: hasAt ? real!.y : defY,
      moved: hasAt,
      type: String(it?.type || ""),
      desc: String(it?.desc || ""),
    };
  });
  // ★ NPC 探查点也能拖（2026-12-19）：设计单 objectives 里的 explore 目标就是副本内容面板里的「NPC 行」
  //   （如「走进九排乘客区」「读报纸架旧报」）。位置 = 目标自己的 at（**图块口径**，compose ⑥a 按图块读）
  //   → 没有就取地图上探查标记的实际位置。保存时写回 objectives[].at（见 saveDungeonPlacement）。
  for (const o of (Array.isArray(design.objectives) ? design.objectives : [])) {
    if (String(o?.type || "") !== "explore") continue;
    const nm = String(o?.desc || "");
    if (!nm || points.some((p) => p.kind === nm)) continue;       // 与某个物件同名的略过（物件优先）
    const hasAt = !!(o?.at && typeof o.at === "object" && Number.isFinite(Number(o.at.x)) && Number.isFinite(Number(o.at.y)));
    const real = hasAt
      ? { x: Number(o.at.x) - W / 2, y: Number(o.at.y) - H / 2 }     // 图块 → 世界（compose ⑥a 的落点口径）
      : _markByName.get(nm);
    points.push({
      kind: nm,
      x: real ? real.x : 0,
      y: real ? real.y : 0,
      moved: !!real,
      type: String(o?.interactType || "explore"),
      desc: nm,
      scope: "npc",
    });
  }
  return {
    ok: true,
    msg: "",
    data: {
      width: W, height: H, walls, customWalls, removedWalls, points,
      theme: String(design.room?.theme || "cellar"),
      canPlace: true,
      placeHint: "",
    },
  };
}
