#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
{{技能名}} — 插件/地图集 PNG 近无损瘦身（量化到 N 色调色板，不改尺寸）

用途：把 32px 网格图集（插画切片）从数百 MB 压到几十 MB。
     ★ 铁律：**只降色、不缩放** —— 缩放会让 32px 网格切片错位，地形全花。

配套 SKILL.md 阶段 2/3 使用：先 --dry 预估，再实跑，最后做尺寸/引用校验。

用法：
  python compress_png.py --root <仓库根> --trees "plugins/<x>,workshops/<y>" [--dry]
                          [--min-kb 200] [--colors 256] [--backup-dir <目录>]

依赖：Pillow、numpy（numpy 可选，仅用于 --check 模式打印画质误差）
"""
import argparse
import io
import os
import shutil
import sys
import time

from PIL import Image

# 这些目录名一律跳过：开发期备份 / 临时 / 预览（不随包分发）
SKIP_DIR_PARTS = {"bak", ".cache", "previews", "node_modules", "__pycache__", ".git"}


def collect(root, min_kb):
    """收集 root 下所有 > min_kb 的 PNG"""
    out = []
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIR_PARTS]
        for fn in files:
            if not fn.lower().endswith(".png"):
                continue
            p = os.path.join(base, fn)
            try:
                if os.path.getsize(p) >= min_kb * 1024:
                    out.append(p)
            except OSError:
                pass
    return out


def backup(path, backup_dir, root):
    """原图备份到 <backup_dir>/<相对仓库根的路径用 __ 展开>"""
    rel = os.path.relpath(path, root).replace(os.sep, "__")
    dst = os.path.join(backup_dir, rel)
    if not os.path.isfile(dst):
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(path, dst)
    return dst


def compress_one(path, colors, backup_dir, root, dry=False, check=False):
    """返回 (原大小, 新大小, 是否改写, 误差信息)"""
    orig = os.path.getsize(path)
    try:
        im = Image.open(path)
        im.load()
    except Exception as e:
        print("  [SKIP] 打不开 %s (%s)" % (os.path.basename(path), e))
        return orig, orig, False, None

    rgba = im.convert("RGBA")
    try:
        n_colors = len(set(rgba.getdata()))
    except Exception:
        n_colors = 10 ** 9

    buf = io.BytesIO()
    mode = None
    if im.mode == "P" or n_colors <= 512:
        # 颜色已很少：量化收益小且有损风险不值 → 只做无损 optimize
        mode = "lossless"
        rgba.save(buf, format="PNG", optimize=True, compress_level=9)
    else:
        mode = "quantize%d" % colors
        # ★ RGBA 只能 FASTOCTREE（MEDIANCUT 会抛 ValueError）
        q = rgba.quantize(colors=colors, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        q.save(buf, format="PNG", optimize=True, compress_level=9)
    new = buf.getvalue()

    if len(new) >= orig:
        return orig, orig, False, None

    err = None
    if check:
        try:
            import numpy as np
            back = Image.open(io.BytesIO(new)).convert("RGBA")
            a = np.asarray(rgba).astype(np.int16)
            b = np.asarray(back).astype(np.int16)
            err = {
                "rgb_mean": float(np.abs(a[:, :, :3] - b[:, :, :3]).mean()),
                "alpha_max": int(np.abs(a[:, :, 3] - b[:, :, 3]).max()),
                "colors_before": n_colors,
            }
        except Exception:
            err = None

    if not dry:
        backup(path, backup_dir, root)
        with open(path, "wb") as f:
            f.write(new)
    return orig, len(new), True, (mode, err)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True, help="仓库根（备份路径按它相对展开）")
    ap.add_argument("--trees", required=True, help="要处理的目录，逗号分隔（相对 --root）")
    ap.add_argument("--min-kb", type=int, default=200, help="只处理 >= 该体积的 PNG（默认 200KB）")
    ap.add_argument("--colors", type=int, default=256, help="量化色彩数（默认 256）")
    ap.add_argument("--backup-dir", default=None, help="原图备份目录（默认 <root>/.cache/asset-compress/orig）")
    ap.add_argument("--dry", action="store_true", help="只预估不改写")
    ap.add_argument("--check", action="store_true", help="输出画质误差（RGB 平均/alpha 最大）")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    backup_dir = args.backup_dir or os.path.join(root, ".cache", "asset-compress", "orig")
    trees = [t.strip() for t in args.trees.split(",") if t.strip()]

    total_old = total_new = 0
    t0 = time.time()
    for t in trees:
        tree = t if os.path.isabs(t) else os.path.join(root, t)
        if not os.path.isdir(tree):
            print("[MISS] %s" % tree)
            continue
        print("== %s" % os.path.relpath(tree, root))
        for p in collect(tree, args.min_kb):
            o, n, changed, info = compress_one(p, args.colors, backup_dir, root, args.dry, args.check)
            total_old += o
            total_new += n
            if changed:
                mode, err = info if info else ("", None)
                extra = ""
                if err:
                    extra = "  RGB误差=%.1f alpha最大=%d (原%d色)" % (
                        err["rgb_mean"], err["alpha_max"], err["colors_before"])
                print("  %-44s %6.2fMB → %6.2fMB (-%.0f%%) %s%s" % (
                    os.path.basename(p), o / 1048576, n / 1048576,
                    (1 - n / o) * 100, mode, extra))

    print("\n合计: %.1fMB → %.1fMB (-%.0f%%) 耗时 %.1fs%s" % (
        total_old / 1048576, total_new / 1048576,
        (1 - total_new / max(1, total_old)) * 100, time.time() - t0,
        "（dry-run，未改写）" if args.dry else ""))
    if not args.dry:
        print("原图备份: %s" % backup_dir)


if __name__ == "__main__":
    main()
