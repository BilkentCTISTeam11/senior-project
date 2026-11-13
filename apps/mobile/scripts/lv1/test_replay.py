"""Tests for replay.py on a synthetic raw scan: 4 x 3 m room (processed frame x 0..4, z 0..3), base floor at 0, a 30 cm
raised region for x >= 1.20 m (its edge is 1.20 m from the wall at x = 0), Gaussian noise, and a live->processed fit with
a nonzero yaw. Run: python3 -I -m unittest discover -s apps/mobile/scripts/lv1 -p 'test_*.py'"""
import importlib.util
import json
import math
import os
import random
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC = importlib.util.spec_from_file_location("lv1_replay", os.path.join(HERE, "replay.py"))
replay = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(replay)

YAW_DEG, TX_CM, TZ_CM = 17.0, 70.0, -40.0
NOISE_MM = 15.0          # Gaussian sigma of the cell medians
STEP_MM, EDGE_M = 300, 1.20
CELL = 0.05


def wall(a, b, height=2.5):
    dx, dz = b[0] - a[0], b[1] - a[1]
    length = math.hypot(dx, dz)
    dx, dz = dx / length, dz / length
    m = [dx, 0, dz, 0, 0, 1, 0, 0, -dz, 0, dx, 0, (a[0] + b[0]) / 2, height / 2, (a[1] + b[1]) / 2, 1]
    return {"identifier": "w", "transform": m, "dimensions": [length, height, 0.1]}


def make_scan(seed=7):
    rng = random.Random(seed)
    xf = replay.Xform(math.radians(YAW_DEG), TX_CM / 100, TZ_CM / 100)   # session -> processed
    corners = [(0, 0), (4, 0), (4, 3), (0, 3)]
    # Session cells whose centre falls inside the room in the processed frame.
    inv = [xf.inverse(x, z) for x, z in corners]
    i0, i1 = [math.floor(min(p[k] for p in inv) / CELL) for k in (0, 1)], [math.ceil(max(p[k] for p in inv) / CELL) for k in (0, 1)]
    keys = []
    for i in range(i0[0], i1[0] + 1):
        for j in range(i0[1], i1[1] + 1):
            x, z = xf.apply((i + 0.5) * CELL, (j + 0.5) * CELL)
            if 0 < x < 4 and 0 < z < 3:
                keys.append((i, j, x))
    ox, oz = min(k[0] for k in keys), min(k[1] for k in keys)
    cols = {n: [] for n in ("ix", "iz") + replay.FIELDS}
    for i, j, x in keys:
        h = (STEP_MM if x >= EDGE_M else 0) + rng.gauss(0, NOISE_MM)
        row = {"ix": i - ox, "iz": j - oz, "upCount": 12, "upMedianMm": round(h), "upMadMm": 10, "downCount": 0,
               "downMedianMm": -32768, "downMadMm": -32768, "downTiltDeciDeg": -32768,
               "rangeCm": rng.randint(80, 480), "incidenceDeg": rng.randint(5, 85), "firstTick": 1, "lastTick": 9}
        for n, v in row.items():
            cols[n].append(v)
    fit = {"available": True, "yawDeg": 0.5, "originTranslationCm": [1.0, -2.0], "iterations": 3, "converged": True,
           "fitDegenerate": False, "normalSpanDeg": 90,
           "before": {"matched": 100, "matchedFraction": 0.5, "rmsCm": 3.0, "byTime": [{"matched": 25, "rmsCm": 3.0, "medianAbsCm": 2.0}],
                      "walls": [{"id": 0, "matched": 25, "matchedFraction": 0.6, "peakCm": 4.0, "madCm": 1.0, "byTime": [{"peakCm": 4.0}]}]},
           "after": {"matched": 110, "matchedFraction": 0.55, "rmsCm": 2.0, "byTime": [{"matched": 27, "rmsCm": 2.0, "medianAbsCm": 1.5}],
                     "walls": [{"id": 0, "matched": 27, "matchedFraction": 0.62, "peakCm": 1.0, "madCm": 0.8, "byTime": [{"peakCm": 1.0}]}]}}
    info = {"available": True, "matchedWalls": 4, "byIdentifier": 4, "yawDeg": YAW_DEG, "translationCm": [TX_CM, 1.0, TZ_CM], "rmsCm": 0.5}
    grid = {"origin": [ox, oz], "cols": 1, "rows": 1, "cells": len(keys), "nonFinite": 0, **cols}
    level = {"version": 1, "cell": CELL, "grid": grid, "registration": {"live": fit, "processed": dict(fit, liveToProcessed=info)},
             "placement": {"floorYProcessed": 0.0, "cell": CELL, "liveToProcessed": info}}
    walls = [wall(corners[i], corners[(i + 1) % 4]) for i in range(4)]
    return {"version": 2, "walls": walls, "probe": {"level": level}}


class ReplayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = os.path.join(cls.tmp.name, "raw.json")
        cls.raw = make_scan()
        with open(cls.path, "w", encoding="utf-8") as f:
            json.dump(cls.raw, f)
        level = cls.raw["probe"]["level"]
        cls.cells, cls.cell = replay.load_cells(level)
        cls.xf = replay.fit_from(level["placement"]["liveToProcessed"])
        cls.levels = replay.find_levels(cls.cells)
        cls.walls = replay.scan_walls(cls.raw)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_two_levels_and_step(self):
        self.assertEqual(len(self.levels), 2)
        self.assertAlmostEqual((self.levels[1][0] - self.levels[0][0]) / 10, STEP_MM / 10, delta=1)

    def test_edge_distance_to_wall(self):
        raised = replay.components(self.levels[1][1])
        self.assertEqual(len(raised), 1)
        edge = replay.boundary(raised[0])
        wall0 = self.walls[3]   # x = 0
        d = min(replay.seg_dist(self.xf.apply((i + 0.5) * self.cell, (j + 0.5) * self.cell), wall0[1], wall0[2]) for i, j in edge)
        self.assertAlmostEqual(d * 100, EDGE_M * 100, delta=5)
        base = replay.components(self.levels[0][1])
        self.assertEqual(len(base), 1)
        near = min(replay.seg_dist(self.xf.apply((i + 0.5) * self.cell, (j + 0.5) * self.cell), self.walls[3][1], self.walls[3][2])
                   for i, j in replay.boundary(base[0]))
        self.assertLess(near * 100, 5)   # the base side touches that wall

    def test_noise(self):
        n = replay.floor_noise(self.cells, self.levels)
        expected = 0.6745 * NOISE_MM   # unscaled MAD of a Gaussian
        self.assertAlmostEqual(n["clean"]["mad_mm"], expected, delta=1.5)
        self.assertAlmostEqual(n["all_base"]["mad_mm"], expected, delta=1.5)
        for group in ("range_m", "incidence_deg"):
            self.assertEqual(len(n[group]), 3)
            for s in n[group].values():
                self.assertGreater(s["n"], 50)
                self.assertAlmostEqual(s["mad_mm"], expected, delta=3)

    def test_profile_crossing(self):
        rows = replay.profile(self.cells, self.cell, self.xf.inverse, (0.3, 1.5), (3.0, 1.5))
        half = (self.levels[0][0] + self.levels[1][0]) / 2
        c = replay.crossing(rows, half)
        self.assertIsNotNone(c)
        self.assertAlmostEqual((c - 0.0) , EDGE_M - 0.3, delta=0.05)

    def test_command_line(self):
        out = subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), self.path, "--profile", "0.3,1.5,3.0,1.5"],
                             capture_output=True, text=True, check=True).stdout
        for needle in ("== 1. registration", "== 2. floor levels", "== 3. floor noise", "== 4. profile", "crossing at"):
            self.assertIn(needle, out)
        crossing = float(out.split("crossing at ")[1].split(" cm")[0])
        self.assertAlmostEqual(crossing, (EDGE_M - 0.3) * 100, delta=5)
        self.assertIn("component 0", out)


if __name__ == "__main__":
    unittest.main()
