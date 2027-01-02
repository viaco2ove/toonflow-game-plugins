<script setup lang="ts">
/**
 * 设置面板（0.7.0）：台词语音 / 背景音乐 / 环境音 / UI 音效 四路分开
 * 全部即时生效（settings 是 reactive，改完马上写 localStorage）。
 */
import { ref, computed, watch } from "vue";
import { settings, resetSettings, type BgmTrack, type VoiceMode } from "../settings";
import { audioInfo, sfx, unlockAudio, applyVolumes } from "../audio";
import { primeVoices, speak, voiceInfo, cancelVoice, resetHostTts, testVoiceLine, warmVoiceCatalog, voiceCatalogInfo } from "../voice";
import { bgm, bgmInfo, setBgmVolume } from "../bgm";

const props = defineProps<{ open: boolean; roleTest?: () => { name: string; voice: string; opt: any } | null }>();
const emit = defineEmits<{ (e: "close"): void }>();

const roleMsg = ref("");
const cat = ref({ count: 0, judge: "宿主默认", error: "" });

/** 试听某个角色自己的音色（跟法官不是一个嗓子才算对） */
function testRole() {
  const t = props.roleTest ? props.roleTest() : null;
  if (!t) {
    roleMsg.value = "牌桌上还没有角色，先开一局再来试听";
    return;
  }
  primeVoices();
  cancelVoice();
  testVoiceLine(`${t.name}：这桌上我先说话，你听我的声音。`, t.opt);
  roleMsg.value = `${t.name} · ${t.voice}`;
  setTimeout(refresh, 1800);
}

const diag = ref({ audio: "none", voice: "", zh: 0, mode: "off", source: "", error: "", mtrack: "-", host: false, latency: 0, streak: 0, broken: "", timeout: 25000 });

const VOICE_MODES: { id: VoiceMode; label: string; sub: string }[] = [
  { id: "off", label: "关闭", sub: "只看字幕" },
  { id: "host", label: "后端语音", sub: "用宿主的语音模型合成" },
  { id: "say", label: "语音朗读", sub: "浏览器本地朗读" },
];

const BGM_TRACKS: { id: BgmTrack; label: string }[] = [
  { id: "auto", label: "自动（按昼夜/场所）" },
  { id: "theme", label: "低徊主题" },
  { id: "tension", label: "夜里的低鸣" },
  { id: "rain", label: "夜雨残楼" },
  { id: "ember", label: "余烬" },
  { id: "wind", label: "街口冷风" },
  { id: "forest", label: "深林" },
];

function readDiag() {
  unlockAudio();
  primeVoices();
  const a = audioInfo();
  const v = voiceInfo();
  const b = bgmInfo();
  diag.value = {
    audio: a.state,
    voice: v.tts ? v.name : "此浏览器不支持语音朗读",
    zh: v.zh,
    mode: v.mode,
    source: v.source,
    error: v.error,
    mtrack: b.track,
    host: v.host,
    latency: v.latency,
    streak: v.streak,
    broken: v.broken,
    timeout: v.timeout,
    via: v.via,
    http: v.http,
    httpOk: v.httpOk,
    cached: v.cached,
    warming: v.warming,
  };
}

/** 台词语音到底走的哪条路：一句话说清宿主在不在、上次合成多久、为什么回落 */
const voicePath = computed(() => {
  const d = diag.value;
  if (settings.voiceMode === "off") return "已关闭，只看字幕";
  if (settings.voiceMode === "say") return "浏览器本地朗读";
  if (d.broken) return `后端语音不可用：${d.broken}`;
  if (d.source) return `${d.source}${d.latency ? `（最近一次 ${(d.latency / 1000).toFixed(1)}s）` : ""}`;
  if (d.streak) return `后端合成超时 ${d.streak} 次，还在重试`;
  if (d.httpOk) return `后端语音（宿主语音模型，已合成 ${d.httpOk} 句）`;
  return d.host
    ? "待触发（下一句台词会先请宿主合成）"
    : `待触发（无宿主桥，直接打宿主后端 /voice/preview${d.http ? "，上次：" + d.http : ""}）`;
});

/** AudioContext.resume() 是异步的，刚 unlock 就查会读成 suspended → 隔几百毫秒补读一次 */
function refresh() {
  readDiag();
  warmVoiceCatalog();
  cat.value = voiceCatalogInfo();
  setTimeout(() => { readDiag(); cat.value = voiceCatalogInfo(); }, 400);
  setTimeout(() => { readDiag(); cat.value = voiceCatalogInfo(); }, 1100);
}
watch(() => props.open, (o) => { if (o) setTimeout(refresh, 120); }, { immediate: true });

/** 0~1 的音量 ↔ 0~100 的滑条（直接用 v-model 会把 0~100 写进 0~1 的字段，音量失控） */
function pct(v: number): number {
  return Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100);
}

function setPct(key: "voiceVol" | "bgmVol" | "envVol" | "uiVol", e: Event, after?: () => void): void {
  const n = Number((e.target as HTMLInputElement).value);
  (settings as any)[key] = Math.max(0, Math.min(1, (isFinite(n) ? n : 0) / 100));
  if (after) after();
}

/* ── UI 音效 ── */
function toggleUiSfx() {
  settings.uiSfx = !settings.uiSfx;
  unlockAudio();
  applyVolumes();
  if (settings.uiSfx) sfx("knock");
  refresh();
}

/** 试听音效：钟声 + 木槌，两声连着放，一听就知道有没有声 */
function testSfx() {
  unlockAudio();
  applyVolumes();
  sfx("bell");
  setTimeout(() => sfx("gavel"), 900);
  setTimeout(refresh, 400);
}

/* ── 台词语音 ── */
function setVoiceMode(m: VoiceMode) {
  settings.voiceMode = m;
  cancelVoice();
  if (m !== "off") resetHostTts(); // 重新选后端语音 = 再给宿主一次机会
  refresh();
  if (m !== "off") setTimeout(() => { speak("天黑请闭眼。这句话是法官在念。", { judge: true }); refresh(); }, 180);
}

function testVoice() {
  primeVoices();
  cancelVoice();
  speak("天黑请闭眼。这句话是法官在念。", { judge: true });
  setTimeout(refresh, 1500);
}

/* ── 背景音乐 ── */
function toggleBgm() {
  settings.bgm = !settings.bgm;
  if (settings.bgm) {
    bgm(true, settings.bgmTrack, "", "");
    setBgmVolume();
  } else {
    bgm(false, settings.bgmTrack);
  }
  refresh();
}

function pickTrack(t: BgmTrack) {
  settings.bgmTrack = t;
  settings.bgm = true;
  bgm(true, t, "", "");
  setBgmVolume();
  setTimeout(refresh, 200);
}

/* ── 环境音 ── */
function toggleAmbience() {
  settings.ambience = !settings.ambience;
  unlockAudio();
  applyVolumes();
  refresh();
}

function pickSec(s: number) {
  settings.autoSec = s;
  settings.auto = true;
}
</script>

<template>
  <div class="sheet" :class="{ on: open }" @click.self="emit('close')">
    <div class="card card--settings">
      <div class="kicker">牌桌设定</div>
      <h2>设置</h2>

      <div class="card__body">
        <!-- 台词语音 -->
        <div class="set-hd">台词语音</div>
        <div class="set-row set-row--c3">
          <button v-for="m in VOICE_MODES" :key="m.id" class="pill pill--stack"
            :class="{ on: settings.voiceMode === m.id }" @click="setVoiceMode(m.id)">
            <b>{{ m.label }}</b>
            <small>{{ m.sub }}</small>
          </button>
        </div>
        <p class="voice-path" :class="{ bad: settings.voiceMode === 'host' && (!!diag.broken || (!diag.httpOk && !diag.host && !!diag.http)) }">
          {{ voicePath }}
        </p>
        <div class="set-row set-row--slider" :class="{ dim: settings.voiceMode === 'off' }">
          <div class="set-label"><b>台词音量</b></div>
          <input type="range" min="0" max="100" step="5" :value="pct(settings.voiceVol)"
            :disabled="settings.voiceMode === 'off'" @input="setPct('voiceVol', $event)" />
          <span class="set-val">{{ pct(settings.voiceVol) }}%</span>
        </div>
        <div class="set-row set-row--slider" :class="{ dim: settings.voiceMode !== 'say' }">
          <div class="set-label"><b>语速</b><small>仅「语音朗读」档</small></div>
          <input type="range" min="70" max="160" step="5" :value="Math.round(settings.voiceRate * 100)"
            :disabled="settings.voiceMode !== 'say'"
            @input="settings.voiceRate = Number(($event.target as HTMLInputElement).value) / 100" />
          <span class="set-val">{{ settings.voiceRate.toFixed(2) }}×</span>
        </div>
        <div class="set-row" :class="{ dim: settings.voiceMode === 'off' }">
          <div class="set-label">
            <b>等语音播完再翻页</b>
            <small>关掉回到快节奏，但语音会被下一句掐掉</small>
          </div>
          <button class="sw" :class="{ on: settings.voiceWait }" :disabled="settings.voiceMode === 'off'"
            @click="settings.voiceWait = !settings.voiceWait"><i></i></button>
        </div>
        <div class="set-row">
          <div class="set-label">
            <b>角色各用自己的音色</b>
            <small>有角色音色就用角色本音，没有才退到宿主默认；法官/旁白用「讲述者」那一档</small>
          </div>
          <button class="btn sm" :disabled="settings.voiceMode === 'off'" @click="testRole">试听角色音</button>
        </div>
        <p v-if="roleMsg" class="voice-path">{{ roleMsg }}</p>

        <!-- 背景音乐 -->
        <div class="set-hd">背景音乐</div>
        <div class="set-row">
          <div class="set-label">
            <b>音乐</b>
            <small>现场合成，不占流量</small>
          </div>
          <button class="sw" :class="{ on: settings.bgm }" @click="toggleBgm"><i></i></button>
        </div>
        <div class="set-row set-row--slider" :class="{ dim: !settings.bgm }">
          <div class="set-label"><b>音量</b></div>
          <input type="range" min="0" max="100" step="5" :value="pct(settings.bgmVol)" :disabled="!settings.bgm"
            @input="setPct('bgmVol', $event, setBgmVolume)" />
          <span class="set-val">{{ pct(settings.bgmVol) }}%</span>
        </div>
        <div class="set-row set-row--sel" :class="{ dim: !settings.bgm }">
          <div class="set-label"><b>曲目</b><small>当前：{{ diag.mtrack }}</small></div>
          <select class="set-sel" :value="settings.bgmTrack" :disabled="!settings.bgm"
            @change="pickTrack(($event.target as HTMLSelectElement).value as BgmTrack)">
            <option v-for="t in BGM_TRACKS" :key="t.id" :value="t.id">{{ t.label }}</option>
          </select>
        </div>

        <!-- 环境音 -->
        <div class="set-hd">环境音</div>
        <div class="set-row">
          <div class="set-label">
            <b>场所环境音</b>
            <small>街口冷风 · 夜雨残楼 · 余烬 · 林间虫鸣</small>
          </div>
          <button class="sw" :class="{ on: settings.ambience }" @click="toggleAmbience"><i></i></button>
        </div>
        <div class="set-row set-row--slider" :class="{ dim: !settings.ambience }">
          <div class="set-label"><b>音量</b></div>
          <input type="range" min="0" max="100" step="5" :value="pct(settings.envVol)" :disabled="!settings.ambience"
            @input="setPct('envVol', $event, applyVolumes)" />
          <span class="set-val">{{ pct(settings.envVol) }}%</span>
        </div>

        <!-- UI 音效 -->
        <div class="set-hd">UI 音效</div>
        <div class="set-row">
          <div class="set-label">
            <b>音效</b>
            <small>钟声 · 木槌 · 翻牌 · 走针</small>
          </div>
          <button class="sw" :class="{ on: settings.uiSfx }" @click="toggleUiSfx"><i></i></button>
        </div>
        <div class="set-row set-row--slider" :class="{ dim: !settings.uiSfx }">
          <div class="set-label"><b>音量</b></div>
          <input type="range" min="0" max="100" step="5" :value="pct(settings.uiVol)" :disabled="!settings.uiSfx"
            @input="setPct('uiVol', $event, applyVolumes)" />
          <span class="set-val">{{ pct(settings.uiVol) }}%</span>
        </div>
        <div class="set-row set-row--mini">
          <button class="btn sm" @click="testSfx">试听音效</button>
          <button class="btn sm" :disabled="settings.voiceMode === 'off'" @click="testVoice">试听台词</button>
          <span class="hint diag" :class="{ bad: diag.audio !== 'running' }">
            音频：{{ diag.audio === 'running' ? '就绪' : '被浏览器拦着，点一下屏幕即可' }} · 台词：{{ diag.source || (settings.voiceMode === 'off' ? '已关闭' : '待触发') }}{{ diag.error ? `（${diag.error}）` : '' }} · 通道：{{ diag.via || '还没合成过' }} · 宿主：{{ diag.host ? '已连接' : '无（走 /voice/preview 直连）' }}{{ diag.http ? ` · 直连报错：${diag.http}` : '' }} · 已合成缓存 {{ diag.cached }} 句{{ diag.warming ? `（在途 ${diag.warming}）` : '' }} · 宿主音色库 {{ cat.count }} 档{{ cat.error ? `（${cat.error}）` : '' }} · 朗读音色：{{ diag.voice }}{{ diag.zh ? `（中文 ${diag.zh} 个）` : '（无中文包）' }}
          </span>
        </div>

        <!-- 自动推进 -->
        <div class="set-hd">流程</div>
        <div class="set-row">
          <div class="set-label">
            <b>自动推进</b>
            <small>不用点「继续」，倒计时到点自己往下走</small>
          </div>
          <button class="sw" :class="{ on: settings.auto }" @click="settings.auto = !settings.auto"><i></i></button>
        </div>
        <div class="set-row set-row--chips" :class="{ dim: !settings.auto }">
          <div class="set-label"><b>停留</b></div>
          <button v-for="s in [3, 5, 8, 12]" :key="s" class="pill" :class="{ on: settings.auto && settings.autoSec === s }"
            :disabled="!settings.auto" @click="pickSec(s)">{{ s }} 秒</button>
        </div>

        <!-- 字号 -->
        <div class="set-row set-row--chips">
          <div class="set-label"><b>字幕字号</b></div>
          <button v-for="z in ['s', 'm', 'l']" :key="z" class="pill" :class="{ on: settings.subSize === z }"
            @click="settings.subSize = z as 's' | 'm' | 'l'">{{ z === 's' ? '小' : z === 'm' ? '中' : '大' }}</button>
        </div>
      </div>

      <div class="row">
        <button class="btn ghost" @click="resetSettings(); applyVolumes(); sfx('click'); refresh()">恢复默认</button>
        <button class="btn gold" @click="emit('close')">好了</button>
      </div>
    </div>
  </div>
</template>
