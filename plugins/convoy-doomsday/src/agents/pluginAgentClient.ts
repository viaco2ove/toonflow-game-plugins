/**
 * pluginAgentClient — 插件 agent 业务执行器（整改：从宿主 PluginAgentRunner 滚回插件仓）
 *
 * ★ 2026-12-04 整改：原宿主 PluginAgentRunner 按插件业务 agent 名硬编码白名单分发，
 *   并把本插件的 prompt 拼装 / JSON 解析 / sanitize / fallback 全写在宿主里——
 *   插件私有业务污染宿主仓。宿主已删除该文件，只保留通用 PluginAiChannel
 *   （text/image 按 input 契约路由，宿主不认识任何插件业务）。
 *   本文件是**插件侧**的对应物：旧 agent 名 → 业务逻辑全部在插件内完成，
 *   只通过通用通道调模型。调用方式：pluginAgentRun(context, agentName, input)。
 */
type Ctx = any;
// 提示词全部来自插件自带
import {
  PROMPT_FIELD_SURVIVAL_AI_BRAIN,
  PROMPT_FIELD_SURVIVAL_MAP_GENER,
  PROMPT_FIELD_SURVIVAL_QUEST_GENER,
  PROMPT_FIELD_SURVIVAL_SHOP_GENER,
} from "./plugins.prompts";

type Input = Record<string, any>;
type Result = { ok: boolean; output?: Record<string, any>; error?: string };

const num = (v: unknown, d: number, min: number, max: number): number => {
  const f = Number(v);
  if (!Number.isFinite(f)) return d;
  return Math.min(max, Math.max(min, f));
};
const pickStr = (v: any, def: string): string => {
  if (typeof v === "string") return v;
  if (v == null) return def;
  if (typeof v === "object") {
    for (const k of ["name", "label", "title", "cn", "zh", "chinese"]) {
      if (typeof v[k] === "string" && v[k]) return v[k] as string;
    }
    return def;
  }
  return typeof v === "number" || typeof v === "boolean" ? String(v) : def;
};

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    p.finally(() => { if (timer) clearTimeout(timer); }),
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(msg)), ms); }),
  ]);
}

/** 从 LLM 文本提取 JSON（容忍围栏/废话） */
function extractJson(text: string): Record<string, any> | null {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  t = t.replace(/^\s*(?:好的|here'?s? (?:the|is)|以下|下面).*?\n/i, "");
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  const candidate = t.slice(s, e + 1);
  try { const p = JSON.parse(candidate); if (p && typeof p === "object") return p; } catch { /* 尝试修复 */ }
  try { const p = JSON.parse(candidate.replace(/(?<!\\)\n(?=[^"]*")/g, "\\n")); if (p && typeof p === "object") return p; } catch { /* fall through */ }
  return null;
}
function extractJsonAny(text: string): any | null {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const trySlice = (s: number, e: number): any | null => (s < 0 || e <= s ? null : (() => { try { return JSON.parse(t.slice(s, e + 1)); } catch { return null; } })());
  const iObj = t.indexOf("{"), iArr = t.indexOf("[");
  if (iArr >= 0 && (iObj < 0 || iArr < iObj)) {
    const arr = trySlice(iArr, t.lastIndexOf("]"));
    if (arr) return arr;
  }
  return extractJson(text) || trySlice(iArr, t.lastIndexOf("]"));
}

/* ============================================================
   地图 sanitize / merge / fallback（field-survival 业务，随宿主整改搬回）
   ============================================================ */
function sanitizeMap(map: Record<string, any>): Record<string, any> {
  const zones = Array.isArray(map.zones) ? map.zones.slice(0, 5) : [];
  const chests = Array.isArray(map.chests) ? map.chests.slice(0, 4) : [];
  const potions = Array.isArray(map.potions) ? map.potions.slice(0, 3) : [];
  const archetypes = Array.isArray(map.enemy_archetypes) ? map.enemy_archetypes.slice(0, 3) : [];
  return {
    theme: String(map.theme || "野外·清晨").slice(0, 40),
    narration: String(map.narration || "").slice(0, 400),
    zones: zones.map((z: any, i: number) => ({
      name: String(z?.name || `区域${i + 1}`).slice(0, 20),
      x: num(z?.x, 480, 40, 920), y: num(z?.y, 300, 120, 560), r: num(z?.r, 100, 60, 160),
      kind: ["safe", "danger", "loot", "quest"].includes(String(z?.kind)) ? String(z.kind) : "danger",
      desc: String(z?.desc || "").slice(0, 80),
    })),
    enemy_archetypes: archetypes.map((a: any, i: number) => ({
      id: String(a?.id || `enemy_${i + 1}`).slice(0, 32),
      name: String(a?.name || `敌人${i + 1}`).slice(0, 20),
      lv: num(a?.lv, 1, 1, 4), hp: num(a?.hp, 40, 30, 90), atk: num(a?.atk, 6, 4, 12),
      def: num(a?.def, 2, 0, 5), speed: num(a?.speed, 1.4, 0.8, 2.0),
      bounty: { exp: num(a?.bounty?.exp, 10, 6, 18), money: num(a?.bounty?.money, 8, 4, 14) },
      color: /^#[0-9a-f]{6}$/i.test(String(a?.color)) ? String(a.color) : "#9b3a3a",
    })),
    chests: chests.map((c: any) => ({
      x: num(c?.x, 700, 40, 920), y: num(c?.y, 200, 120, 560), tier: num(c?.tier, 1, 1, 3),
      loot: { exp: num(c?.loot?.exp, 15, 10, 30), money: num(c?.loot?.money, 12, 8, 25), item: String(c?.loot?.item || "").slice(0, 20) },
    })),
    potions: potions.map((p: any) => ({ x: num(p?.x, 300, 40, 920), y: num(p?.y, 420, 120, 560), heal: num(p?.heal, 40, 30, 60) })),
    waves: Array.isArray(map.waves)
      ? map.waves.slice(0, 3).map((w: any) => ({ archetype: String(w?.archetype || "enemy_1").slice(0, 32), count: num(w?.count, 3, 2, 4), interval: num(w?.interval, 600, 400, 900) }))
      : [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: String(map.notes || "").slice(0, 200),
  };
}
function fallbackMap(): Record<string, any> {
  return sanitizeMap({
    theme: "野外·清晨", narration: "薄雾笼罩着这片荒野，远处传来低沉的嘶吼。收拢心神，活下去。",
    zones: [
      { name: "营地", x: 480, y: 300, r: 120, kind: "safe", desc: "相对开阔的临时营地" },
      { name: "荒地", x: 720, y: 420, r: 140, kind: "danger", desc: "视野开阔的危险荒地" },
      { name: "废墟", x: 240, y: 200, r: 110, kind: "loot", desc: "可能残留物资的废墟" },
    ],
    enemy_archetypes: [{ id: "enemy_1", name: "荒野游荡者", lv: 1, hp: 40, atk: 6, def: 2, speed: 1.4, bounty: { exp: 10, money: 8 }, color: "#9b3a3a" }],
    chests: [
      { x: 240, y: 200, tier: 1, loot: { exp: 15, money: 12, item: "干粮" } },
      { x: 810, y: 180, tier: 2, loot: { exp: 20, money: 18, item: "急救包" } },
    ],
    potions: [{ x: 300, y: 420, heal: 40 }, { x: 660, y: 260, heal: 40 }],
    waves: [{ archetype: "enemy_1", count: 3, interval: 600 }],
    notes: "fallback map（LLM 不可用时）",
  });
}
function mergeMap(current: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const merged: Record<string, any> = { ...current };
  for (const k of Object.keys(patch)) {
    if (patch[k] !== undefined && patch[k] !== null && patch[k] !== "") merged[k] = patch[k];
  }
  return sanitizeMap(merged);
}
function sanitizeShop(out: Record<string, any>): Record<string, any> {
  const goods = Array.isArray(out?.goods) ? out.goods.slice(0, 14) : [];
  const KINDS = ["consumable", "material", "equipment", "skill_book", "quest"];
  const RARITIES = ["common", "fine", "rare", "epic", "legend"];
  return {
    goods: goods.map((g: any, i: number) => ({
      name: pickStr(g?.name, `物资${i + 1}`).slice(0, 20),
      price: num(g?.price, 50, 1, 9999),
      kind: KINDS.includes(String(g?.kind)) ? String(g.kind) : "material",
      rarity: RARITIES.includes(String(g?.rarity)) ? String(g.rarity) : "common",
      heal: num(g?.heal, 0, 0, 200),
      desc: pickStr(g?.desc, "").slice(0, 60),
    })),
  };
}
function sanitizeQuests(out: any): Record<string, any> {
  const QUEST_TYPES = ["kill", "gather", "escort", "deliver", "explore", "talk"];
  const QUEST_KINDS = ["kill", "gather", "arrive", "talk", "explore"];
  const rawList: any[] = Array.isArray(out) ? out : Array.isArray(out?.quests) ? out.quests : [];
  const quests = rawList.slice(0, 6).map((q: any, i: number) => {
    const objectives = (Array.isArray(q?.objectives) ? q.objectives : []).slice(0, 3).map((o: any) => {
      const kind = QUEST_KINDS.includes(String(o?.kind)) ? String(o.kind) : "kill";
      const obj: Record<string, any> = { kind, count: num(o?.count, 1, 1, 12) };
      const t = pickStr(o?.target, "").trim(); if (t) obj.target = t.slice(0, 20);
      const m = pickStr(o?.map, "").trim(); if (m) obj.map = m.slice(0, 40);
      if (o?.x !== undefined && o?.y !== undefined) { obj.x = num(o.x, 0, -2000, 2000); obj.y = num(o.y, 0, -2000, 2000); }
      if (kind === "arrive" || kind === "explore") obj.radius = num(o?.radius, 4, 0.5, 40);
      if (o?.confirm === true) obj.confirm = true;
      const uid = pickStr(o?.uid, "").trim(); if (uid) obj.uid = uid.slice(0, 24);
      return obj;
    });
    if (!objectives.length) objectives.push({ kind: "kill", target: "湮物", count: 3 });
    let type = pickStr(q?.type, "").trim();
    if (!QUEST_TYPES.includes(type)) {
      const k = String(objectives[0].kind);
      type = k === "kill" ? "kill" : k === "gather" ? "gather" : k === "talk" ? "talk" : k === "explore" ? "explore" : "deliver";
    }
    const reward: Record<string, any> = { exp: num(q?.reward?.exp, 60, 0, 400), money: num(q?.reward?.money, 40, 0, 300) };
    const items = (Array.isArray(q?.reward?.items) ? q.reward.items : []).slice(0, 2)
      .map((it: any) => ({ name: pickStr(it?.name, "").trim().slice(0, 20), count: num(it?.count, 1, 1, 99) }))
      .filter((it: { name: string }) => !!it.name);
    if (items.length) reward.items = items;
    const def: Record<string, any> = {
      id: pickStr(q?.id, "").trim().slice(0, 24) || `QAI${String(i + 1).padStart(2, "0")}`,
      title: pickStr(q?.title, "").trim().slice(0, 12) || `委托${i + 1}`,
      type, giver: pickStr(q?.giver, "任务板").trim().slice(0, 20) || "任务板",
      desc: pickStr(q?.desc, "").trim().slice(0, 200), level: num(q?.level, 1, 1, 60),
      objectives, reward,
    };
    const map = pickStr(q?.map, "").trim(); if (map) def.map = map.slice(0, 40);
    const tl = Math.round(num(q?.timeLimitTicks, 0, 0, 10_000_000)); if (tl > 0) def.timeLimitTicks = tl;
    if (q?.repeat === true) def.repeat = true;
    return def;
  });
  return { quests };
}

/* ============================================================
   通用通道调用（宿主 PluginAiChannel 契约）
   ============================================================ */
async function aiChannel(context: Ctx, input: Input, aiConfigKey?: string, caller = ""): Promise<Result> {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  // agentName 仅作日志标识；路由完全按 input 契约
  return run(caller || "plugin-ai-channel", input, aiConfigKey);
}

/* ============================================================
   主入口：旧 agent 名 → 插件内业务逻辑 → 通用通道
   ============================================================ */
export async function pluginAgentRun(context: Ctx, agentName: string, input: Input): Promise<Result> {
  const name = String(agentName || "").trim();

  /* ---- 地图生成（业务：拼装 userPrompt + sanitize/merge/fallback 都在插件） ---- */
  if (name === "field-survival-map-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_MAP_GENER);
    const parts: string[] = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    if (input?.currentMap) {
      parts.push("【当前地图 JSON（增量维护，只输出需变更字段）】\n" + JSON.stringify(sanitizeMap(input.currentMap)));
      parts.push("【变化摘要】\n" + String(input?.changeSummary || "（无）"));
    }
    const r = await aiChannel(context, {
      channel: "text", systemPrompt: sys, userPrompt: parts.join("\n\n"), timeoutMs: 15000,
    }, undefined, name);
    if (!r.ok) return { ok: false, error: r.error, output: fallbackMap() };
    const parsed = extractJson(String((r.output as any)?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败", output: fallbackMap() };
    return { ok: true, output: input?.currentMap ? mergeMap(input.currentMap, parsed) : sanitizeMap(parsed) };
  }

  /* ---- 商城生成 ---- */
  if (name === "field-survival-shop-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_SHOP_GENER);
    const parts: string[] = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    parts.push("【常驻世界书条目】\n" + String(input?.worldBookDigest || "（无）"));
    parts.push("【用户参数卡】\n" + JSON.stringify(input?.playerCard || {}));
    const r = await aiChannel(context, {
      channel: "text", systemPrompt: sys, userPrompt: parts.join("\n\n"), timeoutMs: 30000,
    }, undefined, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJson(String((r.output as any)?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: sanitizeShop(parsed) };
  }

  /* ---- 任务板委托生成 ---- */
  if (name === "field-survival-quest-gener") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_QUEST_GENER);
    const parts: string[] = [];
    parts.push("【故事动态数据】\n" + String(input?.storyDigest || "（无）"));
    parts.push(`【当前地图】${String(input?.mapName || "未知")}`);
    parts.push(`【玩家等级】${Number(input?.playerLevel ?? 1)}`);
    parts.push(`【需要生成数量】${Number(input?.count ?? 3)}`);
    parts.push("【已发布任务标题（不要重复）】\n" +
      (Array.isArray(input?.existingTitles) && input.existingTitles.length ? input.existingTitles.map(String).join("、") : "（无）"));
    const r = await aiChannel(context, {
      channel: "text", systemPrompt: sys, userPrompt: parts.join("\n\n"), timeoutMs: 20000,
    }, undefined, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJsonAny(String((r.output as any)?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: sanitizeQuests(parsed) };
  }

  /* ---- AI 托管大脑：决策 JSON 直通 ---- */
  if (name === "field-survival-ai-brain") {
    const sys = String(input?.systemPrompt || PROMPT_FIELD_SURVIVAL_AI_BRAIN);
    const userPrompt = String(input?.userPrompt || "").trim();
    if (!userPrompt) return { ok: false, error: "AI 大脑缺少 userPrompt（插件前端未提供实时感知）" };
    const r = await aiChannel(context, {
      channel: "text", systemPrompt: sys, userPrompt, timeoutMs: 15000,
    }, undefined, name);
    if (!r.ok) return { ok: false, error: r.error };
    const parsed = extractJson(String((r.output as any)?.text ?? ""));
    if (!parsed) return { ok: false, error: "LLM 输出解析失败" };
    return { ok: true, output: parsed };
  }

  /* ---- 角色发言器（宿主持有的 task-speaker-agent 提示词经 promptCode 通用注册表取） ---- */
  if (name === "task-speaker-agent") {
    const mode = String(input?.mode || "response").trim();
    const npcName = String(input?.npcName || "???").trim() || "???";
    const npcCard = input?.npcCard ?? null;
    const isNeutral = input?.isNeutral === true;
    const userText = input?.userText ?? null;
    const lastResp = String(input?.lastResp || "").trim();
    const ctxObj = (input?.context || {}) as Record<string, unknown>;
    const roleHint = isNeutral
      ? "你是旁白 / 环境叙述者（描述场景氛围，不代替玩家发言）"
      : `你是角色「${npcName}」，正在与玩家面对面交谈`;
    const parts: string[] = [`【角色】${roleHint}`];
    if (npcCard) parts.push("【角色人设 / 参数卡】\n" + (typeof npcCard === "string" ? npcCard : JSON.stringify(npcCard)));
    parts.push("【故事背景】\n" + String(ctxObj.storyDigest || "（无）"));
    parts.push(`【玩家等级】${Number(ctxObj.playerLevel ?? 1)}`);
    parts.push(`【最近对话】${lastResp || "（无）"}`);
    parts.push(`【玩家本轮输入】${userText ? String(userText) : "（玩家没有说话，请你主动开腔推进对话）"}`);
    parts.push(mode === "options"
      ? "【输出要求】输出玩家此刻可以说的 3 句发言选项（站在玩家立场、简短口语化、每句 ≤ 20 字）。只输出一个 JSON 数组，例如 [\"…\",\"…\",\"…\"]，不要任何解释文字。"
      : `【输出要求】只输出「${npcName}」本轮的台词本身（1-3 句、口语化、有推进感），不要 JSON 包装、不要前缀标签、不要写"作为NPC"这类元说明。`);
    const formatOverride = mode === "options"
      ? "\n\n【本轮输出格式覆盖】忽略上文任何 JSON 对象格式要求。本轮只输出一个 JSON 字符串数组，包含 3 个玩家发言选项，例如 [\"…\",\"…\",\"…\"]。不要输出除该数组以外的任何文字。"
      : "\n\n【本轮输出格式覆盖】忽略上文任何 JSON 对象格式要求。本轮只输出纯台词文本本身（1-3 句），不要 JSON 包装、不要 speaker/content 字段、不要代码围栏、不要引号包裹。";
    const r = await aiChannel(context, {
      channel: "text",
      systemPrompt: `${String(input?.systemPrompt || "")}${formatOverride}`,
      userPrompt: parts.join("\n\n"),
      promptCode: input?.systemPrompt ? undefined : "task-speaker-agent", // 插件没带提示词 → 宿主持有的任务模式提示词注册表
      timeoutMs: 15000,
    }, undefined, name);
    if (!r.ok) return { ok: false, error: r.error };
    const raw = String((r.output as any)?.text ?? "").trim();
    const text = raw.replace(/^\s*```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "").replace(/^"([\s\S]*)"$/, "$1").trim();
    if (!text) return { ok: false, error: "角色发言器返回空文本" };
    return { ok: true, output: { text } };
  }

/* ---- 实体形象生图（sprite 专属业务）：要透明底，抠图决策在插件 ----
   * 生成后走宿主通用抠图能力分离背景（matting:true）；未配置/失败保留原图，
   * output.matting 告知插件实际状态（skipped / 厂商名），前端展示用。
   * ★ 2026-12-12 用户要求「抠图方式可选」：input.mattingMode 决定走哪条路——
   *   "backend"（默认）：宿主背景分离模型（人像分离，角色准、载具不准）
   *   "chroma"：宿主不抠图，靠提示词里的纯品红底 + 前端色键抠图
   *   显式传 matting:false 也会关掉宿主抠图（向后兼容）。 */
  if (name === "field-survival-sprite-gener" || name === "convoy-doomsday-sprite-img") {
    const mode = String((input as any)?.mattingMode || "backend");
    const wantMatting = mode !== "chroma" && (input as any)?.matting !== false;
    const r = await aiChannel(context, { ...input, channel: "image", matting: wantMatting }, (input as any)?.aiConfigKey, name);
    if (!r.ok) return r;
    return { ok: true, output: { ...(r.output || {}), matting: String((r.output as any)?.matting || "skipped"), mattingMode: mode } };
  }

  /* ---- 通用 image 契约（路段背景等）：直接透传 ---- */
  if (input?.channel === "image" || input?.prompt != null) {
    return aiChannel(context, { channel: "image", ...input }, (input as any)?.aiConfigKey, name);
  }

  /* ---- plugin-llm / 其他带 systemPrompt 的文本调用：透传 ---- */
  if (input?.systemPrompt) {
    return aiChannel(context, {
      channel: "text",
      systemPrompt: String(input.systemPrompt),
      userPrompt: String(input.userPrompt ?? input.prompt ?? ""),
      parseJson: input?.parseJson,
      timeoutMs: input?.timeoutMs,
    }, (input as any)?.aiConfigKey, name);
  }

  return { ok: false, error: `未知插件 agent: ${name}（宿主已不认识插件 agent 名，请在插件 pluginAgentClient 内实现）` };
}
