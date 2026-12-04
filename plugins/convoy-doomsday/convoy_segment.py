# convoy_segment.py - 末日车队 · 路段拼装编排（M2，纯后端、可单测）
#
# 职责：
#   - 模板池挑选：内置兜底模板 + tbg 专属模板（按 id 覆盖，缺模板回落兜底）
#   - 由段种子确定性选出：场景类型 / 天气 / 时段 / 风险等级 / 敌人与宝箱配置
#   - 安全段：宝箱为主，最多惊出 1 只 loot-ambush 野怪；危险段：进入即 entry 刷怪
#   - 组装生图 prompt 与 refImages（邻段已就绪一侧，≤1 张，衔接色调/地平线）
#
# 本模块不调用宿主 agentRun；只产出待生成的路段 meta。实际生图由外层拿 prompt/refImages
# 去调 agentRun，回包 imageUrl 后写回窗口（见 entry.py convoy_register_segment）。

import random
from typing import Dict, Any, List, Optional

# ============================================================
# 内置兜底模板池
# ============================================================
BUILTIN_TEMPLATES: List[Dict[str, Any]] = [
    {
        "id": "ruins_city",
        "type": "废墟城市",
        "weather": ["雾", "夜", "阴"],
        "time": ["黄昏", "夜"],
        "narration": "坍塌的楼宇压住断裂的街道，车窗残骸在雾里反着冷光。",
        "danger_bias": 0.6,
        "loot_tier": 2,
    },
    {
        "id": "highway",
        "type": "高速公路",
        "weather": ["晴", "沙暴"],
        "time": ["午", "昏"],
        "narration": "开裂的柏油路伸向天际，废弃车辆排成一条长队。",
        "danger_bias": 0.55,
        "loot_tier": 1,
    },
    {
        "id": "gas_station",
        "type": "加油站",
        "weather": ["任意"],
        "time": ["晨", "昏"],
        "narration": "歪斜的加油棚还立在路边，便利店货架多半已被搬空。",
        "danger_bias": 0.35,
        "loot_tier": 2,
    },
    {
        "id": "bridge_collapse",
        "type": "桥梁塌方",
        "weather": ["雨夜"],
        "time": ["夜", "昏"],
        "narration": "断桥悬在黑水河上，桥面钢筋外露，雨水顺着断口滴落。",
        "danger_bias": 0.7,
        "loot_tier": 1,
    },
    {
        "id": "farmland",
        "type": "郊野农田",
        "weather": ["昏", "晨"],
        "time": ["晨", "昏"],
        "narration": "荒草没过田埂，倒伏的农舍藏在枯树后面，野麦在风里摇晃。",
        "danger_bias": 0.3,
        "loot_tier": 1,
    },
]

# 兜底敌人原型图鉴（M4 战斗结算链对齐 field-survival 的 archetype 口径）
FALLBACK_ARCHETYPES: List[Dict[str, Any]] = [
    {
        "id": "enemy_wanderer", "name": "游荡变异体", "lv": 1,
        "hp": 40, "atk": 6, "def": 2, "speed": 1.4,
        "bounty": {"exp": 10, "money": 8}, "color": "#9b3a3a",
    },
    {
        "id": "enemy_raider", "name": "路霸", "lv": 2,
        "hp": 55, "atk": 9, "def": 3, "speed": 1.2,
        "bounty": {"exp": 16, "money": 14}, "color": "#6b4a2a",
    },
]

STYLE_PREFIX = (
    "末世废土公路题材，横版卷轴游戏背景，统一手绘像素风，"
    "地平线稳定，色调连贯，无现代霓虹与科幻建筑"
)


class SegmentAssembler:
    """按段种子拼装路段 meta；同一种子产出一致（可复现）。"""

    def __init__(self, templates: Optional[List[Dict[str, Any]]] = None,
                 archetypes: Optional[List[Dict[str, Any]]] = None,
                 style_prefix: Optional[str] = None):
        # 内置兜底为底，tbg 专属模板按 id 覆盖/新增
        merged: Dict[str, Dict[str, Any]] = {t["id"]: dict(t) for t in BUILTIN_TEMPLATES}
        for t in (templates or []):
            merged[t["id"]] = {**merged.get(t["id"], {}), **t}
        self.templates = merged
        self.archetypes = archetypes or FALLBACK_ARCHETYPES
        self.style_prefix = style_prefix or STYLE_PREFIX

    # ---------- 对外主入口 ----------

    def assemble(self, seg_no: int, seed: int,
                 neighbor: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        rng = random.Random(seed)
        tpl = self.templates[rng.choice(list(self.templates.keys()))]
        weather = rng.choice(tpl["weather"])
        time_of_day = rng.choice(tpl["time"])

        danger = rng.random() < tpl.get("danger_bias", 0.5)
        risk = "danger" if danger else "safe"
        enemies, chests = self._compose(rng, tpl, risk)
        encounter = self._encounter(rng)

        return {
            "seg": seg_no,
            "seed": seed,
            "templateId": tpl["id"],
            "type": tpl["type"],
            "weather": weather,
            "time": time_of_day,
            "risk": risk,
            "encounter": encounter,
            "narration": tpl["narration"],
            "enemies": enemies,
            "chests": chests,
            "prompt": self._prompt(tpl, weather, time_of_day),
            "refImages": self._refs(neighbor),
            "imageUrl": None,
        }

    # ---------- 内部 ----------

    def _encounter(self, rng: random.Random) -> str:
        """路段遭遇类型：普通 / 商店 / NPC / 分叉路。"""
        roll = rng.random()
        if roll < 0.12:
            return "fork"
        if roll < 0.28:
            return "shop"
        if roll < 0.45:
            return "npc"
        return "normal"

    def _compose(self, rng: random.Random, tpl: Dict[str, Any],
                 risk: str) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        arch = rng.choice(self.archetypes)
        tier = tpl.get("loot_tier", 1)

        if risk == "safe":
            # 安全段：1~2 个宝箱；最多 1 只惊出的野怪（搜刮时伏击）
            chests = [self._chest(rng, tier) for _ in range(rng.randint(1, 2))]
            enemies: List[Dict[str, Any]] = []
            if rng.random() < 0.5:
                enemies.append(self._enemy(arch, count=1, placement="loot-ambush"))
            return enemies, chests

        # 危险段：进入即分布野怪；少量宝箱
        count = rng.randint(2, 4)
        enemies = [self._enemy(arch, count=count, placement="entry")]
        chests = [self._chest(rng, tier)] if rng.random() < 0.5 else []
        return enemies, chests

    def _enemy(self, arch: Dict[str, Any], count: int, placement: str) -> Dict[str, Any]:
        return {
            "archetypeId": arch["id"],
            "name": arch["name"],
            "lv": arch["lv"],
            "hp": arch["hp"],
            "atk": arch["atk"],
            "def": arch["def"],
            "speed": arch["speed"],
            "bounty": arch["bounty"],
            "color": arch["color"],
            "count": count,
            "placement": placement,
        }

    def _chest(self, rng: random.Random, tier: int) -> Dict[str, Any]:
        return {
            "tier": tier,
            "loot": {"exp": 10 * tier, "money": 8 * tier,
                     "item": rng.choice(["干粮", "工具卷", "急救包", "燃油桶"])},
        }

    def _refs(self, neighbor: Optional[Dict[str, Any]]) -> List[str]:
        if neighbor and neighbor.get("imageUrl"):
            return [neighbor["imageUrl"]]
        return []

    def _prompt(self, tpl: Dict[str, Any], weather: str, time_of_day: str) -> str:
        return (
            f"{self.style_prefix}。场景：{tpl['type']}；天气：{weather}；"
            f"时段：{time_of_day}。{tpl['narration']}"
        )
