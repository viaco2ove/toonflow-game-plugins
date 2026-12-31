# vite build

> 前端产物构建（`ui/game.html`）。**后端逻辑不走这条路**——后端跑的是 `entry.js`（entry.ts 的 esbuild 产物）。
> 最后更新：2026-12-31
>
> **2026-12-31 修订（以 convoy-doomsday v0.7.42 为准）**：
> §两套产物「链路完全独立」已不成立 —— `entry.ts` 现在会 import `vue/src/convoy/*` 的**共享纯逻辑**
> （`terrainCompose` / `terrainMaterials` / `convoyMock`）与 `src/agents/*`（提示词、agent 客户端、编排器），
> 所以 **esbuild 必须 `--bundle`**，且改共享模块要**两条链路都重新构建**。
> 另补：test-host（node 最简拟真 host）、产物体积现状、`--conn` dev-host 的已知限制。

## 构建

```bash
cd plugins/toonflow-field-survival/vue
npx vite build
```

目的：把 `src/` 下所有 TS/Vue 文件 + 依赖编译压缩成单个静态文件，输出到 `../ui/index.html`
（`vite.config.ts` 的 `viteSingleFile` 插件内联成单文件 HTML）。

> ⚠️ 构建产物名是 `index.html`，**不是** `game.html`。
> `npm run build` 脚本里会在 vite build 之后 `renameSync('../ui/index.html','../ui/game.html')`——
> 宿主 `getAsset` 取的是 `ui/game.html`。手动 `npx vite build` 后记得改名，否则前端拿不到产物。

## 两套产物，别搞混

| 产物 | 由谁生成 | 跑在哪 | 改它意味着 |
|---|---|---|---|
| `ui/game.html` | **vite build**（vue/src → 内联 bundle） | 浏览器 iframe（前端 UI/渲染/输入） | 改前端 |
| `entry.js` | **esbuild**（entry.ts → bundle） | 60002 后端（`entry.handle_action`） | 改后端游戏逻辑 |

**★ 2026-12-31：两条链路不再「完全独立」。** convoy 的 `entry.ts` 顶部就 import 了：

```ts
import { runGroupOrchestrator, speakAsCharacter, narratePlotLine } from "./src/agents/groupOrchestrator";
import { runFreshEntitiesAI, generateFreshSpriteAI } from "./src/agents/freshAgents";
import { pluginAgentRun } from "./src/agents/pluginAgentClient";
import { handleConvoyMock } from "./vue/src/convoy/convoyMock";
import { alignBeats, compose, validateBlueprint, repairBlueprint } from "./vue/src/convoy/terrainCompose";
import { allowedGids, composeLayers, type Palette } from "./vue/src/convoy/terrainMaterials";
```

由此产生三条硬约束：

1. **esbuild 必须 `--bundle`**：漏了 → `entry.js` 残留相对 import → 后端 `ERR_MODULE_NOT_FOUND` → 「entry 模块加载失败」→ 小游戏**永远开局超时**。
   宿主统一命令（`pluginEntryConsistency.ts`）：`--outfile=entry.js --bundle=true --format=esm --target=es2020`。
2. **改 `vue/src/convoy/*` 的共享模块 = 两条链路都要重建**（vite build + esbuild + cp 安装副本），否则前后端算法不一致。
3. **共享模块必须是纯逻辑**（不碰 DOM / 不依赖浏览器 API），否则 bundle 进 entry.js 会在 Node 侧炸。

详见 [`entry.js和entry.ts 的关系和说明.md`](./entry.js和entry.ts%20的关系和说明(2026-10-07).md)。

## 产物体积现状（2026-12-31，convoy v0.7.42）

| 文件 | 大小 | 说明 |
|---|---|---|
| `entry.ts` | 15627 行 / 905KB | 后端唯一源码 |
| `entry.js` | 722KB | esbuild bundle 产物，**不入 git** |
| `ui/game.html` | 5.2MB | vite 单文件产物（内联全部 JS/CSS/资源） |
| `ui.tbg` | 4.3MB | 安装包（zip） |
| `src/agents/plugins.prompts.ts` | 70KB | 提示词常量（宿主不持有） |

> ⚠️ `ui/game.html` 已 5.2MB：iframe 首屏解析与 postMessage 序列化成本都要算进去；
> 大图继续走资产外置，别再往单文件里塞 base64。

## 开发模式（不用构建）

```bash
cd plugins/toonflow-field-survival/vue
npm run dev                                        # 普通 dev
npm run debug -- --story=赦夜人冥夜走廊-第二季 --conn   # 带拟真宿主桩（本地选人开局，无需 5175）
```

- `--conn` 模式在 3000 端口起「拟真宿主桩」：浏览器打开 `http://localhost:3000/` 即可选人开局，
  **不需要另起 5175 宿主**。
- ⚠️ 桩**不接 60002**：状态全在 vite 进程内存里，且其 tick 由客户端 tick 消息驱动
  （客户端不发 → 桩不推进 → 前端画面冻结）。验证真实链路必须打 60002。
- vite 启动时会 `fetch /plugin/rebuild` 触发 60002 侧 esbuild 现编 + 清 entry 缓存，
  保证 dev-host 与安装副本同源。

## test-host：不开浏览器的 entry 回归（convoy 自带）

```bash
cd plugins/convoy-doomsday
node test-host/server.js        # 最简拟真 host，端口 5000
node test-host/<xxx>.test.mjs   # 数十个 *.test.mjs，逐 action 断言
```

| 形态 | 状态在哪 | 适合 |
|---|---|---|
| dev-host（vite `--conn`，3000） | vite 进程内存（`window.__devHostPluginData`） | 看界面、点交互 |
| **test-host（node，5000）** | node 进程内存 | **entry 纯逻辑回归 / CI**，不用浏览器 |
| 真宿主（5175 + 60002） | 内存态 + sqlite | 落库、锁、并发、MCP、模型 |

> 三者都**不共享状态**。dev-host / test-host 都不接 60002，验真实链路必须打 60002。

## 相关

- 插件整体运行机制：[`插件工作机制(2026-10-07).md`](./插件工作机制(2026-10-07).md)
- 数据存储（含内存态 / 资产外置）：[`数据储存.t_plugin_session_data.md`](./数据储存.t_plugin_session_data.md)
- manifest 声明与宿主消费：[`插件manifest声明与宿主消费.md`](./插件manifest声明与宿主消费.md)
- AI 通道与插件侧 Agent：[`插件AI通道与插件侧Agent.md`](./插件AI通道与插件侧Agent.md)
