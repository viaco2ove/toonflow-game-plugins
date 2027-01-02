<template>
  <div class="bpm" :class="{ 'bpm--fs': fs }" :style="fs ? undefined : { left: pos.x + 'px', top: pos.y + 'px' }">
    <!-- 标题栏：可拖动（pointerdown）+ 全屏切换 -->
    <div class="bpm__head" @pointerdown="onDragStart">
      <span class="bpm__title">📜 图纸库（{{ items.length }}）</span>
      <span class="bpm__gold">💰 {{ gold }}</span>
      <button class="bpm__mini" type="button" :title="fs ? '退出全屏' : '全屏'" @pointerdown.stop @click="fs = !fs">
        {{ fs ? "⤡ 退出全屏" : "⛶ 全屏" }}
      </button>
      <button class="bpm__mini" type="button" @pointerdown.stop @click="emit('close')">✕ 关闭</button>
    </div>

    <!-- 工具条：搜索 + 生成 + 状态 -->
    <div class="bpm__bar">
      <input
        v-model="query"
        class="bpm__input"
        placeholder="搜索图纸（名称/描述/车型）…"
        maxlength="30"
      />
      <button class="bpm__btn bpm__btn--gen" type="button" :disabled="genBusy" @click="emit('gen')">
        {{ genBusy ? "生成中…" : "🎲 AI 生成图纸" }}
      </button>
    </div>
    <div v-if="error" class="bpm__err">{{ error }}</div>
    <!-- ★ 2026-12-10 用户定调：图纸不是消耗品 —— AI 生图已付真实成本，
         图纸永久保留，同一张图纸可反复打造多辆车（每辆仍扣 20 金打造费）。 -->
    <div class="bpm__tip">🔁 图纸可重复打造（不消耗图纸本身，每辆车仍收 {{ craftCost }} 金）</div>

    <!-- 列表：分页 -->
    <div class="bpm__body">
      <div v-if="!filtered.length" class="bpm__empty">
        {{ genBusy ? "AI 正在出图纸…" : "还没有图纸，点「🎲 AI 生成图纸」出一批" }}
      </div>
      <div v-for="b in pageItems" :key="b.id" class="bpm__item" :class="{ 'bpm__item--busy': st(b) === 'generating' }">
        <!-- 载具实体图 -->
        <div class="bpm__thumbbox">
          <img v-if="thumbOf(b)" class="bpm__thumb" :src="thumbOf(b)" alt="" />
          <span v-else class="bpm__thumb bpm__thumb--none">🚗</span>
          <span v-if="st(b) === 'generating'" class="bpm__badge bpm__badge--busy">生成中</span>
          <span v-else-if="st(b) === 'failed'" class="bpm__badge bpm__badge--err">生成失败</span>
          <span v-else-if="b.source === 'bought'" class="bpm__badge bpm__badge--bought">已购买</span>
        </div>

        <div class="bpm__main">
          <div class="bpm__name">
            {{ b.name }}
            <span class="bpm__kind">{{ kindOf(b) }}</span>
          </div>
          <div class="bpm__desc">{{ b.desc || "—" }}</div>
          <div v-if="st(b) === 'generating'" class="bpm__hint">AI 正在生成参数与实体图，请稍候…</div>
          <div v-else-if="st(b) === 'failed'" class="bpm__hint bpm__hint--err">
            {{ b.error || "生成失败" }}
          </div>
          <div v-else class="bpm__stats">
            油{{ paramsOf(b).fuel }} · 耐久{{ paramsOf(b).durability }} · 载重{{ paramsOf(b).cargoCap }} ·
            HP{{ paramsOf(b).hp }} · 攻{{ paramsOf(b).atk }} · 防{{ paramsOf(b).def }}
            <span v-if="paramsOf(b).skillHint" class="bpm__skill">｜倾向：{{ paramsOf(b).skillHint }}</span>
          </div>
        </div>

        <div class="bpm__acts">
          <template v-if="st(b) === 'generating'">
            <button class="bpm__btn bpm__btn--mute" type="button" disabled>⏳ 生成中</button>
            <!-- ★ 2026-12-12 用户定调：图纸库**所有**图纸都能卖（含已购买）——
                 此前 v-if="source!=='bought'" 把已购图纸的卖出按钮整个藏掉了 -->
            <button
              class="bpm__btn bpm__btn--sell"
              type="button"
              @click="emit('sell', b.id)"
            >
              💰 卖出 {{ sellPrice }} 金
            </button>
          </template>
          <template v-else-if="st(b) === 'failed'">
            <button class="bpm__btn bpm__btn--warn" type="button" @click="emit('regen', b.id)">🔄 重新生成</button>
          </template>
          <template v-else>
            <button class="bpm__btn" type="button" @click="openDetail(b)">🔍 详细</button>
            <button class="bpm__btn bpm__btn--craft" type="button" :disabled="gold < craftCost" @click="emit('craft', b.id)">
              🔨 打造 {{ craftCost }} 金
            </button>
            <!-- ★ 2026-12-12：AI 形象图缺失（生成失败兜底了预设图）→ 给补生成入口，
                 复用 ai_vehicle_image（target=图纸 id，watchVehicleAI done 会回填图纸+所有车） -->
            <button
              v-if="!hasAiImage(b)"
              class="bpm__btn bpm__btn--img"
              type="button"
              :disabled="imgBusyId === b.id"
              @click="emit('genimg', b.id)"
            >
              {{ imgBusyId === b.id ? "🖼 生成中…" : "🖼 生成形象" }}
            </button>
            <button
              class="bpm__btn bpm__btn--sell"
              type="button"
              @click="emit('sell', b.id)"
            >
              💰 卖出 {{ sellPrice }} 金
            </button>
          </template>
        </div>
      </div>
    </div>

    <!-- 分页条 -->
    <div class="bpm__foot">
      <button class="bpm__mini" type="button" :disabled="page <= 1" @click="page = 1">« 首页</button>
      <button class="bpm__mini" type="button" :disabled="page <= 1" @click="page--">‹ 上一页</button>
      <span class="bpm__page">{{ page }} / {{ totalPages }}</span>
      <button class="bpm__mini" type="button" :disabled="page >= totalPages" @click="page++">下一页 ›</button>
      <button class="bpm__mini" type="button" :disabled="page >= totalPages" @click="page = totalPages">末页 »</button>
      <span class="bpm__count">共 {{ filtered.length }} 张 · 每页 {{ pageSize }}</span>
    </div>

    <!-- 详细：图纸详情 -->
    <div v-if="detail" class="bpm__detail" @click="detail = null">
      <div class="bpm__detailbox" @click.stop>
        <div class="bpm__detailhead">
          <span class="bpm__title">📜 {{ detail.name }}</span>
          <button class="bpm__mini" type="button" @click="detail = null">✕ 关闭</button>
        </div>
        <div class="bpm__detailbody">
          <img v-if="thumbOf(detail)" class="bpm__bigthumb" :src="thumbOf(detail)" alt="" />
          <div class="bpm__dcols">
            <!-- ★ 2026-12-12 修改图纸：名称/描述可直接编辑（保存走 sys_vehicle_blueprint_edit） -->
            <template v-if="editMode">
              <div class="bpm__drow"><span class="bpm__dk">名称</span><input v-model="editName" class="bpm__edit" maxlength="16" /></div>
              <div class="bpm__drow"><span class="bpm__dk">描述</span><textarea v-model="editDesc" class="bpm__edit bpm__edit--ta" maxlength="80" rows="2"></textarea></div>
            </template>
            <template v-else>
              <div class="bpm__drow"><span class="bpm__dk">描述</span><span>{{ detail.desc || "—" }}</span></div>
            </template>
            <div class="bpm__drow"><span class="bpm__dk">车型</span><span>{{ kindOf(detail) }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">油量</span><span>{{ paramsOf(detail).fuel }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">耐久</span><span>{{ paramsOf(detail).durability }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">载重</span><span>{{ paramsOf(detail).cargoCap }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">生命</span><span>{{ paramsOf(detail).hp }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">攻击</span><span>{{ paramsOf(detail).atk }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">防御</span><span>{{ paramsOf(detail).def }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">技能倾向</span><span>{{ paramsOf(detail).skillHint || "—" }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">来源</span><span>{{ detail.source === "bought" ? "已购图纸" : "AI 生成" }}</span></div>
            <div class="bpm__drow"><span class="bpm__dk">生成时间</span><span>{{ fmtTime(detail.createdAt) }}</span></div>
          </div>
        </div>
        <div class="bpm__detailacts">
          <template v-if="editMode">
            <button class="bpm__btn bpm__btn--craft" type="button" @click="saveEdit(detail)">✓ 保存修改</button>
            <button class="bpm__btn bpm__btn--mute" type="button" @click="editMode = false">取消</button>
          </template>
          <template v-else>
            <button class="bpm__btn" type="button" @click="startEdit(detail)">✏️ 修改</button>
            <button class="bpm__btn bpm__btn--craft" type="button" :disabled="gold < craftCost" @click="emit('craft', detail.id)">
              🔨 打造 {{ craftCost }} 金
            </button>
            <button
              v-if="!hasAiImage(detail)"
              class="bpm__btn bpm__btn--img"
              type="button"
              :disabled="imgBusyId === detail.id"
              @click="emit('genimg', detail.id)"
            >
              {{ imgBusyId === detail.id ? "🖼 生成中…" : "🖼 生成形象" }}
            </button>
            <button
              class="bpm__btn bpm__btn--sell"
              type="button"
              @click="emit('sell', detail.id)"
            >
              💰 卖出 {{ sellPrice }} 金
            </button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * BlueprintModal —— 载具商店「图纸打造」弹框（2026-12-10，用户需求 1/2/3）
 * ======================================================================
 * · 可拖动（标题栏 pointerdown 拖拽）+ 可全屏（⛶ 铺满视口）
 * · 图纸列表分页显示 + 关键字搜索（名称/描述/车型）
 * · 每行：载具实体图 + 图纸名称 + 【详细】【打造】【卖出】
 * · 状态徽标：生成中（不可用）/ 生成失败（【重新生成】）/ 已购买
 *
 * 数据源由父组件（VehiclePanel）通过 props 传入；所有动作以 emit 上抛，
 * 弹框本身不直接碰金币 / 存档（口径统一在 App.vue）。
 */
import { computed, onMounted, ref, watch } from "vue";
import { resolveAssetPath, loadSpriteAssetData } from "../assets";
import type { VehicleBlueprint } from "../convoy/vehicleStore";

const props = defineProps<{
  /** 图纸列表（AI 生成池 + 已购图纸） */
  items?: VehicleBlueprint[];
  /** 生成器是否忙（生成中按钮置灰） */
  genBusy?: boolean;
  /** 生成错误文案 */
  error?: string;
  /** 金币 */
  gold?: number;
  /** 打造价（金） */
  craftCost?: number;
  /** 卖出价（金） */
  sellPrice?: number;
  /** 正在补生成形象的图纸 id（按钮显示「生成中…」并禁用） */
  imgBusyId?: string;
  /** 每页条数 */
  pageSize?: number;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "gen"): void;
  (e: "craft", id: string): void;
  (e: "sell", id: string): void;
  (e: "regen", id: string): void;
  (e: "genimg", id: string): void;
  (e: "edit", id: string, name: string, desc: string): void;
}>();

const PAGE_SIZE = computed(() => Math.max(1, props.pageSize || 6));

const items = computed(() => (Array.isArray(props.items) ? props.items : []));
const gold = computed(() => Math.round(Number(props.gold) || 0));
const craftCost = computed(() => Math.max(0, Math.round(Number(props.craftCost) || 0)));
const sellPrice = computed(() => Math.max(0, Math.round(Number(props.sellPrice) || 0)));
const genBusy = computed(() => !!props.genBusy);
const error = computed(() => String(props.error || ""));

/** ★ 2026-12-12 形象补生成：busy 标记（父组件传入正在补图的图纸 id） */
const imgBusyId = computed(() => String(props.imgBusyId || ""));
/** 是否已有 AI 生成形象（asset: 引用）——没有则列表/详情显示【🖼 生成形象】 */
function hasAiImage(b: VehicleBlueprint): boolean {
  return String(b?.image || "").startsWith("asset:");
}

// ---------- 搜索 + 分页 ----------
const query = ref("");
const page = ref(1);

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return items.value;
  return items.value.filter(
    (b) =>
      String(b.name || "").toLowerCase().includes(q) ||
      String(b.desc || "").toLowerCase().includes(q) ||
      String(kindOf(b)).toLowerCase().includes(q),
  );
});
const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE.value)));
const pageItems = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE.value;
  return filtered.value.slice(start, start + PAGE_SIZE.value);
});
// 搜索词变化 / 列表变短 → 回到有效页
watch([query, () => filtered.value.length], () => {
  if (page.value > totalPages.value) page.value = totalPages.value;
  if (page.value < 1) page.value = 1;
});

// ---------- 状态 / 参数 ----------
function st(b: VehicleBlueprint): "generating" | "done" | "failed" {
  const s = String(b?.status || "");
  if (s === "generating" || s === "failed") return s;
  return "done";
}
function paramsOf(b: VehicleBlueprint): Record<string, any> {
  return (b?.params || {}) as Record<string, any>;
}
function kindOf(b: VehicleBlueprint): string {
  return String(paramsOf(b).kind || "载具");
}

// ---------- 实体图缩略 ----------
/** AI 图：asset:<id> 异步取 dataUrl；无图时按车型回落预设车型图 */
const thumbCache = ref<Record<string, string>>({});
watch(
  () => items.value.map((b) => `${b.id}:${b.image || ""}`).join("|"),
  () => {
    for (const b of items.value) {
      const img = String(b.image || "");
      const key = String(b.id);
      if (img.startsWith("asset:")) {
        if (thumbCache.value[key] == null || thumbCache.value[key] === "") {
          thumbCache.value = { ...thumbCache.value, [key]: "" };
          // ★ assetId 要裸 id（去掉 "asset:" 前缀），否则找不到资产 → 图纸缩略图裂图
          void loadSpriteAssetData(img.slice("asset:".length)).then((d) => {
            thumbCache.value = { ...thumbCache.value, [key]: String(d || "") };
          });
        }
      } else if (!thumbCache.value[key]) {
        thumbCache.value = { ...thumbCache.value, [key]: fallbackThumb(b) };
      }
    }
  },
  { immediate: true },
);

/** 无 AI 图时按车型回落预设车型图（皮卡/吉普/巴士/摩托） */
function fallbackThumb(b: VehicleBlueprint): string {
  const kind = kindOf(b);
  const preset =
    kind === "吉普" ? "jeep" :
    kind === "巴士" ? "bus" :
    kind === "摩托" ? "motorbike" :
    kind === "皮卡" ? "pickup" : "";
  return preset ? resolveAssetPath(`./images/vehicle_sprites/${preset}.png`) : "";
}
function thumbOf(b: VehicleBlueprint): string {
  return thumbCache.value[String(b.id)] || "";
}

// ---------- 详细 ----------
const detail = ref<VehicleBlueprint | null>(null);
function openDetail(b: VehicleBlueprint): void {
  detail.value = b;
  editMode.value = false;
}
// ★ 2026-12-12 修改图纸：名称/描述编辑（保存 emit edit 上抛，宿主 doc + 本地库同步）
const editMode = ref(false);
const editName = ref("");
const editDesc = ref("");
function startEdit(b: VehicleBlueprint): void {
  editName.value = String(b.name || "");
  editDesc.value = String(b.desc || "");
  editMode.value = true;
}
function saveEdit(b: VehicleBlueprint): void {
  const name = editName.value.trim();
  const desc = editDesc.value.trim();
  if (!name) return;
  emit("edit", String(b.id), name, desc);
  // 本地立即回显（宿主 doc 异步跟上，watchVehicleAI upsert 会再次对齐）
  b.name = name;
  b.desc = desc;
  editMode.value = false;
}
function fmtTime(t: any): string {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const d = new Date(n);
  const p2 = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

// ---------- 拖动（标题栏） ----------
const fs = ref(false);
/** 弹框尺寸（与 .bpm 的 CSS 一致，用于初始居中） */
const MODAL_W = 720;
const MODAL_H = 460;
const pos = ref({ x: 0, y: 0 });
/** 拖动阈值：小于 6px 视为点击（不触发拖拽） */
const DRAG_THRESHOLD = 6;
let dragStart: { x: number; y: number; px: number; py: number } | null = null;
let dragMoved = false;

/** 挂载时居中（否则默认 left/top:0 会让标题栏被裁到屏幕外） */
function centerPos(): void {
  pos.value = {
    x: Math.max(8, Math.round((window.innerWidth - MODAL_W) / 2)),
    y: Math.max(8, Math.round((window.innerHeight - MODAL_H) / 2)),
  };
}
centerPos();
onMounted(centerPos);

function onDragStart(e: PointerEvent): void {
  // 落在可交互元素（按钮/输入框）上时不启动拖拽——
  // setPointerCapture 会把 pointerup 重定向到标题栏，浏览器就不再在按钮上合成 click。
  const el = e.target as HTMLElement | null;
  if (el && el.closest && el.closest("button, a, input, select, textarea")) return;
  dragStart = { x: e.clientX, y: e.clientY, px: pos.value.x, py: pos.value.y };
  dragMoved = false;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  window.addEventListener("pointermove", onDragMove);
  window.addEventListener("pointerup", onDragEnd);
}
function onDragMove(e: PointerEvent): void {
  if (!dragStart) return;
  const dx = e.clientX - dragStart.x;
  const dy = e.clientY - dragStart.y;
  if (!dragMoved && Math.hypot(dx, dy) > DRAG_THRESHOLD) dragMoved = true;
  if (!dragMoved) return;
  // 钳制：至少留 80×40 在视口内，防止拖丢
  pos.value = {
    x: Math.max(0, Math.min(window.innerWidth - 80, dragStart.px + dx)),
    y: Math.max(0, Math.min(window.innerHeight - 40, dragStart.py + dy)),
  };
}
function onDragEnd(): void {
  dragStart = null;
  window.removeEventListener("pointermove", onDragMove);
  window.removeEventListener("pointerup", onDragEnd);
}
</script>

<style scoped>
.bpm {
  position: fixed;
  width: 720px;
  max-width: 96vw;
  height: 460px;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  background: #141a24;
  border: 1px solid var(--cd-gold-dim);
  border-radius: 10px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
  z-index: 4100;
  color: #e8eef5;
  font-size: 12px;
  user-select: none;
}
/* 全屏：铺满视口 */
.bpm--fs {
  left: 0 !important;
  top: 0 !important;
  width: 100vw;
  max-width: none;
  height: 100vh;
  max-height: none;
  border-radius: 0;
}

.bpm__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  cursor: move;
}
.bpm__title { flex: 1 1 auto; color: var(--cd-gold-hi); font-weight: 700; font-size: 13px; }
.bpm__gold { color: var(--cd-gold-hi); font-size: 12px; }

.bpm__bar { display: flex; gap: 6px; padding: 8px 10px 4px; }
.bpm__input {
  flex: 1 1 auto;
  min-width: 0;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 6px;
  color: #e8eef5;
  font-size: 12px;
  padding: 5px 8px;
}
.bpm__err { color: #ff9a9a; font-size: 11px; padding: 0 10px 4px; }
/* ★ 图纸非消耗品提示（2026-12-10 用户定调） */
.bpm__tip { color: #8fd6a8; font-size: 11px; padding: 0 10px 5px; }

.bpm__body { flex: 1 1 auto; overflow-y: auto; padding: 4px 10px 8px; display: flex; flex-direction: column; gap: 6px; }
.bpm__empty { color: #93a2b3; font-size: 12px; padding: 16px 4px; text-align: center; }

.bpm__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
}
.bpm__item--busy { border-color: rgba(212, 161, 62, 0.5); background: rgba(212, 161, 62, 0.08); }

.bpm__thumbbox { position: relative; flex: 0 0 auto; }
.bpm__thumb {
  width: 52px;
  height: 52px;
  object-fit: contain;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
}
.bpm__thumb--none { color: #93a2b3; }
.bpm__badge {
  position: absolute;
  left: 50%;
  bottom: -6px;
  transform: translateX(-50%);
  font-size: 9px;
  padding: 0 5px;
  border-radius: 6px;
  white-space: nowrap;
  background: #b8862c;
  color: #fff;
}
.bpm__badge--busy { background: var(--cd-gold-dim); }
.bpm__badge--err { background: #c0392b; }
.bpm__badge--bought { background: #2f6fd0; }

.bpm__main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.bpm__name { color: #e8eef5; font-size: 13px; font-weight: 600; }
.bpm__kind { color: #9fc4ff; font-size: 11px; margin-left: 6px; }
.bpm__desc { color: #93a2b3; font-size: 11px; line-height: 1.5; }
.bpm__stats { color: #cfd8e3; font-size: 11px; line-height: 1.5; }
.bpm__skill { color: #9fc4ff; }
.bpm__hint { color: var(--cd-gold-hi); font-size: 11px; }
.bpm__hint--err { color: #ff9a9a; }

.bpm__acts { flex: 0 0 auto; display: flex; flex-direction: column; gap: 4px; }

.bpm__btn {
  padding: 3px 9px;
  border-radius: 5px;
  border: 1px solid #5a9bff;
  background: rgba(47, 111, 208, 0.25);
  color: #cfe3ff;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.bpm__btn:hover { background: rgba(47, 111, 208, 0.45); }
.bpm__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.bpm__btn--gen { border-color: var(--cd-gold-dim); background: rgba(212, 161, 62, 0.2); color: var(--cd-gold-hi); }
.bpm__btn--craft { border-color: #7ed07e; background: rgba(126, 208, 126, 0.2); color: #d6f5d6; }
.bpm__btn--sell { border-color: var(--cd-gold-dim); background: rgba(212, 161, 62, 0.18); color: var(--cd-gold-hi); }
.bpm__btn--warn { border-color: #ff9a5a; background: rgba(255, 122, 58, 0.2); color: #ffd7bb; }
.bpm__btn--img { border-color: #b06ad4; background: rgba(176, 106, 212, 0.2); color: #ecd2ff; }
/* ★ 2026-12-12 修改图纸：详情页编辑框 */
.bpm__edit { flex: 1 1 auto; min-width: 0; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.2); border-radius: 5px; color: #e8eef5; font-size: 11px; padding: 3px 6px; }
.bpm__edit--ta { resize: vertical; }
.bpm__btn--mute { border-color: rgba(255, 255, 255, 0.2); background: rgba(255, 255, 255, 0.05); color: #93a2b3; }

.bpm__mini {
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.06);
  color: #e8eef5;
  font-size: 10px;
  cursor: pointer;
}
.bpm__mini:hover { background: rgba(255, 255, 255, 0.14); }
.bpm__mini:disabled { opacity: 0.4; cursor: not-allowed; }

.bpm__foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.bpm__page { color: #cfd8e3; font-size: 11px; }
.bpm__count { margin-left: auto; color: #93a2b3; font-size: 11px; }

/* 详细弹层 */
.bpm__detail {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 4200;
}
.bpm__detailbox {
  width: 460px;
  max-width: 92vw;
  max-height: 86vh;
  overflow-y: auto;
  background: #141a24;
  border: 1px solid #5a9bff;
  border-radius: 10px;
  display: flex;
  flex-direction: column;
}
.bpm__detailhead { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); }
.bpm__detailbody { display: flex; gap: 12px; padding: 10px 12px; }
.bpm__bigthumb { width: 120px; height: 120px; object-fit: contain; border-radius: 8px; background: rgba(0, 0, 0, 0.3); flex: 0 0 auto; }
.bpm__dcols { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.bpm__drow { display: flex; gap: 8px; font-size: 11px; color: #cfd8e3; }
.bpm__dk { flex: 0 0 56px; color: #93a2b3; }
.bpm__detailacts { display: flex; gap: 8px; padding: 8px 12px; border-top: 1px solid rgba(255, 255, 255, 0.1); }
</style>
