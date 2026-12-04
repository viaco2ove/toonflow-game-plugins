# -*- coding: utf-8 -*-
"""M2 路段拼装单测：python test-host/test_convoy_segment.py"""
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from convoy_segment import SegmentAssembler, BUILTIN_TEMPLATES


class TestAssembler(unittest.TestCase):
    def setUp(self):
        self.asm = SegmentAssembler()

    def test_deterministic_same_seed(self):
        a = self.asm.assemble(5, 12345)
        b = self.asm.assemble(5, 12345)
        self.assertEqual(a, b)

    def test_meta_keys_present(self):
        m = self.asm.assemble(3, 777)
        for k in ("seg", "seed", "templateId", "type", "weather", "time",
                  "risk", "encounter", "narration", "enemies", "chests", "prompt",
                  "refImages", "imageUrl"):
            self.assertIn(k, m)
        self.assertIsNone(m["imageUrl"])
        self.assertIn(m["encounter"], ("normal", "shop", "npc", "fork"))

    def test_ref_images_from_neighbor(self):
        m = self.asm.assemble(1, 1, neighbor={"imageUrl": "http://x/n.png"})
        self.assertEqual(m["refImages"], ["http://x/n.png"])
        m2 = self.asm.assemble(1, 1, neighbor=None)
        self.assertEqual(m2["refImages"], [])

    def test_safe_segment_compose(self):
        rng = random.Random(1)
        tpl = BUILTIN_TEMPLATES[2]  # 加油站，低危险偏置
        enemies, chests = self.asm._compose(rng, tpl, "safe")
        self.assertLessEqual(len(enemies), 1)
        if enemies:
            self.assertEqual(enemies[0]["placement"], "loot-ambush")
        self.assertGreaterEqual(len(chests), 1)

    def test_danger_segment_compose(self):
        rng = random.Random(2)
        tpl = BUILTIN_TEMPLATES[3]  # 桥梁塌方
        enemies, chests = self.asm._compose(rng, tpl, "danger")
        self.assertGreaterEqual(len(enemies), 1)
        self.assertEqual(enemies[0]["placement"], "entry")
        self.assertGreaterEqual(enemies[0]["count"], 2)

    def test_tbg_override_and_add(self):
        asm = SegmentAssembler(templates=[
            {"id": "ruins_city", "type": "核污染废墟"},
            {"id": "bunker", "type": "地下掩体", "weather": ["夜"], "time": ["夜"],
             "narration": "地下掩体", "danger_bias": 0.8, "loot_tier": 2},
        ])
        self.assertEqual(asm.templates["ruins_city"]["type"], "核污染废墟")
        self.assertIn("bunker", asm.templates)
        # 未被覆盖的内置模板仍在
        self.assertIn("farmland", asm.templates)

    def test_prompt_assembled(self):
        m = self.asm.assemble(4, 42)
        self.assertIn(m["type"], m["prompt"])
        self.assertIn(m["weather"], m["prompt"])
        self.assertIn("末世废土", m["prompt"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
