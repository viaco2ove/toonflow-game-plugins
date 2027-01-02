<script setup lang="ts">
/**
 * 场景层
 * - 桌游模式：场所底图（咖啡馆 / 烧烤摊 / 天台 / 深林）+ 手绘光柱与雾，压暗保证字幕可读
 * - 故事模式：不铺场所图，也不叠哥特窗/烛台；交给地图集背景（#mapset-bg）
 */
import { computed } from "vue";
import { venueOf } from "../scene";

const props = defineProps<{ night?: boolean; blood?: boolean; venue?: string; mode?: "boardgame" | "story" }>();

const plate = computed(() => {
  if (props.mode === "story") return "";
  const v = venueOf(props.venue);
  return v.img;
});
</script>

<template>
  <div class="scene" :class="{ story: props.mode === 'story' }" aria-hidden="true">
    <template v-if="props.mode !== 'story'">
      <div class="win"></div>
      <div class="pillar p1"></div>
      <div class="pillar p2"></div>
      <svg class="tracery" viewBox="0 0 780 560" fill="none">
        <path d="M182 560 V226 Q182 126 390 62 Q598 126 598 226 V560" stroke="rgba(198,220,240,.26)" stroke-width="3" />
        <path d="M218 560 V240 Q218 156 390 104 Q562 156 562 240 V560" stroke="rgba(198,220,240,.16)" stroke-width="2" />
        <path d="M390 62 V560 M312 118 V560 M468 118 V560" stroke="rgba(198,220,240,.12)" stroke-width="2" />
        <path d="M250 316 Q390 250 530 316" stroke="rgba(198,220,240,.14)" stroke-width="2" />
        <circle cx="390" cy="196" r="36" stroke="rgba(198,220,240,.14)" stroke-width="2" />
        <path d="M390 160 V232 M354 196 H426" stroke="rgba(198,220,240,.1)" stroke-width="2" />
      </svg>
      <div class="shaft s1"></div>
      <div class="shaft s2"></div>
      <div class="floor"></div>
      <div class="cand l">
        <div class="halo"></div>
        <i style="left: 88px; bottom: 56px"></i><b style="left: 88px; bottom: 36px"></b>
        <i style="left: 140px; bottom: 92px; transform: scale(0.86)"></i><b style="left: 140px; bottom: 72px"></b>
      </div>
      <div class="cand r">
        <div class="halo"></div>
        <i style="left: 88px; bottom: 56px"></i><b style="left: 88px; bottom: 36px"></b>
        <i style="left: 140px; bottom: 92px; transform: scale(0.86)"></i><b style="left: 140px; bottom: 72px"></b>
      </div>
      <div class="fog f1"></div>
      <div class="fog f2"></div>
    </template>
  </div>
  <!-- 场所底图必须盖在 .scene 之上（同 z-index、DOM 在后），否则会被窗地与雾压成纯黑 -->
  <div class="venue" :class="[props.venue, { on: !!plate, story: props.mode === 'story' }]"
    :style="plate ? { backgroundImage: `url(${plate})` } : undefined" aria-hidden="true"></div>
  <div class="veil" :class="{ blood }"></div>
  <div class="vig" aria-hidden="true"></div>
</template>
