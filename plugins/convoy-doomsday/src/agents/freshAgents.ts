// freshAgents.ts - 「新鲜的 npc,野怪与boss」（2026-12-10 新鲜npc,野怪与boss.md）
//
// 进新路段 30% 触发（与扩充 boss 相互独立，都触发即双 boss）：概率器定数量
// （npc/野怪各 ≤3、boss 0/1）→ 信息生成 agent（plugin-llm 文本，parseJson）
// → 实体形象生成 agent（plugin-llm image 通道，品红底抠透明）。
// 目的（设计原文）：不要全都是预制菜。插件业务全在本文件，宿主只提供通用通道。
import type { GroupLlmRunner } from "./groupOrchestrator";
import { PLUGIN_LLM_AGENT_NAME } from "./groupOrchestrator";
import { pluginAgentRun } from "./pluginAgentClient";

/** 信息生成用的模型 key（与编排器同口径：故事编排模型） */
export const FRESH_MODEL_KEY = "storyOrchestratorModel";
/** 形象生图走的模型 key（与载具形象/段图同口径：故事图像模型） */
export const FRESH_IMAGE_MODEL_KEY = "storyImageModel";

/* ============================================================
   ① 信息生成 agent：现编「新鲜」存在的名字/描述/等级
   ============================================================ */

export const PROMPT_FRESH_ENTITIES = `你是「末日车队新鲜存在生成 agent」。车队刚驶入一个新路段，路段上出现了**在这个故事里从没见过的新鲜存在**（路边的活人/流浪者、挡路的活物、甚至一位头目）。
目的：不要全都是预制菜——它们必须是贴合当下路段情境、听起来就从这段路上长出来的新角色，禁止套用常见模板名（哥布林/丧尸/巨狼这类通用词不许当名字）。

## 输出格式（只输出这一个 JSON，不要代码围栏，不要额外解释）
{
  "npcs":  [{"name":"中文名","desc":"一句话身份+态度","lv":2}],
  "mobs":  [{"name":"中文名","desc":"一句话外形+敌意方式","lv":3}],
  "boss":  {"name":"中文名","desc":"两句话：外形+它为什么守在这里","lv":8}
}

## 硬性要求
- 数组严格按「本次要生成多少个」来：npcs 与 mobs 各不超过 3 个、可以为空数组；boss 只在明确要求时给对象，否则给 null。
- 名字 2~7 个汉字，有末世废土的烟火气或诡异感；desc ≤ 40 字；lv 是 1~12 的整数（boss 6~12）。
- 与「路段信息」的天气/地形/危险度呼应（暴雪段出雪中求生者、裂隙段出被能量侵蚀的东西……）。
- 不要输出 JSON 以外的任何文字。`;

export interface FreshEntitySpec {
  name: string;
  desc: string;
  lv: number;
}

export interface FreshEntitiesResult {
  npcs: FreshEntitySpec[];
  mobs: FreshEntitySpec[];
  boss: FreshEntitySpec | null;
}

/** 数量上限（设计原文：不超过 3） */
function clampCount(n: unknown, max: number): number {
  const v = Math.max(0, Math.min(max, Math.round(Number(n) || 0)));
  return v;
}

/** 校验 AI 输出：名字/描述兜底、数量钳制、boss 归一 */
export function normalizeFreshEntities(raw: unknown, counts: { npc: number; mob: number; boss: boolean }): FreshEntitiesResult {
  const out: FreshEntitiesResult = { npcs: [], mobs: [], boss: null };
  const obj = (raw && typeof raw === "object") ? (raw as Record<string, any>) : {};
  const pick = (list: unknown, max: number, fallback: string): FreshEntitySpec[] => {
    const arr = Array.isArray(list) ? list : [];
    const res: FreshEntitySpec[] = [];
    for (const it of arr.slice(0, max)) {
      const o = (it && typeof it === "object") ? (it as Record<string, any>) : {};
      const name = String(o.name || "").trim().slice(0, 12);
      if (!name) continue;
      res.push({
        name,
        desc: String(o.desc || fallback).slice(0, 60),
        lv: Math.max(1, Math.min(12, Math.round(Number(o.lv) || 2))),
      });
    }
    return res;
  };
  out.npcs = pick(obj.npcs, clampCount(counts.npc, 3), "路段上遇到的路人。");
  out.mobs = pick(obj.mobs, clampCount(counts.mob, 3), "路段上新鲜的活物，对车队怀有敌意。");
  if (counts.boss && obj.boss && typeof obj.boss === "object") {
    const b = obj.boss as Record<string, any>;
    const name = String(b.name || "").trim().slice(0, 12);
    if (name) {
      out.boss = { name, desc: String(b.desc || "盘踞在此的头目。").slice(0, 90), lv: Math.max(6, Math.min(12, Math.round(Number(b.lv) || 8))) };
    }
  }
  return out;
}

/** 信息生成：走通用 plugin-llm 文本通道（必须显式 parseJson，见 groupOrchestrator 教训） */
export async function runFreshEntitiesAI(
  llm: GroupLlmRunner | undefined,
  params: { segmentInfo: string; counts: { npc: number; mob: number; boss: boolean }; existingNames: string[] },
  story: { globalBackground?: string; worldBookDigest?: string } = {},
): Promise<{ ok: boolean; result?: FreshEntitiesResult; error?: string }> {
  if (!llm?.run) return { ok: false, error: "宿主 agent 通道不可用" };
  const userPrompt = `## 路段信息
${String(params.segmentInfo || "").slice(0, 1200) || "（无）"}

## 本次要生成的数量（严格遵守）
- 路人 npc：${params.counts.npc} 个
- 敌意野怪 mob：${params.counts.mob} 个
- 头目 boss：${params.counts.boss ? "1 个" : "0 个（boss 字段给 null）"}

## 场上已有存在的名字（新名字不得与之重复或近似）
${(params.existingNames || []).slice(0, 24).join("、") || "（无）"}

## 故事全局背景
${String(story.globalBackground || "").slice(0, 1600) || "（无）"}

请输出 JSON。`;
  try {
    const r = await llm.run(
      PLUGIN_LLM_AGENT_NAME,
      { userPrompt, systemPrompt: PROMPT_FRESH_ENTITIES, parseJson: "object" },
      FRESH_MODEL_KEY,
    );
    if (!r?.ok) return { ok: false, error: String(r?.error || "新鲜存在生成失败") };
    const out = (r?.output || {}) as Record<string, any>;
    // 兜底：通道直通 {text:原文} 时从原文提取 JSON（与编排器同款双保险）
    let raw: unknown = out;
    if (!Array.isArray(out.npcs) && typeof out.text === "string") {
      try {
        const s = out.text.indexOf("{");
        const e = out.text.lastIndexOf("}");
        if (s >= 0 && e > s) raw = JSON.parse(out.text.slice(s, e + 1));
      } catch { /* 维持原样 */ }
    }
    return { ok: true, result: normalizeFreshEntities(raw, params.counts) };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/* ============================================================
   ② 实体形象生成 agent：品红底单实体图（前端抠透明）
   ============================================================ */

export const PROMPT_FRESH_SPRITE = `你是「末日车队实体形象生图 agent」。
生成一张末世废土风格的**单个**实体（路人/活物/头目）形象图，用于游戏内实体贴图。

## 画面要求
- 2.5D 俯视角三四分视图，像素/手绘质感，实体居中、占画面 70% 以上，无投影底座
- 贴合实体的名字与描述（人物要有人味、活物要有生物感、头目要有压迫感）
- 背景必须是**纯色单色**（宿主背景分离 + 前端键控兜底两重抠透明；避免纯白，主体与背景对比度高），无阴影、无文字、无边框`;

/** 形象生成：走通用通道 image 契约（桩/真宿主同按 channel==="image" 路由到图像模型）。
 *  ★ 2026-12-12 npc面板.md「参考角色的实体形象 的ai生成」：refs=参考图 base64（data:image/…，最多 3 张），
 *    走宿主 image 通道内部字段 imageBase64（agnes 等厂商自动转 i2i extra_body.image）。 */
export async function generateFreshSpriteAI(
  context: any,
  prompt: string,
  refs?: string[],
): Promise<{ ok: boolean; image?: string; error?: string; matting?: string }> {
  const refList = (Array.isArray(refs) ? refs : [])
    .filter((r) => typeof r === "string" && r.startsWith("data:image/"))
    .slice(0, 3);
  const input: Record<string, unknown> = {
    prompt: prompt.slice(0, 800),
    channel: "image",
    style: "2.5d-topdown-pixel",
    size: "1K",
    aspectRatio: "1:1",
    systemPrompt: PROMPT_FRESH_SPRITE,
    /** 图像模型 key（与载具形象/段图同口径） */
    aiConfigKey: FRESH_IMAGE_MODEL_KEY,
  };
  if (refList.length) input.imageBase64 = refList;
  try {
    // ★ 2026-12-12 修「实体形象没抠图（粉红底）」：改走宿主** sprite 生图通道**
    //   （agent 名 convoy-doomsday-sprite-img → pluginAgentClient 命中 sprite 分支 →
    //    aiChannel(..., { channel:"image", matting:true }) → 宿主通用背景分离），
    //   与**角色实体形象**（entry.ts generateSpriteByAI）完全同款。
    //   旧实现走通用 plugin-llm 的 image 分支（**不带 matting**）→ 品红底原样返回。
    //   前端另有品红键控抠图兜底（freshStore.keyOutMagenta），双保险。
    const r = await pluginAgentRun(context as any, "convoy-doomsday-sprite-img", input as any);
    if (!r || r.ok === false) return { ok: false, error: String((r as any)?.error || "形象生图失败") };
    const out: any = r.output || {};
    const img = String(out.url || out.image || out.dataUrl || out.base64 || out.path || "");
    if (!img) return { ok: false, error: "形象生图 agent 未返回图片" };
    const image = /^(data:|https?:|\/)/i.test(img) ? img : `data:image/png;base64,${img}`;
    return { ok: true, image, matting: String(out.matting || "") };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
