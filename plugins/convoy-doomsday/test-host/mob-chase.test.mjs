/**
 * mob-chase.test.mjs —— 野怪追击链路回归测试
 * ====================================================
 * 覆盖 2026-12-11「召唤的野怪不追击」系列 bug 的真实根因：
 *
 *  ① 意图执行分支从不设置 aiState
 *     → 头顶没有红色感叹号（headStatus.recordHeadBadge 判据 aiState==="chase"）
 *     → 用户看着像「追击机制根本没启动」
 *
 *  ② 召唤怪探测半径(30m)与脱战半径共用同一个值
 *     → 玩家跑出 30m 仍在追 → 「过度追击，被迫进下个路段」
 *
 *  ③ 普通野怪（前端意图驱动）必须真的走起来
 *     → aiOwner=client + aiState=chase + 坐标朝玩家收敛
 *
 * ④ 召唤怪超出放弃距离（18m）必须放手
 *
 * 运行：node test-host/mob-chase.test.mjs
 */
import { handle_action } from "../entry.js";

/* ── 迷你断言框架 ─────────────────────────────────── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 60 - t.length))); }

/* ── 假宿主 ───────────────────────────────────────── */
const context = {
  roles: [],
  worldName: "末日车队",
  tsApi: { pluginData: { get: async () => undefined, set: async () => {} } },
};

const PLAYER_ID = "player";

function mkState() {
  // ★ 用宿主真实的 emptyState 字段集（少一个字段 step() 就会抛 undefined.map）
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
    hp: 100, maxHp: 100, mp: 30, maxMp: 30, level: 1, atk: 5, def: 1,
    facing: 90, cooldown: 0, alive: true, homeX: x, homeY: y,
  });
}

/** 前端权威敌怪（localEnemies 上报的形状） */
function mkMobPayload(id, x, y, extra = {}) {
  return {
    id, name: "路霸", side: "enemy", x, y, vx: 0, vy: 0,
    hp: 71, maxHp: 71, mp: 0, maxMp: 0, level: 2, atk: 8, def: 1,
    facing: 90, cooldown: 0, alive: true, homeX: x, homeY: y, ...extra,
  };
}

async function call(action, params, state) {
  const r = await handle_action(action, params, state, context);
  return { msg: r?.response || "", state: r?.state };
}

/** 上报本地敌怪清单（宿主按 epoch 重建敌怪表） */
async function reportEnemies(s, list) {
  const epoch = (s.localMobsEpoch || 0) + 1;
  return call("tick", { localEnemies: { epoch, bounds: { lx: 200, ly: 200 }, list }, input: {} }, s);
}

const find = (s, id) => (s.entities || []).find((e) => e.id === id);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/* ═══════════════════════════════════════════════════
   ① 普通野怪：前端意图 → 宿主执行 → 真的追上来
   ═══════════════════════════════════════════════════ */
section("① 普通野怪（前端意图驱动）必须追上来");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const mobId = "mapmob_5_1";
  // ★ 2026-12-12 口径：全部 4m 探测 / 6m 脱战 —— 怪放在 5m（脱战半径内），
  //   放 10m 的话按新口径本就不该追（见 ⑥ 硬闸门测试）。
  await reportEnemies(s, [mkMobPayload(mobId, 5, 0)]);

  const m0 = find(s, mobId);
  ok(!!m0, `敌怪已被宿主收编（${mobId}）`);
  ok(m0?.isLocal === true, "敌怪标记 isLocal");

  // 前端下发 chase 意图（targetId=player，与真实前端一致）
  await call("ai_command", { roleId: mobId, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);

  const m1 = find(s, mobId);
  ok(m1?._aiOwner === "client", `意图已挂到实体上（_aiOwner=${m1?._aiOwner}）`);
  ok(m1?._mobIntent?.intent === "chase", "意图内容 = chase");

  // ★ 核心断言：aiState 必须变成 chase（红色感叹号的唯一判据）
  ok(m1?.aiState === "chase", `★ 执行意图后 aiState=chase（实际 ${m1?.aiState}）—— 缺这个就没有红色感叹号`);

  // 推进若干 tick，怪应朝玩家移动
  const before = { x: m1.x, y: m1.y };
  for (let i = 0; i < 12; i++) {
    s.tick += 1;
    await call("ai_command", { roleId: mobId, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
    await call("tick", { input: {} }, s);
  }
  const m2 = find(s, mobId);
  const d1 = dist(before, { x: 0, y: 0 });
  const d2 = dist(m2, { x: 0, y: 0 });
  ok(d2 < d1, `怪在向玩家收敛（距离 ${d1.toFixed(2)} → ${d2.toFixed(2)}）`);
}

/* ═══════════════════════════════════════════════════
   ② 召唤怪：意图执行后 aiState 必须是 chase（头顶感叹号）
   ═══════════════════════════════════════════════════ */
section("② 召唤怪（mapnpc_pfresh_*）意图执行后 aiState=chase");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_panel_abc_1";
  await reportEnemies(s, [mkMobPayload(id, 5, 0)]);

  await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
  const m = find(s, id);
  ok(m?._aiOwner === "client", "召唤怪意图已挂载");
  ok(m?.aiState === "chase", `★ 召唤怪 aiState=chase（实际 ${m?.aiState}）`);
}

/* ═══════════════════════════════════════════════════
   ③ 过度追击：召唤怪追出 6m 必须放手（意图每拍续发也不许追）
   ═══════════════════════════════════════════════════ */
section("③ 召唤怪超出 6m 必须停止追击（修过度追击）");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_panel_xyz_1";
  await reportEnemies(s, [mkMobPayload(id, 6, 0)]);

  // 进 chase（6m 内）
  await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
  s.tick += 1;
  await call("tick", { input: {} }, s);
  ok(find(s, id)?.aiState === "chase", "6m 内召唤怪进入 chase");

  // 玩家瞬移到 20m 外，且前端**每拍都续发 chase**（最坏情况：意图永远新鲜）
  const pl = find(s, PLAYER_ID);
  pl.x = 20;
  let maxX = -Infinity;
  for (let i = 0; i < 20; i++) {
    s.tick += 1;
    await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
    await call("tick", { input: {} }, s);
    maxX = Math.max(maxX, find(s, id).x);
  }
  const m = find(s, id);
  ok(m?.aiState !== "chase", `★ 玩家撤到 20m 后召唤怪放弃追击（aiState=${m?.aiState}）—— 不放手就是过度追击`);
  ok(maxX < 8, `★ 意图新鲜也不得向 20m 外的玩家推进（最远 x=${maxX.toFixed(2)}，召唤点 x=6）`);
}

/* ═══════════════════════════════════════════════════
   ④ 普通野怪：玩家离开探测半径(6m)后应脱战归位
   ═══════════════════════════════════════════════════ */
section("④ 普通野怪超出 6m 脱战（不被无限追）");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapmob_9_1";
  await reportEnemies(s, [mkMobPayload(id, 4, 0)]);

  await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
  s.tick += 1;
  await call("tick", { input: {} }, s);
  ok(find(s, id)?.aiState === "chase", "4m 内普通怪进入 chase");

  const pl = find(s, PLAYER_ID);
  pl.x = 30;
  s.tick += 40;
  await call("tick", { input: {} }, s);
  const m = find(s, id);
  ok(m?.aiState !== "chase", `玩家撤到 30m 后普通怪脱战（aiState=${m?.aiState}）`);
}

/* ═══════════════════════════════════════════════════
   ⑤ 宿主重建敌怪实体时必须保留 AI 状态（修「普通野怪也不追」）
   ═══════════════════════════════════════════════════ */
section("⑤ 重建敌怪实体不得抹掉 AI 状态/意图");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapmob_11_1";
  // 5m（脱战半径内）—— 放 8m 会被 2026-12-12 的硬脱战闸门摘牌，测不到重建保留
  await reportEnemies(s, [mkMobPayload(id, 5, 0)]);

  await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
  const before = find(s, id);
  ok(before?.aiState === "chase", "下发意图后 aiState=chase");
  ok(before?._aiOwner === "client", "下发意图后 _aiOwner=client");

  // ★ 同 epoch 再报一次清单 → applyLocalEnemies 早退，不该重建；
  //   但 epoch 变化时宿主会重建 —— 重建后 aiState / _aiOwner 必须还在。
  const epoch = s.localMobsEpoch + 1;
  await call("tick", { localEnemies: { epoch, bounds: { lx: 200, ly: 200 }, list: [mkMobPayload(id, 5, 0)] }, input: {} }, s);

  const after = find(s, id);
  ok(after?.aiState === "chase", `★ 重建后 aiState 仍是 chase（实际 ${after?.aiState}）—— 被抹掉就是「普通野怪也不追」`);
  ok(after?._aiOwner === "client", `★ 重建后 _aiOwner 仍是 client（实际 ${after?._aiOwner}）`);
}

/* ═══════════════════════════════════════════════════
   ⑥ 意图分支硬脱战闸门（普通怪）：意图再新鲜，6m 外不得追
   ═══════════════════════════════════════════════════ */
section("⑥ 意图新鲜但目标 >6m → 宿主必须自己放手");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapmob_gate_1";
  await reportEnemies(s, [mkMobPayload(id, 12, 0)]);
  const before = { x: find(s, id).x, y: find(s, id).y };

  for (let i = 0; i < 10; i++) {
    s.tick += 1;
    await call("ai_command", { roleId: id, action: "mob_intent", intent: "chase", targetId: PLAYER_ID }, s);
    await call("tick", { input: {} }, s);
  }
  const m = find(s, id);
  ok(m?.aiState !== "chase", `★ 12m 外不得进入 chase（aiState=${m?.aiState}）`);
  const moved = Math.hypot(m.x - before.x, m.y - before.y);
  ok(moved < 0.5, `★ 12m 外不得向玩家移动（实际位移 ${moved.toFixed(2)}m）`);
}

/* ═══════════════════════════════════════════════════
   ⑦ 召唤怪「落地逼近」：4~9m 落地 → 走进 4m → 转 chase
   ═══════════════════════════════════════════════════ */
section("⑦ 召唤怪落地逼近（4m 探测 vs 4~9m 落地的冲突解法）");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_approach_1";
  await reportEnemies(s, [mkMobPayload(id, 8, 0)]);
  const m0 = find(s, id);
  ok(m0?.aiState === "approach", `召唤怪落地进逼近态（实际 ${m0?.aiState}）`);

  // 不下发任何意图，纯宿主驱动：怪应朝「落地瞬间的玩家位置」走
  for (let i = 0; i < 40; i++) { s.tick += 1; await call("tick", { input: {} }, s); }
  const m1 = find(s, id);
  const d = Math.hypot(m1.x - 0, m1.y - 0);
  ok(d < 4.5, `逼近后进入 4m 探测半径（实际 ${d.toFixed(2)}m）`);
  ok(m1.aiState === "chase", `★ 进 4m 后转 chase（实际 ${m1.aiState}）—— 否则回到「不追击」`);
}

/* ═══════════════════════════════════════════════════
   ⑧ 玩家跑开 → 逼近到固定点即停（不得变成无限追击）
   ═══════════════════════════════════════════════════ */
section("⑧ 玩家跑开 → 逼近点即停，不得无限追");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_runaway_1";
  await reportEnemies(s, [mkMobPayload(id, 8, 0)]);
  const pl = find(s, PLAYER_ID);
  pl.x = 40;                                   // 落地瞬间玩家就跑了
  let maxX = -Infinity;
  for (let i = 0; i < 60; i++) {
    s.tick += 1;
    await call("tick", { input: {} }, s);
    maxX = Math.max(maxX, find(s, id).x);
  }
  const m = find(s, id);
  ok(maxX <= 8.01, `★ 不得朝 40m 外的玩家推进（最远 x=${maxX.toFixed(2)}，召唤点 x=8）`);
  ok(Math.hypot(m.x - 40, m.y - 0) > 30, `★ 怪与玩家保持远距离（实际 ${Math.hypot(m.x - 40, m.y - 0).toFixed(1)}m）`);
}

/* ═══════════════════════════════════════════════════
   ⑨ 脱战后回召唤点（用户 2026-12-12 定）
   ═══════════════════════════════════════════════════ */
section("⑨ 脱战后回召唤点");

{
  const s = mkState();
  addPlayer(s, 0, 0);
  const id = "mapnpc_pfresh_home_1";
  await reportEnemies(s, [mkMobPayload(id, 8, 0)]);          // 召唤点 = (8,0)
  for (let i = 0; i < 40; i++) { s.tick += 1; await call("tick", { input: {} }, s); }
  ok(find(s, id)?.aiState === "chase", "逼近后进入 chase");

  const pl = find(s, PLAYER_ID);
  pl.x = 40;                                                  // 玩家撤到 40m 外
  for (let i = 0; i < 10; i++) { s.tick += 1; await call("tick", { input: {} }, s); }
  const m2 = find(s, id);
  ok(m2?.aiState !== "chase", `脱战（aiState=${m2?.aiState}）`);

  const d0 = Math.hypot(m2.x - 8, m2.y - 0);
  for (let i = 0; i < 80; i++) { s.tick += 1; await call("tick", { input: {} }, s); }
  const m3 = find(s, id);
  const d1 = Math.hypot(m3.x - 8, m3.y - 0);
  ok(d1 < d0, `★ 脱战后往召唤点走（离召唤点 ${d0.toFixed(2)} → ${d1.toFixed(2)}）`);
  ok(d1 <= 4.01, `回到召唤点 4m 归位半径内（实际 ${d1.toFixed(2)}m）`);
}

/* ── 汇总 ───────────────────────────────────────── */
console.log(`\n${failures.length ? "✗" : "✓"} 通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}
