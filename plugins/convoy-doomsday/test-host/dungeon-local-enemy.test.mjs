/**
 * dungeon-local-enemy.test.mjs —— 副本内不得混入路段的入侵种野怪（2026-12-21）
 * ================================================================
 * 用户实测：进副本「鎏金天鹅咖啡馆」后，场上出现雪嵌影 / 霜喉 / 雪骨蠕（localmob_fresh_*）
 *           并追杀玩家。
 *
 * 根因链：
 *   ① 前端每拍把 state.entities 里的**路段怪**（localmob_fresh_* / zone_ / mapmob_）
 *      连同 localEnemies 清单上报给宿主；
 *   ② 宿主 applyLocalEnemies() **无副本感知** → 无条件按清单重建敌怪表
 *      → 路段怪被重建进副本（副本的敌怪权威其实是 sys_dungeon_enter 落地的 dungeon_* 实体）。
 *   ③ 前端合并基准也把这些路段怪当「客户端权威怪」保留 → 屏幕上继续看得见。
 *
 * 本测试钉住修复后的行为：
 *   - 路段里：localEnemies 上报照常收编（不能把正常玩法改坏）；
 *   - 副本里：即便前端仍在上报同一份清单，宿主也**不收**，且清掉已混入的本地怪；
 *   - 副本自己的怪（dungeon_*）不受影响。
 *
 * 运行：node test-host/dungeon-local-enemy.test.mjs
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
    agent: { run: async () => ({ output: { text: "" } }) },
  },
};

async function newState() {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 20;
  st.levelName = "convoySeg3";
  st.startMapName = "convoySeg3";
  // ★ 与真实前端对齐：_levelAt = 当前关卡（否则首个 tick 会触发 handleLevelChange 清实体）
  st._levelAt = "convoySeg3";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 50, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
  ];
  st.aiManagedIds = [];
  st.npcCards = [];
  return st;
}

/** 前端上报的本地敌怪清单（路段的入侵种 + 本图 Tiled 怪） */
const LOCAL_LIST = [
  { id: "localmob_fresh_abc_1", name: "雪嵌影", side: "enemy", x: 54, y: 6, hp: 38, maxHp: 38, atk: 8, level: 2, alive: true },
  { id: "mapmob_12_1700000000000", name: "霜喉", side: "enemy", x: 56, y: 6, hp: 40, maxHp: 40, atk: 9, level: 2, alive: true },
];

const tickWithLocal = (st) => handle_action(
  "tick",
  { player: { x: 50, y: 5, facing: 0 }, localEnemies: { epoch: 7, bounds: { lx: 29, ly: 19 }, list: LOCAL_LIST } },
  st,
  context,
);

const DUNGEON = {
  key: "convoyDungeon9",
  levelName: "convoyDungeon9",
  kind: "story",
  title: "鎏金天鹅咖啡馆",
  spec: { title: "鎏金天鹅咖啡馆", weather: "晴", time: "昼", entrance: { x: 3, y: 2 } },
  spawns: [
    { kind: "enemy", id: "e1", name: "副本怪", x: 20, y: 3, hp: 80, atk: 12, level: 4 },
  ],
  entrance: { x: 3, y: 2 },
};

/* ══════════════════════════════════════════════════════════════
   ① 路段里：本地怪照常收编（别把正常玩法改坏）
   ══════════════════════════════════════════════════════════════ */
section("① 路段里本地怪照常收编");
{
  const st = await newState();
  const r = await tickWithLocal(st);
  const s = r.state;
  const ids = (s.entities || []).map((e) => String(e.id));
  ok(ids.includes("localmob_fresh_abc_1"), "入侵种被收编进宿主敌怪表");
  ok(ids.includes("mapmob_12_1700000000000"), "本图 Tiled 怪被收编");
}

/* ══════════════════════════════════════════════════════════════
   ② 进副本：路段怪被 park，不在副本里
   ══════════════════════════════════════════════════════════════ */
section("② 进副本后路段怪不在副本里");
{
  const st = await newState();
  await tickWithLocal(st);
  const r = await handle_action("sys_dungeon_enter", DUNGEON, st, context);
  const s = r.state;
  const ids = (s.entities || []).map((e) => String(e.id));
  ok(!!s.dungeonContext, "已进入副本");
  ok(!ids.includes("localmob_fresh_abc_1"), "入侵种没跟进副本");
  ok(!ids.includes("mapmob_12_1700000000000"), "本图 Tiled 怪没跟进副本");
  ok(ids.some((id) => id.startsWith("dungeon_")), "副本自己的怪在：" + ids.join(","));
}

/* ══════════════════════════════════════════════════════════════
   ③ ★ 核心：副本期间前端仍上报同一份清单 → 宿主也**不收**
   ══════════════════════════════════════════════════════════════ */
section("③ 副本期间上报同一份路段怪清单 → 宿主不收编");
{
  const st = await newState();
  await tickWithLocal(st);
  const r0 = await handle_action("sys_dungeon_enter", DUNGEON, st, context);
  // 前端这一拍还在把路段怪清单发过来（前端状态里它们还没被清掉）
  const r = await tickWithLocal(r0.state);
  const s = r.state;
  const ids = (s.entities || []).map((e) => String(e.id));
  ok(!ids.includes("localmob_fresh_abc_1"), "入侵种没被重建进副本：" + ids.join(","));
  ok(!ids.includes("mapmob_12_1700000000000"), "Tiled 怪没被重建进副本");
  ok(ids.some((id) => id.startsWith("dungeon_")), "副本自己的怪还在");
  ok((s.entities || []).some((e) => e.side === "player"), "玩家还在副本里");
}

/* ══════════════════════════════════════════════════════════════
   ④ 退出副本：路段怪回到原路段（parked 回填）
   ══════════════════════════════════════════════════════════════ */
section("④ 退出副本后路段怪回到原路段");
{
  const st = await newState();
  await tickWithLocal(st);
  const r0 = await handle_action("sys_dungeon_enter", DUNGEON, st, context);
  const r1 = await handle_action("sys_dungeon_exit", { key: "convoyDungeon9" }, r0.state, context);
  const s = r1.state;
  const ids = (s.entities || []).map((e) => String(e.id));
  ok(!s.dungeonContext, "已退出副本");
  ok(ids.includes("localmob_fresh_abc_1"), "入侵种回到原路段");
}

console.log("\n" + "═".repeat(56));
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("全部通过 ✔");
