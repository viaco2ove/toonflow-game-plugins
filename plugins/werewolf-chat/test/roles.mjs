/** 查 8p 板子的角色构成 + 猎人开枪时「开枪者身份」是否与结束页标签一致 */
import { handle_action } from "../entry.js";

const ctx = { worldName: "自测牌桌", worldId: "sim", tsApi: null };

function pickAsk(ask) {
  const opts = ask.options || [];
  if (!opts.length) return {};
  if (["speech", "last_words", "badge_speech", "pk_speech"].includes(ask.kind)) {
    return { kind: ask.kind, text: "我先听一轮。" };
  }
  const o = opts[Math.floor(Math.random() * opts.length)];
  return { kind: ask.kind, option: o.id };
}

let bad = 0;
let hunterShots = 0;
const roleCount = {};
for (let i = 0; i < 30; i++) {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("set_options", { board: "8p", aiMode: "scripted", pace: "balanced" }, state, ctx);
  state = r.state;
  r = await handle_action("start", {}, state, ctx);
  state = r.state;
  r = await handle_action("reveal_ack", {}, state, ctx);
  state = r.state;

  let steps = 0;
  while (state.phase !== "GAME_END" && steps < 800) {
    steps += 1;
    if (state.pendingAsk) r = await handle_action("player_action", pickAsk(state.pendingAsk), state, ctx);
    else r = await handle_action("advance", {}, state, ctx);
    state = r.state;
  }
  if (state.phase !== "GAME_END") { console.log("跑不完", i); continue; }

  const roles = state.players.map((p) => p.role);
  for (const x of roles) roleCount[x] = (roleCount[x] || 0) + 1;

  // 结束页标签
  const labels = state.players.map((p) => `${p.seat + 1}:${p.roleLabel}`);
  const wolves = roles.filter((x) => x === "werewolf" || x === "white_wolf_king").length;
  const hunters = roles.filter((x) => x === "hunter").length;

  // 日志里所有「猎人 N 号 开枪」
  const shots = (state.log || []).filter((it) => /猎人\s*\d+\s*号\s*开枪/.test(it.t || ""));
  for (const s of shots) {
    hunterShots += 1;
    const m = /猎人\s*(\d+)\s*号/.exec(s.t);
    const seat = Number(m[1]) - 1;
    const p = state.players.find((x) => x.seat === seat);
    if (!p || p.role !== "hunter") {
      bad += 1;
      console.log(`❌ 局${i} 日志「${s.t}」但 ${m[1]} 号实际身份=${p ? p.role : "?"}（结束页标签=${p ? p.roleLabel : "?"}）`);
    }
  }
  if (wolves !== 3 || hunters !== 1) {
    console.log(`⚠ 局${i} 角色构成异常：狼=${wolves} 猎人=${hunters} :: ${labels.join(" ")}`);
  }
}
console.log("角色累计：", JSON.stringify(roleCount));
console.log(`猎人开枪事件 ${hunterShots} 次，其中开枪者不是猎人的 ${bad} 次`);
