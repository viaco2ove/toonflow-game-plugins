<script setup lang="ts">
defineProps<{ open?: boolean; title?: string; kicker?: string; wide?: boolean }>();
</script>

<template>
  <div class="sheet" :class="{ on: open }">
    <div class="card" :style="wide ? 'width:min(980px,96vw)' : ''">
      <div v-if="kicker" class="kicker">{{ kicker }}</div>
      <h2 v-if="title">{{ title }}</h2>
      <slot />
      <div v-if="$slots.foot" class="row" style="margin-top: 4px">
        <slot name="foot" />
      </div>
    </div>
  </div>
</template>
