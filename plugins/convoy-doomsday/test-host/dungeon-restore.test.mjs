/**
 * dungeon-restore.test.mjs —— 副本内刷新/重进的状态复原（2026-12-21）
 * ================================================================
 * 实测（部署机）：玩家在副本「鎏金天鹅咖啡馆」里刷新页面 →
 *   · HUD 还挂着「鎏金天鹅咖啡馆（空间）」，可玩家其实站在**路段1**；
 *   · 宿主的 dungeonContext 还在、levelName 却被前端上报的默认路段覆盖；
 *   · 副本实体（dungeon_*）与被邀请的客人（spaceguest_*）被 start 的 s.entities=[] 清空。
 *
 * 根因与修法：
 *   ① 宿主 start 采用前端上报的 levelName → 副本期间必须以副本关卡为准；
 *   ② start 清空实体 → 副本实体/客人要按上下文里的存档（spawns / guests）复原；
 *   ③ 复原后下发传送 → 前端读档注册副本地图后切回副本关卡。
 *
 * 本测试钉住修复后的行为。
 * 运行：node test-host/dungeon-restore.test.mjs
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
  key: "convoyDungeonGen_restore_1",
  levelName: "convoyDungeonGen_restore_1",
  kind: "space",
  title: "鎏金天鹅咖啡馆",
  spec: { title: "鎏金天鹅咖啡馆", weather: "晴", time: "昼", entrance: { x: 3, y: 2 } },
  spawns: [
    { kind: "enemy", id: "e1", name: "副本怪", x: 20, y: 3, hp: 80, atk: 12, level: 4 },
  ],
  entrance: { x: 3, y: 2 },
};

/* ══════════════════════════════════════════════════════════════
   ① 进副本 → 上下文里存下关卡名 / spawns
   ══════════════════════════════════════════════════════════════ */
section("① 副本上下文存下关卡名与 spawns");
{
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
  const r = await handle_action("sys_dungeon_enter", DUNGEON, st, context);
  const s = r.state;
  ok(!!s.dungeonContext, "已进入副本");
  ok(s.dungeonContext.levelName === DUNGEON.key, "上下文存了关卡名：" + s.dungeonContext.levelName);
  ok(Array.isArray(s.dungeonContext.spawns) && s.dungeonContext.spawns.length === 1, "上下文存了 spawns");
  ok(s.entities.some((e) => String(e.id).startsWith("dungeon_")), "副本怪已落地");
}

/* ══════════════════════════════════════════════════════════════
   ② 邀请客人 → 客人名单进上下文
   ══════════════════════════════════════════════════════════════ */
section("② 客人名单进副本上下文");
{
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
  const r = await handle_action("sys_space_invite", { roleId: "npc_1" }, st, context);
  // ★ 邀请是**两段式**（受理即回执，后台跑 agent）→ 等后台落地
  await new Promise((res) => setTimeout(res, 800));
  const s = st;
  ok(Array.isArray(s.dungeonContext.guests) && s.dungeonContext.guests.length === 1, "客人名单已记录");
  ok(s.entities.some((e) => String(e.originRoleId || "") === "npc_1"), "客人实体在场");
}

/* ══════════════════════════════════════════════════════════════
   ③ ★ 在副本里刷新（start）→ 关卡仍是副本、实体与客人都复原
   ══════════════════════════════════════════════════════════════ */
section("③ 副本内刷新：关卡/实体/客人都复原");
{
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
  // 刷新：前端开局上报的是**默认路段关卡**
  const r = await handle_action("start", { selections: {}, levelName: "convoySeg1" }, st, context);
  const s = r.state;
  ok(s.levelName === DUNGEON.key, "关卡仍是副本关卡：" + s.levelName);
  ok(!!s.dungeonContext, "副本上下文还在");
  ok(s.entities.some((e) => String(e.id).startsWith("dungeon_")), "副本怪已复原");
  ok(s.entities.some((e) => String(e.originRoleId || "") === "npc_1"), "客人已复原");
  const me = s.entities.find((e) => e.side === "player");
  ok(!!me && me.x === 3 && me.y === 2, "玩家落回副本入口：" + (me ? `${me.x},${me.y}` : "无"));
  ok(!!s.teleportTarget && s.teleportTarget.mapName === DUNGEON.key, "已下发切回副本的传送");
}

console.log("\n" + "═".repeat(56));
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("全部通过 ✔");
