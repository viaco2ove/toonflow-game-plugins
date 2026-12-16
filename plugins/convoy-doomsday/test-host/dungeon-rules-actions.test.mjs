/**
 * dungeon-rules-actions.test.mjs —— 诡异规则 + 交互动作 + 地点发现（缺口①②③④）
 * ================================================================
 * ① 诡异规则：进副本灌规则 → 触犯（出声/开箱/乱动/回头）→ **立即失败**（送回原路段、不发奖励）
 * ② 交互动作：rest 回满状态 / eat 耗干粮回 HP / drink 回 MP / shop 回 SHOP_OPEN / talk 调 agent
 * ③ 地点发现：走到对应路段 → 记进 state.dungeonPlaces；重复发现不重复记
 * ④ 清单侧：预制副本带 rules / interacts / place+unlockSeg
 *
 * 运行：node test-host/dungeon-rules-actions.test.mjs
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

/* ── 假宿主（agent 可编程） ── */
let agentReply = { agree: true, line: "这里安静得能听见自己的心跳。" };
const agentCalls = [];
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 16, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: {
      run: async (name) => {
        agentCalls.push(String(name));
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true, output: { text: typeof agentReply === "string" ? agentReply : JSON.stringify(agentReply) } };
      },
    },
  },
};

async function newState(opts = {}) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "convoyDungeonWeird";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 100, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, mp: 50, maxMp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoyDungeonWeird" },
    { id: "e1", name: "怪", side: "enemy", x: 101, y: 0, vx: 0, vy: 0, hp: 30, maxHp: 30, atk: 5, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoyDungeonWeird" },
  ];
  st.dungeonContext = {
    key: "convoyDungeonWeird",
    kind: "story",
    title: "诡夜回廊",
    spec: {
      objectives: [{ type: "explore", count: 1, desc: "走到尽头" }],
      rewards: [{ name: "荧光石", count: 1 }],
      interact: [
        { kind: "应急灯", desc: "灯每眨一次，地上就多一道影子", action: "talk" },
        { kind: "旧火塘", desc: "灰里还有余温", action: "rest" },
        { kind: "货架", desc: "有一格空着", action: "shop" },
        { kind: "灶台", desc: "锅还是温的", action: "eat" },
        { kind: "吧台", desc: "角落那杯还没喝完", action: "drink" },
      ],
      rules: [],
    },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  st.dungeonProgress = { kills: 0, chests: 0 };
  st.dungeonRules = [];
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
   ① 诡异规则：违规 → 立即失败
   ══════════════════════════════════════════════════════════════ */
section("① 诡异规则与失败态");
{
  // 出声（普攻）
  const st = await newState();
  st.dungeonRules = [{ id: "r1", text: "别出声", forbid: "noise" }];
  const r = await call("attack", { targetId: "e1", player: { x: 100, y: 0, facing: 0 } }, st);
  ok(/副本失败/.test(r.msg), "普攻出声 → 违规失败：" + r.msg);
  ok(!r.state.dungeonContext, "失败后副本上下文清空（被请出去了）");
  ok(r.state.levelName === "convoySeg3", "送回原路段：" + r.state.levelName);
  const tp = r.state.teleportTarget;
  ok(tp && tp.mapName === "convoySeg3" && tp.x === 50, "落点回原坐标：" + JSON.stringify(tp));
  ok(!r.state.dungeonRules || r.state.dungeonRules.length === 0, "失败后规则清空");

  // 开箱
  const st2 = await newState();
  st2.dungeonRules = [{ id: "r2", text: "别开箱", forbid: "loot" }];
  st2.chests = [{ id: "c1", x: 100, y: 0, opened: false, loot: { exp: 10, money: 20, item: "干粮" } }];
  await call("tick", { player: { x: 100, y: 0, facing: 0 } }, st2);
  ok(st2.chests[0].opened === false, "开箱触发规则 → 箱子没被打开（先判规则再开）");
  ok(!st2.dungeonContext, "开箱违规 → 副本失败");

  // 乱动（探查）
  const st3 = await newState();
  st3.dungeonRules = [{ id: "r3", text: "别乱动", forbid: "touch" }];
  // ★ 用不在 spec.interact 清单里的名字（清单动作优先于请求动作——「应急灯」会被 talk 接管，跳过 touch 判定）
  const r3 = await call("sys_dungeon_interact", { name: "旧书堆", desc: "纸页发脆" }, st3);
  ok(/副本失败/.test(r3.msg), "探查触发规则 → 失败：" + r3.msg);

  // 没规则时 → 不失败
  const st4 = await newState();
  const r4 = await call("attack", { targetId: "e1", player: { x: 100, y: 0, facing: 0 } }, st4);
  ok(!!r4.state.dungeonContext, "没有规则时普攻不失败（正常打怪）");
}

/* ══════════════════════════════════════════════════════════════
   ② 交互动作
   ══════════════════════════════════════════════════════════════ */
section("② 交互动作");
{
  // rest
  const st = await newState();
  st.entities[0].hp = 20;
  st.entities[0].mp = 5;
  const r = await call("sys_dungeon_interact", { name: "旧火塘", desc: "灰里还有余温", action: "rest" }, st);
  ok(/休息/.test(r.msg), "休息回执：" + r.msg);
  ok(st.entities[0].hp === st.entities[0].maxHp, "休息后 HP 满（" + st.entities[0].hp + "）");
  ok(st.entities[0].mp === st.entities[0].maxMp, "休息后 MP 满（" + st.entities[0].mp + "）");

  // eat（要消耗干粮）
  const st2 = await newState();
  st2.playerCard = { ...st2.playerCard, items: ["干粮×2"] };
  st2.entities[0].hp = 50;
  const r2 = await call("sys_dungeon_interact", { name: "灶台", desc: "锅还是温的", action: "eat" }, st2);
  ok(/干粮/.test(r2.msg), "吃饭回执：" + r2.msg);
  ok(st2.entities[0].hp > 50, "吃完回血（" + st2.entities[0].hp + "）");
  const items2 = st2.playerCard.items || [];
  const cnt = items2.reduce((n, x) => n + (typeof x === "string" ? parseInt(String(x).split("×")[1] || "1", 10) : 0), 0);
  ok(cnt === 1, "消耗了一份干粮（剩 " + cnt + "）");

  // eat：没干粮 → 拒绝
  const st2b = await newState();
  st2b.playerCard = { ...st2b.playerCard, items: [] };
  const r2b = await call("sys_dungeon_interact", { name: "灶台", desc: "锅还是温的", action: "eat" }, st2b);
  ok(/没有干粮/.test(r2b.msg), "没干粮 → 拒绝：" + r2b.msg);

  // drink
  const st3 = await newState();
  st3.entities[0].mp = 10;
  const r3 = await call("sys_dungeon_interact", { name: "吧台", desc: "角落那杯还没喝完", action: "drink" }, st3);
  ok(/喝了杯/.test(r3.msg), "喝一杯回执：" + r3.msg);
  ok(st3.entities[0].mp === st3.entities[0].maxMp, "喝完 MP 满");

  // shop → 回 SHOP_OPEN
  const st4 = await newState();
  const r4 = await call("sys_dungeon_interact", { name: "货架", desc: "有一格空着", action: "shop" }, st4);
  ok(/^SHOP_OPEN:/.test(r4.msg), "商店 → 回 SHOP_OPEN（前端据此开商城）：" + r4.msg);

  // talk → 调 agent
  agentReply = "这里安静得能听见自己的心跳。";
  const st5 = await newState();
  const before = agentCalls.length;
  const r5 = await call("sys_dungeon_interact", { name: "应急灯", desc: "灯每眨一次", action: "talk" }, st5);
  ok(agentCalls.length > before, "talk 调了 agent（" + agentCalls.slice(-1)[0] + "）");
  ok(/安静/.test(r5.msg), "talk 回执带 agent 生成的那句话：" + r5.msg);

  // agent 不可用 → 回退静态描述（零阻断）
  agentReply = { agree: true };
  const st6 = await newState();
  const r6 = await call("sys_dungeon_interact", { name: "应急灯", desc: "灯每眨一次", action: "talk" }, st6);
  ok(!!r6.msg, "agent 异常也有回执（零阻断）：" + r6.msg);
}

/* ══════════════════════════════════════════════════════════════
   ③ 地点发现
   ══════════════════════════════════════════════════════════════ */
section("③ 地点发现");
{
  const st = await newState();
  st.dungeonContext = null;
  const r = await call("sys_dungeon_place_discover", { placeId: "campFire", title: "车队营地" }, st);
  ok(/发现了/.test(r.msg), "发现地点：" + r.msg);
  ok(Array.isArray(r.state.dungeonPlaces) && r.state.dungeonPlaces.includes("campFire"), "记进 state.dungeonPlaces：" + JSON.stringify(r.state.dungeonPlaces));
  const r2 = await call("sys_dungeon_place_discover", { placeId: "campFire", title: "车队营地" }, r.state);
  ok(/已发现过/.test(r2.msg), "重复发现不重复记：" + r2.msg);
  ok(r2.state.dungeonPlaces.length === 1, "列表没有重复项");
}

/* ══════════════════════════════════════════════════════════════
   ④ 清单侧：rules / interacts / place / unlockSeg
   ══════════════════════════════════════════════════════════════ */
section("④ 预制副本清单");
{
  const idx = JSON.parse(readFileSync(resolve(PLUGIN, "vue/public/maps/dungeon/index.json"), "utf-8"));
  const list = idx.dungeons || [];
  const withRules = list.filter((d) => Array.isArray(d.rules) && d.rules.length);
  ok(withRules.length >= 1, "至少一个副本配了规则（诡异副本）：" + withRules.map((d) => d.id).join(","));
  // ★ 规则白名单已扩展（待补③）：noise/loot/touch/back + timer/area/count
  const badForbid = withRules.flatMap((d) => d.rules).filter((r) => !["noise", "loot", "touch", "back", "timer", "area", "count", "state"].includes(String(r.forbid)));
  ok(badForbid.length === 0, "规则的 forbid 都在可判定范围（8 种）");
  const withActs = list.filter((d) => Array.isArray(d.interacts) && d.interacts.length);
  ok(withActs.length >= 10, `多数副本配了交互点（${withActs.length} 个）`);
  // ★ 动作白名单已扩展（待补④⑥）：+ story（剧情触发器）/ repair（修车）/ store（存物）
  const badAct = withActs.flatMap((d) => d.interacts).filter((it) => !["explore", "talk", "rest", "shop", "eat", "drink", "story", "repair", "store", "toggle", "truth", "choice"].includes(String(it.action || "explore")));
  ok(badAct.length === 0, "交互动作都在支持范围（10 种）");
  const places = list.filter((d) => d.place === true);
  ok(places.length >= 6, `世界场所标了 place（${places.length} 个）`);
  ok(places.every((d) => Number(d.unlockSeg) > 0), "每个地点都有 unlockSeg（在哪一段被发现）");
  // 地图对象层要真的有热点
  const m = JSON.parse(readFileSync(resolve(PLUGIN, "vue/public/maps/dungeon/cafe.json"), "utf-8"));
  const objs = (m.layers || []).filter((l) => l.type === "objectgroup").flatMap((l) => l.objects || []);
  const propsOf = (o) => Object.fromEntries((o.properties || []).map((p) => [p.name, p.value]));
  const pts = objs.filter((o) => propsOf(o).dungeon_interact === true);
  ok(pts.length >= 1, "地图对象层有交互热点（" + pts.length + "）");
  ok(pts.some((o) => propsOf(o).dungeon_interact_action === "drink"), "热点带 action（drink）");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
