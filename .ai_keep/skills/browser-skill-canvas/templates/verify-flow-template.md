# 实机验证一条龙命令序列模板

占位符：`{{SID}}`=会话id，`{{TID}}`=标签页id，`{{URL}}`=页面地址。
每段尽量合并进**一条 bash**（防 bsk 会话 5min 空闲超时）；页面变化后必须重新 `cooperate sync`。

## 0. 会话建立（断连/超时后重来）

```bash
bsk status                                                     # browsers connected ≥1
bsk session start --agent-name zcode --browser {{浏览器id}} --json
bsk tab list --session {{SID}} --json                          # agent scope tab_id = {{TID}}
bsk navigate --session {{SID}} --tab-id {{TID}} "{{URL}}"
```

## 1. 每次页面变化后的固定三步

```bash
bsk cooperate --session {{SID}} --tab-id {{TID}} sync          # 拿新 context_id
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(()=>{location.reload(); return 'r';})()"   # 同URL navigate 不触发 reload，必须显式 reload
# sleep 等加载 → 选人/开始等 DOM 点击
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(()=>{const f=[...document.querySelectorAll('iframe')].find(x=>x.src.includes('{{端口}}')); const b=[...f.contentDocument.querySelectorAll('button')].find(x=>x.textContent.includes('开始游戏')); if(!b) return 'nobtn'; b.click(); return 'started';})()" --json
```

## 2. 状态读取（无副作用，可随时跑）

⚠ **写操作必须用 `setupState.state`，不能用 `__FS_DEBUG__.state`**——后者是同一份数据的
原始对象引用，往它上面赋值不生效（页面读的是 Vue 响应式代理那份）。只读观察用哪个都行。

```bash
# 只读观察
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(()=>{try{
  const w=document.querySelectorAll('iframe')[0].contentWindow;
  const el=w.document.querySelector('#app')||w.document.body.firstElementChild;
  const st=el.__vue_app__._instance.setupState;
  const s=st.state;                      // ← 真实数据源（写操作也用它）
  const p=s.entities.filter(e=>e.side==='player')[0];
  return JSON.stringify({lv:String(st.currentLevelName), px:p&&p.x.toFixed(1), py:p&&p.y, probe:w.__portalProbe||null});
}catch(e){return 'ERR:'+e.message;}})()" --json | grep '"value"'
```

判定「页面跑的是哪版代码」：看行为分叉点（如「向后穿门落右端=新，落左端=旧」），
不要只看服务端 transform——服务端新 ≠ 页面已加载新（页面 HMR 断了就得 reload）。

⚠ **过渡帧误判**（2026-12-12 白排查多轮）：宿主重建/切图期间前端 state 会短暂大幅缩水
（实测 `ents` 从 29 掉到 4 甚至 0），此时读「目标实体不存在」是**假阴性**。
凡是要断言「X 出现了 / 没丢」，必须 `sleep 3~5` 后**重读一次**，两次一致才算数；
读数期间不要同时发新的 action（会延长过渡窗口）。

## 3. 真实行走（hidden 下）

```bash
# 按住方向键（keydown 一次=持续按住）→ 手动推进 tick → 需要停就 keyup
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow;
  w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'a',code:'KeyA',bubbles:true}));
  w.__stepTick(100);   // 100 tick ≈ 走 30m（按 MOVE_SPEED*TICK_DT 折算）
  return 'ok';})()" --json
# 循环多轮直到位置/关卡达到预期；到达目标点先 keyup 再截图（防止停在触发圈内反复切图）
# ⚠ __stepTick 必须带 10Hz 附近扫描组（见 debug-handles-template.ts ④），
#   否则「走近才弹的按钮」（上车/对话/任务板）不会出现，交互路径无法验证。
# ⚠ 触发器多为 x 阈值而非圆圈距离：走过头/没走到都会不触发，边走边读数别盲走。
```

## 4. 渲染取证 + 导出截图

```bash
# ① 像素统计（特征色断言）
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow;
  const c=w.document.querySelector('canvas.stage'); w.__forceRender&&w.__forceRender();
  const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  let red=0,nz=0; for(let i=0;i<d.length;i+=4){ if(d[i]>180&&d[i+1]<120&&d[i+2]<120) red++;
  if(d[i]+d[i+1]+d[i+2]>40) nz++; } return JSON.stringify({red,nz});})()" --json
# ② 导出 PNG：python export-canvas-template.py（CONFIG 改 SID/TAB/OUT）
```

## 5. 代码版本判据

```bash
bsk evaluate ... "(async()=>{const r=await fetch('/src/App.vue'); return String((await r.text()).includes('{{新代码特征串}}'));})()" --json
# true=服务端 transform 是新的；页面运行版还需探针/行为判据（见 SKILL.md Step 6）
```

## 6. 层级隔离验证（判定问题在哪一层）

实体「没出现 / 不跟随 / 消失」类问题，先分层证明，避免在前端合并逻辑里盲找：

```bash
# 在页面里直接 import 插件 entry.js，串行调 handle_action 链（宿主层独立跑，不经前端合并）
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(async()=>{try{
  const m=await import('/@fs/{{entry.js 绝对路径}}');
  let r=await m.handle_action('init',{},null,null); let s=r.state;
  r=await m.handle_action('start',{levelName:'{{起始关卡}}'},s,null); s=r.state;
  r=await m.handle_action('{{动作名}}',{{{动作参数}}},s,null); s=r.state;
  return JSON.stringify({phase:s.phase, n:(s.entities||[]).length,
    target:(s.entities||[]).filter(e=>e.side==='{{目标side}}').length});
}catch(e){return 'ERR:'+e.name+':'+e.message;}})()" --json | grep '"value"'
```

判读：
- 宿主链跑完 **target>0** → 宿主层正常，问题在前端合并（onHostState）/ 渲染 / 状态读取
- 宿主链 **target=0** → 宿主 action 本身没实现或被 phase 闸门挡（看 `msg=select_phase`）

⚠ 链必须串行且带上一步的 state（`handle_action(action, params, s, ctx)` 的第三参是**当前 state**），
漏传 state 会走到 `init` 兜底 → `phase=select` → 所有玩法 action 被闸门挡（返回 select_phase）。

## 7. 收尾

```bash
bsk console --session {{SID}} --tab-id {{TID}} --limit 500 --max-text-chars 100 | grep -a "{{特征日志}}"
bsk close --session {{SID}}      # 结束借用的窗口（除非要继续保留）
```

⚠ console 参数名是 `--max-text-chars`（不是 `--max-chars`）；日志每帧刷屏时用
`--limit` 放大 + `grep -a` 过滤特征串，否则目标行会被噪音淹没。
