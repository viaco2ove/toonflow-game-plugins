<script setup lang="ts">
/** ★ 系统面板-路段页：当前路段信息（详细叙述/氛围/天气/时间/重要提示/上一路段）+ 岔路状态 + 数据库存档列表（末世车队） */
import { computed, ref, watch } from "vue";

const props = defineProps<{
  /** 背景图状态：{key,status,hasImage,fallback} */
  info?: { key: string | null; status: string; hasImage: boolean; fallback: boolean } | null;
  /** 背景图预览 dataURL（当前路段生图；无则不显示缩略图） */
  bgPreview?: string | null;
  /** 当前路段 meta（SegmentSpec：type/weather/time/risk/encounter/narration/enemies/chests） */
  meta?: any;
  /** ★ 路段信息 agent 结果（详细叙述 + 氛围/天气/时间/重要提示 + 岔路文案） */
  roadInfo?: { narration: string; mood?: string; weather?: string; time?: string; hints?: string; forks: Array<{ branch: string; name: string; desc: string }> } | null;
  /** 分叉选项（state.fork，name/title） */
  forkOptions?: any[];
  /** 岔路预生成状态（与 forkOptions 索引对齐：pending/ready/failed） */
  forkStatuses?: string[];
  /** 路段关卡名 */
  levelName?: string;
  /** 上一个路段摘要（window 里有 meta 才传；无则 null） */
  prevSeg?: { seg: number; type?: string; weather?: string; time?: string } | null;
  /** ★ 数据库存档列表（最多 N 段；展开时由父层加载） */
  segList?: any[];
  /** 列表加载中 */
  segListLoading?: boolean;
  /** ★ 缓存路段量（1~30，默认 10） */
  cacheMax?: number;
}>();

const emit = defineEmits<{
  (e: "regen"): void;
  (e: "regen-map"): void;
  (e: "load-list"): void;
  (e: "regen-fork", i: number): void;
  (e: "set-cache-max", n: number): void;
}>();

const statusText = computed(() => {
  const st = props.info?.status || "none";
  if (props.info?.hasImage) return "✓ 已生成";
  if (st === "pending") return "⏳ 生成中…";
  if (st === "failed") return "✗ 生成失败（当前用兜底图）";
  return "— 未生成（当前用兜底图）";
});

const statusColor = computed(() => {
  if (props.info?.hasImage) return "#7ed07e";
  if (props.info?.status === "pending") return "#ffd76a";
  return "#ff9a7a";
});

const riskText = computed(() => {
  const r = String(props.meta?.risk || "");
  return r === "danger" ? "☠ 高危" : r === "safe" ? "🛡 安全区" : r || "—";
});

const encounterText = computed(() => {
  const e = String(props.meta?.encounter || "normal");
  return ({ fork: "🔀 分叉路", shop: "🏪 商队", npc: "👤 幸存者", normal: "普通路段" } as Record<string, string>)[e] || e;
});

/** 物资含量：按宝箱数量分档 */
const lootText = computed(() => {
  const n = Array.isArray(props.meta?.chests) ? props.meta.chests.length : 0;
  return n >= 3 ? `丰富（${n} 处物资）` : n >= 1 ? `普通（${n} 处物资）` : "贫瘠（无物资点）";
});

const enemiesText = computed(() => {
  const list = Array.isArray(props.meta?.enemies) ? props.meta.enemies : [];
  if (!list.length) return "无";
  return list.map((e: any) => `${e?.name || "野怪"}${e?.count ? `×${e.count}` : ""}${e?.lv ? `(Lv.${e.lv})` : ""}`).join("、");
});

// ★ 修正2：agent 字段优先，缺则回落 meta 确定性字段
const moodText = computed(() => String(props.roadInfo?.mood || "") || "—");
const weatherText = computed(() => String(props.roadInfo?.weather || "") || String(props.meta?.weather || "") || "—");
const timeText2 = computed(() => String(props.roadInfo?.time || "") || String(props.meta?.time || "") || "—");
const hintsText = computed(() => String(props.roadInfo?.hints || "") || "—");
const descText = computed(() => String(props.roadInfo?.narration || "") || String(props.meta?.narration || "") || "—");
const prevText = computed(() => {
  const p = props.prevSeg;
  if (!p) return "—（尚无）";
  return `#${p.seg} · ${String(p.type || "—")}｜${String(p.weather || "—")}·${String(p.time || "—")}`;
});

/** 岔路行：名字与地图传送门同源（宿主骨架 label 优先——修「岔路卡叫岔路1、传送门叫河底隧道」的不一致），
 *  agent 润色只用于 desc（去向描述）；无骨架 label 的旧宿主回退 agent name。 */
const forkRows = computed(() => (Array.isArray(props.forkOptions) ? props.forkOptions : []).slice(0, 3).map((f: any, i: number) => ({
  name: String(f?.label || f?.name || f?.title || props.roadInfo?.forks?.[i]?.name || `岔路 ${i + 1}`),
  desc: String(props.roadInfo?.forks?.[i]?.desc || f?.desc || ""),
  status: String(props.forkStatuses?.[i] || "pending"),
})));
function forkStatusBadge(s: string): string { return s === "ready" ? "✓ 已就绪" : s === "failed" ? "✗ 生成失败" : "⏳ 生成中"; }
function forkStatusColor(s: string): string { return s === "ready" ? "#7ed07e" : s === "failed" ? "#ff9a7a" : "#ffd76a"; }

/** 存档列表展开态；每次展开通知父层拉最新索引 */
const showList = ref(false);
function toggleList(): void {
  showList.value = !showList.value;
  if (showList.value) emit("load-list");
}

/** 当前段存档 key（"convoySeg3#2" → "3#2"，与索引 key 同口径） */
const currentKey = computed(() => String(props.levelName || "").replace(/^convoySeg/, ""));

const SOURCE_TEXT: Record<string, string> = {
  sample: "🎨 样例图",
  default: "🧱 默认设计单",
  "default+B": "🧱 设计单·插画",
  ai: "🤖 AI 生成",
  "ai+B": "🤖 AI·插画",
  proto: "🖼 AI 原型切图",
};
function sourceText(s: string): string { return SOURCE_TEXT[s] || s || "—"; }
function savedTimeText(t: number): string {
  if (!t) return "—";
  const d = new Date(t);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
function riskBadge(r: string): string { return r === "danger" ? "☠" : r === "safe" ? "🛡" : "·"; }

/** ★ 缓存路段量（1~30，默认 10）：本地编辑态随 prop 同步，±1 步进或直接输入即时生效 */
const cacheEdit = ref(Math.round(Number(props.cacheMax) || 10));
watch(() => props.cacheMax, (v) => { cacheEdit.value = Math.max(1, Math.min(30, Math.round(Number(v) || 10))); });
function stepCache(d: number): void {
  const v = Math.max(1, Math.min(30, cacheEdit.value + d));
  cacheEdit.value = v;
  emit("set-cache-max", v);
}
function onCacheInput(e: Event): void {
  const el = e.target as HTMLInputElement;
  const v = Math.max(1, Math.min(30, Math.round(Number(el.value) || 10)));
  cacheEdit.value = v;
  el.value = String(v);
  emit("set-cache-max", v);
}
</script>

<template>
  <div class="segp">
    <div class="segp__card">
      <div class="segp__row">
        <span class="segp__k">当前路段</span>
        <span class="segp__v">{{ levelName || "—" }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">背景图</span>
        <span class="segp__v" :style="{ color: statusColor }">{{ statusText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">使用兜底图</span>
        <span class="segp__v">{{ info?.fallback ? "是（程序化/预置天空）" : "否（AI 生成图）" }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">图库 Key</span>
        <span class="segp__v">{{ info?.key || "—" }}</span>
      </div>
      <div class="segp__btns">
        <button class="segp__regen" @click="emit('regen')">🔄 重新生成背景图</button>
        <button class="segp__regen" @click="emit('regen-map')">🗺 重新生成路段地图</button>
        <button class="segp__regen" :class="{ 'segp__regen--on': showList }" @click="toggleList">📜 路段列表</button>
      </div>
      <div class="segp__row">
        <span class="segp__k">缓存路段量</span>
        <span class="segp__cachectl">
          <button class="segp__step" title="减少" @click="stepCache(-1)">−</button>
          <input class="segp__cachen" type="number" min="1" max="30" :value="cacheEdit" @change="onCacheInput" />
          <button class="segp__step" title="增加" @click="stepCache(1)">＋</button>
          <span class="segp__cachetip">段（1~30，超出自动删最旧）</span>
        </span>
      </div>
      <div v-if="bgPreview" class="segp__preview">
        <img :src="bgPreview" alt="背景图预览" />
        <span class="segp__preview__tag">生成图预览（顶部 42% 为实际使用区域）</span>
      </div>
    </div>

    <div v-if="showList" class="segp__card">
      <div class="segp__k">数据库存档（最多 {{ cacheEdit }} 段，超出自动删最旧）</div>
      <div v-if="segListLoading && !segList?.length" class="segp__fork">读取中…</div>
      <div v-else-if="!segList?.length" class="segp__fork">暂无存档（生成过的路段会自动入库）</div>
      <template v-else>
        <div v-for="e in segList" :key="e.key" class="segp__segrow" :class="{ 'segp__segrow--cur': e.key === currentKey }">
          <span class="segp__segrow__key">#{{ e.seg }}{{ e.variant ? `·${e.variant}` : "" }}</span>
          <span class="segp__segrow__type">{{ e.type || "—" }}｜{{ e.weather || "—" }}·{{ e.time || "—" }} {{ riskBadge(e.risk) }}</span>
          <span class="segp__segrow__src">{{ sourceText(e.source) }}</span>
          <span class="segp__segrow__time">{{ savedTimeText(e.savedAt) }}</span>
          <span v-if="e.key === currentKey" class="segp__segrow__cur">当前</span>
        </div>
      </template>
    </div>

    <div class="segp__card">
      <div class="segp__row">
        <span class="segp__k">场景类型</span>
        <span class="segp__v">{{ meta?.type || "—" }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">氛围</span>
        <span class="segp__v">{{ moodText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">天气</span>
        <span class="segp__v">{{ weatherText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">时间</span>
        <span class="segp__v">{{ timeText2 }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">危险度</span>
        <span class="segp__v">{{ riskText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">遭遇</span>
        <span class="segp__v">{{ encounterText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">物资含量</span>
        <span class="segp__v">{{ lootText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">敌人</span>
        <span class="segp__v">{{ enemiesText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">重要提示</span>
        <span class="segp__v" :style="{ color: hintsText === '—' ? undefined : '#ffd76a' }">{{ hintsText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">上一个路段</span>
        <span class="segp__v">{{ prevText }}</span>
      </div>
      <div class="segp__row">
        <span class="segp__k">描述</span>
        <span class="segp__v segp__v--block">{{ descText }}</span>
      </div>
    </div>

    <div v-if="forkRows.length" class="segp__card">
      <div class="segp__k">前方岔路</div>
      <div v-for="(f, i) in forkRows" :key="i" class="segp__forkrow">
        <div class="segp__forkrow__main">
          <span class="segp__forkrow__name">{{ f.name }}</span>
          <span class="segp__forkrow__st" :style="{ color: forkStatusColor(f.status) }">{{ forkStatusBadge(f.status) }}</span>
          <!-- ★ 所有行恒显重新生成（2026-12-06 用户要求：无论是否就绪都可手动重生成该岔路） -->
          <button class="segp__regen segp__regen--sm" @click="emit('regen-fork', i)">🔄 重新生成</button>
        </div>
        <div v-if="f.desc" class="segp__forkrow__desc">{{ f.desc }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.segp { display: flex; flex-direction: column; gap: 8px; }
.segp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.segp__row { display: flex; gap: 8px; line-height: 1.5; }
.segp__k { flex: 0 0 76px; color: #93a2b3; font-size: 12px; }
.segp__v { color: #e8eef5; font-size: 12px; word-break: break-all; }
.segp__v--block { white-space: pre-line; line-height: 1.7; }
.segp__btns { display: flex; gap: 6px; flex-wrap: wrap; }
.segp__regen { align-self: flex-start; padding: 5px 12px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
.segp__regen:hover { background: rgba(47,111,208,0.45); }
.segp__regen--on { background: rgba(47,111,208,0.55); }
.segp__regen--sm { padding: 1px 8px; font-size: 11px; }
.segp__cachectl { display: inline-flex; align-items: center; gap: 6px; }
.segp__step { width: 20px; height: 20px; line-height: 1; border-radius: 5px; border: 1px solid rgba(255,255,255,0.2); background: rgba(255,255,255,0.06); color: #e8eef5; font-size: 13px; cursor: pointer; }
.segp__step:hover { background: rgba(255,255,255,0.14); }
.segp__cachen { width: 44px; padding: 2px 4px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.2); background: rgba(0,0,0,0.3); color: #ffd76a; font-size: 12px; text-align: center; }
.segp__cachetip { color: #93a2b3; font-size: 11px; }
.segp__preview { position: relative; border-radius: 6px; overflow: hidden; border: 1px solid rgba(255,255,255,0.15); }
.segp__preview img { display: block; width: 100%; max-height: 120px; object-fit: cover; }
.segp__preview__tag { position: absolute; left: 0; right: 0; bottom: 0; font-size: 10px; color: #dfe8f2; background: rgba(0,0,0,0.55); padding: 2px 6px; }
.segp__segrow { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #e8eef5; padding: 3px 4px; border-radius: 4px; line-height: 1.5; }
.segp__segrow:nth-child(odd) { background: rgba(255,255,255,0.03); }
.segp__segrow--cur { outline: 1px solid rgba(122,180,255,0.45); }
.segp__segrow__key { flex: 0 0 34px; color: #ffd76a; }
.segp__segrow__type { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.segp__segrow__src { flex: 0 0 auto; color: #9fc4ff; }
.segp__segrow__time { flex: 0 0 auto; color: #93a2b3; }
.segp__segrow__cur { flex: 0 0 auto; color: #7ed07e; font-size: 10px; border: 1px solid rgba(126,208,126,0.5); border-radius: 4px; padding: 0 4px; }
.segp__fork { color: #e8eef5; font-size: 12px; padding-left: 10px; line-height: 1.6; }
.segp__forkrow { display: flex; flex-direction: column; gap: 2px; padding: 4px 6px; border-radius: 5px; background: rgba(255,255,255,0.03); }
.segp__forkrow__main { display: flex; align-items: center; gap: 8px; }
.segp__forkrow__name { color: #e8eef5; font-size: 12px; font-weight: 600; }
.segp__forkrow__st { font-size: 11px; }
.segp__forkrow__desc { color: #a9b8c8; font-size: 11px; line-height: 1.5; padding-left: 2px; }
</style>
