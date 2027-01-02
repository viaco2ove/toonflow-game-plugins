<script setup lang="ts">
/**
 * TradePanel.vue — NPC 交易面板（2026-12-02 B 步）
 * ================================================
 * 从聊天面板「🤝 交易」按钮打开，支持：
 *   - 购买：NPC 货架（商城货源按 NPC 哈希取 4 件）→ 玩家背包
 *   - 卖出：玩家背包 → NPC（收购物价 = 商城价 60%，NPC 钱不够会拒绝）
 *   - 赠送（双向）：玩家→NPC（AI 判定可婉拒，拒绝自动退回）；
 *                  NPC→玩家（AI 从自己口袋挑一件，或拒绝送）
 * NPC 回的话通过 emit("npc-line") 冒泡回聊天面板的消息流。
 */
import { ref, computed, onMounted } from "vue";

const props = defineProps<{
  npcId: string;
  npcName: string;
  /** App.vue 的 sendSysCmdAwait（action, params, timeoutMs）→ response 字符串 */
  cmd: (action: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<string>;
}>();
const emit = defineEmits<{ (e: "close"): void; (e: "npc-line", text: string): void }>();

interface BagItem { name: string; count: number; price: number }
const npcMoney = ref(0);
const playerMoney = ref(0);
const goods = ref<BagItem[]>([]);
const npcBag = ref<BagItem[]>([]);
const playerBag = ref<{ name: string; count: number }[]>([]);
const busy = ref(false);
const lastMsg = ref("");
const tab = ref<"buy" | "sell" | "gift">("buy");
/** ★ 面板自身全屏（同系统面板 ⛶ 语义：浮窗 ↔ 铺满游戏视口） */
const full = ref(false);

const parsed = (resp: string): any => {
  try { const m = resp.match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : null; } catch { return null; }
};

async function refresh(): Promise<void> {
  const resp = await props.cmd("sys_trade_open", { npcId: props.npcId, npcName: props.npcName }, 15000);
  const t = parsed(resp)?.trade;
  if (t) {
    npcMoney.value = Math.round(Number(t.npcMoney) || 0);
    playerMoney.value = Math.round(Number(t.playerMoney) || 0);
    goods.value = Array.isArray(t.goods) ? t.goods : [];
    npcBag.value = Array.isArray(t.npcBag) ? t.npcBag : [];
    playerBag.value = Array.isArray(t.playerBag) ? t.playerBag.filter((b: any) => (Number(b.count) || 0) > 0) : [];
  } else if (resp) {
    lastMsg.value = resp;
  }
}
onMounted(refresh);

/** 统一执行一次交易命令：显示 NPC 回话 + 刷新账目 */
async function run(action: string, params: Record<string, unknown>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  lastMsg.value = "";
  try {
    const resp = await props.cmd(action, params, 22000);
    if (resp) {
      lastMsg.value = resp;
      emit("npc-line", resp);
    } else {
      lastMsg.value = "（对方没有回应，稍后再试）";
    }
    await refresh();
  } finally {
    busy.value = false;
  }
}

const canSellOrGift = computed(() => playerBag.value.length > 0);
</script>

<template>
  <!-- ★ Teleport 到 body：父级聊天面板带 transform（translateX(-50%)），
       会让 position:fixed 的定位基准从视口变成聊天面板 —— 全屏就只铺到聊天面板区域。
       挂到 body 下彻底脱离 transform 影响，全屏/浮窗都以真视口为基准。 -->
  <Teleport to="body">
    <div class="trade" :class="{ 'trade--fullscreen': full }">
      <div class="trade__head">
        <span class="trade__title">🤝 与 {{ npcName }} 交易</span>
        <span class="trade__money">💰{{ playerMoney }} <i>对方</i> 💰{{ npcMoney }}</span>
        <button class="trade__fs" :title="full ? '退出全屏' : '全屏'" @click="full = !full">{{ full ? '⤡' : '⛶' }}</button>
        <button class="trade__close" @click="emit('close')">✕</button>
      </div>

    <div class="trade__tabs">
      <button :class="{ on: tab === 'buy' }" @click="tab = 'buy'">购买</button>
      <button :class="{ on: tab === 'sell' }" @click="tab = 'sell'">卖出</button>
      <button :class="{ on: tab === 'gift' }" @click="tab = 'gift'">赠送</button>
    </div>

    <div class="trade__body">
      <!-- 购买 -->
      <div v-if="tab === 'buy'">
        <div v-if="!goods.length" class="trade__empty">对方暂时没有出售的货物。</div>
        <div v-for="g in goods" :key="g.name" class="trade__row">
          <span class="trade__name">{{ g.name }}</span>
          <span class="trade__price">💰{{ g.price }}</span>
          <button class="trade__btn" :disabled="busy || playerMoney < g.price" @click="run('sys_trade_buy', { npcId, name: g.name })">买</button>
        </div>
      </div>

      <!-- 卖出 -->
      <div v-if="tab === 'sell'">
        <div v-if="!canSellOrGift" class="trade__empty">你的背包是空的。</div>
        <div v-for="b in playerBag" :key="b.name" class="trade__row">
          <span class="trade__name">{{ b.name }} ×{{ b.count }}</span>
          <button class="trade__btn" :disabled="busy" @click="run('sys_trade_sell', { npcId, name: b.name })">卖</button>
        </div>
        <p class="trade__hint">收购物价约为商城价 6 折；对方钱不够会拒绝。</p>
      </div>

      <!-- 赠送（双向） -->
      <div v-if="tab === 'gift'">
        <p class="trade__hint">送出后由对方决定收不收 —— 可能被婉拒（物品退回）。</p>
        <div v-if="!canSellOrGift" class="trade__empty">你的背包是空的。</div>
        <div v-for="b in playerBag" :key="'g' + b.name" class="trade__row">
          <span class="trade__name">{{ b.name }} ×{{ b.count }}</span>
          <button class="trade__btn" :disabled="busy" @click="run('sys_trade_gift', { npcId, name: b.name })">送出</button>
        </div>
        <div class="trade__npcgift">
          <span class="trade__name">对方的口袋（{{ npcBag.length }} 件）</span>
          <button class="trade__btn" :disabled="busy" @click="run('sys_trade_npc_gift', { npcId })">讨个彩头</button>
        </div>
        <div v-if="npcBag.length" class="trade__npcbag">{{ npcBag.map((b) => b.name + '×' + b.count).join('、') }}</div>
      </div>

      <div v-if="lastMsg" class="trade__msg">{{ lastMsg }}</div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.trade {
  position: fixed;
  right: 12px;
  top: 60px;
  width: 300px;
  max-height: 60vh;
  background: rgba(24, 25, 25, 0.96);
  border: 2px solid var(--cd-gold-dim);
  border-radius: 6px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  color: #e6e6e6;
  font-size: 12px;
}
.trade__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid #3d3d3d;
}
.trade__title { font-weight: 700; color: var(--cd-gold-hi); flex: 1; }
.trade__money { font-variant-numeric: tabular-nums; }
.trade__money i { color: #8a8e93; font-style: normal; margin: 0 2px 0 8px; }
.trade__close { background: transparent; border: 0; color: #ff6b6b; cursor: pointer; font-size: 14px; }
.trade__fs { background: transparent; border: 0; color: #9aa0a6; cursor: pointer; font-size: 14px; margin-right: 6px; }
.trade__fs:hover { color: var(--cd-gold-hi); }
/* ★ 面板自身全屏（2026-12-02）：铺满游戏视口（聊天面板全屏时 z 要在其上） */
.trade--fullscreen {
  position: fixed;
  left: 0;
  top: 0;
  right: auto;
  width: 100vw;
  max-height: 100vh;
  height: 100vh;
  border: none;
  border-radius: 0;
  z-index: 9999;
}
.trade--fullscreen .trade__body {
  flex: 1;
}
.trade__tabs { display: flex; border-bottom: 1px solid #3d3d3d; }
.trade__tabs button {
  flex: 1; background: transparent; border: 0; color: #9aa0a6;
  padding: 6px 0; cursor: pointer; font-size: 12px; font-weight: 600;
}
.trade__tabs button.on { color: var(--cd-gold-hi); border-bottom: 2px solid var(--cd-gold-dim); }
.trade__body { padding: 8px; overflow: auto; }
.trade__row {
  display: flex; align-items: center; gap: 8px;
  padding: 5px 6px; border-bottom: 1px dotted var(--cd-panel-2);
}
.trade__name { flex: 1; }
.trade__price { color: var(--cd-gold-dim); font-variant-numeric: tabular-nums; }
.trade__btn {
  background: #3a2f1a; color: var(--cd-gold-hi); border: 1px solid var(--cd-gold-dim);
  border-radius: 3px; padding: 3px 12px; cursor: pointer; font-size: 12px;
}
.trade__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.trade__empty { color: #6a6a6a; font-style: italic; padding: 8px 2px; }
.trade__hint { color: #8a8e93; font-size: 11px; margin: 4px 0; }
.trade__npcgift { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px solid #3d3d3d; }
.trade__npcbag { color: #b0c4d6; font-size: 11px; padding: 4px 2px; }
.trade__msg {
  margin-top: 8px; padding: 6px 8px; background: #232424;
  border: 1px solid #3d3d3d; border-radius: 3px; color: var(--cd-gold-hi);
  white-space: pre-wrap; word-break: break-all;
}
</style>
