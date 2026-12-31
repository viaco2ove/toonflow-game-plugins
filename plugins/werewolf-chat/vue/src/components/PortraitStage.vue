<script setup lang="ts">
/**
 * 立绘舞台。故事角色直接用宿主立绘（avatarPath）当主体、avatarBgPath 当画布底图；
 * 内置角色仍用插件自带的 01..10.jpg。
 */
import { computed } from "vue";
import type { Player } from "../types";
import { backdropOf, portraitOf } from "../types";

const props = defineProps<{ player?: Player | null; art?: number; dead?: boolean; wolf?: boolean }>();

const fg = computed(() => portraitOf(props.player || ({ art: props.art || 1 } as Player)));
const bgd = computed(() => backdropOf(props.player) || fg.value);
const isStory = computed(() => props.player?.origin === "story" && !!props.player?.avatar);
</script>

<template>
  <div class="portrait" :class="{ wolf, dead, story: isStory }">
    <img class="pbg" :src="bgd" alt="" />
    <div class="rim"></div>
    <img class="pmain" :src="fg" alt="" />
  </div>
</template>
