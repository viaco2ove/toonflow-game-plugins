---
name: toon-plugins-plugins-event-check
description: 静态验证野外生存地图集（map_design/<故事>）的主线/委托任务数据可用性——talk/kill/gather/arrive 逐节点核对、链结构引用、事件 flag 闭合、talk 计数死角（proximity 接管/任务板名过滤）。当用户要求「验证任务能不能做」「检查主线任务」「任务卡死/不计数排查」「上传前检查地图集」「XX 任务为什么完不成」时使用。
---

# toon-plugins-plugins-event-check —— 地图集任务可用性验证

静态核对故事包任务数据与地图/事件/实体定义的一致性。判定口径与插件运行时（entry.ts / App.vue / eventEngine.ts）同规则，问题=会卡任务，警告=可用但值得注意。

## 用法（cwd 任意）

```bash
# 主验证（链结构 + 四类目标 + 链/委托逐节点）
python -I -X utf8 "{toonflow-game-plugins}/.workbuddy-ai/skills\toon-plugins-plugins-event-check\scripts\verify_quests.py" "<故事目录名>"

# 附带事件 flag 闭合检查（等待 vs 写入方）
python -I -X utf8 ".../scripts/verify_quests.py" "<故事目录名>" --flags

# 指定其他 map_design 位置
python -I -X utf8 ".../scripts/verify_quests.py" "<故事目录名>" --base "<map_design 路径>"
```

故事目录名（workshops/toonflow-field-survival/map_design/ 下）：`末世选择，从解析神明开始成神` / `赦夜人冥夜走廊-第二季` / `通天传授-收徒系统` / `黑塔：从超忆症开始成神`。

退出码：0=无问题，1=有问题，2=目录不存在。

## 判定口径（与运行时同规则）

| 目标 | 规则（来源） |
|---|---|
| talk | uid 在 quest.map 的 Actors 层可交互对象里 + 名字匹配；★另查两个计数死角：**proximity 专属按钮接管**（不出💬聊天按钮）、**名字命中 BOARD_NAME_RE**（任务板/委托板/公告板） |
| kill | 怪运行时名 = `entity_types.enemies[].name_zh`，双向 includes（`nm.includes(t) \|\| t.includes(nm)`），**不分图跨全图统计**（noteQuestKill 只看怪名） |
| gather | `events/maps/*.events.json` 的 zone `ai.items` 采集产出，不分图；产出缺失降级为警告（来源可能是任务奖励发放） |
| arrive/explore | 米坐标反推 `tile = 米 + (w/2, h/2)`；图内 + eventZone 对照。**超图=疑似 tile 值未换算成米**（黑塔 2026-11-19 全链 13 处的典型病） |
| 链结构 | lockedBy / onSuccess / onFail 引用完整性（含失败回环节点） |
| --flags | 事件 `flag_check` 等待的 key 必须有人写：链任务 `flags.done` / 事件 `set_flag` / 脚本 `setFlag()` |

## talk 计数通道（排查「对话了但 0/1」）

三条通道，缺一则计数不发生（2026-11-20 药铺夜灯 0/1 实测）：

1. **弹聊天面板** → 前端补发 `sys_quest_talk`（App.vue onChatStart，2026-11-20 修复）
2. **interact 事件接管**（面板不弹）→ 补发（同函数另一分支）
3. **proximity 专属按钮**（🔨锻造/🔥炼丹等）→ `onInteractionClick` 补发（2026-11-20 修复）
4. 兜底：玩家真发送发言 → 后端 `sys_chat` 里 `noteQuestTalk`（无条件）

后端计数本身可实测（直探部署机）：

```bash
python -c "import sys; sys.path.insert(0,'src'); sys.path.insert(0,'.cache/blkprobe'); from probe import tick, get_state; \
  dt, r = tick('sys_quest_talk', {'uid':'<任务uid>','name':'<NPC名>'}); \
  print((get_state(r).get('quests') or {}).get('<任务id>'))"
```

反证手段：读 `sms_conversations:<故事>`（plugin_session_data --get）——对话历史里没有该 NPC 的记录 = sys_chat 从未成功发起，问题在前端通道而非后端计数。

## 已知限制

- kill 数量略少于需求时降级为警告：运行时 >30s 重进图怪全量复活，可分批刷完（建议 count 降到现有数量）。
- 只查数据不查运行时：字段裁剪/前端 bundle 版本/WS 断连等需按上面「talk 计数通道」实测。
- `quest_defs` 全局单键多故事互踩（各故事 id 都是 Q01~Q12）不在本脚本范围——那是部署层约定（当前=活跃故事末世 12 条），见技能 toon-plugins-plugins。

## 部署联动

验证修完 → 用技能 `toon-plugins-plugins` 上传（地图改了 -u 即可；任务数据变了要先 `--remove chain_defs:<故事>` 再 -u，播种只补不覆盖；改了前端/entry 还要重传插件）。
