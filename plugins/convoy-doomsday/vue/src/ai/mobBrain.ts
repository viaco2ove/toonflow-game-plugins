/**
 * ai/mobBrain.ts — 野怪效用打分器（Step 1：只读，不驱动任何实体）
 * ====================================================================
 * 目标：让野怪和队友 AI（vue/src/ai）共享同一套「感知 → 打分 → 选动作」语言，
 *       但决策完全本地数学（0 token、0 LLM），不碰权威层。
 *
 * ★ 权威边界（2026-12-01 设计定稿，见会话讨论）：
 *   - 本文件只计算、只记录，绝不改 entity 坐标/血量，绝不 sendTick；
 *   - 位置与伤害的权威仍在 entry.ts（宿主）；后续 Step 2 才把「意图」经
 *     ai_command 通道下发，且宿主需加 aiOwner 闸门防止双重驱动；
 *   - 本步骤先让调试面板看到「每只怪在想什么」，验证打分公式与权重手感。
 *
 * 打分模型（效用 AI / Utility AI）：
 *   每只怪每拍对 4 个候选动作打分，取最高者作为「当前意图」：
 *     chase  —— 直线追击最近目标（对应现有 idle→chase 语义）
 *     flank  —— 包抄：目标正被其他友军近战缠住时，绕到目标背后夹击
 *     retreat —— 撤退：自身血量危急或被多目标包围时脱离
 *     focus  —— 集火：放弃最近目标，转打全场血量最低的目标（配合队友击杀）
 *   所有分数 0~100，只做浮点乘加，无寻路、无 IO。
 *
 * 权重全部集中在 MOB_WEIGHTS / MOB_THRESHOLDS，Step 3 会被面板热调。
 */

import { ref } from "vue";
import { sendTick } from "../bridge";
import type { Entity, GameState } from "../types";

/* ============================================================
   可调参数（Step 3 面板热调的目标字段）
   ============================================================ */

/** 候选动作类型 */
export type MobIntentType = "chase" | "flank" | "retreat" | "focus";

/** 效用权重（与 entry.ts 的距离常量同口径：MOB_DETECT_M=4 / MOB_ATK_M=1.0 等） */
export const MOB_WEIGHTS = {
  /** chase：贴身欲望基础分 */
  chaseBase: 55,
  /** chase：每远离目标 1 米扣的分 */
  chaseDistPenalty: 9,
  /** flank：目标被其他盟友缠住时的包抄加成 */
  flankEngagedBonus: 40,
  /** flank：包抄适用距离窗口（太近没必要绕，太远绕过去黄花菜凉了） */
  flankMinM: 2,
  flankMaxM: 6,
  /** retreat：血量危急（<30%）触发分 */
  retreatHpScore: 70,
  /** retreat：被围（≥3 个可打目标）时的额外分 */
  retreatSurroundBonus: 25,
  /** focus：全场最低血目标低于该比例时，集火分起步 */
  focusHpRatio: 0.4,
  focusBase: 45,
  /** focus：目标血量每比「最低血目标」高 10%，集火欲望衰减 */
  focusDecay: 8,
} as const;

/** 硬阈值（不参与权重调节的硬规则） */
export const MOB_THRESHOLDS = {
  /** 探测半径（米）——与 entry.ts MOB_DETECT_M 同值，保持口径一致
   *  ★ 2026-12-11 用户明确要求改回 **4**（game.md 原文口径）。
   *    进段后长时间无追击的根因在启动链路延迟，不在探测半径。 */
  detectM: 4,
  /** 近战攻击距离（米）——与 entry.ts MOB_ATK_M 同值
   *  ★ 2026-12-12：1.0 → 2.0（路面有阻挡树，怪被挡在 1.2~1.8m 就够不到 1m 出手线） */
  atkM: 2.0,
  /** 血量危急线（百分比） */
  criticalHpPct: 30,
  /** 被围判定：可打目标数 ≥ 该值视为被包围 */
  surroundedCount: 3,
  /** 巢点半径（米）——与 entry.ts MOB_LEASH_R_M 同值；离巢太远时 retreat 强制拉满 */
  leashM: 4,
} as const;

/* ★ 2026-12-11 召唤怪纳入追击判断池：
 *   召唤怪（fresh/mapnpc_pfresh_）就是被召唤出来的敌对野怪——发现目标就持续追击，
 *   没有「巢点/归位」「跟随玩家」这类宠物行为。玩家步行走远后，固定巢点 + 三重半径
 *   （离玩家 >detectM chase=0 不发意图 / 离召唤点 >leashM*2 retreat+20 / 离巢 >4m 内置
 *   FSM 归位）叠加 = 用户实测「同名两只召唤怪，一只追击一只站桩不动」。
 *   修法：探测半径放宽 + chase 保底分（下面两常量）+ noRetreat；无目标时原地活动。 */
/** 召唤怪探测半径（米）：步行走远也在感知范围内，持续追击
 *  ★ 2026-12-11 与宿主 MOB_SUMMON_LEASH_M(18) 对齐：
 *   前端探测半径必须 == 宿主放弃追击的距离，否则两头不一致 ——
 *   前端在 30m 仍发 chase 意图，宿主 18m 已放手 → 怪被反复拉回 chase，
 *   表现为「脱离追击范围依然狂追用户」（用户实测：被逼进下个路段）。
 *   探测半径只管「发不发意图」，宿主放手后怪转入原地游荡。 */
export const MOB_SUMMON_DETECT_M = 18;
/** 召唤怪 chase 保底分：压过距离惩罚（55-(d-2)×9 在 ~8m 就衰减到 0）与 retreat 加成 */
export const MOB_SUMMON_CHASE_FLOOR = 40;
/** 召唤怪识别：面板召唤/30% 新鲜实体 */
export function isSummonedMob(m: { id?: string; fresh?: boolean }): boolean {
  return m.fresh === true || String(m.id || "").startsWith("mapnpc_pfresh_");
}

/* ============================================================
   意图快照（调试面板消费）
   ============================================================ */

/** 单只怪的意图快照 */
export interface MobIntent {
  mobId: string;
  name: string;
  /** 四个候选分（0~100，保留 1 位小数） */
  scores: Record<MobIntentType, number>;
  /** 当前最高分动作 */
  best: MobIntentType;
  /** 选中的目标实体 id（chase/focus 有值） */
  targetId?: string;
  targetName?: string;
  /** flank 时的理想包抄点（目标背后 1.5m，供 Step 2 下发用；本步只展示） */
  flankPoint?: { x: number; y: number };
  /** 与目标距离（米） */
  distM?: number;
  /** 自身血量百分比 */
  hpPct: number;
  /** 离巢距离（米） */
  distHomeM?: number;
  updatedAt: number;
}

/** 全场快照（mobId → 意图），Vue ref 供面板响应式读取 */
const intentSnapshot = ref<Record<string, MobIntent>>({});
/** 更新节流：打分每拍都跑（便宜），ref 触发 UI 每 200ms 一次即可 */
let lastPublishAt = 0;

/** 调试面板/外部读取快照（只读） */
export function getMobIntentSnapshot() {
  return intentSnapshot;
}

/** 诊断用：清空快照（切图时调用，防残留旧图怪） */
export function clearMobIntents(): void {
  intentSnapshot.value = {};
}

/* ============================================================
   打分核心（纯函数，可单测）
   ============================================================ */

interface MobScoreInput {
  mob: Entity;
  /** 可打目标（玩家 + 存活 ally），按距离升序 */
  preyList: Array<Entity & { distM: number }>;
  /** 全场存活 prey 的最低血量比例 */
  lowestPreyHpRatio: number;
  /** 最低血 prey 的 id */
  lowestPreyId?: string;
  /** 巢点 */
  home: { x: number; y: number };
  /** ★ 2026-12-11 探测半径覆盖（召唤怪放宽，默认 T.detectM） */
  detectM?: number;
  /** ★ 2026-12-11 chase 保底分（召唤怪用：距离惩罚再大也要追玩家） */
  chaseFloor?: number;
  /** ★ 2026-12-11 禁用撤退意图（召唤类野怪是战斗单位不搞撤退游荡；且探测放宽到 30m 后
   *  「被围 preyList≥3」会因玩家+盟友误判频发） */
  noRetreat?: boolean;
}

/**
 * 对一只怪打 4 个分。纯函数：不读全局、不改输入。
 * 返回 scores（未取整，调用方负责展示精度）。
 */
export function scoreMobActions(input: MobScoreInput): {
  scores: Record<MobIntentType, number>;
  bestTarget?: Entity & { distM: number };
  flankPoint?: { x: number; y: number };
} {
  const { mob, preyList, home } = input;
  const W = MOB_WEIGHTS;
  const T = MOB_THRESHOLDS;
  // ★ 2026-12-11：探测半径/保底分覆盖（召唤怪传入，普通怪 undefined 走默认）
  const detectM = input.detectM ?? T.detectM;

  const hpPct = mob.maxHp > 0 ? (mob.hp / mob.maxHp) * 100 : 100;
  const distHomeM = Math.hypot(mob.x - home.x, mob.y - home.y);
  const nearest = preyList[0];

  /* --- chase：贴身欲望 ------------------------------------
     基础分 - 距离惩罚；目标超出探测半径 → 0（沿用 game.md 口径）
     ★ 召唤怪有保底分：chaseFloor > 基础分时取保底（距离再远也追玩家） */
  let chase = 0;
  if (nearest && nearest.distM <= detectM) {
    chase = Math.max(0, W.chaseBase - (nearest.distM - T.atkM) * W.chaseDistPenalty);
    if (input.chaseFloor != null) chase = Math.max(input.chaseFloor, chase);
  }

  /* --- flank：包抄 ----------------------------------------
     依赖「目标身边已缠着几个其他怪」的 engager 计数，需要全场视野，
     放在 tickMobBrains 里计算后注入（scoreMobActions 保持单怪纯函数）。 */

  /* --- retreat：撤退 --------------------------------------
     血量危急 / 被围 / 离巢过远（归位冲动）。被围和危急可叠加。
     ★ 召唤类野怪（noRetreat）不撤退——它们是战斗单位，不搞游荡野怪的脱离行为。 */
  let retreat = 0;
  if (hpPct < T.criticalHpPct) retreat += W.retreatHpScore * (1 - hpPct / T.criticalHpPct) + 10;
  if (preyList.length >= T.surroundedCount) retreat += W.retreatSurroundBonus;
  if (distHomeM > T.leashM * 2) retreat += 20; // 脱巢太远 → 想回家
  if (input.noRetreat) retreat = 0;

  /* --- focus：集火 ----------------------------------------
     全场有残血目标（<40%）且自己够得着 → 放弃最近打最残。 */
  let focus = 0;
  let focusTarget: Entity | undefined;
  if (input.lowestPreyHpRatio < W.focusHpRatio) {
    const low = preyList.find((p) => p.id === input.lowestPreyId);
    if (low && low.distM <= detectM) {
      focusTarget = low;
      const gap = hpPct > 0 ? Math.max(0, (low.hp / low.maxHp) - input.lowestPreyHpRatio) : 0;
      focus = Math.max(0, W.focusBase - gap * 100 * (W.focusDecay / 10));
    }
  }

  const scores: Record<MobIntentType, number> = { chase, flank: 0, retreat, focus };
  return { scores, bestTarget: (focus ? focusTarget : nearest) as Entity & { distM: number } };
}

/* ============================================================
   每拍入口（localTick 调用；只读不改 state）
   ============================================================ */

/** 打分节流：100ms 一拍全跑太密，200ms 一次（2026-12-11 由 500ms 压缩）——
 *  ★ 修「进段后很长时间没有任何追击行为」：首次意图下发延迟 =
 *    打分节流 + 宿主处理。500ms 让怪落地后要等半秒才有第一个意图；
 *    200ms 配合进段加速窗（App.vue segBoostUntil）把启动压到亚秒级。
 *    CPU 代价可忽略（打分是 O(怪数) 的距离计算）。 */
const SCORE_INTERVAL_TICKS = 2;
let tickCounter = 0;

/**
 * 推进野怪打分。在 App.vue localTick 的 s.tick 自增之后调用。
 * ★ 只读：不修改任何 entity 字段，不发送任何命令。
 */
export function tickMobBrains(state: GameState): void {
  tickCounter++;
  if (tickCounter % SCORE_INTERVAL_TICKS !== 0) return;

  const entities = state.entities || [];
  const player = entities.find((e) => e.side === "player" && e.alive !== false);
  const preyAll = entities.filter(
    (e) => (e.side === "player" || e.side === "ally") && e.alive !== false,
  );

  const next: Record<string, MobIntent> = {};
  const now = Date.now();

  // 全场最低血目标（focus 判据用）
  let lowestRatio = 1;
  let lowestId: string | undefined;
  for (const p of preyAll) {
    const r = p.maxHp > 0 ? p.hp / p.maxHp : 1;
    if (r < lowestRatio) { lowestRatio = r; lowestId = p.id; }
  }

  for (const mob of entities) {
    if (mob.side !== "enemy" || mob.alive === false) continue;
    // 站桩假人不参与（与宿主 dummyMode==="stand" 跳过分支对齐）
    const anyMob = mob as any;
    if (anyMob.trainingDummy === true && String(anyMob.dummyMode || "") === "stand") continue;

    // ★ 2026-12-11 召唤怪：探测半径/保底分放宽 + 禁撤退（见顶部常量注释）。
    //   注意：不把 home 改成玩家位置——召唤怪没有「跟随玩家」行为，
    //   无目标时就在原地活动；noRetreat 已让巢点距离不参与打分。
    const summoned = isSummonedMob(mob);
    const detectM = summoned ? MOB_SUMMON_DETECT_M : MOB_THRESHOLDS.detectM;
    const home = { x: Number(anyMob.homeX ?? mob.x), y: Number(anyMob.homeY ?? mob.y) };

    const preyList = preyAll
      .map((p) => ({ ...p, distM: Math.hypot(p.x - mob.x, p.y - mob.y) }))
      .filter((p) => p.distM <= detectM)
      .sort((a, b) => a.distM - b.distM);

    // flank 的 engager 数：其他怪与最近目标的距离
    let flankScore = 0;
    let flankPoint: { x: number; y: number } | undefined;
    const W = MOB_WEIGHTS;
    const nearest = preyList[0];
    if (nearest && nearest.distM >= W.flankMinM && nearest.distM <= W.flankMaxM) {
      const engagers = entities.filter(
        (o) =>
          o.side === "enemy" &&
          o.alive !== false &&
          o.id !== mob.id &&
          Math.hypot(o.x - nearest.x, o.y - nearest.y) <= 2,
      ).length;
      if (engagers >= 1) {
        flankScore = Math.min(100, W.flankEngagedBonus + engagers * 10);
        // 包抄点：从目标出发，沿「目标→怪」方向的反向延长 1.5m（目标背后）
        const dx = mob.x - nearest.x;
        const dy = mob.y - nearest.y;
        const len = Math.hypot(dx, dy) || 1;
        flankPoint = {
          x: nearest.x + (dx / len) * 1.5,
          y: nearest.y + (dy / len) * 1.5,
        };
      }
    }

    const { scores } = scoreMobActions({
      mob,
      preyList,
      lowestPreyHpRatio: lowestRatio,
      lowestPreyId: lowestId,
      home,
      detectM,
      chaseFloor: summoned ? MOB_SUMMON_CHASE_FLOOR : undefined,
      noRetreat: summoned,
    });
    scores.flank = flankScore; // scoreMobActions 里 flank 置 0，由这里注入 engager 版本

    let best: MobIntentType = "chase";
    let bestScore = -1;
    for (const k of Object.keys(scores) as MobIntentType[]) {
      if (scores[k] > bestScore) { bestScore = scores[k]; best = k; }
    }

    const target = best === "retreat" ? undefined : preyList[0];
    next[mob.id] = {
      mobId: mob.id,
      name: mob.name || mob.id,
      scores: {
        chase: Math.round(scores.chase * 10) / 10,
        flank: Math.round(scores.flank * 10) / 10,
        retreat: Math.round(scores.retreat * 10) / 10,
        focus: Math.round(scores.focus * 10) / 10,
      },
      best,
      targetId: target?.id,
      targetName: target?.name,
      flankPoint,
      distM: nearest ? Math.round(nearest.distM * 10) / 10 : undefined,
      hpPct: Math.round(mob.maxHp > 0 ? (mob.hp / mob.maxHp) * 100 : 100),
      distHomeM: Math.round(Math.hypot(mob.x - home.x, mob.y - home.y) * 10) / 10,
      updatedAt: now,
    };
  }

  // ★ Step 2：把有效意图下发宿主（每次打分都跑，内部自带去重/心跳）
  dispatchMobIntents(next);

  // 200ms 节流发布（避免 ref 高频触发面板重渲染）
  if (now - lastPublishAt >= 200) {
    lastPublishAt = now;
    intentSnapshot.value = next;
  }
}

/** 供 Step 2 复用：取某只怪的当前意图（无则 undefined） */
export function getMobIntent(mobId: string): MobIntent | undefined {
  return intentSnapshot.value[mobId];
}

/* ============================================================
   Step 2：意图下发（决策在前端，执行在宿主）
   ============================================================ */

/** 单怪下发去重：意图/目标变化即发，未变化时心跳续命（防 WS 洪水，同 spine 去重思路）
 *  ★ 2026-12-11 修「很长的没追击时间」：**心跳必须短于宿主的意图过期窗口**。
 *   宿主 entry.ts 的过期判据是 `s.tick - it.atTick <= 30`，
 *   而宿主 tick 是 50ms 间隔自增 → 30 tick ≈ **1.5 秒**（旧注释写的「3 秒」是错的）。
 *   旧心跳 DEDUP_MS=2000（2s）> 1.5s 过期窗口 → 每 2 秒里约有 0.5~1.5 秒
 *   怪处于「无主」状态（_aiOwner 被摘掉）→ 退回内置 FSM 的 idle →
 *   **表现为「怪长时间不追」**，而且现象随机（取决于 tick 相位）。
 *   修法：心跳压到 800ms，远小于 1.5s 过期窗口，留足余量。
 *   同时把挂机档（前端 1Hz 上报）的空窗也一并消掉。 */
const DEDUP_MS = 800;
const lastSent = new Map<string, { intent: string; targetId?: string; x?: number; y?: number; at: number }>();

/** 快照里带上分数与包抄点，供下发判断（MobIntent 已有这些字段） */

/** 下发开关（面板/调试可关：只看分数不驱动） */
export const intentDispatchEnabled = ref(true);

/**
 * 把「分数最高且 >0」的意图经 ai_command.mob_intent 下发给宿主。
 * 规则：
 *  - 全 0 分（探测半径内无目标且自身无危机）→ 不发，宿主走内置 FSM（游荡）
 *  - 意图或目标或包抄点变化 → 立即发；未变化 2s 心跳（宿主 3s 过期，心跳续命）
 *  - retreat 无需 targetId（宿主自行取最近目标反向 3m）
 */
function dispatchMobIntents(next: Record<string, MobIntent>): void {
  if (!intentDispatchEnabled.value) return;
  const now = Date.now();
  for (const m of Object.values(next)) {
    const bestScore = Math.max(m.scores.chase, m.scores.flank, m.scores.retreat, m.scores.focus);
    if (bestScore <= 0) {
      // 无有效意图：若宿主还挂着 client 牌 → 发一次 stop 意图？宿主 3s 自动过期，这里只需不发。
      lastSent.delete(m.mobId);
      continue;
    }
    const payload = {
      intent: m.best,
      targetId: m.best === "retreat" ? undefined : m.targetId,
      x: m.best === "flank" ? m.flankPoint?.x : undefined,
      y: m.best === "flank" ? m.flankPoint?.y : undefined,
    };
    const last = lastSent.get(m.mobId);
    const changed = !last
      || last.intent !== payload.intent
      || last.targetId !== payload.targetId
      // 包抄点漂移超过 0.8m 才重发（防每拍微变刷屏）
      || (payload.x != null && (last.x == null || Math.hypot(payload.x - last.x, (payload.y ?? 0) - (last.y ?? 0)) > 0.8));
    if (!changed && now - last!.at < DEDUP_MS) continue;
    lastSent.set(m.mobId, { ...payload, at: now });
    try {
      sendTick("ai_command", {
        roleId: m.mobId,
        action: "mob_intent",
        intent: payload.intent,
        targetId: payload.targetId,
        x: payload.x,
        y: payload.y,
      });
    } catch (e) {
      console.warn("[mobBrain] 意图下发失败:", e);
    }
  }
}
