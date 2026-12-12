# BUG-2026-1212b：点击技能延迟不释放 / 特效消退慢（action 串行队列阻塞）

## 现象
- 点击技能有时不释放、有时很久才释放；释放后的特效很久才消退——整体「延迟阻塞感」。

## 真因（取证链）
1. dev-host / 真实宿主的 action 全部串行排队：vite.config.ts `queueEntryAction`（:1867）把每个 action `entryChain.then(run)` 串成链，**tick 也排同一条队**（tick 有 entryTickPending 去重，但排队位置相同）。
2. 主犯：`refreshShop`（entry.ts :8114）同步 `await withTimeout(商城 agent, 20000)`；被三处高频路径同步调用：
   - `start`（:8653，开局建货源）
   - `sys_page`（:9008，打开系统面板，shopGoods 空时触发）
   - `sys_trade_open`（:10192）
   → 商城 agent 一次 LLM 调用最长 20s 期间**整个队列被占死**：期间点技能全部排队（点了没反应/很久才释放），tick 进不了队 → vfx 生命周期停摆 → 特效挂着不消退。
3. 次要：前端载具技能 CD 拦截（App.vue :11891）静默 return，连点时像「点了不释放」。

## 修复
1. 新增 `ensureShopGoods(context, s)`（entry.ts）：shopGoods 为空时**先立即用 BUILTIN_SHOP_GOODS 上架兜底**，商城 agent 转 fire-and-forget 后台跑，成功后替换列表 + persistSys（`.catch(()=>{})`）。start / sys_page / sys_trade_open 三处同步 `await refreshShop` 全部替换。
2. `sys_page` 的 `await persistSys` 改 `void persistSys(...)` 后台落库（打开面板高频路径不阻塞）。
3. `sys_shop_refresh`（用户显式点刷新）保留同步等待（有结果回执预期）。
4. App.vue：CD 拦截加 1.5s 节流 toast「「xx」冷却中（Ns）」。

## 验证
- esbuild 532kb + vue build + install v0.2.1，commit（feat_mapediter）。
- 真机：打开系统面板/开局不再卡 20s；技能点击即时出特效；特效按 TICK_DT 正常消退；CD 期连点有提示不静默。

## 遗留观察
- persistSys 本身（DB 读+写）仍同步 await 于编辑保存类 action（合理，用户要确认保存成功）；若后续仍见轻微延迟可再拆。
- dev-host entry.js mtime 自动重启机制（BUG-2026-1212a）保证宿主改动生效，验证本修复前先重新打开预览。

commit: 见 git log（perf: start/sys_page/sys_trade_open 商城货源改后台补货…）
