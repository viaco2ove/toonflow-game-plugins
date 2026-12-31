/**
 * 无宿主时的设计预览假状态（?demo=lobby|table|ask|night|result）。
 * 只用于看版式和交互手感，不跑规则；真实对局一律走 entry.ts。
 */
import type { GameState, Player } from "./types";

export type MockKind = "lobby" | "table" | "ask" | "night" | "result";

const NAMES = ["顾行舟", "沈知白", "陆一鸣", "姜栖", "温以宁", "裴砚", "谢清晏", "宋观澜", "江逾白", "阮明烛"];

function players(): Player[] {
  return NAMES.map((name, i) => ({
    seat: i,
    name,
    art: i + 1,
    // 前三个演示「故事角色用宿主立绘」，其余是插件内置牌面
    avatar: i < 3 ? `./assets/portraits/${String(i + 1).padStart(2, "0")}.jpg` : "",
    avatarBg: "",
    origin: i < 3 ? "story" : "builtin",
    alive: i !== 4 && i !== 8,
    isHuman: i === 6,
    claim: i === 0 ? "预言家" : "",
    voteLost: false,
  }));
}

/** 演示用「故事角色池」：只用来看选人面板版式 */
const DEMO_ROSTER = NAMES.slice(0, 8).map((name, i) => ({
  id: `s${i}`,
  name,
  job: i === 6 ? "player" : "npc",
  desc: "故事里的在场角色",
  av: `./assets/avatars/${String(i + 1).padStart(2, "0")}.jpg`,
}));

export function buildMockState(kind: MockKind): GameState {
  const base: GameState = {
    v: 1,
    version: "0.2.0",
    gameId: "ww_demo",
    seed: 8317,
    board: "10p",
    boardLabel: "10 人局",
    boardSub: "2 狼 + 白狼王 · 预女猎守 · 3 民",
    phase: "LOBBY",
    phaseLabel: "待开局",
    day: 0,
    humanSeat: 6,
    players: players(),
    me: null,
    badge: { holder: 0, signup: [], candidates: [], tie: [], votes: {} },
    night: { wolf: null, seerResult: null, deaths: [] },
    votes: { by: {}, out: null, tie: [], tally: null, humanVote: null },
    speeches: [],
    log: [],
    queue: [],
    pendingAsk: null,
    await: "none",
    aiMode: "scripted",
    pace: "balanced",
    budget: { calls: 6, cap: 40 },
    result: null,
    replayId: null,
    notice: "",
    presence: { deadSeats: [4, 8], aliveCount: 8 },
    roster: DEMO_ROSTER as any,
    mapset: { name: "末世牌桌（演示）", theme: "night", events: [] },
  };

  if (kind === "table") {
    const line = "你们听我说完，我昨天那票是被逼着改的，改票的人心里最清楚。";
    return {
      ...base,
      phase: "DAY_SPEECH",
      phaseLabel: "白天发言",
      day: 2,
      speeches: [
        { seat: 0, name: "顾行舟", d: 2, t: "第一，昨晚刀口和守卫的落点对不上；第二，我先给结论：5 号有问题。" },
        { seat: 3, name: "姜栖", d: 2, t: line },
      ],
      queue: [{ kind: "speech", seat: 3, name: "姜栖", t: line }],
      await: "continue",
    };
  }

  if (kind === "ask") {
    const alive = base.players.filter((p) => p.alive && !p.isHuman);
    return {
      ...base,
      phase: "DAY_VOTE",
      phaseLabel: "放逐投票",
      day: 2,
      await: "input",
      pendingAsk: {
        kind: "vote",
        title: "放逐投票",
        prompt: "你要把票投给谁？",
        options: alive.map((p) => ({ id: String(p.seat), label: `${p.seat + 1} 号 ${p.name}` })),
      },
    };
  }

  if (kind === "night") {
    return {
      ...base,
      phase: "NIGHT_WITCH_ACTION",
      phaseLabel: "女巫行动",
      day: 2,
      await: "input",
      pendingAsk: {
        kind: "witch",
        title: "女巫行动",
        prompt: "今晚 4 号 倒牌了。",
        options: [
          { id: "save", label: "解药救 4 号" },
          { id: "poison:2", label: "毒 3 号" },
          { id: "pass", label: "今晚不用药" },
        ],
      },
    };
  }

  if (kind === "result") {
    return {
      ...base,
      phase: "GAME_END",
      phaseLabel: "对局结束",
      day: 4,
      result: { winner: "village", reason: "狼人全部出局" },
      players: players().map((p) => ({
        ...p,
        roleLabel: [1, 5].includes(p.seat) ? "狼人" : p.seat === 0 ? "预言家" : "村民",
      })),
    };
  }

  return base;
}

/** 预览模式下的极简「假后端」：只让按钮有反应，不推进规则 */
export function mockReduce(state: GameState | null, action: string, params: Record<string, unknown>): GameState | null {
  if (!state) return state;
  if (action === "start") {
    return { ...state, phase: "SETUP", phaseLabel: "身份确认", queue: [{ kind: "reveal", t: "请确认你的身份" }], await: "continue" };
  }
  if (action === "reveal_ack") {
    return { ...state, phase: "NIGHT_START", phaseLabel: "天黑", day: 1, queue: [{ kind: "narration", tag: "night", t: "第 1 夜 · 天黑请闭眼" }], await: "continue" };
  }
  if (action === "advance") {
    return { ...state, queue: [{ kind: "narration", t: "（预览模式：不会再推进，真实对局请装进宿主）" }], await: "continue" };
  }
  if (action === "player_action" || action === "set_options" || action === "exit") {
    return { ...state };
  }
  return { ...state, _params: params } as GameState;
}
