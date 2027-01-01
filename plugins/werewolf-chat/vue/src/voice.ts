/**
 * 台词语音（0.7.0 起三档，1.3.2 起「后端语音」真能出声）：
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
/** /voice/preview 通道最近一次失败原因（诊断用，成功则清空） */
let httpLastError = "";
let httpOkCount = 0;

/** 玩家在设置里重新点「后端语音」= 再给它一次机会 */
export function resetHostTts(): void {
  hostBroken = "";
  hostFailStreak = 0;
  httpLastError = "";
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
} {
  const all = hasTTS() ? window.speechSynthesis.getVoices() || [] : [];
  const v = hasTTS() ? zhVoice() : null;
  const zh = all.filter((x) => /^zh|cmn|Chinese/i.test(x.lang + " " + x.name)).length;
  return {
    tts: hasTTS(),
    name: v ? v.name : "默认音色",
    lang: v ? v.lang : "zh-CN",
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

export function cancelVoice(): void {
  ttsToken++;
  stopHostAudio();
  if (!hasTTS()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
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
}

function mode(): string {
  return settings.voiceMode || "off";
}

/** 浏览器朗读（原来的实现，host 档兜底也走它） */
function saySpeak(line: string, opt: SpeakOpt): void {
  saySpeakRaw(line, opt, true);
}

function saySpeakRaw(line: string, opt: SpeakOpt, cancelPrev: boolean): void {
  if (!hasTTS()) return;
  const v = zhVoice();
  if (cancelPrev) cancelSpeechOnly();
  const u = new SpeechSynthesisUtterance(line);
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
  try {
    window.speechSynthesis.speak(u);
  } catch {
    /* ignore */
  }
}

function cancelSpeechOnly(): void {
  if (!hasTTS()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

function style(opt: SpeakOpt): string {
  return opt.judge ? "judge" : opt.narr ? "narr" : "role";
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

/** 请宿主的语音大模型合成一句（/voice/preview，用会话默认的语音模型配置） */
async function previewTts(line: string): Promise<SynthResult> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), PREVIEW_TIMEOUT);
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const tk = apiToken();
    if (tk) headers["Authorization"] = "Bearer " + tk;
    const resp = await fetch(apiPrefix() + "/voice/preview", {
      method: "POST",
      headers,
      body: JSON.stringify({ text: line.slice(0, 300), mode: "text" }),
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`HTTP ${resp.status}${body ? " " + body.replace(/\s+/g, " ").slice(0, 120) : ""}`);
    }
    const j: any = await resp.json().catch(() => null);
    let url = String(j?.data?.audioUrl || "").trim();
    if (!url) throw new Error("宿主的语音模型没返回 audioUrl");
    if (!url.startsWith("data:") && !/^https?:/i.test(url) && import.meta.env.DEV) url = apiPrefix() + url;
    httpOkCount++;
    httpLastError = "";
    return { ok: true, url, ms: Date.now() - t0, via: "宿主后端 /voice/preview" };
  } catch (e: any) {
    httpLastError = String(e?.message || e);
    return { ok: false, error: httpLastError, ms: Date.now() - t0 };
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 合成一句：先请宿主用「角色音色绑定」合成（postMessage，装进 App 才有），
 * 不成再直接打宿主后端 /voice/preview（dev 页也通），失败给原因。
 */
async function synthesize(line: string, opt: SpeakOpt): Promise<SynthResult> {
  if (hasHost()) {
    const br = await hostTts(line, style(opt), BRIDGE_TIMEOUT);
    if (br.ok && br.url) {
      return { ok: true, url: br.url, ms: Date.now() - 0, via: "宿主桥 tf_plugin_tts" };
    }
    // 宿主桥失败通常是「这个会话没绑音色」，不是致命错，继续走后端直连
    const why = br.error === "timeout" ? "宿主桥没回应" : br.error || "宿主桥失败";
    const pv = await previewTts(line);
    if (pv.ok) return { ...pv, via: `宿主后端 /voice/preview（${why}）` };
    return { ok: false, error: `${why}；${pv.error || "后端合成失败"}`, ms: pv.ms };
  }
  return await previewTts(line);
}

function noteSuccess(r: SynthResult): void {
  hostFailStreak = 0;
  hostLatency = r.ms;
  lastVia = r.via || "";
  lastSource = `后端语音（${r.via} ${(r.ms / 1000).toFixed(1)}s）`;
  lastError = "";
}

function noteFailure(err?: string, timeout = false): void {
  const streak = hostFailStreak + 1;
  hostFailStreak = streak;
  if (timeout) {
    lastError = `后端合成超时（第 ${streak}/${HOST_FAIL_LIMIT} 次，每句等 ${Math.round(PREVIEW_TIMEOUT / 1000)}s）`;
    if (streak >= HOST_FAIL_LIMIT) {
      hostBroken = `后端语音连续 ${HOST_FAIL_LIMIT} 次没合成出来`;
    }
  } else {
    hostBroken = `后端语音不可用：${err || "未知原因"}`;
    lastError = hostBroken;
  }
}

/** 后端语音：先查缓存，再合成；失败回落浏览器朗读 */
async function hostSpeak(line: string, opt: SpeakOpt, token: number): Promise<void> {
  const key = `${style(opt)}|${line}`;
  const hit = urlCache.get(key);
  if (hit) {
    if (token !== ttsToken) return;
    playHostUrl(hit);
    lastSource = "后端语音（缓存）";
    lastVia = "缓存";
    return;
  }
  if (hostBroken) {
    lastSource = "浏览器朗读（后端语音不可用）";
    lastError = hostBroken;
    saySpeak(line, opt);
    return;
  }
  const r = await synthesize(line, opt);
  if (token !== ttsToken) return; // 已经换下一句了，别再出声
  if (r.ok && r.url) {
    if (urlCache.size > 60) urlCache.clear();
    urlCache.set(key, r.url);
    noteSuccess(r);
    playHostUrl(r.url);
    return;
  }
  noteFailure(r.error, r.error === "timeout");
  lastSource = "浏览器朗读（回落）";
  saySpeak(line, opt);
}

/**
 * 念一句台词。三档分流，host 档异步（字幕照常先走）。
 */
export function speak(text: string, opt: SpeakOpt = {}): void {
  const m = mode();
  if (m === "off") return;
  const line = clean(text, m === "host" ? 120 : 90);
  if (!line) return;

  cancelVoice();
  const token = ttsToken;

  if (m === "say") {
    lastSource = "浏览器朗读";
    lastVia = "浏览器朗读";
    saySpeak(line, opt);
    return;
  }
  void hostSpeak(line, opt, token);
}

/** 试听：走当前档位念一句（设置面板用） */
export function testVoiceLine(text: string): void {
  speak(text, { judge: true });
}

/**
 * ★ v1.2：连着念一段（规则说明这种整段文字）。
 * say 档交给浏览器排队；host 档一句一句合成、放完再合成下一句。
 */
export function speakAll(texts: string[], opt: SpeakOpt = {}): void {
  const m = mode();
  if (m === "off") return;
  const lines = (texts || [])
    .map((t) => clean(t, m === "host" ? 220 : 120))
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

/** host 档：顺序合成 + 顺序播放，播完一句再要下一句 */
async function hostSpeakSeq(lines: string[], opt: SpeakOpt, token: number): Promise<void> {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (token !== ttsToken) return;
    const key = `${style(opt)}|${line}`;
    const hit = urlCache.get(key);
    if (hit) {
      await playHostUrlAwait(hit);
      continue;
    }
    if (hostBroken) {
      lastSource = "浏览器朗读（后端语音不可用）";
      lastError = hostBroken;
      for (let k = i; k < lines.length; k++) saySpeakRaw(lines[k], opt, false);
      return;
    }
    const r = await synthesize(line, opt);
    if (token !== ttsToken) return;
    if (r.ok && r.url) {
      if (urlCache.size > 60) urlCache.clear();
      urlCache.set(key, r.url);
      noteSuccess(r);
      await playHostUrlAwait(r.url);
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

/** 放一个宿主音频并等它放完（超时 12s 兜底） */
function playHostUrlAwait(url: string): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      stopHostAudio();
      const el = new Audio(url);
      el.volume = Math.max(0, Math.min(1, Number(settings.voiceVol) || 1));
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
      setTimeout(fin, 12000);
    } catch {
      fin();
    }
  });
}
