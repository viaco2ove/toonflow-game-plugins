// barrageStore.ts - 进段弹幕发言（2026-12-07 剧情.路段.发言.md）
//
// 进新路段 50% 概率：编排器定名单 → 逐人独立发言（打字机上屏）→ 落 pluginData
// convoy_barrage_log（谁在什么路段说了什么，cap 40；发言器喂最新 20 条）。
import { reactive, ref } from "vue";
import { toonflowJsApi } from "../toonflowJsApi";
import { buildSegCast, roleCardText, segmentInfoText, formatHistory } from "./segCast";
import type { SegLogEntry } from "./segCast";
import { runOrchestrate, speakOne, sleep } from "./segSpeech";
import { speakVoice } from "../audio/voiceTts";

const KEY = "convoy_barrage_log";
const CAP = 40;
/** 进段弹幕触发概率（设计定稿 50%） */
export const BARRAGE_ROLL_P = 0.5;

export const barrageRev = ref(0);
export const barrageLog = reactive({ entries: [] as SegLogEntry[], loaded: false });
/**
 * ★ 屏幕上正在飘的弹幕（BarrageOverlay 消费）——2026-12-08 改版：bilibili 视频弹幕风格。
 *   - 横幅从屏幕右侧匀速飘到左侧（CSS 动画，BarrageOverlay 负责），不再顶部堆叠+打字机；
 *   - 每条带 lane（0~3 轨道错开）与 dur（滚动时长秒，按文案长度微调）；
 *   - 发言者**依次发言**节奏不变（编排名单逐人、条间 ≥3s）；语音朗读保留。
 */
export const barrageQueue = reactive({ items: [] as Array<{ id: string; name: string; text: string; typing: boolean; lane: number; dur: number; roleId: string }> });
/** 轨道轮转指针（0~3 四条轨道，弹幕多时上下错开不叠影） */
let laneIdx = 0;
/** 本轮是否正在跑（防同段并发） */
let running = false;
/** ★ 2026-12-08：运行锁的取得时刻。AI 回包/插件数据通道一旦挂死，链里的 await 永不 settle，
 *  `finally { running = false }` 也就永远执行不到 → **此后每一段都因 `if (running) return`
 *  直接跳过**，表现为「之后再也没出现过弹幕」（用户「我为啥没有看见弹幕」的一个直接原因）。
 *  兜底：锁超过 RUN_LOCK_MAX_MS 视为上一轮已死，自动释放并告警。 */
let runningSince = 0;
const RUN_LOCK_MAX_MS = 90_000;

async function load(): Promise<void> {
  if (barrageLog.loaded) return;
  try {
    const v = await toonflowJsApi?.pluginData?.get?.(KEY);
    if (Array.isArray(v)) barrageLog.entries = v.filter((e: any) => e && e.text);
  } catch { /* 无历史照常跑 */ }
  barrageLog.loaded = true;
  barrageRev.value++;
}
function save(): void {
  void toonflowJsApi?.pluginData?.set?.(KEY, JSON.parse(JSON.stringify(barrageLog.entries))).catch?.(() => {});
}
export async function appendBarrage(e: SegLogEntry): Promise<void> {
  await load();
  barrageLog.entries.push(e);
  while (barrageLog.entries.length > CAP) barrageLog.entries.shift();
  save();
  barrageRev.value++;
}
export function barrageHistory(n = 20): string {
  return formatHistory(barrageLog.entries, n);
}

/** ★ 手动重播（2026-12-10）：剧情页每条发言行的「弹幕」按钮——把历史发言原样再放一遍弹幕。
 *  只走显示链（barrageQueue 入队 → CSS 横飘 → dur 后移除）；不调 AI、不写弹幕记录、不朗读。 */
export function replayBarrage(e: { name?: string; text: string; roleId?: string }): void {
  const text = String(e.text || "").trim();
  if (!text) return;
  const item = {
    id: `bg_replay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(e.name || "???"),
    text,
    typing: false,
    lane: laneIdx++ % 4,
    dur: 12 + Math.min(6, Math.floor(text.length / 18)),
    roleId: e.roleId ? String(e.roleId) : "",
  };
  barrageQueue.items.push(item);
  window.setTimeout(() => {
    barrageQueue.items = barrageQueue.items.filter((x) => x.id !== item.id);
  }, item.dur * 1000 + 500);
}

/** 进段弹幕链（App.vue 进段钩子掷骰命中后调用；全程静默兜底） */
export async function runBarrageChain(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  meta: any;
  roadInfo: any;
}): Promise<void> {
  if (running) {
    // ★ 过期锁自动释放（见 runningSince 注释）：上一轮挂死不许再永久堵死弹幕
    if (Date.now() - runningSince < RUN_LOCK_MAX_MS) return;
    console.warn("[convoy][弹幕] 上一轮链超时未释放（可能 AI 回包挂死），已强制解锁");
    running = false;
  }
  running = true;
  runningSince = Date.now();
  try {
    await load();
    const state = dep.getState();
    const members = buildSegCast(state, dep.userCard);
    if (members.length < 2) return;
    const info = segmentInfoText(dep.meta, dep.roadInfo, dep.segKey);
    // ★ 2026-12-08：在场的友方队友优先发言（@ 点名机制）——
    //   名册里野怪/boss/中立常常比队友多，AI 自由挑选时队友可能整局不发言。
    //   点名名单直接取**去重后名册**里的队友（npc_ 前缀，名册=ally 实体按 name 去重的结果），
    //   不再从 entities 现取——否则宿主重复 spawn 的几百个队友 id 会把点名名单撑爆。
    // ★ 2026-12-08 二修：点名顺序按**历史发言次数升序**——编排器只保证「被点名者排第一
    //   发言」，固定顺序时第一个队友（林悦）被编排器+历史路径依赖反复选中（真机实测
    //   20 分钟里林悦 9 条、赵大川/陈阿姨 0 条）。最久没说话的队友排第一被点名，全队轮流开口。
    const speakCount = new Map<string, number>();
    for (const e of barrageLog.entries) speakCount.set(String(e.roleId), (speakCount.get(String(e.roleId)) || 0) + 1);
    const allyIds = members
      .filter((m) => m.id !== "player" && m.id.startsWith("npc_"))
      .map((m) => m.id)
      .sort((a, b) => (speakCount.get(a) || 0) - (speakCount.get(b) || 0));
    const orch = await runOrchestrate(dep.getState, {
      members,
      mentionedRoleIds: allyIds,
      playerText: `（进段弹幕）车队驶入新路段。${info}`,
      history: barrageHistory(20),
      maxSpeakers: 3,
      segmentInfo: info,
    });
    if (!orch.ok || !orch.speakerIds.length) return;
    let hist = barrageHistory(20);
    for (const id of orch.speakerIds) {
      const card = members.find((m) => m.id === id);
      if (!card) continue;
      const line = await speakOne(dep.getState, {
        roleId: id,
        roleName: card.name,
        roleCard: roleCardText(dep.getState(), id) || card.description || "",
        playerText: `（进段弹幕）车队驶入新路段，你随口说一句应景的话。${info}`,
        history: hist,
        segmentInfo: info,
      });
      if (!line) continue;
      // ★ 2026-12-08 bilibili 弹幕化：整条上屏（不再打字机）——横幅从右匀速飘到左，
      //   轨道轮转错开（0~3），滚动时长按文案长度微调（11~14s）；发言者依次发言节奏
      //   不变（逐人回包→整条入场→语音朗读→条间 ≥3s）。
      const item = {
        id: `bg_${Date.now()}_${id}`,
        name: card.name,
        text: line,
        typing: false,
        lane: laneIdx++ % 4,
        dur: 12 + Math.min(6, Math.floor(line.length / 18)),
        roleId: String(id),
      };
      barrageQueue.items.push(item);
      // ★ 语音朗读（2026-12-10）：弹幕来源开关打开时朗读这句
      speakVoice(line, "barrage", { roleId: id });
      // 滚动结束（dur 秒）后移除——与 CSS 动画时长一致
      window.setTimeout(() => {
        barrageQueue.items = barrageQueue.items.filter((x) => x.id !== item.id);
      }, item.dur * 1000 + 500);
      await appendBarrage({ seg: dep.segKey, roleId: id, name: card.name, text: line, at: Date.now(), kind: "speak" });
      hist += `\n- [路段#${dep.segKey}] ${card.name}：${line}`;
      await sleep(3000);   // 一条说完 ≥3s 再到下一条
    }
  } catch (e) {
    console.warn("[convoy][弹幕] 链异常（静默）:", e);
  } finally {
    running = false;
  }
}
