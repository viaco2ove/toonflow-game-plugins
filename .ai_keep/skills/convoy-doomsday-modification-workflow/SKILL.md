---
name: convoy-doomsday-modification-workflow
description: 末日车队（convoy-doomsday）地图集的编排层修改工作流。末世地图集没有真地图——游戏画面由「路段拼装器 + 地形 agent + 背景生图」程序化生成，改造对象是三层资产：地形说明 (terrain/)、地形样例 (terrain-sample/)、拼装与 agent 链路 (segmentMap / 三个 agent)。先认知三层现状，再把需求归类到改动面并定档（A 资产层 / B 行为层 / C 视觉升级），改完在编辑器与 dev-host 真机双重验证。当用户要求「改末日车队地形」「调路段行带/可走带」「加地形」「改地形样例」「调路段生成效果」「改背景生图」「换皮路段」时使用。上游复用 prototype-map-pipeline、convoy-doomsday-prototype-map-pipeline、cognitive-tiles-maps、tile-style-change。
agent_created: true
---

# convoy-doomsday-modification-workflow — 末日车队地图集修改工作流

## 定位

编排层技能：把 toon-maps-modification-workflow 的「先看清、再分级、后动手；改完必看图」方法论
适配到 convoy-doomsday 的**程序化路段**架构。与 field-survival 的根本差异：

> **末世地图集 maps/ 顶层没有真地图（0 张）。** 玩家看到的路段画面 = 确定性拼装器
> （segmentMap.buildSegmentTiled）打底 + 地形 agent（convoy-doomsday-terrain）覆盖图块层 +
> 背景生图 agent（convoy-doomsday-seg-img）画上半屏，全部运行时生成。
> 所以「改造地图」在这里 = 改造**生成这份画面的三层资产与两条 agent 链路**。

## 三层资产地图（改什么 → 影响什么）

| 层 | 位置 | 消费方 | 改动效果 |
|---|---|---|---|
| **地形说明** | `maps/terrain/terrain.<id>.json` + `terrain-list.json` | terrain agent（palette/rules 驱动 LLM 出图）+ 清单 match（选地形） | agent 生成的路段长相、路段类型命中 |
| **地形样例** | `maps/terrain-sample/<id>.json`（+专属图集 `maps/images/terrain-sample/`） | 编辑器 🎨 查看、游戏内样例图概率（默认 50% 跳过 agent） | 概率命中时的整段画面、说明书的视觉对照 |
| **拼装/agent 链路** | `plugins/convoy-doomsday/vue/src/convoy/segmentMap.ts`、`entry.ts`、`src/agents/plugins.prompts.ts` | 运行时 | 行带结构、固定对象、agent 行为、协议 |

地图集其余部分与 field-survival 同构：`images/compiled_tileset_32x32.png`（公共图集 120×109）、
`entity_types.json`、`data.xlsx`、`events/`、`convoy/`（故事专属模板池 pack.json）。

## 输入三要素

| 输入 | 典型位置 | 用途 |
|---|---|---|
| 故事设定 | `map_design_pre/convoy-doomsday/*.md`、`md/curr_design/convoy-doomsday/` | 分区、氛围、agent 设计 |
| 原型概念图 | field-survival `previews/`（幸存者营地/外围废墟带有存货）、AI 生图、美术图 | 样例插画源 / 布局参考 |
| 地图集目录 | `workshops/convoy-doomsday/map_design/<故事名>/` | terrain/ terrain-sample/ images/ events/ |

## 环境约定

```sh
PY="<带 PIL 的解释器>"                        # miniconda3 python 即可
ROOT="<插件仓库根>"
SK="$ROOT/.workbuddy-ai/skills"
MAPSET="$ROOT/workshops/convoy-doomsday/map_design/<故事名>"
PLUGIN="$ROOT/plugins/convoy-doomsday"
# 编辑器：后端 PORT 看 map-editor/backend/env/.env.local（当前 8010），前端 5177
# 游戏真机：dev-host 3000 = cd $PLUGIN/vue && npm run debug:conn（--conn 连宿主/部署机）
```

## 工作流

### 第 0 步：定位改动面（convoy 特有，先答三个问题）

1. 需求落在哪一层：**说明**（agent 该怎么画）/ **样例**（提前画好的画面）/ **链路**（拼装与 agent 行为）？
2. 涉及哪几个地形 id？terrain-list 里已有还是新增？
3. 验证口径：只看编辑器，还是要进 dev-host 真机？

### 第 1 步：认知现状（必做）

```sh
cat "$MAPSET/maps/terrain/terrain-list.json"                 # 现有地形与 match 规则
cat "$MAPSET/maps/terrain/terrain.<id>.json"                 # 说明全文（palette/walkband/rules/promptHints）
ls "$MAPSET/maps/terrain-sample/"                            # 已有样例（插画切片=有专属图集 png）
ls "$MAPSET/maps/images/terrain-sample/"                     # 专属图集（插画切片工艺才有）
# 编辑器打开地形查看器/样例看现状画面；dev-host 真机看游戏内实际效果
```

公共图集认知沿用上游：`cognitive-tiles-maps/scripts/inspect_tileset.py "$MAPSET/images/compiled_tileset_32x32.png"`。

### 第 2 步：需求归类与定档（不要替用户拍板成本）

| 档 | 典型需求 | 动什么 | 成本 |
|---|---|---|---|
| **A 资产层** | 加地形 / 调某地形的行带与配色 / 出或换样例图 / 调 match 规则 | terrain 说明 + 样例（走 convoy-doomsday-prototype-map-pipeline） | 低，编辑器刷新即见 |
| **B 行为层** | 拼装行带结构 / 固定对象 / agent 提示词与协议 / 样例概率与读取 / 背景生图构图 | segmentMap.ts、prompts、entry.ts、App.vue、convoySegment.ts | 中，需 esbuild + 重启 dev-host |
| **C 视觉升级** | 插画级样例 / 公共图集补 tile / 背景生图质量 | 插画切片管线（专属图集）、make_tiles、生图模型与 prompt | 高，先出图确认 |

三件事说清楚：现状画面是什么、目标画面是什么、每档的代价（A 秒级可逆；B 需重编译与重启；C 需要插画源或生图额度）。

### 第 3 步：执行

#### A 档：资产层（最常见）

- **改地形说明**：直接编辑 terrain.<id>.json（desc/walkband/rules/promptHints 用词越具体，agent 画得越准）；
  palette 的 gid 必须在游戏校验白名单 `0,7865,7985,7866,9298,9305,7858,7356,8298` 内，禁止编造
- **新增地形**：写 terrain.<id>.json + terrain-list.json 插条目（grassland 兜底之前）+ 建议配一个样例；
  两处同步（workshops 地图集 + `plugins/convoy-doomsday/vue/public/maps/`）
- **出/换样例**：走上游技能 `convoy-doomsday-prototype-map-pipeline`（插画切片或白名单拼贴，自动双写）
- match 规则口径：typesAny 用路段 meta.type 会出现的词（拼装掷骰的 type 集合见 convoy_segment.py/convoyMock.ts）

#### B 档：行为层（改完必须重编译 + 重启）

```sh
cd "$PLUGIN" && npx esbuild entry.ts --bundle --format=esm --platform=node --target=node18 --outfile=entry.js
# 然后重启 dev-host 3000（entry.js 在 node 进程内存里，不重启永远旧代码）
```

常见落点：行带与固定对象在 `segmentMap.ts`；agent 提示词在 `plugins.prompts.ts`；
协议/解析/样例概率/读取回退在 `convoySegment.ts` 与 `entry.ts`；渲染投影与缩放在游戏 `App.vue`。

#### C 档：视觉升级

- 插画级样例：`convoy-doomsday-prototype-map-pipeline/scripts/slice_terrain_sample.py`（插画源可以是
  field-survival previews 存货、AI 生图、美术图；图集必须存**缩放后**的图）
- 公共图集补 tile：沿用上游 `tiles-maps-editor/scripts/make_tiles.py`（末世配方参考
  `../toon-maps-modification-workflow/assets/post_apoc_plan.json`）
- 背景生图：调 `PROMPT_CONVOY_SEG_IMG` 构图约束（地平线 50%），模型在 ⚙️ 模型设置绑定

### 第 4 步：验证（编辑器 + 真机，两道都做）

- 编辑器（5177）：地形查看器游戏视角（背景图开/关）→ 原始图块逐格 → 样例 🎨 视图三态
- 真机（3000 刷新）：路段实际生成 → 右上角 +/- 缩放联动 → 系统面板设置样例概率 →
  调试探针 `window.__forceSample = true|false` 强制两态；agent 真实调用看编辑器错误面板或 req 落盘
- 迷你自查：画面无黑块/错位（图集对齐）、行带连续可走、对象落在可走带、`len(data)=width*height`、gid < tilecount

### 第 5 步：同步

- 双写检查：workshops 地图集与 `plugins/convoy-doomsday/vue/public/maps/` 内容一致（样例/说明都两处）
- entry.ts 改过 → esbuild + 重启 dev-host；部署机生效 = 重传插件 + 重传地图集 tbg（样例随包）
- 模型配置改动（厂商/协议）记得前后端两侧（编辑器 DB + 宿主自己的配置）

## 铁律（继承上游 10 条 + convoy 特有）

1. **改完必须看渲染图**：黑块阵列、行带错位、对象悬空只有看图能发现（图集网格错位 bug 就是看图抓到的）。
2. **gid ≠ tile index**（firstgid=1）；**跨图集 gid 不通用**；禁止凭 gid 猜长相、凭 bbox 猜坐标。
3. **terrain/ 说明文件是资产不是垃圾**：编辑器后端 refuse_terrain_file 禁止覆盖/删除；改说明内容走正规编辑并同步两处。
4. **样例图集必须存缩放后的图**（copy2 原图 = 网格错位黑块）；切片工具已内置，别绕过。
5. **插画切片样例的 gid 不受游戏白名单约束**（专属图集渲染已支持）；白名单拼贴工艺必须守 palette 白名单。
6. **专属图集契约**：`tilesets[0].image = "../images/terrain-sample/<id>.png"`，图层名 Ground/Props/Actors——渲染靠这个识别地图自带图集，动契约要同步编辑器与游戏两侧。
7. **双写缺一不可**：workshops 地图集与 `plugins/convoy-doomsday/vue/public/maps/`。
8. **agent 失败是常态不是异常**：MiniMax responses 协议 + 开头 `<think>` 块剥离已内置；模型欠费/超时时
   terrain agent 回落兜底拼装、roadsection-info 回落确定性文案、背景生图回落预置天空——验证时先看是否走了回落。
9. **改 entry.ts 必须重启 dev-host**；部署机生效 = 重传插件 + tbg。
10. **bak 优先**：图集/说明/样例改动前确认备份（后端保存接口自动 bak；切片覆盖前手动备份一次）。

## 参考

- 上游编排（通用方法论）：`../toon-maps-modification-workflow/`（缺口分级 R/C/M/E、A/B/C 档、铁律原文）
- 样例地图专项：`../convoy-doomsday-prototype-map-pipeline/`（切片/拼贴脚本、JSON 契约、双写）
- 设计文档：`md/curr_design/convoy-doomsday/agents/`（三个 agent 的职责与链路）
- 编辑器侧说明：`src/tools/convoy-doomsday/map-editor/README.md`（地形查看器/样例/模型设置）
