<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from "vue";
import PanelShell from "./PanelShell.vue";
import type { PendingAsk } from "../types";
import { startAsr, cancelAsr, asrSupport, type AsrStatus, type AsrSession } from "../asr";

const props = defineProps<{ open: boolean; ask: PendingAsk | null; busy: boolean }>();
const emit = defineEmits<{ (e: "pick", id: string): void; (e: "speak", text: string): void }>();

const draft = ref("");

function submitSpeech() {
  const text = draft.value.trim();
  if (!text) return;
  emit("speak", text);
  draft.value = "";
}

const isSpeech = computed(() => ["speech", "last_words", "badge_speech", "pk_speech"].indexOf(props.ask?.kind || "") >= 0);

/* ───────── 语音输入（1.3.0）：点一下开始说，再说一下 / 停顿就收口 ───────── */
const support = asrSupport();
const asrState = ref<AsrStatus>("idle");
const asrNote = ref("");
const asrErr = ref("");
const sec = ref(0);
let session: AsrSession | null = null;
/** 这一段语音之前已经打好的字，识别结果往它后面接，反复说话不会互相覆盖 */
let baseDraft = "";
let errTimer = 0;

const micLabel = computed(() => {
  if (asrState.value === "recording") return `录音中 ${sec.value}s · 点一下结束`;
  if (asrState.value === "working") return "识别中…";
  if (asrState.value === "listening") return "在听 · 点一下结束";
  return "语音输入";
});

const micTitle = computed(() => (support.any ? support.note : "这台设备没有语音识别，直接打字"));

function flashError(msg: string) {
  asrErr.value = msg;
  window.clearTimeout(errTimer);
  errTimer = window.setTimeout(() => {
    asrErr.value = "";
  }, 6000);
}

function stopMic() {
  if (!session) return;
  const s = session;
  session = null;
  asrState.value = "working";
  s.stop();
}

function startMic() {
  asrErr.value = "";
  asrNote.value = "";
  sec.value = 0;
  baseDraft = draft.value.trim();
  session = startAsr({
    onStatus(s, note) {
      asrState.value = s;
      if (note) asrNote.value = note;
    },
    onLive(text) {
      if (!text) return;
      draft.value = `${baseDraft}${baseDraft ? " " : ""}${text}`;
    },
    onDone(text) {
      draft.value = `${baseDraft}${baseDraft ? " " : ""}${text}`.trim();
      asrNote.value = "";
      session = null;
    },
    onError(msg) {
      flashError(`语音识别没成功：${msg}`);
      asrNote.value = "";
      session = null;
    },
    onTimer(s) {
      sec.value = s;
    },
  });
  if (!session) asrState.value = "idle";
}

function toggleMic() {
  if (props.busy) return;
  if (asrState.value === "recording" || asrState.value === "listening") stopMic();
  else if (asrState.value === "working") return;
  else startMic();
}

function stopAll() {
  cancelAsr();
  session = null;
  asrState.value = "idle";
  asrNote.value = "";
  window.clearTimeout(errTimer);
}

/* 面板一关就把麦克风放掉，别在后台一直录 */
watch(
  () => props.open,
  (v) => {
    if (!v) {
      stopAll();
      asrErr.value = "";
    }
  },
);
watch(
  () => props.ask?.kind,
  () => {
    stopAll();
  },
);
onBeforeUnmount(() => stopAll());
</script>

<template>
  <PanelShell :open="open" kicker="轮到你抉择" :title="props.ask?.title || ''">
    <p class="lead">{{ props.ask?.prompt }}</p>

    <div v-if="isSpeech">
      <textarea v-model="draft" rows="4" placeholder="打一段你的发言：可以报身份、可以点人、可以只说一半…"></textarea>

      <div class="speak">
        <button
          class="mic"
          :class="{ 'mic--rec': asrState === 'recording', 'mic--work': asrState === 'working', 'mic--live': asrState === 'listening' }"
          :disabled="props.busy || asrState === 'working'"
          :title="micTitle"
          @click="toggleMic"
        >
          <span class="mic__dot" aria-hidden="true" />
          <span class="mic__txt">{{ micLabel }}</span>
        </button>
        <span class="speak__hint" v-if="asrNote">{{ asrNote }}</span>
        <span class="speak__hint speak__hint--err" v-else-if="asrErr">{{ asrErr }}</span>
        <span class="speak__hint" v-else-if="!support.any">这台设备没有语音识别，先打字；宿主版能用自己的语音模型听你说话。</span>
        <span class="speak__hint" v-else>{{ support.note }}，说完自动停下</span>
      </div>

      <p class="hint">也可以留空跳过；发言会被全场记住，狼人可能因此盯上你。</p>
    </div>

    <div v-else class="opts">
      <button
        v-for="o in props.ask?.options || []"
        :key="o.id"
        class="opt"
        :disabled="props.busy"
        @click="emit('pick', o.id)"
      >
        {{ o.label }}
      </button>
    </div>

    <template #foot>
      <button v-if="isSpeech" class="btn" :disabled="props.busy" @click="emit('pick', 'pass')">不发言</button>
      <button v-if="isSpeech" class="btn gold" :disabled="props.busy || !draft.trim()" @click="submitSpeech">把这段话讲出去</button>
      <button v-if="!isSpeech" class="btn ghost" :disabled="props.busy" @click="emit('pick', 'pass')">什么都不做</button>
    </template>
  </PanelShell>
</template>
