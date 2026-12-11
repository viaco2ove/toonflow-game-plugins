/**
 * mob-brain.test.mjs —— 前端 mobBrain 打分回归测试
 * ====================================================
 * 验证 2026-12-11 用户实测的三个现象：
 *   ① 普通野怪（非召唤）也必须发 chase 意图
 *      —— 「连普通野怪都不追击了」
 *   ② 召唤怪（mapnpc_pfresh_*）必须发 chase 意图
 *   ③ 探测半径外的怪不得发 chase（否则就是无脑全场追）
 *
 * 打分是纯函数（scoreMobActions），不需要宿主 → 直接驱动。
 * 运行：node test-host/mob-brain.test.mjs
 */
// ★ mobBrain.ts 是 TS + 浏览器依赖，先用 esbuild 打成可 import 的 ESM
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [resolve(__dirname, "build-mobbrain.mjs")], { stdio: "inherit" });

const { scoreMobActions, MOB_THRESHOLDS, isSummonedMob } = await import("./.mobbrain.mjs");

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 60 - t.length))); }

/** 造一个野怪 + 一个玩家 */
const mk = (id, x, y, extra = {}) => ({
  id, name: id, side: "enemy", x, y, hp: 100, maxHp: 100, level: 1, atk: 8, def: 1, alive: true, ...extra,
});
const mkPlayer = (x, y) => ({ id: "player", name: "玩家", side: "player", x, y, hp: 100, maxHp: 100, alive: true });

/* ═══════════════════════════════════════════════════ */
section("① 普通野怪在探测半径内必须打 chase 分");

{
  const mob = mk("mapmob_5_1", 3, 0);
  const pl = mkPlayer(0, 0);
  const preyList = [{ ...pl, distM: 3 }];
  const { scores } = scoreMobActions({ mob, preyList, lowestPreyHpRatio: 1, home: { x: mob.x, y: mob.y } });
  ok(scores.chase > 0, `普通野怪 3m 处 chase 分 > 0（实际 ${scores.chase}）`);
  ok(scores.retreat === 0 || scores.retreat < scores.chase, `chase 压过 retreat（chase=${scores.chase} retreat=${scores.retreat}）`);
}

/* ═══════════════════════════════════════════════════ */
section("② 召唤怪必须被识别且打 chase 分");

{
  ok(isSummonedMob({ id: "mapnpc_pfresh_panel_x_1" }), "mapnpc_pfresh_ 前缀识别为召唤怪");
  ok(isSummonedMob({ id: "mapnpc_pfresh_abc" }), "mapnpc_pfresh_ 前缀识别为召唤怪");
  ok(isSummonedMob({ id: "mapmob_1", fresh: true }), "fresh===true 识别为召唤怪");
  ok(!isSummonedMob({ id: "mapmob_5_1" }), "普通 mapmob_ 不算召唤怪");

  const mob = mk("mapnpc_pfresh_panel_x_1", 3, 0);
  const pl = mkPlayer(0, 0);
  const { scores } = scoreMobActions({
    mob, preyList: [{ ...pl, distM: 3 }], lowestPreyHpRatio: 1,
    home: { x: mob.x, y: mob.y },
    detectM: 30, chaseFloor: 40, noRetreat: true,
  });
  ok(scores.chase >= 40, `召唤怪 chase 保底分生效（实际 ${scores.chase}）`);
  ok(scores.retreat === 0, `召唤怪不撤退（retreat=${scores.retreat}）`);
}

/* ═══════════════════════════════════════════════════ */
section("③ 探测半径外不得发 chase");

{
  const mob = mk("mapmob_5_1", 20, 0);
  const pl = mkPlayer(0, 0);
  // 猎物列表在半径外（前端先按 detectM 过滤）
  const preyList = [];
  const { scores } = scoreMobActions({ mob, preyList, lowestPreyHpRatio: 1, home: { x: mob.x, y: mob.y } });
  ok(scores.chase === 0, `半径外 chase=0（实际 ${scores.chase}）`);
  ok(scores.best !== "chase", `半径外 best 不是 chase（实际 ${scores.best}）`);
}

/* ═══════════════════════════════════════════════════ */
section("④ 召唤怪与普通怪同为 4m 探测（18m 放宽已撤销）");

{
  // 2026-12-12 用户定口径：全部 4m 探测 / 6m 脱战。
  // 5m 处（>4m 探测）→ chase 必须为 0；4m 内 → chase > 0。
  const mob = mk("mapnpc_pfresh_panel_x_1", 5, 0);
  const pl = mkPlayer(0, 0);
  const far = scoreMobActions({
    mob, preyList: [{ ...pl, distM: 5 }], lowestPreyHpRatio: 1,
    home: { x: mob.x, y: mob.y }, detectM: 4, noRetreat: true,
  });
  ok(far.scores.chase === 0, `召唤怪 5m 处 chase=0（实际 ${far.scores.chase}）—— 18m 放宽已撤销`);

  const mob2 = mk("mapnpc_pfresh_panel_x_1", 3, 0);
  const near = scoreMobActions({
    mob: mob2, preyList: [{ ...pl, distM: 3 }], lowestPreyHpRatio: 1,
    home: { x: mob2.x, y: mob2.y }, detectM: 4, noRetreat: true,
  });
  ok(near.scores.chase > 0, `召唤怪 3m 处 chase > 0（实际 ${near.scores.chase}）`);
  ok(near.scores.retreat === 0, `召唤怪不撤退（retreat=${near.scores.retreat}）`);
}

/* ── 汇总 ───────────────────────────────────────── */
console.log(`\n${failures.length ? "✗" : "✓"} 通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}