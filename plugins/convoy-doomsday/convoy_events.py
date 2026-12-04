# convoy_events.py - 末日车队 · 商店 / NPC / 分叉抉择（纯后端、可单测）
#
# 货架由段类型 + seed 生成；货币为废土瓶盖。NPC 原型按 seed 抽取，
# 互动结果（交易 / 招募 / 敌对）由 attitude 与抉择共同决定。

import random
from typing import Dict, Any, List, Optional

# 商品池：type = consumable / vehicle / weapon
SHOP_POOL: List[Dict[str, Any]] = [
    {"id": "food", "name": "干粮", "price": 12, "type": "consumable", "icon": "🍞"},
    {"id": "medkit", "name": "急救包", "price": 28, "type": "consumable", "icon": "🧰", "heal": 30},
    {"id": "fuel_can", "name": "油桶", "price": 22, "type": "vehicle", "icon": "🛢"},
    {"id": "parts", "name": "修理零件", "price": 18, "type": "vehicle", "icon": "🔧"},
    {"id": "blade", "name": "近战武器", "price": 40, "type": "weapon", "icon": "🗡"},
]

NPC_ARCHETYPES = [
    {"id": "trader", "name": "流动商贩", "attitude": "trade", "desc": "愿意用物资交换瓶盖或零件"},
    {"id": "rescue", "name": "被困幸存者", "attitude": "rescue", "desc": "请求搭车，入队后可担任队员"},
    {"id": "refugee", "name": "搭车客", "attitude": "neutral", "desc": "谨慎观望，可能分享消息"},
    {"id": "raider", "name": "路霸", "attitude": "hostile", "desc": "索要买路财，不给就动手"},
]

NPC_NAMES = ["阿岚", "老周", "麦琪", "石头", "妮娜", "大块头", "口哨", "哑叔"]

FORKS = [
    {"branch": "north", "label": "北行 · 废墟城区", "desc": "搜刮物资概率高，可能遭遇路霸伏击"},
    {"branch": "south", "label": "南行 · 郊野农田", "desc": "路况平缓油耗低，可遇到搭车幸存者"},
]


def open_shop(seed: int, tier: int = 1) -> List[Dict[str, Any]]:
    """按种子抽取 3~4 件货架商品，价格随 tier 浮动。"""
    rng = random.Random(seed)
    count = rng.randint(3, 4)
    picks = rng.sample(SHOP_POOL, min(count, len(SHOP_POOL)))
    items: List[Dict[str, Any]] = []
    for g in picks:
        price = max(1, round(g["price"] * (1 + 0.15 * (tier - 1)) * rng.uniform(0.9, 1.1)))
        items.append({**g, "price": price, "stock": rng.randint(1, 3)})
    return items


def buy_item(shop: List[Dict[str, Any]], money: int, item_id: str) -> Dict[str, Any]:
    """购买一件商品：校验库存与瓶盖，扣款并返回剩余瓶盖与所得物品。"""
    for item in shop:
        if item["id"] != item_id:
            continue
        if item["stock"] <= 0:
            return {"ok": False, "reason": "已售罄", "money": money}
        if money < item["price"]:
            return {"ok": False, "reason": "瓶盖不足", "money": money}
        item["stock"] -= 1
        return {"ok": True, "money": money - item["price"], "item": {
            "id": item["id"], "name": item["name"], "type": item["type"], "icon": item["icon"],
        }}
    return {"ok": False, "reason": "商品不存在", "money": money}


def fork_options(seed: int) -> List[Dict[str, Any]]:
    """生成分叉路选项（两条路线，顺序随种子打乱）。"""
    rng = random.Random(seed)
    opts = list(FORKS)
    rng.shuffle(opts)
    return [{"branch": o["branch"], "label": o["label"], "desc": o["desc"]} for o in opts]


def meet_npc(seed: int) -> Dict[str, Any]:
    """按种子抽取一名路段 NPC（原型 + 名字 + 态度）。"""
    rng = random.Random(seed)
    arch = rng.choice(NPC_ARCHETYPES)
    name = rng.choice(NPC_NAMES)
    return {"archetypeId": arch["id"], "name": name, "attitude": arch["attitude"],
            "desc": arch["desc"]}


def resolve_interact(npc: Dict[str, Any], choice: str) -> Dict[str, Any]:
    """
    处理 NPC 互动抉择。choice: trade / rescue / refuse / fight。
    返回结果标记，供上层写账本与结算奖励。
    """
    attitude = npc.get("attitude")
    if attitude == "trade":
        return {"outcome": "trade" if choice == "trade" else "neutral", "joined": False}
    if attitude == "rescue":
        return {"outcome": "rescue" if choice == "rescue" else "neutral",
                "joined": choice == "rescue"}
    if attitude == "hostile":
        return {"outcome": "fight" if choice == "fight" else "extorted", "joined": False}
    return {"outcome": "neutral", "joined": False}
