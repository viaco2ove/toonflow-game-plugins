<script setup lang="ts">
/**
 * ★ 实体形象弹窗（系统 → 角色 → 实体形象）
 *
 * 三个来源：
 *   1) 预选：player_sprites 内置像素形象（点击即绑定）
 *   2) AI 生成：提示词 + 可选参考图（内置形象 / 角色头像 / 上传图片，≤3 张）
 *   3) 我的生成：生成结果图库 —— 可选用为「用户」或任意角色，可删除
 *
 * 所有落库动作都走 App.vue → runSysCmd → entry.ts（sys_sprite_*），
 * 本组件只负责交互与图片压缩，不直接改 state。
 */
import { computed, ref, watch } from "vue";
import { SPRITE_PRESETS } from "../spritePresets";
import { resolveAssetPath, loadSpriteAssetData, isSpriteAssetRef, spriteAssetRev } from "../assets";
import { cutMagentaDataUrl } from "../convoy/npcStore";

interface Target {
  id: string;
  name: string;
  avatarPath?: string;
  isPlayer?: boolean;
}

const props = defineProps<{
  open: boolean;
  targetId: string;
  targets: Target[];
  gallery: any[];
  /** 角色 → 绑定条目（含 image / prompt / source / createdAt） */
  binds: Record<string, { image: string; prompt?: string; source?: string; createdAt?: number }>;
  gen: { status?: string; message?: string } | null;
  /** ★ 本地正在等待回包的 sys_sprite_* 动作（App.vue 的 pendingSys）。
   *  后端会把 tick 阻塞到动作完成后才回包，前端永远观察不到中间态——
   *  没有这个本地 busy 信号时，点击后按钮文字/状态行全程无变化，表现为「点了没反应」。 */
  busyAction: string;
  /** ★ 「选定图片」模式（2026-12-17 副本实体形象用）：预选/图库点击不绑角色，
   *   改为 pick-image 交调用方落库（副本实体不是 state 里的角色，绑不了） */
  pickMode?: boolean;
  /** ★ 2026-12-19：本面板的生成产物**该进哪个图库分区**
   *   （"ai" = 角色侧 / "npc_ai" = 实体侧 / "veh_ai" = 载具侧；缺省 = 角色侧）。
   *   ★ 不传的后果：副本物件的面板生成出来的图落进角色侧图库，而本面板的「我的生成」
   *     只显示实体侧 → 刚生成的图自己都看不见，根本选不了（用户流程断在这里）。 */
  genSource?: string;
  /** ★ v0.7.29 实体侧按**用途**再细分（dungeon=副本物件｜npc=NPC 面板｜invasion=入侵种）：
   *  生成时随 use 落库，「我的生成」按用途各自显示（设计：实体形象弹窗.md）。
   *  空 = 不限（角色/载具侧不需要）。 */
  genUse?: string;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "pick-target", id: string): void;
  /** 绑定：image 是 data:URL / 插件内相对路径 / asset: 引用；spriteId 传图库条目 id（后端优先用它解析引用）；source/prompt 透传给后端 */
  (e: "bind", target: string, image: string, meta?: { source?: string; prompt?: string; createdAt?: number; spriteId?: string }): void;
  (e: "unbind", target: string): void;
  (e: "generate", prompt: string, refs: string[], opts?: { programmatic?: boolean; source?: string; kind?: "" | "bio" | "nonbio"; use?: string; mattingMode?: string }): void;
  (e: "delete", id: string): void;
  /** 左右翻转图库形象：id = 图库条目，dataUrl = 前端 canvas 翻转后的新图 */
  (e: "flip", id: string, dataUrl: string): void;
  (e: "clear"): void;
  /** 上传图片并立即绑定（不走 AI） */
  (e: "upload-bind", target: string, dataUrl: string): void;
  /** ★ 选定图片（pickMode 模式）：image 是 data:URL / 相对路径 / asset: 引用 */
  (e: "pick-image", image: string, meta?: { source?: string; prompt?: string; createdAt?: number; spriteId?: string }): void;
}>();

const MAX_REFS = 3;

const tab = ref<"preset" | "ai" | "mine">("preset");
const prompt = ref("人物形象参考图1，面部朝左，2.5D 俯视像素风");
/** ★ v0.7.26：形象类型（生物 / 非生物）——
 *  真因（用户实测）：生图通道原来只有「角色形象」一条（系统提示词写死「全身照、有头身脚」），
 *  只写「广告贴纸」→ 模型按角色理解 → **生成出一个人**。
 *  这里让用户显式选类型；不选就由宿主按提示词关键词自动推断（inferSpriteKind）。
 *  · bio    = 生物（角色 / 怪物）：全身照、有头身脚
 *  · nonbio = 非生物（物件 / 静物）：单个物件居中、没有头身脚、不要出现人物 */
const kind = ref<"" | "bio" | "nonbio">("");
const kindLabel: Record<string, string> = { bio: "🧬 生物（角色/怪物）", nonbio: "📦 非生物（物件/静物）" };
/** 切换类型时给对应的提示词示例（用户可再改） */
const kindExample: Record<string, string> = {
  bio: "人物形象参考图1，面部朝左，2.5D 俯视像素风",
  nonbio: "物件参考图1：贴在车身上的破旧广告纸，单体居中，纯色背景，2.5D 俯视像素风",
};
function onKindChange(): void {
  if (kind.value) prompt.value = kindExample[kind.value] || prompt.value;
}
/** ★ 抠图方式（2026-12-27 用户要求，仅副本实例显示——pickMode 门控；照载具弹窗先例）：
 *   backend = 走宿主背景分离模型（默认；人像分离模型，对角色准，对物件/静物这类非人物目标不准）
 *   chroma  = 不走分离模型，靠提示词里的纯品红底 + 前端色键抠图（对物件更干净） */
const mattingMode = ref<"backend" | "chroma">("backend");
const MATTING_MODES = [
  { v: "backend", label: "后端抠图", tip: "用宿主的背景分离模型（人像分离，角色准、物件一般）" },
  { v: "chroma", label: "纯色键抠图", tip: "不让宿主抠图，靠纯品红底 + 色键抠（对物件更干净）" },
] as const;
/** 参考图：preset = 内置形象路径；upload = 已压成 data:URL 的上传图；avatar = 角色头像 */
const refs = ref<Array<{ key: string; url: string; kind: "preset" | "upload" | "avatar" }>>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const uploadFileInput = ref<HTMLInputElement | null>(null);
const preparing = ref(false);

const busy = computed(() => String(props.gen && props.gen.status || "") === "running");
/** ★ 各 sys_sprite_* 动作在等待回包时展示的状态文案（本地 pending，不等 state 回推） */
const ACTION_LABELS: Record<string, string> = {
  sys_sprite_bind: "正在更换形象…",
  sys_sprite_unbind: "正在恢复默认形象…",
  sys_sprite_generate: "正在生成形象…",
  sys_sprite_gallery_del: "正在删除形象…",
  sys_sprite_gallery_clear: "正在清空图库…",
  sys_sprite_upload: "正在上传形象…",
  sys_sprite_flip: "正在翻转形象…",
};
/** 本地 pending 的 sys_sprite_* 动作（含 AI 生成）——回包或超时后由 App.vue 清掉 */
const actionLabel = computed(() => ACTION_LABELS[props.busyAction || ""] || "");
const actionBusy = computed(() => !!actionLabel.value);
/** 生成按钮的 busy：state 里的 running（理论上看不到，后端阻塞回包）+ 本地 pending 双保险 */
const genBusy = computed(() => busy.value || props.busyAction === "sys_sprite_generate");
const current = computed<Target | null>(() => props.targets.find((t) => t.id === props.targetId) || null);
const currentAvatar = computed(() => (current.value && current.value.avatarPath) || "");
/** ★ 实体形象预览位只展示「已绑定的实体形象」；无绑定时显示占位（默认形象由 canvas tileset 渲染）。
 *  禁止回落展示角色头像——实体形象与悬浮头像是两个独立通道（用户明确要求）。 */
const currentImage = computed(() => {
  const b = (props.binds || {})[props.targetId];
  if (b && b.image) return b.image;
  return "";
});
const hasBind = computed(() => !!(props.binds || {})[props.targetId]);
const gallery = computed(() => (Array.isArray(props.gallery) ? props.gallery : []));
const extraRefs = computed(() => refs.value.filter((r) => r.kind !== "preset"));

/** sprite 资产引用（asset:<id>）→ dataURL 解析缓存；未就绪返回 ""（img 空占位，
 *  数据到位后 assetUrls 更新触发重渲染）。loadSpriteAssetData 内部有并发去重。 */
const assetUrls = ref<Record<string, string>>({});
/** ★ 2026-12-27：资产内容被替换（抠图覆盖）后清掉本地缓存 → 重新拉取新内容。
 *  不清的话缩略图/预览仍显示旧的品红底（用户看不到抠图效果）。 */
watch(spriteAssetRev, () => {
  assetUrls.value = {};
});
/** ★ 2026-12-28 图库条目图片：**显示时色键兜底**（不依赖「覆盖资产」那条落库链路）。
 *  为什么：用户实测「生成了纯色背景但是没有扣掉」——抠图结果回写资产这一环可能失败
 *   （宿主拒收 / 通道截断 / 时序被覆盖），一旦失败图库里就永远挂着品红底。
 *   所以这里不赌落库：条目是「纯色键抠图」模式且图里确实有品红底时，
 *   **取到原图后当场色键再显示**（幂等、无品红则原样显示）。
 *   落库链路仍然保留（下次打开/别的设备能直接读到透明图），两条路互为兜底。 */
const galleryCutBusy = new Set<string>();
async function resolveGalleryItem(g: any): Promise<void> {
  const p = String(g?.image || "");
  if (!isSpriteAssetRef(p)) return;
  const id = p.slice("asset:".length);
  if (assetUrls.value[id] || galleryCutBusy.has(id)) return;
  galleryCutBusy.add(id);
  try {
    const d = await loadSpriteAssetData(id);
    if (!d) return;
    let out = d;
    if (String(g?.mattingMode || "") === "chroma") {
      try {
        const cut = await cutMagentaDataUrl(d);   // 无品红 → 返回 ""（原样显示）
        if (cut) out = cut;
      } catch { /* 色键失败 → 原样显示 */ }
    }
    assetUrls.value = { ...assetUrls.value, [id]: out };
  } finally {
    galleryCutBusy.delete(id);
  }
}
/** 图库条目图片地址：命中缓存直接给；否则发起解析（数据到位后重渲染） */
function gallerySrc(g: any): string {
  const p = String(g?.image || "");
  if (!isSpriteAssetRef(p)) return imgSrc(p);
  const id = p.slice("asset:".length);
  if (!assetUrls.value[id]) void resolveGalleryItem(g);
  return assetUrls.value[id] || "";
}
watch(
  () => (Array.isArray(props.gallery) ? props.gallery : []),
  (gal) => { for (const g of gal as any[]) void resolveGalleryItem(g); },
  { immediate: true }
);
function imgSrc(p: string): string {
  if (!p) return "";
  if (isSpriteAssetRef(p)) {
    const id = p.slice("asset:".length);
    if (!assetUrls.value[id]) {
      void loadSpriteAssetData(id).then((d) => {
        if (d) assetUrls.value = { ...assetUrls.value, [id]: d };
      });
    }
    return assetUrls.value[id] || "";
  }
  return resolveAssetPath(p);
}
function isRefOn(key: string): boolean {
  return refs.value.some((r) => r.key === key);
}
function togglePresetRef(p: { id: string; path: string }): void {
  const key = "preset:" + p.id;
  const i = refs.value.findIndex((r) => r.key === key);
  if (i >= 0) { refs.value.splice(i, 1); return; }
  if (refs.value.length >= MAX_REFS) return;
  refs.value.push({ key, url: p.path, kind: "preset" });
}
function removeRef(key: string): void {
  const i = refs.value.findIndex((r) => r.key === key);
  if (i >= 0) refs.value.splice(i, 1);
}
/** 直接把当前目标角色的头像作为参考图（用户要求：可上传，也可直接用角色头像） */
function toggleAvatarRef(): void {
  const key = "avatar:" + props.targetId;
  const i = refs.value.findIndex((r) => r.key === key);
  if (i >= 0) { refs.value.splice(i, 1); return; }
  if (refs.value.length >= MAX_REFS) return;
  const p = currentAvatar.value;
  if (!p) return;
  refs.value.push({ key, url: p, kind: "avatar" });
}
function onPickTarget(ev: Event): void {
  const v = (ev.target as HTMLSelectElement).value;
  if (v) emit("pick-target", v);
}
function pickFile(): void {
  if (fileInput.value) fileInput.value.click();
}
function pickUploadFile(): void {
  // ★ 上传作为形象：单独走隐藏 input（避免与「上传参考图」共用而误进 refs）
  if (uploadFileInput.value) uploadFileInput.value.click();
}

async function onUploadFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const f = input.files && input.files[0];
  input.value = "";
  if (!f || !/^image\//i.test(f.type || "")) return;
  try {
    const data = await shrinkImage(f);
    // 单图直接作为「形象」上传并绑定，不进 refs
    emit("upload-bind", props.targetId, data);
  } catch { /* 上传失败不提示，安静忽略 */ }
}

/** 上传图压到 ≤512px 的 JPEG：参考图不需要原图，压完 data:URL 约 20~60KB */
function shrinkImage(file: File, max = 512): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || 1) * scale));
          const h = Math.max(1, Math.round((img.height || 1) * scale));
          const cv = document.createElement("canvas");
          cv.width = w;
          cv.height = h;
          const cx = cv.getContext("2d");
          if (!cx) return reject(new Error("canvas 不可用"));
          cx.drawImage(img, 0, 0, w, h);
          resolve(cv.toDataURL("image/jpeg", 0.85));
        } catch (e) {
          reject(e);
        }
      };
      img.onerror = () => reject(new Error("图片解码失败"));
      img.src = String(fr.result || "");
    };
    fr.onerror = () => reject(new Error("读取失败"));
    fr.readAsDataURL(file);
  });
}

async function onFiles(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  for (const f of files) {
    if (refs.value.length >= MAX_REFS) break;
    if (!/^image\//i.test(f.type || "")) continue;
    try {
      const data = await shrinkImage(f);
      refs.value.push({
        key: "up:" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
        url: data,
        kind: "upload",
      });
    } catch { /* 单张失败不影响其它 */ }
  }
}

/** 内置形象是插件内路径，后端读不到 → 生成前统一转 data:URL */
async function fetchAsDataUrl(url: string): Promise<string> {
  if (!url) throw new Error("空路径");
  if (url.startsWith("data:")) return url;
  const r = await fetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const b = await r.blob();
  return await new Promise<string>((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result || ""));
    fr.onerror = () => rej(new Error("读取失败"));
    fr.readAsDataURL(b);
  });
}

async function onGenerate(opts?: { programmatic?: boolean }): Promise<void> {
  const text = prompt.value.trim();
  if (!text || genBusy.value || preparing.value) return;
  preparing.value = true;
  try {
    // 程序生成不走参考图（本地像素画法不消费参考图），AI 生成照常收集
    const list: string[] = [];
    if (!(opts && opts.programmatic)) {
      for (const r of refs.value) {
        try {
          list.push(await fetchAsDataUrl(imgSrc(r.url)));
        } catch { /* 单张参考图失败 → 跳过 */ }
      }
    }
    // ★ 带上分区（2026-12-19）：生成结果要落进**本面板能看见**的那个图库分区
    //   ★ 带上类型（2026-12-19）：生物 / 非生物 → 宿主换系统提示词（物件通道明确「没有头身脚」）
    //   ★ 带上用途（v0.7.29）：实体侧再按 dungeon/npc/invasion 细分，「我的生成」各看各的
    //   ★ 带上抠图方式（2026-12-27）：副本实例选 chroma 时宿主不抠图、提示词追加纯品红底，前端色键抠
    emit("generate", text, list, { ...(opts || {}), source: props.genSource || "", kind: kind.value, use: props.genUse || "", mattingMode: mattingMode.value });
  } finally {
    preparing.value = false;
  }
}

/** 左右翻转 data:URL 图片：canvas scale(-1,1)，输出 PNG 保留透明通道（AI 图的透明底不丢） */
function flipImageHorizontal(src: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement("canvas");
        cv.width = img.naturalWidth || 1;
        cv.height = img.naturalHeight || 1;
        const cx = cv.getContext("2d");
        if (!cx) return reject(new Error("canvas 不可用"));
        cx.translate(cv.width, 0);
        cx.scale(-1, 1);
        cx.drawImage(img, 0, 0);
        resolve(cv.toDataURL("image/png"));
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

/** 点「反向」：本地翻转后交给后端替换图库条目 + 同步引用它的绑定。
 *  asset: 引用先等资产 dataURL 到位（翻转需要真实像素）。 */
async function onFlip(g: any): Promise<void> {
  if (actionBusy.value) return;
  try {
    const src = isSpriteAssetRef(g.image)
      ? await loadSpriteAssetData(g.image.slice("asset:".length)).then((d) => d || "")
      : imgSrc(g.image);
    if (!src) return;
    const flipped = await flipImageHorizontal(src);
    emit("flip", String(g.id), flipped);
  } catch { /* 翻转失败（图片加载/跨域）安静忽略 */ }
}

/** 生成完成 → 自动切到「我的生成」，让用户马上看到结果 */
watch(
  () => String(props.gen && props.gen.status || ""),
  (st) => {
    if (st === "done") tab.value = "mine";
  },
);

/** 每次打开都回到预选页，避免上次的提示词/参考图误用 */
watch(
  () => props.open,
  (on) => {
    if (!on) return;
    tab.value = "preset";
    preparing.value = false;
  },
);
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="apm-mask" @pointerdown.self="emit('close')">
      <div class="apm" @pointerdown.stop>
        <div class="apm-head">
          <span class="apm-title">实体形象</span>
          <select class="apm-sel" :value="targetId" @change="onPickTarget">
            <option v-for="t in targets" :key="t.id" :value="t.id">
              {{ t.isPlayer ? "用户 · " : "" }}{{ t.name }}
            </option>
          </select>
          <button
            class="apm-btn apm-btn--upload"
            title="选一张本地图片直接作为该角色的实体形象"
            :disabled="actionBusy"
            @click="pickUploadFile"
          >📁 上传</button>
          <button class="apm-x" title="关闭" @click="emit('close')">×</button>
        </div>

        <div class="apm-preview">
          <img v-if="currentImage" class="apm-cur" :src="imgSrc(currentImage)" alt="" />
          <div v-else class="apm-cur apm-cur--ph">?</div>
          <div class="apm-prev-main">
            <div class="apm-prev-name">{{ current ? current.name : "未选择角色" }}</div>
            <div class="apm-prev-tip">{{ hasBind ? "已使用自定义实体形象" : "当前为默认实体形象" }}</div>
            <!-- ★ 本地 pending 状态行：点击后立刻给出「正在更换形象…」等反馈，
                 避免后端回包前（AI 生图可达 60s+）整个弹窗毫无变化 -->
            <div v-if="actionLabel" class="apm-prev-busy">{{ actionLabel }}</div>
            <button
              v-if="hasBind"
              class="apm-btn apm-btn--ghost"
              :disabled="actionBusy"
              @click="emit('unbind', targetId)"
            >{{ busyAction === "sys_sprite_unbind" ? "正在恢复…" : "恢复默认实体形象" }}</button>
          </div>
        </div>

        <div class="apm-tabs">
          <button class="apm-tab" :class="{ 'apm-tab--on': tab === 'preset' }" @click="tab = 'preset'">预选形象</button>
          <button class="apm-tab" :class="{ 'apm-tab--on': tab === 'ai' }" @click="tab = 'ai'">AI 生成</button>
          <button class="apm-tab" :class="{ 'apm-tab--on': tab === 'mine' }" @click="tab = 'mine'">
            我的生成 ({{ gallery.length }})
          </button>
        </div>

        <div class="apm-body">
          <!-- ① 预选：player_sprites 内置形象 -->
          <div v-if="tab === 'preset'" class="apm-grid">
            <button
              v-for="p in SPRITE_PRESETS"
              :key="p.id"
              class="apm-cell"
              :class="{ 'apm-cell--on': currentImage === p.path }"
              :title="p.label + '（点击使用）'"
              :disabled="actionBusy"
              @click="props.pickMode ? emit('pick-image', p.path, { source: 'preset' }) : emit('bind', targetId, p.path, { source: 'preset' })"
            >
              <img :src="imgSrc(p.path)" alt="" />
            </button>
          </div>

          <!-- ② AI 生成 -->
          <div v-else-if="tab === 'ai'" class="apm-ai">
            <!-- ★ v0.7.26：形象类型（生物 / 非生物）——
                 不选则由宿主按提示词关键词自动推断；选「非生物」会明确告诉模型
                 「这是静物、没有头身脚、不要画人」（原来只有角色通道 → 给「广告贴纸」生成了一个人）。 -->
            <div class="apm-kind">
              <span class="apm-kind-label">形象类型</span>
              <select class="apm-sel apm-sel--kind" :value="kind" @change="kind = ($event.target as HTMLSelectElement).value as any; onKindChange()">
                <option value="">自动判断</option>
                <option value="bio">{{ kindLabel.bio }}</option>
                <option value="nonbio">{{ kindLabel.nonbio }}</option>
              </select>
              <span class="apm-kind-tip">{{ kind === "nonbio" ? "物件通道：单体居中、没有头身脚" : kind === "bio" ? "角色通道：全身照、有头身脚" : "不选则按提示词自动判断" }}</span>
            </div>
            <textarea
              v-model="prompt"
              class="apm-ta"
              rows="3"
              maxlength="300"
              placeholder="人物形象参考图1，面部朝左，2.5D 俯视像素风"
            ></textarea>
            <div class="apm-refs-head">参考图（最多 {{ MAX_REFS }} 张：可点内置形象、用角色头像、或上传）</div>
            <div class="apm-grid apm-grid--refs">
              <button
                v-for="p in SPRITE_PRESETS"
                :key="'r' + p.id"
                class="apm-cell apm-cell--ref"
                :class="{ 'apm-cell--on': isRefOn('preset:' + p.id) }"
                :title="'作为参考：' + p.label"
                @click="togglePresetRef(p)"
              >
                <img :src="imgSrc(p.path)" alt="" />
              </button>
            </div>
            <div v-if="extraRefs.length" class="apm-ups">
              <div v-for="r in extraRefs" :key="r.key" class="apm-up">
                <img :src="r.kind === 'avatar' ? imgSrc(r.url) : r.url" alt="" />
                <button class="apm-up__x" title="移除" @click="removeRef(r.key)">×</button>
              </div>
            </div>
            <div class="apm-ai-ops">
              <button
                class="apm-btn apm-btn--ghost"
                :disabled="!currentAvatar || isRefOn('avatar:' + targetId) || refs.length >= MAX_REFS"
                title="把当前角色的头像作为外观参考发给图片模型"
                @click="toggleAvatarRef"
              >用角色头像作参考</button>
              <button class="apm-btn apm-btn--ghost" :disabled="refs.length >= MAX_REFS" @click="pickFile">上传参考图</button>
              <span class="apm-count">{{ refs.length }}/{{ MAX_REFS }}</span>
              <!-- ★ 抠图模式下拉（2026-12-27，仅副本实体弹窗显示；角色面板共用本组件但零变化） -->
              <select
                v-if="pickMode"
                class="apm-modesel"
                :value="mattingMode"
                :disabled="genBusy || preparing"
                :title="MATTING_MODES.find((m) => m.v === mattingMode)?.tip || ''"
                @change="mattingMode = ($event.target as HTMLSelectElement).value as 'backend' | 'chroma'"
              >
                <option v-for="m in MATTING_MODES" :key="m.v" :value="m.v">{{ m.label }}</option>
              </select>
              <button
                class="apm-btn apm-btn--go"
                :disabled="genBusy || preparing || !prompt.trim()"
                @click="onGenerate()"
              >
                {{ genBusy ? "生成中…" : (preparing ? "准备参考图…" : "AI 生成") }}
              </button>
              <button
                class="apm-btn apm-btn--ghost"
                :disabled="genBusy || preparing || !prompt.trim()"
                title="不调用图片模型，按提示词本地程序化画一张（免费、秒出、效果简单）"
                @click="onGenerate({ programmatic: true })"
              >程序生成</button>
            </div>
            <div v-if="genBusy" class="apm-tip">图片模型推理通常需要 30~90 秒，请勿关闭面板…</div>
            <div v-else-if="gen && gen.status === 'error'" class="apm-tip apm-tip--err">
              上次生成失败：{{ gen.message || "未知错误" }}
            </div>
            <!-- ★ 2026-11-14 带参考图降级提示：宿主 i2i 无权限会去图重试，这里把说明亮出来 -->
            <div v-else-if="gen && gen.status === 'done' && gen.message && gen.message !== '生成成功' && gen.message !== '程序生成成功'" class="apm-tip">
              {{ gen.message }}
            </div>
            <div v-else class="apm-tip apm-tip--dim">
              参考图会作为「角色外观参考」发给图片模型；只用文字也能生成。
            </div>
            <input ref="fileInput" class="apm-file" type="file" accept="image/*" multiple @change="onFiles" />
            <input ref="uploadFileInput" class="apm-file" type="file" accept="image/*" @change="onUploadFile" />
          </div>

          <!-- ③ 我的生成 -->
          <div v-else class="apm-mine">
            <div v-if="!gallery.length" class="apm-empty">还没有生成过形象。切到「AI 生成」试试。</div>
            <div v-else class="apm-grid">
              <div v-for="g in gallery" :key="g.id" class="apm-gitem">
                <img :src="gallerySrc(g)" alt="" />
                <div class="apm-gitem__ops">
                  <button
                    class="apm-btn apm-btn--mini"
                    :disabled="actionBusy"
                    @click="props.pickMode ? emit('pick-image', g.image, { source: g.source || 'ai', prompt: g.prompt, createdAt: g.createdAt, spriteId: g.id }) : emit('bind', targetId, g.image, { source: g.source || 'ai', prompt: g.prompt, createdAt: g.createdAt, spriteId: g.id })"
                  >{{ busyAction === "sys_sprite_bind" ? "更换中…" : "选用" }}</button>
                  <button
                    class="apm-btn apm-btn--mini"
                    :disabled="actionBusy"
                    title="面部左右翻转（AI 生成有时面向右边）"
                    @click="onFlip(g)"
                  >{{ busyAction === "sys_sprite_flip" ? "翻转中…" : "反向" }}</button>
                  <button
                    class="apm-btn apm-btn--mini apm-btn--del"
                    :disabled="actionBusy"
                    @click="emit('delete', g.id)"
                  >{{ busyAction === "sys_sprite_gallery_del" ? "删除中…" : "删除" }}</button>
                </div>
                <div class="apm-gitem__p" :title="g.prompt">
                  <span v-if="g.matting && g.matting !== 'skipped'" class="apm-gitem__m" :title="'背景已透明化（' + g.matting + '）'">透明底</span>
                  {{ g.prompt }}
                </div>
              </div>
            </div>
            <div v-if="gallery.length" class="apm-mine-foot">
              <button
                class="apm-btn apm-btn--del"
                :disabled="actionBusy"
                @click="emit('clear')"
              >{{ busyAction === "sys_sprite_gallery_clear" ? "清空中…" : "清空全部" }}</button>
            </div>
          </div>
        </div>

        <div class="apm-foot">形象只影响外观，不改角色属性；绑定会随存档持久化（刷新不丢）。</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.apm-mask {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(6, 10, 16, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.apm {
  width: min(560px, 96vw);
  max-height: min(680px, 92vh);
  display: flex;
  flex-direction: column;
  background: var(--cd-panel);
  border: 1px solid rgba(120, 170, 230, 0.35);
  border-radius: 10px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
  color: #e8eef5;
  font-size: 13px;
  overflow: hidden;
}
.apm-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  background: rgba(255, 255, 255, 0.06);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.apm-title { font-weight: 700; }
.apm-sel {
  margin-left: auto;
  max-width: 190px;
  background: #1d2733;
  color: #e8eef5;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  padding: 3px 6px;
  font-size: 12px;
}
.apm-x {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.08);
  color: #cfd8e3;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.apm-preview {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.apm-cur {
  width: 76px;
  height: 76px;
  border-radius: 8px;
  object-fit: cover;
  background: #1d2733;
  border: 1px solid rgba(255, 255, 255, 0.14);
  image-rendering: pixelated;
}
.apm-cur--ph { display: flex; align-items: center; justify-content: center; color: #6f7d8d; font-size: 22px; }
.apm-prev-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.apm-prev-name { font-weight: 700; }
.apm-prev-tip { font-size: 11px; color: #93a2b3; }
.apm-prev-busy { font-size: 11px; color: var(--cd-gold-hi); }
.apm-tabs {
  display: flex;
  gap: 4px;
  padding: 7px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.apm-tab {
  flex: 1 1 0;
  padding: 5px 4px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #cfd8e3;
  font-size: 12px;
  cursor: pointer;
}
.apm-tab--on { background: #2f6fd0; border-color: #5a9bff; color: #fff; }
.apm-body { flex: 1 1 auto; overflow: auto; padding: 10px; }
.apm-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
  gap: 6px;
}
.apm-grid--refs { grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); max-height: 132px; overflow: auto; }
.apm-cell {
  aspect-ratio: 1 / 1;
  padding: 2px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.apm-cell img { width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; }
.apm-cell--on { border-color: #5a9bff; background: rgba(90, 155, 255, 0.2); box-shadow: 0 0 0 1px #5a9bff inset; }
.apm-cell--ref.apm-cell--on { border-color: var(--cd-gold-hi); box-shadow: 0 0 0 1px var(--cd-gold-hi) inset; }
.apm-ai { display: flex; flex-direction: column; gap: 7px; }
/* ★ v0.7.26：形象类型（生物 / 非生物）选择行 */
.apm-kind { display: flex; align-items: center; gap: 8px; font-size: 11px; color: #9fb0c2; }
.apm-kind-label { flex: none; }
.apm-sel--kind { margin-left: 0; max-width: 210px; }
.apm-kind-tip { color: #7d8fa1; }
.apm-ta {
  width: 100%;
  resize: vertical;
  min-height: 62px;
  background: #0f151d;
  color: #e8eef5;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  padding: 7px 8px;
  font-size: 12px;
  line-height: 1.5;
  font-family: inherit;
}
.apm-ta:focus { outline: none; border-color: #5a9bff; }
.apm-refs-head { font-size: 11px; color: #93a2b3; }
.apm-ups { display: flex; gap: 6px; flex-wrap: wrap; }
.apm-up { position: relative; width: 52px; height: 52px; }
.apm-up img { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.18); }
.apm-up__x {
  position: absolute;
  right: -5px;
  top: -5px;
  width: 17px;
  height: 17px;
  padding: 0;
  border-radius: 50%;
  border: none;
  background: #b8433f;
  color: #fff;
  font-size: 12px;
  line-height: 17px;
  cursor: pointer;
}
.apm-ai-ops { display: flex; align-items: center; gap: 8px; }
.apm-count { font-size: 11px; color: #93a2b3; margin-right: auto; }
/* ★ 抠图模式下拉（仅副本实体弹窗；样式照载具弹窗 vam-modesel） */
.apm-modesel {
  background: #1d2733;
  color: #e8eef5;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  padding: 3px 5px;
  font-size: 11px;
  cursor: pointer;
}
.apm-modesel:disabled { opacity: 0.55; cursor: not-allowed; }
.apm-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #5a9bff;
  background: #2f6fd0;
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.apm-btn:disabled { border-color: #3d4650; background: #333c46; color: #7d8896; cursor: not-allowed; }
.apm-btn--ghost { border-color: rgba(255, 255, 255, 0.25); background: rgba(255, 255, 255, 0.06); color: #cfd8e3; }
.apm-btn--go { min-width: 96px; }
.apm-btn--mini { padding: 2px 6px; font-size: 11px; }
.apm-btn--upload { padding: 2px 8px; font-size: 11px; border-color: #5a9bff; background: rgba(90, 155, 255, 0.15); color: #cfe2ff; }
.apm-btn--del { border-color: #a4443f; background: #7d2f2b; }
.apm-tip { font-size: 11px; color: #9fd0ff; }
.apm-tip--err { color: #ff9c9c; }
.apm-tip--dim { color: #93a2b3; }
.apm-file { display: none; }
.apm-empty { color: #93a2b3; font-size: 12px; padding: 18px 4px; text-align: center; }
.apm-gitem {
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 7px;
  padding: 4px;
  background: rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.apm-gitem > img {
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
  border-radius: 5px;
  background: #0f151d;
}
.apm-gitem__ops { display: flex; gap: 3px; }
.apm-gitem__ops .apm-btn { flex: 1 1 0; padding: 2px 2px; font-size: 10px; }
.apm-gitem__p {
  font-size: 10px;
  color: #8c9aab;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.apm-gitem__m {
  display: inline-block;
  margin-right: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(63, 176, 122, 0.22);
  border: 1px solid rgba(63, 176, 122, 0.45);
  color: #8fe0b8;
  font-size: 9px;
}
.apm-mine-foot { margin-top: 8px; display: flex; justify-content: flex-end; }
.apm-foot {
  padding: 6px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: #93a2b3;
  font-size: 11px;
}
</style>
