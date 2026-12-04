# 末日车队（convoy-doomsday）设计方案

> 版本 v0.1 · 2026-12-04 · 插件形态：toonflow 安装版（.tpg）
> id：`com.toonflow.convoy-doomsday` · name：`末日车队` · 命令：`#末日车队`

---

## 1. 定位一句话

**convoy-doomsday = toonflow-field-survival 的横版化、轻地图化版本**：把野外生存那套
AI 托管战斗/结算/角色参数卡链路整套搬过来，场景从封闭迷宫改成一条双向无限延伸的末世
公路。车队沿路行进，每一段场景由 agent 挑一份预制地图模板 + AI 背景图 + 路段描述与属性
动态拼装；图是缓存、世界是记录——车队可随时折返，回去过的段，搜刮/战斗/NPC 关系全部保留。

## 2. 代码策略（先复制再裁剪）

起步直接把 `plugins/toonflow-field-survival/` 整体复制到
`plugins/convoy-doomsday/`，再按新模型裁剪，**不重造轮子**：

**保留复用**：
- 权威战斗结算链（伤害/经验/掉落/参数卡回写）、实体注册 `entityRegistry`、事件引擎 `eventEngine`
- AI 托管 mcpTools 全套：`query_state` / `kill_mob` / `spawn_entity` / `clear_effect`（口径、successPattern 对齐）
- Vue + Vite 工程骨架、`bridge.ts` 宿主通信、`collision.ts` / `chunkTerrain.ts` 等基础模块
- 角色选择链路、物品/装备数据模型、奖励计算 `entry.py`

**裁剪替换**：
- 迷宫式大地图 / 锻造炼金 / 商店分支等与车队公路无关的系统
- 世界模型换成 §3 的路段轴 + 滑动窗口；载具、队友忠诚、油料耐久为新增层

## 3. 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 插件形态 | toonflow 安装版 `.tpg`（zip） | 同 `toonflow-field-survival`；manifest.json + entry.js/entry.ts + entry.py |
| 后端入口 | `entry.py` | 段落生成编排（调 `/plugin/agentRun`）、事件结算、奖励回写角色参数卡、plugin/data 读写 |
| 前端入口 | `entry.js`（编译产物）+ `entry.ts` 源码 | 选择面板（车队成员/车辆/出发）+ 事件总线，由 Vue 工程打包产出 |
| 游戏 UI | **Vue 3 + Vite 工程**（`vue/` 目录，同 field-survival 路线） | 横版卷轴：背景层（OSS 图）+ 载具层 + 交互弹层。组件化拆分：HUD / 场景卷轴 / 车队 / 成员面板 / 事件弹层；**不用原生 HTML 堆复杂交互**，避免页面一复杂就难改 |
| 生图 | 后端 `/plugin/agentRun`（agentName=field-survival-sprite-gener 或专用 agent） | prompt + refImages≤3 + size 自定义；返回 OSS URL |
| 持久化 | `plugin/data`（pluginId 本插件用 `com.toonflow.convoy-doomsday`） | 800ms 同 key 合并；get/set/list/remove |
| AI 叙事 | mcpTools 暴露 query_state / drive / interact | 宿主 LLM 读状态做剧情叙事 |
| 本地化 | `locales/zh-CN.json` | 同 field-survival |

**工程约定**：UI 代码全部落在 `vue/` 单文件组件里（`<script setup lang="ts">`），构建产物
拷入 `ui/` 供 manifest 引用；`ui/game.html` 只是打包后的壳。field-survival 的 `vue/`
目录（vite + vue + esbuild）作为工程模板直接参考复用。

## 3. 核心机制：双向滑动窗口地图

### 3.1 世界模型

- 公路建模为**有符号整数段轴**：… -2, -1, 0, 1, 2 …，0 段为出发营地。
- 段号是段的唯一身份。seed = `hash(seedBase + sessionId + 段号)`，段的一切生成结果由 seed 决定，**折返重进 = 按 seed 重生，世界一致**。
- 车队位置 `current` 是任意段号，前进（+1）后退（-1）均可；分叉见 §5.1。

### 3.2 图片窗口（LRU 语义，缓存与记录分离）

**不变式：current±1 两段必须已就绪；窗口最多持有 10 段的图。**

- **生成时机**：车队到达段 N 时检查 N-1 与 N+1——不在窗口则异步 agentRun（fire-and-forget，不阻塞对局；同段去重：inflight 集合）。即"开到 -1 / 11 边界时生成新场景"的推广形式。
- **删除时机**：新图入窗超过 10 张时，淘汰**离 current 最远一端**（不是固定删第一个）。一直向东则西端先淘汰；突折返时已生成的东段仍在窗内直接可用。
- **数据结构**：`Map<段号, 元数据>` + `Set` 窗口成员，淘汰时取 min/max 键中距 current 远者。折返、跳段不错删。

```
current=5 持有 1..10
  东行至 6 → 异步生成 11 → 入窗 11 张 → 淘汰 1
  掉头回 4 → 3 已在窗内零生成；折回 1 → 补生成 0/-1，淘汰 10
```

### 3.3 持久层结构（plugin/data）

```js
// dataKey: tf_convoy_scenes
{
  current: 5,
  window: { "1": {meta+imageUrl}, ... , "10": {...} },  // 图缓存，可淘汰
  visited: { "-3": {玩法痕迹, imageUrl:null} },          // 全量账本，永不淘汰
  seedBase: "..."
}
```

**图是缓存，世界是记录**：淘汰只删 imageUrl；事件结算、搜刮痕迹、NPC 关系留在
`visited`。出窗段折返靠近时（到 ±1 邻段时触发）按原 seed 重生成图，玩法状态从
`visited` 直接恢复。

### 3.4 生成与衔接

- prompt：统一风格前缀（末世基调 + 画幅）+ 段类型 + 天气 + 时段；refImages 塞**邻段已就绪一侧**的图保证色调/地平线衔接（单侧参考即可，不等两边齐）。
- 生图失败/超时：降级用纯色渐变占位 + 重试队列；不卡行进。
- 图只存 URL 不落盘；重进会话 URL 失效即按 seed 重生成。

## 4. 横版呈现与操作形态

### 4.1 操作形态（已定）

选 **4 方向移动 + 可跳跃**（沿用 field-survival 的操作手感），只是把场景效果做得更横版：
- 上下左右移动（WASD/方向键 + 触屏摇杆），支持跳跃越障（路障、废墟台阶、破损车辆）。
- 不采用《合金装备》式纯前后 + 纵向受限方案；上下方向保留为平台高度差/障碍跨越。

### 4.2 路段拼装流程（进入下一段前由 agent 完成）

车队将驶入段 N+1 时，后端编排一次拼装：

1. **挑模板**：agent 从地图模板池（prefab 地图 JSON，结构对齐 field-survival 的
   `ui/maps/prefabs/*.json`：tile layer / 墙体 / 实体摆放位）挑一份；模板池 =
   **兜底模板集**（内置通用末世场景）+ **故事专属模板集**（tbg，见 §7）。
2. **叠背景图**：按模板类型 + seed 调 agentRun 生成横版背景，refImages 衔接邻段。
3. **写路段属性**：段类型 / 天气 / 时段 / 描述文案 / 风险等级 / 敌人配置表。
4. **落持久层**：模板 id、imageUrl、实体摆放、事件痕迹写入 `visited`，折返可恢复。

### 4.3 风险分级（敌人配置口径）

| 路段风险 | 进入即刷怪 | 物资 | 典型事件 |
|---|---|---|---|
| 安全段 | 否；搜刮宝箱时才可能惊出 1 只野怪 | 宝箱/补给点较多 | 搜刮、NPC 对话、搭车客 |
| 危险段 | 是；进入即按配置分布野怪 | 中等，掉落更好 | 伏击、遭遇战、路障 |

### 4.4 画面层

- 背景层：当前段 OSS 横图 + 左右邻段拼接，行进时平滑滚动。
- 实体层：玩家/队友/NPC/敌人/宝箱/车辆精灵，按模板摆放位落位。
- 天气/时段由段元数据驱动滤镜（雨、雾、夜、沙暴）。
- 交互以停车事件弹层 + 段内实时战斗并行；不停也可在段内走动搜刮。

## 5. 玩法系统

### 5.1 分叉路

- 段元数据可携带 `forks: [{dir, label, condition}]`；支线用复合段号 `{main, branch}` 表示。
- seed 同样派生自复合段号，折返语义不变；前端在停车时展示路牌选择，宿主 AI 可通过 mcpTool 干预条件与文案。

### 5.2 载具

- 每辆车：耐久 / 油量 / 载重 / 速度 / 车型。油料是行进的核心资源（每段消耗，雨夜加倍）。
- 车辆可损坏（战斗/路况）→ 抛锚事件 → 修理/弃车抉择；多车编队允许分担。

### 5.3 NPC / 队友 / 敌人

- **队友**：出发时从故事角色中选择（复用 field-survival 的角色选择链路 + 会话角色 `settings.roles`）；随车有心情/忠诚/伤势状态。
- **NPC**：段上静态人物（幸存者营地、路霸商人、搭车客），以 `段号 + 实体 id` 定位；互动记录入 `visited`。
- **敌人**：路障伏击、游荡变异体、其他车队 PK；战斗结算复用 field-survival 的权威结算链（经验/掉落/参数卡回写）。

### 5.4 商店

- 段类型触发：加油站/流动商贩/幸存者营地，货架由段类型 + 随机 seed 生成。
- 货币：废土通货（瓶盖式）；物品系统对齐 field-survival 的物品/装备数据模型。

### 5.5 事件 modifier（段 = 背景 + 天气 + 事件池）

| 段类型 | 天气倾向 | 事件池 |
|---|---|---|
| 废墟城市 | 雾/夜 | 搜刮、幸存者营地 |
| 高速公路 | 晴/沙暴 | 伏击、追击战 |
| 加油站 | 任意 | 补给商店、油料抉择 |
| 桥梁/塌方 | 雨夜 | 路线分歧（分叉路） |
| 郊野农田 | 昏/晨 | 搭车客、变异体游荡 |

由规则按 seed 生成（不必每段过 LLM），LLM 只负责叙事包装。

## 6. 故事专属设定 tbg（地图集概念的替代）

convoy-doomsday 的"地图"全部动态生成，没有预置地图集；但保留 **tbg 设定包**概念，
作为**故事专属的素材与设定资源**：

```
ui.tbg（设定包）
├── maps/             # 专属地图模板池：prefab 地图 JSON（tile/墙体/实体摆放位），agent 挑这份
├── scenes.json      # 段类型图鉴：类型 id / prompt 模板 / 天气表 / 事件池 / 风险等级 / 生成参数
├── events/          # 故事专属事件脚本（战斗配置、对话树、抉择表）
├── entities/        # NPC、敌人、商人的原型图鉴（archetypeId → 属性/立绘引用）
├── vehicles/        # 载具图鉴（车型/属性/贴图）
└── style/           # 该故事的画风前缀、禁止词、参考底图（作为生成 refImages 的风格锚）
```

- 一个故事绑定一个 tbg → 该世界的公路只长出符合设定的模板、段与事件。
- 模板池两层：**兜底模板集**（插件内置通用末世 prefab）+ **专属模板集**（tbg/maps）；
  专属缺模板时回落兜底，保证裸装可玩。
- 无 tbg 时全部回落内置默认图鉴（通用末世设定）。

## 7. manifest 规划（contributes）

- `minigame`: `{ type: "convoy_doomsday", width: 960, height: 540, entry: "ui/game.html" }`（横版画幅）
- `sidebar`: `#末日车队`
- `mcpTools`（宿主 AI 接口，**对齐 field-survival 口径**，复用其 action 实现）：
  - `query_state`（read）：phase / current 段号 / 窗口段列表 / 坐标 / 油量耐久 / 队友状态 / 存活敌人列表（id、名字、血量、距离、最近敌人）/ 技能冷却 / 击杀数 / 最近事件
  - `kill_mob`（action）：对指定敌人普攻一次，走权威结算链（射程按武器）
  - `spawn_entity`（action）：按当前段敌人图鉴刷怪（archetypeId / count / 坐标）
  - `clear_effect`（action）：清除打击特效
  - `convoy_drive`（action，新增）：前进/后退/进分叉；触发窗口管理与路段拼装
  - `convoy_interact`（action，新增）：与段上 NPC/商店/事件交互
  - `convoy_scavenge`（action，新增）：停车搜刮宝箱/补给点

## 8. 目录骨架

```
plugins/convoy-doomsday/
├── manifest.json
├── entry.js / entry.ts        # 选择面板 + 事件总线（Vue 打包产物 / 源码）
├── entry.py                   # 窗口管理器 / 路段拼装编排 / 事件结算
├── vue/                       # Vue 3 + Vite 工程（UI 源码，复制自 field-survival 后裁剪）
│   ├── src/
│   │   ├── components/       # Hud / ConvoyWorld / MemberPanel / EventModal ...
│   │   ├── bridge.ts          # 与宿主 entry 通信
│   │   └── main.ts
│   └── vite.config.ts
├── ui/                        # 构建产物（壳 html + 打包 js）
├── ui.tbg                     # 默认设定包（§7）：maps 模板池 / scenes / entities / vehicles / style
├── locales/zh-CN.json
└── README.md
```

### 设计初稿
设定上是横板界面 路上有各种npc和 物资 ，有时有敌人。ai 托管能力有搬过来某种角度就是 toonflow-field-survival 的横板化，轻地图 化的效果。我甚至认为完成直接复制  toonflow-field-survival 的代码到 plugins\convoy-doomsday 再进行修改。
每次生成时从 地图地形 里获取一份预制的，agent 去挑。有兜底的地图集，也有专属的地图集。
agent 在去到下一个路段时 去挑选一个地图模板 然后加背景图，加路段描述和路段属性。有没有敌人等。安全的路段收集物资例如宝箱时可能除非一两只野怪。不安全的路段就是 直接一进去 就分别有野怪。
然后是横板是怎样的横板。 一种是上下左右移动可以跳的。一种是类似合金装备的只有前后和纵向的 也能跳。
既然是抄toonflow-field-survival  上下左右移动可以跳的 只是把效果做的更横板一点。

## 9. 里程碑

1. **M0 复制裁剪** ✅：整体复制 field-survival → 改 manifest/id/文案 → 砍掉迷宫/锻造等无关系统，跑通空壳。
2. **M1 窗口引擎** ✅：段号/seed/Map 淘汰/预生成去重 + plugin/data 持久化（纯后端，可单测）。
3. **M2 路段拼装** ✅：模板池挑选（兜底 + tbg 专属）+ prompt 组装 + refImages 衔接 + 安全/危险段敌人配置。
4. **M3 横版 UI** ✅：4 方向移动 + 跳跃、段内走动搜刮、HUD/成员面板/事件弹层。
5. **M4 玩法层** ✅：载具状态机、商店、NPC 互动、分叉路、遭遇战结算链（Python 侧复刻 field-survival 口径）均已落地并单测通过。
5b. **M4 收口** ✅：默认挂载切换为车队 UI（`?legacy=1` 兜底查看旧界面）；mockHost 接入 `convoy_*` 本地 TS 镜像后端（`convoyMock.ts`，窗口/拼装/载具/商店/NPC/分叉/遭遇战与 Python 同构），standalone 预览可完整试玩；`vite build` 通过并产出 `ui/game.html`。**遗留**：legacy `App.vue`/`mockHost.ts` 中野剩系统代码本体仍在（仅降级为兜底路径，物理删除待 M6 前最后确认依赖后进行）。
6. **M5 tbg 设定包** ✅：故事专属 pack（`workshops/convoy-doomsday/map_design/<故事>/convoy/pack.json`）—— 模板池引用 maps/prefabs 现成图块、专属敌人图鉴（新增辐射猎犬）、NPC 原型（新增解析神明信徒）、4 款载具定义、专属风格前缀。前端 `tbgPack.ts` 按 `?story=` 加载（进程内缓存，缺包/结构不合法回落内置兜底）；`convoy_init` 携带 pack 参数，Python 端重建 SegmentAssembler 并按 vehicles 预置编队。dev 故事数据根已从 `toonflow-field-survival` 全量替换为 `convoy-doomsday`（vite.config 16 处）。单测 `test_convoy_tbg.py` 通过。
7. **M6 mcpTools** ✅：manifest mcpTools 全部改为车队语义（7 个工具）：`ai_query_state`（seg/天气/风险/敌人 hp/载具状态/瓶盖摘要）、`ai_kill`（单次普攻权威结算，全灭自动结算奖励并写账本）、`ai_spawn`（当前段刷怪，图鉴口径一致）、`ai_clear_vfx`（轻特效实现，恒 0）、`convoy_drive`、`convoy_interact`（shop_open/buy/npc_meet/npc_interact/fork/fleet 统一分发）、`convoy_scavenge`（搜刮宝箱入账本 + 惊出伏击怪）。entry.py 对应 7 个 ai_*/convoy_* handler，`test_convoy_ai.py` 6 条单测通过。
8. **M7 路段生图 agent** ✅：agent 名 `convoy-doomsday-seg-img`（16:9 横版背景，提示词 `PROMPT_CONVOY_SEG_IMG` 内联插件自带）。链路：前端路段 meta 就绪（有 prompt、无 imageUrl）→ `ai_generate_segment_img` → entry.ts 调 `ctx.tsApi.agent.run` 生图（邻段 refImages ≤1 张衔接色调）→ 图片资产外置 pluginData `convoy_img:<seg>`（state 只写轻量标记，避免推送膨胀）→ 前端 `segImage.mjs` 从 pluginData 取图入内存缓存 → ConvoyWorld cover 绘制背景；失败静默回落渐变天空。esbuild bundle 通过、vite build 通过并更新 `ui/game.html`。
   - **★ 2026-12-04 整改完成（插件 AI 业务滚回插件仓）**：原宿主 `PluginAgentRunner.ts` 按名白名单硬编码分发 `field-survival-*` 属插件业务污染宿主，已整体删除。宿主仅保留通用 `PluginAiChannel.ts`（按 input 契约路由 text/image，agent 名仅日志；宿主持有的通用提示词表经 `promptCode` 字段提供，如 task-speaker-agent）。两个插件的全部 agent 业务（prompt 拼装 / JSON 解析 / sanitize / fallback / speaker parts 组装）迁至各自 `src/agents/pluginAgentClient.ts`，entry.ts 全部调用点改走 `pluginAgentRun(context, agentName, input)`。生图 input 增加 `channel:"image"`，`SEG_IMG_AGENT` 改回本插件名（不再借用 field-survival 路由名）。双插件 esbuild bundle 通过、宿主 tsc 通过（仅剩 install.ts 原有旧错误）。**原「遗留债务（宿主侧）」已清偿。**

### M4 落地清单（当前状态）
- 后端模块：`convoy_vehicle.py`（油量/耐久/修理/加油/编队状态）、`convoy_events.py`（货架/购买/分叉/NPC/抉择结算）、`convoy_combat.py`（遭遇战：start 展开敌人 / round 逐回合 / auto 自动到终局 + bounty 奖励与掉落表）；路段 `encounter` 类型（normal/shop/npc/fork）由 `convoy_segment.py` 按种子产出。
- entry.py 已挂 action：`convoy_fleet`（status/consume/damage/repair/refuel）、`convoy_shop`（open/buy）、`convoy_npc`（meet/interact）、`convoy_fork`、`convoy_battle`（start/round/auto）；状态落库键 `fleet / shop / npc / fork / money / battle / rewards`，胜利后 trace 写入窗口 `visited` 账本。
- 战斗结算口径（复刻 field-survival entry.ts）：敌人由 archetype count 展开；伤害 = max(1, atk×浮动 − def)，10% 暴击 ×1.5；速度排序出手；掉落表优先级 实体 dropTable → 全局 → DEFAULT_DROP_TABLE；击杀宝箱概率 0.3（对齐 KILL_DROP_CHEST_P）。
- 前端：`convoyStore.mjs` 补编队/货架/NPC/分叉/战斗状态与动作（engageBattle start→auto 链路）；`EventModal.vue` 按 fork/shop/npc/battle/loot 分类型渲染；`ConvApp.vue` 底部栏接修理/加油/商店/路人/分叉/交战；HUD 按编队平均油量耐久展示。
- 测试：`test_convoy_window/segment/vehicle/events/combat.py` 与 `convoy-movement.test.mjs` 全绿。

