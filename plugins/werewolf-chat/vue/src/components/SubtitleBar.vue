<script setup lang="ts">
import { computed } from "vue";
import { JUDGE_IMG, JUDGE_NAME } from "../scene";

const props = defineProps<{
  typed: string;
  history: string[];
  narr: boolean;
  playing: boolean;
  /** 当前这句是法官（主持人）说的 */
  judge?: boolean;
  speakerLabel: string;
  idleHint: string;
}>();

/** 固定的「声纹」形态：中间高两侧低，读起来像语音波形而不是一排短横 */
const bars = computed(() =>
  Array.from({ length: 52 }, (_, i) => {
    const env = Math.sin((i / 51) * Math.PI);
    const h = 24 + env * 62 + Math.abs(Math.sin(i * 1.7)) * 14;
    return {
      h: Math.min(96, Math.round(h)),
      delay: ((i % 7) * 0.11).toFixed(2),
      dur: (0.7 + ((i % 5) * 0.12)).toFixed(2),
    };
  }),
);

const who = computed(() => (props.judge ? JUDGE_NAME : props.speakerLabel));
</script>

<template>
  <div class="subb">
    <div class="subh">
      <div v-for="(line, i) in history" :key="i" class="sub-line">{{ line }}</div>
    </div>
    <div class="sub-now" :class="{ narr, judge: props.judge }">
      <span v-if="props.judge" class="judge-tag">{{ JUDGE_NAME }}</span>
      {{ typed || idleHint }}
    </div>
    <div class="wave">
      <img v-if="props.judge" class="judge-face" :src="JUDGE_IMG" alt="" />
      <div v-else class="mic">
        <svg width="12" height="12" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M6 11a6 6 0 0012 0M12 17v4" />
        </svg>
      </div>
      <div class="bars" :class="{ on: playing }">
        <i v-for="(b, i) in bars" :key="i" :style="{ height: b.h + '%', animationDelay: b.delay + 's', animationDuration: b.dur + 's' }"></i>
      </div>
      <div class="t" :class="{ judge: props.judge }">{{ who }}</div>
    </div>
  </div>
</template>
