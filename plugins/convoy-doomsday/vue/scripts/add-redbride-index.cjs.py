#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「红衣新娘」预制副本条目写进 maps/dungeon/index.json（幂等：按 id 覆盖）。"""
import io, json, os, collections

P = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "maps", "dungeon", "index.json")
P = os.path.normpath(P)

with io.open(P, encoding="utf-8") as f:
    idx = json.load(f, object_pairs_hook=collections.OrderedDict)

entry = collections.OrderedDict()
entry["id"] = "redBride"
entry["title"] = "红衣新娘"
entry["file"] = "redBride.json"
entry["kind"] = "story"
entry["type"] = "weird"
entry["width"] = 32
entry["height"] = 20
entry["weather"] = "阴"
entry["time"] = "深夜"
entry["desc"] = "城郊「喜鹊楼」——末世前是专做阴婚的红娘喜铺。铺子最里面挂着一件红嫁衣，样衣，试过的人都「没回来」。"
entry["source"] = "proto-slice"

# ★ 交互点：kind 与 Tiled 对象层名字必须**一字不差**（宿主的载体校验按名字匹配）
entry["interacts"] = [
    {"kind": "轿子", "desc": "空轿子。轿杆是热的 —— 刚才还有人抬过。", "action": "story", "seq": 0},
    {"kind": "纸人堆", "desc": "一堆白纸糊的童像，嘴上都贴着「噤声」纸条。", "action": "explore"},
    {"kind": "守夜人", "desc": "他提着一盏灭着的灯，一直在看墙上的划痕。", "action": "talk"},
    {"kind": "喜帖", "desc": "烛灭之前，别让她看见光。——落款是一个时辰前", "action": "truth"},
    {"kind": "媒婆", "desc": "一个满面皱纹的老妪，正在数货架上的嫁妆盒。", "action": "talk"},
    {"kind": "划痕墙", "desc": "墙上每隔一格一道划痕。你数到第二十三道，就数不下去了。", "action": "truth"},
    {"kind": "铜镜", "desc": "镜里的人穿着同一件嫁衣。", "action": "truth"},
    {"kind": "红烛", "desc": "一支还没点的红烛。烛台是热的。", "action": "toggle", "init_state": "off"},
]

entry["objectives"] = [
    {"type": "explore", "count": 1, "desc": "活着走出去", "at": {"x": 14, "y": 6, "r": 3.5}}
]

entry["rewards"] = [{"name": "干粮", "count": 1}]

# ★★★ 诡异内容块：设定层 / 规则层（五元组）/ 表现层
w = collections.OrderedDict()

# —— 设定层 ——
w["setting"] = collections.OrderedDict([
    ("origin", "城郊「喜鹊楼」——末世前是婚庆一条街尽头的阴婚红娘喜铺"),
    ("heart", "有人亲口回答她一次"),
    ("truth", [
        "红衣新娘不是人 —— 是那件被反复试穿的红嫁衣",
        "试它的是同一个人：二十三年前那场婚礼的新娘",
        "她等的不是新郎，是一句「我愿意」",
    ]),
    ("tell", "墙上每隔一格一道划痕，数到二十三就断了；喜帖上同一个名字被反复描过；铜镜里穿着同一件嫁衣的人"),
])

# —— 表现层：真相碎片（坐标 = 世界坐标）——
w["truths"] = [
    {"id": "t_scratch", "name": "划痕墙", "desc": "墙上每隔一格一道划痕。你数到第二十三道，就数不下去了。", "at": {"x": 5, "y": -7}},
    {"id": "t_notice", "name": "喜帖", "desc": "烛灭之前，别让她看见光。落款是一个时辰前——同一个名字被描了很多遍。", "at": {"x": -6, "y": 3}},
    {"id": "t_mirror", "name": "铜镜", "desc": "镜子里的人穿着同一件嫁衣。她抬起头看你。", "at": {"x": 11, "y": -2}},
]

# —— 表现层：boss（数值由宿主按 dangerLv 程序算，这里只给形态与阶段）——
w["boss"] = collections.OrderedDict([
    ("id", "bride"),
    ("name", "红衣新娘"),
    ("desc", "盖头遮脸，站着不动。她的名字从帘子后面传出来。"),
    ("entityType", "ZOMBIE"),
    ("at", {"x": 12, "y": -8}),
    ("phases", [
        {"id": "p1", "until": 1, "immune": True, "desc": "她只是站着，谁也伤不了她"},
        {"id": "p2", "until": 2, "reduce": 0.9, "desc": "嫁衣显形了，伤害几乎打不动"},
        {"id": "p3", "until": 99, "desc": "红烛燃尽 —— 现在可以杀死她了"},
    ]),
    ("onKill", {"drop": "红嫁衣", "count": 1}),
])

# —— 表现层：野怪（onHit = 撞到你时帮你违规）——
w["mobs"] = [
    {"id": "paper", "name": "纸扎童", "desc": "白纸糊的童像，纸面画着红腮，嘴上贴着「噤声」纸条。",
     "entityType": "GOBLIN", "count": 3, "onHit": "noise", "onHitPunish": "hp", "at": {"x": -6, "y": -4}},
    {"id": "hag", "name": "提灯婆", "desc": "佝偻老妪，提一盏纸灯。",
     "entityType": "WITCH", "count": 1, "onHit": "state", "onHitPoint": "红烛", "onHitPunish": "hp", "at": {"x": -2, "y": 1}},
    {"id": "horse", "name": "纸马", "desc": "纸扎白马，没有眼睛。",
     "entityType": "ZOMBIE", "count": 2, "onHit": "back", "onHitPunish": "hp", "at": {"x": 1, "y": -2}},
]

# —— 表现层：NPC（旁观者，负责把线索 tell 指给玩家）——
w["npcs"] = [
    {"id": "watchman", "name": "守夜人", "desc": "提一盏灭着的灯，一直在看墙上的划痕。", "at": {"x": -10, "y": -1}},
    {"id": "matchmaker", "name": "媒婆", "desc": "满面皱纹的新娘媒人，正在数货架上的嫁妆盒。", "at": {"x": 0, "y": -5}},
]

# —— 表现层：命名禁区（内堂 = 红帘后面那一间，p1/p2 踩进去即违规）——
w["areas"] = [
    {"id": "bride_inner", "name": "内堂", "x": 12, "y": -8, "w": 5, "h": 5},
]

# —— 规则层：五元组（忌讳 + 载体 + 线索 + 触发 + 惩罚 + 阶段）——
#   ★ activeUntil=0 → 全阶段生效；=2 → p1/p2 生效，p3（决战）撤掉。
#   p3 撤掉的四条：声音（别出声）/ 空间（别进内堂）/ 光（别点亮红烛）/ 回头（别往回走）——
#   它们是「仪式期」的禁忌；p3 红烛燃尽、她不再需要仪式保护 → 战斗线必须放得开。
#   （不撤「别出声」的话：普攻 = 出声 = 违规 = 当场失败 → boss 永远打不死，A 结局无解。）
w["rules"] = [
    {"id": "r_voice", "text": "别出声", "forbid": "noise", "carrier": "纸扎童",
     "tell": "纸人堆上的「噤声」纸条", "punish": "fail", "activeFrom": 1, "activeUntil": 2},
    {"id": "r_box", "text": "别开嫁妆箱", "forbid": "loot", "carrier": "嫁妆箱",
     "tell": "媒婆的台词：穿上的都回不来", "punish": "fail", "activeFrom": 1, "activeUntil": 0},
    {"id": "r_count", "text": "最多只开一个箱", "forbid": "count", "limit": 1, "carrier": "嫁妆箱",
     "tell": "喜帖角注：只取一件", "punish": "fail", "activeFrom": 1, "activeUntil": 0},
    {"id": "r_candle", "text": "别点亮红烛", "forbid": "state", "point": "红烛", "value": "on", "carrier": "红烛",
     "tell": "喜帖：烛灭之前，别让她看见光", "punish": "fail", "activeFrom": 1, "activeUntil": 2},
    {"id": "r_room", "text": "别进内堂", "forbid": "area", "carrier": "内堂",
     "tell": "帘上的对联：新人未至", "punish": "fail", "activeFrom": 1, "activeUntil": 2},
    {"id": "r_time", "text": "别待太久", "forbid": "timer", "limit": 240, "carrier": "环境",
     "tell": "喜帖落款的一炷香时间", "punish": "fail", "activeFrom": 1, "activeUntil": 0},
    {"id": "r_back", "text": "别往回走", "forbid": "back", "carrier": "环境",
     "tell": "划痕墙：回来的路会变长", "punish": "fail", "activeFrom": 1, "activeUntil": 2},
]

# —— 表现层：结局矩阵（SSS→D，取第一个达成的档位）——
w["endings"] = [
    {"rank": "SSS", "label": "我愿意", "need": {"truths": 3, "choice": "answer"},
     "text": "你说出了那三个字。她愣了很久，然后像水一样化开。",
     "reward": [{"name": "红嫁衣", "count": 1}, {"name": "荧光石", "count": 3}]},
    {"rank": "SS", "label": "亲手了结", "need": {"bossKilled": True},
     "text": "红衣散了。地上只剩一只空袖子。",
     "reward": [{"name": "红嫁衣", "count": 1}, {"name": "废铁零件", "count": 2}]},
    {"rank": "S", "label": "知情者", "need": {"truths": 3},
     "text": "你知道发生了什么。你什么也没说。",
     "reward": [{"name": "荧光石", "count": 2}, {"name": "银簪", "count": 1}]},
    {"rank": "A", "label": "半个答案", "need": {"truths": 1},
     "text": "你只知道了一半，剩下那一半留在楼里。",
     "reward": [{"name": "荧光石", "count": 1}]},
    {"rank": "B", "label": "活着", "need": {"surviveSec": 60, "interacts": 3},
     "text": "你什么都没弄明白，但你活着出来了。",
     "reward": [{"name": "干粮", "count": 1}]},
    {"rank": "C", "label": "没死", "need": {"surviveSec": 60},
     "text": "你只是没死。",
     "reward": [{"name": "荧光石", "count": 1}]},
    {"rank": "D", "label": "转身就走", "need": {},
     "text": "你在门口就退了回去。",
     "reward": []},
]

# —— 剧情：入场 + 触发点 + 心结点 ——
w["story"] = collections.OrderedDict([
    ("intro", {"who": "喜鹊楼", "text": "门上的红纸还湿着。你推门进去，轿子空着，红烛却已经点了一半。"}),
    ("beats", [
        {"seq": 0, "at": "轿子", "who": "？？？", "text": "轿杆是热的。刚才还有人抬过。"},
        {"seq": 1, "at": "守夜人", "who": "守夜人", "text": "……（他朝墙上的划痕指了指，然后捂住你的嘴）"},
        {"seq": 3, "at": "媒婆", "who": "媒婆", "text": "穿上的都回不来。你要当第三个？"},
    ]),
    ("choice", collections.OrderedDict([
        ("who", "红衣新娘"),
        ("text", "你也是来试的吗？……那你愿意吗？"),
        ("point", "铜镜"),
        ("options", [
            {"id": "answer", "text": "我愿意"},
            {"id": "late", "text": "对不起，我来晚了"},
            {"id": "silent", "text": "（沉默，转身离开）"},
        ]),
    ])),
])

w["surviveSec"] = 240

entry["weird"] = w

# ★ 写入（按 id 覆盖，幂等）
dungeons = idx.get("dungeons")
if not isinstance(dungeons, list):
    dungeons = []
    idx["dungeons"] = dungeons
replaced = False
for i, d in enumerate(dungeons):
    if isinstance(d, dict) and d.get("id") == "redBride":
        dungeons[i] = entry
        replaced = True
        break
if not replaced:
    dungeons.append(entry)

idx["updated"] = "2026-12-15"

with io.open(P, "w", encoding="utf-8") as f:
    json.dump(idx, f, ensure_ascii=False, indent=1)

print("index.json 已更新：%s（dungeons=%d）" % (P, len(dungeons)))
