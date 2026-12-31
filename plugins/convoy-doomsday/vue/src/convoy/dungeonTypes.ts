/**
 * dungeonTypes.ts —— 副本类型矩阵 + 生成方式枚举（2026-12-14）
 * ============================================================
 * 设计文档：md/curr_design/convoy-doomsday/副本/副本设计.详细.md §1.1 / §5
 *
 * 「类型 → 子类型」矩阵（副本设计.md §「副本类型」原文）：
 *   剧情副本：任务副本 / 纯剧情副本 / 诡异副本
 *   空间副本：驾驶舱 / 存储仓 / 乘客仓 / 活动仓 / 营地 / 基地 / 个人异空间 / 别墅 / 小区 / 商店 / 餐馆 / 咖啡店
 *
 * 「生成方式」沿用路段的口径（路段.生成模式.md），并**新增 agent图**：
 *   agent_img = 先生成 16:9 原型插画，再切图成图集，拼成副本地图（复刻路段 V2 的 proto 链路）。
 */

export interface DungeonSubtype {
  id: string;
  label: string;
  /** 题材提示（写进生成 prompt / 原型插画 prompt） */
  theme: string;
  /** 该子类型的房间尺寸倾向 */
  size?: "small" | "medium" | "large";
}

export interface DungeonKindDef {
  id: "story" | "space";
  label: string;
  hint: string;
  subtypes: DungeonSubtype[];
}

export const DUNGEON_KINDS: DungeonKindDef[] = [
  {
    id: "story",
    label: "剧情副本",
    hint: "有目标、有结算：进去一趟有产出（清怪 / 取物 / 看剧情）。",
    subtypes: [
      { id: "quest", label: "任务副本", theme: "任务目标、物资与守卫", size: "medium" },
      { id: "pure_story", label: "纯剧情副本", theme: "剧情演出与对话场景", size: "small" },
      { id: "weird", label: "诡异副本", theme: "规则怪谈、异常实体与迷雾", size: "medium" },
    ],
  },
  {
    id: "space",
    label: "空间副本",
    hint: "常驻场所：不占储存位名额，但内容存数据库；可反复进出、邀请角色互动。",
    subtypes: [
      { id: "cockpit", label: "驾驶舱", theme: "载具驾驶位、仪表盘与杂物", size: "small" },
      { id: "cargo", label: "存储仓", theme: "货架、货箱与载重空间", size: "medium" },
      { id: "passenger", label: "乘客仓", theme: "座位、行李与乘客", size: "small" },
      { id: "activity", label: "活动仓", theme: "改装活动空间、桌椅与灯", size: "small" },
      { id: "camp", label: "营地", theme: "车队落脚点、帐篷与篝火", size: "medium" },
      { id: "base", label: "基地", theme: "据点、设施与仓库", size: "large" },
      { id: "personal", label: "个人异空间", theme: "玩家私人的储物与回忆空间", size: "small" },
      { id: "villa", label: "别墅", theme: "独栋住宅、客厅与卧室", size: "medium" },
      { id: "community", label: "小区", theme: "住宅小区、楼道与院墙", size: "large" },
      { id: "shop", label: "商店", theme: "货架、柜台与讨价还价", size: "medium" },
      { id: "restaurant", label: "餐馆", theme: "餐桌、灶台与食客", size: "medium" },
      { id: "cafe", label: "咖啡店", theme: "吧台、座位与咖啡机", size: "small" },
    ],
  },
];

/** 找子类型定义 */
export function findSubtype(kindId: string, subtypeId: string): DungeonSubtype | null {
  const k = DUNGEON_KINDS.find((x) => x.id === kindId);
  if (!k) return null;
  return k.subtypes.find((s) => s.id === subtypeId) || null;
}

/* ============================================================
   ★ 诡异副本内核（2026-12-15）—— 从 dungeonWeird.ts 转出
   （设计文档：诡异副本.增强.v2.详细.md §2）
   ============================================================ */
export {
  WEIRD_ORIGINS,
  WEIRD_RULE_RECIPES,
  WEIRD_THEME_RULES,
  WEIRD_FALLBACK_RULES,
  WEIRD_RANK_ORDER,
  WEIRD_RANK_COLOR,
  WEIRD_SCORE_MIN,
  standardEndings,
  scoreWeird,
  ruleCarrierOk,
  fillRuleDefaults,
  themeRulesFor,
  originDefFor,
  weirdTemplates,
} from "./dungeonWeird";
export type {
  WeirdSpec,
  WeirdSetting,
  WeirdRuleSpec,
  WeirdTruth,
  WeirdBoss,
  WeirdMob,
  WeirdNpc,
  WeirdArea,
  WeirdEnding,
  WeirdStory,
  WeirdPhase,
  WeirdScore,
  WeirdOriginDef,
  WeirdTemplate,
} from "./dungeonWeird";
import { WEIRD_ORIGINS } from "./dungeonWeird";

/** 全部子类型（扁平）——用于预制图批量生成与地图集清单 */
export function allSubtypes(): Array<{ kind: string; subtype: DungeonSubtype }> {
  const out: Array<{ kind: string; subtype: DungeonSubtype }> = [];
  for (const k of DUNGEON_KINDS) for (const s of k.subtypes) out.push({ kind: k.id, subtype: s });
  return out;
}

/* ============================================================
   生成方式
   ============================================================ */
export type DungeonGenMode = "auto" | "agent" | "agent_img" | "preset" | "sample" | "fallback";

/* ============================================================
   ★ 背景图视角类型（2026-12-22 副本背景图.设计.md）
   ------------------------------------------------------------
   副本背景图 = agent_img 模式的 16:9 原型插画。视角类型决定
   生图提示词里的机位/投影描述；宿主按前端解析出的 prompt 拼接。
   ============================================================ */
export interface DungeonViewType {
  value: string;
  label: string;
  /** 写进原型插画 prompt 的视角描述 */
  prompt: string;
}

/** 副本背景图（原型插画）的视角类型，default = bird_eye_view（鸟瞰图） */
export const DUNGEON_VIEW_TYPES: DungeonViewType[] = [
  {
    value: "bird_eye_view",
    label: "鸟瞰图",
    prompt: "鸟瞰视角，高空斜向下俯视，能同时看到场景顶面、地面和部分立面，空间关系清晰、有纵深感；整幅为房间地面布局，家具器物比例真实，人物是环境小景",
  },
  {
    value: "high_angle_overhead",
    label: "高角度斜俯视",
    prompt: "高机位斜俯视，相机位于场景上方并向下倾斜，可见桌面、地面和人物上半身，保留部分立面与环境细节；地面布局与家具位置清晰，人物器物比例协调",
  },
  {
    value: "top_down",
    label: "正俯视 / 垂直俯视",
    prompt: "正上方垂直俯视，接近90度顶视，主要呈现地面、桌面和物体顶部轮廓，弱化立面；房间平面布局完整可读，物件比例真实",
  },
  {
    value: "plan_view",
    label: "平面图",
    prompt: "二维平面布局图，正上方垂直投影，只表现墙体、家具和物体的顶面轮廓，强调空间布局与比例，不表现人物立面和氛围光影",
  },
  {
    value: "isometric",
    label: "等距轴测图",
    prompt: "等距轴测视角，平行投影，无消失点，物体三个方向保持统一比例，适合展示空间结构和家具布局；人物与家具比例协调",
  },
  {
    value: "eye_level",
    label: "平视视角",
    prompt: "人眼高度平视视角，相机与人物视线齐平，自然透视，重点表现人物正面和室内立面；地面与家具仍保持完整房间布局，便于逐格切片成地图",
  },
  {
    value: "low_angle",
    label: "仰视视角",
    prompt: "低机位仰视视角，相机位于低处向上拍摄，突出建筑、吊灯和人物的高度感；房间结构与物件位置清晰，人物器物比例不失衡",
  },
];

/** 默认视角：鸟瞰图 */
export const DEFAULT_VIEW_TYPE = "bird_eye_view";

export interface DungeonGenModeDef {
  id: DungeonGenMode;
  label: string;
  hint: string;
  /** 是否要调 LLM / 生图（面板上给玩家显示成本提示） */
  cost: "free" | "llm" | "image";
}

export const DUNGEON_GEN_MODES: DungeonGenModeDef[] = [
  { id: "auto", label: "概率（默认）", hint: "按概率在几种方式里挑一种（自动，不额外花钱）", cost: "free" },
  { id: "agent", label: "AI 现场生成", hint: "副本设计 agent 出设计单 → 程序编译成房间", cost: "llm" },
  { id: "agent_img", label: "AI 原型图", hint: "先生成 16:9 原型插画 → 切图成图集 → 拼成副本地图", cost: "image" },
  { id: "preset", label: "只用预制副本", hint: "直接用地图集里预制好的副本地图（零生成）", cost: "free" },
  { id: "sample", label: "样例图", hint: "用插件自带的样例副本图（零生成）", cost: "free" },
  { id: "fallback", label: "兜底（零 LLM）", hint: "确定性拼装，不调任何模型", cost: "free" },
];

export function findGenMode(id: string): DungeonGenModeDef | null {
  return DUNGEON_GEN_MODES.find((m) => m.id === id) || null;
}

/* ============================================================
   副本信息（生成面板填的东西）
   ============================================================ */
export interface DungeonGenForm {
  kind: string;          // story | space
  subtype: string;       // quest / cockpit / ...
  genMode: DungeonGenMode;
  /** ★ 生成方式=只用预制副本时选中的地图集预制副本 id（2026-12-30；其它生成方式不用） */
  presetId?: string;
  title: string;         // 副本名
  desc: string;          // 一句话背景
  /** ★ 里面有什么物件（可空；骰子会随机填） */
  props: string;
  /** ★ 里面发生过什么事 / 有什么事件（可空；骰子会随机填） */
  events: string;

  /** ★ 副本提示词（2026-12-16 可空）：AI 生成时以它为核心；留空由 AI 自拟；
   *   生成后落档 spec.prompt —— 修改弹窗里看得见、能改 */
  prompt: string;
  /** ★ 绑定的载具 id（2026-12-17）：空间副本可绑到任意载具（含其他角色的车）；空 = 不绑定 */
  boundVehicleId: string;
  weather: string;       // 阴 / 雨 / 雾 …
  time: string;          // 黄昏 / 夜 …
  risk: "safe" | "danger";
  /** 敌人强度档（1~3），影响设计单的敌人数量与属性 */
  dangerLv: number;
  /** ★ 背景图视角类型（2026-12-22）：副本背景图（AI 原型插画）的机位描述，见 DUNGEON_VIEW_TYPES */
  viewType: string;
  /* ---------- ★ 诡异副本的诡异设定（subtype=weird 时生效，2026-12-15） ---------- */
  /** 诡异来源（与心结成对，见 WEIRD_ORIGINS） */
  weirdOrigin: string;
  /** 心结：她/它要什么 */
  weirdHeart: string;
  /** 真相碎片数（1~4）—— 决定 SSS/SS/S 的门槛 */
  weirdTruthCount: number;
  /** 规则条数（3~6） */
  weirdRuleCount: number;
  /** 有没有 boss */
  weirdHasBoss: boolean;
  /** 野怪组数（0~5） */
  weirdMobCount: number;
  /** NPC 数（0~3） */
  weirdNpcCount: number;
  /** B/C 结局的存活计时（秒） */
  weirdSurviveSec: number;
}

/** 诡异设定的默认值（诡异副本用；来源与心结成对） */
export const DEFAULT_WEIRD_FORM = {
  weirdOrigin: WEIRD_ORIGINS[0].origin,
  weirdHeart: WEIRD_ORIGINS[0].heart,
  weirdTruthCount: 3,
  weirdRuleCount: 4,
  weirdHasBoss: true,
  weirdMobCount: 2,
  weirdNpcCount: 1,
  weirdSurviveSec: 60,
};

export const DEFAULT_GEN_FORM: DungeonGenForm = {
  kind: "story",
  subtype: "quest",
  genMode: "auto",
  title: "",
  desc: "",
  props: "",
  events: "",
  prompt: "",
  boundVehicleId: "",
  weather: "阴",
  time: "黄昏",
  risk: "safe",
  dangerLv: 1,
  viewType: DEFAULT_VIEW_TYPE,
  ...DEFAULT_WEIRD_FORM,
};

/** 按类型给一个默认标题 */
export function defaultTitleFor(kind: string, subtype: string): string {
  const sub = findSubtype(kind, subtype);
  const map: Record<string, string> = {
    quest: "狩猎委托", pure_story: "往事残章", weird: "诡夜回廊",
    cockpit: "驾驶舱", cargo: "存储仓", passenger: "乘客仓", activity: "活动仓",
    camp: "车队营地", base: "荒原基地", personal: "个人异空间", villa: "郊野别墅",
    community: "旧城小区", shop: "杂货商店", restaurant: "路边餐馆", cafe: "街角咖啡店",
  };
  return map[subtype] || sub?.label || "无名副本";
}


/* ============================================================
   ★ 骰子（2026-12-14）：一键随机填充「副本名 / 背景 / 物件 / 事件 / 天气时段」
   ------------------------------------------------------------
   物件池按子类型给（不同子类型的"里面该有什么"差别很大）；
   事件池给的是**一句可读的痕迹/怪谈**，会写进生成提示词 → 决定副本里的氛围与遭遇。
   ============================================================ */

export interface SubtypePools {
  props: string[];
  events: string[];
  /** 随机标题的前缀 / 后缀（组合出副本名） */
  nameA: string[];
  nameB: string[];
  /** 该子类型常见的一句话背景（随机取一条） */
  descs: string[];
}

export const SUBTYPE_POOLS: Record<string, SubtypePools> = {
  quest: {
    props: ["锈蚀的铁笼与捕兽夹", "翻倒的兽箱", "沾着干涸血迹的陷阱坑", "石块围出的火塘残余", "断掉的标枪与绳索"],
    events: ["地上留着新鲜的车辙印，有人刚来过", "角落里有人用石头摆了个记号", "木桩上挂着还在晃的破布条"],
    nameA: ["荒废", "塌方", "锈蚀", "被遗弃"],
    nameB: ["狩猎场", "捕兽坑", "猎手营地", "兽栏"],
    descs: ["这片地方曾经有人打猎，现在只剩下陷阱和骨头。", "猎人们走了，陷阱还留在原地等着。"],
  },
  pure_story: {
    props: ["覆着灰的旧桌椅", "蒙尘的钢琴", "钉板上的旧照片", "落灰的鞋", "半杯冷掉的茶"],
    events: ["有人刚刚离开，椅子还温着", "墙上的划痕记着某一天", "抽屉里压着一封没寄出的信"],
    nameA: ["往事", "旧屋", "无人", "遗忘"],
    nameB: ["残章", "居所", "旧日", "回响"],
    descs: ["这里的一切都停在某一天，没人再回来收拾。", "屋里的东西还保持着离开时的样子。"],
  },
  weird: {
    props: ["歪斜的病床与轮椅", "渗水的天花板", "闪个不停的应急灯", "被划烂的警示标", "一排朝外的椅子"],
    events: ["灯每眨一次，地上就多一道影子", "广播里反复播着同一句话", "墙上的划痕一天比一天多"],
    nameA: ["诡夜", "无声", "反常", "深楼"],
    nameB: ["回廊", "病区", "第七层", "暗室"],
    descs: ["这里的事说不清，但规矩一直都在。", "越往里走，越确定有东西在看着你。"],
  },
  cockpit: {
    props: ["落灰的方向盘", "裂开的仪表玻璃", "塞满扳手的中控台", "卡住的排挡杆", "挂在后视镜上的旧挂件"],
    events: ["发动机被拆走了一半", "仪表盘上多了一道新划痕", "座椅还保持着开过的角度"],
    nameA: ["旧驾驶", "改装", "锈色", "末班"],
    nameB: ["驾驶舱", "车位", "驾驶室", "副驾"],
    descs: ["车还能跑，只是没人再开它了。", "方向盘上的灰厚得能写字。"],
  },
  cargo: {
    props: ["成排的金属货架", "固定绳索与绑带", "锈穿的厢壁", "码到齐的货箱", "地上的工具箱"],
    events: ["有一格货架被清空了，只剩压痕", "绳子是从里面解开的", "角落的箱子被撬过"],
    nameA: ["满载", "封存", "编号", "第三"],
    nameB: ["货舱", "仓格", "载具库", "货位"],
    descs: ["货还堆着，只是不知道是谁的。", "绳子绑得很急，来不及解释。"],
  },
  passenger: {
    props: ["破旧的座椅", "座位上没人带走的毯子", "歪斜的车窗", "扶手上的吊环", "过道的旧地毯"],
    events: ["最后一排有人坐过", "座位上放着一张没用的车票", "车一直在往一个方向开"],
    nameA: ["末班", "空荡", "半途", "末座"],
    nameB: ["客运厢", "车厢", "座位区", "后厢"],
    descs: ["车早就该停靠了，可它还在跑。", "每个人都下了，只有毯子还在。"],
  },
  activity: {
    props: ["固定在箱壁的折叠桌椅", "挂着串灯的小灯", "铺着的旧地毯", "改装收音机", "铁皮罐与搪瓷杯"],
    events: ["收音机还在滋滋响", "串灯亮着一半", "有人把位置摆好就走了"],
    nameA: ["改装", "临时", "还亮着", "角落"],
    nameB: ["活动舱", "小客厅", "窝", "角落"],
    descs: ["这地方被收拾过，尽管主人不在。", "灯还亮着，像在等谁回来。"],
  },
  camp: {
    props: ["补丁帐篷", "围成一圈的石块火塘", "堆着物资的防水布", "挂着车灯的杆子", "地上的睡袋"],
    events: ["火塘还有余温", "有人刚给帐篷加固过", "车队明天就要走了"],
    nameA: ["荒野", "临时", "最后一夜", "避风"],
    nameB: ["营地", "落脚点", "宿营", "停靠"],
    descs: ["车队在这里停一夜，明早就走。", "帐篷还没拆，火已经灭了。"],
  },
  base: {
    props: ["水泥墙与铁皮隔断", "堆着钢板的角落", "吊灯与通风管道", "地上的油污", "挂着工具的墙板"],
    events: ["工作台上的零件还没装回去", "值班的灯整夜没关", "有人在墙上划了正字"],
    nameA: ["荒原", "前哨", "第七", "最深"],
    nameB: ["据点", "基地", "堡垒", "老巢"],
    descs: ["这里是车队最后的落脚点，墙还挡得住。", "灯亮着，说明还有人。"],
  },
  personal: {
    props: ["塞满杂物的旧柜子", "钉板上的工具与旧衣", "翻出的铁皮箱", "桌上的小物件", "旧地毯"],
    events: ["抽屉半开着", "有人刚整理过又走了", "架子上多了一样不认识的旧物"],
    nameA: ["私人", "无人", "旧物", "藏起"],
    nameB: ["储物间", "小房间", "角落", "私藏"],
    descs: ["这里的东西都属于某个人，只是人不在了。", "每件东西都摆在自己记得的位置。"],
  },
  villa: {
    props: ["厚灰的旧沙发", "木茶几与旧收音机", "蒙布的钢琴", "落灰的相框", "散着书与杯子的地毯"],
    events: ["有人刚擦过窗台", "钢琴盖被掀开过", "门口的鞋只有一双"],
    nameA: ["郊野", "空置", "待客", "旧日"],
    nameB: ["别墅", "客厅", "住所", "屋"],
    descs: ["房子还在，住在里面的人早搬走了。", "每个房间都留着上一位主人的习惯。"],
  },
  community: {
    props: ["破损的单元楼门洞", "晾衣绳上的破布", "锈成团的健身器材", "缺砖的矮墙", "翻倒的垃圾桶"],
    events: ["有一户人家还亮着灯", "楼道里传来搬东西的声音", "花坛里有人种了新东西"],
    nameA: ["旧城", "半废", "第七", "无人"],
    nameB: ["小区", "内院", "住户区", "旧社区"],
    descs: ["楼还立着，只是住的人换了一拨。", "有人在楼道里生活过的痕迹。"],
  },
  shop: {
    props: ["歪斜的货架与罐头", "木柜台与旧算盘", "墙上的铁锅与皮带", "角落的麻袋", "吊着的白炽灯"],
    events: ["柜台后有人留了零钱", "货架上的位置空着一格", "账本翻在某一页"],
    nameA: ["杂货", "老店", "第七", "路边"],
    nameB: ["商店", "铺子", "杂货铺", "摊"],
    descs: ["老板不在，门还开着。", "价钱是写在纸板上的。"],
  },
  restaurant: {
    props: ["翻过来的长条餐桌", "灶台与大铁锅", "挂着油渍的帘子", "旧菜单板", "角落的空啤酒箱"],
    events: ["锅还是温的", "有一副没收拾的碗筷", "菜单上多了一行新字"],
    nameA: ["路边", "深夜", "最后一家", "破旧"],
    nameB: ["餐馆", "食堂", "饭馆", "棚"],
    descs: ["还剩最后一盏灯亮着。", "这顿饭没人点，却摆了两副碗筷。"],
  },
  cafe: {
    props: ["木吧台与咖啡机", "圆桌与高脚凳", "墙上的杯架", "磨砂玻璃窗", "搪瓷杯与旧书"],
    events: ["角落的位子还留着一杯", "音乐盒卡在同一段", "有人在杯垫上写了字"],
    nameA: ["街角", "转角", "最后一间", "安静"],
    nameB: ["咖啡店", "小店", "屋", "座"],
    descs: ["推门有风铃响，但今天没人。", "老板每天都在，只是今天不在。"],
  },
};

function pickOf<T>(arr: T[], n: number, rnd: () => number): T[] {
  const pool = arr.slice();
  const out: T[] = [];
  while (out.length < n && pool.length) {
    const i = Math.floor(rnd() * pool.length) % pool.length;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

/** 简易可复现随机（mulberry32） */
function mulberry(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * ★ 骰子：随机填满一张副本表单（名字 / 背景 / 物件 / 事件 / 天气时段 / 危险度 / 强度）。
 * 传入 seed 可复现；不传则用时间戳。
 */
export function rollDungeonForm(form: DungeonGenForm, seed?: number): DungeonGenForm {
  const rnd = mulberry(seed ?? Date.now());
  const pools = SUBTYPE_POOLS[form.subtype] || SUBTYPE_POOLS.quest;
  const nameA = pools.nameA[Math.floor(rnd() * pools.nameA.length) % pools.nameA.length];
  const nameB = pools.nameB[Math.floor(rnd() * pools.nameB.length) % pools.nameB.length];
  const desc = pools.descs[Math.floor(rnd() * pools.descs.length) % pools.descs.length];
  const propList = pickOf(pools.props, 2 + Math.floor(rnd() * 2), rnd);
  const eventList = pickOf(pools.events, 1 + Math.floor(rnd() * 2), rnd);
  const weather = ["阴", "雨", "雾", "雪", "晴", "沙尘"][Math.floor(rnd() * 6) % 6];
  const time = ["清晨", "正午", "黄昏", "夜", "深夜"][Math.floor(rnd() * 5) % 5];
  // ★ 背景图视角类型也一并随机（2026-12-22：骰子=随机填满整张表单）
  const viewType = DUNGEON_VIEW_TYPES[Math.floor(rnd() * DUNGEON_VIEW_TYPES.length) % DUNGEON_VIEW_TYPES.length].value;
  // 空间副本偏安全、剧情副本偏危险
  const dangerBase = form.kind === "space" ? 0.25 : 0.65;
  const risk = rnd() < dangerBase ? "danger" : "safe";
  const dangerLv = risk === "danger" ? 1 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 2);
  const out: DungeonGenForm = {
    ...form,
    title: `${nameA}${nameB}`,
    desc,
    props: propList.join("、"),
    events: eventList.join("；"),
    weather,
    time,
    risk,
    dangerLv,
    viewType,
  };
  // ★ 诡异副本：骰子额外抽「诡异源 + 心结」（**成对**，避免语义错位）
  if (form.subtype === "weird") {
    const o = WEIRD_ORIGINS[Math.floor(rnd() * WEIRD_ORIGINS.length) % WEIRD_ORIGINS.length];
    out.weirdOrigin = o.origin;
    out.weirdHeart = o.heart;
    out.weirdTruthCount = 2 + Math.floor(rnd() * 3);        // 2~4
    out.weirdRuleCount = 3 + Math.floor(rnd() * 4);          // 3~6
    out.weirdHasBoss = rnd() < 0.6;
    out.weirdMobCount = Math.floor(rnd() * 4);               // 0~3
    out.weirdNpcCount = 1 + Math.floor(rnd() * 3);           // 1~3
    out.weirdSurviveSec = 45 + Math.floor(rnd() * 4) * 15;   // 45~90
    // 副本名跟诡异源走（比「诡夜回廊」有信息量）
    out.title = o.title;
  }
  // ★ 副本提示词优先（2026-12-16 用户反馈「骰子与提示词没关系」）：
  //   本地骰没有 LLM，做不了语义生成，但至少把玩家填的提示词**贴**进结果。
  //   ★ 只取「短名」（第一个分隔符前，如「柳树村，boss是千年柳树精」→「柳树村」）——
  //     整句照抄会把副本名变成一长串（用户实测：副本名=「柳树村，boss是千年柳树精」）。
  const hint = String(form.prompt || "").trim();
  if (hint) {
    const shortName = hint.split(/[，,、。；;:：\s]/)[0].slice(0, 12) || hint.slice(0, 12);
    out.title = shortName;
    out.desc = `${shortName}。${out.desc}`;
    if (form.subtype === "weird") {
      out.weirdOrigin = `${shortName}——${hint.slice(0, 60)}`;
      // ★ 心结也跟着提示词（否则「诡异来源=提示词、心结=固定文案」语义错位）
      out.weirdHeart = `${shortName}留下的未了结`.slice(0, 30);
    }
  }
  return out;
}

/* ============================================================
   ★ 地点互动加成（2026-12-14 M1e）
   ------------------------------------------------------------
   同一个「✨ 互动」按钮，在不同地点给的好感度不同 ——
   安静私密的地方（咖啡店 / 餐馆 / 别墅 / 个人异空间 / 舱室）更容易升温；
   开阔的公共场所（小区 / 基地 / 营地 / 商店）涨幅小一点。
   基础 +3，地点加成见下表（最终 = 基础 + 加成）。
   ============================================================ */
export const SPACE_INTERACT_BONUS: Record<string, number> = {
  // 私密 / 舒适的地方：加成高
  cafe: 3, restaurant: 3, villa: 3, personal: 3,
  cockpit: 2, passenger: 2, activity: 3,
  // 开阔 / 公共场所：加成低
  cargo: 1, camp: 1, base: 1, community: 1, shop: 1,
};

/** 互动一次的好感度总涨幅（基础 3 + 地点加成） */
export function interactDelta(subtype: string): number {
  return 3 + (SPACE_INTERACT_BONUS[String(subtype || "")] || 0);
}

/* ============================================================
   ★ 副本的天气 / 时段呈现（2026-12-15，待补①）
   ------------------------------------------------------------
   副本是**室内/封闭空间**（切图生成，没有天空层），所以天气时段不做背景图，
   改成「HUD 文字 + 画面色调」两种呈现：
     夜色（夜/深夜）→ 偏蓝压暗；黄昏 → 偏橙；雨/雾 → 偏灰降饱和；
     雪 → 偏青提亮；晴/正午 → 不加滤镜。
   ============================================================ */

/** 天气/时段 → 画面滤镜（CSS filter；空串 = 不加滤镜） */
export function dungeonTone(weather: string, time: string): string {
  const w = String(weather || "");
  const t = String(time || "");
  if (/夜/.test(t)) return "brightness(0.78) saturate(0.82) hue-rotate(-8deg)";
  if (/黄昏/.test(t)) return "brightness(0.92) sepia(0.18) saturate(1.08)";
  if (/清晨/.test(t)) return "brightness(0.98) sepia(0.08)";
  if (/雨/.test(w)) return "brightness(0.9) saturate(0.7) contrast(0.95)";
  if (/雾/.test(w)) return "brightness(0.94) saturate(0.6) contrast(0.92)";
  if (/雪/.test(w)) return "brightness(1.04) saturate(0.7) hue-rotate(6deg)";
  if (/沙尘/.test(w)) return "brightness(0.92) sepia(0.22) saturate(1.05)";
  return "";
}
