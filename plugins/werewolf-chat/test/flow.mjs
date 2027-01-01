/** 三种「有玩家坐桌上」的流程模式冒烟：standard / immersive / process 都能一路打到 GAME_END */
import { handle_action } from "../entry.js";

const ctx = { worldName: "测试故事", worldId: "flow" };

async function runFlow(flow) {
  let state = null;
  let r = await handle_action("open", {}, state, ctx);
  state = r.state;
  r = await handle_action("start", { board: "10p", flow }, state, ctx);
  state = r.state;
  let guard = 0;
  let asks = 0;
  let judgeTurns = 0;
  let bursts = 0;
  while (guard++ < 600) {
    state = r.state;
    if (state.phase === "GAME_END") break;
    // 数一数法官报幕与「七嘴八舌」出现的次数
    for (const b of state.queue || []) {
      if (b.kind === "judge" && /你说。$/.test(b.t || "")) judgeTurns++;
      if (b.kind === "judge" && /谁先开口都行|接着说|别停/.test(b.t || "")) bursts++;
    }
    if (state.pendingAsk) {
      asks++;
      const kind = state.pendingAsk.kind;
      if (kind === "speech" || kind === "last_words") {
        r = await handle_action("player_action", { kind, text: "我先听着，1 号你继续。" }, state, ctx);
      } else {
        const o = (state.pendingAsk.options || [])[0];
        r = await handle_action("player_action", { kind, option: o ? o.id : "" }, state, ctx);
      }
      continue;
    }
    r = await handle_action("advance", {}, state, ctx);
  }
  state = r.state;
  console.log(`${flow.padEnd(9)} → ${state.phase} | days=${state.day} | asks=${asks} | 法官点名=${judgeTurns} | 七嘴八舌=${bursts}`);
}

(async () => {
  for (const f of ["standard", "immersive", "process"]) await runFlow(f);
})();
