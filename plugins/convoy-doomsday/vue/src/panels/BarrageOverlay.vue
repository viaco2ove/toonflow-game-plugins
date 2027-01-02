<script setup lang="ts">
/**
 * ★ 进段弹幕浮层（2026-12-08 bilibili 化改版）：
 *   - 横幅弹幕从屏幕右侧匀速飘到左侧（视频弹幕经典效果），四条轨道错开不叠影；
 *   - 弹幕条 = 圆形头像 + 内容（头像缺省回退首字徽标），整条入场（不再打字机）；
 *   - 发言者依次发言的节奏由 barrageStore 保证（逐人回包、条间 ≥3s），语音朗读保留。
 */
import { computed } from "vue";
import { barrageQueue } from "../convoy/barrageStore";

const props = defineProps<{ avatarMap?: Record<string, string> }>();

const items = computed(() => barrageQueue.items.slice(-6));   // 同屏最多 6 条（四轨道轮转）

/** 弹幕条顶边（四轨道，从游戏 HUD（Lv/HP 条 0~74px）下方向下排；两行弹幕后间距 38→56px） */
function laneTop(lane: number): string {
  return 92 + (lane % 4) * 56 + "px";
}
/** 头像 URL：按 roleId 查头像表（barrageStore 入队时带 roleId）；无则回退空串 → 首字徽标 */
function avatarOf(it: { roleId?: string; name: string }): string {
  const map = props.avatarMap || {};
  if (it.roleId && map[it.roleId]) return map[it.roleId];
  // 兜底：按名字键再试一次（部分头像表以名字为键）
  for (const k of Object.keys(map)) {
    if (k && (it.name === k || it.name.includes(k) || k.includes(it.name))) return map[k] || "";
  }
  return "";
}
function initialOf(name: string): string {
  return (name || "?").trim().slice(0, 1);
}
</script>

<template>
  <div v-if="items.length" class="barrage">
    <div
      v-for="it in items"
      :key="it.id"
      class="barrage__item"
      :style="{ top: laneTop(it.lane), animationDuration: it.dur + 's' }"
    >
      <img v-if="avatarOf(it)" class="barrage__avatar" :src="avatarOf(it)" alt="" />
      <span v-else class="barrage__avatar barrage__avatar--badge">{{ initialOf(it.name) }}</span>
      <span class="barrage__text">{{ it.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.barrage { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 40; }
.barrage__item {
  position: absolute;
  left: 100%;
  display: inline-flex;
  align-items: flex-start;
  gap: 7px;
  padding: 4px 14px 4px 6px;
  border-radius: 999px;
  background: rgba(8, 10, 14, 0.66);
  border: 1px solid rgba(184,146,95,0.2);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
  white-space: normal;               /* ★ 一行→多行：长文案气泡内换行 */
  /* ★ 关键：left:100% 下 shrink-to-fit 可用空间=0，宽度会塌成 min-content（一字一行），
     必须显式 width:max-content 让宽度按内容算，再由 max-width/max-height 封顶（容器=游戏舞台） */
  width: max-content;
  max-width: 80%;
  max-height: 50%;
  overflow: hidden;
  will-change: transform;
  animation-name: barrage-roll;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}
@keyframes barrage-roll {
  /* 从右边缘外整条飘到左边缘外（含自身宽度的完整越屏） */
  from { transform: translateX(0); }
  to { transform: translateX(calc(-100vw - 100%)); }
}
.barrage__avatar {
  width: 26px; height: 26px; border-radius: 50%;
  object-fit: cover; flex: 0 0 auto;
  border: 1px solid rgba(184,146,95,0.32);
  background: var(--cd-inset);
  margin-top: 2px;
}
.barrage__avatar--badge {
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--cd-gold-hi); font-size: 13px; font-weight: 800;
}
.barrage__text {
  color: #eef3f9; font-size: 13px; line-height: 1.4; text-shadow: 0 1px 2px rgba(0,0,0,0.8);
  /* 多行不再 clamp 行数，超长由 .barrage__item 的 max-width 80% / max-height 50% 兜底截断 */
}
</style>
