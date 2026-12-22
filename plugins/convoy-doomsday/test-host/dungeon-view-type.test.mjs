/**
 * dungeon-view-type.test.mjs —— 副本背景图「视角类型」下拉框（2026-12-22 副本背景图.设计.md）
 * ================================================================
 * 覆盖：
 *   ① dungeonTypes 导出 DUNGEON_VIEW_TYPES：7 个选项、value/label/prompt 齐全、与设计文档一致
 *   ② DEFAULT_VIEW_TYPE = bird_eye_view，DEFAULT_GEN_FORM.viewType 有默认值
 *   ③ 本地骰子 rollDungeonForm 会随机填 viewType（且始终是合法值）
 *   ④ DungeonGenModal.vue 有「视角类型」下拉框（v-model="form.viewType"，选项来自 DUNGEON_VIEW_TYPES）
 *   ⑤ 链路透传：App.vue 生成/保存/回显三处都带 viewType；dungeonFlow 两处 sendTick 带 viewPrompt
 *   ⑥ 落档：generateDungeon 的 spec 写入 viewType；regenerateDungeonProto 从 spec 读回
 *   ⑦ 宿主 prompt：sys_dungeon_generate_proto 用【视角】行 + 去掉硬编码"俯视偏横版"（仅当传了 viewPrompt）
 *   ⑧ AI 骰子：dice prompt 契约含 viewType；entry.ts 归一化防越界
 *
 * 运行：node test-host/dungeon-view-type.test.mjs
 */
import { execSync } from "child_process";
import { readFileSync } from "fs";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const outDir = mkdtempSync(resolve(tmpdir(), "dungeonvt-"));

/* ── 打包 dungeonTypes.ts（纯类型+常量+骰子，无外部依赖） ── */
const typesFile = resolve(outDir, "dungeonTypes.mjs");
execSync(`npx esbuild vue/src/convoy/dungeonTypes.ts --bundle --format=esm --outfile="${typesFile}"`,
  { cwd: pluginRoot, stdio: "pipe" });
const types = await import(`file://${typesFile.replace(/\\/g, "/")}`);

/* ── 源码直读（断言 UI/链路接线） ── */
const modalSrc = readFileSync(resolve(pluginRoot, "vue/src/panels/DungeonGenModal.vue"), "utf8");
const appSrc = readFileSync(resolve(pluginRoot, "vue/src/App.vue"), "utf8");
const flowSrc = readFileSync(resolve(pluginRoot, "vue/src/convoy/dungeonFlow.ts"), "utf8");
const entrySrc = readFileSync(resolve(pluginRoot, "entry.ts"), "utf8");
const promptsSrc = readFileSync(resolve(pluginRoot, "src/agents/plugins.prompts.ts"), "utf8");

/* ── 断言框架 ── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/* ═══ ① 选项表 ═══ */
section("① DUNGEON_VIEW_TYPES 选项表");
const VT = types.DUNGEON_VIEW_TYPES;
ok(Array.isArray(VT) && VT.length === 7, "导出 DUNGEON_VIEW_TYPES，共 7 个选项");
const EXPECT = [
  ["bird_eye_view", "鸟瞰图"],
  ["high_angle_overhead", "高角度斜俯视"],
  ["top_down", "正俯视 / 垂直俯视"],
  ["plan_view", "平面图"],
  ["isometric", "等距轴测图"],
  ["eye_level", "平视视角"],
  ["low_angle", "仰视视角"],
];
for (const [value, label] of EXPECT) {
  const o = (VT || []).find((v) => v.value === value);
  ok(!!o && o.label === label && typeof o.prompt === "string" && o.prompt.length >= 10,
    `选项 ${value}（${label}）存在且带 prompt 描述`);
}
ok(VT.every((v) => v.prompt && !/\n/.test(v.prompt)), "所有 prompt 是单行非空文本");

/* ═══ ② 默认值 ═══ */
section("② 默认值");
ok(types.DEFAULT_VIEW_TYPE === "bird_eye_view", "DEFAULT_VIEW_TYPE = bird_eye_view");
ok(types.DEFAULT_GEN_FORM.viewType === "bird_eye_view", "DEFAULT_GEN_FORM.viewType 有默认值");

/* ═══ ③ 本地骰子 ═══ */
section("③ 本地骰子 rollDungeonForm");
{
  const legal = new Set(EXPECT.map(([v]) => v));
  let allLegal = true;
  for (let i = 0; i < 30; i++) {
    const f = types.rollDungeonForm({ ...types.DEFAULT_GEN_FORM }, 1000 + i);
    if (!legal.has(f.viewType)) { allLegal = false; break; }
  }
  ok(allLegal, "骰 30 次 viewType 始终是合法选项值");
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    seen.add(types.rollDungeonForm({ ...types.DEFAULT_GEN_FORM }, 2000 + i).viewType);
  }
  ok(seen.size >= 3, "骰 60 次（固定种子序列）至少出现 3 种不同视角（随机性生效）");
}

/* ═══ ④ 弹窗 UI ═══ */
section("④ DungeonGenModal 下拉框");
ok(modalSrc.includes('v-model="form.viewType"'), "select 绑定 form.viewType");
ok(modalSrc.includes("视角类型"), "有「视角类型」标签");
ok(modalSrc.includes("DUNGEON_VIEW_TYPES"), "选项来自 DUNGEON_VIEW_TYPES");
ok(modalSrc.includes('import {\n  DUNGEON_KINDS, DUNGEON_GEN_MODES, DUNGEON_VIEW_TYPES') || /import\s*\{[^}]*DUNGEON_VIEW_TYPES[^}]*\}\s*from\s*"\.\.\/convoy\/dungeonTypes"/.test(modalSrc),
  "从 dungeonTypes 导入 DUNGEON_VIEW_TYPES");

/* ═══ ⑤ 链路透传 ═══ */
section("⑤ 链路透传（App.vue / dungeonFlow）");
ok(/viewType:\s*form\.viewType/.test(appSrc), "App.vue 生成时传 viewType: form.viewType");
ok(appSrc.split("viewType: form.viewType").length >= 2, "App.vue 生成 + 保存修改都带 viewType");
ok(/viewType:\s*String\(spec\.viewType \|\| DEFAULT_VIEW_TYPE\)/.test(appSrc), "App.vue 编辑回显从 spec 读 viewType（老档回退默认）");
ok(appSrc.includes("DEFAULT_VIEW_TYPE"), "App.vue 导入 DEFAULT_VIEW_TYPE");
ok(flowSrc.split("viewType, viewLabel: viewOpt.label, viewPrompt: viewOpt.prompt").length >= 2,
  "dungeonFlow 两处 sendTick(sys_dungeon_generate_proto) 都带 viewType/viewLabel/viewPrompt");
ok(flowSrc.includes("viewType?: string"), "generateDungeon opts 声明 viewType");

/* ═══ ⑥ 落档 ═══ */
section("⑥ spec 落档与读回");
ok(/genMode: mode,\s*\n\s*\/\/ ★ 背景图视角类型（2026-12-22）[\s\S]*?viewType,/.test(flowSrc),
  "generateDungeon 的 spec 写入 viewType");
ok(/_viewType = String\(\(spec as any\)\.viewType \|\| DEFAULT_VIEW_TYPE\)/.test(flowSrc) &&
  /viewType: _viewType, viewLabel: _viewOpt\.label, viewPrompt: _viewOpt\.prompt/.test(flowSrc),
  "regenerateDungeonProto 从 spec 读 viewType（老档回退默认）并带 viewPrompt 发 tick");

/* ═══ ⑦ 宿主 prompt ═══ */
section("⑦ 宿主 sys_dungeon_generate_proto prompt");
ok(entrySrc.includes("const viewPrompt = str(params?.viewPrompt).slice(0, 120)"), "宿主接收 viewPrompt（截 120 字）");
ok(entrySrc.includes("【视角】${viewPrompt}"), "prompt 追加【视角】行");
ok(entrySrc.includes("【构图】${viewPrompt}；画面正中留出一块空地"),
  "诡异构图行的机位描述让位给视角 prompt");
ok(entrySrc.includes(': "【构图】俯视偏横版 16:9 概念插画；画面正中留出一块空地'),
  "诡异构图行：无视角时保持原「俯视偏横版」措辞（老档兼容）");
ok(entrySrc.includes('? "末世废土风格，16:9 横向概念插画，用于切成图块地图。"') &&
  entrySrc.includes(': "末世废土风格，16:9 横向概念插画，俯视偏横版的室内/场地场景，用于切成图块地图。"'),
  "结尾风格行：有视角时去掉硬编码「俯视偏横版」，无视角时保持原措辞");

/* ═══ ⑧ AI 骰子 ═══ */
section("⑧ AI 骰子契约与归一化");
ok(promptsSrc.includes('"viewType":"bird_eye_view|high_angle_overhead|top_down|plan_view|isometric|eye_level|low_angle"'),
  "dice prompt 输出契约含 viewType 枚举");
ok(promptsSrc.includes("viewType（背景图视角"), "dice prompt 有 viewType 的挑选规则");
ok(entrySrc.includes('"bird_eye_view", "high_angle_overhead", "top_down", "plan_view", "isometric", "eye_level", "low_angle"'),
  "entry.ts 归一化白名单与选项表对齐");

/* ── 汇总 ── */
console.log(`\n════════════════════════════════════════`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log("\n失败明细：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
