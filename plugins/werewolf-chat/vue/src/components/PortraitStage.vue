<script setup lang="ts">
/**
 * 立绘舞台。故事角色直接用宿主立绘（avatarPath）当主体、avatarBgPath 当画布底图；
 * 内置角色仍用插件自带的 01..10.jpg。
 */
import { computed } from "vue";
import type { Player } from "../types";
import { backdropOf, portraitOf } from "../types";
import { JUDGE_IMG } from "../scene";

const props = defineProps<{ player?: Player | null; art?: number; dead?: boolean; wolf?: boolean; judge?: boolean; judgeImg?: string }>();

const fg = computed(() => (props.judge ? props.judgeImg || JUDGE_IMG : portraitOf(props.player || ({ art: props.art || 1 } as Player))));
const bgd = computed(() => (props.judge ? (props.judgeImg || JUDGE_IMG) : backdropOf(props.player) || fg.value));
const isStory = computed(() => props.player?.origin === "story" && !!props.player?.avatar);
</script>

<template>
  <div class="portrait" :class="{ wolf, dead, story: isStory, judge: props.judge }">
    <img class="pbg" :src="bgd" alt="" />
    <div class="rim"></div>
    <img class="pmain" :src="fg" alt="" />
  </div>
</template>
