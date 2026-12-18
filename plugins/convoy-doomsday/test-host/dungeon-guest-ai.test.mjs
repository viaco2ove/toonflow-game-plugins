/**
 * dungeon-guest-ai.test.mjs —— 空间副本里「被邀请的客人」能否被 AI 托管驱动（2026-12-17）
 * ================================================================
 * 用户实测：「开 AI 托管看看角色会不会与用户交互和场景进行交互」→ 角色站着不动。
 * 根因链（三个真缺陷，本测试钉住修复后的行为）：
 *   ① 临时实体 id = spaceguest_<roleId>_<ts>，而托管名单按**角色 id** 存 → 不匹配
 *      → 修复：实体记 originRoleId，托管判定同时匹配 originRoleId
 *   ② 托管驱动分支原本在 enemies.forEach 里 → **只驱动敌方**，客人（spectator）不被驱动
 *      → 修复：补「非敌对托管实体」分支（按 _aiMoveTo 移动，aiState=managed）
 *   ③ 前端 enableAI 找不到临时实体（id ≠ 角色 id）→ 建在假实体上
 *      → 修复：按 originRoleId 找场上实体
 *
 * 运行：node test-host/dungeon-guest-ai.test.mjs（需 node ≥18）
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 50 - t.length))); }

const ctx = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 100, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: true, output: { text: "{}" } }) },
  },
};

/* ══════════════════════════════════════════════════════════════
   ① 被邀请的客人（spectator + originRoleId）能被托管驱动
   ══════════════════════════════════════════════════════════════ */
section("① 客人被 AI 托管驱动（originRoleId 匹配 + 非敌对分支）");
{
  const init = await handle_action("init", {}, {}, ctx);
  const s = init.state;
  s.phase = "playing";
  s.tick = 100;
  s.levelName = "convoyDungeonGen_test";
  s.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test" },
    // ★ 被邀请进空间副本的客人：side=spectator，id ≠ 角色 id，但记了 originRoleId
    { id: "spaceguest_npc_1_abc", name: "褚澈", side: "spectator", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 5, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test", originRoleId: "npc_1" },
  ];
  s.dungeonContext = { key: "convoyDungeonGen_test", kind: "space", title: "锈壳夜巴", spec: {}, enteredAt: Date.now(), returnPoint: { fromLevel: "convoySeg1", fromX: 0, fromY: 0 } };
  // ★ 托管名单按**角色 id**（与 UI 勾选一致）
  s.aiManagedIds = ["npc_1"];
  // 前端 AI 决策给的移动目标
  const g = s.entities.find((e) => e.id === "spaceguest_npc_1_abc");
  g._aiMoveTo = { x: 6, y: 0 };
  g._aiMoveToTick = s.tick;
  const before = { x: g.x, y: g.y };
  const r = await handle_action("tick", { player: { x: 0, y: 0, facing: 0 } }, s, ctx);
  const g2 = r.state.entities.find((e) => e.id === "spaceguest_npc_1_abc");
  ok(!!g2, "客人实体仍在");
  ok(g2.aiState === "managed", "aiState=managed（托管生效）：" + g2.aiState);
  ok(Math.hypot(g2.x - before.x, g2.y - before.y) > 0.2, "按 _aiMoveTo 移动了：" + before.x + "→" + Math.round(g2.x * 100) / 100);
}

/* ══════════════════════════════════════════════════════════════
   ② 未托管的客人不受影响（不乱跑）
   ══════════════════════════════════════════════════════════════ */
section("② 未托管的客人不动");
{
  const init = await handle_action("init", {}, {}, ctx);
  const s = init.state;
  s.phase = "playing";
  s.tick = 100;
  s.levelName = "convoyDungeonGen_test";
  s.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test" },
    { id: "spaceguest_npc_2_abc", name: "铁狮", side: "spectator", x: 3, y: 3, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 5, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test", originRoleId: "npc_2" },
  ];
  s.dungeonContext = { key: "convoyDungeonGen_test", kind: "space", title: "锈壳夜巴", spec: {}, enteredAt: Date.now(), returnPoint: { fromLevel: "convoySeg1", fromX: 0, fromY: 0 } };
  s.aiManagedIds = ["npc_1"];        // 只托管别人
  const g = s.entities.find((e) => e.id === "spaceguest_npc_2_abc");
  g._aiMoveTo = { x: 9, y: 9 };
  g._aiMoveToTick = s.tick;
  const before = { x: g.x, y: g.y };
  const r = await handle_action("tick", { player: { x: 0, y: 0, facing: 0 } }, s, ctx);
  const g2 = r.state.entities.find((e) => e.id === "spaceguest_npc_2_abc");
  // ★ 注意：spectator 仍会走「队友跟随」逻辑（会移动）→ 这里断言的不是「不动」，
  //   而是「没有被托管分支接管」（aiState 不是 managed）。
  ok(g2.aiState !== "managed", "未被托管的客人没进入托管态（aiState=" + g2.aiState + "）");
}

/* ══════════════════════════════════════════════════════════════
   ③ 敌方托管仍按原逻辑（不受新分支影响）
   ══════════════════════════════════════════════════════════════ */
section("③ 敌方托管照旧（aiState=managed 且不被新分支跳过）");
{
  const init = await handle_action("init", {}, {}, ctx);
  const s = init.state;
  s.phase = "playing";
  s.tick = 100;
  s.levelName = "convoyDungeonGen_test";
  s.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test" },
    { id: "mob_x", name: "怪", side: "enemy", x: 5, y: 0, vx: 0, vy: 0, hp: 60, maxHp: 60, atk: 8, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test" },
  ];
  s.dungeonContext = { key: "convoyDungeonGen_test", kind: "story", title: "副本", spec: {}, enteredAt: Date.now(), returnPoint: { fromLevel: "convoySeg1", fromX: 0, fromY: 0 } };
  s.aiManagedIds = ["mob_x"];
  const e0 = s.entities.find((e) => e.id === "mob_x");
  e0._aiMoveTo = { x: 8, y: 0 };
  e0._aiMoveToTick = s.tick;
  const before = e0.x;
  const r = await handle_action("tick", { player: { x: 0, y: 0, facing: 0 } }, s, ctx);
  const e2 = r.state.entities.find((e) => e.id === "mob_x");
  ok(e2.aiState === "managed", "敌方 aiState=managed：" + e2.aiState);
  ok(Math.hypot(e2.x - before, e2.y) > 0.2, "敌方按 _aiMoveTo 移动：" + before + "→" + Math.round(e2.x * 100) / 100);
}

/* ══════════════════════════════════════════════════════════════
   ④ ai_command 按**角色 id** 下达时，宿主能命中客人实体（originRoleId 兜底）
   （2026-12-18：前端有时仍按角色 id 发指令 → 之前报「实体不在场上」→ 指令被丢弃）
   ══════════════════════════════════════════════════════════════ */
section("④ ai_command 用角色 id 也能命中 spaceguest（originRoleId 兜底）");
{
  const init = await handle_action("init", {}, {}, ctx);
  const s = init.state;
  s.phase = "playing";
  s.tick = 100;
  s.levelName = "convoyDungeonGen_test";
  s.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test" },
    { id: "spaceguest_npc_1_abc", name: "褚澈", side: "spectator", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 5, def: 0, level: 1, alive: true, mapName: "convoyDungeonGen_test", originRoleId: "npc_1" },
  ];
  s.dungeonContext = { key: "convoyDungeonGen_test", kind: "space", title: "锈漆末班巴士舱", spec: {}, enteredAt: Date.now(), returnPoint: { fromLevel: "convoySeg1", fromX: 0, fromY: 0 } };
  s.aiManagedIds = ["npc_1"];
  // ★ 用**角色 id** npc_1 下达 move（不是 spaceguest_… 的实体 id）
  const r = await handle_action("ai_command", { roleId: "npc_1", action: "move", x: 5, y: 0 }, s, ctx);
  const g = r.state.entities.find((e) => e.id === "spaceguest_npc_1_abc");
  ok(!!g && !!g._aiMoveTo, "按角色 id 下的 move 落到了客人实体上");
  ok(g && g._aiMoveTo && g._aiMoveTo.x === 5, "移动目标写入正确：" + JSON.stringify(g && g._aiMoveTo));
  // 再走一拍：托管分支应当把客人真的挪动
  const before = g ? g.x : 0;
  const r2 = await handle_action("tick", { player: { x: 0, y: 0, facing: 0 } }, r.state, ctx);
  const g2 = r2.state.entities.find((e) => e.id === "spaceguest_npc_1_abc");
  ok(g2 && g2.aiState === "managed", "客人 aiState=managed：" + (g2 && g2.aiState));
  ok(g2 && Math.hypot(g2.x - before, g2.y) > 0.2, "客人真的动了：" + Math.round(before * 100) / 100 + "→" + Math.round((g2 ? g2.x : 0) * 100) / 100);
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
