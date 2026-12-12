// vehicleStore.ts - 末日车队 · 载具车库 / 图纸 / 队伍（设计：md/curr_design/convoy-doomsday/载具功能设计/载具功能设计.md）
//
// 数据权威在前端 pluginData（会话维度）：convoy_vehicles / convoy_blueprints / convoy_squad。
// 现有 convoyMock db.fleet 只是数值账本残留——首启从 state.fleet 镜像导入车库，
// 之后车库为唯一权威（NPC rescue 赠「随行」车由 watchFleetImport 监听导入）。
// 金币扣款不在本模块：宿主 sys_vehicle_pay 权威扣 playerCard.money，App 层等回执后才调本模块改卡。
import { reactive, ref } from "vue";
import { onHostState, sendTick } from "../bridge";
import { keyOutSolidBg, keyOutMagenta } from "./freshStore";
import { loadSpriteAssetData, invalidateSpriteAssetCache } from "../assets";
import { toonflowJsApi } from "../toonflowJsApi";

// ---------- 数据模型 ----------

export interface VehicleSkill {
  id: string;
  name: string;
  desc: string;
  /** 技能附加攻击（普攻/技能结算叠加） */
  atk?: number;
  /** 特殊标记：autopilot=自动驾驶（乘坐时自动巡航） */
  kind?: string;
  /** ★ 2026-12-12 参数卡（用户需求：载具技能可调参数，口径同角色技能 sys_skill_edit）：
   *  power=威力（结算时叠加伤害）；cost=消耗载具 MP；cd=冷却（tick 数，24=2.4s）；
   *  range=melee(2m)/range(4m)；attack_shape=circle/cone（宿主 attack 判定同口径）。 */
  power?: number;
  cost?: number;
  cd?: number;
  range?: "melee" | "range";
  attack_shape?: "circle" | "cone";
  /** ★ 2026-12-12 属性特效（SkillPanel/EffectTypeSelect 同枚举：thunder/fire/heal/shield…空=默认小跳+飘字） */
  effects_type?: string;
}

export interface VehicleCard {
  id: string;
  name: string;
  desc: string;
  kind: string;
  /** 品级（升品 +1）与等级（钳 ≤ 用户卡等级） */
  quality: number;
  level: number;
  hp: number;
  hpMax: number;
  mp: number;
  mpMax: number;
  atk: number;
  def: number;
  /** 状态机三件套（口径同 convoy_vehicle.py） */
  fuel: number;
  durability: number;
  cargoCap: number;
  /** 载具物品（宿主 bag 移入的快照：key/name/icon/count） */
  cargo: Array<{ key: string; name: string; icon?: string; count: number }>;
  skills: VehicleSkill[];
  /** "./images/vehicle_sprites/<id>.png"（预设）或 "asset:<id>"（AI 生成，sprite_asset 外置） */
  image: string;
  imagePrompt?: string;
  /** "user" | npc uid */
  ownerId: string;
  summoned: boolean;
  /** 常态编制 */
  driverPerm: string | null;
  passengersPerm: string[];
  /** 临时（召唤后实际乘坐） */
  driverTemp: string | null;
  passengersTemp: string[];
  blueprintId?: string;
}

export interface VehicleBlueprint {
  id: string;
  name: string;
  desc: string;
  /** AI 图纸参数（kind/属性倾向/技能倾向） */
  params: Record<string, any>;
  /** "asset:<id>"（AI 生图外置引用） */
  image: string;
  createdAt: number;
  /**
   * ★ V3（2026-12-10）生成状态：
   *   generating = AI 还在出参数/实体图（**不可使用**，只显示「生成中」）
   *   done      = 完成，可【详细】【打造】【卖出】
   *   failed    = 失败，显示【重新生成】
   *   缺省（老数据）视为 done。
   */
  status?: "generating" | "done" | "failed";
  /** 失败原因（failed 时给玩家看） */
  error?: string;
  /** 来源：ai = AI 生成池（可卖）；bought = 花金买的已购图纸（不可卖） */
  source?: "ai" | "bought";
}

export interface SquadState {
  /** "user" | npc uid | null（默认无领队） */
  leader: string | null;
  recruited: string[];
}

// ---------- 常量 ----------

/** 设计定稿价目（金币，宿主 sys_vehicle_pay 权威扣款） */
export const VEHICLE_COST = { blueprint: 20, craft: 20, upgrade: 20, reforge: 20, skill: 20 } as const;

/**
 * ★ V3（2026-12-10 用户需求 3）：AI 生成图纸的卖出价。
 *   AI 图纸是免费生成的，卖 10 金 = 半价回收（不制造金币 faucet，也不亏太多）。
 *   已购图纸（花 20 金买的）不可卖。
 */
export const VEHICLE_BP_SELL_PRICE = 10;

/** 油耗口径复刻 convoy_vehicle.py（天气倍率 + 每段基础油耗） */
export const WEATHER_FUEL_MULT: Record<string, number> = {
  晴: 1.0, 昏: 1.0, 晨: 1.0, 阴: 1.0, 雾: 1.1, 夜: 1.2, 沙暴: 1.4, 雨夜: 1.3, 任意: 1.0,
};
export const FUEL_PER_SEG = 6;
const DURABILITY_DAMAGED = 30;

/** 商店预设四车型（pack.json 同口径；图入仓 vue/public + ui 双目录） */
export const VEHICLE_PRESETS: Array<Record<string, any>> = [
  { id: "pickup", name: "皮卡", kind: "皮卡", fuel: 100, durability: 100, cargoCap: 6, desc: "废土最常见的运货皮卡，皮实耐造，载重均衡。" },
  { id: "jeep", name: "吉普", kind: "吉普", fuel: 90, durability: 110, cargoCap: 5, desc: "军用吉普改装甲，耐久出众，越野通过性佳。" },
  { id: "bus", name: "改装巴士", kind: "巴士", fuel: 120, durability: 90, cargoCap: 10, desc: "巴士改的移动堡垒，载重最大，转向笨重。" },
  { id: "motorbike", name: "摩托", kind: "摩托", fuel: 60, durability: 50, cargoCap: 2, desc: "轻量摩托，油耗低跑得快，但一碰就坏。" },
];

/** 车型基础战斗属性（打造/播种时的初始值） */
const KIND_BASE_STATS: Record<string, { hp: number; mp: number; atk: number; def: number }> = {
  皮卡: { hp: 120, mp: 40, atk: 18, def: 12 },
  吉普: { hp: 150, mp: 40, atk: 16, def: 16 },
  巴士: { hp: 210, mp: 50, atk: 12, def: 22 },
  摩托: { hp: 70, mp: 30, atk: 24, def: 6 },
};

/** 随机技能池（20 金重掷来源；含自动驾驶）—— ★ 2026-12-12 参数卡：全技能补战斗参数 */
export const VEHICLE_SKILL_POOL: VehicleSkill[] = [
  { id: "autopilot", name: "自动驾驶", desc: "乘坐无人驾驶时载具自动沿路巡航。", kind: "autopilot" },
  { id: "ram", name: "加固撞角", desc: "撞击类攻击附加伤害。", atk: 8, power: 12, cost: 6, cd: 30, range: "melee", attack_shape: "circle" },
  { id: "horn", name: "威慑汽笛", desc: "鸣笛震慑，攻击附加伤害。", atk: 5, power: 8, cost: 4, cd: 24, range: "melee", attack_shape: "cone" },
  { id: "smoke", name: "烟雾排放", desc: "被围攻时排烟掩护，攻击附加伤害。", atk: 4, power: 6, cost: 5, cd: 40, range: "melee", attack_shape: "circle" },
  { id: "turbo", name: "涡轮增压", desc: "爆发输出，攻击附加伤害。", atk: 10, power: 16, cost: 10, cd: 50, range: "melee", attack_shape: "circle" },
  { id: "plating", name: "附加装甲", desc: "夹层钢板，防御更厚（体现为 def 成长加成）。" },
  { id: "tank", name: "扩容油箱", desc: "油耗更耐（体现为 fuel 上限加成）。" },
  { id: "repairbot", name: "车载维修臂", desc: "行驶中缓慢自修耐久（体现为耐久下限保护）。" },
];

const KEY_GARAGE = "convoy_vehicles";
const KEY_BLUEPRINTS = "convoy_blueprints";
const KEY_SQUAD = "convoy_squad";
/** ★ 已卖 fleet 车墓碑（2026-12-10）：卖出 fleet 卡只删了车库，宿主 __convoyDb.fleet 账本条目还在，
 *   watchFleetImport 下一拍（10Hz）就把它当「新赠车」原样再导入 → 「卖了又回到车库」。
 *   墓碑是保底层（换宿主/动作丢失也防复活）；治本靠 convoy_vehicle_fleet_remove 删账本。 */
const KEY_FLEET_SOLD = "convoy_fleet_sold";

// ---------- 响应式仓库 ----------

export const vehicleRev = ref(0);

export const garage = reactive({
  vehicles: [] as VehicleCard[],
  blueprints: [] as VehicleBlueprint[],
  squad: { leader: null, recruited: [] } as SquadState,
  /** 已卖 fleet 车的原始 fleet id（不含 fleet_ 前缀），导入/播种一律跳过 */
  fleetSold: [] as string[],
  loaded: false,
});

/** 乘坐/驾驶态（App 战斗/移动改判读它） */
export const rideState = reactive({
  vehicleId: null as string | null,
  mode: null as "drive" | "ride" | null,
});

let loading: Promise<void> | null = null;

async function pdGet<T = any>(key: string): Promise<T | null> {
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(key);
    return (v ?? null) as T | null;
  } catch { return null; }
}
async function pdSet(key: string, value: any): Promise<void> {
  try { await toonflowJsApi?.pluginData?.set?.(key, value); } catch { /* 存库失败静默：玩法不阻断 */ }
}

function bump(): void { vehicleRev.value++; }

/** ★ store 层 toast 钩子（App.vue 注册 showToast，避免 store→App 循环依赖） */
let storeToast: ((msg: string) => void) | null = null;
export function registerStoreToast(fn: (msg: string) => void): void { storeToast = fn; }
function storeToastMsg(msg: string): void { try { storeToast?.(msg); } catch { /* noop */ } }
// ★ 2026-12-12 重铸形象失败退款：金币入账权威在 App.vue（gainGold 写玩家卡），
//   store 层通过注册钩子回调，避免循环依赖。
let goldGainFn: ((n: number) => void) | null = null;
export function registerStoreGoldGain(fn: (n: number) => void): void { goldGainFn = fn; }
function gainGoldSafe(n: number): void { try { goldGainFn?.(n); } catch { /* noop */ } }
/** ★ 2026-12-12 载具生图终态钩子（App.vue 注册）：
 *  弹窗的「生成中…」busy 标记要在 done/failed 时立刻清掉——
 *  否则即便生图成功，弹窗仍显示「生成中…」（用户以为卡住）。 */
let vehImgDoneFn: ((ok: boolean, err?: string) => void) | null = null;
export function registerStoreVehImgDone(fn: (ok: boolean, err?: string) => void): void { vehImgDoneFn = fn; }
function vehImgDoneSafe(ok: boolean, err?: string): void { try { vehImgDoneFn?.(ok, err); } catch { /* noop */ } }
let lastBpStateSeenAt = 0;   // convoyVehicleBlueprint pending/done/failed 回包去重（state 常驻字段）
let lastImgSeenAt = 0;   // convoyVehicleImg done/failed 去重（state 常驻字段）

/** ★ 2026-12-12 生图 busy 标记（前端 UI 显示「生成中…/重铸中」）：
 *  - imgBusyId：图纸库补形象（target=图纸 id）
 *  - reforgeBusyId：重铸形象（target=车辆卡 id）→ 车库卡显示「重铸中」徽标
 *  watchVehicleAI done/failed 时统一清除（此前漏清 →「生成中…」卡死不动）。 */
export const imgBusyId = ref("");
export const reforgeBusyId = ref("");

/** 落库（fire-and-forget；三个 key 各存各的） */
export function saveGarage(): void { void pdSet(KEY_GARAGE, JSON.parse(JSON.stringify(garage.vehicles))); }

/**
 * ★ 2026-12-12 载具参数卡（用户需求）：调整载具技能参数（威力/耗MP/冷却/射程/形状）。
 *  车库是前端 pluginData 权威（本文件头注），改卡 + saveGarage 即持久生效；
 *  战斗结算时前端把参数随 tick 的 vehSkill 带给宿主（case "attack" 加成）。
 *  返回是否改动成功（车不存在 / 技能序号越界 → false）。
 */
export function updateVehicleSkill(vehId: string, idx: number, patch: Partial<VehicleSkill>): boolean {
  const card = garage.vehicles.find((v) => v.id === vehId);
  if (!card || !Array.isArray(card.skills) || idx < 0 || idx >= card.skills.length) return false;
  const sk = card.skills[idx];
  if (!sk) return false;
  card.skills[idx] = { ...sk, ...patch };
  saveGarage();
  return true;
}
/** 调整货舱物品数量（参数卡-背包用；count≤0 → 移除该条） */
export function updateVehicleCargoCount(vehId: string, key: string, count: number): boolean {
  const card = garage.vehicles.find((v) => v.id === vehId);
  if (!card || !Array.isArray(card.cargo)) return false;
  const it = card.cargo.find((x) => x.key === key);
  if (!it) return false;
  const n = Math.max(0, Math.round(Number(count) || 0));
  if (n <= 0) card.cargo = card.cargo.filter((x) => x.key !== key);
  else it.count = n;
  saveGarage();
  return true;
}
export function saveBlueprints(): void { void pdSet(KEY_BLUEPRINTS, JSON.parse(JSON.stringify(garage.blueprints))); }
export function saveSquad(): void { void pdSet(KEY_SQUAD, JSON.parse(JSON.stringify(garage.squad))); }
function saveFleetSold(): void { void pdSet(KEY_FLEET_SOLD, JSON.parse(JSON.stringify(garage.fleetSold))); }
/** 记墓碑：该 fleet 车已卖，fleet 导入/播种永远跳过 */
export function markFleetSold(fleetId: string): void {
  const fid = String(fleetId || "").replace(/^fleet_/, "");
  if (!fid || garage.fleetSold.includes(fid)) return;
  garage.fleetSold.push(fid);
  // 墓碑只增不减，cap 200 防长局膨胀
  if (garage.fleetSold.length > 200) garage.fleetSold = garage.fleetSold.slice(-200);
  saveFleetSold();
}

/** 加载车库/图纸/队伍（幂等；进游戏与面板展开都会调） */
export function ensureVehicleStore(): Promise<void> {
  if (garage.loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const [vs, bps, sq, sold] = await Promise.all([
      pdGet<VehicleCard[]>(KEY_GARAGE),
      pdGet<VehicleBlueprint[]>(KEY_BLUEPRINTS),
      pdGet<SquadState>(KEY_SQUAD),
      pdGet<string[]>(KEY_FLEET_SOLD),
    ]);
    if (Array.isArray(vs)) garage.vehicles = vs.filter((v) => v && v.id);
    if (Array.isArray(bps)) garage.blueprints = bps.filter((b) => b && b.id);
    if (Array.isArray(sold)) garage.fleetSold = sold.map(String).filter(Boolean);
    if (sq && typeof sq === "object") {
      garage.squad = { leader: sq.leader ?? null, recruited: Array.isArray(sq.recruited) ? sq.recruited : [] };
    }
    garage.loaded = true;
    normalizeVehicleImages();
    bump();
  })();
  return loading;
}

/**
 * ★ 2026-12-08：车库卡形象图**存量校正**。
 *   背景：早期 makeCard 的兜底按「车 id」查预设表，而按图纸打造的车 id 是派生的
 *   `v_<bpId>_N`，必然查不到 → 硬编码回落 pickup.png → 巴士/摩托/单车全画成皮卡。
 *   已造的存量卡字段已写死旧值，不会因修 makeCard 而自愈，必须在加载后主动校正。
 *   规则：AI 形象图（asset: 引用）与空值之外的「预设图路径」都按车型 kind 重算；
 *   asset: 是 AI 出图（用户花钱生成），必须保留，不覆盖。
 */
function normalizeVehicleImages(): void {
  let touched = false;
  for (const c of garage.vehicles) {
    const img = String(c.image || "");
    if (img.startsWith("asset:")) continue;   // AI 形象图：保留
    const want = presetImageFor(c.kind);
    if (img !== want) { c.image = want; touched = true; }
  }
  if (touched) { saveGarage(); }
}

// ---------- 播种与导入 ----------

function presetImageOf(idOrKind: string): string {
  const hit = VEHICLE_PRESETS.find((p) => p.id === idOrKind || p.kind === idOrKind || p.name === idOrKind);
  return `./images/vehicle_sprites/${hit?.id || "pickup"}.png`;
}

/**
 * ★ 2026-12-08：车卡形象图兜底必须**按车型 kind** 匹配，不能拿车 id 去匹配。
 *   背景：按图纸打造的车 id 是派生的 `v_<bpId>_N`（V3 图纸非消耗品可重复打造），
 *   用车 id 查 VEHICLE_PRESETS 必然落空 → 硬编码回落 pickup.png →
 *   「单车（车型摩托）」的车库卡/实体画成了皮卡。
 *   正确口径：图纸的 AI 形象图（bp.image / asset: 引用）优先 → 没有则按 kind 取预设图。
 * ★ 2026-12-12 用户纠正「高达那辆红车就是兜底」：AI 图纸的 kind 是自由文本
 *   （特种车/机甲/战车…），不在预设表时**不再硬凑 pickup.png**（高达变红皮卡纯属误导）
 *   → 返回 ""，车库卡/图纸库显示 🚗 占位，等【🖼 生成形象】/重铸回填真图。
 */
function presetImageFor(kind: string, fallbackId?: string): string {
  const byKind = VEHICLE_PRESETS.find((p) => p.kind === kind || p.name === kind || p.id === kind);
  if (byKind) return `./images/vehicle_sprites/${byKind.id}.png`;
  // ★ 2026-12-12：kind 不在预设表（AI 自由文本如「特种车/机甲」）→ 返回 ""（🚗 占位），
  //   不再硬凑 pickup.png（高达变红皮卡纯属误导）。fallbackId 只在预设表命中时用。
  if (fallbackId) {
    const byId = VEHICLE_PRESETS.find((p) => p.id === fallbackId);
    if (byId) return `./images/vehicle_sprites/${byId.id}.png`;
  }
  return "";
}

/** 由预设/图纸参数造卡（打造、播种共用） */
export function makeCard(src: Record<string, any>, ownerId = "user"): VehicleCard {
  const kind = String(src.kind || src.name || "皮卡");
  const base = KIND_BASE_STATS[kind] || KIND_BASE_STATS["皮卡"];
  const id = String(src.id || `v_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`);
  return {
    id,
    name: String(src.name || kind),
    desc: String(src.desc || ""),
    kind,
    quality: Number(src.quality || 1),
    level: Number(src.level || 1),
    hp: base.hp, hpMax: base.hp,
    mp: base.mp, mpMax: base.mp,
    atk: base.atk, def: base.def,
    fuel: Math.max(0, Math.min(100, Number(src.fuel ?? 100))),
    durability: Math.max(0, Math.min(100, Number(src.durability ?? 100))),
    cargoCap: Number(src.cargoCap ?? 6),
    cargo: [],
    skills: [],
    image: String(src.image || presetImageFor(kind, id)),
    imagePrompt: src.imagePrompt ? String(src.imagePrompt) : undefined,
    ownerId,
    summoned: false,
    driverPerm: null,
    passengersPerm: [],
    driverTemp: null,
    passengersTemp: [],
    blueprintId: src.blueprintId ? String(src.blueprintId) : undefined,
  };
}

/** 首启播种：车库空时从宿主 fleet 镜像导入（含 pack 覆盖与 NPC 赠车）；仍空用内置预设前两款 */
export function seedGarageIfEmpty(fleet: any[]): void {
  if (garage.vehicles.length) return;
  const alive = (Array.isArray(fleet) && fleet.length ? fleet : VEHICLE_PRESETS.slice(0, 2))
    .filter((f: any) => !f?.id || !garage.fleetSold.includes(String(f.id)));
  const src = alive.length ? alive : VEHICLE_PRESETS.slice(0, 2);
  garage.vehicles = src.map((v: any, i: number) => makeCard({
    id: String(v?.id || `v${i + 1}`),
    name: String(v?.name || `载具${i + 1}`),
    kind: String(v?.kind || v?.name || "皮卡"),
    fuel: v?.fuel, durability: v?.durability, cargoCap: v?.cargoCap,
  }));
  saveGarage();
  bump();
}

let fleetWatchOn = false;
/** 监听宿主 fleet 新增（NPC rescue 赠「随行」车）导入车库 */
export function watchFleetImport(): void {
  if (fleetWatchOn) return;
  fleetWatchOn = true;
  onHostState(({ state }) => {
    const fleet = state?.fleet;
    if (!garage.loaded || !Array.isArray(fleet)) return;
    const known = new Set(garage.vehicles.map((v) => v.id));
    // ★ 已卖墓碑过滤：卖出 fleet 车后宿主账本若还没删（旧 entry.js/动作丢失），不复活
    const fresh = fleet.filter((f: any) => f?.id && !known.has(String(f.id)) && !known.has(`fleet_${f.id}`)
      && !garage.fleetSold.includes(String(f.id)));
    if (!fresh.length) return;
    for (const f of fresh) {
      garage.vehicles.push(makeCard({
        id: `fleet_${f.id}`, name: String(f.name || "随行载具"), kind: String(f.kind || "随行"),
        fuel: f.fuel, durability: f.durability, cargoCap: f.cargoCap,
        desc: "路上伙伴赠予的随行载具。",
      }));
    }
    saveGarage();
    bump();
  });
}

// ---------- 车库 CRUD ----------

export function getVehicle(id: string): VehicleCard | null {
  return garage.vehicles.find((v) => v.id === id) || null;
}
export function updateVehicle(id: string, patch: Partial<VehicleCard>): VehicleCard | null {
  const c = getVehicle(id);
  if (!c) return null;
  Object.assign(c, patch);
  saveGarage();
  bump();
  return c;
}
export function addVehicle(card: VehicleCard): void {
  garage.vehicles.push(card);
  saveGarage();
  bump();
}
export function removeVehicle(id: string): boolean {
  const i = garage.vehicles.findIndex((v) => v.id === id);
  if (i < 0) return false;
  garage.vehicles.splice(i, 1);
  saveGarage();
  bump();
  return true;
}

// ---------- 状态机（口径同 convoy_vehicle.py） ----------

export function vehicleStateOf(c: VehicleCard): "broken" | "damaged" | "running" {
  if (c.durability <= 0 || c.fuel <= 0) return "broken";
  if (c.durability < DURABILITY_DAMAGED) return "damaged";
  return "running";
}

/** 驾驶中进段油耗；返回是否抛锚 */
export function consumeFuelForSegment(c: VehicleCard, weather: string): boolean {
  const mult = WEATHER_FUEL_MULT[String(weather || "")] ?? 1.0;
  c.fuel = Math.max(0, Math.round((c.fuel - FUEL_PER_SEG * mult) * 10) / 10);
  saveGarage();
  bump();
  return c.fuel <= 0;
}

// ---------- 升级四件套（纯函数部分；扣款在 App 层） ----------

/** 升品：quality+1 / level+1 / 属性成长；level 钳 ≤ 用户卡等级 */
export function upgradeQuality(c: VehicleCard, userLevel: number): { ok: boolean; reason?: string } {
  if (c.level >= Math.max(1, userLevel)) return { ok: false, reason: "载具等级不能大于用户等级" };
  c.quality += 1;
  c.level = Math.min(c.level + 1, Math.max(1, userLevel));
  c.hpMax = Math.round(c.hpMax * 1.12);
  c.mpMax = Math.round(c.mpMax * 1.08);
  c.atk = Math.round(c.atk * 1.1);
  c.def = Math.round(c.def * (c.skills.some((s) => s.id === "plating") ? 1.15 : 1.1));
  c.hp = c.hpMax;
  c.mp = c.mpMax;
  saveGarage();
  bump();
  return { ok: true };
}

/** 技能随机（不重复已有） */
export function rerollSkill(c: VehicleCard): VehicleSkill {
  const owned = new Set(c.skills.map((s) => s.id));
  const pool = VEHICLE_SKILL_POOL.filter((s) => !owned.has(s.id));
  const pick = (pool.length ? pool : VEHICLE_SKILL_POOL)[Math.floor(Math.random() * (pool.length ? pool.length : VEHICLE_SKILL_POOL.length))];
  c.skills = [...c.skills, { ...pick }];
  saveGarage();
  bump();
  return pick;
}

/** 物品存入/取出载具（宿主 bag 权威，App 层发 sys_vehicle_cargo 后调本函数改 cargo 快照） */
export function cargoStore(c: VehicleCard, item: { key: string; name: string; icon?: string; count: number }): { ok: boolean; reason?: string } {
  const used = c.cargo.reduce((n, it) => n + it.count, 0);
  if (used + item.count > c.cargoCap) return { ok: false, reason: "载具载重不足" };
  const hit = c.cargo.find((it) => it.key === item.key);
  if (hit) hit.count += item.count;
  else c.cargo.push({ ...item });
  saveGarage();
  bump();
  return { ok: true };
}
export function cargoTake(c: VehicleCard, key: string, count = 1): { ok: boolean; item?: { key: string; name: string; icon?: string; count: number } } {
  const hit = c.cargo.find((it) => it.key === key);
  if (!hit) return { ok: false };
  const take = Math.min(count, hit.count);
  hit.count -= take;
  if (hit.count <= 0) c.cargo = c.cargo.filter((it) => it.key !== key);
  saveGarage();
  bump();
  return { ok: true, item: { key: hit.key, name: hit.name, icon: hit.icon, count: take } };
}

// ---------- 队伍 ----------

export function setSquadLeader(uid: string | null): void {
  garage.squad.leader = uid;
  saveSquad();
  bump();
}
export function recruitUid(uid: string): void {
  if (!garage.squad.recruited.includes(uid)) garage.squad.recruited.push(uid);
  saveSquad();
  bump();
}
export function kickUid(uid: string): void {
  garage.squad.recruited = garage.squad.recruited.filter((x) => x !== uid);
  if (garage.squad.leader === uid) garage.squad.leader = null;
  // 被踢者的常态编制一并清掉
  for (const c of garage.vehicles) {
    if (c.driverPerm === uid) c.driverPerm = null;
    c.passengersPerm = c.passengersPerm.filter((p) => p !== uid);
  }
  saveSquad();
  saveGarage();
  bump();
}

// ---------- 图纸 ----------

export function addBlueprint(bp: VehicleBlueprint): void {
  // ★ V3（2026-12-10）：已购图纸标记 source=bought（弹框里不显示【卖出】——它已花过钱）
  garage.blueprints.push({ ...bp, source: bp.source || "bought", status: bp.status || "done" });
  saveBlueprints();
  bump();
}
/** ★ 2026-12-12 购买图纸占位入库：同 id 已存在 → 覆盖更新（generating→done/failed 状态推进、
 *   params/image 回填、name/desc 编辑），不存在 → 新增。图纸库记录与宿主 doc 对齐。 */
export function upsertBlueprint(bp: VehicleBlueprint): void {
  if (!bp || !bp.id) return;
  const i = garage.blueprints.findIndex((b) => String(b.id) === String(bp.id));
  if (i >= 0) garage.blueprints[i] = { ...garage.blueprints[i], ...bp, source: bp.source || garage.blueprints[i].source || "bought" };
  else garage.blueprints.push({ ...bp, source: bp.source || "bought", status: bp.status || "done" });
  saveBlueprints();
  bump();
}
export function getBlueprint(id: string): VehicleBlueprint | null {
  return garage.blueprints.find((b) => b.id === id) || null;
}
/**
 * ★ V3（2026-12-10）：打造成功后消耗这张图纸（从已购图纸库移除）。
 *   图纸是「组装说明书」——打造完即消耗，否则同一张图纸能无限打造（20 金/辆）。
 */
export function removeBlueprint(id: string): boolean {
  const i = garage.blueprints.findIndex((b) => String(b.id) === String(id));
  if (i < 0) return false;
  garage.blueprints.splice(i, 1);
  saveBlueprints();
  bump();
  return true;
}

// ---------- 图纸池（V3 2026-12-10：商店「图纸打造」弹框，AI 批量生成多张图纸供挑选） ----------

export const bpPool = reactive({
  items: [] as VehicleBlueprint[],
  status: "" as "" | "pending" | "done" | "failed",
  error: "",
});
export const bpPoolRev = ref(0);

/** 图纸状态归一：老数据（无 status）视为 done */
export function bpStatusOf(bp: any): "generating" | "done" | "failed" {
  const s = String(bp?.status || "");
  if (s === "generating" || s === "failed") return s;
  return "done";
}

/** 读图纸池（pluginData convoy_bp_pool） */
export async function loadBpPool(): Promise<void> {
  try {
    const v = await toonflowJsApi?.pluginData?.get?.("convoy_bp_pool");
    const arr = Array.isArray(v?.blueprints) ? v.blueprints : Array.isArray(v) ? v : [];
    bpPool.items = arr.filter((b: any) => b && b.id && b.name);
  } catch { /* 无池照常空态 */ }
  bpPoolRev.value++;
}
/** 存图纸池（选定/编辑后的回写） */
export function saveBpPool(): void {
  void toonflowJsApi?.pluginData?.set?.("convoy_bp_pool", { version: 2, blueprints: JSON.parse(JSON.stringify(bpPool.items)) });
}
/** 请求 AI 生成图纸池（宿主 ai_vehicle_blueprint_pool；结果靠 startBpPoolWatch 轮询） */
export function requestBpPool(count = 5): void {
  bpPool.status = "pending";
  bpPool.error = "";
  bpPoolRev.value++;
  sendTick("ai_vehicle_blueprint_pool", { count });
  // ★ 立即开轮询（不等 state 回包——见 startBpPoolWatch 注释里的原因）
  startBpPoolWatch();
}

/**
 * ★ V3（2026-12-10）：图纸池轮询。
 *   后端是「占位先入库 → 逐条补参数/实体图」，每条完成即回写 pluginData，
 *   前端靠轮询看到逐条推进（generating → done / failed）。
 *   只要还有条目处于 generating 就继续轮询，全部终结则停。
 *
 *   ★ 为什么必须轮询而不能只等 state 回包：
 *     entry.ts 的 `void (async () => {...})()` 在 handle_action 返回**之后**才写
 *     state，而每拍 tick 都会从 prev 重建 state → 迟到的写入会丢，前端收不到
 *     done/failed 推送。pluginData 是权威且即时可读的，所以改为轮询它。
 */
let bpPoolTimer: number | null = null;
/** 轮询最长兜底时长（后端整体挂住时不让定时器永远跑） */
const BP_POOL_WATCH_MAX_MS = 180000;
let bpPoolWatchStart = 0;

export function startBpPoolWatch(): void {
  if (bpPoolTimer != null) return;
  bpPoolWatchStart = Date.now();
  const tick = async (): Promise<void> => {
    await loadBpPool();
    const busy = bpPool.items.some((b) => bpStatusOf(b) === "generating");
    if (!busy || Date.now() - bpPoolWatchStart > BP_POOL_WATCH_MAX_MS) {
      stopBpPoolWatch();
      // 轮询结束仍无任何条目 = 后端整体失败（如 LLM 额度耗尽）→ 明确报错
      if (!bpPool.items.length && bpPool.status === "pending") {
        bpPool.status = "failed";
        bpPool.error = "AI 生成失败（可能是模型额度不足或超时），请稍后重试";
        bpPoolRev.value++;
      }
      return;
    }
  };
  bpPoolTimer = window.setInterval(() => { void tick(); }, 1200);
  void tick();
}
export function stopBpPoolWatch(): void {
  if (bpPoolTimer != null) { window.clearInterval(bpPoolTimer); bpPoolTimer = null; }
}

/** 卖出图纸：从池里移除（图纸池是 AI 生成池，卖出即销毁） */
export function removeBpFromPool(id: string): boolean {
  const i = bpPool.items.findIndex((b) => String(b.id) === String(id));
  if (i < 0) return false;
  bpPool.items.splice(i, 1);
  saveBpPool();
  bpPoolRev.value++;
  return true;
}

/** 单条图纸重生成（宿主 ai_vehicle_blueprint_regen） */
export function regenBp(id: string): void {
  const b = bpPool.items.find((x) => String(x.id) === String(id));
  if (b) {
    b.status = "generating";
    b.error = "";
    bpPoolRev.value++;
  }
  sendTick("ai_vehicle_blueprint_regen", { id });
  // ★ 立即开轮询等这条图纸的参数/实体图回写
  startBpPoolWatch();
}

// ---------- 乘坐/驾驶 ----------

export function enterRide(vehicleId: string, mode: "drive" | "ride", who: string): void {
  const c = getVehicle(vehicleId);
  if (!c) return;
  rideState.vehicleId = vehicleId;
  rideState.mode = mode;
  if (mode === "drive") c.driverTemp = who;
  else if (!c.passengersTemp.includes(who)) c.passengersTemp = [...c.passengersTemp, who];
  c.summoned = true;
  saveGarage();
  bump();
}
export function exitRide(): void {
  const c = rideState.vehicleId ? getVehicle(rideState.vehicleId) : null;
  if (c) {
    c.driverTemp = null;
    c.passengersTemp = [];
    saveGarage();
  }
  rideState.vehicleId = null;
  rideState.mode = null;
  bump();
}

/** 载具实体 id 与解析（客户端权威前缀 veh_，见 App.vue 回包保留集） */
export function vehEntityId(cardId: string): string { return `veh_${cardId}`; }
export function parseVehEntity(entityId: string): string | null {
  const m = /^veh_(.+)$/.exec(String(entityId || ""));
  return m ? m[1] : null;
}

// ---------- AI 回包消费（图纸 / 形象图；consent 由 App 层消费） ----------

let aiWatchOn = false;
/** 已处理过的图纸池回包时间戳（state 里该字段常驻，需去重避免每拍重复拉池/开轮询） */
let lastPoolSeenAt = 0;
/* ---------- ★ 2026-12-12 载具生图回包：state 镜像 + pluginData 真回包 ----------
 * 宿主 ai_vehicle_image 是 fire-and-forget：state 里的 convoyVehicleImg 只停在 pending
 * （实测生图 10s 就完成，前端却一直转圈）。真回包落 pluginData
 * `convoy_vehicle_img_status:<reqId>`，前端轮询取终态（与 NPC 形象同款口径）。 */

/** ★ 载具形象存量修复：图库里 source=veh_ai 的条目若是品红底 → 抠透明并覆盖同名资产。
 *  （与 NPC 面板 repairGalleryMagenta 同款；修用户 2026-12-12 报的「粉红背景的车」）
 *  返回被修复的资产 id 列表（调用方据此清图片缓存）。 */
export async function repairVehicleGalleryMagenta(entries: any[]): Promise<string[]> {
  const fixed: string[] = [];
  for (const g of (Array.isArray(entries) ? entries : [])) {
    if (String(g?.source || "") !== "veh_ai") continue;
    const ref = String(g?.image || "");
    if (!ref.startsWith("asset:")) continue;
    const aid = ref.slice("asset:".length);
    try {
      const raw = String((await loadSpriteAssetData(aid)) || "");
      if (!raw.startsWith("data:")) continue;
      const cut = await keyOutSolidBg(raw, true);   // 保分辨率
      if (!cut.startsWith("data:") || cut === raw) continue;
      await pdSet(`sprite_asset:${aid}`, { dataUrl: cut, source: "veh_cut", createdAt: Date.now() });
      // ★ 本地缓存也要作废，否则缩略图/预览仍显示旧的品红底图
      invalidateSpriteAssetCache(aid);
      notifyVehSpriteChanged();   // 广播：面板清自己的缩略图缓存
      fixed.push(aid);
    } catch { /* 单张失败不阻断其余 */ }
  }
  return fixed;
}

/** ★ 载具形象被修复（抠透明/换图）时广播，让各面板清掉自己的图片缓存。
 *  场景：资产内容换了但模块级 spriteAssetCache / 面板 thumbCache 仍持旧图
 *  → 缩略图还是旧的品红底（用户 2026-12-12 报「选用后载具头像没变化」）。 */
let vehSpriteChangedFn: (() => void) | null = null;
export function registerStoreVehSpriteChanged(fn: () => void): void { vehSpriteChangedFn = fn; }
export function notifyVehSpriteChanged(): void { try { vehSpriteChangedFn?.(); } catch { /* noop */ } }

/** ★ 载具形象抠图：asset: 引用 → 拉原图 → 键控去品红 → 覆盖同名资产。
 *  mattingMode：
 *   chroma  = 宿主**没抠图**（纯品红底原图）→ 必须做色键，且保留原分辨率
 *   backend = 宿主已抠过 → 只清残余品红（压缩到 128 也可接受）
 */
async function cutVehicleSpriteMagenta(ref: string, mattingMode?: string): Promise<void> {
  if (!ref.startsWith("asset:")) return;
  const aid = ref.slice("asset:".length);
  try {
    // ★ 竞态兜底：done 回包与资产落库几乎同时，此刻可能还读不到图 →
    //   重试 3 次（每次间隔 400ms），读不到就放弃（下一轮弹窗打开时还会再修）。
    let raw = "";
    for (let i = 0; i < 3; i++) {
      raw = String((await loadSpriteAssetData(aid)) || "");
      if (raw.startsWith("data:")) break;
      if (i < 2) await new Promise((r) => window.setTimeout(r, 400));
    }
    if (!raw.startsWith("data:")) return;
    // ★ 两种模式都用色键兜底（keepSize 保分辨率）：
    //   chroma  = 宿主没抠图 → 必须前端色键
    //   backend = 宿主用了人像分离模型，对**载具**这类非人物目标基本判不出前景
    //             （实测：1024px 图透明 0、品红 82 万像素）→ 前端色键才有实效
    const cut = await keyOutMagenta(raw, true);
    if (!cut.startsWith("data:") || cut === raw) return;
    await pdSet(`sprite_asset:${aid}`, { dataUrl: cut, source: "veh_cut", createdAt: Date.now() });
    invalidateSpriteAssetCache(aid);
    notifyVehSpriteChanged();   // 广播：面板清自己的缩略图缓存
    bump();
  } catch { /* 单张失败不阻断其余 */ }
}

/** 形象生成成功：把图回填到图纸/车辆卡，清 busy 标记，提示用户 */
function handleVehicleImgDone(img: any): void {
  const refStr = String(img.ref || "");
  const targetId = String(img.target || "");
  if (!refStr) return;
  // busy 标记清除（补图按图纸 id；重铸按车辆卡 id）
  if (imgBusyId.value && imgBusyId.value === targetId) imgBusyId.value = "";
  if (reforgeBusyId.value && reforgeBusyId.value === targetId) reforgeBusyId.value = "";
  const bp = garage.blueprints.find((b) => b.id === targetId);
  if (bp) { bp.image = refStr; saveBlueprints(); bump(); }
  // ★ 2026-12-10 用户报「载具的图片没有根据实体形象显示」：车 id 是按图纸派生的
  //   （craftVehicleId → v_<bpId>_1/_2…，V3 图纸非消耗品改造），原 getVehicle(targetId)
  //   用图纸 id 找车**永远找不到** → AI 实体图生成完后车库卡停在预设兜底图。
  //   改按 blueprintId 反查该图纸的**所有**车一起回填（同一图纸可打造多辆）。
  //   ★ 2026-12-12 再修：**重铸形象**上报的 target=车辆卡 id（App.vue onSysVehReforge
  //     sendTick target:id），blueprintId===target 永远 false → 重铸出的新形象从不落地
  //     （用户「重铸只提示等、没下文」的根因之一）。补 c.id===targetId 匹配。
  let touched = false;
  for (const c of garage.vehicles) {
    if ((c.id === targetId || c.blueprintId === targetId) && c.image !== refStr) {
      c.image = refStr; touched = true;
    }
  }
  if (touched) { saveGarage(); bump(); }
  // ★ 2026-12-12 抠图兜底（与 NPC 形象同款）：宿主 matting 常留大片品红底
  //   （实测透明 58% 仍有 6.7 万品红像素 → 用户看到粉红背景的车）。
  //   这里前端再键控一次并**覆盖同名资产**（sprite_asset:<id>），
  //   图库条目与车卡引用不用改，全部引用处一起透明。
  void cutVehicleSpriteMagenta(refStr, String((img as any).mattingMode || "backend"));
  const named = garage.vehicles.find((c) => c.id === targetId)
    || garage.vehicles.find((c) => c.blueprintId === targetId)
    || garage.blueprints.find((b) => b.id === targetId);
  storeToastMsg(`「${String(named?.name || targetId || "载具")}」新形象已生成`);
  vehImgDoneSafe(true);
}

/** 形象生成失败：清 busy 标记 + 退款（重铸带 cost）+ 提示原因 */
function handleVehicleImgFailed(img: any): void {
  // busy 标记清除（失败也要清，否则「生成中…」卡死）
  imgBusyId.value = "";
  reforgeBusyId.value = "";
  // ★ 2026-12-12 失败不再静默：重铸带 cost → 前端退款；补形象（免费）只提示
  const refund = Math.max(0, Math.round(Number((img as any).cost || 0)));
  if (refund > 0) void gainGoldSafe(refund);
  const reason = String((img as any).error || "");
  vehImgDoneSafe(false, reason);
  storeToastMsg(refund > 0
    ? `形象生成失败${reason ? `（${reason}）` : "（AI 超时/出错）"}，${refund} 金已退还`
    : `形象生成失败${reason ? `：${reason}` : "（AI 超时/出错），可稍后再试"}`);
}

/** 正在轮询的 reqId 集合（去重，避免每拍重复起轮询） */
const vehicleImgReqs = new Set<string>();
/** reqId → 已处理终态（去重：state 与 pluginData 两路都会送来同一份） */
const vehicleImgDone = new Set<string>();
/** 轮询超时（生图 150s 兜底；超时按失败处理并退款） */
const VEH_IMG_TIMEOUT_MS = 180000;

/** 轮询 pluginData 取生图终态（每 2s 一次，直到 done/failed/超时）
 *  ★ 导出给 App.vue 主动调用（前端发完请求立刻开轮询，不等 state 回推 reqId） */
export async function watchVehicleImgReq(reqId: string): Promise<void> {
  if (!reqId || vehicleImgReqs.has(reqId) || vehicleImgDone.has(reqId)) return;
  vehicleImgReqs.add(reqId);
  const t0 = Date.now();
  const key = `convoy_vehicle_img_status:${reqId}`;
  while (vehicleImgReqs.has(reqId)) {
    const st: any = await pdGet<any>(key);
    if (st && typeof st === "object") {
      const status = String(st.status || "");
      if (status === "done" && st.ref) {
        vehicleImgReqs.delete(reqId);
        vehicleImgDone.add(reqId);
        lastImgSeenAt = Number(st.at || 0) || Date.now();
        handleVehicleImgDone(st);
        return;
      }
      if (status === "failed") {
        vehicleImgReqs.delete(reqId);
        vehicleImgDone.add(reqId);
        lastImgSeenAt = Number(st.at || 0) || Date.now();
        handleVehicleImgFailed(st);
        return;
      }
    }
    // 超时兜底：宿主没给终态 → 按失败处理（清 busy + 退款），别让用户一直等
    if (Date.now() - t0 > VEH_IMG_TIMEOUT_MS) {
      vehicleImgReqs.delete(reqId);
      vehicleImgDone.add(reqId);
      handleVehicleImgFailed({ status: "failed", error: "生成超时（宿主 AI 通道无回包）" });
      return;
    }
    await new Promise<void>((r) => window.setTimeout(r, 2000));
  }
}

export function watchVehicleAI(): void {
  if (aiWatchOn) return;
  aiWatchOn = true;
  onHostState(({ state }) => {
    // 形象图（图纸图/重铸共用）：ref = "asset:<id>"（宿主 putSpriteAsset 外置）
    const img = state?.convoyVehicleImg;
    if (img && typeof img === "object") {
      const at = Number(img.at || 0);
      // ★ 2026-12-12 state 里的 pending 永远不变（fire-and-forget 回包推不出去，
      //   实测生图 10s 就完成、前端仍一直转圈）→ 记下 reqId 交给 pluginData 轮询。
      if (img.status === "pending" && img.reqId) {
        void watchVehicleImgReq(String(img.reqId));
      }
      // ★ 2026-12-12 修「重铸形象没下文」：state 里该字段常驻（每拍都推），
      //   done/failed 都要用 at 去重，否则 toast 每拍刷屏。
      if (img.status === "done" && img.ref && at && at !== lastImgSeenAt) {
        lastImgSeenAt = at;
        handleVehicleImgDone(img);
      } else if (img.status === "failed" && at && at !== lastImgSeenAt) {
        lastImgSeenAt = at;
        handleVehicleImgFailed(img);
      }
    }
    // 图纸购买回包：ref = pluginData key（convoy_vblueprint:<id>）。
    // ★ 2026-12-12 用户定调「购买了就增加图纸记录，不管是否已生成实体形象图」：
    //   pending → 立即拉占位 doc（status=generating）入图纸库（立刻看到「⏳ 生成中」）；
    //   done → 拉 doc upsert（params/image 回填，同 id 覆盖——此前 known 就跳过，
    //     占位记录永远停在 generating）；failed → 本地记录标 failed（显示【重新生成】）。
    const bpr = state?.convoyVehicleBlueprint;
    if (bpr && typeof bpr === "object") {
      const at2 = Number(bpr.at || 0);
      if (at2 && at2 !== lastBpStateSeenAt) {
        lastBpStateSeenAt = at2;
        const bpId = String(bpr.id || "");
        const bpRef = String(bpr.ref || "");
        if ((bpr.status === "pending" || bpr.status === "done") && bpRef) {
          void (async () => {
            try {
              const doc = await pdGet<VehicleBlueprint>(bpRef);
              if (doc && doc.id) upsertBlueprint(doc);
            } catch { /* 拉取失败：下拍回包还在（at 去重会挡），占位等 doc 写完再推 */ }
          })();
        } else if (bpr.status === "failed") {
          // 本地占位/旧记录标 failed（图纸库显示失败 + 【🔄 重新生成】）
          const local = garage.blueprints.find((b) => b.id === bpId);
          if (local && local.status !== "failed") {
            local.status = "failed";
            (local as any).error = "图纸生成失败（AI 超时/出错）";
            saveBlueprints();
          }
          bump();
          storeToastMsg(`图纸生成失败（AI 超时），${Number(bpr.refund || 0)} 金已退还`);
        }
      }
    }
    // 图纸池回包（V3 2026-12-10）：convoyVehicleBlueprintPool done → 拉全量图纸池
    //   ★ done 只代表「占位记录已入库」；真正的逐条参数/实体图由轮询看（startBpPoolWatch）。
    //   ★ state 里的这字段会**一直留在 state 里**（每拍都推），故用 at 时间戳去重：
    //     否则每拍都会重复 loadBpPool + 重复开轮询。
    const pool = state?.convoyVehicleBlueprintPool;
    if (pool && typeof pool === "object") {
      const at = Number(pool.at || 0);
      // 同一份回包已处理过 → 跳过（不是 return：后面还有别的处理器）
      if (!at || at !== lastPoolSeenAt) {
        if (at) lastPoolSeenAt = at;
        if (pool.status === "done") {
          bpPool.status = "done";
          bpPool.error = "";
          bpPoolRev.value++;
          void loadBpPool();
          startBpPoolWatch();
        } else if (pool.status === "failed") {
          bpPool.status = "failed";
          bpPool.error = String(pool.error || "图纸池生成失败");
          bpPoolRev.value++;
        }
      }
    }
  });
}
