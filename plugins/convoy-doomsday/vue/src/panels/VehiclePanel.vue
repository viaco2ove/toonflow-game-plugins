<script setup lang="ts">
/** ★ 系统面板-载具页（设计：载具功能设计.md）：个人载具 / 队伍载具 / 载具商店 三子页签。
 *  个人载具=车库卡（召唤/卖出/升级/赠送）+ 升级四件套内联模态（升品/重铸/技能/物品+编制）；
 *  队伍载具=领地下拉+角色列表（载具列表/正在乘坐/身份/踢出，角色载具操作走答应流）；
 *  载具商店=预设四车打造 + 图纸购买（AI 参数+AI 图）+ 已购图纸打造。 */
import { computed, ref, watch } from "vue";
import { resolveAssetPath, loadSpriteAssetData } from "../assets";
import { VEHICLE_PRESETS, VEHICLE_COST } from "../convoy/vehicleStore";
import type { VehicleCard, VehicleBlueprint, SquadState } from "../convoy/vehicleStore";

const props = defineProps<{
  /** 车库全量卡（含角色持有的） */
  vehicles?: VehicleCard[];
  /** 已购图纸 */
  blueprints?: VehicleBlueprint[];
  /** ★ V2（2026-12-09）AI 图纸池（商店「图纸打造」抽屉的数据源） */
  bpPool?: VehicleBlueprint[];
  /** 图纸池生成状态（pending/done/failed） */
  bpPoolStatus?: string;
  /** 图纸池生成错误 */
  bpPoolError?: string;
  /** 队伍（领队+招募名单） */
  squad?: SquadState | null;
  /** 角色列表（含 user 行）：{uid,name,isUser,ridingName,role} */
  members?: Array<{ uid: string; name: string; isUser: boolean; ridingName: string; role: string }>;
  /** 用户背包物品（存入载具用） */
  userItems?: Array<{ key: string; name: string; icon?: string; count: number }>;
  /** 金币（playerCard.money） */
  gold?: number;
  /** 用户卡等级（载具等级钳制） */
  userLevel?: number;
  /** 乘坐/驾驶态 */
  ride?: { vehicleId: string | null; mode: "drive" | "ride" | null };
}>();

const emit = defineEmits<{
  (e: "summon", id: string): void;
  (e: "desummon", id: string): void;
  (e: "sell", id: string): void;
  (e: "gift", id: string): void;
  (e: "do-upgrade", id: string): void;
  (e: "reroll", id: string): void;
  (e: "reforge", id: string, prompt: string): void;
  (e: "store-item", id: string, key: string): void;
  (e: "take-item", id: string, key: string): void;
  (e: "set-driver", id: string, uid: string | null): void;
  (e: "set-passengers", id: string, uids: string[]): void;
  (e: "craft", presetId: string): void;
  (e: "buy-blueprint", name: string, desc: string): void;
  (e: "craft-blueprint", bpId: string): void;
  // ★ V2（2026-12-09）图纸池：请求 AI 生成 / 选定图纸打造
  (e: "gen-pool"): void;
  (e: "craft-pool", bpId: string): void;
  (e: "set-leader", uid: string | null): void;
  (e: "kick", uid: string): void;
  (e: "member-op", uid: string, op: string, vehicleId: string): void;
}>();

type SubTab = "mine" | "squad" | "shop";
const sub = ref<SubTab>("mine");
const SUB_LABELS: Record<SubTab, string> = { mine: "个人载具", squad: "队伍载具", shop: "载具商店" };

const list = computed(() => (Array.isArray(props.vehicles) ? props.vehicles : []));
const mine = computed(() => list.value.filter((v) => v.ownerId === "user"));
const gold = computed(() => Math.round(Number(props.gold) || 0));
const ridingId = computed(() => props.ride?.vehicleId || null);

function stateOf(v: VehicleCard): { text: string; color: string } {
  if (v.durability <= 0 || v.fuel <= 0) return { text: "瘫痪", color: "#ff7a7a" };
  if (v.durability < 30) return { text: "受损", color: "#ffd76a" };
  return { text: "行驶中", color: "#7ed07e" };
}
function qualityStars(q: number): string { return "★".repeat(Math.max(1, Math.min(9, q))); }
function ridingTag(v: VehicleCard): string {
  if (ridingId.value !== v.id) return "";
  return props.ride?.mode === "drive" ? "驾驶中" : "乘坐中";
}

// ---------- 形象图缩略（预设 ./ 直解；AI asset: 异步取 dataUrl） ----------
const thumbCache = ref<Record<string, string>>({});
watch(() => list.value.map((v) => v.image).join("|"), () => {
  for (const v of list.value) {
    const img = String(v.image || "");
    if (!img || img.startsWith("asset:")) {
      if (img.startsWith("asset:") && !thumbCache.value[img]) {
        thumbCache.value[img] = "";
        void loadSpriteAssetData(img).then((d) => { thumbCache.value = { ...thumbCache.value, [img]: String(d || "") }; });
      }
    } else if (!thumbCache.value[img]) {
      thumbCache.value[img] = resolveAssetPath(img);
    }
  }
}, { immediate: true });
function thumbOf(v: VehicleCard): string { return thumbCache.value[String(v.image || "")] || ""; }

// ---------- 升级四件套内联模态 ----------
const upgradeFor = ref<string | null>(null);
const reforgePrompt = ref("");
const upFs = ref(false);   // 升级弹窗全屏态
function openUpgrade(id: string): void {
  upgradeFor.value = upgradeFor.value === id ? null : id;
  upFs.value = false;       // 每次打开回到常规尺寸
  const v = list.value.find((x) => x.id === id);
  reforgePrompt.value = v ? defaultReforgePrompt(v) : "";
}
function defaultReforgePrompt(v: VehicleCard): string {
  const skills = (v.skills || []).map((s) => s.name).join("、") || "无";
  return `末世废土风格载具实体形象，2.5D 俯视角像素风：${v.name}（${v.kind}）。技能：${skills}。${v.desc || ""} 锈迹与改装钢板细节，纯品红背景。`;
}
const upgradeCard = computed(() => list.value.find((v) => v.id === upgradeFor.value) || null);
const storePick = ref("");

// ---------- 队伍 ----------
const members = computed(() => (Array.isArray(props.members) ? props.members : []));
const expandUid = ref<string | null>(null);
function memberVehicles(uid: string): VehicleCard[] { return list.value.filter((v) => v.ownerId === uid); }
function toggleMember(uid: string): void { expandUid.value = expandUid.value === uid ? null : uid; }
const leaderOptions = computed(() => members.value.map((m) => ({ uid: m.uid, name: m.name })));

// ---------- 商店 ----------
const presets = computed(() => VEHICLE_PRESETS);
const bpName = ref("");
const bpDesc = ref("");
const blueprints = computed(() => (Array.isArray(props.blueprints) ? props.blueprints : []));
// ★ V2（2026-12-09 用户需求）：图纸打造抽屉——AI 生成图纸池 → 搜索/下拉挑选 → 打造
const poolOpen = ref(false);
const poolQuery = ref("");
const poolPick = ref("");
const poolItems = computed(() => (Array.isArray(props.bpPool) ? props.bpPool : []));
const poolFiltered = computed(() => {
  const q = poolQuery.value.trim().toLowerCase();
  return poolItems.value.filter((b) => !q || String(b.name || "").toLowerCase().includes(q) || String(b.desc || "").toLowerCase().includes(q));
});
const poolPicked = computed(() => poolItems.value.find((b) => String(b.id) === poolPick.value) || null);
const COST = VEHICLE_COST;
</script>

<template>
  <div class="vhp">
    <div class="vhp__subs">
      <button
        v-for="(label, key) in SUB_LABELS"
        :key="key"
        class="vhp__sub"
        :class="{ 'vhp__sub--on': sub === key }"
        @click="sub = key as SubTab"
      >{{ label }}</button>
      <span class="vhp__gold">💰 {{ gold }}</span>
    </div>

    <!-- 个人载具 -->
    <template v-if="sub === 'mine'">
      <div v-if="!mine.length" class="vhp__empty">车库空空如也（去载具商店打造一辆）</div>
      <div v-for="v in mine" :key="v.id" class="vhp__card" :class="{ 'vhp__card--ride': ridingId === v.id }">
        <div class="vhp__head">
          <img v-if="thumbOf(v)" class="vhp__thumb" :src="thumbOf(v)" alt="" />
          <span v-else class="vhp__thumb vhp__thumb--none">🚗</span>
          <div class="vhp__title">
            <div class="vhp__name">{{ v.name }} <span class="vhp__q">{{ qualityStars(v.quality) }}</span> <span class="vhp__lv">Lv.{{ v.level }}</span></div>
            <div class="vhp__kind">{{ v.kind }}｜{{ v.desc || "—" }}</div>
          </div>
          <span class="vhp__state" :style="{ color: stateOf(v).color }">{{ stateOf(v).text }}</span>
          <span v-if="ridingTag(v)" class="vhp__tag">{{ ridingTag(v) }}</span>
          <span v-else-if="v.summoned" class="vhp__tag vhp__tag--dim">已召唤</span>
        </div>
        <div class="vhp__bars">
          <span class="vhp__baritem">HP<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: (v.hpMax ? (v.hp / v.hpMax) * 100 : 0) + '%', background: '#7ed07e' }"></div></div>{{ v.hp }}/{{ v.hpMax }}</span>
          <span class="vhp__baritem">油<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.fuel + '%', background: v.fuel < 25 ? '#ff7a7a' : '#5a9bff' }"></div></div>{{ v.fuel }}%</span>
          <span class="vhp__baritem">耐久<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.durability + '%', background: v.durability < 30 ? '#ffd76a' : '#7ed07e' }"></div></div>{{ v.durability }}%</span>
        </div>
        <div class="vhp__row"><span class="vhp__k">攻/防</span><span>{{ v.atk }} / {{ v.def }}</span><span class="vhp__k">载重</span><span>{{ v.cargo.reduce((n, it) => n + it.count, 0) }}/{{ v.cargoCap }}</span></div>
        <div v-if="v.skills.length" class="vhp__row"><span class="vhp__k">技能</span><span class="vhp__skills">{{ v.skills.map((s) => s.name).join("、") }}</span></div>
        <div class="vhp__btns">
          <button v-if="!v.summoned" class="vhp__btn" :disabled="stateOf(v) === 'broken'" @click="emit('summon', v.id)">🚗 召唤</button>
          <button v-else class="vhp__btn" :disabled="ridingId === v.id" @click="emit('desummon', v.id)">收回</button>
          <button class="vhp__btn" @click="emit('sell', v.id)">💰 卖出</button>
          <button class="vhp__btn" :class="{ 'vhp__btn--on': upgradeFor === v.id }" @click="openUpgrade(v.id)">🔧 升级</button>
          <button class="vhp__btn" @click="emit('gift', v.id)">🎁 赠送</button>
        </div>
      </div>
    </template>

    <!-- 队伍载具 -->
    <template v-else-if="sub === 'squad'">
      <div class="vhp__card">
        <div class="vhp__cargorow">
          <span class="vhp__k">领队</span>
          <select class="vhp__select" :value="squad?.leader || ''" @change="emit('set-leader', ($event.target as HTMLSelectElement).value || null)">
            <option value="">无领队</option>
            <option v-for="m in leaderOptions" :key="m.uid" :value="m.uid">{{ m.name }}</option>
          </select>
          <span class="vhp__upd">有领队时踢人需领队同意（用户自任领队或无领队除外）</span>
        </div>
      </div>
      <div v-if="!members.length" class="vhp__empty">队伍里还没有人（路上招募中立/友方角色）</div>
      <div v-for="m in members" :key="m.uid" class="vhp__card">
        <div class="vhp__head">
          <div class="vhp__title">
            <div class="vhp__name">{{ m.name }}<span v-if="m.isUser" class="vhp__tag">用户</span><span v-if="squad?.leader === m.uid" class="vhp__tag vhp__tag--lead">领队</span></div>
            <div class="vhp__kind">正在乘坐：{{ m.ridingName || "—" }}｜身份：{{ m.role }}</div>
          </div>
          <button class="vhp__btn" @click="toggleMember(m.uid)">载具列表 {{ memberVehicles(m.uid).length }}</button>
          <button v-if="!m.isUser" class="vhp__btn vhp__btn--danger" @click="emit('kick', m.uid)">踢出</button>
        </div>
        <div v-if="expandUid === m.uid" class="vhp__up">
          <div v-if="!memberVehicles(m.uid).length" class="vhp__upd">该角色还没有载具</div>
          <div v-for="v in memberVehicles(m.uid)" :key="v.id" class="vhp__mvrow">
            <span class="vhp__mvname">{{ v.name }}（{{ v.kind }} · {{ stateOf(v).text }}）</span>
            <button class="vhp__mini" @click="emit('member-op', m.uid, 'summon', v.id)">召唤</button>
            <button class="vhp__mini" @click="emit('member-op', m.uid, 'sell', v.id)">卖出</button>
            <button class="vhp__mini" @click="emit('member-op', m.uid, 'upgrade', v.id)">升级</button>
            <button class="vhp__mini" @click="emit('member-op', m.uid, 'request', v.id)">索要</button>
          </div>
        </div>
      </div>
    </template>

    <!-- 载具商店 -->
    <template v-else>
      <div class="vhp__card">
        <div class="vhp__k">预设载具（打造即用预设形象图）</div>
        <div v-for="p in presets" :key="p.id" class="vhp__mvrow">
          <img class="vhp__thumb" :src="resolveAssetPath(`./images/vehicle_sprites/${p.id}.png`)" alt="" />
          <div class="vhp__title">
            <div class="vhp__name">{{ p.name }}</div>
            <div class="vhp__kind">{{ p.desc }}｜油 {{ p.fuel }} · 耐久 {{ p.durability }} · 载重 {{ p.cargoCap }}</div>
          </div>
          <button class="vhp__btn" :disabled="gold < COST.craft" @click="emit('craft', p.id)">🔨 打造 {{ COST.craft }} 金</button>
        </div>
      </div>
      <div class="vhp__card">
        <div class="vhp__k">图纸购买（AI 生成参数与形象图）</div>
        <input v-model="bpName" class="vhp__input" placeholder="载具名称（如：沙暴突击车）" maxlength="12" />
        <textarea v-model="bpDesc" class="vhp__prompt" rows="2" placeholder="一句话描述（用途/外观倾向），AI 据此出图纸" maxlength="60"></textarea>
        <button class="vhp__btn" :disabled="gold < COST.blueprint || !bpName.trim()" @click="emit('buy-blueprint', bpName.trim(), bpDesc.trim())">📜 购买图纸 {{ COST.blueprint }} 金</button>
        <button class="vhp__btn vhp__btn--pool" @click="poolOpen = !poolOpen">
          📜 图纸打造（{{ poolItems.length }}）
        </button>
        <!-- ★ 图纸池抽屉：AI 生成多张图纸 → 搜索/下拉挑选 → 打造入车库 -->
        <div v-if="poolOpen" class="vhp__pool">
          <div class="vhp__cargorow">
            <input v-model="poolQuery" class="vhp__input" placeholder="搜索图纸（名称/描述）…" maxlength="30" />
            <button class="vhp__btn" :disabled="bpPoolStatus === 'pending'" @click="emit('gen-pool')">
              {{ bpPoolStatus === 'pending' ? '生成中…' : '🎲 AI 生成图纸' }}
            </button>
          </div>
          <div v-if="bpPoolError" class="vhp__poolerr">{{ bpPoolError }}</div>
          <div v-if="!poolItems.length && bpPoolStatus !== 'pending'" class="vhp__empty">还没有图纸，点「🎲 AI 生成图纸」出一批</div>
          <select v-if="poolItems.length" v-model="poolPick" class="vhp__select vhp__select--wide">
            <option value="">— 选择图纸 —</option>
            <option v-for="b in poolFiltered" :key="b.id" :value="b.id">{{ b.name }}｜{{ (b.params as any)?.kind || "载具" }}｜攻{{ (b.params as any)?.atk }} 防{{ (b.params as any)?.def }} 载{{ (b.params as any)?.cargoCap }}</option>
          </select>
          <div v-if="poolPicked" class="vhp__pooldetail">
            <div class="vhp__poolname">{{ poolPicked.name }}</div>
            <div class="vhp__kind">{{ poolPicked.desc || "—" }}</div>
            <div class="vhp__kind">油{{ (poolPicked.params as any)?.fuel }} · 耐久{{ (poolPicked.params as any)?.durability }} · 载重{{ (poolPicked.params as any)?.cargoCap }} · HP{{ (poolPicked.params as any)?.hp }}</div>
          </div>
          <button class="vhp__btn" :disabled="!poolPicked || gold < COST.craft" @click="emit('craft-pool', poolPick)">
            🔨 打造「{{ poolPicked?.name || "所选图纸" }}」 {{ COST.craft }} 金
          </button>
        </div>
        <div v-if="blueprints.length" class="vhp__up">
          <div class="vhp__upt">已购图纸</div>
          <div v-for="b in blueprints" :key="b.id" class="vhp__mvrow">
            <div class="vhp__title">
              <div class="vhp__name">📜 {{ b.name }}</div>
              <div class="vhp__kind">{{ b.desc || "—" }}</div>
            </div>
            <button class="vhp__btn" :disabled="gold < COST.craft" @click="emit('craft-blueprint', b.id)">🔨 打造 {{ COST.craft }} 金</button>
          </div>
        </div>
      </div>
    </template>

    <!-- ★ V2（2026-12-08 用户要求）：升级四件套改弹窗（带全屏切换），不再内联展开挤占列表 -->
    <div v-if="upgradeCard" class="vhp__modal" :class="{ 'vhp__modal--fs': upFs }">
      <div class="vhp__modal__head">
        <span class="vhp__modal__t">🔧 升级 · {{ upgradeCard.name }}（{{ qualityStars(upgradeCard.quality) }} Lv.{{ upgradeCard.level }}）</span>
        <button class="vhp__mini" :title="upFs ? '退出全屏' : '全屏查看'" @click="upFs = !upFs">{{ upFs ? '⤡ 退出全屏' : '⛶ 全屏' }}</button>
        <button class="vhp__mini" @click="upgradeFor = null">✕ 关闭</button>
      </div>
      <div class="vhp__modal__body">
        <div class="vhp__upsec">
          <span class="vhp__upt">升品</span>
          <span class="vhp__upd">品级+1、等级+1、属性成长（载具等级 ≤ 用户等级 {{ userLevel || "—" }}）</span>
          <button class="vhp__btn" :disabled="gold < COST.upgrade" @click="emit('do-upgrade', upgradeCard.id)">升品 {{ COST.upgrade }} 金</button>
        </div>
        <div class="vhp__upsec">
          <span class="vhp__upt">重铸</span>
          <textarea v-model="reforgePrompt" class="vhp__prompt" rows="3"></textarea>
          <button class="vhp__btn" :disabled="gold < COST.reforge" @click="emit('reforge', upgradeCard.id, reforgePrompt)">🎨 重铸形象 {{ COST.reforge }} 金</button>
        </div>
        <div class="vhp__upsec">
          <span class="vhp__upt">技能</span>
          <span class="vhp__upd">{{ upgradeCard.skills.length ? upgradeCard.skills.map((s) => `${s.name}（${s.desc}）`).join("；") : "尚无技能" }}</span>
          <button class="vhp__btn" :disabled="gold < COST.skill" @click="emit('reroll', upgradeCard.id)">🎲 随机技能 {{ COST.skill }} 金</button>
        </div>
        <div class="vhp__upsec">
          <span class="vhp__upt">物品</span>
          <div v-if="upgradeCard.cargo.length" class="vhp__cargo">
            <span v-for="it in upgradeCard.cargo" :key="it.key" class="vhp__cargoitem">{{ it.icon || "📦" }} {{ it.name }}×{{ it.count }}
              <button class="vhp__mini" @click="emit('take-item', upgradeCard.id, it.key)">取出</button>
            </span>
          </div>
          <span v-else class="vhp__upd">载具里还没有物品</span>
          <div class="vhp__cargorow">
            <select v-model="storePick" class="vhp__select">
              <option value="">选择背包物品…</option>
              <option v-for="it in (userItems || [])" :key="it.key" :value="it.key">{{ it.name }}×{{ it.count }}</option>
            </select>
            <button class="vhp__btn" :disabled="!storePick" @click="emit('store-item', upgradeCard.id, storePick)">存入（免费）</button>
          </div>
        </div>
        <div class="vhp__upsec">
          <span class="vhp__upt">编制</span>
          <div class="vhp__cargorow">
            <span class="vhp__upd">常态驾驶员</span>
            <select class="vhp__select" :value="upgradeCard.driverPerm || ''" @change="emit('set-driver', upgradeCard.id, ($event.target as HTMLSelectElement).value || null)">
              <option value="">无</option>
              <option v-for="m in members" :key="m.uid" :value="m.uid" :disabled="m.isUser">{{ m.name }}</option>
            </select>
          </div>
          <div class="vhp__cargorow">
            <span class="vhp__upd">常态乘客</span>
            <label v-for="m in members.filter((x) => !x.isUser)" :key="m.uid" class="vhp__chk">
              <input
                type="checkbox"
                :checked="upgradeCard.passengersPerm.includes(m.uid)"
                @change="emit('set-passengers', upgradeCard.id, (upgradeCard.passengersPerm.includes(m.uid) ? upgradeCard.passengersPerm.filter((x) => x !== m.uid) : [...upgradeCard.passengersPerm, m.uid]))"
              />{{ m.name }}
            </label>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vhp { display: flex; flex-direction: column; gap: 8px; }
.vhp__subs { display: flex; gap: 6px; align-items: center; }
.vhp__sub { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.15); background: rgba(255,255,255,0.05); color: #cfd8e3; font-size: 12px; cursor: pointer; }
.vhp__sub--on { background: rgba(47,111,208,0.4); border-color: #5a9bff; color: #eaf3ff; }
.vhp__gold { margin-left: auto; color: #ffd76a; font-size: 12px; }
.vhp__empty { color: #93a2b3; font-size: 12px; padding: 12px 4px; }
.vhp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.vhp__card--ride { border-color: #7ed07e; }
.vhp__head { display: flex; align-items: center; gap: 8px; }
.vhp__thumb { width: 44px; height: 44px; object-fit: contain; border-radius: 6px; background: rgba(0,0,0,0.25); flex: 0 0 auto; }
.vhp__thumb--none { display: flex; align-items: center; justify-content: center; font-size: 20px; }
.vhp__title { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.vhp__name { font-weight: 600; color: #e8eef5; font-size: 13px; }
.vhp__q { color: #ffd76a; font-size: 11px; }
.vhp__lv { color: #9fc4ff; font-size: 11px; }
.vhp__kind { color: #93a2b3; font-size: 11px; line-height: 1.5; }
.vhp__state { font-size: 12px; flex: 0 0 auto; }
.vhp__tag { background: #2f6fd0; color: #fff; font-size: 10px; padding: 1px 7px; border-radius: 8px; flex: 0 0 auto; }
.vhp__tag--dim { background: rgba(255,255,255,0.15); color: #cfd8e3; }
.vhp__tag--lead { background: #b8862c; }
.vhp__bars { display: flex; gap: 10px; flex-wrap: wrap; }
.vhp__baritem { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: #93a2b3; }
.vhp__bar { width: 52px; height: 6px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden; }
.vhp__bar-in { height: 100%; border-radius: 3px; transition: width 0.3s; }
.vhp__row { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #cfd8e3; flex-wrap: wrap; }
.vhp__k { flex: 0 0 auto; color: #93a2b3; }
.vhp__skills { color: #9fc4ff; }
.vhp__btns { display: flex; gap: 6px; flex-wrap: wrap; }
.vhp__btn { padding: 4px 10px; border-radius: 6px; border: 1px solid #5a9bff; background: rgba(47,111,208,0.25); color: #cfe3ff; font-size: 11px; cursor: pointer; }
.vhp__btn:hover { background: rgba(47,111,208,0.45); }
.vhp__btn:disabled { opacity: 0.4; cursor: not-allowed; }
.vhp__btn--on { background: rgba(47,111,208,0.55); }
.vhp__btn--danger { border-color: #ff7a7a; background: rgba(208,47,47,0.2); color: #ffd2d2; }
.vhp__mini { padding: 1px 8px; border-radius: 5px; border: 1px solid rgba(255,255,255,0.2); background: rgba(255,255,255,0.06); color: #e8eef5; font-size: 10px; cursor: pointer; }
.vhp__mini:hover { background: rgba(255,255,255,0.14); }
.vhp__up { border-top: 1px dashed rgba(255,255,255,0.15); padding-top: 6px; display: flex; flex-direction: column; gap: 8px; }
.vhp__upsec { display: flex; flex-direction: column; gap: 4px; background: rgba(0,0,0,0.18); border-radius: 6px; padding: 6px 8px; }
.vhp__upt { color: #ffd76a; font-size: 11px; font-weight: 600; }
.vhp__upd { color: #93a2b3; font-size: 11px; line-height: 1.5; }
.vhp__prompt { width: 100%; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 11px; padding: 4px 6px; resize: vertical; }
.vhp__input { width: 100%; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #e8eef5; font-size: 12px; padding: 4px 6px; }
.vhp__select { background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #e8eef5; font-size: 11px; padding: 3px 6px; max-width: 160px; }
.vhp__cargorow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.vhp__cargo { display: flex; flex-direction: column; gap: 3px; }
.vhp__cargoitem { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: #cfd8e3; }
.vhp__chk { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: #cfd8e3; }
.vhp__mvrow { display: flex; align-items: center; gap: 8px; padding: 4px 2px; }
.vhp__mvname { flex: 1 1 auto; font-size: 11px; color: #cfd8e3; }

/* ★ V2（2026-12-08 用户要求）：升级四件套弹窗（fixed 居中；--fs 全屏铺满视口，可切换） */
.vhp__modal { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 480px; max-height: 86vh; display: flex; flex-direction: column; background: #141a24; border: 1px solid #5a9bff; border-radius: 10px; box-shadow: 0 10px 40px rgba(0,0,0,.6); z-index: 4000; }
.vhp__modal--fs { left: 0; top: 0; transform: none; width: 100vw; height: 100vh; max-height: none; border-radius: 0; }
.vhp__modal__head { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); }
.vhp__modal__t { flex: 1 1 auto; color: #cfe3ff; font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vhp__modal__body { flex: 1 1 auto; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }

/* ★ V2（2026-12-09）图纸打造抽屉 */
.vhp__btn--pool { border-color: #d4a13e; background: rgba(212, 161, 62, 0.18); color: #ffe79e; }
.vhp__pool { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; padding: 8px; border: 1px dashed rgba(212, 161, 62, 0.45); border-radius: 8px; background: rgba(0, 0, 0, 0.22); }
.vhp__poolerr { color: #ff9a9a; font-size: 11px; }
.vhp__select--wide { width: 100%; max-width: none; }
.vhp__pooldetail { background: rgba(255, 255, 255, 0.04); border-radius: 6px; padding: 5px 7px; }
.vhp__poolname { color: #ffe79e; font-size: 12px; font-weight: 700; }
</style>
