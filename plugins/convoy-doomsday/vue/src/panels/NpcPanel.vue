<script setup lang="ts">
/**
 * ★ NPC 面板（2026-12-12 npc面板.md）
 *   系统设置 → npc → 三个子标签页：普通 / 扩充 / 入侵种。
 *   每档：①「增加 npc（花费 5 金币）」表单（形象/名称/等级/描述/近程远程/技能/武器/实体类型）
 *        ②「已生成」列表（形象/名称/等级/实体类型 +【修改】5 金币）
 *   差异：普通用预制形象；扩充可 AI 生成（会话维度）；入侵种形象由 AI 生成（属路段）。
 */
import { computed, ref, watch } from "vue";
import {
  NPC_COST, addNpc, loadNpcPresets, npcLib, npcRev, removeNpc, requestNpcSprite, updateNpc,
  type NpcEntry, type NpcKind, type NpcRange, type NpcTier,
} from "../convoy/npcStore";

const props = defineProps<{
  /** 当前路段 key（入侵种归属路段用） */
  segKey?: string;
  /** ★ 扣金币（App 注入；返回 true=支付成功）。★ 不能用 emit 传返回值——Vue 的
   *   emit() 不返回监听器结果，`await emit('pay')` 永远是 undefined → 面板会静默放弃。 */
  payGold?: (cost: number) => Promise<boolean>;
  /** ★ 保存成功后回调（App 注入：入侵种立即落地当前段）。同扣费原因用 prop 不用 emit。 */
  afterSave?: (entry: NpcEntry) => void;
  /** ★ 召唤到地图（App 注入：入侵种实体拉到玩家身边，设计原文「生成到地图」） */
  summon?: (entry: NpcEntry) => void;
}>();

const emit = defineEmits<{
  (e: "gen-sprite", entry: NpcEntry): void;
  (e: "del", id: string): void;
}>();

const tier = ref<NpcTier>("common");
const presets = ref<Array<{ id: string; name: string; kind: NpcTier; sprite: string }>>([]);

void loadNpcPresets().then((p) => { presets.value = p; });

/** 当前档的已生成列表 */
const rows = computed(() => npcLib[tier.value]);

const TIER_TEXT: Record<NpcTier, string> = { common: "普通", ex: "扩充", fresh: "入侵种" };
const KIND_TEXT: Record<NpcKind, string> = { mob: "野怪", neutral: "中立npc", boss: "boss" };
const RANGE_TEXT: Record<NpcRange, string> = { melee: "近程", ranged: "远程" };

/* ---------- 增加表单 ---------- */
const showAdd = ref(false);
const editing = ref<NpcEntry | null>(null);
const form = ref({
  sprite: "",
  name: "",
  lv: 1,
  desc: "",
  range: "melee" as NpcRange,
  skills: "",
  weapon: "",
  kind: "mob" as NpcKind,
});

function resetForm(): void {
  editing.value = null;
  form.value = { sprite: "", name: "", lv: 1, desc: "", range: "melee", skills: "", weapon: "", kind: "mob" };
}

/** 当前档可选的预制形象（普通=common 池 / 扩充、入侵种=ex 池（monsters+boss）/ 入侵种不选则 AI 生成） */
const presetOptions = computed(() => {
  const poolKind: NpcTier = tier.value === "common" ? "common" : "ex";
  return presets.value.filter((p) => p.kind === poolKind);
});

/** ★ 2026-12-12 修「选了形象=白选」：模板传的是 option 的 value（sprite 路径），
 *   旧实现按 x.id 匹配 → find 永远 miss 静默早退 → form.sprite 恒空 → 恒走 AI 生成。
 *   现按 sprite 路径匹配（与 select 的 option :value 同口径）。 */
function pickPreset(sprite: string): void {
  const p = presets.value.find((x) => x.sprite === sprite);
  if (!p) return;
  form.value.sprite = p.sprite;
  if (!form.value.name) form.value.name = p.name;
}

function openAdd(): void {
  resetForm();
  showAdd.value = true;
}
function openEdit(r: NpcEntry): void {
  editing.value = r;
  form.value = {
    sprite: r.sprite || "",
    name: r.name,
    lv: r.lv,
    desc: r.desc,
    range: r.range,
    skills: (r.skills || []).join("、"),
    weapon: r.weapon,
    kind: r.kind,
  };
  showAdd.value = true;
}
function closeForm(): void {
  showAdd.value = false;
  resetForm();
}

/** 保存（新增或修改）——扣 5 金币；入侵种形象走 AI 生成 */
async function submit(): Promise<void> {
  const f = form.value;
  if (!String(f.name || "").trim()) { alert("请填写名称"); return; }
  const cost = editing.value ? NPC_COST.edit : NPC_COST.add;
  if (typeof props.payGold === "function") {
    const ok = await props.payGold(cost);
    if (!ok) return;          // 金币不足/宿主无回执 → 不写库
  }
  const skills = String(f.skills || "").split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean);
  const base = {
    name: String(f.name).trim(),
    lv: Math.max(1, Math.round(Number(f.lv) || 1)),
    desc: String(f.desc || "").trim(),
    range: f.range,
    skills,
    weapon: String(f.weapon || "").trim(),
    kind: f.kind,
    sprite: f.sprite || undefined,
  };
  if (editing.value) {
    const merged = updateNpc(editing.value.id, base);
    // 扩充/入侵种：形象缺省 → 触发 AI 生成（会话/路段维度）
    if (merged && tier.value !== "common" && !merged.sprite) {
      merged.spriteState = "pending";
      updateNpc(merged.id, { spriteState: "pending" });
      emit("gen-sprite", merged);
    }
    if (merged && typeof props.afterSave === "function") props.afterSave(merged);
  } else {
    const e = addNpc(tier.value, {
      ...base,
      sprite: f.sprite || undefined,
      segKey: tier.value === "fresh" ? (props.segKey || "") : undefined,
      // ★ 2026-12-12：入侵种选了预制形象 → 不再走 AI 生成（不置 pending）
      spriteState: tier.value === "fresh" && !f.sprite ? "pending" : undefined,
    });
    if (tier.value !== "common" && !e.sprite) emit("gen-sprite", e);
    if (typeof props.afterSave === "function") props.afterSave(e);
  }
  closeForm();
}

function del(r: NpcEntry): void {
  if (!confirm(`删除「${r.name}」？`)) return;
  removeNpc(r.id);
}

/** 入侵种的生成状态文字 */
function spriteStateText(r: NpcEntry): string {
  if (r.sprite) return "生成成功";
  if (r.spriteState === "pending") return "生成中";
  if (r.spriteState === "fail") return "生成失败";
  return "—";
}

/** ★ 2026-12-12：失败重试（不扣费，重新发起 AI 生图；悬停状态文字可看失败原因） */
function retrySprite(r: NpcEntry): void {
  aiSpriteFor(r);
}

/* ---------- ★【实体形象】按钮（2026-12-12 用户要求）：行内直接管理形象 ---------- */
/** 正在给哪个条目选形象（浮层） */
const spritePickFor = ref<NpcEntry | null>(null);
/** 浮层里的预制池：普通档=common；扩充/入侵种=ex（monsters+boss） */
const spritePickPresets = computed(() => {
  const kind: NpcTier = spritePickFor.value?.tier === "common" ? "common" : "ex";
  return presets.value.filter((p) => p.kind === kind);
});
function openSpritePick(r: NpcEntry): void {
  spritePickFor.value = r;
}
function closeSpritePick(): void {
  spritePickFor.value = null;
}
/** 浮层里点了某个形象（value 传空 = 清掉形象）→ 写回条目并通知 App（补贴/落地） */
function pickSpriteFor(r: NpcEntry, sprite: string): void {
  const merged = updateNpc(r.id, {
    sprite: sprite || undefined,
    spriteState: sprite ? "ok" : undefined,
    spriteError: undefined,
  });
  if (merged && typeof props.afterSave === "function") props.afterSave(merged);
  closeSpritePick();
}
/** AI 生成形象（不扣费）——浮层按钮与失败重试共用 */
function aiSpriteFor(r: NpcEntry): void {
  const kindTxt = r.kind === "boss" ? "头目" : r.kind === "neutral" ? "中立人物" : "敌意活物";
  const prompt = `末世废土风格${kindTxt}「${r.name || "无名存在"}」：${r.desc || "残破的幸存者"}。2.5D 俯视角像素风单实体全身像。`;
  requestNpcSprite(r.id, prompt);
  closeSpritePick();
}
/** 【召唤】：把该条目生成/拉到玩家身边（App 实现，复用落地+防重+形象补贴） */
function summonRow(r: NpcEntry): void {
  if (typeof props.summon === "function") props.summon(r);
}
</script>

<template>
  <div class="npcp">
    <!-- 子标签页 -->
    <div class="npcp__tabs">
      <button
        v-for="t in (['common', 'ex', 'fresh'] as NpcTier[])"
        :key="t"
        class="npcp__tab"
        :class="{ 'npcp__tab--on': tier === t }"
        @click="tier = t; closeForm()"
      >
        {{ TIER_TEXT[t] }}
        <span class="npcp__cnt">{{ npcLib[t].length }}</span>
      </button>
    </div>

    <!-- 增加按钮 -->
    <div class="npcp__bar">
      <button class="npcp__add" @click="openAdd()">＋ 增加npc（花费{{ NPC_COST.add }}金币）</button>
      <span class="npcp__hint">
        {{ tier === "common" ? "预制实体形象，会话维度存档"
          : tier === "ex" ? "扩充实体形象（参考角色形象，可AI生成），会话维度存档"
          : "形象由AI生成，属于本路段（段落删除时删除）" }}
      </span>
    </div>

    <!-- 增加/修改表单 -->
    <div v-if="showAdd" class="npcp__form">
      <div class="npcp__formhead">
        {{ editing ? `修改「${editing.name}」（花费${NPC_COST.edit}金币）` : `增加npc（花费${NPC_COST.add}金币）` }}
        <button class="npcp__x" @click="closeForm()">✕</button>
      </div>

      <div class="npcp__frow">
        <label>实体形象</label>
        <!-- ★ 2026-12-12 用户要求：入侵种也提供预制形象——「就算失败，也应该有实体形象按钮。
             选择实体形象后再次生成到地图上」。不选 = 仍走 AI 生成。 -->
        <select :value="form.sprite" @change="pickPreset(($event.target as HTMLSelectElement).value)">
          <option value="">{{ tier === "fresh" ? "（不选 / 由AI生成）" : "（不选 / 稍后AI生成）" }}</option>
          <option v-for="p in presetOptions" :key="p.id" :value="p.sprite">{{ p.name }}</option>
        </select>
        <span v-if="tier === 'fresh'" class="npcp__muted">不选则由AI生成（属本路段）</span>
      </div>

      <div class="npcp__frow">
        <label>名称</label>
        <input v-model="form.name" maxlength="20" placeholder="如 蚀骨信使" />
      </div>
      <div class="npcp__frow">
        <label>等级</label>
        <input v-model.number="form.lv" type="number" min="1" max="30" style="width:72px" />
        <label class="npcp__lb2">攻击方式</label>
        <select v-model="form.range">
          <option value="melee">近程</option>
          <option value="ranged">远程</option>
        </select>
      </div>
      <div class="npcp__frow">
        <label>描述</label>
        <input v-model="form.desc" maxlength="60" placeholder="一句话设定" />
      </div>
      <div class="npcp__frow">
        <label>技能</label>
        <input v-model="form.skills" placeholder="多个用顿号分隔，如 撕裂、���毒" />
      </div>
      <div class="npcp__frow">
        <label>武器</label>
        <input v-model="form.weapon" maxlength="20" placeholder="如 骨刃" />
      </div>
      <div class="npcp__frow">
        <label>实体类型</label>
        <select v-model="form.kind">
          <option value="mob">野怪</option>
          <option value="neutral">中立npc</option>
          <option value="boss">boss</option>
        </select>
      </div>
      <div class="npcp__fbtns">
        <button class="npcp__ok" @click="submit">{{ editing ? "保存修改" : "确认增加" }}</button>
        <button class="npcp__cancel" @click="closeForm()">取消</button>
      </div>
    </div>

    <!-- 已生成 -->
    <div v-if="!rows.length" class="npcp__empty">还没有{{ TIER_TEXT[tier] }}npc</div>
    <div v-for="r in rows" :key="r.id" class="npcp__row">
      <span class="npcp__avatar">
        <img v-if="r.sprite" :src="r.sprite" alt="" />
        <template v-else>{{ r.name.slice(0, 1) }}</template>
      </span>
      <span class="npcp__name">{{ r.name }}</span>
      <span class="npcp__lv">Lv{{ r.lv }}</span>
      <span class="npcp__kind">{{ KIND_TEXT[r.kind] }}</span>
      <span v-if="tier === 'fresh'" class="npcp__state" :class="'npcp__state--' + (r.spriteState || 'none')"
        :title="r.spriteError || ''">
        {{ spriteStateText(r) }}
      </span>
      <span class="npcp__spacer" />
      <!-- ★ 2026-12-12 用户要求：行内【实体形象】+【召唤】按钮 -->
      <button class="npcp__edit" @click="openSpritePick(r)">【实体形象】</button>
      <button v-if="tier === 'fresh'" class="npcp__edit npcp__summon" @click="summonRow(r)">【召唤】</button>
      <!-- ★ 2026-12-12：失败/卡「生成中」都可重试 AI 生成（不扣费；也可【实体形象】里改选预制形象） -->
      <button v-if="tier === 'fresh' && !r.sprite && (r.spriteState === 'fail' || r.spriteState === 'pending')" class="npcp__edit" @click="retrySprite(r)">重新生成形象</button>
      <button class="npcp__edit" @click="openEdit(r)">【修改】（花费{{ NPC_COST.edit }}金币）</button>
      <button class="npcp__del" @click="del(r)">删除</button>
    </div>

    <!-- ★ 2026-12-12【实体形象】选择浮层（用户要求：点行内按钮直接换形象） -->
    <div v-if="spritePickFor" class="npcp__pick">
      <div class="npcp__formhead">
        「{{ spritePickFor.name }}」的实体形象
        <button class="npcp__x" @click="closeSpritePick()">✕</button>
      </div>
      <div class="npcp__pickgrid">
        <button class="npcp__pickitem" :class="{ 'npcp__pickitem--on': !spritePickFor.sprite }" @click="pickSpriteFor(spritePickFor, '')">
          <span class="npcp__pickthumb npcp__pickthumb--none">✕</span>
          <span>（无形象）</span>
        </button>
        <button v-for="pt in spritePickPresets" :key="pt.id" class="npcp__pickitem"
          :class="{ 'npcp__pickitem--on': spritePickFor.sprite === pt.sprite }" @click="pickSpriteFor(spritePickFor, pt.sprite)">
          <img class="npcp__pickthumb" :src="pt.sprite" alt="" />
          <span>{{ pt.name }}</span>
        </button>
      </div>
      <button v-if="spritePickFor.tier !== 'common'" class="npcp__pickai" @click="aiSpriteFor(spritePickFor)">
        🤖 AI 生成形象（不扣费，覆盖当前形象）
      </button>
    </div>
  </div>
</template>

<style scoped>
.npcp { display: flex; flex-direction: column; gap: 8px; }
.npcp__tabs { display: flex; gap: 6px; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 6px; }
.npcp__tab { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #cfe0f0; border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.npcp__tab--on { background: rgba(90,155,255,0.28); border-color: #5a9bff; color: #eaf3ff; }
.npcp__cnt { opacity: 0.6; margin-left: 4px; font-size: 11px; }
.npcp__bar { display: flex; align-items: center; gap: 10px; }
.npcp__add { background: rgba(90,155,255,0.22); border: 1px solid #5a9bff; color: #cfe3ff; border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.npcp__hint { font-size: 11px; color: #93a2b3; }
.npcp__form { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.npcp__formhead { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: #ffe79e; }
.npcp__x { background: none; border: none; color: #9fb0c2; cursor: pointer; font-size: 12px; }
.npcp__frow { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.npcp__frow label { flex: 0 0 52px; color: #93a2b3; }
.npcp__lb2 { flex: 0 0 auto !important; margin-left: 14px; }
.npcp__frow input, .npcp__frow select { background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.16); color: #e8eef5; border-radius: 5px; padding: 3px 6px; font-size: 12px; min-width: 120px; }
.npcp__muted { color: #8b98a8; font-size: 11px; }
.npcp__fbtns { display: flex; gap: 8px; }
.npcp__ok { background: rgba(90,155,255,0.28); border: 1px solid #5a9bff; color: #cfe3ff; border-radius: 5px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.npcp__cancel { background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.14); color: #c8d4e0; border-radius: 5px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.npcp__empty { color: #7d8b9b; font-size: 12px; padding: 6px 0; }
.npcp__pick { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,231,158,0.4); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.npcp__pickgrid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; max-height: 180px; overflow-y: auto; }
.npcp__pickitem { display: flex; flex-direction: column; align-items: center; gap: 3px; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.12); border-radius: 6px; padding: 5px 4px; font-size: 11px; color: #cfd8e3; cursor: pointer; }
.npcp__pickitem--on { border-color: #ffe79e; color: #ffe79e; }
.npcp__pickthumb { width: 40px; height: 40px; object-fit: contain; background: #10131a; border-radius: 4px; }
.npcp__pickthumb--none { display: inline-flex; align-items: center; justify-content: center; color: #7d8b9b; }
.npcp__pickai { background: rgba(255,231,158,0.12); border: 1px solid rgba(255,231,158,0.4); color: #ffe79e; border-radius: 6px; padding: 5px 8px; font-size: 12px; cursor: pointer; }
.npcp__summon { border-color: rgba(255,231,158,0.55); color: #ffe79e; }
.npcp__row { display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.npcp__avatar { width: 24px; height: 24px; border-radius: 50%; background: #10131a; border: 1px solid rgba(255,231,158,0.4); overflow: hidden; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; color: #ffe79e; flex: 0 0 auto; }
.npcp__avatar img { width: 100%; height: 100%; object-fit: cover; }
.npcp__name { color: #e8eef5; font-weight: 600; }
.npcp__lv { color: #ffd76a; }
.npcp__kind { color: #9fc4ff; }
.npcp__state { font-size: 11px; }
.npcp__state--pending { color: #ffd76a; }
.npcp__state--ok { color: #7ed07e; }
.npcp__state--fail { color: #ff9a7a; }
.npcp__spacer { flex: 1 1 auto; }
.npcp__edit { background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.14); color: #c8d4e0; border-radius: 5px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
.npcp__del { background: rgba(255,90,90,0.14); border: 1px solid rgba(255,120,120,0.3); color: #ffb3b3; border-radius: 5px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
</style>
