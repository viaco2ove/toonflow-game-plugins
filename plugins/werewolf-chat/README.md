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

## 开局面板的三块新元素（v0.5.0，与原型 `01-开场与板子配置.html` 对齐）

用户在原型的开场页手写了三段结构，插件侧按同样的语义实现：

| 元素 | 位置 | 作用 |
| --- | --- | --- |
| 环境条 `.env-bar` | 标题下第一行 | 左条 `Debug(--conn) · <故事名>`：当前模式（`import.meta.env.MODE=debug/dev`）与宿主带来的故事名；右条 `地图集 · <名字> · <来源>`：`跨会话模板 · workshops` / `本会话覆盖` / `内置暗夜牌桌`，一眼看出这张牌桌的画风从哪来 |
| 角色（多选）`.chips/.chip` | 板子下面 | 每颗 chip = 宿主 `ctx.roles` 里的一个故事角色：圆形立绘（`avatarPath`，`object-position:50% 12%` 裁脸）+ 名字 + 落座序号角标；点一下选中落座，再点取消。没读到故事角色时退化成一行提示（开局默认用内置 10 张牌面） |
| 上传地图 `.map_upload` | 面板底部 | 选 `.tbg`（zip）/ `.zip` / `mapset.json` → 写 `t_plugin_session_data` 的 `map_visual:<故事>`（`sessionId="all"`，跨会话共享）→ 立刻重载画风并回显"已写入 <key> · <地图集名>"。宿主里走 `tf_plugin_data` op=set，本地 dev 写 `localStorage['wf_mapset:map_visual:<故事>']` |

面板内容多了之后操作按钮会滚出屏幕，所以 `PanelShell` 把内容包进 `.card__body`（`overflow:auto`），底部的「开始发牌 / 继续」常驻可见。

另外两处这一轮修掉的体验问题：

- **跳过这段**：以前打字机播放中这个按钮是 disabled，点不动也不推进（本地引擎 + 40 步之后必卡死）。现在 `skipPlay()` 会立刻补全当前字幕并结束播放，交给「继续」推进状态机。
- **结算十张牌面**：改成单排 10 张小牌（原型 09 的版式），不再被底部操作栏压住；牌面图改用 `portraitOf()`，故事角色显示宿主立绘。

## 本地联调：`npm run debug -- --story "…" --conn`（v0.5.1）

不带 `--conn` 时，dev 页的 `ctx` 只有 `{tsApi:null}`，角色池必然是空的——本地引擎根本没有宿主可读。`--conn` 就是补这半截：vite 侧起一个只读桥，把运行时库里这个故事的**故事角色**喂进 `ctx.roles`，立绘直接同源发出去。

```bash
cd plugins/werewolf-chat/vue
npm run debug -- --story "末哥超凡公路之诡异降临" --conn
```

链路（都在 dev server 里，不碰宿主）：

| 环节 | 实现 |
| --- | --- |
| 取角色 | `GET /__conn/roles?story=<故事>` → `scripts/conn_roles.py` 只读打开 `toonflow-app-run-db/db.sqlite`，从 `t_storyWorld.playerRole` + `settings.roles[]` 出 `{id,name,roleType,description,avatarPath,avatarBgPath,hp,level}`（`narratorRole` 跳过；故事名不精确时 LIKE 兜底）→ 结果内存缓存 5s |
| 发立绘 | `/1/game/…` 自动改写成 `/__conn/asset/1/game/…`，中间件从 `uploads` 根直读二进制并按扩展名给 MIME（`Cache-Control: no-store`，改了图立刻生效）；前端 `resolveAssetPath` 认 `/__conn/` 前缀走同源 |
| 灌 ctx | `src/connRoles.ts` 取一次并缓存；`localEngine.ensureCtx()` 把 `roles/worldName/worldId` 写进 `ctx`，`localBoot`/`localSend` 先 await |
| 退让 | 非 `--conn` 启动时 `/__conn/roles` 是 404，`fetchConnRoles()` 返回 null，选人池照旧为空、只用内置牌面 |

路径覆盖（换机器/换库时用）：

- `TOONFLOW_DB`：默认 `<vue>/../../../../toonflow-app-run-db/db.sqlite`
- `TOONFLOW_UPLOADS`：默认 `<vue>/../../../../toonflow-app-run-db/uploads`
- `WEREWOLF_PYTHON`：指定 python 解释器。**不要用 `PYTHON` 环境变量**——conda 环境里它常常是安装目录（`D:\ProgramData\miniconda3`），直接 exec 会 ENOENT。

实测（故事「末哥超凡公路之诡异降临」，worldId=50）：13 个角色全部落进 chips，开局选 3 个 → 座位 1/2/3 是陈野/褚澈/铁狮的宿主立绘（`origin=story`），其余座位由内置 10 张补位，能一路打到「狼人阵营获胜」并正常复盘。

## v0.6.0：声响 + 法官 + 场景（听觉与「像真的围着一桌」）

### 1. 音效与语音（以前「开关没区别」的三个真因都补了）

- **必须真的响**：`src/audio.ts` 用 WebAudio 现场合成，零音频文件打包。`sfx(name)` 支持 `bell/dawn/gavel/knock/tick/flip/death/win/lose/heart/click`；`ambience(venue)` 按场所起循环环境音（cafe 杯碟·bbq 炭火·rooftop 风·forest 虫鸣·故事厅低鸣）。**以前听不到**的第一因是 `AudioContext` 停在 suspended：现在 `boot()` 里每次 pointerdown/keydown 都试 resume，直到 `audioInfo().state === "running"` 才摘监听，并且设置面板会直接显示「音频：就绪 / 被浏览器拦着」。
- **必须真的念**：`src/voice.ts` 用 `speechSynthesis`，法官 pitch 0.72 / 旁白 0.9 / 角色按座位轮换音高。**以前没声**的第二因是取不到中文语音包就静默 return：现在没有 `zh-*` 也照念（交给系统按 `lang=zh-CN` 选），面板显示实际用的声线（本机实测 `Microsoft Huihui`，中文 6 个）。
- **必须能自证**：设置面板有「试听音效」「试听语音」两颗按钮 + 一行诊断「音频：就绪 · 语音：Microsoft Huihui（中文 6 个）」，听不到时能立刻判断是浏览器拦了还是没语音包。

### 2. 不再有「继续」按钮：倒计时自动推进 + 设置面板 + 法官

- **自动推进**：能继续时主按钮变成倒计时圆环（`6s 自动`），到点自己走；手动点也可以，点了立刻收掉倒计时。只作用于 `await=continue`，**不会替你在抉择面板选人**（`待你抉择`）。设置里可关、停留 3/5/8/12 秒。
- **设置面板**（顶栏齿轮 / 底部齿轮，顶栏已提到弹层之上所以开局面板里也点得到）：音效开关+音量、语音开关+语速+试听、自动推进+停留秒数、场所环境音、字幕字号（小/中/大）、恢复默认。全部即时生效并写 `localStorage['wf_settings:v1']`。
- **法官（主持人）**：`src/scene.ts` 的 `judgeLine(phase, ctx)` 在 SETUP / NIGHT_START / DAY_START / 警徽 / 发言 / 投票 / 遗言 / 猎人开枪 / 移交警徽 / GAME_END 各说一句，**刻意不与引擎旁白重复**（引擎说「天黑请闭眼」，法官说「这桌上只剩一盏灯，铁盘上的油还在响之后就别再出声了」）。开口时：木槌声 → 立绘舞台整屏换成法官（黑袍+暗金面具+法槌）→ 字幕条带「法官」金标与法官声纹 → 念完停 760ms 再进引擎旁白。
- 同阶段只插一次判词（`lastJudgePhase` 去重），复盘/重开都会重置。

### 3. 两个场景（开局面板「场景」区）

| 模式 | 底图 | 判词 | 环境音 |
| --- | --- | --- | --- |
| **桌游模式** | 四张场所底图：深夜咖啡馆 / 街边烧烤摊 / 楼顶天台 / 深林空地（1280×720，压暗后当牌桌背景） | 每句都带该场所的具体细节（铁盘油响、风掀牌角、马灯烛火…） | 每处一套（炭火爆裂、杯碟、风扫频、蟋蟀三连） |
| **故事模式** | 不铺场所图，交给地图集（tbg）背景；没有地图集就是暗夜石厅 | 开场先念全局故事背景（`ctx.globalBackground`，截 96 字），之后按剧情阶段走 | 低频长鸣 + 烛火噼啪 |

`--conn` 桥为此补了 `intro`：`scripts/conn_roles.py` 从 `t_storyWorld.settings.globalBackground` 取，本地引擎写进 `ctx.globalBackground`，引擎再落成 `state.world.intro`，开局面板显示「故事背景」全文，法官开场就念它。

场景选择写 `localStorage['wf_scene:v1']`，`set_options`/`start` 都会把 `scene:{mode,venue}` 带给引擎，引擎只存不算分——**规则零改动**（`test/sim.mjs 12` 仍是 12/12）。

### 4. 新增文件与资源

- 前端：`src/{audio.ts,voice.ts,scene.ts,settings.ts}`、`src/panels/SettingsPanel.vue`
- 美术：`public/assets/scenes/{cafe,bbq,rooftop,forest}.jpg`、`public/assets/judge.jpg`（构建会复制到 `ui/assets/`；**dev 下必须放在 `vue/public/assets/`**，否则 vite 会拿 SPA fallback 返回 text/html 的假图片）
- 引擎：`state.scene`、`state.world.intro`、`start/set_options` 接受 `scene`

### 5. 验收边界

浏览器实测已过：场景 tab 与 4 张场所图/故事背景卡、开局面板顶栏齿轮可达、设置面板全项与诊断行、倒计时圆环自动推进（含 1s→0 走针音）、法官判词 + 法官立绘 + 法官字幕条（桌游模式带烧烤摊细节、故事模式念全球背景）、夜晚场所底图压暗但可见、`12/12` 局规则回归。

**听感只能靠状态自证**：headless/远控环境无法替用户「听」，验收口径是 `AudioContext.state === running` + `speechSynthesis` 有中文声线 + 面板诊断行；真机若静音，先看面板那行诊断，再查系统音量/静音键。


## v0.6.1：退出真的能退出（+ 法官判词去重）

- **「退出牌桌」不再占主动作位**：主操作组只剩「倒计时圆环主按钮 + 跳过」，退出挪到右下工具区图标，点一下弹确认条「要离席？这一局就不算数了 / 离席·留下」，选「离席」才真退——既不误点，也不会点了没反应。
- **点了真的会走**（原 bug）：旧 `leave()` 只发 `exit` 给引擎并把 `await` 改成 `end`，再调宿主 abort；dev 页没有宿主可 abort，于是「点了退出还坐在桌上」。现在 `leave()` 自己把牌桌收掉：停自动推进/语音/环境音、清历史与字幕、相位回 `LOBBY`（保留角色池与地图集，开局面板不会变成「没读到故事角色」），并给迟到的引擎回包加丢弃守卫（`leftAt`），宿主里仍然额外 abort 面板。
- **回大厅后可直接再开**：顶栏相位标签回「待开局」，`开始发牌` 正常新开一局（局号、身份重发）。
- **法官判词去重**：`NIGHT_START` / `DAY_START` 不再与引擎旁白重复「天黑请闭眼」「天亮了」，只讲「灯都灭了…」「睁眼吧…」。

## v0.6.2：开局选择记下来，下次自动回填

- 点「开始发牌」= 记住这一套：`场景模式 + 场所 + 板子 + 发言引擎 + 节奏 + 选的角色`，写 `localStorage['wf_lobby:v1']`（带 `story` 字段，换故事不硬套上一局的角色）。
- 下次进开局面板自动回填，面板底部有一行「已回填上次开局的选择（板子 / 引擎 / 节奏 / 场景 / 角色）」；点「开始发牌」后这行自动消失。
- 两个坑顺手修了：① 引擎回包里的 `board/aiMode/pace/scene` 是它自己的默认值，原来会把刚回填的选择盖掉 → 现在 `phase==="LOBBY"` 时不再覆盖本地选择；② 角色按 `id` 回填，故事里删掉的角色自动跳过，板子变小时按 `seatsNeed` 截断。

## v0.7.0：四路音频（台词语音 / 背景音乐 / 环境音 / UI 音效）

设置面板从「一堆开关」拆成四段，每段各有开关与自己的音量，互不牵连：

- **台词语音 三档**：`关闭` / `后端语音`（默认）/ `语音朗读`。
  - `后端语音`：插件发 `tf_plugin_tts{reqId,text,style}` 给宿主，宿主用当前会话的旁白/角色音色绑定（`narratorVoiceBinding()` → `resolveRuntimeVoiceUrl()`）合成，回 `audioUrl`，插件用 `Audio` 播；同一句合成过就缓存，不重复花钱。
  - 没有宿主（`npm run debug` 调试页）、宿主没实现该协议、超时或合成失败 → **自动回落浏览器朗读**，设置面板诊断行会写明回落原因，不打断对局。
  - `语音朗读`：原来的 `speechSynthesis`（法官低沉、旁白偏慢、每个座位音高不同）。
  - 新增「台词音量」，与语速分开。
- **背景音乐**：开关 + 音量 + 曲目下拉（自动 / 慢板主题 / 夜里的低鸣 / 雨夜钢琴 / 炭火 / 天台的风 / 深林）。全部 WebAudio 现场合成，仍然零音频文件；`自动` 按昼夜与场所挑（夜里切紧张版，白天按场所上色）。
- **环境音**：开关 + 独立音量（咖啡馆/炭火/天台/森林/故事厅）。
- **UI 音效**：开关 + 独立音量（钟声/木槌/翻牌/走针），右下角喇叭图标只管这一路。
- **修掉一个真 bug**：旧设置的音量滑条把 0~100 直接写进 0~1 的字段，`master.gain` 被写成 70 这种值——所以「音效打开/关闭听不出区别」。现在三条子总线（UI/环境/BGM）各自按 0~1 设增益。
- 宿主侧改动（`Toonflow-game-web/src/components/ScenePlay.vue`）：新增 `tf_plugin_tts` 处理分支 `handlePluginTts()`，用 `narratorVoiceBinding()/roleVoiceBinding()` + `resolveRuntimeVoiceUrl()` 合成并把相对地址补成绝对地址回给 iframe。

设置存储结构随之升级（`wf_settings:v1`），旧字段 `sfx/voice/sfxVol` 会自动迁移到 `uiSfx/voiceMode/uiVol`，不需要手动清缓存。

## v1.2.0：流程模式四档 + 一整局「像真的在玩」

### 设置 / 开局：流程模式（四档）

| 档位 | 谁在推进 | 发言顺序 |
| --- | --- | --- |
| 标准模式（默认） | 法官主持：点名「几号，你说」、环节前后报幕、收票时说一句 | 按座位轮流，每人一位 |
| 沉浸模式 | 角色自己抢话：一段「七嘴八舌」= 2~3 人开口 + 随机插嘴 + 有人沉默，然后把话筒递给你 | 松散，随时能接；只有投票 / 天黑才倒计时 |
| 旁观模式 | 整桌 AI 打完，你在旁边看（不占座位，也就没有身份牌那一屏） | 同标准 |
| 流程模式 | v1.2 以前的老规矩 | 固定轮流，无插话、无追加 |

选择走 `start` / `set_options` 的 `flow` 字段，落在 `wf_lobby:v1`，下次进开局面板自动回填（回填提示里也带「流程」）。

### 点「开始发牌」之后的整局结构

1. **进场**（`INTRO`）——先讲这是哪儿：桌游模式按场所给不同进场词（咖啡馆/烧烤摊/天台/深林），故事模式用地图集/故事的全球背景；再讲「你坐在几号，牌上写着谁」。
2. **规则**（`RULES`）——一张规则卡：人数与狼数、昼夜流程、胜负、警徽、出局翻牌。`念一遍` 走当前语音档整段朗读（`speakAll`：say 档浏览器排队念，host 档一句合成完再合成下一句），`合上，开局` 直接进夜。
3. **环节**——天黑/天亮/投票/验人这些照旧，法官判词 + 语音，开语音就念。
4. **过场**（`cutscene` 拍子）——天黑、天亮、有人倒下，整屏压暗 + 一行判词（`CutsceneLayer`），1.3~1.7 秒自己散场，不挡操作；过场在最前面时不再叠法官台词（否则一按跳过会连过场一起掐掉）。
5. **休闲**（白天 `DAY_SPEECH`）——行动条上方一条 `.leisure`：买杯热的 / 点几串 / 灌口凉水 / 私聊两句 / 只是听着。引擎只演气氛，不改规则数值；私聊会随机给一句邻座的低声话。
6. **结束 / 退出**——结束照旧出结算面板；退出真的回开局面板（0.6.1 的行为保留）。

### 这一版顺带修掉的真 bug

- `useGame.ts` 里有个本地 `speak()` 把 `voice.ts` 的 `speak` 整个遮蔽了 → 台词语音从来没从字幕链路触发过；已改名 `submitSpeech`。
- 人类预言家一晚会被告知「再验一个」：`nightStep('seer')` 没有「今晚已验」的守卫，验完再进来又问一次；已加 `if (n.seerTarget != null) return false`。
- 同一阶段队列变长时（沉浸模式追加发言）会把前面念过的拍子重念一遍；已按 `kind|seat|t` 记 `playedKeys` 去重。
- 规则卡上的「合上」在字幕还在播时点不动（`advance()` 要 `await==='continue'` 且不在播放）；改为 `skipAndAdvance()`：先掐播放再往前走。

## v1.3.0：发言能说不能只打——麦克风按钮

### 用起来

发言面板（`speak / last_words / badge_speech / pk_speech`）里，输入框下面多了一个 `语音输入` 圆钮：

| 状态 | 按钮 | 说明 |
| --- | --- | --- |
| 空闲 | `语音输入` | 点一下开始 |
| 录音中 | `录音中 3s · 点一下结束` | 红点脉冲，再点一下收口（最长 60s 自动停） |
| 识别中 | `识别中…` | 已交宿主，等文本回来 |
| 实时识别 | `在听 · 点一下结束` | 浏览器边说边出字，停顿 1.8s 自动收口 |

识别结果**接在已打的字后面**（不是覆盖），出来之后还能改，再点「把这段话讲出去」正常发言。面板一关麦克风立刻释放，不会在后台一直录。

### 两条识别通道（自动挑）

1. **宿主语音模型**（有宿主时优先）：`MediaRecorder` 录一段 → `base64` → `postMessage {type:"tf_plugin_asr", reqId, audio, lang}` → 宿主用自己的 ASR（`/voice/transcribe`，`storyAsrModel`）转文字 → `tf_plugin_asr_result {ok, text, error}`。本机有语音模型就不用等外网。
2. **浏览器实时识别**（没有宿主 / 宿主不响应时）：`webkitSpeechRecognition`，`lang=zh-CN`，`interimResults` 边说边出字。

宿主那条一次失败（超时 / 未实现 / 识别报错）就记成 broken，当场回落到浏览器识别再给一次机会，之后直接走浏览器；麦克风权限被拒、没有麦克风、浏览器识别服务连不上（国内常见）都只回一句人话，打字不受任何影响。

### 宿主侧要配合的那一行

`Toonflow-game-web/src/components/ScenePlay.vue` 新增 `tf_plugin_asr` 分支（和 `tf_plugin_tts` 对称）：收到录音就 `store.transcribeRuntimeVoice(audio)`，把 `text` 发回 iframe。宿主没升级时插件会自动落到浏览器识别，不会卡住。

### 顺带修掉的真 bug（宿主模式一直有这个）

`bridge.ts` 的 `postSafely` 直接把 Vue 的 reactive 对象塞进 `postMessage` → 浏览器抛 `could not be cloned`，宿主永远收不到 tick。表现：**在宿主里点「开始发牌」一直停在「发牌中…」，整局开不起来**（本地 dev 页因为不走 postMessage 所以看不出来）。现在发送前统一 `JSON.parse(JSON.stringify())` 去 Proxy。

### 自测台（dev 用，不进包）

`vue/__host-harness.html`：假宿主 + 本地引擎，用来验两条宿主通道。

```
cd vue && npm run debug -- --story "xxx" --conn          # 起 dev（默认 5273）
# 另开：http://localhost:5273/__host-harness.html?story=xxx
```

它会把 iframe 的 `getUserMedia` 换成静音音轨（自动化里也能走完录音链路），并应答 `tf_plugin_tts` / `tf_plugin_asr`——这轮就是用它在实机验完「录音中 1s → asr req → 文本进输入框 → 讲出去 → DAY_SPEECH 推进」的。

## v1.3.1：把「有没有真的调用宿主语音」变成看得见

### 为什么你会觉得「没调用宿主的大模型语音」

两种真实原因，之前都被藏起来了：

1. **在本地调试页（`npm run debug` 打开的页面）根本没有宿主**。插件是 iframe，没宿主就没有 `tf_plugin_tts` 这条通道，「后端语音」只能回落到浏览器朗读——但设置面板以前只写一行小字，看不出来。
2. **宿主合成被 6 秒超时判死**（真 bug）。宿主侧一句台词要跑一次真 TTS（流式合成常 2~8 秒），插件原来 `hostTts` 只等 6s → 第一句就超时 → 整场被标记「宿主不可用」→ 后面全部朗读，看起来就像从来没调过宿主。

### 这一版改了什么

- 超时 6s → **25s**；超时不再一次判死，改成**累计 3 次**才放弃（宿主明确回 `ok:false` 才立即放弃，比如会话没绑音色）。
- 每成功一句都记耗时，设置里直接显示 `后端语音（宿主合成 7.2s）`——这是「真的走了宿主」的硬证据。
- 设置面板「台词语音」下面新增一条状态条：
  - 无宿主：`这个页面里没有宿主（本地调试页）→ 后端语音用不上，只能本地朗读`（红框）
  - 宿主在建但还没出声：`待触发（下一句台词会请宿主合成）`
  - 成功：`后端语音（宿主合成 7.2s）（最近一次 7.2s）`
  - 失败：`宿主语音不可用：<原因>`
  - 诊断行也补了 `宿主：已连接 / 无`。

### 怎么自证（不用猜）

1. 在**App 里**开一局（dev 页没宿主，这点先认清），点右上角齿轮 → 台词语音选「后端语音」→ 看那条状态条。
2. 点「试听台词」：状态条会从 `待触发` 变成 `后端语音（宿主合成 X.Xs）`，就说明走的是宿主模型；如果变红并给出原因，原因就是宿主那边的真实报错。
3. dev 页想验宿主通道：用 `vue/__host-harness.html?...&ttsDelay=7000`，假宿主会延迟 7 秒回一段真音频——这条就是本轮实测通过的那条（旧 6s 超时在这里必挂）。

## v1.3.2：真的接上了宿主的大模型语音（对照 convoy-doomsday 的结论）

### 之前为什么「感觉根本没调用宿主语音」

上一版只走 `postMessage(tf_plugin_tts)` 请宿主合成。这条路有两个硬门槛：

1. 宿主那边得**有音色绑定**（`narratorVoiceBinding` / `roleVoiceBinding`），没绑定宿主直接回 `ok:false`；
2. **dev 页压根没有宿主**（`npm run debug` 打开的就是个普通网页，没有 iframe 宿主父页面），`hasHost()` 永远 false。

convoy-doomsday 不是这么干的——它**直接打宿主后端** `POST /voice/preview`：

- dev：`/toon-api` 前缀，由 vite 中间件转发到 `game_app_service_url`（默认 `http://localhost:60002`）并注入 `.env` 里的 `auth_token`；
- 装进 App 后：iframe 与宿主同源，直接打 `/voice/preview`，`Authorization` 用 iframe src 里带的 `?token=`。

### 这一版做了什么

1. `vue/vite.config.ts` 新增 `loadDotenvLight()` 读仓库根 `.env`，并新增 `makeProxy()` 把 `/toon-api/*` 和 `/voice/*` 转发到宿主后端（`/voice` 是给合成回来的 `audioUrl` 用的——后端按请求 Host 生成绝对地址，dev 下会指向 5286，不代理就 404 没声音）。
2. `vue/src/voice.ts` 的「后端语音」改成**两条通道**：
   - 有宿主 → 先 `tf_plugin_tts`（能拿到角色音色最好，15s 上限）；
   - 不成 / 没有宿主 → 直接 `POST /voice/preview`（25s 上限，`.env` 的 token 或 src 的 token）；
   - 都失败才朗读。成功时把**通道 + 耗时**写进设置面板，`后端语音（宿主后端 /voice/preview 2.5s）`。
3. 浏览器拦自动播放（`NotAllowedError`）时不再丢这一句：挂一次性 `pointerdown/keydown` 监听，玩家点一下屏幕就补播。
4. 设置面板的诊断行加了「通道」「直连报错」，状态条只在真失败时才标红。

### 实测（dev 页 + 宿主后端 60002）

- 设置里点「试听台词」：`后端语音（宿主后端 /voice/preview 2.6s）`，诊断「通道：宿主后端 /voice/preview · 宿主：无（走 /voice/preview 直连）」。
- 开局走到「进场」法官念白、规则卡「念一遍」：都走 `/voice/preview`（3.9s / 4.7s），规则整段是一句一句合成再播。
- 合成出来的音频通过 dev 宿主取回：`GET /voice/audioProxy?...` → 200 `audio/wav` 130KB。
- 自动播放被拦的场景（自动化浏览器没有用户手势）只影响「听得到」，不再影响「合成成功」。

⚠ 改了 `vite.config.ts`，**dev server 要重启一次**才有 `/toon-api`、`/voice` 代理；装进 App 用的是 `ui/game.html`（已重建）。

## v1.3.3：全流程实测后修掉的三个问题

用 browser-skill 在 dev 页（5273，`--story … --conn`）真实跑完整局测出来的，已修 + 加回归。

1. **休闲会把正在等你的抉择吞掉（最严重）**——`applyPlayerAction` 以前无条件 `s.pendingAsk = null`，
   于是「轮到你说 / 放逐投票 / 验人 / 警徽」期间点一下「点几串 / 私聊两句」，这一轮就直接被跳过
   （实测：点完休闲，发言面板消失，直接跳到放逐投票）。现在休闲只插气氛、**保留 pendingAsk**，
   抉择面板不关、回合不丢。回归：`node test/leisure_keep_ask.mjs`（12 局 0 异常）。
2. **结算时间线写进了原始 id**——`D2 休闲: bbq`。现在写中文动作名（`休闲：点几串` / 买杯热的 / 灌口凉水 / 私聊两句 / 只是听着）。
   实测结算面板时间线里 3 条都是「休闲：点几串」，不再出现 `coffee|bbq|smoke|whisper|water|listen`。
3. **计时器不对**——① 对局结束后还在继续走表（结算时该定格）；② 「再来一局」不归零，接着上一局的时间跑。
   现在只在真正对局中走表（`LOBBY` / `GAME_END` 停表），`start()` 归零。实测：结算后隔 8 秒读两次都是 `03:02`；新一局从 `00:00` 起。

### 本轮实测覆盖（dev 页，脚本引擎 + 关闭语音 + 自动推进 3 秒）

- 流程模式四档：标准 / 沉浸 / 旁观（0 次抉择）/ 流程，全部跑到「对局结束」。
- 板子：8 人局（3 狼 · 预女猎 · 2 民）、12 人局（3 狼 + 白狼王 · 预女猎守 + 白痴 · 3 民）身份牌与板子定义一致。
- 场景：桌游模式（街边烧烤摊）/ 故事模式。
- 阶段链：进场 → 规则卡 → 天黑 → 天亮 → 警徽竞选 → 警上发言 → 警下投票 → 白天发言 / 七嘴八舌 → 轮到你说 → 放逐投票 → 遗言 → 白天结算 → … → 对局结束。
- 退出：结算面板「退出牌桌」与对局中右下角「离开牌桌 → 离席」都能真回大厅（计时 00:00、座位清空、无残留面板）。
- 开局选择回填：刷新页面后板子 / 引擎 / 节奏 / 流程 / 场景仍高亮（`wf_lobby:v1`）。
- 语音输入：按钮在发言面板出现；dev 页走浏览器识别（`在听 · 点一下结束`），停止后给出人话提示
  「语音识别没成功：浏览器语音识别服务连不上（国内常见，改用打字）」，不崩、不丢回合。
- 引擎回归：`node test/sim.mjs 8`、`node test/roles.mjs`（30 局 8p：每局恰好 3 狼 + 1 猎人，猎人开枪者身份全部对得上）。

### 仍需真机确认

- **后端语音能不能听见**：自动化浏览器没有用户手势，只能证明「合成成功 + 音频可取回（`/voice/audioProxy` 200 `audio/wav`）」。
- **宿主里的语音输入**（`tf_plugin_asr`）与**大模型引擎**（dev 页 `ctx.tsApi` 为 null，只会静默回退脚本）：只能在装进 App 后验。
- 9 / 10 / 11 人局与地图集上传未在 UI 上跑（引擎层 `sim.mjs` 已覆盖各板子）。

## v1.3.4：进场不再「一闪而过」，后端语音真的播得完

用户在 dev 页实测反馈「规则前的过场一闪而过」「感觉没调用宿主的大模型语音」。逐帧取证后确认：**进场是做了的，但等于没做**——

### 实测到的根因（dev 页 5273，后端语音 + 自动推进 8 秒，桌游/烧烤摊/8 人局）

| 现象 | 实测数据 |
| --- | --- |
| 进场 4 句在 ~3 秒内全部翻完 | 第一句（场所进场词）只停 2.4 秒，第二句 0.8 秒，第三句 0.8 秒 |
| 故事模式更夸张 | 160 字的故事背景只停 2.4 秒 |
| 之后进场阶段空挂 8 秒 | 队列播完 → 自动推进倒计时干等 → 才进规则 |
| 开场语音基本听不到 | `/voice/preview` 每句要 **5~9 秒**才合成回来，字幕 0.7~2.4 秒就翻页 |
| 合成出来的音频被扔掉 | `speak()` 是 fire-and-forget，下一句一开口 `cancelVoice()` 就把**在途合成**作废（token 不匹配直接 return）——花了钱、一句没播 |
| 规则卡会被自动跳过 | `sheetBlocked()` 不含规则卡，倒计时到点直接把规则卡关掉进天黑，来不及点「念一遍」 |
| 「念一遍」念不出声 | 规则播报与字幕台词共用一个 token：点「念一遍」后字幕下一句一开口就把规则念到一半掐掉 |
| 过场整屏演出太短 | 天黑/天亮 1.3 秒、有人倒下 1.7 秒，且过场台词不念 |

### 改了什么

1. **`voice.ts` 合成不再浪费**：`synthCached()` 同一句只发一次请求（在途用 `inflight` 去重），结果**一律进缓存**；只有「播放」受 token 控制。
2. **`speak()` 返回 Promise**（这句播完才 resolve）；播放队列可以等它。
3. **`prefetchVoice()` 预合成**：整段台词一开始就并发 3 路丢给宿主合成，轮到那句时直接播，把 5~9 秒的合成等待摊掉。
4. **新增设置「等语音播完再翻页」（默认开）**：关掉即回到 v1.3.3 的快节奏（语音会被下一句掐掉）。语音关闭时该项不生效。
5. **每句有最短停留**（`500ms + 字数×45ms`，上限 4.2s），与「等语音」并行等（谁长算谁）——不靠语音也看得完。
6. **规则卡不再被自动推进跳过**：`sheetBlocked()` 计入规则卡，必须玩家自己点「念一遍 / 合上，开局」。
7. **规则播报独立通道**（`speakRules()` + `isReadingRules()`）：念规则期间字幕队列不开口，字幕换句也不会把规则掐掉；点「合上，开局」会把规则一起收掉。
8. **进场念完就走**：进场阶段自动推进固定 2 秒（不再按对局秒数干等）；过场演出延长到 2.4s / 3.0s 且**过场台词也念**。
9. 语音句长上限：后端 80 字 / 朗读 70 字（再长会把整局拖死）；`/voice/preview` 超时改按超时记账（连续 3 次才判死，不再一次就判「后端不可用」）。
10. 设置面板诊断行新增「已合成缓存 N 句（在途 M）」。
11. 身份确认面板不再把宿主角色的英文原始 `roleType`（如 `player`）当「身份标签」摆出来：只显示含中文的标签，其余一律不显示。

### 修完实测（dev 页，后端语音 + 等语音播完 + 自动推进 8 秒）

- 进场：4 句各停到语音播完（第一句 14.7 秒音频完整播完），总长 ~36 秒（原来 3 秒）；`播放=5 播完=4 被掐=0`。
- 规则卡：出现后挂 60 秒**不会**被自动跳过；手动点「合上，开局」立刻进天黑。
- 「念一遍」：5 条规矩全部播完（`播放=11 播完=10 被掐=0`），字幕队列在规则念完后自动接着走。
- 引擎回归：`node test/leisure_keep_ask.mjs`（11 局 0 异常）、`node test/roles.mjs`（30 局 8p 身份与猎人开枪全部对得上）。
- 关闭语音 + 自动推进 3 秒跑完整局：37 步走完 身份确认 → 进场 → 规则 → 三天三夜 → 对局结束，全程无卡死（`C:\wwshot2\ap_v134_full.log`）；规则阶段驱动必须手动点「合上，开局」才推进（`RULES_CLOSE` 1 次），印证规则卡不再被倒计时跳过。

### 仍需真机确认

- 自动化浏览器没有用户手势，**「听得到」仍需真机确认**；本轮已证明「合成成功 + 每句音频播到 `ended` + 0 次被掐」。
- 装进 App 后的宿主桥音色（`tf_plugin_tts`）与大模型引擎仍只能在 App 里验。

## v1.3.5：角色各用自己的音色 + 开牌随机落座

两件事：一是「角色发言要用角色自己的音色，不要沿用法官那一个嗓子」；二是「别把玩家硬排到 1 号，座位在开牌时随机」。

### 一、角色本音（为什么以前全桌一个声）

插件调宿主 `/voice/preview` 时只发了 `{text, mode:"text"}`，**一个音色参数都没带**，宿主只能用会话默认的那一张嗓子——法官、旁白、8 个角色因此完全同声。

而宿主故事角色身上本来挂着各自的克隆参考音频（故事 id=48「末世选择，从解析神明开始成神」：12 个 NPC + 玩家角色，全部 `voiceMode:"clone"` + 各自独立的 `voiceReferenceAudioPath`，例如林羽 `/1/voice/faf1e832-….wav`、苏晚晴 `/1/voice/877e7cfe-….wav`、老雷 `/1/voice/1c8dae79-….wav`）。

改法：

1. 音色跟着角色走：`vue/scripts/conn_roles.py` 的 `role_row()` 与 `entry.ts` 的 `rosterFromCtx()` / 座位生成，把 `voiceMode / voiceReferenceAudioPath / voicePresetId / voicePromptText` 一路带到 `players[]`（`voiceMode / voiceRef / voicePreset / voiceText`）。
2. `voice.ts` 按音色组请求：角色有参考音频 → `mode:"clone"` + `referenceAudioPath` + `roleId`；只有预置音色 → `voiceId` 那一档；两者都没有 → 宿主默认音 + 按座位给音高偏移（`playbackRate` 0.94~1.06 + `preservesPitch=false`）；法官 / 旁白 → 宿主默认。
3. 缓存键改成 `${音色}|${句子}`：同一句话不同角色各合成一份，不串音。
4. **不再把业务预置音色 id 硬塞给法官**：`/voice/getVoices` 那 6 个 `story_*` id 在当前 TTS（`xiaomimimo / mimo-v2.5-tts`，config id=78）下会 400 `Param Incorrect`。
5. **限流不再判死后端语音**：MiMo 限流返回的是 `400 + "Too many requests"`（不是 429）。旧逻辑一句失败就把整局退浏览器朗读。现在限流只等一会儿重试（2s / 3.5s），不计入「连续失败」；真判死后 60 秒自动复活。合成改成串行（并发 1、间隔 400ms），宁慢不哑。
6. 设置面板新增「角色各用自己的音色」说明行 + **「试听角色音」**（拿 1 号在世角色念一句「我叫X，你听我声音」，并显示「名字 · 音色来源」），诊断行加「宿主音色库 N 档」。

实测（dev 页 5273，8 人局，故事角色，后端语音）：

- 8 个座位 8 份不同参考音频；探针记录请求体：旁白/法官 → `{mode:"text"}`（无 voiceId）、林羽台词 → `{mode:"clone", referenceAudioPath:"…faf1e832….wav", roleId:"林羽"}`。
- 音频真播：`播放 7 / 播完 6`，没有再出现整句哑火。
- 后端直连打点：默认音 2.7s、苏晚晴 clone 4.8s、老雷 clone 3.7s，三个都 200 且都出 `audioUrl` → 不同参考音频就是不同嗓子。

### 二、开牌随机落座（为什么玩家总在 1 号）

`buildGame()` 原来把选人列表的下标直接当座位号，玩家的座位取「故事角色里 `roleType=player` 那位在选人列表里的下标」——选人界面里玩家角色通常排第一，于是**每局都坐 1 号**；其余角色也永远按选人顺序排排坐，看起来像固定的。

改法：选人先按顺序凑齐一桌（缺的位置用内置演员补），再**整桌洗牌发座**，玩家角色洗到哪个座位玩家就坐哪儿；`art`（内置立绘编号）跟着人走，不随座位变。

实测（`node test/seat_random.mjs 12`，固定选人顺序、玩家排第一）：

- 玩家座位分布 `{1:2, 3:2, 4:1, 5:2, 6:3, 7:2}` —— 12 局落在 6 个不同座位，不再固定 1 号；苏晚晴同样分散到 5 个座位。
- 每局座位都是 0..7 且人员一个不少、玩家恰好 1 人。
- UI 实测（dev 页 8 人局点「开始发牌」）：`1:赵大川 2:白术 3:老雷 4:林悦 5:裁判 6:陈阿姨 7:林羽(我) 8:苏晚晴`，右侧座位栏 7 号高亮「我」。
- 整局回归：`node test/sim.mjs 20` 20/20 局跑到「对局结束」（平均 50 步 / 3.9 天）。

### 仍需真机确认

- 装进 App 后角色音色取不到：宿主 `buildMiniGameRoleOptions`（`MiniGameController.ts`）目前只转发 id/name/roleType/description/avatarPath/avatarBgPath/hp/level/skills，**不转发音色字段**；dev 页是靠 `conn_roles.py` 从库里补的。要在 App 里也生效，需要宿主补转发这三个字段。

## v1.3.6：装进宿主后不再裂图（图片一律走 getAsset 通道）

装进 App 后实测：开局面板的四张场所底图全是浏览器裂图图标（座位/立绘那张也一样），dev 页 5273 却正常。

根因不是文件没打进包，而是**取图 URL 拼错**：宿主给插件的 iframe src 是
`/plugin/getAsset?pluginId=…&path=ui/game.html&token=…`，`ui/game.html` 不在目录形状的 URL 上，
所以文档里写死的 `./assets/scenes/cafe.jpg` 会被解析成 `/plugin/assets/scenes/cafe.jpg` → 404。
插件包里 `ui/assets/**`（4 张场所图 + 10 张立绘 + 10 张头像 + 法官图）其实都在。

改法（照 convoy-doomsday 的既有做法）：

1. `vue/src/scene.ts`：四张场所底图与 `JUDGE_IMG` 一律 `pluginAsset("assets/…")`。
2. `vue/src/types.ts`：内置立绘 `portraitUrl()` / 头像 `avatarUrl()` 也走 `pluginAsset`。
3. `pluginAsset()`（`hostAssets.ts`）在 getAsset 环境里把路径改拼成 `?path=ui/assets/…`（保留 pluginId + token），
   dev 页 / 本地引擎仍是相对路径；宿主下发的站内绝对路径（`/1/game/…`）继续走 `resolveAssetPath` 直取 origin。

实测（后端 60002，用户 1）：

- `GET /plugin/getAsset?pluginId=com.toonflow.minigame-werewolf-chat&path=ui/assets/scenes/cafe.jpg&token=…`
  → `200 image/jpeg 95692`（修之前这条 URL 根本不会被请求，请求的是 `/plugin/assets/…` → 404）。
- 安装态 UI 复测见本条下面的「安装后全流程」记录。

## v1.3.8：进牌桌自动全屏（照 convoy-doomsday 的做法，不碰浏览器 Fullscreen API）

v1.3.7 只给了顶栏一颗手动 ⛶，**方向错了**：convoy-doomsday 早就把这件事解决成「跟着阶段自动铺满」——
`App.vue` 里 `newPhase === "playing" && prevPhase !== "playing"` → `toonflowJsApi.minigame.setFullscreen(true)`，
回选人阶段 `setFullscreen(false)`（`convoy-doomsday/vue/src/App.vue:16027-16029`、`:6057`）。
全屏是**宿主的 CSS 全屏信令**（`tf_plugin_fullscreen` → `.play-plugin-minigame-panel--fullscreen{position:fixed;inset:0}`），
跟浏览器 Fullscreen API 无关，所以**不需要用户手势，自动化点/无手势环境一样生效**。

改动（`vue/src/App.vue`）：

```ts
/** 发牌进场即铺满、退回开局面板即收回（只认相位的进出边沿，不跟用户手动切换抢） */
watch(
  () => g.sheet.value.lobby,
  (isLobby, wasLobby) => {
    if (isLobby === wasLobby) return;
    applyFullscreen(!isLobby);
  }
);
```

- `applyFullscreen(true/false)` 有宿主时就是 `requestFullscreen()` → `tf_plugin_fullscreen`；
  没有宿主（dev 页 / `npm run debug`）才退回浏览器 Fullscreen API，这条只是本地看细节的便利，不是主路径。
- 顶栏 `tb-fs` 钮保留，但降级为**手动兜底**：宿主全屏会隐藏面板头部（标题 + ✕），插件必须自己留还原入口。
- `leaveTable()` 仍先 `fullscreen:false` 再 `leave()`；组件卸载也补发一次，避免面板卡整屏。

实测（App 5175，装的是 1.3.8 安装副本，走 `/plugin/getAsset`，**全程只用自动化点击，没有手动操作**）：

| 动作 | `.play-plugin-minigame-panel` | class |
| --- | --- | --- |
| 回到开局面板（未开局） | 456×385 | 无 `--fullscreen` |
| 点「开始发牌」进入身份确认 | **1384×639** | `play-plugin-minigame-panel--fullscreen` |
| 结算页（恢复上一局 `GAME_END`） | **1384×639** | 同上 |
| 点「退出牌桌」回开局面板 | 456×385 | 无 `--fullscreen` |

也就是说：**进对局自己铺满、退出去自己收回**，按钮只是兜底，不再需要人点一下。
（v1.3.7 里那条「dev 页要真实手势」的说法作废——那是把浏览器 API 当方案才有的限制。）


装进 App 后实测面板的实际尺寸：`.play-plugin-minigame-panel` 456×385，里面 iframe 只有 **455×299**
（宿主 `.play-plugin-minigame-panel__iframe{max-height:calc(100vh - 340px)}` 把 1180×720 的设计稿压到 299 高）。
在这个高度里，开局面板的四个流程模式按钮被挤成一列窄条、标题与正文互相压住、楼顶/咖啡馆两张场所图只剩一条缝——
不是版式坏了，而是**可视区太小**。dev 页 5273 是整窗渲染，所以一直没暴露。

宿主其实早就留好了全屏通道，插件里 `bridge.requestFullscreen()` 也一直存在，只是**没有任何按钮去调它**：

- 宿主：`iframe → tf_plugin_fullscreen{fullscreen}` → `ScenePlay.vue` 的 `pluginPanelFullscreen`
  → `.play-plugin-minigame-panel--fullscreen{position:fixed;inset:0;z-index:9999}`，同时把面板头部（标题 + ✕）隐藏，
  iframe 变成 `flex:1 / 100%`。所以**全屏后必须由插件自己给出还原入口**。

改动：

1. `vue/src/components/TopBar.vue`：`tb-right` 里、齿轮左边加一颗圆钮 `tb-fs`，
   图标按状态切换（未全屏＝四角向外「⛶」，已全屏＝四角向内「⤡」），`title` 也跟着换
   （「全屏铺开牌桌（面板太窄时看细节）」/「退出全屏，回到聊天面板」）。
2. `vue/src/App.vue`：`fullscreen` 状态 + `applyFullscreen()`
   —— 有宿主时发 `tf_plugin_fullscreen`；跑在 dev 页（无宿主）时退回浏览器 Fullscreen API
   （并监听 `fullscreenchange`，用户按 Esc 退出时按钮状态跟着回正）。
3. 收尾：`leaveTable()` 先还原全屏再 `g.leave()`（顶栏返回、行动条「离开牌桌」、结算「退出牌桌」三处都走它），
   组件卸载时也补发一次 `fullscreen:false`，避免面板卡在整屏。
4. `vue/src/styles.css`：`.tb-fs` 与 `.tb-gear` 同款圆钮样式，全屏态用金色底 + `aria-pressed="true"` 高亮。

实测（App 5175，装的是 1.3.7 安装副本 `ui/game.html` 259091B，走 `/plugin/getAsset`）：

- 点顶栏全屏钮后，面板与 iframe 的几何量测从 `panel 456×385 / iframe 455×299` 变成 **`panel 1384×639 / iframe 1384×639`**（`inset:0` 生效）；
  截图为整窗牌桌：双列座位轨、大幅立绘、字幕条、`发言中／跳过这段` 都在正确位置。
- 再点一次 → 面板回到 456×385、iframe 回 455×299，聊天输入框恢复可点。
- 全屏态截到的对局仍在正常推进（第 2 天「天亮了」→ 白天发言 → 第 3 天），说明全屏只改版式，不影响 tick/postMessage 链路。
- 结算页在全屏下也完整：`对局结束 / 狼人阵营获胜 / 10 张身份卡（含白狼王、女巫、守卫、猎人、预言家）+ 逐日复盘 + 退出牌桌·看这局回放·再来一局` 一屏放得下；
  点「退出牌桌」后宿主面板消失（`panel:null`）、回到主线并提示「你已强制退出 插件小游戏」，**全屏状态同时被还原**（`leaveTable()` 先发 `fullscreen:false` 再退场）。
- ~~已知限制：dev 页那一路走浏览器 Fullscreen API，自动化点击不是真实用户手势会被 Chrome 拒绝~~
  → **v1.3.8 作废**：全屏改成跟着阶段自动发宿主信令，不需要手势（见上一节）。

## 安装后全流程实测（v1.3.7，装的是安装副本，走 `/plugin/getAsset`）

同一条链路从开局跑到结算，全部在 App 5175 的宿主面板里点的（不是 dev 页）：

1. `#暗夜狼人杀` 拉起面板 → 开局面板：四张场所缩略图**全部正常显示**（v1.3.6 的裂图修复在安装态生效），座位/板子/引擎/节奏/流程/场景/角色设置都在。
2. 开始发牌 → 身份卡（立绘 + 身份 + 阵营 + 「身份标签」）→ `记住了，把牌合上`。
3. 进场：法官讲场景 + 念开场语音（波形 + 「跳过这段」）→ 规则卡（念一遍 / 合上，开局）→ 开局。
4. 第 1 天夜里 → 天亮了 → 警徽竞选（上警抢徽章 / 留在警下 / 什么都不做）→ 白天发言：轮到我时是**文字输入框 + 麦克风 + 不发言 / 把这段话讲出去**，
   打了一段话发出去，角色接话正常。
5. 票型/放逐（`D2 放逐 4 号（5 票）`）、夜里出局（8 号预言家、7 号我）、猎人开枪带走 2 号、守卫/女巫生效——
   第 2~5 天自动推进（auto 3s + 跳过语音）直到 `对局结束 · 狼人阵营获胜`。
6. 结算页：10 张身份卡全翻 + 逐日复盘（D2/D3/D4…）+ 三个操作；`退出牌桌` 干净回到主线。

全程没有出现裂图、白屏、卡死或 postMessage 报错；面板宽度不够导致的可读性问题由全屏按钮解决。


