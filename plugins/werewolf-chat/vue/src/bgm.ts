/**
 * 背景音乐（BGM）：同样是 WebAudio 现场合成，零音频文件。
 *   曲目：theme（慢板主题）/ tension（夜里的低鸣）/ rain（雨夜钢琴）/ ember（炭火）/
 *         wind（天台的风）/ forest（深林）/ auto（按昼夜 + 场所自动挑）
 * 独立一条 gain 总线，音量/开关跟 UI 音效、环境音互不影响。
 */
import { settings, type BgmTrack } from "./settings";
import { audioBus } from "./audio";

type Track = Exclude<BgmTrack, "auto">;

let bus: GainNode | null = null;
let cur: { key: string; stop(): void } | null = null;
let curKey = "";

function out(): { ac: AudioContext; dest: GainNode } | null {
  const b = audioBus();
  if (!b) return null;
  if (!bus) {
    bus = b.ac.createGain();
    bus.gain.value = 0;
    bus.connect(b.dest);
  }
  return { ac: b.ac, dest: bus };
}

function target(): number {
  return settings.bgm ? Math.max(0, Math.min(1, Number(settings.bgmVol) || 0)) : 0;
}

/** 音量即时生效（滑条拖动时调） */
export function setBgmVolume(): void {
  const o = out();
  if (!o) return;
  try {
    o.dest.gain.cancelScheduledValues(o.ac.currentTime);
    o.dest.gain.setTargetAtTime(target(), o.ac.currentTime, 0.12);
  } catch {
    o.dest.gain.value = target();
  }
}

function pad(ac: AudioContext, dest: AudioNode, freq: number, dur: number, gain: number, type: OscillatorType = "sine", detune = 0): void {
  const t0 = ac.currentTime;
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  osc.detune.value = detune;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(1.4, dur * 0.35));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(dest);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function pluck(ac: AudioContext, dest: AudioNode, freq: number, dur: number, gain: number, type: OscillatorType = "triangle"): void {
  const t0 = ac.currentTime;
  const osc = ac.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  const lp = ac.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 2600;
  osc.connect(g);
  g.connect(lp);
  lp.connect(dest);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noiseBed(ac: AudioContext, dest: AudioNode, type: BiquadFilterType, freq: number, q: number, gain: number): { f: BiquadFilterNode; g: GainNode; src: AudioBufferSourceNode } {
  const len = Math.floor(ac.sampleRate * 2);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, ac.currentTime);
  g.gain.linearRampToValueAtTime(gain, ac.currentTime + 1.6);
  src.connect(f);
  f.connect(g);
  g.connect(dest);
  src.start();
  return { f, g, src };
}

function crackle(ac: AudioContext, dest: AudioNode, gain: number, band: number): void {
  const len = Math.floor(ac.sampleRate * 0.08);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource();
  src.buffer = buf;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = band;
  bp.Q.value = 0.8;
  const g = ac.createGain();
  g.gain.value = gain;
  src.connect(bp);
  bp.connect(g);
  g.connect(dest);
  src.start();
}

/** 五个音的主题动机（A 小调五声） */
const PENTA = [220, 261.63, 293.66, 329.63, 392, 440, 523.25];

function build(track: Track): { key: string; stop(): void } | null {
  const o = out();
  if (!o) return null;
  const { ac, dest } = o;
  const timers: ReturnType<typeof setInterval>[] = [];
  const beds: { g: GainNode; src: AudioBufferSourceNode }[] = [];

  const bed = (type: BiquadFilterType, f: number, q: number, gain: number) => {
    const b = noiseBed(ac, dest, type, f, q, gain);
    beds.push(b);
    return b;
  };

  if (track === "theme") {
    bed("lowpass", 320, 0.7, 0.035); // 房间底噪
    const chords = [
      [220, 261.63, 329.63],
      [174.61, 220, 261.63],
      [196, 246.94, 293.66],
      [164.81, 207.65, 246.94],
    ];
    let bar = 0;
    const step = () => {
      const ch = chords[bar % chords.length];
      ch.forEach((f, i) => pad(ac, dest, f / 2, 5.4, 0.022 - i * 0.004, "sine", i * 4));
      // 稀疏旋律：每小节两三个音
      const notes = 2 + (bar % 2);
      for (let i = 0; i < notes; i++) {
        const n = PENTA[(bar * 3 + i * 2) % PENTA.length] * 2;
        setTimeout(() => pluck(ac, dest, n, 1.5, 0.035), 400 + i * 1400 + Math.random() * 200);
      }
      bar++;
    };
    step();
    timers.push(setInterval(step, 5200));
  } else if (track === "tension") {
    pad(ac, dest, 55, 9, 0.05, "sine");
    pad(ac, dest, 82.5, 9, 0.03, "sine", 6);
    bed("lowpass", 220, 0.6, 0.03);
    let bar = 0;
    const step = () => {
      // 心跳两下
      pluck(ac, dest, 52, 0.3, 0.06, "sine");
      setTimeout(() => pluck(ac, dest, 52, 0.3, 0.045, "sine"), 300);
      if (bar % 3 === 0) pad(ac, dest, 329.63, 4.2, 0.014, "triangle"); // 远处一声钟
      if (bar % 2 === 1) pluck(ac, dest, 110, 2.2, 0.02, "sawtooth");
      // 长低鸣续着，别断
      if (bar % 3 === 2) pad(ac, dest, 55, 10, 0.045, "sine");
      bar++;
    };
    step();
    timers.push(setInterval(step, 3200));
  } else if (track === "rain") {
    bed("bandpass", 1150, 0.55, 0.055).f.frequency.value = 1150; // 雨
    bed("lowpass", 300, 0.6, 0.02);
    const notes = [523.25, 587.33, 392, 659.25, 440];
    let bar = 0;
    const step = () => {
      pluck(ac, dest, notes[bar % notes.length], 2.4, 0.03);
      if (bar % 4 === 2) pluck(ac, dest, notes[(bar + 2) % notes.length] / 2, 3.2, 0.026);
      if (bar % 6 === 5) pad(ac, dest, 65.4, 3.4, 0.04, "sine"); // 闷雷
      bar++;
    };
    step();
    timers.push(setInterval(step, 2600));
  } else if (track === "ember") {
    const b = bed("lowpass", 420, 0.8, 0.05);
    let bar = 0;
    const step = () => {
      pluck(ac, dest, bar % 2 ? 55 : 73.42, 1.8, 0.045, "triangle"); // 慢贝斯
      for (let i = 0; i < 3; i++) setTimeout(() => crackle(ac, dest, 0.05 + Math.random() * 0.04, 2400), Math.random() * 1500);
      if (bar % 4 === 0) pad(ac, dest, 146.83, 4.6, 0.018, "sine");
      b.f.frequency.setTargetAtTime(380 + Math.random() * 120, ac.currentTime, 1.5);
      bar++;
    };
    step();
    timers.push(setInterval(step, 1900));
  } else if (track === "wind") {
    const b = bed("bandpass", 520, 0.5, 0.075); // 风
    pad(ac, dest, 130.81, 10, 0.025, "sine");
    pad(ac, dest, 196, 10, 0.018, "sine", 5); // 空五度
    let bar = 0;
    const step = () => {
      b.f.frequency.setTargetAtTime(300 + Math.random() * 620, ac.currentTime, 2.2);
      if (bar % 3 === 0) pluck(ac, dest, PENTA[bar % PENTA.length] * 2, 2.6, 0.02);
      if (bar % 5 === 4) pad(ac, dest, 130.81, 9, 0.024, "sine");
      bar++;
    };
    step();
    timers.push(setInterval(step, 3400));
  } else {
    // forest
    bed("highpass", 2200, 0.6, 0.028);
    bed("lowpass", 260, 0.7, 0.02);
    let bar = 0;
    const step = () => {
      // 木琴一两个音 + 蟋蟀三连
      pluck(ac, dest, PENTA[(bar * 2) % PENTA.length] * 2, 1.2, 0.028);
      if (bar % 2 === 1) pluck(ac, dest, PENTA[(bar + 3) % PENTA.length] * 4, 0.8, 0.018);
      for (let i = 0; i < 3; i++) setTimeout(() => pluck(ac, dest, 4200, 0.05, 0.012, "triangle"), 900 + i * 90);
      if (bar % 4 === 0) pad(ac, dest, 98, 6, 0.02, "sine");
      bar++;
    };
    step();
    timers.push(setInterval(step, 2900));
  }

  const key = track;
  return {
    key,
    stop() {
      timers.forEach((t) => clearInterval(t));
      beds.forEach((b) => {
        try {
          const now = ac.currentTime;
          b.g.gain.cancelScheduledValues(now);
          b.g.gain.setValueAtTime(Math.max(0.0001, b.g.gain.value), now);
          b.g.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
          b.src.stop(now + 0.6);
        } catch {
          /* 已经停了 */
        }
      });
    },
  };
}

/** 自动档：白天按场所上色，夜里一律紧张 */
function autoTrack(phase: string, venue: string): Track {
  const p = String(phase || "");
  if (/NIGHT|WOLF|SEER|WITCH|GUARD|HUNTER_SHOT/i.test(p)) return "tension";
  switch (venue) {
    case "cafe":
      return "rain";
    case "bbq":
      return "ember";
    case "rooftop":
      return "wind";
    case "forest":
      return "forest";
    default:
      return "theme";
  }
}

function resolve(track: string, phase: string, venue: string): Track {
  if (track && track !== "auto") return track as Track;
  return autoTrack(phase, venue);
}

export function stopBgm(): void {
  if (cur) {
    cur.stop();
    cur = null;
  }
  curKey = "";
}

/** play=false 或关闭开关 → 停；同曲不重起 */
export function bgm(play: boolean, track: string, phase = "", venue = ""): void {
  if (!play) {
    stopBgm();
    return;
  }
  const t = resolve(track, phase, venue);
  const key = `${t}|${phase}|${venue}`;
  if (curKey === key && cur) {
    setBgmVolume();
    return;
  }
  stopBgm();
  const handle = build(t);
  if (!handle) return;
  cur = handle;
  curKey = key;
  setBgmVolume();
}

/** 诊断行用 */
export function bgmInfo(): { on: boolean; track: string; vol: number; ready: boolean } {
  return { on: !!cur, track: cur ? cur.key : "-", vol: Math.round(target() * 100) / 100, ready: !!bus };
}

export function ensureBgmBus(): void {
  out();
}
