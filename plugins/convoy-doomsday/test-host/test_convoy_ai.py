# -*- coding: utf-8 -*-
"""M6 mcpTools 宿主 AI 闭环单测：python test-host/test_convoy_ai.py"""
import asyncio
import os
import sys
import unittest

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PLUGIN_ROOT)

import entry


def run(coro):
    return asyncio.run(coro)


class TestAI(unittest.TestCase):
    def setUp(self):
        self.state, self.ctx = {}, {"session_id": "ai"}

    def _ready(self, seg=1):
        run(entry.handle_action("convoy_init", {}, self.state, self.ctx))
        run(entry.handle_action("convoy_assemble_segment", {"seg": seg}, self.state, self.ctx))
        run(entry.handle_action("convoy_drive", {"target": seg}, self.state, self.ctx))

    def test_query_state_shape(self):
        self._ready()
        r = run(entry.handle_action("ai_query_state", {}, self.state, self.ctx))
        self.assertEqual(r["code"], 0)
        self.assertTrue(r["data"]["text"].startswith("seg="))

    def test_spawn_and_kill(self):
        self._ready()
        r = run(entry.handle_action("ai_spawn", {"count": 2}, self.state, self.ctx))
        self.assertEqual(r["code"], 0)
        self.assertTrue(r["data"]["text"].startswith("已刷出"))
        q = run(entry.handle_action("ai_query_state", {}, self.state, self.ctx))
        self.assertEqual(len(q["data"]["enemies"]), 2)
        k = run(entry.handle_action("ai_kill", {"targetId": "e1"}, self.state, self.ctx))
        self.assertTrue(k["data"]["text"].startswith("普攻 → "))

    def test_kill_invalid_target(self):
        self._ready()
        run(entry.handle_action("ai_spawn", {"count": 1}, self.state, self.ctx))
        r = run(entry.handle_action("ai_kill", {"targetId": "nope"}, self.state, self.ctx))
        self.assertEqual(r["code"], 400)

    def test_clear_vfx_success_pattern(self):
        r = run(entry.handle_action("ai_clear_vfx", {}, self.state, self.ctx))
        self.assertTrue(r["data"]["text"].startswith("已清除"))

    def test_interact_ops(self):
        self._ready()
        for op in ("npc_meet", "fork", "shop_open", "fleet"):
            r = run(entry.handle_action("convoy_interact", {"op": op}, self.state, self.ctx))
            self.assertEqual(r["code"], 0, msg=op)
        r = run(entry.handle_action("convoy_interact", {"op": "bad"}, self.state, self.ctx))
        self.assertEqual(r["code"], 400)

    def test_scavenge_records_trace(self):
        self._ready()
        r = run(entry.handle_action("convoy_scavenge", {}, self.state, self.ctx))
        self.assertEqual(r["code"], 0)
        self.assertTrue(r["data"]["message"].startswith("搜刮完成"))
        visited = self.state["convoy"]["visited"]
        # 搜刮痕迹：scavenged 标记 + 战利品入账（type 字段会被段 meta 覆盖，见 record_trace 合并语义）
        self.assertTrue(visited["1"].get("scavenged"))
        self.assertGreater(visited["1"].get("money", 0), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
