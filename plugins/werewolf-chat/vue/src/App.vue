<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import SceneLayer from "./components/SceneLayer.vue";
import TopBar from "./components/TopBar.vue";
import SeatRail from "./components/SeatRail.vue";
import PortraitStage from "./components/PortraitStage.vue";
import SubtitleBar from "./components/SubtitleBar.vue";
import ActionBar from "./components/ActionBar.vue";
import LobbyPanel from "./panels/LobbyPanel.vue";
import RevealPanel from "./panels/RevealPanel.vue";
import AskPanel from "./panels/AskPanel.vue";
import ResultPanel from "./panels/ResultPanel.vue";
import ReplayPanel from "./panels/ReplayPanel.vue";
import SettingsPanel from "./panels/SettingsPanel.vue";
import RulesCard from "./panels/RulesCard.vue";
import CutsceneLayer from "./components/CutsceneLayer.vue";
import LeisureStrip from "./components/LeisureStrip.vue";
import { useGame } from "./composables/useGame";
import { unlockAudio, sfx } from "./audio";
import { hasHost, requestFullscreen } from "./bridge";

const g = useGame();

/* ───────── 全屏 ─────────
 * 同 convoy-doomsday 的做法：全屏是**宿主的 CSS 全屏信令**（tf_plugin_fullscreen →
 * .play-plugin-minigame-panel--fullscreen{position:fixed;inset:0}），不依赖浏览器
 * Fullscreen API，所以不需要用户手势、自动化点也一样生效。
 *   进牌桌（发牌起）自动铺满 → 回开局面板 / 退场自动收回；
 *   顶栏那颗 ⛶ 只是手动兜底（宿主全屏时会隐藏面板头部，必须留还原入口）。
 */
const fullscreen = ref(false);

function applyFullscreen(next: boolean): void {
  // 宿主模式：发信令即可，宿主一定会照做
  if (hasHost()) {
    fullscreen.value = next;
    requestFullscreen(next);
    return;
  }
  // dev 页（无宿主）：退回浏览器 Fullscreen API，状态以 fullscreenchange 为准
  try {
    if (next) {
      const p = document.documentElement.requestFullscreen?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } else if (document.fullscreenElement) {
      const p = document.exitFullscreen?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch {
    /* 保持原状 */
  }
}

/** 发牌进场即铺满、退回开局面板即收回（只认相位的进出边沿，不跟用户手动切换抢） */
watch(
  () => g.sheet.value.lobby,
  (isLobby, wasLobby) => {
    if (isLobby === wasLobby) return;
    applyFullscreen(!isLobby);
  }
);

function toggleFullscreen(): void {
  applyFullscreen(!fullscreen.value);
}

/** dev 页下用户按 Esc 退出浏览器全屏时，把按钮状态同步回来 */
function onFullscreenChange(): void {
  if (hasHost()) return;
  fullscreen.value = !!document.fullscreenElement;
}

/** 离开牌桌：先还原全屏，再走原来的退场流程，避免面板停在整屏 */
function leaveTable(): void {
  if (fullscreen.value) applyFullscreen(false);
  g.leave();
}

const IDLE_HINT: Record<string, string> = {
  SETUP: "翻开身份牌，别让人看见。",
  INTRO: "先看看这是哪儿，桌上坐的都是什么人。",
  RULES: "规矩过一遍，等下就不重复了。",
  NIGHT_START: "夜色压下来。先闭眼，别出声。",
  DAY_START: "天亮了。有人在昨晚说了谎，而且不打算改。",
  GAME_END: "牌桌清空，只剩下记录。",
};

const idleHint = computed(() => {
  const ph = g.phase.value;
  if (IDLE_HINT[ph]) return IDLE_HINT[ph];
  if (/^NIGHT_/.test(ph)) return "夜里只有很短的一段时间，够做一件事。";
  if (/^DAY_BADGE/.test(ph)) return "警徽只有一枚，抢的人都想带着全场走。";
  if (ph === "DAY_VOTE" || ph === "DAY_RESOLVE") return "现在每张票都要写名字。";
  return "等他/她把话说完。";
});

const speakerLabel = computed(() => {
  if (g.narr.value) return "旁白";
  const seat = g.curSeat.value;
  const p = g.players.value.find((x) => x.seat === seat);
  if (!p) return "—";
  return `${p.name} · ${p.seat + 1} 号`;
});

const humanArt = computed(() => g.players.value.find((p) => p.isHuman)?.art || 1);

const stagePlayer = computed(() => g.activePlayer.value || g.players.value.find((p) => p.isHuman) || null);
const stageDead = computed(() => g.activePlayer.value ? !g.activePlayer.value.alive : false);
const stageWolf = computed(() => g.isNight.value && !stageDead.value);

const pickedIds = computed(() => g.castSel.value.map((r) => r.id));
const mapsetName = computed(() => g.mapsetLabel.value.name);
const mapsetLobbyTitle = computed(
  () => g.mapset.value?.mapset.texts?.lobby?.title || mapsetName.value
);

const askable = computed(() => !!g.state.value?.pendingAsk && !g.sheet.value.lobby);

/** 白天能起身走动（休闲）的时候：轮到自己说话、或者七嘴八舌的间隙；旁观模式没有 */
const leisureOpen = computed(() => {
  const s = g.state.value;
  if (!s || s.phase !== "DAY_SPEECH") return false;
  if (!s.players.some((p) => p.isHuman)) return false;
  const kind = s.pendingAsk?.kind;
  if (kind && kind !== "speech") return false;
  return true;
});

const storyIntro = computed(() => g.state.value?.world?.intro || "");

function skip() {
  if (g.skipPlay()) return;
  if (askable.value) g.pick("pass");
  else g.advance();
}

/** 工具区那颗喇叭：一键静音/恢复「UI 音效」（BGM/环境音/台词各有自己的开关，在设置里） */
function toggleSfx() {
  g.settings.uiSfx = !g.settings.uiSfx;
  if (g.settings.uiSfx) {
    unlockAudio();
    sfx("knock");
  }
}

let off: (() => void) | null = null;
onMounted(() => {
  off = g.boot();
  document.addEventListener("fullscreenchange", onFullscreenChange);
});
onBeforeUnmount(() => {
  document.removeEventListener("fullscreenchange", onFullscreenChange);
  // 插件被卸载（宿主切场景 / 关小游戏）时也要把宿主面板从全屏状态放回来
  if (fullscreen.value) applyFullscreen(false);
  if (off) off();
});
</script>

<template>
  <div
    class="frame"
    :class="[`sub-${g.settings.subSize}`, {
      night: g.isNight.value,
      'has-venue': g.options.mode === 'boardgame',
      'story-mode': g.options.mode === 'story',
      'btn-cut': g.frameFlags.value.cut,
      'btn-outline': g.frameFlags.value.outline,
      'has-mapset': g.frameFlags.value.hasMapset,
    }]"
    :data-phase="g.state.value?.phase || ''"
    :data-sheet="Object.entries(g.sheet.value).filter(([, v]) => v).map(([k]) => k).join(',')"
  >
    <!-- 地图集背景画（tbg 包里的 images/bg*.jpg），没有地图集时这块透明 -->
    <div id="mapset-bg" class="mapset-bg" aria-hidden="true"></div>
    <SceneLayer
      :night="g.isNight.value"
      :blood="g.isWolfWin.value"
      :venue="g.options.venue"
      :mode="g.options.mode"
    />

    <TopBar
      :day="g.state.value?.day || 0"
      :phase-label="g.state.value?.phaseLabel || '待开局'"
      :board-label="g.state.value?.boardLabel || ''"
      :ai-mode="g.state.value?.aiMode || 'scripted'"
      :game-id="g.state.value?.gameId || ''"
      :elapsed="g.elapsed.value"
      :is-lobby="g.sheet.value.lobby"
      :fullscreen="fullscreen"
      :lobby-title="mapsetLobbyTitle"
      @exit="leaveTable()"
      @settings="g.openSettings()"
      @fullscreen="toggleFullscreen()"
    />

    <div class="stage-body">
      <SeatRail
        v-if="!g.sheet.value.lobby"
        side="left"
        :players="g.players.value"
        :active-seat="g.activeSeat.value"
        :pickable="g.pickable.value"
        :selected="g.sel.value"
        @seat="g.selectSeat"
      />
      <SeatRail
        v-if="!g.sheet.value.lobby"
        side="right"
        :players="g.players.value"
        :active-seat="g.activeSeat.value"
        :pickable="g.pickable.value"
        :selected="g.sel.value"
        @seat="g.selectSeat"
      />

      <PortraitStage
        v-if="!g.sheet.value.lobby"
        :player="stagePlayer"
        :art="humanArt"
        :dead="stageDead"
        :wolf="stageWolf"
        :judge="g.isJudgeLine.value"
        :judge-img="g.mapset.value?.judgeImg || ''"
      />

      <SubtitleBar
        v-if="!g.sheet.value.lobby"
        :typed="g.typed.value"
        :history="g.history.value"
        :narr="g.narr.value"
        :judge="g.isJudgeLine.value"
        :playing="g.playing.value"
        :speaker-label="g.playing.value ? speakerLabel : '牌桌'"
        :idle-hint="idleHint"
      />

      <ActionBar
        v-if="!g.sheet.value.lobby"
        :busy="g.busy.value"
        :playing="g.playing.value"
        :askable="askable"
        :can-advance="g.canAdvance.value"
        :chip="g.chipText.value"
        :auto="g.settings.auto"
        :remain="g.autoRemain.value"
        :total="g.settings.autoSec"
        :sfx-on="g.settings.uiSfx"
        @advance="g.advanceNow()"
        @skip="skip"
        @exit="leaveTable()"
        @settings="g.openSettings()"
        @toggle-sfx="toggleSfx"
      />
    </div>

    <LobbyPanel
      :open="g.sheet.value.lobby"
      :options="g.options"
      :busy="g.busy.value"
      :has-replay="!!g.state.value?.replayId"
      :roster="g.roster.value"
      :picked="pickedIds"
      :seats-need="g.seatsNeed.value"
      :mapset-name="mapsetName"
      :mapset-texts="g.mapset.value?.mapset.texts"
      :mapset-scene-images="g.mapset.value?.sceneImages"
      :mapset-from="g.mapsetLabel.value.from"
      :env-mode="g.envMode"
      :story="g.storyName.value"
      :intro="storyIntro"
      :upload-state="g.upload.state"
      :upload-msg="g.upload.msg"
      :restored="g.restored.value"
      @set="g.setOption"
      @scene="g.setScene"
      @toggle="g.toggleRole"
      @clear="g.clearCast"
      @upload="g.uploadMapset"
      @start="g.start()"
      @replay="g.replay()"
    />

    <RevealPanel
      :open="g.sheet.value.reveal && !g.sheet.value.replay"
      :me="g.state.value?.me || null"
      :busy="g.busy.value"
      :art="humanArt"
      :player="g.players.value.find((p) => p.isHuman) || null"
      @ack="g.revealAck()"
    />

    <AskPanel
      :open="g.sheet.value.ask && !g.sheet.value.replay"
      :ask="g.state.value?.pendingAsk || null"
      :busy="g.busy.value"
      @pick="g.pick"
      @speak="g.submitSpeech"
    />

    <ResultPanel
      :open="g.sheet.value.result && !g.sheet.value.replay"
      :state="g.state.value"
      :busy="g.busy.value"
      @again="g.again()"
      @replay="g.replay()"
      @exit="leaveTable()"
    />

    <ReplayPanel
      :open="g.sheet.value.replay"
      :log="g.state.value?.log || []"
      :busy="g.busy.value"
      @close="g.showReplay.value = false"
      @replay="g.replay()"
    />

    <SettingsPanel :open="g.showSettings.value" :role-test="g.testRoleVoice" @close="g.closeSettings()" />

    <!-- v1.2：过场整屏演出（天黑 / 天亮 / 有人倒下） -->
    <CutsceneLayer :cut="g.cutscene.value" :day="g.state.value?.day || 0" :venue="g.options.venue" :mode="g.options.mode" />

    <!-- v1.2：进场 / 规则 -->
    <RulesCard
      :open="g.rulesOpen.value && !g.sheet.value.lobby && !g.sheet.value.reveal"
      :lines="g.state.value?.ruleText || []"
      :phase="g.state.value?.phase || ''"
      :mode="g.options.mode"
      :busy="g.busy.value"
      @play="g.playRules()"
      @close="g.skipAndAdvance()"
    />

    <!-- v1.2：休闲（白天起身买点吃的 / 私聊两句） -->
    <LeisureStrip
      :open="leisureOpen && !g.sheet.value.replay"
      :venue="g.options.venue"
      :mode="g.options.mode"
      :disabled="g.busy.value"
      @do="g.leisure"
    />
  </div>
</template>

<style scoped>
/* 左轨用一层 wrapper 定位，避免两条轨道的 CSS 选择器相互干扰；其余样式全在 styles.css */
.rail-l-wrap {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.rail-l-wrap > .rail {
  pointer-events: auto;
}
</style>

