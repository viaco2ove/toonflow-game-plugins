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

### 实机验证清单（改任务链路后必走）

1. 任务板「可接」区对**每种类型**（kill/gather/arrive/explore/talk）各点一次「寻路」→ 断言：不报「没有可寻路的目的地」，toast「自动寻路中…」且目标实体（mapmob_qt_*/mapnpc_qt_*/PICKUP/路标）在本段出现、玩家自动走。
2. kill×N：杀掉一只后不点任何按钮 → 下一拍目标怪自动补刷。
3. 接取→目标生成→完成→回板交付全链（参照 V3 九步闭环口径）。

## 判定口径来源（运行时锚点，改规则先改这里）

- `plugins/convoy-doomsday/entry.ts`：`normalizeQuestDef`（target 截 20 字/objectives 空时按 type+target 推断 kill）· `objectivesMet` · `noteQuestKill/Gather/Talk`（计数匹配）· `refreshChainStatus`（locked/available/awaiting_choice/completed 状态机）· `sys_chain_start`（首个可接节点）
- `vue/src/convoy/questTargetSpawn.ts`：四类目标当场生成协议
- `vue/src/App.vue:10313`：`BOARD_NAME_RE` · `checkSegmentQuestArrive`（无坐标 arrive 自动完成）

## 已知限制

- 只查数据不查运行时：实体生成/计数/交付需实机（bsk + 用户实例，参考 convoy-bsk-verify-env 口径）。
- 「AI 生成的任务」是运行时动态产出（prompt 段内口径已在 plugins.prompts.ts 定稿：**不要输出 map/x/y/radius**），不落盘在本脚本范围；要验 AI 产出，实机生成后把回包存成 json 用 `--pack` 验。
- 名册「未命中」警告不代表做不了——convoy 目标当场生成机制保证可完成；只有目标名命中任务板名（BOARD_NAME_RE）才是真问题。
- 金币奖励记账：链节点交付 `s.money += money`（瓶盖账本），与系统面板显示的 sysGold（playerCard.money）不同账——双账本设计，脚本只在信息行提示。
