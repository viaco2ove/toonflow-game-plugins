/**
 * 玩家设置（0.7.0 起音频拆成四路）：台词语音 / 背景音乐 / 环境音 / UI 音效
 * 存 localStorage，宿主里同源也有 localStorage（webview），失败就当没存过。
 */
import { reactive, watch } from "vue";

/** 台词语音：关闭 / 后端语音（宿主语音模型）/ 语音朗读（浏览器） */
export type VoiceMode = "off" | "host" | "say";

/** 背景音乐曲目：自动（按昼夜/场所挑）+ 5 首固定 */
export type BgmTrack = "auto" | "theme" | "tension" | "rain" | "ember" | "wind" | "forest";

export interface GameSettings {
  /** 台词语音三档 */
  voiceMode: VoiceMode;
  /** 台词语音音量 0~1 */
  voiceVol: number;
  /** 语速 0.7~1.6（只影响浏览器朗读） */
  voiceRate: number;
  /** ★ v1.3.4：等这句语音播完再翻下一句（关掉 = 回到快节奏，语音会被下一句掐掉） */
  voiceWait: boolean;
  /** 背景音乐开关 */
  bgm: boolean;
  /** 背景音乐音量 0~1 */
  bgmVol: number;
  /** 背景音乐曲目 */
  bgmTrack: BgmTrack;
  /** 场所环境音开关 */
  ambience: boolean;
  /** 环境音音量 0~1 */
  envVol: number;
  /** UI 音效开关（钟声/木槌/翻牌/走针） */
  uiSfx: boolean;
  /** UI 音效音量 0~1 */
  uiVol: number;
  /** 台词自动推进（不用点“继续”） */
  auto: boolean;
  /** 自动推进的停留秒数 */
  autoSec: number;
  /** 字幕字号 */
  subSize: "s" | "m" | "l";
}

const KEY = "wf_settings:v1";

export const DEFAULT_SETTINGS: GameSettings = {
  voiceMode: "host", // ★ 默认走后端语音（宿主的语音模型）
  voiceVol: 1,
  voiceRate: 1,
  voiceWait: true, // ★ 默认念完再翻页（否则字幕 1 秒翻过去、语音还没合成回来，等于没声音）
  bgm: true,
  bgmVol: 0.45,
  bgmTrack: "auto",
  ambience: true,
  envVol: 0.7,
  uiSfx: true,
  uiVol: 0.7,
  auto: true,
  autoSec: 6,
  subSize: "m",
};

function loadRaw(): any {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

/** 0.6.x 的老字段（sfx/voice/ambience…）迁到 0.7.0 的四路结构 */
function migrate(o: any): Partial<GameSettings> {
  const out: Partial<GameSettings> = {};
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof GameSettings)[]) {
    if (o[k] != null) (out as any)[k] = o[k];
  }
  if (out.voiceMode == null && typeof o.voice === "boolean") out.voiceMode = o.voice ? "say" : "off";
  if (out.uiSfx == null && typeof o.sfx === "boolean") out.uiSfx = o.sfx;
  if (out.uiVol == null && typeof o.sfxVol === "number") out.uiVol = o.sfxVol;
  if (out.envVol == null && typeof o.sfxVol === "number") out.envVol = o.sfxVol;
  if (out.voiceVol == null && typeof o.voiceVol !== "number") out.voiceVol = 1;
  return out;
}

export const settings = reactive<GameSettings>({ ...DEFAULT_SETTINGS, ...migrate(loadRaw()) });

watch(
  settings,
  () => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* 隐私模式下写不进去就算了 */
    }
  },
  { deep: true },
);

export function resetSettings(): void {
  Object.assign(settings, DEFAULT_SETTINGS);
}
