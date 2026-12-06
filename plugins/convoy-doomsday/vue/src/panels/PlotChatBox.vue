<script setup lang="ts">
/** ★ 剧情聊天框浮层（2026-12-07 剧情.路段.发言.md）：进段命中剧情概率时自动弹出，
 *  旁白+角色发言打字机上屏；可收起，系统面板「剧情」页签可查看/继续。 */
import { ref, watch, nextTick } from "vue";

const props = defineProps<{
  open?: boolean;
  messages?: Array<{ id: string; from: string; name: string; text: string; typing: boolean; at: number }>;
  plotLine?: string;
}>();
const emit = defineEmits<{ (e: "close"): void; (e: "send", text: string): void }>();

const input = ref("");
const boxRef = ref<HTMLElement | null>(null);
watch(() => props.messages?.length, async () => {
  await nextTick();
  if (boxRef.value) boxRef.value.scrollTop = boxRef.value.scrollHeight;
});
function send(): void {
  const t = input.value.trim();
  if (!t) return;
  input.value = "";
  emit("send", t);
}
</script>

<template>
  <div v-if="open" class="pcb">
    <div class="pcb__head">
      <span class="pcb__title">📖 剧情</span>
      <span class="pcb__line" :title="plotLine || ''">{{ (plotLine || "").slice(0, 26) }}{{ (plotLine || "").length > 26 ? "…" : "" }}</span>
      <button class="pcb__x" title="收起（系统面板-剧情可继续）" @click="emit('close')">✕</button>
    </div>
    <div ref="boxRef" class="pcb__body">
      <div v-for="m in (messages || [])" :key="m.id" class="pcb__msg" :class="{ 'pcb__msg--nar': m.from === 'narration', 'pcb__msg--me': m.from === 'player' }">
        <span class="pcb__name">{{ m.name }}</span>
        <span class="pcb__text">{{ m.text }}<span v-if="m.typing" class="pcb__cursor">▍</span></span>
      </div>
      <div v-if="!messages?.length" class="pcb__empty">剧情尚未展开…</div>
    </div>
    <div class="pcb__foot">
      <input v-model="input" class="pcb__input" placeholder="接一句剧情…" maxlength="60" @keyup.enter="send" />
      <button class="pcb__send" @click="send">发送</button>
    </div>
  </div>
</template>

<style scoped>
.pcb { position: absolute; right: 12px; top: 110px; width: 300px; max-height: 46%; display: flex; flex-direction: column; background: rgba(14, 16, 22, 0.88); border: 1px solid rgba(255, 231, 158, 0.35); border-radius: 10px; z-index: 55; pointer-events: auto; box-shadow: 0 6px 22px rgba(0,0,0,.5); }
.pcb__head { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid rgba(255,255,255,0.08); }
.pcb__title { color: #ffe79e; font-size: 12px; font-weight: 700; flex: 0 0 auto; }
.pcb__line { color: #93a2b3; font-size: 10px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pcb__x { border: none; background: none; color: #93a2b3; cursor: pointer; font-size: 12px; }
.pcb__body { flex: 1 1 auto; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.pcb__msg { display: flex; flex-direction: column; gap: 1px; }
.pcb__name { color: #9fc4ff; font-size: 10px; }
.pcb__msg--nar .pcb__name { color: #ffd76a; }
.pcb__msg--me .pcb__name { color: #7ed07e; }
.pcb__text { color: #e8eef5; font-size: 12px; line-height: 1.55; white-space: pre-line; }
.pcb__msg--nar .pcb__text { color: #d8c9a3; font-style: italic; }
.pcb__cursor { color: #ffe79e; animation: pcb-blink .8s steps(1) infinite; }
.pcb__empty { color: #93a2b3; font-size: 11px; }
.pcb__foot { display: flex; gap: 6px; padding: 6px 8px; border-top: 1px solid rgba(255,255,255,0.08); }
.pcb__input { flex: 1 1 auto; background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 8px; }
.pcb__send { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
@keyframes pcb-blink { 50% { opacity: 0; } }
</style>
