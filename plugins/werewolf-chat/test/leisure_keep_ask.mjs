/** 回归：正在等玩家发言/投票时点「休闲」，不能把这条抉择吞掉 */
import { handle_action } from "../entry.js";

const ctx = { worldName: "自测牌桌", worldId: "sim", tsApi: null };

function pickAsk(ask) {
  const opts = ask.options || [];
  if (!opts.length) return {};
  const o = opts[Math.floor(Math.random() * opts.length)];
  return { kind: ask.kind, option: o.id };
}

let checked = 0;
let bad = 0;
for (let i = 0; i < 12; i++) {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("set_options", { board: "8p", aiMode: "scripted", pace: "balanced", flow: i % 2 ? "immersive" : "standard" }, state, ctx);
  state = r.state;
  r = await handle_action("start", {}, state, ctx);
  state = r.state;
  r = await handle_action("reveal_ack", {}, state, ctx);
  state = r.state;

  // 跑到第一次「轮到你发言」
  let steps = 0;
  while (steps < 400) {
    steps += 1;
    if (state.phase === "GAME_END") break;
    if (state.pendingAsk && state.pendingAsk.kind === "speech") break;
    if (state.pendingAsk) r = await handle_action("player_action", pickAsk(state.pendingAsk), state, ctx);
    else r = await handle_action("advance", {}, state, ctx);
    state = r.state;
  }
  if (!state.pendingAsk || state.pendingAsk.kind !== "speech") continue;

  checked += 1;
  const before = state.pendingAsk;
  r = await handle_action("player_action", { kind: "leisure", option: "bbq" }, state, ctx);
  const after = r.state;
  const log = (after.log || []).map((x) => x.t).join(" | ");
  const keep = !!after.pendingAsk && after.pendingAsk.kind === "speech";
  const logged = /休闲：点几串/.test(log);
  if (!keep || !logged) {
    bad += 1;
    console.log(`❌ 局${i} keepAsk=${keep} 日志含「休闲：点几串」=${logged} phase=${before.kind}→${after.pendingAsk ? after.pendingAsk.kind : "null"}`);
  }

  // 正常把话讲出去，必须被记进日志
  r = await handle_action("player_action", { kind: "speech", text: "我先听一轮。" }, after, ctx);
  const log2 = (r.state.log || []).map((x) => x.t).join(" | ");
  if (!/你发言：我先听一轮/.test(log2)) {
    bad += 1;
    console.log(`❌ 局${i} 休闲之后发言没进日志`);
  }
}
console.log(`检查 ${checked} 局，异常 ${bad} 处`);
if (!checked) { console.log("没跑到发言轮次，测试无效"); process.exit(1); }
