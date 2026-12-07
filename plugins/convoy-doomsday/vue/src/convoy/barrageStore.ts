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
/** 屏幕上正在飘的弹幕（BarrageOverlay 消费） */
export const barrageQueue = reactive({ items: [] as Array<{ id: string; name: string; text: string; typing: boolean }> });
/** 本轮是否正在跑（防同段并发） */
let running = false;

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

/** 进段弹幕链（App.vue 进段钩子掷骰命中后调用；全程静默兜底） */
export async function runBarrageChain(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  meta: any;
  roadInfo: any;
}): Promise<void> {
  if (running) return;
  running = true;
  try {
    await load();
    const state = dep.getState();
    const members = buildSegCast(state, dep.userCard);
    if (members.length < 2) return;
    const info = segmentInfoText(dep.meta, dep.roadInfo, dep.segKey);
    const orch = await runOrchestrate(dep.getState, {
      members,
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
      // 弹幕打字机上屏（2 字/50ms，与 sms 同节奏）
      const item = { id: `bg_${Date.now()}_${id}`, name: card.name, text: "", typing: true };
      barrageQueue.items.push(item);
      // ★ 语音朗读（2026-12-10）：弹幕来源开关打开时朗读这句
      speakVoice(line, "barrage", { roleId: id });
      for (let i = 0; i < line.length; i += 2) {
        item.text = line.slice(0, i + 2);
        await sleep(50);
      }
      item.text = line;
      item.typing = false;
      window.setTimeout(() => {
        barrageQueue.items = barrageQueue.items.filter((x) => x.id !== item.id);
      }, 6000);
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
