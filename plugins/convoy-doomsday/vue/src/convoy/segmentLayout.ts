/**
 * segmentLayout.ts —— 末日车队 · 路段行带布局「唯一配置源」（2026-12-09 重构）
 *
 * 历史：可走带（行 7~14）/ 路面（行 9~12）/ 树墙带（行 4~6 / 15~18）全部硬编码，
 *   散落在 segmentMap.ts / terrainCompose.ts / 编辑器后端 agent.py / 测试里，
 *   改一个数要同步五处（实测改宽可走带漏改一处就出现隐形墙或密封失效）。
 *
 * 现在的口径：
 *   1. 本文件只声明**区间**（min/max），每个路段按种子在区间内**采样**出实际布局
 *      —— 可走带宽度、路面宽度、是否弯路逐段不同，不再千篇一律；
 *   2. 采样结果（layout 块）**写进 tiled JSON**（tiled.layout），
 *      碰撞掩码（segmentBlockedCells / segmentBandMask）、编辑器后端（agent.py）、
 *      测试全部从 tiled.layout 读取 —— 不再依赖全局常量；
 *   3. 旧图（无 layout 块）回退 LEGACY_LAYOUT（行 7~14），存量地图零破坏；
 *   4. 三个带宽互相解耦：可走带 / 路面 / 树墙带（= 可走带之外的草地纵深 +
 *      密墙带）由采样结果推导，不存在互相覆盖。
 *
 * 纯数据 + 纯函数，无 DOM / gid 依赖。
 */

/** 闭区间 */
export interface RowRange { min: number; max: number }

export const SEGMENT_LAYOUT_CFG = {
  /** 画布总行数（纵向 20 格，游戏视口按此渲染，固定不动） */
  height: 20,
  /** 天空行数：行 0..skyRows-1 为天空，地面自 skyRows 行起铺 */
  skyRows: 3,
  /** 底部密墙带行数（占最后一行，行 height-1） */
  bottomWallRows: 1,
  /** 可走带行数区间：每段采样一次（8 = 旧口径，16 = 拉满到天空墙根） */
  walkRows: { min: 8, max: 16 } as RowRange,
  /** 路面行数区间：每段采样一次，居中放进可走带（3 = 旧口径 9~12 的 4 行近似，5 = 旧 wide） */
  roadRows: { min: 3, max: 6 } as RowRange,
  /** 弯路概率（0~1）：命中后路面走正弦曲线，未命中保持直路 */
  curvedChance: 0.5,
  /** 路段长度（列数 = 米）硬区间：spec.width 必须夹进这里（上限 10000） */
  widthCols: { min: 40, max: 10000 } as RowRange,
  /** 未显式指定宽度时的默认采样区间（旧行为 110~150） */
  widthColsDefault: { min: 110, max: 150 } as RowRange,
  /** 弯路振幅区间（行）：命中弯路时路面中心摆动幅度 */
  curveAmp: { min: 1, max: 3 } as RowRange,
} as const;

/** 旧图（tiled.layout 缺失）的回退布局 —— 与 2026-12-09 之前的硬编码完全一致 */
export const LEGACY_LAYOUT = { walkTop: 7, walkBot: 14 } as const;

export interface SegmentLayout {
  /** 可走带顶行（含） */
  walkTop: number;
  /** 可走带底行（含） */
  walkBot: number;
  /** 路面半宽（中心 ±roadHalf 为路面，行数 = 2*roadHalf+1） */
  roadHalf: number;
  /** 本段是否弯路 */
  curved: boolean;
  /** 弯路振幅（行，curved=false 时为 0） */
  curveAmp: number;
  /** 曲线相位（保证同种子同输出） */
  curvePhase: number;
  /** 弯路频率系数 */
  curveFreq: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const randInt = (rng: () => number, lo: number, hi: number) => lo + Math.floor(rng() * Math.max(1, hi - lo + 1));

/**
 * 按种子采样一段的布局。约束：
 *   - 可走带必须落在 [skyRows, height - bottomWallRows - 1] 内；
 *   - 路面（2*roadHalf+1 行）两侧各留 ≥1 行草地路肩。
 */
export function sampleSegmentLayout(rng: () => number, width: number): SegmentLayout {
  const { height, skyRows, bottomWallRows } = SEGMENT_LAYOUT_CFG;
  const lo = skyRows;                          // 可走带最早从地面首行起
  const hi = height - bottomWallRows - 1;      // 可走带最晚到密墙上一行
  const maxWalk = hi - lo + 1;
  const walkRows = randInt(rng, SEGMENT_LAYOUT_CFG.walkRows.min, Math.min(SEGMENT_LAYOUT_CFG.walkRows.max, maxWalk));
  // 带位置：优先居中，种子小幅上下浮动（±2），保证树墙带厚度有变化
  const center = Math.round((lo + hi) / 2);
  const jitter = randInt(rng, -2, 2);
  let walkTop = clamp(center - Math.floor(walkRows / 2) + jitter, lo, hi - walkRows + 1);
  let walkBot = walkTop + walkRows - 1;
  // 路面：奇数行数（2*half+1），两侧各留 ≥1 行路肩
  const maxHalf = Math.max(1, Math.floor((walkRows - 2 - 1) / 2));
  const roadHalf = clamp(
    Math.floor((randInt(rng, SEGMENT_LAYOUT_CFG.roadRows.min, SEGMENT_LAYOUT_CFG.roadRows.max)) / 2),
    1, maxHalf,
  );
  const curved = rng() < SEGMENT_LAYOUT_CFG.curvedChance;
  const curveAmp = curved
    ? clamp(randInt(rng, SEGMENT_LAYOUT_CFG.curveAmp.min, SEGMENT_LAYOUT_CFG.curveAmp.max), 0, Math.max(0, Math.floor((walkRows - 1) / 2) - roadHalf - 1))
    : 0;
  return {
    walkTop, walkBot, roadHalf, curved,
    curveAmp,
    curvePhase: rng() * Math.PI * 2,
    curveFreq: 1.5 + rng() * 1.5,   // 1.5~3 个弯
  };
}

/** 路面中心行曲线：直路恒为带中心；弯路按正弦摆动，路面永不越出可走带（两侧各留 1 行）。
 *  roadHalf 缺省用采样值；compose 产线传 PATH_HALF 夹断后的实际半宽。 */
export function layoutCenterCurve(l: SegmentLayout, width: number, roadHalf: number = l.roadHalf): number[] {
  const mid = (l.walkTop + l.walkBot) / 2;
  const lo = l.walkTop + roadHalf + 1, hi = l.walkBot - roadHalf - 1;
  const clampLo = lo <= hi ? lo : Math.round(mid), clampHi = lo <= hi ? hi : Math.round(mid);
  const out: number[] = [];
  for (let c = 0; c < width; c++) {
    const t = width <= 1 ? 0 : c / (width - 1);
    const off = l.curved ? Math.sin(t * Math.PI * 2 * l.curveFreq + l.curvePhase) * l.curveAmp : 0;
    out.push(Math.max(clampLo, Math.min(clampHi, Math.round(mid + off))));
  }
  return out;
}

/** 从 tiled JSON 读布局：有 layout 块用之（采样结果随图走），否则回退旧口径 */
export function layoutOfTiled(tiled: { layout?: unknown } | null | undefined): { walkTop: number; walkBot: number } {
  const l = (tiled as any)?.layout;
  const walkTop = Math.round(Number(l?.walkTop));
  const walkBot = Math.round(Number(l?.walkBot));
  if (Number.isFinite(walkTop) && Number.isFinite(walkBot) && walkBot >= walkTop) {
    return { walkTop, walkBot };
  }
  return { ...LEGACY_LAYOUT };
}

/** 采样路面宽度（列）并夹进配置硬区间：spec.width 缺省走默认区间 */
export function sampleSegmentWidth(rng: () => number, specWidth?: unknown): number {
  const { widthCols, widthColsDefault } = SEGMENT_LAYOUT_CFG;
  const w = Number(specWidth);
  if (Number.isFinite(w) && w > 0) return Math.round(clamp(w, widthCols.min, widthCols.max));
  return randInt(rng, widthColsDefault.min, widthColsDefault.max);
}
