/**
 * 每次 dev-host启动和打包tbg 都从 entry.ts 重新编译 entry.js
 * 末日车队插件 — 入口文件（2.5D 动作生存）
 *
 * 后端通过 PluginExecutor 动态 import 本模块，调用
 *   handle_action(action, params, state, context)
 *
 * 动作：
 *   init    -> 返回选人阶段状态（roles / playerCard 由后端注入 ctx）
 *   start   -> params { participants, spectators, enemies } 开局
 *   tick    -> params { input:{ dx, dy, moveTo, attack } } 实时推进一帧
 *   skill   -> params { index } 释放技能（取用户参数卡技能）
 *   item    -> params { index } 使用物品格
 *   page    -> params { kind: "skill"|"item", delta } 翻页
 *   sys     -> 打开系统面板（上报关卡列表 / 当前地图，初始化商城）
 *   sys_sell / sys_use_item / sys_sort / sys_ring_move
 *           -> 背包卖出 / 使用 / 排序 / 纳戒存取（与用户动态参数卡同步）
 *   sys_shop_refresh / sys_shop_buy -> 商城刷新 / 购买（消耗货币）
 *   sys_party / sys_teleport / sys_travel -> 组队跟随 / 传送角色 / 大地图传送
 *   sys_chat -> 对话功能：调用角色发言器 agent，台词同步到 Toonflow-game-web 聊天框
 *   exit    -> 主动退出，产出 result（奖励汇总）
 */

/** ★ 插件自带 agent 提示词（2026-10-20：宿主 src/agents/plugins.prompts.ts 已删除，
 *  插件自己的 agent 提示词写在插件里，不污染宿主）。编译走 esbuild --bundle 模式，
 *  这些 import 会被内联进单文件 entry.js，不产生运行时外部依赖。 */
import {
  PROMPT_FIELD_SURVIVAL_AI_BRAIN,
  PROMPT_FIELD_SURVIVAL_ALCHEMY_PILL,
  PROMPT_FIELD_SURVIVAL_FORGE_ITEM,
  PROMPT_FIELD_SURVIVAL_ITEM_UPGRADE,
  PROMPT_FIELD_SURVIVAL_MAP_GENER,
  PROMPT_FIELD_SURVIVAL_QUEST_GENER,
  PROMPT_FIELD_SURVIVAL_SHOP_GENER,
  PROMPT_FIELD_SURVIVAL_SPRITE_GENER,
  PROMPT_FIELD_SURVIVAL_PROP_GENER,
  PROMPT_SPRITE_CHROMA_BG,
  PROMPT_SPRITE_CHROMA_PROMPT,
  inferSpriteKind,
  PROMPT_FIELD_SURVIVAL_TRADE_GIFT_IN,
  PROMPT_FIELD_SURVIVAL_TRADE_GIFT_OUT,
  PROMPT_CONVOY_SEG_IMG,
  PROMPT_CONVOY_TERRAIN,
  PROMPT_CONVOY_DUNGEON,
  PROMPT_CONVOY_DUNGEON_LITE,
  PROMPT_CONVOY_DUNGEON_DICE,
  PROMPT_CONVOY_DUNGEON_TALK,
  PROMPT_CONVOY_SPACE_INVITE,
  PROMPT_CONVOY_ROADSECTION_INFO,
  PROMPT_CONVOY_VEHICLE_BLUEPRINT,
  PROMPT_CONVOY_VEHICLE_CONSENT,
  PROMPT_CONVOY_VEHICLE_IMAGE,
  PROMPT_CONVOY_PROTO_IMG,
  PROMPT_CONVOY_DUNGEON_PROTO_IMG,
  PROMPT_CONVOY_VEHICLE_BLUEPRINT_POOL,
  getAgentSystemPrompt,
} from "./src/agents/plugins.prompts";
/** ★ 2026-11-22：群聊编排器（插件业务：提示词/编排规则/输出校验都在插件仓） */
import { runGroupOrchestrator, speakAsCharacter, narratePlotLine } from "./src/agents/groupOrchestrator";
import { runFreshEntitiesAI, generateFreshSpriteAI } from "./src/agents/freshAgents";
import { pluginAgentRun } from "./src/agents/pluginAgentClient";
// ★ convoy_* 玩法层后端镜像（M1/M4/M5）：与 entry.py convoy_* action 同参同构的 TS 实现。
//   此前 --conn 真宿主侧没有 convoy_* 处理器，前端发的 convoy_init/assemble/drive 全部
//   落 default 被丢弃 → 车队永不编队（MemberPanel「尚未编队」）、路段恒 #0「尚未出发」。
import { handleConvoyMock } from "./vue/src/convoy/convoyMock";
// ★ M2（2026-12-06）：设计单编译器单源（与游戏前端 / 编辑器桥执行同一文件）
import { alignBeats, compose, validateBlueprint, repairBlueprint } from "./vue/src/convoy/terrainCompose";
import { allowedGids, composeLayers, type Palette } from "./vue/src/convoy/terrainMaterials";

interface PluginGameContext {
  pluginId: string;
  pluginDir: string;
  manifest: any;
  userId?: number;
  sessionId?: string;
  roles?: Array<Record<string, unknown>>;
  playerCard?: Record<string, unknown>;
  /** ★ v6：当前世界身份（故事绑定视觉地图模板；tick.ts / MiniGameController 注入） */
  worldId?: number;
  worldName?: string;
  /** ★ 2026-11-22：故事全局背景（群聊编排器对齐宿主故事模式） */
  globalBackground?: string;
  /** ★ 2026-11-23：故事动态背景（记忆摘要，"最近发生了什么"） */
  dynamicGlobalBackground?: string;
  /** ★ 2026-11-22：常驻世界书条目摘要（群聊编排器故事入参） */
  worldBookDigest?: string;
  /** 后端插件 API（toonflowTsApi）：pluginData（t_plugin_session_data）+ agent */
  tsApi?: {
    pluginData: {
      get(dataKey: string): Promise<any>;
      /** ★ v6：读 sessionId="all" 的故事模板（CLI -u 按 story 播种）；旧后端无此方法时不可用 */
      getTemplate?(dataKey: string): Promise<any>;
      set(dataKey: string, value: unknown): Promise<void>;
      list(): Promise<string[]>;
      remove(dataKey: string): Promise<void>;
    };
    agent: {
      run(
        agentName: string,
        input: Record<string, unknown>,
        /** ★ 2026-11-22：模型配置 key 透传（群聊编排器用 storyOrchestratorModel） */
        aiConfigKey?: string,
      ): Promise<{ ok: boolean; output?: Record<string, any>; error?: string }>;
    };
  };
}

/* ============================================================
   地图 / 比例尺 / 土块 / Chunk 常量（对齐 25d_ai_game 风格）
   ============================================================

   25d_ai_game (Godot 3D) 的关键参数：
     ground_size = 300.0 (m), ground_height = 5.0 (m)
     block_size  = 0.5 (m, 0.5m 立方体)
     chunk_size  = 32 blocks = 16 m/chunk

   toonflow-field-survival 改造后：
     ground_size = 3000 (m)              ← 整体可玩区扩 10×
     ground_height= 100 (m)（暂未对顶视图生效，预留挖地）
     block_size  = 0.5 (m)               ← 单方块
     chunk_size  = 32 blocks = 16 m/chunk
     scale_meter = 1.0 (默认 1 米 = 1 单位)

   内部坐标系：
     WORLD = {w: 3000, h: 3000} 单位：米。
     所有角色 / 装饰物 / 宝箱 / 血瓶 / 怪物的 x/y 现在都是「米」。
     前端 canvas 通过 scale_meter * zoom 把米 → 屏幕像素绘制。
*/

const TERRAIN_BLOCK_SIZE_M = 0.5;       // 单个土块 0.5 m
const CHUNK_SIZE_BLOCKS = 32;            // 每个 chunk 32 块
const CHUNK_SIZE_M = CHUNK_SIZE_BLOCKS * TERRAIN_BLOCK_SIZE_M; // 16 m
const TERRAIN_GROUND_SIZE_M = 3000;      // 总地面 3000 m × 3000 m
const TERRAIN_GROUND_HEIGHT_M = 100;     // 地下 100 m（预留）
const TERRAIN_SCALE_METER = 1.0;         // 1 米 = 1 单位（与 chunk 16m 对齐）

/** map-gener agent 产出的地图数据（sanitize 后的结构） */
interface MapData {
  theme: string;
  narration: string;
  zones: Array<{ name: string; x: number; y: number; r: number; kind: string; desc: string }>;
  enemy_archetypes: Array<{
    id: string; name: string; lv: number; hp: number; atk: number; def: number;
    speed: number; bounty: { exp: number; money: number }; color: string;
  }>;
  chests: Array<{ x: number; y: number; tier: number; loot: { exp: number; money: number; item: string } }>;
  potions: Array<{ x: number; y: number; heal: number }>;
  waves: Array<{ archetype: string; count: number; interval: number }>;
  notes: string;
}

/** 保底地图（ctx.tsApi / agent 不可用时）——坐标全部以「米」为单位 */
function fallbackMap(): MapData {
  // 玩家出生 (1500, 1500) = 地图中心
  return {
    theme: "野外·清晨",
    narration: "薄雾笼罩着这片荒野，远处传来低沉的嘶吼。收拢心神，活下去。",
    zones: [
      { name: "营地", x: 1500, y: 1500, r: 200, kind: "safe",   desc: "相对开阔的临时营地" },
      { name: "荒地", x: 2100, y: 1900, r: 260, kind: "danger", desc: "视野开阔的危险荒地" },
      { name: "废墟", x:  800, y: 1000, r: 220, kind: "loot",   desc: "可能残留物资的废墟" },
    ],
    enemy_archetypes: [
      { id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" },
    ],
    chests: [
      { x:  800, y: 1000, tier: 1, loot: { exp: 15, money: 12, item: "干粮"   } },
      { x: 2200, y:  900, tier: 2, loot: { exp: 20, money: 18, item: "急救包" } },
      { x: 1700, y: 2400, tier: 1, loot: { exp: 12, money:  9, item: "工具卷" } },
    ],
    potions: [
      { x:  600, y: 1800, heal: 40 },
      { x: 1900, y:  900, heal: 40 },
      { x: 2400, y: 2300, heal: 40 },
    ],
    waves: [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: `fallback map（agent 不可用）- 世界 ${TERRAIN_GROUND_SIZE_M}m，块 ${TERRAIN_BLOCK_SIZE_M}m，chunk ${CHUNK_SIZE_M}m`,
  };
}

/** 从故事动态数据拼 storyDigest（喂给 map-gener agent） */
function buildStoryDigest(ctx?: PluginGameContext): string {
  const parts: string[] = [];
  const card = (ctx?.playerCard || {}) as Record<string, any>;
  const roles = Array.isArray(ctx?.roles) ? ctx!.roles! : [];
  const roleLines = roles.slice(0, 12).map((r) => {
    const rr = (r || {}) as Record<string, any>;
    const skills = Array.isArray(rr.skills) ? rr.skills.map(String).slice(0, 4).join("/") : "";
    return `- ${String(rr.name || rr.id || "?")}（${String(rr.roleType || "?")}）lv${Number(rr.level || 1)} hp${Number(rr.hp || 100)}${skills ? " 技能:" + skills : ""}`;
  });
  parts.push("[参战/候选角色]\n" + (roleLines.join("\n") || "（无）"));
  const playerName = String(card.name || "");
  const cardSkills = Array.isArray(card.skills) ? card.skills.map((s: any) => String(typeof s === "string" ? s : s?.name)).filter(Boolean) : [];
  const cardItems = Array.isArray(card.items) ? card.items.map((s: any) => String(typeof s === "string" ? s : s?.name)).filter(Boolean) : [];
  parts.push(
    `[用户参数卡]\n名称:${playerName || "（无名）"} lv${Number(card.level || 1)} hp${Number(card.hp || 100)} 金钱${Number(card.money || 0)} 经验${Number(card.exp || 0)}\n技能:${cardSkills.slice(0, 8).join("/") || "（无）"}\n物品:${cardItems.slice(0, 12).join("/") || "（无）"}`
  );
  return parts.join("\n\n");
}

/**
 * 生成/维护地图数据：
 *  1) ctx.tsApi 可用 → 调 field-survival-map-gener agent（故事动态数据 → 地图 JSON），
 *     结果 sanitize 后存 t_plugin_session_data.map_data；
 *  2) 不可用/失败 → 保底地图（也存 map_data，保证可玩）。
 * 地图数据不进 plugin_state（plugin_state 每帧全量写回，地图只在开局/维护时写）。
 */
/** ★ fix③：宿主 agent 超时上限——/plugin/tick(action=start) 不能被地图生成无限期挂住，
 *  超时即抛错走 fallback 分支，保证 web 端「开始游戏」一定有响应。 */
const MAP_AGENT_TIMEOUT_MS = 12000;

/** 给 Promise 加超时（宿主 agent 卡死时的兜底） */
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    p.finally(() => { if (timer) clearTimeout(timer as any); }),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(msg)), ms);
    }),
  ]);
}

async function ensureMapData(ctx?: PluginGameContext): Promise<MapData> {
  const tsApi = ctx?.tsApi;
  if (!tsApi?.agent?.run || !tsApi?.pluginData?.set) return fallbackMap();
  // ★ fix③：本会话已有可用地图 → 直接复用（start 立即返回，不再每次开局都等 LLM）
  try {
    const stored = await tsApi.pluginData.get("map_data");
    if (stored && Array.isArray((stored as any).enemy_archetypes) && (stored as any).enemy_archetypes.length) {
      return stored as MapData;
    }
  } catch { /* 读取失败 → 继续走生成 */ }
  try {
    const r = await withTimeout(
      pluginAgentRun(tsApi as any, "field-survival-map-gener", {
        storyDigest: buildStoryDigest(ctx),
        systemPrompt: PROMPT_FIELD_SURVIVAL_MAP_GENER,
      }),
      MAP_AGENT_TIMEOUT_MS,
      `map agent 超时（>${MAP_AGENT_TIMEOUT_MS}ms）`,
    );
    const map = (r?.output || fallbackMap()) as MapData;
    if (!Array.isArray(map.enemy_archetypes) || !map.enemy_archetypes.length) {
      (map as any).enemy_archetypes = fallbackMap().enemy_archetypes;
    }
    await tsApi.pluginData.set("map_data", map);
    return map;
  } catch {
    const map = fallbackMap();
    try { await tsApi.pluginData.set("map_data", map); } catch { /* ignore */ }
    return map;
  }
}

/**
 * ★ v6 故事绑定视觉地图模板注入（2026-10-13）：
 *   插件原来把视觉 Tiled 世界（mulberryTown.json 等）安装时烘焙进 ui/maps/，
 *   所有故事/用户共用同一份。本函数把「按当前故事」纠正过来：
 *     1. 取 context.worldName（tick.ts / MiniGameController v6 注入的当前世界名）；
 *     2. 读模板 getTemplate("map_visual:<worldName>")（CLI -u 写在 sessionId="all"），
 *        回退旧 key "map_data:<worldName>"（用户历史上传的模板）；
 *     3. 原样写进本会话 map_visual → 前端 storyMap.loadStoryMapBundle 消费，
 *        loadLevelByName/loadMapConfig/loadStartLevelName 优先渲染这套世界；
 *     4. 本会话已有 map_visual（手动上传过 / 上次已注入）→ 跳过，绝不覆盖用户上传。
 *   无 worldName / 无模板 / 后端无 getTemplate → 静默跳过（回退 ui/maps，零回归）。
 */
async function ensureStoryVisualMap(context?: PluginGameContext, s?: FieldSurvivalState): Promise<any | null> {
  const D = (msg: string, extra?: any) =>
    console.log("[map-diag] " + msg, JSON.stringify(extra ?? {}));
  const who = {
    pluginId: (context as any)?.pluginId,
    userId: (context as any)?.userId,
    sessionId: (context as any)?.sessionId,
    worldId: (context as any)?.worldId,
    worldName: (context as any)?.worldName,
  };
  try {
    const worldName = str((context as any)?.worldName, "");
     console.log("[map-diag] enter ensureStoryVisualMap");
    D("enter ensureStoryVisualMap", who);
    if (!worldName) { D("SKIP: worldName 为空 → 走 ui/maps 通用回退", who); return null; }
    const api = (context as any)?.tsApi?.pluginData;
    if (!api || typeof api.get !== "function" || typeof api.set !== "function") {
      D("SKIP: tsApi.pluginData 不可用", who); return null;
    }
    if (typeof api.getTemplate !== "function") {
      console.log("[map-diag] SKIP: getTemplate 不存在（旧后端）");
      D("SKIP: getTemplate 不存在（旧后端）", who); return null;
    }
    let existing: any = null;
    let getErr = "";
    try {
      existing = await api.get("map_visual");
    } catch (e: any) { getErr = String(e?.message || e); }
    D("会话 map_visual 读取结果", {
      ...who,
      hit: !!(existing && (existing.files || existing.format === "tbg")),
      shape: existing ? (existing.format === "tbg" ? "tbg" : (existing.files ? "files" : "unknown")) : "null",
      fileNames: existing?.files ? Object.keys(existing.files).slice(0, 12) : undefined,
      err: getErr || undefined,
    });
    if (existing && (existing.files || existing.format === "tbg")) return existing;
    const keys = ["map_visual:" + worldName, "map_data:" + worldName];
    for (const k of keys) {
      let tpl: any = null;
      let err = "";
      try {
        tpl = await api.getTemplate(k);
      } catch (e: any) { err = String(e?.message || e); }
      D("故事模板查询 " + k, {
        ...who,
        hit: !!(tpl && (tpl.format === "tbg" || tpl.files)),
        format: tpl?.format,
        fileNames: tpl?.files ? Object.keys(tpl.files).slice(0, 12) : undefined,
        err: err || undefined,
      });
      if (tpl && (tpl.format === "tbg" || tpl.files)) {
        await api.set("map_visual", tpl);
        if (s) (s as any).mapVisualFrom = k;
        console.log("[field-survival] 故事视觉地图模板已注入会话 map_visual：" + k);
        D("INJECTED: 模板已写入本会话 map_visual", { ...who, from: k });
        return tpl;
      }
    }
    D("MISS: 所有候选模板均未命中 → 走 ui/maps 通用回退", who);
  } catch (e: any) { D("ERROR: " + String(e?.message || e), who); }
  return null;
}

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

interface Entity {
  id: string;
  name: string;
  /** 阵营：player=用户 / ally=友方角色 / enemy=敌对角色 / spectator=观战 */
  side: "player" | "ally" | "enemy" | "spectator";
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  atk: number;
  level: number;
  /** ★ game.md 等级系统：蓝量（满蓝 = 100 + 等级*10 + 道具/技能加成） */
  mp?: number;  maxMp?: number;
  /** ★ game.md 等级系统：当前经验 / 下级所需经验（= 当前等级*100），玩家实体上同步 */
  exp?: number;
  expToNext?: number;
  /** ★ game.md 等级系统：防御（1 + 等级*10 + 道具/技能加成） */
  def?: number;
  avatarPath?: string;
  /** ★ 自定义立绘：data:URL（角色面板→实体形象→AI生成/上传）。优先于 tileset 渲染 */
  customSprite?: { image: string; prompt?: string; refCount?: number; source?: "ai" | "upload"; createdAt?: number } | null;
  facing: number;
  cooldown: number;
  alive: boolean;
  /** 巢点/生成点（野怪 AI 归位用），宿主实体统一挂在字段上 */
  homeX?: number;
  homeY?: number;
  /** ★ v4：敌人 AI 状态 idle | chase | return | npc（前端读它画仇恨感叹号） */
  aiState?: string;
  /** ★ V2（2026-11-13）：头顶状态徽章（宿主权威，前端只读渲染）
   *  · hurt  = 被打（血滴 + 圆圈，颜色按受击方阵营）
   *  · buff  = 增益生效中（绿色血滴 + 圆圈）
   *  同 kind 只保留一枚 → 「最新图样」天然成立 */
  headBadges?: HeadBadge[];
  /** ★ V2：生效中的 buff 名称列表（AI sensor 读；此前只 push 不删，现由 buffUntilTick 驱动过期） */
  buffs?: string[];
  /** ★ V2：buff 到期 tick（旧字段，tickUntil 型在挂机档 1Hz 会拖长 10 倍 → 已被 buffUntilMs 取代，保留兼容旧存档） */
  buffUntilTick?: number;
  /** ★ V2 验收修复（2026-11-14）：buff 到期**真实时间戳**（Date.now 基准）——
   *  tickUntil 型在挂机档 1Hz 下 300 tick = 5 分钟「一直存在不消失」；ms 型对 tick 频率免疫 */
  buffUntilMs?: number;
  /** ★ V2：当前 buff 名（过期时用于从 buffs 列表移除） */
  buffName?: string;
}

/* ============================================================
   ★ V2（2026-11-13）头顶状态徽章 + 攻击范围指示
   ------------------------------------------------------------
   设计文档：md/curr_design/toonflow-field-survival/技能特效设计/V2/技能特效设计V2.md

   铁律：徽章的**内容**（有没有、什么颜色、什么图标、兜底什么字）全部由宿主决定，
   前端只做「把宿主给的东西画出来」——与 v3 网络通信「状态必须是同一份」同一条纪律。
   ============================================================ */

/** ★ V2 头顶状态徽章 */
export interface HeadBadge {
  /** hurt=被打 / buff=增益生效中 */
  kind: "hurt" | "buff";
  /** 徽章主色：玩家受击=粉红 / 敌怪受击=红 / buff=绿 */
  color: string;
  /** 法术图标相对路径（相对 ui/，如 images/spells/fire/fireball.png）；缺省=用 label 兜底 */
  icon?: string;
  /** 图标兜底文字：hurt 缺省 "伤"、buff 缺省 "buff" */
  label?: string;
  /** 产生时刻（tick） */
  bornTick: number;
  /** 到期时刻（tick）；缺省=不自动过期 */
  expireTick?: number;
}

/** ★ V2 颜色常量（唯一真源） */
const HURT_PLAYER_COLOR = "#ff8fc8";   // 玩家受击（粉红）
const HURT_ENEMY_COLOR = "#ff4d4d";    // 敌怪受击（红）
const BUFF_COLOR = "#5fe57a";          // buff 生效中（绿）
const AGGRO_COLOR = "#ff3b3b";         // 仇恨感叹号（红）
const HURT_LABEL = "伤";               // 圆圈内文字兜底（受击）
const BUFF_LABEL = "buff";             // 圆圈内文字兜底（增益）
/** ★ V2：hurt 徽章存活时长（tick）= 1.5 秒 */
const HURT_BADGE_TICKS = 15;
/** ★ V2：buff 默认时长（tick）= 30 秒 @10Hz（旧基准，仅用于折算徽章 expireTick） */
const BUFF_DURATION_TICKS = 300;
/** ★ V2 验收修复（2026-11-14）：buff 默认时长 = **30 秒真实时间** ——
 *  旧 buffUntilTick 是 tickUntil 型，挂机档 3 秒无输入掉 1Hz 后 300 tick = 5 分钟，
 *  用户实测「加完 buff 后 buff 技能图样一直存在不消失」。改 buffUntilMs 后对 tick 频率免疫 */
const BUFF_DURATION_MS = 30000;

/** ★ V2：写/替换头顶徽章（同 kind 只留一枚 → 「最新图样」天然成立） */
function setHeadBadge(s: FieldSurvivalState, ent: Entity | undefined, badge: HeadBadge): void {
  if (!ent) return;
  const list = Array.isArray(ent.headBadges) ? ent.headBadges.slice() : [];
  const idx = list.findIndex((b) => b.kind === badge.kind);
  if (idx >= 0) list[idx] = badge;
  else list.push(badge);
  // 上限：每实体最多 2 枚（hurt + buff 各一）
  ent.headBadges = list.slice(-2);
}

/** ★ V2：清除指定 kind 的头顶徽章 */
function clearHeadBadge(s: FieldSurvivalState, ent: Entity | undefined, kind: "hurt" | "buff"): void {
  if (!ent || !Array.isArray(ent.headBadges)) return;
  ent.headBadges = ent.headBadges.filter((b) => b.kind !== kind);
}

/**
 * ★ V2（2026-11-13）：施加 buff —— 写 buffs 列表 + 写头顶绿色徽章 + 设置到期 tick。
 *
 * 为什么需要 applyBuff（而不是各处直接 push）：
 *   现状 `entry.ts` 里只有 AI 分支会 `ent.buffs.push(sk.name)`，**玩家自己的 buff 技能
 *   压根不入 buffs**，而且**只 push 永不删** → 「buff 生效期间」无法界定，徽章会永挂。
 *   统一走这里后： buffs 列表、头顶徽章、到期 tick 三者始终同源。
 */
function applyBuff(s: FieldSurvivalState, ent: Entity | undefined,
                   opts: { name: string; icon?: string; durationTicks?: number; durationMs?: number }): void {
  if (!ent || !opts?.name) return;
  // ★ 验收修复（2026-11-14）：主计时改**真实时间戳** buffUntilMs —— tickUntil 型
  //   （buffUntilTick）在挂机档 1Hz 下 300 tick = 5 分钟（用户实测「一直存在不消失」）。
  //   durationMs 缺省 30s；旧 durationTicks 参数保留兼容（调用方给 ticks 时按 100ms/tick 折 ms）。
  const durMs = opts.durationMs != null
    ? Math.max(1000, Math.round(opts.durationMs))
    : opts.durationTicks != null
      ? Math.max(1000, Math.round(opts.durationTicks * TICK_MS_MS))
      : BUFF_DURATION_MS;
  // 徽章 expireTick 按「最后一次 tick 的真实节奏」折算，仅作前端渐隐参考；主清理由 buffUntilMs 驱动
  const dms = Math.max(TICK_MS_MS, Math.round(num((s as any)._tickDeltaMs, TICK_MS_MS)));
  const durTicks = Math.max(1, Math.round(durMs / dms));
  const list = Array.isArray(ent.buffs) ? ent.buffs.slice() : [];
  if (!list.includes(opts.name)) list.push(opts.name);
  ent.buffs = list;
  ent.buffName = opts.name;
  ent.buffUntilTick = s.tick + durTicks;   // 旧字段同步写（兼容外部读取）
  ent.buffUntilMs = Date.now() + durMs;
  setHeadBadge(s, ent, {
    kind: "buff",
    color: BUFF_COLOR,
    icon: opts.icon || undefined,
    label: BUFF_LABEL,
    bornTick: s.tick,
    expireTick: s.tick + durTicks,
  });
}

/* ============================================================
   ★ V2（2026-11-13）攻击形状 + 攻击范围指示区
   ------------------------------------------------------------
   V1：所有范围攻击都是**圆形**（判定 `dist < attackRangeOf(技能)`）。
   V2：新增**朝向攻击类型**（cone）—— 只攻击面前的敌人。
        施放瞬间在地面画出与判定范围**完全一致**的粉红色半透明指示区：
          circle → 粉红圆形；cone → 粉红扇形（默认 60°）。

   ★ 铁律：指示区与命中判定**共用同一组常量 + 同一个判定函数**
     → 不会出现「看到扇形却打到了扇形外的怪」（比没有指示更糟）。
   ============================================================ */

/** ★ V2 攻击形状：circle=圆形范围（V1 行为）/ cone=朝向扇形（V2 新增） */
export type AttackShape = "circle" | "cone";

/** ★ V2 攻击范围指示区（一次性，挂在施放点，不跟随实体） */
export interface RangeIndicator {
  id: string;
  shape: AttackShape;
  /** 施放者位置（世界米） */
  x: number;
  y: number;
  /** 作用半径（米）—— circle 用作半径，cone 用作扇形半径 */
  radius: number;
  /** 朝向（角度制 0=右 90=下 180=左 270=上）—— cone 用 */
  facing: number;
  /** 扇形半角（度）—— cone 用 */
  halfAngleDeg: number;
  /** 剩余生命（tick） */
  life: number;
  total: number;
}

/** ★ V2：扇形半角（度）= 总 60°。与前端朝向光锥 ±30°（App.vue drawFacingCone）一致 */
const CONE_HALF_ANGLE_DEG = 30;
/** ★ V2：指示区存活时长（tick）= 1.2 秒 */
const RANGE_INDICATOR_TICKS = 12;

/** ★ V2：角度差（度），归一到 [-180, 180] */
function angleDiffDeg(a: number, b: number): number {
  return (((a - b) % 360) + 540) % 360 - 180;
}

/**
 * ★ V2：攻击形状命中判定（**唯一真源**：指示区与判定共用）
 *   circle → 半径内全部命中（V1 行为，向下兼容）
 *   cone   → 半径内 **且** 在朝向 ±halfAngleDeg 内命中
 * @param shape 攻击形状
 * @param fx,fy 施放者坐标（米）
 * @param facing 施放者朝向（角度制：0=右 90=下 180=左 270=上）
 * @param halfAngleDeg 扇形半角（度）
 * @param tx,ty 目标坐标（米）
 * @param radius 作用半径（米）
 */
function inAttackRange(
  shape: AttackShape, fx: number, fy: number, facing: number,
  halfAngleDeg: number, tx: number, ty: number, radius: number,
): boolean {
  const dx = tx - fx, dy = ty - fy;
  const d = Math.hypot(dx, dy);
  if (d > radius) return false;
  if (shape !== "cone") return true;
  // 目标与施放者几乎重合 → 距离已通过，方向无意义 → 命中
  if (d < 0.0001) return true;
  const targetAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return Math.abs(angleDiffDeg(targetAngle, facing)) <= halfAngleDeg;
}

/**
 * ★ V2：解析 cone 技能的实际朝向。
 *   优先级：
 *     1) 客户端上报的实时位姿 params.player.facing（玩家手动朝向，最符合直觉）
 *     2) 有明确目标时用「施放者→目标」方向
 *     3) 兜底用实体自身的 facing
 */
function resolveCastFacing(
  params: any, castRef: { x: number; y: number }, fallbackFacing: number,
  target?: { x: number; y: number } | null,
): number {
  // ★ 2026-11-14 R5 验收修正：**扇形方向严格 = 玩家朝向**，不做自动索敌转向 ——
  //   上一版把「最近敌人/点击点」当瞄准点导致扇形被拽离朝向（用户实测 fail：
  //   「怀疑做了自动索敌，不需要，要方向一致」）。target 参数保留但调用方一律传 null。
  //   客户端 facing 已改八方向 snap（斜向移动 = 45°/135° 等）。
  const poseFacing = num(params?.player?.facing, NaN);
  if (Number.isFinite(poseFacing)) return poseFacing;
  if (target) {
    const dx = target.x - castRef.x, dy = target.y - castRef.y;
    if (Math.hypot(dx, dy) > 0.01) return (Math.atan2(dy, dx) * 180) / Math.PI;
  }
  return fallbackFacing;
}

/** ★ V2：读技能/物品的攻击形状（缺省 circle —— V1 行为，向下兼容） */
function attackShapeOf(src: any): AttackShape {
  return String(src?.attack_shape || "") === "cone" ? "cone" : "circle";
}

/**
 * ★ V2：生成攻击范围指示区。
 *   ⚠️ radius 必须与命中判定用的是**同一个值**，否则指示区与判定不一致。
 *   ★ V2_2（2026-11-13）改造2：icon = 该技能/物品的属性法术图标，
 *     前端在指示区范围内画 1..N 个半透明漂浮图标模仿粒子特效。
 */
function pushRangeIndicator(
  s: FieldSurvivalState,
  opts: { shape: AttackShape; x: number; y: number; radius: number;
          facing: number; halfAngleDeg: number; lifeTicks?: number; icon?: string },
): void {
  if (!Array.isArray((s as any).rangeIndicators)) (s as any).rangeIndicators = [];
  const life = Math.max(1, Math.round(opts.lifeTicks ?? RANGE_INDICATOR_TICKS));
  (s as any).rangeIndicators.push({
    id: `ri_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    shape: opts.shape, x: opts.x, y: opts.y, radius: opts.radius,
    facing: opts.facing, halfAngleDeg: opts.halfAngleDeg,
    icon: opts.icon || undefined,
    life, total: life,
    // ★ 2026-12-13 绝对到期时间（毫秒）：回收判定不再依赖 tick 推进
    expireAt: Date.now() + life * TICK_MS_MS,
  });
  // 上限 8 个（连点也不会刷屏）
  if ((s as any).rangeIndicators.length > 8) {
    (s as any).rangeIndicators = (s as any).rangeIndicators.slice(-8);
  }
}

/* ── ★ 任务板系统（spec：events/任务事件/任务板.事件.md + 任务参考.list.md）────────
   数据契约见 workshops/.../赦夜人冥夜走廊-第二季/events/任务事件/任务参考.list.md
   任务定义 questBoard 可由三种来源下发：
     · CLI 上传故事包 → pluginData["quest_defs"]
     · 宿主/事件脚本 → action sys_quest_pool
     · AI 生成      → action sys_quest_generate（task-speaker-agent）
   进度 s.quests 只在宿主侧权威，随 sys_state 持久化。
   ────────────────────────────────────────────────────────── */
export interface QuestObjective {
  kind: "kill" | "gather" | "arrive" | "talk" | "explore";
  /** kill=野怪名（包含匹配）/ gather=物品名 / talk·explore=NPC 名或 zone 名 */
  target?: string;
  count?: number;
  /** arrive/explore 的目标地图（前端关卡名） */
  map?: string;
  /** ★ 原始地图写法（quests.json 里的 slug，如 mulberryDungeon1）。
   *  map 会被 normQuestMap 归一成运行时显示名（"Mulberry Dungeon"），但前端 switchLevel /
   *  sys_travel 认的是关卡 key（slug）——跨图寻路必须用这个原始值，否则传送目标不存在。 */
  mapRaw?: string;
  x?: number;
  y?: number;
  radius?: number;
  /** true = 必须玩家点「到达/交付」按钮（护送·送达） */
  confirm?: boolean;
  uid?: string;
}
export interface QuestDef {
  id: string;
  title: string;
  type: "kill" | "gather" | "escort" | "deliver" | "explore" | "talk";
  giver?: string;
  map?: string;
  desc?: string;
  level?: number;
  objectives: QuestObjective[];
  reward?: { exp?: number; money?: number; items?: Array<{ name: string; count: number }> };
  repeat?: boolean;
  /** 限时（tick，1 tick = 100ms）；0/缺省 = 不限时 */
  timeLimitTicks?: number;
  turnInMap?: string;
  /** 护送/送达：接取时生成的跟随货物 */
  cargo?: { name?: string; hp?: number; gid?: number };
  /** 交付时从背包扣除的物品；缺省按 objectives 里 gather 目标同名扣 */
  consume?: Array<{ name: string; count: number }>;
  /** 完成时写的玩家 flag（供事件系统 flag_check 用） */
  flags?: { accept?: string; done?: string };
  /** AI 生成时的来源标记 */
  from?: string;
}
export interface QuestProgress {
  id: string;
  status: "active" | "done" | "turned" | "failed";
  kill?: Record<string, number>;
  gather?: Record<string, number>;
  arrived?: boolean;
  talked?: Record<string, number>;
  cargoId?: string;
  acceptedTick?: number;
  acceptedMap?: string;
  turnedTick?: number;
  /** 失败原因：timeout=限时超时；cargo=护送货物被打掉（缺省=货物） */
  failReason?: "timeout" | "cargo";
}

interface Chest { id: string; x: number; y: number; opened: boolean; tier?: number; loot?: Record<string, any>;
  /** ★ 击杀掉落宝箱的落地 tick：用于开启保护期（先让玩家看见宝箱，再允许走近开启） */
  bornTick?: number; }
interface Potion { id: string; x: number; y: number; heal: number; }
interface SkillSlot { name: string; power: number; cost: number; cd: number; cdLeft: number;
  type?: "atk" | "heal" | "buff"; range?: "melee" | "ranged"; lv?: number; buff_type?: string; effects_type?: string;
  /** ★ V2（2026-11-13）：攻击形状 circle=圆形范围（V1 行为）/ cone=朝向扇形（只打面前） */
  attack_shape?: AttackShape;
  /** ★ 快捷栏占位空格（补齐到 4 的整数倍用）：前端置灰、点击无效 */
  empty?: boolean; }
interface ItemSlot { name: string; count: number; heal: number; kind?: string;
  /** ★ 快捷栏占位空格（补齐到 4 的整数倍用）：前端置灰、点击无效 */
  empty?: boolean;
  /** ★ P2 属性特效（来自 itemMeta，按物品名索引）：前端用它给物品按钮铺法术图标背景 */
  effects_type?: string; }
/** ★ 实体形象图库条目（AI 生成 / 上传参考图后生成） */
interface SpriteEntry {
  /** 图库条目 id（sp_<tick>_<rand>） */
  id: string;
  /** 形象图：data:URL / http(s) URL / 站内绝对路径 */
  image: string;
  /** 生成提示词（上传来源为空串） */
  prompt: string;
  /** 参考图张数（仅记录数量，不存大图） */
  refCount?: number;
  /** 来源：ai=角色侧 agent 生成；upload=直接上传采用；
   *  npc_ai/npc_program=实体侧形象；veh_ai=载具侧形象（三边共用图库但分区隔离） */
  source: "ai" | "upload" | "npc_ai" | "npc_program" | "veh_ai";
  createdAt: number;
  /** 背景分离结果（仅 ai）：厂商名 = 已透明化；skipped = 未配置/未分离；空 = 旧数据 */
  matting?: string;
  /** ★ 2026-12-27 抠图方式（副本实体弹窗「AI 生成」新增下拉）：backend=宿主分离模型｜chroma=纯品红底+前端色键。
   *  仅 AI 链记录（程序生成是本地像素画法，固定 undefined）；前端生成 done 后按内容门控抠图，此字段是生成时口径的元数据。 */
  mattingMode?: string;
  /** ★ 2026-12-27 chroma 模式的**一次性原图**：宿主不抠图时，把品红底原图挂在这里，
   *  前端消费后色键 → 回传 sys_sprite_asset_replace 覆盖同名资产 → 再发 clear 请求把本字段抹掉。
   *  为什么走条目而不是 response/pendingOps：
   *   · sys_sprite_generate 是受理型（两段式），真结果落 pendingOps[opId]，而 opId 由宿主生成、
   *     **不沿用前端带的** → 前端按自己的 opId 等不到；
   *   · 顶层 response 在受理型下只有一句「已受理」，带不动原图；
   *   · pendingOps 是长期驻留 state 的，60KB 级 base64 放进去会每拍拖垮推送。
   *  走条目 = 随 state 推送（每拍一次），前端消费后立刻请求清空 → 只多带一两拍。 */
  pendingCut?: string;
  /** ★ 2026-12-20 实体侧再按**用途**细分：dungeon=副本物件｜npc=NPC 面板｜invasion=入侵种
   *  （空 = legacy，前端按 id 前缀兜底：sp_fresh_* → invasion，其余 → npc）。
   *  设计依据：实体形象弹窗.md「不同的实体用途显示各自的『我的生成』」。 */
  use?: string;
}
/** 形象图库上限：pluginData.set 整体上传 sys_state，base64 体积要控 */
const SPRITE_GALLERY_MAX = 16;
/** AI 生图 agent 名（整改后宿主按 input 契约路由，agent 名仅作日志标识，不参与路由） */
const SPRITE_GEN_AGENT = "convoy-doomsday-sprite-img";
/** 生图 agent 超时：图片模型推理 30~90s，留足余量 */
const SPRITE_AGENT_TIMEOUT_MS = 150000;

/** ★ M7 路段背景生图 agent 名：整改后宿主通用通道按 channel:"image" 契约路由，
 *  零插件名硬编码；本名仅日志。人设在本插件的 PROMPT_CONVOY_SEG_IMG 里。 */
const SEG_IMG_AGENT = "convoy-doomsday-seg-img";
/** ★ 副本原型概念图 agent（2026-12-23 与路段拆分）：封闭房间/舱室/店铺布局口径，
 *  人设在本插件的 PROMPT_CONVOY_DUNGEON_PROTO_IMG 里；本名仅日志标识。 */
const DUNGEON_PROTO_IMG_AGENT = "convoy-doomsday-dungeon-proto-img";

/** ★ 路段地形生成 agent（真 LLM 文本）：路段生成（convoy_drive meta）→ maps/terrain/terrain-list.json
 *  挑参考地形 → 本 agent 结合参考地形+meta 生成 Tiled 图块层 → 前端合并对象层后覆盖注册。
 *  失败/超时/校验不过时前端保持确定性拼装器（buildSegmentTiled）的结果，玩法零阻断。 */
const TERRAIN_AGENT = "convoy-doomsday-terrain";
const TERRAIN_AGENT_TIMEOUT_MS = 120000;

/** ★ 路段信息生成 agent：路段叙述 + 分叉路选项文案（失败静默回落确定性文案，玩法零阻断）。
 *  人设在本插件的 PROMPT_CONVOY_ROADSECTION_INFO 里。 */
const ROADSECTION_INFO_AGENT = "convoy-doomsday-roadsection-info";
const ROADSECTION_INFO_TIMEOUT_MS = 45000;

/** ★ 载具功能（2026-12-07）：图纸参数 agent（图纸购买=AI 出参数+形象图） */
const VEHICLE_BLUEPRINT_AGENT = "convoy-doomsday-vehicle-blueprint";
const VEHICLE_BLUEPRINT_TIMEOUT_MS = 45000;
/** ★ 载具功能（2026-12-07）：角色答应判定 agent（角色扮演，不设概率） */
const VEHICLE_CONSENT_AGENT = "convoy-doomsday-vehicle-consent";
const VEHICLE_CONSENT_TIMEOUT_MS = 30000;

/** 校验 agent 返回的地形图块层：层数/尺寸/gid 全部合格才收。
 *  ★ 输入是 RLE 行（rows: ["gid xN", ...]，N 之和=width），在此解码为 width*20 一维 data；
 *    兼容旧的全量 data 数组格式（不解码直接校验）。
 *  ★ M1（2026-12-06）：gid 白名单单源 = terrainRef.palette（不传时回退旧硬编码集合）。 */
function validateTerrainLayers(tiled: any, width: number, height: number, allowed?: Set<number>): { ok: boolean; layers?: any[]; error?: string } {
  const layers = Array.isArray(tiled?.layers) ? tiled.layers : null;
  if (!layers || !layers.length) return { ok: false, error: "无 layers" };
  const allowedSet = allowed && allowed.size ? allowed : new Set<number>([0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]);
  const out: any[] = [];
  for (const l of layers) {
    if (!l || typeof l !== "object") return { ok: false, error: "layer 非对象" };
    if (Number(l.width) !== width || Number(l.height) !== height) return { ok: false, error: `尺寸不符 (${l.width}x${l.height})` };
    let data: number[] | null = null;
    if (Array.isArray(l.rows)) {
      if (l.rows.length !== height) return { ok: false, error: `${l.name} rows 行数不符 (${l.rows.length})` };
      data = [];
      for (let r = 0; r < l.rows.length; r++) {
        const runs = Array.isArray(l.rows[r]) ? l.rows[r].map(String) : String(l.rows[r]).split(",");
        const row: number[] = [];
        for (const run of runs) {
          const m = /^\s*(\d+)\s*[x×*]\s*(\d+)\s*$/.exec(String(run).trim());
          if (!m) return { ok: false, error: `${l.name} r${r} 非法 run "${String(run).slice(0, 20)}"` };
          const g = Number(m[1]);
          const n = Number(m[2]);
          if (!allowedSet.has(g)) return { ok: false, error: `非法 gid ${g}` };
          for (let k = 0; k < n; k++) row.push(g);
        }
        // ★ LLM 行长难免漂移：超宽截断、不足用行末 gid 补齐（保底不空洞），不硬失败
        if (row.length > width) row.length = width;
        while (row.length < width) row.push(row.length ? row[row.length - 1] : 0);
        data.push(...row);
      }
    } else if (Array.isArray(l.data)) {
      data = l.data.map(Number);
    } else {
      return { ok: false, error: `${l.name} 缺 rows/data` };
    }
    if (data.length !== width * height) return { ok: false, error: `${l.name} data 长度不符 (${data.length})` };
    for (let i = 0; i < data.length; i++) {
      const g = Number(data[i] || 0);
      if (!Number.isInteger(g) || !allowedSet.has(g)) return { ok: false, error: `非法 gid ${data[i]} @${i}` };
    }
    out.push({ name: String(l.name || `layer${out.length}`), width, height, data });
  }
  return { ok: true, layers: out };
}

/** 调地形生成 agent。入参：路段 meta 摘要 + 参考地形 JSON + 目标尺寸。 */
/** ★ M2（2026-12-06）设计单流：重放（pluginData 存过的设计单，零 LLM）→ LLM 出设计单 →
 *  schema 校验 → beats 名额对齐 → compose → 材质 A。返回编译后的图块层 + 碰撞掩码 + 对象锚点。
 *  退路：返回体是旧 RLE 契约（缓存的旧结果）时走 validateTerrainLayers。 */
async function generateSegmentTerrainAI(
  context: PluginGameContext | undefined,
  meta: Record<string, unknown>,
  terrainRef: Record<string, unknown>,
  width: number,
  height = 20,
  segKey = "",
): Promise<{ ok: boolean; layers?: any[]; blocked?: number[]; layout?: unknown; anchors?: any[]; error?: string; note?: string }> {
  const pal = (terrainRef as any)?.palette as Palette | undefined;
  // ★ M3：白名单单源 = palette ∪ tiles（terrain.<id>.json）；缺失时门闸回退旧集合
  const allowedFromRef = allowedGids(terrainRef as any);
  const allowed = allowedFromRef.size > 1 ? allowedFromRef : undefined;
  const kinds = new Set<string>(Array.isArray((terrainRef as any)?.landmarks)
    ? (terrainRef as any).landmarks.map((x: unknown) => String(x)) : []);
  const seed = (Number(meta.seed) || 0) ^ 0x5eed;
  const compileBp = (bp: any) => {
    try {
      const fixed = { ...bp, beats: alignBeats(Array.isArray(bp.beats) ? bp.beats : [], meta as any, seed) };
      const res = compose(fixed, { width, height, seed });
      const mats = composeLayers(res, terrainRef as any, String(fixed.road?.surface || "dirt"), seed, "A");
      return {
        ok: true as const,
        layers: [
          { name: "Ground", width, height, data: mats.ground },
          { name: "Props", width, height, data: mats.props },
        ],
        blocked: res.blocked,
        layout: (res as any).layout,   // ★ 布局随结果携带（2026-12-09 配置化）
        anchors: res.anchors,
        tilesetB: (mats as any).tilesetB,
      };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e) };
    }
  };
  // 1) 重放：同一段进过就不再过 LLM（设计单落盘可重放 = 刷新不变样）
  if (segKey) {
    try {
      const pd = context?.tsApi?.pluginData;
      const saved: any = pd?.get ? await pd.get(`convoy_design:${segKey}`) : null;
      const savedBp = saved?.blueprint ? (repairBlueprint(saved.blueprint) as any) : null;
      if (savedBp && validateBlueprint(savedBp, kinds).length === 0) {
        const c = compileBp(savedBp);
        if (c.ok) return { ...c, note: "replay" };
      }
    } catch { /* 重放读失败 → 走 LLM */ }
  }
  if (!context?.tsApi?.agent && !(context as any)?.tsApi) {
    return { ok: false, error: "agent 通道不可用" };
  }
  const userPrompt = [
    `【参考地形 terrainRef】\n${JSON.stringify(terrainRef)}`,
    `【路段 meta】\n${JSON.stringify(meta)}`,
    `【可用地标】\n${(Array.isArray((terrainRef as any)?.landmarks)
      ? (terrainRef as any).landmarks.map(String).join("、") : "") || "wall、fence、water、rubble、treeCluster、rock"}`,
    `width=${width}，height=${height}。请直接输出设计单 JSON。`,
  ].join("\n\n");
  try {
    const run = context?.tsApi?.agent?.run;
    if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
    const r = await withTimeout(
      run(TERRAIN_AGENT, {
        systemPrompt: PROMPT_CONVOY_TERRAIN, userPrompt, channel: "text",
        timeoutMs: TERRAIN_AGENT_TIMEOUT_MS, reasoningEffort: "none",
      } as any),
      TERRAIN_AGENT_TIMEOUT_MS,
      `地形生成超时（>${Math.round(TERRAIN_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "地形生成失败") };
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: str(r?.error, "LLM 返回空") };
    let doc: any;
    try { doc = JSON.parse(raw); } catch { return { ok: false, error: "返回不是合法 JSON" }; }
    // 2) 设计单契约（★ 2026-12-08：先修 LLM 高频笔误再校验，避免 chest beat 的 near 漏写整单作废）
    if (doc && typeof doc === "object" && doc.road) {
      doc = repairBlueprint(doc);
      const bad = validateBlueprint(doc, kinds);
      if (bad.length) return { ok: false, error: `设计单不合规：${bad.slice(0, 3).join("、")}` };
      const c = compileBp(doc);
      if (!c.ok) return c;
      if (segKey) {
        try { await context?.tsApi?.pluginData?.set?.(`convoy_design:${segKey}`, { blueprint: doc, at: Date.now() }); } catch { /* 落盘失败不影响本段 */ }
      }
      return { ...c, note: str(doc.note, "") || undefined };
    }
    // 3) 旧 RLE 退路（缓存的 v1 结果 / 旧宿主）
    const v = validateTerrainLayers(doc, width, height, allowed);
    if (!v.ok) return { ok: false, error: v.error };
    for (const l of v.layers!) {
      if (String(l.name).toLowerCase() !== "ground") continue;
      for (let row = 4; row < Math.min(height, 20); row++) {
        for (let c = 0; c < width; c++) {
          if (!l.data[row * width + c]) return { ok: false, error: `ground 行 ${row} 列 ${c} 有洞（黑块风险）` };
        }
      }
    }
    return { ok: true, layers: v.layers, note: str(doc.note, "") || undefined };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/* ============================================================
   ★ 副本设计 agent（2026-12-14 副本设计.详细.md §2.2）
   ------------------------------------------------------------
   单 agent、两步走：agent 只出「设计单」（不碰 gid / 像素 / 坐标），
   前端编译器（vue/src/convoy/dungeonCompose.ts）把设计单编译成 Tiled 地图。
   ============================================================ */
const DUNGEON_AGENT = "convoy-doomsday-dungeon";
const DUNGEON_AGENT_TIMEOUT_MS = 120000;

/**
 * ★ 从模型输出里稳健地抠出 JSON（2026-12-17 用户实测「AI 返回的不是合法 JSON」→ 走兜底
 *   模板 → 地图一堆乱七八糟的东西）：
 *   ① 去掉 <think> 段与 ``` 围栏；② 若首尾有废话，截取**第一个 { 到最后一个 }**；
 *   ③ 多个候选依次尝试；④ 全失败返回 null（调用方带原始片段报错 + 重试）。
 */
function extractJson(raw: string): { doc: any | null; head: string } {
  const head = String(raw || "").slice(0, 120).replace(/\s+/g, " ");
  const t = String(raw || "")
    .replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
    .replace(/^\s*```[a-zA-Z]*\s*/, "")
    .replace(/\s*```\s*$/, "")
    .trim();
  if (!t) return { doc: null, head };
  const cands: string[] = [t];
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) cands.push(t.slice(a, b + 1));
  for (const c of cands) {
    try { return { doc: JSON.parse(c), head }; } catch { /* 试下一个候选 */ }
  }
  return { doc: null, head };
}

/** 设计单枚举白名单（agent 输出必须落在这些词里，否则整单作废） */
const DUNGEON_ROOM_SIZES = ["small", "medium", "large"];
const DUNGEON_ROOM_LAYOUTS = ["chambers", "open", "corridor"];
const DUNGEON_FEATURE_KINDS = ["rubble", "water", "crates", "pillars", "bones", "debris"];
const DUNGEON_FEATURE_AT = ["center", "north", "south", "east", "west", "random"];
const DUNGEON_FEATURE_SIZES = ["small", "medium", "large"];
const DUNGEON_OBJECTIVE_TYPES = ["kill", "loot", "explore"];

/**
 * 校验 + 修补副本设计单。
 * ★ 校验失败就整单作废（宁可回退兜底拼装，也不要半张设计单）。
 * 返回 null = 不合规。
 */
function validateDungeonDesign(doc: any, arch: string[], loot: string[], subType = "", weirdType = ""): any {
  // ★ 2026-12-17：weirdType 为空 → 空间副本 → 丢弃 weird 块（不生成模板诡异 BOSS/怪）
  const _weirdType = String(weirdType || subType || "");
  if (!_weirdType) {
    if (doc && typeof doc === "object") delete (doc as any).weird;
  }
  if (!doc || typeof doc !== "object") return null;
  const room = (doc.room && typeof doc.room === "object") ? doc.room : {};
  const size = DUNGEON_ROOM_SIZES.includes(String(room.size)) ? String(room.size) : "";
  const layout = DUNGEON_ROOM_LAYOUTS.includes(String(room.layout)) ? String(room.layout) : "";
  if (!size || !layout) return null;                       // 房间规格是编译的前提，不合规直接作废
  const title = str(doc.title).slice(0, 20);
  const desc = str(doc.desc).slice(0, 300);
  if (!title) return null;
  const features = (Array.isArray(doc.features) ? doc.features : [])
    .slice(0, 4)
    .filter((f: any) => f && DUNGEON_FEATURE_KINDS.includes(String(f.kind)))
    .map((f: any) => ({
      kind: String(f.kind),
      at: DUNGEON_FEATURE_AT.includes(String(f.at)) ? String(f.at) : "random",
      size: DUNGEON_FEATURE_SIZES.includes(String(f.size)) ? String(f.size) : "medium",
    }));
  const enemies = (Array.isArray(doc.enemies) ? doc.enemies : [])
    .slice(0, 3)
    .filter((e: any) => e && (arch.length ? arch.includes(String(e.arch)) : true))
    .map((e: any) => ({
      arch: String(e.arch),
      count: Math.max(1, Math.min(4, Math.round(num(e.count, 1)))),
    }));
  const chests = (Array.isArray(doc.chests) ? doc.chests : [])
    .slice(0, 3)
    .map((c: any) => ({ tier: Math.max(1, Math.min(3, Math.round(num(c?.tier, 1)))) }));
  const objectives = (Array.isArray(doc.objectives) ? doc.objectives : [])
    .slice(0, 2)
    .filter((o: any) => o && DUNGEON_OBJECTIVE_TYPES.includes(String(o.type)))
    .map((o: any) => {
      const at0 = (o.at && typeof o.at === "object") ? o.at : null;
      const zn0 = (o.zone && typeof o.zone === "object") ? o.zone : null;
      return {
        type: String(o.type),
        count: Math.max(1, Math.min(9, Math.round(num(o.count, 1)))),
        desc: str(o.desc).slice(0, 30),
        // ★ 2026-12-21：保留 explore 目标显式关联的互动点名（之前在这里被丢掉）
        interact: str(o.interact).slice(0, 24) || undefined,
        // ★ 2026-12-15：explore 的落点以前在这里被丢掉 → 副本没有目标坐标，
        //   「摸清这里」永远摸不到 → 奖励永不发。at/zone 保留（没有就不给，退出时按到达处理）。
        at: at0 ? { x: num(at0.x, 0), y: num(at0.y, 0), r: Math.max(1, num(at0.r, 3)) } : undefined,
        zone: zn0 ? { x: num(zn0.x, 0), y: num(zn0.y, 0), r: Math.max(1, num(zn0.r, 5)) } : undefined,
      };
    });
  const rewards = (Array.isArray(doc.rewards) ? doc.rewards : [])
    .slice(0, 3)
    .filter((r: any) => r && str(r.name) && (loot.length ? loot.includes(str(r.name)) : true))
    .map((r: any) => ({ name: str(r.name).slice(0, 20), count: Math.max(1, Math.min(5, Math.round(num(r.count, 1)))) }));
  // ★ 2026-12-18：交互点**类型化** —— type(dialog/loot) / say(可读内容) / items(掉落)
  //   以前只留 kind/desc → AI 给的对话内容与掉落物全被丢掉，运行时只能按 kind 猜。
  //   上限 2 → 5（乘客/报纸/广告/食物/饮料五类要能同时在场）。
  const interact = (Array.isArray(doc.interact) ? doc.interact : [])
    .slice(0, 5)
    .filter((i: any) => i && str(i.kind))
    .map((i: any) => {
      const kind = str(i.kind).slice(0, 12);
      let type: string | undefined = str(i.type).slice(0, 8) === "loot" ? "loot" : str(i.type).slice(0, 8) === "dialog" ? "dialog" : undefined;
      let items = (Array.isArray(i.items) ? i.items : [])
        .slice(0, 3)
        .map((x: any) => ({ name: str(x?.name).slice(0, 16), qty: Math.max(1, Math.round(num(x?.qty ?? x?.count, 1))) }))
        .filter((x: any) => x.name);
      // ★ 2026-12-21：吧台/柜台类互动点必须是拾取点（用户要求：吧台拾取饮料/咖啡，效果类似宝箱）。
      //   AI 常把它写成 dialog（say 里还写着「端上一杯咖啡」）且 items 为空 → 归正为 loot + 咖啡。
      if (type !== "loot" && /(吧台|柜台|水吧|饮料柜)/.test(kind)) {
        type = "loot";
        if (!items.length) items = [{ name: "咖啡", qty: 1 }];
      }
      return {
        kind,
        desc: str(i.desc).slice(0, 40),
        type,
        say: str(i.say || i.text).slice(0, 200) || undefined,
        items,
      };
    });
  /* ---------- ★ 诡异副本的 weird 块（2026-12-15） ---------- */
  //   设定层（来源/真相/心结）+ 规则五元组（载体/线索/惩罚/阶段）+ 结局矩阵 + 实体 + 剧情。
  //   ★ 数值（boss 血量/攻击）由程序在进副本时算（normalizeDungeonWeird）——LLM 不给数值。
  const _weirdRaw = (doc.weird && typeof doc.weird === "object") ? doc.weird : null;
  let _weirdOut: any = null;
  if (_weirdType === "weird" || (!_weirdType && subType === "weird")) {
    const _st = (_weirdRaw?.setting && typeof _weirdRaw.setting === "object") ? _weirdRaw.setting : {};
    const _rulesW = (Array.isArray(_weirdRaw?.rules) ? _weirdRaw.rules : [])
      .filter((r: any) => r && DUNGEON_RULE_FORBIDS.includes(String(r.forbid)))
      .slice(0, 6)
      .map((r: any, i: number) => {
        const _sem = normalizeRuleForbid(r);   // ★ 2026-12-18 语义兜底（loot+数量 → count）
        const _rw = { ...(r || {}), forbid: _sem.forbid, limit: _sem.limit || r?.limit };
        const rec = DUNGEON_WEIRD_RECIPE[String(_rw.forbid)];
        const carrier = str(_rw.carrier) || str(_rw.point) || "";
        const ar0 = (_rw.area && typeof _rw.area === "object") ? _rw.area : null;
        return {
          id: str(_rw.id) || `rule_${i}`,
          text: (str(_rw.text) || (rec?.text || "别乱动这里的东西").replace("{C}", carrier || "那个东西")).slice(0, 40),
          forbid: String(_rw.forbid),
          limit: Math.max(1, Math.round(num(_rw.limit, rec?.limit ?? 0))) || undefined,
          area: ar0 ? {
            x: num(ar0.x, 0), y: num(ar0.y, 0),
            w: Math.max(1, Math.round(num(ar0.w, 6))),
            h: Math.max(1, Math.round(num(ar0.h, 6))),
          } : undefined,
          point: str(_rw.point).slice(0, 24) || undefined,
          value: str(_rw.value).slice(0, 12) || rec?.value || undefined,
          // ★ 五元组：载体 / 线索 / 惩罚 / 生效阶段
          carrier: carrier || "环境",
          tell: str(_rw.tell).slice(0, 80) || rec?.tell || undefined,
          punish: (["fail", "hp", "boss_wake"].includes(str(_rw.punish)) ? str(_rw.punish) : (rec?.punish || "fail")),
          activeFrom: Math.max(0, Math.round(num(_rw.activeFrom, 0))) || undefined,
          activeUntil: Math.max(0, Math.round(num(_rw.activeUntil, 0))) || undefined,
        };
      });
    _weirdOut = {
      setting: {
        origin: str(_st.origin).slice(0, 80),
        heart: str(_st.heart).slice(0, 60),
        truth: (Array.isArray(_st.truth) ? _st.truth : []).map((t: any) => str(t).slice(0, 60)).filter(Boolean).slice(0, 3),
        tell: str(_st.tell).slice(0, 120) || undefined,
      },
      truths: (Array.isArray(_weirdRaw?.truths) ? _weirdRaw.truths : [])
        .filter((t: any) => t && (str(t.name) || str(t.id)))
        .slice(0, 4)
        .map((t: any, i: number) => ({
          id: str(t.id) || `t${i + 1}`,
          name: str(t.name).slice(0, 20) || `线索${i + 1}`,
          desc: str(t.desc).slice(0, 60),
        })),
      boss: (_weirdRaw?.boss && typeof _weirdRaw.boss === "object") ? {
        id: str(_weirdRaw.boss.id).slice(0, 24) || "boss",
        name: str(_weirdRaw.boss.name).slice(0, 20) || "诡异",
        desc: str(_weirdRaw.boss.desc).slice(0, 60),
        entityType: str(_weirdRaw.boss.entityType).toUpperCase() || "ZOMBIE",
        at: (_weirdRaw.boss.at && typeof _weirdRaw.boss.at === "object") ? _weirdRaw.boss.at : undefined,
        // ★ 实体形象图（AI 生成立绘）：前端按「dungeon-weird:<插件内相对路径>」协议加载
        sprite: str(_weirdRaw.boss.sprite).slice(0, 200) || undefined,
        weakAfter: Math.max(1, Math.min(4, Math.round(num(_weirdRaw.boss.weakAfter, 3)))),
        phases: Array.isArray(_weirdRaw.boss.phases) ? _weirdRaw.boss.phases : undefined,
        onKill: (_weirdRaw.boss.onKill && typeof _weirdRaw.boss.onKill === "object") ? _weirdRaw.boss.onKill : undefined,
      } : null,
      mobs: (Array.isArray(_weirdRaw?.mobs) ? _weirdRaw.mobs : [])
        .filter((m: any) => m && (str(m.name) || str(m.id)))
        .slice(0, 5)
        .map((m: any, i: number) => ({
          id: str(m.id).slice(0, 24) || `m${i + 1}`,
          name: str(m.name).slice(0, 20) || "诡异",
          desc: str(m.desc).slice(0, 60),
          entityType: str(m.entityType).toUpperCase() || "GOBLIN",
          count: Math.max(1, Math.min(4, Math.round(num(m.count, 1)))),
          // ★ 实体形象图（AI 生成立绘）
          sprite: str(m.sprite).slice(0, 200) || undefined,
          onHit: str(m.onHit).slice(0, 12) || undefined,
          onHitPoint: str(m.onHitPoint).slice(0, 24) || undefined,
          onHitPunish: (["fail", "hp", "boss_wake"].includes(str(m.onHitPunish)) ? str(m.onHitPunish) : "hp"),
        })),
      npcs: (Array.isArray(_weirdRaw?.npcs) ? _weirdRaw.npcs : [])
        .filter((n: any) => n && (str(n.name) || str(n.id)))
        .slice(0, 4)
        .map((n: any, i: number) => ({
          id: str(n.id).slice(0, 24) || `n${i + 1}`,
          name: str(n.name).slice(0, 20) || "无名者",
          desc: str(n.desc).slice(0, 60),
          // ★ 实体形象图（AI 生成立绘）
          sprite: str(n.sprite).slice(0, 200) || undefined,
        })),
      areas: (Array.isArray(_weirdRaw?.areas) ? _weirdRaw.areas : [])
        .filter((a: any) => a && str(a.name))
        .slice(0, 4)
        .map((a: any, i: number) => ({
          id: str(a.id).slice(0, 24) || `area${i + 1}`,
          name: str(a.name).slice(0, 20),
          x: num(a.x, 0), y: num(a.y, 0),
          w: Math.max(1, Math.round(num(a.w, 6))),
          h: Math.max(1, Math.round(num(a.h, 6))),
        })),
      rules: _rulesW,
      endings: (Array.isArray(_weirdRaw?.endings) ? _weirdRaw.endings : [])
        .filter((e: any) => e && str(e.rank))
        .slice(0, 7)
        .map((e: any) => ({
          rank: str(e.rank).toUpperCase().slice(0, 3),
          label: str(e.label).slice(0, 16) || str(e.rank),
          need: (e.need && typeof e.need === "object") ? e.need : undefined,
          reward: (Array.isArray(e.reward) ? e.reward : []).filter((r: any) => r && str(r.name)).slice(0, 3)
            .map((r: any) => ({ name: str(r.name).slice(0, 20), count: Math.max(1, Math.min(9, Math.round(num(r.count, 1)))) })),
          text: str(e.text).slice(0, 120),
        })),
      story: (_weirdRaw?.story && typeof _weirdRaw.story === "object") ? {
        intro: (_weirdRaw.story.intro && typeof _weirdRaw.story.intro === "object")
          ? { who: str(_weirdRaw.story.intro.who).slice(0, 20) || "入场", text: str(_weirdRaw.story.intro.text).slice(0, 200) }
          : undefined,
        beats: (Array.isArray(_weirdRaw.story.beats) ? _weirdRaw.story.beats : [])
          .filter((b: any) => b && str(b.text)).slice(0, 8)
          .map((b: any, i: number) => ({ seq: Math.max(0, Math.round(num(b.seq, i))), who: str(b.who).slice(0, 20) || "？？？", text: str(b.text).slice(0, 200) })),
        choice: (_weirdRaw.story.choice && typeof _weirdRaw.story.choice === "object" && Array.isArray(_weirdRaw.story.choice.options))
          ? {
            who: str(_weirdRaw.story.choice.who).slice(0, 20) || "？？？",
            text: str(_weirdRaw.story.choice.text).slice(0, 200),
            options: _weirdRaw.story.choice.options.filter((o: any) => o && str(o.text)).slice(0, 4)
              .map((o: any, i: number) => ({ id: str(o.id).slice(0, 24) || `opt${i + 1}`, text: str(o.text).slice(0, 40) })),
          }
          : undefined,
      } : undefined,
      surviveSec: Math.max(10, Math.min(600, Math.round(num(_weirdRaw?.surviveSec, 60)))),
    };
  }
  // ★ 诡异副本的规则（缺口①）：forbid 只接受能被系统判定的那几种
  // ★ 2026-12-15：以前映射时只留 id/text/forbid，把 limit/area/point/value 全丢了 →
  //   「别开灯」（state 规则）永远匹配不上，「别待太久」（timer）没有秒数。
  const rulesOut: any[] = (Array.isArray(doc.rules) ? doc.rules : [])
    .filter((r: any) => r && DUNGEON_RULE_FORBIDS.includes(String(r.forbid)))
    .slice(0, 6)
    .map((r: any, i: number) => {
      const ar = (r.area && typeof r.area === "object") ? r.area : null;
      const _sem = normalizeRuleForbid(r);   // ★ 2026-12-18 语义兜底（loot+数量 → count）
      return {
        id: str(r.id) || `rule_${i}`,
        text: str(r.text).slice(0, 40) || "别乱动这里的东西",
        forbid: _sem.forbid,
        limit: (_sem.limit > 0 ? _sem.limit : Math.max(1, Math.round(num(r.limit, 0)))) || undefined,
        area: ar ? {
          x: num(ar.x, 0), y: num(ar.y, 0),
          w: Math.max(1, Math.round(num(ar.w, 4))),
          h: Math.max(1, Math.round(num(ar.h, 4))),
        } : undefined,
        point: str(r.point).slice(0, 24) || undefined,
        value: str(r.value).slice(0, 12) || undefined,
      };
    });
  const objectivesOut: any[] = objectives.slice();
  // ★ 2026-12-15：诡异副本（subType=weird）兜底 ——
  //   ① rules 至少 3 条（agent 忘了给 / forbid 不在白名单 → 顶上默认规则集）
  //   ② objectives 至少一条 explore（诡异副本的目标不是清怪，是遵守规则/活着出去）
  if (subType === "weird" || _weirdOut) {
    // ★ weird.rules 优先（它带载体/线索/惩罚/阶段）
    if (_weirdOut && Array.isArray(_weirdOut.rules) && _weirdOut.rules.length) {
      rulesOut.length = 0;
      rulesOut.push(..._weirdOut.rules);
    }
    if (rulesOut.length < 3) {
      for (const d of DUNGEON_WEIRD_DEFAULT_RULES) {
        if (rulesOut.length >= 3) break;
        if (!rulesOut.some((r: any) => r.forbid === d.forbid)) rulesOut.push({ ...(d as any) });
      }
    }
    if (!objectivesOut.some((o: any) => o.type === "explore")) {
      objectivesOut.unshift({ type: "explore", count: 1, desc: "摸清这里的规矩" });
    }
  }
  return {
    version: 1,
    props: str(doc.props).slice(0, 160),
    events: str(doc.events).slice(0, 160),
    rules: rulesOut,
    room: { size, layout, theme: str(room.theme).slice(0, 16) || "cellar" },
    features,
    enemies,
    chests,
    objectives: objectivesOut,
    rewards,
    interact,
    // ★ 诡异副本的内容块（设定/规则五元组/结局矩阵/实体/剧情）
    weird: _weirdOut || undefined,
    title,
    desc,
    note: str(doc.note).slice(0, 60),
  };
}

/** 调副本设计 agent：出设计单（已校验）。失败返回 null。 */
async function generateDungeonDesignAI(
  context: PluginGameContext | undefined,
  brief: Record<string, unknown>,
  arch: string[],
  loot: string[],
  retryHint = "",
): Promise<any | null> {
  const run = context?.tsApi?.agent?.run;
  if (!run) throw new Error("宿主没有 agent 通道");
  const userPrompt = [
    `【副本简报 brief】
${JSON.stringify(brief)}`,
    `【可用敌人原型 arch】
${arch.join("、") || "（无，放不了怪）"}`,
    `【可用战利品 loot】
${loot.join("、") || "（无）"}`,
    retryHint ? `【重要】${retryHint}` : "",
    `请直接输出设计单 JSON。`,
  ].filter(Boolean).join("\n\n");
  try {
    const r = await withTimeout(
      run(DUNGEON_AGENT, {
        // ★ 精简版输出契约（2026-12-17）：长契约会让模型输出超限变空 → 走兜底模板
        systemPrompt: PROMPT_CONVOY_DUNGEON_LITE, userPrompt, channel: "text",
        timeoutMs: DUNGEON_AGENT_TIMEOUT_MS, reasoningEffort: "none",
      } as any),
      DUNGEON_AGENT_TIMEOUT_MS,
      `副本设计超时（>${Math.round(DUNGEON_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) {
      throw new Error(`agent 调用失败（${String((r as any)?.error || "未知原因").slice(0, 60)}）`);
    }
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    const parsed = extractJson(raw);
    if (!parsed.doc) {
      throw new Error(`AI 返回的不是合法 JSON（开头：${parsed.head}）`);
    }
    // ★ 2026-12-17：空间副本（kind=space）不该沿用诡异块 → 否则乘客仓里会冒出模板 BOSS「红娘」
    const design = validateDungeonDesign(
      parsed.doc, arch, loot,
      str(brief?.type),
      str(brief?.kind) === "space" ? "" : str(brief?.type),
    );
    if (!design) throw new Error("设计单校验不过（缺 room 或字段越界）");
    return design;
  } catch (e: any) {
    if (e instanceof Error && e.message && !String(e.message).startsWith("agent 调用失败")) throw e;
    throw e;
  }
}

/* ============================================================
   ★ 副本交互动作（2026-12-14，缺口②+④）
   ------------------------------------------------------------
   探查点带 action 就能干别的事：
     explore 探查（默认）｜ talk 说话（调剧情 agent）｜ rest 休息（回满状态）
     shop 买卖（前端开商城）｜ eat 吃饭（耗干粮回 HP）｜ drink 喝一杯（回 MP）
   ============================================================ */

/** 从副本 spec 的 interact 列表里找某个点的 action */
function findDungeonInteractAction(dc: any, pointName: string): string {
  const list = (dc?.spec as any)?.interact;
  if (!Array.isArray(list)) return "";
  const hit = list.find((it: any) => String(it?.kind || "") === String(pointName || ""));
  return str(hit?.action).slice(0, 16);
}

/** ★ 取副本交互点的**完整条目**（type / say / items 都在里面；2026-12-18） */
function findDungeonInteractEntry(dc: any, pointName: string): any {
  const list = (dc?.spec as any)?.interact;
  if (!Array.isArray(list)) return null;
  return list.find((it: any) => String(it?.kind || "") === String(pointName || "")) || null;
}

/** ★ 交互点类型推断（2026-12-18 用户需求）：
 *   乘客/报纸/新闻/广告 → dialog（说话/可读）；食物/饮料 → loot（拾取）。
 *   前端已把类型归一化落进 spec.interact；这里是老档兜底。 */
function inferInteractType(kind: string): string {
  const k = String(kind || "");
  if (/食|粮|餐|饭|罐|面包|饼干/.test(k)) return "loot";
  if (/饮|水|瓶|咖啡|茶|汤/.test(k)) return "loot";
  if (/乘客|人|司机|乘务/.test(k)) return "dialog";
  if (/报|新闻|刊|杂志|广告|海报|灯箱|招贴/.test(k)) return "dialog";
  // ★ 默认仍是普通探查（给描述 + 首次给线索物品 + 受 touch 规则约束）
  return "explore";
}

/** ★ 对话型交互的默认内容（前端也有一份，这里是老档/异常兜底） */
function defaultInteractSay(kind: string): string {
  const k = String(kind || "");
  if (/报|新闻|刊|杂志/.test(k)) return "报纸已经发黄。头版写着停运通知，落款日期是三个月前；旁边的新闻灯忽明忽暗，还在滚最后一条。";
  if (/广告|海报|灯箱|招贴/.test(k)) return "广告牌上只剩半句：「末班车·送你到该去的地方——」后面的字被人撕掉了。";
  if (/乘客|人|司机|乘务/.test(k)) return "他抬起头看了你一眼，又低下去：「这趟车不开的。你要去哪儿？」";
  return "";
}

/** 消耗背包里一个指定物品（成功 true / 没有 false）
 *  ★ 背包条目是「名称×N」字符串（项目口径）→ 必须用 parseItemRaw 解析，
 *    自己 split 会把「干粮×2」当成 1 个，吃一次整条没了。 */
function consumeOneItem(s: FieldSurvivalState, name: string): boolean {
  const card = (s.playerCard || {}) as Record<string, any>;
  const items = Array.isArray(card.items) ? card.items : [];
  const rest: any[] = [];
  let used = false;
  for (const raw of items) {
    if (used) { rest.push(raw); continue; }
    const it = parseItemRaw(raw);
    if (!it.name || !sameName(it.name, name)) { rest.push(raw); continue; }
    const c = Math.max(1, Math.round(num(it.count, 1)));
    if (c > 1) {
      // 还有剩 → 数量减一（写回同格式）
      rest.push(`${it.name}×${c - 1}`);
    }
    used = true;
  }
  if (!used) return false;
  card.items = rest;
  s.playerCard = card;
  s.items = buildItems(card, QUICKBAR_PAGE_SIZE, s.itemMeta);
  s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
  return true;
}

/**
 * ★ 副本里说一句话（缺口②）：调宿主 agent 通道生成一句角色化旁白。
 * agent 不可用 / 超时 → 回退到静态描述（玩法零阻断）。
 */
async function dungeonTalkAI(
  context: PluginGameContext | undefined,
  p: { place: string; point: string; desc: string; player: string; script?: string },
): Promise<string> {
  const fallback = p.desc || "这里没什么特别的。";
  const run = context?.tsApi?.agent?.run;
  if (!run) return fallback;
  try {
    const r = await withTimeout(
      run(DUNGEON_TALK_AGENT, {
        systemPrompt: PROMPT_CONVOY_DUNGEON_TALK,
        userPrompt: [
          `【地点】${p.place}`,
          `【眼前的东西】${p.point}`,
          p.desc ? `【细节】${p.desc}` : "",
          p.script ? `【这段剧情的走向】${p.script}` : "",
          `【看的人】${p.player}`,
          "请用一句话（40 字以内）写出此刻的感受或对白，不要解释、不要 markdown。",
        ].filter(Boolean).join("\n"),
        channel: "text",
        timeoutMs: DUNGEON_TALK_TIMEOUT_MS,
        reasoningEffort: "none",
      } as any),
      DUNGEON_TALK_TIMEOUT_MS,
      `副本对话超时（>${Math.round(DUNGEON_TALK_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return fallback;
    const out: any = (r as any).output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const line = str(raw).slice(0, 80);
    return line || fallback;
  } catch {
    return fallback;
  }
}

/* ============================================================
   ★ 诡异副本：规则型目标 + 失败态（2026-12-14，缺口①）
   ------------------------------------------------------------
   规则（forbid）只取**能被系统判定**的几条 —— 玩家走路与跑步同速（6m/s），
   所以「别跑」判不了，改用这几条：
     noise  别出声   → 使用技能 / 普攻
     loot   别开箱   → 打开宝箱
     touch  别乱动   → 探查场景里的物件
     back   别回头   → 连续往回走累计超阈值
   违规 = **立即失败**：清副本实体 → 送回进入前的路段原坐标 → 不发奖励。
   ============================================================ */

/** 规则 forbid 白名单 */
const DUNGEON_RULE_FORBIDS = ["noise", "loot", "touch", "back", "timer", "area", "count", "state"];

/**
 * ★ 规则语义兜底（2026-12-18 用户实测：拾取食物被判「零食只取一件」违规 → 副本直接失败）
 *   AI 常把「最多只取 N 件」写成 forbid=loot（= 禁止拾取任何东西）→ 第一次拿东西就违规。
 *   这里按文本语义纠正为 forbid=count + limit=N（数量上限，本就该这样判）。
 */
function normalizeRuleForbid(r: any): { forbid: string; limit: number } {
  const forbid = String(r?.forbid || "");
  const text = str(r?.text);
  const limit = Math.max(0, Math.round(num(r?.limit, 0)));
  if (forbid === "loot") {
    // ★ AI 往往同时给了 limit（对），但 forbid 选错 —— 所以不看 limit 是否已有
    // 「只取一件」「最多两件」「仅 1 个」这类**数量**语义
    //   「只取一件」「最多取两件」「仅 1 个」——数字与关键词之间可能隔着字（「只**取**一件」）
    const m = text.match(/(?:只|最多|仅|限|不超过)[^0-9一二两三四五六七八九十]{0,3}([0-9一二两三四五六七八九十])/);
    if (m) {
      const cn: Record<string, number> = { "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
      const n = /[0-9]/.test(m[1]) ? Number(m[1]) : (cn[m[1]] || 0);
      if (n > 0) return { forbid: "count", limit: n };
    }
  }
  return { forbid, limit };
}
/** 副本对话 agent（缺口②）：说一句话 */
const DUNGEON_TALK_AGENT = "convoy-doomsday-dungeon-talk";
const DUNGEON_TALK_TIMEOUT_MS = 45000;
/** 「别回头」的累计距离阈值（米） */
const DUNGEON_BACK_LIMIT_M = 6;
/** 「别回头」的**单拍位移跳变阈值**（米）：超过它说明是切图/落点跳变，不是玩家真的走了 */
const DUNGEON_BACK_JUMP_M = 5;
/** 「别回头」的**进副本宽限期**（毫秒）：进副本后这段时间内的位姿上报不算「往回走」 */
const DUNGEON_BACK_GRACE_MS = 3000;
/** ★ 诡异副本的兜底规则集（2026-12-15）：AI 生成的设计单没给 rules 时用这一组顶上 */
const DUNGEON_WEIRD_DEFAULT_RULES = [
  { id: "r_noise", text: "别出声", forbid: "noise", carrier: "环境", tell: "墙上那张纸条没写是什么规矩" },
  { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "来时的脚印一直在增加" },
  { id: "r_timer", text: "别待太久", forbid: "timer", limit: 300, carrier: "环境", tell: "墙上的倒计时还在走" },
];

/**
 * ★★ 诡异副本的「题材兜底规则库」（2026-12-15，诡异副本.增强.v2.详细.md §4.3）
 * 按**来源关键词**匹配：origin 里出现「喜/婚/嫁」→ 优先给「别开嫁妆箱」「别点亮红烛」。
 * ★ 为什么不能只有一条通用兜底：通用三条（别出声/别往回走/别待太久）跟场景毫无关系，
 *   玩家在 HUD 上看到它们只会觉得是随机禁令 —— 诡异感来自「规矩跟这个地方有关」。
 */
const DUNGEON_WEIRD_THEME_RULES: Array<{ keys: string[]; rules: any[] }> = [
  {
    keys: ["喜", "婚", "嫁", "新娘", "喜铺"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "纸扎童", tell: "纸人嘴上贴着「噤声」纸条", punish: "fail" },
      { id: "r_box", text: "别开那些嫁妆箱", forbid: "loot", carrier: "嫁妆箱", tell: "媒婆说：穿上的都回不来", punish: "fail" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "嫁妆箱", tell: "喜帖角注「只取一件」", punish: "fail" },
      { id: "r_candle", text: "别点亮红烛", forbid: "state", point: "红烛", value: "on", carrier: "红烛", tell: "烛灭之前，别让她看见光", punish: "fail", activeFrom: 1, activeUntil: 2 },
      { id: "r_room", text: "别进婚房", forbid: "area", carrier: "婚房", tell: "门外对联「新人未至」", punish: "fail", activeFrom: 1, activeUntil: 2 },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 240, carrier: "环境", tell: "喜帖落款是一炷香", punish: "fail" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "划痕墙：回来的路会变长", punish: "fail" },
    ],
  },
  {
    keys: ["医院", "住院", "病", "医护", "停电"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "走廊尽头", tell: "墙上写着「静默病房」", punish: "fail" },
      { id: "r_touch", text: "别乱动这里的东西", forbid: "touch", carrier: "病床", tell: "床头卡被人反复描过", punish: "fail" },
      { id: "r_area", text: "别进那间病房", forbid: "area", carrier: "病房", tell: "门牌上写着 404", punish: "fail" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 300, carrier: "环境", tell: "值班表上的日期停在那天", punish: "fail" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "走廊的箭头越走越乱", punish: "fail" },
    ],
  },
  {
    keys: ["学校", "教学", "学生", "铃"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "走廊", tell: "黑板角落写着「别出声」", punish: "fail" },
      { id: "r_touch", text: "别乱动这里的东西", forbid: "touch", carrier: "课桌", tell: "抽屉里塞着纸条", punish: "fail" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 270, carrier: "环境", tell: "挂钟停在放学那一刻", punish: "fail" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "楼梯口的楼层牌在变", punish: "fail" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "储物柜", tell: "柜门上的编号只留了一个", punish: "fail" },
    ],
  },
  {
    keys: ["矿", "巷", "矿井", "岔口", "水厂", "泵", "闸"],
    rules: [
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "岔口的灯一直给你指着来路", punish: "fail" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 240, carrier: "环境", tell: "矿灯的油快烧完了", punish: "fail" },
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "环境", tell: "墙上写着「塌方前禁声」", punish: "fail" },
      { id: "r_area", text: "别进那条巷", forbid: "area", carrier: "塌方巷", tell: "巷口立着封条", punish: "fail" },
    ],
  },
  {
    keys: ["超市", "商场", "货架", "收银", "便利店"],
    rules: [
      { id: "r_loot", text: "别开那些货箱", forbid: "loot", carrier: "货箱", tell: "收银台小票：只取一件", punish: "fail" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "货箱", tell: "货架上的空位只有一个", punish: "fail" },
      { id: "r_state", text: "别点亮招牌", forbid: "state", point: "招牌灯", value: "on", carrier: "招牌灯", tell: "灯亮了她就知道有人", punish: "fail" },
      { id: "r_noise", text: "别出声", forbid: "noise", carrier: "环境", tell: "广播反复播同一句话", punish: "fail" },
    ],
  },
];

/** ★ 规则配方（forbid → 默认文案/线索/惩罚/参数）——AI 给的规则缺字段时按它补齐 */
const DUNGEON_WEIRD_RECIPE: Record<string, { text: string; tell: string; punish: string; limit?: number; value?: string }> = {
  noise: { text: "别出声", tell: "墙上贴着「噤声」，纸人嘴上封了纸条", punish: "fail" },
  loot: { text: "别开那些{C}", tell: "有人临走前留了话：别动它们", punish: "fail" },
  count: { text: "最多只开{C}个", tell: "箱子上贴着编号，只取一件", punish: "fail", limit: 1 },
  state: { text: "别点亮{C}", tell: "纸条：烛灭之前，别让她看见光", punish: "fail", value: "on" },
  area: { text: "别进{C}", tell: "门帘上写着「未至」", punish: "fail" },
  timer: { text: "别待太久", tell: "墙上有个倒计时，或者一炷香", punish: "fail", limit: 240 },
  back: { text: "别往回走", tell: "墙上的划痕在反向计数", punish: "fail" },
  touch: { text: "别乱动这里的东西", tell: "每件东西上都贴了封条", punish: "fail" },
};

/** ★ 副本规则条目（带判定参数 + ★ 规则五元组的三个新字段） */
interface DungeonRuleItem {
  id: string;
  text: string;
  forbid: string;
  /** timer 限时秒数 / count 限开箱数 */
  limit?: number;
  /** area 禁区矩形（**世界坐标**，米） */
  area?: { x: number; y: number; w: number; h: number };
  /** state 规则：禁止被切换到的物件名 */
  point?: string;
  /** state 规则：禁止的目标状态（on/off） */
  value?: string;
  /* ---------- ★ 规则五元组（2026-12-15，诡异副本.增强.v2.详细.md §2.3） ---------- */
  /** 载体：谁在守这条规矩（物件名 / 空间名 / 敌人名 / "环境"） */
  carrier?: string;
  /** 线索：玩家从哪能看出这条规矩（环境叙事，HUD 上展示） */
  tell?: string;
  /** 惩罚：fail 立刻失败 / hp 扣血继续 / boss_wake 提前唤醒 */
  punish?: "fail" | "hp" | "boss_wake";
  /** 生效阶段区间（boss 分阶段时规则会变） */
  activeFrom?: number;
  activeUntil?: number;
}

/* ============================================================
   ★ 诡异副本内核（2026-12-15，诡异副本.增强.v2.详细.md §2）
   ------------------------------------------------------------
   三层诡异模型：
     设定层 setting（来源/真相/心结）→ 规则层 rules（五元组）→ 表现层（实体/剧情/结局）
   宿主负责**执行**：灌上下文、跑规则、算阶段、结算结局矩阵。
   内容层（设定/文案/配方）在前端 dungeonWeird.ts 与提示词里。
   ============================================================ */

/** 诡异结局档位顺序（SSS → D，取第一个达成的） */
const DUNGEON_WEIRD_RANKS = ["SSS", "SS", "S", "A", "B", "C", "D"];

/** 按 origin 关键词取题材规则组（都不匹配 → 通用兜底三条） */
function dungeonWeirdRulesByOrigin(origin: string): any[] {
  const o = str(origin);
  for (const g of DUNGEON_WEIRD_THEME_RULES) {
    if (g.keys.some((k) => o.includes(k))) return g.rules.map((r) => ({ ...r }));
  }
  return DUNGEON_WEIRD_DEFAULT_RULES.map((r) => ({ ...r }));
}

/**
 * 取副本的诡异块（spec.weird）——老档没有就返回 null（按普通诡异副本跑，向后兼容）。
 */
function dungeonWeirdOf(spec: any): any | null {
  const w = (spec as any)?.weird;
  if (!w || typeof w !== "object") return null;
  return w;
}

/**
 * 归一化诡异块：把 AI/清单里的写法收成宿主内部结构。
 * ★ 数值一律**程序算**（LLM 只给名字与描述），避免 AI 给 boss 血量 99999。
 */
function normalizeDungeonWeird(w: any, dangerLv: number): any | null {
  if (!w || typeof w !== "object") return null;
  const lv = Math.max(1, Math.min(3, Math.round(num(dangerLv, 1))));
  const setting = (w.setting && typeof w.setting === "object") ? w.setting : {};
  const origin = str(setting.origin).slice(0, 80);
  const heart = str(setting.heart).slice(0, 60);
  const truth = (Array.isArray(setting.truth) ? setting.truth : [])
    .map((t: any) => str(t).slice(0, 60)).filter(Boolean).slice(0, 3);
  if (!origin && !heart && !truth.length) return null;

  const truths = (Array.isArray(w.truths) ? w.truths : [])
    .filter((t: any) => t && (str(t.name) || str(t.id)))
    .slice(0, 4)
    .map((t: any, i: number) => ({
      id: str(t.id) || `t${i + 1}`,
      name: str(t.name).slice(0, 20) || `线索${i + 1}`,
      desc: str(t.desc).slice(0, 60),
      at: (t.at && typeof t.at === "object") ? { x: num(t.at.x, 0), y: num(t.at.y, 0) } : undefined,
    }));

  // ★ boss：数值程序算（hp = 300 + 120×dangerLv，atk = 12 + 6×dangerLv，level = 8 + 2×dangerLv）
  const b0 = (w.boss && typeof w.boss === "object") ? w.boss : null;
  const boss = b0 ? {
    id: str(b0.id).slice(0, 24) || "boss",
    name: str(b0.name).slice(0, 20) || "诡异",
    desc: str(b0.desc).slice(0, 60),
    entityType: str(b0.entityType).toUpperCase() || "ZOMBIE",
    hp: Math.max(60, Math.round(300 + 120 * lv)),
    atk: Math.max(4, Math.round(12 + 6 * lv)),
    level: Math.max(2, Math.round(8 + 2 * lv)),
    at: (b0.at && typeof b0.at === "object") ? { x: num(b0.at.x, 0), y: num(b0.at.y, 0) } : undefined,
    // ★ 实体形象图（AI 生成立绘）：前端按「dungeon-weird:<插件内相对路径>」协议加载
    sprite: str(b0.sprite).slice(0, 200) || undefined,
    weakAfter: Math.max(1, Math.min(4, Math.round(num(b0.weakAfter, 3)))),
    phases: normalizeDungeonPhases(b0.phases),
    onKill: (b0.onKill && typeof b0.onKill === "object")
      ? { drop: str(b0.onKill.drop).slice(0, 20) || "残片", count: Math.max(1, Math.min(3, Math.round(num(b0.onKill.count, 1)))) }
      : undefined,
  } : null;

  const mobs = (Array.isArray(w.mobs) ? w.mobs : [])
    .filter((m: any) => m && (str(m.name) || str(m.id)))
    .slice(0, 5)
    .map((m: any, i: number) => ({
      id: str(m.id).slice(0, 24) || `m${i + 1}`,
      name: str(m.name).slice(0, 20) || "诡异",
      desc: str(m.desc).slice(0, 60),
      entityType: str(m.entityType).toUpperCase() || "GOBLIN",
      hp: Math.max(10, Math.round(30 + 20 * lv)),
      atk: Math.max(2, Math.round(4 + 2 * lv)),
      level: Math.max(1, Math.round(2 + lv)),
      count: Math.max(1, Math.min(4, Math.round(num(m.count, 1)))),
      onHit: str(m.onHit).slice(0, 12) || undefined,
      onHitPoint: str(m.onHitPoint).slice(0, 24) || undefined,
      // ★ onHit 的惩罚形态：默认 hp（渐进）——被 roaming 怪撞一下就立刻失败太狠
      onHitPunish: (["fail", "hp", "boss_wake"].includes(str(m.onHitPunish)) ? str(m.onHitPunish) : "hp"),
      at: (m.at && typeof m.at === "object") ? { x: num(m.at.x, 0), y: num(m.at.y, 0) } : undefined,
      // ★ 实体形象图（AI 生成立绘）
      sprite: str(m.sprite).slice(0, 200) || undefined,
    }));

  const npcs = (Array.isArray(w.npcs) ? w.npcs : [])
    .filter((n: any) => n && (str(n.name) || str(n.id)))
    .slice(0, 4)
    .map((n: any, i: number) => ({
      id: str(n.id).slice(0, 24) || `n${i + 1}`,
      name: str(n.name).slice(0, 20) || "无名者",
      desc: str(n.desc).slice(0, 60),
      at: (n.at && typeof n.at === "object") ? { x: num(n.at.x, 0), y: num(n.at.y, 0) } : undefined,
      // ★ 实体形象图（AI 生成立绘）
      sprite: str(n.sprite).slice(0, 200) || undefined,
    }));

  const areas = (Array.isArray(w.areas) ? w.areas : [])
    .filter((a: any) => a && str(a.name))
    .slice(0, 4)
    .map((a: any, i: number) => ({
      id: str(a.id).slice(0, 24) || `area${i + 1}`,
      name: str(a.name).slice(0, 20),
      x: num(a.x, 0), y: num(a.y, 0),
      w: Math.max(1, Math.round(num(a.w, 6))),
      h: Math.max(1, Math.round(num(a.h, 6))),
    }));

  const endings = (Array.isArray(w.endings) ? w.endings : [])
    .filter((e: any) => e && str(e.rank))
    .slice(0, 7)
    .map((e: any) => ({
      rank: str(e.rank).toUpperCase().slice(0, 3),
      label: str(e.label).slice(0, 16) || str(e.rank),
      need: (e.need && typeof e.need === "object") ? {
        truths: e.need.truths != null ? Math.max(0, Math.round(num(e.need.truths, 0))) : undefined,
        choice: str(e.need.choice).slice(0, 24) || undefined,
        bossKilled: e.need.bossKilled === true ? true : undefined,
        surviveSec: e.need.surviveSec != null ? Math.max(0, Math.round(num(e.need.surviveSec, 0))) : undefined,
        interacts: e.need.interacts != null ? Math.max(0, Math.round(num(e.need.interacts, 0))) : undefined,
      } : undefined,
      reward: (Array.isArray(e.reward) ? e.reward : [])
        .filter((r: any) => r && str(r.name))
        .slice(0, 3)
        .map((r: any) => ({ name: str(r.name).slice(0, 20), count: Math.max(1, Math.min(9, Math.round(num(r.count, 1)))) })),
      text: str(e.text).slice(0, 120),
    }));

  const story = (w.story && typeof w.story === "object") ? {
    intro: (w.story.intro && typeof w.story.intro === "object")
      ? { who: str(w.story.intro.who).slice(0, 20) || "入场", text: str(w.story.intro.text).slice(0, 200) }
      : undefined,
    beats: (Array.isArray(w.story.beats) ? w.story.beats : [])
      .filter((b: any) => b && str(b.text))
      .slice(0, 8)
      .map((b: any, i: number) => ({
        seq: Math.max(0, Math.round(num(b.seq, i))),
        at: (b.at && typeof b.at === "object") ? b.at : undefined,
        who: str(b.who).slice(0, 20) || "？？？",
        text: str(b.text).slice(0, 200),
      })),
    choice: (w.story.choice && typeof w.story.choice === "object" && Array.isArray(w.story.choice.options))
      ? {
        who: str(w.story.choice.who).slice(0, 20) || "？？？",
        text: str(w.story.choice.text).slice(0, 200),
        // ★ point：心结点的物件名 —— 心结点常常和某条真相碎片是**同一个物件**
        //   （红衣新娘的「铜镜」既是真相也是心结）。玩家先收真相再来互动时，
        //   宿主要靠这个字段把交互回落到心结三选项，否则心结永远触发不了。
        point: str(w.story.choice.point).slice(0, 24) || undefined,
        options: w.story.choice.options.filter((o: any) => o && str(o.text)).slice(0, 4)
          .map((o: any, i: number) => ({ id: str(o.id).slice(0, 24) || `opt${i + 1}`, text: str(o.text).slice(0, 40) })),
      }
      : undefined,
  } : undefined;

  return {
    setting: { origin, heart, truth, tell: str(setting.tell).slice(0, 120) },
    truths,
    boss,
    mobs,
    npcs,
    areas,
    rules: Array.isArray(w.rules) ? w.rules : [],
    endings,
    story,
    surviveSec: Math.max(10, Math.min(600, Math.round(num(w.surviveSec, 60)))),
  };
}

/** boss 阶段表归一化（至少两档：p1 免疫 → 最后阶段可杀） */
function normalizeDungeonPhases(raw: any): any[] {
  const list = Array.isArray(raw) ? raw.filter((p: any) => p && typeof p === "object") : [];
  const out = list.slice(0, 4).map((p: any, i: number) => ({
    id: str(p.id).slice(0, 12) || `p${i + 1}`,
    until: Math.max(1, Math.round(num(p.until, i + 1))),
    immune: p.immune === true,
    reduce: Math.max(0, Math.min(0.95, num(p.reduce, 0))),
    desc: str(p.desc).slice(0, 60),
  }));
  if (!out.length) {
    return [
      { id: "p1", until: 1, immune: true, reduce: 0, desc: "她只是站着，谁也伤不了她" },
      { id: "p2", until: 2, immune: false, reduce: 0.9, desc: "伤害几乎打不动" },
      { id: "p3", until: 99, immune: false, reduce: 0, desc: "现在可以杀死她了" },
    ];
  }
  // 最后一档必须可杀（否则玩家永远打不死 → 副本无解）
  const last = out[out.length - 1];
  last.immune = false;
  last.reduce = 0;
  return out;
}


/* ============================================================
   ★ 副本坐标归一化（2026-12-15）
   ------------------------------------------------------------
   副本设计单里坐标有两种口径，早期数据**混用**：
     · 世界坐标（米）：x ∈ [-W/2, W/2]，y ∈ [-1-H/2, H/2]
     · Tiled 图块坐标（格）：x ∈ [0, W-1]，y ∈ [0, H-1]
   （1 格 = 1 米，所以尺寸 w/h 与半径 r 两种口径数值相同，**只需换算中心点**。）

   运行时一律按世界坐标判定 → 图块坐标的目标落在地图外 →
   探索目标永远摸不到 → 副本奖励永不发（实测 weirdCorridor at={28,4}）。

   判定口径（dungeonToWorld）：
     ① 落在世界范围内 → 已是世界坐标（歧义时优先世界，兼容既有 6 个正确数据）
     ② 否则落在图块范围内 → 按图块换算：world = tile - W/2 , tile.y - 1 - H/2
        （与 mapConfig.ts 的 spawn 换算同口径）
   ============================================================ */

/** 取副本地图尺寸（宽高，单位=格） */
function dungeonSpecSize(spec: any): { W: number; H: number } {
  const W = Math.round(num((spec as any)?.width, 0));
  const H = Math.round(num((spec as any)?.height, 0));
  return { W: W > 0 ? W : 0, H: H > 0 ? H : 0 };
}

/**
 * 把副本设计单里的坐标统一成**世界坐标**（米）。
 * @param spec 副本 spec（含 width/height）
 */
function dungeonToWorld(spec: any, x: number, y: number): { x: number; y: number } {
  const wx = num(x, 0);
  const wy = num(y, 0);
  const { W, H } = dungeonSpecSize(spec);
  if (!W || !H) return { x: wx, y: wy };
  const halfW = W / 2;
  const halfH = H / 2;
  // ① 世界坐标范围内 → 直接用（歧义优先世界）
  if (Math.abs(wx) <= halfW + 0.01 && Math.abs(wy) <= halfH + 0.01) return { x: wx, y: wy };
  // ② 图块坐标范围内 → 换算成世界坐标
  if (wx >= -0.01 && wx <= W - 0.99 && wy >= -0.01 && wy <= H - 0.99) {
    return { x: wx - halfW, y: wy - 1 - halfH };
  }
  return { x: wx, y: wy };
}

/**
 * ★ explore 目标是否「走到出口即达成」（2026-12-15）
 * 「走到走廊尽头」这类目标，其落点就是出口 → 玩家在出口触发离开副本时，
 * 可能没来得及让 tick 跑完探索判定 → 这里按「离出口够近」兜底算完成。
 */
function dungeonExploreExitDone(spec: any, et: any): number {
  const exits = Array.isArray((spec as any)?.exits) ? (spec as any).exits : [];
  const e0 = exits[0];
  if (!e0 || !et || !et.at) return 0;
  const d = Math.hypot(num(e0.x, 0) - num(et.at.x, 0), num(e0.y, 0) - num(et.at.y, 0));
  return d <= num(et.at.r, 3) + 2 ? 1 : 0;
}

/* ============================================================
   ★ 副本天气机制（2026-12-15，v0.7.0）
   ------------------------------------------------------------
   天气/时段不只改色调，还有**玩法修正**（只对副本内生效）：
     夜/深夜 → 敌人攻击 +20%（夜袭）
     雨      → 玩家攻击 -15%（器械湿滑）
     雾      → 敌人攻击 -10%（它也看不清你）
     雪      → 玩家攻击 -10%（手冷）
     沙尘    → 双方 -10%（谁都睁不开眼）
     晴/正午/室内 → 无修正
   进副本时算好存 state.dungeonWeather；damage() 入口与玩家普攻结算处消费。
   ============================================================ */

/** 按天气/时段算副本内的攻防修正 */
function dungeonWeatherMods(weather: string, time: string): { playerAtkMul: number; enemyAtkMul: number } {
  const w = str(weather);
  const t = str(time);
  let pMul = 1;
  let eMul = 1;
  if (/夜|深夜/.test(t)) eMul += 0.2;
  if (/雨/.test(w)) pMul -= 0.15;
  if (/雾/.test(w)) eMul -= 0.1;
  if (/雪/.test(w)) pMul -= 0.1;
  if (/沙尘/.test(w)) { pMul -= 0.1; eMul -= 0.1; }
  return { playerAtkMul: Math.max(0.5, pMul), enemyAtkMul: Math.max(0.5, eMul) };
}

/** 当前副本的天气修正（不在副本里返回 null） */
function dungeonWeatherOf(s: FieldSurvivalState): { playerAtkMul: number; enemyAtkMul: number } | null {
  const w = (s as any).dungeonWeather;
  return (w && typeof w === "object") ? w : null;
}

function dungeonRules(s: FieldSurvivalState): DungeonRuleItem[] {
  const list = (s as any).dungeonRules;
  const all = Array.isArray(list) ? (list as DungeonRuleItem[]) : [];
  // ★ 阶段过滤（2026-12-15）：规则带 activeFrom/activeUntil → boss 换阶段时规则会变。
  //   典型：红衣新娘 p3 之后「别点亮红烛 / 别进婚房」失效（她不再需要仪式保护）。
  const ph = dungeonBossPhase(s);
  return all.filter((r: any) => {
    const from = Math.round(num((r as any).activeFrom, 0));
    const until = Math.round(num((r as any).activeUntil, 0));
    if (from > 0 && ph < from) return false;
    if (until > 0 && ph > until) return false;
    return true;
  });
}

/** 已收集的真相碎片数 */
function dungeonTruthCount(s: FieldSurvivalState): number {
  const list = (s as any).dungeonTruths;
  if (!Array.isArray(list)) return 0;
  return list.filter((t: any) => t && t.got === true).length;
}

/**
 * ★ boss 阶段（由「已收集真相碎片数」驱动）：
 *   阶段 i 生效条件 = 真相数 ≤ phases[i].until
 *   （p1 until=1 → 真相 0~1；p2 until=2 → 真相 2；p3 until=99 → 真相 ≥3）
 * 没有 boss 的副本恒为 1。
 * ★ 2026-12-15 修正：原来这里只按真相数算，导致「违规惩罚 boss_wake」推进的阶段
 *   在下一次收真相时被**算回去**（提前唤醒白醒了）。现在把唤醒次数记在
 *   state.dungeonBossWake 里，有效阶段 = max(真相阶段, 1+唤醒次数)。
 */
function dungeonBossPhase(s: FieldSurvivalState): number {
  const w = (s as any).dungeonWeird;
  const phases = Array.isArray(w?.boss?.phases) ? (w.boss.phases as any[]) : [];
  if (!phases.length) return 1;
  const truths = dungeonTruthCount(s);
  let base = phases.length;
  for (let i = 0; i < phases.length; i++) {
    const until = Math.max(1, Math.round(num(phases[i]?.until, i + 1)));
    if (truths <= until) { base = i + 1; break; }
  }
  const wake = Math.max(0, Math.round(num((s as any).dungeonBossWake, 0)));
  return Math.max(base, Math.min(phases.length, 1 + wake));
}

/** 当前 boss 阶段的战斗参数（免疫 / 减免 / 描述） */
function dungeonBossPhaseInfo(s: FieldSurvivalState): { phase: number; immune: boolean; reduce: number; desc: string } {
  const w = (s as any).dungeonWeird;
  const phases = Array.isArray(w?.boss?.phases) ? (w.boss.phases as any[]) : [];
  const ph = dungeonBossPhase(s);
  const p = phases[Math.min(ph, phases.length) - 1] || {};
  return {
    phase: ph,
    immune: p.immune === true,
    reduce: Math.max(0, Math.min(0.95, num(p.reduce, 0))),
    desc: str(p.desc),
  };
}

/**
 * ★ 检查是否触犯了副本规则。
 * @param forbid 触发类型（noise/loot/touch/back/timer/area/count/state）
 * @param detail 补充说明（写进事件流）
 * @param opts   point/value：state 类规则要匹配到具体物件与目标状态
 * @returns true = **副本真的失败了**（调用方据此中止后续动作）；
 *          false = 没违规，或违规了但惩罚不是 fail（hp / boss_wake → 继续玩）
 */
function checkDungeonRule(s: FieldSurvivalState, forbid: string, detail = "", opts?: { point?: string; value?: string; punish?: string; id?: string; readOnly?: boolean }): boolean {
  const hit = dungeonRules(s).find((r) => {
    // ★ 2026-12-18：规则语义兜底（loot+「只取 N 件」→ count）→ 运行时也纠正，
    //   老档里选错 forbid 的规则不会再让玩家第一次交互就失败。
    const _sem = normalizeRuleForbid(r);
    if (_sem.forbid !== String(forbid)) return false;
    if (opts?.id != null && str(r.id) !== str(opts.id)) return false;
    if (forbid === "state") {
      if (opts?.point != null && str(r.point) !== str(opts.point)) return false;
      if (opts?.value != null && str(r.value) !== str(opts.value)) return false;
    }
    // ★ 2026-12-18：touch 规则的**物件指向**（AI 写「别掀报纸看日期」时带 point=报纸）
    //   · 规则点名了物件 → 只对那个物件生效（点广告不该被判违规）
    //   · 规则没点名 → 泛指「什么都别碰」
    //   · readOnly（只读型交互：读报纸/看广告）→ 泛指的 touch 不算违规，
    //     只有点名了该物件的规则才算（「别掀报纸」→ 点报纸仍违规）
    if (forbid === "touch") {
      if (opts?.readOnly) {
        if (r.point == null || str(r.point) !== str(opts.point || "")) return false;
      } else if (opts?.point != null && r.point != null && str(r.point) !== str(opts.point)) {
        return false;
      }
    }
    // ★ 2026-12-21：loot 规则也要按 point 物件指向（与 touch 同款）。
    //   实测：「别往窗外看车辙」(forbid=loot, point=窗) 命中了「打开白瓷咖啡杯」→ 任何拾取都被误判违规。
    //   规则点名了物件 → 只对该物件生效；没点名 → 泛指「什么都别拿」。
    if (forbid === "loot") {
      if (opts?.point != null && r.point != null && str(r.point) !== "" && str(r.point) !== str(opts.point)) {
        return false;
      }
    }
    return true;
  });
  if (!hit) return false;
  const text = String(hit.text || "违反了这里的规矩");
  // ★ 惩罚形态（2026-12-15）：fail 立刻失败 / hp 扣血继续 / boss_wake 提前唤醒。
  //   opts.punish 可覆盖（怪的 onHit 触发时用它做渐进惩罚）。
  const punish = (opts?.punish || str(hit.punish) || "fail") as "fail" | "hp" | "boss_wake";
  const pe = playerEntity(s);
  const viol = (s as any).dungeonViolations;
  if (Array.isArray(viol)) viol.push({ id: hit.id, text, at: Date.now(), punish });

  if (punish === "hp") {
    // 渐进惩罚：扣血但继续玩（玩家还能读线索、找解法）
    const dmg = Math.max(1, Math.round(num(pe?.maxHp, 100) * 0.15));
    if (pe) {
      pe.hp = clamp(num(pe.hp, 100) - dmg, 0, num(pe.maxHp, 100));
      floater(s, `-${dmg}`, pe.x, pe.y - 1.6, { kind: "damage", color: "#ff5a5a" });
    }
    pushEvent(s, `你违反了「${text}」${detail ? "：" + detail : ""}（代价：${dmg} 点血）`);
    return false;    // 没失败 → 调用方继续
  }
  if (punish === "boss_wake") {
    // 渐进惩罚：把 boss 提前推进一个阶段（仪式被打断，她醒了）
    const cur = Math.max(0, Math.round(num((s as any).dungeonBossWake, 0)));
    (s as any).dungeonBossWake = cur + 1;
    (s as any).dungeonBossPhase = dungeonBossPhase(s);
    pushEvent(s, `你违反了「${text}」${detail ? "：" + detail : ""}——有什么东西醒了`);
    const pe2 = playerEntity(s);
    if (pe2) floater(s, "她醒了", pe2.x, pe2.y - 1.6);
    return false;
  }

  pushEvent(s, `你违反了「${text}」${detail ? "：" + detail : ""}`);
  if (pe) floater(s, "违规！", pe.x, pe.y - 1.6);
  failDungeon(s, text);
  return true;
}

/**
 * ★ 2026-12-21：explore 目标按「交互」推进。
 *   之前 explore 目标只有 at/zone 位置检查点（step() 里）能推进；
 *   AI 生成的目标不带坐标（at=null/zone=null）→ 永远 0/N、永远完不成（实测「与店员和顾客交谈」聊过店员仍 got=0）。
 *   规则：
 *     · 只有**没有 at/zone** 的 explore 目标走这里（位置型检查点仍由 step() 判定）；
 *     · 目标带 interact 字段 → 与交互点名精确匹配；否则按描述词命中：
 *       描述包含交互名（或反之）、或对话类型词+dialog / 拾取类型词+loot。
 * @param ptype 交互类型 dialog|loot|explore
 */
function longestCommonSubLen(a: string, b: string): number {
  if (!a || !b) return 0;
  const m = a.length, n = b.length;
  let best = 0;
  const dp = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    for (let j = n; j >= 1; j--) {
      if (a[i - 1] === b[j - 1]) {
        dp[j] = dp[j - 1] + 1;
        if (dp[j] > best) best = dp[j];
      } else dp[j] = 0;
    }
  }
  return best;
}

function bumpExploreTargetsByInteract(s: FieldSurvivalState, name: string, ptype: string): void {
  const list = Array.isArray((s as any).dungeonExploreTargets) ? ((s as any).dungeonExploreTargets as any[]) : [];
  if (!list.length) return;
  const nm = str(name);
  if (!nm || !ptype) return;
  let hitDesc = "";
  let hitGot = 0;
  let hitNeed = 1;
  for (const t of list) {
    if (!t) continue;
    if (t.at || t.zone) continue;          // 位置型检查点仍由 step() 判定
    const need = Math.max(1, Math.round(num(t.need, 1)));
    const got = Math.round(num(t.got, 0));
    if (got >= need) continue;
    const desc = str(t.desc);
    const rel = str(t.interact);
    if (rel) {
      // 显式关联：只认指定互动点
      if (rel !== nm) continue;
    } else {
      // 无显式关联：描述与交互点名的**公共子串 ≥2 字**才计入
      //   （「与店员和顾客交谈」↔「擦杯店员」共享「店员」；
      //    「听完唱机一首黑胶」↔「黑胶唱机」共享「黑胶」/「唱机」）
      if (longestCommonSubLen(desc, nm) < 2) continue;
    }
    t.got = Math.min(need, got + 1);
    hitDesc = desc || nm;
    hitGot = t.got;
    hitNeed = need;
  }
  if (hitDesc) {
    pushEvent(s, `摸清了「${hitDesc}」（${hitGot}/${hitNeed}）`);
    if (hitGot >= hitNeed) {
      const pl = playerEntity(s);
      floater(s, "摸清了", pl?.x ?? 0, (pl?.y ?? 0) - 1.6);
    }
  }
}

/**
 * ★ 结局矩阵匹配（2026-12-15）：按 SSS→D 顺序取**第一个全部达成**的档位。
 * @param e     结局定义
 * @param stats 统计：{truths, choice, bossKilled, survivedSec, interacts}
 */
function dungeonEndingMatch(e: any, stats: { truths: number; choice: string; bossKilled: boolean; survivedSec: number; interacts: number }): boolean {
  const need = (e && typeof e.need === "object") ? e.need : {};
  if (need.truths != null && stats.truths < Math.max(0, Math.round(num(need.truths, 0)))) return false;
  if (need.choice != null && stats.choice !== str(need.choice)) return false;
  if (need.bossKilled === true && !stats.bossKilled) return false;
  if (need.surviveSec != null && stats.survivedSec < Math.max(0, Math.round(num(need.surviveSec, 0)))) return false;
  if (need.interacts != null && stats.interacts < Math.max(0, Math.round(num(need.interacts, 0)))) return false;
  return true;
}

/** 结局档位排序（SSS → D） */
function dungeonSortEndings(list: any[]): any[] {
  return list.slice().sort((a: any, b: any) => {
    const ia = DUNGEON_WEIRD_RANKS.indexOf(str(a?.rank).toUpperCase());
    const ib = DUNGEON_WEIRD_RANKS.indexOf(str(b?.rank).toUpperCase());
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}


/**
 * ★ 副本失败：清副本内部实体 → 切回进入前的路段 → 送回原坐标 → 清上下文（不发奖励）。
 * 复用退出流程的口径（returnPoint 在 dungeonContext 里）。
 */
function failDungeon(s: FieldSurvivalState, reason: string): void {
  const dc = (s as any).dungeonContext as any;
  if (!dc) return;
  const rp = (dc.returnPoint || {}) as Record<string, any>;
  clearDungeonEntities(s, String(dc.key || ""));
  const target = str(rp.fromLevel) || s.levelName || "";
  s.levelName = target;
  (s as any)._levelAt = target;
  (s as any)._travelPending = true;
  handleLevelChange(s, false);
  const vehList = Array.isArray(rp.vehicles) ? (rp.vehicles as any[]) : [];
  for (const v of vehList) {
    const e = s.entities.find((x) => String(x.id) === str(v.id));
    if (!e) continue;
    e.x = num(v.x, e.x);
    e.y = num(v.y, e.y);
    (e as any).mapName = target;
  }
  (s as any).dungeonContext = null;
  (s as any).dungeonRules = [];
  (s as any).dungeonViolations = [];
  (s as any).dungeonOpened = {};
  (s as any)._dungeonBackDist = 0;
  // ★ 失败也要有结算（rank=D「被规矩请出去了」——前端弹结算面板）
  const _ft = (s as any).dungeonTruths;
  const _enteredAt = num((s as any)._dungeonEnteredAt, 0);
  (s as any).dungeonResult = {
    // ★ 2026-12-15：唯一时间戳 —— 前端靠它区分「同一份结算的重复推送」和「新的结算」，
    //   否则每帧全量回写 state 时结算面板会弹了又弹（关不掉）。
    at: Date.now(),
    rank: "D",
    label: "被规矩请出去",
    text: `你违反了「${reason}」，被送了回来。`,
    reward: [],
    stats: {
      truths: Array.isArray(_ft) ? _ft.filter((t: any) => t?.got).length : 0,
      // ★ 真相碎片总数（结算面板的分母）——缺了面板会回退成「收集数/收集数」
      //   显示成假的「2/2」（2026-12-16 实测：真相 2/3 却显示 2/2）。
      truthsTotal: Array.isArray(_ft) ? _ft.length : 0,
      choice: str((s as any).dungeonChoice),
      bossKilled: (s as any).dungeonBossKilled === true,
      // ★ 存活秒数：原来硬编码 0 → 面板显示「存活 0 秒」，
      //   与实际在副本里待的时长完全不符（2026-12-16 实测待了 161 秒却显示 0）。
      survivedSec: _enteredAt > 0 ? Math.max(0, Math.round((Date.now() - _enteredAt) / 1000)) : 0,
      interacts: Math.round(num((s as any).dungeonInteracts, 0)),
    },
    gap: "",
  };
  // ★ 诡异上下文（失败时也要清，别把 boss/真相残留到下一个副本）
  (s as any).dungeonWeird = null;
  (s as any).dungeonTruths = [];
  (s as any).dungeonChoice = "";
  (s as any).dungeonBossPhase = 1;
  (s as any).dungeonBossWake = 0;
  (s as any).dungeonBossKilled = false;
  (s as any).dungeonInteracts = 0;
  s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
  issueTeleport(s, {
    mapName: target,
    x: num(rp.fromX, 0),
    y: num(rp.fromY, 0),
    name: str(rp.fromLevel) || "原路段",
    rev: s.sysRevision,
  });
  void persistSys(ctxRef(), s).catch(() => {});
}

/* ============================================================
   ★ 空间副本：邀请应答 + 好感度（2026-12-14 副本设计.详细.md §5.3 / §4.5，M3b+M4）
   ------------------------------------------------------------
   · 邀请【已定】= 角色有拒绝权（走 AI 应答，拒绝就不来）；
   · 好感度【已定】= 先写插件自己的存储（convoy_affinity），后同步宿主角色卡（M5）；
   · 关系档位阈值（可配）：stranger 0 / acquaintance 15 / friend 40 / partner 70。
   ============================================================ */
const SPACE_INVITE_AGENT = "convoy-doomsday-space-invite";
const SPACE_INVITE_TIMEOUT_MS = 60000;
/** 关系档位阈值（value ≥ 阈值即进档，取最高的那个） */
const AFFINITY_TIERS: Array<{ tier: string; min: number }> = [
  { tier: "partner", min: 70 },
  { tier: "friend", min: 40 },
  { tier: "acquaintance", min: 15 },
  { tier: "stranger", min: 0 },
];

/** 邀请应答 agent：角色决定是否答应进空间副本。失败 = 婉拒（有拒绝权是玩法核心）。 */
async function generateSpaceInviteAI(
  context: PluginGameContext | undefined,
  p: { roleName?: string; traits?: string; spaceTitle?: string; spaceDesc?: string; playerName?: string },
): Promise<{ agree: boolean; reply: string }> {
  const run = context?.tsApi?.agent?.run;
  const fallback = { agree: false, reply: "（对方没回应…也许没听清）" };
  if (!run) return fallback;
  const userPrompt = [
    `【角色名】${str(p.roleName, "对方")}`,
    `【角色特质】${str(p.traits, "（无）")}`,
    `【邀请空间】${str(p.spaceTitle, "某处")}：${str(p.spaceDesc, "").slice(0, 120)}`,
    `【邀请人】${str(p.playerName, "玩家")}`,
    "请以该角色身份决定是否答应邀请，并按系统提示词输出 JSON。",
  ].join("\n");
  try {
    const r = await withTimeout(
      run(SPACE_INVITE_AGENT, {
        systemPrompt: PROMPT_CONVOY_SPACE_INVITE, userPrompt,
        channel: "text", timeoutMs: SPACE_INVITE_TIMEOUT_MS,
      }),
      SPACE_INVITE_TIMEOUT_MS,
      `邀请应答超时（>${Math.round(SPACE_INVITE_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return fallback;
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const doc: any = JSON.parse(raw || "{}");
    return { agree: !!doc?.agree, reply: str(doc?.reply, "").slice(0, 60) || fallback.reply };
  } catch {
    return fallback;
  }
}

/** 读好感度表（convoy_affinity；缺失返回空表） */
async function loadAffinity(context: PluginGameContext | undefined): Promise<Record<string, any>> {
  try {
    const v = await context?.tsApi?.pluginData?.get?.("convoy_affinity");
    return (v && typeof v === "object") ? v : {};
  } catch { return {}; }
}

/** 写好感度表 */
async function saveAffinity(context: PluginGameContext | undefined, table: Record<string, any>): Promise<void> {
  try { await context?.tsApi?.pluginData?.set?.("convoy_affinity", table); } catch { /* 落库失败不阻断 */ }
}

/** 关系档位：按 value 取最高命中档 */
function affinityTier(value: number): string {
  for (const t of AFFINITY_TIERS) if (value >= t.min) return t.tier;
  return "stranger";
}

/**
 * 好感度变动（M4 核心入口）。
 * delta 可正可负；每次变化写 log（最近 20 条）；档位跨档时在回执里体现。
 * ★【已定】先写插件自己的 convoy_affinity；M5 之前**不写宿主角色卡**。
 */
async function changeAffinity(
  context: PluginGameContext | undefined,
  s: FieldSurvivalState,
  roleId: string,
  delta: number,
  reason: string,
): Promise<{ value: number; tier: string; tierChanged: boolean }> {
  const table = await loadAffinity(context);
  const cur = (table[roleId] && typeof table[roleId] === "object") ? table[roleId] : {};
  const oldVal = Math.round(num(cur.value, 0));
  const val = Math.max(0, oldVal + Math.round(delta));
  const oldTier = affinityTier(oldVal);
  const newTier = affinityTier(val);
  const log = Array.isArray(cur.log) ? cur.log.slice(-19) : [];
  log.push({ at: Date.now(), delta: Math.round(delta), reason: String(reason || "").slice(0, 40), where: "space" });
  table[roleId] = { value: val, relation: newTier, lastChangeAt: Date.now(), log };
  await saveAffinity(context, table);
  // ★ M5（2026-12-14 已开通）：把好感度同步到**宿主角色卡**——
  //   借用宿主的 writeback 通道：`state.writeback.npcParameterPatches` = [{roleId, patch}]，
  //   宿主按 id/name 匹配 state.npcs 合并进 parameterCardJson（同名字段同语义沿用旧小游戏形态）。
  //   【已定口径】插件存储（convoy_affinity）是权威，这里只是**单向**同步给宿主展示用；
  //   宿主不回写、也不解释字段含义（字段名 affinity/affinityRelation 由插件定义）。
  try {
    const wb = ((s as any).writeback && typeof (s as any).writeback === "object")
      ? (s as any).writeback
      : ((s as any).writeback = {});
    const list = Array.isArray(wb.npcParameterPatches) ? wb.npcParameterPatches : (wb.npcParameterPatches = []);
    list.push({ roleId, patch: { affinity: val, affinityRelation: newTier } });
  } catch { /* 同步失败不影响插件侧好感度（已定：失败只记日志、不回滚） */ }
  return { value: val, tier: newTier, tierChanged: newTier !== oldTier };
}

/** ★ 调路段信息 agent：生成路段叙述 + 分叉路选项文案。
 *  校验：narration 为非空字符串；forks 与骨架 branch 逐条对应（数量/顺序一致）；
 *  任一不过 → ok:false（前端回落确定性文案）。
 *  修正2（2026-12-06）：narration 升级为多句详细叙述；新增 mood 氛围 / weather 天气 /
 *  time 时间 / hints 重要提示 —— 均为可选字段（缺了不判失败，前端逐字段回落）。 */
async function generateRoadsectionInfoAI(
  context: PluginGameContext | undefined,
  meta: Record<string, unknown>,
  forks: Array<Record<string, unknown>>,
): Promise<{ ok: boolean; narration?: string; mood?: string; weather?: string; time?: string; hints?: string; forks?: Array<{ branch: string; name: string; desc: string }>; error?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const userPrompt = [
    `【路段 meta】\n${JSON.stringify(meta)}`,
    `【分叉骨架 forks】\n${JSON.stringify(forks)}`,
    "请按系统提示词输出 JSON。",
  ].join("\n\n");
  try {
    const r = await withTimeout(
      run(ROADSECTION_INFO_AGENT, {
        systemPrompt: PROMPT_CONVOY_ROADSECTION_INFO, userPrompt,
        channel: "text", timeoutMs: ROADSECTION_INFO_TIMEOUT_MS,
      }),
      ROADSECTION_INFO_TIMEOUT_MS,
      `路段信息生成超时（>${Math.round(ROADSECTION_INFO_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "路段信息生成失败") };
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: "LLM 返回空" };
    let doc: any;
    try { doc = JSON.parse(raw); } catch { return { ok: false, error: "返回不是合法 JSON" }; }
    const narration = str(doc?.narration, "");
    if (!narration) return { ok: false, error: "缺 narration" };
    const got = Array.isArray(doc?.forks) ? doc.forks : [];
    if (got.length !== forks.length) return { ok: false, error: `forks 数量不符（${got.length}/${forks.length}）` };
    const built: Array<{ branch: string; name: string; desc: string }> = [];
    for (let i = 0; i < forks.length; i++) {
      const want = String(forks[i]?.branch || "");
      const g = got[i] || {};
      if (String(g.branch || "") !== want) return { ok: false, error: `forks[${i}] branch 不符` };
      const name = str(g.name, "");
      const desc = str(g.desc, "");
      if (!name) return { ok: false, error: `forks[${i}] 缺 name` };
      built.push({ branch: want, name: name.slice(0, 12), desc: desc.slice(0, 40) });
    }
    return { ok: true, narration: narration.slice(0, 400),
      mood: str(doc?.mood, "").slice(0, 20),
      weather: str(doc?.weather, "").slice(0, 12),
      time: str(doc?.time, "").slice(0, 12),
      hints: str(doc?.hints, "").slice(0, 120),
      forks: built };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/** ★ M7：调宿主生图 agent 生成路段背景图。
 *  返回 data:URL / http(s) 图片；宿主 agent 通道不可用或失败返回 ok:false（前端回落渐变天空）。 */
async function generateSegmentImageAI(
  context: PluginGameContext | undefined,
  prompt: string,
  refImages: string[],
): Promise<{ ok: boolean; image?: string; error?: string; note?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const refs = (Array.isArray(refImages) ? refImages : [])
    .map((x) => String(x || "").trim())
    .filter((x) => x.startsWith("data:") || /^https?:/i.test(x))
    .slice(0, 1); // 邻段衔接参考只取 1 张（与 convoy_segment._refs 口径一致）
  const input = {
    prompt: prompt.slice(0, 1000),
    channel: "image",
    refImages: refs,
    style: "side-scroll-postapoc",
    size: "1K",
    aspectRatio: "16:9",
    /** 系统提示词由插件自带传入 */
    systemPrompt: PROMPT_CONVOY_SEG_IMG,
  };
  try {
    const r = await withTimeout(
      run(SEG_IMG_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `路段生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out: any = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image, note: str(out.note, "") || undefined };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// ── V2（2026-12-08）原型概念图（先原型后切图路径的生图环节） ──────────────
/** 原型图生图通道参数：路段 / 副本两条链路各自带人设在下面传入（2026-12-23 拆分） */
interface ProtoImageOpts {
  /** 仅日志标识；宿主按 channel:"image" 契约路由，不按名字分发 */
  agentName: string;
  /** 系统提示词（人设 / 构图 / 比例约束） */
  systemPrompt: string;
  /** 风格前缀（路段卷轴 / 副本室内俯视） */
  style: string;
  aspectRatio?: string;
}

/** 调宿主 image 通道生成原型概念插画（前端切片成专属图集）；失败 ok:false 静默回落 */
async function generateProtoImageAI(
  context: PluginGameContext | undefined,
  prompt: string,
  opts: ProtoImageOpts,
): Promise<{ ok: boolean; image?: string; error?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const input = {
    prompt: prompt.slice(0, 1000),
    channel: "image",
    refImages: [],
    style: opts.style,
    size: "1K",
    aspectRatio: opts.aspectRatio || "16:9",
    systemPrompt: opts.systemPrompt,
  };
  try {
    const r = await withTimeout(
      run(opts.agentName, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `原型生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out: any = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// ── 载具功能 AI（2026-12-07）：图纸参数 / 角色答应 / 载具形象图 ──────────────
/** 载具图纸参数（blueprint 购买链）：校验数值范围，越界钳制而不是拒绝（玩法零阻断） */
async function generateVehicleBlueprintAI(
  context: PluginGameContext | undefined,
  name: string,
  desc: string,
): Promise<{ ok: boolean; params?: Record<string, any>; error?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const userPrompt = `【载具名称】${name}\n【玩家描述】${desc || "（无）"}\n请按系统提示词输出 JSON。`;
  try {
    const r = await withTimeout(
      run(VEHICLE_BLUEPRINT_AGENT, {
        systemPrompt: PROMPT_CONVOY_VEHICLE_BLUEPRINT, userPrompt,
        channel: "text", timeoutMs: VEHICLE_BLUEPRINT_TIMEOUT_MS,
      }),
      VEHICLE_BLUEPRINT_TIMEOUT_MS,
      `载具图纸生成超时（>${Math.round(VEHICLE_BLUEPRINT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "图纸生成失败") };
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    if (!raw) return { ok: false, error: "LLM 返回空" };
    let doc: any;
    try { doc = JSON.parse(raw); } catch { return { ok: false, error: "返回不是合法 JSON" }; }
    const clampN = (v: any, lo: number, hi: number, dft: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dft;
    };
    const params = {
      kind: str(doc?.kind, "皮卡"),
      desc: str(doc?.desc, desc).slice(0, 80),
      fuel: clampN(doc?.fuel, 40, 130, 100),
      durability: clampN(doc?.durability, 40, 130, 100),
      cargoCap: clampN(doc?.cargoCap, 2, 12, 6),
      atk: clampN(doc?.atk, 8, 30, 16),
      def: clampN(doc?.def, 4, 26, 12),
      hp: clampN(doc?.hp, 60, 240, 120),
      skillHint: str(doc?.skillHint, "").slice(0, 12),
    };
    return { ok: true, params };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/** 角色答应判定（角色扮演）：失败/超时按「不答应+兜底理由」返回，流程不卡死 */
async function generateVehicleConsentAI(
  context: PluginGameContext | undefined,
  p: { roleName?: string; traits?: string; op?: string; vehicleName?: string },
): Promise<{ agree: boolean; reply: string }> {
  const run = context?.tsApi?.agent?.run;
  const fallback = { agree: false, reply: "（对方没回应…也许没听清）" };
  if (!run) return fallback;
  const userPrompt = [
    `【角色名】${str(p.roleName, "对方")}`,
    `【角色特质】${str(p.traits, "（无）")}`,
    `【请求类型】${str(p.op, "")}`,
    `【涉及载具】${str(p.vehicleName, "")}`,
    "请以该角色身份决定是否答应，并按系统提示词输出 JSON。",
  ].join("\n");
  try {
    const r = await withTimeout(
      run(VEHICLE_CONSENT_AGENT, {
        systemPrompt: PROMPT_CONVOY_VEHICLE_CONSENT, userPrompt,
        channel: "text", timeoutMs: VEHICLE_CONSENT_TIMEOUT_MS,
      }),
      VEHICLE_CONSENT_TIMEOUT_MS,
      `答应判定超时（>${Math.round(VEHICLE_CONSENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return fallback;
    const out: any = r?.output ?? {};
    let raw = "";
    if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
    else if (typeof out === "string") raw = out;
    raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
      .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const doc: any = JSON.parse(raw || "{}");
    return { agree: !!doc?.agree, reply: str(doc?.reply, "").slice(0, 60) || fallback.reply };
  } catch {
    return fallback;
  }
}

/** 从 agent 回包里抽 JSON（容忍 <think> 块 / markdown 围栏 / 前后废话）。
 *  ★ 多个 agent 链路共用同一套解析口径，避免每处各写一遍围栏剥离。 */
function parseAgentJson(output: any): any {
  let raw = "";
  const out = output ?? {};
  if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
  else if (typeof out === "string") raw = out;
  raw = raw.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, "")
    .replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* 落到围栏内截取 */ }
  const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try { return JSON.parse(raw.slice(s, e + 1)); } catch { /* 放弃 */ }
  }
  return null;
}

/** 载具形象图（图纸图/重铸共用）——★ 2026-12-12 完全对齐角色实体形象的 AI 生成方式：
 *  走 pluginAgentRun 的 sprite 分支（convoy-doomsday-sprite-img → 宿主 image 通道 + matting:true），
 *  不再自行直调宿主 agent.run。与角色形象同一条路的好处：
 *   1) 同一 PluginAiChannel image 契约 / 同一模型槽（storyImageModel）/ 同一超时口径（150s）；
 *   2) matting:true —— 载具提示词本就要求品红 #FF00FF 底，宿主抠图后直接得到透明底贴图
 *      （与角色形象一致），不再把品红底原图塞进游戏；
 *   3) 参考图 ≤3 与角色形象同规格。
 */
async function generateVehicleImageAI(
  context: PluginGameContext | undefined,
  prompt: string,
  refImages: string[],
  mattingMode?: string,
): Promise<{ ok: boolean; image?: string; error?: string; matting?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  const refs = (Array.isArray(refImages) ? refImages : [])
    .map((x) => String(x || "").trim())
    .filter((x) => x.startsWith("data:") || /^https?:/i.test(x))
    .slice(0, 3);
  // ★ 2026-12-12 用户要求「抠图方式可选」：
  //   backend（默认）= 宿主背景分离模型（人像分离模型，载具这类非人物目标不准）
  //   chroma = 宿主不抠图，靠提示词里的纯品红底 + 前端色键抠图
  const mode = mattingMode === "chroma" ? "chroma" : "backend";
  const input = {
    prompt: prompt.slice(0, 800),
    refImages: refs,
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    systemPrompt: PROMPT_CONVOY_VEHICLE_IMAGE,
    mattingMode: mode,
  };
  try {
    const r = await withTimeout(
      pluginAgentRun(context as any, SPRITE_GEN_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `载具生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out: any = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image, matting: str(out.matting, "") || undefined };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// ── sprite 资产外置（2026-11-18 通信阻塞修复）──────────────────────────────
// base64 图不再进 state / sys_state（实测 plugin_state 9.7MB 把每拍推送、
// 每 20 tick 落库、每个 HTTP tick 请求全部拖到 3~5s，驱动 10Hz 掉到 3.5Hz）。
// 每张图独立 dataKey `sprite_asset:<assetId>`，state 里只存短引用 `asset:<assetId>`。
// 预置路径（./images/...）不资产化，原样存（本来就小）。
const SPRITE_ASSET_PREFIX = "asset:";
function spriteRefOf(assetId: string): string { return SPRITE_ASSET_PREFIX + assetId; }
function spriteAssetIdOf(ref: string): string { return ref.slice(SPRITE_ASSET_PREFIX.length); }
function isSpriteAssetRef(s: string): boolean { return s.startsWith(SPRITE_ASSET_PREFIX); }
function spriteAssetKey(assetId: string): string { return `sprite_asset:${assetId}`; }

/** 把一张图落为独立资产 key。返回是否成功——失败时调用方必须报错/保留原值，
 *  否则 state 里会留下取不到图的坏引用。 */
async function putSpriteAsset(api: any, assetId: string, dataUrl: string, meta?: { source?: string; createdAt?: number }): Promise<boolean> {
  if (!api?.set || !dataUrl) return false;
  try {
    await api.set(spriteAssetKey(assetId), {
      dataUrl,
      source: meta?.source || "",
      createdAt: Math.round(meta?.createdAt || Date.now()),
    });
    return true;
  } catch { return false; }
}

/** 删除一张资产（删除图库条目 / 清空图库时联动；失败不阻断主流程） */
async function dropSpriteAsset(api: any, assetId: string): Promise<void> {
  if (!api?.remove || !assetId) return;
  try { await api.remove(spriteAssetKey(assetId)); } catch { /* 残留由下次覆盖/清理兜底 */ }
}

/** ★ 形象图库「按来源」分区（2026-12-12）：
 *   角色侧 source=ai / upload        （AppearanceModal「我的生成」）
 *   实体侧 source=npc_ai / npc_program（NpcPanel「我的生成」）
 *   载具侧 source=veh_ai              （VehicleAppearanceModal「我的生成」）
 *  三边共用 s.spriteGallery，但删除/清空必须带 sources，否则会互删。 */
export const SPRITE_SOURCE_ROLE = ["ai", "upload"];
export const SPRITE_SOURCE_ENTITY = ["npc_ai", "npc_program"];
export const SPRITE_SOURCE_VEHICLE = ["veh_ai"];
/** ★ v0.7.26：形象类型推断（生物 / 非生物）—— 导出以便单元测试直接断言。
 *  非生物 = 物件 / 静物（广告贴纸、报纸、推车…）→ 走**物件版**系统提示词；
 *  生物 = 角色 / 怪物 → 走角色版提示词。 */
export { inferSpriteKind };

/** 把一条形象条目插入会话共享图库（s.spriteGallery）：
 *  超上限时淘汰「最旧的、且没被任何角色使用」的条目（宁可超也不删正在用的）。 */
function pushSpriteGallery(s: any, entry: any, api?: any): void {
  const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
  gal.unshift(entry);
  const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v: any) => v && v.image).filter(Boolean));
  while (gal.length > SPRITE_GALLERY_MAX) {
    let dropAt = -1;
    for (let i = gal.length - 1; i >= 0; i--) {
      if (!boundImages.has(gal[i].image)) { dropAt = i; break; }
    }
    if (dropAt < 0) break;
    const dropEntry = gal[dropAt];
    gal.splice(dropAt, 1);
    if (isSpriteAssetRef(dropEntry.image)) {
      void dropSpriteAsset(api, spriteAssetIdOf(dropEntry.image));
    }
  }
  s.spriteGallery = gal;
}

/** 稳定 content hash（迁移旧 binds data:URL → 幂等 legacy assetId 用）：
 *  同一张图算出同 id，restoreSys 重跑不会生成重复资产。 */
function spriteAssetHash(s: string): string {
  let h = 0;
  const step = Math.max(1, Math.floor(s.length / 64));
  for (let i = 0; i < s.length; i += step) h = ((h * 31) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + "_" + s.length.toString(36);
}

/** 判断 dataURL 是否为「该外置的大图」（base64 载荷 > 4KB）——
 *  小 dataURL（程序生成的占位 PNG 等）不值得一次独立写库，原样存。 */
function isBigSpriteDataUrl(s: string): boolean {
  return /^data:image\//i.test(s) && s.length > 4096;
}

/** ★ 资产外置迁移（2026-11-18）：把内存态里尚存的 inline 大 data:URL 搬到独立资产 key，
 *  内存态改存 `asset:<id>` 引用（幂等：已是引用 / preset 路径 / 小图的原样跳过；
 *  资产落库失败的条目保持原值，下次再试）。
 *
 *  调用点两处：
 *   · restoreSys —— 新开局/重开时从 DB 读回旧格式后迁移（新会话兜底）；
 *   · persistSys —— 每 20 tick 的落库前迁移。★ 这一处让**正在游玩的会话**
 *     也自动瘦身（下一拍 persistSys 即完成迁移 → 内存/推送/写库全变引用版），
 *     不必等到重新开局。 */
async function migrateSpriteAssetsInline(api: any, s: FieldSurvivalState): Promise<void> {
  if (!api?.set) return;
  const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
  // 1) 图库条目：大 data:URL → sprite_asset:<条目id>；记录「原值 → 引用」映射
  const galImgMap = new Map<string, string>();
  for (const g of gal) {
    if (isBigSpriteDataUrl(g.image)) {
      if (await putSpriteAsset(api, g.id, g.image, { source: g.source, createdAt: g.createdAt })) {
        galImgMap.set(g.image, spriteRefOf(g.id));
        g.image = spriteRefOf(g.id);
      }
    }
  }
  // 2) 绑定：data:URL → 命中图库映射用条目引用；孤儿图 → 内容 hash 幂等 legacy id
  const binds = ((s as any).spriteBinds || {}) as Record<string, any>;
  let changed = galImgMap.size > 0;
  for (const k of Object.keys(binds)) {
    const b = binds[k];
    if (!b || typeof b.image !== "string" || !isBigSpriteDataUrl(b.image)) continue;
    const hit = galImgMap.get(b.image);
    if (hit) { b.image = hit; changed = true; continue; }
    const aid = `lg_${spriteAssetHash(b.image)}`;
    if (await putSpriteAsset(api, aid, b.image, { source: b.source, createdAt: b.createdAt })) {
      b.image = spriteRefOf(aid);
      changed = true;
    }
  }
  // 3) 迁移发生了 → 立即重建实体立绘与角色卡（引用版）——否则本拍写库的
  //    npcCards/parked 仍是迁移前 ensureNpcCards 用旧 binds 建出的 dataURL 版
  //    （persistSys 调用点在帧内位于 ensureNpcCards 之后），要再等 20 拍才更新。
  if (changed) {
    (s.entities || []).forEach((e) => { if (e) applySpriteBindToEntities(s, spriteBindKeyOf(e)); });
    const pk: any = (s as any).parked || {};
    Object.keys(pk).forEach((k) => {
      (Array.isArray(pk[k]) ? pk[k] : []).forEach((pe: any) => {
        if (pe) applySpriteBindToEntities(s, spriteBindKeyOf(pe));
      });
    });
    ensureNpcCards(s, s.levelName || "");
  }
}

/** 形象绑定查询：返回该角色的形象 override（无则 null）。
 *  返回整条 SpriteEntry（不仅是 image），让 entity.customSprite 拿到 prompt/source */
function spriteOverrideFor(s: FieldSurvivalState, id: unknown): { image: string; prompt?: string; source?: string; createdAt?: number } | null {
  const k = String(id ?? "");
  if (!k) return null;
  const b = (s as any).spriteBinds as Record<string, any> | undefined;
  const v = b ? b[k] : null;
  if (!v || typeof v !== "object") return null;
  const img = str((v as any).image, "");
  if (!img) return null;
  return {
    image: img,
    prompt: str((v as any).prompt, "") || undefined,
    source: str((v as any).source, "preset") || undefined,
    createdAt: Math.round(num((v as any).createdAt, 0)) || undefined,
  };
}

export interface FieldSurvivalState {
  phase: "select" | "playing" | "over";
  version: number;
  tick: number;
  world: { w: number; h: number };
  roles: Array<Record<string, unknown>>;
  selections: {
    participants: string[];
    spectators: string[];
    enemies: string[];
  };
  entities: Entity[];
  chests: Chest[];
  potions: Potion[];
  floaters: Array<{ id: string; text: string; x: number; y: number; life: number; kind?: string; color?: string }>;
  /** ★ game.md 打击特效：宿主侧生成的战斗粒子（kind 与前端 drawVfxLayer 对齐） */
  vfx?: Array<Record<string, any>>;
  /** ★ V2（2026-11-13）：攻击范围指示区（circle=粉红圆形 / cone=粉红扇形） */
  rangeIndicators?: RangeIndicator[];
  /** game.md 技能修改：用户改过的技能参数（按归一技能名存），持久化到 t_plugin_session_data */
  skillMeta?: Record<string, { power: number; cost: number; cd: number; type: string; range: string; lv: number; buff_type: string; effects_type?: string; attack_shape?: AttackShape }>;
  /** ★ game.md 物品修改：用户改过的物品参数（按展示名存），持久化到 t_plugin_session_data */
  itemMeta?: Record<string, ItemMeta>;
  /** ★ 野怪击杀奖励：全局掉落表（[{name,w}]）；地图 archetype.dropTable 优先 */
  dropTable?: Array<{ name: string; w: number }>;
  /** ★ 野怪击杀奖励：暗核授予技能的候选池（宿主/前端用 sys_skill_pool 下发）；空 = 让 AI 自由生成 */
  skillPool?: string[];
  /** ★ 野怪击杀奖励：本次使用核类物品命中了「AI 判技能」骰子（handle_action 消费后清） */
  _pendingCoreGrant?: boolean;
  /** ★ 任务板：可接/已接任务定义（宿主/CLI/AI 下发，随 sys_state 持久化） */
  questBoard?: QuestDef[];
  /** ★ 任务板：玩家任务进度（宿主侧权威，key = QuestDef.id） */
  quests?: Record<string, QuestProgress>;
  /** ★ 任务板：最近一次操作的反馈文案（前端 toast） */
  questNotice?: string;
  /** ★ 任务板：AI 对某个任务的回答（sys_quest_ask 结果） */
  questAiText?: string;
  /** ★ 任务板：正在等待 AI 回答（前端显示「思考中」） */
  _questAsking?: boolean;
  /** ★ 任务板：前端渲染视图（宿主每 tick 重算，前端只读） */
  questView?: {
    available: Array<Record<string, any>>;
    active: Array<Record<string, any>>;
    done: Array<Record<string, any>>;
    turned: Array<Record<string, any>>;
    playerLevel: number;
  };
  /** ★ 任务链（主线/支线）：链定义池（chain_defs 下发，含节点 quest） */
  chainBoard?: StoryChainDef[];
  /** ★ 任务链：玩家链进度（宿主侧权威，key = 链 id；另存 pluginData["chain_state"]） */
  chainState?: Record<string, ChainState>;
  /** ★ 任务链：前端渲染视图（buildChainView 重算，前端只读） */
  chainView?: {
    chains: Array<Record<string, any>>;
    playerLevel: number;
    currentMap: string;
    mainDone: number;
    mainTotal: number;
    sideDone: number;
    sideTotal: number;
  };
  // 用户参数卡派生
  skills: SkillSlot[];
  items: ItemSlot[];
  skillPage: number;
  itemPage: number;
  playerCard: Record<string, unknown>;
  map?: MapData | null;
  mapSource?: "agent" | "fallback" | "stored";
  /** ★ v4：区域运行时状态（城镇 + 6 野区） */
  regions?: RegionState[];
  /** ★ v4：城镇（安全区）建筑与中立角色 */
  town?: TownData | null;
  /** ★ fix⑤：前端 localEnemies 上报的当前关卡边界（半宽/半高，米）；有值时野怪生成与 AI 均夹进该范围 */
  mapBounds?: { lx: number; ly: number } | null;
  /** ★ 2026-12-21 路段出生点安全区：前端随 localEnemies 每 tick 上报（App.segmentSpawnSafeZones）。
   *  有值时野怪 AI 同口径受限：玩家在圈内 → 不追击/不攻击，圈内的怪被推出
   *  （此前宿主完全没有安全区概念，出生点旁掷骰刷出的 boss 直接贴脸追杀玩家）。 */
  safeZones?: Array<{ name?: string; x: number; y: number; r?: number; rx?: number; ry?: number }> | null;
  /** ★ fix⑤：前端 localEnemies 世代号（同世代重复上报视为宿主状态回推，直接忽略） */
  localMobsEpoch?: number;
  /** ★ 2026-12-12「杀不死的野怪」：本局已被击杀过的本地敌怪 id。
   *  死亡淡出窗口（400ms，alive 仍 true）内前端 payload 持续上报（payload 不过滤死怪），
   *  重建循环会把 0 血尸体重建成活怪：前端 hp 未同步的怪=满血僵尸（杀不死+反复掉宝箱），
   *  hp 已同步的怪=clamp(0,1,maxHp)=1 血僵尸（回扣血/锁血）。击杀即记账、重建跳过；
   *  epoch 变化（重新召唤/切图）与新开局时清空。 */
  killedLocalMobIds?: string[];
  /** ★ v5：系统面板 —— 当前地图名（前端上报） */
  levelName?: string;
  /** ★ v5：纳戒（存物品与技能） */
  ring?: RingStore;
  /** ★ 对话功能：最近一次 sys_chat 的结果（前端按 reqId 配对取回，走 state 通道而非 HTTP 回包）
   *  结构：{ reqId, ok, mode, speaker, text, options, error } */
  chatResult?: {
    reqId: string;
    ok: boolean;
    mode: string;
    speaker?: string;
    text?: string;
    options?: string[];
    error?: string;
  } | null;
  /** ★ 通用 AI agent 调用结果（事件系统 ctx.ai.generate 用）
   *  结构：{ reqId, ok, text, error } —— 独立于 chatResult 单槽位，
   *  避免「锻造生成」与「角色对话」互相覆盖。 */
  agentResult?: {
    reqId: string;
    ok: boolean;
    text?: string;
    error?: string;
  } | null;
  /** ★ 2026-11-22：群聊编排器结果（独立槽位 —— chatResult/agentResult 都是单槽位，
   *  群聊编排与「角色对话」「事件生图」并发时会互相覆盖）
   *  结构：{ reqId, ok, speakers: [{roleId, text}], summary, error } */
  groupResult?: {
    reqId: string;
    ok: boolean;
    /** ★ 2026-11-23：编排器只返回**有序发言人 id 名单**（台词由每个角色独立调 sys_sms_speak 生成） */
    speakers?: string[];
    /** ★ 单聊/群聊角色发言（sys_sms_speak）的台词 */
    text?: string;
    summary?: string;
    error?: string;
  } | null;
  /** ★ v5：组队跟随的角色 id 列表 */
  partyIds?: string[];
  /** ★ v5：角色卡（含地图名与坐标，落 t_plugin_session_data） */
  npcCards?: NpcCard[];
  /** ★ P1 打击感：震屏剩余帧数（>0 时前端 canvas 随机偏移） */
  screenShake?: number;
  /** ★ P1 打击感：震屏强度（像素）；screenShake 归零时同步清零 */
  screenShakeIntensity?: number;
  /** ★ P1 打击感：顿帧剩余帧数（>0 时前端跳过本次渲染） */
  hitStopFrames?: number;
  /** ★ AI 托管频率判据：玩家战斗状态（宿主权威，前端只读）
   *  level: none（无威胁）| skirmish（遭遇战，未交手）| engaged（交战中）
   *  · damage() 是所有伤害的唯一入口 → 玩家参与伤害即置 engaged
   *  · engaged 保持 COMBAT_HOLD_TICKS 后降为 skirmish；skirmish 且附近无威胁则降为 none
   *  · 等级跃迁时产生 combatTransition，供前端派发 AI 事件（边沿触发） */
  playerCombat?: {
    level: "none" | "skirmish" | "engaged";
    /** 最后一次玩家参与的伤害结算时刻（tick） */
    lastCombatTick: number;
    /** 当前等级升起的时刻（tick） */
    sinceTick: number;
    /** 附近敌人数（skirmish 判据） */
    nearbyEnemies: number;
    /** ★ 本 tick 发生的等级跃迁（none→skirmish→engaged），前端消费一次后清空 */
    combatTransition?: { from: "none" | "skirmish" | "engaged"; to: "none" | "skirmish" | "engaged"; tick: number };
  };
  /** ★ v5：背包物品展示元数据（稀有度 / 类型 / 恢复量 / 估价） */
  bagMeta?: Record<string, BagItem>;
  /** ★ v5：背包自定义排列顺序（物品名数组） */
  bagOrder?: string[];
  /** ★ 技能栏自定义排列顺序（skillKey 数组；与快捷栏、技能面板同步） */
  skillOrder?: string[];
  /** ★ v5：商城商品 */
  shopGoods?: ShopGood[];
  shopSource?: "agent" | "builtin";
  /** ★ v5：大地图节点（前端上报的关卡列表） */
  mapNodes?: MapNode[];
  /** ★ v5：面板数据版本号（用于前端感知传送等一次性指令） */
  sysRevision?: number;
  teleportTarget?: TeleportTarget | null;
  travelTarget?: TeleportTarget | null;
  /** ★ v5：回写宿主的用户动态参数卡补丁（items / skills / money），宿主消费后清空 */
  writeback?: Record<string, any> | null;
  /** ★ 方案一：点击自动逼近目标（玩家点击怪物后写入，localTick 消费后清空） */
  autoApproach?: { targetId: string; skillIdx: number; phase: "moving" | "casting" } | null;
  /** ★ 斧头破坏模式：使用斧类物品后置 true，点击障碍物可破坏（使用其他技能/物品清零） */
  axeMode?: boolean;
  /** ★ 实体形象：AI 生成 / 上传的图库条目（随 sys_state 持久化，可删除） */
  spriteGallery?: SpriteEntry[];
  /** ★ 实体形象：roleId → 形象图（整条 SpriteEntry；图库删除时被一并解绑）。
   *   玩家与 NPC 通用，绑定后渲染走 entity.customSprite 通道（canvas 走 walk 2 帧），
   *   刷新不丢；不在图库的「预选内置形象」临时绑定也走这里。 */
  spriteBinds?: Record<string, { image: string; prompt?: string; source?: "ai" | "upload" | "preset"; createdAt?: number }>;
  /** ★ 实体形象：AI 生成状态（前端弹窗轮询显示） */
  spriteGen?: { status: "idle" | "running" | "done" | "error"; message?: string; at?: number };
  /** ★ 实体形象：面板数据版本号（生成/删除/绑定后自增，前端感知刷新） */
  spriteRevision?: number;
  // 结算
  exp: number;
  money: number;
  drops: string[];
  kills: number;
  events: string[];
  result: null | {
    reason: "exit" | "death";
    exp: number;
    money: number;
    drops: string[];
    kills: number;
    survivedTicks: number;
  };
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/* ============================================================
   世界边界（与 25d_ai_game 的 map_config.json 完全一致）

     size = 3000m × 3000m, origin = (0, 0), 范围 ±1500 米
     所有 entity / 装饰物 / 宝箱 / 血瓶坐标单位：米
   ============================================================ */

/** x/z 范围（米），±1500 */
const WORLD_X_RANGE: [number, number] = [-1500, 1500];
const WORLD_Z_RANGE: [number, number] = [-1500, 1500];
/** 玩家出生点：mulberryTown 中心（Rotten-Soup mulberryTown.json Actors 层 PLAYER 在 (34,32) tile → 世界 (12.5, 4) ≈ (13, 4)） */
const PLAYER_SPAWN = { x: 13, y: 4 };

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clampX = (v: number) => clamp(v, WORLD_X_RANGE[0] + 10, WORLD_X_RANGE[1] - 10);
const clampY = (v: number) => clamp(v, WORLD_Z_RANGE[0] + 10, WORLD_Z_RANGE[1] - 10);
const rndX  = () => rnd(WORLD_X_RANGE[0] + 80, WORLD_X_RANGE[1] - 80);
const rndY  = () => rnd(WORLD_Z_RANGE[0] + 80, WORLD_Z_RANGE[1] - 80);

/* ---- 战斗距离参数（米） ----
   MOVE_SPEED_M = 3 米/秒（一 tick 位移 = MOVE_SPEED_M × TICK_DT_S = 0.3 米）
   ★ 修复：原注释写作"3 米/帧"，与前端 3 米/秒 相差 10 倍，是位移异常/瞬移的根因之一
   ★ v4：敌人探测半径 = MOB_DETECT_M = 10 米（此前 MOB_VIEW_M=80 从未被敌人分支引用，
         野怪无视距离全图直线追击 —— 现在 10 米探测 → 追击 → 12 米脱战归位）
   mob 攻击 = 1 米（进入攻击位）；盟友视野 = 80 米；盟友跟随 = 2.5 米；盟友攻击 = 0.5 米
   开箱/拾血瓶 = 2 米；技能作用范围 = 30 米
   */
const MOVE_SPEED_M = 3.0;      // 米/秒
const TICK_DT_S = 0.1;         // 一次 tick = 100ms（与前端 TICK_MS 对齐）
/** ★ 一次 tick 的毫秒数（前端 TICK_MS = 100）；用于把真实时间差折算成 tick 数 */
const TICK_MS_MS = 100;

/**
 * ★ 本次 tick 与上次 tick 的真实间隔（毫秒），并把时间戳写回 state。
 *
 * 为什么需要：宿主 tick 频率不是恒定 10Hz —— 前端在玩家 3 秒无输入后把上报
 * 降到 SEND_IDLE_MS=1000ms（1Hz 挂机档）。凡是「每 tick 减 1」的计时器
 * （技能冷却 cdLeft / 飘字 life / 特效 vfx.life）在挂机档都会慢 10 倍，
 * 表现为「冷却不像秒」「特效不消失」。用真实墙钟差值折算即可与频率解耦。
 *
 * 首次 tick（没有上一次时间戳）返回 TICK_MS_MS（按 1 tick 计，不做补偿）。
 */
function tickDeltaMs(s: FieldSurvivalState): number {
  const now = Date.now();
  const last = num((s as any)._tickAtMs, 0);
  (s as any)._tickAtMs = now;
  if (!(last > 0)) return TICK_MS_MS;
  const dt = now - last;
  // 防御：时钟回拨 / 极端卡顿时钳到合理区间（0.1s ~ 10s）
  if (!(dt > 0)) return TICK_MS_MS;
  return Math.min(10000, Math.max(TICK_MS_MS, dt));
}
const MOB_VIEW_M   = 80;       // ★ v4：仅盟友 AI 追击射程兜底用（敌人改用 MOB_DETECT_M）
/** ★ game.md《野怪和攻击机制》：近战攻击距离 = **2.0 米**（2026-12-12 由 1.0 调大）
 *  · 1.0m 太紧：路段里撒了**真阻挡树**（路面行 9~12），怪被树挡在 1.2~1.8m 外就永远
 *    够不到 1.0m 的出手线 → 「站在怪面前它也不打我」（用户 2026-12-12 反馈的「很长反应期」）。
 *  · 2.0m 与**玩家近战射程一致**（entry.ts 攻击范围判定 attackRangeOf 近战 2m），
 *    双方口径统一：怪进到玩家技能圈就能出手，不会出现「你打得到它、它打不到你」。
 *  · 视觉上 2m 内已是贴身（怪半径 0.38 + 玩家 0.4 ≈ 0.8m），不构成"隔空打"。 */
const MOB_ATK_M    = 2.0;
const ALLY_ATK_M   = 0.5;
/** ★ game.md：野怪发起攻击的距离 = 4 米 —— 怪不打进玩家身边 4m 内，友军（护卫）不动手，
 *  且友军索敌锚点是「玩家」而不是友军自身（此前锚在友军身上，友军阵位散开 12m 后
 *  会挑离自己近的远怪围殴，出现「面前的不打、打很远的」）。 */
const ALLY_ENGAGE_M = 4;
/** 友军跟随阵位半径：2.5m（此前 12m —— 友军站位散得太开，是「打远的」帮凶） */
const ALLY_FOLLOW_GAP_M = 2.5;
/** 护送货物离玩家超过这个距离 → 判定为「坐标还留在旧图 / 刚跨图」，直接贴回身边（不再慢慢追） */
const QUEST_CARGO_SNAP_M = 6;
const CHEST_PICKUP_M  = 2;
/** ★ 击杀掉落宝箱的开启保护期（tick，100ms/拍）：1.2 秒内不许自动开箱。
 *  否则近战击杀时玩家就站在掉落点旁 → 下一帧立刻被吃掉，玩家永远「看不见地上有宝箱」。 */
const CHEST_GRACE_TICKS = 12;
const POTION_PICKUP_M = 2;
/** ★ game.md：远程野怪/远程武器/远程技能 距离 4 米（此前 30 米）
 *  ★ V2_2（2026-11-14）：近战/远程**射程分离**（用户实测：近战和远攻的攻击范围一样、
 *    指示区粉红半径一样，「远近不分」）——
 *    · 近战 melee = 2 米（贴近身直觉；比野怪攻击 1m 略长，贴脸时玩家有小优势）
 *    · 远程 ranged = 4 米（维持原值 —— 若远程 >4m 会超出野怪 4m 脱战圈，
 *      玩家可以站在怪「永不追击」的圈外放风筝，破坏平衡）
 *    · 指示区半径与命中判定**同源**（attackRangeOf）→ 近战小圈、远程大圈，一眼可分。 */
const RANGED_RANGE_M  = 4;
const MELEE_RANGE_M   = 2;
/** 按技能/武器/物品的 range 字段取射程（缺省 = 近战 —— 拳头/无属性武器都是贴身） */
function attackRangeOf(src: any): number {
  return String(src?.range || "") === "ranged" ? RANGED_RANGE_M : MELEE_RANGE_M;
}
/** ★ 2026-12-12：野怪出手距离——远程怪按 4m 停步攻击，近战怪 2m 贴身。
 *  旧实现所有野怪都用 MOB_ATK_M(2m)，面板「攻击方式=远程」形同虚设：
 *  远程怪要贴到 2m 才出手（用户截图「神纹铁匠·铸文 远程」站着不打/追不上）。 */
function mobAttackReach(e: any): number {
  return e?.isRanged === true || String(e?.range || "") === "ranged" ? RANGED_RANGE_M : MOB_ATK_M;
}
// ── AI 托管专用常量（移植自 cache/entry.js，确保 entry.ts 重编不丢 AI 能力）──
const AI_MANAGED_ENGAGE_M = 13;        // AI托管角色独立索敌半径（米）
const AI_GATHER_TICKS = 30;            // 采集中耗时（tick）
const AI_GATHER_COOLDOWN_TICKS = 200;  // 采集点冷却（tick）
const AI_GATHER_ARRIVE_M = 1.2;        // 采集到达判定（米）
const AI_INTERACT_M = 2;               // 交互到达判定（米）
const AI_BAG_MAX_SLOTS = 8;            // AI 私藏格数上限（与 sensor.ts inventoryFull 判据一致）

/* ── ★ 野怪击杀奖励（spec：events/野怪击杀奖励.事件.md）────────────────
   链路：击杀野怪 → 概率在尸体处掉宝箱 → 走过去开启 → 物资（含暗核）
        → 使用暗核 → 经验 + 有概率触发 AI 判定获得什么技能
   数据驱动点（都不是硬编码故事内容）：
     · 掉落表：地图 enemy_archetypes[].dropTable 或 s.dropTable（[{name,w}]）
     · 技能池：s.skillPool（宿主/前端可下发，action sys_skill_pool）
     · 核类物品判定：itemMeta[name].grant==="skill" 或 CORE_ITEM_RE
   ────────────────────────────────────────────────────────── */
const KILL_DROP_CHEST_P = 0.35;   // 击杀掉宝箱概率
/** 宝箱物资默认掉落表（w=权重；地图 archetype.dropTable 可整体覆盖） */
const DEFAULT_DROP_TABLE: Array<{ name: string; w: number }> = [
  { name: "干粮", w: 26 }, { name: "荧光石", w: 18 }, { name: "兽骨", w: 16 },
  { name: "野兽皮", w: 14 }, { name: "锋利的爪", w: 12 }, { name: "暗核", w: 14 },
  // ★ 药瓶（2026-10-18）：Q05「送药到药铺」要求采集 药瓶×1，但全工程没有任何产出口
  //   → 该任务永远交不了。宝箱里放成药（药品补给）是最自然的兜底来源，权重给低一点。
  { name: "药瓶", w: 10 },
];
/** 「核类物品」名命中规则（暗核 / 湮核 / 源核 / 核晶…）：使用 → 经验 + 概率 AI 授技 */
const CORE_ITEM_RE = /暗核|湮核|源核|核晶|兽核/;
/** 「斧类物品」名命中规则（斧头 / 铁斧 / 伐木斧…）：使用 → 进入障碍破坏模式 */
const AXE_RE = /斧/;
const CORE_USE_EXP = 40;          // 使用一个核类物品给的经验
const CORE_SKILL_P = 0.5;         // 触发 AI 判定「获得什么技能」的概率
const CORE_AGENT_TIMEOUT_MS = 20000;  // 问 AI「给什么技能」的超时（超时走兜底，不卡玩家）
/** AI 未返回 / 未命中池子时的兜底技能名（仍走 inferSkillType 推断类型） */
const CORE_FALLBACK_SKILLS = ["碎石击", "疾风步", "回气术"];
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/* ── ★ 任务板常量 ───────────────────────────────────────────── */
const QUEST_TITLE_MAX = 12;          // 任务标题最长字数（与技能名同口径，超了静默截断）
const QUEST_ARRIVE_DEFAULT_R = 3;    // arrive/explore 默认判定半径（米）
const QUEST_CARGO_PREFIX = "questcargo_";  // 护送货物实体 id 前缀
const QUEST_AGENT_TIMEOUT_MS = 20000;      // 问 AI（任务详情/追问）超时
const QUEST_GEN_TIMEOUT_MS = 25000;        // AI 生成委托超时（输出 JSON 数组，给足窗口；后端 agent 20s 内必返）
const QUEST_TYPE_SET = new Set(["kill", "gather", "escort", "deliver", "explore", "talk"]);
const QUEST_KIND_SET = new Set(["kill", "gather", "arrive", "talk", "explore"]);
/** ★ 采集目标别名表（上位词 → 具体物名）。
 *  背景：任务写「木材」、事件脚本产出「松木 / 沉香木 / 朽木」——双向 includes 都不成立
 *  （"松木".includes("木材")=false、"木材".includes("松木")=false）→ 进度永远 0，
 *  Q11「备足柴火」实测卡死。这里把目标展开成可接受物名集合再求交。
 *  ★ 只加「上位词→具体物名」这一种方向；具体物名之间的宽松匹配交给原 includes 逻辑。
 *  新增词条只追加数组，不影响已有匹配。 */
const QUEST_GATHER_ALIAS: Record<string, string[]> = {
  木材: ["松木", "沉香木", "朽木", "木料", "木柴"],
  木料: ["松木", "沉香木", "朽木", "木材", "木柴"],
  药材: ["夜合花", "血参", "当归", "黄芪", "灵芝"],
  草药: ["夜合花", "血参", "当归", "黄芪", "灵芝"],
};

/* ============================================================
   ★ v4 区域刷新（Region Respawn）+ 城镇安全区 + 敌人探测/脱战
   ------------------------------------------------------------
   1) 世界按「城镇（安全区） + 6 个野区」划分（正六边形拓扑，区域名见 WORLD_REGIONS）；
      主角出生地 = 城镇（安全区，名字跟随当前地图），镇内布置建筑与中立角色，城镇永不刷新野怪。
   2) 每个野区各自维护刷新计时：玩家离开该区域 45 秒后刷新一次野怪
      （补满该区域配额）；玩家在场时计时挂起；不再用 enemies.length===0 触发。
   3) 敌人探测半径 = MOB_DETECT_M（10 米），超出 MOB_DISENGAGE_M（12 米）脱战，
      归位到巢点（homeX/homeY）附近游荡。
   4) 敌人复活 = 区域刷新机制重新生成（死亡实体当帧从世界移除，不再残留 alive=false）。
   ============================================================ */

/** 区域刷新间隔：玩家离开该区域 45 秒后刷新一次（45s / 0.1s = 450 tick） */
const REGION_RESPAWN_SEC = 45;
const REGION_RESPAWN_TICKS = REGION_RESPAWN_SEC * 10;    // TICK_DT_S = 0.1
/** ★ 野怪探测半径（进入战斗）= **4 米**（game.md 原文：野怪发起攻击的距离 4 米）
 *  ★ 2026-12-11 用户明确否决调大：「跟半径毫无关系吧？你家半径又是一种傻逼行为。改回4m」
 *  —— 进段后长时间无追击的根因在**启动链路延迟**，不在探测半径（详见 bugs/20261211_1526.md）。
 *  脱战半径仍是 6m（> 探测）→ 有迟滞带，追出 6m 才放弃，不会「探测到又立刻脱战」抖动。 */
const MOB_DETECT_M = 4;
/** ★ 脱战半径：玩家走出 6 米野怪放弃追击、回到出生点（比探测大 2m → 有迟滞带，防抖动） */
const MOB_DISENGAGE_M = 6;
/** 离出生点超过此距离 → 归位（game.md：超过 4 米回出生点） */
const MOB_LEASH_R_M = 4;
/** ★ 2026-12-12 召唤怪（fresh/mapnpc_pfresh_）口径**统一为普通怪**：
 *  · 上一轮为修「一只追一只不动」给召唤怪单独放宽到 18m 探测 + 18m 脱战，
 *    并加了前端 chase 保底分 —— 实测后果：玩家离开 4m 主动攻击半径后怪仍一路追到 ~21m
 *    （用户实测「过度追逐」，被逼进下个路段）。18m 是 AI 私自加的，用户从未批准。
 *  · 用户 2026-12-12 定口径：**全部 4m 探测 / 6m 脱战**，召唤怪不再特殊。
 *  · 冲突处理：召唤怪在玩家 4~9m 外落地（freshStore dist = 4 + rand*5），
 *    纯 4m 探测会「落地即探测不到」→ 回到不追击。解法是**落地逼近态**（见 step() 的
 *    aiState==="approach" 分支）：朝落地瞬间的玩家位置（固定点，不跟随）走到 4m 内，
 *    之后严格按 4m/6m 规则；脱战后**回召唤点**（homeX/homeY）游荡。
 *  · 前端 mobBrain 已同步：召唤怪不再用 18m 探测与 chase 保底分。 */
/** 巢点周围游荡半径（必须在 MOB_LEASH_R_M 之内，否则游荡本身就触发归位抖动） */
const MOB_WANDER_R_M = 3;
/** 野怪落点距城镇边界的最小缓冲（保证城镇安全区内部无野怪） */
const TOWN_SPAWN_BUFFER_M = 20;

type RegionKind = "safe" | "forest" | "shore" | "mine" | "ruin" | "marsh" | "wild";

interface RegionDef {
  id: string;
  name: string;
  /** 短名（小地图/世界图标签，2 字） */
  short: string;
  kind: RegionKind;
  x: number; y: number; r: number;
  safe: boolean;
  /** 区域等级（决定野怪血量/攻击成长） */
  lv: number;
  /** 野怪配额（区域刷新时补满到这个数量） */
  mobs: number;
  desc: string;
}

/** 区域划分方案：城镇居中（安全区），6 个野区环绕（环半径 480 m，区域半径 240 m） */
const WORLD_REGIONS: RegionDef[] = [
  { id: "town",  name: "城镇",     short: "城镇", kind: "safe",   x: 0,    y: 0,     r: 160, safe: true,  lv: 0, mobs: 0, desc: "玩家出生的城镇（安全区）：商铺、民居、水井与中立居民，不刷新野怪" },
  { id: "wood",  name: "东岭林场", short: "东岭", kind: "forest", x: 480,  y: 0,     r: 240, safe: false, lv: 1, mobs: 4, desc: "低矮林地，狼群与哥布林斥候游荡" },
  { id: "shore", name: "东北浅滩", short: "东北", kind: "shore",  x: 240,  y: 416,   r: 240, safe: false, lv: 1, mobs: 3, desc: "水边滩地，毒蛇与蝙蝠出没" },
  { id: "mine",  name: "西北矿丘", short: "西北", kind: "mine",   x: -240, y: 416,   r: 240, safe: false, lv: 2, mobs: 4, desc: "废弃矿丘，骷髅兵与哥布林盘踞" },
  { id: "ruin",  name: "西郊废墟", short: "西郊", kind: "ruin",   x: -480, y: 0,     r: 240, safe: false, lv: 2, mobs: 4, desc: "残垣断壁，骷髅兵与荒野游荡者" },
  { id: "marsh", name: "西南沼地", short: "西南", kind: "marsh",  x: -240, y: -416,  r: 240, safe: false, lv: 3, mobs: 5, desc: "沼泽泥地，毒蛇群与巨狼" },
  { id: "wild",  name: "东南荒原", short: "东南", kind: "wild",   x: 240,  y: -416,  r: 240, safe: false, lv: 3, mobs: 5, desc: "开阔荒原，成群野兽巡行" },
];

/**
 * ★ 区域列表 → 写入 map.zones（前端主地图/小地图据此显示区域名）。
 *
 * 修复「所有地图中央都显示『晨曦镇』」：
 *   之前这里无条件把 WORLD_REGIONS 写进 map.zones，而 WORLD_REGIONS[0] 的
 *   name 是硬编码的「晨曦镇」→ 任何地图（森林/墓地/地牢/修真图）中央都被画上
 *   「晨曦镇」三个字，纯属串图。
 *   现在按当前地图名生成区域名：
 *     · 城镇安全区（kind=safe）→ 用当前地图的显示名（如「城镇」「大罗宗外门」）；
 *     · 其余野区 → 保留原名（它们是野外分区，与具体地图无关）。
 *
 * @param mapDisplayName 当前地图显示名（中文优先，空则回退 levelName / 通用词）
 * @param levelName      当前关卡名（英文/驼峰），显示名缺失时兜底
 */
function buildZonesForMap(mapDisplayName: string, levelName: string): MapData["zones"] {
  const label = (mapDisplayName || levelName || "").trim();
  return WORLD_REGIONS.map((r) => ({
    name: r.id === "town" ? (label || "城镇") : r.name,
    x: r.x, y: r.y, r: r.r, kind: r.kind, desc: r.desc,
  }));
}

function str(v: unknown, d = ""): string {
  return typeof v === "string" ? v : v == null ? d : String(v);
}
function num(v: unknown, d = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** 技能名归一：剥离「（lv2，描述…）」等后缀 / 对象残留 */
function cleanSkillName(v: unknown): string {
  let n = v && typeof v === "object" ? str((v as any).name ?? (v as any).skill ?? "") : str(v);
  if (n.length > 4096) n = n.slice(0, 512); // ★ 毒名守卫（同 cleanItemName，防 7.3MB 技能名全串正则）
  n = n.replace(/\[object Object\]/g, " ");
  n = n.replace(/[（(][^）)]*[）)]/g, " ");
  n = n.replace(/\s+/g, " ").trim();
  n = n.replace(/[·、,，;；:：]+$/, "").trim();
  return n;
}
function skillKey(v: unknown): string {
  return cleanSkillName(v).toLowerCase();
}
function sameSkill(a: unknown, b: unknown): boolean {
  const ka = skillKey(a);
  return !!ka && ka === skillKey(b);
}
/** 按名字推断默认 type/range（参数卡同步过来的技能未显式配置时用） */
function inferSkillType(name: string): { type: "atk" | "heal" | "buff"; range: "melee" | "ranged" } {
  const n = String(name || "");
  if (/治|疗|愈|回复|恢复|回春|奶|复苏/.test(n)) return { type: "heal", range: "melee" };
  if (/盾|护|祝福|增益|强化|加攻|加防|buff/i.test(n)) return { type: "buff", range: "melee" };
  if (/球|箭|弹|术|咒|射|火|冰|雷|电|风|毒|远程/.test(n)) return { type: "atk", range: "ranged" };
  return { type: "atk", range: "melee" };
}
/** game.md buff 类型：防御/攻击/持续伤害/晕眩/无敌/加速 */
const BUFF_TYPES = ["Defense", "Attack", "Sustained_Damage", "Stunning", "Invincible", "Accelerate"];
/** 括号深度感知拆分：只在括号外按分隔符切技能（「A（lv1，失控）（lv1）、B（lv2）」不会切烂注记） */
function splitSkillList(raw) {
  const out = [];
  let buf = "";
  let depth = 0;
  const s0 = String(raw);
  const s = s0.length > 4096 ? s0.slice(0, 4096) : s0; // ★ 毒串守卫：逐字符迭代 + buf 拼接对 7.3MB 串是百 ms 级
  for (const ch of s) {
    if (ch === "\uFF08" || ch === "(") depth += 1;
    else if (ch === "\uFF09" || ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && "\u3001,\uFF0C;\uFF1B/|".includes(ch)) { out.push(buf); buf = ""; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf);
  return out;
}
/** ★ 快捷栏一页几格（HUD 物品栏 / 技能栏固定 4 列；前后端必须一致） */
const QUICKBAR_PAGE_SIZE = 4;

/** ★ 快捷栏补齐：把列表补到 padTo 的整数倍（至少一页），空格用 empty 占位。
 *  以前是「补齐到固定 8 格」，结果背包/技能超过 8 个时第 9 个起永远翻不出来。 */
function padQuickbar<T>(list: T[], padTo: number, make: () => T): T[] {
  const target = Math.max(padTo, Math.ceil(list.length / padTo) * padTo);
  while (list.length < target) list.push(make());
  return list;
}

/* ============================================================
   ★ 传送目标（teleportTarget）的签发与保活
   ---------------------------------------------------------------------
   背景（2026-11-17 实测复现，跨图传送完全失效）：
     「大地图 → 传送」点了之后，**后端已切图**（levelName=mulberryForest、
     事件写了「传送至 mulberryForest」、实体被 handleLevelChange 清空），
     **前端却仍停在桑镇**（HUD「当前：桑镇」、🐾 无野怪）→ 前后端关卡名 desync。

   根因：teleportTarget 是「一次性通道」，而它的清除写在**帧 tick 的第一行**：
       if (s.teleportTarget) s.teleportTarget = null;
     但 sys_travel 走**慢锁**（withSlowLock）、帧 tick 走**快锁**（withSessionLock）
     —— 两把锁**互不排斥**，却改**同一份 state 对象**。于是：
       ① sys_travel 设了 s.teleportTarget = {...}
       ② 下一拍帧 tick 进来，**第一行**就把它清成 null
       ③ 该拍 WS push 给前端的 state 里已无 teleportTarget
       ④ 前端 watch(() => state.value?.teleportTarget) 永远收不到 → 永不 switchLevel
     实测：连续 4 次 sys_travel，teleportTarget 有 2 次直接是 null。

   修法（保活而不是一拍即焚）：
     teleportTarget 附带一个「签发时刻」（issuedAt，存在目标对象内部），
     由**签发方**（sys_travel / sys_teleport / start）写入；
     帧 tick 清除时**只清除够老的**目标（≥ TELEPORT_KEEP_MS），
     新签发的目标至少存活 TELEPORT_KEEP_MS，保证前端有足够多的拍数消费到它。

     为什么不能简单「多留几拍」：前端 watch 消费后会**自行把 state.value.teleportTarget
     置 null**（App.vue:1553），且用 rev 去重（同一 rev 只传送一次），
     所以多留几拍不会造成重复传送——但必须靠 rev 去重兜底，否则玩家会被"绑住"。
   ============================================================ */

/** 传送目标保活时长（ms）：至少覆盖十几拍，足够前端 WS 推帧到达并被 watch 消费 */
const TELEPORT_KEEP_MS = 3000;

/**
 * 签发一个传送目标（覆盖 teleportTarget 并记录签发时刻）。
 * 所有设 teleportTarget 的地方都必须走这里，保证带 issuedAt。
 *
 * ★ 签发时刻**存在目标对象内部**（而不是 state 顶层的独立字段）：
 *   sys_travel（慢锁）与帧 tick（快锁）并发改同一份 state 对象，
 *   若把 issuedAt 放在 state 顶层，tick 读 tp 与读 issuedAt 之间可能被
 *   sys_travel 换掉目标 → 用**旧目标的时刻**判断**新目标**是否过期 → 误清。
 *   绑在对象内部后，tp 与 issuedAt 始终同属一个对象 → 读写天然一致。
 */
function issueTeleport(s: FieldSurvivalState, tp: TeleportTarget): void {
  s.teleportTarget = { ...tp, issuedAt: Date.now() } as TeleportTarget;
}

/**
 * 帧 tick 里的清理：只清除**已过期**的传送目标。
 * 新签发的（< TELEPORT_KEEP_MS）保留，等下一拍再判——这样即使有帧 tick
 * 插在签发与前端消费之间，也不会把目标抹掉。
 */
function clearExpiredTeleport(s: FieldSurvivalState): void {
  const tp = (s as any).teleportTarget as (TeleportTarget & { issuedAt?: number }) | null;
  if (!tp) return;
  const issuedAt = num(tp.issuedAt, 0);
  // ★ 没签发时刻的（老存档/手写注入）→ 立即清除，保持旧的「一拍即焚」行为，
  //   否则会永远留着（前端 rev 去重后也不会重复传送，但会污染 state 体积）。
  if (!(issuedAt > 0)) {
    (s as any).teleportTarget = null;
    return;
  }
  if (Date.now() - issuedAt >= TELEPORT_KEEP_MS) {
    (s as any).teleportTarget = null;
  }
}

/** ★ 快捷栏页码夹紧：物品/技能列表变短（用光/丢弃）后，页码不能停在不存在的页上 */
function clampQuickbarPages(s: FieldSurvivalState): void {
  const ip = Math.max(1, Math.ceil((s.items || []).length / QUICKBAR_PAGE_SIZE));
  const sp = Math.max(1, Math.ceil((s.skills || []).length / QUICKBAR_PAGE_SIZE));
  s.itemPage = Math.min(Math.max(0, Math.round(num(s.itemPage, 0))), ip - 1);
  s.skillPage = Math.min(Math.max(0, Math.round(num(s.skillPage, 0))), sp - 1);
}

/** ★ 技能排序：参数卡 skills 是「源之力（lv1，失控）（lv1）」这种带注记的脏字符串，
 *  直接按下标移动会把注记也一起搬乱。这里按 skillKey 分组（同名技能的多份原始条目
 *  算一组，内部相对顺序不变），再按 order 给出的名字顺序重排；
 *  order 里没点到的技能保持原相对顺序排在后面。返回重排后的原始条目数组。 */
function reorderCardSkills(card: Record<string, any> | undefined, order: string[]): unknown[] {
  const raw = Array.isArray(card?.skills) ? (card as Record<string, any>).skills as unknown[] : [];
  const groups = new Map<string, unknown[]>();
  const seq: string[] = [];
  raw.forEach((x) => {
    const k = skillKey(x);
    if (!k) return;
    let g = groups.get(k);
    if (!g) { g = []; groups.set(k, g); seq.push(k); }
    g.push(x);
  });
  if (!groups.size) return [];
  const keys = (order || []).map((n) => skillKey(n)).filter((k) => !!k && groups.has(k));
  seq.forEach((k) => { if (!keys.includes(k)) keys.push(k); });
  const out: unknown[] = [];
  keys.forEach((k) => { (groups.get(k) as unknown[]).forEach((x) => out.push(x)); });
  return out;
}

/** ★ 断线重连 / 宿主参数卡回灌时，按 s.skillOrder 还原技能顺序
 *  （宿主可能还没收到写回，直接用它下发的 skills 会把顺序冲掉） */
function applyCardSkillOrder(card: Record<string, any>, order?: string[]): void {
  if (!Array.isArray(order) || !order.length) return;
  if (!Array.isArray(card?.skills) || !card.skills.length) return;
  const next = reorderCardSkills(card, order);
  if (next.length) card.skills = next;
}

/** 从用户参数卡取技能（拆分 / 同名合并取最高 lv），套用 skillMeta 用户修改。
 *  ★ fix①：原实现「同名技能按出现次数改名」→ 参数卡里重复出现的技能会变成
 *    「暗核共鸣2 / 暗核共鸣3 / 源之力2 / 源之力3」这种**假技能**占满快捷栏，
 *    把真正的新技能挤到第 9 格之后（快捷栏只有 8 格 → 永远翻不出来）。
 *    现在同名只保留一格，lv 取最大值。
 *  ★ fix②：不再硬编码 8 格上限，只补到 4 的整数倍（快捷栏一页 4 格）。 */
function buildSkills(card: Record<string, unknown> | undefined, padTo = QUICKBAR_PAGE_SIZE, meta?: Record<string, any>): SkillSlot[] {
  const raw = Array.isArray(card?.skills) ? (card!.skills as unknown[]) : [];
  const seen = new Map<string, number>(); // 归一化技能名 → names 下标
  const names: string[] = [];
  const lvs: number[] = [];
  raw.forEach((s) => {
    const parts = typeof s === "string" ? splitSkillList(s) : [s];
    parts.forEach((p) => {
      const nm = cleanSkillName(p).slice(0, 12);
      if (!nm) return;
      const lvM = String(typeof p === "string" ? p : str((p as any)?.name)).match(/lv\s*(\d+)/i);
      const lv = lvM ? Math.max(1, Math.round(Number(lvM[1]))) : 1;
      const at = seen.get(nm.toLowerCase());
      if (at == null) {
        seen.set(nm.toLowerCase(), names.length);
        names.push(nm);
        lvs.push(lv);
      } else {
        lvs[at] = Math.max(lvs[at] || 1, lv);
      }
    });
  });
  const out: SkillSlot[] = names.map((name, i) => {
    const base = inferSkillType(name);
    const m = meta && meta[skillKey(name)];
    return {
      name,
      power: num(m?.power, 12 + i * 3),
      cost: num(m?.cost, 0),
      cd: num(m?.cd, 24 + i * 6),
      cdLeft: 0,
      type: m?.type || base.type,
      range: m?.range || base.range,
      lv: num(m?.lv, lvs[i] || 1),
      buff_type: m?.buff_type || "",
      effects_type: m?.effects_type || "",
      // ★ V2：攻击形状（缺省 circle = V1 圆形行为，向下兼容）
      attack_shape: attackShapeOf(m),
    };
  });
  return padQuickbar(out, padTo, () => ({
    name: "", power: 0, cost: 0, cd: 0, cdLeft: 0, empty: true,
  }));
}

/** 从用户参数卡取物品，补足占位物品。
 * ★ HUD 物品栏显示修复：原来直接把 "银鲳×16（钓鱼累积…）" 整串当 name + 写死 count=2，
 *   导致 HUD 显示 "银鲳×16（…）×2"，且 useItem 拿带尾巴的字符串去 useBagItem.find(name)
 *   匹配不到合并后的纯名 "银鲳" → 静默返回 "不在背包中" → 点击没反应、不消耗、无特效。
 *   现在按 parseItemRaw 解析（剥注记/×N），用纯名 + 实际合并数量；同名多份合并到一格。
 * ★ fix③：原来只生成固定 8 格（`n=8`），第 9 件起的物品**永远翻不出来**
 *   （快捷栏一页 4 格 → 最多 2 页就回到第一页，用户看到的现象）。
 *   现在不设上限，只补到 4 的整数倍。
 * ★ fix④：同名合并原来写的是 `counts[counts.length-1] += p.count`，只对**连续**同名正确；
 *   背包里出现 A,B,A 这种非连续同名时，A 的数量会被加到 B 上。改为按名下标累加。 */
function buildItems(
  card: Record<string, unknown> | undefined,
  padTo = QUICKBAR_PAGE_SIZE,
  itemMeta?: Record<string, ItemMeta>,
): ItemSlot[] {
  const raw = Array.isArray(card?.items) ? (card!.items as unknown[]) : [];
  const parsed = raw.map(parseItemRaw).filter((p) => p && p.name && p.count > 0);
  const seen = new Map<string, number>(); // 归一化物品名 → 下标
  const names: string[] = [];
  const counts: number[] = [];
  parsed.forEach((p) => {
    const k = itemKey(p.name);
    if (!k) return;
    const at = seen.get(k);
    if (at == null) {
      seen.set(k, names.length);
      names.push(p.name);
      counts.push(p.count);
    } else {
      counts[at] += p.count;
    }
  });
  const out: ItemSlot[] = names.map((name, i) => {
    const raw0 = parsed.find((p) => itemKey(p.name) === itemKey(name));
    const kind = raw0?.kind || guessKind(name);
    const heal = raw0?.heal ?? defaultHeal(name, kind);
    // ★ P2 属性特效：itemMeta 按展示名存（与 mergeBag 同口径），带进快捷栏槽位，
    //   前端才能给物品按钮铺法术图标背景（此前只写在 itemMeta 里，槽位拿不到）。
    const im = itemMeta && (itemMeta[name] || itemMeta[name.toLowerCase()]);
    return { name, count: counts[i], kind, heal, effects_type: im?.effects_type || "" };
  });
  return padQuickbar(out, padTo, () => ({ name: "", count: 0, heal: 0, empty: true }));
}

function makeEntity(
  role: Record<string, unknown> | undefined,
  side: Entity["side"],
  x: number,
  y: number,
  idx: number,
): Entity {
  const hp = num(role?.hp, side === "enemy" ? 60 : 100) || 100;
  return {
    id: str(role?.id, `${side}_${idx}`),
    name: str(role?.name, side === "enemy" ? `野兽${idx + 1}` : `角色${idx + 1}`),
    side,
    x,
    y,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    atk: side === "enemy" ? 8 : 14,
    level: num(role?.level, 1) || 1,
    avatarPath: str(role?.avatarPath) || undefined,
    facing: 0,   // 角度制：0=右 90=下 180=左 270=上
    cooldown: 0,
    alive: true,
  };
}

function emptyState(ctx?: PluginGameContext): FieldSurvivalState {
  const card = (ctx?.playerCard || {}) as Record<string, unknown>;
  const _wn = str((ctx as any)?.worldName, "");
  const _wid = (ctx as any)?.worldId;
  return {
    phase: "select",
    version: 3,                  // v3：3000m 世界 + 米单位 + scale 元数据
    tick: 0,
    // ★ v6+：把宿主注入的当前世界身份写进 state 顶层，前端可同步从 state.value 拿到。
    //   init/start_init 会再覆盖一次（兜底）。Map 数据绑定 / 角色面板 / 事件源都靠它。
    ...(_wn ? { worldName: _wn } : {}),
    ...(_wid != null && _wid !== "" ? { worldId: _wid } : {}),
    world: { w: WORLD_X_RANGE[1] - WORLD_X_RANGE[0], h: WORLD_Z_RANGE[1] - WORLD_Z_RANGE[0] },
    /** v3 增强：玩家出生点 (0,0) */
    spawn: { ...PLAYER_SPAWN },
    /** v3 增强：scale / 视距配置 */
    scale: {
      meter: TERRAIN_SCALE_METER,
      block_size: TERRAIN_BLOCK_SIZE_M,
      chunk_size_blocks: CHUNK_SIZE_BLOCKS,
      chunk_size_meters: CHUNK_SIZE_M,
      ground_size: TERRAIN_GROUND_SIZE_M,
      ground_height: TERRAIN_GROUND_HEIGHT_M,
      x_range: [...WORLD_X_RANGE],
      z_range: [...WORLD_Z_RANGE],
    },
    roles: Array.isArray(ctx?.roles) ? ctx!.roles! : [],
    selections: { participants: [], spectators: [], enemies: [] },
    /** ★ fix⑤：前端 localEnemies 状态（开局未上报 bounds 时按世界边界处理） */
    mapBounds: null,
    localMobsEpoch: 0,
    entities: [],
    chests: [],
    potions: [],
    floaters: [],
    vfx: [],   // ★ game.md 打击特效：宿主侧生成的战斗粒子（spark/explosion/slash_arc/fireball/heal_ring/buff_ring）
    skills: buildSkills(card),
    items: buildItems(card, QUICKBAR_PAGE_SIZE, undefined),
    skillMeta: {},
    itemMeta: {},
    skillPage: 0,
    itemPage: 0,
    playerCard: card,
    exp: 0,
    money: 0,
    drops: [],
    kills: 0,
    events: [],
    map: null,
    mapSource: "fallback",
    regions: [],                 // ★ v4：由 initRegions() 填充（城镇 + 6 野区）
    town: null,                  // ★ v4：由 ensureTown() 填充（建筑 + 中立角色）
    // ★ 实体形象：图库 / 角色绑定 / 生成状态（persistSys 持久化）
    spriteGallery: [],
    spriteBinds: {},
    spriteGen: { status: "idle", message: "", at: 0 },
    spriteRevision: 0,
    result: null,
  };
}

// ---------------------------------------------------------------------------
// 战斗与推进
// ---------------------------------------------------------------------------

/** 按地图 archetypes 生成一波敌人/宝箱/血瓶（无地图时回退内置逻辑）
 *  ★ v3：怪物 spawn 在玩家周围 ±100 米（玩家在 (0,0)，开局就能看见） */
/** ★ fix③：波次/敌人落点统一围绕玩家当前位置（而不是全图随机） */
function spawnAnchor(s: FieldSurvivalState, minM: number, maxM: number): { x: number; y: number } {
  const p = s.entities.find((e) => e.side === "player");
  const cx = p ? p.x : PLAYER_SPAWN.x;
  const cy = p ? p.y : PLAYER_SPAWN.y;
  const angle = rnd(0, Math.PI * 2);
  const distM = minM + rnd(0, maxM - minM);
  return { x: clampX(cx + Math.cos(angle) * distM), y: clampY(cy + Math.sin(angle) * distM) };
}

function spawnWave(s: FieldSurvivalState, wave: number) {
  // 找玩家（怪物围着他刷）
  const player = s.entities.find((e) => e.side === "player");
  const px = player?.x ?? PLAYER_SPAWN.x;
  const py = player?.y ?? PLAYER_SPAWN.y;

  const archs = (s.map?.enemy_archetypes && s.map.enemy_archetypes.length)
    ? s.map.enemy_archetypes
    : null;
  if (archs) {
    const wavesCfg = (s.map?.waves && s.map.waves.length ? s.map.waves : [{ archetype: archs[0].id, count: 3, interval: 600 }]);
    const pick = wavesCfg[Math.min(wave - 1, wavesCfg.length - 1)] || wavesCfg[0];
    const arch = archs.find((a) => a.id === pick.archetype) || archs[0];
    const count = Math.max(1, Math.min(6, num(pick.count, 3) + Math.floor(wave / 3)));
    for (let i = 0; i < count; i++) {
      const angle = rnd(0, Math.PI * 2);
      const dist = 30 + rnd(0, 70);              // 30-100 米
      const e = makeEntity(
        { id: `${arch.id}_${wave}_${i}`, name: arch.name, hp: Math.round(arch.hp + (wave - 1) * 8), level: arch.lv },
        "enemy",
        clampX(px + Math.cos(angle) * dist),
        clampY(py + Math.sin(angle) * dist),
        i,
      );
      e.atk = Math.round(arch.atk + (wave - 1) * 1.5);
      (e as any).bounty = { ...arch.bounty };
      (e as any).def = arch.def;
      s.entities.push(e);
    }
    // 宝箱/血瓶只在第一波铺设（地图数据，x/y 已在 ±1500 范围内）
    if (wave === 1) {
      (s.map?.chests || []).forEach((c, i) => {
        s.chests.push({ id: `chest_map_${i}`, x: clampX(c.x), y: clampY(c.y), opened: false, ...(c as any) });
      });
      (s.map?.potions || []).forEach((p, i) => {
        s.potions.push({ id: `potion_map_${i}`, x: clampX(p.x), y: clampY(p.y), heal: num(p.heal, 40) });
      });
    }
    return;
  }
  // 内置回退
  const count = Math.min(2 + wave, 6);
  for (let i = 0; i < count; i++) {
    const angle = rnd(0, Math.PI * 2);
    const dist = 30 + rnd(0, 70);
    const e = makeEntity(
      { id: `enemy_${s.tick}_${i}`, name: `野兽 ${i + 1}`, hp: 45 + wave * 12, level: wave },
      "enemy",
      clampX(px + Math.cos(angle) * dist),
      clampY(py + Math.sin(angle) * dist),
      i,
    );
    e.atk = 7 + wave * 2;
    s.entities.push(e);
  }
  for (let i = 0; i < 2; i++) {
    const angle = rnd(0, Math.PI * 2);
    const dist = 25 + rnd(0, 30);
    s.chests.push({ id: `chest_${s.tick}_${i}`, x: clampX(px + Math.cos(angle) * dist), y: clampY(py + Math.sin(angle) * dist), opened: false });
  }
  for (let i = 0; i < 3; i++) {
    const angle = rnd(0, Math.PI * 2);
    const dist = 20 + rnd(0, 25);
    s.potions.push({ id: `potion_${s.tick}_${i}`, x: clampX(px + Math.cos(angle) * dist), y: clampY(py + Math.sin(angle) * dist), heal: 18 });
  }
}

function pushEvent(s: FieldSurvivalState, text: string) {
  s.events.push(text);
  if (s.events.length > 40) s.events = s.events.slice(-40);
}

/**
 * ★ V2（2026-11-13）：飘字支持 kind / color。
 *   背景：前端 App.vue 的飘字渲染早就是 `f.color || "#fff"`，但**宿主从来没写过 color**
 *   → 玩家/野怪受伤都是白字。V2 的「粉红扣血值（玩家）/ 红色扣血值（野怪）」必须先把颜色喂进去。
 *   不传 opts 的老调用点行为完全不变（向后兼容）。
 */
function floater(s: FieldSurvivalState, text: string, x: number, y: number,
                opts?: { kind?: string; color?: string }) {
  s.floaters.push({
    id: `f_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    text, x, y, life: 24,
    kind: opts?.kind,
    color: opts?.color,
    // ★ 2026-12-13 绝对到期时间（毫秒）：tick 停时飘字仍按时消失
    expireAt: Date.now() + 24 * TICK_MS_MS,
  });
  if (s.floaters.length > 30) s.floaters = s.floaters.slice(-30);
}

/** ★ game.md 打击特效：宿主侧推送 VFX 粒子（kind 与前端 drawVfxLayer 对齐）
 *  ★ V2_2（2026-11-13）改造5/6：特效叠加密度控制 ——
 *    · 每个实体最多同时 3 个特效：第 4 个到达时**立即清除**该实体最旧的残留，只留最新 3 个；
 *    · 野怪（side=enemy 的实体）产出的特效**全局**最多 5 个（密度控制，防多怪围攻刷屏）。
 *    判定「野怪特效」= entityId 指向 side=enemy 的实体。 */
function pushVfx(s: FieldSurvivalState, p: Record<string, any>) {
  if (!Array.isArray((s as any).vfx)) (s as any).vfx = [];
  (s as any).vfx.push({
    id: `vfx_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    ...p,
    // ★ 2026-12-13 绝对到期时间（毫秒）：特效回收不再依赖 tick 推进
    expireAt: Date.now() + (Number(p.life) > 0 ? Number(p.life) : 10) * TICK_MS_MS,
  });
  const arr: any[] = (s as any).vfx;
  // entityId → side 查找表（实体数少，每帧重建成本可忽略）
  const sideOf = new Map<string, string>();
  for (const e of s.entities) sideOf.set(String(e.id), e.side);
  const MAX_PER_ENTITY = 3;   // ★ V2_2 改造5/6：单实体特效上限（第 4 个挤掉最旧）
  const MAX_MOB_TOTAL = 5;    // ★ V2_2 改造5：野怪特效全局密度上限
  const perEnt = new Map<string, number>();
  let mobCount = 0;
  const keep: any[] = [];
  // 从最新往回扫：新特效优先保留，旧残留被挤出
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    const entKey = v.entityId != null ? String(v.entityId) : null;
    if (entKey != null) {
      const cnt = perEnt.get(entKey) || 0;
      if (cnt >= MAX_PER_ENTITY) continue;      // 该实体残留已满 3 → 丢弃更旧的
      perEnt.set(entKey, cnt + 1);
    }
    if (entKey != null && sideOf.get(entKey) === "enemy") {
      if (mobCount >= MAX_MOB_TOTAL) continue;  // 野怪特效全局密度已满 → 丢弃最旧
      mobCount += 1;
    }
    keep.push(v);
  }
  keep.reverse();
  // 绝对上限兜底（无 entityId 的散特效不受每实体上限约束）
  (s as any).vfx = keep.length > 60 ? keep.slice(-60) : keep;
}

/**
 * ★ game.md「默认 4 个技能特效沿用」：按技能名归类特效
 *   远程类 → 火球(atk/ranged)  治疗类 → 治疗(heal)
 *   加强类 → 护盾(buff)        其余 → 冲斩(atk/melee)
 */
function skillFxKind(skill: { name: string; type?: string; range?: string }): "melee" | "ranged" | "heal" | "buff" {
  // ★ game.md 技能修改：显式 type/range 优先（atk+melee→冲斩刀光 / atk+ranged→火球 / heal→治疗环 / buff→护盾环）
  const t = String((skill as any)?.type || "");
  if (t === "heal") return "heal";
  if (t === "buff") return "buff";
  if (t === "atk") return str((skill as any)?.range, "melee") === "ranged" ? "ranged" : "melee";
  const n = String(skill?.name || "");
  if (/治|疗|愈|回复|恢复|回春|奶|复苏/.test(n)) return "heal";
  if (/盾|护|祝福|增益|强化|加攻|加防|buff/i.test(n)) return "buff";
  if (/球|箭|弹|术|咒|射|火|冰|雷|电|风|毒|远程/.test(n)) return "ranged";
  return "melee";
}

// ════════════════════════════════════════════════════════════════
// ★ AI 托管子系统（移植自 cache/entry.js，确保 entry.ts 为真源、重编不被覆盖）
//   设计：AI 大脑经前端 sendAICommand → ai_command action 改 state 标记；
//   本文件 tick 循环按标记驱动 ally；采集产出交由前端事件引擎（地图集脚本）。
// ════════════════════════════════════════════════════════════════

/** ★ AI 采集到点：只打到达标记，产出交给前端事件引擎（地图集脚本） */
function resolveAIGather(s: any, ent: any, g: any) {
  ent._aiGatherArrived = { zoneName: String(g.zoneName || ""), tick: s.tick, reqId: String(g.reqId || "") };
  pushEvent(s, ent.name + " 到达" + (g.zoneName || "野外") + "，开始采集");
  floater(s, "采集中...", ent.x, ent.y - 1.5);
  pushVfx(s, { kind: "spark", entityId: ent.id, x: ent.x, y: ent.y, life: 10, total: 10, color: "#9CFF6B" });
  if (!s.aiGatherCd || typeof s.aiGatherCd !== "object") s.aiGatherCd = {};
  s.aiGatherCd[ent.id + "|" + (g.zoneName || "_")] = s.tick + AI_GATHER_COOLDOWN_TICKS;
  g.paid = true;
  return true;
}

/** ★ AI 交互：到点后给目标挂对话气泡 */
function resolveAIInteract(s: any, ent: any, it: any) {
  const tgt = s.entities.find((e: any) => e.id === it.targetId && e.alive);
  if (!tgt) return false;
  pushEvent(s, `${ent.name} 与 ${tgt.name} 交谈`);
  floater(s, "…", tgt.x, tgt.y - 1.5);
  if (!Array.isArray(s.aiTalks)) s.aiTalks = [];
  s.aiTalks.push({
    id: `t_${s.tick}_${Math.random().toString(36).slice(2, 6)}`,
    from: ent.name, to: tgt.name, targetId: tgt.id, x: tgt.x, y: tgt.y, life: 30,
  });
  if (s.aiTalks.length > 20) s.aiTalks = s.aiTalks.slice(-20);
  it.done = true;
  return true;
}

/** ★ AI 托管每 tick 执行器：采集到点结算 / 交互到点触发 / 超时清理 */
function tickAIOrders(s: any) {
  const ents = Array.isArray(s.entities) ? s.entities : [];
  ents.forEach((ent: any) => {
    const g = ent._aiGather;
    if (g && !g.paid) {
      const arrived = dist(ent, { x: g.x, y: g.y }) <= AI_GATHER_ARRIVE_M;
      const elapsed = s.tick - (g.startedTick || s.tick);
      if (arrived && elapsed >= AI_GATHER_TICKS) {
        const cdKey = `${ent.id}|${g.zoneName || "_"}`;
        const cdUntil = num((s.aiGatherCd || {})[cdKey], 0);
        if (s.tick >= cdUntil) {
          ent.actionBobMs = 300;
          resolveAIGather(s, ent, g);
        } else {
          g.paid = true;
        }
      } else if (elapsed > AI_GATHER_TICKS * 6) {
        g.paid = true;
      }
      if (g.paid) delete ent._aiGather;
    }
    const it = ent._aiInteract;
    if (it && !it.done) {
      const tgt = s.entities.find((e: any) => e.id === it.targetId && e.alive);
      if (!tgt) {
        it.done = true;
      } else if (dist(ent, tgt) <= AI_INTERACT_M) {
        ent.actionBobMs = 300;
        resolveAIInteract(s, ent, it);
      } else if (s.tick - (it.startedTick || s.tick) > 600) {
        it.done = true;
      }
      if (it.done) delete ent._aiInteract;
    }
  });
}

/** 按权重抽一项（掉落表用）。表空 / 权重全 0 → null */
function pickWeighted<T extends { w?: number }>(list: T[] | undefined | null): T | null {
  const arr = Array.isArray(list) ? list.filter((x) => x && typeof x === "object") : [];
  if (!arr.length) return null;
  const total = arr.reduce((a, b) => a + Math.max(0, num((b as any).w, 1)), 0);
  if (total <= 0) return arr[Math.floor(rnd(0, arr.length))] || null;
  let r = rnd(0, total);
  for (const it of arr) {
    r -= Math.max(0, num((it as any).w, 1));
    if (r <= 0) return it;
  }
  return arr[arr.length - 1] || null;
}

/** 是否「核类物品」（暗核）：使用 → 给经验 + 有概率触发 AI 判技能。
 *  判定顺序：itemMeta[name].grant === "skill" / .core === true（数据驱动）→ 名字命中 CORE_ITEM_RE */
function isCoreItem(s: FieldSurvivalState, it: { name?: string } | undefined): boolean {
  const nm = str(it?.name);
  if (!nm) return false;
  const meta = ((s.itemMeta || {}) as Record<string, any>)[nm];
  if (meta && typeof meta === "object") {
    if (String(meta.grant || "") === "skill" || meta.core === true) return true;
  }
  return CORE_ITEM_RE.test(nm);
}

/** ★ 野怪击杀奖励①：击杀野怪 → 概率在尸体处掉一个宝箱（走过去开启）
 *  掉落表优先级：实体 dropTable（来自地图 enemy_archetypes[].dropTable）→ s.dropTable → DEFAULT_DROP_TABLE */
function dropKillChest(s: FieldSurvivalState, target: Entity): void {
  if (Math.random() >= KILL_DROP_CHEST_P) return;
  const table =
    (Array.isArray((target as any).dropTable) && (target as any).dropTable.length
      ? (target as any).dropTable
      : Array.isArray(s.dropTable) && s.dropTable.length
        ? s.dropTable
        : DEFAULT_DROP_TABLE) as Array<{ name: string; w: number }>;
  const pick = pickWeighted(table);
  const item = str(pick?.name, "干粮");
  const bounty = (target as any).bounty as { exp?: number; money?: number } | undefined;
  const lv = Math.max(1, Math.round(num(target.level, 1)));
  const exp = Math.max(5, Math.round(num(bounty?.exp, 8 + lv * 4) * 0.5));
  const money = Math.max(3, Math.round(num(bounty?.money, 5 + lv * 3) * 0.5));
  // ★ fix（2026-10-16）：「杀了整张图也不见地上有宝箱」的第二个原因 ——
  //   宝箱原来**正好掉在尸体坐标**上，而近战击杀时玩家就站在尸体旁（<CHEST_PICKUP_M=2），
  //   于是下一 tick 的「走近自动开箱」立刻把它吃掉：宝箱存在过，但玩家**永远看不到**，
  //   只看到一行「打开宝箱：干粮」的日志。
  //   两处修正：
  //     ① 掉落点从尸体随机散开 0.7~1.7 米（像"从尸体里崩出来"，不在脚下）；
  //     ② 带 bornTick，开启判定前有 CHEST_GRACE_TICKS 的保护期，先让玩家看见宝箱落地。
  const ang = rnd(0, Math.PI * 2);
  const off = 0.7 + rnd(0, 1.0);
  const cx = clampX(target.x + Math.cos(ang) * off);
  const cy = clampY(target.y + Math.sin(ang) * off);
  s.chests = Array.isArray(s.chests) ? s.chests : [];
  s.chests.push({
    id: `chest_kill_${s.tick}_${s.chests.length}`,
    x: cx,
    y: cy,
    opened: false,
    loot: { exp, money, item },
    tier: 1,
    bornTick: Math.round(num(s.tick, 0)),
  } as Chest);
  floater(s, "掉落宝箱", cx, cy - 2);
  pushEvent(s, `${target.name} 掉落了一个宝箱`);
}

/**
 * ★ 站桩假人回血（宿主侧，2026-10-29 新增/修）
 * ======================================
 * 「站桩模式」的设计：假人站着挨打，血条自动回复，**不还手、不给经验**。
 *
 * ★ 为什么必须放在宿主（而不是前端 E70 脚本的 setInterval）：
 *   假人的 hp 是**宿主权威**字段 —— 玩家打它的伤害在 entry.ts `damage()` 里结算。
 *   若「伤害在宿主、回血在前端」，两边各记一份账，永远对不上：
 *     宿主 damage() 185 → 113，回推给前端；
 *     前端合并时用自己的 185 覆盖 → 下一次上报又把 185 写回宿主 → **伤害被完全抹掉**。
 *   （实测：连打 3 刀，事件日志「普攻命中 伤害 72」×3，血量恒 185 不动。）
 *   ★ 伤害与回血**同源**（都在宿主）→ 账才对得上，前端只需做「模式切换 + UI」。
 *
 * 回血规则（与原 E70 前端实现一致，保持玩家可见的行为不变）：
 *   - 频率：每 1 秒（10 tick）一次
 *   - 血量：最大血量的 5%（至少 1 点），不超过 maxHp
 *   - 被打到 0 血 → 原地复活（满血）
 */
const STAND_REGEN_TICKS = 10;             // 每 10 tick（= 1 秒）回一次
const STAND_REGEN_RATIO = 0.05;           // 每次回 5%
/** 每 tick 递减的回血计时器（挂在实体上，不污染 Entity 类型） */
const STAND_REGEN_TIMER = "__standRegenTimer";

function standDummyRegen(s: FieldSurvivalState): void {
  for (const e of s.entities) {
    const ex = e as any;
    if (ex.trainingDummy !== true) continue;
    if (String(ex.dummyMode || "") !== "stand") continue;
    if (e.alive === false) continue;
    // 计时器递减
    let t = Math.max(0, num(ex[STAND_REGEN_TIMER], 0) - 1);
    // 被打到 0 血（死亡淡出期）→ 原地复活（满血）
    if (e.hp <= 0) {
      e.hp = Math.max(1, Math.round(num(e.maxHp, e.hp) || 1));
      (ex as any).deathMs = undefined;
      t = 0;
    } else if (t <= 0) {
      // 到点回血：5%（至少 1 点）
      const maxHp = Math.max(1, Math.round(num(e.maxHp, e.hp) || 1));
      if (e.hp < maxHp) {
        e.hp = Math.min(maxHp, e.hp + Math.max(1, Math.round(maxHp * STAND_REGEN_RATIO)));
      }
      t = STAND_REGEN_TICKS;
    }
    ex[STAND_REGEN_TIMER] = t;
  }
}

/**
 * ★ V2（2026-11-13）：伤害结算 + 头顶徽章 + 带色飘字。
 *
 * @param src 致伤来源（**可选**）：只有「用技能/物品造成的伤害」才传，
 *   用来给头顶徽章提供「被攻击技能最新图样」（法术图标）。
 *   野怪平A / 盟友平A 不传 → 圆圈内兜底显示「伤」。
 */
function damage(s: FieldSurvivalState, target: Entity, amount: number, attacker?: Entity,
                src?: { icon?: string; label?: string }) {
  // ★ 2026-12-12 修「脱离攻击范围还一直挨打」：野怪平A 在结算口再校验一次距离。
  //   调用点虽然都先判距离，但宿主实体与前端可见实体可能短暂错位/被击退，
  //   只靠调用点会出现「屏幕上看已经拉开，血还在掉」。技能/AI 技能带 src 不在此限。
  if (attacker && attacker.side === "enemy" && !src) {
    const reach = mobAttackReach(attacker);
    if (dist(attacker, target) > reach + 0.75) return;
  }
  // ★ 副本天气机制（v0.7.0）：副本内敌人打玩家 → 伤害 × 天气修正（夜袭 +20% / 雾 -10%…）。
  //   只对「副本内、敌人打玩家」生效；玩家打敌人 / 副本外不受影响。
  if (target.side === "player" && attacker && attacker.side === "enemy" && amount > 0) {
    const wm = dungeonWeatherOf(s);
    if (wm && wm.enemyAtkMul !== 1) amount = Math.max(1, Math.round(amount * wm.enemyAtkMul));
  }
  // ★ 诡异副本 boss 阶段（2026-12-15）：p1 免疫（打不动）/ p2 减伤 90% / p3 可杀。
  //   阶段由「已收集真相碎片数」驱动 → 玩家必须先探索真相才打得死她（解谜线与战斗线自然分流）。
  if ((target as any)?.dungeonBoss === true && amount > 0) {
    const pinfo = dungeonBossPhaseInfo(s);
    if (pinfo.immune) {
      amount = 0;
      floater(s, "打不动", target.x, target.y - 1.6);
      pushEvent(s, `${target.name} 挡下了这一击（${pinfo.desc || "现在伤不了她"}）`);
    } else if (pinfo.reduce > 0) {
      amount = Math.max(1, Math.round(amount * (1 - pinfo.reduce)));
    }
  }
  // ★ 2026-12-12 载具代伤（用户口径）：驾驶/乘坐中玩家受伤 → 伤害整体转给载具实体（先扣载具血，
  //   玩家不掉血）；载具血尽走 side==="vehicle" 损毁链路（convoyVehicleDown 回包 → 前端自动
  //   回库+强制下车+toast）。载具实体已不在（收回/丢失）→ 清乘坐镜像防悬挂。
  if (target.side === "player" && amount > 0) {
    const _ride = (s as any).vehicleRide as { vehicleId?: string; mode?: string } | null;
    if (_ride?.vehicleId) {
      const _veh = s.entities.find((e) => e.id === `veh_${_ride.vehicleId}` && (e as any).side === "vehicle" && e.alive !== false);
      if (_veh) {
        // 递归入 veh：带 src（绕过野怪距离二次校验——该校验已按玩家位置通过，骑乘位差可误杀）
        damage(s, _veh, amount, attacker, { icon: src?.icon, label: src?.label || "载具代伤" });
        return;
      }
      (s as any).vehicleRide = null;
      (s as any).driverMoveTo = null;
    }
  }
  // ★ AI 托管：玩家战斗状态打点（damage 是所有伤害的唯一入口 —— 普攻/技能/AI 攻击/怪物攻击都走这里）
  //   玩家参与（挨打或出手）即视为进入交战 → engaged。
  //   判据放在这里而不是「附近有敌人」，是因为战斗的开始必然产生一次伤害结算。
  if (amount > 0 && (target?.side === "player" || attacker?.side === "player")) {
    const pc = (s.playerCombat ||= {
      level: "none" as const,
      lastCombatTick: 0,
      sinceTick: 0,
      nearbyEnemies: 0,
    });
    pc.lastCombatTick = s.tick;
    if (pc.level !== "engaged") {
      pc.sinceTick = s.tick;
      pc.level = "engaged";
    }
  }
  target.hp = clamp(target.hp - amount, 0, target.maxHp);
  // ★ 诡异副本：怪打中玩家 = **帮你违规**（onHit）——同拍只判定一次（否则多只怪同帧会连判）
  //   惩罚默认 hp（渐进）→ 被撞一下掉血，而不是直接被踢出副本。
  if (target.side === "player" && attacker && amount > 0 && str((attacker as any).dungeonOnHit)) {
    const tickNow = Math.round(num(s.tick, 0));
    if ((s as any)._dungeonOnHitTick !== tickNow) {
      (s as any)._dungeonOnHitTick = tickNow;
      const forbid = str((attacker as any).dungeonOnHit);
      const pt = str((attacker as any).dungeonOnHitPoint);
      checkDungeonRule(s, forbid, `${str(attacker.name) || "它"} 撞上了你`, {
        point: pt || undefined,
        value: pt ? "on" : undefined,
        punish: str((attacker as any).dungeonOnHitPunish) || "hp",
      });
    }
  }
  // ★ game.md 普攻特效：被击者白闪 + 命中火花/爆炸；攻击者小跳（amount=0 的「未命中」占位不触发）
  if (amount > 0) {
    (target as any).hitFlashMs = 250;
    // ★ V2_2（2026-11-13）改造5：野怪普攻也要有普攻特效 ——
    //   此前只有 mockHost/dev 桩有 pushAttackVfx（真机 damage 从没给野怪出攻击特效），
    //   玩家被怪打时只看到自己闪红，看不到「谁打的」。补：从攻击者位置出
    //   slash_arc（近战）/ fireball（远程），angle 指向受击者（前端读 p.angle）。
    //   这些野怪特效受 pushVfx 的密度控制（每实体 ≤3 / 野怪全局 ≤5）。
    if (attacker && attacker.side === "enemy") {
      const _adx = target.x - attacker.x, _ady = target.y - attacker.y;
      const _aAng = (Math.atan2(_ady, _adx) * 180) / Math.PI;
      if ((attacker as any).isRanged) {
        pushVfx(s, { kind: "fireball", entityId: attacker.id, targetEntityId: target.id,
          x: attacker.x, y: attacker.y, targetX: target.x, targetY: target.y,
          facing: num((attacker as any).facing, 0), life: 16, total: 16, color: "#ff8c3a", size: 1 });
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: attacker.id,
          x: attacker.x, y: attacker.y, facing: num((attacker as any).facing, 0), angle: _aAng,
          life: 10, total: 10, color: "#ff7b6b", size: 1.2 });
      }
    }
    pushVfx(s, { kind: "spark", entityId: target.id, x: target.x, y: target.y, life: 8, total: 8, color: "#ff5a5a" });
    pushVfx(s, { kind: "explosion", entityId: target.id, x: target.x, y: target.y, life: 6, total: 6, color: "#ff8c3a" });
    if (attacker) (attacker as any).actionBobMs = 300;
    // ★ V2：飘字带色（玩家受击=粉红 / 敌怪受击=红）+ 头顶 hurt 徽章
    const hurtColor = target.side === "enemy" ? HURT_ENEMY_COLOR : HURT_PLAYER_COLOR;
    floater(s, `-${Math.round(amount)}`, target.x, target.y - 1.2, { kind: "damage", color: hurtColor });
    setHeadBadge(s, target, {
      kind: "hurt",
      color: hurtColor,
      icon: src?.icon || undefined,
      label: src?.label || HURT_LABEL,
      bornTick: s.tick,
      expireTick: s.tick + HURT_BADGE_TICKS,
    });
    // ★ P1 打击感：震屏 + 顿帧 + 击退（entry.ts 驱动，通过 state 传前端）
    s.screenShake = 6; s.screenShakeIntensity = 4;
    s.hitStopFrames = 3;
    if (attacker) {
      const dx = target.x - attacker.x, dy = target.y - attacker.y;
      const d = Math.hypot(dx, dy) || 1;
      (target as any).knockbackVx = (dx / d) * 0.4;
      (target as any).knockbackVy = (dy / d) * 0.4;
    }
  }
  //  ★ fix：必须加 `!(target as any).deathMs` 守卫 ——
  //   死亡淡出期（400ms = 4 tick）内 alive 仍为 true（见下方注释，故意不清 alive），
  //   此时再打这具尸体，`hp <= 0 && alive` 会**再次**成立 →
  //   击杀计数/经验/金钱/掉落宝箱被重复结算（实测：连打 3 下 kills +3、掉宝箱多摇 3 次）。
  //   表现：HUD 击杀数虚高、击杀类任务提前完成、一具尸体掉多个宝箱。
  //   deathMs 归零时同帧会置 alive=false，所以死亡后不会再进来。
  if (target.hp <= 0 && target.alive && !(target as any).deathMs) {
    (target as any).deathMs = 400;   // ★ P1 打击感：死亡淡出 400ms（alive 不清，等淡出结束后 tick 循环清）
    // ★ 2026-12-12「杀不死的野怪」：击杀即记账 —— 淡出窗口内前端 payload 持续上报，
    //   宿主下一拍重建会把 0 血尸体重建成活怪（满血僵尸或 clamp→1 血僵尸），
    //   表现：杀不死+反复掉宝箱 / 回扣血+锁血。记下 id，重建循环跳过（见 applyLocalEnemies）。
    {
      const arr = (s.killedLocalMobIds ||= []);
      const tid = String(target.id);
      if (!arr.includes(tid)) {
        arr.push(tid);
        if (arr.length > 500) arr.splice(0, arr.length - 500); // 防无限增长（丢最旧）
      }
    }
    // target.alive = false;           // ← 不清！alive=false 会让前端不渲染实体，看不到淡出
    // ★ 任务板：护送货物被打掉 → 对应任务判失败（玩家可在任务板放弃后重接）
    if (String(target.id).startsWith(QUEST_CARGO_PREFIX)) {
      const qid = String(target.id).slice(QUEST_CARGO_PREFIX.length);
      const qp = (s.quests || {})[qid];
      if (qp && qp.status === "active") {
        qp.status = "failed";
        qp.failReason = "cargo";
        qp.cargoId = "";
        const qd = questById(s, qid);
        s.questNotice = `护送失败：${qd ? qd.title : qid}（货物被打掉了）`;
        pushEvent(s, `护送失败：${qd ? qd.title : qid}`);
      }
    }
    if ((target as any).trainingDummy === true) {
      // ★ 练习假人被摧毁：不给经验/金钱/掉落/宝箱（设计文档：模拟实战模式击碎才有经验，
      //   而那笔经验由事件脚本按 flag 发——这里只做"倒下"表现）。
      //   模拟实战模式下写 flag `dummy_destroyed_<实体id>`（事件脚本据此判定）；
      //   站桩模式下事件脚本自会回血，不写 flag。
      //   ★ setPlayerFlag 走 pluginData（player_flags 表）——与事件引擎 flagCache 同源。
      //   damage() 是同步函数拿不到 ctx，这里 fire-and-forget（后端 handle_action 闭包里的 context）。
      const dummyMode = String((target as any).dummyMode || "");
      if (dummyMode !== "stand") {
        const dummyFlagKey = `dummy_destroyed_${target.id}`;
        void setPlayerFlag(ctxRef?.(), dummyFlagKey, true);
        pushEvent(s, `${target.name} 散架了`);
      } else {
        // ★ 站桩模式：假人被打到 0 血不是「散架」，而是**原地复活**（standDummyRegen 负责回满）。
        //   文案要区分，否则玩家会以为站桩假人被永久打死了。
        pushEvent(s, `${target.name} 重新立了起来`);
      }
    } else if (target.side === "vehicle") {
      // ★ 载具（2026-12-07）被打坏：不给经验/金钱/掉落；回包前端回库+强制下车+清乘坐态；
      //   实体当帧移除（不做尸体淡出——载具是「拖回车库」不是倒地）
      const vid = String(target.id).replace(/^veh_/, "");
      (s as any).convoyVehicleDown = { vehicleId: vid, at: Date.now() };
      (s as any).vehicleRide = null;
      (s as any).driverMoveTo = null;
      s.entities = s.entities.filter((e) => e.id !== target.id);
      pushEvent(s, `${target.name} 被打坏，拖回车库修整`);
    } else if (target.side === "ally") {
      /* ★ 2026-11-14 死亡自动脱队：组队/托管的 ally 阵亡 → 自动移出队伍 + 清 AI 托管标记。
       *   「死了的话就自动脱离队伍吧」——否则 partyIds 挂着死实体 id，跟随循环找不到人
       *   （表现为「跟随不跟随」），角色面板勾选与实际状态也对不上。
       *   尸体照常淡出，随后从实体表移除（见下方 filter）；召唤 / 重新勾选组队即满血复活
       *   （sys_party → tpAllyNear）。 */
      const wasInParty = Array.isArray(s.partyIds) ? s.partyIds.indexOf(target.id) >= 0 : false;
      const wasManaged = (target as any)._aiManaged === true
        || (Array.isArray(s.aiManagedIds) && s.aiManagedIds.map(String).indexOf(String(target.id)) >= 0);
      if (Array.isArray(s.partyIds)) {
        s.partyIds = s.partyIds.filter((x) => String(x) !== String(target.id));
      }
      // ★ 2026-11-15：阵亡 → 同步移出角色级托管名单（死了不再托管；复活/重新勾选可再开）
      if (Array.isArray(s.aiManagedIds)) {
        s.aiManagedIds = s.aiManagedIds.filter((x: any) => String(x) !== String(target.id));
      }
      delete (target as any)._aiManaged;
      delete (target as any)._aiMoveTo;
      delete (target as any)._aiMoveToTick;
      delete (target as any)._aiAttackTarget;
      delete (target as any)._aiAttackTick;
      if (wasInParty || wasManaged) {
        pushEvent(s, `${target.name} 阵亡，已脱离队伍（可重新召唤 / 组队复活）`);
      }
    } else if (target.side === "enemy") {
      s.kills += 1;
      // ★ 诡异副本 boss 被击杀 → 记 A 结局条件（bossKilled）
      if ((target as any).dungeonBoss === true) {
        (s as any).dungeonBossKilled = true;
        const _wk = (s as any).dungeonWeird;
        const _drop = str(_wk?.boss?.onKill?.drop);
        if (_drop) {
          addBagItemToCard(s, _drop, Math.max(1, Math.round(num(_wk?.boss?.onKill?.count, 1))));
          pushEvent(s, `你打碎了「${target.name}」——地上只剩一${_drop}`);
        } else {
          pushEvent(s, `你打碎了「${target.name}」`);
        }
      }
      // 优先地图 archetype 的赏金（map-gener agent 产出）
      const bounty = (target as any).bounty as { exp?: number; money?: number } | undefined;
      const expGain = bounty?.exp != null ? Math.round(num(bounty.exp, 10)) : 8 + target.level * 4;
      const moneyGain = bounty?.money != null ? Math.round(num(bounty.money, 8)) : 5 + target.level * 3;
      gainPlayerExp(s, expGain);      // ★ 等级系统：经验累加 + 升级判定（满血满蓝重算）
      grantGold(s, moneyGain);          // ★ 金币账本统一（2026-12-15）：进角色卡金币，不再只进 s.money
      if (Math.random() < 0.5) {
        const drop = ["野兽皮", "锋利的爪", "兽骨"][Math.floor(Math.random() * 3)];
        s.drops.push(drop);
      }
      // ★ 野怪击杀奖励①：概率在尸体处掉宝箱（玩家走过去开启，loot 里可能开出暗核）
      dropKillChest(s, target);
      // ★ 任务板：击杀类任务进度（名字包含匹配："尸傀王" 也算 "尸傀"）
      noteQuestKill(s, target.name);
      pushEvent(s, `击败 ${target.name}，获得 ${expGain} 经验、${moneyGain} 金钱`);
      // ★ v5：与用户组队/托管的角色分享经验并升级；2026-12-02 起金钱同样按 60% 入队友卡
      grantPartyExp(s, expGain, moneyGain);
    } else {
      pushEvent(s, `${target.name} 倒下了`);
    }
  }
}

/* ============================================================
   ★ AI 托管：玩家战斗状态（频率判据，宿主权威）
   ------------------------------------------------------------
   为什么必须在宿主算：AI 的感知半径只有 13 米，而敌人在 20 米外时
   AI 根本看不到玩家被围 —— 这正是「玩家挨打、队友反应慢」的根因。
   宿主持有全部实体，能算准「玩家身边有没有威胁」。

   三态：
     engaged  — 玩家刚参与过伤害，且在 COMBAT_HOLD_TICKS 内（30s）
     skirmish — engaged 超时，但附近仍有敌人（未脱离接触）
     none     — 以上都不满足
   ============================================================ */

/** engaged 保持时长（30s = 300 tick，tick = 100ms） */
const COMBAT_HOLD_TICKS = 300;
/** skirmish 判据：附近多少米内有活敌 */
const COMBAT_NEARBY_ENEMY_M = 20;

/** 更新玩家战斗状态等级，并记录跃迁（供前端派发 AI 事件做边沿触发） */
function updatePlayerCombatState(s: FieldSurvivalState, player: Entity): void {
  const pc = (s.playerCombat ||= {
    level: "none" as const,
    lastCombatTick: -999999,
    sinceTick: 0,
    nearbyEnemies: 0,
  });

  // ① 统计玩家附近的活敌（skirmish 判据）
  let near = 0;
  for (const e of s.entities) {
    if (e.side !== "enemy" || e.alive === false) continue;
    if (dist(player, e) <= COMBAT_NEARBY_ENEMY_M) near += 1;
  }
  pc.nearbyEnemies = near;

  // ② 判定目标等级
  const prev = pc.level;
  let next: "none" | "skirmish" | "engaged" = prev;
  if (s.tick - pc.lastCombatTick <= COMBAT_HOLD_TICKS) {
    next = "engaged";
  } else if (near > 0) {
    next = "skirmish";
  } else {
    next = "none";
  }

  // ③ 跃迁：记录 from→to（前端消费一次后清空）
  if (next !== prev) {
    pc.level = next;
    pc.sinceTick = s.tick;
    pc.combatTransition = { from: prev, to: next, tick: s.tick };
    // 玩家脱离战斗时清掉「最近一次交战」的时间戳，避免下次交战被误判为 engaged
    if (next === "none") pc.lastCombatTick = -999999;
  }
}

function moveTowards(e: Entity, tx: number, ty: number, speed: number) {
  const dx = tx - e.x;
  const dy = ty - e.y;
  const d = Math.hypot(dx, dy) || 1;
  e.vx = (dx / d) * speed;
  e.vy = (dy / d) * speed;
  if (Math.abs(dx) > 2) e.facing = dx > 0 ? 0 : 180;   // 角度制：0=右 180=左
}

/* ------------------------------------------------------------
   ★ v4 区域系统工具（区域判定 / 城镇 / 区域刷新 / 野怪生成）
   ------------------------------------------------------------ */

/** 判断坐标落在哪个区域（城镇优先；野区取最近中心 —— 与六边形拓扑等价） */
function regionAt(x: number, y: number): RegionDef {
  const p = { x, y };
  const town = WORLD_REGIONS[0];
  if (dist(p, town) <= town.r) return town;
  let best = WORLD_REGIONS[1];
  let bestD = Infinity;
  for (let i = 1; i < WORLD_REGIONS.length; i++) {
    const r = WORLD_REGIONS[i];
    const d = Math.hypot(r.x - x, r.y - y);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

/** 离给定坐标最近的野区（城镇出生点用：敌对角色落点不在城镇内） */
function nearestWildRegion(x: number, y: number): RegionDef {
  let best = WORLD_REGIONS[1];
  let bestD = Infinity;
  for (let i = 1; i < WORLD_REGIONS.length; i++) {
    const r = WORLD_REGIONS[i];
    const d = Math.hypot(r.x - x, r.y - y);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

/* ============================================================
   ★ fix⑤（缺口①）前端 localEnemies 载荷接管
   ------------------------------------------------------------
   前端 App.vue 在「本地敌怪集合结构性变化」时，把整份清单随 tick 上报：
     localEnemies = { epoch, bounds: { lx, ly }, list: [ 敌怪实体… ] }
     - list  ：mapmob_* / localmob_* / zone_* 三前缀的敌怪（前端权威集合）
     - bounds：当前关卡半宽/半高（米），如 Mulberry Forest 仅 ±29 m
   此前宿主对本载荷无任何处理逻辑 → 宿主实体表里没有这批怪，
   于是「玩家攻击不到野怪（恒未命中）」「野怪不攻击（宿主侧无此怪）」。
   本段实现：按 epoch 幂等重建宿主敌怪表，使其进入既有「野怪 AI + skill 命中判定」，
   并把野怪 AI 的游荡/追击/归位与生成落点夹进 bounds。
   ============================================================ */

/** 前端权威敌怪的 id 前缀（与 App.vue localEnemiesPayload 的过滤条件一致） */
// ★ 2026-12-12 NPC 面板·入侵种：mapnpc_pfresh_*（面板召唤/落地的实体，side=enemy）
//   也要收编——否则前端 payload 上报了宿主也不认（ai_command 报「实体不在场上」，
//   AI 不驱动、实体不上宿主表）。与前端 localEnemiesPayload 的放行链成对。
const LOCAL_ENEMY_PREFIXES = ["mapmob_", "localmob_", "zone_", "mapnpc_pfresh_"];

/** 是否「前端权威敌怪」的 id */
function isLocalEnemyId(id: unknown): boolean {
  const v = str(id);
  return LOCAL_ENEMY_PREFIXES.some((p) => v.startsWith(p));
}

/* ============================================================
   ★ 敌人碰撞（宿主侧）
   ------------------------------------------------------------
   墙的位置只有 iframe 侧知道（tileset 的 blocked 属性 + 地图 JSON 都在前端解），
   所以前端随 tick 把压缩位图传过来（params.walkGrid，只在切图那一次）：
     walkGrid = { epoch, grid: { v, cols, rows, firstGid, blocked, vision } }
   拿到网格后，敌人在 step() 的积分阶段改走带碰撞的位移：
   撞墙不是原地抖，而是按「与期望方向最接近」的顺序试其余方向 → 沿墙绕行。
   没收到网格 / 解码失败 → 完全退化为原来的直线位移（行为与旧版一致，不会崩）。

   ⚠️ 本段是 vue/src/collision.ts（stepWithAvoidance / resolveMove / isFreeAround）
      的**内联镜像**。宿主入口刻意不加任何 import：宿主加载器不一定支持相对/跨目录
      导入，一旦加载失败整个插件就挂，风险远大于这点重复。
      改算法时请同步三处：vue/src/collision.ts、entry.ts、entry.js。
   ============================================================ */

/** 宿主侧的最小网格（只需要挡住 / 不挡住；视野位图前端自己用） */
interface EnemyNavGrid { cols: number; rows: number; blocked: Uint8Array }
/** 当前关卡可行走网格；null = 无碰撞（与旧行为完全一致） */
let enemyNav: EnemyNavGrid | null = null;
/** 已应用的网格世代号（幂等，避免每 tick 重复解码同一份 base64） */
let enemyNavEpoch = "";
/** 敌人碰撞半径（米）。比玩家的 0.4 略小：1 米宽的窄门里不至于卡住 */
const ENEMY_NAV_R = 0.38;
/** ★ v6：ally / AI 托管角色碰撞半径。与敌人同值（同为 32px 精灵贴图，
 *   体型一致）；比玩家 0.4 小一点，避免 ally 跟玩家抢同一格时互相挤住。 */
const AI_NAV_R = 0.38;

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** base64 → 字节。不依赖 atob（宿主运行时未必有） */
function b64ToBytes(b64: string): Uint8Array | null {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/]/g, "");
  if (!clean) return null;
  const n = clean.length;
  const out = new Uint8Array(Math.floor((n * 3) / 4));
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const v = B64_ALPHABET.indexOf(clean.charAt(i));
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 0xff;
    }
  }
  return o === out.length ? out : out.slice(0, o);
}

/**
 * 应用前端上报的网格。epoch 幂等；解码失败 → 保留旧网格（不降级成"无碰撞"，
 * 否则一次坏包就会让敌人穿墙一整局）。
 */
function applyEnemyNavPayload(payload: any): void {
  if (!payload || typeof payload !== "object") return;
  const epoch = str((payload as any).epoch, "");
  if (epoch && epoch === enemyNavEpoch) return;
  const pkt = (payload as any).grid;
  if (!pkt || num((pkt as any).v, 0) !== 1) return;
  const cols = num((pkt as any).cols, 0);
  const rows = num((pkt as any).rows, 0);
  const total = cols * rows;
  if (!(cols > 0) || !(rows > 0) || total > 4000000) return;
  const bytes = b64ToBytes(str((pkt as any).blocked, ""));
  if (!bytes || bytes.length !== total) {
    console.warn("[field-survival] walkGrid 载荷解码失败，保持上一份网格：", bytes?.length, total);
    return;
  }
  enemyNav = { cols, rows, blocked: bytes };
  enemyNavEpoch = epoch;
}

function navBlocked(g: EnemyNavGrid, gx: number, gz: number): boolean {
  if (gx < 0 || gx >= g.cols || gz < 0 || gz >= g.rows) return true;   // 越界一律挡
  return g.blocked[gz * g.cols + gx] === 1;
}

/** 以 (x, y) 为中心、半径 r 的方内是否全可走（与玩家同一套判定） */
function navFree(g: EnemyNavGrid, x: number, y: number, r: number): boolean {
  const toGx = (mx: number) => Math.floor(mx + g.cols / 2);
  const toGz = (my: number) => Math.floor(my + g.rows / 2);
  if (r <= 0) return !navBlocked(g, toGx(x), toGz(y));
  const left = toGx(x - r);
  const right = toGx(x + r);
  const top = toGz(y - r);
  const bottom = toGz(y + r);
  return (
    !navBlocked(g, left, top) && !navBlocked(g, right, top) &&
    !navBlocked(g, left, bottom) && !navBlocked(g, right, bottom)
  );
}

/** 分轴求解：X 被挡只丢 X、Z 继续 → 撞墙可沿墙滑行；起点已在墙里则放行（自解困） */
function navResolve(
  g: EnemyNavGrid, x: number, y: number, nx: number, ny: number, r: number,
): { x: number; y: number } {
  if (!navFree(g, x, y, r)) return { x: nx, y: ny };
  let outX = x;
  let outY = y;
  if (navFree(g, nx, y, r)) outX = nx;
  if (navFree(g, outX, ny, r)) outY = ny;
  return { x: outX, y: outY };
}

/** 八向候选（顺序即"优先直行，然后偏 45°，最后偏 90°"） */
const NAV_DIRS: Array<[number, number]> = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
];

/**
 * 带局部避障的一步位移：期望方向优先，被挡就按点积（方向相似度）试其余方向。
 * 不做 A*（几十只怪每 tick 各跑一次 A* 开销太大）；效果是沿墙绕行而不是原地抖。
 */
function navStep(
  g: EnemyNavGrid, x: number, y: number, dx: number, dy: number, step: number, r: number,
): { x: number; y: number } {
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return { x, y };
  const ux = dx / len;
  const uy = dy / len;
  const order = NAV_DIRS
    .map(([ax, ay]) => {
      const l = Math.hypot(ax, ay);
      const nx = ax / l;
      const ny = ay / l;
      return { nx, ny, dot: nx * ux + ny * uy };
    })
    .filter((c) => c.dot > -0.35)                 // 不往回走
    .sort((a, b) => b.dot - a.dot);
  for (const c of order) {
    const nx = x + c.nx * step;
    const ny = y + c.ny * step;
    if (navFree(g, nx, ny, r)) return { x: nx, y: ny };
  }
  return navResolve(g, x, y, x + ux * step, y + uy * step, r);
}

/** 环状 BFS 找最近可站格（刷点压在墙上时用） */
function navNearestFree(
  g: EnemyNavGrid, x: number, y: number, r: number, maxRing = 8,
): { x: number; y: number } | null {
  const cgx = Math.floor(x + g.cols / 2);
  const cgz = Math.floor(y + g.rows / 2);
  const center = (gx: number, gz: number) => ({
    x: gx - g.cols / 2 + 0.5,
    y: gz - g.rows / 2 + 0.5,
  });
  if (navFree(g, x, y, r)) return { x, y };
  for (let ring = 1; ring <= maxRing; ring++) {
    for (let d = -ring; d <= ring; d++) {
      const cand: Array<[number, number]> = [
        [cgx + d, cgz - ring], [cgx + d, cgz + ring],
        [cgx - ring, cgz + d], [cgx + ring, cgz + d],
      ];
      for (const [gx, gz] of cand) {
        const c = center(gx, gz);
        if (navFree(g, c.x, c.y, r)) return c;
      }
    }
  }
  return null;
}

/** 带碰撞的一步敌方位移（无网格 → 原样直线位移，行为与旧版一致） */
function moveEnemyCollide(e: Entity, dx: number, dy: number): void {
  if (!enemyNav) { e.x += dx; e.y += dy; return; }
  const step = Math.hypot(dx, dy);
  if (step < 1e-6) return;
  const p = navStep(enemyNav, e.x, e.y, dx, dy, step, ENEMY_NAV_R);
  e.x = p.x;
  e.y = p.y;
}

/**
 * 把落在墙里 / 越界的敌怪挪到最近的合法格。
 * 刷点来源五花八门（Tiled 对象、环状随机、安全区推出），逐个改源头易漏 →
 * 统一在每 tick 的积分阶段做一次廉价纠正（合法位置的怪是 no-op）。
 */
function unstickEnemies(s: FieldSurvivalState): void {
  if (!enemyNav) return;
  for (const e of s.entities) {
    if (e.side !== "enemy" || !e.alive) continue;
    if (navFree(enemyNav, e.x, e.y, ENEMY_NAV_R)) continue;
    const c = navNearestFree(enemyNav, e.x, e.y, ENEMY_NAV_R);
    if (!c) continue;
    e.x = c.x;
    e.y = c.y;
    if ("homeX" in (e as any) && !navFree(enemyNav, num((e as any).homeX, c.y), ENEMY_NAV_R)) {
      (e as any).homeX = c.x;
    }
    if ("homeY" in (e as any) && !navFree(enemyNav, c.x, num((e as any).homeY), ENEMY_NAV_R)) {
      (e as any).homeY = c.y;
    }
  }
}

/**
 * 当前关卡 AI 边界（半宽/半高，米）：有前端 bounds 用 bounds，否则回退世界边界 ±1490
 */
function mapBound(s: FieldSurvivalState): { lx: number; ly: number } {
  const b = s.mapBounds;
  if (b && num(b.lx, 0) > 0 && num(b.ly, 0) > 0) return { lx: num(b.lx, 0), ly: num(b.ly, 0) };
  return { lx: WORLD_X_RANGE[1] - 10, ly: WORLD_Z_RANGE[1] - 10 };
}

/** 把坐标夹进当前关卡边界（仅用于野怪生成 / AI 落点，不改玩家位姿镜像） */
function clampToBound(s: FieldSurvivalState, x: number, y: number): { x: number; y: number } {
  const b = mapBound(s);
  return { x: clamp(x, -b.lx, b.lx), y: clamp(y, -b.ly, b.ly) };
}

/** ★ 判断坐标是否在当前生效安全区内（矩形 rx/ry 或圆形 r；与 App/mockHost 判定同口径） */
function inSafeZone(s: FieldSurvivalState, x: number, y: number): boolean {
  const zs = s.safeZones;
  if (!Array.isArray(zs) || !zs.length) return false;
  for (const z of zs) {
    if (!z || !Number.isFinite(Number(z.x)) || !Number.isFinite(Number(z.y))) continue;
    if (z.rx != null && z.ry != null) {
      if (Math.abs(Number(z.x) - x) <= Number(z.rx) && Math.abs(Number(z.y) - y) <= Number(z.ry)) return true;
    } else {
      const r = Number(z.r);
      if (Number.isFinite(r) && r > 0 && Math.hypot(Number(z.x) - x, Number(z.y) - y) <= r) return true;
    }
  }
  return false;
}

/**
 * ★ 把坐标推出所有安全区（圆形按半径 r+2 推、矩形按边长+2 推）——
 * 口径对齐 App.pushOutsideSafeZones / mockHost.pushOutOfSafeZones（三处同语义）。
 * 仅当实体站在安全区内时被调用；已在区外是 no-op。
 */
function pushOutOfSafeZones(s: FieldSurvivalState, x: number, y: number): { x: number; y: number } {
  let px = x, py = y;
  const zs = s.safeZones;
  if (!Array.isArray(zs)) return { x: px, y: py };
  for (const z of zs) {
    if (!z || !Number.isFinite(Number(z.x)) || !Number.isFinite(Number(z.y))) continue;
    if (z.rx != null && z.ry != null) {
      const rx = Number(z.rx), ry = Number(z.ry);
      if (Math.abs(Number(z.x) - px) > rx || Math.abs(Number(z.y) - py) > ry) continue;
      const dx = px - Number(z.x), dy = py - Number(z.y);
      if (rx + 2 - Math.abs(dx) < ry + 2 - Math.abs(dy)) px = Number(z.x) + Math.sign(dx || 1) * (rx + 2);
      else py = Number(z.y) + Math.sign(dy || 1) * (ry + 2);
    } else {
      const r = (Number(z.r) || 30) + 2;
      const dd = Math.hypot(px - Number(z.x), py - Number(z.y));
      if (dd <= r) {
        const k = (r + 0.01) / (dd || 0.01);
        px = Number(z.x) + (px - Number(z.x)) * k;
        py = Number(z.y) + (py - Number(z.y)) * k;
      }
    }
  }
  return { x: px, y: py };
}

/**
 * ★ 默认落点（库里没有该角色位置信息时才用）：在第一张图的可活动区域按索引均分分散，
 *   不再围着玩家出生点扎堆。只保证落在地图边界内；
 *   「不在墙里 / 障碍物里」由拿到前端 walkGrid 后的 fixSpawnWithNav 兜底校正。
 */
function defaultSpawnPoint(s: FieldSurvivalState, i: number, n: number): { x: number; y: number } {
  // 原点 (0,0) 为中心，20 米半径内按索引均分角度 + 随机半径 → 零散分布
  const cnt = Math.max(1, n | 0);
  const ang = ((i % cnt) / cnt) * Math.PI * 2 + rnd(0, Math.PI * 0.35);
  const rad = 6 + Math.random() * 14; // 6~20 米
  return clampToBound(s, Math.cos(ang) * rad, Math.sin(ang) * rad);
}

/**
 * ★ 拿到前端 walkGrid 后，把「未经碰撞校正」的落点推到最近可走格（防落进墙里 / 障碍物里）。
 *   start 那一刻必然没有 nav（网格来自前端上报），所以采用两段式：先落点 + 打标，后校正。
 */
function fixSpawnWithNav(s: FieldSurvivalState): void {
  if (!enemyNav || !Array.isArray(s.entities)) return;
  for (const e of s.entities) {
    if (!e || !(e as any)._needNavFix) continue;
    const free = navNearestFree(enemyNav, e.x, e.y, 0.4, 12)
      || navNearestFree(enemyNav, e.x, e.y, 0.4, 24);
    if (free) {
      e.x = free.x;
      e.y = free.y;
      (e as any).homeX = free.x;
      (e as any).homeY = free.y;
    }
    delete (e as any)._needNavFix;
  }
}

/** 某野区是否完全落在当前关卡之外（是 → 本图不存在该野区，不排刷，避免"每张图都有野怪"） */
function regionOutOfMap(s: FieldSurvivalState, r: RegionDef): boolean {
  const b = s.mapBounds;
  if (!b || !(num(b.lx, 0) > 0) || !(num(b.ly, 0) > 0)) return false;
  return Math.abs(r.x) - r.r >= num(b.lx, 0) || Math.abs(r.y) - r.r >= num(b.ly, 0);
}

/**
 * 按前端上报重建「当前关卡敌怪表」：
 *   ① epoch 未变（宿主状态回推）→ 幂等跳过；
 *   ② 先移除旧的 mapmob_/localmob_/zone_ 敌怪（含死亡残留与上一张图的怪）；
 *   ③ 按 list 逐个重建为宿主 Entity（homeX/homeY 取上报值或当前位，均夹进 bounds）。
 * 返回实际重建数量。
 */
function applyLocalEnemies(s: FieldSurvivalState, payload: any): number {
  // ★ 2026-12-21 修「副本里混入路段的入侵种野怪」（用户实测：副本「鎏金天鹅咖啡馆」里
  //   出现雪嵌影/霜喉/雪骨蠕追杀玩家）。
  //   根因：前端每拍把 state.entities 里的**路段怪**（localmob_fresh_* / zone_ / mapmob_）
  //   连同 localEnemies 清单上报，宿主在这里**无条件**按清单重建敌怪表 → 路段怪被
  //   重建进副本（副本权威敌怪是 sys_dungeon_enter 落地的 dungeon_* 实体）。
  //   修法：副本期间一律**不收本地敌怪**，并把宿主表里已混入的本地怪清掉
  //   （它们在 sys_dungeon_enter 里已被 park 到原路段，这里只清副本里残留的）。
  if ((s as any).dungeonContext) {
    s.entities = s.entities.filter(
      (e) => !((e.side === "enemy" || (e as any).trainingDummy === true) && isLocalEnemyId(e.id)),
    );
    return 0;
  }
  // ★ fix⑥（缺口②）：前端 sendTick 只在 localMobsEpoch 变化时才发 localEnemies，
  //   但后端 applyLocalEnemies 假设每次 tick 都带。导致首次上报后后续 tick 永远收不到
  //   → entities 被清空 → AI 永远空跑 → 玩家永远不被攻击。
  //   修复：当本次 payload 为空（epoch 未变化），保留现有的本地敌怪不清空。
  if (!payload || typeof payload !== "object") {
    // 有已上线的本地敌怪 → 保持不动（别把上次建好的敌人又清掉）
    if (num(s.localMobsEpoch, 0) > 0) return -1; // -1 表示"保留"
    return 0;
  }
  const epoch = num((payload as any).epoch, 0);
  const incomingList: any[] = Array.isArray((payload as any).list) ? (payload as any).list : [];
  if (epoch > 0 && num(s.localMobsEpoch, 0) === epoch) {
    // ★ fix⑦：该世代"已接管"的前提是本地怪实体还在。start 重建 / restoreSys 恢复 /
    //   handleLevelChange 等路径会清空 entities 却保留 localMobsEpoch 标记 →
    //   此后前端永远发同一 epoch，后端永远 return 0 → 敌怪表死锁为空、AI 空跑
    //   （实测：tick 正常推进、events 显示"接入 11 只"但 entities 0 敌人）。
    //   怪还在 → 正常忽略回推；怪丢了 → fallthrough 幂等重建（1120 行先清残留再建）。
    //
    // ★★ 2026-10-29 下午误加又撤回的「同步 stand 假人 hp 到宿主」：
    //   当时为了让「站桩回血」传到宿主，在 epoch 相同时把前端上报的 hp 写回宿主。
    //   **这是错的** —— 前端上报的 hp 是**合并产物**（含前端的 clientOwnsHp 优先规则），
    //   不是权威值。宿主 damage() 扣的血（185→113）会被前端上报的 185 直接覆盖回去
    //   → **伤害被完全抹掉**（实测：连打 3 刀「普攻命中 伤害 72」，血量恒 185 不动）。
    //   ★ 正确口径：**hp 全程归宿主管**（伤害结算方），回血也必须在宿主做（见 step() 的
    //     standDummyRegen），前端只负责「站桩/实战」模式切换与 UI。
    const alive = s.entities.filter((e) => e.side === "enemy" && isLocalEnemyId(e.id)).length;
    // ★ 2026-12-12：光看「还有活着的本地怪」不够——同 epoch 里**新增**的面板实体
    //   （【召唤】/入侵种落地）会被这条早退吞掉，宿主永远没有它 → ai_command 报
    //   「实体不在场上」→ 野怪不追击/不攻击。这里补一次「清单里是否有宿主缺失的 id」。
    const missingInHost = incomingList.some((raw) => {
      const id = str((raw as any)?.id, "");
      return !!id && !s.entities.some((x) => String(x.id) === id && x.alive !== false);
    });
    if (alive > 0 && !missingInHost) return 0;
  }
  const b = ((payload as any).bounds || {}) as Record<string, unknown>;
  const lx = num(b.lx, 0);
  const ly = num(b.ly, 0);
  if (lx > 0 && ly > 0) s.mapBounds = { lx, ly };
  const list: any[] = incomingList;
  // ★ 2026-12-11 修「普通野怪也不追击」：**重建会抹掉宿主自己的 AI 状态**。
  //   重建走 makeEntity() 新建实体 → aiState 重置 "idle"、_aiOwner/_mobIntent 全丢
  //   → 前端刚下发的 chase 意图被冲掉 → 怪退回内置 FSM 的 idle 态 →
  //   若玩家不在探测半径内就永远不动（用户实测「普通野怪也不追了」）。
  //   修法：重建前按 id 记下旧实体的 AI 状态，重建后原样恢复。
  //   ⚠ 顺序很关键：清旧会把这些实体从 s.entities 里滤掉，之后就取不到了。
  const prevAiState = new Map<string, string>();
  const prevAiOwner = new Map<string, string>();
  const prevIntent = new Map<string, any>();
  // ★ 2026-12-12：召唤怪的**召唤点**与**落地逼近目标**也要跨重建保留 ——
  //   重建会把位置重置成前端上报的当前坐标，若巢点跟着漂移，
  //   「脱战后回召唤点」就永远回不到真正的落地点。
  const prevHome = new Map<string, { x: number; y: number }>();
  const prevApproach = new Map<string, { x: number; y: number }>();
  for (const old of s.entities) {
    if (!old || typeof old.id !== "string") continue;
    if (!isLocalEnemyId(old.id)) continue;
    const st = String((old as any).aiState || "");
    if (st) prevAiState.set(old.id, st);
    // ★ 意图本身也要留：重建后 _aiOwner/_mobIntent 丢失 → 宿主不再按意图执行
    //   （前端每 2s 心跳会重发，但两次之间怪完全不动）。
    const ow = String((old as any)._aiOwner || "");
    if (ow) prevAiOwner.set(old.id, ow);
    const it = (old as any)._mobIntent;
    if (it) prevIntent.set(old.id, it);
    if (Number.isFinite((old as any).homeX) && Number.isFinite((old as any).homeY)) {
      prevHome.set(old.id, { x: Number((old as any).homeX), y: Number((old as any).homeY) });
    }
    if (Number.isFinite((old as any)._approachX) && Number.isFinite((old as any)._approachY)) {
      prevApproach.set(old.id, { x: Number((old as any)._approachX), y: Number((old as any)._approachY) });
    }
  }
  // ② 清旧（幂等：重建前先清，避免跨图 / 跨世代残留）
  //   ★ 2026-12-12 修结构 bug：这段「清旧」原本被包在上面的 for 循环体里
  //   （循环的右花括号在「③ 重建」注释之后）→ 清旧/②b 只在**存在旧本地怪**时
  //   才执行，且会重复执行 N 次；场上没有旧本地怪时**完全跳过**，宿主 mob_ 怪
  //   永远清不掉（与本段注释声明的意图相反）。右花括号移到这里。
  //   ★ 假人无论 side 都按 id 清 —— 否则中立假人（side=neutral）绕过过滤，
  //   每次 epoch 重建都再 push 一份 → 假人越积越多（实测 4 个变 12 个）。
  s.entities = s.entities.filter((e) =>
    !((e.side === "enemy" || (e as any).trainingDummy === true) && isLocalEnemyId(e.id)));
  // ②b 清掉「宿主自行在世界野区（240~480 m）刷出的怪」：
  //     前端上报了 bounds（小地图关卡）→ 前端权威清单代表当前关卡的敌怪，
  //     宿主 mob_ 怪必须**全清**（不能只清界外——野区半径 240m、边缘可延伸到 0，
  //     落在小地图 bounds 内的宿主怪会残留在安全区/城镇里，表现为"城里一堆野怪"）。
  //     非 mob_ 的宿主敌怪（如用户选择的敌对角色）仍只清界外的，防误删。
  if (lx > 0 && ly > 0) {
    s.entities = s.entities.filter((e) => {
      if (e.side !== "enemy" || isLocalEnemyId(e.id)) return true;
      // ★ 副本实体（dungeon_<key>_w_*）：**不受本图 bounds 约束**。
      //   这段清理的语义是「前端权威清单代表当前关卡 → 宿主世界野区刷出的怪要全清」，
      //   只针对宿主自己刷的 mob_* 与界外的非本地怪。副本怪是副本地图的内容，
      //   坐标按副本地图尺寸口径（32×20 → ±15/±9），拿上一张图的 bounds 一夹就会被误删
      //   （实测：进副本瞬间前端上报的还是上一张图的 bounds → boss 与野怪被整只清掉）。
      if (str((e as any).dungeonKey)) return true;
      return String(e.id).startsWith("mob_")
        ? false
        : Math.abs(e.x) <= lx && Math.abs(e.y) <= ly;
    });
  }
  // ③ 重建
  let built = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const side = str((raw as any).side);
    // ★ 练习假人无论 side 都要接管（stand=neutral 站桩 / duel+enemy 实战）；
    //   重建后 side 以前端为准 —— 不能强制 side="enemy"，否则中立假人被宿主
    //   当敌怪（AI 会追击玩家），站桩模式直接失效。
    const isDummy = (raw as any).trainingDummy === true;
    // ★ 载具 veh_*（2026-12-10 修「驾驶中载具不跟玩家走、看着像丢了」）：载具实体是前端
    //   权威，但**必须进宿主实体表**——宿主 step() 的「驾驶态车体吸附玩家位姿」
    //   （本文件 veh.x = player.x）按 id 在宿主 entities 里找车；不在表里 → 找不到车 →
    //   车停在原地不跟随（前端改坐标也会被宿主回推覆盖）。
    //   载具不是敌怪：走独立分支建实体（side="vehicle"，不进敌怪 AI / 不刷仇恨），
    //   只承担「跟随玩家位姿 + 受击改判载具」的宿主侧逻辑。
    if (side === "vehicle") {
      const vid = str((raw as any).id, "");
      if (!vid) continue;
      // 幂等：宿主表里已有同 id 载具 → 原地更新（不重复 push，否则每拍叠加）
      const vExist = s.entities.find((e) => str((e as any).id, "") === vid);
      if (vExist) {
        vExist.x = num((raw as any).x, vExist.x);
        vExist.y = num((raw as any).y, vExist.y);
        vExist.hp = num((raw as any).hp, vExist.hp);
        vExist.alive = (raw as any).alive !== false;
        built += 1;
        continue;
      }
      const vAt = clampToBound(s, num((raw as any).x, 0), num((raw as any).y, 0));
      const ve = makeEntity({
        id: vid, name: str((raw as any).name, "载具"),
        hp: Math.max(1, Math.round(num((raw as any).maxHp, num((raw as any).hp, 100)) || 100)),
        level: Math.max(1, Math.round(num((raw as any).level, 1))),
      }, "vehicle", vAt.x, vAt.y, built) as any;
      ve.side = "vehicle";
      ve.hp = Math.max(1, Math.round(num((raw as any).hp, 100)));
      ve.maxHp = Math.max(1, Math.round(num((raw as any).maxHp, 100)));
      ve.mp = num((raw as any).mp, 0);
      ve.maxMp = num((raw as any).maxMp, 0);
      ve.atk = Math.max(1, Math.round(num((raw as any).atk, 15)));
      ve.def = Math.max(0, Math.round(num((raw as any).def, 10)));
      ve.alive = (raw as any).alive !== false;
      ve.facing = num((raw as any).facing, 90);
      if ((raw as any).customSprite && typeof (raw as any).customSprite === "object") {
        ve.customSprite = { ...(raw as any).customSprite };
      }
      s.entities.push(ve);
      built += 1;
      continue;
    }
    if (!isDummy && side && side !== "enemy") continue;              // 只接管敌怪（假人例外）
    if ((raw as any).alive === false) continue;                      // 已阵亡的不重建
    const id = str((raw as any).id);
    if (!id) continue;
    // ★ 2026-12-12「杀不死的野怪」：已击杀过的 id 不再重建（击杀记账见 damage()）。
    //   没有这条防线，死亡淡出窗口内到达的 payload 会把 0 血尸体重建成活怪。
    if ((s.killedLocalMobIds || []).includes(id)) continue;
    const lv = Math.max(1, Math.round(num((raw as any).level, 1)));
    const maxHp = Math.max(1, Math.round(num((raw as any).maxHp, num((raw as any).hp, 60)) || 60));
    const at = clampToBound(s, num((raw as any).x, 0), num((raw as any).y, 0));
    const e = makeEntity({ id, name: str((raw as any).name, "野怪"), hp: maxHp, level: lv }, "enemy", at.x, at.y, built);
    const ex = e as any;
    // ★ 假人：side 以前端为准（neutral=站桩没开打 / enemy=脚本已让实战开打）。
    //   makeEntity 只能造 enemy，这里覆写回来；宿主 AI 读 dummyMode 决定站桩不动。
    if (isDummy) e.side = (side === "ally" || side === "neutral" || side === "enemy") ? side as any : "neutral";
    e.hp = clamp(Math.round(num((raw as any).hp, maxHp)), 1, maxHp);  // 保留前端当前血量
    e.maxHp = maxHp;
    e.atk = Math.max(1, Math.round(num((raw as any).atk, e.atk)));
    e.facing = num((raw as any).facing, e.facing);
    e.cooldown = Math.max(0, Math.round(num((raw as any).cooldown, 0)));
    const home = clampToBound(s, num((raw as any).homeX, at.x), num((raw as any).homeY, at.y));
    ex.isLocal = true;                                               // 标记：AI 受 bounds 约束
    ex.regionId = str((raw as any).regionId, "local");
    // ★ 2026-12-12：召唤怪的巢点必须是**召唤点**（首次被宿主收编时的落地坐标），
    //   且跨重建不漂移 —— 脱战后要回召唤点（用户 2026-12-12 定）。
    const summonedNew = (raw as any).fresh === true || id.startsWith("mapnpc_pfresh_");
    const keepHome = prevHome.get(id);
    if (summonedNew && keepHome) { ex.homeX = keepHome.x; ex.homeY = keepHome.y; }
    else if (summonedNew) { ex.homeX = at.x; ex.homeY = at.y; }      // 首次收编：落地坐标即召唤点
    else { ex.homeX = home.x; ex.homeY = home.y; }
    const keepApproach = prevApproach.get(id);
    if (keepApproach) { ex._approachX = keepApproach.x; ex._approachY = keepApproach.y; }
    // ★ 2026-12-12：召唤怪首次收编进「落地逼近」态（4m 探测 vs 4~9m 落地的冲突解法，
    //   见 step() 的 aiState==="approach" 分支）；普通怪仍是 idle。
    ex.aiState = prevAiState.get(id) || (summonedNew ? "approach" : "idle");
    ex.wanderTimer = 0;
    // ★ 恢复宿主的意图驱动状态（重建前的 _aiOwner / _mobIntent）
    const prevOwner = prevAiOwner.get(id);
    if (prevOwner) (ex as any)._aiOwner = prevOwner;
    const prevIt = prevIntent.get(id);
    if (prevIt) (ex as any)._mobIntent = prevIt;
    //  ★ fix（练习假人）：必须把 trainingDummy / dummyMode 一起带过来 ——
    //   前端上报的实体里有这两个字段（switchLevel 注入时打的），
    //   但重建走的是 makeEntity（只认 id/name/hp/level 等固定字段），
    //   不显式透传就丢了 → 宿主侧 damage() 的
    //   `if (target.trainingDummy === true)` 永远不成立 →
    //     ① 假人被击碎时不写 `dummy_destroyed_<实体id>` flag
    //        （事件脚本轮询这个 flag 发经验 → 击碎永远没奖励）；
    //     ② 假人被当普通野怪结算 → 击杀计数/金钱/掉落全错。
    //   dummyMode 决定是「站桩」（不写 flag，脚本自己回血）还是「模拟实战」（写 flag）。
    if ((raw as any).trainingDummy === true) {
      ex.trainingDummy = true;
      ex.dummyMode = str((raw as any).dummyMode, "") || undefined;
    }
    if ((raw as any).bounty && typeof (raw as any).bounty === "object") ex.bounty = { ...(raw as any).bounty };
    //  ★ fix：`dropTable` 必须一起带过来 —— 地图 `enemy_archetypes[].dropTable`
    //   是「这张图的怪掉什么」的权威配置（如走廊层 BOSS 必掉暗核）。
    //   原来只透传 bounty，dropTable 被丢掉 → dropKillChest 只能落回 DEFAULT_DROP_TABLE，
    //   地图配的掉落表形同虚设（前端 localEnemiesPayload 是把整份实体发过来的，字段就在里面）。
    if (Array.isArray((raw as any).dropTable) && (raw as any).dropTable.length) {
      ex.dropTable = (raw as any).dropTable.map((d: any) => ({ name: str(d?.name, ""), w: num(d?.w, 1) }))
        .filter((d: any) => d.name);
    }
    // ★ 剧情·路段·发言（2026-12-10 验证修复）：进段 boss 重建必须透传 boss 三件套 ——
    //   makeEntity 只造普通怪，不显式带过去的话：
    //   ① is_boss/bossScale 丢 → 前端「场上已有活 boss 不再刷」判重失效（连掷会刷出
    //      第二个 boss），头顶 ☠ 与 1.4x 放大也全失效；
    //   ② exSprite/customSprite 丢 → npc_ex boss 形象 png 画不出，退化成图集 tile。
    if ((raw as any).is_boss === true) {
      ex.is_boss = true;
      ex.bossScale = Math.max(1, num((raw as any).bossScale, 1.4));
      const img = str((raw as any).exSprite, "");
      if (img) {
        ex.exSprite = img;
        ex.customSprite = (raw as any).customSprite && typeof (raw as any).customSprite === "object"
          ? { ...(raw as any).customSprite }
          : { image: img, source: "npc_ex" };
      }
    }
    // ★ 新鲜/扩充标记（2026-12-10 设计原文「浮标：入侵种/扩充」）：重建必须透传——
    //   否则宿主收编回推的实体丢标记 → 头顶「入侵种/扩充」浮标消失（boss 三件套同款坑）。
    if ((raw as any).fresh === true) ex.fresh = true;
    if ((raw as any).ex_pack === true) ex.ex_pack = true;
    if ((raw as any).description) ex.description = String((raw as any).description);
    // ★ 2026-12-12 面板实体收编：这些字段不随 makeEntity 走，必须显式透传，否则
    //   ① spriteScale 丢 → 面板放大档失效/头顶 BOSS 判定漂移；
    //   ② isRanged 丢 → 面板「远程」怪被当近战，贴脸才出手；
    //   ③ panelEntryId 丢 → 【召唤】判重失效，再点会重复生成；
    //   ④ camp/entity_type/full_name 丢 → 阵营与头顶名字退化。
    if ((raw as any).isRanged === true) ex.isRanged = true;
    if ((raw as any).range) ex.range = str((raw as any).range);
    const _spriteScale = num((raw as any).spriteScale, 0);
    if (_spriteScale > 0) ex.spriteScale = _spriteScale;
    if ((raw as any).panelEntryId) ex.panelEntryId = str((raw as any).panelEntryId);
    if ((raw as any).panelTier) ex.panelTier = str((raw as any).panelTier);
    if ((raw as any).pfreshSeg) ex.pfreshSeg = str((raw as any).pfreshSeg);
    if ((raw as any).camp) ex.camp = str((raw as any).camp);
    if ((raw as any).entity_type) ex.entity_type = str((raw as any).entity_type);
    if ((raw as any).full_name) ex.full_name = str((raw as any).full_name);
    if ((raw as any).weapon) ex.weapon = str((raw as any).weapon);
    if (Array.isArray((raw as any).skills) && (raw as any).skills.length) {
      ex.skills = (raw as any).skills.map((x: any) => str(x)).filter(Boolean);
    }
    s.entities.push(e);
    built += 1;
  }
  // ★ 2026-12-12「杀不死的野怪」：世代变化 = 重新召唤/切图 → 旧世代的击杀记账清空
  //   （新召唤怪 id 带时间戳/世代号不会复用，清空只是防极端 id 复用）。
  if (epoch > 0 && epoch !== num(s.localMobsEpoch, 0)) s.killedLocalMobIds = [];
  s.localMobsEpoch = epoch > 0 ? epoch : num(s.localMobsEpoch, 0);
  return built;
}

/**
 * ★ 2026-12-12：面板实体/任务怪「意图早于实体接入」兜底。
 *   前端 mobBrain 每 5 个本地 tick 打分后立刻发 ai_command.mob_intent，
 *   而 localEnemies 清单走 5Hz/1Hz 的 sendTick；因此刚召唤/刚进段时，
 *   ai_command 可能先到宿主，宿主还没有该实体 → 旧逻辑直接返回
 *   「实体不在场上」，前端 2s 内又去重不再重发 → 怪看起来站着不动。
 *   这里把未接入的 mob_intent 短暂排队，等下一次 tick 的
 *   applyLocalEnemies() 建好实体后立刻补挂，再走正常客户端意图分支。
 */
interface QueuedMobIntent {
  intent: string;
  targetId?: string;
  x?: number;
  y?: number;
  atTick: number;
}
const pendingMobIntents = new WeakMap<FieldSurvivalState, Map<string, QueuedMobIntent>>();

function queueMobIntent(s: FieldSurvivalState, rid: string, params: any): void {
  if (!rid) return;
  const intent = str(params?.intent);
  if (!["chase", "flank", "retreat", "focus"].includes(intent)) return;
  let q = pendingMobIntents.get(s);
  if (!q) {
    q = new Map<string, QueuedMobIntent>();
    pendingMobIntents.set(s, q);
  }
  const tgtId = str(params?.targetId);
  const px = Number(params?.x);
  const py = Number(params?.y);
  q.set(rid, {
    intent,
    targetId: tgtId || undefined,
    x: Number.isFinite(px) ? px : undefined,
    y: Number.isFinite(py) ? py : undefined,
    atTick: s.tick,
  });
}

function flushQueuedMobIntents(s: FieldSurvivalState): void {
  const q = pendingMobIntents.get(s);
  if (!q || q.size === 0) return;
  for (const [rid, it] of Array.from(q.entries())) {
    // 意图最多活 30 tick（3s），与 _mobIntent 的 fresh 窗口一致；过期直接丢。
    if (s.tick - it.atTick > 30) {
      q.delete(rid);
      continue;
    }
    const ent = s.entities.find((x: any) => String(x.id) === rid && x.alive !== false);
    if (!ent || (ent as any).side !== "enemy") continue;
    (ent as any)._aiOwner = "client";
    (ent as any)._mobIntent = {
      intent: it.intent,
      targetId: it.targetId,
      x: it.x,
      y: it.y,
      atTick: s.tick,
    };
    q.delete(rid);
  }
  if (q.size === 0) pendingMobIntents.delete(s);
}

/** 各区域野怪名称（刻意与前端 mobKeyFor 的精灵映射对齐：
 *  狼/兽→orc、蛇→snake、蝠→bat、骷髅→skeleton、默认→goblin） */
const REGION_MOB_NAMES: Record<string, string[]> = {
  wood:  ["巨狼", "哥布林斥候"],
  shore: ["毒蛇", "蝙蝠"],
  mine:  ["骷髅兵", "哥布林斥候"],
  ruin:  ["骷髅兵", "荒野游荡者"],
  marsh: ["毒蛇", "巨狼"],
  wild:  ["哥布林斥候", "巨狼", "荒野游荡者"],
};

/** 野怪属性模板（无地图数据时的内置保底，与前端兜底野怪同源） */
const MOB_PRESETS: Record<string, { hp: number; atk: number }> = {
  "哥布林斥候": { hp: 30, atk: 6 },
  "巨狼":       { hp: 60, atk: 10 },
  "毒蛇":       { hp: 25, atk: 8 },
  "蝙蝠":       { hp: 20, atk: 5 },
  "骷髅兵":     { hp: 50, atk: 12 },
  "荒野游荡者": { hp: 40, atk: 6 },
};

let _mobSeq = 0;

/** 初始化区域运行时状态（进入 playing 时调用；旧 state 缺 regions 时在 tick 里自愈补建） */
function initRegions(s: FieldSurvivalState): void {
  s.regions = WORLD_REGIONS.map((r) => ({
    id: r.id, name: r.name, short: r.short, kind: r.kind,
    x: r.x, y: r.y, r: r.r, safe: r.safe, lv: r.lv, mobs: r.mobs, desc: r.desc,
    aliveCount: 0, playerInside: false, leftTick: -1, nextSpawnTick: -1, spawnCount: 0,
  }));
}

/** 某区域内当前存活的野怪数量 */
function countAliveInRegion(s: FieldSurvivalState, regionId: string): number {
  let n = 0;
  for (const e of s.entities) {
    if (e.side === "enemy" && e.alive !== false && (e as any).regionId === regionId) n++;
  }
  return n;
}

/** 在区域内取一个合法落点（避让城镇安全缓冲；尽量不贴脸玩家） */
function regionSpawnPoint(s: FieldSurvivalState, region: RegionDef): { x: number; y: number } {
  const player = s.entities.find((e) => e.side === "player");
  const town = WORLD_REGIONS[0];
  let x = region.x, y = region.y;
  for (let t = 0; t < 8; t++) {
    const a = rnd(0, Math.PI * 2);
    const d = region.r * (0.35 + rnd(0, 0.55));      // 0.35r ~ 0.9r：落点留在本区域内
    // ★ fix⑤：落点同时夹进「当前关卡 bounds」（前端上报）与世界边界
    const cb = clampToBound(s, region.x + Math.cos(a) * d, region.y + Math.sin(a) * d);
    const cx = clampX(cb.x);
    const cy = clampY(cb.y);
    if (Math.hypot(cx - town.x, cy - town.y) < town.r + TOWN_SPAWN_BUFFER_M) continue;  // 不进城镇
    if (player && player.alive && Math.hypot(cx - player.x, cy - player.y) < 12) continue;  // 不贴脸
    x = cx; y = cy;
    break;
  }
  return { x, y };
}

/** 在指定区域生成 n 只野怪（★ v4：敌人复活即由此重新生成，不再依赖 alive=false 残留实体） */
function spawnRegionMobs(s: FieldSurvivalState, region: RegionDef, n: number): void {
  const names = REGION_MOB_NAMES[region.id] || ["荒野游荡者"];
  const archs = (s.map?.enemy_archetypes && s.map.enemy_archetypes.length) ? s.map.enemy_archetypes : null;
  const lv = Math.max(1, region.lv);
  for (let i = 0; i < n; i++) {
    const name = names[(_mobSeq + i) % names.length];
    const at = regionSpawnPoint(s, region);
    const preset = MOB_PRESETS[name] || { hp: 40, atk: 6 };
    const arch = archs ? archs[(_mobSeq + i) % archs.length] : null;
    const hp = Math.round((arch ? num(arch.hp, preset.hp) * 0.6 : preset.hp) + (lv - 1) * 10);
    const e = makeEntity({ id: `mob_${region.id}_${_mobSeq++}`, name, hp, level: lv }, "enemy", at.x, at.y, i);
    e.atk = Math.round((arch ? num(arch.atk, preset.atk) * 0.6 : preset.atk) + (lv - 1) * 2);
    (e as any).regionId = region.id;
    (e as any).homeX = at.x;
    (e as any).homeY = at.y;
    (e as any).aiState = "idle";
    (e as any).wanderTimer = 0;
    (e as any).bounty = (arch && (arch as any).bounty)
      ? { ...(arch as any).bounty }
      : { exp: 8 + lv * 4, money: 5 + lv * 3 };
    s.entities.push(e);
  }
}

/** 区域刷新计时器：玩家离开某区域 → 该区域 45 秒后刷新一次（补满配额） */
function regionTick(s: FieldSurvivalState, player: Entity): void {
  // ★ 前端已接管敌怪管理（localEnemies 权威清单）→ 宿主世界野区排刷全部停用：
  //   否则宿主会把世界坐标的 mob_ 怪刷进小地图 bounds 内，城镇安全区也会出现野怪
  if (num(s.localMobsEpoch, 0) > 0) return;
  // ★ 副本内绝不刷野区怪（2026-12-15 进咖啡厅被怪杀的保险丝）：localMobsEpoch=0 的
  //   旧存档前端没上报过世代，旧排刷还活着 → 会按玩家坐标把 mob_ 怪刷进副本。
  if ((s as any).dungeonContext) return;
  if (!Array.isArray(s.regions) || !s.regions.length) initRegions(s);
  if (!s.town || !(s.town as any).buildings) ensureTown(s);
  const cur = regionAt(player.x, player.y);
  for (const r of s.regions!) {
    const inside = r.id === cur.id;
    r.aliveCount = countAliveInRegion(s, r.id);
    if (inside) {
      // 玩家在场：刷新计时挂起（不刷新），清除"刚离开"排期
      r.playerInside = true;
      r.leftTick = -1;
      r.nextSpawnTick = -1;
      continue;
    }
    const wasInside = r.playerInside;
    r.playerInside = false;
    if (r.safe) continue;                              // 城镇（安全区）永不刷新野怪
    // ★ fix⑤（缺口①）：区域圆心落在当前关卡之外 → 本图不存在该野区，不排刷
    //   （否则任何一张小地图都会被宿主的世界级六野区持续补怪，表现为"每张图都有野怪"）
    if (regionOutOfMap(s, r)) {
      r.leftTick = -1;
      r.nextSpawnTick = -1;
      continue;
    }
    if (wasInside || r.nextSpawnTick < 0) {
      // 玩家刚离开该区域（或从未排期）→ 从此刻起 45 秒后刷新一次
      r.leftTick = s.tick;
      r.nextSpawnTick = s.tick + REGION_RESPAWN_TICKS;
      continue;
    }
    if (s.tick >= r.nextSpawnTick) {
      const gap = Math.max(0, r.mobs - r.aliveCount);
      if (gap > 0) {
        spawnRegionMobs(s, r, gap);
        r.spawnCount += 1;
        pushEvent(s, `「${r.name}」重新聚集了 ${gap} 只野怪`);
      }
      r.nextSpawnTick = s.tick + REGION_RESPAWN_TICKS;  // 持续驻留刷新（每 45s 一次）
    }
  }
}

/**
 * 城镇（安全区）建筑清单
 *
 * 坐标单位「米」，矩形中心 + 宽高。
 * w / h 现在是「瓦片数」（1 瓦片 ≈ 1 米，与 Rotten-Soup mulberryTown.json
 * 单格对齐），前端按 tileset 真实像素平铺绘制。
 *   - inn   6×7 大体量双段屋顶（与 RS 大屋相近）
 *   - shop  5×6 中型铺面
 *   - house 4×5 标准民居（mulberryTown.json 主要房屋尺寸）
 *   - well  2×2 水井
 */
const TOWN_BUILDINGS: Array<{ kind: string; name: string; x: number; y: number; w: number; h: number }> = [

];

/** 城镇中立角色（不参与战斗，仅作安全区氛围） */
const TOWN_NPCS: Array<{ name: string; x: number; y: number }> = [
];

/** 建立城镇（安全区）：建筑清单 + 中立角色实体（幂等） */
function ensureTown(s: FieldSurvivalState): void {
  const town = WORLD_REGIONS[0];
  if (!s.town || !(s.town as any).buildings) {
    // 城镇名跟随当前关卡（不再一律「晨曦镇」）
    const townName = str(s.levelName, "") || town.name;
    s.town = {
      id: town.id, name: townName, x: town.x, y: town.y, r: town.r, safe: true,
      buildings: TOWN_BUILDINGS.map((b, i) => ({ ...b, id: `b_${i}` })),
      npcs: TOWN_NPCS.map((n, i) => ({ id: `npc_${i}`, ...n })),
    };
  }
  if (!s.entities.some((e) => e.side === "neutral")) {
    TOWN_NPCS.forEach((n, i) => {
      const e = makeEntity({ id: `npc_${i}`, name: n.name, hp: 200 }, "neutral", n.x, n.y, i);
      e.atk = 0;
      e.facing = [0, 90, 180, 270][i % 4];
      (e as any).regionId = town.id;
      (e as any).homeX = n.x;
      (e as any).homeY = n.y;
      (e as any).aiState = "npc";
      s.entities.push(e);
    });
  }
}

function step(s: FieldSurvivalState, input: any, poseHint?: any) {
  // ★ 诊断探针（2026-12-16）：逐帧规则（限时/回头/禁区）全靠 step() 判定。
  //   线上复现过「进副本 400+ 秒，240 秒的『别待太久』始终不触发」→ 加探针区分
  //   「step() 根本没跑到」与「跑到了但条件没命中」。_stepRan 只增不减，_stepErr 只在抛错时写。
  (s as any)._stepRan = Math.round(num((s as any)._stepRan, 0)) + 1;
  // 速度统一为"米/秒"，位移按 MOVE_SPEED_M × TICK_DT_S 积分
  const speed = MOVE_SPEED_M;
  const player = s.entities.find((e) => e.side === "player");
  if (!player || !player.alive) return;

  /* ★ 时间基准修复第二枪（2026-11-13）：实体 cooldown 必须按真实时间衰减。
     背景：前端在玩家 3 秒无输入后把 tick 上报降到 1Hz（挂机档）——
     「每 tick 减 1」的计时器都会慢 10 倍。2026-11-10 修了技能 cdLeft / 飘字 / vfx，
     但**实体 e.cooldown（攻击间隔）漏了** → 玩家站桩不动时野怪打一下就停，
     45 tick 的攻击间隔从 4.5 秒变成 45 秒（实测：1Hz 下 8 秒 cooldown 只降 8）。
     修法与 cdLeft 同源：tickDeltaMs 折算真实经过时间 → _dec，实体循环用它衰减。
     ⚠️ tickDeltaMs 有副作用（写 _tickAtMs），全 step 只能调这一次 —— 所以提到最前。 */
  const _dec = Math.max(1, Math.round(tickDeltaMs(s) / TICK_MS_MS));
  // ★ 缓存最后一次 tick 的真实节奏（ms/tick），供 applyBuff 折算徽章 expireTick 等
  //   tick 型时长（tickDeltaMs 有副作用不能重复调用，read only 这里）
  (s as any)._tickDeltaMs = _dec * TICK_MS_MS;

  /* ★ 关键修复（坐标双写）：玩家位姿的权威在客户端。
     game.html 每 100ms 已在本地推进一次玩家坐标，并通过 tick 参数的 player 字段上报；
     宿主侧只镜像该结果，不再用 input.dx/dy 重复积分玩家，
     避免双写导致位移被回退（走一小步就停）或松手后瞬移。 */
  const pose = poseHint || input?.player;
  if (pose && Number.isFinite(num(pose.x, NaN)) && Number.isFinite(num(pose.y, NaN))) {
    player.x = clampX(num(pose.x, player.x));
    player.y = clampY(num(pose.y, player.y));
    player.facing = num(pose.facing, player.facing);
    player.vx = 0;
    player.vy = 0;
  } else {
    // 兼容旧客户端（未上报 player）：退化为宿主侧积分，速度同样按 米/秒 × dt
    const dx = num(input?.dx, 0);
    const dy = num(input?.dy, 0);
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
      const len = Math.hypot(dx, dy) || 1;
      player.vx = (dx / len) * speed;
      player.vy = (dy / len) * speed;
      player.facing = dx > 0 ? 0 : dx < 0 ? 180 : (dy > 0 ? 90 : 270);
    } else if (input?.moveTo) {
      const tx = num(input.moveTo.x, player.x);
      const ty = num(input.moveTo.y, player.y);
      if (dist(player, { x: tx, y: ty }) > 1.0) moveTowards(player, tx, ty, speed);   // 米/秒
      else { player.vx = 0; player.vy = 0; }
    } else {
      player.vx = 0;
      player.vy = 0;
    }
  }

  // ★ 待补②：explore 中途检查点 —— 玩家走进检查点（点/区域）才算摸清
  if (Array.isArray((s as any).dungeonExploreTargets)) {
    const pl = playerEntity(s);
    for (const t of (s as any).dungeonExploreTargets as any[]) {
      if (!pl || !t) continue;
      if (num(t.got, 0) >= num(t.need, 1)) continue;
      const inAt = t.at && Math.hypot(pl.x - num(t.at.x, 0), pl.y - num(t.at.y, 0)) <= num(t.at.r, 3);
      const inZone = t.zone && Math.hypot(pl.x - num(t.zone.x, 0), pl.y - num(t.zone.y, 0)) <= num(t.zone.r, 5);
      if (!inAt && !inZone) continue;
      t.got = num(t.got, 0) + 1;
      pushEvent(s, `摸清了「${str(t.desc)}」（${num(t.got, 0)}/${num(t.need, 1)}）`);
      if (num(t.got, 0) >= num(t.need, 1)) floater(s, "摸清了", pl.x, pl.y - 1.6);
    }
  }

  // ★ 待补③：限时规则 —— 超时即失败
  const _tRule = dungeonRules(s).find((r) => r.forbid === "timer");
  // ★ 诊断探针（2026-12-16）：限时规则的命中条件快照（见 step() 顶部注释）
  (s as any)._timerProbe = {
    rules: dungeonRules(s).length,
    has: !!_tRule,
    limit: num(_tRule?.limit, 0),
    enteredAt: num((s as any)._dungeonEnteredAt, 0),
    elapsed: num((s as any)._dungeonEnteredAt, 0) > 0
      ? Math.round((Date.now() - num((s as any)._dungeonEnteredAt, 0)) / 1000)
      : -1,
  };
  if (_tRule && num(_tRule.limit, 0) > 0) {
    const enteredAt = num((s as any)._dungeonEnteredAt, 0);
    if (enteredAt > 0 && (Date.now() - enteredAt) / 1000 > num(_tRule.limit, 0)) {
      checkDungeonRule(s, "timer", `已经待了 ${Math.round((Date.now() - enteredAt) / 1000)} 秒`);
    }
  }
  // ★ 待补③：禁区规则 —— 走进禁用的矩形即失败
  //   ★ 2026-12-15：area 中心点做一次归一化兜底（老存档 / 直写 state 的路径可能存的是图块坐标）
  const _aRules = dungeonRules(s).filter((r) => r.forbid === "area" && r.area);
  if (_aRules.length && playerEntity(s)) {
    const pl2 = playerEntity(s)!;
    const _dcSpec = ((s as any).dungeonContext as any)?.spec;
    for (const _aRule of _aRules) {
      const a0 = _aRule.area!;
      const _ac = dungeonToWorld(_dcSpec, num(a0.x, 0), num(a0.y, 0));
      const a = { ...a0, x: _ac.x, y: _ac.y };
      if (Math.abs(pl2.x - num(a.x, 0)) <= num(a.w, 4) / 2 && Math.abs(pl2.y - num(a.y, 0)) <= num(a.h, 4) / 2) {
        // ★ 命中禁区 → 用这条规则自己的文案（「别进婚房」而不是「你走进了不能去的地方」）
        if (checkDungeonRule(s, "area", `你走进了${str(_aRule.carrier) || "不能去的地方"}`, { id: str(_aRule.id) })) break;
      }
    }
  }

  // ★ 诡异规则「别回头」（缺口①）：连续往回走累计超阈值 → 违规即失败。
  //   判据用**玩家位姿的位移**（客户端权威，每拍上报一次）。
  // ★ 2026-12-15 误判修复：进副本第一拍客户端上报的还是**路段旧坐标**，
  //   与副本入口点相差几十米 → 一次 dx=-35 直接越过 6m 阈值 → 当场判违规被踢回。
  //   现在加两道护栏：
  //     ① 单拍位移 > DUNGEON_BACK_JUMP_M(5m) → 判为切图/落点跳变，**不累计**
  //     ② 进副本后 DUNGEON_BACK_GRACE_MS(3s) 内 → **不累计**（等客户端位姿刷新）
  if (dungeonRules(s).some((r) => r.forbid === "back")) {
    const last = (s as any)._dungeonLastPos as any;
    const cur = { x: num(player.x, 0), y: num(player.y, 0) };
    if (last && Number.isFinite(num(last.x, NaN))) {
      const dx = cur.x - num(last.x, 0);
      const jump = Math.hypot(dx, cur.y - num(last.y, 0)) > DUNGEON_BACK_JUMP_M;
      const enteredAt = num((s as any)._dungeonEnteredAt, 0);
      const inGrace = enteredAt > 0 && Date.now() - enteredAt < DUNGEON_BACK_GRACE_MS;
      if (jump || inGrace) {
        // 跳变 / 宽限期 → 只更新基准位姿，不累计回头距离
        if (dx > 0.2) (s as any)._dungeonBackDist = 0;
      } else if (dx < -0.6) {
        // 路段是横向卷轴：往回走 = x 变小（>0.6m/拍 算「跑回去」）
        const acc = num((s as any)._dungeonBackDist, 0) + Math.abs(dx);
        (s as any)._dungeonBackDist = acc;
        if (acc >= DUNGEON_BACK_LIMIT_M) {
          checkDungeonRule(s, "back", "你一直往回走");
        }
      } else if (dx > 0.2) {
        (s as any)._dungeonBackDist = 0;   // 往前走了 → 计数清零
      }
    }
    (s as any)._dungeonLastPos = cur;
  }

  const enemies = s.entities.filter((e) => e.side === "enemy" && e.alive);
  // ★ 载具（2026-12-07 载具功能）：乘坐/驾驶态——载具实体贴身吸附玩家位姿
  //   （玩家位姿客户端权威、tick 上报；载具只做视觉跟随，战斗改判见猎物名单与 damage 分支）
  const ride = (s as any).vehicleRide as { vehicleId?: string; mode?: string; driverNpc?: string | null } | null;
  if (ride && ride.vehicleId) {
    const veh = s.entities.find((e) => e.id === `veh_${ride.vehicleId}` && e.alive !== false);
    if (veh) { veh.x = player.x; veh.y = player.y + 0.7; veh.facing = player.facing; }
  }
  // ★ v5：只有「组队跟随」勾选中的角色才跟随用户参战；未组队的原地待命
  const partyIds = Array.isArray(s.partyIds) ? s.partyIds : [];
  // ★ AI 托管：把 _aiManaged 标记的角色也加入驱动列表（即使不在 partyIds）
  //   ★ 2026-11-15：改读**角色级名单 s.aiManagedIds**（权威）——实体级 _aiManaged 只是镜像，
  //     召唤/上场时实体是新建的（没有 _aiManaged）→ 托管状态丢失。
  const _managedIds: string[] = Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : [];
  // ★ 2026-12-12「招募进车队不自动跟随」：车队招募名单（state.recruited， convoyMock 镜像）
  //   里的角色一律**不跟随**——实体级 noFollow 标记可能在切图重生成时丢失，这里用名单兜底。
  const _recruitedIds: Set<string> = new Set(
    (Array.isArray((s as any).recruited) ? (s as any).recruited : []).map((x: any) => String(x)),
  );
  const isNoFollow = (a: any): boolean => (a?.noFollow === true) || _recruitedIds.has(String(a?.id || ""));
  const allies = s.entities.filter((e) => e.side === "ally" && e.alive && (partyIds.indexOf(e.id) >= 0 || _managedIds.indexOf(String(e.id)) >= 0 || (e as any)._aiManaged));
  // ★ 2026-12-02 敌对互斗：中立 NPC（side=neutral，村民/中立单位）纳入敌怪猎物名单。
  //   注意不卷入 spectator（观战角色在选人战斗模式里是旁观席，不该挨打）。
  const neutrals = s.entities.filter(
    (e) => e.side === "neutral" && e.alive && !((e as any).trainingDummy === true),
  );
  // ★ 载具（2026-12-07）：乘坐/驾驶中受击改判载具（设计：角色和用户不扣血，载具扣血）——
  //   载具贴身玩家（吸附偏移 0.7m），猎物名单置顶后「最近目标」恒为载具。
  const rideVeh = (ride && ride.vehicleId)
    ? s.entities.find((e) => e.id === `veh_${ride.vehicleId}` && e.alive !== false) || null
    : null;

  allies.forEach((a, i) => {
    // ★ 载具（2026-12-07）：常态驾驶员 NPC 在「乘坐」态下领路——不走编队跟随，
    //   朝客户端上报的 driverMoveTo（点击空地指挥）导航；无指令时停车待命。
    if (ride && ride.mode === "ride" && ride.driverNpc
      && (String(a.id) === String(ride.driverNpc) || String((a as any).uid || "") === String(ride.driverNpc))) {
      const dm = (s as any).driverMoveTo;
      if (dm && Number.isFinite(num(dm.x, NaN)) && dist(a, dm) > 0.8) {
        const cc = clampToBound(s, num(dm.x, a.x), num(dm.y, a.y));
        moveTowards(a, cc.x, cc.y, speed);
      } else {
        a.vx = 0; a.vy = 0;
      }
      return;
    }
    // ★ AI 托管：检查是否设了 AI 目标（_aiMoveTo / _aiAttackTarget）；否则用默认行为
    const aiTarget = (a as any)._aiAttackTarget ? s.entities.find((e: any) => e.id === (a as any)._aiAttackTarget && e.alive) : null;
    const aiMove = (a as any)._aiMoveTo;
    const isAIManaged = !!(a as any)._aiManaged || _managedIds.indexOf(String(a.id)) >= 0;

    // 攻击目标：AI 指定 > （入队角色锚玩家 4m / AI托管角色独立感知 13m）
    let target: Entity | null = aiTarget;
    if (!target) {
      if (partyIds.indexOf(a.id) >= 0) {
        if (isNoFollow(a)) {
          // ★ 2026-12-12 招募入队「不跟随」：不锚玩家身边 4m，改为**自身感知**，
          //   否则它会一路朝玩家跑（视觉上仍是跟随）。
          target = enemies
            .filter((e: any) => dist(a, e) < AI_MANAGED_ENGAGE_M)
            .reduce<Entity | null>((best, e) =>
              !best || dist(a, e) < dist(a, best) ? e : best, null);
        } else {
          // 入队角色：保持 entry.ts 既有修正——锚定玩家身边 4m 的敌人，避免「打远的」
          target = enemies
            .filter((e: any) => dist(player, e) < ALLY_ENGAGE_M)
            .reduce<Entity | null>((best, e) =>
              !best || dist(player, e) < dist(player, best) ? e : best, null);
        }
      } else if (isAIManaged) {
        // AI 托管（未入队）：独立感知 13m 内最近敌人
        target = enemies
          .filter((e: any) => dist(a, e) < AI_MANAGED_ENGAGE_M)
          .reduce<Entity | null>((best, e) =>
            !best || dist(a, e) < dist(best, e) ? e : best, null);
      }
    }

    // 移动目标：AI 指定 > 队伍 anchor（跟玩家）> AI 角色原地待命
    let moveX: number, moveY: number, doMove = true;
    if (aiMove && (s.tick - ((a as any)._aiMoveToTick || 0)) < 600) {  // 60秒内有效
      moveX = aiMove.x;
      moveY = aiMove.y;
      if (dist(a, aiMove) < 0.5) {
        delete (a as any)._aiMoveTo;
        delete (a as any)._aiMoveToTick;
      }
    } else if (partyIds.indexOf(a.id) >= 0) {
      if (isNoFollow(a)) {
        // ★ 2026-12-12 招募入队「不跟随」：不进队伍阵位，原地待命（仍可打身边的怪）
        doMove = false;
        moveX = a.x;
        moveY = a.y;
      } else {
        const anchor = {
          x: player.x + Math.cos((i / Math.max(1, allies.length)) * Math.PI * 2) * ALLY_FOLLOW_GAP_M,
          y: player.y + Math.sin((i / Math.max(1, allies.length)) * Math.PI * 2) * ALLY_FOLLOW_GAP_M,
        };
        moveX = anchor.x;
        moveY = anchor.y;
      }
    } else {
      // AI 托管但不在队伍：原地待命（不主动移动，等大脑 ai_command）
      doMove = false;
      moveX = a.x;
      moveY = a.y;
    }

    /* ★ v6 避障（修 AI 卡墙）：原来 moveTowards 是「直线给速度」，
     *   撞墙时 isActionComplete 的 dist<0.8 永不满足 → AI 卡在移动态 60 秒
     *   （_aiMoveTo 超时才清）。改为复用 enemyNav 的 navStep（八向局部避障，
     *   注释见 navStep：「沿墙绕行而不是原地抖」）。无网格（切图首拍）退回直线。 */
    const dstX = target ? target.x : moveX;
    const dstY = target ? target.y : moveY;
    if (enemyNav && (target || doMove)) {
      const step = speed * 0.8 * TICK_DT_S;
      const p = navStep(enemyNav, a.x, a.y, dstX - a.x, dstY - a.y, step, AI_NAV_R);
      a.x = p.x;
      a.y = p.y;
      /* ★ 2026-11-14 修复「跟随角色飞出地图」：navStep 直接给定位姿，后面的统一积分阶段
       *   还会按 vx/vy 再推一次 —— 若 vx 残留着上一次 moveTowards 的速度，角色就会
       *   在 navStep 定位之外**每拍匀速漂移**（实测裴勇 vx=-4.8 恒定，一路飞到 -1222m）。
       *   位置已被 navStep 定死 → 速度必须清零。 */
      a.vx = 0;
      a.vy = 0;
      if (Math.abs(dstX - a.x) > 2) a.facing = dstX > a.x ? 0 : 180;
    } else if (target) {
      moveTowards(a, target.x, target.y, speed * 0.92);
    } else if (doMove) {
      moveTowards(a, moveX, moveY, speed * 0.8);
    }
    /* ★ 2026-11-15 跟随脱困：navStep 是贪心八向局部避障（不做 A*），凹形建筑/围墙会把
     *   跟随者卡在局部极小值——玩家在墙另一侧时永远绕不过来（实测截图：裴勇卡在建筑
     *   上沿、玩家在下方，跟随失败）。navResolve 有贴墙滑行，纯「零位移」检测会漏报
     *   抖动，故用「无接近」检测：每 15 tick（1.5s）采样一次，未贴身(>4.5m)且到玩家
     *   的距离没有缩短 ≥0.8m（真绕行 1.5s 必接近更多）→ 连续 2 次（3s）→ tpAllyNear
     *   贴身 TP（与组队/召唤同款落点）。TP 后贴身 → away 不成立 → 计数自然清零。 */
    // ★ 2026-12-12：noFollow 的招募角色不做跟随脱困 TP（TP 到玩家身边 = 变相跟随）
    if (partyIds.indexOf(a.id) >= 0 && !isNoFollow(a)) {
      const gap = Math.hypot(a.x - player.x, a.y - player.y);
      if (gap > ALLY_FOLLOW_GAP_M + 2) {
        const t = s.tick as number;
        if ((a as any)._flAt != null && t - (a as any)._flAt >= 15) {
          const lastGap = (a as any)._flGap as number;
          (a as any)._flStuck = (gap > (lastGap as number) - 0.8) ? (((a as any)._flStuck as number || 0) + 1) : 0;
          (a as any)._flAt = t;
          (a as any)._flGap = gap;
          if ((a as any)._flStuck >= 2) {
            tpAllyNear(s, a);
            (a as any)._flStuck = 0;
          }
        } else if ((a as any)._flAt == null) {
          (a as any)._flAt = t;
          (a as any)._flGap = gap;
        }
      } else {
        (a as any)._flStuck = 0;
        (a as any)._flAt = null;
        (a as any)._flGap = null;
      }
    }
    if (target && dist(a, target) < ALLY_ATK_M && a.cooldown <= 0) {
      damage(s, target, a.atk, a);
      a.cooldown = 30;
    }
  });
  // ★ AI 托管订单执行：采集到点结算 / 交互到点触发（必须在移动循环之后）
  tickAIOrders(s);

  // ★ #ai 指令通用应用器：任意非玩家/非 ally 实体（NPC / neutral / 未入队角色）带 _aiMoveTo 即移动。
  //   AI 托管勾选只决定 ally 循环是否接管；#ai 命令要对「任意对话角色」生效，故这里通用处理。
  s.entities.forEach((a) => {
    if (a.side === "player" || a.side === "ally") return;
    const mv = (a as any)._aiMoveTo;
    if (!mv) return;
    // ★ v6 避障：与 ally 循环同源——NPC 被 #ai 派活时也走 navStep，撞墙能绕而不是卡 60s
    if (enemyNav) {
      const step = speed * 0.8 * TICK_DT_S;
      const p = navStep(enemyNav, a.x, a.y, mv.x - a.x, mv.y - a.y, step, AI_NAV_R);
      a.x = p.x;
      a.y = p.y;
      // ★ 同「跟随角色飞出地图」修复：navStep 定位后清速度，防统一积分阶段叠加漂移
      a.vx = 0;
      a.vy = 0;
      if (Math.abs(mv.x - a.x) > 2) a.facing = mv.x > a.x ? 0 : 180;
    } else {
      moveTowards(a, mv.x, mv.y, speed * 0.8);
    }
    if (dist(a, mv) < 0.5) {
      delete (a as any)._aiMoveTo;
      delete (a as any)._aiMoveToTick;
    }
  });

  // ★ v4 敌人 AI：探测半径 10 米（MOB_DETECT_M）→ 追击 → 2 米攻击
  //          → 超出 12 米（MOB_DISENGAGE_M）脱战 → 归位巢点并在 8 米内游荡
  // ★ 站桩假人回血（2026-10-29 修）：**回血与伤害必须同源（都在宿主）**，
  //   否则两边永远对不上账。之前的做法是「伤害在宿主、回血在前端 E70 脚本」，
  //   结果：宿主 damage() 把血打到 113，前端合并时用自己的 185 覆盖回来 →
  //   **伤害被完全抹掉**（实测连打 3 刀「伤害 72」，血量恒 185）。
  standDummyRegen(s);
  // ★ 2026-11-14 组队跟随回血：跟随玩家的存活 ally 缓慢恢复（约 1.5% maxHp/秒）。
  //   「跟随队伍后要慢慢自己回血」——只在队伍中（partyIds）生效，AI 托管未入队不回；
  //   静默回（不飘字不报事件，避免刷屏），死亡淡出期不回（复活走召唤/组队流程）。
  {
    const _party = Array.isArray(s.partyIds) ? s.partyIds : [];
    if (_party.length) {
      for (const a of s.entities) {
        if (a.side !== "ally" || !a.alive) continue;
        if ((a as any).deathMs != null) continue;
        if (_party.indexOf(a.id) < 0) continue;
        const maxHp = Math.max(1, Math.round(num(a.maxHp, a.hp) || 1));
        if (a.hp >= maxHp) continue;
        a.hp = Math.min(maxHp, a.hp + Math.max(1, Math.round(maxHp * 0.0015)));
      }
    }
  }
  enemies.forEach((e) => {
    const ex = e as any;
    // ★ 2026-12-21 路段出生点安全区（宿主侧 AI）：玩家在安全区内 → 本怪本拍冻结
    //   （不追击、不攻击、不逼近；托管/意图/逼近/内置 FSM 全部被挡在这道闸后面）。
    //   怪自己站在安全区内 → 立即推出圈外（含巢点，否则归位分支又把它拉回来）。
    //   与 mockHost allowedSafeZones 判定链同语义；玩家出圈后怪按原状态继续行动
    //   （不改 aiState：chase 中的怪出圈即恢复追击，行为连续）。
    if (player && player.alive !== false && inSafeZone(s, player.x, player.y)) {
      if (inSafeZone(s, e.x, e.y)) {
        const out = pushOutOfSafeZones(s, e.x, e.y);
        e.x = out.x;
        e.y = out.y;
        const hx = Number(ex.homeX), hy = Number(ex.homeY);
        if (Number.isFinite(hx) && Number.isFinite(hy) && inSafeZone(s, hx, hy)) {
          const h = pushOutOfSafeZones(s, hx, hy);
          ex.homeX = h.x;
          ex.homeY = h.y;
        }
      }
      e.vx = 0; e.vy = 0;
      return;
    }
    // ★ 2026-12-13 敌对角色 AI 托管（敌方指挥官）：被托管的敌人**不再走默认追击 AI**
    //   （否则默认 AI 与 LLM 两套决策打架），改由托管动作驱动：
    //   移动 = _aiMoveTo；攻击 = _aiAttackTarget（AI 指定的敌人，通常是玩家）。
    //   它仍然**可被玩家/友方攻击**（enemies 名单不变，只是它自己不主动追）。
    // ★ 2026-12-17：被邀请进空间副本的临时实体（spaceguest_*）的 id ≠ 角色 id →
    //   托管名单按角色 id 匹配时也要认 originRoleId，否则邀请来的角色不会被 AI 驱动。
    const _eid = String(e.id);
    const _originId = String((e as any).originRoleId || "");
    if (ex._aiManaged === true
      || (Array.isArray(s.aiManagedIds) && s.aiManagedIds.map(String).indexOf(_eid) >= 0)
      || (_originId && Array.isArray(s.aiManagedIds) && s.aiManagedIds.map(String).indexOf(_originId) >= 0)) {
      e.vx = 0; e.vy = 0;
      ex.aiState = "managed";
      const mMove = ex._aiMoveTo;
      if (mMove && (s.tick - (ex._aiMoveToTick || 0)) < 600) {
        const dx = num(mMove.x, e.x) - e.x, dy = num(mMove.y, e.y) - e.y;
        const len = Math.hypot(dx, dy);
        if (len > 0.3) {
          const sp = 2.6;
          moveTowards(e, e.x + (dx / len) * sp, e.y + (dy / len) * sp, sp);
        }
      }
      const mAtk = ex._aiAttackTarget
        ? s.entities.find((x: any) => String(x.id) === String(ex._aiAttackTarget) && x.alive !== false)
        : null;
      if (mAtk) {
        const dd = dist(e, mAtk);
        const rng = attackRangeOf(e) || 2;   // ★ 射程取**攻击者**（敌对实体多无 range → 近战 2m）
        if (dd <= rng) {
          const dmg = Math.max(1, Math.round(num(e.atk, 8) * 0.9));
          damage(s, mAtk, dmg, e, { icon: (e as any)._aiIcon, label: e.name });
          pushEvent(s, `${e.name} 袭击了 ${mAtk.name}`);
        }
      }
      return;
    }
    //  ★ 练习假人「站桩模式」：站桩 = 站着挨打，**不追击、不攻击**。
    //   dummyMode 由前端事件脚本设置（stand/duel），宿主 AI 必须认它 ——
    //   否则站桩假人也会冲过来打玩家（实测：选「站桩模式」后假人照样扑上来）。
    //   模拟实战（duel / 未设置）→ 走正常敌人 AI，会追击会攻击。
    if (ex.trainingDummy === true && String(ex.dummyMode || "") === "stand") {
      e.vx = 0; e.vy = 0;
      ex.aiState = "idle";
      return;
    }
    // ★ Step 2（2026-12-01）：前端效用意图驱动（ai_command.mob_intent 设置）。
    //   决策来源换成前端打分，执行/结算仍在这里：moveTowards + clampToBound + damage。
    //   兜底：30 tick ≈ **1.5 秒**（宿主 tick 50ms 间隔，旧注释「3 秒」算错）
    //   没收到新意图 → 自动摘牌回退内置 FSM
    //  （前端关页/断连/卡顿时怪物不会僵死，行为退化为原来的 4m 木桩）。
    //  ★ 前端心跳 DEDUP_MS=800ms 必须短于本窗口（否则怪周期性「无主」→ 不追）。
    if (ex._aiOwner === "client") {
      const it = ex._mobIntent as
        | { intent: string; targetId?: string; x?: number; y?: number; atTick?: number }
        | undefined;
      const fresh = !!it && typeof it.atTick === "number" && s.tick - (it.atTick as number) <= 30;
      if (!fresh) {
        // ★ 2026-12-11 修「很长的没追击时间」：**意图过期不回退成 idle 游荡**。
        //   旧行为：意图一过期就摘牌 → 落到下面内置 FSM 的 ③「离巢归位/原地游荡」→
        //   怪站着不动，直到前端下一次下发意图（心跳 2s、挂机档上报 1s）
        //   → 用户看到「怪长时间不追」，且现象随机（取决于 tick 相位）。
        //   新行为：意图过期只摘牌，**继续走内置 FSM 的追击判据** ——
        //   内置 FSM 有自己的探测半径，玩家在半径内就继续追（不依赖前端心跳）。
        //   代价：前端决策（focus/flank/retreat）在这 1.5s 空窗里失效，
        //   但「追上去打人」这个底线行为不再中断 —— 用户要的是「别阻塞」。
        delete ex._aiOwner;
        delete ex._mobIntent;
        ex.aiState = ex.aiState === "chase" ? "chase" : ex.aiState;
      } else {
        const preyList2 = [rideVeh, player, ...allies, ...neutrals].filter((t) => t && t.alive) as Entity[];
        const tgt2 = it!.targetId ? preyList2.find((t) => t.id === it!.targetId) : undefined;
        // ★ 2026-12-12 硬脱战闸门（修「已经离开主动攻击半径，为啥还追着用户」）：
        //   意图执行分支原本**没有任何距离上限** —— 前端只要还在发 chase，宿主就
        //   moveTowards 一路追（实测召唤怪追到 ~21m，把玩家逼进下个路段）。
        //   前端口径只决定「发不发意图」，**脱战距离必须宿主自己把关**：
        //   目标超出 MOB_DISENGAGE_M(6m) → 摘牌、本拍停步，下一拍落回内置 FSM
        //   （脱战 → 归位/游荡）。4m 探测 / 6m 脱战的迟滞带由此生效。
        const gateDist2 = tgt2
          ? dist(e, tgt2)
          : preyList2.reduce((m2, t) => Math.min(m2, dist(e, t)), Infinity);
        if (it!.intent !== "retreat" && gateDist2 > MOB_DISENGAGE_M) {
          delete ex._aiOwner;
          delete ex._mobIntent;
          ex.aiState = "return";
          e.vx = 0; e.vy = 0;
          return;
        }
        // ★ 2026-12-11 修「没有红色感叹号」：意图执行分支**从不设置 aiState**，
        //   而前端画仇恨感叹号的唯一判据就是 aiState==="chase"（headStatus.ts
        //   recordHeadBadge）→ 怪在追但头顶没感叹号，用户看着像"没开始追击"。
        //   这里把意图语义映射成 aiState：chase/focus → chase，flank → chase，
        //   retreat → return。aiState 同时也是内置 FSM 的入参，
        //   不设会导致下一次意图过期摘牌后怪的状态与实际行为脱节。
        if (it!.intent === "retreat") ex.aiState = "return";
        else if (tgt2 || it!.intent === "flank") ex.aiState = "chase";
        else ex.aiState = "idle";
        const speedMul = it!.intent === "retreat" ? 0.85 : it!.intent === "flank" ? 0.6 : 0.72;
        let mvx: number | null = null;
        let mvy: number | null = null;
        if (it!.intent === "retreat") {
          // 远离最近目标 3m 方向
          let near2: Entity | null = null;
          for (const t of preyList2) if (!near2 || dist(e, t) < dist(e, near2)) near2 = t;
          if (near2) {
            const dx2 = e.x - near2.x;
            const dy2 = e.y - near2.y;
            const len2 = Math.hypot(dx2, dy2) || 1;
            mvx = e.x + (dx2 / len2) * 3;
            mvy = e.y + (dy2 / len2) * 3;
          }
        } else if (it!.intent === "flank" && Number.isFinite(it!.x) && Number.isFinite(it!.y)) {
          // 包抄点（前端算好的目标背后 1.5m）
          mvx = it!.x as number;
          mvy = it!.y as number;
        } else if (tgt2) {
          // chase / focus：走到自己的出手距离（远程 4m / 近战 2m），与内置 chase 同一条结算
          const reach2 = mobAttackReach(e);
          if (dist(e, tgt2) > reach2) {
            const c2 = clampToBound(s, tgt2.x, tgt2.y);
            mvx = c2.x;
            mvy = c2.y;
          } else {
            e.vx = 0; e.vy = 0;
            if (e.cooldown <= 0) { damage(s, tgt2, e.atk, e); e.cooldown = 45; }
            return;
          }
        }
        if (mvx != null && mvy != null) {
          const c3 = clampToBound(s, mvx as number, mvy as number);
          moveTowards(e, c3.x, c3.y, speed * speedMul);
          return;
        }
        // 意图缺目标/坐标（例如 focus 目标已死）→ 摘牌回退内置 FSM
        delete ex._aiOwner;
        delete ex._mobIntent;
      }
    }
    // ★ 2026-12-02 敌对互斗：猎物名单扩展中立 NPC（villager 等 side=spectator/neutral）
    //   —— 敌怪 4m 内照样打中立；中立死亡走 damage() 的 else 分支（无奖励无掉落）。
    //   站桩假人不进猎物名单（stand 假人不该被野怪围殴，duel 假人本来就是 enemy side）。
    const preyPool = [rideVeh, player, ...allies, ...neutrals].filter((t) =>
      t && t.alive && !((t as any).trainingDummy === true && String((t as any).dummyMode || "") === "stand"),
    ) as Entity[];
    const prey = preyPool.reduce<Entity | null>((best, t) => (!best || dist(e, t) < dist(e, best) ? t : best), null);
    // ★ 2026-12-11 召唤怪无巢点：召唤怪（fresh/mapnpc_pfresh_）是被召唤出来的敌对
    //   战斗单位——发现目标就持续追击，没有「归位回召唤点」「跟随玩家」的宠物行为。
    //   固定巢点会让玩家走远后被 ②探测半径/①脱战半径/③归位 三重机制拉回召唤点
    //   站桩（用户实测：同名两只召唤怪一只追击一只不动）。
    //   修法：①脱战/②探测半径放宽到 MOB_SUMMON_DETECT_M(30m)；③巢点取当前位置
    //   = 无目标时在原地附近游荡，既不回巢也不贴身跟随。
    const summonedMob = (ex as any).fresh === true || String(e.id || "").startsWith("mapnpc_pfresh_");
    // ★ 2026-12-12：召唤怪巢点 = **召唤点**（homeX/homeY），不再取当前位置。
    //   旧实现 home=当前位置 → dist(e,home) 恒为 0 → 归位分支永远不触发，
    //   脱战后怪就地游荡、没有任何东西把它拉回去（用户定：脱战后回召唤点）。
    const home = { x: num(ex.homeX, e.x), y: num(ex.homeY, e.y) };
    // ★ 2026-12-12 口径统一：召唤怪与普通怪同为 4m 探测 / 6m 脱战（见常量区注释）。
    const detectM2 = MOB_DETECT_M;
    const disengageM2 = MOB_DISENGAGE_M;
    const preyIn = prey ? dist(e, prey) : Infinity;
    const reach = mobAttackReach(e);

    // ★ 2026-12-12 召唤怪「落地逼近」态 —— 解决「4m 探测 vs 召唤怪 4~9m 落地」的冲突：
    //   逼近目标是**落地瞬间的玩家位置**（固定点，不跟随玩家）——
    //   玩家站着不动 → 怪走进 4m → 转 chase 正常开打；
    //   玩家已跑开 → 怪走到那个点就停（**不会变成无限追击**）。
    //   逼近只发生一次（状态机自限），之后严格按 4m 探测 / 6m 脱战。
    if (summonedMob && ex.aiState === "approach") {
      if (prey && preyIn <= detectM2) {
        ex.aiState = "chase";           // 进 4m → 交回正常规则（下面 ①）
      } else {
        if (!Number.isFinite(ex._approachX) || !Number.isFinite(ex._approachY)) {
          const p0 = player && player.alive ? player : null;
          if (!p0) { ex.aiState = "idle"; ex.wanderTimer = 0; e.vx = 0; e.vy = 0; return; }
          ex._approachX = p0.x;
          ex._approachY = p0.y;
        }
        const ax = num(ex._approachX, e.x);
        const ay = num(ex._approachY, e.y);
        if (Math.hypot(ax - e.x, ay - e.y) > 0.5) {
          const ta = clampToBound(s, ax, ay);
          moveTowards(e, ta.x, ta.y, speed * 0.72);
          return;
        }
        // 到达逼近点仍够不到玩家 → 逼近结束，原地游荡（等玩家进 4m 探测半径）
        ex.aiState = "idle";
        ex.wanderTimer = 0;
        e.vx = 0; e.vy = 0;
        return;
      }
    }
    // ① 追击态：超出脱战半径 → 停止追击（转归位）；否则走到出手距离再攻击
    //    ★ 召唤怪脱战半径放宽（MOB_SUMMON_DETECT_M），玩家步行走远不中断追击
    if (ex.aiState === "chase") {
      if (!prey || preyIn > disengageM2) {
        ex.aiState = "return";
        e.vx = 0; e.vy = 0;
        return;
      }
      if (preyIn > reach) { const t = clampToBound(s, prey!.x, prey!.y); moveTowards(e, t.x, t.y, speed * 0.72); return; }
      e.vx = 0; e.vy = 0;
      if (e.cooldown <= 0) { damage(s, prey, e.atk, e); e.cooldown = 45; }
      return;
    }
    // ② 巡逻态：探测半径内发现玩家/盟友 → 进入追击（★ 召唤怪用放宽半径）
    if (prey && preyIn <= detectM2) {
      ex.aiState = "chase";
      if (preyIn > reach) { const t = clampToBound(s, prey.x, prey.y); moveTowards(e, t.x, t.y, speed * 0.72); return; }
      e.vx = 0; e.vy = 0;
      if (e.cooldown <= 0) { damage(s, prey, e.atk, e); e.cooldown = 45; }
      return;
    }
    // ③ 脱战/巡逻：离巢超过 8 米 → 归位；否则在巢点周围小范围游荡（绝不全图直线追）
    if (ex.aiState !== "idle" && ex.aiState !== "npc") { ex.aiState = "idle"; ex.wanderTimer = 0; }
    if (dist(e, home) > MOB_LEASH_R_M) {
      moveTowards(e, home.x, home.y, speed * 0.55);
      ex.wanderTimer = 0;
      return;
    }
    if (!(num(ex.wanderTimer, 0) > 0)) {
      const wa = rnd(0, Math.PI * 2);
      const wr = rnd(2, MOB_WANDER_R_M);
      // ★ fix⑤：游荡点同样夹进当前关卡边界（森林 ±29 m 时不再飘到界外）
      const w = clampToBound(s, home.x + Math.cos(wa) * wr, home.y + Math.sin(wa) * wr);
      ex.wanderX = w.x;
      ex.wanderY = w.y;
      ex.wanderTimer = Math.round(rnd(30, 90));
    }
    ex.wanderTimer = num(ex.wanderTimer, 0) - 1;
    const wx = num(ex.wanderX, home.x);
    const wy = num(ex.wanderY, home.y);
    if (Math.hypot(wx - e.x, wy - e.y) > 1) moveTowards(e, wx, wy, speed * 0.35);
    else { e.vx = 0; e.vy = 0; }
  });

  /* ★ 2026-12-17：非敌对实体（ally / spectator）也可被 AI 托管驱动。
     托管驱动分支原本在 enemies.forEach 里 → **只驱动敌方**；
     空间副本里被邀请的客人（side=spectator）因此永远不动
     （用户实测：开 AI 托管后角色站着不跑）。这里补友方/旁观者分支：
     命中托管名单（含 originRoleId 匹配）→ 走 _aiMoveTo 移动（不攻击），aiState=managed。 */
  {
    const _mids = Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : [];
    for (const e of s.entities) {
      if (String(e.side) === "enemy") continue;      // 敌方走上面的分支
      const ex2 = e as any;
      if (ex2.alive === false) continue;
      const _eid2 = String(e.id);
      const _oid2 = String(ex2.originRoleId || "");
      const hit2 = ex2._aiManaged === true
        || _mids.indexOf(_eid2) >= 0
        || (_oid2 && _mids.indexOf(_oid2) >= 0);
      if (!hit2) continue;
      ex2.aiState = "managed";
      const mv2 = ex2._aiMoveTo;
      if (mv2 && (s.tick - (ex2._aiMoveToTick || 0)) < 600) {
        const dx2 = num(mv2.x, e.x) - e.x;
        const dy2 = num(mv2.y, e.y) - e.y;
        const len2 = Math.hypot(dx2, dy2);
        if (len2 > 0.3) {
          const sp2 = 2.6;
          moveTowards(e, e.x + (dx2 / len2) * sp2, e.y + (dy2 / len2) * sp2, sp2);
        }
      } else {
        e.vx = 0;
        e.vy = 0;
      }
    }
  }

  // ★ 2026-12-02：中立 NPC 遇敌逃跑（敌怪 4m 内 → 背向最近敌怪逃，速度同怪 0.8）
  //   村民不会站着被围殴；逃出探测半径自动停（vy/vx 归零，由积分阶段夹取边界）
  neutrals.forEach((n) => {
    const threats = enemies.filter((e2) => dist(e2, n) <= MOB_DETECT_M);
    if (!threats.length) {
      n.vx = 0; n.vy = 0;
      return;
    }
    let nearN = threats[0];
    for (const e2 of threats) if (dist(e2, n) < dist(nearN, n)) nearN = e2;
    const dxN = n.x - nearN.x;
    const dyN = n.y - nearN.y;
    const lenN = Math.hypot(dxN, dyN) || 1;
    moveTowards(n, n.x + (dxN / lenN) * 3, n.y + (dyN / lenN) * 3, speed * 0.8);
  });

  // 积分、冷却、越界（边界 ±1490 = WORLD ±1500 - 10，与前端 WORLD_LIMIT_M 一致；速度 m/s × dt）
  // ★ fix⑤：前端权威敌怪（isLocal）改用「当前关卡 bounds」夹取，避免被推出本图可行走区
  // ★ 敌人碰撞：先把上一帧落在墙里/界外的怪挪出来，再积分；位移走带避障的 navStep
  unstickEnemies(s);
  s.entities.forEach((e) => {
    // ★ 2026-11-13：cooldown 按 _dec（真实时间折算）衰减 —— 修复挂机档（1Hz）下
    //   攻击间隔从 4.5s 拉长到 45s（详见 step() 开头的注释）
    if (e.cooldown > 0) e.cooldown = Math.max(0, e.cooldown - _dec);
    // ★ 打击特效衰减：hitFlashMs / actionBobMs 每 tick -100ms（与 dev-host 同步）
    if ((e as any).hitFlashMs > 0) (e as any).hitFlashMs = Math.max(0, (e as any).hitFlashMs - 100);
    if ((e as any).actionBobMs > 0) (e as any).actionBobMs = Math.max(0, (e as any).actionBobMs - 100);
    // ★ P1 打击感：击退速度每 tick ×0.75 衰减，归零后清除
    if ((e as any).knockbackVx != null || (e as any).knockbackVy != null) {
      e.vx += (e as any).knockbackVx || 0;
      e.vy += (e as any).knockbackVy || 0;
      (e as any).knockbackVx = ((e as any).knockbackVx || 0) * 0.75;
      (e as any).knockbackVy = ((e as any).knockbackVy || 0) * 0.75;
      if (Math.abs((e as any).knockbackVx) < 0.001) (e as any).knockbackVx = undefined;
      if (Math.abs((e as any).knockbackVy) < 0.001) (e as any).knockbackVy = undefined;
    }
    // ★ P1 打击感：死亡淡出衰减（每 tick -100ms，归零后标记 alive=false 移除）
    if ((e as any).deathMs != null && (e as any).deathMs > 0) {
      (e as any).deathMs = Math.max(0, (e as any).deathMs - 100);
      if ((e as any).deathMs === 0) {
        e.alive = false;
        // ★ 副本击杀计数（副本 objectives 的 kill 型判定）：只算一次
        if ((e as any).dungeonKey && !(e as any)._dungeonCounted) {
          (e as any)._dungeonCounted = true;
          const _dp = ((s as any).dungeonProgress && typeof (s as any).dungeonProgress === "object")
            ? (s as any).dungeonProgress
            : ((s as any).dungeonProgress = { kills: 0, chests: 0 });
          _dp.kills = Math.round(num(_dp.kills, 0)) + 1;
        }
      }
    }
    // ★ V2（2026-11-13）：buff 到期 → 从 buffs 列表移除 + 清头顶 buff 徽章
    //   现状 buffs 只 push 不删（永不过期）→ 「buff 生效期间」无法界定、徽章会永挂。
    //   ★ 验收修复（2026-11-14）：主判断改真实时间戳 buffUntilMs（挂机档 1Hz 免疫）；
    //     buffUntilTick 保留兼容旧存档（旧数据无 buffUntilMs 时按 tick 判断）。
    const _nowMs = Date.now();
    const buffExpired = (e.buffUntilMs != null && _nowMs >= e.buffUntilMs)
      || (e.buffUntilMs == null && e.buffUntilTick != null && s.tick >= e.buffUntilTick);
    if (buffExpired) {
      e.buffUntilMs = undefined;
      e.buffUntilTick = undefined;
      const bn = e.buffName || "";
      if (bn && Array.isArray(e.buffs)) e.buffs = e.buffs.filter((n: string) => n !== bn);
      e.buffName = undefined;
      clearHeadBadge(s, e, "buff");
    }
    // ★ V2：头顶徽章过期清理（hurt 徽章 1.5s 后自动淡出消失）
    if (Array.isArray(e.headBadges) && e.headBadges.length) {
      const keep = e.headBadges.filter((b) => b.expireTick == null || b.expireTick > s.tick);
      if (keep.length !== e.headBadges.length) e.headBadges = keep;
    }
    // ★ 2026-12-10 修复「载具召唤后不出现」：积分前把 x/y/vx/vy 收成有限数。
    //   历史 bug：载具实体（side="vehicle"）由 convoy_vehicle_summon 新建时**没有 vx/vy**，
    //   走到这里 `e.x + e.vx * TICK_DT_S` → `undefined * dt = NaN` → 坐标永久变 NaN：
    //   画不出来（drawX/drawY=NaN），走近扫描 Math.hypot 也恒为 NaN，
    //   表现为「召唤后场上没有载具、也走不近、点不出驾驶/乘坐」。
    //   这里做兜底：任何来源（含旧存档）造成的非有限值都归零/保持原位，不再扩散。
    if (!Number.isFinite(num(e.vx, NaN))) e.vx = 0;
    if (!Number.isFinite(num(e.vy, NaN))) e.vy = 0;
    // ★ 2026-12-13 修「下车后载具飘走」：载具（side="vehicle"）除「骑乘态吸附玩家位姿」
    //   （ride 分支直接赋 x/y）外**没有任何合法的自体位移**——vx/vy 无论被什么路径污染
    //   （实体复用残留 / 通用击退 / 上报镜像），积分都会让它持续漂移（每拍 x+vx*dt）。
    //   对 vehicle 一律清零 vx/vy：吸附赋的是坐标不受影响，下车后车稳稳停在原地。
    if (e.side === "vehicle") { e.vx = 0; e.vy = 0; }
    if (!Number.isFinite(num(e.x, NaN))) e.x = 0;
    if (!Number.isFinite(num(e.y, NaN))) e.y = 0;
    const nx = e.x + e.vx * TICK_DT_S;
    const ny = e.y + e.vy * TICK_DT_S;
    if (e.side === "enemy" && (e as any).isLocal) {
      const p = clampToBound(s, nx, ny);
      if (enemyNav) moveEnemyCollide(e, p.x - e.x, p.y - e.y);
      else { e.x = p.x; e.y = p.y; }
    } else if (e.side === "enemy" && enemyNav) {
      // ★ 2026-12-12 修「野怪逃走逃到天上打不到」：宿主自刷敌怪（召唤怪/入侵种/世界怪）此前
      //   只夹世界 ±1490——逃跑/被击退一冲出本图 bounds（如 ±200）就出画面（"天上"），
      //   本地攻击目标列表选不到它。与 isLocal/ally 同口径夹进**当前关卡 bounds**。
      const p = clampToBound(s, nx, ny);
      moveEnemyCollide(e, p.x - e.x, p.y - e.y);
    } else if (e.side === "ally") {
      /* ★ 2026-11-14 修复「跟随角色飞出地图」第二道防线：ally 与本地敌怪同口径
       *   夹进**当前关卡 bounds**（±29/±19），而不是世界 ±1490 ——
       *   此前 ally 走 clampX(±1490)，任何来源的速度失控（残留 vx / 击退叠加）都能
       *   把角色一路送出地图几百米（实测 -1222m）。夹回后跟随循环会自然走回玩家身边。 */
      const p = clampToBound(s, nx, ny);
      if (enemyNav) moveEnemyCollide(e, p.x - e.x, p.y - e.y);
      else { e.x = p.x; e.y = p.y; }
    } else if (e.side === "player") {
      /* ★ 2026-12-16 修「被怪击退出地图 / 复活卡图外」：玩家此前落在这个 else 分支，
       *   只夹世界 ±1490；damage() 施加的击退速度在宿主积分里叠加，能把玩家一路
       *   推出当前关卡边界（实测路段图 x=-50.5，而行走范围仅 ±16），
       *   复活分支保留坐标 → 复活后仍卡在图外。
       *   玩家位姿仍以客户端上报为权威（正常走路根本不走这里）；本分支只在
       *   宿主侧积分/击退时把人夹回**当前关卡 bounds**，与 ally/敌怪同口径。 */
      const p = clampToBound(s, nx, ny);
      e.x = p.x;
      e.y = p.y;
    } else {
      e.x = clampX(nx);
      e.y = clampY(ny);
    }
  });
  /* ★ ★ 时间基准修复（2026-11-10）：冷却/飘字/特效必须按**真实经过时间**衰减，
   *   不能按 tick 次数递减。
   *
   * 背景（用户实测）：施放技能后技能格倒计时「不像秒」——设计 cd=24（2.4 秒）
   *   却要等二十几秒才归零；技能特效也长时间不消失。两者同时出现。
   *
   * 根因：宿主 tick **不是恒定 10Hz**。前端 `currentSendMs()` 在玩家 3 秒无输入后
   *   把上报频率降到 SEND_IDLE_MS = 1000ms（1Hz 挂机档，省带宽）。
   *   而这里 `cdLeft -= 1` / `life -= 1` 都是**每 tick 减 1**（隐含「1 tick = 100ms」）：
   *     活跃档 10Hz → cd=24 恰好 2.4 秒（对）
   *     挂机档  1Hz → cd=24 要 24 秒（错 10 倍！）且 UI 仍按 /10 显示「3 秒」
   *   ⇒ 挂机时冷却「不像秒」；特效 life=12~30 在 1Hz 下要 12~30 秒才消失。
   *
   * 修复：改为按真实经过的毫秒数折算 tick 数来递减（沿用游戏既有惯例：
   *   cdLeft 单位仍是「tick 数」，UI 口径 cdLeft/10 = 秒 不变）。
   *   · dtMs 取自本次 tick 与上次 tick 的真实时间差（由宿主墙钟计算）
   *   · 递减量 = round(dtMs / TICK_MS)，最小 1（保证每次 tick 至少推进一格）
   *   · 首次 tick（无上次时间戳）按 1 tick 计，不做补偿
   *   ⇒ 无论宿主 tick 是 10Hz 还是 1Hz，冷却与特效都按真实秒数走。
   */
  /* ★ 2026-11-13：tickDeltaMs 已上移到 step() 开头（_dec，供实体 cooldown 用），
     这里直接复用 —— tickDeltaMs 有副作用（写 _tickAtMs），全 step 只能调一次。 */
  // ★★ 2026-12-13（技能延迟阻塞·无阻塞方案 批次1）：
  //   ① 特效/飘字/指示区的**回收判定改为绝对到期时间**（expireAt，Date.now 口径）。
  //      根因：回收只在本 step 里推进 → tick 停（被丢弃/被慢命令堵/切后台/WS 断）时
  //      特效永久挂着，tick 恢复后又整批闪现（vfx 上限 60 只是截断，不回收）。
  //      改法：回收条件 = now < expireAt；life 仍按真实时间折算递减（进度条显示不变）；
  //      无 expireAt 的旧存档条目 fallback 到 life 判定（向后兼容）。
  //   ② 技能 CD 同步改绝对时间戳 cdUntilMs（显示值按 cdUntilMs 校正，tick 稀疏时也准）。
  const _fxNowMs = Date.now();
  s.skills.forEach((k) => {
    if (k.cdLeft > 0) k.cdLeft = Math.max(0, k.cdLeft - _dec);
    if (Number((k as any).cdUntilMs) > 0) {
      k.cdLeft = Math.max(0, Math.round((Number((k as any).cdUntilMs) - _fxNowMs) / TICK_MS_MS));
    }
  });
  s.floaters = s.floaters.filter((f: any) => {
    f.life = f.life - _dec;
    return Number(f.expireAt) > 0 ? (_fxNowMs < Number(f.expireAt)) : f.life > 0;
  });
  // ★ 打击特效：life 递减 + expireAt 绝对到期判定
  const _vfx = (s as any).vfx;
  if (Array.isArray(_vfx) && _vfx.length) {
    (s as any).vfx = _vfx.filter((v: any) => {
      v.life -= _dec;
      return Number(v.expireAt) > 0 ? (_fxNowMs < Number(v.expireAt)) : v.life > 0;
    });
  }
  // ★ V2：攻击范围指示区（同上口径）
  const _ri = (s as any).rangeIndicators;
  if (Array.isArray(_ri) && _ri.length) {
    (s as any).rangeIndicators = _ri.filter((r: any) => {
      r.life -= _dec;
      return Number(r.expireAt) > 0 ? (_fxNowMs < Number(r.expireAt)) : r.life > 0;
    });
  }

  // 宝箱：走过去开启（优先地图 loot）
  // ★ 2026-12-02：拾取判据扩展为 玩家 ∪ 组队/托管队友 —— 队友也能开箱（奖励仍归队伍：玩家经验/金钱 + grantPartyExp 份额）
  s.chests.forEach((c) => {
    if (c.opened) return;
    // ★ 保护期：刚掉落的宝箱 1.2 秒内不许自动开（先让玩家看见它落在地上）
    if (c.bornTick != null && Math.round(num(s.tick, 0)) - Math.round(num(c.bornTick, 0)) < CHEST_GRACE_TICKS) return;
    const opener = [player, ...allyPickers(s)].find((t) => t && dist(t, c) < CHEST_PICKUP_M);
    if (!opener) return;
    {
      // ★ 诡异规则「别开箱」：开箱即违规（缺口①）——先判再开，避免违规了还发东西
      if (checkDungeonRule(s, "loot", "你打开了箱子")) return;
      // ★ 待补③：限开 N 个箱子 —— 超过上限即违规
      const _cRule = dungeonRules(s).find((r) => normalizeRuleForbid(r).forbid === "count");
      const _cLimit = _cRule ? normalizeRuleForbid(_cRule).limit || num(_cRule.limit, 0) : 0;
      if (_cRule && _cLimit > 0 && num((s as any).dungeonProgress?.chests, 0) + 1 > _cLimit) {
        checkDungeonRule(s, "count", `你开了第 ${num((s as any).dungeonProgress?.chests, 0) + 1} 个箱子`);
        return;
      }
      c.opened = true;
      // ★ 副本开箱计数（副本 objectives 的 loot 型判定）
      if ((s as any).dungeonContext) {
        const _dp = ((s as any).dungeonProgress && typeof (s as any).dungeonProgress === "object")
          ? (s as any).dungeonProgress
          : ((s as any).dungeonProgress = { kills: 0, chests: 0 });
        _dp.chests = Math.round(num(_dp.chests, 0)) + 1;
      }
      const loot = (c as any).loot as { exp?: number; money?: number; item?: string } | undefined;
      const expGain = loot?.exp != null ? Math.round(num(loot.exp, 15)) : 12 + Math.floor(rnd(0, 10));
      const moneyGain = loot?.money != null ? Math.round(num(loot.money, 12)) : 15 + Math.floor(rnd(0, 20));
      const drop = loot?.item || ["生锈的钥匙", "干粮", "荧光石"][Math.floor(Math.random() * 3)];
      gainPlayerExp(s, expGain);      // ★ 等级系统：开箱经验同样走升级判定
      grantGold(s, moneyGain);          // ★ 金币账本统一（2026-12-15）
      s.drops.push(drop);
      // ★ 野怪击杀奖励：开箱物资真的进背包（原本只进 s.drops 日志，暗核点不到「使用」）
      addBagItemToCard(s, drop, 1);
      // 开箱者是队友 → 队友也吃经验/金钱份额（与击杀同口径）
      if (opener !== player) grantPartyExp(s, expGain, moneyGain);
      floater(s, `宝箱 +${expGain}exp`, c.x, c.y);
      floater(s, `+${drop}`, c.x, c.y - 1.1);
      pushEvent(s, `${opener === player ? "你" : opener.name}打开宝箱：${drop}，+${expGain} 经验，+${moneyGain} 金钱`);
      // ★ 车队安全段伏击：路肩补给箱被打开 → 周围窜出 1~2 只野怪（placement=loot-ambush）
      const ambN = Math.round(num((c as any).ambush, 0));
      if (ambN > 0) {
        const aa = ((c as any).ambushArch || {}) as Record<string, any>;
        const lv = Math.max(1, Math.round(num(aa.lv, 1)));
        const hpBase = Math.round(num(aa.hp, 40));
        for (let i = 0; i < ambN; i++) {
          const ang = (Math.PI * 2 * i) / ambN + rnd(0, 0.8);
          const amb = makeEntity(
            { id: `ambush_${s.tick}_${i}`, name: String(aa.name || "游荡变异体"), hp: hpBase, level: lv },
            "enemy",
            clampX(c.x + Math.cos(ang) * 2.2),
            clampY(c.y + Math.sin(ang) * 2.2),
            i,
          );
          amb.atk = Math.round(num(aa.atk, 6));
          (amb as any).def = Math.round(num(aa.def, 2));
          (amb as any).bounty = aa.bounty ? { ...aa.bounty } : { exp: 10, money: 8 };
          (amb as any).camp = "hostile";
          amb.homeX = amb.x; amb.homeY = amb.y;
          s.entities.push(amb);
        }
        pushEvent(s, `⚠ 翻动补给箱惊动了附近的野怪：${String(aa.name || "野怪")}×${ambN} 从路边的阴影里扑出！`);
      }
    }
  });

  // 血瓶：走过去回血
  // ★ 2026-12-02：玩家优先——玩家在 2m 内必吃；否则最近的组队/托管队友吃
  //  （队友吃瓶补的是实体血量，npcCard 同步走下一拍 grantPartyExp/渲染镜像；满血队友不消耗）
  s.potions = s.potions.filter((p) => {
    let drinker: Entity | null = null;
    if (player.alive !== false && dist(player, p) < POTION_PICKUP_M && player.hp < player.maxHp) {
      drinker = player;
    } else {
      const cand = allyPickers(s)
        .filter((a) => dist(a, p) < POTION_PICKUP_M && a.hp < a.maxHp)
        .sort((a, b) => a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp));
      drinker = cand[0] || null;
    }
    if (!drinker) return true;
    const before = drinker.hp;
    drinker.hp = clamp(drinker.hp + p.heal, 0, drinker.maxHp);
    // 队友喝瓶 → 回写角色卡（hp 是宿主权威，卡片镜像要跟）
    if (drinker !== player) {
      const c2 = (s.npcCards || []).find((x) => String(x.id) === String(drinker!.id));
      if (c2) c2.hp = drinker.hp;
    }
    floater(s, `+${Math.round(drinker.hp - before)}`, drinker.x, drinker.y - 1.2);
    pushEvent(s, `${drinker === player ? "你" : drinker.name}拾取血瓶，恢复 ${Math.round(drinker.hp - before)} 点生命`);
    return false;
  });

  // ★ v4 区域刷新：敌人复活改为「随区域刷新机制重新生成」——
  //   先把本帧阵亡的敌人实体从世界移除（不再保留 alive=false 的残留实体）
  //   ★ 2026-11-14：阵亡的组队 ally 同口径移除（死亡时已自动脱队，角色回「未上场」，
  //   召唤/重新组队时由 spawnRoleEntity 重新生成并满血复活——见 tpAllyNear）。
  s.entities = s.entities.filter((e) => !((e.side === "enemy" || e.side === "ally") && e.alive === false));

  // ★ v4 每个区域各自维护刷新计时：玩家离开该区域 45 秒后刷新一次野怪
  //   （城镇安全区不刷新；不再用 enemies.length===0 触发清场补波）
  regionTick(s, player);

  // ★ AI 托管：更新玩家战斗状态等级（频率判据，宿主权威）
  updatePlayerCombatState(s, player);

  // 死亡判定
  if (!player.alive && s.phase === "playing") {
    s.phase = "over";
    s.result = {
      reason: "death",
      exp: s.exp, money: s.money, drops: [...s.drops], kills: s.kills, survivedTicks: s.tick,
    };
    pushEvent(s, "你倒下了……");
  }
}

/* ============================================================
   ★ v5：系统面板（背包 / 纳戒 / 商城 / 技能 / 地图 / 角色卡）
   ------------------------------------------------------------
   · 背包 / 技能 / 金钱 与用户「动态参数卡」双向同步：
       插件侧改动 → state.writeback → 宿主写回 stateJson 参数卡；
       宿主每 tick 注入的 ctx.playerCard 是外部改动的权威来源。
   · 纳戒 / 队伍 / 角色卡位置 / 背包顺序 / 商城 → t_plugin_session_data(sys_state)
   · 商城物资 = 商城 agent（故事动态数据 + 常驻世界书）+ 插件自带物资
   ============================================================ */

export interface BagItem {
  name: string; count: number; quantity?: number; kind: string; rarity: string; heal: number; price: number; desc?: string;
  /** ★ game.md 物品修改：战斗参数（mergeBag 时从 itemMeta / 推断默认合并） */
  power?: number; cost?: number; cd?: number; cdLeft?: number;
  type?: "atk" | "heal" | "buff" | "attribute"; range?: "melee" | "ranged";
  lv?: number; buff_type?: string;
  durability?: number; durabilityLeft?: number;
  attribute_type?: string; attribute_value?: number;
  /** ★ P2 技能属性特效 */
  effects_type?: string;
  /** ★ V2（2026-11-13）：攻击形状 circle / cone */
  attack_shape?: AttackShape;
}
/** ★ game.md 物品修改：itemMeta 持久化结构（t_plugin_session_data） */
export interface ItemMeta {
  power: number; cost: number; cd: number;
  type: "atk" | "heal" | "buff" | "attribute"; range: "melee" | "ranged";
  lv: number; buff_type: string;
  durability: number; durabilityLeft: number;
  attribute_type: string; attribute_value: number;
  /** ★ game.md：数量与描述（描述保留参数卡原注记全文） */
  quantity: number; description: string;
  /** ★ P2 技能属性特效（空串/缺省 = 走默认 VFX） */
  effects_type?: string;
  /** ★ V2（2026-11-13）：攻击形状 circle / cone */
  attack_shape?: AttackShape;
}
export interface ShopGood { id: string; name: string; price: number; kind: string; rarity: string; heal: number; desc?: string; from: string; cat?: string; }
export interface NpcCard {
  id: string; name: string; side: string; enemy: boolean;
  level: number; hp: number; maxHp: number; exp: number; alive: boolean;
  /** ★ game.md 等级系统：蓝量 / 下级升级所需经验（= 等级*100） */
  mp?: number; maxMp?: number; next_level_exp?: number;
  mapName: string; x: number; y: number; inParty: boolean; avatarPath?: string;
  /** ★ AI 托管勾选回显：RolePanel 勾选框 :checked="!!c.aiManaged" 读此字段（2026-11-15） */
  aiManaged?: boolean;
  /** ★ 实体立绘（与 avatarPath 独立：data:URL 时 canvas 走自定义图） */
  customSprite?: { image: string; prompt?: string; source?: "ai" | "upload" | "preset"; createdAt?: number } | null;
  /** ★ game.md 角色卡：动态参数卡（结构化字段由前端展开渲染，实时值已由宿主覆盖） */
  parameterCardJson?: Record<string, any> | null;
}
export interface RingStore { items: BagItem[]; skills: string[]; }
export interface MapNode { name: string; x: number; y: number; }
export interface TeleportTarget { mapName: string; x: number; y: number; name: string; rev: number;
  /** ★ 签发时刻（ms）：帧 tick 只清除「已过期」的目标，防止把刚签发的传送目标抢跑抹掉 */
  issuedAt?: number; }
export interface SysSnapshot {
  ring: RingStore; party: string[]; npcCards: NpcCard[];
  bagMeta: Record<string, BagItem>; bagOrder: string[];
  shop: ShopGood[]; level: string;
}

/** 系统面板持久化 dataKey（t_plugin_session_data） */
const SYS_DATA_KEY = "sys_state";
// ★ game.md 对话功能：AI 故事角色位置/地图信息的持久化键（写入 t_plugin_session_data 表）
const AI_STORY_ROLES_KEY = "ai_story_roles";
/** 每 N 帧把系统数据落一次库（避免每 tick 都写） */
const SYS_PERSIST_EVERY_TICKS = 20;

/** ★ P2 技能属性特效：effects_type → VFX 主色调（md/游戏特效.md P2 对照表） */
const EFFECT_COLOR: Record<string, string> = {
  normal:  "#eeeeee",
  fire:    "#ff4422",
  water:   "#33bbff",
  thunder: "#f8ff33",
  wind:    "#a8ffdd",
  earth:   "#b88646",
  metal:   "#ffdd66",
  wood:    "#46cc55",
  light:   "#fffcd0",
  dark:    "#662288",
  poison:  "#88dd22",
  bleed:   "#bb1122",
};
/** 解析 effects_type 主色调；缺省/未知 → fallback（沿用默认色） */
function effectColor(effectsType: unknown, fallback: string): string {
  const c = EFFECT_COLOR[String(effectsType || "")];
  return c || fallback;
}

/** ★ P2.5 属性法术图标：effects_type → public/images/spells 下的 26×26 像素图标（前端 drawIconBurst 叠加渲染） */
const EFFECT_ICON: Record<string, string> = {
  normal:  "images/spells/enchantment/sure_blade.png",
  fire:    "images/spells/fire/fireball.png",
  water:   "images/spells/ice/freeze.png",
  thunder: "images/spells/air/lightning_bolt.png",
  wind:    "images/spells/air/tornado.png",
  earth:   "images/spells/earth/iron_shot.png",
  metal:   "images/spells/earth/iron_shot.png",
  wood:    "images/spells/poison/poison_arrow.png",
  light:   "images/spells/restoration/minor_heal.png",
  dark:    "images/spells/necromancy/agony.png",
  poison:  "images/spells/poison/alistairs_intoxication.png",
  bleed:   "images/spells/necromancy/bolt_of_draining.png",
};
/** 解析 effects_type 法术图标路径；缺省/未知 → ""（不叠图标） */
function effectIcon(effectsType: unknown): string {
  return EFFECT_ICON[String(effectsType || "")] || "";
}

/** 稀有度 → 基础估价（卖出按 40% 折算） */
const RARITY_PRICE: Record<string, number> = { common: 8, fine: 22, rare: 60, epic: 180, legend: 520 };
const RARITY_LIST = ["common", "fine", "rare", "epic", "legend"];
const KIND_LIST = ["consumable", "material", "equipment", "skill_book", "quest"];

/** 插件自带商城物资（商城 agent 不可用时的常备补给） */
const BUILTIN_SHOP_GOODS: ShopGood[] = [
  { id: "b_huiqi", name: "回气散", price: 30, kind: "consumable", rarity: "common", heal: 30, desc: "恢复 30 点生命", from: "builtin" },
  { id: "b_jijiu", name: "急救包", price: 60, kind: "consumable", rarity: "fine", heal: 60, desc: "恢复 60 点生命", from: "builtin" },
  { id: "b_ganliang", name: "干粮", price: 12, kind: "consumable", rarity: "common", heal: 14, desc: "恢复 14 点生命", from: "builtin" },
  { id: "b_zhixuecao", name: "止血草", price: 20, kind: "material", rarity: "common", heal: 0, desc: "常见草药，可入药", from: "builtin" },
  { id: "b_yinguang", name: "荧光石", price: 45, kind: "material", rarity: "fine", heal: 0, desc: "泛着微光的矿石", from: "builtin" },
  { id: "b_duanjian", name: "精钢短剑", price: 220, kind: "equipment", rarity: "rare", heal: 0, desc: "攻击 +6", from: "builtin" },
  { id: "b_hufu", name: "皮甲护符", price: 160, kind: "equipment", rarity: "fine", heal: 0, desc: "防御 +4", from: "builtin" },
  { id: "b_xinde", name: "基础技能心得", price: 320, kind: "skill_book", rarity: "rare", heal: 0, desc: "习得一项基础技能", from: "builtin" },
];

/**
 * ★ 锻造大师 / 炼丹炉的售卖清单**不在插件里**。
 *   清单属于各张地图集自己的业务数据（故事包 data/shop.*.json），
 *   由事件脚本读取后经 ctx.ui.openShopPanel({ goods }) 交给前端渲染；
 *   购买时前端把该件商品原样带回 sys_shop_buy（见下方 params.good 分支）。
 *   插件只提供「面板 + 购买/打造/升级/溶解」这些通用能力。
 *   规范依据：md/curr_design/toonflow-field-survival/maps_help/规范.md
 *   「严重违规事项：把地图集独有的业务写到插件里」。
 */

function normRarity(v: any): string {
  const r = String(v ?? "").toLowerCase().trim();
  return RARITY_LIST.indexOf(r) >= 0 ? r : "common";
}

function guessKind(name: string): string {
  const n = String(name || "");
  if (/技能|秘籍|心得|卷轴|心法|功法/.test(n)) return "skill_book";
  if (/剑|刀|枪|弓|甲|盾|护符|戒|铠|斧|杖|靴/.test(n)) return "equipment";
  if (/丹|散|药|水|包|粮|汤|肉|鱼|果|酒|茶|露/.test(n)) return "consumable";
  return "material";
}

function defaultHeal(name: string, kind: string): number {
  if (kind !== "consumable") return 0;
  const n = String(name || "");
  if (/急救|大补|灵药|仙丹|回天/.test(n)) return 60;
  if (/回气|伤药|灵泉|清心|愈合/.test(n)) return 30;
  if (/干粮|粮|肉|果|汤|鱼/.test(n)) return 14;
  return 20;
}

/* ============================================================
   ★ 锻造大师 / 炼丹炉：AI 生成 + 背包读写 + 溶解返还
   ============================================================ */

/** 从 AI 返回文本里抽出第一个 JSON 对象（模型常包 ```json 围栏） */
function extractJsonObject(text: string): any | null {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const stripped = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
  const m = stripped.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/** AI 生成的物品（已校验 + 归一化） */
export interface GeneratedItem {
  name: string;
  kind: string;
  rarity: string;
  heal: number;
  desc: string;
  price: number;
  atk: number;
  def: number;
  durability: number;
  lv?: number;
  effect?: { type: string; value: number; duration: number };
}

const ITEM_KINDS = ["material", "equipment", "weapon", "armor", "skill_book", "consumable"];
const RARITY_VALUES = ["common", "fine", "rare", "epic", "legend"];

/** 校验并归一化 AI 生成的物品（防止越界值 / 空名 / 非法品质） */
function normalizeGeneratedItem(raw: any, fallback: { name: string; kind: string; rarity: string; heal: number; desc: string; price: number }): GeneratedItem {
  const rarity = RARITY_VALUES.indexOf(String(raw?.rarity)) >= 0 ? String(raw.rarity) : fallback.rarity;
  const kind = ITEM_KINDS.indexOf(String(raw?.kind)) >= 0 ? String(raw.kind) : fallback.kind;
  const name = String(raw?.name || fallback.name).trim().slice(0, 20) || fallback.name;
  return {
    name,
    kind,
    rarity,
    heal: Math.max(0, Math.min(9999, Math.round(num(raw?.heal, fallback.heal)))),
    desc: String(raw?.desc || fallback.desc).slice(0, 60),
    price: Math.max(1, Math.round(num(raw?.price, fallback.price))),
    atk: Math.max(0, Math.min(9999, Math.round(num(raw?.atk, 0)))),
    def: Math.max(0, Math.min(9999, Math.round(num(raw?.def, 0)))),
    durability: Math.max(0, Math.min(99999, Math.round(num(raw?.durability, 0)))),
    lv: raw?.lv != null ? Math.max(1, Math.round(num(raw.lv, 1))) : undefined,
    effect: raw?.effect && typeof raw.effect === "object"
      ? {
          type: String(raw.effect.type || "none").slice(0, 20),
          value: Math.max(0, Math.min(9999, Math.round(num(raw.effect.value, 0)))),
          duration: Math.max(0, Math.min(9999, Math.round(num(raw.effect.duration, 0)))),
        }
      : undefined,
  };
}

/** ★ 溶解返还算法：按品质 × 等级算材料
 *  common×1 / fine×2 / rare×4 / epic×8 / legend×15
 *  铁矿石 = lv × 倍率；灵石碎屑 = floor(lv × 倍率 / 3) */
const DISSOLVE_RARITY_MULT: Record<string, number> = {
  common: 1, fine: 2, rare: 4, epic: 8, legend: 15,
};
/**
 * ★ 图纸 / 药方 → 实际产物名（后端兜底版，与 vue/src/eventScripts/forgeCommon.ts 同规则）
 *   「铁剑图纸」→「铁剑」、「九转回魂丹配方」→「九转回魂丹」
 *   返回 "" = 图纸没写明产物（随机丹方残卷之类），让 AI 自由发挥。
 */
const BP_SUFFIXES = [
  "铸造总纲", "铸造秘法", "铸造术", "铸造法",
  "锻造总纲", "锻造秘法", "锻造术", "锻造法",
  "炼制秘法", "炼法", "制法",
  "编缀图", "图纸", "图谱", "图",
  "总纲", "拓本", "残卷", "秘法", "秘方", "配方", "丹方", "药方", "丹谱", "药谱",
];
const BP_MEANINGLESS = /^(随机|上古|未知|残缺|古老|残破|无字|空白|神秘|传说|神兵|虚空)$/;
function blueprintProductName(blueprintName: string): string {
  let s = String(blueprintName || "").trim();
  if (!s) return "";
  for (let i = 0; i < 4; i++) {
    let hit = false;
    for (const suf of BP_SUFFIXES) {
      if (s.length >= suf.length && s.endsWith(suf)) { s = s.slice(0, -suf.length); hit = true; break; }
    }
    if (!hit) break;
  }
  s = s.replace(/(铸造|锻造|炼制|编缀|制作|的)+$/, "").trim();
  if (s.length < 2 || BP_MEANINGLESS.test(s)) return "";
  return s;
}
/** 名字是否像「图纸 / 药方」这类载体（拦 AI 把图纸本身当产物） */
function looksLikeBlueprintName(name: string): boolean {
  const s = String(name || "");
  if (!s) return false;
  return /图纸|图谱|编缀图|总纲|拓本|残卷|秘法|秘方|配方|丹方|药方|丹谱|药谱|锻造法|锻造术|铸造法|铸造术/.test(s);
}

function calcDissolveReturns(rarity: string, lv: number): { ore: number; stone: number } {
  const mult = DISSOLVE_RARITY_MULT[rarity] || 1;
  const l = Math.max(1, Math.round(lv));
  return {
    ore: Math.max(1, l * mult),
    stone: Math.max(0, Math.floor((l * mult) / 3)),
  };
}

/** ★ 丹药溶解返还：按恢复量换算草药 */
function calcPillDissolveReturns(heal: number): { herb: number; lingzhi: number } {
  const h = Math.max(1, Math.round(heal));
  return {
    herb: Math.max(1, Math.round(h / 20)),
    lingzhi: Math.max(0, Math.round(h / 100)),
  };
}

/** ★ 读取玩家背包（给事件脚本选目标用） */
function listPlayerBag(s: FieldSurvivalState): Array<{ name: string; count: number; kind: string; rarity: string; heal: number; lv?: number; desc?: string }> {
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  return bag.map((b) => ({
    name: b.name,
    count: Math.max(1, Math.round(num(b.count, 1))),
    kind: String(b.kind || "material"),
    rarity: String(b.rarity || "common"),
    heal: Math.round(num(b.heal, 0)),
    lv: b.lv != null ? Math.round(num(b.lv, 1)) : undefined,
    desc: b.desc,
  }));
}

/** ★ 从玩家背包移除物品（溶解/升级替换用） */
function removeFromPlayerBag(s: FieldSurvivalState, name: string, count = 1): boolean {
  const nm = str(name).trim().slice(0, 20);
  if (!nm) return false;
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const target = bag.find((x) => sameName(x.name, nm));
  if (!target) return false;
  const n = Math.max(1, Math.round(num(count, 1)));
  if (target.count > n) {
    target.count -= n;
  } else {
    const idx = bag.findIndex((x) => sameName(x.name, nm));
    if (idx >= 0) bag.splice(idx, 1);
  }
  patchCard(s, { items: serializeBag(bag, card.items) });
  applyBagAttributes(s);
  return true;
}

/** ★ 锻造大师：随机生成物品（AI 不可用时的兜底） */
function rollForgeItem(input: string, _level: number): { name: string; kind: string; rarity: string; heal: number; desc: string; price: number } {
  const prefixes = ["粗制", "精锻", "寒铁", "烈焰", "疾风", "雷霆", "暗影", "圣光", "龙骨", "陨星"];
  const bodies = ["剑", "刀", "枪", "弓", "杖", "甲", "盔", "靴", "盾", "戒指", "护符", "拳套"];
  const suffixes = ["", "·破晓", "·噬魂", "·龙纹", "·星陨", "·霜华", "·焚天", "·幽冥"];
  const r = Math.random();
  const rarity = r < 0.40 ? "common" : r < 0.75 ? "fine" : r < 0.95 ? "rare" : r < 0.99 ? "epic" : "legend";
  let name: string;
  if (input && input.trim()) {
    name = input.trim().slice(0, 12);
  } else {
    const pre = prefixes[Math.floor(Math.random() * prefixes.length)];
    const body = bodies[Math.floor(Math.random() * bodies.length)];
    const suf = suffixes[Math.floor(Math.random() * suffixes.length)];
    name = `${pre}${body}${suf}`;
  }
  const rarityPrice: Record<string, number> = { common: 15, fine: 50, rare: 150, epic: 400, legend: 1000 };
  const price = Math.max(10, rarityPrice[rarity] || 10);
  const kind = /剑|刀|枪|弓|杖|甲|盔|靴|盾|戒指|护符|拳套/.test(name) ? "equipment" : "material";
  const desc = `随机打造的${name}（${rarity}）`;
  return { name, kind, rarity, heal: 0, desc, price };
}

/** ★ 炼丹炉：随机生成丹药（AI 不可用时的兜底） */
function rollAlchemyPill(input: string, _level: number): { name: string; kind: string; rarity: string; heal: number; desc: string; price: number } {
  const prefixes = ["九转", "清心", "回春", "凝神", "聚气", "还魂", "霸王", "金刚", "回天", "悟道"];
  const bodies = ["丹", "丸", "散", "膏", "露", "液"];
  const suffixes = ["", "·上品", "·秘制", "·仙方", "·古方", "·灵炼"];
  const r = Math.random();
  const rarity = r < 0.40 ? "common" : r < 0.75 ? "fine" : r < 0.95 ? "rare" : r < 0.99 ? "epic" : "legend";
  let name: string;
  if (input && input.trim()) {
    name = input.trim().slice(0, 10);
    if (!/丹|丸|散|膏|露|液/.test(name)) name += "丹";
  } else {
    const pre = prefixes[Math.floor(Math.random() * prefixes.length)];
    const body = bodies[Math.floor(Math.random() * bodies.length)];
    const suf = suffixes[Math.floor(Math.random() * suffixes.length)];
    name = `${pre}${body}${suf}`;
  }
  const baseHeal: Record<string, number> = { common: 20, fine: 50, rare: 120, epic: 300, legend: 800 };
  const heal = baseHeal[rarity] || 20;
  const price = Math.max(10, heal * 2);
  const desc = `随机炼制的${name}（${rarity}），恢复 ${heal} 点生命`;
  return { name, kind: "consumable", rarity, heal, desc, price };
}

/** 参数卡里的物品项（字符串 "干粮×3" / "干粮（备注）" 或对象）→ BagItem */
/** 物品名归一：剥离「×N」数量、「（描述…）」后缀、对象残留与货币尾注，限长 20（与 entry.js 同口径） */
function cleanName(v: any): string {
  let n = v && typeof v === "object" ? str(v.name ?? v.item ?? v.itemName ?? "") : str(v);
  if (n.length > 4096) n = n.slice(0, 512); // ★ 毒名守卫（同 cleanItemName，itemKey 每帧大量调用）
  n = n.replace(/\[object Object\]/g, " ");
  n = n.replace(/[（(][^）)]*[）)]/g, " ");
  n = n.replace(/[×xX*]\s*\d+\s*(个|件|尾|份|瓶|颗|张|本)?/g, " ");
  n = n.replace(/\s*单[尾个件份瓶颗张本]\s*\d*\s*金.*$/g, " ");
  n = n.replace(/\s*\d+\s*金.*$/g, " ");
  n = n.replace(/\s+/g, " ").trim();
  n = n.replace(/[·、,，;；:：]+$/, "").trim();
  return n.slice(0, 20);
}
function itemKey(v: any): string {
  return cleanName(v).toLowerCase();
}
/** 展示名/参数名可能写法不同（带描述 vs 不带），匹配一律走归一键 */
function sameName(a: any, b: any): boolean {
  const ka = itemKey(a);
  return !!ka && ka === itemKey(b);
}
/**
 * ★ V2_2（2026-11-14）物品名清洗 —— 修「连点干粮卡死/动不了」的真正根因：
 *   参数卡物品名被「往返拼接注记」无限膨胀（实测：「北境烈酒（致幻中和剂）（致幻
 *   中和剂）…」一条物品的名字长到 **7.3MB**，塞进 state 的 playerCard / items /
 *   writeback 三处 → 每条 tick/点击回推都克隆+解析 24MB → 主线程被吃光）。
 *   放大链：parseItemRaw 的**对象分支不剥注记**（name 原样带「（致幻中和剂）」）→
 *   serializeBag 写回时 `${b.name}（${desc}）` 又拼一层 → 每次操作名字翻倍。
 *   规则：≤60 字符不碰（正常名/正常注记一律放行）；>60 判异常 → 反复剥结尾
 *   「（…）」层直到稳定 + 限长 40。serializeBag 写回同样清洗 → **数据自愈**。
 *   ★ 毒名快速路径（2026-11-14 修复「一进去就卡」）：剥层正则 `[（(][^）)]*[）)]$`
 *   对 N 层毒串每轮 replace 都要 O(n) 全串扫描 → 7.3MB 毒名 × 400 轮 = 秒级，
 *   且 syncCardFromContext 在 sig 短路之前就跑清洗 → 每 tick 13~17s（实测），
 *   主线程被打死。>4KB 必为膨胀数据（正常名+注记到不了 4KB），主体一定在开头
 *   → 直接截 64 字符再走常规剥层，O(64) 完事。
 */
function cleanItemName(raw: unknown, forcePoison = false): string {
  const s0 = String(raw ?? "");
  // forcePoison：调用方已判定的毒串（如 parseItemRaw 截断后的 512 字符头），
  //   否则截断后 ≤4096 会丢失毒标志 → 退化旧语义残留 5 层注记
  const poisoned = forcePoison || s0.length > 4096;
  let name = (poisoned ? s0.slice(0, 64) : s0).trim();
  if (name.length <= 60 && !poisoned) return name;
  if (poisoned) {
    // 截断常切在括号中间留下未闭合「（致幻中」尾巴 → 剥层正则要求「）$」
    // 第一轮就匹配失败 break → 先清尾巴让循环能完整剥到底
    name = name.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
    if (!name) return "";
  }
  let prev = name;
  for (let i = 0; i < 400; i++) {
    const stripped = prev.replace(/[（(][^）)]*[）)]\s*$/, "").trim();
    if (!stripped || stripped === prev) break;
    prev = stripped;
    // 毒名剥到主体干净为止（截断后 ≤64 字符、层已有限）；非毒名保持旧语义剥到 ≤40
    if (prev.length <= 40 && !poisoned) break;
  }
  // 剥层中途停下的可能留下未闭合的「（…」尾巴 → 去掉（避免写回后括号嵌套脏数据）
  prev = prev.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
  prev = prev.slice(0, 40);
  // ★ 40 上限截断可能恰好切在「（」上留半个尾巴 → 再清一次（写回后括号闭合才稳定）
  return prev.replace(/（[^）]*$/, "").replace(/\([^)]*$/, "").trim();
}
function parseItemRaw(raw: any): BagItem {
  if (raw && typeof raw === "object") {
    // ★ V2_2：对象分支同样清洗 name（此前不剥注记 → 毒名从这条路进来）
    const name = cleanItemName(str((raw as any).name ?? (raw as any).item ?? ""));
    const kind = KIND_LIST.indexOf(String((raw as any).kind)) >= 0 ? String((raw as any).kind) : guessKind(name);
    return {
      name,
      count: Math.max(1, Math.round(num((raw as any).count, 1))),
      kind,
      rarity: normRarity((raw as any).rarity),
      heal: Math.max(0, Math.round(num((raw as any).heal, defaultHeal(name, kind)))),
      price: Math.max(0, Math.round(num((raw as any).price, 0))),
      desc: str((raw as any).desc, "").slice(0, 200) || undefined,
    };
  }
  // ★ 毒串快路径（2026-11-14 修复「一进去就卡」）：>512 的物品串必为膨胀数据
  //   （正常条目 name+注记到不了 512）；主体在开头、尾部可能挂 ×N。
  //   摘尾部 ×N（防截断丢数量）→ cleanItemName(forcePoison) 清洗主体 →
  //   O(512) 完事；原路径 noParen/×N 正则对 7.3MB 串是 O(n) 全串扫描。
  const text0 = str(raw).trim();
  if (text0.length > 512) {
    const tm = text0.match(/[×xX*]\s*(\d+)\s*$/);
    const cnt = tm ? Math.max(1, parseInt(tm[1], 10) || 1) : 1;
    const body = cleanItemName(text0.slice(0, 512), true);
    if (!body) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
    const kind = guessKind(body);
    return { name: body, count: cnt, kind, rarity: "common", heal: defaultHeal(body, kind), price: 0 };
  }
  const text = text0;
  if (!text) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
  // ★ 物品字符串归一修复：先剥括号注记（"（钓鱼累积…）"/"（鲜美的河鱼）" 等自由文本尾注），
  //   再用剥后剩下的字符串剥 ×N。原顺序反过来遇到 "银鲳×16（…）" 会因正则要求
  //   ×N 紧接结尾而失败，最终 name 留下 "银鲳×16"、count=1 → HUD 显示错位 + useItem
  //   拿带尾巴 name 找不到 bag 项 → 静默 "不在背包中"。两步法：剥括号 → 剥 ×N → 兜底空 desc。
  const noParen = text.replace(/[（(][^）)]*[）)]\s*$/, "").trim() || text;
  const m = noParen.match(/^(.*?)[×xX*]\s*(\d+)\s*$/);
  if (m) {
    // ★ 同下：清除 "[object Object]" 残留（带 ×N 后缀的脏条目）
    //   ★ V2_2 毒名补漏（2026-11-14）：×N 分支此前不过 cleanItemName ——
    //     「毒名…×N」形态（毒名在 7.3MB 末尾才出现 ×7，截断后虽丢 ×N 但
    //     长尾形态的毒名）原样进 bag → 这是毒名放大的另一入口。
    const name = cleanItemName(m[1].replace(/\[object Object\]/g, " ").replace(/\s+/g, " ").trim());
    if (!name) return { name: "", count: 0, kind: "material", rarity: "common", heal: 0, price: 0 };
    const kind = guessKind(name);
    return { name, count: Math.max(1, parseInt(m[2], 10) || 1), kind, rarity: "common", heal: defaultHeal(name, kind), price: 0 };
  }
  const p = text.match(/[（(](.*?)[)）]\s*$/);
  // ★ 清除 "[object Object]" 残留（历史脏数据经 String(obj) 写入参数卡）：
  //   清空后 name 为空 → itemsFromCard/serializeBag 过滤掉 → 下次背包重写自动清除脏条目
  // ★ V2_2：name 走 cleanItemName（字符串分支的超长毒名同样清洗）
  const name = cleanItemName(noParen.replace(/\[object Object\]/g, " ").replace(/\s+/g, " ").trim());
  const kind = guessKind(name);
  return { name, count: 1, kind, rarity: "common", heal: defaultHeal(name, kind), price: 0, desc: p ? String(p[1]).slice(0, 200) : undefined };
}

function itemsFromCard(card: any): BagItem[] {
  const arr = Array.isArray(card?.items) ? card.items : [];
  return arr.map(parseItemRaw).filter((i) => i.name && i.count > 0);
}

/** 合并同名物品 + 套用元数据 + 按自定义顺序排列（imeta = 物品战斗参数元数据） */
function mergeBag(raw: BagItem[], meta?: Record<string, BagItem>, order?: string[], imeta?: Record<string, ItemMeta>): BagItem[] {
  const map = new Map<string, BagItem>();
  raw.forEach((it) => {
    const m = meta ? meta[it.name] : undefined;
    // ★ game.md 物品修改：战斗参数元数据（itemMeta，按展示名存）合并进背包项
    const im = imeta ? (imeta[it.name] || imeta[it.name.toLowerCase()]) : undefined;
    const bt = inferItemType(it.name, it.kind);
    const cur = map.get(it.name);
    if (cur) { cur.count += it.count; return; }
    map.set(it.name, {
      name: it.name,
      count: it.count,
      quantity: it.count,
      kind: it.kind !== "material" || !m ? it.kind : m.kind,
      rarity: it.rarity !== "common" || !m ? it.rarity : m.rarity,
      heal: it.heal || (m ? m.heal : 0) || defaultHeal(it.name, it.kind),
      price: it.price || (m ? m.price : 0),
      desc: im?.description || it.desc || (m ? m.desc : undefined),
      power: num(im?.power, it.kind === "equipment" ? 10 : 0),
      cost: num(im?.cost, 0),
      cd: Math.max(0, num(im?.cd, 0)),
      cdLeft: 0,
      type: (im?.type || bt.type) as BagItem["type"],
      range: (im?.range || bt.range) as BagItem["range"],
      lv: Math.max(1, num(im?.lv, 1)),
      buff_type: im?.buff_type || "",
      durability: num(im?.durability, -1),
      durabilityLeft: num(im?.durabilityLeft, num(im?.durability, -1)),
      attribute_type: im && "attribute_type" in im ? im.attribute_type : inferItemAttrType(it.name),
      attribute_value: num(im?.attribute_value, defaultItemAttrValue(it.name)),
      effects_type: im?.effects_type || "",
      // ★ V2：攻击形状（circle / cone）——缺省 circle = V1 行为
      attack_shape: attackShapeOf(im),
    });
  });
  const list = Array.from(map.values());
  const idx = new Map<string, number>();
  (order || []).forEach((n, i) => idx.set(n, i));
  return list.sort((a, b) => {
    const ia = idx.has(a.name) ? (idx.get(a.name) as number) : 9999;
    const ib = idx.has(b.name) ? (idx.get(b.name) as number) : 9999;
    return ia - ib;
  });
}

function serializeBag(bag: BagItem[], cardItems?: any[]): string[] {
  // ★ game.md quantity/description：重写参数卡时保留原条目描述注记（「银鲤×3（钓鱼累积，暂未售出，单尾800金）」→「银鲤×7（钓鱼累积…）」）
  if (Array.isArray(cardItems)) {
    const flat: any[] = [];
    cardItems.forEach((x) => {
      if (typeof x === "string") splitSkillList(x).forEach((p) => { if (cleanName(p)) flat.push(p.trim()); });
      else flat.push(x);
    });
    const used = new Set<string>();
    const out: string[] = [];
    flat.forEach((x) => {
      const p = parseItemRaw(x);
      if (!p.name) return;
      const b = bag.find((y) => sameName(y.name, p.name) && !used.has(itemKey(y.name)));
      if (!b || !(b.count > 0)) return;
      used.add(itemKey(b.name));
      // ★ V2_2：b.name 走 cleanItemName —— 毒名（7.3MB 注记拼接）在这里被清洗后
      //   **写回参数卡** → 服务器侧毒数据随玩家操作自愈；desc 限长防同类膨胀
      const bn = cleanItemName(b.name);
      const d = p.desc ? `（${String(p.desc).slice(0, 120)}）` : "";
      out.push(b.count > 1 ? `${bn}×${b.count}${d}` : d ? `${bn}${d}` : bn);
    });
    bag.forEach((b) => {
      if (!b.count || used.has(itemKey(b.name))) return;
      used.add(itemKey(b.name));
      const bn = cleanItemName(b.name);
      const d = b.desc ? `（${String(b.desc).slice(0, 120)}）` : "";
      out.push(b.count > 1 ? `${bn}×${b.count}${d}` : d ? `${bn}${d}` : bn);
    });
    return out;
  }
  return bag.filter((i) => i.name && i.count > 0).map((i) => (i.count > 1 ? `${cleanItemName(i.name)}×${i.count}` : cleanItemName(i.name)));
}

function sellPrice(it: BagItem): number {
  if (it.price > 0) return Math.max(1, Math.round(it.price * 0.4));
  const base = RARITY_PRICE[it.rarity] || RARITY_PRICE.common;
  const k = it.kind === "equipment" ? 1.5 : it.kind === "skill_book" ? 2 : 1;
  return Math.max(1, Math.round(base * k));
}

/** ★ game.md 背包物品：特效类型 [atk, heal, buff, attribute]（attribute = 纯属性点，使用不消耗） */
const ITEM_TYPES = ["atk", "heal", "buff", "attribute"] as const;
/** ★ game.md attribute_type：Defense/Attack/Life/Blue（放背包即被动加成） */
const ITEM_ATTR_TYPES = ["Defense", "Attack", "Life", "Blue"] as const;
type ItemType = (typeof ITEM_TYPES)[number];

/** 按名/品类推断默认 type/range（未显式修改过的物品走推断） */
function inferItemType(name: string, kind: string): { type: ItemType; range: "melee" | "ranged" } {
  const n = String(name || "");
  if (kind === "skill_book") return { type: "buff", range: "melee" };
  if (kind === "equipment" || /刀|剑|枪|弓|弩|斧|杖|匕|爪|锤/.test(n)) return { type: "atk", range: /弓|弩|杖/.test(n) ? "ranged" : "melee" };
  if (/力量|攻击|加攻/.test(n)) return { type: "attribute", range: "melee" };
  return { type: "heal", range: "melee" };
}
/** 按名推断被动属性类型（「力量+4」→ Attack 之类） */
function inferItemAttrType(name: string): string {
  const n = String(name || "");
  if (/防御|护甲|加防|体魄|磐/.test(n)) return "Defense";
  if (/蓝|法力|灵力|魔力/.test(n)) return "Blue";
  if (/生命|血量|体质/.test(n)) return "Life";
  if (/力量|攻击|加攻/.test(n)) return "Attack";
  return "";
}
/** 按名推断被动属性数值（「力量+4」→ 4；「魔力+10」→ 10） */
function defaultItemAttrValue(name: string): number {
  const m = String(name || "").match(/[＋+]\s*(\d+)/);
  return m ? Math.round(Number(m[1])) : 0;
}
/** 耐久剩余写回 itemMeta（背包每次从参数卡重建，durabilityLeft 必须落持久层） */
function setItemDurLeft(s: FieldSurvivalState, name: string, v: number): void {
  const cur = (s.itemMeta || {})[name] || ({} as Partial<ItemMeta>);
  s.itemMeta = { ...(s.itemMeta || {}), [name]: { ...cur, durabilityLeft: v } as ItemMeta };
}
/** ★ game.md 背包被动加成：bag 中 attribute_type ∈ Defense/Attack/Life/Blue 的物品按 attribute_value 累加 */
function bagAttributeBonus(s: FieldSurvivalState): Record<string, number> {
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const bonus: Record<string, number> = { Defense: 0, Attack: 0, Life: 0, Blue: 0 };
  bag.forEach((it) => {
    const v = Math.round(num(it.attribute_value, 0));
    if (v !== 0 && (ITEM_ATTR_TYPES as readonly string[]).indexOf(it.attribute_type || "") >= 0) bonus[it.attribute_type as string] += v;
  });
  return bonus;
}
/* ============================================================================
   ★ game.md 等级系统（满血满蓝公式 / 经验阈值 / 升级 / 角色卡同步）
   ----------------------------------------------------------------------------
   满血HP = 100 + 等级*10 + 道具血量加成 + 技能永久血量加成
   满蓝MP = 100 + 等级*10 + 道具蓝量加成 + 技能永久蓝量加成
   攻击   = 10  + 等级*10 + 道具攻击加成 + 技能永久攻击加成
   防御   = 1   + 等级*10 + 道具防御加成 + 技能永久防御加成
   升级   = exp ≥ 当前level*100 → level+1 / 扣阈值保留溢出 / 阈值 = 新level*100 / 重算满血满蓝
   ========================================================================== */
const STAT_BASE = { hp: 100, mp: 100, atk: 10, def: 1 };
const STAT_PER_LEVEL = 10;                 // 每级四维成长
const PLAYER_ATTR_KEYS = ["Life", "Blue", "Attack", "Defense"] as const;
type PlayerAttrKey = (typeof PLAYER_ATTR_KEYS)[number];

/** 技能永久加成点数：skillMeta[技能].perm_{Life|Blue|Attack|Defense} 或参数卡 perm_bonus / permanent_attributes */
function permAttributeBonus(s: FieldSurvivalState): Record<string, number> {
  const out: Record<string, number> = { Life: 0, Blue: 0, Attack: 0, Defense: 0 };
  const card = (s.playerCard || {}) as Record<string, any>;
  const add = (k: string, v: any): void => {
    if ((PLAYER_ATTR_KEYS as readonly string[]).indexOf(k) >= 0) out[k] += Math.round(num(v, 0));
  };
  ["permanent_attributes", "perm_bonus", "perm_attr", "attribute_bonus"].forEach((key) => {
    const m = card[key];
    if (m && typeof m === "object") Object.keys(m).forEach((k) => add(k, (m as any)[k]));
  });
  const meta = (s.skillMeta || {}) as Record<string, any>;
  Object.keys(meta).forEach((k) => {
    const m = meta[k];
    if (!m || typeof m !== "object") return;
    PLAYER_ATTR_KEYS.forEach((ak) => {
      add(ak, m[`perm_${ak}`]);
      if (m.permanent && typeof m.permanent === "object") add(ak, m.permanent[ak]);
    });
  });
  return out;
}

/** 满血 / 满蓝 / 攻击 / 防御（公式值，不含当前 hp/mp） */
function playerMaxStats(s: FieldSurvivalState, level?: number): { maxHp: number; maxMp: number; atk: number; def: number } {
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num(level, num(me?.level, 1))));
  const bag = bagAttributeBonus(s);
  const perm = permAttributeBonus(s);
  const sum = (k: PlayerAttrKey): number => Math.round(num(bag[k], 0) + num(perm[k], 0));
  return {
    maxHp: Math.max(1, STAT_BASE.hp + lv * STAT_PER_LEVEL + sum("Life")),
    maxMp: Math.max(0, STAT_BASE.mp + lv * STAT_PER_LEVEL + sum("Blue")),
    atk: Math.max(1, STAT_BASE.atk + lv * STAT_PER_LEVEL + sum("Attack")),
    def: Math.max(0, STAT_BASE.def + lv * STAT_PER_LEVEL + sum("Defense")),
  };
}

/** 升级阈值：next_level_exp = 当前 level * 100 */
function playerNextExp(level: number): number {
  return Math.max(1, Math.round(num(level, 1))) * 100;
}

/** 刷新玩家实体的经验显示字段（HUD：EXP me.exp/me.expToNext） */
function refreshPlayerExpFields(s: FieldSurvivalState): void {
  const me = playerEntity(s);
  if (!me) return;
  const card = (s.playerCard || {}) as Record<string, any>;
  const lv = Math.max(1, Math.round(num(me.level, 1)));
  const exp = Math.max(0, Math.round(num(s.exp, num(card.exp, 0))));
  s.exp = exp;
  me.exp = exp;
  me.expToNext = playerNextExp(lv);
}

/** 等级称号：优先读「等级-称号对照表」，无对应等级 → 空字符串；无对照表 → 返回 null（保留原称号） */
const LEVEL_DESC_MAP_KEYS = ["level_desc_map", "level_titles", "level_title_map", "level_desc_table", "等级称号表"];
function resolveLevelDesc(card: Record<string, any>, level: number): string | null {
  for (const key of LEVEL_DESC_MAP_KEYS) {
    const m = card?.[key];
    if (m && typeof m === "object") {
      const v = (m as any)[String(level)] ?? (m as any)[level];
      return v == null ? "" : String(v);
    }
  }
  return null;
}

/** 等级/经验/HP/MP 同步到「动态角色卡」（变化才回写，避免每帧 writeback） */
function syncPlayerCardStats(s: FieldSurvivalState, patch?: Record<string, any>): void {
  const me = playerEntity(s);
  if (!me) return;
  const lv = Math.max(1, Math.round(num(me.level, 1)));
  const exp = Math.max(0, Math.round(num(me.exp, num(s.exp, 0))));
  const next = playerNextExp(lv);
  const hp = Math.round(num(me.hp, 0));
  const maxHp = Math.round(num(me.maxHp, 0));
  const mp = Math.round(num(me.mp, 0));
  const maxMp = Math.round(num(me.maxMp, 0));
  const extra = patch || {};
  const sig = [lv, exp, next, hp, maxHp, mp, maxMp, JSON.stringify(extra)].join("|");
  if ((me as any)._cardStatSig === sig) return;
  (me as any)._cardStatSig = sig;
  patchCard(s, { level: lv, exp, next_level_exp: next, hp, maxHp, mp, maxMp, ...extra });
}

/** 升级判定：exp ≥ level*100 → 升级（支持连续多级），溢出经验保留，重算满血满蓝 + 写称号 */
function checkPlayerLevelUp(s: FieldSurvivalState): number {
  const me = playerEntity(s);
  if (!me) return 0;
  let lv = Math.max(1, Math.round(num(me.level, 1)));
  let exp = Math.max(0, Math.round(num(s.exp, 0)));
  let ups = 0;
  while (exp >= playerNextExp(lv)) {
    exp -= playerNextExp(lv);   // ② 扣除「升级前」阈值（③ 下一轮用新 level*100）
    lv += 1;                    // ① 等级 +1
    ups += 1;
  }
  if (!ups) { refreshPlayerExpFields(s); return 0; }
  me.level = lv;
  s.exp = exp;
  applyBagAttributes(s, { full: true });        // ⑤ 按满血满蓝公式重算 hp/mp
  const card = (s.playerCard || {}) as Record<string, any>;
  const desc = resolveLevelDesc(card, lv);      // ④ 等级称号
  syncPlayerCardStats(s, desc == null ? {} : { level_desc: desc });
  floater(s, `Lv.${lv} ↑`, me.x, me.y - 2);
  pushEvent(s, `升级到 Lv.${lv}（经验 ${exp}/${playerNextExp(lv)}，HP/MP 已按公式补满）`);
  return ups;
}

/** 玩家获得经验：累加 → 升级判定 → 角色卡同步（模糊描述不加经验，由 AI 层写 other） */
function gainPlayerExp(s: FieldSurvivalState, amount: number): void {
  const gain = Math.round(num(amount, 0));
  if (gain <= 0) return;
  s.exp = Math.max(0, Math.round(num(s.exp, 0)) + gain);
  checkPlayerLevelUp(s);
  syncPlayerCardStats(s);
}

/** 满血满蓝恢复（game.md 5：睡觉/住宿/药剂/恢复技能/剧情治愈 → 直接补满，描述写 other） */
function restorePlayerFull(s: FieldSurvivalState, reason: string): void {
  const me = playerEntity(s);
  if (!me) return;
  applyBagAttributes(s, { full: true });
  const card = (s.playerCard || {}) as Record<string, any>;
  const other = (Array.isArray(card.other) ? card.other.map((x: any) => String(x)) : []).slice(-20);
  const note = `${reason}：🎉 恭喜您已恢复到最佳状态（HP ${Math.round(me.hp)}/${Math.round(me.maxHp)}，MP ${Math.round(num(me.mp, 0))}/${Math.round(num(me.maxMp, 0))}）`;
  other.push(note);
  syncPlayerCardStats(s, { other });
  floater(s, "满血满蓝", me.x, me.y - 2);
  pushEvent(s, note);
}

/** 开局：等级/经验取「动态角色卡」，四维按公式重算，当前 hp/mp 取卡面值并夹进上限 */
function initPlayerFromCard(s: FieldSurvivalState, playerRole: any): void {
  const me = playerEntity(s);
  if (!me) return;
  const card = ((s.playerCard && Object.keys(s.playerCard).length)
    ? (s.playerCard as Record<string, any>)
    : ((playerRole?.parameterCardJson || playerRole?.parameter_card_json || {}) as Record<string, any>)) || {};
  if (!s.playerCard || !Object.keys(s.playerCard).length) s.playerCard = { ...card };
  me.level = Math.max(1, Math.round(num(card.level, num(playerRole?.initial_level, num(me.level, 1)))));
  s.exp = Math.max(0, Math.round(num(card.exp, num(s.exp, 0))));
  const st = playerMaxStats(s, me.level);
  me.maxHp = st.maxHp;
  me.maxMp = st.maxMp;
  me.atk = st.atk;
  me.def = st.def;
  // ★ 2026-12-11 满血复活：卡面 hp<=0（死亡存档/异常卡）不夹取为 0 血开局，置满血
  const cardHp = num(card.hp, st.maxHp);
  me.hp = cardHp <= 0 ? st.maxHp : clamp(cardHp, 0, st.maxHp);
  const cardMp = num(card.mp, NaN);
  me.mp = clamp(Number.isFinite(cardMp) ? cardMp : st.maxMp, 0, st.maxMp);
  refreshPlayerExpFields(s);
  syncPlayerCardStats(s);
}

/** 被动加成落到玩家实体（四维按 game.md 公式重算；full=true 时补满血满蓝） */
function applyBagAttributes(s: FieldSurvivalState, opts?: { full?: boolean }): void {
  const me = playerEntity(s);
  if (!me) return;
  const st = playerMaxStats(s);
  me.maxHp = st.maxHp;
  me.maxMp = st.maxMp;
  me.atk = st.atk;
  me.def = st.def;
  if (opts?.full) {
    me.hp = me.maxHp;
    me.mp = st.maxMp;
  } else {
    me.hp = clamp(num(me.hp, st.maxHp), 0, me.maxHp);
    me.mp = clamp(num(me.mp, st.maxMp), 0, st.maxMp);
  }
  refreshPlayerExpFields(s);
}
/**
 * ★ game.md 背包物品使用（HUD 物品栏 / 背包面板共用）：
 *   heal → 治疗环 + 回血；buff → 护盾环；atk/attribute → 普攻效果（近战冲斩 / 远程火球）
 *   无专属特效的统一走「角色小跳 + 飘字」（actionBobMs + floater）
 *   durability：-1 永久；>0 每用一次 -1，用完损毁 1 个；attribute 使用不消耗
 */
/** 把物品合并进玩家背包（参数卡 items 链），返回合并后的数量。
 *  ★ 野怪击杀奖励：开箱产出的物资（含暗核）必须真的进背包，否则玩家点不到「使用」。 */
/* ============================================================
   ★ 2026-12-02 NPC 交易系统（B）：买 / 卖 / 双向赠送（AI 可拒绝）
   ------------------------------------------------------------
   - 钱包：有 npcCard 的角色用 card.money（队友击杀分成已写入）；
     无卡片的中立 NPC 懒建 (s as any).npcWallets[id]（随 sys_state 持久化）
   - 口袋：card.bag / wallet.bag（{name,count,price}）
   - 货单：从 s.shopGoods 按 npcId 哈希确定性取 4 件（同一 NPC 每次看到的货一样）
   - 赠送走 LLM 判定（task-speaker-agent），拒绝则物品退回；LLM 失败默认接受
   ============================================================ */

interface TradeBagItem { name: string; count: number; price: number }
interface TradeWallet { money: number; bag: TradeBagItem[] }

/** 取（或懒建）某 NPC 的交易钱包 */
function tradeWallet(s: FieldSurvivalState, npcId: string): TradeWallet {
  const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
  if (card) {
    if (!Array.isArray((card as any).bag)) (card as any).bag = [];
    if (num((card as any).money, -1) < 0) (card as any).money = 30 + Math.round(rnd(0, 50));
    return { money: Math.round(num((card as any).money, 0)), bag: (card as any).bag as TradeBagItem[] };
  }
  const wallets = ((s as any).npcWallets = (s as any).npcWallets || {}) as Record<string, TradeWallet>;
  if (!wallets[npcId]) wallets[npcId] = { money: 30 + Math.round(rnd(0, 50)), bag: [] };
  return wallets[npcId];
}

/** npcId → 确定性哈希（同一 NPC 稳定取同一批货） */
function tradeHash(npcId: string): number {
  let h = 0;
  for (let i = 0; i < npcId.length; i++) h = (h * 31 + npcId.charCodeAt(i)) >>> 0;
  return h;
}

/** NPC 的货架：从商城货源按哈希取 4 件（价格即商城价） */
function tradeGoodsFor(s: FieldSurvivalState, npcId: string): TradeBagItem[] {
  const goods = s.shopGoods || [];
  if (!goods.length) return [];
  const h = tradeHash(npcId);
  const out: TradeBagItem[] = [];
  const used = new Set<number>();
  for (let i = 0; out.length < Math.min(4, goods.length) && i < goods.length * 2; i++) {
    const idx = (h + i * 7 + i * i) % goods.length;
    if (used.has(idx)) continue;
    used.add(idx);
    const g = goods[idx] as any;
    out.push({ name: String(g.name || g).slice(0, 20), count: 1, price: Math.max(1, Math.round(num(g.price, 20))) });
  }
  return out;
}

/** 玩家队伍背包里扣一件（有则 true） */
function takePlayerItem(s: FieldSurvivalState, name: string): boolean {
  const items = s.items || [];
  const it = items.find((x) => sameName(String(x?.name || ""), name) && (Number(x?.count) || 0) > 0);
  if (!it) return false;
  it.count = (Number(it.count) || 0) - 1;
  s.items = items.filter((x) => (Number(x?.count) || 0) > 0);
  // 同步扣玩家角色卡背包（bagMeta 口径与 addBagItemToCard 对齐）
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const ex = bag.find((x) => sameName(x.name, name));
  if (ex) {
    ex.count -= 1;
    patchCard(s, { items: serializeBag(bag.filter((x) => x.count > 0), card.items) });
    applyBagAttributes(s);
  }
  return true;
}

/** 玩家背包里有没有某物品 */
function playerHasItem(s: FieldSurvivalState, name: string): boolean {
  return (s.items || []).some((x) => sameName(String(x?.name || ""), name) && (Number(x?.count) || 0) > 0);
}

/** 往交易钱包口袋里放物品 */
function walletAddItem(w: TradeWallet, name: string, price: number): void {
  const ex = w.bag.find((x) => sameName(x.name, name));
  if (ex) { ex.count += 1; if (price > 0) ex.price = price; }
  else w.bag.push({ name: name.slice(0, 20), count: 1, price });
}

/** 从交易钱包口袋里扣一件 */
function walletTakeItem(w: TradeWallet, name: string): boolean {
  const ex = w.bag.find((x) => sameName(x.name, name) && x.count > 0);
  if (!ex) return false;
  ex.count -= 1;
  w.bag = w.bag.filter((x) => x.count > 0);
  return true;
}

/** 走 LLM 的赠送判定（accept/line，或 NPC 挑礼 item/line）。失败返回 null（调用方兜底） */
async function tradeGiftJudge(
  context: any,
  npcName: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<{ accept: boolean; item?: string; line?: string } | null> {
  try {
    if (!context?.tsApi?.agent) return null;
    const result = await pluginAgentRun(context as any, "task-speaker-agent", {
      npcName,
      systemPrompt,
      userPrompt,
    });
    const out = (result as any)?.output;
    let raw = typeof out === "string" ? out : typeof out?.text === "string" ? out.text : JSON.stringify(out || "");
    raw = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const obj = JSON.parse(m[0]);
    return {
      accept: obj.accept === true,
      item: typeof obj.item === "string" ? obj.item : undefined,
      line: typeof obj.line === "string" ? obj.line.slice(0, 60) : undefined,
    };
  } catch {
    return null;
  }
}

function addBagItemToCard(s: FieldSurvivalState, name: string, count = 1): number {  const nm = str(name).trim().slice(0, 20);
  const n = Math.max(1, Math.round(num(count, 1)));
  if (!nm) return 0;
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const exist = bag.find((x) => sameName(x.name, nm));
  if (exist) exist.count += n;
  else bag.push({ name: nm, count: n, kind: guessKind(nm), heal: 0, mp: 0 } as BagItem);
  patchCard(s, { items: serializeBag(bag, card.items) });   // patchCard 内会重建 s.items
  applyBagAttributes(s);
  // ★ 任务板：采集类任务进度（记累计获得，用掉不影响已完成的进度）
  noteQuestGather(s, nm, n);
  return exist ? exist.count : n;
}

/* ============================================================
   ★ 任务板系统（quests）
   ------------------------------------------------------------
   定义来源：pluginData["quest_defs"]（CLI 上传） / sys_quest_pool（宿主·事件）
             / sys_quest_generate（AI 生成）
   进度来源：damage() 击杀 · addBagItemToCard 入包 · sys_chat 对话 · sys_quest_arrive 到达
   状态机：active → done（目标达成，待交）→ turned（已领奖）｜active → failed（护送货物被打掉）
   ============================================================ */
function cleanTitle(v: unknown): string { return str(v).trim().slice(0, QUEST_TITLE_MAX); }

/** ★ 任务数据里的地图名归一：slug（mulberryTown）→ 运行时关卡显示名（Mulberry Town）
 *  · quests.json / AI 产出常写文件名 slug，而 s.levelName 用的是显示名（"Mulberry Town"），
 *    不归一会让所有带 map 的任务全被判成「别处发布」、arrive 校验永远不通过。 */
/** ★ key 必须写成**真实地图文件名**的 camelCase（maps/mulberryDungeon1.json）：
 *  反查表会把它直接当关卡 key 透给前端 switchLevel，全小写会 loadLevelByName 找不到文件。 */
const QUEST_MAP_SLUGS: Record<string, string> = {
  mulberryTown: "Mulberry Town",
  mulberryForest: "Mulberry Forest",
  mulberryGraveyard: "Mulberry Graveyard",
  mulberryDungeon: "Mulberry Dungeon",
  /** ★ 故意与上一行同值：老存档把 mulberryDungeon1 归一成了 "Mulberry Dungeon"（层号丢失），
   *  反查表按「同显示名取最长 slug」就能还原成 mulberryDungeon1（真实地图文件）。改这里会破坏自愈。 */
  mulberryDungeon1: "Mulberry Dungeon",
  mulberryDungeon2: "Mulberry Dungeon 2",
  mulberryDungeon3: "Mulberry Dungeon 3",
  mulberryDungeon4: "Mulberry Dungeon 4",
  mulberryDungeon5: "Mulberry Dungeon 5",
  forestDungeon: "Forest Dungeon",
  forestDungeon1: "Forest Dungeon 1",
  forestDungeon2: "Forest Dungeon 2",
  forestDungeon3: "Forest Dungeon 3",
  forestDungeon4: "Forest Dungeon 4",
  forestDungeon5: "Forest Dungeon 5",
  lichLair: "Lich Lair",
  lootGoblinLair: "Loot Goblin Lair",
  kingdom: "Kingdom",
};
/** slug 查找索引（大小写 / 空格 / 下划线 / 连字符都不敏感） */
const QUEST_MAP_SLUG_INDEX: Record<string, string> = (() => {
  const idx: Record<string, string> = {};
  for (const [slug, disp] of Object.entries(QUEST_MAP_SLUGS)) idx[slug.toLowerCase()] = disp;
  return idx;
})();
/** 紧凑写法 → 真实 camelCase key（"mulberrydungeon1" → "mulberryDungeon1"） */
const QUEST_MAP_COMPACT: Record<string, string> = (() => {
  const idx: Record<string, string> = {};
  for (const slug of Object.keys(QUEST_MAP_SLUGS)) idx[slug.toLowerCase().replace(/[\s_-]/g, "")] = slug;
  return idx;
})();
function normQuestMap(v: unknown): string {
  const s = str(v).trim();
  if (!s) return "";
  const hit = QUEST_MAP_SLUG_INDEX[s.toLowerCase().replace(/[\s_-]/g, "")];
  return hit || s;
}

/** ★ 归一显示名 → 关卡 key 反查表（修历史存档污染）
 *  老版本持久化 questBoard 时只存了归一后的 map（"Mulberry Dungeon"），新版本恢复时
 *  （见 restoreQuestBoard）会把它当成 raw 再归一次，于是 mapRaw 被写成显示名，
 *  跨图寻路拿这个非关卡 key 去 switchLevel → loadLevelByName 找不到文件 → 静默失败
 *  （表现：点了寻路，玩家原地不动、任务一直挂着）。
 *  · 同一显示名对应多个 slug（mulberrydungeon / mulberrydungeon1 都是 "Mulberry Dungeon"）
 *    时取**更长的**那个 —— 带层号的才是真实关卡文件（maps/mulberryDungeon1.json）。 */
const QUEST_MAP_KEY_REV: Record<string, string> = (() => {
  const rev: Record<string, string> = {};
  for (const [slug, disp] of Object.entries(QUEST_MAP_SLUGS)) {
    const k = disp.trim().toLowerCase();
    const prev = rev[k];
    if (!prev || slug.length > prev.length) rev[k] = slug;
  }
  return rev;
})();

/** 任务里的原始地图写法 → 关卡 key（camelCase 原样保留，如 "mulberryDungeon1"）
 *  · 已是 slug → 原样返回（新数据走这条）
 *  · 是归一名 / 中文显示名（老存档）→ 反查回 slug
 *  · 完全陌生 → 原样返回（前端还有一层按 mapFiles 的兜底解析） */
function rawQuestMapKey(v: unknown): string {
  const s = str(v).trim();
  if (!s) return "";
  const rev = QUEST_MAP_KEY_REV[s.toLowerCase()];
  if (rev) return rev;                        // 显示名（含老存档污染）→ 真实关卡 key
  const compact = QUEST_MAP_COMPACT[s.toLowerCase().replace(/[\s_-]/g, "")];
  if (compact) return compact;                // 大小写 / 分隔符变体 → 真实 key
  return s;                                   // 已是 key 或未知写法 → 原样
}

/** 任意地图写法 → 可比较的紧凑 key（"Mulberry Town" / "mulberryTown" 等价）。
 *  仅用于**判定是否同一张图**，不要拿它去切图（切图要原始 camelCase key）。 */
function questMapKey(v: unknown): string {
  const s = str(v).trim();
  if (!s) return "";
  const rev = QUEST_MAP_KEY_REV[s.toLowerCase()];
  const base = (rev || s).toLowerCase();
  const compact = base.replace(/[^0-9a-z]/g, "");
  // ⚠️ 纯中文 / 纯符号名（"桑镇"）紧凑化后是空串 —— 必须退回原文，
  //    否则「桑镇」和「桑林」都会变成 ""，被误判成同一张图（到达校验直接放行）。
  return compact || base;
}

function questList(s: FieldSurvivalState): QuestDef[] {
  return Array.isArray(s.questBoard) ? s.questBoard.filter((q) => q && str(q.id)) : [];
}
function questById(s: FieldSurvivalState, id: string): QuestDef | null {
  const k = str(id).trim();
  return questList(s).find((q) => String(q.id) === k) || null;
}
function ensureProg(s: FieldSurvivalState, id: string): QuestProgress {
  if (!s.quests || typeof s.quests !== "object") s.quests = {};
  const k = String(id);
  if (!s.quests[k]) s.quests[k] = { id: k, status: "active" };
  return s.quests[k];
}

/** 目标需求数量（缺省 1） */
function objNeed(o: QuestObjective): number {
  const c = Math.round(num(o.count, 1));
  return c > 0 ? c : 1;
}
/** 目标已有数量（按 objective 的 target 记 key，包含匹配在累加侧处理） */
function objHave(o: QuestObjective, p: QuestProgress): number {
  if (o.kind === "kill") return num((p.kill || {})[str(o.target)], 0);
  if (o.kind === "gather") return num((p.gather || {})[str(o.target)], 0);
  if (o.kind === "talk") return num((p.talked || {})[str(o.uid || o.target)], 0);
  if (o.kind === "arrive" || o.kind === "explore") return p.arrived ? 1 : 0;
  return 0;
}
function objectivesMet(def: QuestDef, p: QuestProgress): boolean {
  const objs = Array.isArray(def.objectives) ? def.objectives : [];
  if (!objs.length) return false;
  return objs.every((o) => objHave(o, p) >= objNeed(o));
}

/** 目标达成 → status 转 done（只做一次，用于弹「可交任务」提示） */
function refreshQuestStatus(s: FieldSurvivalState, def: QuestDef): void {
  const p = (s.quests || {})[String(def.id)];
  if (!p || p.status !== "active") return;
  if (!objectivesMet(def, p)) return;
  p.status = "done";
  s.questNotice = `「${def.title}」已完成，回任务板交任务`;
  pushEvent(s, `任务完成：${def.title}`);
}

/** ★ 进度钩子①：击杀野怪（名字包含匹配，"尸傀王" 也算 "尸傀"） */
function noteQuestKill(s: FieldSurvivalState, mobName: string): void {
  const nm = str(mobName).trim();
  if (!nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "kill") continue;
      const t = str(o.target).trim();
      if (!t) continue;
      if (nm === t || nm.includes(t) || t.includes(nm)) {
        if (!p.kill) p.kill = {};
        p.kill[t] = num(p.kill[t], 0) + 1;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}

/** ★ 通用关键字 → 采集类型兜底（与前端 questGatherMap.classifyTargetKind 同规则；
 *   只按字面关键字归类，不含任何故事物名 / 区名）。归类不出返回 null。 */
function classifyGatherKind(name: string): "herb" | "wood" | "fish" | "ore" | null {
  const t = str(name).trim();
  if (/鱼|钓|渔/.test(t)) return "fish";
  if (/木|柴|树|林/.test(t)) return "wood";
  if (/矿|铁|石|铜|银|金/.test(t)) return "ore";
  if (/药|草|参|芝/.test(t)) return "herb";
  return null;
}

/** ★ 物品名是否满足采集目标（精确/双向 includes → 旧别名表展开 → 通用类型兜底）。
 *  · "夜行尸傀" 命中 "尸傀" → includes 就够
 *  · "松木" 命中 "木材" → 走 QUEST_GATHER_ALIAS
 *  · "止血草药" 命中 "药草" → 类型兜底：同属 herb 即视为同类采集物
 */
function questGatherMatch(itemName: string, target: string): boolean {
  const nm = str(itemName).trim();
  const t = str(target).trim();
  if (!nm || !t) return false;
  if (nm === t || nm.includes(t) || t.includes(nm)) return true;
  const alias = QUEST_GATHER_ALIAS[t];
  if (alias) {
    for (const a of alias) {
      if (!a) continue;
      if (nm === a || nm.includes(a) || a.includes(nm)) return true;
    }
  }
  const kT = classifyGatherKind(t);
  const kN = classifyGatherKind(nm);
  if (kT && kT === kN) return true;
  return false;
}

/** ★ 进度钩子②：物品入包（记累计获得，用掉不影响） */
function noteQuestGather(s: FieldSurvivalState, itemName: string, count = 1): void {
  const nm = str(itemName).trim();
  const n = Math.max(1, Math.round(num(count, 1)));
  if (!nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "gather") continue;
      const t = str(o.target).trim();
      if (!t) continue;
      if (questGatherMatch(nm, t)) {
        if (!p.gather) p.gather = {};
        p.gather[t] = num(p.gather[t], 0) + n;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}

/** ★ 进度钩子③：与目标 NPC 对话过（sys_chat 命中 uid 或名字） */
function noteQuestTalk(s: FieldSurvivalState, uid: string, npcName: string): void {
  const u = str(uid).trim();
  const nm = str(npcName).trim();
  if (!u && !nm) return;
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    let hit = false;
    for (const o of def.objectives || []) {
      if (o.kind !== "talk") continue;
      const key = str(o.uid || o.target).trim();
      if (!key) continue;
      if ((u && key === u) || (nm && (key === nm || nm.includes(key) || key.includes(nm)))) {
        if (!p.talked) p.talked = {};
        p.talked[key] = num(p.talked[key], 0) + 1;
        hit = true;
      }
    }
    if (hit) refreshQuestStatus(s, def);
  }
}

/** ★ 进度钩子④（每 tick）：非 confirm 的 arrive/explore 目标走到即完成；护送货物跟随玩家 */
function syncQuestArriveAuto(s: FieldSurvivalState): void {
  const me = playerEntity(s);
  if (!me) return;
  const lv = str(s.levelName);
  for (const def of questList(s)) {
    const p = (s.quests || {})[String(def.id)];
    if (!p) continue;
    // 护送货物：跟随玩家（不依赖队伍/组队逻辑，自持一段跟随）
    if (p.status === "active" && p.cargoId) {
      const cargo = (s.entities || []).find((e) => String(e.id) === String(p.cargoId));
      if (cargo && cargo.alive !== false) {
        const d = dist(cargo, me);
        // ★ 直接位移跟随（不依赖 step() 的速度积分，避免货物被其它 AI 分支抢走控制权）
        if (d > 2.2) {
          if (d > QUEST_CARGO_SNAP_M) {
            // ★ 离得太远 = 切图/传送后它还带着旧图坐标（或玩家刚跨图）→ 直接贴回身边。
            //   靠 3.2m/s 的跟随要追十几秒，玩家会以为「货物跟丢了」（2026-10-18 实测 38m）。
            const ang = rnd(0, Math.PI * 2);
            (cargo as Entity).x = me.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M;
            (cargo as Entity).y = me.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M;
          } else {
            const stepLen = Math.min(d - 2.0, 0.32);   // 每 tick 上限 ≈ 3.2 m/s
            const ux = (me.x - cargo.x) / (d || 1);
            const uy = (me.y - cargo.y) / (d || 1);
            (cargo as Entity).x += ux * stepLen;
            (cargo as Entity).y += uy * stepLen;
            (cargo as Entity).facing = ux > 0 ? 0 : 180;
          }
        }
        (cargo as Entity).vx = 0;
        (cargo as Entity).vy = 0;
        // 货物地图名始终跟玩家当前图一致（跨图后 handleLevelChange 若没跑到也不会误判丢失）
        if (String((cargo as any).mapName) !== lv) (cargo as any).mapName = lv;
      }
    }
    if (p.status !== "active") continue;
    // ★ 2026-12-12 车队段内免疫：段关卡里 arrive/explore 一律按「当前路段的路标」完成，
    //   绝不用别的图的 map/坐标判定——历史委托数据（带 map=Mulberry Town 之类）在段内
    //   永远走不到那个图，导致 syncQuestArriveAuto 永不置 arrived、点「到达」永远失败。
    if (isConvoySegLevel(lv)) continue;
    for (const o of def.objectives || []) {
      if (o.kind !== "arrive" && o.kind !== "explore") continue;
      if (o.confirm === true) continue;      // 要点按钮的交给 sys_quest_arrive
      if (str(o.map) && questMapKey(str(o.map)) !== questMapKey(lv)) continue;
      if (o.x === undefined || o.y === undefined) continue;
      const r = Math.max(0.5, num(o.radius, QUEST_ARRIVE_DEFAULT_R));
      if (dist(me, { x: num(o.x, 0), y: num(o.y, 0) }) <= r) {
        p.arrived = true;
        refreshQuestStatus(s, def);
      }
    }
  }
}

/** ★ 进度钩子⑤（每 tick）：限时任务（timeLimitTicks）超时 → 判失败
 *  · 只对 status=active 的任务计时（acceptedTick 在接取时写入）
 *  · 超时后 status=failed + failReason=timeout，玩家可在任务板放弃后重接
 *  · 1 tick = 100ms（与 state.tick 递增节奏一致） */
function checkQuestTimeouts(s: FieldSurvivalState): void {
  const now = Math.round(num(s.tick, 0));
  for (const def of questList(s)) {
    const tl = Math.round(num(def.timeLimitTicks, 0));
    if (!(tl > 0)) continue;
    const p = (s.quests || {})[String(def.id)];
    if (!p || p.status !== "active") continue;
    const at = Math.round(num(p.acceptedTick, now));
    if (now - at < tl) continue;
    p.status = "failed";
    p.failReason = "timeout";
    p.cargoId = "";
    removeQuestCargo(s, p);
    // ★ 链任务超时 → 走链的失败分支（onFail），而不是普通委托的「超时失败」
    const fromTag = str((def as any).from);
    if (fromTag.startsWith("chain:")) {
      const parts = fromTag.split(":");           // chain:<chainId>:<nodeId>
      const cdef = chainById(s, parts[1] || "");
      const nid = parts[2] || "";
      if (cdef && nid) {
        const cst = chainStateOf(s, cdef);
        const cnst = cst.nodes[nid];
        if (cnst && cnst.status === "active") {
          chainFailNode(s, cdef, nid, "timeout");
          buildChainView(s);
          continue;
        }
      }
    }
    s.questNotice = `任务超时失败：${def.title}（限时 ${(tl / 10).toFixed(0)} 秒）`;
    pushEvent(s, `任务超时失败：${def.title}`);
  }
}

/** ★ 车队段关卡判定：convoySeg0 / convoySeg1 / convoySeg-1 …（含 #1/#2/#3 变体）
 *  段内任务口径（2026-12-12 任务栏.md）：目标一律在玩家当前路段当场生成，
 *  委托数据里带的 map/x/y（历史数据的跨图坐标）一律忽略。 */
function isConvoySegLevel(lv: string): boolean {
  return /^convoySeg/i.test(String(lv || ""));
}

/** 判定玩家当前是否满足某个 arrive/explore 目标（点「到达」时校验） */
function questArriveOk(s: FieldSurvivalState, def: QuestDef): { ok: boolean; msg: string } {
  const me = playerEntity(s);
  if (!me) return { ok: false, msg: "玩家不存在" };
  const lv = str(s.levelName);
  // ★ 2026-10-18：纯 gather 任务没有 arrive 目标 → 永不 atDest（之前循环跑空就 ok:true，误弹「到达」）
  const hasArrive = (def.objectives || []).some((o) => o.kind === "arrive" || o.kind === "explore");
  if (!hasArrive) return { ok: false, msg: "无 arrive 目标" };
  // ★ 2026-12-12 车队段内免疫（跳图文案/到达失败的根因）：段关卡里目的地=当前路段的路标，
  //   距离由前端 checkSegmentQuestArrive（≤3m）判定后才发 sys_quest_arrive。
  //   这里若还按 o.map 校验 → 历史委托的 map=Mulberry Town 在 convoySeg1 永远「还没到」。
  if (isConvoySegLevel(lv)) return { ok: true, msg: "" };
  for (const o of def.objectives || []) {
    if (o.kind !== "arrive" && o.kind !== "explore") continue;
    const r = Math.max(0.5, num(o.radius, QUEST_ARRIVE_DEFAULT_R));
    if (str(o.map) && questMapKey(str(o.map)) !== questMapKey(lv)) return { ok: false, msg: `还没到 ${o.map}` };
    if (o.x === undefined || o.y === undefined) return { ok: true, msg: "" };
    const d = dist(me, { x: num(o.x, 0), y: num(o.y, 0) });
    if (d > r) return { ok: false, msg: `还差 ${d.toFixed(1)} 米到目的地` };
  }
  return { ok: true, msg: "" };
}

/** 接取护送任务：在玩家身边生成货物实体 */
function spawnQuestCargo(s: FieldSurvivalState, def: QuestDef, p: QuestProgress): void {
  const me = playerEntity(s);
  if (!me) return;
  const cfg = (def.cargo || {}) as { name?: string; hp?: number; gid?: number };
  const hp = Math.max(1, Math.round(num(cfg.hp, 50)));
  const id = QUEST_CARGO_PREFIX + String(def.id);
  // ★ 先把场上同 id 的残留（含死亡淡出中的尸体 / 上一具被打掉的壳）清掉再生成，
  //   否则 `some(e => e.id === id)` 早退会让「找回货物」复活的是一具死尸。
  for (let i = (s.entities || []).length - 1; i >= 0; i--) {
    if (String((s.entities || [])[i].id) === id) (s.entities as Entity[]).splice(i, 1);
  }
  p.cargoId = id;
  const ang = rnd(0, Math.PI * 2);
  const e = {
    id,
    name: str(cfg.name).trim().slice(0, 12) || "货物",
    side: "ally",
    x: me.x + Math.cos(ang) * 1.2,
    y: me.y + Math.sin(ang) * 1.2,
    vx: 0, vy: 0,
    hp, maxHp: hp,
    mp: 0, maxMp: 0,
    exp: 0, expToNext: 0,
    level: Math.max(1, Math.round(num(def.level, 1))),
    atk: 0, def: 0, speed: 2.2,
    facing: 180, cooldown: 0, alive: true,
    homeX: me.x, homeY: me.y,
    camp: "friendly",
    entity_type: "QUEST_CARGO",
    gid: num(cfg.gid, 0) || undefined,
    _questCargo: String(def.id),
  } as unknown as Entity;
  (s.entities as Entity[]).push(e);
  p.cargoId = id;
}
function removeQuestCargo(s: FieldSurvivalState, p: QuestProgress): void {
  const id = str(p.cargoId);
  if (!id) return;
  const i = (s.entities || []).findIndex((e) => String(e.id) === id);
  if (i >= 0) s.entities.splice(i, 1);
  p.cargoId = "";
}

/** 把任意来源（AI / JSON / 参数卡）的任务对象收敛成合法 QuestDef；非法返回 null */
function normalizeQuestDef(raw: any, idx = 0): QuestDef | null {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id).trim() || `Q${String(idx + 1).padStart(2, "0")}`;
  const title = cleanTitle(raw.title || raw.name || id);
  if (!title) return null;

  // objectives
  const objectives: QuestObjective[] = [];
  const rawObjs = Array.isArray(raw.objectives) ? raw.objectives : [];
  for (const o of rawObjs) {
    if (!o || typeof o !== "object") continue;
    const kind = str((o as any).kind).trim();
    if (!QUEST_KIND_SET.has(kind)) continue;
    const obj: QuestObjective = { kind: kind as QuestObjective["kind"] };
    const t = str((o as any).target).trim();
    if (t) obj.target = t.slice(0, 20);
    const c = Math.round(num((o as any).count, 1));
    obj.count = c > 0 ? c : 1;
    const mRaw = str((o as any).map).trim();
    const m = normQuestMap(mRaw);
    if (m) obj.map = m;
    // ★ mapRaw 必须是**关卡 key**（maps/<key>.json），前端跨图寻路直接拿它切图。
    //   历史存档里 map 被归一过，这里反查回 slug；新数据（quests.json 原始 slug）原样保留。
    if (mRaw) obj.mapRaw = rawQuestMapKey(mRaw);
    if ((o as any).x !== undefined && (o as any).y !== undefined) {
      obj.x = num((o as any).x, 0); obj.y = num((o as any).y, 0);
    }
    if ((o as any).radius !== undefined) obj.radius = Math.max(0.5, num((o as any).radius, QUEST_ARRIVE_DEFAULT_R));
    if ((o as any).confirm === true) obj.confirm = true;
    const u = str((o as any).uid).trim();
    if (u) obj.uid = u;
    objectives.push(obj);
  }
  if (!objectives.length) {
    // 没有 objectives → 从 type/target/count 推断一条
    const t = str((raw as any).target).trim().slice(0, 20);
    const c = Math.max(1, Math.round(num((raw as any).count, 1)));
    if (t && c > 0) {
      const inferred: QuestObjective = { kind: "kill", target: t, count: c };
      objectives.push(inferred);
    }
  }

  // type：显式合法 > 从 objectives 推断 > 兜底
  let type = str((raw as any).type).trim();
  if (!QUEST_TYPE_SET.has(type)) {
    const first = objectives[0];
    if (first?.kind === "kill") type = "kill";
    else if (first?.kind === "gather") type = "gather";
    else if (first?.kind === "talk") type = "talk";
    else if (first?.kind === "arrive" || first?.kind === "explore") {
      type = (raw as any).cargo ? "escort" : (first.kind === "explore" ? "explore" : "deliver");
    } else type = "explore";
  }

  const def: QuestDef = {
    id,
    title,
    type: type as QuestDef["type"],
    giver: str((raw as any).giver).trim() || "任务板",
    objectives,
  };
  const map = normQuestMap((raw as any).map);
  if (map) def.map = map;
  const desc = str((raw as any).desc ?? (raw as any).description).trim();
  if (desc) def.desc = desc.slice(0, 200);
  const lv = Math.round(num((raw as any).level, 0));
  if (lv > 0) def.level = lv;
  if ((raw as any).repeat === true) def.repeat = true;
  const tl = Math.round(num((raw as any).timeLimitTicks, 0));
  if (tl > 0) def.timeLimitTicks = tl;
  const tim = str((raw as any).turnInMap).trim();
  if (tim) def.turnInMap = tim;
  if ((raw as any).cargo && typeof (raw as any).cargo === "object") {
    def.cargo = {
      name: str((raw as any).cargo.name).trim().slice(0, 12) || "货物",
      hp: Math.max(1, Math.round(num((raw as any).cargo.hp, 50))),
      gid: Math.round(num((raw as any).cargo.gid, 0)) || undefined,
    };
  }
  if (Array.isArray((raw as any).consume)) {
    const cs = (raw as any).consume
      .map((c: any) => ({ name: str(c?.name).trim().slice(0, 20), count: Math.max(1, Math.round(num(c?.count, 1))) }))
      .filter((c: any) => !!c.name);
    if (cs.length) def.consume = cs;
  }
  if ((raw as any).flags && typeof (raw as any).flags === "object") {
    const f = (raw as any).flags as Record<string, any>;
    const fl: { accept?: string; done?: string } = {};
    if (str(f.accept).trim()) fl.accept = str(f.accept).trim();
    if (str(f.done).trim()) fl.done = str(f.done).trim();
    if (fl.accept || fl.done) def.flags = fl;
  }
  const rw = (raw as any).reward;
  if (rw && typeof rw === "object") {
    const reward: QuestDef["reward"] = {};
    const exp = Math.round(num((rw as any).exp, 0));
    const money = Math.round(num((rw as any).money, 0));
    if (exp > 0) reward.exp = exp;
    if (money > 0) reward.money = money;
    const items = Array.isArray((rw as any).items)
      ? (rw as any).items
          .map((it: any) => ({ name: str(it?.name).trim().slice(0, 20), count: Math.max(1, Math.round(num(it?.count, 1))) }))
          .filter((it: any) => !!it.name)
      : [];
    if (items.length) reward.items = items;
    if (reward.exp || reward.money || reward.items) def.reward = reward;
  }
  const from = str((raw as any).from).trim();
  if (from) def.from = from;
  return def;
}

/** 写玩家 flag（与事件系统同源：t_plugin_session_data，key=player_flags） */
async function setPlayerFlag(ctx: PluginGameContext | undefined, key: string, value: unknown): Promise<void> {
  const api = ctx?.tsApi?.pluginData;
  if (!api?.get || !api?.set) return;
  const k = str(key).trim();
  if (!k) return;
  try {
    const cur = (await api.get("player_flags")) as Record<string, unknown> | null;
    const next = { ...((cur && typeof cur === "object" ? cur : {}) as Record<string, unknown>), [k]: value };
    await api.set("player_flags", next);
  } catch { /* 落库失败不阻断玩法 */ }
}

/** 从玩家背包扣物品（交任务消耗用） */
function removeBagItemFromCard(s: FieldSurvivalState, name: string, count = 1): number {
  const nm = str(name).trim();
  const n = Math.max(1, Math.round(num(count, 1)));
  if (!nm) return 0;
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const slot = bag.find((x) => sameName(x.name, nm));
  if (!slot) return 0;
  const take = Math.min(n, Math.max(0, Math.round(num(slot.count, 0))));
  slot.count -= take;
  const next = bag.filter((x) => Math.round(num(x.count, 0)) > 0);
  patchCard(s, { items: serializeBag(next, card.items) });
  applyBagAttributes(s);
  return take;
}

/** ★ 交付采集任务：按匹配规则（同 removeBagItemFromCard 的对账口径）从背包跨同类物品扣减。
 *  目标是上位词（药草/木材…）而背包里是具体产出物（止血草药/松木…）时，
 *  不再要求背包里存在与目标同名的格子。返回实际扣减数量。 */
function removeMatchedGatherFromCard(s: FieldSurvivalState, target: string, count = 1): number {
  const t = str(target).trim();
  let remaining = Math.max(1, Math.round(num(count, 1)));
  if (!t || remaining <= 0) return 0;
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  for (const slot of bag) {
    if (remaining <= 0) break;
    if (!questGatherMatch(slot.name, t)) continue;
    const take = Math.min(remaining, Math.max(0, Math.round(num(slot.count, 0))));
    if (take <= 0) continue;
    slot.count -= take;
    remaining -= take;
  }
  const next = bag.filter((x) => Math.round(num(x.count, 0)) > 0);
  patchCard(s, { items: serializeBag(next, card.items) });
  applyBagAttributes(s);
  return Math.max(0, Math.round(num(count, 1))) - remaining;
}

/** 供前端渲染的任务视图（available / active / done / turned） */
function buildQuestView(s: FieldSurvivalState): void {
  const board = questList(s);
  const me = playerEntity(s);
  const lv = str(s.levelName);
  const mapRow = (def: QuestDef, status: string) => {
    const p = (s.quests || {})[String(def.id)];
    const objectives = (def.objectives || []).map((o) => ({
      kind: o.kind,
      target: str(o.target),
      uid: str(o.uid),
      have: p ? objHave(o, p) : 0,
      need: objNeed(o),
      confirm: o.confirm === true,
      map: str(o.map),
      /** ★ 原始关卡 key（跨图寻路传送用；map 是归一后的运行时名）
       *  读时再兜一层 rawQuestMapKey：某些恢复路径会跳过 normalizeQuestDef（老存档 / 直接赋值），
       *  这里保证前端**永远**拿到能直接喂给 switchLevel 的 key。 */
      mapRaw: rawQuestMapKey(str(o.mapRaw) || str(o.map)),
      /** ★ arrive/explore 目的地坐标（前端寻路 + 画「目的地」图标用） */
      x: o.x,
      y: o.y,
      radius: o.radius,
    }));
    const met = p ? objectivesMet(def, p) : false;
    return {
      id: String(def.id),
      title: def.title,
      type: def.type,
      giver: str(def.giver) || "任务板",
      desc: str(def.desc),
      level: Math.max(1, Math.round(num(def.level, 1))),
      status,
      repeat: def.repeat === true,
      /** ★ 来源标记（前端只读）：链任务为 "chain:<chainId>:<nodeId>"，普通委托为空。
       *  系统「任务」页据此显示「主线」徽章；普通委托保持原样。 */
      from: str((def as any).from),
      /** ★ 是否主线任务（便捷字段，前端直接判断用） */
      isChain: str((def as any).from).startsWith("chain:"),
      /** ★ 所属主线链 id（isChain 时有值：MC1 / MC2 …；支线为 MS1 / MS2） */
      chainId: (() => {
        const tag = str((def as any).from);
        if (!tag.startsWith("chain:")) return "";
        const parts = tag.split(":");
        return str(parts[1]);
      })(),
      /** ★ 限时任务：剩余 tick（-1 = 不限时 / 非进行中）；前端据此显示倒计时 */
      timeLimitTicks: Math.max(0, Math.round(num(def.timeLimitTicks, 0))),
      remainTicks: (() => {
        const tl = Math.round(num(def.timeLimitTicks, 0));
        if (!(tl > 0) || !p || p.status !== "active") return -1;
        const now = Math.round(num(s.tick, 0));
        const at = Math.round(num(p.acceptedTick, now));
        return Math.max(0, tl - (now - at));
      })(),
      failReason: p ? str((p as any).failReason) : "",
      objectives,
      reward: def.reward || { exp: 0, money: 0, items: [] },
      // ★ 2026-12-12 修「完成的任务无法提交」：gather 满（objectivesMet）但 status 因
      //   存量数据未转 done 时，也放行交任务（sys_quest_turnin 后端已有 done 闸，这里只管亮按钮；
      //   前端按钮直接调 turnin，后端 objectivesMet 校验兜底拒绝异常情况）。
      canTurnIn: status === "done" || (status === "active" && objectivesMet(def, p)),
      canArrive: status === "active" && (def.objectives || []).some((o) => (o.kind === "arrive" || o.kind === "explore") && o.confirm === true),
      /** 当前位置是否已满足 arrive 判定（前端据此点亮「到达」） */
      atDest: status === "active" ? questArriveOk(s, def).ok : false,
      progress: objectives.map((o) => `${o.target || o.kind} ${o.have}/${o.need}`).join("，"),
      met,
      cargoAlive: p && p.cargoId ? !!(s.entities || []).find((e) => String(e.id) === String(p.cargoId) && e.alive !== false) : false,
      /** ★ 货物是否丢失（护送任务进行中/因货失败时）—— 前端据此显示「找回货物」 */
      cargoLost: !!(p && p.cargoId && (p.status === "active" || p.status === "failed")
        && !(s.entities || []).find((e) => String(e.id) === String(p.cargoId) && e.alive !== false)),
      /** ★ 第一个 arrive/explore 目标的便捷字段（寻路 / 地图标 / 到达按钮共用） */
      destMap: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? str(o.map) : "";
      })(),
      /** ★ 目的地关卡 key（跨图寻路 sys_travel / switchLevel 用） */
      destMapRaw: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? rawQuestMapKey(str(o.mapRaw) || str(o.map)) : "";
      })(),
      destX: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? o.x : undefined;
      })(),
      destY: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? o.y : undefined;
      })(),
      destRadius: (() => {
        const o = (def.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
        return o ? Math.max(0.5, num(o.radius, QUEST_ARRIVE_DEFAULT_R)) : QUEST_ARRIVE_DEFAULT_R;
      })(),
    };
  };
  // 可接：本图（或全图）任务 + 未接 / 已放弃 / repeat 且已交
  const available: any[] = [];
  const active: any[] = [];
  const done: any[] = [];
  const turned: any[] = [];
  for (const def of board) {
    const p = (s.quests || {})[String(def.id)];
    const st = p ? String(p.status) : "";
    if (st === "active" || st === "failed") active.push(mapRow(def, st));
    else if (st === "done") done.push(mapRow(def, "done"));
    else if (st === "turned") {
      if (def.repeat) available.push(mapRow(def, "available"));
      else turned.push(mapRow(def, "turned"));
    } else {
      // ★ 链任务（from=chain:…）不进「可接」页——只在主线页签展示
      if (str((def as any).from).startsWith("chain:")) continue;
      if (!def.map || !lv || questMapKey(def.map) === questMapKey(lv)) available.push(mapRow(def, "available"));
      else available.push(mapRow(def, "away"));
    }
  }
  (s as any).questView = { available, active, done, turned, playerLevel: Math.max(1, Math.round(num(me?.level, 1))) };
}

/* ════════════════════════════════════════════════════════════
   ★ 任务链系统（主线/支线）——通用引擎，业务在故事包 chain_defs
   spec：故事包 event/主线任务/主线任务链.设计.md
   节点任务复用委托系统全套进度钩子（kill/gather/talk/arrive），
   引擎只管：分支抉择、失败分支、暂停/继续、放弃=失败、链间 lockedBy。
   ════════════════════════════════════════════════════════════ */

/** 链节点定义 */
interface ChainNodeDef {
  id: string;
  quest: QuestDef;
  /** 成功后开放的节点（多个 = 分支，玩家任务板抉择） */
  onSuccess: string[];
  /** 失败后开放的节点；空 = 整链失败 */
  onFail: string[];
  /** true = 该节点失败即链终局（不给重试） */
  failEndsChain?: boolean;
}
/** 链定义（main-quests.json 的 chains[] 元素） */
interface StoryChainDef {
  id: string;
  title: string;
  chapter?: string;
  desc?: string;
  giver?: string;
  order?: number;
  /** 需全部完成的链 id；空 = 开局可选 */
  lockedBy?: string[];
  /** true = 支线（主线页支线区，统计分开） */
  side?: boolean;
  nodes: ChainNodeDef[];
}
/** 节点运行时状态 */
interface ChainNodeState {
  id: string;
  status: "selectable" | "active" | "paused" | "done" | "failed";
  /** 失败原因：timeout=限时超时 / abandon=玩家放弃（放弃=失败） */
  failReason?: "timeout" | "abandon";
  /** 分支抉择区：该节点被玩家选中待接受 */
  chosen?: boolean;
}
/** 链运行时状态 */
interface ChainState {
  id: string;
  status: "locked" | "available" | "awaiting_choice" | "running" | "failed" | "completed";
  nodes: Record<string, ChainNodeState>;
  /** ★ 最近完成/失败的节点 id —— 待抉择时用它定位分支来源（比「数组最后一个 done」可靠） */
  lastDone?: string;
  startedTick?: number;
  finishedTick?: number;
}

/** ★ 链定义载入后，把委托板里**链来源**的旧定义用链定义覆盖（含写回 quest_defs）。
 *  背景（2026-12-12 实测）：链定义已更新为新版主线，但 quest_defs 里还留着历史链节点
 *  委托（旧版带 map=Mulberry Town + 坐标 + confirm）——「注入已存在就跳过」+
 *  quest_defs「既有优先」合并 → 旧定义永久残留：面板显示跳图文案、段内永远完不成。
 *  链定义是链节点任务的唯一权威源 → 这里无条件以链定义为准。 */
async function syncChainQuestsToBoard(ctx: PluginGameContext | undefined, s: FieldSurvivalState): Promise<number> {
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  const chains = Array.isArray((s as any).chainBoard) ? (s as any).chainBoard : [];
  if (!board.length || !chains.length) return 0;
  // ★ 按**链节点 quest.id**匹配（不靠 from 字段——quest_defs 里旧委托的 from 可能已丢，
  //   靠 from 会漏掉真正的旧定义，实测 MCQ101 一直残留旧版「扫帚与石阶」）
  const byChainQuestId = new Map<string, QuestDef>();
  for (const c of chains) {
    for (const n of (c.nodes || [])) {
      const nq = n.quest as QuestDef | undefined;
      const qid = str((nq as any)?.id);
      if (!qid) continue;
      byChainQuestId.set(qid, { ...(nq as any), from: `chain:${str(c.id)}:${str(n.id)}` } as QuestDef);
    }
  }
  if (!byChainQuestId.size) return 0;
  let changed = 0;
  const next = board.map((q) => {
    const nq = byChainQuestId.get(str((q as any)?.id));
    if (!nq) return q;                       // 不是链节点任务 → 不动（AI 委托等照旧）
    const same = str((q as any)?.title) === str(nq.title) &&
      JSON.stringify((q as any)?.objectives || []) === JSON.stringify(nq.objectives || []);
    if (same) return q;
    changed++;
    return nq;
  });
  if (!changed) return 0;
  s.questBoard = next;
  // 写回 quest_defs：链来源的旧定义一并覆盖（否则下次会话又被旧数据盖回）
  const api = ctx?.tsApi?.pluginData;
  if (api?.set && api?.get) {
    try {
      const raw = await api.get("quest_defs");
      const existing: any[] = Array.isArray(raw) ? raw
        : Array.isArray((raw as any)?.quests) ? (raw as any).quests
        : Array.isArray((raw as any)?.defs) ? (raw as any).defs
        : [];
      const upd = next.filter((q) => str((q as any)?.from).startsWith("chain:"));
      let dirty = false;
      const merged = existing.map((x: any) => {
        const nx = upd.find((u) => str((u as any)?.id) === str(x?.id));
        if (!nx) return x;
        if (str((x as any)?.title) === str((nx as any)?.title) &&
          JSON.stringify((x as any)?.objectives || []) === JSON.stringify((nx as any)?.objectives || [])) return x;
        dirty = true;
        return nx;
      });
      if (dirty) await api.set("quest_defs", { version: 1, quests: merged });
    } catch { /* 落库失败不阻断玩法 */ }
  }
  console.log(`[chain] 已用链定义覆盖委托板里的旧链节点委托: ${changed} 条`);
  return changed;
}

/** 规范化链定义（宽松校验：id/nodes/quest.id 必须在，其余给缺省） */
function normalizeChainDef(raw: any): StoryChainDef | null {
  const id = str(raw?.id).trim();
  const nodesArr = Array.isArray(raw?.nodes) ? raw.nodes : [];
  if (!id || !nodesArr.length) return null;
  const nodes: ChainNodeDef[] = [];
  for (const n of nodesArr) {
    const nid = str(n?.id).trim();
    const qraw = n?.quest;
    const qid = str(qraw?.id).trim();
    if (!nid || !qid) continue;
    const q = normalizeQuestDef(qraw, 0);
    if (!q) continue;
    nodes.push({
      id: nid,
      quest: q,
      onSuccess: Array.isArray(n?.onSuccess) ? n.onSuccess.map((x: any) => str(x).trim()).filter(Boolean) : [],
      onFail: Array.isArray(n?.onFail) ? n.onFail.map((x: any) => str(x).trim()).filter(Boolean) : [],
      failEndsChain: n?.failEndsChain === true,
    });
  }
  if (!nodes.length) return null;
  return {
    id,
    title: str(raw.title).trim() || id,
    chapter: str(raw.chapter).trim(),
    desc: str(raw.desc).trim().slice(0, 200),
    giver: str(raw.giver).trim() || "任务板",
    order: Math.round(num(raw.order, 99)),
    lockedBy: Array.isArray(raw?.lockedBy) ? raw.lockedBy.map((x: any) => str(x).trim()).filter(Boolean) : [],
    side: raw?.side === true,
    nodes,
  };
}

/** ★ 链定义的存储 key（按故事隔离）
 *  根因（2026-11-09 实测）：原来固定读 pluginData["chain_defs"]（全局单键），
 *  而每个故事的主线链 id 都从 MC1 开始（MC1..MC6 / MS1 / MS2）——
 *  同一账号先后装两个故事时，后装的链因 id 已存在被「只补不覆盖」逻辑跳过，
 *  装出来的插件里跑的是**另一个故事的主线链**（实测：通天传授装好后，
 *  localStorage 的 chain_defs 里仍是黑塔的 10 条链 MC1..MC8/MS1/MS2）。
 *  修法：按故事隔离存储（与 map_visual:<故事名> 同一口径），链定义与故事一一对应。
 *  兼容：老数据（全局 "chain_defs"）仍作为回退读取。
 */
function chainDefsKey(worldName: string): string {
  const wn = str(worldName, "");
  return wn ? `chain_defs:${wn}` : "chain_defs";
}

/** 链进度的存储 key（按故事隔离，与链定义同口径） */
function chainStateKey(context: PluginGameContext | undefined): string {
  const wn = str((context as any)?.worldName, "");
  return wn ? `chain_state:${wn}` : "chain_state";
}

/** 载入链定义（pluginData["chain_defs:<故事名>"]，结构与 main-quests.json 同构） */
async function ensureChainDefs(ctx: PluginGameContext | undefined, s: FieldSurvivalState): Promise<number> {
  // ★ 绝不能用 chainState 非空当「链定义已载入」的守卫：
  //   chainState 会随 sys_state 存档恢复，chainBoard 却是**运行时字段、不进存档**。
  //   页面一刷新 → chainState 有 10 条、chainBoard 为空 → 旧逻辑直接 return，
  //   链定义永远不再载入，于是主线页空白、★主线显示 0、所有 sys_chain_* 回「没有这条主线」，
  //   链节点上的「🧭 寻路」也跟着全部消失。只按 chainBoard 判断。
  if (Array.isArray((s as any).chainBoard) && (s as any).chainBoard.length) return 0;
  const pd = ctx?.tsApi?.pluginData;
  if (!pd?.get) return 0;
  const worldName = str((ctx as any)?.worldName, "");
  // ★ 读通道（2026-11-09 修）：CLI `plugin_session_data -u` 把模板写在 sessionId="all"，
  //   而 pluginData.get **只读当前会话**的行 → `chain_defs:<故事名>` 永远读不到，
  //   主线页恒 0/0「这个故事还没有配置主线任务链」。
  //   与 map_visual 同口径：先走会话 get（兼容事件脚本运行期注入的会话副本），
  //   再走 getTemplate（sessionId="all" 命名空间，CLI 播种的模板）。
  const getters: Array<(k: string) => Promise<any>> = [(k) => pd.get(k)];
  if (typeof pd.getTemplate === "function") getters.push((k) => pd.getTemplate!(k));
  // ① 故事隔离 key（主通道）  ② 老的全局 key（回退：老安装包 / 无 worldName 时）
  const keys = worldName ? [chainDefsKey(worldName), "chain_defs"] : ["chain_defs"];
  for (const k of keys) {
    for (const g of getters) {
      try {
        const raw = await g(k);
        const arr = Array.isArray(raw) ? raw
          : Array.isArray((raw as any)?.chains) ? (raw as any).chains
          : [];
        const defs = arr.map((x: any) => normalizeChainDef(x)).filter(Boolean) as StoryChainDef[];
        if (!defs.length) continue;
        (s as any).chainBoard = defs;
        // ★ 2026-12-12 链定义载入后立刻校正委托板里的旧链节点定义（历史 quest_defs 残留）
        await syncChainQuestsToBoard(context, s);
        console.log(`[chain] 链定义已载入 key=${k}（${getters.indexOf(g) === 0 ? "会话" : "模板/all"}通道）: ${defs.length} 条`);
        return defs.length;
      } catch { /* 换下一个通道 */ }
    }
  }
  console.warn(`[chain] 链定义载入失败：worldName=${worldName || "(空)"} 尝试过 keys=${keys.join(", ")}（会话+模板通道均未命中）`);
  return 0;
}

/** 链任务 id 前缀：链节点 quest 的 id 用它与普通委托区分（「可接」页签过滤用） */
const CHAIN_QUEST_PREFIX = "MCQ|MSQ";

/** 判断 quest id 是否属于链任务（注入委托系统但不进「可接」页） */
function isChainQuestId(id: string): boolean {
  return /^(MCQ|MSQ)/.test(String(id).trim());
}

/** 找链定义 */
function chainById(s: FieldSurvivalState, id: string): StoryChainDef | null {
  const board: StoryChainDef[] = Array.isArray((s as any).chainBoard) ? (s as any).chainBoard : [];
  return board.find((c) => String(c.id) === String(id).trim()) || null;
}
/** 找链内节点 */
function chainNodeById(c: StoryChainDef, nid: string): ChainNodeDef | null {
  return c.nodes.find((n) => String(n.id) === String(nid).trim()) || null;
}
/** 链状态容器兜底 */
function chainStates(s: FieldSurvivalState): Record<string, ChainState> {
  const cs = (s as any).chainState;
  if (!cs || typeof cs !== "object") { (s as any).chainState = {}; return (s as any).chainState; }
  return cs;
}
/** 取/建链状态 */
function chainStateOf(s: FieldSurvivalState, def: StoryChainDef): ChainState {
  const cs = chainStates(s);
  if (!cs[def.id]) {
    const nodes: Record<string, ChainNodeState> = {};
    for (const n of def.nodes) nodes[n.id] = { id: n.id, status: "locked" };
    cs[def.id] = { id: def.id, status: "locked", nodes };
  }
  return cs[def.id];
}
/** 链是否解锁（lockedBy 全部 completed） */
function chainUnlocked(s: FieldSurvivalState, def: StoryChainDef): boolean {
  const need = def.lockedBy || [];
  if (!need.length) return true;
  const cs = chainStates(s);
  return need.every((cid) => cs[String(cid)]?.status === "completed");
}
/** 链进度：已完成节点数/总节点数（当前路径上的） */
function chainProgress(c: StoryChainDef, st: ChainState): { done: number; total: number } {
  const done = Object.values(st.nodes).filter((n) => n.status === "done").length;
  return { done, total: c.nodes.length };
}
/** 当前进行中/暂停中的节点（同链至多 1 个） */
function chainActiveNode(st: ChainState): ChainNodeState | null {
  const arr = Object.values(st.nodes).filter((n) => n.status === "active" || n.status === "paused");
  return arr[0] || null;
}
/* ══ 分支语义（关键）══════════════════════════════════════════════
 * 链的节点图允许三种走向：
 *   ① 线性：onSuccess 恰好 1 个 → 完成后自动开启下一个，无需抉择
 *   ② 分支：onSuccess 多个     → 完成后进入 awaiting_choice，玩家在任务板选一条
 *   ③ 终局：onSuccess 为空      → 该节点是终点，链随即完成
 * 失败走向（onFail）：
 *   · onFail 非空 → 失败后开启这些节点（失败分支，通常 1 个），链继续
 *   · onFail 为空 → 失败即链终局（除非该节点 failEndsChain=false 且被别的分支覆盖）
 * 链完成判定：**任一路径走到终点**即完成 —— 不能用「done 节点数 == 全部节点数」，
 *   因为 MC2/MC4/MC8 存在二选一的平行分支，走完任一条都算这条主线走完了。 */
/** 节点是否是「终点」：onSuccess 为空（成功到这儿链就收尾） */
function chainNodeIsTerminal(c: StoryChainDef, nid: string): boolean {
  const ndef = chainNodeById(c, nid);
  return !!ndef && !(ndef.onSuccess || []).length;
}
/** 待抉择：awaiting_choice 时返回刚完成的节点及其 onSuccess 候选 */
function chainAwaitChoice(c: StoryChainDef, st: ChainState): { from: string; options: string[] } | null {
  if (st.status !== "awaiting_choice") return null;
  // ★ 优先用 lastDone 定位分支来源；没有则回退到「最后一个 done 节点」
  let lastId = str(st.lastDone);
  if (!lastId || !st.nodes[lastId]) {
    const doneNodes = Object.values(st.nodes).filter((n) => n.status === "done");
    if (!doneNodes.length) return null;
    lastId = doneNodes[doneNodes.length - 1].id;
  }
  const ndef = chainNodeById(c, lastId);
  if (!ndef) return null;
  const options = (ndef.onSuccess || []).filter((nid) => st.nodes[nid] && st.nodes[nid].status === "locked");
  if (!options.length) return null;
  return { from: lastId, options };
}
/** 重算链状态：由节点状态推导链级状态（running / awaiting_choice / failed / completed） */
function refreshChainStatus(s: FieldSurvivalState, def: StoryChainDef): void {
  const st = chainStateOf(s, def);
  const st0 = st.status;
  if (st.status === "locked" && !chainUnlocked(s, def)) return; // 保持 locked
  const nodes = Object.values(st.nodes);
  const doneCnt = nodes.filter((n) => n.status === "done").length;
  const failed = nodes.filter((n) => n.status === "failed");
  // ★ 终局失败：失败节点没有 onFail 后继 → 整链失败
  const terminalFail = failed.find((n) => {
    const ndef = chainNodeById(def, n.id);
    return ndef ? (!(ndef.onFail || []).length || ndef.failEndsChain === true) : false;
  });
  if (terminalFail) { st.status = "failed"; st.finishedTick = Math.round(num(s.tick, 0)); return; }
  // ★ 完成判定：走完任意一条路径到终点（onSuccess 为空的节点）即完成
  const reachedTerminal = nodes.some((n) => n.status === "done" && chainNodeIsTerminal(def, n.id));
  if (reachedTerminal) { st.status = "completed"; st.finishedTick = Math.round(num(s.tick, 0)); return; }
  if (doneCnt >= def.nodes.length) { st.status = "completed"; st.finishedTick = Math.round(num(s.tick, 0)); return; }
  // 有 done 且其 onSuccess 里有 locked 候选，且没有任何待办节点 → 待抉择
  const hasPending = nodes.some((x) => x.status === "selectable" || x.status === "active" || x.status === "paused");
  if (!hasPending) {
    for (const dn of nodes.filter((n) => n.status === "done")) {
      const ndef = chainNodeById(def, dn.id);
      if (!ndef) continue;
      const opts = (ndef.onSuccess || []).filter((nid) => st.nodes[nid] && st.nodes[nid].status === "locked");
      if (opts.length >= 1) { st.status = "awaiting_choice"; return; }
    }
  }
  // ★ 还没开始过（没有任何节点被接受）且已解锁 → available（任务板可接的新主线）
  const started = nodes.some((x) => x.status === "active" || x.status === "paused" || x.status === "done" || x.status === "failed");
  if (!started) { st.status = "available"; return; }
  st.status = "running";
  if (st0 === "locked") { st.startedTick = Math.round(num(s.tick, 0)); }
}

/** 把节点 quest 注入委托板（from=chain:<chainId>:<nodeId>），并回写 quest_defs 持久化 */
async function injectChainQuest(context: PluginGameContext | undefined, s: FieldSurvivalState, def: StoryChainDef, nid: string): Promise<void> {
  const ndef = chainNodeById(def, nid);
  if (!ndef) return;
  const qdef = ndef.quest;
  const marked: QuestDef = { ...qdef, from: `chain:${def.id}:${nid}` };
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  const boardIdx = board.findIndex((q) => String(q.id) === String(qdef.id));
  // ★ 2026-12-12 链定义是链节点任务的**唯一权威源**：已注入的旧定义必须用链定义覆盖。
  //   旧行为「已注入就 return」+ quest_defs「既有优先」合并 → 链定义更新后旧定义永久残留
  //   （实测：链已换成「醒在废土上」，quest_defs 里 MCQ101 仍是旧版「扫帚与石阶」
  //    带 map=Mulberry Town + 坐标 + confirm → 面板出现跳图文案、段内永远完不成）。
  const stale = boardIdx >= 0 && (
    String((board[boardIdx] as any)?.title || "") !== String(qdef.title || "") ||
    JSON.stringify((board[boardIdx] as any)?.objectives || []) !== JSON.stringify(qdef.objectives || [])
  );
  if (boardIdx >= 0 && !stale) return;               // 已是最新 → 不动
  if (boardIdx >= 0) {
    s.questBoard = board.map((q, i) => (i === boardIdx ? marked : q));
  } else {
    s.questBoard = [...board, marked];
  }
  // 回写 quest_defs（与 AI 生成同路，按 id 合并；**链来源以链定义为准**——旧定义要被覆盖）
  const api = context?.tsApi?.pluginData;
  const set = api?.set;
  if (set) {
    try {
      let existing: any[] = [];
      if (api?.get) {
        const raw = await api.get("quest_defs");
        existing = Array.isArray(raw) ? raw
          : Array.isArray((raw as any)?.quests) ? (raw as any).quests
          : Array.isArray((raw as any)?.defs) ? (raw as any).defs
          : [];
      }
      const idx = existing.findIndex((x: any) => String(x?.id) === String(qdef.id));
      const oldFrom = idx >= 0 ? String((existing[idx] as any)?.from || "") : "";
      // 既有项是链来源（from=chain:…）→ 用链定义覆盖；否则保留「既有优先」（AI 委托不被覆盖）
      if (idx < 0) {
        await set("quest_defs", { version: 1, quests: [...existing, marked] });
      } else if (oldFrom.startsWith("chain:") || stale) {
        await set("quest_defs", {
          version: 1,
          quests: existing.map((x: any, i: number) => (i === idx ? marked : x)),
        });
      }
    } catch { /* 落库失败不阻断玩法 */ }
  }
}

/** 从委托板摘除链节点任务定义（链重置用；进度记录 s.quests 同步清掉） */
function removeChainQuestFromBoard(s: FieldSurvivalState, qid: string): void {
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  s.questBoard = board.filter((q) => String(q.id) !== String(qid));
  if (s.quests && s.quests[String(qid)]) delete s.quests[String(qid)];
}

/** 链节点交付（sys_chain_turnin 核心）：扣消耗/发奖/写 flag/推进 onSuccess 分支 */
async function chainTurninNode(context: PluginGameContext | undefined, s: FieldSurvivalState, def: StoryChainDef, nid: string): Promise<string> {
  const ndef = chainNodeById(def, nid);
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  if (!ndef || !nst) return "没有这个节点";
  if (nst.status !== "active") return nid === chainActiveNodeId(st) && nst.status === "paused" ? "节点已暂停，先继续任务" : "节点不在进行中";
  const qdef = ndef.quest;
  const p = (s.quests || {})[String(qdef.id)];
  if (!p || p.status !== "done") return "目标还没达成，先去完成任务";
  // 交付：扣物品（与 sys_quest_turnin 同规则）
  if (Array.isArray(qdef.consume) && qdef.consume.length) {
    for (const c of qdef.consume) {
      if (!str(c.name)) continue;
      removeBagItemFromCard(s, str(c.name), Math.max(1, Math.round(num(c.count, 1))));
    }
  } else {
    for (const o of qdef.objectives || []) {
      if (o.kind !== "gather" || !str(o.target)) continue;
      removeMatchedGatherFromCard(s, str(o.target), objNeed(o));
    }
  }
  // 发奖
  const exp = Math.round(num(qdef.reward?.exp, 0));
  const money = Math.round(num(qdef.reward?.money, 0));
  if (exp > 0) gainPlayerExp(s, exp);
  if (money > 0) grantGold(s, money);      // ★ 金币账本统一（2026-12-15）：任务奖励进角色卡金币
  const got: string[] = [];
  for (const it of qdef.reward?.items || []) {
    if (!str(it.name)) continue;
    addBagItemToCard(s, str(it.name), Math.max(1, Math.round(num(it.count, 1))));
    got.push(`${it.name}×${Math.max(1, Math.round(num(it.count, 1)))}`);
  }
  // 进度落库：turned（链节点复用委托进度容器）
  p.status = "turned";
  p.turnedTick = Math.round(num(s.tick, 0));
  // 写完成 flag（链节点 flags.done → phase flag 联动事件系统）
  if (qdef.flags?.done) await setPlayerFlag(context, qdef.flags.done, true);
  nst.status = "done";
  st.lastDone = nid;
  // ★ 开启成功后继：
  //   · 恰好 1 个后继 → 直接开成 selectable（线性推进，玩家去任务板接取即可）
  //   · 多个后继     → 保持 locked，由 refreshChainStatus 置为 awaiting_choice，
  //                    玩家在任务板「主线」页选一条（多分支选择卡）
  const succ = ndef.onSuccess || [];
  if (succ.length === 1) {
    if (st.nodes[succ[0]]) st.nodes[succ[0]].status = "selectable";
  }
  const rw = [exp > 0 ? `${exp}exp` : "", money > 0 ? `${money}金` : "", got.join("、")].filter(Boolean).join("、");
  s.questNotice = `【${def.title}】「${qdef.title}」已交付，奖励：${rw || "无"}`;
  pushEvent(s, `主线交付：${qdef.title}（${rw || "无奖励"}）`);
  refreshChainStatus(s, def);
  await persistSys(context, s);
  // 链完成？
  if (st.status === "completed") {
    st.finishedTick = Math.round(num(s.tick, 0));
    pushEvent(s, `主线完成：${def.title}`);
    return `【${def.title}】全部节点完成！这条主线到此告一段落。`;
  }
  // 待抉择 or 下一个节点待接受
  const awaitCh = chainAwaitChoice(def, st);
  if (awaitCh) return `「${qdef.title}」已交付。回到任务板主线页，选择下一步（${awaitCh.options.length} 条分支）。`;
  return `「${qdef.title}」已交付${rw ? `，获得 ${rw}` : ""}。下一个主线任务已开启，去任务板接受。`;
}

/** 链当前 active/paused 节点 id */
function chainActiveNodeId(st: ChainState): string {
  const n = chainActiveNode(st);
  return n ? n.id : "";
}

/** 链节点失败（超时/放弃共用）：走 onFail 分支或整链失败 */
function chainFailNode(s: FieldSurvivalState, def: StoryChainDef, nid: string, reason: "timeout" | "abandon"): string {
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  const ndef = chainNodeById(def, nid);
  if (!nst || !ndef || nst.status !== "active") return "节点不在进行中";
  nst.status = "failed";
  nst.failReason = reason;
  const p = (s.quests || {})[String(ndef.quest.id)];
  if (p && p.status === "active") {
    p.status = "failed";
    (p as any).failReason = reason === "timeout" ? "timeout" : "cargo";
  }
  // ★ 失败的链节点任务从委托板摘掉 —— 主线页自己展示失败状态，
  //   留在普通委托「进行中」页会出现一个玩家管不了的僵尸任务。
  removeChainQuestFromBoard(s, String(ndef.quest.id));
  const qdef = ndef.quest;
  pushEvent(s, `主线失败：${qdef.title}（${reason === "timeout" ? "超时" : "放弃"}）`);
  // ★ 开启失败分支（onFail）—— 不开启的话链会卡死：失败节点再无后继可走
  const opens = ndef.onFail || [];
  for (const nx of opens) {
    if (st.nodes[nx]) st.nodes[nx].status = "selectable";
  }
  refreshChainStatus(s, def);
  if (st.status === "failed") {
    return `【${def.title}】「${qdef.title}」失败（${reason === "timeout" ? "超时" : "放弃"}），这条主线中断了。可在任务板「从头再来」。`;
  }
  return opens.length
    ? `「${qdef.title}」失败（${reason === "timeout" ? "超时" : "放弃"}）。另一条路已开启：「${(chainNodeById(def, opens[0])?.quest.title) || opens[0]}」。`
    : `「${qdef.title}」失败。`;
}

/** 链进度持久化（pluginData["chain_state:<故事名>"]）——链状态/节点状态跨会话保留
 *  ★ 同样按故事隔离（2026-11-09）：与链定义同口径，否则两个故事的链进度会互相覆盖
 *    （链 id 都是 MC1/MS1 → 通天的进度写到黑塔的 MC1 头上）。 */
async function persistChainState(context: PluginGameContext | undefined, s: FieldSurvivalState): Promise<void> {
  const set = context?.tsApi?.pluginData?.set;
  if (!set) return;
  try {
    await set(chainStateKey(context), { version: 1, chains: chainStates(s) });
  } catch { /* 不阻断玩法 */ }
}

/** 恢复链进度（pluginData["chain_state:<故事名>"] → s.chainState） */
async function restoreChainState(context: PluginGameContext | undefined, s: FieldSurvivalState): Promise<void> {
  const get = context?.tsApi?.pluginData?.get;
  if (!get) return;
  const keys = [chainStateKey(context), "chain_state"];
  for (const k of keys) {
    try {
      const raw = await get(k);
      const chains = (raw as any)?.chains;
      if (chains && typeof chains === "object" && Object.keys(chains).length) {
        (s as any).chainState = chains as Record<string, ChainState>;
        return;
      }
    } catch { /* 换下一个 key */ }
  }
}

/** 前端渲染视图：s.chainView（每 tick / 每次 sys_chain_* 后重算，前端只读） */
function buildChainView(s: FieldSurvivalState): void {
  const board: StoryChainDef[] = Array.isArray((s as any).chainBoard) ? (s as any).chainBoard : [];
  const cs = chainStates(s);
  const lv = str(s.levelName);
  const me = playerEntity(s);
  const chains = board
    .slice()
    .sort((a, b) => Math.round(num(a.order, 99)) - Math.round(num(b.order, 99)))
    .map((def) => {
      const st = chainStateOf(s, def);
      refreshChainStatus(s, def); // 推导 running/awaiting_choice
      const nodes = def.nodes.map((ndef) => {
        const nst = st.nodes[ndef.id] || { id: ndef.id, status: "locked" as const };
        const qdef = ndef.quest;
        const p = (s.quests || {})[String(qdef.id)];
        const objectives = (qdef.objectives || []).map((o) => ({
          kind: o.kind,
          target: str(o.target),
          uid: str(o.uid),
          have: p ? objHave(o, p) : 0,
          need: objNeed(o),
          confirm: o.confirm === true,
          map: str(o.map),
          mapRaw: rawQuestMapKey(str(o.mapRaw) || str(o.map)),
          x: o.x,
          y: o.y,
          radius: o.radius,
        }));
        const met = p ? objectivesMet(qdef, p) : false;
        return {
          id: ndef.id,
          questId: String(qdef.id),
          title: qdef.title,
          type: qdef.type,
          desc: str(qdef.desc),
          status: String(nst.status),
          failReason: str((nst as any).failReason),
          objectives,
          reward: qdef.reward || { exp: 0, money: 0, items: [] },
          met,
          canTurnIn: nst.status === "active" && p?.status === "done",
          remainTicks: (() => {
            const tl = Math.round(num(qdef.timeLimitTicks, 0));
            if (!(tl > 0) || !p || p.status !== "active") return -1;
            return Math.max(0, tl - (Math.round(num(s.tick, 0)) - Math.round(num(p.acceptedTick, 0))));
          })(),
          onSuccess: ndef.onSuccess || [],
          onFail: ndef.onFail || [],
          destMapRaw: (() => {
            const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
            return o ? rawQuestMapKey(str(o.mapRaw) || str(o.map)) : "";
          })(),
          destX: (() => {
            const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
            return o ? o.x : undefined;
          })(),
          destY: (() => {
            const o = (qdef.objectives || []).find((x) => x.kind === "arrive" || x.kind === "explore");
            return o ? o.y : undefined;
          })(),
        };
      });
      const prog = chainProgress(def, st);
      const awaitCh = chainAwaitChoice(def, st);
      return {
        id: def.id,
        title: def.title,
        chapter: str(def.chapter),
        desc: str(def.desc),
        side: def.side === true,
        order: Math.round(num(def.order, 99)),
        status: st.status,
        unlocked: chainUnlocked(s, def) && st.status !== "locked",
        lockedBy: def.lockedBy || [],
        progressDone: prog.done,
        progressTotal: prog.total,
        nodes,
        awaitChoice: awaitCh,
      };
    });
  (s as any).chainView = {
    chains,
    playerLevel: Math.max(1, Math.round(num(me?.level, 1))),
    currentMap: lv,
    mainDone: chains.filter((c) => !c.side && c.status === "completed").length,
    mainTotal: chains.filter((c) => !c.side).length,
    sideDone: chains.filter((c) => c.side && c.status === "completed").length,
    sideTotal: chains.filter((c) => c.side).length,
  };
}

/** 链重置（「从头再来」）：清链状态 + 摘除未交付链任务 + 清进度（已拿奖励不回收） */
function chainRetryReset(s: FieldSurvivalState, def: StoryChainDef): void {
  const cs = chainStates(s);
  for (const n of def.nodes) removeChainQuestFromBoard(s, n.quest.id);
  delete cs[def.id];
  chainStateOf(s, def); // 重建全 locked 初始态
}

/* ── sys_chain_* 命令 ─────────────────────────────────────── */

/** 链系统命令共用前处理：载 defs / 恢复视图 */
async function chainCmdPre(context: PluginGameContext | undefined, s: FieldSurvivalState): Promise<void> {
  if (!Array.isArray((s as any).chainBoard) || !(s as any).chainBoard.length) {
    await ensureChainDefs(context, s);
  }
  // ★ 每次链命令前校正一次：quest_defs 里残留的旧链节点委托一律以链定义为准
  //   （链定义更新后旧委托不会自动刷新——面板跳图文案/段内不可完成的根源）
  await syncChainQuestsToBoard(context, s);
}

/** 找链任务所属链+节点（从 questBoard 里 chain 标记反查） */
function chainOfQuestId(s: FieldSurvivalState, qid: string): { def: StoryChainDef; nid: string } | null {
  for (const def of (Array.isArray((s as any).chainBoard) ? (s as any).chainBoard : []) as StoryChainDef[]) {
    for (const n of def.nodes) {
      if (String(n.quest.id) === String(qid).trim()) return { def, nid: n.id };
    }
  }
  return null;
}

/** 把 selectable 节点变成 active（接受任务：注入委托板开始计数） */
async function chainAcceptNode(context: PluginGameContext | undefined, s: FieldSurvivalState, def: StoryChainDef, nid: string): Promise<string> {
  const st = chainStateOf(s, def);
  const nst = st.nodes[nid];
  const ndef = chainNodeById(def, nid);
  if (!nst || !ndef) return "没有这个节点";
  if (nst.status !== "selectable") return nst.status === "active" ? "任务已在进行中" : "这个节点现在不可接";
  const qdef = ndef.quest;
  // 注入委托板 + 建进度（同 sys_quest_accept 的进度结构）
  await injectChainQuest(context, s, def, nid);
  if (!s.quests || typeof s.quests !== "object") s.quests = {};
  s.quests[String(qdef.id)] = {
    id: String(qdef.id), status: "active", kill: {}, gather: {}, talked: {},
    arrived: false, acceptedTick: Math.round(num(s.tick, 0)), acceptedMap: str(s.levelName),
  };
  if (qdef.flags?.accept) await setPlayerFlag(context, qdef.flags.accept, true);
  nst.status = "active";
  refreshChainStatus(s, def);
  buildChainView(s);
  await persistChainState(context, s);
  pushEvent(s, `主线接取：${qdef.title}`);
  return `已接受「${qdef.title}」${Math.round(num(qdef.timeLimitTicks, 0)) > 0 ? "（限时任务，抓紧）" : ""}`;
}

/* ══ sys_chain_*：在 handleSysCommand 的任务板区后追加 ══ */

// 占位：sys 命令在下方 handleSysCommand 内注册（见 sys_chain_pool 等 case）

/** 从 pluginData["quest_defs"] 载入任务定义
 *  · 板子为空 → 直接载入（避免覆盖宿主已下发的内容）
 *  · 板子上只剩「AI 兜底」临时委托（from=ai-fallback）→ 清掉它们再载入故事任务表
 *    （task-speaker-agent 是台词发言器，不会产出任务 JSON，兜底委托只是占位，
 *      故事任务表一旦可用就应让位，否则板上永远只有一条同样的兜底任务） */
async function ensureQuestDefs(ctx: PluginGameContext | undefined, s: FieldSurvivalState): Promise<number> {
  const board = Array.isArray(s.questBoard) ? s.questBoard : [];
  // 兜底委托识别：from=ai-fallback（新）；历史版本 from 被误标成 "ai" 但 id 以 QAI 开头
  const isFallback = (q: any) => {
    const f = str((q as any).from);
    return f === "ai-fallback" || (f === "ai" && /^QAI/.test(String((q as any).id)));
  };
  const onlyFallback = board.length > 0 && board.every(isFallback);
  if (board.length && !onlyFallback) return 0;
  if (onlyFallback) s.questBoard = [];
  const get = ctx?.tsApi?.pluginData?.get;
  if (!get) return 0;
  try {
    const raw = await get("quest_defs");
    const arr = Array.isArray(raw) ? raw
      : Array.isArray((raw as any)?.quests) ? (raw as any).quests
      : Array.isArray((raw as any)?.defs) ? (raw as any).defs
      : [];
    const defs = arr.map((x: any, i: number) => normalizeQuestDef(x, i)).filter(Boolean) as QuestDef[];
    if (!defs.length) return 0;
    // ★ 2026-12-12 清理**过期 AI 委托**：AI 委托 id 已统一到 QAI 命名空间，
    //   历史版本用模型自造 id（Q101 / Q101_7260 …）并带 map/坐标 → 长期堆在「可接」列表里，
    //   目标名还是名册外的自造名（灰雾鼠/黑雾残响…）。from=ai 且 id 非 QAI 前缀 = 旧版本 → 丢弃。
    const fresh = defs.filter((d) => !(str((d as any).from) === "ai" && !/^QAI/.test(str(d.id))));
    if (fresh.length !== defs.length) {
      console.log(`[quest] 清理过期 AI 委托 ${defs.length - fresh.length} 条（旧 id 命名空间）`);
    }
    s.questBoard = fresh;
    // ★ quest_defs 里可能残留**旧链节点委托**（链定义更新后不会自动刷新它）→
    //   载入后立刻以链定义为准校正（链定义先载入则此处生效，链定义后载入则由 ensureChainDefs 校正）
    await syncChainQuestsToBoard(ctx, s);
    return fresh.length;
  } catch { return 0; }
}

/** ★ 把 AI 新增的任务定义回写 pluginData["quest_defs"]，跨会话长期保留
 *  · 与既有 quest_defs 按 id 合并（既有优先，绝不覆盖宿主/CLI 下发的故事任务表）
 *  · 写 { version:1, quests:[...] } —— 与故事任务表 quests.json 同构，ensureQuestDefs 可直接读回 */
async function persistQuestDefs(ctx: PluginGameContext | undefined, newDefs: QuestDef[]): Promise<void> {
  const api = ctx?.tsApi?.pluginData;
  const set = api?.set;
  if (!set || !newDefs.length) return;
  try {
    let existing: any[] = [];
    if (api?.get) {
      const raw = await api.get("quest_defs");
      existing = Array.isArray(raw) ? raw
        : Array.isArray((raw as any)?.quests) ? (raw as any).quests
        : Array.isArray((raw as any)?.defs) ? (raw as any).defs
        : [];
    }
    const seen = new Set(existing.map((x: any) => String(x?.id ?? "")));
    // ★ 写回时顺手**剔除过期 AI 委托**（from=ai 且 id 非 QAI 前缀 = 旧命名空间版本），
    //   否则它们下次会话又被读回板上，「可接」列表一直堆着带 map 的旧委托。
    const merged = existing.filter((x: any) => !(str((x as any)?.from) === "ai" && !/^QAI/.test(str(x?.id))));
    for (const d of newDefs) {
      const id = String(d.id || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      merged.push(d);
    }
    if (merged.length === existing.length) return;   // 无新增 → 不写，避免无谓落库
    await set("quest_defs", { version: 1, quests: merged });
  } catch { /* 落库失败不阻断玩法 */ }
}

/** ★ AI 生成可接任务：调 field-survival-quest-gener（后端专用「只输出 JSON」agent），
 *   输出收敛成 QuestDef[] 并入 board，并回写 pluginData["quest_defs"] 长期保留。
 *   agent 缺失 / 超时 / 输出不合法 → 兜底 3 条不同类型委托（保证面板永远可用）。 */
/** ★ 本故事实体名册摘要（前端传入）——AI 委托的目标名必须从这里取，
 *  否则模型只能瞎编（实测生成出「灰雾鼠/黑雾残响/失败败草」这类名册里没有的目标）。 */
function buildRosterDigest(roster: any): string {
  const r = roster && typeof roster === "object" ? roster : {};
  const pick = (v: any, n: number) => (Array.isArray(v) ? v.map(String).map((x) => x.trim()).filter(Boolean).slice(0, n) : []);
  const npcs = pick(r.npcs, 20);
  const roles = pick(r.roles, 12);
  const mons = pick(r.monsters, 20);
  const bosses = pick(r.bosses, 10);
  if (!npcs.length && !roles.length && !mons.length && !bosses.length) return "";
  const lines: string[] = ["[本故事实体名册 —— 委托的目标名必须从这里原样取，禁止自造/改写]"];
  if (roles.length) lines.push("故事角色: " + roles.join("、"));
  if (npcs.length) lines.push("路边NPC: " + npcs.join("、"));
  if (mons.length) lines.push("野怪: " + mons.join("、"));
  if (bosses.length) lines.push("BOSS: " + bosses.join("、"));
  return "\n\n" + lines.join("\n");
}

/** ★ AI 委托 desc 泄坐标兜底：模型爱写「走进 Mulberry Forest (58, -24, 7m 内)」——
 *  车队锁段根本出不去，照 desc 走是死路；prompt 已禁，这里再兜一层：
 *  剥掉括号坐标与「走进/前往/抵达 + 专名」短语。 */
function stripDescCoords(desc: any): string {
  let s = str(desc);
  if (!s) return s;
  s = s.replace(/[(（]\s*-?\d+\s*[,，]\s*-?\d+[^)）]*[)）]/g, "");
  s = s.replace(/[(（][^)）]*\d+\s*米[^)）]*[)）]/g, "");
  s = s.replace(/(走进|前往|抵达|到达)\s*[^\s，。；、,;]{2,14}/g, "");
  return s.replace(/\s{2,}/g, " ").trim();
}

async function generateQuestsByAI(s: FieldSurvivalState, ctx: PluginGameContext | undefined, n = 3, roster?: any): Promise<number> {
  const count = Math.max(1, Math.min(6, Math.round(num(n, 3))));
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num(me?.level, 1)));
  let arr: any[] = [];
  let fallbackUsed = false;
  try {
    const run = ctx?.tsApi?.agent?.run
      ? (n: string, i: Record<string, any>) => pluginAgentRun(ctx as any, n, i)
      : undefined;
    if (run) {
      const r: any = await withTimeout(
        run("field-survival-quest-gener", {
          storyDigest: buildStoryDigest(ctx) + buildRosterDigest(roster),
          mapName: str(s.levelName),
          playerLevel: lv,
          count,
          systemPrompt: PROMPT_FIELD_SURVIVAL_QUEST_GENER,
          /** 已发布任务标题，agent 据此避免重复 */
          existingTitles: questList(s).map((q) => str(q.title)).filter(Boolean).slice(0, 40),
        }),
        QUEST_GEN_TIMEOUT_MS,
        "quest-gener agent 超时",
      );
      const out = r?.output;
      const got = Array.isArray(out?.quests) ? out.quests
        : Array.isArray(out) ? out
        : Array.isArray(out?.defs) ? out.defs
        : [];
      if (got.length) arr = got;
    }
  } catch { /* AI 不可用 → 兜底 */ }
  if (!arr.length) {
    // ★ 兜底：3 条不同类型委托（id 按板上已有 QAI 序号递增，保证多次生成不撞 id）
    fallbackUsed = true;
    let aiSeq = 0;
    for (const q of questList(s)) {
      const m = /^QAI(\d+)/.exec(String(q.id));
      if (m) aiSeq = Math.max(aiSeq, Number(m[1]));
    }
    const nid = (k: number) => `QAI${String(aiSeq + k).padStart(2, "0")}`;
    arr = [
      { id: nid(1), title: "清剿周边湮物", type: "kill", objectives: [{ kind: "kill", target: "湮物", count: 5 }] },
      { id: nid(2), title: "采集应急物资", type: "gather", objectives: [{ kind: "gather", target: "木材", count: 4 }] },
      { id: nid(3), title: "探查附近区域", type: "explore", objectives: [{ kind: "explore", map: str(s.levelName), radius: 6, confirm: true }] },
    ];
  }
  const existIds = new Set(questList(s).map((q) => String(q.id)));
  const existTitles = new Set(questList(s).map((q) => str(q.title)));
  const addedDefs: QuestDef[] = [];
  // ★ AI 委托 id 统一走 QAI<序号> 命名空间（2026-12-12 修「可接列表越积越多」）：
  //   模型给的 "Q101" 会与故事委托 id 撞；旧逻辑撞了加时间戳后缀 → 每次生成都是新 id
  //   → 同一批委托无限堆积（实测板上出现 Q101_7260 / Q102_7260 这类后缀 id）。
  let aiSeq = 0;
  for (const q of questList(s)) {
    const m = /^QAI(\d+)/.exec(String(q.id));
    if (m) aiSeq = Math.max(aiSeq, Number(m[1]));
  }
  for (const item of arr) {
    // ★ 2026-12-12 段内口径强制：剥掉 AI 惯性输出的跨图字段（map/mapRaw/x/y/radius/confirm）——
    //   任务栏.md 定稿「任务目标一律在玩家当前路段当场生成」，带 map 的委托会显示
    //   「别处发布」且 arrive 校验指向别的图永远不通过。prompt 已改，这里兜底剥。
    if (item && typeof item === "object") {
      delete item.map;
      if (Array.isArray(item.objectives)) {
        for (const o of item.objectives) {
          if (o && typeof o === "object") { delete o.map; delete o.mapRaw; delete o.x; delete o.y; delete o.radius; }
        }
      }
      // ★ desc 泄坐标 + 限时过短兜底：限时委托 10 分钟就超时失败，玩家中途离开必失败；
      //   下限 30 分钟（18000 tick）。
      if (item.desc) item.desc = stripDescCoords(item.desc);
      const tl = Math.round(num(item.timeLimitTicks, 0));
      if (tl > 0 && tl < 18000) item.timeLimitTicks = 18000;
    }
    // 兜底委托标记 ai-fallback：故事任务表（quest_defs）可用时应被 ensureQuestDefs 让位
    const def = normalizeQuestDef({ ...(item || {}), from: fallbackUsed ? "ai-fallback" : "ai" }, addedDefs.length);
    if (!def) continue;
    // id 统一 QAI 命名空间（递增，不撞故事委托）
    def.id = `QAI${String(++aiSeq).padStart(2, "0")}`;
    existIds.add(String(def.id));
    // 同标题已在板上（含兜底委托重复点击）→ 跳过，不再堆一模一样的任务
    if (existTitles.has(str(def.title))) continue;
    existTitles.add(str(def.title));
    if (!Array.isArray(s.questBoard)) s.questBoard = [];
    s.questBoard.push(def);
    addedDefs.push(def);
  }
  // ★ ③ AI 委托落库：跨会话长期保留（下次进游戏 ensureQuestDefs 会读回）
  await persistQuestDefs(ctx, addedDefs);
  return addedDefs.length;
}

/** ★ AI 回答任务详情 / 玩家追问（结果写 s.questAiText） */
async function askQuestByAI(s: FieldSurvivalState, ctx: PluginGameContext | undefined, def: QuestDef, question: string): Promise<string> {
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num(me?.level, 1)));
  const p = (s.quests || {})[String(def.id)];
  const prog = (def.objectives || [])
    .map((o) => `${o.kind}:${str(o.target) || ""} ${p ? objHave(o, p) : 0}/${objNeed(o)}`)
    .join("；");
  const prompt =
    `任务：${def.title}（${def.type}）\n描述：${str(def.desc)}\n进度：${prog || "未接取"}\n` +
    `奖励：${num(def.reward?.exp, 0)}exp / ${num(def.reward?.money, 0)}金\n` +
    `玩家问题：${question || "这个任务该怎么做？给我一点提示。"}\n` +
    `用任务板/雇主的口吻回答，不超过 80 字，只输出回答本身。`;
  try {
    if (!ctx?.tsApi?.agent) return "（任务板没人应答——宿主未接入 AI）";
    const r = await withTimeout(
      pluginAgentRun(ctx as any, "task-speaker-agent", {
        npcId: "quest_board",
        npcName: "任务板",
        npcCard: { id: "quest_board", name: "任务板", roleType: "npc", level: lv, description: str(def.desc) || "张贴委托的木牌" },
        isNeutral: true,
        userText: prompt,
        lastResp: null,
        mode: "response",
        context: { storyDigest: buildStoryDigest(ctx), playerLevel: lv },
      }),
      QUEST_AGENT_TIMEOUT_MS,
      "quest agent 超时",
    );
    const t = String(r?.output?.text || "").trim();
    return t || "（任务板沉默了一会，什么也没说）";
  } catch {
    return "（任务板没人应答——AI 超时或不可用）";
  }
}

/** ★ 野怪击杀奖励③：问 AI「吸收暗核后获得什么技能」，写进 skillMeta + 参数卡技能列表。
 *  · 有 `s.skillPool` → AI 只从池里挑一个（故事一致性最好）
 *  · 无池 → AI 按故事自由生成一个（字段仍被收敛进合法枚举）
 *  · AI 不可用 / 超时 / 输出不合法 → 兜底随机（池内优先，其次 CORE_FALLBACK_SKILLS）
 *  · 已拥有同名技能 → 不重复占格，改为 lv+1（威力 ×1.25） */
async function grantCoreSkill(s: FieldSurvivalState, ctx?: PluginGameContext): Promise<string> {
  const pool = Array.isArray(s.skillPool)
    ? Array.from(new Set(s.skillPool.map((x) => cleanSkillName(x).slice(0, 12)).filter(Boolean)))
    : [];
  const me = playerEntity(s);
  const lv = Math.max(1, Math.round(num(me?.level, 1)));
  const prompt = pool.length
    ? `宿主吸收了一枚暗核。请只从下列技能里选一个最契合当前处境的，只输出这一个技能名，不要任何解释文字：\n${pool.map((n) => "- " + n).join("\n")}`
    : `宿主吸收了一枚暗核，湮源要赋予宿主一项新技能。只输出一个 JSON 对象，不要任何解释文字：\n{"name":"技能名(不超过12个字)","power":30到80的整数,"cost":0到20的整数,"cd":30到120的整数,"type":"atk或heal或buff","range":"melee或ranged","effects_type":"dark或fire或water或thunder或wind或earth或metal或wood或light或poison或bleed或normal","desc":"一句描述"}`;

  let picked = "";
  let meta: Record<string, any> | null = null;
  try {
    if (ctx?.tsApi?.agent) {
      const r = await withTimeout(
        pluginAgentRun(ctx as any, "task-speaker-agent", {
          npcId: "core",
          npcName: "湮源",
          npcCard: { id: "core", name: "湮源", roleType: "npc", level: lv, description: "寄生在宿主体内的湮源意识体，解析暗核并把力量赋予宿主" },
          isNeutral: false,
          userText: prompt,
          lastResp: null,
          mode: "response",
          context: { storyDigest: buildStoryDigest(ctx), playerLevel: lv },
        }),
        CORE_AGENT_TIMEOUT_MS,
        "core agent 超时",
      );
      const raw = String(r?.output?.text || "")
        .replace(/^\s*```[a-zA-Z]*\s*/, "")
        .replace(/\s*```\s*$/, "")
        .trim();
      if (raw) {
        try {
          const j = JSON.parse(raw);
          if (j && str((j as any).name)) { picked = cleanSkillName((j as any).name).slice(0, 12); meta = j as Record<string, any>; }
        } catch { /* 不是 JSON → 纯文本 */ }
        if (!picked && pool.length) {
          // ★ 有池时池内匹配；纯描述文字（"暗核已解析……宿主"）一律不收
          //   之前会把整段描述截 12 字当技能名 → 出现"暗核已解析......宿主"这种诡异条目
          picked = pool.find((n) => raw.includes(n)) || "";
        }
        if (!picked && !pool.length) {
          // ★ 仅在无池（自由生成）时才接受纯文本第一行作为技能名
          picked = cleanSkillName(raw.split(/\n/)[0]).slice(0, 12);
        }
      }
    }
  } catch { /* AI 不可用 / 超时 → 走兜底 */ }

  if (pool.length && !pool.includes(picked)) picked = "";   // 有池时绝不接受池外名字
  if (!picked) {
    picked = pool.length
      ? (pool[Math.floor(rnd(0, pool.length))] || "")
      : (CORE_FALLBACK_SKILLS[Math.floor(rnd(0, CORE_FALLBACK_SKILLS.length))] || "碎石击");
  }
  if (!picked) return "";

  const key = skillKey(picked);
  const prevMeta = ((s.skillMeta || {}) as Record<string, any>)[key] || {};
  const prevSlot = (s.skills || []).find((k) => skillKey(k.name) === key);
  const base = inferSkillType(picked);
  const isUp = !!prevSlot;
  const newLv = Math.max(1, Math.round(num(prevSlot?.lv, num(prevMeta.lv, 1))) + (isUp ? 1 : 0));
  const basePower = num(prevMeta.power, isUp ? num(prevSlot?.power, 12) : 12 + Math.floor(rnd(0, 10)));
  const m = {
    power: Math.max(1, Math.round(num(meta?.power, isUp ? basePower * 1.25 : basePower))),
    cost: Math.max(0, Math.round(num(meta?.cost, num(prevMeta.cost, isUp ? num(prevSlot?.cost, 0) : 0)))),
    cd: Math.max(1, Math.round(num(meta?.cd, num(prevMeta.cd, isUp ? num(prevSlot?.cd, 24) : 24 + Math.floor(rnd(0, 18)))))),
    type: (["atk", "heal", "buff"] as const).includes(String(meta?.type) as any) ? String(meta?.type) : (prevMeta.type || base.type),
    range: String(meta?.range) === "ranged" ? "ranged" : (prevMeta.range || base.range),
    lv: newLv,
    buff_type: BUFF_TYPES.includes(String(meta?.buff_type)) ? String(meta?.buff_type) : (prevMeta.buff_type || ""),
    effects_type: typeof meta?.effects_type === "string" ? meta.effects_type : (prevMeta.effects_type || ""),
  };
  s.skillMeta = { ...(s.skillMeta || {}), [key]: m };

  // 参数卡「技能」只存名字列表：已有 → 替换成新 lv 注记；没有 → 追加
  const card = (s.playerCard || {}) as Record<string, any>;
  const flat: string[] = [];
  (Array.isArray(card.skills) ? card.skills : []).forEach((x: any) => {
    if (typeof x === "string") splitSkillList(x).forEach((p: string) => { if (cleanSkillName(p)) flat.push(p.trim()); });
    else { const n = str(x?.name); if (n) flat.push(n); }
  });
  const annotated = newLv > 1 ? `${picked}（lv${newLv}）` : picked;
  const at = flat.findIndex((x) => skillKey(x) === key);
  if (at >= 0) flat[at] = annotated; else flat.push(annotated);
  patchCard(s, { skills: flat });   // patchCard 内部会自动 s.skills = buildSkills(...)

  const tLabel = m.type === "heal" ? "治疗" : m.type === "buff" ? `强化(${m.buff_type || "-"})` : (m.range === "ranged" ? "远程" : "近战");
  pushEvent(s, isUp ? `暗核共鸣：「${picked}」提升至 lv${newLv}（${tLabel}）` : `暗核解析完成：习得「${picked}」（${tLabel}·lv${newLv}）`);
  if (me) {
    floater(s, isUp ? `${picked} lv${newLv}` : `习得 ${picked}`, me.x, me.y - 3);
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor(m.effects_type, "#9CCFFF"), icon: effectIcon(m.effects_type), size: 1.0 });
  }
  return isUp ? `，「${picked}」提升至 lv${newLv}` : `，湮源解析出技能「${picked}」`;
}

function useBagItem(s: FieldSurvivalState, name: string): string {
  const me = playerEntity(s);
  if (!me || !me.alive) return "角色不可用";
  const card = (s.playerCard || {}) as Record<string, any>;
  const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
  const it = bag.find((x) => x.name === name);
  if (!it || it.count <= 0) return `「${name}」不在背包中`;
  // ★ 斧头破坏模式：使用斧类物品 → 进入破坏模式（不消耗、不攻击）
  if (AXE_RE.test(it.name)) {
    s.axeMode = true;
    pushEvent(s, `举起斧头：点击前方障碍物可进行破坏（使用其他技能/物品会收起斧头）`);
    return `举起斧头，进入破坏模式`;
  }
  // ★ 使用了其他物品 → 收起斧头
  s.axeMode = false;
  const t = it.type || "heal";
  (me as any).actionBobMs = 300;
  floater(s, `使用 ${it.name}`, me.x, me.y - 1.7);
  let consumed = true;
  let msg = `使用 ${it.name}`;
  if (isCoreItem(s, it)) {
    // ★ 野怪击杀奖励②：核类物品（暗核）→ 吸收：给经验 + 有概率触发 AI 判定「获得什么技能」
    //   技能本身由 handle_action 在本次请求里异步问 AI 后写入（_pendingCoreGrant 标记）
    gainPlayerExp(s, CORE_USE_EXP);
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor((it as any).effects_type, "#9CCFFF"), icon: effectIcon((it as any).effects_type), size: 1.0 });
    floater(s, `+${CORE_USE_EXP}exp`, me.x, me.y - 2.6);
    pushEvent(s, `吸收 ${it.name}，+${CORE_USE_EXP} 经验`);
    msg += `，湮源吸收 +${CORE_USE_EXP} 经验`;
    if (Math.random() < CORE_SKILL_P) (s as any)._pendingCoreGrant = true;
  } else if (t === "heal") {
    const heal = it.heal || defaultHeal(it.name, it.kind);
    const before = me.hp;
    if (heal > 0) me.hp = clamp(me.hp + heal, 0, me.maxHp);
    pushVfx(s, { kind: "heal_ring", entityId: me.id, x: me.x, y: me.y, life: 18, total: 18, color: effectColor(it.effects_type, "#7CFFB2"), icon: effectIcon(it.effects_type), size: 1.0 });
    if (heal > 0) { floater(s, `+${Math.round(me.hp - before)}`, me.x, me.y - 2.6); msg += `，恢复 ${Math.round(me.hp - before)} 生命`; }
    // ★ 2026-12-12 驾驶/乘坐补血：治疗量同时分给载具 + NPC 驾驶员 + 车上乘客
    msg += healRideGroup(s, heal, it.effects_type);
  } else if (t === "buff") {
    pushVfx(s, { kind: "buff_ring", entityId: me.id, x: me.x, y: me.y, life: 30, total: 30, color: effectColor(it.effects_type, "#9CCFFF"), icon: effectIcon(it.effects_type), size: 1.0 });
    // ★ V2：施加 buff → 头顶绿色徽章（圈内=物品的 effects_type 图标，无则「buff」）
    applyBuff(s, me, { name: it.name, icon: effectIcon(it.effects_type) });
    if (it.buff_type) msg += `（${it.buff_type}）`;
  } else {
    // atk / attribute：普攻效果；attribute 是纯属性点，使用不消耗但有小跳 + 普攻特效
    // ★ V2：物品也支持攻击形状（circle / cone）——cone 时命中受朝向限制
    // ★ V2_2 射程分离：近战物品 2m / 远程物品 4m（判定与指示区同源）
    const itShape = attackShapeOf(it);
    const itRange = attackRangeOf(it);
    const itFacing = num((me as any).facing, 0);
    const targets = s.entities.filter((e) => e.side === "enemy" && e.alive
      && inAttackRange(itShape, me.x, me.y, itFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, itRange));
    // ★ V2：物品命中也出攻击范围指示区
    pushRangeIndicator(s, {
      shape: itShape, x: me.x, y: me.y, radius: itRange,
      facing: itFacing, halfAngleDeg: CONE_HALF_ANGLE_DEG,
      icon: effectIcon(it.effects_type),
    });
    if ((it.range || "melee") === "ranged" && targets[0]) {
      pushVfx(s, { kind: "fireball", entityId: me.id, targetEntityId: targets[0].id, x: me.x, y: me.y, targetX: targets[0].x, targetY: targets[0].y, facing: me.facing, life: 16, total: 16, color: effectColor(it.effects_type, "#ff6a00"), icon: effectIcon(it.effects_type), size: 1.0 });
    } else {
      pushVfx(s, { kind: "slash_arc", entityId: me.id, x: me.x, y: me.y, facing: me.facing, life: 12, total: 12, color: effectColor(it.effects_type, "#fff"), icon: effectIcon(it.effects_type), size: 1.6 });
    }
    if (num(it.power, 0) > 0 && targets.length) {
      // ★ V2：致伤来源 = 该物品（头顶徽章圈内显示物品的 effects_type 图标）
      damage(s, targets[0], num(it.power, 0), me, { icon: effectIcon(it.effects_type), label: it.name });
      msg += `，命中 ${targets[0].name}`;
    }
    if (t === "attribute") { consumed = false; msg += `（属性点 ${it.attribute_type || "-"}+${it.attribute_value || 0}）`; }
  }
  let nextBag = bag;
  if (consumed) {
    const dur = Math.round(num(it.durability, -1));
    if (dur < 0) {
      // ★ 永久（durability=-1）：不扣物品，不扣耐久，剩余继续用
      //   历史 bug：dur<=0 走统一 count-1 → 永久品被当成一次性消耗，用一次就没了
      //   现在明确三档语义：
      //     dur < 0  → 永久（不消耗）
      //     dur = 0  → 一次性物品（每次使用 count -1）
      //     dur > 0  → 有限耐久（同一件内 left 递减，left 用尽才 count -1 换新）
      nextBag = bag;
    } else if (dur === 0) {
      nextBag = bag
        .map((x) => (x.name === it.name ? { ...x, count: x.count - 1 } : x))
        .filter((x) => x.count > 0);
    } else {
      let left = Math.round(num(it.durabilityLeft, dur));
      left -= 1;
      if (left <= 0) {
        nextBag = bag
          .map((x) => (x.name === it.name ? { ...x, count: x.count - 1 } : x))
          .filter((x) => x.count > 0);
        setItemDurLeft(s, it.name, dur); // 换上新的一件，耐久重置
        pushEvent(s, `${it.name} 耐久耗尽，损毁 1 个`);
      } else {
        setItemDurLeft(s, it.name, left);
        pushEvent(s, `${it.name} 耐久 ${left}/${dur}`);
      }
    }
  }
  patchCard(s, { items: serializeBag(nextBag, card.items) });
  applyBagAttributes(s);
  return msg;
}

function playerEntity(s: FieldSurvivalState): Entity | undefined {
  return s.entities.find((e) => e.side === "player");
}

/** ★ 2026-12-12 驾驶/乘坐群体补血（用户口径：驾驶补血应该补载具的血和驾驶员和乘客的血）：
 *  治疗量同时分给 载具实体 + NPC 驾驶员（乘坐态）+ 车上乘客（board 上报的 passengersTemp 镜像）。
 *  玩家自身由调用点已回；返回附加文案（无 riding → 空串）。 */
function healRideGroup(s: FieldSurvivalState, heal: number, effectsType: unknown): string {
  if (!(heal > 0)) return "";
  const ride = (s as any).vehicleRide as { vehicleId?: string; mode?: string; driverNpc?: string | null; passengers?: string[] } | null;
  if (!ride?.vehicleId) return "";
  let extra = "";
  const healOne = (t: Entity, isVeh: boolean): void => {
    if (!t || t.alive === false || !(t.hp < t.maxHp)) return;
    const before = t.hp;
    t.hp = clamp(t.hp + heal, 0, t.maxHp);
    const got = Math.round(t.hp - before);
    if (!(got > 0)) return;
    pushVfx(s, { kind: "heal_ring", entityId: t.id, x: t.x, y: t.y, life: 18, total: 18, color: effectColor(effectsType, "#7CFFB2"), icon: effectIcon(effectsType), size: 1.0 });
    floater(s, `+${got}`, t.x, t.y - (isVeh ? 2.2 : 2.6), { kind: "heal", color: "#7CFFB2" });
    extra += `，${isVeh ? "载具" : t.name || "同伴"}恢复 ${got}`;
  };
  const veh = s.entities.find((e) => e.id === `veh_${ride.vehicleId}` && (e as any).side === "vehicle" && e.alive !== false);
  if (veh) healOne(veh as Entity, true);
  if (ride.driverNpc) {
    const dn = s.entities.find((e) => String(e.id) === String(ride.driverNpc) || String((e as any).uid || "") === String(ride.driverNpc));
    if (dn) healOne(dn as Entity, false);
  }
  for (const uid of Array.isArray(ride.passengers) ? ride.passengers : []) {
    const p = s.entities.find((e) => String((e as any).uid || "") === String(uid) || String(e.id) === String(uid));
    if (p) healOne(p as Entity, false);
  }
  return extra;
}

/** 写回宿主 + 本地参数卡同步（patch 含 items / skills 时同步快捷栏） */
function patchCard(s: FieldSurvivalState, patch: Record<string, any>): void {
  const card = { ...((s.playerCard || {}) as Record<string, any>), ...patch };
  s.playerCard = card;
  s.writeback = { ...((s.writeback || {}) as Record<string, any>), ...patch };
  s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
  if (Array.isArray(patch.items)) { s.items = buildItems(card, QUICKBAR_PAGE_SIZE, s.itemMeta); clampQuickbarPages(s); }
  if (Array.isArray(patch.skills)) { s.skills = buildSkills(card, QUICKBAR_PAGE_SIZE, s.skillMeta); clampQuickbarPages(s); }
}

/* ============================================================
   ★ 金币账本统一（2026-12-15 修「任务提示奖励金币，但角色卡金币没增加」）
   ------------------------------------------------------------
   根因：车队插件历史上存在**两本独立的账**——
     · 账本 A `s.money`（插件 state 里的「瓶盖」）：击杀赏金 / 开箱 / 任务奖励**往这里加**；
       NPC 交易也从这里扣。
     · 账本 B `playerCard.money`（宿主角色卡金币）：**商城 / 载具 / 召唤任务板从这里扣**，
       只有「卖车 / 卖技能 / 暗核吸收」才往这里加。
   → 任务赚的钱进了 A、花钱却扣 B → **角色卡金币只出不进**，赚的钱还花不出去。

   修法（统一成一本）：
     · **唯一账本 = 账本 B `playerCard.money`**（消费侧本来就在用它，且它是宿主权威）；
     · `s.money` 降级为**镜像**（HUD 与 NPC 交易面板仍读它，但不再独立增减）；
     · 老存档归一：取两本**较大值**写进 B（不扣玩家已赚的钱），之后两本恒等。
   ============================================================ */

/** 当前金币（唯一账本：宿主角色卡 playerCard.money） */
function goldOf(s: FieldSurvivalState): number {
  return Math.round(num((s as any)?.playerCard?.money, 0));
}

/** 同步镜像（s.money ← 角色卡金币）。改钱后必须调它，保证 HUD 与交易面板显示一致。 */
function syncGoldMirror(s: FieldSurvivalState): number {
  s.money = goldOf(s);
  return s.money;
}

/** 加钱（进唯一账本 = 角色卡金币），返回当前总额 */
function grantGold(s: FieldSurvivalState, amount: number): number {
  const add = Math.max(0, Math.round(num(amount, 0)));
  if (!add) return syncGoldMirror(s);
  patchCard(s, { money: goldOf(s) + add });
  return syncGoldMirror(s);
}

/** 扣钱（从唯一账本 = 角色卡金币扣）；不够返回 null（不扣） */
function spendGold(s: FieldSurvivalState, amount: number): number | null {
  const cost = Math.max(0, Math.round(num(amount, 0)));
  const cur = goldOf(s);
  if (cur < cost) return null;
  patchCard(s, { money: cur - cost });
  syncGoldMirror(s);
  return cur - cost;
}

/**
 * ★ 老存档金币账本归一（每局开始时跑一次）。
 *   取两本**较大值**写进角色卡 —— 方向对玩家有利（任务赚的钱变成能花的钱），
 *   不会「钱变少」；偏差只在玩家已花过账本 A 的钱时略有出入（幅度很小）。
 */
function normalizeGoldLedger(s: FieldSurvivalState): { raised: boolean; delta: number } {
  const card = goldOf(s);
  const legacy = Math.round(num(s.money, 0));
  let delta = 0;
  if (legacy > card) {
    delta = legacy - card;
    patchCard(s, { money: legacy });
  }
  syncGoldMirror(s);
  return { raised: delta > 0, delta };
}

/** 宿主注入的参数卡若被外部改动，以宿主为准（保证与动态参数卡同步）
 *  ★ 2026-10-19 修复（刷新丢物品的根因）：
 *    ctx.playerCard 是「开局快照」——商城买卖 / 暗核吸收 / 技能卖出只写插件自己的
 *    sys_state 与 s.playerCard，服务端卡永远不知道这些操作。若每次同步都整体以 ctx
 *    为准，刷新后 restoreSys 刚恢复出来的物品、扣掉的金币、卖掉的技能会被立刻冲回
 *    旧值（dev-host 实测：买完 9 件/86323 金 → 刷新变回 8 件/86418 金；
 *    卖出技能也会在下一个 tick 原地复活）。
 *    字段归属规则：
 *      ① items / money / skills 归插件会话所有 —— 已恢复存档时以 s 为准
 *         （s 连该字段都没有时才退回 ctx）；
 *      ② level / exp / hp / mp 等剧情字段仍以 ctx 为准
 *         （AI 剧情直接改角色卡 → 回灌玩家实体，这是既有设计）。
 */
function syncCardFromContext(s: FieldSurvivalState, ctx?: PluginGameContext): void {
  const card = (ctx?.playerCard || {}) as Record<string, any>;
  if (!card || !Object.keys(card).length) return;
  const cur = (s.playerCard || {}) as Record<string, any>;
  const restored = (s as any)._sysRestored === true;
  const cardItems = Array.isArray(card.items) ? card.items.length : 0;
  const curItems = Array.isArray(cur.items) ? cur.items.length : 0;
  if (!restored && cardItems === 0 && curItems > 0) {
    // 未恢复存档但 s 已有物品（本会话刚买过）→ 同样保留，别被空卡冲掉
    return;
  }
  // 已恢复存档：以 ctx 为底（剧情字段），但 items/money/skills 用 s 的（插件经济权威）
  const base: Record<string, any> = restored ? { ...card } : { ...(card as Record<string, any>) };
  // ★ V2_2（2026-11-14）：物品名清洗（毒名自愈）—— ctx 参数卡的物品名可能被
  //   「往返拼接注记」膨胀到 7.3MB（实测「北境烈酒（致幻中和剂）」×46万层），
  //   原样进 state.playerCard → 每帧 sig() 对比都要 stringify 7MB×2 + 每条消息
  //   回推 24MB → 主线程被吃光。这里把 base.items 每项过 parseItemRaw（内含
  //   cleanItemName）重建简洁串 → state 自愈且不再震荡。
  if (Array.isArray(base.items)) {
    // ★ 毒检测改零 stringify（2026-11-14 修复「一进去就卡」）：原来每 tick 对
    //   base.items 做 beforeLen/afterLen 两次 JSON.stringify —— 毒卡（7.3MB）时
    //   每 tick 白扫 2×7.3MB；且这段在 sig 短路之前，state 已自愈也照样跑。
    //   改为近似体积（字符串项取 .length，O(1)），仅当存在 >4KB 超长条目时才
    //   认定毒卡并写 writeback —— 正常卡全程零 stringify。
    let beforeLen = 0;
    let hasLong = false;
    for (const x of base.items) {
      const L = typeof x === "string" ? x.length : (x && typeof x === "object" ? String(x?.name ?? "").length + 64 : 16);
      beforeLen += L;
      if (L > 4096) hasLong = true;
    }
    base.items = base.items.map((x: any) => {
      const p = parseItemRaw(x);
      if (!p.name) return x;
      const d = p.desc ? `（${p.desc}）` : "";
      return p.count > 1 ? `${p.name}×${p.count}${d}` : d ? `${p.name}${d}` : p.name;
    });
    // ★ 清洗发现毒数据（体积骤降 > 50KB）→ 主动写 writeback：宿主消费后把清洗结果
    //   写回服务器参数卡 → **第一次 tick 即自愈**（不等玩家第一次操作）
    if (hasLong) {
      const afterLen = base.items.reduce((n: number, x: any) => n + (typeof x === "string" ? x.length : 64), 0);
      if (beforeLen - afterLen > 50000) {
        s.writeback = { ...((s.writeback || {}) as Record<string, any>), items: base.items };
        pushEvent(s, `检测到参数卡物品数据异常膨胀（${Math.round(beforeLen / 1024)}KB），已自动清洗修复`);
      }
    }
  }
  if (restored) {
    if (Array.isArray(cur.items)) base.items = cur.items;
    if (cur.money != null) base.money = cur.money;
    if (Array.isArray(cur.skills) && cur.skills.length) base.skills = cur.skills;
  }
  const sig = (c: any) => JSON.stringify([
    c?.items ?? null, c?.money ?? null, c?.skills ?? null,
    c?.level ?? null, c?.exp ?? null, c?.hp ?? null, c?.mp ?? null,   // ★ 等级系统字段
  ]);
  if (sig(base) === sig(cur)) return;
  // ★ 技能排序：宿主下发的参数卡可能还没收到写回（顺序是旧的），
  //   先用持久化的 skillOrder 还原再 build，避免排序被冲掉。
  //   这里只对 skills 做浅拷贝，避免改到宿主 context 对象本身。
  let cardForBuild: Record<string, any> = base;
  if (Array.isArray(s.skillOrder) && s.skillOrder.length) {
    cardForBuild = { ...base };
    applyCardSkillOrder(cardForBuild, s.skillOrder);
  }
  s.playerCard = cardForBuild;
  s.items = buildItems(cardForBuild, QUICKBAR_PAGE_SIZE, s.itemMeta);
  s.skills = buildSkills(cardForBuild, QUICKBAR_PAGE_SIZE, s.skillMeta);
  clampQuickbarPages(s);
  // ★ 等级系统：AI 剧情在角色卡上直接改动的 等级/经验/HP/MP 回灌到玩家实体（数据一致性）
  const me = playerEntity(s);
  if (me) {
    if (card.level != null) me.level = Math.max(1, Math.round(num(card.level, me.level)));
    if (card.exp != null) s.exp = Math.max(0, Math.round(num(card.exp, s.exp)));
    if (card.hp != null) {
      // ★ 2026-12-11 满血复活：宿主卡 hp<=0（死亡残留）不回灌 0 血——否则会把
      //   initPlayerFromCard 的满血覆盖回 0，玩家卡死在 alive=true/hp=0/phase=playing。
      //   检测到残留时反向 patchCard（走 s.writeback 回写宿主卡）把残留修掉，
      //   下一拍 syncCardFromContext 的 sig 对账即稳定，不再反复触发。
      const chp = Math.round(num(card.hp, me.hp));
      if (chp > 0) {
        me.hp = Math.max(0, chp);
      } else {
        patchCard(s, { hp: Math.round(me.hp), maxHp: Math.round(me.maxHp), mp: Math.round(me.mp), maxMp: Math.round(me.maxMp) });
      }
    }
    if (card.mp != null) me.mp = Math.max(0, Math.round(num(card.mp, me.mp)));
    refreshPlayerExpFields(s);
  }
}

/* ============================================================
   ★ 程序生成实体形象（2026-10-20）：不调图片模型，本地按提示词画一张像素小人。
   · 纯 TS：手写 PNG 编码（zlib store + CRC32），零运行时依赖
   · 关键词上色（发色/衣服/肤色）+ 提示词种子随机（同词同图，异词异图）
   · 用于「程序生成」按钮；AI 生成失败不再有 mock 兜底 → 直接报错
   ============================================================ */

/** ★ 2026-12-12 Buffer 浏览器垫片：dev-host 的 handle_action 跑在**页面上下文**（无 Node Buffer），
 *  renderSpriteProgrammatically 的 PNG 编码器整套依赖 Buffer → 程序生成报「Buffer is not defined」。
 *  这里补一个最小垫片（alloc、from、concat、subarray、writeUInt 系列、copy、toString base64）；
 *  Node 环境（部署机后端）有真 Buffer，垫片不生效，零影响。 */
if (typeof (globalThis as any).Buffer === "undefined") {
  class MiniBuffer extends Uint8Array {
    static alloc(n: number): any { return new MiniBuffer(n); }
    static concat(list: any[]): any {
      const total = list.reduce((n: number, x: any) => n + x.length, 0);
      const out = new MiniBuffer(total);
      let off = 0;
      for (const x of list) { out.set(x, off); off += x.length; }
      return out;
    }
    static from(src: any, enc?: any, off?: any): any {
      if (typeof src === "string") {
        const arr = new Uint8Array(src.length);
        for (let i = 0; i < src.length; i++) arr[i] = src.charCodeAt(i) & 0xff;
        return new MiniBuffer(arr);
      }
      return new MiniBuffer(src, enc || 0, off === undefined ? src.byteLength : off);
    }
    subarray(a: number, b?: number): any {
      return new MiniBuffer(this.buffer, this.byteOffset + a, (b === undefined ? this.length : b) - a);
    }
    writeUInt16LE(v: number, off: number): void { this[off] = v & 0xff; this[off + 1] = (v >>> 8) & 0xff; }
    writeUInt32BE(v: number, off: number): void {
      this[off] = (v >>> 24) & 0xff; this[off + 1] = (v >>> 16) & 0xff;
      this[off + 2] = (v >>> 8) & 0xff; this[off + 3] = v & 0xff;
    }
    copy(target: any, targetOff: number): number { target.set(this, targetOff); return this.length; }
    toString(enc: string): string {
      if (enc !== "base64") return "";
      let bin = "";
      const CH = 0x8000;
      for (let i = 0; i < this.length; i += CH) {
        const sub = this.subarray(i, Math.min(i + CH, this.length));
        for (let j = 0; j < sub.length; j++) bin += String.fromCharCode(sub[j]);
      }
      return btoa(bin);
    }
  }
  (globalThis as any).Buffer = MiniBuffer;
}

/** zlib store 格式（deflate BTYPE=00 不压缩）：zlib header + stored blocks + adler32。
 *  PNG IDAT 允许 store deflate → 免去 node:zlib / CompressionStream 依赖，
 *  后端 node 与 dev-host 浏览器两端都能同步出图。96px 图 store 后约 50KB，可接受。 */
function adler32(buf: Buffer): number {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}
function zlibStore(raw: Buffer): Buffer {
  const chunks: Buffer[] = [Buffer.from([0x78, 0x01])];
  // stored block 每块最多 65535 字节
  for (let off = 0; off < raw.length; off += 65535) {
    const slice = raw.subarray(off, Math.min(off + 65535, raw.length));
    const final = off + 65535 >= raw.length ? 1 : 0;
    const head = Buffer.alloc(5);
    head[0] = final; // BFINAL + BTYPE=00
    head.writeUInt16LE(slice.length, 1);
    head.writeUInt16LE(~slice.length & 0xffff, 3);
    chunks.push(head, slice);
  }
  const ad = Buffer.alloc(4);
  ad.writeUInt32BE(adler32(raw), 0);
  chunks.push(ad);
  return Buffer.concat(chunks);
}
/** PNG 最小编码器：RGBA 像素数组 → PNG data:URL（filter 0 + zlib store） */
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePngDataUrl(width: number, height: number, rgba: Uint8Array): string {
  // 每行前置 filter byte 0
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibStore(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** 提示词 → 种子（djb2）+ mulberry32 PRNG：同提示词稳定出同一张 */
function spritePromptRng(prompt: string): () => number {
  let h = 5381;
  for (let i = 0; i < prompt.length; i++) h = ((h << 5) + h + prompt.charCodeAt(i)) | 0;
  let a = (h ^ 0x9e3779b9) >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 提示词关键词 → 颜色（找不到关键词就随机取色板） */
const SPRITE_PALETTES: Record<string, string[]> = {
  hair: {
    银发: ["#d8d8e8", "#c0c0d8"], 白发: ["#f0f0f0"], 金发: ["#e8c84a", "#d4a836"], 黄发: ["#e8c84a"],
    黑发: ["#2a2a35"], 蓝发: ["#3a6ac8", "#2a55b0"], 红发: ["#c8402a"], 棕发: ["#8a5a32"], 褐发: ["#8a5a32"],
    绿发: ["#3aa85a"], 紫发: ["#8a4ac8"], 粉发: ["#e88ab0"], 灰发: ["#9a9aa8"],
  },
  cloth: {
    黑衣: ["#26262e", "#1c1c24"], 白衣: ["#e8e8e8"], 红衣: ["#b03028"], 蓝衣: ["#2a4aa0"],
    绿衣: ["#2a7a42"], 法袍: ["#4a3a8a", "#3a2a7a"], 皮甲: ["#7a5230"], 布衣: ["#8a7a5a"],
    铠甲: ["#8a8a96"], 重甲: ["#6a6a78"], 长袍: ["#4a4a6a"], 游侠: ["#3a5a3a"], 法师: ["#4a3a8a"],
  },
};
function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.replace("#", ""), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/**
 * 按提示词程序化画 96×96 像素小人（4x chunky → 画布按 96 逻辑像素画，导出 96px）。
 * 结构参考 Rotten-Soup 预选形象：正面站姿，头/身/腿分块 + 1px 描边感。
 */
function renderSpriteProgrammatically(prompt: string): string {
  const W = 96, H = 96;
  const rng = spritePromptRng(prompt);
  const pick = (arr: string[]): string => arr[Math.floor(rng() * arr.length)] || arr[0];
  let hair = "#5a4632", cloth = "#3a5a3a";
  const lower = prompt;
  for (const [k, v] of Object.entries(SPRITE_PALETTES.hair)) { if (lower.includes(k)) { hair = pick(v); break; } }
  for (const [k, v] of Object.entries(SPRITE_PALETTES.cloth)) { if (lower.includes(k)) { cloth = pick(v); break; } }
  const skinHex = ["#e8b88a", "#d8a878", "#c89868"][Math.floor(rng() * 3)];
  const hairC = hexToRgb(hair), clothC = hexToRgb(cloth), skinC = hexToRgb(skinHex);
  const edgeC: [number, number, number] = [24, 24, 30];
  const px = new Uint8Array(W * H * 4);
  const set = (x: number, y: number, c: [number, number, number]): void => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
  };
  const rect = (x0: number, y0: number, w: number, h: number, c: [number, number, number]): void => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, c);
  };
  // —— 头（16,14 → 30x26）+ 描边
  rect(16, 14, 30, 26, hairC);
  // 脸（头发覆盖上半，露脸区）
  rect(20, 26, 22, 12, skinC);
  // 刘海：头顶 3-4 行全发色 + 两侧鬓角
  rect(16, 14, 30, 8, hairC);
  rect(16, 22, 5, 12, hairC);
  rect(41, 22, 5, 12, hairC);
  // 眼睛（2px 深色）+ 嘴
  rect(25, 31, 3, 3, edgeC);
  rect(34, 31, 3, 3, edgeC);
  rect(29, 36, 4, 1, [122, 58, 58]);
  // —— 身体（衣服，18,42 → 26x26），手臂两侧用衣色加深
  rect(18, 42, 26, 26, clothC);
  rect(14, 44, 5, 16, clothC);   // 左臂
  rect(43, 44, 5, 16, clothC);   // 右臂
  rect(14, 58, 5, 4, skinC);     // 左手
  rect(43, 58, 5, 4, skinC);     // 右手
  // 衣领高光
  rect(26, 42, 10, 2, [Math.min(255, clothC[0] + 50), Math.min(255, clothC[1] + 50), Math.min(255, clothC[2] + 50)]);
  // 腰带
  rect(18, 54, 26, 3, edgeC);
  // —— 腿（20,68 → 8x14 / 34,68 → 8x14）+ 鞋
  rect(20, 68, 8, 14, edgeC);
  rect(34, 68, 8, 14, edgeC);
  rect(19, 82, 10, 5, [70, 50, 34]);
  rect(33, 82, 10, 5, [70, 50, 34]);
  // —— 噪点纹理（衣/发 8% 概率暗化，出布料颗粒感）
  for (let y = 14; y < 84; y++) {
    for (let x = 14; x < 48; x++) {
      if (rng() < 0.08) {
        const i = (y * W + x) * 4;
        if (px[i + 3] === 255) { px[i] = Math.max(0, px[i] - 22); px[i + 1] = Math.max(0, px[i + 1] - 22); px[i + 2] = Math.max(0, px[i + 2] - 22); }
      }
    }
  }
  return encodePngDataUrl(W, H, px);
}

/** ★ 实体形象：调后端生图 agent 生成一张角色形象图
 *
 *  input 契约（与后端 PluginAgentRunner 的 sprite 分支对齐）：
 *    { prompt, refImages: string[]（data:URL / http(s)，≤3 张）, size, aspectRatio }
 *  返回 { url } 或 { image } 或 { base64 }；纯 base64 由这里补 data:URL 前缀。
 *
 *  说明：插件侧不直接持有图片模型，必须经宿主 agent 通道；后端未注册该 agent 时
 *  返回 ok:false，前端提示「宿主未接入生图模型」，不影响预选/绑定功能。
 */
async function generateSpriteByAI(
  s: FieldSurvivalState,
  context: PluginGameContext | undefined,
  prompt: string,
  refImages: string[],
  kind: "bio" | "nonbio" = "bio",
  mattingMode: "backend" | "chroma" = "backend",
): Promise<{ ok: boolean; image?: string; error?: string; matting?: string; note?: string }> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  // 参考图必须是后端可读的形态（data:URL / http(s)）；插件内相对路径后端读不到
  const refs = (Array.isArray(refImages) ? refImages : [])
    .map((x) => String(x || "").trim())
    .filter((x) => x.startsWith("data:") || /^https?:/i.test(x))
    .slice(0, 3);
  const card = (s.playerCard || {}) as Record<string, any>;
  // ★ v0.7.26：生物 / 非生物两条通道 —— 非生物走**物件版**系统提示词
  //   （原来的通道写死「角色形象 / 全身照有头身脚」→ 给「广告贴纸」生成贴纸会**画出一个人**）
  const isProp = kind === "nonbio";
  // ★ 2026-12-27：抠图方式 —— chroma = 宿主**不做**背景分离（input.matting=false），
  //   提示词追加「纯品红 #FF00FF 单色底」要求，生成后前端色键抠透明（npcStore.cutDungeonSpriteIfMagenta）；
  //   backend = 宿主照旧做背景分离（默认，与旧行为一致）。
  const chroma = mattingMode === "chroma";
  const input = {
    prompt: (prompt.slice(0, 800) + (chroma ? PROMPT_SPRITE_CHROMA_PROMPT : "")),
    refImages: refs,
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    playerName: str(card.name, ""),
    level: Math.round(num(card.level, 1)),
    /** 系统提示词由插件自带传入（宿主不再持有插件提示词）；chroma 模式追加品红底要求句 */
    systemPrompt: (isProp ? PROMPT_FIELD_SURVIVAL_PROP_GENER : PROMPT_FIELD_SURVIVAL_SPRITE_GENER) + (chroma ? PROMPT_SPRITE_CHROMA_BG : ""),
    /** 抠图方式透传给宿主 agent 分支（pluginAgentClient：backend→matting:true；chroma→matting:false） */
    mattingMode,
  };
  try {
    const r = await withTimeout(
      pluginAgentRun(context as any, SPRITE_GEN_AGENT, input),
      SPRITE_AGENT_TIMEOUT_MS,
      `生图超时（>${Math.round(SPRITE_AGENT_TIMEOUT_MS / 1000)}s）`,
    );
    if (!r || r.ok === false) return { ok: false, error: str(r?.error, "生图失败") };
    const out: any = r.output || {};
    const img = str(out.url || out.image || out.dataUrl || out.base64 || out.path, "");
    if (!img) return { ok: false, error: "生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    // ★ 2026-11-14 参考图降级说明：宿主带图失败会去图重试（refDropped），透传 note 给面板提示
    const note = str(out.note, "");
    return { ok: true, image, matting: str(out.matting, "") || undefined, note: note || undefined };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/** ★ 实体形象：把绑定应用到实体（含 parked）——绑定/解绑后立即生效，不用等下一次 ensureNpcCards */
/** 实体的形象键：被邀请进空间副本的客人实体（spaceguest_<角色id>_<ts>）id ≠ 角色 id，
 *  形象绑定按**来源角色 id**（originRoleId）查；普通实体就是自己的 id。 */
function spriteBindKeyOf(e: any): string {
  return String((e as any)?.originRoleId || e?.id || "");
}

function applySpriteBindToEntities(s: FieldSurvivalState, target: string): void {
  const t = String(target ?? "");
  const hit = (e: any) => !!e && (String(e.id) === t || spriteBindKeyOf(e) === t);
  const setOn = (e: any) => {
    if (!e) return;
    // ★ 2026-12-29 修「副本里邀请来的角色换形象没变化」：按**该实体自己的形象键**查绑定，
    //   而不是按调用方传来的 target ——
    //   · 之前只认 id === target：spaceguest_npc_1_xxx 永远匹配不上 binds["npc_1"] →
    //     用户点「选用」回执成功、binds 也更新了，场上那个角色纹丝不动；
    //   · 更隐蔽的是 ensureNpcCards 每轮按**实体 id**（spaceguest_…）调本函数 → binds 查不到
    //     → 走解绑分支把刚贴上的形象 delete 掉。改成按实体形象键查后两个问题一起消。
    const ov = spriteOverrideFor(s, spriteBindKeyOf(e));
    if (ov) {
      // ★ 写入 entity.customSprite 通道：渲染层优先于 tileset，画 canvas 上的整张图
      (e as any).customSprite = {
        image: ov.image,
        prompt: ov.prompt,
        source: ov.source,
        createdAt: ov.createdAt,
      };
    } else {
      // 解绑 → 清掉 customSprite，entity 回退到 tileset 渲染
      // ★ 2026-12-19 查清「副本立绘每拍被洗掉」的真凶：ensureNpcCards 每轮会对**所有**实体
      //   调本函数（见下方 forEach），对没有形象绑定的实体走到这里 → 把副本实体自己的立绘
      //   （物件 / 诡异实体，source = dungeon / dungeon_weird）也一并 delete 了。
      //   副本形象不归 binds 管 → 不在这里清（它们的清除走 reattachDungeonPropSprites）。
      const _src = str(((e as any).customSprite || {}).source);
      if (_src !== "dungeon" && _src !== "dungeon_weird") delete (e as any).customSprite;
    }
  };
  (s.entities || []).forEach((e) => { if (hit(e)) setOn(e); });
  const parkedObj: any = (s as any).parked || {};
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((pe: any) => {
      if (hit(pe)) setOn(pe);
    });
  });
}

/** 角色卡：主体 = 当前 AI 故事对话的动态角色卡（s.roles，与 web 端 play-role-strip 同源），
 *  无论有没有被选择上场全部显示；地图实体只合并运行时信息（位置/血量/经验/组队） */
function ensureNpcCards(s: FieldSurvivalState, levelName: string): void {
  const prev = new Map<string, NpcCard>((s.npcCards || []).map((c) => [String(c.id), c]));
  // ★ 优先按当前 binds 把 entity.avatarPath 同步到「应显示的图」
  //   （删除/解绑后 entity 还没被外部改，prev 里的 avatarPath 是上次的绑定值，
  //    直接用作 buildCard 兜底会回弹；先让 entity 与 binds 对齐再走 buildCard）
  (s.entities || []).forEach((e) => { if (e) applySpriteBindToEntities(s, spriteBindKeyOf(e)); });
  const parkedObjPre: any = (s as any).parked || {};
  Object.keys(parkedObjPre).forEach((k) => {
    (Array.isArray(parkedObjPre[k]) ? parkedObjPre[k] : []).forEach((pe: any) => {
      if (pe) applySpriteBindToEntities(s, spriteBindKeyOf(pe));
    });
  });
  const party = s.partyIds || [];
  const roles = Array.isArray(s.roles) ? (s.roles as any[]) : [];
  const entByKey = new Map<string, any>();
  (s.entities || []).forEach((e) => {
    entByKey.set(String(e.id), e);
    if (!entByKey.has(String(e.name))) entByKey.set(String(e.name), e);
  });
  // ★ 停车实体（停在别的地图）也参与匹配：角色卡要显示"他在哪张图哪个位置"
  const parkedObj: any = (s as any).parked || {};
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((e: any) => {
      if (!entByKey.has(String(e.id))) entByKey.set(String(e.id), e);
      if (!entByKey.has(String(e.name))) entByKey.set(String(e.name), e);
    });
  });
  const sel: any = (s as any).selections || {};
  const inSel = (arr: any, r: any): boolean =>
    Array.isArray(arr) && arr.some((x) => String(x) === String(r.id) || String(x) === String(r.name));
  const sideOfRole = (r: any): string => {
    const e = entByKey.get(String(r.id)) || entByKey.get(String(r.name));
    if (e) return e.side;
    if (String(r.roleType) === "player") return "player";
    if (inSel(sel.participants, r)) return "ally";
    if (inSel(sel.enemies, r)) return "enemy";
    if (inSel(sel.spectators, r)) return "spectator";
    return "neutral";
  };
  const buildCard = (role: any, forcedSide?: string): NpcCard => {
    const e = entByKey.get(String(role.id)) || entByKey.get(String(role.name)) || null;
    const old = prev.get(String(role.id));
    const side = forcedSide || sideOfRole(role);
    const onMap = !!e;
    const pcRaw = side === "player" && s.playerCard && Object.keys(s.playerCard || {}).length
      ? (s.playerCard as Record<string, any>)
      : (role.parameterCardJson || role.parameter_card_json) || (old && (old as any).parameterCardJson) || null;
    let pc: Record<string, any> | null = null;
    if (pcRaw && typeof pcRaw === "object") {
      pc = { ...pcRaw };
      // ★ V2.1 行为链「更新角色卡」：合并角色级覆盖表（ai_command.update_card 写入，
      //   随 sys_state 持久化）——roles 是宿主只读快照，覆盖表是唯一的角色卡写回通道。
      const _cu = (s as any).cardUpdates as Record<string, Record<string, string>> | undefined;
      const _upd = _cu?.[String(role.id)];
      if (_upd && typeof _upd === "object") Object.assign(pc, _upd);
      pc.level = Math.max(1, Math.round(num(e ? (e as any).level : num(role.initial_level, num(pc.level, 1)), 1)));
      if (e) {
        pc.hp = Math.round(num((e as any).hp, num(pc.hp, 0)));
        pc.maxHp = Math.round(num((e as any).maxHp, num(pc.maxHp, pc.hp)));
        // ★ 等级系统：蓝量以实体为权威（满蓝公式 = 100 + 等级*10 + 加成）
        pc.mp = Math.round(num((e as any).mp, num(pc.mp, 0)));
        pc.maxMp = Math.round(num((e as any).maxMp, num(pc.maxMp, pc.mp)));
      }
      if (side === "player") {
        pc.money = num((s.playerCard as any)?.money, num(pc.money, 0));
        pc.exp = Math.round(num((s.playerCard as any)?.exp, num(s.exp, 0)));
        // ★ 等级系统：与玩家实体保持一致（等级/经验/满血满蓝）
        pc.level = Math.max(1, Math.round(num(e ? (e as any).level : pc.level, 1)));
      } else if (e) {
        pc.exp = Math.round(num(old?.exp, num(pc.exp, 0)));
      }
      pc.next_level_exp = pc.level * 100;
    }
    return {
      id: String(role.id),
      name: role.name,
      side,
      enemy: side === "enemy",
      /* ★ 2026-11-14 未上场角色卡片兜底：实体不存在（从未上场/阵亡已移除）时，
       *   血量/等级回退到角色卡数据（roles 的 hp/level）——此前一律 0/0、Lv.1，
       *   面板显示「HP 0/0 Lv.1」，召唤/组队复活后数值又突变。 */
      level: Math.max(1, Math.round(num(e ? (e as any).level : num(role.initial_level, num(role.level, num(old?.level, 1))), 1))),
      hp: Math.round(e ? (e as any).hp : num(old?.hp, num(pc?.hp, num(role.hp, 0)))),
      maxHp: Math.round(e ? (e as any).maxHp : num(old?.maxHp, num(pc?.maxHp, num(role.hp, 0)))),
      exp: Math.round(num(old?.exp, 0)),
      alive: e ? !!(e as any).alive : (old ? old.alive !== false : true),
      mapName: side === "player" ? (levelName || old?.mapName || "") : (((e as any) && (e as any).mapName) || old?.mapName || ""),
      x: Math.round(e ? (e as any).x : num(old?.x, Math.random() * 100)),
      y: Math.round(e ? (e as any).y : num(old?.y, Math.random() * 100)),
      inParty: party.indexOf(String(role.id)) >= 0,
      /* ★ AI 托管回显：RolePanel 勾选框 :checked="!!c.aiManaged" 读此字段（2026-11-15）
       ★ 2026-11-15 改读**角色级名单 s.aiManagedIds**（权威）：
         原来读实体私有字段 _aiManaged —— 角色不在场（未上场/阵亡移除）时读不到，
         勾选状态随「关掉系统面板再打开」丢失（用户反馈：勾了又显示未托管）。 */
      aiManaged: (Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : []).indexOf(String(role.id)) >= 0,
      /** ★ 头像通道与实体形象（customSprite）严格分离：更换实体形象不得影响悬浮头像 */
      avatarPath: (e && (e as any).avatarPath) || role.avatarPath || (old && old.avatarPath) || undefined,
      /** ★ 实体立绘通道（独立于头像：data:URL 时 canvas 走 customSprite 渲染） */
      customSprite: (() => {
        const so = spriteOverrideFor(s, role.id);
        if (so && so.image) return { image: so.image, prompt: so.prompt, source: so.source as any, createdAt: so.createdAt };
        return e ? ((e as any).customSprite || null) : null;
      })(),
      parameterCardJson: pc,
    } as NpcCard;
  };
  const cards: NpcCard[] = [];
  const seen = new Set<string>();
  const pushCard = (role: any, forcedSide?: string): void => {
    if (!role || seen.has(String(role.id))) return;
    seen.add(String(role.id));
    seen.add(String(role.name));
    cards.push(buildCard(role, forcedSide));
  };
  if (roles.length) {
    const playerRole = roles.find((r) => String(r?.roleType) === "player") || null;
    if (playerRole) pushCard(playerRole, "player");
    roles.forEach((r) => pushCard(r));
  } else {
    // 兜底：故事角色列表缺失时退回地图实体（避免空面板）
    (s.entities || []).forEach((e) => pushCard({ id: e.id, name: e.name, avatarPath: e.avatarPath }, e.side));
  }
  s.npcCards = cards;
  // ★ 实体形象：应用 binds → 写 entity.customSprite（applySpriteBindToEntities）
  //   不再写 entity.avatarPath（那是头像小图通道，customSprite 走 canvas 立绘通道）
  (s.entities || []).forEach((e) => {
    if (e) applySpriteBindToEntities(s, spriteBindKeyOf(e));
  });
  const parkedSprite: any = (s as any).parked || {};
  Object.keys(parkedSprite).forEach((k) => {
    (Array.isArray(parkedSprite[k]) ? parkedSprite[k] : []).forEach((pe: any) => {
      if (pe) applySpriteBindToEntities(s, spriteBindKeyOf(pe));
    });
  });
}

/** ★ game.md 角色位置问题：没有位置信息的角色，默认生成到 (0,0) 附近可活动区域（不落障碍） */
const ROLE_SPAWN_R_M = 2.5;
function spawnRoleEntity(s: FieldSurvivalState, role: any): Entity | null {
  if (!role) return null;
  const exist = s.entities.find((x) => x.id === String(role.id) || x.name === String(role.name));
  if (exist) return exist;
  const sel: any = (s as any).selections || {};
  const inSel = (arr: any): boolean =>
    Array.isArray(arr) && arr.some((x) => String(x) === String(role.id) || String(x) === String(role.name));
  // ★ AI 故事角色区分：roleType 决定阵营（player→player, npc/system/general→ally）
  const roleType = str((role as any)?.roleType);
  let side: string;
  if (roleType === "player") side = "player";
  else if (inSel(sel.enemies)) side = "enemy";
  else if (inSel(sel.participants)) side = "ally";
  else if (roleType === "npc" || roleType === "system" || roleType === "general") side = "ally";
  else side = "spectator";
  // ★ 默认落点：第一张图可活动区域按索引均分分散（不再围着玩家出生点扎堆）
  const allyCount0 = s.entities.filter((x) => x.side === "ally").length;
  const dp = defaultSpawnPoint(s, allyCount0, Math.max(6, allyCount0 + 1));
  let target: { x: number; y: number } = { x: dp.x, y: dp.y };
  // 优先 enemyNav 避障；搜不到时加大半径重试（maxRing=8 对 50 米外随机落点太容易漏）
  if (enemyNav) {
    const free = navNearestFree(enemyNav, target.x, target.y, 0.4, 8)
      || navNearestFree(enemyNav, target.x, target.y, 0.4, 20);
    if (free) target = free;
  }
  const e = makeEntity(role, side as any, target.x, target.y, s.entities.length);
  e.homeX = e.x;
  e.homeY = e.y;
  (e as any).mapName = s.levelName || "";
  (e as any).roleType = roleType;
  // ★ 中立/通用角色保持非攻击状态（不会主动追玩家）
  if (side === "enemy") {
    (e as any).aiState = "idle";
    (e as any).regionId = (nearestWildRegion(e.x, e.y) || ({} as any)).id;
  } else {
    (e as any).aiState = "idle";
  }
  s.entities.push(e);
  return e;
}

/** ★ game.md 角色位置：角色驻留地图 —— 他在哪个地图就在哪个地图，不因玩家切图而改变。
 *  只有组队中的角色跟随玩家跨图（落点 = 玩家身边）；脱离队伍就地留下。
 *  非组队角色从当前实体表摘除、停进 s.parked[地图名]，玩家回到该图时原坐标归队。 */
const START_MAP_NAME = "Mulberry Town";

/**
 * ★ 2026-11-14 组队/召唤共通收尾：把角色 TP 到玩家身边（角度均分，避免扎堆），
 *   顺带复活（hp<=0 → 满血，maxHp 缺失按等级兜底）+ 清残留移动状态。
 *   此前「组队跟随」从 parked 接回后保留旧坐标（可能停在 -150m 外的老位置），
 *   跟随循环 0.8m/s 爬几分钟才到——用户观感就是「点了跟随不跟随」。
 *   入队语义 = 跟在玩家身边，直接贴身最符合直觉。 */
function tpAllyNear(s: FieldSurvivalState, e: any, refPos?: { x: number; y: number } | null): void {
  if (!e) return;
  const me = playerEntity(s);
  // ★ 2026-12-14：落点参考位姿**优先用前端上报的实时坐标**（params.player）。
  //   宿主侧 player 实体坐标靠 tick 推进，可能滞后一拍甚至完全停更
  //   （实测偏差 66m）→ 角色被 TP 到玩家早已离开的地方 → 「召唤没成功」。
  const _rx = refPos && Number.isFinite(Number(refPos.x)) ? Number(refPos.x) : null;
  const _ry = refPos && Number.isFinite(Number(refPos.y)) ? Number(refPos.y) : null;
  const _refX = _rx !== null ? _rx : (me ? me.x : null);
  const _refY = _ry !== null ? _ry : (me ? me.y : null);
  if (_refX !== null && _refY !== null) {
    const allyCount = s.entities.filter((ee) => ee.side === "ally" && ee.id !== e.id).length;
    const ang = (allyCount / Math.max(1, allyCount + 1)) * Math.PI * 2 + rnd(0, Math.PI * 0.5);
    const d = 2 + Math.random() * 2;
    const p = clampToBound(s, _refX + Math.cos(ang) * d, _refY + Math.sin(ang) * d);
    e.x = p.x;
    e.y = p.y;
    e.homeX = e.x;
    e.homeY = e.y;
  }
  // 清残留移动状态（速度/击退/AI 移动指令——防上一局的漂移速度把角色再送走）
  e.vx = 0;
  e.vy = 0;
  delete (e as any).knockbackVx;
  delete (e as any).knockbackVy;
  delete (e as any)._aiMoveTo;
  delete (e as any)._aiMoveToTick;
  // 复活（召唤/重新组队要复活）：只对「死亡角色」（alive=false / 死亡淡出期）生效——
  //   活着的低血角色不满血（交给跟随回血慢慢恢复）；maxHp<=0 的残缺卡按等级兜底。
  if (e.alive === false || (e as any).deathMs != null) {
    if (!(num(e.maxHp, 0) > 0)) e.maxHp = 60 + Math.max(1, num(e.level, 1)) * 15;
    e.alive = true;
    e.hp = Math.max(1, Math.round(num(e.maxHp, 1)));
    (e as any).deathMs = undefined;
  }
}
/** 角色唯一键：id 优先，退化到 name */
function roleKeyOf(e: any): string {
  return String((e && (e.id || e.name)) || "");
}
/** 从所有地图的 parked 中摘除指定角色，返回首个命中实体（全图去重） */
function unparkRole(s: any, rid: any): any {
  if (!s || !s.parked || typeof s.parked !== "object") return null;
  const key = String(rid || "");
  if (!key) return null;
  let hit: any = null;
  Object.keys(s.parked).forEach((k) => {
    const arr = Array.isArray(s.parked[k]) ? s.parked[k] : [];
    s.parked[k] = arr.filter((x) => {
      const same = String(x && ((x as any).id || (x as any).name)) === key;
      if (same && !hit) hit = x;
      return !same;
    });
  });
  return hit;
}
/** 把角色停进指定地图的 parked：先全图去重，再做坐标有效性兜底（越界/NaN 用 home 或原点） */
function parkRole(s: any, e: any, mapName: string): void {
  if (!s || !e) return;
  const key = String(mapName || e.mapName || s.levelName || "");
  if (!key) return;
  if (!s.parked || typeof s.parked !== "object") s.parked = {};
  unparkRole(s, roleKeyOf(e));
  let x = num(e.x, NaN), y = num(e.y, NaN);
  if (!isFinite(x) || !isFinite(y) || Math.abs(x) > 1000 || Math.abs(y) > 1000) {
    x = num(e.homeX, 0);
    y = num(e.homeY, 0);
    if (!isFinite(x) || !isFinite(y)) { x = 0; y = 0; }
  }
  e.x = x;
  e.y = y;
  e.mapName = key;
  if (!Array.isArray(s.parked[key])) s.parked[key] = [];
  (s.parked[key] as any[]).push(e);
}
/** 归一化：entities 内同 id 去重；parked 与 entities 互斥、parked 跨图去重（历史脏数据收敛） */
function dedupeRoles(s: any): void {
  if (!s) return;
  const seen = new Set<string>();
  if (Array.isArray(s.entities)) {
    s.entities = s.entities.filter((e: any) => {
      if (!e) return false;
      if (String((e as any).side) === "enemy") return true; // 野怪由前端按图管理，不参与角色去重
      const k = roleKeyOf(e);
      if (!k) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  if (s.parked && typeof s.parked === "object") {
    Object.keys(s.parked).forEach((k) => {
      const arr = Array.isArray(s.parked[k]) ? s.parked[k] : [];
      s.parked[k] = arr.filter((e: any) => {
        if (!e) return false;
        const key = roleKeyOf(e);
        if (!key) return false;
        if (seen.has(key)) return false; // 当前图已有 → 丢弃停车副本，避免双份
        seen.add(key);
        return true;
      });
    });
  }
}
function handleLevelChange(s: FieldSurvivalState, snapParty: boolean): void {
  if (!Array.isArray(s.entities)) return;
  const lv = s.levelName || "";
  const parkedAny = s as any;
  parkedAny.parked = parkedAny.parked && typeof parkedAny.parked === "object" ? parkedAny.parked : {};
  dedupeRoles(s); // ★ 先收敛历史脏数据（分身 / 跨图双份）
  const party = (s.partyIds || []).map((x) => String(x));
  const player = s.entities.find((e2) => e2.side === "player");
  const seen = new Set<string>();
  const stay: Entity[] = [];
  (s.entities || []).forEach((e2) => {
    if (e2.side === "player") { (e2 as any).mapName = lv; stay.push(e2); seen.add(roleKeyOf(e2)); return; }
    // ★ 护送货物（questcargo_<questId>）：必须跟随玩家跨图。
    //   否则它会走下面的「ally 分支」——没有 mapName → 默认回 start_map、又不在 partyIds
    //   → 被 parkRole 停回原图，玩家到新图后 s.entities 里找不到它 → cargoAlive=false
    //   → 任务板显示「货物：已丢失」（2026-10-17 实测：护送去 Mulberry Forest 一传送就丢）。
    if (String(e2.id).startsWith(QUEST_CARGO_PREFIX) || String((e2 as any).entity_type) === "QUEST_CARGO") {
      (e2 as any).mapName = lv;
      // ★ 吸附**不能**依赖 snapParty：sys_travel 走的是 handleLevelChange(s, false)，
      //   不吸附的话货物会带着旧图坐标留在原地，只能靠每 tick 3.2m/s 的跟随慢慢追
      //   （2026-10-18 实测：跨图传送后货物在 38m 外，要追十几秒，像「跟丢了」）。
      //   护送货物本来就该黏在玩家身上，任何切图都直接贴过去。
      if (player) {
        const ang = rnd(0, Math.PI * 2);
        const cb = clampToBound(s, player.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M, player.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M);
        e2.x = cb.x;
        e2.y = cb.y;
        e2.vx = 0;
        e2.vy = 0;
      }
      stay.push(e2);
      seen.add(roleKeyOf(e2));
      return;
    }
    // ★★★ 2026-12-15 副本实体（诡异副本的 boss / 野怪 / NPC）：**所有阵营**都要跟着切图。
    //   它们是宿主在 sys_dungeon_enter 里手写的 —— 不在地图对象层里，
    //   · 敌怪不会走下面「本地怪丢弃」分支（否则进副本下一瞬 boss 与野怪全消失：
    //     本地怪由前端 localEnemies 按图重建，而副本怪不在图上 → 永远重建不出来）
    //   · NPC（spectator）也不该被 parkRole 停回旧图。
    //   副本实体归**副本生命周期**管：退出/失败时 clearDungeonEntities 按副本 key 清干净。
    const _dk = str((e2 as any).dungeonKey);
    if (_dk && str((e2 as any).id).startsWith(`${DUNGEON_ENTITY_PREFIX}${_dk}_`)) {
      (e2 as any).mapName = lv;
      stay.push(e2);
      seen.add(roleKeyOf(e2));
      return;
    }
    if (String(e2.side) === "enemy") {
      // 本地怪（mapmob_/localmob_/zone_）由前端 localEnemies 按当前地图重建；
      // 切图时若不丢弃，会被带入下一张图（如 Town 出现 Dungeon 的怪）。
      if ((e2 as any).isLocal || isLocalEnemyId(e2.id)) return;
      stay.push(e2);
      return;
    } // 非本地野怪保留；本地怪由前端按图管理
    if (!(e2 as any).mapName) (e2 as any).mapName = (s as any).startMapName || START_MAP_NAME; // 未定位角色默认回 start_map，不随玩家跨图
    if (party.indexOf(String(e2.id)) >= 0) {
      // 组队：跟随玩家到当前图，落在玩家身边
      (e2 as any).mapName = lv;
      if (snapParty && player) {
        const ang = rnd(0, Math.PI * 2);
        const cb = clampToBound(s, player.x + Math.cos(ang) * ALLY_FOLLOW_GAP_M, player.y + Math.sin(ang) * ALLY_FOLLOW_GAP_M);
        e2.x = cb.x;
        e2.y = cb.y;
      }
      stay.push(e2);
      seen.add(roleKeyOf(e2));
    } else if ((e2 as any).mapName === lv) {
      stay.push(e2);
      seen.add(roleKeyOf(e2));
    } else {
      parkRole(s, e2, (e2 as any).mapName); // 角色驻留原图（含坐标校验与全图去重）
    }
  });
  const back = Array.isArray(parkedAny.parked[lv]) ? parkedAny.parked[lv] : [];
  back.forEach((e2: any) => {
    const k = roleKeyOf(e2);
    if (k && seen.has(k)) return; // 当前图已存在同 id → 丢弃停车副本
    e2.mapName = lv;
    stay.push(e2);
    seen.add(k);
  });
  parkedAny.parked[lv] = [];
  s.entities = stay;
}

/* ============================================================
   ★ 副本辅助（2026-12-14 副本设计.详细.md M1a）
   ------------------------------------------------------------
   副本的地图/档案在前端储存位（convoyDungeon.ts）；宿主这一侧只管世界状态。
   这里的四个 helper 覆盖：载具随行、副本内容落地、副本内容清理、路段 key 解析。
   ============================================================ */

/** 副本内部实体 id 前缀（敌怪 / NPC）—— 离开副本时按前缀整体清理 */
const DUNGEON_ENTITY_PREFIX = "dungeon_";

/** 路段关卡名 → 路段数据 key（"convoySeg3#2" → "3#2"；非路段返回 ""） */
function segKeyOfLevel(levelName: string): string {
  const m = /^convoySeg(-?\d+(?:#\d+)?)$/.exec(str(levelName));
  return m ? m[1] : "";
}

/**
 * 快照在场载具实体（side="vehicle"）。
 * ★ 载具是**宿主权威实体**（前端也有一份，但宿主表里必须有，否则驾驶时车体不跟随），
 *   切图时 handleLevelChange 会把它当普通角色停到默认图 → 进副本后车就没了。
 *   所以切图前先快照，切图后重新落地。
 */
function snapshotVehicles(s: FieldSurvivalState): any[] {
  return (s.entities || [])
    .filter((e: any) => (e as any).side === "vehicle")
    .map((e: any) => ({ ...e }));
}

/** 载具重新落地到指定关卡（进副本 / 出副本都走它） */
function restoreVehicles(s: FieldSurvivalState, list: any[], levelName: string): number {
  let n = 0;
  const parked = (s as any).parked;
  for (const v of list || []) {
    const id = str(v?.id);
    if (!id) continue;
    // ★ 切图时 handleLevelChange 可能把载具当普通角色停到默认图 → 先从 parked 摘干净，
    //   否则同一个 id 会同时存在于 entities 与 parked（下次 dedupeRoles 会随机留一份）。
    if (parked && typeof parked === "object") {
      for (const k of Object.keys(parked)) {
        if (!Array.isArray(parked[k])) continue;
        parked[k] = parked[k].filter((e: any) => str(e?.id) !== id);
      }
    }
    if (s.entities.some((e) => str((e as any).id) === id)) continue;   // 幂等
    const e: any = { ...v };
    e.mapName = levelName;
    s.entities.push(e);
    n += 1;
  }
  return n;
}

/**
 * ★ 把副本规则编译成 state.dungeonRules（2026-12-19 抽函数，块内容原样搬自 sys_dungeon_enter）：
 *   规则来源优先级 / 载体校验 / 字段归一化。进副本（sys_dungeon_enter）与**副本内改内容**
 *   （sys_dungeon_apply_edit）共用同一套 —— 玩家把某个物件改成拾取型之后，
 *   「最多只开 N 个」这种原本因为没有载体被丢掉的规矩要能重新生效。
 *   dropped = 因为「在这里没有载体」被丢弃的规矩（进副本时以事件形式告知玩家）。
 */
function buildDungeonStateRules(
  spec: any,
  _weird: any,
  _isWeird: boolean,
): { rules: DungeonRuleItem[]; dropped: string[] } {
  // ★ 规则来源优先级：weird.rules（诡异专属，带载体/线索）→ spec.rules → 题材兜底 → 通用兜底
  let _rules: any[] = [];
  if (_weird && Array.isArray(_weird.rules) && _weird.rules.length) _rules = _weird.rules as any[];
  else if (Array.isArray((spec as any)?.rules)) _rules = (spec as any).rules as any[];
  else if (_isWeird) _rules = dungeonWeirdRulesByOrigin(str(_weird?.setting?.origin));
  else _rules = Array.isArray((spec as any)?.rules) ? ((spec as any).rules as any[]) : [];
  if (_isWeird && !_rules.some((r: any) => r && DUNGEON_RULE_FORBIDS.includes(String(r.forbid)))) {
    _rules = dungeonWeirdRulesByOrigin(str(_weird?.setting?.origin));
  }
  // ★★ 载体校验（硬门，2026-12-15）：规则没有载体 = 运行时永不触发 = 假诡异 → 直接丢弃。
  //   state 规则的 point 必须真在副本的 interact 列表里；
  //   loot/count 必须真有可开箱物；area 必须有命名空间。
  const _itNames: string[] = (Array.isArray((spec as any)?.interact) ? ((spec as any).interact as any[]) : [])
    .map((it: any) => str(it?.kind)).filter(Boolean);
  const _toggles: string[] = (Array.isArray((spec as any)?.interact) ? ((spec as any).interact as any[]) : [])
    .filter((it: any) => str(it?.action) === "toggle").map((it: any) => str(it?.kind)).filter(Boolean);
  const _loots: string[] = _itNames.filter((n) => {
    const it = (Array.isArray((spec as any)?.interact) ? ((spec as any).interact as any[]) : []).find((x: any) => str(x?.kind) === n);
    // ★ 拾取型载体：action=loot（宝箱 / 老档）**或** type=loot（2026-12-18 类型化的物件，
    //   如「零食推车」只有 type 没有 action）。以前只认 action → 类型化拾取物的副本，
    //   「最多只开 N 个」这类规矩进副本时就被当成「没有可开的东西」丢掉。
    return str(it?.action) === "loot" || str(it?.type) === "loot";
  });
  const _areaNames: string[] = (_weird?.areas || []).map((a: any) => str(a?.name)).filter(Boolean);
  const _dropped: string[] = [];
  const _rulesKeep = _rules.filter((r: any) => {
    if (!r || !DUNGEON_RULE_FORBIDS.includes(String(r.forbid))) return false;
    const f = String(r.forbid);
    if (f === "state" && !_toggles.includes(str(r.point))) { _dropped.push(`${str(r.text) || r.forbid}（没有「${str(r.point) || "?"}」这个可开关的物件）`); return false; }
    if ((f === "loot" || f === "count") && !_loots.length) { _dropped.push(`${str(r.text) || r.forbid}（这个副本里没有可开的东西）`); return false; }
    if (f === "area") {
      const nm = str(r.carrier);
      const hasNamed = !!nm && _areaNames.includes(nm);
      const hasRect = !!(r.area && typeof r.area === "object");
      if (!hasNamed && !hasRect) { _dropped.push(`${str(r.text) || r.forbid}（禁区没有位置也没有名字）`); return false; }
    }
    return true;
  });
  const _stateRules: DungeonRuleItem[] = _rulesKeep
    .slice(0, 8)
    .map((r: any, i: number) => {
      // ★ area 禁区的中心点归一化成世界坐标（1 格 = 1 米，w/h 两口径同值不换算）
      const _ar = (r.area && typeof r.area === "object") ? r.area : null;
      const _ac = _ar ? dungeonToWorld(spec, num((_ar as any).x, 0), num((_ar as any).y, 0)) : null;
      // ★ area 规则优先用命名空间（weird.areas 里找同名）→ HUD 上显示"别进婚房"而不是坐标
      let _ax = _ac ? _ac.x : 0;
      let _ay = _ac ? _ac.y : 0;
      let _aw = _ar ? Math.max(1, Math.round(num((_ar as any).w, 4))) : 0;
      let _ah = _ar ? Math.max(1, Math.round(num((_ar as any).h, 4))) : 0;
      if (String(r.forbid) === "area") {
        const _named = (_weird?.areas || []).find((a: any) => str(a?.name) === str(r.carrier) || str(a?.id) === str(r.carrier));
        if (_named) {
          const _nc = dungeonToWorld(spec, num(_named.x, 0), num(_named.y, 0));
          _ax = _nc.x; _ay = _nc.y;
          _aw = Math.max(1, Math.round(num(_named.w, 6)));
          _ah = Math.max(1, Math.round(num(_named.h, 6)));
        }
      }
      return {
        id: str(r.id) || `rule_${i}`,
        text: str(r.text).slice(0, 40) || "别乱动这里的东西",
        forbid: String(r.forbid),
        // ★ 规则参数：timer 限时秒数 / area 禁区矩形 / count 限开箱数
        limit: Math.max(1, Math.round(num(r.limit, 0))) || undefined,
        area: (_ar || String(r.forbid) === "area")
          ? { x: _ax, y: _ay, w: _aw || 4, h: _ah || 4 }
          : undefined,
        // ★ 2026-12-15：state 规则的「物件名 + 禁止状态」——以前映射时丢了这两个字段，
        //   「别开灯」（forbid=state / point=吊灯 / value=on）永远匹配不上 → 从不判违规。
        point: str(r.point).slice(0, 24) || undefined,
        value: str(r.value).slice(0, 12) || undefined,
        // ★★ 规则五元组：载体 / 线索 / 惩罚 / 生效阶段
        carrier: str(r.carrier).slice(0, 24) || undefined,
        tell: str(r.tell).slice(0, 80) || undefined,
        punish: (["fail", "hp", "boss_wake"].includes(str(r.punish)) ? str(r.punish) : "fail") as any,
        activeFrom: Math.max(0, Math.round(num(r.activeFrom, 0))) || undefined,
        activeUntil: Math.max(0, Math.round(num(r.activeUntil, 0))) || undefined,
      } as DungeonRuleItem;
    });
  return { rules: _stateRules, dropped: _dropped };
}
/**
 * 副本内容落地：把前端给的 spawns 清单变成宿主实体。
 * kind: enemy（敌怪）/ npc（中立或友方角色）
 */
function spawnDungeonEntities(s: FieldSurvivalState, dungeonKey: string, spawns: any[]): number {
  let n = 0;
  const prefix = `${DUNGEON_ENTITY_PREFIX}${dungeonKey}_`;
  (spawns || []).forEach((raw: any, i: number) => {
    if (!raw || typeof raw !== "object") return;
    const kind = str(raw.kind) || "enemy";
    const side = kind === "npc" ? (str(raw.side) || "spectator") : "enemy";
    const hp = Math.max(1, Math.round(num(raw.hp, num(raw.maxHp, side === "enemy" ? 60 : 100))));
    const e = makeEntity({
      id: `${prefix}${str(raw.id) || i}`,
      name: str(raw.name) || (side === "enemy" ? `副本怪${i + 1}` : `副本角色${i + 1}`),
      hp,
      level: Math.max(1, Math.round(num(raw.level, 1))),
    }, side as any, num(raw.x, 0), num(raw.y, 0), s.entities.length) as any;
    e.maxHp = hp;
    e.hp = hp;
    e.atk = Math.max(0, Math.round(num(raw.atk, side === "enemy" ? 8 : 0)));
    e.alive = true;
    e.homeX = e.x;
    e.homeY = e.y;
    (e as any).mapName = s.levelName || "";
    (e as any).dungeonKey = dungeonKey;
    // ★ 实体类型（前端编译器给的，如 ZOMBIE / ORC）—— 渲染层靠它选贴图
    if (str(raw.entityType)) (e as any).entity_type = str(raw.entityType);
    if (str(raw.desc)) (e as any).desc = str(raw.desc);
    // ★ 2026-12-19：物件的**实体形象**（副本内容面板里改的）→ 渲染层按 customSprite 画它
    if (str(raw.sprite)) {
      (e as any).exSprite = str(raw.sprite);
      (e as any).customSprite = { image: str(raw.sprite), source: "dungeon" };
      (e as any).dungeonSprite = str(raw.sprite);
    }
    (e as any).isLocal = true;          // 副本怪是本副本专属 → 切图时不带到主轴
    s.entities.push(e);
    n += 1;
  });
  return n;
}

/** 清理某个副本的内部实体（离开副本时调用） */
function clearDungeonEntities(s: FieldSurvivalState, dungeonKey: string): number {
  const prefix = `${DUNGEON_ENTITY_PREFIX}${dungeonKey}_`;
  const before = (s.entities || []).length;
  s.entities = (s.entities || []).filter((e: any) => !str((e as any).id).startsWith(prefix));
  // parked 里也可能残留（角色被停到副本图）
  const parked = (s as any).parked;
  if (parked && typeof parked === "object") {
    for (const k of Object.keys(parked)) {
      if (!Array.isArray(parked[k])) continue;
      parked[k] = parked[k].filter((e: any) => !str((e as any).id).startsWith(prefix));
    }
  }
  return before - (s.entities || []).length;
}

/**
 * ★ 副本物件的实体形象保活（2026-12-19）：与 reattachDungeonWeirdSprites 同一个道理 ——
 *   每拍 state 经 host↔iframe 往返 / applyLocalEnemies 重建链后，实体上的 customSprite
 *   会被剥掉（makeEntity 只认固定字段）。诡异实体按 state.dungeonWeird 补回，
 *   物件实体（dungeon_<key>_it_N，副本内容面板里改的「实体形象」）按 dungeonContext.spec.interact 补回。
 *   权威源是 spec.interact[].sprite（按对象名对实体），不依赖 spawns 里带没带 sprite。
 */
function reattachDungeonPropSprites(s: FieldSurvivalState): void {
  const dc = (s as any).dungeonContext;
  const spec = dc && typeof dc === "object" ? dc.spec : null;
  const list: any[] = Array.isArray(spec?.interact) ? spec.interact : [];
  if (!list.length) return;
  const prefix = `${DUNGEON_ENTITY_PREFIX}${str(dc.key)}_it_`;
  for (const e of (Array.isArray(s.entities) ? (s.entities as any[]) : [])) {
    const id = str(e?.id);
    if (!id.startsWith(prefix)) continue;                       // 只处理物件实体
    const it = list.find((x: any) => str(x?.kind) === str(e?.name))
      || list[Number(id.slice(prefix.length).replace(/\D+/g, ""))];
    const sprite = str(it && it.sprite).slice(0, 400);
    if (sprite) {
      e.exSprite = sprite;
      e.customSprite = { image: sprite, source: "dungeon" };
      e.dungeonSprite = sprite;
    } else if (e.customSprite && str(e.customSprite.source) === "dungeon") {
      delete e.customSprite;                                    // 形象被玩家清掉 → 回退默认画法
      delete e.exSprite;
      delete e.dungeonSprite;
    }
  }
}

/**
 * ★ 副本内改内容的**原地应用**（2026-12-19）：人就站在这个副本里时，改了
 *   交互类型 / 物件形象 / 摆放（含加障碍）→ 把新的 spec 与 spawns 就地应用。
 *   以前：宿主手里的 spec 是「进副本那一刻」的快照 → 改完必须离开副本再进才生效
 *   （用户实测：把广告改成拾取，走过去按钮还是「查看」）。
 *
 * 做的事：
 *   ① dungeonContext.spec 换新（交互类型 / say / items / 规则载体都从它读）
 *   ② 实体按 id 对齐新 spawns：位置 / 形象 / 描述就地更新；新出现的物件补落地；清单里没有的旧物件摘掉
 *   ③ 规矩重新编译（物件改成拾取型后，「最多只开 N 个」这类原先没载体的规矩能重新生效）
 *   ④ 探查目标 / 物件状态按新 spec 对齐（已完成的进度保留）
 * **不动**的东西：玩家位置、副本进度（击杀 / 开箱 / 探查 / 真相）、已经打死的怪（不复活）。
 */
function applyDungeonEditInPlace(
  s: FieldSurvivalState,
  dungeonKey: string,
  spec: any,
  spawns: any[],
): { updated: number; added: number; removed: number } {
  const dc = (s as any).dungeonContext as any;
  const out = { updated: 0, added: 0, removed: 0 };
  if (!dc || !spec || typeof spec !== "object") return out;
  const prefix = `${DUNGEON_ENTITY_PREFIX}${dungeonKey}_`;
  dc.spec = spec;

  // ①② 实体按 id 对齐（spawnDungeonEntities 的 id = dungeon_<key>_<spawn.id>）
  const list = s.entities as any[];
  const seen = new Set<string>();
  (spawns || []).forEach((raw: any, i: number) => {
    if (!raw || typeof raw !== "object") return;
    const id = `${prefix}${str(raw.id) || i}`;
    seen.add(id);
    const e = list.find((x: any) => String(x?.id) === id);
    if (!e) {
      // ★ 只有「物件 / NPC」会补落地；怪不在场上 = 已经被打死了（死亡实体会被摘出实体表）→ 不复活
      if (str(raw.kind) !== "enemy") { spawnDungeonEntities(s, dungeonKey, [raw]); out.added += 1; }
      return;
    }
    const nx = num(raw.x, num(e.x, 0));
    const ny = num(raw.y, num(e.y, 0));
    if (e.alive !== false) { e.x = nx; e.y = ny; e.vx = 0; e.vy = 0; }
    e.homeX = nx;
    e.homeY = ny;
    if (str(raw.name)) e.name = str(raw.name);
    if (str(raw.desc)) e.desc = str(raw.desc);
    if (str(raw.entityType)) e.entity_type = str(raw.entityType);
    out.updated += 1;
  });
  for (let i = list.length - 1; i >= 0; i--) {
    const id = str((list[i] as any)?.id);
    // 只动本副本 spawns 落的实体；诡异实体（_w_）另有归属，不在这里摘
    if (!id.startsWith(prefix) || id.includes("_w_")) continue;
    if (seen.has(id)) continue;
    list.splice(i, 1);
    out.removed += 1;
  }
  reattachDungeonPropSprites(s);

  // ③ 规矩重新编译（与进副本同一套：载体校验会按新的 interact 列表重算）
  const _w = (s as any).dungeonWeird;
  const _isWeird = String(spec?.type || spec?.subtype || "") === "weird";
  (s as any).dungeonRules = buildDungeonStateRules(spec, _w, _isWeird).rules;

  // ④ 探查目标：按新 spec.objectives 重建，已完成的 got 按 id 保留
  const _oldT: any[] = Array.isArray((s as any).dungeonExploreTargets) ? (s as any).dungeonExploreTargets : [];
  const _objs: any[] = Array.isArray(spec?.objectives) ? spec.objectives : [];
  (s as any).dungeonExploreTargets = _objs
    .filter((o: any) => String(o?.type) === "explore")
    .slice(0, 3)
    .map((o: any, i: number) => {
      const at0 = o?.at && typeof o.at === "object" ? o.at : null;
      const zn = o?.zone && typeof o.zone === "object" ? o.zone : null;
      const atW = at0 ? dungeonToWorld(spec, num(at0.x, 0), num(at0.y, 0)) : null;
      const znW = zn ? dungeonToWorld(spec, num(zn.x, 0), num(zn.y, 0)) : null;
      const prev = _oldT.find((t: any) => str(t?.id) === (str(o?.id) || `exp_${i}`));
      return {
        id: str(o?.id) || `exp_${i}`,
        desc: str(o?.desc).slice(0, 20) || "摸清这里",
        need: Math.max(1, Math.round(num(o?.count, 1))),
        // ★ 2026-12-21：显式关联的互动点名（没有 at/zone 的 explore 目标靠它/描述词在交互时推进）
        interact: str(o?.interact).slice(0, 24),
        at: atW ? { x: atW.x, y: atW.y, r: Math.max(1, num(at0!.r, 3)) } : null,
        zone: znW ? { x: znW.x, y: znW.y, r: Math.max(1, num(zn!.r, 5)) } : null,
        got: Math.max(0, Math.round(num(prev?.got, 0))),
      };
    });
  // 物件状态（可开关物）：新 spec 里的初始状态只给**还没出现过**的物件补上
  const _psAll: any = ((s as any).dungeonPointStates && typeof (s as any).dungeonPointStates === "object")
    ? (s as any).dungeonPointStates
    : ((s as any).dungeonPointStates = {});
  const _psBucket: Record<string, string> = (_psAll[dungeonKey] && typeof _psAll[dungeonKey] === "object")
    ? _psAll[dungeonKey]
    : (_psAll[dungeonKey] = {});
  for (const it of (Array.isArray(spec?.interact) ? spec.interact : [])) {
    const nm = str(it?.kind).slice(0, 24);
    const st0 = str(it?.init_state);
    if (nm && st0 && _psBucket[nm] == null) _psBucket[nm] = st0;
  }
  (s as any).dungeonWeather = dungeonWeatherMods(str(spec?.weather) || "阴", str(spec?.time) || "黄昏");
  // ⑤ 诡异内容块（boss / 野怪 / NPC 的立绘在里面）按新 spec 刷新，立绘强制重算
  //   （运行时不往 dungeonWeird 里写任何进度字段，整块替换是安全的）
  const _wRaw = dungeonWeirdOf(spec);
  if (_wRaw) (s as any).dungeonWeird = normalizeDungeonWeird(_wRaw, num(spec?.dangerLv, 2));
  reattachDungeonWeirdSprites(s, true);
  return out;
}

/* ============================================================
   ★ 诡异副本的实体落地（2026-12-15）
   ------------------------------------------------------------
   boss / 野怪 / NPC 统一由 spec.weird 落地 —— 预制副本（清单里的 weird 块）
   与 AI 生成副本（设计单里的 weird 块）走**同一条路**，不需要两套代码。
   位置：weird 里给了 at 就用它（世界坐标）；没给 → 在副本里按 id 散开（确定性）。
   ============================================================ */

/** 稳定的字符串哈希（落点用） */
function dungeonWeirdHash(s: string): number {
  let h = 5381;
  const str = String(s || "");
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h;
}

function spawnDungeonWeirdEntities(s: FieldSurvivalState, dungeonKey: string, weird: any, spec: any): number {
  const prefix = `${DUNGEON_ENTITY_PREFIX}${dungeonKey}_w_`;
  const size = dungeonSpecSize(spec);
  const halfW = size.W > 0 ? size.W / 2 : 12;
  const halfH = size.H > 0 ? size.H / 2 : 9;
  let n = 0;
  // ★ 落点：设计单给了 at 就照抄，没给就按 (副本key|实体id|盐) 哈希散到图里。
  //   ★ 2026-12-15 修正：同一批怪共用一个 at 时会**完全重叠**（纸扎童 4 只叠在一个点）
  //   → 战斗手感崩了、也看不见「一群纸人」。所以给同批的第 i 只套一个**黄金角螺旋**偏移，
  //   保证彼此隔开又不跑出设计者指定的范围。
  const place = (id: string, at: any, salt: number, index = 0): { x: number; y: number } => {
    if (at && typeof at === "object") {
      const ax = num(at.x, NaN);
      const ay = num(at.y, NaN);
      if (Number.isFinite(ax) || Number.isFinite(ay)) {
        const bx = Number.isFinite(ax) ? ax : 0;
        const by = Number.isFinite(ay) ? ay : 0;
        if (index <= 0) return { x: bx, y: by };
        // 黄金角 ≈ 2.39996 rad，半径随序号线性增长
        const ang = index * 2.39996323;
        const rad = 1.15 + index * 0.85;
        return { x: bx + Math.cos(ang) * rad, y: by + Math.sin(ang) * rad };
      }
    }
    const h = dungeonWeirdHash(`${dungeonKey}|${id}|${salt}`);
    const spanX = Math.max(1, Math.round(halfW * 2 - 4));
    const spanY = Math.max(1, Math.round(halfH * 2 - 4));
    return {
      x: -halfW + 2 + (h % spanX),
      y: -halfH + 2 + ((h >> 11) % spanY),
    };
  };

  // ① boss
  const boss = weird?.boss;
  if (boss) {
    const p = place(str(boss.id), boss.at, 1);
    const e: any = makeEntity({
      id: `${prefix}boss_${str(boss.id)}`,
      name: str(boss.name) || "诡异",
      hp: Math.max(30, Math.round(num(boss.hp, 300))),
      level: Math.max(1, Math.round(num(boss.level, 8))),
    }, "enemy" as any, p.x, p.y, s.entities.length);
    e.maxHp = e.hp;
    e.atk = Math.max(1, Math.round(num(boss.atk, 12)));
    e.alive = true;
    e.homeX = e.x;
    e.homeY = e.y;
    (e as any).mapName = s.levelName || "";
    (e as any).dungeonKey = dungeonKey;
    (e as any).dungeonBoss = true;
    (e as any).is_boss = true;
    (e as any).bossScale = 1.4;
    (e as any).entity_type = str(boss.entityType) || "ZOMBIE";
    if (str(boss.desc)) (e as any).desc = str(boss.desc);
    // ★ 实体形象图（AI 生成立绘）：前端 customSprite 优先于图集小兵
    if (str(boss.sprite)) (e as any).customSprite = { image: str(boss.sprite), source: "dungeon_weird" };
    (e as any).isLocal = true;
    s.entities.push(e);
    n += 1;
  }

  // ② 野怪（onHit = 打中玩家时帮你违规）
  const mobs = Array.isArray(weird?.mobs) ? (weird.mobs as any[]) : [];
  for (const m of mobs) {
    const count = Math.max(1, Math.min(4, Math.round(num(m?.count, 1))));
    for (let i = 0; i < count; i++) {
      const p = place(`${str(m?.id)}_${i}`, m?.at, 10 + i, i);
      const e: any = makeEntity({
        id: `${prefix}m_${str(m?.id)}_${i}`,
        name: str(m?.name) || "诡异",
        hp: Math.max(8, Math.round(num(m?.hp, 40))),
        level: Math.max(1, Math.round(num(m?.level, 3))),
      }, "enemy" as any, p.x, p.y, s.entities.length);
      e.maxHp = e.hp;
      e.atk = Math.max(1, Math.round(num(m?.atk, 6)));
      e.alive = true;
      e.homeX = e.x;
      e.homeY = e.y;
      (e as any).mapName = s.levelName || "";
      (e as any).dungeonKey = dungeonKey;
      (e as any).entity_type = str(m?.entityType) || "GOBLIN";
      if (str(m?.desc)) (e as any).desc = str(m?.desc);
      // ★ onHit：命中玩家时触发对应规则（渐进惩罚由规则自己的 punish 决定）
      if (str(m?.onHit)) (e as any).dungeonOnHit = str(m.onHit);
      if (str(m?.onHitPoint)) (e as any).dungeonOnHitPoint = str(m.onHitPoint);
      if (str(m?.onHit)) (e as any).dungeonOnHitPunish = str(m.onHitPunish) || "hp";
      // ★ 实体形象图（AI 生成立绘）
      if (str(m?.sprite)) (e as any).customSprite = { image: str(m.sprite), source: "dungeon_weird" };
      (e as any).isLocal = true;
      s.entities.push(e);
      n += 1;
    }
  }

  // ③ NPC（不攻击，站在场上给线索）
  const npcs = Array.isArray(weird?.npcs) ? (weird.npcs as any[]) : [];
  for (const np of npcs) {
    const p = place(str(np?.id), np?.at, 40);
    const e: any = makeEntity({
      id: `${prefix}n_${str(np?.id)}`,
      name: str(np?.name) || "无名者",
      hp: 30,
      level: 1,
    }, "spectator" as any, p.x, p.y, s.entities.length);
    e.maxHp = 30;
    e.hp = 30;
    e.atk = 0;
    e.alive = true;
    e.homeX = e.x;
    e.homeY = e.y;
    (e as any).mapName = s.levelName || "";
    (e as any).dungeonKey = dungeonKey;
    (e as any).desc = str(np?.desc);
    // ★ 实体形象图（AI 生成立绘）
    if (str(np?.sprite)) (e as any).customSprite = { image: str(np.sprite), source: "dungeon_weird" };
    (e as any).isLocal = true;
    s.entities.push(e);
    n += 1;
  }
  return n;
}

/**
 * ★ 诡异副本立绘保活（2026-12-16）：把 s.dungeonWeird 里的 sprite 重新贴回副本实体。
 *   根因：副本实体 spawn 时写入了 customSprite，但每拍 state 经 host↔iframe 往返 /
 *   applyLocalEnemies 重建链后，customSprite 会被剥掉（makeEntity 只认固定字段），
 *   表现是「场上全是兜底像素小人」。sprite 的权威源是 s.dungeonWeird（每拍都在），
 *   这里按实体 id 反查 boss/mob/npc，幂等补回，永不丢失。
 *   只在缺字段时补，不覆盖玩家手动换的形象。
 */
function reattachDungeonWeirdSprites(s: FieldSurvivalState, force: boolean = false): void {
  const w = (s as any).dungeonWeird;
  if (!w || typeof w !== "object") return;
  const entities = Array.isArray(s.entities) ? (s.entities as any[]) : [];
  if (!entities.length) return;
  const prefix = `${DUNGEON_ENTITY_PREFIX}`;
  const bossSprite = str(w.boss && w.boss.sprite).slice(0, 200);
  const mobSprites = new Map<string, string>();
  for (const m of (Array.isArray(w.mobs) ? w.mobs : []) as any[]) {
    const sp = str(m && m.sprite).slice(0, 200);
    if (sp && m && str(m.id)) mobSprites.set(str(m.id), sp);
  }
  const npcSprites = new Map<string, string>();
  for (const n of (Array.isArray(w.npcs) ? w.npcs : []) as any[]) {
    const sp = str(n && n.sprite).slice(0, 200);
    if (sp && n && str(n.id)) npcSprites.set(str(n.id), sp);
  }
  for (const e of entities) {
    const id = str(e.id);
    if (!id.startsWith(prefix) || !id.includes("_w_")) continue;  // 只处理诡异副本实体
    if (!force && e.customSprite && str(e.customSprite.image)) continue;  // 已有形象 → 不覆盖
    //   （force：副本内刚改了立绘 → 按 dungeonWeird 的最新值重算，换掉旧的）
    let sprite = "";
    if (e.dungeonBoss === true) sprite = bossSprite;
    else {
      const m = id.match(/_w_m_([^_]+)_/);
      const n = id.match(/_w_n_([^_]+)$/);
      if (m) sprite = mobSprites.get(m[1]) || "";
      else if (n) sprite = npcSprites.get(n[1]) || "";
    }
    if (sprite) e.customSprite = { image: sprite, source: "dungeon_weird" };
    else if (force && e.customSprite && str(e.customSprite.source) === "dungeon_weird") delete e.customSprite;
  }
}

/**
 * ★ 2026-12-30：诡异副本实体（boss / 野怪 / NPC）在「重新落地」路径里的复原。
 *   根因：诡异实体只在 sys_dungeon_enter 里由 spawnDungeonWeirdEntities 落地一次，
 *   而之后两条路径都是 clearDungeonEntities 后**只按 spawns 重放**（spawns 从不含诡异实体）：
 *     ① sys_dungeon_reattach —— 前端 watch(dungeonContext.key) 在**每次进入**时都会
 *        误判成「刷新恢复」发一次（宿主先推 dungeonContext、此刻前端还没切图）；
 *     ② start 的刷新复原分支。
 *   → boss/野怪/NPC 进副本的瞬间就被清空，诡异副本（AI 生成的和地图集预制的）一直是空房
 *   （实测红衣新娘：进入后实体表只剩玩家；boss 永远上不了实体表）。
 *   修法：两条路径重放 spawns 之后，按 spec.weird 把诡异实体再落一遍。
 *   boss 已经被杀死（dungeonBossKilled）就不复活；立绘按 dungeonWeird 补回。
 */
function relandDungeonWeirdEntities(s: FieldSurvivalState, dungeonKey: string, spec: any): number {
  const raw = dungeonWeirdOf(spec);
  if (!raw) return 0;
  const w = normalizeDungeonWeird(raw, num(spec?.dangerLv, 2));
  if (!w) return 0;
  // 运行时不往 dungeonWeird 里写进度字段，整块替换是安全的（与进副本同一口径）
  (s as any).dungeonWeird = w;
  const killed = (s as any).dungeonBossKilled === true;
  const n = spawnDungeonWeirdEntities(s, dungeonKey, killed ? { ...w, boss: null } : w, spec);
  reattachDungeonWeirdSprites(s);
  return n;
}

/** 组队角色随击杀获得经验并升级 */
/**
 * ★ 2026-12-02 队友经济共享 v2：
 *   ① 名单从「仅组队」扩展为 组队 ∪ AI托管 —— 纯托管未组队的角色此前拿不到经验
 *      （aiManagedIds 与 partyIds 是两张表，实测托管挂机角色永远不升级）；
 *   ② 击杀金钱也给队友 60% 份额（写 npcCard.money，B 步交易系统用它当钱包）。
 *   仍以 npcCard 查不到（c 缺失）为跳过条件，天然过滤非角色实体。
 */
function grantPartyExp(s: FieldSurvivalState, expGain: number, moneyGain = 0): void {
  const ids = new Set<string>((s.partyIds || []).map(String));
  for (const id of (s.aiManagedIds || []).map(String)) ids.add(id);
  if (!ids.size || expGain <= 0) return;
  const share = Math.max(1, Math.round(expGain * 0.6));
  const moneyShare = moneyGain > 0 ? Math.max(1, Math.round(moneyGain * 0.6)) : 0;
  ids.forEach((pid) => {
    const c = (s.npcCards || []).find((x) => String(x.id) === pid);
    if (!c) return;
    c.exp = Math.round(num(c.exp, 0)) + share;
    if (moneyShare > 0) c.money = Math.round(num(c.money, 0)) + moneyShare;
    let ups = 0;
    while (c.exp >= playerNextExp(num(c.level, 1))) {
      c.exp -= playerNextExp(num(c.level, 1));   // 扣「升级前」阈值，溢出保留
      c.level = Math.max(1, Math.round(num(c.level, 1))) + 1;
      ups += 1;
    }
    // ★ 等级系统：NPC 也按满血满蓝公式重算（无背包/技能永久加成 → 走基础公式）
    c.maxHp = STAT_BASE.hp + c.level * STAT_PER_LEVEL;
    c.maxMp = STAT_BASE.mp + c.level * STAT_PER_LEVEL;
    if (ups > 0) { c.hp = c.maxHp; c.mp = c.maxMp; }
    else {
      c.hp = clamp(num(c.hp, c.maxHp), 0, c.maxHp);
      c.mp = clamp(num(c.mp, c.maxMp), 0, c.maxMp);
    }
    c.next_level_exp = playerNextExp(c.level);
    const e = s.entities.find((x) => String(x.id) === pid);
    if (e) {
      e.level = c.level; e.maxHp = c.maxHp; e.hp = c.hp;
      e.maxMp = c.maxMp; e.mp = c.mp;
      e.exp = c.exp; e.expToNext = playerNextExp(c.level);
    }
  });
  const lead = s.entities.find((e) => ids.has(String(e.id)));
  if (lead) floater(s, `队伍 +${share}exp${moneyShare > 0 ? ` +${moneyShare}金` : ""}`, lead.x, lead.y - 1.3);
}

/** ★ 2026-12-02：可参与拾取的队友（组队 ∪ AI托管，存活且在场的 ally） */
function allyPickers(s: FieldSurvivalState): Entity[] {
  const ids = new Set<string>((s.partyIds || []).map(String));
  for (const id of (s.aiManagedIds || []).map(String)) ids.add(id);
  if (!ids.size) return [];
  return s.entities.filter(
    (e) => e.side === "ally" && e.alive !== false && ids.has(String(e.id)),
  );
}

/**
 * 系统数据 → t_plugin_session_data
 *
 * ★★ 2026-11-17 修复「数据被清空」（实体形象生成图 / 技能属性特效绑定全丢）：
 *   本函数原本是**全量覆盖写**（api.set 直接把内存态整个盖上去）。
 *   但帧 tick 每 20 拍无条件调一次本函数（entry.ts: SYS_PERSIST_EVERY_TICKS），
 *   于是只要某一拍内存态里某字段是空的（开局重建、restoreSys 未跑到、
 *   状态被 start/select 重置、跨会话切图重建等），那一拍就把 DB 里
 *   **已经存好的真数据覆盖成空**：
 *     · spriteGallery / spriteBinds  → 实体形象生成图与角色绑定消失
 *     · skillMeta / itemMeta        → 技能/物品的属性特效绑定消失
 *     · bagMeta / bagOrder          → 背包顺序与物品元数据消失
 *   实测（2026-11-17）：本 session 的 sys_state 里 spriteGallery=[]、spriteBinds={}、
 *   skillMeta={}、itemMeta={}，而同一用户的另一个 session 存档里数据完好。
 *
 *   修法：**读-改-写**（read-merge-write）——
 *   写入前先读回 DB 里的旧值，对「本次内存态里为空」的字段**保留 DB 旧值**，
 *   只在内存态确实有内容时才覆盖。这样即使某拍内存态残缺，也只会写回
 *   「内存态有值的部分 + DB 保留其余部分」，不会再把已有数据擦掉。
 *
 *   注意：内存态**有意**清空某字段时（如 sys_skill_sell 保留 skillMeta 但
 *   删技能名、用户主动解绑形象 sprite_bind_unbind），本函数会保留旧值。
 *   这类「显式删除」应走专门的 action 并直接写 DB —— 现有 action 里
 *   显式清空走的是 api.set 之外的路径，或写回的是内存态非空的新值，
 *   不受本函数影响。真正需要「清空」的场景（spriteGallery 清空图库）
 *   已在 sys_sprite_* action 内显式处理（见 applySpriteBindToEntities）。
 */
async function persistSys(context: PluginGameContext | undefined, s: FieldSurvivalState): Promise<void> {
  const api = context?.tsApi?.pluginData;
  if (!api?.set) return;
  try {
    // ★ 资产外置迁移（2026-11-18）：每拍落库前把内存里尚存的 inline 大 data:URL
    //   搬到独立资产 key 并改引用——正在游玩的会话由此自动瘦身（不必重新开局）。
    //   幂等：迁移完成后此处为零开销（无 data:URL 可搬）。
    await migrateSpriteAssetsInline(api, s);
    // ── 读回 DB 旧值（用于「内存空 → 保留旧值」的合并保护）──────────────
    // 失败不阻断：读不到就退化成原来的全量覆盖行为。
    let prev: any = null;
    try {
      const cur = await api.get(SYS_DATA_KEY);
      if (cur && typeof cur === "object") prev = cur;
    } catch { /* 读失败 → 退化为覆盖写 */ }

    // ★ 单调序号守门（2026-12-20「我的生成丢图」兜底）：内存态若被宿主侧回滚成旧快照
    //   （世界行影子重建等），内存里的 _sysSeq 会小于 DB 镜像已持久化的 _sysSeq。
    //   此时内存里的一切（含图库）都是过期的 → 本次拒写，保住 DB 里更新的镜像；
    //   等下次 restoreSys/start 把序号对齐后再恢复写入。序号只在通过守门时递增。
    const prevSeq = Math.round(num(prev?._sysSeq, 0));
    const memSeq = Math.round(num((s as any)._sysSeq, 0));
    if (prevSeq > memSeq) return;
    (s as any)._sysSeq = Math.max(memSeq, prevSeq) + 1;

    // 合并保护：内存态为空 → 用 DB 旧值顶上；内存态非空 → 用内存态。
    //
    // ★ 例外：用户**主动删除**（删图库最后一张 / 解绑最后一个角色）时，
    //   内存态确实变成空，但那是**故意的**，不能被旧值顶回来。
    //   这类 action 先置 (s as any)._sysForceEmpty = ["spriteGallery","spriteBinds",...]
    //   显式声明「这些字段本次允许写空」，本次 persistSys 就照写。
    const forceEmpty = new Set<string>(
      Array.isArray((s as any)._sysForceEmpty) ? (s as any)._sysForceEmpty.map(String) : [],
    );
    const keepIfEmpty = <T,>(mem: T, old: any, isEmpty: (v: any) => boolean, forceKey?: string): T => {
      if (forceKey && forceEmpty.has(forceKey)) return mem;   // 显式允许写空
      return (isEmpty(mem) && old !== undefined && old !== null && !isEmpty(old)) ? (old as T) : mem;
    };

    const memSpriteGallery = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
    const memSpriteBinds = (s as any).spriteBinds || {};
    const memSkillMeta = s.skillMeta || {};
    const memItemMeta = s.itemMeta || {};
    const memBagMeta = s.bagMeta || {};
    const memBagOrder = s.bagOrder || [];
    const memSkillOrder = s.skillOrder || [];
    const memNpcCards = s.npcCards || [];

    await api.set(SYS_DATA_KEY, {
      // ★ 单调序号（见上方守门注释）：每次成功落库 +1，restoreSys 对齐回内存
      _sysSeq: Math.round(num((s as any)._sysSeq, 0)),
      ring: s.ring || { items: [], skills: [] },
      party: s.partyIds || [],
      // ★ 2026-11-15：AI 托管名单（角色级）随系统数据持久化 —— 刷新页面后勾选状态不丢
      aiManagedIds: Array.isArray(s.aiManagedIds) ? s.aiManagedIds.map(String) : [],
      // ★ V2.1 行为链「更新角色卡」覆盖表（角色级关键信息字段）
      cardUpdates: (s as any).cardUpdates && typeof (s as any).cardUpdates === "object" ? (s as any).cardUpdates : {},
      npcCards: keepIfEmpty(memNpcCards, prev?.npcCards, (v) => !Array.isArray(v) || v.length === 0, "npcCards"),
      bagMeta: keepIfEmpty(memBagMeta, prev?.bagMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "bagMeta"),
      bagOrder: keepIfEmpty(memBagOrder, prev?.bagOrder, (v) => !Array.isArray(v) || v.length === 0, "bagOrder"),
      skillOrder: keepIfEmpty(memSkillOrder, prev?.skillOrder, (v) => !Array.isArray(v) || v.length === 0, "skillOrder"),
      shop: s.shopGoods || [],
      level: s.levelName || "",
      // ★ 属性特效绑定（技能/物品）——空则保留 DB 旧值（2026-11-17 数据清空修复）
      skillMeta: keepIfEmpty(memSkillMeta, prev?.skillMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "skillMeta"),
      itemMeta: keepIfEmpty(memItemMeta, prev?.itemMeta, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "itemMeta"),
      // ★ 2026-10-19 修复：刷新丢物品/钱
      //   旧版只存 bagMeta/bagOrder 但 itemsFromCard(card) 只读 card.items，
      //   刷新后 card.items 是默认空数组 → 商城买的东西全部消失。
      //   现在把 playerCard 的关键字段一起持久化；restoreSys 反向读回。
      card: {
        items: Array.isArray((s.playerCard || {}).items) ? (s.playerCard as any).items : [],
        money: Math.round(num((s.playerCard as any)?.money, 0)),
        level: Math.round(num((s.playerCard as any)?.level, 1)) || 1,
        exp: Math.round(num((s.playerCard as any)?.exp, 0)),
        hp: Math.round(num((s.playerCard as any)?.hp, 0)),
        mp: Math.round(num((s.playerCard as any)?.mp, 0)),
        skills: Array.isArray((s.playerCard as any)?.skills) ? (s.playerCard as any).skills : [],
      },
      // ★ 任务板：任务定义 + 玩家进度（掉线重连按 id 续上）
      questBoard: s.questBoard || [],
      quests: s.quests || {},
      // ★ 任务链：链进度（节点状态/分支选择），另存 pluginData["chain_state"] 双保险
      chainState: (s as any).chainState || {},
      // ★ 角色驻留地图：ally/spectator 角色停在别的地图（s.parked）→ 持久化到 t_plugin_session_data
      parked: (s as any).parked || {},
      // ★ 实体形象：生成图库 + 角色绑定（刷新后形象不丢）
      //   ★ 空则保留 DB 旧值（2026-11-17 数据清空修复）—— 图库/绑定一旦被空值覆盖，
      //     用户生成的实体形象图就永久消失，且无法从快照恢复。
      spriteGallery: keepIfEmpty(memSpriteGallery, prev?.spriteGallery, (v) => !Array.isArray(v) || v.length === 0, "spriteGallery"),
      spriteBinds: keepIfEmpty(memSpriteBinds, prev?.spriteBinds, (v) => !v || typeof v !== "object" || Object.keys(v).length === 0, "spriteBinds"),
    });
    // ★ game.md 对话功能：AI 故事角色位置/地图信息单独持久化（dataKey=ai_story_roles → t_plugin_session_data），
    //   后续开新局时 AI 聊天窗口能直接读到「陈彦现在在 mulberry_forest 地图 (12.3, -5.6)」，不用再遍历 entities。
    const aiRoles = collectAiStoryRoles(s);
    await api.set(AI_STORY_ROLES_KEY, {
      roles: aiRoles,
      level: s.levelName || "",
      updatedAt: Date.now(),
    });
  } catch { /* 落库失败不阻断玩法 */ }
}

/** ★ game.md 对话功能：收集所有 AI 故事角色的位置/地图信息（写入 t_plugin_session_data）
 *  包括 s.entities 中可见的 + s.parked 中驻留在别的地图的 */
function collectAiStoryRoles(s: FieldSurvivalState): Array<{
  id: string; name: string; roleType: string; side: string;
  x: number; y: number; mapName: string; alive: boolean; updatedAt: number;
}> {
  const arr: Array<{
    id: string; name: string; roleType: string; side: string;
    x: number; y: number; mapName: string; alive: boolean; updatedAt: number;
  }> = [];
  const ents = Array.isArray(s.entities) ? s.entities : [];
  for (const e of ents) {
    if (!e) continue;
    const rt = String((e as any).roleType || "");
    // 玩家自己 / 地图内置 NPC (TOWN_NPCS, side=neutral) / 怪物 都不进 AI 故事角色列表
    if (e.side === "player") continue;
    if (e.side === "enemy") continue;
    if (e.side === "neutral") continue;
    if (!rt) continue;
    arr.push({
      id: String(e.id || e.name || ""),
      name: String(e.name || e.id || ""),
      roleType: rt,
      side: String(e.side || ""),
      x: Math.round(num(e.x, 0) * 100) / 100,
      y: Math.round(num(e.y, 0) * 100) / 100,
      mapName: String((e as any).mapName || s.levelName || ""),
      alive: (e as any).alive !== false,
      updatedAt: Date.now(),
    });
  }
  // ★ 角色驻留地图：parked 中的角色也要加入 AI 故事角色列表（即使停在别的地图）
  const parkedObj: any = (s as any).parked || {};
  const roleMap = new Map((Array.isArray(s.roles) ? s.roles : []).map((r: any) => [String(r.id), r]));
  Object.keys(parkedObj).forEach((k) => {
    (Array.isArray(parkedObj[k]) ? parkedObj[k] : []).forEach((pe: any) => {
      if (!pe || !pe.id) return;
      const role = roleMap.get(String(pe.id)) || roleMap.get(String(pe.name));
      const rt2 = role ? String(role.roleType || "") : "";
      if (!rt2) return;
      // parked 实体没有 side，用 _baseSide 兜底
      const side2 = String(pe._baseSide || pe.side || "ally");
      arr.push({
        id: String(pe.id),
        name: String(pe.name || pe.id),
        roleType: rt2,
        side: side2,
        x: Math.round(num(pe.x, 0) * 100) / 100,
        y: Math.round(num(pe.y, 0) * 100) / 100,
        mapName: String(pe.mapName || k || ""),
        alive: pe.alive !== false,
        updatedAt: Date.now(),
      });
    });
  });
  return arr;
}

/** t_plugin_session_data → 系统数据 */
async function restoreSys(context: PluginGameContext | undefined, s: FieldSurvivalState): Promise<void> {
  const api = context?.tsApi?.pluginData;
  if (!api?.get) return;
  try {
    const d: any = await api.get(SYS_DATA_KEY);
    if (!d || typeof d !== "object") return;
    // ★ 序号对齐（persistSys 单调守门的基准）：镜像序号只升不降地灌回内存
    if (d._sysSeq != null) (s as any)._sysSeq = Math.max(Math.round(num((s as any)._sysSeq, 0)), Math.round(num(d._sysSeq, 0)));
    if (d.skillMeta && typeof d.skillMeta === "object") s.skillMeta = d.skillMeta;
    if (d.itemMeta && typeof d.itemMeta === "object") s.itemMeta = d.itemMeta;
    if (d.ring && typeof d.ring === "object") {
      s.ring = {
        items: Array.isArray(d.ring.items) ? d.ring.items : [],
        skills: Array.isArray(d.ring.skills) ? d.ring.skills.map(String) : [],
      };
    }
    // ★ game.md 组队跟随：队伍只在本次会话内由角色卡面板勾选决定，
    //   不再恢复旧存档（旧版本曾把全部友方角色自动编入队伍，恢复会继承错误的自动跟随）
    if (Array.isArray(d.party)) s.partyIds = [];
    // ★ 2026-11-15：恢复 AI 托管名单（角色级）—— 刷新页面后勾选状态保持
    if (Array.isArray(d.aiManagedIds)) s.aiManagedIds = d.aiManagedIds.map(String);
    // ★ V2.1：恢复行为链「更新角色卡」覆盖表
    if (d.cardUpdates && typeof d.cardUpdates === "object") (s as any).cardUpdates = d.cardUpdates;
    if (Array.isArray(d.npcCards)) s.npcCards = d.npcCards;
    if (d.bagMeta && typeof d.bagMeta === "object") s.bagMeta = d.bagMeta;
    if (Array.isArray(d.bagOrder)) s.bagOrder = d.bagOrder.map(String);
    // ★ 2026-10-19 修复：刷新丢物品/钱
    //   把持久化的 playerCard 关键字段灌回 s.playerCard（与 persistSys 对齐）
    //   必须在 buildItems/buildSkills 之前调用 → s.items / s.skills 才能拿到对的数量
    if (d.card && typeof d.card === "object") {
      const cur = (s.playerCard || {}) as Record<string, any>;
      const next = { ...cur };
      if (Array.isArray(d.card.items)) next.items = d.card.items.map((x: any) => x);
      if (typeof d.card.money === "number") next.money = d.card.money;
      if (typeof d.card.level === "number") next.level = d.card.level;
      if (typeof d.card.exp === "number") next.exp = d.card.exp;
      if (typeof d.card.hp === "number" && d.card.hp > 0) next.hp = d.card.hp;
      // ★ 2026-12-11 满血复活（用户定夺）：死亡瞬间持久化的 hp=0 原样恢复会卡死在
      //   alive=true/hp=0/phase=playing——entry 的 revive 分支（要求 alive=false）直接忽略，
      //   玩家永远 0 血。hp<=0 的存档视为「死亡存档」，不带 hp 字段恢复 →
      //   下游 initPlayerFromCard 取默认 st.maxHp，等价满血复活。
      if (typeof d.card.mp === "number") next.mp = d.card.mp;
      if (Array.isArray(d.card.skills)) next.skills = d.card.skills.map((x: any) => x);
      s.playerCard = next;
    }
    // ★ 技能排序：恢复 skillOrder（随后在 syncCardFromContext 里套回参数卡 skills 顺序）
    if (Array.isArray(d.skillOrder)) s.skillOrder = d.skillOrder.map(String).filter(Boolean);
    if (Array.isArray(d.shop) && d.shop.length) s.shopGoods = d.shop;
    if (str(d.level)) s.levelName = str(d.level, "");
    // ★ 角色驻留地图：恢复 s.parked（ally/spectator 角色停在别的地图的位置）
    if (d.parked && typeof d.parked === "object") (s as any).parked = d.parked;
    // ★ 实体形象：恢复图库与绑定（过滤掉结构不合法的条目，防止旧存档脏数据打崩渲染）
if (Array.isArray(d.spriteGallery)) {
      s.spriteGallery = d.spriteGallery
        .filter((g: any) => g && typeof g.image === "string" && g.image)
        .map((g: any) => {
          const gid = str(g.id, `sp_${Math.random().toString(36).slice(2, 8)}`);
          const rawSrc = str(g.source, "ai");
          // ★★ 存量修复（2026-12-12）：旧版 restoreSys 把所有 source 压成 "ai"，
          //   导致载具图（sp_veh_*）/实体图（sp_fresh_*）在存档恢复后被误判成「角色侧形象」
          //   → 角色面板的「我的生成」里混进载具图与实体图，删除/清空还会误伤。
          //   ★ id 前缀优先于 source 字段：存量条目 source 已被压成 "ai"（在白名单里），
          //     若只看 source 就修不回来 —— 前缀是各链路写入时固定带的，不会混淆。
          const byId = gid.startsWith("sp_veh_") ? "veh_ai"
            : gid.startsWith("sp_fresh_") ? "npc_ai"
            : "";
          const known = (["ai", "upload", "npc_ai", "npc_program", "veh_ai"] as string[]).includes(rawSrc);
          const source = byId || (known ? rawSrc : "ai");
          return {
            id: gid,
            image: String(g.image),
            prompt: str(g.prompt, ""),
            refCount: Math.round(num(g.refCount, 0)),
            source,
            createdAt: Math.round(num(g.createdAt, Date.now())),
            // ★ 2026-12-20：用途标签（dungeon/npc/invasion，空=legacy 由前端按 id 前缀兜底）
            //   与抠图方式一并带回——旧版 map 把 matting 丢了，刷新后前端品红兜底判定失准
            use: str((g as any).use, ""),
            matting: str((g as any).matting, ""),
          };
        });
    }
    if (d.spriteBinds && typeof d.spriteBinds === "object") {
      const binds: Record<string, any> = {};
      for (const [k, v] of Object.entries(d.spriteBinds as Record<string, any>)) {
        if (!k) continue;
        // ★ 兼容老存档 {id: imageStr} 与新格式 {id: {image, prompt, source, createdAt}}
        if (typeof v === "string" && v) {
          binds[String(k)] = { image: v, source: /^data:/i.test(v) ? "upload" : "preset" };
        } else if (v && typeof v === "object") {
          const img = str((v as any).image, "");
          if (!img) continue;
          binds[String(k)] = {
            image: img,
            prompt: str((v as any).prompt, ""),
            source: str((v as any).source, "preset") as any,
            createdAt: Math.round(num((v as any).createdAt, Date.now())),
          };
        }
      }
      (s as any).spriteBinds = binds;
    }
    // ★ 资产外置迁移（2026-11-18）：旧存档 sys_state 里的 inline data:URL → 独立资产 key。
    //   幂等；搬移后由下一拍 persistSys 写回瘦身 sys_state（见 migrateSpriteAssetsInline 注释）。
    await migrateSpriteAssetsInline(context?.tsApi?.pluginData, s);
    // ★ 任务板：恢复任务定义与玩家进度（按 id 续上，不清零）
    if (Array.isArray(d.questBoard)) {
      s.questBoard = d.questBoard.map((x: any, i: number) => normalizeQuestDef(x, i)).filter(Boolean) as QuestDef[];
    }
    if (d.quests && typeof d.quests === "object") {
      const q: Record<string, QuestProgress> = {};
      for (const [k, v] of Object.entries(d.quests as Record<string, any>)) {
        if (!v || typeof v !== "object") continue;
        const st2 = str((v as any).status, "active");
        q[String(k)] = {
          id: String(k),
          status: (["active", "done", "turned", "failed"].includes(st2) ? st2 : "active") as QuestProgress["status"],
          kill: (v as any).kill && typeof (v as any).kill === "object" ? (v as any).kill : {},
          gather: (v as any).gather && typeof (v as any).gather === "object" ? (v as any).gather : {},
          talked: (v as any).talked && typeof (v as any).talked === "object" ? (v as any).talked : {},
          arrived: (v as any).arrived === true,
          cargoId: str((v as any).cargoId, ""),
          acceptedTick: Math.round(num((v as any).acceptedTick, 0)),
          acceptedMap: str((v as any).acceptedMap, ""),
          turnedTick: Math.round(num((v as any).turnedTick, 0)),
          failReason: (["timeout", "cargo"].includes(str((v as any).failReason)) ? str((v as any).failReason) : undefined) as QuestProgress["failReason"],
        };
      }
      s.quests = q;
    }
    // ★ 任务进度容器兜底：库里没存过 quests 时保持 {}（否则首次 sys_quest_accept
    //   写 s.quests[id] 会因 undefined 抛错，被宿主当作 entry.js 执行失败）。
    if (!s.quests || typeof s.quests !== "object") s.quests = {};
    // ★ 任务链进度恢复（sys_state.chainState；pluginData["chain_state"] 由 restoreChainState 兜底）
    if (d.chainState && typeof d.chainState === "object") {
      (s as any).chainState = d.chainState as Record<string, ChainState>;
    }
    if (!(s as any).chainState || typeof (s as any).chainState !== "object") (s as any).chainState = {};
    // ★ 角色位置权威（ai_story_roles）：上次会话每个角色停在哪张图、哪个坐标。
    //   开局必须按这份数据就位——否则角色会被强行拉回 start_map，上一局的驻留全丢。
    try {
      const rd = await api.get(AI_STORY_ROLES_KEY);
      if (rd && Array.isArray((rd as any).roles)) {
        const m: Record<string, { x: number; y: number; mapName: string; name: string }> = {};
        for (const r of (rd as any).roles) {
          const k = String((r as any)?.id || (r as any)?.name || "");
          const nm = String((r as any)?.name || "");
          if (!k && !nm) continue;
          const rec = {
            x: num((r as any).x, 0),
            y: num((r as any).y, 0),
            mapName: str((r as any).mapName, ""),
            name: nm || k,
          };
          // 同一角色多条记录（库里可能存在重复 id）→ 后写覆盖前写，取最新位置
          if (k) m[k] = rec;
          if (nm) m["name:" + nm] = rec;
        }
        (s as any)._savedRolePos = m;
        if (!s.levelName && str((rd as any).level)) s.levelName = str((rd as any).level, "");
      }
    } catch { /* 读取失败走默认 spawn */ }
  } catch { /* 读取失败走默认 */ }
}

/** 从库里（ai_story_roles）取该角色上次保存的位置/地图；库里没有则返回 null（走默认 spawn） */
function savedRolePos(s: FieldSurvivalState, r: any): { x: number; y: number; mapName: string; name: string } | null {
  const m = (s as any)?._savedRolePos;
  if (!m || typeof m !== "object" || !r) return null;
  return m[String(r.id || "")] || m["name:" + String(r.name || "")] || null;
}

/** 商城：商城 agent（故事动态数据 + 常驻世界书）→ 商品；失败/为空则用插件自带物资 */
async function refreshShop(context: PluginGameContext | undefined, s: FieldSurvivalState, forceAgent = false): Promise<string[]> {
  const notes: string[] = [];
  const builtin = BUILTIN_SHOP_GOODS.map((g) => ({ ...g }));
  let story: ShopGood[] = [];
  const run = context?.tsApi?.agent?.run;
  if (run) {
    try {
      console.log("[商城] 调用 field-survival-shop-gener agent, context.tsApi.agent.run 存在:", typeof run);
      const r: any = await withTimeout(
        pluginAgentRun(context as any, "field-survival-shop-gener", {
          storyDigest: buildStoryDigest(context),
          worldBookDigest: str((context as any)?.worldBookDigest, ""),
          playerCard: s.playerCard || {},
          systemPrompt: PROMPT_FIELD_SURVIVAL_SHOP_GENER,
        }),
        20000,
        "shop agent timeout",
      );
      console.log("[商城] agent 返回原始数据:", JSON.stringify(r).slice(0, 300));
      const goods = r?.output?.goods;
      if (Array.isArray(goods) && goods.length > 0) {
        story = goods.slice(0, 14).map((g: any, i: number): ShopGood => {
          // ★ fix：g.name 可能是对象 {cn/zh/name/label/title}，必须走 str() 兜底
          const rawName = str(g?.name, `物资${i + 1}`).slice(0, 20);
          const kind = KIND_LIST.indexOf(String(g?.kind)) >= 0 ? String(g.kind) : guessKind(rawName);
          return {
            id: `s_${i}_${rawName}`,
            name: rawName,
            price: Math.max(1, Math.round(num(g?.price, 50))),
            kind,
            rarity: normRarity(g?.rarity),
            heal: Math.max(0, Math.round(num(g?.heal, defaultHeal(rawName, kind)))),
            desc: str(g?.desc, "").slice(0, 60),
            from: "story",
          };
        });
        console.log("[商城] agent 故事物资生成成功，共", story.length, "件:", story.map((x) => x.name).join(", "));
      } else {
        const errMsg = r?.error ? String(r.error).slice(0, 60) : (goods ? "agent 返回空数组" : "agent 未返回 goods 字段");
        console.log("[商城] agent 返回异常:", errMsg);
        notes.push(errMsg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 80) : String(err).slice(0, 80);
      console.error("[商城] agent 调用异常:", msg);
      notes.push(msg);
    }
  } else {
    console.warn("[商城] context.tsApi.agent.run 不存在，商城 agent 不可用，降级为内置物资");
  }
  s.shopGoods = [...story, ...builtin];
  s.shopSource = story.length ? "agent" : "builtin";
  if (notes.length) pushEvent(s, `商城生成降级：${notes[0]}`);
  return notes;
}

/**
 * ★ 2026-12-12 修「点技能不释放/特效消退慢」：dev-host/真实宿主的 action 全部串行排队
 *   （tick 也排同一条队），此前 start/sys_page/sys_trade_open 在 shopGoods 为空时
 *   同步 await 商城 agent（最长 20s）→ 队列被占死：期间技能点击全部排队、tick 停摆
 *   （vfx 靠 tick 推进 → 特效挂着不消退）。
 *   改为：先立即用内置物资上架兜底（不阻塞），商城 agent 转 fire-and-forget 后台跑，
 *   成功后替换列表 + pushEvent（前端下一 tick payload 自然收到）。
 */
function ensureShopGoods(context: PluginGameContext | undefined, s: FieldSurvivalState): void {
  if (Array.isArray(s.shopGoods) && s.shopGoods.length) return;
  s.shopGoods = BUILTIN_SHOP_GOODS.map((g) => ({ ...g }));
  s.shopSource = "builtin";
  if (!context?.tsApi?.agent?.run) return;
  void refreshShop(context, s)
    .then(() => persistSys(context, s))
    .catch(() => {});
}

/**
 * ★ 把前端传上来的商品对象归一成 ShopGood（地图集自带货单的购买通道）。
 *   货单在故事包里、由事件脚本下发，插件侧没有权威副本可查，
 *   所以 sys_shop_buy 允许直接带 good 上来；这里只做字段校验与钳制，
 *   价格必须是正整数（防止 undefined → 白拿）。
 */
function normalizeShopGoodParam(v: any): ShopGood | null {
  if (!v || typeof v !== "object") return null;
  const name = str(v.name).trim().slice(0, 40);
  const price = Math.round(num(v.price, 0));
  if (!name || !(price > 0)) return null;
  const kind = KIND_LIST.indexOf(str(v.kind)) >= 0 ? str(v.kind) : guessKind(name);
  return {
    id: str(v.id) || `story_${name}`,
    name,
    price,
    kind,
    rarity: normRarity(v.rarity),
    heal: Math.max(0, Math.round(num(v.heal, defaultHeal(name, kind)))),
    desc: str(v.desc).slice(0, 120),
    from: str(v.from) || "story",
    cat: str(v.cat) || undefined,
  };
}

// ---------------------------------------------------------------------------
// handle_action
// ---------------------------------------------------------------------------

/** ★ fix④（缺口②）：候选角色是否就是玩家本人（宿主 roles 里混入了用户角色，按 id / name 双判） */
function isPlayerRole(cand: any, playerRole: any): boolean {
  const cid = str(cand?.id);
  const cname = str(cand?.name);
  const pid = str(playerRole?.id);
  const pname = str(playerRole?.name);
  if (pid && cid && cid === pid) return true;
  if (pname && cname && cname === pname) return true;
  return false;
}

/** ★ 兼容旧存档：旧版 buildItems / buildSkills 会把空格子写成「物品4 / 备用物1」，
 *  并把重复出现的技能改名成「暗核共鸣2 / 暗核共鸣3」占格。
 *  老存档不重建的话，用户刷新页面看到的还是那批假格子（要等下一局 start 才清）。
 *  这里按「假名字特征」一次性识别并从参数卡重建。 */
function normalizeQuickbarLegacy(s: FieldSurvivalState): void {
  const items = Array.isArray(s.items) ? s.items : [];
  const skills = Array.isArray(s.skills) ? s.skills : [];
  const card = (s.playerCard || {}) as Record<string, unknown>;
  const badItem = items.some((it) => /^(物品\d+|备用物\d+)$/.test(String(it?.name || "")));
  const names = new Set(skills.map((k) => String(k?.name || "")));
  const badSkill = skills.some((k) => {
    const n = String(k?.name || "");
    if (/^(技能\d+|备用技\d+)$/.test(n)) return true;
    // 去重残留：X2 / X3，且同一列表里还存在 X
    const m = n.match(/^(.+?)(\d+)$/);
    return !!m && names.has(m[1]);
  });
  if (!badItem && !badSkill) return;
  if (badItem && Array.isArray(card.items)) s.items = buildItems(card, QUICKBAR_PAGE_SIZE, s.itemMeta);
  if (badSkill && Array.isArray(card.skills)) s.skills = buildSkills(card, QUICKBAR_PAGE_SIZE, s.skillMeta);
  clampQuickbarPages(s);
}

/** ★ 最近一次 handle_action 的 context 引用（damage() 等无 ctx 的深层函数 fire-and-forget 用） */
let lastPluginContext: PluginGameContext | undefined;
function ctxRef(): PluginGameContext | undefined { return lastPluginContext; }

/* ══════════════════════════════════════════════════════════════════════════
 * ★ 2026-12-13（技能延迟阻塞·无阻塞方案 批次2）：慢命令两段式 —— 受理即回执，后台执行。
 *
 * 为什么（根因）：
 *   宿主把 entry.handle_action 整段包在**会话锁**里（fast/slow 两把），慢命令在锁内
 *   `await LLM` 15~195s → ① 占住 slow 锁；② 更要命的是占住宿主 web 的
 *   HTTP 单飞槽（pluginTickInFlight）→ 期间帧 tick 被丢弃、玩家动作排队，
 *   表现为「点技能没反应、画面定格、特效挂着不消」。
 *
 * 怎么做：
 *   段①（锁内，毫秒级）：登记 pendingOps[opId] = {op,status:"running"} → 立即回执「已受理」
 *        ★ 宿主单飞槽在这一刻释放 → 后续 L0（skill/attack/item）立刻能发出去
 *   段②（锁外，无锁）：后台 await LLM → 世界照常推进，同类慢命令可并发
 *   段③（锁外，回写）：结果写进 pendingOps[opId]（state 是宿主内存态的**同一对象引用**
 *        —— 后端 PluginExecutor 原样传引用不 clone）→ 下一帧 push 自动带回前端（≤100ms）
 *
 * 不新增任何协议：ack 仍是 ack；结果走 state.pendingOps。
 * 前端按 opId 等结果（vue/src/pendingOps.ts 的 awaitOpResult）。
 * ══════════════════════════════════════════════════════════════════════════ */

/** ★ 受理型 action 名单（慢命令：LLM / 生图）—— 这些改为两段式执行 */
const ASYNC_ACTION_NAMES = new Set<string>([
    "sys_brain",
    "sys_chat",
    "sys_group_chat",
    "ai_plot_narrate",
    "sys_quest_ask",
    "sys_quest_generate",
    "sys_shop_refresh",
    "sys_sprite_generate",
    "ai_fresh_sprite",
    "ai_fresh_entities",
    "ai_vehicle_image",
    "ai_vehicle_blueprint",
    "ai_vehicle_blueprint_regen",
    "ai_vehicle_blueprint_pool",
    "ai_generate_segment_img",
    "ai_generate_segment_terrain",
    "ai_generate_segment_proto",
    "sys_trade_gift",
    "sys_trade_npc_gift",
    "sys_sms_speak",
    "sys_agent_run",
    // ★ 副本生成（2026-12-14 副本设计.详细.md §2.2）：走 LLM，必须两段式（受理毫秒级 + 结论回推）
    "sys_dungeon_generate",
    // ★ 空间副本邀请应答（§5.3）：角色有拒绝权，走 LLM → 两段式
    "sys_space_invite",
    // ★ 副本「agent图」模式：先生成原型插画再切图（生图耗时长 → 两段式）
    "sys_dungeon_generate_proto",
    // ★ AI 骰子（2026-12-16）：骰子内容走 agent 生成（LLM 几秒 → 两段式）
    "sys_dungeon_dice",
]);

/** 取权威 state（与 handle_action_inner 同一套版本校验，避免两处逻辑漂移） */
function resolveGameState(state: Record<string, any>, context: PluginGameContext): FieldSurvivalState {
  return state && Object.keys(state).length > 0
    && ((state as any).version === 2 || (state as any).version === 3 || (state as any).version === 4)
    ? (state as unknown as FieldSurvivalState)
    : emptyState(context);
}

/** pendingOps 上限（防 state 膨胀） */
const PENDING_OPS_MAX = 64;

export async function handle_action(
  action: string,
  params: Record<string, any>,
  state: Record<string, any>,
  context: PluginGameContext,
): Promise<{ code: number; message: string; state: FieldSurvivalState; response?: string; actions?: string[]; data?: Record<string, any> }> {
  // 非受理型 action → 原样同步执行（保持既有语义）
  if (!ASYNC_ACTION_NAMES.has(action)) {
    const r = await handle_action_inner(action, params, state, context);
    // ★ 2026-12-30 回执归属：请求自带 opId 时，把它随回执写进 state（__respOpId 与 response
    //   在同一次推送里到达）。前端 sendSysCmdAwait 此前只看「回执序号前进」就认账——
    //   HUD 每 2s 的延迟 ping（还插队）/ 敌方托管的 mob_intent 等并发回执会被当成
    //   「本次命令的结果」（实测副本里点「探查（喜帖）」弹的是「pong:pmy9wn…」、
    //   点「交谈（守夜人）」弹的是「mob_intent: 纸扎童 → flank」）。
    //   没带 opId 的动作写空串 → 不残留上一个动作的 opId。老前端不读这个字段，无影响。
    try { if (r && r.state) (r.state as any).__respOpId = String((params && (params as any).opId) || ""); } catch { /* ignore */ }
    return r;
  }

  const s = resolveGameState(state, context);
  const ps: Record<string, any> = (s as any).pendingOps && typeof (s as any).pendingOps === "object"
    ? ((s as any).pendingOps as Record<string, any>)
    : (((s as any).pendingOps = {}) as Record<string, any>);

  // opId：前端可自带（前端按 opId 等结果），否则宿主生成
  const opId = String((params && (params as any).opId) || `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  ps[opId] = { op: action, status: "running", at: Date.now() };
  const _keys = Object.keys(ps);
  if (_keys.length > PENDING_OPS_MAX) {
    for (const k of _keys.slice(0, _keys.length - PENDING_OPS_MAX)) delete ps[k];
  }
  (s as any).forceSync = true;

  const ctx = context;
  const p: Record<string, any> = params && typeof params === "object" ? { ...(params as any) } : {};

  // ★ 段②③：后台执行（锁外）。state 是同一对象引用 → 写字段即改内存态。
  void (async () => {
    try {
      const r: any = await handle_action_inner(action, p, s as any, ctx);
      // inner 若整体替换了 state（少见），把顶层字段合并回来，避免结果落在孤儿对象上
      if (r && r.state && r.state !== s) {
        try { Object.assign(s as any, r.state as any); } catch { /* ignore */ }
      }
      ps[opId] = {
        op: action,
        status: "done",
        at: Date.now(),
        response: String((r as any)?.response || ""),
        code: Number((r as any)?.code || 0),
      };
      (s as any).forceSync = true;
    } catch (e: any) {
      ps[opId] = { op: action, status: "failed", at: Date.now(), error: String(e?.message || e) };
      (s as any).forceSync = true;
    }
  })();

  (s as any).__respOpId = opId;          // ★ 2026-12-30 回执归属（见上方非受理型分支的说明）
  return {
    code: 0,
    message: "ok",
    state: s,
    response: `已受理：${action}`,
    data: { opId, accepted: true, op: action },
  };
}

/** ★ 2026-12-27 抠图覆盖结果播报（写进 state → 前端每拍都能看到）。
 *  为什么要播报：覆盖失败（宿主拒收大 payload / 资产被截断）此前是**静默**的 ——
 *  用户只看到「生成了纯色背景但是没有扣掉」，没有任何提示。
 *  现在成功/失败都留痕：前端 watch 到 ok=false 就给明确提示（可重试 / 改用后端抠图）。 */
async function noteSpriteCut(s: FieldSurvivalState, context: PluginGameContext | undefined, id: string, ok: boolean, msg: string): Promise<void> {
  (s as any).spriteCutNote = { id, ok, msg: msg || "", at: Date.now() };
  s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
  await persistSys(context, s);
}

async function handle_action_inner(
  action: string,
  params: Record<string, any>,
  state: Record<string, any>,
  context: PluginGameContext,
): Promise<{ code: number; message: string; state: FieldSurvivalState; response?: string; actions?: string[]; data?: Record<string, any> }> {
  lastPluginContext = context;
  const s: FieldSurvivalState = resolveGameState(state, context);

  /* ★ 2026-10-21 崩溃修复：旧版本存档 version 对得上但缺数组字段时，
   *   会把残缺 state 当完整 state 复用 → 前端 state.entities 为 undefined
   *   → state.value?.entities.find() 直接 NPE（安卓端 ui/game.html 崩）。
   *   这里统一补齐所有数组字段（缺才补，不动已有数据）。 */
  if (!Array.isArray((s as any).entities)) (s as any).entities = [];
  if (!Array.isArray((s as any).roles)) (s as any).roles = [];
  if (!Array.isArray((s as any).items)) (s as any).items = [];
  if (!Array.isArray((s as any).skills)) (s as any).skills = [];
  if (!Array.isArray((s as any).spriteGallery)) (s as any).spriteGallery = [];

  const okResp = (msg: string) => ({ code: 0, message: "ok", state: s, response: msg });

  // ★ 旧存档里的「备用物N / 暗核共鸣2」等假格子：进任何 action 时顺手重建一次
  normalizeQuickbarLegacy(s);

  switch (action) {
    case "ai_generate_segment_img": {
      // ★ M7 路段背景生图：prompt/refImages 由前端从路段 meta 组好传入。
      //  图片资产外置：pluginData key `convoy_img:<seg>`（不进 state，避免推送膨胀）；
      //  state 只写轻量标记 convoySegImg{seg,status} 供前端感知完成。
      // ★ seg 支持分叉变体后缀（"3" / "3#2" / "3#3"），图库 key 用原样字符串
      const segKey = String(params?.seg ?? 0);
      const prompt = str(params?.prompt, "");
      const refImages = Array.isArray(params?.refImages) ? params.refImages.map(String) : [];
      if (!prompt) {
        return { code: 400, message: "prompt required", state: s, response: "缺少生图 prompt" };
      }
      const r = await generateSegmentImageAI(context, prompt, refImages);
      if (!r.ok) {
        (s as any).convoySegImg = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段生图失败：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_img:${segKey}`, { dataUrl: r.image, prompt, at: Date.now() });
          (s as any).convoySegImg = { seg: segKey, status: "done", ref: `convoy_img:${segKey}`, at: Date.now() };
        } else {
          // 无 pluginData 通道（极端降级）：直接把图给出去（体积风险自担）
          (s as any).convoySegImg = { seg: segKey, status: "done", dataUrl: r.image, at: Date.now() };
        }
      } catch (e: any) {
        (s as any).convoySegImg = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段图片落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 背景图已生成` };
    }

    case "ai_generate_segment_terrain": {
      // ★ 路段地形 agent：入参 segKey/spec 摘要/terrainRef/width。
      //  结果落 pluginData `convoy_terrain:<segKey>`（Tiled 图块层，不进 state）；
      //  state 只写 convoyTerrain{seg,status,ref} 供前端感知后合并覆盖。
      const segKey = String(params?.seg ?? "");
      const width = Number(params?.width || 0);
      const spec = (params?.spec && typeof params.spec === "object") ? params.spec : {};
      const terrainRef = (params?.terrainRef && typeof params.terrainRef === "object") ? params.terrainRef : null;
      if (!segKey || !width || !terrainRef) {
        return { code: 400, message: "params required", state: s, response: "缺少 seg/width/terrainRef" };
      }
      (s as any).convoyTerrain = { seg: segKey, status: "pending", at: Date.now() };
      const meta = {
        seg: segKey, type: str((spec as any).type, ""), weather: str((spec as any).weather, ""), time: str((spec as any).time, ""),
        risk: str((spec as any).risk, ""), encounter: str((spec as any).encounter, ""),
        narration: str((spec as any).narration, "").slice(0, 300),
        enemies: Array.isArray((spec as any).enemies) ? (spec as any).enemies : [],
        chests: Array.isArray((spec as any).chests) ? (spec as any).chests : [],
        seed: Number((spec as any).seed || 0),
      };
      const r = await generateSegmentTerrainAI(context, meta, terrainRef, width, 20, segKey);
      if (!r.ok) {
        (s as any).convoyTerrain = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段地形生成失败（用确定性拼装兜底）：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_terrain:${segKey}`, { layers: r.layers, width, height: 20, at: Date.now() });
          (s as any).convoyTerrain = {
            seg: segKey, status: "done", ref: `convoy_terrain:${segKey}`,
            blockedCells: r.blocked, layout: r.layout, anchors: r.anchors, tilesetB: (r as any).tilesetB, note: r.note, at: Date.now(),
          };
        } else {
          (s as any).convoyTerrain = {
            seg: segKey, status: "done", layers: r.layers,
            blockedCells: r.blocked, layout: r.layout, anchors: r.anchors, tilesetB: (r as any).tilesetB, note: r.note, at: Date.now(),
          };
        }
      } catch (e: any) {
        (s as any).convoyTerrain = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段地形落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 地形已由 agent 生成` };
    }

    case "ai_generate_segment_proto": {
      // ★ V2（2026-12-08）先原型后切图：宿主只负责生 16:9 原型插画并外置 pluginData；
      //   切片/图集/覆盖注册全在前端（node 无图像库）。state 镜像 convoySegmentProto{seg,status,ref}。
      //   失败 status=failed 静默 → 前端回落 agent 设计单路径（玩法零阻断）。
      // ★ 2026-12-12 修「回包永远到不了前端 → 面板假超时失败」：
      //   本分支是 fire-and-forget（`void (async...)`），而宿主在 handle_action **返回那一刻**
      //   就把 state 快照推给前端了 → 之后写进 s 的 status=done/failed 永远推不出去
      //   → 前端永远停在「生成中」，90s 后自己判「超时失败」（图其实早生成好了）。
      //   修法：**结果同时落 pluginData**（`convoy_proto_status:<seg>`），
      //   前端轮询该键取回包（pluginData 是前后端共用的持久存储，与 state 推送时序无关）；
      //   state 镜像照旧保留（真宿主 tick 循环里可能被顺带带上）。
      const segKey = String(params?.seg ?? "");
      if (!segKey) return okResp("原型生图失败：缺 seg");
      const spec = (params?.spec && typeof params.spec === "object") ? params.spec as Record<string, any> : {};
      const tRef = (params?.terrainRef && typeof params.terrainRef === "object") ? params.terrainRef as Record<string, any> : {};
      const statusKey = `convoy_proto_status:${segKey}`;
      (s as any).convoySegmentProto = { seg: segKey, status: "pending", at: Date.now() };
      void context?.tsApi?.pluginData?.set?.(statusKey, { seg: segKey, status: "pending", at: Date.now() });
      void (async () => {
        try {
          const prompt = `${String(tRef?.desc || spec?.type || "末世公路场景")}｜${String(spec?.weather || "")}｜${String(spec?.time || "")}。${String(spec?.narration || tRef?.desc || "")}`;
          const img = await generateProtoImageAI(context, prompt, {
            agentName: SEG_IMG_AGENT,
            systemPrompt: PROMPT_CONVOY_PROTO_IMG,
            style: "side-scroll-postapoc",
          });
          if (!img.ok || !img.image) throw new Error(img.error || "原型生图失败");
          const refKey = `convoy_proto_img:${segKey}`;
          await context?.tsApi?.pluginData?.set?.(refKey, img.image);
          const done = { seg: segKey, status: "done", ref: refKey, at: Date.now() };
          (s as any).convoySegmentProto = done;
          await context?.tsApi?.pluginData?.set?.(statusKey, done);
        } catch (e: any) {
          const failed = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
          (s as any).convoySegmentProto = failed;
          await context?.tsApi?.pluginData?.set?.(statusKey, failed);
        }
      })();
      return okResp(`路段 #${segKey} 原型生图已发起`);
    }

    case "ai_generate_roadsection_info": {
      // ★ 路段信息 agent：叙述 + 分叉选项文案。结果落 pluginData `convoy_info:<segKey>`；
      //   state 只写 convoyInfo{seg,status,ref} 供前端感知后回填 fork.name / 段叙述。
      //   失败静默（status=failed），前端保持确定性文案，玩法零阻断。
      const segKey = String(params?.seg ?? "");
      const meta = (params?.meta && typeof params.meta === "object") ? params.meta as Record<string, unknown> : {};
      const forks = Array.isArray(params?.forks) ? (params.forks as Array<Record<string, unknown>>) : [];
      if (!segKey) {
        return { code: 400, message: "params required", state: s, response: "缺少 seg" };
      }
      (s as any).convoyInfo = { seg: segKey, status: "pending", at: Date.now() };
      const r = await generateRoadsectionInfoAI(context, meta, forks);
      if (!r.ok) {
        (s as any).convoyInfo = { seg: segKey, status: "failed", error: r.error, at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段信息生成失败（用确定性文案）：${r.error}` };
      }
      try {
        const api = context?.tsApi?.pluginData;
        if (api?.set) {
          await api.set(`convoy_info:${segKey}`, { narration: r.narration, mood: r.mood, weather: r.weather, time: r.time, hints: r.hints, forks: r.forks, at: Date.now() });
          (s as any).convoyInfo = { seg: segKey, status: "done", ref: `convoy_info:${segKey}`, at: Date.now() };
        } else {
          (s as any).convoyInfo = { seg: segKey, status: "done", narration: r.narration, mood: r.mood, weather: r.weather, time: r.time, hints: r.hints, forks: r.forks, at: Date.now() };
        }
      } catch (e: any) {
        (s as any).convoyInfo = { seg: segKey, status: "failed", error: String(e?.message || e), at: Date.now() };
        return { code: 0, message: "ok", state: s, response: `路段信息落库失败：${String(e?.message || e)}` };
      }
      return { code: 0, message: "ok", state: s, response: `路段 #${segKey} 信息已由 agent 生成` };
    }

    case "init":
    case "start_init": {
      // ★ 强制重置为初始选人状态，不依赖旧 state
      // 无论之前是 playing/over，第二次进入都必须回到 select 阶段
      const fresh = emptyState(context);
      // ★ v6：故事绑定视觉地图模板尽早注入（init 早于选人面板，前端 onMounted 即可读到）
      console.log("[map-diag] start_init");
      await ensureStoryVisualMap(context);
      // ★ 把宿主注入的当前世界身份写进 state 顶层（前端 storyMap / 角色面板 / 事件等
      //   都能从 state.value?.worldName 直接拿到，避开 ?story= URL 方案与 tsApi.ctx 的可用性问题）。
      const _wn = str((context as any)?.worldName, "");
      const _wid = (context as any)?.worldId;
      if (_wn) (fresh as any).worldName = _wn;
      if (_wid != null && _wid !== "") (fresh as any).worldId = _wid;
      fresh.roles = Array.isArray(context?.roles) ? context.roles : [];
      return { code: 0, message: "ok", state: fresh, response: "请选择友方 / 观战 / 敌对角色后开始" };
    }

    case "start": {
      const sel = (params?.selections || params || {}) as Record<string, any>;
      const participants: string[] = Array.isArray(sel.participants) ? sel.participants.map(String) : [];
      const spectators: string[] = Array.isArray(sel.spectators) ? sel.spectators.map(String) : [];
      const enemies: string[] = Array.isArray(sel.enemies) ? sel.enemies.map(String) : [];
      const roles = Array.isArray(context?.roles) ? context.roles : [];
      const byId = (id: string) => roles.find((r) => String((r as any).id) === id || String((r as any).name) === id);
      const playerRole = roles.find((r) => String((r as any).roleType) === "player") || roles[0];

      s.selections = { participants, spectators, enemies };
      // ★ 车队编队（2026-12-04）：把选人结果写进 convoy.party —— MemberPanel 的数据源。
      //   随后 convoy_init 时由 convoyMock 收进窗口账本并在后续镜像中带回前端。
      if (!(s as any).convoy || typeof (s as any).convoy !== "object") (s as any).convoy = {};
      (s as any).convoy.party = participants.map((id) => {
        const r = byId(id);
        return { id: String(id), name: r ? String((r as any).name) : String(id), avatar: "🧍", role: "队友" };
      });
      // ★ 必须在生成实体「之前」恢复库数据：要拿到上局的 level 与每个角色的位置/地图，
      //   否则 ally 会先按 start_map 默认落点生成，库里的驻留位置被覆盖（上一局白玩）。
      await restoreSys(context, s);
      (s as any)._sysRestored = true;
      // ★ 金币账本归一（2026-12-15）：老存档里 s.money（瓶盖账）与 playerCard.money（角色卡账）
      //   是两本独立的账 → 任务赚的钱进不了角色卡。恢复完立刻归一（取两本较大值，
      //   方向对玩家有利、不扣已赚的钱），之后以角色卡金币为唯一账本、s.money 只做镜像。
      (s as any)._goldRaised = normalizeGoldLedger(s);
      if (!(s as any).parked || typeof (s as any).parked !== "object") (s as any).parked = {};
      // ★ 任务板：库里没恢复出任务定义时，读 CLI 上传的 quest_defs（故事包自带任务表）
      await ensureQuestDefs(context, s);
      buildQuestView(s);
      // ★ 任务链：载入链定义（main-quests.json → pluginData["chain_defs"]）+ 恢复链进度
      await chainCmdPre(context, s);
      await restoreChainState(context, s);
      buildChainView(s);
      // ★ 本局关卡：库里上局 level 优先（按库恢复），其次前端上报，最后兜底 start_map
      // ★ 2026-12-21 修「刷新后副本状态错乱」（实测：副本里刷新页面 →
      //   HUD 还挂着「鎏金天鹅咖啡馆（空间）」，但玩家其实在路段1，地图/规则全对不上）：
      //   玩家在副本里时，前端开局上报的是**默认路段关卡** → 宿主把 levelName 覆盖成路段，
      //   而 dungeonContext 还在 → 宿主以为在路段、前端画路段、副本上下文成孤儿。
      //   修法：副本期间 levelName 以副本为准（忽略前端上报的路段名）。
      const dcRestore = (s as any).dungeonContext as any;
      const dungeonLevel = dcRestore ? str((dcRestore as any).levelName || (dcRestore as any).key) : "";
      const curLv = dungeonLevel
        ? dungeonLevel
        : (str(str((params as any)?.levelName) || s.levelName || "", "") || "Mulberry Town");
      s.levelName = curLv;
      s.entities = [];
      // ★ fix⑦：新开局清空实体后必须同时清 localMobsEpoch——restoreSys 会把上局的
      //   epoch 一并恢复，若不清，前端继续发同一 epoch 会被 applyLocalEnemies 当作
      //   "已接管"忽略 → 敌怪表死锁为空（配合 fix⑦ 的丢失重建兜底，双保险）。
      s.localMobsEpoch = 0;
      // ★ 2026-12-12「杀不死的野怪」：新开局同时清击杀记账（否则上局杀过的 id 会拦住本局重建）
      s.killedLocalMobIds = [];
      // ★ fix: 玩家/ally/spectator 统一归属 start_map（不依赖 map?.theme）
      // ★ 玩家出生点：优先读 ctx.tiledSpawn（dev-host 端从 Tiled JSON 的 entity_type=PLAYER|SPAWN_POINT
      //   对象解析出来的 { x, y }，编辑地图时挪动 SPAWN_POINT 即可改玩家出现位置），
      //   没有则用 PLAYER_SPAWN 默认值
      const tiledSpawn = (context && (context as any).tiledSpawn) || null;
      const px = tiledSpawn && Number.isFinite(tiledSpawn.x) ? tiledSpawn.x : PLAYER_SPAWN.x;
      const py = tiledSpawn && Number.isFinite(tiledSpawn.y) ? tiledSpawn.y : PLAYER_SPAWN.y;
      const startMapName = (tiledSpawn && tiledSpawn.mapName) || "Mulberry Town";
      const playerEnt = makeEntity(playerRole as any, "player", px, py, 0);
      (playerEnt as any).mapName = curLv;
      s.entities.push(playerEnt);
      // ★ game.md 等级系统：等级/经验取参数卡，四维按公式重算（HP/MP 取卡面值并夹进满值上限）
      initPlayerFromCard(s, playerRole as any);
      participants.forEach((id, i) => {
        const r = byId(id);
        if (!r) return;
        // ★ fix④（缺口②）：参展列表里若混入玩家本人（宿主 roles 含用户角色、前端默认 push 玩家 id），
        //   不再生成一份同名友方 —— 否则开局即出现"另一个我"跟着自己跑
        if (isPlayerRole(r, playerRole)) return;
        // ★ 默认落点：第一张图可活动区域按索引均分分散（不再围着玩家出生点扎堆）
        const dp = defaultSpawnPoint(s, i, participants.length);
        const allyEntity = makeEntity(r, "ally", dp.x, dp.y, i);
        // ★ 按库恢复位置：库里记着该角色上局停在哪张图、哪个坐标 → 直接就位。
        //   库里没有记录的新角色才走默认落点。
        const savedPos = savedRolePos(s, r);
        if (savedPos) {
          allyEntity.x = savedPos.x;
          allyEntity.y = savedPos.y;
          (allyEntity as any).mapName = savedPos.mapName || startMapName;
        } else {
          (allyEntity as any).mapName = startMapName; // fix: ally belongs to start_map, NOT follow player across maps
          // ★ start 时 enemyNav 必然为 null（网格来自前端上报）→ 先落点打标，
          //   拿到 walkGrid 后由 fixSpawnWithNav 推到最近可走格，保证不在墙里 / 障碍物里
          if (enemyNav) {
            const free = navNearestFree(enemyNav, dp.x, dp.y, 0.4, 8);
            if (free) { allyEntity.x = free.x; allyEntity.y = free.y; }
          } else {
            (allyEntity as any)._needNavFix = true;
          }
        }
        // ★ 角色停在别的地图 → 进 parked，玩家切到那张图才看得见他们（在原地）
        if ((allyEntity as any).mapName !== curLv) {
          const pk = String((allyEntity as any).mapName);
          ((s as any).parked[pk] = (s as any).parked[pk] || []).push(allyEntity);
        } else {
          s.entities.push(allyEntity);
        }
      });
      // ★ v4：敌对角色落在「最近的野区」内
      //   （玩家出生于城镇安全区，若沿用"围绕玩家 30~60 米"的落点会落进城镇内部）
      const startRegion = nearestWildRegion(PLAYER_SPAWN.x, PLAYER_SPAWN.y);
      enemies.forEach((id, i) => {
        const r = byId(id);
        // ★ fix④（缺口②）：玩家本人不会被复制成"敌对角色"（同 id / 同名的 1:1 排除）
        if (r && isPlayerRole(r, playerRole)) return;
        const at = regionSpawnPoint(s, startRegion);
        const e = r
          ? makeEntity(r, "enemy", at.x, at.y, i)
          : makeEntity({ id, name: id }, "enemy", at.x, at.y, i);
        (e as any).regionId = startRegion.id;
        (e as any).homeX = at.x;
        (e as any).homeY = at.y;
        (e as any).aiState = "idle";
        s.entities.push(e);
      });
      spectators.forEach((id) => {
        const r = byId(id);
        if (!r) return;
        const se: any = { ...makeEntity(r, "spectator", -40, -40 + s.entities.length * 4, 0), alive: true, mapName: startMapName };
        const sp = savedRolePos(s, r);
        if (sp) { se.x = sp.x; se.y = sp.y; se.mapName = sp.mapName || startMapName; }
        if (se.mapName !== curLv) {
          (s as any).parked[String(se.mapName)] = (s as any).parked[String(se.mapName)] || [];
          (s as any).parked[String(se.mapName)].push(se);
        } else {
          s.entities.push(se);
        }
      });
      // ★ 不再自动 spawn 无明确阵营的 AI 故事角色（避免地图上冒出莫名 NPC）；
      //   玩家自己 / participants / spectators / enemies 已在上方生成；
      //   角色卡面板仍会展示所有 AI 故事角色（仅位置为空 → 不会出实体）。
      // ★ map-gener agent：用故事动态数据生成地图（存 t_plugin_session_data.map_data）
      // ★ v6：先注入当前故事的视觉地图模板（本会话已有 map_visual 则跳过），再取玩法元数据
      await ensureStoryVisualMap(context, s);
      s.map = await ensureMapData(context);
      s.mapSource = (s.map?.notes || "").includes("fallback") ? "fallback" : "agent";

      // ★ v4：区域划分（城镇安全区 + 6 野区）写入 map.zones —— 主地图与小地图据此显示区域名称
      //   城镇区名跟随当前关卡名（不再一律写死「晨曦镇」→ 换图后串名）。
      //   中文显示名由前端 getLevelDisplayName 二次修正（能读 Tiled JSON 里的中文名）。
      if (s.map) {
        s.map.zones = buildZonesForMap("", curLv);
      }
      // ★ v4：建立城镇（安全区：建筑 + 中立角色）与区域运行时状态
      ensureTown(s);
      initRegions(s);
      // ★ v4：初始铺怪 —— 每个野区各刷满自己的配额（城镇配额 0，安全区内无野怪）
      // ★ 2026-12-21 修「副本内混入路段野怪（start 路径）」：
      //   副本期间敌怪权威 = 副本 spawns（sys_dungeon_enter 落地的那批）。
      //   但 start 开头无条件按**路段地图**铺了 6 个野区的野怪（25 只 mob_wood_*/mob_wild_* …）
      //   → 玩家在副本里刷新页面后，副本里凭空出现 25 只路段哥布林/蝙蝠（实测复活后
      //   「存活敌人 25 个」），它们按内置 FSM 追人 → 又变成「副本内被追杀」。
      //   修法：副本期间不铺路段野区的怪（副本实体由 dcRestore 分支按 spawns 复原）。
      if (!dungeonLevel) {
        WORLD_REGIONS.forEach((r) => { if (!r.safe && r.mobs > 0) spawnRegionMobs(s, r, r.mobs); });
      }
      // ★ v4：宝箱 / 血瓶仍按地图数据铺设一次（区域刷新只补野怪，不重置宝箱）
      // ★ 2026-12-21：副本期间不铺路段地图的宝箱 / 血瓶（副本的拾取走 spec.interact，
      //   这里铺的是路段世界的战利品 → 副本里凭空出现路段宝箱/血瓶，同属「路段物件混入副本」）。
      if (!dungeonLevel) {
        if (!s.chests.length) {
          (s.map?.chests || []).forEach((c, i) => {
            s.chests.push({
              ...(c as any),
              id: `chest_map_${i}`,
              x: clampX(num((c as any).x, 0)),
              y: clampY(num((c as any).y, 0)),
              opened: false,
            });
          });
        }
        if (!s.potions.length) {
          (s.map?.potions || []).forEach((p, i) => {
            s.potions.push({
              id: `potion_map_${i}`,
              x: clampX(num((p as any).x, 0)),
              y: clampY(num((p as any).y, 0)),
              heal: num((p as any).heal, 40),
            });
          });
        }
        // 兜底：地图数据没给宝箱 / 血瓶时，按野区（非城镇）各铺 3 个
        if (!s.chests.length) {
          ["wood", "ruin", "wild"].forEach((rid, i) => {
            const r = WORLD_REGIONS.find((z) => z.id === rid) as RegionDef;
            const at = regionSpawnPoint(s, r);
            s.chests.push({ id: `chest_${rid}_${i}`, x: at.x, y: at.y, opened: false, loot: { exp: 12 + i * 5, money: 10 + i * 4, item: "干粮" } });
          });
        }
        if (!s.potions.length) {
          ["shore", "mine", "marsh"].forEach((rid, i) => {
            const r = WORLD_REGIONS.find((z) => z.id === rid) as RegionDef;
            const at = regionSpawnPoint(s, r);
            s.potions.push({ id: `potion_${rid}_${i}`, x: at.x, y: at.y, heal: 24 + i * 6 });
          });
        }
      }
      // ★ v5：恢复系统面板持久化数据（纳戒 / 队伍 / 角色卡 / 背包顺序 / 商城）
      // ★ 已在实体生成前恢复过一次（要拿角色位置）；这里不再重复，
      //   否则库里的旧 parked 会覆盖刚按 ai_story_roles 归位好的驻留数据。
      if (!(s as any)._sysRestored) {
        await restoreSys(context, s);
        (s as any)._goldRaised = normalizeGoldLedger(s);   // ★ 金币账本归一（2026-12-15）
      }
      // ★ 修复：restoreSys 恢复 skillMeta 后必须重跑 buildSkills（否则 syncCardFromContext
      //   可能因 card 未变而 return，skills 仍是空 effects_type）
      s.skills = buildSkills(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.skillMeta);
      s.items = buildItems(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.itemMeta);   // ★ 开局重建物品栏（顺带清掉旧存档里的「备用物N」假格子）
      clampQuickbarPages(s);
      syncCardFromContext(s, context); // ★ start 也同步参数卡
      // ★ 2026-12-21：副本期间**不采纳**前端上报的路段关卡名（副本关卡名以副本为准）
      if (str((params as any)?.levelName) && !dungeonLevel) {
        s.levelName = str((params as any).levelName, s.levelName || "");
      }
      // ★ fix：开局 levelName 与前端对齐（前端 DEFAULT_START_LEVEL = "Mulberry Town"）。
      //   不再用 map.theme（如"野外·清晨"）兜底——theme 与前端关卡名分属两套命名，
      //   混用会让 ally.mapName 对齐到 theme，第一个 tick 上报 "Mulberry Town" 时
      //   handleLevelChange 把 ally park 进 theme 名下的错误地图（ally 凭空消失）。
      if (!s.levelName) s.levelName = startMapName;
      // ★ 库里 sys_state.parked 与 ai_story_roles 可能同时记录了同一角色，
      //   归位后先去重再落库，否则开局即出现分身（原本要等到第一次切图才收敛）。
      dedupeRoles(s);
      // ★ game.md 对话功能：AI 故事角色 spawn 完毕 → 立即把位置/地图信息写入 t_plugin_session_data
      await persistSys(context, s);
      // fix: _levelAt 必须初始化为当前 levelName，防止残留旧值导致 tick 误触发 handleLevelChange
      (s as any)._levelAt = s.levelName || startMapName;
      // ★ 按数据库权威：库里记录的上局地图与前端开局地图（DEFAULT_START_LEVEL）不一致时，
      //   通过 teleportTarget 通道让前端跟着切过去（前端 watch 它 → switchLevel）。
      //   否则前端停在 start_map、宿主 levelName 是上局的图 → 第一个 tick 上报的
      //   levelName 与 ally.mapName 不符 → 全员被 park 出当前图（开局看不到 ally）。
      if (s.levelName && s.levelName !== startMapName) {
        const me0 = s.entities.find((e2: any) => e2.side === "player");
        s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
        issueTeleport(s, {
          mapName: s.levelName,
          x: me0 ? (me0 as any).x : 0,
          y: me0 ? (me0 as any).y : 0,
          name: s.levelName,
          rev: s.sysRevision,
        });
      }
      // fix: entity mapName 对齐到最终 levelName（ally/spectator 用 startMapName 初始化，
      //   但 levelName 可能是 "MulberryTown" 或其他值，handleLevelChange 依赖精确匹配）
      const finalStartMap = s.levelName || startMapName;
      (s.entities || []).forEach((e: any) => {
        if (e.side === "enemy") return;
        if (!e.mapName || e.mapName === startMapName) e.mapName = finalStartMap;
      });
      // ★ game.md 组队跟随：开局默认【不】组队——只有角色卡面板勾选「组队跟随」的角色
      //   才会跟随用户帮打怪（未组队角色原地待命，绝不自动跟随）
      if (!Array.isArray(s.partyIds)) s.partyIds = [];
      ensureNpcCards(s, s.levelName || "");
      // ★ game.md 商城：开局即建货源——改后台补货（内置兜底立即上架，agent 异步），
      //   不再同步 await 商城 agent 占死 action 队列（修点技能延迟/特效消退慢）
      ensureShopGoods(context, s);
      s.writeback = null;
      s.phase = "playing";
      s.tick = 0;
      const theme = str(s.map?.theme, "野外");
      const narration = str(s.map?.narration, "");
      s.events = [
        narration || `进入「${theme}」：操作你的角色，击杀敌人、开启宝箱、拾取血瓶。`,
      ];
      // ★ 金币账本归一的提示补在这里（上面 s.events 会被整体重置 → 提示必须放在重置之后）
      const _gr = (s as any)._goldRaised;
      if (_gr && _gr.raised) {
        pushEvent(s, `金币账本已对齐：+${_gr.delta} 金（旧任务/开箱奖励结算，现已可花）`);
      }
      // ★ 2026-12-21 修「刷新后副本状态错乱」第 2 段：
      //   s.entities = [] 把副本实体（dungeon_*）与被邀请的客人（spaceguest_*）一起清空了
      //   → 刷新回来副本变成空房、客人消失（而且 AI 托管名单里还有这个角色 → 前端建假实体）。
      //   这里按副本上下文里的存档（spawns / guests）重新落地，并把玩家放回副本入口，
      //   再下发传送让前端切回副本关卡（前端地图由副本储存位注册）。
      if (dcRestore) {
        const dkey = str((dcRestore as any).key || "");
        const dlevel = str((dcRestore as any).levelName || dkey) || dkey;
        const dspec = ((dcRestore as any).spec || {}) as any;
        const dspawns = Array.isArray((dcRestore as any).spawns) ? ((dcRestore as any).spawns as any[]) : [];
        const dguests = Array.isArray((dcRestore as any).guests) ? ((dcRestore as any).guests as any[]) : [];
        spawnDungeonEntities(s, dkey, dspawns);
        // ★ 2026-12-30：诡异实体（_w_：boss/野怪/NPC）不在 spawns 里 → 按 spec.weird 再落一遍
        relandDungeonWeirdEntities(s, dkey, dspec);
        // 客人复原（被邀请进空间副本的旁观者）
        const dplayer = s.entities.find((e) => e.side === "player");
        for (const g of dguests) {
          const gid = str((g as any)?.roleId || "");
          if (!gid) continue;
          if (s.entities.some((e: any) => String((e as any).originRoleId || "") === gid)) continue;
          const gc = (s.npcCards || []).find((c: any) => String(c.id) === gid);
          const gent = makeEntity({
            id: `spaceguest_${gid}_${Date.now().toString(36)}`,
            name: String((g as any)?.name || gc?.name || gid),
            hp: Math.max(1, Math.round(num((g as any)?.hp, num(gc?.hp, 100)) || 100)),
            level: Math.max(1, Math.round(num((g as any)?.level, num(gc?.level, 1)) || 1)),
          }, "spectator", dplayer ? dplayer.x + 1.5 : 0, dplayer ? dplayer.y : 0, s.entities.length) as any;
          gent.maxHp = gent.hp;
          gent.mapName = dlevel;
          gent.dungeonKey = dkey;
          gent.isLocal = true;
          (gent as any).originRoleId = gid;
          // ★ 2026-12-29：客人实体形象跟**来源角色**的绑定走（落地时就贴，不等下一次 apply）
          s.entities.push(gent);
          applySpriteBindToEntities(s, gid);
        }
        // 玩家落回副本入口
        const dent = (dspec.entrance || {}) as Record<string, any>;
        const dme = s.entities.find((e) => e.side === "player");
        if (dme) {
          dme.x = num(dent.x, num(dme.x, 0));
          dme.y = num(dent.y, num(dme.y, 0));
          dme.vx = 0;
          dme.vy = 0;
          (dme as any).mapName = dlevel;
        }
        s.levelName = dlevel;
        (s as any)._levelAt = dlevel;
        s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
        issueTeleport(s, {
          mapName: dlevel,
          x: dme ? num(dme.x, 0) : 0,
          y: dme ? num(dme.y, 0) : 0,
          name: str((dcRestore as any).title) || dlevel,
          rev: s.sysRevision,
        });
        pushEvent(s, `已回到副本「${str((dcRestore as any).title) || dlevel}」`);
      }
      return okResp(`进入「${theme}」`);
    }

    case "tick": {
      if (s.phase !== "playing") return okResp("");
      // ★ P1 打击感：震屏/顿帧衰减（每 tick -1 帧）
      if (s.screenShake !== undefined && s.screenShake > 0) {
        s.screenShake -= 1;
        if (s.screenShake === 0) s.screenShakeIntensity = 0;
      }
      if (s.hitStopFrames !== undefined && s.hitStopFrames > 0) s.hitStopFrames -= 1;
      s.writeback = null;          // ★ v5：上一帧回写已由宿主消费，清空避免重复写
      // ★ teleportTarget 保活：只清除「已过期」的目标，新签发的必须活够 TELEPORT_KEEP_MS
      //   （此前在这里无条件清空 → 与 sys_travel 抢跑，把刚签发的传送目标抹掉，
      //     前端永远收不到 → 跨图传送失效。详见 issueTeleport 处注释。）
      clearExpiredTeleport(s);
      s.tick += 1;
      // ★ 2026-12-21 路段出生点安全区：随 localEnemies 每 tick 上报（App.segmentSpawnSafeZones）。
      //   放在 applyLocalEnemies 之前独立读取——applyLocalEnemies 有 epoch 幂等门控
      //   （世代未变直接早退），而安全区随设置开关即时变化（勾选/取消必须当拍生效）。
      //   空数组照收（清上一关卡残留）；载荷不带该字段（旧前端）则保持原值。
      const __szPayload = (params as any)?.localEnemies?.safeZones;
      if (Array.isArray(__szPayload)) {
        s.safeZones = (__szPayload as any[])
          .filter((z: any) => z && Number.isFinite(Number(z.x)) && Number.isFinite(Number(z.y)))
          .map((z: any) => ({
            name: str(z.name, ""),
            x: Number(z.x),
            y: Number(z.y),
            r: z.r != null && Number.isFinite(Number(z.r)) ? Number(z.r) : undefined,
            rx: z.rx != null && Number.isFinite(Number(z.rx)) ? Number(z.rx) : undefined,
            ry: z.ry != null && Number.isFinite(Number(z.ry)) ? Number(z.ry) : undefined,
          }));
      }
      // ★ fix⑤（缺口①）：前端上报 localEnemies（{epoch,bounds,list}）时，先据此重建当前关卡敌怪表
      const localBuilt = applyLocalEnemies(s, (params as any)?.localEnemies);
      // ★ 诡异副本立绘保活（2026-12-16）：state 往返剥掉的 customSprite 按 dungeonWeird 补回
      reattachDungeonWeirdSprites(s);
      // ★ 副本物件形象保活（2026-12-19）：同上，按 dungeonContext.spec.interact 补回
      reattachDungeonPropSprites(s);
      // ★ 2026-12-12：把「意图早于实体接入」时排队的 mob_intent 补挂到刚收编的实体上。
      flushQueuedMobIntents(s);
      void localBuilt;
      // ★ 敌人碰撞：前端只在切图那一次带上可行走网格（tileset 属性只有 iframe 侧解过）
      applyEnemyNavPayload((params as any)?.walkGrid);
      // ★ 拿到本图碰撞网格后，把开局 / 动态生成的未校正落点推到最近可走格（防卡墙 / 卡障碍）
      fixSpawnWithNav(s);
      // ★ v5：同步系统面板（当前地图名 / 参数卡外部改动 / 角色卡位置 / 队伍）
      // fix: tick levelName 来自前端 currentLevelName ref，只有 switchLevel 完成后才会更新。
      //   sys_travel 设置了 s.levelName=target 但前端还没切图 → levelName 还是旧值。
      //   不加 guard 会把 target 覆盖回旧值，导致 handleLevelChange 错误触发，entities 全消失。
      if (str((params as any)?.levelName)) {
        const incomingLv = str((params as any).levelName);
        const ackLv = (s as any)._levelAt || "";
        if ((s as any)._travelPending) {
          // sys_travel 发起、前端尚未完成切图：忽略前端旧地图名，
          // 直到前端上报目标名才解除 pending（防止 pending target 被旧值覆盖）
          if (incomingLv === s.levelName) {
            (s as any)._travelPending = false;
            (s as any)._travelNeed = null;
          }
        } else {
          // 无 pending 传送：前端上报即权威（含走路穿传送门的 switchLevel——
          // ★ fix：此前三条件 guard 在"走路切图"时全部不匹配 → levelName 永不更新
          //   → handleLevelChange 永不触发 → 未组队 ally 不进 parked，两张图都画同一批角色）
          // ★ 2026-12-21 修「副本上下文被前端覆盖成孤儿」：副本期间前端可能还在
          //   路段图（前端切副本失败 / 复活后未回副本）→ 它上报的**非副本**关卡名
          //   若被采纳，宿主 levelName 变成路段、dungeonContext 还在 → 状态自相矛盾
          //   （实测：复活后 levelName=convoySeg1，而副本上下文还在）。
          //   修法：副本期间只接受**副本关卡名**。
          const dcNow = (s as any).dungeonContext as any;
          const dcLv = dcNow ? str(dcNow.levelName || dcNow.key) : "";
          if (!(dcNow && dcLv && incomingLv !== dcLv)) {
            s.levelName = incomingLv;
          }
          void ackLv;
        }
        // else: keep s.levelName as-is (sys_travel's pending target); front will switchLevel
        // and the next tick will carry the new value (matches s.levelName) → safe to adopt.
      }
      // ★ 2026-12-21 切图看门狗：sys_dungeon_enter 下发了 teleportTarget，但前端迟迟没上报目标关卡名
      //   （实测：进副本后前端保持旧路段图、玩家被原路段野怪打死）→ 传送目标被消费/过期后按需重发。
      //   每次重发换新 rev（前端 watch 按 rev 去重，不会重复传送）。
      if ((s as any)._travelPending && (s as any)._travelNeed) {
        const need = (s as any)._travelNeed as any;
        const ageMs = Date.now() - num(need.lastIssueAt, 0);
        if (!s.teleportTarget && ageMs >= 1500 && String(need.mapName || "") === String(s.levelName || "")) {
          s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
          issueTeleport(s, {
            mapName: str(need.mapName),
            x: num(need.x, 0),
            y: num(need.y, 0),
            name: str(need.name) || str(need.mapName),
            rev: s.sysRevision,
          });
          need.lastIssueAt = Date.now();
          console.log(`[convoy] 切图看门狗：前端尚未上报「${str(need.mapName)}」→ 重发 teleportTarget rev=${s.sysRevision}`);
        }
      }
      syncCardFromContext(s, context);
      applyBagAttributes(s); // ★ game.md 背包被动属性加成（Defense/Attack/Life/Blue）
      syncPlayerCardStats(s); // ★ game.md 等级系统：等级/经验/HP/MP → 动态角色卡（变化才回写）
      ensureNpcCards(s, s.levelName || "");
      if (s.tick % SYS_PERSIST_EVERY_TICKS === 0) void persistSys(context, s);
      // ★ 载具（2026-12-07）：乘坐态点击空地 = 指挥驾驶员 NPC 领路（客户端随 tick 上报）
      if ((s as any).vehicleRide && (params as any)?.driverMoveTo) {
        const dm = (params as any).driverMoveTo;
        if (Number.isFinite(num(dm?.x, NaN)) && Number.isFinite(num(dm?.y, NaN))) {
          (s as any).driverMoveTo = { x: num(dm.x, 0), y: num(dm.y, 0) };
        }
      }
      // ★ 诊断探针（2026-12-16）：step() 抛错会让后续逐帧规则（限时/回头/禁区）全部失效，
      //   但异常会被宿主动作层吞掉 → 这里把栈写进 state，前端一眼能看出断在哪。
      try {
        step(s, params?.input || params, params?.player);
      } catch (e) {
        (s as any)._stepErr = String((e as any)?.stack || e);
      }
      // ★ 角色驻留地图：检测到玩家换图后，非组队角色留在原图（停车），组队角色跟来
      if (s.levelName && s.levelName !== (s as any)._levelAt) {
        handleLevelChange(s, true);
        (s as any)._levelAt = s.levelName;
        ensureNpcCards(s, s.levelName || "");
      }
      // ★ 任务板：非 confirm 的到达目标走到即完成 + 护送货物跟随 + 限时超时 + 重算任务视图
      syncQuestArriveAuto(s);
      checkQuestTimeouts(s);
      buildQuestView(s);
      // ★ 任务链：重算链视图（节点进度 / 分支待抉择 / 链完成状态）
      if (Array.isArray((s as any).chainBoard) && (s as any).chainBoard.length) buildChainView(s);
      // ★ fix（事件日志被污染）：**只在「敌怪表真的变了」时报一次**，不要每 tick 报。
      //   前端 localEnemies 清单每 tick 都带（epoch 相同则宿主忽略），
      //   若这里无条件 pushEvent → 事件日志每秒刷一条「当前关卡敌怪已接入宿主 AI（N 只）」，
      //   把真正的战斗事件冲掉（实测 376 tick 里刷了 35 条）。
      //   判定：本次重建的只数与上次不同，或本地敌怪世代号变了 → 才算「变了」。
      //   ★ 2026-11-16 修正：播报只数**真敌怪**（side=enemy）——此前把中立练习假人也
      //     算进去，城镇里一只野怪都没有却播「敌怪已接入宿主 AI（4 只）」，用户以为
      //     野怪没刷出来（4 只全是演武场 stand/duel 假人）。纯假人重建不播报。
      if (localBuilt > 0) {
        const hostileBuilt = s.entities.filter((e) => e.side === "enemy" && isLocalEnemyId(e.id)).length;
        const _lb = (s as any)._lastLocalBuilt ?? -1;
        const _le = num(s.localMobsEpoch, 0);
        const _lpe = (s as any)._lastLocalEpoch ?? -1;
        if (hostileBuilt > 0 && (_lb !== localBuilt || _lpe !== _le)) {
          (s as any)._lastLocalBuilt = localBuilt;
          (s as any)._lastLocalEpoch = _le;
          pushEvent(s, `当前关卡敌怪已接入宿主 AI（${hostileBuilt} 只）`);
        } else if (_lb !== localBuilt || _lpe !== _le) {
          // 计数变了但不播报（如纯假人图）也要推进标记，避免下一处敌怪进图时误判「没变」
          (s as any)._lastLocalBuilt = localBuilt;
          (s as any)._lastLocalEpoch = _le;
        }
      }
      return okResp("");
    }

    case "skill": {
      // ★ 诡异规则「别出声」：技能更响 → 违规即失败（缺口①）
      if (checkDungeonRule(s, "noise", "你释放了技能")) return okResp("副本失败：违反了这里的规矩");
      if (s.phase !== "playing") return okResp("");
      s.axeMode = false; // ★ 斧头破坏模式：使用技能即收起
      const idx = num(params?.index, 0);
      const slotIdx = s.skillPage * QUICKBAR_PAGE_SIZE + idx;
      const skill = s.skills[slotIdx];
      const player = s.entities.find((e) => e.side === "player");
      if (!skill || skill.empty || !skill.name || !player || !player.alive) return okResp("");
      // ★ 2026-12-13：冷却判定以绝对时间戳 cdUntilMs 为准（与前端本地同口径），
      //   旧存档无该字段时回退 cdLeft。
      if (Number((skill as any).cdUntilMs) > 0 ? Date.now() < Number((skill as any).cdUntilMs) : skill.cdLeft > 0)
        return okResp(`${skill.name} 冷却中`);
      // ★ 空放：无目标也正常施放（特效/CD 照常），只是没有伤害结算
      // ★ BUG-3 修复（2026-11-12）：命中判定用前端上报的实时位姿（与 attack 对称）。
      //   原来只用 state 里的玩家位置，而 state 来自落库快照（最多滞后 2s）→
      //   玩家明明站在射程内却空放。castRef 仅作本次判定的参考点，不写回 state
      //   （位姿由 tick 的 pose 落库）。
      const castRef = (params?.player && Number.isFinite(num(params.player.x, NaN)) && Number.isFinite(num(params.player.y, NaN)))
        ? { x: num(params.player.x, player.x), y: num(params.player.y, player.y) }
        : player;
      // ★ V2（2026-11-13）：攻击形状（circle=圆形 V1 行为 / cone=朝向扇形）
      //   朝向 = 客户端上报的实时 facing（★ 已改八方向 snap；不做自动索敌转向，
      //   R5 验收 2026-11-14：「扇形区域跟朝向一致」）。
      //   ⚠️ 指示区与判定用**同一个** inAttackRange + 同一组常量 → 不会出现「看到扇形却打到外面」。
      //   ★ V2_2 射程分离：近战技能 2m / 远程技能 4m（判定与指示区同源 attackRangeOf）。
      const skillShape = attackShapeOf(skill);
      const skillRange = attackRangeOf(skill);
      const skillFacing = resolveCastFacing(params, castRef, player.facing, null);
      const targets = s.entities.filter((e) => e.side === "enemy" && e.alive && !e.deathMs
        && inAttackRange(skillShape, castRef.x, castRef.y, skillFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, skillRange));
      skill.cdLeft = skill.cd;
      // ★ 2026-12-13：绝对冷却到期时间（毫秒）
      (skill as any).cdUntilMs = Date.now() + Math.max(0, Math.round(num(skill.cd, 0))) * TICK_MS_MS;
      // ★ v5：通用特效（无专属特效时）—— 角色小跳 + 飘字
      (player as any).actionBobMs = 300;
      floater(s, skill.name, player.x, player.y - 1.7);
      // ★ V2：攻击范围指示区（circle=粉红圆形 / cone=粉红扇形），半径=判定半径
      pushRangeIndicator(s, {
        shape: skillShape, x: castRef.x, y: castRef.y, radius: skillRange,
        facing: skillFacing, halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon((skill as any).effects_type),
      });
      // ★ game.md 技能特效：远程→火球 / 治疗→治疗环 / 加强→护盾环 / 其余→冲斩刀光
      const fx = skillFxKind(skill);
      if (fx === "heal") {
        pushVfx(s, { kind: "heal_ring", entityId: player.id, x: player.x, y: player.y, life: 18, total: 18, color: effectColor((skill as any).effects_type, "#7CFFB2"), icon: effectIcon((skill as any).effects_type), size: 1.0 });
      } else if (fx === "buff") {
        pushVfx(s, { kind: "buff_ring", entityId: player.id, x: player.x, y: player.y, life: 30, total: 30, color: effectColor((skill as any).effects_type, "#9CCFFF"), icon: effectIcon((skill as any).effects_type), size: 1.0 });
        // ★ V2：施加 buff → 头顶绿色徽章（此前玩家的 buff 技能压根不入 buffs 列表）
        applyBuff(s, player, { name: skill.name, icon: effectIcon((skill as any).effects_type) });
      } else if (fx === "ranged") {
        const t0 = targets[0];
        pushVfx(s, {
          kind: "fireball", entityId: player.id, targetEntityId: t0?.id,
          x: player.x, y: player.y, targetX: t0?.x ?? player.x, targetY: t0?.y ?? player.y,
          facing: player.facing, life: 16, total: 16, color: effectColor((skill as any).effects_type, "#ff6a00"), icon: effectIcon((skill as any).effects_type), size: 1.0,
        });
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: player.id, x: player.x, y: player.y, facing: player.facing, life: 12, total: 12, color: effectColor((skill as any).effects_type, "#fff"), icon: effectIcon((skill as any).effects_type), size: 1.6 });
      }
      targets.slice(0, 3).forEach((t) =>
        // ★ V2：致伤来源 = 该技能（头顶徽章圈内显示技能的 effects_type 图标）
        damage(s, t, skill.power, player, { icon: effectIcon((skill as any).effects_type), label: skill.name }));
      pushEvent(s, targets.length ? `施放 ${skill.name}，命中 ${Math.min(3, targets.length)} 个目标` : `施放 ${skill.name}`);
      return okResp(targets.length ? `${skill.name}` : `${skill.name}（空放）`);
    }

    /* ============ ★ 方案一 + 三：点击自动逼近 & 普攻 ============ */
    case "goto_enemy": {
      if (s.phase !== "playing") return okResp("");
      const targetId = str(params?.targetId, "");
      const skillIdx = num(params?.skillIdx, 0);
      const target = s.entities.find((e) => e.id === targetId && e.alive !== false);
      if (!target) return okResp("目标已消失");
      s.autoApproach = { targetId, skillIdx, phase: "moving" };
      return okResp(`正在接近 ${target.name}…`);
    }

    // ★ 2026-12-12 载具乘坐镜像：前端上车/下车时上报 convoy_vehicle_board（此前宿主从未
    //   写 vehicleRide → 恒 null，damage 代伤 / driverMoveTo 指挥 / attack 载具攻击力镜像全接不上）。
    case "convoy_vehicle_board": {
      const op = str(params?.op, "on");
      if (op === "off") {
        (s as any).vehicleRide = null;
        (s as any).driverMoveTo = null;
        return okResp("已下车");
      }
      const vid = str(params?.vehicleId);
      if (!vid) return okResp("缺少 vehicleId");
      (s as any).vehicleRide = {
        vehicleId: vid,
        mode: params?.mode === "ride" ? "ride" : "drive",
        driverNpc: params?.driverNpc ? str(params.driverNpc) : null,
        // ★ 2026-12-12 驾驶补血：临时乘客名单（前端车库卡 passengersTemp）随上报镜像，
        //   healRideGroup 据此给「载具+驾驶员+乘客」群体回血
        passengers: Array.isArray(params?.passengers) ? params.passengers.map((x: any) => String(x)).filter(Boolean) : [],
      };
      return okResp(`乘坐载具 ${vid}`);
    }

    case "attack": {
      if (s.phase !== "playing") return okResp("");
      const player = s.entities.find((e) => e.side === "player");
      if (!player || !player.alive) return okResp("");
      // ★ 诡异规则「别出声」：普攻会出声 → 违规即失败（缺口①）
      if (checkDungeonRule(s, "noise", "你挥了一下")) return okResp("副本失败：违反了这里的规矩");
      // ★ 方案三：普攻——在主手武器射程内找最近活敌，短冷却无消耗
      //   ★ 练习假人（trainingDummy，side=neutral）也算合法攻击目标——
      //   玩家点了假人 → damage() 正常结算；kills/exp 走下面的 dummy 特判（不给经验）
      const enemies = s.entities.filter((e) =>
        (e.side === "enemy" || (e as any).trainingDummy === true) && e.alive !== false);
      // ★ BUG-3 修复（2026-11-12）：普攻判定也用前端上报的实时位姿。
      //   原来只用 state 里的玩家位置判 4m 范围，而 state 来自落库快照（滞后 2s，
      //   移动 3m/s → 6m 偏差）→ 玩家视觉上已贴近野怪，点了却说「附近没有敌人」。
      //   与 case "skill" / case "tick" 对齐（它们都用 params.player 的 lastLocalPose）。
      //   atkRef 仅作本次判定的参考点，不写回 state。
      const atkRef = (params?.player && Number.isFinite(num(params.player.x, NaN)) && Number.isFinite(num(params.player.y, NaN)))
        ? { x: num(params.player.x, player.x), y: num(params.player.y, player.y) }
        : player;
      // 渐隐期（deathMs>0）的尸体不再可选中——否则玩家会对正在消失的尸体空挥一次
      // ★ V2（2026-11-13）：普攻的攻击形状取「主手武器的 attack_shape」（缺省 circle = V1 行为）。
      //   ⚠️ 指示区与判定必须一致：cone 时命中也受朝向限制，否则「看到扇形却打外面」比没指示更糟。
      //   ★ V2_2 射程分离：普攻射程也按主手武器（近战武器/空手 2m，远程武器 4m）。
      const mainItem0 = mergeBag(itemsFromCard(s.playerCard || {}), s.bagMeta, s.bagOrder, s.itemMeta).find((x) => (x.type || "") === "atk");
      // ★ 2026-12-12 载具技能参数（vehSkill）：射程/形状按参数覆盖（melee=2m / range=4m；circle/cone）——
      //   与下方结算加成（vsAtk/vsPower）同源，前端 castSkill 载具分支携带。
      const vs0 = ((params as any)?.vehSkill && typeof (params as any).vehSkill === "object") ? (params as any).vehSkill : null;
      const atkShape = (vs0 && vs0.attack_shape === "cone") ? "cone" : attackShapeOf(mainItem0);
      const atkRange = vs0 ? (String(vs0.range) === "range" ? 4 : 2) : attackRangeOf(mainItem0);
      // ★ 2026-11-14 R5 验收修正：朝向严格 = 玩家 facing（八方向），不自动索敌转向
      const atkFacing = resolveCastFacing(params, atkRef, player.facing, null);
      const inRange = enemies.filter((e) => !e.deathMs
        && inAttackRange(atkShape, atkRef.x, atkRef.y, atkFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, atkRange));
      if (!inRange.length) {
        // ★ 2026-12-12 载具技能空放（用户口径：驾驶时周围没有野怪，点技能特效也要出来）：
        //   范围指示 + 飘字 + 专属特效照常出（远程→火球朝朝向飞满射程 / 近战→冲斩刀光），
        //   只是没有伤害结算。普通普攻空放维持原样（只回「附近没有敌人」）。
        if (vs0) {
          const _eff = str(vs0.effects_type, "");
          (player as any).actionBobMs = 200;
          floater(s, str(params?.skillName || "载具技能"), atkRef.x, atkRef.y - 1.7);
          pushRangeIndicator(s, {
            shape: atkShape, x: atkRef.x, y: atkRef.y, radius: atkRange,
            facing: atkFacing, halfAngleDeg: CONE_HALF_ANGLE_DEG,
            icon: effectIcon(_eff || mainItem0?.effects_type),
          });
          const _rad = (atkFacing * Math.PI) / 180;
          const _tx = atkRef.x + Math.cos(_rad) * atkRange;
          const _ty = atkRef.y + Math.sin(_rad) * atkRange;
          if (String(vs0.range) === "range") {
            pushVfx(s, { kind: "fireball", entityId: player.id, x: atkRef.x, y: atkRef.y, targetX: _tx, targetY: _ty, facing: atkFacing, life: 16, total: 16, color: effectColor(_eff, "#ff6a00"), icon: effectIcon(_eff), size: 1.0 });
          } else {
            pushVfx(s, { kind: "slash_arc", entityId: player.id, x: atkRef.x, y: atkRef.y, facing: atkFacing, life: 12, total: 12, color: effectColor(_eff, "#fff"), icon: effectIcon(_eff), size: 1.6 });
          }
          return okResp("附近没有敌人（技能已空放）");
        }
        // ★ M3-2：带 targetId 时优先给精确原因（不存在 / 太远），不笼统说「附近没有敌人」
        const wantId0 = str(params?.targetId);
        if (wantId0) {
          const anywhere0 = enemies.find((e) => e.id === wantId0 && !e.deathMs);
          return okResp(anywhere0
            ? `目标 ${anywhere0.name}（${wantId0}）距离超过攻击范围（>${atkRange}m），请先靠近再攻击`
            : `目标 ${wantId0} 不存在或已死亡（可用 query_state 查看当前存活敌人）`);
        }
        return okResp("附近没有敌人");
      }
      // ★ M3-2（2026-11-12，网络通信机制 v3 §10）：MCP kill_mob 指定目标 ——
      //   params.targetId 在范围内则精确选它（AI 看准哪只杀哪只）；
      //   不在范围/不存在 → 面向 AI 的可读错误（M3-8）；缺省仍选最近（前端点击行为不变）。
      const wantId = str(params?.targetId);
      let target = inRange.reduce((best, e) => (!best || dist(atkRef, e) < dist(atkRef, best) ? e : best), inRange[0]);
      if (wantId) {
        const wanted = inRange.find((e) => e.id === wantId);
        if (!wanted) {
          const anywhere = enemies.find((e) => e.id === wantId && !e.deathMs);
          return okResp(anywhere
            ? `目标 ${anywhere.name}（${wantId}）距离超过攻击范围（>${atkRange}m），请先靠近再攻击`
            : `目标 ${wantId} 不存在或已死亡（可用 query_state 查看当前存活敌人）`);
        }
        target = wanted;
      }
      // ★ 载具（2026-12-07）：驾驶/乘坐中攻击走载具攻击力（技能/物品切换为载具套的设计口径）
      // ★ 2026-12-12 载具参数卡生效（修「驾驶时点载具技能没效果」）：前端 castSkill 载具分支
      //   把技能参数（power/cost/cd/range/attack_shape/atk，载具参数卡可调，车库权威）随
      //   vehSkill 带上来 —— 结算 = 载具攻击力 + 附加攻击，伤害再叠加威力；射程/形状按参数
      //   覆盖（此前技能名只是飘字，伤害与普通攻击无差别、无 CD 无消耗 → 用户实测"没效果"）。
      const rideV = (s as any).vehicleRide;
      const vehAtkEnt = rideV?.vehicleId
        ? s.entities.find((e) => e.id === `veh_${rideV.vehicleId}` && e.alive !== false) || null
        : null;
      const vs = vs0;
      const vsAtk = vs ? Math.max(0, Math.round(num(vs.atk, 0))) : 0;
      const vsPower = vs ? Math.max(0, Math.round(num(vs.power, 0))) : 0;
      const atkBase = (vehAtkEnt ? num(vehAtkEnt.atk, player.atk) : player.atk) + vsAtk;
      let dmg = Math.max(1, Math.round(atkBase * 0.6 + vsPower));
      // ★ 副本天气机制（v0.7.0）：雨雪沙尘天器械湿滑 → 玩家普攻伤害 × 修正
      const _wm = dungeonWeatherOf(s);
      if (_wm && _wm.playerAtkMul !== 1) dmg = Math.max(1, Math.round(dmg * _wm.playerAtkMul));
      (player as any).actionBobMs = 200;
      const atkLabel = vs ? str(params?.skillName || "载具技能") : (vehAtkEnt ? str(params?.skillName || "载具攻击") : "普攻");
      floater(s, atkLabel, player.x, player.y - 1.7);
      // ★ V2：普攻也出攻击范围指示区（circle=圆形 / cone=扇形），与判定区完全一致
      //   ★ 2026-12-12：载具技能时图案随技能特效（vs.effects_type）
      pushRangeIndicator(s, {
        shape: atkShape, x: atkRef.x, y: atkRef.y, radius: atkRange,
        facing: atkFacing, halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon(vs ? (str(vs.effects_type, "") || mainItem0?.effects_type) : mainItem0?.effects_type),
      });
      // ★ P2：普攻带当前武器/主手物品的 effects_type（从 playerCard 第一件 atk 装备推断，无则默认白）
      // ★ 2026-12-12 载具技能属性特效（修「保存了特效没效果、图案不变」）：载具技能命中按
      //   vs.effects_type 出专属特效——远程→火球投射 / 近战→冲斩刀光（同角色技能口径，
      //   颜色/图标随特效类型；此前只有 damage 的 icon 换了、画面上根本没推 VFX）。
      const mainItem = mainItem0;
      if (vs) {
        const _eff = str(vs.effects_type, "");
        if (String(vs.range) === "range") {
          pushVfx(s, { kind: "fireball", entityId: player.id, targetEntityId: target.id, x: player.x, y: player.y, targetX: target.x, targetY: target.y, facing: num(player.facing, 0), life: 16, total: 16, color: effectColor(_eff, "#ff6a00"), icon: effectIcon(_eff), size: 1.0 });
        } else {
          pushVfx(s, { kind: "slash_arc", entityId: player.id, x: player.x, y: player.y, facing: player.facing, life: 12, total: 12, color: effectColor(_eff, "#fff"), icon: effectIcon(_eff), size: 1.6 });
        }
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: player.id, x: player.x, y: player.y, facing: player.facing, life: 12, total: 12, color: effectColor(mainItem?.effects_type, "#fff"), size: 1.2 });
      }
      // ★ V2：致伤来源 = 主手武器（无武器 effects_type → 徽章圈内兜底「伤」）
      // ★ 2026-12-12：载具技能特效优先（参数卡「属性特效」）→ 普攻武器特效
      damage(s, target, dmg, player, { icon: effectIcon(vs ? (str(vs.effects_type, "") || mainItem?.effects_type) : mainItem?.effects_type), label: vs ? atkLabel : "普攻" });
      // ★ 2026-12-12：载具技能结算文案带技能名（此前恒为「普攻命中」→ 用户看不出技能生效）
      pushEvent(s, vs ? `${atkLabel}命中 ${target.name}，伤害 ${dmg}` : `普攻命中 ${target.name}，伤害 ${dmg}`);
      return okResp(`${atkLabel} → ${target.name} -${dmg}`);
    }

    case "item": {
      if (s.phase !== "playing") return okResp("");
      const idx = num(params?.index, 0);
      const slotIdx = s.itemPage * QUICKBAR_PAGE_SIZE + idx;
      const item = s.items[slotIdx];
      if (!item || item.empty || !item.name || item.count <= 0) return okResp("");
      // ★ game.md 物品栏使用：与背包面板同一套 type 分路特效 / 耐久 / 属性逻辑
      return okResp(useBagItem(s, item.name));
    }

    /* ============ ★ v5：系统面板（背包 / 纳戒 / 商城 / 技能 / 地图 / 角色卡）============ */

    case "sys": {
      // 前端打开系统面板时上报已知关卡（大地图）与当前地图名
      const levels = Array.isArray(params?.levels) ? params.levels.map(String).filter(Boolean) : [];
      const displayNames = Array.isArray(params?.displayNames) ? params.displayNames.map(String) : [];
      if (levels.length) {
        s.mapNodes = levels.map((n, i) => ({
          name: n,
          display: displayNames[i] || n,
          x: 160 + (i % 4) * 260,
          y: 140 + Math.floor(i / 4) * 200,
        }));
      }
      if (str(params?.levelName)) s.levelName = str(params.levelName, s.levelName || "");
      if (!s.ring) s.ring = { items: [], skills: [] };
      if (!Array.isArray(s.partyIds)) s.partyIds = [];
      if (!s.shopGoods || !s.shopGoods.length) ensureShopGoods(context, s);
      ensureNpcCards(s, s.levelName || "");
      // sys_page 打开面板是高频路径：存档也转后台，不再阻塞 action 队列
      void persistSys(context, s).catch(() => {});
      return okResp("");
    }

    case "sys_sell": {
      const name = str(params?.name);
      const ask = Math.max(1, Math.round(num(params?.count, 1)));
      const card = (s.playerCard || {}) as Record<string, any>;
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder);
      const it = bag.find((x) => x.name === name);
      if (!it) return okResp(`背包里没有「${name}」`);
      const sold = Math.min(ask, it.count);
      const gain = sellPrice(it) * sold;
      const nextBag = bag
        .map((x) => (x.name === name ? { ...x, count: x.count - sold } : x))
        .filter((x) => x.count > 0);
      patchCard(s, { items: serializeBag(nextBag, card.items), money: Math.round(num(card.money, 0)) + gain });
      pushEvent(s, `卖出 ${name}×${sold}，获得 ${gain} 金钱`);
      const me = playerEntity(s);
      if (me) floater(s, `+${gain} 金`, me.x, me.y - 1.5);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`卖出 ${name}×${sold}（+${gain} 金）`);
    }

    case "sys_use_item": {
      // 背包 / 物品栏点击使用：type 分路特效 / 耐久 / 属性逻辑统一在 useBagItem
      const name = str(params?.name);
      const msg = useBagItem(s, name);
      // ★ 野怪击杀奖励③：核类物品命中骰子 → 问 AI「获得什么技能」并写入参数卡
      let tail = "";
      if ((s as any)._pendingCoreGrant) {
        (s as any)._pendingCoreGrant = false;
        tail = await grantCoreSkill(s, context);
      }
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(msg + tail);
    }

    case "sys_skill_pool": {
      // ★ 野怪击杀奖励：下发「暗核可授予的技能池」（宿主 / 前端 / 事件脚本可调用）
      //   params.pool: string[]；params.meta: { 技能名: skillMeta 字段 }（可选，缺省按名字推断）
      const pool = Array.isArray(params?.pool) ? params.pool.map((x: unknown) => cleanSkillName(x).slice(0, 12)).filter(Boolean) : [];
      s.skillPool = pool;
      const metaIn = (params?.meta && typeof params.meta === "object" ? params.meta : null) as Record<string, any> | null;
      if (metaIn) {
        s.skillMeta = { ...(s.skillMeta || {}) };
        Object.keys(metaIn).forEach((k) => {
          const nm = cleanSkillName(k).slice(0, 12);
          if (!nm) return;
          const m = metaIn[k] || {};
          (s.skillMeta as any)[skillKey(nm)] = {
            power: Math.max(0, Math.round(num(m.power, 12))),
            cost: Math.max(0, Math.round(num(m.cost, 0))),
            cd: Math.max(1, Math.round(num(m.cd, 24))),
            type: (["atk", "heal", "buff"] as const).includes(String(m.type) as any) ? String(m.type) : inferSkillType(nm).type,
            range: String(m.range) === "ranged" ? "ranged" : inferSkillType(nm).range,
            lv: Math.max(1, Math.round(num(m.lv, 1))),
            buff_type: BUFF_TYPES.includes(String(m.buff_type)) ? String(m.buff_type) : "",
            effects_type: typeof m.effects_type === "string" ? m.effects_type : "",
          };
        });
        s.skills = buildSkills(s.playerCard || {}, QUICKBAR_PAGE_SIZE, s.skillMeta);
        clampQuickbarPages(s);
      }
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`技能池已更新（${pool.length} 项）：${pool.slice(0, 8).join("、")}`);
    }

    /* ============================================================
       ★ 任务板（spec：events/任务事件/任务板.事件.md）
       ============================================================ */
    case "sys_quest_pool": {
      // 下发/覆盖任务定义（宿主 / 事件脚本 / CLI 上传 quest_defs）
      const arr = Array.isArray(params?.defs) ? params.defs
        : Array.isArray(params?.quests) ? params.quests
        : Array.isArray(params) ? (params as any)
        : [];
      const defs = arr.map((x: any, i: number) => normalizeQuestDef(x, i)).filter(Boolean) as QuestDef[];
      if (!defs.length) return okResp("任务池为空（未提供 defs）");
      const mode = str(params?.mode, "merge");
      if (mode === "replace") s.questBoard = defs;
      else {
        const map = new Map(questList(s).map((q) => [String(q.id), q]));
        defs.forEach((d) => map.set(String(d.id), d));
        s.questBoard = Array.from(map.values());
      }
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`任务板已更新（${s.questBoard.length} 条，本次 ${defs.length} 条）`);
    }

    case "sys_quest_board": {
      // 打开任务板：重算视图（可接 / 进行中 / 待交 / 已交）
      if (!Array.isArray(s.questBoard) || !s.questBoard.length) {
        const n = await ensureQuestDefs(context, s);
        if (n > 0) pushEvent(s, `任务板载入 ${n} 条委托`);
      }
      syncQuestArriveAuto(s);
      buildQuestView(s);
      const v = (s as any).questView || { available: [], active: [], done: [], turned: [] };
      return okResp(`任务板：可接 ${v.available.length} · 进行中 ${v.active.length} · 待交 ${v.done.length}`);
    }

    case "sys_quest_accept": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      // ★ fix：这里**不能**用 ensureProg() 预创建进度 —— 它会先生成 {id,status:"active"}，
      //   紧接着的 `p.status === "active"` 守卫就把「首次接取」误判成「已经在进行中」并提前返回，
      //   结果 acceptedTick / kill·gather·talked 计数容器 / cargoId 全部缺失：
      //     · 限时任务（timeLimitTicks）acceptedTick 缺失 → 永不超时
      //     · 护送任务 cargo 不生成 → 护送玩法失效
      //   改为只读既有进度做守卫（s.quests 容器本身仍需保证存在）。
      if (!s.quests || typeof s.quests !== "object") s.quests = {};
      const existing = s.quests[String(def.id)];
      if (existing && existing.status === "active") return okResp(`「${def.title}」已经在进行中`);
      if (existing && existing.status === "done") return okResp(`「${def.title}」已完成，去交任务`);
      if (existing && existing.status === "turned" && !def.repeat) return okResp(`「${def.title}」已经交过了`);
      // 重接 / 首次接取：清空进度
      const prevCargo = existing?.cargoId;
      if (prevCargo) removeQuestCargo(s, existing!);
      s.quests[String(def.id)] = {
        id: String(def.id), status: "active", kill: {}, gather: {}, talked: {},
        arrived: false, cargoId: "", acceptedTick: s.tick, acceptedMap: str(s.levelName),
      };
      if (def.type === "escort" || def.cargo) spawnQuestCargo(s, def, ensureProg(s, def.id));
      if (def.flags?.accept) await setPlayerFlag(context, def.flags.accept, true);
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`已接取「${def.title}」${def.cargo ? "（货物已交给你，别弄丢了）" : ""}`);
    }

    case "sys_quest_turnin": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status === "turned") return okResp(`「${def.title}」已经交过了`);
      if (p.status !== "done") {
        const why = p.status === "failed"
          ? (str((p as any).failReason) === "timeout" ? "限时已过，请放弃后重接" : "护送失败，请放弃后重接")
          : "目标未达成";
        return okResp(`「${def.title}」还没完成（${why}）`);
      }
      // 交付：扣物品（deliver 的 consume 显式清单按同名扣；缺省按 gather 目标匹配同类扣）
      if (Array.isArray(def.consume) && def.consume.length) {
        for (const c of def.consume) {
          if (!str(c.name)) continue;
          removeBagItemFromCard(s, str(c.name), Math.max(1, Math.round(num(c.count, 1))));
        }
      } else {
        for (const o of def.objectives || []) {
          if (o.kind !== "gather" || !str(o.target)) continue;
          removeMatchedGatherFromCard(s, str(o.target), objNeed(o));
        }
      }
      // 发奖
      const exp = Math.round(num(def.reward?.exp, 0));
      const money = Math.round(num(def.reward?.money, 0));
      if (exp > 0) gainPlayerExp(s, exp);
      if (money > 0) grantGold(s, money);  // ★ 金币账本统一（2026-12-15）：任务奖励进角色卡金币
      const got: string[] = [];
      for (const it of def.reward?.items || []) {
        if (!str(it.name)) continue;
        addBagItemToCard(s, str(it.name), Math.max(1, Math.round(num(it.count, 1))));
        got.push(`${it.name}×${Math.max(1, Math.round(num(it.count, 1)))}`);
      }
      removeQuestCargo(s, p);
      p.status = "turned";
      p.turnedTick = s.tick;
      p.cargoId = "";
      if (def.flags?.done) await setPlayerFlag(context, def.flags.done, true);
      const rw = [exp > 0 ? `${exp}exp` : "", money > 0 ? `${money}金` : "", got.join("、")].filter(Boolean).join("、");
      s.questNotice = `「${def.title}」已交，奖励：${rw || "无"}`;
      pushEvent(s, `交还任务：${def.title}（${rw || "无奖励"}）`);
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`「${def.title}」已交付，获得 ${rw || "无奖励"}`);
    }

    case "sys_quest_recover_cargo": {
      // ★ 找回丢失的护送货物：在玩家身边重新生成（"直接回到用户旁边"）。
      //   · 进行中但货物被打掉 → 原地补一个；
      //   · 因货物被打掉而 failed → 连任务一起救活（status 回 active、重置限时计时），
      //     超时失败的不救（那是玩家自己没赶上，救回来会立刻再超时）。
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || (p.status !== "active" && p.status !== "failed")) {
        return okResp(`「${def.title}」不在进行中，无法找回货物`);
      }
      // 已有活货物 → 不用找回
      const alive = (s.entities || []).find(
        (e) => String(e.id) === String(p.cargoId) && e.alive !== false,
      );
      if (alive && p.cargoId) return okResp("货物还在，不用找回");
      const wasFailedByCargo = p.status === "failed" && str((p as any).failReason) === "cargo";
      spawnQuestCargo(s, def, p);
      if (wasFailedByCargo) {
        p.status = "active";
        (p as any).failReason = "";
        // 限时任务：按"重新接取"计（否则 acceptedTick 还是老的，下一 tick 立刻又判超时）
        p.acceptedTick = Math.round(num(s.tick, 0));
      }
      refreshQuestStatus(s, def);
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      pushEvent(s, `找回货物：${def.title}`);
      return okResp(
        wasFailedByCargo
          ? `货物已找回（「${def.title}」重新开始，箱子就在你身边）`
          : `货物已找回（${def.title}），就在你身边`,
      );
    }

    case "sys_quest_abandon": {
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status === "turned") return okResp(`「${def.title}」无需放弃`);
      removeQuestCargo(s, p);
      delete (s.quests || {})[String(def.id)];
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`已放弃「${def.title}」${def.repeat ? "（可重新接取）" : ""}`);
    }

    case "sys_quest_arrive": {
      // 点「到达」/「交付」：校验玩家真的在目的地（或目标地图）才认
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const p = (s.quests || {})[String(def.id)];
      if (!p || p.status !== "active") return okResp(`「${def.title}」不在进行中`);
      const chk = questArriveOk(s, def);
      if (!chk.ok) return okResp(chk.msg || "还没到目的地");
      p.arrived = true;
      refreshQuestStatus(s, def);
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      const done = (s.quests || {})[String(def.id)]?.status === "done";
      return okResp(done ? `已到达目的地，「${def.title}」可以交了` : `已记录到达（${def.title}）`);
    }

    case "sys_quest_talk": {
      // ★ 事件接管的 NPC 交互也记 talk 进度：onChatStart 里事件优先接管、聊天面板不弹，
      //   sys_chat 钩子收不到 → 前端在此补发记数（uid 与事件系统同口径：mapnpc_<uid> 第2段）
      const tuid = str(params?.uid).trim();
      const tnm = str(params?.name ?? params?.npcName).trim();
      if (!tuid && !tnm) return okResp("缺少对话目标");
      noteQuestTalk(s, tuid, tnm);
      buildQuestView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp("已记录对话");
    }

    case "sys_quest_ask": {
      // 问 AI 任务详情 / 玩家追问（结果写 s.questAiText，前端按 _questAsking 显示思考中）
      const id = str(params?.id).trim();
      const def = questById(s, id);
      if (!def) return okResp("没有这个任务");
      const q = str(params?.question ?? params?.text).trim();
      s._questAsking = true;
      const ans = await askQuestByAI(s, context, def, q);
      s._questAsking = false;
      s.questAiText = ans;
      return okResp(ans);
    }

    case "sys_quest_generate": {
      // AI 按故事生成本图可接任务（并入 questBoard）
      // ★ 2026-12-12：前端把本故事实体名册（npc_ex + 故事角色）传进来 —— 模型没名册就会瞎编目标名
      const n = Math.round(num(params?.n, num(params?.count, 3)));
      const added = await generateQuestsByAI(s, context, n, params?.roster);
      buildQuestView(s);
      await persistSys(context, s);
      return okResp(added > 0 ? `任务板新增 ${added} 条委托` : "AI 没能生成新委托（可稍后再试）");
    }

    /* ============================================================
       ★ 任务链系统（主线/支线）——通用引擎，业务在故事包 chain_defs
       spec：故事包 event/主线任务/主线任务链.设计.md
       ============================================================ */
    case "sys_chain_pool": {
      // 下发链定义（宿主/CLI 上传 chain_defs；事件脚本也可下发）
      const arr = Array.isArray(params?.chains) ? params.chains : [];
      const defs = arr.map((x: any) => normalizeChainDef(x)).filter(Boolean) as StoryChainDef[];
      if (!defs.length) return okResp("链池为空（未提供 chains）");
      const map = new Map(((Array.isArray((s as any).chainBoard) ? (s as any).chainBoard : []) as StoryChainDef[]).map((c) => [c.id, c]));
      defs.forEach((d) => map.set(d.id, d));
      (s as any).chainBoard = Array.from(map.values());
      await syncChainQuestsToBoard(context, s);   // ★ 旧链节点委托一律以链定义为准
      buildChainView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`链池已更新（共 ${(s as any).chainBoard.length} 条，本次 ${defs.length} 条）`);
    }
    case "sys_chain_board": {
      // 打开主线页：载 defs + 恢复进度 + 重算视图（App.vue onQuestOpen 时与 sys_quest_board 并调）
      await chainCmdPre(context, s);
      await restoreChainState(context, s);
      buildChainView(s);
      const v = (s as any).chainView;
      if (!v || !v.chains.length) return okResp("主线页：本故事没有配置任务链");
      const running = v.chains.filter((c: any) => c.status === "running" || c.status === "awaiting_choice").length;
      return okResp(`主线：进行中 ${running} · 已完成 ${v.mainDone}/${v.mainTotal} · 支线 ${v.sideDone}/${v.sideTotal}`);
    }
    case "sys_chain_start": {
      // 接受一条新链（首个节点直接接受开始）
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      if (st.status === "locked" && !chainUnlocked(s, def)) {
        const need = (def.lockedBy || []).filter((c) => chainStates(s)[String(c)]?.status !== "completed")
          .map((c) => chainById(s, c)?.title || c).join("、");
        return okResp(`「${def.title}」还未解锁（先完成：${need || "前置主线"}）`);
      }
      if (st.status === "completed") return okResp(`「${def.title}」已完成`);
      if (st.status === "failed") return okResp(`「${def.title}」已失败，请先在主线页「从头再来」`);
      // ★ 挑选下一个可接节点的顺序（分支链不能靠顺序猜）：
      //   ① 已有 selectable 节点 → 直接接它（线性推进后继节点就是 selectable）
      //   ② 链正卡在待抉择点   → 引导玩家去「主线」页选分支，不替他乱选
      //   ③ 链刚开、什么都没有 → 接第一个节点
      let firstOpen = def.nodes.find((n) => st.nodes[n.id]?.status === "selectable");
      if (!firstOpen) {
        const ch = chainAwaitChoice(def, st);
        if (ch) return okResp(`「${def.title}」正等你选择下一步，去任务板「主线」页选一条分支。`);
        firstOpen = def.nodes.find((n) => {
          const ns = st.nodes[n.id];
          return ns && ns.status !== "done" && ns.status !== "failed";
        });
      }
      if (!firstOpen) return okResp("这条链没有可接受的节点");
      st.nodes[firstOpen.id].status = "selectable";
      refreshChainStatus(s, def);
      const msg = await chainAcceptNode(context, s, def, firstOpen.id);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(msg);
    }
    case "sys_chain_choose": {
      // 待抉择：从候选分支里选一个 → 接受
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      const nst = st.nodes[nid];
      if (!nst || nst.status !== "locked") return okResp("这个分支不可选");
      const ch = chainAwaitChoice(def, st);
      if (!ch || !ch.options.includes(nid)) return okResp("这个分支不在当前待抉择列表里");
      nst.status = "selectable";
      refreshChainStatus(s, def);
      const msg = await chainAcceptNode(context, s, def, nid);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(msg);
    }
    case "sys_chain_node_accept": {
      // 接受一个 selectable 节点（下一个主线任务）
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      const nst = st.nodes[nid];
      if (!nst || nst.status !== "selectable") return okResp("这个节点现在不可接");
      const msg = await chainAcceptNode(context, s, def, nid);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(msg);
    }
    case "sys_chain_turnin": {
      // 交付节点（=提交主线任务）：扣消耗/发奖/写 flag/推进 onSuccess
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const msg = await chainTurninNode(context, s, def, nid);
      buildChainView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      await persistChainState(context, s);
      return okResp(msg);
    }
    case "sys_chain_pause": {
      // 暂停：active→paused（计时冻结）
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      const st = def ? chainStateOf(s, def) : null;
      const nst = st ? st.nodes[nid] : null;
      if (!def || !nst || nst.status !== "active") return okResp("只有进行中的任务能暂停");
      nst.status = "paused";
      const ndef = chainNodeById(def, nid);
      const qid = ndef ? String(ndef.quest.id) : "";
      const p = qid ? (s.quests || {})[qid] : null;
      if (p) (p as any)._pausedAtTick = Math.round(num(s.tick, 0));
      buildChainView(s);
      await persistChainState(context, s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      pushEvent(s, `主线暂停：${ndef?.quest.title || nid}`);
      return okResp(`已暂停「${ndef?.quest.title || nid}」（进度保留，计时冻结）`);
    }
    case "sys_chain_resume": {
      // 继续：paused→active；限时任务把暂停时长补偿进 acceptedTick
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const nid = str(params?.node).trim();
      const def = chainById(s, cid);
      const st = def ? chainStateOf(s, def) : null;
      const nst = st ? st.nodes[nid] : null;
      if (!def || !nst || nst.status !== "paused") return okResp("只有已暂停的任务能继续");
      nst.status = "active";
      const ndef = chainNodeById(def, nid);
      const qid = ndef ? String(ndef.quest.id) : "";
      const p = qid ? (s.quests || {})[qid] : null;
      if (p) {
        const at = Math.round(num((p as any)._pausedAtTick, 0));
        if (at > 0) {
          p.acceptedTick = Math.round(num(p.acceptedTick, 0)) + (Math.round(num(s.tick, 0)) - at);
          (p as any)._pausedAtTick = 0;
        }
      }
      buildChainView(s);
      await persistChainState(context, s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      pushEvent(s, `主线继续：${ndef?.quest.title || nid}`);
      return okResp(`已继续「${ndef?.quest.title || nid}」`);
    }
    case "sys_chain_abandon": {
      // 放弃节点 = 失败（走 onFail 分支）
      await chainCmdPre(context, s);
      let cid = str(params?.id).trim();
      let nid = str(params?.node).trim();
      const qid = str(params?.questId).trim();
      // ★ 2026-12-12 第三轮实机缺陷：旧会话里的 chainId/nodeId 可能和当前链定义漂移，
      //   只按 (cid,nid) 精确匹配会静默回「没有这条主线 / 节点不在进行中」。
      //   前端透传 questId，这里按 quest.id 反查链与节点作为第一级回退。
      if ((!cid || !nid || !chainById(s, cid)) && qid) {
        const found = chainOfQuestId(s, qid);
        if (found) { cid = found.def.id; nid = found.nid; }
      }
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      let nst = st.nodes[nid];
      // 第二级回退：传进来的 nodeId 已经失效，但链内只有一个进行中节点 → 放弃它
      if (!nst) {
        const active = chainActiveNode(st);
        if (active) {
          const activeDef = chainNodeById(def, active.id);
          if (!nid || !qid || String(activeDef?.quest?.id || "") === qid) {
            nid = active.id;
            nst = active;
          }
        }
      }
      if (!nst) return okResp("没有这个主线节点");
      if (nst.status !== "active" && nst.status !== "paused") {
        // 第三级自愈：节点状态与 quests[qid] 的 active 进度不一致时以进度为准
        const ndef = chainNodeById(def, nid);
        const p = ndef ? (s.quests || {})[String(ndef.quest.id)] : null;
        if (p && p.status === "active") nst.status = "active";
        else return okResp(`节点当前是 ${nst.status}，不能放弃`);
      }
      if (nst.status === "paused") nst.status = "active";
      const msg = chainFailNode(s, def, nid, "abandon");
      buildChainView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      await persistChainState(context, s);
      return okResp(msg);
    }
    case "sys_chain_retry": {
      // 从头再来：链失败后重置整链（已拿奖励不回收）
      await chainCmdPre(context, s);
      const cid = str(params?.id).trim();
      const def = chainById(s, cid);
      if (!def) return okResp("没有这条主线");
      const st = chainStateOf(s, def);
      if (st.status !== "failed") return okResp("只有失败的主线能重置");
      chainRetryReset(s, def);
      buildChainView(s);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      await persistChainState(context, s);
      pushEvent(s, `主线重置：${def.title}`);
      return okResp(`「${def.title}」已重置，从头开始（已领过的奖励不回收）`);
    }
    case "sys_chain_view": {
      // 调试/宿主查看链视图
      await chainCmdPre(context, s);
      buildChainView(s);
      const v = (s as any).chainView;
      return okResp(v && v.chains.length ? `链视图：${v.chains.length} 条（主线 ${v.mainDone}/${v.mainTotal}）` : "链视图为空");
    }

    /* ============================================================
       ★ 实体形象（系统 → 角色 → 实体形象）
       · 预选：player_sprites 目录下的内置像素形象（前端直连，不需要后端动作）
       · AI 生成：提示词 + 可选参考图（预选图 / 上传图）→ 后端生图 agent
       · 图库：生成结果可删除，可选用为「用户」或任意角色 的形象
       ============================================================ */
    case "sys_sprite_generate": {
      const prompt = str(params?.prompt).trim();
      if (!prompt) return okResp("请先填写形象描述（例如：银发黑衣的游侠，背负长弓）");
      const refs = Array.isArray(params?.refImages) ? (params?.refImages as unknown[]).map(String) : [];
      const programmatic = params?.programmatic === true;
      // ★ 2026-12-19：生成产物落进**哪个图库分区**（前端按用途传）：
      //   ai = 角色侧（默认）｜npc_ai = 副本 / NPC 实体侧 ｜npc_program = 程序生成（实体侧）
      //   ｜veh_ai = 载具侧。不分区的话，副本物件的面板生成的图会落进角色侧图库，
      //   而副本面板的「我的生成」只显示实体侧 → 刚生成的图自己都看不见（选不了）。
      const _srcRaw = str(params?.source);
      const SPRITE_SOURCE_AI = ["ai", "npc_ai", "npc_program", "veh_ai"];
      const genSource = SPRITE_SOURCE_AI.includes(_srcRaw) ? _srcRaw : "ai";
      // ★ v0.7.29 实体侧按用途再细分（副本物件 / NPC / 入侵种各自看各自的「我的生成」）：
      //   前端把面板用途带在 use 上；角色侧（ai/upload）与载具侧不需要。
      const genUse = str(params?.use).trim().slice(0, 24);
      // ★ v0.7.26：形象类型（生物 / 非生物）—— 前端可显式传；不传就按提示词**自动推断**。
      //   非生物 → 走物件版系统提示词（明确「没有头身脚、不要出现人物」）。
      //   ★ 真因（用户实测）：原来只有角色通道（提示词写死「全身照有头身脚」）→ 给「广告贴纸」
      //     生成贴纸会**画出一个人**。
      const _kindRaw = str(params?.kind);
      const genKind: "bio" | "nonbio" = _kindRaw === "nonbio" ? "nonbio" : _kindRaw === "bio" ? "bio" : inferSpriteKind(prompt);
      // ★ 2026-12-27 抠图方式（副本实体弹窗「AI 生成」下拉）：backend=宿主分离模型（默认）｜chroma=纯品红底+前端色键。
      //   仅 AI 链消费；程序生成是本地像素画法，不读该参数（matting 固定 "local"）。
      const _mmRaw = str(params?.mattingMode);
      const genMattingMode: "backend" | "chroma" = _mmRaw === "chroma" ? "chroma" : "backend";
      // 防重入：上一次还在生成时直接拒绝（避免连点烧额度）
      if (s.spriteGen?.status === "running") return okResp("上一张形象还在生成中，请稍候…");
      s.spriteGen = { status: "running", message: "", at: Date.now() };
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;

      /* ★ 2026-10-20：programmatic=true → 本地程序生成（不调图片模型、不烧额度）。
       *   AI 生成失败不再有 mock 兜底（用户明确要求去掉），失败直接报错。 */
      let r: { ok: boolean; image?: string; error?: string; matting?: string; note?: string };
      if (programmatic) {
        try {
          r = { ok: true, image: renderSpriteProgrammatically(prompt), matting: "local" };
        } catch (e: any) {
          r = { ok: false, error: "程序生成失败：" + String(e?.message || e) };
        }
      } else {
        r = await generateSpriteByAI(s, context, prompt, refs, genKind, genMattingMode);
      }
      if (!r.ok || !r.image) {
        s.spriteGen = { status: "error", message: r.error || "生成失败", at: Date.now() };
        s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
        return okResp("形象生成失败：" + (r.error || "未知错误"));
      }
      const entry: SpriteEntry = {
        id: `sp_${Math.round(num(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`,
        image: r.image,
        prompt: prompt.slice(0, 200),
        refCount: refs.length,
        source: genSource,
        createdAt: Date.now(),
        matting: r.matting,
        mattingMode: programmatic ? undefined : genMattingMode,
        // ★ chroma 模式：宿主不抠图 → 把品红底原图挂到条目上给前端色键（消费后由前端请求清空）
        pendingCut: (!programmatic && genMattingMode === "chroma" && r.image.startsWith("data:")) ? r.image : undefined,
        use: genUse || undefined,
      };
      // ★ 资产外置：大 dataURL 不进 state，落独立 key，条目只存引用。
      //   落库失败 → 本次生成报错（不留取不到图的坏引用）；小图（程序生成的占位）原样存。
      if (isBigSpriteDataUrl(r.image)) {
        const api = context?.tsApi?.pluginData;
        if (!(await putSpriteAsset(api, entry.id, r.image, { source: genSource, createdAt: entry.createdAt }))) {
          s.spriteGen = { status: "error", message: "形象数据保存失败，请重试", at: Date.now() };
          s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
          return okResp("形象数据保存失败，请重试");
        }
        entry.image = spriteRefOf(entry.id);
      }
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      gal.unshift(entry);
      // 超上限：优先淘汰「最旧的、且没被任何角色使用」的条目；全在用则保留（宁可超也不删正在用的）
      const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v: any) => v && v.image).filter(Boolean));
      while (gal.length > SPRITE_GALLERY_MAX) {
        let dropAt = -1;
        for (let i = gal.length - 1; i >= 0; i--) {
          if (!boundImages.has(gal[i].image)) { dropAt = i; break; }
        }
        if (dropAt < 0) break;
        // ★ 资产外置：被淘汰条目的独立资产 key 一并清理（fire-and-forget，失败留垃圾无碍）
        const dropEntry = gal[dropAt];
        gal.splice(dropAt, 1);
        if (isSpriteAssetRef(dropEntry.image)) {
          void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(dropEntry.image));
        }
      }
      s.spriteGallery = gal;
      s.spriteGen = {
        status: "done",
        message: programmatic ? "程序生成成功" : (r.note ? "生成成功，" + r.note : "生成成功"),
        at: Date.now(),
      };
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      pushEvent(s, `${programmatic ? "程序生成" : "生成"}实体形象：${prompt.slice(0, 16)}`);
      // ★ 2026-12-27 把**形象元数据**随 response 回传前端（纯色键抠图需要原图）：
      //   注意 sys_sprite_generate 是**受理型**（两段式）→ 真结果落在 state.pendingOps[opId].response，
      //   而 pendingOps 是**长期驻留 state** 的 → 绝不能把 60KB 级 base64 原图放进去（每拍推送会拖垮驱动）。
      //   这里只回传小元数据；原图由前端再用 sys_sprite_asset_fetch **一次性**取（顶层 response，下一拍即清）。
      const spriteAssetPayload = {
        spriteAsset: {
          id: entry.id,
          matting: String(r.matting || ""),
          mattingMode: programmatic ? "programmatic" : genMattingMode,
          use: genUse || "",
          source: genSource,
        },
      };
      return {
        code: 0,
        message: "ok",
        state: s,
        response: JSON.stringify(spriteAssetPayload),
      };
    }

    case "sys_sprite_pending_cut_clear": {
      /* ★ 2026-12-27 清掉图库条目上的一次性原图（pendingCut）：
       *   前端消费完（色键 + 回传覆盖资产）后请求抹掉 → state 不再每拍带 60KB base64。 */
      const gid = str(params?.id).trim();
      if (!gid) return okResp("");
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
      let touched = false;
      for (const g of gal) {
        if (String((g as any)?.id || "") === gid && (g as any).pendingCut) {
          delete (g as any).pendingCut;
          touched = true;
        }
      }
      if (touched) {
        s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
        await persistSys(context, s);
      }
      return okResp(touched ? "已清理" : "无需清理");
    }

    case "sys_sprite_asset_fetch": {
      /* ★ 2026-12-27 一次性取图通道（前端色键抠图用）：
       *   前端读 sprite 资产要走宿主 pluginData 代理（postMessage tf_plugin_data），
       *   在 dev-host 桩下不回执/超时 → 前端自己拉原图不可靠。
       *   这里由后端读资产并把 dataURL 放在**顶层 response**（下一拍就被清空，不驻留 state），
       *   前端 awaitOpResult/回执序号拿到后做色键，再回传 sys_sprite_asset_replace 覆盖同名资产。 */
      const aid = str(params?.id).trim();
      if (!aid) return okResp("");
      const api = context?.tsApi?.pluginData;
      try {
        const cur: any = await api?.get?.(spriteAssetKey(aid));
        const dataUrl = (cur && typeof cur === "object") ? String(cur.dataUrl || "") : (typeof cur === "string" ? cur : "");
        return okResp(dataUrl);
      } catch { return okResp(""); }
    }

    case "sys_sprite_asset_replace": {
      /* ★ 2026-12-27 前端色键抠图的**落库通道**（副本实体「纯色键抠图」模式）。
       *   真因：iframe（前端）直写 pluginData 走宿主代理（postMessage tf_plugin_data），
       *   在 dev-host 桩下**不回执/超时** → 抠好的图写不回去，图库里仍是品红底（实测）。
       *   后端 putSpriteAsset 走宿主 pluginData（可靠）→ 由前端把抠好的图回传、后端覆盖同名资产。
       *   覆盖的是同一个 dataKey（sprite_asset:<id>），图库条目与所有引用处一起变透明。
       *   安全边界：只允许覆盖**已存在**的 sprite 资产 id（防止凭空造 key 占库）。 */
      const aid = str(params?.id).trim();
      const image = str(params?.image);
      if (!aid || !image.startsWith("data:")) return okResp("缺少资产 id 或图片数据");
      const api = context?.tsApi?.pluginData;
      let existed = false;
      try {
        const cur: any = await api?.get?.(spriteAssetKey(aid));
        existed = !!(cur && (typeof cur === "object" ? (cur.dataUrl || cur.value) : cur));
      } catch { existed = false; }
      if (!existed) return okResp("资产不存在或已过期，请重新生成");
      const okPut = await putSpriteAsset(api, aid, image, { source: "npc_cut", createdAt: Date.now() });
      if (!okPut) {
        await noteSpriteCut(s, context, aid, false, "资产覆盖失败（宿主拒收）");
        return okResp("资产覆盖失败，请重试");
      }
      // ★ 2026-12-27 写后**读回校验**：大 dataURL（抠后 1024px PNG 可达 400KB+）有可能被
      //   宿主/代理截断 → 存进去的是坏图 → 用户看到的还是品红底（且毫无提示）。
      //   这里读回来比对长度，不一致就判失败并把提示写进 state（前端能看到）。
      let verified = false;
      try {
        const back: any = await api?.get?.(spriteAssetKey(aid));
        const backUrl = (back && typeof back === "object") ? String(back.dataUrl || "") : (typeof back === "string" ? back : "");
        verified = backUrl.length === image.length && backUrl.length > 0;
      } catch { verified = false; }
      if (!verified) {
        await noteSpriteCut(s, context, aid, false, "抠图结果回写不完整（图片过大可能被截断），可重试或改用后端抠图");
        return okResp("抠图结果回写不完整");
      }
      await noteSpriteCut(s, context, aid, true, `saved:${image.slice(0, 22)}|len=${image.length}`);
      // 条目内容不变（还是 asset: 引用），但资产本体换了 → bump 一下让前端缓存失效后重拉
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      await persistSys(context, s);
      return okResp("抠图结果已保存");
    }

    case "sys_sprite_bind": {
      // 把某个形象绑定给目标角色（target = 角色 id；"PLAYER" 或空 = 用户自己）
      // ★ 资产外置：优先传 spriteId（图库条目 id）→ 按条目解析引用；
      //   兼容旧参数 image（asset: 引用 / preset 路径原样；大 data:URL 落资产再引用）
      let target = str(params?.target).trim();
      let image = str(params?.image).trim();
      const spriteId = str(params?.spriteId).trim();
      const src = str(params?.source, "") as "" | "preset" | "ai" | "upload";
      let gSource: string = src;
      let gPrompt = str(params?.prompt, "");
      if (spriteId) {
        const g = (Array.isArray(s.spriteGallery) ? s.spriteGallery : []).find((x) => String(x.id) === spriteId);
        if (!g) return okResp("图库中找不到该形象（可能已删除）");
        image = g.image;
        if (!gSource) gSource = (g.source as string) || "ai";
        if (!gPrompt) gPrompt = g.prompt || "";
      }
      if (!image) return okResp("请选择要使用的形象");
      if (isBigSpriteDataUrl(image)) {
        // 旧客户端 / 外部调用直接传大 dataURL → 落独立资产 key，绑定存引用
        //（<4KB 小图不值得一次写库，原样存——与 generate/upload 的外置阈值一致）
        const aid = `bd_${Math.round(num(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`;
        const api = context?.tsApi?.pluginData;
        if (!(await putSpriteAsset(api, aid, image, { source: gSource || "upload", createdAt: Math.round(num(params?.createdAt, Date.now())) }))) {
          return okResp("形象数据保存失败，请重试");
        }
        image = spriteRefOf(aid);
        if (!gSource) gSource = "upload";
      }
      if (!target || target === "PLAYER") {
        const pr = (Array.isArray(s.roles) ? s.roles : []).find(
          (r: any) => String(r?.roleType) === "player",
        ) as any;
        target = pr ? String(pr.id) : "PLAYER";
      }
      const promptText = gPrompt;
      const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
      binds[target] = {
        image,
        prompt: promptText || undefined,
        // ★ 默认 source：asset: 引用沿用图库条目来源；./ 或 / 开头走 preset
        source: (gSource as string) || (isSpriteAssetRef(image) ? "ai" : (image.startsWith("./") || image.startsWith("/")) ? "preset" : "preset"),
        createdAt: Math.round(num(params?.createdAt, Date.now())),
      };
      (s as any).spriteBinds = binds;
      applySpriteBindToEntities(s, target);
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      const nm = str(((s.npcCards || []).find((c) => String(c.id) === target) || {}).name, target);
      return okResp(`已为「${nm}」更换形象`);
    }

    case "sys_sprite_unbind": {
      // 取消形象绑定 → 实体回退到 tileset 渲染
      const target = str(params?.target).trim();
      if (!target) return okResp("缺少目标角色");
      const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
      delete binds[target];
      (s as any).spriteBinds = binds;
      // ★ 用户主动解绑 → 本次允许把 spriteBinds 写空（否则 persistSys 的
      //   「空则保留旧值」保护会把刚解绑的旧绑定又顶回来，解绑无效）。
      (s as any)._sysForceEmpty = ["spriteBinds"];
      applySpriteBindToEntities(s, target);
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp("已恢复原始形象");
    }

    case "sys_sprite_gallery_del": {
      // 删除一张生成的形象；若正被使用，先解绑（实体回退到 tileset）
      const id = str(params?.id).trim();
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      const idx = gal.findIndex((g) => String(g.id) === id);
      if (idx < 0) return okResp("形象不存在（可能已删除）");
      // ★ 2026-12-12 来源分区保护：角色侧面板传 sources=[ai,upload]，NPC 侧传 [npc_ai,npc_program]，
      //   车辆侧传 [veh_ai]。分区不符 → 拒绝，避免「删角色图误删实体图」这类跨区误删。
      const delSources = Array.isArray((params as any)?.sources) ? ((params as any).sources as any[]).map(String) : null;
      if (delSources && !delSources.includes(String((gal[idx] as any)?.source || ""))) {
        return okResp("该形象不属于当前分类，无法删除");
      }
      const img = gal[idx].image;
      gal.splice(idx, 1);
      s.spriteGallery = gal;
      // ★ 资产外置：条目被删且没有任何绑定再引用 → 独立资产 key 一并清理
      if (isSpriteAssetRef(img)) {
        const stillBound = Object.values(s.spriteBinds || {}).some((v: any) => v && v.image === img);
        if (!stillBound) void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(img));
      }
      const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
      const toUnbind: string[] = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && binds[k].image === img) {
          delete binds[k];
          toUnbind.push(k);
        }
      });
      (s as any).spriteBinds = binds;
      // ★ 用户主动删除图库条目 → 本次允许把 spriteGallery / spriteBinds 写空
      //   （删掉最后一张时内存态为空，但那是故意的，不能被旧值顶回来）。
      (s as any)._sysForceEmpty = ["spriteGallery", "spriteBinds"];
      // ★ 写回后再 apply——否则 spriteOverrideFor 仍能读到旧 binds（闭包引用），实体不被恢复
      toUnbind.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp("已删除该形象");
    }

    case "sys_net_ping": {
      // ★ 2026-12-20（用户要求「血条旁显示网络延迟」）：**专用 ping**，不依赖 tick。
      //   为什么不用 tick 测 RTT：dev-host / 宿主回推频率与客户端发 tick 的频率**不对应**
      //   （dev-host 是 50ms 服务器定时器驱动，客户端可能 60fps 发 tick）→ 按 FIFO 配对
      //   必然算出虚高的时延。专用 ping 一发一收，才能得到真实的往返 RTT。
      //   本 case **不改任何状态**（纯回执），几微秒完成，不影响 tick。
      const pid = str(params?.id).trim();
      return { code: 0, message: "ok", state: s, response: `pong:${pid}` };
    }

    case "sys_sprite_flip": {
      // 左右翻转一张图库形象（AI 生成有时面向右边，用户要求可翻转）：
      // 替换图库条目 image，并同步所有「绑定图 == 旧图」的绑定，让已使用的角色立即换向
      const id = str(params?.id).trim();
      const image = str(params?.image).trim();
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      const idx = gal.findIndex((g) => String(g.id) === id);
      if (idx < 0) return okResp("形象不存在（可能已删除）");
      if (!image) return okResp("缺少翻转后的图片");
      const oldImg = gal[idx].image;
      if (oldImg === image) return okResp("图片未变化，无需翻转");
      // ★ 资产外置：翻转后的 dataURL 落【新】资产 key（不覆盖旧 key——
      //   前端缓存以 assetId 为 key，同 id 换内容不会自动失效）；小图原样存
      let newImg = image;
      if (isBigSpriteDataUrl(image)) {
        const aid = `${id}_f${Math.round(num(s.tick, 0))}`;
        const api = context?.tsApi?.pluginData;
        if (!(await putSpriteAsset(api, aid, image, { source: (gal[idx] as any).source || "ai", createdAt: Date.now() }))) {
          return okResp("翻转保存失败，请重试");
        }
        newImg = spriteRefOf(aid);
      }
      gal[idx] = { ...gal[idx], image: newImg };
      s.spriteGallery = gal;
      const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
      const flippedTargets: string[] = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && binds[k].image === oldImg) {
          binds[k] = { ...binds[k], image: newImg };
          flippedTargets.push(k);
        }
      });
      (s as any).spriteBinds = binds;
      // ★ 写回后再 apply——否则 spriteOverrideFor 仍读到旧 binds（闭包引用），实体不换向
      flippedTargets.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp("已左右翻转该形象");
    }

    case "sys_sprite_gallery_clear": {
      // 清空图库（绑定的形象一并解绑）
      // ★ 2026-12-12 支持按来源清（sources）：实体面板的「清空全部」只清实体形象
      //   （source=npc_ai/npc_program），不能把**角色侧形象**一起删掉。
      const srcFilter = Array.isArray((params as any)?.sources) ? ((params as any).sources as any[]).map(String) : null;
      const gal0 = Array.isArray(s.spriteGallery) ? s.spriteGallery : [];
      // ★ 被清掉的条目（按来源过滤出的那批）
      const gal = srcFilter ? gal0.filter((g: any) => srcFilter.includes(String((g as any)?.source || ""))) : gal0;
      const imgs = new Set(gal.map((g) => g.image));
      // ★★ 修「按来源清空却把整个图库清掉」（2026-12-12）：此前无论有没有 sources 过滤，
      //   这里都是 s.spriteGallery = [] → 实体面板点「清空全部」会把**角色侧形象**一起删光，
      //   角色面板点「清空全部」会把**实体侧形象**一起删光（两边互删）。
      //   正确口径：有 sources → 只移除这些来源的条目，其余来源的条目原样保留。
      s.spriteGallery = srcFilter
        ? gal0.filter((g: any) => !srcFilter.includes(String((g as any)?.source || "")))
        : [];
      const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
      const toUnbind: string[] = [];
      Object.keys(binds).forEach((k) => {
        if (binds[k] && imgs.has(binds[k].image)) {
          delete binds[k];
          toUnbind.push(k);
        }
      });
      (s as any).spriteBinds = binds;
      // ★ 资产外置：图库条目的独立资产 key 一并清理（fire-and-forget）
      gal.forEach((g) => {
        if (isSpriteAssetRef(g.image)) void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(g.image));
      });
      // ★ 用户主动清空图库 → 本次允许 spriteGallery / spriteBinds 写空
      //   （2026-11-18 补：此前漏置 _sysForceEmpty，keepIfEmpty 会用 DB 旧值把
      //   刚清空的图库顶回来，清空无效）
      //   ★ 只在**整个图库都空了**时置（按来源部分清空时置了会把没清的部分也写空）
      if (!Array.isArray(s.spriteGallery) || !s.spriteGallery.length) {
        (s as any)._sysForceEmpty = ["spriteGallery", "spriteBinds"];
      }
      toUnbind.forEach((k) => applySpriteBindToEntities(s, k));
      ensureNpcCards(s, s.levelName || "");
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(srcFilter ? `已清空 ${gal.length} 个实体形象（角色形象不受影响）` : "已清空生成的形象");
    }

    case "sys_sprite_upload": {
      // 上传图片直接入图库（不走 AI）。data:URL 来自前端文件选择，体积已压到 ≤512px JPEG
      const image = str(params?.image).trim();
      if (!/^data:image\//i.test(image)) return okResp("上传数据不合法（需 data:URL）");
      const target = str(params?.target).trim();
      const entry: SpriteEntry = {
        id: `up_${Math.round(num(s.tick, 0))}_${Math.random().toString(36).slice(2, 8)}`,
        image,
        prompt: str(params?.prompt, "").slice(0, 200),
        refCount: 0,
        source: "upload",
        createdAt: Date.now(),
      };
      // ★ 资产外置：dataURL 落独立 key，条目存引用（失败报错，不留坏引用）
      {
        const api = context?.tsApi?.pluginData;
        if (!(await putSpriteAsset(api, entry.id, image, { source: "upload", createdAt: entry.createdAt }))) {
          return okResp("形象数据保存失败，请重试");
        }
        entry.image = spriteRefOf(entry.id);
      }
      const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
      gal.unshift(entry);
      const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v: any) => v && v.image).filter(Boolean));
      while (gal.length > SPRITE_GALLERY_MAX) {
        let dropAt = -1;
        for (let i = gal.length - 1; i >= 0; i--) {
          if (!boundImages.has(gal[i].image)) { dropAt = i; break; }
        }
        if (dropAt < 0) break;
        // ★ 资产外置：被淘汰条目的独立资产 key 一并清理（fire-and-forget，失败留垃圾无碍）
        const dropEntry = gal[dropAt];
        gal.splice(dropAt, 1);
        if (isSpriteAssetRef(dropEntry.image)) {
          void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(dropEntry.image));
        }
      }
      s.spriteGallery = gal;
      s.spriteRevision = Math.round(num(s.spriteRevision, 0)) + 1;
      // 可选：上传后立即绑定（绑定存资产引用 entry.image，不再复制 dataURL）
      if (target && target !== "PLAYER") {
        const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
        binds[target] = { image: entry.image, prompt: entry.prompt, source: "upload", createdAt: entry.createdAt };
        (s as any).spriteBinds = binds;
        applySpriteBindToEntities(s, target);
        ensureNpcCards(s, s.levelName || "");
      } else if (target === "PLAYER") {
        const pr = (Array.isArray(s.roles) ? s.roles : []).find(
          (r: any) => String(r?.roleType) === "player",
        ) as any;
        const tid = pr ? String(pr.id) : "PLAYER";
        const binds = { ...((s as any).spriteBinds as Record<string, any> || {}) };
        binds[tid] = { image: entry.image, prompt: entry.prompt, source: "upload", createdAt: entry.createdAt };
        (s as any).spriteBinds = binds;
        applySpriteBindToEntities(s, tid);
        ensureNpcCards(s, s.levelName || "");
      }
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(target ? "已上传并绑定" : "已上传至图库");
    }

    case "sys_sort": {
      // 排列顺序：kind=item（默认，背包）/ kind=skill（技能栏）
      // 前端「上移 / 下移」按钮与拖拽排序都走这里（提交完整顺序数组）
      const kind = str(params?.kind, "item");
      const order = Array.isArray(params?.order) ? params.order.map(String).filter(Boolean) : [];
      const card = (s.playerCard || {}) as Record<string, any>;
      if (kind === "skill") {
        const next = reorderCardSkills(card, order);
        if (!next.length) return okResp("技能栏为空，无法排序");
        // skillOrder 存归一化技能名：断线重连/宿主回灌时用来还原顺序
        s.skillOrder = next.map((x) => skillKey(x)).filter(Boolean);
        patchCard(s, { skills: next });
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp("技能顺序已更新");
      }
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, order.length ? order : s.bagOrder);
      s.bagOrder = bag.map((x) => x.name);
      patchCard(s, { items: serializeBag(bag, card.items) });
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp("背包顺序已更新");
    }

    case "sys_ring_move": {
      // 背包 ⇄ 纳戒（物品 / 技能）
      const kind = str(params?.kind, "item");
      const name = str(params?.name);
      const to = str(params?.to, "ring") === "bag" ? "bag" : "ring";
      const ask = Math.max(1, Math.round(num(params?.count, 1)));
      if (!name) return okResp("缺少名称");
      if (!s.ring) s.ring = { items: [], skills: [] };
      const card = (s.playerCard || {}) as Record<string, any>;
      if (kind === "skill") {
        // ★ 纳戒技能修复：参数卡 skills 是带「lv/括号」注记的字符串（"源之力（lv1，失控）（lv1）"），
        //   前端 sendTick 上报的是 cleanSkillName 后的纯名"源之力"；原 indexOf 全等比对失败
        //   → 静默 "技能「源之力」不在技能栏"。统一改归一键（skillKey）比对。
        const skills = Array.isArray(card.skills)
          ? card.skills.map((x: any) => (typeof x === "string" ? x : str((x as any)?.name))).filter(Boolean)
          : [];
        const ringSkills = s.ring.skills || [];
        if (to === "ring") {
          const nameKey = skillKey(name);
          const at = skills.findIndex((x) => skillKey(x) === nameKey);
          if (at < 0) return okResp(`技能「${name}」不在技能栏`);
          const realName = cleanSkillName(skills[at]) || name;
          s.ring.skills = Array.from(new Set([...ringSkills, realName]));
          patchCard(s, { skills: skills.filter((_, i) => i !== at) });
          pushEvent(s, `技能 ${realName} 已存入纳戒`);
          void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
          return okResp(`已存入纳戒：${realName}`);
        } else {
          const nameKey = skillKey(name);
          const at = ringSkills.findIndex((x) => skillKey(x) === nameKey);
          if (at < 0) return okResp(`纳戒里没有技能「${name}」`);
          const realName = cleanSkillName(ringSkills[at]) || name;
          s.ring.skills = ringSkills.filter((_, i) => i !== at);
          patchCard(s, { skills: Array.from(new Set([...skills, realName])) });
          pushEvent(s, `技能 ${realName} 已从纳戒取出`);
          void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
          return okResp(`已取出：${realName}`);
        }
      }
      // 物品走归一键（itemKey），应对参数卡「银鲳×16（钓鱼累积…）」剥完的纯名 + bagMeta 元数据别名
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder);
      const nameKey = itemKey(name);
      if (to === "ring") {
        const at = bag.findIndex((x) => itemKey(x.name) === nameKey);
        if (at < 0) return okResp(`背包里没有「${name}」`);
        const it = bag[at];
        const realName = it.name;
        const moved = Math.min(ask, it.count);
        const ringItems = s.ring.items || [];
        const exist = ringItems.find((x) => itemKey(x.name) === nameKey);
        if (exist) exist.count += moved;
        else ringItems.push({ ...it, count: moved });
        s.ring.items = ringItems;
        const nextBag = bag
          .map((x, i) => (i === at ? { ...x, count: x.count - moved } : x))
          .filter((x) => x.count > 0);
        patchCard(s, { items: serializeBag(nextBag, card.items) });
        pushEvent(s, `${realName}×${moved} 已存入纳戒`);
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp(`已存入纳戒：${realName}`);
      } else {
        const ringItems = s.ring.items || [];
        const at = ringItems.findIndex((x) => itemKey(x.name) === nameKey);
        if (at < 0) return okResp(`纳戒里没有「${name}」`);
        const it = ringItems[at];
        const realName = it.name;
        const moved = Math.min(ask, it.count);
        const exist = bag.find((x) => itemKey(x.name) === nameKey);
        if (exist) exist.count += moved;
        else bag.push({ ...it, count: moved });
        s.ring.items = ringItems.filter((_, i) => i !== at);
        s.bagMeta = { ...(s.bagMeta || {}), [realName]: { ...it, count: 0 } };
        patchCard(s, { items: serializeBag(bag, card.items) });
        pushEvent(s, `${realName}×${moved} 已从纳戒取出`);
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp(`已取出：${realName}`);
      }
    }

    case "sys_rest": {
      // ★ game.md 5：睡觉 / 住宿 / 休息过夜 → 直接满血满蓝，恢复描述写入角色卡 other
      if (s.phase !== "playing") return okResp("");
      const meRest = playerEntity(s);
      if (!meRest || !meRest.alive) return okResp("角色不可用");
      (meRest as any).actionBobMs = 300;
      restorePlayerFull(s, str(params?.reason, "休息"));
      return okResp(`🎉 恭喜您已恢复到最佳状态！HP ${Math.round(meRest.hp)}/${Math.round(meRest.maxHp)}，MP ${Math.round(num(meRest.mp, 0))}/${Math.round(num(meRest.maxMp, 0))}`);
    }

    case "sys_use_skill": {
      // 系统面板「技能」页 / 快捷栏点击使用：无专属特效时统一走「小跳 + 飘字」
      const skName = str(params?.name);
      const skIdx = num(params?.index, -1);
      const meSk = playerEntity(s);
      if (!meSk || !meSk.alive) return okResp("角色不可用");
      const si = skIdx >= 0 ? skIdx : s.skills.findIndex((k) => k.name === skName);
      const sk = s.skills[si];
      if (!sk) return okResp(`技能「${skName}」不存在`);
      if (Number((sk as any).cdUntilMs) > 0 ? Date.now() < Number((sk as any).cdUntilMs) : sk.cdLeft > 0)
        return okResp(`${sk.name} 冷却中`);
      sk.cdLeft = sk.cd;
      // ★ 2026-12-13：绝对冷却到期时间（毫秒）
      (sk as any).cdUntilMs = Date.now() + Math.max(0, Math.round(num(sk.cd, 0))) * TICK_MS_MS;
      (meSk as any).actionBobMs = 300;
      floater(s, sk.name, meSk.x, meSk.y - 1.7);
      // ★ V2：攻击范围指示区（与下面判定用同一组常量）
      //   ★ V2_2 射程分离：近战 2m / 远程 4m
      const _skRange = attackRangeOf(sk);
      pushRangeIndicator(s, {
        shape: attackShapeOf(sk), x: meSk.x, y: meSk.y, radius: _skRange,
        facing: num((meSk as any).facing, 0), halfAngleDeg: CONE_HALF_ANGLE_DEG,
        icon: effectIcon((sk as any).effects_type),
      });
      const skTargets = s.entities.filter((e) => e.side === "enemy" && e.alive
        // ★ V2：攻击形状（circle / cone），cone 时命中受朝向限制（与指示区一致）
        && inAttackRange(attackShapeOf(sk), meSk.x, meSk.y, num((meSk as any).facing, 0),
          CONE_HALF_ANGLE_DEG, e.x, e.y, _skRange));
      // ★ game.md 技能特效（与「skill」共用一套归类）：远程→火球 / 治疗→治疗环 / 加强→护盾环 / 其余→冲斩刀光
      const _fx = skillFxKind(sk);
      if (_fx === "heal") {
        pushVfx(s, { kind: "heal_ring", entityId: meSk.id, x: meSk.x, y: meSk.y, life: 18, total: 18, color: effectColor((sk as any).effects_type, "#7CFFB2"), icon: effectIcon((sk as any).effects_type), size: 1.0 });
      } else if (_fx === "buff") {
        pushVfx(s, { kind: "buff_ring", entityId: meSk.id, x: meSk.x, y: meSk.y, life: 30, total: 30, color: effectColor((sk as any).effects_type, "#9CCFFF"), icon: effectIcon((sk as any).effects_type), size: 1.0 });
        // ★ V2：施加 buff → 头顶绿色徽章
        applyBuff(s, meSk, { name: sk.name, icon: effectIcon((sk as any).effects_type) });
      } else if (_fx === "ranged") {
        const _t0 = skTargets[0];
        pushVfx(s, {
          kind: "fireball", entityId: meSk.id, targetEntityId: _t0?.id,
          x: meSk.x, y: meSk.y, targetX: _t0?.x ?? meSk.x, targetY: _t0?.y ?? meSk.y,
          facing: meSk.facing, life: 16, total: 16, color: effectColor((sk as any).effects_type, "#ff6a00"), icon: effectIcon((sk as any).effects_type), size: 1.0,
        });
      } else {
        pushVfx(s, { kind: "slash_arc", entityId: meSk.id, x: meSk.x, y: meSk.y, facing: meSk.facing, life: 12, total: 12, color: effectColor((sk as any).effects_type, "#fff"), icon: effectIcon((sk as any).effects_type), size: 1.6 });
      }
      if (!skTargets.length) {
        pushEvent(s, `施放 ${sk.name}（空放，无目标）`);
        return okResp(`${sk.name}（空放）`);
      }
      skTargets.slice(0, 3).forEach((t) =>
        // ★ V2：致伤来源 = 该技能
        damage(s, t, sk.power, meSk, { icon: effectIcon((sk as any).effects_type), label: sk.name }));
      pushEvent(s, `施放 ${sk.name}，命中 ${Math.min(3, skTargets.length)} 个目标`);
      return okResp(`${sk.name}`);
    }

    case "sys_skill_edit": {
      // ★ game.md 技能修改：修改后保存到 t_plugin_session_data（skillMeta + 参数卡技能名列表）
      const idx = Math.round(num(params?.index, -1));
      const sk = s.skills[idx];
      if (!sk) return okResp("技能不存在");
      const oldKey = skillKey(sk.name);
      const nm = cleanSkillName(str(params?.name, sk.name)).slice(0, 12) || sk.name;
      sk.name = nm;
      sk.power = Math.max(0, Math.round(num(params?.power, sk.power)));
      sk.cost = Math.max(0, Math.round(num(params?.cost, sk.cost)));
      sk.cd = Math.max(1, Math.round(num(params?.cd, sk.cd)));
      sk.type = (["atk", "heal", "buff"] as const).includes(params?.type as any) ? (str(params?.type) as any) : (sk.type || "atk");
      sk.range = str(params?.range) === "ranged" ? "ranged" : "melee";
      sk.lv = Math.max(1, Math.round(num(params?.lv, sk.lv || 1)));
      sk.buff_type = BUFF_TYPES.includes(str(params?.buff_type)) ? str(params?.buff_type) : "";
      sk.effects_type = (typeof params?.effects_type === "string") ? params.effects_type : (sk.effects_type || "");
      // ★ V2（2026-11-13）：攻击形状（circle / cone）——只认 "cone"，其余一律 circle
      sk.attack_shape = (params?.attack_shape != null)
        ? attackShapeOf(params)
        : attackShapeOf(sk);
      // ⚠️ skillMeta 是**整条覆盖**写：漏一个字段就会丢（改了形状刷新后回默认值）
      s.skillMeta = { ...(s.skillMeta || {}), [skillKey(nm)]: { power: sk.power, cost: sk.cost, cd: sk.cd, type: sk.type, range: sk.range, lv: sk.lv, buff_type: sk.buff_type, effects_type: sk.effects_type, attack_shape: sk.attack_shape } };
      // 参数卡「技能」只保存技能名称列表：改名/升级时替换原条目（带 lv 注记）
      const card = (s.playerCard || {}) as Record<string, any>;
      const flat: string[] = [];
      (Array.isArray(card.skills) ? card.skills : []).forEach((x: any) => {
        if (typeof x === "string") splitSkillList(x).forEach((p: string) => { if (cleanSkillName(p)) flat.push(p.trim()); });
        else { const n = str(x?.name); if (n) flat.push(n); }
      });
      const at = flat.findIndex((x) => skillKey(x) === oldKey);
      const annotated = sk.lv! > 1 ? `${nm}（lv${sk.lv}）` : nm;
      if (at >= 0) flat[at] = annotated; else flat.push(annotated);
      patchCard(s, { skills: flat });
      pushEvent(s, `技能「${nm}」参数已修改并保存`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      const tLabel = sk.type === "heal" ? "治疗" : sk.type === "buff" ? `强化(${sk.buff_type || "-"})` : sk.range === "ranged" ? "远程" : "近战";
      return okResp(`「${nm}」已保存（${tLabel}·lv${sk.lv}）`);
    }

    case "sys_skill_sell": {
      // ★ 系统面板-技能页签：统一卖出价 5 金；skillMeta 保留（将来可再学回而不丢等级）
      //   金钱加到 playerCard.money（与 sys_sell 物品卖出保持一致）
      const idx = Math.round(num(params?.index, -1));
      const card = (s.playerCard || {}) as Record<string, any>;
      const flat: string[] = [];
      (Array.isArray(card.skills) ? card.skills : []).forEach((x: any) => {
        if (typeof x === "string") splitSkillList(x).forEach((p: string) => { if (cleanSkillName(p)) flat.push(p.trim()); });
        else { const n = str(x?.name); if (n) flat.push(n); }
      });
      const skill = flat[idx];
      if (!skill) return okResp(`技能不存在（下标 ${idx} 越界）`);
      const GAIN = 5;
      flat.splice(idx, 1);   // 从参数卡技能列表移除
      patchCard(s, { skills: flat, money: Math.round(num(card.money, 0)) + GAIN });
      pushEvent(s, `售出「${skill}」，获得 ${GAIN} 金`);
      const me = playerEntity(s);
      if (me) floater(s, `+${GAIN} 金`, me.x, me.y - 1.5);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`卖出「${skill}」（+${GAIN} 金）`);
    }

    case "sys_item_edit": {
      // ★ game.md 物品修改：修改后保存到 t_plugin_session_data（itemMeta + 参数卡物品名列表）
      const idx = Math.round(num(params?.index, -1));
      const card = (s.playerCard || {}) as Record<string, any>;
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      const it = idx >= 0 ? bag[idx] : bag.find((x) => x.name === str(params?.name));
      if (!it) return okResp("物品不存在");
      const oldName = it.name;
      const nm = str(params?.name, it.name).trim().slice(0, 20) || it.name;
      it.name = nm;
      it.power = Math.max(0, Math.round(num(params?.power, it.power || 0)));
      it.cost = Math.max(0, Math.round(num(params?.cost, it.cost || 0)));
      it.cd = Math.max(0, Math.round(num(params?.cd, it.cd || 0)));
      it.type = ((ITEM_TYPES as readonly string[]).includes(str(params?.type)) ? str(params?.type) : (it.type || "heal")) as ItemType;
      it.range = str(params?.range) === "ranged" ? "ranged" : "melee";
      it.lv = Math.max(1, Math.round(num(params?.lv, it.lv || 1)));
      it.buff_type = (BUFF_TYPES as readonly string[]).includes(str(params?.buff_type)) ? str(params?.buff_type) : "";
      it.durability = clamp(Math.round(num(params?.durability, it.durability == null ? -1 : it.durability)), -1, 99999);
      it.attribute_type = (ITEM_ATTR_TYPES as readonly string[]).includes(str(params?.attribute_type)) ? str(params?.attribute_type) : "";
      it.attribute_value = Math.round(num(params?.attribute_value, it.attribute_value || 0));
      it.effects_type = (typeof params?.effects_type === "string") ? params.effects_type : (it.effects_type || "");
      // ★ V2（2026-11-13）：物品的攻击形状（circle / cone）
      it.attack_shape = (params?.attack_shape != null) ? attackShapeOf(params) : attackShapeOf(it);
      // ★ game.md quantity/description：先汇总原条目数量与描述，再决定写回值
      const flat: string[] = [];
      (Array.isArray(card.items) ? card.items : []).forEach((x: any) => {
        if (typeof x === "string") splitSkillList(x).forEach((p: string) => { if (p.trim()) flat.push(p.trim()); });
        else { const n2 = str(x?.name); if (n2) flat.push(n2); }
      });
      let total = 0;
      let desc = "";
      // 参数卡物品是自由文本（「银鲤×3（钓鱼累积…）」），比对前先归一（剥注记/×N）
      const normName = (v: string) => String(v || "").replace(/[（(][^）)]*[）)]/g, " ").replace(/[×xX*]\s*\d+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
      const oldNk = normName(oldName);
      flat.forEach((x) => {
        const p = parseItemRaw(x);
        if (!p.name || normName(p.name) !== oldNk) return;
        total += p.count;
        if (p.desc && !desc) desc = p.desc;
      });
      if (!total) total = it.count;
      const qty = params?.quantity != null ? Math.max(1, Math.round(num(params.quantity, total))) : total;
      const descNew = str(params?.description, "");
      const descFinal = descNew || desc;
      const metaEntry: ItemMeta = {
        power: it.power!, cost: it.cost!, cd: it.cd!,
        type: it.type as ItemType, range: it.range as "melee" | "ranged",
        lv: it.lv!, buff_type: it.buff_type!,
        durability: it.durability!, durabilityLeft: it.durability!,
        attribute_type: it.attribute_type!, attribute_value: it.attribute_value!,
        quantity: qty, description: descFinal,
        effects_type: it.effects_type!,
        // ★ V2：攻击形状（整条覆盖写 itemMeta，漏字段会丢）
        attack_shape: it.attack_shape,
      };
      s.itemMeta = { ...(s.itemMeta || {}) };
      if (oldName !== nm) delete s.itemMeta[oldName];
      s.itemMeta[nm] = metaEntry;
      // 参数卡「物品」只保存名称列表：展平后替换同名条目（数量取 qty、lv>1 加 lv 注记、描述注记保留/更新）
      const annotated = `${nm}${qty > 1 ? `×${qty}` : ""}${it.lv! > 1 ? `（lv${it.lv}）` : ""}${descFinal ? `（${descFinal}）` : ""}`;
      const at = flat.findIndex((x) => normName(parseItemRaw(x).name) === oldNk);
      const kept = flat.filter((x) => normName(parseItemRaw(x).name) !== oldNk);
      kept.splice(Math.max(0, Math.min(at < 0 ? kept.length : at, kept.length)), 0, annotated);
      patchCard(s, { items: kept });
      applyBagAttributes(s);
      pushEvent(s, `物品「${nm}」参数已修改并保存`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      const tLabel2 = it.type === "heal" ? "治疗" : it.type === "buff" ? `强化(${it.buff_type || "-"})` : it.type === "attribute" ? `属性(${it.attribute_type || "-"})` : it.range === "ranged" ? "远程" : "近战";
      const dLabel = it.durability! < 0 ? "永久" : `耐久${it.durability}`;
      return okResp(`「${nm}」已保存（${tLabel2}·${dLabel}·×${qty}）`);
    }

    // ★ 2026-12-12 载具参数卡-背包：货舱物品属性 → 全局 itemMeta（按 name 权威覆盖）。
    //  不用 sys_item_edit：那条要求物品在玩家背包里定位（货舱物品不在），且会改写背包 items 列表。
    case "sys_item_meta_edit": {
      const nm0 = str(params?.name).trim();
      if (!nm0) return okResp("缺少物品名");
      const p = (params?.patch && typeof params.patch === "object") ? params.patch : {};
      // base：背包同名条目 → 现有 itemMeta → 默认（保证整条覆盖不丢字段）
      const card = (s.playerCard || {}) as Record<string, any>;
      const bagIt = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta).find((x) => x.name === nm0);
      const meta0 = s.itemMeta?.[nm0] || {};
      const base = bagIt || {
        name: nm0, power: 0, cost: 0, cd: 0, type: "heal", range: "melee", lv: 1,
        buff_type: "", durability: -1, durabilityLeft: -1, attribute_type: "", attribute_value: 0,
        quantity: 1, description: "", effects_type: "", attack_shape: "circle",
      };
      const out: ItemMeta = {
        power: Math.max(0, Math.round(num(p.power, num(bagIt?.power ?? meta0.power, 0)))),
        cost: Math.max(0, Math.round(num(p.cost, num(bagIt?.cost ?? meta0.cost, 0)))),
        cd: Math.max(0, Math.round(num(p.cd, num(bagIt?.cd ?? meta0.cd, 0)))),
        type: ((ITEM_TYPES as readonly string[]).includes(str(p.type)) ? str(p.type) : str(bagIt?.type ?? meta0.type, "heal")) as ItemType,
        range: (p.range != null ? (str(p.range) === "ranged" ? "ranged" : "melee") : (str(bagIt?.range ?? meta0.range, "melee") === "ranged" ? "ranged" : "melee")) as "melee" | "ranged",
        lv: Math.max(1, Math.round(num(p.lv, num(bagIt?.lv ?? meta0.lv, 1)))),
        buff_type: (BUFF_TYPES as readonly string[]).includes(str(p.buff_type)) ? str(p.buff_type) : str(bagIt?.buff_type ?? meta0.buff_type, ""),
        durability: clamp(Math.round(num(p.durability, num(bagIt?.durability ?? meta0.durability, -1))), -1, 99999),
        attribute_type: (ITEM_ATTR_TYPES as readonly string[]).includes(str(p.attribute_type)) ? str(p.attribute_type) : str(bagIt?.attribute_type ?? meta0.attribute_type, ""),
        attribute_value: Math.round(num(p.attribute_value, num(bagIt?.attribute_value ?? meta0.attribute_value, 0))),
        quantity: Math.max(1, Math.round(num(meta0.quantity, 1))),
        description: p.description != null ? str(p.description).slice(0, 60) : str(meta0.description, ""),
        effects_type: (typeof p.effects_type === "string") ? p.effects_type : str(meta0.effects_type, ""),
        attack_shape: (p.attack_shape != null) ? attackShapeOf(p) : attackShapeOf((bagIt as any) || meta0),
      };
      // 改名：换 key（itemMeta 按 name 索引）
      const nm = str(p.name, nm0).trim().slice(0, 20) || nm0;
      s.itemMeta = { ...(s.itemMeta || {}) };
      if (nm !== nm0) delete s.itemMeta[nm0];
      s.itemMeta[nm] = out;
      pushEvent(s, `物品「${nm}」参数已修改（载具货舱）`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      const tL = out.type === "heal" ? "治疗" : out.type === "buff" ? `强化(${out.buff_type || "-"})` : out.type === "attribute" ? `属性(${out.attribute_type || "-"})` : (out.range === "ranged" ? "远程" : "近战");
      return okResp(`「${nm}」已保存（${tL}·威力${out.power}）`);
    }

    case "sys_shop_refresh": {
      // ★ 前端传 agent:true 时强制走 agent（不清空旧 story 列表）；否则仅 agent 成功时保留
      const forceAgent = params?.agent === true;
      if (forceAgent) {
        s.shopGoods = BUILTIN_SHOP_GOODS.map((g) => ({ ...g }));
        s.shopSource = "builtin";
      }
      await refreshShop(context, s, forceAgent);
      await persistSys(context, s);
      const src = s.shopSource === "agent" ? "商城agent·故事物资" : "插件常备物资";
      // ★ 回复带时间戳：连续两次刷新若货源一致，文本不同才能触发前端 response watch
      const ts = new Date().toTimeString().slice(0, 8);
      return okResp(`商城已刷新 ${ts}（${(s.shopGoods || []).length} 件商品，货源：${src}）`);
    }

    /* ---------- ★ 2026-12-02 NPC 交易系统（B）：买/卖/双向赠送 ---------- */
    case "sys_trade_open": {
      const npcId = str(params?.npcId);
      if (!npcId) return okResp("trade: 缺少 npcId");
      if (!s.shopGoods || !s.shopGoods.length) ensureShopGoods(context, s);
      const w = tradeWallet(s, npcId);
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = str(params?.npcName) || card?.name || npcId;
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(JSON.stringify({
        trade: {
          npcId, npcName,
          npcMoney: w.money,
          npcBag: w.bag,
          goods: tradeGoodsFor(s, npcId),
          playerMoney: goldOf(s),        // ★ 金币账本统一（2026-12-15）：与角色卡金币同源
          playerBag: (s.items || []).map((x) => ({ name: String(x?.name || ""), count: Number(x?.count) || 0 })),
        },
      }));
    }

    case "sys_trade_buy": {
      // 玩家从 NPC 货架买：玩家钱 → NPC 钱包，货 → 玩家背包
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_buy: 缺参数");
      const good = tradeGoodsFor(s, npcId).find((g) => sameName(g.name, name));
      if (!good) return okResp(`对方没有「${name}」出售`);
      const price = good.price;
      if (spendGold(s, price) === null) return okResp(`你的钱不够（需要 ${price}，你有 ${goldOf(s)}）`);   // ★ 金币账本统一（2026-12-15）
      const w = tradeWallet(s, npcId);
      w.money += price;
      addBagItemToCard(s, name, 1);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`买下「${name}」，花了 ${price} 金钱`);
    }

    case "sys_trade_sell": {
      // 玩家卖给 NPC：货 → NPC 口袋，NPC 钱 → 玩家（收购物价 = 商城价 60%）
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_sell: 缺参数");
      if (!playerHasItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      const good = (s.shopGoods || []).find((g) => sameName(String((g as any).name || ""), name));
      const base = good ? Math.round(num((good as any).price, 20)) : 10;
      const price = Math.max(1, Math.round(base * 0.6));
      const w = tradeWallet(s, npcId);
      if (w.money < price) return okResp(`对方钱不够，买不起「${name}」（需 ${price}，对方只有 ${w.money}）`);
      if (!takePlayerItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      w.money -= price;
      walletAddItem(w, name, base);
      grantGold(s, price);              // ★ 金币账本统一（2026-12-15）
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`卖出「${name}」，得到 ${price} 金钱`);
    }

    case "sys_trade_gift": {
      // 玩家 → NPC 赠送：先扣货，AI 判定收不收；拒绝则退回
      const npcId = str(params?.npcId);
      const name = str(params?.name);
      if (!npcId || !name) return okResp("trade_gift: 缺参数");
      if (!playerHasItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      if (!takePlayerItem(s, name)) return okResp(`你的背包里没有「${name}」`);
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = card?.name || npcId;
      const verdict = await tradeGiftJudge(context, npcName, PROMPT_FIELD_SURVIVAL_TRADE_GIFT_IN,
        `你是【${npcName}】。玩家想把「${name}」送给你。请按系统提示词判断收不收。`);
      const w = tradeWallet(s, npcId);
      if (verdict && !verdict.accept) {
        addBagItemToCard(s, name, 1);   // 退回
        await persistSys(context, s);
        return okResp(`${npcName}婉拒了「${name}」：${verdict.line || "这个就不必了，心意领了。"}`);
      }
      walletAddItem(w, name, 0);
      await persistSys(context, s);
      return okResp(`${npcName}收下了「${name}」：${verdict?.line || "多谢，我会好好收着的。"}`);
    }

    case "sys_trade_npc_gift": {
      // NPC → 玩家 赠送：口袋为空直接婉拒（不烧 LLM）；有货走 AI 挑一件（或拒绝送）
      const npcId = str(params?.npcId);
      if (!npcId) return okResp("trade_npc_gift: 缺少 npcId");
      const card = (s.npcCards || []).find((x) => String(x.id) === String(npcId));
      const npcName = card?.name || npcId;
      const w = tradeWallet(s, npcId);
      if (!w.bag.length) return okResp(`${npcName}翻了一圈口袋：「我身上实在没什么能送你的。」`);
      const listText = w.bag.map((b) => `- ${b.name} ×${b.count}`).join("\n");
      const verdict = await tradeGiftJudge(context, npcName, PROMPT_FIELD_SURVIVAL_TRADE_GIFT_OUT,
        `你是【${npcName}】。玩家想让你送点东西。你口袋里有：\n${listText}\n请挑选或婉拒。`);
      if (!verdict || !verdict.accept || !verdict.item || !walletTakeItem(w, verdict.item)) {
        await persistSys(context, s);
        return okResp(`${npcName}摇了摇头：${verdict?.line || "这些东西我都舍不得，见谅。"}`);
      }
      addBagItemToCard(s, verdict.item, 1);
      await persistSys(context, s);
      return okResp(`${npcName}送了你「${verdict.item}」：${verdict.line || "拿去吧，别客气。"}`);
    }

    case "sys_shop_buy": {
      const id = str(params?.id);
      const ask = Math.max(1, Math.round(num(params?.count, 1)));
      // ★ 货源查找顺序：
      //   ① 本次会话的商城货源（refreshShop 写入的 shopGoods）
      //   ② 插件自带常备物资（保证商城 agent 挂掉也能买到药）
      //   ③ ★ 前端随命令带回的 good —— 地图集自带货单（锻造大师/炼丹炉等）
      //      货单在故事包里，插件侧没有权威副本，只能由前端把该件商品原样带上来。
      const good =
        (s.shopGoods || []).find((g) => g.id === id)
        || BUILTIN_SHOP_GOODS.find((g) => g.id === id)
        || normalizeShopGoodParam(params?.good);
      if (!good) return okResp("商品不存在");
      const card = (s.playerCard || {}) as Record<string, any>;
      const money = Math.round(num(card.money, 0));
      const cost = Math.round(good.price) * ask;
      if (money < cost) return okResp(`金钱不足：需要 ${cost}，现有 ${money}`);
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      const exist = bag.find((x) => x.name === good.name);
      if (exist) exist.count += ask;
      else bag.push({ name: good.name, count: ask, kind: good.kind, rarity: good.rarity, heal: good.heal, price: good.price, desc: good.desc });
      s.bagMeta = {
        ...(s.bagMeta || {}),
        [good.name]: { name: good.name, count: 0, kind: good.kind, rarity: good.rarity, heal: good.heal, price: good.price, desc: good.desc },
      };
      patchCard(s, { items: serializeBag(bag, card.items), money: money - cost });
      // ★ 买东西也算「获得」（与 addBagItemToCard 同口径）——否则「去商城买齐材料」的
      //   采集类任务永远不计进度。
      noteQuestGather(s, good.name, ask);
      pushEvent(s, `购买 ${good.name}×${ask}，花费 ${cost} 金钱`);
      const me = playerEntity(s);
      if (me) floater(s, `-${cost} 金`, me.x, me.y - 1.5);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`购买 ${good.name}×${ask}`);
    }

    // ★ 载具功能（2026-12-07）：金币权威收付（设计：图纸/打造/升品/重铸/技能各 20 金；卖车钱给角色）
    case "sys_vehicle_pay": {
      const op = str(params?.op || "pay");
      const card = (s.playerCard || {}) as Record<string, any>;
      const money = Math.round(num(card.money, 0));
      const meV = playerEntity(s);
      if (op === "gain") {
        const amount = Math.max(0, Math.round(num(params?.amount, 0)));
        const targetUid = str(params?.target || "");
        if (targetUid) {
          // 卖出的钱给角色：记角色钱包（state.vehicleWallet，前端队伍页可读）
          const wallet = ((s as any).vehicleWallet || {}) as Record<string, number>;
          wallet[targetUid] = Math.round(num(wallet[targetUid], 0)) + amount;
          (s as any).vehicleWallet = wallet;
          pushEvent(s, `角色获得 ${amount} 金（载具卖出）`);
        } else {
          patchCard(s, { money: money + amount });
          if (meV) floater(s, `+${amount} 金`, meV.x, meV.y - 1.5);
        }
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp(`入账 ${amount} 金`);
      }
      const cost = Math.max(0, Math.round(num(params?.cost, 0)));
      if (money < cost) return okResp(`金币不足：需要 ${cost}，现有 ${money}`);
      patchCard(s, { money: money - cost });
      if (meV) floater(s, `-${cost} 金`, meV.x, meV.y - 1.5);
      pushEvent(s, `载具操作花费 ${cost} 金`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`支付 ${cost} 金`);
    }

    // ★ 载具功能（2026-12-07）：背包↔载具货舱搬运（背包权威在宿主参数卡；货舱快照在前端车库）
    case "sys_vehicle_cargo": {
      const op = str(params?.op || "store");
      const nm = str(params?.name || "");
      const cnt = Math.max(1, Math.round(num(params?.count, 1)));
      if (!nm) return okResp("失败：无物品名");
      const card = (s.playerCard || {}) as Record<string, any>;
      const bag = mergeBag(itemsFromCard(card), s.bagMeta, s.bagOrder, s.itemMeta);
      if (op === "store") {
        const hit = bag.find((x) => x.name === nm);
        if (!hit || (hit.count || 0) < cnt) return okResp(`失败：背包「${nm}」不足`);
        hit.count = (hit.count || 0) - cnt;
        patchCard(s, { items: serializeBag(bag, card.items) });
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp(`存入 ${nm}×${cnt}`);
      }
      const exist = bag.find((x) => x.name === nm);
      if (exist) exist.count = (exist.count || 0) + cnt;
      else bag.push({ name: nm, count: cnt });
      s.bagMeta = { ...(s.bagMeta || {}), [nm]: { name: nm, count: 0 } };
      patchCard(s, { items: serializeBag(bag, card.items) });
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`取出 ${nm}×${cnt}`);
    }

    // ★ 载具功能（2026-12-07）：图纸购买（AI 参数+AI 形象图，落 pluginData，state 只写轻量镜像）
    case "ai_vehicle_blueprint": {
      const name = str(params?.name);
      if (!name) return okResp("图纸购买失败：缺名称");
      const reqId = str(params?.reqId || `bp_${Date.now()}`);
      const id = `bp_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`;
      const ref = `convoy_vblueprint:${id}`;
      const bpCost = Math.max(0, Math.round(num(params?.cost, 0)));   // ★ 前端带上实付金额，失败退还
      // ★ 2026-12-12 用户定调「购买了就增加图纸记录，不管是否已生成实体形象图」：
      //   此前参数+形象图全部生成完（30s+）才写 doc 入库 → 购买后图纸库还是 (0)，
      //   用户完全看不到下文。现在**先占位入库**（status=generating），
      //   前端图纸库立刻出现「⏳ 生成中」记录（pending 回包带 ref，前端拉占位 doc）。
      const api = context?.tsApi?.pluginData;
      try {
        await api?.set?.(ref, {
          id, name, desc: str(params?.desc),
          params: {}, image: "",
          status: "generating", error: "", source: "bought", createdAt: Date.now(),
        });
      } catch { /* 占位失败不阻断（AI 完成时会再写一次完整 doc） */ }
      (s as any).convoyVehicleBlueprint = { id, reqId, status: "pending", ref, at: Date.now() };
      void (async () => {
        try {
          const doc = await generateVehicleBlueprintAI(context, name, str(params?.desc));
          if (!doc.ok || !doc.params) throw new Error(doc.error || "图纸参数失败");
          // ★ 参数成功即 done（可打造/可卖出/可修改）；形象图转后台补——
          //   失败不再拖死整条（此前 img 失败整条丢弃退款，参数白生成）。
          //   补图结果走 convoyVehicleImg（target=图纸 id，前端 watch 自动回填图纸+已打造的车）。
          await api?.set?.(ref, {
            id, name, desc: str(params?.desc),
            params: doc.params, image: "",
            status: "done", error: "", source: "bought", createdAt: Date.now(),
          });
          (s as any).convoyVehicleBlueprint = { id, reqId, status: "done", ref, at: Date.now() };
          void (async () => {
            let img = await generateVehicleImageAI(context,
              `末世废土载具：${name}（${doc.params.kind}）。${doc.params.desc || str(params?.desc)}`, []);
            if (!img.ok || !img.image) {
              img = await generateVehicleImageAI(context,
                `末世废土载具：${name}（${doc.params.kind}）。${doc.params.desc || str(params?.desc)}`, []);
            }
            if (img.ok && img.image) {
              const aid = `sp_veh_${id}`;
              if (await putSpriteAsset(api, aid, img.image, { source: "ai", createdAt: Date.now() })) {
                (s as any).convoyVehicleImg = { target: id, status: "done", ref: `asset:${aid}`, at: Date.now() };
                return;
              }
            }
            (s as any).convoyVehicleImg = { target: id, status: "failed", cost: 0, at: Date.now() };
          })();
        } catch {
          // ★ 2026-12-12 参数失败：doc 标 failed（图纸库显示失败+【重新生成】）+ 退款 + 播报
          const card = (s.playerCard || {}) as Record<string, any>;
          if (bpCost > 0) card.money = Math.round(num(card.money, 0)) + bpCost;
          s.playerCard = card;
          try {
            await api?.set?.(ref, {
              id, name, desc: str(params?.desc),
              params: {}, image: "",
              status: "failed", error: "图纸参数生成失败（AI 超时/出错）", source: "bought", createdAt: Date.now(),
            });
          } catch { /* doc 写不进就只靠回包 */ }
          (s as any).convoyVehicleBlueprint = { id, reqId, status: "failed", refund: bpCost, ref, at: Date.now() };
          pushEvent(s, `图纸「${name}」生成失败（AI 超时），${bpCost} 金已退还`);
        }
      })();
      return okResp("图纸生成中…");
    }

    // ★ V3（2026-12-10 用户需求）：载具商店「图纸打造」弹框——AI 批量生成图纸池。
    //   ★ 分阶段入库（用户需求 2）：先把「生成中」的占位记录写进池子 → 再逐条补参数/形象图
    //   → 生成完成的才允许「打造/卖出」。失败的那条带 error，前端显示【重新生成】。
    //   ★ 逐条推进（不整批等）：每条独立跑参数+生图，一条挂了不影响其它条。
    case "ai_vehicle_blueprint_pool": {
      const count = Math.max(2, Math.min(8, Math.round(num(params?.count, 5))));
      const ref = "convoy_bp_pool";
      const api = context?.tsApi?.pluginData;
      void (async () => {
        try {
          const run = context?.tsApi?.agent?.run;
          if (!run) throw new Error("宿主未接入 AI");
          const r = await withTimeout(
            run(VEHICLE_BLUEPRINT_AGENT + "-pool", {
              systemPrompt: PROMPT_CONVOY_VEHICLE_BLUEPRINT_POOL,
              userPrompt: `请生成 ${count} 条载具图纸方案。`,
              channel: "text", timeoutMs: VEHICLE_BLUEPRINT_TIMEOUT_MS,
            }),
            VEHICLE_BLUEPRINT_TIMEOUT_MS,
            "图纸池生成超时",
          );
          if (!r || r.ok === false) throw new Error(str(r?.error || "图纸池生成失败"));
          const doc = parseAgentJson(r?.output);
          const arr = Array.isArray(doc?.blueprints) ? doc.blueprints : [];
          if (!arr.length) throw new Error("图纸池为空");
          // ── 阶段①：占位记录先入库（status=generating）→ 前端立刻看到「生成中」──
          const stamp = Date.now().toString(36);
          const pool: any[] = arr.slice(0, count).map((b: any, i: number) => ({
            id: `bpp_${stamp}_${i}`,
            name: str(b?.name, `图纸${i + 1}`).slice(0, 16),
            desc: str(b?.desc, "").slice(0, 80),
            params: {},
            image: "",
            status: "generating",   // generating | done | failed
            error: "",
            source: "ai",
            createdAt: Date.now(),
          }));
          await api?.set?.(ref, { version: 2, blueprints: pool });
          (s as any).convoyVehicleBlueprintPool = { status: "done", ref, count: pool.length, at: Date.now() };

          // ── 阶段②：逐条补参数 + 实体图 → 单条完成即回写（前端刷新即见）──
          for (let i = 0; i < pool.length; i++) {
            const item = pool[i];
            try {
              const bp = await generateVehicleBlueprintAI(context, item.name, item.desc);
              if (!bp.ok || !bp.params) throw new Error(bp.error || "图纸参数失败");
              item.params = bp.params;
              // 实体图：按参数拼提示词走生图；失败不废掉图纸（前端用预设车型图兜底）
              const img = await generateVehicleImageAI(
                context,
                `末世废土载具：${item.name}（${bp.params.kind}）。${bp.params.desc || item.desc}`,
                [],
              );
              if (img.ok && img.image) {
                const aid = `sp_veh_${item.id}`;
                if (await putSpriteAsset(context?.tsApi?.pluginData, aid, img.image, { source: "ai", createdAt: Date.now() })) {
                  item.image = `asset:${aid}`;
                }
              }
              item.status = "done";
              item.error = "";
            } catch (e: any) {
              item.status = "failed";
              item.error = String(e?.message || e);
            }
            // 每条完成即落库（前端轮询 pluginData 能看到逐条推进）
            await api?.set?.(ref, { version: 2, blueprints: pool });
          }
        } catch (e: any) {
          (s as any).convoyVehicleBlueprintPool = { status: "failed", error: String(e?.message || e), at: Date.now() };
        }
      })();
      return okResp("图纸池生成中…");
    }

    // ★ V3（2026-12-10）：单条图纸重生成（失败的图纸点【重新生成】）。
    //   只重跑这一条：参数 + 实体图，成功后 status=done，前端即可打造/卖出。
    //   ★ 2026-12-12 扩展：先查 AI 生成池，查不到再查**已购图纸库**（convoy_vblueprint:<id>，
    //     购买占位入库后参数失败的记录走这里重生），完成后推 convoyVehicleBlueprint done
    //     → 前端 watchVehicleAI upsert 刷新图纸库。
    case "ai_vehicle_blueprint_regen": {
      const id = str(params?.id || "");
      if (!id) return okResp("重生成失败：缺图纸 id");
      const ref = "convoy_bp_pool";
      const api = context?.tsApi?.pluginData;
      void (async () => {
        try {
          const cur: any = await api?.get?.(ref);
          const pool: any[] = Array.isArray(cur?.blueprints) ? cur.blueprints : [];
          const item = pool.find((b: any) => String(b?.id) === id);
          if (item) {
            item.status = "generating";
            item.error = "";
            await api?.set?.(ref, { version: 2, blueprints: pool });
            const bp = await generateVehicleBlueprintAI(context, str(item.name), str(item.desc));
            if (!bp.ok || !bp.params) throw new Error(bp.error || "图纸参数失败");
            item.params = bp.params;
            const img = await generateVehicleImageAI(
              context,
              `末世废土载具：${item.name}（${bp.params.kind}）。${bp.params.desc || item.desc}`,
              [],
            );
            if (img.ok && img.image) {
              const aid = `sp_veh_${item.id}`;
              if (await putSpriteAsset(context?.tsApi?.pluginData, aid, img.image, { source: "ai", createdAt: Date.now() })) {
                item.image = `asset:${aid}`;
              }
            }
            item.status = "done";
            item.error = "";
            return;
          }
          // ── 已购图纸（bought）重生成分支 ──
          const bref = `convoy_vblueprint:${id}`;
          const doc: any = await api?.get?.(bref);
          if (!doc || !doc.id) throw new Error("图纸不存在");
          doc.status = "generating";
          doc.error = "";
          await api?.set?.(bref, doc);
          (s as any).convoyVehicleBlueprint = { id, reqId: `regen_${id}`, status: "pending", ref: bref, at: Date.now() };
          const bp = await generateVehicleBlueprintAI(context, str(doc.name), str(doc.desc));
          if (!bp.ok || !bp.params) throw new Error(bp.error || "图纸参数失败");
          doc.params = bp.params;
          let img = await generateVehicleImageAI(
            context,
            `末世废土载具：${doc.name}（${bp.params.kind}）。${bp.params.desc || doc.desc}`,
            [],
          );
          if (!img.ok || !img.image) {
            img = await generateVehicleImageAI(
              context,
              `末世废土载具：${doc.name}（${bp.params.kind}）。${bp.params.desc || doc.desc}`,
              [],
            );
          }
          if (img.ok && img.image) {
            const aid = `sp_veh_${id}`;
            if (await putSpriteAsset(context?.tsApi?.pluginData, aid, img.image, { source: "ai", createdAt: Date.now() })) {
              doc.image = `asset:${aid}`;
            }
          }
          doc.status = "done";
          doc.error = "";
          await api?.set?.(bref, doc);
          (s as any).convoyVehicleBlueprint = { id, reqId: `regen_${id}`, status: "done", ref: bref, at: Date.now() };
        } catch (e: any) {
          // 重生成失败：把该条标回 failed（池子/图纸库可能还没读进来 → 尽力写回）
          const msg = String(e?.message || e);
          try {
            const cur: any = await api?.get?.(ref);
            const pool: any[] = Array.isArray(cur?.blueprints) ? cur.blueprints : [];
            const item = pool.find((b: any) => String(b?.id) === id);
            if (item) {
              item.status = "failed";
              item.error = msg;
              await api?.set?.(ref, { version: 2, blueprints: pool });
            }
          } catch { /* 读不到就靠前端已有的 error 提示 */ }
          try {
            const bref = `convoy_vblueprint:${id}`;
            const doc: any = await api?.get?.(bref);
            if (doc && doc.id && doc.status === "generating") {
              doc.status = "failed";
              doc.error = msg;
              await api?.set?.(bref, doc);
            }
          } catch { /* 同上 */ }
          (s as any).convoyVehicleBlueprint = { id, reqId: `regen_${id}`, status: "failed", ref: `convoy_vblueprint:${id}`, at: Date.now() };
        }
      })();
      return okResp("图纸重新生成中…");
    }

    // ★ 2026-12-12 修改图纸（用户需求）：改已购图纸的名称/描述（详细弹层编辑保存）。
    //   只覆盖 name/desc 两个文本字段；params/image 不动。改完推 done 回包让前端 upsert 刷新。
    case "sys_vehicle_blueprint_edit": {
      const id = str(params?.id || "");
      const name = str(params?.name).trim().slice(0, 16);
      const desc = str(params?.desc).trim().slice(0, 80);
      if (!id || (!name && !desc)) return okResp("修改图纸失败：缺参数");
      const api2 = context?.tsApi?.pluginData;
      const bref = `convoy_vblueprint:${id}`;
      void (async () => {
        try {
          const doc: any = await api2?.get?.(bref);
          if (!doc || !doc.id) return;
          if (name) doc.name = name;
          if (desc) doc.desc = desc;
          await api2?.set?.(bref, doc);
          (s as any).convoyVehicleBlueprint = { id, reqId: `edit_${id}`, status: "done", ref: bref, at: Date.now() };
          pushEvent(s, `图纸已修改：${doc.name}`);
        } catch { /* 编辑失败安静（本地 garage 同步改） */ }
      })();
      // 本地 name 先行（garage.blueprints 前端权威展示），宿主 doc 异步跟上
      return okResp("图纸已修改");
    }

    // ★ 载具功能（2026-12-07）：载具形象图（重铸 i2i / 图纸补图共用）
    case "ai_vehicle_image": {
      const target = str(params?.target || "");
      const prompt = str(params?.prompt || "");
      if (!target || !prompt) return okResp("重铸失败：缺参数");
      // ★ 2026-12-12 与 NPC 形象同款口径（fire-and-forget 回包推不出去）：
      //   结果同时写 state（镜像）与 pluginData（真回包通道，reqId 区分多次请求），
      //   前端轮询 pluginData 取终态。否则 state 里的 pending 永远不变，
      //   前端「生成中…」卡死、用户以为失败（实测：生图 10s 就完成，前端仍转圈）。
      const reqId = str(params?.reqId || `vehimg_${Date.now().toString(36)}`);
      const stKey = `convoy_vehicle_img_status:${reqId}`;
      const stApi = context?.tsApi?.pluginData;
      (s as any).convoyVehicleImg = { target, reqId, status: "pending", at: Date.now() };
      void stApi?.set?.(stKey, { reqId, target, status: "pending", at: Date.now() });
      void (async () => {
        try {
          const refs = Array.isArray(params?.refImages) ? params.refImages.slice(0, 2) : [];
          const img = await generateVehicleImageAI(context, prompt, refs, str(params?.mattingMode, "backend"));
          if (!img.ok || !img.image) throw new Error(img.error || "生图失败");
          const aid = `sp_veh_${Date.now().toString(36)}`;
          if (!(await putSpriteAsset(context?.tsApi?.pluginData, aid, img.image, { source: "veh_ai", createdAt: Date.now() }))) {
            throw new Error("sprite 资产落库失败");
          }
          // ★ 2026-12-12 载具形象也入会话共享图库（source=veh_ai）：
          //   此前车辆图只写 s.convoyVehicleImg，不进图库 → 载具弹窗的「我的生成」页签
          //   永远空，重铸出的图没法再翻转/删除/复用。
          pushSpriteGallery(s, {
            id: aid, image: `asset:${aid}`, prompt: prompt.slice(0, 200), refCount: refs.length,
            source: "veh_ai", createdAt: Date.now(), matting: String(img.matting || ""),
          }, context?.tsApi?.pluginData);
          // ★ 回包带上 mattingMode：前端据此决定抠图策略
          //   chroma = 宿主没抠图（纯品红底）→ 前端必须做色键抠图（保留分辨率）
          //   backend = 宿主已抠过 → 前端只做残余品红清理
          const done = {
            reqId, target, status: "done", ref: `asset:${aid}`,
            matting: String(img.matting || ""),
            mattingMode: str(params?.mattingMode, "backend") === "chroma" ? "chroma" : "backend",
            at: Date.now(),
          };
          (s as any).convoyVehicleImg = done;
          await stApi?.set?.(stKey, done);
          await persistSys(context, s);
        } catch (e: any) {
          // ★ 2026-12-12 失败带 cost：前端 watchVehicleAI 收到 failed+cost → 退款+toast
          //   （重铸 20 金此前失败=蒸发无提示）；并带 error 原因（此前 catch {} 吞了，
          //   用户只看到「一直转圈」不知道出了什么错）。
          const failed = {
            reqId, target, status: "failed", error: String(e?.message || e),
            cost: Math.max(0, Math.round(num(params?.cost, 0))), at: Date.now(),
          };
          (s as any).convoyVehicleImg = failed;
          await stApi?.set?.(stKey, failed);
        }
      })();
      return okResp("载具生图已发起…");
    }

    // ★ 载具功能（2026-12-07）：角色答应判定（agent 角色扮演；超时/失败=不答应+兜底理由，流程不卡死）
    case "ai_vehicle_consent": {
      const reqId = str(params?.reqId || `cq_${Date.now()}`);
      (s as any).convoyVehicleConsent = { reqId, status: "pending", at: Date.now() };
      void (async () => {
        const doc = await generateVehicleConsentAI(context, {
          roleName: str(params?.roleName), traits: str(params?.traits),
          op: str(params?.op), vehicleName: str(params?.vehicleName),
        });
        const ref = `convoy_vconsent:${reqId}`;
        try { await context?.tsApi?.pluginData?.set?.(ref, doc); } catch { /* 读不到按拒绝 */ }
        (s as any).convoyVehicleConsent = { reqId, status: "done", ref, at: Date.now() };
      })();
      return okResp(`请求 ${str(params?.roleName, "对方")}…`);
    }

    case "sys_item_add": {
      // ★ 事件系统（地图集 area_enter 脚本）的产出入包链。
      //   前端 eventEngine ctx.bag.give → App.vue evGiveItem → 本 case。
      //   与 sys_shop_buy 同款（扣费=0）：合并参数卡物品 → 写回 playerCard → persistSys。
      //   缺这个 case 时命令会掉进 default 静默返回，玩家采集产物直接蒸发。
      const addName = str(params?.name).trim().slice(0, 20);
      const addCount = Math.max(1, Math.round(num(params?.count, 1)));
      if (!addName) return okResp("sys_item_add: 缺少 name");
      // ★ 必须走 addBagItemToCard（内部含 noteQuestGather）。
      //   原先这里手写了一遍 mergeBag + patchCard，**绕过了采集进度钩子** →
      //   事件脚本（夜采药圃 / 木材堆 / 林中采药）的产出永远不给任务计数，
      //   Q02「夜合花×3」、Q11「木材×6」进度恒 0（2026-10-18 实测）。
      addBagItemToCard(s, addName, addCount);
      pushEvent(s, `获得 ${addName}×${addCount}`);
      const meAdd = playerEntity(s);
      if (meAdd) floater(s, `+${addName}`, meAdd.x, meAdd.y - 1.5);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`获得 ${addName}×${addCount}`);
    }

    case "ai_bag_add": {
      // ★ AI 托管角色的采集产出：写 entity._aiBag（角色私藏）。
      //   与 sys_item_add 分开的原因：s.items 是玩家参数卡派生的共享背包，
      //   AI 产出若走那条链会全部混进玩家腰包；而 sensor.ts 的 inventoryFull 判 _aiBag。
      const aiRoleId = str(params?.roleId || params?.entityId);
      const aiName = str(params?.name).trim().slice(0, 20);
      const aiCount = Math.max(1, Math.round(num(params?.count, 1)));
      if (!aiRoleId) return okResp("ai_bag_add: 缺少 roleId");
      if (!aiName) return okResp("ai_bag_add: 缺少 name");
      const aiEnt = s.entities.find((x: any) => x.id === aiRoleId);
      if (!aiEnt) return okResp(`ai_bag_add: 角色「${aiRoleId}」不在场`);
      const bagArr: Array<{ name: string; count: number }> = Array.isArray((aiEnt as any)._aiBag)
        ? (aiEnt as any)._aiBag
        : ((aiEnt as any)._aiBag = []);
      const slot = bagArr.find((x) => sameName(x.name, aiName));
      if (slot) slot.count += aiCount;
      else if (bagArr.length < AI_BAG_MAX_SLOTS) bagArr.push({ name: aiName, count: aiCount });
      else return okResp(`${aiEnt.name} 私藏已满（${AI_BAG_MAX_SLOTS} 格），${aiName} 未能收入`);
      pushEvent(s, `${aiEnt.name} 采集获得 ${aiName}×${aiCount}`);
      floater(s, `+${aiName}`, aiEnt.x, aiEnt.y - 1.5);
      // ★ 私藏随 entities 回推即持久，不走 persistSys（那是玩家角色卡专用）
      return okResp(`${aiEnt.name} 获得 ${aiName}×${aiCount}`);
    }

    case "ai_command": {
      // ★ AI 托管通道：前端 AI 决策系统 → sendTick → 改 state（每 tick 由 AI 重新决策覆盖，不需持久化）
      const rid = str(params?.roleId || params?.entityId);
      if (!rid) return okResp("ai_command: 缺少 roleId");
      // ★ 2026-11-15：托管标记存**角色级** s.aiManagedIds（权威），实体级 _aiManaged 只是镜像。
      //   原因：_mark_managed 原本要求实体在场（s.entities.find）→ 未上场/已阵亡的角色
      //   勾了「AI托管」却没标记 → 卡片回显 false → 用户看到「勾选了却显示未托管」，
      //   而且关掉系统面板再打开（重新拉卡片）就丢。角色级名单与在场与否无关。
      const cmd = String(params?.action || params?.type || "");
      if (cmd === "_mark_managed" || cmd === "unmanage") {
        if (!Array.isArray(s.aiManagedIds)) s.aiManagedIds = [];
        const set = new Set(s.aiManagedIds.map(String));
        if (cmd === "_mark_managed") set.add(rid);
        else set.delete(rid);
        s.aiManagedIds = Array.from(set);
        // 同步实体镜像（在场时才有意义）
        const entM = s.entities.find((x: any) => x.id === rid);
        if (entM) {
          if (cmd === "_mark_managed") (entM as any)._aiManaged = true;
          else delete (entM as any)._aiManaged;
        }
        return okResp(cmd === "_mark_managed" ? `AI 托管标记: ${rid}` : `AI 托管已关闭: ${rid}`);
      }
      // ★ 2026-12-12：mob_intent 可能早于 localEnemies 上报到达（面板召唤/进段首拍），
      //   先排队，等实体接入后由 flushQueuedMobIntents() 补挂，避免怪站着不动。
      if (cmd === "mob_intent" && !s.entities.some((x: any) => String(x.id) === rid && x.alive !== false)) {
        queueMobIntent(s, rid, params);
        return okResp(`mob_intent: ${rid} 尚未接入，已排队`);
      }
      let ent = s.entities.find((x: any) => x.id === rid);
      // ★ 2026-12-18：被邀请进空间副本的客人实体 id = spaceguest_<roleId>_<ts>，
      //   前端有时仍按**角色 id** 发指令 → 找不到实体 → 指令被丢弃 → 客人不动。
      //   这里按 originRoleId 兜底命中场上那个客人。
      if (!ent) {
        // ★ 2026-12-21：同一角色可能残留多个客人实体 → 取**最新**那个（当前在场的）
        const _gs = s.entities.filter((x: any) => String((x as any).originRoleId || "") === String(rid));
        ent = _gs.length ? _gs[_gs.length - 1] : null;
      }
      if (!ent) return okResp(`ai_command: 实体 ${rid} 不在场上`);
      // ★ V2.1 行为链「更新角色卡」（2026-11-15，用户需求）：把行为链经历沉淀进
      //   角色卡关键信息字段。写 s.cardUpdates（角色级覆盖表，随 sys_state 持久化）+
      //   立即合并进当前 npcCards——直接改 npcCards 会被 ensureNpcCards 按 roles 重建冲掉，
      //   所以覆盖表在 buildCard 时合并（见 ensureNpcCards）。
      if (cmd === "update_card") {
        const fields = params?.fields;
        if (!fields || typeof fields !== "object") return okResp("update_card: 缺少 fields");
        // ★ 用对象判定（不是 Array.isArray —— cardUpdates 是 {角色id: {字段: 值}} 映射）
        if (!((s as any).cardUpdates && typeof (s as any).cardUpdates === "object")) (s as any).cardUpdates = {};
        const map = (s as any).cardUpdates as Record<string, Record<string, string>>;
        const cur = map[rid] || {};
        const next = { ...cur };
        let n = 0;
        for (const k of ["role_key_information", "executing_task", "other"]) {
          const v = (fields as any)[k];
          if (typeof v === "string" && v.trim()) { next[k] = v.slice(0, 200); n++; }
        }
        if (!n) return okResp("update_card: 无有效字段");
        map[rid] = next;
        // 立即合并进当前卡片（下一拍 ensureNpcCards 重建时也会从覆盖表带上）
        const c = (s.npcCards || []).find((x: any) => String(x.id) === rid);
        if (c) {
          const pc = (c.parameterCardJson && typeof c.parameterCardJson === "object") ? { ...c.parameterCardJson } : {};
          Object.assign(pc, next);
          c.parameterCardJson = pc;
        }
        return okResp(`角色卡已更新: ${rid}（${n} 项）`);
      }
      switch (cmd) {
        case "move": {
          const tx = Number(params?.x);
          const ty = Number(params?.y);
          if (!Number.isFinite(tx) || !Number.isFinite(ty)) return okResp("ai_command.move: 坐标无效");
          (ent as any)._aiMoveTo = { x: tx, y: ty };
          (ent as any)._aiMoveToTick = s.tick;
          return okResp(`AI 移动: ${ent.name} → (${tx.toFixed(1)}, ${ty.toFixed(1)})`);
        }
        case "attack": {
          const targetId = str(params?.targetId);
          if (!targetId) return okResp("ai_command.attack: 缺少 targetId");
          (ent as any)._aiAttackTarget = targetId;
          (ent as any)._aiAttackTick = s.tick;
          return okResp(`AI 攻击: ${ent.name} → ${targetId}`);
        }
        case "stop": {
          // ★ 2026-11-15 语义拆分：**stop 只停当前动作，不再取消 AI 托管**。
          //   此前 stop 会 delete _aiManaged → 目标死亡/离场时 spine.executeAttack
          //   发 stop（只该停攻击）→ 整个托管被静默关掉 → 行为链计划停在当前步
          //   不再推进（实测：裴勇 plan 卡在第 1 步，aiManaged 变 false）。
          //   取消托管改用独立的 unmanage 动作（前端关闭托管时发）。
          delete (ent as any)._aiMoveTo;
          delete (ent as any)._aiMoveToTick;
          delete (ent as any)._aiAttackTarget;
          delete (ent as any)._aiAttackTick;
          return okResp(`AI 停止: ${ent.name}`);
        }
        case "unmanage": {
          // ★ 取消 AI 托管（前端关闭勾选时发）：清动作 + 清托管标记
          //   （标记本身在 ai_command 入口处已按角色级名单处理）
          delete (ent as any)._aiMoveTo;
          delete (ent as any)._aiMoveToTick;
          delete (ent as any)._aiAttackTarget;
          delete (ent as any)._aiAttackTick;
          delete (ent as any)._aiManaged;
          delete (ent as any)._aiOwner;
          delete (ent as any)._mobIntent;
          return okResp(`AI 托管已关闭: ${ent.name}`);
        }
        case "mob_intent": {
          // ★ Step 2（2026-12-01）野怪效用意图：前端 mobBrain 打分 → ai_command 下发。
          //   只认 enemy 实体；敌人循环看到 _aiOwner==="client" 且意图未过期 →
          //   跳过内置 idle/chase/return FSM，按意图移动/攻击。
          //   权威边界不变：位置积分、伤害、掉落仍全部在本文件结算 ——
          //   前端只送「决策」，不送坐标写权（避免重蹈 hp/位置双权威覆辙）。
          if ((ent as any).side !== "enemy") return okResp("mob_intent: 只作用于 enemy 实体");
          const intent = str(params?.intent);
          const IT: ReadonlySet<string> = new Set(["chase", "flank", "retreat", "focus"]);
          if (!IT.has(intent)) return okResp(`mob_intent: 未知意图 ${intent}`);
          const tgtId = str(params?.targetId);
          const px = Number(params?.x);
          const py = Number(params?.y);
          (ent as any)._aiOwner = "client";
          (ent as any)._mobIntent = {
            intent,
            targetId: tgtId || undefined,
            x: Number.isFinite(px) ? px : undefined,
            y: Number.isFinite(py) ? py : undefined,
            atTick: s.tick,
          };
          // ★ 2026-12-11 修「没有红色感叹号」：**收到意图就同步 aiState**。
          //   头顶红色感叹号的唯一判据是 aiState==="chase"（headStatus.ts
          //   recordHeadBadge），而 aiState 原本只在 step() 里被设置 →
          //   意图刚下发、还没走到下一次 step 的那段时间里 aiState 仍是 idle →
          //   怪已经在追了但头顶没感叹号 → 用户看着像「追击机制没启动」。
          //   顺带把 retreat→return / chase|focus|flank→chase 的语义对齐内置 FSM。
          (ent as any).aiState = intent === "retreat" ? "return" : "chase";
          return okResp(`mob_intent: ${ent.name} → ${intent}`);
        }
        case "_mark_managed": {
          // ★ 已在 ai_command 入口处按角色级名单处理（此处仅兼容旧路径）
          (ent as any)._aiManaged = true;
          return okResp(`AI 托管标记: ${ent.name}`);
        }
        case "stopMove": {
          delete (ent as any)._aiMoveTo;
          delete (ent as any)._aiMoveToTick;
          return okResp(`AI 停止移动: ${ent.name}`);
        }
        case "gather": {
          const gx = Number(params?.x);
          const gy = Number(params?.y);
          const zoneName = str(params?.zoneName);
          if (!Number.isFinite(gx) || !Number.isFinite(gy)) return okResp("ai_command.gather: 坐标无效");
          (ent as any)._aiMoveTo = { x: gx, y: gy };
          (ent as any)._aiMoveToTick = s.tick;
          (ent as any)._aiGather = { zoneName, x: gx, y: gy, startedTick: s.tick, paid: false, reqId: str(params?.reqId) };
          return okResp(`AI 采集: ${ent.name} → ${zoneName || "(未知区域)"}`);
        }
        case "interact": {
          const itId = str(params?.targetId);
          if (!itId) return okResp("ai_command.interact: 缺少 targetId");
          const tgt = s.entities.find((x: any) => x.id === itId && x.alive);
          if (!tgt) return okResp(`ai_command.interact: 目标 ${itId} 不在场`);
          (ent as any)._aiInteract = { targetId: itId, startedTick: s.tick, done: false };
          (ent as any)._aiMoveTo = { x: tgt.x, y: tgt.y };
          (ent as any)._aiMoveToTick = s.tick;
          return okResp(`AI 交互: ${ent.name} → ${tgt.name}`);
        }
        case "useSkill": {
          s.axeMode = false; // ★ 斧头破坏模式：AI 释放技能即收起
          const skName = str(params?.skillName);
          if (!skName) return okResp("ai_command.useSkill: 缺少 skillName");
          const sk = (Array.isArray(s.skills) ? s.skills : []).find((k: any) => k && k.name === skName);
          if (!sk) return okResp(`ai_command.useSkill: 技能「${skName}」不可用`);
          if (num(sk.cdLeft, 0) > 0) return okResp(`ai_command.useSkill: ${skName} 冷却中`);
          const skCost = Math.max(0, Math.round(num(sk.cost, 0)));
          if (num((ent as any).mp, 0) < skCost) return okResp(`ai_command.useSkill: ${ent.name} 蓝量不足`);
          sk.cdLeft = Math.max(1, Math.round(num(sk.cd, 5)));
          // ★ 2026-12-13：绝对冷却到期时间（毫秒）
          (sk as any).cdUntilMs = Date.now() + sk.cdLeft * TICK_MS_MS;
          (ent as any).mp = Math.max(0, num((ent as any).mp, 0) - skCost);
          (ent as any).actionBobMs = 300;
          floater(s, sk.name, ent.x, ent.y - 1.7);
          const skPower = Math.max(1, Math.round(num(sk.power, 0)) + Math.round(num((ent as any).atk, 10) * 0.5));
          // ★ V2：攻击形状（circle / cone）——cone 时命中受朝向限制（与指示区一致）
          //   ★ V2_2 射程分离：AI 角色的技能同样近战 2m / 远程 4m
          const aiShape = attackShapeOf(sk);
          const aiRange = attackRangeOf(sk);
          const aiFacing = num((ent as any).facing, 0);
          const skTargets = s.entities.filter((e: any) => e.side === "enemy" && e.alive
            && inAttackRange(aiShape, ent.x, ent.y, aiFacing, CONE_HALF_ANGLE_DEG, e.x, e.y, aiRange));
          const explicitId = str(params?.targetId);
          const ordered = explicitId
            ? [...skTargets].sort((a: any, b: any) => (a.id === explicitId ? -1 : b.id === explicitId ? 1 : 0))
            : skTargets;
          const skFx = sk.type === "heal" ? "heal" : sk.type === "buff" ? "buff" : sk.range === "ranged" ? "ranged" : "melee";
          if (skFx === "heal") {
            const healAmt = Math.max(Math.round(num(sk.power, 20)), skCost * 2);
            (ent as any).hp = Math.min(num((ent as any).maxHp, num((ent as any).hp, 0) + healAmt), num((ent as any).hp, 0) + healAmt);
            pushVfx(s, { kind: "heal_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 18, total: 18, color: effectColor(sk.effects_type, "#7CFFB2"), icon: effectIcon(sk.effects_type), size: 1 });
            pushEvent(s, `${ent.name} 释放 ${sk.name}，恢复 ${healAmt}HP`);
            return okResp(`${sk.name}（治疗）`);
          }
          if (skFx === "buff") {
            // ★ V2：统一走 applyBuff（写 buffs + 头顶绿色徽章 + 到期 tick）
            applyBuff(s, ent, { name: sk.name, icon: effectIcon(sk.effects_type) });
            pushVfx(s, { kind: "buff_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 30, total: 30, color: effectColor(sk.effects_type, "#9CCFFF"), icon: effectIcon(sk.effects_type), size: 1 });
            pushEvent(s, `${ent.name} 释放 ${sk.name}${sk.buff_type ? `（${sk.buff_type}）` : ""}`);
            return okResp(`${sk.name}（强化）`);
          }
          const skT0 = ordered[0];
          // ★ V2：AI 角色放技能也出攻击范围指示区
          pushRangeIndicator(s, {
            shape: aiShape, x: ent.x, y: ent.y, radius: aiRange,
            facing: aiFacing, halfAngleDeg: CONE_HALF_ANGLE_DEG,
            icon: effectIcon(sk.effects_type),
          });
          pushVfx(s, skFx === "ranged"
            ? { kind: "fireball", entityId: ent.id, targetEntityId: skT0 ? skT0.id : undefined, x: ent.x, y: ent.y, targetX: skT0 ? skT0.x : ent.x, targetY: skT0 ? skT0.y : ent.y, facing: num((ent as any).facing, 0), life: 16, total: 16, color: effectColor(sk.effects_type, "#ff6a00"), icon: effectIcon(sk.effects_type), size: 1 }
            : { kind: "slash_arc", entityId: ent.id, x: ent.x, y: ent.y, facing: num((ent as any).facing, 0), life: 12, total: 12, color: effectColor(sk.effects_type, "#fff"), icon: effectIcon(sk.effects_type), size: 1.6 });
          if (!ordered.length) {
            pushEvent(s, `${ent.name} 释放 ${sk.name}（空放）`);
            return okResp(`${sk.name}（空放）`);
          }
          const hitCount = Math.min(3, ordered.length);
          ordered.slice(0, 3).forEach((t: any) =>
            // ★ V2：致伤来源 = AI 角色放的技能
            damage(s, t, skPower, ent, { icon: effectIcon(sk.effects_type), label: sk.name }));
          pushEvent(s, `${ent.name} 释放 ${sk.name}，命中 ${hitCount} 个目标`);
          return okResp(`${sk.name}（命中 ${hitCount}）`);
        }
        case "useItem": {
          const itHeal = Math.max(0, Math.round(num(params?.heal, 0)));
          const itMp = Math.max(0, Math.round(num(params?.mp, 0)));
          const itName = str(params?.itemName, "物品");
          if (itHeal <= 0 && itMp <= 0) return okResp(`ai_command.useItem: ${itName} 无恢复效果`);
          const beforeHp = num((ent as any).hp, 0);
          const beforeMp = num((ent as any).mp, 0);
          if (itHeal > 0) (ent as any).hp = Math.min(num((ent as any).maxHp, beforeHp + itHeal), beforeHp + itHeal);
          if (itMp > 0) (ent as any).mp = Math.min(num((ent as any).maxMp, beforeMp + itMp), beforeMp + itMp);
          const gotHp = Math.round(num((ent as any).hp, 0) - beforeHp);
          const gotMp = Math.round(num((ent as any).mp, 0) - beforeMp);
          const gained = [];
          if (gotHp > 0) gained.push(`+${gotHp}HP`);
          if (gotMp > 0) gained.push(`+${gotMp}MP`);
          pushEvent(s, `${ent.name} 使用 ${itName}${gained.length ? " " + gained.join(" ") : ""}`);
          if (gotHp > 0) pushVfx(s, { kind: "heal_ring", entityId: ent.id, x: ent.x, y: ent.y, life: 18, total: 18, color: "#7CFFB2", size: 1 });
          return okResp(`${itName}${gained.length ? " " + gained.join(" ") : ""}`);
        }
        default:
          return okResp(`ai_command: 未知 action '${cmd}'`);
      }
    }

    /* ====== ★ v3 MCP（2026-11-12，网络通信机制 v3 §10 M3）：AI agent 权威通道 ======
     *  这两个 action 是 MCP tools（clear_effect / spawn_entity）的落地点。
     *  铁律：MCP 层不直接改 state，必须经 handle_action 走权威结算（v3 §6 红线），
     *  所以后果（entity 构造 / vfx 移除）都在本文件里发生。 */
    case "ai_clear_vfx": {
      // clear_effect：params { effectId? } 或 { all: true }——特效从 s.vfx 移除，
      // 前端下一帧即消失（drawVfxLayer 读权威 state）。缺省（不带参）视为 all。
      const vfxArr: any[] = Array.isArray((s as any).vfx) ? (s as any).vfx : [];
      if (!vfxArr.length) return okResp("当前没有任何特效可清除");
      const vfxId = str(params?.effectId || params?.id);
      if (params?.all === true || !vfxId) {
        const n = vfxArr.length;
        (s as any).vfx = [];
        return okResp(`已清除全部特效（${n} 个）`);
      }
      const idx = vfxArr.findIndex((v: any) => v.id === vfxId);
      if (idx < 0) {
        const ids = vfxArr.map((v: any) => v.id).slice(0, 8).join(", ");
        return okResp(`特效 ${vfxId} 不存在（当前特效：${ids || "无"}）`);
      }
      vfxArr.splice(idx, 1);
      return okResp(`已清除特效 ${vfxId}`);
    }

    case "ai_spawn": {
      // spawn_entity：params { archetypeId?, count?, x?, y? }。
      // 与 spawnWave 同一条 makeEntity 权威构造链（hp/atk/bounty/def 一致）；
      // 类型只允许「地图怪图鉴」（s.map.enemy_archetypes）内的 archetype——
      // 白名单校验防 AI 伪造实体；缺省坐标 → 按既有刷怪规则散布在玩家 30~100m。
      if (s.phase !== "playing") {
        return okResp(`游戏未开始（当前 phase=${s.phase}），无法刷出实体`);
      }
      const archs = (s.map?.enemy_archetypes && s.map.enemy_archetypes.length)
        ? s.map.enemy_archetypes
        : [{ id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" }];
      const archId = str(params?.archetypeId || params?.entityType || "");
      const arch = archId ? archs.find((a) => a.id === archId) : archs[0];
      if (!arch) {
        const ids = archs.map((a) => `${a.id}(${a.name})`).join(", ");
        return okResp(`未知实体类型「${archId}」。可用类型：${ids}`);
      }
      const count = Math.max(1, Math.min(6, Math.round(num(params?.count, 1))));
      const player = s.entities.find((e) => e.side === "player");
      const hasXY = Number.isFinite(num(params?.x, NaN)) && Number.isFinite(num(params?.y, NaN));
      const cx = hasXY ? clampX(num(params?.x, player?.x ?? PLAYER_SPAWN.x)) : (player?.x ?? PLAYER_SPAWN.x);
      const cy = hasXY ? clampY(num(params?.y, player?.y ?? PLAYER_SPAWN.y)) : (player?.y ?? PLAYER_SPAWN.y);
      const spawned: string[] = [];
      for (let i = 0; i < count; i++) {
        const angle = rnd(0, Math.PI * 2);
        const d = hasXY ? 0 : rnd(30, 100);
        // id 唯一性：s.tick 对同 tick 内的多批 spawn 会撞车（实测 2026-11-12：
        // 5 批 count=6 同 tick → 30 个实体共享 6 个 id，kill_mob 按 id 索敌会错杀）。
        // 参照 floater/pushVfx 加随机段。
        const e = makeEntity(
          { id: `ai_${arch.id}_${s.tick}_${i}_${Math.random().toString(36).slice(2, 6)}`, name: arch.name, hp: arch.hp, level: arch.lv },
          "enemy",
          clampX(cx + Math.cos(angle) * d),
          clampY(cy + Math.sin(angle) * d),
          i,
        );
        e.atk = arch.atk;
        (e as any).bounty = { ...arch.bounty };
        (e as any).def = arch.def;
        s.entities.push(e);
        spawned.push(e.id);
      }
      pushEvent(s, `AI 刷出 ${arch.name}×${count}`);
      return okResp(`已刷出 ${arch.name}×${count}（${spawned.join(", ")}）`);
    }

    case "ai_query_state": {
      // ★ MCP query_state 落地点（2026-11-13）：AI 可读的世界摘要。
      //   摘要格式是**插件业务**——宿主 MCP 层只做通用转发（工具在
      //   manifest.contributes.mcpTools 里声明 → 宿主注册表分发到本 action）。
      //   纯读：不改 state、不出特效、不 pushEvent（read 通道不加锁、不落盘）。
      const me = s.entities.find((e) => e.side === "player");
      const foes = s.entities
        .filter((e) => e.side === "enemy" && e.alive !== false && !e.deathMs)
        .map((e) => ({
          id: e.id,
          name: e.name,
          lv: e.level ?? 1,
          hp: Math.max(0, Math.round(e.hp ?? 0)),
          maxHp: Math.round(e.maxHp ?? e.hp ?? 0),
          d: me ? Math.round(dist(me, e) * 10) / 10 : undefined as number | undefined,
        }))
        .sort((a, b) => (a.d ?? 1e9) - (b.d ?? 1e9));
      const vfxArr: any[] = Array.isArray((s as any).vfx) ? (s as any).vfx : [];
      const recent: string[] = Array.isArray(s.events) ? s.events.slice(-3) : [];
      const cds = (s.skills || [])
        .filter((k) => k && k.name && !(k as any).empty)
        .map((k) => ({ name: k.name, cdLeft: k.cdLeft ?? 0, cd: k.cd ?? 0 }));
      const out: string[] = [];
      out.push(`phase=${s.phase} tick=${s.tick} 击杀=${s.kills ?? 0} 金钱=${s.money ?? 0}`);
      if (cds.length) out.push(`技能冷却: ${cds.map((k) => `${k.name} ${k.cdLeft}/${k.cd}`).join(", ")}`);
      if (me) {
        out.push(
          `玩家: ${me.name} Lv${me.level ?? 1} hp=${Math.max(0, Math.round(me.hp ?? 0))}/${Math.round(me.maxHp ?? 0)} ` +
          `坐标=(${Math.round(me.x)}, ${Math.round(me.y)})`,
        );
      } else {
        out.push("玩家: （场上无玩家实体）");
      }
      if (foes.length) {
        const list = foes.slice(0, 10).map((e) =>
          `${e.id} ${e.name} Lv${e.lv} hp=${e.hp}/${e.maxHp} 距离${e.d ?? "?"}m`);
        out.push(`存活敌人 ${foes.length} 个（最近在前）:\n  ${list.join("\n  ")}`);
        out.push(`最近敌人: ${foes[0].id}（${foes[0].name}，距离 ${foes[0].d ?? "?"}m）`);
      } else {
        out.push("存活敌人: 0 个（附近已清空，可等待刷新或用 spawn_entity 生成练习目标）");
      }
      out.push(`进行中特效: ${vfxArr.length} 个`);
      if (recent.length) out.push(`最近事件: ${recent.join(" | ")}`);
      return {
        code: 0, message: "ok", state: s, response: out.join("\n"),
        data: { phase: s.phase, tick: s.tick, kills: s.kills ?? 0, enemies: foes, skills: cds },
      };
    }

    case "sys_party": {
      // 组队跟随开关（敌对角色与用户自身不可组队）
      const rid = str(params?.roleId);
      if (!rid) return okResp("缺少角色");
      const summon = !!params?.summon;
      const flag = params?.follow;
      const follow = !(flag === false || flag === 0 || flag === "0" || flag === "false");
      let e = s.entities.find((x) => x.id === rid || x.name === rid);
      // ★ 2026-12-02 放开敌对角色的「召唤」（用户需求：敌对 NPC 也能召唤）：
      //   组队跟随仍然禁止（敌对角色不该长期入队跟随），但召唤走「临时策反」——
      //   下面 summon 分支会把 side 临时改成 ally 并记 _baseSide=enemy，
      //   取消召唤/停放时还原敌对阵营（entry.ts:9269），闭环可逆。
      //   注意：策反后的前敌怪会成为原敌怪群的新猎物（叛徒待遇，合理涌现）。
      if (e && e.side === "enemy" && !summon) return okResp("敌对角色无法组队（可使用「召唤」临时策反到身边）");
      // ★ 组队/召唤：角色停在别的地图（s.parked）→ 先接回当前图
      if (!e && (follow || summon)) {
        const parkedObj: any = (s as any).parked || {};
        for (const k of Object.keys(parkedObj)) {
          const arr = Array.isArray(parkedObj[k]) ? parkedObj[k] : [];
          const idx = arr.findIndex((x: any) => String(x.id) === rid || String(x.name) === rid);
          if (idx >= 0) {
            e = arr.splice(idx, 1)[0];
            s.entities.push(e);
            break;
          }
        }
      }
      // ★ game.md 组队/召唤：角色还没上场（无实体）时，先按角色位置规则生成到可活动区域
      if (!e && (follow || summon)) {
        const role = (s.roles as any[] || []).find((r) => String(r?.id) === rid || String(r?.name) === rid);
        e = spawnRoleEntity(s, role) || undefined as any;
      }
      if (e && (follow || summon)) {
        (e as any).mapName = s.levelName || (e as any).mapName;
        // ★ 组队/召唤都贴身：parked 接回的旧坐标（可能停在几十米外）与新生成实体的
        //   默认落点都不再使用，直接 TP 玩家身边 + 复活（见 tpAllyNear 注释）。
        // ★ 2026-12-14：落点参考位姿用**前端上报的实时坐标**（params.player）——
        //   宿主侧 player 镜像可能滞后几十米 → 召唤到玩家看不见的地方。
        const _refPos = (params?.player && Number.isFinite(num(params.player.x, NaN)) && Number.isFinite(num(params.player.y, NaN)))
          ? { x: num(params.player.x, 0), y: num(params.player.y, 0) }
          : null;
        tpAllyNear(s, e, _refPos);
        // ★ 2026-12-29 修「召唤出来的队友不显示自定义形象」（用户报「没有变化」）：
        //   玩家在实体形象弹窗给队友【选用】形象 → sys_sprite_bind 只把它记进
        //   spriteBinds[角色id]（绑定那一刻她不在场上，applySpriteBindToEntities
        //   找不到目标实体，只写绑定表）。之后召唤 → spawnRoleEntity/parked 接回
        //   **新生成的实体不查 spriteBinds** → 场上队友不显示自定义形象。
        //   修法：召唤/接回就位后，按角色 id 查绑定并贴到实体上（与
        //   applySpriteBindToEntities 同款字段；roleType npc/other 的绑定键=target=角色id）。
        const _bind = (s as any).spriteBinds?.[rid] || (s as any).spriteBinds?.[e.id];
        if (_bind && str(_bind.image)) {
          e.customSprite = {
            image: str(_bind.image),
            source: str(_bind.source, ""),
            prompt: str(_bind.prompt, ""),
            createdAt: Math.round(num(_bind.createdAt, 0)),
          };
        }
      }

      // ★ 2026-12-02 修正：召唤 = 只把角色叫到身边，**不改阵营**（用户澄清：
      //   召唤就是传送到身边，不是策反）。敌对角色召唤后仍是敌对——
      //   4m 内它会按敌对逻辑打你，想安全对话请站在 4m 外或先清场。
      //   （_baseSide 保存/还原逻辑保留给「组队跟随」路径：9256/9269 行）
      if (summon) {
        if (e) {
          if (!(e as any).mapName) (e as any).mapName = s.levelName || "";
        }
        ensureNpcCards(s, s.levelName || "");
        pushEvent(s, `${e?.name || rid} 已召唤到你身边`);
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
        return okResp(`已召唤 ${e?.name || rid} 到身边`);
      }

      const set = new Set(s.partyIds || []);
      if (follow) set.add(rid); else set.delete(rid);
      s.partyIds = Array.from(set);
      if (e) {
        if (follow) {
          // 记住入队前的阵营（ally/neutral/spectator），退队时还原——中立 NPC 退队不能变成敌人样
          if (!(e as any)._baseSide) (e as any)._baseSide = e.side;
          e.side = "ally";
          if (!e.alive) { e.alive = true; e.hp = e.maxHp; }
          // ★ AI 托管标记：前端通过 sys_party(aiManaged:true) 标记（AI 托管与组队跟随相互独立）
          if (params?.aiManaged) (e as any)._aiManaged = true;
        } else {
          // ★ 取消组队：保存角色当前位置到 parked，下次召唤/入队时可以恢复位置
          const mapName = (e as any).mapName || s.levelName || "";
          if (!s.parked) s.parked = {};
          if (!s.parked[mapName]) s.parked[mapName] = [];
          // 去重（同一角色只保留最新位置）
          (s.parked[mapName] as any[]) = (s.parked[mapName] as any[]).filter((x) => String(x.id) !== String(e.id));
          (s.parked[mapName] as any[]).push({ id: e.id, name: e.name, x: e.x, y: e.y, mapName });
          e.side = (e as any)._baseSide || "spectator";
          // ★ 取消组队：同步清理 AI 托管标记，避免 entry.ts 重编译后残留 _aiManaged 仍被主循环接管
          //   ★ 2026-11-15：**不再取消托管** —— 组队跟随与 AI 托管是**两个独立功能**
          //     （前端 UI 上也是两个独立勾选框）。取消组队只应停掉「跟随战斗」，
          //     托管由用户单独勾选/取消（用户反馈：取消组队把 AI 托管也取消了）。
          //     清的是「托管下的移动/攻击目标」，不是托管本身。
          delete (e as any)._aiMoveTo;
          delete (e as any)._aiMoveToTick;
          delete (e as any)._aiAttackTarget;
          delete (e as any)._aiAttackTick;
          // ★ 清零速度：取消组队后 tick 还会按残留 vx/vy 继续位移，必须归零才能就地停留
          e.vx = 0; e.vy = 0;
          (e as any).wanderTimer = 0;
        }
      }
      ensureNpcCards(s, s.levelName || "");
      pushEvent(s, `${e?.name || rid} ${follow ? "加入队伍，开始跟随你战斗" : "已脱离队伍"}`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(follow ? "已组队跟随" : "已取消跟随");
    }

    case "sys_teleport": {
      // 传送到角色身边：把目标地图/坐标交给前端（前端负责切图与落点）
      const rid = str(params?.roleId);
      ensureNpcCards(s, s.levelName || "");
      let c = (s.npcCards || []).find((x) => x.id === rid || x.name === rid);
      if (!c) return okResp("角色不存在");
      // ★ game.md 角色位置问题：没有位置信息的角色，默认生成到可活动区域再传送
      if (!(c as any).onMap) {
        const role = ((s.roles as any[]) || []).find((r) => String(r?.id) === String(c!.id) || String(r?.name) === String(c!.name));
        const e = spawnRoleEntity(s, role);
        if (e) {
          ensureNpcCards(s, s.levelName || "");
          c = (s.npcCards || []).find((x) => x.id === String(c!.id)) || c;
          pushEvent(s, `${c!.name} 已生成到可活动区域`);
        }
      }
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      issueTeleport(s, {
        mapName: c.mapName || s.levelName || "",
        x: c.x,
        y: c.y,
        name: c.name,
        rev: s.sysRevision,
      });
      pushEvent(s, `传送到 ${c.name} 身边（${c.mapName || "当前地图"}）`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`已传送到 ${c.name} 身边`);
    }

    case "sys_travel": {
      // 大地图传送：目标关卡交给前端 switchLevel
      const target = str(params?.mapName);
      if (!target) return okResp("缺少目标地图");
      s.levelName = target;
      // ★ fix：_levelAt 必须设为 target（不是 ""），否则下一 tick 的 levelName guard
      //   会因为 !ackLv=true 把前端旧 levelName 写回 state，覆盖掉 target，
      //   导致 handleLevelChange 用错误地图触发，entities 全部从 entities[] 消失。
      (s as any)._levelAt = target;
      // ★ 标记"传送中"：前端切图完成前会上报旧地图名，tick guard 据此忽略旧值，
      //   直到前端上报 target 才解除（走路穿传送门的前端自主切图不走此标记）
      (s as any)._travelPending = true;
      handleLevelChange(s, false);
      ensureNpcCards(s, target);
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      // ★ 落点：优先用目标地图 Tiled SPAWN_POINT/PLAYER（编辑器可配），否则 (0,0)
      const ts2 = (context && (context as any).tiledSpawn) || null;
      const useSpawn = ts2 && ts2.mapName === target && Number.isFinite(ts2.x) && Number.isFinite(ts2.y);
      // ★ 大地图传送统一走 teleportTarget 通道（前端只 watch 它；travelTarget 从无人消费，是死代码）
      issueTeleport(s, {
        mapName: target,
        x: useSpawn ? ts2.x : 0,
        y: useSpawn ? ts2.y : 0,
        name: target,
        rev: s.sysRevision,
      });
      pushEvent(s, `传送至「${target}」`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`已传送至「${target}」`);
    }

    case "sys_space_invite": {
      // ★ 空间副本邀请（2026-12-14 §5.3，M3b）：
      //   角色有拒绝权 → 走 AI 应答（两段式：受理毫秒级，结论进 pendingOps.response）
      //   答应 → 生成一个临时实体进当前空间副本 + 好感度 +5；婉拒 → 好感度不变，回执带婉拒话
      const dc = (s as any).dungeonContext as any;
      if (!dc || dc.kind !== "space") return okResp("要先进入一个空间副本（载具内部空间）才能邀请角色");
      const roleId = str(params?.roleId);
      const c = (s.npcCards || []).find((x) => String(x.id) === roleId || String(x.name) === roleId);
      if (!c) return okResp("角色不存在");
      const player = s.entities.find((e) => e.side === "player");
      const doc = await generateSpaceInviteAI(context, {
        roleName: String(c.name || roleId),
        traits: str((c as any).traits || (c as any).personality, ""),
        spaceTitle: String(dc.title || "某处"),
        spaceDesc: str((dc.spec as any)?.desc, ""),
        playerName: String(player?.name || "玩家"),
      });
      if (!doc.agree) {
        pushEvent(s, `${c.name} 婉拒了邀请：${doc.reply}`);
        return { code: 0, message: "ok", state: s, response: `${c.name} 婉拒：「${doc.reply}」` };
      }
      // 答应 → 临时实体进副本（离场即销毁：带 dungeonKey，离开副本时随副本实体一起清）
      const ent = makeEntity({
        id: `spaceguest_${roleId}_${Date.now().toString(36)}`,
        name: String(c.name || roleId),
        hp: Math.max(1, Math.round(num(c.hp, 100))),
        level: Math.max(1, Math.round(num(c.level, 1))),
      }, "spectator", player ? player.x + 1.5 : 0, player ? player.y : 0, s.entities.length) as any;
      ent.maxHp = ent.hp;
      ent.mapName = s.levelName || "";
      ent.dungeonKey = String(dc.key);
      ent.isLocal = true;
      // ★ 2026-12-29 修「邀请也出现问题」：**场上已有该角色的实体（玩家召唤进来的
      //   ally，或上一位客人）→ 复用它，不再生成第二份**。
      //   用户实测：副本里召唤孙茜茜（sys_party 生成 ally npc_3）→ 再邀请 →
      //   又生成 spaceguest → **同一角色两份实体并存**（一个跟随交互、一个站桩，
      //   用户看到「两个孙茜茜」）。
      //   复用语义：应答台词 / 好感度 / 客人台词记录照走；实体就用场上那份
      //   （她在副本里 = 已经「接受邀请进场」，无需再落一个客人）。
      {
        const _rid = String(c.id || roleId);
        const _exist = s.entities.find((x: any) => x.alive !== false
          && (String(x.id) === _rid
            || String((x as any).originRoleId || "") === _rid
            || String((x as any).name || "") === String(c.name || "")));
        if (_exist) {
          // 好感度 + 台词记录照走（实体复用，不落新客人）
          const aff2 = await changeAffinity(context, s, _rid, 5, "接受空间邀请");
          pushEvent(s, `${c.name} 接受了邀请：${doc.reply}（好感度 ${aff2.value}·${aff2.tier}${aff2.tierChanged ? " ↑" : ""}）`);
          const _lines2: Record<string, any[]> = ((s as any).dungeonGuestLines && typeof (s as any).dungeonGuestLines === "object")
            ? (s as any).dungeonGuestLines
            : ((s as any).dungeonGuestLines = {});
          const _lk2 = String(dc.key || "");
          const _arr2 = Array.isArray(_lines2[_lk2]) ? _lines2[_lk2] : (_lines2[_lk2] = []);
          _arr2.push({ who: String(c.name || roleId), roleId: _rid, text: String(doc.reply || "").slice(0, 120), at: Date.now() });
          if (_arr2.length > 8) _arr2.splice(0, _arr2.length - 8);
          return { code: 0, message: "ok", state: s, response: `${c.name}：「${doc.reply}」（好感度 ${aff2.value}·${aff2.tier}${aff2.tierChanged ? "，关系提升！" : ""}）` };
        }
      }
      // ★ 2026-12-17：记下来源角色 id —— 托管名单按**角色 id** 匹配，
      //   临时实体 id 是 spaceguest_<roleId>_<ts> → 不记的话被邀请的角色永远不被 AI 托管。
      (ent as any).originRoleId = String(c.id || roleId);
      // ★ 2026-12-21 修「同一角色残留多个客人实体 → AI 托管驱动了旧的那个」：
      //   刷新/复原会重新落地客人 → 同一 originRoleId 出现多个 spaceguest_* →
      //   前端按 originRoleId 找「第一个」→ 托管开在旧实体上 → 当前客人站着不动。
      //   修法：**同一个角色只保留最新一个客人实体**（旧的清掉）。
      for (let i = s.entities.length - 1; i >= 0; i--) {
        const old = s.entities[i] as any;
        if (String(old?.originRoleId || "") === String(c.id || roleId) && String(old?.id || "") !== String(ent.id)) {
          s.entities.splice(i, 1);
        }
      }
      s.entities.push(ent);
      applySpriteBindToEntities(s, ent.originRoleId);
      // ★ 2026-12-21：客人名单存进副本上下文 → 玩家在副本里刷新页面后，
      //   宿主的 start 能把这个旁观者实体复原出来（否则客人凭空消失，AI 托管也没人可驱）。
      {
        const _gl: any[] = Array.isArray((dc as any).guests) ? (dc as any).guests : ((dc as any).guests = []);
        const _gid = String(c.id || roleId);
        if (!_gl.some((g: any) => String(g?.roleId || "") === _gid)) {
          _gl.push({
            roleId: _gid,
            name: String(c.name || roleId),
            hp: Math.max(1, Math.round(num(c.hp, 100))),
            level: Math.max(1, Math.round(num(c.level, 1))),
          });
        }
      }
      // 好感度 +5（答应邀请本身就是一个互动）
      const aff = await changeAffinity(context, s, String(c.id || roleId), 5, "接受空间邀请");
      pushEvent(s, `${c.name} 接受了邀请：${doc.reply}（好感度 ${aff.value}·${aff.tier}${aff.tierChanged ? " ↑" : ""}）`);
      // ★ 2026-12-18：把客人的应答记进副本 → 前端进副本时让**角色自己开口**（主动搭话）
      const _lines: Record<string, any[]> = ((s as any).dungeonGuestLines && typeof (s as any).dungeonGuestLines === "object")
        ? (s as any).dungeonGuestLines
        : ((s as any).dungeonGuestLines = {});
      const _lk = String(dc.key || "");
      const _arr = Array.isArray(_lines[_lk]) ? _lines[_lk] : (_lines[_lk] = []);
      _arr.push({ who: String(c.name || roleId), roleId: String(c.id || roleId), text: String(doc.reply || "").slice(0, 120), at: Date.now() });
      if (_arr.length > 8) _arr.splice(0, _arr.length - 8);
      return { code: 0, message: "ok", state: s, response: `${c.name}：「${doc.reply}」（好感度 ${aff.value}·${aff.tier}${aff.tierChanged ? "，关系提升！" : ""}）` };
    }

    case "sys_dungeon_reattach": {
      // ★ 2026-12-21 修「刷新后副本状态错乱」的前端对接动作：
      //   玩家在副本里刷新页面 → 宿主的 start 已把 levelName 复原成副本关卡，
      //   但副本实体（dungeon_*）与被邀请的客人（spaceguest_*）在 start 的
      //   s.entities=[] 里被清空了；**旧存档的副本上下文里又没有 spawns/guests**
      //   （那是本次修复后才加的字段）→ 副本会变成空房、客人凭空消失。
      //   这里由前端把副本储存位里的存档（spawns/spec/客人名单）带回来，
      //   宿主负责重新落地实体 + 客人 + 落点 + 下发传送。
      const dc = (s as any).dungeonContext as any;
      if (!dc) return okResp("当前不在副本里，无需复原");
      const key = str(params?.key) || str(dc.key);
      const levelName = str(params?.levelName) || str(dc.levelName) || key;
      // ★ 2026-12-21 修「客人名单被前端空名单覆盖」：
      //   前端复原时带回来的 guests/spawns 可能是**空数组**（前端那份副本档没存客人，
      //   或读档时 guests 缺失）→ 直接覆盖会把宿主上下文里的客人名单清空 →
      //   之后 start 复原时无客可落 → AI 托管客人凭空消失（托管名单里还留着该角色）。
      //   修法：**按 roleId / id 做并集合并**，宿主已有的名单不丢；前端带的是新增才补。
      const _oldGuests = Array.isArray(dc.guests) ? (dc.guests as any[]) : [];
      const _newGuests = Array.isArray(params?.guests) ? (params.guests as any[]) : [];
      const guests: any[] = _oldGuests.slice();
      for (const g of _newGuests) {
        const gid = str((g as any)?.roleId || (g as any)?.id || "");
        if (!gid) continue;
        if (!guests.some((x: any) => str(x?.roleId || x?.id || "") === gid)) guests.push(g);
      }
      const _oldSpawns = Array.isArray(dc.spawns) ? (dc.spawns as any[]) : [];
      const _newSpawns = Array.isArray(params?.spawns) ? (params.spawns as any[]) : [];
      const spawns: any[] = _oldSpawns.length ? _oldSpawns.slice() : _newSpawns.slice();
      if (params?.spec && typeof params.spec === "object") dc.spec = { ...(dc.spec || {}), ...(params.spec as any) };
      dc.key = key;
      dc.levelName = levelName;
      dc.spawns = spawns;
      dc.guests = guests;
      // 重新落地副本实体（同 key 的旧实体先清）
      clearDungeonEntities(s, key);
      spawnDungeonEntities(s, key, spawns);
      // ★ 2026-12-30：诡异实体（_w_：boss/野怪/NPC）不在 spawns 里 → 按 spec.weird 再落一遍。
      //   这个动作在**每次进入副本**时都会被前端发一次（watch(dungeonContext.key) 误判成
      //   刷新恢复）——不补这一句，进副本瞬间放下的 boss/野怪就被上面的 clearDungeonEntities 清空。
      relandDungeonWeirdEntities(s, key, dc.spec);
      // 客人（被邀请进空间副本的旁观者）
      const player0 = s.entities.find((e) => e.side === "player");
      for (const g of guests) {
        const gid = str((g as any)?.roleId || "");
        if (!gid) continue;
        if (s.entities.some((e: any) => String((e as any).originRoleId || "") === gid)) continue;
        const gc = (s.npcCards || []).find((c: any) => String(c.id) === gid);
        const gent = makeEntity({
          id: `spaceguest_${gid}_${Date.now().toString(36)}`,
          name: String((g as any)?.name || gc?.name || gid),
          hp: Math.max(1, Math.round(num((g as any)?.hp, num(gc?.hp, 100)) || 100)),
          level: Math.max(1, Math.round(num((g as any)?.level, num(gc?.level, 1)) || 1)),
        }, "spectator", player0 ? player0.x + 1.5 : 0, player0 ? player0.y : 0, s.entities.length) as any;
        gent.maxHp = gent.hp;
        gent.mapName = levelName;
        gent.dungeonKey = key;
        gent.isLocal = true;
        (gent as any).originRoleId = gid;
        // ★ 2026-12-29：客人实体形象跟**来源角色**的绑定走（落地时就贴，不等下一次 apply）
        s.entities.push(gent);
        applySpriteBindToEntities(s, gid);
      }
      // 关卡与落点归位（副本入口）
      const dent = ((dc.spec as any)?.entrance || {}) as Record<string, any>;
      const dme = s.entities.find((e) => e.side === "player");
      if (dme) {
        dme.x = num(dent.x, num(dme.x, 0));
        dme.y = num(dent.y, num(dme.y, 0));
        dme.vx = 0;
        dme.vy = 0;
        (dme as any).mapName = levelName;
      }
      s.levelName = levelName;
      (s as any)._levelAt = levelName;
      (s as any)._travelPending = false;
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      issueTeleport(s, {
        mapName: levelName,
        x: dme ? num(dme.x, 0) : 0,
        y: dme ? num(dme.y, 0) : 0,
        name: str(dc.title) || levelName,
        rev: s.sysRevision,
      });
      pushEvent(s, `已回到副本「${str(dc.title) || levelName}」`);
      void persistSys(context, s).catch(() => {});
      return okResp(`已回到副本「${str(dc.title) || levelName}」`);
    }

    case "sys_guest_talk": {
      // ★ 2026-12-18：与被邀请进空间副本的故事角色**交谈** → 角色回一句话（LLM）+ 好感度 +
      //   前端用气泡显示这句话。
      const dc = (s as any).dungeonContext as any;
      if (!dc || dc.kind !== "space") return okResp("只能在空间副本里和客人交谈");
      const roleId = str(params?.roleId);
      if (!roleId) return okResp("缺少 roleId");
      const card = (s.npcCards || []).find((c: any) => String(c.id) === roleId || String(c.name) === roleId);
      // ★ 场上那个客人实体（originRoleId 匹配）
      const guest = (s.entities || []).find((e: any) => String(e?.originRoleId || "") === roleId)
        || (s.entities || []).find((e: any) => String(e?.id || "") === roleId);
      const who = String(card?.name || guest?.name || "对方");
      const line = await dungeonTalkAI(context, {
        place: String(dc.title || "这里"),
        point: who,
        desc: `你在和${who}搭话`,
        player: String(playerEntity(s)?.name || "玩家"),
        script: "",
      });
      // ★ 好感度 +（对话是增进关系的互动）
      const _delta = Math.max(1, Math.round(num(params?.delta, 3)));
      const aff = await changeAffinity(context, s, roleId, _delta, "和角色交谈");
      pushEvent(s, `${who}：「${line}」（好感度 ${aff.value}·${aff.tier}${aff.tierChanged ? " ↑" : ""}）`);
      return { code: 0, message: "ok", state: s, response: JSON.stringify({ line, aff }) };
    }

    case "sys_affinity_change": {
      // ★ 好感度变动（M4）：空间副本内的互动点触发。
      //   【已定】先写插件自己的 convoy_affinity 存储；M5 之前不写宿主角色卡。
      const roleId = str(params?.roleId);
      if (!roleId) return okResp("缺少 roleId");
      const delta = Math.round(num(params?.delta, 0));
      if (!delta) return okResp("delta 为 0");
      const reason = str(params?.reason, "互动");
      const aff = await changeAffinity(context, s, roleId, delta, reason);
      const c = (s.npcCards || []).find((x) => String(x.id) === roleId);
      if (c) pushEvent(s, `${c.name} 好感度 ${delta > 0 ? "+" : ""}${delta}（${aff.value}·${aff.tier}${aff.tierChanged ? " ↑" : ""}）`);
      return { code: 0, message: "ok", state: s, response: `好感度 ${delta > 0 ? "+" : ""}${delta} → ${aff.value}（${aff.tier}${aff.tierChanged ? "，关系提升！" : ""}）` };
    }

    case "sys_affinity_query": {
      // 好感度查询（面板展示用）
      const table = await loadAffinity(context);
      return { code: 0, message: "ok", state: s, response: JSON.stringify(table) };
    }

    /* ──────────────────────────────────────────────────────────
       ★ 副本进入 / 退出（2026-12-14 副本设计.详细.md M1a）
       ──────────────────────────────────────────────────────────
       副本的**地图与档案**由前端储存位持有（convoyDungeon.ts，与路段储存位同构）；
       宿主这一侧只管**世界状态**：回程锚点、实体、传送指令。

       设计口径（已拍板）：
         · 队友**不跟随** → 进副本前把组队角色 park 到原图，切图时不会被带进来；
           退出副本切回原图时 handleLevelChange 会自动把 parked 角色放回原坐标。
         · 载具**不限制**（可开进副本）→ 切图前快照载具实体，切图后重新落地；
           退出副本时落回 returnPoint.vehicles 记的原坐标。
         · 副本内自己的敌怪 / NPC 由前端把 spawns 清单传进来，宿主负责落地成实体。
    */
    case "sys_dungeon_enter": {
      const key = str(params?.key);
      const levelName = str(params?.levelName) || key;
      if (!key || !levelName) return okResp("无法进入：请求缺少副本标识（key/levelName 为空）");
      // ★ 防嵌套：已经在副本里就别再进（玩家自己是否在副本里，见设计文档 §6.5 第 4 条）
      if ((s as any).dungeonContext) return okResp("已经在副本里了，先离开当前副本");

      const spec = (params?.spec || {}) as Record<string, any>;
      const spawns = Array.isArray(params?.spawns) ? (params.spawns as any[]) : [];
      const player = s.entities.find((e) => e.side === "player");
      const fromLevel = s.levelName || "";

      // ① 回程锚点（退出副本时按它回原坐标）
      //    ★ 前端带的实时位姿优先（2026-12-15）：宿主玩家实体坐标可能滞后
      //      （hidden/弱网下位姿上报停 → 停在上一张图的坐标），会把回程点记错。
      const _fx = Number(params?.fromX);
      const _fy = Number(params?.fromY);
      const vehicles = snapshotVehicles(s);
      const returnPoint = {
        fromLevel,
        fromX: Number.isFinite(_fx) ? _fx : num(player?.x, 0),
        fromY: Number.isFinite(_fy) ? _fy : num(player?.y, 0),
        vehicles: vehicles.map((v: any) => ({ id: str(v.id), x: num(v.x, 0), y: num(v.y, 0) })),
        segKey: segKeyOfLevel(fromLevel),
        enteredAt: Date.now(),
      };

      // ② 队友不跟随 → 把组队角色**从实体表摘出来**停到原图。
      //    ★ 不能靠 mapName 或先 parkRole：handleLevelChange 的 party 分支是「无条件跟随」
      //      （`(e2).mapName = lv; stay.push(e2)`），且它开头的 dedupeRoles 会把
      //      「实体表里已有」的 parked 副本直接丢掉 → 两种写法都会让队友被带进副本。
      //    所以这里自己摘：移出 entities、塞进 parked[fromLevel]，
      //    退出副本切回原图时 handleLevelChange 会自动把它放回原坐标。
      const partyIds = (s.partyIds || []).map(String);
      const parkedAny = s as any;
      if (!parkedAny.parked || typeof parkedAny.parked !== "object") parkedAny.parked = {};
      for (const pid of partyIds) {
        const idx = s.entities.findIndex((x) => String(x.id) === pid);
        if (idx < 0) continue;
        const e: any = s.entities[idx];
        s.entities.splice(idx, 1);
        e.mapName = fromLevel;
        if (!Array.isArray(parkedAny.parked[fromLevel])) parkedAny.parked[fromLevel] = [];
        parkedAny.parked[fromLevel].push(e);
      }

      // ②b 敌方实体一律挡在副本外（2026-12-15 用户实测：进咖啡厅被野怪杀死）。
      //    handleLevelChange 只丢「本地怪」（mapmob_/localmob_/zone_/pfresh_ 前缀），
      //    其它 side=enemy 的实体（敌对故事角色 / 旧版 mob_ 怪 / 一切非常规前缀）
      //    会原样 stay 跟进副本 → 休闲场所里出现能杀玩家的怪。
      //    这里把它们也摘出塞进 parked[fromLevel]：退出副本切回原路段时
      //    handleLevelChange 的 parked 回填会原样放回（怪还在原来的野区）。
      for (let i = s.entities.length - 1; i >= 0; i--) {
        const e: any = s.entities[i];
        if (String(e?.side) !== "enemy") continue;
        s.entities.splice(i, 1);
        e.mapName = fromLevel;
        if (!Array.isArray(parkedAny.parked[fromLevel])) parkedAny.parked[fromLevel] = [];
        parkedAny.parked[fromLevel].push(e);
      }

      // ③ 切到副本关卡（照搬 sys_travel 的三件套：levelName / _levelAt / _travelPending）
      s.levelName = levelName;
      (s as any)._levelAt = levelName;
      (s as any)._travelPending = true;
      handleLevelChange(s, false);

      // ④ 载具随行（宿主权威实体：切图会清 → 这里重新落地）
      restoreVehicles(s, vehicles, levelName);

      // ⑤ 副本内容落地（敌人 / NPC）
      const spawned = spawnDungeonEntities(s, key, spawns);

      // ⑥ 入口落点：副本 spec 的 entrance 优先，否则 (0,0)
      const ent = (params?.entrance || spec.entrance || {}) as Record<string, any>;
      const ex = num(ent.x, 0);
      const ey = num(ent.y, 0);
      if (player) {
        player.x = ex;
        player.y = ey;
        player.vx = 0;
        player.vy = 0;
      }

      // ⑦ 记录副本上下文 + 下发落点（前端 watch state.teleportTarget → switchLevel）
      (s as any).dungeonContext = {
        key,
        // ★ 2026-12-21：关卡名与 spawns 一并存档 —— 玩家在副本里刷新页面时，
        //   宿主要靠它们把副本实体与关卡复原（否则副本变空房、levelName 被前端覆盖成路段）。
        levelName,
        spawns,
        kind: str(params?.kind) || str(spec.kind) || "story",
        title: str(params?.title) || str(spec.title) || key,
        spec,
        enteredAt: Date.now(),
        returnPoint,
        // ★ 被邀请进空间副本的客人名单（刷新后复原旁观者实体）
        guests: Array.isArray((s as any).dungeonContext?.guests) ? (s as any).dungeonContext.guests : [],
      };
      // ★ 物件形象保活：dungeonContext 落地之后才能按 spec.interact 反查（每拍 tick 还会再补）
      reattachDungeonPropSprites(s);
      // ★ 副本进度（清怪 / 开箱）：退出时按 objectives 判定并结算奖励
      (s as any).dungeonProgress = { kills: 0, chests: 0 };
      // ★ 诡异副本的规则（缺口①）：设计单里的 rules 灌进 state.dungeonRules，
      //   触发即失败（checkDungeonRule → failDungeon → 送回原路段）。
      // ★ 2026-12-15：诡异副本（type=weird）若没给 rules → 顶上默认规则集。
      //   否则玩家看不到忌讳、永远不会失败，诡异副本退化成普通任务副本。
      const _isWeird = String((spec as any)?.type || (spec as any)?.subtype || "") === "weird";
      // ★★★ 诡异内核（2026-12-15）：先把 spec.weird 归一化（设定/真相/boss/怪/NPC/结局）
      const _weirdRaw = dungeonWeirdOf(spec);
      const _weird = _weirdRaw ? normalizeDungeonWeird(_weirdRaw, num((spec as any)?.dangerLv, 2)) : null;
      (s as any).dungeonWeird = _weird;
      // ★ 诡异副本的实体（boss / 野怪 / NPC）统一由 spec.weird 落地（预制与 AI 两条路同一套）
      if (_weird) spawnDungeonWeirdEntities(s, key, _weird, spec);
      reattachDungeonWeirdSprites(s);
      // ★ 规则编译 → buildDungeonStateRules（与 sys_dungeon_apply_edit 共用同一套：
      //   来源优先级 / 载体校验 / 字段归一化只写一遍）
      const _builtRules = buildDungeonStateRules(spec, _weird, _isWeird);
      (s as any).dungeonRules = _builtRules.rules;
      for (const d of _builtRules.dropped) pushEvent(s, `（这条规矩在这里没有载体，已失效：${d}）`);
      // ★ 诡异副本上下文：真相碎片 / 选择 / boss 阶段 / 击杀 / 交互计数
      (s as any).dungeonTruths = (_weird?.truths || []).map((t: any) => ({ id: t.id, name: t.name, desc: t.desc, got: false }));
      (s as any).dungeonChoice = "";
      (s as any).dungeonBossPhase = 1;
      (s as any).dungeonBossWake = 0;
      (s as any).dungeonBossKilled = false;
      (s as any).dungeonInteracts = 0;
      (s as any).dungeonResult = null;
      (s as any).dungeonViolations = [];
      (s as any)._dungeonBackDist = 0;
      (s as any)._dungeonLastPos = null;
      // ★ 待补②：explore 目标的中途检查点（at 一点 / zone 一片）→ 玩家靠近才算完成
      // ★ 2026-12-15：坐标归一化（图块 → 世界），否则目标落在地图外 → 摸不到 → 奖励永不发
      const _objs = Array.isArray((spec as any)?.objectives) ? ((spec as any).objectives as any[]) : [];
      // ★ 诡异副本兜底：至少一条 explore 目标（诡异副本的目标不是清怪，是「摸清规矩」活着出去）
      const _objsUse = (_objs.some((o: any) => String(o?.type) === "explore")
        ? _objs
        : (_isWeird ? [{ type: "explore", count: 1, desc: "摸清这里的规矩" }] : _objs));
      (s as any).dungeonExploreTargets = _objsUse
        .filter((o: any) => String(o?.type) === "explore")
        .slice(0, 3)
        .map((o: any, i: number) => {
          const at0 = (o as any)?.at && typeof (o as any).at === "object" ? (o as any).at : null;
          const zn = (o as any)?.zone && typeof (o as any).zone === "object" ? (o as any).zone : null;
          const atW = at0 ? dungeonToWorld(spec, num(at0.x, 0), num(at0.y, 0)) : null;
          const znW = zn ? dungeonToWorld(spec, num(zn.x, 0), num(zn.y, 0)) : null;
          return {
            id: str(o?.id) || `exp_${i}`,
            desc: str(o?.desc).slice(0, 20) || "摸清这里",
            need: Math.max(1, Math.round(num(o?.count, 1))),
            // ★ 2026-12-21：显式关联的互动点名（没有 at/zone 的 explore 目标靠它/描述词在交互时推进）
            interact: str(o?.interact).slice(0, 24),
            at: atW ? { x: atW.x, y: atW.y, r: Math.max(1, num(at0!.r, 3)) } : null,
            zone: znW ? { x: znW.x, y: znW.y, r: Math.max(1, num(zn!.r, 5)) } : null,
            got: 0,
          };
        });
      // ★ 待补③：限时规则的起算时刻（秒）
      (s as any)._dungeonEnteredAt = Date.now();
      // ★ 天气机制（v0.7.0）：按副本天气/时段算攻防修正（只对副本内生效）
      (s as any).dungeonWeather = dungeonWeatherMods(
        str((spec as any)?.weather) || "阴",
        str((spec as any)?.time) || "黄昏",
      );
      // ★ 物件状态（v0.7.0）：交互点带 init_state 的灌初始状态（如「吊灯」= off）
      const _ps: Record<string, string> = {};
      for (const it of (Array.isArray((spec as any)?.interact) ? ((spec as any).interact as any[]) : [])) {
        const nm = str(it?.kind).slice(0, 24);
        const st0 = str(it?.init_state);
        if (nm && st0) _ps[nm] = st0;
      }
      (s as any).dungeonPointStates = { [key]: _ps };
      // ★ 待补④：剧情触发器进度（按 seq 顺序推进）
      (s as any).dungeonStoryStep = 0;
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      issueTeleport(s, {
        mapName: levelName,
        x: ex,
        y: ey,
        name: str(params?.title) || str(spec.title) || levelName,
        rev: s.sysRevision,
      });
      // ★ 2026-12-21：记录本次切图的目标 + 上次签发时刻 —— 帧 tick 发现前端迟迟没上报
      //   目标关卡名（teleportTarget 被消费但没切图 / 被丢弃）时按需重发（见 tick 里的看门狗）
      (s as any)._travelNeed = {
        mapName: levelName, x: ex, y: ey,
        name: str(params?.title) || str(spec.title) || levelName,
        lastIssueAt: Date.now(),
      };
      pushEvent(s, `进入副本「${str(params?.title) || str(spec.title) || key}」`);
      void persistSys(context, s).catch(() => {});   // ★ 落库移出临界区
      return okResp(`已进入「${str(params?.title) || str(spec.title) || key}」`);
    }

    case "sys_dungeon_dice": {
      // ★ AI 骰子（2026-12-16 用户要求）：表单内容由 agent 生成（不再固定本地素材池）。
      //   失败 throw 带原因 → 前端 toast「AI 骰子失败（欠费/报错）」后走本地骰兜底。
      const kind = str(params?.kind) || "story";
      const subtype = str(params?.subtype) || "quest";
      const dangerLv = Math.max(1, Math.min(3, Math.round(num(params?.dangerLv, 1))));
      const run = context?.tsApi?.agent?.run;
      if (!run) throw new Error("宿主没有 agent 通道");
      const hint = str(params?.prompt).slice(0, 200);
      const userPrompt = [
        `【副本类型】${kind === "space" ? "空间副本" : "剧情副本"}｜子类型：${subtype}`,
        `【强度】${dangerLv}（1 安全 / 2 普通 / 3 高危）`,
        // ★ 玩家已填的提示词（2026-12-16）：有则整份表单围绕它（名字/背景/物件/事件/诡异来源一致）
        hint ? `【玩家提示词】${hint}\n——这是玩家定的核心创意：title / desc / props / events / weirdOrigin 都要与它一致，不要另起炉灶。` : "",
        `请直接输出一份副本表单 JSON（不要多余解释）。`,
      ].filter(Boolean).join("\n\n");
      let r: any = null;
      let lastErr = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        r = await withTimeout(
          run(DUNGEON_AGENT, {
            systemPrompt: PROMPT_CONVOY_DUNGEON_DICE,
            userPrompt: attempt > 0 ? `${userPrompt}\n\n【重要】上一次输出不是合法 JSON，请只输出一个 JSON 对象，不要任何解释或围栏。` : userPrompt,
            channel: "text",
            timeoutMs: 30000, reasoningEffort: "none",
          } as any),
          30000,
          "AI 骰子超时（>30s）",
        );
        if (r && r.ok !== false) break;
        lastErr = String((r as any)?.error || "未知原因").slice(0, 80);
      }
      if (!r || r.ok === false) {
        throw new Error(`agent 调用失败（${lastErr}）`);
      }
      const out: any = r?.output ?? {};
      let raw = "";
      if (out && typeof out === "object") raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
      else if (typeof out === "string") raw = out;
      const parsed = extractJson(raw);
      if (!parsed.doc) throw new Error(`AI 骰子返回的不是合法 JSON（开头：${parsed.head}）`);
      const form: any = parsed.doc;
      if (!form || !str(form.title)) throw new Error("AI 骰子表单缺 title");
      // 归一化（防 AI 越界）
      form.title = str(form.title).slice(0, 16);
      form.desc = str(form.desc).slice(0, 120);
      form.props = str(form.props).slice(0, 160);
      form.events = str(form.events).slice(0, 160);
      form.prompt = str(form.prompt).slice(0, 200);   // ★ AI 骰子也出提示词（没有就 AI 填充）
      form.weather = str(form.weather) || "阴";
      form.time = str(form.time) || "黄昏";
      form.risk = str(form.risk) === "danger" ? "danger" : "safe";
      form.dangerLv = Math.max(1, Math.min(3, Math.round(num(form.dangerLv, dangerLv))));
      // ★ 背景图视角类型（2026-12-22）：AI 骰子按场景挑一个；越界值 → 回退默认鸟瞰图
      //   （合法值与 vue/src/convoy/dungeonTypes.ts 的 DUNGEON_VIEW_TYPES 对齐）
      const _VIEW_IDS = ["bird_eye_view", "high_angle_overhead", "top_down", "plan_view", "isometric", "eye_level", "low_angle"];
      form.viewType = _VIEW_IDS.includes(str(form.viewType)) ? str(form.viewType) : "bird_eye_view";
      if (subtype === "weird") {
        form.weirdOrigin = str(form.weirdOrigin).slice(0, 80);
        form.weirdHeart = str(form.weirdHeart).slice(0, 60);
        form.weirdTruthCount = Math.max(1, Math.min(4, Math.round(num(form.weirdTruthCount, 3))));
        form.weirdRuleCount = Math.max(3, Math.min(6, Math.round(num(form.weirdRuleCount, 4))));
        form.weirdHasBoss = form.weirdHasBoss === true;
        form.weirdMobCount = Math.max(0, Math.min(5, Math.round(num(form.weirdMobCount, 2))));
        form.weirdNpcCount = Math.max(0, Math.min(3, Math.round(num(form.weirdNpcCount, 1))));
        form.weirdSurviveSec = Math.max(30, Math.min(300, Math.round(num(form.weirdSurviveSec, 60))));
      }
      return { code: 0, message: "ok", state: s, response: JSON.stringify(form) };
    }

    case "sys_dungeon_generate": {
      // ★ 副本设计 agent（2026-12-14 副本设计.详细.md §2.2）：
      //   agent 只出**设计单**（房间规格 / 敌人 / 宝箱 / 目标 / 奖励），
      //   前端编译器（dungeonCompose.ts）再把它编译成 Tiled 地图。
      //   本 action 走两段式（ASYNC_ACTION_NAMES）→ 受理毫秒级，结论通过
      //   pendingOps[opId].response（JSON 字符串）回推，前端 awaitOpResult 取。
      const key = str(params?.key);
      if (!key) return okResp("缺少副本 key");
      const brief = {
        title: str(params?.title).slice(0, 20) || "无名副本",
        kind: str(params?.kind) || "story",
        type: str(params?.type) || "quest",
        theme: str(params?.theme).slice(0, 16) || "cellar",
        desc: str(params?.desc).slice(0, 200),
        // ★ 玩家指定的「里面有什么物件 / 有什么事件」——直接写进提示词，agent 照此布置
        props: str(params?.props).slice(0, 160),
        events: str(params?.events).slice(0, 160),
        // ★ 副本提示词（2026-12-16）：有则 agent 以它为核心设计
        prompt: str(params?.prompt).slice(0, 200),
        weather: str(params?.weather) || "阴",
        time: str(params?.time) || "黄昏",
        risk: str(params?.risk) || "safe",
        dangerLv: Math.max(1, Math.min(3, Math.round(num(params?.dangerLv, 1)))),
        // ★ 诡异副本的设定（2026-12-15）：来源与心结由玩家/骰子定，agent 照此写 setting
        weirdOrigin: str(params?.weirdOrigin).slice(0, 80),
        weirdHeart: str(params?.weirdHeart).slice(0, 60),
        weirdTruthCount: Math.max(1, Math.min(4, Math.round(num(params?.weirdTruthCount, 3)))),
        weirdRuleCount: Math.max(3, Math.min(6, Math.round(num(params?.weirdRuleCount, 4)))),
        weirdHasBoss: params?.weirdHasBoss === true,
        weirdMobCount: Math.max(0, Math.min(5, Math.round(num(params?.weirdMobCount, 2)))),
        weirdNpcCount: Math.max(0, Math.min(3, Math.round(num(params?.weirdNpcCount, 1)))),
        weirdSurviveSec: Math.max(30, Math.min(300, Math.round(num(params?.weirdSurviveSec, 60)))),
        seed: Math.round(num(params?.seed, 0)) || Math.floor(Math.random() * 1e6),
      };
      const arch = (Array.isArray(params?.arch) ? params.arch : []).map((x: any) => str(x)).filter(Boolean).slice(0, 12);
      const loot = (Array.isArray(params?.loot) ? params.loot : []).map((x: any) => str(x)).filter(Boolean).slice(0, 12);
      // ★ 重放：同一个 key 生成过就落盘复用（刷新不变样，也不重复花 LLM 钱）
      try {
        const saved: any = await context?.tsApi?.pluginData?.get?.(`convoy_dungeon_design:${key}`);
        if (saved && saved.design && validateDungeonDesign(saved.design, arch, loot, str(brief?.type))) {
          return { code: 0, message: "ok", state: s, response: JSON.stringify(saved.design) };
        }
      } catch { /* 读失败 → 重新生成 */ }
      // ★ 2026-12-16：失败 throw 带原因 → 两段式包装器写 pendingOps.failed+error
      //   → 前端 toast 原因后再走兜底拼装（不再静默吞「欠费/报错」）。
      let design: any = null;
      let lastErr = "";
      // ★ 重试一次（2026-12-17）：模型偶发输出非 JSON（带废话/截断）→ 反馈一次再来
      const retryHint = "上一次输出不是合法 JSON（或被截断）。请**只输出一个 JSON 对象**，不要任何解释、不要 markdown 围栏、所有字段写完整。";
      // ★ 2026-12-21：设计单可能合法但没给 interact（实测空 interact → 场景里没有店员/顾客/吧台，
      //   只剩一个「宝箱1」）→ 反馈一次让模型补全（最多 3 次尝试）
      const emptyInteractHint = "上一次输出的 interact 是空数组。请补上 brief.prompt 里玩家点名的每个对象对应的 interact 互动点：会说话的角色（店员/顾客）= type dialog + say；可拾取的（吧台/饮料/咖啡）= type loot + items[{name,qty}]。";
      let bestDesign: any = null;
      let hint = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const d0 = await generateDungeonDesignAI(context, brief, arch, loot, hint);
          if (d0) {
            bestDesign = d0;
            if (!Array.isArray(d0.interact) || d0.interact.length === 0) {
              lastErr = "设计单缺少 interact 互动点（interact 为空）";
              hint = emptyInteractHint;
              continue;
            }
            // ★ 2026-12-21：玩家提示词里有可拾取/可喝的对象（吧台/咖啡/饮料…）→ 必须有 type=loot 的互动点
            const needLoot = /(吧台|柜台|饮料|咖啡|拾取|买)/.test(str(brief?.prompt))
              && !d0.interact.some((x: any) => String(x?.type) === "loot");
            if (needLoot) {
              lastErr = "设计单缺少 type=loot 的拾取互动点";
              hint = "上一次输出的 interact 里没有 type=loot 的拾取点。玩家提示词里可拾取/可喝的对象的 interact 必须写 type:\"loot\"，并在 items 给出具体物品（如 [{\"name\":\"咖啡\",\"qty\":1}]），不要写 dialog。";
              continue;
            }
            design = d0;
            break;
          }
        } catch (e: any) {
          lastErr = String(e?.message || e).slice(0, 120);
          console.warn(`[convoy] 副本设计单第 ${attempt + 1} 次失败：`, lastErr);
          hint = retryHint;
        }
      }
      if (!design) design = bestDesign;   // 3 次都空 → 用最后一次（行为同旧版）
      if (!design) throw new Error(`AI 设计单失败（${lastErr}）`);
      try {
        await context?.tsApi?.pluginData?.set?.(`convoy_dungeon_design:${key}`, { design, at: Date.now() });
      } catch { /* 落盘失败不影响本次生成 */ }
      return { code: 0, message: "ok", state: s, response: JSON.stringify(design) };
    }

    case "sys_dungeon_generate_proto": {
      // ★ 副本「agent图」模式（2026-12-14）：先生成 16:9 **原型插画**，再由前端切图成图集、
      //   拼成副本地图（复刻路段 V2 的 proto 链路，但走**两段式**：结论一定经 pendingOps 回推，
      //   不用 fire-and-forget + 轮询那套 —— 路段踩过「state 推送时序导致回包永远到不了前端」的坑）。
      //   宿主只管生图 + 外置 pluginData；切片/拼图全在前端（宿主无图像库）。
      const key = str(params?.key);
      if (!key) return okResp("缺少副本 key");
      const brief = {
        title: str(params?.title).slice(0, 20) || "无名副本",
        kind: str(params?.kind) || "story",
        subtype: str(params?.subtype) || "quest",
        theme: str(params?.theme).slice(0, 40),
        desc: str(params?.desc).slice(0, 200),
        props: str(params?.props).slice(0, 160),
        events: str(params?.events).slice(0, 160),
        // ★ 副本提示词（2026-12-16）：生图构图以它为核心
        prompt: str(params?.prompt).slice(0, 200),
        weather: str(params?.weather) || "阴",
        time: str(params?.time) || "黄昏",
        risk: str(params?.risk) || "safe",
        dangerLv: Math.max(1, Math.min(3, Math.round(num(params?.dangerLv, 1)))),
        // ★ 诡异副本：把「诡异来源」也带进生图 prompt（构图要"诡异"）
        weirdOrigin: str(params?.weirdOrigin).slice(0, 80),
      };
      // ★ 背景图视角类型（2026-12-22 副本背景图.设计.md）：前端按 view_type 解析好
      //   描述文本传过来（宿主不持有选项表）；有则用【视角】行替代硬编码的"俯视偏横版"。
      const viewPrompt = str(params?.viewPrompt).slice(0, 120);
      const prompt = [
        `${brief.title}｜${brief.kind === "space" ? "空间副本" : "剧情副本"}｜${brief.subtype}`,
        `场景：${brief.theme || brief.subtype}。${brief.desc}`,
        brief.props ? `里面要有这些物件：${brief.props}。` : "",
        brief.events ? `场景里要有这些事件/痕迹：${brief.events}。` : "",
        // ★ 副本提示词（2026-12-16）：核心创意优先级最高
        (brief as any).prompt ? `【核心提示词】${(brief as any).prompt}` : "",
        `天气${brief.weather}，时段${brief.time}，危险度${brief.risk === "danger" ? "高" : "低"}，强度${brief.dangerLv}。`,
        // ★ 布局口径（2026-12-23）：整幅即房间地面布局，会被逐格切片成副本地图，
        //   与路段卷轴场景区分开；物件位置要和点名的物件对应，中心留可走动空地。
        "【布局】整幅画面是这个房间 / 场地的地面布局，将被逐格切片成副本地图图集；地面、家具、道具、墙面铺满画面，细节密度均匀；画面中心留出一块玩家可走动的空地；点名出现的物件都要落在画面里、位置对应。",
        // ★ 比例口径（2026-12-23）：修「茶杯比人还大 / 人物微缩小人」这类比例失衡
        "【比例】人物与家具、器物保持真实房间比例：人高于桌椅，杯、灯、碗碟、箱子等器物远小于人；不要微缩小人，不要巨型道具；人物只是环境小景，不做特写、不做立绘。",
        // ★ 诡异副本的构图约束（2026-12-15，诡异副本.增强.v2.详细.md §4.5）
        ...(brief.subtype === "weird" ? [
          "",
          // ★ 选了视角类型 → 构图行的机位描述让位给【视角】（避免"俯视偏横版"与"平视/仰视"互相打架）
          viewPrompt
            ? `【构图】${viewPrompt}；画面正中留出一块空地；视线尽头的门/帘作为焦点；`
            : "【构图】俯视偏横版 16:9 概念插画；画面正中留出一块空地；视线尽头的门/帘作为焦点；",
          "大量**重复的同款物件**（一排朝向外的椅子 / 一堆一模一样的纸人 / 同款空碗）；",
          "画面只允许**一个暖光源**（一支烛/一盏灯），其余全部冷青；",
          "至少有**一处不该在那里的东西**（一双朝向玩家的鞋 / 一个空轿子 / 多出来的第三把椅子）。",
          "【禁止】不要现代家具、不要暖黄室内光、不要干净整洁、不要现代标识、不要人物正面特写。",
          "【氛围】末世废土 + 民俗诡异；一切正常，除了那处不该在的东西。",
          brief.weirdOrigin ? `【诡异来源】${brief.weirdOrigin}` : "",
        ].filter(Boolean) : []),
        // ★ 背景图视角（2026-12-22）：独立一行，机位/投影描述以玩家选择为准
        viewPrompt ? `【视角】${viewPrompt}。` : "",
        // ★ 未选视角（老档重生成）→ 维持原措辞，保证旧副本重生成结果不变
        viewPrompt
          ? "末世废土风格，16:9 横向概念插画，用于切成图块地图。"
          : "末世废土风格，16:9 横向概念插画，俯视偏横版的室内/场地场景，用于切成图块地图。",
      ].join("\n");
      // ★ 副本原型图走专属 agent（2026-12-23 与路段拆分）：人设/风格都是室内场所口径，
      //   不再复用路段 side-scroll-postapoc 的公路卷轴提示词。
      const img = await generateProtoImageAI(context, prompt, {
        agentName: DUNGEON_PROTO_IMG_AGENT,
        systemPrompt: PROMPT_CONVOY_DUNGEON_PROTO_IMG,
        style: "2.5d-topdown-pixel",
      });
      if (!img.ok || !img.image) {
        // ★ 2026-12-16：失败 throw 带原因（生图欠费/报错要说清，前端 toast 后回落兜底）
        throw new Error(`原型插画生成失败（${String((img as any)?.error || "未知原因").slice(0, 60)}）`);
      }
      const refKey = `convoy_dungeon_proto_img:${key}`;
      try {
        await context?.tsApi?.pluginData?.set?.(refKey, img.image);
      } catch { /* 外置失败 → 前端拿不到图 → 回落兜底 */ }
      return { code: 0, message: "ok", state: s, response: JSON.stringify({ ref: refKey, key }) };
    }

    case "sys_dungeon_place_discover": {
      // ★ 地点发现（缺口③）：玩家走到某一段时自动「发现」那个地点（营地 / 基地 / 商店…）。
      //   发现列表存 state.dungeonPlaces（宿主权威），副本面板按它过滤（没发现的不显示）。
      const placeId = str(params?.placeId).slice(0, 40);
      if (!placeId) return okResp("缺少 placeId");
      // ★ 待补⑤：解锁条件（宿主侧复核，防止前端绕过）
      const needLevel = Math.round(num(params?.needLevel, 0));
      if (needLevel > 0) {
        const lv = Math.round(num((s.playerCard as any)?.level, 0));
        if (lv < needLevel) return okResp(`等级不够（需要 ${needLevel} 级，你 ${lv} 级）`);
      }
      const needItem = str(params?.needItem).slice(0, 20);
      if (needItem) {
        const bag = ((s.playerCard as any)?.items || []) as any[];
        const has = bag.some((raw: any) => sameName(str(parseItemRaw(raw).name), needItem));
        if (!has) return okResp(`还没有「${needItem}」`);
      }
      const list: string[] = Array.isArray((s as any).dungeonPlaces) ? ((s as any).dungeonPlaces as string[]) : [];
      if (list.includes(placeId)) return okResp(`已发现过「${placeId}」`);
      list.push(placeId);
      (s as any).dungeonPlaces = list;
      const title = str(params?.title).slice(0, 20);
      pushEvent(s, `你发现了${title ? "「" + title + "」" : "一个地方"}`);
      void persistSys(ctxRef(), s).catch(() => {});
      return okResp(`发现了「${title || placeId}」`);
    }

    case "sys_dungeon_apply_edit": {
      // ★ 副本内改内容的原地应用（2026-12-19）：前端改了交互类型 / 物件形象 / 摆放并落档之后，
      //   人**就站在这个副本里**时调用 → 宿主换 spec + 按新 spawns 增删改实体，
      //   不重置进度、不挪玩家（见 applyDungeonEditInPlace）。
      //   人不在副本里 → 什么都不做（下次进入自然读到新档）。
      const dcNow = (s as any).dungeonContext as any;
      const editKey = str(params?.key);
      if (!dcNow) return okResp("当前不在副本里");
      if (str(dcNow.key) !== editKey) return okResp("当前所在副本不是它");
      const editSpec = (params?.spec || {}) as Record<string, any>;
      const editSpawns = Array.isArray(params?.spawns) ? (params.spawns as any[]) : [];
      const r = applyDungeonEditInPlace(s, editKey, editSpec, editSpawns);
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      void persistSys(context, s).catch(() => {});
      return okResp(`已应用到当前副本（更新 ${r.updated} / 新增 ${r.added} / 移除 ${r.removed}）`);
    }

    case "sys_dungeon_interact": {
      // ★ 副本交互点探查（2026-12-14 M1f）：玩家在副本里靠近一个「物件 / 事件」热点，
      //   点「🔍 探查」→ 宿主返回这段描述，并把「线索」按**首次探查**给进背包（同一热点只给一次）。
      //   探查过的热点记在 state.dungeonExplored[副本key] 里，刷新/重进不重复给。
      const dc = (s as any).dungeonContext as any;
      if (!dc) return okResp("当前不在副本里");
      const name = str(params?.name).slice(0, 24);
      if (!name) return okResp("缺少探查目标");
      // ★ 交互动作（缺口②+④）：探查点可以带 action（rest/shop/eat/drink/talk/explore/truth/choice）
      const act = str(params?.action || "explore");
      const dcCtx = (s as any).dungeonContext as any;
      const specAct = findDungeonInteractAction(dcCtx, name);
      let action = specAct || act;
      // ★ 2026-12-18：交互点**类型化** —— dialog（说话/可读）/ loot（拾取）
      const _entry = findDungeonInteractEntry(dcCtx, name);
      // ★ 2026-12-18：条目**已带明确 action**（story/truth/choice/toggle…）→ 不做类型推断
      //   （否则「茶杯」这类剧情点会被关键词判成饮料→拾取，剧情就永远不推进）
      const _actionGiven = !!action && action !== "explore";
      const _ptype = str(params?.type) || str(_entry?.type)
        || (_actionGiven ? "explore" : inferInteractType(name));
      // loot 型走 loot 分支（宝箱式结算）；但明确 action 的条目不动
      if (_ptype === "loot" && !_actionGiven) action = "loot";
      // ★ 诡异规则「别乱动」：只对**普通探查**判定。
      //   ★ 2026-12-15 修正：以前放在动作分支之前 → 任何交互（收集真相 / 剧情 / 开关 / 开箱）
      //     都会触发「别乱动」→ 玩家根本没法收集线索、也没法看剧情（诡异副本直接死锁）。
      // ★ 2026-12-18：对话型（读/看）不算「碰」→ 只对**点名该物件**的 touch 规则生效；
      //   其它交互（翻找/破坏）照旧按泛指 touch 判定。
      if (action === "explore" && checkDungeonRule(s, "touch", `你动了「${name}」`,
        _ptype === "dialog" ? { point: name, readOnly: true } : { point: name })) {
        return okResp("副本失败：违反了这里的规矩");
      }
      // ★ 交互计数（结局 B 档需要「触发交互点 ≥3」）
      (s as any).dungeonInteracts = Math.round(num((s as any).dungeonInteracts, 0)) + 1;
      // ★★ 真相碎片（action=truth）：收集数决定结局档位，也驱动 boss 阶段
      if (action === "truth") {
        const truths = Array.isArray((s as any).dungeonTruths) ? ((s as any).dungeonTruths as any[]) : [];
        const t = truths.find((x: any) => str(x?.name) === name || str(x?.id) === name);
        if (!t) {
          pushEvent(s, `你看了看「${name}」，看不出更多。`);
          return okResp(str(params?.desc) || "这里没什么特别的。");
        }
        // ★ 心结点可能与真相点是**同一个物件**（红衣新娘的「铜镜」既是真相也是心结）
        const _w0 = (s as any).dungeonWeird;
        const _ch0 = _w0?.story?.choice;
        const _isChoice = !!(_ch0 && str(_ch0.point) === name && Array.isArray(_ch0.options) && _ch0.options.length);
        if (t.got) {
          // 已经收过 → 若这就是心结点，回落到三选项；否则只提示看过
          if (_isChoice) {
            if (str((s as any).dungeonChoice)) return okResp(str(_ch0.text) || "你已经回答过了。");
            pushEvent(s, `${str(_ch0.who) || "？？？"}：${str(_ch0.text)}`);
            return okResp("CHOICE:" + JSON.stringify({ who: str(_ch0.who), text: str(_ch0.text), options: _ch0.options }));
          }
          return okResp(`「${t.name}」你已经看过了。${str(t.desc) || ""}`);
        }
        t.got = true;
        (s as any).dungeonBossPhase = dungeonBossPhase(s);
        const peT = playerEntity(s);
        floater(s, "找到真相", peT?.x ?? 0, (peT?.y ?? 0) - 1.6);
        pushEvent(s, `你找到了真相碎片「${t.name}」（${dungeonTruthCount(s)}/${truths.length}）`);
        const pinfo = dungeonBossPhaseInfo(s);
        if (pinfo.desc) pushEvent(s, pinfo.desc);
        void persistSys(context, s).catch(() => {});
        // ★ 心结点与真相点同体 → 一次交互同时给「真相」与「三选项」
        if (_isChoice) {
          const _q = `${str(t.desc) || ""}${str(t.desc) ? "\n" : ""}${str(_ch0.text)}`.trim();
          pushEvent(s, `${str(_ch0.who) || "？？？"}：${str(_ch0.text)}`);
          return okResp("CHOICE:" + JSON.stringify({ who: str(_ch0.who), text: _q, options: _ch0.options }));
        }
        return okResp(`${str(t.desc) || "你看清了这里发生过什么。"}（真相 ${dungeonTruthCount(s)}/${truths.length}）`);
      }
      // ★★ 心结点（action=choice）：宿主回 CHOICE:<json> → 前端渲染三个选项
      if (action === "choice") {
        const w = (s as any).dungeonWeird;
        const ch = w?.story?.choice;
        if (!ch || !Array.isArray(ch.options) || !ch.options.length) {
          return okResp(str(params?.desc) || "她看着你，没有再说话。");
        }
        if (str((s as any).dungeonChoice)) return okResp(str(ch.text) || "你已经回答过了。");
        pushEvent(s, `${str(ch.who) || "？？？"}：${str(ch.text)}`);
        return okResp("CHOICE:" + JSON.stringify({ who: str(ch.who), text: str(ch.text), options: ch.options }));
      }
      if (action === "rest") {
        const pe2 = playerEntity(s);
        if (pe2) {
          pe2.hp = pe2.maxHp;
          pe2.mp = pe2.maxMp ?? 0;
        }
        pushEvent(s, `在「${name}」歇了一会儿`);
        void persistSys(ctxRef(), s).catch(() => {});
        return okResp(`在「${name}」休息了一会儿，体力与状态都恢复了。`);
      }
      if (action === "eat") {
        // 吃一份干粮回 HP（背包里有才吃）
        const ate = consumeOneItem(s, "干粮");
        if (!ate) return okResp("背包里没有干粮，吃不了。");
        const pe3 = playerEntity(s);
        if (pe3) pe3.hp = Math.min(pe3.maxHp, num(pe3.hp, 0) + 40);
        pushEvent(s, `在「${name}」吃了顿干粮`);
        void persistSys(ctxRef(), s).catch(() => {});
        return okResp(`你在「${name}」吃了顿干粮，恢复了些体力。`);
      }
      if (action === "drink") {
        const pe4 = playerEntity(s);
        if (pe4) pe4.mp = pe4.maxMp ?? 0;
        pushEvent(s, `在「${name}」喝了杯热的`);
        void persistSys(ctxRef(), s).catch(() => {});
        return okResp(`你在「${name}」喝了杯热的，状态回来了。`);
      }
      if (action === "toggle") {
        // ★ 物件状态（v0.7.0）：「灯」这类可开关物件 —— 探查点带 init_state 就能开关。
        //   实体形象都不需要（前端只显示状态文字），除非玩家用「AI 实体形象」生成替换。
        const cur = num(((s as any).dungeonPointStates || {})[str(dc.key)]?.[name] === "on" ? 1 : 0, 0);
        const next = cur === 1 ? "off" : "on";
        const ps = ((s as any).dungeonPointStates && typeof (s as any).dungeonPointStates === "object")
          ? (s as any).dungeonPointStates
          : ((s as any).dungeonPointStates = {});
        const bucket = (ps[str(dc.key)] && typeof ps[str(dc.key)] === "object") ? ps[str(dc.key)] : (ps[str(dc.key)] = {});
        bucket[name] = next;
        // ★ state 规则（缺口「别开灯」）：规则可指定某物件的**禁止状态**
        //   （{"forbid":"state","point":"吊灯","value":"on","text":"别开灯"}）→ 切到禁止状态即失败
        const hit = dungeonRules(s).find((r) => String(r.forbid) === "state"
          && str((r as any).point) === name && str((r as any).value) === next);
        if (hit) {
          pushEvent(s, `你打开了「${name}」—— ${str(hit.text)}`);
          floater(s, "违规！", playerEntity(s)?.x ?? 0, (playerEntity(s)?.y ?? 0) - 1.6);
          failDungeon(s, str(hit.text));
          return okResp("副本失败：违反了这里的规矩");
        }
        pushEvent(s, `「${name}」${next === "on" ? "亮了" : "灭了"}`);
        return okResp(next === "on" ? `你点亮了「${name}」。` : `你熄灭了「${name}」。`);
      }
      if (action === "loot") {
        // ★ 2026-12-15：副本开箱（宝箱是探查点，action=loot）——
        //   「别开箱」（forbid=loot）→ 开箱即违规 → 副本失败
        //   「最多只开一个箱子」（forbid=count）→ 超过上限即违规 → 副本失败
        //   正常开箱 → 副本开箱计数 +1（loot 型目标的判定依据）+ 掉一件战利品
        const dcKey = str(dc.key);
        const openedMap: Record<string, boolean> = ((s as any).dungeonOpened && typeof (s as any).dungeonOpened === "object")
          ? (s as any).dungeonOpened
          : ((s as any).dungeonOpened = {});
        if (openedMap[dcKey + "|" + name]) return okResp(`「${name}」已经被翻空了。`);
        if (checkDungeonRule(s, "loot", `你打开了「${name}」`, { point: name })) return okResp("副本失败：违反了这里的规矩");
        const _cRule = dungeonRules(s).find((r) => normalizeRuleForbid(r).forbid === "count");
        const _cLimit = _cRule ? normalizeRuleForbid(_cRule).limit || num(_cRule.limit, 0) : 0;
        if (_cRule && _cLimit > 0 && num((s as any).dungeonProgress?.chests, 0) + 1 > _cLimit) {
          checkDungeonRule(s, "count", `你开了第 ${num((s as any).dungeonProgress?.chests, 0) + 1} 个箱子`);
          return okResp("副本失败：违反了这里的规矩");
        }
        openedMap[dcKey + "|" + name] = true;
        const _dp = ((s as any).dungeonProgress && typeof (s as any).dungeonProgress === "object")
          ? (s as any).dungeonProgress
          : ((s as any).dungeonProgress = { kills: 0, chests: 0 });
        _dp.chests = Math.round(num(_dp.chests, 0)) + 1;
        // ★ 2026-12-18：拾取型按**交互点的物品清单**给（食物/饮料），
        //   没清单才退回旧的随机四选一（宝箱行为一致）。
        const _items: any[] = (() => {
          try {
            const raw = str(params?.items) || str(_entry?.items);
            if (!raw) return [];
            const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
            return Array.isArray(arr) ? arr : [];
          } catch { return []; }
        })();
        let _drop = "";
        let _dropQty = 1;
        if (_items.length) {
          const it0 = _items[0] || {};
          _drop = str(it0?.name).slice(0, 16);
          _dropQty = Math.max(1, Math.round(num(it0?.qty ?? it0?.count, 1)));
          for (let i = 1; i < _items.length; i++) {
            const itx = _items[i] || {};
            const nmx = str(itx?.name).slice(0, 16);
            if (nmx) addBagItemToCard(s, nmx, Math.max(1, Math.round(num(itx?.qty ?? itx?.count, 1))));
          }
        }
        if (!_drop) {
          // 兜底：按类型给食物/饮料类；都不是 → 旧的随机四选一（宝箱行为一致）
          if (/饮|水|瓶|咖啡|茶|汤/.test(name)) { _drop = "矿泉水"; }
          else if (/食|粮|餐|饭|罐|面包|饼干/.test(name)) { _drop = "干粮"; }
          else {
            const _drops = ["生锈的钥匙", "干粮", "荧光石", "废铁零件"];
            _drop = _drops[Math.floor(Math.random() * _drops.length)];
          }
        }
        addBagItemToCard(s, _drop, _dropQty);
        const _peLoot = playerEntity(s);
        const _verb = _ptype === "loot" ? "拾取" : "开箱";
        // ★ 2026-12-18：在场的故事角色看你拿走了东西 → 好感度 **减**（可正可负的互动）
        if (_ptype === "loot") {
          for (const _g of (s.entities || [])) {
            const _oid = String((_g as any)?.originRoleId || "");
            if (!_oid) continue;
            if (String((_g as any)?.side) === "enemy") continue;
            const _ga = await changeAffinity(context, s, _oid, -2, "你拿走了他面前的东西");
            pushEvent(s, `${String(_g.name || "客人")} 看着你把「${name}」拿走（好感度 ${_ga.value}·${_ga.tier}）`);
            break;
          }
        }
        floater(s, `${_verb}：${name}`, _peLoot?.x ?? 0, (_peLoot?.y ?? 0) - 1.5);
        pushEvent(s, `${_verb === "拾取" ? "拾取了" : "打开了"}「${name}」（获得 ${_drop}×${_dropQty}）`);
        // ★ 2026-12-21：拾取型交互 → 推进无坐标的 explore 目标（「拾取一杯咖啡」之类）
        bumpExploreTargetsByInteract(s, name, "loot");
        void persistSys(context, s).catch(() => {});
        return okResp(`你${_verb === "拾取" ? "拾取" : "打开"}了「${name}」（获得 ${_drop}×${_dropQty}）`);
      }
      if (action === "repair") {
        // ★ 待补⑥：修车 —— 车库权威在**前端**（vehicleStore），宿主只发信号，
        //   由前端把骑乘载具的耐久回满（宿主看不到车库数据）。
        const ride0 = (s as any).vehicleRide as { vehicleId?: string } | null;
        if (!ride0 || !ride0.vehicleId) return okResp("现在没有开着车，修不了。");
        pushEvent(s, `你在「${name}」把车修了一遍`);
        return okResp(`REPAIR:${ride0.vehicleId}`);
      }
      if (action === "store") {
        // ★ 待补⑥：存物 → 前端打开纳戒（背包↔载具货舱那条链是 sys_vehicle_cargo）
        pushEvent(s, `你在「${name}」整理了一下物资`);
        return okResp("STORE_OPEN");
      }
      if (action === "shop") {
        // ★ 买卖：宿主不代劳，直接告诉前端开商城（商城买卖走 sys_shop_buy/sell，金币在角色卡）
        pushEvent(s, `在「${name}」翻了翻货架`);
        return okResp(`SHOP_OPEN:${name}`);
      }
      if (action === "talk" || action === "story") {
        // ★ 待补④：剧情触发器按 seq 顺序推进 —— 未轮到的点点了也不触发（先来后到）
        const step = Math.round(num(params?.seq, 0));
        const curStep = Math.round(num((s as any).dungeonStoryStep, 0));
        if (action === "story" && step > curStep) {
          return okResp(`这段剧情还没轮到（先触发第 ${curStep + 1} 段）。`);
        }
        // ★★ 2026-12-15：诡异副本的剧情**优先用设计单里写好的台词**（weird.story.beats），
        //   匹配上就直接回，不去调 AI —— 预制副本必须**离线可跑**（debug-host 无 AI 时
        //   调 agent 会卡住/失败 → 剧情点全哑），而且诡异副本的台词本就该是定稿的。
        const _beats = ((s as any).dungeonWeird?.story?.beats || []) as any[];
        const _beat = _beats.find((b: any) => {
          if (!b) return false;
          const at0 = b.at;
          if (typeof at0 === "string") return str(at0) === name || str(b.point) === name;
          if (at0 && typeof at0 === "object") return str((at0 as any).name) === name;
          return str(b.point) === name || str(b.name) === name;
        });
        if (_beat && str(_beat.text)) {
          if (action === "story") (s as any).dungeonStoryStep = Math.max(curStep, step + 1);
          const _line = `${str(_beat.who) ? str(_beat.who) + "：" : ""}${str(_beat.text)}`;
          pushEvent(s, _line);
          void persistSys(ctxRef(), s).catch(() => {});
          return okResp(_line);
        }
        // ★ 说话 / 剧情：调剧情 agent 生成一句角色化旁白
        const line = await dungeonTalkAI(ctxRef(), {
          place: String(dcCtx?.title || ""),
          point: name,
          desc: str(params?.desc),
          player: String(playerEntity(s)?.name || "玩家"),
          script: str(params?.script),
        });
        if (action === "story") {
          (s as any).dungeonStoryStep = Math.max(curStep, step + 1);
        }
        pushEvent(s, `${name}：${line}`);
        return okResp(line);
      }
      // ★ 2026-12-18：**对话型**交互（乘客/报纸/广告…）→ 直接给可读内容，
      //   不走「探查给线索物品」那套（对话不该白送东西）。
      if (_ptype === "dialog" && (action === "explore" || action === "talk" || action === "story")) {
        const _say = str(params?.say) || str(_entry?.say) || defaultInteractSay(name);
        const _dk = str(dc.key);
        const _dex: Record<string, boolean> = ((s as any).dungeonExplored && typeof (s as any).dungeonExplored === "object")
          ? (s as any).dungeonExplored
          : ((s as any).dungeonExplored = {});
        const _dfirst = !_dex[_dk + "|" + name];
        _dex[_dk + "|" + name] = true;
        // ★ 2026-12-21：对话型交互 → 推进无坐标的 explore 目标（「与店员和顾客交谈」）
        bumpExploreTargetsByInteract(s, name, "dialog");
        const _line = _say || str(params?.desc) || `「${name}」没什么特别的。`;
        if (_dfirst) {
          pushEvent(s, `${name}：${_line}`);
          void persistSys(context, s).catch(() => {});
          return okResp(_line);
        }
        return okResp(`「${name}」你已经看过了。${_line}`);
      }
      const key = str(dc.key);
      const explored: Record<string, boolean> = ((s as any).dungeonExplored && typeof (s as any).dungeonExplored === "object")
        ? (s as any).dungeonExplored
        : ((s as any).dungeonExplored = {});
      const first = !explored[key + "|" + name];
      if (first) {
        explored[key + "|" + name] = true;
        // 线索物品：按副本类型给一件（剧情副本给线索类，空间副本给补给类）
        const isStory = str(dc.kind) !== "space";
        const clue = isStory
          ? (str(dc.spec?.props) ? "残页" : "干粮")
          : "废铁零件";
        addBagItemToCard(s, clue, 1);
        floater(s, `探查：${name}`, playerEntity(s)?.x ?? 0, (playerEntity(s)?.y ?? 0) - 1.5);
        pushEvent(s, `探查了「${name}」${str(params?.desc) ? "：" + str(params?.desc).slice(0, 40) : ""}（获得 ${clue}×1）`);
        // ★ 2026-12-21：普通探查交互 → 也推进无坐标的 explore 目标（按描述词命中）
        bumpExploreTargetsByInteract(s, name, "explore");
        void persistSys(context, s).catch(() => {});
        return okResp(`「${name}」：${str(params?.desc) || "没什么特别的。"}（获得 ${clue}×1）`);
      }
      return okResp(`「${name}」：${str(params?.desc) || "这里已经被你翻过一遍了。"}`);
    }

    case "sys_dungeon_choice": {
      // ★★ 心结点的回答（2026-12-15）：玩家在剧情弹窗里选了「我愿意」之类 →
      //   记 choice（决定 SSS / SS），「我愿意」还会让 boss 化开（战斗线关闭）。
      const dc = (s as any).dungeonContext as any;
      if (!dc) return okResp("当前不在副本里");
      const choice = str(params?.choice).slice(0, 24);
      if (!choice) return okResp("缺少选项标识");
      const text = str(params?.text).slice(0, 40) || choice;
      (s as any).dungeonChoice = choice;
      pushEvent(s, `你说：「${text}」`);
      if (choice === "answer") {
        // 她化开了 → boss 消失（A 结局「亲手了结」路线关闭）
        const bossIdx = s.entities.findIndex((e: any) => (e as any).dungeonBoss);
        if (bossIdx >= 0) {
          const bossEnt: any = s.entities[bossIdx];
          bossEnt.alive = false;
          bossEnt.hp = 0;
          s.entities.splice(bossIdx, 1);
          pushEvent(s, "她愣了很久，然后像水一样化开。");
        }
      }
      (s as any).dungeonBossPhase = dungeonBossPhase(s);
      void persistSys(context, s).catch(() => {});
      return okResp(choice === "answer" ? "你的回答被她听见了。" : "你说出口了，但似乎不够。");
    }

    case "sys_dungeon_exit": {
      const dc = (s as any).dungeonContext as any;
      if (!dc) return okResp("当前不在副本里");
      const rp = (dc.returnPoint || {}) as Record<string, any>;
      // 目标落点：前端可指定（它知道原路段是否还在储存位）；否则用回程锚点
      const target = str(params?.mapName) || str(rp.fromLevel) || s.levelName || "";
      const tx = Number.isFinite(Number(params?.x)) ? num(params?.x, 0) : num(rp.fromX, 0);
      const ty = Number.isFinite(Number(params?.y)) ? num(params?.y, 0) : num(rp.fromY, 0);

      // ① 副本里的敌怪 / NPC 随副本一起销毁（不能带到主轴去）
      const killed = clearDungeonEntities(s, str(dc.key));

      // ② 切图前先快照载具（切图时它会被停到副本图 → 出副本后要重新落地到原坐标）
      const vehSnapshot = snapshotVehicles(s);
      const vehList = Array.isArray(rp.vehicles) ? (rp.vehicles as any[]) : [];

      // ③ 切回原路段（队友会被 handleLevelChange 从 parked 里放回原坐标）
      s.levelName = target;
      (s as any)._levelAt = target;
      (s as any)._travelPending = true;
      handleLevelChange(s, false);

      // ④ 载具落回原坐标（按回程锚点里的坐标覆盖）
      const restored = vehSnapshot.map((v: any) => {
        const rec = vehList.find((x) => str(x?.id) === str(v.id));
        return rec ? { ...v, x: num(rec.x, v.x), y: num(rec.y, v.y) } : v;
      });
      restoreVehicles(s, restored, target);

      // ⑤ 结算：先按副本 objectives 判定（宿主侧权威进度），再发奖励
      //    · kill 型 → 副本内击杀数（dungeonProgress.kills）
      //    · loot 型 → 副本内开箱数（dungeonProgress.chests）
      //    · explore 型 → 走到出口即算完成（退出动作本身就是到达出口）
      //    目标**全部**完成才发副本奖励（部分完成不发，避免「进去摸一下就白嫖」）
      const dp = ((s as any).dungeonProgress && typeof (s as any).dungeonProgress === "object")
        ? (s as any).dungeonProgress
        : { kills: 0, chests: 0 };
      const objectives = Array.isArray((dc.spec as any)?.objectives) ? ((dc.spec as any).objectives as any[]) : [];
      // ★ 待补②：explore 的进度取「中途检查点」实际摸清数（没有检查点时按走到出口算满）
      const exploreTargets = Array.isArray((s as any).dungeonExploreTargets) ? ((s as any).dungeonExploreTargets as any[]) : [];
      const objResults = objectives.map((o: any, oi: number) => {
        const type = str(o?.type);
        const need = Math.max(1, Math.round(num(o?.count, 1)));
        const et = exploreTargets[oi];
        const got = type === "kill" ? Math.round(num(dp.kills, 0))
          : type === "loot" ? Math.round(num(dp.chests, 0))
            : type === "explore"
              ? (et
              ? ((et.at || et.zone)
                  // 有落点 → 必须真摸到（或走到出口兜底）
                  ? Math.max(Math.round(num(et.got, 0)), dungeonExploreExitDone(dc.spec, et))
                  // 没有落点 → 走到出口即算完成（与「explore 型 = 走到出口」的口径一致）
                  : need)
              : need)
              : 0;
        return { desc: str(o?.desc) || type, type, need, got, done: got >= need };
      });
      const allDone = objResults.length === 0 || objResults.every((o) => o.done);
      const specRewards = Array.isArray((dc.spec as any)?.rewards) ? ((dc.spec as any).rewards as any[]) : [];
      // ★★★ 结局矩阵（2026-12-15，诡异副本.增强.v2.详细.md §2.4）
      //   诡异副本**只走结局矩阵**（SSS~D）——与 objectives 的「全达成才发」二元逻辑**互斥**。
      //   统计项：真相碎片数 / 心结选择 / 是否击杀 boss / 存活秒数 / 交互次数
      const weird = (s as any).dungeonWeird;
      const endings = Array.isArray(weird?.endings) ? (weird.endings as any[]) : [];
      const _enteredAt = num((s as any)._dungeonEnteredAt, 0);
      const stats = {
        truths: dungeonTruthCount(s),
        // ★ 真相碎片总数（前端结算面板要显示「收集 x/y」——只给收集数的话分母也是它）
        truthsTotal: Array.isArray((s as any).dungeonTruths) ? (s as any).dungeonTruths.length : 0,
        choice: str((s as any).dungeonChoice),
        bossKilled: (s as any).dungeonBossKilled === true,
        survivedSec: _enteredAt > 0 ? Math.round((Date.now() - _enteredAt) / 1000) : 0,
        interacts: Math.round(num((s as any).dungeonInteracts, 0)),
      };
      let endingHit: any = null;
      if (endings.length) {
        const sorted = dungeonSortEndings(endings);
        endingHit = sorted.find((e: any) => dungeonEndingMatch(e, stats)) || null;
        const rank = str(endingHit?.rank).toUpperCase() || "D";
        // ★ 「差一步」提示：找出比当前高一档的结局，说清还缺什么（给玩家下一次的动机）
        const idx = endingHit ? sorted.indexOf(endingHit) : -1;
        const better = idx > 0 ? sorted[idx - 1] : null;
        let gap = "";
        if (better) {
          const need = (better.need && typeof better.need === "object") ? better.need : {};
          const miss: string[] = [];
          if (need.truths != null && stats.truths < Math.max(0, Math.round(num(need.truths, 0)))) {
            miss.push(`真相还差 ${Math.round(num(need.truths, 0)) - stats.truths} 条`);
          }
          if (need.choice != null && stats.choice !== str(need.choice)) miss.push("没有回答她");
          if (need.bossKilled === true && !stats.bossKilled) miss.push(`没有杀死${str(weird?.boss?.name) || "那个东西"}`);
          if (need.surviveSec != null && stats.survivedSec < Math.max(0, Math.round(num(need.surviveSec, 0)))) {
            miss.push(`存活不足 ${Math.round(num(need.surviveSec, 0))} 秒`);
          }
          if (need.interacts != null && stats.interacts < Math.max(0, Math.round(num(need.interacts, 0)))) {
            miss.push(`探查不足 ${Math.round(num(need.interacts, 0))} 次`);
          }
          gap = miss.length ? `${str(better.rank)} 差一步：${miss.join("、")}` : "";
        }
        (s as any).dungeonResult = {
          // ★ 2026-12-15：唯一时间戳（前端用它判定「这是新的结算」，避免弹了又弹）
          at: Date.now(),
          rank,
          label: str(endingHit?.label) || "转身就走",
          text: str(endingHit?.text),
          // D 结局（转身就走）明确不给奖励
          reward: rank === "D" ? [] : (Array.isArray(endingHit?.reward) ? endingHit.reward : []),
          stats,
          gap,
        };
      }
      const rewards = endings.length
        // 诡异副本：只发结局档位的奖励（D 档没有）
        ? (str((s as any).dungeonResult?.rank).toUpperCase() === "D" ? [] : ((s as any).dungeonResult?.reward as any[]) || [])
        : (allDone
          ? [...specRewards, ...(Array.isArray(params?.rewards) ? (params.rewards as any[]) : [])]
          : (Array.isArray(params?.rewards) ? (params.rewards as any[]) : []));
      let granted = 0;
      for (const r of rewards) {
        const name = str(r?.name);
        const count = Math.max(1, Math.round(num(r?.count, 1)));
        if (!name) continue;
        addBagItemToCard(s, name, count);
        granted += count;
      }
      (s as any).dungeonProgress = null;
      (s as any).dungeonRules = [];          // ★ 诡异规则（缺口①）：出副本即清
      (s as any).dungeonExploreTargets = [];  // ★ 待补②：检查点进度出副本即清
      (s as any)._dungeonEnteredAt = 0;
      (s as any).dungeonStoryStep = 0;   // ★ 待补④：剧情进度出副本即清
      (s as any).dungeonWeather = null;  // ★ 天气修正出副本即清
      (s as any).dungeonPointStates = null;
      (s as any).dungeonOpened = {};     // ★ 2026-12-15：已开宝箱记录出副本即清
      (s as any).dungeonViolations = [];
      (s as any)._dungeonBackDist = 0;
      (s as any)._dungeonLastPos = null;
      // ★ 诡异上下文出副本即清（dungeonResult **保留** —— 前端要展示评级）
      (s as any).dungeonWeird = null;
      (s as any).dungeonTruths = [];
      (s as any).dungeonChoice = "";
      (s as any).dungeonBossPhase = 1;
      (s as any).dungeonBossWake = 0;
      (s as any).dungeonBossKilled = false;
      (s as any).dungeonInteracts = 0;

      // ⑥ 清副本上下文 + 下发落点
      (s as any).dungeonContext = null;
      s.sysRevision = Math.round(num(s.sysRevision, 0)) + 1;
      issueTeleport(s, {
        mapName: target,
        x: tx,
        y: ty,
        name: str(dc.title) || target,
        rev: s.sysRevision,
      });
      const objText = objResults.length
        ? `｜目标 ${objResults.map((o) => `${o.desc}${o.done ? "✓" : `(${o.got}/${o.need})`}`).join("，")}`
        : "";
      // ★ 结局文案（诡异副本）
      const _res = (s as any).dungeonResult as any;
      const endText = _res ? `｜结局 ${_res.rank}·${_res.label}${_res.text ? "：" + _res.text : ""}` : "";
      pushEvent(s, `离开副本「${str(dc.title) || str(dc.key)}」${granted ? `（战利品 ${granted} 件）` : ""}${_res ? `｜${_res.rank}·${_res.label}` : ""}`);
      void persistSys(context, s).catch(() => {});
      return okResp(`已离开副本（清理副本实体 ${killed} 个）${_res ? `，结局 ${_res.rank}·${_res.label}` : (allDone ? "，目标达成" : "，目标未达成（无副本奖励）")}${endText}${objText}`);
    }

    case "sys_chat": {
      // ★ game.md 对话功能：调用角色发言器 agent（task-speaker-agent）
      // mode="options" → 返回 AI 生成的3个发言选项（不显示角色台词）
      // mode="response" → 返回角色台词，用户选了选项或发了自定义消息后调用
      const npcId = str(params?.npcId, "");
      const npcName = str(params?.npcName, "???");
      const userText = params?.userText as string | null | undefined;
      const lastResp = str(params?.lastResp, "");
      const mode = str(params?.mode, "response");
      /** ★ 前端生成的请求 id：结果写进 state.chatResult，前端按它配对取回（HTTP 回包会被 tick 覆盖） */
      const reqId = str(params?.reqId, "");
      if (!npcId) return okResp("缺少角色标识");
      // ★ 任务板：对话类任务进度（uid 取 mapnpc_<uid>_<ts> 的第 2 段，与事件系统同口径）
      noteQuestTalk(s, String(npcId).split("_")[1] || "", npcName);

      // 查找角色
      const npcEntity = s.entities.find((e) => e.id === npcId);
      // ★ 用 string 化：Entity.side 的联合类型不含 "neutral"（地图 NPC 是运行时扩展阵营），
      //   直接比较会触发 TS2367（与既有基线同类），转 string 避免新增类型错误。
      const npcSide = String(npcEntity?.side || "");
      const roleEntry = ((s.roles as any[]) || []).find(
        (r) => String(r?.id) === npcId || String(r?.name) === npcId,
      );
      const entityName = String((npcEntity as any)?.name || "").trim();
      /** ★ 身份判定：有角色卡 / 有实体名 / 调用方传了真名 → 都以自己的身份说话。
       *   只有「既无卡又无名的中立实体」才算旁白 —— 城镇地图 NPC（side=neutral）不是旁白！ */
      const hasIdentity =
        !!roleEntry?.name ||
        (entityName !== "" && entityName !== "NPC") ||
        (npcName !== "" && npcName !== "???" && npcName !== "NPC");
      const isNeutral = npcSide === "neutral" && !hasIdentity;
      const roleName = isNeutral
        ? "旁白"
        : str(roleEntry?.name || entityName || npcName, npcName);
      /** ★ 角色卡：故事角色用动态卡；地图 NPC 用实体信息现拼（让 agent 知道它是谁、在哪） */
      const npcCard = isNeutral
        ? null
        : (roleEntry || {
            id: npcId,
            name: roleName,
            roleType: npcSide === "ally" ? "ally" : "npc",
            description: String((npcEntity as any)?.desc || (npcEntity as any)?.dialog || ""),
            level: (npcEntity as any)?.level ?? 1,
            entity_type: (npcEntity as any)?.entity_type,
            gid: (npcEntity as any)?.gid,
            mapName: s.levelName || "",
            x: (npcEntity as any)?.x,
            y: (npcEntity as any)?.y,
          });

      // 调用角色发言器 agent
      try {
        if (context?.tsApi?.agent) {
          const result = await pluginAgentRun(context as any, "task-speaker-agent", {
            npcId,
            npcName: roleName,
            npcCard,
            isNeutral,
            userText: userText ?? null,
            lastResp: lastResp || null,
            mode,
            context: {
              storyDigest: context?.sessionId ? `session:${context.sessionId}` : "",
              playerLevel: (s.entities.find((e) => e.side === "player")?.level) ?? 1,
            },
          });
          if (result?.ok && result?.output?.text) {
            // ★ 模型常把内容包进 ```json 代码围栏 → 先剥围栏再解析/展示
            const raw = String(result.output.text)
              .replace(/^\s*```[a-zA-Z]*\s*/, "")
              .replace(/\s*```\s*$/, "")
              .trim();
            // mode=options → 解析3个选项返回（agent 应返回 JSON array 或逗号分隔的3行）
            if (mode === "options") {
              let options: string[] = [];
              try {
                // 尝试 JSON array
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) options = parsed.slice(0, 3);
              } catch {
                // 尝试每行一个选项（去掉编号前缀如 "1. " / "① " 等）
                options = raw.split(/\n/).map((l: string) => l.replace(/^[0-9a-zA-Z一二三四五六七七八九十]+[.、)）]+/, "").trim()).filter(Boolean).slice(0, 3);
              }
              if (options.length === 0) throw new Error("agent 未返回有效选项");
              // ★ 写回 state：前端 watch state.chatResult 按 reqId 取回
              s.chatResult = { reqId, ok: true, mode, speaker: roleName, options };
              await persistSys(context, s);
              return okResp(JSON.stringify({ options }));
            }
            // mode=response → 返回角色台词
            s.chatResult = { reqId, ok: true, mode, speaker: roleName, text: raw };
            pushEvent(s, `${roleName}：${raw}`);
            await persistSys(context, s);
            return okResp(JSON.stringify({ speaker: roleName, text: raw, avatar: roleEntry?.avatarPath ?? undefined }));
          }
          if (result?.error) {
            console.warn("[field-survival] sys_chat agent error:", result.error);
            // ★ 失败也要回包，否则前端一直 pending
            s.chatResult = { reqId, ok: false, mode, error: String(result.error) };
            await persistSys(context, s);
            return okResp(JSON.stringify({ error: String(result.error), mode, npcName: roleName }));
          }
        }
      } catch (e) {
        console.warn("[field-survival] sys_chat agent call failed:", e);
        const msg = String((e as any)?.message || e || "角色发言器调用异常");
        s.chatResult = { reqId, ok: false, mode, error: msg };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: msg, mode, npcName: roleName }));
      }

      // ★ 角色发言器 agent 不可用时 → 直接报错，不兜底
      const errMsg = `角色发言器 agent 未配置或调用失败（${mode}）`;
      s.chatResult = { reqId, ok: false, mode, error: errMsg };
      await persistSys(context, s);
      return okResp(JSON.stringify({
        error: errMsg,
        fallback: false,
        mode,
        npcName: roleName,
      }));
    }

    case "sys_brain": {
      // ★ AI 托管大脑（v6）：把前端拼好的实时感知交给 LLM，结果写回 s.chatResult
      //   按 reqId 配对（前端 notifyBrainResult 只认 brain_ 前缀的 reqId）。
      //
      //   prompt 分工：systemPrompt 直接用插件常量 PROMPT_FIELD_SURVIVAL_AI_BRAIN
      //   （entry.ts 顶部已 import，esbuild 会内联），不让前端每拍传 ~1200 token 的长串；
      //   动态感知（角色设定 + 当前情况）由前端 brain.ts 拼成 userPrompt 传入。
      //
      //   通道复用 sys_chat 的成熟范式：ctx.tsApi.agent.run → PluginAgentRunner
      //   （内部按 input.systemPrompt 拼 messages 调 u.ai.text.invoke，15s 超时）。
      const reqId = str(params?.reqId, "");
      const entityName = str(params?.entityName, "???");
      const userPrompt = str(params?.userPrompt, "");
      // ★ 异常也必须写回包，否则前端 brainResultWaiters 会一直 pending 到超时
      // ★ persistSys 必须 await：fire-and-forget 的 pluginData.set 会在 handle_action
      //   返回后才执行，实测（2026-11-01 5175 探针 probe_4：LLM success 但 chatResult
      //   永远落不了库）写丢失 → 前端 waitBrainResult 8s 超时 → 「等待对方回复…」永不消失。
      const fail = async (err: string) => {
        s.chatResult = { reqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!reqId) return fail("缺少 reqId");
      if (!userPrompt.trim()) return fail("缺少 userPrompt（前端未提供实时感知）");
      try {
        if (!context?.tsApi?.agent) return fail("tsApi.agent 不可用");
        const result = await pluginAgentRun(context as any, "field-survival-ai-brain", {
          entityName,
          systemPrompt: PROMPT_FIELD_SURVIVAL_AI_BRAIN,
          userPrompt,
        });
        // ★ 宿主有两种返回形态：
        //   ① output.text = 原始文本（老路径 / 文本类 agent）
        //   ② output      = 已解析的对象（AI 大脑：runPluginAgent 里 extractJson 后直通）
        //   两种都要能取到决策 JSON —— 只读 output.text 会永远拿到 undefined。
        const out = (result as any)?.output;
        let raw = "";
        if (out && typeof out === "object") {
          raw = typeof out.text === "string" ? out.text : JSON.stringify(out);
        } else if (typeof out === "string") {
          raw = out;
        }
        // 模型常把内容包进 ```json 围栏 → 先剥围栏（brain.ts 的正则已能容忍，这里再兜一层）
        raw = raw
          .replace(/^\s*```[a-zA-Z]*\s*/, "")
          .replace(/\s*```\s*$/, "")
          .trim();
        if (!raw) return fail(String(result?.error || "LLM 返回空"));
        s.chatResult = { reqId, ok: true, text: raw };
        await persistSys(context, s);
        return okResp("brain ok");
      } catch (e) {
        console.warn("[field-survival] sys_brain agent call failed:", e);
        return fail(String((e as any)?.message || e || "brain agent 调用异常"));
      }
    }

    case "page": {
      const kind = str(params?.kind, "skill");
      const delta = Math.round(num(params?.delta, 1));
      // ★ 翻页：4 格一页，最后一页再点回到第一页（前后端同一条规则）
      if (kind === "item") {
        const pages = Math.max(1, Math.ceil((s.items || []).length / QUICKBAR_PAGE_SIZE));
        s.itemPage = (((Math.round(num(s.itemPage, 0)) + delta) % pages) + pages) % pages;
      } else {
        const pages = Math.max(1, Math.ceil((s.skills || []).length / QUICKBAR_PAGE_SIZE));
        s.skillPage = (((Math.round(num(s.skillPage, 0)) + delta) % pages) + pages) % pages;
      }
      clampQuickbarPages(s);
      return okResp("");
    }

    case "revive": {
      // ★ 死亡弹窗「复活」：原地复活 —— 玩家坐标保持死亡处不变，
      //   血量恢复满、alive 复位、冷却与速度清零，phase 回到 playing 继续可玩。
      const player = s.entities.find((e) => e.side === "player");
      if (!player) return okResp("");
      // 仅死亡/结算态可复活；仍在战斗中且存活时忽略（避免当作回血道具滥用）
      // ★ 2026-12-11：hp<=0 但 alive 未翻转的异常态（存档恢复残留等）也允许复活，
      //   否则玩家卡死在 0 血且 revive 被忽略。复活一律满血。
      if (s.phase === "playing" && player.alive && player.hp > 0) return okResp("");
      player.alive = true;
      player.hp = player.maxHp;
      player.vx = 0;
      player.vy = 0;
      // ★ 2026-12-16：死亡前被击退到本图外的坐标（实测 x=-50.5）不能原样复活，
      //   否则角色卡在地图外走不回来。原地复活只在坐标合法时成立；越界则夹回本图边距 1m。
      {
        // 只认前端上报的真实 bounds（mapBound() 在无上报时会退回世界 ±1490，不能用来判越界）
        const mb = (s as any).mapBounds;
        const lx = num(mb?.lx, 0), ly = num(mb?.ly, 0);
        if (lx > 0 && ly > 0 && (Math.abs(player.x) > lx || Math.abs(player.y) > ly)) {
          player.x = clamp(player.x, -lx + 1, lx - 1);
          player.y = clamp(player.y, -ly + 1, ly - 1);
          pushEvent(s, "复活时将你从地图外拉回了可行动区域");
        }
      }
      // 复活保护：给场上存活敌人一段攻击冷却（2 秒），避免复活瞬间被贴脸秒杀
      s.entities.forEach((e) => {
        if (e.side === "enemy" && e.alive) e.cooldown = Math.max(e.cooldown || 0, 20);
      });
      s.result = null;
      s.phase = "playing";
      pushEvent(s, `你在原地复活（生命 ${Math.round(player.hp)}/${Math.round(player.maxHp)}）`);
      return { code: 0, message: "revive", state: s, response: "复活成功" };
    }

    case "exit":
    case "quit": {
      // ★ 2027-01-02：死亡结算（phase=over）时点「退出」也要能真正回选人。
      //   此前要求 phase==="playing"，死亡态早退 → 宿主内存仍停在 over、result 残留，
      //   后续回推把前端又弹回结算页（闪一下选人又回到复活界面）。
      if (s.phase !== "playing" && s.phase !== "over") return okResp("");
      s.phase = "select";
      s.result = null;
      const player = s.entities.find((e: any) => e.side === "player");
      if (player) { player.alive = true; player.hp = player.maxHp; player.vx = 0; player.vy = 0; }
      pushEvent(s, "你主动结束了本次末日车队，回到选人阶段。");
      return { code: 0, message: "exit", state: s, response: "末日车队结束" };
    }

    case "sys_agent_run": {
      // ★ 通用 AI agent 调用通道（事件系统 ctx.ai.generate 用）
      //   独立于 chatResult 单槽位 → state.agentResult{reqId,...}，
      //   避免「锻造生成」与「角色对话」互相覆盖。
      const aReqId = str(params?.reqId, "");
      const aAgent = str(params?.agentName, "");
      const aPrompt = str(params?.prompt, "");
      const aFail = (err: string) => {
        s.agentResult = { reqId: aReqId, ok: false, error: err };
        persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!aReqId) return aFail("缺少 reqId");
      if (!aAgent) return aFail("缺少 agentName");
      if (!aPrompt.trim()) return aFail("缺少 prompt");
      if (!context?.tsApi?.agent?.run) return aFail("tsApi.agent 不可用（宿主未接入 AI）");
      try {
        const aTimeout = Math.max(3000, Math.round(num(params?.timeoutMs, 20000)));
        // systemPrompt：前端传了就用前端传的；没传则按 agent 名从插件常量表取
        const aSystem = str(params?.systemPrompt, "") || getAgentSystemPrompt(aAgent);
        const r: any = await withTimeout(
          pluginAgentRun(context as any, aAgent, { prompt: aPrompt, systemPrompt: aSystem }),
          aTimeout,
          "agent timeout",
        );
        const text = String(r?.output?.text ?? r?.text ?? r?.output ?? "");
        if (!text.trim()) {
          s.agentResult = { reqId: aReqId, ok: false, error: "agent 返回空内容" };
        } else {
          s.agentResult = { reqId: aReqId, ok: true, text };
        }
      } catch (e: any) {
        s.agentResult = { reqId: aReqId, ok: false, error: String(e?.message || e) };
      }
      await persistSys(context, s);
      return okResp("agent 调用完成");
    }

    case "sys_group_chat": {
      // ★ 2026-11-22：群聊编排器（**插件业务**：提示词/编排/校验都在插件仓
      //   src/agents/groupOrchestrator.ts；宿主只提供通用 LLM 通道 "plugin-llm"）
      const gReqId = str(params?.reqId, "");
      const gFail = async (err: string) => {
        s.groupResult = { reqId: gReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!gReqId) return gFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return gFail("tsApi.agent 不可用（宿主未接入 AI）");

      const gMembers = Array.isArray(params?.members) ? params.members : [];
      if (!gMembers.length) return gFail("缺少群成员（members）");
      const gPlayerText = str(params?.playerText, "");
      if (!gPlayerText.trim()) return gFail("缺少 playerText（玩家本轮说的话）");

      try {
        const gr = await runGroupOrchestrator(
          context.tsApi.agent,
          {
            members: gMembers,
            playerText: gPlayerText,
            history: str(params?.history, ""),
            mentionedRoleIds: Array.isArray(params?.mentionedRoleIds)
              ? params.mentionedRoleIds.map((x: any) => String(x)).filter(Boolean)
              : [],
            maxSpeakers: Math.max(1, Math.min(8, Math.round(num(params?.maxSpeakers, 5)))),
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
            storyDigest: buildStoryDigest(context),
            // ★ 剧情·路段·发言（2026-12-07）：路段信息/当前剧情增参透传进提示词
            segmentInfo: str(params?.segmentInfo, ""),
            plotLine: str(params?.plotLine, ""),
          },
        );
        if (!gr.ok) return gFail(String(gr.error || "群聊编排失败"));
        s.groupResult = {
          reqId: gReqId,
          ok: true,
          speakers: gr.speakerIds,
          summary: String(gr.summary || ""),
        };
        await persistSys(context, s);
        return okResp(JSON.stringify({ speakers: gr.speakerIds }));
      } catch (e: any) {
        return gFail(String(e?.message || e));
      }
    }

    // ★ 新鲜 npc,野怪与boss（2026-12-10 新鲜npc,野怪与boss.md）：
    //   进段 30% 触发（前端掷骰）→ 概率器数量 → 本 handler 出「新鲜存在」参数（AI 现编，
    //   不吃预制图鉴）。走通用 plugin-llm 文本通道（parseJson 契约），groupResult 槽对账。
    case "ai_fresh_entities": {
      const fReqId = str(params?.reqId, "");
      const fFail = async (err: string) => {
        s.groupResult = { reqId: fReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!fReqId) return fFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return fFail("tsApi.agent 不可用");
      try {
        const counts = {
          npc: Math.max(0, Math.min(3, Math.round(num(params?.npcCount, 0)))),
          mob: Math.max(0, Math.min(3, Math.round(num(params?.mobCount, 0)))),
          boss: params?.bossFlag === true,
        };
        const fr = await runFreshEntitiesAI(
          context.tsApi.agent,
          {
            segmentInfo: str(params?.segmentInfo, ""),
            counts,
            existingNames: Array.isArray(params?.existingNames) ? params.existingNames.map((x: any) => String(x)).filter(Boolean) : [],
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
          },
        );
        if (!fr.ok || !fr.result) return fFail(String(fr.error || "新鲜存在生成失败"));
        s.groupResult = { reqId: fReqId, ok: true, entities: fr.result as any };
        await persistSys(context, s);
        return okResp(JSON.stringify({ npcs: fr.result.npcs.length, mobs: fr.result.mobs.length, boss: fr.result.boss ? 1 : 0 }));
      } catch (e: any) {
        return fFail(String(e?.message || e));
      }
    }

    // ★ 新鲜实体形象生图：ai_vehicle_image 同构（async → putSpriteAsset 外置 →
    //   convoyFreshSprite 回包；state 只留轻量标记，防 9.7MB 膨胀历史坑）。
    case "ai_fresh_sprite": {
      const spTarget = str(params?.target, "");
      const spPrompt = str(params?.prompt, "");
      const spReqId = str(params?.reqId, "");
      // ★ 2026-12-12 npc面板.md「参考角色的实体形象 的ai生成」：参考图（data:image/…，0~3 张）
      const spRefs = Array.isArray(params?.refs)
        ? (params.refs as unknown[]).filter((r) => typeof r === "string" && r.startsWith("data:image/")).slice(0, 3) as string[]
        : [];
      if (!spTarget || !spPrompt) return okResp("形象生成失败：缺参数");
      // ★ 2026-12-12 修「Cannot access 'spKey' before initialization」（TDZ）：
      //   spKey 原来声明在防重入 guard **之后**，而 guard 里要写 failed 回包键。
      //   一旦「已有生图在跑 + 又来请求」（fresh chain 连发多条 ai_fresh_sprite 必现），
      //   guard 引用未初始化的 spKey → 抛 TDZ → handle_action 整体失败。
      //   dev-host 侧 3 连败把 entry 判死 → tick 无野怪 AI → 全场不追击。
      //   修法：声明提到 guard 之前。
      const spKey = `convoy_fresh_sprite_status:${spReqId}`;
      // ★ 2026-12-12 防重入（对齐 sys_sprite_generate 8866）：连点会并行烧额度。
      const spProgrammatic = params?.programmatic === true;
      if ((s as any).npcSpriteRunning === true) {
        // ★ 拒绝也要写 failed 回包键：否则前端轮询永远等不到终态，条目卡「生成中」
        void context?.tsApi?.pluginData?.set?.(spKey, { reqId: spReqId, target: spTarget, status: "failed", error: "上一张 NPC 形象还在生成中，请点「重新生成形象」稍候再试", at: Date.now() });
        return okResp("上一张 NPC 形象还在生成中，请稍候…");
      }
      (s as any).npcSpriteRunning = true;
      (s as any).convoyFreshSprite = { reqId: spReqId, target: spTarget, status: "pending", at: Date.now() };
      // ★ 2026-12-12 修「入侵种一创建就生成失败」：本分支是 fire-and-forget，回包写 s
      //   **推不出去**（handle_action 返回那一刻 state 快照已推给前端）→ 前端 watch
      //   只能收到发起时的 pending 快照，把它当失败 → 一创建就「生成失败」。
      //   修法与 convoy_proto_status 同款：结果落 pluginData（convoy_fresh_sprite_status:<reqId>），
      //   前端轮询取回包；state 镜像保留（真宿主 tick 循环里可能被顺带带上）。
      //   （spKey 声明已提前到防重入 guard 之前，见上方 TDZ 修复注释。）
      void context?.tsApi?.pluginData?.set?.(spKey, { reqId: spReqId, target: spTarget, status: "pending", at: Date.now() });
      void (async () => {
        try {
          // ★ 2026-12-12 程序生成分支（AppearanceModal 同款）：本地像素画法，免费秒出、不消费参考图
          let image = "";
          let matting = "";
          if (spProgrammatic) {
            image = renderSpriteProgrammatically(spPrompt);
            matting = "local";
          } else {
            const img = await generateFreshSpriteAI(context, spPrompt, spRefs);
            if (!img.ok || !img.image) throw new Error(img.error || "形象生图失败");
            image = img.image;
            // ★ 宿主背景分离结果（matting=厂商名=已透明 / skipped=未配置）——
            //   前端据此判断是否还需要品红键控抠图兜底
            matting = String(img.matting || "");
          }
          const aid = `sp_fresh_${Date.now().toString(36)}`;
          if (!(await putSpriteAsset(context?.tsApi?.pluginData, aid, image, { source: "fresh", createdAt: Date.now() }))) {
            throw new Error("sprite 资产落库失败");
          }
          // ★ 产物入会话共享图库（s.spriteGallery，AppearanceModal「我的生成」同源）——
          //   NPC 生成一次，角色侧也能选用；大图存 asset 引用；超上限淘汰最旧未绑定条目。
          const galEntry: any = {
            id: aid, image: `asset:${aid}`, prompt: spPrompt.slice(0, 200), refCount: spRefs.length,
            source: spProgrammatic ? "npc_program" : "npc_ai", createdAt: Date.now(), matting,
            // ★ v0.7.29：入侵种链产物带用途标签（实体面板「我的生成」按用途分区）
            use: "invasion",
          };
          const gal = Array.isArray(s.spriteGallery) ? s.spriteGallery.slice() : [];
          gal.unshift(galEntry);
          const boundImages = new Set(Object.values(s.spriteBinds || {}).map((v: any) => v && v.image).filter(Boolean));
          while (gal.length > SPRITE_GALLERY_MAX) {
            let dropAt = -1;
            for (let i = gal.length - 1; i >= 0; i--) {
              if (!boundImages.has(gal[i].image)) { dropAt = i; break; }
            }
            if (dropAt < 0) break;
            const dropEntry = gal[dropAt];
            gal.splice(dropAt, 1);
            if (isSpriteAssetRef(dropEntry.image)) {
              void dropSpriteAsset(context?.tsApi?.pluginData, spriteAssetIdOf(dropEntry.image));
            }
          }
          s.spriteGallery = gal;
          const done = { reqId: spReqId, target: spTarget, status: "done", ref: `asset:${aid}`, matting, at: Date.now() };
          (s as any).convoyFreshSprite = done;
          await context?.tsApi?.pluginData?.set?.(spKey, done);
        } catch (e: any) {
          // ★ failed 必须带原因（此前 catch {} 吞了，前端只知道失败不知道为什么）
          const failed = { reqId: spReqId, target: spTarget, status: "failed", error: String(e?.message || e), at: Date.now() };
          (s as any).convoyFreshSprite = failed;
          await context?.tsApi?.pluginData?.set?.(spKey, failed);
        } finally {
          (s as any).npcSpriteRunning = false;
        }
      })();
      return okResp("新鲜实体形象生图已发起…");
    }

    // ★ 剧情·路段·发言（2026-12-07）：剧情旁白（进段命中剧情概率时先出一次旁白引导发言）
    case "ai_plot_narrate": {
      const nReqId = str(params?.reqId, "");
      const nSetErr = async (err: string) => {
        s.groupResult = { reqId: nReqId, ok: false, error: err };
        await persistSys(context, s);
      };
      if (!nReqId) { await nSetErr("缺少 reqId"); return okResp(""); }
      if (!context?.tsApi?.agent?.run) { await nSetErr("tsApi.agent 不可用"); return okResp(""); }
      // ★ 2026-12-12 修「点购买图纸没反应」：此前同步 await AI（超时窗口内 handle_action 被占死）
      //   → 期间 sys_vehicle_pay / tick / attack 全部排队，前端 sendSysCmdAwait 8s 超时 =
      //   玩家点什么都没反馈（且 resp JSON 原文漏到底部日志）。旁白结果前端本就走
      //   state.groupResult 轮询（plotStore.waitForGroupResult，reqId=plotn_*）→ 改
      //   fire-and-forget：AI 完成后写 groupResult，action 队列立即放行。
      void (async () => {
        try {
          const nr = await narratePlotLine(context.tsApi.agent, {
            segmentInfo: str(params?.segmentInfo, ""),
            plotHistory: str(params?.plotHistory, ""),
            castSummary: str(params?.castSummary, ""),
            plotLine: str(params?.plotLine, ""),
          }, {
            globalBackground: str(context?.globalBackground, ""),
            dynamicGlobalBackground: str(context?.dynamicGlobalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
            storyDigest: buildStoryDigest(context),
            segmentInfo: str(params?.segmentInfo, ""),
            plotLine: str(params?.plotLine, ""),
          });
          if (!nr.ok || !nr.text) { await nSetErr(String(nr.error || "旁白生成失败")); return; }
          s.groupResult = { reqId: nReqId, ok: true, text: nr.text };
          await persistSys(context, s);
        } catch (e: any) {
          await nSetErr(String(e?.message || e));
        }
      })();
      return okResp("");
    }

    case "sys_sms_speak": {
      // ★ 2026-11-23：单聊角色发言（**插件业务**，实现在 src/agents/groupOrchestrator.ts
      //   的 speakAsCharacter；宿主只提供通用 LLM 通道 "plugin-llm" + 故事上下文）
      const spReqId = str(params?.reqId, "");
      const spFail = async (err: string) => {
        s.groupResult = { reqId: spReqId, ok: false, error: err };
        await persistSys(context, s);
        return okResp(JSON.stringify({ error: err }));
      };
      if (!spReqId) return spFail("缺少 reqId");
      if (!context?.tsApi?.agent?.run) return spFail("tsApi.agent 不可用");
      const spRoleName = str(params?.roleName, "");
      if (!spRoleName) return spFail("缺少 roleName");
      const spPlayerText = str(params?.playerText, "");
      if (!spPlayerText.trim()) return spFail("缺少 playerText");

      try {
        const sp = await speakAsCharacter(
          context.tsApi.agent,
          {
            roleId: str(params?.roleId, spRoleName),
            roleName: spRoleName,
            roleCard: str(params?.roleCard, ""),
            playerText: spPlayerText,
            history: str(params?.history, ""),
          },
          {
            globalBackground: str(context?.globalBackground, ""),
            dynamicGlobalBackground: str(context?.dynamicGlobalBackground, ""),
            worldBookDigest: str(context?.worldBookDigest, ""),
            storyDigest: buildStoryDigest(context),
            // ★ 剧情·路段·发言（2026-12-07）：路段信息/当前剧情增参透传进提示词
            segmentInfo: str(params?.segmentInfo, ""),
            plotLine: str(params?.plotLine, ""),
          },
        );
        if (!sp.ok || !sp.text) return spFail(String(sp.error || "角色发言失败"));
        s.groupResult = { reqId: spReqId, ok: true, text: sp.text };
        await persistSys(context, s);
        return okResp(JSON.stringify({ text: sp.text }));
      } catch (e: any) {
        return spFail(String(e?.message || e));
      }
    }

    case "sys_bag_list": {
      // ★ 事件系统读背包（升级/溶解时选目标）
      const list = listPlayerBag(s);
      return okResp(JSON.stringify(list));
    }

    case "sys_dummy_reward": {
      // ★ 练习假人（模拟实战）击碎奖励：加经验（设计文档：模拟实战模式击碎才有经验）
      const drExp = Math.max(0, Math.round(num(params?.exp, 0)));
      const drName = str(params?.name, "练习假人");
      if (drExp > 0) {
        const me = playerEntity(s);
        gainPlayerExp(s, drExp);
        if (me) floater(s, `+${drExp} 经验`, me.x, me.y - 1.5);
        pushEvent(s, `击碎 ${drName}，获得 ${drExp} 经验`);
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      }
      return okResp(drExp > 0 ? `+${drExp} 经验` : "");
    }

    case "sys_bag_remove": {
      // ★ 事件系统移除背包物品（溶解/升级替换）
      const rmName = str(params?.name, "").trim().slice(0, 20);
      const rmCount = Math.max(1, Math.round(num(params?.count, 1)));
      if (!rmName) return okResp("缺少 name");
      const okRemove = removeFromPlayerBag(s, rmName, rmCount);
      if (okRemove) {
        pushEvent(s, `失去 ${rmName}×${rmCount}`);
        void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      }
      return okResp(okRemove ? `已移除 ${rmName}×${rmCount}` : "物品不存在");
    }

    case "sys_forge_create": {
      // ★ 锻造大师打造：优先用 AI 生成（params.aiJson），失败回退随机算法
      const fCard = (s.playerCard || {}) as Record<string, any>;
      const fMoney = Math.round(num(fCard.money, 0));
      if (fMoney < 10) return okResp("金钱不足：打造需要 10 金钱");
      const fInput = str(params?.input, "");
      const fLevel = Math.round(num(fCard.level, 1));
      // AI 结果（前端 ctx.ai.generate 拿到后回传）；没有则走随机兜底
      const fRaw = extractJsonObject(str(params?.aiJson, ""));
      const fFallback = rollForgeItem(fInput, fLevel);
      const fItem = fRaw ? normalizeGeneratedItem(fRaw, fFallback) : { ...fFallback, atk: 0, def: 0, durability: 0 };
      // ★ 图纸：使用后消耗 1 张，且产物绝不能是图纸本身
      //   （老逻辑把图纸名当 input 喂 AI → 产出「铁剑图纸」，图纸还留包里越打越多）
      const fBlueprint = str(params?.blueprint, "").trim().slice(0, 20);
      if (looksLikeBlueprintName(fItem.name)) {
        fItem.name = blueprintProductName(fItem.name) || blueprintProductName(fBlueprint) || "无名器物";
      }
      patchCard(s, { money: fMoney - 10 });
      addBagItemToCard(s, fItem.name, 1);
      if (fBlueprint) removeFromPlayerBag(s, fBlueprint, 1);
      pushEvent(s, `锻造获得 ${fItem.name}（${fItem.rarity}）${fBlueprint ? `，消耗图纸「${fBlueprint}」` : ""}`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`锻造完成！获得「${fItem.name}」`);
    }

    case "sys_alchemy_create": {
      // ★ 炼丹炉炼制：优先用 AI 生成（params.aiJson），失败回退随机算法
      const aCard = (s.playerCard || {}) as Record<string, any>;
      const aMoney = Math.round(num(aCard.money, 0));
      if (aMoney < 10) return okResp("金钱不足：炼丹需要 10 金钱");
      const aInput = str(params?.input, "");
      const aLevel = Math.round(num(aCard.level, 1));
      const aRaw = extractJsonObject(str(params?.aiJson, ""));
      const aFallback = rollAlchemyPill(aInput, aLevel);
      const aPill = aRaw ? normalizeGeneratedItem(aRaw, aFallback) : { ...aFallback, atk: 0, def: 0, durability: 0 };
      // ★ 药方：使用后消耗 1 张，产物绝不能是药方本身
      const aBlueprint = str(params?.blueprint, "").trim().slice(0, 20);
      if (looksLikeBlueprintName(aPill.name)) {
        aPill.name = blueprintProductName(aPill.name) || blueprintProductName(aBlueprint) || "无名丹药";
      }
      patchCard(s, { money: aMoney - 10 });
      addBagItemToCard(s, aPill.name, 1);
      if (aBlueprint) removeFromPlayerBag(s, aBlueprint, 1);
      pushEvent(s, `炼丹获得 ${aPill.name}（${aPill.rarity}）${aBlueprint ? `，消耗药方「${aBlueprint}」` : ""}`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`炼丹完成！获得「${aPill.name}」`);
    }

    case "sys_item_upgrade": {
      // ★ 装备升级：移除旧装备 → 加入升级后的新装备
      const uCard = (s.playerCard || {}) as Record<string, any>;
      const uMoney = Math.round(num(uCard.money, 0));
      const uCost = Math.max(1, Math.round(num(params?.cost, 20)));
      if (uMoney < uCost) return okResp(`金钱不足：升级需要 ${uCost}，现有 ${uMoney}`);
      const oldName = str(params?.oldName, "").trim().slice(0, 20);
      if (!oldName) return okResp("缺少 oldName");
      const uRaw = extractJsonObject(str(params?.aiJson, ""));
      if (!uRaw) return okResp("AI 未返回有效升级数据");
      const uFallback = rollForgeItem(oldName, Math.round(num(uCard.level, 1)));
      const uItem = normalizeGeneratedItem(uRaw, uFallback);
      // 移除旧装备
      if (!removeFromPlayerBag(s, oldName, 1)) return okResp(`原装备「${oldName}」不在背包中`);
      patchCard(s, { money: uMoney - uCost });
      addBagItemToCard(s, uItem.name, 1);
      pushEvent(s, `升级装备：${oldName} → ${uItem.name}`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`升级完成！「${uItem.name}」`);
    }

    case "sys_item_dissolve": {
      // ★ 溶解物品：移除物品 → 按品质算法返还材料
      const dName = str(params?.name, "").trim().slice(0, 20);
      if (!dName) return okResp("缺少 name");
      const dRarity = str(params?.rarity, "common");
      const dLv = Math.max(1, Math.round(num(params?.lv, 1)));
      const dHeal = Math.round(num(params?.heal, 0));
      const dIsPill = params?.isPill === true;
      if (!removeFromPlayerBag(s, dName, 1)) return okResp(`「${dName}」不在背包中`);
      const returns = dIsPill
        ? (() => { const r = calcPillDissolveReturns(dHeal); return { 草药: r.herb, 灵芝: r.lingzhi }; })()
        : (() => { const r = calcDissolveReturns(dRarity, dLv); return { 铁矿石: r.ore, 灵石碎屑: r.stone }; })();
      const giveText: string[] = [];
      for (const [k, v] of Object.entries(returns)) {
        const n = Math.round(num(v, 0));
        if (n > 0) { addBagItemToCard(s, k, n); giveText.push(`${k}×${n}`); }
      }
      pushEvent(s, `溶解 ${dName} → ${giveText.join("、") || "无返还"}`);
      void persistSys(context, s).catch(() => {});   // ★ 批次3：落库移出临界区
      return okResp(`溶解完成，获得 ${giveText.join("、") || "无返还"}`);
    }

    default:
      // ★ convoy_* 玩法层拦截（2026-12-04 黑屏整改②）：convoy_init / convoy_drive /
      //   convoy_assemble_segment / convoy_fleet / convoy_shop / convoy_npc / convoy_fork /
      //   convoy_battle / convoy_register_segment 全部交由 convoyMock 在权威 state 上执行
      //   （写 s.__convoyDb 账本 + 把 convoy/fleet/shop/npc/fork/money/battle/rewards
      //   镜像到 state 顶层，convoyStore.onHostState 依赖这些顶层键同步 UI）。
      if (action.startsWith("convoy_")) {
        if (s.phase !== "playing") {
          return { code: 0, message: "select_phase", state: s,
                   response: "请先完成角色选择并点击「开始游戏」。" };
        }
        handleConvoyMock(action, (params || {}) as Record<string, any>, s as any);
        const cvNow = (s as any).convoy as { current?: number } | undefined;
        const respMap: Record<string, string> = {
          convoy_init: "车队编组完成，准备出发",
          convoy_assemble_segment: cvNow ? `路段 #${cvNow.current ?? 0} 拼装完成` : "路段拼装完成",
          convoy_drive: cvNow ? `驶入路段 #${cvNow.current ?? 0}` : "车队已移动",
          convoy_register_segment: "路段登记完成",
          convoy_seg_enter: "路段物资已登记",
          convoy_fleet: "载具状态已更新",
          convoy_shop: "商店结算完成",
          convoy_npc: "NPC 互动完成",
          convoy_fork: "分叉路已生成",
          convoy_battle: "遭遇战结算完成",
        };
        return okResp(respMap[action] || "已执行");
      }
      // ★ 防御：用户聊天消息触发 handle_action 时，若仍处于选人阶段则提示用户先选人开始
      if (s.phase === "select") {
        return { code: 0, message: "select_phase", state: s,
                 response: "请先在左侧面板选择角色并点击「开始」来启动末日车队。" };
      }
      return okResp("");
  }
}

// ★ 热更新机制验证标记 2026-12-22（纯注释，无行为变更）：本行用于验证 dev-host 桩的 entry.js 热更新轮询。
