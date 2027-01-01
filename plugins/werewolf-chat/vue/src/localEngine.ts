/**
 * 本地直连规则引擎：没有宿主时（vite dev / 直接开 game.html）把 entry.js 当后端跑。
 * 这样 `npm run debug` 打开的页面是**能真打一整局**的，而不是只能看版式的假状态。
 *
 * ★ 必须深拷贝返回的 state：引擎是原地改 state 再返回同一个对象，
 *   Vue 的 ref 对同一对象赋值不触发更新 → 计算属性（phase / sheet）会一直停留在旧值，
 *   表现就是「点了「记住了」但身份面板不关」。宿主链路走 postMessage 天然是副本，所以只有本地引擎会踩。
 *
 * ★ --conn：ctx 里补上**真实故事角色**（roles）+ worldName，选人池与立绘才和宿主一致。
 *   角色来自 /__conn/roles（vite 中间件读运行时库），取不到就退回空数组（用内置 10 张牌面）。
 */
import { handle_action } from "../../entry.js";
import { fetchConnRoles, storyFromUrl } from "./connRoles";

const ctx: any = { tsApi: null, roles: [] as any[], worldName: "", worldId: "" };
let state: any = null;
let booted = false;

function clone<T>(v: T): T {
  if (v == null) return v;
  try {
    return structuredClone(v);
  } catch {
    return JSON.parse(JSON.stringify(v)) as T;
  }
}

/** 一次性把故事角色灌进 ctx（--conn 才有；普通 dev 走不到） */
async function ensureCtx() {
  if (booted) return;
  booted = true;
  const story = storyFromUrl();
  if (!story) return;
  ctx.worldName = story;
  const res = await fetchConnRoles(story);
  if (res && Array.isArray(res.roles)) {
    ctx.roles = res.roles;
    ctx.worldId = res.worldId != null ? String(res.worldId) : "";
    // ★ 故事模式的开场背景：宿主里是 ctx.globalBackground，本地 dev 从库里同一列读
    if ((res as any).intro) ctx.globalBackground = (res as any).intro;
  }
}

export async function localBoot(): Promise<any> {
  await ensureCtx();
  const r = await handle_action("open", {}, null, ctx);
  if (r && r.state) state = clone(r.state);
  return state;
}

export async function localSend(action: string, params: any = {}): Promise<any> {
  await ensureCtx();
  const r = await handle_action(action, params, state, ctx);
  if (r && r.state) state = clone(r.state);
  return r ? { ...r, state } : r;
}

export function localState(): any {
  return state;
}
