"""
路由：/api/convoy-terrain/*（末日车队 · 路段地形图查看器）
==========================================================
  GET  /collections/{name}/terrains   地形清单 + 各参考地形内容（清单缺失 → available=false）
  GET  /game-meta                     游戏同款路段 meta（故事 + 会话 + 段号 → seed → 拼装）+ 游戏会命中的地形
  POST /fallback                      确定性兜底拼装（= 游戏内 buildSegmentTiled，秒出，不调模型）
  POST /agent                         调地形 agent 出图块层并合并回拼装结果（同提示词 / 同校验 / 同合并）
  GET  /models                        可选的文本模型清单（不含 API Key）+ 当前绑定的地形模型
  GET  /sky/{key}                     游戏内预置天空图（day / dusk / night / wasteland，游戏视角用）

返回的 tiled 只是「预览」：不落盘、不写回地图集。
"""
import copy
import datetime
import hashlib
import json
import re
import shutil
import time
import sys
import threading
import base64
import io
import time
from collections import OrderedDict
from pathlib import Path
from typing import Optional

from PIL import Image

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel


import ai_clients
import ai_store
from convoy_terrain import agent, assembler
from convoy_terrain import meta as meta_mod
from convoy_terrain import terrain_ref

router = APIRouter(prefix="/api/convoy-terrain", tags=["convoy-terrain"])

# 地形 agent 用的文本模型槽位（在 ⚙️ 模型设置 → 功能绑定 里也能看到）
SLOT_TERRAIN_AGENT = ai_store.SLOT_TERRAIN_AGENT

# 游戏内 FALLBACK_SKIES 的四张预置天空（vue/src/convoy/assets/sky/）
_SKIES = {
    "day": "sky-day.jpg", "dusk": "sky-dusk.jpg",
    "night": "sky-night.jpg", "wasteland": "sky-wasteland.jpg",
}
# 这些厂商没有 API Key 一定调不通，提前报清楚而不是等 401
_KEY_REQUIRED = (
    "minimax", "openai", "volcengine", "doubao", "siliconflow", "deepseek", "zhipu", "qwen",
    "modelscope", "gemini", "anthropic", "xai",
)
AGENT_CACHE_MAX = 32

_agent_cache: "OrderedDict[str, dict]" = OrderedDict()
_agent_cache_lock = threading.Lock()


def _server():
    """延迟导入 server（server 启动时 import 本模块，直接 import 会循环）"""
    import server
    return server


# ─── Schema ───
class CustomMetaReq(BaseModel):
    type: str = "废土"
    weather: str = "晴"
    time: str = "清晨"
    risk: str = "safe"             # safe / danger
    narration: str = ""
    enemyCount: int = 0
    chestCount: int = 1


class SegmentReq(BaseModel):
    coll: str
    terrainId: Optional[str] = None    # 要查看的参考地形；缺省 = 游戏对这段命中的地形
    seg: int = 1
    sessionId: str = meta_mod.DEFAULT_SESSION_ID   # 游戏内 derive_seed 的 session 维度
    metaSource: str = "game"           # game = 游戏同款拼装；custom = 自定义
    custom: Optional[CustomMetaReq] = None


class AgentReq(SegmentReq):
    modelId: Optional[int] = None      # 缺省用「功能绑定」里绑定的地形模型
    refresh: bool = False              # True = 绕过进程内缓存，重新调一次模型
    material: str = "A"                # ★ 2026-12-08：A=像素砖（默认，与样例插画可辨）/ B=插画条带（对比用）


class ComposeReq(SegmentReq):
    blueprint: Optional[dict] = None   # 缺省 = 该地形默认设计单（与游戏内 L0 同一份）
    material: str = "A"                # ★ 2026-12-08：同 AgentReq.material


# ─── 内部 ───
def _terrain_brief(t: Optional[dict]) -> Optional[dict]:
    """给前端的形态：清单项 + 参考地形内容（ref）。"""
    if not isinstance(t, dict):
        return None
    return {
        "id": t.get("id"), "name": t.get("name"), "refFile": t.get("refFile"),
        "match": t.get("match") or {}, "blurb": t.get("blurb") or "",
        "ref": t.get("ref"),
    }


def _resolve(req: SegmentReq) -> dict:
    """把请求解析成：路段 meta / 送进拼装器的 spec / 要看的参考地形 / 游戏对这段实际命中的地形。"""
    srv = _server()
    coll_dir = srv.ensure_collection(req.coll)
    terrains = terrain_ref.list_terrains(coll_dir)
    if not terrains:
        raise HTTPException(404, "该地图集没有路段地形清单（maps/terrain/terrain-list.json）")
    seg = int(req.seg or 0)

    if req.metaSource == "custom":
        c = req.custom or CustomMetaReq()
        risk = "danger" if c.risk == "danger" else "safe"
        meta = meta_mod.custom_meta(seg, c.type, c.weather, c.time, risk, c.narration,
                                    c.enemyCount, c.chestCount)
        source = "custom"
    else:
        try:
            meta = meta_mod.game_meta(srv.PLUGIN_ROOT, coll_dir, req.coll, req.sessionId, seg)
        except meta_mod.MetaError as e:
            raise HTTPException(503, f"无法复现游戏 meta：{e}")
        source = "game"

    game_pick, pick_how = terrain_ref.pick_terrain(terrains, meta.get("type"), meta.get("weather"))
    chosen = game_pick
    if req.terrainId:
        chosen = terrain_ref.find_terrain(terrains, req.terrainId)
        if chosen is None:
            raise HTTPException(404, f"地形清单里没有 id={req.terrainId} 的地形")
    if not chosen or not chosen.get("ref"):
        raise HTTPException(404, "参考地形文件缺失（maps/<refFile>），无法生成")

    return {
        "meta": meta,
        "metaSource": source,
        "spec": meta_mod.spec_of(meta),
        "segKey": str(seg),
        "terrain": _terrain_brief(chosen),
        "gamePick": _terrain_brief(game_pick),
        "gamePickHow": pick_how,
    }


def _build_fallback(r: dict) -> dict:
    srv = _server()
    try:
        return assembler.build_fallback(srv.PLUGIN_ROOT, assembler.default_cache_dir(), r["spec"])
    except assembler.AssemblerError as e:
        raise HTTPException(503, str(e))


def _payload(r: dict, built: dict, tiled: Optional[dict] = None, agent_info: Optional[dict] = None) -> dict:
    out = {
        "levelName": built["levelName"],
        "width": built["width"],
        "height": built["height"],
        "tiled": tiled if tiled is not None else built["tiled"],
        "chests": built["chests"],
        "spec": built["spec"],
        "meta": r["meta"],
        "metaSource": r["metaSource"],
        "segKey": r["segKey"],
        "terrainId": (r.get("terrain") or {}).get("id"),   # 回显：前端靠它记住「画布上现在是哪个地形」
        "terrain": r["terrain"],
        "gamePick": r["gamePick"],
        "gamePickHow": r["gamePickHow"],
    }
    if agent_info:
        out.update(agent_info)
    return out


def _model_config(model_id: Optional[int]) -> dict:
    if model_id is not None:
        config = ai_store.get_model(int(model_id))
        if not config:
            raise HTTPException(404, f"模型不存在（id={model_id}）")
    else:
        config = ai_store.get_bound_config(SLOT_TERRAIN_AGENT)
        if not config:
            raise HTTPException(400, "还没有选择地形模型：请在「路段地形」面板的模型下拉里选一个文本模型")
    if str(config.get("type") or "").lower() != "text":
        raise HTTPException(400, f"地形 agent 需要文本模型（text 类型），当前是 {config.get('type')}")
    manufacturer = str(config.get("manufacturer") or "").strip().lower()
    if manufacturer in _KEY_REQUIRED and not str(config.get("apiKey") or "").strip():
        raise HTTPException(400, f"模型 {config.get('model')} 没有配置 API Key")
    return config


def _agent_cache_key(config: dict, plugin_root: Path, terrain_ref_doc: dict, meta: dict, width: int,
                     material: str = "A") -> str:
    system = agent.system_prompt(plugin_root)
    user = agent.user_prompt(terrain_ref_doc, meta, width)
    sig = json.dumps(
        {"material": material,
         "sig": [config.get("id"), config.get("model"), config.get("reasoningEffort"), system, user]},
        ensure_ascii=False,
    )
    return hashlib.sha1(sig.encode("utf-8")).hexdigest()


def _cache_get(key: str) -> Optional[dict]:
    with _agent_cache_lock:
        hit = _agent_cache.get(key)
        if hit is not None:
            _agent_cache.move_to_end(key)
        return copy.deepcopy(hit) if hit is not None else None


def _cache_put(key: str, value: dict) -> None:
    with _agent_cache_lock:
        _agent_cache[key] = copy.deepcopy(value)
        while len(_agent_cache) > AGENT_CACHE_MAX:
            _agent_cache.popitem(last=False)


# ─── 地形清单 ───
@router.get("/collections/{name}/terrains")
def list_terrains(name: str) -> dict:
    srv = _server()
    coll_dir = srv.ensure_collection(name)
    doc = terrain_ref.load_terrain_list(coll_dir)
    if doc is None:
        return {"available": False, "terrains": []}
    return {
        "available": True,
        "list": {k: doc.get(k) for k in ("version", "updated", "purpose", "canvas", "tileset", "selection")},
        "terrains": [_terrain_brief(t) for t in terrain_ref.list_terrains(coll_dir)],
    }


# ─── 游戏同款 meta ───
@router.get("/game-meta")
def game_meta(coll: str, seg: int = 1, sessionId: str = meta_mod.DEFAULT_SESSION_ID) -> dict:
    srv = _server()
    coll_dir = srv.ensure_collection(coll)
    try:
        meta = meta_mod.game_meta(srv.PLUGIN_ROOT, coll_dir, coll, sessionId, int(seg or 0))
    except meta_mod.MetaError as e:
        raise HTTPException(503, f"无法复现游戏 meta：{e}")
    game_pick, pick_how = terrain_ref.pick_terrain(
        terrain_ref.list_terrains(coll_dir), meta.get("type"), meta.get("weather"))
    return {
        "meta": meta,
        "segKey": str(int(seg or 0)),
        "gamePick": _terrain_brief(game_pick),
        "gamePickHow": pick_how,
    }


# ─── 兜底拼装 ───
@router.post("/fallback")
def fallback(req: SegmentReq) -> dict:
    r = _resolve(req)
    return _payload(r, _build_fallback(r))


# ─── 地形 agent ───
@router.post("/agent")
def agent_terrain(req: AgentReq) -> dict:
    """
    与游戏内同一条链路：兜底拼装定宽度 / 出对象层 → agent 出图块层 → 校验 → 合并。
    返回：tiled = 合并后；fallbackTiled = 合并前的纯兜底拼装（前端可来回切换对比）。
    """
    r = _resolve(req)
    srv = _server()
    built = _build_fallback(r)
    config = _model_config(req.modelId)
    width, height = int(built["width"]), int(built["height"])
    meta = agent.agent_meta(r["spec"], r["segKey"])

    try:
        cache_key = _agent_cache_key(config, srv.PLUGIN_ROOT, r["terrain"]["ref"], meta, width, req.material or "A")
    except agent.AgentError as e:
        raise HTTPException(503, str(e))
    if not req.refresh:
        hit = _cache_get(cache_key)
        if hit is not None:
            hit["cached"] = True
            return _payload(r, built, hit.pop("tiled"), hit)

    try:
        out = agent.generate(
            plugin_root=srv.PLUGIN_ROOT, config=config, terrain_ref=r["terrain"]["ref"],
            meta=meta, width=width, height=height, material=req.material or "A",
        )
    except agent.AgentError as e:
        raise HTTPException(502, str(e))

    # ★ B 包：agent 结果自带专属图集（tileset）→ gid 就是图集编号，白名单过滤不适用
    ref = r["terrain"]["ref"]
    tiled, replaced = agent.merge_layers(
        built["tiled"], out["layers"], width, height,
        allowed="ALL" if (out.get("tileset") or ref.get("materialB")) else agent.allowed_gids(ref))
    if out.get("tileset"):
        tiled["tilesets"] = [out["tileset"]]
    if out.get("blockedCells"):
        tiled["blockedCells"] = out["blockedCells"]
    if out.get("layout"):
        tiled["layout"] = out["layout"]        # ★ 本段采样布局随图携带（2026-12-09 配置化）
    out["fallbackTiled"] = built["tiled"]
    out["tiled"] = tiled
    out["replaced"] = replaced
    out["model"] = {
        "id": config.get("id"), "model": config.get("model"),
        "manufacturer": config.get("manufacturer"), "reasoningEffort": config.get("reasoningEffort"),
    }
    out["cached"] = False
    _cache_put(cache_key, out)
    return _payload(r, built, out.pop("tiled"), out)


@router.post("/compose")
def compose_route(req: ComposeReq) -> dict:
    """零模型编译：设计单（默认或编辑过的）→ 游戏内同一份编译器 → 测试图。
    与 agent 测试图同一条画布流程；用于人工核对/微调设计单（M4）。"""
    r = _resolve(req)
    built = _build_fallback(r)
    width, height = int(built["width"]), int(built["height"])
    srv = _server()
    tid = str(r["terrain"]["id"])
    seed = (int(built["spec"].get("seed") or 0) ^ (len(tid) * 2654435761)) & 0xFFFFFFFF
    bp = req.blueprint
    if bp is None:
        try:
            bp = assembler.default_blueprint(srv.PLUGIN_ROOT, assembler.default_cache_dir(),
                                             terrain_id=tid, meta=r["meta"], seed=seed)
        except assembler.AssemblerError as e:
            raise HTTPException(503, str(e))
    try:
        comp = assembler.compose_blueprint(
            srv.PLUGIN_ROOT, assembler.default_cache_dir(), blueprint=bp,
            palette=r["terrain"]["ref"].get("palette") or {}, width=width, height=height,
            seed=seed, meta=r["meta"], kinds=r["terrain"]["ref"].get("landmarks") or [],
            tiles=r["terrain"]["ref"].get("tiles") or {},
            material_b=(r["terrain"]["ref"].get("materialB") or None) if (req.material or "A") == "B" else None)
    except assembler.AssemblerError as e:
        raise HTTPException(503, str(e))
    if comp.get("bad"):
        raise HTTPException(422, f"设计单不合规：{'、'.join(map(str, comp['bad'][:4]))}")
    layers = [{"name": "Ground", "width": width, "height": height, "data": comp["ground"]},
              {"name": "Props", "width": width, "height": height, "data": comp["props"]}]
    tiled, replaced = agent.merge_layers(built["tiled"], layers, width, height,
                                         allowed="ALL")     # B 包自带图集：gid 就是图集编号，白名单不适用
    tiled["blockedCells"] = comp["blocked"]    # 编译器掩码比按图块回算更准（含实体地标）
    if comp.get("layout"):
        tiled["layout"] = comp["layout"]       # ★ 本段采样布局随图携带（2026-12-09 配置化）
    if comp.get("tileset"):
        tiled["tilesets"] = [comp["tileset"]]
    out = {
        "blueprint": bp, "anchors": comp.get("anchors"), "elapsedMs": 0,
        "replaced": replaced, "fallbackTiled": built["tiled"], "cached": False,
        "model": {"model": "compose（程序编译器·零模型）"},
        "note": bp.get("note") if isinstance(bp.get("note"), str) else "",
    }
    return _payload(r, built, tiled, out)


# ─── ★ V2（2026-12-08）先原型后切图 ───
class PrototypeReq(SegmentReq):
    config: Optional[dict] = None     # 请求体自带图像模型配置（测试用）；缺省读绑定槽
    refresh: bool = False
    imageDataUrl: Optional[str] = None  # ★ 自带原型图（data URI）时跳过厂商生图（测试/外部出图接入）


@router.post("/prototype")
def prototype_route(req: PrototypeReq) -> dict:
    """agent 先原型后生图：图像模型出 16:9 原型概念插画 → PIL 缩放 43×24 格落盘专属图集 →
    grid-map 临时 tiled（口径同技能脚本 slice_terrain_sample.py：插画即图集、gid=1+r*cols+c、
    对象层出生点/出口/宝箱/拾荒物约定）→ 画布临时图；另存输新名即成新样例（图集 png 已在盘上）。"""
    r = _resolve(req)
    srv = _server()
    ref = (r.get("terrain") or {}).get("ref") or {}
    meta = r.get("meta") or {}
    prompt = (f"末世公路场景概念插画：{ref.get('desc') or ref.get('name') or ''}"
              f"｜天气 {meta.get('weather', '')}｜时段 {meta.get('time', '')}。"
              "横向横幅满幅地面场景细节，俯视偏斜 45° 视角，路面横贯中部，无文字无水印。")
    t0 = time.time()
    model_label = "proto-image（自带图）"
    if req.imageDataUrl:
        b64uri = req.imageDataUrl
    else:
        config = req.config or {}
        if not config.get("manufacturer"):
            bound = ai_store.get_bound_config(ai_store.SLOT_PROTO_IMAGE)
            if not bound:
                raise HTTPException(400, "未绑定原型概念图模型：请点右上角 ⚙️ 设置，添加一个 image 类型模型并绑定到「原型概念图模型」槽位")
            config = bound
        if not config.get("apiKey"):
            raise HTTPException(400, "模型配置缺少 apiKey")
        model_label = str(config.get("model") or "proto-image")
        # ★ 键名坑：call_image 各分支只读 baseURL，DB 行是 baseUrl —— 先归一（照 agent.py:_base_url 口径）
        cfg = {**config, "baseURL": config.get("baseURL") or config.get("baseUrl") or ""}
        try:
            b64uri = ai_clients.call_image(cfg, prompt, [], "1K", "16:9")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(502, f"原型生图调用失败: {e}")
    try:
        raw = base64.b64decode(b64uri.split(",", 1)[1] if "," in b64uri else b64uri)
        img = Image.open(io.BytesIO(raw)).convert("RGBA")
    except Exception as e:
        raise HTTPException(502, f"原型图解码失败: {e}")
    cols, rows = 43, 24
    target = (cols * 32, rows * 32)
    if img.size != target:
        img = img.resize(target, Image.LANCZOS)   # ★ 必须存缩放后网格对齐图（copy2 原图会 gid 错位）
    coll_dir = srv.ensure_collection(req.coll)
    img_dir = coll_dir / "maps" / "images" / "terrain-materials"
    img_dir.mkdir(parents=True, exist_ok=True)
    atlas_name = f"proto-{(r.get('terrain') or {}).get('id')}-{int(time.time())}.png"
    img.save(img_dir / atlas_name, format="PNG")

    built = _build_fallback(r)
    rng = __import__("random").Random(f"proto-slice:{atlas_name}")
    walk_mid = 12
    p = ref.get("palette") or {}

    def obj(name, col, row, gidv=None, entity="", extra=None, oid=None):
        o = {"name": name, "rotation": 0, "x": col * 32, "y": (row + 1) * 32,
             "width": 32, "height": 32, "id": oid}
        if gidv:
            o["gid"] = gidv
        pl = [{"name": "entity_type", "type": "string", "value": entity}]
        pl += [{"name": k, "type": "string", "value": v} for k, v in (extra or {}).items()]
        o["properties"] = pl
        return o

    objects = [
        obj("出生点", 2, walk_mid, entity="SPAWN_POINT", oid=1),
        obj("出口", cols - 2, walk_mid, gidv=p.get("portal", 7905),
            entity="LEVEL_TRANSITION", extra={"portalID": "convoySeg1"}, oid=2),
    ]
    nid = 3
    for i, col in enumerate(sorted(rng.sample(range(14, cols - 16), 2))):
        objects.append(obj(f"宝箱{i + 1}", col, walk_mid + 1, gidv=p.get("chest", 58), entity="CHEST", oid=nid))
        nid += 1
    for i in range(2):
        objects.append(obj(f"拾荒物{i + 1}", rng.randrange(10, cols - 10), rng.randint(walk_mid - 2, walk_mid),
                           gidv=p.get("chest", 58), entity="PICKUP", extra={"pickup_item": "废铁零件"}, oid=nid))
        nid += 1
    ground = [1 + rr * cols + cc for rr in range(rows) for cc in range(cols)]
    tiled = {
        "type": "map", "version": "1.10", "orientation": "orthogonal", "renderorder": "right-down",
        "infinite": False, "width": cols, "height": rows, "tilewidth": 32, "tileheight": 32,
        "nextlayerid": 4, "nextobjectid": nid,
        "name": f"{ref.get('name') or (r.get('terrain') or {}).get('id')}原型",
        "theme": "convoy",
        "notes": f"原型切图临时图（V2）：图集 = maps/images/terrain-materials/{atlas_name}（每格 = 插画对应位置）。",
        "tilesets": [{
            "firstgid": 1,
            "image": f"../images/terrain-materials/{atlas_name}",
            "imagewidth": cols * 32, "imageheight": rows * 32, "columns": cols,
        }],
        "layers": [
            {"type": "tilelayer", "name": "Ground", "id": 1, "width": cols, "height": rows, "data": ground},
            {"type": "tilelayer", "name": "Props", "id": 2, "width": cols, "height": rows,
             "data": [0] * (cols * rows)},
            {"type": "objectgroup", "name": "Actors", "id": 3, "objects": objects},
        ],
    }
    out = {
        "blueprint": None, "anchors": [], "elapsedMs": int((time.time() - t0) * 1000),
        "replaced": ["Ground", "Props"], "fallbackTiled": built["tiled"], "cached": False,
        "model": {"model": model_label},
        "note": f"原型插画 → 切片 {cols}×{rows} 格（图集 terrain-materials/{atlas_name}）",
        "protoAtlas": f"../images/terrain-materials/{atlas_name}",
    }
    return _payload(r, built, tiled, out)


# ─── 模型清单（不含 API Key）───
@router.get("/models")
def terrain_models() -> dict:
    return {
        "slot": SLOT_TERRAIN_AGENT,
        "boundId": ai_store.get_bindings().get(SLOT_TERRAIN_AGENT),
        "models": [
            {"id": m.get("id"), "model": m.get("model"), "manufacturer": m.get("manufacturer"),
             "reasoningEffort": m.get("reasoningEffort")}
            for m in ai_store.list_models("text")
        ],
    }


# ─── 预置天空 ───
class SaveSampleReq(BaseModel):
    coll: str
    terrainId: str                  # 样例对应的地形说明 id → 文件名 maps/terrain-sample/<id>.json
    tiled: dict                     # agent 生成（或兜底拼装）的完整 Tiled JSON
    note: str = ""                  # 可选备注，写进样例的 notes 字段
    name: str = ""                  # ★ 2026-12-08（任务栏/临时图需求）：另存为新文件名；空=覆盖 terrainId 同名样例


@router.post("/save-sample")
def save_sample(req: SaveSampleReq) -> dict:
    """把 agent 生成的**临时测试图**另存为地形样例地图。

    ★ 2026-12-12 多样例版：默认名 = 「地形id-时间戳」（如 forest-1796752960），
    **永不覆盖已有样例**——同名冲突自动追加时间戳后缀；名字随便起，样例互相独立，
    每个地形可积累任意多个样例。样例名同步登记进 maps/terrain-sample/index.json
    （terrainId → [样例名...]），游戏插件按该索引**随机抽一个**样例生效。
    terrainId 必须是当前清单里的地形。"""
    srv = _server()
    coll_dir = srv.ensure_collection(req.coll)
    terrains = terrain_ref.list_terrains(coll_dir)
    t = terrain_ref.find_terrain(terrains, req.terrainId)
    if t is None:
        raise HTTPException(404, f"地形清单里没有 id={req.terrainId} 的地形")
    tiled = req.tiled
    if not isinstance(tiled, dict) or not isinstance(tiled.get("layers"), list):
        raise HTTPException(400, "tiled 不是合法的 Tiled 地图（缺 layers）")

    # ★ 新名 slug 化（只留字母数字-_，防路径逃逸/空名）；缺省 = 地形id-时间戳（多样例默认名）
    want = re.sub(r"[^0-9A-Za-z_\-]+", "-", req.name.strip())[:40].strip("-")
    sample_dir = coll_dir / "maps" / "terrain-sample"
    sample_dir.mkdir(exist_ok=True)
    fname = want or f"{t['id']}-{int(time.time())}"
    # ★ 永不覆盖：同名冲突自动加时间戳后缀（旧样例图一律保留）
    while (sample_dir / f"{fname}.json").exists():
        fname = f"{fname}-{int(time.time())}"
    sample_file = sample_dir / f"{fname}.json"

    doc = dict(tiled)
    doc["name"] = want or f"{t.get('name') or t['id']}样例{int(time.time())}"
    notes = (f"地形样例图（terrain-sample）：对应地形说明 terrain/terrain.{t['id']}.json"
             f"（{t.get('name') or t['id']}）。")
    if req.note.strip():
        notes += " " + req.note.strip()
    doc["notes"] = notes
    doc.setdefault("theme", "convoy")
    doc.setdefault("type", "map")
    with open(sample_file, "w", encoding="utf-8") as fp:
        json.dump(doc, fp, ensure_ascii=False, indent=2)

    # ★ 多样例索引（maps/terrain-sample/index.json）：terrainId → [样例名...]，
    #   游戏插件抽样例图时按它随机选；旧的单文件 <id>.json 也登记进去（兼容存量）。
    index_file = sample_dir / "index.json"
    index: dict = {"version": 1, "updated": "", "samples": {}}
    if index_file.exists():
        try:
            loaded = json.loads(index_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("samples"), dict):
                index = loaded
        except ValueError:
            pass  # 索引损坏 → 重建
    samples: dict = index.setdefault("samples", {})
    legacy_id = str(t["id"])
    if (sample_dir / f"{legacy_id}.json").exists():
        names = samples.setdefault(legacy_id, [])
        if legacy_id not in names:
            names.insert(0, legacy_id)
    names = samples.setdefault(legacy_id, [])
    if fname not in names:
        names.append(fname)
    index["updated"] = datetime.datetime.now().isoformat(timespec="seconds")
    with open(index_file, "w", encoding="utf-8") as fp:
        json.dump(index, fp, ensure_ascii=False, indent=2)
    return {
        "ok": True,
        "name": f"terrain-sample/{fname}",
        "file": str(sample_file),
        "terrainId": t["id"],
        "terrainName": t.get("name") or t["id"],
        "overwritten": False,   # ★ 多样例版永不覆盖（字段保留兼容前端）
        "newName": True,
        "samplesCount": len(names),   # 该地形现有样例数
    }


@router.get("/sky/{key}")
def sky(key: str) -> FileResponse:
    file_name = _SKIES.get(key)
    if not file_name:
        raise HTTPException(404, f"unknown sky: {key}")
    path = _server().PLUGIN_ROOT / "vue" / "src" / "convoy" / "assets" / "sky" / file_name
    if not path.exists():
        raise HTTPException(404, "预置天空图缺失")
    resp = FileResponse(path, media_type="image/jpeg")
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return resp
