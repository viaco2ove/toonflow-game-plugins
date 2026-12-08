# pipeline.md — 样例地图结构契约与接入细节

## 1. 样例 JSON 结构契约（slice_terrain_sample.py 产物）

```jsonc
{
  "type": "map", "version": "1.10", "tiledversion": "1.10.2",
  "orientation": "orthogonal", "renderorder": "right-down", "infinite": false,
  "width": <cols>, "height": <rows>,          // = 插画 / 32 的格数，rows ≥ 20
  "tilewidth": 32, "tileheight": 32,
  "name": "<地形名>样例",
  "theme": "convoy",
  "narration": "<terrain.<id>.json 的 desc>",
  "notes": "地形样例图（terrain-sample，插画切片）：对应地形说明 terrain/terrain.<id>.json（<地形名>）。图集 = maps/images/terrain-sample/<id>.png（每格 = 插画对应位置）。",
  "tilesets": [{
    "firstgid": 1,
    "image": "../images/terrain-sample/<id>.png",   // ★ 相对 maps/ 目录；渲染层剥 "../" 前缀后按
                                                    //   maps/images/<path> 解析（后端 map-image 路由 / bundle key）
    "imagewidth": <w>, "imageheight": <h>, "columns": <cols>
  }],
  "layers": [
    { "type": "tilelayer", "name": "Ground", "width": <cols>, "height": <rows>,
      "data": [1 + r*cols + c, ...] },              // 每格 = 插画对应位置，firstgid=1
    { "type": "tilelayer", "name": "Props",  "data": [0, ...] },
    { "type": "objectgroup", "name": "Actors", "objects": [
        // 出生点(2, mid) / LEVEL_TRANSITION(cols-2, mid, portalID=convoySeg1)
        // 宝箱×2 / 拾荒物×2（entity_type/pickup_item 属性齐全，y=(row+1)*32）
    ] }
  ]
}
```

白名单拼贴工艺（gen_terrain_sample_v2.py）结构相同，差异只有两点：
`tilesets` 用 `[{"firstgid":1,"source":"../compiled_dawnlike.json"}]`（公共图集），
Ground/Props 的 gid 全部来自 terrain.<id>.json 的 palette。

## 2. 渲染支持（两边都已落地，改渲染时别破坏）

### 编辑器（map-editor/frontend）

- `selectMap()`：检测 `tilesets[0].image` → `api.mapImageUrl(coll, path)`（剥 `^(\.\./)+images/` 前缀）
  → 后端 `GET /api/collections/<name>/map-image/<path>`（serve `maps/images/**`，禁缓存）
  → 存 `mapTileset` ref
- `render()`：tilelayer 用 `activeTileset = mapTileset.loaded ? mapTileset : 全局图集`；
  对象 sprite 恒用全局图集（宝箱 58 / 出口 7905 等 gid 在 dawnlike 里）
- 游戏视角（地形查看器与样例视图共用 `renderGameView`）：样例模式下
  `tilesetImg = mapTileset.img`、行带参考线关闭（39 行样例与 20 行行带约定不匹配）
- 「背景图」开关：`renderSegmentFrame({showBackground:false, sampleImg, sampleRows})` →
  整幅画样例插画（行 0~4 映射上半屏、行 4~end 映射下半屏）；无样例时暗底提示

### 游戏（plugins/convoy-doomsday）

- `App.vue ensureSampleTileset(tiledRaw)`：解析 `tilesets[0].image` →
  bundle `getStoryMapEntry("maps/<rel>")`（Uint8Array → blob）或 dev fetch `/story-data/.../maps/<rel>`
  → Image；`onload` 里 `invalidateBake()` + `sampleTilesetRev++`（就绪前公共图集顶位，就绪后重烘）
- `bakeTiledMap(tiledRaw, levelName, sampleTilesetFor(tiledRaw) ?? SHEET_TILESET.img)`
  （render 主循环与 drawMinimap 两处调用点都已切换）
- 实体 sprite 恒用公共图集（对象 gid 与样例无关）

### 读取路径（样例 JSON 本体）

`convoySegment.ts readTerrainFile()`：bundle `maps/terrain-sample/<file>` 优先，
dev fetch `/story-data/convoy-doomsday/map_design/<story>/maps/terrain-sample/<file>` 退路。
部署机旧 tbg（文件在 maps/ 顶层）由双路径回退兼容——改读取逻辑时保持双路径。

## 3. 游戏内「样例图概率」机制

- 位置：`requestSegmentTerrain()`（convoySegment.ts）发 `ai_generate_segment_terrain` 之前
- 概率：pluginData `convoy_settings.sampleRate`（0~1，默认 0.5），module 级缓存；
  设置 UI 在 SystemPanel「设置 → 🛣 路段生成」滑杆；`getSampleRate()/setSampleRate()` 导出
- 命中流程：`readTerrainFile("terrain-sample/<terrainId>.json")` →
  `fitSampleLayer`（取中间 20 行 + 横向按段宽循环平铺，段宽 110~149 vs 样例 58）→
  直接替换拼装结果的 Ground/Props data（**不过 ALLOWED_GIDS 白名单**——样例是可信本地数据，
  gid 指向专属图集）→ `registerStoryMapFile` → return，不调 agent
- 调试探针：`window.__forceSample = true`（强制样例）/ `false`（强制 agent）/ undefined（按概率）
- 失败链：无样例 / 结构不符 / 掷骰未命中 → 原样调 terrain agent；agent 失败 → 兜底拼装

## 4. 坑清单（实测踩过）

| 坑 | 后果 | 正确做法 |
|---|---|---|
| 图集存原图而非缩放图 | gid 网格错位 → 斜向黑块阵列 | `img.save()` 缩放结果；落盘后核对 `size[0]/32 == columns` |
| 公共图集空白格不够硬烘 | 末世 970 空白 < 2320 片，中途崩 | 走专属图集；烘公共图集仅在空白格足够时考虑 |
| 只写 workshops 不写 vue/public | dev（?story=）fetch 404，样例概率静默失效 | 切片工具自动双写；手工同步也两处都放 |
| 改 entry.ts 不重启 dev-host | 游戏内永远旧代码（node 内存缓存） | `npm run debug:conn` 重启 3000 |
| terrain-sample 条目被当可删地图 | 样例被误删 | 后端已允许其保存/删除（是真地图），但删除前确认非手滑；误删从 maps/bak/terrain-sample/ 恢复 |
| 39 行样例直接套 20 行行带参考线 | 行带位置全错 | 样例视图参考线关闭（已实现） |
| 契约字段改名（Ground/Props/image 前缀） | 编辑器/游戏识别不出自带图集 | 动契约前同步改：slice 脚本、编辑器 mapImageUrl/activeTileset、游戏 ensureSampleTileset |
