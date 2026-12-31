/**
 * 本地直连规则引擎：没有宿主时（vite dev / 直接开 game.html）把 entry.js 当后端跑。
 * 这样 `npm run debug` 打开的页面是**能真打一整局**的，而不是只能看版式的假状态。
 */
import { handle_action } from "../../entry.js";

const ctx: any = { tsApi: null };
let state: any = null;

export async function localBoot(): Promise<any> {
  const r = await handle_action("open", {}, state, ctx);
  state = r && r.state ? r.state : state;
  return state;
}

export async function localSend(action: string, params: any = {}): Promise<any> {
  const r = await handle_action(action, params, state, ctx);
  if (r && r.state) state = r.state;
  return r;
}

export function localState(): any {
  return state;
}
