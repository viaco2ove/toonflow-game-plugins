"""
bind-dungeon-sprites.py —— 给诡异副本的 boss / 怪 / NPC 绑定 AI 生成的形象图
==========================================================================
写进清单 weird 块的 `sprite` 字段，值是前端协议串：
    dungeon-weird:maps/images/dungeon/entities/<file>.png
前端 ensureCustomSprite 认这个前缀 → 走「故事包 → /maps/ 直出 → getAsset」
三级退路加载插件内资源（dev-host 与安装态都能出图）。

幂等：可重复执行。
"""
import io
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".."))
# ★ 相对 maps/ 目录的路径（前端退路：/story-data/.../maps/<rel> → /maps/<rel> → getAsset maps/<rel>）
ENT = "images/dungeon/entities"
PROTO = "dungeon-weird:"

BIND = {
    "boss": {"bride": "bride-boss.png"},
    "mobs": {
        "paper": "mob-paper-boy.png",
        "hag": "mob-lantern-hag.png",
        "horse": "mob-paper-horse.png",
    },
    "npcs": {
        "watchman": "npc-watchman.png",
        "matchmaker": "npc-matchmaker.png",
    },
}

TARGETS = [
    "plugins/convoy-doomsday/vue/public/maps/dungeon/index.json",
    "plugins/convoy-doomsday/ui/maps/dungeon/index.json",
    "workshops/convoy-doomsday/map_design/末哥超凡公路之诡异降临/maps/dungeon/index.json",
    "workshops/convoy-doomsday/map_design/末世选择，从解析神明开始成神/maps/dungeon/index.json",
]


def apply(root: str, rel: str) -> bool:
    p = os.path.join(root, rel)
    if not os.path.exists(p):
        print("  跳过（不存在）：%s" % rel)
        return False
    with io.open(p, encoding="utf-8") as f:
        d = json.load(f)
    hit = False
    for dg in (d.get("dungeons") or []):
        if dg.get("id") != "redBride":
            continue
        w = dg.get("weird") or {}
        b = w.get("boss")
        if isinstance(b, dict) and b.get("id") in BIND["boss"]:
            b["sprite"] = PROTO + ENT + "/" + BIND["boss"][b["id"]]
            hit = True
        for m in (w.get("mobs") or []):
            if isinstance(m, dict) and m.get("id") in BIND["mobs"]:
                m["sprite"] = PROTO + ENT + "/" + BIND["mobs"][m["id"]]
                hit = True
        for n in (w.get("npcs") or []):
            if isinstance(n, dict) and n.get("id") in BIND["npcs"]:
                n["sprite"] = PROTO + ENT + "/" + BIND["npcs"][n["id"]]
                hit = True
    if not hit:
        print("  跳过（无 redBride）：%s" % rel)
        return False
    with io.open(p, "w", encoding="utf-8") as f:
        f.write(json.dumps(d, ensure_ascii=False, indent=2))
    print("  ✓ %s" % rel)
    return True


def main():
    roots = [ROOT]
    extra = os.path.join(os.path.dirname(ROOT), "toonflow-app-run-db", "plugins", "1", "com.toonflow.convoy-doomsday")
    if os.path.isdir(extra):
        roots.append(extra)
    else:
        # 安装副本在同级目录：toonflow-app-run-db
        cand = os.path.join(os.path.dirname(os.path.dirname(ROOT)), "toonflow-app-run-db", "plugins", "1", "com.toonflow.convoy-doomsday")
        if os.path.isdir(cand):
            roots.append(cand)
    for r in roots:
        print("根目录：%s" % r)
        for rel in TARGETS:
            apply(r, rel)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
