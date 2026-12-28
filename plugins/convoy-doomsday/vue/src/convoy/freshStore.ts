// freshStore.ts - 「新鲜的 npc,野怪与boss」（2026-12-10 新鲜npc,野怪与boss.md）
//
// 进新路段 30% 概率触发（与扩充 boss trySpawnSegmentBoss 相互独立，都触发即双 boss）：
// 概率器定数量（npc/mob 各 ≤3、boss 0/1）→ 宿主 ai_fresh_entities（AI 现编参数，不吃预制图鉴）
// → 当场 spawn 实体 → 逐个 ai_fresh_sprite 出品红底形象 → 前端抠透明 → 异步补 exSprite。
// 目的（设计原文）：不要全都是预制菜。失败全程静默兜底（形象失败=图集 tile 形象，玩法零阻断）。
import { reactive } from "vue";
import { sendTick, onHostState } from "../bridge";
import { loadSpriteAssetData } from "../assets";
import { waitForGroupResult } from "./segSpeech";
import { toonflowJsApi } from "../toonflowJsApi";

/** 进段「新鲜存在」触发概率（设计定稿 30%） */
export const FRESH_ROLL_P = 0.3;

export const freshState = reactive({
  running: false,
  /** 本会话累计生成数（HUD 调试用） */
  spawned: 0,
});

let reqSeq = 0;
function nextFreshReqId(): string {
  reqSeq += 1;
  return `fresh_${Date.now().toString(36)}_${reqSeq}`;
}

/** 形象回包等待表：reqId → 实体 id */
const spriteWaiters = new Map<string, string>();
let watchOn = false;
/** App.vue 注入的 state 读取器（watchFreshSprite 时传入） */
let getStateFn: (() => any) | null = null;

/** 等级 → 数值公式（对齐基础怪/头目口径：AI 只出名字/描述/等级，数值前端钳制保平衡） */
function mobStats(lv: number, isBoss: boolean, segDepth: number): { hp: number; atk: number; def: number } {
  if (isBoss) {
    const scale = 1 + Math.max(0, segDepth) * 0.05;
    return { hp: Math.round(380 * scale), atk: Math.round(24 * scale), def: Math.round(11 * scale) };
  }
  return { hp: 26 + lv * 12, atk: 5 + lv * 3, def: 1 + Math.round(lv * 1.2) };
}

/** 品红键控抠图：#FF00FF 底 → 透明 + 裁切实体包围盒 → dataURL（128 内）
 *  ★ 2026-12-12 export：NPC 面板的 AI 生成形象（npcStore.applySpriteResult）也要抠——
 *    那条路此前直接写回原图 → 预览是品红底（用户报 bug「生成的实体形象没有抠图，有粉红色背景」）。 */
/**
 * 品红色键抠图（把 #FF00FF 背景变透明）。
 * ★ 2026-12-12 加 keepSize：纯色键抠图模式（宿主不抠图）下要**保持原分辨率**——
 *   旧实现会把结果缩到 128px 包围盒，512px 的生成图被压成 128 → 画质大跌。
 *   keepSize=true 时不缩放（只去色，边缘羽化），载具/角色形象用。
 */
export function keyOutMagenta(dataUrl: string, keepSize = false): Promise<string> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth || 512;
        c.height = im.naturalHeight || 512;
        const ctx = c.getContext("2d");
        if (!ctx) { resolve(dataUrl); return; }
        ctx.drawImage(im, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const px = data.data;
        const W = c.width, H = c.height;
        /* ★ 2026-12-28 用**四角实测背景色**做基准（用户实测踩坑：模型画的品红偏暗偏紫 #D700BE，
         *   b 通道只有 190 → 旧判据 `r>200 && b>200 && g<90` 不成立 → 背景全落进「半透明羽化」档
         *   alpha=90 → 叠在深色面板上就是一片深紫红，看起来像「没抠掉」）。
         *   现在：先采四角 + 四边中点求背景基准色，四角一致（确认是纯色背景）就按
         *   「与背景色的距离」分档——背景全透明、过渡带羽化、主体保留；
         *   四角不一致（主体占满画面）→ 退回原品红判据，避免误抠主体。 */
        const pts: Array<[number, number]> = [
          [2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3],
          [W >> 1, 2], [W >> 1, H - 3], [2, H >> 1], [W - 3, H >> 1],
        ];
        const samples: Array<[number, number, number]> = [];
        for (const [X, Y] of pts) {
          const idx = (Math.max(0, Math.min(H - 1, Y)) * W + Math.max(0, Math.min(W - 1, X))) * 4;
          samples.push([px[idx], px[idx + 1], px[idx + 2]]);
        }
        const median = (v: number[]): number => { const s = v.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
        const bg = [median(samples.map((s) => s[0])), median(samples.map((s) => s[1])), median(samples.map((s) => s[2]))];
        let spread = 0;
        for (const s of samples) {
          spread = Math.max(spread, Math.abs(s[0] - bg[0]) + Math.abs(s[1] - bg[1]) + Math.abs(s[2] - bg[2]));
        }
        const useBgKey = spread < 60;   // 八个采样点一致 → 确认是纯色背景
        let minX = W, minY = H, maxX = -1, maxY = -1;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (useBgKey) {
            const d = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
            if (d < 50) px[i + 3] = 0;            // 背景 → 全透明
            else if (d < 120) px[i + 3] = 90;     // 主体边缘过渡带 → 羽化
          } else if (r > 150 && b > 150 && g < 130 && Math.abs(r - b) < 90) {
            // 四角不是纯色背景 → 退回原品红判据（高红高蓝低绿）；边缘容差带半透明羽化
            px[i + 3] = r > 200 && b > 200 && g < 90 ? 0 : 90;
          }
          if (px[i + 3] > 40) {
            const p = i / 4;
            const x = p % W, y = Math.floor(p / W);
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        ctx.putImageData(data, 0, 0);
        if (maxX < 0) { resolve(dataUrl); return; }   // 全被抠光（坏图）→ 原样兜底
        const bw = Math.min(maxX - minX + 1, c.width), bh = Math.min(maxY - minY + 1, c.height);
        const out = document.createElement("canvas");
        // ★ keepSize：保留原分辨率（纯色键模式用），否则沿用 128px 包围盒压缩
        const scale = keepSize ? 1 : Math.min(1, 128 / Math.max(bw, bh));
        out.width = Math.max(1, Math.round(bw * scale));
        out.height = Math.max(1, Math.round(bh * scale));
        const octx = out.getContext("2d");
        if (!octx) { resolve(dataUrl); return; }
        octx.imageSmoothingEnabled = true;
        octx.drawImage(c, minX, minY, bw, bh, 0, 0, out.width, out.height);
        resolve(out.toDataURL("image/png"));
      } catch { resolve(dataUrl); }
    };
    im.onerror = () => resolve(dataUrl);
    im.src = dataUrl;
  });
}

/** ★ 通用「纯色背景」抠除（2026-12-12 照角色实体形象的做法）：
 *   角色侧形象是**纯色背景 + 宿主 matting（背景分离）**出透明图；NPC 侧实体形象同样口径——
 *     ① 已是透明图（alpha 占比高）→ 原样返回（别把半透明像素误抠）
 *     ② 含品红 #FF00FF 底 → 品红键控（最准）
 *     ③ 其它纯色底 → 取四角背景色做容差键控 + 边缘羽化
 *   返回 dataURL（裁剪到实体包围盒，128 内）。 */
export async function keyOutSolidBg(dataUrl: string, keepSize = false): Promise<string> {
  const stats = await analyzeSprite(dataUrl);
  if (!stats) return dataUrl;
  // ★ 2026-12-12 修「已半透明但仍有大片品红残留」：此前 alphaRatio>0.04 就直接跳过，
  //   可宿主抠图（modnet）常留下边缘/内嵌的大块品红（实测透明 58% 仍有 6.7 万品红像素），
  //   用户看到的就是「粉红背景的车/角色」。现在只要**还有可观品红**就继续抠。
  const magentaLeft = stats.magentaRatio > 0.002;
  if (stats.alphaRatio > 0.04 && !magentaLeft) return dataUrl;   // 已透明且无品红残留
  if (magentaLeft) return keyOutMagenta(dataUrl, keepSize);
  return keyOutCornerColor(dataUrl, stats.corner);
}

/** 读图统计：透明像素占比 / 品红占比 / 四角背景色 */
async function analyzeSprite(dataUrl: string): Promise<{ alphaRatio: number; magentaRatio: number; corner: [number, number, number] } | null> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth || 1;
        c.height = im.naturalHeight || 1;
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(null);
        ctx.drawImage(im, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height).data;
        const total = px.length / 4;
        let alphaLow = 0, magenta = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (px[i + 3] < 128) alphaLow++;
          if (r > 150 && b > 150 && g < 130 && Math.abs(r - b) < 90) magenta++;
        }
        // 四角采样（各取 4x4 区域平均）
        const pick = (x0: number, y0: number): [number, number, number] => {
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = y0; y < Math.min(y0 + 4, c.height); y++) {
            for (let x = x0; x < Math.min(x0 + 4, c.width); x++) {
              const i = (y * c.width + x) * 4;
              r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
            }
          }
          return n ? [r / n, g / n, b / n] : [0, 0, 0];
        };
        const corners = [
          pick(0, 0), pick(Math.max(0, c.width - 4), 0),
          pick(0, Math.max(0, c.height - 4)), pick(Math.max(0, c.width - 4), Math.max(0, c.height - 4)),
        ];
        const corner: [number, number, number] = [
          corners.reduce((a, c2) => a + c2[0], 0) / corners.length,
          corners.reduce((a, c2) => a + c2[1], 0) / corners.length,
          corners.reduce((a, c2) => a + c2[2], 0) / corners.length,
        ];
        resolve({ alphaRatio: alphaLow / total, magentaRatio: magenta / total, corner });
      } catch { resolve(null); }
    };
    im.onerror = () => resolve(null);
    im.src = dataUrl;
  });
}

/** 四角背景色键控（容差 64 + 边缘半透明羽化）+ 裁包围盒 */
async function keyOutCornerColor(dataUrl: string, corner: [number, number, number]): Promise<string> {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = im.naturalWidth || 1;
        c.height = im.naturalHeight || 1;
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(dataUrl);
        ctx.drawImage(im, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const px = data.data;
        const [br, bg, bb] = corner;
        let minX = c.width, minY = c.height, maxX = -1, maxY = -1;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          const dist = Math.sqrt((r - br) ** 2 + (g - bg) ** 2 + (b - bb) ** 2);
          if (dist < 56) px[i + 3] = 0;
          else if (dist < 92) px[i + 3] = Math.round(px[i + 3] * ((dist - 56) / 36) * 0.85);
          if (px[i + 3] > 40) {
            const p = i / 4;
            const x = p % c.width, y = Math.floor(p / c.width);
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        ctx.putImageData(data, 0, 0);
        if (maxX < 0) return resolve(dataUrl);
        const bw = Math.min(maxX - minX + 1, c.width), bh = Math.min(maxY - minY + 1, c.height);
        const out = document.createElement("canvas");
        const scale = Math.min(1, 128 / Math.max(bw, bh));
        out.width = Math.max(1, Math.round(bw * scale));
        out.height = Math.max(1, Math.round(bh * scale));
        const octx = out.getContext("2d");
        if (!octx) return resolve(dataUrl);
        octx.imageSmoothingEnabled = true;
        octx.drawImage(c, minX, minY, bw, bh, 0, 0, out.width, out.height);
        resolve(out.toDataURL("image/png"));
      } catch { resolve(dataUrl); }
    };
    im.onerror = () => resolve(dataUrl);
    im.src = dataUrl;
  });
}

/** 进段「新鲜存在」链（App.vue 进段钩子掷骰命中后调用；全程静默兜底） */
export async function runFreshChain(dep: {
  getState: () => any;
  userCard: Record<string, any>;
  segKey: string;
  meta: any;
  roadInfo: any;
  /** 敌怪表世代 +1（App.vue bumpLocalMobsEpoch，spawn 后调一次上报宿主收编） */
  bump?: () => void;
}): Promise<void> {
  if (freshState.running) return;
  freshState.running = true;
  try {
    const s0 = dep.getState();
    if (!s0) return;
    const me = (s0.entities || []).find((e: any) => e.side === "player");
    if (!me) return;
    // ---- 概率器（设计：是否触发 → 生成多少 npc/野怪（≤3）→ 是否生成 boss）----
    const roll = (p: number) => Math.random() < p;
    const pickN = (): number => { const r = Math.random(); return r < 0.45 ? 1 : r < 0.8 ? 2 : 3; };
    const counts = { npc: roll(0.55) ? pickN() : 0, mob: roll(0.7) ? pickN() : 0, boss: roll(0.4) };
    if (!counts.npc && !counts.mob && !counts.boss) return;
    const info = `${dep.segKey}｜类型：${dep.meta?.type || "—"}｜天气/时段：${dep.meta?.weather || "—"}·${dep.meta?.time || "—"}｜风险：${dep.meta?.risk === "danger" ? "危险段" : "安全段"}`;
    // ---- 信息生成 agent（宿主 ai_fresh_entities，groupResult 槽对账）----
    const reqId = nextFreshReqId();
    const existing = (s0.entities || [])
      .map((e: any) => String(e?.name || ""))
      .filter(Boolean).slice(0, 24);
    sendTick("ai_fresh_entities", {
      reqId,
      npcCount: counts.npc,
      mobCount: counts.mob,
      bossFlag: counts.boss,
      segmentInfo: info,
      existingNames: existing,
    });
    const res = await waitForGroupResult(dep.getState, reqId, 40000);
    if (!res?.ok || !res.entities) return;
    const ent = res.entities as { npcs?: any[]; mobs?: any[]; boss?: any };
    const spawned: Array<{ id: string; prompt: string; desc: string }> = [];
    // ★ 2026-12-12 有符号段轴：后向链段号可为负（convoySeg-1/-2…），
    //   深度缩放按「离出发营地越远越强」算，负段号夹到 ≥1（否则血量缩到 1 以下）。
    const segDepth = Math.max(1, Number(String(dep.segKey).split("#")[0]) || 1);
    const total = counts.npc + counts.mob + (counts.boss ? 1 : 0);
    const placeNear = (i: number) => {
      const ang = (i / Math.max(1, total)) * Math.PI * 2 + Math.random() * 0.8;
      const dist = 4 + Math.random() * 5;
      return { x: me.x + Math.cos(ang) * dist, y: me.y + Math.sin(ang) * dist * 0.6 };
    };
    const s = dep.getState();
    const ts = Date.now().toString(36);
    let i = 0;
    for (const m of (ent.mobs || []).slice(0, 3)) {
      const st = mobStats(Number(m.lv) || 2, false, segDepth);
      const pos = placeNear(i++);
      const id = `localmob_fresh_${ts}_${i}`;
      (s.entities as any[]).push({
        id, side: "enemy", name: String(m.name),
        x: pos.x, y: pos.y, vx: 0, vy: 0,
        hp: st.hp, maxHp: st.hp, mp: 0, maxMp: 0,
        exp: Math.round(st.hp * 0.5), level: Number(m.lv) || 2,
        atk: st.atk, def: st.def, facing: 180, cooldown: 0, alive: true,
        homeX: pos.x, homeY: pos.y,
        description: String(m.desc || ""),
        camp: "hostile", entity_type: "GOBLIN", full_name: String(m.name),
        // ★ fresh 标记（2026-12-10 设计原文「浮标：入侵种」）——drawMonster 头顶浮标判定用
        fresh: true,
        // ★ 形象生成状态（2026-12-12 用户要求浮标显示 ?/x/。）：pending=生成中 / ok=生成成功 /
        //   fail=生成失败（宿主回包 failed 或 150s 超时）。浮标据此追加符号。
        freshSpriteState: "pending" as const,
        spriteScale: 1.6,   // ★ 本体放大（暗色 AI 形象难辨认）
        bounty: { exp: 10 + (Number(m.lv) || 2) * 7, money: 8 + (Number(m.lv) || 2) * 5 },
      } as any);
      spawned.push({ id, desc: String(m.desc || ""), prompt: `末世废土风格敌意活物「${m.name}」：${m.desc || ""}。2.5D 俯视角像素风单实体。` });
    }
    for (const n of (ent.npcs || []).slice(0, 3)) {
      const pos = placeNear(i++);
      const id = `mapnpc_fresh_${ts}_${i}`;
      (s.entities as any[]).push({
        id, side: "neutral", name: String(n.name),
        x: pos.x, y: pos.y, vx: 0, vy: 0,
        hp: 40, maxHp: 40, mp: 0, maxMp: 0,
        level: Number(n.lv) || 1, atk: 3, def: 1, facing: 180, cooldown: 0, alive: true,
        homeX: pos.x, homeY: pos.y, wanderTimer: 0,
        description: String(n.desc || ""),
        camp: "neutral", entity_type: "NPC", full_name: String(n.name),
        wanders: false, freshNpc: true,
        // ★ fresh 标记（2026-12-10 设计原文「浮标：入侵种」）——drawEntity 头顶浮标判定用
        fresh: true,
        // ★ 形象生成状态（pending=生成中 / ok=成功 / fail=失败）——浮标符号用
        freshSpriteState: "pending" as const,
        spriteScale: 1.6,   // ★ 本体放大（暗色 AI 形象难辨认）
      } as any);
      spawned.push({ id, desc: String(n.desc || ""), prompt: `末世废土风格人物「${n.name}」：${n.desc || ""}。2.5D 俯视角像素风单人全身像。` });
    }
    if (ent.boss && ent.boss.name) {
      const b = ent.boss;
      const st = mobStats(Number(b.lv) || 8, true, segDepth);
      const id = `mapmob_boss_fresh_${ts}`;
      (s.entities as any[]).push({
        id, side: "enemy", name: String(b.name),
        x: me.x + 7, y: me.y + 2, vx: 0, vy: 0,
        hp: st.hp, maxHp: st.hp, mp: 0, maxMp: 0,
        level: Number(b.lv) || 8,
        atk: st.atk, def: st.def, facing: 180, cooldown: 0, alive: true,
        homeX: me.x + 7, homeY: me.y + 2,
        description: String(b.desc || ""),
        is_boss: true, bossScale: 1.4, camp: "hostile", entity_type: "GOBLIN", full_name: String(b.name),
        // ★ fresh boss 浮标（设计原文「boss.入侵种」）——drawMonster 浮标判定用
        fresh: true,
        // ★ 形象生成状态（pending/ok/fail）——浮标符号用
        freshSpriteState: "pending" as const,
        spriteScale: 1.6,   // ★ 本体放大（暗色 AI 形象难辨认）
        bounty: { exp: 180, money: 130 },
      } as any);
      spawned.push({ id, desc: String(b.desc || ""), prompt: `末世废土风格头目「${b.name}」：${b.desc || ""}。2.5D 俯视角像素风单实体，体型比常人大，有压迫感。` });
    }
    if (!spawned.length) return;
    freshState.spawned += spawned.length;
    // 敌怪接战斗（localmob_ 前缀/带 is_boss 的 boss 均在 localEnemiesPayload 放行链内）
    if (typeof dep.bump === "function") dep.bump();
    // ---- 实体形象生成（逐个异步；失败=图集 tile 兜底，玩法不受阻断）----
    for (const sp of spawned) {
      const rid = nextFreshReqId();
      spriteWaiters.set(rid, sp.id);
      sendTick("ai_fresh_sprite", { reqId: rid, target: sp.id, prompt: `${sp.prompt} 描述：${sp.desc}` });
      pollFreshSpriteStatus();   // ★ 2026-12-12：启动 pluginData 轮询取回包（state 推送拿不到）
      // ★ 超时兜底（2026-12-10 实测：后端 storyImageModel 偶发长时间无回包，槽位永远
      //   pending）——150s（对齐后端 image 超时上限）仍无回包就放弃这张形象，
      //   实体保持图集兜底；晚到的回包因 reqId 已移出 waiters 被安全忽略。
      window.setTimeout(() => {
        if (spriteWaiters.has(rid)) {
          spriteWaiters.delete(rid);
          // ★ 超时 = 生成失败（浮标打「x」），不再默默卡在「生成中」
          const s = typeof getStateFn === "function" ? getStateFn() : null;
          const ent = (s?.entities || []).find((e: any) => String(e?.id) === sp.id);
          if (ent) {
            ent.freshSpriteState = "fail";
            ent.freshSpriteError = "形象生成超时（150s 无回包）";
          }
        }
      }, 150000);
    }
  } catch (e) {
    console.warn("[convoy][新鲜] 链异常（静默）:", e);
  } finally {
    freshState.running = false;
  }
}

/** 形象回包统一处理（state 镜像与 pluginData 轮询共用）：done → 拉资产抠品红补 exSprite；failed → 浮标 x */
function applyFreshSpriteResult(entityId: string, sp: any): void {
  const s0 = typeof getStateFn === "function" ? getStateFn() : null;
  const ent0 = (s0?.entities || []).find((e: any) => String(e?.id) === entityId);
  // ★ 2026-12-12：生成失败要**可见**——浮标打「x」，不再静默吞掉。
  if (sp.status !== "done" || !sp.ref) {
    if (ent0) {
      ent0.freshSpriteState = "fail";
      ent0.freshSpriteError = String((sp as any).error || sp.status || "形象生成失败");
    }
    console.warn("[convoy][新鲜] 形象生成失败：", entityId, sp);
    return;
  }
  void (async () => {
    try {
      const raw = await loadSpriteAssetData(String(sp.ref).slice("asset:".length));
      const dataUrl = String(raw || "");
      if (!dataUrl.startsWith("data:")) throw new Error("资产数据非 dataURL");
      const cut = await keyOutMagenta(dataUrl);
      const s = typeof getStateFn === "function" ? getStateFn() : null;
      const ent = (s?.entities || []).find((e: any) => String(e?.id) === entityId);
      if (!ent) return;
      ent.exSprite = cut;
      ent.customSprite = { image: cut, source: "fresh" };
      // ★ 生成成功 → 浮标打「。」
      ent.freshSpriteState = "ok";
    } catch (e: any) {
      const s = typeof getStateFn === "function" ? getStateFn() : null;
      const ent = (s?.entities || []).find((x: any) => String(x?.id) === entityId);
      if (ent) {
        ent.freshSpriteState = "fail";
        ent.freshSpriteError = String(e?.message || e);
      }
      console.warn("[convoy][新鲜] 形象贴图落地失败：", entityId, e);
    }
  })();
}

/**
 * ★ 2026-12-12：pluginData 轮询 ai_fresh_sprite 回包（convoy_fresh_sprite_status:<reqId>）。
 *   宿主 fire-and-forget 的 done/failed 推不进 state（handle_action 返回那一刻快照已推走）。
 */
const spritePollTimer = { id: 0 as number };
function pollFreshSpriteStatus(): void {
  if (spritePollTimer.id) return;
  const tick = async () => {
    spritePollTimer.id = 0;
    try {
      const pd = toonflowJsApi?.pluginData;
      if (pd?.get) {
        for (const [rid, entityId] of Array.from(spriteWaiters.entries())) {
          const st: any = await pd.get(`convoy_fresh_sprite_status:${rid}`);
          if (!st || typeof st !== "object") continue;
          const stt = String(st.status || "");
          if (stt !== "done" && stt !== "failed") continue;
          spriteWaiters.delete(rid);
          applyFreshSpriteResult(entityId, st);
        }
      }
    } catch { /* 轮询失败不影响生成流 */ }
    if (spriteWaiters.size > 0) {
      spritePollTimer.id = window.setTimeout(() => { void tick(); }, 2000);
    }
  };
  spritePollTimer.id = window.setTimeout(() => { void tick(); }, 1500);
}

/** 形象回包消费（App.vue onMounted 调一次；done → 拉外置资产 → 抠品红 → 实体补 exSprite） */
export function watchFreshSprite(getState: () => any): void {
  getStateFn = getState;
  if (watchOn) return;
  watchOn = true;
  onHostState(({ state }) => {
    const sp = (state as any)?.convoyFreshSprite;
    if (!sp || typeof sp !== "object") return;
    // ★ 2026-12-12 修「一发起就失败」：宿主 fire-and-forget，第一拍只能收到 pending 快照
    //   （旧实现把非 done 一律判失败并移出 waiters → 真 done 回包永远没人认领）。
    //   pending 跳过，done/failed 才处理；回包主要由上面的 pluginData 轮询送达。
    const status = String(sp.status || "");
    if (status !== "done" && status !== "failed") return;
    const rid = String(sp.reqId || "");
    const entityId = spriteWaiters.get(rid);
    if (!entityId) return;
    spriteWaiters.delete(rid);
    applyFreshSpriteResult(entityId, sp);
  });
}
