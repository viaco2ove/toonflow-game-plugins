/**
 * 音效与环境音：全部用 WebAudio 现场合成，不打包任何音频文件。
 * - 音效（sfx）：钟声、木槌、翻牌、脚步、心跳、胜负音…
 * - 环境音（ambience）：按场所循环（咖啡馆 / 烧烤店 / 天台 / 森林 / 故事街口）
 * 浏览器要求用户先有一次交互才能出声，所以第一次点击时会 unlockAudio()。
 */
import { settings } from "./settings";

type Ctx = AudioContext;

let ac: Ctx | null = null;
/** 总线上限（防削波），真正的音量分在三条子总线上 */
let master: GainNode | null = null;
/** UI 音效总线（钟声/木槌/翻牌/走针） */
let uiBus: GainNode | null = null;
/** 环境音总线（咖啡馆/炭火/天台/森林/故事街口） */
let envBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let amb: { stop(): void } | null = null;
let ambKey = "";

function ctx(): Ctx | null {
  if (typeof window === "undefined") return null;
  if (!ac) {
    const C: any = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!C) return null;
    try {
      ac = new C() as Ctx;
    } catch {
      return null;
    }
    master = ac.createGain();
    master.gain.value = 0.9;
    master.connect(ac.destination);
    uiBus = ac.createGain();
    envBus = ac.createGain();
    uiBus.connect(master);
    envBus.connect(master);
    applyVolumes();
  }
  return ac;
}

/** 把 settings 里的音量/开关推到三条子总线（背景音乐走 bgm.ts 自己的 gain） */
export function applyVolumes(): void {
  if (!ac) return;
  if (uiBus) uiBus.gain.value = settings.uiSfx ? clamp01(settings.uiVol) : 0;
  if (envBus) envBus.gain.value = settings.ambience ? clamp01(settings.envVol) : 0;
}

function clamp01(v: number): number {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** 给 bgm.ts 用：同一个 AudioContext、同一个出口，别开第二个（浏览器会限流） */
export function audioBus(): { ac: Ctx; dest: GainNode } | null {
  const c = ctx();
  return c && master ? { ac: c, dest: master } : null;
}

/** 首次用户交互时调用：把 AudioContext 从 suspended 里放出来 */
export function unlockAudio(): void {
  const c = ctx();
  if (!c) return;
  if (c.state === "suspended") void c.resume();
  applyVolumes();
}

/** 兼容老调用：UI 音效音量 */
export function setSfxVolume(v: number): void {
  settings.uiVol = clamp01(v);
  applyVolumes();
}

/** 诊断用：给设置面板显示“音频到底响没响” */
export function audioInfo(): { ready: boolean; state: string; gain: number } {
  return {
    ready: !!ac && ac.state === "running",
    state: ac ? ac.state : "none",
    gain: uiBus ? Math.round(uiBus.gain.value * 100) / 100 : -1,
  };
}

function noise(c: Ctx): AudioBuffer {
  if (noiseBuf) return noiseBuf;
  const len = Math.floor(c.sampleRate * 2);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  noiseBuf = buf;
  return buf;
}

interface ToneOpt {
  type?: OscillatorType;
  gain?: number;
  attack?: number;
  slideTo?: number;
  delay?: number;
  /** 走环境音总线（场所的零碎声），默认走 UI 音效总线 */
  env?: boolean;
  filter?: { type: BiquadFilterType; freq: number; q?: number };
}

/** 按要求挑总线：零碎环境声从 envBus 出，音量独立于 UI 音效 */
function busOf(opt: ToneOpt): GainNode | null {
  return opt.env ? envBus : uiBus;
}

function tone(freq: number, dur: number, opt: ToneOpt = {}): void {
  const c = ctx();
  const bus = busOf(opt);
  if (!c || !bus) return;
  const t0 = c.currentTime + (opt.delay || 0);
  const osc = c.createOscillator();
  osc.type = opt.type || "sine";
  osc.frequency.setValueAtTime(freq, t0);
  if (opt.slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opt.slideTo), t0 + dur);
  const g = c.createGain();
  const peak = opt.gain == null ? 0.16 : opt.gain;
  const atk = opt.attack == null ? 0.006 : opt.attack;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node: AudioNode = g;
  if (opt.filter) {
    const f = c.createBiquadFilter();
    f.type = opt.filter.type;
    f.frequency.value = opt.filter.freq;
    if (opt.filter.q != null) f.Q.value = opt.filter.q;
    g.connect(f);
    node = f;
  }
  osc.connect(g);
  node.connect(bus);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function burst(dur: number, opt: ToneOpt & { hp?: number; lp?: number } = {}): void {
  const c = ctx();
  const bus = busOf(opt);
  if (!c || !bus) return;
  const t0 = c.currentTime + (opt.delay || 0);
  const src = c.createBufferSource();
  src.buffer = noise(c);
  src.loop = true;
  const g = c.createGain();
  const peak = opt.gain == null ? 0.12 : opt.gain;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + (opt.attack || 0.004));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = opt.lp || 1400;
  bp.Q.value = opt.filter?.q == null ? 0.9 : opt.filter.q;
  src.connect(bp);
  bp.connect(g);
  g.connect(bus);
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

export type SfxName = "bell" | "dawn" | "gavel" | "tick" | "flip" | "death" | "win" | "lose" | "heart" | "click" | "knock";

export function sfx(name: SfxName): void {
  if (!settings.uiSfx) return;
  const c = ctx();
  if (!c || !uiBus) return;
  applyVolumes();
  switch (name) {
    case "bell": // 天黑：收声的一杵钟
      tone(196, 2.4, { gain: 0.13, attack: 0.01 });
      tone(392, 2.0, { gain: 0.07, delay: 0.01 });
      tone(587.3, 1.6, { gain: 0.04, delay: 0.02 });
      burst(0.5, { gain: 0.05, lp: 900 });
      break;
    case "dawn": // 天亮：三声上行的清铃
      [392, 523.25, 659.25].forEach((f, i) => tone(f, 1.4, { gain: 0.09, delay: i * 0.16, type: "triangle" }));
      break;
    case "gavel": // 法官落槌
      burst(0.07, { gain: 0.22, lp: 700 });
      tone(96, 0.18, { gain: 0.18, type: "triangle", slideTo: 60 });
      break;
    case "knock": // 木槌轻敲（提醒）
      burst(0.05, { gain: 0.13, lp: 900 });
      tone(140, 0.1, { gain: 0.1, type: "triangle", slideTo: 90 });
      break;
    case "tick": // 倒计时走针
      tone(1180, 0.045, { gain: 0.035, type: "square" });
      break;
    case "flip": // 翻身份牌
      burst(0.09, { gain: 0.11, lp: 2600, filter: { type: "bandpass", freq: 2600, q: 0.7 } });
      break;
    case "death": // 有人出局
      tone(220, 0.9, { gain: 0.12, type: "sawtooth", slideTo: 70, filter: { type: "lowpass", freq: 900 } });
      burst(0.4, { gain: 0.05, lp: 500 });
      break;
    case "win":
      [261.6, 329.6, 392, 523.25].forEach((f, i) => tone(f, 1.8, { gain: 0.1, delay: i * 0.12, type: "triangle" }));
      break;
    case "lose":
      [329.6, 261.6, 196].forEach((f, i) => tone(f, 2.0, { gain: 0.1, delay: i * 0.18, type: "sawtooth", filter: { type: "lowpass", freq: 1200 } }));
      break;
    case "heart":
      tone(52, 0.22, { gain: 0.2, type: "sine", slideTo: 40 });
      tone(52, 0.22, { gain: 0.16, type: "sine", slideTo: 40, delay: 0.26 });
      break;
    case "click":
      tone(760, 0.05, { gain: 0.05, type: "square" });
      break;
  }
}

/* ───────── 环境音 ───────── */

interface LoopHandle {
  stop(): void;
}

function noiseLoop(filterType: BiquadFilterType, freq: number, q: number, gain: number): { g: GainNode; f: BiquadFilterNode; src: AudioBufferSourceNode } | null {
  const c = ctx();
  if (!c || !envBus) return null;
  const src = c.createBufferSource();
  src.buffer = noise(c);
  src.loop = true;
  const f = c.createBiquadFilter();
  f.type = filterType;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.value = 0;
  src.connect(f);
  f.connect(g);
  g.connect(envBus);
  src.start();
  g.gain.setValueAtTime(0.0001, c.currentTime);
  g.gain.linearRampToValueAtTime(gain, c.currentTime + 1.2);
  return { g, f, src };
}

/** 按场所起环境音；传空字符串或未知场所就停掉 */
export function ambience(venue: string): void {
  if (!settings.ambience || !venue) {
    stopAmbience();
    return;
  }
  if (ambKey === venue && amb) return;
  stopAmbience();
  ambKey = venue;
  const c = ctx();
  if (!c || !envBus) return;
  applyVolumes();

  const timers: ReturnType<typeof setTimeout>[] = [];
  const nodes: { g: GainNode; src: AudioBufferSourceNode; f?: BiquadFilterNode }[] = [];

  const base = (() => {
    switch (venue) {
      case "cafe":
        return noiseLoop("bandpass", 620, 0.9, 0.05);
      case "bbq":
        return noiseLoop("lowpass", 760, 0.7, 0.075);
      case "rooftop":
        return noiseLoop("bandpass", 480, 0.5, 0.07);
      case "forest":
        return noiseLoop("highpass", 1600, 0.6, 0.035);
      default:
        return noiseLoop("lowpass", 320, 0.8, 0.045);
    }
  })();
  if (base) nodes.push(base);

  // 场所的“零碎声”
  const sched = (fn: () => void, min: number, max: number) => {
    const loop = () => {
      fn();
      if (!amb || ambKey !== venue) return;
      timers.push(setTimeout(loop, min + Math.random() * (max - min)));
    };
    timers.push(setTimeout(loop, min + Math.random() * (max - min)));
  };

  if (venue === "cafe") {
    // 杯子碰碟、远处低语
    sched(() => tone(2480 + Math.random() * 320, 0.16, { gain: 0.025, type: "triangle", env: true }), 4200, 9000);
    sched(() => tone(180 + Math.random() * 60, 0.5, { gain: 0.012, type: "sine", env: true }), 6000, 12000);
  } else if (venue === "bbq") {
    // 炭火爆裂
    sched(() => burst(0.05 + Math.random() * 0.06, { gain: 0.05 + Math.random() * 0.05, lp: 2600, env: true }), 220, 900);
  } else if (venue === "rooftop") {
    // 风声起伏（滤波扫频）
    if (base) {
      const t = setInterval(() => {
        if (!base || !ac) return;
        base.f.frequency.setTargetAtTime(340 + Math.random() * 420, ac.currentTime, 1.6);
      }, 2600);
      timers.push(t as unknown as ReturnType<typeof setTimeout>);
    }
  } else if (venue === "forest") {
    // 蟋蟀：一串三短音
    sched(() => {
      for (let i = 0; i < 3; i++) tone(4300 + Math.random() * 400, 0.05, { gain: 0.02, type: "triangle", delay: i * 0.09, env: true });
    }, 900, 2200);
  } else {
    // 故事/末世街口：低鸣 + 远处零星碎屑
    tone(54, 6, { gain: 0.02, type: "sine", env: true });
    sched(() => burst(0.035, { gain: 0.024, lp: 1200, env: true }), 2400, 5200);
  }

  amb = {
    stop() {
      timers.forEach((t) => {
        clearTimeout(t);
        clearInterval(t as unknown as number);
      });
      nodes.forEach((n) => {
        try {
          const now = ac ? ac.currentTime : 0;
          n.g.gain.cancelScheduledValues(now);
          n.g.gain.setValueAtTime(Math.max(0.0001, n.g.gain.value), now);
          n.g.gain.exponentialRampToValueAtTime(0.0001, now + 0.6);
          n.src.stop(now + 0.7);
        } catch {
          /* 已经停了 */
        }
      });
    },
  };
}

export function stopAmbience(): void {
  if (amb) {
    amb.stop();
    amb = null;
  }
  ambKey = "";
}
