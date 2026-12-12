# 2026-12-12 ui/ 幽灵文件被打进 .tpg（打包不清理）

## 现象
从 `vue/public` 删掉的地图/事件 JSON，仍然出现在 `python -m toon_plugins plugins -i <插件>` 打出来的 `.tpg` 里，装到部署机后 `ui/` 里还留着旧文件。

## 根因（两层叠加，都不做删除）
1. **`vue/vite.config.ts` 的 `build.emptyOutDir: false`**：vite 只把 `public/` 覆盖拷贝进 `ui/`，从不删空 `ui/`。所以「从 public 删掉」≠「ui 里消失」。
2. **打包是 `os.walk(插件目录)`**（`src/toon_plugins/cli.py:447-471`）：跳过 `test_data`/`node_modules`/`__pycache__`/`vue/public`，但**不跳过 `ui/`**，也没有「源里没有就剔除」的逻辑。包内容 = 打包那一刻 `ui/` 磁盘上的东西。

推论：`ui/` 是「只增不减」的目录，历史上进过一次的文件会永远跟着包走。

## 实测证据
| 包 / 目录 | 情况 |
|---|---|
| convoy-doomsday 0.2.0（12/7） | `ui/maps` 根 JSON 98 个（含 23 张地图 + 6 个 terrain + first.map）、`ui/events/maps` 21 个 |
| convoy-doomsday 0.2.1（12/12 19:16） | 根 JSON 0 个（只剩 prefabs）、`ui/events/maps` 1 个 |
| field-survival 1.0.36（修复前） | `vue/public/events/maps/` 只剩 `mulberryTown.events.json`，但 `ui/events/maps/` 仍残留 **20 个别的故事的 `*.events.json`**，全部被打进包（40.7 KB） |

field-survival 的残留有实际语义风险：`eventEngine.ts:186-213` 的加载顺序是「故事包 `.tbg` 优先 → `assetUrl("events/maps/")` 兜底」，故事包缺该图事件时会回退到插件内置的那份，而内置那份是**别的故事**的事件（该文件头注释 2026-11-09 已记录过这个坑）。

## 修复
1. **两个插件的 `vue/vite.config.ts` 各加一个 `syncUiWithPublic()` 插件**（`apply: "build"`，`buildStart` 阶段执行）：
   - 删除「`ui/` 有、`vue/public` 没有」且不在白名单里的文件，并清掉变空的目录；
   - 白名单：`game.html`（CLI 改名后的入口）、`index.html`（vite 原始产物）、`*.tbg`、`*.devcache`；
   - **`publicDir` 不存在时整体跳过**，避免误删整个 `ui/`。
   - 实测输出：field-survival 首次构建清理 20 个；convoy 已干净（0 个，幂等）。
2. **`src/toon_plugins/cli.py ensure_entry_js()` 补 esbuild 候选路径**：原来只认 `<插件根>/node_modules/.bin/esbuild`，convoy 只有 `vue/node_modules` → 回落到 `npx --no-install esbuild` 报 `npx canceled due to missing packages`，整个打包判失败。现按 `根` → `vue/` → `web/` 顺序找 `.bin/esbuild`。

## 结果
| 包 | 修复后 |
|---|---|
| convoy-doomsday 0.2.1 | 31.3 MB，`ui/events/maps` 仅 `mulberryTown.events.json`，`ui/maps` 根 JSON 0 个 |
| field-survival 1.0.36 | 11.1 MB（幽灵包时含 20 个多余事件），`ui/events/maps` 仅 `mulberryTown.events.json` |

两侧 `ui/` 与 `vue/public/` 现已完全对齐：`ui = public + game.html`。

## 遗留口径
- 以后删数据文件**只改 `vue/public` 即可**，构建会自动把 `ui/` 里那份清掉。
- `ui/maps/` 下的地图 JSON 大多已是历史遗留（地形改读 `maps/terrain/`，故事地图改由 workshops 故事包播种），但 `mapConfig.ts:887-911` 仍留 `maps/mulberryTown.json`、`maps/first.map.json` 兜底路径——若出现「地图加载不到 / 路段生成失败：读不到地形参考」，先回查这几条。