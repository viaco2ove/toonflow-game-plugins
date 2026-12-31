<script setup lang="ts">
/** 场景层：哥特尖拱窗 + 光柱 + 石地 + 烛台 + 雾 + 暗角；夜/血两态只切一层蒙版 */
defineProps<{ night?: boolean; blood?: boolean }>();
</script>

<template>
  <div class="scene" aria-hidden="true">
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
  </div>
  <div class="veil" :class="{ blood }"></div>
  <div class="vig" aria-hidden="true"></div>
</template>
