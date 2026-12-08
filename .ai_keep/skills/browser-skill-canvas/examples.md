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
