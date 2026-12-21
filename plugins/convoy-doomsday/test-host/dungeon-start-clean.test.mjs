/**
 * dungeon-start-clean.test.mjs —— 副本内 start / reattach / tick 的状态洁净性（2026-12-21）
 * ================================================================
 * 实测（部署机）：玩家在副本「鎏金天鹅咖啡馆」里刷新页面后，
 *   ① 副本里凭空出现 **25 只路段野怪**（mob_wood_ / mob_shore_ / mob_wild_ 等）：
 *      宿主 start 里无条件按**路段地图**铺了 6 个野区的怪 → 副本变成「咖啡厅里 25 只哥布林」，
 *      它们按内置 FSM 追人 → 又回到「副本内被追杀」；
 *   ② 客人名单被前端**空名单**覆盖（前端那份副本档没存客人）→ 刷新/start 后客人凭空消失；
 *   ③ 副本期间前端上报的路段关卡名会把宿主 levelName 覆盖成路段 → 副本上下文成孤儿。
 *
 * 本测试钉住修复后的行为。运行：node test-host/dungeon-start-clean.test.mjs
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
  playerCard: { money: 1000, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: {
      run: async () => ({ ok: true, output: { text: JSON.stringify({ agree: true, reply: "走吧，正好想找个地方歇脚。" }) } }),
    },
  },
};

const DUNGEON = {
  key: "convoyDungeonGen_clean_1",
  levelName: "convoyDungeonGen_clean_1",
  kind: "space",
  title: "鎏金天鹅咖啡馆",
  spec: { title: "鎏金天鹅咖啡馆", weather: "晴", time: "昼", entrance: { x: 3, y: 2 } },
  spawns: [
    { kind: "enemy", id: "e1", name: "副本怪", x: 20, y: 3, hp: 80, atk: 12, level: 4 },
  ],
  entrance: { x: 3, y: 2 },
};

/** 造一个「已在副本里、客人已邀请」的状态 */
async function makeDungeonState() {
  const init = await handle_action("init", {}, {}, context);
  const st = init.state;
  st.phase = "playing";
  st.tick = 10;
  st.levelName = "convoySeg1";
  st._levelAt = "convoySeg1";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 10, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg1" },
  ];
  st.npcCards = [{ id: "npc_1", name: "褚澈", side: "ally", hp: 100, maxHp: 100, level: 1 }];
  await handle_action("sys_dungeon_enter", DUNGEON, st, context);
  await handle_action("sys_space_invite", { roleId: "npc_1" }, st, context);
  await new Promise((res) => setTimeout(res, 800));
  return st;
}

/* ══════════════════════════════════════════════════════════════
   ① 副本内 start（刷新）→ 不得铺路段野区的怪
   ══════════════════════════════════════════════════════════════ */
section("① 副本内 start：不铺路段野怪");
{
  const st = await makeDungeonState();
  const r = await handle_action("start", { selections: {}, levelName: "convoySeg1" }, st, context);
  const s = r.state;
  const regionMobs = s.entities.filter((e) => String(e.id || "").startsWith("mob_"));
  ok(regionMobs.length === 0, "副本内没有路段野区的怪（mob_* 数量 = " + regionMobs.length + "）");
  const enemies = s.entities.filter((e) => e.side === "enemy");
  ok(enemies.length === 1 && String(enemies[0].id).startsWith("dungeon_"), "只有副本自己的怪（" + enemies.map((e) => e.id).join(",") + "）");
  ok(s.levelName === DUNGEON.key, "关卡仍是副本：" + s.levelName);
  ok(s.entities.some((e) => String(e.originRoleId || "") === "npc_1"), "客人已复原");
}

/* ══════════════════════════════════════════════════════════════
   ② reattach 带空名单 → 宿主名单不能被清空
   ══════════════════════════════════════════════════════════════ */
section("② reattach 空名单不覆盖宿主名单");
{
  const st = await makeDungeonState();
  const before = st.dungeonContext.guests.length;
  await handle_action("sys_dungeon_reattach", { key: DUNGEON.key, guests: [], spawns: [] }, st, context);
  ok(st.dungeonContext.guests.length === before, "客人名单未被空数组覆盖（" + st.dungeonContext.guests.length + "）");
  ok(st.dungeonContext.spawns.length === 1, "spawns 未被空数组覆盖（" + st.dungeonContext.spawns.length + "）");
  ok(st.entities.some((e) => String(e.originRoleId || "") === "npc_1"), "客人实体仍在");
}

/* ══════════════════════════════════════════════════════════════
   ③ 副本期间前端上报路段关卡名 → 宿主不采纳
   ══════════════════════════════════════════════════════════════ */
section("③ 副本期间不采纳前端的路段关卡名");
{
  const st = await makeDungeonState();
  await handle_action("tick", { levelName: "convoySeg1" }, st, context);
  ok(st.levelName === DUNGEON.key, "levelName 仍是副本：" + st.levelName);
  await handle_action("tick", { levelName: DUNGEON.key }, st, context);
  ok(st.levelName === DUNGEON.key, "副本关卡名照常采纳");
}

console.log("\n" + "═".repeat(56));
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("全部通过 ✔");
