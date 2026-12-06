// questBoardSpawn.ts - 进段任务板刷出（2026-12-08 任务栏.md）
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

/** 在玩家贴身路肩位置刷一块任务板；同段重复调用幂等 */
export function spawnSegmentBoard(state: any, segKey: string): boolean {
  const s = state;
  if (!s || !Array.isArray(s.entities)) return false;
  const id = boardEntityId(segKey);
  if (s.entities.some((e: any) => String(e?.id) === id)) return false;
  if (segmentHasBoard(s)) return false;
  const me = s.entities.find((e: any) => e.side === "player");
  if (!me) return false;
  const bx = Math.max(-60, Math.min(60, me.x + 3));
  const by = Math.max(-5, Math.min(9, me.y + 1.5));   // 路肩可走带内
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
