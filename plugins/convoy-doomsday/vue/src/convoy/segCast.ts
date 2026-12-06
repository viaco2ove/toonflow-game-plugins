// segCast.ts - 弹幕/剧情链的名册与路段信息（2026-12-07 剧情.路段.发言.md）
//
// 名册（设计原文）：角色列表增加野怪（具体名称，最多 3 个）、boss、中立 NPC（最多 3 个）也可以发言。
// 队友/用户/NPC 走 sms/orchestrator 的 buildMemberCard 同款挖卡；野怪/boss 用场上实体组卡。
import type { GroupMemberCard } from "../sms/orchestrator";

export interface SegLogEntry {
  seg: string;
  roleId: string;
  name: string;
  text: string;
  at: number;
  /** narration = 剧情旁白；player = 玩家继续聊天 */
  kind?: "speak" | "narration" | "player";
}

/** 场上实体名册：用户+队友+野怪(≤3)+boss+中立NPC(≤3) */
export function buildSegCast(state: any, userCard: Record<string, any>): GroupMemberCard[] {
  const ents: any[] = Array.isArray(state?.entities) ? state.entities : [];
  const cards: GroupMemberCard[] = [];
  const push = (id: string, name: string, description: string, level: number, personality = "") => {
    if (!id || cards.some((c) => c.id === id)) return;
    cards.push({ id, name, description: description.slice(0, 200), level, personality: personality.slice(0, 120) });
  };
  // 用户
  push("player", String(userCard?.name || "你"), String(userCard?.description || "车队驾驶员，玩家本人。"), Number(userCard?.level || 1));
  // 队友（party 内的 ally 实体）
  const partyIds: any[] = Array.isArray(state?.partyIds) ? state.partyIds : [];
  for (const e of ents) {
    if (e?.side === "ally" && e.alive !== false && partyIds.includes(e.id)) {
      push(String(e.id), String(e.name || e.id), String((e as any).desc || (e as any).description || "车队队友。"), Number(e.level || 1));
    }
  }
  // 野怪（具名，最多 3）/ boss / 中立 NPC（最多 3）
  let mobN = 0, npcN = 0;
  for (const e of ents) {
    if (e?.alive === false) continue;
    if (e.side === "enemy") {
      const isBoss = (e as any).is_boss === true || (e as any).bossScale > 1;
      if (!isBoss && mobN >= 3) continue;
      if (isBoss) push(String(e.id), `☠ ${String(e.name || "boss")}`, `boss 级存在，Lv.${Number(e.level || 1)}。`, Number(e.level || 1));
      else { mobN++; push(String(e.id), String(e.name || "野怪"), `路段上的野怪，Lv.${Number(e.level || 1)}，对车队怀有敌意。`, Number(e.level || 1)); }
    } else if (e.side === "neutral" && !(e as any).trainingDummy) {
      if (npcN >= 3) continue;
      npcN++;
      push(String(e.id), String(e.name || "路人"), String((e as any).description || "路段上遇到的中立 NPC。"), Number(e.level || 1));
    }
  }
  return cards;
}

/** 发言器人设卡文本（同 sms/orchestrator buildRoleCardText 口径：npcCards→entities→roles 挖卡） */
export function roleCardText(state: any, roleId: string): string {
  const npc = (state?.npcCards || []).find((c: any) => String(c?.id) === roleId);
  const ent = (state?.entities || []).find((e: any) => String(e?.id) === roleId);
  const role = (state?.roles || []).find((r: any) => String(r?.id) === roleId);
  const src = npc || ent || role;
  if (!src) return "";
  const parts: string[] = [];
  const desc = String(src.description || src.desc || src.dialog || "");
  if (desc) parts.push(`简介：${desc.slice(0, 600)}`);
  const pj = src.parameterCardJson || {};
  const persona = String(pj.personality || pj.persona || src.personality || "");
  if (persona) parts.push(`性格：${persona.slice(0, 400)}`);
  const bg = String(pj.background || pj.intro || "");
  if (bg) parts.push(`背景：${bg.slice(0, 400)}`);
  const lv = Number(src.level || 0);
  if (lv > 0) parts.push(`等级：${lv}`);
  return parts.join("\n");
}

/** 路段信息文本（弹幕/剧情提示词的「路段信息」增参） */
export function segmentInfoText(meta: any, roadInfo: any, segKey: string): string {
  const m = meta || {};
  const ri = roadInfo || {};
  return [
    `路段#${segKey}`,
    `类型：${m.type || "—"}`,
    `天气/时段：${m.weather || "—"}·${m.time || "—"}`,
    `风险：${m.risk === "danger" ? "危险段" : m.risk === "safe" ? "安全段" : m.risk || "—"}`,
    `叙述：${ri.narration || m.narration || "—"}`,
    ri.mood ? `氛围：${ri.mood}` : "",
    ri.hints ? `重要提示：${ri.hints}` : "",
  ].filter(Boolean).join("｜");
}

/** 「谁在什么路段说了什么」多行历史（发言器 20 条增参） */
export function formatHistory(log: SegLogEntry[], n = 20): string {
  return (Array.isArray(log) ? log : [])
    .slice(-n)
    .map((e) => `- [路段#${e.seg}] ${e.kind === "narration" ? "旁白" : e.kind === "player" ? "玩家" : e.name}：${e.text}`)
    .join("\n");
}

/** 名册摘要（剧情旁白的「在场角色与存在」增参） */
export function castSummary(cards: GroupMemberCard[]): string {
  return cards.map((c) => `${c.name}(Lv.${c.level || 1})`).join("、");
}
