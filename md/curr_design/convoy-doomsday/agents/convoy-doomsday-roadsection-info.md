# convoy-doomsday-roadsection-info
「末日车队路段信息生成 agent」

## 职责
为每个路段生成**沉浸式叙述**与**分叉路选项文案**，替代纯确定性文案：

- 输入：路段 meta 摘要（type/weather/time/risk/encounter/narration/enemies/chests/seg）+ 分叉骨架（branch/label/desc，普通段为空数组）
- 输出：严格 JSON `{"narration": "...", "forks": [{"branch","name","desc"}]}`（forks 与骨架逐条对应）
- 提示词：`plugins/convoy-doomsday/src/agents/plugins.prompts.ts` 的 `PROMPT_CONVOY_ROADSECTION_INFO`

## 链路
1. 前端 `convoySegment.ts requestRoadsectionInfo()`：进段（prepareConvoySegment）与后台预生成
   （pregenNextSegment）时按 segKey（"N" / "N#k"）去重触发 `sendTick("ai_generate_roadsection_info")`
2. 宿主 `entry.ts` 处理器 `ai_generate_roadsection_info`：调 agent（channel text，超时 45s）→
   校验（narration 非空；forks 与骨架 branch 逐条对应）→ 落 pluginData `convoy_info:<segKey>`，
   state 写 `convoyInfo{seg,status,ref}`
3. 前端 `onHostState` 消费 `state.convoyInfo.done` → 缓存进 `roadInfoCache`（`roadInfoRev` bump）
4. UI 读取点优先用缓存，失败/未到时回落确定性文案（玩法零阻断）：
   - 系统面板「路段」页签叙述（`sysSegmentMeta` 覆盖 narration）
   - 分叉选项名（`sysForkOptions` 回填 name/desc；岔路弹窗与 SegmentPanel 同口径）

## 兜底
agent 通道不可用 / 超时 / 校验不过 → `convoyInfo.status="failed"`，UI 显示确定性文案
（meta.narration 与 FORKS 骨架的 label），与 convoy-doomsday-terrain 的兜底模式一致。
