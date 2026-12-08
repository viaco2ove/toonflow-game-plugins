# 地形路段编辑器 v0.3 — Python (FastAPI) + Vue 3

> 日期：2026-10-10
> 路径：`src/tools/convoy-doomsday/map-editor/`

## 架构

```
┌─────────────────────────────────┐    HTTP/JSON    ┌─────────────────────────┐
│  Frontend (Vue 3 + Vite)        │ ──────────────► │  Backend (FastAPI)      │
│  端口 5176                       │ ◄────────────── │  端口 8000              │
│  src/App.vue (Canvas + 面板)     │                 │  server.py              │
│  src/api.js (REST 客户端)        │                 │  文件读写（地图集目录） │
└─────────────────────────────────┘                 └─────────────────────────┘
                                                              │
                                                              ▼
                                            workshops/.../map_design/<地图集>/
                                            ├── maps/*.json
                                            ├── images/compiled_tileset_32x32.png
                                            └── compiled_dawnlike.json
```

## 目录结构

```
src/tools/convoy-doomsday/map-editor/
├── backend/                    # Python FastAPI
│   ├── requirements.txt        # fastapi + uvicorn + pydantic
│   ├── server.py               # REST API
│   ├── ai_store.py             # AI 模型配置 / 功能绑定槽位（SQLite）
│   ├── convoy_terrain/         # ★ 路段地形查看器（APIRouter 子包）
│   │   ├── routes.py           #   /api/convoy-terrain/*
│   │   ├── assembler.py        #   esbuild 桥：执行插件 segmentMap.buildSegmentTiled
│   │   ├── agent.py            #   地形 agent：提示词 / 调模型 / RLE 校验 / 合并
│   │   ├── terrain_ref.py      #   地形清单与参考地形读取 / 命中规则
│   │   ├── meta.py             #   游戏同款路段 meta 复现（derive_seed）
│   │   └── jscompat.py         #   JS 语义兼容层（Number/JSON.stringify …）
│   └── tests/                  # 对照插件 TS 原函数的等价测试
├── frontend/                   # Vue 3 + Vite
│   ├── package.json
│   ├── vite.config.js          # 端口 5176
│   ├── index.html
│   └── src/
│       ├── main.js
│       ├── style.css           # 深色主题
│       ├── api.js              # 后端 API 客户端
│       ├── App.vue             # 编辑器主组件
│       └── convoy-terrain/     # ★ 路段地形面板 / 游戏视角渲染 / 清单弹窗
├── start.bat                   # 一键启动（双击）
├── README.md                   # 本文件
└── SPEC.md                     # API + 功能规格
```

## 启动

### 方式 1：一键启动（推荐）
双击 `start.bat`，自动：
1. 启动后端（端口 8000）
2. 启动前端 dev server（端口 5176）
3. 浏览器自动打开编辑器

### 方式 2：手动启动
```bash
# 终端 1：启动后端
cd src/tools/convoy-doomsday/map-editor/backend
pip install -r requirements.txt
python server.py

# 终端 2：启动前端
cd src/tools/convoy-doomsday/map-editor/frontend
npm install
npm run dev
```

浏览器打开 http://127.0.0.1:5176/

## REST API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/health` | 健康检查 |
| GET | `/api/collections` | 列出所有地图集 |
| GET | `/api/collections/{name}` | 地图集详情（地图列表） |
| POST | `/api/collections` | 新建地图集 |
| DELETE | `/api/collections/{name}` | 删除地图集 |
| GET | `/api/collections/{name}/maps/{map}` | 读取地图 JSON |
| POST | `/api/collections/{name}/maps/{map}` | 保存地图 JSON（自动备份） |
| POST | `/api/collections/{name}/maps` | 创建新地图（空白模板） |
| DELETE | `/api/collections/{name}/maps/{map}` | 删除地图（移到 bak/） |
| GET | `/api/collections/{name}/tileset` | 瓦片图集（PNG） |
| GET | `/api/collections/{name}/dawnlike` | 编译后的 tile 属性表 |

## 路段地形查看器（★ convoy-doomsday 专属）

`backend/convoy_terrain/` 子包（FastAPI APIRouter，前缀 `/api/convoy-terrain`）。末日车队的
「路段地形」文件（`maps/terrain/terrain-list.json` + `maps/terrain/terrain.<id>.json`，
2026-12-05 从 maps/ 顶层移入子目录）不是 Tiled 地图，
是给地形 agent 的参考数据 —— 编辑器按 `kind` 识别它们并提供完整的查看器：

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/convoy-terrain/collections/{name}/terrains` | 地形清单 + 各参考地形内容 |
| GET | `/api/convoy-terrain/game-meta` | 游戏同款路段 meta（故事+会话+段号 → seed → 拼装） |
| POST | `/api/convoy-terrain/fallback` | 确定性兜底拼装（= 游戏内 buildSegmentTiled） |
| POST | `/api/convoy-terrain/agent` | 调地形 agent 出图块层并合并（同提示词/同校验/同合并） |
| GET | `/api/convoy-terrain/models` | 可选文本模型清单 + 当前绑定的地形模型 |
| GET | `/api/convoy-terrain/sky/{key}` | 游戏内预置天空图（day/dusk/night/wasteland） |

功能（进入带地形清单的地图集后，右侧「🏔 路段地形」面板）：

- **两种出图**：兜底拼装（秒出，确定性，不调模型）；🤖 Agent 地形（30~120s，与游戏内
  convoy-doomsday-terrain 同一份系统提示词 / 同一套 RLE 校验与合并，模型在面板下拉里选，
  绑定记在「⚙️ 模型设置 → 功能绑定 → 路段地形模型」槽位 `terrainAgentModel`）。
  agent 失败时画布保持不变（游戏内同样是回落兜底拼装）。
- **两种视角**：游戏视角（复刻游戏内路段模式画面：预置天空 + 地平线 50% + 地图行 4~20，
  22px/米，可平移缩放、行带参考线）；原始图块（Tiled 平铺，逐格检查用）。
- **路段参数**：「游戏同款」按 故事+会话+段号 复现游戏 meta（并提示游戏实际命中的地形，
  清单未命中时标「兜底地形」）；「自定义」手动填 场景/天气/时段/风险/敌人/宝箱。
- 左侧列表 📜 清单 / 🏔 地形条目可点开；画布预览不落盘（保存/预览按钮自动禁用）；
  地形文件受保护：保存 / 删除路由一律拒绝覆盖或删除 `terrain*` 文件。

### 地形样例地图（maps/terrain-sample/<地形id>.json）

真 Tiled 地图（可编辑、可保存、可删除），是「地形说明」的视觉展示：左侧 🎨 条目点开即看，
右侧面板标注对应的地形说明；「🤖 Agent 测试图」按说明生成测试图（不落盘），
满意后「💾 另存为样例图」保存（`POST /api/convoy-terrain/save-sample`，多样例：默认「地形-时间戳」命名，永不覆盖，登记 index.json 供游戏随机抽取）。

插画级样例走「插画切片」工艺（与 field-survival 的 mulberryForest 同源）：
一张横向插画（32 的倍数尺寸、高 ≥640px）切成专属图集 `maps/images/terrain-sample/<id>.png`，
样例 JSON 的 `tilesets[0].image` 指向它（每格 gid = 插画对应位置）；编辑器渲染自动加载
地图自带图集（`GET /api/collections/<name>/map-image/<路径>`）。
现有废墟样例的插画源 = field-survival `previews/外围废墟带_原型图.png`（1881×1254 → 58×39 格）。
工具在仓库 `.cache/convoy-terrain/`：`slice_terrain_sample.py`（插画→样例）、
`gen_terrain_sample_v2.py`（白名单内拼贴，无插画时的替代品）。

移植一致性：RLE 校验（`validateTerrainLayers`）、参考地形命中（`loadTerrainRef`）、图层合并
（`mergeAgentTerrain`）、系统提示词（`PROMPT_CONVOY_TERRAIN`）均从插件 TS 源逐行移植，
并有对照测试（`backend/tests/test_convoy_terrain.py`，32 用例，用 Node 直接执行插件原函数逐值比对）：

```bash
cd src/tools/convoy-doomsday/map-editor/backend
python -m unittest tests.test_convoy_terrain -v
```

注意：

- 模型按「功能绑定」或面板下拉所选调用；MiniMax / 硅基流动等账户余额不足时会返回 HTTP 402，
  错误会显示在面板里。
- 后端默认端口 8000（`.env.local` 的 `PORT` 会覆盖进程环境变量）；进程级用 `TFS_PORT` 覆盖
  （多实例调试），前端 URL 加 `?api=<端口>` 指向对应实例。
- 旧的 `POST /api/segment/preview` 已移除（被上面的查看器取代）。

## 关键设计

### 1. 地图集根目录
默认 `workshops/convoy-doomsday/map_design/`，可通过环境变量 `TFS_MAP_ROOT` 覆盖。

### 2. 路径安全
后端拒绝 `..` 和路径分隔符注入，每个路径拼接都用 `safe_path()` 校验在 base 目录内。

### 3. 自动备份
保存地图时，旧版本自动复制到 `maps/bak/<name>.json.bak`。
删除地图时，文件移到 `maps/bak/<name>.json.deleted`（而非直接删除）。

### 4. dawnlike 编译
后端 `GET /dawnlike` 端点将原始 Tiled tileset JSON 编译成 `{tile_id: {category, blocked, blocks_vision, ...}}`：
- `description` 字段映射到 `category`（ground/wall/water/road/decor/farm）
- 编译结果缓存到客户端（dawnlike.value），切换地图集时重新加载

### 5. 地图级碰撞掩码（编辑器可逐格编辑）

障碍判定分两层，运行时 `collision.ts buildWalkGrid()` 做叠加：

| 字段（地图 JSON 顶层） | 语义 | 优先级 |
|------|------|------|
| `blockedCells: number[]` | 手工强制障碍（row-major 0/1，长度 cols×rows），与图集 blocked 标志 OR 叠加 | 中 |
| `visionCells: number[]` | 手工挡视线掩码 | 中 |
| `walkableCells: number[]` | 强制可走白名单；标记格一律可通行、不挡视线，图集标志与上面两个掩码都压不过它 | 最高 |
| `collision.ignoreTileFlags: bool` | 为真时忽略图集自带 blocked/vision 标志，只信本图掩码 | — |

编辑器工具栏 🚧 障碍工具（快捷键 X）：`1` 设障碍 / `2` 清除标记 / `3` 强制可走 / `4` 挡视线，Shift+左键落笔、按住拖动连刷；右侧「碰撞 / 障碍」面板可切换忽略图集标志、从图集生成掩码、清空掩码。床格（bed）不在 walkableCells 覆写范围内。视线是独立标志，可与障碍共存；强制可走格会同时清掉障碍与视线标记。

### 5. 资源跨域
- tileset 通过 FastAPI 直接 serve，`<img>` 标签的 crossOrigin 已设置
- dawnlike 返回 application/json，无跨域问题（CORS 已在后端开放）

## 已知问题

1. **dawnlike 编译的 description → category 映射不完整**：仅基于已知的 description 字符串匹配，新瓦片需在 `server.py:DESC_TO_CAT` 中补充。
2. **瓦片图集跨域**：FastAPI 默认 allow_origins=["*"]，生产环境需收紧。
3. **tileset 跨域问题**：当前 tileset 作为二进制返回，`<img crossOrigin="anonymous">` 即可，但若浏览器缓存导致 canvas 被污染，drawImage 会失败——刷新页面即可。
