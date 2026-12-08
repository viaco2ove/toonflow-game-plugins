---
name: browser-skill-canvas
description: 用 browser-skill（bsk CLI）驱动浏览器里的 canvas 游戏/应用做实机验证：注入调试句柄、hidden 标签页冻结应对、模拟按键真实行走、手动渲染一帧、像素级取证、canvas 导出 PNG 截图。当需要在 hidden 标签页验证 canvas 画面、对游戏内 UI/指示器截图留证、驱动角色真实行走测试、或 canvas 截图全黑需要取证时使用。
---

# browser-skill-canvas

## Purpose

`bsk` 的 Agent Window 是**后台标签页**（`document.hidden=true`），canvas 游戏的 rAF 渲染循环和 timer 全部冻结——直接 `screenshot` 得到的是全黑图，`evaluate` 改坐标也看不到画面变化。本技能提供一套「调试句柄注入 + 手动渲染/步进 + 像素取证 + dataURL 导出」的完整工作流，让 hidden 标签页也能做**可自证的实机验证**。

## Input

必填：
1. 目标页面 URL（如 `http://localhost:3000`）与 canvas 选择器（如 `canvas.stage`）
2. 已通过 browser-skill 建立 bsk 会话（`bsk session start` → `tab list` 拿 tab_id）

可选：
3. 页面源码修改权（注入调试句柄——注入后必须按项目流程重启服务 + reload 页面）
4. 验证目标描述（如「往后走一段，截两个返回门感应圈」）

## Process

### Step 1 — 会话与页面就绪

```bash
bsk status                                   # daemon 活着、browsers connected ≥1
bsk session start --agent-name zcode --browser <id> --json   # 拿 session_id（5min 空闲自杀）
bsk tab list --session <SID> --json          # agent scope 的 tab_id
bsk navigate --session <SID> --tab-id <TID> "http://localhost:3000"
bsk cooperate --session <SID> --tab-id <TID> sync    # 每次页面变化后都要 sync 拿新 context_id
bsk evaluate --session <SID> --tab-id <TID --unverified "<js>" --json   # canvas 页面变化快，一律 --unverified
```

坑：
- `bsk navigate` 到**相同 URL 不会触发 reload**（`performance.timeOrigin` 不变）→ 必须 `evaluate "location.reload()"`。
- evaluate 返回空先查 `--json` 的 error 字段：多为 context 过期 → 重新 sync。
- daemon 空闲 600s 自杀（`daemon exceeded idle threshold`）→ `bsk daemon start --foreground` 后台起 + **需要用户侧页面刷新扩展才会重连**。
- 长流程把多步合并进**一条 bash 命令**（sync→点击→sleep→读状态），避免会话空闲超时。

### Step 2 — 注入调试句柄（页面源码，一次性）

在页面（如 App.vue / 主入口）的 onMounted 里加 [templates/debug-handles-template.ts](templates/debug-handles-template.ts) 的四个句柄：

| 句柄 | 作用 |
| --- | --- |
| `window.__FS_DEBUG__ = { get state(){ return state.value } }` | 实机读内部状态（实体/关卡/坐标） |
| `window.__switchLevel = switchLevel` | 直达任意关卡，免走路 |
| `window.__forceRender = () => render()` | hidden 下手动渲染一帧（probe/像素/导出全靠它） |
| `window.__stepTick = (n) => { for(i<n) { localTick(); 扫描组() } }` | hidden 下手动推进 n 个真实 tick（输入→移动→触发器→切图全走真逻辑）。★ 必须连 10Hz 附近扫描组一起跑，否则「走近才弹的按钮」（上车/对话/任务板/拾取）永远不出现 |
| `window.__portalProbe`（渲染循环内写） | 渲染探针：常显层数量/屏幕坐标，验证渲染层在跑（probe 为 null = 渲染层从未执行） |
| `setupState.state` | **真实数据源**（Vue 响应式代理）。★ 写操作必须用它——`__FS_DEBUG__.state` 是同一份数据的原始对象引用，往它赋值不生效 |

**铁律**：改完页面源码 → 按项目流程重启 dev 服务 → `location.reload()`。注入代码不重启永远不生效；反过来，页面混杂新旧代码时（HMR 断连）会出现同一页面多个坐标读数互相矛盾的「分裂状态」——判据见 Step 6。

### Step 3 — hidden 冻结的判断与对策

```js
// 判 tick 是否在动：两次读 state.tick，delta=0 即冻结
w.__tProbe = w.__FS_DEBUG__.state.tick;   // …sleep 5s… w.__FS_DEBUG__.state.tick - w.__tProbe
```

- rAF 循环 hidden 直接 return → 渲染/tick 全停是**正常现象**，不是 bug。
- 一切「画面/位置」验证都改成：`__stepTick(n)` 推进 + `__forceRender()` 渲染 + getImageData/toDataURL 取证。
- 按键：向 iframe 的 window 派发 `KeyboardEvent('keydown',{key:'a',code:'KeyA'})`（keydown 一次=持续按住，keyup 才释放），配合 `__stepTick` 就是「真实行走」——移动、碰撞、触发器、切图全走真代码。
- ★ `__stepTick` 必须连 10Hz 附近扫描组一起跑（扫描在渲染循环里）：否则「走近才弹的按钮」全部不出现，交互路径（上车/对话/任务板）根本没法验证。
- ★ 改数据用 `setupState.state`（真实响应式代理），不是 `__FS_DEBUG__.state`（同数据的原始对象引用，赋值不生效）。
- 触发器常是 **x 阈值**而非圆圈距离（如「走到段端 x ≥ half-2 才切图」）：走过头/没走到都不触发，边走边读数。
- **宿主侧 tick 驱动的行为在 hidden 下无法自证**：如「载具跟随玩家」依赖客户端上报位姿，hidden 下上报停 → 只能断言间接证据（实体仍在、坐标已归位、宿主态已落库）。
- ⚠ **过渡帧误判**（2026-12-12 白排查多轮）：宿主重建/切图期间前端 state 会短暂大幅缩水（实测 `entities` 从 29 掉到 4 甚至 0）。此刻读「目标实体不存在」是**假阴性**。凡断言「X 出现了 / 没丢」，必须 `sleep 3~5` 后**重读一次**，两次一致才算数；读数期间别发新 action（会延长过渡窗口）。

### Step 4 — 像素级取证

```js
const c = w.document.querySelector('canvas.stage');
const g = c.getContext('2d');
const d = g.getImageData(0, 0, c.width, c.height).data;
let red = 0, nonBlack = 0;
for (let i = 0; i < d.length; i += 4) {
  if (d[i] > 180 && d[i+1] < 120 && d[i+2] < 120) red++;      // 特征色：如红色指示器
  if (d[i] + d[i+1] + d[i+2] > 40) nonBlack++;                 // 非黑像素=画面有内容
}
```

用「特征色像素数」做客观断言（如红色 UI 元素是否画出、数量级是否合理）。hidden 下 `screenshot` 截合成器是黑的，**永远用 getImageData/toDataURL**。

### Step 5 — canvas 导出 PNG 截图

`toDataURL` 返回 ~2MB 的 dataURL，bsk stdout 直接看不了。用 [templates/export-canvas-template.py](templates/export-canvas-template.py)：

1. evaluate 执行 `c.toDataURL('image/png')`
2. 正则提取 `data:image/png;base64,...`
3. base64 解码写 `.cache/` 下 PNG
4. 用 Read 工具查看 PNG 自查，再把路径给用户

### Step 6 — 页面代码版本判据（防「验证的是旧代码」）

- **探针判据**：调试句柄不存在/探针不更新 = 页面没加载到该版本代码。
- **特征串判据**：`(async()=>{const r=await fetch('/src/App.vue'); return (await r.text()).includes('特征串');})()`——服务端 transform 新 ≠ 页面已加载新。
- **行为判据**（最硬）：每个改动找一个「新旧代码行为分叉点」，如「向后穿门落右端=新，落左端=旧」。
- 服务端重启窗口期 reload 会拿旧代码/失败页；改完源码必须重启服务再 reload。

### Step 7 — 层级隔离验证（判定问题在哪一层）

「实体没出现 / 不跟随 / 凭空消失」类问题，先分层证明再动手，别在前端合并逻辑里盲找：

```js
// 在页面里直接 import 插件 entry.js，串行调 handle_action 链（宿主层独立跑，不经前端合并）
const m = await import('/@fs/{{entry.js 绝对路径}}');
let r = await m.handle_action('init', {}, null, null); let s = r.state;
r = await m.handle_action('start', { levelName: '{{起始关卡}}' }, s, null); s = r.state;
r = await m.handle_action('{{动作名}}', { {{动作参数}} }, s, null); s = r.state;
return (s.entities || []).filter(e => e.side === '{{目标side}}').length;
```

判读：
- 宿主链跑完 **目标数 > 0** → 宿主层正常，问题在**前端合并（onHostState）/ 渲染 / 状态读取**
- **目标数 = 0** → 宿主 action 本身没实现，或被 phase 闸门挡（看返回值 `msg=select_phase`）

⚠ 链必须**串行且每步带上一步的 state**（`handle_action(action, params, s, ctx)` 第三参是当前 state）；
漏传 state 会走 `init` 兜底 → `phase=select` → 所有玩法 action 被闸门挡。

本法在本轮直接定位「载具召唤后前端看不到」：宿主链返回 `veh=1`（宿主正常）而前端 `frameVeh=0`
→ 一秒锁定是前端合并把宿主推回的 veh_ 丢了。

## Output

1. `.cache/<project>/` 下的 PNG 截图（canvas 导出）——**导出后必须用 Read 工具看图自查**，
   确认画面内容与断言一致再交付；不要只报路径就收工
2. 像素统计 / 探针数据的 JSON 读数
3. 验证结论（含判据证据：probe / 像素数 / 日志行）
4. **无法在 hidden 下自证的项要显式说明边界**（如宿主 tick 驱动的跟随逻辑），不要含糊带过

## Reference Templates

- [templates/debug-handles-template.ts](templates/debug-handles-template.ts)：页面调试句柄注入代码
- [templates/export-canvas-template.py](templates/export-canvas-template.py)：canvas → PNG 导出脚本
- [templates/verify-flow-template.md](templates/verify-flow-template.md)：实机验证一条龙命令序列

## Examples

- [examples.md](examples.md)：两个完整案例——
  ① 末日车队「往后走两段路头，截两张返回门感应圈」（hidden 下真实行走 + canvas 导出截图）
  ② 「驾驶载具穿 3 个路口，载具不丢」（多权威链缺口的定位与修法 + 验证边界）

## Notes

- 页面内调试句柄是**基础设施**（同 `window.__switchLevel` 风格），随代码提交，不算临时污染。
- 改完代码重启一次 + reload 自己页面即可验证；**验证期间不要再重启**（每次重启都掐断页面 HMR/WS，把页面搞成新旧代码混杂：同一页面多个坐标读数互相矛盾）。用户页面由用户自行重新打开。
- `__FS_DEBUG__` 等调试对象读到的实体引用可能与渲染层不同源——**改坐标验证渲染一律走 `__stepTick`（真实逻辑）**，不要直接改实体坐标再 forceRender。
- portal/触发器判定多为 **x 阈值**（如 `x ≥ half-2`）而非圆圈距离；触发后有 latch（`x < half-6` 才解除）防反复切图。
- 本技能依赖 browser-skill（bsk CLI）与目标页面的源码修改权；纯外部站点无法注入句柄时，Step 3/4/5 不可用，只能 Step 1 的常规观察。
- **别用「注入实体」代替真实路径验证**：页面 state 会被宿主整份替换（`state.value = incoming`），手动注入的实体下一拍就没；注入还可能污染会话把游戏搞崩（实测把玩家实体冲没、回到选人页）。要走真实入口（召唤/上车/对话），注入只用于探路。
- **验证前先确认「在正确的会话阶段」**：reload 后回到选人页，`phase!=='playing'` 时所有玩法读数都是无效的（曾经对着 select 阶段的空实体表排查了半天）。
- console 参数名是 `--max-text-chars`；日志被每帧 postMessage 刷屏时，用 `--limit` 放大 + `grep -a` 特征串定位。
- **实体权威分三类，改合并逻辑前先归类**（归错类 = 实体凭空消失）：
  ① 客户端权威（前端 push，宿主表里没有）→ 进保护集回补：`mapnpc_` / `localmob_` / `zone_`；
  ② 宿主权威（宿主新建/结算）→ **绝不能**进"客户端覆盖"集合，否则宿主那份被剔除而客户端没得补 → 消失：`veh_`（宿主 summon 创建）；
  ③ 混合（客户端改 side/脚本态、宿主算 hp/位置）→ 剔除宿主副本后按字段分治回补：练习假人 / `npc_` 队友。
  本轮把 `veh_` 误归 ① 导致「召唤成功但前端 0 辆车」，改正后正常。
- **bsk context 会过期**：连续 evaluate 后突然 `permission_denied: requires a valid control context` → 重新 `bsk cooperate sync` 一次即可继续，不是会话断了。
- **「开始游戏」点击可能静默失效**（reload 后）：返回 `clicked` 不代表进了游戏，必须回读 `phase==='playing' && entities.length>0` 再继续，否则后面所有玩法读数都是选人阶段的空表。
