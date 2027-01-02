/** 与 entry.ts 的 state 一一对应（只声明前端用到的字段，其余宽松处理） */
import { resolveAssetPath, pluginAsset } from "./hostAssets";

export type Phase =
  | "LOBBY" | "SETUP" | "INTRO" | "RULES" | "NIGHT_START" | "NIGHT_GUARD_ACTION" | "NIGHT_WOLF_ACTION"
  | "NIGHT_WITCH_ACTION" | "NIGHT_SEER_ACTION" | "NIGHT_RESOLVE" | "DAY_START"
  | "DAY_BADGE_SIGNUP" | "DAY_BADGE_SPEECH" | "DAY_BADGE_ELECTION" | "DAY_PK_SPEECH"
  | "DAY_SPEECH" | "DAY_LAST_WORDS" | "DAY_VOTE" | "DAY_RESOLVE" | "BADGE_TRANSFER"
  | "HUNTER_SHOOT" | "WHITE_WOLF_KING_BOOM" | "GAME_END";

/** ★ v1.2：流程模式 */
export type FlowMode = "standard" | "immersive" | "spectate" | "process";

export const FLOW_LABEL: Record<string, string> = {
  standard: "标准模式",
  immersive: "沉浸模式",
  spectate: "旁观模式",
  process: "流程模式",
};

export const FLOW_SUB: Record<string, string> = {
  standard: "有人主持：法官安排谁说话、念环节",
  immersive: "七嘴八舌：角色自己抢话插嘴，你随时能接",
  spectate: "你不上桌：整桌 AI 打完，你在旁边看",
  process: "老规矩：按座位轮流发言，不插话",
};

export interface Player {
  seat: number;
  name: string;
  job?: string;
  art: number;
  /** 宿主立绘（avatarPath，已解析不了的会回落 art 图） */
  avatar?: string;
  /** 宿主角色背景图（avatarBgPath） */
  avatarBg?: string;
  /** story = 用了故事角色；builtin = 插件内置兜底角色 */
  origin?: "story" | "builtin";
  /** ★ 1.3.5：角色自己的音色（宿主故事角色带过来的） */
  voiceMode?: string;
  voiceRef?: string;
  voicePreset?: string;
  voiceText?: string;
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

/** 宿主注入的故事角色（选人池） */
export interface StoryRole {
  id: string;
  name: string;
  job?: string;
  desc?: string;
  /** 立绘（宿主 avatarPath 原值，展示时再解析） */
  av?: string;
  avbg?: string;
  /** ★ 1.3.5：角色自己的音色 */
  vm?: string;
  vref?: string;
  vpreset?: string;
  vtext?: string;
}

/** 地图集（tbg 包内的 mapset.json） */
export interface MapSet {
  name?: string;
  theme?: string;
  background?: string;
  /** 法官/主持人立绘（包内图片路径或 data/URL），覆盖内置 judge.jpg */
  judgeImage?: string;
  /** 包内自定义样式文件（相对路径，如 styles/theme.css）；缺省自动收集包内 *.css */
  customCss?: string;
  /** 包内自定义脚本文件（相对路径，如 scripts/hooks.js）；缺省自动收集包内 *.js */
  customJs?: string;
  rules?: { allowBadge?: boolean; witchSelfSave?: boolean; maxDays?: number };
  events?: string[];
  palette?: {
    gold?: string;
    goldHi?: string;
    goldDim?: string;
    blood?: string;
    /** 强调色（解析数据流/冷色点缀）：字幕光标、声纹、环境点 */
    accent?: string;
    text?: string;
    text2?: string;
    muted?: string;
    line?: string;
    glass?: string;
  };
  font?: {
    family?: string;
    heading?: string;
    mono?: string;
    headingWeight?: number | string;
    headingTracking?: string;
  };
  ui?: {
    radius?: string;
    buttonRadius?: string;
    cardRadius?: string;
    borderWidth?: string;
    buttonHeight?: string;
    panelAlpha?: number;
    /** 按钮风格：flat 平涂（默认）/ cut 硬切角 / outline 描边 */
    buttonStyle?: "flat" | "cut" | "outline";
    /** 切角尺寸，配合 buttonStyle=cut */
    cornerCut?: string;
    buttonFill?: string;
    buttonActiveFill?: string;
    /** 背景画滤镜（CSS filter），压暗降饱和保证字幕可读 */
    bgFilter?: string;
    bgOpacity?: number;
    bgPosition?: string;
  };
  style?: {
    medium?: string;
    avoid?: string;
  };
  /** 地图集专属文案覆盖：缺省回退插件内置狼人杀文案；只改展示层，不改规则机制 */
  texts?: {
    lobby?: {
      kicker?: string;
      title?: string;
      lead?: string;
      modeSection?: string;
      sceneSection?: string;
      roleSection?: string;
      boardSection?: string;
      flowSection?: string;
      engineSection?: string;
      paceSection?: string;
      replay?: string;
      start?: string;
      starting?: string;
      uploadHint?: string;
    };
    modes?: Record<string, { label?: string; sub?: string }>;
    scenes?: Array<{ id: string; name?: string; sub?: string; detail?: string }>;
    boards?: Record<string, { label?: string; sub?: string }>;
    flows?: Record<string, { label?: string; sub?: string }>;
    engines?: Record<string, { label?: string; sub?: string }>;
    paces?: Record<string, { label?: string; sub?: string }>;
    roles?: Record<string, { title?: string; subtitle?: string; tag?: string }>;
  };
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
  /** ★ v1.2：流程模式（标准 / 沉浸 / 旁观 / 流程） */
  flow?: FlowMode;
  ruleText?: string[];
  budget: { calls: number; cap: number };
  result: { winner: "wolf" | "village"; reason: string } | null;
  replayId: string | null;
  notice: string;
  presence?: { deadSeats: number[]; aliveCount: number };
  /** ★ 0.4.0：宿主故事角色（选人池，立绘来自 ctx.roles） */
  roster?: StoryRole[];
  /** 本局用的是哪套地图集 */
  mapset?: { name?: string; theme?: string; events?: string[] };
  rules?: { allowBadge?: boolean; witchSelfSave?: boolean; maxDays?: number };
  world?: { name: string; id: string; intro?: string };
  /** ★ 0.6.0：这局摆在哪儿 —— 桌游模式（场所）还是故事模式（跟着故事走） */
  scene?: { mode: "boardgame" | "story"; venue: string };
}

export interface UiOptions {
  board: string;
  aiMode: "scripted" | "llm";
  pace: "fast" | "balanced" | "cinema";
  /** ★ v1.2：流程模式 */
  flow: FlowMode;
  /** ★ 0.6.0：场景模式与场所 */
  mode: "boardgame" | "story";
  venue: string;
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
  // ★ 1.3.6：内置立绘也要走 pluginAsset()——宿主装好插件后文档 URL 是 /plugin/getAsset?…，
  //   裸相对路径会解析成 /plugin/assets/… → 404（角色图全裂）。
  return pluginAsset(`assets/portraits/${String(art).padStart(2, "0")}.jpg`);
}

export function avatarUrl(art: number): string {
  return pluginAsset(`assets/avatars/${String(art).padStart(2, "0")}.jpg`);
}

/* ── 立绘解析：故事角色优先用宿主图，取不到回落内置 01..10.jpg ── */

/** 大立绘（舞台 / 角色卡）：宿主 avatarPath → 内置 portrait */
export function portraitOf(p?: Player | null): string {
  const hostUrl = resolveAssetPath(p?.avatar);
  return hostUrl || portraitUrl(p?.art || 1);
}

/** 小头像（座位轨 / 名单）：故事角色没有单独头像，用同一张立绘靠 CSS 裁脸部 */
export function faceOf(p?: Player | null): string {
  const hostUrl = resolveAssetPath(p?.avatar);
  return hostUrl || avatarUrl(p?.art || 1);
}

/** 角色背景图（舞台背后的那张画）；没有就空串 */
export function backdropOf(p?: Player | null): string {
  return resolveAssetPath(p?.avatarBg);
}

