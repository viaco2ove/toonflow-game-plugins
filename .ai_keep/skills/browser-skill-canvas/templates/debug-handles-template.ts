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
(window as any).__stepTick = (n: number) => {
  try { for (let i = 0; i < n; i++) localTick(); }
  catch (e) { console.warn("[debug] __stepTick 异常:", e); }
};

// ⑤ 渲染探针（在渲染循环的目标绘制层内写一次）：验证渲染层在跑 + 输出关键几何
//    放在目标 render 分支末尾，例如路口指示层：
//    (window as any).__portalProbe = { n: items.length, px: items.map(p => Math.round(screenX(p))), t: Date.now() };
//    验证口径：probe 为 null = 渲染层从未执行；n 与预期不符 = 数据层缺失；px 与玩家坐标换算不符 = 读到旧状态。

// ⑥ （可选）手动步进+自动截图：像素取证后 canvas.toDataURL 由外部脚本提取（见 export-canvas-template.py）
