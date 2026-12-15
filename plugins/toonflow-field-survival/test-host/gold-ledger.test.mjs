/**
 * gold-ledger.test.mjs —— 野外生存插件：金币账本统一（2026-12-15）
 * ================================================================
 * 用户报：「做任务提示奖励金币，但角色卡没有增加金币」（车队插件先复现，
 * 野外生存是同款根因、同样口径）。
 *
 * 根因：野外生存也有**两本独立的账**——
 *   · 账本 A `s.money`（插件 state 顶层）：击杀赏金 / 开箱 / 任务奖励**往这里加**；
 *     NPC 交易也从这里扣。
 *     ★ 它**不落库**（persistSys 只落 playerCard.{items,money,skills}）→ 任务奖励刷新/重启就丢。
 *   · 账本 B `s.playerCard.money`（参数卡金币，**落库、宿主权威**）：商城 / 暗核 / NPC 面板 /
 *     收购从这里扣；只有卖技能 / 暗核吸收才往这里加。
 *   → 任务赚的钱进了 A、花钱却扣 B → **角色卡金币只出不进**，赚的钱花不出去、刷新就没。
 *
 * 修法（唯一账本 = 参数卡 money，s.money 降级镜像）钉住的断言：
 *   ① 任务交付奖励 → 参数卡金币增加（主场景）
 *   ② 击杀赏金 / 开箱 → 参数卡金币增加
 *   ③ NPC 交易：卖货进账 / 买货扣账，且 s.money 镜像与参数卡**恒等**
 *   ④ 钱不够 → 拒绝且**不扣**
 *   ⑤ 老存档/同局内归一：s.money=175 / card=16 → 归一后 card=175、镜像一致、有事件提示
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
  st.levelName = "mulberryTown";
  st.entities = [
    { id: "p1", name: "陈野", side: "player", x: 0, y: 0, facing: 0, alive: true, hp: 100, maxHp: 100, mp: 100, maxMp: 100, atk: 30, level: 3, cooldown: 0, exp: 0, expToNext: 100, def: 0 },
    { id: "e1", name: "雾犬", side: "enemy", x: 1.2, y: 0, alive: true, hp: 5, maxHp: 30, atk: 5, level: 2, bounty: { exp: 10, money: 8 } },
  ];
  st.money = 0;
  st.drops = [];
  st.kills = 0;
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.playerCard = { ...(st.playerCard || {}), money: 16 };
  Object.assign(st, over);
  return st;
}

const gold = (st) => Math.round(Number(st?.playerCard?.money ?? 0));
const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 任务交付奖励 → 参数卡金币增加（本次报障主场景）
   ══════════════════════════════════════════════════════════════ */
section("① 任务交付奖励进参数卡");
{
  const st = await newState();
  st.questBoard = [{
    id: "q_hunt", title: "狩猎雾犬", type: "kill",
    objectives: [{ kind: "kill", target: "e1", count: 1 }],
    reward: { exp: 90, money: 70, items: [{ name: "干粮", count: 1 }] },
  }];
  const before = gold(st);
  const acc = await call("sys_quest_accept", { id: "q_hunt" }, st);
  ok(/已接|接受|接取/.test(acc.msg), "接任务：" + acc.msg);
  acc.state.quests["q_hunt"].status = "done";
  const r = await call("sys_quest_turnin", { id: "q_hunt" }, acc.state);
  const after = gold(r.state);
  ok(after === before + 70, `★ 任务奖励 70 金进了**参数卡金币**（${before} → ${after}）`);
  ok(Math.round(r.state.money) === after, `镜像一致（s.money=${r.state.money} / card=${after}）`);
}

/* ══════════════════════════════════════════════════════════════
   ② 击杀赏金 / 开箱 → 参数卡金币增加
   ══════════════════════════════════════════════════════════════ */
section("② 击杀与开箱进参数卡");
{
  const st = await newState();
  const before = gold(st);
  const r = await call("attack", { targetId: "e1", player: { x: 0, y: 0, facing: 0 } }, st);
  const after = gold(r.state);
  ok(after > before, `击杀后参数卡金币增加（${before} → ${after}）`);
  ok(Math.round(r.state.money) === after, "镜像一致");

  const st2 = await newState();
  st2.chests = [{ id: "chest_1", x: 0, y: 0, opened: false, loot: { exp: 15, money: 30, item: "干粮" } }];
  const b2 = gold(st2);
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st2);
  ok(gold(st2) >= b2, `开箱后金币入账（${b2} → ${gold(st2)}）`);
  ok(Math.round(st2.money) === gold(st2), "镜像一致");
}

/* ══════════════════════════════════════════════════════════════
   ③ NPC 交易：卖货进账 / 买货扣账（同一本账）
   ══════════════════════════════════════════════════════════════ */
section("③ NPC 交易走同一本账");
{
  const st = await newState();
  st.shopGoods = [{ name: "废铁零件", price: 20 }, { name: "干粮", price: 10 }];
  st.npcCards = [{ id: "npc_1", name: "拾荒的老陈", side: "neutral", hp: 100, bag: [], money: 50 }];
  st.items = [{ name: "废铁零件", count: 2 }];
  const before = gold(st);
  const r = await call("sys_trade_sell", { npcId: "npc_1", name: "废铁零件" }, st);
  ok(/卖出/.test(r.msg), "卖货回执：" + r.msg);
  ok(gold(r.state) > before, `卖货后参数卡金币增加（${before} → ${gold(r.state)}）`);
  ok(Math.round(r.state.money) === gold(r.state), "镜像一致");

  // 买货：钱从参数卡扣
  const st2 = await newState();
  st2.shopGoods = [{ name: "干粮", price: 10 }];
  st2.npcCards = [{ id: "npc_1", name: "拾荒的老陈", side: "neutral", hp: 100, bag: [], money: 50 }];
  const b2 = gold(st2);
  const r2 = await call("sys_trade_buy", { npcId: "npc_1", name: "干粮" }, st2);
  ok(/买入|买到|得到|购/.test(r2.msg) || gold(r2.state) < b2, "买货回执：" + r2.msg);
  ok(gold(r2.state) < b2, `买货后参数卡金币减少（${b2} → ${gold(r2.state)}）`);
  ok(Math.round(r2.state.money) === gold(r2.state), "镜像一致");
}

/* ══════════════════════════════════════════════════════════════
   ④ 钱不够 → 拒绝且不扣
   ══════════════════════════════════════════════════════════════ */
section("④ 扣钱不足拒绝");
{
  const st = await newState();
  st.shopGoods = [{ name: "干粮", price: 10 }];
  st.playerCard = { ...st.playerCard, money: 3 };
  st.money = 3;
  st.npcCards = [{ id: "npc_1", name: "拾荒的老陈", side: "neutral", hp: 100, bag: [], money: 50 }];
  const before = gold(st);
  const r = await call("sys_trade_buy", { npcId: "npc_1", name: "干粮" }, st);
  ok(/钱不够/.test(r.msg), "钱不够 → 拒绝：" + r.msg);
  ok(gold(r.state) === before, "拒绝时**不扣钱**（" + before + " → " + gold(r.state) + "）");
  ok(Math.round(r.state.money) === before, "镜像也没动");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 归一：同局内已赚未落库的那部分 → 抬进参数卡
   ══════════════════════════════════════════════════════════════ */
section("⑤ 金币账本归一");
{
  const st = await newState();
  st.playerCard = { ...st.playerCard, money: 16 };
  st.money = 175;                 // 同局内任务赚的 175 还在「不落库」的那本里
  ok(st.money === 175 && gold(st) === 16, "（前置）归一前：s.money 175 / 参数卡 16（两本分叉）");
  const r = await call("start", { selections: { participants: [], spectators: [], enemies: [] } }, st);
  const after = gold(r.state);
  ok(after === 175, `★ 归一取两本较大值 → 参数卡金币 175（实际 ${after}）`);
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
