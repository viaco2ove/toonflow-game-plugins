<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import type { LogItem } from "../types";

const props = defineProps<{ open: boolean; log: LogItem[]; busy: boolean }>();
const emit = defineEmits<{ (e: "close"): void; (e: "replay"): void }>();

const grouped = computed(() => {
  const out: { day: number; items: LogItem[] }[] = [];
  for (const it of props.log || []) {
    const last = out[out.length - 1];
    if (last && last.day === it.day) last.items.push(it);
    else out.push({ day: it.day, items: [it] });
  }
  return out;
});
</script>

<template>
  <PanelShell :open="open" kicker="复盘 · 逐日记录" title="这一局发生了什么">
    <div class="timeline">
      <template v-for="g in grouped" :key="g.day">
        <div class="day">{{ g.day === 0 ? "开庭前" : `第 ${g.day} 天` }}</div>
        <div v-for="(it, i) in g.items" :key="i" class="it" :class="{ death: it.kind === 'death', day: it.kind === 'day' }">
          {{ it.t }}
        </div>
      </template>
      <div v-if="!grouped.length" class="it">还没有可复盘的记录。</div>
    </div>
    <p class="hint">回放文本由宿主侧的复盘链路生成；大模型引擎下会附上每个人的关键判断。</p>

    <template #foot>
      <button class="btn" :disabled="props.busy" @click="emit('replay')">重新生成复盘</button>
      <button class="btn gold" @click="emit('close')">收起</button>
    </template>
  </PanelShell>
</template>
