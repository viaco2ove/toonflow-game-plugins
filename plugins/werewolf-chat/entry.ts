/**
 * 暗夜狼人杀 · 后端权威逻辑（entry.ts → esbuild → entry.js）
 *
 * 协议（与 templates/turn-based 一致）：
 *   iframe ─postMessage─► 宿主 ─POST /plugin/tick─► handle_action 结算一次 ──► 回完整 state
 *   前端只负责演出，所有规则/身份/随机全部在这里，前端拿不到未开牌的隐藏信息。
 *
 * action 清单：
 *   open / tick              读状态（首次给 lobby）
 *   set_options              改板子 / AI 档位 / 节奏（仅开局前）
 *   start                    发牌开局（慢锁）
 *   reveal_ack               确认身份 → 进第一夜
 *   advance / advance_ai     推进一个场景（慢锁）
 *   player_action            玩家抉择：{kind, option} 或 {kind:"speech"|"last_words", text}
 *   player_speech            语义同 player_action 的文本分支
 *   replay_generate          生成本局复盘（慢锁）
 *   exit                     离席回选人（前端本地复位 LOBBY；这里只清 await，不结束小游戏会话）
 */

const ENGINE_VERSION = "0.4.0";

type Any = any;

const CAST = [
  { name: "顾行舟", job: "夜班法医", persona: "冷静" },
  { name: "沈知白", job: "出版社编辑", persona: "圆滑" },
  { name: "陆一鸣", job: "刑警", persona: "激进" },
  { name: "姜栖", job: "话剧演员", persona: "轻盈" },
  { name: "温以宁", job: "心理咨询师", persona: "温和" },
  { name: "裴砚", job: "中学教师", persona: "直白" },
  { name: "谢清晏", job: "律师", persona: "老练" },
  { name: "宋观澜", job: "古董商", persona: "阴沉" },
  { name: "江逾白", job: "酒吧调酒师", persona: "尖锐" },
  { name: "阮明烛", job: "殡仪馆化妆师", persona: "疏离" },
  { name: "闻人照", job: "记者", persona: "试探" },
  { name: "卫孤舟", job: "夜巡保安", persona: "沉默" },
];

/** 兜底规则（地图集 rules 覆盖它） */
const DEFAULT_RULES = { allowBadge: true, witchSelfSave: true, maxDays: 0 };

/**
 * 宿主注入的故事角色 → 狼人杀选人候选。
 *
 * 来源：ctx.roles（宿主 buildMiniGameRoleOptions：玩家 + 在场 NPC）。
 *   avatarPath   = 宿主立绘（前景角色图，写在 /1/game/... 或插件相对路径）
 *   avatarBgPath = 角色背景图（scene.jpg 一类的画布底图）
 * 前端拿到后用 resolveAssetPath() 还原成可用 URL（站内绝对路径直取宿主 origin）。
 */
function rosterFromCtx(ctx: Any): Any[] {
  const roles = ctx && Array.isArray(ctx.roles) ? ctx.roles : [];
  const out: Any[] = [];
  for (const r of roles) {
    const id = str(r && (r.id || r.roleId), "");
    const name = str(r && r.name, "");
    if (!id && !name) continue;
    if (out.some((x: Any) => x.id === (id || name))) continue;
    out.push({
      id: id || name,
      name: name || id,
      job: str(r && (r.roleType || r.role_type), "故事角色"),
      desc: str(r && r.description, "").slice(0, 60),
      av: str(r && r.avatarPath, ""),
      avbg: str(r && r.avatarBgPath, ""),
      // ★ 1.3.5：角色自己的音色（宿主故事角色上就挂着）
      //   克隆参考音频 → 那个角色本音；预置音色 → 宿主音色库里的那一档
      vm: str(r && (r.voiceMode || r.voice_mode), ""),
      vref: str(r && (r.voiceReferenceAudioPath || r.voice_reference_audio_path), ""),
      vpreset: str(r && (r.voicePresetId || r.voice_preset_id), ""),
      vtext: str(r && (r.voicePromptText || r.voice_prompt_text), "").slice(0, 200),
    });
  }
  return out;
}

const ROLE_LABEL: Record<string, string> = {
  villager: "村民",
  werewolf: "狼人",
  white_wolf_king: "白狼王",
  seer: "预言家",
  witch: "女巫",
  hunter: "猎人",
  guard: "守卫",
  idiot: "白痴",
};

const WOLF_ROLES = ["werewolf", "white_wolf_king"];
const GOD_ROLES = ["seer", "witch", "hunter", "guard", "idiot"];

type BoardDef = {
  seats: number;
  wolves: number;
  wwk: number;
  gods: string[];
  villagers: number;
  win: "city" | "side";
  label: string;
  sub: string;
};

const BOARDS: Record<string, BoardDef> = {
  "8p": { seats: 8, wolves: 3, wwk: 0, gods: ["seer", "witch", "hunter"], villagers: 2, win: "city", label: "8 人局", sub: "3 狼 · 预女猎 · 2 民 · 屠城" },
  "9p": { seats: 9, wolves: 3, wwk: 0, gods: ["seer", "witch", "hunter"], villagers: 3, win: "city", label: "9 人局", sub: "3 狼 · 预女猎 · 3 民 · 屠城" },
  "10p": { seats: 10, wolves: 2, wwk: 1, gods: ["seer", "witch", "hunter", "guard"], villagers: 3, win: "side", label: "10 人局", sub: "2 狼 + 白狼王 · 预女猎守 · 3 民" },
  "11p": { seats: 11, wolves: 3, wwk: 1, gods: ["seer", "witch", "hunter", "guard", "idiot"], villagers: 2, win: "side", label: "11 人局", sub: "3 狼 + 白狼王 · 预女猎守 + 白痴 · 2 民" },
  "12p": { seats: 12, wolves: 3, wwk: 1, gods: ["seer", "witch", "hunter", "guard", "idiot"], villagers: 3, win: "side", label: "12 人局", sub: "3 狼 + 白狼王 · 预女猎守 + 白痴 · 3 民" },
};

/* ───────────────────────── 小工具 ───────────────────────── */

function str(v: Any, d = ""): string {
  const s = String(v == null ? "" : v).trim();
  return s || d;
}
function num(v: Any, d = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function pick1<T>(arr: T[], rnd: () => number): T | null {
  if (!arr.length) return null;
  return arr[Math.floor(rnd() * arr.length) % arr.length];
}
function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function isWolf(role: string): boolean {
  return WOLF_ROLES.indexOf(role) >= 0;
}
function seatLabel(seat: number): string {
  return `${seat + 1} 号`;
}

/* ───────────── v1.2：流程模式（标准 / 沉浸 / 旁观 / 流程） ───────────── */

type FlowMode = "standard" | "immersive" | "spectate" | "process";

function normFlow(v: Any): FlowMode {
  const s = String(v || "");
  if (s === "immersive" || s === "spectate" || s === "process") return s;
  return "standard";
}

function flowOf(s: Any): FlowMode {
  return normFlow(s && s.flow);
}

/** 玩家这一局到底占不占座位（旁观模式不占，全场 AI 跑） */
function playerSeated(s: Any): boolean {
  return flowOf(s) !== "spectate";
}

/** 过场：舞台除了字幕再给一层整屏演出（天黑 / 天亮 / 有人倒下 / 狼动手） */
function cutscene(s: Any, tag: string, t: string): void {
  q(s, { kind: "cutscene", tag, t });
}

/** 场所进场词（桌游模式）——「先坐下来，看看这是哪儿」 */
const VENUE_INTRO: Record<string, string> = {
  cafe:
    "推门进来的时候风把门口的铜铃撞了一下。几盏灯没全开，窗玻璃上挂着雨，杯子底部留着上一轮的水印。老板把牌推过来，说这桌不拼钱，只拼谁在说谎。",
  bbq:
    "塑料棚底下支着两张折叠桌，炭火还没灭，油星子时不时炸一下。签子扔了一桌，啤酒瓶冰得直滴水。有人把牌压在酱碟旁边，说别讲规矩了，先讲谁先开口。",
  rooftop:
    "天台的风把牌吹得直抖，城市在脚底下亮成一条河。有人拿手机压住牌角，有人蹲在矮墙边抽烟。远处有飞机的灯慢慢移过去，谁都不肯先承认自己在看牌。",
  forest:
    "林子里只剩一盏马灯挂在树杈上，雾在脚边打圈。椅子是从车上搬下来的，坐下去会陷进土里。有人低声说别走太远，这里手机没信号——于是所有话都得当面说。",
};

/** 故事模式进场词：有故事背景就用故事的，没有就用这句 */
const STORY_INTRO_FALLBACK =
  "这不是一场游戏。你们已经在这个世界里住了很久，桌上这些人你都认得——有人替你挡过事，有人欠你一条命。今晚灯一灭，谁动手都不算意外。";

/** 规则播报（设置里开了语音就会念出来） */
function rulesLines(s: Any): string[] {
  const cfg = boardOf(s);
  const wolves = cfg.wolves + (cfg.wwk || 0);
  const lines: string[] = [];
  lines.push(`这一桌 ${cfg.seats} 个人，${wolves} 个是狼，藏在剩下的好人里。`);
  lines.push("白天所有人睁眼说话、投票放逐一个人；夜里闭眼，狼人动手，神职各自行动。");
  lines.push("好人把狼全部票出去就赢；狼把好人杀到人数持平，狼就赢。");
  if (s.rules && s.rules.allowBadge !== false) lines.push("第一天先选警长，警徽多的那半票算数，警长倒下可以把徽移交出去。");
  lines.push("出局的人把牌翻开，谁是什么身份当场宣读——所以别指望藏到最后。");
  return lines;
}

/* ───────────────────────── 状态构造 ───────────────────────── */

function emptyState(ctx: Any): Any {
  return {
    v: 1,
    version: ENGINE_VERSION,
    gameId: "",
    seed: 0,
    board: "10p",
    boardLabel: BOARDS["10p"].label,
    boardSub: BOARDS["10p"].sub,
    phase: "LOBBY",
    phaseLabel: "待开局",
    day: 0,
    humanSeat: 0,
    players: [],
    me: null,
    badge: { holder: null, signup: [], candidates: [], tie: [], votes: {} },
    night: { wolf: null, seerResult: null, deaths: [] },
    votes: { by: {}, out: null, tie: [], tally: null, humanVote: null },
    speeches: [],
    log: [],
    queue: [],
    pendingAsk: null,
    await: "none",
    aiMode: "scripted",
    pace: "balanced",
    flow: "standard",
    ruleText: [],
    budget: { calls: 0, cap: 40 },
    result: null,
    replayId: null,
    notice: "",
    presence: { deadSeats: [], aliveCount: 0 },
    world: {
      name: str(ctx && ctx.worldName, ""),
      id: ctx && ctx.worldId != null ? String(ctx.worldId) : "",
      // ★ 0.6.0：故事模式的开场背景（宿主 ctx.globalBackground = t_storyWorld.settings.globalBackground）
      intro: str(ctx && (ctx.globalBackground || ctx.worldIntro), "").slice(0, 400),
    },
    // ★ 0.6.0：这局摆在哪儿（桌游模式的场所 / 故事模式）
    scene: { mode: "boardgame", venue: "cafe" },
    // ★ 0.4.0：故事角色选人 + 地图集
    roster: rosterFromCtx(ctx),
    castPick: [],
    mapset: { name: "", theme: "", events: [] },
    rules: { ...DEFAULT_RULES },
    secret: {},
  };
}

function boardOf(s: Any): BoardDef {
  return BOARDS[s.board] || BOARDS["10p"];
}

function seats(s: Any): Any[] {
  return Array.isArray(s.players) ? s.players : [];
}
function aliveSeats(s: Any): Any[] {
  return seats(s).filter((p: Any) => p && p.alive);
}
function aliveWolf(s: Any): Any[] {
  return aliveSeats(s).filter((p: Any) => isWolf(p.role));
}
function aliveGood(s: Any): Any[] {
  return aliveSeats(s).filter((p: Any) => !isWolf(p.role));
}
function playerAt(s: Any, seat: number): Any {
  return seats(s).find((p: Any) => p.seat === seat) || null;
}
function roleAt(s: Any, seat: number): string {
  const p = playerAt(s, seat);
  return p && p.role ? String(p.role) : "villager";
}
function humanSeat(s: Any): number {
  return num(s.humanSeat, 0);
}
function humanPlayer(s: Any): Any {
  return playerAt(s, humanSeat(s));
}
function humanAlive(s: Any): boolean {
  // 旁观模式玩家没上桌 → 所有「要不要上警／投谁」的抉择都交给 AI
  if (!playerSeated(s)) return false;
  const p = humanPlayer(s);
  return !!(p && p.alive);
}

function refreshPresence(s: Any): void {
  const alive = aliveSeats(s);
  s.presence = {
    deadSeats: seats(s).filter((p: Any) => !p.alive).map((p: Any) => p.seat),
    aliveCount: alive.length,
  };
  s.budget = s.budget || { calls: 0, cap: 40 };
}

/** 人类视角：只暴露自己的身份与笔记 */
function refreshMe(s: Any): void {
  const hp = humanPlayer(s);
  if (!hp) {
    s.me = null;
    return;
  }
  const role = String(hp.role || "villager");
  const sec = s.secret || {};
  s.me = {
    role,
    roleLabel: ROLE_LABEL[role] || role,
    align: isWolf(role) ? "wolf" : "village",
    name: hp.name,
    job: hp.job || "",
    alive: !!hp.alive,
    checked: Array.isArray(sec.seerChecks) ? sec.seerChecks.map((c: Any) => c.seat) : [],
    witchSave: !!sec.witchSaveLeft,
    witchPoison: !!sec.witchPoisonLeft,
    notes: Array.isArray(sec.notes) ? sec.notes.slice(-8) : [],
  };
  if (isWolf(role)) {
    const mates = seats(s)
      .filter((p: Any) => isWolf(p.role) && p.seat !== hp.seat)
      .map((p: Any) => `${p.seat + 1} 号 ${p.name}`);
    s.me.notes = s.me.notes.concat([{ day: num(s.day, 0), t: `队友：${mates.length ? mates.join("、") : "只有你自己"}` }]);
  }
}

function pushLog(s: Any, kind: string, t: string): void {
  s.log = Array.isArray(s.log) ? s.log : [];
  s.log.push({ day: num(s.day, 0), kind, t });
  if (s.log.length > 120) s.log = s.log.slice(-120);
}

function q(s: Any, beat: Any): void {
  s.queue = Array.isArray(s.queue) ? s.queue : [];
  s.queue.push(beat);
}
function clearQ(s: Any): void {
  s.queue = [];
}
function narr(s: Any, t: string, tag = ""): void {
  q(s, { kind: "narration", t, tag });
}
function sayBeat(s: Any, seat: number, t: string, kind = "speech"): void {
  const p = playerAt(s, seat);
  q(s, { kind, seat, name: p ? p.name : "", t });
}

function ask(s: Any, kind: string, title: string, prompt: string, options: Any[]): void {
  s.pendingAsk = { kind, title, prompt, options };
  s.await = "input";
}

/* ───────────────────────── 发牌 ───────────────────────── */

function buildGame(base: Any, ctx: Any): Any {
  const s = emptyState(ctx);
  const cfg = BOARDS[base.board] || BOARDS["10p"];
  s.board = base.board || "10p";
  s.boardLabel = cfg.label;
  s.boardSub = cfg.sub;
  s.aiMode = base.aiMode === "llm" ? "llm" : "scripted";
  s.pace = ["fast", "balanced", "cinema"].indexOf(base.pace) >= 0 ? base.pace : "balanced";
  // ★ v1.2：流程模式
  s.flow = normFlow(base.flow);
  s.ruleText = [];
  // ★ 0.6.0：场景（桌游模式的场所 / 故事模式）——只影响演出，不影响规则
  const sc = (base && base.scene && typeof base.scene === "object") ? base.scene : null;
  s.scene = {
    mode: sc && sc.mode === "story" ? "story" : "boardgame",
    venue: sc && sc.venue ? str(sc.venue, "cafe") : "cafe",
  };
  s.budget = { calls: 0, cap: s.pace === "fast" ? 12 : s.pace === "cinema" ? 80 : 40 };

  // ★ 地图集（tbg 包里的 mapset.json，由前端解包后随 start 一起传上来）：
  //   rules 改规则，events 改事件文案，name/theme 只做演出标注。
  const ms = (base && base.mapset && typeof base.mapset === "object") ? base.mapset : {};
  s.mapset = {
    name: str(ms.name, ""),
    theme: str(ms.theme, ""),
    events: Array.isArray(ms.events)
      ? ms.events.map((x: Any) => str(x, "")).filter((x: string) => !!x).slice(0, 24)
      : [],
  };
  s.rules = { ...DEFAULT_RULES, ...(ms.rules && typeof ms.rules === "object" ? ms.rules : {}) };
  const castIn: Any[] = Array.isArray(base.cast) ? base.cast : [];
  s.castPick = Array.isArray(base.castPick) ? base.castPick.map((x: Any) => str(x, "")) : [];

  const seed = Math.floor(Math.random() * 1e9);
  const rnd = mulberry32(seed);
  s.seed = seed;
  s.gameId = `ww_${seed.toString(36)}`;

  // 角色池
  const pool: string[] = [];
  for (let i = 0; i < cfg.wolves; i++) pool.push("werewolf");
  for (let i = 0; i < cfg.wwk; i++) pool.push("white_wolf_king");
  for (const g of cfg.gods) pool.push(g);
  for (let i = 0; i < cfg.villagers; i++) pool.push("villager");
  while (pool.length < cfg.seats) pool.push("villager");
  const roles = shuffle(pool.slice(0, cfg.seats), rnd);

  // ★ 1.3.5：开牌随机落座 —— 选人的先后顺序不再等于座位号，谁都可能坐 1 号，
  //   玩家本人（故事里 roleType=player 的那位）也跟着牌洗进某个座位。
  //   先按选人顺序凑齐一桌人（缺的用内置演员补位），再整桌洗牌发座。
  const seatDeck: Any[] = [];
  for (let i = 0; i < cfg.seats; i++) {
    const pick = castIn[i];
    const picked = pick && str(pick.name, "") ? pick : null;
    seatDeck.push(
      picked
        ? { pick: picked, fb: null, art: (i % 10) + 1 }
        : { pick: null, fb: CAST[i % CAST.length], art: (i % 10) + 1 }
    );
  }
  const deck = shuffle(seatDeck, rnd);

  // 玩家角色洗到哪个座位，玩家就坐哪个座位；没带玩家角色就随机一个座位
  const selfAt = deck.findIndex((d: Any) => d && d.pick && str(d.pick.job, "").toLowerCase() === "player");
  s.humanSeat = selfAt >= 0 ? selfAt : Math.floor(rnd() * cfg.seats);
  s.players = roles.map((role, seat) => {
    const d: Any = deck[seat] || {};
    const picked = d.pick || null;
    const fallback = d.fb || CAST[seat % CAST.length];
    return {
      seat,
      name: picked ? str(picked.name) : fallback.name,
      job: picked ? str(picked.job, "故事角色") : fallback.job,
      persona: picked ? str(picked.persona, "故事角色") : fallback.persona,
      art: num(d.art, (seat % 10) + 1),
      // 故事角色：用宿主立绘（avatarPath）+ 角色背景图；兜底角色用插件内置 01..10.jpg
      avatar: picked ? str(picked.av, "") : "",
      avatarBg: picked ? str(picked.avbg, "") : "",
      // ★ 1.3.5：故事角色的音色跟着人走（没有就留空，前端退到宿主音色预设 + 座位音高差）
      voiceMode: picked ? str(picked.vm, "") : "",
      voiceRef: picked ? str(picked.vref, "") : "",
      voicePreset: picked ? str(picked.vpreset, "") : "",
      voiceText: picked ? str(picked.vtext, "") : "",
      origin: picked ? "story" : "builtin",
      role,
      alive: true,
      // 旁观模式：玩家不占座位，整桌都是 AI
      isHuman: playerSeated({ flow: s.flow }) && seat === s.humanSeat,
      claim: "",
      voteLost: false,
      idiotRevealed: false,
      deathReason: "",
    };
  });

  s.secret = {
    roles: s.players.map((p: Any) => p.role),
    guardLast: null,
    witchSaveLeft: true,
    witchPoisonLeft: true,
    seerChecks: [],
    night: {},
    suspect: {},          // seat -> 被怀疑值
    accuser: {},          // seat -> 被谁指控过
    claimSeerBy: [],
    badgeDone: false,
    speechIdx: 0,
    speechList: [],
    lastNightDeaths: [],
    boomUsed: false,
    notes: [],
    rngSeed: seed,
  };

  s.phase = "SETUP";
  s.phaseLabel = "身份确认";
  s.day = 0;
  clearQ(s);
  if (flowOf(s) === "spectate") {
    // 旁观：不发牌给玩家，直接进场看戏
    enterIntro(s, ctx);
  } else {
    sayBeat(s, s.humanSeat, "翻开身份牌——只看一眼。", "reveal");
    s.await = "continue";
  }
  pushLog(s, "day", `${cfg.label} 开局：${cfg.sub}`);
  refreshPresence(s);
  refreshMe(s);
  return s;
}

/* ───────────────────────── 进场 / 规则（v1.2） ───────────────────────── */

/** 进场：先讲这是哪儿、这些人是谁，再进规则 */
function enterIntro(s: Any, ctx: Any): void {
  s.phase = "INTRO";
  s.phaseLabel = "进场";
  clearQ(s);
  const venue = s.scene && s.scene.venue ? String(s.scene.venue) : "cafe";
  const storyMode = s.scene && s.scene.mode === "story";
  const story = str(s.world && s.world.intro, "");
  const where = storyMode
    ? (story ? story.slice(0, 160) : STORY_INTRO_FALLBACK)
    : (VENUE_INTRO[venue] || VENUE_INTRO.cafe);
  q(s, { kind: "judge", tag: "intro", t: where });
  if (!storyMode && story) q(s, { kind: "narration", tag: "intro", t: `这桌上坐着的人，都来自「${str(s.world && s.world.name, "这个故事")}」。` });
  if (flowOf(s) === "spectate") {
    q(s, { kind: "judge", tag: "intro", t: "这局你不用坐上去。你就靠在旁边看，看谁先露出破绽。" });
  } else {
    const p = playerAt(s, s.humanSeat);
    q(s, { kind: "judge", tag: "intro", t: `你坐在 ${seatLabel(num(s.humanSeat, 0))}${p ? `，牌上写着「${p.name}」` : ""}。牌别翻给旁人看。` });
  }
  s.ruleText = rulesLines(s);
  q(s, { kind: "narration", tag: "intro", t: `规矩先讲一遍，等下真上桌就不重复了。` });
  s.await = "continue";
  pushLog(s, "intro", "进场：讲场景与来历。");
  refreshPresence(s);
  refreshMe(s);
}

/** 规则：逐条念完就开局（设置里开语音会一起念） */
function enterRules(s: Any, ctx: Any): void {
  s.phase = "RULES";
  s.phaseLabel = "规则";
  clearQ(s);
  const lines = s.ruleText && s.ruleText.length ? s.ruleText : rulesLines(s);
  q(s, { kind: "judge", tag: "rules", t: "坐下之前先把规矩过一遍，别到时候说没讲过。" });
  q(s, { kind: "narration", tag: "rules", t: `这一桌 ${boardOf(s).seats} 个人，规矩不多，桌上那张卡片上写着；想听谁念就点「念一遍」。` });
  s.await = "continue";
  pushLog(s, "rules", "规则播报。");
}

/* ───────────────────────── 夜间 ───────────────────────── */

function enterNight(s: Any, ctx: Any): void {
  s.day = num(s.day, 0) + 1;
  s.secret.night = { guarded: null, wolfTarget: null, saved: false, poisoned: null, seerTarget: null, deaths: [] };
  s.phase = "NIGHT_START";
  s.phaseLabel = "天黑请闭眼";
  clearQ(s);
  cutscene(s, "night", `第 ${s.day} 夜 · 灯灭了`);
  narr(s, `第 ${s.day} 夜 · 天黑请闭眼。`, "night");
  s.await = "continue";
  pushLog(s, "night", `第 ${s.day} 夜开始。`);
  refreshPresence(s);
  refreshMe(s);
}

/** 夜里四位神狼依次行动；碰到人类角色停在他那一步 */
function nightRun(s: Any, ctx: Any, from: string): void {
  const order = ["guard", "wolf", "witch", "seer"];
  const startIdx = Math.max(0, order.indexOf(from));
  for (let i = startIdx; i < order.length; i++) {
    const step = order[i];
    const stopped = nightStep(s, ctx, step);
    if (stopped) return;
  }
  resolveNight(s, ctx);
}

function nightStep(s: Any, ctx: Any, step: string): boolean {
  const n = s.secret.night || (s.secret.night = {});
  const sec = s.secret;
  const rnd = mulberry32((num(s.seed, 1) + num(s.day, 1) * 97 + step.length) >>> 0);

  if (step === "guard") {
    const guard = aliveSeats(s).find((p: Any) => p.role === "guard");
    if (!guard) return false;
    if (guard.isHuman) {
      const cand = aliveSeats(s).filter((p: Any) => p.seat !== sec.guardLast).map((p: Any) => ({ id: String(p.seat), label: `${seatLabel(p.seat)} ${p.name}` }));
      cand.push({ id: "none", label: "今晚空守" });
      s.phase = "NIGHT_GUARD_ACTION";
      s.phaseLabel = "守卫行动";
      clearQ(s);
      ask(s, "guard", "守卫行动", "今晚守谁？（不能连着两晚守同一个人）", cand);
      return true;
    }
    const cand = aliveSeats(s).filter((p: Any) => p.seat !== sec.guardLast);
    const tgt = cand.length ? (rnd() < 0.45 ? guard.seat : pick1(cand, rnd)!.seat) : null;
    n.guarded = tgt;
    sec.guardLast = tgt;
    return false;
  }

  if (step === "wolf") {
    const wolves = aliveWolf(s);
    if (!wolves.length) return false;
    const hw = wolves.find((p: Any) => p.isHuman);
    if (hw) {
      const cand = aliveSeats(s).filter((p: Any) => !isWolf(p.role)).map((p: Any) => ({ id: String(p.seat), label: `${seatLabel(p.seat)} ${p.name}` }));
      s.phase = "NIGHT_WOLF_ACTION";
      s.phaseLabel = "狼人行动";
      clearQ(s);
      const mate = wolves.filter((p: Any) => !p.isHuman).map((p: Any) => `${p.seat + 1} 号 ${p.name}`);
      ask(s, "wolf_kill", "狼人行动", mate.length ? `队友：${mate.join("、")}。今晚刀谁？` : "今晚刀谁？", cand);
      return true;
    }
    const cand = aliveSeats(s).filter((p: Any) => !isWolf(p.role));
    let tgt = pick1(cand, rnd);
    const seerClaim = s.secret.claimSeerBy && s.secret.claimSeerBy.length ? playerAt(s, s.secret.claimSeerBy[0]) : null;
    if (seerClaim && seerClaim.alive && cand.some((p: Any) => p.seat === seerClaim.seat) && rnd() < 0.5) tgt = seerClaim;
    n.wolfTarget = tgt ? tgt.seat : null;
    return false;
  }

  if (step === "witch") {
    const witch = aliveSeats(s).find((p: Any) => p.role === "witch");
    if (!witch) return false;
    const victim = n.wolfTarget != null ? playerAt(s, n.wolfTarget) : null;
    if (witch.isHuman) {
      const opts: Any[] = [];
      if (sec.witchSaveLeft && victim && victim.seat !== witch.seat) opts.push({ id: "save", label: `解药救 ${seatLabel(victim.seat)} ${victim.name}` });
      if (sec.witchPoisonLeft) {
        for (const p of aliveSeats(s)) if (p.seat !== witch.seat) opts.push({ id: `poison:${p.seat}`, label: `毒 ${seatLabel(p.seat)} ${p.name}` });
      }
      opts.push({ id: "pass", label: "今晚不用药" });
      s.phase = "NIGHT_WITCH_ACTION";
      s.phaseLabel = "女巫行动";
      clearQ(s);
      ask(s, "witch", "女巫行动", victim && victim.seat !== witch.seat ? `今晚 ${seatLabel(victim.seat)} 倒牌了。` : "今晚没人倒牌。", opts);
      return true;
    }
    // 脚本女巫：首夜必救；之后狼刀自己人不救；有解药优先救好人
    if (sec.witchSaveLeft && victim && victim.seat !== witch.seat) {
      const must = num(s.day, 0) === 1;
      const worth = must || (!isWolf(victim.role) && rnd() < 0.55);
      if (worth) {
        n.saved = true;
        sec.witchSaveLeft = false;
        return false;
      }
    }
    if (sec.witchPoisonLeft && rnd() < 0.34) {
      const bad = aliveGood(s).filter((p: Any) => p.seat !== witch.seat);
      const top = bad.slice().sort((a: Any, b: Any) => num(sec.suspect[b.seat], 0) - num(sec.suspect[a.seat], 0))[0];
      if (top && num(sec.suspect[top.seat], 0) >= 2) {
        n.poisoned = top.seat;
        sec.witchPoisonLeft = false;
      }
    }
    return false;
  }

  if (step === "seer") {
    const seer = aliveSeats(s).find((p: Any) => p.role === "seer");
    if (!seer) return false;
    // ★ v1.2 修：一晚只验一次。验完再进来直接放过，不然人类预言家会被反复问同一晚
    if (n.seerTarget != null) return false;
    if (seer.isHuman) {
      const checked = (sec.seerChecks || []).map((c: Any) => c.seat);
      const cand = aliveSeats(s).filter((p: Any) => p.seat !== seer.seat && checked.indexOf(p.seat) < 0).map((p: Any) => ({ id: String(p.seat), label: `${seatLabel(p.seat)} ${p.name}` }));
      if (!cand.length) return false;
      s.phase = "NIGHT_SEER_ACTION";
      s.phaseLabel = "预言家验人";
      clearQ(s);
      ask(s, "seer_check", "预言家验人", "今晚验谁的身份？", cand);
      return true;
    }
    const checked = (sec.seerChecks || []).map((c: Any) => c.seat);
    const cand = aliveSeats(s).filter((p: Any) => p.seat !== seer.seat && checked.indexOf(p.seat) < 0);
    const tgt = pick1(cand, rnd);
    if (tgt) {
      n.seerTarget = tgt.seat;
      const result = isWolf(tgt.role) ? "wolf" : "good";
      sec.seerChecks.push({ seat: tgt.seat, result, day: num(s.day, 0) });
      s.night.seerResult = `${seatLabel(tgt.seat)} ${tgt.name} 是${result === "wolf" ? "狼人" : "好人"}`;
    }
    return false;
  }

  return false;
}

function resolveNight(s: Any, ctx: Any): void {
  const n = s.secret.night || {};
  const deaths: number[] = [];
  if (n.wolfTarget != null && n.wolfTarget !== n.guarded && !n.saved) deaths.push(n.wolfTarget);
  if (n.poisoned != null && deaths.indexOf(n.poisoned) < 0) deaths.push(n.poisoned);

  for (const seat of deaths) {
    const p = playerAt(s, seat);
    if (p && p.alive) {
      p.alive = false;
      p.deathReason = seat === n.poisoned ? "poison" : "wolf";
      pushLog(s, "death", `第 ${s.day} 夜，${seatLabel(seat)} ${p.name} 出局。`);
    }
  }
  s.secret.lastNightDeaths = deaths;
  s.night.wolf = n.wolfTarget;
  s.night.deaths = deaths;
  s.phase = "NIGHT_RESOLVE";
  s.phaseLabel = "夜晚结算";
  clearQ(s);

  const bits: string[] = [];
  if (n.guarded != null) bits.push(`${seatLabel(n.guarded)} 被一层守住了。`);
  if (n.saved) bits.push("有人动了药箱，把伤口按回去。");
  if (n.poisoned != null) bits.push(`${seatLabel(n.poisoned)} 死得很安静，像睡过去。`);
  if (bits.length) narr(s, `夜里的事：${bits.join(" ")}`, "night");

  if (deaths.length) {
    cutscene(s, "death", `${deaths.map((d: number) => seatLabel(d)).join("、")} 没能撑到天亮`);
    narr(s, `天亮前的牌面：${deaths.map((d: number) => `${seatLabel(d)} ${(playerAt(s, d) || {}).name || ""}`).join("、")} 出局。`, "dawn");
  } else {
    narr(s, "天亮前的牌面：平安夜，一个都没少。", "dawn");
  }
  s.await = "continue";
  refreshPresence(s);
  refreshMe(s);
}

/* ───────────────────────── 白天 ───────────────────────── */

function enterDay(s: Any, ctx: Any): void {
  s.phase = "DAY_START";
  s.phaseLabel = "天亮";
  clearQ(s);
  const deaths = s.secret.lastNightDeaths || [];
  cutscene(s, "dawn", deaths.length ? "天亮了 · 有人没能起来" : "天亮了 · 桌上一个都没少");
  if (deaths.length) {
    narr(s, `第 ${s.day} 天 · 天亮了。昨晚 ${deaths.map((d: number) => seatLabel(d)).join("、")} 没能再说话。`, "day");
  } else {
    narr(s, "第 " + s.day + " 天 · 天亮了。昨晚没有人出局。", "day");
  }
  s.await = "continue";
  refreshPresence(s);
  refreshMe(s);

  // ★ 地图集事件：每天天亮插一条本故事的事件文案（没有地图集就跳过）
  const evs: string[] = (s.mapset && Array.isArray(s.mapset.events)) ? s.mapset.events : [];
  if (evs.length) {
    const rnd0 = mulberry32((num(s.seed, 1) + num(s.day, 1) * 131) >>> 0);
    const ev = evs[Math.floor(rnd0() * evs.length) % evs.length];
    if (ev) {
      narr(s, `【${s.mapset.name || "地图集"}】${ev}`, "event");
      pushLog(s, "event", ev);
    }
  }

  const hunterDead = deaths.map((d: number) => playerAt(s, d)).find((p: Any) => p && p.role === "hunter" && p.deathReason !== "poison");
  if (hunterDead) s.secret.pendingShooter = hunterDead.seat;
}

function badgeSignup(s: Any, ctx: Any): void {
  const rnd = mulberry32((num(s.seed, 1) + 1013) >>> 0);
  const list: number[] = [];
  for (const p of aliveSeats(s)) {
    if (p.isHuman) continue;
    const r = String(p.role);
    let want = 0.4;
    if (r === "seer") want = 0.65;
    else if (isWolf(r)) want = 0.45;
    else if (r === "witch" || r === "hunter" || r === "guard") want = 0.35;
    else want = 0.3;
    if (rnd() < want) list.push(p.seat);
  }
  s.badge.signup = list;
  s.phase = "DAY_BADGE_SIGNUP";
  s.phaseLabel = "警徽竞选";
  clearQ(s);
  if (humanAlive(s)) {
    ask(s, "badge", "警徽竞选", "这一局第一天，警徽决定谁能带话。你要上警吗？", [
      { id: "yes", label: "上警，抢徽章" },
      { id: "no", label: "留在警下，听他们说" },
    ]);
  } else {
    narr(s, `警上的位置：${list.map((x: number) => seatLabel(x)).join("、") || "没人上警"}。`, "day");
    s.await = "continue";
  }
}

function badgeSpeech(s: Any, ctx: Any): void {
  s.phase = "DAY_BADGE_SPEECH";
  s.phaseLabel = "警上发言";
  clearQ(s);
  const cands = (s.badge.signup || []).slice();
  if (!cands.length) {
    narr(s, "没人上警，警徽流失。", "day");
    s.secret.badgeDone = true;
    s.await = "continue";
    return;
  }
  narr(s, `警上 ${cands.length} 位：${cands.map((x: number) => seatLabel(x)).join("、")}。`, "day");
  for (const seat of cands.slice(0, 4)) {
    sayBeat(s, seat, speechText(s, seat, ctx, true));
  }
  s.await = "continue";
}

function badgeElectionAsk(s: Any, ctx: Any): void {
  const cands = (s.badge.signup || []).slice();
  if (!cands.length) {
    s.secret.badgeDone = true;
    s.badge.holder = null;
    s.phase = "DAY_SPEECH";
    s.phaseLabel = "白天发言";
    startSpeechRound(s);
    return;
  }
  s.badge.candidates = cands;
  s.phase = "DAY_BADGE_ELECTION";
  s.phaseLabel = "警下投票";
  clearQ(s);
  if (humanAlive(s)) {
    const opts = cands.map((c: number) => ({ id: String(c), label: `${seatLabel(c)} ${(playerAt(s, c) || {}).name || ""}` }));
    opts.push({ id: "none", label: "弃票" } as Any);
    ask(s, "badge_vote", "警下投票", "警徽给谁？", opts);
  } else {
    s.await = "continue";
    resolveBadgeVote(s, ctx, null);
  }
}

function resolveBadgeVote(s: Any, ctx: Any, humanVote: number | null): void {
  const cands = (s.badge.candidates || s.badge.signup || []).slice();
  const votes: Record<string, number> = {};
  const tally: Record<string, number> = {};
  for (const p of aliveSeats(s)) {
    if (cands.indexOf(p.seat) >= 0) continue; // 警上不投票
    let t: number | null = null;
    if (p.isHuman) t = humanVote;
    else {
      const rnd = mulberry32((num(s.seed, 7) + p.seat * 31 + num(s.day, 1) * 7) >>> 0);
      const own = isWolf(p.role) ? aliveWolf(s).find((w: Any) => cands.indexOf(w.seat) >= 0) : null;
      if (own) t = own.seat;
      else {
        const p2 = pick1(cands, rnd);
        t = p2 == null ? null : Number(p2);
      }
    }
    if (t != null && cands.indexOf(t) >= 0) {
      votes[String(p.seat)] = t;
      tally[String(t)] = (tally[String(t)] || 0) + 1;
    }
  }
  s.badge.votes = votes;
  clearQ(s);
  const sorted = Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
  if (!sorted.length) {
    narr(s, "警下没投出结果，警徽流失。", "day");
    s.badge.holder = null;
  } else if (sorted.length > 1 && tally[sorted[0]] === tally[sorted[1]]) {
    narr(s, `票型打平（${sorted.map((k) => `${seatLabel(Number(k))} ${tally[k]} 票`).join(" / ")}），警徽流失。`, "day");
    s.badge.holder = null;
  } else {
    const win = Number(sorted[0]);
    s.badge.holder = win;
    const p = playerAt(s, win);
    narr(s, `${seatLabel(win)} ${p ? p.name : ""} 拿到警徽（${tally[sorted[0]]} 票）。`, "day");
    pushLog(s, "badge", `${seatLabel(win)} 当选警长。`);
  }
  s.secret.badgeDone = true;
  s.phase = "DAY_SPEECH";
  s.phaseLabel = "白天发言";
  s.await = "continue";
  startSpeechRound(s);
}

/* ───────── 发言 ───────── */

function startSpeechRound(s: Any): void {
  const list = aliveSeats(s)
    .map((p: Any) => p.seat)
    .sort((a: number, b: number) => {
      if (s.badge.holder === a) return -1;
      if (s.badge.holder === b) return 1;
      return a - b;
    });
  s.secret.speechList = list;
  s.secret.speechIdx = 0;
  s.secret.burst = 0;
  s.phase = "DAY_SPEECH";
  s.phaseLabel = flowOf(s) === "immersive" ? "七嘴八舌" : "白天发言";
  refreshMe(s);
}

function speechText(s: Any, seat: number, ctx: Any, brief = false): string {
  const p = playerAt(s, seat);
  if (!p) return "";
  const sec = s.secret || {};
  const others = aliveSeats(s).filter((x: Any) => x.seat !== seat);
  const rnd = mulberry32((num(s.seed, 3) + seat * 71 + num(s.day, 1) * 13) >>> 0);
  const r = String(p.role);

  // 目标：好人点最可疑的；狼人点一个好人、或者反手咬预言家
  const suspectRank = others.slice().sort((a: Any, b: Any) => num(sec.suspect[b.seat], 0) - num(sec.suspect[a.seat], 0));
  let target = suspectRank[0] ? suspectRank[0].seat : null;
  if (isWolf(r)) {
    const good = others.filter((x: Any) => !isWolf(x.role));
    const seerClaimer = (sec.claimSeerBy || []).map((x: number) => playerAt(s, x)).find((x: Any) => x && x.alive && !isWolf(x.role));
    target = seerClaimer ? seerClaimer.seat : (pick1(good, rnd) || {}).seat ?? target;
  }

  const tName = target != null ? `${target + 1} 号` : "后面那位";
  const tone = String(p.persona || "冷静");

  if (brief) {
    const wins = ["我上警是为了把票型定下来。", "我不想多话，警徽给我，我盯票。", "这局别乱，先把话讲清楚。"];
    return `${pick1(wins, rnd)}我是好人。`;
  }

  if (r === "seer" && (sec.seerChecks || []).length) {
    const last = sec.seerChecks[sec.seerChecks.length - 1];
    s.secret.claimSeerBy = Array.from(new Set([...(s.secret.claimSeerBy || []), seat]));
    p.claim = "预言家";
    if (last.result === "wolf") {
      sec.seerFlagged = Array.from(new Set([...(sec.seerFlagged || []), last.seat]));
      sec.suspect[last.seat] = num(sec.suspect[last.seat], 0) + 6;
      return `我报身份：预言家。昨晚我验的是 ${last.seat + 1} 号——狼人。今天这一票我卡在 ${last.seat + 1} 号身上，不换。`;
    }
    return `我报身份：预言家。昨晚我验的是 ${last.seat + 1} 号，是好人。你们别把票甩到他身上，剩下的位置我心里有数。`;
  }

  if (isWolf(r) && rnd() < 0.22) {
    p.claim = "预言家";
    s.secret.claimSeerBy = Array.from(new Set([...(s.secret.claimSeerBy || []), seat]));
    return `我才是预言家。${tName} 昨晚的手很脏，我不绕，直接给结论：${tName} 有问题。`;
  }

  const push = {
    冷静: [`先给结论：${tName}。理由很简单，他昨晚那句话前后对不上。`, `我不急着投，但 ${tName} 得解释一下他为什么改票。`],
    激进: [`别绕了，${tName} 出。我第一个投他。`, `${tName} 那副样子就是狼，谁不投他谁就是同伙。`],
    圆滑: [`我说个中间话：${tName} 有嫌疑，但也不排除有人在推他。`, `大家冷静，${tName} 先自证，我们再收票。`],
    轻盈: [`我听着 ${tName} 讲话就有点发凉，可能是我想多了。`, `要不这样，${tName} 先说，说完我再决定票。`],
    温和: [`我更愿意相信 ${tName}，但昨晚那一段我确实没听懂。`, `我不想冤枉人，可是 ${tName} 的票太安静了。`],
    直白: [`${tName}，你把昨晚干了什么说清楚。`, `我怀疑 ${tName}，没有第二个人。`],
    老练: [`按票型看，${tName} 的位置最不好解释。`, `从流程上说，${tName} 的发言顺序是被安排过的。`],
    阴沉: [`${tName} 昨晚在灭灯前动过。`, `我不多说，${tName} 自己心里清楚。`],
    尖锐: [`${tName} 说得太顺了，顺得像背过。`, `你要我信 ${tName}？那我先信自己。`],
    疏离: [`我不想掺和，但 ${tName} 那一眼我记住了。`, `${tName} 出，我跟着走。`],
    试探: [`${tName}，你先别急，我问一句：昨晚你守哪儿了？`, `我给 ${tName} 一次机会解释。`],
    沉默: [`${tName}。`, `我投 ${tName}，理由你们比我清楚。`],
  } as Record<string, string[]>;

  const pool = push[tone] || push["冷静"];
  return pick1(pool, rnd) || `${tName} 有问题。`;
}

/** 沉浸模式里那些「插一句」 */
const INTERJECT = [
  "你先别急着给我结论，我问一句——昨晚你几点睡的？",
  "等等，他刚才这句跟昨天说的不一样。",
  "我插一句：别把票全扣在一个人身上。",
  "你先讲你自己干了什么，别点评别人。",
  "这话我不同意，你解释一下你改票的理由。",
];

/** 沉浸模式：一段「七嘴八舌」= 2~3 个人抢着说 + 偶尔插话 + 有人沉默，然后把话筒递给你 */
function burstSpeech(s: Any, ctx: Any): void {
  const burst = num(s.secret.burst, 0);
  const maxBurst = 2;
  const alive = aliveSeats(s).map((p: Any) => p.seat);
  const rnd = mulberry32((num(s.seed, 3) + num(s.day, 1) * 197 + burst * 31) >>> 0);
  clearQ(s);
  // 乱够了就收票（否则七嘴八舌会一直循环下去）
  if (burst >= maxBurst) {
    s.phase = "DAY_VOTE";
    s.phaseLabel = "放逐投票";
    q(s, { kind: "judge", tag: "vote", t: "话都听够了，收票。想投谁，抬手就行。" });
    askVote(s, ctx);
    return;
  }
  if (burst === 0) {
    q(s, { kind: "judge", tag: "burst", t: "谁先开口都行，别排队了——想说就说，说不出来就听着。" });
  } else {
    q(s, { kind: "judge", tag: "burst", t: (pick1(["话没说完，接着来。", "别停，桌上还有几个人一句话都没说。"], rnd) as string) });
  }
  const canSpeak = alive.filter((seat: number) => {
    const p = playerAt(s, seat);
    return p && p.alive && !(p.isHuman && playerSeated(s));
  });
  const count = Math.min(canSpeak.length, 2 + (rnd() < 0.45 ? 1 : 0));
  const picked = shuffle(canSpeak, rnd).slice(0, count);
  for (const seat of picked) {
    const p = playerAt(s, seat);
    if (!p || !p.alive) continue;
    const text = AI_SPEAK(s, ctx, seat);
    sayBeat(s, seat, text);
    s.speeches = Array.isArray(s.speeches) ? s.speeches : [];
    s.speeches.push({ seat, name: p.name, d: num(s.day, 1), t: text });
    applyAccusation(s, seat, text);
    // 有人忍不住插一句
    if (rnd() < 0.45) {
      const others = canSpeak.filter((x: number) => x !== seat && picked.indexOf(x) < 0);
      const who = pick1(others, rnd);
      if (who != null) {
        sayBeat(s, who, pick1(INTERJECT, rnd) as string, "speech");
        pushLog(s, "interject", `${seatLabel(who)} 插了一句。`);
      }
    }
  }
  const quiet = alive.filter((seat: number) => picked.indexOf(seat) < 0 && seat !== num(s.humanSeat, -1));
  if (quiet.length && rnd() < 0.85) {
    narr(s, `${quiet.slice(0, 2).map((x: number) => seatLabel(x)).join("、")} 没接话，只是把杯子转了半圈。`, "day");
  }
  s.secret.burst = burst + 1;

  const human = playerAt(s, s.humanSeat);
  if (playerSeated(s) && human && human.alive) {
    s.phase = "DAY_SPEECH";
    s.phaseLabel = "你说点什么";
    ask(s, "speech", "你说点什么", "桌上正乱着，你要现在开口，还是先听？", [
      { id: "pass", label: "先听，不接话" },
    ]);
    return;
  }
  s.await = "continue";
  s.phase = "DAY_SPEECH";
  s.phaseLabel = "七嘴八舌";
}

/** 推进一个发言位；人类轮到就停下来问 */
function stepSpeech(s: Any, ctx: Any): void {
  const flow = flowOf(s);
  if (flow === "immersive") {
    burstSpeech(s, ctx);
    return;
  }
  const list: number[] = s.secret.speechList || [];
  const idx = num(s.secret.speechIdx, 0);
  if (idx >= list.length) {
    s.phase = "DAY_VOTE";
    s.phaseLabel = "放逐投票";
    clearQ(s);
    if (flow === "standard" || flow === "spectate") {
      q(s, { kind: "judge", tag: "vote", t: "话都听完了，收票。想投谁，抬手就行。" });
    }
    askVote(s, ctx);
    return;
  }
  const seat = list[idx];
  s.secret.speechIdx = idx + 1;
  clearQ(s);
  const p = playerAt(s, seat);
  if (p && p.isHuman && p.alive) {
    s.phase = "DAY_SPEECH";
    s.phaseLabel = "轮到你说";
    ask(s, "speech", "轮到你说", `第 ${num(s.day, 1)} 天，${seatLabel(seat)} 的你该发言了。`, [
      { id: "pass", label: "不发言，听后面的" },
    ]);
    return;
  }
  if (!p || !p.alive) return stepSpeech(s, ctx);
  // 标准 / 旁观：主持人点名，把「现在轮到谁、该干什么」讲出来
  if (flow === "standard" || flow === "spectate") {
    q(s, { kind: "judge", tag: "turn", t: `${seatLabel(seat)}，你说。` });
  }
  const text = AI_SPEAK(s, ctx, seat);
  sayBeat(s, seat, text);
  s.speeches = Array.isArray(s.speeches) ? s.speeches : [];
  s.speeches.push({ seat, name: p.name, d: num(s.day, 1), t: text });
  applyAccusation(s, seat, text);
  s.await = "continue";
  s.phase = "DAY_SPEECH";
  s.phaseLabel = "白天发言";
}

/** AI 发言：脚本档同步出，模型档走宿主模型槽（超预算/失败自动回退脚本） */
function AI_SPEAK(s: Any, ctx: Any, seat: number): string {
  if (s.aiMode !== "llm") return speechText(s, seat, ctx);
  const budget = s.budget || { calls: 0, cap: 40 };
  if (budget.calls >= budget.cap) return speechText(s, seat, ctx);
  const p = playerAt(s, seat);
  const role = roleAt(s, seat);
  const sys = [
    "你在玩一局狼人杀，扮演牌桌上的一个人。",
    `你的身份是「${ROLE_LABEL[role] || role}」，人格是「${p && p.persona ? p.persona : "冷静"}」。`,
    "只说 1~2 句中文台词，不要括号动作，不要解释规则，不要报自己是 AI。",
    role === "seer" ? "如果你要跳预言家，必须给出验人结论。" : "不要暴露自己没有的身份。",
  ].join("");
  const speaks = (s.speeches || []).slice(-4).map((x: Any) => `${x.seat + 1}号 ${x.name}：${x.t}`).join("\n");
  const user = `第 ${num(s.day, 1)} 天发言。\n已知发言：\n${speaks || "（没人说过话）"}\n现在轮到你（${seat + 1} 号）。`;
  try {
    const tsApi = ctx && ctx.tsApi;
    const agent = tsApi && tsApi.agent;
    if (!agent || typeof agent.run !== "function") return speechText(s, seat, ctx);
    budget.calls += 1;
    const r = agent.run({
      pluginId: "com.toonflow.minigame-werewolf-chat",
      channel: "text",
      systemPrompt: sys,
      userPrompt: user,
      parseJson: false,
      timeoutMs: 20000,
    });
    if (r && typeof r.then === "function") {
      // 宿主侧是异步的：这里不阻塞状态机，先落脚本台词，等模型结果用于复盘
      r.then((out: Any) => {
        const text = typeof out === "string" ? out : out && (out.text || out.content);
        if (text && String(text).length > 4) {
          pushLog(s, "llm", `${seatLabel(seat)} 模型台词备选：${String(text).slice(0, 120)}`);
        }
      }).catch(() => {});
      return speechText(s, seat, ctx);
    }
  } catch (e) {
    pushLog(s, "llm", `模型调用失败，回退脚本：${String((e as Any) && (e as Any).message ? (e as Any).message : e)}`);
  }
  return speechText(s, seat, ctx);
}

/** 从台词里认出被点的人，抬高被指控者的嫌疑值 */
function applyAccusation(s: Any, seat: number, text: string): void {
  const sec = s.secret;
  sec.suspect = sec.suspect || {};
  // 自称预言家的人，结论已在 speechText 里精确落过，不再从文字里抠座位
  if ((sec.claimSeerBy || []).indexOf(seat) >= 0) return;
  const re = /(\d{1,2})\s*号/g;
  let m: RegExpExecArray | null;
  const hit: number[] = [];
  while ((m = re.exec(text || "")) !== null) {
    const n = Number(m[1]) - 1;
    if (n >= 0 && n < seats(s).length && n !== seat) hit.push(n);
  }
  const isSeerSpeaker = sec.claimSeerBy && sec.claimSeerBy.indexOf(seat) >= 0;
  const w = isSeerSpeaker ? 4.5 : 1.2;
  for (const n of hit) {
    sec.suspect[n] = num(sec.suspect[n], 0) + w;
  }
  // 指控别人的人自己也会被盯上：话说得太满的人最容易被反投
  if (hit.length) {
    sec.suspect[seat] = num(sec.suspect[seat], 0) + 0.9;
    sec.accuseTimes = sec.accuseTimes || {};
    sec.accuseTimes[seat] = num(sec.accuseTimes[seat], 0) + 1;
  }
  if (s.me && s.me.role === "seer" && hit.length) {
    sec.notes = sec.notes || [];
    sec.notes.push({ day: num(s.day, 1), t: `${seatLabel(seat)} 点了 ${seatLabel(hit[0])}` });
  }
}

/* ───────── 投票 ───────── */

function askVote(s: Any, ctx: Any): void {
  const cand = aliveSeats(s).filter((p: Any) => !p.voteLost).map((p: Any) => ({ id: String(p.seat), label: `${seatLabel(p.seat)} ${p.name}` }));
  s.phase = "DAY_VOTE";
  s.phaseLabel = "放逐投票";
  if (humanAlive(s) && !(humanPlayer(s) || {}).voteLost) {
    const mine = aliveSeats(s).filter((p: Any) => p.seat !== humanSeat(s)).filter((p: Any) => !p.voteLost);
    ask(s, "vote", "放逐投票", "你要把票投给谁？", mine.map((p: Any) => ({ id: String(p.seat), label: `${seatLabel(p.seat)} ${p.name}` })));
  } else {
    s.await = "continue";
    resolveVote(s, ctx, null);
  }
}

function resolveVote(s: Any, ctx: Any, humanVote: number | null): void {
  const sec = s.secret;
  const votes: Record<string, number> = {};
  const tally: Record<string, number> = {};
  const alive = aliveSeats(s).filter((p: Any) => !p.voteLost);
  const wolves = aliveWolf(s);
  const good = alive.filter((p: Any) => !isWolf(p.role));

  for (const p of alive) {
    let t: number | null = null;
    if (p.isHuman) t = humanVote;
    else {
      const rnd = mulberry32((num(s.seed, 9) + p.seat * 53 + num(s.day, 1) * 17) >>> 0);
      if (isWolf(p.role)) {
        const claim = (sec.claimSeerBy || []).map((x: number) => playerAt(s, x)).find((x: Any) => x && x.alive && !isWolf(x.role) && x.seat !== p.seat);
        const tgt = claim || pick1(good.filter((x: Any) => x.seat !== p.seat), rnd);
        t = tgt ? tgt.seat : null;
      } else {
        // 好人：先跟预言家的狼坑；没有就凭场上的嫌疑值，偶尔凭直觉乱投
        const flagged = (sec.seerFlagged || []).filter((x: number) => {
          const pp = playerAt(s, x);
          return pp && pp.alive;
        });
        const pool = alive.filter((x: Any) => x.seat !== p.seat && (sec.claimSeerBy || []).indexOf(x.seat) < 0);
        if (flagged.length && rnd() < 0.92) t = flagged[0];
        else if (pool.length) {
          const rank = pool.slice().sort((a: Any, b: Any) => num(sec.suspect[b.seat], 0) - num(sec.suspect[a.seat], 0));
          t = rnd() < 0.68 && rank[0] ? rank[0].seat : (pick1(pool, rnd) || { seat: null } as Any).seat;
        }
      }
    }
    if (t != null) {
      votes[String(p.seat)] = t;
      tally[String(t)] = (tally[String(t)] || 0) + 1;
    }
  }
  s.votes = { by: votes, out: null, tie: [], tally, humanVote: humanVote };
  clearQ(s);
  const sorted = Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
  if (!sorted.length) {
    narr(s, "全场弃票，今天没人出局。", "day");
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }
  const top = tally[sorted[0]];
  const tied = sorted.filter((k) => tally[k] === top);
  if (tied.length > 1) {
    s.votes.tie = tied.map(Number);
    narr(s, `票型打平：${tied.map((k) => `${seatLabel(Number(k))} ${tally[k]} 票`).join(" / ")}，今天无人出局。`, "day");
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }
  const out = Number(sorted[0]);
  s.votes.out = out;
  const p = playerAt(s, out);
  narr(s, `${seatLabel(out)} ${p ? p.name : ""} 以 ${top} 票被放逐。`, "day");
  pushLog(s, "vote", `放逐 ${seatLabel(out)}（${top} 票）。`);

  // 票后清算：投错了人的会被记住；投中狼的人会洗清一点（这是第二天票型的来源）
  const secV = s.secret;
  secV.suspect = secV.suspect || {};
  for (const k of Object.keys(votes)) {
    const voter = Number(k);
    const tgt = votes[k];
    if (voter === tgt) continue;
    if (p && !isWolf(p.role)) secV.suspect[voter] = num(secV.suspect[voter], 0) + 2.2;
    else secV.suspect[voter] = Math.max(0, num(secV.suspect[voter], 0) - 1.2);
  }

  // 白痴：翻牌免死一次
  if (p && p.role === "idiot" && !p.idiotRevealed) {
    p.idiotRevealed = true;
    p.voteLost = true;
    narr(s, `${seatLabel(out)} 把牌翻了过来——白痴。这一次放逐无效，但他从此失去投票权。`, "day");
    pushLog(s, "skill", `${seatLabel(out)} 翻牌白痴，免死。`);
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }

  if (p && p.alive) {
    p.alive = false;
    p.deathReason = "vote";
    pushLog(s, "death", `${seatLabel(out)} 被放逐出局。`);
  }

  // 遗言
  s.phase = "DAY_LAST_WORDS";
  s.phaseLabel = "遗言";
  if (p && p.isHuman) {
    ask(s, "last_words", "你的遗言", "你被放逐了。说最后一句。", [{ id: "pass", label: "什么都不说" }]);
    return;
  }
  if (p) sayBeat(s, out, `我留一句：${pick1(["狼不在我这儿，别乱开枪。", "我死了也认，但票型你们记着。", "后面那位比我干净不到哪去。"], mulberry32((out + num(s.day, 1) * 5) >>> 0))}`, "speech");
  s.await = "continue";

  // 猎人被票出 → 之后开枪
  if (p && p.role === "hunter") s.secret.pendingShooter = out;
  // 警长死了 → 移交警徽
  if (p && s.badge.holder === out) s.secret.badgeTransfer = true;

  refreshPresence(s);
}

/* ───────── 技能演出（猎人 / 白狼王 / 警徽） ───────── */

function stepShooter(s: Any, ctx: Any): void {
  const seat = s.secret.pendingShooter;
  if (seat == null) return;
  const p = playerAt(s, seat);
  s.secret.pendingShooter = null;
  if (!p || p.deathReason === "poison") return;
  const cand = aliveSeats(s).map((x: Any) => ({ id: String(x.seat), label: `${seatLabel(x.seat)} ${x.name}` }));
  cand.push({ id: "none", label: "不开枪" });
  s.phase = "HUNTER_SHOOT";
  s.phaseLabel = "猎人开枪";
  clearQ(s);
  if (p.isHuman) {
    ask(s, "hunter_shoot", "猎人开枪", "你出局了。枪还在手上——带走一个。", cand);
    return;
  }
  const rnd = mulberry32((num(s.seed, 11) + seat * 43) >>> 0);
  const wolves = aliveWolf(s);
  const tgt = wolves.length && rnd() < 0.72 ? pick1(wolves, rnd) : pick1(aliveSeats(s).filter((x: Any) => x.seat !== seat), rnd);
  if (!tgt) return;
  tgt.alive = false;
  tgt.deathReason = "shot";
  narr(s, `${seatLabel(seat)} 开了枪，${seatLabel(tgt.seat)} ${tgt.name} 倒下了。`, "shot");
  pushLog(s, "skill", `猎人 ${seatLabel(seat)} 开枪带走 ${seatLabel(tgt.seat)}。`);
  if (tgt.role === "hunter") s.secret.pendingShooter = tgt.seat;
  refreshPresence(s);
}

function stepBadgeTransfer(s: Any, ctx: Any): void {
  if (!s.secret.badgeTransfer) return;
  s.secret.badgeTransfer = false;
  const holder = s.badge.holder;
  if (holder == null) return;
  const cand = aliveSeats(s);
  if (!cand.length) {
    s.badge.holder = null;
    return;
  }
  if (playerAt(s, holder) && (playerAt(s, holder) as Any).isHuman && humanAlive(s)) {
    s.phase = "BADGE_TRANSFER";
    s.phaseLabel = "移交警徽";
    clearQ(s);
    ask(s, "badge_transfer", "移交警徽", "你出局了，警徽交给谁？", cand.filter((x: Any) => x.seat !== holder).map((x: Any) => ({ id: String(x.seat), label: `${seatLabel(x.seat)} ${x.name}` })));
    return;
  }
  const same = cand.filter((x: Any) => (isWolf(x.role) ? isWolf(roleAt(s, holder)) : !isWolf(roleAt(s, holder))));
  const rnd = mulberry32((num(s.seed, 13) + holder * 29) >>> 0);
  const next = pick1(same.length ? same : cand, rnd);
  s.badge.holder = next ? next.seat : null;
  if (next) narr(s, `警徽移交给 ${seatLabel(next.seat)} ${next.name}。`, "day");
}

/* ───────── 胜负 ───────── */

function checkWin(s: Any): string | null {
  const cfg = boardOf(s);
  const wolves = aliveWolf(s).length;
  const good = aliveGood(s).length;
  if (wolves === 0) return "village";
  if (good === 0) return "wolf";
  if (cfg.win === "side") {
    const gods = aliveSeats(s).filter((p: Any) => GOD_ROLES.indexOf(String(p.role)) >= 0).length;
    const vill = aliveSeats(s).filter((p: Any) => String(p.role) === "villager").length;
    if (gods === 0) return "wolf";
    if (vill === 0) return "wolf";
  }
  // 屠边局：好人人数已无法翻盘时判狼胜；屠城局必须把好人清完
  if (cfg.win === "side" && wolves > 0 && good <= wolves) return "wolf";
  return null;
}

function endGame(s: Any, winner: string, reason: string): void {
  s.phase = "GAME_END";
  s.phaseLabel = "对局结束";
  s.await = "end";
  s.result = { winner: winner === "wolf" ? "wolf" : "village", reason };
  s.pendingAsk = null;
  clearQ(s);
  s.players = seats(s).map((p: Any) => ({
    ...p,
    roleLabel: ROLE_LABEL[String(p.role)] || String(p.role),
  }));
  for (const p of seats(s)) delete p.persona;
  pushLog(s, "end", `${winner === "wolf" ? "狼人" : "好人"}阵营获胜：${reason}`);
  refreshPresence(s);
  refreshMe(s);
}

/* ───────────────────────── 场景推进 ───────────────────────── */

/** 天亮之后：先把夜里欠下的技能演完（猎人开枪 / 警徽移交），再进入竞选或发言 */
function stepDayStart(s: Any, ctx: Any): void {
  if (s.secret.pendingShooter != null) {
    stepShooter(s, ctx);
    if (s.pendingAsk) return;
  }
  if (s.secret.badgeTransfer) {
    stepBadgeTransfer(s, ctx);
    if (s.pendingAsk) return;
  }
  if (!s.secret.badgeDone && !(s.rules && s.rules.allowBadge === false)) {
    badgeSignup(s, ctx);
    return;
  }
  startSpeechRound(s);
  stepSpeech(s, ctx);
}

function step(s: Any, ctx: Any): void {
  s.pendingAsk = null;
  s.await = "continue";
  const ph = String(s.phase || "LOBBY");

  if (ph === "SETUP") {
    enterIntro(s, ctx);
    return;
  }
  if (ph === "INTRO") {
    enterRules(s, ctx);
    return;
  }
  if (ph === "RULES") {
    enterNight(s, ctx);
    return;
  }
  if (ph === "NIGHT_START") {
    nightRun(s, ctx, "guard");
    return;
  }
  if (ph === "NIGHT_RESOLVE") {
    const w = checkWin(s);
    if (w) return endGame(s, w, w === "wolf" ? "夜里已经收网。" : "狼人全部出局。");
    enterDay(s, ctx);
    return;
  }
  if (ph === "DAY_START") {
    stepDayStart(s, ctx);
    return;
  }
  if (ph === "DAY_BADGE_SIGNUP") {
    badgeSpeech(s, ctx);
    return;
  }
  if (ph === "DAY_BADGE_SPEECH") {
    badgeElectionAsk(s, ctx);
    return;
  }
  if (ph === "DAY_BADGE_ELECTION") {
    resolveBadgeVote(s, ctx, null);
    return;
  }
  if (ph === "DAY_SPEECH") {
    stepSpeech(s, ctx);
    return;
  }
  if (ph === "DAY_LAST_WORDS") {
    stepShooter(s, ctx);
    if (s.pendingAsk) return;
    stepBadgeTransfer(s, ctx);
    if (s.pendingAsk) return;
    const w = checkWin(s);
    if (w) return endGame(s, w, w === "wolf" ? "狼人已经压过牌桌。" : "狼人全部出局。");
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }
  if (ph === "HUNTER_SHOOT") {
    stepDayStart(s, ctx);
    return;
  }
  if (ph === "BADGE_TRANSFER") {
    const w = checkWin(s);
    if (w) return endGame(s, w, "警徽落地，牌桌已分胜负。");
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }
  if (ph === "DAY_RESOLVE") {
    const w = checkWin(s);
    if (w) return endGame(s, w, w === "wolf" ? "好人已经被逼到墙角。" : "狼人全部出局。");
    enterNight(s, ctx);
    return;
  }
  if (ph === "WHITE_WOLF_KING_BOOM") {
    const w = checkWin(s);
    if (w) return endGame(s, w, "白狼王自爆带走了关键的人。");
    s.phase = "DAY_RESOLVE";
    s.phaseLabel = "白天结算";
    s.await = "continue";
    return;
  }
  if (ph === "GAME_END") {
    s.await = "end";
    return;
  }
  // 兜底：卡住了就直接开下一夜
  enterNight(s, ctx);
}

/* ───────────────────────── 玩家抉择 ───────────────────────── */

function seatOpt(option: string): number | null {
  return /^\d+$/.test(String(option || "")) ? Number(option) : null;
}

function applyPlayerAction(s: Any, params: Any, ctx: Any): void {
  const askObj = s.pendingAsk || null;
  const kind = String((params && (params.kind || "")) || (askObj && askObj.kind) || "");
  const option = (params && (params.option != null ? params.option : params.value)) != null ? String(params.option != null ? params.option : params.value) : "";
  const text = str(params && params.text, "");
  // ★ 休闲只是插一段气氛：正在等玩家回答（发言 / 投票 / 验人 / 警徽…）时，
  //   不能把这条抉择顶掉——以前这里无条件清 pendingAsk，点一下「点几串」就把自己的发言轮次吞了。
  const keepAsk = kind === "leisure" && !!askObj && askObj.kind !== "leisure";
  if (!keepAsk) {
    s.pendingAsk = null;
    s.await = "continue";
  }

  // 发言 / 遗言：纯文本
  if (kind === "speech" || kind === "last_words") {
    const seat = humanSeat(s);
    if (text) {
      sayBeat(s, seat, text);
      s.speeches = Array.isArray(s.speeches) ? s.speeches : [];
      s.speeches.push({ seat, name: (playerAt(s, seat) || {}).name || "", d: num(s.day, 1), t: text });
      applyAccusation(s, seat, text);
      pushLog(s, "speech", `你发言：${text.slice(0, 60)}`);
    } else {
      narr(s, "你什么都没说。", "day");
    }
    if (kind === "last_words") {
      stepShooter(s, ctx);
      if (s.pendingAsk) return;
      stepBadgeTransfer(s, ctx);
      if (s.pendingAsk) return;
      const w = checkWin(s);
      if (w) return endGame(s, w, w === "wolf" ? "狼人已经压过牌桌。" : "狼人全部出局。");
      s.phase = "DAY_RESOLVE";
      s.phaseLabel = "白天结算";
      return;
    }
    s.phase = "DAY_SPEECH";
    s.phaseLabel = flowOf(s) === "immersive" ? "七嘴八舌" : "白天发言";
    // 沉浸模式：玩家这句先留在台上，不立刻接下一段乱嘴（否则台词会被清掉）
    if (flowOf(s) === "immersive") return;
    stepSpeech(s, ctx);
    return;
  }

  // 休闲：买点吃的、私聊、吃东西——不影响规则，只影响气氛与信息
  if (kind === "leisure") {
    const seat = humanSeat(s);
    const items: Record<string, string> = {
      coffee: "你去柜台端了杯热的回来，杯壁烫手。",
      bbq: "你点了几串，油滴在炭上炸了一下。",
      smoke: "你出去抽了半支，回来时有人正压低声音说话。",
      whisper: "你把椅子往旁边挪了挪，跟邻座低声说了几句。",
      water: "你灌了口凉水，脑子清醒了点。",
      listen: "你没买东西，只是把椅子往后靠，听他们闲聊。",
    };
    const key = option || "listen";
    narr(s, items[key] || "你起身走了一圈，又坐回来。", "leisure");
    if (key === "whisper") {
      const others = aliveSeats(s).filter((p: Any) => p.seat !== seat);
      const rnd = mulberry32((num(s.seed, 5) + num(s.day, 1) * 77) >>> 0);
      const who = pick1(others, rnd);
      if (who) {
        const p = playerAt(s, who.seat);
        if (p) narr(s, `${p.name} 低声说：「${pick1(["今晚别急着表态。", "我信你一句，你别卖我。", "有人今天太安静了，你注意下。"], rnd) as string}」`, "leisure");
      }
    }
    // 结算时间线里要给人看的中文动作名，别把 leisure id（coffee / bbq / …）写进去
    const names: Record<string, string> = {
      coffee: "买杯热的",
      bbq: "点几串",
      smoke: "出去抽半支",
      water: "灌口凉水",
      whisper: "私聊两句",
      listen: "只是听着",
    };
    pushLog(s, "leisure", `休闲：${names[key] || key}`);
    if (!keepAsk && flowOf(s) === "immersive") { s.phase = "DAY_SPEECH"; s.phaseLabel = "七嘴八舌"; }
    return;
  }

  if (kind === "wolf_kill") {
    const n = s.secret.night;
    n.wolfTarget = seatOpt(option);
    const tgt = n.wolfTarget != null ? playerAt(s, n.wolfTarget) : null;
    narr(s, tgt ? `你和队友咬了同一个名字：${seatLabel(tgt.seat)} ${tgt.name}。` : "今晚的刀没有落下。", "night");
    nightRun(s, ctx, "witch");
    return;
  }

  if (kind === "guard") {
    const sec = s.secret;
    const t = seatOpt(option);
    sec.night.guarded = t;
    sec.guardLast = t;
    narr(s, t != null ? `你把${seatLabel(t)}的门守住了一夜。` : "你今晚空守。", "night");
    nightRun(s, ctx, "wolf");
    return;
  }

  if (kind === "witch") {
    const sec = s.secret;
    const n = sec.night;
    if (option === "save") {
      n.saved = true;
      sec.witchSaveLeft = false;
      narr(s, "你把解药推下去，伤口合上了。", "night");
    } else if (option.indexOf("poison:") === 0) {
      n.poisoned = num(option.split(":")[1], 0);
      sec.witchPoisonLeft = false;
      narr(s, `你把毒药倒进了${seatLabel(n.poisoned)}的杯子。`, "night");
    } else {
      narr(s, "你把两瓶药都收了回去。", "night");
    }
    nightRun(s, ctx, "seer");
    return;
  }

  if (kind === "seer_check") {
    const sec = s.secret;
    const t = num(option, 0);
    const p = playerAt(s, t);
    if (p) {
      const result = isWolf(p.role) ? "wolf" : "good";
      sec.seerChecks = Array.isArray(sec.seerChecks) ? sec.seerChecks : [];
      sec.seerChecks.push({ seat: t, result, day: num(s.day, 0) });
      sec.night.seerTarget = t;
      s.night.seerResult = `${seatLabel(t)} ${p.name} 是${result === "wolf" ? "狼人" : "好人"}`;
      narr(s, `你验了${seatLabel(t)}——是${result === "wolf" ? "狼人" : "好人"}。记住这个结果。`, "night");
      sec.notes = sec.notes || [];
      sec.notes.push({ day: num(s.day, 0), t: `${seatLabel(t)} ${p.name}：${result === "wolf" ? "狼" : "好人"}` });
    }
    nightRun(s, ctx, "seer");
    return;
  }

  if (kind === "badge") {
    const yes = option === "yes";
    if (yes) {
      s.badge.signup = Array.from(new Set([...(s.badge.signup || []), humanSeat(s)]));
      narr(s, `你举手：${seatLabel(humanSeat(s))} 上警。`, "day");
    } else {
      narr(s, "你没有举手，留在警下。", "day");
    }
    badgeSpeech(s, ctx);
    return;
  }

  if (kind === "badge_vote") {
    resolveBadgeVote(s, ctx, seatOpt(option));
    return;
  }

  if (kind === "vote") {
    resolveVote(s, ctx, seatOpt(option));
    return;
  }

  if (kind === "hunter_shoot") {
    const t = seatOpt(option);
    if (t == null) {
      narr(s, "你把枪放下了。", "shot");
    } else {
      const p = playerAt(s, t);
      if (p && p.alive) {
        p.alive = false;
        p.deathReason = "shot";
        narr(s, `你开了枪，${seatLabel(t)} ${p.name} 倒下。`, "shot");
        pushLog(s, "skill", `你开枪带走 ${seatLabel(t)}。`);
        if (p.role === "hunter") s.secret.pendingShooter = t;
      }
    }
    s.phase = "HUNTER_SHOOT";
    s.phaseLabel = "猎人开枪";
    refreshPresence(s);
    return;
  }

  if (kind === "badge_transfer") {
    const t = seatOpt(option);
    if (t != null) {
      s.badge.holder = t;
      narr(s, `你把警徽交给了 ${seatLabel(t)}。`, "day");
    }
    s.phase = "BADGE_TRANSFER";
    s.phaseLabel = "移交警徽";
    return;
  }

  if (kind === "wwk_boom") {
    if (option === "yes") {
      const cand = aliveSeats(s).filter((p: Any) => !p.isHuman);
      const tgt = pick1(cand, mulberry32((num(s.seed, 3) + 77) >>> 0));
      if (tgt) {
        tgt.alive = false;
        tgt.deathReason = "boom";
        narr(s, `你自爆了。带走 ${seatLabel(tgt.seat)} ${tgt.name}。`, "day");
        pushLog(s, "skill", `白狼王自爆带走 ${seatLabel(tgt.seat)}。`);
      }
    } else {
      narr(s, "你把牙收了回去，继续装人。", "day");
    }
    s.phase = "WHITE_WOLF_KING_BOOM";
    s.phaseLabel = "白狼王谢幕";
    refreshPresence(s);
    return;
  }

  // 未知 kind：当弃权处理，继续推进
  narr(s, "你没有做任何选择。", "day");
  s.phase = "DAY_RESOLVE";
  s.phaseLabel = "白天结算";
}

/* ───────────────────────── 复盘 ───────────────────────── */

function buildReplay(s: Any): string {
  const lines: string[] = [];
  lines.push(`【第 ${String(s.gameId).slice(-6)} 局 · ${s.boardLabel}】`);
  const byDay: Record<number, string[]> = {};
  for (const it of s.log || []) {
    byDay[it.day] = byDay[it.day] || [];
    byDay[it.day].push(it.t);
  }
  for (const d of Object.keys(byDay).sort((a, b) => Number(a) - Number(b))) {
    lines.push(`第 ${d} 天：`);
    for (const t of byDay[Number(d)]) lines.push(`  · ${t}`);
  }
  lines.push(`结果：${s.result ? (s.result.winner === "wolf" ? "狼人获胜" : "好人获胜") + " —— " + s.result.reason : "未结束"}`);
  return lines.join("\n");
}

/* ───────────────────────── 入口 ───────────────────────── */

export async function handle_action(action: string, params: Any, state: Any, ctx: Any) {
  const s = state && state.v === 1 ? state : emptyState(ctx);
  s.queue = Array.isArray(s.queue) ? s.queue : [];
  s.log = Array.isArray(s.log) ? s.log : [];
  s.secret = s.secret || {};
  // 老存档补齐 0.4.0 的新字段（地图集 / 规则 / 故事角色）
  s.roster = Array.isArray(s.roster) ? s.roster : [];
  s.castPick = Array.isArray(s.castPick) ? s.castPick : [];
  s.mapset = (s.mapset && typeof s.mapset === "object") ? s.mapset : { name: "", theme: "", events: [] };
  s.rules = { ...DEFAULT_RULES, ...(s.rules && typeof s.rules === "object" ? s.rules : {}) };
  /** 宿主每拍都会把故事角色带进来（story 里增删角色 → 选人池跟着变） */
  const refreshRoster = () => {
    const live = rosterFromCtx(ctx);
    if (live.length) s.roster = live;
  };
  const reply = (msg: string, st?: Any) => {
    const out = st || s;
    refreshPresence(out);
    refreshMe(out);
    return { code: 0, message: "ok", state: out, response: msg };
  };

  switch (String(action || "")) {
    case "open":
    case "tick": {
      refreshRoster();
      if (!s.players || !s.players.length) {
        s.phase = "LOBBY";
        s.phaseLabel = "待开局";
        s.await = "continue";
      }
      refreshPresence(s);
      refreshMe(s);
      return { code: 0, message: "ok", state: s, response: "" };
    }

    case "set_options": {
      if (s.phase !== "LOBBY") return { code: 409, message: "对局已开始，不能改配置", state: s };
      if (params && BOARDS[String(params.board)] && params.board) {
        s.board = String(params.board);
        s.boardLabel = boardOf(s).label;
        s.boardSub = boardOf(s).sub;
      }
      if (params && params.aiMode === "llm") s.aiMode = "llm";
      if (params && params.aiMode === "scripted") s.aiMode = "scripted";
      if (params && ["fast", "balanced", "cinema"].indexOf(String(params.pace)) >= 0) s.pace = String(params.pace);
      // ★ v1.2：流程模式也可以在开局前改
      if (params && params.flow) s.flow = normFlow(params.flow);
      // ★ 0.6.0：开局面板可以直接改场景（还没发牌时）
      if (params && params.scene && typeof params.scene === "object") {
        s.scene = {
          mode: params.scene.mode === "story" ? "story" : "boardgame",
          venue: params.scene.venue ? str(params.scene.venue, "cafe") : s.scene.venue,
        };
      }
      s.budget.cap = s.pace === "fast" ? 12 : s.pace === "cinema" ? 80 : 40;
      return reply("");
    }

    case "start": {
      refreshRoster();
      const fresh = buildGame({
        ...(s || {}),
        board: (params && params.board) || s.board,
        aiMode: (params && params.aiMode) || s.aiMode,
        pace: (params && params.pace) || s.pace,
        flow: (params && params.flow) || s.flow,
        // ★ 前端在选人界面按座位顺序排好的 cast（故事角色 / 空位留 undefined → 兜底角色）
        cast: Array.isArray(params && params.cast) ? params.cast : [],
        castPick: Array.isArray(params && params.castPick) ? params.castPick : s.castPick,
        // ★ 地图集规则/事件（前端解 tbg 包后传上来）
        mapset: (params && params.mapset) || s.mapset,
        // ★ 0.6.0：场景（桌游模式场所 / 故事模式）
        scene: (params && params.scene) || s.scene,
      }, ctx);
      return reply("身份已发。看完就把它合上。", fresh);
    }

    case "reveal_ack": {
      if (s.phase !== "SETUP") return reply("");
      clearQ(s);
      enterIntro(s, ctx);
      return reply("先看看这是哪儿。");
    }

    case "advance":
    case "advance_ai":
    case "tick_advance": {
      if (s.phase === "LOBBY") return { code: 409, message: "还没有开局，先发牌。", state: s };
      if (s.phase === "GAME_END") return reply("这一局已经结束了。");
      step(s, ctx);
      return reply("");
    }

    case "player_action":
    case "player_speech": {
      if (s.phase === "LOBBY") return { code: 409, message: "还没有开局。", state: s };
      applyPlayerAction(s, params || {}, ctx);
      return reply("");
    }

    case "replay_generate": {
      const text = buildReplay(s);
      s.replayId = `replay_${String(s.gameId).slice(-6)}_${num(s.day, 0)}`;
      pushLog(s, "replay", text.split("\n")[0]);
      return reply(text);
    }

    case "exit": {
      s.pendingAsk = null;
      s.await = "end";
      return reply("已离席。");
    }

    default:
      return { code: 400, message: `未知 action: ${action}`, state: s };
  }
}

