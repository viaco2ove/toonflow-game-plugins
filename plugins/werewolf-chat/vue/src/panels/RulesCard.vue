<script setup lang="ts">
import PanelShell from "./PanelShell.vue";

const props = defineProps<{
  open: boolean;
  lines: string[];
  phase: string;
  mode: "boardgame" | "story";
  busy: boolean;
}>();

const emit = defineEmits<{ (e: "play"): void; (e: "close"): void }>();
</script>

<template>
  <PanelShell :open="props.open && props.lines.length > 0" title="规矩先说一遍" kicker="RULES">
    <p class="lead">
      {{ props.mode === "story" ? "这地方有这东西，就得按它的规矩来。" : "桌游的规矩都一样，只是今晚这桌上的人不太一样。" }}
    </p>
    <ol class="rules">
      <li v-for="(l, i) in props.lines" :key="i">{{ l }}</li>
    </ol>
    <template #foot>
      <button class="btn ghost" @click="emit('play')">念一遍</button>
      <button class="btn gold" :disabled="props.busy" @click="emit('close')">
        {{ props.phase === "INTRO" ? "知道了，往下走" : "合上，开局" }}
      </button>
    </template>
  </PanelShell>
</template>
