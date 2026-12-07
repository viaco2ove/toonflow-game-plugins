<script setup lang="ts">
/** ★ 剧情聊天框浮层（2026-12-07 剧情.路段.发言.md）：进段命中剧情概率时自动弹出，
 *  旁白+角色发言打字机上屏；可收起，系统面板「剧情」页签可查看/继续。
 *  ★ 2026-12-10 用户要求：
 *    ① 可拖动 + 可全屏（⛶），全屏时铺满视口；
 *    ② 与「短信群聊」一致：**显示谁发言、谁沉默**（沉默者行先行，灰色头像行）；
 *    ③ **不被系统设置面板挡住**（.sys-panel z-index=9997 → 本框 z-index 必须更高）。 */
import { ref, watch, nextTick, onBeforeUnmount } from "vue";
import type { PlotMsg } from "../convoy/plotStore";

const props = defineProps<{
  open?: boolean;
  messages?: PlotMsg[];
  plotLine?: string;
}>();
const emit = defineEmits<{ (e: "close"): void; (e: "send", text: string): void }>();

const input = ref("");
const boxRef = ref<HTMLElement | null>(null);
const rootRef = ref<HTMLElement | null>(null);
/** 全屏态（铺满视口） */
const full = ref(false);
/** 拖动位置（视口坐标，fixed 定位）；null = 用默认右上角 */
const pos = ref<{ x: number; y: number } | null>(null);

watch(() => props.messages?.length, async () => {
  await nextTick();
  if (boxRef.value) boxRef.value.scrollTop = boxRef.value.scrollHeight;
});

// ---------- 拖动 ----------
let dragging = false;
let dragOff = { x: 0, y: 0 };
function onHeadDown(e: PointerEvent): void {
  // 全屏态不拖（已是整屏）；点按钮也不启动拖动
  if (full.value) return;
  const t = e.target as HTMLElement;
  if (t && t.closest("button")) return;
  const el = rootRef.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  dragging = true;
  dragOff = { x: e.clientX - r.left, y: e.clientY - r.top };
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  e.preventDefault();
}
function onHeadMove(e: PointerEvent): void {
  if (!dragging) return;
  const w = window.innerWidth, h = window.innerHeight;
  const el = rootRef.value;
  const bw = el?.offsetWidth || 300, bh = el?.offsetHeight || 200;
  // 限制在视口内（留边）
  const x = Math.max(4, Math.min(w - bw - 4, e.clientX - dragOff.x));
  const y = Math.max(4, Math.min(h - bh - 4, e.clientY - dragOff.y));
  pos.value = { x, y };
}
function onHeadUp(e: PointerEvent): void {
  if (!dragging) return;
  dragging = false;
  (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
}
/** 双击标题：拖动 ↔ 全屏 快捷切换 */
function onHeadDbl(): void {
  toggleFull();
}
function toggleFull(): void {
  full.value = !full.value;
  if (full.value) pos.value = null;
}
/** 复位到默认位置 */
function resetPos(): void {
  pos.value = null;
}

onBeforeUnmount(() => { dragging = false; });

function send(): void {
  const t = input.value.trim();
  if (!t) return;
  input.value = "";
  emit("send", t);
}
</script>

<template>
  <div
    v-if="open"
    ref="rootRef"
    class="pcb"
    :class="{ 'pcb--full': full, 'pcb--dragging': dragging }"
    :style="full || !pos ? undefined : { left: pos.x + 'px', top: pos.y + 'px' }"
    @pointermove="onHeadMove"
    @pointerup="onHeadUp"
    @pointercancel="onHeadUp"
  >
    <div class="pcb__head" @pointerdown="onHeadDown" @dblclick="onHeadDbl" title="拖动移动 · 双击标题全屏">
      <span class="pcb__title">📖 剧情</span>
      <span class="pcb__line" :title="plotLine || ''">{{ (plotLine || "").slice(0, 26) }}{{ (plotLine || "").length > 26 ? "…" : "" }}</span>
      <button class="pcb__btn" title="复位位置" @click.stop="resetPos">⌖</button>
      <button class="pcb__btn" :title="full ? '退出全屏' : '全屏'" @click.stop="toggleFull">{{ full ? "⤡" : "⛶" }}</button>
      <button class="pcb__x" title="收起（系统面板-剧情可继续）" @click.stop="emit('close')">✕</button>
    </div>
    <div ref="boxRef" class="pcb__body">
      <template v-for="m in (messages || [])" :key="m.id">
        <!-- ★ 沉默行（fs 短信群聊同款）：本轮没发言的人，灰色头像 + 名字 -->
        <div v-if="m.kind === 'silent'" class="pcb__msg pcb__msg--silent">
          <span
            v-for="sp in (m.silent || [])"
            :key="sp.roleId"
            class="pcb__avatar"
            :title="sp.roleName"
          >{{ (sp.roleName || sp.roleId || "?").slice(0, 1) }}</span>
          <span class="pcb__text pcb__text--silent">{{ m.text }}</span>
        </div>
        <!-- ★ 编排思考中占位 -->
        <div v-else-if="m.kind === 'thinking'" class="pcb__msg pcb__msg--thinking">
          <span class="pcb__name">系统</span>
          <span class="pcb__text pcb__text--thinking">{{ m.text }}<span class="pcb__cursor">▍</span></span>
        </div>
        <!-- 普通发言 / 旁白 / 玩家 -->
        <div
          v-else
          class="pcb__msg"
          :class="{ 'pcb__msg--nar': m.kind === 'narration' || m.from === 'narration', 'pcb__msg--me': m.kind === 'player' || m.from === 'player' }"
        >
          <span class="pcb__name">{{ m.name }}</span>
          <span class="pcb__text">{{ m.text }}<span v-if="m.typing" class="pcb__cursor">▍</span></span>
        </div>
      </template>
      <div v-if="!messages?.length" class="pcb__empty">剧情尚未展开…</div>
    </div>
    <div class="pcb__foot">
      <input v-model="input" class="pcb__input" placeholder="接一句剧情…" maxlength="60" @keyup.enter="send" />
      <button class="pcb__send" @click="send">发送</button>
    </div>
  </div>
</template>

<style scoped>
/* ★ z-index 必须高于系统设置面板（.sys-panel=9997 / --fullscreen=9998），
   否则开系统设置时剧情框被压到下面看不见。 */
.pcb {
  position: fixed;
  right: 12px;
  top: 110px;
  width: 300px;
  max-height: 46%;
  display: flex;
  flex-direction: column;
  background: rgba(14, 16, 22, 0.9);
  border: 1px solid rgba(255, 231, 158, 0.35);
  border-radius: 10px;
  z-index: 10020;
  pointer-events: auto;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.5);
  user-select: none;
}
/* 全屏：铺满视口 */
.pcb--full {
  right: 0;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  max-height: none;
  border-radius: 0;
  border: none;
  background: rgba(10, 12, 17, 0.96);
}
.pcb--dragging { opacity: 0.94; }
.pcb__head { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid rgba(255,255,255,0.08); cursor: grab; }
.pcb--dragging .pcb__head { cursor: grabbing; }
.pcb__title { color: #ffe79e; font-size: 12px; font-weight: 700; flex: 0 0 auto; }
.pcb__line { color: #93a2b3; font-size: 10px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pcb__btn { border: none; background: none; color: #93a2b3; cursor: pointer; font-size: 12px; padding: 0 2px; }
.pcb__btn:hover { color: #ffe79e; }
.pcb__x { border: none; background: none; color: #93a2b3; cursor: pointer; font-size: 12px; }
.pcb__body { flex: 1 1 auto; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.pcb__msg { display: flex; flex-direction: column; gap: 1px; }
.pcb__name { color: #9fc4ff; font-size: 10px; }
.pcb__msg--nar .pcb__name { color: #ffd76a; }
.pcb__msg--me .pcb__name { color: #7ed07e; }
.pcb__text { color: #e8eef5; font-size: 12px; line-height: 1.55; white-space: pre-line; }
.pcb__msg--nar .pcb__text { color: #d8c9a3; font-style: italic; }
/* ★ 沉默行（fs 同款）：灰色小头像 + 「沉默：A、B」 */
.pcb__msg--silent { flex-direction: row; align-items: center; gap: 4px; flex-wrap: wrap; margin: 2px 0; }
.pcb__avatar {
  width: 24px; height: 24px; border-radius: 50%;
  background: rgba(255, 255, 255, 0.08);
  color: #93a2b3; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center;
  opacity: 0.45; filter: grayscale(0.7); flex: 0 0 auto;
}
.pcb__text--silent { color: #7d8794; font-size: 11px; flex: 1 1 auto; min-width: 120px; }
.pcb__text--thinking { color: #8fa3b8; font-size: 11px; font-style: italic; }
.pcb__cursor { color: #ffe79e; animation: pcb-blink 0.8s steps(1) infinite; }
.pcb__empty { color: #93a2b3; font-size: 11px; }
.pcb__foot { display: flex; gap: 6px; padding: 6px 8px; border-top: 1px solid rgba(255,255,255,0.08); }
.pcb__input { flex: 1 1 auto; background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 8px; }
.pcb__send { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
@keyframes pcb-blink { 50% { opacity: 0; } }
</style>
