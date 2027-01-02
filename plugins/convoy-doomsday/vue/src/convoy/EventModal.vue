<script setup>
import {
  convoy, closeModal, buyItem, interactNpc, chooseFork,
} from "./convoyStore.mjs";

// NPC 态度 → 可选抉择按钮
const NPC_CHOICES = {
  trade: [{ choice: "trade", label: "交易", cls: "primary" }, { choice: "refuse", label: "离开", cls: "" }],
  rescue: [{ choice: "rescue", label: "搭救入队", cls: "primary" }, { choice: "refuse", label: "拒绝", cls: "" }],
  neutral: [{ choice: "refuse", label: "搭话", cls: "" }],
  hostile: [{ choice: "fight", label: "动手", cls: "danger" }, { choice: "refuse", label: "交钱了事", cls: "" }],
};

function npcChoices() {
  return NPC_CHOICES[convoy.npc?.attitude] || [];
}

function canBuy(item) {
  return item.stock > 0 && convoy.money >= item.price;
}
</script>

<template>
  <div v-if="convoy.modal" class="modal">
    <div class="card">
      <!-- 分叉路 -->
      <template v-if="convoy.modal.type === 'fork'">
        <h2>分叉路</h2>
        <p>前方道路一分为二，选择车队去向。</p>
        <div class="fork">
          <div
            v-for="opt in convoy.forkOptions"
            :key="opt.branch"
            class="opt"
            @click="chooseFork(opt.branch)"
          >
            <div>
              <div class="t">{{ opt.label }}</div>
              <div class="d">{{ opt.desc }}</div>
            </div>
            <span class="go">前往 →</span>
          </div>
        </div>
      </template>

      <!-- 商店 -->
      <template v-else-if="convoy.modal.type === 'shop'">
        <h2>路边店 · 瓶盖 {{ convoy.money }}</h2>
        <p>用搜刮来的瓶盖交换补给。</p>
        <div class="fork">
          <div v-for="item in convoy.shop" :key="item.id" class="opt">
            <div>
              <div class="t">{{ item.icon }} {{ item.name }}</div>
              <div class="d">{{ item.stock }} 件库存</div>
            </div>
            <button
              class="buy"
              :disabled="!canBuy(item)"
              @click="buyItem(item.id)"
            >{{ item.price }} 瓶盖</button>
          </div>
        </div>
      </template>

      <!-- NPC 遭遇 -->
      <template v-else-if="convoy.modal.type === 'npc'">
        <h2>{{ convoy.npc?.name || "路人" }}</h2>
        <p>{{ convoy.npc?.desc || "" }}</p>
        <div class="fork">
          <button
            v-for="c in npcChoices()"
            :key="c.choice"
            :class="['opt btn', c.cls]"
            @click="interactNpc(c.choice)"
          >{{ c.label }}</button>
        </div>
      </template>

      <!-- 遭遇战结算 -->
      <template v-else-if="convoy.modal.type === 'battle'">
        <h2>{{ convoy.modal.rewards?.victory ? "战斗胜利" : "战斗失败" }}</h2>
        <p v-if="convoy.modal.rewards">
          经验 +{{ convoy.modal.rewards.exp }} · 瓶盖 +{{ convoy.modal.rewards.money }}
        </p>
        <p v-else>战斗进行中…</p>
        <div class="fork" v-if="convoy.modal.rewards?.items?.length">
          <div v-for="(it, i) in convoy.modal.rewards.items" :key="i" class="opt">
            <span class="t">{{ it.icon }} {{ it.name }}</span>
          </div>
        </div>
      </template>

      <!-- 搜刮 / 其他 -->
      <template v-else>
        <h2>{{ convoy.modal.title || "事件" }}</h2>
        <p>{{ convoy.modal.desc || "" }}</p>
      </template>

      <button class="close" @click="closeModal">离开</button>
    </div>
  </div>
</template>

<style scoped>
.modal { position: absolute; inset: 0; background: var(--cd-overlay); display: flex; align-items: center; justify-content: center; z-index: 10; }
.card { width: 420px; background: var(--cd-panel); border: 1px solid var(--cd-border); border-radius: 12px; padding: 22px; box-shadow: var(--cd-shadow-panel); }
h2 { font-size: 16px; color: var(--cd-text); margin-bottom: 6px; }
p { font-size: 12px; color: var(--cd-text-3); line-height: 1.7; margin-bottom: 16px; }
.fork { display: flex; flex-direction: column; gap: 10px; }
.opt { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: var(--cd-panel-2); border: 1px solid var(--cd-border); border-radius: 8px; cursor: pointer; color: var(--cd-text); font-size: 13px; }
.opt:hover { border-color: var(--cd-gold); }
.opt.primary { background: var(--cd-panel-3); color: var(--cd-text); border-color: var(--cd-border-strong); font-weight: 600; }
.opt.danger { border-color: var(--cd-danger); color: var(--cd-danger); }
.t { font-size: 13px; }
.d { font-size: 10px; color: var(--cd-text-3); margin-top: 2px; }
.go { font-size: 11px; color: var(--cd-gold); }
.buy { background: var(--cd-panel-2); border: 1px solid var(--cd-border); color: var(--cd-gold); border-radius: 6px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
.buy:disabled { color: var(--cd-text-muted); cursor: not-allowed; }
.close { margin-top: 14px; background: none; border: none; color: var(--cd-text-3); font-size: 11px; cursor: pointer; }
</style>
