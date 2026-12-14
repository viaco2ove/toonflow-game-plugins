"""
路段地形清单 / 参考地形（convoy-doomsday 专属）
================================================
数据源：地图集 maps/terrain/ 子目录下的 terrain-list.json + terrain.<id>.json
（2026-12-05 从 maps/ 顶层移入：它们不是 Tiled 地图而是给「地形生成 agent」的说明书，
混在 maps/ 顶层会让地图列表混入 5 个非地图条目）。

本模块只做读文件 + 三件事：
  1) classify_maps_entry：让地图集列表能把地形文件和真正的地图区分开；
  2) list_terrains / find_terrain：地形清单与参考地形内容；
  3) pick_terrain：按路段 meta（type / weather）挑参考地形 ——
     逐行对应游戏内 vue/src/convoy/convoySegment.ts 的 loadTerrainRef()，规则改动请两边同步。
"""
import json
from pathlib import Path
from typing import List, Optional, Tuple

from .jscompat import js_falsy, js_string

TERRAIN_LIST_FILE = "terrain-list.json"
TERRAIN_PREFIX = "terrain."
TERRAIN_SUBDIR = "terrain"          # maps/ 下存放地形说明文件的子目录

# ★ 副本（2026-12-14 副本设计.详细.md）：maps/dungeon/ 放**预制副本地图**（真 Tiled 地图，
#   可编辑），maps/dungeon/index.json 是**副本清单**（不是地图，别当地图编辑/删除）。
DUNGEON_SUBDIR = "dungeon"
DUNGEON_LIST_FILE = "index.json"

# maps/（含 maps/terrain/、maps/dungeon/）目录下条目的类型（地图集列表用）
KIND_MAP = "map"
KIND_TERRAIN_LIST = "terrain-list"
KIND_TERRAIN = "terrain"
KIND_DUNGEON_LIST = "dungeon-list"

# 清单全不命中时的兜底地形 id（= loadTerrainRef 里的 grassland）
DEFAULT_TERRAIN_ID = "grassland"


def read_json(path: Path):
    """读 JSON。容忍 BOM（Windows 工具写出的文件常带）；文件缺失 / 损坏返回 None。"""
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


def is_tiled_map(doc) -> bool:
    """真地图的判据：有 layers 数组（哪怕叫 terrain.xxx.json 也按地图对待，名字不抢内容）。"""
    return isinstance(doc, dict) and isinstance(doc.get("layers"), list)


def classify_maps_entry(file: Path, doc=None) -> str:
    """maps/（含 maps/terrain/、maps/dungeon/）下一个 json 文件是「地图 / 地形清单 / 参考地形 / 副本清单」。"""
    name = file.name
    # ★ 副本清单（maps/dungeon/index.json）：是清单不是地图 → 不进地图列表、也不许被覆盖/删除
    if name == DUNGEON_LIST_FILE and file.parent.name == DUNGEON_SUBDIR:
        return KIND_DUNGEON_LIST
    if name == TERRAIN_LIST_FILE:
        return KIND_MAP if is_tiled_map(doc) else KIND_TERRAIN_LIST
    if name.startswith(TERRAIN_PREFIX) and name.endswith(".json"):
        return KIND_MAP if is_tiled_map(doc) else KIND_TERRAIN
    return KIND_MAP


def terrain_dir(coll_dir: Path) -> Path:
    """地图集的地形说明目录：maps/terrain/。"""
    return coll_dir / "maps" / TERRAIN_SUBDIR


def load_terrain_list(coll_dir: Path) -> Optional[dict]:
    """maps/terrain/terrain-list.json；缺失 / 结构不对返回 None（说明这个地图集不是车队地形地图集）。
    兼容旧布局：顶层 maps/terrain-list.json 还在时照常读（过渡期两处并存也能用）。"""
    doc = read_json(terrain_dir(coll_dir) / TERRAIN_LIST_FILE)
    if doc is None:
        doc = read_json(coll_dir / "maps" / TERRAIN_LIST_FILE)
    if not isinstance(doc, dict) or not isinstance(doc.get("terrains"), list):
        return None
    return doc


def _safe_ref_file(ref_file: str) -> bool:
    return bool(ref_file) and "/" not in ref_file and "\\" not in ref_file and ".." not in ref_file


def load_terrain_ref(coll_dir: Path, ref_file: str) -> Optional[dict]:
    """读某个参考地形（maps/terrain/<refFile>；兼容旧布局 maps/<refFile>）。"""
    if not _safe_ref_file(ref_file):
        return None
    ref = read_json(terrain_dir(coll_dir) / ref_file)
    if ref is None:
        ref = read_json(coll_dir / "maps" / ref_file)
    return ref if isinstance(ref, dict) else None


def list_terrains(coll_dir: Path) -> List[dict]:
    """清单里的全部地形；每项带上参考地形内容（ref，读不到为 None）。"""
    doc = load_terrain_list(coll_dir)
    if not doc:
        return []
    out: List[dict] = []
    for t in doc.get("terrains") or []:
        if not isinstance(t, dict) or not t.get("id") or not t.get("refFile"):
            continue
        out.append({**t, "ref": load_terrain_ref(coll_dir, str(t["refFile"]))})
    return out


def find_terrain(terrains: List[dict], terrain_id: str) -> Optional[dict]:
    tid = str(terrain_id or "")
    return next((t for t in terrains if str(t.get("id")) == tid), None)


def _truthy_str(value) -> str:
    """JS String(spec.type || "")：假值（null / "" / 0 / false / NaN）→ ""。"""
    if js_falsy(value):
        return ""
    return js_string(value)


def _matches(entry: dict, type_: str, weather: str) -> bool:
    match = entry.get("match") if isinstance(entry, dict) else None
    match = match if isinstance(match, dict) else {}
    types_any = match.get("typesAny")
    weather_any = match.get("weatherAny")
    ok_type = not isinstance(types_any, list) or any(js_string(x) in type_ for x in types_any)
    ok_weather = not isinstance(weather_any, list) or any(js_string(x) in weather for x in weather_any)
    has_rule = isinstance(types_any, list) or isinstance(weather_any, list)
    return has_rule and ok_type and ok_weather


def pick_terrain(terrains: List[dict], meta_type, meta_weather) -> Tuple[Optional[dict], str]:
    """
    按路段 meta 命中参考地形（= loadTerrainRef）。
    返回 (地形, 命中方式)：match = 规则命中；default = 全不命中走兜底地形；none = 清单为空。
    """
    type_ = _truthy_str(meta_type)
    weather = _truthy_str(meta_weather)
    hit = next((t for t in terrains if _matches(t, type_, weather)), None)
    if hit is not None:
        return hit, "match"
    default = find_terrain(terrains, DEFAULT_TERRAIN_ID)
    if default is not None:
        return default, "default"
    return (terrains[-1] if terrains else None), ("default" if terrains else "none")
