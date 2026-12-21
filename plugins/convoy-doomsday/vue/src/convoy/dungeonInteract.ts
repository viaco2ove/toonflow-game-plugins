/**
 * dungeonInteract.ts —— 副本交互对象的**类型化**（2026-12-18 用户需求）
 * ================================================================
 * 用户需求（副本内可交互对象）：
 *   · 乘客 → 对话
 *   · 报纸 → 对话（内容=从报纸/新闻灯读到的内容）
 *   · 广告 → 对话（内容=从广告牌读到的内容）
 *   · 食物 → 拾取食物类物品（效果类似宝箱）
 *   · 饮料 → 拾取饮料类物品（效果类似宝箱）
 *
 * 之前 design.interact 只有 {kind, desc} → 宿主一律按「探查」处理（给一段描述），
 * 食物/饮料拿不到物品、报纸/广告也没有可读的内容。
 *
 * 这里给 interact 条目补齐三个字段：
 *   type  : "dialog"（说话/可读） | "loot"（拾取） | "explore"（普通探查，默认）
 *   say   : type=dialog 时显示的内容
 *   items : type=loot 时掉落的物品 [{name, qty}]
 *
 * 判定优先级：
 *   ① AI 明确给了 type → 用 AI 的；
 *   ② 条目已带明确 action（story/truth/choice/toggle…）→ **不做类型推断**
 *      （否则「茶杯」这类剧情点会被「茶」字命中饮料规则 → 变成拾取 → 剧情不推进）；
 *   ③ 否则按 kind 关键词推断（老档兼容）；**未命中 → explore**
 *      （普通探查点必须保留原语义：给描述 + 首次给线索物品 + 受 touch 规则约束）。
 */

/** 交互对象类型
 *   dialog = 对话/可读（乘客/报纸/广告…）｜loot = 拾取（食物/饮料…）｜explore = 普通探查（默认）
 *   ★ explore 必须保留：普通探查点要给描述 + 首次给线索物品 + 受 touch 规则约束。 */
export type DungeonInteractType = "dialog" | "loot" | "explore";

export interface DungeonInteractItem {
  name: string;
  qty: number;
}

export interface DungeonInteract {
  kind: string;
  type: DungeonInteractType;
  desc: string;
  /** dialog：内容文本 */
  say: string;
  /** loot：掉落物 */
  items: DungeonInteractItem[];
  /** 宿主动作（explore / loot / toggle / truth / …）—— loot 型强制 loot */
  action: string;
  /** 原始条目（保留） */
  raw?: any;
}

/** ★ 关键词 → 类型/默认内容（用户点名的五类在前） */
interface KindRule {
  type: DungeonInteractType;
  /** 命中关键词 */
  keys: string[];
  /** 默认内容（dialog） */
  say?: string;
  /** 默认掉落（loot） */
  items?: DungeonInteractItem[];
  /** 按钮动词 */
  verb?: string;
}

const KIND_RULES: KindRule[] = [
  {
    type: "dialog",
    keys: ["乘客", "人", "乘客区", "司机", "乘务"],
    say: "他抬起头看了你一眼，又低下去：「这趟车不开的。你要去哪儿？」",
    verb: "💬 交谈",
  },
  {
    type: "dialog",
    // ★ 不收单独的「灯」——「灯箱/广告灯」属于广告（下一条规则），不能拿报纸文案
    keys: ["报", "新闻", "刊", "杂志", "报纸架", "旧报"],
    say: "报纸已经发黄。头版写着停运通知，落款日期是三个月前；旁边的新闻灯忽明忽暗，还在滚最后一条。",
    verb: "📰 阅读",
  },
  {
    type: "dialog",
    keys: ["广告", "海报", "灯箱", "招贴", "车身广告"],
    say: "广告牌上只剩半句：「末班车·送你到该去的地方——」后面的字被人撕掉了。",
    verb: "📢 查看",
  },
  {
    type: "loot",
    keys: ["食", "粮", "餐", "饭", "罐", "面包", "饼干", "剩菜"],
    items: [{ name: "干粮", qty: 1 }],
    verb: "🍎 拾取",
  },
  {
    type: "loot",
    keys: ["吧台", "柜台", "水吧", "饮料柜"],
    items: [{ name: "咖啡", qty: 1 }],
    verb: "🥤 拾取",
  },
  {
    type: "loot",
    keys: ["饮", "水", "瓶", "咖啡", "茶", "汤", "暖水"],
    items: [{ name: "矿泉水", qty: 1 }],
    verb: "🥤 拾取",
  },
];

/** 按 kind 猜类型与默认内容 */
function ruleOf(kind: string): KindRule | null {
  const k = String(kind || "");
  if (!k) return null;
  for (const r of KIND_RULES) {
    if (r.keys.some((x) => k.indexOf(x) >= 0)) return r;
  }
  return null;
}

/** 归一化一个 interact 条目（补齐 type / say / items） */
export function normalizeInteract(it: any): DungeonInteract {
  const kind = String(it?.kind || "痕迹");
  const rule = ruleOf(kind);
  const rawType = String(it?.type || "").toLowerCase();
  // ★ 2026-12-18：条目**已带明确 action**（story/truth/choice/toggle…）→ 不做类型推断，
  //   否则「茶杯」（剧情点）会被「茶」字命中饮料规则 → 变成拾取（回归：剧情不再推进）。
  const rawAction = String(it?.action || "");
  const actionGiven = !!rawAction && rawAction !== "explore";
  let type: DungeonInteractType = rawType === "loot" ? "loot"
    : rawType === "dialog" ? "dialog"
    : (actionGiven ? "explore" : (rule?.type || "explore"));
  const rawItems: any[] = Array.isArray(it?.items) ? it.items : [];
  const items: DungeonInteractItem[] = rawItems
    .map((x: any) => ({ name: String(x?.name || "").slice(0, 16), qty: Math.max(1, Math.round(Number(x?.qty ?? x?.count ?? 1))) }))
    .filter((x: any) => x.name);
  const say = String(it?.say || it?.text || "").slice(0, 200) || (type === "dialog" ? (rule?.say || "") : "");
  // ★ 明确 action 优先；只有「无 action / explore」才按类型决定 loot
  let action = actionGiven ? rawAction : (type === "loot" ? "loot" : "explore");
  // explore 型既不给 say 也不给 items（普通探查：宿主给描述 + 首次给线索物品）
  if (type === "explore") { /* 保持 explore 语义 */ }
  return {
    kind,
    type,
    desc: String(it?.desc || "").slice(0, 120),
    say,
    items: items.length ? items : (type === "loot" ? (rule?.items || []) : []),
    action,
    raw: it,
  };
}

/** 批量归一化 */
export function normalizeInteracts(list: any): DungeonInteract[] {
  return (Array.isArray(list) ? list : []).map(normalizeInteract);
}

/** 交互按钮的动词（按类型/关键词）
 *  ★ 前端传进来的对象里字段名是 name（地图对象名），也兼容 kind（设计单字段）。 */
export function interactVerb(n: DungeonInteract | any): string {
  const kind = String(n?.kind || n?.name || "");
  const rule = ruleOf(kind);
  const t = String(n?.type || "");
  if (t === "loot" || (t !== "dialog" && t !== "explore" && rule?.type === "loot")) return rule?.verb || "📦 拾取";
  if (t === "dialog" || (t !== "explore" && t !== "loot" && rule?.type === "dialog")) return rule?.verb || "🔍 探查";
  return "🔍 探查";
}

/** 交互点属于哪一类（给 UI/宿主统一口径） */
export function interactTypeOf(n: any): DungeonInteractType {
  return normalizeInteract({ ...n, kind: n?.kind || n?.name || "" }).type;
}
