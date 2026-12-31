<script setup lang="ts">
import type { Player } from "../types";
import { faceOf } from "../types";

const props = defineProps<{
  players: Player[];
  side: "left" | "right";
  activeSeat: number;
  pickable: Set<number>;
  selected: number | null;
}>();

const emit = defineEmits<{ (e: "seat", seat: number): void }>();

function half(): Player[] {
  const all = props.players || [];
  const cut = Math.ceil(all.length / 2);
  return props.side === "left" ? all.slice(0, cut) : all.slice(cut);
}

function classes(p: Player): Record<string, boolean> {
  return {
    tile: true,
    me: !!p.isHuman,
    dead: !p.alive,
    speaking: p.seat === props.activeSeat,
    sel: p.seat === props.selected,
    click: props.pickable.has(p.seat),
  };
}
</script>

<template>
  <div class="rail" :class="side === 'left' ? 'l' : 'r'">
    <button v-for="p in half()" :key="p.seat" :class="classes(p)" @click="emit('seat', p.seat)">
      <div class="tf">
        <img :src="faceOf(p)" alt="" :class="{ st: p.origin === 'story' && !!p.avatar }" />
        <div v-if="!p.alive" class="x">✕</div>
        <div v-if="p.claim" class="tag">{{ p.claim }}</div>
        <div v-else-if="p.voteLost" class="tag">禁票</div>
        <div v-else-if="!p.alive" class="tag">离场</div>
        <div v-if="pickable.has(p.seat)" class="ask"></div>
      </div>
      <div class="tc"><b>{{ p.seat + 1 }}</b>{{ p.isHuman ? " 我" : "" }}</div>
    </button>
  </div>
</template>
