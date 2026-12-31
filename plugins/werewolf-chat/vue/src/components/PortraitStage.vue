<script setup lang="ts">
import { computed } from "vue";
import { portraitUrl } from "../types";

const props = defineProps<{ art: number; dead?: boolean; wolf?: boolean }>();

const src = computed(() => portraitUrl(props.art || 1));
</script>

<template>
  <div class="portrait" :class="{ wolf, dead }">
    <img class="pbg" :src="src" alt="" />
    <div class="rim"></div>
    <img class="pmain" :src="src" alt="" />
  </div>
</template>
