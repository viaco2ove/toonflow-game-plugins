---
name: convoy-task-check
description: 静态验证 convoy-doomsday（末日车队）插件的任务设计是否有效可用、可完成——主线/支线链（main-quests.json）逐节点核对链结构引用、objectives 四类目标口径、双包一致性（指定地图集 vs 插件兜底包 vue/public）、tbg 内嵌数据一致性。当用户要求「验证末日车队任务能不能做」「检查主线/支线任务」「任务卡死排查」「改完任务数据后核对」「验证地图集任务设计」时使用。
---

# convoy-task-check —— 末日车队任务设计可用性验证

静态核对 convoy-doomsday 的任务数据（`events/任务事件/main-quests.json`）与运行时（entry.ts / questTargetSpawn.ts / App.vue）判定规则的一致性。问题=会卡任务或链不可见，警告=可用但值得注意。

## 与野外生存（toon-plugins-plugins-event-check）的关键差异

convoy-doomsday 的任务目标**不预置在地图层**——运行时 `ensureQuestTargetsInSegment` 会把未完成目标**在玩家当前路段当场生成**（2026-12-12 任务栏.md 设计定稿）：

| 目标 | convoy 判定口径（与运行时同规则） |
|---|---|
| talk | 按目标名当场生成 `mapnpc_qt_*` NPC，名字双向 includes 计数；⚠️ 目标名命中 `任务板|委托板|公告板`（BOARD_NAME_RE）= 走近弹任务板不出聊天，不计数（问题） |
| kill | 按目标名当场生成 `mapmob_qt_*` 任务怪（同段一次 1 只，杀完下轮 ensure 再刷）；名字双向 includes 计数，不分图跨全图 |
| gather | PICKUP 协议实体当场生成（剩余需求数=实体个数上限 6），入包即计数（questGatherMatch：精确/双向 includes → 别名表 → 类型兜底） |
| arrive/explore | **无坐标=段内虚拟路标**（正确口径，走到标记点自动 sys_quest_arrive）；**带 map/x/y=违背段内设计**，questArriveOk/syncQuestArriveAuto 按图 key 校验可能提示「还没到 xx」（警告） |
| 链结构 | lockedBy 必须指向存在的链（否则整链永锁）；onSuccess/onFail 必须指向链内节点；沿 onSuccess 必须可达终局节点（onSuccess 空）否则链永远 completed 不了 |
| 故事角色 | 宿主故事角色（林羽/老雷/苏晚晴/赵大川/陈阿姨）**不在 npc_ex 图鉴里**——地图集可放 `events/任务事件/story-roles.json` 声明名册，脚本会读它消除「观感不对齐」误报（本技能已支持） |
| quest.id | 必须唯一（s.quests 进度容器按 id 存，重复互踩）；链节点 quest.id 建议 MCQ/MSQ 前缀（isChainQuestId 不认则注入的委托会出现在任务板「可接」页签与主线重复） |

名册核对（npc_ex/entities.json）只是**观感警告**：talk/kill 目标不在图鉴名册 → 运行时生成的是无名册形象的任务实体，**可完成**（宿主故事角色如「陈阿姨/苏晚晴」本就不在 npc_ex，属预期）。

## 用法（cwd 任意）

```bash
SCRIPT="D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/.ai_keep/skills/convoy-task-check/scripts/verify_convey_quests.py"

# 缺省：同时验「末世选择，从解析神明开始成神」地图集 + 插件兜底包（vue/public），并做双包对比
python -I -X utf8 "$SCRIPT"

# 只验指定地图集（workshops/convoy-doomsday/map_design/<故事名>）+ 兜底包对比
python -I -X utf8 "$SCRIPT" "末世选择，从解析神明开始成神"

# 只验插件兜底包（vue/public——dev-host 实际加载的就是这份）
python -I -X utf8 "$SCRIPT" --fallback

# 验任意同构目录
python -I -X utf8 "$SCRIPT" --pack "<包目录>"

# 追加 --flags：事件 flag 闭合检查（等待方 vs 写入方）
```

退出码：0=无问题 1=有问题（含目录/数据缺失）。

## 双包一致性（重点检查项）

任务数据有**两份**必须同步，dev/安装态实际生效的是**兜底包那份**：

- `plugins/convoy-doomsday/vue/public/events/任务事件/main-quests.json`（兜底包，dev-host 加载）
- `workshops/convoy-doomsday/map_design/<故事>/events/任务事件/main-quests.json`（地图集，上传部署机用）

脚本自动对比 MD5，不一致给警告。改完任一份记得同步另一份。另查 `main-quests.tbg`（zip 内嵌 json）与本地 json 是否一致——安装态读 tbg 那份，改完 json 不重打 tbg = 改动不生效。

## 静态验证 ≠ 实机可用（2026-12-12 实机缺陷教训）

「问题 0」只代表**数据**没有死角；寻路/生成/计数的**代码路径**缺陷静态查不出，必须实机走查。已发生的实机缺陷模式（修 App.vue questGoToDest 时引入的回归都在这类）：

| 缺陷 | 现象 | 根因模式 | 修复记录 |
|---|---|---|---|
| kill 类委托点寻路报「这个任务没有可寻路的目的地」 | AI 委托「林间清剿」（kill 灰雾鼠）接取后寻路被拒 | questGoToDest **没有 kill 分支**——kill 落进 arrive/explore 兜底，无 arrive objective + 无 mark → 拒绝（2026-12-12 修复：新增 kill 分支，moveTo 场上目标怪） | App.vue questGoToDest |
| 「可接→寻路」刚自动接取的任务目标全不生成 | 顶部 ensure 在 accept 之前跑、只遍历已 active 任务；segTargetMark/实体查找全空 → 落兜底拒绝 | **时序缺口**：ensure(questView.active) 与 sys_quest_accept 之间有一个 tick 空窗 | ①ensureQuestTargetsInSegment 加 `extraQuests` 参数（强制按 active 处理）②questGoToDest accept 后对这一条立即补刷 ③onQuestAccept 的 600ms 延迟 ensure 只救「点接取」路径，救不了「点寻路」路径 |
| kill×N 杀一只后不刷下一只 | 要反复点寻路/进出段才补给 | ensure 只挂在接取/寻路/进段三个时机 | runNearScans 每拍幂等补刷（目标在场不重复生成，零副作用） |
| AI 把跨图坐标泄进 desc 文本 | 委托显示「走进 Mulberry Forest (58, -24, 7m 内)」，玩家照着走是死路（车队锁段） | AI prompt 只禁了 objectives 的 map/x/y 字段，desc 文本没约束 | 脚本已加 desc 泄坐标静态检查（W 级）；修数据/改 prompt 双管 |
| 主线链节点「进行中」点寻路报「这个任务没有可寻路的目的地」 | MC1_1「车队残骸」explore 无坐标，任务板进行中点【寻路】被拒（2026-12-10 用户截图） | `onChainGo()` 原来只把 questId 交给 `questGoToDest()`，依赖 `questView.active` 已注入链节点；`refreshQuestViewAfterChain()` 是 250ms 异步，用户立刻点寻路时 active 仍空 → `segTargetMark`/`questDestinations` 全空 → 落兜底拒绝 | `questGoToDest(id, extraQuest?)`：`onChainGo` 从 `chainView` 找节点当 extraQuest 透传，强制 `ensureQuestTargetsInSegment` 并直接走路标；extraQuest 也并入寻路候选，talk/kill/gather 同步受益 |

### V10 缺陷模式（2026-12-12 第二轮用户截图）

| 缺陷 | 现象 | 根因模式 | 修复记录 |
|---|---|---|---|
| 面板残留跳图文案 | 系统-任务/任务板显示「到达 Mulberry Town（需点「到达」）」，玩家照着找永远到不了（车队锁段） | 两处叠加：①面板 objText 直出 `o.map`（旧委托带 map）②**quest_defs 里残留旧链节点委托**——链定义已更新为新版「醒在废土上」，但 quest_defs 里的 MCQ101 仍是旧版「扫帚与石阶」(map=Mulberry Town + 坐标 + confirm)；injectChainQuest「已注入就跳过」+ quest_defs「既有优先」合并 → 旧定义永久不被覆盖 | 面板 objText 段内化（「到达 目标点」）；injectChainQuest 同 id 且内容不同则**用链定义覆盖**（链定义是链节点任务唯一权威源）；新增 syncChainQuestsToBoard（链定义载入后校正委托板并写回 quest_defs） |
| 走到路标旁没有「到达」按钮、任务无法完成 | 玩家站在段内路标上，系统面板该任务仍 active | **questDestinations 段内条目写的是 `r: 3`，而 updateQuestArriveBtn 判定用 `dist <= d.radius`** → radius 为 undefined → 恒 false → 按钮永不出现 | 段内条目补 `radius: 3`（字段名与其余分支统一） |
| 段内点「到达」永远失败 | 点按钮/自动到达都提示「还没到 Mulberry Town」 | entry.ts `questArriveOk` 在车队段仍按 `o.map` 校验图 key；`syncQuestArriveAuto` 也按图跳过 | entry.ts 新增 `isConvoySegLevel(lv)`：段内 arrive/explore 一律按段内路标判定，忽略 map/x/y；前端 `checkSegmentQuestArrive` 段内放宽（带坐标的目标也按路标完成）；`questGoToDest` 段内**优先**走路标（不再走跨图分支） |

### V11 缺陷模式（2026-12-12 第三轮用户截图：放弃 + 寻路复现）

| 缺陷 | 现象 | 根因模式 | 修复记录 |
|---|---|---|---|
| 主线节点点【放弃】界面毫无变化 | MC1_1「车队残骸」active 节点点【放弃】后仍 active，玩家无法中断 | `onChainAbandon()` 只做 fire-and-forget `runSysCmd()`，不看回执；`sys_chain_abandon` 按 `(chainId, nodeId)` 精确匹配 `chainState.nodes[nid]`，旧会话里链定义/节点 id 漂移时会静默回「没有这条主线 / 只有进行中/已暂停的任务能放弃」，前端不提示 | 前端 `onChainAbandon()` 改 `sendSysCmdAwait()` 并把回执直接 toast/notice；QuestPanel 额外透传 `questId` 与节点对象；entry.ts 按 `questId`、链内 active 节点回退定位，节点状态与 `s.quests[qid].status` 不一致时自愈为 active 再失败 |
| 主线节点【寻路】仍报「这个任务没有可寻路的目的地」（上轮修复后用户端复现） | 同一 MC1_1 点【寻路】仍被拒 | dev-host 里 `extraQuest` 透传已实测可用（toast「自动寻路中：车队残骸」）；用户端为旧运行包，且旧会话里 `chainView` 找不到节点时仍无兜底 | `onChainGo()` 接收 QuestPanel 透传的 `(chainId,nodeId,node)`，三级回退 `chainView → chainBoard → questBoard/from`；`questGoToDest()` 对链节点强制按 active 补刷并直接走路标；改完必须完整 `plugins -i` 上传运行包，dev-host 只验证源码 |

**★ 关键教训：静态验数据 ≠ 会话里生效的数据就是新数据。** 会话/模板里的 `quest_defs`（链来源委托）是**独立于磁盘 main-quests.json 的一份历史数据**，链定义更新不会自动刷新它——静态检查磁盘文件永远查不出这类残留。技能因此补一条实机项：改任务数据后**刷新页面**再验收（面板标题/目标是否新口径）。

### 实机验证清单（改任务链路后必走）

1. 任务板「可接」区对**每种类型**（kill/gather/arrive/explore/talk）各点一次「寻路」→ 断言：不报「没有可寻路的目的地」，toast「自动寻路中…」且目标实体（mapmob_qt_*/mapnpc_qt_*/PICKUP/路标）在本段出现、玩家自动走。
2. kill×N：杀掉一只后不点任何按钮 → 下一拍目标怪自动补刷。
3. **arrive/explore 走完一段**：走到路标旁 → 断言「到达」浮钮出现（needConfirm 目的地 + radius 判定）→ 点它 → 任务变 done（验证 questArriveOk 段内放行）。
4. **旧数据兼容**：若会话里存的是带 map/坐标的历史委托，段内寻路必须仍走路标（不跳图）、到达必须能确认。
5. 接取→目标生成→完成→回板交付全链（参照 V3 九步闭环口径）。
6. **改完任务数据后刷新页面**再验收（会话里的 quest_defs 是历史副本，磁盘改了不代表会话生效）。
7. **主线链节点「进行中」立刻点【寻路】**（不等待 250ms questView 刷新）→ 断言不报「没有可寻路的目的地」，MCQ101「车队残骸」等无坐标 explore 节点直接走路标（2026-12-10 用户截图缺陷）。
8. **主线链节点「进行中」点【放弃】**（2026-12-12 第三轮）→ 断言 1 秒内节点变 failed / 链变 failed（或有 onFail 分支开启），toast 显示「主线失败…（放弃）」；不得出现「点了没反应」。同时再点一次【寻路】确认仍能走路标（两项在同一次会话里回归）。


## 过期数据清理规则（2026-12-12 重写时定）

任务数据改了以后，会话里可能残留**旧版本**的委托定义——静态检查磁盘文件永远看不到它们：

| 残留类型 | 判定 | 处理（entry.ts 已实现） |
|---|---|---|
| 旧链节点委托 | quest_defs 里某 id 与链节点 quest.id 相同，但标题/目标不同 | **以链定义为准覆盖**（syncChainQuestsToBoard 按 quest.id 匹配，不靠 from 字段——旧数据的 from 可能已丢）；injectChainQuest 同 id 且内容不同也覆盖 |
| 过期 AI 委托 | `from=ai` 且 id 不以 `QAI` 开头（旧命名空间，如 Q101 / Q101_7260） | ensureQuestDefs 载入时丢弃；persistQuestDefs 写回时剔除。AI 委托 id 已统一到 `QAI<序号>` 命名空间（避免与故事委托 id 撞 + 避免每次生成都产生新 id 造成堆积） |

**验收提示**：改任务数据后必须**刷新页面**再验收（旧定义在会话里，不是磁盘上）。

## AI 生成委托的体检清单（运行时产物，静态查不到）

AI 委托不落盘（存 quest_defs，会话级），所以只能实机体检。看「可接」区的委托时逐条对：

| 检查项 | 合格标准 | 兜底实现（entry.ts / prompts.ts） |
|---|---|---|
| 目标名 | **必须能在本故事名册里找到**（npc_ex 实体 + story-roles.json） | 前端把名册传给 agent（sys_quest_generate 的 roster 参数）；prompt 强制「目标名从名册原样取，禁止自造」 |
| desc | 不含坐标/图名/距离（「走进 Mulberry Forest (58,-24)」= 死路） | prompt 禁；代码 stripDescCoords 兜底剥坐标与「走进+专名」 |
| 限时 | 默认 0（不限时）；限时 ≥30 分钟 | prompt 规定下限 18000 tick；代码把过短限时提到 30 分钟 |
| id | `QAI01` 递增、无时间戳后缀 | 代码统一分配 QAI 命名空间；同标题跳过 |
| 奖励物品 | 物品名取自已有道具表 | prompt 约束（模型自造的物品会变成背包里的无用道具） |

## 判定口径来源（运行时锚点，改规则先改这里）

- `plugins/convoy-doomsday/entry.ts`：`normalizeQuestDef`（target 截 20 字/objectives 空时按 type+target 推断 kill）· `objectivesMet` · `noteQuestKill/Gather/Talk`（计数匹配）· `refreshChainStatus`（locked/available/awaiting_choice/completed 状态机）· `sys_chain_start`（首个可接节点）
- `vue/src/convoy/questTargetSpawn.ts`：四类目标当场生成协议
- `vue/src/App.vue:10313`：`BOARD_NAME_RE` · `checkSegmentQuestArrive`（无坐标 arrive 自动完成）

## 已知限制

- 只查数据不查运行时：实体生成/计数/交付需实机（bsk + 用户实例，参考 convoy-bsk-verify-env 口径）。
- 「AI 生成的任务」是运行时动态产出（prompt 段内口径已在 plugins.prompts.ts 定稿：**不要输出 map/x/y/radius**），不落盘在本脚本范围；要验 AI 产出，实机生成后把回包存成 json 用 `--pack` 验。
- 名册「未命中」警告不代表做不了——convoy 目标当场生成机制保证可完成；只有目标名命中任务板名（BOARD_NAME_RE）才是真问题。
- 金币奖励记账：链节点交付 `s.money += money`（瓶盖账本），与系统面板显示的 sysGold（playerCard.money）不同账——双账本设计，脚本只在信息行提示。
