<script setup lang="ts">
/**
 * ★ NPC 面板（2026-12-12 npc面板.md）
 *   系统设置 → npc → 三个子标签页：普通 / 扩充 / 入侵种。
 *   每档：①「增加 npc（花费 5 金币）」表单（形象/名称/等级/描述/近程远程/技能/武器/实体类型）
 *        ②「已生成」列表（形象/名称/等级/实体类型 +【修改】5 金币）
 *   差异：普通用预制形象；扩充可 AI 生成（会话维度）；入侵种形象由 AI 生成（属路段）。
 */
import { computed, ref, watch, onMounted, onBeforeUnmount } from "vue";
import { resolveAssetPath, loadSpriteAssetData } from "../assets";
import { sendTick } from "../bridge";
import {
  NPC_COST, addNpc, allGeneratedSprites, defaultSpritePrompt, loadEntityRoster, loadNpcPresets, myGeneratedSprites, repairGalleryMagenta,
  npcLib, npcRev, removeNpc, requestNpcSprite, updateNpc,
  type EntityRoster, type NpcEntry, type NpcKind, type NpcRange, type NpcTier,
} from "../convoy/npcStore";

const props = defineProps<{
  /** 当前路段 key（入侵种归属路段用） */
  segKey?: string;
  /** ★ 扣金币（App 注入；返回 true=支付成功）。★ 不能用 emit 传返回值——Vue 的
   *   emit() 不返回监听器结果，`await emit('pay')` 永远是 undefined → 面板会静默放弃。 */
  payGold?: (cost: number) => Promise<boolean>;
  /** ★ 保存成功后回调（App 注入：入侵种立即落地当前段）。同扣费原因用 prop 不用 emit。 */
  afterSave?: (entry: NpcEntry) => void;
  /** ★ 召唤到地图（App 注入：入侵种实体拉到玩家身边，设计原文「生成到地图」） */
  summon?: (entry: NpcEntry) => void;
  /** ★ 会话共享图库（= s.spriteGallery，与角色侧 AppearanceModal「我的生成」同源，拆解开放问题 1 裁决：共享） */
  spriteGallery?: any[];
}>();

const emit = defineEmits<{
  (e: "gen-sprite", entry: NpcEntry): void;
  (e: "del", id: string): void;
}>();

const tier = ref<NpcTier>("common");
const presets = ref<Array<{ id: string; name: string; kind: NpcTier; sprite: string }>>([]);

void loadNpcPresets().then((p) => { presets.value = p; });

/** 当前档的已生成列表 */
const rows = computed(() => npcLib[tier.value]);

const TIER_TEXT: Record<NpcTier, string> = { common: "普通", ex: "扩充", fresh: "入侵种" };
const KIND_TEXT: Record<NpcKind, string> = { mob: "野怪", neutral: "中立npc", boss: "boss" };
const RANGE_TEXT: Record<NpcRange, string> = { melee: "近程", ranged: "远程" };

/* ---------- 增加表单 ---------- */
const showAdd = ref(false);
const editing = ref<NpcEntry | null>(null);
/** ★ 2026-12-11：支付失败行内提示——payGold 只有一次性 toast，用户实际感受是「点了没反应」 */
const payErr = ref("");
const form = ref({
  sprite: "",
  name: "",
  lv: 1,
  desc: "",
  range: "melee" as NpcRange,
  skills: "",
  weapon: "",
  kind: "mob" as NpcKind,
});

function resetForm(): void {
  editing.value = null;
  form.value = { sprite: "", name: "", lv: 1, desc: "", range: "melee", skills: "", weapon: "", kind: "mob" };
}

/** 当前档可选的预制形象（普通=common 池 / 扩充、入侵种=ex 池（monsters+boss）/ 入侵种不选则 AI 生成） */
const presetOptions = computed(() => {
  const poolKind: NpcTier = tier.value === "common" ? "common" : "ex";
  return presets.value.filter((p) => p.kind === poolKind);
});

/** ★ 2026-12-12 修「选了形象=白选」：模板传的是 option 的 value（sprite 路径），
 *   旧实现按 x.id 匹配 → find 永远 miss 静默早退 → form.sprite 恒空 → 恒走 AI 生成。
 *   现按 sprite 路径匹配（与 select 的 option :value 同口径）。 */
function pickPreset(sprite: string): void {
  const p = presets.value.find((x) => x.sprite === sprite);
  if (!p) return;
  form.value.sprite = p.sprite;
  if (!form.value.name) form.value.name = p.name;
}

function openAdd(): void {
  resetForm();
  showAdd.value = true;
}

/* ---------- ★ 骰子：一键随机填入参数（2026-12-10 用户要求） ---------- */
/** 故事实体名册（npc_ex/entities.json，名字/描述都取自这里，不硬编码剧情文案） */
const roster = ref<EntityRoster | null>(null);
/** 名册条目的描述（按名字反查；只存非空的，骰子抽到名册名时用它当描述） */
const rosterDesc = new Map<string, string>();
void loadEntityRoster().then(async (r) => {
  roster.value = r;
  try {
    const j = await (await fetch("/npc_ex/entities.json")).json();
    for (const e of (j?.entities || []) as any[]) {
      if (e?.name && e?.desc) rosterDesc.set(String(e.name), String(e.desc));
    }
  } catch { /* 读不到名册详情就用本地兜底描述 */ }
});

const R = {
  first: ["蚀骨", "灰烬", "锈血", "残响", "断信", "枯骨", "幽噬", "裂风", "暮鸦", "寒雾", "烬余", "拾荒", "祭血", "无面", "碎镜", "蚀神"],
  last: ["信使", "游猎者", "拾荒客", "司祭", "守夜人", "渡鸦", "残兵", "啸者", "医师", "裁决者", "织梦人", "掘墓人", "哨兵", "幽灵", "使徒", "编年史"],
  desc: [
    "在废土上独自游荡，见车队便追，嘴里念着无人听懂的旧语。",
    "从塌陷的地下设施爬出，浑身缠满锈蚀的管线，见光就躲。",
    "守着一处早已无人的路站，把每个路过的人当成旧识。",
    "靠解析残缺的神纹存活，追逐一切还带着微光的活物。",
    "曾是车队的一员，如今只剩执念，在公路上反复巡视当年走过的路段。",
    "披着拼凑的甲片，语言只剩片段，唯独对燃油的气味异常敏感。",
  ],
  skills: ["撕裂", "剧毒", "扑咬", "蚀甲", "崩解", "碎骨", "疾行", "神纹灼烧", "暗影潜行", "震地", "吸血", "幻惑"],
  weapons: ["骨刃", "锈铁棍", "碎石斧", "残弩", "废钢管", "腐蚀爪", "铁蒺藜", "链锯"],
};
function pickOne<T>(arr: T[]): T { return arr[Math.floor(Math.random() * arr.length)]; }
function pickN<T>(arr: T[], n: number): T[] {
  const pool = arr.slice();
  const out: T[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}
function rollInt(min: number, max: number): number { return min + Math.floor(Math.random() * (max - min + 1)); }

/** 随机填表：名字/描述优先取名册（现有故事数据），技能/武器用废土词库组合。
 *  ★ 不覆盖用户已选的实体形象（sprite）——骰子只填参数，形象仍由用户自己选/AI 生成。 */
function rollNpc(): void {
  const r = roster.value;
  const tierPool = tier.value === "common" ? r?.npcs : tier.value === "ex" ? [...(r?.monsters || []), ...(r?.bosses || [])] : null;
  const names = tierPool?.length ? tierPool : [...R.first.flatMap((a) => R.last.map((b) => `${a}${b}`))];
  const kind: NpcKind = tier.value === "common" ? "neutral" : pickOne<NpcKind>(["mob", "mob", "boss", "neutral"]);
  const f = form.value;
  f.name = String(pickOne(names)).slice(0, 20);
  f.lv = kind === "boss" ? rollInt(6, 15) : rollInt(1, 8);
  f.desc = (rosterDesc.get(f.name) || pickOne(R.desc)).slice(0, 60);
  f.range = Math.random() < 0.35 ? "ranged" : "melee";
  f.skills = pickN(R.skills, rollInt(1, 3)).join("、");
  f.weapon = pickOne(R.weapons);
  f.kind = kind;
  say(`[骰子] 已随机：${f.name} · Lv${f.lv} · ${KIND_TEXT[kind]}（形象未改，可继续选）`);
}
function openEdit(r: NpcEntry): void {
  editing.value = r;
  form.value = {
    sprite: r.sprite || "",
    name: r.name,
    lv: r.lv,
    desc: r.desc,
    range: r.range,
    skills: (r.skills || []).join("、"),
    weapon: r.weapon,
    kind: r.kind,
  };
  showAdd.value = true;
}
function closeForm(): void {
  showAdd.value = false;
  payErr.value = "";
  resetForm();
}

/** 保存（新增或修改）——扣 5 金币；入侵种形象走 AI 生成 */
async function submit(): Promise<void> {
  const f = form.value;
  if (!String(f.name || "").trim()) { alert("请填写名称"); return; }
  const cost = editing.value ? NPC_COST.edit : NPC_COST.add;
  payErr.value = "";
  if (typeof props.payGold === "function") {
    const ok = await props.payGold(cost);
    if (!ok) {
      // ★ 2026-12-11：表单不关闭 + 行内红字提示（toast 太短易漏），余额从金币栏可见
      payErr.value = `金币不足：本次需 ${cost} 金。战斗拾取/出售物资可获得金币，余额充足后再试。`;
      return;
    }
  }
  const skills = String(f.skills || "").split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean);
  const base = {
    name: String(f.name).trim(),
    lv: Math.max(1, Math.round(Number(f.lv) || 1)),
    desc: String(f.desc || "").trim(),
    range: f.range,
    skills,
    weapon: String(f.weapon || "").trim(),
    kind: f.kind,
    sprite: f.sprite || undefined,
  };
  if (editing.value) {
    const merged = updateNpc(editing.value.id, base);
    // 扩充/入侵种：形象缺省 → 触发 AI 生成（会话/路段维度）
    if (merged && tier.value !== "common" && !merged.sprite) {
      merged.spriteState = "pending";
      updateNpc(merged.id, { spriteState: "pending" });
      emit("gen-sprite", merged);
    }
    if (merged && typeof props.afterSave === "function") props.afterSave(merged);
  } else {
    const e = addNpc(tier.value, {
      ...base,
      sprite: f.sprite || undefined,
      segKey: tier.value === "fresh" ? (props.segKey || "") : undefined,
      // ★ 2026-12-12：入侵种选了预制形象 → 不再走 AI 生成（不置 pending）
      spriteState: tier.value === "fresh" && !f.sprite ? "pending" : undefined,
    });
    if (tier.value !== "common" && !e.sprite) emit("gen-sprite", e);
    if (typeof props.afterSave === "function") props.afterSave(e);
  }
  closeForm();
}

/** ★ 删除条目：取消/失败都要给提示（用户反馈「点了不删就算了嘛？」）
 *  · confirm 取消 → 明确说「已取消删除」（此前直接 return，用户以为没反应）
 *  · 删不掉（找不到条目/落库失败）→ 说明原因 */
function del(r: NpcEntry): void {
  if (!confirm(`删除「${r.name}」？`)) { say("已取消删除，未做任何改动"); return; }
  removeNpc(r.id);
  const still = (["common", "ex", "fresh"] as NpcTier[]).some((t) => (npcLib[t] || []).some((x: any) => x.id === r.id));
  if (still) {
    say(`删除失败：「${r.name}」未能移除（可能正被路段引用，稍后再试）`);
    return;
  }
  say(`已删除「${r.name}」（其自定义形象一并清除）`);
}

/** 入侵种的生成状态文字 */
function spriteStateText(r: NpcEntry): string {
  if (r.sprite) return "生成成功";
  if (r.spriteState === "pending") return "生成中";
  // ★ 失败时把原因带上（用户报「点击没有任何反馈」——只写「生成失败」看不出所以然）
  if (r.spriteState === "fail") return r.spriteError ? `生成失败：${String(r.spriteError).slice(0, 40)}` : "生成失败";
  return "—";
}

/** ★ 2026-12-12：失败重试（不扣费，重新发起 AI 生图；悬停状态文字可看失败原因） */
function retrySprite(r: NpcEntry): void {
  requestNpcSprite(r.id, defaultSpritePrompt(r), []);
}

/* ---------- ★【实体形象】面板（npc面板.md 细化稿，原型=img.png/AppearanceModal 同构） ---------- */
/** 面板目标条目（id → 条目，供头部下拉切换） */
const spritePickFor = ref<NpcEntry | null>(null);
const spritePickId = ref("");
const pickTab = ref<"preset" | "ai" | "mine">("preset");
/** 面板目标候选：三档全部条目（下拉切换=换一个条目编辑形象） */
const spritePickTargets = computed(() => {
  const out: NpcEntry[] = [];
  for (const tier of ["common", "ex", "fresh"] as NpcTier[]) out.push(...npcLib[tier]);
  return out;
});
/** 预选池：普通档=common；扩充/入侵种=ex（monsters+boss） */
const spritePickPresets = computed(() => {
  const kind: NpcTier = spritePickFor.value?.tier === "common" ? "common" : "ex";
  return presets.value.filter((p) => p.kind === kind);
});
/** 会话内已生成的实体形象图（参考图候选；普通/扩充/入侵种三档） */
const generatedSprites = computed(() => allGeneratedSprites());
/** ai生成页签：提示词（可改，默认程序拼装）+ 参考图（0~3） */
const aiPrompt = ref("");
const aiRefs = ref<string[]>([]);
const showRefPool = ref(false);
/** ★ 我的生成（会话共享图库 s.spriteGallery，但**按用途分区**）：
 *   共享图库同时装着两类图——
 *     · 角色侧形象（source=ai / upload）：角色头像「人物形象参考图1…」那类
 *     · 实体侧形象（source=npc_ai / npc_program）：入侵种/扩充/新鲜实体的 AI 形象
 *   之前不分区 → 入侵种的「我的生成」里看到的是**角色的脸像**（用户 2026-12-12 报 bug）。
 *   现在实体面板只显示实体用途的条目 + NPC 三档库里已生成的 dataURL 形象。
 *   ★ v0.7.29 再按**用途**细分（实体形象弹窗.md「不同的实体用途显示各自的」）：
 *   入侵种档只看 invasion（含 legacy sp_fresh_* 前缀兜底）；普通/扩充只看 npc；
 *   副本物件（use=dungeon）两档都不出现（用户 2026-12-20 报「加载了别的用途的形象」）。 */
const NPC_SPRITE_SOURCES = ["npc_ai", "npc_program"];
const spriteUseOf = (g: any): string => {
  const u = String(g?.use || "").trim();
  if (u) return u;
  return String(g?.id || "").startsWith("sp_fresh_") ? "invasion" : "npc";
};
const gallery = computed<any[]>(() => {
  const all = Array.isArray(props.spriteGallery) ? props.spriteGallery : [];
  // 当前挑形象的条目属于哪一档（没在挑 = 跟随面板当前档）
  const activeTier = String(spritePickFor.value?.tier || tier.value || "common");
  const wantUse = activeTier === "fresh" ? "invasion" : "npc";
  const entitySide = all.filter(
    (g: any) => NPC_SPRITE_SOURCES.includes(String(g?.source || "")) && spriteUseOf(g) === wantUse,
  );
  // NPC 库（普通/扩充/入侵种）里已生成的 dataURL 形象也并进来（不在共享图库里的那些）
  const known = new Set(entitySide.map((g: any) => String(g?.id || "")));
  const extra = myGeneratedSprites()
    .filter((x) => !known.has(String(x.id)))
    .map((x) => ({ id: x.id, image: x.sprite, prompt: "", source: "npc_ai", name: x.name, isExtra: true }));
  return [...entitySide, ...extra];
});
// ★ 面板挂载 + 图库条目数变化时各修一次（修完资产已透明，重复调用是空操作）
onMounted(() => {
  void repairEntitySprites();
  window.addEventListener("keydown", onSpritePickKey);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onSpritePickKey));
function onSpritePickKey(e: KeyboardEvent): void {
  if (e.key !== "Escape") return;
  if (spritePickFor.value) closeSpritePick();
  else if (showAdd.value) closeForm();
}
watch(() => (Array.isArray(props.spriteGallery) ? props.spriteGallery.length : 0), () => {
  void repairEntitySprites();
});

/** ★ 存量修复：打开面板时把图库里实体用途的品红底形象抠透明（覆盖资产），
 *  修完清掉对应图片缓存 → 缩略图/预览立刻变透明（用户 2026-12-12 报「粉红背景」）。 */
async function repairEntitySprites(): Promise<void> {
  const all = Array.isArray(props.spriteGallery) ? props.spriteGallery : [];
  if (!all.length) return;
  try {
    const fixed = await repairGalleryMagenta(all);
    if (!fixed.length) return;
    const urls = { ...assetUrls.value };
    for (const id of fixed) delete urls[id];
    assetUrls.value = urls;
    console.info(`[npc] 已修复 ${fixed.length} 张品红底实体形象`);
  } catch { /* 修复失败不阻断面板 */ }
}
/** 生成中（本条目 pending）：按钮禁用+busy 文案（本地信号，不等回包）
 *  ★ 双保险：按 id 现查 npcLib 里的最新条目（面板持有的引用可能是旧对象） */
const genBusy = computed(() => {
  const r = spritePickFor.value;
  if (!r) return false;
  const latest = (npcLib[r.tier] || []).find((x: any) => x.id === r.id);
  return (latest || r).spriteState === "pending";
});

/** img src 统一解析：asset:<id> 异步取数（图库条目），其它走 resolveAssetPath */
const assetUrls = ref<Record<string, string>>({});
function imgSrc(p: string): string {
  const key = String(p || "");
  if (!key) return "";
  if (key.startsWith("asset:")) {
    const id = key.slice("asset:".length);
    if (!assetUrls.value[id]) {
      void loadSpriteAssetData(id).then((dd) => {
        if (dd) assetUrls.value = { ...assetUrls.value, [id]: dd };
      });
    }
    return assetUrls.value[id] || "";
  }
  return resolveAssetPath(key);
}
const curImage = computed(() => imgSrc(spritePickFor.value?.sprite || ""));

function openSpritePick(r: NpcEntry): void {
  spritePickFor.value = r;
  spritePickId.value = r.id;
  pickTab.value = "preset";
  aiPrompt.value = defaultSpritePrompt(r);
  aiRefs.value = [];
  showRefPool.value = false;
}
/** 头部下拉切换面板目标条目 */
function onPickTarget(ev: Event): void {
  const id = (ev.target as HTMLSelectElement).value;
  const t = spritePickTargets.value.find((x) => x.id === id);
  if (!t) return;
  spritePickFor.value = t;
  spritePickId.value = t.id;
  aiPrompt.value = defaultSpritePrompt(t);
  aiRefs.value = [];
}
function closeSpritePick(): void {
  spritePickFor.value = null;
}
/** 预选/我的生成「选用」：写回条目 → 通知 App（补贴/落地） */
function pickSpriteFor(r: NpcEntry, sprite: string): void {
  const merged = updateNpc(r.id, {
    sprite: sprite || undefined,
    spriteState: sprite ? "ok" : undefined,
    spriteError: undefined,
  });
  if (merged && typeof props.afterSave === "function") props.afterSave(merged);
  closeSpritePick();
}
/** 「我的生成」选用：图库条目可能是 asset: 引用 → 先解析成 dataURL 再写条目 */
async function useGalleryItem(r: NpcEntry, g: any): Promise<void> {
  const img = String(g && g.image || "");
  if (!img) return;
  let data = img;
  if (img.startsWith("asset:")) {
    data = await loadSpriteAssetData(img.slice("asset:".length)).then((dd) => dd || "");
  } else if (!img.startsWith("data:")) {
    data = imgSrc(img);
  }
  if (!data) { alert("形象数据读取失败"); return; }
  pickSpriteFor(r, data);
}
/** 恢复默认形象：清掉条目 sprite（入侵种可再点「重新生成形象」重出） */
function restoreDefault(): void {
  const r = spritePickFor.value;
  if (!r) return;
  pickSpriteFor(r, "");
}
/* --- ai生成页签：参考图 0~3（来源：预选形象/当前的形象/上传/已生成图库） --- */
/** 路径形象（npc_ex 预制 png）→ 拉取转 dataURL（参考图必须内联 base64 才能随包传宿主走 i2i） */
async function toDataUrl(sprite: string): Promise<string> {
  if (sprite.startsWith("data:")) return sprite;
  try {
    const r = await fetch(sprite.startsWith("http") ? sprite : resolveAssetPath(sprite));
    const blob = await r.blob();
    return await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error("参考图读取失败"));
      fr.readAsDataURL(blob);
    });
  } catch { return ""; }
}
async function toggleRef(sprite: string): Promise<void> {
  const i = aiRefs.value.indexOf(sprite);
  if (i >= 0) { aiRefs.value.splice(i, 1); return; }
  if (aiRefs.value.length >= 3) { alert("参考图最多 3 张"); return; }
  const dupe = aiRefs.value.some((x) => x === sprite || sprite.startsWith("npc_ex/") && x.endsWith(sprite));
  if (dupe) return;
  const data = await toDataUrl(sprite);
  if (!data || !data.startsWith("data:image/")) { alert("参考图读取失败"); return; }
  if (aiRefs.value.length >= 3) { alert("参考图最多 3 张"); return; }
  aiRefs.value.push(data);
}
/** 「用当前形象作参考」（拆解开放问题 3：原型「用角色头像作参考」的 NPC 等价物） */
function toggleCurRef(): void {
  const sp = spritePickFor.value?.sprite || "";
  if (!sp) { alert("该条目还没有形象"); return; }
  void toggleRef(sp);
}
/** 上传本地参考图：缩到 ≤512px 转 dataURL（控制 tick 载荷体积） */
function onUploadRef(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  if (aiRefs.value.length >= 3) { alert("参考图最多 3 张"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 512 / Math.max(img.width || 1, img.height || 1));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round((img.width || 512) * scale));
      cv.height = Math.max(1, Math.round((img.height || 512) * scale));
      cv.getContext("2d")?.drawImage(img, 0, 0, cv.width, cv.height);
      if (aiRefs.value.length < 3) aiRefs.value.push(cv.toDataURL("image/png"));
    };
    img.src = String(reader.result || "");
  };
  reader.readAsDataURL(file);
}
/** 📁 上传即绑定：选一张本地图片直接作为该条目的实体形象（不走 AI/参考图） */
function onUploadBind(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 512 / Math.max(img.width || 1, img.height || 1));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round((img.width || 512) * scale));
      cv.height = Math.max(1, Math.round((img.height || 512) * scale));
      cv.getContext("2d")?.drawImage(img, 0, 0, cv.width, cv.height);
      const r = spritePickFor.value;
      if (r) pickSpriteFor(r, cv.toDataURL("image/png"));
    };
    img.src = String(reader.result || "");
  };
  reader.readAsDataURL(file);
}
/** AI 生成 / 程序生成（不扣费） */
function startAiGen(programmatic = false): void {
  const r = spritePickFor.value;
  if (!r) return;
  if (genBusy.value) return;
  if (!String(aiPrompt.value || "").trim()) { alert("请填写提示词"); return; }
  requestNpcSprite(r.id, String(aiPrompt.value).trim(), programmatic ? [] : aiRefs.value, { programmatic });
  // ★ 不关面板（对齐原型）：预览区 busy 行可见进度，完成后可切「我的生成」马上看到结果
}
/** ★ 面板内提示条（用户 2026-12-12 反馈「点了不删就算了嘛？」→ 删除/清空必须给结果与原因） */
const notice = ref("");
let noticeTimer = 0;
function say(msg: string): void {
  notice.value = msg;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.value = ""; }, 6000);
}

/** 图库管理（与角色侧共享 s.spriteGallery，动作同 sys_sprite_*，target 无关）
 *  · 「我的生成」里混了两类条目：共享图库条目（source=npc_ai/npc_program，可删）
 *    与 NPC 三档库里的形象（id 是 npc 条目 id，不在图库 → 图库删除命令对它无效，
 *    之前点了「删除」毫无反应 → 现在改为「清除该形象」：清掉该 NPC 的自定义形象）
 *  · 删除后按「条目是否还在图库里」判定成败，给出明确结果/原因 */
const pendingDelete = { id: "", at: 0 };
function delGalleryItem(g: any): void {
  if (!g) return;
  const id = String(g.id || "");
  if (!id) { say("删除失败：条目无 id"); return; }
  if (g.isExtra) {
    // NPC 库条目 → 清掉它的自定义形象（恢复默认）
    updateNpc(id, { sprite: "" });
    say("已清除该形象（该实体恢复默认形象）");
    return;
  }
  pendingDelete.id = id;
  pendingDelete.at = Date.now();
  sendTick("sys_sprite_gallery_del", { id });
}
/** 删除结果判定：条目从图库消失 = 成功；仍在 = 失败（说明原因） */
watch(() => (Array.isArray(props.spriteGallery) ? props.spriteGallery : []).map((g: any) => String(g?.id || "")).join(","), () => {
  if (!pendingDelete.id) return;
  const still = (Array.isArray(props.spriteGallery) ? props.spriteGallery : []).some((g: any) => String(g?.id || "") === pendingDelete.id);
  if (!still) {
    say("已删除该形象（若正被角色使用，绑定已一并解除）");
    pendingDelete.id = "";
    return;
  }
  if (Date.now() - pendingDelete.at > 3500) {
    say("删除失败：该条目已不存在，或仍被占用未能删除");
    pendingDelete.id = "";
  }
});
function clearGallery(): void {
  // ★ 只清**实体用途**的形象（角色侧形象不受影响）——此前整库清空会误删角色形象
  sendTick("sys_sprite_gallery_clear", { sources: ["npc_ai", "npc_program"] });
  say("已清空实体形象（角色形象不受影响）");
}
/** 反向翻转（图库条目 AI 图有时朝右）：本地 canvas 翻转后交后端替换条目 */
async function flipGalleryItem(g: any): Promise<void> {
  let src = String(g && g.image || "");
  if (src.startsWith("asset:")) src = await loadSpriteAssetData(src.slice("asset:".length)).then((dd) => dd || "");
  else src = imgSrc(src);
  if (!src) return;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement("canvas");
    cv.width = img.naturalWidth || 1;
    cv.height = img.naturalHeight || 1;
    const cx = cv.getContext("2d");
    if (!cx) return;
    cx.translate(cv.width, 0);
    cx.scale(-1, 1);
    cx.drawImage(img, 0, 0);
    if (g && g.id) sendTick("sys_sprite_flip", { id: g.id, image: cv.toDataURL("image/png") });
  };
  img.src = src;
}
/** 【召唤】：生成并叫到玩家旁边；已在场也移动到身边（App 实现，复用落地+防重+形象补贴） */
function summonRow(r: NpcEntry): void {
  if (typeof props.summon === "function") props.summon(r);
}
</script>

<template>
  <div class="npcp">
    <!-- ★ 操作结果提示（删除/清空/生成等都必须有反馈与原因，用户反馈「点了不删就算了嘛？」） -->
    <div v-if="notice" class="npcp__notice">{{ notice }}</div>

    <!-- 子标签页 -->
    <div class="npcp__tabs">
      <button
        v-for="t in (['common', 'ex', 'fresh'] as NpcTier[])"
        :key="t"
        class="npcp__tab"
        :class="{ 'npcp__tab--on': tier === t }"
        @click="tier = t; closeForm()"
      >
        {{ TIER_TEXT[t] }}
        <span class="npcp__cnt">{{ npcLib[t].length }}</span>
      </button>
    </div>

    <!-- 增加按钮 -->
    <div class="npcp__bar">
      <button class="npcp__add" @click="openAdd()">＋ 增加npc（花费{{ NPC_COST.add }}金币）</button>
      <span class="npcp__hint">
        {{ tier === "common" ? "预制实体形象，会话维度存档"
          : tier === "ex" ? "扩充实体形象（参考角色形象，可AI生成），会话维度存档"
          : "形象由AI生成，属于本路段（段落删除时删除）" }}
      </span>
    </div>

    <!-- 已生成 -->
    <div v-if="!rows.length" class="npcp__empty">还没有{{ TIER_TEXT[tier] }}npc</div>
    <div v-for="r in rows" :key="r.id" class="npcp__row">
      <span class="npcp__avatar">
        <img v-if="r.sprite" :src="r.sprite" alt="" />
        <template v-else>{{ r.name.slice(0, 1) }}</template>
      </span>
      <span class="npcp__name">{{ r.name }}</span>
      <span class="npcp__lv">Lv{{ r.lv }}</span>
      <span class="npcp__kind">{{ KIND_TEXT[r.kind] }}</span>
      <span v-if="tier === 'fresh'" class="npcp__state" :class="'npcp__state--' + (r.spriteState || 'none')"
        :title="r.spriteError || ''">
        {{ spriteStateText(r) }}
      </span>
      <span class="npcp__spacer" />
      <!-- ★ 2026-12-12 用户要求：行内【实体形象】+【召唤】按钮 -->
      <button class="npcp__edit" @click="openSpritePick(r)">【实体形象】</button>
      <!-- ★ 2026-12-10 用户报「普通档缺召唤按钮」：三档共用召唤（App 侧按 tier 落地） -->
      <button class="npcp__edit npcp__summon" title="生成并叫到玩家旁边；已在场也会移动到身边" @click="summonRow(r)">【召唤】</button>
      <!-- ★ 2026-12-12：失败/卡「生成中」都可重试 AI 生成（不扣费；也可【实体形象】里改选预制形象） -->
      <button v-if="tier === 'fresh' && !r.sprite && (r.spriteState === 'fail' || r.spriteState === 'pending')" class="npcp__edit" @click="retrySprite(r)">重新生成形象</button>
      <button class="npcp__edit" @click="openEdit(r)">【修改】（花费{{ NPC_COST.edit }}金币）</button>
      <button class="npcp__del" @click="del(r)">删除</button>
    </div>

  </div>

  <!-- ★ 2026-12-12 用户要求：增加/修改表单改成弹窗（此前内联在列表上方，会把列表往下顶） -->
  <Teleport to="body">
    <div v-if="showAdd" class="npcp__mask" @pointerdown.self="closeForm()">
      <div class="npcp__form npcp__form--modal">
        <div class="npcp__formhead">
          {{ editing ? `修改「${editing.name}」（花费${NPC_COST.edit}金币）` : `增加npc（花费${NPC_COST.add}金币）` }}
          <button class="npcp__x" @click="closeForm()">✕</button>
        </div>

        <div class="npcp__frow">
          <label>实体形象</label>
          <!-- ★ 2026-12-12 用户要求：入侵种也提供预制形象——「就算失败，也应该有实体形象按钮。
               选择实体形象后再次生成到地图上」。不选 = 仍走 AI 生成。 -->
          <select :value="form.sprite" @change="pickPreset(($event.target as HTMLSelectElement).value)">
            <option value="">{{ tier === "fresh" ? "（不选 / 由AI生成）" : "（不选 / 稍后AI生成）" }}</option>
            <option v-for="p in presetOptions" :key="p.id" :value="p.sprite">{{ p.name }}</option>
          </select>
          <span v-if="tier === 'fresh'" class="npcp__muted">不选则由AI生成（属本路段）</span>
        </div>

        <div class="npcp__frow">
          <label>名称</label>
          <input v-model="form.name" maxlength="20" placeholder="如 蚀骨信使" />
        </div>
        <div class="npcp__frow">
          <label>等级</label>
          <input v-model.number="form.lv" type="number" min="1" max="30" style="width:72px" />
          <label class="npcp__lb2">攻击方式</label>
          <select v-model="form.range">
            <option value="melee">近程</option>
            <option value="ranged">远程</option>
          </select>
        </div>
        <div class="npcp__frow">
          <label>描述</label>
          <input v-model="form.desc" maxlength="60" placeholder="一句话设定" />
        </div>
        <div class="npcp__frow">
          <label>技能</label>
          <input v-model="form.skills" placeholder="多个用顿号分隔，如 撕裂、剧毒" />
        </div>
        <div class="npcp__frow">
          <label>武器</label>
          <input v-model="form.weapon" maxlength="20" placeholder="如 骨刃" />
        </div>
        <div class="npcp__frow">
          <label>实体类型</label>
          <select v-model="form.kind">
            <option value="mob">野怪</option>
            <option value="neutral">中立npc</option>
            <option value="boss">boss</option>
          </select>
        </div>
        <div v-if="payErr" class="npcp__payerr">{{ payErr }}</div>
        <div class="npcp__fbtns">
          <button class="npcp__ok" @click="submit">{{ editing ? "保存修改" : "确认增加" }}</button>
          <button class="npcp__cancel" @click="closeForm()">取消</button>
          <!-- ★ 2026-12-10 用户要求：骰子一键随机填入参数（不改已选形象） -->
          <button class="npcp__dice" title="随机填入名称/等级/描述/技能/武器/类型，形象保持当前选择" @click="rollNpc">掷骰子</button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- ★ 2026-12-10 用户要求：实体形象改成弹窗，不再堆在列表底部（Teleport 到 body 防被面板滚动裁切） -->
  <Teleport to="body">
    <div v-if="spritePickFor" class="npcp__mask" @pointerdown.self="closeSpritePick()">
      <div class="npcp__pick">
        <div class="npcp__formhead npcp__pickhead">
        <span>实体形象</span>
        <select class="npcp__targetsel" :value="spritePickId" @change="onPickTarget">
          <option v-for="t in spritePickTargets" :key="t.id" :value="t.id">{{ t.name }}（{{ t.tier === 'common' ? '普通' : t.tier === 'ex' ? '扩充' : '入侵种' }}）</option>
        </select>
        <label class="npcp__pickai npcp__upbind">📁 上传
          <input type="file" accept="image/*" style="display: none" @change="onUploadBind" />
        </label>
        <button class="npcp__x" @click="closeSpritePick()">✕</button>
      </div>

      <!-- 当前形象预览区 -->
      <div class="npcp__prev">
        <img v-if="curImage" class="npcp__previmg" :src="curImage" alt="" />
        <div v-else class="npcp__previmg npcp__previmg--ph">?</div>
        <div class="npcp__prevmain">
          <div class="npcp__prevname">{{ spritePickFor.name }}</div>
          <div class="npcp__prevtip">{{ spritePickFor.sprite ? "已使用自定义实体形象" : "当前为默认形象" }}</div>
          <div v-if="genBusy" class="npcp__prevbusy">正在生成形象…（图片模型推理通常需要 30~90 秒）</div>
          <div v-else-if="spritePickFor.spriteError" class="npcp__preverr">上次生成失败：{{ spritePickFor.spriteError }}</div>
          <button v-if="spritePickFor.sprite" class="npcp__pickai npcp__ghost" @click="restoreDefault">恢复默认形象</button>
        </div>
      </div>

      <div class="npcp__picktabs">
        <button class="npcp__picktab" :class="{ 'npcp__picktab--on': pickTab === 'preset' }" @click="pickTab = 'preset'">预选形象</button>
        <button class="npcp__picktab" :class="{ 'npcp__picktab--on': pickTab === 'ai' }" @click="pickTab = 'ai'">AI 生成</button>
        <button class="npcp__picktab" :class="{ 'npcp__picktab--on': pickTab === 'mine' }" @click="pickTab = 'mine'">我的生成 ({{ gallery.length }})</button>
      </div>

      <!-- 预选形象：npc_ex 预制池，点击即写回 -->
      <div v-if="pickTab === 'preset'" class="npcp__pickgrid">
        <button class="npcp__pickitem" :class="{ 'npcp__pickitem--on': !spritePickFor.sprite }" @click="pickSpriteFor(spritePickFor, '')">
          <span class="npcp__pickthumb npcp__pickthumb--none">✕</span>
          <span>（无形象）</span>
        </button>
        <button v-for="pt in spritePickPresets" :key="pt.id" class="npcp__pickitem"
          :class="{ 'npcp__pickitem--on': spritePickFor.sprite === pt.sprite }" @click="pickSpriteFor(spritePickFor, pt.sprite)">
          <img class="npcp__pickthumb" :src="imgSrc(pt.sprite)" alt="" />
          <span>{{ pt.name }}</span>
        </button>
      </div>

      <!-- AI 生成：提示词（可改，默认程序拼装）+ 参考图 0~3 + 双生成按钮 -->
      <div v-else-if="pickTab === 'ai'" class="npcp__aigen">
        <textarea v-model="aiPrompt" rows="3" maxlength="300" class="npcp__prompt"
          placeholder="人物形象参考图1，面部朝左，2.5D 俯视像素风"></textarea>
        <div class="npcp__refshead">参考图（最多 3 张：可点预选形象、用当前形象、或上传）</div>
        <div class="npcp__pickgrid npcp__pickgrid--refs">
          <button v-for="pt in spritePickPresets" :key="'r' + pt.id" class="npcp__pickitem"
            :class="{ 'npcp__pickitem--on': aiRefs.includes(pt.sprite) }" :title="'作为参考：' + pt.name"
            @click="toggleRef(pt.sprite)">
            <img class="npcp__pickthumb" :src="imgSrc(pt.sprite)" alt="" />
          </button>
          <button v-for="g in generatedSprites" :key="'rg' + g.id" class="npcp__pickitem"
            :class="{ 'npcp__pickitem--on': aiRefs.includes(g.sprite) }" :title="'作为参考：' + g.name"
            @click="toggleRef(g.sprite)">
            <img class="npcp__pickthumb" :src="imgSrc(g.sprite)" alt="" />
          </button>
        </div>
        <div v-if="aiRefs.length" class="npcp__refrow">
          <div v-for="(r, i) in aiRefs" :key="i" class="npcp__refthumb">
            <img :src="r" alt="" />
            <button class="npcp__refdel" title="移除" @click="aiRefs.splice(i, 1)">×</button>
          </div>
        </div>
        <div class="npcp__aiops">
          <button class="npcp__pickai npcp__ghost" :disabled="!spritePickFor.sprite || aiRefs.length >= 3"
            title="把该条目当前的形象作为外观参考发给图片模型" @click="toggleCurRef">用当前形象作参考</button>
          <label class="npcp__pickai npcp__ghost">上传参考图
            <input type="file" accept="image/*" style="display: none" @change="onUploadRef" />
          </label>
          <span class="npcp__count">{{ aiRefs.length }}/3</span>
          <button class="npcp__pickai npcp__genbtn" :disabled="genBusy" @click="startAiGen(false)">
            {{ genBusy ? "生成中…" : "AI 生成" }}
          </button>
          <button class="npcp__pickai npcp__ghost" :disabled="genBusy"
            title="不调用图片模型，按提示词本地程序化画一张（免费、秒出、效果简单）"
            @click="startAiGen(true)">程序生成</button>
        </div>
        <div class="npcp__tip npcp__tip--dim">参考图会作为「实体外观参考」发给图片模型；只用文字也能生成。</div>
      </div>

      <!-- 我的生成：会话共享图库（与角色侧同源），选用/反向/删除/清空 -->
      <div v-else class="npcp__mine">
        <div v-if="!gallery.length" class="npcp__muted">还没有生成过形象。切到「AI 生成」试试。</div>
        <div v-else class="npcp__pickgrid">
          <div v-for="g in gallery" :key="g.id" class="npcp__gitem">
            <img class="npcp__pickthumb" :src="imgSrc(g.image)" alt="" />
            <div class="npcp__gops">
              <button class="npcp__pickai npcp__mini" :disabled="genBusy" @click="useGalleryItem(spritePickFor, g)">选用</button>
              <button class="npcp__pickai npcp__mini" title="面部左右翻转（AI 生成有时面向右边）" @click="flipGalleryItem(g)">反向</button>
              <button class="npcp__pickai npcp__mini npcp__del" @click="delGalleryItem(g)">删除</button>
            </div>
            <div class="npcp__gprompt" :title="g.prompt">
              <span v-if="g.matting && g.matting !== 'skipped'" class="npcp__mat" title="背景已透明化">透明底</span>
              {{ g.prompt }}
            </div>
          </div>
        </div>
        <div v-if="gallery.length" class="npcp__minefoot">
          <button class="npcp__pickai npcp__del" @click="clearGallery">清空全部</button>
        </div>
      </div>

        <div class="npcp__pickfoot">形象只影响外观，不改变实体的数值与阵营；扩充随会话保存、入侵种随路段保存（刷新不丢）。</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.npcp { display: flex; flex-direction: column; gap: 8px; }
.npcp__notice { font-size: 12px; line-height: 1.5; padding: 6px 8px; border-radius: 6px; background: rgba(255, 170, 60, 0.14); border: 1px solid rgba(255, 180, 90, 0.45); color: #ffd9a8; }
.npcp__tabs { display: flex; gap: 6px; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 6px; }
.npcp__tab { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #cfe0f0; border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.npcp__tab--on { background: rgba(90,155,255,0.28); border-color: #5a9bff; color: #eaf3ff; }
.npcp__cnt { opacity: 0.6; margin-left: 4px; font-size: 11px; }
.npcp__bar { display: flex; align-items: center; gap: 10px; }
.npcp__add { background: rgba(90,155,255,0.22); border: 1px solid #5a9bff; color: #cfe3ff; border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.npcp__hint { font-size: 11px; color: #93a2b3; }
.npcp__form { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.npcp__form--modal { width: min(560px, 96vw); max-height: min(720px, 92vh); overflow-y: auto; overflow-x: hidden; background: var(--cd-panel); border-color: rgba(184,146,95,0.35); box-shadow: 0 18px 48px rgba(0,0,0,0.55); padding: 12px 14px; }
.npcp__form--modal .npcp__frow input:not([type="number"]), .npcp__form--modal .npcp__frow select { flex: 1 1 auto; min-width: 0; }
.npcp__formhead { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--cd-gold-hi); }
.npcp__x { background: none; border: none; color: #9fb0c2; cursor: pointer; font-size: 12px; }
.npcp__frow { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.npcp__frow label { flex: 0 0 52px; color: #93a2b3; }
.npcp__lb2 { flex: 0 0 auto !important; margin-left: 14px; }
.npcp__frow input, .npcp__frow select { background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.16); color: #e8eef5; border-radius: 5px; padding: 3px 6px; font-size: 12px; min-width: 120px; }
.npcp__muted { color: #8b98a8; font-size: 11px; }
.npcp__fbtns { display: flex; gap: 8px; }
/* ★ 2026-12-11：支付失败行内提示（红字，随表单常驻直到下次提交/关闭） */
.npcp__payerr { color: #ff7b7b; font-size: 12px; padding: 4px 2px 0; text-shadow: 0 1px 2px rgba(0,0,0,0.6); }
.npcp__ok { background: rgba(90,155,255,0.28); border: 1px solid #5a9bff; color: #cfe3ff; border-radius: 5px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.npcp__cancel { background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.14); color: #c8d4e0; border-radius: 5px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.npcp__dice { background: rgba(184,146,95,0.12); border: 1px solid rgba(184,146,95,0.35); color: var(--cd-gold-hi); border-radius: 5px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.npcp__dice:hover { background: rgba(184,146,95,0.22); }
.npcp__empty { color: #7d8b9b; font-size: 12px; padding: 6px 0; }
.npcp__mask { position: fixed; inset: 0; z-index: 9999; background: rgba(6,10,16,0.72); display: flex; align-items: center; justify-content: center; padding: 16px; }
.npcp__pick { width: min(640px, 96vw); max-height: min(720px, 92vh); overflow-y: auto; overflow-x: hidden; background: var(--cd-panel); border: 1px solid rgba(184,146,95,0.35); border-radius: 10px; box-shadow: 0 18px 48px rgba(0,0,0,0.55); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; color: #e8eef5; }
.npcp__pickhead { justify-content: flex-start; gap: 8px; }
.npcp__pickhead > span { font-weight: 600; }
.npcp__pickhead .npcp__x { margin-left: auto; font-size: 16px; }
.npcp__pickgrid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; max-height: 180px; overflow-y: auto; }
.npcp__pickitem { display: flex; flex-direction: column; align-items: center; gap: 3px; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); border-radius: 6px; padding: 5px 4px; font-size: 11px; color: #cfd8e3; cursor: pointer; }
.npcp__pickitem--on { border-color: var(--cd-gold-hi); color: var(--cd-gold-hi); }
.npcp__pickthumb { width: 40px; height: 40px; object-fit: contain; background: var(--cd-inset); border-radius: 4px; }
.npcp__pickthumb--none { display: inline-flex; align-items: center; justify-content: center; color: #7d8b9b; }
.npcp__pickai { background: var(--cd-panel-2); border: 1px solid rgba(184,146,95,0.28); color: var(--cd-gold-hi); border-radius: 6px; padding: 5px 8px; font-size: 12px; cursor: pointer; }
.npcp__picktabs { display: flex; gap: 6px; }
.npcp__picktab { flex: 1; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.14); color: #93a2b3; border-radius: 6px; padding: 4px 0; font-size: 12px; cursor: pointer; }
.npcp__picktab--on { border-color: var(--cd-gold-hi); color: var(--cd-gold-hi); background: var(--cd-panel-2); }
.npcp__aigen { display: flex; flex-direction: column; gap: 6px; }
.npcp__prompt { background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.16); color: #e8eef5; border-radius: 5px; padding: 4px 6px; font-size: 12px; font-family: inherit; resize: vertical; }
.npcp__refrow { display: flex; gap: 6px; flex-wrap: wrap; }
.npcp__refthumb { position: relative; width: 44px; height: 44px; border: 1px solid rgba(184,146,95,0.35); border-radius: 5px; overflow: hidden; }
.npcp__refthumb img { width: 100%; height: 100%; object-fit: cover; }
.npcp__refdel { position: absolute; right: 0; top: 0; background: rgba(0,0,0,0.6); color: #ff9a9a; border: none; font-size: 10px; width: 16px; height: 16px; cursor: pointer; }
.npcp__refbtns { display: flex; gap: 6px; }
.npcp__genbtn { padding: 6px 8px; }
.npcp__targetsel { flex: 1 1 auto; background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.16); color: #e8eef5; border-radius: 5px; padding: 3px 6px; font-size: 12px; min-width: 120px; }
.npcp__upbind { margin-left: 8px; }
.npcp__prev { display: flex; gap: 10px; align-items: flex-start; background: rgba(0,0,0,0.25); border-radius: 8px; padding: 8px; }
.npcp__previmg { width: 64px; height: 64px; object-fit: contain; background: var(--cd-inset); border: 1px solid rgba(184,146,95,0.28); border-radius: 6px; flex: 0 0 auto; }
.npcp__previmg--ph { display: inline-flex; align-items: center; justify-content: center; color: #7d8b9b; font-size: 24px; }
.npcp__prevmain { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.npcp__prevname { color: var(--cd-gold-hi); font-size: 13px; }
.npcp__prevtip { color: #93a2b3; font-size: 12px; }
.npcp__prevbusy { color: #7ee2a8; font-size: 11px; }
.npcp__preverr { color: #ff9a9a; font-size: 11px; }
.npcp__ghost { background: transparent; border: 1px solid rgba(255,255,255,0.2); color: #cfd8e3; }
.npcp__pickgrid--refs .npcp__pickitem { padding: 3px; }
.npcp__aiops { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.npcp__count { color: #93a2b3; font-size: 12px; }
.npcp__genbtn { background: rgba(94,158,255,0.18); border: 1px solid rgba(94,158,255,0.55); color: #9cc4ff; }
.npcp__tip { font-size: 11px; color: #93a2b3; }
.npcp__tip--dim { color: #6f7d8d; }
.npcp__minefoot { display: flex; justify-content: flex-end; }
.npcp__gops { display: flex; gap: 4px; justify-content: center; }
.npcp__mini { padding: 2px 4px; font-size: 11px; }
.npcp__del { border-color: rgba(255,120,120,0.4); color: #ff9a9a; }
.npcp__gprompt { font-size: 10px; color: #6f7d8d; max-height: 28px; overflow: hidden; text-align: center; }
.npcp__mat { color: #7ee2a8; margin-right: 4px; }
.npcp__pickfoot { font-size: 11px; color: #6f7d8d; padding-top: 4px; border-top: 1px solid rgba(255,255,255,0.08); }
.npcp__summon { border-color: rgba(184,146,95,0.38); color: var(--cd-gold-hi); }
.npcp__row { display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.npcp__avatar { width: 24px; height: 24px; border-radius: 50%; background: var(--cd-inset); border: 1px solid rgba(184,146,95,0.28); overflow: hidden; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; color: var(--cd-gold-hi); flex: 0 0 auto; }
.npcp__avatar img { width: 100%; height: 100%; object-fit: cover; }
.npcp__name { color: #e8eef5; font-weight: 600; }
.npcp__lv { color: var(--cd-gold-hi); }
.npcp__kind { color: #9fc4ff; }
.npcp__state { font-size: 11px; }
.npcp__state--pending { color: var(--cd-gold-hi); }
.npcp__state--ok { color: #7ed07e; }
.npcp__state--fail { color: #ff9a7a; }
.npcp__spacer { flex: 1 1 auto; }
.npcp__edit { background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.14); color: #c8d4e0; border-radius: 5px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
.npcp__del { background: rgba(255,90,90,0.14); border: 1px solid rgba(255,120,120,0.3); color: #ffb3b3; border-radius: 5px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
</style>
