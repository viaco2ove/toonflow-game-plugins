<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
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
import { useGame } from "./composables/useGame";

const g = useGame();

const IDLE_HINT: Record<string, string> = {
  SETUP: "翻开身份牌，别让人看见。",
  NIGHT_START: "蜡烛灭了。天黑请闭眼。",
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

const askable = computed(() => !!g.state.value?.pendingAsk && !g.sheet.value.lobby);

function skip() {
  if (askable.value) g.pick("pass");
  else g.advance();
}

let off: (() => void) | null = null;
onMounted(() => { off = g.boot(); });
onBeforeUnmount(() => { if (off) off(); });
</script>

<template>
  <div class="frame" :class="{ night: g.isNight.value }" :data-phase="g.state.value?.phase || ''" :data-sheet="Object.entries(g.sheet.value).filter(([, v]) => v).map(([k]) => k).join(',')">
    <!-- 地图集背景画（tbg 包里的 images/bg*.jpg），没有地图集时这块透明 -->
    <div id="mapset-bg" class="mapset-bg" aria-hidden="true"></div>
    <SceneLayer :night="g.isNight.value" :blood="g.isWolfWin.value" />

    <TopBar
      :day="g.state.value?.day || 0"
      :phase-label="g.state.value?.phaseLabel || '待开局'"
      :board-label="g.state.value?.boardLabel || ''"
      :ai-mode="g.state.value?.aiMode || 'scripted'"
      :game-id="g.state.value?.gameId || ''"
      :elapsed="g.elapsed.value"
      :is-lobby="g.sheet.value.lobby"
      @exit="g.leave()"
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
      />

      <SubtitleBar
        v-if="!g.sheet.value.lobby"
        :typed="g.typed.value"
        :history="g.history.value"
        :narr="g.narr.value"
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
        @advance="g.advance()"
        @skip="skip"
        @exit="g.leave()"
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
      :mapset-from="g.mapsetLabel.value.from"
      :env-mode="g.envMode"
      :story="g.storyName.value"
      :upload-state="g.upload.state"
      :upload-msg="g.upload.msg"
      @set="g.setOption"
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
      @speak="g.speak"
    />

    <ResultPanel
      :open="g.sheet.value.result && !g.sheet.value.replay"
      :state="g.state.value"
      :busy="g.busy.value"
      @again="g.again()"
      @replay="g.replay()"
      @exit="g.leave()"
    />

    <ReplayPanel
      :open="g.sheet.value.replay"
      :log="g.state.value?.log || []"
      :busy="g.busy.value"
      @close="g.showReplay.value = false"
      @replay="g.replay()"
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
