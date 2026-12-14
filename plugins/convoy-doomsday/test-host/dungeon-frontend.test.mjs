/**
 * dungeon-frontend.test.mjs —— 副本前端链路（M1a）
 * ================================================================
 * 覆盖：
 *   ① 路段里的**副本感应圈**真的被摆出来了（Tiled 对象层 portalID = "dungeon:<id>"）
 *   ② 感应圈**不在**右端岔路门 / 左端返回门的位置（不能挡路、不能串道）
 *   ③ spec 没给 dungeons 时 → 不摆感应圈（地图集没预制副本时路段照常）
 *   ④ portalID 解析：只认 "dungeon:" 前缀，普通岔路门不受影响
 *   ⑤ 副本关卡名：convoyDungeon 前缀 + ASCII slug（不能带中文/符号）
 *
 * 被测代码用 esbuild 打包成 Node 可加载的模块（对**真代码**断言）。
 * 运行：node test-host/dungeon-frontend.test.mjs
 */
import { execSync } from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const outDir = mkdtempSync(resolve(tmpdir(), "dungeonfe-"));

/* ── 打包 segmentMap.ts（纯几何，无 import） ── */
const segFile = resolve(outDir, "segmentMap.mjs");
execSync(`npx esbuild vue/src/convoy/segmentMap.ts --bundle --format=esm --outfile="${segFile}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" });
const seg = await import(`file://${segFile.replace(/\\/g, "/")}`);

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

/* ── 断言框架 ── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/** 造一个最小可用的路段 spec */
function makeSpec(over = {}) {
  return {
    seg: 3,
    seed: 12345,
    type: "郊野公路",
    weather: "阴",
    time: "黄昏",
    risk: "safe",
    narration: "测试路段。",
    enemies: [],
    chests: [],
    ...over,
  };
}

/** 取tiled 对象层里所有 LEVEL_TRANSITION 的 portalID */
function portalIdsOf(tiled) {
  const out = [];
  for (const layer of (tiled?.layers || [])) {
    if (layer?.type !== "objectgroup" || !Array.isArray(layer.objects)) continue;
    for (const o of layer.objects) {
      const props = Array.isArray(o.properties)
        ? Object.fromEntries(o.properties.map((p) => [p.name, p.value]))
        : (o.properties || {});
      if (props.entity_type === "LEVEL_TRANSITION") out.push({ id: String(props.portalID || ""), x: o.x, y: o.y });
    }
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════
   ① 副本感应圈被摆出来
   ══════════════════════════════════════════════════════════════ */
section("① 路段副本感应圈");
{
  const spec = makeSpec({
    dungeons: [
      { presetId: "basementCellar", title: "塌方地窖" },
      { presetId: "secondCellar", title: "塌方地窖·二层" },
    ],
  });
  const b = seg.buildSegmentTiled(spec);
  const portals = portalIdsOf(b.tiled);
  const dPortals = portals.filter((p) => p.id.startsWith("dungeon:"));
  ok(dPortals.length === 2, "摆出 2 个副本感应圈（实际 " + dPortals.length + "）");
  ok(dPortals.some((p) => p.id === "dungeon:basementCellar"), "portalID 带 dungeon: 前缀：" + dPortals.map((p) => p.id).join(","));
  ok(dPortals.some((p) => p.id === "dungeon:secondCellar"), "第二个副本门也在");
  const fullNames = [];
  for (const layer of (b.tiled?.layers || [])) {
    if (layer?.type !== "objectgroup") continue;
    for (const o of (layer.objects || [])) {
      const props = Array.isArray(o.properties) ? Object.fromEntries(o.properties.map((p) => [p.name, p.value])) : {};
      if (String(props.portalID || "").startsWith("dungeon:")) fullNames.push(String(props.full_name || ""));
    }
  }
  ok(fullNames.includes("塌方地窖"), "副本门带显示名（full_name）：" + JSON.stringify(fullNames));
}

/* ══════════════════════════════════════════════════════════════
   ② 感应圈不与岔路门/返回门重叠
   ══════════════════════════════════════════════════════════════ */
section("② 感应圈位置不挡路");
{
  const spec = makeSpec({ dungeons: [{ presetId: "a", title: "A" }, { presetId: "b", title: "B" }, { presetId: "c", title: "C" }] });
  const b = seg.buildSegmentTiled(spec);
  const portals = portalIdsOf(b.tiled);
  const dPortals = portals.filter((p) => p.id.startsWith("dungeon:"));
  const W = b.tiled.width;
  const exitX = (W - 3) * 32;              // 右端岔路门
  const backX = 32;                         // 左端返回门（BACK_PORTAL_COL = 1 → x=32）
  ok(dPortals.every((p) => Math.abs(p.x - exitX) > 64), "副本门不与右端岔路门重叠");
  ok(dPortals.every((p) => Math.abs(p.x - backX) > 64), "副本门不与左端返回门重叠");
  const xs = dPortals.map((p) => p.x).sort((a, b) => a - b);
  ok(new Set(xs).size === xs.length, "副本门彼此不重叠（不同列）");
  ok(xs.every((x) => x > 0 && x < exitX), "副本门都在路段中段（没跑到岔路门那边）");
}

/* ══════════════════════════════════════════════════════════════
   ③ 没有 dungeons → 不摆感应圈
   ══════════════════════════════════════════════════════════════ */
section("③ 无副本清单时不摆门");
{
  const b = seg.buildSegmentTiled(makeSpec());
  const dPortals = portalIdsOf(b.tiled).filter((p) => p.id.startsWith("dungeon:"));
  ok(dPortals.length === 0, "没有副本清单 → 0 个副本门");
  const all = portalIdsOf(b.tiled);
  ok(all.length >= 2, "常规的门还在（返回门 + 岔路门）：" + all.map((p) => p.id).join(","));
}

/* ══════════════════════════════════════════════════════════════
   ④ portalID 解析
   ══════════════════════════════════════════════════════════════ */
section("④ portalID 解析");
{
  ok(flow.parseDungeonPortal("dungeon:basementCellar") === "basementCellar", "副本门能解析出 presetId");
  ok(flow.parseDungeonPortal("convoySeg3") === null, "普通岔路门不受影响");
  ok(flow.parseDungeonPortal("exit:dungeon") === null, "退出门的 portalID 不是副本入口");
  ok(flow.parseDungeonPortal("") === null, "空值安全");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 副本关卡名
   ══════════════════════════════════════════════════════════════ */
section("⑤ 副本关卡名");
{
  ok(flow.dungeonLevelName("basementCellar") === "convoyDungeonPresetbasementCellar", "关卡名：" + flow.dungeonLevelName("basementCellar"));
  const cn = flow.dungeonLevelName("地窖");
  ok(/^convoyDungeonPreset[A-Za-z0-9_]*$/.test(cn), "中文 id 被洗成 ASCII slug：" + cn);
  ok(cn !== "convoyDungeonPreset", "中文 id 的 slug 为空时补了哈希后缀（不撞名）：" + cn);
  ok(flow.dungeonLevelName("地窖") !== flow.dungeonLevelName("地穴"), "两个中文 id 不撞名");
  ok(flow.dungeonLevelName("basementCellar") !== flow.dungeonLevelName("地窖"), "不同 id 不撞名");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 房间编译器：设计单 → Tiled（纯程序、确定性）
   ══════════════════════════════════════════════════════════════ */
section("⑥ 副本房间编译器");
{
  const compose = await import(`file://${(await (async () => {
    const f = resolve(outDir, "dungeonCompose.mjs");
    execSync(
      `npx esbuild vue/src/convoy/dungeonCompose.ts --bundle --format=esm --outfile="${f}"`,
      { cwd: resolve(__dirname, ".."), stdio: "pipe" },
    );
    return f;
  })()).replace(/\\/g, "/")}`);
  const { composeDungeonRoom, themeToTerrainId } = compose;

  const design = {
    version: 1,
    room: { size: "medium", layout: "chambers", theme: "cellar" },
    features: [{ kind: "crates", at: "center", size: "medium" }, { kind: "water", at: "north", size: "small" }],
    enemies: [{ arch: "enemy_wanderer", count: 2 }, { arch: "enemy_hound", count: 1 }],
    chests: [{ tier: 2 }],
    objectives: [{ type: "kill", count: 3, desc: "清场" }],
    rewards: [{ name: "废铁零件", count: 2 }],
    interact: [{ kind: "stash", desc: "墙角有半包零件" }],
    title: "塌方地窖",
    desc: "测试用副本。",
  };
  const pal = { dirt: 7737, dirtAlt: 7741, wall: 7406, tree: 7406, water: 7940, chest: 58, portal: 7905 };
  const r = composeDungeonRoom(design, pal, 12345);

  ok(r.width === 32 && r.height === 20, `medium 尺寸 = 32×20（实际 ${r.width}×${r.height}）`);
  const layers = r.tiled.layers || [];
  ok(layers.filter((l) => l.type === "tilelayer").length === 2, "两个图块层（Ground / Props）");
  ok(layers.some((l) => l.type === "objectgroup"), "有对象层");
  const objs = (layers.find((l) => l.type === "objectgroup") || {}).objects || [];
  const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
  ok(objs.some((o) => propsOf(o).entity_type === "SPAWN_POINT"), "有入口出生点");
  const exit = objs.find((o) => propsOf(o).portalID === "exit:dungeon");
  ok(!!exit, "有出口门（portalID=exit:dungeon）");
  ok(objs.some((o) => propsOf(o).entity_type === "CHEST"), "有宝箱对象");

  ok(r.blockedCells.length === r.width * r.height, "碰撞数组长度 = 宽×高");
  ok(r.blockedCells[0] === 1, "左上角是墙（被挡）");
  ok(r.blockedCells[(r.height - 1) * r.width + 2] === 1, "底部外墙被挡");

  // 敌人内容清单：数量 = 各组 count 之和，且带 entity_type
  ok(r.spawns.filter((s) => s.kind === "enemy").length === 3, "刷出 3 个敌人（实际 " + r.spawns.filter((s) => s.kind === "enemy").length + "）");
  const walker = r.spawns.find((s) => s.kind === "enemy" && s.id.startsWith("enemy_wanderer"));
  ok(walker && walker.entityType === "ZOMBIE", "敌人带 entity_type（ZOMBIE）：" + (walker && walker.entityType));
  ok(r.spawns.some((s) => s.kind === "npc"), "交互点也进内容清单");

  // 落点不在墙上（blocked=0）——否则怪/交互点会卡在墙里
  const inWall = r.spawns.filter((s) => {
    const c = Math.round(s.x + r.width / 2);
    const rr = Math.round(s.y + r.height / 2);
    return r.blockedCells[rr * r.width + c] === 1;
  });
  ok(inWall.length === 0, "所有内容落点都不在墙上（实际卡墙 " + inWall.length + " 个）");

  // 确定性：同 seed → 完全一致
  const r2 = composeDungeonRoom(design, pal, 12345);
  ok(JSON.stringify(r.tiled) === JSON.stringify(r2.tiled), "同 seed → 同一张图（确定性）");
  const r3 = composeDungeonRoom(design, pal, 999);
  ok(JSON.stringify(r.tiled) !== JSON.stringify(r3.tiled), "换 seed → 不同的图");

  // 尺寸档位
  const small = composeDungeonRoom({ ...design, room: { ...design.room, size: "small" } }, pal, 1);
  const large = composeDungeonRoom({ ...design, room: { ...design.room, size: "large" } }, pal, 1);
  ok(small.width === 24 && small.height === 16, "small = 24×16");
  ok(large.width === 44 && large.height === 26, "large = 44×26");

  // 主题 → 地形参考 id
  ok(themeToTerrainId("cellar") === "basement", "主题 cellar → basement 材质");
  ok(themeToTerrainId("不存在的") === "basement", "未知主题 → 兜底 basement");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
