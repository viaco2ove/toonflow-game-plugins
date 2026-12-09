// npcStore.ts - 「NPC 面板」数据层（2026-12-12 npc面板.md）
//
// 系统设置 → npc 标签页的三档管理：
//   普通   —— 预制实体形象（common），会话维度存档
//   扩充   —— 扩充实体形象（monster，参考角色形象，可 AI 生成），会话维度存档
//   入侵种 —— AI 现编现生成形象（属路段：路段删除即删除；刷新后该路段仍在）
//
// 归属（设计原文）：
//   扩充/普通：生成的实体形象属于**会话**（pluginData 会话维度，刷新仍在）
//   入侵种：生成的实体形象属于**路段**（按 segKey 存，删段即删）
//
// 数据权威：前端 pluginData（会话维度）。键：
//   convoy_npc_common  —— 普通档（会话）
//   convoy_npc_ex      —— 扩充档（会话）
//   convoy_npc_fresh   —— 入侵种档（会话内按 segKey 分组；段落删除时清掉该组）
import { reactive, ref } from "vue";
import { toonflowJsApi } from "../toonflowJsApi";
import { onHostState, sendTick } from "../bridge";
import { loadSpriteAssetData } from "../assets";

/** 实体类型（设计原文「实体类型：野怪/中立npc/boss」） */
export type NpcKind = "mob" | "neutral" | "boss";
/** 三档分类 */
export type NpcTier = "common" | "ex" | "fresh";
/** 攻击方式（设计原文「近程/远程」） */
export type NpcRange = "melee" | "ranged";

export interface NpcEntry {
  /** 本地唯一 id（会话内自增） */
  id: string;
  tier: NpcTier;
  name: string;
  lv: number;
  desc: string;
  range: NpcRange;
  /** 技能（自由填，可多个） */
  skills: string[];
  /** 武器 */
  weapon: string;
  kind: NpcKind;
  /** 实体形象（png 路径，普通/扩充用预制图；入侵种是 AI 生成后的 asset ref） */
  sprite?: string;
  /** 形象生成状态（入侵种：pending 生成中 / ok 生成成功 / fail 生成失败） */
  spriteState?: "pending" | "ok" | "fail";
  /** 入侵种归属路段（普通/扩充为空） */
  segKey?: string;
  /** 生成时间 */
  at: number;
}

const KEY_COMMON = "convoy_npc_common";
const KEY_EX = "convoy_npc_ex";
const KEY_FRESH = "convoy_npc_fresh";

/** 增删改费用（设计原文：增加 5 金币 / 修改 5 金币） */
export const NPC_COST = { add: 5, edit: 5 } as const;

export const npcRev = ref(0);
export const npcLib = reactive({
  common: [] as NpcEntry[],
  ex: [] as NpcEntry[],
  fresh: [] as NpcEntry[],
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `npce_${Date.now().toString(36)}_${seq}`;
}

async function pdGet<T = any>(key: string): Promise<T | null> {
  try { return ((await toonflowJsApi?.pluginData?.get?.(key)) ?? null) as T | null; } catch { return null; }
}
async function pdSet(key: string, value: any): Promise<void> {
  try { await toonflowJsApi?.pluginData?.set?.(key, value); } catch { /* 存档失败静默：面板不阻断玩法 */ }
}
function bump(): void { npcRev.value += 1; }

/** 落库（三档各存各的 key） */
export function saveNpcTier(tier: NpcTier): void {
  const key = tier === "common" ? KEY_COMMON : tier === "ex" ? KEY_EX : KEY_FRESH;
  void pdSet(key, JSON.parse(JSON.stringify(npcLib[tier])));
}

/** 读库（首次进入面板调一次） */
export async function ensureNpcStore(): Promise<void> {
  const [c, e, f] = await Promise.all([
    pdGet<NpcEntry[]>(KEY_COMMON),
    pdGet<NpcEntry[]>(KEY_EX),
    pdGet<NpcEntry[]>(KEY_FRESH),
  ]);
  npcLib.common = Array.isArray(c) ? c : [];
  npcLib.ex = Array.isArray(e) ? e : [];
  npcLib.fresh = Array.isArray(f) ? f : [];
  bump();
}

/** 新增（普通/扩充：会话维度；入侵种：带 segKey 归属路段） */
export function addNpc(tier: NpcTier, data: Omit<NpcEntry, "id" | "tier" | "at">): NpcEntry {
  const e: NpcEntry = { ...data, id: nextId(), tier, at: Date.now() };
  npcLib[tier] = [...npcLib[tier], e];
  saveNpcTier(tier);
  bump();
  return e;
}

/** 修改（按 id；入侵种按 id 找） */
export function updateNpc(id: string, patch: Partial<NpcEntry>): NpcEntry | null {
  for (const tier of ["common", "ex", "fresh"] as NpcTier[]) {
    const idx = npcLib[tier].findIndex((x) => x.id === id);
    if (idx < 0) continue;
    const merged: NpcEntry = { ...npcLib[tier][idx], ...patch, id, tier };
    npcLib[tier] = npcLib[tier].map((x, i) => (i === idx ? merged : x));
    saveNpcTier(tier);
    bump();
    return merged;
  }
  return null;
}

/** 删除 */
export function removeNpc(id: string): void {
  for (const tier of ["common", "ex", "fresh"] as NpcTier[]) {
    if (!npcLib[tier].some((x) => x.id === id)) continue;
    npcLib[tier] = npcLib[tier].filter((x) => x.id !== id);
    saveNpcTier(tier);
    bump();
    return;
  }
}

/**
 * 路段删除时清掉该路段的入侵种（设计原文「生成的实体形象属于路段，路段删除时删除」）。
 * 路段删除 = 该段的存档被清（convoy_segmap:* / 索引剔除）时调用。
 */
export function dropFreshBySeg(segKey: string): void {
  const before = npcLib.fresh.length;
  npcLib.fresh = npcLib.fresh.filter((x) => x.segKey !== segKey);
  if (npcLib.fresh.length !== before) { saveNpcTier("fresh"); bump(); }
}

/** 取某路段的入侵种 */
export function freshOfSeg(segKey: string): NpcEntry[] {
  return npcLib.fresh.filter((x) => x.segKey === segKey);
}

/** 预制实体形象清单（普通=common / 扩充=monster / boss）——供「选择实体形象」下拉 */
export interface PresetSprite {
  id: string;
  name: string;
  kind: NpcTier;
  sprite: string;
}
let presetsCache: PresetSprite[] | null = null;

/** 读 npc_ex/entities.json（普通/扩充预制形象池） */
export async function loadNpcPresets(): Promise<PresetSprite[]> {
  if (presetsCache) return presetsCache;
  const out: PresetSprite[] = [];
  for (const [file, tier] of [["common", "common"], ["monsters", "ex"], ["boss", "common"]] as const) {
    try {
      const r = await fetch(`/npc_ex/entities.json`);
      const j = await r.json();
      for (const e of (j.entities || []) as any[]) {
        const sprite = String(e.sprite || "");
        if (!sprite) continue;
        // sprite 形如 npc_ex/common/npc_xifu.png → 按目录归档
        const dir = sprite.includes("/monsters/") ? "ex" : sprite.includes("/boss/") ? "boss" : "common";
        if (dir !== "common" && dir !== "ex") continue;
        out.push({ id: String(e.id || sprite), name: String(e.name || e.id || ""), kind: tier, sprite });
      }
      break;   // entities.json 一次读全，目录信息在 sprite 路径里
    } catch { /* 读不到就空池（表单仍可手填） */ }
  }
  presetsCache = out;
  return out;
}

/* ---------- 入侵种/扩充的形象生成（AI） ---------- */

/** 正在生成形象的 NPC 条目 id → reqId */
const spriteWaiters = new Map<string, string>();
let watchOn = false;

/** NPC 条目 id → reqId（反查用） */
const reqToNpc = new Map<string, string>();

/**
 * 发起一次 NPC 形象生成（设计原文：扩充「实体形象参考角色的实体形象，可以ai 生成」；
 * 入侵种「实体形象参考角色的实体形象，可以ai 生成」）。
 * 走宿主 ai_fresh_sprite（target = NPC 条目 id，宿主不校验其是否场上实体），
 * 回包 state.convoyFreshSprite 带 target/ref → 抠透明后写回条目。
 */
export function requestNpcSprite(npcId: string, prompt: string): void {
  const rid = `npcsp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  spriteWaiters.set(rid, npcId);
  reqToNpc.set(npcId, rid);
  updateNpc(npcId, { spriteState: "pending" });
  try {
    sendTick("ai_fresh_sprite", { reqId: rid, target: npcId, prompt });
  } catch (e) {
    spriteWaiters.delete(rid);
    updateNpc(npcId, { spriteState: "fail" });
  }
}

/** 回包消费：state.convoyFreshSprite（与 freshStore 的通道同一个，reqId 区分） */
export function watchNpcSprite(): void {
  if (watchOn) return;
  watchOn = true;
  onHostState(({ state }) => {
    const sp = (state as any)?.convoyFreshSprite;
    if (!sp || typeof sp !== "object") return;
    const rid = String(sp.reqId || "");
    const npcId = spriteWaiters.get(rid);
    if (!npcId) return;                    // 不是 NPC 面板发起的（是入侵种 spawn 的）→ 交给 freshStore
    spriteWaiters.delete(rid);
    reqToNpc.delete(npcId);
    if (sp.status !== "done" || !sp.ref) {
      updateNpc(npcId, { spriteState: "fail" });
      return;
    }
    void (async () => {
      try {
        const raw = await loadSpriteAssetData(String(sp.ref).slice("asset:".length));
        const dataUrl = String(raw || "");
        if (!dataUrl.startsWith("data:")) throw new Error("资产数据非 dataURL");
        updateNpc(npcId, { sprite: dataUrl, spriteState: "ok" });
      } catch (e: any) {
        updateNpc(npcId, { spriteState: "fail" });
      }
    })();
  });
}

/**
 * ★ 面板创建的 NPC 注入路段拼装池（2026-12-12 npc面板.md）：
 *   「已生成」的 NPC 要能真的出现在路上 —— 走 convoy_init 的 archetypes / npcArchetypes
 *   （拼装器 assemble 直接消费这两个池：archetypes→扩充野怪，npcArchetypes→扩充路边NPC）。
 *   普通档 → 中立 NPC 池；扩充档 → 野怪池（kind=boss 时进 boss 池）。
 *   入侵种不注入池（它按段 AI 现生成，见 freshStore）。
 */
export function npcPanelInject(): Record<string, any> {
  const arch: any[] = [];
  const npcArch: any[] = [];
  const bossArch: any[] = [];
  for (const e of npcLib.common) {
    // 普通档 → 路边中立 NPC
    npcArch.push({
      id: e.id, name: e.name, lv: e.lv, desc: e.desc,
      attitude: e.kind === "neutral" ? "neutral" : "hostile",
      sprite: e.sprite, weapon: e.weapon, skills: e.skills,
      hp: 30 + e.lv * 10, atk: 3 + e.lv * 2, def: 1 + Math.round(e.lv * 0.8),
      color: "#8fa2b5",
    });
  }
  for (const e of npcLib.ex) {
    const base = {
      id: e.id, name: e.name, lv: e.lv, desc: e.desc,
      sprite: e.sprite, weapon: e.weapon, skills: e.skills,
      hp: 26 + e.lv * 12, atk: 5 + e.lv * 3, def: 1 + Math.round(e.lv * 1.2),
      color: "#7a5a30",
    };
    if (e.kind === "boss") bossArch.push({ ...base, is_boss: true, bounty: { exp: 120 + e.lv * 8, money: 90 + e.lv * 6 } });
    else if (e.kind === "neutral") npcArch.push({ ...base, attitude: "neutral" });
    else arch.push({ ...base, attitude: "hostile" });
  }
  return {
    archetypes: arch.length ? arch : undefined,
    npcArchetypes: npcArch.length ? npcArch : undefined,
    bossArchetypes: bossArch.length ? bossArch : undefined,
  };
}
