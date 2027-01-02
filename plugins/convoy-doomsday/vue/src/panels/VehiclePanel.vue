<script setup lang="ts">
/** ★ 系统面板-载具页（设计：载具功能设计.md）：个人载具 / 队伍载具 / 载具商店 三子页签。
 *  个人载具=车库卡（召唤/卖出/升级/赠送）+ 升级四件套内联模态（升品/重铸/技能/物品+编制）；
 *  队伍载具=领地下拉+角色列表（载具列表/正在乘坐/身份/踢出，角色载具操作走答应流）；
 *  载具商店=预设四车打造 + 图纸购买（AI 参数+AI 图）+ 已购图纸打造。 */
import { computed, ref, watch } from "vue";
import { resolveAssetPath, loadSpriteAssetData } from "../assets";
import { keyOutSolidBg } from "../convoy/freshStore";
import BlueprintModal from "../components/BlueprintModal.vue";
import EffectTypeSelect from "./EffectTypeSelect.vue";
import VehicleAppearanceModal from "./VehicleAppearanceModal.vue";
import { VEHICLE_PRESETS, VEHICLE_COST, VEHICLE_BP_SELL_PRICE, loadBpPool, bpStatusOf, startBpPoolWatch, updateVehicleSkill, updateVehicleCargoCount, reforgeBusyId, registerStoreVehSpriteChanged } from "../convoy/vehicleStore";
import type { VehicleCard, VehicleBlueprint, SquadState, VehicleSkill } from "../convoy/vehicleStore";

const props = defineProps<{
  /** 车库全量卡（含角色持有的） */
  vehicles?: VehicleCard[];
  /** 已购图纸 */
  blueprints?: VehicleBlueprint[];
  /** ★ V3（2026-12-10）AI 图纸池（「图纸打造」弹框的数据源） */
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
  /** ★ 2026-12-12 参数卡-背包：物品元数据（state.itemMeta，读现有属性填表单，sys_item_edit 覆盖保存） */
  itemMeta?: Record<string, any>;
  /** ★ 2026-12-12 形象补生成：正在补图的图纸 id（BlueprintModal 按钮显示「生成中…」） */
  bpImgBusyId?: string;
  /** ★ 2026-12-12 重铸形象弹窗：载具侧图库（source=veh_ai 的条目，App.vue 传入） */
  gallery?: any[];
  /** ★ 2026-12-12 重铸形象：正在进行的动作（本地 pending 信号） */
  spriteBusyAction?: string;
  /** ★ 2026-12-12 重铸形象：AI 生成回包状态 */
  spriteGen?: { status?: string; message?: string } | null;
}>();

const emit = defineEmits<{
  (e: "summon", id: string): void;
  (e: "desummon", id: string): void;
  (e: "sell", id: string): void;
  /** ★ 空间副本（2026-12-14 副本设计.详细.md M3a）：进入载具内部空间（舱室） */
  (e: "enter-space", id: string, cabin: string): void;
  (e: "gift", id: string): void;
  (e: "do-upgrade", id: string): void;
  (e: "reroll", id: string): void;
  (e: "reforge", id: string, prompt: string, refImages: string[]): void;
  // ★ 2026-12-12 重铸形象改独立弹窗（与角色实体形象同构）：打开/选车/选预设/选图库/生成/上传/删除/清空/翻转
  (e: "open-reforge", id: string): void;
  (e: "reforge-pick-target", id: string): void;
  (e: "reforge-bind-preset", id: string, path: string): void;
  (e: "reforge-bind-gallery", id: string, spriteId: string, image: string, meta?: { prompt?: string; createdAt?: number }): void;
  (e: "reforge-upload-bind", id: string, dataUrl: string): void;
  (e: "reforge-generate", id: string, prompt: string, refs: string[], mattingMode?: string): void;
  (e: "reforge-generate-program", id: string, prompt: string): void;
  (e: "reforge-delete", spriteId: string): void;
  (e: "reforge-clear"): void;
  (e: "reforge-flip", spriteId: string, dataUrl: string): void;
  (e: "store-item", id: string, key: string): void;
  (e: "take-item", id: string, key: string): void;
  (e: "set-driver", id: string, uid: string | null): void;
  (e: "set-passengers", id: string, uids: string[]): void;
  (e: "craft", presetId: string): void;
  (e: "buy-blueprint", name: string, desc: string): void;
  (e: "craft-blueprint", bpId: string): void;
  // ★ V3（2026-12-10）图纸池：请求 AI 生成 / 打造 / 卖出 / 单条重生成
  (e: "gen-pool"): void;
  (e: "craft-pool", bpId: string): void;
  (e: "sell-blueprint", bpId: string): void;
  (e: "regen-blueprint", bpId: string): void;
  // ★ 2026-12-12 形象补生成：AI 图缺失的图纸点【🖼 生成形象】（复用 ai_vehicle_image）
  (e: "bp-gen-image", bpId: string): void;
  // ★ 2026-12-12 修改图纸：详情页编辑名称/描述保存
  (e: "edit-blueprint", bpId: string, name: string, desc: string): void;
  (e: "set-leader", uid: string | null): void;
  (e: "kick", uid: string): void;
  (e: "member-op", uid: string, op: string, vehicleId: string): void;
  // ★ 2026-12-12 载具参数卡：货舱物品属性编辑（走 sys_item_edit，itemMeta 全局权威，与角色背包同链路）
  (e: "edit-item", name: string, patch: Record<string, any>): void;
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
  if (v.durability < 30) return { text: "受损", color: "var(--cd-gold-hi)" };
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
    if (img.startsWith("asset:")) {
      if (!thumbCache.value[img]) {
        thumbCache.value[img] = "";
        // ★ assetId 要**裸 id**（去掉 "asset:" 前缀）——loadSpriteAssetData 拼的是
        //   `sprite_asset:<assetId>`，传整串会去找 `sprite_asset:asset:xxx` → 永远取不到
        //   → 车卡缩略图一直是旧图（用户 2026-12-12 报「选用后载具头像没变化」）。
        const aid = img.slice("asset:".length);
        void loadSpriteAssetData(aid).then(async (d) => {
          let dataUrl = String(d || "");
          // ★ 生成路径的图宿主 matting 常留大片品红（实测 512px 图仍有 7.8 万品红像素）
          //   → 车卡缩略图一片粉红。这里就地键控一次（与弹窗兜底同款）。
          if (dataUrl.startsWith("data:")) {
            try {
              const cut = await keyOutSolidBg(dataUrl, true);   // 保分辨率（生成图 512px，别压成 128）
              if (cut.startsWith("data:")) dataUrl = cut;
            } catch { /* 抠图失败用原图 */ }
          }
          thumbCache.value = { ...thumbCache.value, [img]: dataUrl };
        });
      }
    } else if (img && !thumbCache.value[img]) {
      thumbCache.value[img] = resolveAssetPath(img);
    }
  }
}, { immediate: true });
function thumbOf(v: VehicleCard): string { return thumbCache.value[String(v.image || "")] || ""; }

/** ★ 载具形象被修复（抠透明/换图）→ 清掉自己的缩略图缓存并重载，
 *  否则缩略图仍显示旧图（品红底 / 选用前的图）。 */
registerStoreVehSpriteChanged(() => {
  thumbCache.value = {};
  // 重新触发 watch（key 变了才会跑）：手动重跑一次加载逻辑
  for (const v of list.value) {
    const img = String(v.image || "");
    if (!img) continue;
    if (img.startsWith("asset:")) {
      const aid = img.slice("asset:".length);
      void loadSpriteAssetData(aid).then(async (d) => {
        let dataUrl = String(d || "");
        if (dataUrl.startsWith("data:")) {
          try {
            const cut = await keyOutSolidBg(dataUrl, true);   // 保分辨率（生成图 512px，别压成 128）
            if (cut.startsWith("data:")) dataUrl = cut;
          } catch { /* 抠图失败用原图 */ }
        }
        thumbCache.value = { ...thumbCache.value, [img]: dataUrl };
      });
    } else {
      thumbCache.value = { ...thumbCache.value, [img]: resolveAssetPath(img) };
    }
  }
});

// ---------- 升级四件套内联模态 ----------
const upgradeFor = ref<string | null>(null);
const upFs = ref(false);   // 升级弹窗全屏态
/** ★ 空间副本：当前展开「内部空间」舱室按钮的车 id（'' = 全收起） */
const spaceFor = ref("");
function openUpgrade(id: string): void {
  upgradeFor.value = upgradeFor.value === id ? null : id;
  upFs.value = false;       // 每次打开回到常规尺寸
}
const upgradeCard = computed(() => list.value.find((v) => v.id === upgradeFor.value) || null);
const storePick = ref("");

/* ---------- ★ 2026-12-12 重铸形象独立弹窗（与角色实体形象 AppearanceModal 同构）----------
 * 三页签（预选形象 / AI 生成 / 我的生成）都在 VehicleAppearanceModal.vue 里；
 * 本面板只负责：打开弹窗、给出候选载具列表、把用户操作上抛给 App.vue。 */
const reforgeOpen = ref(false);
const reforgeTargetId = ref("");
/** 弹窗下拉里的候选载具（车库全部卡） */
const reforgeTargets = computed(() => list.value.map((v) => ({
  id: v.id, name: v.name, image: v.image, imagePrompt: v.imagePrompt,
})));
/** 打开弹窗（点「🎨 重铸形象」） */
function openReforgeModal(id: string): void {
  reforgeTargetId.value = id;
  reforgeOpen.value = true;
}

/* ---------- ★ 参数卡（2026-12-12 用户需求）：查看属性 + 调技能/物品属性 ----------
 *  每张车卡【📋 参数卡】→ 弹窗；顶部「🎒 背包」「⚡ 技能」两个页签：
 *  - 技能：列表 + 内联表单改 name/power/cost/cd/range/attack_shape（本地车库权威，saveGarage）
 *  - 背包：货舱物品列表 + 内联表单改属性（power/cost/cd/type/range → emit edit-item
 *    走 sys_item_edit，itemMeta 全局权威，与角色背包同链路）+ 数量（本地 cargo）+ 取出 */
const cardOpenFor = ref<string | null>(null);
const cardTab = ref<"bag" | "skill">("skill");
const cardFs = ref(false);
function openCard(id: string): void {
  cardOpenFor.value = cardOpenFor.value === id ? null : id;
  cardTab.value = "skill";
  cardFs.value = false;
  skillEditing.value = -1;
  cargoEditing.value = -1;
}
const cardVehicle = computed(() => list.value.find((v) => v.id === cardOpenFor.value) || null);
/** 载具战斗速度口径（用户 2026-12-12 定）：25 km/h（角色基础 10 km/h）；米/秒换算与 App.vue 驾驶积分同口径 */
const VEH_SPEED_KMH = 25;

// —— 技能编辑表单（SkillPanel 同款内联展开；★ 2026-12-12 补「属性特效」对齐系统-技能）——
const skillEditing = ref(-1);
const skillForm = ref({ name: "", desc: "", power: 0, cost: 0, cd: 24, range: "melee", attack_shape: "circle", effects_type: "" });
function startEditSkill(v: VehicleCard, i: number): void {
  if (skillEditing.value === i) { skillEditing.value = -1; return; }
  const s = v.skills[i];
  if (!s) return;
  skillEditing.value = i;
  skillForm.value = {
    name: String(s.name || ""), desc: String(s.desc || ""),
    power: Math.round(Number(s.power) || 0), cost: Math.round(Number(s.cost) || 0),
    cd: Math.max(0, Math.round(Number(s.cd) || 0)),
    range: s.range === "range" ? "range" : "melee",
    attack_shape: s.attack_shape === "cone" ? "cone" : "circle",
    effects_type: String((s as any).effects_type || ""),
  };
}
function saveSkill(v: VehicleCard, i: number): void {
  const f = skillForm.value;
  updateVehicleSkill(v.id, i, {
    name: f.name.trim() || "载具技能", desc: f.desc.trim(),
    power: Math.max(0, Math.round(f.power)), cost: Math.max(0, Math.round(f.cost)),
    cd: Math.max(0, Math.round(f.cd)),
    range: f.range as VehicleSkill["range"], attack_shape: f.attack_shape as VehicleSkill["attack_shape"],
    effects_type: f.effects_type,
  });
  skillEditing.value = -1;
}
function skillParamText(s: VehicleSkill): string {
  if (s.kind === "autopilot") return "特殊：自动驾驶";
  const parts: string[] = [];
  if (s.power) parts.push(`威力 ${s.power}`);
  if (s.atk) parts.push(`附加攻击 ${s.atk}`);
  if (s.cost) parts.push(`耗 ${s.cost}MP`);
  if (s.cd) parts.push(`冷却 ${(s.cd / 10).toFixed(1)}s`);
  parts.push(s.range === "range" ? "远程 4m" : "近战 2m");
  parts.push(s.attack_shape === "cone" ? "扇形" : "圆形");
  return parts.join(" · ");
}

// —— 背包（货舱）物品编辑表单（★ 2026-12-12 对齐系统-背包 BagPanel 全字段：名称/威力/耗MP/冷却/
//    特效类型/距离/形状/buff/等级/耐久/被动属性/被动数值/数量/属性特效/描述；
//    属性走 sys_item_meta_edit（宿主 itemMeta 按 name 权威覆盖，不动背包 items）；数量走货舱本地）——
const BUFF_TYPES = ["Defense", "Attack", "Sustained_Damage", "Stunning", "Invincible", "Accelerate"] as const;
const BUFF_LABEL: Record<string, string> = {
  Defense: "防御", Attack: "攻击", Sustained_Damage: "持续伤害", Stunning: "晕眩", Invincible: "无敌", Accelerate: "加速",
};
const ATTR_TYPES = ["Defense", "Attack", "Life", "Blue"] as const;
const ATTR_LABEL: Record<string, string> = { Defense: "防御", Attack: "攻击", Life: "生命", Blue: "蓝量" };
const cargoEditing = ref(-1);
const cargoForm = ref({
  name: "", power: 0, cost: 0, cd: 0, type: "heal", range: "melee",
  lv: 1, buff_type: "", durability: -1, attribute_type: "", attribute_value: 0,
  quantity: 1, description: "", effects_type: "", attack_shape: "circle",
});
function startEditCargo(v: VehicleCard, i: number): void {
  if (cargoEditing.value === i) { cargoEditing.value = -1; return; }
  const it = v.cargo[i];
  if (!it) return;
  cargoEditing.value = i;
  // 读现有 itemMeta（全局权威）填表单——保存时 sys_item_meta_edit 按 name 覆盖
  const meta = (props.itemMeta || {})[String(it.name)] || {};
  cargoForm.value = {
    name: String(it.name || ""),
    power: Math.round(Number(meta.power) || 0),
    cost: Math.round(Number(meta.cost) || 0),
    cd: Math.max(0, Math.round(Number(meta.cd) || 0)),
    type: ["atk", "heal", "buff", "attribute"].includes(meta.type) ? meta.type : "heal",
    range: meta.range === "ranged" ? "ranged" : "melee",
    lv: Math.max(1, Math.round(Number(meta.lv) || 1)),
    buff_type: (BUFF_TYPES as readonly string[]).includes(meta.buff_type) ? meta.buff_type : "",
    durability: Math.round(Number(meta.durability ?? -1)),
    attribute_type: (ATTR_TYPES as readonly string[]).includes(meta.attribute_type) ? meta.attribute_type : "",
    attribute_value: Math.round(Number(meta.attribute_value) || 0),
    quantity: Math.max(1, Math.round(Number(it.count) || 1)),
    description: String(meta.description || ""),
    effects_type: String(meta.effects_type || ""),
    attack_shape: meta.attack_shape === "cone" ? "cone" : "circle",
  };
}
function saveCargoMeta(v: VehicleCard, it: { key: string; name: string }): void {
  const f = cargoForm.value;
  // 数量 → 货舱本地（载具权威，不进全局 itemMeta）
  const q = Math.max(1, Math.round(Number(f.quantity) || 1));
  if (q !== Math.round(Number(it.count) || 0)) setCargoCount(v, it.key, q);
  // 属性 → 全局 itemMeta（宿主 sys_item_meta_edit 按 name 权威覆盖，不要求在背包）
  emit("edit-item", it.name, {
    name: f.name.trim() || it.name,
    power: Math.max(0, Math.round(f.power)), cost: Math.max(0, Math.round(f.cost)),
    cd: Math.max(0, Math.round(f.cd)), type: f.type, range: f.range,
    lv: Math.max(1, Math.round(f.lv)), buff_type: f.buff_type,
    durability: Math.round(f.durability),
    attribute_type: f.attribute_type, attribute_value: Math.round(f.attribute_value),
    description: f.description.trim(), effects_type: f.effects_type, attack_shape: f.attack_shape,
  });
  cargoEditing.value = -1;
}
function setCargoCount(v: VehicleCard, key: string, count: number): void { updateVehicleCargoCount(v.id, key, count); }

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
// ★ V3（2026-12-10 用户需求）：图纸打造改**弹框**（可拖动可全屏 + 分页 + 搜索），
//   列表 = AI 生成池 + 已购图纸（合并），每行【详细】【打造】【卖出】。
const poolOpen = ref(false);
const poolItems = computed(() => (Array.isArray(props.bpPool) ? props.bpPool : []));
/** 弹框列表：AI 生成池在前 + 已购图纸在后（已购标记 source=bought，不显示【卖出】） */
const allBlueprints = computed(() => {
  const bought: VehicleBlueprint[] = blueprints.value.map((b) => ({ ...b, source: b.source || "bought" }));
  return [...poolItems.value, ...bought];
});
const poolBusy = computed(() => props.bpPoolStatus === "pending");
const COST = VEHICLE_COST;

/** 打开图纸弹框：确保池子是最新的；若有「生成中」的条目则开轮询看逐条推进 */
async function openPoolModal(): Promise<void> {
  poolOpen.value = true;
  await loadBpPool();
  if (poolItems.value.some((b) => bpStatusOf(b) === "generating")) startBpPoolWatch();
}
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
            <div class="vhp__name">{{ v.name }} <span class="vhp__q">{{ qualityStars(v.quality) }}</span> <span class="vhp__lv">Lv.{{ v.level }}</span>
              <!-- ★ 2026-12-12 重铸形象进行中标记（用户要求：点击重铸后载具列表对应载具显示「重铸中」） -->
              <span v-if="reforgeBusyId === v.id" class="vhp__reforging">🎨 重铸中</span>
            </div>
            <div class="vhp__kind">{{ v.kind }}｜{{ v.desc || "—" }}</div>
          </div>
          <span class="vhp__state" :style="{ color: stateOf(v).color }">{{ stateOf(v).text }}</span>
          <span v-if="ridingTag(v)" class="vhp__tag">{{ ridingTag(v) }}</span>
          <span v-else-if="v.summoned" class="vhp__tag vhp__tag--dim">已召唤</span>
        </div>
        <div class="vhp__bars">
          <span class="vhp__baritem">HP<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: (v.hpMax ? (v.hp / v.hpMax) * 100 : 0) + '%', background: '#7ed07e' }"></div></div>{{ v.hp }}/{{ v.hpMax }}</span>
          <span class="vhp__baritem">油<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.fuel + '%', background: v.fuel < 25 ? '#ff7a7a' : '#5a9bff' }"></div></div>{{ v.fuel }}%</span>
          <span class="vhp__baritem">耐久<div class="vhp__bar"><div class="vhp__bar-in" :style="{ width: v.durability + '%', background: v.durability < 30 ? 'var(--cd-gold-hi)' : '#7ed07e' }"></div></div>{{ v.durability }}%</span>
        </div>
        <div class="vhp__row"><span class="vhp__k">攻/防</span><span>{{ v.atk }} / {{ v.def }}</span><span class="vhp__k">载重</span><span>{{ v.cargo.reduce((n, it) => n + it.count, 0) }}/{{ v.cargoCap }}</span></div>
        <div v-if="v.skills.length" class="vhp__row"><span class="vhp__k">技能</span><span class="vhp__skills">{{ v.skills.map((s) => s.name).join("、") }}</span></div>
        <div class="vhp__btns">
          <button class="vhp__btn" :class="{ 'vhp__btn--on': spaceFor === v.id }" @click="spaceFor = spaceFor === v.id ? '' : v.id">🚪 内部空间</button>
          <button v-if="!v.summoned" class="vhp__btn" :disabled="stateOf(v) === 'broken'" @click="emit('summon', v.id)">🚗 召唤</button>
          <button v-else class="vhp__btn" :disabled="ridingId === v.id" @click="emit('desummon', v.id)">收回</button>
          <button class="vhp__btn" :class="{ 'vhp__btn--on': cardOpenFor === v.id }" @click="openCard(v.id)">📋 参数卡</button>
          <button class="vhp__btn" @click="emit('sell', v.id)">💰 卖出</button>
          <button class="vhp__btn" :class="{ 'vhp__btn--on': upgradeFor === v.id }" @click="openUpgrade(v.id)">🔧 升级</button>
          <button class="vhp__btn" @click="emit('gift', v.id)">🎁 赠送</button>
        </div>
        <!-- ★ 空间副本：四个舱室按载具卡派生（驾驶舱恒有 / 存储仓看载重 / 乘客仓看编制或载重 / 活动仓看改装技能） -->
        <div v-if="spaceFor === v.id" class="vhp__row vhp__spaces">
          <span class="vhp__k">舱室</span>
          <button class="vhp__btn" @click="emit('enter-space', v.id, 'cockpit')">🛞 驾驶舱</button>
          <button v-if="(v.cargoCap || 0) > 0" class="vhp__btn" @click="emit('enter-space', v.id, 'cargo')">📦 存储仓</button>
          <button v-if="(v.passengersPerm || []).length > 0 || (v.cargoCap || 0) >= 5" class="vhp__btn" @click="emit('enter-space', v.id, 'passenger')">💺 乘客仓</button>
          <button v-if="(v.skills || []).length > 0" class="vhp__btn" @click="emit('enter-space', v.id, 'activity')">🛋 活动仓</button>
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
        <!-- ★ V3（2026-12-10）：图纸打造改为弹框（可拖动可全屏 + 分页 + 搜索） -->
        <button class="vhp__btn vhp__btn--pool" @click="openPoolModal">
          📜 图纸打造（{{ allBlueprints.length }}）
        </button>
      </div>
    </template>

    <!-- ★ V3（2026-12-10 用户需求 1）：图纸打造弹框（可拖动可全屏 / 分页 / 搜索 / 实体图 / 详细·打造·卖出） -->
    <BlueprintModal
      v-if="poolOpen"
      :items="allBlueprints"
      :gen-busy="poolBusy"
      :error="bpPoolError || ''"
      :gold="gold"
      :craft-cost="COST.craft"
      :sell-price="VEHICLE_BP_SELL_PRICE"
      :img-busy-id="bpImgBusyId || ''"
      @close="poolOpen = false"
      @gen="emit('gen-pool')"
      @craft="(id: string) => emit('craft-pool', id)"
      @sell="(id: string) => emit('sell-blueprint', id)"
      @regen="(id: string) => emit('regen-blueprint', id)"
      @genimg="(id: string) => emit('bp-gen-image', id)"
      @edit="(id: string, n: string, d: string) => emit('edit-blueprint', id, n, d)"
    />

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
          <span class="vhp__upd">重新生成这辆车的实体形象（预选 / AI 生成 / 我的生成）</span>
          <!-- ★ 2026-12-12：重铸改独立弹窗（与角色实体形象同构：预选形象 / AI 生成 / 我的生成） -->
          <button class="vhp__btn" :disabled="gold < COST.reforge" @click="openReforgeModal(upgradeCard.id)">🎨 重铸形象 {{ COST.reforge }} 金</button>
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

    <!-- ★ 2026-12-12 重铸形象独立弹窗（与角色实体形象 AppearanceModal 完全同构：
         预选形象 / AI 生成 / 我的生成 三页签）。旧的「参考图选择层」已并入此弹窗。 -->
    <VehicleAppearanceModal
      :open="reforgeOpen"
      :target-id="reforgeTargetId"
      :targets="reforgeTargets"
      :gallery="gallery || []"
      :busy-action="spriteBusyAction || ''"
      :gen="spriteGen || null"
      @close="reforgeOpen = false"
      @pick-target="(id: string) => { reforgeTargetId = id; }"
      @bind-preset="(id: string, p: string) => emit('reforge-bind-preset', id, p)"
      @bind-gallery="(id: string, sid: string, img: string, meta?: any) => emit('reforge-bind-gallery', id, sid, img, meta)"
      @upload-bind="(id: string, u: string) => emit('reforge-upload-bind', id, u)"
      @generate="(id: string, p: string, refs: string[], mm?: string) => emit('reforge-generate', id, p, refs, mm)"
      @generate-program="(id: string, p: string) => emit('reforge-generate-program', id, p)"
      @delete="(sid: string) => emit('reforge-delete', sid)"
      @flip="(sid: string, u: string) => emit('reforge-flip', sid, u)"
      @clear="emit('reforge-clear')"
    />

    <!-- ★ 2026-12-12 载具参数卡弹窗（用户需求：顶部「🎒 背包」「⚡ 技能」页签；属性总览+改技能/物品属性）
         ※ 此块曾整块缺失导致「📋 参数卡」点击无反应（script/CSS 在、模板不在）——补回 -->
    <div v-if="cardVehicle" class="vhp__modal" :class="{ 'vhp__modal--fs': cardFs }">
      <div class="vhp__modal__head">
        <span class="vhp__modal__t">📋 参数卡 · {{ cardVehicle.name }}（{{ qualityStars(cardVehicle.quality) }} Lv.{{ cardVehicle.level }}）</span>
        <button class="vhp__mini" :title="cardFs ? '退出全屏' : '全屏查看'" @click="cardFs = !cardFs">{{ cardFs ? '⤡ 退出全屏' : '⛶ 全屏' }}</button>
        <button class="vhp__mini" @click="cardOpenFor = null">✕ 关闭</button>
      </div>
      <div class="vhp__cardtabs">
        <button class="vhp__cardtab" :class="{ 'vhp__cardtab--on': cardTab === 'skill' }" @click="cardTab = 'skill'">⚡ 技能</button>
        <button class="vhp__cardtab" :class="{ 'vhp__cardtab--on': cardTab === 'bag' }" @click="cardTab = 'bag'">🎒 背包</button>
      </div>
      <div class="vhp__modal__body">
        <!-- 属性总览（速度口径：载具 25 km/h vs 角色 10 km/h，用户 2026-12-12 定） -->
        <div class="vhp__statgrid">
          <span>HP {{ cardVehicle.hp }}/{{ cardVehicle.hpMax }}</span>
          <span>MP {{ cardVehicle.mp }}/{{ cardVehicle.mpMax }}</span>
          <span>攻/防 {{ cardVehicle.atk }}/{{ cardVehicle.def }}</span>
          <span>载重 {{ cardVehicle.cargo.reduce((n, it) => n + it.count, 0) }}/{{ cardVehicle.cargoCap }}</span>
          <span>油 {{ cardVehicle.fuel }}%</span>
          <span>耐久 {{ cardVehicle.durability }}%</span>
          <span class="vhp__statgrid--hl">速度 {{ VEH_SPEED_KMH }} km/h（角色基础 10 km/h，快 15 km）</span>
        </div>

        <!-- ⚡ 技能页：列表 + 内联编辑（name/desc/power/cost/cd/range/attack_shape，车库权威） -->
        <template v-if="cardTab === 'skill'">
          <div v-if="!cardVehicle.skills.length" class="vhp__empty">这辆车还没有技能（升级弹窗里可随机技能）</div>
          <div v-for="(sk, i) in cardVehicle.skills" :key="i" class="vhp__upsec">
            <div class="vhp__cargorow">
              <span class="vhp__upt">{{ sk.name }}</span>
              <span class="vhp__upd">{{ skillParamText(sk) }}</span>
              <button class="vhp__mini" style="margin-left: auto" @click="startEditSkill(cardVehicle, i)">{{ skillEditing === i ? "收起" : "✏️ 编辑" }}</button>
            </div>
            <span v-if="sk.desc" class="vhp__upd">{{ sk.desc }}</span>
            <div v-if="skillEditing === i" class="vhp__skedit">
              <label>名称<input v-model="skillForm.name" maxlength="10" /></label>
              <label>描述<input v-model="skillForm.desc" maxlength="30" /></label>
              <label>威力<input v-model.number="skillForm.power" type="number" min="0" /></label>
              <label>耗 MP<input v-model.number="skillForm.cost" type="number" min="0" /></label>
              <label>冷却（tick，10=1秒）<input v-model.number="skillForm.cd" type="number" min="0" /></label>
              <label>射程
                <select v-model="skillForm.range">
                  <option value="melee">近战 2m</option>
                  <option value="range">远程 4m</option>
                </select>
              </label>
              <label>形状
                <select v-model="skillForm.attack_shape">
                  <option value="circle">圆形</option>
                  <option value="cone">扇形</option>
                </select>
              </label>
              <label>属性特效
                <EffectTypeSelect v-model="skillForm.effects_type" />
              </label>
              <div class="vhp__skedit--wide" style="display:flex; gap:6px; justify-content:flex-end">
                <button class="vhp__mini" @click="skillEditing = -1">取消</button>
                <button class="vhp__btn" @click="saveSkill(cardVehicle, i)">💾 保存</button>
              </div>
            </div>
          </div>
        </template>

        <!-- 🎒 背包页：货舱物品 + 数量调整 + 取出 + 属性编辑（sys_item_edit 全局权威） -->
        <template v-else>
          <div v-if="!cardVehicle.cargo.length" class="vhp__empty">货舱是空的（升级弹窗里可从背包存入）</div>
          <div v-for="(it, i) in cardVehicle.cargo" :key="it.key" class="vhp__upsec">
            <div class="vhp__cargorow">
              <span class="vhp__cargoitem">{{ it.icon || "📦" }} {{ it.name }} ×{{ it.count }}</span>
              <button class="vhp__mini" title="减一个" @click="setCargoCount(cardVehicle, it.key, it.count - 1)">−</button>
              <button class="vhp__mini" title="加一个" @click="setCargoCount(cardVehicle, it.key, it.count + 1)">＋</button>
              <button class="vhp__mini" @click="emit('take-item', cardVehicle.id, it.key)">取出</button>
              <button class="vhp__mini" style="margin-left: auto" @click="startEditCargo(cardVehicle, i)">{{ cargoEditing === i ? "收起" : "✏️ 改属性" }}</button>
            </div>
            <div v-if="cargoEditing === i" class="vhp__skedit">
              <label>名称<input v-model="cargoForm.name" maxlength="20" /></label>
              <label>威力<input v-model.number="cargoForm.power" type="number" min="0" /></label>
              <label>消耗MP<input v-model.number="cargoForm.cost" type="number" min="0" /></label>
              <label>冷却(tick)<input v-model.number="cargoForm.cd" type="number" min="0" /></label>
              <label>特效类型
                <select v-model="cargoForm.type">
                  <option value="atk">攻击 (atk)</option>
                  <option value="heal">治疗 (heal)</option>
                  <option value="buff">强化 (buff)</option>
                  <option value="attribute">属性 (attribute)</option>
                </select>
              </label>
              <label v-if="cargoForm.type === 'atk'">距离
                <select v-model="cargoForm.range">
                  <option value="melee">近战·2米（冲斩特效）</option>
                  <option value="ranged">远程·4米（火球特效）</option>
                </select>
              </label>
              <label v-if="cargoForm.type === 'atk'">攻击形状
                <select v-model="cargoForm.attack_shape">
                  <option value="circle">圆形（周围一圈）</option>
                  <option value="cone">朝向扇形（只打面前）</option>
                </select>
              </label>
              <label v-if="cargoForm.type === 'buff'">buff 类型
                <select v-model="cargoForm.buff_type">
                  <option value="">无</option>
                  <option v-for="b in BUFF_TYPES" :key="b" :value="b">{{ BUFF_LABEL[b] }}（{{ b }}）</option>
                </select>
              </label>
              <label>等级 lv<input v-model.number="cargoForm.lv" type="number" min="1" /></label>
              <label>耐久 durability<input v-model.number="cargoForm.durability" type="number" min="-1" />（-1 永久）</label>
              <label>被动属性 attribute_type
                <select v-model="cargoForm.attribute_type">
                  <option value="">无</option>
                  <option v-for="a in ATTR_TYPES" :key="a" :value="a">{{ ATTR_LABEL[a] }}（{{ a }}）</option>
                </select>
              </label>
              <label>被动数值 attribute_value<input v-model.number="cargoForm.attribute_value" type="number" /></label>
              <label>数量 quantity<input v-model.number="cargoForm.quantity" type="number" min="1" /></label>
              <label>属性特效
                <EffectTypeSelect v-model="cargoForm.effects_type" />
              </label>
              <label style="grid-column: 1 / -1">描述 description<input v-model="cargoForm.description" maxlength="60" placeholder="保留参数卡原注记，可改写" /></label>
              <div class="vhp__skedit--wide" style="display:flex; gap:6px; justify-content:flex-end">
                <button class="vhp__mini" @click="cargoEditing = -1">取消</button>
                <button class="vhp__btn" @click="saveCargoMeta(cardVehicle, it)">💾 保存（全局生效）</button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vhp { display: flex; flex-direction: column; gap: 8px; }
.vhp__subs { display: flex; gap: 6px; align-items: center; }
.vhp__sub { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.15); background: rgba(255,255,255,0.05); color: #cfd8e3; font-size: 12px; cursor: pointer; }
.vhp__sub--on { background: rgba(47,111,208,0.4); border-color: #5a9bff; color: #eaf3ff; }
.vhp__gold { margin-left: auto; color: var(--cd-gold-hi); font-size: 12px; }
.vhp__empty { color: #93a2b3; font-size: 12px; padding: 12px 4px; }
.vhp__card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.vhp__card--ride { border-color: #7ed07e; }
.vhp__head { display: flex; align-items: center; gap: 8px; }
.vhp__thumb { width: 44px; height: 44px; object-fit: contain; border-radius: 6px; background: rgba(0,0,0,0.25); flex: 0 0 auto; }
.vhp__thumb--none { display: flex; align-items: center; justify-content: center; font-size: 20px; }
.vhp__title { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.vhp__name { font-weight: 600; color: #e8eef5; font-size: 13px; }
.vhp__q { color: var(--cd-gold-hi); font-size: 11px; }
.vhp__lv { color: #9fc4ff; font-size: 11px; }
/* ★ 2026-12-12 重铸中徽标 */
.vhp__reforging { color: #ecd2ff; background: rgba(176, 106, 212, 0.3); border: 1px solid #b06ad4; border-radius: 6px; font-size: 10px; padding: 0 5px; margin-left: 5px; }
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
/* ★ 2026-12-12 重铸参考图（对齐角色实体形象 AI 生成） */
.vhp__btn--mini { padding: 2px 8px; font-size: 10px; white-space: nowrap; }
.vhp__refs { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.vhp__ref { position: relative; width: 44px; height: 44px; }
.vhp__ref img { width: 100%; height: 100%; object-fit: cover; border-radius: 5px; background: rgba(0,0,0,0.3); }
.vhp__refx { position: absolute; top: -5px; right: -5px; width: 16px; height: 16px; border-radius: 50%; border: none; background: #c0392b; color: #fff; font-size: 10px; line-height: 16px; padding: 0; cursor: pointer; }
.vhp__refcount { color: #93a2b3; font-size: 10px; }
.vhp__refpick { position: fixed; inset: 0; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; z-index: 4300; }
.vhp__refpickbox { width: 460px; max-width: 92vw; max-height: 70vh; overflow-y: auto; background: #141a24; border: 1px solid #b06ad4; border-radius: 10px; }
.vhp__refpickhead { display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); color: #ecd2ff; font-size: 12px; font-weight: 600; }
.vhp__refpickbody { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 6px; padding: 10px 12px; }
.vhp__refcell { padding: 0; border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; background: rgba(0,0,0,0.3); cursor: pointer; overflow: hidden; aspect-ratio: 1; }
.vhp__refcell:hover { border-color: #b06ad4; }
.vhp__refcell img { width: 100%; height: 100%; object-fit: contain; display: block; }
.vhp__refcell--none { display: flex; align-items: center; justify-content: center; height: 100%; font-size: 20px; }
.vhp__mini:hover { background: rgba(255,255,255,0.14); }
.vhp__up { border-top: 1px dashed rgba(255,255,255,0.15); padding-top: 6px; display: flex; flex-direction: column; gap: 8px; }
.vhp__upsec { display: flex; flex-direction: column; gap: 4px; background: rgba(0,0,0,0.18); border-radius: 6px; padding: 6px 8px; }
.vhp__upt { color: var(--cd-gold-hi); font-size: 11px; font-weight: 600; }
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
.vhp__btn--pool { border-color: var(--cd-gold-dim); background: rgba(212, 161, 62, 0.18); color: var(--cd-gold-hi); }
.vhp__pool { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; padding: 8px; border: 1px dashed rgba(212, 161, 62, 0.45); border-radius: 8px; background: rgba(0, 0, 0, 0.22); }
.vhp__poolerr { color: #ff9a9a; font-size: 11px; }
.vhp__select--wide { width: 100%; max-width: none; }
.vhp__pooldetail { background: rgba(255, 255, 255, 0.04); border-radius: 6px; padding: 5px 7px; }
.vhp__poolname { color: var(--cd-gold-hi); font-size: 12px; font-weight: 700; }

/* ★ 2026-12-12 载具参数卡：页签 + 属性网格 + 技能/物品编辑表单 */
.vhp__cardtabs { display: flex; gap: 6px; padding: 8px 12px 0; }
.vhp__cardtab { padding: 4px 14px; border-radius: 6px 6px 0 0; border: 1px solid rgba(255,255,255,0.15); border-bottom: none; background: rgba(255,255,255,0.04); color: #cfd8e3; font-size: 12px; cursor: pointer; }
.vhp__cardtab--on { background: rgba(47,111,208,0.4); border-color: #5a9bff; color: #eaf3ff; }
.vhp__statgrid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 4px 10px; font-size: 11px; color: #cfd8e3; }
.vhp__statgrid--hl { color: var(--cd-gold-hi); font-weight: 600; grid-column: 1 / -1; }
.vhp__skedit { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 8px; border: 1px solid rgba(255,255,255,0.12); border-radius: 6px; background: rgba(0,0,0,0.25); }
.vhp__skedit label { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: #93a2b3; }
.vhp__skedit input, .vhp__skedit select { background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.15); border-radius: 4px; color: #e8eef5; font-size: 11px; padding: 3px 6px; }
.vhp__skedit--wide { grid-column: 1 / -1; }
</style>
