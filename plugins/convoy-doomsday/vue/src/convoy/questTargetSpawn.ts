// questTargetSpawn.ts - 任务目标当场生成（2026-12-08 任务栏.md 差异点）
//
// 设计原文：convoy 点击寻路会检测任务对象是否在当前路段，没有就在当前路段直接生成
// （交谈 NPC、护送货物和地点、任务野怪、采集点、钓鱼池）。
//
// 实体协议全部复用存量：
//   talk   → mapnpc_<slug>（side neutral + 名字精确=任务目标 → resolveTalkNpc 当前图名字优先命中；
//            对话走 updateNearChat/sys_chat，talk 计数 noteQuestTalk 名字双向包含）
//   kill   → mapmob_*（宿主只认 mapmob_/localmob_/zone_ 三前缀做 AI/命中结算 → 生成后 bumpLocalMobsEpoch）
//   gather → PICKUP 协议实体（pickupItem=目标名：走近出按钮→确认→sys_item_add 入包→
//            noteQuestGather 计数→实体消失；数量=剩余需求数，钓鱼池同协议换名）
//   arrive/explore/护送目的地 → 段目标 registry（虚拟目的地坐标，questDestinations 兜底分支读它）
// 幂等：同段同目标重复调用不重复 push（id 含 segKey+目标 slug）。

/** 段目标标记 registry：segKey → questId → 虚拟目的地（arrive/explore/escort/gather 落点） */
const segTargetMarks = new Map<string, Map<string, { x: number; y: number; label: string }>>();

export function segTargetMark(segKey: string, questId: string): { x: number; y: number; label: string } | null {
  return segTargetMarks.get(segKey)?.get(String(questId)) || null;
}
function markDest(segKey: string, questId: string, x: number, y: number, label: string): void {
  if (!segTargetMarks.has(segKey)) segTargetMarks.set(segKey, new Map());
  segTargetMarks.get(segKey)!.set(String(questId), { x, y, label });
}

function slug(s: string): string {
  return String(s || "").replace(/[^0-9A-Za-z\u4e00-\u9fa5]+/g, "_").slice(0, 24) || "x";
}
/** 路肩可走带内选点（路段纵向夹 -5..9，横向贴玩家 ±10m） */
function spotAt(me: any, dx: number, dy: number): { x: number; y: number } {
  return {
    x: Math.max(-60, Math.min(60, (me?.x || 0) + dx)),
    y: Math.max(-5, Math.min(9, (me?.y || 0) + dy)),
  };
}
function entityByName(s: any, name: string): any {
  return ((s?.entities || []) as any[]).find(
    (e) => e.alive !== false && String(e.name || "") === String(name || ""),
  );
}
function livingEnemyByName(s: any, name: string): any {
  return ((s?.entities || []) as any[]).find(
    (e) => e.side === "enemy" && e.alive !== false && String(e.name || "").includes(String(name || "")),
  );
}

export interface EnsureResult { spawnedMob: boolean; spawned: string[] }

/** 遍历进行中任务，把不在本段的目标当场生成；返回是否刷了战斗怪（调用方据此 bump epoch） */
export function ensureQuestTargetsInSegment(state: any, segKey: string): EnsureResult {
  const s = state;
  const res: EnsureResult = { spawnedMob: false, spawned: [] };
  if (!s || !Array.isArray(s.entities)) return res;
  const me = s.entities.find((e: any) => e.side === "player");
  if (!me) return res;
  const qv = (s as any).questView;
  const actives: any[] = Array.isArray(qv?.active) ? qv.active : [];
  let seq = 0;
  for (const q of actives) {
    if (q?.status !== "active") continue;
    for (const o of (q.objectives || []) as any[]) {
      const have = Number(o.have || 0);
      const need = Math.max(1, Number(o.need || 1));
      if (have >= need) continue;
      const target = String(o.target || "");
      const kind = String(o.kind || "");
      if (kind === "talk" && target) {
        if (!entityByName(s, target)) {
          const id = `mapnpc_qt_${slug(target)}_${segKey}`;
          if (s.entities.some((e: any) => String(e.id) === id)) continue;
          const p = spotAt(me, 4 + (seq % 3), -2 + (seq % 4));
          seq++;
          s.entities.push({
            id, side: "neutral", name: target, displayName: target,
            x: p.x, y: p.y, vx: 0, vy: 0,
            hp: 200, maxHp: 200, mp: 0, maxMp: 0, exp: 0, expToNext: 0,
            level: Math.max(1, Number(q.level || 1)), atk: 0, def: 0,
            facing: 180, cooldown: 0, alive: true,
            homeX: p.x, homeY: p.y, camp: "neutral",
            entity_type: "NPC", npc_wanders: false, unnamed: false,
          } as any);
          res.spawned.push(`talk:${target}`);
        }
      } else if (kind === "kill" && target) {
        if (!livingEnemyByName(s, target)) {
          const id = `mapmob_qt_${slug(target)}_${segKey}`;
          if (s.entities.some((e: any) => String(e.id) === id)) continue;
          const lv = Math.max(1, Number(q.level || 1));
          const p = spotAt(me, 6 + (seq % 4), -3 + (seq % 5));
          seq++;
          const hp = 30 + lv * 12;
          s.entities.push({
            id, side: "enemy", name: target,
            x: p.x, y: p.y, vx: 0, vy: 0,
            hp, maxHp: hp, mp: 0, maxMp: 0,
            exp: hp, expToNext: 0,
            level: lv, atk: 6 + lv * 2, def: 1 + lv,
            facing: 180, cooldown: 0, alive: true,
            homeX: p.x, homeY: p.y, camp: "hostile",
            bounty: { exp: 10 + lv * 4, money: 6 + lv * 3 },
          } as any);
          res.spawnedMob = true;
          res.spawned.push(`kill:${target}`);
        }
      } else if (kind === "gather" && target) {
        // PICKUP 协议：剩余需求数 = 实体个数（上限 6，采完可再 ensure 补）
        const alivePickups = ((s.entities || []) as any[]).filter(
          (e) => e.alive !== false && String((e as any).pickupItem || "") === target,
        ).length;
        const want = Math.min(6, need - have) - alivePickups;
        for (let i = 0; i < want; i++) {
          const id = `mapnpc_gather_${slug(target)}_${segKey}_${seq}`;
          seq++;
          const p = spotAt(me, 3 + (seq % 6), -4 + (seq % 7));
          s.entities.push({
            id, side: "neutral", name: /鱼|钓|渔/.test(target) ? "钓鱼池" : "采集点",
            displayName: target,
            x: p.x, y: p.y, vx: 0, vy: 0,
            hp: 50, maxHp: 50, mp: 0, maxMp: 0, exp: 0, expToNext: 0,
            level: 1, atk: 0, def: 0, facing: 180, cooldown: 0, alive: true,
            homeX: p.x, homeY: p.y, camp: "neutral",
            entity_type: "NPC", npc_wanders: false, unnamed: true,
            pickupItem: target,
          } as any);
          res.spawned.push(`gather:${target}`);
          if (i === 0) markDest(segKey, q.id, p.x, p.y, target);
        }
      } else if (kind === "arrive" || kind === "explore") {
        // ★ 2026-12-12 修「寻路去错地方」：目的地在**别的图**（带 mapRaw + 有效坐标）的任务
        //   不生成段内假路标——旧逻辑一律 markDest 在段内玩家 8m 外放个假点，寻路会把玩家
        //   引向错误位置（用户点「黑雾路标」寻路被带到段内空点，而非 Mulberry Forest）。
        //   跨图目的地交给 questGoToDest 的跨图分支：切图 → 落地 → 走真实坐标。
        const crossMap = String(o.mapRaw || o.map || "");
        const hasXY = Number.isFinite(Number(o.x)) && Number.isFinite(Number(o.y))
          && (Number(o.x) !== 0 || Number(o.y) !== 0);
        if (crossMap && hasXY) {
          res.spawned.push(`arrive-cross:${q.id}:${crossMap}`);
          continue;
        }
        if (!segTargetMark(segKey, q.id)) {
          const p = spotAt(me, 8, 2);
          markDest(segKey, q.id, p.x, p.y, target || String(q.title || "目的地"));
          res.spawned.push(`arrive:${q.id}`);
        }
      }
    }
    // 护送：货物由宿主接任务时贴身生成；目的地=其 arrive 目标（上面已标记）
  }
  return res;
}
