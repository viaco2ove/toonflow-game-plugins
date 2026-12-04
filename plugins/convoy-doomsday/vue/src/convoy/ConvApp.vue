<script setup>
import {
  convoy, driveTo, assembleSegment, closeModal,
  fleetAction, openShop, meetNpc, showFork, engageBattle,
} from "./convoyStore.mjs";
import ConvHud from "./ConvHud.vue";
import ConvoyWorld from "./ConvoyWorld.vue";
import MemberPanel from "./MemberPanel.vue";
import EventModal from "./EventModal.vue";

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
  <div class="stage">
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
.stage { width: 100vw; height: 100vh; background: #0d1016; color: #e8e3d6; display: flex; flex-direction: column; overflow: hidden; }
.main { flex: 1; display: flex; min-height: 0; }
.actions { height: 74px; display: flex; align-items: center; gap: 10px; padding: 0 18px; background: linear-gradient(#141821, #10131a); border-top: 1px solid #2a3346; }
.btn { padding: 11px 14px; border: 1px solid #2a3346; border-radius: 8px; background: #1f2530; color: #e8e3d6; font-size: 13px; cursor: pointer; }
.btn .k { display: block; font-size: 10px; color: #8b93a5; }
.btn.primary { background: #c9a24b; color: #1a1408; border-color: #c9a24b; font-weight: 700; }
.btn.primary .k { color: #5a4618; }
.btn.danger { border-color: #b3403a; color: #b3403a; }
.hint { flex: 1; font-size: 11px; color: #8b93a5; line-height: 1.6; }
</style>
