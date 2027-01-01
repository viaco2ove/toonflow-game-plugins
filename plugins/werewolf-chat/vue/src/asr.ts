/**
 * 玩家语音输入（1.3.0）：让「发言」既能打字也能说话。
 *
 * 两条通道，按可用性自动挑：
 *   host    —— 插件录音（MediaRecorder）→ 交宿主自己的语音模型识别（tf_plugin_asr → /voice/transcribe）
 *   browser —— Web Speech API（webkitSpeechRecognition）边说边出字
 * 宿主在桌面版里一定有语音模型配置，所以优先 host；宿主没实现/超时/识别失败
 * → 本次会话记为 broken，当场回落到 browser 再给一次机会，之后直接走 browser。
 *
 * 任何一步失败都只回一句人话，不当成致命错误：面板里照样能打字。
 */
import { hasHost, hostAsr } from "./bridge";

export type AsrStatus = "idle" | "recording" | "working" | "listening";

export interface AsrHooks {
  onStatus: (s: AsrStatus, note?: string) => void;
  /** 边说边出的半成品（浏览器识别）或录音状态备注 */
  onLive: (text: string) => void;
  /** 一段话说完，交最终文本 */
  onDone: (text: string) => void;
  onError: (msg: string) => void;
  /** 录音秒数（按钮上显示 录音中 3s） */
  onTimer?: (sec: number) => void;
}

export interface AsrSession {
  /** 结束并出结果 */
  stop: () => void;
  /** 直接丢掉，不出结果 */
  cancel: () => void;
}

export interface AsrSupport {
  host: boolean;
  browser: boolean;
  /** 能不能录音（MediaRecorder + getUserMedia） */
  rec: boolean;
  any: boolean;
  note: string;
}

type SR = any;

function getSR(): SR | null {
  if (typeof window === "undefined") return null;
  const w = window as any;
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  return typeof Ctor === "function" ? Ctor : null;
}

function canRecord(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function" && typeof (window as any).MediaRecorder === "function";
}

export function asrSupport(): AsrSupport {
  const host = hasHost();
  const browser = !!getSR();
  const rec = canRecord();
  let note = "";
  if (host && rec) note = "说话 → 宿主语音模型识别";
  else if (browser) note = "说话 → 浏览器识别";
  else if (host) note = "这台设备录不了音，先打字";
  else note = "这台设备没有语音识别，先打字";
  return { host, browser, rec, any: (host && rec) || browser, note } as AsrSupport;
}

/** 第一次宿主识别失败后整场会话不再等它 */
let hostBroken = "";

export function resetHostAsr(): void {
  hostBroken = "";
}

/* 正在跑的会话（同一时刻只允许一个） */
let active: AsrSession | null = null;

function pickMime(): string {
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];
  const MR = (window as any).MediaRecorder;
  if (!MR || typeof MR.isTypeSupported !== "function") return "";
  for (const m of cands) if (MR.isTypeSupported(m)) return m;
  return "";
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("录音读不出来"));
    fr.readAsDataURL(blob);
  });
}

function permMsg(e: any): string {
  const name = String(e?.name || "");
  if (name === "NotAllowedError" || name === "SecurityError") return "没有麦克风权限（在系统/浏览器的站点设置里允许一下）";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "没找到麦克风";
  if (name === "NotReadableError") return "麦克风被别的程序占着";
  return `打不开麦克风（${name || String(e)}）`;
}

/* ────────────────────────── 浏览器实时识别 ────────────────────────── */

function startBrowser(hooks: AsrHooks, baseNote = ""): AsrSession | null {
  const Ctor = getSR();
  if (!Ctor) {
    hooks.onStatus("idle");
    hooks.onError("这台设备没有浏览器语音识别，直接打字吧");
    return null;
  }
  const rec = new Ctor();
  rec.lang = "zh-CN";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let finalText = "";
  let dead = false;
  let errored = "";
  let stopTimer = 0;
  let hardTimer = 0;

  const clearTimers = () => {
    window.clearTimeout(stopTimer);
    window.clearTimeout(hardTimer);
  };

  rec.onstart = () => hooks.onStatus("listening", baseNote);
  rec.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex || 0; i < e.results.length; i++) {
      const r = e.results[i];
      const txt = r && r[0] ? String(r[0].transcript || "") : "";
      if (r && r.isFinal) finalText += txt;
      else interim += txt;
    }
    hooks.onLive((finalText + interim).trim());
    // 停顿 1.8s 自动收口，省得用户还要点一次
    window.clearTimeout(stopTimer);
    stopTimer = window.setTimeout(() => {
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    }, 1800);
  };
  rec.onerror = (e: any) => {
    const code = String(e?.error || "");
    if (code === "no-speech") return; // 没听到就再等等，不报错
    errored =
      code === "not-allowed" || code === "service-not-allowed"
        ? "浏览器没给麦克风权限"
        : code === "network"
          ? "浏览器语音识别服务连不上（国内常见，改用打字）"
          : code === "audio-capture"
            ? "没找到麦克风"
            : `浏览器识别出错（${code}）`;
  };
  rec.onend = () => {
    clearTimers();
    if (dead) return;
    active = null;
    hooks.onStatus("idle");
    const text = finalText.trim();
    if (text) hooks.onDone(text);
    else hooks.onError(errored || "没听清，再说一次或者直接打字");
  };

  try {
    rec.start();
  } catch (e) {
    hooks.onStatus("idle");
    hooks.onError(`浏览器识别起不来（${String(e)}）`);
    return null;
  }
  hooks.onStatus("listening", baseNote);
  hardTimer = window.setTimeout(() => {
    try {
      rec.stop();
    } catch {
      /* ignore */
    }
  }, 60000);

  return {
    stop() {
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    },
    cancel() {
      dead = true;
      clearTimers();
      try {
        rec.abort ? rec.abort() : rec.stop();
      } catch {
        /* ignore */
      }
      active = null;
      hooks.onStatus("idle");
    },
  };
}

/* ────────────────────────── 宿主语音识别（录音上传） ────────────────────────── */

function startHostRec(hooks: AsrHooks): AsrSession | null {
  if (!canRecord()) {
    hooks.onError("这台设备录不了音");
    return null;
  }
  let dead = false;
  let stream: MediaStream | null = null;
  let rec: MediaRecorder | null = null;
  let chunks: BlobPart[] = [];
  let sec = 0;
  let tick = 0;
  let cap = 0;

  const cleanup = () => {
    window.clearInterval(tick);
    window.clearTimeout(cap);
    try {
      stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    stream = null;
    rec = null;
  };

  void navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } })
    .then((s) => {
      if (dead) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = s;
      const mime = pickMime();
      rec = mime ? new MediaRecorder(s, { mimeType: mime, audioBitsPerSecond: 64000 }) : new MediaRecorder(s);
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data);
      };
      rec.onstop = () => {
        cleanup();
        if (dead) return;
        const blob = new Blob(chunks, { type: rec?.mimeType || "audio/webm" });
        chunks = [];
        if (!blob.size) {
          active = null;
          hooks.onStatus("idle");
          hooks.onError("没录到声音");
          return;
        }
        hooks.onStatus("working", "");
        void (async () => {
          let dataUrl = "";
          try {
            dataUrl = await blobToDataUrl(blob);
          } catch (e) {
            hooks.onStatus("idle");
            hooks.onError(String(e));
            return;
          }
          const r = await hostAsr(dataUrl);
          if (dead) return;
          if (r.ok && r.text) {
            active = null;
            hooks.onStatus("idle");
            hooks.onDone(r.text);
            return;
          }
          // 宿主这条路不通：记下来，现场回落到浏览器识别再给一次机会
          hostBroken = r.error === "timeout" ? "宿主没有响应（宿主还没实现语音识别接口）" : `宿主识别失败（${r.error || "未知"}）`;
          hooks.onError(`${hostBroken}，再说一次改用浏览器识别`);
          active = startBrowser(hooks, "浏览器识别");
        })();
      };
      rec.start();
      hooks.onStatus("recording", "");
      hooks.onLive("");
      tick = window.setInterval(() => {
        sec += 1;
        hooks.onTimer?.(sec);
      }, 1000);
      cap = window.setTimeout(() => {
        try {
          rec?.state === "recording" && rec.stop();
        } catch {
          /* ignore */
        }
      }, 60000);
    })
    .catch((e) => {
      cleanup();
      if (dead) return;
      active = null;
      hooks.onStatus("idle");
      hooks.onError(permMsg(e));
      // 麦克风打不开 → 浏览器识别也指望不上，但 API 存在时仍试一次
      if (getSR()) active = startBrowser(hooks, "浏览器识别");
    });

  return {
    stop() {
      try {
        if (rec && rec.state === "recording") rec.stop();
      } catch {
        /* ignore */
      }
    },
    cancel() {
      dead = true;
      cleanup();
      active = null;
      hooks.onStatus("idle");
    },
  };
}

/* ────────────────────────── 对外入口 ────────────────────────── */

export function startAsr(hooks: AsrHooks): AsrSession | null {
  cancelAsr();
  const s = asrSupport();
  if (s.host && s.rec && !hostBroken) {
    active = startHostRec(hooks);
    return active;
  }
  if (s.browser) {
    active = startBrowser(hooks);
    return active;
  }
  hooks.onStatus("idle");
  hooks.onError(s.note || "这台设备没有语音识别，直接打字吧");
  return null;
}

export function cancelAsr(): void {
  if (active) {
    try {
      active.cancel();
    } catch {
      /* ignore */
    }
  }
  active = null;
}
