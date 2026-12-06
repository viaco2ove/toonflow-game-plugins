# agent.路段地图数据生成（设计 v2.1）

> 状态：**v2.1 已全部实施** · 2026-12-06（M0～M4 完成，43 单测全绿，含密封/隐形墙/走位/编译器/B 包运行时级验证；详见 §12 实施现状）
> 取代：v1「agent 直接输出整段 Tiled 图块层（RLE 行）」
> 修订记录：v2 = 两段式（LLM 出设计单 → 编译器出图块）。
> v2.1 = 评审后改三层（设计 → 布局 → 材质）；设计单改枚举型并纳入玩法节拍；
> 补碰撞掩码与样例行带契约；速度结论由估计换成 45 次真实调用的实测。
> 实施记录（2026-12-06）：M0 = 三路径输出 ignoreTileFlags+blockedCells + segmentRev 刷新；
> M1 = terrainCompose.ts / terrainMaterials.ts（A 包）+ L0 默认设计单先于 agent 覆盖 + 门闸 palette 单源与 ground 无洞；
> M2 = 枚举设计单提示词 + entry/编辑器双端设计单流（none 档、convoy_design 落盘重放、RLE 退路）+ beats 锚点驱动敌人/NPC 站位 + 覆盖切换 300ms 交叉淡化。

## 0. 为什么重设计（v1 实测问题）

v1 让 LLM 一步输出完整的 20×W RLE 图块层（`rows:["gid xN",...]`），实测（废墟街巷 148 宽，MiniMax-M3）：

| 问题 | 实测现象 | 根因 |
|---|---|---|
| **慢** | minimal 档 69.1s；reasoning 2600+ token + 2921 字符 RLE | 输出体量大 + 推理模型纠结格式 |
| **格式歧义** | 一次赌嵌套数组、一次把 35 段 run 平铺成 35 行 | 提示词里 rows 形态自相矛盾 |
| **黑块** | 树墙带与路面出现大片黑色矩形 | 树 gid 7356 在公共图集里 **40% 透明**，被放进 ground 层 |
| **画面差** | 路面整片砖纹单调、墙块散落路中、树墙留洞 | LLM 不理解图层语义，规则遵守靠“自觉” |
| **不可控** | 每次结果随机、难以复核 | 没有中间表示，出问题只能整段重新赌 |

## 1. v2 评审结论（2026-12-06）

一句话：**两段式的骨架是对的，但 v2 只优化了「排布」，没有动「素材」和「可走性」——
所以慢、格式、黑块、不可控能解决，「差」解决不了。**

### 1.1 评审时核实的事实

| # | 事实 | 证据 | 性质 |
|---|---|---|---|
| F1 | 六个地形的 palette **完全相同**，只有 8 块砖（草×3、土、砖、石砖、树、水） | `terrain.*.json` 逐个比对；取证图 `.cache/convoy-terrain/palette-9tiles.png` | 实测 |
| F2 | 公共图集 13080 格只用了 8 格；图集里有成套的建筑墙面、门窗、栅栏、地形过渡砖 | `atlas-thumb.png`；带属性 tile 5006 个，其中 blocked 1573 个 | 实测 |
| F3 | `wall 7858` 在图集里的真实身份是「stone floor」，**不阻挡**；palette 里只有树和水阻挡 | `compiled_dawnlike.json` 的 tile 属性 | 实测 |
| F4 | 用真实 `buildSegmentTiled` + 图集碰撞规则跑 40 段：**40/40 段**玩家都能从路面走到天空带和底边界；边界带里 43% 的格子不阻挡 | 探针 `build/walk_probe.mjs` | 数据级验证，未在真机走位复现 |
| F5 | 样例专属图集没有碰撞属性，但碰撞表按图块 id 查，样例切片编号会与公共图集的 blocked id 偶然重合 → **隐形障碍**。废墟样例一段里可走带内 80 格，营地 27 格正好在玩家行 | 复刻 `fitSampleLayer` 统计 | 数据级验证 |
| F6 | 样例适配是「裁中间 20 行 + 横向循环平铺」：营地 43 格宽要循环 2.5~3.5 次；农田的土路比玩家行带低 2~3 行；废墟的电线杆、断墙压在玩家行上 | 取证图 `sample-rows-*.png` | 实测 |
| F7 | LLM 本来就不在关键路径上：拼装器先行出图，agent 结果到了再覆盖；下一段还会预生成 | `convoySegment.ts` 的 `prepareConvoySegment` / `pregenNextSegment` | 读码 |
| F8 | 门闸 `validateTerrainLayers` 只查尺寸和 gid 白名单，不查满铺、连通、密封 | `entry.ts:700` | 读码 |
| F9 | gid 白名单硬编码在三处：`entry.ts`、`convoySegment.ts` 的 `ALLOWED_GIDS`、`terrain.*.json` | grep | 读码 |

### 1.2 v2 里站不住的地方

| v2 写法 | 问题 | v2.1 改法 |
|---|---|---|
| 设计单用数值字段（startY/endY/width/wear/density…） | 实测数值全被示例锚死：树墙密度清一色 0.94~0.98（示例 0.95），路宽清一色 3。模型的选择没有信息量 | 全部改枚举标签，数值由编译器从标签映射 |
| 路面中心行由 LLM 给（7~14 任选） | 出生点、出口固定在行 10；路面若跑到行 7 或 14，对象与路面对不上 | LLM 只给形状标签；编译器生成始终穿过可走带中心的曲线，对象沿同一条曲线放 |
| features 只有 6 种通用 kind，六个地形共用 | 表达不了「废墟里的废车」「营地里的帐篷」；LLM 等于一个昂贵的随机数生成器 | 地标词汇按地形定义，写进 `terrain.<id>.json` |
| 「对象层不动」 | 设计单不影响玩法；而实测模型能给出「宝箱藏在小祠后、野狗守在旁边」这种关联设计 | 增加 beats（玩法节拍）驱动对象锚点；数量以 meta 为准 |
| 编译器直接产 gid | 布局与素材耦合，换素材就得改编译器 | 编译器只产语义图 + 掩码 + 锚点；上色交给材质包 |
| 不变量只断言「无 0、连通」 | 边界用什么砖都拦不住玩家（F3、F4） | 编译器输出 `blockedCells` 作为碰撞唯一真相源，并增加边界密封断言 |
| 样例机制「不变」 | 样例路径有隐形障碍（F5）、循环重复、路面错位（F6） | 样例必须带掩码与行带声明；适配方式升级 |
| L2 分区模式（3 次调用拼接） | 设计单才 900 字符，不存在「太长要分区」；3 倍成本换一个不存在的收益 | 砍掉；横向节奏由设计单的 zones 表达 |
| 延迟「minimal 8~15s」 | 估计值 | 换成 §6 实测 |
| 改造清单漏了 `ALLOWED_GIDS` | 前端 `mergeAgentTerrain` 会把白名单外的 gid 清成 0，一扩 palette 就出洞 | 白名单收敛到单源 |

### 1.3 保留的部分

- 职责拆分方向正确：LLM 只回答「这条路段长什么样」，程序回答「怎么铺成格子」。同类做法在程序化生成领域有先例
  （LLM 产出领域描述语言，再由求解器编译，如 Xu et al. 2025《Constraint Is All You Need》）。
- 失败链、确定性重放、单源编译器、仍过门闸：保留。
- 实测证明设计单这条路走得通：none 档 2~4s，22 次 none 档真实调用里没有出现真正的格式失败。

## 2. 新架构：三层——设计 → 布局 → 材质

```
路段 meta + terrainRef + 地标词汇
        │
        ▼
① 设计（LLM，枚举设计单，~900 字符，none 档实测 2~4s）
     road / zones / landmarks / beats / note
        │  schema 校验（枚举合法性；未知地标词就近归并或丢弃；数量以 meta 为准）
        ▼
② 布局（terrainCompose.ts，纯函数、确定性、零 LLM）
     语义图 sem[W×20] + 碰撞掩码 blockedCells + 地标槽 + 对象锚点
     不变量断言：满铺 / 贯通 / 边界密封 / 对象落点可走
        │
        ▼
③ 材质（材质包，可替换）
     A 图集包：语义 → 公共图集 gid（现有 8 砖 → 扩 palette + 地标精灵）
     B 插画包：可平铺地面纹理条 + 透明地标精灵
     C 样例整图：现状样例（过渡期兼容，必须带掩码与行带声明）
        │
        ▼
Ground / Props 图块层 + blockedCells + 对象层 → 门闸 → 注册
```

- **设计层只出选择，不出数字坐标**：模型不接触 gid、像素、行号。
- **布局层与素材无关**：语义图可以直接画出来看（调试面板），也可以直接给对象层和碰撞用。
- **材质层可独立升级**：换素材不改设计单、不改编译器。画面质量由材质包决定。

## 3. 设计单 Schema（枚举型，version 2）

```jsonc
{
  "version": 2,
  "road": {
    "path": "normal",        // narrow | normal | wide
    "shape": "winding",      // straight | gentle | winding | dip
    "surface": "brick",      // dirt | brick | gravel
    "condition": "broken"    // intact | worn | broken
  },
  "zones": [                 // 横向切成 2~4 段，span 首尾相接从 0 到 1
    { "span": [0.0, 0.34], "north": "dense", "south": "dense", "scatter": "sparse" },
    { "span": [0.34, 0.70], "north": "gapped", "south": "gapped", "scatter": "normal" },
    { "span": [0.70, 1.0], "north": "open",    "south": "thick",  "scatter": "lush"   }
  ],                         // north / south: open | gapped | thick | dense；scatter: sparse | normal | lush
  "landmarks": [             // 0~6 个；kind 只能取该地形的候选词
    { "at": 0.12, "kind": "collapsedBuilding", "side": "north", "size": "large" },
    { "at": 0.28, "kind": "brokenWall",        "side": "south", "size": "medium" },
    { "at": 0.72, "kind": "wreck",             "side": "south", "size": "medium" }
  ],
  "beats": [                 // 人与物的安排；数量以 meta 为准
    { "at": 0.46, "who": "ambush", "where": "behind_cover", "near": 1 },
    { "at": 0.81, "who": "ambush", "where": "roadside",     "near": 2 }
  ],                         // who: npc | chest | ambush | enemy | trap；where: roadside | behind_cover | open_road | dead_end
  "note": "蜿蜒破损砖街穿过坍塌城区，后段路障与废弃车辆形成近距离伏击空间。"
}
```

上面是实测输出的整理版（废墟·危险段·阴·昏）。同一套提示词换三个场景，布局随叙事变化：

下表是各场景多次调用（废墟、林间 5 次，田埂 3 次）的汇总：

| 场景 | road（材质/状况/形状） | 两侧密闭度（北区段数） | 人与物的位置 |
|---|---|---|---|
| 废墟街巷 · 危险 · 阴·昏 | brick / broken / winding（4/5） | thick 与 gapped 为主（5 + 7 / 15） | 敌人 → behind_cover（10/16） |
| 林间小径 · 安全 · 雨夜 | dirt / winding / narrow（5/5） | dense（11/16） | 宝箱 → behind_cover（5/5）；旅人 → roadside（5/5） |
| 开阔田埂 · 危险 · 大风白天 | dirt / gentle / normal（3/3） | **open**（7/9） | 敌人 → **open_road**（7/11）；宝箱 → roadside（3/3） |

这正是要 LLM 做的事：把 meta 的叙事（「视野开阔，无处可藏」）翻译成布局约束。
对照：数值型设计单在同一批场景下，树墙密度全部落在 0.94~0.98。

实测暴露的两个注意点：
- 模型会把地标等间距铺满（at 约每 0.15 一个）。编译器按种子节奏曲线对 `at` 做保序重映射，制造疏密。
- beats 计数 7/10 与 meta 一致，其余 3 次少排了 1 只敌人（没有多排）。编译器以 meta 数量为准增删对齐，不信任模型计数。

地标词汇写进地形文件（新增字段，每地形 7~10 个）：

```jsonc
// terrain.ruins.json
"landmarks": ["brokenWall", "wreck", "barricade", "rubblePile", "streetLamp", "collapsedBuilding", "sandbag"]
// terrain.forest.json
"landmarks": ["bigTree", "fallenLog", "bush", "boulder", "stream", "stump", "shrine"]
// terrain.farmland.json
"landmarks": ["haystack", "scarecrow", "cart", "fenceWood", "well", "tractor", "silo"]
```

wasteland / camp / grassland 的词汇表在 M2 实施时定。每个词要绑定素材（精灵或图块序列），没有素材的词不进候选。

## 4. 布局层：语义图 + 碰撞掩码 + 锚点

输入：设计单 + terrainRef + meta + seed + width。输出三样东西：

**语义图 `sem[W×20]`**（每格一个语义 id）
`SKY`（行 0~3）· `HORIZON`（行 4）· `WALL`（行 5~6、15~18 的密带）· `WALL_GAP`（按 zone 的 gapped/open 留出的凹槽，
外圈仍封）· `SHOULDER` · `ROAD` · `ROAD_WORN`（按 condition 撒）· `WATER` · `RUBBLE` · `LANDMARK`

生成步骤：
1. 行带骨架：0~3 天空、4 地平线、5~6 与 15~18 密带、7~14 可走带、19 底边界。来自 terrainRef，LLM 不可违反。
2. 路面曲线：按 `shape` 生成中心行曲线，**始终穿过可走带中心（行 10~11），振幅 ≤1 行**；宽度由 `path` 映射。
   `dip` = 下凹后回升；`winding` = 种子噪声叠加的正弦。
3. 区段：按 `zones[].span` 切列，每段应用自己的 north / south 密闭度与 scatter。
   `dense` = 密带 3 行实心；`thick` = 2 行 + 边缘抖动；`gapped` = 每隔一段留 3~5 格凹槽；`open` = 密带退到行 5 与 18。
4. 地标：按 `at` 重映射后的列、`side`（north=行 7~8，south=行 13~14，road=压路面）占地。地标之间不重叠。
5. 对象锚点：beats 的 `where` 映射为相对路面的位置；`near` 指向地标时，贴在该地标靠路一侧的相邻可走格。

**碰撞掩码 `blockedCells[W×20]`**（碰撞的唯一真相源）
行 0~6 与 15~19 全 1，行 7~14 全 0，再并上地标障碍格与水域。
注册的 Tiled 带 `ignoreTileFlags: true`，图集自带的 blocked 属性一律作废——这样公共图集、样例专属图集、
以后的插画包都不会再产生隐形障碍或空气墙。

**不变量断言**（违反即回落默认设计单）
1. 语义图行 4~19 每格都有语义；行 0~3 全是 SKY。
2. 从出生点洪泛，可走到出口（左右贯通），且连通域覆盖可走带 ≥6 行。
3. 边界密封：从任一可走格洪泛，不可达行 ≤3 与行 19。
4. 出生点、出口、每个对象锚点所在格可走。
5. 对象数量与 meta 一致。

断言 2~4 同时下沉到门闸（`validateTerrainLayers` 接收掩码后复核），样例路径与其它路径一视同仁。

**默认设计单（L0）**：每个地形内置 3 套预设（按 risk / encounter 选），零 LLM 即可出图。

## 5. 材质层：材质包

统一接口：`applyMaterial(sem, blocked, terrainRef, seed) → { ground, props }`（两张 W×20 的 gid 图）。

| 包 | 地面 | 地标 | 质量 | 成本 |
|---|---|---|---|---|
| **A 图集包** | 语义 → 公共图集 gid；扩 palette；路缘用真正的过渡砖 | 公共图集里的现成物件（箱子、木桶、栅栏、篝火等） | 中：地形辨识度明显提升，仍是像素砖 | 零生图，主要是挑图块 |
| **B 插画包** | 每地形 1~3 条**可平铺**的地面纹理（按 zone 选条） | 透明精灵（PNG），每个地标一张 | 高：与现有样例同级，且不重复 | 每地形生成纹理 + 地标各一次 |
| **C 样例整图** | 现状样例裁 20 行循环平铺 | 无（地标画死在图里） | 高但不重复性差、路面错位 | 已有 |

现状画面碎的一个直接原因：`grassAlt 7985` / `grassEdge 7866` 其实是「草 + 土角」的过渡砖，
拼装器把它们当装饰随机撒在草地里，产生碎片化的土色直角块。A 包里这类砖只允许出现在草地与路面的交界格。
（同套的其它朝向是否在图集里，实施时核对。）

**A 包先做，B 包跟上**：A 包零生图成本、当天可见；B 包解决循环重复与路面错位，是质量的分水岭。
C 包降为过渡期兼容，新样例不再按整图生产。

## 6. 样例的行带契约

样例（及以后的纹理条）不再是一张「看着对」的图，要声明两件事，切片工具负责校验：

```jsonc
// terrain-sample/<id>.json（地图级字段）
"walkband": { "roadRows": [9, 12], "source": "illustration" },
"tileable": true
```

- `roadRows`：插画里路面所在的行区间，必须覆盖可走带中心；偏差超过 1 行时切片工具报警并给出建议裁切位置。
- `tileable`：左右边缘可无缝相接。切片工具计算首尾列的像素差，超阈值提示「需要 B 包纹理条或加接缝遮挡」。
- 样例地图自带 `blockedCells`（默认行带掩码），注册时 `ignoreTileFlags: true`。

适配段宽的方式，按优先级：多条纹理拼接 > 多张样例 + 随机相位 + 镜像 > 循环平铺。

## 7. 速度

### 7.1 实测（MiniMax-M3，真实调用 45 次，设计单提示词）

| 档位 | 样本 | 耗时 | 推理 token | 结果 |
|---|---|---|---|---|
| **none** | 22 | **1.9~3.7s，均 2.6s** | 0 | 22/22 有正文；21 次确认可解析，余 1 次同形态复现时确认合法 |
| minimal | 7 | 7.0~21.8s，均 12.9s | 853~3779 | 合格，但方差大 |
| low | 4 | 10.5~12.7s | 1009~1910 | 合格 |
| minimal / low + `max_output_tokens` 600 或 1200 | 12 | 4.7~10.3s | 吃满上限 | **12/12 `status=incomplete`，没有正文** |

对照 v1：minimal 档 69.1s、输出 2921 字符。设计单同档位约 13s，换 none 档约 2.6s。

### 7.2 结论

1. **地形 agent 固定用 `reasoning.effort: none`**，不跟随全局档位。7 次 minimal 的设计单没有表现出可见的质量优势，
   推理档只贡献了延迟和方差（样本小，M2 接入后继续观察）。超时从 120s 降到 20s。
2. **不要用 `max_output_tokens` 封顶**：推理会吃满预算然后不输出正文，等于白等。
3. **LLM 不在关键路径上**（F7）。69s 的真实伤害是「画面突变」而不是等待，所以：
   - 设计单落盘（`convoy_design:<segKey>`），**重进段直接重放，不再调用**；
   - L0 → 设计单成图切换时做 300ms 交叉淡化；
   - 掷骰结果（走样例还是走设计单）也落盘，刷新后同一段不变样。
4. 砍掉 L2 分区。

## 8. 落点与改造清单

| 项 | 动作 |
|---|---|
| `vue/src/convoy/terrainCompose.ts` | **新增**：设计单 schema 校验（枚举 + 数量对齐）、语义图与掩码生成、不变量断言、默认设计单预设 |
| `vue/src/convoy/terrainMaterials.ts` | **新增**：材质包接口 + A 包实现（B 包后续） |
| `vue/src/convoy/segmentMap.ts` | `buildSegmentTiled` 接收语义图 / 掩码 / 锚点；输出带 `ignoreTileFlags` + `blockedCells` |
| `vue/src/convoy/convoySegment.ts` | `mergeAgentTerrain`、`applySampleTerrain` 保留掩码；掷骰结果落盘；淡化切换 |
| `src/agents/plugins.prompts.ts` | `PROMPT_CONVOY_TERRAIN` 重写为枚举设计单（§3 schema + 候选地标注入） |
| `entry.ts` | `ai_generate_segment_terrain`：none 档 → 校验设计单 → 编译 → 断言 → 落盘；门闸接收掩码并补 2~4 号断言 |
| gid 白名单 | 三处硬编码收敛到 `terrain.<id>.json` 的 palette 单源；`ALLOWED_GIDS` 删除 |
| `convoy_terrain/agent.py` | 同步：校验设计单，compose 走 esbuild 桥（`segment_cli.mjs` 增 `op:"compose"`） |
| `terrain.<id>.json` | 新增 `landmarks` 字段 |
| `terrain-sample/*.json` | 补 `walkband` / `tileable` / `blockedCells` |
| 编辑器面板 | 「设计单」折叠展示 + 语义图视图（直接看布局，不看皮肤） |

## 9. 测试与验收

- **编译器单测**（`terrainCompose.test.mjs`，node 直跑）：五条不变量 × 六地形 × 多套设计单（含极端：无地标、4 个 zone、
  width=110 与 149、dip 形状）；确定性（同输入同输出）。
- **schema 单测**：合法 / 非法设计单（未知地标词、span 不相接、beats 少排多排）→ 归并与对齐行为。
- **碰撞回归**：把 F4、F5 的两个探针固化成测试——拼装器路径与样例路径上，从出生点洪泛都不可达行 ≤3 与行 19。
- **等价性**：编辑器经桥执行与游戏前端编译同一 TS 文件，同一设计单输出哈希一致。
- **端到端**：编辑器「Agent 测试图」× 3 段（正常 / 强制 L0 / 未知地标词），记录延迟；dev-host 真机进段验证
  对象落点、可走带连续、重进段重放不再调用。
- **回归**：现有 35 个单测全绿。

## 10. 实施顺序

| 步 | 内容 | 依赖 | 见效 |
|---|---|---|---|
| **M0** ✅ | 现存缺陷修复：`buildSegmentTiled` 与两条覆盖路径输出 `ignoreTileFlags` + `blockedCells`；segmentRev 触发渲染/碰撞重建 | 无 | 堵住走出路面的漏洞与样例隐形障碍 |
| **M1** ✅ | 编译器骨架：语义图 + 掩码 + 锚点 + 默认设计单 + A 包（现有 8 砖，路缘归位）+ 白名单单源 + 门闸补断言 | 无 LLM、无新素材 | 可走性有真相源；六地形布局分化 |
| **M2** ✅ | 枚举设计单接入：提示词 + 双端 + none 档 + 落盘重放 + 淡化切换；beats 驱动敌人/NPC 锚点；六地形地标词汇 | M1 | 每段布局随叙事变化，2~4s |
| **M3** ✅ | A 包扩充：terrain.<id>.json 增 `tiles` 多候选表（填充砖 per-cell、墙/地标精灵 per-instance）+ 门闸/合并白名单扩为 palette ∪ tiles | M1 | 六地形路面/密带/地标分化 |
| **M4** ✅ | 编辑器设计单编辑（compose 端点 + 面板「📐 默认设计单」/「🔧 按此设计单重编」）+ **B 包 v0**：样例插画裁语义条带烘成专属图集（terrain-materials/<id>.png），材质 B = 编译器布局 + 插画纹理池，地图自带 tilesets[0].image（零渲染器改动，复用样例专属图集通道） | M2、M3 | 插画级地面 + 编译器布局（无整图循环重复） |

### B 包 v0 实施记录（2026-12-06）

- 图集烘焙：`.cache/convoy-terrain/build_material_atlas.py` 从 terrain-sample 插画裁带（road 4 行/shN 2/shS 2/bN 2/bS 4）+ 拷 A 精灵到尾部 → `maps/images/terrain-materials/<id>.png`（双写）；行带映射按各地形样例的取证图（98 系样例路面在行 20-23，ruins 18-21，camp 27-30）。
- terrain.<id>.json 增 `materialB` 声明（atlas/columns/rows/sprites）；`composeLayers(res, ref, surface, seed)` 统一调度：ref.materialB 存在走 `applyMaterialB`，否则 A 包。
- B 包 ground 全部图集 gid（列循环 mod cols，接缝由渲染层镜像平铺吸收）；**不叠像素地标精灵**（插画面自带废车/路灯等细节，像素精灵会风格混搭）；地标的玩法意义由锚点承担。
- 地图 tiled.tilesets[0] 换成 B 图集 → 游戏（sampleTilesetFor）与编辑器（mapTileset / activeTileset / onTerrainResult）复用既有「自带图集」通道，零渲染器改动。
- 白名单：B 地图 gid = 图集编号，merge 跳过过滤（前端 mergeAgentTerrain 的 ownAtlas 分支 / python merge_layers allowed="ALL"）。
- 已知限制：camp 样例只有 43 列宽，纹理循环周期短（同一建筑约 2 次/段）——后续给 camp 生成一张 98 列宽的地带插画即可消除；B 包 landmark 不渲精灵后，`materialB.sprites` 保留作未来「插画地标切片」的挂点。
- 预览：`.cache/convoy-terrain/m4-B-preview.png`（六地形插画级地面 + 编译器布局）。

### M3 实施记录（2026-12-06）

`tiles` 表槽位：grass / grassAlt / edge / roadMain / roadWorn / crack / band / scatter / landmark{kind}。
两条实测教训（首版雪花噪点后的修正）：
1. **同 description 组里混着带透明边的边角砖与暗色变体**——填充槽只收「完全不透明、无半透明边、亮度 60~235」的纯填充砖（全图集仅地板族有：stone floor 35 / dirt 54 / wooden floor 20 / grass 3）；
2. **墙/树/物件精灵带透明边，per-cell 挑会切碎**——band 整段共一个 gid、每个地标实例共一个 gid。
暗色变体只进 `crack` 槽（worn run 内 22% 概率），混进主路会像洞。

## 11. 决策记录（2026-12-06 用户确认「按建议来」）

| # | 问题 | 决策 |
|---|---|---|
| D1 | M0 是否先单独修 | ✅ 先修（已实施） |
| D2 | 材质升级路线 | ✅ A 包先行、B 包跟上 |
| D3 | beats 是否驱动对象层 | ✅ 做；范围限定敌人与 NPC 站位（宝箱留拼装器：宿主账本进段时已送，事后改位会脱节） |

## 12. 实施现状（2026-12-06 收官）

### 12.1 一句话现状

v2.1 三层架构已全链路上线：**agent 只出枚举设计单（2~4s，none 档），程序编译器出语义图 + 碰撞掩码 + 对象锚点，材质层按「B 包插画纹理池（默认）→ A 包像素砖多候选 → C 包样例整图（掷骰）」三级供图**；碰撞以地图级 `blockedCells` 掩码为唯一真相源；43 个单测全绿。

### 12.2 实际运行链路（进段时序）

```
进段 prepareConvoySegment
  ├─ buildSegmentTiled 拼装器先出图（玩法零等待）+ blockedCells 掩码   ← M0
  ├─ requestSegmentTerrain：
  │    1) 样例掷骰（pluginData convoy_settings.sampleRate，默认 50%）
  │       命中 → C 包：样例整图裁 20 行循环平铺覆盖注册（不调 LLM）
  │    2) 未命中 → L0：defaultBlueprint（每地形预设，零 LLM）
  │       → compose 语义图/掩码/锚点 → composeLayers（materialB 存在走 B 包插画纹理，
  │         否则 A 包像素砖）→ 覆盖注册 + segmentRev++（App 重建渲染/碰撞 + 300ms 淡化）
  │    3) 发 ai_generate_segment_terrain（reasoningEffort=none，120s 超时）
  │       entry：重放（convoy_design:<seg> 已存设计单 → 直接编译，零 LLM）
  │       → LLM 出设计单 → validateBlueprint → alignBeats（名额对齐 meta）
  │       → compose → composeLayers → convoy_terrain:<seg> 落盘
  │       前端 onHostState 收 done → mergeAgentTerrain（掩码/锚点/tilesetB 下发生效）
  ├─ requestRoadsectionInfo（叙述 + 分叉文案，失败静默）
  └─ convoy_seg_enter（宝箱账本；宝箱不参与锚点重摆）
```

### 12.3 三层现状与关键机制

| 层 | 现状 | 要点 |
|---|---|---|
| ① 设计 | `PROMPT_CONVOY_TERRAIN` = 枚举设计单契约（road/zones/landmarks/beats，零 gid）；userPrompt 四段注入【可用地标】 | 地标词汇在 terrain.<id>.json `landmarks` 字段；beats 名额以 meta 为准（模型只会少排） |
| ② 布局 | `terrainCompose.ts`：schema 校验/语义图/blockedCells/锚点/五条不变量/六地形默认设计单 | 路面曲线恒穿可走带中心（行 10~11，出生点/出口固定行 10）；边界密封由行带掩码构造性保证 |
| ③ 材质 | `terrainMaterials.ts`：`composeLayers` 统一调度 | **B 包**（materialB 声明存在即默认）：样例插画裁带烘的专属图集 `maps/images/terrain-materials/<id>.png`，地图自带 tilesets[0]，零渲染器改动；**A 包**（回退）：palette ∪ tiles 多候选像素砖，路缘归位/磨损成团/crack 暗缝；**C 包**（掷骰命中时）：样例整图。B 包不叠像素地标精灵（插画面自带细节） |
| 碰撞 | `blockedCells` 掩码唯一真相源；图集 blocked 标志作废（`ignoreTileFlags:true`） | 修复了两个上线缺陷：树墙带 43% 可穿（wall 7858 实为石地板）、样例切片 gid 撞 blocked id 的隐形墙（废墟 80 格/营地 27 格在玩家行） |
| 对象 | beats 锚点驱动敌人/NPC 站位（`applyAnchors`）；宝箱留拼装器 | 锚点 where：behind_cover 贴地标靠路侧 / open_road 路中 / roadside 路肩 |
| 刷新 | `segmentRev`（覆盖注册 +1）→ App watch 重建 mapCfg/walkGrid/bake + 300ms 交叉淡化 | 修复「覆盖到达后要重进段才生效」 |
| 门闸 | entry `validateTerrainLayers`：白名单单源 = `allowedGids(ref)`（palette∪tiles）；ground 行 4~19 无洞断言 | B 地图（自带图集）merge 跳过白名单过滤（前端 ownAtlas 分支 / python `merge_layers allowed="ALL"`） |

### 12.4 编辑器（地形路段编辑器）现状

- 「🤖 Agent 测试图」：设计单流（与游戏内同一提示词/编译器/校验/合并，桥 `segment_cli.mjs op=compose` 保证两侧零漂移），结果附「📐 路段设计单」可编辑文本框 +「🔧 按此设计单重编」；
- 「📐 默认设计单」：零模型直出（`POST /convoy-terrain/compose`，缺省 = defaultBlueprint，与游戏 L0 同路径），秒出；
- compose/agent 结果自带 B 图集时编辑器自动加载渲染（onTerrainResult → mapTileset / activeTileset）。

### 12.5 验证状态与边界

- **43 个单测全绿**（`backend/tests/test_convoy_terrain.py`）：新增 TestSegmentSeal（16 段洪泛不漏）、TestSampleMask（六样例无隐形墙）、TestWalkRuntime（游戏自家 collision.ts 真跑 resolveMove：旧口径漏、新口径封）、TestCompose（不变量/确定性/极端设计单/schema 拒绝）、TestMaterialB（B 图集 gid 范围/零洞/无像素精灵）。
- **浏览器内验证尚未做**：本地 mock 宿主没有 convoy 动作，车队流程本地起不来（用户玩车队走部署机）。部署/重启后在用户实例用 bsk 验证：进段观感（B 包插画地面）、走位（树墙外不可出）、重进段重放（设计单命中不再调 LLM）、样例掷骰两态（`window.__forceSample`）。
- 编辑器后端 8010 / dev-host 3000 均为用户实例，已按需重启（2026-12-06 8010 旧进程已清，用户重启后吃到新代码）；entry.js 已随每次 entry.ts 改动重编译。

### 12.6 遗留与后续选项

| # | 项 | 说明 |
|---|---|---|
| R1 | camp 纹理循环周期短 | 营地样例仅 43 列宽，一段内同一建筑约出现 2 次；生成一张 98 列宽的营地地带插画并重烘 B 图集即可消除 |
| R2 | `build_material_atlas.py` 沉淀进技能 | 目前在 `.cache/convoy-terrain/`；样例行带映射（BANDS 表）写死在脚本里，换样例后要重跑 |
| R3 | 部署机同步 | 三仓库副本（workshops / plugins vue public / 部署机 DB+插件）需按既有流程同步；tbg 重打包后 B 图集（maps/images/terrain-materials/）才会进包 |
| R4 | L2 分区 / 插画地标切片 | 已砍/挂点保留（materialB.sprites），暂无需求 |
| R5 | 材质 B 的 landmark 精灵变体 | materialB.sprites 每 kind 仅 1 个拷贝；未来做插画地标切片时在此扩展 |

### 12.7 关键文件清单

| 文件 | 角色 |
|---|---|
| `plugins/convoy-doomsday/vue/src/convoy/terrainCompose.ts` | 布局编译器（单源，游戏/编辑器/桥三方共用） |
| `plugins/convoy-doomsday/vue/src/convoy/terrainMaterials.ts` | 材质调度 composeLayers + A/B 包 + allowedGids |
| `plugins/convoy-doomsday/vue/src/convoy/segmentMap.ts` | 拼装器 + segmentBandMask/segmentBlockedCells |
| `plugins/convoy-doomsday/vue/src/convoy/convoySegment.ts` | 样例掷骰/L0 覆盖/merge/锚点/segmentRev |
| `plugins/convoy-doomsday/entry.ts`（entry.js 已重编译） | 设计单流 handler、重放落盘、门闸 |
| `plugins/convoy-doomsday/src/agents/plugins.prompts.ts` | PROMPT_CONVOY_TERRAIN（枚举设计单契约） |
| `maps/terrain/terrain.<id>.json`（双副本） | palette / tiles / landmarks / materialB 声明 |
| `maps/images/terrain-materials/<id>.png`（双副本） | B 包专属图集 |
| `backend/convoy_terrain/{agent.py, assembler.py, segment_cli.mjs, routes.py}` | 编辑器侧同链路（设计单流 / 桥 / compose 端点） |
| `backend/tests/{test_convoy_terrain.py, ts_oracle.mjs, fake_llm.py}` | 43 单测（oracle 跑插件原函数） |
| `.cache/convoy-terrain/build_material_atlas.py` | B 图集烘焙脚本（→ R2 沉淀） |
| `.cache/convoy-terrain/m3-L0-tiles.png` / `m4-B-preview.png` | A 包 / B 包预览取证 |
