// segSpeech.ts - 弹幕/剧情共用的「编排→逐人发言」链（2026-12-07 剧情.路段.发言.md）
//
// 复用宿主现成 handler：sys_group_chat（编排器，只回名单）/ sys_sms_speak（发言器，回台词），
// 结果都走 state.groupResult 按 reqId 对账（与 sms 群聊同槽位同模式）。
// 铁律：编排器只定名单，台词逐人独立调（同上下文台词雷同曾被否决）。
import { sendTick, groupResultArchive } from "../bridge";
import type { GroupMemberCard } from "../sms/orchestrator";

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * ★ 2026-12-08 推送即通知（主通道）：弹幕/剧情/fresh 三链并发时宿主的 state.groupResult
 * **单槽位**回包互相覆盖——只靠轮询 state，自己的 reqId 常在下一拍就被覆盖掉，
 * 30s 后必然「等待回包超时」链静默死亡（真机触发一轮三链并发实测复现）。
 * App.vue 在 onHostState 推送入口（收到 state 的瞬间）调 notifySegGroupResult 按
 * reqId 精确唤醒等待者，与 sms/orchestrator 的 registerGroupResultWaiter 同款模式。
 */
type SegWaiter = { reqId: string; resolve: (r: any) => void };
const segWaiters: SegWaiter[] = [];
export function notifySegGroupResult(res: any): void {
  const rid = String(res?.reqId || "");
  if (!rid || !segWaiters.length) return;
  const i = segWaiters.findIndex((w) => w.reqId === rid);
  if (i < 0) return;
  const [w] = segWaiters.splice(i, 1);
  w.resolve(res);
}
function dropSegWaiter(reqId: string): void {
  const i = segWaiters.findIndex((w) => w.reqId === reqId);
  if (i >= 0) segWaiters.splice(i, 1);
}

/** 等 state.groupResult 的 reqId 回包（推送即通知为主 + 轮询归档/槽位兜底，30s 超时） */
export function waitForGroupResult(getState: () => any, reqId: string, timeoutMs = 30000): Promise<any> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const done = (v: any) => {
      if (settled) return;
      settled = true;
      dropSegWaiter(reqId);
      window.clearInterval(timer);
      resolve(v);
    };
    // ① 主通道：App 推送入口 notify 即唤醒（不依赖单槽位存活）
    segWaiters.push({ reqId, resolve: done });
    const timer = window.setInterval(() => {
      // ② 兜底一：bridge 推送入口的回包归档
      const archived = groupResultArchive.get(reqId);
      if (archived) { done(archived); return; }
      // ③ 兜底二：槽位仍在（单链独跑时最快路径）
      const gr = getState()?.groupResult;
      if (gr && String(gr.reqId || "") === reqId) { done(gr); return; }
      if (Date.now() - t0 > timeoutMs) {
        done({ ok: false, error: "等待回包超时" });
      }
    }, 200);
  });
}

let seq = 0;
function nextReqId(tag: string): string {
  seq += 1;
  return `${tag}_${Date.now().toString(36)}_${seq}`;
}

export interface OrchestrateOpts {
  members: GroupMemberCard[];
  playerText: string;
  history?: string;
  maxSpeakers?: number;
  /**
   * ★ 2026-12-08：@ 点名名单（编排器保证被点名者排第一发言）。
   *   弹幕链把「在场的友方队友」传进来——名册里野怪/boss 常常比队友多，
   *   AI 自由挑选时队友可能整局都不发言（用户「陈阿姨/赵大川/苏晚晴都弹幕过」验证不通过）。
   *   队友优先也符合叙事：车队成员在路上搭话。
   */
  mentionedRoleIds?: string[];
  /** 设计增参：路段信息 / 当前剧情（进提示词） */
  segmentInfo?: string;
  plotLine?: string;
}

/** 调编排器拿发言名单（失败 ok:false，调用方静默收尾） */
export async function runOrchestrate(getState: () => any, opts: OrchestrateOpts): Promise<{ ok: boolean; speakerIds: string[]; summary?: string }> {
  const reqId = nextReqId("segorch");
  sendTick("sys_group_chat", {
    reqId,
    members: opts.members,
    playerText: opts.playerText,
    history: opts.history || "",
    mentionedRoleIds: opts.mentionedRoleIds || [],
    maxSpeakers: opts.maxSpeakers ?? 3,
    segmentInfo: opts.segmentInfo || "",
    plotLine: opts.plotLine || "",
  });
  const res = await waitForGroupResult(getState, reqId);
  if (!res?.ok) return { ok: false, speakerIds: [] };
  const raw = Array.isArray(res.speakers) ? res.speakers.map((x: any) => String(x)) : [];
  // ★ 2026-12-08 编排器输出归一：LLM 有时把**角色名当 id** 吐回来（真机实测同一编排器
  //   有的回包给 ["npc_1","npc_3"]、有的给 ["苏晚晴","老雷"]）——名字形态在调用方的
  //   members.find(m.id===id) 里全部匹配失败被静默丢弃（表现：某个队友连发、其余队友
  //   永远轮不上）。这里统一映射回 member.id，匹配不到的保留原值。
  const ids = raw.map((x) => {
    const m = opts.members.find((mm) => mm.id === x || mm.name === x);
    return m ? m.id : x;
  });
  return { ok: true, speakerIds: ids, summary: String(res.summary || "") };
}

export interface SpeakOpts {
  roleId: string;
  roleName: string;
  roleCard?: string;
  playerText: string;
  history?: string;
  segmentInfo?: string;
  plotLine?: string;
}

/** 调发言器拿一条台词（失败返回 null，调用方跳过该人继续） */
export async function speakOne(getState: () => any, opts: SpeakOpts): Promise<string | null> {
  const reqId = nextReqId("segspeak");
  sendTick("sys_sms_speak", {
    reqId,
    roleId: opts.roleId,
    roleName: opts.roleName,
    roleCard: opts.roleCard || "",
    playerText: opts.playerText,
    history: opts.history || "",
    segmentInfo: opts.segmentInfo || "",
    plotLine: opts.plotLine || "",
  });
  const res = await waitForGroupResult(getState, reqId);
  if (!res?.ok) return null;
  const text = String(res.text || "").trim();
  return text || null;
}
