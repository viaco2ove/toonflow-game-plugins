/**
 * dungeon-gaps.test.mjs —— 待补①~⑥ 的实现断言
 * ================================================================
 * ① 天气/时段 → 画面色调表（dungeonTone）
 * ② explore 中途检查点：目标带 at → 玩家走进检查点才算摸清（否则目标不算完成）
 * ③ 规则扩展：timer（限时）/ area（禁区）/ count（限开箱）
 * ④ 剧情触发器：带 seq 的按顺序推进（未轮到不触发）；talk/story 都调 agent
 * ⑤ 地点解锁条件：等级 / 持有物（宿主侧复核）
 * ⑥ 修车（REPAIR:）与存物（STORE_OPEN）
 *
 * 运行：node test-host/dungeon-gaps.test.mjs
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

/* 前端模块 */
const outDir = mkdtempSync(resolve(tmpdir(), "dgnap-"));
const typesFile = resolve(outDir, "dungeonTypes.mjs");
execSync(`npx esbuild vue/src/convoy/dungeonTypes.ts --bundle --format=esm --outfile="${typesFile}"`,
  { cwd: PLUGIN, stdio: "pipe" });
const T = await import(pathToFileURL(typesFile).href);

/* 假宿主 */
let agentText = "这句话应该出现在气泡里。";
const agentCalls = [];
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, level: 3, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: {
      run: async (name) => {
        agentCalls.push(String(name));
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true, output: { text: agentText } };
      },
    },
  },
};

async function newState(opts = {}) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoyDungeonX";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, mp: 50, maxMp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoyDungeonX" },
  ];
  st.dungeonContext = {
    key: "convoyDungeonX",
    kind: "story",
    title: "测试副本",
    spec: {
      objectives: [{ type: "explore", count: 1, desc: "看看那边", at: { x: 20, y: 0, r: 3 } }],
      rewards: [{ name: "干粮", count: 1 }],
      interact: [
        { kind: "钢琴", desc: "琴盖被掀开过", action: "story", seq: 0, script: "往事的开头" },
        { kind: "茶杯", desc: "茶凉了", action: "story", seq: 1, script: "往事的结尾" },
      ],
      rules: [],
    },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  st.dungeonProgress = { kills: 0, chests: 0 };
  st.dungeonRules = [];
  st.dungeonExploreTargets = [];
  st.dungeonStoryStep = 0;
  st._dungeonEnteredAt = Date.now();
  st.npcCards = [];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.money = 0;
  st.items = [];
  Object.assign(st, opts);
  return st;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════════════
   ① 天气/时段 → 色调
   ══════════════════════════════════════════════════════════════ */
section("① 天气时段色调");
{
  ok(typeof T.dungeonTone === "function", "dungeonTone 存在");
  ok(T.dungeonTone("阴", "夜").includes("brightness"), "夜晚 → 压暗滤镜：" + T.dungeonTone("阴", "夜"));
  ok(T.dungeonTone("阴", "黄昏").includes("sepia"), "黄昏 → 偏橙滤镜");
  ok(T.dungeonTone("雨", "正午").includes("saturate"), "雨天 → 降饱和滤镜");
  ok(T.dungeonTone("晴", "正午") === "", "晴天正午 → 不加滤镜");
  ok(T.dungeonTone("", "") === "", "空 → 不加滤镜");
}

/* ══════════════════════════════════════════════════════════════
   ② explore 中途检查点
   ══════════════════════════════════════════════════════════════ */
section("② explore 中途检查点");
{
  // 没到检查点 → 目标不算完成
  const st = await newState();
  st.dungeonExploreTargets = [{ id: "e1", desc: "看看那边", need: 1, at: { x: 20, y: 0, r: 3 }, got: 0 }];
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st);
  ok(st.dungeonExploreTargets[0].got === 0, "没走近检查点 → 进度不涨");

  // 走近 → 进度 +1
  await call("tick", { player: { x: 19, y: 0, facing: 0 } }, st);
  ok(st.dungeonExploreTargets[0].got === 1, "走近检查点 → 进度 +1（" + st.dungeonExploreTargets[0].got + "）");

  // 结算时按检查点进度判完成
  const r = await call("sys_dungeon_exit", {}, st);
  ok(/目标达成/.test(r.msg), "检查点达成 → 目标达成：" + r.msg);
}

/* ══════════════════════════════════════════════════════════════
   ③ 规则扩展：timer / area / count
   ══════════════════════════════════════════════════════════════ */
section("③ 规则扩展");
{
  // area：走进禁区 → 失败
  const st = await newState();
  st.dungeonRules = [{ id: "r", text: "别进那间", forbid: "area", area: { x: 0, y: 0, w: 6, h: 6 } }];
  const r = await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st);
  ok(/违规/.test(r.msg) || !r.state.dungeonContext, "走进禁区 → 违规失败");
  ok(!r.state.dungeonContext, "禁区违规后副本上下文清空");

  // count：开箱数超限 → 失败
  const st2 = await newState();
  st2.dungeonRules = [{ id: "r", text: "最多开一个", forbid: "count", limit: 1 }];
  st2.dungeonProgress = { kills: 0, chests: 1 };
  st2.chests = [{ id: "c1", x: 0, y: 0, opened: false, loot: { exp: 5, money: 5 } }];
  await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st2);
  ok(!st2.dungeonContext, "开第 2 个箱子 → 违规失败");
  ok(st2.chests[0].opened === false, "违规时箱子没开");

  // timer：超时 → 失败（用很小的 limit 模拟）
  const st3 = await newState();
  st3.dungeonRules = [{ id: "r", text: "别待太久", forbid: "timer", limit: 1 }];
  st3._dungeonEnteredAt = Date.now() - 5000;
  const r3 = await call("tick", { player: { x: 0, y: 0, facing: 0 } }, st3);
  ok(!r3.state.dungeonContext, "超时 → 违规失败");
}

/* ══════════════════════════════════════════════════════════════
   ④ 剧情触发器（顺序推进）
   ══════════════════════════════════════════════════════════════ */
section("④ 剧情触发器");
{
  const st = await newState();
  st.dungeonStoryStep = 0;
  // 先点第 2 段 → 不触发
  const r1 = await call("sys_dungeon_interact", { name: "茶杯", desc: "茶凉了", action: "story", seq: 1, script: "结尾" }, st);
  ok(/还没轮到/.test(r1.msg), "未轮到的剧情不触发：" + r1.msg);
  ok(st.dungeonStoryStep === 0, "剧情进度没动");

  // 点第 1 段 → 触发，进度 +1
  const before = agentCalls.length;
  const r2 = await call("sys_dungeon_interact", { name: "钢琴", desc: "琴盖被掀开过", action: "story", seq: 0, script: "开头" }, st);
  ok(agentCalls.length > before, "触发了 agent（" + agentCalls.slice(-1)[0] + "）");
  ok(/这句话应该出现在气泡里/.test(r2.msg), "回执带 agent 台词：" + r2.msg);
  ok(st.dungeonStoryStep === 1, "剧情进度推进到 1（" + st.dungeonStoryStep + "）");

  // 再点第 2 段 → 现在能触发
  const r3 = await call("sys_dungeon_interact", { name: "茶杯", desc: "茶凉了", action: "story", seq: 1, script: "结尾" }, st);
  ok(!/还没轮到/.test(r3.msg), "轮到之后可以触发：" + r3.msg);
  ok(st.dungeonStoryStep === 2, "剧情进度推进到 2");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 地点解锁条件（宿主复核）
   ══════════════════════════════════════════════════════════════ */
section("⑤ 地点解锁条件");
{
  const st = await newState();
  st.dungeonContext = null;
  st.playerCard = { ...st.playerCard, level: 2, items: [] };
  const r1 = await call("sys_dungeon_place_discover", { placeId: "villa", title: "郊野别墅", needLevel: 5 }, st);
  ok(/等级不够/.test(r1.msg), "等级不够 → 拒绝：" + r1.msg);
  ok(!st.dungeonPlaces || !st.dungeonPlaces.includes("villa"), "没记进已发现列表");

  const st2 = await newState();
  st2.dungeonContext = null;
  st2.playerCard = { ...st2.playerCard, level: 9, items: [] };
  const r2 = await call("sys_dungeon_place_discover", { placeId: "villa", title: "郊野别墅", needLevel: 5 }, st2);
  ok(/发现了/.test(r2.msg), "等级够 → 发现：" + r2.msg);

  // 持有物条件
  const st3 = await newState();
  st3.dungeonContext = null;
  st3.playerCard = { ...st3.playerCard, items: [] };
  const r3 = await call("sys_dungeon_place_discover", { placeId: "cafe", title: "街角咖啡店", needItem: "荧光石" }, st3);
  ok(/还没有/.test(r3.msg), "没有那件东西 → 拒绝：" + r3.msg);
  const st4 = await newState();
  st4.dungeonContext = null;
  st4.playerCard = { ...st4.playerCard, items: ["荧光石×1"] };
  const r4 = await call("sys_dungeon_place_discover", { placeId: "cafe", title: "街角咖啡店", needItem: "荧光石" }, st4);
  ok(/发现了/.test(r4.msg), "有那件东西 → 发现：" + r4.msg);
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 修车 / 存物
   ══════════════════════════════════════════════════════════════ */
section("⑥ 修车与存物");
{
  const st = await newState();
  st.vehicleRide = { vehicleId: "v_abc", mode: "drive" };
  const r1 = await call("sys_dungeon_interact", { name: "维修台", desc: "扳手摊了一地", action: "repair" }, st);
  ok(/^REPAIR:v_abc/.test(r1.msg), "修车 → 回 REPAIR:<vehicleId>：" + r1.msg);

  const st2 = await newState();
  st2.vehicleRide = null;
  const r2 = await call("sys_dungeon_interact", { name: "维修台", desc: "扳手摊了一地", action: "repair" }, st2);
  ok(/没有开着车/.test(r2.msg), "没开车 → 修不了：" + r2.msg);

  const st3 = await newState();
  const r3 = await call("sys_dungeon_interact", { name: "物资堆", desc: "防水布下压着补给", action: "store" }, st3);
  ok(r3.msg === "STORE_OPEN", "存物 → 回 STORE_OPEN（前端开纳戒）：" + r3.msg);
}

/* ══════════════════════════════════════════════════════════════
   清单侧：新的目标/规则/动作都配齐了
   ══════════════════════════════════════════════════════════════ */
section("⑦ 预制副本清单");
{
  const idx = JSON.parse(readFileSync(resolve(PLUGIN, "vue/public/maps/dungeon/index.json"), "utf-8"));
  const list = idx.dungeons || [];
  const withAt = list.filter((d) => d.objectives.some((o) => o.at || o.zone));
  ok(withAt.length >= 3, `至少 3 个副本的 explore 目标带检查点（${withAt.length}）`);
  const storyActs = list.flatMap((d) => d.interacts || []).filter((it) => it.action === "story");
  ok(storyActs.length >= 2, `有剧情触发器（story 动作，${storyActs.length} 个）`);
  ok(storyActs.every((it) => typeof it.seq === "number"), "剧情触发器带 seq（按顺序推进）");
  const rules = list.flatMap((d) => d.rules || []);
  const forbids = new Set(rules.map((r) => r.forbid));
  ok(forbids.has("timer") && forbids.has("area") && forbids.has("count"), "新规则都在清单里：" + [...forbids].join(","));
  const acts = new Set(list.flatMap((d) => d.interacts || []).map((it) => it.action));
  ok(acts.has("repair") && acts.has("store"), "修车/存物动作已配：" + [...acts].join(","));
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
