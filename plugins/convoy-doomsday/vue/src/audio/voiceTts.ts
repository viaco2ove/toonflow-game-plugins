// voiceTts.ts - 角色语音朗读（2026-12-10 音效设置「语音」开关）
//
// ★ 2026-12-10 用户定调：开了语音就用**语音大模型**生成——「就调用后端接口而已」。
//   引擎链：**AI 语音优先**（POST /voice/preview，宿主已配语音模型即生效），
//   失败自动降级浏览器内置 speechSynthesis（永不哑）。
//   通道细节：
//     · dev（vite dev / dev-host 桩）：/toon-api 前缀——桩代理转发 SERVICE_URL 并注入
//       auth_token（vite.config.ts server.middlewares.use("/toon-api")），前端免 token；
//     · 安装态：iframe 与宿主后端同源，直接 /voice/preview，Authorization 用 iframe
//       src 里的 JWT（assets.ts resolveAssetPath 同源口径）；
//     · 响应 success({ audioUrl })：data: 开头直接播；相对路径补 /toon-api 前缀（dev）。
// 约定：
//   1. 开关与音量落 localStorage（设备级偏好，不进角色存档，同音效面板口径）。
//   2. 三个来源独立开关（短信/剧情/弹幕），可同时开。
//   3. 队列串行朗读：新消息排队，当前句播完接下一条；同源不打断。
//   4. AI 失败连续 3 次 → 本次会话直接走浏览器合成（避免每句都等超时），可刷新恢复。
export type VoiceKind = "sms" | "plot" | "barrage";

export const VOICE_KINDS: VoiceKind[] = ["sms", "plot", "barrage"];

export const VOICE_KIND_LABEL: Record<VoiceKind, string> = {
  sms: "短信语音",
  plot: "剧情语音",
  barrage: "弹幕语音",
};

interface VoicePrefs {
  sms: boolean;
  plot: boolean;
  barrage: boolean;
  /** 语音音量 0~1 */
  volume: number;
}

const LS_KEY = "convoy_voice_prefs_v1";
/** ★ 降级持久化键（localStorage 写不进去时用，走 t_plugin_session_data，会话级共享） */
const PD_KEY = "convoy_voice_prefs";
/** 队列上限（防止长时间不看屏幕时堆积过多） */
const QUEUE_MAX = 20;

const DEFAULTS: VoicePrefs = { sms: false, plot: false, barrage: false, volume: 0.9 };

let prefs: VoicePrefs = loadPrefs();
/** ★ 本机存储是否写不进去（localStorage 配额满等）——设置面板据此提示用户 */
let storageFailed = false;

function loadPrefs(): VoicePrefs {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { ...DEFAULTS };
    const o = JSON.parse(raw);
    return {
      sms: o?.sms === true,
      plot: o?.plot === true,
      barrage: o?.barrage === true,
      volume: typeof o?.volume === "number" ? Math.max(0, Math.min(1, o.volume)) : DEFAULTS.volume,
    };
  } catch {
    return { ...DEFAULTS };
  }
}
/**
 * ★ 持久化：localStorage 优先；写不进去（QuotaExceededError——本机装了大地图集时
 *   dev-host 桩会把 pluginData 镜像进 localStorage，很容易顶满 5MB 上限）则
 *   降级写 pluginData（t_plugin_session_data，会话级共享、跨刷新有效），并置 storageFailed。
 */
function savePrefs(): void {
  const payload = JSON.stringify(prefs);
  try {
    localStorage.setItem(LS_KEY, payload);
    storageFailed = false;
    return;
  } catch (e) {
    storageFailed = true;
    console.warn("[voiceTts] localStorage 写入失败（配额满？），语音设置降级保存到会话数据：", e);
  }
  try {
    // 动态 import，避免模块初始化期的循环依赖
    void import("../toonflowJsApi")
      .then((m) => { void m.toonflowJsApi?.pluginData?.set?.(PD_KEY, payload)?.catch?.(() => {}); })
      .catch(() => { /* ignore */ });
  } catch { /* ignore */ }
}

/** 本机存储是否不可用（设置面板提示用） */
export function voiceStorageFailed(): boolean {
  return storageFailed;
}

/** 初始化时从 pluginData 兜底回填（localStorage 为空但之前降级存过） */
export async function hydrateVoicePrefsFromStore(): Promise<void> {
  try {
    if (localStorage.getItem(LS_KEY)) return;   // 本地已有 → 不覆盖
    const m = await import("../toonflowJsApi");
    const v = await m.toonflowJsApi?.pluginData?.get?.(PD_KEY);
    if (!v || typeof v !== "object") return;
    const o: any = v;
    prefs = {
      sms: o.sms === true,
      plot: o.plot === true,
      barrage: o.barrage === true,
      volume: typeof o.volume === "number" ? Math.max(0, Math.min(1, o.volume)) : DEFAULTS.volume,
    };
  } catch { /* ignore */ }
}

/** 语音可用性：AI 通道（宿主语音大模型）不受浏览器能力限制，恒可用；浏览器不支持
 *  speechSynthesis 时只是失去降级兜底。 */
export function voiceSupported(): boolean {
  return true;
}

/** 某来源是否开启 */
export function isVoiceEnabled(kind: VoiceKind): boolean {
  return prefs[kind] === true;
}

/** 设置某来源开关（顺带解锁浏览器音频策略） */
export function setVoiceEnabled(kind: VoiceKind, on: boolean): void {
  prefs[kind] = on;
  savePrefs();
  if (on) primeSpeech();
}

/** 三个开关全开/全关 */
export function setAllVoiceEnabled(on: boolean): void {
  for (const k of VOICE_KINDS) prefs[k] = on;
  savePrefs();
  if (on) primeSpeech();
}

/** 语音音量 */
export function getVoiceVolume(): number {
  return prefs.volume;
}
export function setVoiceVolume(v: number): void {
  prefs.volume = Math.max(0, Math.min(1, Number(v) || 0));
  savePrefs();
}

/** 试听（强制朗读一句，忽略来源开关；用于设置页试听） */
export function previewVoice(text = "车队已驶入新的路段，注意路况。", roleId = "preview"): void {
  speakVoice(text, "plot", { roleId, force: true });
}

/** 朗读一条消息（按来源开关判断；force=忽略开关） */
export function speakVoice(
  text: string,
  kind: VoiceKind,
  opts?: { roleId?: string; roleName?: string; force?: boolean },
): void {
  const t = String(text || "").trim();
  if (!t) return;
  if (!opts?.force && !isVoiceEnabled(kind)) return;
  speak(t, kind, opts);
}

/* ---------------- ★ AI 语音通道（宿主语音大模型 /voice/preview） ---------------- */

/** 同句缓存（roleId+text → audioUrl），重复台词/重播免二次生成 */
const AI_CACHE = new Map<string, string>();
const AI_CACHE_MAX = 40;
/** 连续失败计数：≥3 → 本会话直接走浏览器合成（刷新恢复） */
let aiFailCount = 0;
let aiBroken = false;
/** 最近一次 AI 失败原因（设置面板/调试可查） */
let aiLastError = "";

/** dev（vite dev 桩）走 /toon-api 代理（注入 auth_token）；安装态同源直调 */
function aiBasePrefix(): string {
  return import.meta.env.DEV ? "/toon-api" : "";
}

/** 安装态 iframe src 里的 JWT（assets.ts 同源口径）；dev 下代理自注入，可为空 */
function aiToken(): string {
  try {
    let t = new URLSearchParams(window.location.search).get("token") || "";
    if (!t && window.location.hash.includes("?")) {
      t = new URLSearchParams(window.location.hash.slice(window.location.hash.indexOf("?") + 1)).get("token") || "";
    }
    return t || "";
  } catch { return ""; }
}

function aiCacheKey(text: string, roleId: string): string {
  return roleId + "::" + text;
}

/** 调宿主 /voice/preview 生成语音，返回可播放的 URL（data: 或相对/绝对路径）；失败 null */
async function aiTtsUrl(text: string, roleId: string): Promise<string | null> {
  const key = aiCacheKey(text, roleId);
  const hit = AI_CACHE.get(key);
  if (hit) return hit;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 20000);
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const tk = aiToken();
    if (tk) headers["Authorization"] = "Bearer " + tk;
    const resp = await fetch(aiBasePrefix() + "/voice/preview", {
      method: "POST",
      headers,
      body: JSON.stringify({ text: text.slice(0, 300), mode: "text" }),
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const j: any = await resp.json().catch(() => null);
    let url = String(j?.data?.audioUrl || "").trim();
    if (!url) throw new Error("no audioUrl");
    // audioProxy 相对路径：dev 下补 /toon-api 前缀（安装态同源原样）
    if (!url.startsWith("data:") && !/^https?:/i.test(url) && import.meta.env.DEV) url = aiBasePrefix() + url;
    if (AI_CACHE.size >= AI_CACHE_MAX) AI_CACHE.clear();
    AI_CACHE.set(key, url);
    aiFailCount = 0;
    return url;
  } catch (e: any) {
    aiFailCount++;
    aiLastError = String(e?.message || e);
    if (aiFailCount >= 3 && !aiBroken) {
      aiBroken = true;
      console.warn("[voiceTts] AI 语音连续失败（" + aiLastError + "），本次会话降级浏览器合成（刷新可重试）");
    }
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** AI 通道是否已整体降级（设置面板可显示状态） */
export function voiceAiBroken(): boolean {
  return aiBroken;
}
export function voiceAiLastError(): string {
  return aiLastError;
}

/* ---------------- 队列引擎 ---------------- */

interface QueueItem {
  text: string;
  kind: VoiceKind;
  roleId: string;
}
const queue: QueueItem[] = [];
let speaking = false;
let currentAudio: HTMLAudioElement | null = null;

/** 首次开启时用一句极短的空语音「解锁」浏览器自动播放策略（降级通道用；AI 通道 Audio.play 也需手势） */
function primeSpeech(): void {
  try {
    if (typeof window !== "undefined" && window.speechSynthesis) {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
  } catch { /* ignore */ }
}

/** 按角色 id 哈希出稳定的 pitch/rate（浏览器合成兜底用，让不同角色听着略有差异） */
function roleTone(roleId: string): { pitch: number; rate: number } {
  let h = 0;
  const s = roleId || "";
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  const a = Math.abs(h);
  return {
    pitch: 0.85 + (a % 31) / 100,        // 0.85 ~ 1.15
    rate: 0.96 + ((a >> 5) % 13) / 100,   // 0.96 ~ 1.08
  };
}

/** 选中文音色（降级通道用；优先 zh-CN / zh-*） */
function pickVoice(): SpeechSynthesisVoice | null {
  try {
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const zh = voices.filter((v) => /^zh/i.test(v.lang || ""));
    if (!zh.length) return null;
    const cn = zh.find((v) => /zh[-_]CN/i.test(v.lang || ""));
    return cn || zh[0];
  } catch {
    return null;
  }
}

/** 入队并按需开播 */
function speak(text: string, kind: VoiceKind, opts?: { roleId?: string; force?: boolean }): void {
  if (queue.length >= QUEUE_MAX) queue.shift();
  queue.push({ text, kind, roleId: String(opts?.roleId || "") });
  void pump();
}

/** 串行泵：AI 语音大模型优先，失败/异常降级浏览器 speechSynthesis */
async function pump(): Promise<void> {
  if (speaking) return;
  const item = queue.shift();
  if (!item) return;
  speaking = true;
  if (!aiBroken) {
    const url = await aiTtsUrl(item.text, item.roleId);
    if (url) {
      try {
        const audio = new Audio(url);
        audio.volume = prefs.volume;
        audio.onended = () => { speaking = false; currentAudio = null; void pump(); };
        audio.onerror = () => { speaking = false; currentAudio = null; void pump(); };
        currentAudio = audio;
        await audio.play();
        return;   // AI 通道接管，播完由 onended 接力
      } catch { /* 播放失败 → 落到浏览器合成 */ }
    }
  }
  speakFallback(item);
}

/** 浏览器合成兜底 */
function speakFallback(item: QueueItem): void {
  try {
    if (typeof window === "undefined" || !window.speechSynthesis) {
      speaking = false;
      void pump();
      return;
    }
    const u = new SpeechSynthesisUtterance(item.text);
    const v = pickVoice();
    if (v) u.voice = v;
    u.lang = v?.lang || "zh-CN";
    const tone = roleTone(item.roleId);
    u.pitch = tone.pitch;
    u.rate = tone.rate;
    u.volume = prefs.volume;
    u.onend = () => { speaking = false; void pump(); };
    u.onerror = () => { speaking = false; void pump(); };
    window.speechSynthesis.speak(u);
  } catch {
    speaking = false;
    void pump();
  }
}

/** 清空队列并停止当前朗读（切场景/关面板时用） */
export function clearVoiceQueue(): void {
  queue.length = 0;
  try {
    currentAudio?.pause();
  } catch { /* ignore */ }
  currentAudio = null;
  try {
    window.speechSynthesis?.cancel();
  } catch { /* ignore */ }
  speaking = false;
}

/** 当前队列长度（调试/测试用） */
export function voiceQueueLength(): number {
  return queue.length + (speaking ? 1 : 0);
}

/** 语音开关与音量快照（设置页初始化用） */
export function voicePrefsSnapshot(): VoicePrefs {
  return { ...prefs };
}
