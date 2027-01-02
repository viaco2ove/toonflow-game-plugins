<script setup lang="ts">
import { computed, ref } from "vue";
import PanelShell from "./PanelShell.vue";
import { BOARD_LABEL, BOARD_SUB, FLOW_LABEL, FLOW_SUB, PACE_LABEL, PACE_SUB } from "../types";
import type { MapSet, StoryRole, UiOptions } from "../types";
import { resolveAssetPath } from "../hostAssets";
import { VENUES } from "../scene";

const props = defineProps<{
  open: boolean;
  options: UiOptions;
  busy: boolean;
  hasReplay: boolean;
  roster: StoryRole[];
  picked: string[];
  seatsNeed: number;
  mapsetName: string;
  mapsetTexts?: MapSet["texts"];
  mapsetSceneImages?: Record<string, string>;
  mapsetFrom: string;
  envMode: string;
  story: string;
  /** 故事模式的开场背景（宿主 ctx.globalBackground / 本地库 intro） */
  intro?: string;
  uploadState: "idle" | "busy" | "ok" | "err";
  uploadMsg: string;
  /** 上次开局的选择已回填时的提示文案 */
  restored?: string;
}>();

const emit = defineEmits<{
  (e: "set", patch: Partial<UiOptions>): void;
  (e: "scene", mode: "boardgame" | "story", venue?: string): void;
  (e: "toggle", role: StoryRole): void;
  (e: "clear"): void;
  (e: "start"): void;
  (e: "replay"): void;
  (e: "upload", file: File): void;
}>();

const BOARDS = ["8p", "9p", "10p", "11p", "12p"];
const PACES = ["fast", "balanced", "cinema"];
const FLOWS = ["standard", "immersive", "spectate", "process"];
const fileEl = ref<HTMLInputElement | null>(null);

/** 故事角色的立绘（宿主 avatarPath → 可用 URL）；取不到就显示姓氏首字 */
function img(r: StoryRole): string {
  return resolveAssetPath(r.av);
}

function seatNo(r: StoryRole): number {
  return props.picked.indexOf(r.id) + 1;
}

function pickFile() {
  fileEl.value?.click();
}

function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) emit("upload", f);
  if (fileEl.value) fileEl.value.value = "";
}

const fillNote = computed(() => {
  const n = props.picked.length;
  if (!props.roster.length) return "没有读到故事角色，开局会全部用插件内置的 10 张牌面。";
  if (n === 0) return "点角色把故事里的人搬上牌桌；不选满的座位由插件内置角色补位。";
  if (n < props.seatsNeed) return `已选 ${n}/${props.seatsNeed}，剩下 ${props.seatsNeed - n} 个座位由内置角色补位。`;
  return `已选 ${n}/${props.seatsNeed}，刚好坐满。`;
});

const isStoryMode = computed(() => props.options.mode === "story");

const t = computed(() => props.mapsetTexts || {});
const lobby = computed(() => t.value.lobby || {});
const textOf = (key: keyof NonNullable<MapSet["texts"]>["lobby"], fallback: string) => lobby.value[key] || fallback;

const leadText = computed(() =>
  textOf("lead", isStoryMode.value
    ? "黑雾压城，光幕落下。每个人都要在二选一之前，听出谁在隐藏自己的判断。"
    : "十个人围着一盏烛台。有人会说真话，有人会把真话说到一半。你要在灯灭之前，听出谁在撒谎。")
);

const modeOverride = (id: string) => t.value.modes?.[id] || {};
const sceneOverride = (id: string) => (t.value.scenes || []).find((s) => s.id === id);
const boardOverride = (id: string) => t.value.boards?.[id] || {};
const flowOverride = (id: string) => t.value.flows?.[id] || {};
const engineOverride = (id: string) => t.value.engines?.[id] || {};
const paceOverride = (id: string) => t.value.paces?.[id] || {};
const roleOverride = (role: StoryRole) => {
  const byId = role.id ? t.value.roles?.[role.id] : undefined;
  const byName = role.name ? t.value.roles?.[role.name] : undefined;
  return byId || byName || {};
};

const uploadText = computed(() => {
  if (props.uploadState === "busy") return "上传中…";
  if (props.uploadState === "ok") return "已写入会话数据";
  if (props.uploadState === "err") return "写入失败";
  return "";
});
</script>

<template>
  <PanelShell :open="open" :kicker="textOf('kicker', '暗夜牌桌 · 开庭前')" :title="textOf('title', '暗夜狼人杀')">
    <p class="lead">{{ leadText }}</p>

    <!-- ① 环境条：跑在哪种模式 / 哪个故事 / 哪套地图集 -->
    <div class="env-bar env-bar--ready">
      <span class="env-bar__item">
        <b>{{ props.envMode }}</b>
        <i>{{ props.story || "未带故事参数" }}</i>
      </span>
      <span class="env-bar__item">
        <b>地图集</b>
        <i>{{ props.mapsetName }} · {{ props.mapsetFrom }}</i>
      </span>
    </div>

    <!-- ② 模式：地图集可把桌游/故事覆盖成剧情推演/生存对抗等专属命名 -->
    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('modeSection', '模式') }}</div>
    <div class="tabs">
      <button class="tab" :class="{ on: props.options.mode === 'boardgame' }" @click="emit('scene', 'boardgame', props.options.venue)">
        {{ modeOverride('boardgame').label || "桌游模式" }}
        <small>{{ modeOverride('boardgame').sub || "固定牌桌场景：咖啡馆、烧烤摊、天台、深林" }}</small>
      </button>
      <button class="tab" :class="{ on: props.options.mode === 'story' }" @click="emit('scene', 'story')">
        {{ modeOverride('story').label || "故事模式" }}
        <small>{{ modeOverride('story').sub || "在故事里开一桌，法官先讲背景" }}</small>
      </button>
    </div>

    <div v-if="!isStoryMode" class="venue-wrap">
      <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('sceneSection', '场景') }}</div>
    <div class="venues">
      <button
        v-for="v in VENUES"
        :key="v.id"
        class="venue-card"
        :class="{ on: props.options.venue === v.id }"
        :title="sceneOverride(v.id)?.sub || v.sub"
        @click="emit('scene', 'boardgame', v.id)"
      >
        <img :src="props.mapsetSceneImages?.[v.id.toLowerCase()] || v.img" alt="" />
        <span class="venue-card__txt">
          <b>{{ sceneOverride(v.id)?.name || v.name }}</b>
          <small>{{ sceneOverride(v.id)?.sub || v.sub }}</small>
        </span>
      </button>
    </div>
    </div>
    <div v-else class="story-bg">
      <b>{{ props.story || "当前故事" }}</b>
      <p>{{ props.intro || "这个故事没写全球背景，法官会用通用开场白。" }}</p>
      <small>底图跟着地图集「{{ props.mapsetName }}」走；没有地图集就是内置暗夜牌桌。</small>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('boardSection', '板子') }}</div>
    <div class="opts">
      <button
        v-for="b in BOARDS"
        :key="b"
        class="opt"
        :class="{ on: props.options.board === b }"
        @click="emit('set', { board: b })"
      >
        {{ boardOverride(b).label || BOARD_LABEL[b] }}
        <small>{{ boardOverride(b).sub || BOARD_SUB[b] }}</small>
      </button>
    </div>

    <!-- ③ 角色（多选）：故事角色，chip 里就是宿主立绘 -->
    <div class="select__group">
      <h3>
        {{ textOf('roleSection', '角色（多选）') }}
        <span v-if="props.picked.length" class="poolclear" @click="emit('clear')">清空</span>
      </h3>
      <div class="chips">
        <button
          v-for="r in props.roster"
          :key="r.id"
          class="chip"
          :class="{ on: seatNo(r) > 0 }"
          :title="roleOverride(r).subtitle || r.desc || r.name"
          @click="emit('toggle', r)"
        >
          <img v-if="img(r)" :src="img(r)" alt="" />
          <i v-else class="chip__ini">{{ r.name.slice(0, 1) }}</i>
          <span class="chip__txt">
            <span class="chip__name">{{ roleOverride(r).title || r.name }}</span>
            <small v-if="roleOverride(r).subtitle" class="chip__sub">{{ roleOverride(r).subtitle }}</small>
          </span>
          <b v-if="seatNo(r) > 0" class="chip__no">{{ seatNo(r) }}</b>
        </button>
        <p v-if="!props.roster.length" class="chip__empty">
          这个故事的在场角色还没读到（宿主要先建好故事角色与立绘）。
        </p>
      </div>
      <p class="hint">{{ fillNote }}</p>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('flowSection', '流程模式') }}</div>
    <div class="opts opts--flow">
      <button
        v-for="f in FLOWS"
        :key="f"
        class="opt"
        :class="{ on: props.options.flow === f }"
        @click="emit('set', { flow: f as UiOptions['flow'] })"
      >
        {{ flowOverride(f).label || FLOW_LABEL[f] }}
        <small>{{ flowOverride(f).sub || FLOW_SUB[f] }}</small>
      </button>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('engineSection', '发言引擎') }}</div>
    <div class="opts">
      <button class="opt" :class="{ on: props.options.aiMode === 'scripted' }" @click="emit('set', { aiMode: 'scripted' })">
        {{ engineOverride('scripted').label || "脚本引擎" }}
        <small>{{ engineOverride('scripted').sub || "人格模板 · 零调用 · 秒回" }}</small>
      </button>
      <button class="opt" :class="{ on: props.options.aiMode === 'llm' }" @click="emit('set', { aiMode: 'llm' })">
        {{ engineOverride('llm').label || "大模型引擎" }}
        <small>{{ engineOverride('llm').sub || "按人格临场推理 · 走宿主模型槽" }}</small>
      </button>
    </div>

    <div class="kicker" style="text-align: left; letter-spacing: 0.2em">{{ textOf('paceSection', '节奏') }}</div>
    <div class="opts">
      <button
        v-for="p in PACES"
        :key="p"
        class="opt"
        :class="{ on: props.options.pace === p }"
        @click="emit('set', { pace: p as UiOptions['pace'] })"
      >
        {{ paceOverride(p).label || PACE_LABEL[p] }}
        <small>{{ paceOverride(p).sub || PACE_SUB[p] }}</small>
      </button>
    </div>

    <p class="hint">
      {{ textOf('uploadHint', '身份由系统随机发牌，故事角色只提供名字与立绘；牌桌底图 / 事件文案 / 规则来自地图集') }}
      <b>「{{ props.mapsetName }}」</b>。
    </p>

    <!-- ④ 上传地图集（tbg）：写 t_plugin_session_data，跨会话共享 -->
    <input ref="fileEl" type="file" accept=".tbg,.zip,.json" style="display: none" @change="onFile" />
    <button
      class="map_upload"
      :class="{ ok: props.uploadState === 'ok', err: props.uploadState === 'err' }"
      title="选择 .tbg（zip 打包）或 mapset.json，自动写入插件会话数据"
      :disabled="props.uploadState === 'busy'"
      @click="pickFile"
    >
      <span class="map_upload__icon" aria-hidden="true">🗺</span>
      <span class="map_upload__text">
        <span class="map_upload__idle">
          <strong>上传地图（tbg 格式）</strong>
          <small>写入 t_plugin_session_data · 跨会话共享</small>
        </span>
      </span>
      <span v-if="uploadText" class="map_upload__state">{{ uploadText }}</span>
    </button>
    <p v-if="props.uploadMsg" class="hint">{{ props.uploadMsg }}</p>
    <p v-if="props.restored" class="hint restore">{{ props.restored }}</p>

    <template #foot>
      <button class="btn ghost" :disabled="!props.hasReplay" @click="emit('replay')">{{ textOf('replay', '上一局回放') }}</button>
      <button class="btn gold" :disabled="props.busy" @click="emit('start')">
        {{ props.busy ? textOf('starting', '发牌中…') : textOf('start', '开始发牌') }}
      </button>
    </template>
  </PanelShell>
</template>
