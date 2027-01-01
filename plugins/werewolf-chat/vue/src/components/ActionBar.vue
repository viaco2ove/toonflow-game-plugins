<script setup lang="ts">
import { computed, ref } from "vue";

const props = defineProps<{
  busy?: boolean;
  playing?: boolean;
  askable?: boolean;
  canAdvance?: boolean;
  chip?: string;
  /** 自动推进：是否开着 */
  auto?: boolean;
  /** 自动推进：剩余秒数（0 = 没在走） */
  remain?: number;
  total?: number;
  sfxOn?: boolean;
}>();

const emit = defineEmits<{
  (e: "advance"): void;
  (e: "skip"): void;
  (e: "exit"): void;
  (e: "settings"): void;
  (e: "toggle-sfx"): void;
}>();

/** 退出牌桌是「一按就没了」的操作：挪到工具区，点一下先弹确认，选「离席」才真退 */
const exitAsk = ref(false);
function askExit() { exitAsk.value = true; }
function cancelExit() { exitAsk.value = false; }
function doExit() { exitAsk.value = false; emit("exit"); }

const R = 15;
const C = 2 * Math.PI * R;

const counting = computed(() => !!(props.auto && props.remain && props.remain > 0 && props.canAdvance && !props.playing));
const dash = computed(() => {
  const total = Math.max(1, props.total || 6);
  const left = Math.max(0, Math.min(total, props.remain || 0));
  return C * (left / total);
});

const primaryLabel = computed(() => {
  if (props.busy) return "请求中…";
  if (props.playing) return "发言中…";
  if (props.askable) return "待你抉择";
  if (counting.value) return `${props.remain}s`;
  return "继续";
});
</script>

<template>
  <div class="actbar">
    <div class="chip-rec"><i></i>{{ props.chip || "待命" }}</div>

    <div class="grp">
      <button
        class="btn gold primary"
        :class="{ counting }"
        :disabled="props.askable || props.playing || props.busy"
        :title="counting ? '到点自动继续，也可以现在点' : '继续下一句'"
        @click="emit('advance')"
      >
        <svg v-if="counting" class="ring" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" :r="R" class="ring__bg" />
          <circle cx="18" cy="18" :r="R" class="ring__fg" :stroke-dasharray="C" :stroke-dashoffset="C - dash" />
        </svg>
        <span>{{ primaryLabel }}</span>
        <small v-if="counting" class="auto-note">自动</small>
      </button>

      <button class="btn" @click="emit('skip')">
        {{ props.askable ? "弃权" : props.playing ? "跳过这段" : "跳过" }}
      </button>
    </div>

    <div class="tool-grp">
      <div v-if="exitAsk" class="exit-pop">
        <b>要离席？</b>
        <span>这一局就不算数了</span>
        <div class="row">
          <button class="btn sm danger" @click="doExit">离席</button>
          <button class="btn sm" @click="cancelExit">留下</button>
        </div>
      </div>
      <button
        class="ico"
        :class="{ armed: exitAsk }"
        title="离开牌桌"
        @click="askExit"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M14 4h4a1 1 0 011 1v14a1 1 0 01-1 1h-4" /><path d="M9 8l-4 4 4 4" /><path d="M5 12h9" />
        </svg>
      </button>
      <button
        class="ico"
        :class="{ off: !props.sfxOn }"
        :title="props.sfxOn ? '音效与语音：开' : '音效与语音：关'"
        @click="emit('toggle-sfx')"
      >
        <svg v-if="props.sfxOn" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M4 9h3l5-4v14l-5-4H4z" /><path d="M17 8.5a5 5 0 010 7" /><path d="M19.5 6a8.5 8.5 0 010 12" />
        </svg>
        <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M4 9h3l5-4v14l-5-4H4z" /><path d="M17 9l5 6M22 9l-5 6" />
        </svg>
      </button>
      <button class="ico" title="设置" @click="emit('settings')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 3.5v2.2M12 18.3v2.2M4.6 7.8l1.9 1.1M17.5 15.1l1.9 1.1M4.6 16.2l1.9-1.1M17.5 8.9l1.9-1.1" />
        </svg>
      </button>
    </div>
  </div>
</template>
