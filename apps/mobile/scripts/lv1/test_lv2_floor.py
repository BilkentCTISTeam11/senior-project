"""LV-2a tests: the floor extractor (lv2_floor.py, through replay.regions_block and `replay.py --regions`) on SYNTHETIC grids
(lv2_synth.py, generated from seeds; no scan, nothing measured). Tolerances are the provisional acceptance of LV-2 sections 1 and 8:
elevation +-3 cm, edge ends +-10 cm, IoU >= 0.85 of large platforms (lv2_synth.ELEV_TOL_M / EDGE_TOL_M / IOU_MIN).
Run: python3 -I -m unittest discover -s apps/mobile/scripts/lv1 -p 'test_*.py'   (or python3 -I apps/mobile/scripts/lv1/test_lv2_floor.py)"""
import importlib.util
import json
import math
import os
import random
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


replay = _load("lv2a_replay", "replay.py")
synth = _load("lv2_synth", "lv2_synth.py")
sweep = _load("lv2_sweep", "lv2_sweep.py")
lv2 = replay._lv2_floor()
_cache = {}


def run(name, noise=None, seed=1, refine=False, **kw):
    """(case, raw scan, block, diag) of a synthetic case, cached for the default noise."""
    key = (name, repr(noise), seed, refine, repr(kw))
    if key not in _cache:
        case = synth.CASES[name]()
        raw = synth.build_scan(case, noise, seed, **kw)
        block, diag = replay.regions_block(raw, refine)
        _cache[key] = (case, raw, block, diag)
    return _cache[key]


def check_block(tc, block):
    """The shape of LV-2 sections 4 and 4.1, strictly: exact keys, enums, finite numbers, caps, counter-clockwise simple polygons."""
    num = lambda v: tc.assertTrue(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v), v)
    vec = lambda p: (tc.assertEqual(len(p), 2), list(map(num, p)))
    tc.assertEqual(set(block) - {"floor"}, {"version", "frame", "sampling", "alignment"})
    tc.assertEqual((block["version"], block["frame"]), (1, "processed"))
    tc.assertEqual(set(block["sampling"]), {"cell", "stride", "frames", "seconds", "reducedRateSeconds", "segments", "cellCapHit"})
    tc.assertEqual(set(block["alignment"]), {"applied", "wallPeak", "wallMad", "matchedFraction", "degenerate", "floorY", "floorYSession",
                                             "liveToProcessedDy", "floorDelta", "evidence", "pointShare", "medianPeak", "normalSpan", "wallsUsed",
                                             "wallsExcluded", "candidates"})
    tc.assertIn(block["alignment"]["applied"], ("live", "processed", "none"))
    tc.assertIsInstance(block["alignment"]["degenerate"], bool)
    if block["alignment"]["floorDelta"] is not None:
        num(block["alignment"]["floorDelta"])
    if "floor" not in block:
        return
    f = block["floor"]
    tc.assertEqual(set(f), {"analysis", "baseOffset", "noiseMad", "coverage", "coverageBaseAndTop", "unplaced", "levels", "regions", "ramps", "belowResolution",
                            "unknown", "boxChecks"})
    tc.assertEqual(f["analysis"], "lv2-1")
    for k in ("baseOffset", "noiseMad", "coverage", "coverageBaseAndTop"):
        num(f[k])
    tc.assertTrue(0 <= f["coverage"] <= 1 and f["noiseMad"] >= 0)
    tc.assertIsInstance(f["unplaced"], bool)
    tc.assertIsInstance(f["belowResolution"], int)
    tc.assertTrue(1 <= len(f["levels"]) <= 6)
    tc.assertEqual(f["levels"][0]["elevation"], 0.0)
    tc.assertEqual([l["elevation"] for l in f["levels"][1:]], sorted(l["elevation"] for l in f["levels"][1:]))
    for l in f["levels"]:
        tc.assertEqual(set(l), {"elevation", "mad", "area"})
        list(map(num, l.values()))
    tc.assertLessEqual(len(f["regions"]), 8)
    tc.assertEqual([r["area"] for r in f["regions"]], sorted((r["area"] for r in f["regions"]), reverse=True))
    for r in f["regions"]:
        tc.assertEqual(set(r) - {"outlineFallback", "droppedOuterArea"},
                       {"kind", "elevation", "mad", "polygon", "holes", "area", "samples", "coverage", "edges", "wallContact", "objectOverlap",
                        "floorBeneath", "reachable", "confidence"})
        tc.assertIn(r["kind"], ("raised", "pit", "tooHighForFloor"))
        tc.assertEqual(r["kind"] == "pit", r["elevation"] < 0)
        tc.assertEqual(r["kind"] == "tooHighForFloor", r["elevation"] > lv2.TOO_HIGH_M)
        if r["kind"] != "raised":
            tc.assertIn(r["confidence"], ("MEDIUM", "LOW") if r["kind"] == "pit" else ("LOW",))
        if "outlineFallback" in r:
            tc.assertIs(r["outlineFallback"], True)
        if "droppedOuterArea" in r:
            num(r["droppedOuterArea"])
            tc.assertGreater(r["droppedOuterArea"], 0)
        tc.assertIn(r["confidence"], ("HIGH", "MEDIUM", "LOW"))
        for k in ("elevation", "mad", "area", "samples", "coverage", "wallContact", "objectOverlap", "floorBeneath"):
            num(r[k])
        for k in ("coverage", "wallContact", "objectOverlap", "floorBeneath"):
            tc.assertTrue(0 <= r[k] <= 1, (k, r[k]))
        tc.assertIsInstance(r["reachable"], bool)
        poly = [tuple(p) for p in r["polygon"]]
        list(map(vec, r["polygon"]))
        tc.assertTrue(3 <= len(poly) <= 64)
        tc.assertGreater(replay.signed_area(poly), 0)           # counter-clockwise
        tc.assertTrue(lv2._is_simple(poly))
        tc.assertLessEqual(len(r["holes"]), 4)
        for h in r["holes"]:
            tc.assertTrue(3 <= len(h) <= 32)
            list(map(vec, h))
        tc.assertLessEqual(len(r["edges"]), 8)
        for e in r["edges"]:
            base_keys = {"a", "b", "rms", "observed", "riser", "toElevation", "observedLength", "inferredLength", "endKinds"}
            tc.assertTrue(base_keys <= set(e) <= base_keys | {"snapped", "snapAngleDeg", "snapShifts", "obstacleFaces", "obstacleTypes"}, set(e) ^ base_keys)
            tc.assertTrue(all(k in ("observed", "wall", "obstacle", "stopped") for k in e["endKinds"]) and len(e["endKinds"]) == 2)
            tc.assertEqual("snapped" in e, "snapAngleDeg" in e)
            tc.assertEqual("obstacleFaces" in e, "obstacleTypes" in e)
            if "obstacleFaces" in e:
                tc.assertEqual([f is not None for f in e["obstacleFaces"]], [k == "obstacle" for k in e["endKinds"]])
                tc.assertEqual([t is not None for t in e["obstacleTypes"]], [k == "obstacle" for k in e["endKinds"]])
                for face in e["obstacleFaces"]:
                    if face is not None:
                        vec(face[0]), vec(face[1])
                for t in e["obstacleTypes"]:
                    tc.assertIn(t, (None, "wall", "stairs", "column"))
            tc.assertGreaterEqual(e["inferredLength"], 0.0)
            vec(e["a"]), vec(e["b"])
            list(map(num, (e["rms"], e["observed"], e["toElevation"])))
            tc.assertIsNone(e["riser"])                          # not measured: the grid holds no near-vertical samples
            tc.assertTrue(0 <= e["observed"] <= 1)
        weights = [e["observed"] * math.dist(e["a"], e["b"]) for e in r["edges"]]
        tc.assertTrue(all(weights[i] >= weights[i + 1] * 0.75 for i in range(len(weights) - 1)), weights)    # ordered by observed x length
    tc.assertLessEqual(len(f["ramps"]), 4)
    for rp in f["ramps"]:
        tc.assertEqual(set(rp), {"polygon", "low", "high"})
        tc.assertTrue(3 <= len(rp["polygon"]) <= 32)
        num(rp["low"]), num(rp["high"])
        tc.assertLess(rp["low"], rp["high"])
    tc.assertLessEqual(len(f["unknown"]), 8)
    for u in f["unknown"]:
        tc.assertTrue(3 <= len(u) <= 32)
        list(map(vec, u))
    tc.assertLessEqual(len(f["boxChecks"]), 12)
    for b in f["boxChecks"]:
        tc.assertEqual(set(b), {"centre", "height", "observed", "elevation", "spread"})
        vec(b["centre"])
        for k in ("elevation", "spread"):
            tc.assertTrue(b[k] is None or math.isfinite(b[k]))
    text = json.dumps(block, allow_nan=False)
    tc.assertLess(len(text), 64 * 1024)


class SyntheticCases(unittest.TestCase):
    def regions(self, name, **kw):
        case, raw, block, diag = run(name, **kw)
        self.assertIsNone(diag["error"])
        check_block(self, block)
        return block["floor"]["regions"], block, diag

    def test_every_case_gives_a_well_formed_block(self):
        for name in synth.CASES:
            with self.subTest(name):
                self.regions(name)

    def test_flat_room_has_one_level_and_nothing_else(self):
        case, raw, block, diag = run("flat")
        f = block["floor"]
        self.assertEqual((len(f["levels"]), f["regions"], f["belowResolution"], f["unknown"], f["ramps"], f["unplaced"]), (1, [], 0, [], [], False))
        self.assertGreater(f["coverage"], 0.9)
        self.assertAlmostEqual(f["noiseMad"] * 1000, 5.0, delta=2.5)          # the model's 5 mm cell MAD
        self.assertAlmostEqual(f["baseOffset"], 0.0, delta=0.005)
        self.assertEqual(diag["regions"], [])

    def test_alignment_and_sampling_come_from_the_scan(self):
        _, raw, block, _ = run("salon")
        a, s = block["alignment"], block["sampling"]
        self.assertEqual((a["applied"], a["degenerate"]), ("live", False))
        self.assertAlmostEqual(a["floorY"], synth.FLOOR_Y)
        self.assertAlmostEqual(a["liveToProcessedDy"], 0.01)
        self.assertAlmostEqual(a["floorYSession"], synth.FLOOR_Y - 0.01)
        self.assertAlmostEqual(a["wallPeak"], 0.015)
        self.assertAlmostEqual(a["wallMad"], 0.008)
        self.assertAlmostEqual(a["matchedFraction"], 0.8)
        self.assertAlmostEqual(a["floorDelta"], 0.0, delta=0.01)                 # RoomPlan's floor is the base here
        self.assertEqual((s["cell"], s["stride"], s["frames"], s["segments"], s["cellCapHit"]), (0.05, 2, 150, 1, False))
        _, _, b3, _ = run("salon", segments=3)
        self.assertEqual(b3["sampling"]["segments"], 3)                                  # 1 + level["restarts"]
        old = json.loads(json.dumps(run("salon")[1]))
        del old["probe"]["level"]["restarts"]
        old["probe"]["level"]["interrupted"] = True
        self.assertEqual(replay.regions_block(old)[0]["sampling"]["segments"], 2)         # a scan without `restarts`: the boolean

    def test_an_unknown_grid_version_gives_a_clean_result(self):
        raw = json.loads(json.dumps(run("salon")[1]))
        raw["probe"]["level"]["version"] = 2
        block, diag = replay.regions_block(raw)
        check_block(self, block)
        self.assertNotIn("floor", block)
        self.assertIsNone(diag["error"])
        self.assertEqual(diag["notes"], ["unsupported grid version 2"])
        raw["probe"]["level"]["version"] = 1
        self.assertIn("floor", replay.regions_block(raw)[0])

    def test_a_fallback_outline_and_dropped_loops_are_reported_in_the_block(self):
        _, raw, _, _ = run("salon")
        old = lv2._is_simple
        lv2._is_simple = lambda poly: False                                                # force the convex-hull fallback
        try:
            block, diag = replay.regions_block(raw)
        finally:
            lv2._is_simple = old
        r = block["floor"]["regions"][0]
        self.assertIs(r["outlineFallback"], True)
        self.assertTrue(any("convex hull" in n for n in diag["notes"]))
        self.assertNotIn("outlineFallback", run("salon")[2]["floor"]["regions"][0])
        # a second outer loop (a diagonal pinch) is not drawn: only the largest is kept and the area left out is reported
        orig = lv2.contour_loops
        lv2.contour_loops = lambda *a: orig(*a) + [[(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0)]]      # 4 x 4 cells = 0.04 m2
        try:
            block = replay.regions_block(raw)[0]
        finally:
            lv2.contour_loops = orig
        r = block["floor"]["regions"][0]
        self.assertAlmostEqual(r["droppedOuterArea"], 0.04, places=4)
        self.assertAlmostEqual(r["area"], run("salon")[2]["floor"]["regions"][0]["area"], delta=0.01)

    def test_salon_raised_side_is_one_region_with_the_step_line(self):          # G2-step, G2-edge (synthetic)
        case, raw, block, _ = run("salon")
        regions, _, diag = self.regions("salon")
        self.assertEqual(len(regions), 1)
        sc = synth.score(case, block)
        self.assertTrue(sc["ok"], sc["reasons"])
        r, m = regions[0], sc["matched"][0]
        self.assertLessEqual(m["elev_err"], synth.ELEV_TOL_M)
        self.assertGreaterEqual(m["iou"], synth.IOU_MIN)
        self.assertLessEqual(m["edge_err"], synth.EDGE_TOL_M)
        self.assertEqual((r["confidence"], r["reachable"], r["holes"]), ("HIGH", True, []))
        self.assertGreaterEqual(r["wallContact"], 0.2)
        self.assertEqual((r["objectOverlap"], r["floorBeneath"]), (0.0, 0.0))
        self.assertGreater(r["coverage"], 0.9)
        self.assertAlmostEqual(r["area"], 2.0 * 3.6, delta=0.4)
        self.assertEqual(diag["regions"][0]["edgeEvidence"], ["observed"])
        self.assertEqual([e["riser"] for e in r["edges"]], [None])              # not measured: no near-vertical samples in the grid
        self.assertAlmostEqual(r["edges"][0]["toElevation"], 0.0, delta=0.01)
        self.assertGreaterEqual(r["edges"][0]["observed"], 0.7)

    def test_salon_with_a_real_diagonal_edge_and_a_lattice_aligned_one(self):
        # the diagonal must really be diagonal to the cell lattice (a line along a lattice axis has no staircase), and the plain salon
        # (x = 3.4) sits at 17 degrees to it
        self.assertGreater(synth.lattice_angle_deg(*synth.SALON_DIAG_LINE), 40)
        self.assertLess(synth.lattice_angle_deg(*synth.SALON_ALIGNED_LINE), 1)
        self.assertAlmostEqual(synth.lattice_angle_deg((3.4, 0), (3.4, 3.6)), 17.0, delta=0.01)
        for name in ("salon_diag", "salon_aligned"):
            with self.subTest(name):
                case, _, block, _ = run(name)
                sc = synth.score(case, block)
                self.assertTrue(sc["ok"], sc["reasons"])
                self.assertEqual(len(block["floor"]["regions"][0]["edges"]), 1)    # one straight piece, not a staircase of pieces

    def test_podium_island_is_medium_and_free_standing(self):
        case, _, block, _ = run("podium")
        sc = synth.score(case, block)
        self.assertTrue(sc["ok"], sc["reasons"])
        r = block["floor"]["regions"][0]
        self.assertEqual((r["confidence"], r["wallContact"]), ("MEDIUM", 0.0))   # no wall contact: never HIGH
        self.assertGreaterEqual(len(r["edges"]), 3)

    def test_sunken_centre_rebases_and_the_ring_has_a_hole(self):
        for name in ("sunken_mid", "sunken_big"):
            with self.subTest(name):
                case, _, block, _ = run(name)
                f = block["floor"]
                self.assertAlmostEqual(f["baseOffset"], -0.18, delta=0.02)           # the base is the lowest level (spec 5.5)
                self.assertAlmostEqual(block["alignment"]["floorDelta"], 0.0, delta=0.01)   # RoomPlan's floor is the ring, 0.18 m above the base
                self.assertEqual(len(f["regions"]), 1)
                r = f["regions"][0]
                self.assertEqual((r["kind"], len(r["holes"])), ("raised", 1))
                sc = synth.score(case, block)
                self.assertTrue(sc["ok"], sc["reasons"])
                self.assertEqual(f["levels"][0]["elevation"], 0.0)
                self.assertAlmostEqual(f["levels"][1]["elevation"], 0.18, delta=0.02)
                self.assertGreaterEqual(len(r["edges"]), 3)                            # the sides of the hole are edges against the lower level

    def test_pits_are_not_the_base(self):                                               # review B2
        for name, depth, conf_max in (("tub", -0.45, "MEDIUM"), ("tray", -0.10, "MEDIUM"), ("sunken_small", -0.18, "MEDIUM")):
            with self.subTest(name):
                case, _, block, diag = run(name)
                f = block["floor"]
                self.assertAlmostEqual(f["baseOffset"], 0.0, delta=0.01)                 # the dominant floor is the base
                self.assertEqual(len(f["regions"]), 1)
                r = f["regions"][0]
                self.assertEqual(r["kind"], "pit")
                self.assertAlmostEqual(r["elevation"], depth, delta=0.03)
                self.assertIn(r["confidence"], ("MEDIUM", "LOW"))                         # capped, never HIGH
                self.assertIn("pit", diag["regions"][0]["caps"])
                self.assertTrue(synth.score(case, block)["ok"], synth.score(case, block)["reasons"])
                self.assertEqual(len(f["levels"]), 2)
                self.assertLess(f["levels"][1]["elevation"], 0)

    def test_the_exact_boundary_between_a_sunken_room_section_and_a_pit(self):
        # A lower level that is not the dominant one is the base when it holds >= PIT_MIN_SHARE (30 %) of the observed floor OR
        # >= PIT_MIN_AREA_M2 (3.0 m2); otherwise it is a pit. 6.4 m2 / 33 % and 8.6 m2 / 44 % are base; 2.4 m2 / 12 %, a tub and a tray are pits.
        def kinds(name):
            f = run(name)[2]["floor"]
            return round(f["baseOffset"], 2), [r["kind"] for r in f["regions"]]
        self.assertEqual(kinds("sunken_mid"), (-0.18, ["raised"]))
        self.assertEqual(kinds("sunken_big"), (-0.18, ["raised"]))
        self.assertEqual(kinds("sunken_small"), (0.0, ["pit"]))
        old = (lv2.PIT_MIN_SHARE, lv2.PIT_MIN_AREA_M2)
        try:
            lv2.PIT_MIN_AREA_M2 = 50.0                                                   # the share alone keeps the 33 % sunken centre the base
            self.assertEqual(replay.regions_block(run("sunken_mid")[1])[0]["floor"]["regions"][0]["kind"], "raised")
            lv2.PIT_MIN_SHARE = 0.5                                                      # a 33 % patch is a pit once the share limit is 50 %
            self.assertEqual(replay.regions_block(run("sunken_mid")[1])[0]["floor"]["regions"][0]["kind"], "pit")
        finally:
            lv2.PIT_MIN_SHARE, lv2.PIT_MIN_AREA_M2 = old

    def test_two_centimetre_sill_and_a_rug_are_below_resolution(self):
        for name in ("sill", "rug"):
            with self.subTest(name):
                f = run(name)[2]["floor"]
                self.assertEqual((len(f["levels"]), f["regions"]), (1, []))
                self.assertGreaterEqual(f["belowResolution"], 1)
        self.assertEqual(run("flat")[2]["floor"]["belowResolution"], 0)
        self.assertEqual(run("salon")[2]["floor"]["belowResolution"], 0)        # a real step is not below resolution

    def test_flat_room_stays_flat_over_seeds(self):
        for seed in range(1, 9):
            f = run("flat", seed=seed)[2]["floor"]
            self.assertEqual((len(f["levels"]), f["regions"], f["belowResolution"]), (1, [], 0), seed)

    def test_furniture_is_low_with_and_without_footprints(self):                 # G2-furniture (synthetic)
        want = {"table": {"floorBeneath", "notReachable", "tooHighForFloor"},
                "table_fp": {"objectOverlap", "floorBeneath", "notReachable", "tooHighForFloor"},
                "bed": {"notReachable"}, "bed_fp": {"objectOverlap", "notReachable"}, "stool": {"seatHeight"}, "bench_fp": {"objectOverlap"},
                "sofa_fp": {"objectOverlap"}}
        for name, rules in want.items():
            with self.subTest(name):
                regions, _, diag = self.regions(name)
                self.assertEqual(len(regions), 1)
                self.assertEqual(regions[0]["confidence"], "LOW")
                self.assertEqual(set(diag["regions"][0]["lowRules"]), rules)
        self.assertGreater(self.regions("table")[0][0]["floorBeneath"], 0.5)      # the floor seen beneath the table top
        self.assertGreater(self.regions("bed_fp")[0][0]["objectOverlap"], 0.9)
        self.assertFalse(self.regions("bed")[0][0]["reachable"])

    def test_low_furniture_without_footprints_is_capped(self):                    # review B3
        # 0.45 m sofa 2.0 x 0.9 m and 0.40 m bench 1.6 x 0.5 m against a wall, no RoomPlan footprint: the grid cannot call them furniture,
        # but a region under 1 m wide touching one wall is at most MEDIUM, and nothing over 0.40 m is HIGH. With the footprint: LOW.
        for name in ("sofa", "bench"):
            with self.subTest(name):
                regions, _, diag = self.regions(name)
                self.assertEqual(len(regions), 1)
                self.assertNotEqual(regions[0]["confidence"], "HIGH")
                self.assertIn("narrow", diag["regions"][0]["caps"])
        self.assertIn("maxElevation", self.regions("sofa")[2]["regions"][0]["caps"])
        self.assertEqual(self.regions("bench_fp")[0][0]["confidence"], "LOW")

    def test_confidence_caps_and_the_owner_salon(self):
        for name in ("salon", "salon_owner", "two"):                                      # real steps, wall to wall, <= 0.40 m: HIGH stays
            with self.subTest(name):
                self.assertEqual(self.regions(name)[0][0]["confidence"], "HIGH")
        regions, _, diag = self.regions("platform45")                                       # a real 0.45 m step is never HIGH
        self.assertEqual((regions[0]["kind"], regions[0]["confidence"]), ("raised", "MEDIUM"))
        self.assertEqual(diag["regions"][0]["caps"], ["maxElevation"])
        regions, _, diag = self.regions("counter")                                          # an L-shaped 0.90 m counter
        self.assertEqual([(r["kind"], r["confidence"]) for r in regions], [("tooHighForFloor", "LOW")])
        self.assertIn("tooHighForFloor", diag["regions"][0]["lowRules"])
        regions, _, _ = self.regions("table")
        self.assertEqual((regions[0]["kind"], regions[0]["confidence"]), ("tooHighForFloor", "LOW"))

    def test_stair_treads_of_a_normal_flight_are_not_floor_levels(self):
        case, _, block, diag = run("stairs")
        f = block["floor"]
        self.assertEqual((len(f["levels"]), f["regions"]), (1, []))              # 0.25 x 0.9 m = 0.225 m2 < 0.25 m2: no level, no region

    def test_the_narrow_flight_margin_rests_on_the_mixed_cell_weighting(self):
        # 0.25 m going: width 0.9 and 1.0 stay under 0.25 m2 of treads and are rejected, 1.2 clears it and surfaces. With the spec's literal
        # "cells hold" (MIXED_CELL_AREA 1.0) the edge cells of a tread count in full and the 0.9 m flight already surfaces: a deviation.
        def regions(width, weight=None):
            old = lv2.MIXED_CELL_AREA
            lv2.MIXED_CELL_AREA = old if weight is None else weight
            try:
                case = synth.case_stairs(width=width, going=0.25)
                return replay.regions_block(synth.build_scan(case, synth.Noise(), 1))[0]["floor"]["regions"]
            finally:
                lv2.MIXED_CELL_AREA = old
        self.assertEqual(regions(0.9), [])
        self.assertEqual(regions(1.0), [])
        self.assertGreaterEqual(len(regions(1.2)), 3)
        self.assertGreaterEqual(len(regions(0.9, 1.0)), 1)

    def test_a_stair_run_is_low_and_left_for_lv6(self):                            # review B3: _stair_run is a rule now
        for name in ("stairs_wide", "stairs_11"):
            with self.subTest(name):
                regions, _, diag = self.regions(name)
                self.assertGreaterEqual(len(regions), 4)
                self.assertEqual({r["confidence"] for r in regions}, {"LOW"})
                self.assertTrue(all("stairRun" in d["lowRules"] and d["stairLike"] for d in diag["regions"]))
        # a platform and a step beside it are not a run (two regions, large)
        self.assertEqual({"stairRun" in d["lowRules"] for d in self.regions("two")[2]["regions"]}, {False})

    def test_unobserved_patches_become_unknown_polygons_and_small_holes_are_filled(self):
        case, _, block, _ = run("patches")
        f = block["floor"]
        self.assertTrue(synth.score(case, block)["ok"])
        self.assertEqual(len(f["unknown"]), 1)                                     # the 0.8 m2 patch in the base; the 0.16 m2 one is below 0.5 m2
        poly = [tuple(p) for p in f["unknown"][0]]
        self.assertAlmostEqual(abs(replay.signed_area(poly)), 0.8, delta=0.25)
        self.assertEqual(f["regions"][0]["holes"], [])                             # the unobserved 0.16 m2 hole on the platform is filled
        self.assertLess(f["coverage"], run("salon")[2]["floor"]["coverage"])

    def test_edge_evidence_observed_inferred_and_no_edge_against_the_unseen(self):
        self.assertEqual(self.regions("salon")[2]["regions"][0]["edgeEvidence"], ["observed"])
        # a boundary is an edge only against an OBSERVED lower cell: a platform ending at an unobserved patch has none there (review B1a)
        regions, _, diag = self.regions("blind_full")
        self.assertEqual((regions[0]["edges"], diag["regions"][0]["edgeEvidence"]), ([], []))
        self.assertEqual(len(self.regions("thin")[0][0]["edges"]), 1)                    # only the side that borders the seen base
        # the 0.6 m unobserved strip on the step line is carried by `observed` of ONE merged edge (review B1b)
        regions, _, diag = self.regions("strip")
        self.assertEqual(len(regions[0]["edges"]), 1)
        self.assertTrue(0.3 <= regions[0]["edges"][0]["observed"] < 0.95, regions[0]["edges"][0]["observed"])
        self.assertAlmostEqual(math.dist(regions[0]["edges"][0]["a"], regions[0]["edges"][0]["b"]), synth.ROOM_D, delta=0.15)
        self.assertEqual(self.regions("blind_part")[2]["regions"][0]["edgeEvidence"], ["observed"])

    def test_an_edge_observed_on_less_than_the_minimum_is_dropped_unless_it_is_the_only_one(self):
        _, raw, _, _ = run("salon")
        old = lv2.EDGE_MIN_OBSERVED
        lv2.EDGE_MIN_OBSERVED = 1.01
        try:
            block, diag = replay.regions_block(raw)
        finally:
            lv2.EDGE_MIN_OBSERVED = old
        self.assertEqual(len(block["floor"]["regions"][0]["edges"]), 1)                  # kept ...
        self.assertEqual(diag["regions"][0]["edgeFlags"], ["onlyEdgeBelowObservedMinimum"])   # ... and flagged
        self.assertEqual(run("salon")[3]["regions"][0]["edgeFlags"], [])

    def test_edge_clutter_and_weak_edges_fail_the_scorer(self):
        case, _, block, _ = run("salon")
        self.assertTrue(synth.score(case, block)["ok"])
        extra = json.loads(json.dumps(block))
        extra["floor"]["regions"][0]["edges"].append(dict(extra["floor"]["regions"][0]["edges"][0], observed=0.9))
        sc = synth.score(case, extra)
        self.assertEqual((sc["ok"], sc["edge_clutter"]), (False, 1))
        weak = json.loads(json.dumps(block))
        weak["floor"]["regions"][0]["edges"][0]["observed"] = 0.2
        self.assertIn("edge observed 0.20", synth.score(case, weak)["reasons"])

    def test_edges_stay_clean_under_dropout_noise_rotation_and_correlated_noise(self):   # review B1: acceptance at 8 mm
        for name in ("salon", "salon_drop15", "salon_drop30", "strip", "strip_drop15", "rot33", "rot33_drop15", "lroom", "salon_corr",
                     "salon_smear", "podium", "two", "sunken_mid", "table_shadow"):
            for seed in (1, 2):
                with self.subTest("%s seed %d" % (name, seed)):
                    case, noise = synth.scenario(name)
                    block = replay.regions_block(synth.build_scan(case, noise, seed))[0]
                    check_block(self, block)
                    sc = synth.score(case, block)
                    self.assertTrue(sc["ok"], sc["reasons"])
                    self.assertEqual(sc["edge_clutter"], 0)

    def test_confidence_paths(self):
        self.assertEqual(self.regions("salon")[0][0]["confidence"], "HIGH")
        self.assertEqual(self.regions("podium")[0][0]["confidence"], "MEDIUM")
        regions, _, diag = self.regions("blind_full")                              # lower side unseen: not reachable
        self.assertEqual((regions[0]["confidence"], diag["regions"][0]["lowRules"]), ("LOW", ["notReachable"]))
        # coverage < 0.5: heavy dropout leaves the platform polygon mostly bridged / filled cells
        regions, _, diag = self.regions("salon", noise=synth.Noise(dropout=0.62))
        self.assertTrue(regions and regions[0]["coverage"] < 0.5, regions and regions[0]["coverage"])
        self.assertIn("coverage", diag["regions"][0]["lowRules"])
        self.assertEqual(regions[0]["confidence"], "LOW")

    def test_a_ramp_is_reported_and_not_offered_as_a_step(self):
        case, _, block, _ = run("ramp")
        f = block["floor"]
        self.assertEqual(len(f["ramps"]), 1)
        rp = f["ramps"][0]
        self.assertAlmostEqual(rp["low"], 0.0, delta=0.03)
        self.assertAlmostEqual(rp["high"], 0.15, delta=0.03)
        self.assertEqual(len(f["regions"]), 1)
        self.assertTrue(f["regions"][0]["reachable"])
        self.assertTrue(synth.score(case, block)["ok"])
        for e in f["regions"][0]["edges"]:                                          # no edge along the ramp side (x = 2.4..3.6)
            self.assertFalse(all(2.5 < p[0] < 3.5 for p in (e["a"], e["b"])), e)

    def test_two_platforms_of_different_heights(self):
        case, _, block, _ = run("two")
        self.assertTrue(synth.score(case, block)["ok"], synth.score(case, block)["reasons"])
        f = block["floor"]
        self.assertEqual(len(f["regions"]), 2)
        self.assertAlmostEqual(f["regions"][0]["elevation"], 0.30, delta=0.03)       # largest first
        self.assertAlmostEqual(f["regions"][1]["elevation"], 0.15, delta=0.03)
        self.assertEqual(len(f["levels"]), 3)

    def test_poor_fit_reports_levels_without_regions(self):
        _, _, block, diag = run("poor_fit")
        f = block["floor"]
        self.assertEqual(block["alignment"]["applied"], "none")
        self.assertTrue(f["unplaced"])
        self.assertEqual((f["regions"], f["unknown"], f["boxChecks"], f["ramps"]), ([], [], [], []))
        self.assertEqual(len(f["levels"]), 2)
        self.assertAlmostEqual(f["levels"][1]["elevation"], 0.30, delta=0.03)      # heights do not need the horizontal fit
        # a measured fit over G-R's limits is not applied either
        _, _, bad, _ = run("salon", fit_peak_cm=5.0)
        self.assertEqual((bad["alignment"]["applied"], bad["floor"]["unplaced"], bad["floor"]["regions"]), ("none", True, []))
        self.assertAlmostEqual(bad["alignment"]["wallPeak"], 0.05)

    def test_refine_selects_the_refined_fit(self):
        _, _, block, _ = run("salon", refine=True)
        self.assertEqual(block["alignment"]["applied"], "processed")
        self.assertAlmostEqual(block["alignment"]["wallPeak"], 0.009)             # registration.processed.after
        self.assertEqual(len(block["floor"]["regions"]), 1)

    def test_without_a_floor_polygon_only_levels(self):
        raw = json.loads(json.dumps(run("salon")[1]))
        raw["floors"] = []
        block, diag = replay.regions_block(raw)
        check_block(self, block)
        self.assertTrue(block["floor"]["unplaced"])
        self.assertEqual(block["floor"]["regions"], [])
        self.assertEqual(len(block["floor"]["levels"]), 2)

    def test_the_largest_floor_polygon_is_used(self):
        raw = json.loads(json.dumps(run("salon")[1]))
        raw["floors"].insert(0, synth._floor([(0, 0), (1, 0), (1, 1), (0, 1)]))
        poly = replay.scan_floor_polygon(raw)
        self.assertAlmostEqual(abs(replay.signed_area(poly)), synth.ROOM_W * synth.ROOM_D, places=6)
        self.assertEqual(len(replay.regions_block(raw)[0]["floor"]["regions"]), 1)

    def test_box_checks_for_low_stairs_boxes(self):
        case, _, block, _ = run("box")
        checks = block["floor"]["boxChecks"]
        self.assertEqual(len(checks), 1)
        b = checks[0]
        self.assertAlmostEqual(b["centre"][0], 2.5, delta=0.01)
        self.assertAlmostEqual(b["centre"][1], 1.5, delta=0.01)
        self.assertEqual(b["height"], 0.3)
        self.assertGreater(b["observed"], 0.9)
        self.assertAlmostEqual(b["elevation"], 0.0, delta=0.02)                   # flat floor under the box: the box is vetoed by the depth
        self.assertLess(b["spread"], 0.01)
        _, _, tall, _ = run("stairs")                                              # a 1.36 m stairs box is not checked
        self.assertEqual(tall["floor"]["boxChecks"], [])

    def test_a_drifted_second_pass_and_a_tilted_plane_still_find_the_step(self):
        for noise in (synth.Noise(drift_mm=20.0), synth.Noise(drift_mm=40.0), synth.Noise(tilt_mm_per_m=3.0)):
            with self.subTest(noise):
                case, _, block, _ = run("salon", noise=noise)
                sc = synth.score(case, block)
                self.assertTrue(sc["ok"], sc["reasons"])

    def test_deterministic_for_one_seed_and_different_across_seeds(self):
        case = synth.CASES["salon"]()
        out = []
        for seed in (4, 4, 5):
            raw = synth.build_scan(case, synth.Noise(), seed)
            out.append((json.dumps(raw, sort_keys=True), json.dumps(replay.regions_block(raw)[0], sort_keys=True)))
        self.assertEqual(out[0], out[1])
        self.assertNotEqual(out[0][0], out[2][0])
        self.assertEqual(len(json.loads(out[2][1])["floor"]["regions"]), 1)


class GeneratorRealism(unittest.TestCase):
    """The generator's extra models (review N7): correlated noise, riser smear, shadows, an L room, a room at an arbitrary lattice yaw."""

    def lag1(self, noise):
        _, raw, _, _ = run("flat", noise=noise)
        g = raw["probe"]["level"]["grid"]
        cell = {(i, j): m for i, j, m, c in zip(g["ix"], g["iz"], g["upMedianMm"], g["upCount"]) if c >= 3}
        pairs = [(m, cell[(i + 1, j)]) for (i, j), m in cell.items() if (i + 1, j) in cell]
        mean = sum(a for a, _ in pairs) / len(pairs)
        va = sum((a - mean) ** 2 for a, _ in pairs)
        return sum((a - mean) * (b - mean) for a, b in pairs) / va

    def test_correlated_noise_is_correlated_and_white_noise_is_not(self):
        self.assertLess(abs(self.lag1(synth.Noise(cell_mad_mm=8.0))), 0.15)
        self.assertGreater(self.lag1(synth.Noise(cell_mad_mm=3.0, corr_amp_mm=12.0)), 0.5)

    def test_riser_smear_puts_heights_between_the_levels(self):
        def between(noise):
            g = run("salon", noise=noise)[1]["probe"]["level"]["grid"]
            return sum(1 for m, c in zip(g["upMedianMm"], g["upCount"]) if c >= 3 and 60 < m < 240)
        self.assertGreater(between(synth.Noise(smear=0.3)), between(synth.Noise()))

    def test_rooms_at_arbitrary_yaw_and_an_l_room(self):
        case = synth.CASES["rot33"]()
        self.assertEqual(case.yaw_deg, 12.0)
        self.assertAlmostEqual(abs(replay.signed_area(case.polygon)), 5.4 * 3.8, places=6)
        self.assertGreater(synth.lattice_angle_deg(case.polygon[0], case.polygon[1]), 15)      # no wall along a lattice axis
        l_room = synth.CASES["lroom"]()
        self.assertAlmostEqual(abs(replay.signed_area(l_room.polygon)), 6.0 * 4.5 - 2.8 * 2.3, places=6)
        self.assertEqual(len(run("lroom")[2]["floor"]["regions"]), 1)

    def test_a_shadow_behind_furniture_leaves_unobserved_cells(self):
        _, raw, _, _ = run("table_shadow")
        self.assertLess(run("table_shadow")[2]["floor"]["coverage"], run("salon")[2]["floor"]["coverage"])


class Rev4FirstRealScan(unittest.TestCase):
    """Rev 4 (first real scan, 2026-11-16): the alignment gate on per-wall aggregates, the step edge through a riser band, the coverage
    definition. Every number here is a seeded model or a made-up aggregate; nothing is copied from a scan."""

    @staticmethod
    def wall(i, matched, peak, mad=1.0):
        return {"id": i, "matched": matched, "peakCm": peak, "madCm": mad}

    GEO = {0: ((0.0, 0.0), (4.0, 0.0)), 1: ((0.5, 1.3), (3.5, 1.3)), 2: ((0.0, 5.0), (4.0, 5.0)), 3: ((0.0, 0.0), (0.0, 5.0)), 4: ((0.0, 2.0), (0.0, 4.0))}

    def test_a_parallel_wall_alias_is_an_outlier_and_the_partner_is_information(self):
        # w0's cluster sits 1.28 m off: w1's surface (1.3 m away, overlapping). The consensus of w1, w2, w3 carries the fit.
        good = [self.wall(1, 900, 0.5), self.wall(2, 3000, -1.0), self.wall(3, 2500, 1.5)]
        g = lv2.alignment_gate([self.wall(0, 1500, 128.0)] + good, self.GEO)
        self.assertTrue(g["passed"], g["failed"])
        self.assertEqual([(e["id"], e["reason"], e["partner"]) for e in g["excluded"]], [(0, "outlier", 1)])
        self.assertEqual(g["used"], [1, 2, 3])
        self.assertAlmostEqual(g["normalSpan"], 90.0, delta=0.1)
        # with no wall near the cluster it is the same outlier, no partner: the decision never depended on one
        g = lv2.alignment_gate([self.wall(0, 1500, 128.0 + 100 * lv2.ALIGN_ALIAS_TOL_M + 40)] + good, self.GEO)
        self.assertTrue(g["passed"])
        self.assertEqual([(e["id"], e["reason"], e["partner"]) for e in g["excluded"]], [(0, "outlier", None)])

    def test_a_consistent_offset_from_a_non_wall_surface_is_an_outlier(self):
        # a cabinet face 31 cm in front of w4: 2429 points, MAD 0.7 cm, not 0.5 m, no parallel wall there
        walls = [self.wall(0, 1300, 1.0), self.wall(1, 900, -2.0), self.wall(3, 2500, 1.5), self.wall(4, 2429, -31.0, 0.7)]
        g = lv2.alignment_gate(walls, self.GEO)
        self.assertEqual([(e["id"], e["reason"], e["partner"]) for e in g["excluded"]], [(4, "outlier", None)])
        self.assertTrue(g["passed"], g["failed"])
        self.assertAlmostEqual(g["share"], 4700 / 7129, places=3)

    def test_too_few_inliers_or_a_wide_median_or_parallel_only_inliers_refuse(self):
        good = [self.wall(1, 900, 0.5), self.wall(2, 3000, -1.0), self.wall(3, 2500, 1.5)]
        g = lv2.alignment_gate([self.wall(0, 9000, 40.0)] + good, self.GEO)               # the outlier holds the majority of the points
        self.assertFalse(g["passed"])
        self.assertEqual(g["failed"], ["inlier share"])
        g = lv2.alignment_gate([self.wall(0, 300, 4.5), self.wall(2, 2000, 4.5), self.wall(3, 2000, 4.5)], self.GEO)
        self.assertEqual(g["failed"], ["median peak"])                                    # inliers (<= 5 cm) but a median over 3 cm
        g = lv2.alignment_gate([self.wall(0, 2000, 1.0), self.wall(2, 3000, -1.0), self.wall(3, 400, 80.0)], self.GEO)   # w0, w2 parallel; w3 an outlier
        self.assertEqual(g["failed"], ["normal span"])
        self.assertEqual(g["normalSpan"], 0.0)
        g = lv2.alignment_gate([self.wall(0, 2000, 1.0), self.wall(2, 3000, -1.0)], None, normal_span=89.0)    # no geometry: the fit's own span
        self.assertTrue(g["passed"])
        self.assertIn("normal span", lv2.alignment_gate([self.wall(0, 2000, 1.0)], None, normal_span=10.0)["failed"])
        self.assertIn("matched fraction", lv2.alignment_gate(good, self.GEO, matched_fraction=0.3)["failed"])
        self.assertFalse(lv2.alignment_gate("x", None)["passed"])                         # garbage never raises

    def test_small_and_unmeasured_walls_do_not_vote_and_are_reported(self):
        walls = [self.wall(0, 199, 1.0), self.wall(1, 4000, 2.0), {"id": 2, "matched": 500, "peakCm": None, "madCm": 1.0}, self.wall(3, 800, 1.0)]
        g = lv2.alignment_gate(walls, self.GEO)
        self.assertEqual([(e["id"], e["reason"]) for e in g["excluded"]], [(0, "small"), (2, "unmeasured")])
        self.assertEqual(g["used"], [1, 3])
        self.assertAlmostEqual(g["share"], 4800 / 5499, places=3)

    def test_the_registration_prefers_a_passing_processed_candidate_else_the_larger_inlier_share(self):
        _, raw, _, _ = run("salon")
        raw = json.loads(json.dumps(raw))
        reg = raw["probe"]["level"]["registration"]
        reg["live"]["normalSpanDeg"] = reg["processed"]["normalSpanDeg"] = 89
        wf = lambda peaks, n=400, frac=0.7: {"matched": len(peaks) * n, "matchedFraction": frac, "rmsCm": 2.0,
                                             "walls": [{"id": i, "matched": n, "matchedFraction": 0.8, "peakCm": p, "madCm": 1.0} for i, p in enumerate(peaks)]}
        reg["processed"]["before"] = wf([36.0] * 4)          # the app's fit is 36 cm off against the processed walls ...
        reg["processed"]["after"] = wf([1.0, 1.0, 1.0, 40.0])   # ... the refit has one bad wall (3 of 4 inliers)
        reg["live"]["after"] = wf([1.5, 1.0, 1.0, 1.0, 1.0, 130.0], frac=0.7)
        block, _ = replay.regions_block(raw)
        a = block["alignment"]
        # Rev 8: the depth-refined candidate passes (3 of 4 inliers, 0.75 >= 0.60) and is the frame the consumer cuts in: it wins although live.after has the larger share (5/6)
        self.assertEqual((a["applied"], a["evidence"], a["wallsUsed"]), ("processed", "processed.after", 3))
        self.assertEqual([(c["evidence"], c["passed"]) for c in a["candidates"]], [("processed.before", False), ("live.after", True), ("processed.after", True)])
        self.assertAlmostEqual(a["candidates"][1]["share"], 5 / 6, places=3)
        self.assertAlmostEqual(a["candidates"][2]["share"], 0.75, places=3)
        self.assertAlmostEqual(a["pointShare"], 0.75, places=3)
        self.assertAlmostEqual(a["normalSpan"], 90.0)
        self.assertFalse(block["floor"]["unplaced"])
        for refine, ev in ((False, "processed.before"), (True, "processed.after")):
            b, _ = replay.regions_block(raw, refine)
            self.assertEqual((b["alignment"]["applied"], b["floor"]["unplaced"]) if ev == "processed.before" else b["alignment"]["applied"],
                             ("none", True) if ev == "processed.before" else "processed")      # B: 3 of 4 inliers pass on its own
        check_block(self, block)
        reg["live"]["after"] = wf([1.5, 1.0, 130.0, 130.0, 130.0, 130.0])
        reg["processed"]["after"] = wf([1.0, 40.0, 40.0, 40.0])
        c, _ = replay.regions_block(raw)
        self.assertEqual((c["alignment"]["applied"], c["floor"]["unplaced"]), ("none", True))
        check_block(self, c)
        # processed fails (1 of 4) while live.after passes (5/6 inliers): live is chosen, and the passed flags say so
        reg["live"]["after"] = wf([1.5, 1.0, 1.0, 1.0, 1.0, 130.0])
        d, _ = replay.regions_block(raw)
        self.assertEqual((d["alignment"]["applied"], d["alignment"]["evidence"]), ("live", "live.after"))
        self.assertEqual([c["passed"] for c in d["alignment"]["candidates"]], [False, True, False])
        check_block(self, d)

    def test_a_long_step_through_a_riser_band_is_one_edge(self):
        truth = synth.STEP_BAND_LINE
        tl = math.hypot(truth[1][0] - truth[0][0], truth[1][1] - truth[0][1])
        for seed in (1, 2, 3, 4):
            case = synth.CASES["step_band"]()
            raw = synth.build_scan(case, synth.Noise(cell_mad_mm=8.0, smear=0.15), seed)
            block, _ = replay.regions_block(raw, False)
            regions = block["floor"]["regions"]
            self.assertEqual(len(regions), 1, seed)
            edges = regions[0]["edges"]
            self.assertEqual(len(edges), 1, (seed, edges))
            e = edges[0]
            length = math.hypot(e["b"][0] - e["a"][0], e["b"][1] - e["a"][1])
            ang = math.degrees(math.atan2(e["b"][1] - e["a"][1], e["b"][0] - e["a"][0])) % 180
            self.assertGreaterEqual(length, 0.9 * tl, (seed, length))
            self.assertAlmostEqual(ang, synth.STEP_BAND_ANGLE_DEG + 22.0, delta=3.0)      # 56 degrees to x: 34 degrees off the room's z axis
            self.assertGreaterEqual(e["observed"], 0.9)
            self.assertEqual(regions[0]["confidence"], "HIGH")
            sc = synth.score(case, block)
            self.assertTrue(sc["ok"], sc["reasons"])

    def test_the_old_edge_rules_fragment_the_same_step(self):
        # the pre-Rev-4 constants (sharp-boundary assumptions) on the same seeded case: shorter edges, lower `observed`, a lower confidence
        saved = (lv2.EDGE_SHADOW_CELLS, lv2.EDGE_INLIER_M, lv2.EDGE_COVER_M, lv2.EDGE_BAND_DUP_M, lv2.EDGE_EXT_MAX_M, lv2.EDGE_MERGE_GAP_M)
        truth = synth.STEP_BAND_LINE
        tl = math.hypot(truth[1][0] - truth[0][0], truth[1][1] - truth[0][1])
        try:
            lv2.EDGE_SHADOW_CELLS, lv2.EDGE_INLIER_M, lv2.EDGE_COVER_M, lv2.EDGE_BAND_DUP_M = 0, 0.04, 0.05, 0.0
            lv2.EDGE_EXT_MAX_M = lv2.EDGE_MERGE_GAP_M = 0.0      # Rev 6 would complete and merge the pieces to the walls: off for this comparison
            worst = []
            for seed in (1, 2, 4):
                raw = synth.build_scan(synth.CASES["step_band"](), synth.Noise(cell_mad_mm=8.0, smear=0.15), seed)
                r = replay.regions_block(raw, False)[0]["floor"]["regions"][0]
                es = r["edges"]
                worst.append((max((math.hypot(e["b"][0] - e["a"][0], e["b"][1] - e["a"][1]) for e in es), default=0.0) / tl,
                              max((e["observed"] for e in es), default=0.0)))
            self.assertTrue(any(l < 0.9 for l, _ in worst) and all(o < 0.9 for _, o in worst), worst)
        finally:
            lv2.EDGE_SHADOW_CELLS, lv2.EDGE_INLIER_M, lv2.EDGE_COVER_M, lv2.EDGE_BAND_DUP_M, lv2.EDGE_EXT_MAX_M, lv2.EDGE_MERGE_GAP_M = saved

    def test_coverage_counts_floor_levels_and_not_furniture(self):
        f = run("salon")[2]["floor"]
        self.assertEqual(f["coverage"], f["coverageBaseAndTop"])                          # one offered level: the two definitions agree
        self.assertGreater(f["coverage"], 0.9)
        two = run("two")[2]["floor"]                                                       # a second, lower platform (15 cm) is a floor level too
        self.assertGreater(two["coverage"], two["coverageBaseAndTop"])
        self.assertTrue(all(r["confidence"] != "LOW" for r in two["regions"]))
        sofa = run("sofa_fp")[2]["floor"]                                                   # a sofa seat is a LOW region: not floor
        self.assertTrue(all(r["confidence"] == "LOW" for r in sofa["regions"]))
        self.assertEqual(sofa["coverage"], sofa["coverageBaseAndTop"])
        self.assertLess(sofa["coverage"], run("flat")[2]["floor"]["coverage"])
        raw = run("salon")[1]
        diag = replay.regions_block(raw)[1]
        self.assertGreaterEqual(diag["coverage_any_usable"], f["coverage"])


class Rev6EdgeExtension(unittest.TestCase):
    """Rev 6: a straight step edge is completed up to the walls it runs into (inferred), stopped by observed contradicting cells."""

    def run_case(self, name, seed=1, mad=8.0, max_ext=None):
        old = lv2.EDGE_EXT_MAX_M
        try:
            if max_ext is not None:
                lv2.EDGE_EXT_MAX_M = max_ext
            raw = synth.build_scan(synth.CASES[name](), synth.Noise(cell_mad_mm=mad), seed)
            return synth.CASES[name](), replay.regions_block(raw, False)
        finally:
            lv2.EDGE_EXT_MAX_M = old

    def main_edge(self, block):
        r = block["floor"]["regions"][0]
        return r, r["edges"][0]

    def test_a_step_seen_in_the_middle_runs_on_to_both_walls(self):
        for seed in (1, 2, 3):
            case, (block, diag) = self.run_case("step_hidden", seed)
            r, e = self.main_edge(block)
            self.assertEqual(e["endKinds"], ["wall", "wall"], (seed, e))
            self.assertAlmostEqual(math.dist(e["a"], e["b"]), synth.ROOM_D, delta=0.12)
            self.assertAlmostEqual(e["observedLength"], 1.6, delta=0.15)
            self.assertAlmostEqual(e["inferredLength"], synth.ROOM_D - 1.6, delta=0.15)
            self.assertAlmostEqual(e["observed"], e["observedLength"] / math.dist(e["a"], e["b"]), delta=0.01)    # recomputed over the full length
            self.assertLess(e["observed"], 0.5)
            self.assertIn(r["confidence"], ("MEDIUM", "LOW"))        # walls at both ends but under half of it seen: a HIGH region does not stay HIGH
            before = diag["regions"][0]["edgeExtension"]
            self.assertGreater(before["areaAfter"], before["areaBefore"] + 0.3)                              # the outline follows the extended line
            iou = synth.raster_scores(r, case.truth[0]["inside"])[0]
            self.assertGreaterEqual(iou, 0.85)
            for q in (e["a"], e["b"]):
                self.assertAlmostEqual(q[0], 3.4, delta=0.1)
        _, (b0, _) = self.run_case("step_hidden", 1, max_ext=0.0)       # without the extension: the seen part only, nothing inferred
        e0 = b0["floor"]["regions"][0]["edges"][0]
        self.assertEqual((e0["inferredLength"], e0["endKinds"]), (0.0, ["observed", "observed"]))
        self.assertAlmostEqual(math.dist(e0["a"], e0["b"]), 1.6, delta=0.15)

    def test_an_extended_edge_with_both_walls_and_half_seen_keeps_its_confidence(self):
        _, (block, _) = self.run_case("step_hidden_short")
        r, e = self.main_edge(block)
        self.assertEqual(e["endKinds"], ["wall", "wall"])
        self.assertGreaterEqual(e["observed"], 0.5)
        _, (b0, _) = self.run_case("step_hidden_short", max_ext=0.0)
        self.assertEqual(r["confidence"], b0["floor"]["regions"][0]["confidence"])
        self.assertEqual(r["confidence"], "HIGH")

    def test_observed_same_level_floor_stops_the_extension(self):
        for seed in (1, 2):
            _, (block, _) = self.run_case("step_stopped", seed)
            r, e = self.main_edge(block)
            self.assertEqual(sorted(e["endKinds"]), ["stopped", "wall"], (seed, e))
            self.assertAlmostEqual(math.dist(e["a"], e["b"]), 2.8, delta=0.15)     # to the wall at z = 0, not on past the free end at z = 2.8
            self.assertAlmostEqual(e["inferredLength"], 0.4, delta=0.15)
            self.assertLessEqual(max(q[1] for q in (e["a"], e["b"])), 2.8 + 0.12)

    def test_a_bent_step_is_not_extended_across_the_bend(self):
        _, (block, _) = self.run_case("step_bent")
        for r in block["floor"]["regions"]:
            for e in r["edges"]:
                self.assertLessEqual(e["inferredLength"], 0.12, e)
        r, e = self.main_edge(block)
        self.assertAlmostEqual(math.dist(e["a"], e["b"]), 2.4, delta=0.2)          # the 2.4 m leg stays as long as it is

    def test_a_step_ending_in_free_space_is_not_extended(self):
        for name in ("podium_far", "podium"):
            _, (block, _) = self.run_case(name)
            for e in block["floor"]["regions"][0]["edges"]:
                self.assertLessEqual(e["inferredLength"], 0.12, (name, e))
                self.assertNotIn("wall", [k for k, q in zip(e["endKinds"], (0, 1)) if e["inferredLength"] > 0.05])
        self.assertEqual(self.run_case("podium_far")[1][0]["floor"]["regions"][0]["edges"][0]["endKinds"], ["observed", "observed"])

    def test_an_intermediate_tread_next_to_the_line_does_not_stop_the_extension(self):
        _, (block, _) = self.run_case("step_tread")
        r, e = self.main_edge(block)
        self.assertAlmostEqual(r["elevation"], 0.30, delta=0.03)
        self.assertEqual(e["endKinds"], ["wall", "wall"], e)
        self.assertAlmostEqual(math.dist(e["a"], e["b"]), synth.ROOM_D, delta=0.15)

    def test_the_wall_must_be_within_the_maximum(self):
        _, (block, _) = self.run_case("step_hidden", max_ext=0.8)         # the walls are 1.0 m away
        e = self.main_edge(block)[1]
        self.assertEqual((e["inferredLength"], e["endKinds"]), (0.0, ["observed", "observed"]))

    def test_a_flat_room_and_plain_steps_get_nothing_inferred(self):
        _, (block, _) = self.run_case("flat")
        self.assertEqual(block["floor"]["regions"], [])
        for name in ("salon", "salon_diag", "rot33", "step_band"):
            case, (block, _) = self.run_case(name)
            for r in block["floor"]["regions"]:
                for e in r["edges"]:
                    self.assertLessEqual(e["inferredLength"], 0.35, (name, e))        # wall to wall already: at most the pin reach

    def test_never_raised_by_extension_alone(self):
        rank = {"LOW": 0, "MEDIUM": 1, "HIGH": 2}
        for name in ("step_hidden", "step_hidden_short", "step_stopped", "step_bent", "step_tread", "salon_owner", "strip", "table_shadow"):
            for seed in (1, 2):
                _, (on, _) = self.run_case(name, seed)
                _, (off, _) = self.run_case(name, seed, max_ext=0.0)
                for a, b in zip(on["floor"]["regions"], off["floor"]["regions"]):
                    self.assertLessEqual(rank[a["confidence"]], rank[b["confidence"]], (name, seed))


class Rev8ObstacleEnds(unittest.TestCase):
    """Rev 8: a main edge snaps to the straight line of an obstacle face first and then ends on an obstacle (interior wall stub, stairs box, column);
    synthetic described rooms (lv2_synth `_snap_case`), no scan. Tread boxes, vetoed / flat-floor boxes, `suggested` objects, short stubs and furniture
    are never obstacles."""

    def go(self, name, seed=1, consts=None, mutate=None):
        """(block, diag) of a case; `consts` temporarily overrides module constants; `mutate(objects)` edits the extractor's objects (flags)."""
        old = {k: getattr(lv2, k) for k in (consts or {})}
        orig = lv2.extract
        try:
            for k, v in (consts or {}).items():
                setattr(lv2, k, v)
            if mutate:
                def patched(cells, cell, xf, poly, walls, objects, align, sampling):
                    objects = [dict(o) for o in objects]
                    mutate(objects)
                    return orig(cells, cell, xf, poly, walls, objects, align, sampling)
                lv2.extract = patched
            raw = synth.build_scan(synth.CASES[name](), synth.Noise(cell_mad_mm=8.0), seed)
            block, diag = replay.regions_block(raw, False)
        finally:
            lv2.extract = orig
            for k, v in old.items():
                setattr(lv2, k, v)
        self.assertIsNone(diag["error"])
        check_block(self, block)
        return block, diag

    def main(self, name, seed=1, **kw):
        block, diag = self.go(name, seed, **kw)
        r = block["floor"]["regions"][0]
        e = r["edges"][0]
        return r, e, diag

    @staticmethod
    def ends(e):
        """[(z of the end, kind, face, type)] ordered south to north in z (the lower z first = the north end)."""
        rows = [(e["a"][1], e["endKinds"][0], (e.get("obstacleFaces") or [None, None])[0], (e.get("obstacleTypes") or [None, None])[0]),
                (e["b"][1], e["endKinds"][1], (e.get("obstacleFaces") or [None, None])[1], (e.get("obstacleTypes") or [None, None])[1])]
        return sorted(rows, key=lambda r: r[0])

    def test_l1_like_the_edge_snaps_and_ends_on_the_wall_stub_not_the_tread_box(self):
        for seed in (1, 2, 3):
            r, e, diag = self.main("stub_edge", seed)
            self.assertTrue(e["snapped"], seed)
            self.assertAlmostEqual(e["snapAngleDeg"], 11.0, delta=1.0)
            self.assertEqual(len(e["snapShifts"]), 2)
            for q in (e["a"], e["b"]):
                self.assertAlmostEqual(q[0], 4.4, delta=0.02)               # the stub's line
            north, south = self.ends(e)
            self.assertEqual((north[1], north[3], south[1]), ("obstacle", "wall", "wall"), e)
            self.assertAlmostEqual(north[0], 0.8, delta=0.03)               # the stub's near end, not the tread box's face (z 1.6)
            self.assertEqual([[round(x, 3) for x in p] for p in north[2]], [[4.4, 0.0], [4.4, 0.8]])
            self.assertAlmostEqual(south[0], synth.ROOM_D, delta=0.03)
            self.assertAlmostEqual(math.dist(e["a"], e["b"]), 2.8, delta=0.06)
            self.assertAlmostEqual(r["elevation"], 0.30, delta=0.03)
            self.assertIn(r["confidence"], ("MEDIUM", "HIGH"))
            self.assertGreater(e["inferredLength"], 0.1)
            self.assertEqual(diag["regions"][0]["edgeExtension"]["snap"]["snapped"], True)
        _, e0, _ = self.main("stub_edge", consts={"TREAD_OVERLAP_MIN": 2.0})  # without the tread rule the box face ends it
        self.assertEqual(self.ends(e0)[0][1:2] + self.ends(e0)[0][3:], ("obstacle", "stairs"), e0)
        self.assertGreater(self.ends(e0)[0][0], 0.95)

    def test_tread_top_tolerance_is_provisional_015_positive_and_negative(self):
        """A tread box 12 cm above the step (inside TREAD_TOP_TOL_M 0.15) is a tread: the edge ends on the stub. One 19 cm above (outside) is a flight: it stops the edge."""
        self.assertEqual(lv2.TREAD_TOP_TOL_M, 0.15)
        _, e_in, _ = self.main("stub_tread_in")
        north = self.ends(e_in)[0]
        self.assertEqual((north[1], north[3]), ("obstacle", "wall"), e_in)
        self.assertAlmostEqual(north[0], 0.8, delta=0.03)
        _, e_out, _ = self.main("stub_tread_out")
        north = self.ends(e_out)[0]
        self.assertEqual((north[1], north[3]), ("obstacle", "stairs"), e_out)
        self.assertGreater(north[0], 0.95)

    def test_without_a_snap_rev6_is_unchanged(self):
        r, e, _ = self.main("stub_edge", consts={"SNAP_AXIS_DEG": 0.0})
        self.assertNotIn("snapped", e)
        self.assertNotIn("obstacleFaces", e)
        self.assertNotIn("obstacle", e["endKinds"])
        self.assertAlmostEqual(self.ends(e)[0][0], 0.0, delta=0.05)         # run on to the north wall along the slanted line, 10.9 degrees off
        self.assertGreater(abs(e["a"][0] - e["b"][0]), 0.6)

    def test_a_flat_room_with_a_stub_and_a_stairs_box_gives_no_edge(self):
        block, diag = self.go("stub_flat")
        self.assertEqual(block["floor"]["regions"], [])
        kinds = [f["type"] for f in diag["obstacles"]]
        self.assertIn("wall", kinds)
        self.assertNotIn("stairs", kinds)                                    # observed flat floor under it: vetoed

    def test_a_stairs_box_that_is_no_tread_stops_the_edge_at_its_near_end(self):
        r, e, _ = self.main("stub_stairs")
        north, south = self.ends(e)
        self.assertEqual((north[1], north[3]), ("obstacle", "stairs"), e)
        self.assertAlmostEqual(north[0], 1.6, delta=0.05)                    # the box's near face, not on to the stub's end at z 0.8
        self.assertEqual(south[1], "wall")

    def test_a_box_turned_off_the_axis_is_no_obstacle(self):
        _, e, _ = self.main("stub_rot")
        north, south = self.ends(e)
        self.assertEqual((north[1], north[2], north[3]), ("observed", None, None), e)           # the box blocks the way, it is no end: left as seen
        self.assertGreater(north[0], 1.3)                                                       # nothing inferred past it to the stub at z 1.2
        self.assertEqual(south[1], "wall")
        self.assertNotIn("obstacleFaces", e)

    def test_a_column_across_the_line_ends_the_step_on_its_face(self):
        _, e, _ = self.main("stub_column")
        north, south = self.ends(e)
        self.assertEqual((north[1], north[3]), ("obstacle", "column"), e)
        self.assertAlmostEqual(north[0], 1.8, delta=0.03)
        self.assertEqual(sorted([round(x, 3) for x in p] for p in north[2]), [[4.1, 1.8], [4.7, 1.8]])

    def test_an_obstacle_beyond_the_maximum_leaves_the_end_as_seen(self):
        _, e, _ = self.main("stub_far")
        north, _south = self.ends(e)
        self.assertEqual(north[1], "observed", e)
        self.assertNotIn("obstacleFaces", e)
        self.assertAlmostEqual(north[0], 2.4, delta=0.2)
        self.assertNotEqual(self.main("stub_far")[0]["confidence"], "HIGH")                  # a snapped edge with a free end is inferred: never HIGH

    def test_a_contradicting_same_level_run_stops_the_edge_before_the_obstacle(self):
        _, e, _ = self.main("stub_stopped")
        self.assertEqual(self.ends(e)[0][1], "stopped", e)
        self.assertGreater(self.ends(e)[0][0], 2.0)

    def test_eleven_degrees_snap_thirteen_do_not(self):
        _, e11, _ = self.main("stub_11")
        self.assertTrue(e11["snapped"])
        _, e13, _ = self.main("stub_13")
        self.assertNotIn("snapped", e13)
        self.assertNotIn("obstacle", e13["endKinds"])

    def test_a_short_stub_and_furniture_are_no_obstacles(self):
        _, e, diag = self.main("stub_short")
        self.assertNotIn("snapped", e)
        self.assertNotIn("obstacle", e["endKinds"])
        self.assertEqual([f["type"] for f in diag["obstacles"]].count("wall"), 4)       # the room's four walls only: the 0.4 m stub is no face
        _, e2, diag2 = self.main("stub_furniture")
        self.assertEqual((self.ends(e2)[0][1], self.ends(e2)[0][3]), ("obstacle", "wall"))
        self.assertAlmostEqual(self.ends(e2)[0][0], 1.0, delta=0.03)         # runs past the table to the stub
        self.assertNotIn("table", [f["type"] for f in diag2["obstacles"]])

    def test_vetoed_and_suggested_objects_are_not_obstacles(self):
        for flag in ("vetoed", "suggested"):
            def mutate(objects, flag=flag):
                for o in objects:
                    if o["category"] == "stairs":
                        o[flag] = True
            _, e, diag = self.main("stub_stairs", mutate=mutate)
            self.assertNotIn("stairs", [f["type"] for f in diag["obstacles"]], flag)
            self.assertEqual((self.ends(e)[0][1], self.ends(e)[0][3]), ("obstacle", "wall"), flag)
            self.assertAlmostEqual(self.ends(e)[0][0], 0.8, delta=0.03)

    def test_blocks_without_a_snap_carry_none_of_the_new_keys(self):
        for name in ("step_hidden", "step_hidden_short", "step_stopped", "step_bent", "step_tread", "salon_owner", "salon", "salon_diag", "podium", "stairs_wide"):
            block, _ = self.go_plain(name)
            for r in block["floor"]["regions"]:
                for e in r["edges"]:
                    if "snapped" not in e:
                        self.assertNotIn("obstacleFaces", e)
                        self.assertNotIn("obstacle", e["endKinds"])

    def go_plain(self, name):
        _, (block, diag) = Rev6EdgeExtension.run_case(self, name)
        return block, diag

    def test_never_raised(self):
        rank = {"LOW": 0, "MEDIUM": 1, "HIGH": 2}
        for name in ("stub_edge", "stub_stairs", "stub_column", "stub_far", "stub_stopped", "stub_furniture"):
            on, _ = self.go(name)
            off, _ = self.go(name, consts={"SNAP_AXIS_DEG": 0.0})
            for a, b in zip(on["floor"]["regions"], off["floor"]["regions"]):
                self.assertLessEqual(rank[a["confidence"]], rank[b["confidence"]], name)


class Robustness(unittest.TestCase):
    def test_garbage_never_raises(self):
        junk = [None, 0, "x", [], {}, {"probe": None}, {"probe": {"level": None}}, {"probe": {"level": {"grid": None}}},
                {"probe": {"level": {"grid": {"origin": [0, 0], "cells": 5}}}},
                {"probe": {"level": {"grid": {"origin": "a", "cells": "b", "ix": 3}}}},
                {"probe": {"level": {"grid": {"origin": [0, 0], "cells": 2, "ix": [0, 1], "iz": [0, 0], "upCount": [9, "x"], "upMedianMm": [0, None],
                                              "upMadMm": [1, 1], "downCount": [0, 0], "downMedianMm": [0, 0], "downMadMm": [0, 0],
                                              "downTiltDeciDeg": [0, 0], "rangeCm": [0, 0], "incidenceDeg": [0, 0], "firstTick": [0, 0],
                                              "lastTick": [0, 0]}}}},
                {"probe": {"level": {"placement": {"liveToProcessed": {"available": True, "yawDeg": "x"}}}}, "floors": [{"transform": [1] * 3}],
                 "walls": [None, {"transform": "x"}], "objects": [{"transform": [float("nan")] * 16}]}]
        for raw in junk:
            with self.subTest(repr(raw)[:60]):
                block, diag = replay.regions_block(raw)
                self.assertIsNotNone(block)
                self.assertNotIn("floor", block)
                check_block(self, block)
                self.assertIsNone(diag["error"])

    def test_random_corruption_of_a_real_looking_scan_never_raises(self):
        raw = run("salon")[1]
        rng = random.Random(5)
        for _ in range(60):
            bad = json.loads(json.dumps(raw))
            level = bad["probe"]["level"]
            g = level["grid"]
            for _ in range(rng.randint(1, 6)):
                col = rng.choice([k for k, v in g.items() if isinstance(v, list)])
                if g[col]:
                    g[col][rng.randrange(len(g[col]))] = rng.choice([None, "x", -32768, 1e30, float("nan"), -1, 0, True, [], {}])
            if rng.random() < 0.3:
                del g[rng.choice(["ix", "upCount", "mixedUp", "origin"])]
            if rng.random() < 0.3:
                level["placement"] = rng.choice([None, {}, {"floorYProcessed": "x"}])
            block, diag = replay.regions_block(bad)
            check_block(self, block)
            self.assertIsNone(diag["error"], diag["error"])

    def test_empty_and_tiny_inputs_in_the_core(self):
        ident = synth.Rigid()
        al = {"applied": "live"}
        for cells in ({}, {(0, 0): {}}, {(0, 0): {"upCount": 5, "upMedianMm": 0, "upMadMm": 1, "upLow": None, "upHigh": None}},
                      {(i, j): {"upCount": 5, "upMedianMm": 0, "upMadMm": 1, "upLow": None, "upHigh": None} for i in range(5) for j in range(5)},
                      {(i, j): {"upCount": float("inf"), "upMedianMm": float("nan"), "upMadMm": 1} for i in range(5) for j in range(5)}):
            block, diag = lv2.extract(cells, 0.05, ident, [(0, 0), (1, 0), (1, 1), (0, 1)], [], [], al, {})
            check_block(self, block)
            self.assertIsNone(diag["error"])
        for cell in (0, -1, None, float("nan")):
            block, _ = lv2.extract({(0, 0): {"upCount": 9}}, cell, ident, None, None, None, None, None)
            check_block(self, block)
        # an internal failure is contained and reported, never raised
        block, diag = lv2.extract({(0, 0): {"upCount": 9, "upMedianMm": 0, "upMadMm": 1}}, 0.05, object(), [(0, 0), (9, 0), (9, 9), (0, 9)], [], [],
                                  {"applied": "live"}, {})
        self.assertNotIn("floor", block)
        self.assertTrue(diag["error"])

    def test_a_block_over_64_kb_is_dropped_whole(self):
        old = lv2.MAX_BLOCK_BYTES
        lv2.MAX_BLOCK_BYTES = 200
        try:
            _, raw, _, _ = run("salon")
            block, diag = replay.regions_block(raw)
        finally:
            lv2.MAX_BLOCK_BYTES = old
        self.assertIsNone(block)
        self.assertTrue(any("over" in d for d in diag["dropped"]))

    def test_constants_only_retune(self):
        # a threshold changed in lv2_floor.py alone changes the result: nothing is bound at definition time
        _, raw, _, _ = run("salon")
        old = lv2.LEVEL_MIN_CELLS
        lv2.LEVEL_MIN_CELLS = 10 ** 6
        try:
            self.assertNotIn("floor", replay.regions_block(raw)[0])                       # no level survives: no floor section
        finally:
            lv2.LEVEL_MIN_CELLS = old
        self.assertEqual(len(replay.regions_block(raw)[0]["floor"]["regions"]), 1)

    def test_every_constant_is_named_and_marked_provisional(self):
        with open(os.path.join(HERE, "lv2_floor.py"), encoding="utf-8") as f:
            src = f.read()
        block = src.split("# ---- constants")[1].split("_N8 =")[0]
        lines = [l for l in block.splitlines() if re.match(r"^[A-Z][A-Z0-9_, ]* = ", l)]
        self.assertGreater(len(lines), 50)
        for l in lines:
            self.assertTrue("LV-2a: provisional" in l or "spec 4 cap" in l or l.startswith(("ANALYSIS", "BLOCK_VERSION", "CONSTANT_NAMES")), l)
        self.assertIn("LEVEL_MIN_CELLS", lv2.CONSTANT_NAMES)
        self.assertEqual(len(set(lv2.CONSTANT_NAMES)), len(lv2.CONSTANT_NAMES))

    def test_mode_split_mirror_literal_vectors(self):
        split = synth.mode_split
        self.assertIsNone(split([0] * 12))
        self.assertEqual(split([0] * 4 + [150] * 4), ((0, 0, 4), (150, 0, 4)))
        self.assertEqual(split([-3, -2, -1, 0, 100, 101, 102, 103]), ((-2, 1, 4), (102, 1, 4)))
        self.assertIsNone(split([0] * 13 + [150] * 12))                              # over the reservoir size


class CommandLine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = os.path.join(cls.tmp.name, "scan.json")
        with open(cls.path, "w", encoding="utf-8") as f:
            json.dump(run("salon")[1], f)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def cli(self, *args, check=True):
        return subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), *args], capture_output=True, text=True, check=check)

    def test_regions_flag_under_isolated_python_and_the_output_file(self):
        out_path = os.path.join(self.tmp.name, "block.json")
        out = self.cli(self.path, "--regions", "--regions-out", out_path).stdout
        self.assertIn("== 5. regions", out)
        block = json.loads(out.split("== 5. regions")[1].splitlines()[1])
        check_block(self, block)
        with open(out_path, encoding="utf-8") as f:
            self.assertEqual(json.load(f), block)
        self.assertEqual(len(block["floor"]["regions"]), 1)
        self.assertIn("region 0: +30", out)
        self.assertEqual(block, json.loads(json.dumps(run("salon", refine=None)[2])))          # the CLI and regions_block agree

    def test_output_without_the_flag_is_unchanged(self):
        plain = self.cli(self.path).stdout
        self.assertNotIn("== 5.", plain)
        self.assertTrue(self.cli(self.path, "--regions").stdout.startswith(plain))

    def test_option_errors(self):
        for args in (("--regions-out", os.path.join(self.tmp.name, "x.json")), ("--regions", "--regions-out"), ("--regions", "--regions-out", self.path),
                     ("--regions", "--regions-out", self.tmp.name)):
            r = self.cli(self.path, *args, check=False)
            self.assertNotEqual(r.returncode, 0, args)
        with open(self.path, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["version"], 2)                             # the scan was not overwritten

    def test_scan_without_levels_still_emits_a_block(self):
        flat = os.path.join(self.tmp.name, "flatless.json")
        raw = json.loads(json.dumps(run("flat")[1]))
        g = raw["probe"]["level"]["grid"]
        g["upCount"] = [0] * len(g["upCount"])                                        # nothing usable: find_levels finds none
        with open(flat, "w", encoding="utf-8") as f:
            json.dump(raw, f)
        out = self.cli(flat, "--regions").stdout
        self.assertIn("no floor level", out)
        self.assertIn("== 5. regions", out)
        self.assertNotIn('"floor"', out.split("== 5. regions")[1].splitlines()[1])


class MissingModule(unittest.TestCase):
    def test_a_missing_lv2_floor_is_one_clear_line(self):
        with tempfile.TemporaryDirectory() as d:
            lone = os.path.join(d, "replay.py")
            with open(os.path.join(HERE, "replay.py"), encoding="utf-8") as src, open(lone, "w", encoding="utf-8") as dst:
                dst.write(src.read())
            scan = os.path.join(d, "scan.json")
            with open(scan, "w", encoding="utf-8") as f:
                json.dump(run("salon")[1], f)
            r = subprocess.run([sys.executable, "-I", lone, scan, "--regions"], capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertNotIn("Traceback", r.stderr)
            self.assertEqual(len(r.stderr.strip().splitlines()), 1)
            self.assertIn("needs lv2_floor.py", r.stderr)
            self.assertEqual(r.stdout, "")                                                  # nothing printed before the check
            ok = subprocess.run([sys.executable, "-I", lone, scan], capture_output=True, text=True)       # the other sections need no extractor
            self.assertEqual(ok.returncode, 0)


class SweepHarness(unittest.TestCase):
    def test_the_sweep_runs_and_prints_tables(self):
        saved = sweep.SEEDS, sweep.BREAK_SEEDS, sweep.MADS
        sweep.SEEDS, sweep.BREAK_SEEDS, sweep.MADS = (1,), (1,), (6, 30)
        try:
            for text in (sweep.acceptance(["flat", "salon"]), sweep.breaking_points(["flat", "salon"]), sweep.pit_boundary()):
                print("\n" + text)                      # the printed table is the test log
            self.assertIn("| salon |", sweep.acceptance(["salon"]))
        finally:
            sweep.SEEDS, sweep.BREAK_SEEDS, sweep.MADS = saved


if __name__ == "__main__":
    unittest.main()
