<script setup lang="ts">
/**
 * DungeonNpcModal.vue —— 副本 NPC / BOSS 弹窗（2026-12-16 用户需求）
 * ================================================================
 * 打开方式：系统面板 → 副本 → 某条目【副本 NPC】
 * 内容：
 *   ① 副本内的 BOSS / 野怪 / NPC 清单（名字、描述、形象缩略图）
 *   ② 每个实体可【AI 生成形象】（调宿主 sys_sprite_generate，真 LLM 生图）
 *      与【清除形象】
 *   ③ 形象是「asset:<id>」引用 → 本组件用 loadSpriteAssetData 取回并显示
 *
 * 弹窗可拖动、可全屏（与 DungeonGenModal 同一套交互）。
 */
import { computed, ref, watch } from "vue";
import { loadSpriteAssetData } from "../assets";

export interface DungeonEntityRow {
  /** boss | mob | npc | prop（prop = 非诡异副本里 AI 设计的物件/事件） */
  kind: "boss" | "mob" | "npc" | "prop";
  id: string;
  name: string;
  desc?: string;
  sprite?: string;
  /** ★ 2026-12-18：能不能改形象。非诡异副本的 AI 设计 NPC/物件没有
   *   spec.weird 的 sprite 字段可写回 → editable=false → 不显示形象按钮。 */
  editable?: boolean;
  /** ★ 2026-12-19：这一行的**交互类型**（dialog/loot/explore），可改 */
  interactType?: string;
  /** ★ 2026-12-19：这一行属于「物件」还是「NPC」（决定类型写回哪里） */
  scope?: "prop" | "npc";
  /** ★ 2026-12-19：宝箱行（地图上的 CHEST 对象）—— 类型 / 形象 / 摆放都不适用，只展示 */
  isChest?: boolean;
}

const props = defineProps<{
  title?: string;
  /** 副本名 */
  dungeonTitle?: string;
  rows?: DungeonEntityRow[];
  /** 生成中（AI 生图） */
  busy?: boolean;
  /** AI 生图回调：返回新的 sprite 引用（asset:<id>）或空串表示失败 */
  onGenSprite?: (row: DungeonEntityRow) => Promise<string>;
  /** ★ 打开「实体形象面板」（预选 / 扩充 / AI 生成 / 我的生成） */
  onOpenAppearance?: (row: DungeonEntityRow) => void;
  /** 清除形象 */
  onClearSprite?: (row: DungeonEntityRow) => void;
  /** ★ 2026-12-19：改某一行的**交互类型**（对话 / 拾取 / 探查） */
  onSetInteractType?: (row: DungeonEntityRow, type: string) => void;
  /** ★ 2026-12-19：打开副本编辑器（摆放物件 / 增删障碍） */
  onOpenPlace?: () => void;
  /** ★ 2026-12-19：摆放编辑器的状态（持久显示，点不动时能看出卡在哪） */
  placeStatus?: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-appearance", row: DungeonEntityRow): void;
  (e: "set-type", row: DungeonEntityRow, type: string): void;
  (e: "open-place"): void;
}>();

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
    x: Math.max(0, Math.min(w - 420, e.clientX - offX)),
    y: Math.max(0, Math.min(h - 480, e.clientY - offY)),
  };
}
function onHeadUp(): void {
  dragging = false;
}
function toggleFull(): void {
  fullscreen.value = !fullscreen.value;
}

/* ── 形象缩略图：asset 引用异步取回 ── */
const spriteUrls = ref<Record<string, string>>({});
/** ★ 已取过图的**来源引用**（变了就重取） */
const spriteSrcs = ref<Record<string, string>>({});
watch(
  () => props.rows,
  async (rows) => {
    const next: Record<string, string> = { ...spriteUrls.value };
    for (const r of rows || []) {
      const key = `${r.kind}:${r.id}`;
      const src = String(r.sprite || "");
      // ★ 形象换了要**重新取图**（2026-12-19）：以前只看「有没有图」→ 换了形象后
      //   缩略图还是上一张（实测：选中新贴纸，面板里还是旧的人物立绘）。
      if (spriteSrcs.value[key] === src) continue;
      spriteSrcs.value[key] = src;
      if (!src) { next[key] = ""; continue; }
      try {
        // ★ 必须用 **loadSpriteAssetData**（返回 Promise<dataURL>）：
        //   ensureSpriteAssetData 是**同步**版 —— 首次命中缓存才返回图，否则返回 "" 并在后台异步拉取
        //   → await 它永远拿到空串 → 缩略图一直是空的（实测：刷新后广告贴纸的缩略图不显示）
        const u = await loadSpriteAssetData(src.replace(/^asset:/, ""));
        next[key] = u || "";
      } catch { next[key] = ""; }
    }
    spriteUrls.value = next;
  },
  { immediate: true, deep: true },
);

const list = computed(() => props.rows || []);
const boss = computed(() => list.value.find((r) => r.kind === "boss") || null);
const mobs = computed(() => list.value.filter((r) => r.kind === "mob"));
const npcs = computed(() => list.value.filter((r) => r.kind === "npc"));
/** ★ 物件（非诡异副本里 AI 设计的物件/事件/宝箱） */
const props_ = computed(() => list.value.filter((r) => r.kind === "prop"));
/** 这行能不能改形象（默认能） */
function canEdit(r: DungeonEntityRow): boolean {
  return r.editable !== false;
}

async function genSprite(row: DungeonEntityRow): Promise<void> {
  if (typeof props.onGenSprite !== "function") return;
  const v = await props.onGenSprite(row);
  if (v) spriteUrls.value = { ...spriteUrls.value, [`${row.kind}:${row.id}`]: v };
}
function clearSprite(row: DungeonEntityRow): void {
  if (typeof props.onClearSprite === "function") props.onClearSprite(row);
}
</script>

<template>
  <div class="dnm" :class="{ 'dnm--full': fullscreen }" :style="fullscreen ? undefined : { transform: `translate(${pos.x}px, ${pos.y}px)` }">
    <div class="dnm__head" @pointerdown="onHeadDown" @pointermove="onHeadMove" @pointerup="onHeadUp" @pointercancel="onHeadUp">
      <span class="dnm__title">副本内容{{ dungeonTitle ? ` · ${dungeonTitle}` : "" }}</span>
      <span class="dnm__drag" title="按住拖动">⠿</span>
      <button class="dnm__x" :title="fullscreen ? '退出全屏' : '全屏显示'" @pointerdown.stop @click="toggleFull">{{ fullscreen ? "◱" : "⛶" }}</button>
      <button class="dnm__x" title="关闭" @pointerdown.stop @click="emit('close')">×</button>
    </div>

    <div class="dnm__body">
      <!-- BOSS -->
      <div v-if="boss" class="dnm__sec">
        <div class="dnm__sec-h">BOSS</div>
        <div class="dnm__card">
          <!-- ★ 2026-12-21：空形象显示「未设置」占位 —— `<img src="">` 会渲染成碎图图标，
               看起来像「配置丢了/裂图」，面板要诚实区分「没配」和「配了没取到」 -->
          <img v-if="spriteUrls['boss:' + boss.id]" class="dnm__pic" :src="spriteUrls['boss:' + boss.id]" alt="" />
          <div v-else class="dnm__pic dnm__pic--none">未设置</div>
          <div class="dnm__info">
            <div class="dnm__name">☠ {{ boss.name || "（未命名）" }}</div>
            <div class="dnm__desc">{{ boss.desc || "" }}</div>
          </div>
          <div class="dnm__ops">
            <button class="dnm__btn" :disabled="busy" @click="emit('open-appearance', boss)">🎨 实体形象</button>
            <button class="dnm__btn" :disabled="busy" @click="genSprite(boss)">✨ 直接 AI 生成</button>
            <button v-if="boss.sprite" class="dnm__btn" @click="clearSprite(boss)">清除形象</button>
          </div>
        </div>
      </div>

      <!-- 野怪 -->
      <div v-if="mobs.length" class="dnm__sec">
        <div class="dnm__sec-h">野怪（{{ mobs.length }}）</div>
        <div v-for="m in mobs" :key="'m' + m.id" class="dnm__card">
          <img v-if="spriteUrls['mob:' + m.id]" class="dnm__pic" :src="spriteUrls['mob:' + m.id]" alt="" />
          <div v-else class="dnm__pic dnm__pic--none">未设置</div>
          <div class="dnm__info">
            <div class="dnm__name">{{ m.name || m.id }}</div>
            <div class="dnm__desc">{{ m.desc || "" }}</div>
          </div>
          <div class="dnm__ops">
            <button class="dnm__btn" :disabled="busy" @click="emit('open-appearance', m)">🎨 实体形象</button>
            <button class="dnm__btn" :disabled="busy" @click="genSprite(m)">✨ 直接 AI 生成</button>
            <button v-if="m.sprite" class="dnm__btn" @click="clearSprite(m)">清除形象</button>
          </div>
        </div>
      </div>

      <!-- 物件（2026-12-18：非诡异副本里 AI 设计的物件/事件/宝箱） -->
      <div v-if="props_.length" class="dnm__sec">
        <div class="dnm__sec-h">物件（{{ props_.length }}）</div>
        <div v-for="p in props_" :key="'p' + p.id" class="dnm__card">
          <img v-if="spriteUrls['prop:' + p.id]" class="dnm__pic" :src="spriteUrls['prop:' + p.id]" alt="" />
          <div v-else class="dnm__pic dnm__pic--none">未设置</div>
          <div class="dnm__info">
            <div class="dnm__name">📦 {{ p.name || p.id }}</div>
            <div class="dnm__desc">{{ p.desc || "" }}</div>
            <!-- ★ 宝箱：地图上的 CHEST 对象（按种子落点、没有实体）→ 位置与交互类型不可改，
                     但**实体形象可以改**（2026-12-20 用户要求：宝箱/探查点也要能改形象） -->
            <span v-if="p.isChest" class="dnm__chest-tag">🎁 宝箱（走近开箱，位置不可改）</span>
            <!-- ★ 2026-12-19：物件的**交互类型**可改 -->
            <select v-else class="dnm__type" :value="p.interactType || 'explore'" @change="emit('set-type', p, ($event.target as HTMLSelectElement).value)">
              <option value="dialog">💬 对话</option>
              <option value="loot">🍎 拾取</option>
              <option value="explore">🔍 探查</option>
            </select>
          </div>
          <!-- ★ 2026-12-20：物件（含宝箱）都能改**实体形象** -->
          <div class="dnm__ops">
            <button class="dnm__btn" :disabled="busy" @click="emit('open-appearance', p)">🎨 实体形象</button>
            <button class="dnm__btn" :disabled="busy" @click="genSprite(p)">✨ 直接 AI 生成</button>
            <button v-if="p.sprite" class="dnm__btn" @click="clearSprite(p)">清除形象</button>
          </div>
        </div>
      </div>

      <!-- NPC -->
      <div class="dnm__sec">
        <div class="dnm__sec-h">NPC（{{ npcs.length }}）</div>
        <div v-if="!npcs.length" class="dnm__empty">这个副本没有 NPC</div>
        <div v-for="n in npcs" :key="'n' + n.id" class="dnm__card">
          <img v-if="spriteUrls['npc:' + n.id]" class="dnm__pic" :src="spriteUrls['npc:' + n.id]" alt="" />
          <div v-else class="dnm__pic dnm__pic--none">未设置</div>
          <div class="dnm__info">
            <div class="dnm__name">{{ n.name || n.id }}</div>
            <div class="dnm__desc">{{ n.desc || "" }}</div>
            <!-- ★ 2026-12-19：NPC 的**交互类型**也可改 -->
            <select v-if="n.interactType !== undefined" class="dnm__type" :value="n.interactType || 'explore'" @change="emit('set-type', n, ($event.target as HTMLSelectElement).value)">
              <option value="dialog">💬 对话</option>
              <option value="loot">🍎 拾取</option>
              <option value="explore">🔍 探查</option>
            </select>
          </div>
          <div class="dnm__ops">
            <!-- ★ 2026-12-20：NPC（探查目标）的**实体形象**也能改（原来 editable=false 把按钮整个藏了） -->
            <button class="dnm__btn" :disabled="busy" @click="emit('open-appearance', n)">🎨 实体形象</button>
            <button class="dnm__btn" :disabled="busy" @click="genSprite(n)">✨ 直接 AI 生成</button>
            <button v-if="n.sprite" class="dnm__btn" @click="clearSprite(n)">清除形象</button>
          </div>
        </div>
      </div>
    </div>

    <div class="dnm__foot">
      <span class="dnm__busy" v-if="busy">正在生成形象…</span>
      <!-- ★ 2026-12-19：摆放物件 → 副本编辑器（拖动物件 / 增删障碍） -->
      <button class="dnm__btn" @click="emit('open-place')">🖐 摆放物件</button>
      <span v-if="placeStatus" class="dnm__place-status">{{ placeStatus }}</span>
      <button class="dnm__btn dnm__btn--main" @click="emit('close')">关闭</button>
    </div>
  </div>
</template>

<style scoped>
.dnm {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 3000;
  width: 520px;
  max-width: 92vw;
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  background: rgba(18, 20, 26, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6);
  color: #dfe8f0;
  font-size: 12px;
}
.dnm--full { width: 96vw; height: 92vh; max-width: none; max-height: none; left: 2vw; top: 4vh; }
.dnm__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  cursor: grab;
  user-select: none;
}
.dnm__title { font-weight: 600; color: var(--cd-gold-hi); }
.dnm__drag { color: #6f7d8b; }
.dnm__x {
  margin-left: auto;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #dfe8f0;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  padding: 2px 7px;
}
.dnm__x + .dnm__x { margin-left: 4px; }
.dnm__body { overflow: auto; padding: 10px; display: flex; flex-direction: column; gap: 10px; }
.dnm__sec-h { color: var(--cd-gold-hi); font-weight: 600; margin-bottom: 6px; }
.dnm__card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.03);
  margin-bottom: 6px;
}
.dnm__pic {
  width: 56px;
  height: 56px;
  object-fit: contain;
  background: rgba(0, 0, 0, 0.35);
  border-radius: 4px;
  image-rendering: pixelated;
}
/* ★ 空形象占位（2026-12-21）：明确「未设置」，不再是碎图观感 */
.dnm__pic--none {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #5d6b7a;
  font-size: 10px;
}
.dnm__info { flex: 1; min-width: 0; }
.dnm__name { font-size: 13px; color: #e6edf5; }
.dnm__desc { color: #8fa0b0; font-size: 11px; margin-top: 2px; }
.dnm__ops { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.dnm__btn {
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #dfe8f0;
  cursor: pointer;
}
.dnm__btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
.dnm__btn:disabled { opacity: 0.45; cursor: not-allowed; }
.dnm__btn--main { background: rgba(126, 208, 126, 0.2); border-color: rgba(126, 208, 126, 0.45); color: #c8f0c8; }
.dnm__empty { color: #7d8b99; }
.dnm__type {
  margin-top: 4px; font-size: 11px; padding: 2px 4px;
  background: rgba(255, 255, 255, 0.07); color: #dfe8f0;
  border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px;
}
.dnm__chest-tag { display: inline-block; margin-top: 4px; font-size: 11px; color: #e8c27a; }
.dnm__foot { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-top: 1px solid rgba(255, 255, 255, 0.1); }
.dnm__busy { color: var(--cd-gold-hi); }
.dnm__place-status { color: #9fd0ff; font-size: 11px; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
