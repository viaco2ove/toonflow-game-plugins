<script setup lang="ts">
const props = defineProps<{ busy?: boolean; playing?: boolean; askable?: boolean; canAdvance?: boolean; chip?: string }>();
const emit = defineEmits<{ (e: "advance"): void; (e: "skip"): void; (e: "exit"): void }>();
</script>

<template>
  <div class="actbar">
    <div class="chip-rec"><i></i>{{ props.chip || "待命" }}</div>
    <div class="grp">
      <button class="btn ghost" :disabled="props.playing" @click="emit('exit')">退出牌桌</button>
      <button class="btn gold" :disabled="props.askable || props.playing" @click="emit('advance')">
        <span v-if="props.busy">请求中…</span>
        <span v-else-if="props.playing">发言中…</span>
        <span v-else-if="props.askable">待你抉择</span>
        <span v-else>继续 ▸</span>
      </button>
      <button class="btn" :disabled="props.playing" @click="emit('skip')">
        {{ props.askable ? "弃权" : "跳过这段" }}
      </button>
    </div>
  </div>
</template>
