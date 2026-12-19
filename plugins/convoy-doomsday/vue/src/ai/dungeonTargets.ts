/**
 * dungeonTargets.ts —— 把副本里的交互点/NPC 暴露给 AI（2026-12-18 用户需求）
 * ================================================================
 * 需求：「故事角色被 AI 托管后会自己与副本内的物品、npc 等对象进行交互」。
 *
 * 副本交互点（报纸/广告/食物/饮料/乘客…）**不在服务端实体表里**（只是地图对象层的热点），
 * 所以 AI 既看不见它们、也没法对它们发 interact。
 * 这里用一个模块级注册表把当前副本的交互点交给 AI：
 *   · App.vue 在地图变化时调 setDungeonAiTargets()
 *   · AI 感知（sensor.ts）把它们当 nearby.npcs
 *   · AI 执行（spine.ts）走过去 → 到达后由注册的回调触发真正的交互
 */

/** 副本交互点目标（id 前缀固定，前端/AI 靠它识别） */
export const DUNGEON_PT_PREFIX = "dungeonpt:";

export interface DungeonAiTarget {
  /** dungeonpt:<名字> */
  id: string;
  name: string;
  x: number;
  y: number;
  /** dialog / loot */
  type: string;
  desc: string;
}

let targets: DungeonAiTarget[] = [];

/** 设置当前副本的交互点（App.vue 调用；不在副本里就传空数组） */
export function setDungeonAiTargets(list: DungeonAiTarget[]): void {
  targets = Array.isArray(list) ? list.slice(0, 12) : [];
}

/** 取当前副本的交互点 */
export function getDungeonAiTargets(): DungeonAiTarget[] {
  return targets;
}

/** 是不是副本交互点 id */
export function isDungeonTargetId(id: string | undefined): boolean {
  return !!id && String(id).startsWith(DUNGEON_PT_PREFIX);
}

/** id → 目标对象 */
export function dungeonTargetById(id: string): DungeonAiTarget | null {
  return targets.find((t) => t.id === id) || null;
}

/** ★ 交互触发回调（App.vue 注册）：AI 走到交互点后真正触发一次交互 */
export type DungeonInteractHandler = (t: DungeonAiTarget) => void;
let interactHandler: DungeonInteractHandler | null = null;
export function registerDungeonInteractHandler(fn: DungeonInteractHandler | null): void {
  interactHandler = fn;
}
/** 触发一次交互（AI 走到点了） */
export function fireDungeonInteract(t: DungeonAiTarget): boolean {
  if (!interactHandler) return false;
  try {
    interactHandler(t);
    return true;
  } catch {
    return false;
  }
}
