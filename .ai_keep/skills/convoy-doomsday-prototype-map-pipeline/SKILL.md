---
name: convoy-doomsday-prototype-map-pipeline
description: 把 convoy-doomsday 的「路段地形说明」(maps/terrain/terrain.<id>.json) 落成可视化的「地形样例地图」(maps/terrain-sample/<id>.json) 的流水线。两条工艺：插画切片（一张横向概念图切成专属图集 + 样例地图，mulberryForest 级观感）与白名单拼贴（无插画时按调色板/行带/规则确定性生成）。样例是编辑器游戏视角背景开关与游戏内「样例图概率」机制的数据源。当用户要求「给地形做样例图」「插画切片成路段样例」「terrain-sample 样例」「看地形说明的效果」「样例图概率用的那张图」时使用。上游复用 prototype-map-pipeline（原型要素拆解与 R/C/M 判定）。
agent_created: true
---

# convoy-doomsday-prototype-map-pipeline — 地形说明 → 样例地图 → 编辑器/游戏内出图

## 定位

convoy-doomsday 的路段地形数据分两层，本技能负责把第一层变成第二层的可视化样例：

| 层 | 位置 | 性质 |
|---|---|---|
| 地形说明 | `maps/terrain/terrain.<id>.json` | 给地形 agent 的说明书（palette / walkband / rules），**禁改删**（后端 refuse_terrain_file 防护） |
| 地形样例 | `maps/terrain-sample/<地形id>.json` | 真 Tiled 地图（可编辑可保存），说明书的视觉展示 |

样例的三重用途：编辑器 🎨 条目查看（游戏视角/原始图块 + 背景图开关）、游戏内「样例图概率」机制的数据源（默认 50%，跳过 terrain agent 现场生成）、agent 生成效果的另存目标。

## 两条工艺（第 1 步选一条）

| 工艺 | 适用 | 观感 | gid 约束 |
|---|---|---|---|
| **A 插画切片**（首选） | 有一张横向概念图/原型图（field-survival `previews/` 里就有存货） | mulberryForest 同级（整幅插画每格唯一） | gid 指向**专属图集**（每格 = 插画对应位置），编辑器与游戏内渲染均已支持地图自带图集 |
| **B 白名单拼贴** | 无插画 | 9 种贴图的确定性组合（与 agent 生成同级） | gid 必须全部来自 terrain.<id>.json 的 palette（游戏校验白名单） |

> 曾验证「烘公共图集空白格」不可行：末世图集 13080 格只有 970 空白，装不下 2320 片。样例一律走专属图集。

## 环境约定

```sh
PY="<带 PIL 的解释器>"            # 后端实际用 miniconda3 python
ROOT="<插件仓库根>"
SK="$ROOT/.workbuddy-ai/skills/convoy-doomsday-prototype-map-pipeline"
MAPSET="$ROOT/workshops/convoy-doomsday/map_design/<故事名>"
# 后端 PORT 看 env/.env.local（当前 8010；早期 8000）；前端 5177（vite --mode debug 或 npm run dev）
# 游戏内验证：dev-host 3000（npm run debug:conn，改 entry.ts 后必须重启）
```

## 工作流

### 第 0 步：确认在线与素材

```sh
curl http://127.0.0.1:8010/api/health
ls "$MAPSET/maps/terrain/"                        # 地形说明清单（terrain-list.json + terrain.<id>.json）
ls "$ROOT/workshops/toonflow-field-survival/map_design/<故事名>/previews/"   # 现成原型图存货
```

### 第 2 步 A：插画切片（有插画走这条）

```sh
"$PY" "$SK/scripts/slice_terrain_sample.py" "$MAPSET/maps" <地形id> <插画路径>
```

- 输入插画：宽高自动 LANCZOS 缩放到 32 倍数（高 ≥640px = 20 行），上半部建议画天空（行 0~3 是天空带）
- 产物：`maps/images/terrain-sample/<id>.png`（专属图集）+ `maps/terrain-sample/<id>.json`
  （Ground = 每格指向插画对应位置，Props 空，Actors 叠出生点/出口/宝箱/拾荒物）
- **自动双写**插件 dev 目录 `plugins/convoy-doomsday/vue/public/maps/`（游戏内 dev fetch 退路的数据源，缺一份 dev 就读不到）

### 第 2 步 B：白名单拼贴（无插画走这条）

```sh
"$PY" "$SK/scripts/gen_terrain_sample_v2.py" "$MAPSET/maps" <地形id> [宽度=120]
```

零空洞 / 杂色团块地表 / 树墙底衬 / 断墙立体化；产物只有样例 JSON（图块层走公共图集白名单 gid，游戏内直接可用）。

### 第 3 步：编辑器验证（必做，每步看图）

前端 5177 刷新 → 左侧 🎨 样例条目 → 右侧信息条：
- 「**游戏视角**」= 上半屏背景天空 + 下半屏样例行 4~end + 对象（与游戏内路段模式同投影）
- 「**背景图**」勾选切换：关 = 整幅只看样例插画本身（检查切片质量：黑块/错位只有看图能发现）
- 「**原始图块**」= 整张逐格编辑视图（可改可保存）
- 「🤖 按此地形说明重新生成」：调 terrain agent 出测试图（不落盘），满意后「💾 另存为样例图」覆盖（旧版进 bak）

### 第 4 步：游戏内接入

- dev 验证：样例已双写到 `plugins/convoy-doomsday/vue/public/maps/`，dev-host（3000，`npm run debug:conn`）刷新即读
- **改过 entry.ts 必须重启 dev-host**（entry.js 在 node 进程内存里）
- 部署：重传地图集 tbg（样例 JSON+图集随包分发，切片工具递归打包自动带上）+ 重传前端产物；部署机旧 tbg 有读取回退兼容
- 样例概率：游戏内系统面板 → 设置 → 🛣 路段生成（默认 50%，pluginData `convoy_settings.sampleRate`）；调试探针 `window.__forceSample = true|false`

## 硬约束（踩过坑，别违反）

1. **专属图集必须存缩放后的图**。切完用 `img.save(...)` 落盘缩放结果；`shutil.copy2(原图)` 会让 gid 网格错位（原图 1881px ≠ 58 列 × 32），渲染出斜向黑块阵列——本次最大的坑。
2. **样例 JSON 结构契约**：`tilesets[0] = {firstgid:1, image:"../images/terrain-sample/<id>.png", imagewidth, imageheight, columns}`；图层名固定 Ground/Props/Actors；行数 = 插画行数。渲染（编辑器 + 游戏）按这个契约自动识别地图自带图集。
3. **双写缺一不可**：workshops 地图集（编辑器 + tbg 打包源）与 `plugins/convoy-doomsday/vue/public/maps/`（dev fetch 退路）。
4. **terrain/ 说明文件禁改删**：后端 refuse_terrain_file 对保存/删除路由一律 400；样例 ≠ 说明，别把拼贴 gid 写进说明文件。
5. **每步必须看图**：gid/格数统计全对也可能黑块阵列；切片后编辑器开图核对，再放大局部查错位。
6. **游戏内白名单只约束 agent**：插画切片样例的 gid 不在 validateTerrainLayers 白名单内是正常的（样例不走 LLM 校验、渲染走专属图集）；白名单拼贴工艺则必须守白名单。
7. **两条读取路径都要通**：bundle（tbg 包内 `maps/terrain-sample/<id>.json`）与 dev fetch（`/story-data/.../maps/terrain-sample/<id>.json`）；代码已做成新路径优先 + 旧路径回退，改动时保持。

## 脚本清单

| 脚本 | 作用 |
|---|---|
| `scripts/slice_terrain_sample.py` | 插画 → 专属图集 + 样例 JSON（自动缩放对齐、双写插件 dev 目录） |
| `scripts/gen_terrain_sample_v2.py` | 白名单内确定性拼贴（无插画替代品；零空洞/杂色团块/立体断墙） |

## 参考

- [references/pipeline.md](references/pipeline.md) — 样例 JSON 结构契约、渲染支持改动点、游戏内接入细节、坑清单
- [examples.md](examples.md) — 废墟街巷样例完整案例（插画源 → 切片 → 验证 → 黑块排障）
- [assets/sample-json-template.json](assets/sample-json-template.json) — 样例 JSON 结构模板（两种工艺的 tilesets 变体）
- 上游：`../prototype-map-pipeline/`（原型要素拆解与 R/C/M 判定、公共图集工艺对照）
