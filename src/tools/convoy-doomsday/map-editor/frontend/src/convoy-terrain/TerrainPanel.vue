<template>
  <div class="panel-section tp">
    <div class="panel-title tp-title">
      🏔 路段地形
      <span class="tp-count">{{ terrains.length }} 种</span>
      <a class="tp-link" @click="$emit('open-list')" title="查看 maps/terrain-list.json（画布行带 / 命中规则）">清单</a>
    </div>

    <!-- 地形：点一个即出兜底拼装 -->
    <div class="tp-chips">
      <button
        v-for="t in terrains" :key="t.id"
        class="palette-cat-btn" :class="{ active: t.id === terrainId }"
        :title="t.blurb" @click="showTerrain(t.id)"
      >{{ t.name }}</button>
    </div>

    <!-- 选中地形的模板信息（terrain.<id>.json 原文要点） -->
    <template v-if="current">
      <div class="tp-desc">{{ current.ref?.desc || current.blurb }}</div>
      <div class="tp-line">
        <span class="tp-k">调色板</span>
        <span class="tp-swatches">
          <i
            v-for="p in palette" :key="p.key"
            :title="`${p.key}  gid ${p.gid}`" :style="swatchStyle(p.gid)"
          ></i>
        </span>
      </div>
      <details class="tp-more">
        <summary>可走带 / 规则 / 提示线索（原文）</summary>
        <div class="tp-kv"><span class="tp-k">walkband</span><div>{{ current.ref?.walkband }}</div></div>
        <ul class="tp-rules">
          <li v-for="(r, i) in current.ref?.rules || []" :key="i">{{ r }}</li>
        </ul>
        <div class="tp-kv"><span class="tp-k">promptHints</span><div>{{ current.ref?.promptHints }}</div></div>
        <div class="tp-kv"><span class="tp-k">match</span><code>{{ matchText(current.match) }}</code></div>
      </details>
    </template>
    <div v-else class="tp-hint">点上方地形，或左侧列表里带 🏔 的地形，开始查看。</div>

    <!-- 路段参数 -->
    <div class="tp-sub">路段参数</div>
    <div class="tp-line">
      <label class="tp-radio" title="按 故事 + 会话 + 段号 推导种子，用游戏内同一套拼装代码复现该段的 meta">
        <input type="radio" value="game" v-model="form.metaSource" />游戏同款
      </label>
      <label class="tp-radio" title="手动填场景类型 / 天气 / 时段 / 风险">
        <input type="radio" value="custom" v-model="form.metaSource" />自定义
      </label>
    </div>

    <template v-if="form.metaSource === 'game'">
      <div class="tp-line">
        <span class="tp-k">路段号</span>
        <input type="number" v-model.number="form.seg" min="0" max="9999" style="width:62px" />
        <span class="tp-k">会话</span>
        <input type="text" v-model="form.sessionId" placeholder="default" style="width:82px" title="游戏内 session_id（derive_seed 的一个维度）；不同会话同一段号的种子不同" />
      </div>
      <div class="tp-gamepick" v-if="gamePick">
        游戏对这段命中：<b>{{ gamePick.name }}</b><span v-if="gamePickHow !== 'match'" class="tp-dim">（清单未命中 → 兜底地形）</span>
        <a v-if="gamePick.id !== terrainId" class="tp-link" @click="showTerrain(gamePick.id)">改看它</a>
      </div>
    </template>

    <template v-else>
      <div class="tp-line">
        <span class="tp-k">场景</span>
        <input type="text" v-model="form.custom.type" placeholder="如：废土公路" style="flex:1" />
      </div>
      <div class="tp-line">
        <span class="tp-k">天气</span>
        <input type="text" v-model="form.custom.weather" class="tp-grow" />
        <span class="tp-k">时段</span>
        <input type="text" v-model="form.custom.time" class="tp-grow" />
        <select v-model="form.custom.risk" class="tp-grow" style="flex:1.5" title="风险等级 risk：安全段 safe = 路边 NPC + 宝箱；危险段 danger = 进段即刷怪">
          <option value="safe" title="safe">安全段</option>
          <option value="danger" title="danger">危险段</option>
        </select>
      </div>
      <input type="text" v-model="form.custom.narration" placeholder="叙事（可选，会进 agent 提示词）" style="width:100%" />
      <div class="tp-line">
        <span class="tp-k">敌人数</span>
        <input type="number" v-model.number="form.custom.enemyCount" min="0" max="6" style="width:44px" />
        <span class="tp-k">宝箱数</span>
        <input type="number" v-model.number="form.custom.chestCount" min="0" max="3" style="width:44px" />
      </div>
    </template>

    <!-- 当前这份 meta（两种来源都显示） -->
    <div class="tp-meta" v-if="lastMeta">
      <div>
        <b>{{ lastMeta.type }}</b> · {{ lastMeta.weather }} · {{ lastMeta.time }} ·
        <span :class="{ 'tp-danger': lastMeta.risk === 'danger' }">{{ lastMeta.risk === 'danger' ? '危险段' : '安全段' }}</span>
        <span class="tp-dim"> · {{ ENCOUNTER[lastMeta.encounter] || lastMeta.encounter || '—' }}</span>
      </div>
      <div class="tp-dim" v-if="lastMeta.narration">{{ lastMeta.narration }}</div>
      <div class="tp-dim">
        {{ levelName }} · {{ width }}×{{ height }} 格
        <span v-if="enemies !== null"> · 敌人 {{ enemies }} / 宝箱 {{ chests }}</span>
      </div>
    </div>

    <!-- 生成：agent = 按地形说明生成测试图（不落盘）；满意再「另存为样例图」 -->
    <div class="tp-line tp-actions">
      <button
        class="btn" :class="{ active: active && source === 'fallback' }"
        :disabled="!!busy || !terrainId" @click="showTerrain(terrainId)"
        title="游戏内 buildSegmentTiled 的确定性拼装（秒出，不调模型）。注意：兜底拼装不看地形模板，各种地形长一个样——只当骨架对照"
      >兜底拼装</button>
      <button
        class="btn btn-agent" :class="{ active: active && source === 'agent' }"
        :disabled="!!busy || !terrainId || !modelId" @click="generateAgent(false)"
        title="测试地形说明：调地形 agent 按当前说明生成图块层并合并回拼装结果（与游戏内同一份系统提示词、同一套校验与合并）。约 30~120 秒，结果只上画布不落盘；满意后点「另存为样例图」"
      >🤖 Agent 测试图</button>
      <button
        class="btn btn-agent" :class="{ active: active && source === 'proto' }"
        :disabled="!!busy || !terrainId" @click="generateProto()"
        title="★ V2 先原型后生图：图像模型出 16:9 概念插画 → 切片 43×24 专属图集 → 临时样例图上画布（约 30~180 秒，需 ⚙️ 绑定「原型概念图模型」image 槽位）；满意后输新名另存成新样例"
      >🖼 原型生图</button>
      <button
        class="btn" :disabled="!!busy || !terrainId" @click="generateAgent(true)"
        title="重新调一次模型（同样的参数，结果可能不同）"
      >↻</button>
      <button
        class="btn" :disabled="!!busy || !terrainId" @click="compileSheet()"
        title="零模型：直接拿该地形的默认设计单走程序编译器（与游戏内 L0 同一路径，秒出）。用来核对编译器观感、或作为设计单编辑的起点"
      >📐 默认设计单</button>
    </div>
    <div class="tp-line">
      <span class="tp-k">材质</span>
      <button
        class="palette-cat-btn" :class="{ active: form.material === 'A' }"
        title="像素砖重上色（公共图集）——与样例插画肉眼可辨，游戏内非样例路段同口径"
        @click="switchMaterial('A')"
      >🧱 像素砖</button>
      <button
        class="palette-cat-btn" :class="{ active: form.material === 'B' }"
        title="插画条带（样例插画切片纹理池）——观感接近样例图，仅对比用"
        @click="switchMaterial('B')"
      >🎨 插画条带</button>
    </div>
    <div class="tp-line">
      <span class="tp-k">模型</span>
      <select v-if="models.length" v-model.number="modelId" class="tp-grow" :disabled="!!busy" @change="onModelChange" title="文本模型（建议与游戏内「故事小游戏模型」用同一个，看到的就是游戏里会生成的东西）">
        <option v-for="m in models" :key="m.id" :value="m.id">{{ m.model }}{{ m.reasoningEffort ? ` · ${m.reasoningEffort}` : '' }}</option>
      </select>
      <span v-else class="tp-hint" style="flex:1">还没有文本模型：点顶栏 ⚙️ 新增「文本大模型」</span>
      <a class="tp-link" @click="loadModels" title="重新读取模型列表">↻</a>
    </div>

    <div class="tp-progress" v-if="busy">
      {{ busy === 'agent' ? `地形 agent 生成中… 已等待 ${busySeconds}s（游戏内超时 120s）` : busy === 'proto' ? `原型生图+切片中… 已等待 ${busySeconds}s（生图约 30~180s）` : '兜底拼装中…' }}
    </div>
    <div class="tp-error" v-if="error">{{ error }}</div>

    <!-- Agent 结果（测试图：只上画布不落盘；满意可另存为样例地图） -->
    <div class="tp-agent" v-if="agent">
      <div>
        🤖 <b>{{ agent.model?.model }}</b>
        <span class="tp-dim">
          · {{ (agent.elapsedMs / 1000).toFixed(1) }}s{{ agent.cached ? ' · 缓存' : '' }}
          · 替换图层 {{ agent.replaced?.length ? agent.replaced.join(' / ') : '无' }}
        </span>
      </div>
      <div class="tp-dim" v-if="agent.note">{{ agent.note }}</div>
      <details class="tp-more" v-if="agent.blueprint">
        <summary>📐 路段设计单（可编辑：改完点「按此设计单重编」，零模型秒出）</summary>
        <textarea class="tp-raw" style="width:100%;min-height:200px" v-model="sheetText" spellcheck="false"></textarea>
        <button class="btn" style="margin-top:4px" :disabled="!!busy" @click="compileEditedSheet">🔧 按此设计单重编</button>
      </details>
      <div class="tp-line" style="margin-top:4px">
        <input
          v-model="sampleName"
          class="tp-grow"
          style="flex:1"
          :placeholder="`另存新名（空=默认 ${terrainId || ''}-时间戳，不覆盖）`"
          title="★ 临时图另存（多样例）：空名=默认「地形id-时间戳」新样例，永不覆盖；输入新名=按你起的名字存（撞名自动加时间戳）。样例登记进 index.json，游戏内同地形随机抽取"
          maxlength="40"
        />
        <button
          class="btn btn-save-sample" style="flex:1"
          :disabled="savingSample || !agent.tiled" @click="saveAsSample"
          title="把当前临时测试图保存为地形样例地图：maps/terrain-sample/<名字或地形id>.json。之后左侧列表点「🎨」即可查看这张样例"
        >{{ savingSample ? '保存中…' : '💾 另存为样例图' }}</button>
      </div>
      <div class="tp-dim">临时预览图：不落盘直到「另存为样例图」。多样例模式（2026-12-12）：空名=默认「地形-时间戳」新样例，**永不覆盖**旧样例；同地形可存任意多个，游戏内按 index.json 随机抽取生效。</div>
      <div v-if="info" class="tp-dim" style="color:#9fd48a">{{ info }}</div>
      <details class="tp-more">
        <summary>模型原始输出（{{ agent.raw?.length ?? 0 }} 字符）</summary>
        <pre class="tp-raw">{{ agent.raw }}</pre>
      </details>
    </div>

    <!-- 显示 -->
    <template v-if="active">
      <div class="tp-line">
        <span class="tp-k">视角</span>
        <button
          class="palette-cat-btn" :class="{ active: mode === 'game' }"
          :title="GAME_VIEW_HINT" @click="$emit('patch-view', { mode: 'game' })"
        >游戏视角</button>
        <button
          class="palette-cat-btn" :class="{ active: mode === 'tiles' }"
          title="按 Tiled 原始图块平铺显示（可缩放 / 平移，适合逐格检查）"
          @click="$emit('patch-view', { mode: 'tiles' })"
        >原始图块</button>
      </div>
      <div class="tp-line">
        <span class="tp-k">图层</span>
        <button
          class="palette-cat-btn" :class="{ active: source === 'fallback' }" :disabled="!fallback"
          title="合并前的确定性兜底拼装" @click="publish('fallback')"
        >兜底</button>
        <button
          class="palette-cat-btn" :class="{ active: source === 'agent' }" :disabled="!agent || agent._proto"
          :title="agent && !agent._proto ? 'agent 图块层 + 拼装器对象层' : '还没有生成 Agent 地形'"
          @click="publish('agent')"
        >Agent</button>
        <button
          class="palette-cat-btn" :class="{ active: source === 'proto' }" :disabled="!agent || !agent._proto"
          :title="agent && agent._proto ? '原型插画切片的专属图集图块层' : '还没跑「🖼 原型生图」'"
          @click="publish('proto')"
        >原型</button>
        <label v-if="mode === 'game'" class="tp-radio tp-guides" title="按地形清单的行带划分画参考线（行带随地图 tiled.layout 采样走，旧图 7-14 可走带…）">
          <input type="checkbox" :checked="showGuides" @change="$emit('patch-view', { showGuides: !showGuides })" />行带线
        </label>
        <label v-if="mode === 'game'" class="tp-radio tp-guides" title="上半屏画背景图（预置天空 / 生图）；关掉后整幅只显示该地形的样例插画（maps/terrain-sample，无样例时提示）">
          <input type="checkbox" :checked="showBackground" @change="$emit('patch-view', { showBackground: !showBackground })" />背景图
        </label>
      </div>
      <div class="tp-hint" v-if="mode === 'game'">{{ GAME_VIEW_HINT }}</div>
    </template>
  </div>
</template>

<script setup>
/**
 * TerrainPanel —— 末日车队「路段地形图」查看面板（右侧栏）
 *
 * 职责：选地形 / 填路段参数 / 触发生成 / 展示结果。画布不归它管 ——
 * 每次拿到结果就 emit('result', payload)，由 App.vue 贴到画布上；
 * 视角 / 图层 / 参考线这类只影响画布的状态也由 App.vue 持有，这里只 emit('patch-view')。
 *
 * 两种来源（都走后端 /api/convoy-terrain/*，与游戏内同一条链路）：
 *   兜底拼装  segmentMap.buildSegmentTiled，秒出；不看地形模板
 *   Agent 地形  convoy-doomsday-terrain：同系统提示词 + 同校验 + 同合并，30~120 秒
 */
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { api } from '../api.js'

const props = defineProps({
  coll: { type: String, default: '' },            // 当前地图集名
  terrains: { type: Array, default: () => [] },   // 地形清单（含 ref 原文）
  active: { type: Boolean, default: false },      // 画布上正在显示路段地形
  terrainId: { type: String, default: null },     // 选中的参考地形
  source: { type: String, default: 'fallback' },  // fallback | agent
  mode: { type: String, default: 'game' },        // game | tiles
  showGuides: { type: Boolean, default: true },
  showBackground: { type: Boolean, default: true },  // 游戏视角上半屏背景图开关；关 = 只看样例插画
  request: { type: Object, default: null },       // { id, n }：左侧列表 / 顶栏请求打开某地形
  tilesetImg: { type: Object, default: null },    // 调色板色块用（图集 Image）
  confirmLeave: { type: Function, default: () => true },  // 顶掉有未保存改动的地图前先问（isDirty 在 App.vue）
})
const emit = defineEmits(['result', 'patch-view', 'open-list', 'sample-saved'])

const ENCOUNTER = { normal: '普通段', shop: '商店', npc: '路边 NPC', fork: '分叉路' }
const GAME_VIEW_HINT = '游戏视角：上半屏 = 预置天空（地平线 50%），下半屏 = 地图行 4~20（行 4 对齐地平线，行 0~3 是天空带不画）。实体为示意；拖动 = 平移，滚轮 = 缩放。'

// ─── 参数（本面板自持）───
const form = reactive({
  seg: 1,
  sessionId: 'default',
  metaSource: 'game',
  // ★ 2026-12-08：材质 A=像素砖（默认）/ B=插画条带；切换后用当前结果源重publish 或直接重跑
  material: 'A',
  custom: { type: '废土', weather: '晴', time: '清晨', risk: 'safe', narration: '', enemyCount: 0, chestCount: 1 },
})

// ─── 结果 ───
const fallback = ref(null)      // 最近一次兜底拼装的返回
const agent = ref(null)         // 最近一次 agent 的返回（含 fallbackTiled）
const sheetText = ref('')       // ★ M4：设计单编辑文本（agent 返回或默认设计单填入）
const gamePick = ref(null)      // 游戏对「当前路段号」实际命中的地形（metaSource=game）
const gamePickHow = ref('')
const error = ref('')
const info = ref('')   // 保存成功等非错误提示
const savingSample = ref(false) // 另存样例图请求进行中

const busy = ref('')            // '' | 'fallback' | 'agent'
const busySeconds = ref(0)
let busyTimer = null

// ─── 模型 ───
const models = ref([])
const modelId = ref(null)

const current = computed(() => props.terrains.find((t) => t.id === props.terrainId) || null)
const palette = computed(() => {
  const p = current.value?.ref?.palette
  if (!p || typeof p !== 'object') return []
  return Object.entries(p).map(([key, gid]) => ({ key, gid: Number(gid) }))
})
// 当前画布上那份结果对应的 meta
const shown = computed(() => ((props.source === 'agent' || props.source === 'proto') && agent.value ? agent.value : fallback.value))
const lastMeta = computed(() => shown.value?.meta || null)
const levelName = computed(() => shown.value?.levelName || '')
const width = computed(() => shown.value?.width ?? '')
const height = computed(() => shown.value?.height ?? '')
const enemies = computed(() => {
  const list = lastMeta.value?.enemies
  if (!Array.isArray(list)) return null
  return list.reduce((n, e) => n + (Number(e.count) || 1), 0)
})
const chests = computed(() => (Array.isArray(lastMeta.value?.chests) ? lastMeta.value.chests.length : null))

const bgUrl = computed(() => (props.coll ? api.tilesetUrl(props.coll) : ''))
function swatchStyle(gid) {
  // 地图数据里的 gid = 图集索引 + firstgid(1)
  const id = Number(gid) - 1
  const cols = props.tilesetImg ? props.tilesetImg.naturalWidth / 32 : 120
  const S = 16
  return {
    backgroundImage: `url(${bgUrl.value})`,
    backgroundSize: `${cols * S}px auto`,
    backgroundPosition: `${-(id % cols) * S}px ${-Math.floor(id / cols) * S}px`,
  }
}
function matchText(match) {
  const parts = []
  if (Array.isArray(match?.typesAny)) parts.push(`场景含：${match.typesAny.join(' / ')}`)
  if (Array.isArray(match?.weatherAny)) parts.push(`天气含：${match.weatherAny.join(' / ')}`)
  if (Array.isArray(match?.riskAny)) parts.push(`风险：${match.riskAny.join(' / ')}`)
  return parts.length ? parts.join('；') : '（无规则 —— 全不命中时的兜底地形）'
}

// ─── 请求 ───
let runSeq = 0   // 请求序号：参数快速变动时，晚回来的旧结果直接丢弃
function body(extra = {}) {
  const c = form.custom
  return {
    coll: props.coll,
    terrainId: props.terrainId,
    seg: Number(form.seg) || 0,
    sessionId: form.sessionId || 'default',
    metaSource: form.metaSource,
    // ★ 2026-12-08：材质开关 A=像素砖（默认，与样例插画肉眼可辨）/ B=插画条带（对比用）
    material: form.material,
    custom: form.metaSource === 'custom'
      ? { ...c, enemyCount: Number(c.enemyCount) || 0, chestCount: Number(c.chestCount) || 0 }
      : undefined,
    ...extra,
  }
}

/** 把某份结果贴上画布 */
function publish(source) {
  const a = agent.value
  if (source === 'agent' && a && !a._proto) {
    emit('result', { ...a, source: 'agent' })
    return
  }
  if (source === 'proto' && a && a._proto) {
    emit('result', { ...a, source: 'proto' })
    return
  }
  const fb = a ? { ...a, tiled: a.fallbackTiled } : fallback.value
  if (fb) emit('result', { ...fb, source: 'fallback' })
}

function startBusy(kind) {
  busy.value = kind
  busySeconds.value = 0
  clearInterval(busyTimer)
  busyTimer = setInterval(() => { busySeconds.value++ }, 1000)
}
function stopBusy() {
  busy.value = ''
  clearInterval(busyTimer)
}

/** 打开某个参考地形：兜底拼装秒出（左侧列表 / 顶栏 / 本面板的地形按钮都走这里） */
async function showTerrain(id) {
  if (!props.coll || !id) return
  if (!props.confirmLeave()) return
  if (props.terrainId !== id) emit('patch-view', { terrainId: id })
  const seq = ++runSeq
  stopBusy()
  startBusy('fallback')
  error.value = ''
  try {
    const data = await api.terrainFallback(body({ terrainId: id }))
    if (seq !== runSeq) return
    fallback.value = data
    agent.value = null          // 换了地形 / 参数：旧的 agent 结果不再对应
    publish('fallback')
  } catch (e) {
    if (seq === runSeq) error.value = e.message
  } finally {
    if (seq === runSeq) stopBusy()
  }
}

/** 调地形 agent（refresh=true 绕过后端缓存重新生成） */
async function generateAgent(refresh) {
  if (!props.coll || !props.terrainId) return
  if (!props.confirmLeave()) return
  const seq = ++runSeq
  startBusy('agent')
  error.value = ''
  try {
    const data = await api.terrainAgent(body({ modelId: modelId.value ?? undefined, refresh: !!refresh }))
    if (seq !== runSeq) return
    agent.value = data
    sheetText.value = JSON.stringify(data.blueprint ?? '', null, 1)
    publish('agent')
  } catch (e) {
    if (seq === runSeq) error.value = e.message   // 画布保持不变（游戏内同样是回落兜底拼装）
  } finally {
    if (seq === runSeq) stopBusy()
  }
}

/** ★ 2026-12-08 材质切换：A 像素砖 / B 插画条带。零模型重编当前结果（agent 有设计单就走 compose），不重调 LLM */
function switchMaterial(m) {
  if (form.material === m) return
  form.material = m
  if (!props.terrainId || !!busy.value) return
  if (props.source === 'agent' && agent.value?.blueprint) compileSheet(agent.value.blueprint)
  else showTerrain(props.terrainId)
}

/** ★ V2（2026-12-08）先原型后生图：图像模型出概念插画 → 后端切片 43×24 专属图集 → 临时样例图上画布 */
async function generateProto() {
  if (!props.coll || !props.terrainId) return
  if (!props.confirmLeave()) return
  const seq = ++runSeq
  startBusy('proto')
  error.value = ''
  try {
    const data = await api.terrainPrototype(body())
    if (seq !== runSeq) return
    agent.value = { ...data, _proto: true }
    sheetText.value = ''
    publish('proto')
  } catch (e) {
    if (seq === runSeq) error.value = e.message
  } finally {
    if (seq === runSeq) stopBusy()
  }
}

/** ★ M4：零模型编译设计单（blueprint 缺省 = 该地形默认设计单，与游戏内 L0 同一路径） */
async function compileSheet(blueprint) {
  if (!props.coll || !props.terrainId) return
  if (!props.confirmLeave()) return
  const seq = ++runSeq
  startBusy('agent')
  error.value = ''
  try {
    const data = await api.terrainCompose(body({ blueprint: blueprint ?? undefined }))
    if (seq !== runSeq) return
    agent.value = data
    sheetText.value = JSON.stringify(data.blueprint ?? '', null, 1)
    publish('agent')
  } catch (e) {
    if (seq === runSeq) error.value = e.message
  } finally {
    if (seq === runSeq) stopBusy()
  }
}

/** 用文本框里改过的设计单重新编译 */
function compileEditedSheet() {
  let bp = null
  try {
    bp = JSON.parse(sheetText.value || 'null')
  } catch (e) {
    error.value = `设计单 JSON 解析失败：${e.message}`
    return
  }
  if (!bp || typeof bp !== 'object' || !bp.road) {
    error.value = '设计单缺 road 字段，不是合法设计单'
    return
  }
  compileSheet(bp)
}

/** 把 agent 临时测试图另存为地形样例地图（多样例：空名=默认「地形id-时间戳」，永不覆盖旧样例） */
const sampleName = ref('')
async function saveAsSample() {
  const a = agent.value
  if (!props.coll || !props.terrainId || !a?.tiled) return
  savingSample.value = true
  error.value = ''
  try {
    const resp = await api.saveSample(props.coll, props.terrainId, a.tiled,
      `由 ${a.model?.model || 'agent'} 生成（${(a.elapsedMs / 1000).toFixed(1)}s），路段 ${a.levelName || ''}`,
      sampleName.value.trim())
    if (resp?.newName) sampleName.value = ''   // 保存成功即清空输入框，下次再用默认名
    if (resp?.samplesCount) info.value = `样例已保存：${resp.name}（该地形现有 ${resp.samplesCount} 个样例，游戏内随机抽取）`
    emit('sample-saved', resp)
  } catch (e) {
    error.value = e.message
  } finally {
    savingSample.value = false
  }
}

// ─── 游戏会命中哪种地形（只读提示）───
let pickSeq = 0
async function refreshPick() {
  const seq = ++pickSeq
  if (form.metaSource !== 'game' || !props.coll) {
    gamePick.value = null
    return
  }
  try {
    const d = await api.gameMeta(props.coll, Number(form.seg) || 0, form.sessionId || 'default')
    if (seq === pickSeq) {
      gamePick.value = d.gamePick
      gamePickHow.value = d.gamePickHow
    }
  } catch (e) {
    if (seq === pickSeq) gamePick.value = null
  }
}

// ─── 模型清单 ───
async function loadModels() {
  try {
    const d = await api.terrainModels()
    models.value = d.models || []
    const bound = models.value.some((m) => m.id === d.boundId) ? d.boundId : (models.value[0]?.id ?? null)
    if (!models.value.some((m) => m.id === modelId.value)) modelId.value = bound
  } catch (e) {
    models.value = []
  }
}
function onModelChange() {
  // 记住选择：下次打开还是它（⚙️ 模型设置 → 功能绑定 里也能看到这个槽位）
  if (modelId.value != null) api.bindSlot('terrainAgentModel', modelId.value).catch(() => {})
}

// ─── 联动 ───
// 参数一变（路段号 / 会话 / 自定义字段）：旧结果全部作废 → 防抖后自动重新兜底拼装
let refreshTimer = null
watch(form, () => {
  if (!props.terrainId || !props.coll) return
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    agent.value = null
    fallback.value = null
    refreshPick()
    showTerrain(props.terrainId)
  }, 250)
}, { deep: true })

// 父组件（左侧列表 / 顶栏）请求打开某地形；immediate：面板可能在请求发出之后才挂载
watch(() => props.request, (r) => { if (r?.id) showTerrain(r.id) }, { immediate: true })

watch(() => props.coll, () => {
  fallback.value = null
  agent.value = null
  gamePick.value = null
  error.value = ''
  loadModels()
})

onMounted(() => { loadModels(); refreshPick() })
onUnmounted(() => clearInterval(busyTimer))

defineExpose({ showTerrain, generateAgent, loadModels })
</script>

<style scoped>
.tp { display: flex; flex-direction: column; gap: 6px; }
.tp-title { display: flex; align-items: center; gap: 6px; }
.tp-count { font-size: 10px; color: var(--dim); }
.tp-link { margin-left: auto; color: #1976d2; cursor: pointer; font-size: 11px; text-decoration: none; }
.tp-link:hover { text-decoration: underline; }
.tp-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.tp-desc { font-size: 11px; line-height: 1.55; color: var(--text); }
.tp-line { display: flex; align-items: center; gap: 6px; }
/* 面板里需要平分剩余宽度的输入框：flex 伸展开 + 允许收缩，才不会顶出面板右缘 */
.tp-line .tp-grow { flex: 1; min-width: 0; width: auto; }
.tp-k { font-size: 10px; color: var(--dim); flex-shrink: 0; }
.tp-dim { color: var(--dim); }
.tp-danger { color: #ef9a9a; }
.tp-hint { font-size: 10px; color: #777; line-height: 1.6; }
.tp-sub { font-size: 10px; color: var(--accent); letter-spacing: 1px; margin-top: 2px; border-top: 1px solid var(--border); padding-top: 6px; }
.tp-radio { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; cursor: pointer; }
.tp-radio input { margin: 0; }
.tp-swatches { display: inline-flex; flex-wrap: wrap; gap: 3px; }
.tp-swatches i {
  display: inline-block; width: 16px; height: 16px;
  border: 1px solid #444; border-radius: 2px; background-repeat: no-repeat; image-rendering: pixelated;
}
.tp-more summary { font-size: 10px; color: #1976d2; cursor: pointer; }
.tp-more > *:not(summary) { margin-top: 4px; font-size: 10px; line-height: 1.6; color: #bbb; }
.tp-kv { display: flex; gap: 6px; }
.tp-kv .tp-k { width: 62px; }
.tp-rules { padding-left: 14px; margin: 4px 0 0 68px; }
.tp-rules li { margin: 0; }
.tp-gamepick { font-size: 10px; color: #bbb; }
.tp-gamepick .tp-link { margin-left: 6px; }
.tp-meta { font-size: 11px; line-height: 1.55; background: #171717; border: 1px solid #262626; border-radius: 3px; padding: 5px 6px; }
.tp-actions .btn { padding: 3px 8px; font-size: 11px; }
.btn-agent { border-color: #6d4c8a; }
.btn-agent:hover:not(:disabled) { border-color: #b39ddb; color: #d1c4e9; }
.btn-agent.active { background: #7e57c2; border-color: #7e57c2; color: #fff; }
.btn-save-sample { border-color: #8a6d3b; }
.btn-save-sample:hover:not(:disabled) { border-color: #f0c987; color: #f0c987; }
.tp-progress { font-size: 11px; color: var(--accent); }
.tp-error {
  font-size: 10px; line-height: 1.55; color: #ffcdd2; background: #3a1a1a;
  border: 1px solid #7a2e2e; border-radius: 3px; padding: 5px 6px;
  white-space: pre-wrap; word-break: break-all; max-height: 150px; overflow-y: auto;
}
.tp-agent { font-size: 11px; line-height: 1.55; background: #1b1725; border: 1px solid #3a2f52; border-radius: 3px; padding: 5px 6px; }
.tp-raw {
  margin: 4px 0 0; padding: 6px; max-height: 160px; overflow: auto;
  background: #0d0d0d; border: 1px solid #333; border-radius: 3px;
  font-size: 10px; line-height: 1.5; white-space: pre-wrap; word-break: break-all; color: #c5e1a5;
}
.tp-guides { margin-left: auto; }
</style>
