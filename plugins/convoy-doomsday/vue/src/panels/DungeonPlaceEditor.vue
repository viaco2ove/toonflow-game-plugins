<script setup lang="ts">
/**
 * DungeonPlaceEditor.vue —— 副本编辑器（2026-12-19 用户需求：副本摆放.md）
 * ============================================================
 * 功能（按 md/curr_design/convoy-doomsday/副本/副本的交互与事件/副本摆放.md）：
 *   ① 红色透明显示碰撞障碍
 *   ② 可拖动物件（鼠标左键拖 / 手机触摸拖）
 *   ③ 可全屏
 *   ④ 可保存 / ⑤ 可取消
 *   ⑥ 三种模式：摆放 / 增加障碍 / 消除障碍
 *        摆放     ：左键按住物件 → 拖到指定位置
 *        增加障碍 ：左键拖动涂抹障碍区
 *        消除障碍 ：左键拖动消除障碍区
 *   ⑦ 可撤销 / 重做
 *
 * 弹窗本身可拖动、可全屏（与 DungeonGenModal / DungeonNpcModal 同一套交互）。
 */
import { computed, onMounted, ref, watch } from "vue";

export interface DungeonPlacePoint {
  kind: string;
  x: number;   // 世界坐标（米）
  y: number;
  type: string;
  desc: string;
  /** ★ npc = 副本内容面板里的「NPC 行」（设计单 objectives 的探查目标）；缺省 = 物件 */
  scope?: "prop" | "npc";
}

const props = defineProps<{
  /** 副本名 */
  dungeonTitle?: string;
  /** 房间尺寸（格） */
  width: number;
  height: number;
  /** 程序墙（只读，红框；★ 已被玩家挖掉的格不再显示） */
  walls?: number[][];
  /** 玩家加的障碍（可编辑） */
  customWalls?: number[][];
  /** ★ 2026-12-20：玩家已挖掉的程序墙（格坐标）—— 保存时落档 spec.removedWalls，
   *  compose 阶段把这些格挖开（不画墙 / 不阻挡 / 补地面）。
   *  真因：原型切图副本的程序墙把房间切成碎块，而「消除障碍」原本只能删玩家自加的橙墙。 */
  removedWalls?: number[][];
  /** 可摆放的物件 */
  points?: DungeonPlacePoint[];
  /** ★ 能不能真的保存摆放（预制副本的地图来自地图集 → 只读） */
  canPlace?: boolean;
  /** 只读原因（给 UI 提示） */
  placeHint?: string;
  /** ★ 2026-12-20：真实底图（主画面同一套烘焙：地面 + 道具贴图）——空则回退网格底 */
  baseCanvas?: HTMLCanvasElement | null;
  /** ★ 底图版本号（图集就绪后会变 → 重画） */
  baseRev?: number;
  /** ★ 2026-12-20：物件的**实际形象图**（对象名 → dataURL / URL） */
  sprites?: Record<string, string>;
  /** ★ 2026-12-20：默认实体贴图（公共图集第 0 格 = 主画面上的小兵）——
   *   没有专属形象的实体（零食推车 / NPC 探查点）在主画面上就是它 → 编辑器里也画它。 */
  defaultTile?: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  /** 保存：物件落点（世界坐标）+ 自定义障碍（格坐标）+ ★ 已挖掉的程序墙（格坐标） */
  (e: "save", edit: { interactAts: Record<string, { x: number; y: number }>; customWalls: number[][]; removedWalls: number[][] }): void;
}>();

/* ── 弹窗拖动 / 全屏 ── */
const pos = ref({ x: 60, y: 40 });
const fullscreen = ref(false);
let dragging = false;
let offX = 0;
let offY = 0;
function onHeadDown(e: PointerEvent): void {
  if (fullscreen.value) return;
  dragging = true;
  offX = e.clientX - pos.value.x;
  offY = e.clientY - pos.value.y;
  (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
}
function onHeadMove(e: PointerEvent): void {
  if (!dragging || fullscreen.value) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  pos.value = {
    x: Math.max(0, Math.min(w - 520, e.clientX - offX)),
    y: Math.max(0, Math.min(h - 520, e.clientY - offY)),
  };
}
function onHeadUp(): void { dragging = false; }
function toggleFull(): void { fullscreen.value = !fullscreen.value; }

/* ── 编辑状态 ── */
type Mode = "place" | "addWall" | "delWall";
const mode = ref<Mode>("place");
/** 玩家障碍（格坐标 [c,r]） */
const custom = ref<number[][]>([]);
/** ★ 2026-12-20：玩家挖掉的**程序墙**（格坐标 [c,r]） */
const removed = ref<number[][]>([]);
/** 物件位置（世界坐标），key = kind */
const ats = ref<Record<string, { x: number; y: number }>>({});

/** 撤销/重做栈（快照） */
interface Snap { custom: number[][]; removed: number[][]; ats: Record<string, { x: number; y: number }>; }
const undoStack = ref<Snap[]>([]);
const redoStack = ref<Snap[]>([]);

function snap(): Snap {
  return {
    custom: custom.value.map((c) => [c[0], c[1]] as number[]),
    removed: removed.value.map((c) => [c[0], c[1]] as number[]),
    ats: JSON.parse(JSON.stringify(ats.value)),
  };
}
function pushHistory(): void {
  undoStack.value.push(snap());
  if (undoStack.value.length > 50) undoStack.value.shift();
  redoStack.value = [];
}
function undo(): void {
  const s = undoStack.value.pop();
  if (!s) return;
  redoStack.value.push(snap());
  custom.value = s.custom.map((c) => [c[0], c[1]] as number[]);
  removed.value = (s.removed || []).map((c) => [c[0], c[1]] as number[]);
  ats.value = JSON.parse(JSON.stringify(s.ats));
}
function redo(): void {
  const s = redoStack.value.pop();
  if (!s) return;
  undoStack.value.push(snap());
  custom.value = s.custom.map((c) => [c[0], c[1]] as number[]);
  removed.value = (s.removed || []).map((c) => [c[0], c[1]] as number[]);
  ats.value = JSON.parse(JSON.stringify(s.ats));
}

watch(
  () => [props.customWalls, props.removedWalls, props.points],
  () => {
    custom.value = (props.customWalls || []).map((c) => [Number(c?.[0]) || 0, Number(c?.[1]) || 0] as number[]);
    removed.value = (props.removedWalls || []).map((c) => [Number(c?.[0]) || 0, Number(c?.[1]) || 0] as number[]);
    const a: Record<string, { x: number; y: number }> = {};
    for (const p of props.points || []) a[p.kind] = { x: p.x, y: p.y };
    ats.value = a;
    undoStack.value = [];
    redoStack.value = [];
  },
  { immediate: true },
);

/* ── 画布 ── */
const CELL = 22;             // 每格像素
const canvasRef = ref<HTMLCanvasElement | null>(null);
const W = computed(() => Math.max(4, Number(props.width) || 32));
const H = computed(() => Math.max(4, Number(props.height) || 20));

const wallSet = computed(() => {
  const s = new Set<string>();
  for (const c of props.walls || []) s.add(`${c[0]},${c[1]}`);
  return s;
});
const customSet = computed(() => {
  const s = new Set<string>();
  for (const c of custom.value) s.add(`${c[0]},${c[1]}`);
  return s;
});

/** 物件在格坐标里的位置（世界坐标 → 格） */
function cellOf(x: number, y: number): { c: number; r: number } {
  return { c: Math.round(x + W.value / 2), r: Math.round(y + H.value / 2) };
}
/** 格 → 世界坐标（物件中心） */
function worldOf(c: number, r: number): { x: number; y: number } {
  return { x: c - W.value / 2, y: r - H.value / 2 };
}

function draw(): void {
  const cv = canvasRef.value;
  if (!cv) return;
  const g = cv.getContext("2d");
  if (!g) return;
  const w = W.value * CELL;
  const h = H.value * CELL;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  g.clearRect(0, 0, w, h);
  // ── 底图：★ 2026-12-20 真实地图（主画面同一套烘焙：地面 + 道具贴图）
  //   以前只有深色底 + 网格 → 用户看到「黑格子」，看不出副本长什么样。
  const base = props.baseCanvas;
  if (base && base.width > 0) {
    g.imageSmoothingEnabled = false;      // 像素风：禁插值
    g.drawImage(base, 0, 0, w, h);
    // 底图整体压暗一点 → 网格与标记更清楚
    g.fillStyle = "rgba(8,10,16,0.28)";
    g.fillRect(0, 0, w, h);
  } else {
    g.fillStyle = "rgba(30,34,44,0.92)";
    g.fillRect(0, 0, w, h);
  }
  // 网格
  g.strokeStyle = "rgba(255,255,255,0.10)";
  g.lineWidth = 1;
  for (let c = 0; c <= W.value; c++) { g.beginPath(); g.moveTo(c * CELL + 0.5, 0); g.lineTo(c * CELL + 0.5, h); g.stroke(); }
  for (let r = 0; r <= H.value; r++) { g.beginPath(); g.moveTo(0, r * CELL + 0.5); g.lineTo(w, r * CELL + 0.5); g.stroke(); }
  // ★ 碰撞障碍：红色透明（程序墙 + 玩家障碍）
  //   ★ 已被玩家挖掉的程序墙不再画红（它已经不是墙了）
  const removedSet = new Set(removed.value.map((c) => `${c[0]},${c[1]}`));
  g.fillStyle = "rgba(224,72,72,0.34)";
  for (const c of props.walls || []) {
    if (removedSet.has(`${c[0]},${c[1]}`)) continue;
    g.fillRect(c[0] * CELL, c[1] * CELL, CELL, CELL);
  }
  g.fillStyle = "rgba(255,120,60,0.42)";
  for (const c of custom.value) g.fillRect(c[0] * CELL, c[1] * CELL, CELL, CELL);
  // ★ 挖开标记（绿色虚点）：告诉玩家「这格原来是墙，现在挖开了」
  g.fillStyle = "rgba(120,220,140,0.85)";
  for (const c of removed.value) {
    g.fillRect(c[0] * CELL + CELL * 0.38, c[1] * CELL + CELL * 0.38, CELL * 0.24, CELL * 0.24);
  }
  // 物件：★ 2026-12-20 画**实际形象图**（spec.interact[].sprite），没有图才回退彩点
  for (const p of props.points || []) {
    const a = ats.value[p.kind] || { x: p.x, y: p.y };
    const { c, r } = cellOf(a.x, a.y);
    const px = c * CELL + CELL / 2;
    const py = r * CELL + CELL / 2;
    const sp = spriteImgOf(p.kind);
    const dt = (!sp || !sp.complete || !sp.naturalWidth) ? defaultTileImgOf() : null;
    const img = (sp && sp.complete && sp.naturalWidth) ? sp : (dt && dt.complete && dt.naturalWidth ? dt : null);
    if (img) {
      // ★ 按原图比例缩到格内（贴纸是横向的 → 别压成方形）
      const maxW = CELL * 1.7;
      const maxH = CELL * 1.7;
      const sc = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
      const dw = img.naturalWidth * sc;
      const dh = img.naturalHeight * sc;
      g.drawImage(img, px - dw / 2, py - dh / 2, dw, dh);
      // 名字标签
      g.font = "10px sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = "rgba(0,0,0,0.55)";
      g.fillText((p.kind || "?").slice(0, 4), px, py - CELL * 0.85);
      g.fillStyle = "var(--cd-gold-hi)";
      g.fillText((p.kind || "?").slice(0, 4), px, py - CELL * 0.85 - 1);
    } else {
      g.beginPath();
      g.arc(px, py, CELL * 0.36, 0, Math.PI * 2);
      g.fillStyle = p.scope === "npc" ? "rgba(198,140,255,0.92)"
        : p.type === "loot" ? "rgba(120,220,140,0.92)" : p.type === "dialog" ? "rgba(120,190,255,0.92)" : "rgba(230,200,120,0.92)";
      g.fill();
      g.strokeStyle = "rgba(0,0,0,0.5)";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = "#101318";
      g.font = "10px sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText((p.kind || "?").slice(0, 2), px, py + 0.5);
    }
  }
  // 拖动中的提示
  if (dragKind.value) {
    const { c, r } = cellOf(dragPos.value.x, dragPos.value.y);
    g.strokeStyle = "var(--cd-gold-hi)";
    g.lineWidth = 2;
    g.strokeRect(c * CELL + 1, r * CELL + 1, CELL - 2, CELL - 2);
  }
}

/* ── 物件形象图（按对象名取，缓存 Image 对象） ── */
const spriteImgs = new Map<string, HTMLImageElement>();
function spriteImgOf(kind: string): HTMLImageElement | null {
  const k = String(kind || "");
  const url = String((props.sprites || {})[k] || "");
  if (!url) return null;
  const cached = spriteImgs.get(k);
  if (cached) return cached;
  const img = new Image();
  spriteImgs.set(k, img);
  img.onload = () => draw();
  img.onerror = () => { spriteImgs.delete(k); draw(); };
  img.src = url;
  return img;
}

/** ★ 默认实体贴图（没有专属形象时用） */
let defaultTileImg: HTMLImageElement | null = null;
let defaultTileUrl = "";
function defaultTileImgOf(): HTMLImageElement | null {
  const url = String(props.defaultTile || "");
  if (!url) return null;
  if (url === defaultTileUrl && defaultTileImg) return defaultTileImg;
  defaultTileUrl = url;
  const img = new Image();
  defaultTileImg = img;
  img.onload = () => draw();
  img.onerror = () => { defaultTileImg = null; draw(); };
  img.src = url;
  return img;
}

onMounted(() => {
  draw();
  // ★ 调试出口（实机取证用）：window.__dpeEditor → { ats, custom, removed, mode }
  try {
    (window as any).__dpeEditor = {
      get ats() { return ats.value; },
      get custom() { return custom.value; },
      get removed() { return removed.value; },
      get mode() { return mode.value; },
    };
  } catch { /* ignore */ }
});
watch([custom, removed, ats, props.points, props.walls], () => draw(), { deep: true });
// ★ 2026-12-20：底图 / 物件形象到位后重画（真实地图 + 实际形象）
watch(() => props.baseCanvas, () => draw());
watch(() => props.baseRev, () => draw());
watch(() => props.sprites, () => { spriteImgs.clear(); draw(); }, { deep: true });
watch(() => props.defaultTile, () => { defaultTileUrl = ""; defaultTileImg = null; draw(); });

/* ── 交互 ── */
const dragKind = ref<string>("");
const dragPos = ref({ x: 0, y: 0 });
let painting = 0;   // 1=涂障碍 2=擦障碍

function eventCell(e: PointerEvent): { c: number; r: number } {
  const cv = canvasRef.value;
  if (!cv) return { c: 0, r: 0 };
  const rect = cv.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (cv.width / rect.width);
  const y = (e.clientY - rect.top) * (cv.height / rect.height);
  return {
    c: Math.max(0, Math.min(W.value - 1, Math.floor(x / CELL))),
    r: Math.max(0, Math.min(H.value - 1, Math.floor(y / CELL))),
  };
}
function hitPoint(c: number, r: number): DungeonPlacePoint | null {
  for (const p of props.points || []) {
    const a = ats.value[p.kind] || { x: p.x, y: p.y };
    const cc = cellOf(a.x, a.y);
    if (cc.c === c && cc.r === r) return p;
  }
  return null;
}
function toggleCell(c: number, r: number, on: boolean): void {
  const key = `${c},${r}`;
  const has = customSet.value.has(key);
  if (on && !has) custom.value = [...custom.value, [c, r]];
  if (!on && has) custom.value = custom.value.filter((x) => `${x[0]},${x[1]}` !== key);
}

/** ★ 2026-12-20：程序墙（红墙）集合 —— 「消除障碍」要能抹它 */
const programWallSet = computed(() => {
  const s = new Set<string>();
  for (const c of props.walls || []) s.add(`${c[0]},${c[1]}`);
  return s;
});
const removedSet = computed(() => new Set(removed.value.map((c) => `${c[0]},${c[1]}`)));

/**
 * ★ 2026-12-20 消除障碍（真因修复）：原来只能删**玩家自加的橙墙**，红墙（程序墙）
 *   怎么抹都抹不掉 → 用户报「无法消除障碍物」。
 *   现在：
 *     · 抹到红墙（程序墙）→ 记进 removed（保存后 compose 挖掉这格）
 *     · 抹到橙墙（玩家自加）→ 从 custom 移除
 *     · 抹到已挖开的格    → 撤销这次挖墙（恢复成红墙）
 */
function eraseCell(c: number, r: number): void {
  const key = `${c},${r}`;
  // ① 已挖开的格 → 撤销挖墙
  if (removedSet.value.has(key)) {
    removed.value = removed.value.filter((x) => `${x[0]},${x[1]}` !== key);
    return;
  }
  // ② 玩家自加的橙墙 → 删掉
  if (customSet.value.has(key)) {
    custom.value = custom.value.filter((x) => `${x[0]},${x[1]}` !== key);
    return;
  }
  // ③ 程序墙（红墙）→ 标记为挖掉
  if (programWallSet.value.has(key)) {
    removed.value = [...removed.value, [c, r]];
    return;
  }
  // ④ 空地 → 什么也不做（别把自定义障碍加到无关格）
}

/** ★ 增加障碍：把红墙「加回来」（撤销挖墙）或新加一格橙墙 */
function addCell(c: number, r: number): void {
  const key = `${c},${r}`;
  if (removedSet.value.has(key)) {
    // 这格之前被挖开 → 取消挖墙（恢复红墙），不再加橙墙
    removed.value = removed.value.filter((x) => `${x[0]},${x[1]}` !== key);
    return;
  }
  toggleCell(c, r, true);
}

function onCanvasDown(e: PointerEvent): void {
  e.preventDefault();
  const { c, r } = eventCell(e);
  if (mode.value === "addWall") {
    pushHistory();
    painting = 1;
    addCell(c, r);
    draw();
    return;
  }
  if (mode.value === "delWall") {
    pushHistory();
    painting = 2;
    eraseCell(c, r);
    draw();
    return;
  }
  // 摆放：命中物件 → 拖动
  const hit = hitPoint(c, r);
  if (hit) {
    pushHistory();
    dragKind.value = hit.kind;
    const a = ats.value[hit.kind] || { x: hit.x, y: hit.y };
    dragPos.value = { x: a.x, y: a.y };
    draw();
  }
}
function onCanvasMove(e: PointerEvent): void {
  if (painting) {
    const { c, r } = eventCell(e);
    // ★ 拖动涂抹：加 → addCell（红墙会「加回来」）；擦 → eraseCell（红墙可挖开）
    if (painting === 1) addCell(c, r);
    else eraseCell(c, r);
    draw();
    return;
  }
  if (!dragKind.value) return;
  const { c, r } = eventCell(e);
  dragPos.value = worldOf(c, r);
  draw();
}
function onCanvasUp(): void {
  if (painting) { painting = 0; return; }
  if (!dragKind.value) return;
  const k = dragKind.value;
  dragKind.value = "";
  ats.value = { ...ats.value, [k]: { x: dragPos.value.x, y: dragPos.value.y } };
  draw();
}

function doSave(): void {
  if (props.canPlace === false) return;
  emit("save", {
    interactAts: JSON.parse(JSON.stringify(ats.value)),
    customWalls: custom.value.map((c) => [c[0], c[1]] as number[]),
    // ★ 2026-12-20：挖掉的程序墙 → 落档 spec.removedWalls → compose 挖开
    removedWalls: removed.value.map((c) => [c[0], c[1]] as number[]),
  });
}
</script>

<template>
  <!-- ★ Teleport 到 body：编辑器必须独立于系统面板的层叠上下文，否则会被盖住 -->
  <Teleport to="body">
  <div class="dpe" :class="{ 'dpe--full': fullscreen }" :style="fullscreen ? undefined : { transform: `translate(${pos.x}px, ${pos.y}px)` }">
    <div class="dpe__head" @pointerdown="onHeadDown" @pointermove="onHeadMove" @pointerup="onHeadUp" @pointercancel="onHeadUp">
      <span class="dpe__title">副本编辑器{{ dungeonTitle ? ` · ${dungeonTitle}` : "" }}</span>
      <span class="dpe__drag" title="按住拖动">⠿</span>
      <button class="dpe__x" :title="fullscreen ? '退出全屏' : '全屏显示'" @pointerdown.stop @click="toggleFull">{{ fullscreen ? "◱" : "⛶" }}</button>
      <button class="dpe__x" title="关闭" @pointerdown.stop @click="emit('close')">×</button>
    </div>

    <div class="dpe__bar">
      <button class="dpe__mode" :class="{ 'dpe__mode--on': mode === 'place' }" @click="mode = 'place'">🖐 摆放</button>
      <button class="dpe__mode" :class="{ 'dpe__mode--on': mode === 'addWall' }" @click="mode = 'addWall'">🧱 增加障碍</button>
      <button class="dpe__mode" :class="{ 'dpe__mode--on': mode === 'delWall' }" @click="mode = 'delWall'">🧹 消除障碍</button>
      <span class="dpe__sep" />
      <button class="dpe__btn" :disabled="!undoStack.length" @click="undo">↩ 撤销</button>
      <button class="dpe__btn" :disabled="!redoStack.length" @click="redo">↪ 重做</button>
      <span class="dpe__hint">
        {{ mode === 'place' ? '按住物件拖到新位置' : mode === 'addWall' ? '按住涂抹增加障碍' : '按住涂抹消除障碍（红墙也能抹开）' }}
        · 红=碰撞障碍 · 橙=你加的障碍 · 绿点=已挖开的墙 · 绿=拾取物 · 蓝=可读物 · 黄=探查点 · 紫=NPC
        <b v-if="canPlace === false" class="dpe__warn">（只读：{{ placeHint || '这个副本不能摆放' }}）</b>
      </span>
    </div>

    <div class="dpe__canvasWrap">
      <canvas
        ref="canvasRef"
        class="dpe__canvas"
        @pointerdown="onCanvasDown"
        @pointermove="onCanvasMove"
        @pointerup="onCanvasUp"
        @pointercancel="onCanvasUp"
      ></canvas>
    </div>

    <div class="dpe__foot">
      <span class="dpe__stat">房间 {{ width }}×{{ height }} · 障碍 {{ custom.length }} 格 · 物件 {{ (points || []).length }} 个</span>
      <button class="dpe__btn" @click="emit('close')">取消</button>
      <button class="dpe__btn dpe__btn--main" :disabled="canPlace === false" @click="doSave">💾 保存</button>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.dpe {
  position: fixed;
  left: 0;
  top: 0;
  /* ★ 必须高于 .sys-panel(9997) / .sys-btn(9998) —— 否则编辑器会被系统面板整层盖住
     → 用户点「摆放物件」看着"没反应"（其实开了但看不见） */
  z-index: 10050;
  width: 640px;
  max-width: 94vw;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  background: rgba(18, 20, 26, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6);
  color: #dfe8f0;
  font-size: 12px;
}
.dpe--full { width: 96vw; height: 94vh; max-width: none; max-height: none; left: 2vw; top: 3vh; }
.dpe__head {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px; border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  cursor: grab; user-select: none;
}
.dpe__title { font-weight: 600; color: var(--cd-gold-hi); }
.dpe__drag { color: #6f7d8b; }
.dpe__x {
  margin-left: auto;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #dfe8f0; border-radius: 4px; cursor: pointer; font-size: 12px; padding: 2px 7px;
}
.dpe__x + .dpe__x { margin-left: 4px; }
.dpe__bar { display: flex; align-items: center; gap: 6px; padding: 7px 10px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); flex-wrap: wrap; }
.dpe__mode, .dpe__btn {
  font-size: 11px; padding: 3px 8px; border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06); color: #dfe8f0; cursor: pointer;
}
.dpe__mode--on { background: rgba(90, 155, 255, 0.32); border-color: rgba(120, 180, 255, 0.6); color: #d8ecff; }
.dpe__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.dpe__btn--main { background: rgba(126, 208, 126, 0.2); border-color: rgba(126, 208, 126, 0.45); color: #c8f0c8; }
.dpe__sep { width: 1px; height: 16px; background: rgba(255, 255, 255, 0.12); }
.dpe__hint { color: #8fa0b0; font-size: 11px; }
.dpe__canvasWrap { overflow: auto; padding: 10px; flex: 1; }
.dpe__canvas { display: block; touch-action: none; cursor: crosshair; image-rendering: pixelated; }
.dpe__foot { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-top: 1px solid rgba(255, 255, 255, 0.1); }
.dpe__stat { color: #8fa0b0; margin-right: auto; }
.dpe__warn { color: #ffb37a; font-weight: 600; }
</style>
