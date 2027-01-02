<script setup>
import { computed } from "vue";
import { convoy } from "./convoyStore.mjs";

const segLabel = computed(() =>
  convoy.segment ? `${convoy.segment.type} · ${convoy.segment.weather} · ${convoy.segment.time}` : "尚未出发"
);

const fleet = computed(() => convoy.fleet || []);
const fuel = computed(() =>
  fleet.length ? Math.round(fleet.reduce((s, v) => s + v.fuel, 0) / fleet.length) : convoy.fuel
);
const durability = computed(() =>
  fleet.length ? Math.round(fleet.reduce((s, v) => s + v.durability, 0) / fleet.length) : convoy.durability
);
</script>

<template>
  <header class="hud">
    <span class="brand">🚙 末日车队</span>
    <span class="stat">⛽ 油量
      <span class="bar"><i class="fuel" :style="{ width: fuel + '%' }"></i></span>
      <b>{{ fuel }}%</b>
    </span>
    <span class="stat">🚙 耐久
      <span class="bar"><i class="hp" :style="{ width: durability + '%' }"></i></span>
      <b>{{ durability }}%</b>
    </span>
    <span class="stat">💰 <b>{{ convoy.money }}</b> 瓶盖</span>
    <span class="stat">🕒 第 <b>{{ convoy.day }}</b> 日</span>
    <span class="spacer"></span>
    <span class="seg">路段 #{{ convoy.current }} · {{ segLabel }}</span>
  </header>
</template>

<style scoped>
.hud {
  height: 52px; display: flex; align-items: center; gap: 18px; padding: 0 18px;
  background: var(--cd-panel); border-bottom: 1px solid var(--cd-border);
}
.brand { font-weight: 600; color: var(--cd-text); letter-spacing: 1px; font-size: 14px; }
.stat { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--cd-text-3); }
.stat b { color: var(--cd-text); font-weight: 600; }
.bar { width: 90px; height: 8px; background: var(--cd-inset); border-radius: 5px; overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 5px; }
.fuel { background: var(--cd-warn); }
.hp { background: var(--cd-ok); }
.spacer { flex: 1; }
.seg { font-size: 12px; color: var(--cd-text-3); }
</style>
