# examples.md — 废墟街巷样例（terrain-sample/ruins）完整案例

## Input

- 地形说明：`workshops/convoy-doomsday/map_design/末世选择，从解析神明开始成神/maps/terrain/terrain.ruins.json`
  （废墟街巷：砖石路面 9305、断墙 7858、瓦砾 dirtAlt、掩体密集）
- 插画源：`workshops/toonflow-field-survival/map_design/末世选择，从解析神明开始成神/previews/外围废墟带_原型图.png`
  （1881×1254，断墙/街道/路灯/废车/帐篷——field-survival 的 mulberryForest 就是从它切出来的）
- 用户诉求：样例观感对齐 mulberryForest（插画切片路线）

## 过程

1. **工艺选型**：先试烘公共图集 → 末世图集 13080 格只有 970 空白 < 2320 片 → 改走专属图集
2. **切片**：
   ```sh
   PY=.venv 的 python 或 miniconda python
   "$PY" "$SK/scripts/slice_terrain_sample.py" \
     "workshops/convoy-doomsday/map_design/末世选择，从解析神明开始成神/maps" \
     ruins \
     "workshops/toonflow-field-survival/map_design/末世选择，从解析神明开始成神/previews/外围废墟带_原型图.png"
   ```
   自动 LANCZOS 1881×1254 → 1856×1248（58×39 格）；产出专属图集 + 样例 JSON + 双写插件 dev 目录
3. **编辑器验证**：5177 → 左侧 🎨 废墟街巷样例 → 游戏视角（背景图开/关两态截图）→ 原始图块逐格查
4. **排障实录**（黑块阵列 bug）：
   - 现象：编辑器样例视图出现斜向阶梯黑块
   - 定位：页面里取黑块格 (17,22)(36,22)… 的 gid（1294/1313/…），对照专属图集源像素 → alpha 全 0；
     再查图集 PNG 实际尺寸 = **1881×1254（原图！）**，而 gid 按 58 列编码 → cols=58.78 网格错位
   - 根因：切片工具 `shutil.copy2(原图)` 当图集落盘
   - 修复：改 `img.save(缩放结果)`；重切后画布黑块清零（剩两处深色是插画本身像素）
5. **游戏内接入**：样例双写进 `plugins/convoy-doomsday/vue/public/maps/`；dev-host 重启；
   设置「样例图概率」后掷骰命中即整段使用样例图块层（跳过 terrain agent）

## Output

| 文件 | 说明 |
|---|---|
| `maps/images/terrain-sample/ruins.png` | 专属图集（1856×1248，58 列整） |
| `maps/terrain-sample/ruins.json` | 样例地图 58×39，Actors 6 对象 |
| `plugins/convoy-doomsday/vue/public/maps/…` | 同内容双写（dev fetch 源） |
| 编辑器 | 🎨 条目 + 游戏视角（背景图开/关）+ 原始图块可编辑 |

## 关键设计点

- 插画每格唯一 gid + 专属图集 = mulberryForest 同观感；渲染两侧（编辑器/游戏）都按
  `tilesets[0].image` 识别地图自带图集
- 样例与「样例图概率」机制共用同一份 JSON；插画切片样例在游戏内使用依赖专属图集渲染（已支持）
- terrain agent（MiniMax-M3，responses 协议）生成的测试图满意后可「另存为样例图」覆盖：
  白名单工艺产物可直接被游戏概率机制复用；插画切片产物主供视觉对照
