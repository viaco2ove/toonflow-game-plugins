<script setup lang="ts">
/** ★ 系统面板-剧情页（2026-12-07 剧情.路段.发言.md）：按段查看剧情记录（旁白/角色发言/玩家），可继续聊天
 *  ★ 2026-12-10：@ 点名候选（抄短信群聊 SmsPanel 同款交互，与剧情浮层框一致） */
import { computed, ref, nextTick } from "vue";
import type { SegLogEntry } from "../../convoy/segCast";
import { replayBarrage } from "../convoy/barrageStore";

const props = defineProps<{
  log?: SegLogEntry[];
  plotLine?: string;
  currentSeg?: string;
  /** 在场角色名册（@ 候选；App.vue 传 buildSegCast 产出，已滤玩家） */
  members?: Array<{ id: string; name: string }>;
  /** ★ 弹幕记录（2026-12-10：错过顶部气泡后可在此回看——气泡 9s 即逝、此前无任何入口） */
  barrageLog?: SegLogEntry[];
}>();
const emit = defineEmits<{ (e: "send", text: string): void; (e: "open-box"): void }>();

const groups = computed(() => {
  const m = new Map<string, SegLogEntry[]>();
  for (const e of (props.log || [])) {
    const k = String(e.seg || "0");
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(e);
  }
  return [...m.entries()].reverse();   // 新段在上
});

/** ★ 弹幕记录分组（同段聚合，新段在上）——气泡 9s 即逝，这里 permanence 回看 */
const barrageGroups = computed(() => {
  const m = new Map<string, SegLogEntry[]>();
  for (const e of (props.barrageLog || [])) {
    const k = String(e.seg || "0");
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(e);
  }
  return [...m.entries()].reverse();
});
const input = ref("");
function send(): void {
  const t = input.value.trim();
  if (!t) return;
  input.value = "";
  mentionOpen.value = false;
  emit("send", t);
}

/* ---------- ★ @ 点名候选（抄 SmsPanel 同款交互） ---------- */
const mentionOpen = ref(false);
const mentionQuery = ref("");
const mentionIdx = ref(0);
const inputEl = ref<HTMLTextAreaElement | null>(null);

/** 可 @ 的角色（props.members，已滤玩家；按 id/名去重兜底） */
const mentionCandidates = computed(() => {
  const out: Array<{ id: string; name: string }> = [];
  for (const m of props.members || []) {
    if (!m || !m.id) continue;
    if (out.some((x) => x.id === m.id) || out.some((x) => x.name === m.name)) continue;
    out.push({ id: String(m.id), name: String(m.name || m.id) });
  }
  return out;
});

/** 按光标前的 @ 未完词过滤候选 */
const mentionFiltered = computed(() => {
  const q = mentionQuery.value.trim().toLowerCase();
  if (!q) return mentionCandidates.value;
  return mentionCandidates.value.filter((m) => m.name.toLowerCase().includes(q));
});

/** 检测光标前是否有「@未完词」→ 开/关候选浮层（正则与 SmsPanel 一致） */
function detectMention(): void {
  const el = inputEl.value;
  if (!el) return;
  const pos0 = el.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos0);
  const m = before.match(/@([^\s@]{0,12})$/);
  if (m) {
    if (!mentionOpen.value || m[1] !== mentionQuery.value) mentionIdx.value = 0;
    mentionOpen.value = true;
    mentionQuery.value = m[1];
  } else {
    mentionOpen.value = false;
  }
}

/** 选中候选：把「@未完词」替换为「@名字 」并回落光标 */
function pickMention(cand: { id: string; name: string }): void {
  const el = inputEl.value;
  mentionOpen.value = false;
  if (!el) return;
  const pos0 = el.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos0);
  const at = before.lastIndexOf("@");
  if (at < 0) return;
  const after = input.value.slice(pos0);
  input.value = before.slice(0, at) + "@" + cand.name + " " + after;
  const caret = at + cand.name.length + 2;
  void nextTick(() => { el.focus(); el.setSelectionRange(caret, caret); });
}

/** 输入框 keydown（候选浮层优先接管 ↑↓/Enter/Tab/Esc；Enter 发送、Shift+Enter 换行） */
function onKeydown(e: KeyboardEvent): void {
  if (mentionOpen.value && mentionFiltered.value.length) {
    const n = mentionFiltered.value.length;
    if (e.key === "ArrowDown") { e.preventDefault(); mentionIdx.value = (mentionIdx.value + 1) % n; return; }
    if (e.key === "ArrowUp") { e.preventDefault(); mentionIdx.value = (mentionIdx.value - 1 + n) % n; return; }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mentionFiltered.value[Math.min(mentionIdx.value, n - 1)]); return; }
    if (e.key === "Escape") { e.preventDefault(); mentionOpen.value = false; return; }
  }
  if (e.key !== "Enter") return;
  if (e.shiftKey) return;
  e.preventDefault();
  send();
}

function kindTag(e: SegLogEntry): string {
  return e.kind === "narration" ? "旁白" : e.kind === "player" ? "玩家" : e.name;
}

/** ★「弹幕」按钮（2026-12-10）：把这条历史发言原样再放一遍弹幕（只显示，不产生新发言/不落记录） */
function replay(e: SegLogEntry): void {
  replayBarrage({ name: e.kind === "narration" ? "旁白" : e.name, text: e.text, roleId: e.roleId });
}
</script>

<template>
  <div class="plp">
    <div class="plp__card">
      <div class="plp__row">
        <span class="plp__k">当前剧情</span>
        <span class="plp__v plp__v--nar">{{ plotLine || "—（本段未触发剧情）" }}</span>
      </div>
      <div class="plp__btns">
        <button class="plp__btn" @click="emit('open-box')">📖 打开剧情聊天框</button>
      </div>
      <div class="plp__row plp__row--input">
        <!-- ★ @ 点名候选浮层：输入 @ 弹出，↑↓ 选择 / Enter·Tab 选中 / Esc 关闭 -->
        <div v-if="mentionOpen && mentionFiltered.length" class="mention-pop">
          <div class="mention-pop__hint">点名（被 @ 的角色会优先回复）</div>
          <div
            v-for="(cand, i) in mentionFiltered"
            :key="cand.id + i"
            class="mention-item"
            :class="{ active: i === mentionIdx }"
            @mousedown.prevent="pickMention(cand)"
            @mouseenter="mentionIdx = i"
          >
            <span class="mention-item__avatar">{{ cand.name.slice(0, 1) }}</span>
            <span class="mention-item__name">{{ cand.name }}</span>
          </div>
        </div>
        <textarea
          ref="inputEl"
          v-model="input"
          class="plp__input"
          placeholder="对当前剧情接一句话… 输入 @ 点名角色"
          maxlength="120"
          rows="1"
          @input="detectMention"
          @click="detectMention"
          @keydown="onKeydown"
        ></textarea>
        <button class="plp__btn" :disabled="!input.trim()" @click="send">发送</button>
      </div>
    </div>
    <div v-if="!groups.length" class="plp__empty">还没有剧情记录（进段有 30% 概率触发剧情聊天框）</div>
    <!-- ★ 弹幕回看（2026-12-10）：进段弹幕 50% 概率触发，顶部气泡 9s 即逝——错过的在这里回看 -->
    <div v-if="barrageGroups.length" class="plp__card">
      <div class="plp__seg">💬 弹幕记录（{{ (barrageLog || []).length }} 条 · 进段 50% 概率触发，气泡只在顶部飘几秒）</div>
      <div v-for="[seg, list] in barrageGroups" :key="'bg' + seg" class="plp__msg-wrap">
        <div class="plp__seg plp__seg--dim">路段 #{{ seg }}</div>
        <div v-for="(e, i) in list" :key="i" class="plp__msg">
          <div class="plp__head">
            <span class="plp__name">{{ e.name }}</span>
            <button class="plp__dm" title="把这条再放一遍弹幕（只显示，不产生新发言）" @click="replay(e)">弹幕</button>
          </div>
          <span class="plp__text">{{ e.text }}</span>
        </div>
      </div>
    </div>
    <div v-for="[seg, list] in groups" :key="seg" class="plp__card" :class="{ 'plp__card--cur': seg === currentSeg }">
      <div class="plp__seg">路段 #{{ seg }}{{ seg === currentSeg ? "（当前）" : "" }}</div>
      <div v-for="(e, i) in list" :key="i" class="plp__msg" :class="{ 'plp__msg--nar': e.kind === 'narration', 'plp__msg--me': e.kind === 'player' }">
        <div class="plp__head">
          <span class="plp__name">{{ kindTag(e) }}</span>
          <button class="plp__dm" title="把这条再放一遍弹幕（只显示，不产生新发言）" @click="replay(e)">弹幕</button>
        </div>
        <span class="plp__text">{{ e.text }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plp { display: flex; flex-direction: column; gap: 8px; }
.plp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.plp__card--cur { border-color: rgba(184,146,95,0.32); }
.plp__row { display: flex; gap: 8px; align-items: center; }
.plp__row--input { position: relative; align-items: flex-start; }
.plp__k { flex: 0 0 60px; color: #93a2b3; font-size: 12px; }
.plp__v { color: #e8eef5; font-size: 12px; line-height: 1.6; }
.plp__v--nar { color: #d8c9a3; font-style: italic; }
.plp__btns { display: flex; gap: 6px; }
.plp__btn { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; flex: 0 0 auto; }
.plp__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.plp__input { flex: 1 1 auto; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 8px; resize: none; font-family: inherit; line-height: 1.5; min-height: 28px; max-height: 72px; }
/* ★ @ 点名候选浮层（抄 SmsPanel） */
.mention-pop {
  position: absolute;
  left: 0;
  right: 70px;
  bottom: calc(100% + 4px);
  max-height: 168px;
  overflow-y: auto;
  background: #1c1e24;
  border: 1px solid rgba(184,146,95,0.22);
  border-radius: 6px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
  padding: 4px;
  z-index: 30;
}
.mention-pop__hint { font-size: 10px; color: #8d97a3; padding: 3px 8px 5px; border-bottom: 1px solid rgba(255,255,255,0.08); margin-bottom: 3px; }
.mention-item { width: 100%; display: flex; align-items: center; gap: 7px; background: transparent; border: none; color: #d6dee8; font-size: 12px; padding: 5px 8px; border-radius: 4px; cursor: pointer; text-align: left; }
.mention-item.active { background: rgba(47, 111, 208, 0.35); }
.mention-item__avatar { width: 20px; height: 20px; border-radius: 4px; background: rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: center; font-size: 11px; color: var(--cd-gold-hi); flex: 0 0 auto; }
.mention-item__name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plp__empty { color: #93a2b3; font-size: 12px; padding: 12px 4px; }
.plp__seg { color: var(--cd-gold-hi); font-size: 11px; font-weight: 700; }
.plp__seg--dim { color: #93a2b3; font-weight: 600; font-size: 10px; margin: 2px 0; }
.plp__msg-wrap { padding-left: 4px; display: flex; flex-direction: column; gap: 2px; }
.plp__msg { display: flex; flex-direction: column; gap: 1px; padding-left: 4px; }
.plp__head { display: flex; align-items: center; gap: 6px; }
.plp__dm { margin-left: auto; font-size: 10px; padding: 1px 8px; border-radius: 999px; border: 1px solid rgba(184,146,95,0.28); background: var(--cd-panel-2); color: var(--cd-gold-hi); cursor: pointer; flex: 0 0 auto; }
.plp__dm:hover { background: var(--cd-panel-3); }
.plp__name { color: #9fc4ff; font-size: 10px; }
.plp__msg--nar .plp__name { color: var(--cd-gold-hi); }
.plp__msg--me .plp__name { color: #7ed07e; }
.plp__text { color: #e8eef5; font-size: 12px; line-height: 1.6; white-space: pre-line; }
.plp__msg--nar .plp__text { color: #d8c9a3; font-style: italic; }
</style>
