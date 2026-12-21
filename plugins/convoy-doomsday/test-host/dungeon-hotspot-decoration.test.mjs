/**
 * dungeon-hotspot-decoration.test.mjs —— 副本纯交互热点不再画成「默认村民」小人（2026-12-21）
 * =========================================================================================
 * 用户报障：进入副本看见的实体形象不是选择的实体形象（附截图：吧台上凭空多出
 *   一只默认像素小人，旁边还叠着另一个）。
 * 根因（两层，均为根源修复，不加兜底）：
 *   ① compose ⑥b 物件热点 / ⑥a 标记旁类型化热点对象（entity_type=NPC、dungeon_interact=true、
 *      无 gid、无 sprite_img）被 normalizeTiledMap 放进 decorations[]（variant=0），
 *      但实体层 injectMapNpcsToState 按「dungeonInteract && !sprite_img」跳过 → 永远不成实体
 *      → 装饰层去重（mapnpc_<npcObjId>）永远不命中 → drawNpcDecoration 兜底画出
 *      tile 4695「默认村民」小人，且与同格 it_N 物件实体（interactSpots 共享落点）重叠。
 *      修：normalizeTiledMap 不把纯热点放进 decorations（与实体层跳过条件对齐）。
 *   ② switchLevel/开局/恢复 4 处给 injectMapNpcsToState 传 debugPullFirstNear（测试便利：
 *      把第一个 mapnpc 瞬移到玩家脚边）→ 一进副本就有一只带名牌的小人贴着玩家。
 *      修：删除该参数与全部调用（App.vue，此处验证其不再存在）。
 * 覆盖：
 *   ① compose 产物的 ⑥b 热点对象不进 decorations；CHEST（带 gid）仍进（默认画法靠它）
 *   ② explore 标记对象仍进 decorations（无 sprite_img 时它成为 mapnpc 实体 → 去重命中不画；
 *      有 sprite_img 同理）—— 即 explore 标记不受本修复影响
 *   ③ 普通带 gid 的地图 NPC 照旧进 decorations（主世界不受影响）
 *   ④ sprite_img 非空的 dungeon_interact 对象仍进 decorations（会被实体层去重）
 *   ⑤ 源码不再包含 debugPullFirstNear
 *
 * 运行：node test-host/dungeon-hotspot-decoration.test.mjs
 */
import { execSync } from "child_process";
import { readFileSync } from "fs";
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

const outDir = mkdtempSync(resolve(tmpdir(), "dgnhot-"));
// ★ mapConfig.ts / dungeonCompose.ts 有浏览器副作用（window/localStorage/document）→ 先垫桩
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
async function bundle(name, rel) {
  const f = resolve(outDir, `${name}.mjs`);
  execSync(`npx esbuild ${rel} --bundle --format=esm --outfile="${f}" --loader:.png=dataurl --loader:.json=json`,
    { cwd: PLUGIN, stdio: "pipe" });
  return import(pathToFileURL(f).href);
}
const C = await bundle("dungeonCompose", "vue/src/convoy/dungeonCompose.ts");
const M = await bundle("mapConfig", "vue/src/mapConfig.ts");

const PAL = { dirt: 7737, dirtAlt: 7741, wall: 7406, stone: 7740, wood: 7741 };
const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));

/** 设计单：1 个普通物件（对话热点）+ 2 个 explore 目标（一个 dialog 类型 → 有标记旁热点）+ 1 宝箱 */
function mkDesign() {
  return {
    version: 1,
    title: "热点装饰回归",
    room: { size: "small", layout: "open", theme: "cellar" },
    interact: [{ kind: "擦杯店员", type: "dialog", desc: "反复擦同一只白瓷杯的店员" }],
    objectives: [
      { type: "explore", desc: "与店员和顾客交谈", interactType: "dialog", sprite: "" },
      { type: "explore", desc: "听完唱机一首黑胶", interactType: "explore", sprite: "" },
    ],
    chests: [{ tier: 1 }],
    enemies: [],
    rewards: [],
  };
}

/* ══════════════════════════════════════════════════════════════
   ① ⑥b 热点对象不进 decorations；宝箱（gid）仍进
   ══════════════════════════════════════════════════════════════ */
section("① compose → normalize：纯热点不进 decorations");
{
  const room = C.composeDungeonRoom(mkDesign(), PAL, 4242, {});
  const cfg = M.normalizeTiledMap(room.tiled);
  const actors = room.tiled.layers.find((l) => l.name === "Actors");
  const hotspots = actors.objects.filter((o) => propsOf(o).dungeon_interact === true && !propsOf(o).sprite_img);
  ok(hotspots.length >= 1, "compose 产物里有纯交互热点对象（物件热点 + 标记旁热点）：" + hotspots.length);
  for (const h of hotspots) {
    const stillDec = cfg.decorations.some((d) => d.npcObjId === h.id);
    ok(!stillDec, `热点「${h.name}」不进 decorations（npcObjId=${h.id}）`);
    const asNpc = cfg.npcs.some((n) => n.id === h.id);
    ok(asNpc, `热点「${h.name}」仍在 npcs[]（探查点检测不受影响）`);
  }
  const chest = actors.objects.find((o) => propsOf(o).entity_type === "CHEST");
  ok(!!chest && Number(chest.gid) > 0, "宝箱对象带 gid（默认画法走装饰层）");
  const chestDec = cfg.decorations.some((d) => d.npcObjId === chest.id);
  ok(chestDec, "宝箱仍进 decorations（不配形象时靠它画箱子贴图）");
  const chestNpc = cfg.npcs.some((n) => n.id === chest.id);
  ok(chestNpc && cfg.npcs.find((n) => n.id === chest.id).dungeonInteract === true, "宝箱仍进 npcs[] 且标 dungeonInteract（开箱探查点）");
}

/* ══════════════════════════════════════════════════════════════
   ② explore 标记不受影响（仍进 decorations + npcs，去重靠实体）
   ══════════════════════════════════════════════════════════════ */
section("② explore 标记不受本修复影响");
{
  const room = C.composeDungeonRoom(mkDesign(), PAL, 4242, {});
  const cfg = M.normalizeTiledMap(room.tiled);
  const actors = room.tiled.layers.find((l) => l.name === "Actors");
  const marks = actors.objects.filter((o) => propsOf(o).dungeon_explore === true);
  ok(marks.length === 2, "两个 explore 标记对象：" + marks.length);
  for (const m of marks) {
    const dec = cfg.decorations.find((d) => d.npcObjId === m.id);
    ok(!!dec, `标记「${m.name}」仍进 decorations（实体层 mapnpc 去重负责不画第二遍）`);
    const npc = cfg.npcs.find((n) => n.id === m.id);
    ok(!!npc && npc.dungeonInteract !== true, `标记「${m.name}」仍进 npcs[] 且不是 dungeonInteract（会注入 mapnpc 实体）`);
  }
}

/* ══════════════════════════════════════════════════════════════
   ③ 带 sprite_img 的 dungeon_interact 对象仍进 decorations
   ══════════════════════════════════════════════════════════════ */
section("③ 带 sprite_img 的热点照旧入列（实体去重负责）");
{
  const tiled = {
    type: "map", version: 1, width: 8, height: 8, tilewidth: 32, tileheight: 32,
    tilesets: [{ firstgid: 1, source: "../compiled_dawnlike.json" }],
    layers: [{
      type: "objectgroup", name: "Actors", objects: [
        {
          id: 901, name: "广告贴纸", x: 64, y: 64, gid: 500,
          properties: [
            { name: "entity_type", type: "string", value: "NPC" },
            { name: "dungeon_interact", type: "bool", value: true },
            { name: "sprite_img", type: "string", value: "asset:sp_poster" },
          ],
        },
      ],
    }],
  };
  const cfg = M.normalizeTiledMap(tiled);
  const dec = cfg.decorations.find((d) => d.npcObjId === 901);
  ok(!!dec, "带 sprite_img 的热点仍进 decorations");
  const npc = cfg.npcs.find((n) => n.id === 901);
  ok(!!npc && npc.sprite_img === "asset:sp_poster", "sprite_img 透传 npcs[]：" + JSON.stringify(npc && npc.sprite_img));
}

/* ══════════════════════════════════════════════════════════════
   ④ debugPullFirstNear 已从源码移除
   ══════════════════════════════════════════════════════════════ */
section("④ debugPullFirstNear 已移除");
{
  const app = readFileSync(resolve(PLUGIN, "vue/src/App.vue"), "utf8");
  // ★ 只查「真实调用/参数」：opts.debugPullFirstNear、传参对象、签名里的参数
  const live = app
    .split("\n")
    .filter((l) => l.includes("debugPullFirstNear") && !/★|\/\//.test(l))
    .join("\n");
  ok(!live.includes("debugPullFirstNear"), "App.vue 无 debugPullFirstNear 活代码（进图不再把第一个 NPC 拉到玩家脚边）");
}

console.log(`\n${"═".repeat(60)}\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\n失败项：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("全部通过 ✔");
