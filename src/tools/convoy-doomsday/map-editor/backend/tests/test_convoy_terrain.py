"""
convoy_terrain 移植端的等价测试
================================
被测对象是从插件 TS 逐行移植到 Python 的几段逻辑。这里不「另写一份期望值」，
而是用 tests/ts_oracle.mjs 在 Node 里直接执行**插件源码里的原函数**，逐值比对：

  validate_layers   ↔ entry.ts validateTerrainLayers        （RLE 解码 / gid 白名单 / 行长漂移）
  pick_terrain      ↔ convoySegment.ts loadTerrainRef        （参考地形命中）
  merge_layers      ↔ convoySegment.ts mergeAgentTerrain     （agent 图层合并回拼装结果）
  system_prompt     ↔ plugins.prompts.ts PROMPT_CONVOY_TERRAIN
  agent_meta / user_prompt ↔ entry.ts generateSegmentTerrainAI 的拼装语句

外加不需要对照实现的部分：JS 转换语义、地形文件分类、游戏 meta 复用、兜底拼装桥。

运行（在 backend/ 目录下）：
    python -m unittest tests.test_convoy_terrain -v
需要 Node + 插件 vue/node_modules 里的 esbuild；缺失时相关用例自动跳过。
"""
import hashlib
import json
import math
import os
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parents[4]
sys.path.insert(0, str(BACKEND_DIR))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import fake_llm  # noqa: E402
from convoy_terrain import agent, assembler  # noqa: E402
from convoy_terrain import meta as meta_mod  # noqa: E402
from convoy_terrain import terrain_ref  # noqa: E402
from convoy_terrain.jscompat import (  # noqa: E402
    js_falsy, js_is_integer, js_json_stringify, js_number, js_number_text, js_string, to_int32,
)

# 不带 NODE_ENV 跑测试时 env_loader 会加载 .env.dev：它的 LOG_PATH 是示例路径 D:\Users\xxx\…。
# 测试不该往那里、也不该往用户的请求落盘目录写东西 —— 这两个开关都是调用时读环境变量的，这里改掉。
os.environ["AI_TEXT_DEBUG_HTTP_REQ"] = "0"
os.environ["LOG_PATH"] = os.path.join(tempfile.gettempdir(), "convoy-terrain-tests")

PLUGIN_ROOT = REPO_ROOT / "plugins" / "convoy-doomsday"
COLL_DIR = (REPO_ROOT / "workshops" / "convoy-doomsday" / "map_design"
            / "末世选择，从解析神明开始成神")
STORY = COLL_DIR.name
ORACLE = Path(__file__).with_name("ts_oracle.mjs")
NODE = shutil.which("node")
HAS_ORACLE = bool(NODE) and (PLUGIN_ROOT / "vue" / "node_modules" / "esbuild").exists()

GIDS = [0, 7865, 7985, 7866, 9298, 9305, 7858, 7356, 8298]
BAD_GIDS = [1, 12, 7864, 99999, 7859]


def oracle(op, **payload):
    """跑一次对照实现（stdin 进 / stdout 出，均为 UTF-8 JSON）。"""
    proc = subprocess.run(
        [NODE, str(ORACLE), str(PLUGIN_ROOT)],
        input=json.dumps({"op": op, **payload}, ensure_ascii=False, allow_nan=False),
        capture_output=True, text=True, encoding="utf-8", timeout=300,
    )
    if proc.returncode != 0:
        raise AssertionError(f"oracle {op} 退出码 {proc.returncode}：{proc.stderr[:800]}")
    out = json.loads(proc.stdout)
    if not out.get("ok"):
        raise AssertionError(f"oracle {op} 失败：{out.get('error')}")
    return out


def canon(value, as_float=False):
    """数值归一。默认：整数值浮点 ↔ 整数；as_float：一律按 double 比（大整数传输后会丢低位，JS 里本来就只有 double）。"""
    if as_float and isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, dict):
        return {k: canon(v, as_float) for k, v in value.items()}
    if isinstance(value, list):
        return [canon(v, as_float) for v in value]
    return value


def canon_layers(layers, from_js=False):
    """校验结果的 data 列表：NaN 归一成 "NaN"（对照实现经 JSON 传输时 NaN 会变成 null）。"""
    out = []
    for layer in layers or []:
        data = []
        for x in layer["data"]:
            if (from_js and x is None) or (isinstance(x, float) and x != x):
                data.append("NaN")
            else:
                data.append(canon(x))
        out.append({**layer, "data": data})
    return out


def brief(value, limit=260):
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= limit else text[:limit] + "…"


def valid_rle(width, height=20, names=("ground", "decor")):
    """一份完全合规的 RLE 输出（天空带 + 三段地面）。"""
    tiled = {"layers": []}
    for name in names:
        rows = [f"0 x{width}" for _ in range(min(4, height))]
        a, b = width // 3, width // 4
        rows += [f"7865 x{a},9298 x{b},7865 x{width - a - b}" for _ in range(height - len(rows))]
        tiled["layers"].append({"name": name, "width": width, "height": height, "rows": rows})
    return tiled


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestValidateLayersEquivalence(unittest.TestCase):
    """agent.validate_layers ↔ entry.ts validateTerrainLayers"""

    @classmethod
    def fuzz_cases(cls, n=500, seed=20261205):
        rng = random.Random(seed)
        cases = []
        for _ in range(n):
            width = rng.randint(4, 140)
            height = rng.randint(4, 20)
            layers = []
            for li in range(rng.randint(0, 3)):
                layer = {}
                if rng.random() < 0.9:
                    layer["name"] = rng.choice(
                        ["ground", "decor", "Ground", "DECOR", "", None, 0, False, "layer", 7, "细节层"])
                layer["width"] = rng.choice([width, width, width, str(width), float(width), width + 1, None, 0, "abc"])
                layer["height"] = rng.choice([height, height, height, str(height), float(height), height - 1, None])
                if rng.random() < 0.85:
                    n_rows = height if rng.random() < 0.9 else rng.randint(0, height + 2)
                    rows = []
                    for r in range(n_rows):
                        runs = []
                        for _ in range(rng.randint(0, 4)):
                            roll = rng.random()
                            if roll < 0.82:
                                gid = rng.choice(GIDS if rng.random() < 0.94 else BAD_GIDS)
                                count = rng.choice([0, 1, 2, 3, rng.randint(1, 40), width, width + rng.randint(-6, 6)])
                                runs.append(
                                    f"{rng.choice(['', ' '])}{gid}{rng.choice(['', ' '])}"
                                    f"{rng.choice(['x', '×', '*'])}{rng.choice(['', ' '])}{count}"
                                    f"{rng.choice(['', ' '])}")
                            elif roll < 0.92:
                                runs.append(rng.choice(
                                    ["abc", "12x", "7865 x", "x3", "", " ", "7_865 x3", "0x10 x2",
                                     "-1 x3", "1.5 x2", "7865 x 3 x 4", "7865,3", "７８６５ x3",
                                     "7865\u00a0x3", "\ufeff0 x3", "7865\u3000x2", "0\x1cx3", "0\u2028x2"]))
                            else:
                                runs.append(rng.choice([None, 5, 1.5, True]))
                        rows.append(",".join(runs) if all(isinstance(x, str) for x in runs) and rng.random() < 0.6
                                    else runs)
                    layer["rows"] = rows
                else:
                    length = width * height if rng.random() < 0.7 else rng.randint(0, width * height + 3)
                    layer["data"] = [
                        rng.choice(GIDS + BAD_GIDS + [None, "", 7865.0, 7865.5, -1, "9298", "7865.5", "abc", False, 0])
                        for _ in range(length)
                    ]
                layers.append(layer)
            cases.append({"tiled": {"layers": layers}, "width": width, "height": height})
        return cases

    def curated_cases(self):
        w, h = 12, 6
        return [
            ("空对象", {"layers": []}, w, h),
            ("无 layers 键", {}, w, h),
            ("layers 非数组", {"layers": {"a": 1}}, w, h),
            ("layers 为 null", {"layers": None}, w, h),
            ("顶层非对象", [1, 2], w, h),
            ("顶层为 null", None, w, h),
            ("合规 RLE", valid_rle(w, h), w, h),
            ("宽用字符串", {"layers": [{"name": "ground", "width": str(w), "height": float(h),
                                 "rows": [f"0 x{w}"] * h}]}, w, h),
            ("宽不符", {"layers": [{"name": "ground", "width": w + 1, "height": h, "rows": [f"0 x{w}"] * h}]}, w, h),
            ("缺 width/height", {"layers": [{"name": "ground", "rows": [f"0 x{w}"] * h}]}, w, h),
            ("图层是标量", {"layers": [42]}, w, h),
            ("图层是 null", {"layers": [None]}, w, h),
            ("图层是数组", {"layers": [["a", "b"]]}, w, h),
            ("rows 行数 19/20", {"layers": [{"name": "ground", "width": w, "height": 20, "rows": [f"0 x{w}"] * 19}]},
             w, 20),
            ("行长不足→补齐", {"layers": [{"name": "ground", "width": 10, "height": 2, "rows": ["7865 x3", "0 x0"]}]},
             10, 2),
            ("行长超出→截断", {"layers": [{"name": "ground", "width": 4, "height": 2, "rows": ["7865 x9", "9298 x6"]}]},
             4, 2),
            ("非法 gid", {"layers": [{"name": "ground", "width": w, "height": 1, "rows": [f"7865 x3,12345 x2,0 x{w - 5}"]}]},
             w, 1),
            ("非法 run", {"layers": [{"name": "ground", "width": w, "height": 1, "rows": ["7865 x3,12x,0 x7"]}]}, w, 1),
            ("满行后才出现的非法 run 也要报", {"layers": [{"name": "ground", "width": 4, "height": 1, "rows": ["0 x9,abc"]}]},
             4, 1),
            ("满行后才出现的非法 gid 也要报", {"layers": [{"name": "ground", "width": 4, "height": 1, "rows": ["0 x9,9 x1"]}]},
             4, 1),
            ("run 用数组", {"layers": [{"name": "decor", "width": 5, "height": 1, "rows": [["0 x2", 7865, "9298 x2"]]}]},
             5, 1),
            ("name 缺失→layer0", {"layers": [{"width": w, "height": 1, "rows": [f"0 x{w}"]}]}, w, 1),
            ("name 为空串", {"layers": [{"name": "", "width": 1, "height": 1, "rows": ["bad"]}]}, 1, 1),
            ("name 为 0", {"layers": [{"name": 0, "width": 1, "height": 1, "rows": ["bad"]}]}, 1, 1),
            ("name 为 null", {"layers": [{"name": None, "width": 1, "height": 1, "rows": ["bad"]}]}, 1, 1),
            ("缺 rows/data", {"layers": [{"name": "ground", "width": w, "height": h}]}, w, h),
            ("旧版全量 data", {"layers": [{"name": "ground", "width": w, "height": 1, "data": [7865] * w}]}, w, 1),
            ("data 长度不符", {"layers": [{"name": "ground", "width": w, "height": 1, "data": [7865] * (w + 1)}]}, w, 1),
            ("data 含非法 gid", {"layers": [{"name": "ground", "width": 3, "height": 1, "data": [7865, 7, 0]}]}, 3, 1),
            ("data 含小数 gid", {"layers": [{"name": "ground", "width": 3, "height": 1, "data": [7865.5, 0, 0]}]}, 3, 1),
            ("data 含字符串数字", {"layers": [{"name": "ground", "width": 3, "height": 1, "data": ["9298", "0", 7865.0]}]},
             3, 1),
            ("data 含 null/空串/false", {"layers": [{"name": "ground", "width": 3, "height": 1, "data": [None, "", False]}]},
             3, 1),
            ("data 含负数", {"layers": [{"name": "ground", "width": 2, "height": 1, "data": [-1, 0]}]}, 2, 1),
            ("data 含非数字串", {"layers": [{"name": "ground", "width": 2, "height": 1, "data": ["abc", 0]}]}, 2, 1),
            ("run 前后空白/三种分隔符", {"layers": [{"name": "ground", "width": 9, "height": 1, "rows": [" 0x3 , 7865×3,9298 * 3 "]}]},
             9, 1),
        ]

    def check(self, cases, labels=None):
        results = oracle("validate", cases=cases)["results"]
        self.assertEqual(len(results), len(cases))
        for i, (case, js) in enumerate(zip(cases, results)):
            where = f"case #{i}" + (f"（{labels[i]}）" if labels else "")
            layers, error = agent.validate_layers(case["tiled"], case["width"], case["height"])
            if js.get("ok"):
                self.assertIsNone(error, f"{where} JS 通过但 Python 报错：{error}\n{brief(case)}")
                self.assertEqual(canon_layers(js["layers"], from_js=True), canon_layers(layers),
                                 f"{where} 解码结果不一致\n{brief(case)}")
            else:
                self.assertIsNone(layers, f"{where} JS 报错但 Python 通过\n{brief(case)}")
                self.assertEqual(js["error"], error, f"{where} 错误信息不一致\n{brief(case)}")

    def test_curated(self):
        rows = self.curated_cases()
        self.check([{"tiled": t, "width": w, "height": h} for _, t, w, h in rows], [n for n, _, _, _ in rows])

    def test_fuzz_500(self):
        self.check(self.fuzz_cases(500))

    def test_huge_run_does_not_blow_up(self):
        """JS 原函数遇到超大行程会分配巨量内存（游戏内的隐患）；移植端直接按宽度截断。"""
        layers, error = agent.validate_layers(
            {"layers": [{"name": "ground", "width": 6, "height": 2, "rows": ["0 x999999999", "7865 x3, 9298 x999999999"]}]},
            6, 2,
        )
        self.assertIsNone(error)
        self.assertEqual([0] * 6 + [7865] * 3 + [9298] * 3, layers[0]["data"])


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestPickTerrainEquivalence(unittest.TestCase):
    """terrain_ref.pick_terrain ↔ convoySegment.ts loadTerrainRef"""

    @classmethod
    def setUpClass(cls):
        # 2026-12-05 起地形文件在 maps/terrain/ 子目录（terrain_ref.load_terrain_list 有旧布局回退）
        list_path = COLL_DIR / "maps" / "terrain" / "terrain-list.json"
        if not list_path.exists():
            list_path = COLL_DIR / "maps" / "terrain-list.json"
        cls.list_doc = json.loads(list_path.read_text(encoding="utf-8-sig"))
        cls.base = cls.list_doc["terrains"]
        ref0 = COLL_DIR / "maps" / "terrain" / cls.list_doc["terrains"][0]["refFile"]
        if not ref0.exists():
            ref0 = COLL_DIR / "maps" / cls.list_doc["terrains"][0]["refFile"]
        if not ref0.exists():
            raise unittest.SkipTest("地图集里没有参考地形文件")

    def py_expected_file(self, terrains, type_, weather):
        """对照实现返回的是「参考地形文件的内容」，这里换算成同一口径：命中条目的 refFile。"""
        hit, _how = terrain_ref.pick_terrain(terrains, type_, weather)
        if hit is None or js_falsy(hit.get("id")) or js_falsy(hit.get("refFile")) or not hit.get("ref"):
            return None
        return js_string(hit.get("refFile"))

    def make_case(self, entries, type_, weather, unreadable=()):
        docs = {"terrain-list.json": {"terrains": entries}}
        terrains = []
        for t in entries:
            if not isinstance(t, dict) or js_falsy(t.get("id")) or js_falsy(t.get("refFile")):
                continue
            ref = None
            if t["refFile"] not in unreadable:
                ref = {"__file": t["refFile"]}
                docs[t["refFile"]] = ref
            terrains.append({**t, "ref": ref})
        return {"case": {"docs": docs, "type": type_, "weather": weather}, "terrains": terrains}

    def check(self, built):
        results = oracle("pick", cases=[b["case"] for b in built])["results"]
        for i, (b, ref) in enumerate(zip(built, results)):
            c = b["case"]
            js_file = None if ref is None else ref.get("__file")
            py_file = self.py_expected_file(b["terrains"], c["type"], c["weather"])
            self.assertEqual(
                js_file, py_file,
                f"case #{i} type={c['type']!r} weather={c['weather']!r} JS→{js_file} Python→{py_file}\n"
                f"{brief([t.get('id') for t in b['terrains']])}")

    def test_real_list_every_template(self):
        """故事设定包里每个模板的 场景类型 × 天气 组合，都应与游戏内命中同一地形。"""
        pack = meta_mod.load_pack(COLL_DIR) or {}
        templates = pack.get("maps", {}).get("templates", [])
        weathers = sorted({w for tpl in templates for w in tpl.get("weather", [])}) or ["晴"]
        built = [self.make_case(self.base, tpl["type"], w) for tpl in templates for w in weathers]
        self.check(built)

    def test_variants_and_fuzz(self):
        rng = random.Random(7)
        no_default = [t for t in self.base if t.get("id") != "grassland"]
        no_rules = [{**t, "match": {}} for t in self.base]
        broken = [None, "x", {"id": "", "refFile": "terrain.x.json"}, {"id": "noref"},
                  {"id": 5, "refFile": "terrain.forest.json"},
                  {"id": "numrule", "refFile": "terrain.ruins.json",
                   "match": {"typesAny": [12, None, "荒"]}}]
        pools = [self.base, list(reversed(self.base)), no_default, no_rules, self.base + broken,
                 broken + no_default, [broken[-1]], []]
        words = [None, "", 0, False, 5, "废墟城市", "高速公路", "郊野农田", "桥梁塌方", "加油站", "废土", "沙暴",
                 "森林", "农田", "废墟", "12", "null", "荒", "戈壁大风", "x"]
        built = []
        for _ in range(400):
            entries = rng.choice(pools)
            unreadable = tuple(
                t["refFile"] for t in entries
                if isinstance(t, dict) and t.get("refFile") and rng.random() < 0.15)
            built.append(self.make_case(
                copy_entries(entries), rng.choice(words), rng.choice(words), unreadable))
        self.check(built)

    def test_how_flag(self):
        terrains = terrain_ref.list_terrains(COLL_DIR)
        hit, how = terrain_ref.pick_terrain(terrains, "密林深处", "雨")
        self.assertEqual(("forest", "match"), (hit["id"], how))
        hit, how = terrain_ref.pick_terrain(terrains, "完全无关的场景", "")
        self.assertEqual(("grassland", "default"), (hit["id"], how))
        self.assertEqual((None, "none"), terrain_ref.pick_terrain([], "废土", "沙暴"))


def copy_entries(entries):
    return json.loads(json.dumps(entries, ensure_ascii=False))


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestMergeLayersEquivalence(unittest.TestCase):
    """agent.merge_layers ↔ convoySegment.ts mergeAgentTerrain"""

    def fake_tiled(self, width, height, names):
        rng = random.Random(1)
        layers = []
        for i, name in enumerate(names):
            layers.append({"id": i + 1, "name": name, "type": "tilelayer", "x": 0, "y": 0,
                           "width": width, "height": height,
                           "data": [rng.choice(GIDS) for _ in range(width * height)]})
        layers.append({"id": 99, "name": "Actors", "type": "objectgroup",
                       "objects": [{"id": 1, "name": "SPAWN_POINT", "x": 96, "y": 352,
                                    "properties": [{"name": "entity_type", "type": "string", "value": "SPAWN_POINT"}]}]})
        return {"type": "map", "width": width, "height": height, "name": "废土公路·清晨",
                "layers": layers, "tilesets": [{"firstgid": 1, "source": "../compiled_dawnlike.json"}]}

    def test_cases(self):
        rng = random.Random(99)
        cases = []
        for i in range(300):
            width, height = rng.randint(2, 30), rng.randint(2, 6)
            names = rng.choice(
                [["Ground", "Props"], ["Props", "Ground"], ["Ground"], ["Props"], [],
                 ["ground", "DECOR", "Extra"], ["Ground", None, "", 7, "Obstacles"],
                 ["Ground", "Props", "Actors2"]])
            tiled = self.fake_tiled(width, height, names)
            if rng.random() < 0.1:
                tiled["layers"].insert(0, {"name": "Broken", "type": "tilelayer", "width": width})   # 无 data
            layers = []
            for name in ["ground", "decor", "GROUND", "Decor", "other", "ground"]:
                if rng.random() < 0.55:
                    length = width * height if rng.random() < 0.8 else rng.randint(0, width * height + 2)
                    layers.append({
                        "name": name,
                        "width": rng.choice([width, width, str(width), width + 1, None]),
                        "height": height,
                        "data": [rng.choice(GIDS + BAD_GIDS + [None, "", 7865.9, -3, 4294967296 + 5, 2 ** 31])
                                 for _ in range(length)],
                    })
            cases.append({"segKey": f"seg{i}", "width": width, "height": height,
                          "tiled": tiled, "layers": layers, "py_tiled": copy_entries(tiled)})
        results = oracle("merge", cases=[
            {k: c[k] for k in ("segKey", "width", "height", "tiled", "layers")} for c in cases])["results"]
        for i, (c, js) in enumerate(zip(cases, results)):
            merged, replaced = agent.merge_layers(c["py_tiled"], c["layers"], c["width"], c["height"])
            self.assertEqual(canon(js["tiled"]), canon(merged), f"case #{i} 合并结果不一致\n{brief(c['layers'])}")
            self.assertEqual({"layers": []}, js["distractor"], f"case #{i} 干扰项不应被改动")
            self.assertEqual(c["tiled"], c["py_tiled"], f"case #{i} 入参不该被修改")

    def test_replaced_names_and_input_untouched(self):
        tiled = self.fake_tiled(3, 2, ["Ground", "Props"])
        before = copy_entries(tiled)
        data = [7865] * 6
        merged, replaced = agent.merge_layers(
            tiled, [{"name": "ground", "width": 3, "height": 2, "data": data},
                    {"name": "decor", "width": 3, "height": 2, "data": [7356] * 6}], 3, 2)
        self.assertEqual(["Ground", "Props"], replaced)
        self.assertEqual([7865] * 6, merged["layers"][0]["data"])
        self.assertEqual([7356] * 6, merged["layers"][1]["data"])
        self.assertEqual(before, tiled)
        self.assertEqual("废土公路·清晨", merged["name"])
        self.assertIsNot(tiled["layers"][0], merged["layers"][0])


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestSegmentSeal(unittest.TestCase):
    """★ M0 密封不变量（2026-12-06）：真实 buildSegmentTiled 的 blockedCells 上洪泛——
    可走带（tiled.layout 采样区间，旧口径行 7~14）不得连通天空带与底边界（行 19）；
    出生点/出口必须可走。
    背景：图集里 wall 7858 实为石地板（blocked=false），旧实现靠图集标志判碰撞，
    实测 40 段全部能从路面走出可走带。"""

    def specs(self):
        specs = []
        for seg in range(1, 9):
            specs.append(meta_mod.spec_of(meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "default", seg)))
        rng = random.Random(5)
        for _ in range(8):
            specs.append({
                "seg": rng.randint(1, 60), "templateId": "x",
                "type": rng.choice(["废墟街巷", "开阔田埂", "林间小径", "高速公路"]),
                "weather": rng.choice(["阴", "晴", "小雨"]), "time": rng.choice(["昏", "昼", "夜"]),
                "risk": rng.choice(["safe", "danger"]), "narration": "",
                "enemies": [], "chests": [], "seed": rng.randint(1, 10 ** 9),
            })
        return specs

    def test_walkband_never_leaks(self):
        specs = self.specs()
        results = oracle("seal", cases=[{"spec": s} for s in specs])["results"]
        for s, r in zip(specs, results):
            tag = f"seg {s.get('seg')} ({s.get('risk')})"
            self.assertTrue(r["ignore"], f"{tag} 缺 ignoreTileFlags")
            self.assertEqual(r["w"] * r["h"], r["maskLen"], f"{tag} 掩码长度不符")
            self.assertEqual(0, r["sky"], f"{tag} 可走带能走到天空带（{r['sky']} 列漏口）")
            self.assertEqual(0, r["bottom"], f"{tag} 可走带能走到底边界（{r['bottom']} 列漏口）")
            self.assertGreaterEqual(r["openRows"], 6, f"{tag} 可走带开放行数不足")
            self.assertTrue(r["spawnFree"], f"{tag} 出生点落在阻挡格")
            self.assertTrue(r["exitFree"], f"{tag} 出口落在阻挡格")


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestSampleMask(unittest.TestCase):
    """★ M0 样例覆盖路径无隐形墙（2026-12-06）：样例专属图集没有语义碰撞标志，
    切片 gid 会撞上公共图集 blocked id（废墟样例一段可走带内 80 格隐形墙）。
    覆盖注册后必须只留行带掩码：可走带全 0、其外全 1。"""

    @classmethod
    def setUpClass(cls):
        cls.sample_dir = COLL_DIR / "maps" / "terrain-sample"
        if not cls.sample_dir.exists():
            cls.sample_dir = COLL_DIR / "terrain-sample"
        cls.docs = {}
        for p in sorted(cls.sample_dir.glob("*.json")):
            cls.docs[f"terrain-sample/{p.name}"] = json.loads(p.read_text(encoding="utf-8-sig"))
        if not cls.docs:
            raise unittest.SkipTest("地图集里没有 terrain-sample 样例")

    def test_registered_sample_has_band_mask_only(self):
        cases = []
        for i, tid in enumerate(sorted(k.rsplit("/", 1)[-1][:-5] for k in self.docs)):
            spec = meta_mod.spec_of(meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "default", 10 + i))
            cases.append({"levelName": f"convoySeg{10 + i}", "key": str(10 + i), "terrainId": tid, "spec": spec})
        results = oracle("sample", cases=cases, docs=self.docs)["results"]
        for c, r in zip(cases, results):
            self.assertTrue(r["ok"], f"{c['terrainId']} 样例覆盖失败")
            tiled = r["tiled"]
            self.assertIsNotNone(tiled, f"{c['terrainId']} 未注册")
            self.assertTrue(tiled.get("ignoreTileFlags"), f"{c['terrainId']} 缺 ignoreTileFlags")
            w, h = tiled["width"], tiled["height"]
            mask = tiled.get("blockedCells")
            self.assertIsInstance(mask, list, f"{c['terrainId']} 缺 blockedCells")
            self.assertEqual(w * h, len(mask))
            for row in range(h):
                # 行带随本段 tiled.layout 采样走；缺 layout 块的旧图回退 7~14
                layout = tiled.get("layout") or {}
                try:
                    wt, wb = int(layout["walkTop"]), int(layout["walkBot"])
                except (KeyError, TypeError, ValueError):
                    wt, wb = 7, 14
                expect = 0 if wt <= row <= wb else 1
                got = set(mask[row * w:(row + 1) * w])
                self.assertEqual({expect}, got, f"{c['terrainId']} 行 {row} 掩码不符（隐形墙/漏封）")
            # ★ 错乱修复回归锁（2026-12-06）：样例 gid 指向专属图集，注册地图必须把样例
            #   tilesets（tilesets[0].image）一起带过来 —— 否则编号被公共图集解释 = 物品栏拼图
            src_ts = self.docs[f"terrain-sample/{c['terrainId']}.json"].get("tilesets") or []
            if src_ts and src_ts[0].get("image"):
                reg_ts = tiled.get("tilesets") or []
                self.assertTrue(reg_ts and reg_ts[0].get("image") == src_ts[0]["image"],
                                f"{c['terrainId']} 注册地图未携带样例专属图集（gid 错图根源）")
                self.assertEqual(int(reg_ts[0].get("columns") or 0), int(src_ts[0].get("columns") or 0),
                                 f"{c['terrainId']} 专属图集列数与样例不符（错位根源）")


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestCompose(unittest.TestCase):
    """★ M1 布局编译器（2026-12-06）：默认设计单 × 六地形 × 极端设计单——
    不变量（ground 满铺 / 行带掩码 / gid ∈ palette / 连通）、确定性、schema 校验。"""

    @classmethod
    def setUpClass(cls):
        cls.palettes = {}
        cls.tiles = {}
        for t in terrain_ref.list_terrains(COLL_DIR):
            cls.palettes[t["id"]] = t["ref"].get("palette") or {}
            cls.tiles[t["id"]] = t["ref"].get("tiles") or {}
        if not cls.palettes:
            raise unittest.SkipTest("地图集里没有地形说明")

    def case(self, terrain_id, seed, width=148, blueprint=None, meta=None):
        return {"terrainId": terrain_id, "seed": seed, "width": width,
                "palette": self.palettes.get(terrain_id, {}), "tiles": self.tiles.get(terrain_id, {}),
                "blueprint": blueprint, "meta": meta}

    @staticmethod
    def _allowed(pal, tiles):
        out = set(pal.values()) | {0}
        for key, val in (tiles or {}).items():
            if key == "landmark":
                for arr in (val or {}).values():
                    out.update(arr)
            else:
                out.update(val)
        return out

    def check_invariants(self, c, r, tag):
        self.assertEqual([], r["bad"], f"{tag} 默认设计单 schema 不合格：{r['bad']}")
        self.assertIsNone(r["err"], f"{tag} 编译失败：{r['err']}")
        w, h = c["width"], 20
        ground, props, blocked = r["ground"], r["props"], r["blocked"]
        pal = self._allowed(c["palette"], c["tiles"])
        for row in range(4, h):
            self.assertNotIn(0, ground[row * w:(row + 1) * w], f"{tag} ground 行 {row} 有洞（黑块风险）")
        self.assertEqual([0] * (4 * w), ground[:4 * w], f"{tag} 天空带应留空")
        self.assertEqual(set(ground) | set(props), (set(ground) | set(props)) & pal, f"{tag} 出现 palette 外 gid")
        for row in list(range(0, 7)) + list(range(15, h)):
            self.assertEqual({1}, set(blocked[row * w:(row + 1) * w]), f"{tag} 行 {row} 掩码应全阻挡")
        for row in range(7, 15):
            for col in range(w):
                i = row * w + col
                if blocked[i]:
                    self.assertTrue(props[i] or ground[i] == c["palette"].get("water"),
                                    f"{tag} 可走带阻挡格 {row},{col} 既非实体地标也非水")
        rm = (c["tiles"] or {}).get("roadMain") or []
        if rm:
            self.assertTrue(set(ground) & set(rm), f"{tag} tiles.roadMain 一个都没用上（多候选未生效）")

    def test_default_blueprints_all_terrains(self):
        for tid in self.palettes:
            for seed in (11, 777):
                c = self.case(tid, seed)
                r = oracle("compose", cases=[c])["results"][0]
                self.check_invariants(c, r, f"{tid}#{seed}")

    def test_deterministic_and_seed_sensitive(self):
        c = self.case("ruins", 4242)
        a, b = oracle("compose", cases=[c, {**c}])["results"]
        self.assertEqual(a["sem"], b["sem"], "同输入必须同输出")
        self.assertEqual(a["ground"], b["ground"])
        d = oracle("compose", cases=[{**c, "seed": 4243}])["results"][0]
        self.assertNotEqual(a["sem"], d["sem"], "不同种子应有不同布局")

    def test_extreme_blueprints(self):
        extremes = [
            {"width": 110}, {"width": 149},
            {"blueprint": {"version": 2, "road": {"path": "narrow", "shape": "dip", "surface": "gravel", "condition": "broken"},
                           "zones": [{"span": [0, 0.5], "north": "dense", "south": "dense", "scatter": "sparse"},
                                     {"span": [0.5, 1], "north": "dense", "south": "dense", "scatter": "sparse"}],
                           "landmarks": [], "beats": []}},
            {"blueprint": {"version": 2, "road": {"path": "wide", "shape": "straight", "surface": "brick", "condition": "intact"},
                           "zones": [{"span": [0, 0.25], "north": "open", "south": "open", "scatter": "lush"},
                                     {"span": [0.25, 0.5], "north": "gapped", "south": "dense", "scatter": "normal"},
                                     {"span": [0.5, 0.75], "north": "dense", "south": "gapped", "scatter": "sparse"},
                                     {"span": [0.75, 1], "north": "thick", "south": "thick", "scatter": "lush"}],
                           "landmarks": [], "beats": []}},
        ]
        for i, ex in enumerate(extremes):
            c = {**self.case("wasteland", 900 + i), **ex}
            r = oracle("compose", cases=[c])["results"][0]
            self.check_invariants(c, r, f"极端#{i}")

    def test_schema_rejects_bad_blueprints(self):
        kinds = ["brokenWall", "wreck"]
        bads = [
            {"version": 2, "road": {"path": "fly", "shape": "straight", "surface": "dirt", "condition": "intact"},
             "zones": [{"span": [0, 1], "north": "dense", "south": "dense", "scatter": "normal"}],
             "landmarks": [], "beats": []},
            {"version": 2, "road": {"path": "normal", "shape": "straight", "surface": "dirt", "condition": "intact"},
             "zones": [{"span": [0, 0.4], "north": "dense", "south": "dense", "scatter": "normal"},
                       {"span": [0.5, 1], "north": "dense", "south": "dense", "scatter": "normal"}],
             "landmarks": [], "beats": []},
            {"version": 2, "road": {"path": "normal", "shape": "straight", "surface": "dirt", "condition": "intact"},
             "zones": [{"span": [0, 1], "north": "dense", "south": "dense", "scatter": "normal"}],
             "landmarks": [{"at": 0.5, "kind": "dragon", "side": "north", "size": "large"}], "beats": []},
            {"version": 2, "road": {"path": "normal", "shape": "straight", "surface": "dirt", "condition": "intact"},
             "zones": [{"span": [0, 1], "north": "dense", "south": "dense", "scatter": "normal"}],
             "landmarks": [], "beats": [{"at": 0.5, "who": "dragon", "where": "roadside", "near": None}]},
            {"version": 2, "road": {"path": "normal", "shape": "straight", "surface": "dirt", "condition": "intact"},
             "zones": [{"span": [0, 1], "north": "dense", "south": "dense", "scatter": "normal"}],
             "landmarks": [], "beats": []},
        ]
        results = oracle("compose", cases=[{**self.case("ruins", 5, blueprint=b), "kinds": kinds} for b in bads])["results"]
        for b, r in zip(bads, results):
            self.assertTrue(r["bad"], f"应判不合格的设计单过了校验：{b}")


    def test_material_b_uses_sample_atlas(self):
        """★ M4 B 包：materialB 声明存在时，地面用样例插画纹理池（专属图集 gid），附带 tilesets[0]。"""
        for tid in self.palettes:
            ref = terrain_ref.load_terrain_ref(COLL_DIR, f"terrain.{tid}.json")
            mb = (ref or {}).get("materialB")
            if not mb:
                continue
            c = {**self.case(tid, 31), "materialB": mb}
            r = oracle("compose", cases=[c])["results"][0]
            tag = f"B:{tid}"
            self.assertIsNone(r["err"], f"{tag} 编译失败：{r['err']}")
            self.assertIsNotNone(r["tileset"], f"{tag} 缺 tilesets[0]")
            self.assertTrue(r["tileset"]["image"].endswith(f"terrain-materials/{tid}.png"), f"{tag} 图集路径不符")
            cols, total = r["tileset"]["columns"], r["tileset"]["imageheight"] // 32
            w, h = c["width"], 20
            for row in range(4, h):
                self.assertNotIn(0, r["ground"][row * w:(row + 1) * w], f"{tag} ground 行 {row} 有洞")
            self.assertTrue(all(0 < g <= cols * total for g in r["ground"] if g), f"{tag} gid 超出图集范围")
            self.assertEqual(set(r["props"]), {0}, f"{tag} B 包不应叠像素地标精灵（风格混搭）")
            return
        raise unittest.SkipTest("地形说明里没有 materialB 声明")


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestWalkRuntime(unittest.TestCase):
    """★ M0 运行时级验证（2026-12-06）：用游戏自己的 collision.ts（buildWalkGrid + resolveMove）
    对比新旧口径——旧口径（无掩码、信图集标志）可走带连通天空带且玩家能爬出去；
    新口径（ignoreTileFlags + blockedCells）密封且向上走被墙停住。"""

    def test_old_leaks_new_seals(self):
        specs = [meta_mod.spec_of(meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "default", s))
                 for s in (1, 2, 3, 5, 8)]
        results = oracle("walk", cases=[{"spec": s} for s in specs])["results"]
        for s, r in zip(specs, results):
            tag = f"seg {s.get('seg')}"
            # 旧口径复现缺陷：可走带能连通天空带（数据级证据，非断言必需）
            self.assertGreater(r["oldLeak"]["sky"], 0, f"{tag} 旧口径应复现漏口（否则对照无意义）")
            self.assertGreaterEqual(r["leakCol"], 0, f"{tag} 旧口径找不到竖直漏口列")
            self.assertEqual(0, r["newLeak"]["sky"], f"{tag} 新口径仍漏天空带")
            self.assertEqual(0, r["newLeak"]["bottom"], f"{tag} 新口径仍漏底边界")
            # 向上爬 20 米：新口径停在可走带内（行 7~14 → z ∈ [-3,4]，含碰撞半径余量）
            self.assertGreaterEqual(r["newClimbZ"], -4.0,
                                    f"{tag} 新口径玩家爬出了可走带（z={r['newClimbZ']}）")
            self.assertGreaterEqual(r["newLeakClimbZ"], -4.0,
                                    f"{tag} 新口径在旧漏口列仍能爬出（z={r['newLeakClimbZ']}）")
            self.assertLess(r["oldLeakClimbZ"], -6.0,
                            f"{tag} 旧口径在漏口列应能爬进天空带（z={r['oldLeakClimbZ']}，对照）")


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestPromptEquivalence(unittest.TestCase):
    """提示词：system / agent meta / userPrompt 与游戏内逐字一致"""

    def test_system_prompt_equals_ts_constant(self):
        self.assertEqual(oracle("prompt")["value"], agent.system_prompt(PLUGIN_ROOT))

    def test_agent_input_matches_entry_ts(self):
        terrains = terrain_ref.list_terrains(COLL_DIR)
        self.assertTrue(terrains, "地图集里没有参考地形")
        cases = []
        for seg in range(0, 60):
            meta = meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, meta_mod.DEFAULT_SESSION_ID, seg)
            ref = terrains[seg % len(terrains)]["ref"]
            width = 110 + (seg * 7) % 41
            spec = meta_mod.spec_of(meta)
            am = agent.agent_meta(spec, str(seg))
            cases.append({"segKey": str(seg), "spec": spec, "terrainRef": ref, "width": width, "height": 20,
                          "py_meta": am, "py_user": agent.user_prompt(ref, am, width, 20)})
        results = oracle("agentInput", cases=[
            {k: c[k] for k in ("segKey", "spec", "terrainRef", "width", "height")} for c in cases])["results"]
        for c, js in zip(cases, results):
            self.assertEqual(canon(js["meta"], as_float=True), canon(c["py_meta"], as_float=True))
            self.assertEqual(js["userPrompt"], c["py_user"], "送进模型的 userPrompt 必须与游戏内逐字一致")
        # 取一份确认中文原样嵌入（没有被转成 \\uXXXX）
        self.assertIn("【参考地形 terrainRef】\n{\"id\":\"", cases[0]["py_user"])
        self.assertIn("废土", "".join(c["py_user"] for c in cases[:12]))

    def test_prompt_is_the_one_game_uses(self):
        prompt = agent.system_prompt(PLUGIN_ROOT)
        self.assertIn("末日车队路段设计师 agent", prompt)
        self.assertIn("设计单", prompt)
        self.assertNotIn("gid xN", prompt, "v1 的 RLE 契约不应再出现在提示词里")


class TestJsSemantics(unittest.TestCase):
    def test_number(self):
        n = js_number
        self.assertEqual(0, n(None)); self.assertEqual(0, n("")); self.assertEqual(12, n(" 12 "))
        self.assertEqual(1, n(True)); self.assertEqual(0, n(False)); self.assertEqual(16, n("0x10"))
        self.assertEqual(1000, n("1e3")); self.assertEqual(0, n([])); self.assertEqual(7, n([7]))
        for bad in ["abc", "1_000", "nan", "inf", "Infinity", [1, 2], {}, "0x", "12px"]:
            self.assertTrue(_is_nan(n(bad)), f"Number({bad!r}) 应为 NaN，实际 {n(bad)!r}")

    def test_string(self):
        self.assertEqual("null", js_string(None)); self.assertEqual("true", js_string(True))
        self.assertEqual("2", js_string(2.0)); self.assertEqual("1.5", js_string(1.5))
        self.assertEqual("NaN", js_string(float("nan"))); self.assertEqual("Infinity", js_string(float("inf")))

    def test_int32(self):
        self.assertEqual(5, to_int32(5.9)); self.assertEqual(-5, to_int32(-5.9))
        self.assertEqual(-2147483648, to_int32(2147483648.0)); self.assertEqual(3, to_int32(2 ** 32 + 3))
        self.assertEqual(0, to_int32(float("nan"))); self.assertEqual(0, to_int32(float("inf")))
        self.assertEqual(0, to_int32(-0.0)); self.assertEqual(-1, to_int32(4294967295.0))

    def test_falsy(self):
        for v in [None, False, 0, 0.0, -0.0, float("nan"), ""]:
            self.assertTrue(js_falsy(v), repr(v))
        for v in [True, 1, 0.5, [], [0], {}, "0", " "]:
            self.assertFalse(js_falsy(v), repr(v))
        self.assertTrue(js_is_integer(7865.0)); self.assertFalse(js_is_integer(7865.5))
        self.assertFalse(js_is_integer(float("nan")))

    def test_known_number_text(self):
        t = js_number_text
        self.assertEqual("0", t(-0.0)); self.assertEqual("2", t(2.0)); self.assertEqual("1.4", t(1.4))
        self.assertEqual("15640344950854828000", t(float(15640344950854828032)))
        self.assertEqual("100000000000000000000", t(1e20)); self.assertEqual("1e+21", t(1e21))
        self.assertEqual("0.000001", t(1e-6)); self.assertEqual("1e-7", t(1e-7))
        self.assertEqual("null", t(float("nan"))); self.assertEqual("null", t(float("inf")))
        self.assertEqual('{"a":2,"b":1.5,"c":[1,null],"d":"中"}',
                         js_json_stringify({"a": 2.0, "b": 1.5, "c": [1, float("nan")], "d": "中"}))


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestNumberTextEquivalence(unittest.TestCase):
    """js_number_text ↔ JSON.stringify(Number(x))"""

    def test_against_json_stringify(self):
        rng = random.Random(4242)
        # 边界值：定点 / 指数的分界（1e21、1e-6）、2^53 附近、种子量级的 64 位整数、极值
        values = [repr(x) for x in (
            0.0, -0.0, 1.0, 2.5, 0.1, 0.6, 1.4, 1e20, 1e21, 9.999999999999999e20,
            1e-6, 1e-7, 9.999999999999999e-7, 5e-324, 1.7976931348623157e308,
            float(2 ** 53), 123456789012345680.0, 1.2345678901234568e-7, 123.456, 1 / 3, -1.5, -1e21,
        )]
        values += ["9007199254740993", "15640344950854828032", "18446744073709552000"]
        # 随机 double 位模式（有限值）
        for _ in range(4000):
            x = struct.unpack("<d", struct.pack("<Q", rng.getrandbits(64)))[0]
            if math.isfinite(x) and x != 0:
                values.append(repr(x))
        # 随机 64 位整数（= 游戏内 derive_seed 的种子量级）
        values += [str(rng.getrandbits(64)) for _ in range(2000)]
        results = oracle("numberText", values=values)["results"]
        bad = [(v, js, js_number_text(js_number(v))) for v, js in zip(values, results)
               if js != js_number_text(js_number(v))]
        self.assertEqual([], bad[:5], f"数字文本与 JSON.stringify 不一致（共 {len(bad)} 例）")


def _is_nan(x):
    return x != x


class TestClassifyAndCatalog(unittest.TestCase):
    def test_classify(self):
        p = lambda name: Path(name)  # noqa: E731
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("mulberryTown.json")))
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("first.map.json")))
        self.assertEqual("terrain", terrain_ref.classify_maps_entry(p("terrain.wasteland.json")))
        self.assertEqual("terrain-list", terrain_ref.classify_maps_entry(p("terrain-list.json")))
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("terrain.weird.json"), {"layers": []}))
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("terrain-list.json"), {"layers": []}))
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("terrainx.json")))

    def test_classify_dungeon(self):
        """★ 预制副本（2026-12-14 副本设计.详细.md §2.1）：maps/dungeon/ 下的真 Tiled 地图算「地图」，
        而 maps/dungeon/index.json 是**副本清单**（不是地图 → 不许被当成地图覆盖/删除）。"""
        p = lambda name: Path(name)  # noqa: E731
        self.assertEqual("dungeon-list", terrain_ref.classify_maps_entry(p("dungeon/index.json")))
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("dungeon/basementCellar.json")))
        # 别的目录里的 index.json 不受影响（不是所有 index.json 都是副本清单）
        self.assertEqual("map", terrain_ref.classify_maps_entry(p("maps/index.json")))

    def test_dungeon_map_paths(self):
        """★ 编辑器能打开 / 保存 / 删除 maps/dungeon/ 下的预制副本地图，
        但**副本清单 index.json 不许被覆盖或删除**（那会让插件读不到任何预制副本）。"""
        try:
            import server  # 需要 fastapi；环境没装就跳过
        except Exception:
            self.skipTest("fastapi 不可用，跳过编辑器侧断言")
        tmp = Path(tempfile.mkdtemp())
        try:
            coll = tmp / "demo"
            (coll / "maps" / "dungeon").mkdir(parents=True)
            (coll / "maps" / "dungeon" / "index.json").write_text(json.dumps({"dungeons": []}), encoding="utf-8")
            (coll / "maps" / "dungeon" / "room1.json").write_text(json.dumps({"width": 10, "height": 10, "layers": []}), encoding="utf-8")
            # ① 子目录地图能解析
            self.assertEqual("room1.json", server.resolve_map_file(coll, "dungeon/room1").name)
            # ② 目录穿越被拦
            with self.assertRaises(Exception):
                server.resolve_map_file(coll, "dungeon/../etc")
            # ③ 清单不许覆盖
            with self.assertRaises(Exception):
                server.refuse_dungeon_list_file(coll / "maps" / "dungeon" / "index.json", "dungeon/index.json", "覆盖")
            with self.assertRaises(Exception):
                server.refuse_dungeon_list_file(coll / "maps" / "dungeon" / "index.json", "dungeon/index.json", "删除")
            # ④ 真副本地图照常可编辑
            server.refuse_dungeon_list_file(coll / "maps" / "dungeon" / "room1.json", "dungeon/room1", "覆盖")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    @unittest.skipUnless(COLL_DIR.exists(), "本机没有末日车队地图集")
    def test_real_catalog(self):
        doc = terrain_ref.load_terrain_list(COLL_DIR)
        self.assertIsNotNone(doc)
        terrains = terrain_ref.list_terrains(COLL_DIR)
        # 内置五个地形必须都在；camp（营地）等后续新增地形不强制（地图集可继续扩）
        self.assertTrue({"farmland", "forest", "wasteland", "ruins", "grassland"} <= {t["id"] for t in terrains})
        if "camp" in {t["id"] for t in terrains}:
            self.assertIn("营地", {t["name"] for t in terrains})
        for t in terrains:
            self.assertIsInstance(t["ref"].get("palette"), dict, f"{t['id']} 缺 palette")
            self.assertIsInstance(t["ref"].get("rules"), list, f"{t['id']} 缺 rules")
        self.assertEqual("废土公路", terrain_ref.find_terrain(terrains, "wasteland")["name"])
        # 路径穿越的 refFile 一律读不到
        self.assertIsNone(terrain_ref.load_terrain_ref(COLL_DIR, "../../story.json"))
        self.assertIsNone(terrain_ref.load_terrain_ref(COLL_DIR, ""))


class TestGameMeta(unittest.TestCase):
    @unittest.skipUnless(PLUGIN_ROOT.exists(), "本机没有插件目录")
    def test_seed_derivation_vector(self):
        story, session, seg = "末世选择，从解析神明开始成神", "abc会话", 7
        expect = int(hashlib.sha256(f"{story}|{session}|{seg}".encode("utf-8")).hexdigest()[:16], 16)
        self.assertEqual(expect, meta_mod.derive_seed(story, session, seg, PLUGIN_ROOT))

    @unittest.skipUnless(PLUGIN_ROOT.exists(), "本机没有插件目录")
    def test_meta_is_deterministic_and_shaped_like_game(self):
        a = meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "s1", 3)
        b = meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "s1", 3)
        self.assertEqual(a, b, "同故事 + 同会话 + 同段号必须得到同一份 meta")
        self.assertEqual(3, a["seg"])
        for key in ("seed", "templateId", "type", "weather", "time", "risk", "encounter", "narration",
                    "enemies", "chests", "prompt", "refImages", "imageUrl"):
            self.assertIn(key, a)
        # placements 与风险等级的对应关系 = SegmentAssembler._compose
        placements = {e.get("placement") for e in a["enemies"]}
        if a["risk"] == "danger":
            self.assertEqual({"entry"}, placements)
        else:
            self.assertLessEqual(placements, {"loot-ambush"})
        # 游戏内 spec = { ...meta, seed: Number(meta.seed || 0) }：64 位种子经 Number() 变成 double
        self.assertEqual(float(a["seed"]), meta_mod.spec_of(a)["seed"], "主段 variant=0：种子只做 Number() 转换")

    @unittest.skipUnless(PLUGIN_ROOT.exists(), "本机没有插件目录")
    def test_different_segments_differ(self):
        metas = [meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "s", seg)["seed"] for seg in range(1, 12)]
        self.assertEqual(len(set(metas)), len(metas), "不同段号的种子不应相同")

    def test_custom_meta(self):
        m = meta_mod.custom_meta(4, "废土", "沙暴", "夜", "danger", "风声", 3, 9)
        self.assertEqual("entry", m["enemies"][0]["placement"])
        self.assertEqual(3, m["enemies"][0]["count"])
        self.assertEqual(3, len(m["chests"]), "宝箱数按游戏内上限截到 3")
        s = meta_mod.custom_meta(4, "废土", "晴", "晨", "safe", "", 2, 1)
        self.assertEqual("loot-ambush", s["enemies"][0]["placement"])
        self.assertEqual([], meta_mod.custom_meta(1, "x", "y", "z", "safe", "", 0, 0)["enemies"])


@unittest.skipUnless(HAS_ORACLE, "需要 Node + 插件 vue/node_modules/esbuild")
class TestAssemblerBridge(unittest.TestCase):
    """兜底拼装桥：跑的是游戏内 segmentMap.ts 本体"""

    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory(prefix="convoy-terrain-test-")
        cls.cache_dir = Path(cls._tmp.name)
        cls.meta = meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "default", 5)

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def build(self, spec):
        return assembler.build_fallback(PLUGIN_ROOT, self.cache_dir, spec)

    def test_structure(self):
        spec = meta_mod.spec_of(self.meta)
        out = self.build(spec)
        self.assertEqual("convoySeg5", out["levelName"])
        self.assertTrue(110 <= out["width"] <= 150, f"宽度应在 110~150：{out['width']}")
        self.assertEqual(20, out["height"])
        tiled = out["tiled"]
        self.assertEqual((out["width"], 20, 32, 32), (tiled["width"], tiled["height"], tiled["tilewidth"], tiled["tileheight"]))
        self.assertEqual(["Ground", "Props", "Actors"], [l["name"] for l in tiled["layers"]])
        self.assertEqual(out["width"] * 20, len(tiled["layers"][0]["data"]))
        actors = tiled["layers"][2]["objects"]
        self.assertEqual("SPAWN_POINT", actors[0]["name"])
        # ★ 修正2（2026-12-06）：seg ≥ 1 左端新增「返回上一段路」传送门（向后走），
        #   对象序：SPAWN → 左 portal(上一段) → 右 portal(下一段)
        self.assertEqual("convoySeg4", [p for p in actors[1]["properties"] if p["name"] == "portalID"][0]["value"])
        self.assertEqual("convoySeg6", [p for p in actors[2]["properties"] if p["name"] == "portalID"][0]["value"])
        # 中文原样（没有被转义成 \uXXXX，也没有乱码）
        self.assertEqual(f"{spec['type']}·{spec['time']}", tiled["name"])
        self.assertEqual(spec["narration"], tiled["narration"])
        self.assertIn("前往下一段路", actors[2]["properties"][2]["value"])
        self.assertIn("返回上一段路", actors[1]["properties"][2]["value"])

    def test_deterministic_and_cache_isolated(self):
        spec = meta_mod.spec_of(self.meta)
        first = self.build(spec)
        first["tiled"]["layers"][0]["data"][0] = -1
        first["width"] = -1
        again = self.build(spec)
        self.assertNotEqual(-1, again["width"], "缓存命中必须返回深拷贝")
        self.assertIn(again["tiled"]["layers"][0]["data"][0], GIDS)
        # 换 seed：游戏内种子是 double（64 位整数已丢低位），+1 在这个量级上不可表示，
        # 必须加上一个 ≥ ULP（2^63 附近为 2048）的增量才会变成另一个种子
        other = self.build({**spec, "seed": spec["seed"] + 8192})
        self.assertTrue(other["width"] != again["width"]
                        or other["tiled"]["layers"][0]["data"] != again["tiled"]["layers"][0]["data"],
                        "换 seed 应得到不同路段")
        same = self.build({**spec, "seed": spec["seed"] + 1})
        self.assertEqual(again["tiled"], same["tiled"], "+1 落在同一个 double 上，应与游戏内一样得到同一张图")

    def test_bundle_recompiles_when_source_is_newer(self):
        bundle = assembler.ensure_bundle(PLUGIN_ROOT, self.cache_dir)
        self.assertTrue(bundle.exists())
        os.utime(bundle, (1, 1))          # 产物时间拨回 1970 → 必须重编
        fresh = assembler.ensure_bundle(PLUGIN_ROOT, self.cache_dir)
        self.assertEqual(bundle, fresh)
        self.assertGreater(fresh.stat().st_mtime, 1)

    def test_missing_plugin_gives_readable_error(self):
        with self.assertRaises(assembler.AssemblerError) as ctx:
            assembler.build_fallback(self.cache_dir / "no-such-plugin", self.cache_dir, {"seg": 1})
        self.assertIn("编译器源缺失", str(ctx.exception))


@unittest.skipUnless(HAS_ORACLE and COLL_DIR.exists(), "需要 Node + 插件 vue/node_modules/esbuild")
class TestAgentEndToEndWithFakeLlm(unittest.TestCase):
    """
    没有模型额度也能跑的端到端：本地假模型服务 → generate（解析 / 校验）→ merge_layers。
    覆盖 MiniMax 的 /v1/responses 协议与通用 chat/completions 协议。
    """

    @classmethod
    def setUpClass(cls):
        cls.server, cls.port = fake_llm.start_fake_llm()
        terrains = terrain_ref.list_terrains(COLL_DIR)
        if not terrains:
            raise unittest.SkipTest("地图集里没有参考地形")
        cls.ref = terrain_ref.find_terrain(terrains, "wasteland")["ref"]
        cls.meta = agent.agent_meta(
            meta_mod.spec_of(meta_mod.game_meta(PLUGIN_ROOT, COLL_DIR, STORY, "default", 2)), "2")
        cls.fallback = assembler.build_fallback(PLUGIN_ROOT, None, meta_mod.spec_of(meta_mod.game_meta(
            PLUGIN_ROOT, COLL_DIR, STORY, "default", 2)))

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def config(self, manufacturer, **extra):
        return {
            "id": 999, "type": "text", "manufacturer": manufacturer, "model": "FAKE",
            "apiKey": "test-key", "baseUrl": f"http://127.0.0.1:{self.port}/v1", **extra,
        }

    def test_minimax_responses_protocol(self):
        before = len(self.server.requests)
        out = agent.generate(plugin_root=PLUGIN_ROOT, config=self.config("minimax"),
                             terrain_ref=self.ref, meta=self.meta, width=self.fallback["width"])
        self.assertEqual(1, len(self.server.requests) - before)
        req = self.server.requests[-1]
        self.assertEqual("/v1/responses", req["path"])
        body = req["body"]
        self.assertEqual(agent.system_prompt(PLUGIN_ROOT), body["instructions"])
        self.assertEqual({"effort": "low"}, body["reasoning"], "未配推理强度时按游戏宿主兜底 low")
        self.assertEqual((0.3, 0.5), (body["temperature"], body["top_p"]))
        self.assertTrue(body["input"].startswith("【参考地形 terrainRef】"))
        self.assertNotIn("\\u", body["input"], "中文应原样发送")

        width, height = self.fallback["width"], self.fallback["height"]
        # ★ M2 设计单流：层名是编译产物 Ground/Props，附带掩码与锚点
        self.assertEqual(["Ground", "Props"], [layer["name"] for layer in out["layers"]])
        self.assertEqual([0] * (4 * width), out["layers"][0]["data"][:4 * width], "天空带整行留空")
        self.assertEqual(width * height, len(out["layers"][1]["data"]))
        self.assertEqual("fake llm 设计单", out["note"])
        self.assertIsInstance(out["blueprint"], dict)
        self.assertIn("road", out["blueprint"])
        self.assertEqual(width * height, len(out["blockedCells"]))
        self.assertIsInstance(out["anchors"], list)

        # ★ 2026-12-08 材质口径：默认 A（像素砖）不带专属图集；B 需显式 material="B"
        self.assertIsNone(out.get("tileset"), "默认材质 A：不带专属图集（与样例插画可辨）")
        merged, replaced = agent.merge_layers(
            self.fallback["tiled"], out["layers"], width, height,
            allowed=agent.allowed_gids(self.ref))   # A 包 gid 走白名单（与 routes 同口径）
        self.assertEqual(["Ground", "Props"], replaced)
        self.assertEqual(out["layers"][0]["data"], merged["layers"][0]["data"])
        self.assertNotEqual(self.fallback["tiled"]["layers"][0]["data"], merged["layers"][0]["data"])
        self.assertEqual(self.fallback["tiled"]["layers"][2], merged["layers"][2], "对象层原样保留")
        self.assertTrue(merged.get("ignoreTileFlags"), "合并产物必须带掩码开关")
        self.assertEqual(width * height, len(merged["blockedCells"]))

        outB = agent.generate(plugin_root=PLUGIN_ROOT, config=self.config("minimax"),
                              terrain_ref=self.ref, meta=self.meta, width=self.fallback["width"],
                              material="B")
        self.assertTrue(outB.get("tileset"), "B 包结果必须自带专属图集")
        mergedB, replacedB = agent.merge_layers(
            self.fallback["tiled"], outB["layers"], width, height, allowed="ALL")
        mergedB["tilesets"] = [outB["tileset"]]
        self.assertEqual(["Ground", "Props"], replacedB)
        self.assertTrue(mergedB["tilesets"][0]["image"].endswith(f"terrain-materials/{self.ref['id']}.png"),
                        "B 包结果必须自带专属图集")
        self.assertEqual(agent.system_prompt(PLUGIN_ROOT), body["instructions"])

    def test_openai_chat_protocol_strips_fence(self):
        out = agent.generate(plugin_root=PLUGIN_ROOT, config=self.config("openai"),
                             terrain_ref=self.ref, meta=self.meta, width=self.fallback["width"])
        req = self.server.requests[-1]
        self.assertEqual("/v1/chat/completions", req["path"])
        messages = req["body"]["messages"]
        self.assertEqual("system", messages[0]["role"])
        self.assertEqual(agent.system_prompt(PLUGIN_ROOT), messages[0]["content"])
        self.assertEqual("user", messages[1]["role"])
        self.assertTrue(out["raw"].startswith("{"), "markdown 围栏应被剥掉")
        self.assertEqual("fake llm 设计单", out["note"])
        self.assertEqual(self.fallback["width"], fake_llm.width_of(messages[1]["content"]))
        self.assertIn("【可用地标】", messages[1]["content"], "M2 提示词必须注入地标词汇")

    def test_minimax_alternate_output_shape(self):
        # 假服务轮流返回两种形态：顶层 output_text / output[].content[].text（混着 reasoning 段）
        for _ in range(2):
            out = agent.generate(plugin_root=PLUGIN_ROOT, config=self.config("minimax", reasoningEffort="high"),
                                 terrain_ref=self.ref, meta=self.meta, width=self.fallback["width"])
            self.assertEqual(2, len(out["layers"]))
        self.assertEqual({"effort": "high"}, self.server.requests[-1]["body"]["reasoning"])

    def test_prose_before_fence_fails_like_the_game(self):
        # 游戏内只剥「开头围栏 + 结尾围栏」：围栏前有废话就解析不了 —— 这里必须与它一致，不能更宽容
        meta = {**self.meta, "narration": "先讲废话再输出"}
        with self.assertRaises(agent.AgentError) as ctx:
            agent.generate(plugin_root=PLUGIN_ROOT, config=self.config("openai"),
                           terrain_ref=self.ref, meta=meta, width=self.fallback["width"])
        self.assertIn("返回不是合法 JSON", str(ctx.exception))
        self.assertIn("原文开头：好的，以下是地形：", str(ctx.exception), "错误里要带上原文开头方便排查")

    def test_http_error_is_readable(self):
        config = self.config("openai", baseUrl=f"http://127.0.0.1:{self.port}/wrong")
        with self.assertRaises(agent.AgentError) as ctx:
            agent.generate(plugin_root=PLUGIN_ROOT, config=config, terrain_ref=self.ref,
                           meta=self.meta, width=self.fallback["width"])
        self.assertIn("HTTP 404", str(ctx.exception))


class TestExtractModelJson(unittest.TestCase):
    """extract_model_json：围栏 / 开头 think 块的剥离（与 entry.ts 清洗同口径）。
    背景：MiniMax-M3 走 openai 兼容 chat 端点时会把推理内联成 <think>…
</think>

（实测落盘
    req_1796487419118），不剥就 JSON 解析失败。"""

    def test_plain_and_fenced(self):
        self.assertEqual('{"a":1}', agent.extract_model_json('{"a":1}'))
        self.assertEqual('{"a":1}', agent.extract_model_json('\n```json\n{"a":1}\n```\n'))

    def test_think_prefix_stripped(self):
        think = "<think>We need produce exact JSON only.</think>"
        self.assertEqual('{"a":1}', agent.extract_model_json(think + '\n{"a":1}'))
        self.assertEqual('{"a":1}', agent.extract_model_json(think + '\n```json\n{"a":1}\n```'))
        self.assertEqual('{"a":1}', agent.extract_model_json(think + think + '\n{"a":1}'))

    def test_prose_still_fails_like_the_game(self):
        # think 块之后的废话不剥（游戏内同样不剥）→ 下游 JSON.parse 失败
        out = agent.extract_model_json("<think>x</think>好的：\n{\"a\":1}")
        with self.assertRaises(ValueError):
            json.loads(out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
