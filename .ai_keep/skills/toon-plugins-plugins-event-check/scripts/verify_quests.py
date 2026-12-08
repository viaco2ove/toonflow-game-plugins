# -*- coding: utf-8 -*-
"""地图集主线/委托任务可用性静态验证（判定口径与 entry.ts 运行时同规则）

用法（cwd 任意）:
  python -I -X utf8 verify_quests.py "<map_design 下的故事目录名>"
  python -I -X utf8 verify_quests.py "黑塔：从超忆症开始成神" --flags
  python -I -X utf8 verify_quests.py "末世选择，从解析神明开始成神" --base "D:\\其他仓库\\workshops\\toonflow-field-survival\\map_design"

判定规则（与插件运行时代码同口径）:
  talk   → uid 在 quest.map 的 Actors 层有可交互对象（entity_type=NPC 等）
           并检查两个「计数死角」：proximity 专属按钮接管 / 名字命中任务板过滤
  kill   → 怪运行时名 = entity_types.enemies[].name_zh，双向 includes 匹配（不分图，跨全图统计）
  gather → events/maps/*.events.json 的 zone ai.items 采集产出（不分图，跨全图）
  arrive → 米坐标换算 tile = 米 + (w/2, h/2)；核对图内 / 与 comment 的 tile / eventZone 对应
  链结构 → lockedBy / onSuccess / onFail 引用完整性
  --flags → 事件 flag_check 等待 vs 链任务 flags.done / 事件 set_flag / 委托 flags 闭合检查

退出码: 0=无问题 1=有问题（供 CI / 脚本链使用）
"""
import json, os, re, sys, io, glob

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

args = sys.argv[1:]
flags_mode = "--flags" in args
args = [a for a in args if a != "--flags"]
story = args[0] if args else "末世选择，从解析神明开始成神"
base_override = None
if "--base" in args:
    i = args.index("--base")
    if i + 1 < len(args):
        base_override = args[i + 1]

# 仓库根 = scripts/ → 技能目录 → skills → .workbuddy-ai → 仓库根
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", "..", "..", ".."))
BASE = base_override or os.path.join(REPO, "workshops", "toonflow-field-survival", "map_design")
SB = os.path.join(BASE, story)
if not os.path.isdir(SB):
    print(f"[ERR] 故事目录不存在: {SB}")
    sys.exit(2)


def load(p):
    with open(os.path.join(SB, p), encoding="utf-8") as f:
        return json.load(f)


main = load(os.path.join("events", "任务事件", "main-quests.json"))
try:
    side = load(os.path.join("events", "任务事件", "quests.json"))
except FileNotFoundError:
    side = {"quests": []}
etypes = load("entity_types.json")

ZH = {}
for e in etypes.get("enemies", []):
    ZH[e.get("entity_type")] = e.get("name_zh") or e.get("description_zh") or e.get("name") or ""
ZH.update({e.get("entity_type"): (e.get("name_zh") or e.get("name") or "")
           for e in etypes.get("special_enemies", [])})
NON_HOSTILE = set(etypes.get("non_hostile_entity_types", []))

MAPS, GATHER_POOL = {}, {}
for fn in os.listdir(os.path.join(SB, "maps")):
    if not fn.endswith(".json") or fn == "first.map.json":
        continue
    slug = fn[:-5]
    m = load(os.path.join("maps", fn))
    npcs, mobs = {}, []
    for l in m.get("layers", []):
        if l.get("name") != "Actors":
            continue
        for o in l.get("objects", []):
            props = {p["name"]: p.get("value") for p in o.get("properties", [])}
            et = str(props.get("entity_type", ""))
            tile = (o["x"] / 32.0, o["y"] / 32.0)
            if et in NON_HOSTILE or et not in ZH:
                if et == "NPC" or props.get("full_name"):
                    npcs[str(o["id"])] = (str(props.get("full_name") or o.get("name") or ""), o.get("name"), tile, et)
                continue
            mobs.append({"uid": str(o["id"]), "zh": ZH.get(et, et),
                         "full": props.get("full_name"), "tile": tile, "type": et})
    zones = {z["name"]: (z["x"], z["y"], z.get("rx", 1), z.get("ry", 1))
             for z in m.get("eventZones", []) if isinstance(z, dict)}
    MAPS[slug] = {"w": m["width"], "h": m["height"], "npcs": npcs, "mobs": mobs, "zones": zones}

for f in glob.glob(os.path.join(SB, "events", "maps", "*.events.json")):
    slug = os.path.basename(f).split(".")[0]
    d = json.load(open(f, encoding="utf-8"))
    pool = set()
    for ev in d.get("events", []):
        ai = (ev.get("trigger") or {}).get("ai") or {}
        pool.update(str(x) for x in (ai.get("items") or []))
    GATHER_POOL[slug] = pool

# proximity 交互点（★ talk 计数死角：这类 NPC 不出「💬聊天」按钮，被专属按钮接管）
PROX = {}
for f in glob.glob(os.path.join(SB, "events", "maps", "*.events.json")):
    slug = os.path.basename(f).split(".")[0]
    d = json.load(open(f, encoding="utf-8"))
    for ev in d.get("events", []):
        t = ev.get("trigger") or {}
        if t.get("type") == "proximity":
            PROX.setdefault(slug, {})[str(t.get("uid"))] = str(t.get("label") or t.get("icon") or "proximity")

BOARD_RE = re.compile(r"任务板|委托板|公告板")  # App.vue BOARD_NAME_RE：命中则不显示聊天按钮

probs, warns, oks = [], [], []


def check(slug, msg):
    probs.append(f"[{slug}] {msg}")


def classify(t):
    if re.search(r"鱼|钓|渔", t): return "fish"
    if re.search(r"木|柴|树|林", t): return "wood"
    if re.search(r"矿|铁|石|铜|银|金", t): return "ore"
    if re.search(r"药|草|参|芝", t): return "herb"
    return None


def gather_match(item, target):
    if item == target or target in item or item in target:
        return True
    kT, kN = classify(target), classify(item)
    return bool(kT and kT == kN)


def kill_match(a, b):
    return a == b or b in a or a in b


# ── 链结构 ──────────────────────────────────────────
chains = {c["id"]: c for c in main["chains"]}
node_index = {}
for cid, c in chains.items():
    for n in c["nodes"]:
        node_index[n["id"]] = (cid, n)
for cid, c in chains.items():
    for lb in c.get("lockedBy", []) or []:
        if lb not in chains:
            check(cid, f"lockedBy 引用不存在的链 {lb}")
    for n in c["nodes"]:
        for s in n.get("onSuccess", []) or []:
            if s not in node_index:
                check(f"{cid}/{n['id']}", f"onSuccess 引用不存在的节点 {s}")
        for s in n.get("onFail", []) or []:
            if s not in node_index:
                check(f"{cid}/{n['id']}", f"onFail 引用不存在的节点 {s}")


def verify_quest(q, where):
    slug = str(q.get("map") or "").strip()
    m = MAPS.get(slug)
    if not m:
        check(where, f"地图不存在: {slug}")
        return
    for oi, o in enumerate(q.get("objectives", [])):
        kind = o.get("kind")
        tag = f"{where}#{oi+1}{kind}"
        if kind == "talk":
            uid = str(o.get("uid", ""))
            tgt = str(o.get("target", ""))
            npc = m["npcs"].get(uid)
            if not npc:
                check(tag, f"uid={uid}（{tgt}）不在 {slug} 的可交互对象里")
                continue
            fname = npc[0]
            if tgt and tgt not in fname and fname not in tgt:
                check(tag, f"uid={uid} 名字不匹配：任务要「{tgt}」，图上是「{fname}」")
            if uid in PROX.get(slug, {}):
                # ★ 计数死角：proximity 接管 → 不出「💬聊天」按钮 → onChatStart 不触发
                #   （前端 onInteractionClick 已补发 sys_quest_talk，2026-11-20 修复后此形态可计数，仍提示确认部署含修复）
                warns.append(f"{tag}「{fname}」是 proximity 交互点（{PROX[slug][uid]}）——需插件含 2026-11-20 计数补发修复")
            if fname and BOARD_RE.search(fname):
                check(tag, f"「{fname}」命中任务板名过滤（BOARD_NAME_RE）→ 永远不出聊天按钮")
            oks.append(f"{tag} uid={uid}「{fname}」@{slug} tile({npc[2][0]:.0f},{npc[2][1]:.0f})")
        elif kind == "kill":
            tgt = str(o.get("target", ""))
            need = int(o.get("count", 1))
            hits_all = []
            for sl, mm in MAPS.items():
                for mob in mm["mobs"]:
                    nm = mob["full"] or mob["zh"]
                    if kill_match(nm, tgt) or kill_match(mob["zh"], tgt):
                        hits_all.append((sl, mob["zh"]))
            if not hits_all:
                check(tag, f"「{tgt}」×{need}：全地图集 0 只（无此怪或未摆放）")
            elif len(hits_all) < need:
                # 运行时 >30s 重进图怪全量复活 → 可分批刷完，降级为警告
                warns.append(f"{tag}「{tgt}」×{need}：全图仅 {len(hits_all)} 只（{set(z for _, z in hits_all)}）——可重进图分批刷，建议 count 降到 {len(hits_all)}")
            else:
                src = {}
                for sl, zh in hits_all:
                    src.setdefault(zh, []).append(sl)
                oks.append(f"{tag}「{tgt}」×{need}：全图 {len(hits_all)} 只可计（{src}）")
        elif kind == "gather":
            tgt = str(o.get("target", ""))
            src = []
            for sl, pool in GATHER_POOL.items():
                hit = [it for it in pool if gather_match(it, tgt)]
                if hit:
                    src.append((sl, hit))
            if not src:
                # 委托奖励（暗核/光尘类经济闭环）不在采集池属正常，提示级
                warns.append(f"{tag}「{tgt}」：无采集产出（若来源=其他任务奖励发放则可忽略）")
            else:
                oks.append(f"{tag}「{tgt}」：采集产出可匹配（{src}）")
        elif kind in ("arrive", "explore"):
            x, y = o.get("x"), o.get("y")
            r = max(0.5, float(o.get("radius", 3)))
            if x is None or y is None:
                warns.append(f"{tag} 无坐标（走到图内即完成）")
                continue
            tsp = str(o.get("map") or slug).strip()
            mm = MAPS.get(tsp)
            if not mm:
                check(tag, f"到达图不存在: {tsp}")
                continue
            tx, ty = x + mm["w"] / 2.0, y + mm["h"] / 2.0
            inb = 0 <= tx < mm["w"] and 0 <= ty < mm["h"]
            cm = str(o.get("comment", ""))
            zn = next((zn for zn in mm["zones"] if zn in cm), None)
            if not inb:
                # ★ 高频数据错误：tile 值当米值写（黑塔 2026-11-19 全链 13 处即此病）
                check(tag, f"到达点米({x},{y}) → tile({tx:.1f},{ty:.1f}) 超出 {tsp}（{mm['w']}×{mm['h']}）——疑似 tile 坐标未换算成米（米 = tile − (w/2, h/2)）")
                continue
            if zn:
                zx, zy, zrx, zry = mm["zones"][zn]
                if zx <= tx <= zx + zrx and zy <= ty <= zy + zry:
                    oks.append(f"{tag} tile({tx:.1f},{ty:.1f}) r={r:g} @ {tsp} zone「{zn}」内")
                else:
                    warns.append(f"{tag} 到达点 tile({tx:.1f},{ty:.1f}) 落在 eventZone「{zn}」外——确认是否设计如此（如贴怪点位）")
            else:
                oks.append(f"{tag} tile({tx:.1f},{ty:.1f}) r={r:g} @ {tsp}")


def check_reward_items(q, where):
    for it in (q.get("reward", {}) or {}).get("items", []) or []:
        nm = str(it.get("name", ""))
        src = [s for s, pool in GATHER_POOL.items() if any(gather_match(g, nm) for g in pool)]
        if not src:
            warns.append(f"{where} 奖励「{nm}」×{it.get('count',1)}：无采集产出定义（addBagItemToCard 自由条目可入包，仅提示）")
        else:
            oks.append(f"{where} 奖励「{nm}」：产出来源 {src}")


print("=" * 100)
print(f"任务可用性验证：{story}")
print("=" * 100)
for c in sorted(main["chains"], key=lambda x: x.get("order", 999)):
    print(f"\n### {c['id']} {c['title']}（{c.get('chapter','')}）lockedBy={c.get('lockedBy',[])}")
    for n in c["nodes"]:
        q = n.get("quest", {})
        where = f"{c['id']}/{n['id']}「{q.get('title')}」"
        verify_quest(q, where)
        check_reward_items(q, where)
        print(f"  {where} map={q.get('map')} lv={q.get('level','?')} flag={(q.get('flags') or {}).get('done','-')}")

if side.get("quests"):
    print("\n" + "=" * 100)
    print("委托任务表 quests.json")
    print("=" * 100)
    for q in side.get("quests", []):
        where = f"{q['id']}「{q.get('title')}」"
        verify_quest(q, where)
        check_reward_items(q, where)
        print(f"  {where} type={q.get('type')} map={q.get('map')} lv={q.get('level','?')}")

if flags_mode:
    print("\n" + "=" * 100)
    print("flag 闭合检查（事件等待 vs 写入方）")
    print("=" * 100)
    waited, waited_ops, written, set_by_event = {}, {}, set(), set()
    for f in glob.glob(os.path.join(SB, "events", "maps", "*.events.json")):
        d = json.load(open(f, encoding="utf-8"))
        for ev in d.get("events", []):
            for cnd in ev.get("conditions", []) or []:
                if cnd.get("type") == "flag_check":
                    k = str(cnd.get("key"))
                    waited[k] = waited.get(k, 0) + 1
                    # op=None（缺省）与显式 exists/value:true 都是正向依赖；missing 是门禁
                    op = cnd.get("op")
                    waited_ops.setdefault(k, set()).add("missing" if op == "missing" else "exists")
            for act in ev.get("actions", []) or []:
                if act.get("type") == "set_flag":
                    set_by_event.add(str(act.get("key")))
    for c in main["chains"]:
        for n in c["nodes"]:
            fd = (n.get("quest", {}).get("flags") or {}).get("done")
            if fd:
                written.add(fd)
    for q in side.get("quests", []):
        fd = (q.get("flags") or {}).get("done")
        if fd:
            written.add(fd)
    for f in glob.glob(os.path.join(SB, "events", "scripts", "*.ts")) + glob.glob(os.path.join(SB, "events", "scripts.js", "*.js")):
        s = open(f, encoding="utf-8", errors="replace").read()
        written.update(re.findall(r'setFlag\(\s*["\']([\w_]+)["\']', s))
    dead = set(waited) - written - set_by_event
    for k in sorted(dead):
        if waited_ops.get(k) == {"missing"}:
            # 门禁 flag 无人写入且触发后不写 flag → 防重复失效，每次满足条件都会重播
            warns.append(f"[flag] 「{k}」被 {waited[k]} 个事件当 missing 门禁但无人写入（动作也没 set_flag）→ 该事件每次都会重复触发（建议动作补 set_flag）")
        else:
            probs.append(f"[flag] 事件正向依赖「{k}」但无人写入（链 flags.done / 事件 set_flag / 脚本 setFlag 都没有）→ 相关事件永不触发")

print("\n" + "=" * 100)
print(f"通过 {len(oks)} | 警告 {len(warns)} | 问题 {len(probs)}")
print("=" * 100)
if probs:
    print("\n◆ 问题（会卡任务）:")
    for p in probs: print("  ✗ " + p)
if warns:
    print("\n◇ 警告（可用但值得注意）:")
    for w in warns: print("  △ " + w)
print("\n◆ 通过明细:")
for o in oks: print("  ✓ " + o)

sys.exit(1 if probs else 0)
