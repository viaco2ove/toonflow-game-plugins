<script setup lang="ts">
/** ★ 进段弹幕发言浮层（2026-12-07 剧情.路段.发言.md）：游戏区顶部漂浮气泡，逐条打字机上屏+淡出，不挡操作 */
import { computed } from "vue";
import { barrageQueue } from "../convoy/barrageStore";

const items = computed(() => barrageQueue.items.slice(-4));   // 同屏最多 4 条
</script>

<template>
  <div v-if="items.length" class="barrage">
    <div v-for="it in items" :key="it.id" class="barrage__item">
      <span class="barrage__name">{{ it.name }}</span>
      <span class="barrage__text">{{ it.text }}<span v-if="it.typing" class="barrage__cursor">▍</span></span>
    </div>
  </div>
</template>

<style scoped>
.barrage { position: absolute; left: 12px; right: 12px; top: 64px; display: flex; flex-direction: column; gap: 6px; pointer-events: none; z-index: 40; align-items: flex-start; }
.barrage__item { display: inline-flex; align-items: baseline; gap: 6px; max-width: 70%; padding: 4px 10px; border-radius: 10px; background: rgba(10, 12, 16, 0.62); border: 1px solid rgba(255, 231, 158, 0.25); animation: barrage-in 0.25s ease-out; }
.barrage__name { color: #ffe79e; font-size: 11px; font-weight: 700; flex: 0 0 auto; }
.barrage__text { color: #e8eef5; font-size: 12px; line-height: 1.5; word-break: break-all; }
.barrage__cursor { color: #ffe79e; animation: barrage-blink 0.8s steps(1) infinite; }
@keyframes barrage-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
@keyframes barrage-blink { 50% { opacity: 0; } }
</style>
