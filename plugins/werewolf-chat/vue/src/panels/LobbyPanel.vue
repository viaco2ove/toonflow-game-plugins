<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import { BOARD_LABEL, BOARD_SUB, PACE_LABEL, PACE_SUB } from "../types";
import type { StoryRole, UiOptions } from "../types";
import { resolveAssetPath } from "../hostAssets";

const props = defineProps<{
  open: boolean;
  options: UiOptions;
  busy: boolean;
  hasReplay: boolean;
  roster: StoryRole[];
  picked: string[];
  seatsNeed: number;
  mapsetName: string;
}>();

const emit = defineEmits<{
  (e: "set", patch: Partial<UiOptions>): void;
  (e: "toggle", role: StoryRole): void;
  (e: "clear"): void;
  (e: "start"): void;
  (e: "replay"): void;
}>();

const BOARDS = ["8p", "9p", "10p", "11p", "12p"];
const PACES = ["fast", "balanced", "cinema"];

/** 故事角色的立绘（宿主 avatarPath → 可用 URL）；取不到就显示姓氏首字 */
function img(r: StoryRole): string {
  return resolveAssetPath(r.av);
}

function seatNo(r: StoryRole): number {
  return props.picked.indexOf(r.id) + 1;
}

const fillNote = computed(() => {
  const n = props.picked.length;
  if (!props.roster.length) return "没有读到故事角色，开局会全部用插件内置的 10 张牌面。";
  if (n === 0) return `点角色把故事里的人搬上牌桌；不选满的座位由插件内置角色补位。`;
  if (n < props.seatsNeed) return `已选 ${n}/${props.seatsNeed}，剩下 ${props.seatsNeed - n} 个座位由内置角色补位。`;
  return `已选 ${n}/${props.seatsNeed}，刚好坐满。`;
});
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

    <div class="kicker poolhead" style="text-align: left; letter-spacing: 0.2em">
      <span>上场角色 · 从故事里点人</span>
      <span v-if="props.picked.length" class="poolclear" @click="emit('clear')">清空</span>
    </div>
    <div v-if="props.roster.length" class="pool">
      <button
        v-for="r in props.roster"
        :key="r.id"
        class="poolite"
        :class="{ on: seatNo(r) > 0 }"
        :title="r.desc || r.name"
        @click="emit('toggle', r)"
      >
        <div class="pimg">
          <img v-if="img(r)" :src="img(r)" alt="" />
          <span v-else class="pini">{{ r.name.slice(0, 1) }}</span>
        </div>
        <div class="pname">{{ r.name }}<small>{{ r.job }}</small></div>
        <div v-if="seatNo(r) > 0" class="pno">{{ seatNo(r) }}</div>
      </button>
    </div>
    <p class="hint">{{ fillNote }}</p>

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

    <p class="hint">
      身份由系统随机发牌，故事角色只提供名字与立绘；牌桌底图 / 事件文案 / 规则来自地图集
      <b v-if="props.mapsetName">「{{ props.mapsetName }}」</b><b v-else>（未安装 → 内置暗夜牌桌）</b>。
    </p>

    <template #foot>
      <button class="btn ghost" :disabled="!props.hasReplay" @click="emit('replay')">上一局回放</button>
      <button class="btn gold" :disabled="props.busy" @click="emit('start')">
        {{ props.busy ? "发牌中…" : "开始发牌" }}
      </button>
    </template>
  </PanelShell>
</template>
