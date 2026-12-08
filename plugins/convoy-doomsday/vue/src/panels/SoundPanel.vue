<script setup lang="ts">
/**
 * SoundPanel.vue —— 音效设置（系统 → 设置 → 音效）
 * ==================================================
 * 关键约定：
 *   1. **音效默认关闭**。开关关闭时不创建 AudioContext（零 CPU / 零内存）。
 *   2. 配置落 **localStorage**（fs_sound_on / fs_sound_master / fs_sound_g:*），
 *      **不进 sys_state 存档** —— 音效偏好属于「这台设备的听感设置」，
 *      不应该跟着角色存档跨设备串味。
 *   3. 本面板只管**通用能力**（音量/开关）；
 *      业务专属音效由地图集通过 ctx.audio.register() 注入，不在这里配。
 */
import { computed, onMounted, reactive, ref } from "vue";
import {
  getGroupVolume,
  getMasterVolume,
  isSoundEnabled,
  setGroupVolume,
  setMasterVolume,
  setSoundEnabled,
  unlockAudio,
  play as playSound,
  audioContextState,
  audioStorageFailed,
  recipeCount,
} from "../audio/audioEngine";
import { GROUP_SAMPLE, SOUND_GROUPS, type SoundGroup } from "../audio/recipes";
import {
  VOICE_KINDS,
  VOICE_KIND_LABEL,
  getVoiceVolume,
  hydrateVoicePrefsFromStore,
  isVoiceEnabled,
  previewVoice,
  setAllVoiceEnabled,
  setVoiceEnabled,
  setVoiceVolume,
  voiceAiBroken,
  voiceAiLastError,
  voiceStorageFailed,
  voiceSupported,
  type VoiceKind,
} from "../audio/voiceTts";

/** 总开关（与引擎内状态同步） */
const on = ref(isSoundEnabled());
/** 主音量 */
const master = ref(getMasterVolume());
/**
 * ★ 分组音量：逐 key 赋值，**不要**整体替换对象。
 *   整体替换（`groups.value = {...groups.value, [g.id]: v}`）会让 Vue
 *   认为整个 groups 的依赖全变了 → 6 个滑块 + 6 个百分比文本全部重渲染。
 *   拖动时 input 事件每秒 60+ 次 → 明显卡手。
 */
const groups = reactive<Record<string, number>>(
  Object.fromEntries(SOUND_GROUPS.map((g) => [g.id, getGroupVolume(g.id)])),
);
/** 音频上下文状态（调试行） */
const ctxState = ref(audioContextState());
/** 已注册配方数（内置 + 地图集自定义） */
const recipeNum = ref(recipeCount());

/* ---------------- 语音朗读（短信/剧情/弹幕）---------------- */
const voiceOn = reactive<Record<string, boolean>>(
  Object.fromEntries(VOICE_KINDS.map((k) => [k, isVoiceEnabled(k)])),
);
/** 语音音量 */
const voiceVol = ref(getVoiceVolume());
const voiceOk = voiceSupported();
/** ★ AI 语音通道状态（连续失败已整体降级浏览器合成时提示） */
const aiBroken = ref(voiceAiBroken());
const aiErr = ref("");
/** ★ 本机存储写不进去（localStorage 配额满）→ 设置可能不保存，面板要提示 */
const storageBroken = ref(audioStorageFailed() || voiceStorageFailed());

/** 单个来源开关 */
function onVoiceToggle(kind: VoiceKind, v: boolean) {
  voiceOn[kind] = v;
  setVoiceEnabled(kind, v);
  storageBroken.value = audioStorageFailed() || voiceStorageFailed();
}
/** 全开/全关 */
function onVoiceAll(v: boolean) {
  for (const k of VOICE_KINDS) voiceOn[k] = v;
  setAllVoiceEnabled(v);
  storageBroken.value = audioStorageFailed() || voiceStorageFailed();
}
/** 语音音量 */
function onVoiceVol(v: number) {
  voiceVol.value = v;
  setVoiceVolume(v);
  storageBroken.value = audioStorageFailed() || voiceStorageFailed();
}
/** 试听一句 */
function previewTTS() {
  if (!voiceOk) return;
  previewVoice();
  // 试听后顺带刷新 AI 通道状态（连续失败降级会给出行内提示）
  window.setTimeout(() => { aiBroken.value = voiceAiBroken(); aiErr.value = voiceAiBroken() ? voiceAiLastError() : ""; }, 2500);
}

/** 状态文案 */
const stateText = computed(() => {
  switch (ctxState.value) {
    case "running": return "运行中";
    case "suspended": return "已暂停（需点击画面解锁）";
    case "unsupported": return "当前环境不支持音频";
    default: return "未初始化（开启后自动创建）";
  }
});

function refresh() {
  ctxState.value = audioContextState();
  recipeNum.value = recipeCount();
  storageBroken.value = audioStorageFailed() || voiceStorageFailed();
}

/** 总开关 */
function toggleAll(v: boolean) {
  on.value = v;
  setSoundEnabled(v);
  if (v) unlockAudio();
  refresh();
}

/** 主音量 */
function onMaster(v: number) {
  master.value = v;
  setMasterVolume(v);
}

/** 分组音量（逐 key 赋值 → 只有该滑块和它的百分比文本重渲染） */
function onGroup(g: SoundGroup, v: number) {
  groups[g] = v;
  setGroupVolume(g, v);
}

/** 试听（分组样例）—— force 绕过去重，保证「点了就有声」 */
function preview(g: SoundGroup) {
  if (!on.value) {
    // 未开启时先开启（用户点了试听 = 明确意图）
    toggleAll(true);
  }
  unlockAudio();
  playSound(GROUP_SAMPLE[g], { gain: 1, force: true });
  refresh();
}

/** 试听当前主音量下的全部分组 */
function previewAll() {
  if (!on.value) toggleAll(true);
  unlockAudio();
  let i = 0;
  for (const g of SOUND_GROUPS) {
    const delay = i * 320;
    i++;
    window.setTimeout(() => playSound(GROUP_SAMPLE[g.id]), delay);
  }
  refresh();
}

onMounted(async () => {
  // ★ 语音开关若上次是降级存到会话数据的（localStorage 写满时），这里回填一次
  await hydrateVoicePrefsFromStore();
  for (const k of VOICE_KINDS) voiceOn[k] = isVoiceEnabled(k);
  voiceVol.value = getVoiceVolume();
  refresh();
});
</script>

<template>
  <div class="sp-sound">
    <div class="sd-intro">
      音效<strong>默认关闭</strong>。开启后所有声音由引擎实时合成（无需下载素材），
      配置保存在本机浏览器（localStorage），<strong>不写入角色存档</strong>。
      <br />
      <span class="sd-intro__dim">
        首次开启时浏览器要求一次点击授权（自动播放策略），请在画面上点一下即可解锁。
      </span>
    </div>

    <!-- 总开关 -->
    <div class="sd-row sd-row--switch">
      <div class="sd-row__head">
        <label class="sd-row__label">音效总开关</label>
        <button
          class="sd-switch"
          :class="{ 'sd-switch--on': on }"
          @click="toggleAll(!on)"
        >{{ on ? "开" : "关" }}</button>
      </div>
      <div class="sd-row__hint">
        关闭时引擎完全不创建音频上下文，不占 CPU、也不占内存。
      </div>
    </div>

    <!-- 主音量 -->
    <div class="sd-row">
      <div class="sd-row__head">
        <label class="sd-row__label">主音量</label>
        <span class="sd-val">{{ Math.round(master * 100) }}%</span>
      </div>
      <input
        type="range" class="sd-range" min="0" max="1" step="0.05"
        :value="master"
        @input="onMaster(Number(($event.target as HTMLInputElement).value))"
        @change="preview('ui')"
      />
    </div>

    <!-- 分组音量 -->
    <div class="sd-sec">分组音量</div>
    <div v-for="g in SOUND_GROUPS" :key="g.id" class="sd-row">
      <div class="sd-row__head">
        <label class="sd-row__label">{{ g.label }}</label>
        <div class="sd-row__ctrl">
          <span class="sd-val">{{ Math.round((groups[g.id] ?? 0) * 100) }}%</span>
          <button class="sd-play" title="试听" @click="preview(g.id)">▶</button>
        </div>
      </div>
      <input
        type="range" class="sd-range" min="0" max="1" step="0.05"
        :value="groups[g.id] ?? 0"
        @input="onGroup(g.id, Number(($event.target as HTMLInputElement).value))"
        @change="preview(g.id)"
      />
    </div>

    <!-- ★ 本机存储告警：localStorage 写满时设置不保存（此前完全无感知） -->
    <div v-if="storageBroken" class="sd-warn">
      ⚠ 本机浏览器存储空间已满，音效/语音设置<b>可能无法长期保存</b>（语音开关会自动降级保存到会话数据）。
      可清理本机站点的调试缓存后重试。
    </div>

    <!-- ★ 语音朗读（2026-12-10）：短信/剧情/弹幕三处消息的语音开关 + 语音音量 -->
    <div class="sd-sec">语音朗读</div>
    <!-- ★ AI 语音整体降级时的行内提示（宿主语音接口不通/未配语音模型等） -->
    <div v-if="aiBroken" class="sd-warn">
      ⚠ AI 语音接口暂不可用（{{ aiErr }}），已自动降级为浏览器合成朗读。可检查宿主语音模型配置后重试（刷新页面恢复 AI 通道）。
    </div>
    <div class="sd-row">
      <div class="sd-row__head">
        <label class="sd-row__label">语音来源</label>
        <div class="sd-row__ctrl">
          <button
            class="sd-btn sd-btn--ghost"
            :disabled="!voiceOk"
            @click="onVoiceAll(!VOICE_KINDS.every((k) => voiceOn[k]))"
          >{{ VOICE_KINDS.every((k) => voiceOn[k]) ? "全关" : "全开" }}</button>
          <button class="sd-btn" :disabled="!voiceOk" @click="previewTTS">试听</button>
        </div>
      </div>
      <div class="sd-row__hint">
        勾选后，<b>短信群聊</b> / <b>剧情聊天框</b> / <b>进段弹幕</b> 里的角色台词会朗读出来
        （系统提示行不读）。语音由<b>语音大模型</b>生成（调用宿主语音接口），浏览器合成兜底。
        <template v-if="!voiceOk">当前环境不支持语音。</template>
      </div>
      <label v-for="k in VOICE_KINDS" :key="k" class="sd-check">
        <input
          type="checkbox"
          :checked="voiceOn[k]"
          :disabled="!voiceOk"
          @change="onVoiceToggle(k, ($event.target as HTMLInputElement).checked)"
        />
        <span>{{ VOICE_KIND_LABEL[k] }}</span>
      </label>
    </div>

    <!-- 语音音量 -->
    <div class="sd-row">
      <div class="sd-row__head">
        <label class="sd-row__label">语音音量</label>
        <span class="sd-val">{{ Math.round(voiceVol * 100) }}%</span>
      </div>
      <input
        type="range" class="sd-range" min="0" max="1" step="0.05"
        :value="voiceVol"
        :disabled="!voiceOk"
        @input="onVoiceVol(Number(($event.target as HTMLInputElement).value))"
        @change="previewTTS"
      />
    </div>

    <div class="sd-actions">
      <button class="sd-btn" @click="previewAll">试听全部</button>
      <button class="sd-btn sd-btn--ghost" @click="refresh">刷新状态</button>
    </div>

    <!-- 调试状态行 -->
    <div class="sd-status">
      音频状态：<b>{{ stateText }}</b> · 已注册配方 <b>{{ recipeNum }}</b> 条
    </div>
  </div>
</template>

<style scoped>
.sp-sound { color: #e8eef5; font-size: 13px; }
.sd-intro { margin-bottom: 10px; line-height: 1.6; color: #c3cedb; }
.sd-intro strong { color: #7fb4ff; }
.sd-intro__dim { color: #8b98a8; font-size: 12px; }
.sd-sec { margin: 12px 0 6px; color: #9fd0ff; font-size: 12px; font-weight: 600; }
.sd-rows { display: flex; flex-direction: column; gap: 10px; }
.sd-row { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; padding: 8px 10px; }
.sd-row--switch { border-color: rgba(90,155,255,0.4); }
.sd-row__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.sd-row__label { font-weight: 600; }
.sd-row__ctrl { display: flex; align-items: center; gap: 8px; }
.sd-row__hint { color: #8b98a8; font-size: 11px; line-height: 1.5; margin-top: 4px; }
.sd-val { color: #9fd0ff; font-size: 12px; min-width: 42px; text-align: right; }
.sd-range { width: 100%; margin: 6px 0 2px; accent-color: #4d8ef7; }
.sd-switch { width: 46px; padding: 3px 0; border-radius: 4px; border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.08); color: #cfd8e3; cursor: pointer; font-size: 12px; }
.sd-switch--on { background: #2f6fd0; border-color: #5a9bff; color: #fff; }
.sd-play { width: 26px; height: 22px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.06); color: #cfd8e3; cursor: pointer; font-size: 11px; padding: 0; }
.sd-play:hover { background: rgba(90,155,255,0.25); }
.sd-actions { display: flex; gap: 8px; margin: 12px 0 8px; }
.sd-btn { padding: 6px 14px; border-radius: 5px; border: 1px solid #5a9bff; background: #2f6fd0; color: #fff; cursor: pointer; font-size: 12px; }
.sd-btn--ghost { background: rgba(255,255,255,0.06); border-color: rgba(255,255,255,0.22); color: #cfd8e3; }
.sd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
/* ★ 语音来源勾选行 */
.sd-check { display: flex; align-items: center; gap: 6px; margin-top: 6px; color: #d3dde8; font-size: 12px; cursor: pointer; user-select: none; }
.sd-check input { accent-color: #4d8ef7; width: 14px; height: 14px; cursor: pointer; }
.sd-check input:disabled { cursor: not-allowed; opacity: 0.5; }
/* ★ 存储空间告警 */
.sd-warn { margin: 10px 0 4px; padding: 8px 10px; border-radius: 6px; background: rgba(255, 170, 40, 0.12); border: 1px solid rgba(255, 170, 40, 0.45); color: #ffd9a0; font-size: 12px; line-height: 1.55; }
.sd-warn b { color: #fff; }
.sd-status { padding: 6px 10px; background: rgba(77,142,247,0.12); border-left: 3px solid #4d8ef7; border-radius: 3px; color: #b9d4ff; font-size: 12px; }
.sd-status b { color: #fff; }
</style>
