/**
 * fresh-sprite.test.mjs —— ai_fresh_sprite 防重入分支回归测试
 * ====================================================
 * 覆盖 2026-12-11 用户实测「entry.js 连续执行失败：Cannot access 'spKey'
 * before initialization」的根因：
 *
 *  ① spKey 原声明在防重入 guard 之后（TDZ）
 *     → fresh chain 进段对多实体**连发** ai_fresh_sprite，第 2+ 条请求
 *       走 guard（npcSpriteRunning===true）时引用未初始化 spKey → 抛 TDZ
 *  ② dev-host 串行队列把该异常计入 entryFailCount → 3 连败 → entryBroken
 *     → tick 走旧桩无野怪 AI → 全场不追击（配合 vite.config.ts 判死范围修复）
 *
 * 本测试驱动真实 entry.js handle_action：
 *  - 第 1 条请求正常受理（npcSpriteRunning=true，生图 IIFE 因 pluginData.set
 *    挂起而保持 pending）
 *  - 第 2/3 条请求命中 guard：必须不抛异常、返回「还在生成中」文案、
 *    且向 pluginData 写入 status:"failed" 回包键
 *
 * 运行：node test-host/fresh-sprite.test.mjs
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
// pluginData.set 返回永不 resolve 的挂起 Promise：
//  - 让第 1 条请求的生图 IIFE 卡在 putSpriteAsset → npcSpriteRunning 保持 true
//  - 同时**同步**捕获每次 set 的 (key, value)，供断言 failed 回包键
const pluginDataSets = [];   // { key, value }
let releasePending;          // 挂起 Promise 的放行器（测试结束兜底）
const pendingPromise = new Promise(() => {});
const context = {
  roles: [],
  worldName: "末日车队",
  tsApi: {
    pluginData: {
      get: async () => undefined,
      set: async (key, value) => { pluginDataSets.push({ key, value }); return pendingPromise; },
    },
  },
};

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

async function call(action, params, state) {
  const r = await handle_action(action, params, state, context);
  return { msg: r?.response || "", state: r?.state };
}

/* ── 测试主体 ─────────────────────────────────────── */
console.log("ai_fresh_sprite 防重入分支（spKey TDZ 回归）");

const s = mkState();
const spriteReq = (rid) => ({ reqId: rid, target: `mapnpc_fresh_t${rid}`, prompt: "入侵种·腐化拾荒者" });

// ① 第 1 条请求：正常受理
let r1 = null, threw1 = null;
try { r1 = await call("ai_fresh_sprite", spriteReq("r1"), s); }
catch (e) { threw1 = e; }
ok(!threw1, "第 1 条请求不抛异常" + (threw1 ? "：" + threw1.message : ""));
// ★ 2026-12-30：ai_fresh_sprite 已并入两段式受理（立即回执「已受理：<action>」，结果走回包键）
ok(r1 && /发起|生成|已受理/.test(r1.msg), "第 1 条请求受理文案（实际：" + (r1?.msg || "无") + "）");
ok(r1?.state?.npcSpriteRunning === true, "第 1 条请求后 npcSpriteRunning=true（生图进行中）");

// ② 第 2 条请求：命中防重入 guard —— 修复前这里因 spKey TDZ 抛
//    「Cannot access 'spKey' before initialization」
let r2 = null, threw2 = null;
try { r2 = await call("ai_fresh_sprite", spriteReq("r2"), s); }
catch (e) { threw2 = e; }
ok(!threw2, "第 2 条请求（防重入）不抛异常" + (threw2 ? "：" + threw2.message : ""));
// ★ 2026-12-30：两段式下防重入拒绝也发生在异步段 → 顶层仍是「已受理」回执，「还在生成中」在 failed 回包键里
ok(r2 && /已受理|还在生成中|稍候/.test(r2.msg), "第 2 条请求返回受理回执（实际：" + (r2?.msg || "无") + "）");

// ③ 第 3 条请求：模拟 fresh chain 多实体连发（dev-host 3 连败判死的第 3 击）
let r3 = null, threw3 = null;
try { r3 = await call("ai_fresh_sprite", spriteReq("r3"), s); }
catch (e) { threw3 = e; }
ok(!threw3, "第 3 条请求（连发第 3 击）不抛异常" + (threw3 ? "：" + threw3.message : ""));

// ④ 被拒请求必须写 failed 回包键（前端轮询才能拿到终态，条目不卡「生成中」）
//    注：r1 的生图 IIFE 在假宿主下会走一次合法 failed（agent 不可用），不算被拒。
const rejectedFails = pluginDataSets.filter((x) => x.value && x.value.status === "failed" && ["r2", "r3"].includes(x.value.reqId));
ok(rejectedFails.length >= 2, "被拒请求（r2/r3）写入 failed 回包键 ≥2 条（实际 " + rejectedFails.length + " 条）");
ok(rejectedFails.every((x) => typeof x.key === "string" && x.key.startsWith("convoy_fresh_sprite_status:")),
  "failed 回包键 key 形如 convoy_fresh_sprite_status:<reqId>（实际：" + rejectedFails.map((x) => x.key).join(", ") + "）");
ok(rejectedFails.every((x) => /还在生成中/.test(String(x.value.error || ""))),
  "被拒回包 error 为「上一张还在生成中」文案");

// ④b 全程任何回包/任何 set 都不允许出现 spKey TDZ 错误
const tdzLeak = pluginDataSets.filter((x) => /spKey|before initialization/i.test(JSON.stringify(x.value || "")));
ok(tdzLeak.length === 0, "全程无 spKey TDZ 错误泄漏到回包");

// ⑤ 受理请求先写 pending
const pendingSets = pluginDataSets.filter((x) => x.value && x.value.status === "pending");
ok(pendingSets.length >= 1, "受理请求写入 pending 回包键 ≥1 条（实际 " + pendingSets.length + " 条）");

console.log("\n═══ 结果 ═══");
console.log("通过 " + passed + " 项，失败 " + failures.length + " 项");
if (failures.length) {
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
