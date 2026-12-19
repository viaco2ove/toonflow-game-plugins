/**
 * dungeon-place-edit.test.mjs —— 副本编辑器相关的数据层（2026-12-19）
 * ================================================================
 * 覆盖：
 *   ① composeDungeonRoom 支持 customWalls（编辑器加的障碍）→ 碰撞格 + 图块同步
 *   ② composeDungeonRoom 支持 interact[].at（编辑器拖动后的落点）→ 实体落在那
 *   ③ composeDungeonRoom 把 interact[].sprite 传给 spawns（物件形象上屏）
 *   ④ 障碍格不会被当成可放置位（物件不会落进墙里）
 *
 * 运行：node test-host/dungeon-place-edit.test.mjs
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

/* ── 打包前端模块 ── */
const outDir = mkdtempSync(resolve(tmpdir(), "dgnplace-"));
async function bundle(name, entry) {
  const f = resolve(outDir, `${name}.mjs`);
  execSync(`npx esbuild vue/src/convoy/${entry} --bundle --format=esm --outfile="${f}" --loader:.png=dataurl --loader:.json=json`,
    { cwd: PLUGIN, stdio: "pipe" });
  return import(pathToFileURL(f).href);
}
const C = await bundle("dungeonCompose", "dungeonCompose.ts");

const PAL = { dirt: 7737, dirtAlt: 7741, wall: 7406, stone: 7740, wood: 7741 };
function design(interact) {
  return {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    enemies: [],
    chests: [],
    interact: interact || [],
    objectives: [],
    rewards: [],
  };
}

/* ══════════════════════════════════════════════════════════════
   ① 自定义障碍 → 碰撞格 + 图块
   ══════════════════════════════════════════════════════════════ */
section("① 自定义障碍（副本编辑器加的）");
{
  const d = design([]);
  const room = C.composeDungeonRoom(d, PAL, 12345, { customWalls: [[10, 8]] });
  const props = room.tiled.layers.find((l) => l.name === "Props");
  const W = room.tiled.width;
  ok(props.data[8 * W + 10] === PAL.wall, "自定义障碍格写进了 Props 图块");
  const blocked = room.blockedCells || [];
  ok(Array.isArray(blocked) && Number(blocked[8 * W + 10]) === 1, "自定义障碍格进了碰撞表（blockedCells[8*W+10]）");
}

/* ══════════════════════════════════════════════════════════════
   ② interact[].at → 实体落点（编辑器拖动后）
   ══════════════════════════════════════════════════════════════ */
section("② 物件落点（at）");
{
  const d = design([{ kind: "报纸", type: "dialog", desc: "旧报纸", at: { x: 3, y: 2 } }]);
  const room = C.composeDungeonRoom(d, PAL, 999, {});
  const sp = (room.spawns || []).find((s) => s.kind === "npc");
  ok(!!sp, "interact 落了实体");
  ok(sp && Math.abs(sp.x - 3) < 0.001 && Math.abs(sp.y - 2) < 0.001, "实体落在 at 指定的位置：" + (sp ? `${sp.x},${sp.y}` : "无"));
}

/* ══════════════════════════════════════════════════════════════
   ③ interact[].sprite → spawns 带上（物件形象）
   ══════════════════════════════════════════════════════════════ */
section("③ 物件形象（sprite）");
{
  const d = design([{ kind: "报纸", type: "dialog", desc: "旧报纸", sprite: "asset:abc123" }]);
  const room = C.composeDungeonRoom(d, PAL, 999, {});
  const sp = (room.spawns || []).find((s) => s.kind === "npc");
  ok(sp && String(sp.sprite || "") === "asset:abc123", "spawns 带上了物件形象：" + (sp ? sp.sprite : "无"));
}

/* ══════════════════════════════════════════════════════════════
   ④ 障碍格不可放置（物件不会落进墙里）
   ══════════════════════════════════════════════════════════════ */
section("④ 障碍格不可放置");
{
  const d = design([{ kind: "报纸", type: "dialog", desc: "旧报纸", at: { x: 0, y: 0 } }]);
  // 把 at 指向程序外墙（格 0,0）→ 应回退到随机空地（不是墙里）
  const room = C.composeDungeonRoom(d, PAL, 777, {});
  const sp = (room.spawns || []).find((s) => s.kind === "npc");
  const W = room.tiled.width;
  const props = room.tiled.layers.find((l) => l.name === "Props");
  const c = Math.round(sp.x + W / 2);
  const r = Math.round(sp.y + W / 2);
  const isWallCell = props.data[r * W + c] === PAL.wall;
  ok(!isWallCell, "回退落点不是墙：" + `(${c},${r})`);
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
