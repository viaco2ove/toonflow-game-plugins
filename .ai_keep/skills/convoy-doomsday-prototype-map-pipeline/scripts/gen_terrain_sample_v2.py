# -*- coding: utf-8 -*-
"""生成「地形样例地图」v2：maps/terrain-sample/<地形id>.json
==================================================
在 terrain.<id>.json 的 gid 白名单内尽量做出「手绘地图」的观感（参考 mulberryForest
的自然感，但它本质是整幅插画切片，公共图集拼不出那种效果，这里是白名单内的极限手法）：

  · 全图零空洞：Ground 永远铺满，立体物上 Props 层 —— 消除黑色缝隙
  · 杂色地表：主色贴图混入姊妹色斑块（团块状，不是单格噪点），模拟手绘点彩
  · 树墙带底衬：先铺草地基调再叠树，树间透出草地而非黑底
  · 断墙立体化：Props 层叠两行高 + 段状缺口，像坍塌的墙而不是格子
  · 路面磨损：主路面 + 裂缝团块 + 杂草簇（<8%），边界犬牙交错

用法：python gen_terrain_sample_v2.py <地图集maps目录> <地形id> [宽度=120]
"""
import json
import random
import shutil
import sys
from pathlib import Path

height, tile = 20, 32


def build(maps_dir: Path, terrain_id: str, width: int = 120, style: str = "") -> dict:
    ref = json.loads((maps_dir / "terrain" / f"terrain.{terrain_id}.json").read_text(encoding="utf-8-sig"))
    p = ref["palette"]
    g = lambda k: p[k]  # noqa: E731
    # 风格：ruins（砖石街巷）= 默认；camp（营地）= 草地基调 + 土路贯穿 + 栅栏段 + 篝火平台
    style = style or ("camp" if "camp" in terrain_id else "ruins")
    rng = random.Random(f"terrain-sample:v2:{terrain_id}")
    ground, props = [0] * (width * height), [0] * (width * height)

    def blotch(layer, row0, col0, w, h, gid, density):
        """团块状斑块：中心概率高、边缘递减，形成不规则的「手涂」色块而非方形"""
        for r in range(row0, row0 + h):
            for c in range(col0, col0 + w):
                if not (0 <= r < height and 0 <= c < width):
                    continue
                dx = (c - col0 - w / 2 + 0.5) / (w / 2)
                dy = (r - row0 - h / 2 + 0.5) / (h / 2)
                d = (dx * dx + dy * dy) ** 0.5
                if rng.random() > d * 1.3 - 0.15 and rng.random() < density + (1 - d) * 0.25:
                    layer[r * width + c] = gid

    for row in range(height):
        base = row * width
        if row <= 3:
            continue                    # 天空带：真的留空（画面上半是背景天空）
        # ── Ground：每个区域都先铺满基调 ──
        if 5 <= row <= 6 or 15 <= row <= 18:
            for c in range(width):      # 树墙带底衬：草地基调（树叠在 Props）
                r = rng.random()
                ground[base + c] = g("grassAlt") if r < 0.62 else (g("grass") if r < 0.82 else g("grassEdge"))
        elif row == 4:
            for c in range(width):      # 地平线：基色 + 草边犬牙过渡
                ground[base + c] = g("grassEdge") if rng.random() < 0.72 else g("grassAlt")
        elif row == 19:
            for c in range(width):      # 底边界：墙 + 缝里的草
                ground[base + c] = g("wall") if rng.random() < 0.9 else g("grassEdge")
        else:
            # 可走带基调：camp = 草地（土路在下面带状铺）；ruins = 砖石路面 + 团块扰动
            for c in range(width):
                if style == "camp":
                    r = rng.random()
                    ground[base + c] = g("grass") if r < 0.6 else (g("grassAlt") if r < 0.92 else g("grassEdge"))
                else:
                    r = rng.random()
                    ground[base + c] = g("dirtAlt") if r < 0.78 else (g("dirt") if r < 0.93 else g("grassAlt"))
        # 路面细节的团块在下面统一撒

    # ── camp：行 9~12 水平土路贯穿（出入道）+ 篝火/帐区平台 ──
    if style == "camp":
        for row in range(9, 13):
            base = row * width
            for c in range(width):
                r = rng.random()
                ground[base + c] = g("dirt") if r < 0.72 else (g("dirtAlt") if r < 0.88 else g("grass"))
        for _ in range(max(2, width // 40)):
            blotch(ground, rng.randint(9, 10), rng.randint(6, width - 10), rng.randint(3, 4), 2, g("dirtAlt"), 0.75)

    # ── 可走带细节：裂缝团块（dirt）、塌方团块（wall 碎段）、杂草簇（grass <8%）──
    if style != "camp":
        for _ in range(max(6, width // 12)):
            row0 = rng.randint(7, 13)
            blotch(ground, row0, rng.randint(0, width - 6), rng.randint(3, 7), rng.randint(1, 3), g("dirt"), 0.55)
        for _ in range(max(4, width // 20)):
            blotch(ground, rng.randint(7, 12), rng.randint(0, width - 5), rng.randint(2, 5), 2, g("grass"), 0.4)
        for _ in range(max(3, width // 30)):
            blotch(ground, rng.randint(7, 13), rng.randint(0, width - 6), rng.randint(2, 4), rng.randint(1, 2), g("grassAlt"), 0.5)

    # ── Props：树墙带密排树（间杂草边），树间透出 Ground 的草地 ──
    for row in (5, 6, 15, 16, 17, 18):
        base = row * width
        for c in range(width):
            r = rng.random()
            if r < 0.82:
                props[base + c] = g("tree")
            elif r < 0.9:
                props[base + c] = g("grassEdge")
    # 树墙内边缘（行 7 顶 / 行 14 底）零星灌木，过渡自然
    for row in (7, 14):
        base = row * width
        for c in range(width):
            if rng.random() < 0.08:
                props[base + c] = g("tree")

    # ── Props：断墙/栅栏（camp = 单行栅栏段 2~4 格；ruins = 两行高残墙 3~6 格），段间留缺口 ──
    for anchor in (8, 13):
        c = rng.randrange(2, 6)
        while c < width:
            seg = rng.randint(2, 4) if style == "camp" else rng.randint(3, 6)
            gap = rng.randint(5, 8) if style == "camp" else rng.randint(4, 7)
            if c + seg + gap > width:
                break
            for k in range(seg):
                props[anchor * width + c + k] = g("wall")
                if style != "camp" and rng.random() < 0.7:      # 上半截残墙（栅栏不叠）
                    props[(anchor - 1) * width + c + k] = g("wall")
                if rng.random() < 0.35:                   # 路面压着碎石
                    ground[(anchor + 1) * width + c + k] = g("dirt")
            c += seg + gap

    # ── 对象层 ──
    nid = [1]

    def obj(name, col, row, gidv=None, entity="", extra=None):
        o = {"name": name, "rotation": 0, "x": col * tile, "y": (row + 1) * tile,
             "width": tile, "height": tile}
        if gidv:
            o["gid"] = gidv
        pl = [{"name": "entity_type", "type": "string", "value": entity}]
        pl += [{"name": k, "type": "string", "value": v} for k, v in (extra or {}).items()]
        o["properties"] = pl
        nid[0] += 1
        o["id"] = nid[0]
        return o

    objects = [
        obj("出生点", 2, 12, entity="SPAWN_POINT"),
        obj("出口", width - 2, 12, gidv=p.get("portal", 7905), entity="LEVEL_TRANSITION",
            extra={"portalID": "convoySeg1"}),
    ]
    for i, col in enumerate(sorted(rng.sample(range(14, width - 16), 2))):
        objects.append(obj(f"宝箱{i + 1}", col, 13, gidv=p.get("chest", 58), entity="CHEST"))
    for i in range(2):
        objects.append(obj(f"拾荒物{i + 1}", rng.randrange(10, width - 10),
                           rng.randint(9, 12), gidv=p.get("chest", 58), entity="PICKUP",
                           extra={"pickup_item": "废铁零件"}))

    return {
        "type": "map", "version": "1.10", "tiledversion": "1.10.2",
        "orientation": "orthogonal", "renderorder": "right-down", "infinite": False,
        "width": width, "height": height, "tilewidth": tile, "tileheight": tile,
        "nextlayerid": 3, "nextobjectid": nid[0] + 1,
        "name": f"{ref.get('name', terrain_id)}样例",
        "theme": "convoy", "narration": ref.get("desc", ""),
        "notes": (f"地形样例图（terrain-sample）：对应地形说明 terrain/terrain.{terrain_id}.json"
                  f"（{ref.get('name', '')}）。白名单内手工感拼贴 v2（零空洞/杂色地表/立体断墙，风格 {style}）；"
                  "agent 重新生成后可另存覆盖。"),
        "tilesets": [{"firstgid": 1, "source": "../compiled_dawnlike.json"}],
        "layers": [
            {"type": "tilelayer", "name": "Ground", "id": 1, "width": width, "height": height, "data": ground},
            {"type": "tilelayer", "name": "Props", "id": 2, "width": width, "height": height, "data": props},
            {"type": "objectgroup", "name": "Actors", "id": 3, "objects": objects},
        ],
    }


if __name__ == "__main__":
    maps_dir = Path(sys.argv[1])
    terrain_id = sys.argv[2]
    width = int(sys.argv[3]) if len(sys.argv) > 3 else 120
    style = sys.argv[4] if len(sys.argv) > 4 else ""    # ruins（默认）| camp
    tiled = build(maps_dir, terrain_id, width, style)
    out = maps_dir / "terrain-sample" / f"{terrain_id}.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(tiled, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"已生成 {out}（{tiled['width']}x{tiled['height']}，风格 {style or '自动'}）")
    # ★ 双写插件 dev 静态目录（游戏内 dev fetch 退路的数据源）
    repo = maps_dir.parents[4]
    pub = repo / "plugins" / "convoy-doomsday" / "vue" / "public" / "maps" / "terrain-sample"
    pub.mkdir(parents=True, exist_ok=True)
    shutil.copy2(out, pub / f"{terrain_id}.json")
    print(f"已同步插件 dev 目录：{pub / f'{terrain_id}.json'}")
