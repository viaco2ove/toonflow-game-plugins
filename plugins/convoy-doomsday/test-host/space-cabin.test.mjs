/**
 * space-cabin.test.mjs —— 空间副本（M3a）：舱室派生 / 不占名额存数据库 / 载具卖出联动删除
 * ================================================================
 * 覆盖 md/curr_design/convoy-doomsday/副本/副本设计.详细.md §5.2 / §4.4 的口径【已定】：
 *   ① 舱室按**载具卡派生**（驾驶舱恒有 / 存储仓看载重 / 乘客仓看编制或载重 / 活动仓看改装技能）
 *      —— 不能按 kind 字符串硬编码车型（AI 图纸的 kind 是自由文本）
 *   ② 舱室模板编译出的房间：有入口 / 有出口门（exit:dungeon）/ 没有怪（空间副本不放怪）
 *   ③ 内容**存数据库**（registerSpace：映射表 + 存档一起落）
 *   ④ **不占储存位名额**（生成型照旧 10 个）
 *   ⑤ 同一 spaceId 再解析 → 读回同一档（不重新生成，种子确定）
 *   ⑥ **载具卖出 → 其空间副本一并删除**（映射 + 存档 + 索引条目）
 *
 * 运行：node test-host/space-cabin.test.mjs
 */
import { execSync } from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(resolve(tmpdir(), "spacecab-"));

/* ── 打包 dungeonFlow.ts（内含 CABIN_DEFS / resolveSpaceCabin / 模板） ── */
globalThis.window = globalThis.window || { addEventListener() {}, parent: { postMessage() {} } };
globalThis.location = globalThis.location || { search: "" };
const flowFile = resolve(outDir, "dungeonFlow.mjs");
execSync(
  `npx esbuild vue/src/convoy/dungeonFlow.ts --bundle --format=esm --outfile="${flowFile}" --loader:.png=dataurl --loader:.json=json`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" },
);
const flow = await import(`file://${flowFile.replace(/\\/g, "/")}`);
const { CABIN_DEFS, cabinLevelName, composeDungeonRoomImport } = flow;

/* ── 打包 convoyDungeon.ts + vehicleStore.ts 的最小桩 ── */
const storeFile = resolve(outDir, "convoyDungeon.mjs");
execSync(`npx esbuild vue/src/convoy/convoyDungeon.ts --bundle --format=esm --outfile="${storeFile}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" });
const { createDungeonStore, DUNGEON_SAVE_PREFIX, DUNGEON_SPACES_KEY } = await import(`file://${storeFile.replace(/\\/g, "/")}`);

/* ── 断言框架 ── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    get: async (k) => (map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : undefined),
    set: async (k, v) => { map.set(k, JSON.parse(JSON.stringify(v))); },
    remove: async (k) => { map.delete(k); },
  };
}

/* ══════════════════════════════════════════════════════════════
   ① 舱室按载具卡派生
   ══════════════════════════════════════════════════════════════ */
section("① 舱室派生（不按 kind 硬编码车型）");
{
  // 皮卡（有载重、无编制、有技能）
  const pickup = { id: "v1", name: "皮卡", kind: "皮卡", cargoCap: 6, cargo: [], passengersPerm: [], skills: [{ name: "车顶机枪" }] };
  // 摩托（载重 2、无编制、无技能）
  const moto = { id: "v2", name: "摩托", kind: "摩托", cargoCap: 2, cargo: [], passengersPerm: [], skills: [] };
  // 巴士（载重 10、有编制）
  const bus = { id: "v3", name: "改装巴士", kind: "巴士", cargoCap: 10, cargo: [], passengersPerm: ["npc_7"], skills: [] };
  // AI 图纸自由文本 kind（高达）——**kind 不在预设表**也必须正常派生
  const gundam = { id: "v4", name: "高达", kind: "特种车", cargoCap: 3, cargo: [], passengersPerm: [], skills: [{ name: "光束军刀" }] };

  const avail = (veh) => CABIN_DEFS.filter((d) => d.available(veh)).map((d) => d.kind);
  ok(JSON.stringify(avail(pickup)) === JSON.stringify(["cockpit", "cargo", "passenger", "activity"]), "皮卡四舱全有：" + JSON.stringify(avail(pickup)));
  ok(JSON.stringify(avail(moto)) === JSON.stringify(["cockpit", "cargo"]), "摩托只有驾驶舱+存储仓（载重 2 无编制无技能）：" + JSON.stringify(avail(moto)));
  ok(JSON.stringify(avail(bus)) === JSON.stringify(["cockpit", "cargo", "passenger"]), "巴士有乘客仓（编制 npc_7）：" + JSON.stringify(avail(bus)));
  ok(JSON.stringify(avail(gundam)) === JSON.stringify(["cockpit", "cargo", "activity"]), "高达（自由文本 kind）四舱派生正常，没有乘客仓：" + JSON.stringify(avail(gundam)));
}

/* ══════════════════════════════════════════════════════════════
   ② 舱室模板编译：入口 / 出口门 / 无怪
   ══════════════════════════════════════════════════════════════ */
section("② 舱室房间结构");
{
  // composeDungeonRoom 从 dungeonFlow 内部用（不导出）→ 这里直接用同款模板验证编译器
  const composeFile = resolve(outDir, "dungeonCompose.mjs");
  execSync(`npx esbuild vue/src/convoy/dungeonCompose.ts --bundle --format=esm --outfile="${composeFile}"`,
    { cwd: resolve(__dirname, ".."), stdio: "pipe" });
  const { composeDungeonRoom } = await import(`file://${composeFile.replace(/\\/g, "/")}`);

  const design = {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    features: [{ kind: "crates", at: "center", size: "large" }],
    enemies: [],                                // ★ 空间副本不放怪
    chests: [],
    objectives: [],
    rewards: [],
    interact: [{ kind: "device", desc: "驾驶位与仪表盘" }],
    title: "皮卡·驾驶舱",
    desc: "",
  };
  const pal = { dirt: 7737, dirtAlt: 7741, wall: 7406, tree: 7406, water: 7940, chest: 58, portal: 7905 };
  const r = composeDungeonRoom(design, pal, 42);
  ok(r.width === 24 && r.height === 16, "舱室 small = 24×16");
  const layers = r.tiled.layers || [];
  const objs = (layers.find((l) => l.type === "objectgroup") || {}).objects || [];
  const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
  ok(objs.some((o) => propsOf(o).entity_type === "SPAWN_POINT"), "有入口出生点");
  ok(objs.some((o) => propsOf(o).portalID === "exit:dungeon"), "有出口门（走过去 → 走副本退出流程回原路段）");
  ok(r.spawns.filter((s) => s.kind === "enemy").length === 0, "空间副本**没有敌人**");
  ok(r.spawns.filter((s) => s.kind === "npc").length === 1, "交互点落进内容清单");
  ok(r.spawns.every((s) => r.blockedCells[Math.round(s.y + r.height / 2) * r.width + Math.round(s.x + r.width / 2)] !== 1), "落点不卡墙");
}

/* ══════════════════════════════════════════════════════════════
   ③ 空间副本：不占名额、存数据库、确定性重进
   ══════════════════════════════════════════════════════════════ */
section("③ 不占名额但存库 + 确定性");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  for (let i = 1; i <= 10; i++) await store.saveDungeon({
    ver: 2, key: `convoyDungeon${i}`, kind: "story", subtype: "quest", source: "preset",
    title: `副本${i}`, savedAt: Date.now(),
    tiled: { width: 10, height: 8, layers: [{ type: "tilelayer", data: new Array(80).fill(1) }] },
    spec: {}, spawns: [],
  });
  ok((await store.listSlots()).length === 10, "生成型占满 10 个名额");

  // 登记空间副本（registerSpace：映射表 + 存档一起落）
  const lvName = cabinLevelName("v1", "cockpit");
  const tiled = { width: 10, height: 8, layers: [{ type: "tilelayer", data: new Array(80).fill(1) }] };
  const r = await store.registerSpace(
    { spaceId: "cockpit_v1", levelName: lvName, kind: "cockpit", vehicleId: "v1", title: "皮卡·驾驶舱", mapKey: DUNGEON_SAVE_PREFIX + lvName },
    { ver: 2, key: lvName, kind: "space", subtype: "cockpit", source: "preset", title: "皮卡·驾驶舱", savedAt: Date.now(), tiled, spec: {}, spawns: [] },
  );
  ok(r.ok, "空间副本登记成功");
  ok((await store.listSlots()).length === 10, "**不占名额**（生成型仍是 10）");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + lvName), "内容**存进数据库**");
  ok((await store.listSpaces()).length === 1, "映射表有一条（记着归属载具 veh v1）");
  const spEntry = await store.getEntry(lvName);
  ok(spEntry && spEntry.kind === "space", "索引条目 kind=space");

  // 再进一次（同 spaceId）→ 名额 / 条目数不变（重进读档不重新生成）
  await store.registerSpace(
    { spaceId: "cockpit_v1", levelName: lvName, kind: "cockpit", vehicleId: "v1", title: "皮卡·驾驶舱", mapKey: DUNGEON_SAVE_PREFIX + lvName },
    { ver: 2, key: lvName, kind: "space", subtype: "cockpit", source: "preset", title: "皮卡·驾驶舱", savedAt: Date.now(), tiled, spec: {}, spawns: [] },
  );
  ok((await store.listAll()).length === 11, "重进后条目数不变（就位更新，实际 " + (await store.listAll()).length + "）");
  ok((await store.listSpaces()).length === 1, "映射表也不重复");
}

/* ══════════════════════════════════════════════════════════════
   ④ 载具卖出 → 空间副本一并删除
   ══════════════════════════════════════════════════════════════ */
section("④ 载具卖出联动删除");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  // 一辆车两个舱室
  for (const cabin of ["cockpit", "cargo"]) {
    const lvName = cabinLevelName("v1", cabin);
    await store.registerSpace(
      { spaceId: `${cabin}_v1`, levelName: lvName, kind: cabin, vehicleId: "v1", title: `v1·${cabin}`, mapKey: DUNGEON_SAVE_PREFIX + lvName },
      { ver: 2, key: lvName, kind: "space", subtype: cabin, source: "preset", title: `v1·${cabin}`, savedAt: Date.now(),
        tiled: { width: 10, height: 8, layers: [{ type: "tilelayer", data: new Array(80).fill(1) }] }, spec: {}, spawns: [] },
    );
  }
  // 别的车一个舱室（不能被误删）
  const lvOther = cabinLevelName("v2", "cockpit");
  await store.registerSpace(
    { spaceId: "cockpit_v2", levelName: lvOther, kind: "cockpit", vehicleId: "v2", title: "v2·驾驶舱", mapKey: DUNGEON_SAVE_PREFIX + lvOther },
    { ver: 2, key: lvOther, kind: "space", subtype: "cockpit", source: "preset", title: "v2·驾驶舱", savedAt: Date.now(),
      tiled: { width: 10, height: 8, layers: [{ type: "tilelayer", data: new Array(80).fill(1) }] }, spec: {}, spawns: [] },
  );
  ok((await store.listSpaces()).length === 3, "共 3 个空间副本");

  // 卖掉 v1
  const removed = await store.removeSpacesByVehicle("v1");
  ok(removed.length === 2, "v1 的 2 个舱室全删（实际 " + removed.length + "）");
  ok((await store.listSpaces()).length === 1, "只剩 v2 的");
  ok(!(await store.listAll()).some((e) => e.vehicleId === "v1" || String(e.key).includes("convoySpacecockpit_v1") || String(e.key).includes("convoySpacecargo_v1")), "索引条目也清了");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + cabinLevelName("v1", "cockpit")), "v1 驾驶舱存档删了");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + lvOther), "v2 的存档没被误删");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
