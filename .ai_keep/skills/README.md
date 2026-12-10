# Skills 目录说明

本目录存放 Toonflow Game 插件项目相关的 Agent 技能（skills），按用途分为：地图认知/编辑、地图集生产流水线、测试验证、打包部署、版本管理等。每个子目录一个技能，入口文件为 `SKILL.md`。

## 地图认知与编辑

| 技能 | 用途 |
|---|---|
| **cognitive-tiles-maps** | 改地图前先"看清"现状：渲染地图整图/分层图/逐格材质图，产出图集总览拼图，按颜色/分类筛选瓦片。避免靠 gid 瞎猜瓦片和坐标。 |
| **tiles-maps-editor** | 编辑 toonflow 瓦片地图（maps/*.json + 图集 png）：改瓦片布局、街道走向、建筑结构、加/改 NPC 怪物，改完必须渲染截图自查。 |
| **tile-style-change** | 以"对象/系列"为单位给图集换皮相：查某对象占哪些格子、替换新造型、评估哪些格子最值得换风格，产出 32×32 像素图集。 |
| **toon-maps-renderings** | 生成/编辑地图概念效果图：保持地图布局骨架和像素质感的前提下，按故事主题渲染氛围更浓的概念图。 |

## 地图集生产流水线（编排层）

| 技能 | 用途 |
|---|---|
| **toon-maps-modification-workflow** | 把概念原型图/故事设定落地成地图集：要素缺口分级（现成 tile / 换色 / 补 tile / 补实体），按 A 数据重排、B 贴图替换、C 整体重绘三档执行。 |
| **prototype-map-pipeline** | 从原型概念图出发：切图规划 → 落地地图 JSON/图集 → 在本地地图编辑器（5176）出图验证。 |
| **convoy-doomsday-modification-workflow** | 末日车队（convoy-doomsday）地图集专用修改工作流：地形说明、地形样例、路段拼装与 agent 链路的分层改造。 |
| **convoy-doomsday-prototype-map-pipeline** | 把末日车队的路段地形说明落成可视化"地形样例地图"：插画切片或白名单拼贴两条工艺，供编辑器背景与游戏内样例图机制使用。 |
| **survival-barrier-design** | （目录暂为空，无 SKILL.md） |

## 测试验证

| 技能 | 用途 |
|---|---|
| **browser-skill-canvas** | 用 bsk CLI 驱动浏览器里的 canvas 游戏/应用做实机验证：注入调试句柄、模拟按键行走、手动渲染一帧、像素取证、canvas 导出截图。 |
| **test-browser-skill-web** | 用 bsk 端到端实测 Web 宿主（5175）里的野外生存插件：沿固定路径进入游戏，验证插件挂载、战斗、AI 决策、切图等功能。 |
| **toon-plugins-plugins-event-check** | 静态验证地图集主线/委托任务数据可用性：talk/kill/gather/arrive 逐节点核对、任务链引用、事件 flag 闭合，排查任务卡死/不计数。 |
| **convoy-task-check** | 静态验证末日车队（convoy-doomsday）任务设计可用性：主线/支线链结构、四类目标段内生成口径、地图集与兜底包双包一致性、tbg 内嵌数据，排查链卡死/永不可完成。 |

## 打包与部署

| 技能 | 用途 |
|---|---|
| **toon-plugins-plugins** | 用 toon_plugins CLI 上传野外生存插件和全部地图集故事包到 .env 指向的后端部署机（上传前先探活，IP 以 .env 为准）。 |
| **compressed-plugins-mapset** | 插件包与地图集包瘦身：打包去冗余 + PNG 量化到 256 色调色板，把数百 MB 压到几十 MB，加快安装/上传。 |
| **h5app-Install** | 把 web 前端打包成安卓 APK 并安装：构建 web → 同步 dist 到 Android assets → gradle 打包 → adb 安装启动。 |

## 版本管理

| 技能 | 用途 |
|---|---|
| **increase-version-all** | 三个仓库（后端 app / 前端 web / 野外生存插件）统一升 patch 版本号，或一键设为指定版本。 |

## 工作区同步

| 技能 | 用途 |
|---|---|
| **workshops-toonflow-field-survival** | 把当前项目窗口里的插件工作区（workshops/toonflow-field-survival）复制到 skills 变量指定的工作区目录。 |
