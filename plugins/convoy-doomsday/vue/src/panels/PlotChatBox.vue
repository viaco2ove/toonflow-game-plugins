<script setup lang="ts">
/** ★ 剧情聊天框浮层（2026-12-07 剧情.路段.发言.md）：进段命中剧情概率时自动弹出，
 *  旁白+角色发言打字机上屏；可收起，系统面板「剧情」页签可查看/继续。
 *  ★ 2026-12-10 用户要求：
 *    ① 可拖动 + 可全屏（⛶），全屏时铺满视口；
 *    ② 与「短信群聊」一致：**显示谁发言、谁沉默**（沉默者行先行，灰色头像行）；
 *    ③ **不被系统设置面板挡住**（.sys-panel z-index=9997 → 本框 z-index 必须更高）；
 *    ④ **@ 点名候选（抄短信群聊 SmsPanel 同款交互）**：输入 @ 弹在场角色候选，
 *       ↑↓/Enter/Tab/Esc 键盘导航，选中替换为「@名字 」——后端 @ 正则点名机制自动生效。 */
import { ref, computed, watch, nextTick, onBeforeUnmount } from "vue";
import type { PlotMsg } from "../convoy/plotStore";

const props = defineProps<{
  open?: boolean;
  messages?: PlotMsg[];
  plotLine?: string;
  /** 在场角色名册（@ 候选；App.vue 传 buildSegCast 产出，已滤玩家） */
  members?: Array<{ id: string; name: string }>;
  /** ★ 角色头像映射 roleId → 头像 URL（App.vue 传 sysSmsAvatarMap，同短信群聊同源） */
  avatarMap?: Record<string, string>;
  /** ★ 玩家自己的头像 URL（玩家消息气泡用；空串回退首字） */
  playerAvatar?: string;
  /** ★ 聊天记录（plot_log 全量；App.vue 传 sysPlotLog）—— 并入主滚动区瀑布式加载 */
  history?: Array<{ id?: string; seg?: string; roleId?: string; name: string; text: string; at?: number; kind?: string }>;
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
  mentionOpen.value = false;
  emit("send", t);
}

/* ---------- ★ 头像（2026-12-12 对齐短信群聊：真实头像图，缺省回退首字/emoji） ---------- */
const avatarMap = computed<Record<string, string>>(() => props.avatarMap || {});
/** 角色头像 URL（按 roleId 查；玩家用 playerAvatar） */
function avatarUrl(roleId: string): string {
  const id = String(roleId || "");
  if (!id) return "";
  if (id === "player") return String(props.playerAvatar || "");
  return String(avatarMap.value[id] || "");
}
/** 头像回退：首字（群聊同款） */
function avatarText(name: string): string {
  return (name || "?").trim().slice(0, 1);
}
/** 消息头像：旁白 📖 / 系统 ⚙ / 玩家 👤 / 角色首字 */
function msgAvatar(m: PlotMsg): { url: string; text: string } {
  if (m.kind === "narration" || m.from === "narration") return { url: "", text: "📖" };
  if (m.kind === "thinking" || m.from === "system") return { url: "", text: "⚙" };
  const url = avatarUrl(m.from);
  return { url, text: avatarText(m.name) };
}
/** ★ 历史记录头像（2026-12-12 用户要求：历史也要聊天气泡样式，不再是单行截断表格行）：
 *  与 msgAvatar 同口径——旁白 📖 / 玩家头像 / 角色头像（roleId 查 sysSmsAvatarMap）/ 首字回退 */
function histAvatar(h: { roleId?: string; name: string; kind?: string }): { url: string; text: string } {
  if (h.kind === "narration" || h.name === "旁白") return { url: "", text: "📖" };
  const url = avatarUrl(String(h.roleId || ""));
  return { url, text: avatarText(h.name) };
}

/* ---------- ★ 聊天记录：瀑布式滚动加载（2026-12-12 用户要求删掉「📜 记录」按钮） ----------
 *   历史记录直接并入主滚动区（时间正序：旧在上、最新在下，与实时消息衔接），
 *   初始只渲染最近 HIST_STEP 条；滚动到顶部附近自动再加载一批更早的，
 *   并**保住滚动位置**（加载后把 scrollTop 下移到新内容的底边，避免画面跳）。 */
const HIST_STEP = 20;
/** 当前渲染的历史条数（从最新往回取 window 条） */
const histShown = ref(HIST_STEP);
/** 历史全量（时间正序；plot_log 本身就是正序追加） */
const historyAll = computed(() => (Array.isArray(props.history) ? props.history : []));
/** 实际渲染的历史窗口：最后 histShown 条 */
const historyRows = computed(() => historyAll.value.slice(-histShown.value));
/** 还有更早的没渲染 */
const histHasMore = computed(() => histShown.value < historyAll.value.length);
/** 加载中提示（避免连续触发） */
const histLoading = ref(false);

function onBodyScroll(): void {
  const el = boxRef.value;
  if (!el || histLoading.value || !histHasMore.value) return;
  if (el.scrollTop > 60) return;                      // 离顶部还远，不加载
  histLoading.value = true;
  const before = el.scrollHeight;
  histShown.value += HIST_STEP;
  void nextTick(() => {
    // 保住滚动位置：新内容插在上方，把 scrollTop 下移到「原可视内容」处
    if (boxRef.value) boxRef.value.scrollTop = boxRef.value.scrollHeight - before + el.scrollTop;
    histLoading.value = false;
  });
}
/** 新历史到来时保持窗口不缩小（否则回滚会突然少一大截） */
watch(() => props.history?.length, (n) => {
  const total = Number(n || 0);
  if (histShown.value < HIST_STEP) histShown.value = HIST_STEP;
  // 窗口跟随总量：只增不减，保证「更早的」还能往上滚出来
  if (histShown.value > total + HIST_STEP) histShown.value = total + HIST_STEP;
});
function fmtTime(at?: number): string {
  const t = Number(at || 0);
  if (!t) return "";
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------- ★ @ 点名候选（2026-12-10 抄短信群聊 SmsPanel 同款交互） ---------- */
const mentionOpen = ref(false);
const mentionQuery = ref("");
const mentionIdx = ref(0);
const inputEl = ref<HTMLTextAreaElement | null>(null);

/** 可 @ 的角色（props.members，已滤玩家；按名字去重兜底） */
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

/** ★ 成员卡行点击：在输入框插入 @名字（短信群聊同款，点了就能点名） */
function insertMention(cand: { id: string; name: string }): void {
  const el = inputEl.value;
  if (!el) return;
  const pos0 = el.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos0);
  const at = before.lastIndexOf("@");
  const ins = "@" + cand.name + " ";
  const head = at >= 0 ? before.slice(0, at) : before;
  const tail = input.value.slice(pos0);
  input.value = head + ins + tail;
  const caret = (head + ins).length;
  mentionOpen.value = false;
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
  if (e.shiftKey) return;   // Shift+Enter → 换行（textarea 默认行为）
  e.preventDefault();
  send();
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
    <div ref="boxRef" class="pcb__body" @scroll.passive="onBodyScroll">
      <!-- ★ 瀑布式历史（2026-12-12）：滚到顶部自动加载更早一批 -->
      <div v-if="histHasMore" class="pcb__hmore" @click="histShown += HIST_STEP">
        {{ histLoading ? "加载更早的记录…" : `↑ 上滑加载更早的记录（还有 ${historyAll.length - histShown} 条）` }}
      </div>
      <!-- ★ 历史记录（2026-12-12 用户要求改成聊天气泡样式）：与本次对话同款结构
           （左头像 + 右名字/完整多行文本），只是整体略淡做年代区分；时间戳缀在名字后。
           布幕式加载不变：滚到顶部自动加载更早一批（onBodyScroll）。 -->
      <div
        v-for="(h, i) in historyRows"
        :key="'h' + (h.id || i)"
        class="pcb__msg pcb__msg--row pcb__msg--hist"
        :class="{ 'pcb__msg--nar': h.kind === 'narration' || h.name === '旁白' }"
      >
        <span class="pcb__avatar">
          <img v-if="histAvatar(h).url" :src="histAvatar(h).url" alt="" class="pcb__avatar-img" />
          <template v-else>{{ histAvatar(h).text }}</template>
        </span>
        <span class="pcb__main">
          <span class="pcb__name">{{ h.name }}<span v-if="h.at" class="pcb__htime">{{ fmtTime(h.at) }}</span></span>
          <span class="pcb__text">{{ h.text }}</span>
        </span>
      </div>
      <div v-if="historyRows.length" class="pcb__hdiv">以上是历史记录 · 以下是本次对话</div>
      <!-- ★ 在场成员卡行（短信群聊同款）：头像卡片一行，点击即 @ 该角色 -->
      <div v-if="mentionCandidates.length" class="pcb__roster">
        <button
          v-for="c in mentionCandidates"
          :key="'r' + c.id"
          class="pcb__rcard"
          :title="'@' + c.name"
          @click="insertMention(c)"
        >
          <span class="pcb__ravatar">
            <img v-if="avatarUrl(c.id)" :src="avatarUrl(c.id)" alt="" />
            <template v-else>{{ c.name.slice(0, 1) }}</template>
          </span>
          <span class="pcb__rname">{{ c.name }}</span>
        </button>
      </div>
      <template v-for="m in (messages || [])" :key="m.id">
        <!-- ★ 沉默行（fs 短信群聊同款）：本轮没发言的人，灰色头像 + 名字 -->
        <div v-if="m.kind === 'silent'" class="pcb__msg pcb__msg--silent">
          <span
            v-for="sp in (m.silent || [])"
            :key="sp.roleId"
            class="pcb__avatar"
            :title="sp.roleName"
          >
            <img v-if="avatarUrl(sp.roleId)" :src="avatarUrl(sp.roleId)" alt="" class="pcb__avatar-img" />
            <template v-else>{{ (sp.roleName || sp.roleId || "?").slice(0, 1) }}</template>
          </span>
          <span class="pcb__text pcb__text--silent">{{ m.text }}</span>
        </div>
        <!-- ★ 编排思考中占位 -->
        <div v-else-if="m.kind === 'thinking'" class="pcb__msg pcb__msg--thinking">
          <span class="pcb__avatar pcb__avatar--sys">⚙</span>
          <span class="pcb__name">系统</span>
          <span class="pcb__text pcb__text--thinking">{{ m.text }}<span class="pcb__cursor">▍</span></span>
        </div>
        <!-- 普通发言 / 旁白 / 玩家（★ 带头像，短信群聊同款） -->
        <div
          v-else
          class="pcb__msg pcb__msg--row"
          :class="{ 'pcb__msg--nar': m.kind === 'narration' || m.from === 'narration', 'pcb__msg--me': m.kind === 'player' || m.from === 'player' }"
        >
          <span class="pcb__avatar">
            <img v-if="msgAvatar(m).url" :src="msgAvatar(m).url" alt="" class="pcb__avatar-img" />
            <template v-else>{{ msgAvatar(m).text }}</template>
          </span>
          <span class="pcb__main">
            <span class="pcb__name">{{ m.name }}</span>
            <span class="pcb__text">{{ m.text }}<span v-if="m.typing" class="pcb__cursor">▍</span></span>
          </span>
        </div>
      </template>
      <div v-if="!messages?.length" class="pcb__empty">剧情尚未展开…</div>
    </div>
    <div class="pcb__foot">
      <!-- ★ @ 点名候选浮层（短信群聊同款）：输入 @ 弹出，↑↓ 选择 / Enter·Tab 选中 / Esc 关闭 -->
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
        class="pcb__input"
        placeholder="接一句剧情… 输入 @ 点名角色"
        maxlength="120"
        rows="1"
        @input="detectMention"
        @click="detectMention"
        @keydown="onKeydown"
      ></textarea>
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
  border: 1px solid rgba(184,146,95,0.25);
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
.pcb__title { color: var(--cd-gold-hi); font-size: 12px; font-weight: 700; flex: 0 0 auto; }
.pcb__line { color: #93a2b3; font-size: 10px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pcb__btn { border: none; background: none; color: #93a2b3; cursor: pointer; font-size: 12px; padding: 0 2px; }
.pcb__btn:hover { color: var(--cd-gold-hi); }
.pcb__btn--on { color: var(--cd-gold-hi); background: rgba(184,146,95,0.12); border-radius: 4px; }
/* ★ 在场成员卡行（短信群聊同款） */
.pcb__roster { display: flex; gap: 6px; overflow-x: auto; padding: 2px 0 5px; border-bottom: 1px dashed rgba(255,255,255,0.1); }
.pcb__rcard { display: flex; flex-direction: column; align-items: center; gap: 2px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.09); border-radius: 6px; padding: 3px 5px; cursor: pointer; flex: 0 0 auto; }
.pcb__rcard:hover { border-color: rgba(184,146,95,0.35); background: rgba(184,146,95,0.08); }
.pcb__ravatar { width: 26px; height: 26px; border-radius: 50%; overflow: hidden; background: rgba(255,255,255,0.08); color: var(--cd-gold-hi); font-size: 11px; display: inline-flex; align-items: center; justify-content: center; }
.pcb__ravatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pcb__rname { font-size: 9px; color: #9fb0c2; max-width: 44px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* ★ 聊天记录抽屉 */
/* ★ 瀑布式历史（2026-12-12）：顶部加载提示 / 历史行 / 与实时消息的分隔 */
.pcb__hmore { font-size: 11px; color: var(--cd-gold-hi); text-align: center; padding: 5px 0; cursor: pointer; opacity: 0.75; }
.pcb__hmore:hover { opacity: 1; }
.pcb__hdiv { font-size: 10px; color: #8b98a8; text-align: center; margin: 6px 0 4px; position: relative; }
.pcb__hdiv::before, .pcb__hdiv::after { content: ""; position: absolute; top: 50%; width: 28%; height: 1px; background: rgba(255,255,255,0.12); }
.pcb__hdiv::before { left: 0; } .pcb__hdiv::after { right: 0; }
/* ★ 历史记录行（2026-12-12 改版）：与实时消息同款气泡结构（--row 复用），仅整体略淡
   区分「历史 / 本次对话」；时间戳小字缀在名字右侧。旧单行截断表格行（pcb__hrow/hname/htext）已废。 */
.pcb__msg--hist { opacity: 0.8; }
.pcb__htime { color: #6c7a88; font-size: 9px; margin-left: 6px; font-weight: 400; }
.pcb__x { border: none; background: none; color: #93a2b3; cursor: pointer; font-size: 12px; }
.pcb__body { flex: 1 1 auto; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.pcb__msg { display: flex; flex-direction: column; gap: 1px; }
/* ★ 带头像的发言行（短信群聊同款：左头像 + 右名字/文本） */
.pcb__msg--row { flex-direction: row; align-items: flex-start; gap: 6px; }
.pcb__main { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
.pcb__avatar-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pcb__avatar--sys { opacity: 0.75; }
.pcb__name { color: #9fc4ff; font-size: 10px; }
.pcb__msg--nar .pcb__name { color: var(--cd-gold-hi); }
.pcb__msg--me .pcb__name { color: #7ed07e; }
.pcb__text { color: #e8eef5; font-size: 12px; line-height: 1.55; white-space: pre-line; }
.pcb__msg--nar .pcb__text { color: #d8c9a3; font-style: italic; }
/* ★ 沉默行（fs 同款）：灰色小头像 + 「沉默：A、B」 */
.pcb__msg--silent { flex-direction: row; align-items: center; gap: 4px; flex-wrap: wrap; margin: 2px 0; }
.pcb__avatar {
  width: 24px; height: 24px; border-radius: 50%; overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
  color: #93a2b3; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center;
  opacity: 0.45; filter: grayscale(0.7); flex: 0 0 auto;
}
.pcb__text--silent { color: #7d8794; font-size: 11px; flex: 1 1 auto; min-width: 120px; }
.pcb__text--thinking { color: #8fa3b8; font-size: 11px; font-style: italic; }
.pcb__cursor { color: var(--cd-gold-hi); animation: pcb-blink 0.8s steps(1) infinite; }
.pcb__empty { color: #93a2b3; font-size: 11px; }
.pcb__foot { display: flex; gap: 6px; padding: 6px 8px; border-top: 1px solid rgba(255,255,255,0.08); position: relative; }
.pcb__input { flex: 1 1 auto; background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 8px; resize: none; font-family: inherit; line-height: 1.5; min-height: 43px; max-height: 72px; }
.pcb__send { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
/* ★ @ 点名候选浮层（抄 SmsPanel，配色贴合剧情框暗金调） */
.mention-pop {
  position: absolute;
  left: 8px;
  right: 64px;
  bottom: calc(100% + 4px);
  max-height: 168px;
  overflow-y: auto;
  background: #1c1e24;
  border: 1px solid rgba(184,146,95,0.2);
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
@keyframes pcb-blink { 50% { opacity: 0; } }
</style>
