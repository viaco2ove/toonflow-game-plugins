<script setup>
import { computed } from "vue";
import { convoy } from "./convoyStore.mjs";

const encounters = computed(() => {
  const seg = convoy.segment;
  if (!seg) return [];
  const list = [];
  (seg.enemies || []).forEach((e) =>
    list.push({ icon: "👥", name: e.name, sub: `${e.placement === "entry" ? "进场遭遇" : "搜刮伏击"} ×${e.count}` })
  );
  (seg.chests || []).forEach((c, i) =>
    list.push({ icon: "🧰", name: `宝箱 ${i + 1}`, sub: `Tier ${c.tier} · ${c.loot.item}` })
  );
  return list;
});
</script>

<template>
  <aside class="side">
    <h3>车队成员</h3>
    <div v-if="!convoy.party.length" class="empty">尚未编队（M4 接入角色选择）</div>
    <div v-for="m in convoy.party" :key="m.id" class="member">
      <div class="avatar">{{ m.avatar || "🧍" }}</div>
      <div class="info">
        <div class="nm">{{ m.name }}</div>
        <div class="sub">{{ m.role || "队友" }}</div>
      </div>
    </div>

    <h3>路段遭遇</h3>
    <div v-if="!encounters.length" class="empty">本段暂无遭遇</div>
    <div v-for="(e, i) in encounters" :key="i" class="member">
      <div class="avatar">{{ e.icon }}</div>
      <div class="info">
        <div class="nm">{{ e.name }}</div>
        <div class="sub">{{ e.sub }}</div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.side { width: 190px; background: var(--cd-panel); border-left: 1px solid var(--cd-border); padding: 14px; display: flex; flex-direction: column; gap: 12px; overflow: hidden; }
h3 { font-size: 12px; color: var(--cd-text-2); letter-spacing: 1px; }
.member { display: flex; gap: 10px; align-items: center; padding: 8px; background: var(--cd-panel-2); border-radius: 8px; }
.avatar { width: 36px; height: 36px; border-radius: 50%; background: var(--cd-panel-3); flex: none; display: flex; align-items: center; justify-content: center; font-size: 16px; }
.info { flex: 1; min-width: 0; }
.nm { font-size: 12px; font-weight: 600; }
.sub { font-size: 10px; color: var(--cd-text-3); }
.empty { font-size: 11px; color: var(--cd-text-muted); padding: 4px 2px; }
</style>
