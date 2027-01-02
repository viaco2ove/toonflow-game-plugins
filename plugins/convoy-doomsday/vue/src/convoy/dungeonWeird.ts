/**
 * dungeonWeird.ts —— 诡异副本的「诡异内核」（2026-12-15）
 * ============================================================
 * 设计文档：md/curr_design/convoy-doomsday/副本/子类副本/剧情副本/诡异副本.增强.v2.详细.md
 *   §2.1 三层诡异模型 / §2.3 规则五元组 / §2.4 结局矩阵 / §2.5 诡异度预算 / §4.2~§4.7
 *
 * 为什么单独一个文件：
 *   诡异副本的**内容层**（设定 / 规则配方 / 结局档位 / 评分）自成一套，
 *   与「副本类型矩阵」（dungeonTypes.ts）、「房间编译器」（dungeonCompose.ts）
 *   「生成流程」（dungeonFlow.ts）是并列关系 → 拆开避免互相污染。
 *
 * 三层模型（这里是「设定层 + 规则层」的数据与生成规则）：
 *   设定层 Setting : 来源 origin / 真相 truth[] / 心结 heart / 线索 tell
 *   规则层 Rules   : 忌讳 text + 载体 carrier + 线索 tell + 触发 forbid + 惩罚 punish + 阶段
 *   表现层         : 地图 / 实体 / 剧情 / 结局（由宿主执行，前端只负责准备数据）
 *
 * 铁律：
 *   · LLM 只出**内容**（名字 / 描述 / 文案）—— **不出坐标、不出数值**；
 *   · 坐标由程序落（composeDungeonRoom），数值由程序算（boss 血量等）；
 *   · 每条规则必须有**真实存在的载体**（carrier），否则它在运行时永不触发（假诡异）。
 */

/** ★ 2026-12-30：模板规则**按主题 keys 取组**，不再写死 WEIRD_THEME_RULES 下标——
 *  2026-12-17 往数组最前面插入「树木组」后，后面所有组整体 +1，写死的下标全部错位：
 *  喜鹊楼（红衣新娘）拿到「别折柳枝/别踩树根」、停运医院拿到婚礼组、断电水厂拿到学校组。 */
function themeRulesOf(keys: string[]): WeirdRuleSpec[] {
  const g = WEIRD_THEME_RULES.find((x) => x.keys.some((k) => keys.includes(k)));
  return (g ? g.rules : WEIRD_FALLBACK_RULES).map((r) => ({ ...r }));
}

/* ============================================================
   一、数据结构
   ============================================================ */

/** 规则五元组（forbid + 参数 + 载体 + 线索 + 惩罚 + 阶段） */
export interface WeirdRuleSpec {
  id?: string;
  /** 忌讳短语（≤10 字，HUD 明写） */
  text: string;
  /** 判定器（宿主支持的 8 种） */
  forbid: string;
  /** timer 限时秒数 / count 限开箱数 */
  limit?: number;
  /** area 禁区矩形（世界坐标，米） */
  area?: { x: number; y: number; w: number; h: number };
  /** state 规则：禁止被切换到的物件名 */
  point?: string;
  /** state 规则：禁止的目标状态（on/off） */
  value?: string;
  /** ★ 载体：谁在守这条规矩（物件名 / 空间名 / 敌人名 / "环境"） */
  carrier?: string;
  /** ★ 线索：玩家从哪能看出这条规矩（环境叙事） */
  tell?: string;
  /** ★ 惩罚：fail 立刻失败 / hp 扣血继续 / boss_wake 提前唤醒 */
  punish?: "fail" | "hp" | "boss_wake";
  /** ★ 生效阶段区间（boss 分阶段时规则会变；缺省 = 全阶段生效） */
  activeFrom?: number;
  activeUntil?: number;
}

/** 诡异设定层 */
export interface WeirdSetting {
  /** 来源：这件诡异从哪来 */
  origin: string;
  /** 真相：她/它是**什么**（表层→中层→深层，1~3 条） */
  truth: string[];
  /** 心结：她/它**要什么**（玩家最终能给出的东西） */
  heart: string;
  /** 环境线索总述 */
  tell?: string;
}

/** 真相碎片（可收集的叙事道具） */
export interface WeirdTruth {
  id: string;
  /** 显示名（同时作为交互点名字 → 宿主按名字匹配收集） */
  name: string;
  desc?: string;
  /** 落点（世界坐标，米）；缺省由程序落点 */
  at?: { x: number; y: number };
}

/** boss 阶段 */
export interface WeirdPhase {
  id: string;
  /** 真相碎片收集到几条后进入本阶段之后（until=99 表示最后阶段） */
  until: number;
  /** 免疫（打不动） */
  immune?: boolean;
  /** 伤害减免比例（0.9 = 减免 90%） */
  reduce?: number;
  /** 阶段描述（HUD 压迫文本） */
  desc?: string;
}

/** boss 定义（数值一律程序算，LLM 只给名字与描述） */
export interface WeirdBoss {
  id: string;
  name: string;
  desc?: string;
  /** 实体类型（宿主无此类型时回落 ZOMBIE） */
  entityType?: string;
  hp?: number;
  atk?: number;
  level?: number;
  /** 落点（世界坐标，米） */
  at?: { x: number; y: number };
  /** 真相碎片收集到几条后可伤（默认 3） */
  weakAfter?: number;
  phases?: WeirdPhase[];
  /** 击杀掉落 */
  onKill?: { drop?: string; count?: number };
}

/** 野怪（onHit = 打中玩家时帮你违规） */
export interface WeirdMob {
  id: string;
  name: string;
  desc?: string;
  entityType?: string;
  hp?: number;
  atk?: number;
  level?: number;
  count?: number;
  /** ★ 命中玩家时触发的规则类型（noise/loot/state/back/area） */
  onHit?: string;
  /** onHit=state 时对应的物件名 */
  onHitPoint?: string;
  /** ★ onHit 的惩罚形态（默认 hp —— 被 roaming 怪撞一下就失败太狠） */
  onHitPunish?: "fail" | "hp" | "boss_wake";
  at?: { x: number; y: number };
}

/** NPC（不攻击，站在场上的角色） */
export interface WeirdNpc {
  id: string;
  name: string;
  desc?: string;
  at?: { x: number; y: number };
}

/** 命名空间（让 area 规则有名字，而不是裸坐标） */
export interface WeirdArea {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 结局档位 */
export interface WeirdEnding {
  rank: string;
  label: string;
  /** 达成条件（全部满足才算达成） */
  need?: {
    /** 需要收集的真相碎片数 */
    truths?: number;
    /** 需要做出的选择（answer / late / …） */
    choice?: string;
    /** 是否击杀 boss */
    bossKilled?: boolean;
    /** 存活秒数下限 */
    surviveSec?: number;
    /** 触发交互点次数下限 */
    interacts?: number;
  };
  reward?: Array<{ name: string; count: number }>;
  /** 结算文案 */
  text?: string;
}

/** 剧情 */
export interface WeirdStory {
  intro?: { who?: string; text: string };
  beats?: Array<{ seq: number; at?: any; who?: string; text: string }>;
  /** 心结点选项（three 选一） */
  choice?: { who?: string; text: string; point?: string; options: Array<{ id: string; text: string }> };
}

/** ★ spec.weird —— 诡异副本的完整内容块 */
export interface WeirdSpec {
  setting: WeirdSetting;
  truths: WeirdTruth[];
  boss?: WeirdBoss | null;
  mobs: WeirdMob[];
  npcs: WeirdNpc[];
  areas: WeirdArea[];
  rules: WeirdRuleSpec[];
  endings: WeirdEnding[];
  story?: WeirdStory;
  /** B / C 结局的存活计时（秒） */
  surviveSec?: number;
}

/* ============================================================
   二、诡异来源池（来源与心结**成对**，避免语义错位）
   ============================================================ */

export interface WeirdOriginDef {
  id: string;
  /** 副本名候选 */
  title: string;
  /** 来源描述 */
  origin: string;
  /** 心结 */
  heart: string;
  /** 真相三层模板（占位 {HEART}） */
  truth: [string, string, string];
  /** 推荐规则 forbid 组合 */
  seeds: string[];
  /** 关键词（宿主兜底规则库按它匹配） */
  keywords: string[];
}

export const WEIRD_ORIGINS: WeirdOriginDef[] = [
  {
    id: "wedding",
    title: "喜鹊楼",
    origin: "城郊「喜鹊楼」——末世前是婚庆一条街的尽头，专做阴婚的红娘喜铺。",
    heart: "有人亲口回答她一次",
    truth: [
      "红衣新娘不是人，是一件被反复试穿的红嫁衣。",
      "试它的是同一个人——二十三年前那场婚礼的新娘。",
      "她等的不是新郎，是一句没人说出口的「我愿意」。",
    ],
    seeds: ["noise", "loot", "state", "area"],
    keywords: ["喜", "婚", "嫁", "喜铺", "新娘"],
  },
  {
    id: "hospital",
    title: "停运医院",
    origin: "县医院旧住院部——末世前某夜整层楼停电，此后再没恢复供电。",
    heart: "想知道那天到底发生了什么",
    truth: [
      "这里的病人从来没有出院记录。",
      "停电那晚全楼被锁死，走廊里所有人都朝着同一个方向跑。",
      "她想知道的不是死因，是那天谁锁了门。",
    ],
    seeds: ["noise", "area", "timer", "touch"],
    keywords: ["医院", "住院", "病", "停电", "医护"],
  },
  {
    id: "school",
    title: "封死的教学楼",
    origin: "封校十年的教学楼——门从外面焊死，钥匙孔里灌了铅。",
    heart: "想有人替她把话说完",
    truth: [
      "这层楼的学生没有毕业，也没有回家。",
      "他们每天都在等同一句放学铃。",
      "铃响过的那天，她把话写在黑板上，但没人抬头。",
    ],
    seeds: ["noise", "back", "timer", "touch"],
    keywords: ["学校", "教学", "楼", "学生", "铃"],
  },
  {
    id: "water",
    title: "断电的水厂",
    origin: "城郊水厂——泵房停了十年，水位却一直在涨。",
    heart: "想被放走",
    truth: [
      "淹的不是厂房，是一条街。",
      "闸门的手动开关在泵房最里面，被锈死了一半。",
      "她等的不是有人来救，是有人把闸门打开。",
    ],
    seeds: ["area", "timer", "loot", "back"],
    keywords: ["水厂", "泵", "闸", "水", "淹"],
  },
  {
    id: "market",
    title: "无人超市",
    origin: "连锁超市的旗舰店——末世后第三天，它重新亮过一次灯。",
    heart: "想被记住",
    truth: [
      "货架上的商品每天都在减少，但没人买走过。",
      "收银台的小票打出了同一笔账，连续三年。",
      "她想被人记住一次，哪怕只是名字。",
    ],
    seeds: ["loot", "count", "state", "noise"],
    keywords: ["超市", "商场", "货架", "收银", "便利店"],
  },
  {
    id: "cinema",
    title: "老式影院",
    origin: "倒闭的老影院——最后一排的座位永远比别排干净。",
    heart: "想再演一遍那场戏",
    truth: [
      "银幕上放的不是片子，是那天发生过的事。",
      "观众只有一个人，散场也不肯走。",
      "她想有人陪她把这一场看完。",
    ],
    seeds: ["noise", "state", "timer", "area"],
    keywords: ["影院", "电影", "银幕", "座位", "放映"],
  },
  {
    id: "mortuary",
    title: "殡仪馆后院",
    origin: "殡仪馆后面的平房——没有门牌，只有一排挂衣杆。",
    heart: "想有人来送她",
    truth: [
      "这里的每一件衣服都还带着体温。",
      "柜子里的名牌全是空的，只等着有人写。",
      "她想有人来送她一次，哪怕只是路过。",
    ],
    seeds: ["touch", "loot", "area", "timer"],
    keywords: ["殡仪", "棺", "寿衣", "后院", "灵"],
  },
  {
    id: "mine",
    title: "重复出现的矿道",
    origin: "矿井三号巷——你走过三次，每次都在同一个岔口遇到同一盏灯。",
    heart: "想找到出口",
    truth: [
      "这条巷子没有尽头，只有同样的岔口。",
      "矿灯不是矿工的，是给后来的人留的。",
      "她一直往前走，是因为没人告诉她该往哪走。",
    ],
    seeds: ["back", "timer", "noise", "area"],
    keywords: ["矿", "巷", "矿井", "灯", "岔口"],
  },
];

/* ============================================================
   三、规则配方库（forbid → 文案/线索/惩罚）
   ------------------------------------------------------------
   ★ 配方自带「载体需求」→ 生成期按载体是否存在做**硬门**：
     规则没有载体 = 永不触发的假诡异 → 直接不生成这条。
   ============================================================ */

export interface WeirdRecipe {
  forbid: string;
  /** 忌讳文案模板（{C} = 载体名） */
  text: string;
  /** 线索模板 */
  tell: string;
  /** 默认惩罚 */
  punish: "fail" | "hp" | "boss_wake";
  /** 需要的载体类型：env 环境 / loot 可开箱物 / toggle 可开关物 / area 命名空间 */
  needs: "env" | "loot" | "toggle" | "area";
}

export const WEIRD_RULE_RECIPES: Record<string, WeirdRecipe> = {
  noise: { forbid: "noise", text: "别出声", tell: "墙上贴着「噤声」，纸人嘴上封了纸条", punish: "fail", needs: "env" },
  loot: { forbid: "loot", text: "别开那些{C}", tell: "有人临走前留了话：别动它们", punish: "fail", needs: "loot" },
  count: { forbid: "count", text: "最多只开{C}个", tell: "箱子上贴着编号，只取一件", punish: "fail", needs: "loot" },
  state: { forbid: "state", text: "别点亮{C}", tell: "纸条：烛灭之前，别让她看见光", punish: "fail", needs: "toggle" },
  area: { forbid: "area", text: "别进{C}", tell: "门帘上写着「未至」", punish: "fail", needs: "area" },
  timer: { forbid: "timer", text: "别待太久", tell: "墙上有个倒计时，或者一炷香", punish: "fail", needs: "env" },
  back: { forbid: "back", text: "别往回走", tell: "墙上的划痕在反向计数", punish: "fail", needs: "env" },
  touch: { forbid: "touch", text: "别乱动这里的东西", tell: "每件东西上都贴了封条", punish: "fail", needs: "env" },
};

/** forbid → 判定器需要的关键参数（生成时补默认值） */
export const WEIRD_RULE_PARAMS: Record<string, { limit?: number; value?: string }> = {
  timer: { limit: 240 },
  count: { limit: 1 },
  state: { value: "on" },
};

/* ============================================================
   四、题材兜底规则库（宿主侧也有同名副本）
   ------------------------------------------------------------
   ★ 按来源关键词匹配：origin 里出现「喜/婚/嫁」→ 优先给「别开嫁妆箱」「别点亮红烛」。
   ============================================================ */

export const WEIRD_THEME_RULES: Array<{ keys: string[]; rules: WeirdRuleSpec[] }> = [
  {
    // ★ 2026-12-17：自然/树木系（用户实测「千年柳精」不匹配任何主题 → 落固定兜底
    //   「别出声/别往回走/别待太久」，与副本题面无关）
    keys: ["柳", "树", "根", "林", "草", "藤", "苔", "井", "水", "泉", "沼泽", "菌"],
    rules: [
      { id: "r_bough", text: "别折柳枝", forbid: "touch", carrier: "柳枝", tell: "断口渗出黑汁，像还在流血" },
      { id: "r_root", text: "别踩树根", forbid: "touch", carrier: "树根", tell: "根须在墙缝里微微挪动" },
      { id: "r_voice", text: "别出声，树根会跟着响", forbid: "noise", carrier: "树根", tell: "树干上贴着「静」的纸条" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "来路", tell: "来时的路上多了一排脚印" },
      { id: "r_water", text: "别碰那口井", forbid: "area", carrier: "老井", tell: "井沿磨得发亮，绳子是新换的" },
      { id: "r_chest", text: "最多只开一个箱子", forbid: "count", carrier: "木箱", tell: "箱子上贴着编号，只取一件" },
    ],
  },
  {
    keys: ["喜", "婚", "嫁", "新娘", "喜铺"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "纸扎童", tell: "纸人嘴上贴着「噤声」纸条" },
      { id: "r_box", text: "别开那些嫁妆箱", forbid: "loot", carrier: "嫁妆箱", tell: "媒婆说：穿上的都回不来" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "嫁妆箱", tell: "喜帖角注「只取一件」" },
      { id: "r_candle", text: "别点亮红烛", forbid: "state", point: "红烛", value: "on", carrier: "红烛", tell: "烛灭之前，别让她看见光" },
      { id: "r_room", text: "别进婚房", forbid: "area", carrier: "婚房", tell: "门外对联「新人未至」" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 240, carrier: "环境", tell: "喜帖落款是一炷香" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "划痕墙：回来的路会变长" },
    ],
  },
  {
    keys: ["医院", "住院", "病", "医护", "停电"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "走廊尽头", tell: "墙上写着「静默病房」" },
      { id: "r_touch", text: "别乱动这里的东西", forbid: "touch", carrier: "病床", tell: "床头卡被人反复描过" },
      { id: "r_area", text: "别进那间病房", forbid: "area", carrier: "病房", tell: "门牌上写着 404" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 300, carrier: "环境", tell: "值班表上的日期停在那天" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "走廊的箭头越走越乱" },
    ],
  },
  {
    keys: ["学校", "教学", "学生", "铃"],
    rules: [
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "走廊", tell: "黑板角落写着「别出声」" },
      { id: "r_touch", text: "别乱动这里的东西", forbid: "touch", carrier: "课桌", tell: "抽屉里塞着纸条" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 270, carrier: "环境", tell: "挂钟停在放学那一刻" },
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "楼梯口的楼层牌在变" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "储物柜", tell: "柜门上的编号只留了一个" },
    ],
  },
  {
    keys: ["矿", "巷", "矿井", "岔口", "水厂", "泵"],
    rules: [
      { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "岔口的灯一直给你指着来路" },
      { id: "r_time", text: "别待太久", forbid: "timer", limit: 240, carrier: "环境", tell: "矿灯的油快烧完了" },
      { id: "r_voice", text: "别出声", forbid: "noise", carrier: "环境", tell: "墙上写着「塌方前禁声」" },
      { id: "r_area", text: "别进那条巷", forbid: "area", carrier: "塌方巷", tell: "巷口立着封条" },
    ],
  },
  {
    keys: ["超市", "商场", "货架", "收银"],
    rules: [
      { id: "r_loot", text: "别开那些货箱", forbid: "loot", carrier: "货箱", tell: "收银台小票：只取一件" },
      { id: "r_count", text: "最多只开一个箱", forbid: "count", limit: 1, carrier: "货箱", tell: "货架上的空位只有一个" },
      { id: "r_state", text: "别点亮招牌", forbid: "state", point: "招牌灯", value: "on", carrier: "招牌灯", tell: "灯亮了她就知道有人" },
      { id: "r_noise", text: "别出声", forbid: "noise", carrier: "环境", tell: "广播反复播同一句话" },
    ],
  },
];

/** 兜底（题材都不匹配时）：通用三条 */
export const WEIRD_FALLBACK_RULES: WeirdRuleSpec[] = [
  { id: "r_noise", text: "别出声", forbid: "noise", carrier: "环境", tell: "墙上那张纸条没写是什么规矩" },
  { id: "r_back", text: "别往回走", forbid: "back", carrier: "环境", tell: "来时的脚印一直在增加" },
  { id: "r_timer", text: "别待太久", forbid: "timer", limit: 300, carrier: "环境", tell: "墙上的倒计时还在走" },
];

/* ============================================================
   五、结局档位
   ============================================================ */

export const WEIRD_RANK_ORDER = ["SSS", "SS", "S", "A", "B", "C", "D"];

/** 结局档位配色（HUD 用） */
export const WEIRD_RANK_COLOR: Record<string, string> = {
  SSS: "var(--cd-gold-hi)",
  SS: "#ffc14d",
  S: "#7ec8ff",
  A: "#ff9f45",
  B: "#b7c3cf",
  C: "#8d9aa7",
  D: "#ff6b6b",
};

/**
 * 标准结局矩阵（SSS~D）—— AI 生成时用它做底，宿主结算时按 rank 顺序取**第一个达成**的。
 * need 全部为"下限"语义（收集数 ≥ / 存活 ≥ / 交互 ≥）。
 */
export function standardEndings(surviveSec = 60): WeirdEnding[] {
  return [
    { rank: "SSS", label: "解开心结", need: { truths: 3, choice: "answer" }, reward: [], text: "你说出了那三个字。她愣了很久，然后像水一样化开。" },
    { rank: "SS", label: "揭开真相", need: { truths: 3 }, reward: [], text: "你知道发生了什么。你什么也没说。" },
    { rank: "S", label: "摸到边", need: { truths: 1 }, reward: [], text: "你只知道了一半，剩下那一半留在这里。" },
    { rank: "A", label: "亲手了结", need: { bossKilled: true }, reward: [], text: "红衣散了。地上只剩一只空袖子。" },
    { rank: "B", label: "熬住了", need: { surviveSec, interacts: 3 }, reward: [], text: "你什么都没弄明白，但你活着出来了。" },
    { rank: "C", label: "侥幸", need: { surviveSec }, reward: [], text: "你只是没死。" },
    { rank: "D", label: "转身就走", need: {}, reward: [], text: "你在门口就退了回去。" },
  ];
}

/* ============================================================
   六、诡异度评分（5 维 × 0~3，≥10 才算合格）
   ============================================================ */

export interface WeirdScore {
  score: number;
  dims: { setting: number; rules: number; entity: number; present: number; story: number };
  gaps: string[];
}

/**
 * 给一个 spec.weird 打诡异度。
 * @param w       spec.weird（可能不完整）
 * @param extras  { hasProto: 是否用了原型图; hasTone: 是否有天气/时段; hudRules: HUD 上是否明写忌讳 }
 */
export function scoreWeird(w: any, extras?: { hasProto?: boolean; hasTone?: boolean; hudRules?: boolean }): WeirdScore {
  const dims = { setting: 0, rules: 0, entity: 0, present: 0, story: 0 };
  const gaps: string[] = [];
  const st = w?.setting || {};

  // ① 设定层：origin / truth / heart
  if (String(st.origin || "").trim()) dims.setting += 1; else gaps.push("缺诡异来源");
  if (Array.isArray(st.truth) && st.truth.filter(Boolean).length >= 1) dims.setting += 1; else gaps.push("缺真相");
  if (String(st.heart || "").trim()) dims.setting += 1; else gaps.push("缺心结");

  // ② 规则层：条数 / 载体 / 线索
  const rules: WeirdRuleSpec[] = Array.isArray(w?.rules) ? w.rules : [];
  if (rules.length >= 3) dims.rules += 1; else gaps.push(`规则不足 3 条（现有 ${rules.length}）`);
  const withCarrier = rules.filter((r) => String(r?.carrier || "").trim()).length;
  if (withCarrier === rules.length && rules.length > 0) dims.rules += 1; else gaps.push("有规则没有载体");
  if (rules.some((r) => String(r?.tell || "").trim())) dims.rules += 1; else gaps.push("没有线索 tell");

  // ③ 实体层：boss（或 ≥2 种怪）/ NPC / 会触发规则的怪
  const mobs: WeirdMob[] = Array.isArray(w?.mobs) ? w.mobs : [];
  if (w?.boss || mobs.length >= 2) dims.entity += 1; else gaps.push("没有 boss，也没有两种以上的怪");
  if (Array.isArray(w?.npcs) && w.npcs.length >= 1) dims.entity += 1; else gaps.push("没有 NPC");
  if (mobs.some((m) => String(m?.onHit || "").trim())) dims.entity += 1; else gaps.push("没有会触发规则的怪");

  // ④ 表现层：原型图 / 天气时段 / HUD 明写
  if (extras?.hasProto) dims.present += 1; else gaps.push("没有原型图");
  if (extras?.hasTone !== false) dims.present += 1; else gaps.push("没有天气时段");
  if (extras?.hudRules !== false) dims.present += 1; else gaps.push("HUD 没明写忌讳");

  // ⑤ 叙事层：入场剧情 / 剧情节点 / 结局分支
  const endings: WeirdEnding[] = Array.isArray(w?.endings) ? w.endings : [];
  if (String(w?.story?.intro?.text || "").trim()) dims.story += 1; else gaps.push("没有入场剧情");
  if (Array.isArray(w?.story?.beats) && w.story.beats.length >= 2) dims.story += 1; else gaps.push("剧情节点不足 2 个");
  if (endings.length >= 2) dims.story += 1; else gaps.push("结局档位不足 2 档");

  const score = dims.setting + dims.rules + dims.entity + dims.present + dims.story;
  return { score, dims, gaps };
}

/** 合格线（低于它要自动补齐） */
export const WEIRD_SCORE_MIN = 10;

/* ============================================================
   七、载体校验（生成期硬门）
   ============================================================ */

export interface WeirdCarrierProbe {
  /** 可开关物（interact.action = toggle）的名字 */
  toggles: string[];
  /** 可开箱物（interact.action = loot 或 CHEST）的名字 */
  loots: string[];
  /** 命名空间 */
  areas: WeirdArea[];
}

/** 规则所需的载体是否存在 */
export function ruleCarrierOk(rule: WeirdRuleSpec, probe: WeirdCarrierProbe): boolean {
  const f = String(rule?.forbid || "");
  if (f === "state") return !!rule.point && probe.toggles.includes(String(rule.point));
  if (f === "loot") return probe.loots.length > 0;
  if (f === "count") return probe.loots.length > 0;
  if (f === "area") {
    const nm = String(rule.carrier || "");
    return !!nm && probe.areas.some((a) => a.name === nm || a.id === nm);
  }
  // noise / back / timer / touch → 环境规则，无需载体（但要有 tell）
  return true;
}

/** 给规则补上默认线索 / 惩罚 / 参数 */
export function fillRuleDefaults(rule: WeirdRuleSpec, carrierName = ""): WeirdRuleSpec {
  const r: WeirdRuleSpec = { ...rule };
  const rec = WEIRD_RULE_RECIPES[r.forbid];
  if (rec) {
    if (!r.text) r.text = rec.text.replace("{C}", carrierName || "那个东西").slice(0, 10);
    if (!r.tell) r.tell = rec.tell;
    if (!r.punish) r.punish = rec.punish;
  }
  const p = WEIRD_RULE_PARAMS[r.forbid];
  if (p) {
    if (p.limit != null && !(r.limit > 0)) r.limit = p.limit;
    if (p.value != null && !r.value) r.value = p.value;
  }
  if (!r.carrier && carrierName) r.carrier = carrierName;
  if (!r.id) r.id = `r_${r.forbid}_${Math.abs(hashStr(r.text + r.forbid)).toString(36)}`;
  return r;
}

/* ============================================================
   八、兜底模板（agent 挂了也有诡异副本）
   ============================================================ */

export interface WeirdTemplate {
  origin: WeirdOriginDef;
  /** 真相碎片（名字 + 描述 + 相对落点） */
  truths: Array<{ id: string; name: string; desc: string; at: { x: number; y: number } }>;
  boss: WeirdBoss;
  mobs: WeirdMob[];
  npcs: WeirdNpc[];
  areas: WeirdArea[];
  rules: WeirdRuleSpec[];
  /** 交互点（物件） */
  interact: Array<{ kind: string; desc: string; action?: string; init_state?: string }>;
  /** 剧情（入场 + 节点 + 心结点） */
  story: WeirdStory;
  /** 结局（reward 由程序按档位给） */
  endings: WeirdEnding[];
}

/**
 * 三套内置诡异模板（按 seed 选一套）。
 * ★ 兜底也必须诡异 —— 这是 P0 底线（agent 超时/报错时副本仍然有设定、有规则、有 boss）。
 */
export function weirdTemplates(): WeirdTemplate[] {
  const wedding = WEIRD_ORIGINS[0];
  return [
    {
      origin: wedding,
      story: {
        intro: { who: "喜鹊楼", text: "门上的红纸还湿着。你推门进去，轿子空着，红烛却已经点了一半。" },
        beats: [
          { seq: 0, who: "？？？", text: "轿杆是热的。刚才还有人抬过。" },
          { seq: 1, who: "守夜人", text: "……（他朝墙上的划痕指了指，然后捂住你的嘴）" },
          { seq: 2, who: "喜帖", text: "烛灭之前，别让她看见光。——落款是一个时辰前" },
          { seq: 3, who: "媒婆", text: "穿上的都回不来。你要当第三个？" },
          { seq: 4, who: "？？？", text: "你数到第二十三道，就数不下去了。" },
          { seq: 5, who: "红衣新娘", text: "你也是来试的吗？……那你愿意吗？" },
        ],
        choice: {
          who: "红衣新娘",
          text: "你也是来试的吗？……那你愿意吗？",
          point: "铜镜",
          options: [
            { id: "answer", text: "我愿意" },
            { id: "late", text: "对不起，我来晚了" },
            { id: "silent", text: "（沉默，转身离开）" },
          ],
        },
      },
      endings: standardEndings(60),
      truths: [
        { id: "t1", name: "划痕墙", desc: "墙上二十三道划痕，最后一道没划完", at: { x: 6, y: -2 } },
        { id: "t2", name: "旧喜帖", desc: "喜帖上的名字被人反复描过", at: { x: -6, y: 3 } },
        { id: "t3", name: "铜镜", desc: "镜里的人穿着同一件嫁衣", at: { x: 0, y: -6 } },
      ],
      boss: {
        id: "bride", name: "红衣新娘", desc: "盖头遮脸的新娘，站在帘门后面",
        entityType: "ZOMBIE", at: { x: 10, y: -3 }, weakAfter: 3,
        phases: [
          { id: "p1", until: 1, immune: true, reduce: 0, desc: "她只是站着，谁也伤不了她" },
          { id: "p2", until: 2, immune: false, reduce: 0.9, desc: "嫁衣显形，伤害几乎打不动" },
          { id: "p3", until: 99, immune: false, reduce: 0, desc: "红烛燃尽，她可以被杀死" },
        ],
        onKill: { drop: "红嫁衣", count: 1 },
      },
      mobs: [
        { id: "paper", name: "纸扎童", desc: "白纸糊的童像，纸面画着红腮", entityType: "GOBLIN", count: 4, onHit: "noise" },
        { id: "hag", name: "提灯婆", desc: "佝偻老妪，提一盏纸灯", entityType: "ORC", count: 1, onHit: "state", onHitPoint: "红烛" },
        { id: "horse", name: "纸马", desc: "纸扎白马，没有眼睛", entityType: "BAT", count: 2, onHit: "back" },
      ],
      npcs: [
        { id: "watchman", name: "守夜人", desc: "他不会说话，只朝墙上的划痕指", at: { x: -8, y: 6 } },
        { id: "matchmaker", name: "媒婆", desc: "「穿上的都回不来，你要当第三个？」", at: { x: -2, y: 2 } },
      ],
      areas: [{ id: "bride_room", name: "婚房", x: 10, y: -3, w: 8, h: 7 }],
      rules: themeRulesOf(["喜", "婚", "嫁", "新娘", "喜铺"]),   // ★ 婚礼组（此前下标 [0] 错位成树木组）
      interact: [
        { kind: "轿子", desc: "空轿子，轿杆是热的", action: "story" },
        { kind: "纸人堆", desc: "纸人嘴上贴着「噤声」纸条", action: "explore" },
        { kind: "红烛", desc: "一支还没点的红烛", action: "toggle", init_state: "off" },
        { kind: "喜帖", desc: "烛灭之前，别让她看见光", action: "explore" },
      ],
    },
    {
      origin: WEIRD_ORIGINS[1],
      story: {
        intro: { who: "旧住院部", text: "走廊的灯只剩应急灯还亮着。你推开门，值班表上的日期停在那天。" },
        beats: [
          { seq: 0, who: "值夜的护士", text: "交班时间是十二点。可今晚没有人来接班。" },
          { seq: 1, who: "病人", text: "他一直盯着天花板，问你：那天谁锁了门。" },
          { seq: 2, who: "值班表", text: "日期停在停电那晚，签名那一栏是空的。" },
        ],
        choice: {
          who: "值夜的护士",
          text: "那天晚上……是我锁的门。你要替我守着吗？",
          point: "心电监护仪",
          options: [
            { id: "answer", text: "我来替你守" },
            { id: "late", text: "对不起，我来晚了" },
            { id: "silent", text: "（沉默，转身离开）" },
          ],
        },
      },
      endings: standardEndings(60),
      truths: [
        { id: "t1", name: "值班表", desc: "值班表上的日期停在停电那晚", at: { x: -5, y: 4 } },
        { id: "t2", name: "404 门牌", desc: "404 房号的门牌被人拧过", at: { x: 8, y: -4 } },
      ],
      boss: {
        id: "nurse", name: "值夜的护士", desc: "她还在等交班",
        entityType: "ZOMBIE", at: { x: 8, y: -4 }, weakAfter: 2,
        phases: [
          { id: "p1", until: 1, immune: true, reduce: 0, desc: "她在走廊那头，没看见你" },
          { id: "p2", until: 9, immune: false, reduce: 0.5, desc: "她开始朝你这边走" },
        ],
        onKill: { drop: "值班表残页", count: 1 },
      },
      mobs: [
        { id: "orderly", name: "推车怪", desc: "推着空轮椅的护工", entityType: "GOBLIN", count: 3, onHit: "noise" },
        { id: "visitor", name: "探视者", desc: "拎着水果篮，却两手空空", entityType: "ORC", count: 1, onHit: "back" },
      ],
      npcs: [{ id: "patient", name: "病人", desc: "他一直盯着天花板", at: { x: -6, y: 5 } }],
      areas: [{ id: "ward404", name: "404 病房", x: 8, y: -4, w: 7, h: 6 }],
      rules: themeRulesOf(["医院", "住院", "病", "医护", "停电"]),   // ★ 医院组（此前下标 [1] 错位成婚礼组）
      interact: [
        { kind: "值班室", desc: "桌上的茶还冒着热气", action: "story" },
        { kind: "心电监护仪", desc: "屏幕上的波形一直很平", action: "explore" },
        { kind: "应急灯", desc: "拉闸式的应急灯", action: "toggle", init_state: "off" },
      ],
    },
    {
      origin: WEIRD_ORIGINS[3],
      story: {
        intro: { who: "水厂泵房", text: "泵还在响，却没在抽水。水已经漫到配电箱脚下。" },
        beats: [
          { seq: 0, who: "值守员", text: "别看水位标。看闸门。" },
          { seq: 1, who: "水位标尺", text: "水痕一年比一年高，高到没人再来看过。" },
          { seq: 2, who: "闸门手轮", text: "锈死了一半，但另一半还能转。" },
        ],
        choice: {
          who: "淹死的泵工",
          text: "你要是能打开那道闸，就替我把水放出去。",
          point: "闸门手轮",
          options: [
            { id: "answer", text: "我来开" },
            { id: "late", text: "对不起，我来晚了" },
            { id: "silent", text: "（沉默，转身离开）" },
          ],
        },
      },
      endings: standardEndings(60),
      truths: [
        { id: "t1", name: "水位标尺", desc: "标尺上的水痕比房租还高", at: { x: -4, y: 5 } },
        { id: "t2", name: "闸门手轮", desc: "手轮锈死了一半", at: { x: 9, y: -5 } },
      ],
      boss: {
        id: "drowned", name: "淹死的泵工", desc: "他还在拧那个手轮",
        entityType: "ZOMBIE", at: { x: 9, y: -5 }, weakAfter: 2,
        phases: [
          { id: "p1", until: 1, immune: true, reduce: 0, desc: "水太深，他够不着你" },
          { id: "p2", until: 9, immune: false, reduce: 0.3, desc: "水位开始下降" },
        ],
        onKill: { drop: "闸门钥匙", count: 1 },
      },
      mobs: [
        { id: "surfer", name: "漂着的尸体", desc: "顺流而下撞过来", entityType: "BAT", count: 3, onHit: "back" },
        { id: "screamer", name: "水闸报警器", desc: "一直在响的旧警报", entityType: "GOBLIN", count: 2, onHit: "noise" },
      ],
      npcs: [{ id: "watcher", name: "值守员", desc: "他看着水位，一句话不说", at: { x: -7, y: 3 } }],
      areas: [{ id: "flooded", name: "淹掉的配电间", x: 9, y: -5, w: 8, h: 6 }],
      rules: themeRulesOf(["矿", "巷", "矿井", "岔口", "水厂", "泵"]),   // ★ 矿/水厂组（此前下标 [3] 错位成学校组）
      interact: [
        { kind: "泵房", desc: "泵还在响，只是没在抽水", action: "story" },
        { kind: "水位标尺", desc: "水痕一年比一年高", action: "explore" },
        { kind: "应急灯", desc: "水位线上的应急灯", action: "toggle", init_state: "off" },
      ],
    },
  ];
}

/* ============================================================
   九、小工具
   ============================================================ */

function hashStr(s: string): number {
  let h = 5381;
  const str = String(s || "");
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h | 0;
}

/** 按来源关键词匹配题材规则库 */
export function themeRulesFor(origin: string): WeirdRuleSpec[] {
  const o = String(origin || "");
  for (const g of WEIRD_THEME_RULES) {
    if (g.keys.some((k) => o.includes(k))) return g.rules.map((r) => ({ ...r }));
  }
  // ★ 兜底也**同题化**（2026-12-17）：固定文案（「别出声」）与副本无关 → 用户看着莫名其妙。
  //   把诡异来源里的主体词带进规则文案（取前 6 字），让每份副本的规矩都像为它写的。
  const subject = o.replace(/^(千年|百年|上古)?/, "").slice(0, 6) || "它";
  return WEIRD_FALLBACK_RULES.map((r) => {
    const next = { ...r };
    if (next.forbid === "noise") {
      next.text = `别出声，${subject}听得见`;
      next.tell = `${subject}安静得反常——连风都绕着走`;
    } else if (next.forbid === "back") {
      next.text = `别往回走，${subject}记路`;
      next.tell = `来时的痕迹比来时多了一道`;
    } else if (next.forbid === "timer") {
      next.text = `别待太久，${subject}等得起`;
      next.tell = `墙上的刻痕在一点点加深`;
    }
    return next;
  });
}

/** 由 origin 找对应的来源定义（用于心结配对） */
export function originDefFor(origin: string): WeirdOriginDef | null {
  const o = String(origin || "");
  return WEIRD_ORIGINS.find((x) => o.includes(x.title) || x.keywords.some((k) => o.includes(k))) || null;
}

/* ============================================================
   十、AI 生成结果的「校验 + 自动补齐」
   ------------------------------------------------------------
   流程（诡异副本.增强.v2.详细.md §4.3 / §2.5）：
     ① 设定层：origin / truth / heart 缺 → 从玩家设定或模板补
     ② 实体层：boss / 怪 / NPC 缺 → 从模板补
     ③ 规则层：**载体校验**（无载体 → 丢弃）→ 数量不够 → 从题材规则库补
     ④ 结局层：档位不足 2 → 用标准矩阵（SSS~D）
     ⑤ 剧情层：入场 / 节点 / 心结点缺 → 从模板补
     ⑥ 交互点：为每个真相碎片与心结点补探查点（action=truth / choice）
   ★ 这是「诡异度 ≥10 才准落档」的执行者 —— 缺什么补什么，不让副本退化。
   ============================================================ */

export interface WeirdValidateOpts {
  /** ★ 副本名（2026-12-17）：入场剧情按它同题拼装（不用固定模板场所） */
  title?: string;
  /** 玩家/骰子给的诡异来源 */
  origin?: string;
  /** 玩家/骰子给的心结 */
  heart?: string;
  truthCount?: number;
  ruleCount?: number;
  hasBoss?: boolean;
  mobCount?: number;
  npcCount?: number;
  surviveSec?: number;
  seed?: number;
  /** 已有交互点（载体校验用） */
  interact?: Array<{ kind: string; desc?: string; action?: string; init_state?: string }>;
}

export interface WeirdValidated {
  weird: WeirdSpec;
  interact: Array<{ kind: string; desc?: string; action?: string; init_state?: string }>;
  score: WeirdScore;
}

export function validateWeirdDesign(design: any, opts?: WeirdValidateOpts): WeirdValidated {
  const o = opts || {};
  const seed = Math.abs(Math.round(Number(o.seed ?? 0))) || 1;
  const tpls = weirdTemplates();
  // ★ 2026-12-30：兜底模板**优先按 origin 主题匹配**——此前 seed%3 随机抽，
  //   抽中别的主题时「同名真相借坐标」借不到 → 真相 at 全 null（热点乱落位）。
  const _origin0 = String((design?.weird?.setting?.origin) || o.origin || "");
  const tpl = tpls.find((t) => _origin0.includes(t.origin.title) || t.origin.keywords.some((k) => _origin0.includes(k)))
    || tpls[seed % tpls.length];

  const src = (design?.weird && typeof design.weird === "object") ? design.weird : ({} as any);
  const st = (src.setting && typeof src.setting === "object") ? src.setting : ({} as any);

  // ① 设定层
  const origin = String(st.origin || o.origin || tpl.origin.origin).trim();
  const heart = String(st.heart || o.heart || tpl.origin.heart).trim();
  const truthList = (Array.isArray(st.truth) ? st.truth : []).map((t: any) => String(t || "").trim()).filter(Boolean);
  const truth = truthList.length ? truthList.slice(0, 3) : tpl.origin.truth.slice();

  // ② 真相碎片
  const wantTruths = Math.max(1, Math.min(4, Math.round(o.truthCount ?? 3)));
  const truths: WeirdTruth[] = (Array.isArray(src.truths) ? src.truths : [])
    .filter((t: any) => t && String(t.name || "").trim())
    .slice(0, 4)
    .map((t: any, i: number) => ({
      id: String(t.id || `t${i + 1}`).slice(0, 24),
      name: String(t.name).slice(0, 20),
      desc: String(t.desc || "").slice(0, 60),
      // ★ 落点（世界坐标，米）—— 缺省从模板里同名真相点借
      at: (t.at && typeof t.at === "object")
        ? { x: Number(t.at.x) || 0, y: Number(t.at.y) || 0 }
        : (tpl.truths.find((x) => x.name === String(t.name))?.at
          ? { ...(tpl.truths.find((x) => x.name === String(t.name))!.at) }
          : undefined),
    }));
  if (truths.length < wantTruths) {
    for (const t of tpl.truths) {
      if (truths.length >= wantTruths) break;
      if (truths.some((x) => x.name === t.name)) continue;
      truths.push({ id: t.id, name: t.name, desc: t.desc, at: { ...t.at } });
    }
  }

  // ③ 命名空间
  const areas: WeirdArea[] = (Array.isArray(src.areas) ? src.areas : [])
    .filter((a: any) => a && String(a.name || "").trim())
    .slice(0, 4)
    .map((a: any, i: number) => ({
      id: String(a.id || `area${i + 1}`).slice(0, 24),
      name: String(a.name).slice(0, 20),
      x: Number(a.x) || 0, y: Number(a.y) || 0,
      w: Math.max(1, Math.round(Number(a.w) || 6)),
      h: Math.max(1, Math.round(Number(a.h) || 6)),
    }));
  if (!areas.length) areas.push(...tpl.areas.map((a) => ({ ...a })));

  // ④ 交互点（载体来源）——设计单的 interact + 真相点 + 心结点
  const interact: Array<{ kind: string; desc?: string; action?: string; init_state?: string; at?: { x: number; y: number } }> = [];
  const pushInteract = (it: any) => {
    if (!it || !String(it.kind || "").trim()) return;
    if (interact.some((x) => x.kind === String(it.kind))) return;
    interact.push({
      kind: String(it.kind).slice(0, 20),
      desc: String(it.desc || "").slice(0, 60),
      action: String(it.action || "explore").slice(0, 12),
      init_state: it.init_state ? String(it.init_state).slice(0, 12) : undefined,
      at: (it.at && typeof it.at === "object") ? { x: Number(it.at.x) || 0, y: Number(it.at.y) || 0 } : undefined,
    });
  };
  // 设计单的 interact 先占位（它的 action 决定 state/loot 规则能不能用）
  (Array.isArray(o.interact) ? o.interact : (Array.isArray(design?.interact) ? design.interact : []))
    .forEach((it: any) => pushInteract(it));
  // ★ 可开关物（state 规则的载体）：设计单没给 toggle 就用模板里的
  if (!interact.some((x) => x.action === "toggle")) tpl.interact.forEach((it) => pushInteract(it));
  // ★ 真相碎片 → 探查点（action=truth）
  for (const t of truths) pushInteract({ kind: t.name, desc: t.desc, action: "truth", at: t.at });
  // ★ 心结点 → 探查点（action=choice）
  const storyIn = (src.story && typeof src.story === "object") ? src.story : null;
  const choice = (storyIn?.choice && typeof storyIn.choice === "object" && Array.isArray(storyIn.choice.options))
    ? {
      who: String(storyIn.choice.who || tpl.story.choice?.who || "？？？").slice(0, 20),
      text: String(storyIn.choice.text || tpl.story.choice?.text || "").slice(0, 200),
      point: String(storyIn.choice.point || tpl.story.choice?.point || truths[truths.length - 1]?.name || "她").slice(0, 20),
      options: storyIn.choice.options.filter((x: any) => x && String(x.text || "").trim()).slice(0, 4)
        .map((x: any, i: number) => ({ id: String(x.id || `opt${i + 1}`).slice(0, 24), text: String(x.text).slice(0, 40) })),
    }
    : (tpl.story.choice ? { ...tpl.story.choice, options: tpl.story.choice.options.map((x) => ({ ...x })) } : null);
  if (choice) {
    const chTruth = truths.find((x) => x.name === choice.point);
    pushInteract({ kind: choice.point, desc: choice.text, action: "choice", at: chTruth?.at });
  }

  // ⑤ 规则（五元组）+ 载体校验
  const probe: WeirdCarrierProbe = {
    toggles: interact.filter((x) => x.action === "toggle").map((x) => x.kind),
    loots: interact.filter((x) => x.action === "loot").map((x) => x.kind),
    areas,
  };
  // ★ 设计单里有宝箱 → 地图上就会有 CHEST 对象（编译时落）→ loot/count 规则有载体
  if (Array.isArray(design?.chests) && design.chests.length && !probe.loots.length) probe.loots.push("箱子");
  const wantRules = Math.max(3, Math.min(6, Math.round(o.ruleCount ?? 4)));
  let rules: WeirdRuleSpec[] = (Array.isArray(src.rules) ? src.rules : [])
    .filter((r: any) => r && String(r.forbid || "").trim())
    .slice(0, 6)
    .map((r: any, i: number) => fillRuleDefaults({
      id: String(r.id || `r_${i}`).slice(0, 24),
      text: String(r.text || "").slice(0, 40),
      forbid: String(r.forbid),
      limit: r.limit != null ? Math.max(1, Math.round(Number(r.limit) || 0)) : undefined,
      area: (r.area && typeof r.area === "object") ? {
        x: Number(r.area.x) || 0, y: Number(r.area.y) || 0,
        w: Math.max(1, Math.round(Number(r.area.w) || 6)),
        h: Math.max(1, Math.round(Number(r.area.h) || 6)),
      } : undefined,
      point: r.point ? String(r.point).slice(0, 24) : undefined,
      value: r.value ? String(r.value).slice(0, 12) : undefined,
      carrier: r.carrier ? String(r.carrier).slice(0, 24) : undefined,
      tell: r.tell ? String(r.tell).slice(0, 80) : undefined,
      punish: (["fail", "hp", "boss_wake"].includes(String(r.punish)) ? String(r.punish) : undefined) as any,
      activeFrom: r.activeFrom != null ? Math.max(0, Math.round(Number(r.activeFrom) || 0)) : undefined,
      activeUntil: r.activeUntil != null ? Math.max(0, Math.round(Number(r.activeUntil) || 0)) : undefined,
    }, String(r.carrier || r.point || "")));
  // ★ 载体校验：无载体的规则直接丢（它永远不会触发 = 假诡异）
  rules = rules.filter((r) => {
    if (!ruleCarrierOk(r, probe)) return false;
    // area 规则必须有命名空间（否则 HUD 上只能显示裸坐标）
    if (r.forbid === "area" && !String(r.carrier || "").trim()) return false;
    return true;
  });
  // ★ 数量不够 → 从题材规则库补（按载体可用性挑）
  const theme = themeRulesFor(origin);
  for (const cand of theme) {
    if (rules.length >= wantRules) break;
    if (rules.some((r) => r.forbid === cand.forbid)) continue;
    const c = fillRuleDefaults({ ...cand }, String(cand.carrier || ""));
    if (!ruleCarrierOk(c, probe)) continue;
    rules.push(c);
  }
  for (const cand of WEIRD_FALLBACK_RULES) {
    if (rules.length >= wantRules) break;
    if (rules.some((r) => r.forbid === cand.forbid)) continue;
    rules.push(fillRuleDefaults({ ...cand }));
  }

  // ⑥ 实体（boss / 怪 / NPC）——数值一律程序算（前端只写名字/描述）
  const wantBoss = o.hasBoss !== false;
  let boss: WeirdBoss | null = (src.boss && typeof src.boss === "object" && String(src.boss.name || "").trim())
    ? {
      id: String(src.boss.id || "boss").slice(0, 24),
      name: String(src.boss.name).slice(0, 20),
      desc: String(src.boss.desc || "").slice(0, 60),
      entityType: String(src.boss.entityType || "ZOMBIE").toUpperCase(),
      at: src.boss.at, weakAfter: Math.max(1, Math.min(4, Math.round(Number(src.boss.weakAfter) || 3))),
      phases: Array.isArray(src.boss.phases) ? src.boss.phases : undefined,
      onKill: src.boss.onKill,
    }
    : null;
  if (wantBoss && !boss) boss = { ...tpl.boss };
  if (!wantBoss) boss = null;

  const wantMobs = Math.max(0, Math.min(5, Math.round(o.mobCount ?? 2)));
  let mobs: WeirdMob[] = (Array.isArray(src.mobs) ? src.mobs : [])
    .filter((m: any) => m && String(m.name || "").trim())
    .slice(0, 5)
    .map((m: any, i: number) => ({
      id: String(m.id || `m${i + 1}`).slice(0, 24),
      name: String(m.name).slice(0, 20),
      desc: String(m.desc || "").slice(0, 60),
      entityType: String(m.entityType || "GOBLIN").toUpperCase(),
      count: Math.max(1, Math.min(4, Math.round(Number(m.count) || 1))),
      onHit: m.onHit ? String(m.onHit).slice(0, 12) : undefined,
      onHitPoint: m.onHitPoint ? String(m.onHitPoint).slice(0, 24) : undefined,
      onHitPunish: (["fail", "hp", "boss_wake"].includes(String(m.onHitPunish)) ? String(m.onHitPunish) : "hp") as any,
    }));
  if (mobs.length < wantMobs) {
    for (const m of tpl.mobs) {
      if (mobs.length >= wantMobs) break;
      if (mobs.some((x) => x.name === m.name)) continue;
      mobs.push({ ...m, onHitPunish: (m.onHitPunish || "hp") as any });
    }
  }
  if (!mobs.length && wantMobs > 0) mobs = tpl.mobs.slice(0, wantMobs).map((m) => ({ ...m }));

  const wantNpcs = Math.max(0, Math.min(3, Math.round(o.npcCount ?? 1)));
  let npcs: WeirdNpc[] = (Array.isArray(src.npcs) ? src.npcs : [])
    .filter((n: any) => n && String(n.name || "").trim())
    .slice(0, 4)
    .map((n: any, i: number) => ({
      id: String(n.id || `n${i + 1}`).slice(0, 24),
      name: String(n.name).slice(0, 20),
      desc: String(n.desc || "").slice(0, 60),
    }));
  if (npcs.length < wantNpcs) {
    for (const n of tpl.npcs) {
      if (npcs.length >= wantNpcs) break;
      if (npcs.some((x) => x.name === n.name)) continue;
      npcs.push({ ...n });
    }
  }

  // ⑦ 结局矩阵（至少两档）
  const surviveSec = Math.max(10, Math.min(600, Math.round(o.surviveSec ?? 60)));
  let endings: WeirdEnding[] = (Array.isArray(src.endings) ? src.endings : [])
    .filter((e: any) => e && String(e.rank || "").trim())
    .slice(0, 7)
    .map((e: any) => ({
      rank: String(e.rank).toUpperCase().slice(0, 3),
      label: String(e.label || e.rank).slice(0, 16),
      need: (e.need && typeof e.need === "object") ? e.need : undefined,
      reward: (Array.isArray(e.reward) ? e.reward : []).filter((r: any) => r && String(r.name || "").trim()).slice(0, 3)
        .map((r: any) => ({ name: String(r.name).slice(0, 20), count: Math.max(1, Math.min(9, Math.round(Number(r.count) || 1))) })),
      text: String(e.text || "").slice(0, 120),
    }));
  if (endings.length < 2) endings = standardEndings(surviveSec);

  // ⑧ 剧情
  // ★ 入场剧情兜底改成**同题拼装**（2026-12-17）：原先缺 story 时用固定模板
  //   （喜鹊楼：红纸/轿子/红烛）→ 玩家做「柳树村」却看到「喜鹊楼」的入场剧情。
  //   现在按 setting.origin + heart + 副本名拼一句同题的入场。
  const topicWho = String((o as any).title || origin || "入场").slice(0, 20);
  const topicIntro = {
    who: topicWho,
    text: `${String(origin || "").slice(0, 40)}。${String(heart || "").slice(0, 30)}。空气里有什么在看着你。`.slice(0, 200),
  };
  const story: WeirdStory = {
    intro: (storyIn?.intro && typeof storyIn.intro === "object" && String(storyIn.intro.text || "").trim())
      ? { who: String(storyIn.intro.who || "入场").slice(0, 20), text: String(storyIn.intro.text).slice(0, 200) }
      : topicIntro,
    beats: (Array.isArray(storyIn?.beats) ? storyIn.beats : [])
      .filter((b: any) => b && String(b.text || "").trim())
      .slice(0, 8)
      .map((b: any, i: number) => ({
        seq: Math.max(0, Math.round(Number(b.seq) || i)),
        at: b.at, who: String(b.who || "？？？").slice(0, 20), text: String(b.text).slice(0, 200),
      })),
    choice: choice || undefined,
  };
  if (!story.beats || story.beats.length < 2) {
    story.beats = [
      { seq: 0, who: topicWho, text: `${String(origin || "").slice(0, 30)}。痕迹还是新的。`.slice(0, 200) },
      { seq: 1, who: "？？？", text: `${String(heart || "它要的东西").slice(0, 24)}……你听见了。`.slice(0, 200) },
    ];
  }

  const weird: WeirdSpec = {
    setting: { origin, heart, truth, tell: String(st.tell || "").slice(0, 120) || undefined },
    truths,
    boss,
    mobs,
    npcs,
    areas,
    rules,
    endings,
    story,
    surviveSec,
  };
  const score = scoreWeird(weird, { hasProto: true, hasTone: true, hudRules: true });
  return { weird, interact, score };
}
