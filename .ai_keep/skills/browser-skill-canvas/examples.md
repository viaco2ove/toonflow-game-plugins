# 示例：末日车队「往后走两段路头，截两张返回门感应圈」（2026-12-10）

## 任务

用户要求：在 dev-host（localhost:3000）的 canvas 游戏里，**自己**往后走（穿「← 返回上一段路」门进入上一路段），再走到路头，截图两张「← 返回上一段路」路口感应圈。

## Input

- 页面：`http://localhost:3000`（iframe 内为游戏，canvas 选择器 `canvas.stage`）
- 既有调试句柄：`__switchLevel` / `__FS_DEBUG__`；本次新增 `__forceRender` / `__stepTick` / `__portalProbe`
- 游戏机制：横向卷轴路段（convoySegN），左端返回门 x≈-67（seg1）/ 动态补门（seg0），出口判定是 **x 阈值** `x ≤ -(half-2)`，触发后有 latch（`x < half-6` 解除）

## Process（实际执行）

1. **环境**：bsk daemon 曾空闲自杀 → `bsk daemon start --foreground` 后台拉起；`session start` 拿 SID/TAB；navigate + cooperate sync。
2. **注入句柄**：App.vue onMounted 加 `__forceRender` / `__stepTick`，渲染层加 `__portalProbe` → **重启 dev-host**（kill 端口 3000 的 node → `npm run debug -- --story=… --conn`）→ `location.reload()` → 点「开始游戏」。
3. **hidden 冻结确认**：两次读 `state.tick` delta=0 → 全部验证改走 `__stepTick`。
4. **真实行走**：dispatch keydown `a`（按住）→ 循环 `__stepTick(100)`，每轮读 `{lv, px, py, remain}`：
   - seg1 -63.5 → -68（穿返回门）→ 切 seg0（落点被 settleSpawn 挪到段中，属落点净空策略）
   - 中途卡在 -9.6 数轮不动 → 读 walkGrid 发现 row10/col45 阻挡树 → 修「横移被挡自动 ±y 滑动绕行」→ 绕行通过
   - 走到路头 -55.0（`remain` 58→29→1 按方向递减 ✓）
5. **渲染取证**：`__forceRender()` → 读 `__portalProbe`（n=4，px 含屏幕内左门 106 与屏幕外右门 2266）→ getImageData 统计 redPx（151→1416 对比增强前后）。
6. **导出截图**：`export-canvas-template.py` 把 `toDataURL` 解码存 `.cache/bsk-shots/*.png` → Read 查看 → 交付两张「← 返回上一段路」感应圈截图。

## Output

- `.cache/bsk-shots/back1-seg1-roadhead.png`：seg0 路头，左侧黑底牌「← 返回上一段路」+ 红箭头红圈（动态补的门）+ 右边缘「← 返回上一段路 98m」指示器
- `.cache/bsk-shots/backportal-shot1-seg1-head.png`：seg0 途中，左右两个「← 返回上一段路」同框（69m / 40m）
- 行走日志：`lv / px / remain` 逐轮记录；probe 读数；console 特征行「[convoy] 路头返回门就绪」

## 关键设计点 / 踩坑

1. **同 URL navigate 不 reload**：`bsk navigate` 到相同地址页面不动（timeOrigin 不变）→ 必须 evaluate `location.reload()`。曾因此对着旧代码页面验证了一整轮。
2. **改源码必须重启服务**：ensureBackPortal 首版写完后没重启 dev-host，probe 始终 n=3，排查半小时才发现页面跑旧代码。
3. **调试句柄作用域**：ensureBackPortal 初版写在 App.vue 却引用 convoySegment.ts 私有的 `built` Map → `ReferenceError: built is not defined`（console 被 tick 噪音淹没，grep 大窗口才捞到）→ 移入数据所在模块并 export。
4. **改坐标 ≠ 真实状态**：直接改 `__FS_DEBUG__` 实体坐标再 forceRender，渲染层读的是另一份 state——验证移动/触发一律走 `__stepTick`。
5. **console 噪音**：iframe postMessage 日志每帧刷屏，`bsk console | grep -a 特征串` + 大 limit 才能捞到目标行；`--max-text-chars` 才是正确参数名。
6. **session 5min 空闲自杀**：每步一条命令会中途断会话 → 全流程合并进单条 bash（sync→click→sleep→read）。
