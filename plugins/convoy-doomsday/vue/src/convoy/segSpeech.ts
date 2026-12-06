// segSpeech.ts - 弹幕/剧情共用的「编排→逐人发言」链（2026-12-07 剧情.路段.发言.md）
//
// 复用宿主现成 handler：sys_group_chat（编排器，只回名单）/ sys_sms_speak（发言器，回台词），
// 结果都走 state.groupResult 按 reqId 对账（与 sms 群聊同槽位同模式）。
// 铁律：编排器只定名单，台词逐人独立调（同上下文台词雷同曾被否决）。
import { sendTick } from "../bridge";
import type { GroupMemberCard } from "../sms/orchestrator";

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 等 state.groupResult 的 reqId 回包（轮询式，30s 兜底超时） */
export function waitForGroupResult(getState: () => any, reqId: string, timeoutMs = 30000): Promise<any> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const timer = window.setInterval(() => {
      const gr = getState()?.groupResult;
      if (gr && String(gr.reqId || "") === reqId) {
        window.clearInterval(timer);
        resolve(gr);
        return;
      }
      if (Date.now() - t0 > timeoutMs) {
        window.clearInterval(timer);
        resolve({ ok: false, error: "等待回包超时" });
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
    mentionedRoleIds: [],
    maxSpeakers: opts.maxSpeakers ?? 3,
    segmentInfo: opts.segmentInfo || "",
    plotLine: opts.plotLine || "",
  });
  const res = await waitForGroupResult(getState, reqId);
  if (!res?.ok) return { ok: false, speakerIds: [] };
  const ids = Array.isArray(res.speakers) ? res.speakers.map((x: any) => String(x)) : [];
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
