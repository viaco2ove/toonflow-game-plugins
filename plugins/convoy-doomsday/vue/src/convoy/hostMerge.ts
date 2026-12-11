/**
 * hostMerge.ts —— 宿主回推 → 前端实体的合并规则（纯函数，可单测）
 * =============================================================================
 * ★ 背景（2026-12-11 用户实测「入侵种终于追击了，但头上没有红色感叹号」）：
 *
 *   头顶红色感叹号的**唯一**判据是实体上的 `aiState === "chase"`
 *   （vue/src/headStatus.ts recordHeadBadge：
 *      `const aggro = String(e.aiState || "") === "chase"`）。
 *
 *   而 `mapnpc_` 前缀的实体走「客户端权威覆盖」分支 ——
 *   宿主回推的那份会被**剔除**，再补回客户端自己手里那份**旧快照**。
 *   旧快照里的 `aiState` 是召唤那一刻的 idle → 永远不变 → 没有感叹号。
 *
 *   宿主那份（带正确的 aiState=chase）被丢掉了，所以必须在剔除前把它留下来，
 *   补回时把 **aiState 一并跟宿主**（坐标/血量/存活已经跟了，aiState 漏了）。
 *
 * 本模块把这条规则从 App.vue 的 onHostState 里抽出来，
 * 让「坐标跟宿主」和「aiState 跟宿主」这两件事能被单测锁住。
 */

/** 宿主权威的、客户端权威实体的关键状态字段 */
export interface HostMobSnapshot {
  id: string;
  side: string;
  x: number;
  y: number;
  facing?: number;
  hp?: number;
  maxHp?: number;
  alive?: boolean;
  deathMs?: number | null;
  /** ★ 敌人 AI 状态（idle | chase | return | npc）——「chase」= 有仇恨 → 画感叹号 */
  aiState?: string;
}

/** 客户端权威实体（前端自己 push 的那份） */
export interface ClientEntity {
  id: string;
  side: string;
  x: number;
  y: number;
  facing?: number;
  hp?: number;
  maxHp?: number;
  alive?: boolean;
  deathMs?: number | null;
  aiState?: string;
  [k: string]: any;
}

/**
 * 该实体是否属于「客户端权威、但宿主也在驱动」的敌对怪。
 * ★ 覆盖**所有** mapnpc_ 前缀 —— 面板召唤（mapnpc_pfresh_*）、
 *   30% 新鲜实体（mapnpc_fresh_*）都走这条覆盖分支。
 */
export function isHostDrivenClientMob(id: unknown, side: unknown): boolean {
  return typeof id === "string" && id.startsWith("mapnpc_") && side === "enemy";
}

/**
 * 收集宿主回推里「客户端权威敌对怪」的宿主副本快照。
 * ★ 必须**在剔除 incoming 同 id 实体之前**调用（剔除后就取不到了）。
 */
export function collectHostMobSnapshots(incomingEntities: any[]): Map<string, HostMobSnapshot> {
  const map = new Map<string, HostMobSnapshot>();
  for (const h of incomingEntities || []) {
    if (!h || typeof h.id !== "string") continue;
    if (isHostDrivenClientMob(h.id, h.side)) map.set(h.id, h as HostMobSnapshot);
  }
  return map;
}

/**
 * 把客户端权威实体的**宿主驱动字段**跟宿主对齐。
 * 规则（与 App.vue 的 keptMerged 分支同口径）：
 *   坐标 / 朝向 / 血量 / 存活 / 死亡时间 / **aiState** —— 全部跟宿主。
 *   ★ aiState 是「红色感叹号」的唯一判据，漏了就没有感叹号。
 *   宿主还没有这份实体时（空窗期）原样返回客户端快照。
 *
 * @param e     客户端权威实体（会被就地修改）
 * @param hostM 宿主副本快照（undefined = 宿主还没有它）
 */
export function applyHostMobState(e: ClientEntity, hostM: HostMobSnapshot | undefined): ClientEntity {
  if (!hostM) return e;
  e.x = hostM.x;
  e.y = hostM.y;
  if (hostM.facing != null) e.facing = hostM.facing;
  if (hostM.hp != null) e.hp = hostM.hp;
  if (hostM.maxHp != null) e.maxHp = hostM.maxHp;
  if (hostM.alive != null) e.alive = hostM.alive;
  if (hostM.deathMs != null) e.deathMs = hostM.deathMs;
  // ★ aiState —— 感叹号的唯一判据
  if (hostM.aiState != null) e.aiState = hostM.aiState;
  return e;
}

/** 头顶红色感叹号的判据（与 vue/src/headStatus.ts 保持一致） */
export function isAggro(entity: { aiState?: string } | null | undefined): boolean {
  return String(entity?.aiState || "") === "chase";
}