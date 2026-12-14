/**
 * no-block-skill-delay.test.mjs —— 技能延迟阻塞·无阻塞方案 批次1~3 端到端测试
 * ==============================================================
 * 验证（直接驱动真实 entry.js 的 handle_action）：
 *   ① 特效/飘字/范围指示区带 expireAt（绝对到期时间）→ 回收不再依赖 tick 频率
 *   ② 过期特效在下一拍被清掉（tick 停了再恢复也不残留）
 *   ③ 技能 CD 用绝对时间戳 cdUntilMs → 二次施放判定「冷却中」
 *   ④ 慢命令两段式：sys_shop_refresh **立即回执「已受理」**，后台执行，结果进 pendingOps
 *   ⑤ L1 命令落库移出临界区：pluginData.set 故意慢 800ms，action 仍 <200ms 返回
 *
 * 运行：node test-host/no-block-skill-delay.test.mjs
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
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 56 - t.length))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 假宿主：pluginData.set 故意慢（验证落库出临界区） ── */
const pluginDataStore = new Map();
let persistDelayMs = 0;
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 1000, mp: 100, hp: 100 },
  tsApi: {
    pluginData: {
      get: async (k) => pluginDataStore.get(k),
      set: async (k, v) => {
        if (persistDelayMs) await sleep(persistDelayMs);
        pluginDataStore.set(k, v);
      },
    },
    // 慢 agent（1200ms）→ 验证两段式「立即受理」
    agent: {
      run: async () => {
        await sleep(1200);
        return { output: { goods: [] } };
      },
    },
  },
};

async function newState() {
  // ★ 用真实 init 造一份**完整** state（所有数组字段齐全）→ 再改成 playing 并塞入实体/技能。
  //   手工拼 state 会缺字段（chests/potions/…）导致 step() 崩。
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  const skills = [];
  for (let i = 0; i < 6; i++) {
    skills.push(i === 0
      ? { id: "sk0", name: "测试技能", power: 10, cd: 24, cdLeft: 0, cost: 0, empty: false }
      : { id: `sk${i}`, name: "", power: 0, cd: 5, cdLeft: 0, cost: 0, empty: true });
  }
  st.phase = "playing";
  st.tick = 10;
  st.skillPage = 0;
  st.skills = skills;
  st.entities = [
    { id: "p1", name: "陈野", side: "player", x: 0, y: 0, facing: 0, alive: true, hp: 100, maxHp: 100, mp: 100, maxMp: 100 },
    { id: "e1", name: "雾犬", side: "enemy", x: 1.5, y: 0, alive: true, hp: 30, maxHp: 30, atk: 5 },
  ];
  st.money = 1000;
  st.vfx = []; st.floaters = []; st.rangeIndicators = [];
  return st;
}

async function call(action, params, state) {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code, data: r.data };
}

/* ══════════════════════════════════════════════════════
   ① 特效 / 飘字 / 范围指示区带 expireAt
   ══════════════════════════════════════════════════════ */
section("① 特效带绝对到期时间 expireAt");
{
  const st = await newState();
  const r = await call("skill", { index: 0, targets: ["e1"], player: { x: 0, y: 0, facing: 0 } }, st);
  ok(/测试技能/.test(r.msg), "技能释放成功：" + r.msg);
  ok(Array.isArray(r.state.vfx) && r.state.vfx.length > 0, "产生了 vfx 特效");
  const v = r.state.vfx[0];
  ok(Number(v.expireAt) > 0, `vfx 带 expireAt（=${v.expireAt}）`);
  ok(v.expireAt > Date.now(), "expireAt 在未来（now + life*100ms）");
  ok(Array.isArray(r.state.floaters) && r.state.floaters.length > 0, "产生了飘字");
  ok(Number(r.state.floaters[0].expireAt) > 0, "飘字带 expireAt");
  ok(Array.isArray(r.state.rangeIndicators) && r.state.rangeIndicators.length > 0, "产生了范围指示区");
  ok(Number(r.state.rangeIndicators[0].expireAt) > 0, "范围指示区带 expireAt");
}

/* ══════════════════════════════════════════════════════
   ② 过期特效在下一拍被清掉（tick 停了再恢复也不残留）
   ══════════════════════════════════════════════════════ */
section("② 过期特效回收（绝对时间判定）");
{
  const st = await newState();
  await call("skill", { index: 0, targets: ["e1"], player: { x: 0, y: 0, facing: 0 } }, st);
  const before = st.vfx.length;
  ok(before > 0, `施法后有 ${before} 个特效`);
  // 把到期时间改到过去（模拟「tick 停了很久才恢复」）
  const past = Date.now() - 1000;
  st.vfx.forEach((v) => { v.expireAt = past; });
  st.floaters.forEach((f) => { f.expireAt = past; });
  st.rangeIndicators.forEach((r) => { r.expireAt = past; });
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st);
  eq(st.vfx.length, 0, "过期特效在下一拍被清空（不残留、不闪现）");
  eq(st.floaters.length, 0, "过期飘字被清空");
  eq(st.rangeIndicators.length, 0, "过期范围指示区被清空");
}

/* ══════════════════════════════════════════════════════
   ③ CD 绝对时间戳 + 冷却判定
   ══════════════════════════════════════════════════════ */
section("③ CD 绝对时间戳 cdUntilMs");
{
  const st = await newState();
  const r1 = await call("skill", { index: 0, targets: ["e1"], player: { x: 0, y: 0, facing: 0 } }, st);
  const sk = st.skills[0];
  ok(Number(sk.cdUntilMs) > Date.now(), `cdUntilMs 已置位（=${sk.cdUntilMs}）`);
  const r2 = await call("skill", { index: 0, targets: ["e1"], player: { x: 0, y: 0, facing: 0 } }, st);
  ok(/冷却中/.test(r2.msg), "冷却中再次施放被拒绝：" + r2.msg);
}

/* ══════════════════════════════════════════════════════
   ④ 慢命令两段式：立即受理 + 后台执行 + pendingOps
   ══════════════════════════════════════════════════════ */
section("④ 慢命令两段式（受理即回执，后台执行）");
{
  const st = await newState();
  const t0 = Date.now();
  const r = await call("sys_shop_refresh", { agent: true }, st);
  const dt = Date.now() - t0;
  ok(/^已受理/.test(r.msg), `回执为「已受理」：${r.msg}`);
  ok(dt < 300, `受理耗时 ${dt}ms（远小于 agent 的 1200ms）`);
  ok(r.data && r.data.opId && r.data.accepted === true, `回执带 opId/accepted（opId=${r.data && r.data.opId}）`);
  const ops = st.pendingOps || {};
  const rec = ops[r.data.opId];
  ok(!!rec, "pendingOps 已登记该 op");
  ok(rec && rec.status === "running", `受理时 status=running（=${rec && rec.status}）`);
  // 等后台完成
  await sleep(2500);
  const rec2 = (st.pendingOps || {})[r.data.opId];
  ok(rec2 && (rec2.status === "done" || rec2.status === "failed"), `后台执行完 status=${rec2 && rec2.status}`);
  ok(rec2 && rec2.status === "done", "后台执行成功（失败也算链路通，但这里应成功）");
}

/* ══════════════════════════════════════════════════════
   ⑤ L1 命令落库出临界区（慢落库不阻塞 action）
   ══════════════════════════════════════════════════════ */
section("⑤ L1 落库移出临界区");
{
  const st = await newState();
  persistDelayMs = 800;   // 让 pluginData.set 变慢
  const t0 = Date.now();
  const r = await call("sys_sort", {}, st);
  const dt = Date.now() - t0;
  persistDelayMs = 0;
  ok(dt < 300, `sys_sort 在慢落库下仍 ${dt}ms 返回（<300ms）`);
  ok(r.code === 0, "sys_sort 执行成功：" + r.msg);
}

/* ══════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(58)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败明细：");
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
