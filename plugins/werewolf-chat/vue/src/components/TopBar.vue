<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  day: number;
  phaseLabel: string;
  boardLabel: string;
  aiMode: string;
  gameId: string;
  elapsed: number;
  isLobby: boolean;
}>();

const emit = defineEmits<{ (e: "exit"): void }>();

const dayText = computed(() => (props.isLobby ? "暗夜狼人杀" : props.day ? `第 ${props.day} 天` : "入夜"));
const subText = computed(() => (props.isLobby ? "未开局" : `${props.boardLabel} · ${props.aiMode === "llm" ? "大模型" : "脚本 AI"}`));
const clockText = computed(() => {
  const s = props.elapsed;
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
});
const shortId = computed(() => (props.gameId ? `局号 ${props.gameId.slice(-6)}` : ""));
</script>

<template>
  <header class="topbar">
    <button class="tb-back" title="退出对局" @click="emit('exit')">
      <svg viewBox="0 0 24 24" stroke-width="1.6" stroke-linecap="round"><path d="M15 5l-7 7 7 7" /></svg>
      <span class="tb-day">{{ dayText }}<small>{{ subText }}</small></span>
    </button>
    <div class="tb-pill">{{ phaseLabel }}</div>
    <div class="tb-right">
      <span class="tb-meta">{{ shortId }}</span>
      <div class="tb-clock"><span>计时</span><b>{{ clockText }}</b></div>
      <div class="tb-mic" title="语音（演示）">
        <svg width="11" height="11" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M6 11a6 6 0 0012 0M12 17v4" />
        </svg>
      </div>
    </div>
  </header>
</template>
