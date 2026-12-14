/**
 * summon-ai-untoggle.test.mjs —— 2026-12-14 用户报的两个问题
 * =========================================================
 * ① 「组队的角色 召唤不成功」：
 *    召唤落点必须用**前端上报的实时位姿**（params.player），而不是滞后的宿主 player 镜像。
 *    构造：宿主 player 实体在 (0,0)，前端上报位姿在 (100,100) → 召唤后角色必须落在 (100,100) 附近。
 * ② 「AI 托管勾选无法取消」：
 *    宿主侧 unmanage 必须把角色从**角色级名单 s.aiManagedIds** 里摘掉（卡片勾选状态由它派生）。
 *
 * 运行：node test-host/summon-ai-untoggle.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 52 - t.length))); }

const pluginDataStore = new Map();
const context = {
  roles: [],
  worldName: "末哥超凡公路之诡异降临",
  playerCard: { money: 1000, mp: 100, hp: 100 },
  tsApi: {
    pluginData: {
      get: async (k) => pluginDataStore.get(k),
      set: async (k, v) => { pluginDataStore.set(k, v); },
    },
  },
};

async function newState() {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 10;
  st.levelName = "convoySeg2";
  st.entities = [
    { id: "player", name: "陈野", side: "player", x: 0, y: 0, facing: 0, alive: true, hp: 100, maxHp: 100 },
    { id: "npc_2", name: "铁狮", side: "ally", x: -38, y: 5, alive: true, hp: 2200, maxHp: 2200 },
  ];
  st.partyIds = ["npc_2"];
  st.aiManagedIds = [];
  return st;
}

const call = async (action, params, state) => {
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code };
};

/* ══════════════════════════════════════════════════════
   ① 召唤落点用前端上报位姿
   ══════════════════════════════════════════════════════ */
section("① 召唤落点用实时上报位姿");
{
  const st = await newState();
  const before = { x: st.entities.find((e) => e.id === "npc_2").x, y: st.entities.find((e) => e.id === "npc_2").y };
  // 前端上报玩家在 (100, 100)（宿主镜像还停在 (0,0)）
  const r = await call("sys_party", { roleId: "npc_2", follow: false, summon: true, player: { x: 100, y: 100 } }, st);
  const e = r.state.entities.find((x) => x.id === "npc_2");
  const d = Math.hypot(e.x - 100, e.y - 100);
  ok(/已召唤/.test(r.msg), "回执：" + r.msg);
  ok(Math.hypot(e.x - before.x, e.y - before.y) > 1, `角色被移动了（${before.x},${before.y} → ${e.x.toFixed(1)},${e.y.toFixed(1)}）`);
  ok(d <= 6, `落点在上报位姿 (100,100) 附近（偏差 ${d.toFixed(1)}m ≤ 6m）`);
  ok(Math.hypot(e.x - 0, e.y - 0) > 20, "落点**不是**滞后的宿主镜像 (0,0)");
}

/* ══════════════════════════════════════════════════════
   ①b 不带上报位姿时回退宿主镜像（向后兼容）
   ══════════════════════════════════════════════════════ */
section("①b 无上报位姿 → 回退宿主镜像");
{
  const st = await newState();
  const r = await call("sys_party", { roleId: "npc_2", follow: false, summon: true }, st);
  const e = r.state.entities.find((x) => x.id === "npc_2");
  const d = Math.hypot(e.x - 0, e.y - 0);
  ok(d <= 6, `回退落点贴着宿主镜像 (0,0)（偏差 ${d.toFixed(1)}m）`);
}

/* ══════════════════════════════════════════════════════
   ② AI 托管取消：unmanage 清角色级名单
   ══════════════════════════════════════════════════════ */
section("② AI 托管取消清角色级名单");
{
  const st = await newState();
  st.aiManagedIds = ["npc_2"];
  st.entities.find((e) => e.id === "npc_2")._aiManaged = true;
  const r = await call("ai_command", { roleId: "npc_2", action: "unmanage" }, st);
  ok(!r.state.aiManagedIds.includes("npc_2"), "unmanage 后 aiManagedIds 不含该角色：" + JSON.stringify(r.state.aiManagedIds));
  const e = r.state.entities.find((x) => x.id === "npc_2");
  ok(!e._aiManaged, "实体镜像 _aiManaged 已清除");
  // 再托管 → 名单恢复
  const r2 = await call("ai_command", { roleId: "npc_2", action: "_mark_managed" }, r.state);
  ok(r2.state.aiManagedIds.includes("npc_2"), "_mark_managed 后名单恢复：" + JSON.stringify(r2.state.aiManagedIds));
}

/* ══════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(56)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
