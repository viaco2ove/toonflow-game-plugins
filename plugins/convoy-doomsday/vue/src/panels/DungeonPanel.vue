<script setup lang="ts">
/**
 * DungeonPanel.vue —— 系统面板-副本页（2026-12-14 副本设计.详细.md M1b）
 * ============================================================
 * 三块内容（口径见设计文档 §3.3 / §3.7 / §4.3）：
 *   ① 副本储存位（$0..$9）：末尾增加、满时淘汰最久未访问的；锁定的不淘汰
 *   ② 空间副本区（不占名额、内容存数据库）
 *   ③ 预制副本清单（地图集 maps/dungeon/index.json）：还没生成档的，点「进入」首次进入才生成
 * 另外：储存位数量 / 存档总量上限 / 生成模式 / 感应圈数量模式 的设置。
 */
import { computed, onMounted, ref, watch } from "vue";

const props = defineProps<{
  /** 索引条目（生成型 + 空间副本） */
  list?: any[];
  /** 空间副本映射条目 */
  spaces?: any[];
  /** 地图集预制副本清单 */
  presets?: any[];
  /** ★ 已发现的地点（缺口③）：世界场所（place:true）没发现的不显示 */
  places?: string[];
  /** 列表加载中 */
  loading?: boolean;
  /** 名额位上限（1~30，默认 10） */
  slotMax?: number;
  /** 存档总量上限（10~500，默认 100） */
  archiveMax?: number;
  /** 生成模式 */
  genMode?: string;
  /** 感应圈数量模式 */
  countMode?: string;
  /** 当前是否在副本里（宿主 state.dungeonContext） */
  inDungeon?: boolean;
  /** 当前所在副本名 */
  dungeonTitle?: string;
  /** ★ 当前所在副本是否是**空间副本**（2026-12-17：空间副本才可邀请角色进来） */
  dungeonIsSpace?: boolean;
  /** ★ 可邀请的角色候选（2026-12-18：系统-副本面板里的固定邀请按钮用） */
  inviteCandidates?: Array<{ id: string; name: string }>;
  /** ★ 正在展开邀请列表的副本 key（空 = 没展开） */
  invitePanelKey?: string;
}>();

const emit = defineEmits<{
  (e: "load-list"): void;
  (e: "enter", presetId: string): void;
  /** ★ 进入已落档副本（生成型没有 presetId，2026-12-16） */
  (e: "enter-key", key: string): void;
  /** ★ 重新生成（失败占位条目：按 genParams 重跑） */
  (e: "regen", entry: any): void;
  /** ★ 进入载具舱室（空间副本：vehicleId + 舱室 kind） */
  (e: "enter-space", vehicleId: string, cabin: string): void;
  /** ★ 修改副本信息（复用生成弹窗；只改 title/desc/props/events/weather/time，不改地图） */
  (e: "edit", entry: any): void;
  /** ★ 新鲜菜：打开「生成新副本」弹窗（选类型/子类型/生成方式/信息） */
  (e: "open-gen"): void;
  /** ★ 邀请角色进入当前空间副本（2026-12-17） */
  (e: "invite"): void;
  /** ★ 邀请角色进入**指定**空间副本（2026-12-18：系统-副本面板里的固定按钮） */
  (e: "invite-space", sp: any): void;
  /** ★ 邀请某个角色进指定空间副本 */
  (e: "invite-space-role", roleId: string): void;
  (e: "exit"): void;
  (e: "lock", key: string, locked: boolean): void;
  (e: "delete", key: string): void;
  (e: "set-slot-max", n: number): void;
  (e: "set-archive-max", n: number): void;
  (e: "set-gen-mode", m: string): void;
  (e: "set-count-mode", m: string): void;
}>();

const GEN_MODE_OPTS = [
  { id: "auto", label: "概率（默认）" },
  { id: "agent", label: "AI 现场生成" },
  { id: "preset", label: "只用预制副本" },
  { id: "sample", label: "样例图" },
  { id: "fallback", label: "兜底（零 LLM）" },
];
const COUNT_MODE_OPTS = [
  { id: "auto", label: "自动（0~3 个）" },
  { id: "fixed", label: "固定数量" },
];

/** 生成型副本（占名额的那些） */
const slots = computed<any[]>(() => (props.list || []).filter((e) => e?.kind !== "space"));
/** 空间副本（不占名额，但内容存数据库） */
const spaceList = computed<any[]>(() => (props.list || []).filter((e) => e?.kind === "space"));

/**
 * 空间副本条目的进入方式：
 *   · 世界场所（预制副本落档，带 presetId）→ 走预制副本链（enter）
 *   · 载具舱室（convoy_spaces 有映射）→ 进那辆车的舱室（enter-space）
 */
function spaceEntryOf(sp: any):
  | { type: "cabin"; vehicleId: string; cabin: string }
  | { type: "preset"; presetId: string }
  | null {
  if (sp?.presetId) return { type: "preset", presetId: String(sp.presetId) };
  const spMap = (props.spaces || []).find((x: any) => String(x?.levelName) === String(sp?.key));
  if (spMap) return { type: "cabin", vehicleId: String(spMap.vehicleId || ""), cabin: String(spMap.kind || "") };
  return null;
}
function onEnterSpace(sp: any): void {
  const e = spaceEntryOf(sp);
  // ★ 2026-12-17：空间副本**不需要绑定载具也能进**——
  //   AI 生成的空间副本（乘客仓等）本来就没有载具映射 → 之前只能报「没有可用入口」。
  //   现在无映射时走「生成型通用进入」（读档→注册关卡→进图），有映射仍优先进那辆车的舱室。
  if (!e) {
    if (sp?.presetId) { emit("enter", String(sp.presetId)); return; }
    if (sp?.key) { emit("enter-key", String(sp.key)); return; }
    return;
  }
  if (e.type === "cabin") emit("enter-space", e.vehicleId, e.cabin);
  else emit("enter", e.presetId);
}
/** 还没生成档的预制副本（生成过的在储存位里，不重复列） */
const pendingPresets = computed<any[]>(() => {
  const used = new Set((props.list || []).map((e) => String(e?.presetId || "")));
  const found = new Set((props.places || []).map((x) => String(x)));
  return (props.presets || []).filter((p) => {
    if (used.has(String(p?.id || ""))) return false;
    // ★ 地点类（place:true）必须**已发现**才出现（缺口③）
    if (p?.place === true && !found.has(String(p?.id || ""))) return false;
    return true;
  });
});
/** 未发现的地点数（面板提示「还有 N 个地方没找到」） */
const unknownPlaceCount = computed(() => {
  const used = new Set((props.list || []).map((e) => String(e?.presetId || "")));
  const found = new Set((props.places || []).map((x) => String(x)));
  return (props.presets || []).filter((p) => p?.place === true && !used.has(String(p?.id || "")) && !found.has(String(p?.id || ""))).length;
});

const slotEdit = ref(String(props.slotMax ?? 10));
const archiveEdit = ref(String(props.archiveMax ?? 100));
watch(() => props.slotMax, (v) => { slotEdit.value = String(v ?? 10); });
watch(() => props.archiveMax, (v) => { archiveEdit.value = String(v ?? 100); });

/** 打开「副本」页签即拉一次列表（面板是 v-else-if 挂载 → 每次切到本页签都会重新挂载） */
onMounted(() => { emit("load-list"); });

function stepSlot(d: number): void {
  const n = Math.min(30, Math.max(1, (Number(slotEdit.value) || 10) + d));
  slotEdit.value = String(n);
  emit("set-slot-max", n);
}
function onSlotInput(e: Event): void {
  const n = Math.min(30, Math.max(1, Math.round(Number((e.target as HTMLInputElement).value) || 10)));
  slotEdit.value = String(n);
  emit("set-slot-max", n);
}
function stepArchive(d: number): void {
  const n = Math.min(500, Math.max(10, (Number(archiveEdit.value) || 100) + d));
  archiveEdit.value = String(n);
  emit("set-archive-max", n);
}
function onArchiveInput(e: Event): void {
  const n = Math.min(500, Math.max(10, Math.round(Number((e.target as HTMLInputElement).value) || 100)));
  archiveEdit.value = String(n);
  emit("set-archive-max", n);
}

const sourceText = (s: string): string => ({
  preset: "预制", sample: "样例", agent: "AI 生成", mixed: "混合", fallback: "兜底",
}[String(s || "")] || String(s || "—"));

const subtypeText = (t: string): string => ({
  quest: "任务副本", pure_story: "纯剧情", weird: "诡异",
  cockpit: "驾驶舱", cargo: "存储仓", passenger: "乘客仓", activity: "活动仓",
  camp: "营地", base: "基地", personal: "个人异空间", villa: "别墅",
  community: "小区", shop: "商店", restaurant: "餐馆", cafe: "咖啡店",
}[String(t || "")] || String(t || "—"));

function timeText(ts: number): string {
  const n = Number(ts || 0);
  if (!n) return "—";
  const d = new Date(n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
</script>

<template>
  <div class="dgp">
    <!-- ★ 当前所在副本：有则优先给「离开副本」 -->
    <div v-if="inDungeon" class="dgp__card dgp__card--cur">
      <div class="dgp__row">
        <span class="dgp__k">当前副本</span>
        <span class="dgp__v">{{ dungeonTitle || "副本中" }}</span>
      </div>
      <button class="dgp__btn dgp__btn--main" @click="emit('exit')">离开副本（回到原路段原坐标）</button>
      <!-- ★ 空间副本才可邀请角色进来（2026-12-17）：HUD 的邀请控件被小地图挡住 → 这里也放一个 -->
      <button
        v-if="dungeonIsSpace"
        class="dgp__btn"
        title="邀请角色进入这个空间副本（AI 应答，对方可以拒绝）"
        @click="emit('invite')"
      >👥 邀请角色进入副本</button>
    </div>

    <!-- ① 副本储存位 -->
    <div class="dgp__card">
      <div class="dgp__k">副本储存位（最多 {{ slotEdit }} 个）</div>
      <div class="dgp__hint">末尾增加＝新副本进来；满时淘汰**最久未访问**的（锁定的不淘汰）。空间副本不占名额，但内容照样存数据库。</div>
      <div v-if="loading && !slots.length" class="dgp__hint">读取中…</div>
      <div v-else-if="!slots.length" class="dgp__hint">暂无副本（在路段里走进副本感应圈，或从下面的预制副本进入）</div>
      <template v-else>
        <div v-for="(e, i) in slots" :key="e.key" class="dgp__row-item">
          <span class="dgp__slot">${{ i }}<span class="dgp__slot__no">#{{ e.dungeonDataNo ?? "—" }}</span></span>
          <span class="dgp__name">{{ e.title || e.key }}</span>
          <span class="dgp__tag">{{ subtypeText(e.subtype) }}｜{{ sourceText(e.source) }}</span>
          <span class="dgp__tag dgp__tag--dim">进过 {{ e.visitedCount ?? 0 }} 次｜{{ timeText(e.lastVisitAt) }}</span>
          <!-- ★ 生成状态（2026-12-16）：生成中 ⏳ / 失败 ✗ 带原因 + 重新生成 -->
          <span v-if="e.genState === 'generating'" class="dgp__tag dgp__tag--gen">
            ⏳ 生成中…{{ e.genProgress ? `（${e.genProgress}）` : "" }}
          </span>
          <span v-else-if="e.genState === 'failed'" class="dgp__tag dgp__tag--fail">✗ 失败{{ e.genError ? `（${e.genError}）` : "" }}</span>
          <span class="dgp__ops">
            <!-- ★ 只有「生成中」隐藏操作；「失败」条目仍可【进入】（进入失败≠不能进，
                     修好后进入成功会自动清掉失败标记） -->
            <template v-if="e.genState !== 'generating'">
              <button v-if="e.presetId" class="dgp__btn" @click="emit('enter', e.presetId)">进入</button>
              <button v-else class="dgp__btn" @click="emit('enter-key', e.key)">进入</button>
              <button class="dgp__btn" @click="emit('edit', e)">修改</button>
            </template>
            <!-- ★ 重新生成：失败条目 + 生成型条目（有 genParams 可重跑）都给 -->
            <button
              v-if="e.genState === 'failed' || (!e.presetId && e.genParams)"
              class="dgp__btn"
              :class="{ 'dgp__btn--main': e.genState === 'failed' }"
              @click="emit('regen', e)"
            >重新生成</button>
            <button v-if="e.genState !== 'generating'" class="dgp__btn" @click="emit('lock', e.key, !e.locked)">{{ e.locked ? "解锁" : "锁定" }}</button>
            <button class="dgp__btn dgp__btn--danger" @click="emit('delete', e.key)">{{ e.genState ? "取消" : "删除" }}</button>
          </span>
        </div>
      </template>
    </div>

    <!-- ② 空间副本 -->
    <div class="dgp__card">
      <div class="dgp__row">
        <span class="dgp__k" style="margin-bottom: 0">空间副本</span>
        <span class="dgp__hint" style="margin: 0 0 0 auto">不占储存位名额，但内容存数据库；删除有二次确认。</span>
      </div>
      <div class="dgp__hint">载具内部空间 / 营地 / 基地 / 异空间等常驻场所：不占储存位名额，但内容存数据库。</div>
      <div v-if="!spaceList.length && !(spaces || []).length" class="dgp__hint">暂无空间副本（在载具面板点「🚪 内部空间」即可创建）</div>
      <div v-for="sp in spaceList" :key="sp.key" class="dgp__row-item">
        <span class="dgp__slot">空间</span>
        <span class="dgp__name">{{ sp.title || sp.key }}</span>
        <span class="dgp__tag">{{ subtypeText(sp.subtype) }}</span>
        <span class="dgp__ops">
          <button class="dgp__btn" @click="onEnterSpace(sp)">进入</button>
          <!-- ★ 2026-12-18：空间副本的**固定**邀请按钮（用户实测：系统-副本面板里没有） -->
          <button
            class="dgp__btn dgp__btn--invite"
            :class="{ 'dgp__btn--on': String(props.invitePanelKey || '') === String(sp.key) }"
            title="邀请角色进入这个空间副本（AI 应答，对方可以拒绝）"
            @click="emit('invite-space', sp)"
          >👥 邀请角色</button>
          <button class="dgp__btn" @click="emit('edit', sp)">修改</button>
          <button class="dgp__btn dgp__btn--danger" @click="emit('delete', sp.key)">删除</button>
        </span>
        <!-- 候选角色列表（就地展开，不依赖 HUD 浮层） -->
        <div v-if="String(props.invitePanelKey || '') === String(sp.key)" class="dgp__invite-list">
          <span v-if="!(props.inviteCandidates || []).length" class="dgp__hint">没有可邀请的角色了</span>
          <button
            v-for="c in (props.inviteCandidates || [])"
            :key="c.id"
            class="dgp__btn"
            @click="emit('invite-space-role', c.id)"
          >邀请 {{ c.name }}</button>
        </div>
      </div>
    </div>

    <!-- ③ 预制副本（地图集清单） -->
    <div class="dgp__card">
      <div class="dgp__row">
        <span class="dgp__k" style="margin-bottom: 0">预制副本（地图集）</span>
        <button class="dgp__btn dgp__btn--main" style="margin-left: auto" @click="emit('open-gen')">生成新副本</button>
      </div>
      <div class="dgp__hint">来自地图集 <code>maps/dungeon/index.json</code>。点「进入」时才生成并存档（第一次进入才落库）。</div>
      <div v-if="!pendingPresets.length" class="dgp__hint">没有待进入的预制副本<template v-if="unknownPlaceCount">（还有 {{ unknownPlaceCount }} 个地方没找到）</template></div>
      <div v-for="p in pendingPresets" :key="p.id" class="dgp__row-item">
        <span class="dgp__slot">预制</span>
        <span class="dgp__name">{{ p.title || p.id }}</span>
        <span class="dgp__tag">{{ subtypeText(p.type) }}</span>
        <span class="dgp__tag dgp__tag--dim">{{ p.desc || "" }}</span>
        <span class="dgp__ops"><button class="dgp__btn" @click="emit('enter', p.id)">进入</button></span>
      </div>
    </div>

    <!-- 设置 -->
    <div class="dgp__card">
      <div class="dgp__k">副本设置</div>
      <div class="dgp__row">
        <span class="dgp__k2">储存位数量</span>
        <span class="dgp__stepper">
          <button class="dgp__btn" @click="stepSlot(-1)">−</button>
          <input class="dgp__num" type="number" min="1" max="30" :value="slotEdit" @change="onSlotInput" />
          <button class="dgp__btn" @click="stepSlot(1)">＋</button>
          <span class="dgp__dim">个（1~30，默认 10）</span>
        </span>
      </div>
      <div class="dgp__row">
        <span class="dgp__k2">存档总量上限</span>
        <span class="dgp__stepper">
          <button class="dgp__btn" @click="stepArchive(-1)">−</button>
          <input class="dgp__num" type="number" min="10" max="500" :value="archiveEdit" @change="onArchiveInput" />
          <button class="dgp__btn" @click="stepArchive(1)">＋</button>
          <span class="dgp__dim">份（10~500，默认 100，含空间副本）</span>
        </span>
      </div>
      <div class="dgp__row">
        <span class="dgp__k2">生成模式</span>
        <span class="dgp__modes">
          <button
            v-for="o in GEN_MODE_OPTS" :key="o.id"
            class="dgp__btn" :class="{ 'dgp__btn--on': genMode === o.id }"
            @click="emit('set-gen-mode', o.id)"
          >{{ o.label }}</button>
        </span>
      </div>
      <div class="dgp__row">
        <span class="dgp__k2">路段感应圈数量</span>
        <span class="dgp__modes">
          <button
            v-for="o in COUNT_MODE_OPTS" :key="o.id"
            class="dgp__btn" :class="{ 'dgp__btn--on': countMode === o.id }"
            @click="emit('set-count-mode', o.id)"
          >{{ o.label }}</button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dgp { display: flex; flex-direction: column; gap: 10px; }
.dgp__card { background: rgba(20, 22, 28, 0.72); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; padding: 10px 12px; }
.dgp__card--cur { border-color: rgba(126, 208, 126, 0.45); }
.dgp__k { font-size: 13px; color: var(--cd-gold-hi); margin-bottom: 6px; font-weight: 600; }
.dgp__k2 { font-size: 12px; color: #9fb4c8; display: inline-block; min-width: 96px; }
.dgp__hint { font-size: 11px; color: #7d8b99; line-height: 1.6; margin-bottom: 6px; }
.dgp__dim { font-size: 11px; color: #7d8b99; margin-left: 6px; }
.dgp__row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.dgp__v { font-size: 12px; color: #dfe8f0; }
.dgp__row-item { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px dashed rgba(255, 255, 255, 0.06); flex-wrap: wrap; }
.dgp__slot { font-size: 12px; color: var(--cd-gold-hi); min-width: 46px; }
.dgp__slot__no { font-size: 10px; color: #7d8b99; margin-left: 4px; }
.dgp__name { font-size: 12px; color: #dfe8f0; min-width: 110px; }
.dgp__tag { font-size: 11px; color: #9fb4c8; }
.dgp__tag--dim { color: #6f7d8b; }
.dgp__tag--gen { color: var(--cd-gold-hi); }
.dgp__tag--fail { color: #ff9a8a; }
.dgp__ops { margin-left: auto; display: flex; gap: 4px; }
.dgp__btn { font-size: 11px; padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.16); background: rgba(255, 255, 255, 0.06); color: #dfe8f0; cursor: pointer; }
.dgp__btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
.dgp__btn:disabled { opacity: 0.45; cursor: not-allowed; }
.dgp__btn--on { background: rgba(184,146,95,0.16); border-color: rgba(184,146,95,0.35); color: var(--cd-gold-hi); }
.dgp__btn--main { background: rgba(126, 208, 126, 0.2); border-color: rgba(126, 208, 126, 0.45); color: #c8f0c8; }
.dgp__btn--danger:hover:not(:disabled) { background: rgba(255, 120, 100, 0.24); border-color: rgba(255, 120, 100, 0.5); }
.dgp__num { width: 52px; font-size: 12px; padding: 2px 4px; background: rgba(0, 0, 0, 0.35); color: #dfe8f0; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px; }
.dgp__stepper { display: inline-flex; align-items: center; gap: 4px; }
.dgp__modes { display: inline-flex; gap: 4px; flex-wrap: wrap; }

/* ★ 2026-12-18：空间副本的固定邀请按钮 + 就地展开的候选列表 */
.dgp__btn--invite { border-color: rgba(159, 196, 255, 0.5); color: #cfe3ff; }
.dgp__btn--on { background: rgba(90, 155, 255, 0.3); }
.dgp__invite-list {
  display: flex; flex-wrap: wrap; gap: 6px;
  padding: 6px 8px; margin: 4px 0 2px;
  background: rgba(20, 24, 34, 0.72);
  border: 1px solid rgba(159, 196, 255, 0.28);
  border-radius: 6px;
}
</style>
