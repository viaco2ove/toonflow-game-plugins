/**
 * 台词语音（0.7.0 起三档，1.3.2 起「后端语音」真能出声，1.3.4 起「念完再翻页」）：
 *   off  —— 不念
 *   host —— 后端语音：宿主（Toonflow App / 宿主 dev 桩）的语音大模型合成，拿 audioUrl 播
 *   say  —— 语音朗读：浏览器 speechSynthesis（零延迟、离线可用）
 * host 档在没宿主 / 超时 / 合成失败时自动回落到 say，不打扰对局。
 *
 * ★ 1.3.2 关键修正（对照 convoy-doomsday 的 voiceTts.ts 得出的结论）：
 *   只靠 postMessage(`tf_plugin_tts`) 请宿主合成是不行的——那条路要宿主那边**有音色绑定**，
 *   没绑定宿主直接回 ok:false，表现就是「根本没调用宿主的大模型语音」。
 *   convoy 用的是**直接打宿主后端**：`POST /voice/preview`（dev 走 vite 的 `/toon-api`
 *   代理并注入 auth_token；装进 App 后 iframe 与宿主同源，直接打 + 带 src 里的 token）。
 *   所以这里改成两条通道都试：先 postMessage（能拿到角色音色最好），不行就 /voice/preview，
 *   再不行才朗读。dev 页现在也能真的走宿主语音模型。
 *
 * ★ 1.3.4 关键修正（进场「一闪而过」+「感觉没调用宿主语音」的根因）：
 *   1) `speak()` 以前是 fire-and-forget：下一句一开口就 `cancelVoice()`，把上一句**在途的合成**
 *      直接作废（token 不匹配就 return）——后端一句要 5~9 秒，而字幕 0.7~2.4 秒就翻页，
 *      结果是「钱花了、音频扔了、一句都没播出来」。
 *   2) 现在：合成结果**一律进缓存**（同一句只发一次请求，在途的用 inflight 去重），
 *      只有「播放」受 token 控制；`speak()` 返回 Promise，播完才 resolve，
 *      播放队列可以等它（设置里的「等语音播完再翻页」）。
 *   3) 新增 `prefetchVoice()`：整段台词一开始就并发（3 路）预合成，轮到那句时直接播，
 *      把 5~9 秒的合成等待摊掉。
 */
import { settings } from "./settings";
import { hasHost, hostTts } from "./bridge";

let picked: SpeechSynthesisVoice | null = null;
let loaded = false;

/* ── 后端语音播放状态 ── */
let audioEl: HTMLAudioElement | null = null;
let ttsToken = 0;
/** 已合成过的台词 → audioUrl，避免同一句重复花钱 */
const urlCache = new Map<string, string>();
/** 正在合成中的台词（同一句只发一次请求，谁先要谁等同一个 Promise） */
const inflight = new Map<string, Promise<SynthResult>>();
/** 正在等「这句播完」的收尾回调：换句 / 取消时一起收掉，免得播放队列卡死 */
const fins = new Set<() => void>();
let lastSource = "";
let lastError = "";
/** 最近一次合成走的是哪条通道（设置面板显示，能自证） */
let lastVia = "";
const HOST_TIMEOUT = 25000;
const PREVIEW_TIMEOUT = 25000;
/** postMessage 通道要宿主立刻回应（它只是转发，不该慢）；慢就等于宿主没实现 */
const BRIDGE_TIMEOUT = 15000;
const HOST_FAIL_LIMIT = 3;
let hostFailStreak = 0;
/** 最近一次宿主合成成功耗时（ms），设置面板里显示，能自证真的走了宿主 */
let hostLatency = 0;
/** 两通道都判死的原因（不空 = 放弃后端语音，本场只朗读） */
let hostBroken = "";
/** 判死的时间点：过一阵自动再给一次机会，别因为一次抖动整局哑火 */
let hostBrokenAt = 0;
/** 判死后多久自动重试（ms） */
const HOST_REVIVE_MS = 60000;
/** /voice/preview 通道最近一次失败原因（诊断用，成功则清空） */
let httpLastError = "";
let httpOkCount = 0;

/** 一句最多念多少字：后端一句 80 字≈15 秒，再长会把整局拖死 */
const HOST_MAX = 80;
const SAY_MAX = 70;
/** 单句播放兜底超时（音频没来 / onended 没触发时别把队列卡死） */
const PLAY_TIMEOUT = 30000;

/** 玩家在设置里重新点「后端语音」= 再给它一次机会 */
export function resetHostTts(): void {
  hostBroken = "";
  hostBrokenAt = 0;
  hostFailStreak = 0;
  httpLastError = "";
}

/** 判死也可能只是上游临时抽风：过了冷静期就自己再试一次 */
function reviveHostIfDue(): void {
  if (hostBroken && hostBrokenAt && Date.now() - hostBrokenAt > HOST_REVIVE_MS) {
    hostBroken = "";
    hostBrokenAt = 0;
    hostFailStreak = 0;
  }
}

const hasTTS = (): boolean =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

function zhVoice(): SpeechSynthesisVoice | null {
  if (!hasTTS()) return null;
  if (picked) return picked;
  const all = window.speechSynthesis.getVoices() || [];
  if (!all.length) return null;
  const zh = all.filter((v) => /^zh|cmn|Chinese/i.test(v.lang + " " + v.name));
  // 偏好：女声/新闻腔优先，Edge 的 natural 语音最好听
  const pref = [/Yunxi/i, /Xiaoxiao/i, /Huihui/i, /Yaoyao/i, /Tingting/i, /Mandarin/i, /natural/i];
  for (const p of pref) {
    const hit = zh.find((v) => p.test(v.name));
    if (hit) {
      picked = hit;
      return hit;
    }
  }
  picked = zh[0] || null;
  return picked;
}

export function primeVoices(): void {
  if (!hasTTS() || loaded) return;
  loaded = true;
  zhVoice();
  window.speechSynthesis.onvoiceschanged = () => {
    picked = null;
    zhVoice();
  };
}

/** 诊断用：设置面板里告诉玩家“这一档到底能不能出声、走的是哪条通道” */
export function voiceInfo(): {
  tts: boolean; name: string; lang: string; total: number; zh: number; mode: string; source: string; error: string; host: boolean;
  /** 最近一次宿主合成耗时（ms，0 = 还没成功过） */
  latency: number;
  /** 宿主连续超时次数 */
  streak: number;
  /** 后端语音被判定为不可用的原因（空 = 还愿意试） */
  broken: string;
  timeout: number;
  /** 最近一次合成走的通道 */
  via: string;
  /** /voice/preview 通道成功次数 */
  httpOk: number;
  /** /voice/preview 通道最近一次失败原因 */
  http: string;
  /** 已经合成好、躺在缓存里的句子数 */
  cached: number;
  /** 正在合成中的句子数 */
  warming: number;
} {
  const all = hasTTS() ? window.speechSynthesis.getVoices() || [] : [];
  const v = hasTTS() ? zhVoice() : null;
  const zh = all.filter((x) => /^zh|cmn|Chinese/i.test(x.lang + " " + x.name)).length;
  return {
    tts: hasTTS(),
    name: v ? v.name : "默认音色",
    lang: v ? v.lang || "zh-CN" : "zh-CN",
    total: all.length,
    zh,
    mode: settings.voiceMode,
    source: lastSource,
    error: lastError,
    host: hasHost(),
    latency: hostLatency,
    streak: hostFailStreak,
    broken: hostBroken,
    timeout: HOST_TIMEOUT,
    via: lastVia,
    httpOk: httpOkCount,
    http: httpLastError,
    cached: urlCache.size,
    warming: inflight.size,
  };
}

function stopHostAudio(): void {
  if (!audioEl) return;
  try {
    audioEl.pause();
    audioEl.src = "";
  } catch {
    /* ignore */
  }
  audioEl = null;
}

function cancelSpeechOnly(): void {
  if (!hasTTS()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

/** 把所有「等这句播完」的回调一起收掉（换句 / 跳过 / 离席时用，队列不会卡住） */
function flushFins(): void {
  if (!fins.size) return;
  const list = [...fins];
  fins.clear();
  for (const f of list) {
    try {
      f();
    } catch {
      /* ignore */
    }
  }
}

/** 只掐播放，不动作废 token（换句时用；在途合成继续跑完进缓存） */
function stopPlaying(): void {
  stopHostAudio();
  cancelSpeechOnly();
  flushFins();
}

/* ── 规则播报通道：跟字幕台词分开记账，字幕换句不会把「念一遍」掐掉 ── */
let rulesToken = 0;
let rulesActive = false;

/** 正在念规则（字幕队列要等它念完再开口，免得两路声音叠在一起） */
export function isReadingRules(): boolean {
  return rulesActive;
}

export function cancelRules(): void {
  rulesToken++;
  rulesActive = false;
  stopPlaying();
}

export function cancelVoice(): void {
  ttsToken++;
  cancelRules();
  stopPlaying();
}

/** 去掉念不出来的符号，控制长度（长句只念前半段，别把节奏拖死） */
function clean(text: string, max = 90): string {
  const t = text
    .replace(/【[^】]*】/g, "")
    .replace(/[「」『』]/g, "")
    .replace(/[·•]/g, "，")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? t.slice(0, max) + "。" : t;
}

export interface SpeakOpt {
  /** 法官/主持人：更低沉、更慢 */
  judge?: boolean;
  /** 座位号：给每个角色一点音高差 */
  seat?: number;
  /** 旁白：更慢更平 */
  narr?: boolean;
  /** 说话人（角色名 / 角色 id）：只用于诊断与宿主 roleId */
  who?: string;
  /** 宿主音色预设 id（/voice/getVoices 返回的 voiceId） */
  voiceId?: string;
  /** 角色自己的克隆参考音频（宿主故事角色的 voiceReferenceAudioPath） */
  refPath?: string;
  /** 没有自有音色时的音高偏移（0.92~1.08，靠 playbackRate 造差异，别全桌一个嗓子） */
  shift?: number;
}

/* ─────────── ★ 1.3.5：每个角色用自己的音色 ───────────
 * 宿主故事角色自带音色（voiceMode=clone + voiceReferenceAudioPath），
 * /voice/preview 的 clone 档拿这份参考音频复刻 → 角色本音。
 * 没有自有音色的角色，用宿主音色预设（voiceId）+ 座位音高偏移区分；
 * 法官/旁白固定用「讲述者」那一档，绝不再跟角色混成一个嗓子。
 */
export interface VoicePreset {
  voiceId: string;
  name: string;
  provider: string;
}

let catalog: VoicePreset[] = [];
let catalogErr = "";
let catalogLoading: Promise<VoicePreset[]> | null = null;
let catalogAt = 0;

/** 等宿主给音色清单（失败 15 秒后才重试，别每句都打一次） */
async function ensureCatalog(): Promise<VoicePreset[]> {
  if (catalog.length) return catalog;
  if (catalogLoading) return catalogLoading;
  if (catalogAt && Date.now() - catalogAt < 15000) return catalog;
  const p = (async () => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 8000);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const tk = apiToken();
      if (tk) headers["Authorization"] = "Bearer " + tk;
      const resp = await fetch(apiPrefix() + "/voice/getVoices", {
        method: "POST",
        headers,
        body: JSON.stringify({ configId: null }),
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const j: any = await resp.json().catch(() => null);
      const list: any[] = Array.isArray(j?.data) ? j.data : [];
      catalog = list
        .map((x: any) => ({ voiceId: String(x?.voiceId || "").trim(), name: String(x?.name || ""), provider: String(x?.provider || "") }))
        .filter((x: VoicePreset) => !!x.voiceId);
      catalogErr = catalog.length ? "" : "宿主没返回可用音色";
      return catalog;
    } catch (e: any) {
      catalogErr = String(e?.message || e);
      return [];
    } finally {
      window.clearTimeout(timer);
      catalogLoading = null;
      catalogAt = Date.now();
    }
  })();
  catalogLoading = p;
  return p;
}

/** 提前把音色清单拉回来（开局前调一次，第一句就不用等） */
export function warmVoiceCatalog(): void {
  void ensureCatalog();
}

/** 宿主的音色库现状（设置面板诊断用） */
export function voiceCatalogInfo(): { count: number; error: string; judge: string } {
  return { count: catalog.length, error: catalogErr, judge: "宿主默认" };
}


function mode(): string {
  return settings.voiceMode || "off";
}

function buildUtterance(line: string, opt: SpeakOpt): SpeechSynthesisUtterance {
  const u = new SpeechSynthesisUtterance(line);
  const v = zhVoice();
  // 没有中文包也别静默：交给浏览器按 lang 自己挑一个能念的音色
  if (v) u.voice = v;
  u.lang = v?.lang || "zh-CN";
  const base = settings.voiceRate || 1;
  if (opt.judge) {
    u.rate = Math.max(0.6, base * 0.86);
    u.pitch = 0.72;
  } else if (opt.narr) {
    u.rate = Math.max(0.6, base * 0.92);
    u.pitch = 0.9;
  } else {
    const s = opt.seat == null ? 0 : opt.seat;
    u.rate = base * (0.97 + (s % 4) * 0.02);
    // 0.8~1.18 之间轮换，让不同座位听得出差别
    u.pitch = 0.84 + ((s * 7) % 5) * 0.07;
  }
  u.volume = Math.max(0, Math.min(1, Number(settings.voiceVol) || 1));
  return u;
}

/** 浏览器朗读：不等它念完（speakAll 排队用） */
function saySpeakRaw(line: string, opt: SpeakOpt, cancelPrev: boolean): void {
  if (!hasTTS()) return;
  if (cancelPrev) cancelSpeechOnly();
  try {
    window.speechSynthesis.speak(buildUtterance(line, opt));
  } catch {
    /* ignore */
  }
}

/** 浏览器朗读：等它念完（队列要靠这个决定什么时候翻下一句） */
function saySpeakAwait(line: string, opt: SpeakOpt, token: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!hasTTS()) {
      resolve();
      return;
    }
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      fins.delete(fin);
      resolve();
    };
    fins.add(fin);
    if (token !== ttsToken) {
      fin();
      return;
    }
    const u = buildUtterance(line, opt);
    u.onend = fin;
    u.onerror = fin;
    try {
      window.speechSynthesis.speak(u);
    } catch {
      fin();
      return;
    }
    window.setTimeout(fin, Math.max(5000, line.length * 420));
  });
}

function style(opt: SpeakOpt): string {
  if (opt.refPath) return "own"; // 角色本音（克隆参考音频）
  return opt.judge ? "judge" : opt.narr ? "narr" : "role";
}

interface Profile {
  /** clone = 拿角色参考音频复刻；text = 宿主预置音色 */
  mode: "clone" | "text";
  refPath: string;
  voiceId: string;
  key: string;
}

/** 这一句该用谁的声音 */
function profileOf(opt: SpeakOpt): Profile {
  const refPath = String(opt.refPath || "").trim();
  if (refPath) return { mode: "clone", refPath, voiceId: "", key: `clone|${refPath}` };
  // ★ 法官 / 旁白：走宿主「会话默认」那一档（就是这副嗓子一直在念主持人词）。
  //   不再硬塞 story_narrator 之类的预置 id——MiMo 这类厂商不认业务预置音色，
  //   塞进去只会 400 Param Incorrect，把整句打到浏览器朗读去。
  const voiceId = String(opt.voiceId || "").trim();
  return { mode: "text", refPath: "", voiceId, key: `text|${voiceId}` };
}

function cacheKey(line: string, opt: SpeakOpt): string {
  return `${profileOf(opt).key}|${line}`;
}

/**
 * 浏览器自动播放策略：合成好了但被拦（NotAllowedError）时，别把这句扔掉，
 * 挂一个「下一次点击/按键就补播」的监听——玩家点一下屏幕就把这句补出来。
 */
let pendingPlayUrl: string | null = null;
function armGestureRetry(url: string): void {
  pendingPlayUrl = url;
  if (typeof document === "undefined") return;
  const events = ["pointerdown", "keydown", "touchstart"] as const;
  const retry = () => {
    const u = pendingPlayUrl;
    pendingPlayUrl = null;
    for (const e of events) document.removeEventListener(e, retry, true);
    if (u) playHostUrl(u);
  };
  for (const e of events) document.addEventListener(e, retry, true);
}

function playHostUrl(url: string): void {
  try {
    stopHostAudio();
    const el = new Audio(url);
    el.volume = Math.max(0, Math.min(1, Number(settings.voiceVol) || 1));
    audioEl = el;
    void el.play().catch((e: any) => {
      if (e && e.name === "NotAllowedError") {
        lastError = "浏览器拦了自动播放（点一下屏幕补播）";
        armGestureRetry(url);
        return;
      }
      lastError = `播放失败 ${String(e)}`;
    });
  } catch (e) {
    lastError = `播放失败 ${String(e)}`;
  }
}

/* ─────────── 通道 B：直接打宿主后端 /voice/preview（convoy-doomsday 同款） ─────────── */

/** dev 走 vite 的 /toon-api 代理（注入 auth_token）；装进 App 后与宿主同源，直接打 */
function apiPrefix(): string {
  return import.meta.env.DEV ? "/toon-api" : "";
}

/** 安装态 iframe src 里带的 JWT（宿主注入）；dev 由代理自注入，可为空 */
function apiToken(): string {
  try {
    let t = new URLSearchParams(window.location.search).get("token") || "";
    if (!t && window.location.hash.includes("?")) {
      const q = window.location.hash.slice(window.location.hash.indexOf("?") + 1);
      t = new URLSearchParams(q).get("token") || "";
    }
    return t || "";
  } catch {
    return "";
  }
}

interface SynthResult {
  ok: boolean;
  url?: string;
  error?: string;
  ms: number;
  via?: string;
}

/* ── 合成节流：MiMo 这类上游很容易限流（实测连着发几句就回 "Too many requests"），
 *    所以一次只放 1 路、每次至少隔 400ms：慢一点，但不会整段哑火。 */
const SYNTH_CONCURRENCY = 1;
const SYNTH_GAP = 400;
let synthBusy = 0;
let lastSynthAt = 0;
const synthWaiters: (() => void)[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

async function gate(): Promise<() => void> {
  while (synthBusy >= SYNTH_CONCURRENCY) {
    await new Promise<void>((r) => synthWaiters.push(r));
  }
  synthBusy++;
  const gap = lastSynthAt + SYNTH_GAP - Date.now();
  if (gap > 0) await sleep(gap);
  lastSynthAt = Date.now();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    synthBusy = Math.max(0, synthBusy - 1);
    const w = synthWaiters.shift();
    if (w) w();
  };
}

/** 请宿主的语音大模型合成一句（/voice/preview，用会话默认的语音模型配置） */
async function previewTts(line: string, opt: SpeakOpt): Promise<SynthResult> {
  const prof = profileOf(opt);
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), PREVIEW_TIMEOUT);
  const release = await gate(); // ★ 上游容易限流：控制并发 + 拉开间隔
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const tk = apiToken();
    if (tk) headers["Authorization"] = "Bearer " + tk;
    const body: Record<string, unknown> = { text: line.slice(0, 300), mode: prof.mode };
    if (prof.mode === "clone") {
      // 角色本音：拿故事角色的参考音频复刻，别再所有人一个嗓子
      body.referenceAudioPath = prof.refPath;
      if (opt.who) body.roleId = opt.who;
    } else if (prof.voiceId) {
      body.voiceId = prof.voiceId;
    }
    const call = async (): Promise<{ status: number; text: string }> => {
      const resp = await fetch(apiPrefix() + "/voice/preview", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      return { status: resp.status, text: await resp.text().catch(() => "") };
    };
    let r = await call();
    // ★ 宿主上游限流（MiMo 会以 400 + "Too many requests" 的形式报）：退让一次再试，
    //   别把这一句判死、更别把整局后端语音判死。
    for (let attempt = 0; attempt < 2 && !(r.status >= 200 && r.status < 300) && isThrottle(r.text); attempt++) {
      await sleep(2000 + attempt * 1500);
      r = await call();
    }
    if (!(r.status >= 200 && r.status < 300)) {
      throw new Error(`HTTP ${r.status}${r.text ? " " + r.text.replace(/\s+/g, " ").slice(0, 120) : ""}`);
    }
    let j: any = null;
    try {
      j = JSON.parse(r.text);
    } catch {
      j = null;
    }
    let url = String(j?.data?.audioUrl || "").trim();
    // 宿主偶尔会用 200 包一个业务错误
    if (!url) throw new Error(`宿主的语音模型没返回 audioUrl${j?.message ? "：" + j.message : ""}`);
    if (!url.startsWith("data:") && !/^https?:/i.test(url) && import.meta.env.DEV) url = apiPrefix() + url;
    httpOkCount++;
    httpLastError = "";
    const via = prof.mode === "clone" ? "宿主后端 角色音（clone）" : prof.voiceId ? `宿主后端 ${prof.voiceId}` : "宿主后端 /voice/preview";
    return { ok: true, url, ms: Date.now() - t0, via };
  } catch (e: any) {
    const msg = String(e?.message || e);
    // 超时是 AbortError，不是「后端坏了」：按超时记账（连续 3 次才判死）
    const isTimeout = e?.name === "AbortError" || /abort/i.test(msg);
    httpLastError = isTimeout ? `合成超时（${Math.round(PREVIEW_TIMEOUT / 1000)}s 没回）` : msg;
    return { ok: false, error: isTimeout ? "timeout" : msg, ms: Date.now() - t0 };
  } finally {
    window.clearTimeout(timer);
    release();
  }
}

/**
 * 合成一句：先请宿主用「角色音色绑定」合成（postMessage，装进 App 才有），
 * 不成再直接打宿主后端 /voice/preview（dev 页也通），失败给原因。
 * ★ 1.3.5：角色本音（clone）合成失败时，退一步用宿主音色预设，最后才用宿主默认音。
 */
async function synthesize(line: string, opt: SpeakOpt): Promise<SynthResult> {
  const prof = profileOf(opt);
  const viaProfile = async (): Promise<SynthResult> => {
    const r = await previewTts(line, opt);
    if (r.ok) return r;
    // 上游限流：别急着退档，这一句先用浏览器朗读顶一下，下一句还走宿主
    if (isThrottle(r.error)) return r;
    // 角色本音没复刻出来（参考音频坏了 / 厂商不支持）→ 退到角色音色预设
    if (prof.mode === "clone") {
      const altId = String(opt.voiceId || "").trim();
      if (altId) {
        const alt = await previewTts(line, { ...opt, refPath: "", voiceId: altId });
        if (alt.ok) return { ...alt, via: `${alt.via}（角色本音没复刻出来：${r.error || "未知"}）` };
      }
      const plain = await previewTts(line, { ...opt, refPath: "", voiceId: "" });
      if (plain.ok) return { ...plain, via: `${plain.via}（角色本音没复刻出来：${r.error || "未知"}）` };
      return r;
    }
    // 预置音色不认（厂商只支持默认音）→ 退到默认音，别整句哑掉
    if (prof.voiceId) {
      const plain = await previewTts(line, { ...opt, voiceId: "" });
      if (plain.ok) return { ...plain, via: `${plain.via}（预置音色 ${prof.voiceId} 不认）` };
    }
    return r;
  };
  if (hasHost()) {
    const br = await hostTts(line, style(opt), BRIDGE_TIMEOUT);
    if (br.ok && br.url) {
      return { ok: true, url: br.url, ms: 0, via: "宿主桥 tf_plugin_tts" };
    }
    // 宿主桥失败通常是「这个会话没绑音色」，不是致命错，继续走后端直连
    const why = br.error === "timeout" ? "宿主桥没回应" : br.error || "宿主桥失败";
    const pv = await viaProfile();
    if (pv.ok) return { ...pv, via: `${pv.via}（${why}）` };
    return { ok: false, error: pv.error === "timeout" ? "timeout" : `${why}；${pv.error || "后端合成失败"}`, ms: pv.ms };
  }
  return await viaProfile();
}

/**
 * ★ v1.3.4：合成并写缓存。同一句只发一次请求（在途的共用一个 Promise），
 * 就算这句已经被下一句顶掉、没人播了，结果也留在缓存里下次直接用——不再「花了钱又扔掉」。
 */
function synthCached(line: string, opt: SpeakOpt): Promise<SynthResult> {
  const key = cacheKey(line, opt);
  const hit = urlCache.get(key);
  if (hit) return Promise.resolve({ ok: true, url: hit, ms: 0, via: "缓存" });
  const inf = inflight.get(key);
  if (inf) return inf;
  const p = (async () => {
    try {
      const r = await synthesize(line, opt);
      if (r.ok && r.url) {
        if (urlCache.size > 80) urlCache.clear();
        urlCache.set(key, r.url);
      }
      return r;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

function noteSuccess(r: SynthResult): void {
  hostFailStreak = 0;
  hostBroken = "";
  hostBrokenAt = 0;
  hostLatency = r.ms;
  lastVia = r.via || "";
  lastSource = `后端语音（${r.via} ${(r.ms / 1000).toFixed(1)}s）`;
  lastError = "";
}

function noteFailure(err?: string, timeout = false): void {
  // ★ 1.3.5：上游限流（429 / Too many requests）只是「这会儿太挤」，不是后端坏了。
  //   以前一句 429 就把整局后端语音判死、全桌退浏览器朗读——用户听着就是「没调用宿主语音」。
  const transient = timeout || isThrottle(err);
  lastError = timeout
    ? `后端合成超时（每句等 ${Math.round(PREVIEW_TIMEOUT / 1000)}s）`
    : transient ? `宿主/上游限流，等一下再要` : `后端语音不可用：${err || "未知原因"}`;
  if (transient) return; // 不计入「连续失败」，不判死
  const streak = hostFailStreak + 1;
  hostFailStreak = streak;
  if (streak >= HOST_FAIL_LIMIT) hostBroken = `后端语音连续 ${HOST_FAIL_LIMIT} 次没合成出来`;
  else hostBroken = `后端语音不可用：${err || "未知原因"}`;
  hostBrokenAt = Date.now();
}

function isThrottle(err?: string): boolean {
  const s = String(err || "").toLowerCase();
  return s.includes("429") || s.includes("too many") || s.includes("限流") || s.includes("rate");
}

export interface VoiceItem {
  text: string;
  opt?: SpeakOpt;
}

/**
 * ★ v1.3.4：预合成。整段台词一开始就并发（3 路）丢给宿主合成，
 * 轮到那句时音频已经在缓存里，直接播——后端一句 5~9 秒，不预热根本来不及念。
 */
export function prefetchVoice(items: VoiceItem[]): void {
  reviveHostIfDue();
  if (mode() !== "host" || hostBroken) return;
  const list = (items || [])
    .map((it) => ({ line: clean(it.text, HOST_MAX), opt: it.opt || ({} as SpeakOpt) }))
    .filter((x) => !!x.line)
    .slice(0, 5);
  let idx = 0;
  const next = () => {
    if (idx >= list.length || hostBroken) return;
    const it = list[idx++];
    const key = cacheKey(it.line, it.opt);
    if (urlCache.has(key) || inflight.has(key)) {
      next();
      return;
    }
    void synthCached(it.line, it.opt).then(
      (r) => {
        if (r.ok) noteSuccess(r);
        else noteFailure(r.error, r.error === "timeout");
        next();
      },
      () => next(),
    );
  };
  next();
}

/** 后端语音：查缓存 → 合成（结果一定进缓存）→ 播完才 resolve；失败回落浏览器朗读 */
async function hostSpeakAwait(line: string, opt: SpeakOpt, token: number): Promise<void> {
  reviveHostIfDue();
  const key = cacheKey(line, opt);
  const hit = urlCache.get(key);
  if (hit) {
    lastSource = "后端语音（缓存）";
    lastVia = "缓存";
    if (token !== ttsToken) return;
    await playHostUrlAwait(hit, opt);
    return;
  }
  if (hostBroken) {
    lastSource = "浏览器朗读（后端语音不可用）";
    lastError = hostBroken;
    await saySpeakAwait(line, opt, token);
    return;
  }
  const r = await synthCached(line, opt);
  if (r.ok && r.url) {
    noteSuccess(r);
    if (token !== ttsToken) return; // 已经换下一句了：音频留在缓存里，别再出声
    await playHostUrlAwait(r.url, opt);
    return;
  }
  noteFailure(r.error, r.error === "timeout");
  lastSource = "浏览器朗读（回落）";
  await saySpeakAwait(line, opt, token);
}

/**
 * 念一句台词。三档分流；返回的 Promise 在**这句播完**时 resolve，
 * 播放队列可以等它（设置里的「等语音播完再翻页」）。
 */
export function speak(text: string, opt: SpeakOpt = {}): Promise<void> {
  const m = mode();
  if (m === "off") return Promise.resolve();
  // 规则正在念：字幕这条别抢声（队列本身也会等规则念完）
  if (rulesActive) return Promise.resolve();
  const line = clean(text, m === "host" ? HOST_MAX : SAY_MAX);
  if (!line) return Promise.resolve();

  ttsToken++;
  stopPlaying(); // 掐掉上一句的播放（在途合成不受影响，继续跑完进缓存）
  const token = ttsToken;

  if (m === "say") {
    lastSource = "浏览器朗读";
    lastVia = "浏览器朗读";
    return saySpeakAwait(line, opt, token);
  }
  return hostSpeakAwait(line, opt, token);
}

/** 试听：走当前档位念一句（设置面板用）。传 opt 就用那个角色的音色念 */
export function testVoiceLine(text: string, opt?: SpeakOpt): void {
  void speak(text, opt || { judge: true });
}

/**
 * ★ v1.2：连着念一段（规则说明这种整段文字）。
 * say 档交给浏览器排队；host 档一句一句合成、放完再合成下一句。
 */
export function speakAll(texts: string[], opt: SpeakOpt = {}): void {
  const m = mode();
  if (m === "off") return;
  const lines = (texts || [])
    .map((t) => clean(t, m === "host" ? 160 : 120))
    .filter((x) => !!x);
  if (!lines.length) return;
  cancelVoice();
  const token = ttsToken;
  if (m === "say") {
    lastSource = "浏览器朗读";
    lastVia = "浏览器朗读";
    for (const l of lines) saySpeakRaw(l, opt, false);
    return;
  }
  void hostSpeakSeq(lines, opt, token);
}

/**
 * ★ v1.3.4：规则卡「念一遍」专用。跟字幕台词分通道：
 *   念规则期间字幕队列不开口（`isReadingRules()`），字幕换句也不会把规则念到一半掐掉。
 *   念完 resolve，队列自己接着走。
 */
export function speakRules(texts: string[], opt: SpeakOpt = { judge: true }): Promise<void> {
  const m = mode();
  if (m === "off") return Promise.resolve();
  const lines = (texts || [])
    .map((t) => clean(t, m === "host" ? 160 : 120))
    .filter((x) => !!x);
  if (!lines.length) return Promise.resolve();
  rulesToken++;
  const token = rulesToken;
  rulesActive = true;
  stopPlaying(); // 正在念的那句台词让路
  const done = () => {
    if (token === rulesToken) rulesActive = false;
  };
  if (m === "say") {
    lastSource = "浏览器朗读";
    lastVia = "浏览器朗读";
    return (async () => {
      try {
        for (const l of lines) {
          if (token !== rulesToken) return;
          // 朗读这条按 ttsToken 记账（cancelVoice / cancelRules 都会把正在念的收掉）
          await saySpeakAwait(l, opt, ttsToken);
        }
      } finally {
        done();
      }
    })();
  }
  return hostSpeakSeq(lines, opt, token, true).finally(done);
}

/** host 档：顺序合成 + 顺序播放，播完一句再要下一句（rules=true 时走规则通道的 token） */
async function hostSpeakSeq(lines: string[], opt: SpeakOpt, token: number, rules = false): Promise<void> {
  reviveHostIfDue();
  const alive = () => (rules ? token === rulesToken : token === ttsToken);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!alive()) return;
    const key = cacheKey(line, opt);
    const hit = urlCache.get(key);
    if (hit) {
      lastSource = "后端语音（缓存）";
      lastVia = "缓存";
      await playHostUrlAwait(hit, opt);
      continue;
    }
    if (hostBroken) {
      lastSource = "浏览器朗读（后端语音不可用）";
      lastError = hostBroken;
      for (let k = i; k < lines.length; k++) saySpeakRaw(lines[k], opt, false);
      return;
    }
    const r = await synthCached(line, opt);
    if (!alive()) return;
    if (r.ok && r.url) {
      noteSuccess(r);
      await playHostUrlAwait(r.url, opt);
      continue;
    }
    if (r.error === "timeout") {
      hostFailStreak += 1;
      lastError = `后端合成超时（第 ${hostFailStreak}/${HOST_FAIL_LIMIT} 次）`;
      if (hostFailStreak < HOST_FAIL_LIMIT) {
        // 还愿意再试：这一句先朗读顶上，继续下一句仍走后端语音
        lastSource = "浏览器朗读（这一段顶一下）";
        saySpeakRaw(line, opt, false);
        continue;
      }
      hostBroken = `后端语音连续 ${HOST_FAIL_LIMIT} 次没合成出来`;
    } else {
      noteFailure(r.error, false);
    }
    lastSource = "浏览器朗读（回落）";
    for (let k = i; k < lines.length; k++) saySpeakRaw(lines[k], opt, false);
    return;
  }
}

/** 放一个宿主音频并等它放完（超时兜底，别把队列卡死） */
function playHostUrlAwait(url: string, opt?: SpeakOpt): Promise<void> {
  return new Promise<void>((resolve) => {
    flushFins(); // 上一句还没收尾的，一起收掉
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      fins.delete(fin);
      resolve();
    };
    fins.add(fin);
    try {
      stopHostAudio();
      const el = new Audio(url);
      el.volume = Math.max(0, Math.min(1, Number(settings.voiceVol) || 1));
      // ★ 没自有音色的角色：小幅改音高（preservesPitch=false 时 playbackRate 会连音高一起变），
      //   这样即便宿主只给一个嗓子，也不会全桌跟法官一个声音。
      const shift = Number(opt?.shift || 0);
      if (shift && Math.abs(shift - 1) > 0.001) {
        try {
          (el as any).preservesPitch = false;
          (el as any).mozPreservesPitch = false;
          (el as any).webkitPreservesPitch = false;
          el.playbackRate = Math.max(0.85, Math.min(1.15, shift));
        } catch { /* 浏览器不支持就算了，正常播 */ }
      }
      audioEl = el;
      el.onended = fin;
      el.onerror = fin;
      void el.play().catch((e: any) => {
        if (e && e.name === "NotAllowedError") {
          lastError = "浏览器拦了自动播放（点一下屏幕补播）";
          armGestureRetry(url);
        }
        fin();
      });
      window.setTimeout(fin, PLAY_TIMEOUT);
    } catch {
      fin();
    }
  });
}
