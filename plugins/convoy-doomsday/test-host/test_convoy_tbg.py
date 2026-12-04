# -*- coding: utf-8 -*-
"""M5 tbg 设定包单测：python test-host/test_convoy_tbg.py"""
import os
import sys
import json
import unittest

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PLUGIN_ROOT)

from convoy_segment import SegmentAssembler
import entry

PACK_PATH = os.path.join(
    PLUGIN_ROOT, "..", "..", "workshops", "convoy-doomsday", "map_design",
    "末世选择，从解析神明开始成神", "convoy", "pack.json",
)


class TestTbgPack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(PACK_PATH, encoding="utf-8") as f:
            cls.pack = json.load(f)

    def test_pack_structure(self):
        self.assertEqual(self.pack["version"], 1)
        self.assertGreaterEqual(len(self.pack["maps"]["templates"]), 5)
        self.assertGreaterEqual(len(self.pack["entities"]["enemy_archetypes"]), 2)
        self.assertGreaterEqual(len(self.pack["vehicles"]), 3)
        self.assertTrue(self.pack["style"]["prefix"])

    def test_pack_templates_override_builtin(self):
        asm = SegmentAssembler(templates=self.pack["maps"]["templates"],
                               archetypes=self.pack["entities"]["enemy_archetypes"])
        # 专属模板按 id 覆盖（同 id 的 danger_bias 等取包内值）
        self.assertEqual(asm.templates["ruins_city"]["narration"],
                         self.pack["maps"]["templates"][0]["narration"])
        # 专属敌人图鉴生效
        self.assertEqual(len(asm.archetypes), 3)
        m = asm.assemble(1, 99)
        self.assertEqual(m["seg"], 1)
        self.assertIn("prefabs", asm.templates[list(asm.templates.keys())[0]])

    def test_convoy_init_with_pack_vehicles(self):
        state, ctx = {}, {"session_id": "tbg"}
        r = entry.__dict__  # noqa: F841
        import asyncio
        res = asyncio.run(entry.handle_convoy_init(
            "convoy_init",
            {"vehicles": self.pack["vehicles"],
             "templates": self.pack["maps"]["templates"],
             "archetypes": self.pack["entities"]["enemy_archetypes"],
             "stylePrefix": self.pack["style"]["prefix"]},
            state, ctx))
        self.assertEqual(res["code"], 0)
        self.assertEqual(len(state["fleet"]), len(self.pack["vehicles"]))
        self.assertEqual(state["fleet"][2]["cargoCap"], self.pack["vehicles"][2]["cargoCap"])
        self.assertEqual(state["fleet"][3]["fuel"], self.pack["vehicles"][3]["fuel"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
