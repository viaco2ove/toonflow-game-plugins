# 暗夜狼人杀（werewolf-chat）

Toonflow-game 宿主里的单人狼人杀 minigame 插件：立绘舞台 + 逐句字幕 + 一轮一轮的发言、投票、夜间技能。
默认「脚本引擎」不依赖任何模型即可跑完整一局；切到「大模型引擎」时发言走宿主模型槽（`storyMiniGameModel`），超预算或失败自动回退脚本台词。

- 插件 id：`com.toonflow.minigame-werewolf-chat`
- 类型：`minigame` / `interaction: turn-based` / `fullscreen: true`
- 入口：`ui/game.html`（由 `vue/` 工程构建产出）

## 目录

```
werewolf-chat/
├─ manifest.json          # 插件声明（minigame + sidebar 命令 #暗夜狼人杀）
├─ entry.ts               # 规则引擎源码（阶段机 / 板子 / 双层 AI）
├─ entry.js               # entry.ts 经 esbuild 编译后的产物，宿主实际加载它
├─ test/sim.mjs           # 无宿主无模型整局自测
├─ ui/
│  ├─ game.html           # 构建产物（单文件内联 JS/CSS）
│  └─ assets/portraits    # 立绘 720×960
│     assets/avatars      # 头像 200×200
└─ vue/                   # 前端工程（Vue 3 + Vite + vite-plugin-singlefile）
   ├─ index.html
   ├─ vite.config.ts      # base "./"，outDir ../ui，CONN/production 时单文件内联
   ├─ scripts/rename-entry.mjs
   ├─ public/assets/**    # 构建时原样拷到 ui/assets/**
   └─ src/
      ├─ main.ts / styles.css
      ├─ App.vue           # 场景层 + 顶栏 + 座位轨 + 立绘舞台 + 字幕 + 行动条 + 面板
      ├─ types.ts          # 与 entry 的 state 字段对齐
      ├─ bridge.ts         # postMessage 桥 + ?demo= 本地预览兜底
      ├─ mockHost.ts       # 预览假状态（不跑规则）
      ├─ composables/useGame.ts
      ├─ components/       # SceneLayer / TopBar / SeatRail / PortraitStage / SubtitleBar / ActionBar
      └─ panels/           # PanelShell / Lobby / Reveal / Ask / Result / Replay
```

## 构建

```bash
cd plugins/werewolf-chat/vue
npm install          # 首次
npm run build        # 产出 ../ui/game.html，并把 public/assets 拷到 ../ui/assets
```

规则引擎改动后要重新编译 `entry.js`：

```bash
npx esbuild entry.ts --outfile=entry.js --format=esm --target=es2020
```

## 本地调试

```bash
cd plugins/werewolf-chat/vue
npm run debug                                    # 本地引擎直跑，能打完整一局
npm run debug -- --story "某个故事" --conn       # 带故事名 + CONN（输出形态同宿主）
npm run debug -- --demo table                    # 只对版式的静态假场景
npm run debug -- --port 5300 --no-open
```

没有宿主时前端会直接 `import ../entry.js` 把规则引擎当后端跑（`src/localEngine.ts`），
所以 dev 页面点「开始发牌 → 确认身份 → 发言 → 投票 → 结算」是真走的引擎，不是假状态。
`vite.config.ts` 里已开 `server.fs.allow` 放行上一级目录。

只对版式（静态假状态，不跑规则）：

```
ui/game.html?demo=lobby | table | ask | night | result
```

规则引擎与前端一起改完后：

```bash
npm run engine    # entry.ts → entry.js
npm run sim       # node ../test/sim.mjs 40
```

## 装进宿主

```bash
python -m toon_plugins plugins --install-all
# 或只装这一个
python -m toon_plugins --root . plugins -i werewolf-chat
```

打包产物：`plugins_tbg/werewolf-chat-0.2.0.tpg`（zip 根目录即插件目录内容）。

## 协议

iframe 与宿主走 postMessage，全部规则在后端 `handle_action`：

| 方向 | 消息 |
| --- | --- |
| 插件 → 宿主 | `tf_plugin_loaded` / `tf_plugin_tick {action, params}` / `tf_plugin_action {kind:"done"\|"abort"}` |
| 宿主 → 插件 | `{type:"tf_plugin_state", state, actions, response}` / `{type:"tf_plugin_tick_halted"}` |

action：

| action | 作用 | 慢锁 |
| --- | --- | --- |
| `open` / `tick` | 读状态，首次给 lobby | |
| `set_options` | 改板子 / AI 档位 / 节奏（仅开局前） | |
| `start` | 发牌开局 | ✓ |
| `reveal_ack` | 确认身份，进第一夜 | |
| `advance` / `advance_ai` | 推进一个场景 | ✓ |
| `player_action` | 玩家抉择 `{kind, option}` 或发言 `{kind:"speech", text}` | |
| `player_speech` | 同上（文本分支） | |
| `replay_generate` | 生成本局复盘 | ✓ |
| `exit` | 退出 | |

`state.pendingAsk` 出现时前端弹面板，`await` 为 `continue / input / end` 决定行动条状态。

## 选人：用故事里的角色 + 宿主立绘

- 后端把宿主注入的 `ctx.roles`（故事运行时玩家 + 在场 NPC）转成 `state.roster`，
  每个角色带 `avatarPath`（宿主立绘）与 `avatarBgPath`（角色画布图）。
- 开局面板「上场角色 · 从故事里点人」里点谁，谁就按点击顺序落座；
  没点满的座位由插件内置 10 人（`vue/public/assets/portraits/01..10.jpg`）补位。
- 立绘解析在 `vue/src/hostAssets.ts`：
  `avatarPath` 是站内绝对路径（`/1/game/…`）→ 直取宿主 origin；
  插件相对路径 → `/plugin/getAsset?token=…`；都取不到 → 回落内置图。
  所以**同一套 UI 既能在宿主里用宿主的立绘，也能裸跑**。
- 座位轨的小头像用同一张立绘靠 `object-position` 裁脸部，不需要另生成头像。

## 地图集（tbg）：ui / 规则 / 事件

- 一个故事一套，装法见 [`md/curr_design/werewolf-chat/地图集安装.md`](../../md/curr_design/werewolf-chat/地图集安装.md)。
- 读 `map_visual:<故事名>`（`sessionId="all"` 模板），用浏览器原生 `DecompressionStream("deflate-raw")` 解 zip，零依赖。
- 能改的东西：`background`（牌桌背景画）、`palette`（金/血主题色）、
  `rules.allowBadge`（关掉警徽竞选）、`events`（每天天亮插一条叙事事件）。
- 三级兜底：故事包 → `mapset:<故事>` 临时覆盖 → 内置「暗夜牌桌」。

## 规则范围

- 角色 8 种：村民 / 狼人 / 白狼王 / 预言家 / 女巫 / 猎人 / 守卫 / 白痴，演员表 10 人（11~12 人局按座位复用立绘）
- 板子 5 种：8 人局（屠城）、9 人局（屠城）、10 人局（默认，屠边）、11 人局、12 人局
- 夜间顺序：守卫（不可连守）→ 狼刀 → 女巫（解药不可自救 / 毒药各一次）→ 预言家
- 白天：首日警徽竞选（上警 / 警上发言 / 警下投票，平票流失）→ 逐人发言（每人一次）→ 放逐投票 → 平票无人出局 → 遗言 → 猎人开枪 / 白狼王自爆 → 警徽移交
- 白痴翻牌免死一次、失去投票权
- 胜负：屠边局杀完神或杀完民即狼胜；屠城局必须清完好人；狼人全出局则好人胜

## AI 双层

- **脚本引擎**（默认）：`suspect` 嫌疑值驱动票型，发言按人格模板拼；零模型调用，秒回。
- **大模型引擎**：`ctx.tsApi.agent.run({channel:"text", systemPrompt, userPrompt})`，预算 极速 12 / 均衡 40 / 电影 80 次，超预算或抛错自动回退脚本台词。

## 自测

```bash
node test/sim.mjs 40     # 无宿主、无模型，自动作答所有抉择
```

最近一次：40/40 局全部跑到 `GAME_END`，平均 3.5 天 / 47 步。

## 已知边界

1. 脚本脑不会推理：好人胜率只有约 10%（狼胜 36/40），这是「按嫌疑值投票」的应有结果；接大模型引擎才有真实对抗性。
2. 大模型引擎当前是「异步旁听」：模型返回的台词会记进 log 供复盘，但当场字幕仍用脚本台词，避免回合被网络拖住。要改成真同步需宿主侧支持 await tick。
3. 白狼王自爆只在人类玩家是白狼王时提供选项，AI 白狼王不自爆。
4. 警上 PK 发言（平票后的二次发言）未实现，平票直接判警徽流失。
5. 11/12 人局没有独立立绘，按 `seat % 10` 复用。
