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
  // 队友（ally 实体）
  // ★ 2026-12-08 修正：原实现要求 `partyIds.includes(e.id)`，但宿主**开局默认不组队**
  //   （entry.ts: `if (!Array.isArray(s.partyIds)) s.partyIds = []`，只有角色卡勾选
  //   「组队跟随」才 add）→ 选为友方的故事角色（苏晚晴/陈阿姨/赵大川…）永远不在名册，
  //   于是他们在路段上永远不会弹幕/剧情发言。名册语义是「车队成员」= 友方实体，
  //   因此 ally 实体一律入册（partyIds 只用于「是否跟随」，与发言权无关）。
  // ★ 2026-12-08 二修：宿主 spawnRoleEntity 用随机 id 且**进段重复 spawn 不去重**，
  //   反复触发进段后 state.entities 里同名队友可堆出几百个（实测 5 名队友 ×60=300 个实体）
  //   → 按 id 去重挡不住（id 各不相同），名册膨胀成几百张卡 → 编排 LLM 请求爆炸/超时
  //   → 弹幕链整轮静默失败。同名的队友只入册一次（按 name 去重）。
  const allyNames = new Set<string>();
  for (const e of ents) {
    if (e?.side === "ally" && e.alive !== false) {
      const nm = String(e.name || e.id);
      if (allyNames.has(nm)) continue;
      allyNames.add(nm);
      push(String(e.id), nm, String((e as any).desc || (e as any).description || "车队队友。"), Number(e.level || 1));
    }
  }
  // 野怪（具名，最多 3）/ boss / 中立 NPC（最多 3）
  let mobN = 0, npcN = 0;
  for (const e of ents) {
    if (e?.alive === false) continue;
    if (e.side === "enemy") {
      // ★ 2026-12-08 敌对故事角色（选人界面选为敌对的 npc_* 实体）不是野怪：
      //   不占野怪名额、不进「野怪」名册（它们的角色卡已在 npcCards 全量入册）。
      //   否则 mobN=3 被它们吃光，真野怪（巨狼/毒蛇/哥布林斥候…）整段进不了
      //   名册与 @ 候选（实测候选列表一只野怪都没有的根因）。
      if (String(e.id).startsWith("npc_")) continue;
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

/** ★ 完整名册（2026-12-10 用户要求「剧情聊天框要有宿主的故事角色」）：
 *  ① npcCards 全量角色卡（宿主 ensureNpcCards 维护——选人角色/已召唤/已上场的宿主故事角色，
 *     含玩家卡：编排器需要知道玩家在场）优先；② 场上野怪/boss/中立 NPC（buildSegCast）追加。
 *  编排名册与 @ 候选共用同一来源——被 @ 的故事角色才能进发言名单（speakAsCharacter 按
 *  角色卡发言，不需要实体在场，与 sms 群聊同款）。 */
export function buildFullCast(state: any, userCard: Record<string, any>): GroupMemberCard[] {
  const cards: GroupMemberCard[] = [];
  const seen = new Set<string>();
  const push = (id: string, name: string, description = "", level = 1, personality = "") => {
    const k1 = String(id), k2 = String(name || id);
    if (!k1 || seen.has(k1) || seen.has(k2)) return;
    seen.add(k1);
    seen.add(k2);
    cards.push({ id: k1, name: k2, description: String(description || "").slice(0, 200), level: Number(level) || 1, personality: String(personality || "").slice(0, 120) });
  };
  // ① 宿主故事角色卡（npcCards 全量）
  const npcCards: any[] = Array.isArray(state?.npcCards) ? state.npcCards : [];
  for (const c of npcCards) {
    if (!c || !c.id) continue;
    const pj: any = c.parameterCardJson || {};
    const desc = String(c.description || pj.personality || pj.background || (c.enemy ? "敌对角色。" : "故事角色。"));
    push(String(c.id), String(c.name || c.id), desc, Number(c.level || 1), String(pj.personality || ""));
  }
  // ② 场上野怪/boss/中立 NPC
  for (const m of buildSegCast(state, userCard)) {
    push(String(m.id), String(m.name || m.id), String(m.description || ""), Number(m.level || 1), String(m.personality || ""));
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
