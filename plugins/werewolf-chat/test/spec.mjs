/** 旁观模式（flow=spectate）冒烟：不占座、不出现身份牌、一路不被问到底 */
import { handle_action } from "../entry.js";

const ctx = { worldName: "测试故事", worldId: "spec", globalBackground: "这是一段全球背景。" };

async function run() {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("set_options", { board: "10p", flow: "spectate" }, state, ctx);
  state = r.state;
  r = await handle_action("start", { board: "10p", flow: "spectate" }, state, ctx);
  state = r.state;
  console.log("start phase =", state.phase, "| flow =", state.flow, "| humans =", state.players.filter((p) => p.isHuman).length);

  let asks = 0;
  let guard = 0;
  while (guard++ < 400) {
    state = r.state;
    if (state.pendingAsk) {
      asks++;
      if (asks <= 3) console.log("ASK", state.pendingAsk.kind, "@", state.phase);
      const o = (state.pendingAsk.options || [])[0];
      r = await handle_action("player_action", { kind: state.pendingAsk.kind, option: o ? o.id : "", text: "" }, state, ctx);
      continue;
    }
    if (state.phase === "GAME_END") break;
    r = await handle_action("advance", {}, state, ctx);
  }
  state = r.state;
  console.log("end phase =", state.phase, "| asks =", asks, "| winner =", state.result && state.result.winner);
}

run();
