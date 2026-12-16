---
name: browser-skill-canvas
description: 用 browser-skill（bsk CLI）驱动浏览器里的 canvas 游戏/应用做实机验证：注入调试句柄、hidden 标签页冻结应对、模拟按键真实行走、手动渲染一帧、像素级取证、canvas 导出 PNG 截图、角色阵亡检测与复活、遮挡弹框检测与关闭。当需要在 hidden 标签页验证 canvas 画面、对游戏内 UI/指示器截图留证、驱动角色真实行走测试、canvas 截图全黑需要取证，或测试中角色死亡、弹窗关不掉、按钮点不动需要排查时使用。
---

# browser-skill-canvas

## Purpose

`bsk` 的 Agent Window 是**后台标签页**（`document.hidden=true`），canvas 游戏的 rAF 渲染循环和 timer 全部冻结——直接 `screenshot` 得到的是全黑图，`evaluate` 改坐标也看不到画面变化。本技能提供一套「调试句柄注入 + 手动渲染/步进 + 像素取证 + dataURL 导出」的完整工作流，让 hidden 标签页也能做**可自证的实机验证**。

两种页面形态都要覆盖：
- **同源 dev 形态**：dev-host 外层桩 + 内嵌 iframe 同源 → `contentWindow` 可直接读；
- **跨源安装态**（真实宿主 5175 + 后端 60002 的 iframe）：**跨源** → `contentWindow.__x` 抛 SecurityError、iframe 的 console 抓不到 → 走 **Step 8 跨源 iframe** 的三条替代通路。

贯穿全篇的一条原则：**先分层再下结论**——「前端 state」与「宿主 state」是两个世界，读数必须双读（**Step 7.1 双读取证**），只读一边就会把「宿主已删、前端残留」误判成「宿主没删」。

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
- ★ **session 也会空闲自杀**（5min，报 `session not registered or already stopped`）：重开 `bsk open` 即可，**旧 tab_id 全部失效**，后续命令一律带新的 `--session/--tab-id`。
- ★ **untargeted 动作（open/press/click 无目标）要 `--observation`**：值取 `bsk sync --json` 的**顶层 `observation_id`**（不是 `ctx=c4` 那个 context id）。拿法：
  ```bash
  bsk sync --json | python -c "import sys,json;raw=sys.stdin.read();print(json.loads(raw[raw.find('{'):])['observation_id'])"
  ```
  `bsk evaluate --unverified` 不需要 observation（推荐默认用它）。
- ★ **点击报 `the selected target is not currently actionable`** = 目标被遮挡/不可点（常见：toast 盖住按钮、面板被重渲染）→ **不要重复点**，先 `bsk sync` 看目标是否还在，再点；反复重放会触发「禁止盲目重放」策略。遮挡物的定位与关闭见 **Step 9.2**。
- ★ `bsk open` 会**导航走当前 tab**（复用同一 session 的活动页）——用它去开第二个地址前，先想清楚要不要把正在用的页面换掉。
- ★ dev-host 端口被占时 vite **自动顺延**（3000 → 3001）：以启动日志里的 `Local:` 行为准，别默认 3000。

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

### 7.1 双读取证（前端 state vs 宿主 state）

已安装/已运行的应用里，**同一个实体在两个世界各有一份**：

| 世界 | 读法（同源 dev） | 读法（跨源安装态） |
| --- | --- | --- |
| 前端（渲染与合并层） | `w.__FS_DEBUG__.state` / `setupState.state` | 独立 tab 打开 iframe src 后读（见 Step 8） |
| 宿主（后端权威） | 页面内 `import('/@fs/.../entry.js')` 跑 action 链 | 外层 `window.__devHostState()`（桩自曝） |

**双读是判「谁没删干净」的唯一硬证据**。实战样例（载具收回无效）：

```
点「收回」→ 前端确实发出 convoy_vehicle_desummon
1200ms 后：宿主 entities=0（删成功 ✅）  但  前端 veh_=1（残留 ❌）
→ 结论：不是宿主没处理，是**前端把它回补回来了**（保护集/账本语义问题）
```
只读一边会得出相反结论：只读宿主 → 「宿主删了，bug 在前端」；只读前端 → 「车还在，宿主没删」。

### 7.2 动作发出探针（证明「前端真的发了」）

怀疑「动作没发出去」时，hook 住 iframe→宿主的通道，直接看发了什么：

```js
// 在 iframe realm 内执行；抓 iframe→宿主的 postMessage
const orig = w.parent.postMessage.bind(w.parent);
const seen = [];
w.parent.postMessage = (msg, ...a) => {
  try { if (msg && msg.type === 'tf_plugin_tick') seen.push(String(msg.action || '?')); } catch {}
  return orig(msg, ...a);
};
// …点按钮… await sleep(1500); w.parent.postMessage = orig;
return seen;   // 例如 ["convoy_vehicle_desummon"]
```
（**channel 名按实际协议改**：dev-host 桩用 `tf_plugin_tick`；真实宿主可能是别的 action 字段。）

### Step 8 — 跨源 iframe / 安装态（宿主页面 ≠ 插件页面）

安装态下，宿主页面（如 5175）与插件 iframe（如 60002 的 `/plugin/getAsset?...`）**不同源**：

```
iframe.contentWindow.__FS_DEBUG__  → SecurityError: Blocked a frame with origin A from accessing a cross-origin frame B
```

三条替代通路（按用途选）：

| 目的 | 做法 | 边界 |
| --- | --- | --- |
| **点 iframe 里的按钮 / 读 iframe 里的文字** | 宿主页面的 VOM **包含跨源 iframe 的 DOM** → 直接 `bsk sync` 看元素、`bsk click @eN` 点它 | 只到 DOM 层；读不到 iframe 里的 JS 变量 |
| **读 iframe 里的 JS 状态 / 调 iframe 里的调试句柄** | **独立 tab 打开 iframe 自己的 src**（URL 自带 token/story/sessionId）→ 顶层 realm 就是插件 realm | 无宿主 parent → bridge/tick 断，**只能做静态/资源层验证**（fetch 资源、读渲染态） |
| **读宿主权威 state** | 外层 `window.__devHostState()`（dev-host 桩自曝；真实宿主换成对应接口） | 只有宿主侧一份 |

配套事实：
- **`bsk console` 抓不到跨源 iframe 的 console**（OOPIF 独立 target）：iframe 里的日志全丢，network 级条目（如 400）例外 → 想看 iframe 日志就改用「独立 tab + 页面内自采集」或让代码把关键日志写进 `window.__xxxProbe`。
- 宿主 VOM 里能读到 iframe 内文本（如「路段1 · 剩124m」），因此**面板读数可直接从 VOM 取**，不必进 iframe。
- 跨源时 `iframe.contentDocument` 同样被拦；**不要**反复重试同一条跨源读法，直接换通路。

### Step 9 — 判定「修复到底生效没有」的取样纪律

1. **先确认 phase**：`phase==='playing'` 且角色存活才可取样。
   - `phase==='select'`：选人页空表，读数无效；
   - **`phase==='over'`（角色阵亡）：宿主不再推进实体表、主画布被 `v-if` 卸载 → 采样值恒定不变**。
     实测教训：角色被野怪打死后的「实体数 8 秒恒为 1」曾让我误判「回补还在，修复无效」——那是在读**死亡态的空表**。
     判据：`__FS_DEBUG__.state.phase` + 玩家实体 `alive !== false`；完整体检与复活流程见 **Step 9.1**。
     ⚠ `phase==='over'` 也可能是**通关结算**而不是死亡 → 靠 `hp<=0` / `alive===false` 区分。
2. **再确认版本**：页面是否加载了新代码（探针存在 / 行为分叉点，见 Step 6）。
3. **取样要跨拍**：同一断言采 3~5 拍（≥3s 间隔），看是「稳定不变」还是「在变」——稳定不变才可下结论。
4. **区分「没执行」与「没生效」**：动作发出探针（7.2）证明前端发了；宿主/前端双读（7.1）证明两端各是什么状态。

取样前先过两道体检：**角色是不是已经死了**（9.1）、**是不是有弹框盖住了界面**（9.2）。

### 9.1 角色死亡检测与复活（第一道体检）

hidden 下用 `__stepTick` 连续推进时，野怪 AI 跑在同一套 tick 里——**推进足够多的 tick 后角色会被打死**。而死亡态下宿主不再推进实体表、主画布被 `v-if` 卸载，**读数是冻结的**，此时任何「实体还在/不在」的结论都是假象。

**① 检测（结构化读数，别只看一个字段）**

```js
(() => {
  const w = document.querySelector('iframe').contentWindow;
  const s = w.__FS_DEBUG__.state;
  const me = (s.entities || []).find(e => e.side === 'player');   // side 按实际取值
  const txt = (w.document.body.innerText || '');
  const words = ['阵亡', '死亡', '已死', '你死了', '击杀', '失败', '复活', '重试', '重新开始'];
  return {
    phase: s.phase,                                     // select / playing / over
    alive: me ? me.alive !== false : null,              // 玩家是否存活
    hp: me ? (me.hp != null ? me.hp : me.health) : null,// 血量字段按实际（hp/health）
    canvasMounted: !!w.document.querySelector('canvas.stage'),   // over 时主画布被卸载
    deathUi: words.filter(k => txt.includes(k)),        // 死亡/结算 UI 文案
  };
})()
```

**判读表**

| phase | alive | hp | canvas | 结论 | 动作 |
| --- | --- | --- | --- | --- | --- |
| `select` | — | — | 有/无 | 还在选人页 | 读数无效，先点「开始游戏」 |
| `playing` | true | >0 | 有 | 正常 | 可取样 |
| `playing` | false | ≤0 | 有 | **刚死、尚未切态**（过渡帧） | 等 1~2 拍重读再判 |
| `over` | false | ≤0 | 无 | **阵亡态**：读数冻结 | 按下面恢复 |
| `over` | true | >0 | 无 | **通关/结算态，不是死亡** | 别按死亡处理，看结算面板或换关卡 |

★ `phase==='over'` **不等于**死亡：通关结算同样是 `over`。判别靠 `hp<=0` / `alive===false`，不要只看 phase。

**② 死亡后怎么恢复（按优先级）**

| # | 手段 | 做法 | 代价 |
| --- | --- | --- | --- |
| 1 | **真实复活/重试按钮**（首选，走真逻辑） | 扫 DOM 找「复活/重试/重新开始」并点击（按钮点击手法见 9.2） | 无 |
| 2 | **宿主恢复 action** | 页面内 `import('/@fs/{{entry.js 绝对路径}}')` 后 `handle_action('{{复活action名}}', {}, s, ctx)`（如 `sys_rest`），第三参传当前 state | 无 |
| 3 | **回满血继续当前测试**（保上下文） | 写 `setupState.state` 里玩家的 `hp`（**必须**用 `setupState.state`，`__FS_DEBUG__.state` 赋值不生效）→ `__stepTick(2)` 推进让游戏自己结算 | 绕过复活流程，hp/事件标志可能不一致 |
| 4 | **换安全关卡重开**（保正确性，丢上下文） | `__switchLevel('{{安全关卡}}')` → 重新点「开始游戏」 | 已走过的路径要重走 |

恢复后**必须** `sleep 3~5` 再读数（宿主重建的过渡帧会缩水实体表），并**重跑 ①** 确认 `phase==='playing'`。

**③ 预防（在测试侧）**
- 推进 tick **分段**（`__stepTick(10)` 一段），每段读一次 hp，别一口气 `__stepTick(200)`；
- 需要长时间推进时先确认野怪不会近身（必要时清场/挪远），再推进；
- 断言脚本第一步永远是 ① 的死亡体检，而不是直接读目标实体。

### 9.2 遮挡弹框检测与关闭（第二道体检）

「点不动」「弹窗关不掉」有两类根因：**① 真的有弹框盖住了界面**；**② 弹框关了但代码又把它弹回来**。先测「有没有」，再测「关不掉的原因」。

**① 检测：扫 iframe DOM 找覆盖视口的可见元素**

```js
(() => {
  const w = document.querySelector('iframe').contentWindow;
  const d = w.document;
  const vw = w.innerWidth, vh = w.innerHeight;
  const out = [];
  for (const el of d.querySelectorAll('body *')) {
    const cs = w.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue;
    if (cs.pointerEvents === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) continue;
    const iw = Math.min(r.right, vw) - Math.max(r.left, 0);
    const ih = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    if (iw <= 0 || ih <= 0) continue;
    const ratio = iw * ih / (vw * vh);
    if (ratio < 0.25) continue;              // 覆盖视口 25% 以上才算「挡住」
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 80),
      ratio: Math.round(ratio * 100),
      z: cs.zIndex,
      text: (el.innerText || '').trim().slice(0, 120),
      closers: [...el.querySelectorAll('button,[class*=close],[class*=x],[aria-label*=close]')].length,
    });
  }
  return out.sort((a, b) => b.ratio - a.ratio).slice(0, 8);
})()
```

判读：
- `ratio` 大且 `text` 有内容 → **确有弹框**（游戏内 modal / 剧情弹窗 / 结算面板）；
- `ratio` 大但 `text` 空 → 多半是**遮罩层**（mask/overlay），靠它的兄弟节点定位真正的弹框；
- 扫不到但点击报 `not currently actionable` → 遮挡在**宿主页面或浏览器层**（翻译气泡 / 扩展 / dev-host toast）→ 把脚本里的 iframe 取法去掉，直接在宿主页跑同一段。

**客观判据：目标点被谁挡住**

```js
(() => {
  const w = document.querySelector('iframe').contentWindow;
  const d = w.document;
  const el = d.querySelector('{{目标选择器}}');      // 如 button.start / .btn--story
  if (!el) return 'no target';
  const r = el.getBoundingClientRect();
  const hit = d.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    blocked: !(hit === el || el.contains(hit)),
    hit: hit ? hit.tagName + '.' + String(hit.className).slice(0, 60) : null,
  };
})()
```
`blocked:true` → 确证被遮挡（`elementFromPoint` 返回最上层命中元素）。

**② 关闭方式（按可靠性排序）**

| # | 方式 | 做法 | 适用 |
| --- | --- | --- | --- |
| 1 | **bsk 真实点击** | `bsk sync` 拿元素号 → `bsk click @eN`（真实事件序列，最可靠） | 宿主 VOM 能看到的元素（含跨源 iframe 内的） |
| 2 | **组件事件** | `root.__vueParentComponent.emit('close')`（事件名按组件实际，如 `close` / `update:open`） | Vue 弹框，合成 click 不生效时 |
| 3 | **改状态关闭** | `setupState.state.{{openFlag}} = false`（**必须**用 `setupState.state`） | 已知开关字段时 |
| 4 | **点弹框内的关闭按钮** | iframe realm 内 `btn.click()` | ⚠ 见下方「合成 click 坑」 |

⚠ **hidden 标签页里 JS 合成 `.click()` 常常不触发组件逻辑**：实测弹框关闭按钮的 `el.click()` 无效、改 `emit('close')` 才生效。所以「合成 click 没反应」**≠**「代码有 bug」——**别据此断言关不掉**，先换 ①②③ 再下结论。

**③ 「关不掉」的真正根因（代码层，按命中率排序）**

| 现象 | 根因 | 修法 |
| --- | --- | --- |
| 点了关闭，**下一帧又弹回来** | 宿主**每帧全量回写 state** → 前端 `watch(() => state.xxx)` 每次都拿到新对象 → 条件恒真 | watch 改成**按 key / 内容签名**判定（如 `watch(() => state.ctx?.key)`），别按对象引用 |
| 关掉后**同一份内容**再也开不了 | 判定用的 key 没变 → 被当重复触发忽略 | 关闭时记住签名；或加「重开」入口（HUD 按钮） |
| 弹窗在但**按钮点不到** | 上层还有 toast / 遮罩 / z-index 更高层 | 看 ① 的 `z` 字段，关掉上层那个 |
| 弹窗能关但**宿主侧同步关不掉** | 关闭只改了本地 state，宿主 state 未同步 | 宿主侧也要清对应字段；跨源时两侧各改各的 |

★ **全量回写 → watch 反复触发**是本类问题的头号根因（2026-12-16 实战：剧情弹窗点关闭后立刻弹回，实为宿主每帧回写 state 导致 watch 每次都命中；改为按 `key` 判定后正常）。

## Output

## Reference Templates

- [templates/debug-handles-template.ts](templates/debug-handles-template.ts)：页面调试句柄注入代码
- [templates/export-canvas-template.py](templates/export-canvas-template.py)：canvas → PNG 导出脚本
- [templates/verify-flow-template.md](templates/verify-flow-template.md)：实机验证一条龙命令序列（含**跨源安装态**与**双读取证**两节）

## Examples

- [examples.md](examples.md)：四个完整案例——
  ① 末日车队「往后走两段路头，截两张返回门感应圈」（hidden 下真实行走 + canvas 导出截图）
  ② 「驾驶载具穿 3 个路口，载具不丢」（多权威链缺口的定位与修法 + 验证边界）
  ③ 「跨源安装态：载具收回无效」（跨源 iframe 取证三通路 + **前端/宿主双读**定位回补 + 阵亡态假象）
  ④ 「副本实机验证：弹窗关不掉 + 立绘被洗掉」（遮挡弹框排查 + state 往返洗字段 + 全量回写致 watch 反复触发）

## Notes

- 页面内调试句柄是**基础设施**（同 `window.__switchLevel` 风格），随代码提交，不算临时污染。
- 改完代码重启一次 + reload 自己页面即可验证；**验证期间不要再重启**（每次重启都掐断页面 HMR/WS，把页面搞成新旧代码混杂：同一页面多个坐标读数互相矛盾）。用户页面由用户自行重新打开。
- `__FS_DEBUG__` 等调试对象读到的实体引用可能与渲染层不同源——**改坐标验证渲染一律走 `__stepTick`（真实逻辑）**，不要直接改实体坐标再 forceRender。
- portal/触发器判定多为 **x 阈值**（如 `x ≥ half-2`）而非圆圈距离；触发后有 latch（`x < half-6` 才解除）防反复切图。
- 本技能依赖 browser-skill（bsk CLI）与目标页面的源码修改权；纯外部站点无法注入句柄时，Step 3/4/5 不可用，只能 Step 1 的常规观察。
- **别用「注入实体」代替真实路径验证**：页面 state 会被宿主整份替换（`state.value = incoming`），手动注入的实体下一拍就没；注入还可能污染会话把游戏搞崩（实测把玩家实体冲没、回到选人页）。要走真实入口（召唤/上车/对话），注入只用于探路。
- **验证前先确认「在正确的会话阶段」**：reload 后回到选人页，`phase!=='playing'` 时所有玩法读数都是无效的（曾经对着 select 阶段的空实体表排查了半天）。
- console 参数名是 `--max-text-chars`；日志被每帧 postMessage 刷屏时，用 `--limit` 放大 + `grep -a` 特征串定位。
- ★ **阵亡态（`phase==='over'`）的读数是冻结的**（宿主不再推进实体表 + 主画布 `v-if` 卸载）——任何「实体还在/不在」的结论都要先确认 phase 与玩家 alive（见 Step 9）；死亡检测与复活流程见 **Step 9.1**。
- ★ **「点不动 / 关不掉」先分清是「被遮挡」还是「被弹回」**：前者查覆盖视口的元素 + `elementFromPoint`（Step 9.2 ①），后者查宿主是否每帧全量回写 state 导致 watch 反复触发（Step 9.2 ③）。合成 `el.click()` 没反应 **≠** 代码 bug。
- ★ **后台 tab 截图全黑 ≠ 渲染坏**：`bsk tab select <tab_id>` 把标签页置前台后再 `bsk screenshot` 即正常（后台时合成器不给帧）。
- ★ **`bsk console` 抓不到跨源 iframe 的日志**（OOPIF）——关键日志请让页面写进 `window.__xxxProbe` 数组，再用 evaluate 取（见 Step 8）。
- ★ **`bsk open` 会导航走当前 tab**（复用同一 session）——用它开第二个地址前先确认不会顶掉正在用的页面。
- ★ **实体权威分三类，改合并逻辑前先归类**（归错类 = 实体凭空消失）：
  ① 客户端权威（前端 push，宿主表里没有）→ 进保护集回补：`mapnpc_` / `localmob_` / `zone_`；
  ② 宿主权威（宿主新建/结算）→ **绝不能**进"客户端覆盖"集合，否则宿主那份被剔除而客户端没得补 → 消失：`veh_`（宿主 summon 创建）；
  ③ 混合（客户端改 side/脚本态、宿主算 hp/位置）→ 剔除宿主副本后按字段分治回补：练习假人 / `npc_` 队友。
  本轮把 `veh_` 误归 ① 导致「召唤成功但前端 0 辆车」，改正后正常。
  ⚠ **归类会随架构演进作废**：保护集/账本的语义是「宿主没有 = 从客户端补回」，
  所以**宿主删除实体后，前端仍会把它补回来**（自持续回环，实体永远删不掉）。
  实体从「前端权威」改成「宿主权威」后，必须同步把「宿主已删除」当成合法状态（移出保护集 + 注销账本），
  否则用户点「收回」永远收不掉。判定方法见 Step 7.1 双读。
- **bsk context 会过期**：连续 evaluate 后突然 `permission_denied: requires a valid control context` → 重新 `bsk cooperate sync` 一次即可继续，不是会话断了。
- **「开始游戏」点击可能静默失效**（reload 后）：返回 `clicked` 不代表进了游戏，必须回读 `phase==='playing' && entities.length>0` 再继续，否则后面所有玩法读数都是选人阶段的空表。
