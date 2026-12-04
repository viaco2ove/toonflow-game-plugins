<script setup lang="ts">
/** ★ 系统面板-路段页：当前路段背景图状态 + 路段参数（末世车队） */
import { computed } from "vue";

const props = defineProps<{
  /** 背景图状态：{key,status,hasImage,fallback} */
  info?: { key: string | null; status: string; hasImage: boolean; fallback: boolean } | null;
  /** 背景图预览 dataURL（当前路段生图；无则不显示缩略图） */
  bgPreview?: string | null;
  /** 当前路段 meta（SegmentSpec：type/weather/time/risk/encounter/narration/enemies/chests） */
  meta?: any;
  /** 分叉选项（state.fork，name/title） */
  forkOptions?: any[];
  /** 路段关卡名 */
  levelName?: string;
}>();

const emit = defineEmits<{ (e: "regen"): void }>();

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

const forkList = computed(() => (Array.isArray(props.forkOptions) ? props.forkOptions : []).slice(0, 3).map((f: any, i: number) => `岔路 ${i + 1}：${f?.name || f?.title || "未知"}`));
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
      <button class="segp__regen" @click="emit('regen')">🔄 重新生成背景图</button>
      <div v-if="bgPreview" class="segp__preview">
        <img :src="bgPreview" alt="背景图预览" />
        <span class="segp__preview__tag">生成图预览（顶部 42% 为实际使用区域）</span>
      </div>
    </div>

    <div class="segp__card">
      <div class="segp__row">
        <span class="segp__k">场景类型</span>
        <span class="segp__v">{{ meta?.type || "—" }} ｜ {{ meta?.weather || "—" }} · {{ meta?.time || "—" }}</span>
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
        <span class="segp__k">描述</span>
        <span class="segp__v">{{ meta?.narration || "—" }}</span>
      </div>
    </div>

    <div v-if="forkList.length" class="segp__card">
      <div class="segp__k">前方岔路</div>
      <div v-for="f in forkList" :key="f" class="segp__fork">{{ f }}</div>
    </div>
  </div>
</template>

<style scoped>
.segp { display: flex; flex-direction: column; gap: 8px; }
.segp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.segp__row { display: flex; gap: 8px; line-height: 1.5; }
.segp__k { flex: 0 0 76px; color: #93a2b3; font-size: 12px; }
.segp__v { color: #e8eef5; font-size: 12px; word-break: break-all; }
.segp__regen { align-self: flex-start; padding: 5px 12px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 12px; cursor: pointer; }
.segp__regen:hover { background: rgba(47,111,208,0.45); }
.segp__preview { position: relative; border-radius: 6px; overflow: hidden; border: 1px solid rgba(255,255,255,0.15); }
.segp__preview img { display: block; width: 100%; max-height: 120px; object-fit: cover; }
.segp__preview__tag { position: absolute; left: 0; right: 0; bottom: 0; font-size: 10px; color: #dfe8f2; background: rgba(0,0,0,0.55); padding: 2px 6px; }
.segp__fork { color: #e8eef5; font-size: 12px; padding-left: 10px; line-height: 1.6; }
</style>
