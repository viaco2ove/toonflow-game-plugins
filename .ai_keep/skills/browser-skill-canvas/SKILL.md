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
| `window.__stepTick = (n) => { for(i<n) localTick() }` | hidden 下手动推进 n 个真实 tick（输入→移动→触发器→切图全走真逻辑） |
| `window.__portalProbe`（渲染循环内写） | 渲染探针：常显层数量/屏幕坐标，验证渲染层在跑 |

**铁律**：改完页面源码 → 按项目流程重启 dev 服务 → `location.reload()`。注入代码不重启永远不生效；反过来，页面混杂新旧代码时（HMR 断连）会出现同一页面多个坐标读数互相矛盾的「分裂状态」——判据见 Step 6。

### Step 3 — hidden 冻结的判断与对策

```js
// 判 tick 是否在动：两次读 state.tick，delta=0 即冻结
w.__tProbe = w.__FS_DEBUG__.state.tick;   // …sleep 5s… w.__FS_DEBUG__.state.tick - w.__tProbe
```

- rAF 循环 hidden 直接 return → 渲染/tick 全停是**正常现象**，不是 bug。
- 一切「画面/位置」验证都改成：`__stepTick(n)` 推进 + `__forceRender()` 渲染 + getImageData/toDataURL 取证。
- 按键：向 iframe 的 window 派发 `KeyboardEvent('keydown',{key:'a',code:'KeyA'})`（keydown 一次=持续按住，keyup 才释放），配合 `__stepTick` 就是「真实行走」——移动、碰撞、触发器、切图全走真代码。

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

## Output

1. `.cache/<project>/` 下的 PNG 截图（canvas 导出）
2. 像素统计 / 探针数据的 JSON 读数
3. 验证结论（含判据证据：probe / 像素数 / 日志行）

## Reference Templates

- [templates/debug-handles-template.ts](templates/debug-handles-template.ts)：页面调试句柄注入代码
- [templates/export-canvas-template.py](templates/export-canvas-template.py)：canvas → PNG 导出脚本
- [templates/verify-flow-template.md](templates/verify-flow-template.md)：实机验证一条龙命令序列

## Examples

- [examples.md](examples.md)：末日车队「往后走两段路头，截两张返回门感应圈」完整案例。

## Notes

- 页面内调试句柄是**基础设施**（同 `window.__switchLevel` 风格），随代码提交，不算临时污染。
- 验证期间**不要反复重启 dev 服务**——每次重启都会掐断页面 HMR/WS，把用户页面搞成新旧混杂状态（同一页面多个坐标读数互相矛盾）。
- 改完代码重启后，**自己页面 reload 即可验证**；用户页面由用户自行重新打开。
- `__FS_DEBUG__` 等调试对象读到的实体引用可能与渲染层不同源——**改坐标验证渲染一律走 `__stepTick`（真实逻辑）**，不要直接改实体坐标再 forceRender。
- portal/触发器判定多为 **x 阈值**（如 `x ≥ half-2`）而非圆圈距离；触发后有 latch（`x < half-6` 才解除）防反复切图。
- 本技能依赖 browser-skill（bsk CLI）与目标页面的源码修改权；纯外部站点无法注入句柄时，Step 3/4/5 不可用，只能 Step 1 的常规观察。
