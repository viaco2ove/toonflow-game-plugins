import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { Beat, GameState, UiOptions } from "../types";
import { initBridge, onHostState, requestExit, sendAction } from "../bridge";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function useGame() {
  const state = ref<GameState | null>(null);
  const options = reactive<UiOptions>({ board: "10p", aiMode: "scripted", pace: "balanced" });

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

  /** 播放宿主推回来的渲染队列（一段台词 / 一句旁白 / 一个结算） */
  async function playQueue(beats: Beat[]) {
    const token = ++playToken;
    const list = (beats || []).filter((b) => b && (b.t || b.kind === "result"));
    if (!list.length) {
      playing.value = false;
      return;
    }
    playing.value = true;
    for (const beat of list) {
      if (token !== playToken) return;
      if (beat.seat != null) sel.value = null;
      curSeat.value = beat.seat ?? null;
      const prefix = beat.kind === "speech" || beat.kind === "reveal"
        ? `${players.value.find((p) => p.seat === beat.seat)?.name || ""}：`
        : "";
      const text = prefix + (beat.t || "");
      const isNarr = beat.kind !== "speech" && beat.kind !== "reveal";
      await typeOut(text, isNarr, token);
      if (token !== playToken) return;
      await sleep(isNarr ? 260 : 180);
    }
    if (token === playToken) playing.value = false;
  }

  async function typeOut(text: string, isNarr: boolean, token: number) {
    if (current.value?.t) history.value.push(current.value.t);
    if (history.value.length > 2) history.value.splice(0, history.value.length - 2);
    current.value = { kind: isNarr ? "narration" : "speech", t: text };
    narr.value = isNarr;
    typed.value = "";
    const step = isNarr ? 2 : 1;
    for (let i = 0; i <= text.length; i += step) {
      if (token !== playToken) return;
      typed.value = text.slice(0, i);
      await sleep(18);
    }
    typed.value = text;
  }

  function applyState(s: GameState) {
    const prevPhase = state.value?.phase;
    state.value = s;
    options.board = s.board || options.board;
    options.aiMode = s.aiMode || options.aiMode;
    options.pace = (s.pace as UiOptions["pace"]) || options.pace;
    busy.value = false;

    const q = s.queue || [];
    const sig = `${s.phase}|${q.map((b) => `${b.kind}:${b.t || ""}`).join("~")}`;
    if (s.phase !== prevPhase || sig !== lastQueueSig) {
      lastQueueSig = sig;
      if (q.length && s.phase !== "LOBBY") void playQueue(q);
    }
    if (s.phase === "LOBBY") {
      history.value = [];
      current.value = null;
      typed.value = "";
    }
  }

  function send(action: string, params: Record<string, unknown> = {}) {
    busy.value = true;
    sel.value = null;
    sendAction(action, params);
  }

  function start() {
    busy.value = true;
    history.value = [];
    current.value = null;
    typed.value = "";
    sendAction("start", { board: options.board, aiMode: options.aiMode, pace: options.pace });
  }

  function setOption(patch: Partial<UiOptions>) {
    Object.assign(options, patch);
    if (state.value?.phase === "LOBBY") sendAction("set_options", { ...options });
  }

  function advance() {
    if (!canAdvance.value) return;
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

  function speak(text: string) {
    const ask = state.value?.pendingAsk;
    if (!ask) return;
    send("player_action", { kind: ask.kind, text: text.trim() });
  }

  function chooseBadgeSignup(yes: boolean) {
    pick(yes ? "yes" : "no");
  }

  function revealAck() {
    send("reveal_ack");
  }

  function leave() {
    sendAction("exit", {});
    requestExit();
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

  function boot() {
    const off = initBridge();
    const off2 = onHostState(applyState);
    clock = setInterval(() => { elapsed.value += 1; }, 1000);
    return () => {
      off();
      off2();
      if (clock) clearInterval(clock);
    };
  }

  onMounted(() => {
    // 组件在 setup 里调用 boot 时，onMounted 兜底一次，避免重复初始化
  });

  onBeforeUnmount(() => {
    playToken++;
    if (clock) clearInterval(clock);
  });

  watch(
    () => state.value?.phase,
    () => { sel.value = null; },
  );

  return {
    state, options, busy, playing, typed, current, history, narr, sel, curSeat, elapsed,
    phase, isNight, isWolfWin, players, aliveCount, activeSeat, activePlayer, pickable,
    sheet, chipText, canAdvance, showReplay,
    boot, start, setOption, advance, pick, selectSeat, speak, chooseBadgeSignup, revealAck, leave, again, replay,
  };
}
