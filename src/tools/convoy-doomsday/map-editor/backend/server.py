"""
地形路段编辑器后端 — FastAPI
=========================

提供地图集目录的 REST API：
  GET  /api/collections                                - 列出 map_design/ 下所有地图集
  GET  /api/collections/{name}                        - 加载地图集元数据（地图列表 + 元信息）
  GET  /api/collections/{name}/maps/{map_name}        - 读取某张地图（Tiled JSON）
  POST /api/collections/{name}/maps/{map_name}        - 保存某张地图（Tiled JSON）
  POST /api/collections/{name}/maps                    - 创建新地图（空白模板）
  DELETE /api/collections/{name}/maps/{map_name}      - 删除地图
  POST /api/collections/{name}/tileset                - tileset.png（直接以二进制流返回）
  GET  /api/collections/{name}/dawnlike              - 编译后的碰撞属性表

  POST /api/collections                               - 创建新地图集目录
  DELETE /api/collections/{name}                      - 删除地图集目录

默认根目录：D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/workshops/convoy-doomsday/map_design/
（可通过环境变量 TFS_MAP_ROOT 覆盖）
"""

import base64
import datetime
import io
import json
import os
import shutil
import sys
from pathlib import Path
from typing import List, Optional

# ───────────────────────── 环境配置（必须先于其它模块加载） ─────────────────────────
# 支持 `python server.py local` / `dev` / `prod`，加载 env/.env.<环境名>
sys.path.insert(0, str(Path(__file__).parent))
import env_loader

# force=True：env_loader 在导入时已按 NODE_ENV 兜底加载过一次，
# 这里用命令行参数重新明确指定环境，保证 `python server.py local` 生效。
env_loader.load_env(force=True)

import logger

# 地图集列表要区分「Tiled 地图 / 参考地形 / 地形清单」（纯函数模块，不依赖本文件）
from convoy_terrain.terrain_ref import (KIND_MAP, KIND_TERRAIN, KIND_TERRAIN_LIST,
                                        KIND_DUNGEON_LIST, DUNGEON_SUBDIR,
                                        classify_maps_entry)

from fastapi import FastAPI, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from PIL import Image

# ───────────────────────── 路径常量 ─────────────────────────
DEFAULT_ROOT = Path(
    "D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/"
    "workshops/convoy-doomsday/map_design"
)
MAP_ROOT = Path(os.environ.get("TFS_MAP_ROOT", str(DEFAULT_ROOT)))

# 素材库根目录（compiled_tileset_32x32 等）：与 map_design 平级
RESOURCE_ROOT = MAP_ROOT.parent / "resource_library" / "convoy-doomsday" / "base"

# 插件 ui/ 目录（预览用：挂载静态文件 + deploy 目标）
PLUGIN_UI_DIR = Path(
    "D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/"
    "plugins/convoy-doomsday/ui"
)
# 插件根目录（dev-host 启动用：vue/ 子目录含 vite.config.ts）
PLUGIN_ROOT = Path(
    "D:/Users/viaco/tools/Toonflow-game/toonflow-game-plugins/"
    "plugins/convoy-doomsday"
)

# ───────────────────────── 应用 ─────────────────────────
app = FastAPI(title="Toonflow Map Editor API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ───────────────────────── 工具 ─────────────────────────
def coll_path(name: str) -> Path:
    """地图集目录绝对路径（安全校验：不允许 .. 等）"""
    if not name or "/" in name or "\\" in name or ".." in name:
        raise HTTPException(400, "invalid collection name")
    return MAP_ROOT / name


def safe_path(base: Path, *parts: str) -> Path:
    """拼接路径并确保在 base 之内"""
    p = (base / Path(*parts)).resolve()
    base_resolved = base.resolve()
    if not str(p).startswith(str(base_resolved)):
        raise HTTPException(400, "path escapes base directory")
    return p


def ensure_collection(name: str) -> Path:
    p = coll_path(name)
    if not p.exists():
        raise HTTPException(404, f"collection not found: {name}")
    if not (p / "maps").exists():
        raise HTTPException(400, f"not a valid map collection (no maps/ subdir): {name}")
    return p


def refuse_dungeon_list_file(map_file: Path, map_name: str, action: str) -> None:
    """保存 / 删除前的防护：maps/dungeon/index.json 是**预制副本清单**（副本设计.详细.md §2.1），
    不是编辑器画出来的地图 —— 覆盖或删掉会直接让插件读不到任何预制副本。"""
    if classify_maps_entry(map_file) == KIND_DUNGEON_LIST:
        raise HTTPException(400, f"「{map_name}」是预制副本清单（maps/dungeon/index.json），不是地图：编辑器不{action}它")


def refuse_terrain_file(map_file: Path, map_name: str, action: str) -> None:
    """保存 / 删除前的防护：maps/（含 maps/terrain/ 子目录）下的路段地形说明文件
    （terrain.*.json、terrain-list.json）是末日车队插件的参考数据，不是编辑器画出来的地图
    —— 覆盖或删掉会直接改坏插件的地形链路。"""
    if classify_maps_entry(map_file) in (KIND_TERRAIN, KIND_TERRAIN_LIST):
        raise HTTPException(400, f"「{map_name}」是末日车队的路段地形文件，不是地图：编辑器不{action}它")


SAMPLE_SUBDIR = "terrain-sample"    # maps/ 下存放「地形样例地图」的子目录（真 Tiled 地图）
DUNGEON_SUBDIR = "dungeon"           # ★ maps/ 下存放「预制副本地图」的子目录（真 Tiled 地图，可编辑）


def resolve_map_file(coll_dir: Path, map_name: str) -> Path:
    """地图名 → maps/ 下的文件。允许 terrain-sample/<name> 子目录形式（样例地图是可编辑的真地图），
    其余带路径分隔符的名字一律拒绝。"""
    if "/" in map_name or "\\" in map_name or ".." in map_name:
        # 允许两种子目录形式（都是「可编辑的真 Tiled 地图」）：
        #   terrain-sample/<name> —— 地形样例地图
        #   dungeon/<name>        —— 预制副本地图（2026-12-14 副本设计.详细.md）
        for sub in (SAMPLE_SUBDIR, DUNGEON_SUBDIR):
            if not map_name.startswith(f"{sub}/"):
                continue
            if "\\" in map_name or ".." in map_name:
                raise HTTPException(400, "invalid map name")
            rest = map_name[len(sub) + 1:]
            if "/" in rest or not rest.strip():
                raise HTTPException(400, "invalid map name")
            return safe_path(coll_dir / "maps" / sub, f"{rest}.json")
        raise HTTPException(400, "invalid map name")
    return safe_path(coll_dir / "maps", f"{map_name}.json")


# ───────────────────────── Schema ─────────────────────────
class CollectionInfo(BaseModel):
    name: str
    path: str
    map_count: int
    terrain_count: int = 0    # ★ maps/terrain/ 下的地形说明文件数（terrain.<id>.json 等），不算真地图
    sample_count: int = 0
    dungeon_count: int = 0     # ★ maps/dungeon/ 下的预制副本地图数（不含 index.json 清单）     # ★ maps/terrain-sample/ 下的地形样例地图数（真 Tiled 地图，可编辑）
    has_story: bool
    has_dawnlike: bool


class MapEntry(BaseModel):
    name: str             # 文件名不含 .json（"mulberryTown"；样例带子目录 "terrain-sample/ruins"）
    display_name: str     # "Mulberry Town"
    size: Optional[List[int]] = None  # [w, h]
    object_count: int = 0
    # ★ maps/ 下条目类型：map = Tiled 地图；terrain = 地形说明；terrain-list = 地形清单；
    #   terrain-sample = 地形样例地图（maps/terrain-sample/<地形id>.json，可编辑的真地图）
    kind: str = "map"
    terrain_id: Optional[str] = None  # 样例地图对应的地形说明 id（terrain-sample 条目专用）


class CollectionDetail(BaseModel):
    name: str
    path: str
    maps: List[MapEntry]
    first_map: Optional[str] = None   # maps/first.map.json 里的 start_map.value
    story: Optional[dict] = None       # story.json 内容


class NewCollectionReq(BaseModel):
    name: str
    display_name: Optional[str] = None


class NewMapReq(BaseModel):
    name: str
    display_name: Optional[str] = None
    width: int = 30
    height: int = 20


# ───────────────────────── 地图集 ─────────────────────────
@app.get("/api/collections")
def list_collections() -> List[CollectionInfo]:
    """列出 map_design/ 下所有地图集"""
    if not MAP_ROOT.exists():
        return []
    out = []
    for entry in sorted(MAP_ROOT.iterdir()):
        if not entry.is_dir():
            continue
        if entry.name.startswith(".") or entry.name == "bak":
            continue
        if not (entry / "maps").exists():
            continue
        entries = [
            f for f in (entry / "maps").iterdir()
            if f.is_file() and f.suffix == ".json" and f.name != "first.map.json"
        ]
        # ★ 2026-12-05 起地形说明文件移入 maps/terrain/ 子目录（不是地图，不该混进地图列表）
        terrain_dir = entry / "maps" / "terrain"
        terrain_entries = list(terrain_dir.glob("*.json")) if terrain_dir.is_dir() else []
        # 地形样例地图（真 Tiled 地图，可编辑）
        sample_dir = entry / "maps" / SAMPLE_SUBDIR
        sample_entries = list(sample_dir.glob("*.json")) if sample_dir.is_dir() else []
        # ★ 预制副本地图（2026-12-14）：maps/dungeon/*.json（不含 index.json 清单）
        dungeon_dir = entry / "maps" / DUNGEON_SUBDIR
        dungeon_entries = [f for f in dungeon_dir.glob("*.json") if f.name != "index.json"] if dungeon_dir.is_dir() else []
        # 每个文件只读一次：map_count 只数真地图，地形清单和参考地形不算「张」
        kinds = [classify_maps_entry(f) for f in entries]
        out.append(CollectionInfo(
            name=entry.name,
            path=str(entry),
            map_count=kinds.count(KIND_MAP),
            # terrain_count 只数参考地形（不含清单本身）；顶层残留的 terrain* 文件忽略
            terrain_count=sum(1 for f in terrain_entries if classify_maps_entry(f) == KIND_TERRAIN),
            sample_count=len(sample_entries),
            dungeon_count=len(dungeon_entries),
            has_story=(entry / "story.json").exists(),
            has_dawnlike=(entry / "compiled_dawnlike.json").exists(),
        ))
    return out


@app.get("/api/collections/{name}")
def get_collection(name: str) -> CollectionDetail:
    """加载地图集详情：地图列表 + 元信息"""
    p = ensure_collection(name)
    maps_dir = p / "maps"
    terrain_dir = maps_dir / "terrain"
    sample_dir = maps_dir / SAMPLE_SUBDIR
    dungeon_dir = maps_dir / DUNGEON_SUBDIR

    def scan_entry(f: Path, subdir: str = "") -> MapEntry:
        map_name = f"{subdir}/{f.stem}" if subdir else f.stem
        # 解析尺寸
        size = None
        obj_count = 0
        display_name = f.stem
        kind = classify_maps_entry(f)
        terrain_id = None
        if subdir == SAMPLE_SUBDIR:
            kind = "terrain-sample"
            terrain_id = f.stem          # 样例文件名 = 对应地形说明的 id（ruins ↔ terrain.ruins.json）
        elif subdir == DUNGEON_SUBDIR:
            # ★ 预制副本地图（真 Tiled 地图，可编辑）；index.json 是副本清单 → kind=dungeon-list
            kind = "dungeon-list" if f.name == "index.json" else "dungeon"
        try:
            # utf-8-sig：手写 / Windows 工具存出的 JSON 可能带 BOM，照常读
            with open(f, "r", encoding="utf-8-sig") as fp:
                data = json.load(fp)
            if kind == "terrain-sample":
                if isinstance(data, dict) and not isinstance(data.get("layers"), list):
                    kind = "map"   # 不是 Tiled 地图 → 当普通残缺文件处理，前端会提示
                n = data.get("name") if isinstance(data, dict) else None
                if isinstance(n, str) and n.strip():
                    display_name = n.strip()
                size = ([data.get("width", 0), data.get("height", 0)] if isinstance(data, dict) else None)
                for layer in (data.get("layers") or []) if isinstance(data, dict) else []:
                    if layer.get("type") == "objectgroup":
                        obj_count += len(layer.get("objects", []))
                return MapEntry(name=map_name, display_name=display_name, size=size,
                                object_count=obj_count, kind=kind, terrain_id=terrain_id)
            kind = classify_maps_entry(f, data)
            if kind == KIND_MAP:
                size = [data.get("width", 0), data.get("height", 0)]
                for layer in data.get("layers", []):
                    if layer.get("type") == "objectgroup":
                        obj_count += len(layer.get("objects", []))
                # 显示名：取地图 name，否则 pascal case（"mulberryTown" -> "Mulberry Town"）
                n = data.get("name")
                if isinstance(n, str) and n.strip() and not n.isdigit():
                    display_name = n
                else:
                    import re
                    display_name = re.sub(r"([A-Z])", r" \1", map_name).strip().title()
            else:
                # ★ 参考地形 / 地形清单不是 Tiled 地图：显示名取文件里的 name，尺寸留空
                n = data.get("name") if isinstance(data, dict) else None
                if isinstance(n, str) and n.strip():
                    display_name = n.strip()
                elif kind == KIND_TERRAIN_LIST:
                    display_name = "路段地形清单"
                elif kind == KIND_DUNGEON_LIST:
                    display_name = "预制副本清单"
        except Exception:
            pass   # 读不出来：按文件名定的 kind 照常登记，前端会提示而不是画黑屏
        return MapEntry(
            name=map_name, display_name=display_name,
            size=size, object_count=obj_count, kind=kind,
        )

    maps: List[MapEntry] = []
    # ① 顶层：真地图（+ 兼容尚未移走的旧地形文件，照常识别）
    for f in sorted(maps_dir.iterdir()):
        if not f.is_file() or f.suffix != ".json" or f.name == "first.map.json":
            continue
        maps.append(scan_entry(f))
    # ② maps/terrain/ 子目录：路段地形说明文件（2026-12-05 从顶层移入，排序排在前方便点选）
    if terrain_dir.is_dir():
        for f in sorted(terrain_dir.glob("*.json")):
            maps.append(scan_entry(f))
    # ③ maps/terrain-sample/ 子目录：地形样例地图（真 Tiled 地图，可编辑）
    if sample_dir.is_dir():
        for f in sorted(sample_dir.glob("*.json")):
            maps.append(scan_entry(f, SAMPLE_SUBDIR))
    # ④ maps/dungeon/ 子目录：预制副本地图（真 Tiled 地图，可编辑）+ 副本清单 index.json
    #    （2026-12-14 副本设计.详细.md §2.1）
    if dungeon_dir.is_dir():
        for f in sorted(dungeon_dir.glob("*.json")):
            maps.append(scan_entry(f, DUNGEON_SUBDIR))

    # first.map.json
    first_map = None
    first_path = p / "maps" / "first.map.json"
    if first_path.exists():
        try:
            with open(first_path, "r", encoding="utf-8") as fp:
                data = json.load(fp)
            raw = data.get("start_map")
            first_map = raw.get("value") if isinstance(raw, dict) else raw
        except Exception:
            pass

    # story.json
    story = None
    story_path = p / "story.json"
    if story_path.exists():
        try:
            with open(story_path, "r", encoding="utf-8") as fp:
                story = json.load(fp)
        except Exception:
            pass

    return CollectionDetail(
        name=name, path=str(p),
        maps=maps, first_map=first_map, story=story,
    )


@app.post("/api/collections")
def create_collection(req: NewCollectionReq) -> dict:
    """新建地图集目录（含 story.json + first.map.json + 一张空白地图）"""
    name = req.name.strip()
    if not name:
        raise HTTPException(400, "name required")
    if "/" in name or "\\" in name or ".." in name:
        raise HTTPException(400, "invalid name")

    p = coll_path(name)
    if p.exists():
        raise HTTPException(409, f"collection already exists: {name}")

    p.mkdir(parents=True, exist_ok=True)
    (p / "maps").mkdir(exist_ok=True)

    # story.json
    with open(p / "story.json", "w", encoding="utf-8") as fp:
        json.dump({
            "storyName": req.display_name or name,
            "sessionId": "",
            "worldId": 0,
        }, fp, ensure_ascii=False, indent=2)

    # first.map.json
    with open(p / "maps" / "first.map.json", "w", encoding="utf-8") as fp:
        json.dump({
            "start_map": {"name": "portalID", "type": "string", "value": req.display_name or name}
        }, fp, ensure_ascii=False, indent=2)

    # 空白地图
    blank = make_blank_map(req.display_name or name, 30, 20)
    with open(p / "maps" / f"{name}.json", "w", encoding="utf-8") as fp:
        json.dump(blank, fp, ensure_ascii=False, indent=2)

    return {"ok": True, "name": name, "path": str(p)}


@app.delete("/api/collections/{name}")
def delete_collection(name: str) -> dict:
    """删除整个地图集目录（危险操作，需要确认）"""
    p = ensure_collection(name)
    shutil.rmtree(p)
    return {"ok": True, "name": name}


# ───────────────────────── 地图 ─────────────────────────
@app.get("/api/collections/{name}/maps/{map_name:path}")
def get_map(name: str, map_name: str):
    """读取地图 Tiled JSON（map_name 允许 terrain-sample/<名称> 子目录形式）"""
    p = ensure_collection(name)
    map_file = resolve_map_file(p, map_name)
    if not map_file.exists():
        raise HTTPException(404, f"map not found: {map_name}")
    with open(map_file, "r", encoding="utf-8") as fp:
        return json.load(fp)


@app.post("/api/collections/{name}/maps/{map_name:path}")
def save_map(name: str, map_name: str, body: dict = Body(...)) -> dict:
    """保存地图 Tiled JSON（map_name 允许 terrain-sample/<名称> 子目录形式）"""
    p = ensure_collection(name)
    map_file = resolve_map_file(p, map_name)
    refuse_terrain_file(map_file, map_name, "覆盖")
    refuse_dungeon_list_file(map_file, map_name, "覆盖")
    # 备份旧版本
    if map_file.exists():
        bak_dir = p / "maps" / "bak" / map_name
        bak_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(map_file, bak_dir / (map_file.name + ".bak"))
    map_file.parent.mkdir(parents=True, exist_ok=True)
    with open(map_file, "w", encoding="utf-8") as fp:
        json.dump(body, fp, ensure_ascii=False, indent=2)
    return {"ok": True, "name": map_name, "size": [body.get("width", 0), body.get("height", 0)]}


@app.post("/api/collections/{name}/maps")
def create_map(name: str, req: NewMapReq) -> dict:
    """创建新地图（空白 Tiled JSON）"""
    p = ensure_collection(name)
    map_name = req.name.strip()
    if not map_name or "/" in map_name or "\\" in map_name or ".." in map_name:
        raise HTTPException(400, "invalid map name")
    map_file = safe_path(p / "maps", f"{map_name}.json")
    if map_file.exists():
        raise HTTPException(409, f"map already exists: {map_name}")
    blank = make_blank_map(req.display_name or map_name, req.width, req.height)
    with open(map_file, "w", encoding="utf-8") as fp:
        json.dump(blank, fp, ensure_ascii=False, indent=2)
    return {"ok": True, "name": map_name, "path": str(map_file)}


@app.delete("/api/collections/{name}/maps/{map_name:path}")
def delete_map(name: str, map_name: str) -> dict:
    """删除地图（移到 bak/；map_name 允许 terrain-sample/<名称> 子目录形式）"""
    p = ensure_collection(name)
    map_file = resolve_map_file(p, map_name)
    refuse_terrain_file(map_file, map_name, "删除")
    refuse_dungeon_list_file(map_file, map_name, "删除")
    if not map_file.exists():
        raise HTTPException(404, f"map not found: {map_name}")
    bak_dir = p / "maps" / "bak" / map_name
    bak_dir.mkdir(parents=True, exist_ok=True)
    shutil.move(str(map_file), str(bak_dir / (map_file.name + ".deleted")))
    return {"ok": True, "name": map_name}


# ───────────────────────── 资源 ─────────────────────────
@app.get("/api/collections/{name}/data-sheets")
def get_data_sheets(name: str):
    """
    解析地图集的 data.xlsx（资源注册表），返回结构化的瓦片族/怪物表。
    sheet 约定（见 expand_data_xlsx.py）：
      Enemies         - id,name,description,hp,... （怪物属性）
      Wall Textures   - id,name,<variant>*n        （数值 = tileId）
      Floor Textures  - 同上
      Decor Textures  - id,name,name_zh,count,used_in_maps,tiles（tiles 逗号分隔 tileId）
    """
    p = ensure_collection(name)
    xlsx = p / "data.xlsx"
    if not xlsx.exists():
        raise HTTPException(404, f"data.xlsx not found in collection: {name}")
    try:
        import openpyxl
        wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    except Exception as e:
        raise HTTPException(500, f"cannot open data.xlsx: {e}")

    sheets: List[dict] = []
    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        rows = list(ws.iter_rows(values_only=True))
        if not rows:
            continue
        hdr = [str(c).strip() if c is not None else "" for c in rows[0]]
        if sheet_name == "Decor Textures":
            # 族表：一行一族，tiles 列逗号分隔 tileId
            fams = []
            for r in rows[1:]:
                fam_id = r[0]
                if fam_id is None or str(fam_id).startswith("="):
                    continue
                tids = []
                for tok in str(r[5] or "").split(","):
                    tok = tok.strip()
                    if tok.isdigit():
                        tids.append(int(tok))
                fams.append({
                    "id": str(fam_id), "name": str(r[1] or fam_id),
                    "name_zh": str(r[2] or ""), "count": len(tids),
                    "used": int(r[4] or 0) if isinstance(r[4], (int, float)) else 0,
                    "tiles": tids,
                })
            sheets.append({"kind": "decor", "name": sheet_name, "families": fams})
        elif sheet_name == "Enemies":
            # 怪物表：id 列可能是公式（缓存丢失时为 None）——跳过空行
            enemies = []
            for r in rows[1:]:
                eid = r[0]
                if eid is None or not str(eid).strip():
                    continue
                def num(i):
                    v = r[i] if i < len(r) else None
                    try: return float(v) if v is not None else None
                    except (TypeError, ValueError): return None
                enemies.append({
                    "id": str(eid), "name": str(r[1] or ""),
                    "hp": num(3), "str": num(5), "def": num(6),
                })
            sheets.append({"kind": "enemies", "name": sheet_name, "enemies": enemies})
        else:
            # Wall/Floor 族表：一行一族，数值列即 tileId 变体
            # 注意 id 列是公式（=UPPER(...)），data_only 读回 None → 用 name 列推导 id
            fams = []
            tilecols = [i for i, h in enumerate(hdr)
                        if h not in ("id", "name", "description") and i >= 2]
            for r in rows[1:]:
                vals = [(hdr[i], int(r[i])) for i in tilecols
                        if i < len(r) and isinstance(r[i], (int, float))]
                if not vals:
                    continue
                name_val = str(r[1] or "").strip()
                id_val = str(r[0] or "").strip()
                fam_id = id_val if id_val and not id_val.startswith("=") \
                    else name_val.upper().replace(" ", "_")
                # 变体名列表（upperLeft/top/center/...），前端 tooltip 用
                fams.append({
                    "id": fam_id, "name": name_val or fam_id, "name_zh": "",
                    "count": len(vals), "used": 0,
                    "tiles": [v for _, v in vals], "variants": vals,
                })
            sheets.append({"kind": "variants", "name": sheet_name, "families": fams})
    wb.close()
    return {"sheets": sheets}


@app.get("/api/collections/{name}/tileset")
def get_tileset(name: str):
    """返回地图集的 compiled_tileset_32x32.png"""
    p = ensure_collection(name)
    for candidate in [
        p / "images" / "compiled_tileset_32x32.png",
        p / "compiled_tileset_32x32.png",
    ]:
        if candidate.exists():
            # ★ 必须 no-cache：图集 PNG 换了内容但 URL 不变，
            #   浏览器会按 etag 启发式缓存住旧图集 → 编辑器画出「瓦片错位/空洞」
            #   （新 gid 在旧图集里是空槽 → 看着像棋盘格）。
            resp = FileResponse(candidate, media_type="image/png")
            resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
            resp.headers["Pragma"] = "no-cache"
            resp.headers["Expires"] = "0"
            return resp
    raise HTTPException(404, "tileset not found")


@app.get("/api/collections/{name}/map-image/{file_path:path}")
def get_map_image(name: str, file_path: str):
    """serve maps/images/ 下的图片（地形样例地图的专属图集：maps/images/terrain-sample/<id>.png）。
    地图 JSON 的 tilesets[0].image 指向这里（前端拼 URL），只读、不许路径逃逸。"""
    p = ensure_collection(name)
    if not file_path or file_path.startswith("/") or ".." in file_path:
        raise HTTPException(400, "invalid image path")
    target = safe_path(p / "maps" / "images", file_path)
    if not target.exists() or not target.is_file():
        raise HTTPException(404, f"image not found: {file_path}")
    resp = FileResponse(target, media_type="image/png" if target.suffix.lower() == ".png" else "image/jpeg")
    # 插画换图重切后同名覆盖 → 禁缓存
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


@app.get("/api/collections/{name}/npc-ex")
def get_npc_ex_manifest(name: str):
    """★ npc_ex（2026-12-07）：故事专属实体清单（entities.json）。无文件 → 空清单（裸故事可用）。"""
    p = ensure_collection(name)
    target = p / "npc_ex" / "entities.json"
    if not target.exists() or not target.is_file():
        return {"version": 1, "entities": []}
    try:
        return json.loads(target.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"entities.json 解析失败: {e}")


@app.get("/api/collections/{name}/npc-ex/{file_path:path}")
def get_npc_ex_file(name: str, file_path: str):
    """★ npc_ex（2026-12-07）：serve 集合根 npc_ex/ 下的实体形象 png（只读、防逃逸）。"""
    p = ensure_collection(name)
    if not file_path or file_path.startswith("/") or ".." in file_path:
        raise HTTPException(400, "invalid npc_ex path")
    target = safe_path(p / "npc_ex", file_path)
    if not target.exists() or not target.is_file():
        raise HTTPException(404, f"npc_ex file not found: {file_path}")
    resp = FileResponse(target, media_type="image/png" if target.suffix.lower() == ".png" else "image/jpeg")
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp


@app.get("/api/collections/{name}/sprites")
def get_sprites(name: str):
    """返回图集里的**人物/怪物动画帧 + 武器/防具/物品/告示牌**清单（用于「换实体形象」下拉框）。

    为什么需要独立端点：
      /dawnlike 端点只保留「有 description 的 tile」（3770 个无描述的 tile 被丢弃），
      而人物动画帧在 compiled_dawnlike.json 里恰好**没有 description**，
      只有 animated / animated_id 两个属性 —— 于是编辑器完全看不到人物贴图。

    实体形象的实际来源是图集 tile id（runtime 约定：object.gid 指向图集，
    entity_type 只决定行为类），所以这里直接给出「可当形象用的 tile id 列表」。

    返回：
      { tilewidth, tileheight, columns, tilecount,
        categories: [ {key, label} ... ],
        sprites: [ { id, animId, category, label } ... ] }
      - id      : 图集 tile id（写入 object.gid 时用 id+firstgid）
      - animId  : walk 动画第二帧（compiled_dawnlike 的 animated_id）
      - category: 'character'（有动画）/ 'weapon' / 'armor' / 'item' / 'sign' / 'furniture' / 'prop'
    """
    p = ensure_collection(name)
    src = p / "compiled_dawnlike.json"
    if not src.exists():
        raise HTTPException(404, "dawnlike not found")
    with open(src, "r", encoding="utf-8") as fp:
        raw = json.load(fp)

    tilewidth = raw.get("tilewidth", 32)
    tileheight = raw.get("tileheight", 32)
    columns = raw.get("columns", 0)
    tilecount = raw.get("tilecount", 0)

    # 加载物品分类表（后端 sprite_catalog.json 为全局默认，地图集可在自己目录下覆盖）
    cata_f = p / "sprite_catalog.json"
    if not cata_f.exists():
        cata_f = Path(__file__).parent / "sprite_catalog.json"
    catalog_doc = json.load(open(cata_f, "r", encoding="utf-8")) if cata_f.exists() else {}
    catalog_cats = catalog_doc.get("categories", [])
    catalog_entries = catalog_doc.get("entries", [])

    sprites = []
    seen = set()

    # 1) 从 catalog 构建区间索引（tile id → {category, label_prefix, n/total}）
    cata_map = {}
    for ent in catalog_entries:
        frm, to = ent.get("from", 0), ent.get("to", 0)
        cat, lbl = ent.get("category", "prop"), ent.get("label", "")
        total = to - frm + 1
        for i, tid in enumerate(range(frm, to + 1)):
            cata_map[tid] = {"category": cat, "label": f"{lbl}{i+1 if total > 1 else ''}"}

    # 2) 人物／怪物动画帧（有 animated 属性）
    for t in raw.get("tiles", []):
        tid = t.get("id")
        if tid is None:
            continue
        props = {p["name"]: p.get("value") for p in t.get("properties", [])}
        animated = props.get("animated", False) is True
        anim_id = props.get("animated_id", 0)
        anim_id = anim_id if isinstance(anim_id, int) and anim_id > 0 else 0
        desc = (props.get("description") or "").strip()

        # 人物：有动画 → category=character
        if animated:
            # walk 动画的「首帧」只取一次：animated_id 指向的是第二帧，第一帧是它自己
            if anim_id and anim_id < tid:
                # 这是别人动画的第二帧 → 跳过（首帧已收录）
                continue
            if tid not in seen:
                seen.add(tid)
                sprites.append({
                    "id": tid,
                    "animId": anim_id,
                    "category": "character",
                    "label": desc or f"#{tid}",
                })

        # 有 description 的静态物：若 catalog 已分类则用 catalog，否则归 prop
        elif desc:
            if tid not in seen:
                seen.add(tid)
                cm = cata_map.get(tid)
                sprites.append({
                    "id": tid,
                    "animId": 0,
                    "category": cm["category"] if cm else "prop",
                    "label": cm["label"] if cm else desc,
                })

    # 3) 只在 catalog 而不在 tiles 里的物品（零散武器／防具／告示牌）：补进
    for tid, cm in cata_map.items():
        if tid not in seen:
            seen.add(tid)
            sprites.append({
                "id": tid,
                "animId": 0,
                "category": cm["category"],
                "label": cm["label"],
            })

    # 排序：人物 → 武器 → 防具 → 物品 → 告示牌 → 家具 → 其他
    ORDER = {"character": 0, "weapon": 1, "armor": 2, "item": 3, "sign": 4, "furniture": 5, "prop": 6}
    sprites.sort(key=lambda s: (ORDER.get(s["category"], 9), s["id"]))

    return {
        "tilewidth": tilewidth,
        "tileheight": tileheight,
        "columns": columns,
        "tilecount": tilecount,
        "categories": catalog_cats,
        "sprites": sprites,
    }


@app.get("/api/collections/{name}/dawnlike")
def get_dawnlike(name: str):
    """返回 compiled_dawnlike.json 编译后的 {tile_id: {category, blocked, ...}}"""
    p = ensure_collection(name)
    src = p / "compiled_dawnlike.json"
    if not src.exists():
        raise HTTPException(404, "dawnlike not found")
    with open(src, "r", encoding="utf-8") as fp:
        raw = json.load(fp)

    # 编译成 {tile_id: {category, blocked, blocks_vision, name, animated, ...}}
    out = {
        "tilewidth": raw.get("tilewidth", 32),
        "tileheight": raw.get("tileheight", 32),
        "image": raw.get("image", ""),
        "tiles": {},
    }
    # description → category 映射（基于 compiled_dawnlike.json 实际 1236 个带描述 tile 统计）
    DESC_TO_CAT = {
        # 地面
        "stone floor": "ground", "dirt": "ground", "wooden floor": "ground",
        "grass": "ground", "carpet": "ground", "cobble stone floor": "ground",
        "wild grass": "ground", "sand": "ground", "snow": "ground",
        # 墙壁
        "stone wall": "wall", "wooden wall": "wall", "mine wall": "wall",
        "dirt wall": "wall", "mossy stone wall": "wall", "rock wall": "wall",
        # 水面
        "water": "water", "sea water": "water", "shallow water": "water",
        # 道路（当前数据里没有，保留扩展位）
        "road": "road", "stone path": "road", "bridge": "road",
        # 装饰
        "sign": "decor", "bones": "decor", "grave": "decor",
        "tree": "decor", "dead tree": "decor", "flowers": "decor",
        "bookcase": "decor", "torch": "decor", "pot": "decor",
        "bar": "decor", "coffin": "decor", "cobwebs": "decor",
        "chair": "decor", "barrel": "decor", "table": "decor",
        "bed": "decor", "crate": "decor", "sleeping bag": "decor",
        "shrub": "decor", "pedestal": "decor", "bloody pedestal": "decor",
        "cabbage": "decor", "mushroom": "decor", "throne": "decor",
        "logs": "decor", "fountain": "decor", "weird sharp object": "decor",
        "flail": "decor", "whip": "decor", "armor": "decor",
        # 建筑/家具
        "fence": "farm",
    }
    for t in raw.get("tiles", []):
        tid = t.get("id")
        if tid is None:
            continue
        props = {p["name"]: p["value"] for p in t.get("properties", [])}
        desc = (props.get("description") or "").lower()
        # ★ 无 description 的 tile（3770 个，多为武器/装备/图标）不进调色板
        if not desc:
            continue
        cat = DESC_TO_CAT.get(desc, "other")
        out["tiles"][str(tid)] = {
            "category": cat,
            "blocked": props.get("blocked", False) is True,
            "blocks_vision": props.get("blocks_vision", False) is True,
            "description": props.get("description", ""),
            "name": desc,
            "animated": props.get("animated", False) is True,
        }
    return out


# ───────────────────────── 工具 ─────────────────────────
def make_blank_map(display_name: str, width: int, height: int) -> dict:
    """生成空白 Tiled JSON 地图（默认全草地 tile）"""
    DEFAULT_TILE = 7865  # 草地
    TILE_SIZE = 32
    data = [DEFAULT_TILE] * (width * height)
    return {
        "width": width,
        "height": height,
        "tilewidth": TILE_SIZE,
        "tileheight": TILE_SIZE,
        "name": display_name,
        "tilesets": [
            {"firstgid": 1, "source": "compiled_dawnlike.json"}
        ],
        "layers": [
            {
                "type": "tilelayer",
                "name": "Ground",
                "data": data,
            },
            {
                "type": "objectgroup",
                "name": "Actors",
                "objects": [
                    {
                        "id": 1,
                        "name": "Player",
                        "x": (width // 2) * TILE_SIZE,
                        "y": (height // 2 + 1) * TILE_SIZE,
                        "properties": [
                            {"name": "entity_type", "value": "PLAYER", "type": "string"}
                        ]
                    }
                ]
            }
        ]
    }


# ───────────────────────── 预览（dev-host 拟真宿主） ─────────────────────────
class PreviewReq(BaseModel):
    map_name: str
    data: dict


# dev server 进程句柄（全局单例：同一地图集复用，切地图集才重启）
_devhost_proc: dict = {"proc": None, "story": None, "started_at": 0.0}


def _entry_js_mtime() -> float:
    """插件 entry.js 修改时间（dev-host 进程 import 它后就缓存，重编必须重启才生效）"""
    try:
        return (PLUGIN_ROOT / "entry.js").stat().st_mtime
    except OSError:
        return 0.0


@app.post("/api/devhost/start")
def devhost_start(name: str) -> dict:
    """
    启动（或复用）插件的 vite dev server（--conn 拟真宿主模式）：
      等价 npm run debug:conn，但 STORY 用当前编辑的地图集：
      cross-env STORY=<name> CONN=1 vite --mode debug
    端口 3000。返回前端可 iframe 的 URL。
    """
    import subprocess
    import sys

    p = ensure_collection(name)

    # ★ 2026-12-12 修「宿主改动不生效」：dev-host 启动时 import entry.js 后**模块缓存**，
    #   同地图集复用进程 → 用户在仓库重编 entry.js（esbuild）后，旧进程永远跑旧宿主
    #   （实测：新加的载具特效/空放/代伤全部无效，前端 vite 热更却是新的 → 症状错位难查）。
    #   复用前对比 entry.js mtime：比进程启动时新 → 杀掉重启，保证预览永远跑最新宿主。
    if (
        _devhost_proc["proc"]
        and _devhost_proc["proc"].poll() is None
        and _devhost_proc["story"] == name
        and _entry_js_mtime() <= _devhost_proc["started_at"]
    ):
        return {"ok": True, "url": "http://localhost:3000/", "reused": True}

    # 旧进程还在但地图集变了（或 entry.js 已重编）→ 杀掉重启
    if _devhost_proc["proc"] and _devhost_proc["proc"].poll() is None:
        _devhost_proc["proc"].kill()
        _devhost_proc["proc"] = None

    vue_dir = PLUGIN_ROOT / "vue"
    if not (vue_dir / "vite.config.ts").exists():
        raise HTTPException(500, f"插件 vue 目录不存在: {vue_dir}")

    env = os.environ.copy()
    env["STORY"] = name          # 地图集名（workshops/.../map_design/<STORY>）
    env["CONN"] = "1"            # 拟真宿主模式（连后端 60002 + 读 workshops 源）
    env.setdefault("BROWSER", "none")  # 不自动开浏览器

    creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    # ★ Windows: npx 是 npx.cmd（不是 .exe），Popen 直接找不到 → shell=True 走 cmd 解析
    proc = subprocess.Popen(
        "npx vite --mode debug --port 3000" if sys.platform == "win32" else ["npx", "vite", "--mode", "debug", "--port", "3000"],
        cwd=str(vue_dir),
        env=env,
        shell=(sys.platform == "win32"),
        creationflags=creationflags,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    _devhost_proc["proc"] = proc
    _devhost_proc["story"] = name
    _devhost_proc["started_at"] = _entry_js_mtime()
    return {"ok": True, "url": "http://localhost:3000/", "reused": False, "pid": proc.pid}


@app.get("/api/devhost/status")
def devhost_status() -> dict:
    """dev server 健康状态（前端轮询等待启动完成）"""
    proc = _devhost_proc["proc"]
    alive = proc is not None and proc.poll() is None
    # vite 起来后 3000 端口可访问
    port_up = False
    if alive:
        import urllib.request
        try:
            urllib.request.urlopen("http://localhost:3000/", timeout=1)
            port_up = True
        except Exception:
            pass
    return {"alive": alive, "port_up": port_up, "story": _devhost_proc["story"]}


@app.post("/api/devhost/stop")
def devhost_stop() -> dict:
    proc = _devhost_proc["proc"]
    if proc and proc.poll() is None:
        proc.kill()
    _devhost_proc["proc"] = None
    _devhost_proc["story"] = None
    return {"ok": True}


# ───────────────────────── 预览（旧：静态 game.html，保留兼容） ─────────────────────────
@app.post("/api/collections/{name}/preview")
def deploy_preview(name: str, req: PreviewReq) -> dict:
    """
    把当前编辑的地图写到地图集的 maps/（已是保存行为），并生成预览说明。
    """
    p = ensure_collection(name)
    if "/" in req.map_name or "\\" in req.map_name or ".." in req.map_name:
        raise HTTPException(400, "invalid map name")
    map_file = safe_path(p / "maps", f"{req.map_name}.json")
    with open(map_file, "w", encoding="utf-8") as fp:
        json.dump(req.data, fp, ensure_ascii=False, indent=2)
    return {"ok": True, "map": req.map_name, "hint": "已写入 maps/，可在游戏中切换到该地图查看"}


@app.get("/api/plugin-ui/{file_path:path}")
def serve_plugin_ui(file_path: str):
    """
    serve 插件 ui/ 目录静态文件（game.html、images/ 等），供预览 iframe 使用。
    只读，不允许路径逃逸。
    """
    target = safe_path(PLUGIN_UI_DIR, file_path)
    if not target.exists() or not target.is_file():
        raise HTTPException(404, f"not found: {file_path}")
    # 常见 MIME
    MIME = {
        ".html": "text/html", ".png": "image/png", ".json": "application/json",
        ".js": "text/javascript", ".css": "text/css", ".gif": "image/gif",
        ".webp": "image/webp", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
    }
    ext = target.suffix.lower()
    resp = FileResponse(target, media_type=MIME.get(ext, "application/octet-stream"))
    # ★ 预览用静态资源（game.html / images/）也会随构建变化 → 禁缓存，
    #   否则改了前端还看到旧版本。
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    resp.headers["Pragma"] = "no-cache"
    resp.headers["Expires"] = "0"
    return resp


# ───────────────────────── Tile Style Change（贴图替换） ─────────────────────────
# 作用域：**当前地图集**（MAP_ROOT/<地图集名>/），而不是全局素材库。
#
# 目录约定（与 /api/collections/{name}/tileset 完全一致）：
#   MAP_ROOT/<coll>/images/compiled_tileset_32x32.png   ← 实际被地图使用的图集
#   MAP_ROOT/<coll>/compiled_dawnlike.json              ← 图集描述（columns/tilewidth/tiles[]）
# 每个地图集都持有自己的一份副本，所以「贴图替换」必须按地图集定位，
# 写错库会污染 resource_library 下的母版，且当前地图看不到任何变化。
#
# 历史包袱：早期版本把 material 解析到 RESOURCE_ROOT（resource_library/.../base/<name>/），
# 那是素材母版目录，与「当前选择的地图集」无关 —— 已废弃，保留常量仅供迁移期参考。
RESOURCE_ROOT = MAP_ROOT.parent / "resource_library" / "convoy-doomsday" / "base"

TILESET_BASENAME = "compiled_tileset_32x32"
DAWNLIKE_JSON = "compiled_dawnlike.json"


def resolve_tileset_target(collection: str) -> tuple[Path, Path, Path]:
    """
    定位某个地图集的图集文件。

    返回 (collection_dir, tileset_png, dawnlike_json)。
    png 优先 images/ 子目录（与 GET /api/collections/{name}/tileset 同源），
    再退回集合根目录，兼容早期扁平结构。
    """
    if not collection or not collection.strip():
        raise HTTPException(400, "缺少地图集名称")
    p = safe_path(MAP_ROOT, collection)
    if not p.is_dir():
        raise HTTPException(404, f"地图集不存在: {collection}")

    png = None
    for candidate in (p / "images" / f"{TILESET_BASENAME}.png", p / f"{TILESET_BASENAME}.png"):
        if candidate.exists():
            png = candidate
            break
    js = p / DAWNLIKE_JSON
    if png is None:
        # 没有图集 png 时退回素材库母版（只读预览，不落盘）
        master = RESOURCE_ROOT / collection / f"{TILESET_BASENAME}.png"
        if not master.exists():
            raise HTTPException(404, f"地图集 {collection} 下未找到 {TILESET_BASENAME}.png")
        png = master
    if not js.exists():
        raise HTTPException(404, f"地图集 {collection} 下未找到 {DAWNLIKE_JSON}")
    return p, png, js


@app.get("/api/tile-style/materials")
def list_materials() -> List[dict]:
    """
    列出**地图集**（而非素材库）。贴图替换的作用域就是当前选择的地图集，
    每个地图集持有自己的 compiled_tileset_32x32.png + compiled_dawnlike.json。
    """
    if not MAP_ROOT.exists():
        return []
    out = []
    for entry in sorted(MAP_ROOT.iterdir()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        has_png = any(
            (entry / sub / f"{TILESET_BASENAME}.png").exists()
            for sub in ("images", ".")
        )
        if not has_png or not (entry / DAWNLIKE_JSON).exists():
            continue
        out.append({
            "name": entry.name,
            "tileset": TILESET_BASENAME,
            "png": f"{entry.name}/images/{TILESET_BASENAME}.png",
            "json": f"{entry.name}/{DAWNLIKE_JSON}",
            "source": "collection",
        })
    return out


@app.get("/api/tile-style/materials/{name}/meta")
def get_material_meta(name: str):
    """返回该地图集的 compiled_dawnlike.json（含 columns / tilewidth / tiles[]）"""
    _, _, js = resolve_tileset_target(name)
    with open(js, "r", encoding="utf-8") as fp:
        return json.load(fp)


@app.get("/api/tile-style/materials/{name}/tileset")
def get_material_tileset(name: str):
    """返回该地图集实际使用的 compiled_tileset_32x32.png"""
    _, png, _ = resolve_tileset_target(name)
    # ★ 同上：图集内容会变（贴图替换），URL 固定 → 必须禁止缓存
    resp = FileResponse(png, media_type="image/png")
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    resp.headers["Pragma"] = "no-cache"
    resp.headers["Expires"] = "0"
    return resp


class OverrideReq(BaseModel):
    material: str                # 地图集名（collection name）
    tileId: int
    image_base64: str          # data URL 或裸 base64（32×32 透明 PNG）
    prompt: str = ""
    model: str = ""


@app.post("/api/tile-style/override")
def save_override(req: OverrideReq) -> dict:
    """
    把新生成的 32×32 透明 PNG 贴回**当前地图集**的 compiled_tileset_32x32.png 对应坐标，
    并写 styleOverrides 到该地图集的 compiled_dawnlike.json（只存引用路径，不塞 base64）。
    """
    coll_dir, png, js = resolve_tileset_target(req.material)

    # 解析 base64
    b64 = req.image_base64
    if "," in b64:
        b64 = b64.split(",", 1)[1]
    try:
        img_bytes = base64.b64decode(b64)
        new_tile = Image.open(io.BytesIO(img_bytes)).convert("RGBA")
    except Exception as e:
        raise HTTPException(400, f"图片解析失败: {e}")

    with open(js, "r", encoding="utf-8") as fp:
        meta = json.load(fp)
    cols = int(meta.get("columns", meta.get("imagewidth", 3840) // 32))
    tw = int(meta.get("tilewidth", 32))
    th = int(meta.get("tileheight", 32))

    col = req.tileId % cols
    row = req.tileId // cols

    # 备份：原图集整体备份（首次覆盖时）+ 该格原始像素（首次覆盖该格时，用于单格重置）
    bak_dir = coll_dir / "bak"
    bak_png = bak_dir / f"{TILESET_BASENAME}.png.bak"
    if not bak_png.exists():
        bak_dir.mkdir(exist_ok=True)
        shutil.copy2(png, bak_png)

    originals_dir = coll_dir / "overrides" / "originals"
    originals_dir.mkdir(parents=True, exist_ok=True)
    original_tile_path = originals_dir / f"{req.tileId}.png"
    if not original_tile_path.exists():
        # 首次覆盖该格：把当前（原始）像素存下来，供「重置」恢复
        base_img = Image.open(png).convert("RGBA")
        orig_tile = base_img.crop((col * tw, row * th, (col + 1) * tw, (row + 1) * th))
        orig_tile.save(original_tile_path)

    # 贴回图集：该格整体替换为新图（alpha_composite 到透明底，
    # 不用 paste+mask —— 那是 alpha 混合，会让旧像素透出形成叠加）
    base = Image.open(png).convert("RGBA")
    resized = new_tile.resize((tw, th), Image.LANCZOS)
    region = base.crop((col * tw, row * th, (col + 1) * tw, (row + 1) * th))
    composited = Image.alpha_composite(region, resized)
    base.paste(composited, (col * tw, row * th))
    base.save(png)

    # 落盘单格覆盖图 + 更新 json
    overrides_dir = coll_dir / "overrides"
    overrides_dir.mkdir(exist_ok=True)
    tile_path = overrides_dir / f"{req.tileId}.png"
    new_tile.save(tile_path)

    meta.setdefault("styleOverrides", {})[str(req.tileId)] = {
        "overridePng": f"overrides/{req.tileId}.png",
        "prompt": req.prompt,
        "model": req.model,
        "createdAt": datetime.datetime.utcnow().isoformat() + "Z",
    }
    with open(js, "w", encoding="utf-8") as fp:
        json.dump(meta, fp, ensure_ascii=False, indent=2)

    logger.info(
        f"[tile-style] 地图集「{req.material}」tile #{req.tileId} "
        f"(col={col},row={row}) 已落盘 → {png}"
    )
    return {
        "ok": True,
        "collection": req.material,
        "tileId": req.tileId,
        "col": col,
        "row": row,
        "png": str(png),
        "json": str(js),
        "overridePng": str(tile_path),
    }


class ResetReq(BaseModel):
    material: str                # 地图集名
    tileId: int


@app.post("/api/tile-style/reset")
def reset_tile(req: ResetReq) -> dict:
    """
    重置某格到覆盖前的原始像素：
      1. 从 overrides/originals/<tileId>.png 读回原始 32×32（首次覆盖时已存档）
      2. 清空该格并贴回原始像素（替换而非叠加）
      3. 从 json.styleOverrides 删除该条
      4. 删除 overrides/<tileId>.png 覆盖图（originals 保留，供重复重置）
    """
    coll_dir, png, js = resolve_tileset_target(req.material)

    with open(js, "r", encoding="utf-8") as fp:
        meta = json.load(fp)
    cols = int(meta.get("columns", meta.get("imagewidth", 3840) // 32))
    tw = int(meta.get("tilewidth", 32))
    th = int(meta.get("tileheight", 32))

    original_tile_path = coll_dir / "overrides" / "originals" / f"{req.tileId}.png"
    if not original_tile_path.exists():
        raise HTTPException(404, f"tile #{req.tileId} 没有覆盖记录（originals 未存档），无需重置")

    col = req.tileId % cols
    row = req.tileId // cols

    original_tile = Image.open(original_tile_path).convert("RGBA").resize((tw, th), Image.LANCZOS)

    base = Image.open(png).convert("RGBA")
    # 该格整体替换为存档的原始像素（paste 不带 mask，不混合）
    base.paste(original_tile, (col * tw, row * th))
    base.save(png)

    # 从 json 删除该条覆盖记录
    overrides = meta.get("styleOverrides") or {}
    removed = overrides.pop(str(req.tileId), None)
    if removed is not None:
        meta["styleOverrides"] = overrides
        with open(js, "w", encoding="utf-8") as fp:
            json.dump(meta, fp, ensure_ascii=False, indent=2)

    # 删除覆盖图（原始像素存档保留，重复「替换→重置」仍有据可依）
    override_png = coll_dir / "overrides" / f"{req.tileId}.png"
    try:
        override_png.unlink(missing_ok=True)
    except OSError:
        pass

    logger.info(f"[tile-style] 地图集「{req.material}」tile #{req.tileId} (col={col},row={row}) 已重置")
    return {
        "ok": True,
        "collection": req.material,
        "tileId": req.tileId,
        "col": col,
        "row": row,
        "hadOverride": removed is not None,
        "png": str(png),
    }


# ───────────────────────── AI 模型配置（复刻 app t_config + 槽位绑定） ─────────────────────────
# 配置存本地 SQLite（ai_store.py），接口契约对齐 app 的 /setting/* 与 /other/testImage。
import ai_store
import ai_clients

# 厂商可选项（镜像 app getAiModelList）
MANUFACTURERS = ["openai", "other", "volcengine", "doubao", "gemini", "siliconflow",
                 "deepseek", "qwen", "zhipu", "anthropic", "lmstudio", "minimax",
                 # 本地背景分离模型（镜像 app 的 local_birefnet / local_modnet）
                 "local_birefnet", "local_modnet"]
MODEL_TYPES = ["text", "image", "voice", "video"]


class AiModelReq(BaseModel):
    type: str                                   # text | image | voice | video
    manufacturer: str
    model: str = ""
    baseUrl: str = ""
    apiKey: str = ""
    modelType: str = ""
    inputPricePer1M: Optional[float] = None
    outputPricePer1M: Optional[float] = None
    cacheReadPricePer1M: Optional[float] = None
    currency: str = "CNY"
    reasoningEffort: Optional[str] = None
    temperature: Optional[float] = None
    topP: Optional[float] = None
    remark: str = ""


class AiBindingReq(BaseModel):
    slot: str
    configId: int = None


class AiTestReq(BaseModel):
    type: str = "image"
    manufacturer: str = "openai"
    model: str = ""
    baseUrl: str = ""
    apiKey: str = ""
    reasoningEffort: Optional[str] = None   # 对齐模型设置表单字段名（原先这里缺字段，测试连通一直 502）
    prompt: str = "a red apple on white background"
    size: str = "1K"
    ref_images: List[str] = []


@app.get("/api/ai/models")
def api_list_models(type: str = None):
    return ai_store.list_models(type)


@app.post("/api/ai/models")
def api_add_model(req: AiModelReq):
    if req.type not in MODEL_TYPES:
        raise HTTPException(400, f"type 必须为 {MODEL_TYPES}")
    if not req.manufacturer:
        raise HTTPException(400, "manufacturer 必填")
    data = req.model_dump()
    new_id = ai_store.add_model(data)
    return {"id": new_id, **ai_store.get_model(new_id)}


@app.put("/api/ai/models/{model_id}")
def api_update_model(model_id: int, req: AiModelReq):
    if not ai_store.get_model(model_id):
        raise HTTPException(404, "model not found")
    ai_store.update_model(model_id, req.model_dump())
    return ai_store.get_model(model_id)


@app.delete("/api/ai/models/{model_id}")
def api_delete_model(model_id: int):
    if not ai_store.get_model(model_id):
        raise HTTPException(404, "model not found")
    ai_store.delete_model(model_id)
    return {"ok": True}


@app.get("/api/ai/bindings")
def api_get_bindings():
    return {"bindings": ai_store.get_bindings(), "slots": ai_store.KNOWN_SLOTS}


@app.post("/api/ai/bindings")
def api_bind_slot(req: AiBindingReq):
    bindings = ai_store.bind_slot(req.slot, req.configId)
    return {"bindings": bindings}


@app.post("/api/ai/test")
def api_test_model(req: AiTestReq):
    """免鉴权连通性测试（镜像 app /other/testImage、/other/testAI）。"""
    cfg = req.model_dump()
    try:
        if req.type == "text":
            out = ai_clients.call_text(
                cfg, messages=[{"role": "user", "content": req.prompt}],
                reasoning_effort=req.reasoningEffort,
            )
            return {"ok": True, "type": "text", "sample": out[:200]}
        else:
            b64uri = ai_clients.call_image(
                cfg, prompt=req.prompt, ref_images=req.ref_images, size=req.size,
            )
            return {"ok": True, "type": "image", "dataUri": b64uri[:80] + "…"}
    except Exception as e:
        raise HTTPException(502, f"调用失败: {e}")


# ───────────────────────── Tile Style Change（贴图替换） ─────────────────────────
import sys
sys.path.insert(0, str(Path(__file__).parent))
from tile_style_change.routes import router as tile_style_router
app.include_router(tile_style_router)

# ───────────────────────── 系列换皮（tile-style-change v2：对象/系列为单位） ─────────────────────────
from tile_style_change.series import router as series_router
app.include_router(series_router)


# ───────────────────────── 背景分离模型（本地抠图） ─────────────────────────
from avatar_matting_routes import router as matting_router
app.include_router(matting_router)


# ───────────────────────── 路段地形图查看器（convoy-doomsday） ─────────────────────────
# 地图集 maps/terrain/ 下的 terrain-list.json / terrain.<id>.json 在这里变成可查看的地形图：
#   兜底拼装（esbuild + Node 直跑游戏内 segmentMap.ts）+ 地形 agent（同提示词 / 同校验 / 同合并）。
# 实现按功能分层放在 convoy_terrain/ 包里。
from convoy_terrain.routes import router as convoy_terrain_router
app.include_router(convoy_terrain_router)

# ───────────────────────── 健康检查 ─────────────────────────
@app.get("/api/health")
def health() -> dict:
    return {
        "ok": True,
        "node_env": env_loader.get_env("NODE_ENV"),
        "log_path": str(logger.log_dir()),
        "req_dump_enabled": logger.req_dump_enabled(),
        "temp_oss": env_loader.get_env("TEMP_OSS"),
        "map_root": str(MAP_ROOT),
        "map_root_exists": MAP_ROOT.exists(),
    }


if __name__ == "__main__":
    import uvicorn

    # 端口：进程环境里的 TFS_PORT 优先（env 文件的 PORT 会覆盖外部注入的 PORT，
    # 所以多开一个实例要用单独的变量名；前端用 ?api=<端口> 指过来），否则取 env 的 PORT，默认 8000
    port = env_loader.get_env_int("TFS_PORT", 0) or env_loader.get_env_int("PORT", 8000) or 8000
    logger.info(f"[map-editor] TFS_MAP_ROOT = {MAP_ROOT}")
    logger.info(f"[map-editor] exists: {MAP_ROOT.exists()}")
    logger.info(f"[map-editor] NODE_ENV = {env_loader.get_env('NODE_ENV')}")
    logger.info(f"[map-editor] LOG_PATH = {logger.log_dir()}")
    logger.info(f"[map-editor] listening on http://127.0.0.1:{port}")
    uvicorn.run(app, host="127.0.0.1", port=port, reload=False)
