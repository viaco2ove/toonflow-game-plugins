/**
 * space-invite-affinity.test.mjs —— 空间副本邀请（M3b）+ 好感度（M4）
 * ================================================================
 * 覆盖 md/curr_design/convoy-doomsday/副本/副本设计.详细.md §5.3 / §4.5 的口径：
 *   ① 邀请必须**在空间副本里**才能发（剧情副本 / 主轴上不行）
 *   ② 角色**有拒绝权**：AI 应答 agree=false → 不进副本、好感度不变、回执带婉拒话
 *   ③ 答应 → 生成临时实体进副本（spectator、带 dungeonKey → 离场随副本清理）+ 好感度 +5
 *   ④ 好感度【已定】写插件自己的 convoy_affinity（**不写宿主角色卡**，M5 之前）
 *   ⑤ 关系档位阈值：stranger 0 / acquaintance 15 / friend 40 / partner 70；跨档回执带「关系提升」
 *   ⑥ 变化日志（最近 20 条）；负 delta 不低于 0
 *   ⑦ 退出副本 → 被邀请的临时实体随副本一起清理
 *
 * 运行：node test-host/space-invite-affinity.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

/** agent 应答可编程（测试里按队列吐结果） */
let agentReplyQueue = [];
const agentCalls = [];
const affinityStore = new Map();
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 1000, mp: 100, hp: 100, items: [] },
  tsApi: {
    pluginData: {
      get: async (k) => (k === "convoy_affinity" ? Object.fromEntries(affinityStore) : undefined),
      set: async (k, v) => { if (k === "convoy_affinity") { affinityStore.clear(); for (const [rk, rv] of Object.entries(v || {})) affinityStore.set(rk, rv); } },
    },
    agent: {
      run: async (name, payload) => {
        agentCalls.push(String(name));
        const nxt = agentReplyQueue.shift();
        if (nxt === undefined) return { ok: false, error: "no queued reply" };
        await new Promise((r) => setTimeout(r, 1200));   // 模拟 LLM 延迟
        return { ok: true, output: { text: JSON.stringify(nxt) } };
      },
    },
  },
};

async function newState() {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 10;
  st.levelName = "convoySpacecockpit_v1";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, vx: 0, vy: 0, hp: 100, maxHp: 100, atk: 10, level: 1, facing: 0, cooldown: 0, alive: true, mapName: "convoySpacecockpit_v1" },
  ];
  st.partyIds = [];
  st.aiManagedIds = [];
  st.npcCards = [
    { id: "npc_7", name: "老周", side: "ally", hp: 100, maxHp: 100, level: 3, traits: "沉默寡言的拾荒者", x: 0, y: 0, onMap: false },
    { id: "npc_8", name: "小铃铛", side: "ally", hp: 80, maxHp: 80, level: 2, traits: "活泼好动", x: 0, y: 0, onMap: false },
  ];
  return st;
}

/** 直接注入一个空间副本上下文（绕过 enter，聚焦邀请/好感度逻辑本身） */
function withSpaceCtx(st) {
  st.dungeonContext = {
    key: "convoySpacecockpit_v1",
    kind: "space",
    title: "皮卡·驾驶舱",
    spec: { title: "皮卡·驾驶舱", desc: "落满灰的方向盘与油渍抹布。" },
    enteredAt: Date.now(),
    returnPoint: { fromLevel: "convoySeg3", fromX: 50, fromY: 5, vehicles: [], segKey: "3", enteredAt: Date.now() },
  };
  st.dungeonProgress = { kills: 0, chests: 0 };
  return st;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code, data: r.data };
};

/* ══════════════════════════════════════════════════════════════
   ① 邀请必须在空间副本里发
   （sys_space_invite 是两段式 → 校验也在后台跑，结论经 pendingOps 回推；
     校验在 agent 调用**之前** → 不会白烧一次 LLM）
   ══════════════════════════════════════════════════════════════ */
section("① 邀请入口限制");
{
  const st = await newState();
  const r = await call("sys_space_invite", { roleId: "npc_7" }, st);
  ok(r.data && r.data.accepted === true, "两段式受理");
  await new Promise((res) => setTimeout(res, 800));
  const rec = (st.pendingOps || {})[r.data.opId];
  ok(rec && rec.status === "done" && /要先进入一个空间副本/.test(rec?.response || ""),
    "不在空间副本里 → 校验拒绝（结论：" + (rec?.response || "") + "）");
  ok(agentCalls.length === 0, "校验拒绝**没有**白烧一次 LLM（agent 调用 " + agentCalls.length + " 次）");

  // 走剧情副本上下文也不行
  const st2 = await newState();
  st2.dungeonContext = { key: "convoyDungeon1", kind: "story", title: "塌方地窖", spec: {}, enteredAt: Date.now(), returnPoint: {} };
  const r2 = await call("sys_space_invite", { roleId: "npc_7" }, st2);
  await new Promise((res) => setTimeout(res, 800));
  const rec2 = (st2.pendingOps || {})[r2.data.opId];
  ok(/要先进入一个空间副本/.test(rec2?.response || ""), "剧情副本里也不能邀请（只有空间副本可以）");
  ok(agentCalls.length === 0, "依旧没有烧 LLM（" + agentCalls.length + " 次）");
}

/* ══════════════════════════════════════════════════════════════
   ② 角色有拒绝权
   ══════════════════════════════════════════════════════════════ */
section("② 婉拒（拒绝权）");
{
  agentReplyQueue = [{ agree: false, reply: "车里太闷了，我就在外面等你。" }];
  const st = withSpaceCtx(await newState());
  const t0 = Date.now();
  const r = await call("sys_space_invite", { roleId: "npc_7" }, st);
  ok(r.data && r.data.accepted === true, "两段式受理（accepted=true）");
  ok(/^已受理/.test(r.msg), "受理回执：" + r.msg);
  ok(Date.now() - t0 < 400, `受理毫秒级（${Date.now() - t0}ms，agent 实际 1200ms）`);
  // 等后台结论写回 pendingOps
  await new Promise((res) => setTimeout(res, 2200));
  const rec = (st.pendingOps || {})[r.data.opId];
  ok(rec && rec.status === "done", "后台执行完 status=done");
  ok(/婉拒/.test(rec?.response || ""), "结论带婉拒：" + rec?.response);
  ok(/车里太闷了/.test(rec?.response || ""), "回执带角色的婉拒话（拒绝权的体现）");
  ok(!st.entities.some((e) => String(e.id).startsWith("spaceguest_")), "婉拒 → 没有实体进副本");
  ok(affinityStore.size === 0 || !(affinityStore.get("npc_7")), "婉拒 → 好感度不变");
}

/* ══════════════════════════════════════════════════════════════
   ③ 答应 → 临时实体进副本 + 好感度 +5
   ══════════════════════════════════════════════════════════════ */
section("③ 答应邀请");
{
  agentReplyQueue = [{ agree: true, reply: "走吧，正好想找个地方歇脚。" }];
  const st = withSpaceCtx(await newState());
  const r = await call("sys_space_invite", { roleId: "npc_7" }, st);
  await new Promise((res) => setTimeout(res, 2200));
  const rec = (st.pendingOps || {})[r.data.opId];
  ok(rec && rec.status === "done" && /接受了邀请|歇脚/.test(rec?.response || ""), "结论：" + rec?.response);
  const guest = st.entities.find((e) => String(e.id).startsWith("spaceguest_"));
  ok(!!guest, "答应了 → 临时实体进了副本");
  ok(guest && guest.side === "spectator", "临时实体阵营 spectator（不参战）");
  ok(guest && guest.dungeonKey === "convoySpacecockpit_v1", "带 dungeonKey（离场随副本清理）");
  ok(guest && Math.abs(guest.x - 1.5) < 0.01 && guest.y === 0, "落在玩家身边");
  const aff = affinityStore.get("npc_7");
  ok(aff && aff.value === 5, "好感度 +5（" + (aff && aff.value) + "）");
  ok(aff && aff.relation === "stranger", "5 分还是 stranger 档");
  ok(aff && Array.isArray(aff.log) && aff.log.length === 1 && aff.log[0].reason === "接受空间邀请", "变化日志记了原因");
}

/* ══════════════════════════════════════════════════════════════
   ④ 好感度档位与跨档提示
   ══════════════════════════════════════════════════════════════ */
section("④ 关系档位");
{
  // 12 → +5 = 17 跨到 acquaintance
  affinityStore.set("npc_7", { value: 12, relation: "stranger", lastChangeAt: 0, log: [] });
  const st = await newState();
  const r = await call("sys_affinity_change", { roleId: "npc_7", delta: 5, reason: "递了一瓶水" }, st);
  ok(/关系提升/.test(r.msg), "跨档提示：" + r.msg);
  const aff = affinityStore.get("npc_7");
  ok(aff.value === 17 && aff.relation === "acquaintance", "17 分 = acquaintance（" + aff.relation + "）");

  // 38 → +5 = 43 跨 friend
  affinityStore.set("npc_7", { value: 38, relation: "acquaintance", lastChangeAt: 0, log: [] });
  const r2 = await call("sys_affinity_change", { roleId: "npc_7", delta: 5, reason: "一起修车" }, st);
  const aff2 = affinityStore.get("npc_7");
  ok(aff2.value === 43 && aff2.relation === "friend" && /关系提升/.test(r2.msg), "43 分 = friend");

  // 68 → +5 = 73 跨 partner（最高档）
  affinityStore.set("npc_7", { value: 68, relation: "friend", lastChangeAt: 0, log: [] });
  const r3 = await call("sys_affinity_change", { roleId: "npc_7", delta: 5, reason: "约会" }, st);
  const aff3 = affinityStore.get("npc_7");
  ok(aff3.value === 73 && aff3.relation === "partner", "73 分 = partner（最高档）");

  // 负 delta & 不低于 0
  const r4 = await call("sys_affinity_change", { roleId: "npc_7", delta: -10, reason: "吵了一架" }, st);
  const aff4 = affinityStore.get("npc_7");
  ok(aff4.value === 63 && aff4.relation === "friend", "扣分后回落 friend（" + aff4.value + "）");
  affinityStore.set("npc_8", { value: 3, relation: "stranger", lastChangeAt: 0, log: [] });
  await call("sys_affinity_change", { roleId: "npc_8", delta: -99, reason: "大吵" }, st);
  ok(affinityStore.get("npc_8").value === 0, "好感度**不低于 0**（实际 " + affinityStore.get("npc_8").value + "）");

  // 日志最多 20 条
  for (let i = 0; i < 25; i++) await call("sys_affinity_change", { roleId: "npc_8", delta: 0.001, reason: `互动${i}` }, st);
  ok(affinityStore.get("npc_8").log.length <= 20, "日志封顶 20 条（实际 " + affinityStore.get("npc_8").log.length + "）");
}

/* ══════════════════════════════════════════════════════════════
   ⑤ 好感度查询 + 只写插件存储（不碰宿主角色卡）
   ══════════════════════════════════════════════════════════════ */
/* ══════════════════════════════════════════════════════════════
   ⑤ 好感度查询 + M5：writeback 带出角色卡补丁
   ══════════════════════════════════════════════════════════════ */
section("⑤ 查询与 M5 角色卡补丁");
{
  // 先把表置成已知状态再查（前面的段落动过它）
  affinityStore.clear();
  affinityStore.set("npc_7", { value: 73, relation: "partner", lastChangeAt: 0, log: [] });
  affinityStore.set("npc_8", { value: 0, relation: "stranger", lastChangeAt: 0, log: [] });
  const st = await newState();
  const r = await call("sys_affinity_query", {}, st);
  const table = JSON.parse(r.msg || "{}");
  ok(typeof table === "object", "查询返回好感度表");
  ok(table.npc_7 && table.npc_7.value === 73 && table.npc_7.relation === "partner", "表里有 npc_7（73·partner）");
  ok(table.npc_8 && table.npc_8.value === 0, "表里有 npc_8（0）");

  // ★ M5：好感度变动时，state.writeback.npcParameterPatches 带出角色卡补丁
  //   （宿主 PluginStateExecutor 消费它 → 按 id/name 匹配 state.npcs 写 parameterCardJson；
  //     本测试在插件层，断言「补丁被正确塞进 writeback」这一半）
  const r2 = await call("sys_affinity_change", { roleId: "npc_7", delta: 2, reason: "M5 同步" }, st);
  const wb = st.writeback;
  ok(wb && Array.isArray(wb.npcParameterPatches) && wb.npcParameterPatches.length >= 1, "writeback.npcParameterPatches 已带补丁");
  const patch = wb?.npcParameterPatches?.find((x) => x.roleId === "npc_7");
  ok(!!patch, "补丁带 roleId=npc_7");
  ok(patch && patch.patch && patch.patch.affinity === 75 && patch.patch.affinityRelation === "partner", "补丁字段：affinity=75 / affinityRelation=partner（" + JSON.stringify(patch && patch.patch) + "）");
  ok(/好感度 \+2 → 75/.test(r2.msg), "回执：" + r2.msg);

  // 【已定口径】插件存储（convoy_affinity）是权威、宿主不回写 → 角色卡对象上**不直接挂**字段，
  // 只有经宿主消费 writeback 后才会出现在 parameterCardJson 里
  const c = st.npcCards.find((x) => x.id === "npc_7");
  ok(c && c.affinity === undefined, "插件层不直接改宿主角色卡对象（走 writeback 通道）");
}

/* ══════════════════════════════════════════════════════════════
   ⑥ 退出空间副本 → 被邀请的临时实体随副本清理
   ══════════════════════════════════════════════════════════════ */
section("⑥ 退出时清理被邀请者");
{
  agentReplyQueue = [{ agree: true, reply: "走吧。" }];
  const st = withSpaceCtx(await newState());
  await call("sys_space_invite", { roleId: "npc_7" }, st);
  await new Promise((res) => setTimeout(res, 2200));
  ok(st.entities.some((e) => String(e.id).startsWith("spaceguest_")), "客人已进场");
  const r = await call("sys_dungeon_exit", {}, st);
  ok(/已离开副本/.test(r.msg), "退出副本");
  ok(!st.entities.some((e) => String(e.id).startsWith("spaceguest_")), "客人离场即销毁（不带走）");
  ok(st.levelName === "convoySeg3", "回到原路段");
}

/* ══════════════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
