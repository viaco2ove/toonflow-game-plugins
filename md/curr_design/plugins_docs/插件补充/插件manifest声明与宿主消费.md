# 插件 manifest 声明与宿主消费（2026-12-31）

> 范围：`manifest.json` 里**当前真实生效**的字段，以及宿主（后端 / 网页端）各自怎么消费它们。
> 依据：`toonflow-game-app/src/lib/pluginRegistry.ts`、`src/lib/plugins/PluginTickCore.ts`、`src/lib/mcp/tools.ts`、
> `Toonflow-game-web/src/components/ScenePlay.vue`、`src/composables/usePluginRuntime.ts`，
> 以及参考实现 `plugins/convoy-doomsday/manifest.json`（v0.7.42）。
>
> 核心原则：**宿主不硬编码任何插件的业务语义**。动作快慢、工具叫什么、交互是实时还是回合，
> 全部由插件在 manifest 里声明；宿主只做通用分流。新接一个插件 = 宿主零改动。

---

## 一、顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | ✅ | 反向域名唯一标识。**运行时一切路径/数据 scope 都按它**，不是文件夹名 |
| `name` | ✅ | 显示名（字符串，非 LocalizedString） |
| `version` | ✅ | semver |
| `author` / `description` |  | 展示用 |
| `toonflow-game-app-ver` | 建议 | 插件适配的宿主后端版本（convoy 写 `1.0.37`）。用于人工核对，不做运行时强校验 |
| `main` | ✅ | 后端源码 `entry.ts`（人只改这份） |
| `entry` | ✅ | 后端产物 `entry.js`（宿主 import 的就是这份，**严禁手编辑**） |
| `contributes` | ✅ | 能力声明，见下 |

> 已废弃、当前实现不再读取的字段：`specVersion`、`permissions`、`panel`、`settings`、`dependencies`、
> `backendEntry`、`LocalizedString`、`type` / `gameType` / `mount`（早期前端 ctx 注入方案遗留）。

---

## 二、`contributes.minigame`

```jsonc
"minigame": {
  "type": "convoy_doomsday",     // 小游戏类型标识（写入 public_state.plugin_type）
  "title": "末日车队",
  "width": 960,                  // iframe 建议尺寸
  "height": 540,
  "entry": "ui/game.html",       // iframe 入口（vite 单文件产物）
  "interaction": "realtime",     // ★ 可选：realtime（默认）/ turn-based
  "protocol": {                  // ★ 动作协议声明（2026-12-13 通用能力）
    "immediateActions": ["tick", "move", "attack", "..."],
    "slowActions": ["sys_chat", "ai_fresh_sprite", "..."]
  }
}
```

### 2.1 `interaction`（交互形态）

| 值 | 语义 | 宿主行为 |
|---|---|---|
| `realtime`（缺省） | 实时型：插件自己按帧发 `tick` | 宿主按实时链路处理（WS 主通道 / HTTP 回退） |
| `turn-based` | 回合/指令型：插件**不发 tick**，只在玩家出招时发 action（通信量 → 0） | 宿主把该值作为 `?interaction=turn-based` 拼进 iframe URL（`ScenePlay.vue` `appendInteraction`） |

> 现状：`interaction` 只被**网页端**消费（拼 URL 参数给插件自己看），后端不读。
> 回合型插件仍需在 `protocol` 里声明动作类别，后端锁策略与它无关。

### 2.2 `protocol.immediateActions` / `protocol.slowActions`

插件自己声明「哪些动作是即时的、哪些是慢的」。宿主两侧分别消费：

**后端（`PluginTickCore.performPluginTickCore`）——决定用哪把锁**

```ts
const actionProtocol = await getPluginActionProtocol(userId, pluginId);
const slowActions = actionProtocol?.slowActions || [];
const isSlowCmd = slowActions.length ? slowActions.includes(action) : action.startsWith("sys_");
const lockFn = isSlowCmd ? withSlowLock : withSessionLock;
```

| 命中 | 锁 | 效果 |
|---|---|---|
| `slowActions` | `withSlowLock`（慢锁） | 不与 10Hz 帧 tick 抢锁；AI/生图期间游戏帧照常推进 |
| 其余 | `withSessionLock`（fast 锁） | 帧 tick / MCP 写操作共用，毫秒级互斥防覆盖 |

- **未声明 `slowActions` 时回退旧规则**：`action.startsWith("sys_")` 视为慢命令 → 老插件行为不变。
- 读取带进程内缓存（`protocolCache`，TTL 60s）+ 安装时预热（`primeActionProtocolCache`），避免每拍查库。
- 声明了 `slowActions` 就**完全以声明为准**：`sys_` 前缀不再自动算慢动作，必须显式列出。

**网页端（`ScenePlay.vue`）——决定排队还是直发**

| 命中 | 行为 |
|---|---|
| `immediateActions` | **直发**，不进保序队列（慢请求在途时也能立即执行） |
| 其余 action | 进保序队列（`PLUGIN_ACTION_QUEUE_MAX = 32`）；队列满 → 直接并发发出（**不丢玩家动作**） |
| 帧 `tick` | 在途时只记「最新一帧参数」（latest-wins 覆写，不丢弃） |
| 未声明 `protocol` | 全部按保序队列处理（保守，等价旧行为） |

> ⚠️ 一个动作可以**同时**出现在两个列表里（convoy 的 `ai_generate_segment_img` 就是）。
> 语义不冲突：网页端当它「即时直发」，后端当它「慢锁」。是否该同时声明，取决于
> 「前端要不要抢在慢请求在途时立刻发出去」和「后端要不要避开帧锁」两个独立问题。

### 2.3 声明建议

1. **凡是会调模型 / 生图 / 长耗时的 action，必须进 `slowActions`**，否则会占住 fast 锁，画面冻结。
2. **凡是玩家点击后必须当帧有反馈的输入类 action，进 `immediateActions`**（移动、攻击、开关面板、翻页）。
3. 纯表现/查询类（`ai_query_state`、`sys` 面板）也适合放 `immediateActions`。
4. 名字别复用宿主语义：`sys_` 前缀只是历史回退规则，不是契约。

---

## 三、`contributes.sidebar`

```jsonc
"sidebar": [
  { "id": "convoy-doomsday-cmd", "label": "末日车队", "command": "#末日车队" }
]
```

- `command` 必须以 `#` 开头；用户在聊天框输入即触发该插件 minigame。
- 后端 `PluginExecutor.scanPluginCommands(userId)` 只扫 **已启用且 status=installed** 的插件；同名命令**先到先得**。

---

## 四、`contributes.mcpTools`（AI 操作游戏世界）

> 宿主只做「注册表 + 通用分发」（`src/lib/mcp/tools.ts`）。工具的业务语义、参数、什么算成功，
> **全部由插件声明**；权威执行在插件 `entry.handle_action`。

```jsonc
"mcpTools": [
  {
    "name": "kill_mob",                       // ^[a-zA-Z][a-zA-Z0-9_]{1,63}$，非法整条跳过并告警
    "title": "攻击野怪（权威结算）",
    "kind": "action",                         // action=写（默认）/ read=读
    "action": "ai_kill",                      // 转发到 entry.handle_action 的 action；缺省 = 工具名
    "description": "给 AI 的工具说明（写清前置步骤，如「先用 query_state 拿 enemy id」）",
    "required": ["targetId"],                 // 协议级必填，缺 → JSON-RPC -32602
    "inputSchema": { "type": "object", "properties": { "targetId": { "type": "string" } }, "required": ["targetId"], "additionalProperties": false },
    "successPattern": "^普攻 → .+ -\\d+$"      // 响应文案成功判定正则；不匹配 → isError
  }
]
```

| kind | 宿主通道 | 语义 |
|---|---|---|
| `action`（默认） | `executePluginActionWithState()` | 与 tick 共用内存态 + **fast 锁**；`forceSync` 返回即落库。**绝不在 MCP 层直接改 state** |
| `read` | `readPluginStateSnapshot()` + `executePluginAction()` 直读 | 不加锁、不落盘、不写内存态（容忍毫秒级竞态） |
| `host` | 宿主内置 handler | 与插件无关的通用能力（当前只有 `plugin_events_push` 事件队列） |

要点：

- manifest **每次现读**（`loadPluginManifestFromFile`），改了即生效，不用重启。
- `inputSchema` 缺失时兜底 `{ type:"object", properties:{} }`；`successPattern` 非法正则 → 忽略（视为成功）。
- 未声明 `successPattern` → 一律视为成功（read 类工具通常不声明）。
- ⚠️ **声明的 `action` 必须在 entry 里真实存在**，否则调用落到 `emptyState` 兜底路径，返回空 state。
- 跨插件工具名撞车：内置工具优先，先注册者保留并告警。

---

## 五、参考实现：convoy-doomsday v0.7.42 的声明分布

| 项 | 值 |
|---|---|
| `toonflow-game-app-ver` | `1.0.37` |
| minigame | `convoy_doomsday` / 960×540 / `ui/game.html` / **无 `interaction`**（实时型） |
| `immediateActions` | 约 110 个：`init`/`start`/`tick`/`move`/`attack`/`skill`/`item`/`page`/各类 `sys_*` 面板与商城任务链/`ai_query_state`/`ai_spawn`/`mob_intent`… |
| `slowActions` | 27 个：全部 `ai_*` 生图/生成类 + `sys_chat`/`sys_brain`/`sys_group_chat`/`sys_quest_ask`/`sys_shop_refresh`/`sys_sprite_generate`/`sys_dungeon_generate`/`sys_space_invite`/`sys_sms_speak`… |
| `mcpTools` | 7 个：`query_state`(read) / `kill_mob` / `clear_effect` / `spawn_entity` / `convoy_drive` / `convoy_interact` / `convoy_scavenge`（后 6 个 action） |
| `sidebar` | 1 个：`#末日车队` |

---

## 六、易错点

1. **安装副本路径用 `manifest.id`，不是文件夹名**：`toonflow-app-run-db/plugins/<userId>/com.toonflow.convoy-doomsday/entry.js`。
2. **声明了 `slowActions` 就别再指望 `sys_` 前缀自动生效**——回退规则只在「一条都没声明」时启用。
3. **协议缓存 TTL 60s**：刚改完 manifest 想立刻生效，要么等 60s，要么重装（安装会预热缓存）。
4. **`interaction` 后端不读**：回合型插件不要指望后端据此改行为，它只是给 iframe 的 URL 参数。
5. **mcpTools 的 `action` 与 `successPattern` 要一起调**：改了 action 忘了改正则 → AI 侧看到「成功」但实际失败（或反之）。
6. **别把业务语义塞回宿主**：需要新的分流维度时，正确做法是扩展 manifest 声明 + 宿主加通用消费，而不是在宿主里 `if (pluginId === "...")`。
