<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import type { GameState } from "../types";
import { portraitOf } from "../types";

const props = defineProps<{ open: boolean; state: GameState | null; busy: boolean }>();
const emit = defineEmits<{ (e: "again"): void; (e: "replay"): void; (e: "exit"): void }>();

const wolf = computed(() => props.state?.result?.winner === "wolf");
const winText = computed(() => (wolf.value ? "狼人阵营获胜" : "好人阵营获胜"));
const reason = computed(() => props.state?.result?.reason || "");
const human = computed(() => props.state?.players?.find((p) => p.isHuman) || null);
const someoneLeft = computed(() => reason.value.includes("决策"));
</script>

<template>
  <PanelShell :open="open" kicker="天亮之后 · 全部身份揭晓" title="对局结束" wide>
    <div class="win" :class="{ wolf }">{{ winText }}</div>
    <p class="lead">{{ reason }}</p>
    <p v-if="human" class="hint" style="margin-bottom: 2px">
      你是 {{ human.seat + 1 }} 号 {{ human.name }} · {{ human.roleLabel || "未知身份" }} ·
      {{ human.alive ? "活到最后一刻" : "中途出局" }}
    </p>

    <div class="deck">
      <div v-for="p in props.state?.players || []" :key="p.seat" class="rv">
        <img :src="portraitOf(p)" alt="" />
        <div class="cap">
          {{ p.seat + 1 }} {{ p.name }}<br />
          <b :style="{ color: /狼/.test(p.roleLabel || '') ? '#f0867a' : 'var(--gold-hi)' }">{{ p.roleLabel || p.role || "?" }}</b>
        </div>
      </div>
    </div>

    <div class="timeline" v-if="props.state?.log?.length">
      <template v-for="(it, i) in props.state.log.slice(-14)" :key="i">
        <div class="it" :class="{ death: it.kind === 'death', day: it.kind === 'day' }">
          <b style="color: rgba(169,138,91,.55)">D{{ it.day }}</b> {{ it.t }}
        </div>
      </template>
    </div>

    <template #foot>
      <button class="btn ghost" @click="emit('exit')">退出牌桌</button>
      <button class="btn" :disabled="props.busy" @click="emit('replay')">看这局回放</button>
      <button class="btn gold" :disabled="props.busy" @click="emit('again')">再来一局</button>
    </template>
  </PanelShell>
</template>

