---
name: compressed-plugins-mapset
description: 对 Toonflow 插件包与地图集包做近无损瘦身——把插件安装包（plugins -i）与地图集上传包（plugin_session_data -u）从数百 MB 压到几十 MB。手段是「打包规则去冗余 + PNG 量化到 256 色调色板（不改尺寸，保 32px 网格图集对齐）」。当用户说「插件包太大 / 安装太慢 / 上传地图集很慢 / 打包瘦身 / 压缩贴图 / 包体积优化」或问「为什么 plugins -i 要等很久」时使用。
location: user
agent_created: true
tags:
  - compressed-plugins-mapset
  - packaging
  - asset-optimization
---

[compressed-plugins-mapset](../../../.workbuddy-ai/skills\compressed-plugins-mapset)

---

# compressed-plugins-mapset — 插件/地图集打包近无损瘦身

## Purpose

Toonflow 插件的安装包（`python -m toon_plugins plugins -i <插件>`）与地图集上传包
（`python -m toon_plugins plugin_session_data -i <插件> -u <地图集目录>`）会膨胀到
数百 MB，导致**打包慢 + 上传慢 + 部署机落盘解压慢**。

根因通常不是「资产多」，而是三类**可无脑去掉的冗余**：

| 冗余类型 | 典型表现 | 处理 |
|---|---|---|
| 双份镜像 | `vue/public/`（104MB）与 vite build 产物 `ui/`（111MB）内容重复 | 打包时跳过 `vue/public` |
| 开发期备份 | `images/bak/*.pre-compress.png`（17MB+） | 加入 SKIP_DIRS |
| 高色彩数大图 | 插画切片图集 9~30 万色、单张 6.4MB | 量化到 256 色调色板（**不改尺寸**） |

一次典型收益：插件包 **193MB → 28MB（-85%）**，地图集包 **120MB → 17MB（-86%）**。

## Input

| 项 | 必填 | 说明 |
|---|---|---|
| 目标目录 | 是 | 插件根（如 `plugins/convoy-doomsday`）与/或地图集根（如 `workshops/<x>/map_design/<故事>`） |
| 仓库根 | 是 | 用于镜像查找与相对路径解析；也可用 CLI 的 `--root/-r` 显式指定 |
| 压缩阈值 | 否 | 默认只处理 >200KB 的 PNG |
| 量化色彩数 | 否 | 默认 256 |
| 备份目录 | 否 | 默认 `.cache/asset-compress/orig/` |

## Process

### 阶段 0 · 体检（先量后动，禁止凭感觉删）

```bash
# 1) 分层体积：找出大头在哪个子目录
du -sh <插件根>/*/ | sort -rh | head -8
# 2) 大文件清单（排除 node_modules）
find <插件根> -type f -size +1M -not -path "*/node_modules/*" -exec du -h {} \; | sort -rh | head -15
# 3) 镜像对照：vue/public vs ui 是否同源双份
du -sh <插件根>/vue/public <插件根>/ui
# 4) 现有包体积（基线）
ls -la plugins_tbg/<插件>-*.tpg
```

**结论要落到具体数字上**（哪几个目录、几 MB、占多少比例），否则后面无法验收。

### 阶段 1 · 去冗余（零画质损失，改打包规则）

改动点在**共享 CLI** `src/toon_plugins/cli.py`：

| 位置 | 改动 |
|---|---|
| `SKIP_DIRS` | 加入 `"bak"`（开发期备份原图） |
| `plugins` 命令打包循环 | 跳过 `vue/public/`（vite build 已把 public 完整拷进 `ui/`；**保留 `entry.ts`**——部署机 `rebuild_entry` 现编要用） |
| `build_tbg_file` 的 SKIP_DIRS | 已有 `.cache` / `bak` / `previews`；按需补 |

> ⚠️ `src/toon_plugins/cli.py` 是**全仓共享工具**，改之前先跟用户确认（共享 CLI 的改动历史上被要求回退过）。
> 本仓库还有一条既成规范：`plugins -i` 与 `plugin_session_data -u` 在**仓库子目录**下跑要用显式
> `--root/-r` 参数（不自动向上翻目录猜测仓库根）。

### 阶段 2 · 近无损图瘦身（量化）

**铁律：32px 网格图集禁止缩放**。地形样例/材质图集是被切成 32px 一格的
（`maps/images/terrain-sample/*.png`），一旦缩放，切片全部错位。
所以只能**降色、不降尺寸**。

做法（脚本见 `templates/compress_png.py`）：

1. 读 PNG → RGBA
2. 统计唯一颜色数：
   - ≤512 → 只做**无损** optimize 重存（量化收益小、有损风险不值）
   - >512 → `quantize(colors=256, method=FASTOCTREE, dither=NONE)`（**FASTOCTREE 是 RGBA 唯一可用方法**，
     MEDIANCUT 会直接抛 ValueError）
3. 存回前先**备份原图**到 `.cache/asset-compress/orig/<镜像路径>`
4. `P` 模式（已是调色板图）只做无损 optimize

实测参考：6.42MB / 9 万色 → 1.10MB，**RGB 平均误差 4.4/255（1.7%），alpha 最大误差 1**。

**镜像同步压**（漏一处就会被覆盖回去）：`workshops/.../map_design/<故事>/`、
`<插件根>/vue/public/`、`<插件根>/ui/` 三处内容同源，必须一起压——
否则下次 `vite build` 会把未压缩的 `vue/public` 拷回 `ui/`，白压。

### 阶段 3 · 校验（不可省略）

```python
# a) 尺寸/网格未变 + PNG 可读
from PIL import Image
im = Image.open(f); im.load()
assert im.size[0] % 32 == 0 and im.size[1] % 32 == 0
# b) 地图 JSON 的 tileset 引用零缺失
#    （逐个 maps/**/*.json 的 tilesets[].source 解析后 os.path.isfile 检查）
# c) 浏览器侧 200：fetch('/maps/images/terrain-sample/<id>.png') → image/png
```

同时用脚本量化画质损失（RGB 平均误差 / alpha 最大误差），超阈值就调回无损。

### 阶段 4 · 体积复核与回滚

- 用**同样的打包规则本地模拟**一次 zip，拿到新包体积（不必真上传）
- 体积对比表写进汇报：对象 / 压缩前 / 压缩后 / 降幅
- 回滚：把 `.cache/asset-compress/orig/` 下的原图按相对路径拷回即可

## Output

| 产物 | 位置 |
|---|---|
| 压缩后的资产 | 目标目录原位（就地替换） |
| 原图备份 | `.cache/asset-compress/orig/<镜像路径>` |
| 压缩脚本 | `.cache/asset-compress/compress_png.py`（或 `templates/compress_png.py`） |
| 打包规则改动 | `src/toon_plugins/cli.py`（SKIP_DIRS / vue-public 跳过） |

## Reference Templates

- [templates/compress_png.py](templates/compress_png.py) — 通用量化压缩脚本（`--root/--trees/--min-kb/--colors/--dry`）
- [templates/slim-report-template.md](templates/slim-report-template.md) — 体积对比汇报模板

## Examples

- [examples.md](examples.md) — convoy-doomsday 实例：193MB → 28MB 的完整过程与踩坑

## Notes

**适用范围**：像素/插画类 PNG 资产（图集、样例地图图、材质图）。不适用于：
- 照片级渐变图（量化会出明显色带 → 改用 JPEG/WebP）
- 运行时按路径外链的图（量化不改变路径，安全）

**易错点**：
1. 量化 RGBA 只能用 `FASTOCTREE`（`MEDIANCUT` 抛 ValueError）
2. 压了 `vue/public` 却没压 `ui/` → vite build 一跑就回退
3. 只压一份镜像 → 三处内容不一致，编辑器与游戏看到不同画质
4. 缩放图集 → 32px 网格错位，地形全花
5. 重新跑**地图编辑器切片工具**会重新生成未量化的图集（体积回弹）→ 想一劳永逸就把量化接进切片工具收尾
6. `SKIP_DIRS` 里加目录名是**全局生效**（所有插件包），加完确认没有别的插件依赖该目录

**别忘**：改 `cli.py` 属共享 CLI 改动，先问用户；改完把 CLI 用法（`--root/-r`）在汇报里写清。
