<script setup lang="ts">
const props = defineProps<{ open: boolean; venue: string; mode: "boardgame" | "story"; disabled: boolean }>();
const emit = defineEmits<{ (e: "do", id: string): void }>();

const ITEMS: { id: string; label: string; sub: string }[] = [
  { id: "coffee", label: "买杯热的", sub: "杯壁烫手，脑子清醒点" },
  { id: "bbq", label: "点几串", sub: "油滴在炭上炸了一下" },
  { id: "water", label: "灌口凉水", sub: "把嗓子压一压" },
  { id: "whisper", label: "私聊两句", sub: "拉着邻座低声说" },
  { id: "listen", label: "只是听着", sub: "椅子往后靠，听他们说" },
];
</script>

<template>
  <div v-if="props.open" class="leisure" :data-venue="props.venue">
    <span class="leisure__tip">{{ props.mode === "story" ? "这会儿还能起身" : "牌桌边上还能走动" }}</span>
    <button
      v-for="it in ITEMS"
      :key="it.id"
      class="leisure__btn"
      :disabled="props.disabled"
      :title="it.sub"
      @click="emit('do', it.id)"
    >
      {{ it.label }}
    </button>
  </div>
</template>
