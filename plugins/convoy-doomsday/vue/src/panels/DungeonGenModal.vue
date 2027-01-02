<script setup lang="ts">
/**
 * DungeonGenModal.vue —— 「生成新副本」弹窗（可拖动 / 可全屏）
 * ============================================================
 * 2026-12-14 副本设计.详细.md：选**副本类型 → 子类型 → 生成方式 → 副本信息**再生成。
 * 生成方式含 **agent图**（先生成 16:9 原型插画，再切图成图集拼成副本地图）。
 *
 * 交互：
 *   · 标题栏 @pointerdown 拖动（可拖动），右上角 ⛶/◱ 切换全屏；
 *   · 类型/子类型/生成方式都是即时切换，改动即时反映到表单预览；
 *   · 「开始生成」emit('generate', form)；「取消」emit('close')。
 */
import { computed, ref, watch } from "vue";
import {
  DUNGEON_KINDS, DUNGEON_GEN_MODES, DUNGEON_VIEW_TYPES, DEFAULT_GEN_FORM, DEFAULT_WEIRD_FORM, defaultTitleFor, rollDungeonForm,
  WEIRD_ORIGINS,
  type DungeonGenForm,
} from "../convoy/dungeonTypes";

const props = defineProps<{
  /** 打开时带入的初始表单 */
  form?: Partial<DungeonGenForm>;
  /** 生成中（禁用按钮、显示进度） */
  busy?: boolean;
  /** 进度文案 */
  busyText?: string;
  /** ★ 编辑模式（true = 修改已有副本的信息，按钮文案与标题随之变化） */
  editMode?: boolean;
  /** ★ AI 骰子（2026-12-16）：调用 agent 填表（★传入当前表单，让 AI 看到玩家填的提示词）；
   *   返回 null = AI 失败（调用方已 toast，走本地骰） */
  diceFn?: (form: DungeonGenForm) => Promise<Partial<DungeonGenForm> | null>;
  /** ★ 编辑模式：原型图 dataURL（AI 原型图模式） */
  protoImage?: string;
  /** ★ 编辑模式：重新生成并切图（返回错误文案或空串=成功） */
  onRegenProto?: () => Promise<string>;
  /** ★ 编辑模式：重新生成地图 json */
  onRegenMap?: () => Promise<string>;
  /** ★ 编辑模式：副本 NPC 清单（BOSS/怪/NPC + 形象） */
  npcRows?: any[];
  /** ★ 编辑模式：副本**实际内容**统计（2026-12-18：含非诡异副本的 AI 设计 NPC/物件） */
  contentStats?: { boss?: number; mobs?: number; npcs?: number; props?: number; mobNames?: string[]; npcNames?: string[]; propNames?: string[] };
  /** ★ 编辑模式：打开 NPC 弹窗 */
  onOpenNpc?: () => void;
  /** ★ 编辑模式：重生成进行中 */
  regenBusy?: boolean;
  /** ★ 可绑定的载具（2026-12-17）：车库全部载具（含其他角色的车） */
  vehicleOptions?: Array<{ id: string; name: string; ownerName?: string }>;
  /** ★ 编辑模式：这个副本**实际是怎么生成的**（2026-12-28）：
   *   preset / agent / mixed / sample / fallback。
   *   spec.genMode 是「下次重新生成时用的方式」（可改可存），不代表当前来源 ——
   *   要判断「能不能只重新切图」必须看这个实际来源。 */
  actualSource?: string;
  /** ★ 地图集预制副本清单（2026-12-30，「只用预制副本」时 selectable） */
  presets?: any[];
  /** ★ 已经落在储存位里的预制副本 id（列表里带 presetId 的条目） */
  archivedPresetIds?: string[];
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "generate", form: DungeonGenForm): void;
  (e: "open-npc"): void;
  /** ★ 2026-12-28 编辑模式：**整张重新生成**这个副本（按上面选的生成方式重做，覆盖当前地图）。
   *  与「重新生成并切图」的区别：那个只能换图（要求副本本来就是 AI 原型图产出的）；
   *  这个是推倒重来，任何来源的副本都能用 —— 预制副本要换成 AI 原型图就走这条。 */
  (e: "regen-whole", form: DungeonGenForm): void;
}>();

const form = ref<DungeonGenForm>({ ...DEFAULT_GEN_FORM, ...(props.form || {}) });
watch(() => props.form, (v) => { if (v) form.value = { ...form.value, ...v }; });

/* ---------- 拖动 ---------- */
const pos = ref({ x: 0, y: 0 });
const dragging = ref(false);
let dragFrom = { x: 0, y: 0, ox: 0, oy: 0 };

function onHeadDown(e: PointerEvent): void {
  if (fullscreen.value) return;
  const t = e.target as HTMLElement;
  if (t && t.closest("button")) return;          // 按钮不触发拖动
  dragging.value = true;
  dragFrom = { x: e.clientX, y: e.clientY, ox: pos.value.x, oy: pos.value.y };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onHeadMove(e: PointerEvent): void {
  if (!dragging.value) return;
  pos.value = { x: dragFrom.ox + (e.clientX - dragFrom.x), y: dragFrom.oy + (e.clientY - dragFrom.y) };
}
function onHeadUp(e: PointerEvent): void {
  dragging.value = false;
  (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
}

/* ---------- 全屏 ---------- */
const fullscreen = ref(false);
function toggleFull(): void {
  fullscreen.value = !fullscreen.value;
  if (!fullscreen.value) pos.value = { x: 0, y: 0 };
}

/* ---------- 表单联动 ---------- */
const curKind = computed(() => DUNGEON_KINDS.find((k) => k.id === form.value.kind) || DUNGEON_KINDS[0]);
const curMode = computed(() => DUNGEON_GEN_MODES.find((m) => m.id === form.value.genMode) || DUNGEON_GEN_MODES[0]);

function pickKind(id: string): void {
  // ★ 编辑模式禁止改类型（按钮已 disabled，这里是事件兜底：防键盘/脚本绕过）
  if (props.editMode) return;
  form.value.kind = id;
  const k = DUNGEON_KINDS.find((x) => x.id === id);
  if (k && !k.subtypes.some((s) => s.id === form.value.subtype)) {
    form.value.subtype = k.subtypes[0]?.id || "";
    form.value.title = defaultTitleFor(form.value.kind, form.value.subtype);
  }
}
function pickSubtype(id: string): void {
  if (props.editMode) return;
  form.value.subtype = id;
  if (!form.value.title || form.value.title === defaultTitleFor(form.value.kind, "")) {
    form.value.title = defaultTitleFor(form.value.kind, id);
  }
  // ★ 2026-12-30：诡异副本的默认标题要跟默认诡异来源对上（此前标题「诡夜回廊」配的却是「喜鹊楼」的设定）
  if (id === "weird") form.value.title = weirdTitleFor(String(form.value.weirdOrigin || ""));
}
function pickMode(id: string): void {
  form.value.genMode = id as any;
}

/* ---------- ★ 只用预制副本：选地图集里的哪一个（2026-12-30） ----------
 * 此前这个模式没有任何选择入口：generateDungeon 固定取「类型匹配的第一个」
 * （诡异 → 永远诡夜回廊），表单里填的副本名/诡异设定根本不参与 —— 实测弹窗里
 * 副本名是「诡夜回廊」、诡异设定却是「喜鹊楼」，点生成落档的永远是诡夜回廊。 */
/** 是否显示「预制副本」选择行（编辑模式下重新生成也能换预制） */
const showPresetPicker = computed(() => curMode.value.id === "preset");
/** 新建 + 只用预制副本：信息区变成所选副本的只读预览 */
const isPresetMode = computed(() => showPresetPicker.value && !props.editMode);
/** 当前类型/子类型可用的预制：先按 类型+子类型，没匹配退到同类型，再退到全部 */
const presetChoices = computed<any[]>(() => {
  const all = (props.presets || []) as any[];
  const byKind = all.filter((p) => String(p?.kind || "story") === form.value.kind);
  const exact = byKind.filter((p) => String(p?.type || "") === form.value.subtype);
  return exact.length ? exact : byKind.length ? byKind : all;
});
const archivedSet = computed(() => new Set((props.archivedPresetIds || []).map(String)));
/** 诡异来源 → 对应标题（WEIRD_ORIGINS 里成对；对不上就用默认标题） */
function weirdTitleFor(origin: string): string {
  const o = WEIRD_ORIGINS.find((x) => x.origin === origin);
  return o ? o.title : defaultTitleFor(form.value.kind, "weird");
}
/** 选中预制 → 信息区按它回填（新建模式 = 只读预览；编辑模式只记选择，不动信息） */
function fillFromPreset(p: any): void {
  form.value.presetId = String(p?.id || "");
  if (props.editMode) return;
  form.value.title = String(p?.title || "").slice(0, 16);
  form.value.desc = String(p?.desc || "").slice(0, 60);
  if (p?.weather) form.value.weather = String(p.weather);
  if (p?.time) form.value.time = String(p.time);
  const ints = Array.isArray(p?.interacts) ? p.interacts : [];
  form.value.props = ints.slice(0, 4).map((x: any) => String(x?.kind || "")).filter(Boolean).join("、").slice(0, 80);
  const objs = Array.isArray(p?.objectives) ? p.objectives : [];
  form.value.events = String(objs[0]?.desc || "").slice(0, 80);
  const w = p?.weird;
  if (w && typeof w === "object") {
    const clamp = (v: unknown, lo: number, hi: number, dflt: number) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
    };
    form.value.weirdOrigin = String(w.setting?.origin || "").slice(0, 60);
    form.value.weirdHeart = String(w.setting?.heart || "").slice(0, 30);
    form.value.weirdTruthCount = clamp((w.truths || []).length, 1, 4, 3);
    form.value.weirdRuleCount = clamp((w.rules || []).length, 3, 6, 4);
    form.value.weirdHasBoss = !!w.boss;
    form.value.weirdMobCount = clamp((w.mobs || []).length, 0, 5, 2);
    form.value.weirdNpcCount = clamp((w.npcs || []).length, 0, 3, 1);
    const sv = Math.round(Number(w.surviveSec) || 0);
    if (sv) form.value.weirdSurviveSec = [45, 60, 90, 120].reduce((a, b) => (Math.abs(b - sv) < Math.abs(a - sv) ? b : a), 45);
  } else {
    // 诡异预制但没有诡异内容块（如只有规矩的「诡夜回廊」）→ 预览里别留着「喜鹊楼」的默认设定误导人
    const presetRules = Array.isArray(p?.rules) ? p.rules : [];
    form.value.weirdOrigin = "";
    form.value.weirdHeart = "";
    form.value.weirdTruthCount = 1;
    form.value.weirdRuleCount = Math.max(3, Math.min(6, presetRules.length || 3));
    form.value.weirdHasBoss = false;
    form.value.weirdMobCount = 0;
    form.value.weirdNpcCount = 0;
  }
}
function pickPreset(id: string): void {
  const p = presetChoices.value.find((x) => String(x?.id) === String(id));
  if (p) fillFromPreset(p);
}
/** 当前选中的不在可选清单里（刚切到这个模式 / 换了类型）→ 自动选：优先还没落档的 */
function ensurePreset(): void {
  if (curPresetIdInChoices()) return;
  const c = presetChoices.value;
  if (!c.length) return;
  fillFromPreset(c.find((p) => !archivedSet.value.has(String(p.id))) || c[0]);
}
function curPresetIdInChoices(): boolean {
  const id = String(form.value.presetId || "");
  return !!id && presetChoices.value.some((p) => String(p?.id) === id);
}
watch([presetChoices, showPresetPicker], () => { if (showPresetPicker.value) ensurePreset(); }, { immediate: true });
const presetHint = computed(() =>
  props.editMode
    ? "整张【🔁 重新生成副本】时换成这个预制副本（保存修改不会动当前地图）"
    : "此模式不生成内容：直接把选中的预制副本落档，下面的信息是它的只读预览。标「已落档」的在储存位里已有一份，再点生成不会重复落档。",
);
/** 所选预制的**真实**规模（下拉框只能选 3~6 / 0~5，预制可能超出 → 这里给准数） */
const curPresetSummary = computed(() => {
  const p = presetChoices.value.find((x) => String(x?.id) === String(form.value.presetId || "")) as any;
  if (!p) return "";
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const w = p.weird;
  if (w && typeof w === "object") {
    return `BOSS：${w.boss?.name || "无"} · 野怪 ${n(w.mobs)} 组 · NPC ${n(w.npcs)} · 真相 ${n(w.truths)} · 规则 ${Math.max(n(p.rules), n(w.rules))}`;
  }
  return [n(p.interacts) ? `交互点 ${n(p.interacts)}` : "", n(p.rules) ? `规则 ${n(p.rules)}` : "", n(p.objectives) ? `目标 ${n(p.objectives)}` : ""].filter(Boolean).join(" · ");
});

const titlePlaceholder = computed(() => defaultTitleFor(form.value.kind, form.value.subtype));

/* ---------- ★ 诡异设定区（2026-12-15，诡异副本专用） ---------- */
/** ★ 2026-12-28 编辑模式下「副本类型 / 子类型」**不可切换**的说明（实测调研结论）：
 *  这两个字段决定的东西远不止一个标签 ——
 *   · kind：储存位名额（空间副本不占位）、索引条目分类、载具绑定与空间映射表、生成时的危险度基准；
 *   · subtype：诡异副本要整套 spec.weird（设定/真相/boss/怪/规则/结局/剧情），生成时的提示词与构图约束。
 *  而「保存修改」只改信息、**不动地图本体**（地图/实体/互动点是按生成时的类型产出的）。
 *  改类型会让副本内容与类型对不上：story→space 变成不占名额却没有空间映射与载具绑定；
 *  quest→weird 变成诡异却没有诡异设定与结算数据 → 进去就是残缺副本。
 *  所以编辑模式一律禁用并**明确告知**，不再出现「点了保存、再进去没变化」的静默失败。
 *  要换类型 → 重新生成一个副本。 */
const LOCKED_KIND_HINT = "🔒 生成后不可切换（地图内容按生成时的类型产出，改了会副本残缺）。要换类型请重新生成副本。";
/** ★ 2026-12-28 编辑模式下的生成方式说明：genMode 是「下次重新生成时用」，不是「当前副本已是这个模式」。
 *  用户实测踩坑：把预制副本的生成方式存成「AI 原型图」→ 以为副本变成 AI 原型图了 →
 *  点「重新生成并切图」报错（那个副本根本没有设计单与原型图）。这里把语义讲清。 */
const genModeHint = computed(() =>
  props.editMode
    ? `下次【重新生成】时使用 · 保存后不会改动当前地图（当前副本是「${actualSourceLabel.value}」生成的）`
    : curMode.value.hint
);
const isWeird = computed(() => form.value.subtype === "weird");
/** ★ 2026-12-28 实际来源的可读名 + 「重新生成并切图」能不能用。
 *  只有「AI 原型图」产出的副本才有设计单 + 原型图可以**只换图**；
 *  预制/样例/兜底/AI 现场生成的副本点这个按钮，后端只会报「没有保存设计单」——
 *  用户实测踩到（把预制副本的生成方式存成「AI 原型图」后点按钮报错）。
 *  这里提前禁用并说清该走哪个入口，不再让用户点了才知道不行。 */
const SOURCE_LABEL: Record<string, string> = {
  preset: "预制", sample: "样例图", agent: "AI 生成", mixed: "混合", fallback: "兜底",
};
const actualSourceLabel = computed(() => SOURCE_LABEL[String(props.actualSource || "")] || "未知");
/** 能否只换图：有原型图 = 这副本确实是 AI 原型图产出的（原型图读不到也按不可用处理，避免点了才报错） */
const canRegenProto = computed(() => !!props.protoImage);
const regenProtoBlockHint = computed(() =>
  `这个副本是「${actualSourceLabel.value}」生成的，没有 AI 设计单与原型插画，不能只换图。` +
  `要换成 AI 原型图：点旁边的【🔁 重新生成副本】（按上面选的生成方式整张重做）。`
);
/** ★ 绑定载具名（摘要用） */
const boundVehicleName = computed(() => {
  const v = (props.vehicleOptions || []).find((x: any) => String(x?.id) === String(form.value.boundVehicleId || ""));
  return v ? String(v.name || "") : "";
});
/** 来源与心结**成对**（避免"喜鹊楼等一个不会来的人"这种语义错位） */
const originOptions = computed(() => WEIRD_ORIGINS.map((o) => ({ id: o.id, label: o.title, origin: o.origin, heart: o.heart })));
function pickWeirdOrigin(id: string): void {
  if (!id) return;
  const o = WEIRD_ORIGINS.find((x) => x.id === id);
  if (!o) return;
  form.value.weirdOrigin = o.origin;
  form.value.weirdHeart = o.heart;
  // ★ 2026-12-30：标题还是「自动来的」（默认标题 / 某个来源自带的标题）→ 跟着换；
  //   玩家自己起的名字不动
  const autoTitle = !form.value.title
    || form.value.title === defaultTitleFor(form.value.kind, form.value.subtype)
    || WEIRD_ORIGINS.some((x) => x.title === form.value.title);
  if (autoTitle) form.value.title = o.title;
}

/** ★ 骰子：AI 填表优先（2026-12-16）；失败（欠费/报错）已由调用方 toast 原因 → 本地素材池兜底 */
const diceBusy = ref(false);
async function onRoll(): Promise<void> {
  if (diceBusy.value) return;
  // ★ 只用预制副本：骰子 = 在可选的预制里随机挑一个（优先还没落档的），不走 AI
  if (isPresetMode.value) {
    const c = presetChoices.value;
    if (!c.length) return;
    const fresh = c.filter((p) => !archivedSet.value.has(String(p.id)));
    const pool = fresh.length ? fresh : c;
    fillFromPreset(pool[Math.floor(Math.random() * pool.length)]);
    return;
  }
  if (typeof props.diceFn === "function") {
    diceBusy.value = true;
    try {
      // ★ 必须把当前表单传出去（2026-12-17）：否则 App.vue 收到 undefined →
      //   发给宿主的 prompt 为空 → AI 骰子与用户提示词无关
      const rolled = await props.diceFn(form.value);
      if (rolled && Object.keys(rolled).length) {
        // ★ 用户已填的提示词是核心（2026-12-17）：AI 骰子只围绕它生成其它字段，
        //   **不能把它自己出的 prompt 覆盖回去**（否则玩家输入被丢掉）。
        const userPrompt = String(form.value.prompt || "").trim();
        form.value = { ...form.value, ...rolled };
        if (userPrompt) form.value.prompt = userPrompt;
        return;
      }
    } finally {
      diceBusy.value = false;
    }
  }
  form.value = rollDungeonForm(form.value);
  // ★ 本地骰兜底：提示词留空时用已填内容拼一份（AI 骰子成功时 prompt 由 AI 出）
  if (!form.value.prompt) {
    const bits = [form.value.desc, form.value.props && `场景中有：${form.value.props}`, form.value.events && `痕迹：${form.value.events}`].filter(Boolean);
    form.value.prompt = bits.join("；").slice(0, 200);
  }
}

/** ★ 重新生成并切图（编辑模式） */
async function runRegenProto(): Promise<void> {
  if (typeof props.onRegenProto !== "function") return;
  // ★ 出错不关弹窗（2026-12-17）：保留上下文，让 toast 的原因看得见
  await props.onRegenProto();
}

/** ★ 整张重新生成（2026-12-28 用户要求：「你倒是提供重新生成的按钮啊」）：
 *  破坏性操作（覆盖当前地图与内容）→ 按钮内二次确认：第一次点只变文案，再点一次才发事件。
 *  不用 window.confirm（弹窗里会被 iframe 吞掉/风格不统一）。 */
const regenWholeArmed = ref(false);
let regenWholeTimer = 0;
function runRegenWhole(): void {
  if (!regenWholeArmed.value) {
    regenWholeArmed.value = true;
    window.clearTimeout(regenWholeTimer);
    regenWholeTimer = window.setTimeout(() => { regenWholeArmed.value = false; }, 4000);
    return;
  }
  regenWholeArmed.value = false;
  window.clearTimeout(regenWholeTimer);
  const t = String(form.value.title || "").trim() || titlePlaceholder.value;
  emit("regen-whole", { ...form.value, title: t });
}

/** ★ 重新生成地图 json（编辑模式） */
async function runRegenMap(): Promise<void> {
  if (typeof props.onRegenMap !== "function") return;
  await props.onRegenMap();
}

/** 生成状态：BOSS 有无 / 是谁 */
const bossText = computed(() => {
  const rows = (props.npcRows || []) as any[];
  const b = rows.find((r) => r?.kind === "boss");
  return b && b.name ? b.name : "无";
});
const mobCount = computed(() => (props.npcRows || []).filter((r: any) => r?.kind === "mob").length);
const npcCount = computed(() => (props.npcRows || []).filter((r: any) => r?.kind === "npc").length);

/* ★ 2026-12-18：副本**实际内容**统计（来自 App.vue 的 dungeonContentStatsOf）
   ——之前只统计诡异块（spec.weird）→ 空间/剧情副本永远「BOSS：无 野怪 0 · NPC 0」，
   可副本里明明有 AI 设计的 NPC / 物件（用户实测：「写着无 boss 但是有」）。 */
const statMobs = computed(() => Number(props.contentStats?.mobs ?? mobCount.value));
const statNpcs = computed(() => Number(props.contentStats?.npcs ?? npcCount.value));
const statProps = computed(() => Number(props.contentStats?.props ?? 0));
/** 副本里实际会出现的东西（名字列表） */
const contentNames = computed<string[]>(() => {
  const st = props.contentStats;
  const out: string[] = [];
  const push = (label: string, names: any) => {
    for (const n of Array.isArray(names) ? names : []) out.push(`${label}：${n}`);
  };
  if (st) {
    push("野怪", st.mobNames);
    push("NPC", st.npcNames);
    push("物件", st.propNames);
  }
  return out;
});

function submit(): void {
  const t = String(form.value.title || "").trim() || titlePlaceholder.value;
  emit("generate", { ...form.value, title: t });
}
</script>

<template>
  <div class="dgm" :class="{ 'dgm--full': fullscreen }" :style="fullscreen ? undefined : { transform: `translate(${pos.x}px, ${pos.y}px)` }">
    <div class="dgm__head" @pointerdown="onHeadDown" @pointermove="onHeadMove" @pointerup="onHeadUp" @pointercancel="onHeadUp">
      <span class="dgm__title">{{ editMode ? "修改副本" : "生成新副本" }}</span>
      <span class="dgm__drag" title="按住拖动">⠿</span>
      <button class="dgm__x" :title="fullscreen ? '退出全屏' : '全屏显示'" @pointerdown.stop @click="toggleFull">{{ fullscreen ? "◱" : "⛶" }}</button>
      <button class="dgm__x" title="关闭" @pointerdown.stop @click="emit('close')">×</button>
    </div>

    <div class="dgm__body">
      <!-- ① 副本类型 -->
      <div class="dgm__row">
        <span class="dgm__k">副本类型</span>
        <span class="dgm__opts">
          <button
            v-for="k in DUNGEON_KINDS"
            :key="k.id"
            class="dgm__opt"
            :class="{ 'dgm__opt--on': form.kind === k.id, 'dgm__opt--locked': editMode }"
            :disabled="editMode"
            :title="editMode ? LOCKED_KIND_HINT : ''"
            @click="pickKind(k.id)"
          >
            {{ k.label }}
          </button>
        </span>
        <span class="dgm__hint">{{ editMode ? LOCKED_KIND_HINT : curKind.hint }}</span>
      </div>

      <!-- ② 子类型 -->
      <div class="dgm__row">
        <span class="dgm__k">子类型</span>
        <span class="dgm__opts dgm__opts--wrap">
          <button
            v-for="s in curKind.subtypes"
            :key="s.id"
            class="dgm__opt dgm__opt--sm"
            :class="{ 'dgm__opt--on': form.subtype === s.id, 'dgm__opt--locked': editMode }"
            :disabled="editMode"
            :title="editMode ? LOCKED_KIND_HINT : ''"
            @click="pickSubtype(s.id)"
          >
            {{ s.label }}
          </button>
        </span>
        <span v-if="editMode" class="dgm__hint dgm__hint--warn">{{ LOCKED_KIND_HINT }}</span>
      </div>

      <!-- ③ 生成方式 -->
      <div class="dgm__row">
        <span class="dgm__k">生成方式</span>
        <span class="dgm__opts dgm__opts--wrap">
          <button v-for="m in DUNGEON_GEN_MODES" :key="m.id" class="dgm__opt dgm__opt--sm" :class="{ 'dgm__opt--on': form.genMode === m.id }" :title="m.hint" @click="pickMode(m.id)">
            {{ m.label }}<i v-if="m.cost === 'image'" class="dgm__cost">图</i><i v-else-if="m.cost === 'llm'" class="dgm__cost dgm__cost--llm">AI</i>
          </button>
        </span>
        <span class="dgm__hint">{{ genModeHint }}</span>
      </div>

      <!-- ★ 只用预制副本：选地图集里的哪一个（2026-12-30）——此前固定取「类型匹配的第一个」，没有选择入口 -->
      <div v-if="showPresetPicker" class="dgm__row">
        <span class="dgm__k">预制副本</span>
        <span class="dgm__opts dgm__opts--wrap">
          <button
            v-for="p in presetChoices"
            :key="String(p?.id)"
            class="dgm__opt dgm__opt--sm"
            :class="{ 'dgm__opt--on': String(p?.id) === String(form.presetId || '') }"
            :title="String(p?.desc || '')"
            @click="pickPreset(String(p?.id))"
          >
            {{ p?.title }}<i v-if="archivedSet.has(String(p?.id))" class="dgm__cost">已落档</i>
          </button>
          <span v-if="!presetChoices.length" class="dgm__hint">地图集里没有这个类型的预制副本（maps/dungeon/index.json）</span>
        </span>
        <span class="dgm__hint">{{ presetHint }}<b v-if="curPresetSummary" class="dgm__sum2"> ｜ {{ curPresetSummary }}</b></span>
      </div>

      <!-- 只用预制副本（新建）：下面两项是所选副本的只读预览（fieldset[disabled] 一把全禁） -->
      <fieldset class="dgm__fs" :disabled="isPresetMode">
      <!-- ④ 副本信息 -->
      <div class="dgm__row">
        <span class="dgm__k">副本信息</span>
        <span class="dgm__fields">
          <label class="dgm__field">
            <span>副本名</span>
            <input v-model="form.title" type="text" :placeholder="titlePlaceholder" maxlength="16" />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>背景</span>
            <input v-model="form.desc" type="text" placeholder="一句话背景（会写进生成提示词）" maxlength="60" />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>里面有什么物件</span>
            <input v-model="form.props" type="text" placeholder="如：锈蚀的铁笼、翻倒的兽箱、石块火塘（骰子会自动填）" maxlength="80" />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>有什么事件 / 痕迹</span>
            <input v-model="form.events" type="text" placeholder="如：地上留着新鲜的车辙印，有人刚来过（骰子会自动填）" maxlength="80" />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>副本提示词(影响骰子)<span class="dgm__opt">（可选）</span></span>
            <textarea
              v-model="form.prompt"
              class="dgm__ta"
              rows="2"
              maxlength="200"
              placeholder="核心创意/氛围/要求。留空=AI 自拟；填了=AI 以它为核心生成其它字段。生成后可在「修改」里查看和改。"
            ></textarea>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>天气</span>
            <select v-model="form.weather">
              <option v-for="w in ['阴', '雨', '雾', '雪', '晴', '沙尘']" :key="w" :value="w">{{ w }}</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>时段</span>
            <select v-model="form.time">
              <option v-for="t in ['清晨', '正午', '黄昏', '夜', '深夜']" :key="t" :value="t">{{ t }}</option>
            </select>
          </label>
          <!-- ★ 背景图视角类型（2026-12-22 副本背景图.设计.md）：决定 AI 原型插画的机位/投影 -->
          <label class="dgm__field dgm__field--sm">
            <span>视角类型<span class="dgm__opt">（影响背景图）</span></span>
            <select v-model="form.viewType">
              <option v-for="v in DUNGEON_VIEW_TYPES" :key="v.value" :value="v.value" :title="v.prompt">{{ v.label }}</option>
            </select>
          </label>
          <label v-if="form.kind === 'space'" class="dgm__field dgm__field--wide">
            <span>绑定载具<span class="dgm__opt">（可选，含其他角色的车）</span></span>
            <select v-model="form.boundVehicleId">
              <option value="">不绑定（可直接进入）</option>
              <option v-for="v in vehicleOptions || []" :key="v.id" :value="v.id">
                {{ v.name }}{{ v.ownerName ? `（${v.ownerName}）` : "" }}
              </option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>危险度</span>
            <select v-model="form.risk">
              <option value="safe">安全</option>
              <option value="danger">高危</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>强度</span>
            <select v-model.number="form.dangerLv">
              <option :value="1">1</option>
              <option :value="2">2</option>
              <option :value="3">3</option>
            </select>
          </label>
        </span>
      </div>

      <!-- ★ 编辑模式专属：原型图 / 重生成 / 生成状态 / NPC（2026-12-16） -->
      <div v-if="editMode" class="dgm__row dgm__row--col dgm__edit">
        <span class="dgm__k">生成状态与重生成</span>
        <div class="dgm__proto">
          <img v-if="protoImage" class="dgm__proto-img" :src="protoImage" alt="原型插画" />
          <div v-else class="dgm__proto-img dgm__proto-img--none">无图</div>
          <div class="dgm__proto-info">
            <div class="dgm__proto-t">原型插画（16:9）</div>
            <div class="dgm__proto-hint">
              {{ protoImage ? "重新生成会换一张原型插画 → 重新切图 → 整张地图外观更新" : regenProtoBlockHint }}
            </div>
            <button
              class="dgm__btn"
              :disabled="regenBusy || !canRegenProto"
              :title="canRegenProto ? '' : regenProtoBlockHint"
              @click="runRegenProto"
            >
              {{ regenBusy ? "生成中…" : "🎨 重新生成并切图" }}
            </button>
            <!-- ★ 2026-12-28：整张重新生成（任何来源都能用；破坏性 → 按钮内二次确认） -->
            <button
              class="dgm__btn dgm__btn--main"
              :disabled="regenBusy"
              :title="`按上面选的生成方式整张重做这个副本，覆盖当前地图与内容`"
              @click="runRegenWhole"
            >
              {{ regenWholeArmed ? "⚠ 再点一次确认（覆盖当前地图）" : "🔁 重新生成副本" }}
            </button>
          </div>
        </div>

        <div class="dgm__stat">
          <span class="dgm__stat-i">BOSS：{{ bossText }}</span>
          <span class="dgm__stat-i">野怪 {{ statMobs }} · NPC {{ statNpcs }} · 物件 {{ statProps }}</span>
        </div>

        <!-- ★ 2026-12-18：副本里**实际有什么**（数字 + 名字）——之前只统计诡异块，
             空间/剧情副本永远 0/0/0，与副本里看到的 NPC/物件对不上。 -->
        <div v-if="contentNames.length" class="dgm__stat-list">
          <div v-for="(n, i) in contentNames" :key="i" class="dgm__stat-li">{{ n }}</div>
        </div>

        <div class="dgm__ops">
          <button class="dgm__btn" :disabled="regenBusy" @click="runRegenMap">🗺 重新生成地图 json</button>
          <button class="dgm__btn" @click="emit('open-npc')">👥 副本内容（{{ (npcRows || []).length }}）</button>
        </div>
      </div>

      <!-- ★ 诡异设定区（诡异副本专用，2026-12-15） -->
      <div v-if="isWeird" class="dgm__row dgm__row--weird">
        <span class="dgm__k">诡异设定</span>
        <span class="dgm__fields">
          <label class="dgm__field dgm__field--wide">
            <span>诡异来源<span class="dgm__opt">（可自由填写）</span></span>
            <input
              v-model="form.weirdOrigin"
              type="text"
              maxlength="60"
              placeholder="如：千年柳树精吸食村民魂气成精（AI 骰子/你的提示词会填这里）"
            />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>心结（她要什么）</span>
            <input v-model="form.weirdHeart" type="text" maxlength="30" />
          </label>
          <label class="dgm__field dgm__field--wide">
            <span>常用来源<span class="dgm__opt">（点一下填进上面）</span></span>
            <select :value="''" @change="pickWeirdOrigin(($event.target as HTMLSelectElement).value)">
              <option value="">— 选一个快捷填入 —</option>
              <option v-for="o in originOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>真相碎片</span>
            <select v-model.number="form.weirdTruthCount">
              <option :value="1">1</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>规则条数</span>
            <select v-model.number="form.weirdRuleCount">
              <option :value="3">3</option><option :value="4">4</option><option :value="5">5</option><option :value="6">6</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>野怪数</span>
            <select v-model.number="form.weirdMobCount">
              <option :value="0">0</option><option :value="1">1</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option><option :value="5">5</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>NPC 数</span>
            <select v-model.number="form.weirdNpcCount">
              <option :value="0">0</option><option :value="1">1</option><option :value="2">2</option><option :value="3">3</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm">
            <span>存活计时</span>
            <select v-model.number="form.weirdSurviveSec">
              <option :value="45">45 秒</option><option :value="60">60 秒</option><option :value="90">90 秒</option><option :value="120">120 秒</option>
            </select>
          </label>
          <label class="dgm__field dgm__field--sm dgm__field--check">
            <span>有 boss</span>
            <input v-model="form.weirdHasBoss" type="checkbox" />
          </label>
        </span>
        <span class="dgm__hint">诡异副本的玩法不是清怪，是**遵守忌讳活着出去**：设定 → 规则 → 实体 → 剧情 → 结局（SSS~D）。</span>
      </div>
      </fieldset>

      <!-- 摘要 -->
      <div class="dgm__sum">
        <span class="dgm__k">摘要</span>
        <span>{{ curKind.label }} · {{ curKind.subtypes.find((s) => s.id === form.subtype)?.label || form.subtype }} · {{ curMode.label }} · {{ form.title || titlePlaceholder }} · {{ form.weather }}{{ form.time }} · {{ form.risk === 'danger' ? '高危' : '安全' }} · 强度{{ form.dangerLv }}</span>
        <span v-if="form.props" class="dgm__sum2">物件：{{ form.props }}</span>
        <span v-if="form.events" class="dgm__sum2">事件：{{ form.events }}</span>
        <span v-if="form.kind === 'space'" class="dgm__sum2">
          绑定载具：{{ boundVehicleName || "不绑定（可直接进入）" }}
        </span>
        <span v-if="isWeird" class="dgm__sum2">诡异：{{ form.weirdHeart }} · 真相{{ form.weirdTruthCount }} · 规则{{ form.weirdRuleCount }} · 怪{{ form.weirdMobCount }} · NPC{{ form.weirdNpcCount }}{{ form.weirdHasBoss ? " · 有boss" : "" }}</span>
      </div>
    </div>

    <div class="dgm__foot">
      <span class="dgm__busy" v-if="busy">{{ busyText || "生成中…" }}</span>
      <button class="dgm__btn dgm__btn--dice" :title="isWeird ? '诡异骰：一键随机来源 / 心结 / 真相数 / 规则数 / 有无 boss / 怪数 / NPC 数' : '随机填充副本名 / 背景 / 物件 / 事件 / 天气时段'" :disabled="busy || diceBusy" @click="onRoll">🎲 {{ diceBusy ? "AI 骰子中…" : isWeird ? "诡异骰" : "随机填充" }}</button>
      <button class="dgm__btn" @click="emit('close')">取消</button>
      <button class="dgm__btn dgm__btn--main" :disabled="busy" @click="submit">{{ editMode ? "保存修改" : "开始生成" }}</button>
    </div>
  </div>
</template>

<style scoped>
.dgm {
  position: fixed;
  left: 50%;
  top: 50%;
  margin-left: -300px;
  margin-top: -220px;
  width: 600px;
  max-width: 92vw;
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  background: rgba(16, 18, 24, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
  z-index: 60;
}
.dgm--full {
  left: 0;
  top: 0;
  margin: 0;
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  border-radius: 0;
}
.dgm__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  cursor: grab;
  user-select: none;
}
.dgm__head:active { cursor: grabbing; }
.dgm__title { font-size: 13px; color: var(--cd-gold-hi); font-weight: 600; }
.dgm__drag { font-size: 12px; color: #5c6a78; }
.dgm__x {
  margin-left: auto;
  font-size: 12px;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #cfd8e3;
  cursor: pointer;
}
.dgm__x + .dgm__x { margin-left: 0; }
.dgm__body { padding: 12px; overflow: auto; display: flex; flex-direction: column; gap: 10px; }
.dgm__row { display: flex; flex-direction: column; gap: 6px; }
.dgm__k { font-size: 12px; color: #9fb4c8; }
.dgm__opts { display: flex; gap: 6px; }
.dgm__opts--wrap { flex-wrap: wrap; }
.dgm__opt {
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #dfe8f0;
  cursor: pointer;
}
.dgm__opt--sm { padding: 4px 9px; font-size: 11px; }
.dgm__opt--on { background: rgba(184,146,95,0.16); border-color: rgba(184,146,95,0.35); color: var(--cd-gold-hi); }
/* ★ 编辑模式下类型/子类型被锁：禁用态要看得出「不可点」（不是坏掉，是有意锁） */
.dgm__opt--locked { cursor: not-allowed; opacity: 0.55; }
.dgm__opt--locked.dgm__opt--on { opacity: 0.9; }
.dgm__hint--warn { color: #ffb37a; }
.dgm__cost { font-style: normal; font-size: 9px; margin-left: 4px; color: #7ed07e; }
.dgm__cost--llm { color: #9fc4ff; }
.dgm__hint { font-size: 11px; color: #7d8b99; line-height: 1.5; }
.dgm__fields { display: flex; flex-wrap: wrap; gap: 8px; }
.dgm__field { display: flex; flex-direction: column; gap: 3px; }
.dgm__field > span { font-size: 11px; color: #7d8b99; }
.dgm__field--wide { flex: 1 1 220px; }
.dgm__field--sm { flex: 0 0 84px; }
.dgm__field--check { flex: 0 0 70px; align-items: flex-start; }
.dgm__field--check input { width: 16px; height: 16px; }
/* ★ 诡异设定区（2026-12-15） */
.dgm__row--weird {
  background: rgba(125, 75, 191, 0.1);
  border: 1px solid rgba(160, 110, 220, 0.32);
  border-radius: 6px;
  padding: 8px;
}
.dgm__field input, .dgm__field select {
  font-size: 12px;
  padding: 4px 6px;
  background: rgba(0, 0, 0, 0.35);
  color: #dfe8f0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 4px;
}
.dgm__sum {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: #8fa3b5;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 5px;
  padding: 6px 8px;
}
.dgm__sum2 { color: #9fb4c8; }
.dgm__ta { width: 100%; resize: vertical; font-size: 12px; padding: 6px 8px; background: rgba(0, 0, 0, 0.35); color: #dfe8f0; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px; }
.dgm__opt { color: #7d8b99; font-weight: 400; font-size: 11px; }
.dgm__row--col { display: flex; flex-direction: column; align-items: stretch; gap: 4px; }
.dgm__edit { gap: 6px; }
.dgm__proto { display: flex; gap: 10px; align-items: flex-start; }
.dgm__proto-img { width: 180px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.14); background: #000; }
.dgm__proto-img--none { height: 100px; display: flex; align-items: center; justify-content: center; color: #6f7d8b; font-size: 11px; }
.dgm__proto-info { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.dgm__proto-t { color: var(--cd-gold-hi); font-weight: 600; }
.dgm__proto-hint { color: #8fa0b0; font-size: 11px; max-width: 260px; }
.dgm__stat { display: flex; gap: 12px; flex-wrap: wrap; }
.dgm__stat-i { color: #cfe3ff; font-size: 12px; }
.dgm__ops { display: flex; gap: 6px; flex-wrap: wrap; }
.dgm__btn--dice { border-color: rgba(159, 196, 255, 0.45); color: #cfe3ff; }
.dgm__btn--dice:hover:not(:disabled) { background: rgba(90, 155, 255, 0.28); }
/* ★ 只用预制副本时的只读预览包裹层：不参与布局（保持各行为 flex 直接子项），只负责一把禁用里面全部控件 */
.dgm__fs { display: contents; border: 0; margin: 0; padding: 0; min-width: 0; }
.dgm__fs[disabled] .dgm__field { opacity: .78; }
.dgm__foot { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-top: 1px solid rgba(255, 255, 255, 0.1); }
.dgm__busy { font-size: 11px; color: var(--cd-gold-hi); margin-right: auto; }
.dgm__btn {
  font-size: 12px;
  padding: 5px 14px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.07);
  color: #dfe8f0;
  cursor: pointer;
}
.dgm__btn--main { background: rgba(184,146,95,0.16); border-color: rgba(184,146,95,0.35); color: var(--cd-gold-hi); }
.dgm__btn:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
