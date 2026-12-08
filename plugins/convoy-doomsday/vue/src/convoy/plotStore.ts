// plotStore.ts - 进段剧情聊天框（2026-12-07 剧情.路段.发言.md）
//
// 进新路段 30% 概率：剧情旁白（ai_plot_narrate）→ 编排器定名单 → 逐人独立发言；
// 记录落 pluginData convoy_plot_log（cap 100），系统面板「剧情」页签可查看/继续聊天。
import { reactive, ref } from "vue";
import { toonflowJsApi } from "../toonflowJsApi";
import { sendTick } from "../bridge";
import { buildSegCast, buildFullCast, roleCardText, segmentInfoText, formatHistory, castSummary } from "./segCast";
import type { SegLogEntry } from "./segCast";
import { runOrchestrate, speakOne, waitForGroupResult, sleep } from "./segSpeech";
import { speakVoice } from "../audio/voiceTts";

const KEY = "convoy_plot_log";
const CAP = 100;
/** 进段剧情触发概率（设计定稿 30%） */
export const PLOT_ROLL_P = 0.3;

/**
 * ★ 剧情聊天的**追加发言**参数（对齐短信群聊 GROUP_SPEAK，见 src/sms/types.ts）：
 *   短信群聊每轮结束后掷骰 <EXTRA_ROUND_P → 追加一轮「有谁要接话吗？」，
 *   最多 MAX_ROUNDS 轮。剧情聊天此前是**单轮**（编排→沉默行→逐人发言→结束），
 *   玩家在剧情页签继续聊天时也只回一轮，观感上「话没接完就停了」。
 */
export const PLOT_SPEAK = {
  /** 追加发言概率（与短信群聊同值 0.35 = 小于 40%） */
  EXTRA_ROUND_P: 0.35,
  /** 总轮数（1 + 最多 2 轮追加） */
  MAX_ROUNDS: 3,
  /** 一人说完到下一人开始的最短间隔 */
  SPEAK_GAP_MS: 3000,
};

export const plotRev = ref(0);
export const plotLog = reactive({ entries: [] as SegLogEntry[], loaded: false });
/** 剧情聊天框消息（★ kind 扩展：silent=本轮沉默者行 / thinking=编排思考中占位） */
export interface PlotMsg {
  id: string;
  from: string;
  name: string;
  text: string;
  typing: boolean;
  at: number;
  /** 消息类别：speak=发言 / narration=旁白 / player=玩家 / silent=沉默者 / thinking=思考中 */
  kind?: "speak" | "narration" | "player" | "silent" | "thinking";
  /** 沉默行的成员（头像/名字列表） */
  silent?: Array<{ roleId: string; roleName: string }>;
}
/** 剧情聊天框（浮层）开关与实时消息（含打字机态） */
export const plotBox = reactive({
  open: false,
  messages: [] as PlotMsg[],
});
/** 当前段剧情线（最近一条旁白，继续聊天/发言器增参用） */
export const plotLineNow = ref("");
let running = false;
/** ★ 2026-12-08：运行锁取得时刻（过期自动释放，详见 runPlotChain 内的注释） */
let runningSince = 0;
const RUN_LOCK_MAX_MS = 90_000;

async function load(): Promise<void> {
  if (plotLog.loaded) return;
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(KEY);
    if (Array.isArray(v)) plotLog.entries = v.filter((e: any) => e && e.text);
  } catch { /* 无历史照常跑 */ }
  plotLog.loaded = true;
  plotRev.value++;
}
function save(): void {
  void toonflowJsApi?.pluginData?.set?.(KEY, JSON.parse(JSON.stringify(plotLog.entries))).catch?.(() => {});
}
export async function appendPlot(e: SegLogEntry): Promise<void> {
  await load();
  plotLog.entries.push(e);
  while (plotLog.entries.length > CAP) plotLog.entries.shift();
  save();
  plotRev.value++;
}
export function plotHistory(n = 20): string {
  return formatHistory(plotLog.entries, n);
}
export function openPlotBox(): void { plotBox.open = true; }
export function closePlotBox(): void { plotBox.open = false; }

function pushMsg(from: string, name: string, text: string, typing = false, kind?: PlotMsg["kind"], silent?: PlotMsg["silent"]): string {
  const id = `pm_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  plotBox.messages.push({ id, from, name, text, typing, at: Date.now(), kind, silent });
  while (plotBox.messages.length > 60) plotBox.messages.shift();
  return id;
}
async function typeInto(msgId: string, full: string): Promise<void> {
  const m = plotBox.messages.find((x) => x.id === msgId);
  if (!m) return;
  for (let i = 0; i < full.length; i += 2) {
    m.text = full.slice(0, i + 2);
    await sleep(50);
  }
  m.text = full;
  m.typing = false;
}

/** 旁白（宿主 ai_plot_narrate，groupResult 槽对账） */
async function narrate(getState: () => any, dep: { segKey: string; info: string; members: any[] }): Promise<string | null> {
  const reqId = `plotn_${Date.now().toString(36)}`;
  sendTick("ai_plot_narrate", {
    reqId,
    segmentInfo: dep.info,
    plotHistory: plotHistory(20),
    castSummary: castSummary(dep.members),
    plotLine: plotLineNow.value || "",
  });
  const res = await waitForGroupResult(getState, reqId);
  return res?.ok && res.text ? String(res.text) : null;
}

/**
 * ★ 2026-12-08 剧情框 @ 点名解析：把玩家消息里的 @词（精确名 + 前缀/包含模糊，
 *   @苏晚 → 苏晚晴）按候选名册（buildFullCast，与 @ 候选 UI 同源）映射成 roleId。
 */
function parseMentionIds(state: any, userCard: Record<string, any>, text: string): string[] {
  const words: string[] = [];
  const re = /@([^@\s，。！？,!?]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(text || "")))) {
    const word = String(m[1] || "").trim();
    if (word) words.push(word);
  }
  if (!words.length) return [];
  const members = buildFullCast(state, userCard);
  const ids: string[] = [];
  for (const word of words) {
    const hit =
      members.find((mm) => mm.id !== "player" && mm.name === word) ||
      members.find((mm) => mm.id !== "player" && mm.name && (mm.name.includes(word) || word.includes(mm.name)));
    if (hit && !ids.includes(hit.id)) ids.push(hit.id);
  }
  return ids;
}

/**
 * ★ 公平点名：在场友方队友按**剧情发言次数升序**取 roleId（最久没说的排第一）。
 *   编排器保证被点名者排第一发言——治「某角色整局不发言」的路径依赖
 *   （真机实测苏晚晴 13 条、陈阿姨 0 条）。追加轮也用它轮换。
 */
function fairMentionIds(state: any, userCard: Record<string, any>): string[] {
  const members = buildSegCast(state, userCard);
  const speakCount = new Map<string, number>();
  for (const e of plotLog.entries) speakCount.set(String(e.roleId), (speakCount.get(String(e.roleId)) || 0) + 1);
  return members
    .filter((m) => m.id !== "player" && m.id.startsWith("npc_"))
    .map((m) => m.id)
    .sort((a, b) => (speakCount.get(a) || 0) - (speakCount.get(b) || 0));
}

/**
 * ★ 编排+逐人发言，**含追加发言轮**（对齐短信群聊 GROUP_SPEAK）：
 *   第 1 轮按玩家消息/剧情线编排 → 逐人发言（间隔 ≥3s）→ 掷骰 <EXTRA_ROUND_P(0.35)
 *   则追加一轮「（继续刚才的话题，有谁要接话吗？）」，最多 MAX_ROUNDS(3) 轮。
 *   追加轮用公平点名轮换（久未发言者优先），@点名在第 1 轮照旧生效。
 */
async function runPlotRound(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  info: string;
  playerText: string;
  /** ★ 2026-12-08 剧情框 @ 点名：候选名册与发言链同源（buildFullCast），继续聊天解析
   *  玩家消息里的 @名字 → ids 传入，编排器保证被点名者排第一发言（此前候选 UI 有了
   *  但点名没接进编排，@苏晚晴 后她是否发言全凭 AI 自由心证）。 */
  mentionedRoleIds?: string[];
}): Promise<void> {
  let round = 0;
  let playerText = dep.playerText;
  let mentioned = dep.mentionedRoleIds || [];
  while (round < PLOT_SPEAK.MAX_ROUNDS) {
    round++;
    await runPlotRoundOnce({ ...dep, playerText, mentionedRoleIds: mentioned });
    if (round >= PLOT_SPEAK.MAX_ROUNDS) break;
    if (Math.random() >= PLOT_SPEAK.EXTRA_ROUND_P) break;
    console.info(`[convoy][剧情] 第 ${round} 轮结束 → 触发追加发言（第 ${round + 1} 轮）`);
    // 追加轮：换引导语（让 AI 以为「刚才的话还没接完」）+ 公平点名轮换
    playerText = "（继续刚才的话题，有谁要接话吗？）";
    mentioned = fairMentionIds(dep.getState(), dep.userCard);
  }
}

/** 单轮：编排器定名单 → 沉默者先行 → 逐人独立发言（剧情链与继续聊天共用） */
async function runPlotRoundOnce(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  info: string;
  playerText: string;
  mentionedRoleIds?: string[];
}): Promise<void> {
  // ★ 2026-12-10 用户要求「剧情聊天框要有宿主的故事角色」：编排名册改 buildFullCast
  //   （npcCards 全量宿主故事角色 + 场上野怪/boss/中立 NPC）——被 @ 的故事角色才能进
  //   发言名单（speakAsCharacter 按角色卡发言，不需要实体在场，sms 群聊同款）。
  const members = buildFullCast(dep.getState(), dep.userCard);
  if (members.length < 2) return;
  // ★ 2026-12-10（对齐 fs 短信群聊）：编排 LLM 期间先显示「思考中」占位行，
  //   避免玩家对着空框等 10~25s。
  const thinkId = pushMsg("system", "系统", "编排中…（角色正在决定谁开口）", false, "thinking");
  openPlotBox();
  const orch = await runOrchestrate(dep.getState, {
    members,
    mentionedRoleIds: dep.mentionedRoleIds || [],
    playerText: dep.playerText,
    history: plotHistory(20),
    maxSpeakers: 4,
    segmentInfo: dep.info,
    plotLine: plotLineNow.value || "",
  });
  // 移除思考中占位（无论成功失败都不留残影）
  plotBox.messages = plotBox.messages.filter((m) => m.id !== thinkId);
  if (!orch.ok || !orch.speakerIds.length) return;
  // ★ 沉默者先行（fs 同款铁律）：本轮没被编排到的人 → 先显示沉默行，再逐人发言。
  //   沉默名单 = **本段在场**（有实体）名册 - 本轮发言名单（玩家不算沉默）。
  //   名册扩容到全量故事角色后，沉默行必须只列「在场者」——否则停在别的图/未上场的
  //   角色会被列成沉默（V9 口径：在场 = state.entities 里 id 能对上）。
  const spokeSet = new Set(orch.speakerIds);
  const st0: any = dep.getState();
  const onField = new Set<string>(
    (Array.isArray(st0?.entities) ? st0.entities : []).map((e: any) => String(e?.id || "")),
  );
  const silentNow = members
    .filter((m) => m.id !== "player" && !spokeSet.has(m.id) && onField.has(String(m.id)))
    .map((m) => ({ roleId: m.id, roleName: m.name }));
  if (silentNow.length) {
    const sid = pushMsg("system", "系统", `沉默：${silentNow.map((s) => s.roleName).join("、")}`, false, "silent", silentNow);
    openPlotBox();
    void appendPlot({
      seg: dep.segKey, roleId: "silent", name: "沉默",
      text: `沉默：${silentNow.map((s) => s.roleName).join("、")}`,
      at: Date.now(), kind: "speak",
    });
    void sid;
  }
  let hist = plotHistory(20);
  for (const id of orch.speakerIds) {
    const card = members.find((m) => m.id === id);
    if (!card) continue;
    const line = await speakOne(dep.getState, {
      roleId: id,
      roleName: card.name,
      roleCard: roleCardText(dep.getState(), id) || card.description || "",
      playerText: dep.playerText,
      history: hist,
      segmentInfo: dep.info,
      plotLine: plotLineNow.value || "",
    });
    if (!line) continue;
    const mid = pushMsg(id, card.name, "", true, "speak");
    openPlotBox();
    // ★ 语音朗读（2026-12-10）：剧情来源开关打开时朗读这句台词（旁白不读，走独立 kind）
    speakVoice(line, "plot", { roleId: id });
    // ★ 2026-12-08 落库与打字机解耦（同 barrageStore）：hidden tab 下 typeInto 的
    //   sleep(50) 被节流到 ~1s/步，落库排在后面会被拖 30s+/条。
    await appendPlot({ seg: dep.segKey, roleId: id, name: card.name, text: line, at: Date.now(), kind: "speak" });
    hist += `\n- [路段#${dep.segKey}] ${card.name}：${line}`;
    void typeInto(mid, line);
    await sleep(PLOT_SPEAK.SPEAK_GAP_MS);
  }
}

/** 进段剧情链：旁白 → 编排 → 逐人发言（App.vue 进段钩子掷骰命中后调用） */
export async function runPlotChain(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  meta: any;
  roadInfo: any;
}): Promise<void> {
  if (running) {
    // ★ 过期锁自动释放（同 barrageStore）：AI 回包挂死时 finally 永远跑不到，
    //   之后每段都被 `if (running) return` 跳过 → 剧情/弹幕再也不出现。
    if (Date.now() - runningSince < RUN_LOCK_MAX_MS) return;
    console.warn("[convoy][剧情] 上一轮链超时未释放（可能 AI 回包挂死），已强制解锁");
    running = false;
  }
  running = true;
  runningSince = Date.now();
  try {
    await load();
    const info = segmentInfoText(dep.meta, dep.roadInfo, dep.segKey);
    const members = buildSegCast(dep.getState(), dep.userCard);
    const narration = await narrate(dep.getState, { segKey: dep.segKey, info, members });
    if (!narration) return;
    plotLineNow.value = narration;
    const nid = pushMsg("narration", "旁白", "", true);
    openPlotBox();
    // ★ 2026-12-08 落库与打字机解耦（同上）：旁白先落库，上屏异步。
    await appendPlot({ seg: dep.segKey, roleId: "narration", name: "旁白", text: narration, at: Date.now(), kind: "narration" });
    void typeInto(nid, narration);
    // ★ 2026-12-08 剧情链公平点名（同弹幕链）：在场的友方队友按**剧情发言次数升序**
    //   点名——编排器保证被点名者第一发言。真机实测苏晚晴 13 条、陈阿姨 0 条（AI 自由
    //   挑选+历史路径依赖会让某些角色整局不发言），最久没说话的队友排第一轮流开口。
    const fairIds = fairMentionIds(dep.getState(), dep.userCard);
    await runPlotRound({ ...dep, info, playerText: `（剧情）${narration}\n路段情况：${info}`, mentionedRoleIds: fairIds });
  } catch (e) {
    console.warn("[convoy][剧情] 链异常（静默）:", e);
  } finally {
    running = false;
  }
}

/** 剧情页签继续聊天：玩家消息入 log → 编排+发言（plotLine=当前剧情） */
export async function continuePlotChat(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  meta: any;
  roadInfo: any;
  playerText: string;
}): Promise<void> {
  if (running || !dep.playerText.trim()) return;
  running = true;
  runningSince = Date.now();
  try {
    await load();
    const info = segmentInfoText(dep.meta, dep.roadInfo, dep.segKey);
    const pname = String(dep.userCard?.name || "你");
    pushMsg("player", pname, dep.playerText);
    openPlotBox();
    await appendPlot({ seg: dep.segKey, roleId: "player", name: pname, text: dep.playerText, at: Date.now(), kind: "player" });
    // ★ 2026-12-08 剧情框 @ 点名传导（此前候选 UI 有了、点名没接进编排）：
    //   解析玩家消息里的 @名字（精确+前缀模糊，@苏晚 → 苏晚晴）→ roleId 传编排器。
    const mentioned = parseMentionIds(dep.getState(), dep.userCard, dep.playerText);
    await runPlotRound({ ...dep, info, playerText: dep.playerText, mentionedRoleIds: mentioned });
  } catch (e) {
    console.warn("[convoy][剧情] 继续聊天异常（静默）:", e);
  } finally {
    running = false;
  }
}
