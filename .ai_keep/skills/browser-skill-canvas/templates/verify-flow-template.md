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

⚠ **phase 必须是 playing 且角色存活**（2026-12-13 踩坑）：`phase==='select'` 是选人页空表；
**`phase==='over'`（角色阵亡）时宿主不再推进实体表、主画布被 `v-if` 卸载 → 采样恒定不变**，
实测因此把「修复无效」误判了一次（其实是角色被野怪打死了）。
⚠ `phase==='over'` **也可能是通关结算**而不是死亡 → 判别靠 `hp<=0` / `alive===false`，别只看 phase。
取样前先回读 `phase` + 玩家 `alive`，阵亡就先复活再测 → 完整死亡体检与复活流程见 **§9.1**。
⚠ hidden 下 `__stepTick` 连续推进会把角色打死（野怪在同拍里跑）→ 分段推进 + 每段读 hp，见 **§9.1**。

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
⚠ **跨源 iframe 的日志抓不到**（OOPIF）→ 关键日志让页面写进 `window.__xxxProbe` 再 evaluate 取。

---

## 8. 跨源安装态（宿主页面 ≠ 插件页面）

宿主（如 5175）与插件 iframe（如 60002 的 `/plugin/getAsset?...`）**不同源** →
`iframe.contentWindow.__x` 抛 SecurityError。三条替代通路：

### 8.1 点 iframe 里的按钮 / 读 iframe 里的文字
宿主 VOM **包含跨源 iframe 的 DOM** → 直接用宿主页面的元素号：

```bash
bsk sync --session {{SID}} --tab-id {{TID}}        # VOM 里会出现 iframe 内的按钮/文本
bsk click @e{{N}} --session {{SID}} --tab-id {{TID}}
```
⚠ 被 toast 遮挡时报 `not currently actionable` → 先 sync 看目标还在不在，别重复点；
遮挡弹框的检测与关闭见 **§9.2**。

### 8.2 读 iframe 里的 JS 状态 → 独立 tab 打开 iframe 自己的 src
```bash
# 从宿主页读 iframe src（URL 自带 token/story/sessionId）
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified \
  "document.querySelector('iframe[src*=getAsset]')?.src" --json
# 另开一个 tab 直达该 URL（顶层 realm 即插件 realm，可读 __FS_DEBUG__ 等）
bsk open "<iframe src 原样>"
```
边界：无宿主 parent → bridge/tick 断，**只做静态/资源层验证**（fetch 资源、读渲染态）。

### 8.3 读宿主权威 state（外层）
```bash
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified \
  "(()=>{const s=window.__devHostState&&window.__devHostState(); const e=(s&&s.entities)||[];
   return JSON.stringify({phase:s&&s.phase, n:e.length, target:e.filter(x=>x.side==='vehicle').length});})()" --json
```

### 8.4 双读取证（判「谁没删干净」）
同一实体在两个世界各有一份，**必须双读**：

```bash
# 前端侧（同源 dev 形态；跨源则按 8.2 独立 tab 读）
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow;
  const st=w.__FS_DEBUG__.state; const e=(st.entities||[]).filter(x=>String(x.id).startsWith('veh_'));
  return JSON.stringify({phase:st.phase, front_veh:e.length});})()" --json
# 宿主侧
bsk evaluate ... "(()=>{const s=window.__devHostState&&window.__devHostState();
  const e=(s&&s.entities)||[]; return JSON.stringify({host_veh:e.filter(x=>String(x.id).startsWith('veh_')).length});})()" --json
```

判读：
| 前端 | 宿主 | 结论 |
| --- | --- | --- |
| 有 | 有 | 正常 |
| **有** | **无** | 宿主删成功、**前端把它回补回来了** → 查前端保护集/账本语义（见 SKILL.md Notes「实体权威分三类」） |
| 无 | 有 | 前端没渲染出来 → 查合并/渲染/坐标 |

### 8.5 动作发出探针（证明前端真的发了）
```bash
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow;
  const o=w.parent.postMessage.bind(w.parent); const seen=[];
  w.parent.postMessage=(m,...a)=>{try{if(m&&m.type==='tf_plugin_tick')seen.push(String(m.action||'?'));}catch{}
    return o(m,...a);};
  window.__seen=seen; return 'hooked';})()" --json
# …点按钮… 然后取值
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow; return JSON.stringify(w.__seen||[]);})()" --json
```
（**channel/action 字段名按实际协议改**；跨源时 iframe realm 进不去 → 改用 8.2 独立 tab。）

---

## 9. 前置体检（死亡态 / 遮挡弹框）

断言前必跑这两道体检：**① 角色是不是已经死了；② 是不是有弹框盖住了界面**。
完整判读表与恢复流程见 SKILL.md Step 9.1 / 9.2。

### 9.1 死亡体检（先确认活着，再取样）

```bash
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(()=>{try{
  const w=document.querySelectorAll('iframe')[0].contentWindow;
  const s=w.__FS_DEBUG__.state;
  const me=(s.entities||[]).find(e=>e.side==='{{玩家side}}');
  const txt=(w.document.body.innerText||'');
  const words=['阵亡','死亡','已死','你死了','击杀','失败','复活','重试','重新开始'];
  return JSON.stringify({
    phase:s.phase,                                   // select / playing / over
    alive: me ? me.alive!==false : null,             // 玩家是否存活
    hp: me ? (me.hp!=null?me.hp:(me.health!=null?me.health:null)) : null,
    canvas: !!w.document.querySelector('canvas.stage'),   // over 时主画布被卸载
    deathUi: words.filter(k=>txt.includes(k))
  });
}catch(e){return 'ERR:'+e.message;}})()" --json | grep '"value"'
```

判读：
- `phase='playing'` + `alive=true` → 正常，可取样；
- `phase='over'` + `hp<=0`/`alive=false` → **阵亡态**（读数冻结，先恢复）；
- `phase='over'` + `hp>0` → **通关/结算态**，不是死亡，别按死亡处理；
- `phase='playing'` 但 `alive=false` → 刚死还没切态，**等 1~2 拍重读**再判。

⚠ 死亡态下宿主不再推进实体表 + 主画布 `v-if` 卸载 → 采样恒定不变，
**此时任何「实体还在/不在」的结论都无效**（曾因此把「修复无效」误判过一次）。
⚠ hidden 下 `__stepTick` 连续推进会把角色打死（野怪同拍在跑）→ 分段推进 + 每段读 hp。

**恢复优先级**（改完都要 `sleep 3~5` 再读，并重跑体检）：
① 点真实「复活/重试/重新开始」按钮 → ② 宿主恢复 action（`handle_action('{{复活action}}', {}, s, ctx)`）
→ ③ 写 `setupState.state` 把玩家 hp 回满 + `__stepTick(2)` 让游戏自己结算（保上下文）
→ ④ `__switchLevel('{{安全关卡}}')` 重开（保正确性，丢已走路径）。

### 9.2 遮挡弹框体检（点不动 / 关不掉）

```bash
# ① 扫 iframe DOM 里覆盖视口 ≥25% 的可见元素（弹框 / 遮罩 / toast）
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow, d=w.document;
  const vw=w.innerWidth, vh=w.innerHeight, out=[];
  for(const el of d.querySelectorAll('body *')){ const cs=w.getComputedStyle(el);
    if(cs.display==='none'||cs.visibility==='hidden'||+cs.opacity===0||cs.pointerEvents==='none')continue;
    const r=el.getBoundingClientRect(); if(r.width<40||r.height<40)continue;
    const iw=Math.min(r.right,vw)-Math.max(r.left,0), ih=Math.min(r.bottom,vh)-Math.max(r.top,0);
    if(iw<=0||ih<=0)continue; const ratio=iw*ih/(vw*vh); if(ratio<0.25)continue;
    out.push({tag:el.tagName.toLowerCase(), cls:String(el.className||'').slice(0,60), ratio:Math.round(ratio*100), z:cs.zIndex,
      text:(el.innerText||'').trim().slice(0,100),
      closers:[...el.querySelectorAll('button,[class*=close],[class*=x],[aria-label*=close]')].length});
  } return JSON.stringify(out.sort((a,b)=>b.ratio-a.ratio).slice(0,6));})()" --json
# ② 客观判据：目标点是不是被挡（elementFromPoint 返回最上层命中元素）
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow, d=w.document;
  const el=d.querySelector('{{目标选择器}}'); if(!el)return 'no target';
  const r=el.getBoundingClientRect(); const hit=d.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
  return JSON.stringify({blocked:!(hit===el||el.contains(hit)),
    hit:hit?hit.tagName+'.'+String(hit.className).slice(0,50):null});})()" --json
```

判读：
- ① 扫到 `ratio` 大的元素且有 `text` → **确有弹框**；`text` 空 → 多半是**遮罩层**，看兄弟节点；
- ① 扫不到但点击报 `not currently actionable` → 遮挡在**宿主页 / 浏览器层**（翻译气泡、扩展、dev-host toast）
  → 把脚本里的 iframe 取法去掉，直接在宿主页跑同一段；
- ② `blocked:true` → 确证被遮挡。

**关闭方式（按可靠性）**：① `bsk click @eN`（真实事件序列，最可靠，宿主 VOM 含跨源 iframe 内元素）
→ ② 组件事件 `root.__vueParentComponent.emit('close')` → ③ 写 `setupState.state.{{openFlag}}=false`
→ ④ iframe realm 内 `btn.click()`。

⚠ **hidden 标签页里 JS 合成 `el.click()` 常常不触发 Vue 组件逻辑**（实测弹框关闭按钮的合成 click 无效，
`emit('close')` 有效）→「点了没反应」**≠**「代码有 bug」，别据此断言关不掉；先换 ①②③ 再下结论。

⚠ 关闭后 `sleep 3~5` **复验**：元素是否消失 + 是否被自动弹回。
**弹回 = 宿主每帧全量回写 state → 前端 `watch(() => state.x)` 每次命中 → 判定条件改成 key / 内容签名**。
