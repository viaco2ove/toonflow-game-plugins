# 2026-12-12 图纸购买流程改造 + 载具生图对齐角色形象链路

## 一、图纸购买流程改造（用户定调）

> 用户原话：「购买了就增加图纸记录，不管是否已生成实体形象图。然后显示 图纸生成中，图纸生成失败，重新生成。修改图纸」

### 改造内容

| 环节 | 旧行为 | 新行为 |
|---|---|---|
| 购买 | 只 sendTick 等宿主回包，图纸库无记录 | 前端**零延迟本地占位**（status=generating）→ 图纸库立即显示「⏳ 生成中」 |
| 生成中 | 无状态提示 | 「⏳ 生成中」徽标 + 禁用按钮（宿主 bpr pending/done 回包 upsert 推进） |
| 失败 | 钱白扣、无提示 | 「图纸生成失败」+【重新生成】（regen 扩展 bought 分支）+ cost 前端退款 |
| 修改图纸 | 无 | 详情弹层 ✏️ 编辑名称/描述 → BlueprintModal `edit` → VehiclePanel `edit-blueprint` → SystemPanel `veh-edit-blueprint` → App `onSysVehEditBlueprint`（本地 upsert + `sys_vehicle_blueprint_edit` 宿主 doc 同步） |

### 关键代码
- `App.vue onSysVehBuyBlueprint`：`upsertBlueprint({ id: reqId, ..., status: "generating" })`——占位 id 与宿主 doc id（reqId）一致，后续回包按同 id 覆盖推进。
- `vehicleStore upsertBlueprint`：同 id 覆盖 / 不存在新增，source/status 语义保持。
- `entry.ts sys_vehicle_blueprint_edit`（新增 case）：改 doc name/desc → 推 done 回包 → watchVehicleAI upsert 对齐。

## 二、「明明生成成功却显示兜底图」取证链（agnes）

### 现象
载具（高达红车/单车）生图：用户 curl 验证 agnes 网关返回 200 + `data[0].url`，游戏里却显示兜底图。

### 取证过程
1. 宿主请求日志 `toonflow-game-app/logs/req/req_1797043936404_*.json`：宿主内部语义 `resType:"b64"`，厂商真 body `response_format:"url"`——agnes 按 url 返回（`b64_json:""`），宿主按 b64 语义走 url→base64 转换。
2. `image/index.ts:162`：`resType==="b64"` 且厂商返回 url → `urlToBase64(url)` 下载转 base64。**该函数此前无 timeout、无重试**——COS 大图（实测该图 1.4MB PNG，200 可下载）网络瞬断/慢响应 = 整单生图判失败 → 插件走兜底。这是「厂商成功、游戏兜底」的断点。
3. 宿主进程启动时间（12/11 23:04）晚于全部生图代码修改（12/9~10）——排除旧进程跑旧代码嫌疑。

### 修复
- 宿主 `image/index.ts urlToBase64`：axios 30s timeout + 最多 3 次尝试（间隔 1.5s/3s），commit `8853881`（app 仓 dev 分支）。

## 三、载具生图完全对齐「角色形象 AI 生成」方式（用户拍板）

### 两条链路的分岔（修复前）
- 角色形象：`pluginAgentRun("convoy-doomsday-sprite-img")` → 插件侧 sprite 分支（`channel:"image"` + **`matting:true`**）→ 宿主 PluginAiChannel
- 载具：**绕过插件侧封装**，直接 `run(VEHICLE_BLUEPRINT_AGENT+"-img", input)`（无 matting）

### 对齐后
`generateVehicleImageAI` 改走 `pluginAgentRun(SPRITE_GEN_AGENT)`（即 convoy-doomsday-sprite-img 分支）：
1. 同一 PluginAiChannel image 契约 / 同一模型槽 storyImageModel / 同一超时口径（SPRITE_AGENT_TIMEOUT_MS=150s）；
2. `matting:true`——载具提示词本就要求品红 #FF00FF 底，宿主抠图后直接得透明底贴图（与角色形象一致），不再把品红底原图塞进游戏；
3. 参考图 ≤3 同规格。

### 注意
- `VEHICLE_IMAGE_TIMEOUT_MS` 已删除（被 SPRITE_AGENT_TIMEOUT_MS 取代）。
- matting 未配置/失败时保留品红原图不阻断（output.matting="skipped"）。

## 四、部署记录
- esbuild entry.js ✓ / vue build ✓ / install v0.2.1 ✓ / commit `871c292`（插件仓 feat_mapediter）
- 宿主仓 commit `8853881`——**60002 后端需重启生效**（tsx 直跑 src；nodemon watch 自动重启则无需手动）。
- dev-host（map-editor backend）重启后新 entry.js 自动加载（mtime 重启机制）。
