<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ cut: { tag: string; t: string } | null; day: number; venue: string; mode: "boardgame" | "story" }>();

const VENUE_NAME: Record<string, string> = {
  cafe: "咖啡厅",
  bbq: "街边烧烤摊",
  rooftop: "天台",
  forest: "林子里",
};

const title = computed(() => {
  const tag = props.cut?.tag || "";
  if (tag === "night") return `第 ${props.day} 夜 · 幕落下`;
  if (tag === "dawn") return `第 ${props.day} 天 · 天亮了`;
  if (tag === "death") return "有人没能撑到天亮";
  return "过场";
});

const where = computed(() => {
  if (props.mode === "story") return "· 幕下 ·";
  const v = VENUE_NAME[props.venue];
  return v ? `· ${v} ·` : "· 牌桌 ·";
});
</script>

<template>
  <Transition name="cut">
    <div v-if="props.cut" class="cutscene" :class="`cutscene--${props.cut.tag}`" :data-tag="props.cut.tag">
      <div class="cutscene__vignette" aria-hidden="true"></div>
      <div class="cutscene__body">
        <div class="cutscene__where">{{ where }}</div>
        <h3 class="cutscene__title">{{ title }}</h3>
        <p class="cutscene__line">{{ props.cut.t }}</p>
      </div>
    </div>
  </Transition>
</template>
