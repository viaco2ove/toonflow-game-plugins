<script setup lang="ts">
/**
 * DungeonStoryModal.vue —— 剧情副本弹窗（可拖动 / 可全屏）
 * ============================================================
 * 进剧情副本自动弹出；入场剧情与各种触发剧情都显示在这里。
 * 两种模式：
 *   · 台词模式（默认）：最新一段剧情，大字显示（像宿主的单人形象+台词）
 *   · 历史模式：全部剧情记录按时间排列（像聊天记录）
 */
import { computed, ref, watch } from "vue";

const props = defineProps<{
  /** 副本名 */
  title?: string;
  /** 副本背景（入场剧情用） */
  desc?: string;
  /** 剧情记录（最新在最后） */
  log?: Array<{ who: string; text: string; at?: number }>;
  /** 未读数（有新剧情时历史按钮上提示） */
  unread?: number;
  /**
   * ★ 心结点的选项（2026-12-15，诡异副本.增强.v2.详细.md §3.9）
   *   有它 → 弹窗进入「选择」态：显示提问 + 三个选项按钮。
   *   玩家点了 → emit("choose", option) → 前端发 sys_dungeon_choice。
   */
  choice?: { who?: string; text?: string; options: Array<{ id: string; text: string }> } | null;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "choose", option: { id: string; text: string }): void;
}>();

/* ---------- 拖动 ---------- */
const pos = ref({ x: 0, y: 0 });
const dragging = ref(false);
let dragFrom = { x: 0, y: 0, ox: 0, oy: 0 };
function onHeadDown(e: PointerEvent): void {
  if (fullscreen.value) return;
  const t = e.target as HTMLElement;
  if (t && t.closest("button")) return;
  dragging.value = true;
  dragFrom = { x: e.clientX, y: e.clientY, ox: pos.value.x, oy: pos.value.y };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onHeadMove(e: PointerEvent): void {
  if (!dragging.value) return;
  pos.value = { x: dragFrom.ox + (e.clientX - dragFrom.x), y: dragFrom.oy + (e.clientY - dragFrom.y) };
}
function onHeadUp(e: PointerEvent): void {
  dragging.value = false;
  (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
}

/* ---------- 全屏 ---------- */
const fullscreen = ref(false);
function toggleFull(): void {
  fullscreen.value = !fullscreen.value;
  if (!fullscreen.value) pos.value = { x: 0, y: 0 };
}

/* ---------- 台词 / 历史模式 ---------- */
const mode = ref<"line" | "history">("line");
const logList = computed(() => props.log || []);
const last = computed(() => logList.value[logList.value.length - 1] || null);

/** 切到历史模式时滚动到底 */
const histEl = ref<HTMLElement | null>(null);
watch(mode, (m) => {
  if (m === "history") {
    requestAnimationFrame(() => {
      const el = histEl.value;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
});
/** 新剧情到达且在台词模式 → 闪一下说话人 */
watch(() => logList.value.length, () => { /* 台词模式直接绑 last，自动更新 */ });
</script>

<template>
  <div class="dsm" :class="{ 'dsm--full': fullscreen }" :style="fullscreen ? undefined : { transform: `translate(${pos.x}px, ${pos.y}px)` }">
    <div class="dsm__head" @pointerdown="onHeadDown" @pointermove="onHeadMove" @pointerup="onHeadUp" @pointercancel="onHeadUp">
      <span class="dsm__title">📖 {{ title || "剧情副本" }}</span>
      <span class="dsm__drag" title="按住拖动">⠿</span>
      <button class="dsm__x" :class="{ 'dsm__x--on': mode === 'history' }" :title="mode === 'history' ? '台词模式' : '历史记录'" @pointerdown.stop @click="mode = mode === 'history' ? 'line' : 'history'">
        {{ mode === "history" ? "💬" : "📜" }}{{ unread ? ` ${unread}` : "" }}
      </button>
      <button class="dsm__x" :title="fullscreen ? '退出全屏' : '全屏显示'" @pointerdown.stop @click="toggleFull">{{ fullscreen ? "◱" : "⛶" }}</button>
      <button class="dsm__x" title="关闭" @pointerdown.stop @click="emit('close')">×</button>
    </div>

    <!-- 台词模式：最新一段剧情大字显示 -->
    <div v-if="mode === 'line'" class="dsm__line">
      <!-- ★ 选择态：心结点的三个选项（诡异副本） -->
      <div v-if="choice && choice.options && choice.options.length" class="dsm__stage dsm__stage--choice">
        <div class="dsm__who">{{ choice.who || "？？？" }}</div>
        <div class="dsm__text">{{ choice.text || "她在等你的回答。" }}</div>
        <div class="dsm__opts">
          <button
            v-for="o in choice.options"
            :key="o.id"
            class="dsm__opt"
            @pointerdown.stop
            @click="emit('choose', o)"
          >{{ o.text }}</button>
        </div>
        <div class="dsm__tip">你的回答会被记住 —— 它决定你能不能解开她的心结</div>
      </div>
      <div v-else-if="last" class="dsm__stage">
        <div class="dsm__who">{{ last.who }}</div>
        <div class="dsm__text">{{ last.text }}</div>
      </div>
      <div v-else class="dsm__stage dsm__stage--empty">
        <div class="dsm__who">入场</div>
        <div class="dsm__text">{{ desc || "走近场景里的物件，剧情会在这里展开。" }}</div>
      </div>
      <div v-if="!(choice && choice.options && choice.options.length)" class="dsm__tip">去场景里的物件前「🔍 探查」，剧情会继续展开</div>
    </div>

    <!-- 历史模式：全部记录 -->
    <div v-else class="dsm__hist" ref="histEl">
      <div v-if="!logList.length" class="dsm__hint">还没有剧情记录</div>
      <div v-for="(r, i) in logList" :key="i" class="dsm__rec">
        <div class="dsm__rec__who">{{ r.who }}</div>
        <div class="dsm__rec__text">{{ r.text }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dsm {
  position: fixed;
  left: 50%;
  top: 50%;
  margin-left: -260px;
  margin-top: -180px;
  width: 520px;
  max-width: 92vw;
  height: 360px;
  max-height: 84vh;
  display: flex;
  flex-direction: column;
  background: rgba(12, 14, 19, 0.96);
  border: 1px solid rgba(184,146,95,0.2);
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
  /* ★ 独立浮层（已移出系统面板）：z-index 高于 HUD/系统面板(9997~10002)，
     否则副本入场剧情与心结点选项会被 HUD 盖住。 */
  z-index: 10004;
}
.dsm--full {
  left: 0;
  top: 0;
  margin: 0;
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  border-radius: 0;
}
.dsm__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  cursor: grab;
  user-select: none;
}
.dsm__head:active { cursor: grabbing; }
.dsm__title { font-size: 13px; color: var(--cd-gold-hi); font-weight: 600; }
.dsm__drag { font-size: 12px; color: #5c6a78; }
.dsm__x {
  margin-left: auto;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #cfd8e3;
  cursor: pointer;
}
.dsm__x + .dsm__x { margin-left: 0; }
.dsm__x--on { background: rgba(184,146,95,0.14); border-color: rgba(184,146,95,0.32); color: var(--cd-gold-hi); }
.dsm__line { flex: 1; display: flex; flex-direction: column; padding: 14px 18px; overflow: auto; }
.dsm__stage { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
.dsm__stage--empty { opacity: 0.75; }
.dsm__stage--choice { justify-content: center; }
/* ★ 选择态的选项按钮 */
.dsm__opts { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
.dsm__opt {
  font-size: 13px;
  text-align: left;
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px solid rgba(184,146,95,0.28);
  background: var(--cd-panel-2);
  color: var(--cd-gold-hi);
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease;
}
.dsm__opt:hover { background: var(--cd-panel-3); transform: translateX(2px); }
.dsm__who { font-size: 12px; color: var(--cd-gold-hi); font-weight: 600; }
.dsm__text { font-size: 16px; color: #e8eef5; line-height: 1.8; }
.dsm__tip { font-size: 11px; color: #6f7d8b; border-top: 1px dashed rgba(255, 255, 255, 0.08); padding-top: 8px; }
.dsm__hist { flex: 1; padding: 10px 14px; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.dsm__hint { font-size: 12px; color: #7d8b99; }
.dsm__rec { background: rgba(255, 255, 255, 0.04); border-radius: 6px; padding: 7px 10px; }
.dsm__rec__who { font-size: 11px; color: var(--cd-gold-hi); margin-bottom: 3px; }
.dsm__rec__text { font-size: 12px; color: #dfe8f0; line-height: 1.6; }
</style>
