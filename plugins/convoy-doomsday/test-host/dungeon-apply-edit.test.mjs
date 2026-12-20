/**
 * dungeon-apply-edit.test.mjs —— 副本内改内容的**原地应用**（2026-12-19）
 * ================================================================
 * 背景（用户实测）：站在副本里把「广告贴纸」改成拾取型，走过去按钮还是「查看」。
 *   根因：宿主手里的 spec 是「进副本那一刻」的快照 → 改完必须离开副本再进才生效。
 * 覆盖：
 *   ① 改交互类型 → 原地生效（宿主按新 spec 分派；拾取给物品、开箱计数）
 *   ② 摆放 → 实体挪位 / 新物件补落地 / 清单里没有的摘掉；**不复活**打死的怪；进度保留
 *   ③ 物件实体形象：apply 后挂上；被 state 往返洗掉后一拍 tick 补回；清掉形象 → 回退默认
 *   ④ 规矩重新编译：物件改成拾取型后，原先「没有载体」被丢掉的 count 规矩重新生效
 *   ⑤ 守卫：不在副本里 / 不是当前副本 → 什么都不动
 *
 * 运行：node test-host/dungeon-apply-edit.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 1000, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: { get: async () => undefined, set: async () => {} },
    agent: { run: async () => ({ ok: false, error: "no agent" }) },
  },
};

const KEY = "convoyDungeonApply1";
const P = `dungeon_${KEY}_`;

/** 进副本时的初始内容：广告贴纸（对话）/ 零食推车（探查）+ 一只怪 */
function baseSpec(interact, rules) {
  return {
    title: "末班巴士舱", kind: "space", subtype: "passenger",
    interact, rules: rules || [], weather: "阴", time: "夜",
  };
}
const BASE_INTERACT = [
  { kind: "广告贴纸", type: "dialog", desc: "车窗广告", say: "只剩半句：末班车·送你到该去的地方" },
  { kind: "零食推车", type: "explore", desc: "翻找暖水瓶" },
];
const BASE_SPAWNS = [
  { kind: "npc", id: "it_0", name: "广告贴纸", side: "spectator", x: 10, y: 8, hp: 30 },
  { kind: "npc", id: "it_1", name: "零食推车", side: "spectator", x: -9, y: 0, hp: 30 },
  { kind: "enemy", id: "mob_0_0", name: "野狗", x: 4, y: 4, hp: 40, atk: 6, level: 2 },
];

async function enterDungeon(spec, spawns) {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 20;
  st.levelName = "convoySeg3";
  st.startMapName = "convoySeg3";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 50, y: 5, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySeg3" },
  ];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.npcCards = [];
  const r = await handle_action("sys_dungeon_enter", {
    key: KEY, levelName: KEY, kind: "space", title: "末班巴士舱",
    spec, spawns: spawns || BASE_SPAWNS, entrance: { x: -14, y: 7 },
  }, st, context);
  return r.state;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};
const ent = (st, id) => (st.entities || []).find((e) => String(e.id) === P + id) || null;
const bagOf = (st) => ((st.playerCard && st.playerCard.items) || []);

/* ══════════════════════════════════════════════════════════════
   ① 改交互类型 → 原地生效
   ══════════════════════════════════════════════════════════════ */
section("① 改交互类型 → 原地生效");
{
  let st = await enterDungeon(baseSpec(BASE_INTERACT));
  const r0 = await call("sys_dungeon_interact", { name: "广告贴纸", type: "dialog", say: "只剩半句" }, st);
  ok(/只剩半句/.test(r0.msg) && !/获得/.test(r0.msg), "改之前：广告贴纸是对话型（回显读到的内容，不给物品）：" + r0.msg);
  st = r0.state;

  // 前端落档后的新 spec：广告贴纸 → 拾取（带掉落）；零食推车 → 拾取（不带 items → 按类型兜底）
  const spec2 = baseSpec([
    { kind: "广告贴纸", type: "loot", desc: "车窗广告", items: [{ name: "干粮", qty: 1 }] },
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶" },
  ]);
  const r1 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec2, spawns: BASE_SPAWNS }, st);
  ok(/已应用到当前副本/.test(r1.msg), "apply 回执：" + r1.msg);
  st = r1.state;
  ok(String(st.dungeonContext?.spec?.interact?.[0]?.type) === "loot", "dungeonContext.spec 换成了新的");

  const r2 = await call("sys_dungeon_interact", { name: "广告贴纸", type: "loot", items: JSON.stringify([{ name: "干粮", qty: 1 }]) }, st);
  ok(/干粮/.test(r2.msg), "改之后：广告贴纸按拾取结算：" + r2.msg);
  ok(bagOf(r2.state).some((x) => String(x).indexOf("干粮") >= 0), "背包里有干粮：" + JSON.stringify(bagOf(r2.state)));
  ok(Number(r2.state.dungeonProgress?.chests || 0) === 1, "开箱计数 +1：" + r2.state.dungeonProgress?.chests);
  st = r2.state;

  // ★ 前端不带 type（老地图缓存）→ 宿主也要按**新 spec** 分派，不能退回旧快照
  const r3 = await call("sys_dungeon_interact", { name: "零食推车" }, st);
  ok(/拾取|获得/.test(r3.msg), "不带 type 时宿主按新 spec 把零食推车当拾取：" + r3.msg);
  ok(/干粮×2/.test(bagOf(r3.state).join("|")), "零食推车给了东西（食物类兜底干粮，与上一件叠成 ×2）：" + JSON.stringify(bagOf(r3.state)));
}

/* ══════════════════════════════════════════════════════════════
   ② 摆放：挪位 / 新增 / 移除；不复活怪；进度保留
   ══════════════════════════════════════════════════════════════ */
section("② 摆放 → 实体增删改（不复活怪、进度保留）");
{
  let st = await enterDungeon(baseSpec([
    { kind: "广告贴纸", type: "dialog", desc: "车窗广告" },
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶", items: [{ name: "矿泉水", qty: 1 }] },
  ]));
  ok(!!ent(st, "it_0") && !!ent(st, "it_1") && !!ent(st, "mob_0_0"), "进副本后：2 个物件 + 1 只怪都在场上");
  // 先拿一次零食推车（进度：开箱 1）+ 把怪打死（死亡实体会被摘出实体表，见 entry.ts 的死亡清理）
  const rLoot = await call("sys_dungeon_interact", { name: "零食推车", type: "loot" }, st);
  st = rLoot.state;
  ok(Number(st.dungeonProgress?.chests || 0) === 1, "拿过一次零食推车（开箱计数 1）");
  st.entities = st.entities.filter((e) => String(e.id) !== P + "mob_0_0");
  const px = st.entities.find((e) => e.id === "player").x;
  const py = st.entities.find((e) => e.id === "player").y;

  const spawns2 = [
    { kind: "npc", id: "it_0", name: "广告贴纸", side: "spectator", x: 2, y: 3, hp: 30 },   // 拖到新位置
    { kind: "npc", id: "it_1", name: "零食推车", side: "spectator", x: -9, y: 0, hp: 30 },  // 没动
    { kind: "npc", id: "it_2", name: "饮料格", side: "spectator", x: 5, y: -2, hp: 30 },    // 新物件
    { kind: "enemy", id: "mob_0_0", name: "野狗", x: 4, y: 4, hp: 40, atk: 6, level: 2 },   // 已被打死
  ];
  const spec2 = baseSpec([
    { kind: "广告贴纸", type: "dialog", desc: "车窗广告" },
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶" },
    { kind: "饮料格", type: "loot", desc: "罐装饮料" },
  ]);
  const r1 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec2, spawns: spawns2 }, st);
  st = r1.state;
  const e0 = ent(st, "it_0");
  ok(e0 && e0.x === 2 && e0.y === 3, "拖动的物件挪到了新位置：" + (e0 ? `${e0.x},${e0.y}` : "无"));
  ok(ent(st, "it_1") && ent(st, "it_1").x === -9, "没动的物件原地不动");
  ok(ent(st, "it_2") && ent(st, "it_2").name === "饮料格", "新物件补落地");
  ok(!ent(st, "mob_0_0"), "已经打死的怪**不**复活");
  ok(Number(st.dungeonProgress?.chests || 0) === 1, "开箱进度保留（没被重置）：" + st.dungeonProgress?.chests);
  const me = st.entities.find((e) => e.id === "player");
  ok(me.x === px && me.y === py, "玩家没被挪动");
  const r2 = await call("sys_dungeon_interact", { name: "零食推车", type: "loot" }, st);
  ok(/翻空|已经被/.test(r2.msg), "拿过的物件 apply 之后仍是翻空（不能刷物品）：" + r2.msg);
  st = r2.state;

  // 清单里删掉零食推车 → 实体摘掉
  const r3 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec2, spawns: spawns2.filter((s) => s.id !== "it_1") }, st);
  ok(!ent(r3.state, "it_1") && !!ent(r3.state, "it_0") && !!ent(r3.state, "it_2"), "清单里没有的旧物件被摘掉，其它保留");
}

/* ══════════════════════════════════════════════════════════════
   ③ 物件实体形象：apply 挂上 / 被洗掉后一拍补回 / 清掉回退
   ══════════════════════════════════════════════════════════════ */
section("③ 物件实体形象保活");
{
  let st = await enterDungeon(baseSpec(BASE_INTERACT));
  ok(!ent(st, "it_0").customSprite, "初始没有形象");
  const spec2 = baseSpec([
    { kind: "广告贴纸", type: "dialog", desc: "车窗广告", sprite: "asset:poster1" },
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶", sprite: "dungeon-weird:images/dungeon/entities/cart.png" },
  ]);
  const r1 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec2, spawns: BASE_SPAWNS }, st);
  st = r1.state;
  ok(ent(st, "it_0")?.customSprite?.image === "asset:poster1", "apply 后物件挂上了新形象：" + JSON.stringify(ent(st, "it_0")?.customSprite || null));
  ok(ent(st, "it_1")?.customSprite?.image === "dungeon-weird:images/dungeon/entities/cart.png", "第二个物件按名字各挂各的形象");
  // ★ 模拟 state 往返把 customSprite 洗掉（makeEntity 只认固定字段）→ 下一拍 tick 必须补回
  delete ent(st, "it_0").customSprite;
  delete ent(st, "it_0").exSprite;
  const r2 = await call("tick", { player: { x: -14, y: 7, facing: 0 } }, st);
  st = r2.state;
  ok(ent(st, "it_0")?.customSprite?.image === "asset:poster1", "被洗掉后一拍 tick 补回：" + JSON.stringify(ent(st, "it_0")?.customSprite || null));
  // ★ 根因回归：ensureNpcCards 每轮对所有实体调 applySpriteBindToEntities，
  //   以前会把「没有形象绑定」的副本实体立绘一并 delete → 连跑 30 拍形象必须在
  let kept = true;
  for (let i = 0; i < 30; i++) {
    const rt = await call("tick", { player: { x: -14, y: 7, facing: 0 } }, st);
    st = rt.state;
    if (ent(st, "it_0")?.customSprite?.image !== "asset:poster1") { kept = false; break; }
  }
  ok(kept, "连跑 30 拍：ensureNpcCards 那一轮不再把副本物件形象洗掉");
  // 清掉形象 → 回退默认画法
  const spec3 = baseSpec([
    { kind: "广告贴纸", type: "dialog", desc: "车窗广告" },
    { kind: "零食推车", type: "loot", desc: "翻找暖水瓶", sprite: "dungeon-weird:images/dungeon/entities/cart.png" },
  ]);
  const r3 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec3, spawns: BASE_SPAWNS }, st);
  st = r3.state;
  ok(!ent(st, "it_0").customSprite, "清掉形象后回退默认画法：" + JSON.stringify(ent(st, "it_0")?.customSprite || null));
  ok(ent(st, "it_1")?.customSprite?.image === "dungeon-weird:images/dungeon/entities/cart.png", "没清的那个不受影响");
  const r4 = await call("tick", { player: { x: -14, y: 7, facing: 0 } }, st);
  ok(!ent(r4.state, "it_0").customSprite, "后续 tick 也不会把清掉的形象再挂回来");
}

/* ══════════════════════════════════════════════════════════════
   ④ 规矩重新编译：物件改成拾取型 → count 规矩重新生效
   ══════════════════════════════════════════════════════════════ */
section("④ 规矩重新编译");
{
  const rules = [{ id: "rule_1", text: "最多只开一个", forbid: "count", limit: 1 }];
  // 进副本时：铜镜是对话型 → count 规矩「没有可开的东西」→ 被丢掉
  const specIn = { ...baseSpec([{ kind: "铜镜", type: "dialog", desc: "蒙尘的铜镜" }], rules), type: "weird", subtype: "weird" };
  let st = await enterDungeon(specIn);
  ok((st.dungeonRules || []).length === 0, "进副本时 count 规矩因为没有载体被丢掉：" + JSON.stringify(st.dungeonRules || []));
  // 副本内把铜镜改成拾取型 → 规矩有了载体
  const spec2 = { ...baseSpec([{ kind: "铜镜", type: "loot", desc: "蒙尘的铜镜" }], rules), type: "weird", subtype: "weird" };
  const r1 = await call("sys_dungeon_apply_edit", { key: KEY, spec: spec2, spawns: BASE_SPAWNS }, st);
  st = r1.state;
  const rc = (st.dungeonRules || []).find((r) => String(r.forbid) === "count");
  ok(!!rc && Number(rc.limit) === 1, "改成拾取型后 count 规矩重新生效：" + JSON.stringify(st.dungeonRules || []));
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 守卫
   ══════════════════════════════════════════════════════════════ */
section("⑤ 守卫");
{
  const initRes = await handle_action("init", {}, {}, context);
  const st0 = initRes.state;
  st0.phase = "playing";
  const r0 = await call("sys_dungeon_apply_edit", { key: KEY, spec: baseSpec([]), spawns: [] }, st0);
  ok(/当前不在副本里/.test(r0.msg), "不在副本里 → 明确回执：" + r0.msg);
  const st = await enterDungeon(baseSpec(BASE_INTERACT));
  const r1 = await call("sys_dungeon_apply_edit", { key: "convoyDungeonOther", spec: baseSpec([]), spawns: [] }, st);
  ok(/不是它/.test(r1.msg), "不是当前副本 → 明确回执：" + r1.msg);
  ok(!!ent(r1.state, "it_0") && String(r1.state.dungeonContext?.spec?.interact?.[0]?.type) === "dialog", "不是当前副本时什么都不动");
}

console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
