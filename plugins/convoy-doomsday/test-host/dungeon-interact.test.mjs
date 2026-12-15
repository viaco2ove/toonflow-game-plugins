/**
 * dungeon-interact.test.mjs —— 副本交互点探查 + 预制副本目标 + 地点互动加成（M1e/M1f）
 * ================================================================
 * 覆盖：
 *   ① 交互点探查：宿主 sys_dungeon_interact → 返回描述 + **首次**给线索物品；
 *      同一热点再探 → 不再给（state.dungeonExplored 记着）
 *   ② 预制副本清单带 objectives / rewards（16 个全覆盖，且与子类型匹配）
 *   ③ 地点互动加成：安静私密的地方涨幅 > 开阔公共场所（interactDelta）
 *   ④ 房间编译器：design.interact → 对象层落成 dungeon_interact 标记的 NPC（可探查热点）
 *
 * 运行：node test-host/dungeon-interact.test.mjs
 */
import { handle_action } from "../entry.js";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { mkdtempSync, readFileSync } from "fs";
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

/* ── 打包前端模块（类型矩阵 + 房间编译器）── */
const outDir = mkdtempSync(resolve(tmpdir(), "dgnint-"));
async function bundle(name, entry) {
  const f = resolve(outDir, `${name}.mjs`);
  execSync(`npx esbuild vue/src/convoy/${entry} --bundle --format=esm --outfile="${f}" --loader:.png=dataurl --loader:.json=json`,
    { cwd: PLUGIN, stdio: "pipe" });
  return import(pathToFileURL(f).href);
}
const T = await bundle("dungeonTypes", "dungeonTypes.ts");
const C = await bundle("dungeonCompose", "dungeonCompose.ts");

/* ── 假宿主 ── */
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: false, error: "no agent" }) },
  },
};

async function newState() {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoySpacecamp_v1";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySpacecamp_v1" },
  ];
  st.dungeonContext = {
    key: "convoySpacecamp_v1",
    kind: "space",
    title: "车队营地",
    spec: { props: "补丁帐篷、石块火塘", kind: "space", subtype: "camp" },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  st.dungeonProgress = { kills: 0, chests: 0 };
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.money = 0;
  st.items = [];
  return st;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 交互点探查（首次给线索 / 再探不给）
   ══════════════════════════════════════════════════════════════ */
section("① 交互点探查");
{
  const st = await newState();
  const r1 = await call("sys_dungeon_interact", { name: "石块火塘", desc: "火塘还有余温" }, st);
  ok(/石块火塘/.test(r1.msg), "回执带探查目标：" + r1.msg);
  ok(/获得/.test(r1.msg), "首次探查给线索物品：" + r1.msg);
  const items = r1.state.playerCard && r1.state.playerCard.items;
  const got = Array.isArray(items) ? items.length : 0;
  ok(got > 0, "线索物品进背包：" + JSON.stringify(items));

  const r2 = await call("sys_dungeon_interact", { name: "石块火塘", desc: "火塘还有余温" }, r1.state);
  ok(!/获得/.test(r2.msg), "同一热点再探**不再给**物品：" + r2.msg);
  const items2 = r2.state.playerCard && r2.state.playerCard.items;
  ok((Array.isArray(items2) ? items2.length : 0) === got, "背包物品数没变");

  const r3 = await call("sys_dungeon_interact", { name: "补丁帐篷", desc: "有人刚加固过" }, r2.state);
  ok(/获得/.test(r3.msg), "换一个热点 → 可以再拿：" + r3.msg);

  const st2 = await newState();
  st2.dungeonContext = null;
  const r4 = await call("sys_dungeon_interact", { name: "x" }, st2);
  ok(/不在副本/.test(r4.msg), "不在副本里 → 拒绝：" + r4.msg);
}

/* ══════════════════════════════════════════════════════════════
   ② 预制副本清单带目标与奖励
   ══════════════════════════════════════════════════════════════ */
section("② 预制副本目标与奖励");
{
  const idx = JSON.parse(readFileSync(resolve(PLUGIN, "vue/public/maps/dungeon/index.json"), "utf-8"));
  const list = idx.dungeons || [];
  ok(list.length >= 15, `预制副本 ${list.length} 个`);
  const noGoal = list.filter((d) => !Array.isArray(d.objectives) || !d.objectives.length);
  ok(noGoal.length === 0, "每个预制副本都有 objectives" + (noGoal.length ? "（缺 " + noGoal.map((d) => d.id).join(",") + "）" : ""));
  const noRw = list.filter((d) => !Array.isArray(d.rewards) || !d.rewards.length);
  ok(noRw.length === 0, "每个预制副本都有 rewards" + (noRw.length ? "（缺 " + noRw.map((d) => d.id).join(",") + "）" : ""));
  const badType = list.filter((d) => d.objectives.some((o) => !["kill", "loot", "explore"].includes(String(o.type))));
  ok(badType.length === 0, "目标类型都在宿主支持的范围（kill/loot/explore）");
  const badCount = list.filter((d) => d.objectives.some((o) => !(Number(o.count) >= 1)));
  ok(badCount.length === 0, "目标 count 都 ≥ 1");
}

/* ══════════════════════════════════════════════════════════════
   ③ 地点互动加成
   ══════════════════════════════════════════════════════════════ */
section("③ 地点互动加成");
{
  ok(typeof T.interactDelta === "function", "interactDelta 存在");
  const cafe = T.interactDelta("cafe");
  const community = T.interactDelta("community");
  const camp = T.interactDelta("camp");
  ok(cafe > community, `咖啡店(${cafe}) > 小区(${community})：安静私密的地方升温更多`);
  ok(cafe > camp, `咖啡店(${cafe}) > 营地(${camp})`);
  ok(community >= 3 && cafe >= 3, "基础值 ≥ 3");
  ok(T.interactDelta("不存在的类型") === 3, "未知地点 → 基础值 3");
  const spaceSubs = ["cockpit", "cargo", "passenger", "activity", "camp", "base",
    "personal", "villa", "community", "shop", "restaurant", "cafe"];
  const miss = spaceSubs.filter((s) => !(s in T.SPACE_INTERACT_BONUS));
  ok(miss.length === 0, "12 个空间子类型都有地点加成" + (miss.length ? "（缺 " + miss.join(",") + "）" : ""));
}

/* ══════════════════════════════════════════════════════════════
   ④ 房间编译器：交互点 → 可探查热点
   ══════════════════════════════════════════════════════════════ */
section("④ 交互点落成探查热点");
{
  const design = {
    version: 1,
    room: { size: "small", layout: "open", theme: "cellar" },
    features: [],
    enemies: [],
    chests: [{ tier: 1 }],
    objectives: [],
    rewards: [],
    interact: [
      { kind: "stash", desc: "墙缝里塞着半包旧零件" },
      { kind: "note", desc: "墙上的留言板" },
    ],
    title: "测试副本",
  };
  const pal = { dirt: 7737, dirtAlt: 7741, wall: 7406, tree: 7406, water: 7940, chest: 58, portal: 7905 };
  const room = C.composeDungeonRoom(design, pal, 1234);
  const objs = (room.tiled.layers || []).filter((l) => l.type === "objectgroup").flatMap((l) => l.objects || []);
  const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
  const points = objs.filter((o) => propsOf(o).dungeon_interact === true);
  ok(points.length === 2, `2 个交互点落成对象层热点（实际 ${points.length}）`);
  ok(points.every((o) => propsOf(o).entity_type === "NPC"), "热点用 NPC 通道承载（前端据此单独识别）");
  ok(points.some((o) => propsOf(o).dungeon_interact_desc), "热点带描述（探查时回显）");
  const W = room.tiled.width, H = room.tiled.height;
  const inWall = points.filter((o) => {
    const c = Math.round(o.x / 32);
    const r = Math.round(o.y / 32) - 1;
    return room.blockedCells[r * W + c] === 1;
  });
  ok(inWall.length === 0, "热点都不在墙上（玩家能走到）");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
