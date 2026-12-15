/**
 * dungeon-enter-exit.test.mjs —— 副本进入 / 退出（宿主侧状态流转，M1a）
 * ================================================================
 * 覆盖 md/curr_design/convoy-doomsday/副本/副本设计.详细.md §6.3~§6.6 的宿主侧口径：
 *   ① 进入副本 → 记回程锚点（原关卡 + 原坐标 + 载具原坐标）
 *   ② 关卡切到副本 + 下发 teleportTarget（前端据此 switchLevel）
 *   ③ **队友不跟随** → 组队角色被停到原图，不进副本
 *   ④ **载具不限制** → 载具随队进副本（宿主权威实体不能丢）
 *   ⑤ 副本内容落地（敌怪 / NPC 变成实体）→ 离开时整体清理
 *   ⑥ 退出副本 → 回到**原坐标**、队友回原图且坐标不变、载具落回原坐标
 *   ⑦ 防嵌套 → 已在副本里再进 → 拒绝
 *
 * 运行：node test-host/dungeon-enter-exit.test.mjs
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
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 50, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
    { id: "npc_2", name: "铁狮", side: "ally", x: 60, y: 5, vx: 0, vy: 0, hp: 2200, maxHp: 2200, atk: 20, level: 3, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
    { id: "veh_1", name: "皮卡", side: "vehicle", x: 52, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 15, level: 1, facing: 90, cooldown: 0, alive: true, mapName: "convoySeg3" },
  ];
  st.partyIds = ["npc_2"];
  st.aiManagedIds = [];
  st.npcCards = [{ id: "npc_2", name: "铁狮", side: "ally", hp: 2200, maxHp: 2200, level: 3, x: 60, y: 5, onMap: true }];
  return st;
}

const DUNGEON = {
  key: "convoyDungeon7",
  levelName: "convoyDungeon7",
  kind: "story",
  title: "塌方隧道·第二层",
  spec: { title: "塌方隧道·第二层", weather: "阴", time: "夜", entrance: { x: 3, y: 2 } },
  spawns: [
    { kind: "enemy", id: "e1", name: "隧道怪", x: 20, y: 3, hp: 80, atk: 12, level: 4 },
    { kind: "enemy", id: "e2", name: "隧道怪", x: 26, y: 3, hp: 80, atk: 12, level: 4 },
    { kind: "npc", id: "npc_9", name: "幸存者", x: 8, y: 4, side: "spectator", hp: 60 },
  ],
  entrance: { x: 3, y: 2 },
};

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 进入副本：回程锚点 + 关卡切换 + 落点指令
   ══════════════════════════════════════════════════════════════ */
section("① 进入副本");
{
  const st = await newState();
  const r = await call("sys_dungeon_enter", DUNGEON, st);
  const s = r.state;
  ok(/已进入/.test(r.msg), "回执：" + r.msg);
  const dc = s.dungeonContext;
  ok(!!dc && dc.key === "convoyDungeon7", "写下 dungeonContext");
  ok(dc.returnPoint.fromLevel === "convoySeg3", "回程锚点记了原关卡：" + dc.returnPoint.fromLevel);
  ok(dc.returnPoint.fromX === 50 && dc.returnPoint.fromY === 5, "回程锚点记了原坐标：" + dc.returnPoint.fromX + "," + dc.returnPoint.fromY);
  ok(dc.returnPoint.segKey === "3", "回程锚点记了路段 key：" + dc.returnPoint.segKey);
  ok(Array.isArray(dc.returnPoint.vehicles) && dc.returnPoint.vehicles[0].id === "veh_1", "回程锚点记了载具");
  ok(s.levelName === "convoyDungeon7", "关卡切到副本：" + s.levelName);
  ok(s._levelAt === "convoyDungeon7", "_levelAt 同步（否则旧图名会被写回）");
  ok(s._travelPending === true, "_travelPending 置位（切图完成前忽略旧图名上报）");
  const tp = s.teleportTarget;
  ok(!!tp && tp.mapName === "convoyDungeon7", "下发 teleportTarget → 副本关卡");
  ok(tp && tp.x === 3 && tp.y === 2, "落点用副本入口（" + (tp && tp.x) + "," + (tp && tp.y) + "）");
  const me = s.entities.find((e) => e.id === "player");
  ok(me && me.x === 3 && me.y === 2, "玩家实体被摆到入口");
}

/* ══════════════════════════════════════════════════════════════
   ② 队友不跟随
   ══════════════════════════════════════════════════════════════ */
section("② 队友不跟随");
{
  const st = await newState();
  const r = await call("sys_dungeon_enter", DUNGEON, st);
  const s = r.state;
  const ally = s.entities.find((e) => e.id === "npc_2");
  ok(!ally, "队友**没有**被带进副本");
  const parked = (s.parked && s.parked["convoySeg3"]) || [];
  ok(parked.some((e) => e.id === "npc_2"), "队友被停在原图 convoySeg3");
  const pp = parked.find((e) => e.id === "npc_2");
  ok(pp && pp.x === 60 && pp.y === 5, "队友原坐标保留：" + (pp && pp.x) + "," + (pp && pp.y));
}

/* ══════════════════════════════════════════════════════════════
   ③ 载具随行
   ══════════════════════════════════════════════════════════════ */
section("③ 载具随队进副本");
{
  const st = await newState();
  const r = await call("sys_dungeon_enter", DUNGEON, st);
  const s = r.state;
  const veh = s.entities.find((e) => e.id === "veh_1");
  ok(!!veh, "载具实体还在宿主表里（没被切图清掉）");
  ok(veh && veh.mapName === "convoyDungeon7", "载具 mapName 改成副本关卡");
  const parkedAll = Object.values(s.parked || {}).flat();
  ok(!parkedAll.some((e) => e.id === "veh_1"), "载具没有同时残留在 parked 里（不会双份）");
}

/* ══════════════════════════════════════════════════════════════
   ④ 副本内容落地
   ══════════════════════════════════════════════════════════════ */
section("④ 副本内容落地");
{
  const st = await newState();
  const r = await call("sys_dungeon_enter", DUNGEON, st);
  const s = r.state;
  const mobs = s.entities.filter((e) => String(e.id).startsWith("dungeon_convoyDungeon7_"));
  ok(mobs.length === 3, "3 个副本实体落地（实际 " + mobs.length + "）");
  const e1 = mobs.find((e) => String(e.id).endsWith("e1"));
  ok(e1 && e1.side === "enemy" && e1.hp === 80, "敌怪属性正确：" + (e1 && e1.name + " hp=" + e1.hp));
  const npc = mobs.find((e) => String(e.id).endsWith("npc_9"));
  ok(npc && npc.side === "spectator", "副本 NPC 阵营正确");
  ok(mobs.every((e) => e.isLocal === true), "副本实体标记 isLocal（不带到主轴）");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 退出副本：回原坐标 / 队友回来 / 载具回来 / 副本实体清空
   ══════════════════════════════════════════════════════════════ */
section("⑤ 退出副本回原位");
{
  const st = await newState();
  const r1 = await call("sys_dungeon_enter", DUNGEON, st);
  const s1 = r1.state;
  const r2 = await call("sys_dungeon_exit", {}, s1);
  const s = r2.state;
  ok(/已离开副本/.test(r2.msg), "回执：" + r2.msg);
  ok(s.dungeonContext === null || s.dungeonContext == null, "dungeonContext 已清");
  ok(s.levelName === "convoySeg3", "关卡切回原路段：" + s.levelName);
  const tp = s.teleportTarget;
  ok(!!tp && tp.mapName === "convoySeg3", "下发 teleportTarget → 原路段");
  ok(tp && tp.x === 50 && tp.y === 5, "落点是**原坐标**（" + (tp && tp.x) + "," + (tp && tp.y) + "）");
  const ally = s.entities.find((e) => e.id === "npc_2");
  ok(!!ally, "队友回到原图");
  ok(ally && ally.x === 60 && ally.y === 5, "队友坐标不变：" + (ally && ally.x) + "," + (ally && ally.y));
  const veh = s.entities.find((e) => e.id === "veh_1");
  ok(!!veh, "载具回到原图");
  ok(veh && veh.x === 52 && veh.y === 5, "载具落回原坐标：" + (veh && veh.x) + "," + (veh && veh.y));
  ok(!s.entities.some((e) => String(e.id).startsWith("dungeon_convoyDungeon7_")), "副本实体整体清理");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 防嵌套 + 退出后可再进
   ══════════════════════════════════════════════════════════════ */
section("⑥ 防嵌套");
{
  const st = await newState();
  const r1 = await call("sys_dungeon_enter", DUNGEON, st);
  const r2 = await call("sys_dungeon_enter", DUNGEON, r1.state);
  ok(/已经在副本里了/.test(r2.msg), "副本里再进被拒绝：" + r2.msg);
  ok(r2.state.levelName === "convoyDungeon7", "关卡没被二次改动");
  const r3 = await call("sys_dungeon_exit", {}, r2.state);
  ok(/已离开副本/.test(r3.msg), "退出后可正常离开");
  const r4 = await call("sys_dungeon_enter", DUNGEON, r3.state);
  ok(/已进入/.test(r4.msg), "退出后可以再进另一个副本");
}

/* ══════════════════════════════════════════════════════════════
   ⑦ 退出时的战利品结算 + 自定义回程坐标（前端知道原路段是否还在储存位）
   ══════════════════════════════════════════════════════════════ */
section("⑦ 结算与自定义回程点");
{
  const st = await newState();
  const r1 = await call("sys_dungeon_enter", DUNGEON, st);
  const r2 = await call("sys_dungeon_exit", { mapName: "convoySeg3", x: 88, y: 6, rewards: [{ name: "铜矿石", count: 2 }] }, r1.state);
  const s = r2.state;
  const tp = s.teleportTarget;
  ok(tp && tp.x === 88 && tp.y === 6, "按前端指定的回程坐标落点：" + (tp && tp.x) + "," + (tp && tp.y));
  const items = s.playerCard && s.playerCard.items;
  // 玩家背包的物品是「名字×数量」的字符串条目（不是对象）
  const hasOre = Array.isArray(items) && items.some((i) => typeof i === "string" ? i.includes("铜矿石") : i && i.name === "铜矿石");
  ok(hasOre, "战利品入包：" + JSON.stringify(items));
}

/* ══════════════════════════════════════════════════════════════
   ⑧ objectives 判定与奖励结算（宿主侧权威进度）
   ══════════════════════════════════════════════════════════════ */
section("⑧ objectives 结算");
{
  const spec = {
    title: "有目标的副本",
    objectives: [
      { type: "kill", count: 2, desc: "清掉守卫" },
      { type: "loot", count: 1, desc: "找到物资" },
    ],
    rewards: [{ name: "废铁零件", count: 3 }],
  };
  // ⑧a 目标未达成 → 不发副本奖励
  const st = await newState();
  const r1 = await call("sys_dungeon_enter", { ...DUNGEON, spec }, st);
  st.dungeonProgress = { kills: 1, chests: 0 };
  const r2 = await call("sys_dungeon_exit", {}, r1.state);
  ok(/目标未达成/.test(r2.msg), "未达成时提示：" + r2.msg);
  ok(/清掉守卫\(1\/2\)/.test(r2.msg), "回执带目标进度：" + r2.msg);
  const items = r2.state.playerCard && r2.state.playerCard.items;
  const got = Array.isArray(items) ? items.filter((i) => String(i).includes("废铁零件")).length : 0;
  ok(got === 0, "未达成 → 不发副本奖励（背包里没有废铁零件：" + JSON.stringify(items) + "）");

  // ⑧b 目标全部达成 → 发副本奖励
  const st2 = await newState();
  const r3 = await call("sys_dungeon_enter", { ...DUNGEON, spec }, st2);
  r3.state.dungeonProgress = { kills: 2, chests: 1 };
  const r4 = await call("sys_dungeon_exit", {}, r3.state);
  ok(/目标达成/.test(r4.msg), "达成时提示：" + r4.msg);
  const items2 = r4.state.playerCard && r4.state.playerCard.items;
  const got2 = Array.isArray(items2) ? items2.filter((i) => String(i).includes("废铁零件")).length : 0;
  ok(got2 > 0, "达成 → 副本奖励入包：" + JSON.stringify(items2));
  ok(r4.state.dungeonProgress === null || r4.state.dungeonProgress == null, "退出后进度清空");
}

/* ══════════════════════════════════════════════════════════════
   ⑨ 副本内击杀计数（tick 里死亡淡出结束的那一刻）
   ══════════════════════════════════════════════════════════════ */
section("⑨ 副本击杀计数");
{
  const st = await newState();
  const r1 = await call("sys_dungeon_enter", DUNGEON, st);
  const mob = r1.state.entities.find((e) => String(e.id).startsWith("dungeon_convoyDungeon7_e1"));
  ok(!!mob, "副本怪已落地");
  mob.deathMs = 100;                       // 下一拍淡出结束 → 记一次击杀
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, r1.state);
  const dp = r1.state.dungeonProgress;
  ok(dp && dp.kills >= 1, "副本击杀计数 +1（" + JSON.stringify(dp) + "）");
}

/* ══════════════════════════════════════════════════════════════
   ⑧ 敌怪挡外（2026-12-15 用户实测：进咖啡厅被野怪杀死）
   handleLevelChange 只丢本地怪前缀（mapmob_/localmob_/zone_/pfresh_），
   其它 side=enemy（敌对角色 / 旧版 mob_ 怪）会跟进副本 → 现在一律摘出，
   塞 parked[fromLevel]，退出副本时原样放回原路段。
   ══════════════════════════════════════════════════════════════ */
section("⑧ 敌怪挡外（非本地敌实体不跟进副本）");
{
  const st = await newState();
  // 路段上有三类敌方实体：旧版 mob_ 怪（非本地前缀）、敌对故事角色、本地 mapmob_ 怪
  st.entities.push(
    { id: "mob_r1_1", name: "荒野游荡者", side: "enemy", x: 70, y: 8, vx: 0, vy: 0, hp: 60, maxHp: 60, atk: 8, level: 2, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3", homeX: 70, homeY: 8, aiState: "idle" },
    { id: "npc_foe", name: "敌对商人", side: "enemy", x: 66, y: 6, vx: 0, vy: 0, hp: 200, maxHp: 200, atk: 15, level: 3, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
    { id: "mapmob_9_1727", name: "哥布林", side: "enemy", x: 68, y: 7, vx: 0, vy: 0, hp: 40, maxHp: 40, atk: 6, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
  );
  const r1 = await call("sys_dungeon_enter", DUNGEON, st);
  const s1 = r1.state;
  ok(r1.state.entities.every((e) => String(e.side) !== "enemy" || String(e.id).startsWith("dungeon_")),
    "进副本后场上只剩玩家/队友空间外实体与副本自己的怪（无外带敌怪）");
  ok(!s1.entities.some((e) => e.id === "mob_r1_1"), "旧版 mob_ 怪没跟进副本");
  ok(!s1.entities.some((e) => e.id === "npc_foe"), "敌对角色没跟进副本");
  const parked = s1.parked["convoySeg3"] || [];
  ok(parked.some((e) => e.id === "mob_r1_1") && parked.some((e) => e.id === "npc_foe"),
    "两类敌怪都停在原路段 parked（退出时放回）");

  // 退出副本 → 敌怪回到原路段
  const r2 = await call("sys_dungeon_exit", { mapName: "convoySeg3", x: 50, y: 5 }, s1);
  const s2 = r2.state;
  ok(s2.entities.some((e) => e.id === "mob_r1_1") && s2.entities.some((e) => e.id === "npc_foe"),
    "退出副本后敌怪回原路段");
  ok(!s2.entities.some((e) => String(e.id).startsWith("dungeon_convoyDungeon7_")), "副本实体照常清理");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
