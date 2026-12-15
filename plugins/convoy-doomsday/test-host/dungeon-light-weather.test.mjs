/**
 * dungeon-light-weather.test.mjs —— 物件状态规则（灯）+ 天气机制（v0.7.0）
 * ================================================================
 * ① 物件状态：进副本灌 init_state → toggle 开灯 → **state 规则判定：违规即失败**
 *    （物件不需要实体形象 —— 前端只显示状态文字；除非用 AI 实体形象替换）
 * ② 天气机制：夜袭（敌人攻击 +20%）/ 雨湿（玩家普攻 -15%）只对副本内生效
 * ③ 退出副本：天气与物件状态清空
 *
 * 运行：node test-host/dungeon-light-weather.test.mjs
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

async function newState(weather = "雾", time = "夜") {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoyDungeonWeird";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 100, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, mp: 100, maxMp: 100, atk: 20, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoyDungeonWeird" },
    { id: "e1", name: "异常实体", side: "enemy", x: 101.5, y: 0, vx: 0, vy: 0, hp: 500, maxHp: 500, atk: 10, level: 3, facing: 0, cooldown: 0, alive: true, mapName: "convoyDungeonWeird" },
  ];
  st.dungeonContext = {
    key: "convoyDungeonWeird",
    kind: "story",
    title: "诡夜回廊",
    spec: {
      weather, time,
      interact: [{ kind: "吊灯", desc: "拉绳开关就在旁边", action: "toggle", init_state: "off" }],
    },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  st.dungeonProgress = { kills: 0, chests: 0 };
  st.dungeonRules = [];
  st.dungeonExploreTargets = [];
  st.dungeonStoryStep = 0;
  st._dungeonEnteredAt = Date.now();
  // ★ 按天气/时段设置修正（与宿主 dungeonWeatherMods 同表）
  const mods = (() => {
    let pMul = 1, eMul = 1;
    if (/夜|深夜/.test(time)) eMul += 0.2;
    if (/雨/.test(weather)) pMul -= 0.15;
    if (/雾/.test(weather)) eMul -= 0.1;
    if (/雪/.test(weather)) pMul -= 0.1;
    if (/沙尘/.test(weather)) { pMul -= 0.1; eMul -= 0.1; }
    return { playerAtkMul: Math.max(0.5, pMul), enemyAtkMul: Math.max(0.5, eMul) };
  })();
  st.dungeonWeather = mods;
  st.dungeonPointStates = { convoyDungeonWeird: { 吊灯: "off" } };
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.money = 0;
  return st;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 物件状态：toggle + state 规则（别开灯）
   ══════════════════════════════════════════════════════════════ */
section("① 物件状态规则（别开灯）");
{
  const st = await newState();
  st.dungeonRules = [{ id: "r_light", text: "别开灯", forbid: "state", point: "吊灯", value: "on" }];

  // 初始状态 off → 开灯 → 违规失败
  ok(st.dungeonPointStates.convoyDungeonWeird["吊灯"] === "off", "初始状态：吊灯 = off");
  const r = await call("sys_dungeon_interact", { name: "吊灯", desc: "拉绳开关", action: "toggle" }, st);
  ok(/副本失败/.test(r.msg), "开灯 → 触发「别开灯」规则失败：" + r.msg);
  ok(!r.state.dungeonContext, "违规 → 副本上下文清空（被请出去）");
  ok(r.state.levelName === "convoySeg3", "送回原路段");

  // 没有这条规则时 → 开灯不失败，状态切换为 on
  const st2 = await newState();
  const r2 = await call("sys_dungeon_interact", { name: "吊灯", desc: "拉绳开关", action: "toggle" }, st2);
  ok(/点亮/.test(r2.msg), "无规则时开灯正常：" + r2.msg);
  ok(st2.dungeonPointStates.convoyDungeonWeird["吊灯"] === "on", "状态切到 on");

  // 再 toggle → 关灯
  const r3 = await call("sys_dungeon_interact", { name: "吊灯", desc: "拉绳开关", action: "toggle" }, st2);
  ok(/熄灭/.test(r3.msg), "再 toggle → 关灯：" + r3.msg);
  ok(st2.dungeonPointStates.convoyDungeonWeird["吊灯"] === "off", "状态切回 off");
}

/* ══════════════════════════════════════════════════════════════
   ② 天气机制：夜袭（敌人攻击 +20%）/ 雨湿（玩家普攻 -15%）
   ══════════════════════════════════════════════════════════════ */
section("② 天气修正只对副本内生效");
{
  // 夜：敌人打玩家 +20%（atk 10 → 12）
  const st = await newState("阴", "夜");
  const hpBefore = st.entities[0].hp;
  await call("tick", { player: { x: 100, y: 0, facing: 0 } }, st);
  const took = hpBefore - st.entities[0].hp;
  ok(took >= 11 && took <= 13, `夜袭：敌人打玩家 ${took}（atk10 × 1.2 = 12）`);

  // 雾：敌人打玩家 -10%（atk 10 → 9）——时段用正午，单变量对照（不叠加夜袭）
  const st2 = await newState("雾", "正午");
  const hp2 = st2.entities[0].hp;
  await call("tick", { player: { x: 100, y: 0, facing: 0 } }, st2);
  const took2 = hp2 - st2.entities[0].hp;
  ok(took2 >= 8 && took2 <= 10, `雾天：敌人打玩家 ${took2}（atk10 × 0.9 = 9）`);

  // 雨天玩家普攻 -15%：atk20 × 0.6 = 12 → ×0.85 ≈ 10
  const st3 = await newState("雨", "正午");
  const r3 = await call("attack", { targetId: "e1", player: { x: 100, y: 0, facing: 0 } }, st3);
  ok(/-\d+/.test(r3.msg), "雨中普攻回执：" + r3.msg);
  const dmg3 = parseInt((r3.msg.match(/-(\d+)/) || [])[1] || "0", 10);
  const expected3 = Math.max(1, Math.round(20 * 0.6 * 0.85));
  ok(dmg3 === expected3, `雨天普攻伤害 = ${dmg3}（期望 ${expected3} = 20×0.6×0.85）`);

  // 对照：晴天同属性 → 12（无修正）
  const st4 = await newState("晴", "正午");
  const r4 = await call("attack", { targetId: "e1", player: { x: 100, y: 0, facing: 0 } }, st4);
  const dmg4 = parseInt((r4.msg.match(/-(\d+)/) || [])[1] || "0", 10);
  ok(dmg4 === 12, `晴天普攻伤害 = 12（实际 ${dmg4}）`);
}

/* ══════════════════════════════════════════════════════════════
   ③ 退出副本：天气与物件状态清空
   ══════════════════════════════════════════════════════════════ */
section("③ 退出清空");
{
  const st = await newState("雨", "夜");
  ok(!!st.dungeonWeather, "（前置）副本内有天气修正");
  const r = await call("sys_dungeon_exit", {}, st);
  ok(r.state.dungeonWeather === null || r.state.dungeonWeather == null, "退出后天气修正清空");
  ok(r.state.dungeonPointStates === null || r.state.dungeonPointStates == null, "退出后物件状态清空");
  // 清空后敌人打玩家无修正（晴表）：atk10 全额
  r.state.levelName = "convoySeg3";
  r.state.entities = [
    ...r.state.entities,
    { id: "e9", name: "野怪", side: "enemy", x: 50.8, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
  ];
  r.state.entities.find((e) => e.side === "player").x = 50;
  r.state.entities.find((e) => e.side === "player").y = 5;
  const hp3 = r.state.entities.find((e) => e.side === "player").hp;
  await call("tick", { player: { x: 50, y: 5, facing: 0 } }, r.state);
  const took3 = hp3 - r.state.entities.find((e) => e.side === "player").hp;
  ok(took3 >= 8 && took3 <= 10, `副本外无天气修正（实际 ${took3} ≈ atk10）`);
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
