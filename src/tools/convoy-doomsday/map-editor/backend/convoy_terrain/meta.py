"""
路段 meta（convoy-doomsday）：用游戏内同一套拼装代码，离线复现某一段的 meta
==========================================================================
游戏内链路（plugins/convoy-doomsday/entry.py）：
    convoy_init（带 tbg 设定包 <地图集>/convoy/pack.json，seedBase = 故事名）
      → convoy_window.derive_seed(seedBase, session_id, 段号)              # sha256 派生稳定种子
      → convoy_segment.SegmentAssembler(模板池 / 敌人图鉴 / 风格前缀).assemble(段号, seed)
                                        # 场景类型 / 天气 / 时段 / 风险 / 遭遇 / 敌人 / 宝箱

本模块按文件路径直接加载插件里这两个**纯 Python、无宿主依赖**的模块来调用 ——
不复制、不翻译：游戏里改了模板池或种子规则，编辑器自动跟着变。

前端拿到 meta 后的用法与游戏内一致（convoySegment.ts prepareConvoySegment）：
    spec = { ...meta, seed: Number(meta.seed || 0) + variant * 1019 }      # 主段 variant = 0
"""
import importlib.util
from pathlib import Path
from typing import Dict, Optional

from .terrain_ref import read_json

# 游戏内：context.get("session_id") or "default"
DEFAULT_SESSION_ID = "default"
_CUSTOM_ENEMY = {"id": "enemy_wanderer", "name": "游荡变异体", "lv": 2}

# name -> (mtime, module)：插件文件改了自动重新加载
_loaded: Dict[str, tuple] = {}


class MetaError(RuntimeError):
    """插件后端模块缺失 / 不可用（message 面向编辑器用户）"""


def _load_plugin_module(plugin_root: Path, name: str):
    path = plugin_root / f"{name}.py"
    if not path.exists():
        raise MetaError(f"插件后端模块不存在：{path}")
    mtime = path.stat().st_mtime
    hit = _loaded.get(name)
    if hit and hit[0] == mtime:
        return hit[1]
    spec = importlib.util.spec_from_file_location(f"_convoy_doomsday_{name}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    _loaded[name] = (mtime, module)
    return module


def load_pack(coll_dir: Path) -> Optional[dict]:
    """
    故事专属 tbg 设定包（<地图集>/convoy/pack.json）。
    结构不合法 → None（游戏内 loadConvoyPack 同样回落内置兜底模板）。
    """
    pack = read_json(coll_dir / "convoy" / "pack.json")
    if not isinstance(pack, dict) or pack.get("version") != 1:
        return None
    maps = pack.get("maps")
    if not isinstance(maps, dict) or not isinstance(maps.get("templates"), list):
        return None
    return pack


def derive_seed(story: str, session_id: str, seg: int, plugin_root: Path) -> int:
    """= convoy_window.derive_seed(story, session_id, seg)。"""
    return _load_plugin_module(plugin_root, "convoy_window").derive_seed(story, session_id, int(seg))


def game_meta(plugin_root: Path, coll_dir: Path, story: str, session_id: str, seg: int) -> dict:
    """
    「游戏同款」路段 meta：同故事 + 同会话 + 同段号 → 与游戏内该段完全相同的 meta。
    story = 地图集名（= 游戏内 window.__STORY__）。
    """
    window_mod = _load_plugin_module(plugin_root, "convoy_window")
    segment_mod = _load_plugin_module(plugin_root, "convoy_segment")
    seed = window_mod.derive_seed(story, session_id or DEFAULT_SESSION_ID, int(seg))

    kwargs: Dict[str, object] = {}
    pack = load_pack(coll_dir)
    if pack:
        maps = pack.get("maps") if isinstance(pack.get("maps"), dict) else {}
        entities = pack.get("entities") if isinstance(pack.get("entities"), dict) else {}
        style = pack.get("style") if isinstance(pack.get("style"), dict) else {}
        # 与 convoy_init 一致：有专属模板 / 图鉴 / 风格前缀才注入，否则用内置兜底
        if maps.get("templates"):
            kwargs["templates"] = maps["templates"]
        if entities.get("enemy_archetypes"):
            kwargs["archetypes"] = entities["enemy_archetypes"]
        if style.get("prefix"):
            kwargs["style_prefix"] = style["prefix"]
    assembler = segment_mod.SegmentAssembler(**kwargs)
    # 游戏内衔接参考图 neighbor 只影响 refImages，不影响地形；这里不传
    return assembler.assemble(int(seg), seed, None)


def custom_meta(seg: int, type_: str, weather: str, time_of_day: str, risk: str,
                narration: str, enemy_count: int = 0, chest_count: int = 1) -> dict:
    """自定义路段 meta（与 SegmentAssembler.assemble 的字段同构，方便直接喂给拼装器 / agent）。"""
    danger = risk == "danger"
    n_enemy = max(0, int(enemy_count or 0))
    n_chest = max(0, min(3, int(chest_count or 0)))
    enemies = []
    if n_enemy > 0:
        # 危险段：进段即刷怪（entry）；安全段：开箱伏击（loot-ambush）
        enemies.append({
            "id": _CUSTOM_ENEMY["id"], "name": _CUSTOM_ENEMY["name"], "lv": _CUSTOM_ENEMY["lv"],
            "count": n_enemy, "placement": "entry" if danger else "loot-ambush",
        })
    chests = [{"tier": 1, "loot": {"exp": 10, "money": 8, "item": "干粮"}} for _ in range(n_chest)]
    return {
        "seg": int(seg),
        "seed": 0,                      # 0 → 拼装器内部回落 seg*7919+17
        "templateId": "editor-custom",
        "type": type_, "weather": weather, "time": time_of_day, "risk": risk,
        "encounter": "normal", "narration": narration,
        "enemies": enemies, "chests": chests,
        "prompt": "", "refImages": [], "imageUrl": None,
    }


def spec_of(meta: dict) -> dict:
    """游戏内送进 buildSegmentTiled 的 spec（主段 variant=0）：meta 展开 + seed 归一。"""
    from .jscompat import js_number
    return {**meta, "seed": js_number(meta.get("seed") or 0)}
