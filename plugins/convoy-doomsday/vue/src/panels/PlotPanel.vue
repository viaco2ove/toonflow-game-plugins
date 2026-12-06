<script setup lang="ts">
/** ★ 系统面板-剧情页（2026-12-07 剧情.路段.发言.md）：按段查看剧情记录（旁白/角色发言/玩家），可继续聊天 */
import { computed, ref } from "vue";
import type { SegLogEntry } from "../../convoy/segCast";

const props = defineProps<{
  log?: SegLogEntry[];
  plotLine?: string;
  currentSeg?: string;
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
const input = ref("");
function send(): void {
  const t = input.value.trim();
  if (!t) return;
  input.value = "";
  emit("send", t);
}
function kindTag(e: SegLogEntry): string {
  return e.kind === "narration" ? "旁白" : e.kind === "player" ? "玩家" : e.name;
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
      <div class="plp__row">
        <input v-model="input" class="plp__input" placeholder="对当前剧情接一句话（继续聊天）…" maxlength="60" @keyup.enter="send" />
        <button class="plp__btn" :disabled="!input.trim()" @click="send">发送</button>
      </div>
    </div>
    <div v-if="!groups.length" class="plp__empty">还没有剧情记录（进段有 30% 概率触发剧情聊天框）</div>
    <div v-for="[seg, list] in groups" :key="seg" class="plp__card" :class="{ 'plp__card--cur': seg === currentSeg }">
      <div class="plp__seg">路段 #{{ seg }}{{ seg === currentSeg ? "（当前）" : "" }}</div>
      <div v-for="(e, i) in list" :key="i" class="plp__msg" :class="{ 'plp__msg--nar': e.kind === 'narration', 'plp__msg--me': e.kind === 'player' }">
        <span class="plp__name">{{ kindTag(e) }}</span>
        <span class="plp__text">{{ e.text }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plp { display: flex; flex-direction: column; gap: 8px; }
.plp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.plp__card--cur { border-color: rgba(255, 215, 106, 0.45); }
.plp__row { display: flex; gap: 8px; align-items: center; }
.plp__k { flex: 0 0 60px; color: #93a2b3; font-size: 12px; }
.plp__v { color: #e8eef5; font-size: 12px; line-height: 1.6; }
.plp__v--nar { color: #d8c9a3; font-style: italic; }
.plp__btns { display: flex; gap: 6px; }
.plp__btn { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
.plp__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.plp__input { flex: 1 1 auto; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 8px; }
.plp__empty { color: #93a2b3; font-size: 12px; padding: 12px 4px; }
.plp__seg { color: #ffd76a; font-size: 11px; font-weight: 700; }
.plp__msg { display: flex; flex-direction: column; gap: 1px; padding-left: 4px; }
.plp__name { color: #9fc4ff; font-size: 10px; }
.plp__msg--nar .plp__name { color: #ffd76a; }
.plp__msg--me .plp__name { color: #7ed07e; }
.plp__text { color: #e8eef5; font-size: 12px; line-height: 1.6; white-space: pre-line; }
.plp__msg--nar .plp__text { color: #d8c9a3; font-style: italic; }
</style>
