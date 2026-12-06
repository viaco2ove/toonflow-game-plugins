# convoy-doomsday-vehicle-blueprint
「末日车队载具图纸生成 agent」

## 职责
载具商店「图纸购买」：玩家输入载具名称+一句话描述，AI 产出可打造的图纸参数：

- 输入：name（≤12 字）+ desc（≤60 字）
- 输出：严格 JSON `{kind, desc, fuel, durability, cargoCap, atk, def, hp, skillHint}`
  （数值范围 kind∈皮卡/吉普/巴士/摩托/特种车；fuel/durability 40~130；cargoCap 2~12；atk 8~30；def 4~26；hp 60~240）
- 提示词：`plugins/convoy-doomsday/src/agents/plugins.prompts.ts` 的 `PROMPT_CONVOY_VEHICLE_BLUEPRINT`
- 越界数值由宿主钳制而非拒绝（玩法零阻断）

## 链路
1. 前端 `VehiclePanel` 商店页[购买图纸 20 金] → App `onSysVehBuyBlueprint`：先 `sys_vehicle_pay`
   宿主权威扣款（等回执）→ `sendTick("ai_vehicle_blueprint", {reqId, name, desc})`
2. 宿主 `entry.ts` case `ai_vehicle_blueprint`：`generateVehicleBlueprintAI`（text 通道 45s）→
   校验钳制 → 续调 `generateVehicleImageAI` 出图纸形象图（品红底提示词）→ `putSpriteAsset`
   外置 `asset:<id>` → 全量图纸落 pluginData `convoy_vblueprint:<id>` →
   state 写 `convoyVehicleBlueprint{id, reqId, status, ref}`
3. 前端 `vehicleStore.watchVehicleAI` 消费 done → `pluginData.get(ref)` → `addBlueprint` 入图纸库
4. 图纸[打造 20 金] → `onSysVehCraftBlueprint`：扣款后 `makeCard(params+image)` 入个人车库

## 兜底
agent 通道不可用/超时/JSON 坏 → `status:"failed"` 静默；生图失败则图纸 image 为空，
打造时 `makeCard` 回落预设图（`presetImageOf`）。金币在发起前已扣，失败不自动退（与商城同口径）。
