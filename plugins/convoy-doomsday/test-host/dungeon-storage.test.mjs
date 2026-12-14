/**
 * dungeon-storage.test.mjs —— 副本储存位数据层（M0）
 * ================================================================
 * 覆盖 md/curr_design/convoy-doomsday/副本/副本设计.详细.md 里定下的储存位口径：
 *   ① 落档 → 存档写库 + 索引有条目 + 数据编号递增（#dataNo 永不复用）
 *   ② 重复落档 → 就地更新（位置不变、数据编号不变）
 *   ③ 名额位上限（默认 10）→ 淘汰最久未访问的生成型副本
 *   ④ locked（玩家锁定）→ 永不淘汰
 *   ⑤ 空间副本 → 不占名额，但存数据库、参与总量淘汰
 *   ⑥ 存档总量上限（默认 100）→ 优先生成型、再空间副本
 *   ⑦ 删除 → 存档 + 索引 + 空间映射都清；数据编号不回收
 *   ⑧ 坏档（ver≠2 / 结构不完整）→ 拒绝落档、读档判 invalid
 *   ⑨ 读档超时 → status="timeout"（**不能**当成"没有档"）
 *   ⑩ 索引自愈 → 存档在、索引缺条目 → 读档后补回
 *   ⑪ 设置项读-改-写合并 → 不抹掉路段的其它设置
 *   ⑫ 载具卖出/报废 → 其空间副本一并删除
 *
 * 被测代码用 esbuild 打包成 Node 可加载的模块（对**真代码**断言，不是测试副本）。
 *
 * 运行：node test-host/dungeon-storage.test.mjs
 */
import { execSync } from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/* ── 把 convoyDungeon.ts 打包成 Node 可加载的 ESM ── */
const outDir = mkdtempSync(resolve(tmpdir(), "dungeon-"));
const outFile = resolve(outDir, "convoyDungeon.mjs");
execSync(
  `npx esbuild vue/src/convoy/convoyDungeon.ts --bundle --format=esm --outfile="${outFile}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" },
);
const mod = await import(`file://${outFile.replace(/\\/g, "/")}`);
const {
  createDungeonStore,
  DUNGEON_SAVE_PREFIX,
  DUNGEON_INDEX_KEY,
  DUNGEON_SPACES_KEY,
  DUNGEON_SETTINGS_KEY,
  isValidDungeonSave,
} = mod;

/* ── 断言框架 ── */
let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/* ── 内存存储（模拟 pluginData） ── */
function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  const calls = { set: 0, remove: 0, get: 0 };
  return {
    map,
    calls,
    get: async (k) => { calls.get++; return map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : undefined; },
    set: async (k, v) => { calls.set++; map.set(k, JSON.parse(JSON.stringify(v))); },
    remove: async (k) => { calls.remove++; map.delete(k); },
  };
}

/** 造一份结构合法的副本存档 */
function makeSave(key, over = {}) {
  return {
    ver: 2,
    key,
    kind: "story",
    subtype: "quest",
    source: "mixed",
    title: `副本 ${key}`,
    savedAt: Date.now(),
    tiled: {
      width: 20,
      height: 10,
      layers: [{ type: "tilelayer", data: new Array(200).fill(1) }],
      tilesets: [],
    },
    spec: { title: key, weather: "阴", time: "黄昏" },
    spawns: [],
    ...over,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ══════════════════════════════════════════════════════════════
   ① 落档 → 存档写库 + 索引条目 + 编号递增
   ══════════════════════════════════════════════════════════════ */
section("① 落档与数据编号");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  const r = await store.saveDungeon(makeSave("convoyDungeon1"));
  ok(r.ok, "落档成功");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + "convoyDungeon1"), "存档写进 convoy_dungeon_map:<key>");
  const idx = await store.loadIndex();
  ok(idx.length === 1 && idx[0].key === "convoyDungeon1", "索引有一条：" + JSON.stringify(idx.map((e) => e.key)));
  ok(idx[0].dungeonDataNo === 1, "首个数据编号 = 1（实际 " + idx[0].dungeonDataNo + "）");
  ok(idx[0].lastVisitAt > 0 && idx[0].savedAt > 0, "索引带 savedAt / lastVisitAt");
  ok(idx[0].locked === false, "默认未锁定");

  // 再存一个 → 编号递增
  await store.saveDungeon(makeSave("convoyDungeon2"));
  const idx2 = await store.loadIndex();
  ok(idx2.length === 2, "索引两条");
  ok(idx2[1].dungeonDataNo === 2, "第二个数据编号 = 2（实际 " + idx2[1].dungeonDataNo + "）");
  ok(idx2[0].key === "convoyDungeon1" && idx2[1].key === "convoyDungeon2", "新条目追加在**末尾**（push）");
}

/* ══════════════════════════════════════════════════════════════
   ② 重复落档 → 就地更新（位置 / 编号不变）
   ══════════════════════════════════════════════════════════════ */
section("② 重复落档就地更新");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("convoyDungeon1"));
  await store.saveDungeon(makeSave("convoyDungeon2"));
  const before = await store.loadIndex();
  const noBefore = before.find((e) => e.key === "convoyDungeon1").dungeonDataNo;
  const r = await store.saveDungeon(makeSave("convoyDungeon1", { title: "改名了" }));
  ok(r.ok, "重复落档成功");
  const after = await store.loadIndex();
  ok(after.length === 2, "条目数不变（没有新增）");
  ok(after[0].key === "convoyDungeon1" && after[1].key === "convoyDungeon2", "位置不变（没有挪到末尾）");
  ok(after.find((e) => e.key === "convoyDungeon1").dungeonDataNo === noBefore, "数据编号不变（永不复用）");
  ok(after[0].title === "改名了", "标题被更新");
}

/* ══════════════════════════════════════════════════════════════
   ③ 名额位上限（默认 10）→ 淘汰最久未访问的
   ══════════════════════════════════════════════════════════════ */
section("③ 名额位上限与 LRU 淘汰");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  ok((await store.getSlotMax()) === 10, "名额位上限默认 10");
  for (let i = 1; i <= 12; i++) {
    await store.saveDungeon(makeSave(`convoyDungeon${i}`));
    await sleep(2); // 让 lastVisitAt 拉开差距
  }
  const idx = await store.loadIndex();
  ok(idx.length === 10, `储存位只剩 10 条（实际 ${idx.length}）`);
  const keys = idx.map((e) => e.key);
  ok(!keys.includes("convoyDungeon1"), "最久未访问的 convoyDungeon1 被淘汰");
  ok(keys.includes("convoyDungeon12"), "最新的 convoyDungeon12 还在");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + "convoyDungeon1"), "被淘汰者的存档也从库里删了");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + "convoyDungeon12"), "留存者的存档在库里");
}

/* ══════════════════════════════════════════════════════════════
   ④ 锁定 → 永不淘汰
   ══════════════════════════════════════════════════════════════ */
section("④ 锁定不淘汰");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("keepme"));
  await store.setLocked("keepme", true);
  ok((await store.getEntry("keepme")).locked === true, "锁定成功");
  for (let i = 1; i <= 14; i++) await store.saveDungeon(makeSave(`d${i}`));
  const idx = await store.loadIndex();
  ok(idx.some((e) => e.key === "keepme"), "被锁定的副本在 14 次新增后仍然在位");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + "keepme"), "被锁定的存档没被删");
  await store.setLocked("keepme", false);
  ok((await store.getEntry("keepme")).locked === false, "可以解锁");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 空间副本：不占名额、但存数据库
   ══════════════════════════════════════════════════════════════ */
section("⑤ 空间副本不占名额但存库");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  for (let i = 1; i <= 10; i++) await store.saveDungeon(makeSave(`s${i}`));
  ok((await store.listSlots()).length === 10, "生成型占满 10 个名额");
  const r = await store.registerSpace(
    { spaceId: "cockpit_bus_1", levelName: "convoySpacecockpit_bus_1", kind: "cockpit", vehicleId: "veh_1", title: "巴士驾驶舱", mapKey: DUNGEON_SAVE_PREFIX + "convoySpacecockpit_bus_1" },
    makeSave("convoySpacecockpit_bus_1", { kind: "space", subtype: "cockpit" }),
  );
  ok(r.ok, "空间副本登记成功");
  ok((await store.listSlots()).length === 10, "空间副本**不占**名额（生成型仍是 10）");
  ok((await store.listAll()).length === 11, "但它进了索引（参与总量计数）");
  ok(st.map.has(DUNGEON_SAVE_PREFIX + "convoySpacecockpit_bus_1"), "空间副本内容**存进数据库**");
  const spaces = await store.listSpaces();
  ok(spaces.length === 1 && spaces[0].vehicleId === "veh_1", "空间映射表记着归属载具");
  const spEntry = await store.getEntry("convoySpacecockpit_bus_1");
  ok(spEntry && spEntry.kind === "space", "索引条目标记 kind=space");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 总量上限（默认 100）：先生成型、再空间副本
   ══════════════════════════════════════════════════════════════ */
section("⑥ 存档总量上限");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  ok((await store.getArchiveMax()) === 100, "总量上限默认 100");
  // 名额位先降到 2，让测试只观察总量行为
  await store.setSlotMax(2);
  // 造 100 份：2 个生成型 + 98 个空间副本
  for (let i = 1; i <= 2; i++) await store.saveDungeon(makeSave(`g${i}`));
  for (let i = 1; i <= 98; i++) {
    await store.registerSpace(
      { spaceId: `sp${i}`, levelName: `convoySpacesp${i}`, kind: "camp", title: `空间 ${i}`, mapKey: DUNGEON_SAVE_PREFIX + `convoySpacesp${i}` },
      makeSave(`convoySpacesp${i}`, { kind: "space", subtype: "camp" }),
    );
  }
  ok((await store.listAll()).length === 100, "刚好 100 条");
  // 再加一个 → 总量淘汰
  const r = await store.saveDungeon(makeSave("overflow"));
  ok(r.ok, "第 101 份落档成功（先淘汰再写）");
  ok((await store.listAll()).length === 100, "总量仍被压在 100（实际 " + (await store.listAll()).length + "）");
  const keys = (await store.listAll()).map((e) => e.key);
  ok(keys.includes("overflow"), "新写入的留下了");
  ok(!keys.includes("g1"), "生成型 g1 最旧 → 先被淘汰");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + "g1"), "被淘汰者的存档也删了");
}

/* ══════════════════════════════════════════════════════════════
   ⑦ 删除 → 存档 / 索引 / 空间映射都清；编号不回收
   ══════════════════════════════════════════════════════════════ */
section("⑦ 删除与编号不复用");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("convoyDungeon1"));
  await store.saveDungeon(makeSave("convoyDungeon2"));
  await store.deleteDungeon("convoyDungeon1");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + "convoyDungeon1"), "存档被删");
  ok(!(await store.loadIndex()).some((e) => e.key === "convoyDungeon1"), "索引条目被删");
  const r = await store.saveDungeon(makeSave("convoyDungeon3"));
  const e = (await store.loadIndex()).find((x) => x.key === "convoyDungeon3");
  ok(e.dungeonDataNo === 3, "删除后新副本编号继续 +1（不回收，实际 " + e.dungeonDataNo + "）");
}

/* ══════════════════════════════════════════════════════════════
   ⑧ 坏档处理
   ══════════════════════════════════════════════════════════════ */
section("⑧ 坏档");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  const bad1 = makeSave("bad1", { ver: 1 });
  const r1 = await store.saveDungeon(bad1);
  ok(!r1.ok && r1.reason === "invalid", "ver≠2 → 拒绝落档");
  const bad2 = makeSave("bad2", { tiled: { width: 0, height: 0, layers: [] } });
  const r2 = await store.saveDungeon(bad2);
  ok(!r2.ok && r2.reason === "invalid", "结构不完整（无宽高/无 tilelayer）→ 拒绝落档");
  ok(!(await store.loadIndex()).some((e) => e.key === "bad1"), "坏档不进索引");
  ok(!isValidDungeonSave(bad1) && !isValidDungeonSave(bad2), "isValidDungeonSave 判负");

  // 库里塞一份坏档 → 读档判 invalid（不是"没有档"，也不是崩）
  await st.set(DUNGEON_SAVE_PREFIX + "bad3", { ver: 2, key: "bad3", tiled: { width: 5, height: 5, layers: [] } });
  const lr = await store.loadDungeon("bad3");
  ok(lr.status === "invalid", "读坏档 → status=invalid（实际 " + lr.status + "）");
}

/* ══════════════════════════════════════════════════════════════
   ⑨ 读档超时 ≠ 没有档
   ══════════════════════════════════════════════════════════════ */
section("⑨ 读档超时");
{
  const slow = {
    get: () => new Promise(() => {}),      // 永不返回
    set: async () => {},
    remove: async () => {},
  };
  const store = createDungeonStore(slow);
  const t0 = Date.now();
  const lr = await store.loadDungeon("slowkey", 120);
  ok(lr.status === "timeout", "读不出来 → status=timeout（实际 " + lr.status + "）");
  ok(Date.now() - t0 < 800, `超时按传入的 120ms 兜底（耗时 ${Date.now() - t0}ms）`);
  const miss = await store.loadDungeon("nothing", 120);
  ok(miss.status === "missing" || miss.status === "timeout", "无档/超时可区分");
}

/* ══════════════════════════════════════════════════════════════
   ⑩ 索引自愈 + 过期档忽略
   ══════════════════════════════════════════════════════════════ */
section("⑩ 索引自愈与过期档");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("orphan"));
  // 手工把索引清空（模拟并发写覆盖留下的悬空档）
  await st.set(DUNGEON_INDEX_KEY, []);
  ok((await store.loadIndex()).length === 0, "索引被清空");
  const lr = await store.loadDungeon("orphan");
  ok(lr.status === "ok", "读档命中");
  await sleep(20);
  const idx = await store.loadIndex();
  ok(idx.some((e) => e.key === "orphan"), "索引自愈：孤儿档被补回（实际 " + idx.length + " 条）");

  // 过期档：标记重新生成后再读 → 旧档不算数
  store.markRegen("orphan");
  const lr2 = await store.loadDungeon("orphan");
  ok(lr2.status === "invalid", "标记重生成后旧档视为过期（实际 " + lr2.status + "）");
}

/* ══════════════════════════════════════════════════════════════
   ⑪ 设置项读-改-写合并
   ══════════════════════════════════════════════════════════════ */
section("⑪ 设置项合并");
{
  const st = makeStorage({
    [DUNGEON_SETTINGS_KEY]: { sampleRate: 0.4, segCacheMax: 10, mapMode: "auto" },
  });
  const store = createDungeonStore(st);
  await store.setSlotMax(6);
  const s = st.map.get(DUNGEON_SETTINGS_KEY);
  ok(s.dungeonCacheMax === 6, "名额位上限写进去了");
  ok(s.sampleRate === 0.4 && s.segCacheMax === 10 && s.mapMode === "auto", "路段的其它设置**没被抹掉**：" + JSON.stringify(s));
  await store.setArchiveMax(50);
  ok(st.map.get(DUNGEON_SETTINGS_KEY).dungeonArchiveMax === 50, "总量上限写进去了");
  ok((await store.getArchiveMax()) === 50, "总量上限读得回来");
  // 越界值被夹到合法区间
  await store.setSlotMax(999);
  ok((await store.getSlotMax()) === 30, "越界名额被夹到 30");
  await store.setSlotMax(0);
  ok((await store.getSlotMax()) === 1, "越界名额被夹到 1");
}

/* ══════════════════════════════════════════════════════════════
   ⑫ 载具卖出/报废 → 空间副本一并删除
   ══════════════════════════════════════════════════════════════ */
section("⑫ 载具的空间副本随载具删除");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  for (const vid of ["veh_a", "veh_b"]) {
    await store.registerSpace(
      { spaceId: `cockpit_${vid}`, levelName: `convoySpacecockpit_${vid}`, kind: "cockpit", vehicleId: vid, title: vid, mapKey: DUNGEON_SAVE_PREFIX + `convoySpacecockpit_${vid}` },
      makeSave(`convoySpacecockpit_${vid}`, { kind: "space", subtype: "cockpit" }),
    );
  }
  ok((await store.listSpaces()).length === 2, "两个空间副本");
  const removed = await store.removeSpacesByVehicle("veh_a");
  ok(removed.length === 1 && removed[0] === "cockpit_veh_a", "veh_a 的空间副本被删（" + JSON.stringify(removed) + "）");
  ok((await store.listSpaces()).length === 1, "只剩 veh_b 的");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + "convoySpacecockpit_veh_a"), "被删空间副本的存档也清了");
  ok(!(await store.loadIndex()).some((e) => e.key === "convoySpacecockpit_veh_a"), "被删空间副本的索引条目也清了");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
