# -*- coding: utf-8 -*-
"""M4 遭遇战结算单测：python test-host/test_convoy_combat.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from convoy_combat import (
    start_battle, settle_round, settle_rewards, _pick_drop, DEFAULT_DROP_TABLE,
)

SEG_META = {
    "seg": 3, "seed": 42,
    "enemies": [{
        "archetypeId": "enemy_raider", "name": "路霸", "lv": 2,
        "hp": 30, "atk": 6, "def": 2, "speed": 1.2,
        "bounty": {"exp": 16, "money": 14}, "count": 2, "placement": "entry",
    }],
}
PARTY = [{"id": "p1", "name": "队长", "hp": 120, "maxHp": 120, "atk": 14, "def": 5}]


class TestCombat(unittest.TestCase):
    def test_start_expands_count(self):
        b = start_battle(SEG_META, PARTY)
        self.assertEqual(len(b["enemies"]), 2)
        self.assertEqual(b["party"][0]["hp"], 120)

    def test_settle_round_advances(self):
        b = start_battle(SEG_META, PARTY)
        r1 = settle_round(b)
        self.assertEqual(b["round"], 1)
        self.assertIn(r1["outcome"], ("ongoing", "victory", "defeat"))

    def test_auto_victory_and_rewards(self):
        b = start_battle(SEG_META, PARTY)
        while True:
            r = settle_round(b)
            if r["outcome"] != "ongoing":
                break
        rw = settle_rewards(b)
        self.assertTrue(rw["victory"])
        self.assertEqual(rw["money"], 28)   # bounty 14 × 2
        self.assertEqual(rw["exp"], 32)     # bounty 16 × 2
        self.assertLessEqual(len(rw["items"]), 2)  # 概率掉落 ≤ 击杀数

    def test_defeat_no_rewards(self):
        b = start_battle({"seg": 1, "seed": 1, "enemies": [{
            "name": "变异体", "lv": 9, "hp": 9999, "atk": 50, "def": 20,
            "speed": 9.0, "bounty": {"exp": 100, "money": 100}, "count": 1,
        }]}, [{"id": "p1", "name": "队长", "hp": 10, "maxHp": 10, "atk": 1, "def": 0}])
        for _ in range(50):
            r = settle_round(b)
            if r["outcome"] != "ongoing":
                break
        self.assertEqual(r["outcome"], "defeat")
        rw = settle_rewards(b)
        self.assertFalse(rw["victory"])
        self.assertEqual(rw["money"], 0)

    def test_drop_table_priority(self):
        custom = [{"name": "专属零件", "w": 1}]
        for _ in range(20):
            self.assertEqual(_pick_drop(__import__("random").Random(1), custom), "专属零件")

    def test_default_table_fallback(self):
        name = _pick_drop(__import__("random").Random(3), None)
        self.assertIn(name, [x["name"] for x in DEFAULT_DROP_TABLE])


if __name__ == "__main__":
    unittest.main(verbosity=2)
