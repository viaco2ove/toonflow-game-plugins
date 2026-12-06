"""
路段兜底拼装桥（convoy-doomsday 路段地形查看器）
================================================
用游戏内同一份拼装器 plugins/convoy-doomsday/vue/src/convoy/segmentMap.ts
（buildSegmentTiled）离线产出路段 Tiled JSON —— 与游戏内「确定性兜底拼装」逐格一致。

为什么走 Node 而不是翻译成 Python：拼装器带 mulberry32 随机数与 Math.imul 位运算，
逐行移植极易出现「差一格」的漂移；直接执行源码才是真正的同代码同结果。

流程：esbuild 把 segment_cli.mjs（+ segmentMap.ts）打成单文件 ESM → node 执行。
      spec 从 stdin 进（UTF-8，避开 Windows argv 中文编码坑），结果从 stdout 出。
      源文件比产物新时自动重编译 —— segmentMap.ts 改了，查看器自动跟上。
"""
import copy
import json
import os
import shutil
import subprocess
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Optional

import logger

# segment_cli.mjs 里 import 的占位包名 → 打包时指到游戏内 segmentMap.ts
ALIAS = "@convoy-segment-map"
ESBUILD_TIMEOUT_S = 60
NODE_TIMEOUT_S = 30
RESULT_CACHE_MAX = 64

# 进程内结果缓存：同 spec（同段同 seed）直接命中，左侧来回切地形不重复起 Node
_result_cache: "OrderedDict[str, dict]" = OrderedDict()


class AssemblerError(RuntimeError):
    """拼装器不可用 / 执行失败（message 面向编辑器用户，直接可读）"""


def default_cache_dir() -> Path:
    """编译产物目录：<仓库根>/.cache/convoy-terrain/build（可用环境变量 CONVOY_TERRAIN_CACHE_DIR 覆盖）"""
    override = os.environ.get("CONVOY_TERRAIN_CACHE_DIR")
    if override:
        return Path(override) / "build"
    repo_root = Path(__file__).resolve().parents[6]
    return repo_root / ".cache" / "convoy-terrain" / "build"


def _run(cmd, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", **kwargs
    )


def ensure_bundle(plugin_root: Path, cache_dir: Path) -> Path:
    """保证编译产物是最新的；返回 bundle 路径。源文件（segmentMap / terrainCompose / terrainMaterials / CLI）更新后自动重编。"""
    convoy_dir = plugin_root / "vue" / "src" / "convoy"
    srcs = [convoy_dir / "segmentMap.ts", convoy_dir / "terrainCompose.ts", convoy_dir / "terrainMaterials.ts"]
    cli = Path(__file__).with_name("segment_cli.mjs")
    bundle = cache_dir / "segment_cli.bundle.mjs"
    missing = [str(p) for p in srcs if not p.exists()]
    if missing:
        raise AssemblerError(f"游戏内编译器源缺失：{missing}")
    newest = max([p.stat().st_mtime for p in srcs] + [cli.stat().st_mtime])
    if bundle.exists() and bundle.stat().st_mtime >= newest:
        return bundle

    esbuild_exe = plugin_root / "vue" / "node_modules" / "@esbuild" / "win32-x64" / "esbuild.exe"
    esbuild_js = plugin_root / "vue" / "node_modules" / "esbuild" / "bin" / "esbuild"
    if esbuild_exe.exists():
        cmd = [str(esbuild_exe)]
    elif esbuild_js.exists():
        node = shutil.which("node")
        if not node:
            raise AssemblerError("找不到 node（需要 Node 18+，并确保在 PATH 里）")
        cmd = [node, str(esbuild_js)]
    else:
        raise AssemblerError(
            "找不到 esbuild：请先在 plugins/convoy-doomsday/vue 下执行 npm install"
        )

    cache_dir.mkdir(parents=True, exist_ok=True)
    # 先写临时文件再原子改名：并发请求不会读到半个产物
    tmp = cache_dir / f"segment_cli.{os.getpid()}.{threading.get_ident()}.tmp.mjs"
    try:
        proc = _run(
            [*cmd, str(cli), "--bundle", "--format=esm", "--platform=node",
             f"--alias:{ALIAS}={srcs[0]}",
             f"--alias:@convoy-terrain-compose={srcs[1]}",
             f"--alias:@convoy-terrain-materials={srcs[2]}",
             f"--outfile={tmp}"],
            timeout=ESBUILD_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        raise AssemblerError("esbuild 编译超时")
    if proc.returncode != 0 or not tmp.exists():
        detail = (proc.stderr or proc.stdout or "无输出").strip()[:400]
        raise AssemblerError(f"segmentMap.ts 编译失败：{detail}")
    os.replace(tmp, bundle)
    logger.info(f"[convoy-terrain] 已重新编译路段拼装器 → {bundle}")
    return bundle


def default_blueprint(plugin_root: Path, cache_dir: Optional[Path], *, terrain_id: str,
                      meta: Optional[dict] = None, seed: int = 1) -> dict:
    """默认设计单（游戏内 L0 同一份 defaultBlueprint，经桥执行保证零漂移）。"""
    bundle = ensure_bundle(plugin_root, cache_dir or default_cache_dir())
    node = shutil.which("node")
    if not node:
        raise AssemblerError("找不到 node（需要 Node 18+，并确保在 PATH 里）")
    payload = {"op": "default", "terrainId": terrain_id, "meta": meta or {}, "seed": seed}
    try:
        proc = _run([node, str(bundle)], input=json.dumps(payload, ensure_ascii=False), timeout=NODE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise AssemblerError("默认设计单生成超时（node segment_cli）")
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "无输出").strip()[:400]
        raise AssemblerError(f"默认设计单生成失败：{detail}")
    try:
        return json.loads(proc.stdout or "{}")
    except ValueError as e:
        raise AssemblerError(f"默认设计单输出不是 JSON：{e}")


def compose_blueprint(plugin_root: Path, cache_dir: Optional[Path], *, blueprint: dict, palette: dict,
                      width: int, height: int, seed: int, meta: Optional[dict] = None,
                      kinds: Optional[list] = None, tiles: Optional[dict] = None,
                      material_b: Optional[dict] = None) -> dict:
    """设计单 → 图块层（走游戏内同一份 terrainCompose.ts / terrainMaterials.ts）。
    material_b 非空时走 B 包（样例插画纹理池，返回附带 tileset）。
    返回 { bad, ground, props, blocked, anchors, landmarks, tileset }；bad 非空 = 设计单不合规。"""
    bundle = ensure_bundle(plugin_root, cache_dir or default_cache_dir())
    node = shutil.which("node")
    if not node:
        raise AssemblerError("找不到 node（需要 Node 18+，并确保在 PATH 里）")
    payload = {"op": "compose", "blueprint": blueprint, "palette": palette, "width": width,
               "height": height, "seed": seed, "meta": meta or {}, "kinds": kinds or [],
               "tiles": tiles or None, "materialB": material_b or None}
    try:
        proc = _run([node, str(bundle)], input=json.dumps(payload, ensure_ascii=False), timeout=NODE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise AssemblerError("设计单编译超时（node segment_cli）")
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "无输出").strip()[:400]
        raise AssemblerError(f"设计单编译失败：{detail}")
    try:
        return json.loads(proc.stdout or "{}")
    except ValueError as e:
        raise AssemblerError(f"设计单编译输出不是 JSON：{e}")


def build_fallback(plugin_root: Path, cache_dir: Optional[Path], spec: dict) -> dict:
    """
    与游戏内 buildSegmentTiled(spec) 同代码同结果。
    返回 { levelName, tiled, width, height, chests, spec }（每次返回深拷贝，调用方可随意改）。
    """
    key = json.dumps(spec, sort_keys=True, ensure_ascii=False)
    hit = _result_cache.get(key)
    if hit is not None:
        _result_cache.move_to_end(key)
        return copy.deepcopy(hit)

    bundle = ensure_bundle(plugin_root, cache_dir or default_cache_dir())
    node = shutil.which("node")
    if not node:
        raise AssemblerError("找不到 node（需要 Node 18+，并确保在 PATH 里）")
    try:
        proc = _run([node, str(bundle)], input=json.dumps(spec, ensure_ascii=False), timeout=NODE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise AssemblerError("路段拼装超时（node segment_cli）")

    out = (proc.stdout or "").strip()
    if proc.returncode != 0 or not out:
        detail = (proc.stderr or proc.stdout or "无输出").strip()[:400]
        raise AssemblerError(f"路段拼装失败：{detail}")
    try:
        data = json.loads(out.splitlines()[-1])
    except ValueError as e:
        raise AssemblerError(f"路段拼装输出解析失败：{e}")
    if data.get("error"):
        raise AssemblerError(str(data["error"]))

    _result_cache[key] = data
    while len(_result_cache) > RESULT_CACHE_MAX:
        _result_cache.popitem(last=False)
    return copy.deepcopy(data)
