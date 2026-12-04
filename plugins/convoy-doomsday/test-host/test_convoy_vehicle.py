# -*- coding: utf-8 -*-
"""M4 载具状态机单测：python test-host/test_convoy_vehicle.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from convoy_vehicle import (
    make_vehicle, fleet_status, consume_fuel, take_damage, repair, refuel, state_of,
)


class TestVehicle(unittest.TestCase):
    def test_weather_fuel_mult(self):
        a = make_vehicle("a", "A", fuel=100)
        b = make_vehicle("b", "B", fuel=100)
        consume_fuel(a, "晴")
        consume_fuel(b, "雨夜")
        self.assertLess(b["fuel"], a["fuel"])  # 雨夜油耗更高，剩余更少

    def test_broken_when_fuel_empty(self):
        v = make_vehicle("v", "车", fuel=4)
        consume_fuel(v, "晴", amount=10)
        self.assertEqual(state_of(v), "broken")

    def test_damage_state(self):
        v = make_vehicle("v", "车", durability=50)
        take_damage(v, 25)
        self.assertEqual(state_of(v), "damaged")
        take_damage(v, 30)
        self.assertEqual(state_of(v), "broken")

    def test_repair_needs_parts(self):
        v = make_vehicle("v", "车", durability=10)
        r = repair(v, 20, parts=0)
        self.assertFalse(r["ok"])
        r = repair(v, 20, parts=1)
        self.assertTrue(r["ok"])
        self.assertEqual(v["durability"], 30)

    def test_refuel_needs_can(self):
        v = make_vehicle("v", "车", fuel=10)
        r = refuel(v, 30, cans=0)
        self.assertFalse(r["ok"])
        r = refuel(v, 30, cans=1)
        self.assertTrue(r["ok"])
        self.assertEqual(v["fuel"], 40)

    def test_fleet_status(self):
        fleet = [make_vehicle("1", "一"), make_vehicle("2", "二", durability=10)]
        take_damage(fleet[1], 5)
        st = fleet_status(fleet)
        self.assertIn("1", st["running"])
        self.assertIn("2", st["damaged"])
        self.assertFalse(st["anyBroken"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
