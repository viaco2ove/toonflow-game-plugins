# 示例

## 案例一：末日车队「往后走两段路头，截两张返回门感应圈」（2026-12-10）

### 任务

用户要求：在 dev-host（localhost:3000）的 canvas 游戏里，**自己**往后走（穿「← 返回上一段路」门进入上一路段），再走到路头，截图两张「← 返回上一段路」路口感应圈。

### Input

- 页面：`http://localhost:3000`（iframe 内为游戏，canvas 选择器 `canvas.stage`）
- 既有调试句柄：`__switchLevel` / `__FS_DEBUG__`；本次新增 `__forceRender` / `__stepTick` / `__portalProbe`
- 游戏机制：横向卷轴路段（convoySegN），左端返回门 x≈-67（seg1）/ 动态补门（seg0），出口判定是 **x 阈值** `x ≤ -(half-2)`，触发后有 latch（`x < half-6` 解除）

### Process（实际执行）

1. **环境**：bsk daemon 曾空闲自杀 → `bsk daemon start --foreground` 后台拉起；`session start` 拿 SID/TAB；navigate + cooperate sync。
2. **注入句柄**：App.vue onMounted 加 `__forceRender` / `__stepTick`，渲染层加 `__portalProbe` → **重启 dev-host**（kill 端口 3000 的 node → `npm run debug -- --story=… --conn`）→ `location.reload()` → 点「开始游戏」。
3. **hidden 冻结确认**：两次读 `state.tick` delta=0 → 全部验证改走 `__stepTick`。
4. **真实行走**：dispatch keydown `a`（按住）→ 循环 `__stepTick(100)`，每轮读 `{lv, px, py, remain}`：
   - seg1 -63.5 → -68（穿返回门）→ 切 seg0（落点被 settleSpawn 挪到段中，属落点净空策略）
   - 中途卡在 -9.6 数轮不动 → 读 walkGrid 发现 row10/col45 阻挡树 → 修「横移被挡自动 ±y 滑动绕行」→ 绕行通过
   - 走到路头 -55.0（`remain` 58→29→1 按方向递减 ✓）
5. **渲染取证**：`__forceRender()` → 读 `__portalProbe`（n=4，px 含屏幕内左门 106 与屏幕外右门 2266）→ getImageData 统计 redPx（151→1416 对比增强前后）。
6. **导出截图**：`export-canvas-template.py` 把 `toDataURL` 解码存 `.cache/bsk-shots/*.png` → Read 查看 → 交付两张「← 返回上一段路」感应圈截图。

### Output

- `.cache/bsk-shots/back1-seg1-roadhead.png`：seg0 路头，左侧黑底牌「← 返回上一段路」+ 红箭头红圈（动态补的门）+ 右边缘「← 返回上一段路 98m」指示器
- `.cache/bsk-shots/backportal-shot1-seg1-head.png`：seg0 途中，左右两个「← 返回上一段路」同框（69m / 40m）
- 行走日志：`lv / px / remain` 逐轮记录；probe 读数；console 特征行「[convoy] 路头返回门就绪」

### 关键设计点 / 踩坑

1. **同 URL navigate 不 reload**：`bsk navigate` 到相同地址页面不动（timeOrigin 不变）→ 必须 evaluate `location.reload()`。曾因此对着旧代码页面验证了一整轮。
2. **改源码必须重启服务**：ensureBackPortal 首版写完后没重启 dev-host，probe 始终 n=3，排查半小时才发现页面跑旧代码。
3. **调试句柄作用域**：ensureBackPortal 初版写在 App.vue 却引用 convoySegment.ts 私有的 `built` Map → `ReferenceError: built is not defined`（console 被 tick 噪音淹没，grep 大窗口才捞到）→ 移入数据所在模块并 export。
4. **改坐标 ≠ 真实状态**：直接改 `__FS_DEBUG__` 实体坐标再 forceRender，渲染层读的是另一份 state——验证移动/触发一律走 `__stepTick`。
5. **console 噪音**：iframe postMessage 日志每帧刷屏，`bsk console | grep -a 特征串` + 大 limit 才能捞到目标行；`--max-text-chars` 才是正确参数名。
6. **session 5min 空闲自杀**：每步一条命令会中途断会话 → 全流程合并进单条 bash（sync→click→sleep→read）。

## 案例二：驾驶载具穿 3 个路口（载具不丢）——2026-12-12

### 任务

用户要求驾驶载具穿过 3 个路口，且「载具依然存在，不要让载具丢失了」。

### Input

- 页面：`http://localhost:3000`（iframe 内为游戏，canvas 选择器 `canvas.stage`）
- 既有调试句柄：`__switchLevel` / `__FS_DEBUG__`；本次新增 `__forceRender` / `__stepTick` / `__portalProbe`
- 游戏机制：横向卷轴路段（convoySegN），载具实体 `veh_*`，驾驶态车体吸附玩家位姿

### Process（实际执行）

**根因（三处权威链缺口）**：载具实体 `veh_*` 由前端 convoyMock 创建，但**跟随玩家位姿由宿主 entry.ts 做**（`veh.x = player.x`，按 id 在**宿主 entities 表**里找车）。于是：
1. 宿主整份替换 entities 时把 veh_ 冲掉（前端保护集没有 veh_）→ 载具消失；
2. 前端上报载荷只含敌怪（localEnemiesPayload 过滤 side==="enemy" 等）→ 宿主表里没有 veh_ → 跟随逻辑找不到车 → **车停在原地不跟玩家走**（实测 gap 达 104m）；
3. 切段补召逻辑「实体还在就 return」→ 坐标仍是上一段米制，看着像丢了。

**修法**：① onHostState 保护集加 `e.id.startsWith("veh_")`（switchingLevel 期间也保留）；② localEnemiesPayload 的 list 加 veh_；③ entry.ts applyLocalEnemies 重建循环加 `side === "vehicle"` 分支（side="vehicle"、不进敌怪 AI、同 id 幂等更新）；④ 切段 tryResummon：实体在但离玩家 >8m → 先 desummon 再按新落点 summon。

### Output

- 修复点：veh_ 权威归属（宿主权威，不进客户端覆盖集）+ 前端本地跟随 + 上报载荷 + 宿主实体表接管 + 切段归位
- 实机断言：召唤 → 车上场 ✓；上车 `ride={mode:"drive"}` ✓；**驾驶时车贴身跟随 gap 恒 0.7m** ✓；
  连穿 4 个路口（seg1→seg2→seg3#1→seg4）每段车都在且始终贴玩家 ✓；宿主 `vehicleRide` 落库 ✓
- 过渡帧教训：召唤后立刻读到 `ents=4 / NO-VEH` 是**假阴性**，等 4s 重读才见 `veh` —— 断言前必须重读

### 关键设计点 / 踩坑

**验证边界（重要）**：hidden 标签页下**宿主 tick 的载具跟随无法自证**——跟随依赖客户端上报的玩家位姿，hidden 下上报停。可断言的间接三项：切段后 veh_ 实体仍在 ✓、坐标已归位到新落点旁 ✓、宿主 state.vehicleRide 已落库（mode=drive）✓。

**定位方法（Step 7 层级隔离）**：用 `import('/@fs/.../entry.js')` 在页面里直接串行调
`handle_action('init'→'start'→'convoy_vehicle_summon')`，宿主链返回 `veh=1`（宿主正常），
而前端 `frameVeh=0` → 一秒锁定是**前端合并**丢了宿主推回的 veh_，不用再猜宿主/网络/渲染。

**根因第二版（本轮新增）**：`veh_` 被误归为「客户端权威」放进 `incomingClientIds`（客户端覆盖集）
→ 宿主推回的 veh_ 被剔除，而客户端 `prevEntities` 里从来没有这辆车（宿主新建的）→ 保护集没得回补
→ 车消失。**宿主创建的实体绝不能进客户端覆盖集**。改正后宿主那份原样保留，保护集只回补宿主没有的（防双车）。

**跟随修复**：宿主 `veh.x = player.x` 依赖前端每 tick 上报位姿，上报滞后/断流时车留原地
（用户原话「驾驶空气」）。前端 `localTick` 补本地跟随（口径同宿主 `y+0.7`，幂等同值）。

**最大陷阱（耗时最久）**：`__FS_DEBUG__.state` 与 `setupState.state` 是**同一份数据的两个引用**——后者是 Vue 深层响应式代理（`entities` 数组 `===` 为 true，但 `state` 对象本身 `!==`）。往 `__FS_DEBUG__.state.entities` 赋值**不生效**，必须用 `setupState.state.entities`；且 App 的 state 会被宿主整份替换（`state.value = incoming`），手动注入的实体会被回推覆盖 → 验证要改真实数据源（真实召唤/上车路径），别注入。

## 案例三：跨源安装态定位「载具收回无效」（2026-12-13）

### 任务

用户报（真实宿主 5175，非 dev-host）：召唤载具（飞剑）→ 下车后车「飘走」→ 点「收回」toast 说收回了，**车还站在原地** → 再点「召唤」toast 说召唤了，**车没回来**。原话：「没有被召回」「完全没有任何效果」。

### Input

- 页面：`http://localhost:5175`（宿主 web，vite dev），插件 iframe 在 **60002**（`/plugin/getAsset?...`）→ **跨源**
- 故事：通天传授-收徒系统（**未装地图集**，`地图集 未安装 将使用兜底默认地图`）
- 同时跑了 dev-host（`npm run debug -- --story … --conn`，端口 3001）做对照

### Process（实际执行）

**第一轮（5175 跨源）——三条通路都被同源假设卡住**
- `iframe.contentWindow.__FS_DEBUG__` → `SecurityError: Blocked a frame with origin "http://localhost:5175" from accessing a cross-origin frame`；
- `bsk console` 翻完 111 条，**iframe 里的日志一条都没有**（OOPIF 独立 target，network 级条目例外）；
- 宿主 VOM 却能读到 iframe 内文本（「路段1 · 剩124m」）→ 知道 DOM 层可读、JS 层不可读。

**转 dev-host（3001，同源）复现**——这才是能取证的地方：
1. 面板打不开：选人页的「开始游戏」点击被 toast 遮挡 → 改用 `evaluate` 在 iframe realm 内直接 `btn.click()`；
2. 召唤成功 → `__FS_DEBUG__.state.entities` 里 veh_ = 1，落点离玩家 1.9m（正确）；
3. 点「收回」→ hook `w.parent.postMessage` 抓到动作确实发出：`["convoy_vehicle_desummon"]`；
4. **双读取证**（本案例的关键动作）：
   ```
   宿主 __devHostState().entities 长度 = 0     ← 宿主删成功 ✅
   前端 __FS_DEBUG__.state 里 veh_ 数量 = 1   ← 前端残留 ❌
   ```
   → 一秒锁定：**不是宿主没处理，是前端把它回补回来了**。
5. 顺着回补链查出两条通路：① `localNpcs` 保护集以 `prevEntities`（上一拍 state）为源无条件回补 `veh_` → **自持续回环**（收回后下一拍 prev 里还有 → 回补 → 再下一拍又有）；② 客户端权威账本 `clientEntityBook` 登记过这辆车、收回时未注销。

**踩坑：一次「假修复无效」的采样**
中途采到「点收回后 8 秒 veh 恒为 1」，差点判定修复无效。**实为测试角色被野怪打死**（`phase=over`）：宿主不再推进实体表、前端主画布被 `v-if` 卸载 → 采样的是**死亡态的空表**，恒定不变。
→ 纪律：取样前先确认 `phase==='playing'` 且玩家 alive；跨拍取 3~5 次看是「稳定不变」还是「在变」（死亡检测与复活流程见 SKILL.md Step 9.1）。

### Output

- 根因两条（前端）：保护集自持续回环 + 账本未注销；另两条（宿主侧）：vehicle 实体 vx/vy 污染仍参与积分（飘走）、summon 幂等分支无声 break（假成功）。
- 修法：veh_ 移出常规拍保护集（切图分支仍留）+ 四处注销账本 + 召唤 2.5s 自检加「已收回则不登记」守卫 + 宿主侧清零 vehicle 速度 + 幂等改为「吸附回召唤点」。
- 实机复测（dev-host 3001）：`召唤=1 → 收回=0（车真的消失）→ 再召唤=1（距玩家 1.94m）`；单测 16 断言全绿。

### 关键设计点 / 踩坑

1. **跨源时先换通路，别重试**：DOM 层走宿主 VOM，JS 层走「独立 tab 打开 iframe src」。
2. **`bsk console` 对 OOPIF 无效** → 关键日志改让页面写进 `window.__xxxProbe` 数组再用 evaluate 取（本次即用 `__convoyProbe` 环形数组）。
3. **双读是硬证据**：只读宿主会以为「宿主没删」，只读前端会以为「宿主没删干净」——两边都读才有一秒定位的效果。
4. **保护集/账本的语义是「宿主没有 = 从客户端补回」**：实体权威从「前端权威」改成「宿主权威」后，必须同步处理「宿主已删除」这个合法状态，否则用户永远收不掉实体。
5. **阵亡态读数冻结**：见上「假修复无效」；完整死亡体检与复活流程见 SKILL.md Step 9.1。

## 案例四：副本实机验证中的「弹窗关不掉」与「全走兜底形象」（2026-12-16）

### 任务
在诡异副本实机验证三件事：① 副本实体是否用上 AI 生成的立绘；② 剧情弹窗能否关闭；③ 玩家落点是否正常。

### Input
- 页面：dev-host（localhost:3000）+ bsk 会话（**5min 空闲自杀**，中途重开一次）
- 调试句柄：`__FS_DEBUG__` / `__forceRender` / `__stepTick` / `__switchLevel`
- 副本入口：`await import('/src/convoy/dungeonFlow.ts')` → `enterPresetDungeon('redBride')`

### Process（实际执行）

1. **进副本**：选人页点「开始游戏」→ 回读 `phase==='playing' && entities.length>0`（不确认就会对着空表排查）→ 调 `enterPresetDungeon('redBride')` → `level=convoyDungeonPresetredBride`，10 实体。
2. **立绘取证**：读 `entities[].customSprite.image` + `performance.getEntriesByType('resource')` → 6 张 AI 立绘全部加载；`__forceRender()` 后 getImageData 统计非黑像素 575888/576000、红色 1042。
3. **弹窗第一轮误判**：用户报「弹窗关不掉」→ 我用 iframe realm 内 `document.querySelector('.dsm__x').click()` **无效** → 一度以为是后端进程问题（**用户纠正：说的是游戏内弹窗，不是进程**）。
   → 改用 `root.__vueParentComponent.emit('close')` → 弹窗确实关闭、3.5s 未弹回 → **合成 click 不触发 ≠ 代码 bug**（Step 9.2 ②）。
4. **根因（代码层）**：用户复测仍关不掉 → 定位到宿主**每帧全量回写 state**，前端 `watch(() => state.dungeonContext)` 每次拿到新对象 → 弹窗条件恒真 → 改为按 `dungeonContext.key` 判定 + 结算弹窗按内容签名（含时间戳）判定 + HUD 加「📖 剧情」重开按钮。
5. **兜底形象问题**：实体全走兜底绘制 → `customSprite` spawn 时写入成功，但**下一拍 state 往返 / 实体重建后被洗掉**（宿主↔iframe 往返 + `makeEntity` 只保留白名单字段）→ 宿主侧 `reattachDungeonWeirdSprites()` 每拍幂等重绑 + 前端侧 `dungeonWeirdSpriteOf()` 兜底查表，两层保险后立绘正常。
6. **落点**：第一次玩家被扔到 (-50, 2.5)（地图外），第二次正常 (-15, 8) → 入口需传 fromX/fromY。

### Output

- 实机截图：`.cache/bsk-shots/redbride-dungeon.png` + 两张实体区放大图（玩家 / 守夜人 / 纸扎童均为竖版 AI 立绘）。
- 验证表：进副本 ✅ / 立绘 6 张加载 ✅ / tick 推进后 sprite 不丢 ✅ / 弹窗能关且不弹回 ✅ / 重开入口可用 ✅。

### 关键设计点 / 踩坑

1. **先对齐用户在说什么**：「关不掉」指的是**游戏内弹窗**；我一度理解成后端进程问题，浪费一轮。复现路径与描述不符时先对齐对象，别急着改代码。
2. **合成 `el.click()` 不触发 Vue 逻辑**（hidden 标签页尤甚）→ 验证「能否关闭」要用 `emit('close')` 或 bsk 真实点击，别拿合成 click 的结果反推代码有 bug。
3. **宿主每帧全量回写 state** → 前端任何 `watch(() => state.x)` 都会反复触发（弹窗关不掉、面板抖动同源）→ 判定条件改成 key / 内容签名。
4. **state 往返会洗掉非白名单字段**（`customSprite` 就是这么丢的）→ 宿主侧幂等重绑 + 前端侧兜底查表。
5. **遮挡与遮挡物不是一回事**：本例的弹窗并不遮挡目标按钮（`elementFromPoint` 正常），是**状态回写问题**——先做遮挡体检，再谈「关不掉」的代码根因。
