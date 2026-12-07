# entry.py - 末日车队插件后端入口（M0 骨架，继承自 field-survival）
# 职责：路段编排、事件结算、奖励发放、与角色参数卡联动
"""
末日车队 - 后端插件
当前继承自末日车队的能力（待按方案裁剪/新增）：
1. 游戏初始化、敌人波次与难度系数
2. 奖励发放：将经验/金钱/物品写入角色参数卡
3. 事件记录：记录游戏过程到会话日志
"""

import json
import random
import math
from typing import Dict, Any, Optional, List

from convoy_window import ConvoyWindow, DEFAULT_MAX_WINDOW
from convoy_segment import SegmentAssembler
from convoy_vehicle import (
    make_vehicle, fleet_status, consume_fuel, take_damage, repair, refuel,
)
from convoy_events import open_shop, buy_item, fork_options, meet_npc, resolve_interact
from convoy_combat import start_battle, settle_round, settle_rewards

CONVOY_STATE_KEY = "convoy"
_ASSEMBLER = SegmentAssembler()

# ============================================================
# 难度配置
# ============================================================
DIFFICULTY_CONFIG = {
    '简单': {'enemy_hp_mult': 0.7, 'enemy_atk_mult': 0.6, 'reward_mult': 1.3, 'wave_count': 3},
    '普通': {'enemy_hp_mult': 1.0, 'enemy_atk_mult': 1.0, 'reward_mult': 1.0, 'wave_count': 5},
    '困难': {'enemy_hp_mult': 1.5, 'enemy_atk_mult': 1.4, 'reward_mult': 0.8, 'wave_count': 7}
}


# ============================================================
# 角色战斗属性计算
# ============================================================
def calc_character_stats(character_data: Dict, difficulty: str = '普通') -> Dict:
    """
    根据角色参数卡计算战斗属性
    character_data: 角色参数卡 JSON
    """
    diff = DIFFICULTY_CONFIG.get(difficulty, DIFFICULTY_CONFIG['普通'])

    # 基础属性（从参数卡读取或默认值）
    base_hp = character_data.get('属性', {}).get('生命值', 100)
    base_atk = character_data.get('属性', {}).get('攻击力', 20)
    base_def = character_data.get('属性', {}).get('防御力', 10)
    level = character_data.get('等级', 1)

    # 等级加成
    level_bonus_hp = (level - 1) * 10
    level_bonus_atk = (level - 1) * 3
    level_bonus_def = (level - 1) * 2

    max_hp = base_hp + level_bonus_hp
    atk = math.floor((base_atk + level_bonus_atk) * diff.get('enemy_hp_mult', 1.0))
    defense = base_def + level_bonus_def

    return {
        'hp': max_hp,
        'maxHp': max_hp,
        'atk': atk,
        'def': defense,
        'level': level,
        'exp': character_data.get('经验', 0),
        'expToNext': character_data.get('升级经验', 100),
        'gold': character_data.get('金钱', 0)
    }


# ============================================================
# 敌人生成
# ============================================================
def generate_enemies(party: List[str], difficulty: str, wave: int = 1) -> List[Dict]:
    """
    生成一波敌人
    party: 参战角色列表（用于计算数量）
    difficulty: 难度
    wave: 当前波次
    """
    diff_cfg = DIFFICULTY_CONFIG.get(difficulty, DIFFICULTY_CONFIG['普通'])
    party_size = max(1, len(party))
    enemy_count = min(2 + wave, 6)  # 每波敌人数

    enemies = []
    for i in range(enemy_count):
        level = wave + i
        hp = math.floor(60 * diff_cfg['enemy_hp_mult'] * (1 + wave * 0.3))
        enemies.append({
            'id': f'enemy_{wave}_{i}',
            'name': f'野外怪物 {wave}-{i + 1}',
            'level': level,
            'hp': hp,
            'maxHp': hp,
            'atk': math.floor(12 * diff_cfg['enemy_atk_mult'] * (1 + wave * 0.2)),
            'def': math.floor(6 * diff_cfg['enemy_hp_mult']),
            'gold': math.floor(10 * level * diff_cfg.get('reward_mult', 1.0)),
            'exp': math.floor(15 * level * diff_cfg.get('reward_mult', 1.0)),
            'skills': [
                {'name': '撕咬', 'damage': math.floor(10 * diff_cfg['enemy_atk_mult']), 'cd': 2},
                {'name': '怒吼', 'damage': math.floor(20 * diff_cfg['enemy_atk_mult']), 'cd': 5}
            ]
        })
    return enemies


# ============================================================
# 奖励计算
# ============================================================
def calc_rewards(enemies_killed: List[Dict], difficulty: str) -> Dict:
    """
    计算击杀奖励
    enemies_killed: 被击杀的敌人列表
    """
    diff_cfg = DIFFICULTY_CONFIG.get(difficulty, DIFFICULTY_CONFIG['普通'])
    total_exp = sum(e.get('exp', 0) for e in enemies_killed)
    total_gold = sum(e.get('gold', 0) for e in enemies_killed)

    # 掉落物品
    items = []
    for e in enemies_killed:
        if random.random() < 0.3:
            items.append({
                'name': '随机宝石',
                'icon': '💎',
                'type': 'treasure',
                'value': random.randint(20, 50)
            })
        if random.random() < 0.5:
            items.append({
                'name': '恢复药水',
                'icon': '🧪',
                'type': 'consumable',
                'heal': 30
            })

    return {
        'exp': math.floor(total_exp * diff_cfg.get('reward_mult', 1.0)),
        'gold': math.floor(total_gold * diff_cfg.get('reward_mult', 1.0)),
        'items': items,
        'victory': True,
        'wave_cleared': len(enemies_killed)
    }


# ============================================================
# 奖励发放（写入角色参数卡）
# ============================================================
def apply_rewards_to_character(character_data: Dict, rewards: Dict) -> Dict:
    """
    将奖励写入角色参数卡
    返回更新后的角色数据
    """
    updated = dict(character_data)

    # 更新金钱
    current_gold = updated.get('金钱', 0)
    updated['金钱'] = current_gold + rewards.get('gold', 0)

    # 更新经验
    current_exp = updated.get('经验', 0)
    new_exp = current_exp + rewards.get('exp', 0)
    updated['经验'] = new_exp

    # 检查升级
    exp_to_next = updated.get('升级经验', 100)
    level = updated.get('等级', 1)
    leveled_up = False

    while new_exp >= exp_to_next:
        new_exp -= exp_to_next
        level += 1
        exp_to_next = math.floor(exp_to_next * 1.5)
        leveled_up = True

    updated['经验'] = new_exp
    updated['等级'] = level
    updated['升级经验'] = exp_to_next

    # 更新属性（升级加成）
    if leveled_up:
        attrs = updated.get('属性', {})
        attrs['生命值'] = attrs.get('生命值', 100) + 10
        attrs['攻击力'] = attrs.get('攻击力', 20) + 3
        attrs['防御力'] = attrs.get('防御力', 10) + 2
        updated['属性'] = attrs

    # 记录获得物品
    if rewards.get('items'):
        inventory = updated.get('背包', [])
        inventory.extend(rewards['items'])
        updated['背包'] = inventory

    return updated


# ============================================================
# 主处理函数（由 MiniGameAgent 调用）
# ============================================================
async def handle_action(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """
    统一入口：处理来自前端插件的所有请求

    action: 操作类型
    params: 请求参数
    state: 游戏状态（session 级别）
    context: 执行上下文（session_id, user_id 等）
    """
    handlers = {
        'init': handle_init,
        'spawn_wave': handle_spawn_wave,
        'apply_rewards': handle_apply_rewards,
        'end_game': handle_end_game,
        'get_character_stats': handle_get_character_stats,
        'convoy_init': handle_convoy_init,
        'convoy_drive': handle_convoy_drive,
        'convoy_register_segment': handle_convoy_register_segment,
        'convoy_assemble_segment': handle_convoy_assemble_segment,
        'convoy_fleet': handle_convoy_fleet,
        'convoy_shop': handle_convoy_shop,
        'convoy_npc': handle_convoy_npc,
        'convoy_fork': handle_convoy_fork,
        'convoy_battle': handle_convoy_battle,
        'convoy_interact': handle_convoy_interact,
        'convoy_scavenge': handle_convoy_scavenge,
        'ai_query_state': handle_ai_query_state,
        'ai_kill': handle_ai_kill,
        'ai_clear_vfx': handle_ai_clear_vfx,
        'ai_spawn': handle_ai_spawn,
    }

    handler = handlers.get(action)
    if not handler:
        return {'error': f'Unknown action: {action}', 'code': 400}

    try:
        return await handler(action, params, state, context)
    except Exception as e:
        return {'error': str(e), 'code': 500}


async def handle_init(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """游戏初始化"""
    party = params.get('party', [])
    difficulty = params.get('difficulty', '普通')

    # 获取角色战斗属性
    party_stats = {}
    for char_id in party:
        # 实际应从数据库读取角色参数卡
        char_data = state.get(f'char_{char_id}', {
            '等级': 1, '经验': 0, '金钱': 0,
            '属性': {'生命值': 100, '攻击力': 20, '防御力': 10}
        })
        party_stats[char_id] = calc_character_stats(char_data, difficulty)

    # 初始波次
    enemies = generate_enemies(party, difficulty, wave=1)
    diff_cfg = DIFFICULTY_CONFIG.get(difficulty, DIFFICULTY_CONFIG['普通'])

    return {
        'code': 0,
        'data': {
            'partyStats': party_stats,
            'enemies': enemies,
            'waveCount': diff_cfg['wave_count'],
            'difficultyConfig': diff_cfg
        }
    }


async def handle_spawn_wave(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """生成指定波次敌人"""
    party = params.get('party', [])
    difficulty = params.get('difficulty', '普通')
    wave = params.get('wave', 1)

    enemies = generate_enemies(party, difficulty, wave)

    return {'code': 0, 'data': {'enemies': enemies, 'wave': wave}}


async def handle_apply_rewards(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """发放奖励到角色"""
    rewards = params.get('rewards', {})
    character_ids = params.get('characterIds', [])

    results = {}
    for char_id in character_ids:
        char_key = f'char_{char_id}'
        char_data = state.get(char_key, {})
        updated = apply_rewards_to_character(char_data, rewards)
        state[char_key] = updated
        results[char_id] = updated

    return {'code': 0, 'data': {'updated': results}}


async def handle_end_game(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """结束游戏，汇总奖励"""
    enemies_killed = params.get('enemiesKilled', [])
    difficulty = params.get('difficulty', '普通')
    victory = params.get('victory', False)

    rewards = calc_rewards(enemies_killed, difficulty)
    rewards['victory'] = victory

    return {'code': 0, 'data': {'rewards': rewards}}


async def handle_get_character_stats(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """获取角色战斗属性"""
    char_id = params.get('characterId')
    difficulty = params.get('difficulty', '普通')

    if not char_id:
        return {'error': 'characterId required', 'code': 400}

    char_key = f'char_{char_id}'
    char_data = state.get(char_key, {})
    stats = calc_character_stats(char_data, difficulty)

    return {'code': 0, 'data': stats}


# ============================================================
# 末日车队 · 路段窗口（M1）
# ============================================================
def _load_window(state: Dict, context: Dict, seed_base: Optional[str] = None) -> ConvoyWindow:
    conv = state.setdefault(CONVOY_STATE_KEY, {})
    sid = context.get("session_id") or "default"
    return ConvoyWindow(conv, session_id=sid, seed_base=seed_base)


async def handle_convoy_init(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """初始化车队路段窗口，从 0 段出发。

    可选 params（来自 tbg 设定包 pack.json，M5）：
      templates   — 故事专属路段模板（按 id 覆盖内置兜底）
      archetypes  — 故事专属敌人图鉴
      stylePrefix — 故事专属生图风格前缀
      vehicles    — 故事专属载具定义（写入 fleet 初始编队）
    """
    global _ASSEMBLER
    if params.get("templates") or params.get("archetypes") or params.get("stylePrefix"):
        _ASSEMBLER = SegmentAssembler(
            templates=params.get("templates") or None,
            archetypes=params.get("archetypes") or None,
            style_prefix=params.get("stylePrefix"),
        )
    if params.get("vehicles"):
        state["fleet"] = [
            make_vehicle(v.get("id", f"v{i}"), v.get("name", f"载具{i}"),
                         v.get("kind", v.get("name", "载具")),
                         fuel=v.get("fuel", 100), durability=v.get("durability", 100),
                         cargo_cap=v.get("cargoCap", 6))
            for i, v in enumerate(params["vehicles"], 1)
        ]
        state["fleetPreset"] = params["vehicles"]
    w = _load_window(state, context, seed_base=params.get("seedBase"))
    state[CONVOY_STATE_KEY] = w.serialize()
    return {"code": 0, "data": w.serialize()}


async def handle_convoy_drive(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """车队移动到目标段号，返回待生成 / 被淘汰段号。"""
    target = int(params.get("target", 0))
    w = _load_window(state, context)
    result = w.move(target)
    state[CONVOY_STATE_KEY] = w.serialize()
    return {"code": 0, "data": result}


async def handle_convoy_register_segment(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """登记一段已生成的路段元数据（图 URL / 类型 / 天气等）。"""
    seg = int(params.get("seg"))
    meta = params.get("meta", {})
    w = _load_window(state, context)
    merged = w.register_segment(seg, meta)
    state[CONVOY_STATE_KEY] = w.serialize()
    return {"code": 0, "data": merged}


async def handle_convoy_assemble_segment(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """拼装一段待生成路段：挑模板 → 配天气/风险/敌人宝箱 → 组装 prompt 与衔接参考图。"""
    w = _load_window(state, context)
    seg = int(params.get("seg", w.current + 1))

    # 选已有图的邻段作为衔接参考（单侧）
    neighbor: Optional[Dict] = None
    for nb in (seg - 1, seg + 1):
        meta = w.get_segment(nb)
        if meta and meta.get("imageUrl"):
            neighbor = meta
            break

    meta = _ASSEMBLER.assemble(seg, w.seed_of(seg), neighbor)
    w.register_segment(seg, meta)
    state[CONVOY_STATE_KEY] = w.serialize()
    return {"code": 0, "data": meta}


# ============================================================
# 末日车队 · 载具 / 商店 / NPC / 分叉（M4）
# ============================================================
def _fleet(state: Dict) -> List[Dict]:
    if not state.get("fleet"):
        state["fleet"] = [
            make_vehicle("v1", "队长车", "皮卡"),
            make_vehicle("v2", "队友车", "吉普"),
        ]
    return state["fleet"]


async def handle_convoy_fleet(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """载具状态机：status / consume / damage / repair / refuel。"""
    fleet = _fleet(state)
    op = params.get("op", "status")
    if op == "status":
        return {"code": 0, "data": fleet_status(fleet)}

    vid = params.get("vehicleId")
    vehicle = next((v for v in fleet if v["id"] == vid), fleet[0])
    if op == "consume":
        result = consume_fuel(vehicle, params.get("weather", "晴"))
    elif op == "damage":
        result = take_damage(vehicle, int(params.get("dmg", 5)))
    elif op == "repair":
        result = repair(vehicle, int(params.get("amount", 20)), int(params.get("parts", 1)))
    elif op == "refuel":
        result = refuel(vehicle, int(params.get("units", 30)), int(params.get("cans", 1)))
    else:
        result = {"ok": False, "reason": "unknown op"}
    return {"code": 0, "data": {"vehicle": vehicle, "result": result,
                                "fleet": fleet_status(fleet)}}


async def handle_convoy_shop(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """商店：open 按种子开货架；buy 校验瓶盖并扣款。"""
    op = params.get("op", "open")
    if op == "open":
        seed = int(params.get("seed", 0))
        tier = int(params.get("tier", 1))
        state["shop"] = open_shop(seed, tier)
        return {"code": 0, "data": {"items": state["shop"], "money": state.get("money", 128)}}

    money = state.get("money", 128)
    result = buy_item(state.get("shop", []), money, params.get("itemId", ""))
    if result.get("ok"):
        state["money"] = result["money"]
    return {"code": 0, "data": result}


async def handle_convoy_npc(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """NPC：meet 按种子抽取；interact 按抉择结算态度。"""
    op = params.get("op", "meet")
    if op == "meet":
        state["npc"] = meet_npc(int(params.get("seed", 0)))
        return {"code": 0, "data": state["npc"]}
    result = resolve_interact(state.get("npc", {}), params.get("choice", ""))
    return {"code": 0, "data": result}


async def handle_convoy_fork(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """分叉路：按种子生成两条路线选项。"""
    state["fork"] = fork_options(int(params.get("seed", 0)))
    return {"code": 0, "data": {"options": state["fork"]}}


async def handle_convoy_battle(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """
    遭遇战（Python 侧复刻 field-survival 结算链口径）：
      start  — 由当前段 meta 展开敌人，建战斗会话（state["battle"]）
      round  — 推进一个回合，回传战报与终局判定
      auto   — 自动打完到终局，结算奖励并写入 money / party 状态
    车队成员状态由 params.party 或 state["party"] 提供（hp/atk/def）。
    """
    op = params.get("op", "auto")

    if op == "start":
        w = _load_window(state, context)
        seg_meta = params.get("segMeta") or w.get_segment(w.current) or {}
        party = params.get("party") or state.get("party") or [
            {"id": "p1", "name": "队长", "hp": 120, "maxHp": 120, "atk": 14, "def": 5},
        ]
        state["battle"] = start_battle(seg_meta, party)
        if not state["battle"]["enemies"]:
            state["battle"] = None
            return {"code": 0, "data": {"battle": None, "reason": "no enemies"}}
        return {"code": 0, "data": {"battle": state["battle"]}}

    battle = state.get("battle")
    if not battle:
        return {"code": 400, "error": "no battle session"}

    if op == "round":
        report = settle_round(battle)
        return {"code": 0, "data": {"report": report, "battle": battle}}

    # auto：循环到终局（上限 50 回合防死循环，超限判平局按失败处理）
    reports = []
    for _ in range(50):
        report = settle_round(battle)
        reports.append(report)
        if report["outcome"] != "ongoing":
            break
    rewards = settle_rewards(battle)
    if rewards.get("victory"):
        state["money"] = state.get("money", 128) + rewards["money"]
        # 胜后经验入账本：记到当前段 visited 痕迹
        w = _load_window(state, context)
        w.record_trace(battle.get("seg", state.get(CONVOY_STATE_KEY, {}).get("current", 0)),
                       {"type": "battle", "kills": rewards.get("kills", 0),
                        "exp": rewards["exp"], "money": rewards["money"]})
        state[CONVOY_STATE_KEY] = w.serialize()
    state["battle"] = None
    state["rewards"] = rewards
    return {"code": 0, "data": {"reports": reports, "rewards": rewards}}


# ============================================================
# 末日车队 · 互动统一入口 + 搜刮（M6）
# ============================================================
async def handle_convoy_interact(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """mcpTools convoy_interact 统一入口：shop / npc / fork / fleet 分发。"""
    op = params.get("op", "")
    w = _load_window(state, context)
    cur = w.get_segment(w.current) or {}
    seed = params.get("seed", cur.get("seed", w.current))

    if op == "shop_open":
        return await handle_convoy_shop(action, {"op": "open", "seed": seed,
                                                 "tier": 1}, state, context)
    if op == "buy":
        return await handle_convoy_shop(action, {"op": "buy",
                                                 "itemId": params.get("itemId", "")},
                                        state, context)
    if op == "npc_meet":
        return await handle_convoy_npc(action, {"op": "meet", "seed": seed}, state, context)
    if op == "npc_interact":
        return await handle_convoy_npc(action, {"op": "interact",
                                                "choice": params.get("choice", "")},
                                       state, context)
    if op == "fork":
        return await handle_convoy_fork(action, {"seed": seed}, state, context)
    if op == "fleet":
        return await handle_convoy_fleet(action, {"op": params.get("fleetOp", "status"),
                                                  **{k: v for k, v in params.items()
                                                     if k in ("vehicleId", "weather", "dmg",
                                                              "amount", "parts", "units", "cans")}},
                                         state, context)
    return {"code": 400, "error": f"unknown op: {op}"}


async def handle_convoy_scavenge(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """停车搜刮：开当前段宝箱 → 奖励入瓶盖 → 写账本；loot-ambush 野怪惊出后进入待战。"""
    import json as _json
    w = _load_window(state, context)
    seg_no = w.current
    cur = w.get_segment(seg_no)
    if not cur:
        return {"code": 400, "error": "当前段未就绪"}

    loot_total = {"exp": 0, "money": 0, "items": []}
    for chest in cur.get("chests", []):
        loot = chest.get("loot", {})
        loot_total["exp"] += loot.get("exp", 0)
        loot_total["money"] += loot.get("money", 0)
        if loot.get("item"):
            loot_total["items"].append(loot["item"])
    state["money"] = state.get("money", 128) + loot_total["money"]

    # 宝箱清空；伏击怪惊出（placement=loot-ambush）保留为可遇敌
    ambush = [e for e in cur.get("enemies", []) if e.get("placement") == "loot-ambush"]
    meta = dict(cur)
    meta["chests"] = []
    meta["enemies"] = ambush
    meta["scavenged"] = True
    w.register_segment(seg_no, meta)

    trace = {"type": "scavenge", **loot_total}
    w.record_trace(seg_no, trace)
    state[CONVOY_STATE_KEY] = w.serialize()

    lines = [f"搜刮完成：瓶盖 +{loot_total['money']}，经验 +{loot_total['exp']}"]
    if loot_total["items"]:
        lines.append("物资：" + "、".join(loot_total["items"]))
    if ambush:
        lines.append(f"惊出了 {ambush[0].get('name', '野怪')}！先用 query_state 查看再 kill_mob。")
    return {"code": 0, "data": {"loot": loot_total, "ambush": ambush,
                                "message": "\n".join(lines), "trace": trace}}


# ============================================================
# 末日车队 · mcpTools ai_* 权威操作（M6 宿主 AI 托管）
# ============================================================
def _battle_or_new(state: Dict, context: Dict) -> Dict:
    """取当前战斗会话；没有则按当前段敌人建一个（含伏击怪）。"""
    if state.get("battle"):
        return state["battle"]
    w = _load_window(state, context)
    cur = w.get_segment(w.current) or {}
    party = state.get("party") or [{"id": "p1", "name": "队长", "hp": 120, "maxHp": 120,
                                    "atk": 14, "def": 5}]
    b = start_battle(cur, party)
    if not b["enemies"]:
        raise ValueError("当前段没有敌人")
    state["battle"] = b
    return b


async def handle_ai_query_state(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """mcpTools read：车队实时状态摘要（宿主 AI 选目标用）。"""
    w = _load_window(state, context)
    cur = w.get_segment(w.current) or {}
    st = fleet_status(_fleet(state))
    battle = state.get("battle")
    enemies: List[Dict] = []
    if battle:
        enemies = list(battle["enemies"])
    else:
        idx = 0
        for g in cur.get("enemies", []):
            for _ in range(g.get("count", 1)):
                idx += 1
                enemies.append({"id": f"e{idx}", **g, "maxHp": g.get("hp")})
    seg_line = (
        f"seg={w.current} type={cur.get('type', '?')} weather={cur.get('weather', '?')} "
        f"time={cur.get('time', '?')} risk={cur.get('risk', '?')} "
        f"encounter={cur.get('encounter', 'normal')}"
    )
    fl = _fleet(state)
    fleet_line = " ".join(f"{v['name']}(fuel={v['fuel']},dur={v['durability']},{_bs(v)})" for v in fl)
    enemy_line = "; ".join(
        f"{e['id']}:{e.get('name', '?')} hp={e.get('hp', '?')}/{e.get('maxHp', '?')} atk={e.get('atk', '?')}"
        for e in enemies) or "无"
    chest_line = f"chests={len(cur.get('chests', []))}"
    return {"code": 0, "data": {
        "text": f"{seg_line} | money={state.get('money', 128)} {chest_line} | fleet: {fleet_line} | enemies: {enemy_line}",
        "seg": cur, "enemies": enemies, "fleet": fl,
        "money": state.get("money", 128),
        "inBattle": bool(battle),
    }}


def _bs(v: Dict) -> str:
    from convoy_vehicle import state_of
    return state_of(v)


async def handle_ai_kill(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """mcpTools action：对指定野怪一次普攻（权威结算）。全灭即结算奖励。"""
    target_id = params.get("targetId", "")
    b = _battle_or_new(state, context)
    tgt = next((e for e in b["enemies"] if e["id"] == target_id and e["hp"] > 0), None)
    if not tgt:
        alive = [e["id"] for e in b["enemies"] if e["hp"] > 0]
        return {"code": 400, "error": f"目标不存在或已倒下；存活目标: {alive}"}
    attacker = next((a for a in b["party"] if a["hp"] > 0), None)
    if not attacker:
        return {"code": 400, "error": "车队全员倒下，无法攻击"}
    from convoy_combat import _damage
    import random as _rnd
    hit = _damage(_rnd.Random(b.get("seed", 0) + b["round"]), attacker["atk"], tgt["def"])
    tgt["hp"] = max(0, tgt["hp"] - hit["dmg"])
    text = f"普攻 → {tgt['name']} -{hit['dmg']}" + ("（暴击！）" if hit["crit"] else "")

    victory = all(e["hp"] <= 0 for e in b["enemies"])
    rewards = None
    if victory:
        rewards = settle_rewards(b)
        state["money"] = state.get("money", 128) + rewards["money"]
        w = _load_window(state, context)
        w.record_trace(b.get("seg", w.current),
                       {"type": "battle", "kills": rewards.get("kills", 0),
                        "exp": rewards["exp"], "money": rewards["money"]})
        state[CONVOY_STATE_KEY] = w.serialize()
        state["battle"] = None
        text += f"；战斗胜利！经验 +{rewards['exp']}，瓶盖 +{rewards['money']}"
    else:
        state["battle"] = b
    return {"code": 0, "data": {"text": text, "target": tgt, "victory": victory,
                                "rewards": rewards}}


async def handle_ai_clear_vfx(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """车队模式为轻特效实现：无权威 vfx 列表，恒返回已清除 0 个。"""
    return {"code": 0, "data": {"text": "已清除 0 个特效（车队模式无 vfx）", "cleared": 0}}


async def handle_ai_spawn(action: str, params: Dict, state: Dict, context: Dict) -> Dict:
    """mcpTools action：在当前段刷野怪（图鉴与奖励口径与正常拼装一致）。"""
    w = _load_window(state, context)
    seg_no = w.current
    cur = w.get_segment(seg_no)
    if not cur:
        return {"code": 400, "error": "当前段未就绪"}
    archs = _ASSEMBLER.archetypes
    arch_id = params.get("archetypeId")
    arch = next((a for a in archs if a["id"] == arch_id), archs[0])
    count = max(1, min(6, int(params.get("count", 1))))
    group = {**arch, "count": count, "placement": "entry"}
    meta = dict(cur)
    meta["enemies"] = list(cur.get("enemies", [])) + [group]
    w.register_segment(seg_no, meta)
    state[CONVOY_STATE_KEY] = w.serialize()
    return {"code": 0, "data": {"text": f"已刷出 {count} 只 {arch['name']}（{arch['id']}）",
                                "spawned": group}}


# ============================================================
# 工具函数
# ============================================================
def get_state_key(session_id: str, key: str) -> str:
    """生成状态存储键"""
    return f'survival_{session_id}_{key}'


def serialize_game_log(rewards: Dict) -> str:
    """生成游戏日志文本"""
    lines = ['=== 末日车队 战斗报告 ===']
    lines.append(f"结果: {'胜利 ✓' if rewards.get('victory') else '失败 ✗'}")
    lines.append(f"获得经验: +{rewards.get('exp', 0)}")
    lines.append(f"获得金币: +{rewards.get('gold', 0)}")
    items = rewards.get('items', [])
    if items:
        lines.append('获得物品:')
        for item in items:
            lines.append(f"  {item.get('icon', '')} {item.get('name', '')}")
    return '\n'.join(lines)


# ============================================================
# 测试入口
# ============================================================
if __name__ == '__main__':
    # 简单测试
    print("=== 末日车队后端测试 ===")
    print(f"难度配置: {list(DIFFICULTY_CONFIG.keys())}")

    # 测试敌人生成
    enemies = generate_enemies(['角色1'], '普通', wave=2)
    print(f"\n生成波次2敌人: {len(enemies)}个")
    for e in enemies:
        print(f"  - {e['name']}: HP={e['hp']}, ATK={e['atk']}")

    # 测试奖励计算
    rewards = calc_rewards(enemies, '普通')
    print(f"\n奖励: EXP={rewards['exp']}, GOLD={rewards['gold']}")
    print(f"掉落物品: {[i['name'] for i in rewards['items']]}")

    # 测试奖励发放
    char = {'等级': 1, '经验': 50, '金钱': 100, '属性': {'生命值': 100, '攻击力': 20, '防御力': 10}}
    updated = apply_rewards_to_character(char, rewards)
    print(f"\n角色更新: 等级={updated['等级']}, 经验={updated['经验']}, 金钱={updated['金钱']}")
