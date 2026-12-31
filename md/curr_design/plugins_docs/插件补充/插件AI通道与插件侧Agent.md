# 插件 AI 通道与插件侧 Agent（2026-12-31）

> 范围：插件怎么调大模型。**宿主只提供一个通用通道，插件业务全在插件仓**。
> 依据：`toonflow-game-app/src/lib/plugins/PluginAiChannel.ts`、`src/lib/plugins/toonflowTsApi.ts`，
> 参考实现 `plugins/convoy-doomsday/src/agents/{pluginAgentClient,groupOrchestrator,freshAgents,plugins.prompts}.ts`。

---

## 一、一句话总结

`ctx.tsApi.agent.run(agentName, input, aiConfigKey?)` 是**唯一**入口；
`agentName` **只作日志标识，不参与路由**；宿主按 `input` 的契约（`channel: text | image`）转发，
不做任何业务校验。提示词、入参拼装、JSON 解析、sanitize、兜底，**全部写在插件里**。

### 整改背景（2026-12-04）

原宿主 `src/lib/plugins/PluginAgentRunner.ts` 按插件业务 agent 名硬编码白名单分发，
并把某个插件的 prompt 拼装 / JSON 解析 / sanitize / fallback 全写在宿主里 —— 插件私有业务污染宿主仓。
**该文件已整体删除**；宿主只留 `PluginAiChannel.ts`（通用 text/image 路由）。
插件侧的对应物是 `src/agents/pluginAgentClient.ts`。

> ⚠️ 任何文档/代码里出现「在宿主注册插件 agent」「`plugins.prompts.ts` 在宿主」的说法都是**过期信息**。

---

## 二、调用契约

```ts
// 插件 entry.ts 内
const r = await ctx.tsApi.agent.run("plugin-llm", input, "storyOrchestratorModel");
// → { ok: boolean, output?: Record<string, any>, error?: string }
```

`toonflowTsApi.ts` 的实现就一行：`runPluginAiChannel(input, aiConfigKey ?? "storyMiniGameModel", agentName)`。

### 2.1 输入（`PluginAiInput`）

| 字段 | 通道 | 说明 |
|---|---|---|
| `channel` | 两者 | `"text"`（缺省）/ `"image"` |
| `systemPrompt` | 两者 | **插件自带提示词**。与 `promptCode` 二选一；两者都空 → 直接 `ok:false`（"systemPrompt 缺失：宿主不持有插件提示词…"） |
| `promptCode` | 两者 | 仅限**宿主自身持有**的通用提示词（如任务模式 speaker 提示词），走宿主 `getPromptByCode` 注册表。插件私有提示词必须自带 |
| `userPrompt` | text | 必填，插件自己拼业务上下文；空 → `ok:false` |
| `parseJson` | text | `"object"` = 提取 `{...}`；`"any"` = `{...}` 或 `[...]`；**缺省 = 不解析，原文 `{ text }`** |
| `prompt` | image | 必填，画面描述 |
| `imageBase64` / `refImages` | image | 参考图，data:URL / http(s) / 裸 base64，**≤3 张**；`imageBase64` 优先。统一转 PNG；带图失败自动降级文生图并在 `output.note` 说明（`refDropped:true`） |
| `style` | image | 画风提示，拼进 prompt |
| `size` | image | `"1K"`（缺省）/ `"2K"` / `"4K"` |
| `aspectRatio` | image | 缺省 `"1:1"` |
| `matting` | image | `true` → 生成后调宿主通用抠图（`storyAvatarMattingModel` 槽位）。未配置/失败 → 保留原图，`output.matting="skipped"`，**永不阻断** |
| `timeoutMs` | 两者 | 缺省 text 60s / image 150s，下限 3s |
| `aiConfigKey` | 两者 | 通过 `agent.run` 第三参传（image 通道内部**优先取 `storyImageModel`**，取不到才回退该 key） |

### 2.2 输出

| 通道 | `output` |
|---|---|
| text（无 `parseJson`） | `{ text: 原文 }` |
| text（`parseJson`） | 解析后的对象/数组；**解析失败 → `ok:false` 且 `output:{ text: 原文 }`**（插件可二次兜底） |
| image | `{ image: dataURL, prompt, source:"ai", matting: "skipped"\|厂商名, refDropped?, note? }` |

### 2.3 模型配置 key

| key | 用途 |
|---|---|
| `storyMiniGameModel` | `agent.run` 缺省（小游戏模型） |
| `storyOrchestratorModel` | 剧情/编排类（群聊编排器、发言器、新鲜实体信息）——「与宿主剧情模式同模型」 |
| `storyImageModel` | image 通道首选（生图） |
| `storyAvatarMattingModel` | 抠图（宿主内部，`matting:true` 时用） |

### 2.4 宿主侧通用处理（与业务无关）

- text：`u.ai.text.invoke({ plainTextOutput: true, messages:[system,user] })` —— 拿原始文本自己提取（避免 SDK 在 responseFormat 下吞 text）。
- image：`u.ai.image({ prompt: userText, imageBase64, size, aspectRatio, resType:"b64" })`；
  **大图压缩**（>300KB 且压得更小才动）：JPEG q90、最长边 1600 —— 否则 1~3MB 的 base64 会把 pluginData 通道/落库拖超时。
- JSON 提取只做**语法级**容错（剥 ``` 围栏、截取 `{...}` / `[...]`），不做业务校验。

---

## 三、插件侧标准结构（照 convoy 抄）

```
plugins/<plugin>/
├─ entry.ts                      # 业务 action；import 下面的 agent 模块
└─ src/agents/
   ├─ plugins.prompts.ts         # 全部提示词常量（宿主不持有）
   ├─ pluginAgentClient.ts       # pluginAgentRun(context, agentName, input)：旧 agent 名 → 业务逻辑 → 通用通道
   ├─ groupOrchestrator.ts       # 业务编排示例：编排器 + 逐角色发言器
   └─ freshAgents.ts             # 业务生成示例：信息生成 + 形象生图
```

> `entry.ts` 用 esbuild `--bundle` 编译，这些 `import` 会被**内联进单文件 `entry.js`**，不产生运行时外部依赖。
> 漏了 `--bundle` → `entry.js` 残留相对 import → 后端 `ERR_MODULE_NOT_FOUND` → 「entry 模块加载失败」→ 开局永远超时。

### 3.1 `pluginAgentClient.ts` 的形状

```ts
async function aiChannel(context, input, aiConfigKey?, caller = "") {
  const run = context?.tsApi?.agent?.run;
  if (!run) return { ok: false, error: "宿主未接入 AI（agent 通道不可用）" };
  return run(caller || "plugin-ai-channel", input, aiConfigKey);   // agentName 仅日志
}

export async function pluginAgentRun(context, agentName, input) {
  if (name === "<旧业务 agent 名>") { /* 拼 userPrompt → aiChannel → extractJson → sanitize/merge/fallback */ }
  if (name === "<sprite 生图>")     { /* channel:"image" + matting 决策 */ }
  if (input?.channel === "image" || input?.prompt != null) return aiChannel(context, { channel:"image", ...input }, input.aiConfigKey, name);
  if (input?.systemPrompt) return aiChannel(context, { channel:"text", systemPrompt, userPrompt, parseJson, timeoutMs }, input.aiConfigKey, name);
  return { ok: false, error: `未知插件 agent: ${name}（宿主已不认识插件 agent 名，请在插件 pluginAgentClient 内实现）` };
}
```

要点：

- **保留旧 agent 名当"业务分支标签"**是允许的（convoy 就保留了 `field-survival-*` / `task-speaker-agent`），
  但路由发生在**插件内**，宿主看不到这些名字。
- 通用兜底两条：`input.channel==="image"` 透传；`input.systemPrompt` 存在则按 text 透传。
- JSON 提取自己再实现一遍（`extractJson` / `extractJsonAny`），因为**不声明 `parseJson` 时宿主只给原文**。

### 3.2 编排器 + 发言器（群聊模式，值得照抄）

> 教训原文：「把所有台词一次生成 → 同一上下文产出 → 口吻/字数/结构雷同」。

| 角色 | 调用 | 职责 |
|---|---|---|
| 编排器 `runGroupOrchestrator` | 1 次 LLM（`parseJson:"object"` 必须显式传） | **只决定谁发言、什么顺序**，不写台词 |
| 发言器 `speakAsCharacter` | **每角色 1 次独立 LLM** | 各自角色卡 + 群聊最新历史（含前面人刚说的话）→ 各自台词 |

配套的输出校验 `normalizeSpeakerIds`：id 必须是群成员、去重、限量（1~8）、**被 @ 点名者排第一（模型漏掉就直接补进名单并挤掉末位）**。
超时 25s；模型 key `storyOrchestratorModel`；agent 名 `plugin-llm`。

### 3.3 生成类（信息 + 形象）

- 信息生成：text 通道 + `parseJson:"object"` → `normalize*()` 做**数量钳制 / 字段截断 / 枚举归一 / boss 归一**，永不抛错。
- 形象生图：走**带抠图的 sprite 分支**（`pluginAgentRun(ctx, "<plugin>-sprite-img", { channel:"image", matting:true, ... })`），
  插件侧用 `input.mattingMode` 决定 `"backend"`（宿主抠图）/ `"chroma"`（提示词要纯色底 + 前端色键抠图）。
  > 坑：走通用 image 透传分支**不带 matting** → 纯色底原样返回（2026-12-12 实测）。

---

## 四、四条铁律

1. **提示词必须插件自带**（`systemPrompt`）。宿主不持有插件提示词；`promptCode` 只用于宿主自己的通用提示词。
2. **要 JSON 就显式传 `parseJson`**。text 通道缺省**原文直通**（`output={text}`），不传的话 `out.xxx` 恒为 undefined
   —— 表现为「调用成功但结果为空」，静默失败（2026-12-10 实测：编排器 3s 返回 ok:true 但 `speakers=[]`）。
3. **业务校验与兜底在插件侧**，且**不许让整局失败**：数量钳制、非法值纠正、fallback 数据；失败也要把结果写回 state。
4. **长耗时结果不要塞 HTTP 回包**：写 `state.xxxResult` + `reqId`/`opId` 配对，或走两段式受理（见工作机制文档）。

---

## 五、易错点

| 现象 | 根因 | 处理 |
|---|---|---|
| `systemPrompt 缺失：宿主不持有插件提示词` | 既没传 `systemPrompt` 也没传 `promptCode` | 插件自带提示词 |
| 调用 ok:true 但字段全空 | 没传 `parseJson`，拿到的是 `{text}` | 显式 `parseJson:"object"`；并在插件侧做「`out.text` 里再抽一次 JSON」的双保险 |
| 生图返回纯色底没抠 | 走了通用 image 透传（不带 `matting`） | 走 sprite 分支 / 显式 `matting:true`；前端再备色键兜底 |
| 勾了参考图但没生效 | 传了宿主不读的字段名 | 用 `imageBase64`（优先）或 `refImages`，≤3 张 |
| 大图把通道拖超时 | 1K PNG base64 1~3MB | 宿主已统一压 JPEG（q90/1600）；插件侧别再自己塞超大 data:URL 进 state |
| `未知插件 agent: xxx` | 插件内 `pluginAgentRun` 没实现该分支 | 在插件 `pluginAgentClient.ts` 里实现，别去宿主加 |
| 换了模型没生效 | `aiConfigKey` 没传，走了缺省 `storyMiniGameModel` | `agent.run` 第三参传 key；image 通道注意宿主优先 `storyImageModel` |
