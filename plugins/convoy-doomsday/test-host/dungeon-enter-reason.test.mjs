/**
 * dungeon-enter-reason.test.mjs —— 进入失败提示必须说明原因（2026-12-15 用户反馈）
 * ================================================================
 * 用户反馈：「无法进入」这个提示有点奇怪，要说明为何无法进入。
 * 修复：进入链所有失败分支的文案都带具体原因。
 *
 *   ① enterPresetDungeon("")      → 「没有指定要进入的副本」
 *   ② enterPresetDungeon(未知id)  → 「地图集里没有 id=…」+ 指出可能的两种原因
 *   ③ resolvePresetDungeonEx      → Ex 版返回结构化 fail（人话）
 *   ④ dungeonSaveFailMsg          → saveDungeon 三种 reason 的人话（archive_full/invalid/write_failed）
 *   ⑤ enterSpaceCabin(不存在的车) → 「找不到载具（…）——可能已卖出或报废」
 *
 * 运行：node test-host/dungeon-enter-reason.test.mjs
 */
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(resolve(tmpdir(), "dgnreason-"));

/* ── 打包 dungeonFlow.ts（需要 window/location 桩） ── */
globalThis.window = globalThis.window || { addEventListener() {}, parent: { postMessage() {} } };
globalThis.location = globalThis.location || { search: "" };
const flowFile = resolve(outDir, "dungeonFlow.mjs");
execSync(
  `npx esbuild vue/src/convoy/dungeonFlow.ts --bundle --format=esm --outfile="${flowFile}" ` +
  `--loader:.png=dataurl --loader:.json=json`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" },
);
const flow = await import(`file://${flowFile.replace(/\\/g, "/")}`);

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/* ══════════════════════════════════════════════════════════════
   ① 空 id：没有指定副本
   ══════════════════════════════════════════════════════════════ */
section("① 空 id 提示「没有指定」");
{
  const r = await flow.enterPresetDungeon("");
  ok(r.ok === false, "空 id → 失败");
  ok(String(r.msg || "").includes("没有指定要进入的副本"), "文案说明没指定：" + r.msg);
}

/* ══════════════════════════════════════════════════════════════
   ② 未知 id：地图集里没有 + 两种可能原因
   ══════════════════════════════════════════════════════════════ */
section("② 未知 id 提示「地图集里没有」");
{
  const r = await flow.enterPresetDungeon("no_such_place");
  ok(r.ok === false, "未知 id → 失败");
  const m = String(r.msg || "");
  ok(m.includes("无法进入"), "文案以「无法进入」开头：" + m.slice(0, 30));
  ok(m.includes("id=no_such_place"), "带上了具体 id：" + m.includes("id=no_such_place"));
  ok(m.includes("maps/dungeon/index.json"), "指出了清单文件位置");
  ok(m.includes("地图集还没加载") && m.includes("改名"), "说明了两种可能原因");
}

/* ══════════════════════════════════════════════════════════════
   ③ Ex 版结构化 fail
   ══════════════════════════════════════════════════════════════ */
section("③ resolvePresetDungeonEx 结构化 fail");
{
  const r = await flow.resolvePresetDungeonEx("no_such_place");
  ok(r && r.save === null && typeof r.fail === "string", "返回 { save: null, fail }");
  ok(String(r.fail).includes("id=no_such_place"), "fail 也是人话带 id");
}

/* ══════════════════════════════════════════════════════════════
   ④ 存档失败 reason → 人话
   ══════════════════════════════════════════════════════════════ */
section("④ dungeonSaveFailMsg 三种 reason");
{
  ok(flow.dungeonSaveFailMsg("archive_full").includes("存档总量已满"), "archive_full → 已满 + 指路（删副本/调上限）");
  ok(flow.dungeonSaveFailMsg("archive_full").includes("存档总量上限"), "告诉用户去调哪个设置");
  ok(flow.dungeonSaveFailMsg("invalid").includes("结构不完整"), "invalid → 数据不完整");
  ok(flow.dungeonSaveFailMsg("write_failed").includes("写入失败"), "write_failed → 写入失败");
  ok(flow.dungeonSaveFailMsg("").includes("未知原因"), "空 reason → 未知原因兜底");
}

/* ══════════════════════════════════════════════════════════════
   ④b 旧档配置对齐（alignPresetSpec）：清单升级后旧档读到新目标
   ══════════════════════════════════════════════════════════════ */
section("④b alignPresetSpec 旧档对齐");
{
  const preset = { id: "cafe", title: "街角咖啡店", file: "cafe.json", kind: "space", type: "cafe",
    objectives: [{ type: "explore", count: 1, desc: "在吧台边坐一会儿", at: { x: -9, y: 5, r: 3 } }],
    rewards: [{ name: "干粮", count: 1 }], rules: [], interacts: [{ kind: "吧台", action: "drink" }] };
  const oldSave = { ver: 2, key: "convoyDungeonPresetcafe", kind: "space", subtype: "cafe",
    source: "preset", title: "街角咖啡店", presetId: "cafe", savedAt: 1,
    spec: { title: "街角咖啡店", desc: "旧描述", objectives: [{ type: "explore", count: 1, desc: "在吧台边坐一会儿" }],
      rewards: [], rules: [], interact: [], weather: "室内", time: "灯光" }, spawns: [] };
  flow.alignPresetSpec(oldSave, preset);
  ok(oldSave.spec.objectives[0].at && oldSave.spec.objectives[0].at.x === -9, "旧目标补上 at 坐标");
  ok(Array.isArray(oldSave.spec.rewards) && oldSave.spec.rewards.length === 1, "奖励清单对齐");
  ok(oldSave.spec.desc === "旧描述" && oldSave.spec.weather === "室内", "用户字段不被碰");
  const before = JSON.stringify(oldSave.spec.rewards);
  flow.alignPresetSpec(oldSave, preset);
  ok(JSON.stringify(oldSave.spec.rewards) === before, "对齐幂等（二次调用不再变）");
  const other = { ...oldSave, presetId: "villa" };
  const otherSpec = JSON.stringify(other.spec);
  flow.alignPresetSpec(other, preset);
  ok(JSON.stringify(other.spec) === otherSpec, "不同源的档不对齐");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 载具舱室：车不存在
   ══════════════════════════════════════════════════════════════ */
section("⑤ enterSpaceCabin 车不存在");
{
  const r = await flow.enterSpaceCabin("ghost_pickup", "cockpit");
  ok(r.ok === false, "不存在的车 → 失败");
  const m = String(r.msg || "");
  ok(m.includes("找不到载具"), "文案说明找不到载具：" + m.slice(0, 40));
  ok(m.includes("ghost_pickup"), "带上了具体车辆 id");
  ok(m.includes("卖出") || m.includes("报废"), "说明了可能原因（已卖出/报废）");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
