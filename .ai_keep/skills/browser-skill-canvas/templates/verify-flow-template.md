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

```bash
bsk evaluate --session {{SID}} --tab-id {{TID}} --unverified "(()=>{try{
  const w=document.querySelectorAll('iframe')[0].contentWindow;
  const el=w.document.querySelector('#app')||w.document.body.firstElementChild;
  const st=el.__vue_app__._instance.setupState;
  const s=w.__FS_DEBUG__.state;
  const p=s.entities.filter(e=>e.side==='player')[0];
  return JSON.stringify({lv:String(st.currentLevelName), px:p.x.toFixed(1), py:p.y.toFixed(1), probe:w.__portalProbe||null});
}catch(e){return 'ERR:'+e.message;}})()" --json | grep '"value"'
```

## 3. 真实行走（hidden 下）

```bash
# 按住方向键（keydown 一次=持续按住）→ 手动推进 tick → 需要停就 keyup
bsk evaluate ... "(()=>{const w=document.querySelectorAll('iframe')[0].contentWindow;
  w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'a',code:'KeyA',bubbles:true}));
  w.__stepTick(100);   // 100 tick ≈ 走 30m（按 MOVE_SPEED*TICK_DT 折算）
  return 'ok';})()" --json
# 循环多轮直到位置/关卡达到预期；到达目标点先 keyup 再截图（防止停在触发圈内反复切图）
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

## 6. 收尾

```bash
bsk console --session {{SID}} --tab-id {{TID}} --limit 500 --max-text-chars 100 | grep -a "{{特征日志}}"
bsk close --session {{SID}}      # 结束借用的窗口（除非要继续保留）
```
