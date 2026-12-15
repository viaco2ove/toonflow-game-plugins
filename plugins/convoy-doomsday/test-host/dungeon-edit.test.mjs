/**
 * dungeon-edit.test.mjs —— 副本「修改」链路（信息修改不改地图）
 * ================================================================
 * 用户要求：全部副本都支持修改按钮。
 * 「修改」= 只改信息（title/desc/props/events/weather/time），**地图本体、key、
 * 数据编号、储存位位置都不动**。
 *
 * 本测试在 store 层复刻 App.vue 的保存链（loadDungeon → 改字段 → saveDungeon）：
 *   ① 修改后：title / spec.desc / spec.props / spec.events / spec.weather / spec.time 更新
 *   ② 地图本体（tiled）逐字节不变
 *   ③ key / 数据编号 / 储存位位置不变（就位更新）
 *   ④ 空间副本删除走同一入口（deleteDungeon）：存档+索引+映射都清
 *   ⑤ 空间副本删除后不占总量（其它副本不受影响）
 *
 * 运行：node test-host/dungeon-edit.test.mjs
 */
import { execSync } from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(resolve(tmpdir(), "dgnedit-"));
const f = resolve(outDir, "convoyDungeon.mjs");
execSync(`npx esbuild vue/src/convoy/convoyDungeon.ts --bundle --format=esm --outfile="${f}"`,
  { cwd: resolve(__dirname, ".."), stdio: "pipe" });
const { createDungeonStore, DUNGEON_SAVE_PREFIX, DUNGEON_SPACES_KEY } = await import(pathToFileURL(f).href);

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

function makeSave(key, over = {}) {
  return {
    ver: 2, key, kind: "story", subtype: "quest", source: "preset",
    title: `副本 ${key}`, presetId: "questHunt", savedAt: Date.now(),
    tiled: { width: 20, height: 10, layers: [{ type: "tilelayer", data: new Array(200).fill(1) }] },
    spec: {
      title: `副本 ${key}`, desc: "旧描述", props: "旧物件", events: "旧事件",
      weather: "阴", time: "黄昏", objectives: [], rewards: [],
    },
    spawns: [], ...over,
  };
}

/* ══════════════════════════════════════════════════════════════
   ① 修改：信息更新 + 地图/编号/位置不动
   ══════════════════════════════════════════════════════════════ */
section("① 修改信息（地图与身份不动）");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("convoyDungeonPresetquestHunt"));
  await store.saveDungeon(makeSave("convoyDungeonPresetweirdCorridor", { kind: "story", subtype: "weird" }));
  const before = await store.loadIndex();
  const beforeNo = before.find((e) => e.key === "convoyDungeonPresetquestHunt").dungeonDataNo;
  const beforePos = before.findIndex((e) => e.key === "convoyDungeonPresetquestHunt");

  // 「保存修改」链（复刻 App.vue onSysDungeonSaveEdit）
  const loaded = await store.loadDungeon("convoyDungeonPresetquestHunt");
  const save = loaded.save;
  const tiledBefore = JSON.stringify(save.tiled);
  save.title = "改名后的狩猎场";
  save.spec = { ...save.spec, title: "改名后的狩猎场", desc: "新描述", props: "新物件A、新物件B", events: "新事件", weather: "雨", time: "深夜" };
  const r = await store.saveDungeon(save);

  ok(r.ok, "保存成功");
  const after = await store.loadIndex();
  const entry = after.find((e) => e.key === "convoyDungeonPresetquestHunt");
  ok(entry.title === "改名后的狩猎场", "标题更新：" + entry.title);
  ok(entry.dungeonDataNo === beforeNo, "数据编号不变（" + entry.dungeonDataNo + "）");
  ok(after.findIndex((e) => e.key === "convoyDungeonPresetquestHunt") === beforePos, "储存位位置不变");
  const raw = st.map.get(DUNGEON_SAVE_PREFIX + "convoyDungeonPresetquestHunt");
  ok(JSON.stringify(raw.tiled) === tiledBefore, "地图本体逐字节不变");
  ok(raw.spec.desc === "新描述" && raw.spec.props === "新物件A、新物件B" && raw.spec.events === "新事件", "desc/props/events 更新");
  ok(raw.spec.weather === "雨" && raw.spec.time === "深夜", "weather/time 更新");
}

/* ══════════════════════════════════════════════════════════════
   ② 空间副本删除：存档+索引+映射都清，别的副本不受影响
   ══════════════════════════════════════════════════════════════ */
section("② 空间副本删除");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  // 一个空间副本（登记映射）+ 一个生成型副本
  await store.registerSpace(
    { spaceId: "cafe_v1", levelName: "convoyDungeonPresetcafe", kind: "cafe", vehicleId: "", title: "街角咖啡店", mapKey: DUNGEON_SAVE_PREFIX + "convoyDungeonPresetcafe" },
    makeSave("convoyDungeonPresetcafe", { kind: "space", subtype: "cafe", presetId: "cafe" }),
  );
  await store.saveDungeon(makeSave("convoyDungeon7"));
  ok((await store.listAll()).length === 2, "（前置）共 2 个副本");

  await store.deleteDungeon("convoyDungeonPresetcafe");
  ok(!st.map.has(DUNGEON_SAVE_PREFIX + "convoyDungeonPresetcafe"), "空间副本存档被删");
  ok((await store.listSpaces()).length === 0, "空间映射条目被删");
  ok(!(await store.listAll()).some((e) => e.key === "convoyDungeonPresetcafe"), "索引条目被删");
  const idx = st.map.get("convoy_dungeon_index") || [];
  ok(idx.length === 1 && idx[0].key === "convoyDungeon7", "生成型副本不受影响");
}

/* ══════════════════════════════════════════════════════════════
   ③ 编辑后重进：读回的是新信息
   ══════════════════════════════════════════════════════════════ */
section("③ 编辑后重进读回新信息");
{
  const st = makeStorage();
  const store = createDungeonStore(st);
  await store.saveDungeon(makeSave("convoyDungeonPresetvilla"));
  const loaded = await store.loadDungeon("convoyDungeonPresetvilla");
  loaded.save.title = "改过的别墅";
  loaded.save.spec.desc = "新的故事";
  await store.saveDungeon(loaded.save);
  const again = await store.loadDungeon("convoyDungeonPresetvilla");
  ok(again.status === "ok" && again.save.title === "改过的别墅" && again.save.spec.desc === "新的故事",
    "重进读回修改后的信息");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
