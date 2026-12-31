<script setup lang="ts">
import PanelShell from "./PanelShell.vue";
import { BOARD_LABEL, BOARD_SUB, PACE_LABEL, PACE_SUB } from "../types";
import type { UiOptions } from "../types";

const props = defineProps<{ open: boolean; options: UiOptions; busy: boolean; hasReplay: boolean }>();
const emit = defineEmits<{
  (e: "set", patch: Partial<UiOptions>): void;
  (e: "start"): void;
  (e: "replay"): void;
}>();

const BOARDS = ["8p", "9p", "10p", "11p", "12p"];
const PACES = ["fast", "balanced", "cinema"];
</script>

<template>
  <PanelShell :open="open" kicker="暗夜牌桌 · 开庭前" title="暗夜狼人杀">
    <p class="lead">十个人围着一盏烛台。有人会说真话，有人会把真话说到一半。你要在灯灭之前，听出谁在撒谎。</p>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">板子</div>
    <div class="opts">
      <button
        v-for="b in BOARDS"
        :key="b"
        class="opt"
        :class="{ on: props.options.board === b }"
        @click="emit('set', { board: b })"
      >
        {{ BOARD_LABEL[b] }}
        <small>{{ BOARD_SUB[b] }}</small>
      </button>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">发言引擎</div>
    <div class="opts">
      <button class="opt" :class="{ on: props.options.aiMode === 'scripted' }" @click="emit('set', { aiMode: 'scripted' })">
        脚本引擎
        <small>人格模板 · 零调用 · 秒回</small>
      </button>
      <button class="opt" :class="{ on: props.options.aiMode === 'llm' }" @click="emit('set', { aiMode: 'llm' })">
        大模型引擎
        <small>按人格临场推理 · 走宿主模型槽</small>
      </button>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">节奏</div>
    <div class="opts">
      <button
        v-for="p in PACES"
        :key="p"
        class="opt"
        :class="{ on: props.options.pace === p }"
        @click="emit('set', { pace: p as UiOptions['pace'] })"
      >
        {{ PACE_LABEL[p] }}
        <small>{{ PACE_SUB[p] }}</small>
      </button>
    </div>

    <p class="hint">你是牌桌上的一员，身份由系统随机发牌。发言阶段可以点座位提问，也可以自己打一段字。</p>

    <template #foot>
      <button class="btn ghost" :disabled="!props.hasReplay" @click="emit('replay')">上一局回放</button>
      <button class="btn gold" :disabled="props.busy" @click="emit('start')">
        {{ props.busy ? "发牌中…" : "开始发牌" }}
      </button>
    </template>
  </PanelShell>
</template>
