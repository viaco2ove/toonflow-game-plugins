# 暗夜狼人杀 · werewolf-chat

Toonflow-game 的 **minigame 插件**：暗夜电影风立绘舞台 + 单人单调发言 + 完整警徽/夜间技能规则。
默认「脚本 AI」零模型调用即可跑完整一局；切到「大模型」走宿主 `storyMiniGameModel` 通道。

- 插件 id：`com.toonflow.minigame-werewolf-chat`
- 版本：`0.2.0`（M0 骨架 + M1 完整规则 + ScriptedBrain）
- 入口：`entry.js`（**自包含单文件 ESM，无任何 import**，可直接走宿主影子模块热加载）
- 界面：`ui/game.html`（单文件，内联 CSS/JS，响应式）
- 设计来源：`md/curr_design/werewolf-chat/狼人杀插件.设计方案.md`
- 视觉基线：`md/curr_design/werewolf-chat/prototype/prototype-diagram`（v4.1）

## 安装

```bash
# 仓库根目录执行；需要 Toonflow-game 服务在运行
python -m toon_plugins plugins -i werewolf-chat --skip-build
```

脚本会把插件上传安装，并在 `plugins_tbg/` 落一份 `werewolf-chat-0.2.0.tpg`（可直接分发给别人）。
也可以在前端「插件」页上传 `plugins_tbg/werewolf-chat-0.2.0.tpg`。

## 自测（不需要宿主、不需要模型）

```bash
cd plugins/werewolf-chat
node test/sim.mjs 25      # 跑 25 局，覆盖 8/9/10/11/12 人局
```

只做两件事：`import entry.js` → `handle_action('start')` → 循环 `advance` / `player_action` 直到 `GAME_END`。
跑不通即引擎有死循环或非法状态。

## 界面预览（脱离宿主直接开）

`ui/game.html` 在 `window.parent === window` 时自动进「设计预览」模式：

```
ui/game.html?demo=lobby     开场配置
ui/game.html?demo=table     牌桌（立绘发言）
ui/game.html?demo=ask       放逐投票面板
ui/game.html?demo=night     女巫夜间抉择
ui/game.html?demo=result    结算
```

## 协议

iframe ↔ 宿主只用四个消息：`tf_plugin_loaded` / `tf_plugin_tick` / `tf_plugin_state` / `tf_plugin_action`。

| action | 慢动作 | 说明 |
| --- | --- | --- |
| `open` / `tick` | 否 | 拿初始状态；无局时返回 `LOBBY` |
| `set_options` | 否 | 改板子 / AI 档位 / 报价档 |
| `start` | 是 | 发牌，返回 `SETUP` + 身份卡 |
| `reveal_ack` | 否 | 确认身份，进入第一夜 |
| `advance` | 是 | 推进一步（一步 = 一段发言 / 一次夜间结算 / 一次投票），到停止点即返回 |
| `player_action` | 否 | 人类抉择：`{kind, option}` 或 `{kind, text}` |
| `player_speech` | 否 | 自由发言（不进规则） |
| `replay_generate` | 是 | 生成复盘时间线 |
| `exit` | 否 | 退出对局 |

`slowActions` 已在 `manifest.json` 声明（`start/advance/advance_ai/replay_generate`），命中走宿主慢锁，不挡帧 tick。

### 状态

`state.v = 1`，宿主原样持久化。关键字段：

```
phase / day / board / players[] / humanSeat / badge / night / votes
speeches[]（最多 40 条） / log[]（最多 160 条） / queue[]（本轮渲染队列）
pendingAsk{kind,title,prompt,options[]} / await:'none'|'continue'|'input'|'end'
aiMode:'scripted'|'llm' / pace / budget{calls,cap} / result / replayId
```

返回前统一过 `viewState()`：**别人身份不下发**（只有自己 + 结算时全亮），并附 `me` 私有块（查验记录、药剂余量）。

## 规则实现范围

- 角色 8 种：`村民 / 狼人 / 白狼王 / 预言家 / 女巫 / 猎人 / 守卫 / 白痴`
- 板子 5 档：8 人（3 狼预女猎 2 民·屠城）、9 人（+3 民·屠城）、10 人（2 狼+白狼王·预女猎守·3 民，默认）、11 人（+白痴）、12 人（+3 民）
- 阶段机 20 个 Phase：`LOBBY→SETUP→NIGHT_*→NIGHT_RESOLVE→DAY_BADGE_*→DAY_SPEECH→DAY_VOTE→DAY_RESOLVE→DAY_LAST_WORDS→HUNTER_SHOOT/WHITE_WOLF_KING_BOOM→GAME_END`
- 首夜有警长竞选（上警/警上发言/警下投票/PK），警徽决定白天发言起手位
- 夜晚顺序：守卫（不能连守）→ 狼刀 → 女巫（解药/毒药各一瓶，不可自救）→ 预言家查验 → 结算；守卫或解药都能救下刀口，毒药必死
- 白天：按座位顺序逐个发言（一人一次 `advance`）→ 放逐投票 → 平票无人出局 → 遗言 → 猎人可开枪 / 白狼王被推出可自爆带人
- 白痴被推出翻牌不死但失去投票权
- 胜负：狼全灭 = 好人胜；10~12 人局按**屠边**（神全灭或民全灭 = 狼胜），8/9 人局按**屠城**（好人全灭 = 狼胜）；场上 ≤2 人狼胜

## AI 双层

| 层 | 何时用 | 特点 |
| --- | --- | --- |
| `ScriptedBrain` | 默认；LLM 失败/超预算时 | 纯函数 + 种子随机，票型自洽（`suspect` 分随发言/查验累积），一句话模板按人格拼 |
| `LLMBrain` | `aiMode='llm'` | `ctx.tsApi.agent.run('werewolf-chat', {channel:'text', systemPrompt, userPrompt, timeoutMs})` |

- **发言单人单调**：一次只让一个角色说话，不聚合多人台词。
- **调用预算**：`fast 12 / balanced 40 / cinema 80`，超预算自动降级到脚本，绝不整局失败。
- 四级防线：LLM 失败 → 脚本兜底；非法选项 → 收窄到最近合法值；`pendingAsk` 给了 `options` 就一定能选。
- 宿主不持有插件提示词，`systemPrompt` 由插件自带（`ROLE_SYSTEM_TONE` + `personaPrompt`）。

## 目录

```
werewolf-chat/
├── manifest.json          插件清单（contributes.minigame + protocol.slowActions）
├── entry.js               规则引擎 + 双层 AI（自包含 ESM）
├── ui/
│   ├── game.html          全部界面（内联 CSS/JS，响应式）
│   └── assets/
│       ├── portraits/01..10.jpg   立绘 720×960（约 60~90KB，源图 17MB 已压）
│       └── avatars/01..10.jpg     头像 200×200
├── test/sim.mjs           无宿主无模型整局自测
└── README.md
```

资产由原型目录 `prototype-diagram/{portraits,avatars}` 的 PNG 转 JPEG 压缩而来：立绘原 1.7MB/张 → 0.07MB/张，头像 0.26MB → 0.02MB。

## 已知边界（下一步）

1. **M2 大模型档**目前只有单一提示词，没有按场景拆分的 persona 变体与语义纠正表（设计文档 §5.4 的完整四级防线）。
2. 脚本 AI 明显偏狼（实测 60 局：狼胜 45 / 好人胜 15），因为假脑子不会真推理、只能靠 `suspect` 分投票——**平衡性只在 LLM 档有意义**。
3. 未实现：复盘页的「多人视角回放」「导演场记」「金币/成长结算」「音效与语音（TTS）」。
4. 未做真机（mobile）联调；响应式断点为 `max-aspect-ratio:1/1` / `max-width:600px` / `max-height:560px`，headless 已验证 1180×720 / 1440×900 / 500×900 三档。
5. **隐藏信息**：`state` 里保存的是完整真相（引擎需要），下发即宿主持久化的同一份；前端只渲染该让你看的（自己身份 / 结算全亮）。同机单人玩法下这是可接受的折中，若要防「扒 devtools 偷看」，得把真相挪到插件目录的私有数据（`ctx.tsApi.pluginData`）而 state 只留公共视图。
