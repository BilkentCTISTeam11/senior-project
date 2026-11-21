"""Tests for replay.py on synthetic raw scans (no real data).

1. ReplayTest: 4 x 3 m room (processed frame x 0..4, z 0..3), base floor at 0, a 30 cm raised region for x >= 1.20 m (its edge is
   1.20 m from the wall at x = 0), Gaussian noise, and a live->processed fit with a nonzero yaw.
2. StairProbeTest (LV-6p): stairs built from a height function over a hall (a straight flight, a U with a mid landing, a flight over a
   visible floor whose cells are mixed, a walk-up with a vertical drift between two passes, an old-format scan without the new grid
   sections), the loaders, the engine port on hand-made patches, the tape diff and the patches-out round trip.
Run: python3 -I -m unittest discover -s apps/mobile/scripts/lv1 -p 'test_*.py'   (or python3 -I apps/mobile/scripts/lv1/test_replay.py)"""
import importlib.util
from fractions import Fraction
import json
import math
import os
import pathlib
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


# ---- LV-6p: synthetic stair scans -----------------------------------------------------------------------------------------

FLOOR_Y = 0.10            # placement.floorYProcessed: box Y values are absolute, grid heights are relative to it
RISER, GOING = 0.18, 0.25
RES_N, RES_SIGMA = 24, 4.0   # reservoir size and the noise of one height, mm
UP_COUNT = 12


def round_away(v):
    """Swift's `.rounded()`: halves away from zero (Python's round goes to even)."""
    return int(math.copysign(math.floor(abs(v) + 0.5), v))


def level_mode_split(heights):
    """Python mirror of the Swift `levelModeSplit` (LevelGridMath.swift, LV-1c 2.1), on Int16 mm heights: 8 to 24 heights with MAD > 8 mm;
    the Otsu split (maximum between-class variance, exact rational score, the first maximum wins ties); a mixed cell only when both sides
    hold >= 4 heights, their medians differ by >= 20 mm AND that gap is >= 6 x max(madLow, madHigh, 3 mm). Returns ((mm, mad, n) low,
    (mm, mad, n) high) with mm and mad rounded half away from zero, or None."""
    h = sorted(round_away(v) for v in heights)
    if not 8 <= len(h) <= 24 or replay.mad(h) <= 8:
        return None
    total, acc, best, cut = sum(h), 0, None, None
    for k in range(1, len(h)):
        acc += h[k - 1]
        na, nb = k, len(h) - k
        score = Fraction((nb * acc - na * (total - acc)) ** 2, na * nb)
        if best is None or score > best:
            best, cut = score, k
    a, b = h[:cut], h[cut:]
    ma, mb, da, db = replay.median(a), replay.median(b), replay.mad(a), replay.mad(b)
    if min(len(a), len(b)) < 4 or mb - ma < 20 or mb - ma < 6 * max(da, db, 3):
        return None
    return ((round_away(ma), round_away(da), len(a)), (round_away(mb), round_away(db), len(b)))


def mixed_rows(raw):
    return len(raw["probe"]["level"]["grid"].get("mixedUp", {"row": []})["row"])


def to_old_format(raw):
    old = json.loads(json.dumps(raw))
    for k in ("mixedUp", "mixedDown", "slope"):
        old["probe"]["level"]["grid"].pop(k, None)
    return old


def make_box(x0, z0, x1, z1, top, yaw_deg=0.0, category="stairs"):
    """A RoomPlan object in the serializer's shape: 16 floats column-major, dimensions as {x, y, z}; bottom on the floor."""
    c, s = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
    cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
    m = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, cx, FLOOR_Y + top / 2, cz, 1]
    return {"identifier": "o", "category": category, "transform": m, "dimensions": {"x": x1 - x0, "y": top, "z": z1 - z0}, "confidence": "high"}


def stair_scan(surface, boxes, region=(0.1, 0.0, 4.9, 3.0), seed=11, sections=True, up_count=UP_COUNT):
    """A raw scan whose cells (5 cm, session frame, the same session -> processed fit as make_scan) sit where `surface(x, z)` -> [(height mm,
    share)] is not None, in the processed frame. Each cell simulates its 24-height reservoir, the median and MAD columns and, through
    `level_mode_split`, the mixed section. A new-format scan always carries the three sections (mixedUp, mixedDown, slope; empty when
    nothing qualifies); `sections=False` writes an old-format scan without them."""
    rng = random.Random(seed)
    xf = replay.Xform(math.radians(YAW_DEG), TX_CM / 100, TZ_CM / 100)
    x0, z0, x1, z1 = region
    inv = [xf.inverse(x, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
    lo = [math.floor(min(p[k] for p in inv) / CELL) for k in (0, 1)]
    hi = [math.ceil(max(p[k] for p in inv) / CELL) for k in (0, 1)]
    keys = []
    for i in range(lo[0], hi[0] + 1):
        for j in range(lo[1], hi[1] + 1):
            x, z = xf.apply((i + 0.5) * CELL, (j + 0.5) * CELL)
            modes = surface(x, z) if x0 <= x <= x1 and z0 <= z <= z1 else None
            if modes:
                keys.append((i, j, modes))
    ox, oz = min(k[0] for k in keys), min(k[1] for k in keys)
    cols = {n: [] for n in ("ix", "iz") + replay.FIELDS}
    mixed = {n: [] for n in ("row", "lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN")}
    for row, (i, j, modes) in enumerate(keys):
        heights = []
        for h, share in modes:
            heights += [h + rng.gauss(0, RES_SIGMA) for _ in range(round(share * RES_N))]
        med, mad_ = replay.median(heights), replay.mad(heights)
        values = {"ix": i - ox, "iz": j - oz, "upCount": up_count, "upMedianMm": round_away(med), "upMadMm": round_away(mad_), "downCount": 0,
                  "downMedianMm": -32768, "downMadMm": -32768, "downTiltDeciDeg": -32768, "rangeCm": rng.randint(80, 480),
                  "incidenceDeg": rng.randint(5, 85), "firstTick": 1, "lastTick": 9}
        for n, v in values.items():
            cols[n].append(v)
        split = level_mode_split(heights)
        if split:
            for n, v in zip(mixed, (row,) + split[0] + split[1]):
                mixed[n].append(v)
    grid = {"origin": [ox, oz], "cols": 1, "rows": 1, "cells": len(keys), "nonFinite": 0, **cols}
    if sections:
        grid["mixedUp"] = mixed
        grid["mixedDown"] = {n: [] for n in mixed}
        grid["slope"] = {n: [] for n in ("row", "count", "medianMm", "madMm", "tiltDeciDeg", "azimuthDeg")}
    fit = lambda peak, madcm: {"available": True, "yawDeg": 0.5, "originTranslationCm": [1.0, -2.0], "iterations": 3, "converged": True,
                               "fitDegenerate": False, "normalSpanDeg": 90,
                               "before": {"walls": [{"id": 0, "matched": 40, "peakCm": peak, "madCm": madcm},
                                                    {"id": 1, "matched": 5, "peakCm": 9.0, "madCm": 9.0}]}}
    processed = fit(2.5, 1.2)
    processed["after"] = {"walls": [{"id": 0, "matched": 41, "peakCm": -1.5, "madCm": 0.7}]}
    info = {"available": True, "matchedWalls": 4, "byIdentifier": 4, "yawDeg": YAW_DEG, "translationCm": [TX_CM, 1.0, TZ_CM], "rmsCm": 0.5}
    level = {"version": 1, "cell": CELL, "grid": grid, "registration": {"live": fit(3.0, 1.0), "processed": dict(processed, liveToProcessed=info)},
             "verticalCheck": {"floorDeltaCm": 0.4},
             "placement": {"floorYProcessed": FLOOR_Y, "cell": CELL, "liveToProcessed": info}}
    corners = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
    walls = [wall(corners[i], corners[(i + 1) % 4]) for i in range(4)]
    return {"version": 2, "walls": walls, "objects": boxes, "probe": {"level": level}}


def straight_surface(landing=True):
    """8 treads of 25 cm x 1 m (rungs 1-8) from x = 1.0 along +x, then a 0.8 m landing at rung 9; the floor elsewhere."""
    x0 = 1.0

    def surface(x, z):
        if 1.0 <= z <= 2.0 and x0 <= x:
            r = int((x - x0) // GOING) + 1
            if r <= 8:
                return [(r * RISER * 1000, 1)]
            if landing and x < x0 + 8 * GOING + 0.8:
                return [(9 * RISER * 1000, 1)]
        return [(0, 1)]
    return surface


STRAIGHT_BOX = lambda: [make_box(1.0, 1.0, 3.8, 2.0, 9 * RISER)]          # the box holds the landing too
FLIGHT_ONLY_BOX = lambda: [make_box(1.0, 1.0, 3.0, 2.0, 8 * RISER)]        # a box of the flight alone


def u_surface(x, z):
    """A U: flight 1 (rungs 1-6, +x, z 0.2-1.0), the mid landing (rung 7, x 2.0-3.0), flight 2 (rungs 8-13, -x, z 1.0-1.8); the upper
    floor beyond rung 13 is not in the scan."""
    if 2.0 <= x < 3.0 and 0.2 <= z < 1.8:
        return [(7 * RISER * 1000, 1)]
    if 0.5 <= x < 2.0 and 0.2 <= z < 1.0:
        return [((int((x - 0.5) // GOING) + 1) * RISER * 1000, 1)]
    if 0.5 <= x < 2.0 and 1.0 <= z < 1.8:
        return [((7 + int((2.0 - x) // GOING) + 1) * RISER * 1000, 1)]
    if x < 0.5 and 1.0 <= z < 1.8:
        return None
    return [(0, 1)]


U_BOXES = lambda: [make_box(0.5, 0.2, 2.0, 1.0, 6 * RISER), make_box(0.5, 1.0, 2.0, 1.8, 13 * RISER), make_box(2.0, 0.2, 3.0, 1.8, 7 * RISER)]


def open_flight_surface(x, z):
    """The straight flight with open risers seen from the side: every tread cell holds half tread, half the floor under it."""
    base = straight_surface()(x, z)
    r = round(base[0][0] / (RISER * 1000))
    return base if r in (0, 9) else [(base[0][0], 0.5), (0, 0.5)]


def drift_surface(drift_mm, first_share):
    """Every cell seen twice: `first_share` of its heights at the true height, the rest `drift_mm` higher (the second pass)."""
    base = straight_surface()

    def surface(x, z):
        h = base(x, z)[0][0]
        return [(h, first_share), (h + drift_mm, 1 - first_share)]
    return surface


def run_cli(path, *args):
    return subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), path, *args], capture_output=True, text=True, check=True).stdout


def patch(e, cx=0.0, cz=0.0, w=1.0, d=0.25, area=None):
    """A hand-made StairEvidence patch: a w x d rectangle (w across, d along x) at elevation e."""
    return {"elevation": e, "mad": 0.002, "area": w * d if area is None else area, "samples": 100, "centre": [cx, cz],
            "hull": [[cx - d / 2, cz - w / 2], [cx + d / 2, cz - w / 2], [cx + d / 2, cz + w / 2], [cx - d / 2, cz + w / 2]]}


def summary_of(patches, rise=None, fit=None):
    ev = {"version": 1, "roi": [[0, 0], [1, 0], [1, 1]], "patches": patches, "cells": 1, "roiCells": 1, "extractor": "t"}
    if fit:
        ev["fit"] = fit
    return replay.evidence_summary(ev, rise)


def check_evidence(tc, ev):
    """The StairEvidence schema of packages/scene-schema/src/stairEvidence.ts: strict keys, finite numbers, hull 3-8 counter-clockwise."""
    tc.assertEqual(set(ev) - {"floorY", "mixedCells", "fit"}, {"version", "roi", "patches", "cells", "roiCells", "extractor"})
    tc.assertEqual(ev["version"], 1)
    tc.assertTrue(3 <= len(ev["roi"]) <= 16)
    tc.assertLessEqual(len(ev["patches"]), 60)
    tc.assertIsInstance(ev["cells"], int)
    tc.assertIsInstance(ev["roiCells"], int)
    tc.assertTrue(0 < len(ev["extractor"]) <= 32)
    num = lambda v: tc.assertTrue(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v), v)
    for pt in ev["roi"]:
        tc.assertEqual(len(pt), 2)
        list(map(num, pt))
    tc.assertGreater(replay.signed_area([tuple(p) for p in ev["roi"]]), 0)
    for key in ("floorY",):
        if key in ev:
            num(ev[key])
    if "fit" in ev:
        # a strict object: all three numbers are required when `fit` is there (otherwise the whole object is left out)
        tc.assertEqual(set(ev["fit"]) - {"degenerate"}, {"wallPeak", "wallMad", "floorDelta"})
        for k in ("wallPeak", "wallMad", "floorDelta"):
            num(ev["fit"][k])
    elevations = []
    for p in ev["patches"]:
        tc.assertEqual(set(p), {"elevation", "mad", "area", "samples", "hull", "centre"})
        for k in ("elevation", "mad", "area", "samples"):
            num(p[k])
        tc.assertGreaterEqual(p["mad"], 0)
        tc.assertGreaterEqual(p["area"], 0)
        tc.assertIsInstance(p["samples"], int)
        tc.assertTrue(3 <= len(p["hull"]) <= 8)
        tc.assertGreater(replay.signed_area([tuple(q) for q in p["hull"]]), 0)   # counter-clockwise in (x, z)
        list(map(num, p["centre"]))
        for q in p["hull"]:
            list(map(num, q))
        elevations.append(p["elevation"])
    tc.assertEqual(elevations, sorted(elevations))


class StairProbeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def write(self, name, obj):
        path = os.path.join(self.tmp.name, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(obj, f)
        return path

    def analyse(self, raw, rise=None, min_scaled=replay.MODE_MIN_SCALED_STAIRS):
        """The library path of --stairs: (evidence, stats, summary, groups, cells, proc)."""
        level = raw["probe"]["level"]
        cells, cell = replay.load_cells(level)
        xf = replay.fit_from(level["placement"]["liveToProcessed"])
        groups = replay.stair_groups(replay.scan_objects(raw, FLOOR_Y))
        proc = {k: xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell) for k in cells}
        fit, _ = replay.fit_numbers(level, "before")
        ev, st = replay.build_stair_evidence(cells, cell, proc, xf, groups[0], FLOOR_Y, fit, min_scaled)
        return ev, st, replay.evidence_summary(ev, rise), groups, cells, proc

    # -- loaders ---------------------------------------------------------------------------------------------------------

    def test_objects_loader_keeps_the_boxes_footprint_and_heights(self):
        raw = {"objects": [make_box(1.0, 2.0, 3.0, 2.5, 1.2, yaw_deg=30.0), make_box(0, 0, 1, 1, 0.4, category="table"),
                           {"category": "stairs", "transform": [float("nan")] * 16, "dimensions": {"x": 1, "y": 1, "z": 1}}]}
        objs = replay.scan_objects(raw, FLOOR_Y)
        self.assertEqual([o["category"] for o in objs], ["stairs", "table"])   # the non-finite element is dropped
        o = objs[0]
        self.assertAlmostEqual(o["y0"], 0.0, places=6)          # bottom on the floor
        self.assertAlmostEqual(o["y1"], 1.2, places=6)
        self.assertAlmostEqual(math.degrees(o["yaw"]), 30.0, places=4)
        self.assertGreater(replay.signed_area(o["rect"]), 0)
        self.assertAlmostEqual(replay.signed_area(o["rect"]), 2.0 * 0.5, places=6)
        side = sorted(math.dist(o["rect"][i], o["rect"][(i + 1) % 4]) for i in range(4))
        self.assertAlmostEqual(side[0], 0.5, places=6)
        self.assertAlmostEqual(side[3], 2.0, places=6)
        self.assertEqual(len(replay.scan_objects(raw, FLOOR_Y, "table")), 1)

    def test_walls_accept_the_serializers_dimension_dict(self):
        w = wall((0, 0), (4, 0))
        w["dimensions"] = {"x": w["dimensions"][0], "y": w["dimensions"][1], "z": w["dimensions"][2]}
        self.assertEqual(len(replay.scan_walls({"walls": [w, wall((0, 0), (0, 3))]})), 2)

    def test_sparse_sections_merge_into_the_cell_table_and_old_scans_still_load(self):
        level = {"cell": CELL, "grid": {"origin": [10, 20], "cols": 3, "rows": 1, "cells": 3, "nonFinite": 0,
                                        **{n: [0, 1, 2] if n == "ix" else [0, 0, 0] if n == "iz" else [5, 6, 7] for n in ("ix", "iz") + replay.FIELDS}}}
        g = level["grid"]
        cells, _ = replay.load_cells(level)
        self.assertTrue(all(c["upLow"] is None and c["slope"] is None for c in cells.values()))   # absent sections: unchanged
        g["mixedUp"] = {"row": [1, 9, -1], "lowMm": [10, 1, 1], "lowMadMm": [3, 1, 1], "lowN": [11, 1, 1], "highMm": [200, 1, 1],
                        "highMadMm": [-32768, 1, 1], "highN": [13, 1, 1]}
        g["slope"] = {"row": [2], "count": [5], "medianMm": [2400], "madMm": [20], "tiltDeciDeg": [450], "azimuthDeg": [-120]}
        cells, _ = replay.load_cells(level)
        self.assertEqual(cells[(11, 20)]["upLow"], (10, 3, 11))
        self.assertEqual(cells[(11, 20)]["upHigh"], (200, None, 13))   # the sentinel becomes None; rows out of range are ignored
        self.assertIsNone(cells[(10, 20)]["upLow"])
        self.assertEqual(cells[(12, 20)]["slope"], {"count": 5, "medianMm": 2400, "madMm": 20, "tiltDeciDeg": 450, "azimuthDeg": -120})
        self.assertEqual(replay.section_prevalence(cells), (1, 0, 1, 5))

    # -- the engine port on hand-made patches -----------------------------------------------------------------------------

    def test_ladder_ignores_outliers_and_allows_one_empty_rung(self):
        rungs = [1, 2, 3, 5, 6, 7, 8]   # rung 4 is empty
        patches = [patch(r * 0.18 + (0.004 if r % 2 else -0.004), cx=r * 0.25) for r in rungs]
        patches += [patch(0.45, cx=9.0), patch(0.455, cx=9.5, w=0.6, d=0.6)]      # a bench and a cupboard: off the ladder
        s = summary_of(patches)
        self.assertTrue(s["observed"])
        self.assertEqual([r["rung"] for r in s["chain"]], rungs)
        self.assertAlmostEqual(s["meanRiser"], 0.18, delta=0.002)
        self.assertEqual(s["treadsSeen"], 7)

    def test_half_height_ladder_is_refused(self):
        s = summary_of([patch(r * 0.2, cx=r * 0.25) for r in range(1, 9)])
        self.assertAlmostEqual(s["ladderH"], 0.2, places=3)
        self.assertEqual([r["rung"] for r in s["chain"]], list(range(1, 9)))

    def test_things_stacked_in_one_place_are_not_a_stair(self):
        s = summary_of([patch(r * 0.18, cx=0.0, cz=0.02 * r) for r in range(1, 8)])
        self.assertFalse(s["observed"])
        self.assertIn("plan check", s["why"])
        self.assertFalse(summary_of([patch(0.18, cx=0.0), patch(0.36, cx=0.25)])["observed"])

    def test_counted_derived_and_ambiguous(self):
        noisy = [patch(r * 0.2125 + (0.009 if r % 2 else -0.009), cx=r * 0.25) for r in range(1, 11)]    # 10 treads seen, no top
        s = summary_of(noisy, rise=3.258)
        self.assertEqual(s["count"], {"kind": "ambiguous", "candidates": [15, 16]})
        self.assertIn("EVIDENCE_RISERS_AMBIGUOUS", [c for c, _ in s["reasons"]])
        exact = summary_of([patch(r * 0.2172, cx=r * 0.25) for r in range(1, 11)], rise=3.258)
        self.assertEqual((exact["count"]["kind"], exact["count"]["value"]), ("derived", 15))
        self.assertEqual(summary_of(noisy, rise=None)["count"], {"kind": "none"})     # no rise: nothing counted or derived
        self.assertEqual(summary_of(noisy, rise=0)["count"], {"kind": "none"})

    def test_end_rung_off_by_two_centimetres_stays_and_is_noted(self):
        patches = [patch(r * 0.18, cx=r * 0.25) for r in range(1, 9)]
        patches[-1] = patch(8 * 0.18 + 0.025, cx=2.0)
        s = summary_of(patches)
        self.assertTrue(s["observed"])
        self.assertIn("EVIDENCE_END_RISER_DIFFERS", [c for c, _ in s["reasons"]])

    def test_a_collinear_patch_gets_a_hull_from_the_cell_corners(self):
        keys = [(i, 0) for i in range(8)]
        pts = [replay.Xform().apply((i + 0.5) * CELL, 0.5 * CELL) for i, _ in keys]
        hull = replay.patch_hull(keys, pts, CELL, replay.Xform())      # the centres of a 1 x 8 strip lie on one line
        self.assertEqual(len(hull), 4)
        self.assertGreater(replay.signed_area(hull), 0)
        self.assertAlmostEqual(replay.signed_area(hull), 8 * CELL * CELL, places=9)

    def test_more_than_sixty_patches_drop_extra_floor_patches_first(self):
        floor = [dict(patch(0.0 + 0.001 * k), area=0.3 - 0.01 * k) for k in range(6)]
        rest = [dict(patch(0.2 + 0.01 * k), area=0.05 + 0.001 * k) for k in range(57)]    # 63 in all
        kept = replay.cut_patches(sorted(floor + rest, key=lambda p: p["elevation"]))
        self.assertEqual(len(kept), 60)
        self.assertEqual([round(p["area"], 6) for p in kept if abs(p["elevation"]) <= 0.03], [0.3, 0.29, 0.28])   # the 3 smallest surplus floor patches went

    # -- straight flight -------------------------------------------------------------------------------------------------

    def test_straight_flight_patches_ladder_count_and_going(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        ev, st, s, groups, _, _ = self.analyse(raw, rise=9 * RISER)
        check_evidence(self, ev)
        self.assertEqual(len(groups), 1)
        elev = [p["elevation"] for p in ev["patches"]]
        self.assertEqual(len(elev), 10)                    # the floor, 8 treads and the landing
        for r, e in enumerate(elev):
            self.assertAlmostEqual(e, r * RISER, delta=0.004)
        self.assertEqual(ev["mixedCells"], 0)
        self.assertAlmostEqual(ev["floorY"], FLOOR_Y, places=4)
        self.assertAlmostEqual(ev["fit"]["wallPeak"], 0.025, places=4)    # the worst of walls with >= 20 matches ("before")
        self.assertAlmostEqual(ev["fit"]["floorDelta"], 0.004, places=4)
        self.assertGreater(ev["roiCells"], ev["cells"] * 0.9)
        self.assertTrue(s["observed"])
        self.assertTrue(s["floorSeen"])
        self.assertEqual(s["treadsSeen"], 8)
        self.assertEqual(s["count"], {"kind": "counted", "value": 9})
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.002)
        self.assertEqual(len(s["runs"]), 1)
        self.assertAlmostEqual(s["going"], GOING, delta=0.006)          # by the nosing edge
        self.assertAlmostEqual(s["goingCentre"], GOING, delta=0.006)    # and by the centre
        self.assertTrue(0.9 <= s["width"] <= 1.05, s["width"])           # the hull of the cell centres across 1.0 m

    def test_rise_changes_the_count_rule_only(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        none = self.analyse(raw)[2]
        self.assertEqual(none["count"], {"kind": "none"})
        self.assertAlmostEqual(none["meanRiser"], RISER, delta=0.002)
        off = self.analyse(raw, rise=9 * RISER + 0.5)[2]      # a rise 0.5 m off: the top does not fit, so nothing is counted
        self.assertNotEqual(off["count"]["kind"], "counted")
        self.assertIn("EVIDENCE_TOP_UNCERTAIN", [c for c, _ in off["reasons"]])

    def test_a_flight_only_box_counts_because_the_roi_cuts_the_upper_floor_off(self):
        # LV-6 section 4 grows the roi by 0.30 m only: a box of the flight alone sees a 0.3 m strip of the upper floor, no bigger than a tread.
        # The engine (8cb788b3) calls a patch with a hull vertex within 0.08 m of the roi boundary a landing, so the stair is counted.
        raw = stair_scan(straight_surface(), FLIGHT_ONLY_BOX())
        ev, _, s, *_ = self.analyse(raw, rise=9 * RISER)
        self.assertTrue(s["observed"])
        top = s["chain"][-1]
        self.assertTrue(top["landing"])
        self.assertLess(top["area"], 0.4)       # no bigger than 1.5 treads: only the roi edge makes it a landing
        self.assertTrue(s["topCandidate"])
        self.assertEqual(s["count"], {"kind": "counted", "value": 9})
        self.assertFalse(any(r["landing"] for r in s["chain"][:-1]))    # the treads stay treads: their hulls are far from the roi edge

    def test_cut_by_roi_rule(self):
        roi = [[0, 0], [3, 0], [3, 2], [0, 2]]
        edge = patch(9 * 0.18, cx=2.8, cz=1.0)       # a tread-sized patch whose hull reaches x = 2.925: within 0.08 m of the boundary
        self.assertTrue(replay.cut_by_roi(edge["hull"], roi))
        self.assertFalse(replay.cut_by_roi(patch(0.18, cx=2.0, cz=1.0)["hull"], roi))
        self.assertFalse(replay.cut_by_roi(edge["hull"], roi[:2]))        # no polygon: never cut
        ev = {"version": 1, "roi": roi, "cells": 1, "roiCells": 1, "extractor": "t",
              "patches": [patch(0.0, cx=0.2, cz=1.0, d=0.4)] + [patch(r * 0.18, cx=0.5 + r * 0.25, cz=1.0) for r in range(1, 9)] + [edge]}
        s = replay.evidence_summary(ev, 9 * 0.18)
        self.assertEqual([r["rung"] for r in s["chain"] if r["landing"]], [9])       # only the one at the boundary
        self.assertEqual(s["count"], {"kind": "counted", "value": 9})
        ev["roi"] = [[-5, -5], [9, -5], [9, 7], [-5, 7]]                             # the same patches well inside a larger roi
        s = replay.evidence_summary(ev, 9 * 0.18)
        self.assertFalse(any(r["landing"] for r in s["chain"]))
        self.assertNotEqual(s["count"]["kind"], "counted")
        # untrusted patches are skipped, never raised on
        ev["patches"] += [None, {"elevation": 0.3}, dict(edge, hull=[[0, 0]] * 65), dict(edge, centre=None)]
        self.assertTrue(replay.evidence_summary(ev, None)["observed"])

    # -- U with a mid landing ---------------------------------------------------------------------------------------------

    def test_u_with_a_mid_landing(self):
        raw = stair_scan(u_surface, U_BOXES(), region=(0.0, 0.0, 3.6, 2.2))
        ev, st, s, groups, _, _ = self.analyse(raw, rise=14 * RISER)
        self.assertEqual(len(groups), 1)          # three boxes touching: one stair
        self.assertEqual(len(groups[0]), 3)
        check_evidence(self, ev)
        self.assertTrue(s["observed"])
        self.assertEqual([r["rung"] for r in s["chain"]], list(range(1, 14)))
        self.assertEqual([r["rung"] for r in s["chain"] if r["landing"]], [7])
        self.assertEqual(s["treadsSeen"], 12)
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.002)
        self.assertEqual(len(s["runs"]), 2)
        self.assertEqual({tuple(r["rungs"]) for r in s["runs"]}, {tuple(range(1, 7)), tuple(range(8, 14))})
        self.assertAlmostEqual(s["going"], GOING, delta=0.006)
        self.assertFalse(s["topCandidate"])              # the highest rung is a tread: the top is not proven
        self.assertEqual(s["count"]["kind"], "derived")
        self.assertEqual(s["count"]["value"], 14)
        self.assertFalse(s["count"]["applied"])          # STAIR_EVIDENCE_APPLY_DERIVED is false
        self.assertEqual(self.analyse(raw, rise=14 * RISER + 0.03)[2]["count"]["value"], 14)   # a rise 3 cm off still reads 14

    # -- visible floor: mixed cells ---------------------------------------------------------------------------------------

    def test_open_flight_is_recovered_only_by_the_mode_split(self):
        raw = stair_scan(open_flight_surface, STRAIGHT_BOX())
        self.assertGreater(mixed_rows(raw), 700)
        with_split = self.analyse(raw, rise=9 * RISER)
        without = self.analyse(to_old_format(raw), rise=9 * RISER)
        ev, s = with_split[0], with_split[2]
        self.assertTrue(s["observed"])
        self.assertEqual(s["treadsSeen"], 8)
        self.assertEqual(ev["mixedCells"], 0)
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.002)
        self.assertFalse(without[2]["observed"])
        self.assertLess(without[2]["treadsSeen"], 2)               # only the landing patch is left
        self.assertGreater(without[0]["mixedCells"], 700)           # the 8 x 100 tread cells are lost
        # the share per flight box, before and after (what the CLI prints)
        for run, expect_after in ((with_split, 0), (without, None)):
            share = replay.mixed_share(run[4], run[5], run[3][0][0]["rect"], replay.MODE_MIN_SCALED_STAIRS)
            self.assertGreater(share["before"] / share["seen"], 0.6)
            if expect_after is not None:
                self.assertEqual(share["after"], 0)
            else:
                self.assertEqual(share["after"], share["before"])
        # a mode needs its scaled count: with the LV-6 limit of 6 and only 4 samples per cell nothing is recovered
        thin = self.analyse(stair_scan(open_flight_surface, STRAIGHT_BOX(), up_count=8), rise=9 * RISER)
        self.assertFalse(thin[2]["observed"])
        self.assertTrue(self.analyse(stair_scan(open_flight_surface, STRAIGHT_BOX(), up_count=8), min_scaled=replay.MODE_MIN_SCALED)[2]["observed"])

    # -- walk-up: drift between two passes --------------------------------------------------------------------------------

    def test_walk_up_with_a_two_centimetre_drift_survives_the_mad_filter(self):
        raw = stair_scan(drift_surface(20.0, 14 / 24), STRAIGHT_BOX())
        # MAD stays near 4 mm; the odd cell whose passes split 20 mm apart is read through its modes (the first pass keeps >= 6 samples)
        ev, st, s, *_ = self.analyse(raw, rise=9 * RISER)
        self.assertTrue(s["observed"])
        self.assertLess(ev["mixedCells"], 0.01 * ev["cells"])
        self.assertEqual(s["count"], {"kind": "counted", "value": 9})
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.003)
        self.assertLess(max(p["mad"] for p in ev["patches"]), 0.015)

    def test_a_36_mm_drift_is_recovered_through_the_modes(self):
        # 12/12 at 36 mm: cell MAD about 18 mm (over the 15 mm limit); the split (gap >= 20 and >= 6 x the side MADs) now finds both passes.
        raw = stair_scan(drift_surface(36.0, 0.5), STRAIGHT_BOX())
        self.assertGreater(mixed_rows(raw), 900)
        ev, st, s, *_ = self.analyse(raw, rise=9 * RISER)
        self.assertTrue(s["observed"])
        self.assertLess(ev["mixedCells"], 0.01 * ev["cells"])
        self.assertGreater(st["split"], 0.9 * ev["cells"])
        # The cells are recovered, but the two passes are 36 mm apart and LV-6 section 4 step 3 merges peaks closer than 8 cm: per tread
        # one pass or the other wins the peak, so the ladder is partial (here 5 of 8 treads on the true heights) and the count stays open.
        self.assertGreaterEqual(s["treadsSeen"], 5)
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.003)
        # without the section the same cells are lost
        lost = self.analyse(to_old_format(raw))
        self.assertFalse(lost[2]["observed"])
        self.assertGreater(lost[0]["mixedCells"], 900)

    def test_a_15_mm_drift_passes_the_mad_limit_and_is_not_split(self):
        # 12/12 at 15 mm: MAD about 7.5 mm, medians 15 mm apart (< 20): not mixed, and the cells pass the 15 mm limit at the midpoint.
        raw = stair_scan(drift_surface(15.0, 0.5), STRAIGHT_BOX())
        self.assertLess(mixed_rows(raw), 0.02 * raw["probe"]["level"]["grid"]["cells"])
        ev, st, s, *_ = self.analyse(raw, rise=9 * RISER)
        self.assertEqual(ev["mixedCells"], 0)                      # none lost
        self.assertTrue(s["observed"])
        self.assertAlmostEqual(s["meanRiser"], RISER, delta=0.003)
        self.assertAlmostEqual(ev["patches"][1]["elevation"], RISER + 0.0075, delta=0.003)   # the midpoint of the two passes

    def test_a_mixed_cell_is_read_through_its_modes_even_when_its_single_mad_passes(self):
        cell = {"upCount": 12, "upMedianMm": 100, "upMadMm": 10, "upLow": (80, 2, 12), "upHigh": (120, 2, 12)}
        kind, hs = replay.cell_up_heights(cell, 6)
        self.assertEqual((kind, [h for h, _ in hs]), ("modes", [80, 120]))     # never the single median 100
        cell["upHigh"] = (120, 20, 12)                                          # one mode over the MAD limit
        self.assertEqual(replay.cell_up_heights(cell, 6)[1], [(80, 6.0)])
        cell["upLow"] = (80, 2, 3)                                              # and the other too thin (3/15 x 12 < 6)
        cell["upHigh"] = (120, 2, 12)
        self.assertEqual([h for h, _ in replay.cell_up_heights(cell, 6)[1]], [120])
        plain = dict(cell, upLow=None, upHigh=None)
        self.assertEqual(replay.cell_up_heights(plain, 6)[0], "single")

    def test_split_rule_mirror(self):
        rng = random.Random(5)
        two = [rng.gauss(0, 4) for _ in range(12)] + [36 + rng.gauss(0, 4) for _ in range(12)]
        self.assertIsNotNone(level_mode_split(two))
        self.assertIsNone(level_mode_split([rng.gauss(0, 4) for _ in range(24)]))            # unimodal
        self.assertIsNone(level_mode_split([0] * 12 + [15] * 12))                              # gap under 20 mm
        self.assertIsNone(level_mode_split([0, 1, 2, 3, 40, 41, 42]))                          # fewer than 8 heights
        self.assertIsNone(level_mode_split([0, 20] * 4 + [60, 100] * 4))                      # side MADs too wide for the gap (6 x MAD)

    # -- old format ------------------------------------------------------------------------------------------------------

    def test_old_format_scan_runs_unchanged_and_with_stairs(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX(), sections=False)
        self.assertEqual(raw, to_old_format(stair_scan(straight_surface(), STRAIGHT_BOX())))   # the helper's old format has no section at all
        path = self.write("old.json", raw)
        plain = run_cli(path)
        stairs = run_cli(path, "--stairs", "--rise", str(9 * RISER))
        head, _, tail = stairs.partition("\n== 5. stairs")
        self.assertEqual(head, plain)        # sections 1-4 byte for byte as without --stairs
        self.assertIn("grid format: old (no mode split available: cells with two heights are lost)", tail)
        self.assertIn("COUNTED 9", tail)
        new = run_cli(self.write("new.json", stair_scan(straight_surface(), STRAIGHT_BOX())), "--stairs")
        self.assertIn("grid format: new (sections present)", new)     # the sections exist (empty here): a new grid

    def test_no_stairs_box_reports_and_writes_an_empty_list(self):
        raw = stair_scan(straight_surface(), [make_box(1.0, 1.0, 3.0, 2.0, 0.3), make_box(0, 0, 1, 1, 2.0, category="table")])
        out = os.path.join(self.tmp.name, "none.json")
        text = run_cli(self.write("nobox.json", raw), "--stairs", "--patches-out", out)
        self.assertIn("no stairs box of >= 0.5 m", text)
        with open(out, encoding="utf-8") as f:
            self.assertEqual(json.load(f), [])

    # -- tape, patches-out, command line ---------------------------------------------------------------------------------

    def tape(self, riser_cm=18.0, going_cm=25.0):
        return {"risersCm": [riser_cm] * 9, "riserCount": 9, "goingsCm": [going_cm] * 8, "widthsCm": [100.0, 100.5], "winders": []}

    def test_tape_diff(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        s = self.analyse(raw, rise=9 * RISER)[2]
        d = replay.tape_diff(s, self.tape())
        self.assertEqual(len(d["risers"]), 9)
        self.assertEqual([r[0] for r in d["risers"]], list(range(1, 10)))
        for _, meas, ref, diff in d["risers"]:
            self.assertAlmostEqual(diff, meas - ref)
            self.assertLess(abs(diff), 0.8)               # one tread's own noise, cm
        self.assertEqual(d["count"][0], 9)
        self.assertLess(abs(d["meanRiser"][2]), 0.2)
        self.assertTrue(d["gates"]["G6-rise"] and d["gates"]["G6-scale"] and d["gates"]["G6-going"])
        self.assertAlmostEqual(d["going"][2], 0.0, delta=0.6)
        worse = replay.tape_diff(s, self.tape(riser_cm=19.0, going_cm=28.0))      # a tape 1 cm and 3 cm away
        self.assertAlmostEqual(worse["meanRiser"][2], -1.0, delta=0.2)
        self.assertAlmostEqual(worse["scale"], -1.0 / 19.0, delta=0.01)
        self.assertFalse(worse["gates"]["G6-rise"])
        self.assertFalse(worse["gates"]["G6-going"])
        self.assertAlmostEqual(worse["going"][2], -3.0, delta=0.6)

    def test_patches_out_round_trip_and_command_line(self):
        raw = stair_scan(open_flight_surface, STRAIGHT_BOX())
        path, out = self.write("scan.json", raw), os.path.join(self.tmp.name, "patches.json")
        tape = self.write("tape.json", self.tape())
        text = run_cli(path, "--stairs", "--rise", str(9 * RISER), "--tape", tape, "--patches-out", out, "--profile", "0.3,1.5,3.0,1.5")
        for needle in ("== 1. registration", "== 4. profile", "== 5. stairs", "grid sections: mixedUp ", "stairs box: 2.80 x 1.00 m", "levels (peaks, cm)",
                       "patches (10", "ladder (LV-6 5.1)", "observed: yes", "riser count: COUNTED 9", "going by nosing edge",
                       "mixed-cell share per flight box", "mixed before", "after the split 0", "cell MAD against incidence",
                       "fit numbers", "differences to the tape", "G6-rise ok", "patches written"):
            self.assertIn(needle, text)
        with open(out, encoding="utf-8") as f:
            text_json = f.read()
        self.assertNotIn("NaN", text_json)
        evidences = json.loads(text_json)
        self.assertEqual(len(evidences), 1)
        check_evidence(self, evidences[0])
        again = replay.evidence_summary(evidences[0], 9 * RISER)      # the file alone gives the same reading as the in-process evidence
        ref = self.analyse(raw, rise=9 * RISER)[2]
        self.assertEqual((again["observed"], again["count"], [r["rung"] for r in again["chain"]]), (True, ref["count"], list(range(1, 10))))
        self.assertAlmostEqual(again["meanRiser"], ref["meanRiser"], delta=1e-3)
        self.assertAlmostEqual(again["going"], ref["going"], delta=1e-3)

    def test_option_errors(self):
        path = self.write("s.json", stair_scan(straight_surface(), STRAIGHT_BOX()))
        for args in (["--rise", "1.6"], ["--tape", path], ["--patches-out", path + ".x"], ["--stairs", "--rise", "-2"], ["--stairs", "--rise", "abc"]):
            r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), path, *args], capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0, args)
            self.assertIn("--", r.stderr)

    def test_fit_is_written_only_when_all_three_numbers_were_measured(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        level = raw["probe"]["level"]
        self.assertEqual(set(replay.fit_numbers(level, "before")[0]), {"wallPeak", "wallMad", "floorDelta"})
        del level["verticalCheck"]
        fit, notes = replay.fit_numbers(level, "before")
        self.assertIsNone(fit)
        self.assertIn("fit omitted (not all three numbers measured; missing: floorDelta)", notes[0])
        self.assertEqual(set(replay.fit_parts(level, "before")), {"wallPeak", "wallMad"})
        out = os.path.join(self.tmp.name, "nofit.json")
        text = run_cli(self.write("nofit_scan.json", raw), "--stairs", "--patches-out", out)
        self.assertIn("fit omitted (not all three numbers measured", text)
        self.assertIn("fit unknown (the evidence carries no fit)", text)
        with open(out, encoding="utf-8") as f:
            ev = json.load(f)[0]
        self.assertNotIn("fit", ev)
        check_evidence(self, ev)
        # a wall whose peakCm is null is not counted (not read as 0); with no other wall the fit is not measured
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        raw["probe"]["level"]["registration"]["processed"]["before"]["walls"][0]["peakCm"] = None
        self.assertIsNone(replay.fit_numbers(raw["probe"]["level"], "before")[0])

    def test_a_missing_fit_number_is_poor_and_no_fit_is_unknown(self):
        patches = [patch(r * 0.18, cx=r * 0.25) for r in range(1, 9)]
        self.assertFalse(summary_of(patches)["fitPoor"])
        self.assertFalse(summary_of(patches)["fitKnown"])
        good = {"wallPeak": 0.01, "wallMad": 0.01, "floorDelta": 0.0}
        self.assertFalse(summary_of(patches, fit=good)["fitPoor"])
        self.assertTrue(summary_of(patches, fit=good)["fitKnown"])
        self.assertTrue(summary_of(patches, fit={"wallPeak": 0.01, "floorDelta": 0.0})["fitPoor"])      # the engine's !(undefined <= 0.03)
        self.assertTrue(summary_of(patches, fit=dict(good, degenerate=True))["fitPoor"])
        self.assertTrue(summary_of(patches, fit=dict(good, wallMad=0.05))["fitPoor"])

    def test_tape_on_a_scan_that_is_not_observed_lists_patches_against_the_tape(self):
        raw = to_old_format(stair_scan(open_flight_surface, STRAIGHT_BOX()))
        out = run_cli(self.write("oldopen.json", raw), "--stairs", "--tape", self.write("t2.json", self.tape()))
        self.assertIn("observed: NO", out)
        self.assertIn("patches against the tape's cumulative riser heights", out)
        line = next(l for l in out.splitlines() if "rung 9 " in l and l.startswith("    P"))     # the landing patch: 162 cm
        self.assertIn("+0.0", line)
        d = replay.tape_patch_match({"patches": [patch(0.0), patch(0.37)]}, 0.0, self.tape())
        self.assertEqual([k for _, k, _, _ in d], [0, 2])
        self.assertAlmostEqual(d[1][3], 1.0, places=6)

    def cli_fails(self, path, *args):
        r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), path, *args], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0, args)
        return r.stderr

    def test_patches_out_never_overwrites_the_scan_or_the_tape_and_fails_early(self):
        path = self.write("keep_scan.json", stair_scan(straight_surface(), STRAIGHT_BOX()))
        tape = self.write("keep_tape.json", self.tape())
        read = lambda: pathlib.Path(path).read_bytes()
        before = read()
        self.assertIn("overwrite the raw scan", self.cli_fails(path, "--stairs", "--patches-out", path))
        link = os.path.join(self.tmp.name, "link.json")
        os.symlink(path, link)
        self.assertIn("overwrite the raw scan", self.cli_fails(path, "--stairs", "--patches-out", link))
        self.assertIn("overwrite the tape", self.cli_fails(path, "--stairs", "--tape", tape, "--patches-out", tape))
        self.assertIn("cannot be written", self.cli_fails(path, "--stairs", "--patches-out", os.path.join(self.tmp.name, "no", "such", "x.json")))
        self.assertEqual(read(), before)

    def test_a_value_option_without_a_value_is_an_error(self):
        path = self.write("v.json", stair_scan(straight_surface(), STRAIGHT_BOX()))
        for args in (["--stairs", "--rise"], ["--stairs", "--tape"], ["--stairs", "--patches-out"], ["--stairs", "--rise", "--tape", "x"],
                     ["--stairs", "--tape=", ], ["--profile"]):
            self.assertIn("needs a value", self.cli_fails(path, *args), args)

    def test_unplaced_scan_warns_and_robust_inputs(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        raw["probe"]["level"]["placement"]["liveToProcessed"] = {"available": False}
        self.assertIn("WARNING: no live->processed placement", run_cli(self.write("unplaced.json", raw), "--stairs"))
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        raw["objects"] += ["junk", None, make_box(1.0, 1.0, 1.0005, 2.0, 1.0)]       # a non-object and a box thinner than 1 mm are skipped
        self.assertEqual(len(replay.scan_objects(raw, FLOOR_Y)), 1)
        self.assertIn("stair areas 1", run_cli(self.write("junk.json", raw), "--stairs"))
        raw["objects"] = None
        raw["walls"] = None
        self.assertEqual((replay.scan_objects(raw), replay.scan_walls(raw)), ([], []))
        self.assertIn("no stairs box", run_cli(self.write("nullobj.json", raw), "--stairs"))
        del raw["probe"]["level"]["placement"]["floorYProcessed"]
        self.assertIn("floorYProcessed", self.cli_fails(self.write("nofloor.json", raw), "--stairs"))

    def test_slope_only_rows_change_no_old_output(self):
        base = make_scan()
        extra = json.loads(json.dumps(base))
        g = extra["probe"]["level"]["grid"]
        n0 = g["cells"]
        for k in range(60):     # cells made by slope samples only: no up or down sample, sentinel medians, finite sums
            row = {"ix": 400 + k % 10, "iz": 400 + k // 10, "upCount": 0, "upMedianMm": -32768, "upMadMm": -32768, "downCount": 0,
                   "downMedianMm": -32768, "downMadMm": -32768, "downTiltDeciDeg": -32768, "rangeCm": 250, "incidenceDeg": 40,
                   "firstTick": 3, "lastTick": 4}
            for name, v in row.items():
                g[name].append(v)
        g["cells"] = n0 + 60
        g["mixedUp"] = {n: [] for n in ("row", "lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN")}
        g["mixedDown"] = {n: [] for n in g["mixedUp"]}
        g["slope"] = {"row": list(range(n0, n0 + 60)), "count": [6] * 60, "medianMm": [2500] * 60, "madMm": [30] * 60,
                      "tiltDeciDeg": [450] * 60, "azimuthDeg": [90] * 60}
        cells, _ = replay.load_cells(extra["probe"]["level"])
        self.assertEqual(replay.section_prevalence(cells), (0, 0, 60, 360))
        outs = []
        for raw in (base, extra):
            path = self.write("slopeonly.json", raw)
            outs.append(run_cli(path, "--profile", "0.3,1.5,3.0,1.5").replace("%d cells," % (n0 + 60), "%d cells," % n0))
        self.assertEqual(outs[0], outs[1])

    # -- shared vectors with the Swift tests ----------------------------------------------------------------------------

    def test_round_half_away_from_zero(self):
        self.assertEqual([round_away(v) for v in (0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.4, -2.4)], [1, 2, 3, -1, -2, -3, 2, -2])

    def test_mode_split_literal_vectors(self):
        # The same vectors belong in the Swift host test of `levelModeSplit` (heights in mm; the expected modes are (median, MAD, count)).
        self.assertEqual(level_mode_split([0] * 12 + [150] * 12), ((0, 0, 12), (150, 0, 12)))
        self.assertEqual(level_mode_split([0] * 12 + [25] * 12), ((0, 0, 12), (25, 0, 12)))       # a 25 mm two-pass cell is mixed
        self.assertIsNone(level_mode_split([0] * 12 + [15] * 12))                                  # 15 mm: under the 20 mm gap
        self.assertIsNone(level_mode_split(list(range(-20, 21, 5))))                                # unimodal, MAD 10: the gap is under 6 x MAD
        self.assertIsNone(level_mode_split([0] * 7 + [150]))                                        # 8 heights but a side of 1
        self.assertIsNone(level_mode_split([0] * 13 + [150] * 12))                                  # 25 heights: over the reservoir size
        self.assertEqual(level_mode_split([0] * 4 + [150] * 4), ((0, 0, 4), (150, 0, 4)))           # the smallest reservoir that splits
        self.assertEqual(level_mode_split([-3, -2, -1, 0, 100, 101, 102, 103]), ((-2, 1, 4), (102, 1, 4)))   # medians -1.5 and 101.5 round away

    def test_literal_transform_yaw_90(self):
        # LevelRigid2D: positive yaw rotates X toward -Z, p' = R p + t with x' = c x + s z + tx, z' = -s x + c z + tz.
        # yaw 90 deg, t = (100, 50) cm: (1, 0) -> (0 + 0 + 1.0, -1 + 0 + 0.5) = (1.0, -0.5); (0, 1) -> (1 + 1.0, 0 + 0.5) = (2.0, 0.5).
        xf = replay.fit_from({"available": True, "yawDeg": 90.0, "translationCm": [100.0, 0.0, 50.0]})
        for (x, z), want in (((1, 0), (1.0, -0.5)), ((0, 1), (2.0, 0.5)), ((0, 0), (1.0, 0.5))):
            got = xf.apply(x, z)
            self.assertAlmostEqual(got[0], want[0], places=9)
            self.assertAlmostEqual(got[1], want[1], places=9)
        back = xf.inverse(1.0, -0.5)
        self.assertAlmostEqual(back[0], 1.0, places=9)
        self.assertAlmostEqual(back[1], 0.0, places=9)
        same = replay.fit_from({"available": True, "yawDeg": 90.0, "originTranslationCm": [100.0, 50.0]})
        self.assertEqual(same.apply(1, 0), xf.apply(1, 0))

    def test_refine_selects_the_after_fit(self):
        raw = stair_scan(straight_surface(), STRAIGHT_BOX())
        out = os.path.join(self.tmp.name, "refined.json")
        run_cli(self.write("r.json", raw), "--stairs", "--refine", "--patches-out", out)
        with open(out, encoding="utf-8") as f:
            fit = json.load(f)[0]["fit"]
        self.assertAlmostEqual(fit["wallPeak"], 0.015, places=4)        # registration.processed.after
        self.assertAlmostEqual(fit["wallMad"], 0.007, places=4)


if __name__ == "__main__":
    unittest.main()
