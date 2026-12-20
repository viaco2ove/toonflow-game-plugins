/**
 * dungeon-sprite-chest-npc.test.mjs —— 宝箱 / 探查目标也能改实体形象（v0.7.31，2026-12-20）
 * =====================================================================================
 * 用户报障：副本内容面板里「宝箱1 / 宝箱2 / 走进九排乘客区 / 读报纸架旧报」四行
 *   **没有【🎨 实体形象】按钮** → 这两类实体改不了形象。
 * 真因：面板对宝箱整块隐藏 ops（`v-if="!p.isChest"`），NPC 行用 `editable:false` 把按钮藏了；
 *   写回链路也只认 spec.weird（boss/mobs/npcs）+ spec.interact 的普通物件。
 * 修法：
 *   ① 面板：宝箱行给【实体形象 / 直接AI生成 / 清除形象】（位置与交互类型仍不可改）；
 *      NPC（探查目标）行同样给按钮。
 *   ② 写回：宝箱 → spec.interact 的宝箱条目 + design.chests[i].sprite（不占 interactAll 名额）；
 *      探查目标 → design.objectives 的对应项 + spec.interact 的 fromObjective 回写条目。
 *   ③ compose：CHEST 对象带 sprite_img 属性；explore 标记对象带 sprite_img 属性
 *      → mapConfig 透传 npcs[] → 前端注入实体时用 customSprite 画。
 * 覆盖：
 *   ① 宝箱写回 → spec.interact + design.chests 两处都写上
 *   ② 探查目标写回 → design.objectives + spec.interact 回写条目
 *   ③ compose：CHEST 对象带 sprite_img；explore 标记对象带 sprite_img
 *   ④ 清除形象（空串）→ 两处都被清空
 *   ⑤ 未命中返回 false（不改任何东西）
 *
 * 运行：node test-host/dungeon-sprite-chest-npc.test.mjs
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

const outDir = mkdtempSync(resolve(tmpdir(), "dgnspt-"));
// ★ dungeonFlow.ts 有浏览器副作用（window.addEventListener 等）→ Node 里要先垫最小 DOM
if (typeof globalThis.window === "undefined") {
  globalThis.window = {
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    location: { href: "http://127.0.0.1/", origin: "http://127.0.0.1", search: "", pathname: "/" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
}
if (typeof globalThis.document === "undefined") {
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, getElementById: () => null, createElement: () => ({ getContext: () => null }) };
}
if (typeof globalThis.localStorage === "undefined") {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
}
async function bundle(name, entry) {
  const f = resolve(outDir, `${name}.mjs`);
  execSync(`npx esbuild vue/src/convoy/${entry} --bundle --format=esm --outfile="${f}" --loader:.png=dataurl --loader:.json=json`,
    { cwd: PLUGIN, stdio: "pipe" });
  return import(pathToFileURL(f).href);
}
const C = await bundle("dungeonCompose", "dungeonCompose.ts");
const F = await bundle("dungeonFlow", "dungeonFlow.ts");

const PAL = { dirt: 7737, dirtAlt: 7741, wall: 7406, stone: 7740, wood: 7741 };
const SPR = "asset:sp_test_chest";

/** 一个像样的副本 spec（宝箱在 spec.interact，探查目标在 design.objectives） */
function mkSpec() {
  return {
    interact: [
      { kind: "广告贴纸", type: "loot", desc: "车窗广告", sprite: "" },
      { kind: "宝箱1", action: "loot", desc: "落满灰的箱子", sprite: "" },
      { kind: "宝箱2", action: "loot", desc: "落满灰的箱子", sprite: "" },
      { kind: "走进九排乘客区", type: "dialog", fromObjective: true, desc: "走进九排乘客区", sprite: "" },
    ],
    design: {
      room: { size: "small", layout: "open", theme: "cellar" },
      chests: [{ tier: 1 }, { tier: 2 }],
      interact: [{ kind: "广告贴纸", type: "loot", desc: "车窗广告", sprite: "" }],
      objectives: [
        { type: "explore", desc: "走进九排乘客区", interactType: "dialog", sprite: "" },
        { type: "explore", desc: "读报纸架旧报", interactType: "explore", sprite: "" },
      ],
      enemies: [], interact2: [],
    },
    weird: { mobs: [], npcs: [] },
  };
}

/* ══════════════════════════════════════════════════════════════
   ① 宝箱写回
   ══════════════════════════════════════════════════════════════ */
section("① 宝箱写回（spec.interact + design.chests）");
{
  const spec = mkSpec();
  const hit = F.applyDungeonEntitySprite(spec, "prop", "宝箱1", SPR);
  ok(hit, "写回命中");
  const it = spec.interact.find((x) => x.kind === "宝箱1");
  ok(it && it.sprite === SPR, "spec.interact 的宝箱条目写上 sprite：" + JSON.stringify(it && it.sprite));
  ok(spec.design.chests[0] && spec.design.chests[0].sprite === SPR, "design.chests[0].sprite 写上：" + JSON.stringify(spec.design.chests[0] && spec.design.chests[0].sprite));
  ok(!spec.design.chests[1] || !spec.design.chests[1].sprite, "宝箱2 未被误写");
}

/* ══════════════════════════════════════════════════════════════
   ② 探查目标写回
   ══════════════════════════════════════════════════════════════ */
section("② 探查目标写回（design.objectives + fromObjective 回写条目）");
{
  const spec = mkSpec();
  const hit = F.applyDungeonEntitySprite(spec, "npc", "走进九排乘客区", SPR);
  ok(hit, "写回命中");
  const obj = spec.design.objectives.find((o) => o.desc === "走进九排乘客区");
  ok(obj && obj.sprite === SPR, "design.objectives 的目标项写上 sprite：" + JSON.stringify(obj && obj.sprite));
  const fo = spec.interact.find((x) => x.fromObjective && x.kind === "走进九排乘客区");
  ok(fo && fo.sprite === SPR, "spec.interact 的回写条目写上 sprite：" + JSON.stringify(fo && fo.sprite));
  // ★ 没有回写条目时要自己补一条（面板下次读得到）
  const spec2 = mkSpec();
  spec2.interact = spec2.interact.filter((x) => !x.fromObjective);
  const hit2 = F.applyDungeonEntitySprite(spec2, "npc", "读报纸架旧报", SPR);
  ok(hit2, "缺回写条目时也能写回");
  const added = spec2.interact.find((x) => x.fromObjective && x.kind === "读报纸架旧报");
  ok(!!added && added.sprite === SPR, "自动补了 fromObjective 条目：" + JSON.stringify(added && added.sprite));
}

/* ══════════════════════════════════════════════════════════════
   ③ compose：对象属性带 sprite_img
   ══════════════════════════════════════════════════════════════ */
section("③ compose：CHEST / explore 标记带 sprite_img");
{
  const design = {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    chests: [{ tier: 1, sprite: SPR }],
    interact: [],
    objectives: [{ type: "explore", desc: "走进九排乘客区", at: { x: 8, y: 10 }, sprite: SPR }],
    enemies: [], rewards: [],
  };
  const room = C.composeDungeonRoom(design, PAL, 4242, {});
  const actors = room.tiled.layers.find((l) => l.name === "Actors");
  const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
  const chest = actors.objects.find((o) => propsOf(o).entity_type === "CHEST");
  ok(!!chest, "生成了 CHEST 对象");
  ok(propsOf(chest).sprite_img === SPR, "CHEST 对象带 sprite_img：" + JSON.stringify(propsOf(chest).sprite_img));
  const mark = actors.objects.find((o) => propsOf(o).dungeon_explore === true);
  ok(!!mark, "生成了 explore 标记对象");
  ok(propsOf(mark).sprite_img === SPR, "explore 标记对象带 sprite_img：" + JSON.stringify(propsOf(mark).sprite_img));
}

/* ══════════════════════════════════════════════════════════════
   ④ 清除形象（空串）
   ══════════════════════════════════════════════════════════════ */
section("④ 清除形象");
{
  const spec = mkSpec();
  F.applyDungeonEntitySprite(spec, "prop", "宝箱1", SPR);
  F.applyDungeonEntitySprite(spec, "npc", "走进九排乘客区", SPR);
  const cleared = F.clearDungeonEntitySprite(spec, "prop", "宝箱1");
  ok(cleared, "清除宝箱返回 true");
  ok(!spec.interact.find((x) => x.kind === "宝箱1").sprite, "spec.interact 的 sprite 已清空");
  ok(!spec.design.chests[0].sprite, "design.chests[0].sprite 已清空");
  const cleared2 = F.clearDungeonEntitySprite(spec, "npc", "走进九排乘客区");
  ok(cleared2, "清除探查目标返回 true");
  ok(!spec.design.objectives.find((o) => o.desc === "走进九排乘客区").sprite, "design.objectives 的 sprite 已清空");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 未命中不动任何东西
   ══════════════════════════════════════════════════════════════ */
section("⑤ 未命中返回 false");
{
  const spec = mkSpec();
  const before = JSON.stringify(spec);
  ok(F.applyDungeonEntitySprite(spec, "prop", "不存在的物件", SPR) === false, "物件未命中 → false");
  ok(F.applyDungeonEntitySprite(spec, "npc", "不存在的目标", SPR) === false, "目标未命中 → false");
  ok(JSON.stringify(spec) === before, "spec 未被改动");
}

console.log(`\n${"═".repeat(60)}\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\n失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
