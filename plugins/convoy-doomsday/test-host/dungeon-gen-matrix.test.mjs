/**
 * dungeon-gen-matrix.test.mjs —— 副本生成矩阵与预制图覆盖（M1c）
 * ================================================================
 * 用户要求（2026-12-14）：
 *   · 「生成新副本」按钮改成可拖动可全屏的弹窗，选**类型 → 子类型 → 生成方式 → 副本信息**
 *   · 生成方式增加 **agent图**（先生成原型图再切图生成副本地图）
 *   · 给**每一种类型（含子类型）**都生成「原型图切图」的预制副本地图
 *     （插件内 maps/dungeon + 两个地图集 maps/dungeon）
 *
 * 本测试钉住：
 *   ① 类型矩阵：3 个剧情子类型 + 12 个空间子类型 = 15 种，每种有 id/label/theme
 *   ② 生成方式枚举含 agent_img，且每种方式都有说明与成本档
 *   ③ **每种子类型至少有一个预制副本**（清单 index.json 覆盖矩阵）
 *   ④ 预制地图文件结构合法（尺寸/图集引用/对象层入口+出口/blockedCells 长度）
 *   ⑤ 图集 PNG 真实存在
 *   ⑥ 插件内与两个地图集的清单**内容一致**（三处不会漂移）
 *
 * 运行：node test-host/dungeon-gen-matrix.test.mjs
 */
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "fs";
import { tmpdir } from "os";
import { pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, "../../..");

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/* ── 打包前端类型矩阵（dungeonTypes.ts）── */
const outDir = mkdtempSync(resolve(tmpdir(), "dgnmatrix-"));
const typesFile = resolve(outDir, "dungeonTypes.mjs");
execSync(`npx esbuild vue/src/convoy/dungeonTypes.ts --bundle --format=esm --outfile="${typesFile}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" });
const T = await import(pathToFileURL(typesFile).href);

/* ── 三处地图目录 ── */
const MAPS_DIRS = [
  resolve(REPO, "plugins/convoy-doomsday/vue/public/maps"),
  resolve(REPO, "workshops/convoy-doomsday/map_design/末哥超凡公路之诡异降临/maps"),
  resolve(REPO, "workshops/convoy-doomsday/map_design/末世选择，从解析神明开始成神/maps"),
];

/* ══════════════════════════════════════════════════════════════
   ① 类型矩阵
   ══════════════════════════════════════════════════════════════ */
section("① 类型矩阵");
{
  const kinds = T.DUNGEON_KINDS;
  ok(kinds.length === 2, "两大类：剧情副本 / 空间副本（实际 " + kinds.length + "）");
  const story = kinds.find((k) => k.id === "story");
  const space = kinds.find((k) => k.id === "space");
  ok(story && story.subtypes.length === 3, "剧情副本 3 个子类型（任务/纯剧情/诡异）");
  ok(space && space.subtypes.length === 12, "空间副本 12 个子类型（四舱室+营地基地+异空间别墅小区+商店餐馆咖啡店）");
  const all = T.allSubtypes();
  ok(all.length === 15, `子类型合计 15 种（实际 ${all.length}）`);
  const ids = all.map((x) => x.subtype.id);
  ok(new Set(ids).size === ids.length, "子类型 id 不重复");
  ok(all.every((x) => !!x.subtype.label && !!x.subtype.theme), "每个子类型都有中文名与题材提示");
  // 设计文档里的原始清单必须全覆盖
  const expect = ["quest", "pure_story", "weird", "cockpit", "cargo", "passenger", "activity",
    "camp", "base", "personal", "villa", "community", "shop", "restaurant", "cafe"];
  const missing = expect.filter((e) => !ids.includes(e));
  ok(missing.length === 0, "设计文档里的 15 个子类型全覆盖" + (missing.length ? "（缺 " + missing.join(",") + "）" : ""));
}

/* ══════════════════════════════════════════════════════════════
   ② 生成方式（含 agent图）
   ══════════════════════════════════════════════════════════════ */
section("② 生成方式");
{
  const modes = T.DUNGEON_GEN_MODES;
  const ids = modes.map((m) => m.id);
  ok(ids.includes("agent_img"), "生成方式含 **agent图**：" + ids.join(","));
  ok(ids.includes("agent") && ids.includes("preset") && ids.includes("fallback"), "agent / preset / fallback 都在");
  ok(ids.includes("auto"), "含 auto（概率）");
  ok(modes.every((m) => !!m.label && !!m.hint && !!m.cost), "每种方式都有标签/说明/成本档");
  ok(modes.find((m) => m.id === "agent_img").cost === "image", "agent图 的成本档是 image（要生图）");
}

/* ══════════════════════════════════════════════════════════════
   ③ 预制图覆盖：每种子类型至少一个预制副本
   ══════════════════════════════════════════════════════════════ */
section("③ 每种子类型都有预制副本");
{
  for (const mapsDir of MAPS_DIRS) {
    const idxPath = resolve(mapsDir, "dungeon/index.json");
    if (!existsSync(idxPath)) { ok(false, `缺清单 ${idxPath}`); continue; }
    const idx = JSON.parse(readFileSync(idxPath, "utf-8"));
    const list = Array.isArray(idx.dungeons) ? idx.dungeons : [];
    const types = new Set(list.map((d) => `${d.kind}/${d.type}`));
    const need = T.allSubtypes().map((x) => `${x.kind}/${x.subtype.id}`);
    const miss = need.filter((n) => !types.has(n));
    ok(miss.length === 0, `${mapsDir.split(/[\\/]/).slice(-2).join("/")}：15 种子类型全覆盖（共 ${list.length} 个预制副本）`
      + (miss.length ? "，缺 " + miss.join(",") : ""));
    ok(list.length >= 15, `预制副本数 ≥ 15（实际 ${list.length}）`);
  }
}

/* ══════════════════════════════════════════════════════════════
   ④ 预制地图结构 + ⑤ 图集存在 + ⑥ 三处清单一致
   ══════════════════════════════════════════════════════════════ */
section("④⑤ 预制地图结构与图集");
{
  const idx = JSON.parse(readFileSync(resolve(MAPS_DIRS[0], "dungeon/index.json"), "utf-8"));
  let bad = [];
  let noAtlas = [];
  for (const d of idx.dungeons) {
    const p = resolve(MAPS_DIRS[0], "dungeon", d.file);
    if (!existsSync(p)) { bad.push(`${d.id}(缺文件)`); continue; }
    const m = JSON.parse(readFileSync(p, "utf-8"));
    const objs = (m.layers || []).filter((l) => l.type === "objectgroup").flatMap((l) => l.objects || []);
    const props = (o) => Object.fromEntries((o.properties || []).map((x) => [x.name, x.value]));
    const hasEntry = objs.some((o) => props(o).entity_type === "SPAWN_POINT");
    const hasExit = objs.some((o) => props(o).portalID === "exit:dungeon");
    if (!hasEntry || !hasExit) bad.push(`${d.id}(入口${hasEntry ? "有" : "无"}/出口${hasExit ? "有" : "无"})`);
    if (!(m.width > 0 && m.height > 0)) bad.push(`${d.id}(尺寸异常)`);
    if (!Array.isArray(m.blockedCells) || m.blockedCells.length !== m.width * m.height) bad.push(`${d.id}(碰撞掩码长度不符)`);
    const ts = (m.tilesets || [])[0];
    if (!ts || !ts.image) bad.push(`${d.id}(无图集引用)`);
    else {
      // 图集路径是相对地图文件的（"../images/dungeon/<id>.png"）→ 相对 maps/ 目录解析
      const rel = String(ts.image).replace(/^\.\.\//, "");
      const atlas = resolve(MAPS_DIRS[0], rel);
      if (!existsSync(atlas)) noAtlas.push(`${d.id}(图集缺失 ${ts.image})`);
    }
  }
  ok(bad.length === 0, "全部预制地图结构合法（入口/出口/尺寸/碰撞/图集引用）" + (bad.length ? "：" + bad.join(",") : ""));
  ok(noAtlas.length === 0, "全部图集 PNG 存在" + (noAtlas.length ? "：" + noAtlas.join(",") : ""));
}

section("⑥ 三处清单一致");
{
  const idxs = MAPS_DIRS.map((d) => {
    const p = resolve(d, "dungeon/index.json");
    return existsSync(p) ? readFileSync(p, "utf-8") : "";
  });
  ok(idxs.every((x) => x === idxs[0]), "插件内与两个地图集的清单内容一致（不会漂移）");
  // 每处的地图文件与图集数量一致
  for (const d of MAPS_DIRS) {
    const jsonCount = readdirSync(resolve(d, "dungeon")).filter((f) => f.endsWith(".json") && f !== "index.json").length;
    const atlasDir = resolve(d, "images/dungeon");
    const atlasCount = existsSync(atlasDir) ? readdirSync(atlasDir).filter((f) => f.endsWith(".png")).length : 0;
    ok(jsonCount === atlasCount && jsonCount >= 15,
      `${d.split(/[\\/]/).slice(-2).join("/")}：地图 ${jsonCount} 个 / 图集 ${atlasCount} 个，一一对应`);
  }
}

/* ══════════════════════════════════════════════════════════════
   ⑦ 骰子 + 物件/事件字段
   ══════════════════════════════════════════════════════════════ */
section("⑦ 骰子与物件/事件");
{
  // ⑦a 表单里有「物件 / 事件」两个字段
  const f0 = T.DEFAULT_GEN_FORM;
  ok(typeof f0.props === "string" && typeof f0.events === "string", "表单带 props / events 字段");

  // ⑦b 每个子类型都有物件池与事件池
  const subs = T.allSubtypes().map((x) => x.subtype.id);
  const noPools = subs.filter((id) => {
    const p = T.SUBTYPE_POOLS[id];
    return !p || !Array.isArray(p.props) || !p.props.length || !Array.isArray(p.events) || !p.events.length;
  });
  ok(noPools.length === 0, "15 种子类型都有物件池 + 事件池" + (noPools.length ? "（缺 " + noPools.join(",") + "）" : ""));

  // ⑦c 骰子：同 seed 可复现
  const base = { ...T.DEFAULT_GEN_FORM, kind: "space", subtype: "cafe" };
  const a = T.rollDungeonForm(base, 12345);
  const b = T.rollDungeonForm(base, 12345);
  ok(a.title === b.title && a.props === b.props && a.events === b.events, "同 seed → 同样结果（可复现）");
  const c = T.rollDungeonForm(base, 999);
  ok(c.title !== a.title || c.props !== a.props || c.events !== a.events, "换 seed → 不同结果");

  // ⑦d 骰子填满了所有字段
  ok(!!a.title && a.title.length > 0, "骰子填了副本名：" + a.title);
  ok(!!a.desc, "骰子填了背景：" + a.desc);
  ok(!!a.props && a.props.split("、").length >= 2, "骰子填了物件（≥2 项）：" + a.props);
  ok(!!a.events, "骰子填了事件：" + a.events);
  ok(!!a.weather && !!a.time, "骰子填了天气时段：" + a.weather + a.time);
  ok(a.risk === "safe" || a.risk === "danger", "骰子填了危险度：" + a.risk);
  ok(a.dangerLv >= 1 && a.dangerLv <= 3, "骰子填了强度档：" + a.dangerLv);

  // ⑦e 子类型切换后，骰子用的是**该子类型**的池
  const q = T.rollDungeonForm({ ...T.DEFAULT_GEN_FORM, kind: "story", subtype: "quest" }, 4242);
  const cafe = T.rollDungeonForm({ ...T.DEFAULT_GEN_FORM, kind: "space", subtype: "cafe" }, 4242);
  const pool = T.SUBTYPE_POOLS.cafe;
  const cafeHit = pool.props.some((p) => q.props.includes(p)) === false;
  ok(cafeHit, "不同子类型用各自的物件池（咖啡店池：'" + pool.props[0] + "'）");
  ok(q.props !== cafe.props, "quest 与 cafe 的骰子结果不同");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
