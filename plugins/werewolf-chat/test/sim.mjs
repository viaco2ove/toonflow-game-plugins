/**
 * 无宿主、无模型的整局自测：node test/sim.mjs [局数]
 * 直接 import ../entry.js 驱动 state 机，把所有 pendingAsk 自动作答，检查能否走到 GAME_END。
 */
import { handle_action } from "../entry.js";

const N = Number(process.argv[2] || 20);
const ctx = { worldName: "自测牌桌", worldId: "sim", tsApi: null };

function pickAsk(ask) {
  const opts = ask.options || [];
  if (!opts.length) return {};
  // 发言类随机给一句；其余随机挑一个选项（含 pass / none）
  if (ask.kind === "speech" || ask.kind === "last_words") {
    return { kind: ask.kind, text: "我怀疑 3 号，理由是他改过票。" };
  }
  const o = opts[Math.floor(Math.random() * opts.length)];
  return { kind: ask.kind, option: o.id };
}

async function playOne(i) {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("set_options", { board: ["8p", "9p", "10p", "11p", "12p"][i % 5], aiMode: "scripted", pace: "balanced" }, state, ctx);
  state = r.state;
  r = await handle_action("start", {}, state, ctx);
  state = r.state;

  let steps = 0;
  let asks = 0;
  r = await handle_action("reveal_ack", {}, state, ctx);
  state = r.state;

  while (state.phase !== "GAME_END" && steps < 600) {
    steps += 1;
    if (state.pendingAsk) {
      asks += 1;
      r = await handle_action("player_action", pickAsk(state.pendingAsk), state, ctx);
    } else {
      r = await handle_action("advance", {}, state, ctx);
    }
    if (r.code !== 0) throw new Error(`action 失败 code=${r.code} ${r.message} phase=${state.phase}`);
    state = r.state;
    if (!state.players || !state.players.length) throw new Error("players 丢失");
  }
  if (state.phase !== "GAME_END") throw new Error(`跑不完：phase=${state.phase} day=${state.day} steps=${steps}`);
  const deaths = state.players.filter((p) => !p.alive).length;
  return { steps, asks, days: state.day, winner: state.result.winner, deaths, board: state.board };
}

let ok = 0;
const summary = { wolf: 0, village: 0 };
let totalSteps = 0;
let totalDays = 0;
for (let i = 0; i < N; i++) {
  try {
    const r = await playOne(i);
    ok += 1;
    summary[r.winner] += 1;
    totalSteps += r.steps;
    totalDays += r.days;
    if (i < 3) console.log(`#${i + 1} ${r.board}: 狼胜=${r.winner === "wolf"} 天数=${r.days} 步数=${r.steps} 抉择=${r.asks} 出局=${r.deaths}`);
  } catch (e) {
    console.error(`#${i + 1} 失败：${e.message}`);
    process.exitCode = 1;
  }
}
console.log(`\n完成 ${ok}/${N} 局 | 狼胜 ${summary.wolf} · 好人胜 ${summary.village}`);
console.log(`平均 ${(totalSteps / Math.max(1, ok)).toFixed(1)} 步 / ${(totalDays / Math.max(1, ok)).toFixed(1)} 天`);
