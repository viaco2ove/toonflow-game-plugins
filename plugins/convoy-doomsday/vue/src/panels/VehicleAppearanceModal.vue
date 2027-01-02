<script setup lang="ts">
/**
 * ★ 载具「重铸形象」弹窗（2026-12-12 用户要求）
 *
 * ★★ 与角色实体形象弹窗（AppearanceModal.vue）**完全同构**：
 *   预选形象 / AI 生成 / 我的生成 三个页签，交互与视觉一一对应。
 *   差异只有三处（都对应载具语义）：
 *     1) 目标下拉 = 车库里的载具（不是角色）
 *     2) 预选形象 = 载具预设图 4 张（皮卡/吉普/巴士/摩托），不是人物像素图
 *     3) 「AI 生成」走 ai_vehicle_image（20 金/次，失败自动退款），产物入共享图库
 *        source=veh_ai（本弹窗的「我的生成」只显示这一类，不会看到角色/NPC 的形象）
 *
 * 落库动作全部上抛给 App.vue（runSysCmd / sendTick），本组件只管交互与图片压缩。
 */
import { computed, ref, watch, onMounted } from "vue";
import { resolveAssetPath, loadSpriteAssetData, isSpriteAssetRef } from "../assets";
import { keyOutSolidBg } from "../convoy/freshStore";
import { VEHICLE_PRESETS, repairVehicleGalleryMagenta, registerStoreVehSpriteChanged } from "../convoy/vehicleStore";

interface VehTarget {
  id: string;
  name: string;
  /** 当前形象（插件内预设路径 或 asset: 引用） */
  image?: string;
  /** 上次重铸保存的提示词（打开时回填） */
  imagePrompt?: string;
}

const props = defineProps<{
  open: boolean;
  targetId: string;
  targets: VehTarget[];
  /** 载具侧图库（source=veh_ai 的条目） */
  gallery: any[];
  /** 正在进行的动作（本地 pending 信号，避免点完毫无反馈） */
  busyAction: string;
  /** 重铸产生的形象回包（status/message） */
  gen: { status?: string; message?: string } | null;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "pick-target", id: string): void;
  /** 选用预设形象（插件内路径，不生图不扣费） */
  (e: "bind-preset", target: string, path: string): void;
  /** 选用「我的生成」里的图 */
  (e: "bind-gallery", target: string, id: string, image: string, meta?: { prompt?: string; createdAt?: number }): void;
  /** 上传图片直接作为形象 */
  (e: "upload-bind", target: string, dataUrl: string): void;
  /** AI 生成：prompt + 参考图 dataURL 列表 + 抠图方式（backend=宿主分离模型 / chroma=纯色键） */
  (e: "generate", target: string, prompt: string, refs: string[], mattingMode?: string): void;
  /** 程序生成（本地像素画法，免费秒出） */
  (e: "generate-program", target: string, prompt: string): void;
  (e: "delete", id: string): void;
  (e: "flip", id: string, dataUrl: string): void;
  (e: "clear"): void;
}>();

const MAX_REFS = 3;

/** ★ 抠图方式（2026-12-12 用户要求，AI 生成按钮左侧下拉）：
 *   backend = 走宿主背景分离模型（默认；人像分离模型，对**角色**准，对载具这类非人物目标不准）
 *   chroma  = 不走分离模型，靠提示词里的纯品红底 + 前端色键抠图（对像素风载具更准） */
const mattingMode = ref<"backend" | "chroma">("backend");
const MATTING_MODES = [
  { v: "backend", label: "后端抠图", tip: "用宿主的背景分离模型（人像分离，角色准、载具一般）" },
  { v: "chroma", label: "纯色键抠图", tip: "不让宿主抠图，靠纯品红底 + 色键抠（对载具更干净）" },
] as const;

/** 载具预设形象（与 garage 的 vehicle_sprites 同源） */
const PRESETS = VEHICLE_PRESETS.map((p: any) => ({
  id: String(p.id || ""),
  name: String(p.name || p.id || ""),
  path: `./images/vehicle_sprites/${p.id}.png`,
}));

const tab = ref<"preset" | "ai" | "mine">("preset");
const prompt = ref("");
/** 参考图：preset = 内置预设图路径；upload = 已压成 data:URL 的上传图；
 *  current = 当前载具已有的形象（AI 生成或预设），用 dataURL 直接带上 */
const refs = ref<Array<{ key: string; url: string; kind: "preset" | "upload" | "current" }>>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const uploadFileInput = ref<HTMLInputElement | null>(null);
const preparing = ref(false);

const ACTION_LABELS: Record<string, string> = {
  veh_sprite_bind: "正在更换形象…",
  veh_sprite_generate: "正在重铸形象…",
  veh_sprite_gallery_del: "正在删除形象…",
  veh_sprite_gallery_clear: "正在清空图库…",
  veh_sprite_upload: "正在上传形象…",
  veh_sprite_flip: "正在翻转形象…",
};
const actionLabel = computed(() => ACTION_LABELS[props.busyAction || ""] || "");
const actionBusy = computed(() => !!actionLabel.value);
const genBusy = computed(() => actionBusy.value || String(props.gen && props.gen.status || "") === "running");

const current = computed<VehTarget | null>(() => props.targets.find((t) => t.id === props.targetId) || null);
const gallery = computed(() => (Array.isArray(props.gallery) ? props.gallery : []));
const extraRefs = computed(() => refs.value.filter((r) => r.kind !== "preset"));

/** sprite 资产引用（asset:<id>）→ dataURL 解析缓存 */
const assetUrls = ref<Record<string, string>>({});
/** ★ 载具形象被修复（抠透明/换图）→ 清掉本弹窗的资产缓存并重载，
 *  否则预览/缩略图仍显示未抠的品红底图（用户 2026-12-12 报「粉红背景」）。 */
registerStoreVehSpriteChanged(() => {
  const ids = Object.keys(assetUrls.value);
  if (!ids.length) return;
  assetUrls.value = {};
  for (const id of ids) {
    void loadSpriteAssetData(id).then((d) => {
      if (d) assetUrls.value = { ...assetUrls.value, [id]: d };
    });
  }
});
function imgSrc(p: string): string {
  if (!p) return "";
  if (isSpriteAssetRef(p)) {
    const id = p.slice("asset:".length);
    if (!assetUrls.value[id]) {
      void loadSpriteAssetData(id).then(async (d) => {
        let dataUrl = String(d || "");
        // ★ 生成路径的图宿主 matting 常留大片品红（实测 512px 图 15 万品红像素）
        //   → 预览一片粉红。这里就地键控一次（与车卡缩略图/弹窗兜底同款）。
        if (dataUrl.startsWith("data:")) {
          try {
            const cut = await keyOutSolidBg(dataUrl, true);   // 保分辨率（生成图 512px，别压成 128）
            if (cut.startsWith("data:")) dataUrl = cut;
          } catch { /* 抠图失败用原图 */ }
        }
        if (dataUrl) assetUrls.value = { ...assetUrls.value, [id]: dataUrl };
      });
    }
    return assetUrls.value[id] || "";
  }
  return resolveAssetPath(p);
}
/** 预览大图：预设路径或 asset 引用都走 imgSrc */
const currentImage = computed(() => {
  const t = current.value;
  if (!t) return "";
  return String(t.image || "");
});
/** ★ 是否「自定义形象」：asset: 引用（AI 生成/上传）或 data:URL 才算；
 *  预设路径（./images/vehicle_sprites/xxx.png）是默认形象 → 显示「当前为默认实体形象」。 */
const hasBind = computed(() => {
  const img = currentImage.value;
  return !!img && (img.startsWith("asset:") || img.startsWith("data:"));
});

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
/** ★ 2026-12-12 用户要求「载具重铸可以选当前载具形象作为参考图」：
 *  把当前车已有的形象（AI 生成的 asset: 引用 / data:URL / 预设图路径）作为一张参考图。
 *  与角色弹窗的「用角色头像作参考」同款交互：点击切换加入/移除。 */
const CURRENT_REF_KEY = "current";
/** 当前车是否有形象可作参考 */
const hasCurrentImage = computed(() => !!currentImage.value);
/** 当前形象是否已在参考图里 */
const currentRefOn = computed(() => refs.value.some((r) => r.key === CURRENT_REF_KEY));
async function toggleCurrentRef(): Promise<void> {
  const i = refs.value.findIndex((r) => r.key === CURRENT_REF_KEY);
  if (i >= 0) { refs.value.splice(i, 1); return; }
  if (refs.value.length >= MAX_REFS) return;
  const src = currentImage.value;
  if (!src) return;
  // 预设图是插件内路径 → 转 data:URL（宿主读不到插件内相对路径）
  let url = src;
  if (!src.startsWith("data:")) {
    try { url = await fetchAsDataUrl(imgSrc(src)); } catch { url = imgSrc(src); }
  }
  refs.value.push({ key: CURRENT_REF_KEY, url, kind: "current" });
}
function removeRef(key: string): void {
  const i = refs.value.findIndex((r) => r.key === key);
  if (i >= 0) refs.value.splice(i, 1);
}
function onPickTarget(ev: Event): void {
  const v = (ev.target as HTMLSelectElement).value;
  if (v) emit("pick-target", v);
}
function pickFile(): void {
  if (fileInput.value) fileInput.value.click();
}
function pickUploadFile(): void {
  if (uploadFileInput.value) uploadFileInput.value.click();
}

/** 上传图压到 ≤512px 的 JPEG（与角色形象弹窗同口径） */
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

async function onUploadFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const f = input.files && input.files[0];
  input.value = "";
  if (!f || !/^image\//i.test(f.type || "")) return;
  try {
    const data = await shrinkImage(f);
    emit("upload-bind", props.targetId, data);
  } catch { /* 上传失败安静忽略 */ }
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

async function onGenerate(programmatic = false): Promise<void> {
  const text = prompt.value.trim();
  if (!text || genBusy.value || preparing.value) return;
  preparing.value = true;
  try {
    const list: string[] = [];
    if (!programmatic) {
      for (const r of refs.value) {
        try { list.push(await fetchAsDataUrl(imgSrc(r.url))); } catch { /* 单张失败 → 跳过 */ }
      }
    }
    if (programmatic) emit("generate-program", props.targetId, text);
    else emit("generate", props.targetId, text, list, mattingMode.value);
  } finally {
    preparing.value = false;
  }
}

/** 左右翻转 data:URL（canvas scale(-1,1)，输出 PNG 保留透明通道） */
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

/** 点「反向」：本地翻转后交后端替换图库条目 + 同步引用它的绑定 */
async function onFlip(g: any): Promise<void> {
  if (actionBusy.value) return;
  try {
    const src = isSpriteAssetRef(g.image)
      ? await loadSpriteAssetData(g.image.slice("asset:".length)).then((d) => d || "")
      : imgSrc(g.image);
    if (!src) return;
    const flipped = await flipImageHorizontal(src);
    emit("flip", String(g.id), flipped);
  } catch { /* 翻转失败安静忽略 */ }
}

/** 默认重铸提示词（与旧升级弹窗同款口径：车型 + 技能 + 描述） */
function defaultPrompt(t: VehTarget | null): string {
  if (!t) return "末世废土风格载具实体形象，2.5D 俯视角像素风";
  return `末世废土风格载具实体形象，2.5D 俯视角像素风：${t.name}。锈迹与改装钢板细节，纯色单色背景。`;
}

/** ★ 打开弹窗时修一次存量品红底（用户 2026-12-12 报「粉红背景的车」）：
 *  宿主 matting 常留大片品红（实测透明 58% 仍有 6.7 万品红像素）→
 *  这里再键控一次并覆盖同名资产，缩略图/预览立刻变透明。 */
const repairedAssets = ref<string[]>([]);
async function repairMagenta(): Promise<void> {
  try {
    const fixed = await repairVehicleGalleryMagenta(props.gallery || []);
    if (fixed.length) repairedAssets.value = fixed;
  } catch { /* 修复失败不阻断面板 */ }
}
onMounted(() => { void repairMagenta(); });

/** 每次打开：回到预选页 + 回填该车上次保存的提示词（没有则用默认拼词） */
watch(
  () => props.open,
  (on) => {
    if (!on) return;
    tab.value = "preset";
    preparing.value = false;
    refs.value = [];
    void repairMagenta();
    const t = props.targets.find((x) => x.id === props.targetId);
    prompt.value = String((t && t.imagePrompt) || defaultPrompt(t || null));
  },
);

/** ★ 切换目标载具 → 参考图清空 + 回填新车提示词。
 *  否则上一辆车的「当前形象参考」会留在列表里，拿去给新车生图（用户 2026-12-12）。 */
watch(
  () => props.targetId,
  (id, oldId) => {
    if (!props.open || id === oldId) return;
    refs.value = [];
    const t = props.targets.find((x) => x.id === id);
    prompt.value = String((t && t.imagePrompt) || defaultPrompt(t || null));
  },
);
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="vam-mask" @pointerdown.self="emit('close')">
      <div class="vam" @pointerdown.stop>
        <div class="vam-head">
          <span class="vam-title">🎨 重铸形象</span>
          <select class="vam-sel" :value="targetId" @change="onPickTarget">
            <option v-for="t in targets" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <button
            class="vam-btn vam-btn--upload"
            title="选一张本地图片直接作为该载具的形象"
            :disabled="actionBusy"
            @click="pickUploadFile"
          >📁 上传</button>
          <button class="vam-x" title="关闭" @click="emit('close')">×</button>
        </div>

        <div class="vam-preview">
          <img v-if="currentImage" class="vam-cur" :src="imgSrc(currentImage)" alt="" />
          <div v-else class="vam-cur vam-cur--ph">🚗</div>
          <div class="vam-prev-main">
            <div class="vam-prev-name">{{ current ? current.name : "未选择载具" }}</div>
            <div class="vam-prev-tip">{{ hasBind ? "已使用自定义实体形象" : "当前为默认实体形象" }}</div>
            <div v-if="actionLabel" class="vam-prev-busy">{{ actionLabel }}</div>
          </div>
        </div>

        <div class="vam-tabs">
          <button class="vam-tab" :class="{ 'vam-tab--on': tab === 'preset' }" @click="tab = 'preset'">预选形象</button>
          <button class="vam-tab" :class="{ 'vam-tab--on': tab === 'ai' }" @click="tab = 'ai'">AI 生成</button>
          <button class="vam-tab" :class="{ 'vam-tab--on': tab === 'mine' }" @click="tab = 'mine'">
            我的生成 ({{ gallery.length }})
          </button>
        </div>

        <div class="vam-body">
          <!-- ① 预选形象：载具预设图 4 张 -->
          <div v-if="tab === 'preset'" class="vam-grid">
            <button
              v-for="p in PRESETS"
              :key="p.id"
              class="vam-cell"
              :class="{ 'vam-cell--on': currentImage === p.path }"
              :title="p.name + '（点击使用）'"
              :disabled="actionBusy"
              @click="emit('bind-preset', targetId, p.path)"
            >
              <img :src="imgSrc(p.path)" alt="" />
            </button>
          </div>

          <!-- ② AI 生成 -->
          <div v-else-if="tab === 'ai'" class="vam-ai">
            <textarea
              v-model="prompt"
              class="vam-ta"
              rows="3"
              maxlength="300"
              placeholder="末世废土风格载具实体形象，2.5D 俯视角像素风"
            ></textarea>
            <div class="vam-refs-head">参考图（最多 {{ MAX_REFS }} 张：可点预设形象、用当前载具形象、或上传）</div>
            <div class="vam-grid vam-grid--refs">
              <button
                v-for="p in PRESETS"
                :key="'r' + p.id"
                class="vam-cell vam-cell--ref"
                :class="{ 'vam-cell--on': isRefOn('preset:' + p.id) }"
                :title="'作为参考：' + p.name"
                @click="togglePresetRef(p)"
              >
                <img :src="imgSrc(p.path)" alt="" />
              </button>
            </div>
            <div v-if="extraRefs.length" class="vam-ups">
              <div v-for="r in extraRefs" :key="r.key" class="vam-up">
                <img :src="r.kind === 'upload' ? r.url : imgSrc(r.url)" alt="" />
                <button class="vam-up__x" title="移除" @click="removeRef(r.key)">×</button>
              </div>
            </div>
            <div class="vam-ai-ops">
              <!-- ★ 2026-12-12 用户要求：可把「当前载具形象」作为参考图之一 -->
              <button
                class="vam-btn vam-btn--ghost"
                :disabled="!hasCurrentImage || (!currentRefOn && refs.length >= MAX_REFS)"
                title="把这辆车现在的形象作为外观参考发给图片模型"
                @click="toggleCurrentRef"
              >{{ currentRefOn ? "取消当前形象参考" : "用当前形象作参考" }}</button>
              <button class="vam-btn vam-btn--ghost" :disabled="refs.length >= MAX_REFS" @click="pickFile">上传参考图</button>
              <span class="vam-count">{{ refs.length }}/{{ MAX_REFS }}</span>
              <!-- ★ 抠图方式下拉（默认后端抠图，可切纯色键） -->
              <select
                class="vam-modesel"
                :value="mattingMode"
                :disabled="genBusy || preparing"
                :title="MATTING_MODES.find((m) => m.v === mattingMode)?.tip || ''"
                @change="mattingMode = ($event.target as HTMLSelectElement).value as 'backend' | 'chroma'"
              >
                <option v-for="m in MATTING_MODES" :key="m.v" :value="m.v">{{ m.label }}</option>
              </select>
              <button
                class="vam-btn vam-btn--go"
                :disabled="genBusy || preparing || !prompt.trim()"
                @click="onGenerate(false)"
              >
                {{ genBusy ? "生成中…" : (preparing ? "准备参考图…" : "AI 生成") }}
              </button>
              <button
                class="vam-btn vam-btn--ghost"
                :disabled="genBusy || preparing || !prompt.trim()"
                title="不调用图片模型，按提示词本地程序化画一张（免费、秒出、效果简单）"
                @click="onGenerate(true)"
              >程序生成</button>
            </div>
            <div v-if="genBusy" class="vam-tip">图片模型推理通常需要 30~90 秒，请勿关闭面板…</div>
            <div v-else-if="gen && gen.status === 'error'" class="vam-tip vam-tip--err">
              上次生成失败：{{ gen.message || "未知错误" }}
            </div>
            <div v-else class="vam-tip vam-tip--dim">
              参考图会作为「载具外观参考」发给图片模型；只用文字也能生成。重铸每次 20 金，失败自动退还。
            </div>
            <input ref="fileInput" class="vam-file" type="file" accept="image/*" multiple @change="onFiles" />
            <input ref="uploadFileInput" class="vam-file" type="file" accept="image/*" @change="onUploadFile" />
          </div>

          <!-- ③ 我的生成（载具来源 source=veh_ai） -->
          <div v-else class="vam-mine">
            <div v-if="!gallery.length" class="vam-empty">还没有生成过载具形象。切到「AI 生成」试试。</div>
            <div v-else class="vam-grid">
              <div v-for="g in gallery" :key="g.id" class="vam-gitem">
                <img :src="imgSrc(g.image)" alt="" />
                <div class="vam-gitem__ops">
                  <button
                    class="vam-btn vam-btn--mini"
                    :disabled="actionBusy"
                    @click="emit('bind-gallery', targetId, g.id, g.image, { prompt: g.prompt, createdAt: g.createdAt })"
                  >{{ busyAction === "veh_sprite_bind" ? "更换中…" : "选用" }}</button>
                  <button
                    class="vam-btn vam-btn--mini"
                    :disabled="actionBusy"
                    title="面部左右翻转（AI 生成有时面向右边）"
                    @click="onFlip(g)"
                  >{{ busyAction === "veh_sprite_flip" ? "翻转中…" : "反向" }}</button>
                  <button
                    class="vam-btn vam-btn--mini vam-btn--del"
                    :disabled="actionBusy"
                    @click="emit('delete', g.id)"
                  >{{ busyAction === "veh_sprite_gallery_del" ? "删除中…" : "删除" }}</button>
                </div>
                <div class="vam-gitem__p" :title="g.prompt">
                  <span v-if="g.matting && g.matting !== 'skipped'" class="vam-gitem__m" :title="'背景已透明化（' + g.matting + '）'">透明底</span>
                  {{ g.prompt }}
                </div>
              </div>
            </div>
            <div v-if="gallery.length" class="vam-mine-foot">
              <button class="vam-btn vam-btn--del" :disabled="actionBusy" @click="emit('clear')">
                {{ busyAction === "veh_sprite_gallery_clear" ? "清空中…" : "清空全部" }}
              </button>
            </div>
          </div>
        </div>

        <div class="vam-foot">形象只影响外观，不改载具属性；绑定会随存档持久化（刷新不丢）。</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.vam-mask {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(6, 10, 16, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.vam {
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
.vam-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  background: rgba(255, 255, 255, 0.06);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.vam-title { font-weight: 700; }
.vam-sel {
  margin-left: auto;
  max-width: 190px;
  background: #1d2733;
  color: #e8eef5;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  padding: 3px 6px;
  font-size: 12px;
}
.vam-x {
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
.vam-preview {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.vam-cur {
  width: 76px;
  height: 76px;
  border-radius: 8px;
  object-fit: contain;
  background: #1d2733;
  border: 1px solid rgba(255, 255, 255, 0.14);
  image-rendering: pixelated;
}
.vam-cur--ph { display: flex; align-items: center; justify-content: center; color: #6f7d8d; font-size: 22px; }
.vam-prev-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.vam-prev-name { font-weight: 700; }
.vam-prev-tip { font-size: 11px; color: #93a2b3; }
.vam-prev-busy { font-size: 11px; color: var(--cd-gold-hi); }
.vam-tabs {
  display: flex;
  gap: 4px;
  padding: 7px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.vam-tab {
  flex: 1 1 0;
  padding: 5px 4px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #cfd8e3;
  font-size: 12px;
  cursor: pointer;
}
.vam-tab--on { background: #2f6fd0; border-color: #5a9bff; color: #fff; }
.vam-body { flex: 1 1 auto; overflow: auto; padding: 10px; }
.vam-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
  gap: 6px;
}
.vam-grid--refs { grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); max-height: 132px; overflow: auto; }
.vam-cell {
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
.vam-cell img { width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; }
.vam-cell--on { border-color: #5a9bff; background: rgba(90, 155, 255, 0.2); box-shadow: 0 0 0 1px #5a9bff inset; }
.vam-cell--ref.vam-cell--on { border-color: var(--cd-gold-hi); box-shadow: 0 0 0 1px var(--cd-gold-hi) inset; }
.vam-ai { display: flex; flex-direction: column; gap: 7px; }
.vam-ta {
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
.vam-ta:focus { outline: none; border-color: #5a9bff; }
.vam-refs-head { font-size: 11px; color: #93a2b3; }
.vam-ups { display: flex; gap: 6px; flex-wrap: wrap; }
.vam-up { position: relative; width: 52px; height: 52px; }
.vam-up img { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.18); }
.vam-up__x {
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
.vam-ai-ops { display: flex; align-items: center; gap: 8px; }
.vam-modesel {
  background: #1d2733;
  color: #e8eef5;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  padding: 3px 5px;
  font-size: 11px;
  cursor: pointer;
}
.vam-modesel:disabled { opacity: 0.55; cursor: not-allowed; }
.vam-count { font-size: 11px; color: #93a2b3; margin-right: auto; }
.vam-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #5a9bff;
  background: #2f6fd0;
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.vam-btn:disabled { border-color: #3d4650; background: #333c46; color: #7d8896; cursor: not-allowed; }
.vam-btn--ghost { border-color: rgba(255, 255, 255, 0.25); background: rgba(255, 255, 255, 0.06); color: #cfd8e3; }
.vam-btn--go { min-width: 96px; }
.vam-btn--mini { padding: 2px 6px; font-size: 11px; }
.vam-btn--upload { padding: 2px 8px; font-size: 11px; border-color: #5a9bff; background: rgba(90, 155, 255, 0.15); color: #cfe2ff; }
.vam-btn--del { border-color: #a4443f; background: #7d2f2b; }
.vam-tip { font-size: 11px; color: #9fd0ff; }
.vam-tip--err { color: #ff9c9c; }
.vam-tip--dim { color: #93a2b3; }
.vam-file { display: none; }
.vam-empty { color: #93a2b3; font-size: 12px; padding: 18px 4px; text-align: center; }
.vam-gitem {
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 7px;
  padding: 4px;
  background: rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.vam-gitem > img {
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
  border-radius: 5px;
  background: #0f151d;
}
.vam-gitem__ops { display: flex; gap: 3px; }
.vam-gitem__ops .vam-btn { flex: 1 1 0; padding: 2px 2px; font-size: 10px; }
.vam-gitem__p {
  font-size: 10px;
  color: #8c9aab;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vam-gitem__m {
  display: inline-block;
  margin-right: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(63, 176, 122, 0.22);
  border: 1px solid rgba(63, 176, 122, 0.45);
  color: #8fe0b8;
  font-size: 9px;
}
.vam-mine-foot { margin-top: 8px; display: flex; justify-content: flex-end; }
.vam-foot {
  padding: 6px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: #93a2b3;
  font-size: 11px;
}
</style>
