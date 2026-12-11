/**
 * mob-merge.test.mjs —— 前端「宿主回推 → 客户端权威实体」合并规则测试
 * =============================================================================
 * 覆盖 2026-12-11 用户实测：
 *   「"入侵种" 终于追击了。但是头上没有红色的感叹号。」
 *
 * 根因：`mapnpc_` 前缀的实体走「客户端权威覆盖」分支 ——
 *   宿主回推的那份被剔除，补回客户端自己手里那份**旧快照**。
 *   坐标/血量已经跟了宿主，但 **aiState 漏了** →
 *   头顶红色感叹号（唯一判据 aiState==="chase"）永远不出现。
 *
 * 运行：node test-host/mob-merge.test.mjs
 */
// ★ hostMerge.ts 是 TS，node 不能直接 import —— 先用 esbuild 打成 ESM
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [resolve(__dirname, "build-mobbrain.mjs")], { stdio: "inherit" });

const {
  isHostDrivenClientMob,
  collectHostMobSnapshots,
  applyHostMobState,
  isAggro,
} = await import("./.hostmerge.mjs");

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 60 - t.length))); }

/* ═══════════════════════════════════════════════════ */
section("① 识别：哪些实体走「客户端覆盖但宿主在驱动」分支");

{
  ok(isHostDrivenClientMob("mapnpc_pfresh_panel_x_1", "enemy"), "面板召唤的怪（mapnpc_pfresh_*）");
  ok(isHostDrivenClientMob("mapnpc_fresh_abc_1", "enemy"), "30% 新鲜实体（mapnpc_fresh_*）");
  ok(isHostDrivenClientMob("mapnpc_99", "enemy"), "其它 mapnpc_ 敌对怪");
  ok(!isHostDrivenClientMob("mapnpc_99", "neutral"), "mapnpc_ 中立实体不走这条");
  ok(!isHostDrivenClientMob("mapmob_5_1", "enemy"), "mapmob_ 野怪不走这条（走 localEnemies 合并基准）");
  ok(!isHostDrivenClientMob("mapnpc_99", "ally"), "mapnpc_ 友方不走这条");
}

/* ═══════════════════════════════════════════════════ */
section("② 采集：必须覆盖所有 mapnpc_ 敌对怪（不止面板召唤）");

{
  const incoming = [
    { id: "mapnpc_pfresh_panel_x_1", side: "enemy", aiState: "chase", x: 1, y: 2 },
    { id: "mapnpc_fresh_abc_1", side: "enemy", aiState: "chase", x: 3, y: 4 },
    { id: "mapnpc_99", side: "neutral", aiState: "npc", x: 0, y: 0 },
    { id: "mapmob_5_1", side: "enemy", aiState: "chase", x: 0, y: 0 },
  ];
  const snaps = collectHostMobSnapshots(incoming);
  ok(snaps.has("mapnpc_pfresh_panel_x_1"), "采到面板召唤的怪");
  ok(snaps.has("mapnpc_fresh_abc_1"), "★ 采到 30% 新鲜实体（原先漏掉 → 没感叹号）");
  ok(!snaps.has("mapnpc_99"), "中立实体不采");
  ok(!snaps.has("mapmob_5_1"), "mapmob_ 不采（它走 localEnemies 分支）");
}

/* ═══════════════════════════════════════════════════ */
section("③ 合并：aiState 必须跟宿主（红色感叹号的唯一判据）");

{
  // 客户端手里那份旧快照：召唤瞬间的状态
  const clientEnt = {
    id: "mapnpc_fresh_abc_1", side: "enemy",
    x: 10, y: 20, hp: 40, maxHp: 40, alive: true,
    aiState: "idle",   // ← 旧快照：没在追
  };
  // 宿主那份：怪正在追（坐标在变、aiState=chase）
  const host = {
    id: "mapnpc_fresh_abc_1", side: "enemy",
    x: 15, y: 25, facing: 90, hp: 32, maxHp: 40, alive: true,
    aiState: "chase",
  };

  ok(!isAggro(clientEnt), "合并前客户端快照没有仇恨（不画感叹号）");

  const merged = applyHostMobState(clientEnt, host);
  ok(merged.x === 15 && merged.y === 25, `坐标跟宿主（${merged.x},${merged.y}）`);
  ok(merged.hp === 32, `血量跟宿主（${merged.hp}）`);
  ok(merged.facing === 90, "朝向跟宿主");
  ok(merged.aiState === "chase", `★ aiState 跟宿主（实际 ${merged.aiState}）`);
  ok(isAggro(merged), "★ 合并后有仇恨 → 画红色感叹号");
}

/* ═══════════════════════════════════════════════════ */
section("④ 宿主还没收编该实体时，保留客户端快照（不写脏数据）");

{
  const clientEnt = { id: "mapnpc_fresh_new_1", side: "enemy", x: 1, y: 1, aiState: "idle" };
  const merged = applyHostMobState(clientEnt, undefined);
  ok(merged.x === 1 && merged.y === 1, "坐标保持客户端值");
  ok(merged.aiState === "idle", "aiState 保持客户端值（宿主还没收编，不臆造）");
  ok(!isAggro(merged), "没有仇恨 → 不画感叹号（正确：宿主还没驱动它）");
}

/* ═══════════════════════════════════════════════════ */
section("⑤ 怪脱战（aiState=return）时感叹号必须消失");

{
  const clientEnt = { id: "mapnpc_fresh_abc_1", side: "enemy", x: 0, y: 0, aiState: "chase" };
  const merged = applyHostMobState(clientEnt, {
    id: "mapnpc_fresh_abc_1", side: "enemy", x: 0, y: 0, aiState: "return",
  });
  ok(merged.aiState === "return", `aiState=return（实际 ${merged.aiState}）`);
  ok(!isAggro(merged), "★ 不再画感叹号（怪已经不追了）");
}

/* ── 汇总 ───────────────────────────────────────── */
console.log(`\n${failures.length ? "✗" : "✓"} 通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  - " + f);
  process.exit(1);
}