import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { Beat, GameState, StoryRole, UiOptions } from "../types";
import { initBridge, onHostState, pluginDataGet, pluginDataSet, pluginDataTemplate, requestExit, sendAction } from "../bridge";
import { applyTheme, loadMapset, type LoadedMapset } from "../mapset";
import { settings } from "../settings";
import { ambience, applyVolumes, audioInfo, sfx, stopAmbience, unlockAudio, type SfxName } from "../audio";
import { bgm, setBgmVolume, stopBgm } from "../bgm";
import { cancelVoice, primeVoices, speak, speakAll } from "../voice";
import { judgeLine, type JudgeCue } from "../scene";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 板子人数（选人时的上限） */
const BOARD_SEATS: Record<string, number> = { "8p": 8, "9p": 9, "10p": 10, "11p": 11, "12p": 12 };

/** 阶段 → 音效（只在换阶段时响一次） */
const PHASE_SFX: Record<string, SfxName> = {
  SETUP: "flip",
  NIGHT_START: "bell",
  NIGHT_WOLF_ACTION: "heart",
  DAY_START: "dawn",
  DAY_BADGE_SIGNUP: "knock",
  DAY_BADGE_ELECTION: "tick",
  DAY_VOTE: "knock",
  DAY_RESOLVE: "gavel",
  DAY_LAST_WORDS: "death",
  HUNTER_SHOOT: "death",
  BADGE_TRANSFER: "knock",
};

const SCENE_KEY = "wf_scene:v1";
/** 开局配置（板子/引擎/节奏/场景/角色）：点「开始发牌」时落盘，下次进开局面板回填 */
const LOBBY_KEY = "wf_lobby:v1";

type LobbyPref = { story?: string; board?: string; aiMode?: string; pace?: string; flow?: string; mode?: string; venue?: string; cast?: string[] };

export function useGame() {
  const state = ref<GameState | null>(null);
  const options = reactive<UiOptions>({ board: "10p", aiMode: "scripted", pace: "balanced", flow: "standard", mode: "boardgame", venue: "cafe" });

  /* ── 场景（桌游模式的场所 / 故事模式）：开局面板选，dev 里记 localStorage ── */
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SCENE_KEY) : null;
    if (raw) {
      const o = JSON.parse(raw);
      if (o && (o.mode === "story" || o.mode === "boardgame")) options.mode = o.mode;
      if (o && typeof o.venue === "string" && o.venue) options.venue = o.venue;
    }
  } catch {
    /* 忽略坏数据 */
  }

  /* ── 回填上次开局的选择；角色要等 roster 到了才能对上号 ── */
  let pendingCast: string[] | null = null;
  /** 回填过一次就亮一下提示（开局面板上那行小字） */
  const restored = ref("");

  /** 当前故事名（选角色时按故事区分，换故事不硬套上一局的角色） */
  const storyKey = typeof location !== "undefined" ? new URLSearchParams(location.search).get("story") || "" : "";

  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LOBBY_KEY) : null;
    if (raw) {
      const p = JSON.parse(raw) as LobbyPref;
      if (p) {
        if (p.board) options.board = p.board;
        if (p.aiMode === "scripted" || p.aiMode === "llm") options.aiMode = p.aiMode;
        if (p.pace) options.pace = p.pace as UiOptions["pace"];
        if (p.flow === "standard" || p.flow === "immersive" || p.flow === "spectate" || p.flow === "process") options.flow = p.flow;
        if (p.mode === "story" || p.mode === "boardgame") options.mode = p.mode;
        if (typeof p.venue === "string" && p.venue) options.venue = p.venue;
        // 角色只在同一个故事里回填（换故事时 id 对不上，别硬套）
        const sameStory = !p.story || !storyKey || p.story === storyKey;
        if (sameStory && Array.isArray(p.cast) && p.cast.length) pendingCast = p.cast.filter((x) => typeof x === "string");
        restored.value = "已回填上次开局的选择（板子 / 引擎 / 节奏 / 流程 / 场景 / 角色）";
      }
    }
  } catch {
    /* 忽略坏数据 */
  }

  /** 设置面板开关 */
  const showSettings = ref(false);

  /** 自动推进：倒计时剩余秒数（0 = 没在走） */
  const autoRemain = ref(0);
  let autoTimer: ReturnType<typeof setInterval> | null = null;

  /** 法官（主持人）：当前这句台词 + 是不是法官在说 */
  const judgeCue = ref<JudgeCue | null>(null);
  let lastJudgePhase = "";

  /** ★ v1.2：正在放的整屏过场（null = 没有） */
  const cutscene = ref<{ tag: string; t: string } | null>(null);

  /** 选人：故事角色按点击顺序进座位，剩下的座位由引擎补兜底角色 */
  const castSel = ref<StoryRole[]>([]);
  /** 地图集（读不到就是内置默认） */
  const mapset = ref<LoadedMapset | null>(null);
  let mapsetTried = false;

  const busy = ref(false);      // 请求在途（等宿主回状态）
  const playing = ref(false);   // 台词播放中
  const typed = ref("");        // 当前字幕（打字机进度）
  const current = ref<Beat | null>(null);
  const history = ref<string[]>([]);
  const narr = ref(false);
  const sel = ref<number | null>(null);
  const curSeat = ref<number | null>(null);

  const showReplay = ref(false);
  const elapsed = ref(0);
  let clock: ReturnType<typeof setInterval> | null = null;
  let playToken = 0;
  let lastQueueSig = "";
  /** 本阶段已经念过的拍子（同一阶段里队列变长时，别把前面念过的再念一遍） */
  let playedKeys = new Set<string>();
  /** 已离席：这之后迟到的引擎回包（await=end 之类）不许再把牌桌拉回来 */
  let leftAt = 0;

  const phase = computed(() => state.value?.phase || "LOBBY");
  const isNight = computed(() => /^NIGHT_/.test(phase.value) || phase.value === "SETUP");
  const isWolfWin = computed(() => phase.value === "GAME_END" && state.value?.result?.winner === "wolf");
  const players = computed(() => state.value?.players || []);
  const aliveCount = computed(() => state.value?.presence?.aliveCount ?? players.value.filter((p) => p.alive).length);

  const activeSeat = computed(() => {
    if (sel.value != null) return sel.value;
    if (curSeat.value != null) return curSeat.value;
    const s = state.value;
    if (!s) return 0;
    const last = s.speeches?.[s.speeches.length - 1];
    if (last) return last.seat;
    return s.humanSeat ?? 0;
  });

  const activePlayer = computed(() => players.value.find((p) => p.seat === activeSeat.value) || null);

  /** 宿主故事角色池（选人面板用；同一故事里增删角色，下一拍就跟着变） */
  const roster = computed<StoryRole[]>(() => state.value?.roster || []);
  const seatsNeed = computed(() => BOARD_SEATS[options.board] || 10);
  const castFull = computed(() => castSel.value.length >= seatsNeed.value);

  function toggleRole(role: StoryRole) {
    const i = castSel.value.findIndex((x) => x.id === role.id);
    if (i >= 0) {
      castSel.value.splice(i, 1);
      return;
    }
    if (castSel.value.length >= seatsNeed.value) return;
    castSel.value.push(role);
  }

  function isPicked(id: string): boolean {
    return castSel.value.some((x) => x.id === id);
  }

  function clearCast() {
    castSel.value = [];
  }

  /** 记住开局配置（点「开始发牌」时调）。下次进开局面板照这份回填 */
  function saveLobbyPref() {
    try {
      if (typeof localStorage === "undefined") return;
      const p: LobbyPref = {
        story: storyKey,
        board: options.board,
        aiMode: options.aiMode,
        pace: options.pace,
        flow: options.flow,
        mode: options.mode,
        venue: options.venue,
        cast: castSel.value.map((r) => r.id),
      };
      localStorage.setItem(LOBBY_KEY, JSON.stringify(p));
    } catch {
      /* ignore */
    }
  }

  // roster 到齐后把上次选的角色填回去（故事里删掉的角色自动跳过）
  watch(
    () => roster.value,
    (rs) => {
      if (!pendingCast || !rs.length) return;
      const picked = pendingCast
        .map((id) => rs.find((r) => r.id === id))
        .filter((r): r is StoryRole => !!r);
      pendingCast = null;
      castSel.value = picked.slice(0, seatsNeed.value);
    },
    { immediate: true },
  );

  /* ── 环境条：跑在哪种模式下、哪套地图集（对齐原型 01 页的 env-bar） ── */

  const envMode = (() => {
    const env = ((import.meta as any).env || {}) as { MODE?: string; DEV?: boolean };
    if (env.MODE === "debug") return "Debug(--conn)";
    if (env.DEV) return "Debug(dev)";
    return "运行";
  })();

  const storyName = computed(() => {
    const s = state.value;
    if (s?.world?.name) return s.world.name;
    if (typeof location === "undefined") return "";
    return new URLSearchParams(location.search).get("story") || "";
  });

  const mapsetLabel = computed(() => {
    const m = mapset.value;
    if (!m || m.source === "builtin") return { name: "内置暗夜牌桌", from: "未安装地图集" };
    const from = m.source.startsWith("map_visual") ? "跨会话模板 · workshops" : "本会话覆盖";
    return { name: m.mapset.name || "未命名地图集", from };
  });

  /* ── 上传地图集（.tbg / .json）→ 写 t_plugin_session_data（sessionId=all） ── */

  const upload = reactive({ state: "idle" as "idle" | "busy" | "ok" | "err", msg: "" });

  function toBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]);
    }
    return btoa(bin);
  }

  async function uploadMapset(file: File) {
    upload.state = "busy";
    upload.msg = `读取 ${file.name}…`;
    try {
      const isJson = /\.json$/i.test(file.name);
      const key = `map_visual:${storyName.value || ""}`;
      let value: any;
      if (isJson) {
        value = JSON.parse(await file.text());
      } else {
        value = toBase64(await file.arrayBuffer());
      }
      const ok = await pluginDataSet(key, value, "all");
      if (!ok) {
        upload.state = "err";
        upload.msg = "写入失败：宿主没有回执（本地模式下会写进 localStorage）";
        return;
      }
      const loaded = await loadMapset(storyName.value, pluginDataGet, pluginDataTemplate);
      mapset.value = loaded;
      applyTheme(loaded);
      upload.state = "ok";
      upload.msg = `已写入 ${key} · ${loaded.mapset.name || file.name}`;
    } catch (err) {
      upload.state = "err";
      upload.msg = `上传失败：${String(err)}`;
    }
  }

  /** 哪些座位此刻可以被点（pendingAsk 里出现过的数字选项） */
  const pickable = computed<Set<number>>(() => {
    const set = new Set<number>();
    const ask = state.value?.pendingAsk;
    if (!ask) return set;
    for (const o of ask.options || []) if (/^\d+$/.test(o.id)) set.add(Number(o.id));
    return set;
  });

  const sheet = computed(() => {
    const s = state.value;
    const ph = s?.phase || "LOBBY";
    return {
      lobby: ph === "LOBBY",
      reveal: ph === "SETUP",
      ask: !!s?.pendingAsk && ph !== "LOBBY" && ph !== "SETUP" && ph !== "GAME_END",
      result: ph === "GAME_END",
      replay: showReplay.value,
    };
  });

  const chipText = computed(() => {
    const s = state.value;
    if (!s) return "正在接入牌桌…";
    if (s.phase === "LOBBY") return "尚未开局";
    if (s.pendingAsk) return `待你抉择 · ${s.pendingAsk.title}`;
    if (s.await === "end") return "对局结束";
    if (playing.value) return "发言中…";
    if (busy.value) return "AI 正在思考…";
    return `等你继续 · ${s.phaseLabel}`;
  });

  const canAdvance = computed(() => {
    const s = state.value;
    if (!s) return false;
    return s.await === "continue" && !s.pendingAsk && !playing.value && !busy.value;
  });

  /** 当前这句是法官（主持人）说的 → 字幕条换成法官腔 */
  const isJudgeLine = computed(() => current.value?.kind === "judge");

  /** 播放宿主推回来的渲染队列（一段台词 / 一句旁白 / 一个结算）
   *  ★ 0.6.0：法官先开口（只在换阶段时），判词说完再走引擎的旁白/台词。 */
  async function playQueue(beats: Beat[], cue?: JudgeCue | null) {
    const token = ++playToken;
    const list = (beats || []).filter((b) => b && (b.t || b.kind === "result"));
    if (!list.length && !cue) {
      playing.value = false;
      return;
    }
    playing.value = true;
    if (cue && cue.t) {
      if (token !== playToken) return;
      // 法官开口：落槌 → 念（比角色慢一点）→ 停一拍，让桌上的人反应
      sfx("gavel");
      await typeOut(cue.t, "judge", token, null);
      if (token !== playToken) return;
      await sleep(760);
    }
    for (const beat of list) {
      if (token !== playToken) return;
      // 同一阶段队列变长时会重放整段：已经念过的就跳过
      const beatKey = `${beat.kind}|${beat.seat ?? ""}|${beat.t || ""}`;
      if (playedKeys.has(beatKey)) continue;
      playedKeys.add(beatKey);
      if (beat.seat != null) sel.value = null;
      curSeat.value = beat.seat ?? null;
      const prefix = beat.kind === "speech" || beat.kind === "reveal"
        ? `${players.value.find((p) => p.seat === beat.seat)?.name || ""}：`
        : "";
      const text = prefix + (beat.t || "");
      // ★ v1.2：过场整屏演出（天黑 / 天亮 / 有人倒下），法官台词单独一种腔
      if (beat.kind === "cutscene") {
        await playCutscene(beat, token);
        if (token !== playToken) return;
        continue;
      }
      const kind = beat.kind === "speech" || beat.kind === "reveal"
        ? "speech"
        : beat.kind === "judge" ? "judge" : "narration";
      await typeOut(text, kind, token, beat.seat ?? null);
      if (token !== playToken) return;
      await sleep(kind === "narration" ? 260 : 180);
    }
    if (token === playToken) playing.value = false;
  }

  /** ★ v1.2：整屏过场（天黑 / 天亮 / 有人倒下）——亮一小会儿就散，别挡人操作 */
  async function playCutscene(beat: Beat, token: number) {
    const tag = beat.tag || "night";
    cutscene.value = { tag, t: beat.t || "" };
    if (settings.uiSfx) sfx(tag === "dawn" ? "dawn" : tag === "death" ? "death" : "bell");
    const hold = tag === "death" ? 1700 : 1300;
    const t0 = Date.now();
    while (Date.now() - t0 < hold) {
      if (token !== playToken) break;
      await sleep(120);
    }
    if (cutscene.value && cutscene.value.t === (beat.t || "")) cutscene.value = null;
  }

  async function typeOut(text: string, kind: "speech" | "narration" | "judge", token: number, seat: number | null) {
    if (current.value?.t) history.value.push(current.value.t);
    if (history.value.length > 2) history.value.splice(0, history.value.length - 2);
    current.value = { kind: kind === "speech" ? "speech" : kind === "judge" ? "judge" : "narration", t: text };
    narr.value = kind === "narration";
    judgeCue.value = kind === "judge" ? { t: text, tag: "now" } : judgeCue.value;
    typed.value = "";
    // 朗读：法官/旁白/角色三种声线，一条一条来（新的开口就把上一条掐掉）
    if (kind === "judge") speak(text, { judge: true });
    else if (kind === "narration") speak(text, { narr: true });
    else speak(text, { seat: seat == null ? 0 : seat });
    const step = kind === "speech" ? 1 : 2;
    const delay = kind === "speech" ? 18 : kind === "judge" ? 26 : 22;
    for (let i = 0; i <= text.length; i += step) {
      if (token !== playToken) return;
      typed.value = text.slice(0, i);
      await sleep(delay);
    }
    typed.value = text;
  }

  /** 地图集只读一次：拿到故事名（宿主 ctx.worldName 回填到 state.world）后去拉 tbg 包 */
  async function tryLoadMapset(s: GameState) {
    if (mapsetTried) return;
    mapsetTried = true;
    const qs = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
    const story = s.world?.name || qs?.get("story") || "";
    try {
      const loaded = await loadMapset(story, pluginDataGet, pluginDataTemplate);
      mapset.value = loaded;
      applyTheme(loaded);
    } catch (err) {
      console.warn("[werewolf] 地图集加载失败，用内置默认", err);
    }
  }

  /** 换阶段时法官要说的那一句（同一阶段只插一次，LOBBY 不说） */
  function cueFor(s: GameState): JudgeCue | null {
    const ph = String(s.phase || "");
    if (!ph || ph === "LOBBY" || ph === lastJudgePhase) return null;
    lastJudgePhase = ph;
    return judgeLine(ph, {
      mode: (s.scene?.mode || options.mode) as "boardgame" | "story",
      venue: s.scene?.venue || options.venue,
      day: Number(s.day || 0),
      intro: s.world?.intro,
      mapset: s.mapset?.name,
    });
  }

  function applyState(s: GameState) {
    if (leftAt && String(s.phase || "") !== "LOBBY") return; // 离席后迟到的回包直接丢掉
    const prevPhase = state.value?.phase;
    state.value = s;
    // 引擎回的 LOBBY 状态带的是它自己的默认值，别把开局面板上回填/刚点的选择盖掉
    if (String(s.phase || "") !== "LOBBY") {
      options.board = s.board || options.board;
      options.aiMode = s.aiMode || options.aiMode;
      options.pace = (s.pace as UiOptions["pace"]) || options.pace;
      if (s.scene?.mode) options.mode = s.scene.mode;
      if (s.scene?.venue) options.venue = s.scene.venue;
    }
    busy.value = false;
    void tryLoadMapset(s);

    // 换阶段：响一下这个阶段该有的声音（钟声/木槌/翻牌…）
    if (s.phase !== prevPhase) {
      const name = PHASE_SFX[String(s.phase || "")];
      playedKeys.clear();
      if (name) sfx(name);
      if (s.phase === "GAME_END") sfx(s.result?.winner === "wolf" ? "lose" : "win");
      autoRemain.value = 0;
      applyBgm(); // ★ 换阶段顺手换 BGM（夜里切紧张版，天亮切主题）
    }

    const q = s.queue || [];
    const sig = `${s.phase}|${q.map((b) => `${b.kind}:${b.t || ""}`).join("~")}`;
    if (s.phase !== prevPhase || sig !== lastQueueSig) {
      lastQueueSig = sig;
      // 过场在最前面时，先让过场占屏幕，别再叠一句法官台词（否则一按跳过就把过场连带掐掉）
      const cue = (q[0] && q[0].kind === "cutscene") ? null : cueFor(s);
      if ((q.length || cue) && s.phase !== "LOBBY") void playQueue(q, cue);
    }
    if (s.phase === "LOBBY") {
      history.value = [];
      current.value = null;
      typed.value = "";
      judgeCue.value = null;
      stopAuto();
    }
  }

  function send(action: string, params: Record<string, unknown> = {}) {
    busy.value = true;
    sel.value = null;
    sendAction(action, params);
  }

  function start() {
    leftAt = 0;
    busy.value = true;
    elapsed.value = 0; // ★ 新一局从 00:00 起算（再来一局也要归零，不然接着上一局的时间跑）
    saveLobbyPref(); // ★ 点了「开始发牌」= 记住这套选择，下次回填
    restored.value = "";
    history.value = [];
    current.value = null;
    typed.value = "";
    lastJudgePhase = "";
    stopAuto();
    applyBgm(); // 离席后再开局：音乐要跟着回来
    // ★ 选人结果按座位落位：点得早的坐前排；没点满的座位由引擎补兜底角色
    const seats = seatsNeed.value;
    const cast: any[] = [];
    for (let i = 0; i < seats; i++) {
      const r = castSel.value[i];
      cast.push(r ? { id: r.id, name: r.name, job: r.job, av: r.av, avbg: r.avbg } : null);
    }
    sendAction("start", {
      board: options.board,
      aiMode: options.aiMode,
      pace: options.pace,
      flow: options.flow,
      cast,
      castPick: castSel.value.map((r) => r.id),
      mapset: mapset.value
        ? {
          name: mapset.value.mapset.name,
          theme: mapset.value.mapset.theme,
          rules: mapset.value.mapset.rules,
          events: mapset.value.mapset.events,
        }
        : undefined,
      // ★ 0.6.0：这局摆在哪儿（桌游模式的场所 / 故事模式）
      scene: { mode: options.mode, venue: options.venue },
    });
  }

  function setOption(patch: Partial<UiOptions>) {
    Object.assign(options, patch);
    // 板子变小 → 多选的角色从尾部退回去
    if (castSel.value.length > seatsNeed.value) castSel.value = castSel.value.slice(0, seatsNeed.value);
    if (state.value?.phase === "LOBBY") sendAction("set_options", { ...options });
  }

  /** 跳过正在播放的台词：立刻补全字幕并结束播放（不改状态机） */
  function skipPlay() {
    if (!playing.value) return false;
    playToken++;
    playing.value = false;
    cancelVoice();
    if (current.value?.t) typed.value = current.value.t;
    return true;
  }

  function advance() {
    if (!canAdvance.value) return;
    send("advance");
  }

  /** 「合上／往下走」：正在念的直接掐掉，再往前走一步（卡片按钮不能因为还在念就点不动） */
  function skipAndAdvance() {
    skipPlay();
    if (state.value?.pendingAsk) return;
    if (state.value?.await !== "continue") return;
    send("advance");
  }

  function pick(optionId: string) {
    const ask = state.value?.pendingAsk;
    if (!ask) return;
    send("player_action", { kind: ask.kind, option: optionId });
  }

  function selectSeat(seat: number) {
    if (pickable.value.has(seat)) {
      pick(String(seat));
      return;
    }
    sel.value = seat;
  }

  function submitSpeech(text: string) {
    const ask = state.value?.pendingAsk;
    if (!ask) return;
    send("player_action", { kind: ask.kind, text: text.trim() });
  }

  /* ── ★ v1.2：规则播报 / 休闲 ── */

  /** 正在「讲规则」的这一刻：给 UI 一张规则卡（带播放 / 合上） */
  const rulesOpen = computed(() => phase.value === "RULES");

  function playRules() {
    const lines = state.value?.ruleText || [];
    if (!lines.length) return;
    speakAll(lines, { judge: true });
  }

  /** 休闲：买杯咖啡 / 私聊两句 / 只是听着（只影响气氛，不改规则） */
  function leisure(id: string) {
    const s = state.value;
    if (!s) return;
    if (s.phase === "LOBBY") return;
    sendAction("player_action", { kind: "leisure", option: id });
  }

  function chooseBadgeSignup(yes: boolean) {
    pick(yes ? "yes" : "no");
  }

  function revealAck() {
    send("reveal_ack");
  }

  /**
   * 离席：真的把牌桌收掉回大厅。
   * 之前只发 exit 给引擎（await 变 end）+ 宿主 abort，dev 页里没有任何宿主可 abort，
   * 于是「点了退出却还坐在桌上」——所以本地状态必须自己清。
   */
  function leave() {
    leftAt = Date.now() || 1;
    sendAction("exit", {});
    stopAuto();
    cancelVoice();
    stopAmbience();
    stopBgm();
    showReplay.value = false;
    showSettings.value = false;
    sel.value = null;
    busy.value = false;
    typed.value = "";
    current.value = null;
    history.value = [];
    judgeCue.value = null;
    lastJudgePhase = "";
    elapsed.value = 0;
    // 回大厅：保留角色池/地图集（不然开局面板会变成「没读到故事角色」），只把相位拉回 LOBBY
    const prev: any = state.value;
    state.value = prev
      ? ({ ...prev, phase: "LOBBY", await: "lobby", pendingAsk: null, queue: [], result: null } as any)
      : null;
    requestExit(); // 宿主里顺便把面板关掉
  }

  function again() {
    showReplay.value = false;
    state.value = null;
    start();
  }

  function replay() {
    sendAction("replay_generate", {});
    showReplay.value = true;
  }

  function setScene(mode: "boardgame" | "story", venue?: string) {
    options.mode = mode;
    if (venue) options.venue = venue;
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(SCENE_KEY, JSON.stringify({ mode: options.mode, venue: options.venue }));
    } catch {
      /* ignore */
    }
    if (state.value?.phase === "LOBBY") sendAction("set_options", { ...options, scene: { mode: options.mode, venue: options.venue } });
    applyAmbience();
    applyBgm();
  }

  /* ── 自动推进（不用点“继续”，倒计时到点自己走） ── */

  /** 有弹层挡着（看身份/抉择/结算/回放/设置）就不许自动跳过，别把玩家的牌收走 */
  function sheetBlocked(): boolean {
    const sh = sheet.value;
    return sh.lobby || sh.reveal || sh.ask || sh.result || sh.replay || showSettings.value;
  }

  function stopAuto() {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = null;
    autoRemain.value = 0;
  }

  function startAuto() {
    stopAuto();
    if (!settings.auto) return;
    if (!canAdvance.value) return;
    if (sheetBlocked()) return;
    const total = Math.max(2, Math.round(settings.autoSec));
    autoRemain.value = total;
    autoTimer = setInterval(() => {
      if (!canAdvance.value || !settings.auto || sheetBlocked()) {
        stopAuto();
        return;
      }
      autoRemain.value -= 1;
      if (autoRemain.value <= 0) {
        stopAuto();
        advance();
        return;
      }
      if (autoRemain.value <= 3) sfx("tick");
    }, 1000);
  }

  /** 观众手动点了继续：倒计时立刻收掉，不重复推进 */
  function advanceNow() {
    stopAuto();
    advance();
  }

  /** 环境音跟着「场所 / 故事模式 / 开关」走 */
  function applyAmbience() {
    applyVolumes();
    if (!settings.ambience) {
      stopAmbience();
      return;
    }
    ambience(options.mode === "boardgame" ? options.venue : "hall");
  }

  /** 背景音乐跟着「昼夜 / 场所 / 开关 / 曲目」走 */
  function applyBgm() {
    if (!settings.bgm) {
      stopBgm();
      return;
    }
    bgm(true, settings.bgmTrack, String(state.value?.phase || ""), options.mode === "boardgame" ? options.venue : "hall");
    setBgmVolume();
  }

  function openSettings() { showSettings.value = true; }
  function closeSettings() { showSettings.value = false; }

  function boot() {
    const off = initBridge();
    const off2 = onHostState(applyState);
    clock = setInterval(() => {
      // 只在「真的在打」的时候走表：待开局 / 对局结束后停表（结束后时间要定格在结算那一刻）
      const ph = String(state.value?.phase || "");
      if (state.value && ph !== "LOBBY" && ph !== "GAME_END") elapsed.value += 1;
    }, 1000);
    // 浏览器不允许无交互出声：每次交互都试一次，直到 AudioContext 真的 running
    const unlock = () => {
      unlockAudio();
      applyVolumes();
      primeVoices();
      applyAmbience();
      applyBgm();
      if (audioInfo().state === "running") {
        window.removeEventListener("pointerdown", unlock);
        window.removeEventListener("keydown", unlock);
      }
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    unlock();
    return () => {
      off();
      off2();
      if (clock) clearInterval(clock);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }

  onMounted(() => {
    // 组件在 setup 里调用 boot 时，onMounted 兜底一次，避免重复初始化
  });

  onBeforeUnmount(() => {
    playToken++;
    stopAuto();
    cancelVoice();
    stopAmbience();
    stopBgm();
    if (clock) clearInterval(clock);
  });

  watch(
    () => state.value?.phase,
    () => { sel.value = null; },
  );

  // 能“继续”的时候开始倒计时，进入抉择 / 播放中 / 请求中就收掉
  watch(canAdvance, (ok) => {
    if (ok) startAuto();
    else stopAuto();
  });

  // 弹层开合（看身份/抉择/设置/结算）也要重算一次：弹层开着不许自动跳过
  watch(
    () => [sheet.value.reveal, sheet.value.ask, sheet.value.result, sheet.value.replay, showSettings.value],
    () => {
      if (canAdvance.value && !sheetBlocked()) startAuto();
      else stopAuto();
    },
  );

  // 设置里改了自动推进的开关/秒数，立刻按新值算
  watch(() => [settings.auto, settings.autoSec], () => {
    if (canAdvance.value) startAuto();
    else stopAuto();
  });

  watch(() => [settings.ambience, settings.envVol, settings.uiSfx, settings.uiVol], () => {
    unlockAudio();
    applyAmbience();
    applyVolumes();
  });

  watch(() => [settings.bgm, settings.bgmVol, settings.bgmTrack], () => {
    unlockAudio();
    applyBgm();
  });

  watch(() => [options.mode, options.venue], () => { applyAmbience(); applyBgm(); });

  return {
    state, options, busy, playing, typed, current, history, narr, sel, curSeat, elapsed, skipPlay,
    phase, isNight, isWolfWin, players, aliveCount, activeSeat, activePlayer, pickable,
    sheet, chipText, canAdvance, showReplay,
    roster, castSel, seatsNeed, castFull, toggleRole, isPicked, clearCast, restored, mapset,
    envMode, storyName, mapsetLabel, upload, uploadMapset,
    judgeCue, showSettings, openSettings, closeSettings, setScene,
    cutscene, rulesOpen, playRules, leisure, skipAndAdvance,
    autoRemain, advanceNow, settings, isJudgeLine,
    boot, start, setOption, advance, pick, selectSeat, submitSpeech, chooseBadgeSignup, revealAck, leave, again, replay,
  };
}



