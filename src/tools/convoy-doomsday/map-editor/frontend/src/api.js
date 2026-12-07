// 地形路段编辑器后端 API 客户端
// ★ BASE 端口默认 8000；URL 加 ?api=<端口> 可指向其他后端实例（多实例/调试用）
const BASE = (() => {
  const m = /(?:\?|&)api=(\d+)/.exec(window.location.search || '')
  return m ? `http://127.0.0.1:${m[1]}/api` : 'http://127.0.0.1:8010/api'
})()

async function req(path, options = {}) {
  // ★ 默认禁缓存：编辑器读的都是会被外部改写的磁盘文件（地图 JSON / 图集 / dawnlike），
  //   fetch 默认会走 HTTP 缓存 → 存了旧版本却以为没变。
  //   POST 一律绕过缓存（options.cache = 'no-store'）。
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    ...options,
  })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { const e = await res.json(); msg = e.detail || msg } catch {}
    throw new Error(msg)
  }
  if (res.status === 204) return null
  return res.json()
}

export const api = {
  // 地图集
  listCollections: () => req('/collections'),
  getCollection: (name) => req(`/collections/${encodeURIComponent(name)}`),
  createCollection: (name, displayName) => req('/collections', {
    method: 'POST',
    body: JSON.stringify({ name, display_name: displayName }),
  }),
  deleteCollection: (name) => req(`/collections/${encodeURIComponent(name)}`, { method: 'DELETE' }),

  // 地图
  getMap: (coll, map) => req(`/collections/${encodeURIComponent(coll)}/maps/${encodeURIComponent(map)}`),
  saveMap: (coll, map, data) => req(`/collections/${encodeURIComponent(coll)}/maps/${encodeURIComponent(map)}`, {
    method: 'POST', body: JSON.stringify(data),
  }),
  createMap: (coll, name, displayName, width, height) => req(`/collections/${encodeURIComponent(coll)}/maps`, {
    method: 'POST',
    body: JSON.stringify({ name, display_name: displayName, width, height }),
  }),
  deleteMap: (coll, map) => req(`/collections/${encodeURIComponent(coll)}/maps/${encodeURIComponent(map)}`, {
    method: 'DELETE',
  }),

  // 资源（返回 URL，不是 JSON）
  // ★ tilesetUrl 必须带 cache-busting 参数：
  //   图集 PNG 内容会变（补瓦片/贴图替换），但路径固定 → 浏览器按 etag 缓存住旧图集，
  //   编辑器就会用「旧图集 + 新地图数据」渲染 → 新 gid 在旧图集里是空槽 → 棋盘格空洞。
  //   加 ?_=<时间戳> 强制每次重新拉取。
  tilesetUrl: (coll) => `${BASE}/collections/${encodeURIComponent(coll)}/tileset?_=${Date.now()}`,
  dawnlikeUrl: (coll) => `${BASE}/collections/${encodeURIComponent(coll)}/dawnlike?_=${Date.now()}`,
  dawnlike: (coll) => req(`/collections/${encodeURIComponent(coll)}/dawnlike?_=${Date.now()}`),
  // 地图自带图集（插画切片样例）：地图 JSON tilesets[0].image 形如 "../images/terrain-sample/<id>.png"
  mapImageUrl: (coll, imagePath) =>
    `${BASE}/collections/${encodeURIComponent(coll)}/map-image/${imagePath.replace(/^(\.\.\/)+images\//, '')}`,
  // ★ npc_ex（2026-12-07）：故事专属实体清单与形象 png（集合根 npc_ex/ 目录）
  npcExList: (coll) => req(`/collections/${encodeURIComponent(coll)}/npc-ex`),
  npcExUrl: (coll, relPath) =>
    `${BASE}/collections/${encodeURIComponent(coll)}/npc-ex/${String(relPath || '').replace(/^npc_ex\//, '')}?_=${Date.now()}`,
  // ★ V2（2026-12-09）：载具预设形象（插件 ui/images/vehicle_sprites/，plugin-ui 静态路由）
  pluginUiUrl: (path) => `${BASE}/plugin-ui/${String(path || '').replace(/^\/+/, '')}?_=${Date.now()}`,
  // ★ 人物/怪物动画帧清单（换实体形象用；/dawnlike 不含无 description 的人物帧）
  sprites: (coll) => req(`/collections/${encodeURIComponent(coll)}/sprites?_=${Date.now()}`),
  dataSheets: (coll) => req(`/collections/${encodeURIComponent(coll)}/data-sheets?_=${Date.now()}`),

  // ── 路段地形图查看器（convoy-doomsday）：与游戏内同一条链路 ──
  // 地形清单（maps/terrain/ 下的 terrain-list.json + terrain.<id>.json）；清单缺失返回 available=false
  terrains: (coll) => req(`/convoy-terrain/collections/${encodeURIComponent(coll)}/terrains`),
  // 游戏同款路段 meta + 游戏对该段命中的地形（只读提示）
  gameMeta: (coll, seg, sessionId) =>
    req(`/convoy-terrain/game-meta?coll=${encodeURIComponent(coll)}&seg=${seg}&sessionId=${encodeURIComponent(sessionId)}`),
  // 确定性兜底拼装（秒出，不调模型）
  terrainFallback: (spec) => req('/convoy-terrain/fallback', {
    method: 'POST',
    body: JSON.stringify(spec),
  }),
  // 地形 agent（30~120 秒；req 不设超时，由后端的 120s 兜底）
  terrainAgent: (spec) => req('/convoy-terrain/agent', {
    method: 'POST',
    body: JSON.stringify(spec),
  }),
  // 零模型编译：设计单（缺省=该地形默认设计单）→ 游戏内同一份编译器 → 测试图
  terrainCompose: (spec) => req('/convoy-terrain/compose', {
    method: 'POST',
    body: JSON.stringify(spec),
  }),
  // ★ V2（2026-12-08）先原型后生图：图像模型出概念插画 → 切片 43×24 专属图集 → 临时样例图（生图 30~180s）
  terrainPrototype: (spec) => req('/convoy-terrain/prototype', {
    method: 'POST',
    body: JSON.stringify(spec),
  }),
  // 把 agent 生成的测试图另存为样例地图（maps/terrain-sample/<地形id>.json，旧版进 bak）
  saveSample: (coll, terrainId, tiled, note = '', name = '') => req('/convoy-terrain/save-sample', {
    method: 'POST',
    body: JSON.stringify({ coll, terrainId, tiled, note, name }),
  }),
  // 可选的文本模型（不含 API Key）+ 当前绑定的地形模型
  terrainModels: () => req('/convoy-terrain/models'),
  // 游戏内预置天空图（返回 URL，不是 JSON；day / dusk / night / wasteland）
  terrainSkyUrl: (key) => `${BASE}/convoy-terrain/sky/${key}`,

  // dev-host（--conn 拟真宿主预览）
  devhostStart: (coll) => req(`/devhost/start?name=${encodeURIComponent(coll)}`, { method: 'POST' }),
  devhostStatus: () => req('/devhost/status'),
  devhostStop: () => req('/devhost/stop', { method: 'POST' }),

  // Tile Style Change
  generateTile: (data) => req('/tile-style/generate', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  // 素材集（compiled_tileset_32x32）
  listMaterials: () => req('/tile-style/materials'),
  getMaterialMeta: (name) => req(`/tile-style/materials/${encodeURIComponent(name)}/meta`),
  getMaterialTilesetUrl: (name) => `${BASE}/tile-style/materials/${encodeURIComponent(name)}/tileset`,

  // 覆盖落盘
  saveOverride: (data) => req('/tile-style/override', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  // 重置某格到覆盖前（后端从 overrides/originals 存档恢复 + 删 styleOverrides 条目）
  resetTile: (data) => req('/tile-style/reset', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  // ── 系列换皮（tile-style-change v2：以对象/系列为单位）──
  listSeries: (material) => req(`/tile-style/series?material=${encodeURIComponent(material)}`),
  suggestSeries: (material, message) => req('/tile-style/series/suggest', {
    method: 'POST', body: JSON.stringify({ material, message }),
  }),
  recolorSeries: (material, group, palettes) => req('/tile-style/series/recolor', {
    method: 'POST', body: JSON.stringify({ material, group, palettes }),
  }),
  applySeries: (material, group, tiles) => req('/tile-style/series/apply', {
    method: 'POST', body: JSON.stringify({ material, group, tiles }),
  }),
  revertSeries: (material, group) => req('/tile-style/series/revert', {
    method: 'POST', body: JSON.stringify({ material, group }),
  }),
  seriesPreview: (material, group) => req('/tile-style/series/preview', {
    method: 'POST', body: JSON.stringify({ material, group }),
  }),

  // ── AI 模型配置（复刻 app t_config + 槽位绑定）──
  listModels: (type) => req(`/ai/models${type ? `?type=${encodeURIComponent(type)}` : ''}`),
  addModel: (data) => req('/ai/models', { method: 'POST', body: JSON.stringify(data) }),
  updateModel: (id, data) => req(`/ai/models/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteModel: (id) => req(`/ai/models/${id}`, { method: 'DELETE' }),
  getBindings: () => req('/ai/bindings'),
  bindSlot: (slot, configId) => req('/ai/bindings', {
    method: 'POST', body: JSON.stringify({ slot, configId }),
  }),
  testModel: (data) => req('/ai/test', { method: 'POST', body: JSON.stringify(data) }),

  // ── 背景分离模型（复刻 app localAvatarMatting）──
  listMattingModels: () => req('/matting/models'),
  getMattingStatus: (data) => req('/matting/status', {
    method: 'POST', body: JSON.stringify(data || {}),
  }),
  installMatting: (data) => req('/matting/install', {
    method: 'POST', body: JSON.stringify(data || {}),
  }),
  runMatting: (data) => req('/matting/run', {
    method: 'POST', body: JSON.stringify(data),
  }),
}