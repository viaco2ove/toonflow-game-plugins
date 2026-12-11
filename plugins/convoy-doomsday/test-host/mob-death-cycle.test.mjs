/**
 * mob-death-cycle.test.mjs —— 「杀不死的野怪」死亡链路复现测试
 * ====================================================
 * 复现 bug（md/curr_design/convoy-doomsday/bugs/杀不死的野怪.md）：
 *
 *  场景A（对照·普通怪 mapmob_）：打死 + 淡出窗口后 payload 停报 → 应死透
 *  场景B（入侵种 localmob_fresh_）：打死 + payload 继续报 alive=true/hp=满血
 *        （模拟前端那份从未死过）→ 是否满血僵尸复活 + 重复掉宝箱？
 *  场景C（面板召唤 mapnpc_pfresh_）：打死 + payload hp 跟宿主回推同步（淡出期 hp=0）
 *        → 是否被 clamp(…,1,maxHp) 重建成 1 血活怪（"回扣血/锁血"）？
 *
 * 运行：node test-host/mob-death-cycle.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 60 - t.length))); }

const context = {
  roles: [],
  worldName: "末日车队",
  tsApi: { pluginData: { get: async () => undefined, set: async () => {} } },
};
const PLAYER_ID = "player";

function mkState() {
  return {
    phase: "playing", version: 3, tick: 0,
    world: { w: 3000, h: 3000 }, spawn: { x: 0, y: 0 },
    scale: { meter: 1, block_size: 1, chunk_size_blocks: 16, chunk_size_meters: 16, ground_size: 16, ground_height: 16, x_range: [-1500, 1500], z_range: [-1500, 1500] },
    roles: [], selections: { participants: [], spectators: [], enemies: [] },
    mapBounds: { lx: 200, ly: 200 }, localMobsEpoch: 0,
    entities: [], chests: [], potions: [], floaters: [], vfx: [],
    skills: [], items: [], skillMeta: {}, itemMeta: {}, skillPage: 0, itemPage: 0,
    playerCard: {}, exp: 0, money: 0, drops: [], kills: 0, events: [],
    map: null, mapSource: "fallback", regions: [], town: null,
    spriteGallery: [], spriteBinds: {}, spriteGen: { status: "idle", message: "", at: 0 }, spriteRevision: 0,
    result: null, visited: {}, quests: {}, questBoard: {},
  };
}

function addPlayer(s, x = 0, y = 0) {
  s.entities.push({
    id: PLAYER_ID, name: "玩家", side: "player", x, y, vx: 0, vy: 0,
    hp: 100, maxHp: 100, mp: 30, maxMp: 30, level: 1, atk: 50, def: 1,
    facing: 90, cooldown: 0, alive: true, homeX: x, homeY: y,
  });
}

/** 前端权威敌怪（localEnemies 上报的形状） */
function mkMobPayload(id, x, y, extra = {}) {
  return {
    id, name: "测试怪", side: "enemy", x, y, vx: 0, vy: 0,
    hp: 40, maxHp: 40, mp: 0, maxMp: 0, level: 1, atk: 8, def: 0,
    facing: 90, cooldown: 0, alive: true, homeX: x, homeY: y, ...extra,
  };
}

async function call(action, params, state) {
  const r = await handle_action(action, params, state, context);
  return { msg: r?.response || "", state: r?.state };
}

async function reportEnemies(s, list) {
  const epoch = (s.localMobsEpoch || 0) + 1;
  return call("tick", { localEnemies: { epoch, bounds: { lx: 200, ly: 200 }, list }, input: {} }, s);
}

/** 同 epoch 重复上报（模拟前端每帧发、宿主幂等） */
async function reReportEnemies(s, list) {
  return call("tick", { localEnemies: { epoch: s.localMobsEpoch || 0, bounds: { lx: 200, ly: 200 }, list }, input: {} }, s);
}

const find = (s, id) => (s.entities || []).find((e) => e.id === id);
const chestCount = (s) => (s.chests || []).length;

/**
 * 打死一只怪：贴近→普攻循环（每次攻击间 tick 推进），直到 deathMs>0（击杀结算）。
 * 返回触发击杀时的 tick 数。
 */
async function killMob(s, id) {
  let swings = 0;
  for (let i = 0; i < 30; i++) {
    const m = find(s, id);
    if (!m || m.deathMs > 0) break;
    await call("attack", { targetId: id, player: { x: 1, y: 0, facing: 90 } }, s);
    swings++;
    await call("tick", { input: {} }, s);
    s.tick += 1;
  }
  return swings;
}

/** 淡出窗口：继续推进 N 拍，期间每拍用给定列表上报（simulate 前端行为） */
async function fadeOutWindow(s, list, n = 6) {
  for (let i = 0; i < n; i++) {
    if (list !== null) await reReportEnemies(s, list);
    else await call("tick", { input: {} }, s);
    s.tick += 1;
  }
}

/* ═══════════════════════════════════════════════════
   场景A：普通怪 mapmob_（对照）—— payload 停报应死透
   ═══════════════════════════════════════════════════ */
section("场景A 普通怪 mapmob_：payload 停报（前端份已消失）应死透");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapmob_5_1";
  await reportEnemies(s, [mkMobPayload(id, 1, 0)]);
  const swings = await killMob(s, id);
  const dying = find(s, id);
  ok(!!dying && dying.deathMs > 0, `击杀已触发（deathMs=${dying?.deathMs}，${swings} 刀）`);
  // 宝箱是概率掉落（entry.ts KILL_DROP_CHEST_P，Math.random），不作硬断言——只观测
  const chests0 = chestCount(s);
  console.log(`    [观测] 击杀掉宝箱（概率事件）: chests=${chests0}`);

  // 淡出窗口：前端那份已死 → 不再上报（list=[]）
  await fadeOutWindow(s, [], 6);
  ok(!find(s, id), "尸体已被移除（怪消失）");
  ok(chestCount(s) === chests0, `宝箱不再增加（${chestCount(s)}）`);
}

/* ═══════════════════════════════════════════════════
   场景B：入侵种 localmob_fresh_ —— payload 恒报 alive=true/hp=满血
   （模拟前端那份 hp/alive 从不跟宿主 → 恒满血活着）
   ═══════════════════════════════════════════════════ */
section("场景B 入侵种 localmob_fresh_：payload 恒报满血 → 僵尸循环？");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "localmob_fresh_1712000000000_0";
  await reportEnemies(s, [mkMobPayload(id, 1, 0)]);
  const frontPayload = () => mkMobPayload(id, 1, 0); // 前端那份：恒满血恒活

  await killMob(s, id);
  const chests0 = chestCount(s);
  // 淡出窗口：前端继续上报满血活怪（复现「前端份从未死过」）
  await fadeOutWindow(s, [frontPayload()], 6);
  const after = find(s, id);
  const chests1 = chestCount(s);

  console.log(`    [观测] 淡出窗口后怪 hp=${after?.hp} alive=${after?.alive} deathMs=${after?.deathMs}，chests ${chests0}→${chests1}`);
  // ★ 修后断言（2026-12-12 killedLocalMobIds）：payload 恒报满血也不得重建 —— 修复前
  //   这里会满血复活（hp=40 alive=true deathMs=undefined）→ 杀不死+反复掉宝箱。
  ok(!after, `★ 修后：payload 恒报满血不再重建（修复前满血僵尸复活）`);

  // 循环第二圈验证：怪已死透的前提下，即使继续上报也不再出现
  await fadeOutWindow(s, [frontPayload()], 3);
  ok(!find(s, id), "★ 修后：持续上报 3 拍仍不复活（无限循环已断）");
}

/* ═══════════════════════════════════════════════════
   场景C：面板召唤 mapnpc_pfresh_ —— payload hp 跟宿主回推同步
   （模拟 applyHostMobState：淡出期 hp=0 会同步到前端 → payload 报 hp=0）
   ═══════════════════════════════════════════════════ */
section("场景C 面板召唤 mapnpc_pfresh_：payload 报 hp=0 → clamp(0,1)=1 血复活？");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_1712000000001";
  await reportEnemies(s, [mkMobPayload(id, 1, 0)]);
  await killMob(s, id);
  const dying = find(s, id);
  const hpAtKill = dying?.hp;
  const chests0 = chestCount(s);
  ok(!!dying && dying.deathMs > 0 && hpAtKill <= 0, `击杀触发（hp=${hpAtKill} deathMs=${dying?.deathMs}）`);

  // 淡出窗口：前端那份 hp 已被宿主回推同步为 0（但 alive 仍 true —— 宿主回推的尸体 alive=true）
  await fadeOutWindow(s, [mkMobPayload(id, 1, 0, { hp: 0 })], 6);
  const after = find(s, id);
  console.log(`    [观测] 淡出窗口后怪 hp=${after?.hp} alive=${after?.alive} deathMs=${after?.deathMs}`);
  // ★ 修后断言（killedLocalMobIds）：不得重建出 clamp(0,1,maxHp)=1 的活怪
  //   （修复前：hp=1 alive=true → 「回扣血/锁血」+ 补刀再死再掉宝箱）
  ok(!after, `★ 修后：payload 报 hp=0 不再重建成 1 血僵尸（修复前 hp=1 复活）`);
}

console.log(`\n═══ 结果：${passed} 过 / ${failures.length} 败 ═══`);
if (failures.length) { console.log("失败项："); failures.forEach((f) => console.log("  ✗ " + f)); process.exit(1); }
