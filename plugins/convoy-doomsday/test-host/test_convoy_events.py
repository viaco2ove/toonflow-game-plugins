# -*- coding: utf-8 -*-
"""M4 商店/NPC/分叉单测：python test-host/test_convoy_events.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from convoy_events import (
    open_shop, buy_item, fork_options, meet_npc, resolve_interact,
)


class TestShop(unittest.TestCase):
    def test_deterministic_shop(self):
        self.assertEqual(open_shop(42, 1), open_shop(42, 1))

    def test_shop_item_count(self):
        items = open_shop(7, 1)
        self.assertGreaterEqual(len(items), 3)
        self.assertLessEqual(len(items), 4)

    def test_buy_deducts_money(self):
        shop = open_shop(42, 1)
        item = shop[0]
        r = buy_item(shop, 100, item["id"])
        self.assertTrue(r["ok"])
        self.assertEqual(r["money"], 100 - item["price"])

    def test_buy_insufficient_money(self):
        shop = open_shop(42, 1)
        item = shop[0]
        r = buy_item(shop, 1, item["id"])
        self.assertFalse(r["ok"])

    def test_buy_unknown_item(self):
        r = buy_item(open_shop(1, 1), 100, "no_such")
        self.assertFalse(r["ok"])


class TestFork(unittest.TestCase):
    def test_two_options(self):
        opts = fork_options(3)
        self.assertEqual(len(opts), 2)
        self.assertTrue(all("branch" in o and "label" in o for o in opts))

    def test_seed_shuffles_order(self):
        self.assertNotEqual([o["branch"] for o in fork_options(1)],
                            [o["branch"] for o in fork_options(99)])


class TestNpc(unittest.TestCase):
    def test_meet_has_archetype_and_attitude(self):
        npc = meet_npc(5)
        self.assertIn("archetypeId", npc)
        self.assertIn(npc["attitude"], ("trade", "rescue", "neutral", "hostile"))

    def test_trade_interact(self):
        npc = {"attitude": "trade"}
        self.assertEqual(resolve_interact(npc, "trade")["outcome"], "trade")

    def test_rescue_recruits_on_agree(self):
        npc = {"attitude": "rescue"}
        r = resolve_interact(npc, "rescue")
        self.assertTrue(r["joined"])
        self.assertFalse(resolve_interact(npc, "refuse")["joined"])

    def test_hostile_fight_or_extort(self):
        npc = {"attitude": "hostile"}
        self.assertEqual(resolve_interact(npc, "fight")["outcome"], "fight")
        self.assertEqual(resolve_interact(npc, "refuse")["outcome"], "extorted")


if __name__ == "__main__":
    unittest.main(verbosity=2)
