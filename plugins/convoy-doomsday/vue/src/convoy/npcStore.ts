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
import { loadSpriteAssetData, invalidateSpriteAssetCache, bumpSpriteAssetRev } from "../assets";
import { keyOutMagenta, keyOutSolidBg } from "./freshStore";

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
  /** 本次形象生成的 reqId（reload 后据此恢复轮询 pluginData 回包） */
  spriteReqId?: string;
  /** 生成失败原因（fail 时给用户看） */
  spriteError?: string;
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
  // ★ 2026-12-12：reload 后 spriteWaiters（内存）丢失 → pending 条目永远卡「生成中」。
  //   有 spriteReqId 的新条目：恢复监听并重启轮询（pluginData 回包兜底）；150s 仍 pending 判超时失败。
  //   无 spriteReqId 的旧条目（旧代码产物）：无从取回包 → 直接判 fail 给「重新生成形象」入口。
  let revived = false;
  for (const ent of npcLib.fresh) {
    if (ent.spriteState !== "pending") continue;
    if (ent.spriteReqId && !spriteWaiters.has(ent.spriteReqId)) {
      spriteWaiters.set(ent.spriteReqId, ent.id);
      reqToNpc.set(ent.id, ent.spriteReqId);
      revived = true;
      window.setTimeout(() => {
        const cur = npcLib.fresh.find((x) => x.id === ent.id);
        if (cur && cur.spriteState === "pending") {
          updateNpc(ent.id, { spriteState: "fail", spriteError: "形象生成超时（150s 无回包）" });
        }
      }, 150000);
    } else if (!ent.spriteReqId) {
      updateNpc(ent.id, { spriteState: "fail", spriteError: "上次生成中断（页面刷新），请点「重新生成形象」" });
    }
  }
  if (revived) pollNpcSpriteStatus();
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
    // ★ 2026-12-12 修「点 AI 生成没有任何反馈」：**原地更新**，不要 map() 替换数组项。
    //   旧实现返回新对象 → 面板（openSpritePick 持有的条目引用）指向的旧对象永远收不到
    //   spriteState=pending → 按钮不变、预览不 busy → 点了像没反应。
    const cur = npcLib[tier][idx];
    Object.assign(cur, patch, { id, tier });
    saveNpcTier(tier);
    bump();
    return cur;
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

/** 本故事实体名册（供 AI 委托生成用）——目标名必须取自这里，否则模型会瞎编
 *  （2026-12-12 实测：模型编出「灰雾鼠/黑雾残响/失败败草」这类名册外目标）。
 *  · npcs     = 路边 NPC（npc_ex kind=common）
 *  · monsters = 野怪（kind=monster）
 *  · bosses   = BOSS（kind=boss）
 *  · roles    = 宿主故事角色（events/任务事件/story-roles.json，可选） */
export interface EntityRoster {
  npcs: string[];
  monsters: string[];
  bosses: string[];
  roles: string[];
}
let rosterCache: EntityRoster | null = null;

export async function loadEntityRoster(): Promise<EntityRoster> {
  if (rosterCache) return rosterCache;
  const out: EntityRoster = { npcs: [], monsters: [], bosses: [], roles: [] };
  try {
    const r = await fetch("/npc_ex/entities.json");
    const j = await r.json();
    for (const e of (j.entities || []) as any[]) {
      const nm = String(e.name || "").trim();
      if (!nm) continue;
      const kind = String(e.kind || "").toLowerCase();
      if (kind === "monster") out.monsters.push(nm);
      else if (kind === "boss") out.bosses.push(nm);
      else out.npcs.push(nm);
    }
  } catch { /* 读不到就空名册（AI 仍能生成，只是目标名可能自造） */ }
  try {
    const r2 = await fetch("/events/任务事件/story-roles.json");
    const j2 = await r2.json();
    out.roles = (j2.roles || []).map((x: any) => String(x || "").trim()).filter(Boolean);
  } catch { /* 没有故事角色名册就算了 */ }
  rosterCache = out;
  return out;
}

/** 读 npc_ex/entities.json（普通/扩充预制形象池） */
export async function loadNpcPresets(): Promise<PresetSprite[]> {
  if (presetsCache) return presetsCache;
  const out: PresetSprite[] = [];
  try {
    const r = await fetch(`/npc_ex/entities.json`);
    const j = await r.json();
    for (const e of (j.entities || []) as any[]) {
      const sprite = String(e.sprite || "");
      if (!sprite) continue;
      // sprite 形如 npc_ex/common/npc_xifu.png → 按目录归档。
      // ★ 2026-12-12 修「扩充下拉永远是空的」：旧实现 for 循环首轮就 break，
      //   所有条目都带首轮的 tier="common" → monsters 池全被归进普通档，
      //   扩充页签 presetOptions（kind==="ex"）恒空 →「扩充的一直都是没用上」。
      //   现按 sprite 目录归类：common→普通档；monsters/boss→扩充档（实体类型在表单里自选）。
      const kind: NpcTier = sprite.includes("/monsters/") || sprite.includes("/boss/") ? "ex" : "common";
      out.push({ id: String(e.id || sprite), name: String(e.name || e.id || ""), kind, sprite });
    }
  } catch { /* 读不到就空池（表单仍可手填） */ }
  presetsCache = out;
  return out;
}

/* ---------- 入侵种/扩充的形象生成（AI） ---------- */

/** 正在生成形象的 NPC 条目 id → reqId */
const spriteWaiters = new Map<string, string>();
let watchOn = false;

/** NPC 条目 id → reqId（反查用） */
const reqToNpc = new Map<string, string>();
/** reqId → 发起时刻（超时兜底：宿主不回包就一直卡「生成中」，按钮永久禁用） */
const spriteStartedAt = new Map<string, number>();
/** 生成超时（毫秒）：宿主 AI 通道不可用时不会有回包，前端到点判失败并解锁按钮 */
const SPRITE_GEN_TIMEOUT_MS = 120000;

/**
 * 发起一次 NPC 形象生成（设计原文：扩充「实体形象参考角色的实体形象，可以ai 生成」；
 * 入侵种「实体形象参考角色的实体形象，可以ai 生成」）。
 * 走宿主 ai_fresh_sprite（target = NPC 条目 id，宿主不校验其是否场上实体），
 * 回包 state.convoyFreshSprite 带 target/ref → 抠透明后写回条目。
 */
export function requestNpcSprite(npcId: string, prompt: string, refs?: string[], opts?: { programmatic?: boolean }): void {
  const rid = `npcsp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  spriteWaiters.set(rid, npcId);
  reqToNpc.set(npcId, rid);
  spriteStartedAt.set(rid, Date.now());
  updateNpc(npcId, { spriteState: "pending", spriteReqId: rid, spriteError: undefined });
  try {
    sendTick("ai_fresh_sprite", { reqId: rid, target: npcId, prompt, refs: (refs || []).slice(0, 3), programmatic: opts?.programmatic === true });
  } catch (e) {
    spriteWaiters.delete(rid);
    updateNpc(npcId, { spriteState: "fail", spriteError: "发送失败（宿主通道异常）" });
    return;
  }
  pollNpcSpriteStatus();
}

/** 默认提示词（程序拼装，设计原文示例口径；面板里可改） */
export function defaultSpritePrompt(e: { name?: string; desc?: string; kind?: NpcKind } | null | undefined): string {
  const kindTxt = e?.kind === "boss" ? "头目" : e?.kind === "neutral" ? "中立人物" : "敌意活物";
  return `末世废土风格${kindTxt}「${e?.name || "无名存在"}」：${e?.desc || "残破的幸存者"}。2.5D 俯视角像素风单实体全身像。面部朝向向左。`;
}

/** 会话内「已生成的实体形象图」列表（普通/扩充/入侵种三档库里所有有形象的条目）——
 *  npc面板.md「实体形象面板 → 参考图候选」与「预选」页签用。 */
export function allGeneratedSprites(): Array<{ id: string; name: string; tier: NpcTier; sprite: string }> {
  const out: Array<{ id: string; name: string; tier: NpcTier; sprite: string }> = [];
  for (const tier of ["common", "ex", "fresh"] as NpcTier[]) {
    for (const e of npcLib[tier]) {
      if (e.sprite) out.push({ id: e.id, name: e.name, tier, sprite: e.sprite });
    }
  }
  return out;
}

/** 「我的生成」：会话内 AI 生成过的形象图（sprite 是 dataURL 即 AI 抠透明产物；预制是路径） */
export function myGeneratedSprites(): Array<{ id: string; name: string; tier: NpcTier; sprite: string }> {
  return allGeneratedSprites().filter((x) => x.sprite.startsWith("data:"));
}

/** 图里是否含品红底（检测用，避免对已透明图重复覆盖资产） */
async function hasMagenta(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth || 1;
        c.height = im.naturalHeight || 1;
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(false);
        ctx.drawImage(im, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height).data;
        let cnt = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (r > 150 && b > 150 && g < 130 && Math.abs(r - b) < 90) cnt++;
        }
        resolve(cnt > Math.max(30, (px.length / 4) * 0.002));
      } catch { resolve(false); }
    };
    im.onerror = () => resolve(false);
    im.src = dataUrl;
  });
}

/** ★ 存量修复：图库里**实体用途**的形象若是品红底 → 抠透明并覆盖同名资产。
 *  （新生成的已由 applySpriteResult 抠好；这条修历史遗留——用户面板上看到的粉红底巫妖图）
 *  返回被修复的条目 id 列表（调用方据此清掉图片缓存）。 */
export async function repairGalleryMagenta(entries: any[]): Promise<string[]> {
  const fixed: string[] = [];
  // ① NPC 三档库里已生成的形象（dataURL 直接存库）——用户看到的入侵种「巫妖」粉红底就是它
  for (const tier of ["common", "ex", "fresh"] as NpcTier[]) {
    for (const e of npcLib[tier].slice()) {
      const raw0 = String(e.sprite || "");
      if (!raw0.startsWith("data:")) continue;
      try {
        if (!(await hasMagenta(raw0))) continue;
        const cut = await keyOutSolidBg(raw0);
        if (cut.startsWith("data:") && cut !== raw0) {
          updateNpc(e.id, { sprite: cut });   // updateNpc 会落库
          fixed.push(e.id);
        }
      } catch { /* 单条失败不阻断 */ }
    }
  }
  // ② 共享图库里的实体形象（asset: 引用）——覆盖同名资产，所有引用处一起透明
  for (const g of (Array.isArray(entries) ? entries : [])) {
    const src = String(g?.source || "");
    if (src !== "npc_ai" && src !== "npc_program") continue;   // 只修实体用途（角色形象不抠）
    const ref = String(g?.image || "");
    if (!ref.startsWith("asset:")) continue;
    const aid = ref.slice("asset:".length);
    try {
      const raw = await loadSpriteAssetData(aid);
      const dataUrl = String(raw || "");
      if (!dataUrl.startsWith("data:")) continue;
      if (!(await hasMagenta(dataUrl))) continue;
      const cut = await keyOutSolidBg(dataUrl);
      if (!cut.startsWith("data:")) continue;
      await pdSet(`sprite_asset:${aid}`, { dataUrl: cut, source: "npc_cut", createdAt: Date.now() });
      invalidateSpriteAssetCache(aid);   // 本地缓存作废，否则缩略图仍是旧品红底
      fixed.push(aid);
    } catch { /* 单张失败不阻断其余 */ }
  }
  return fixed;
}

/** ★ 副本形象抠图（2026-12-27 用户要求「抠图模式下拉」配套）：AI 生成 done 后对图库新条目抠图。
 *  副本面板此前没有任何抠图触发器（repairGalleryMagenta 只有 NPC 面板调），
 *  选「纯色键抠图」时宿主不抠图，落库的是品红底原图 → 图库/预览全是粉红背景。
 *  做法（照 vehicleStore.cutVehicleSpriteMagenta 先例）：
 *  asset: 引用 → 拉原图（done 回包与资产落库有竞态，重试 3 次×400ms）→
 *  hasMagenta 内容门控（已透明/无品红直接跳过，重复触发幂等）→
 *  keyOutMagenta(raw, true) 保分辨率色键（不用 keyOutCornerColor——它写死 128px 压缩会损画质）→
 *  覆盖同名资产 sprite_asset:<id> + invalidateSpriteAssetCache，图库条目与已绑定实体全部引用处一起透明。
 *  ★ 2026-12-27 链路改造（真因定位）：
 *    前端**读**后端写的 sprite 资产要走宿主 pluginData 代理（postMessage tf_plugin_data），
 *    在 dev-host 桩下不回执/超时（实测 9~15s 超时、读不到）→ 「前端自己拉原图再抠」不可靠。
 *    现在改为**后端把原图随 tick 的 response 回传**（该通道每拍必达）→ 前端色键 →
 *    再用 sendTick("sys_sprite_asset_replace") 把抠好的图回传，后端 putSpriteAsset 覆盖同名资产。
 *    本函数只做**纯图像处理**（不碰网络）：有品红 → 抠透明并保分辨率；无品红 → 返回空串。
 *  返回：抠好的 dataURL；没得抠（无品红/失败）→ ""。 */
export async function cutMagentaDataUrl(raw: string): Promise<string> {
  const dataUrl = String(raw || "");
  if (!dataUrl.startsWith("data:")) return "";
  if (!(await hasMagenta(dataUrl))) return "";   // 内容门控：宿主已抠干净/无品红 → 不动
  const cut = await keyOutMagenta(dataUrl, true);
  if (!cut.startsWith("data:") || cut === dataUrl) return "";
  return cut;
}

/** 回包统一处理（state 镜像与 pluginData 轮询共用）：done → 拉资产写回条目；failed → 记原因 */
function applySpriteResult(npcId: string, sp: any): void {
  if (sp.status !== "done" || !sp.ref) {
    updateNpc(npcId, { spriteState: "fail", spriteError: String(sp.error || sp.status || "形象生成失败") });
    return;
  }
  void (async () => {
    try {
      const aid = String(sp.ref).slice("asset:".length);
      const raw = await loadSpriteAssetData(aid);
      const dataUrl = String(raw || "");
      if (!dataUrl.startsWith("data:")) throw new Error("资产数据非 dataURL");
      // ★ 2026-12-12 修「生成的实体形象没有抠图，有粉红色背景」：
      //   ai_fresh_sprite 的产物是**品红底**图（品红底是为了前端抠），此前这条路径直接写回原图
      //   → 预览/实体全是粉红底（freshStore 那条链有抠图，NPC 面板这条漏了）。
      //   抠完顺便**覆盖同名资产**（sprite_asset:<id>），图库条目与已绑定实体的引用不用改，
      //   全部引用处一起变透明。
      const cut = await keyOutSolidBg(dataUrl);
      const finalUrl = cut.startsWith("data:") ? cut : dataUrl;
      try {
        await pdSet(`sprite_asset:${aid}`, { dataUrl: finalUrl, source: "npc_cut", createdAt: Date.now() });
        invalidateSpriteAssetCache(aid);   // 本地缓存作废，否则预览仍是旧品红底
      } catch { /* 资产覆盖失败不阻断：本地条目仍用抠后图 */ }
      updateNpc(npcId, { sprite: finalUrl, spriteState: "ok", spriteError: undefined });
    } catch (e: any) {
      updateNpc(npcId, { spriteState: "fail", spriteError: String(e?.message || e) });
    }
  })();
}

/** 回包消费：state.convoyFreshSprite（与 freshStore 的通道同一个，reqId 区分） */
export function watchNpcSprite(): void {
  if (watchOn) return;
  watchOn = true;
  onHostState(({ state }) => {
    const sp = (state as any)?.convoyFreshSprite;
    if (!sp || typeof sp !== "object") return;
    // ★ 2026-12-12 修「一创建就生成失败」：宿主是 fire-and-forget，前端在发起后第一拍
    //   只能收到 **pending 快照**（回包 done/failed 推不出去）——旧实现把非 done 一律
    //   判失败 → 一创建就「生成失败」。现在 pending 直接跳过（等 pluginData 轮询的回包）。
    const status = String(sp.status || "");
    if (status !== "done" && status !== "failed") return;
    const rid = String(sp.reqId || "");
    const npcId = spriteWaiters.get(rid);
    if (!npcId) return;                    // 不是 NPC 面板发起的（是入侵种 spawn 的）→ 交给 freshStore
    spriteWaiters.delete(rid);
    reqToNpc.delete(npcId);
    applySpriteResult(npcId, sp);
  });
}

/**
 * ★ 2026-12-12：pluginData 轮询 ai_fresh_sprite 回包（convoy_fresh_sprite_status:<reqId>）。
 *   宿主回包推不进 state（fire-and-forget），pluginData 是前后端共用的持久存储。
 */
const spritePollTimer = { id: 0 as number };
function pollNpcSpriteStatus(): void {
  if (spritePollTimer.id) return;
  const tick = async () => {
    spritePollTimer.id = 0;
    try {
      const pd = toonflowJsApi?.pluginData;
      if (pd?.get) {
        for (const [rid, npcId] of Array.from(spriteWaiters.entries())) {
          // ★ 超时兜底：宿主没回包（AI 通道不可用/请求丢失）→ 到点判失败并解锁按钮，
          //   否则条目永远「生成中」，AI 生成按钮永久禁用（用户报「点击没有任何反馈」）
          const t0 = spriteStartedAt.get(rid) || 0;
          if (t0 && Date.now() - t0 > SPRITE_GEN_TIMEOUT_MS) {
            spriteWaiters.delete(rid);
            reqToNpc.delete(npcId);
            spriteStartedAt.delete(rid);
            updateNpc(npcId, {
              spriteState: "fail",
              spriteError: `生成超时（${Math.round(SPRITE_GEN_TIMEOUT_MS / 1000)} 秒没有回包，宿主 AI 通道可能不可用）`,
            });
            continue;
          }
          const st: any = await pd.get(`convoy_fresh_sprite_status:${rid}`);
          if (!st || typeof st !== "object") continue;
          const stt = String(st.status || "");
          if (stt !== "done" && stt !== "failed") continue;
          spriteWaiters.delete(rid);
          reqToNpc.delete(npcId);
          spriteStartedAt.delete(rid);
          applySpriteResult(npcId, st);
        }
      }
    } catch { /* 轮询失败不影响生成流 */ }
    if (spriteWaiters.size > 0) {
      spritePollTimer.id = window.setTimeout(() => { void tick(); }, 2000);
    }
  };
  spritePollTimer.id = window.setTimeout(() => { void tick(); }, 1500);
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
    const base = {
      id: e.id, name: e.name, lv: e.lv, desc: e.desc,
      // ★ 2026-12-12：攻击方式随实体注入——否则拼装出的远程怪被当近战贴脸
      isRanged: e.range === "ranged", range: e.range,
      sprite: e.sprite, weapon: e.weapon, skills: e.skills,
      hp: 30 + e.lv * 10, atk: 3 + e.lv * 2, def: 1 + Math.round(e.lv * 0.8),
      color: "#8fa2b5",
    };
    // ★ 2026-12-12：按实体类型分流——旧实现把普通档的「野怪/boss」也塞进
    //   npcArchetypes（路边 NPC 池），拼装后宿主当 NPC 处理，和面板召唤的
    //   可见实体不是同一套 AI（出现「站着不打 / 隔空挨打」）。
    if (e.kind === "boss") {
      bossArch.push({ ...base, is_boss: true, bounty: { exp: 120 + e.lv * 8, money: 90 + e.lv * 6 } });
    } else if (e.kind === "neutral") {
      npcArch.push({ ...base, attitude: "neutral" });
    } else {
      arch.push({ ...base, attitude: "hostile" });
    }
  }
  for (const e of npcLib.ex) {
    const base = {
      id: e.id, name: e.name, lv: e.lv, desc: e.desc,
      // ★ 2026-12-12：攻击方式随实体注入（远程怪 4m 出手，不贴脸）
      isRanged: e.range === "ranged", range: e.range,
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
