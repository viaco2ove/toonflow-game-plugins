# -*- coding: utf-8 -*-
"""把一张横向插画切片成「地形样例地图」（插画切片路线）
====================================================
输入：一张废墟街巷风格的横向插画（PNG/JPG，宽高均为 32 的倍数，高 ≥ 640px = 20 行；
      上半部分建议画天空——地图行 0~3 是天空带）
输出：
  1. maps/images/terrain-sample/<地形id>.png   原图（就是样例地图的专属图集，每格 = 图集一个 tile）
  2. maps/terrain-sample/<地形id>.json         Tiled 地图：tilesets 内嵌专属图集，
     每格 gid = 1 + 行*列数 + 列（即原图对应位置），另叠加对象层（出生点/出口/宝箱/拾荒物）

编辑器渲染：读取地图 tilesets[0].image 加载专属图集（渲染改造见 App.vue loadSampleTileset）。

用法：python slice_terrain_sample.py <maps目录> <地形id> <插画路径> [--objects]
"""
import json
import random
import shutil
import sys
from pathlib import Path

from PIL import Image

TILE = 32


def slice_sample(maps_dir: Path, terrain_id: str, image_path: Path) -> Path:
    img = Image.open(image_path).convert("RGBA")
    if img.width % TILE or img.height % TILE or img.height // TILE < 20:
        # 原型图往往不是 32 的倍数（如 1881×1254）：LANCZOS 缩放到 ≤原图的最近 32 倍数，高至少 20 行
        cols0, rows0 = max(20, img.width // TILE), max(20, img.height // TILE)
        target = (cols0 * TILE, rows0 * TILE)
        print(f"[info] 原图 {img.width}x{img.height} → LANCZOS 缩放到 {target}（{cols0}x{rows0} 格）")
        img = img.resize(target, Image.LANCZOS)
    w, h = img.size
    cols, rows = w // TILE, h // TILE
    if rows < 20:
        raise SystemExit(f"插画高度至少 20 行（640px）：当前 {rows} 行")

    ref = json.loads((maps_dir / "terrain" / f"terrain.{terrain_id}.json").read_text(encoding="utf-8-sig"))

    # 图集落到 maps/images/terrain-sample/<id>.png
    img_dir = maps_dir / "images" / "terrain-sample"
    img_dir.mkdir(parents=True, exist_ok=True)
    atlas_name = f"{terrain_id}.png"
    img.save(img_dir / atlas_name, format="PNG")   # ★ 存缩放后的图（网格对齐），不能 copy2 原图

    # 地图 data：每格 gid = 1 + r*cols + c（直接指向原图对应位置）
    data = [1 + r * cols + c for r in range(rows) for c in range(cols)]
    props = [0] * (rows * cols)   # Props 层留空（插画自带全部细节）

    # 对象层：按地形说明放出生点 / 出口 / 宝箱 / 拾荒物（位置约定与拼装器一致）
    rng = random.Random(f"terrain-sample:slice:{terrain_id}")
    nid = [1]

    def obj(name, col, row, gidv=None, entity="", extra=None):
        o = {"name": name, "rotation": 0, "x": col * TILE, "y": (row + 1) * TILE,
             "width": TILE, "height": TILE}
        if gidv:
            o["gid"] = gidv
        pl = [{"name": "entity_type", "type": "string", "value": entity}]
        pl += [{"name": k, "type": "string", "value": v} for k, v in (extra or {}).items()]
        o["properties"] = pl
        nid[0] += 1
        o["id"] = nid[0]
        return o

    p = ref.get("palette", {})
    walk_mid = max(12, min(rows - 8, 12))
    objects = [
        obj("出生点", 2, walk_mid, entity="SPAWN_POINT"),
        obj("出口", cols - 2, walk_mid, gidv=p.get("portal", 7905), entity="LEVEL_TRANSITION",
            extra={"portalID": "convoySeg1"}),
    ]
    for i, col in enumerate(sorted(rng.sample(range(14, cols - 16), 2))):
        objects.append(obj(f"宝箱{i + 1}", col, walk_mid + 1, gidv=p.get("chest", 58), entity="CHEST"))
    for i in range(2):
        objects.append(obj(f"拾荒物{i + 1}", rng.randrange(10, cols - 10),
                           rng.randint(walk_mid - 2, walk_mid), gidv=p.get("chest", 58),
                           entity="PICKUP", extra={"pickup_item": "废铁零件"}))

    doc = {
        "type": "map", "version": "1.10", "tiledversion": "1.10.2",
        "orientation": "orthogonal", "renderorder": "right-down", "infinite": False,
        "width": cols, "height": rows, "tilewidth": TILE, "tileheight": TILE,
        "nextlayerid": 3, "nextobjectid": nid[0] + 1,
        "name": f"{ref.get('name', terrain_id)}样例",
        "theme": "convoy", "narration": ref.get("desc", ""),
        "notes": (f"地形样例图（terrain-sample，插画切片）：对应地形说明 terrain/terrain.{terrain_id}.json"
                  f"（{ref.get('name', '')}）。图集 = maps/images/terrain-sample/{atlas_name}（每格 = 插画对应位置）。"),
        "tilesets": [{
            "firstgid": 1,
            "image": f"../images/terrain-sample/{atlas_name}",
            "imagewidth": w, "imageheight": h, "columns": cols,
        }],
        "layers": [
            {"type": "tilelayer", "name": "Ground", "id": 1, "width": cols, "height": rows, "data": data},
            {"type": "tilelayer", "name": "Props", "id": 2, "width": cols, "height": rows, "data": props},
            {"type": "objectgroup", "name": "Actors", "id": 3, "objects": objects},
        ],
    }
    out_dir = maps_dir / "terrain-sample"
    out_dir.mkdir(exist_ok=True)
    out = out_dir / f"{terrain_id}.json"
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"已切片：{out}")
    print(f"  插画 {w}x{h} → {cols}x{rows} 格（专属图集 {img_dir / atlas_name}）")
    print(f"  对象 {len(objects)} 个叠放在插画上")
    # ★ 双写插件 dev 静态目录（游戏内 dev fetch 退路的数据源：vue/public/maps/...）
    # repo 推导：maps → <故事> → map_design → convoy-doomsday → workshops → 仓库根（不依赖脚本自身位置）
    repo = maps_dir.parents[4]
    pub_maps = repo / "plugins" / "convoy-doomsday" / "vue" / "public" / "maps"
    (pub_maps / "terrain-sample").mkdir(parents=True, exist_ok=True)
    (pub_maps / "images" / "terrain-sample").mkdir(parents=True, exist_ok=True)
    shutil.copy2(out, pub_maps / "terrain-sample" / f"{terrain_id}.json")
    shutil.copy2(img_dir / atlas_name, pub_maps / "images" / "terrain-sample" / atlas_name)
    print(f"  已同步插件 dev 目录：{pub_maps / 'terrain-sample' / f'{terrain_id}.json'}")
    return out


if __name__ == "__main__":
    maps_dir = Path(sys.argv[1])
    terrain_id = sys.argv[2]
    image_path = Path(sys.argv[3])
    slice_sample(maps_dir, terrain_id, image_path)
