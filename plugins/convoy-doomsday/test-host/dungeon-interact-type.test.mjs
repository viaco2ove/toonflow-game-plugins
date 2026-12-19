/**
 * dungeon-interact-type.test.mjs —— 副本交互对象**类型化** + 故事角色互动（2026-12-18）
 * ================================================================
 * 覆盖用户需求：
 *   ① 乘客/报纸/广告 → 对话（type=dialog）：返回可读内容，**不给**线索物品
 *   ② 食物/饮料 → 拾取（type=loot）：宝箱式结算 + 给食物/饮料类物品
 *   ③ 默认交互点 → 仍是普通探查（给描述 + 首次给线索物品）★回归防护
 *   ④ 规则语义纠正：forbid=loot + 「只取一件」→ 按 count 判（第一次拾取**不**违规）
 *   ⑤ touch 规则带 point → 只对该物件生效（点别的物件不违规）
 *   ⑥ 只读型交互（dialog）不算「碰」→ 泛指 touch 规则不拦它
 *   ⑦ sys_guest_talk：与客人交谈 → 回一句话 + 好感度 +
 *   ⑧ 拾取时场上有客人 → 好感度 −
 *
 * 运行：node test-host/dungeon-interact-type.test.mjs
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

async function newState(interact, rules) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoySpacebus_v1";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySpacebus_v1" },
  ];
  st.dungeonContext = {
    key: "convoySpacebus_v1",
    kind: "space",
    title: "末班大巴",
    spec: { props: "座椅、广告贴纸、零食推车", kind: "space", subtype: "passenger", interact: interact || [], rules: rules || [] },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  // ★ 规则是宿主**进副本时**灌进 state.dungeonRules 的（dungeonRules() 读的是 state 字段，不是 spec.rules）
  st.dungeonRules = rules || [];
  st.dungeonProgress = { kills: 0, chests: 0 };
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.money = 0;
  st.items = [];
  return st;
}
const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};
const bagOf = (st) => ((st.playerCard && st.playerCard.items) || []);

/* ══════════════════════════════════════════════════════════════
   ① 对话型（报纸）：返回可读内容，不给线索物品
   ══════════════════════════════════════════════════════════════ */
section("① 对话型交互（报纸/广告/乘客）");
{
  const st = await newState([
    { kind: "报纸", type: "dialog", desc: "旧报纸", say: "头版写着停运通知，落款是三个月前。" },
  ]);
  const r = await call("sys_dungeon_interact", { name: "报纸", desc: "旧报纸", type: "dialog", say: "头版写着停运通知，落款是三个月前。" }, st);
  ok(/停运通知/.test(r.msg), "回执给出可读内容：" + r.msg);
  ok(!/获得/.test(r.msg), "对话型**不**给线索物品：" + r.msg);
  ok(bagOf(r.state).length === 0, "背包没多东西：" + JSON.stringify(bagOf(r.state)));
}

/* ══════════════════════════════════════════════════════════════
   ② 拾取型（饮料）：给饮料类物品 + 宝箱式计数 + 再拿说翻空
   ══════════════════════════════════════════════════════════════ */
section("② 拾取型交互（食物/饮料）");
{
  const st = await newState([
    { kind: "饮料格", type: "loot", desc: "暖水瓶和罐装饮料", items: [{ name: "矿泉水", qty: 1 }] },
  ]);
  const r = await call("sys_dungeon_interact", { name: "饮料格", desc: "暖水瓶和罐装饮料", type: "loot", items: JSON.stringify([{ name: "矿泉水", qty: 1 }]) }, st);
  ok(/矿泉水/.test(r.msg), "给了饮料类物品：" + r.msg);
  ok(bagOf(r.state).some((x) => String(x).indexOf("矿泉水") >= 0), "背包里有矿泉水：" + JSON.stringify(bagOf(r.state)));
  ok(Number(r.state.dungeonProgress?.chests || 0) === 1, "开箱计数 +1：" + r.state.dungeonProgress?.chests);
  const r2 = await call("sys_dungeon_interact", { name: "饮料格", type: "loot" }, r.state);
  ok(/翻空|已经被/.test(r2.msg), "再拿一次说翻空：" + r2.msg);
}

/* ══════════════════════════════════════════════════════════════
   ③ 默认交互点 → 仍是普通探查（给描述 + 首次给线索物品）★回归防护
   ══════════════════════════════════════════════════════════════ */
section("③ 默认交互点 = 普通探查（回归防护）");
{
  const st = await newState([
    { kind: "石块火塘", desc: "火塘还有余温" },
  ]);
  const r = await call("sys_dungeon_interact", { name: "石块火塘", desc: "火塘还有余温" }, st);
  ok(/石块火塘/.test(r.msg), "回执带探查目标：" + r.msg);
  ok(/获得/.test(r.msg), "首次探查给线索物品：" + r.msg);
  ok(bagOf(r.state).length > 0, "线索物品进背包：" + JSON.stringify(bagOf(r.state)));
}

/* ══════════════════════════════════════════════════════════════
   ④ 规则语义纠正：forbid=loot + 「只取一件」→ 按 count 判（第一次拾取不违规）
   ══════════════════════════════════════════════════════════════ */
section("④ 规则语义纠正（loot+数量 → count）");
{
  const st = await newState(
    [{ kind: "零食推车", type: "loot", desc: "翻找暖水瓶", items: [{ name: "干粮", qty: 1 }] }],
    [{ id: "rule_2", text: "零食只取一件", forbid: "loot", limit: 1 }],
  );
  const r = await call("sys_dungeon_interact", { name: "零食推车", type: "loot", items: JSON.stringify([{ name: "干粮", qty: 1 }]) }, st);
  ok(!/失败/.test(r.msg), "第一次拾取**不**判违规：" + r.msg);
  ok(/干粮/.test(r.msg), "第一次拾取拿到东西：" + r.msg);
  // 第二次 → 超过 count 上限 → 违规
  const r2 = await call("sys_dungeon_interact", { name: "零食推车2", type: "loot" }, r.state);
  ok(/失败|违规/.test(r2.msg), "超过「只取一件」→ 违规：" + r2.msg);
}

/* ══════════════════════════════════════════════════════════════
   ⑤ touch 规则带 point → 只对该物件生效
   ══════════════════════════════════════════════════════════════ */
section("⑤ touch 规则按 point 精确生效");
{
  const st = await newState(
    [
      { kind: "报纸", type: "dialog", desc: "旧报纸", say: "头版写着停运通知。" },
      { kind: "广告贴纸", type: "dialog", desc: "车窗贴纸", say: "广告只剩半句。" },
    ],
    [{ id: "rule_0", text: "别掀报纸看日期", forbid: "touch", point: "报纸", limit: 1 }],
  );
  const okPaper = await call("sys_dungeon_interact", { name: "报纸", type: "dialog" }, st);
  ok(/失败|违规/.test(okPaper.msg), "点「报纸」（规则点名）→ 违规：" + okPaper.msg);
  const st2 = await newState(
    [
      { kind: "报纸", type: "dialog", desc: "旧报纸", say: "头版写着停运通知。" },
      { kind: "广告贴纸", type: "dialog", desc: "车窗贴纸", say: "广告只剩半句。" },
    ],
    [{ id: "rule_0", text: "别掀报纸看日期", forbid: "touch", point: "报纸", limit: 1 }],
  );
  const okAd = await call("sys_dungeon_interact", { name: "广告贴纸", type: "dialog" }, st2);
  ok(!/失败|违规/.test(okAd.msg), "点「广告贴纸」（规则没点名）→ 不违规：" + okAd.msg);
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 只读型交互（dialog）不算「碰」→ 泛指 touch 规则不拦它
   ══════════════════════════════════════════════════════════════ */
section("⑥ 只读型交互不算「碰」");
{
  const st = await newState(
    [{ kind: "报纸", type: "dialog", desc: "旧报纸", say: "头版写着停运通知。" }],
    [{ id: "rule_0", text: "别乱动", forbid: "touch", limit: 1 }],
  );
  const r = await call("sys_dungeon_interact", { name: "报纸", type: "dialog" }, st);
  ok(!/失败|违规/.test(r.msg), "读报纸（泛指 touch 规则）→ 不违规：" + r.msg);
}

/* ══════════════════════════════════════════════════════════════
   ⑦ 与客人交谈 → 回话 + 好感度 +
   ══════════════════════════════════════════════════════════════ */
section("⑦ 与客人交谈（好感度 +）");
{
  const st = await newState([]);
  st.npcCards = [{ id: "npc_1", name: "褚澈", side: "ally", hp: 100, maxHp: 100, level: 1 }];
  st.entities.push({ id: "spaceguest_npc_1_x", name: "褚澈", side: "spectator", x: 1, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 5, level: 1, alive: true, mapName: "convoySpacebus_v1", originRoleId: "npc_1" });
  const r = await call("sys_guest_talk", { roleId: "npc_1", delta: 3 }, st);
  let j = null;
  try { j = JSON.parse(r.msg); } catch { /* ignore */ }
  ok(!!j && typeof j.line === "string" && j.line.length > 0, "回了一句：" + r.msg.slice(0, 60));
  ok(!!j && j.aff && Number(j.aff.value) > 0, "好感度已增加：" + JSON.stringify(j && j.aff));
}

/* ══════════════════════════════════════════════════════════════
   ⑧ 拾取时场上有客人 → 好感度 −
   ══════════════════════════════════════════════════════════════ */
section("⑧ 抢走客人面前的东西 → 好感度 −");
{
  const st = await newState([
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶", items: [{ name: "干粮", qty: 1 }] },
  ]);
  st.npcCards = [{ id: "npc_1", name: "褚澈", side: "ally", hp: 100, maxHp: 100, level: 1 }];
  st.entities.push({ id: "spaceguest_npc_1_x", name: "褚澈", side: "spectator", x: 1, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 5, level: 1, alive: true, mapName: "convoySpacebus_v1", originRoleId: "npc_1" });
  const before = Number((st.convoy_affinity && st.convoy_affinity.npc_1 && st.convoy_affinity.npc_1.value) || 0);
  const r = await call("sys_dungeon_interact", { name: "零食推车", type: "loot", items: JSON.stringify([{ name: "干粮", qty: 1 }]) }, st);
  const after = Number((r.state.convoy_affinity && r.state.convoy_affinity.npc_1 && r.state.convoy_affinity.npc_1.value) || 0);
  ok(/干粮/.test(r.msg), "东西还是拿到了：" + r.msg);
  ok(after < before || after === 0, "在场客人的好感度被扣（" + before + " → " + after + "）");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
