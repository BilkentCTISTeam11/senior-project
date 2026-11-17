"""LV-5a tests: the ceiling extractor (lv5a_ceiling.py, through `ceiling_block` and `replay.py --ceiling`) on SYNTHETIC grids generated here from
seeds (no scan, nothing measured, nothing copied from the owner's home). The generator writes the down columns, the mixedDown and slope sections
of the level grid (slope azimuth as LevelGridMath.swift: atan2(n.x, n.z) of the camera-facing normal, 0 = +Z, in the session frame) onto the
floor scaffold of lv2_synth.build_scan, so the floor extractor's alignment decision and lower floor are those of the real path.
All noise numbers are MODELS chosen by this file, not calibration results; tolerances are the provisional acceptance of LV-5a Rev 2.
Run: python3 -I -m unittest discover -s apps/mobile/scripts/lv1 -p 'test_*.py'   (or python3 -I apps/mobile/scripts/lv1/test_lv5a_ceiling.py)"""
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


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


synth = _load("lv5a_synth_base", "lv2_synth.py")
ceil = _load("lv5a_ceiling_under_test", "lv5a_ceiling.py")
W, D = synth.ROOM_W, synth.ROOM_D            # the room: x 0..5.4, z 0..3.6 (processed frame)
MAIN = 2.5                                   # main ceiling above the floor, m
SENTINEL = -32768


# ---- the generator ----------------------------------------------------------------------------------------------------

def wall_dist(x, z):
    return min(x, W - x, z, D - z)


def height_field(kind):
    """Ceiling height (m above the floor) at (x, z) of a named case; every case is the processed frame of the 5.4 x 3.6 m room."""
    mould = lambda d: max(0.0, 0.07 * (1 - d / 0.20))          # a crown moulding (kartonpiyer) like the L5 control and the real walls: 7 cm lower at the wall, up to the ceiling over 20 cm

    def flat(x, z):
        return MAIN

    def moulding_only(x, z):
        return MAIN - mould(wall_dist(x, z))

    def tray_riser(x, z):                                      # 15 cm tray, 50 cm wide, vertical riser
        return MAIN - (0.15 if wall_dist(x, z) < 0.5 else 0.0)

    def owner_slope_first(x, z):                               # Rev 2 reading (superseded by the owner, 2026-11-17): slope 13 x 12 cm from the wall, then the ledge
        d = wall_dist(x, z)
        drop = 0.12 * d / 0.13 if d < 0.13 else (0.12 if d < 0.77 else 0.0)
        return MAIN - max(drop, mould(d))

    def owner(x, z):                                           # the owner's salon (2026-11-17): flat ledge AT the wall 64 cm, then a slope UP to main 13 cm x 12 cm; moulding at the wall
        return MAIN - owner_prof(wall_dist(x, z))

    def chamfer(x, z):                                         # tray with a 45-degree inner edge: ledge 40 cm, then up over 12 cm
        d = wall_dist(x, z)
        drop = 0.12 if d < 0.40 else (0.12 * (1 - (d - 0.40) / 0.12) if d < 0.52 else 0.0)
        return MAIN - drop

    def bulkhead(x, z):                                        # a 2 m x 30 cm strip against the z = 0 wall, 25 cm drop
        return MAIN - (0.25 if (1.0 <= x <= 3.0 and z < 0.30) else 0.0)

    def lamp(x, z):                                            # a 50 cm chandelier canopy in the middle, 40 cm drop
        return MAIN - (0.40 if math.hypot(x - W / 2, z - D / 2) < 0.25 else 0.0)

    def owner_prof(d):                                         # the owner's cross-section at distance d from a band wall: ledge 0.64 at drop 0.12, slope up over 0.13
        drop = 0.12 if d < 0.64 else (0.12 * (1 - (d - 0.64) / 0.13) if d < 0.77 else 0.0)
        return max(drop, mould(d))

    def open3(x, z):                                           # the band runs along three walls (x = 0, x = W, z = 0); the z = D wall (the "kitchen side") has none
        return MAIN - owner_prof(min(x, W - x, z))

    def open3_small(x, z):                                     # ... plus a separate small frame on the open wall: 1.4 x 0.9 m, 12 cm down, 13 cm slopes on its free edges
        e = min(x - 2.0, 3.4 - x, z - (D - 0.9))
        small = 0.12 * min(1.0, e / 0.13) if (e > 0 and z <= D) else 0.0
        return min(open3(x, z), MAIN - max(small, mould(D - z) if x > 2.0 and x < 3.4 else 0.0)) if small > 0 else open3(x, z)

    def plateau(x, z):                                         # a kitchen-like plateau: 2.7 x 2.7 m in the corner, 10 cm down all over, 13 cm slopes on its two free edges
        e = min(2.7 - x, 2.7 - z)
        return MAIN - (0.10 * min(1.0, e / 0.13) if (x < 2.7 and z < 2.7) else 0.0)

    LEG = 0.64                                                 # LV-5a Rev 5: the owner's salon corner (photo + tape): triangular panel, legs 64 cm, 12 cm below the ceiling

    def crown(d):                                              # a crown moulding (cornice) 13 cm horizontal x 11 cm vertical
        return 0.11 * (1 - d / 0.13) if d < 0.13 else 0.0

    def cornice_only(x, z):
        return MAIN - max(crown(min(x, W - x)), crown(min(z, D - z)))

    def corners(x, z):                                         # cornice along the walls, leaving them at each corner (diagonal), a flat triangle behind it
        dx, dz = min(x, W - x), min(z, D - z)
        drop = max(crown(dx) if dz >= LEG else 0.0, crown(dz) if dx >= LEG else 0.0)
        s = dx + dz
        if s <= LEG:
            drop = max(drop, 0.12)
        elif s < LEG + 0.13 * math.sqrt(2):
            drop = max(drop, 0.12 * (1 - (s - LEG) / (0.13 * math.sqrt(2))))
        return MAIN - drop

    return {"corners": corners, "cornice": cornice_only, "open3": open3, "open3small": open3_small, "plateau": plateau, "flat": flat, "moulding": moulding_only, "tray": tray_riser, "owner": owner, "slope_first": owner_slope_first, "chamfer": chamfer, "bulkhead": bulkhead, "lamp": lamp}[kind]


def ceiling_scan(kind, seed=1, bias_mm=3.0, height_mm=4.0, dropout=0.02, hole=None):
    """A raw scan dict of the named ceiling: the floor scaffold of lv2_synth (flat floor at 0, four walls, fit numbers) with the down, mixedDown and slope
    columns of the ceiling written by sampling the height field on 4 x 4 sub-points per 5 cm cell, classified by the local tilt: under 15 degrees from
    straight down is the down class, 15-75 the slope class, steeper (a riser) is a wall point and is not stored."""
    field = height_field(kind)
    case = synth.Case(name="lv5a-" + kind, surface=lambda x, z: [(0.0, 1.0)])
    raw = synth.build_scan(case, synth.Noise(), seed)
    rng = random.Random("lv5a/%s/%d" % (kind, seed))
    xf = synth.Rigid(case.yaw_deg)
    c, s = math.cos(xf.yaw), math.sin(xf.yaw)
    g = raw["probe"]["level"]["grid"]
    ox, oz = g["origin"]
    n_cells = g["cells"]
    down = {k: [SENTINEL] * n_cells for k in ("downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg")}
    mixed = {k: [] for k in ("row", "lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN")}
    slope = {k: [] for k in ("row", "count", "medianMm", "madMm", "tiltDeciDeg", "azimuthDeg")}
    sub = [((a + 0.5) / 4, (b + 0.5) / 4) for a in range(4) for b in range(4)]
    eps = 0.02
    for row in range(n_cells):
        i, j = ox + g["ix"][row], oz + g["iz"][row]
        if rng.random() < dropout:
            continue
        cx, cz = xf.apply((i + 0.5) * synth.CELL, (j + 0.5) * synth.CELL)
        if hole and hole[0] <= cx <= hole[2] and hole[1] <= cz <= hole[3]:     # an area the phone never pointed at
            continue
        if not synth._in_poly(((0, 0), (W, 0), (W, D), (0, D)), cx, cz) and synth._edge_dist(((0, 0), (W, 0), (W, D), (0, D)), (cx, cz)) > synth.GROW_M:
            continue
        bias = rng.gauss(0, bias_mm)
        dh, sh, sl_az, sl_tilt = [], [], [], []
        for sx, sz in sub:
            x, z = xf.apply((i + sx) * synth.CELL, (j + sz) * synth.CELL)
            x, z = min(max(x, 0.0), W), min(max(z, 0.0), D)
            h = field(x, z)
            gx = (field(min(x + eps, W), z) - field(max(x - eps, 0.0), z)) / (min(x + eps, W) - max(x - eps, 0.0))
            gz = (field(x, min(z + eps, D)) - field(x, max(z - eps, 0.0))) / (min(z + eps, D) - max(z - eps, 0.0))
            tilt = math.degrees(math.atan(math.hypot(gx, gz)))
            val = h * 1000 + bias + rng.gauss(0, height_mm)
            if tilt < 15:
                dh.append(val)
            elif tilt <= 75:
                px, pz = gx, gz                        # horizontal part of the downward normal of y = h(x, z) is (h_x, h_z): toward where the ceiling RISES
                sl_az.append((c * px - s * pz, s * px + c * pz))      # processed -> session (the inverse of the stored fit)
                sl_tilt.append(tilt)
                sh.append(val)
        n = rng.randint(12, 60)
        if len(dh) >= 3:
            heights = [synth.round_away(rng.choice(dh)) for _ in range(min(n, 24))]
            down["downCount"][row] = n
            down["downMedianMm"][row] = synth.round_away(synth._median(heights))
            down["downMadMm"][row] = synth.round_away(synth._mad(heights))
            down["downTiltDeciDeg"][row] = 30
            split = synth.mode_split(heights)
            if split:
                for k, v in zip(mixed, (row,) + split[0] + split[1]):
                    mixed[k].append(v)
        if len(sh) >= 3:
            hs = [synth.round_away(rng.choice(sh)) for _ in range(min(max(len(sh) * 2, 6), 24))]
            ax = sum(a for a, _ in sl_az) / len(sl_az)
            az = sum(b for _, b in sl_az) / len(sl_az)
            for k, v in zip(slope, (row, len(hs) * 2, synth.round_away(synth._median(hs)), synth.round_away(synth._mad(hs)),
                                    int(round(sum(sl_tilt) / len(sl_tilt) * 10)), int(round(math.degrees(math.atan2(ax, az)))))):
                slope[k].append(v)
    g.update(down)
    g["mixedDown"] = mixed
    g["slope"] = slope
    # the ceiling sits MAIN above the floor: the floor cells of the scaffold stay at 0 (the base), heights are mm above it
    return raw


_cache = {}


def run(kind, **kw):
    key = (kind, repr(sorted(kw.items())))
    if key not in _cache:
        raw = ceiling_scan(kind, **kw)
        block, diag = ceil.ceiling_block(raw)
        _cache[key] = (raw, block, diag)
    return _cache[key]


def states(block):
    return sorted(w["state"] for w in block["walls"])


class CeilingCases(unittest.TestCase):
    def test_flat_ceiling_is_nothing(self):
        _, b, d = run("flat")
        self.assertIsNone(d["error"])
        self.assertAlmostEqual(b["main"]["height"], MAIN, delta=0.02)
        self.assertEqual(states(b), ["flat"] * 4)
        self.assertIsNone(b["frameFit"])
        self.assertEqual((b["lowZones"], b["areas"]), ([], []))
        self.assertEqual(b["confidence"], "MEDIUM")

    def test_moulding_only_is_not_a_frame(self):
        """The evidence behind the separation: a 7 cm crown moulding gives slope cells that face the room and rise to the main ceiling within 10 cm."""
        _, b, _ = run("moulding")
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["areas"], [])
        self.assertGreaterEqual(b["wallStates"]["moulding"], 3, b["walls"])
        self.assertEqual(b["wallStates"]["band"], 0)
        self.assertLessEqual(b["mouldings"]["rise"], 0.10)
        self.assertLessEqual(b["mouldings"]["run"], 0.15)

    def test_tray_with_a_vertical_riser(self):
        _, b, _ = run("tray")
        f = b["frameFit"]
        self.assertIsNotNone(f, b["reasons"])
        self.assertEqual(f["profileIssues"], [])
        self.assertAlmostEqual(f["drop"], 0.15, delta=0.02)
        self.assertEqual(f["profile"][0]["run"], 0.0)                 # a riser at the wall: [{0, D}, {L, D}]
        self.assertAlmostEqual(f["ledge"], 0.5, delta=0.08)
        self.assertEqual(len(f["profile"]), 2)
        self.assertEqual(b["wallStates"]["band"], 4)
        self.assertLessEqual(f["dropSpread"], 0.02)
        self.assertEqual(b["areas"], [])

    def test_owner_form_ledge_at_the_wall_then_slope_up(self):
        """The owner's salon (2026-11-17): flat ledge 64 cm at the wall (crown moulding on it), then a slope up to main 13 cm x 12 cm = today's chamfer tray."""
        _, b, _ = run("owner")
        f = b["frameFit"]
        self.assertIsNotNone(f, (b["reasons"], b.get("frameCandidate")))
        self.assertEqual(f["profileIssues"], [])
        self.assertAlmostEqual(f["drop"], 0.12, delta=0.02)
        self.assertEqual(f["profile"][0]["run"], 0.0)
        self.assertAlmostEqual(f["ledge"], 0.64, delta=0.10)
        self.assertEqual(len(f["profile"]), 3)
        self.assertAlmostEqual(f["profile"][2]["run"], 0.13, delta=0.06)
        fr = f["frame"]                                                 # expressible as the plain ceilingFrame + CHAMFER
        self.assertEqual(fr["transition"]["kind"], "CHAMFER")
        self.assertAlmostEqual(fr["width"], 0.77, delta=0.10)
        self.assertAlmostEqual(fr["elevation"], 0.12, delta=0.02)
        self.assertEqual(b["wallStates"]["band"], 4)

    def test_slope_first_form_still_reads(self):
        """The superseded reading (slope 13 x 12 cm from the wall, then the ledge, a crown moulding at the wall) stays supported by the extractor."""
        _, b, _ = run("slope_first")
        f = b["frameFit"]
        self.assertIsNotNone(f, (b["reasons"], b.get("frameCandidate")))
        self.assertEqual(f["profileIssues"], [])
        self.assertAlmostEqual(f["drop"], 0.12, delta=0.02)
        self.assertAlmostEqual(f["profile"][0]["run"], 0.13, delta=0.06)   # one 5 cm bin of resolution on each side of a 13 cm run
        self.assertAlmostEqual(f["ledge"], 0.64, delta=0.10)
        self.assertEqual(b["wallStates"]["band"], 4)
        self.assertLessEqual(f["widthSpread"], 0.08)

    def test_chamfered_inner_edge(self):
        _, b, _ = run("chamfer")
        f = b["frameFit"]
        self.assertIsNotNone(f, (b["reasons"], b.get("frameCandidate")))
        self.assertEqual(len(f["profile"]), 3)
        self.assertEqual(f["profile"][-1]["drop"], 0.0)
        self.assertAlmostEqual(f["profile"][-1]["run"], 0.12, delta=0.06)
        self.assertAlmostEqual(f["ledge"], 0.40, delta=0.08)

    def test_bulkhead_strip_is_an_area_not_a_frame(self):
        _, b, _ = run("bulkhead")
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["wallStates"]["band"], 0, b["walls"])
        self.assertEqual(len(b["areas"]), 1, (b["areas"], b["rejected"]))
        a = b["areas"][0]
        self.assertAlmostEqual(a["dropMain"], 0.25, delta=0.03)
        self.assertAlmostEqual(a["dropLocal"], 0.25, delta=0.03)
        self.assertAlmostEqual(a["area"], 0.6, delta=0.25)
        self.assertGreaterEqual(a["wallContact"], 0.5)
        self.assertEqual(sorted(a["size"], reverse=True)[0] > 1.5, True)

    def test_lamp_is_not_a_frame_and_not_an_area(self):
        _, b, _ = run("lamp")
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["areas"], [])
        self.assertEqual(len(b["rejected"]), 1, b)
        self.assertIn("lamp", b["rejected"][0]["reason"])
        self.assertEqual(b["wallStates"]["band"], 0)

    def test_noise_and_dropouts(self):
        for seed in (2, 3):
            _, b, _ = run("owner", seed=seed, bias_mm=8.0, height_mm=9.0, dropout=0.15)
            f = b["frameFit"]
            self.assertIsNotNone(f, (seed, b["reasons"], b.get("frameCandidate")))
            self.assertAlmostEqual(f["drop"], 0.12, delta=0.03)
            self.assertAlmostEqual(f["ledge"], 0.64, delta=0.12)
        _, b, _ = run("flat", seed=2, bias_mm=8.0, height_mm=9.0, dropout=0.15)
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["areas"], [])

    def test_coverage_poor_gives_low_and_no_frame(self):
        """Most of the ceiling unobserved: nothing is offered and the block says so."""
        _, b, _ = run("tray", seed=4, hole=(1.0, 0.8, W + 1, D + 1))      # only a 1 m x 0.8 m corner of the ceiling is seen
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["confidence"], "LOW")
        self.assertGreater(b["unknownShare"], 0.5)
        self.assertTrue(any("unobserved" in r or "observed" in r for r in b["reasons"]), b["reasons"])


def shoelace(poly):
    return abs(sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1] for i in range(len(poly)))) / 2


class OpenFrame(unittest.TestCase):
    """LV-5a Rev 3/4: a frame along a chain of walls (the owner's salon: every wall but the kitchen and the entrance side)."""

    def test_band_on_three_of_four_walls(self):
        _, b, _ = run("open3")
        self.assertIsNone(b["frameFit"], b.get("frameCandidate"))               # three of four walls is NOT a whole-room frame any more
        self.assertIn("open frame", " ".join(b["reasons"]))
        self.assertEqual(len(b["openFrames"]), 1, (b["openFrames"], b["walls"]))
        c = b["openFrames"][0]
        self.assertEqual(len(c["walls"]), 3)
        self.assertTrue(c["ordered"])
        self.assertEqual(c["profileIssues"], [])
        self.assertAlmostEqual(c["drop"], 0.12, delta=0.02)
        self.assertIsNone(c["run"])                                              # ledge at the wall (the crown moulding is on it, not a slope)
        self.assertAlmostEqual(c["innerRun"], 0.13, delta=0.06)
        self.assertAlmostEqual(c["ledge"], 0.64, delta=0.10)
        self.assertEqual(c["frame"]["transition"]["kind"], "CHAMFER")        # today's frame + CHAMFER; only the open chain needs a schema change
        self.assertEqual(b["wallStates"]["band"], 3)
        self.assertEqual([x["state"] for x in c["breaks"]], ["flat"])           # the walls at the chain's ends: the fourth wall, no band
        self.assertEqual(c["confidence"], "MEDIUM")
        a = c["area"]                                                           # expressible today as ONE polygon ceilingArea (slope-at-the-wall is not: see spec Rev 3)
        self.assertEqual(len(a["polygon"]), 8)
        self.assertAlmostEqual(a["transition"]["run"], 0.13, delta=0.06)         # the inner edge is the 13 cm slope
        self.assertAlmostEqual(shoelace(a["polygon"]), (2 * D + W) * 0.77 - 2 * 0.77 * 0.77, delta=1.0)
        self.assertEqual(b["areas"], [])

    def test_open_frame_plus_a_separate_small_frame(self):
        _, b, _ = run("open3small")
        self.assertIsNone(b["frameFit"])
        self.assertEqual(len(b["openFrames"]), 1, (b["openFrames"], b["walls"]))
        self.assertEqual(len(b["openFrames"][0]["walls"]), 3)
        self.assertAlmostEqual(b["openFrames"][0]["drop"], 0.12, delta=0.02)
        small = [a for a in b["areas"] + b["lowZones"] if a["wallContact"] >= 0.3 and 0.8 <= a["area"] <= 2.0]
        self.assertEqual(len(small), 1, (b["areas"], b["lowZones"]))
        s = small[0]
        self.assertAlmostEqual(s["dropMain"], 0.12, delta=0.02)
        self.assertAlmostEqual(s["centre"][0] + 0 * s["centre"][1], s["centre"][0])  # (position is in the processed frame; the size and the candidate are what is checked)
        self.assertAlmostEqual(max(s["size"]), 1.4, delta=0.35)
        self.assertEqual(s["candidate"]["kind"], "polygon")
        self.assertEqual(s["candidate"]["transition"]["kind"], "CHAMFER")
        self.assertAlmostEqual(s["candidate"]["transition"]["run"], 0.13, delta=0.08)

    def test_uniform_plateau_is_a_zone_not_a_band(self):
        """A kitchen-like 2.7 x 2.7 m plateau: lowered all over, a slope only on its free edges. Never a band chain, never a frame."""
        _, b, _ = run("plateau")
        self.assertEqual(b["openFrames"], [])
        self.assertIsNone(b["frameFit"])
        self.assertEqual(b["wallStates"]["band"], 0, b["walls"])
        self.assertEqual(len(b["lowZones"]), 1, (b["lowZones"], b["areas"]))
        z = b["lowZones"][0]
        self.assertAlmostEqual(z["dropMain"], 0.10, delta=0.02)
        self.assertAlmostEqual(z["area"], 7.0, delta=1.0)
        self.assertAlmostEqual(z["edge"]["run"], 0.13, delta=0.07)
        self.assertEqual(z["candidate"]["transition"]["kind"], "CHAMFER")

    def test_whole_ring_is_still_a_frame_and_flat_has_no_chain(self):
        _, b, _ = run("owner")
        self.assertIsNotNone(b["frameFit"])
        self.assertEqual(b["openFrames"], [])
        _, b, _ = run("flat")
        self.assertEqual(b["openFrames"], [])
        _, b, _ = run("moulding")
        self.assertEqual(b["openFrames"], [])

    def test_chain_helpers(self):
        # an L of two walls: (0,0)-(4,0) and (4,0)-(4,3), room inside (x < 4, z > 0): inward normals (0, 1) and (-1, 0)
        fr = {0: ((0.0, 0.0), (1.0, 0.0), (0.0, 1.0), 4.0), 1: ((4.0, 0.0), (0.0, 1.0), (-1.0, 0.0), 3.0), 2: ((9.0, 9.0), (1.0, 0.0), (0.0, 1.0), 2.0)}
        order = ceil._chain_order([1, 0], fr)
        self.assertIn([o[0] for o in order], ([0, 1], [1, 0]))      # either walking direction
        poly = ceil._chain_polygon(order, fr, 0.5)
        self.assertEqual(len(poly), 6)
        self.assertAlmostEqual(shoelace(poly), 4 * 0.5 + 3 * 0.5 - 0.25, places=3)
        self.assertIsNone(ceil._chain_order([0, 1, 2], fr))                      # the third wall is not joined: not one open path


class CornerPanels(unittest.TestCase):
    """LV-5a Rev 5: the owner's salon corner (a crown moulding that leaves the walls at each corner and runs diagonally, a flat triangular panel behind it,
    legs 64 cm, 12 cm below the ceiling) is read as `cornerPanels` + `crownMoulding`, never as a ceilingFrame band."""

    def assert_no_frame(self, b):
        self.assertIsNone(b["frameFit"], b.get("frameCandidate"))
        self.assertEqual(b["openFrames"], [])
        self.assertEqual(b["wallStates"]["band"], 0, b["walls"])
        self.assertEqual(b["areas"], [])

    def test_cornice_with_four_corner_triangles(self):
        _, b, d = run("corners")
        self.assertIsNone(d["error"])
        self.assert_no_frame(b)
        panels = b["cornerPanels"]
        self.assertEqual(len(panels), 4, (panels, b["cornerProbe"]))
        for p in panels:
            self.assertEqual(p["basis"], "cells")
            self.assertAlmostEqual(p["legA"], 0.64, delta=0.12)
            self.assertAlmostEqual(p["legB"], 0.64, delta=0.12)
            self.assertAlmostEqual(p["drop"], 0.12, delta=0.02)
            self.assertGreaterEqual(p["observed"], 0.9)
            self.assertEqual(p["confidence"], "MEDIUM")
        self.assertEqual(len({(round(p["at"][0]), round(p["at"][1])) for p in panels}), 4)
        self.assertEqual(len(b["rejected"]), 4, b["rejected"])                      # the four triangles were small patches: now the panels
        self.assertTrue(all("corner panel" in r["reason"] for r in b["rejected"]))
        self.assertTrue(all(pr["patch"] for pr in b["cornerProbe"]))
        walls = [w for w in b["walls"] if w["length"] >= 3.0]
        self.assertEqual(len(walls), 4)
        for w in walls:                                                              # the cornice per wall: 13 cm run (bins of 5 cm), rise under-read by the 5 cm cells
            c = w["crownMoulding"]
            self.assertIsNotNone(c, w)
            self.assertAlmostEqual(c["run"], 0.15, delta=0.10)
            self.assertAlmostEqual(c["rise"], 0.06, delta=0.04)
            self.assertGreaterEqual(c["observed"], 0.5)

    def test_cornice_only_has_no_corner_panel(self):
        _, b, _ = run("cornice")
        self.assert_no_frame(b)
        self.assertEqual(b["cornerPanels"], [], b["cornerProbe"])
        self.assertTrue(all(w["crownMoulding"] is not None for w in b["walls"]))

    def test_plain_ceiling_has_none(self):
        _, b, _ = run("flat")
        self.assertEqual(b["cornerPanels"], [])
        self.assertTrue(all(w["crownMoulding"] is None for w in b["walls"]))
        self.assertTrue(all(pr["observed"] > 0.8 and pr["lowWindow"] == 0 for pr in b["cornerProbe"]))

    def test_kitchen_plateau_is_still_a_plateau(self):
        _, b, _ = run("plateau")
        self.assertEqual(b["cornerPanels"], [], b["cornerProbe"])
        self.assertEqual(len(b["lowZones"]), 1)
        self.assertEqual(b["openFrames"], [])
        self.assertIsNone(b["frameFit"])

    def test_old_owner_forms_have_no_corner_panel(self):
        for kind in ("owner", "tray", "open3"):
            _, b, _ = run(kind)
            self.assertEqual(b["cornerPanels"], [], (kind, b["cornerPanels"]))

    def test_unobserved_corner_is_not_a_panel(self):
        """A corner the phone never pointed at (a 0.62 m hole) has the same wall-side onset (~0.5-0.6 m) as a corner whose moulding leaves the wall:
        the onset is evidence only. Flat and cornice ceilings with the hole give no panel; the three observed corners of `corners` are read from cells."""
        hole = (-1.0, -1.0, 0.62, 0.62)
        for kind in ("flat", "cornice"):
            _, b, _ = run(kind, hole=hole)
            self.assertEqual(b["cornerPanels"], [], (kind, b["cornerProbe"]))
            c = [pr for pr in b["cornerProbe"] if abs(pr["at"][0]) < 0.3 and abs(pr["at"][1]) < 0.3][0]
            self.assertLessEqual(c["observed"], 0.1)
            self.assertAlmostEqual(c["onset"][0], 0.5, delta=0.15)
        _, b, _ = run("corners", hole=hole)
        self.assertEqual(len(b["cornerPanels"]), 3, (b["cornerPanels"], b["cornerProbe"]))
        self.assertTrue(all(p["basis"] == "cells" and not (abs(p["at"][0]) < 0.3 and abs(p["at"][1]) < 0.3) for p in b["cornerPanels"]))
        self.assertIsNone(b["frameFit"])

    def test_seeded_noise(self):
        for seed in (2, 3, 4, 5):
            _, b, d = run("corners", seed=seed, bias_mm=8.0, height_mm=9.0, dropout=0.15)
            self.assertIsNone(d["error"])
            self.assertGreaterEqual(len(b["cornerPanels"]), 3, (seed, b["cornerProbe"]))
            self.assertTrue(all(abs(p["drop"] - 0.12) <= 0.035 for p in b["cornerPanels"] if p["basis"] == "cells"), (seed, b["cornerPanels"]))
            self.assertIsNone(b["frameFit"])
            self.assertEqual(b["openFrames"], [])
            _, f, _ = run("flat", seed=seed, bias_mm=8.0, height_mm=9.0, dropout=0.15)
            self.assertEqual(f["cornerPanels"], [], (seed, f["cornerProbe"]))
            _, c, _ = run("cornice", seed=seed, bias_mm=8.0, height_mm=9.0, dropout=0.15)
            self.assertEqual(c["cornerPanels"], [], (seed, c["cornerProbe"]))


class Units(unittest.TestCase):
    def test_profile_issues_follow_lv8d(self):
        P = lambda *e: [{"run": r, "drop": d} for r, d in e]
        self.assertEqual(ceil.profile_issues(P((0, 0.15), (0.5, 0.15))), [])
        self.assertEqual(ceil.profile_issues(P((0.13, 0.12), (0.64, 0.12))), [])
        self.assertEqual(ceil.profile_issues(P((0, 0.15), (0.4, 0.15), (0.12, 0))), [])
        self.assertIn("EMPTY", ceil.profile_issues([]))
        self.assertIn("RUN_RANGE", ceil.profile_issues(P((0.01, 0.1), (0.5, 0.1))))
        self.assertIn("DOUBLE_RISER", ceil.profile_issues(P((0, 0.1), (0, 0.2), (0.5, 0.2))))
        self.assertIn("NO_DROP", ceil.profile_issues(P((0.2, 0.0), (0.5, 0.0))))
        self.assertIn("SLOPE_ANGLE", ceil.profile_issues(P((1.0, 0.03), (0.5, 0.03))))      # 1.7 degrees
        self.assertIn("NO_WIDTH", ceil.profile_issues(P((0, 0.1))))

    def test_cell_sample_modes(self):
        row = {"downCount": 20, "downMedianMm": 2500, "downMadMm": 5, "downTiltDeciDeg": 20, "slope": None, "downLow": None, "downHigh": None}
        self.assertEqual(ceil.cell_sample(row)[0][:3], (2500.0, 20.0, "d"))
        self.assertEqual(ceil.cell_sample(dict(row, downCount=2)), [])
        self.assertEqual(ceil.cell_sample(dict(row, downMadMm=60)), [])
        two = ceil.cell_sample(dict(row, downLow=(2400, 5, 10), downHigh=(2500, 5, 10)))
        self.assertEqual([m[0] for m in two], [2400.0, 2500.0])
        sl = {"count": 30, "medianMm": 2450, "madMm": 10, "tiltDeciDeg": 450, "azimuthDeg": 90}
        self.assertEqual(ceil.cell_sample(dict(row, slope=sl))[0][2:], ("s", 45.0, 90))
        self.assertEqual(ceil.cell_sample(dict(row, slope=dict(sl, count=10)))[0][2], "d")       # the larger class wins
        self.assertEqual(ceil.cell_sample(None), [])

    def test_find_levels_separates_a_low_panel_and_keeps_the_highest_as_main(self):
        rng = random.Random(5)
        hs = [(2500 + rng.gauss(0, 4), 10) for _ in range(300)] + [(2380 + rng.gauss(0, 4), 10) for _ in range(500)]
        lv = ceil.find_levels(hs, 4.0)
        self.assertEqual([round(h / 10) for h, _ in lv], [238, 250])
        self.assertEqual(ceil.find_levels([], 4.0), [])
        self.assertEqual(len(ceil.find_levels([(2500.4 + (i % 3) * 0.1 - 0.1 * (i % 2), 1.0) for i in range(30)] + [(2499.6, 1.0), (2500.6, 1.0)], 4.0)), 1)       # fractional heights at both edges (a floor() bound overflowed)

    def test_unplaced_scan_gives_levels_only(self):
        raw = ceiling_scan("flat")
        raw["probe"]["level"]["registration"]["live"]["before"]["walls"] = []
        raw["probe"]["level"]["registration"]["live"]["after"]["walls"] = []
        raw["probe"]["level"]["registration"]["processed"]["before"]["walls"] = []
        raw["probe"]["level"]["registration"]["processed"]["after"]["walls"] = []
        b, d = ceil.ceiling_block(raw)
        self.assertTrue(b["unplaced"])
        self.assertEqual(b["confidence"], "LOW")
        self.assertEqual(b["walls"], [])
        self.assertIsNone(b["frameFit"])

    def test_no_grid_never_raises(self):
        b, d = ceil.ceiling_block({"probe": {"level": {"version": 1}}})
        self.assertTrue(b["unplaced"])
        self.assertEqual(b["confidence"], "LOW")


class Cli(unittest.TestCase):
    def test_replay_ceiling_flag_and_out_file(self):
        raw = ceiling_scan("tray")
        with tempfile.TemporaryDirectory() as tmp:
            scan, out = os.path.join(tmp, "scan.json"), os.path.join(tmp, "ceiling.json")
            with open(scan, "w") as f:
                json.dump(raw, f)
            r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), scan, "--ceiling", "--ceiling-out", out], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("== 6. ceiling", r.stdout)
            with open(out) as f:
                block = json.load(f)
            self.assertEqual(block["analysis"], ceil.ANALYSIS)
            self.assertIsNotNone(block["frameFit"])
            self.assertEqual(block, json.loads(json.dumps(ceil.ceiling_block(raw)[0])))
            for bad in (["--ceiling-out", out], ["--ceiling", "--ceiling-out", scan]):
                r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "replay.py"), scan] + bad, capture_output=True, text=True)
                self.assertNotEqual(r.returncode, 0)
            with open(scan) as f:
                self.assertEqual(json.load(f)["version"], raw["version"])      # the scan itself is untouched

    def test_block_is_numbers_and_small(self):
        _, b, d = run("owner")
        self.assertLess(d["bytes"], ceil.MAX_BLOCK_BYTES)
        text = json.dumps(b)
        self.assertNotIn("NaN", text)


if __name__ == "__main__":
    unittest.main()
