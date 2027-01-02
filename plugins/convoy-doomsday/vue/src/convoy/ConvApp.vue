<script setup lang="ts">
/**
 * ConvApp.vue — 末日车队主界面
 * ============================================================
 * ★ 2026-12-04 黑屏整改：
 *   ① 补阶段门槛：复刻 field-survival 的 select 阶段——
 *      `!phase || phase === "select"（含 over）→ SelectScreen 选人页`，
 *      `phase === "playing" → 车队 UI`。此前无门槛，--conn 下没 segment
 *      画布永远画近黑渐变 → 「一整个黑屏」。
 *   ② 补 initConvoy 调用：原实现 convoyStore.initConvoy 定义了但全工程
 *      零调用——进了 playing 后端也从没建过车队窗口。现首次进入 playing
 *      时 initConvoy()（带 tbg 设定包 convoy_init）+ 拼装并驶入第 1 段。
 */
import { ref } from "vue";
import { onHostState } from "../bridge";
import {
  convoy, driveTo, assembleSegment, initConvoy, closeModal,
  fleetAction, openShop, meetNpc, showFork, engageBattle,
} from "./convoyStore.mjs";
import SelectScreen from "./SelectScreen.vue";
import ConvHud from "./ConvHud.vue";
import ConvoyWorld from "./ConvoyWorld.vue";
import MemberPanel from "./MemberPanel.vue";
import EventModal from "./EventModal.vue";

/* ---------------- 阶段门槛（复刻 fs select → playing） ---------------- */
const phase = ref("");
const roles = ref([]);
let convoyStarted = false;

onHostState(({ state }) => {
  const s: any = state || {};
  const p = String(s.phase || "");
  if (p) phase.value = p;
  if (Array.isArray(s.roles)) roles.value = s.roles;
  if (p === "playing" && !convoyStarted) {
    convoyStarted = true;
    startConvoy();
  }
});

/** 进车队：convoy_init（带 tbg 设定包）→ 拼装第 1 段 → 驶入 */
async function startConvoy() {
  try {
    await initConvoy();
  } catch (e) {
    console.warn("[convoy] convoy_init 失败（走内置兜底）:", e);
  }
  assembleSegment(1);
  driveTo(1);
}

function back() { driveTo(convoy.current - 1); }

function forward() {
  const next = convoy.current + 1;
  assembleSegment(next);
  driveTo(next);
}

function scavenge() {
  convoy.modal = { type: "loot", title: "停车搜刮", desc: "在本段搜索可用物资。", options: [] };
}

function repair() { fleetAction("repair", { parts: 1, amount: 20 }); }
function refuel() { fleetAction("refuel", { cans: 1, units: 30 }); }

function seed() { return convoy.segment?.seed ?? convoy.current; }
function openShopHere() { openShop(seed(), 1); }
function meetNpcHere() { meetNpc(seed()); }
function forkHere() { showFork(seed()); }
function fightHere() { engageBattle(convoy.segment || { seg: convoy.current, seed: seed(), enemies: [] }); }
</script>

<template>
  <!-- 选人阶段（无 state / select / over） -->
  <SelectScreen v-if="phase !== 'playing'" :roles="roles" :phase="phase" />

  <!-- 车队阶段 -->
  <div v-else class="stage">
    <ConvHud />
    <div class="main">
      <ConvoyWorld />
      <MemberPanel />
    </div>
    <footer class="actions">
      <button class="btn" @click="back">⬅ 后退<span class="k">-1 段</span></button>
      <button class="btn primary" @click="forward">▶ 前进<span class="k">+1 段</span></button>
      <button class="btn" @click="scavenge">🔍 搜刮</button>
      <button class="btn" @click="repair">🛠 修理</button>
      <button class="btn" @click="refuel">⛽ 加油</button>
      <button class="btn" @click="openShopHere">🏪 商店</button>
      <button class="btn" @click="meetNpcHere">🧍 路人</button>
      <button class="btn" @click="forkHere">🛤 分叉</button>
      <button class="btn danger" @click="fightHere">⚔ 交战</button>
      <span class="hint">4 方向移动 + 跳跃；段内走动搜刮，遭遇战进入后触发。</span>
    </footer>
    <EventModal />
  </div>
</template>

<style scoped>
.stage { width: 100vw; height: 100vh; background: var(--cd-bg-deep); color: var(--cd-text); display: flex; flex-direction: column; overflow: hidden; }
.main { flex: 1; display: flex; min-height: 0; }
.actions { height: 74px; display: flex; align-items: center; gap: 10px; padding: 0 18px; background: var(--cd-panel); border-top: 1px solid var(--cd-border); }
.btn { padding: 11px 14px; border: 1px solid var(--cd-border); border-radius: 8px; background: var(--cd-panel-2); color: var(--cd-text); font-size: 13px; cursor: pointer; }
.btn .k { display: block; font-size: 10px; color: var(--cd-text-3); }
.btn.primary { background: var(--cd-panel-3); color: var(--cd-text); border-color: var(--cd-border-strong); font-weight: 600; }
.btn.primary .k { color: var(--cd-text-3); }
.btn.danger { border-color: var(--cd-danger); color: var(--cd-danger); }
.hint { flex: 1; font-size: 11px; color: var(--cd-text-3); line-height: 1.6; }
</style>
