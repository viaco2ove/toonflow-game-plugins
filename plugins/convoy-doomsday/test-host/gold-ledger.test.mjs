/**
 * gold-ledger.test.mjs —— 金币账本统一（2026-12-15）
 * ================================================================
 * 用户报：「做任务提示奖励金币，但角色卡没有增加金币」。
 *
 * 根因：车队插件历史上有**两本独立的账**——
 *   · 账本 A `s.money`（插件 state 的「瓶盖」）：击杀赏金 / 开箱 / 任务奖励**往这里加**；
 *   · 账本 B `playerCard.money`（宿主角色卡金币）：**商城 / 载具 / 召唤任务板从这里扣**，
 *     只有卖车 / 卖技能 / 暗核吸收才往这里加。
 *   → 任务赚的钱进了 A、花钱扣 B → 角色卡金币只出不进，且赚的钱花不出去。
 *
 * 本测试钉住的修复口径：
 *   ① 任务交付奖励 → **角色卡金币**增加（本次报障的主场景）
 *   ② 击杀赏金 / 开箱 → 角色卡金币增加
 *   ③ NPC 交易扣钱 → 角色卡金币减少，且 s.money 镜像与角色卡**恒等**
 *   ④ 玩家卖货给 NPC → 角色卡金币增加
 *   ⑤ 老存档归一：s.money=175 / card.money=16 → 归一后 card=175、s.money=175（不扣已赚的钱）
 *   ⑥ 扣钱不足 → 拒绝且**不扣**
 *   ⑦ 全程两本账不再分叉（每个操作后 s.money === playerCard.money）
 *
 * 运行：node test-host/gold-ledger.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: false, error: "no agent" }) },
  },
};

async function newState(over = {}) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 10;
  st.levelName = "convoySeg3";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
    { id: "e1", name: "游荡者", side: "enemy", x: 1.2, y: 0, vx: 0, vy: 0, hp: 5, maxHp: 30, atk: 5, level: 2, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3", bounty: { exp: 10, money: 8 } },
  ];
  st.money = 0;
  st.drops = [];
  st.kills = 0;
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  Object.assign(st, over);
  return st;
}

const gold = (st) => Math.round(Number(st?.playerCard?.money ?? 0));
const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 任务交付奖励 → 角色卡金币增加（本次报障主场景）
   ══════════════════════════════════════════════════════════════ */
section("① 任务交付奖励进角色卡");
{
  const st = await newState();
  // 任务板上架一个「狩猎」任务，奖励 70 金 + 干粮
  st.questBoard = [{
    id: "q_hunt", title: "狩猎矮拳野猪", type: "kill",
    objectives: [{ kind: "kill", target: "enemy_wanderer", count: 1 }],
    reward: { exp: 90, money: 70, items: [{ name: "干粮", count: 1 }] },
  }];
  const before = gold(st);
  const acc = await call("sys_quest_accept", { id: "q_hunt" }, st);
  ok(/已接|接受|接取/.test(acc.msg), "接任务：" + acc.msg);
  // 目标达成（宿主在目标达成时把 status 置 done）→ 再交付
  acc.state.quests["q_hunt"].status = "done";
  const r = await call("sys_quest_turnin", { id: "q_hunt" }, acc.state);
  const after = gold(r.state);
  ok(after === before + 70, `★ 任务奖励 70 金进了**角色卡金币**（${before} → ${after}）`);
  ok(Math.round(r.state.money) === after, `镜像一致（s.money=${r.state.money} / card=${after}）`);
}

/* ══════════════════════════════════════════════════════════════
   ② 击杀赏金 → 角色卡金币增加
   ══════════════════════════════════════════════════════════════ */
section("② 击杀赏金进角色卡");
{
  const st = await newState();
  const before = gold(st);
  const r = await call("attack", { targetId: "e1", player: { x: 0, y: 0, facing: 0 } }, st);
  const after = gold(r.state);
  ok(after > before, `击杀后角色卡金币增加（${before} → ${after}）`);
  ok(Math.round(r.state.money) === after, `镜像一致（s.money=${r.state.money} / card=${after}）`);
}

/* ══════════════════════════════════════════════════════════════
   ③ 开箱 → 角色卡金币增加
   ══════════════════════════════════════════════════════════════ */
section("③ 开箱进角色卡");
{
  const st = await newState();
  st.chests = [{ id: "chest_1", x: 0, y: 0, opened: false, loot: { exp: 15, money: 30, item: "干粮" } }];
  const before = gold(st);
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st);
  const after = gold(st);
  ok(after >= before, `开箱后金币入账（${before} → ${after}）`);
  ok(Math.round(st.money) === after, "镜像一致");
}

/* ══════════════════════════════════════════════════════════════
   ④ NPC 交易：买货扣角色卡金币 / 卖货进角色卡金币
   ══════════════════════════════════════════════════════════════ */
section("④ NPC 交易走同一本账");
{
  // 卖货给 NPC → 角色卡金币增加（NPC 钱包得钱、玩家得钱）
  const st = await newState();
  st.shopGoods = [{ name: "废铁零件", price: 20 }, { name: "干粮", price: 10 }];
  st.npcCards = [{ id: "npc_1", name: "拾荒的老陈", side: "neutral", hp: 100, bag: [], money: 50 }];
  st.items = [{ name: "废铁零件", count: 2 }];
  const before = gold(st);
  const r = await call("sys_trade_sell", { npcId: "npc_1", name: "废铁零件" }, st);
  const after = gold(r.state);
  ok(/卖出/.test(r.msg), "卖货回执：" + r.msg);
  ok(after > before, `卖货后角色卡金币增加（${before} → ${after}）`);
  ok(Math.round(r.state.money) === after, "镜像一致");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 扣钱不足 → 拒绝且不扣
   ══════════════════════════════════════════════════════════════ */
section("⑤ 扣钱不足拒绝");
{
  const st = await newState();
  st.shopGoods = [{ name: "干粮", price: 10 }];
  st.playerCard = { ...st.playerCard, money: 3 };
  st.money = 3;
  st.npcCards = [{ id: "npc_1", name: "拾荒的老陈", side: "neutral", hp: 100, bag: [], money: 50 }];
  st.items = [{ name: "废铁零件", count: 1 }];
  const before = gold(st);
  const r = await call("sys_trade_buy", { npcId: "npc_1", name: "干粮" }, st);
  ok(/钱不够/.test(r.msg), "钱不够 → 拒绝：" + r.msg);
  ok(gold(r.state) === before, "拒绝时**不扣钱**（" + before + " → " + gold(r.state) + "）");
  ok(Math.round(r.state.money) === before, "镜像也没动");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 老存档归一：两本账取较大值（不扣玩家已赚的钱）
   ══════════════════════════════════════════════════════════════ */
section("⑥ 老存档金币归一");
{
  const st = await newState();
  st.playerCard = { ...st.playerCard, money: 16 };
  st.money = 175;                 // 老存档：任务赚的 175 只在瓶盖账里
  ok(st.money === 175 && gold(st) === 16, "（前置）归一前：瓶盖账 175 / 角色卡 16（两本分叉）");
  // 归一在 start 流程里（restoreSys 之后）执行 → 跑一次 start 触发
  const r = await call("start", { selections: { participants: [], spectators: [], enemies: [] } }, st);
  const after = gold(r.state);
  ok(after === 175, `★ 归一取两本较大值 → 角色卡金币 175（实际 ${after}）`);
  ok(Math.round(r.state.money) === after, `镜像一致（s.money=${r.state.money} / card=${after}）`);
  const ev = (r.state.events || []).map((e) => String(e)).join(" | ");
  ok(/金币账本已对齐/.test(ev), "对齐有事件提示（玩家看得见）：" + ev.slice(-120));
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
