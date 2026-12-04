# convoy_vehicle.py - 末日车队 · 载具状态机（纯后端、可单测）
#
# 每辆车：耐久 / 油量 / 载重 / 速度 / 车型。油料是行进核心资源，雨夜加倍消耗；
# 车辆损坏 → 抛锚事件 → 修理/弃车抉择。多车编队允许分担。

from typing import Dict, Any, List, Optional

# 天气油耗倍率
WEATHER_FUEL_MULT = {
    "晴": 1.0, "昏": 1.0, "晨": 1.0, "阴": 1.0,
    "雾": 1.1, "夜": 1.2, "沙暴": 1.4, "雨夜": 1.3, "任意": 1.0,
}

DURABILITY_DAMAGED = 30   # 低于此值 = 受损
FUEL_PER_SEG = 6          # 每段基础油耗（满油约 16 段）


def make_vehicle(vehicle_id: str, name: str, kind: str = "皮卡",
                 fuel: int = 100, durability: int = 100,
                 cargo_cap: int = 6) -> Dict[str, Any]:
    return {
        "id": vehicle_id,
        "name": name,
        "kind": kind,
        "fuel": max(0, min(100, fuel)),
        "durability": max(0, min(100, durability)),
        "cargoCap": cargo_cap,
        "cargo": [],
    }


def state_of(v: Dict[str, Any]) -> str:
    if v["durability"] <= 0 or v["fuel"] <= 0:
        return "broken"
    if v["durability"] < DURABILITY_DAMAGED:
        return "damaged"
    return "running"


def consume_fuel(v: Dict[str, Any], weather: str = "晴",
                 amount: Optional[float] = None) -> Dict[str, Any]:
    """推进一段的油耗；返回 {fuel, state, broke}。"""
    mult = WEATHER_FUEL_MULT.get(weather, 1.0)
    used = (amount if amount is not None else FUEL_PER_SEG) * mult
    v["fuel"] = max(0, round(v["fuel"] - used, 1))
    broke = v["fuel"] <= 0
    return {"fuel": v["fuel"], "state": state_of(v), "broke": broke}


def take_damage(v: Dict[str, Any], dmg: int) -> Dict[str, Any]:
    v["durability"] = max(0, v["durability"] - dmg)
    return {"durability": v["durability"], "state": state_of(v)}


def repair(v: Dict[str, Any], amount: int, parts: int) -> Dict[str, Any]:
    """消耗零件修理耐久；零件不足返回失败。"""
    if parts <= 0:
        return {"ok": False, "reason": "零件不足", "durability": v["durability"]}
    v["durability"] = min(100, v["durability"] + amount)
    return {"ok": True, "durability": v["durability"], "partsLeft": parts - 1,
            "state": state_of(v)}


def refuel(v: Dict[str, Any], units: int, cans: int) -> Dict[str, Any]:
    """消耗油桶加油；油桶不足返回失败。"""
    if cans <= 0:
        return {"ok": False, "reason": "无油桶", "fuel": v["fuel"]}
    v["fuel"] = min(100, v["fuel"] + units)
    return {"ok": True, "fuel": v["fuel"], "cansLeft": cans - 1}


def fleet_status(fleet: List[Dict[str, Any]]) -> Dict[str, Any]:
    running = [v["id"] for v in fleet if state_of(v) == "running"]
    damaged = [v["id"] for v in fleet if state_of(v) == "damaged"]
    broken = [v["id"] for v in fleet if state_of(v) == "broken"]
    avg_fuel = round(sum(v["fuel"] for v in fleet) / len(fleet), 1) if fleet else 0
    return {
        "running": running, "damaged": damaged, "broken": broken,
        "avgFuel": avg_fuel, "anyBroken": bool(broken),
    }
