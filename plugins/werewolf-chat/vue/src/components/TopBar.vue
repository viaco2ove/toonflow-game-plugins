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

const emit = defineEmits<{ (e: "exit"): void; (e: "settings"): void }>();

const dayText = computed(() => (props.isLobby ? "暗夜狼人杀" : props.day ? `第 ${props.day} 天` : "入夜"));
/** 回到大厅后中间的相位标签不能还留着上一局的「天黑请闭眼」 */
const pillText = computed(() => (props.isLobby ? "待开局" : props.phaseLabel));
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
    <div class="tb-pill">{{ pillText }}</div>
    <div class="tb-right">
      <span class="tb-meta">{{ shortId }}</span>
      <div class="tb-clock"><span>计时</span><b>{{ clockText }}</b></div>
      <button class="tb-mic tb-gear" title="设置 · 音效 / 语音 / 自动推进" @click="emit('settings')">
        <svg width="11" height="11" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round">
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 3.5v2.4M12 18.1v2.4M4.7 7.9l2 1.2M17.3 14.9l2 1.2M4.7 16.1l2-1.2M17.3 9.1l2-1.2" />
        </svg>
      </button>
    </div>
  </header>
</template>
