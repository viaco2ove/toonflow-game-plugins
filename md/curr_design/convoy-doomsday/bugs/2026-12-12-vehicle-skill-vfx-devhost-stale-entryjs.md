# BUG-2026-1212：载具技能元素特效真机不显示（真因：dev-host 宿主缓存旧 entry.js）

## 现象
- 贴身野怪释放载具技能：有粉红范围指示 + 伤害 + 掉宝箱（全是**旧代码**既有行为），新加的火球/刀光元素特效不出现。
- 空地释放：连粉红范围指示都没有（旧代码空放正是无表现直接 return「附近没有敌人」）。
- 此前几轮的宿主侧改动（vehSkill 结算特效 / 空放特效 / 代伤 / convoy_vehicle_board）在用户端**零生效**，而前端（vite 热更）是新的 → 新旧行为错位。

## 真因（取证链）
1. dev-host = map-editor backend `server.py` 的 `devhost_start`（:806）拉起的 vite dev server（`npx vite --mode debug --port 3000`，cwd=插件 vue/，STORY+CONN=1），iframe 内游戏 action 全部转交 **vite.config.ts 内嵌薄宿主**（:1001「真实插件 entry.js 执行器」，:1718 import entry.js 调 handle_action）。
2. 关键点 A：**vite 进程启动时 import entry.js 后即模块缓存**——之后仓库里 esbuild 重编 entry.js，进程不重启就永远跑旧宿主。
3. 关键点 B：`devhost_start` 对「同地图集」**复用进程**（:820 `reused: True`，只判 proc 存活+story 相同，不判代码版本）。
4. 实测：用户 dev-host vite 进程 PID 36476 启动于 2026-12-11 23:13——**早于**近几轮全部宿主改动 + esbuild 重编 → 用户端一直跑旧 entry.js。

## 修复
- `server.py devhost_start`：复用前对比 `entry.js` mtime 与进程启动时记录的 mtime（`_devhost_proc["started_at"]`），变了 → kill 重启。预览永远跑最新宿主。
- 应急处置：手动杀掉 3000 端口旧 vite 进程（Get-NetTCPConnection → Stop-Process），下次 /api/devhost/start 检测到进程已死自动重新启动并加载新 entry.js。

## 验证步骤
1. entry.js 已重编（532.1kb，2026-12-12 09:35）+ `toon_plugins install` v0.2.1。
2. 用户重新打开地图编辑器预览（或刷新 iframe）→ 新 dev-host 进程加载新 entry.js。
3. 验收点：① 贴身释放载具技能 → 火球/刀光特效（随属性特效类型变色变图标）；② 空地释放 → 范围指示 + 飘字 + 特效 + 回执「附近没有敌人（技能已空放）」。

## 教训
- dev-host 是「进程级模块缓存」环境：**任何宿主（entry.js）改动都必须让 dev-host 进程重启**，否则本地一切回归全绿、真机零变化。现已自动化（mtime 检测）。
- 症状鉴别法：当「新行为零出现 + 旧行为全部正常」且前端热更生效时，优先怀疑宿主进程版本而非代码逻辑。

commit: 031a83f（feat_mapediter）
