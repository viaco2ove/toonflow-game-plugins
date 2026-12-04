# -*- coding: utf-8 -*-
"""M1 窗口引擎单测：python test-host/test_convoy_window.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from convoy_window import ConvoyWindow, derive_seed, DEFAULT_MAX_WINDOW


class TestSeed(unittest.TestCase):
    def test_seed_stable(self):
        a = derive_seed("base", "s1", 5)
        b = derive_seed("base", "s1", 5)
        self.assertEqual(a, b)

    def test_seed_differs_by_seg_and_session(self):
        self.assertNotEqual(derive_seed("b", "s1", 1), derive_seed("b", "s1", 2))
        self.assertNotEqual(derive_seed("b", "s1", 1), derive_seed("b", "s2", 1))


class TestWindow(unittest.TestCase):
    def setUp(self):
        self.state = {}
        self.w = ConvoyWindow(self.state, session_id="s1", seed_base="base",
                              max_window=DEFAULT_MAX_WINDOW)

    def _fill(self, segs):
        for n in segs:
            self.w.register_segment(n, {"imageUrl": f"http://x/{n}.png", "type": "ruins"})

    def test_init_neighbors_needed(self):
        needed = self.w.ensure_ready()
        self.assertEqual(sorted(needed), [-1, 1])

    def test_register_keeps_traces_in_visited(self):
        self.w.register_segment(0, {"imageUrl": "http://x/0.png", "type": "camp"})
        v = self.state["visited"]["0"]
        self.assertEqual(v["type"], "camp")
        self.assertNotIn("imageUrl", v)

    def test_forward_evicts_farthest_west(self):
        # 预填 1..10，current=5
        self._fill(range(1, 11))
        self.state["current"] = 5
        # 开到 10：东邻 11 不在窗内，标记待生成；窗口仍 10 张不淘汰
        r = self.w.move(10)
        self.assertEqual(r["generate"], [11])
        self.assertEqual(r["evicted"], [])
        # 11 段图入窗 → 11 张，淘汰最西端 1
        self.w.register_segment(11, {"imageUrl": "http://x/11.png", "type": "road"})
        self.assertNotIn("1", self.state["window"])
        self.assertIn("1", self.state["visited"])
        self.assertEqual(self.state["visited"]["1"]["type"], "ruins")

    def test_backward_no_regen_when_in_window(self):
        self._fill(range(1, 11))
        self.state["current"] = 6
        self.w.move(5)
        # 4 已在窗口，不应出现在待生成列表
        self.assertNotIn(4, self.w.ensure_ready())

    def test_eviction_respects_max_window(self):
        self._fill(range(0, 10))
        self.w.register_segment(10, {"imageUrl": "http://x/10.png"})
        self.assertLessEqual(len(self.state["window"]), DEFAULT_MAX_WINDOW)

    def test_serialize_roundtrip(self):
        self.w.register_segment(0, {"imageUrl": "u", "type": "camp"})
        self.w.mark_pending(1)
        snap = self.w.serialize()
        w2 = ConvoyWindow.from_state(snap, session_id="s1")
        self.assertEqual(w2.current, 0)
        self.assertIn("0", w2.state["window"])
        # inflight 不落库：恢复后 pending 为空
        self.assertEqual(w2._pending, set())

    def test_trace_persists_after_evict(self):
        self._fill(range(1, 11))
        self.w.record_trace(1, {"looted": True, "loot": ["罐头"]})
        self.state["current"] = 5
        self.w.move(11)
        self.w.register_segment(11, {"imageUrl": "http://x/11.png"})  # 触发淘汰
        self.assertTrue(self.state["visited"]["1"]["looted"])
        self.assertEqual(self.state["visited"]["1"]["loot"], ["罐头"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
