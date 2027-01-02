<script setup lang="ts">
/**
 * SelectScreen.vue — 末日车队 · 选人界面（复刻 field-survival 选人阶段）
 * ============================================================
 * ★ 2026-12-04 黑屏整改：原 ConvApp 无阶段门槛、initConvoy 零调用，
 *   --conn 下没 segment 画布永远画近黑渐变 → 「一整个黑屏」。
 *   本组件把 fs 的 select 阶段完整复刻过来：
 *     · 三组多选 chips（友方/观战/敌对，排除用户角色 roleType==="player"）
 *     · 选人数据持久化（t_plugin_session_data.role_selection + 跨会话 + localStorage 兜底）
 *     · 开始游戏 → sendTick("start", {selections}) → 宿主翻 phase=playing
 *   车队适配：标题/提示文案改车队语义；地图集条换成车队 tbg 设定包状态。
 */
import { reactive, ref, watch, computed, onMounted } from "vue";
import { sendTick } from "../bridge";
import { resolveAssetPath } from "../assets";
import { envInfo } from "../storyMap";
import toonflowJsApi from "../toonflowJsApi";
import { loadConvoyPack } from "./tbgPack";

const props = defineProps({
  /** 宿主推送的 state.roles（RoleOption[]） */
  roles: { type: Array, default: () => [] },
  /** 宿主推送的 phase（select/playing/over） */
  phase: { type: String, default: "" },
});

/* ---------------- 角色表 ---------------- */
/** 选人面板可选角色 = 全部角色 − 用户角色（roleType === "player"），与 fs 修复①同口径 */
const selectableRoles = computed(() =>
  (props.roles || []).filter((r) => String(r?.roleType) !== "player"),
);

const participants = reactive<string[]>([]);
const spectators = reactive<string[]>([]);
const enemies = reactive<string[]>([]);

function toggle(arr: string[], id: string) {
  const i = arr.indexOf(id);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(id);
}

function roleAvatar(r: any): string {
  const p = r?.avatarPath || "";
  if (!p) return "";
  return resolveAssetPath(p);
}

/* ============================================================
   选人数据持久化（复刻 fs：会话级 + 跨会话 + localStorage 三层）
   ============================================================ */
const ROLE_SEL_KEY = "role_selection";
const ROLE_SEL_ALL_KEY = "role_selection_all";
const ROLE_SEL_LS_KEY = "cv_role_selection";
interface RoleSelection { participants: string[]; spectators: string[]; enemies: string[]; }
let savedRoleSelection: RoleSelection | null = null;
const roleSelRestored = ref(false);

function hasHostPluginData(): boolean {
  try { return window.parent !== window; } catch { return false; }
}
function envSafe(): { storyId: string; storyName: string; runtime: string } {
  try {
    const e = envInfo() as any;
    return { storyId: String(e?.storyId || ""), storyName: String(e?.storyName || ""), runtime: String(e?.runtime || "") };
  } catch { return { storyId: "", storyName: "", runtime: "" }; }
}
function storyScopedKey(base: string): string {
  const e = envSafe();
  const story = e.storyId || e.storyName;
  return story ? `${base}:${story}` : base;
}
function asIdList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === "string" ? x : x == null ? "" : String(x))).filter(Boolean);
}
function normalizeRoleSelection(v: unknown): RoleSelection | null {
  if (!v || typeof v !== "object") return null;
  const o = v as any;
  const shaped = Array.isArray(o.participants) || Array.isArray(o.spectators) || Array.isArray(o.enemies);
  if (!shaped) return null;
  return { participants: asIdList(o.participants), spectators: asIdList(o.spectators), enemies: asIdList(o.enemies) };
}

async function loadRoleSelection(): Promise<void> {
  let raw: unknown = null;
  if (hasHostPluginData()) {
    const api = (window as any).__TFAPI__ || toonflowJsApi;
    try { raw = await api?.pluginData?.get?.(ROLE_SEL_KEY); } catch (e) { console.warn("[convoy] 读 role_selection 失败:", e); }
    if (raw == null) {
      try { raw = await api?.pluginData?.get?.(storyScopedKey(ROLE_SEL_ALL_KEY), "all"); } catch (e) { console.warn("[convoy] 读 role_selection_all 失败:", e); }
    }
  }
  if (raw == null) {
    try {
      const s = localStorage.getItem(storyScopedKey(ROLE_SEL_LS_KEY));
      raw = s ? JSON.parse(s) : null;
    } catch { raw = null; }
  }
  savedRoleSelection = normalizeRoleSelection(raw);
  applyRoleSelection();
}

function applyRoleSelection(): void {
  const valid = new Set(selectableRoles.value.map((r) => String(r.id)));
  if (!valid.size) return; // 角色表未到 → 等 watch(selectableRoles) 补套
  const sel = savedRoleSelection;
  const pick = (ids: string[]) => (sel ? ids.filter((id) => valid.has(id)) : []);
  const p = pick(sel?.participants || []);
  const sp = pick(sel?.spectators || []);
  const en = pick(sel?.enemies || []);
  participants.splice(0, participants.length, ...p);
  spectators.splice(0, spectators.length, ...sp);
  enemies.splice(0, enemies.length, ...en);
  roleSelRestored.value = !!(p.length || sp.length || en.length);
  if (roleSelRestored.value) {
    console.info(`[convoy] 选人数据回填完成：友方${p.length} / 观战${sp.length} / 敌对${en.length}`);
  }
}

async function saveRoleSelection(): Promise<void> {
  const sel: RoleSelection = {
    participants: [...participants],
    spectators: [...spectators],
    enemies: [...enemies],
  };
  savedRoleSelection = normalizeRoleSelection(sel);
  try { localStorage.setItem(storyScopedKey(ROLE_SEL_LS_KEY), JSON.stringify(sel)); } catch { /* ignore */ }
  if (!hasHostPluginData()) {
    console.info("[convoy] 独立模式：选人数据仅存 localStorage", sel);
    return;
  }
  const api = (window as any).__TFAPI__ || toonflowJsApi;
  void Promise.all([
    api.pluginData.set(ROLE_SEL_KEY, sel).catch((e: unknown) => console.warn("[convoy] 存 role_selection 失败:", e)),
    api.pluginData
      .set(storyScopedKey(ROLE_SEL_ALL_KEY), { ...sel, story: envSafe().storyName, updatedAt: Date.now() }, "all")
      .catch((e: unknown) => console.warn("[convoy] 存 role_selection_all 失败:", e)),
  ]);
}

/* ---------------- 开始游戏 ---------------- */
const starting = ref(false);
const startHint = ref("");
let startTimerSlow = 0;
let startTimerFail = 0;
function clearStartTimers() {
  if (startTimerSlow) { window.clearTimeout(startTimerSlow); startTimerSlow = 0; }
  if (startTimerFail) { window.clearTimeout(startTimerFail); startTimerFail = 0; }
}

function startGame() {
  if (starting.value) return;
  starting.value = true;
  void saveRoleSelection(); // 不 await：落库是后台动作
  sendTick("start", {
    selections: {
      participants: [...participants],
      spectators: [...spectators],
      enemies: [...enemies],
    },
  });
  startTimerSlow = window.setTimeout(() => {
    if (starting.value) startHint.value = "宿主响应较慢（正在开局建队），请稍候…";
  }, 8000);
  startTimerFail = window.setTimeout(() => {
    if (!starting.value) return;
    starting.value = false;
    startHint.value = "开始超时：宿主未返回 /plugin/tick(start) 响应，请检查服务端与插件会话后重试";
  }, 20000);
}

/** phase 翻到 playing（宿主回包）→ 复位按钮/计时器 */
watch(
  () => props.phase,
  (p) => {
    if (p === "playing") {
      starting.value = false;
      clearStartTimers();
      startHint.value = "";
    }
  },
);

/* ---------------- 角色表晚到补套（与 fs 同口径） ---------------- */
watch(
  selectableRoles,
  (list) => {
    if (!list.length) return;
    if (participants.length || spectators.length || enemies.length) return;
    applyRoleSelection();
  },
  { immediate: true },
);

/* ---------------- 运行环境 + 车队设定包状态 ---------------- */
const env = reactive({ runtime: "", storyName: "" });
const pack = reactive({ phase: "loading" as string, templates: 0, vehicles: 0 });

onMounted(async () => {
  const e = envSafe();
  env.runtime = e.runtime;
  env.storyName = e.storyName;
  void loadRoleSelection();
  try {
    const p = await loadConvoyPack();
    if (p) {
      pack.phase = "ready";
      pack.templates = (p.maps?.templates || []).length;
      pack.vehicles = (p.vehicles || []).length;
    } else {
      pack.phase = "miss";
    }
  } catch {
    pack.phase = "miss";
  }
});
</script>

<template>
  <section class="select">
    <header class="select__head">
      <h2>🚚 末日车队</h2>
      <p>选择友方 / 观战 / 敌对角色，然后点击开始游戏</p>
      <p v-if="roleSelRestored" class="select__restored">
        ↩ 已回填上次选择（可直接开始，或继续调整）
      </p>
      <div class="env-bar" :class="'env-bar--' + pack.phase">
        <span class="env-bar__item">
          <b>{{ env.runtime === 'host' ? '宿主' : 'Debug(--conn)' }}</b>
          <i>{{ env.storyName || '故事未就绪' }}</i>
        </span>
        <span class="env-bar__item">
          <b>车队设定包</b>
          <i v-if="pack.phase === 'ready'">已加载（{{ pack.templates }} 模板 / {{ pack.vehicles }} 载具）</i>
          <i v-else-if="pack.phase === 'loading'">加载中…</i>
          <i v-else>未找到（内置兜底）</i>
        </span>
      </div>
    </header>

    <div class="select__group">
      <h3>友方角色（多选）</h3>
      <div class="chips">
        <button
          v-for="r in selectableRoles" :key="r.id"
          class="chip" :class="{ 'chip--on': participants.includes(r.id) }"
          @click="toggle(participants, r.id)"
        >
          <img v-if="roleAvatar(r)" :src="roleAvatar(r)" alt="" />
          <span>{{ r.name }}</span>
        </button>
        <span v-if="!selectableRoles.length" class="hint">角色表未就绪（等待宿主推送 state.roles）…</span>
      </div>
    </div>

    <div class="select__group">
      <h3>观战角色（多选）</h3>
      <div class="chips">
        <button
          v-for="r in selectableRoles" :key="r.id"
          class="chip" :class="{ 'chip--on': spectators.includes(r.id) }"
          @click="toggle(spectators, r.id)"
        >
          <span>{{ r.name }}</span>
        </button>
      </div>
    </div>

    <div class="select__group">
      <h3>敌对角色（多选）</h3>
      <div class="chips">
        <button
          v-for="r in selectableRoles" :key="r.id"
          class="chip chip--danger" :class="{ 'chip--on': enemies.includes(r.id) }"
          @click="toggle(enemies, r.id)"
        >
          <span>{{ r.name }}</span>
        </button>
      </div>
      <p class="hint">不选敌对角色时，路段遭遇战按风险等级自动刷敌。</p>
    </div>

    <button class="start" @click="startGame" :disabled="starting">
      <span v-if="starting" class="start__loading">
        <span class="start__spinner"></span>加载中…
      </span>
      <span v-else>开始游戏</span>
    </button>
    <p v-if="startHint" class="start-hint">{{ startHint }}</p>
  </section>
</template>

<style scoped>
/* 复刻 field-survival App.vue 选人阶段样式（2026-12-04），统一到暗夜末世主题 */
.select {
  height: 100%;
  overflow: auto;
  padding: 18px 20px;
  background: var(--cd-bg-deep);
}
.select__head h2 {
  margin: 0 0 6px;
  font-size: 22px;
  color: var(--cd-text);
  letter-spacing: 1px;
}
.select__head p {
  margin: 0 0 16px;
  font-size: 13px;
  color: var(--cd-text-3);
}
.select__head p.select__restored {
  margin: -8px 0 14px;
  font-size: 12px;
  color: #7fd1a0;
}
.env-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 auto 14px;
  padding: 6px 12px;
  border-radius: 4px;
  font-size: 12px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.12);
  max-width: 560px;
}
.env-bar__item { display: inline-flex; align-items: center; gap: 5px; }
.env-bar__item b { color: var(--cd-gold-hi); font-weight: 600; }
.env-bar__item i { font-style: normal; color: var(--cd-text-2); }
.env-bar--ready { border-color: rgba(94, 200, 120, 0.55); }
.env-bar--ready .env-bar__item:nth-child(2) i { color: #7fe0a3; }
.env-bar--loading { border-color: rgba(90, 155, 255, 0.55); }
.env-bar--loading .env-bar__item:nth-child(2) i { color: #9fc4ff; }
.env-bar--miss { border-color: rgba(255, 170, 80, 0.6); }
.env-bar--miss .env-bar__item:nth-child(2) i { color: #ffc98a; }
.select__group {
  margin-bottom: 14px;
  background: var(--cd-panel);
  border: 1px solid var(--cd-border);
  border-radius: 8px;
  padding: 10px 12px;
}
.select__group h3 {
  font-size: 14px;
  margin: 0 0 8px;
  color: var(--cd-text-2);
  letter-spacing: 1px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid var(--cd-border-strong);
  background: var(--cd-panel-2);
  color: var(--cd-text-2);
  font-size: 13px;
  font-weight: 500;
  transition: all 0.15s;
}
.chip:hover {
  background: var(--cd-panel-3);
  border-color: var(--cd-gold-dim);
}
.chip img {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
  image-rendering: pixelated;
}
.chip--on {
  background: var(--cd-gold);
  border-color: var(--cd-gold-hi);
  color: var(--cd-gold-ink);
  font-weight: 700;
}
.chip--danger.chip--on {
  background: var(--cd-danger);
  border-color: #c8736b;
  color: #fff;
}
.hint {
  font-size: 12px;
  color: var(--cd-text-3);
  margin: 6px 0 0;
}
.start {
  display: block;
  width: 100%;
  padding: 13px;
  margin-top: 12px;
  border: 1px solid var(--cd-border-strong);
  border-radius: 8px;
  background: var(--cd-panel-2);
  color: var(--cd-text);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 1px;
  cursor: pointer;
  transition: all 0.15s;
}
.start:hover:not(:disabled) { background: var(--cd-panel-3); border-color: var(--cd-gold-dim); color: var(--cd-gold-hi); }
.start:active:not(:disabled) { transform: translateY(1px); }
.start:disabled {
  background: var(--cd-panel-2);
  border-color: var(--cd-border);
  color: var(--cd-text-muted);
  cursor: not-allowed;
}
.start__loading { display: inline-flex; align-items: center; gap: 8px; }
.start__spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(30, 31, 31, 0.3);
  border-top-color: var(--cd-panel);
  border-radius: 50%;
  animation: cvspin 0.8s linear infinite;
}
@keyframes cvspin { to { transform: rotate(360deg); } }
.start-hint {
  margin: 10px 0 0;
  font-size: 12px;
  color: #ff9c9c;
}
</style>
