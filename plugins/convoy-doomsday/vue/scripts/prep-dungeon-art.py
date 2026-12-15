"""
prep-dungeon-art.py —— 诡异副本「喜鹊楼」美术预处理
====================================================
做两件事：

① 原型插画 → 切图底图
   AI 生成的原型插画（2016×1152）缩放到 1024×640 = 32 列 × 20 行 × 32px，
   正好是一张「图集」（protoSlice 口径：插画即图集，每格 = 插画对应位置）。
   同时导出 raw RGBA，给 Node 侧 make-redbride.cjs 当底图（Node 没有 PNG 解码器）。

② 实体立绘 → 去水印 + 抠背景 + 裁剪 → 透明 PNG
   ImageGen 不支持透明底，改为「青绿纯色布景 + 程序 chroma-key」。
   - 水印：右下角「AI生成」字样 → 先探测 bbox，再用周边背景色抹平
   - 抠图：从四边向内 flood fill 背景色容差内的像素（不误伤主体内部同色区）
   - 裁剪：按 alpha 包围盒裁掉多余留白
   - 缩放：高度统一到 512（宽按比例），保证 4 张一套风格统一

用法：python scripts/prep-dungeon-art.py
"""
import os
import sys
from collections import deque

import numpy as np
from PIL import Image

# ★ 用 abspath 而不是 resolve：本机 Python 沙箱禁用了 os.path.resolve
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".."))
ART_DIR = os.path.join(ROOT, ".cache", "dungeon-art")
ENT_DIR = os.path.join(ROOT, "plugins", "convoy-doomsday", "vue", "public", "maps", "images", "dungeon", "entities")

TILE = 32
COLS, ROWS = 32, 20
BASE_W, BASE_H = COLS * TILE, ROWS * TILE

# 立绘目标高度（像素）：游戏里按 1.05 格宽 × 原图比例 绘制，这里留足分辨率
PORTRAIT_H = 512


# ══════════════════════════════════════════════════════════════
# ① 原型插画 → 底图
# ══════════════════════════════════════════════════════════════
def make_base():
    src = os.path.join(ART_DIR, "xique-lou.png")
    if not os.path.exists(src):
        print("[base] 缺少原型插画：%s" % src)
        return False
    im = Image.open(src).convert("RGB")
    arr = np.asarray(im, dtype=np.uint8).copy()
    bg = _bg_color(arr)
    # ★ 原型图右下角水印 —— 切进图集后会在游戏画面里露出来，先抹掉。
    #   两代水印用不同判据：
    #   - 旧图浅色小字「AI生成」（浅底深字/diff 有限）→ 原 _strip_watermark；
    #   - 新图白色大字「豆包AI生成」（深底白字，dist 很大）→ _strip_big_watermark。
    #   两者都尝试，谁命中谁生效；都没命中也不报错（原本就没有水印）。
    arr, wm = _strip_watermark(arr, bg)
    if not wm:
        arr, wm = _strip_big_watermark(arr)
    print("[base] 原型插画水印 bbox=%s" % (wm,))
    im = Image.fromarray(arr, "RGB")
    # ★ 直接拉伸到图集尺寸：原型插画是「俯视偏横版」的整间厅堂，
    #   切成 32×20 网格后每格 = 插画对应位置的地面/墙面 —— 就是 protoSlice 的口径。
    im = im.resize((BASE_W, BASE_H), Image.LANCZOS)
    out_png = os.path.join(ART_DIR, "redBride_base.png")
    im.save(out_png)

    # raw RGBA（Node 侧直接 memcpy 进画布）
    arr = np.asarray(im.convert("RGBA"), dtype=np.uint8)
    raw_path = os.path.join(ART_DIR, "redBride_base.rgba")
    with open(raw_path, "wb") as f:
        f.write(arr.tobytes())

    print("[base] %s (%dx%d) → %s" % (os.path.basename(src), im.width, im.height, out_png))
    print("[base] raw RGBA → %s (%d bytes)" % (raw_path, arr.nbytes))
    return True


# ══════════════════════════════════════════════════════════════
# ② 立绘：去水印 → 抠背景 → 裁剪 → 缩放
# ══════════════════════════════════════════════════════════════
def _bg_color(arr: np.ndarray) -> np.ndarray:
    """背景色 = 四角 20×20 区域的中位数（比单像素稳）"""
    h, w = arr.shape[:2]
    k = max(4, min(h, w) // 40)
    corners = []
    for y0, x0 in ((0, 0), (0, w - k), (h - k, 0), (h - k, w - k)):
        corners.append(arr[y0:y0 + k, x0:x0 + k].reshape(-1, 3))
    return np.median(np.concatenate(corners, axis=0), axis=0)


def _strip_watermark(arr: np.ndarray, bg: np.ndarray) -> tuple:
    """
    抹掉右下角「AI生成」水印。
    ★ 关键：不能整块 rect 覆盖 —— 新娘的拖地裙摆、老妪的衣摆也在右下角，
      整块抹会把人物一起抹掉。改成**只抹水印笔画**：
        判据 = 高亮度(>130) + 低饱和(<66) + 与背景色距离不过远(<150)
        （纯白纸马腿 dist≈245 → 不会被误伤；金色纹样 sat 高 → 也不会）
      替换色 = 该像素 5×5 邻域内「非水印像素」的均值（裙摆上补裙摆色，背景上补背景色）。
    """
    h, w = arr.shape[:2]
    x0, y0 = int(w * 0.70), int(h * 0.84)
    mx = arr.max(axis=2).astype(np.int16)
    mn = arr.min(axis=2).astype(np.int16)
    sat = mx - mn
    dist = np.abs(arr.astype(np.int16) - bg.astype(np.int16)).sum(axis=2)
    wm = np.zeros((h, w), dtype=bool)
    wm[y0:, x0:] = (mx[y0:, x0:] > 130) & (sat[y0:, x0:] < 66) & (dist[y0:, x0:] < 150)
    if not wm.any():
        return arr, None

    # 邻域均值填充（排除水印自身）
    keep = (~wm).astype(np.float32)
    ksum = np.zeros((h, w), dtype=np.float32)
    csum = np.zeros((h, w, 3), dtype=np.float32)
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            sy = slice(max(0, dy), h + min(0, dy))
            dyi = slice(max(0, -dy), h - max(0, dy))
            sx = slice(max(0, dx), w + min(0, dx))
            dxi = slice(max(0, -dx), w - max(0, dx))
            ksum[dyi, dxi] += keep[sy, sx]
            csum[dyi, dxi] += keep[sy, sx, None] * arr[sy, sx]
    cnt = np.maximum(ksum, 1.0)[..., None]
    filled = (csum / cnt).astype(np.int16)
    arr[wm] = np.clip(filled[wm], 0, 255).astype(arr.dtype)

    ys, xs = np.nonzero(wm)
    bbox = (int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1))
    return arr, bbox


def _strip_big_watermark(arr: np.ndarray) -> tuple:
    """
    抹掉右下角「豆包AI生成」这类**白色大字**水印（深底白字，与 _strip_watermark 的浅底小字相反）。
    判据：右下角 21%×6% 区域内，高亮(mx>118) + 低饱和(sat<70) 的像素 = 文字笔画。
    抹法：整块 bbox 用其**正上方等高条带**平移填充 —— 水印都压在同款屋顶/地面上，
    上方条带纹理连续，平移后无接缝、不会留下文字残影（逐像素邻域填充对大字会留暗边）。
    """
    h, w = arr.shape[:2]
    x0, y0 = int(w * 0.79), int(h * 0.94)
    mx = arr.max(axis=2).astype(np.int16)
    sat = mx - arr.min(axis=2).astype(np.int16)
    wm = np.zeros((h, w), dtype=bool)
    sub = (slice(y0, h), slice(x0, w))
    wm[sub] = (mx[sub] > 118) & (sat[sub] < 70)
    if wm.sum() < 30:           # 没命中 → 不是这类水印
        return arr, None
    ys, xs = np.nonzero(wm)
    bx0, by0, bx1, by1 = int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1)
    band = by1 - by0
    src_y0 = max(0, by0 - band)
    tile = arr[src_y0:by0, bx0:bx1]
    if tile.shape[0] < band:     # 上方不够高 → 从更上面多取再截
        tile = arr[0:band, bx0:bx1]
    arr[by0:by1, bx0:bx1] = tile[:band]
    return arr, (bx0, by0, bx1, by1)


def _flood_key(arr: np.ndarray, bg: np.ndarray, tol: int) -> np.ndarray:
    """
    从四边向内 flood fill 背景色（容差 tol）→ 布尔 mask（True = 背景）。
    ★ 用 BFS 而不是全图阈值：主体内部若出现同色区域（不会，但保险）不会被误抠。
    """
    h, w = arr.shape[:2]
    bgv = bg.astype(np.int16)
    flat = arr.reshape(-1, 3).astype(np.int16)
    close = (np.abs(flat - bgv).sum(axis=1) <= tol)
    visited = np.zeros(h * w, dtype=bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            i = y * w + x
            if close[i] and not visited[i]:
                visited[i] = True
                q.append(i)
    for y in range(h):
        for x in (0, w - 1):
            i = y * w + x
            if close[i] and not visited[i]:
                visited[i] = True
                q.append(i)
    while q:
        i = q.popleft()
        x, y = i % w, i // w
        if x > 0:
            j = i - 1
            if close[j] and not visited[j]:
                visited[j] = True
                q.append(j)
        if x < w - 1:
            j = i + 1
            if close[j] and not visited[j]:
                visited[j] = True
                q.append(j)
        if y > 0:
            j = i - w
            if close[j] and not visited[j]:
                visited[j] = True
                q.append(j)
        if y < h - 1:
            j = i + w
            if close[j] and not visited[j]:
                visited[j] = True
                q.append(j)
    return visited.reshape(h, w)


def _remove_small_islands(alpha: np.ndarray, min_ratio: float = 0.012) -> np.ndarray:
    """
    去掉零散小岛：水印笔画抹掉后，那块背景会变成**孤立连通块**（不与画面边缘连通），
    flood fill 抠不到 → 残留成一块半透明的方斑。保留最大块 + 面积占比达标的块。
    """
    h, w = alpha.shape
    solid = alpha > 8
    seen = np.zeros((h, w), dtype=bool)
    comps = []
    for y in range(h):
        for x in range(w):
            if not solid[y, x] or seen[y, x]:
                continue
            q = deque([(y, x)])
            seen[y, x] = True
            cells = []
            while q:
                cy, cx = q.popleft()
                cells.append((cy, cx))
                for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                    if 0 <= ny < h and 0 <= nx < w and solid[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        q.append((ny, nx))
            comps.append(cells)
    if not comps:
        return alpha
    comps.sort(key=len, reverse=True)
    biggest = len(comps[0])
    out = alpha.copy()
    for cells in comps:
        if len(cells) >= max(64, int(biggest * min_ratio)):
            continue
        for (cy, cx) in cells:
            out[cy, cx] = 0
    return out


def process_portrait(name: str):
    src = os.path.join(ART_DIR, name + ".png")
    if not os.path.exists(src):
        print("[art] 缺少形象图：%s" % src)
        return False
    im = Image.open(src).convert("RGB")
    # ★ copy()：np.asarray 返回的是只读视图，改像素前必须复制
    arr = np.asarray(im, dtype=np.uint8).copy()
    bg = _bg_color(arr)

    # ① 去水印
    arr, wm = _strip_watermark(arr, bg)
    print("[art] %-18s 水印 bbox=%s" % (name, wm))

    # ② 抠背景（容差：青绿底被 AI 画得有点渐变，放宽到 90）
    bgmask = _flood_key(arr, bg, 90)
    rgba = np.zeros((arr.shape[0], arr.shape[1], 4), dtype=np.uint8)
    rgba[:, :, :3] = arr
    rgba[:, :, 3] = np.where(bgmask, 0, 255).astype(np.uint8)

    # ③ 边缘羽化（1px 半透明，避免锯齿）
    a = rgba[:, :, 3]
    soft = a.astype(np.int16)
    inner = soft.copy()
    for _ in range(2):
        edge = np.zeros_like(inner)
        edge[1:-1, 1:-1] = np.minimum.reduce([
            inner[:-2, 1:-1], inner[2:, 1:-1], inner[1:-1, :-2], inner[1:-1, 2:],
        ])
        inner = np.minimum(inner, edge + 255)
    # 半透明羽化：alpha 在 0 与 255 之间的过渡带 → 用距离近似
    dist = _flood_key(np.asarray(Image.fromarray(rgba[:, :, :3]).convert("RGB")), bg, 90)
    soft = np.where(dist, 0, 255).astype(np.int16)
    # 模糊一次得到过渡带
    soft_img = Image.fromarray(soft.astype(np.uint8), "L").filter(__import__("PIL.ImageFilter", fromlist=["ImageFilter"]).GaussianBlur(0.8))
    soft = np.asarray(soft_img, dtype=np.int16)
    rgba[:, :, 3] = np.clip(soft, 0, 255).astype(np.uint8)

    # ④ 去掉水印残留的孤立小岛，再裁剪到内容包围盒
    rgba[:, :, 3] = _remove_small_islands(rgba[:, :, 3]).astype(np.uint8)
    ys, xs = np.nonzero(rgba[:, :, 3] > 8)
    if len(ys) == 0:
        print("[art] %s 抠图失败（无内容）" % name)
        return False
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    out = Image.fromarray(rgba, "RGBA").crop((x0, y0, x1, y1))

    # ⑤ 缩放到统一高度
    w, h = out.size
    nw = max(1, int(round(w * PORTRAIT_H / h)))
    out = out.resize((nw, PORTRAIT_H), Image.LANCZOS)

    dst = os.path.join(ENT_DIR, name + ".png")
    out.save(dst)
    print("[art] %-18s %dx%d → %s  (%dx%d, %d bytes)" % (
        name, w, h, os.path.relpath(dst, ROOT).replace("\\", "/"), out.width, out.height,
        os.path.getsize(dst)))
    return True


def main():
    os.makedirs(ART_DIR, exist_ok=True)
    os.makedirs(ENT_DIR, exist_ok=True)
    ok = make_base()
    for n in ("bride-boss", "mob-paper-boy", "mob-lantern-hag", "mob-paper-horse",
              "npc-watchman", "npc-matchmaker"):
        ok = process_portrait(n) and ok
    print("\n完成。" if ok else "\n部分资源缺失，见上方提示。")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
