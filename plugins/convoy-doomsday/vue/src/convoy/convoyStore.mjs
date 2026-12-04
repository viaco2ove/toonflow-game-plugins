// convoyStore.mjs - 末日车队前端状态（薄壳，对接 bridge 与后端 convoy_* action）
//
// M4：补载具/商店/NPC/分叉动作；宿主回包同步权威 state（convoy/fleet/shop/npc/money）。
import { reactive } from "vue";
// ★ 2026-12-04 修复：sendToHost 发的是 {type:"tf_plugin_action"}，而宿主（真机
//   ScenePlay.vue / dev-host 桩）只监听 tf_plugin_tick → convoy_init/assemble/drive
//   全部被静默丢弃（「尚未编队」「路段 #0 尚未出发」的根因三）。统一改走 sendTick。
import { sendTick, onHostState } from "../bridge";

export const convoy = reactive({
  current: 0,
  window: /** @type {Record<string, any>} */ ({}),
  visited: /** @type {Record<string, any>} */ ({}),
  /** 当前段 meta（拼装结果：type/weather/time/risk/enemies/chests/narration/prompt） */
  segment: /** @type {any} */ (null),
  party: /** @type {any[]} */ ([]),
  encounters: /** @type {any[]} */ ([]),
  /** 车队：每辆车 fuel/durability/kind/name */
  fleet: /** @type {any[]} */ ([]),
  /** 商店货架（open 后回填） */
  shop: /** @type {any[]} */ ([]),
  /** 当前路段 NPC（meet 后回填） */
  npc: /** @type {any} */ (null),
  /** 分叉路选项（showFork 后由回包回填） */
  forkOptions: /** @type {any[]} */ ([]),
  fuel: 64,
  durability: 82,
  money: 128,
  day: 3,
  /** 弹层：null | { type: "fork" | "shop" | "npc" | "loot", options?, items?, npc? } */
  modal: /** @type {any} */ (null),
});

/** 初始化车队窗口（0 段出发）；先加载故事专属 tbg 设定包带给后端 */
export async function initConvoy() {
  const { loadConvoyPack, packToBackendParams } = await import("./tbgPack");
  const pack = await loadConvoyPack();
  sendTick("convoy_init", packToBackendParams(pack));
}

/** 车队移动到目标段号 */
export function driveTo(target) {
  sendTick("convoy_drive", { target });
}

/** 拼装待生成路段（挑模板/配风险/组 prompt） */
export function assembleSegment(seg) {
  sendTick("convoy_assemble_segment", { seg });
}

/** 登记已生成路段 meta（含回包图 URL） */
export function registerSegment(seg, meta) {
  sendTick("convoy_register_segment", { seg, meta });
}

// ============================================================
// M4 玩法层动作
// ============================================================
/** 载具：status / consume / damage / repair / refuel */
export function fleetAction(op, extra = {}) {
  sendTick("convoy_fleet", { op, ...extra });
}

/** 打开商店（按段种子 + 层数定价） */
export function openShop(seed, tier = 1) {
  sendTick("convoy_shop", { op: "open", seed, tier });
  convoy.modal = { type: "shop" };
}

/** 购买商品 */
export function buyItem(itemId) {
  sendTick("convoy_shop", { op: "buy", itemId });
}

/** 遭遇 NPC */
export function meetNpc(seed) {
  sendTick("convoy_npc", { op: "meet", seed });
  convoy.modal = { type: "npc" };
}

/** NPC 互动抉择：trade / rescue / refuse / fight */
export function interactNpc(choice) {
  sendTick("convoy_npc", { op: "interact", choice });
}

/** 拉取分叉路选项并弹出抉择层 */
export function showFork(seed) {
  convoy.forkOptions = [];
  sendTick("convoy_fork", { seed });
  convoy.modal = { type: "fork" };
}

/** 发起遭遇战（start → 回包建会话 → auto 自动结算） */
let awaitingAuto = false;
export function engageBattle(segMeta) {
  sendTick("convoy_battle", { op: "start", segMeta });
  awaitingAuto = true;
  convoy.modal = { type: "battle" };
}

/** 选择一条分叉（分支落库在 M6 路线生成时闭环） */
export function chooseFork(branch) {
  sendTick("convoy_fork", { seed: convoy.current, branch });
  closeModal();
}

/** 关闭弹层 */
export function closeModal() {
  convoy.modal = null;
}

// 宿主回包同步：convoy 窗口账本 + 顶层 fleet/shop/npc/money/battle
/** 已弹过的奖励签名（同一份 rewards 只弹一次，见下方注释） */
let lastRewardsSig = "";
onHostState(({ state }) => {
  if (!state || typeof state !== "object") return;
  const conv = state.convoy;
  if (conv && typeof conv === "object") {
    Object.assign(convoy, conv);
  }
  if (Array.isArray(state.fleet)) convoy.fleet = state.fleet;
  if (Array.isArray(state.shop)) convoy.shop = state.shop;
  if (state.npc !== undefined) convoy.npc = state.npc;
  if (Array.isArray(state.fork)) convoy.forkOptions = state.fork;
  if (typeof state.money === "number") convoy.money = state.money;
  // 遭遇战链路：start 回包建会话 → 自动接 auto；终局 rewards 进弹层
  if (awaitingAuto && state.battle) {
    awaitingAuto = false;
    sendTick("convoy_battle", { op: "auto" });
  }
  // ★ 修复（2026-12-04）：state.rewards 留存在权威 state 里（后端不清理），
  //   每帧推送都会把弹层重设回「战斗胜利」→ 点「离开」下一帧又被弹回。
  //   按内容签名去重：同一份 rewards 只弹一次，玩家关闭后不再打扰。
  if (state.rewards) {
    const sig = JSON.stringify(state.rewards);
    if (sig !== lastRewardsSig) {
      lastRewardsSig = sig;
      convoy.modal = { type: "battle", rewards: state.rewards };
    }
  }
});
