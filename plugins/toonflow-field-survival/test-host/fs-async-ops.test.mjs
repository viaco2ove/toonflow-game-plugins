/**
 * fs-async-ops.test.mjs —— 野外生存插件：慢命令两段式（受理即回执）端到端
 * ================================================================
 * 覆盖本插件**特有**的慢命令：
 *   · sys_trade_gift / sys_trade_npc_gift —— 送礼判定（LLM 15s）
 *   · sys_sms_speak —— 角色发言（LLM 25s，结果走 groupResult{reqId}）
 *   · sys_agent_run —— 事件脚本 AI 通道（LLM 20~120s，结果走 agentResult{reqId}）
 * 判据：受理必须**毫秒级**返回「已受理：xxx」，真实结论写进 state.pendingOps[opId]，
 *      后台跑完后 status 变成 done/failed（结论写进 response）。
 *
 * 运行：node test-host/fs-async-ops.test.mjs
 */
import { handle_action } from "../entry.js";

let passed = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { passed++; console.log("  ✓ " + msg); }
  else { failures.push(msg); console.log("  ✗ " + msg); }
}
function section(t) { console.log("\n── " + t + " " + "─".repeat(Math.max(0, 50 - t.length))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 慢 agent（1200ms）：模拟 LLM 耗时 */
const agentCalls = [];
const context = {
  roles: [],
  worldName: "黑塔：从超忆症开始成神",
  playerCard: { money: 1000, mp: 100, hp: 100 },
  tsApi: {
    pluginData: {
      get: async (k) => undefined,
      set: async () => {},
    },
    agent: {
      run: async (name, payload) => {
        agentCalls.push(String(name));
        await sleep(1200);
        return { output: { text: "谢谢你的心意。", goods: [], accept: true, line: "多谢" } };
      },
    },
  },
};

async function newState() {
  const initRes = await handle_action("init", {}, {}, context);
  const st = initRes.state;
  st.phase = "playing";
  st.tick = 5;
  st.levelName = "mulberryTown";
  st.playerCard = { money: 1000, mp: 100, hp: 100, items: [{ name: "铜矿石", count: 3 }] };
  st.npcCards = [{ id: "npc_1", name: "老周", side: "ally", hp: 100, maxHp: 100, mp: 30, maxMp: 30, level: 3 }];
  st.entities = [
    { id: "player", name: "主角", side: "player", x: 0, y: 0, alive: true, hp: 100, maxHp: 100 },
    { id: "npc_1", name: "老周", side: "ally", x: 2, y: 0, alive: true, hp: 100, maxHp: 100 },
  ];
  st.items = [{ name: "铜矿石", count: 3 }];
  return st;
}

const call = async (action, params, state) => {
  const t0 = Date.now();
  const r = await handle_action(action, params, state, context);
  return { msg: r.response || "", state: r.state, code: r.code, data: r.data, dt: Date.now() - t0 };
};

/* ══════════════════════════════════════════════════════
   ① sys_trade_gift：送礼判定走两段式
   ══════════════════════════════════════════════════════ */
section("① sys_trade_gift 两段式");
{
  const st = await newState();
  const r = await call("sys_trade_gift", { npcId: "npc_1", name: "铜矿石" }, st);
  ok(/^已受理/.test(r.msg), `受理回执：「${r.msg}」`);
  ok(r.dt < 400, `受理耗时 ${r.dt}ms（远小于 agent 的 1200ms）`);
  ok(r.data && r.data.opId && r.data.accepted === true, `回执带 opId/accepted（opId=${r.data && r.data.opId}）`);
  const rec = (st.pendingOps || {})[r.data.opId];
  ok(!!rec && rec.status === "running", `受理时 pendingOps.status=running（=${rec && rec.status}）`);
  await sleep(2600);
  const rec2 = (st.pendingOps || {})[r.data.opId];
  ok(rec2 && rec2.status !== "running", `后台执行完 status=${rec2 && rec2.status}`);
  ok(rec2 && typeof rec2.response === "string", `结论写进 pendingOps.response（="${(rec2 && rec2.response || "").slice(0, 40)}"）`);
}

/* ══════════════════════════════════════════════════════
   ② sys_agent_run：事件脚本 AI 通道两段式
   ══════════════════════════════════════════════════════ */
section("② sys_agent_run 两段式");
{
  const st = await newState();
  const reqId = "agent_test_1";
  const r = await call("sys_agent_run", { reqId, agentName: "task-speaker-agent", prompt: "写一句话", timeoutMs: 20000 }, st);
  ok(/^已受理/.test(r.msg), `受理回执：「${r.msg}」`);
  ok(r.dt < 400, `受理耗时 ${r.dt}ms`);
  const rec = (st.pendingOps || {})[r.data && r.data.opId];
  ok(!!rec, "pendingOps 已登记");
  await sleep(2600);
  const rec2 = (st.pendingOps || {})[r.data && r.data.opId];
  ok(rec2 && rec2.status !== "running", `后台执行完 status=${rec2 && rec2.status}`);
  const ar = st.agentResult;
  ok(ar && String(ar.reqId) === reqId, `结果写进 state.agentResult{reqId}（reqId=${ar && ar.reqId}）`);
}

/* ══════════════════════════════════════════════════════
   ③ sys_sms_speak：角色发言两段式（结果走 groupResult{reqId}）
   ══════════════════════════════════════════════════════ */
section("③ sys_sms_speak 两段式");
{
  const st = await newState();
  const reqId = "sp_test_1";
  const r = await call("sys_sms_speak", { reqId, roleName: "老周", playerText: "在吗" }, st);
  ok(/^已受理/.test(r.msg), `受理回执：「${r.msg}」`);
  ok(r.dt < 400, `受理耗时 ${r.dt}ms`);
  await sleep(2600);
  const rec = (st.pendingOps || {})[r.data && r.data.opId];
  ok(rec && rec.status !== "running", `后台执行完 status=${rec && rec.status}`);
  const gr = st.groupResult;
  ok(gr && String(gr.reqId) === reqId, `结果写进 state.groupResult{reqId}（reqId=${gr && gr.reqId}）`);
}

/* ══════════════════════════════════════════════════════ */
console.log(`\n${"═".repeat(54)}`);
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  failures.forEach((f) => console.log("  ✗ " + f));
  process.exit(1);
}
console.log("全部通过 ✔");
