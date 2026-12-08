# examples — convoy-doomsday 打包瘦身实例（2026-12-10）

## 场景

用户反馈：`python -m toon_plugins plugins -i convoy-doomsday` **等很久**，怀疑「打的包太大了」。
同一天还有一条命令卡住：
`plugin_session_data -i plugins\convoy-doomsday -u workshops\... -story "末世选择…"`
（在仓库子目录 `src/tools/convoy-doomsday/map-editor/backend` 下跑，相对路径解析不到）。

## Input

| 项 | 值 |
|---|---|
| 插件根 | `plugins/convoy-doomsday` |
| 地图集根 | `workshops/convoy-doomsday/map_design/末世选择，从解析神明开始成神` |
| 仓库根 | `D:\Users\viaco\tools\Toonflow-game\toonflow-game-plugins` |
| 阈值 | 200KB |
| 量化色彩数 | 256 |

## 过程

### 0. 体检（先量）

```
du -sh plugins/convoy-doomsday/*/        →  vue/ 173M, ui/ 111M
ls -la plugins_tbg/convoy-doomsday-0.2.0.tpg → 193.2 MB
（对照 field-survival 的包只有 16.7 MB —— 差 12 倍）
```

细拆：

| 位置 | 体积 | 性质 |
|---|---|---|
| `vue/public` | 104 MB | **双份镜像**：vite build 会把 public 完整拷进 `ui/` |
| `ui/images/bak` | 17 MB | 开发期备份原图（`*.pre-compress.png`） |
| `ui/maps/images/terrain-sample` | 59 MB | 运行时必需（图集源），但单张 6.4MB/9 万色 |

### 1. CLI 改动（共享 CLI，改前已与用户确认）

`src/toon_plugins/cli.py`：

```python
SKIP_DIRS = {..., "bak"}          # ① 备份目录不随包分发
# ② plugins 命令打包循环：跳过 vue/public（entry.ts 保留，部署机 rebuild_entry 要用）
if rel_base == "vue/public" or rel_base.startswith("vue/public/"):
    dirs[:] = []
    continue
```

同时按用户「不通过文件夹区分，加个参数区分」的要求，给 CLI 加了全局 `--root/-r`：
不传则维持 cwd 行为，**不做自动向上翻目录猜测**。

打包规则改完：193.2 MB → **85.8 MB**（去冗余部分）。

### 2. PNG 量化

关键前提：这些是 **32px 网格图集**（插画切片），**缩放即错位** → 只降色。

单个文件试算：

```
farmland.png (6.42MB, 90537 色)
  256 色 FASTOCTREE → 1.10 MB   RGB 平均误差 4.4/255  alpha 最大误差 1
camp.png    (1.00MB, 97521 色)
  256 色           → 0.18 MB   RGB 平均误差 3.6/255
```

三处镜像同步压（workshops / `vue/public` / `ui`）：

```
合计 217.9 MB → 42.2 MB (-81%)，耗时 58s
```

> 漏压 `vue/public` 会被下一次 `vite build` 拷回 `ui/` 覆盖掉 —— 这是本例最容易踩的坑。

### 3. 校验

- 尺寸/网格：`(3136,1344)` 等全部未变、32 对齐
- 60 个地图 JSON 的 tileset 引用：0 缺失（6 个 `compiled_dawnlike.json` 缺失是**历史遗留路径写法**，本次未动那些 json）
- PNG 可读性：0 损坏
- 浏览器侧 `fetch('/maps/images/terrain-sample/farmland.png')` → 200 `image/png`

### 4. 复核

| 对象 | 压缩前 | 压缩后 | 降幅 |
|---|---|---|---|
| 插件包 | 193.2 MB | **28.0 MB** | -85% |
| 地图集 -u 包 | ~120 MB | **17.0 MB** | -86% |
| 打包耗时 | — | 1.4 s | — |

## 关键设计点

1. **去冗余先行、量化兜底**：先砍掉纯重复/备份（零损失），剩下的体积才用有损量化换——
   顺序反了就会不必要地损失画质。
2. **只降色不缩放**：32px 图集缩放 = 全盘错位，比体积问题严重得多。
3. **FASTOCTREE 是 RGBA 唯一可用量化方法**：`MEDIANCUT` 对 RGBA 直接抛 ValueError（踩过）。
4. **颜色数 ≤512 的图只做无损**：量化收益 <2% 却有损，不值。
5. **备份是硬要求**：原图落 `.cache/asset-compress/orig/`（按镜像路径展开），可一键回滚。
6. **压缩规则是全局的**：`SKIP_DIRS` 加 `bak` 对所有插件包生效，加之前要确认没有别的插件依赖它。

## 遗留

- `bak/` 目录（213MB）**故意没压**——是回滚参照，且已排除在包外。
- **重跑地图编辑器切片工具会重新生成未量化图集**（体积回弹）→ 想一劳永逸，需把量化接进切片工具收尾。
- CLI 属共享工具，改动已与用户确认；`--root/-r` 用法需在交付说明里写清。
