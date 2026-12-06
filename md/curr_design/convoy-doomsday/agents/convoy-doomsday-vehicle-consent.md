# convoy-doomsday-vehicle-consent
「末日车队角色答应判定 agent」

## 职责
队伍载具的「请求-答应」交互：对角色的载具操作（召唤/卖出/升级/索要）与踢出队伍，
由该 agent **角色扮演**被请求的角色自主决定答应与否（用户定稿：不设概率）：

- 输入：roleName + traits（角色特质，取自 state.npcs 卡）+ op（summon/sell/upgrade/request/kick）+ vehicleName
- 输出：严格 JSON `{agree: bool, reply: string}`（reply=角色第一人称口吻回应 ≤30 字）
- 提示词：`plugins/convoy-doomsday/src/agents/plugins.prompts.ts` 的 `PROMPT_CONVOY_VEHICLE_CONSENT`
- 判定原则写进提示词：损失类请求（sell/request）按角色爱车/吝啬倾向可拒；kick 按领队与被踢者关系

## 链路
1. 前端 `VehiclePanel` 角色载具四按钮 / [踢出] → App `onSysVehMemberOp` / `onSysVehKick`：
   踢出先判领队规则（有领队且领队≠user → 请求对象=领队）→ `requestConsent()`：
   toast「请求 XX…」+ `sendTick("ai_vehicle_consent", {reqId, roleName, traits, op, vehicleName})`
   + 35s 本地超时兜底（不答应+「没回应」理由）
2. 宿主 `entry.ts` case `ai_vehicle_consent`：`generateVehicleConsentAI`（text 通道 30s；
   失败/超时返回 `{agree:false, reply:兜底}`）→ 落 pluginData `convoy_vconsent:<reqId>` →
   state 写 `convoyVehicleConsent{reqId, status, ref}`
3. 前端 App `onHostState` 消费 done（按 reqId 对账 consentWaiters）→ `pluginData.get(ref)` →
   agree：evNotice 回应文案+执行操作；拒绝：evNotice「XX 不答应」+理由

## 兜底
agent 通道不可用/超时/JSON 坏 → 一律 `{agree:false}`+兜底理由，流程不卡死；
前端 35s 未收到回包同样按不答应收尾（双保险）。
