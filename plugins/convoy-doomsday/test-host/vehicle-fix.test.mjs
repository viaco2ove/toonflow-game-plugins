/**
 * vehicle-fix.test.mjs —— 2026-12-13 载具三修复回归测试（entry.js 级确定性）
 *
 * 覆盖用户报障：
 *   ① 耐久-1（永久）物品在载具货舱使用 → 货舱不应扣（宿主 useBagItem dur<0 不扣物品）
 *   ② 下车后载具飘走 → 宿主 step() 对 vehicle 实体强制 vx/vy=0（不积分漂移）
 *   ③ 再次召唤「召唤不出来但提示在身旁」→ convoy_vehicle_summon 幂等分支改为吸附回召唤点
 *
 * 运行：node test-host/vehicle-fix.test.mjs
 */
import { handle_action } from "../entry.js";

/* ── 迷你断言框架 ─────────────────────────────────── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function eq(a, b, msg) { ok(a === b, `${msg}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`); }
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 58 - t.length))); }

/* ── 假宿主 ───────────────────────────────────────── */
const pluginDataStore = new Map();
const context = {
  pluginId: "com.toonflow.convoy-doomsday",
  pluginDir: ".",
  manifest: {},
  userId: 1,
  sessionId: "vehicle-fix-test",
  roles: [],
  worldName: "",
  tsApi: {
    pluginData: {
      get: async (k) => pluginDataStore.get(k),
      set: async (k, v) => { pluginDataStore.set(k, v); },
      list: async () => Array.from(pluginDataStore.keys()),
      remove: async (k) => { pluginDataStore.delete(k); },
    },
    agent: { run: async () => ({ ok: true, output: "{}" }) },
  },
};

async function call(action, params, state) {
  const r = await handle_action(action, params || {}, state, context);
  return { msg: r.response || "", state: r.state || state, code: r.code };
}

function newState(opts = {}) {
  const px = opts.px ?? 0, py = opts.py ?? 0;
  const st = {
    phase: "playing", version: 3, tick: 0,
    world: { w: 3000, h: 3000 },
    roles: [], selections: { participants: [], spectators: [], enemies: [] },
    entities: [
      { id: "p1", name: "玩家", side: "player", x: px, y: py, vx: 0, vy: 0,
        hp: 1000, maxHp: 1000, atk: 30, level: 1, mp: 100, maxMp: 100,
        facing: 0, cooldown: 0, alive: true },
    ],
    floaters: [], vfx: [], rangeIndicators: [],
    skills: [], items: [], chests: [], potions: [],
    events: [], drops: [], money: 0, exp: 0, kills: 0, skillPage: 0, itemPage: 0,
    playerCard: {}, skillMeta: {}, bagMeta: {}, bagOrder: [], itemMeta: {},
    quests: {}, questBoard: [], npcCards: [], partyIds: [], regions: [],
  };
  return st;
}

/* ══════════════════════════════════════════════════════
   ① 永久品使用：宿主侧不扣物品（useBagItem dur<0 分支）
   ══════════════════════════════════════════════════════ */
section("1. 永久品（durability=-1）使用不扣数量");
{
  const st = newState();
  st.playerCard = { items: ["飞剑"] };
  st.itemMeta = { "飞剑": {
    power: 0, cost: 0, cd: 0, type: "heal", range: "melee", lv: 1, buff_type: "",
    durability: -1, durabilityLeft: -1, attribute_type: "", attribute_value: 0,
    quantity: 1, description: "永久品", attack_shape: "circle",
  } };
  const before = st.playerCard.items.join("|");
  const r1 = await call("sys_use_item", { name: "飞剑" }, st);
  ok(/使用/.test(r1.msg), `使用成功（${r1.msg.slice(0, 24)}）`);
  eq(st.playerCard.items.join("|"), before, "dur<0 使用后背包数量不变（永久）");

  // 对照组：durability=0 的一次性品用一次 count-1
  const st2 = newState();
  st2.playerCard = { items: ["干粮"] };
  st2.itemMeta = { "干粮": {
    power: 0, cost: 0, cd: 0, type: "heal", range: "melee", lv: 1, buff_type: "",
    durability: 0, durabilityLeft: 0, attribute_type: "", attribute_value: 0,
    quantity: 1, description: "", attack_shape: "circle",
  } };
  await call("sys_use_item", { name: "干粮" }, st2);
  ok(!st2.playerCard.items.join("|").includes("干粮"), "dur=0 一次性品用一次即消耗（对照组）");
}

/* ══════════════════════════════════════════════════════
   ② 载具 vx/vy 污染 → step() 积分阶段清零（不飘走）
   ══════════════════════════════════════════════════════ */
section("2. 载具实体 vx/vy 被污染 → step 积分不动（下车后不飘走）");
{
  const st = newState();
  st.entities.push({
    id: "veh_fly", side: "vehicle", name: "飞剑",
    x: 5, y: 5, vx: 3.7, vy: -2.9,          // 模拟被污染的速度
    hp: 70, maxHp: 70, atk: 24, def: 6, level: 1, facing: 90, alive: true,
  });
  for (let i = 0; i < 30; i++) await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st);
  const veh = st.entities.find((e) => e.id === "veh_fly");
  ok(veh, "载具实体存活");
  eq(veh.vx, 0, "vx 被清零");
  eq(veh.vy, 0, "vy 被清零");
  ok(Math.abs(veh.x - 5) < 0.01 && Math.abs(veh.y - 5) < 0.01,
    `30 tick 后载具仍在原地（x=${veh.x.toFixed(3)} y=${veh.y.toFixed(3)}，不飘走）`);
}

/* ══════════════════════════════════════════════════════
   ③ 再次召唤：幂等分支吸附回召唤点（不再假成功）
   ══════════════════════════════════════════════════════ */
section("3. 再次召唤 → 已存在的车吸附回玩家身边");
{
  const st = newState();
  // 第一次召唤：车出现在玩家旁 (1.6, 1.2)
  await call("convoy_vehicle_summon", {
    vehicleId: "fly", name: "飞剑",
    x: 1.6, y: 1.2, hp: 70, hpMax: 70, mp: 30, mpMax: 30, atk: 24, def: 6, level: 1,
  }, st);
  const v1 = st.entities.find((e) => e.id === "veh_fly");
  ok(v1, "首次召唤 → 车在场上");
  eq(v1.x, 1.6, "首次召唤落点 x");
  // 模拟车飘远/残留：手动挪到 80m 外
  v1.x = 80; v1.y = -60;
  // 第二次召唤（同 id）：必须把车拉回新召唤点，而不是无声 break
  await call("convoy_vehicle_summon", {
    vehicleId: "fly", name: "飞剑",
    x: 2.0, y: 2.0, hp: 70, hpMax: 70,
  }, st);
  const cnt = st.entities.filter((e) => e.id === "veh_fly").length;
  eq(cnt, 1, "重复召唤不产生双车");
  const v2 = st.entities.find((e) => e.id === "veh_fly");
  eq(v2.x, 2.0, "第二次召唤把车吸附回召唤点 x");
  eq(v2.y, 2.0, "第二次召唤把车吸附回召唤点 y");
  eq(v2.alive, true, "吸附时复活（丢失态车可召回）");
  eq(v2.vx, 0, "吸附时清 vx（不继续飘）");
}

/* ══════════════════════════════════════════════════════
   ④ 下车（board off）后乘车吸附停用 → 车停在最后位置
   ══════════════════════════════════════════════════════ */
section("4. 下车后载具停驻（ride=null 不再吸附）");
{
  const st = newState();
  st.entities.push({
    id: "veh_x", side: "vehicle", name: "座驾",
    x: 1.6, y: 1.2, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 15, def: 10, level: 1, facing: 90, alive: true,
  });
  await call("convoy_vehicle_board", { op: "on", mode: "drive", vehicleId: "x" }, st);
  await call("tick", { player: { x: 3, y: 3, facing: 0 } }, st);
  let veh = st.entities.find((e) => e.id === "veh_x");
  ok(Math.abs(veh.x - 3) < 0.01, "骑乘态车吸附玩家位姿（x≈player.x）");
  await call("convoy_vehicle_board", { op: "off" }, st);
  await call("tick", { player: { x: 8, y: 8, facing: 0 } }, st);
  veh = st.entities.find((e) => e.id === "veh_x");
  ok(Math.abs(veh.x - 3) < 0.01,
    `下车后玩家走开，车留在原位（x=${veh.x.toFixed(3)} ≠ 8，不跟也不飘）`);
}

/* ── 汇总 ─────────────────────────────────────────── */ console.log("\n" + "═".repeat(64));
console.log(`总计 ${passed + failures.length} 项断言，FAIL ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("全部通过 ✅");
