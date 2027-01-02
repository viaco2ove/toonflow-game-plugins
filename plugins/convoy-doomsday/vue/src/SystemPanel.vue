<script setup lang="ts">
import { ref, watch } from "vue";
import BagPanel from "./panels/BagPanel.vue";
import RingPanel from "./panels/RingPanel.vue";
import ShopPanel from "./panels/ShopPanel.vue";
import SkillPanel from "./panels/SkillPanel.vue";
import RolePanel from "./panels/RolePanel.vue";
import EventPanel from "./panels/EventPanel.vue";
import QuestLogPanel from "./panels/QuestLogPanel.vue";
import AIPanel from "./panels/AIPanel.vue";
import SoundPanel from "./panels/SoundPanel.vue";
import SegmentPanel from "./panels/SegmentPanel.vue";
import DungeonPanel from "./panels/DungeonPanel.vue";
import VehiclePanel from "./panels/VehiclePanel.vue";
import PlotPanel from "./panels/PlotPanel.vue";
import NpcPanel from "./panels/NpcPanel.vue";
import SmsPanel from "./sms/SmsPanel.vue";
import type { SmsContact } from "./sms/SmsNewGroupModal.vue";
import type { Conversation } from "./sms/types";
import { getLevelDisplayName } from "./mapConfig";
import { sfx } from "./audio/gameSounds";
import type { AISettings } from "./ai/aiConfig";
import { DEFAULT_AI_SETTINGS } from "./ai/aiConfig";
import { getSampleRate, setSampleRate, getProtoRate, setProtoRate } from "./convoy/convoySegment";

type TabId = "sms" | "bag" | "ring" | "shop" | "skill" | "role" | "event" | "quest" | "segment" | "dungeon" | "vehicle" | "npc" | "plot" | "ai" | "config";

const props = defineProps<{
  player: any;
  npcs: any[];
  bagItems: any[];
  ringItems: any[];
  ringSkills: any[];
  skills: any[];
  goods: any[];
  goodsSource: string;
  gold: number;
  currentMp: number;
  currentMaxMp: number;
  currentMap: string;
  playerX: number;
  playerY: number;
  navPath: string[];
  notice: string;
  /** 事件系统：当前地图事件定义 + flag 状态 + 区域定义 + repeat fire 次数 */
  eventDefs?: any[];
  eventFlags?: Record<string, unknown>;
  eventZones?: { name: string; x: number; y: number; rx?: number; ry?: number; r?: number }[];
  eventRepeatHits?: Record<string, number>;
  /** 任务板：进度视图（宿主 state.questView 权威，本页签只读） */
  questView?: any;
  /** ★ 对话任务可寻路的 NPC 目标（key=委托 id，由 App.vue 从故事地图包解析） */
  navTargets?: Record<string, any>;
  /** AI 托管配置（系统 → AI 页签） */
  aiSettings?: AISettings;
  /** 当前托管角色数（用于估算请求频率） */
  aiManagedCount?: number;
  /** ★ 通信(短信)：会话列表 */
  smsConversations?: Conversation[];
  /** ★ 通信(短信)：当前打开的会话ID */
  smsActiveId?: string;
  /** ★ 通信(短信)：未读总数（tab 角标） */
  smsUnread?: number;
  /** ★ 通信(短信)：通讯录（新建群聊选人） */
  smsContacts?: SmsContact[];
  /** ★ 通信(短信)：roleId → 头像 URL */
  smsAvatarMap?: Record<string, string>;
  /** ★ 通信(短信)：玩家自己的头像 URL */
  smsPlayerAvatar?: string;
  /** ★ 全屏状态（由宿主 minigame.setFullscreen 驱动；控制头部按钮图标） */
  fullscreenOn?: boolean;
  /** ★ 路段页：背景图状态 + 当前路段 meta + 岔路选项 + 关卡名 */
  segmentInfo?: { key: string | null; status: string; hasImage: boolean; fallback: boolean } | null;
  /** 背景图预览 dataURL（转发给 SegmentPanel 缩略图） */
  bgPreview?: string | null;
  segmentMeta?: any;
  /** ★ 修正2：路段信息 agent 结果（详细叙述/氛围/天气/时间/重要提示/岔路文案） */
  roadInfo?: any;
  forkOptions?: any[];
  /** ★ 岔路预生成状态（与 forkOptions 索引对齐：pending/ready/failed） */
  forkStatuses?: string[];
  /** ★ 上一个路段摘要（无则 null） */
  prevSeg?: any;
  segmentLevel?: string;
  /** ★ 路段页：数据库存档列表（上限 N 段）+ 加载态 + 缓存路段量 */
  segList?: any[];
  segListLoading?: boolean;
  cacheMax?: number;
  /** ★ 载具页（设计：载具功能设计.md）：车库/图纸/队伍/角色列表/背包物品/金币/用户等级/乘坐态 */
  vehVehicles?: any[];
  vehBlueprints?: any[];
  /** ★ V2（2026-12-09）图纸池（商店「图纸打造」抽屉） */
  vehBpPool?: any[];
  vehBpPoolStatus?: string;
  vehBpPoolError?: string;
  vehSquad?: any;
  vehMembers?: Array<{ uid: string; name: string; isUser: boolean; ridingName: string; role: string }>;
  vehUserItems?: Array<{ key: string; name: string; icon?: string; count: number }>;
  vehGold?: number;
  vehUserLevel?: number;
  vehRide?: { vehicleId: string | null; mode: "drive" | "ride" | null };
  /** ★ 2026-12-12 载具参数卡-背包：物品元数据（itemMeta，转发 VehiclePanel 编辑表单） */
  vehItemMeta?: Record<string, any>;
  /** ★ 2026-12-12 形象补生成：正在补图的图纸 id（转发 VehiclePanel → BlueprintModal） */
  vehBpImgBusyId?: string;
  /** ★ 2026-12-12 重铸形象：载具侧图库（source=veh_ai 的条目，App.vue 已分区过滤） */
  vehGallery?: any[];
  /** ★ 2026-12-12 重铸形象：正在进行的动作（本地 pending 信号，转发 VehiclePanel） */
  vehSpriteBusyAction?: string;
  /** ★ 2026-12-12 重铸形象：AI 生成回包状态 */
  vehSpriteGen?: { status?: string; message?: string } | null;
  /** ★ 剧情页（2026-12-07）：剧情记录/当前剧情线/当前段 key */
  plotLog?: any[];
  plotLine?: string;
  plotCurrentSeg?: string;
  /** ★ @ 点名候选（2026-12-10）：在场角色名册（buildSegCast 产出，滤玩家） */
  plotMembers?: Array<{ id: string; name: string }>;
  /** ★ 弹幕记录（2026-12-10：剧情页签回看——顶部气泡 9s 即逝） */
  barrageLog?: any[];
  /** ★ 外部指定页签（副本里「看看货架」→ 商城；空 = 不干预） */
  tab?: string;
  /** ★ NPC 面板（2026-12-12）：当前路段 key（入侵种归属路段用） */
  npcSegKey?: string;
  /** ★ NPC 面板：扣金币回调（App 注入；emit 不返回监听器结果，扣费必须走 prop） */
  npcPayGold?: (cost: number) => Promise<boolean>;
  /** ★ NPC 面板：保存成功回调（App 注入：入侵种立即落地当前段；prop 传函数同扣费原因） */
  npcAfterSave?: (entry: any) => void;
  /** ★ NPC 面板：召唤到地图（App 注入：入侵种实体拉到玩家身边） */
  npcSummon?: (entry: any) => void;
  /** ★ NPC 面板：会话共享图库（= s.spriteGallery，NPC 与角色侧同源） */
  npcSpriteGallery?: any[];
  /** ★ 路段生成模式（2026-12-12 路段.生成模式.md）：auto 概率 / agent / proto agent图 / fallback 兜底 / sample 样例 */
  segmentMapMode?: string;
  /** ★ 路段背景模式：auto 概率 / agent / fallback 兜底（用已生成的背景图） */
  segmentBgMode?: string;
  /** ★ 路段出生点安全区开关（2026-12-21）：默认关（无安全区） */
  segmentSafeZone?: boolean;
  /** ★ 当前路段来源信息（地形类型 / 路段图名称 / 路段模式 / 路段背景模式） */
  segmentSourceInfo?: {
    terrainId: string; terrainName: string;
    mapName: string; mapSource: string; mapMode: string;
    bgSource: string; bgMode: string;
  } | null;
  /** ★ 路段地图生成状态（2026-12-12）：失败原因要显示出来 */
  segmentGenState?: { state: "idle" | "pending" | "ok" | "failed"; reason: string } | null;
  /** ★ 副本（2026-12-14 副本设计.详细.md M1b）：索引条目 / 空间副本 / 预制清单 / 两级上限 / 当前所在副本 */
  dungeonList?: any[];
  dungeonSpaces?: any[];
  dungeonPresets?: any[];
  /** ★ 已发现的地点（缺口③）：世界场所没发现的不显示 */
  dungeonPlaces?: string[];
  dungeonLoading?: boolean;
  dungeonSlotMax?: number;
  dungeonArchiveMax?: number;
  dungeonGenMode?: string;
  dungeonCountMode?: string;
  dungeonIn?: boolean;
  dungeonTitle?: string;
  /** ★ 可邀请角色候选（2026-12-18：系统-副本面板里的固定邀请按钮） */
  dungeonInviteCandidates?: Array<{ id: string; name: string }>;
  /** ★ 正在展开邀请列表的副本 key */
  dungeonInvitePanelKey?: string;
}>();

const emit = defineEmits<{ (e: string, ...args: any[]): void }>();

const tabs: { id: TabId; label: string; icon: string }[] = [
  // ★ 通信放第一位 —— 未读消息是高频入口，应该最容易被看到
  // ★ 车队模式无 fs 传统地图：原「地图」页签（21 张 fs 遗留关卡传送）已删除，
  //   出行信息由「路段」页签承担（路段进度 + 背景图状态 + 岔路选项）。
  { id: "sms", label: "通信", icon: "💬" },
  { id: "bag", label: "背包", icon: "🎒" },
  { id: "ring", label: "纳戒", icon: "💍" },
  { id: "shop", label: "商城", icon: "🏪" },
  { id: "skill", label: "技能", icon: "✨" },
  { id: "role", label: "角色", icon: "👥" },
  { id: "event", label: "事件", icon: "⚡" },
  { id: "quest", label: "任务", icon: "📜" },
  { id: "segment", label: "路段", icon: "🛣" },
  // ★ 副本（2026-12-14 副本设计.详细.md）：储存位 / 空间副本 / 预制副本 + 设置
  { id: "dungeon", label: "副本", icon: "🚪" },
  { id: "vehicle", label: "载具", icon: "🚚" },
  // ★ NPC 面板（2026-12-12 npc面板.md）：普通/扩充/入侵种三档管理
  { id: "npc", label: "NPC", icon: "👹" },
  { id: "plot", label: "剧情", icon: "📖" },
  { id: "config", label: "设置", icon: "🤖" },
];

const activeTab = ref<TabId>("sms");
/** ★ 外部切页签（副本里「看看货架」→ 商城） */
watch(() => props.tab, (v) => {
  const t = String(v || "") as TabId;
  if (t && tabs.some((x) => x.id === t)) activeTab.value = t;
});

/** ★ 设置页内部分区（AI 托管 / 音效 / 路段生成） */
const configSection = ref<"ai" | "sound" | "convoy">("ai");

/** ★ 样例图概率（0~100，默认 40，V2 调整）：进段时按此概率直接用对应地形的样例图（插画切片），不调地形 agent */
const sampleRatePct = ref(Math.round(getSampleRate() * 100));
function onSampleRate(v: number): void {
  sampleRatePct.value = v;
  setSampleRate(v / 100);
}
/** ★ V2（2026-12-08）原型切图概率（0~100，默认 30）：样例未命中后的第二掷（agent 先原型插画后切图） */
const protoRatePct = ref(Math.round(getProtoRate() * 100));
function onProtoRate(v: number): void {
  protoRatePct.value = v;
  setProtoRate(v / 100);
}

/** 切页签：播一声轻 UI 音（音效关闭时静默） */
function onTabClick(id: TabId): void {
  if (activeTab.value === id) return;
  activeTab.value = id;
  sfx.tab();
}

/** 切设置页内部分区 */
function onConfigSection(s: "ai" | "sound" | "convoy"): void {
  if (configSection.value === s) return;
  configSection.value = s;
  sfx.tab();
}

/** ★ 通信 tab 角标：未读数（其它 tab 恒为 0） */
function badgeOf(tabId: TabId): number {
  if (tabId !== "sms") return 0;
  return Math.max(0, Number(props.smsUnread || 0));
}

/** 角标文本（>99 → 99+） */
function badgeText(n: number): string {
  return n > 99 ? "99+" : String(n);
}

/** ★ 切到通信 tab 时同步 store 的当前视图态（未读的实时已读判断依赖它）
 *  immediate —— 组件挂载时 activeTab 已是 "sms"，不 immediate 就漏了首次同步 */
watch(activeTab, (t) => {
  emit("sms-tab-change", t);
}, { immediate: true });

/** AI 配置缺省值（父组件未就绪时用默认值兜底） */
const defaultSettings: AISettings = { ...DEFAULT_AI_SETTINGS };
</script>

<template>
  <div class="sp" :class="{ 'sp--fullscreen': fullscreenOn }">
    <div class="sp-head" @pointerdown="emit('drag-start', $event)">
      <span class="sp-title">系统v3.1 · {{ player?.name || "玩家" }}</span>
      <span class="sp-gold">💰{{ gold }}</span>
      <span class="sp-map">{{ getLevelDisplayName(currentMap) }}</span>
      <!-- ★ 全屏切换：系统面板自身 80% ↔ 100% 铺满游戏视口（@pointerdown.stop 防止触发拖动） -->
      <button
        class="sp-fs"
        :title="fullscreenOn ? '退出全屏' : '全屏显示'"
        @pointerdown.stop
        @click="emit('toggle-fullscreen')"
      >{{ fullscreenOn ? "◱" : "⛶" }}</button>
      <!-- ★ 必须 @pointerdown.stop：否则 pointerdown 冒泡到 .sp-head 触发 setPointerCapture，
           浏览器把后续 pointerup 重定向到 head → 不在按钮上合成 click → 关闭按钮点了没反应。 -->
      <button class="sp-close" @pointerdown.stop @click="emit('close')" title="关闭">×</button>
    </div>

    <div class="sp-tabs">
      <button
        v-for="t in tabs"
        :key="t.id"
        class="sp-tab"
        :class="{ 'sp-tab--on': activeTab === t.id }"
        @click="onTabClick(t.id)"
      >
        <span class="sp-tab__icon">{{ t.icon }}</span>{{ t.label }}
        <span v-if="badgeOf(t.id) > 0" class="sp-tab__badge">{{ badgeText(badgeOf(t.id)) }}</span>
      </button>
    </div>

    <div class="sp-body" :class="{ 'sp-body--flush': activeTab === 'sms' }">
      <SmsPanel
        v-if="activeTab === 'sms'"
        :conversations="smsConversations || []"
        :active-id="smsActiveId || ''"
        :contacts="smsContacts || []"
        :avatar-map="smsAvatarMap || {}"
        :player-avatar="smsPlayerAvatar || ''"
        @select="(id: string) => emit('sms-select', id)"
        @start-chat="(id: string) => emit('sms-start-chat', id)"
        @send="(id: string, text: string) => emit('sms-send', id, text)"
        @create-group="(p: any) => emit('sms-create-group', p)"
        @remove="(id: string) => emit('sms-remove', id)"
        @rename="(id: string, name: string) => emit('sms-rename', id, name)"
      />
      <BagPanel
        v-if="activeTab === 'bag'"
        :items="bagItems"
        @sell="(it: any, n: number) => emit('sell', it, n)"
        @use-item="(it: any) => emit('use-item', it)"
        @sort="(a: number, b: number) => emit('sort', a, b)"
        @sort-auto="() => emit('sort-auto')"
        @move-item="(i: number, dir: number) => emit('move-item', i, dir)"
        @edit-item="(p: any) => emit('edit-item', p)"
      />
      <RingPanel
        v-else-if="activeTab === 'ring'"
        :bag-items="bagItems"
        :bag-skills="skills"
        :ring-items="ringItems"
        :ring-skills="ringSkills"
        @move="(name: string, to: string) => emit('ring-move', name, to)"
        @move-skill="(name: string, to: string) => emit('ring-skill-move', name, to)"
      />
      <ShopPanel
        v-else-if="activeTab === 'shop'"
        :goods="goods"
        :gold="gold"
        :source="goodsSource"
        @buy="(g: any, n: number) => emit('buy', g, n)"
        @refresh="() => emit('shop-refresh')"
        @shop-refresh="() => emit('shop-refresh')"
        @shop-agent="() => emit('shop-agent')"
      />
      <SkillPanel
        v-else-if="activeTab === 'skill'"
        :skills="skills"
        :current-mp="currentMp"
        :current-max-mp="currentMaxMp"
        @use-skill="(s: any, i: number) => emit('use-skill', s, i)"
        @edit-skill="(p: any) => emit('edit-skill', p)"
        @sell-skill="(s: any, idx: number) => emit('sell-skill', s, idx)"
        @move-skill="(i: number, dir: number) => emit('move-skill', i, dir)"
      />
      <RolePanel
        v-else-if="activeTab === 'role'"
        :player="player"
        :cards="npcs"
        :current-map="currentMap"
        @teleport="(c: any) => emit('teleport', c)"
        @follow="(id: string, on: boolean) => emit('follow', id, on)"
        @summon="(c: any) => emit('summon', c)"
        @ai-toggle="(id: string, on: boolean) => emit('ai-toggle', id, on)"
        @ai-chain="(id: string) => emit('ai-chain', id)"
        @open-appearance="(c: any) => emit('open-appearance', c)"
      />
      <EventPanel
        v-else-if="activeTab === 'event'"
        :map-name="currentMap"
        :events="eventDefs || []"
        :flags="eventFlags || {}"
        :event-zones="eventZones"
        :repeat-hits="eventRepeatHits"
        :player-x="playerX"
        :player-y="playerY"
        @set-flag="(k: string, v: unknown) => emit('set-flag', k, v)"
        @del-flag="(k: string) => emit('del-flag', k)"
        @fire-event="(id: string) => emit('fire-event', id)"
        @reload-events="() => emit('reload-events')"
      />
      <QuestLogPanel
        v-else-if="activeTab === 'quest'"
        :view="questView || null"
        :current-map="currentMap"
        :nav-targets="navTargets || {}"
        :event-zones="eventZones || []"
        @go="(id: string) => emit('quest-go', id)"
        @summon-board="() => emit('quest-summon-board')"
        @recover="(id: string) => emit('quest-recover', id)"
        @arrive="(id: string) => emit('quest-arrive', id)"
        @abandon="(id: string) => emit('quest-abandon', id)"
        @turnin="(id: string) => emit('quest-turnin', id)"
        @accept="(id: string) => emit('quest-accept', id)"
      />
      <SegmentPanel
        v-else-if="activeTab === 'segment'"
        :info="segmentInfo || null"
        :bg-preview="bgPreview || null"
        :meta="segmentMeta || null"
        :road-info="roadInfo || null"
        :fork-options="forkOptions || []"
        :fork-statuses="forkStatuses || []"
        :prev-seg="prevSeg || null"
        :level-name="segmentLevel || ''"
        :seg-list="segList || []"
        :seg-list-loading="segListLoading || false"
        :cache-max="cacheMax ?? 10"
        :map-mode="segmentMapMode || 'auto'"
        :bg-mode="segmentBgMode || 'auto'"
        :safe-zone="segmentSafeZone === true"
        :source-info="segmentSourceInfo || null"
        :gen-state="segmentGenState || null"
        @regen="() => emit('seg-regen')"
        @regen-map="() => emit('seg-regen-map')"
        @load-list="() => emit('seg-load-list')"
        @regen-fork="(i: number) => emit('seg-regen-fork', i)"
        @set-cache-max="(n: number) => emit('seg-cache-max', n)"
        @set-map-mode="(m: string) => emit('seg-map-mode', m)"
        @set-bg-mode="(m: string) => emit('seg-bg-mode', m)"
        @set-safe-zone="(on: boolean) => emit('seg-safe-zone', on)"
      />
      <DungeonPanel
        v-else-if="activeTab === 'dungeon'"
        :list="dungeonList || []"
        :spaces="dungeonSpaces || []"
        :presets="dungeonPresets || []"
        :places="dungeonPlaces || []"
        :loading="dungeonLoading || false"
        :slot-max="dungeonSlotMax ?? 10"
        :archive-max="dungeonArchiveMax ?? 100"
        :gen-mode="dungeonGenMode || 'auto'"
        :count-mode="dungeonCountMode || 'auto'"
        :in-dungeon="dungeonIn || false"
        :dungeon-title="dungeonTitle || ''"
        :invite-candidates="dungeonInviteCandidates || []"
        :invite-panel-key="dungeonInvitePanelKey || ''"
        @load-list="() => emit('dungeon-load-list')"
        @enter="(id: string) => emit('dungeon-enter', id)"
        @enter-space="(vehicleId: string, cabin: string) => emit('dungeon-enter-space', vehicleId, cabin)"
        @open-gen="() => emit('dungeon-open-gen')"
        @exit="() => emit('dungeon-exit')"
        @lock="(k: string, v: boolean) => emit('dungeon-lock', k, v)"
        @delete="(k: string) => emit('dungeon-delete', k)"
        @edit="(e: any) => emit('dungeon-edit', e)"
        @enter-key="(k: string) => emit('dungeon-enter-key', k)"
        @invite-space="(sp: any) => emit('dungeon-invite-space', sp)"
        @invite-space-role="(rid: string) => emit('dungeon-invite-space-role', rid)"
        @regen="(e: any) => emit('dungeon-regen', e)"
        @set-slot-max="(n: number) => emit('dungeon-slot-max', n)"
        @set-archive-max="(n: number) => emit('dungeon-archive-max', n)"
        @set-gen-mode="(m: string) => emit('dungeon-gen-mode', m)"
        @set-count-mode="(m: string) => emit('dungeon-count-mode', m)"
      />
      <VehiclePanel
        v-else-if="activeTab === 'vehicle'"
        :vehicles="vehVehicles || []"
        :blueprints="vehBlueprints || []"
        :bp-pool="vehBpPool || []"
        :bp-pool-status="vehBpPoolStatus || ''"
        :bp-pool-error="vehBpPoolError || ''"
        :squad="vehSquad || null"
        :members="vehMembers || []"
        :user-items="vehUserItems || []"
        :gold="vehGold ?? 0"
        :user-level="vehUserLevel ?? 1"
        :ride="vehRide || null"
        :item-meta="vehItemMeta || {}"
        :bp-img-busy-id="vehBpImgBusyId || ''"
        :gallery="vehGallery || []"
        :sprite-busy-action="vehSpriteBusyAction || ''"
        :sprite-gen="vehSpriteGen || null"
        @summon="(id: string) => emit('veh-summon', id)"
        @enter-space="(id: string, cabin: string) => emit('veh-enter-space', id, cabin)"
        @desummon="(id: string) => emit('veh-desummon', id)"
        @sell="(id: string) => emit('veh-sell', id)"
        @gift="(id: string) => emit('veh-gift', id)"
        @do-upgrade="(id: string) => emit('veh-upgrade', id)"
        @reroll="(id: string) => emit('veh-reroll', id)"
        @reforge="(id: string, p: string, refs: string[]) => emit('veh-reforge', id, p, refs)"
        @reforge-bind-preset="(id: string, p: string) => emit('veh-reforge-bind-preset', id, p)"
        @reforge-bind-gallery="(id: string, sid: string, img: string, meta?: any) => emit('veh-reforge-bind-gallery', id, sid, img, meta)"
        @reforge-upload-bind="(id: string, u: string) => emit('veh-reforge-upload-bind', id, u)"
        @reforge-generate="(id: string, p: string, refs: string[], mm?: string) => emit('veh-reforge-generate', id, p, refs, mm)"
        @reforge-generate-program="(id: string, p: string) => emit('veh-reforge-generate-program', id, p)"
        @reforge-delete="(sid: string) => emit('veh-reforge-delete', sid)"
        @reforge-clear="emit('veh-reforge-clear')"
        @reforge-flip="(sid: string, u: string) => emit('veh-reforge-flip', sid, u)"
        @store-item="(id: string, k: string) => emit('veh-store-item', id, k)"
        @take-item="(id: string, k: string) => emit('veh-take-item', id, k)"
        @set-driver="(id: string, u: string | null) => emit('veh-set-driver', id, u)"
        @set-passengers="(id: string, u: string[]) => emit('veh-set-passengers', id, u)"
        @craft="(pid: string) => emit('veh-craft', pid)"
        @buy-blueprint="(n: string, d: string) => emit('veh-buy-blueprint', n, d)"
        @craft-blueprint="(bid: string) => emit('veh-craft-blueprint', bid)"
        @gen-pool="() => emit('veh-gen-pool')"
        @craft-pool="(bid: string) => emit('veh-craft-pool', bid)"
        @sell-blueprint="(bid: string) => emit('veh-sell-blueprint', bid)"
        @regen-blueprint="(bid: string) => emit('veh-regen-blueprint', bid)"
        @bp-gen-image="(bid: string) => emit('veh-bp-gen-image', bid)"
        @edit-blueprint="(bid: string, n: string, d: string) => emit('veh-edit-blueprint', bid, n, d)"
        @set-leader="(u: string | null) => emit('veh-set-leader', u)"
        @kick="(u: string) => emit('veh-kick', u)"
        @member-op="(u: string, op: string, vid: string) => emit('veh-member-op', u, op, vid)"
        @edit-item="(n: string, p: any) => emit('veh-edit-item', n, p)"
      />
      <NpcPanel
        v-else-if="activeTab === 'npc'"
        :seg-key="npcSegKey || ''"
        :pay-gold="npcPayGold"
        :after-save="npcAfterSave"
        :summon="npcSummon"
        :sprite-gallery="npcSpriteGallery"
        @gen-sprite="(e) => emit('npc-gen-sprite', e)"
        @del="(id) => emit('npc-del', id)"
      />
      <PlotPanel
        v-else-if="activeTab === 'plot'"
        :log="plotLog || []"
        :plot-line="plotLine || ''"
        :current-seg="plotCurrentSeg || ''"
        :members="plotMembers || []"
        :barrage-log="barrageLog || []"
        @send="(t: string) => emit('plot-send', t)"
        @open-box="() => emit('plot-open-box')"
      />
      <!-- ★ 设置页内部分两区：AI 托管 / 音效（音效默认关闭，需用户手动打开） -->
      <div v-else-if="activeTab === 'config'" class="sp-config">
        <div class="sp-config__tabs">
          <button
            class="sp-config__tab"
            :class="{ 'sp-config__tab--on': configSection === 'ai' }"
            @click="onConfigSection('ai')"          >🤖 AI 托管</button>
          <button
            class="sp-config__tab"
            :class="{ 'sp-config__tab--on': configSection === 'sound' }"
            @click="onConfigSection('sound')"
          >🔊 音效</button>
          <button
            class="sp-config__tab"
            :class="{ 'sp-config__tab--on': configSection === 'convoy' }"
            @click="onConfigSection('convoy')"
          >🛣 路段生成</button>
        </div>
        <AIPanel
          v-if="configSection === 'ai'"
          :settings="aiSettings || defaultSettings"
          :managed-count="aiManagedCount || 0"
          @save="(s: AISettings) => emit('ai-settings-save', s)"
          @reset="() => emit('ai-settings-reset')"
        />
        <SoundPanel v-else-if="configSection === 'sound'" />
        <!-- ★ 路段生成：样例图概率（插画切片样例替代 convoy-doomsday-terrain 现场生成） -->
        <div v-else class="sp-convoy">
          <div class="sp-convoy__row">
            <span class="sp-convoy__label">样例图概率</span>
            <input
              type="range" min="0" max="100" step="5"
              :value="sampleRatePct"
              @input="onSampleRate(Number(($event.target as HTMLInputElement).value))"
            >
            <span class="sp-convoy__val">{{ sampleRatePct }}%</span>
          </div>
          <div class="sp-convoy__row">
            <span class="sp-convoy__label">原型切图概率</span>
            <input
              type="range" min="0" max="100" step="5"
              :value="protoRatePct"
              @input="onProtoRate(Number(($event.target as HTMLInputElement).value))"
            >
            <span class="sp-convoy__val">{{ protoRatePct }}%</span>
          </div>
          <p class="sp-convoy__hint">
            进新路段三档掷骰：①按「样例图概率」直接用对应地形的样例图（插画切片，秒出零模型）；
            ②未命中再按「原型切图概率」（剩余空间折算）走 AI 原型插画→切片成专属图集（约 30~150 秒）；
            ③都未命中调 convoy-doomsday-terrain 设计单现场生成（约 30~120 秒）。默认 40/30/30。
            任一路径失败自动静默回落下一档，玩法零阻断。
          </p>
          <!-- ★ 出生点安全区开关（2026-12-22 用户指定放设置-路段生成页）：默认不打勾（无安全区）。
               勾选后本段出生点周围 SEG_SPAWN_SAFE_R_M 米内野怪不追击/不攻击（圈内怪被推出、刷怪点被推离），
               与「路段」页签的同名开关同一状态源（convoy_settings.segSafeZone），切哪个都当拍生效。 -->
          <div class="sp-convoy__row">
            <span class="sp-convoy__label">安全区</span>
            <label class="sp-convoy__safe" title="开启后路段出生点周围为安全区：野怪不追击/不攻击圈内玩家（默认关闭）">
              <input
                type="checkbox"
                :checked="segmentSafeZone === true"
                @change="emit('seg-safe-zone', ($event.target as HTMLInputElement).checked)"
              />
              <span>出生点安全区{{ segmentSafeZone === true ? "（已开启）" : "（默认关）" }}</span>
            </label>
          </div>
        </div>
      </div>
    </div>

    <div class="sp-foot">{{ notice || "拖动标题栏可移动面板；背包内可拖拽排序" }}</div>
  </div>
</template>

<style scoped>
.sp { display: flex; flex-direction: column; height: 100%; color: #e8eef5; font-size: 13px; }
/* ★ 全屏态（2026-11-04）：外层 .sys-panel--fullscreen 负责铺满视口，这里只取消
   标题栏拖拽手型（全屏时没有可拖动空间）。 */
.sp.sp--fullscreen .sp-head { cursor: default; }
.sp-head { position: relative; display: flex; align-items: center; gap: 8px; padding: 8px 44px 8px 10px; background: rgba(255, 255, 255, 0.06); cursor: move; user-select: none; }
.sp-title { font-weight: 700; }
.sp-gold { margin-left: auto; color: var(--cd-gold-hi); }
.sp-map { color: #9fd0ff; }
.sp-close { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.25); border-radius: 4px; color: #cfd8e3; font-size: 15px; width: 26px; height: 26px; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; z-index: 10; }
.sp-tabs { display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 8px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
/* ★ 全屏切换按钮：紧贴关闭按钮左侧 */
.sp-fs {
  position: absolute; right: 40px; top: 50%; transform: translateY(-50%);
  background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.25); border-radius: 4px;
  color: #cfd8e3; font-size: 14px; width: 26px; height: 26px;
  display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; z-index: 10;
}
.sp-fs:hover { background: rgba(255,255,255,0.18); }
/* ★ position: relative —— 未读角标要绝对定位在 tab 右上角 */
.sp-tab { position: relative; flex: 1 1 30%; padding: 6px 4px; border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.04); color: #cfd8e3; cursor: pointer; font-size: 12px; }
.sp-tab--on { background: #2f6fd0; border-color: #5a9bff; color: #fff; }
.sp-tab__icon { margin-right: 3px; }
/* ★ 未读角标 —— 红色只留在这里 */
.sp-tab__badge {
  position: absolute;
  top: -5px;
  right: -3px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: #e04a4a;
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
  pointer-events: none;
}
.sp-body { flex: 1 1 auto; overflow: auto; padding: 8px; }
/* ★ 设置页内部分区（AI 托管 / 音效）的二级标签 */
.sp-config { display: flex; flex-direction: column; gap: 10px; }
.sp-config__tabs { display: flex; gap: 6px; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 6px; }
.sp-config__tab { padding: 4px 12px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05); color: #cfd8e3; cursor: pointer; font-size: 12px; }
.sp-config__tab--on { background: #2f6fd0; border-color: #5a9bff; color: #fff; }
.sp-convoy { padding: 10px 2px; display: flex; flex-direction: column; gap: 8px; }
.sp-convoy__row { display: flex; align-items: center; gap: 10px; }
.sp-convoy__label { font-size: 12px; color: #cfd8e3; flex-shrink: 0; }
.sp-convoy__row input[type="range"] { flex: 1; accent-color: #5a9bff; }
.sp-convoy__val { font-size: 12px; color: #5a9bff; width: 42px; text-align: right; flex-shrink: 0; }
.sp-convoy__hint { font-size: 11px; color: #8b95a5; line-height: 1.7; margin: 0; }
/* ★ 安全区开关行（设置-路段生成页，2026-12-22）：与「路段」页签 .segp__safe 同款观感 */
.sp-convoy__safe { display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 12px; color: #cfd8e3; }
.sp-convoy__safe input[type="checkbox"] { accent-color: #5a9bff; cursor: pointer; }
/* ★ 通信 tab：短信面板自己管滚动 → 关掉外层滚动，避免双滚动条 */
.sp-body--flush { overflow: hidden; padding: 6px; }
.sp-foot { padding: 6px 10px; border-top: 1px solid rgba(255, 255, 255, 0.08); color: #93a2b3; font-size: 11px; min-height: 24px; }
</style>
