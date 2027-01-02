<script setup lang="ts">
import { computed } from "vue";
import PanelShell from "./PanelShell.vue";
import type { MeView, Player } from "../types";
import { portraitOf } from "../types";

const props = defineProps<{ open: boolean; me: MeView | null; busy: boolean; art?: number; player?: Player | null }>();
const emit = defineEmits<{ (e: "ack"): void }>();

/** 宿主角色里的 roleType 可能是英文原始 id（如 player），别把这种 id 摆到台面上 */
const jobLabel = computed(() => {
  const j = String(props.me?.job || "").trim();
  if (!j) return "";
  if (!/[\u4e00-\u9fa5]/.test(j)) return "";
  return j;
});

const ROLE_DESC: Record<string, string> = {
  villager: "白天靠推理，晚上什么都不做。你的价值在于把票投对。",
  werewolf: "夜里和同伴商量刀谁，白天装作什么都不知道。",
  white_wolf_king: "狼队的一员。白天可以自爆带人走，一次性。",
  seer: "每夜验一个人是好人还是狼人。你的验人链条就是全场最硬的信息。",
  witch: "有一瓶解药一瓶毒药，各一次。解药不能救自己。",
  hunter: "出局时可以开枪带走一个人，除非被毒。",
  guard: "每夜守一个人，不能连守同一个。",
  idiot: "被投出去会翻牌，免疫一次放逐，但之后失去投票权。",
};
</script>

<template>
  <PanelShell :open="open" kicker="入夜之前 · 只有你知道" title="你的身份">
    <div v-if="props.me" style="display: flex; gap: 16px; align-items: center; justify-content: center; flex-wrap: wrap">
      <div class="rv" style="width: clamp(96px, 12vw, 132px)">
        <img :src="portraitOf(props.player || ({ art: props.art || 1 } as Player))" alt="" style="aspect-ratio: 3/4" />
        <div class="cap">{{ props.me.name }}</div>
      </div>
      <div style="max-width: 420px; text-align: left">
        <div class="win" style="text-align: left; letter-spacing: 0.16em">{{ props.me.roleLabel }}</div>
        <p class="lead" style="text-align: left; margin-top: 8px">
          {{ ROLE_DESC[props.me.role] || "按你的身份行动。" }}
        </p>
        <p class="hint" style="text-align: left">
          阵营：{{ props.me.align === "wolf" ? "狼人" : "好人" }}
          <template v-if="jobLabel">· 身份标签：{{ jobLabel }}</template>
        </p>
      </div>
    </div>

    <template #foot>
      <button class="btn gold" :disabled="props.busy" @click="emit('ack')">记住了，把牌合上</button>
    </template>
  </PanelShell>
</template>
