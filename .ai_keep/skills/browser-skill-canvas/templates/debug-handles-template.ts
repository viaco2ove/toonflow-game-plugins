// ============================================================================
// 调试句柄注入模板（放页面主入口的 onMounted 内，随代码提交）
// 用途：hidden 标签页（rAF/timer 冻结）下的实机验证基础设施。
// 配套用法见 ../SKILL.md Step 2~5。
// ============================================================================

// ① 内部状态读取：实机验证时 evaluate 读实体/关卡/坐标（不改代码也能读）
(window as any).__FS_DEBUG__ = {
  get state() { return state.value; },   // {{响应式状态 ref}}——getter 保证拿到最新值
};

// ② 关卡直达：免真实行走，验证目标关卡（不触发「向后穿门」类行进语义）
(window as any).__switchLevel = switchLevel;

// ③ 手动渲染一帧：hidden 下 rAF 冻结，渲染取证（probe/像素/toDataURL）前必调
(window as any).__forceRender = () => {
  try { render(); } catch (e) { console.warn("[debug] __forceRender 异常:", e); }
};

// ④ 手动推进 n 个真实 tick：输入→移动→碰撞→触发器→切图全走真逻辑（不是瞬移）
//    配合 dispatchEvent KeyboardEvent 按住方向键，就是 hidden 下的「真实行走」。
//    ⚠ 步长 = MOVE_SPEED * TICK_DT（如 3m/s × 0.1s = 0.3m/tick），按距离折算 n。
//    ⚠ 必须连 10Hz 附近扫描组一起跑（runNearScans）：扫描在渲染循环里，hidden 下不跑
//      → 走近才弹的按钮（上车/对话/任务板/拾取）永远不出现，交互路径无法验证。
//      {{扫描组函数名}} 需与页面渲染循环里调用的是同一个。
(window as any).__stepTick = (n: number) => {
  try {
    for (let i = 0; i < n; i++) {
      localTick();
      {{扫描组函数名}}();
    }
  }
  catch (e) { console.warn("[debug] __stepTick 异常:", e); }
};

// ⑤ 渲染探针（在渲染循环的目标绘制层内写一次）：验证渲染层在跑 + 输出关键几何
//    放在目标 render 分支末尾，例如路口指示层：
//    (window as any).__portalProbe = { n: items.length, px: items.map(p => Math.round(screenX(p))), t: Date.now() };
//    验证口径：probe 为 null = 渲染层从未执行；n 与预期不符 = 数据层缺失；px 与玩家坐标换算不符 = 读到旧状态。

// ⑥ （可选）手动步进+自动截图：像素取证后 canvas.toDataURL 由外部脚本提取（见 export-canvas-template.py）

// ★ 重要（2026-12-12 实战踩坑）：__FS_DEBUG__.state 与 setupState.state 是**同一份数据的
//   两个引用**——后者是 Vue 深层响应式代理（entities 数组 === 为 true，但 state 对象本身 !==）。
//   往 __FS_DEBUG__.state.entities 上赋值**不生效**（写进了原始对象，页面读的是代理的旧值）；
//   要改真实数据必须用 setupState.state.entities。读（只观察）用哪个都行。

// ★ 作用域提示（2026-12-13）：本模板注入的句柄都在**插件页面自己的 realm**里。
//   安装态下宿主页面与插件 iframe 跨源 → 宿主侧 `iframe.contentWindow.__FS_DEBUG__` 抛
//   SecurityError，读不到这些句柄。可行通路见 SKILL.md Step 8：
//     · 点 iframe 内按钮/读 iframe 内文字 → 宿主 VOM 已包含跨源 iframe 的 DOM；
//     · 读 iframe 内 JS 状态 → 独立 tab 打开 iframe 自己的 src（顶层即插件 realm）。
//   同源 dev-host 形态下 contentWindow 直读即可。
