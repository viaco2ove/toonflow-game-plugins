# -*- coding: utf-8 -*-
"""convoy-doomsday 任务数据可用性验证（主线/支线链 + 委托口径）

判定口径与插件运行时同规则：
  · entry.ts        normalizeQuestDef / objectivesMet / noteQuest* / questArriveOk / refreshChainStatus
  · questTargetSpawn.ts  ensureQuestTargetsInSegment（目标当前路段当场生成）
  · App.vue         BOARD_NAME_RE / checkSegmentQuestArrive / questGoToDest

用法（cwd 任意）：
  python -I -X utf8 verify_convey_quests.py "末世选择，从解析神明开始成神"   # 验指定地图集 + 对比兜底包
  python -I -X utf8 verify_convey_quests.py --fallback                       # 只验插件兜底包
  python -I -X utf8 verify_convey_quests.py --pack <任意包目录>              # 验任意同构目录
  追加 --flags 做事件 flag 闭合检查

退出码：0=无问题 1=有问题（含目录/数据缺失）
"""
import argparse
import hashlib
import json
import os
import re
import sys
import zipfile

# ── 与 entry.ts 同源常量 ──────────────────────────────────────────
QUEST_KIND_SET = {"kill", "gather", "arrive", "talk", "explore"}
QUEST_TYPE_SET = {"kill", "gather", "escort", "deliver", "explore", "talk"}
BOARD_NAME_RE = re.compile(r"任务板|委托板|公告板")
CHAIN_QUEST_ID_RE = re.compile(r"^(MCQ|MSQ)")          # isChainQuestId
QUEST_GATHER_ALIAS = {                                  # entry.ts QUEST_GATHER_ALIAS
    "木材": ["松木", "沉香木", "朽木", "木料", "木柴"],
    "木料": ["松木", "沉香木", "朽木", "木材", "木柴"],
    "药材": ["夜合花", "血参", "当归", "黄芪", "灵芝"],
    "草药": ["夜合花", "血参", "当归", "黄芪", "灵芝"],
}
TARGET_MAX = 20      # normalizeQuestDef: target.slice(0, 20)
DESC_MAX = 200       # desc.slice(0, 200)

# ★ 脚本在 <仓库根>/.ai_keep/skills/convoy-task-check/scripts/ 下 → 上四级是仓库根。
#   注意 .ai_keep/ 内嵌有一份旧 workshops 快照（收徒系统旧任务），绝不能解析到它。
REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".."))
FALLBACK_PACK = os.path.join(REPO, "plugins", "convoy-doomsday", "vue", "public")
WORKSHOP_ROOT = os.path.join(REPO, "workshops", "convoy-doomsday", "map_design")

P, W, I = "问题", "警告", "信息"   # 严重度


def s(x):
    return str(x or "").strip()


def num(x, d=0.0):
    try:
        v = float(x)
        return v
    except (TypeError, ValueError):
        return d


# ── entry.ts classifyGatherKind 同规则 ───────────────────────────
def classify_gather_kind(t):
    if re.search(r"鱼|钓|渔", t):
        return "fish"
    if re.search(r"木|柴|树|林", t):
        return "wood"
    if re.search(r"矿|铁|石|铜|银|金", t):
        return "ore"
    if re.search(r"药|草|参|芝", t):
        return "herb"
    return None


def gather_match(item, target):
    """questGatherMatch：精确/双向 includes → 别名表 → 类型兜底"""
    if not item or not target:
        return False
    if item == target or item in target or target in item:
        return True
    for a in QUEST_GATHER_ALIAS.get(target, []):
        if a and (item == a or item in a or a in item):
            return True
    kt, kn = classify_gather_kind(target), classify_gather_kind(item)
    return bool(kt and kt == kn)


class Report:
    def __init__(self):
        self.items = []

    def add(self, sev, loc, msg):
        self.items.append((sev, loc, msg))

    def print_out(self, title):
        print(f"\n=== {title} ===")
        for tag in (P, W, I):
            rows = [x for x in self.items if x[0] == tag]
            if rows:
                print(f"\n[{tag}] x{len(rows)}")
                for _, loc, msg in rows:
                    print(f"  · {loc}: {msg}")
        if not self.items:
            print("\n（无问题）")
        np = sum(1 for x in self.items if x[0] == P)
        nw = sum(1 for x in self.items if x[0] == W)
        print(f"\n小结：问题 {np} / 警告 {nw} / 信息 {len(self.items) - np - nw}")

    def worst(self):
        for tag in (P,):
            if any(x[0] == tag for x in self.items):
                return 1
        return 0


# ── 名册（npc_ex/entities.json）──────────────────────────────────
def load_roster(pack):
    """返回 (npc 名单, 怪名单, boss 名单, 缺失标记)"""
    f = os.path.join(pack, "npc_ex", "entities.json")
    npc, mob, boss = [], [], []
    if not os.path.isfile(f):
        return npc, mob, boss, True
    try:
        d = json.load(open(f, encoding="utf-8-sig"))
    except Exception as e:
        return npc, mob, boss, str(e)
    for e in d.get("entities", []):
        nm = s(e.get("name"))
        if not nm:
            continue
        kind = s(e.get("kind")).lower()
        (npc if kind == "common" else mob if kind == "monster" else boss if kind == "boss" else npc).append(nm)
    return npc, mob, boss, False


def load_story_roles(pack):
    """宿主故事角色名册（可选）：events/任务事件/story-roles.json
     *  这些角色不在 npc_ex 图鉴里（属宿主故事人物），talk 目标命中它们不算「观感不对齐」。"""
    f = os.path.join(pack, "events", "任务事件", "story-roles.json")
    if not os.path.isfile(f):
        return []
    try:
        d = json.load(open(f, encoding="utf-8-sig"))
    except Exception:
        return []
    return [s(x) for x in (d.get("roles") or []) if s(x)]


def name_hit(name, roster):
    """双向 includes（运行时计数口径）"""
    return any(name == r or name in r or r in name for r in roster)


# ── 事件 flag 通道 ────────────────────────────────────────────────
def scan_events(pack):
    """返回 (等待方 {flag: [事件id]}, 写入方 {flag: [来源]})"""
    wait, write = {}, {}
    edir = os.path.join(pack, "events", "maps")
    if os.path.isdir(edir):
        for fn in os.listdir(edir):
            if not fn.endswith(".events.json"):
                continue
            try:
                d = json.load(open(os.path.join(edir, fn), encoding="utf-8-sig"))
            except Exception:
                continue
            for ev in d.get("events", []):
                eid = s(ev.get("id")) or fn
                for c in ev.get("conditions", []) or []:
                    if s(c.get("type")) == "flag_check" and s(c.get("key")):
                        wait.setdefault(s(c.get("key")), []).append(eid)
                for a in ev.get("actions", []) or []:
                    if s(a.get("type")) == "set_flag" and s(a.get("key")):
                        write.setdefault(s(a.get("key")), []).append(eid)
    sdir = os.path.join(pack, "events", "scripts")
    if os.path.isdir(sdir):
        for fn in os.listdir(sdir):
            if not fn.endswith((".ts", ".js")):
                continue
            try:
                txt = open(os.path.join(sdir, fn), encoding="utf-8").read()
            except Exception:
                continue
            for m in re.finditer(r"setFlag\(\s*[\"']([^\"']+)[\"']", txt):
                write.setdefault(m.group(1), []).append(fn)
    return wait, write


def load_chains(pack):
    """读 main-quests.json（含 .tbg 内嵌对比），返回 (chains, raw_bytes, tbg差异标记)"""
    qdir = os.path.join(pack, "events", "任务事件")
    jp = os.path.join(qdir, "main-quests.json")
    tp = os.path.join(qdir, "main-quests.tbg")
    if not os.path.isfile(jp):
        return None, None, None
    raw = open(jp, "rb").read()
    tbg_diff = None
    if os.path.isfile(tp):
        try:
            with zipfile.ZipFile(tp) as z:
                names = [n for n in z.namelist() if n.endswith(".json")]
                if names:
                    inner = z.read(names[0])
                    tbg_diff = hashlib.md5(inner).hexdigest() != hashlib.md5(raw).hexdigest()
        except Exception:
            tbg_diff = "tbg 无法读取"
    try:
        d = json.loads(raw.decode("utf-8-sig"))
    except Exception as e:
        return None, raw, str(e)
    return d.get("chains", []), raw, tbg_diff


# ── 链/节点校验 ───────────────────────────────────────────────────
def verify_pack(pack, label, rep, with_flags):
    if not os.path.isdir(pack):
        rep.add(P, label, f"目录不存在：{pack}")
        return None, None
    chains, raw, tbg_diff = load_chains(pack)
    if chains is None:
        rep.add(P, label, f"events/任务事件/main-quests.json 缺失或 JSON 解析失败{('：' + str(tbg_diff)) if chains is None and tbg_diff and tbg_diff != True else ''}")
        return None, None
    if tbg_diff is True:
        rep.add(W, f"{label}/main-quests.tbg", "tbg 内嵌 json 与本地 main-quests.json 内容不一致——上传/安装生效的是 tbg 那份，记得重打 tbg")
    npc_r, mob_r, boss_r, roster_err = load_roster(pack)
    roles_r = load_story_roles(pack)   # 宿主故事角色（不在 npc_ex 图鉴内）
    if roster_err:
        rep.add(W, f"{label}/npc_ex/entities.json", f"名册缺失或不可读（{roster_err}），kill/talk 观感核对跳过")
    wait_f, write_f = scan_events(pack)

    all_qids = {}
    node_of = {}
    for c in chains:
        cid = s(c.get("id"))
        if not cid:
            rep.add(P, label, "存在缺 id 的链")
            continue
        nodes = c.get("nodes") if isinstance(c.get("nodes"), list) else []
        if not nodes:
            rep.add(P, f"{label}/{cid}", "链没有 nodes，载入时 normalizeChainDef 直接丢弃（整链不可见）")
            continue
        for n in nodes:
            nid = s(n.get("id"))
            node_of[(cid, nid)] = n
            q = n.get("quest") if isinstance(n.get("quest"), dict) else {}
            qid = s(q.get("id"))
            if qid:
                if qid in all_qids and all_qids[qid] != cid:
                    rep.add(P, f"{label}/{cid}/{nid}", f"quest.id「{qid}」与链 {all_qids[qid]} 重复——进度容器 s.quests 按 id 存，互踩")
                all_qids.setdefault(qid, cid)
                if not CHAIN_QUEST_ID_RE.match(qid):
                    rep.add(W, f"{label}/{cid}/{nid}", f"quest.id「{qid}」不以 MCQ/MSQ 开头——isChainQuestId 不认，注入的委托会出现在任务板「可接」页签与主线重复")

    for c in chains:
        cid = s(c.get("id"))
        nodes = c.get("nodes") or []
        nids = [s(n.get("id")) for n in nodes]
        rep.add(I, f"{label}/{cid}", f"「{s(c.get('title'))}」{len(nodes)} 节点（order={c.get('order')}，side={'是' if c.get('side') else '否'}，lockedBy={c.get('lockedBy') or '[]'}）")
        for lbid in c.get("lockedBy") or []:
            if not any(s(x.get("id")) == s(lbid) for x in chains):
                rep.add(P, f"{label}/{cid}", f"lockedBy「{lbid}」指向不存在的链——locked 状态永远不解锁，整链做不了")
        for n in nodes:
            nid = s(n.get("id")) or "?"
            loc = f"{label}/{cid}/{nid}"
            if not nid:
                rep.add(P, loc, "节点缺 id")
                continue
            q = n.get("quest") if isinstance(n.get("quest"), dict) else None
            if not q:
                rep.add(P, loc, "节点缺 quest 对象——normalizeChainDef 丢弃整链")
                continue
            qid = s(q.get("id"))
            for ref, tag in ((n.get("onSuccess") or [], "onSuccess"), (n.get("onFail") or [], "onFail")):
                for r in ref:
                    if s(r) not in nids:
                        rep.add(P, loc, f"{tag}「{r}」指向链内不存在的节点——推进到此必卡死/报「没有这个节点」")
            if not s(q.get("title")):
                rep.add(P, loc, "quest 缺 title（normalizeQuestDef 按 id 兜底，界面显示裸 id）")
            issues = []
            objs, ok = [], True
            for i, o in enumerate(q.get("objectives") if isinstance(q.get("objectives"), list) else []):
                if not isinstance(o, dict):
                    continue
                kind = s(o.get("kind"))
                if kind not in QUEST_KIND_SET:
                    issues.append((P, f"objective#{i + 1} kind=「{kind}」非法，运行时整条丢弃"))
                    continue
                ob = {"kind": kind}
                raw_t = s(o.get("target"))
                t = raw_t[:TARGET_MAX]
                if len(raw_t) > TARGET_MAX:
                    issues.append((W, f"objective#{i + 1} target「{raw_t}」超 {TARGET_MAX} 字被截断为「{t}」"))
                if t:
                    ob["target"] = t
                cc = int(num(o.get("count"), 1))
                ob["count"] = cc if cc > 0 else 1
                for k in ("map", "mapRaw", "uid", "x", "y", "radius", "confirm"):
                    if o.get(k) is not None:
                        ob[k] = o.get(k)
                objs.append(ob)
            if not objs:
                t0 = s(q.get("target"))[:TARGET_MAX]
                c0 = int(num(q.get("count"), 1))
                if t0 and c0 > 0:
                    objs = [{"kind": "kill", "target": t0, "count": c0}]
                    issues.append((I, "无 objectives，运行时按 type/target 推断成 kill×" + str(c0)))
            if not objs:
                rep.add(P, loc + f"「{s(q.get('title'))}」", "objectives 为空且无法推断——objectivesMet 恒 false，任务永远做不完")
            for sev, msg in issues:
                rep.add(sev, loc, msg)

            title = s(q.get("title")) or qid
            for o in objs:
                kind, tgt, cnt = o["kind"], s(o.get("target")), int(o.get("count", 1))
                if kind in ("talk", "kill", "gather") and not tgt:
                    rep.add(P, loc, f"「{title}」{kind} 目标缺 target——计数 key 为空，永远 0/1")
                    continue
                if kind == "talk":
                    if BOARD_NAME_RE.search(tgt):
                        rep.add(P, loc, f"「{title}」talk 目标「{tgt}」命中任务板名（BOARD_NAME_RE）——走近弹的是任务板不是聊天，talk 不计数")
                    if roster_err is False and not name_hit(tgt, npc_r + boss_r + roles_r):
                        rep.add(W, loc, f"「{title}」talk 目标「{tgt}」未命中 npc_ex 名册（common/boss）——运行时会按目标名当场生成任务 NPC，可完成；但非故事名册角色，观感对不上图鉴")
                elif kind == "kill":
                    if roster_err is False and not name_hit(tgt, mob_r + boss_r):
                        rep.add(W, loc, f"「{title}」kill 目标「{tgt}」未命中 npc_ex 名册（monster/boss）——运行时生成目标同名的任务怪（mapmob_qt_*），可完成；但非图鉴怪（无专属形象/bossScale）")
                    if cnt > 5:
                        rep.add(W, loc, f"「{title}」kill×{cnt}——任务怪同段一次只刷 1 只（杀完下轮 ensure 再刷），逐只耗时偏长")
                elif kind == "gather":
                    gk = classify_gather_kind(tgt)
                    rep.add(I, loc, f"「{title}」gather「{tgt}」×{cnt}——PICKUP 协议当场生成采集点，入包即计数（类型归类 {gk or '无/精确匹配'}）")
                elif kind in ("arrive", "explore"):
                    if o.get("map") or o.get("mapRaw") or ("x" in o and "y" in o):
                        rep.add(W, loc, f"「{title}」{kind} 带了 map/x/y——违背 2026-12-12 段内口径（目标一律当前路段生成）；带 map 时 syncQuestArriveAuto/questArriveOk 会按图 key 校验，可能提示「还没到 xx」")
                    else:
                        rep.add(I, loc, f"「{title}」{kind}「{tgt or s(q.get('title'))}」无坐标——段内虚拟路标口径，到达即完成")
            # ★ desc 泄坐标（2026-12-12 实机缺陷模式）：AI 生成委托把跨图坐标写进描述文本
            #   （「走进 Mulberry Forest (58, -24, 7m 内)」）——objectives 虽已剥字段，
            #   desc 文本会误导玩家照着去走（车队锁段出不去）；静态即可检出。
            mdesc = re.search(r"走进\s*([^\s（(]{2,20})\s*[(（]\s*(-?\d+)\s*[,，]\s*(-?\d+)", s(q.get("desc")))
            if mdesc:
                rep.add(W, loc, f"「{title}」desc 泄漏跨图坐标「走进 {mdesc.group(1)} ({mdesc.group(2)},{mdesc.group(3)})」——段内口径下玩家照 desc 走是死路，改 desc 为段内口径描述")
            rw = q.get("reward") if isinstance(q.get("reward"), dict) else {}
            exp, money = num(rw.get("exp")), num(rw.get("money"))
            if exp or money:
                rep.add(I, loc, f"「{title}」奖励 {int(exp)}exp/{int(money)}金（money 进 s.money 瓶盖账本，与面板 sysGold 不同账——已知双账本设计）")
            tl = num(q.get("timeLimitTicks"))
            if tl > 0 and not (n.get("onFail") or []):
                rep.add(W, loc, f"「{title}」限时 {tl / 10:.0f} 秒且 onFail 为空——超时即整链失败，玩家需主线页「从头再来」")
            fl = q.get("flags") if isinstance(q.get("flags"), dict) else {}
            for fk in (s(fl.get("done")), s(fl.get("accept"))):
                if fk and with_flags and fk not in wait_f:
                    rep.add(I, loc, f"「{title}」写 flag「{fk}」——事件里没有等待方（不一定是错，供人工确认）")

        # 终局可达：从首节点沿 onSuccess 走到 onSuccess 为空的节点
        succ_map = {s(n.get("id")): [s(x) for x in (n.get("onSuccess") or [])] for n in nodes}
        starts = [nid for nid in nids if nid]
        seen, stack, terminal = set(), list(starts), []
        while stack:
            cur = stack.pop()
            if cur in seen or cur not in succ_map:
                continue
            seen.add(cur)
            if not succ_map[cur]:
                terminal.append(cur)
            stack.extend(succ_map[cur])
        if not terminal:
            rep.add(P, f"{label}/{cid}", "沿 onSuccess 无任何终局节点（onSuccess 全都指向别的节点）——链永远 completed 不了")
    return chains, all_qids


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("story", nargs="?", default="", help="workshops/convoy-doomsday/map_design 下的故事目录名")
    ap.add_argument("--pack", default="", help="任意同构包目录（优先于 story）")
    ap.add_argument("--fallback", action="store_true", help="只验插件兜底包（vue/public）")
    ap.add_argument("--flags", action="store_true", help="事件 flag 闭合检查")
    a = ap.parse_args()

    rep = Report()
    packs = []
    if a.pack:
        packs.append((a.pack, "指定包"))
    elif a.fallback:
        packs.append((FALLBACK_PACK, "兜底包(vue/public)"))
    elif a.story:
        packs.append((os.path.join(WORKSHOP_ROOT, a.story), f"地图集({a.story})"))
    else:
        # 缺省：末世选择 + 兜底包一起验
        packs.append((os.path.join(WORKSHOP_ROOT, "末世选择，从解析神明开始成神"), "地图集(末世选择，从解析神明开始成神)"))
        packs.append((FALLBACK_PACK, "兜底包(vue/public)"))

    results = []
    for pack, label in packs:
        chains, qids = verify_pack(pack, label, rep, a.flags)
        results.append((label, pack, chains, qids))

    # 双包一致性（都有数据才比）
    if len(results) == 2 and all(r[2] is not None for r in results):
        h1 = load_chains(results[0][1])[1]
        h2 = load_chains(results[1][1])[1]
        if h1 and h2 and hashlib.md5(h1).hexdigest() != hashlib.md5(h2).hexdigest():
            rep.add(W, "双包对比", f"地图集与兜底包 main-quests.json 内容不同（MD5 {hashlib.md5(h1).hexdigest()[:8]} vs {hashlib.md5(h2).hexdigest()[:8]}）——dev 跑的是 vue/public 那份，改完地图集要同步过去")
        else:
            rep.add(I, "双包对比", "地图集与兜底包 main-quests.json 内容一致")

    if a.flags:
        for pack, label in [(p, l) for p, l, _, _ in results]:
            wait_f, write_f = scan_events(pack)
            for k, eids in wait_f.items():
                if k not in write_f:
                    rep.add(W, f"{label}/flag", f"事件等待「{k}」（{','.join(eids[:3])}）没有任何写入方（链 flags.done/accept、set_flag、setFlag）——条件永远不满足")

    rep.print_out("convoy-doomsday 任务数据验证")
    sys.exit(rep.worst())


if __name__ == "__main__":
    main()
