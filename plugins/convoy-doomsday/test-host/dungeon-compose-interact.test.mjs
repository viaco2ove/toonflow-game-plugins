/**
 * dungeon-compose-interact.test.mjs —— 交互点在地图上的**完整性**（2026-12-19）
 * ================================================================
 * 背景（用户实测「乘客/报纸/广告/食物/饮料五类要同时在场」）：
 *   · 校验层把 design.interact 放宽到 5 个，但 compose 只给前 3 个热点、前 2 个实体
 *     → 面板里列着、副本里没有。
 *   · 没拖过的物件：热点按一套哈希、实体按另一套哈希各自找位置
 *     → 看得见的实体与能交互的热点不在同一格。
 *   · NPC 行改了交互类型只存不生效（compose 根本不读 interactType）。
 * 覆盖：
 *   ① 五个物件 → 5 个热点 + 5 个实体（非诡异副本不再截断到 3 / 2）
 *   ② 每个物件的实体与热点**同格**（看得见的 = 摸得着的）
 *   ③ 两个物件拖到同一格 → 不叠在一起（挪到旁边空地）
 *   ④ 哈希位被障碍占住 → 就近挪，不把物件整个丢掉
 *   ⑤ NPC 目标带 interactType → 落类型化热点（紧挨探查标记，标记本身保留）
 *   ⑥ 诡异副本条目多 → 热点最多 8、实体最多 5
 *
 * 运行：node test-host/dungeon-compose-interact.test.mjs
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
const outDir = mkdtempSync(resolve(tmpdir(), "dgninteract-"));
async function bundle(name, entry) {
  const f = resolve(outDir, `${name}.mjs`);
  execSync(`npx esbuild vue/src/convoy/${entry} --bundle --format=esm --outfile="${f}" --loader:.png=dataurl --loader:.json=json`,
    { cwd: PLUGIN, stdio: "pipe" });
  return import(pathToFileURL(f).href);
}
const C = await bundle("dungeonCompose", "dungeonCompose.ts");

const PAL = { dirt: 7737, dirtAlt: 7741, wall: 7406, stone: 7740, wood: 7741 };
function design(interact, extra) {
  return {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    enemies: [],
    chests: [],
    interact: interact || [],
    objectives: [],
    rewards: [],
    ...(extra || {}),
  };
}
const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
/** 地图里所有交互热点（dungeon_interact=true）→ {name, c, r, type, action} */
function hotspotsOf(room) {
  const actors = room.tiled.layers.find((l) => l.name === "Actors");
  return actors.objects
    .map((o) => ({ o, p: propsOf(o) }))
    .filter((x) => x.p.dungeon_interact === true)
    .map((x) => ({
      name: String(x.o.name),
      c: Math.round(x.o.x / 32),
      r: Math.round(x.o.y / 32) - 1,
      type: String(x.p.dungeon_interact_type || ""),
      action: String(x.p.dungeon_interact_action || ""),
    }));
}
const FIVE = [
  { kind: "乘客", type: "dialog", desc: "靠窗的乘客" },
  { kind: "报纸架", type: "dialog", desc: "发黄的旧报" },
  { kind: "广告贴纸", type: "dialog", desc: "车窗广告" },
  { kind: "零食推车", type: "loot", desc: "翻找暖水瓶" },
  { kind: "饮料格", type: "loot", desc: "罐装饮料" },
];

/* ══════════════════════════════════════════════════════════════
   ① 五个物件都在：5 热点 + 5 实体
   ══════════════════════════════════════════════════════════════ */
section("① 五个物件都在（不再截断到 3 热点 / 2 实体）");
{
  const room = C.composeDungeonRoom(design(FIVE), PAL, 4242, {});
  const hs = hotspotsOf(room);
  const sp = (room.spawns || []).filter((s) => s.kind === "npc");
  ok(hs.length === 5, "热点 5 个：" + hs.map((h) => h.name).join("/"));
  ok(sp.length === 5, "实体 5 个：" + sp.map((s) => s.name).join("/"));
  ok(hs.some((h) => h.name === "饮料格" && h.type === "loot"), "第 5 个物件（饮料格）带类型 loot 的热点");
  ok(sp.some((s) => s.name === "乘客"), "第 1 个物件（乘客）有实体（以前只有前 2 个有）");
}

/* ══════════════════════════════════════════════════════════════
   ② 实体与热点同格
   ══════════════════════════════════════════════════════════════ */
section("② 每个物件：实体与热点同格");
{
  const room = C.composeDungeonRoom(design(FIVE), PAL, 4242, {});
  const hs = hotspotsOf(room);
  const sp = (room.spawns || []).filter((s) => s.kind === "npc");
  // 世界坐标 → 图块：c = x + W/2，r = y + H/2（W/H 为奇数时世界坐标带 .5）
  const mw = room.tiled.width / 2;
  const mh = room.tiled.height / 2;
  const cellOfSpawn = (s) => ({ c: Math.round(s.x + mw), r: Math.round(s.y + mh) });
  for (const s of sp) {
    const h = hs.find((x) => x.name === s.name);
    const cs = cellOfSpawn(s);
    const same = !!h && cs.c === h.c && cs.r === h.r;
    ok(same, `「${s.name}」实体 (${cs.c},${cs.r}) = 热点 (${h ? h.c + "," + h.r : "无"})`);
  }
  // 拖过的也要同格
  const room2 = C.composeDungeonRoom(design([{ kind: "广告贴纸", type: "loot", desc: "", at: { x: 11, y: 9 } }]), PAL, 7, {});
  const h2 = hotspotsOf(room2)[0];
  const s2 = (room2.spawns || []).find((s) => s.kind === "npc");
  const c2 = s2 ? cellOfSpawn(s2) : { c: NaN, r: NaN };
  ok(h2 && s2 && c2.c === h2.c && c2.r === h2.r, "拖动过的物件：实体与热点同格");
}

/* ══════════════════════════════════════════════════════════════
   ③ 两个物件拖到同一格 → 不叠
   ══════════════════════════════════════════════════════════════ */
section("③ 同格不叠");
{
  const at = { x: 3, y: 2 };
  const room = C.composeDungeonRoom(design([
    { kind: "广告贴纸", type: "dialog", desc: "", at },
    { kind: "零食推车", type: "loot", desc: "", at },
  ]), PAL, 99, {});
  const sp = (room.spawns || []).filter((s) => s.kind === "npc");
  ok(sp.length === 2 && (sp[0].x !== sp[1].x || sp[0].y !== sp[1].y), "两个实体的位置不同：" + sp.map((s) => `${s.name}(${s.x},${s.y})`).join(" "));
  const hs = hotspotsOf(room);
  ok(hs.length === 2 && (hs[0].c !== hs[1].c || hs[0].r !== hs[1].r), "两个热点的位置也不同");
}

/* ══════════════════════════════════════════════════════════════
   ④ 哈希位被障碍占住 → 就近挪，不丢
   ★ 这一段同时是「有符号右移」回归：hash() 是无符号 32 位数，旧代码 `(h >> 13)` 遇到
    高位为 1 的值得到负行号 → 被当成墙 → 约**一半**没拖过的物件静默消失。
   ══════════════════════════════════════════════════════════════ */
section("④ 哈希位被障碍占住 → 就近挪");
{
  // 先确认回归点：20 个种子 × 单物件，每一个都必须有热点 + 实体
  let missing = [];
  for (let sd = 1; sd <= 20; sd++) {
    const r = C.composeDungeonRoom(design([{ kind: "石块火塘", type: "explore", desc: "火塘还有余温" }]), PAL, sd * 37, {});
    if (hotspotsOf(r).length !== 1 || (r.spawns || []).filter((s) => s.kind === "npc").length !== 1) missing.push(sd * 37);
  }
  ok(missing.length === 0, "20 个种子：单物件都有热点 + 实体（有符号右移回归）" + (missing.length ? "，缺：" + missing.join(",") : ""));
  // 宝箱同理（旧代码 `(h >> 9)`）：3 个宝箱在 20 个种子下都必须在地图上
  let missChest = [];
  for (let sd = 1; sd <= 20; sd++) {
    const r = C.composeDungeonRoom(design([], { chests: [{ tier: 1 }, { tier: 1 }, { tier: 1 }] }), PAL, sd * 53, {});
    const n = r.tiled.layers.map((l) => l.objects || []).flat().filter((o) => propsOf(o).entity_type === "CHEST").length;
    if (n !== 3) missChest.push(`${sd * 53}→${n}`);
  }
  ok(missChest.length === 0, "20 个种子：3 个宝箱都在地图上（有符号右移回归）" + (missChest.length ? "，缺：" + missChest.join(",") : ""));
  // 宝箱的哈希位被玩家涂的障碍占住 → 就近挪，不丢（实测：副本内涂障碍后重编译，宝箱1 凭空消失）
  {
    const chestsOf = (r) => r.tiled.layers.map((l) => l.objects || []).flat().filter((o) => propsOf(o).entity_type === "CHEST");
    const r0 = C.composeDungeonRoom(design([], { chests: [{ tier: 1 }, { tier: 1 }, { tier: 1 }] }), PAL, 53, {});
    const c0 = chestsOf(r0)[0];
    const cell = [Math.round(c0.x / 32), Math.round(c0.y / 32) - 1];
    const r1 = C.composeDungeonRoom(design([], { chests: [{ tier: 1 }, { tier: 1 }, { tier: 1 }] }), PAL, 53, { customWalls: [cell] });
    const ch1 = chestsOf(r1);
    ok(ch1.length === 3, "宝箱哈希位被障碍占住 → 3 个宝箱都在：" + ch1.length);
    const moved = ch1.find((o) => o.name === "宝箱1");
    const mc = moved ? [Math.round(moved.x / 32), Math.round(moved.y / 32) - 1] : null;
    ok(!!moved && !(mc[0] === cell[0] && mc[1] === cell[1]), "压障碍的那个宝箱挪走了：(" + cell + ") → (" + mc + ")");
  }

  const d = design([{ kind: "石块火塘", type: "explore", desc: "火塘还有余温" }]);
  const base = C.composeDungeonRoom(d, PAL, 555, {});
  const h0 = hotspotsOf(base)[0];
  ok(!!h0, "基准：没障碍时热点在 (" + (h0 ? h0.c + "," + h0.r : "") + ")");
  // 在它的哈希位上盖一个障碍
  const room = C.composeDungeonRoom(d, PAL, 555, { customWalls: [[h0.c, h0.r]] });
  const hs = hotspotsOf(room);
  const sp = (room.spawns || []).filter((s) => s.kind === "npc");
  ok(hs.length === 1 && sp.length === 1, "物件没有被丢掉：热点 " + hs.length + " / 实体 " + sp.length);
  const props = room.tiled.layers.find((l) => l.name === "Props");
  const W = room.tiled.width;
  ok(hs.length === 1 && props.data[hs[0].r * W + hs[0].c] !== PAL.wall, "挪到了非障碍格 (" + (hs[0] ? hs[0].c + "," + hs[0].r : "") + ")");
  ok(hs.length === 1 && Math.max(Math.abs(hs[0].c - h0.c), Math.abs(hs[0].r - h0.r)) <= 6, "挪得不远（≤6 格）");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ NPC 目标带 interactType → 类型化热点
   ══════════════════════════════════════════════════════════════ */
section("⑤ NPC 的交互类型落到地图上");
{
  const room = C.composeDungeonRoom(design([], {
    objectives: [
      { type: "explore", count: 1, desc: "走进九排乘客区", interactType: "dialog" },
      { type: "explore", count: 1, desc: "读报纸架旧报", interactType: "loot" },
      { type: "explore", count: 1, desc: "看看车尾" },
    ],
  }), PAL, 321, {});
  const actors = room.tiled.layers.map((l) => l.objects || []).flat().map((o) => ({ o, p: propsOf(o) }));
  const markers = actors.filter((x) => x.p.dungeon_explore === true).map((x) => String(x.o.name));
  ok(markers.length === 3, "三个探查标记都还在：" + markers.join("/"));
  const hs = hotspotsOf(room);
  const dlg = hs.find((h) => h.name === "走进九排乘客区");
  const lot = hs.find((h) => h.name === "读报纸架旧报");
  ok(dlg && dlg.type === "dialog", "改成对话的 NPC 有 dialog 热点：" + JSON.stringify(dlg || null));
  ok(lot && lot.type === "loot" && lot.action === "loot", "改成拾取的 NPC 有 loot 热点：" + JSON.stringify(lot || null));
  ok(!hs.some((h) => h.name === "看看车尾"), "没改类型的 NPC 不多出热点");
  const m0 = actors.find((x) => x.p.dungeon_explore === true && String(x.o.name) === "走进九排乘客区");
  const md = Math.max(Math.abs(Math.round(m0.o.x / 32) - dlg.c), Math.abs(Math.round(m0.o.y / 32) - 1 - dlg.r));
  ok(md >= 1 && md <= 3, "类型化热点紧挨探查标记（相距 " + md + " 格）");
  const cells = new Set(hs.map((h) => `${h.c},${h.r}`));
  ok(cells.size === hs.length, "两个类型化热点没有叠在同一格");
  // 三个目标都没给 at → 以前全部叠在房间中心（标记叠成一堆）
  const mkCells = new Set(actors.filter((x) => x.p.dungeon_explore === true).map((x) => `${Math.round(x.o.x / 32)},${Math.round(x.o.y / 32) - 1}`));
  ok(mkCells.size === 3, "三个探查标记没有叠在同一格（第 2 个起挪到旁边）：" + [...mkCells].join(" "));
  // ★ 类型化热点不能压在**任何**标记格上（实测：乘客区的对话热点曾正好落在报纸架的标记格上）
  const onMark = hs.filter((h) => mkCells.has(`${h.c},${h.r}`)).map((h) => h.name);
  ok(onMark.length === 0, "类型化热点没有压在任何探查标记上" + (onMark.length ? "：" + onMark.join("/") : ""));
  // 全部改类型（3 个都改）→ 3 个热点各在一格，且都不在标记格上
  const roomAll = C.composeDungeonRoom(design([], {
    objectives: [
      { type: "explore", count: 1, desc: "甲", interactType: "dialog" },
      { type: "explore", count: 1, desc: "乙", interactType: "loot" },
      { type: "explore", count: 1, desc: "丙", interactType: "dialog" },
    ],
  }), PAL, 321, {});
  const hsAll = hotspotsOf(roomAll);
  const allCells = new Set(hsAll.map((h) => `${h.c},${h.r}`));
  ok(hsAll.length === 3 && allCells.size === 3, "三个 NPC 都改类型 → 三个热点各在一格：" + [...allCells].join(" "));
}

/* ══════════════════════════════════════════════════════════════
   ⑦ NPC 探查点拖动（objectives[].at，图块口径）
   ══════════════════════════════════════════════════════════════ */
section("⑦ NPC 探查点拖动");
{
  const room = C.composeDungeonRoom(design([], {
    objectives: [{ type: "explore", count: 1, desc: "走进九排乘客区", at: { x: 5, y: 4 }, interactType: "dialog" }],
  }), PAL, 88, {});
  const actors = room.tiled.layers.map((l) => l.objects || []).flat().map((o) => ({ o, p: propsOf(o) }));
  const mk = actors.find((x) => x.p.dungeon_explore === true);
  ok(mk && Math.round(mk.o.x / 32) === 5 && Math.round(mk.o.y / 32) - 1 === 4, "标记落在 at 指定的图块 (5,4)：" + (mk ? `${Math.round(mk.o.x / 32)},${Math.round(mk.o.y / 32) - 1}` : "无"));
  const hs = hotspotsOf(room);
  ok(hs.length === 1 && Math.max(Math.abs(hs[0].c - 5), Math.abs(hs[0].r - 4)) <= 4, "类型化热点跟着标记挪：" + JSON.stringify(hs[0] || null));
  // 拖到墙上 → 就近找空地，标记不丢
  const room2 = C.composeDungeonRoom(design([], {
    objectives: [{ type: "explore", count: 1, desc: "走进九排乘客区", at: { x: 0, y: 0 } }],
  }), PAL, 88, {});
  const mk2 = room2.tiled.layers.map((l) => l.objects || []).flat().find((o) => propsOf(o).dungeon_explore === true);
  ok(!!mk2, "at 压在外墙上 → 标记没有被丢掉：" + (mk2 ? `${Math.round(mk2.x / 32)},${Math.round(mk2.y / 32) - 1}` : "无"));
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 诡异副本条目多 → 热点 ≤8、实体 ≤5
   ══════════════════════════════════════════════════════════════ */
section("⑥ 诡异副本上限");
{
  const many = [
    { kind: "铜镜", type: "dialog", desc: "" }, { kind: "红嫁衣", type: "explore", desc: "" },
    { kind: "纸扎童", type: "explore", desc: "" }, { kind: "喜烛", type: "toggle", desc: "", action: "toggle", init_state: "off" },
    { kind: "供桌", type: "loot", desc: "" },
    { kind: "真相一", action: "truth", desc: "" }, { kind: "真相二", action: "truth", desc: "" },
    { kind: "心结点", action: "choice", desc: "" },
  ];
  const room = C.composeDungeonRoom(design(many, { weird: { setting: {} } }), PAL, 77, {});
  const hs = hotspotsOf(room);
  const sp = (room.spawns || []).filter((s) => s.kind === "npc");
  ok(hs.length === 8, "热点 8 个（含真相 / 心结点）：" + hs.length);
  ok(sp.length === 5, "实体 5 个（设计单物件；自动追加的真相 / 心结点不占实体）：" + sp.length);
  ok(!sp.some((s) => ["真相一", "真相二", "心结点"].includes(s.name)), "剧情点不生成实体");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
