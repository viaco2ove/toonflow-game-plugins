# convoy_combat.py - 末日车队 · 遭遇战结算（M4，纯后端、可单测）
#
# 口径对齐 field-survival entry.ts：
#   - 敌人来自路段 archetype（hp/atk/def/speed/bounty/dropTable）
#   - 掉落表优先级：实体 dropTable → 全局 dropTable → DEFAULT_DROP_TABLE
#   - 击杀奖励：bounty.exp / bounty.money 直接给；尸体宝箱按概率 ×0.5 折算
# 本模块为确定性回合制结算（种子驱动），不模拟实时 tick。

import random
from typing import Dict, Any, List, Optional

CRIT_P = 0.10          # 暴击率
CRIT_MULT = 1.5        # 暴击倍率
KILL_DROP_CHEST_P = 0.3  # 击杀掉宝箱概率（对齐 entry.ts 同名常量）

DEFAULT_DROP_TABLE: List[Dict[str, Any]] = [
    {"name": "干粮", "w": 5},
    {"name": "急救包", "w": 2},
    {"name": "燃油桶", "w": 2},
    {"name": "修理零件", "w": 2},
    {"name": "瓶盖袋", "w": 3},
]


def start_battle(seg_meta: Dict[str, Any], party: List[Dict[str, Any]]) -> Dict[str, Any]:
    """由路段 meta 展开敌人实例，叠加车队成员状态，生成战斗会话。"""
    enemies: List[Dict[str, Any]] = []
    idx = 0
    for group in seg_meta.get("enemies", []):
        for _ in range(int(group.get("count", 1))):
            idx += 1
            enemies.append({
                "id": f"e{idx}",
                "name": group["name"],
                "lv": group.get("lv", 1),
                "hp": group["hp"], "maxHp": group["hp"],
                "atk": group["atk"], "def": group["def"],
                "speed": group.get("speed", 1.0),
                "bounty": group.get("bounty", {"exp": 10, "money": 8}),
                "dropTable": group.get("dropTable"),
            })
    return {
        "seg": seg_meta.get("seg"),
        "seed": seg_meta.get("seed", 0),
        "party": [
            {"id": m["id"], "name": m.get("name", "队员"),
             "hp": m["hp"], "maxHp": m.get("maxHp", m["hp"]),
             "atk": m["atk"], "def": m.get("def", 3)}
            for m in party
        ],
        "enemies": enemies,
        "round": 0,
    }


def _damage(rng: random.Random, atk: int, dfn: int) -> Dict[str, Any]:
    """伤害 = max(1, atk*浮动 - def)；10% 暴击 ×1.5。"""
    base = max(1, round(atk * rng.uniform(0.85, 1.15)) - dfn)
    crit = rng.random() < CRIT_P
    dmg = round(base * CRIT_MULT) if crit else base
    return {"dmg": max(1, dmg), "crit": crit}


def _pick_drop(rng: random.Random, table: Optional[List[Dict[str, Any]]]) -> str:
    t = table if table else DEFAULT_DROP_TABLE
    total = sum(x.get("w", 1) for x in t)
    roll = rng.uniform(0, total)
    acc = 0.0
    for x in t:
        acc += x.get("w", 1)
        if roll <= acc:
            return x["name"]
    return t[-1]["name"]


def settle_round(battle: Dict[str, Any], seed: Optional[int] = None) -> Dict[str, Any]:
    """推进一个回合：按速度排序出手，任一方全灭即终局。返回战报。"""
    rng = random.Random(seed if seed is not None else battle["seed"] + battle["round"])
    battle["round"] += 1
    log: List[str] = []

    # 出手序列：速度降序（敌人略占先手优势：同速敌先动）
    actors = ([("enemy", e) for e in battle["enemies"] if e["hp"] > 0] +
              [("ally", a) for a in battle["party"] if a["hp"] > 0])
    actors.sort(key=lambda p: (-p[1].get("speed", 1.0), 0 if p[0] == "enemy" else 1))

    allies_down = enemies_down = 0
    for side, unit in actors:
        if unit["hp"] <= 0:
            continue
        if side == "ally":
            targets = [e for e in battle["enemies"] if e["hp"] > 0]
            if not targets:
                break
            tgt = targets[0]
            hit = _damage(rng, unit["atk"], tgt["def"])
            tgt["hp"] = max(0, tgt["hp"] - hit["dmg"])
            log.append(f"{unit['name']} 击中 {tgt['name']} -{hit['dmg']}"
                       + ("（暴击！）" if hit["crit"] else ""))
            if tgt["hp"] <= 0:
                log.append(f"{tgt['name']} 被击倒")
        else:
            targets = [a for a in battle["party"] if a["hp"] > 0]
            if not targets:
                break
            tgt = targets[0]
            hit = _damage(rng, unit["atk"], tgt["def"])
            tgt["hp"] = max(0, tgt["hp"] - hit["dmg"])
            log.append(f"{unit['name']} 袭击 {tgt['name']} -{hit['dmg']}"
                       + ("（暴击！）" if hit["crit"] else ""))
            if tgt["hp"] <= 0:
                log.append(f"{tgt['name']} 倒下")

    allies_down = sum(1 for a in battle["party"] if a["hp"] <= 0)
    enemies_down = sum(1 for e in battle["enemies"] if e["hp"] <= 0)
    outcome = "ongoing"
    if enemies_down == len(battle["enemies"]):
        outcome = "victory"
    elif allies_down == len(battle["party"]):
        outcome = "defeat"
    return {"round": battle["round"], "outcome": outcome, "log": log}


def settle_rewards(battle: Dict[str, Any], rng_seed: Optional[int] = None) -> Dict[str, Any]:
    """终局奖励：胜利时结 bounty + 概率尸体宝箱；失败无奖励。"""
    rng = random.Random(rng_seed if rng_seed is not None else battle["seed"])
    if any(e["hp"] > 0 for e in battle["enemies"]):
        return {"exp": 0, "money": 0, "items": [], "victory": False}
    exp = sum(e["bounty"].get("exp", 10) for e in battle["enemies"])
    money = sum(e["bounty"].get("money", 8) for e in battle["enemies"])
    items: List[Dict[str, Any]] = []
    for e in battle["enemies"]:
        if rng.random() < KILL_DROP_CHEST_P:
            items.append({"name": _pick_drop(rng, e.get("dropTable")), "icon": "🎁",
                          "type": "loot", "value": 1})
    return {"exp": exp, "money": money, "items": items, "victory": True,
            "kills": len(battle["enemies"])}
