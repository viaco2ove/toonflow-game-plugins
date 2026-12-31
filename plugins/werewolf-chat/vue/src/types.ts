/** 与 entry.ts 的 state 一一对应（只声明前端用到的字段，其余宽松处理） */

export type Phase =
  | "LOBBY" | "SETUP" | "NIGHT_START" | "NIGHT_GUARD_ACTION" | "NIGHT_WOLF_ACTION"
  | "NIGHT_WITCH_ACTION" | "NIGHT_SEER_ACTION" | "NIGHT_RESOLVE" | "DAY_START"
  | "DAY_BADGE_SIGNUP" | "DAY_BADGE_SPEECH" | "DAY_BADGE_ELECTION" | "DAY_PK_SPEECH"
  | "DAY_SPEECH" | "DAY_LAST_WORDS" | "DAY_VOTE" | "DAY_RESOLVE" | "BADGE_TRANSFER"
  | "HUNTER_SHOOT" | "WHITE_WOLF_KING_BOOM" | "GAME_END";

export interface Player {
  seat: number;
  name: string;
  job?: string;
  art: number;
  alive: boolean;
  isHuman?: boolean;
  claim?: string;
  role?: string;
  roleLabel?: string;
  align?: string;
  deathReason?: string;
  voteLost?: boolean;
  idiotRevealed?: boolean;
}

export interface AskOption {
  id: string;
  label: string;
  needSeat?: boolean;
}

export interface PendingAsk {
  kind: string;
  title: string;
  prompt: string;
  options: AskOption[];
}

export interface Beat {
  kind: string;
  seat?: number;
  name?: string;
  t?: string;
  tag?: string;
}

export interface Speech {
  seat: number;
  name: string;
  d: number;
  tag?: string;
  t: string;
}

export interface MeView {
  role: string;
  roleLabel: string;
  align: string;
  name: string;
  job?: string;
  alive: boolean;
  checked: number[];
  witchSave: boolean;
  witchPoison: boolean;
  notes: { day: number; t: string }[];
}

export interface LogItem {
  day: number;
  kind: string;
  t: string;
}

export interface GameState {
  v: number;
  version: string;
  gameId: string;
  seed: number;
  board: string;
  boardLabel: string;
  boardSub: string;
  phase: Phase | string;
  phaseLabel: string;
  day: number;
  humanSeat: number;
  players: Player[];
  me: MeView | null;
  badge: { holder: number | null; signup: number[]; candidates: number[]; tie: number[]; votes: Record<string, number> };
  night: { wolf: number | null; seerResult: string | null; deaths: number[] };
  votes: { by: Record<string, number>; out: number | null; tie: number[]; tally: Record<string, number> | null; humanVote: number | null };
  speeches: Speech[];
  log: LogItem[];
  queue: Beat[];
  pendingAsk: PendingAsk | null;
  await: "none" | "continue" | "input" | "end";
  aiMode: "scripted" | "llm";
  pace: "fast" | "balanced" | "cinema";
  budget: { calls: number; cap: number };
  result: { winner: "wolf" | "village"; reason: string } | null;
  replayId: string | null;
  notice: string;
  presence?: { deadSeats: number[]; aliveCount: number };
}

export interface UiOptions {
  board: string;
  aiMode: "scripted" | "llm";
  pace: "fast" | "balanced" | "cinema";
}

export const BOARD_LABEL: Record<string, string> = {
  "8p": "8 人局",
  "9p": "9 人局",
  "10p": "10 人局",
  "11p": "11 人局",
  "12p": "12 人局",
};

export const BOARD_SUB: Record<string, string> = {
  "8p": "3 狼 · 预女猎 · 2 民 · 屠城",
  "9p": "3 狼 · 预女猎 · 3 民 · 屠城",
  "10p": "2 狼 + 白狼王 · 预女猎守 · 3 民",
  "11p": "3 狼 + 白狼王 · 预女猎守 + 白痴 · 2 民",
  "12p": "3 狼 + 白狼王 · 预女猎守 + 白痴 · 3 民",
};

export const PACE_LABEL: Record<string, string> = {
  fast: "极速",
  balanced: "均衡",
  cinema: "电影",
};

export const PACE_SUB: Record<string, string> = {
  fast: "8~12 次调用",
  balanced: "30~40 次调用",
  cinema: "60~80 次调用",
};

export function portraitUrl(art: number): string {
  return `./assets/portraits/${String(art).padStart(2, "0")}.jpg`;
}

export function avatarUrl(art: number): string {
  return `./assets/avatars/${String(art).padStart(2, "0")}.jpg`;
}
