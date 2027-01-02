<script setup lang="ts">
/**
 * DungeonResultModal.vue —— 诡异副本的「结算面板」（2026-12-15）
 * ============================================================
 * 离开诡异副本时弹出：评级大字 + 结局文案 + 奖励清单 + 统计 + 「差一步」。
 *
 * ★ 评级配色（诡异副本.增强.v2.详细.md §5.4）：
 *   SSS/SS 金 · S 蓝 · A 橙 · B/C 灰 · D 红
 */
import { computed } from "vue";
import { WEIRD_RANK_COLOR } from "../convoy/dungeonTypes";

const props = defineProps<{
  /** 结算数据（宿主 state.dungeonResult） */
  result?: {
    rank?: string;
    label?: string;
    text?: string;
    reward?: Array<{ name: string; count: number }>;
    stats?: { truths?: number; choice?: string; bossKilled?: boolean; survivedSec?: number; interacts?: number };
    gap?: string;
  } | null;
  /** 副本名 */
  title?: string;
  /** 真相碎片总数（进度分母） */
  truthsTotal?: number;
}>();

const emit = defineEmits<{ (e: "close"): void }>();

const rank = computed(() => String(props.result?.rank || "D").toUpperCase());
const color = computed(() => WEIRD_RANK_COLOR[rank.value] || "#b7c3cf");
const reward = computed(() => (Array.isArray(props.result?.reward) ? props.result!.reward! : []));
const stats = computed(() => props.result?.stats || {});
</script>

<template>
  <div v-if="result" class="drm" @click.self="emit('close')">
    <div class="drm__box" :style="{ borderColor: color }">
      <div class="drm__rank" :style="{ color }">{{ rank }}</div>
      <div class="drm__label">{{ result.label || "" }}</div>
      <div class="drm__text">{{ result.text || "" }}</div>

      <div class="drm__reward" v-if="reward.length">
        <span class="drm__k">奖励</span>
        <span v-for="(r, i) in reward" :key="i" class="drm__item">{{ r.name }}×{{ r.count }}</span>
      </div>
      <div class="drm__reward" v-else>
        <span class="drm__k">奖励</span>
        <span class="drm__item drm__item--none">无</span>
      </div>

      <div class="drm__stats">
        <span>真相 {{ stats.truths || 0 }}/{{ truthsTotal || stats.truths || 0 }}</span>
        <span>存活 {{ stats.survivedSec || 0 }} 秒</span>
        <span>探查 {{ stats.interacts || 0 }} 次</span>
        <span v-if="stats.bossKilled">击杀了它</span>
        <span v-else>没动它</span>
      </div>

      <div v-if="result.gap" class="drm__gap">{{ result.gap }}</div>

      <button class="drm__btn" @click="emit('close')">确定</button>
    </div>
  </div>
</template>

<style scoped>
.drm {
  position: fixed;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 6, 10, 0.62);
  /* ★ 独立浮层（已移出系统面板）：z-index 必须高于 HUD/系统面板(9997~10002)，
     否则结算面板会被 HUD 盖住 → 玩家看不到评级。 */
  z-index: 10005;
}
.drm__box {
  width: 420px;
  max-width: 92vw;
  padding: 22px 24px 18px;
  border-radius: 12px;
  border: 2px solid #b7c3cf;
  background: rgba(14, 16, 22, 0.97);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.6);
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.drm__rank { font-size: 52px; font-weight: 800; line-height: 1; letter-spacing: 2px; }
.drm__label { font-size: 14px; color: #cfd8e3; font-weight: 600; }
.drm__text { font-size: 13px; color: #9fb0c0; line-height: 1.7; }
.drm__reward { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; align-items: center; font-size: 12px; }
.drm__k { color: #7d8b99; }
.drm__item { color: var(--cd-gold-hi); background: rgba(184,146,95,0.1); border-radius: 4px; padding: 2px 7px; }
.drm__item--none { color: #7d8b99; background: rgba(255, 255, 255, 0.05); }
.drm__stats { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; font-size: 11px; color: #8fa3b5; }
.drm__gap { font-size: 11px; color: #ffb3b3; }
.drm__btn {
  margin-top: 6px;
  font-size: 13px;
  padding: 6px 26px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.08);
  color: #e8eef5;
  cursor: pointer;
}
.drm__btn:hover { background: rgba(255, 255, 255, 0.16); }
</style>
