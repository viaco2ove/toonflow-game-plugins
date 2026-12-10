// questBoardSpawn.ts - 进段任务板刷出（2026-12-08 任务板.md）
//
// 每次进入新路段 30% 概率刷任务板实体；有待交任务且本段无板时保底必刷
// （设计「任意路段的任务板都可以交任务」的可达性补强）。
// 板实体协议 = field-survival 任务板同口径：dialog:"BOARD" + board:true + 名字命中
// BOARD_NAME_RE（任务板/委托板/公告板）→ updateNearBoard / drawQuestBoard / 任务面板全链零改动生效。
// side 用 spectator：不入敌怪猎物名单（中立互斗会打 neutral），板不会被打坏。

/** 进段任务板触发概率（设计定稿 30%） */
export const BOARD_ROLL_P = 0.3;

export function boardEntityId(segKey: string): string {
  return `mapnpc_board_${segKey}`;
}

/** 本段是否已有任务板（实体级判定；switchLevel 会清 mapnpc_*，跨段自然不残留） */
export function segmentHasBoard(state: any): boolean {
  return ((state?.entities || []) as any[]).some(
    (e) => (e as any)?.board === true || String((e as any)?.dialog || "") === "BOARD",
  );
}

/** 是否有「目标达成待交」的任务（保底刷板判据；questView 分组 available/active/done/turned） */
export function hasTurninPending(state: any): boolean {
  const qv = (state as any)?.questView;
  if (!qv || typeof qv !== "object") return false;
  const rows: any[] = [
    ...(Array.isArray(qv.active) ? qv.active : []),
    ...(Array.isArray(qv.done) ? qv.done : []),
    ...(Array.isArray(qv.available) ? qv.available : []),
  ];
  return rows.some((q) => q?.status === "done" || q?.canTurnIn === true);
}

/**
 * 在玩家贴身路肩位置刷一块任务板；同段重复调用幂等。
 * @param at 可选的落点（玩家坐标）。**扣费是 await，await 期间宿主会推新 state 覆盖
 *   引用**——实测：await 后在新 state 里找不到 player 实体 → 板刷不出来（金币白扣）。
 *   所以调用方要在 await **前**捕获玩家坐标，经 at 传进来。
 */
export function spawnSegmentBoard(state: any, segKey: string, at?: { x: number; y: number }): boolean {
  const s = state;
  if (!s || !Array.isArray(s.entities)) return false;
  const id = boardEntityId(segKey);
  if (s.entities.some((e: any) => String(e?.id) === id)) return false;
  if (segmentHasBoard(s)) return false;
  const me = s.entities.find((e: any) => e.side === "player");
  const px = at ? at.x : (me ? me.x : NaN);
  const py = at ? at.y : (me ? me.y : NaN);
  if (!Number.isFinite(px)) return false;
  const bx = Math.max(-60, Math.min(60, px + 3));
  const by = Math.max(-5, Math.min(9, py + 1.5));   // 路肩可走带内
  s.entities.push({
    id,
    side: "spectator",
    name: "任务板",
    displayName: "任务板",
    x: bx, y: by,
    vx: 0, vy: 0,
    hp: 999, maxHp: 999, mp: 0, maxMp: 0,
    exp: 0, expToNext: 0,
    level: 1, atk: 0, def: 0,
    facing: 180, cooldown: 0, alive: true,
    homeX: bx, homeY: by,
    entity_type: "NPC",
    dialog: "BOARD",
    board: true,
    unnamed: false,
    npc_wanders: false,
  } as any);
  return true;
}

/** 进段掷骰入口：30% 刷板；有待交任务且无板 → 保底必刷 */
export function rollSegmentBoard(state: any, segKey: string): boolean {
  if (segmentHasBoard(state)) return false;
  if (Math.random() < BOARD_ROLL_P || hasTurninPending(state)) {
    return spawnSegmentBoard(state, segKey);
  }
  return false;
}

/**
 * ★ 强制刷一块任务板（2026-12-12「召唤任务板」按钮用）：
 *   与 spawnSegmentBoard 的差别：**不查「本段是否已有别的板」**，只按 id 去重。
 *   召唤按钮的语义是「玩家花钱要在路肩立一块板」——若因 await 期间宿主回推带回
 *   一块板就放弃，会出现「金币扣了、板没出现」（实测）。
 *
 *   ★ 落点必须在**交互半径内**（App 的 BOARD_RADIUS_M = 2.8m，靠近才出「📜 任务」按钮）：
 *   旧落点 (+3, +1.5) 距离 3.35m → 玩家花了钱还得再走一步才能用（实测召唤后
 *   nearBoard=null、「📜 任务」按钮不出现）。这里压到 (+1.6, +1.0) ≈ 1.89m，
 *   召唤完立刻可用；x 不再硬夹 ±60（玩家站在段端外侧时夹会把板推离交互半径）。
 */
export function forceSpawnBoard(state: any, segKey: string, at: { x: number; y: number }): boolean {
  const s = state;
  if (!s || !Array.isArray(s.entities)) return false;
  const id = boardEntityId(segKey);
  if (s.entities.some((e: any) => String(e?.id) === id)) return false;   // 同 id 幂等
  const bx = at.x + 1.6;
  const by = Math.max(-5, Math.min(9, at.y + 1.0));   // 路肩可走带内
  s.entities.push({
    id,
    side: "spectator",
    name: "任务板",
    displayName: "任务板",
    x: bx, y: by,
    vx: 0, vy: 0,
    hp: 999, maxHp: 999, mp: 0, maxMp: 0,
    exp: 0, expToNext: 0,
    level: 1, atk: 0, def: 0,
    facing: 180, cooldown: 0, alive: true,
    homeX: bx, homeY: by,
    entity_type: "NPC",
    dialog: "BOARD",
    board: true,
    unnamed: false,
    npc_wanders: false,
  } as any);
  return true;
}

/* ---------- ★ 客户端权威实体账本（2026-12-12「召唤任务板」修复） ---------- */

/**
 * ★ 客户端权威实体账本：任务板/委托目标这类**前端 push 进 state.entities** 的实体，
 *   宿主回推的 state 里没有它们 → 若只靠 prevEntities 回补（prevEntities = 上一次
 *   推来的 state），刚 push 的实体压根不在里面 → 下一拍就被整份替换冲掉
 *   （实测：金币扣了、任务板不上场、按钮闪一下就没）。
 *   账本登记 push 时刻的实体快照，回推时从账本取回并合并进 incoming。
 */
const clientEntityBook = new Map<string, any>();

/** 登记一个客户端权威实体（push 之后调） */
export function registerClientEntity(e: any): void {
  const id = String(e?.id || "");
  if (!id) return;
  clientEntityBook.set(id, e);
}

/** 注销（实体死亡/移除时） */
export function unregisterClientEntity(id: string): void {
  clientEntityBook.delete(String(id || ""));
}

/**
 * 回推合并用：把账本里**宿主 entities 没有**的客户端实体补进 incoming。
 * @param incomingEntities 宿主推来的 entities（原地改写）
 * @param segKey 当前段 key（只保留本段的板/目标，避免旧图串场）
 */
export function mergeClientEntities(incomingEntities: any[], segKey: string): number {
  if (!Array.isArray(incomingEntities) || !clientEntityBook.size) return 0;
  const have = new Set(incomingEntities.map((e: any) => String(e?.id || "")));
  let added = 0;
  for (const [id, e] of clientEntityBook) {
    if (have.has(id)) continue;
    // 只保留本段的（id 里带段 key 的板/目标）+ 载具。
    // ⚠ 段 key 判别要用**分隔符边界**：`mapnpc_board_1` 含 "1"，但 `mapnpc_board_10`
    //   也含 "1" → 用 includes 会把别的段的板带回来（串场）。这里改成：
    //   板 id 形如 mapnpc_board_<segKey>（末尾即段 key），目标 id 形如 mapnpc_qt_<slug>_<segKey>。
    const key = String(segKey || "");
    // ★ 入侵种（2026-12-12）：mapnpc_pfresh_* 不带段 key 后缀，段隔离看实体上的
    //   pfreshSeg 标记（登记时写入）；只回补本段的，别的段的不带回（防串场）。
    if (id.startsWith("mapnpc_pfresh_")) {
      if (!key || e?.pfreshSeg !== key) continue;
      if (e?.alive === false) { clientEntityBook.delete(id); continue; }
      incomingEntities.push(e);
      added += 1;
      continue;
    }
    const isSegScoped =
      id.startsWith("veh_") ||
      (key && (id === `mapnpc_board_${key}` || id.endsWith(`_${key}`)));
    if (!isSegScoped) continue;
    if (e?.alive === false) { clientEntityBook.delete(id); continue; }
    incomingEntities.push(e);
    added += 1;
  }
  return added;
}
