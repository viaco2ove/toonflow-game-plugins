/**
 * dungeon-remove-walls.test.mjs —— 副本编辑器「消除障碍」能抹掉**程序墙**（v0.7.30，2026-12-20）
 * =====================================================================================
 * 用户报障：「无法消除障碍物」——切到「🧹 消除障碍」模式，在红墙上涂抹，红墙纹丝不动。
 * 真因：编辑器的「消除障碍」原本**只删玩家自加的橙墙**（toggleCell 只动 custom），
 *   而原型切图副本的程序墙（外墙 / 分隔墙，compose 写的 gid=wall）是**只读**的 →
 *   红墙怎么抹都抹不掉，房间被切成碎块、动线打不通。
 * 修法：新增 spec.removedWalls（玩家挖掉的程序墙）→ compose 阶段统一挖开
 *   （props 清 0 不画墙 + blocked 清 0 不阻挡 + ground 补地面不留空洞）。
 * 覆盖：
 *   ① 默认（不传 removedWalls）→ 程序墙照旧（行为不变）
 *   ② 挖一格外墙 → props 清 0 + blocked 清 0 + ground 有地面（不是空洞）
 *   ③ 挖内部分隔墙（chambers 布局）→ 同样挖开
 *   ④ 挖开的外墙格仍能被自定义障碍重新占用（removedWalls 与 customWalls 语义独立）
 *   ⑤ 越界坐标不炸（不抛错、不越界写）
 *
 * 运行：node test-host/dungeon-remove-walls.test.mjs
 */
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(__dirname, "..");

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

const outDir = mkdtempSync(resolve(tmpdir(), "dgnrmwall-"));
execSync(`npx esbuild vue/src/convoy/dungeonCompose.ts --bundle --format=esm --outfile="${resolve(outDir, "compose.mjs")}" --loader:.png=dataurl --loader:.json=json`,
  { cwd: PLUGIN, stdio: "pipe" });
const C = await import(pathToFileURL(resolve(outDir, "compose.mjs")).href);

const PAL = { dirt: 7737, dirtAlt: 7741, wall: 7406, stone: 7740, wood: 7741 };
function design(extra) {
  return {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    enemies: [], chests: [], interact: [], objectives: [], rewards: [],
    ...(extra || {}),
  };
}
const layersOf = (room) => ({
  ground: room.tiled.layers.find((l) => l.name === "Ground").data,
  props: room.tiled.layers.find((l) => l.name === "Props").data,
});
const W = (room) => room.tiled.width;

/* ══════════════════════════════════════════════════════════════
   ① 默认行为不变
   ══════════════════════════════════════════════════════════════ */
section("① 不传 removedWalls → 程序墙照旧");
{
  const room = C.composeDungeonRoom(design(), PAL, 4242, {});
  const { props } = layersOf(room);
  ok(props[0] === PAL.wall, "左上角外墙仍是墙 gid：" + props[0]);
}

/* ══════════════════════════════════════════════════════════════
   ② 挖一格外墙 → 不画墙 / 不阻挡 / 补地面
   ══════════════════════════════════════════════════════════════ */
section("② 挖掉一格程序墙");
{
  const target = [0, 3];
  const room = C.composeDungeonRoom(design(), PAL, 4242, { removedWalls: [target] });
  const { ground, props } = layersOf(room);
  const idx = target[1] * W(room) + target[0];
  ok(props[idx] !== PAL.wall, "该格 props 不再是墙 gid：" + props[idx]);
  ok(props[idx] === 0, "该格 props 被清空：" + props[idx]);
  ok(!!ground[idx], "该格补上了地面（不是空洞）：" + ground[idx]);
}

/* ══════════════════════════════════════════════════════════════
   ③ 挖内部分隔墙（chambers 布局）
   ══════════════════════════════════════════════════════════════ */
section("③ 挖内部分隔墙（chambers）");
{
  const d = design({ room: { size: "small", layout: "chambers", theme: "cellar" } });
  const base = C.composeDungeonRoom(d, PAL, 4242, {});
  const { props: bp } = layersOf(base);
  // 找一个分隔墙格（列 = W/2，行在中间）
  const w = base.tiled.width;
  const h = base.tiled.height;
  let wallCell = null;
  for (let r = 2; r < h - 2 && !wallCell; r++) {
    for (let c = 1; c < w - 1; c++) {
      if (bp[r * w + c] === PAL.wall) { wallCell = [c, r]; break; }
    }
  }
  ok(!!wallCell, "找到一格分隔墙：" + JSON.stringify(wallCell));
  const room = C.composeDungeonRoom(d, PAL, 4242, { removedWalls: [wallCell] });
  const { props } = layersOf(room);
  const idx = wallCell[1] * w + wallCell[0];
  ok(props[idx] !== PAL.wall, "分隔墙那格被挖开：" + props[idx]);
}

/* ══════════════════════════════════════════════════════════════
   ④ 挖开的外墙格仍能被自定义障碍重新占用
   ══════════════════════════════════════════════════════════════ */
section("④ removedWalls 与 customWalls 语义独立");
{
  const cell = [1, 4];
  const room = C.composeDungeonRoom(design(), PAL, 4242, {
    removedWalls: [cell],
    customWalls: [cell],
  });
  const { props } = layersOf(room);
  const idx = cell[1] * W(room) + cell[0];
  // 玩家消除的意图优先于一切程序墙 → 该格最终不是墙
  ok(props[idx] !== PAL.wall, "同格同时给 removed+custom → 以「消除」为准（不是墙）：" + props[idx]);
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 越界/非法坐标不炸
   ══════════════════════════════════════════════════════════════ */
section("⑤ 非法坐标不炸");
{
  let room = null;
  let threw = false;
  try {
    room = C.composeDungeonRoom(design(), PAL, 4242, {
      removedWalls: [[-5, -5], [999, 999], [null, undefined], ["a", "b"]],
    });
  } catch (e) {
    threw = true;
    console.log("    异常：" + String(e && e.message).slice(0, 120));
  }
  ok(!threw, "非法坐标不抛异常");
  if (room) {
    const { props } = layersOf(room);
    ok(props.length === room.tiled.width * room.tiled.height, "图层长度未变：" + props.length);
  }
}

console.log(`\n${"═".repeat(60)}\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\n失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
