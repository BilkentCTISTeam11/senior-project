#!/usr/bin/env python3
"""Synthetic tests for exterior_analysis.py (spec P3-1c §12.3 "Python"). No real run file is ever read or written:
every run is built in memory here; temporary files go to tempfile (outside the repository).

Run: python3 -I tools/p3/test_exterior_analysis.py -v
"""

import copy
import json
import math
import os
import random
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.realpath(__file__))
sys.path.insert(0, HERE)   # `python3 -I` drops the script directory from sys.path
sys.dont_write_bytecode = True   # no __pycache__ inside the repository

import exterior_analysis as ea  # noqa: E402

REPO = os.path.realpath(os.path.join(HERE, "..", ".."))

# ---------------------------------------------------------------------------------------------------------------
# Synthetic builders


def matrix(yaw, pos):
    """Column-major 4x4 for a rotation about Y (fit convention) plus a translation."""
    c, s = math.cos(yaw), math.sin(yaw)
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, pos[0], pos[1], pos[2], 1]


def pose(world, device, cam_yaw=0.0, tracking="normal", stale=False):
    """Pose JSON of a device at session position `device` (camera fit-yaw cam_yaw rad) read in world `world`
    (a Rigid world -> session)."""
    local = world.inverse().apply(device)
    yaw_j = cam_yaw - world.yaw
    value = {"position": list(local), "yawDegrees": -math.degrees(yaw_j), "matrix": matrix(yaw_j, local),
             "t": 0, "frameTimestamp": 0, "tracking": tracking}
    if stale:
        value["stale"] = True
    return value


def box_walls(x0, x1, z0, z1, floor_y, height=2.5, flip=()):
    """Walls (session frame) of an axis-aligned room; `flip` lists wall indices whose yaw gets +pi."""
    y = floor_y + height / 2
    walls = [{"x": (x0 + x1) / 2, "y": y, "z": z0, "yaw": 0.0, "width": x1 - x0, "height": height},
             {"x": (x0 + x1) / 2, "y": y, "z": z1, "yaw": math.pi, "width": x1 - x0, "height": height},
             {"x": x0, "y": y, "z": (z0 + z1) / 2, "yaw": -math.pi / 2, "width": z1 - z0, "height": height},
             {"x": x1, "y": y, "z": (z0 + z1) / 2, "yaw": math.pi / 2, "width": z1 - z0, "height": height}]
    for i in flip:
        walls[i]["yaw"] += math.pi
    return walls


def element_json(w, ident):
    return {"identifier": ident, "transform": matrix(w["yaw"], (w["x"], w["y"], w["z"])),
            "dimensions": {"x": w["width"], "y": w["height"], "z": 0.0}}


def room_entry(name, walls_session, world, pre, post, t, story, doors_session=(), floor_y=None, gate=None,
               build_error=None, rescan_of=None, hidden=True):
    local = ea.transform_walls(world.inverse(), walls_session)
    local_doors = ea.transform_walls(world.inverse(), list(doors_session))
    frame = {"preRun": pre, "postStart": post, "verdict": "sessionReset"}
    if floor_y is not None:
        frame["floorY"] = floor_y - world.ty
    if hidden:
        # §3: hidden_k - hidden_0 = -(origin_k - origin_0); a constant part is irrelevant.
        frame["hiddenTransforms"] = {"referenceOriginTransform": matrix(0, (0.5 - world.tx, -world.ty, 0.2 - world.tz))}
    metrics = {"index": 0, "startedAtSeconds": t, "buildError": build_error, "story": story, "frame": frame}
    if gate:
        metrics["afterExteriorGate"] = {"result": gate, "didStartSeconds": 1.0, "roomPlanCode": None, "error": None}
    entry = {"name": name, "metrics": metrics,
             "room": None if build_error else {"story": story,
                                                "walls": [element_json(w, "w%d" % i) for i, w in enumerate(local)],
                                                "doors": [element_json(d, "d%d" % i) for i, d in enumerate(local_doors)]}}
    if rescan_of is not None:
        entry["rescanOf"] = rescan_of
    return entry


def fit_json(rigid, rms=3.0):
    return {"yawDegrees": round(math.degrees(rigid.yaw), 2),
            "translationCm": {"x": round(rigid.tx * 100, 2), "y": round(rigid.ty * 100, 2), "z": round(rigid.tz * 100, 2)},
            "rmsCm": rms}


class Taps:
    """Run-wide tap ids and groups."""

    def __init__(self):
        self.next_id = 1
        self.next_group = 1

    def group(self):
        g = self.next_group
        self.next_group += 1
        return g

    def tap(self, world, label, group, point, cam, t, seg, side=None, target=None, cladding=None, repeat_of=None,
            far=False, tracking="normal", anchor_shift=None):
        inv = world.inverse()
        p_local, c_local = inv.apply(point), inv.apply(cam)
        d = ea.vsub(p_local, c_local)
        n = ea.vlen(d)
        tap = {"id": self.next_id, "label": label, "group": group, "side": side, "target": target,
               "cladding": cladding, "t": t, "ext": seg, "tracking": tracking,
               "ray": {"origin": list(c_local), "direction": [v / n for v in d]},
               "hits": [] if far else [{"method": "estimatedPlane", "point": list(p_local), "distanceM": n}],
               "point": None if far else list(p_local), "camera": {"position": list(c_local), "yawDegrees": 0},
               "repeatOf": repeat_of, "anchorName": None if far else "p3c-1-%d" % self.next_id, "anchorPoint": None,
               "anchorShiftCm": anchor_shift}
        self.next_id += 1
        return tap


def segment(index, t0, t1, after_rooms, pre, post, taps, planes=(), refused=None):
    return {"index": index, "startedAtSeconds": t0, "endedAtSeconds": t1, "endedBy": "finish",
            "afterRooms": after_rooms, "refused": refused, "configSource": "fresh",
            "entry": {"preRun": pre, "postRun": post, "entryGapMs": 30, "framesAdvancingAfterRun": True,
                      "trackingAfterRunMs": 200},
            "previewMode": "captureView", "tracking": {"normal": t1 - t0}, "thermalSeconds": {"nominal": t1 - t0},
            "taps": list(taps), "planes": list(planes)}


# The synthetic sloped house (session frame = exterior segment 0's world). Footprint 10 x 7.2 m, street facade at
# z = 0 (storey 1 meets the ground, ground y 0, step 15 cm), garden facade at z = 7.2 (storey 2 meets the ground,
# ground y 3.005, step 20 cm). Walls 30 cm thick; RoomPlan walls are the interior faces.
STEP_STREET, STEP_GARDEN = 0.15, 0.20
FLOOR1 = STEP_STREET
FLOOR2 = FLOOR1 + 3.055
FLOOR3 = FLOOR1 + 5.96
GROUND_GARDEN = FLOOR2 - STEP_GARDEN
G_TRUE = ea.Rigid(math.radians(20), 1.2, 0.05, -3.4)        # session -> structure frame
TAPES = {"baselineM": 7.5, "overhangCm": 120.0, "gardenCm": [1000, 500, 1000], "revealCm": 20.0,
         "stepStreetCm": 15.0, "stepGardenCm": 20.0, "carportCm": 290.0}


def house_run(extra_group=False, door=True, stairs_shift=0.6, fit_yaw_noise=None, porch_name="entrance"):
    rng = random.Random(7)

    def noise(scale=0.01):
        return rng.uniform(-scale, scale)

    taps = Taps()
    s0 = ea.Rigid()
    t0 = []
    # Checkpoint and baseline (0 mark, L mark), then D3 repeats of the 0 mark.
    checkpoint = (5.0, GROUND_GARDEN, 9.5)
    g = taps.group()
    first_check = taps.tap(s0, "checkpoint", g, checkpoint, (5, 4.4, 10.5), 1, 0)
    t0.append(first_check)
    gb = taps.group()
    zero = taps.tap(s0, "baseline", gb, (1.0, 0.0, -3.0), (1.0, 1.2, -3.3), 2, 0)
    t0 += [zero, taps.tap(s0, "baseline", gb, (8.5, 0.0, -3.0), (8.5, 1.2, -3.3), 3, 0)]
    for k in range(3):
        t0.append(taps.tap(s0, "baseline", gb, (1.0 + noise(), 0.0, -3.0 + noise()), (1.2, 1.2, -3.6), 4 + k, 0,
                           repeat_of=zero["id"]))
    # Facade loop: street, flank east, garden (reverse), flank west.
    facades = [("street", "stone", [(x, 0.0, 0.0) for x in (0.3, 3.5, 6.5, 9.7)], (0, 0, -3)),
               ("flank", "render", [(10.0, GROUND_GARDEN * z / 7.2, z) for z in (0.3, 2.5, 4.8, 6.9)], (3, 0, 0)),
               ("garden", "render", [(x, GROUND_GARDEN, 7.2) for x in (9.7, 6.5, 3.5, 0.3)], (0, 0, 3)),
               ("flank", "stone", [(0.0, 1.5, z) for z in (6.9, 4.5, 2.5, 0.3)], (-3, 0, 0))]
    if extra_group:   # a retaining wall tapped as a facade by mistake: 3 m in front of the street facade
        facades.append(("street", "stone", [(x, 0.0, -3.0) for x in (1.0, 4.0, 7.0)], (0, 0, -3)))
    first_base = None
    t = 10
    for side, cladding, points, out in facades:
        g = taps.group()
        for p in points:
            p = (p[0] + (noise() if out[0] == 0 else 0), p[1], p[2] + (noise() if out[2] == 0 else 0))
            cam = (p[0] + out[0], 1.4 + p[1], p[2] + out[2])
            tap = taps.tap(s0, "facadeCorner", g, p, cam, t, 0, side=side, cladding=cladding, anchor_shift=0.5)
            first_base = first_base or tap
            t0.append(tap)
            t += 1
    t0.append(taps.tap(s0, "facadeCorner", first_base["group"], (0.3 + 0.03, 0.0, 0.0), (0.3, 1.4, -3), 60, 0,
                       side="street", repeat_of=first_base["id"]))
    # Floor lines (line targets): street storey 2, garden storey 3; rays aimed at points 2 m apart along the edge.
    g = taps.group()
    t0.append(taps.tap(s0, "floorLine", g, (3, FLOOR2, 0), (3, 1.5, -2), 61, 0, side="street", target="s2", far=True))
    t0.append(taps.tap(s0, "floorLine", g, (5, FLOOR2, 0), (5, 1.5, -6), 62, 0, side="street", target="s2", far=True))
    g = taps.group()
    t0.append(taps.tap(s0, "floorLine", g, (4, FLOOR3, 7.2), (4, 4.5, 9.2), 63, 0, side="garden", target="s3",
                       far=True))
    t0.append(taps.tap(s0, "floorLine", g, (6, FLOOR3, 7.2), (6, 4.5, 13.2), 64, 0, side="garden", target="s3",
                       far=True))
    # Balcony underside (point target, H0) and roof edge (informational).
    g = taps.group()
    under = (2.0, 2.9, -1.5)
    t0.append(taps.tap(s0, "floorLine", g, under, (-1, 1.5, -4), 65, 0, side="street", target="underside", far=True))
    t0.append(taps.tap(s0, "floorLine", g, under, (3, 1.5, -5.5), 66, 0, side="street", target="underside", far=True))
    g = taps.group()
    t0.append(taps.tap(s0, "roofEdge", g, (2, 12, -0.5), (2, 1.5, -6), 67, 0, side="street", far=True))
    t0.append(taps.tap(s0, "roofEdge", g, (4, 12, -0.5), (4, 1.5, -10), 68, 0, side="street", far=True))
    # Balcony overhang (1.2 m), outlines, shared door (jambs at the floor line, outside face 20 cm in front of the door).
    g = taps.group()
    for i, (x, dz) in enumerate(((1, -1.2), (2, -1.25), (3, -1.18))):
        t0.append(taps.tap(s0, "balconyOverhang", g, (x, 3.0, dz), (x, 1.5, -4), 69 + i, 0))
    for pts, label in (([(0, GROUND_GARDEN, 9), (10, GROUND_GARDEN, 9), (10, GROUND_GARDEN, 14), (0, GROUND_GARDEN, 14)],
                        "gardenBoundary"),
                       ([(0, 2.5, 15), (10, 2.5, 15), (10, 2.5, 18)], "gardenBoundary"),
                       ([(0.5, 0, -0.5), (4, 0, -0.5), (4, 0, -5), (0.5, 0, -5)], "carPort")):
        g = taps.group()
        for i, p in enumerate(pts):
            t0.append(taps.tap(s0, label, g, p, (p[0], p[1] + 1.4, p[2] - 1), 72 + i, 0))
    if door:
        g = taps.group()
        for x in (4.55, 5.45):
            t0.append(taps.tap(s0, "sharedDoor", g, (x, FLOOR2, 8.8), (5, 4.5, 11), 80, 0, side="garden"))
    t0.append(taps.tap(s0, "checkpoint", first_check["group"], (5.02, GROUND_GARDEN, 9.49), (5, 4.4, 10.5), 89, 0,
                       repeat_of=first_check["id"]))
    planes = [{"index": 0, "alignment": "vertical", "classification": "wall", "center": [5, 1.5, 0.02],
               "yawDegrees": 1.0, "extent": [8, 3]},
              {"index": 1, "alignment": "vertical", "classification": "wall", "center": [5, 4.5, 7.18],
               "yawDegrees": 180.5, "extent": [8, 3]}]
    seg0 = segment(0, 0, 95, 0, None, pose(s0, (5, 4.4, 10.5)), t0, planes)

    # Rooms in start order: porch (storey 2), bedroom (storey 2), stairs (storey 1), salon (storey 1).
    porch_walls = box_walls(4.1, 5.9, 7.3, 8.6, FLOOR2)
    porch_door = [{"x": 5.0, "y": FLOOR2 + 1.0, "z": 8.6, "yaw": 0.0, "width": 0.9, "height": 2.0}]
    specs = [(porch_name, porch_walls, porch_door, (5, FLOOR2 + 1.4, 8.0), 1, 100, "passed"),
             ("bedroom", box_walls(0.3, 9.7, 0.3, 6.9, FLOOR2, flip=(0, 3)), [], (5, FLOOR2 + 1.4, 5.0), 1, 200, None),
             ("stairs", box_walls(0.3, 2.3, 0.3, 3.3, FLOOR1), [], (1.3, FLOOR1 + 1.4, 1.8), 0, 300, None),
             ("salon", box_walls(0.3, 9.7, 0.3, 6.9, FLOOR1, flip=(1,)), [], (6, FLOOR1 + 1.4, 3.0), 0, 400, None)]
    rooms, rows, structure = [], [], []
    previous = s0
    worlds = []
    for i, (name, walls, doors, device, story, t, gate) in enumerate(specs):
        world = ea.Rigid(0.0, device[0] - 0.01, device[1], device[2] + 0.01)   # origin reset at the device
        rooms.append(room_entry(name, walls, world, pose(previous, device), pose(world, device), t, 0, doors,
                                floor_y=walls[0]["y"] - 1.25, gate=gate))
        fit = G_TRUE.compose(world)
        if name == "stairs":
            fit = ea.Rigid(0, stairs_shift, 0, 0).compose(fit)
        if fit_yaw_noise and name in fit_yaw_noise:
            fit = ea.Rigid(math.radians(fit_yaw_noise[name])).compose(fit)
        rows.append({"input": i, "room": i, "structureRoom": i, "byIdentifier": 0, "matchedWalls": 4,
                     "translationCm": 0, "rotationDegrees": 0, "rmsCm": 3.0, "fit": fit_json(fit)})
        structure.append({"story": story, "walls": []})
        previous = world
        worlds.append(world)
    # Second exterior segment: checkpoint repeats and the late baseline. The probe's own run shifts by 4 mm.
    s1 = ea.Rigid(0.0, previous.tx + 0.004, previous.ty, previous.tz - 0.003)
    dev = (5, 4.4, 10.5)
    t1 = [taps.tap(s1, "checkpoint", first_check["group"], (5.01, GROUND_GARDEN, 9.51), dev, 502, 1,
                   repeat_of=first_check["id"])]
    gb2 = taps.group()
    t1 += [taps.tap(s1, "baseline", gb2, (1.0, 0.0, -3.0), (1.0, 1.2, -3.3), 584, 1),
           taps.tap(s1, "baseline", gb2, (8.505, 0.0, -3.0), (8.5, 1.2, -3.3), 585, 1),
           taps.tap(s1, "checkpoint", first_check["group"], (5.0, GROUND_GARDEN, 9.52), dev, 588, 1,
                    repeat_of=first_check["id"])]
    # Second-segment checks (protocol step 11): a new facade group 5 cm off the street line plus a repeat 3 cm off,
    # and the shared door again 2 cm off. They must stay out of the footprint and the door fit.
    gf = taps.group()
    t1 += [taps.tap(s1, "facadeCorner", gf, (x, 0.0, -0.05), (x, 1.4, -3), 520 + x, 1, side="street")
           for x in (2.0, 7.0)]
    t1.append(taps.tap(s1, "facadeCorner", first_base["group"], (0.3, 0.0, -0.03), (0.3, 1.4, -3), 530, 1,
                       side="street", repeat_of=first_base["id"]))
    if door:
        gd = taps.group()
        t1 += [taps.tap(s1, "sharedDoor", gd, (x, FLOOR2, 8.82), (5, 4.5, 11), 540, 1, side="garden")
               for x in (4.55, 5.45)]
    seg1 = segment(1, 500, 590, 4, pose(previous, dev), pose(s1, dev), t1)
    refused = segment(2, 450, 450, 4, None, None, [], refused="battery")
    samples = []
    for k in range(95):   # a walk around the house at 3 m standoff, in segment 0's world
        a = 2 * math.pi * k / 95
        samples.append({"t": k, "phase": "exterior", "room": None, "ext": 0, "tracking": "normal",
                        "cam": [5 + 8 * math.cos(a), 1.4, 3.6 + 6.6 * math.sin(a)]})
    run = {"version": 3, "rooms": rooms, "samples": samples, "session": {"notAvailableIntervals": []},
           "mergeMovement": {"frame": "perRoom", "rooms": rows},
           "structure": {"ok": True, "result": {"rooms": structure}},
           "exterior": {"options": {"startWith": "exterior", "overlay": "0"}, "segments": [seg0, refused, seg1]}}
    return run


def placed_groups(points_by_group):
    return [{"group": i + 1, "side": side, "cladding": None, "points": pts, "cameras": cams}
            for i, (side, pts, cams) in enumerate(points_by_group)]


def rect_groups(noise=0.0, seed=1, drop=None):
    """Walking-ordered facade groups of a 10 x 7.2 m rectangle with noisy base taps."""
    rng = random.Random(seed)

    def n():
        return rng.uniform(-noise, noise)

    specs = [("street", [(x + n(), 0, n()) for x in (0.2, 3.3, 6.6, 9.8)], (0, -3)),
             ("flank", [(10 + n(), 0, z + n()) for z in (0.2, 2.4, 4.9, 7.0)], (3, 0)),
             ("garden", [(x + n(), 0, 7.2 + n()) for x in (9.8, 6.0, 3.0, 0.2)], (0, 3)),
             ("flank", [(n(), 0, z + n()) for z in (7.0, 4.4, 2.0, 0.2)], (-3, 0))]
    if drop is not None:
        specs.pop(drop)
    return placed_groups([(side, pts, [(p[0] + o[0], 1.4, p[2] + o[1]) for p in pts]) for side, pts, o in specs])


# ---------------------------------------------------------------------------------------------------------------
# Tests


class ParityTests(unittest.TestCase):
    def test_apply_fit_parity_fixture(self):
        with open(os.path.join(HERE, "fixtures", "apply_fit_parity.json"), "r", encoding="utf-8") as fh:
            fixture = json.load(fh)
        moved = ea.apply_fit(fixture["fit"], fixture["walls"])
        self.assertEqual(len(moved), len(fixture["expected"]))
        for got, want in zip(moved, fixture["expected"]):
            for key in ("x", "y", "z"):
                self.assertLess(abs(got[key] - want[key]), 0.001, key)
            self.assertLess(abs(got["yaw"] - want["yaw"]), 1e-6)


class FootprintTests(unittest.TestCase):
    def test_line_fit_and_corners_on_7_2_by_10_house(self):
        fp = ea.build_footprint(rect_groups(noise=0.015, seed=3))
        self.assertTrue(fp["closed"])
        lengths = [f["length"] for f in fp["facades"]]
        for got, want in zip(lengths, (10.0, 7.2, 10.0, 7.2)):
            self.assertAlmostEqual(got, want, delta=0.04)
        self.assertAlmostEqual(fp["area"], 72.0, delta=0.6)
        self.assertAlmostEqual(fp["perimeter"], 34.4, delta=0.1)
        for f in fp["facades"]:
            self.assertLess(f["rms"], 0.015)
        for angle in fp["cornerAnglesDeg"]:
            self.assertAlmostEqual(angle, 90, delta=1)

    def test_outward_normals_point_to_the_cameras(self):
        fp = ea.build_footprint(rect_groups())
        street, east = fp["facades"][0], fp["facades"][1]
        self.assertLess(street["n"][1], -0.99)    # street cameras at z < 0
        self.assertGreater(east["n"][0], 0.99)

    def test_open_footprint_one_group_missing(self):
        fp = ea.build_footprint(rect_groups(drop=3))
        self.assertFalse(fp["closed"])
        self.assertIsNone(fp["polygon"])
        self.assertIsNone(fp["facades"][0]["length"])
        self.assertAlmostEqual(fp["facades"][1]["length"], 7.2, delta=0.01)
        self.assertIsNone(fp["facades"][2]["length"])
        report = ea.footprint_report(fp)
        self.assertEqual(report["facadeCount"], 3)
        self.assertIsNone(report["perimeterCm"])


class SlopedHouseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.house = house_run()
        cls.report = ea.analyze(copy.deepcopy(cls.house), dict(TAPES))

    def test_ground_lines_per_side_and_slope_h4(self):
        self.assertAlmostEqual(self.report["groundStepCm"]["gardenMinusStreetCm"], GROUND_GARDEN * 100, delta=0.5)
        h4 = self.report["slope"]
        self.assertAlmostEqual(h4["expectedCm"], 305.5 + 15 - 20, delta=0.01)
        self.assertTrue(h4["pass"])
        self.assertTrue(self.report["metrics"]["H4"]["pass"])

    def test_h1_per_side_references(self):
        rows = {r["target"]: r for r in self.report["heights"]["floorLines"]}
        street, garden = rows["s2"], rows["s3"]
        self.assertEqual(street["side"], "street")
        self.assertAlmostEqual(street["expectedCm"], 305.5 + 15, delta=0.01)
        self.assertAlmostEqual(street["heightCm"], 320.5, delta=1)
        self.assertTrue(street["pass"])
        self.assertEqual(garden["side"], "garden")
        self.assertAlmostEqual(garden["expectedCm"], 596 - 305.5 + 20, delta=0.01)
        self.assertAlmostEqual(garden["heightCm"], 310.5, delta=1)
        self.assertTrue(garden["pass"])
        self.assertTrue(self.report["metrics"]["H1"]["pass"])

    def test_flank_taps_never_enter_ground_y(self):
        taps, _ = ea.place_taps(self.house, ea.build_chain(self.house))
        before = ea.ground_y(taps)
        for t in taps:
            if t["label"] == "facadeCorner" and t["side"] == "flank":
                t["p"] = (t["p"][0], 50.0, t["p"][2])
        self.assertEqual(ea.ground_y(taps), before)
        self.assertAlmostEqual(before["street"], 0.0, delta=1e-9)
        self.assertAlmostEqual(before["garden"], GROUND_GARDEN, delta=1e-9)

    def test_overhang_to_the_fitted_line(self):
        self.assertAlmostEqual(self.report["overhang"]["medianCm"], 120, delta=1.5)
        self.assertTrue(self.report["overhang"]["pass"])

    def test_h0_carport_underside(self):
        row = self.report["heights"]["underside"][0]
        self.assertEqual(row["rejected"], [])
        self.assertAlmostEqual(row["heightCm"], 290, delta=1)
        self.assertTrue(self.report["metrics"]["H0"]["pass"])

    def test_a1_against_the_matching_storey(self):
        a1 = self.report["sameSession"]["a1"]
        self.assertTrue(a1["ok"])
        self.assertEqual(a1["street"]["storey"], 1)
        self.assertEqual(a1["garden"]["storey"], 2)
        self.assertTrue(a1["street"]["pass"] and a1["garden"]["pass"])
        self.assertTrue(self.report["metrics"]["A1 separatePass"]["pass"])

    def test_metrics_overview(self):
        m = self.report["metrics"]
        for name in ("F1", "F2", "F3", "F4", "G1", "G2", "G3", "D1", "D2", "D3", "D4", "T1", "T2", "S1", "S2",
                     "A1 sameSession", "A2 sameSession", "A2 separatePass"):
            self.assertTrue(m[name]["pass"], name)
        self.assertEqual(self.report["frame"], "session")
        self.assertEqual(self.report["terraceStepsCm"], [rnd_cm(2.5 - GROUND_GARDEN)])

    def test_report_holds_no_coordinates(self):
        text = json.dumps(self.report)
        for key in ('"point"', '"position"', '"origin"', '"p0"', '"polygon"', '"center"', '"cam"', '"matrix"'):
            self.assertNotIn(key, text)

    def test_text_table(self):
        table = ea.text_table(self.report)
        self.assertIn("S2", table)
        self.assertIn("A1 sameSession", table)


def rnd_cm(m):
    return round(m * 100, 2)


class HeightSolveTests(unittest.TestCase):
    LINE = {"p0": (0.0, 0.0), "d": (1.0, 0.0), "n": (0.0, 1.0)}   # facade along X at z = 0, outside at z > 0

    def ray(self, cam, target):
        d = ea.vsub(target, cam)
        n = ea.vlen(d)
        return cam, tuple(v / n for v in d)

    def test_section_solve_two_points_along_the_edge(self):
        # Edge 9 m up and 0.4 m in front of the facade; positions 6 m and 10 m from the facade, aimed 2 m apart.
        rays = [self.ray((0, 1.5, 6), (0, 9, 0.4)), self.ray((2, 1.5, 10), (2, 9, 0.4))]
        sol = ea.section_solve(rays, self.LINE)
        self.assertEqual(sol["rejected"], [])
        self.assertLess(abs(sol["h"] - 9.0), 0.01)
        self.assertLess(abs(sol["e"] - 0.4), 0.01)
        self.assertAlmostEqual(sol["distanceDiffM"], 4.0, delta=1e-9)

    def test_side_step_pair_is_rejected(self):
        rays = [self.ray((0, 1.5, 6), (0, 9, 0.4)), self.ray((4, 1.5, 7), (4, 9, 0.4))]
        sol = ea.section_solve(rays, self.LINE)
        self.assertIn("stepBack", sol["rejected"])

    def test_section_miss_rejection(self):
        rays = [self.ray((0, 1.5, 6), (0, 9, 0.4)), self.ray((2, 1.5, 10), (2, 9, 0.4)),
                self.ray((1, 1.5, 8), (1, 9.6, 0.4))]
        sol = ea.section_solve(rays, self.LINE)
        self.assertGreater(sol["sectionMissCm"], 15)
        self.assertIn("sectionMiss", sol["rejected"])

    def test_ray_angle_rejection(self):
        # Second position farther back but almost on the first ray's line: projected rays nearly parallel.
        rays = [self.ray((0, 1.5, 6), (0, 9, 0.4)), self.ray((1, -3.0, 9.5), (1, 9, 0.4))]
        sol = ea.section_solve(rays, self.LINE)
        self.assertLess(sol["angleDeg"], 10)
        self.assertIn("rayAngle", sol["rejected"])
        self.assertNotIn("stepBack", sol["rejected"])

    def test_point_triangulation_h0(self):
        target = (2.0, 2.9, -1.5)
        rays = [self.ray((0, 1.5, -4), target), self.ray((4, 1.5, -4), target)]
        tri = ea.triangulate(*rays)
        self.assertEqual(tri["rejected"], [])
        self.assertLess(ea.vlen(ea.vsub(tri["point"], target)), 0.01)
        self.assertAlmostEqual(tri["baselineM"], 4.0, delta=1e-9)
        close = ea.triangulate(self.ray((0, 1.5, -4), target), self.ray((1, 1.5, -4), target))
        self.assertIn("baseline", close["rejected"])

    def test_facade_ray(self):
        hit = ea.facade_ray((0, 1.5, 6), ea.vscale((0, 7.5, -6), 1 / math.hypot(7.5, 6)), self.LINE)
        self.assertAlmostEqual(hit[1], 9.0, places=6)
        self.assertAlmostEqual(hit[2], 0.0, places=6)
        self.assertIsNone(ea.facade_ray((0, 1.5, 6), (0, 0.6, 0.8), self.LINE))   # looking away


class ChainTests(unittest.TestCase):
    def two_rooms(self, yaw_after):
        s0 = ea.Rigid()
        w1 = ea.Rigid(math.radians(yaw_after), 4.0, 1.4, -2.0)
        dev = (4.0, 1.4, -2.0)
        rooms = [room_entry("salon", box_walls(0, 4, 0, 4, 0), s0, None, pose(s0, (2, 1.4, 2)), 10, 0),
                 room_entry("kitchen", box_walls(0, 4, 0, 4, 0), w1, pose(s0, dev, 0.3), pose(w1, dev, 0.3), 20, 0)]
        return {"version": 3, "rooms": rooms, "exterior": {"segments": []}}, w1

    def test_small_link_yaw_is_zeroed(self):
        run, _ = self.two_rooms(0.6)
        chain = ea.build_chain(run)
        row = chain["events"][1]
        self.assertAlmostEqual(row["linkYawDegrees"], 0.6, delta=0.01)
        self.assertFalse(row["yawApplied"])
        self.assertEqual(chain["transforms"][("room", 1)].yaw, 0.0)

    def test_three_degree_link_is_applied_and_flagged(self):
        run, w1 = self.two_rooms(3.0)
        chain = ea.build_chain(run)
        row = chain["events"][1]
        self.assertTrue(row["yawApplied"])
        rigid = chain["transforms"][("room", 1)]
        self.assertAlmostEqual(rigid.yaw_degrees, 3.0, delta=1e-6)
        p = (7.0, 0.5, 3.0)
        self.assertLess(ea.vlen(ea.vsub(rigid.apply(w1.inverse().apply(p)), p)), 1e-6)

    def all_entries_run(self, stale_room=None, missing_room=None):
        """Rooms: built, rescan, failed, discarded, built; then an exterior segment. Every entry ran a RoomPlan run
        and reset the origin at the device."""
        s0 = ea.Rigid()
        devices = [(1, 1.4, 1), (3, 1.4, 1.5), (6, 1.4, 0.5), (8, 1.4, 4), (2, 1.4, 6)]
        kinds = [{}, {"rescan_of": 0}, {"build_error": "roomCaptureFailed"}, {"build_error": "discardedAtEnd"}, {}]
        rooms, previous = [], None
        for i, (dev, kind) in enumerate(zip(devices, kinds)):
            # The first entry's world is the session frame by definition.
            world = ea.Rigid() if i == 0 else ea.Rigid(0.0, dev[0], dev[1], dev[2])
            pre = None if i == 0 or i == missing_room else pose(previous, dev)
            post = pose(world, dev, stale=(i == stale_room))
            rooms.append(room_entry("salon", box_walls(0, 3, 0, 3, 0), world, pre, post, 10 * (i + 1), 0, **kind))
            previous = world
        seg_world = ea.Rigid(0.0, 9.0, 1.4, 9.0)
        dev = (9.0, 1.4, 9.0)
        taps = Taps()
        target = (12.0, 0.0, 12.0)
        tap = taps.tap(seg_world, "checkpoint", 1, target, (11, 1.4, 11), 80, 0)
        base = [taps.tap(seg_world, "facadeCorner", 2, (x, 0.0, 14.0), (x, 1.4, 17.0), 81 + x, 0, side="street")
                for x in (10.0, 13.0)]
        seg = segment(0, 70, 90, 5, pose(previous, dev), pose(seg_world, dev), [tap] + base)
        return {"version": 3, "rooms": rooms, "exterior": {"segments": [seg]}}, target

    def placed_checkpoint(self, run):
        chain = ea.build_chain(run)
        taps, frame = ea.place_taps(run, chain)
        return chain, [t for t in taps if t["label"] == "checkpoint"]

    def test_chain_over_all_entries_places_a_later_segment(self):
        run, target = self.all_entries_run()
        chain, taps = self.placed_checkpoint(run)
        self.assertFalse(chain["broken"])
        self.assertEqual([e["kind"] for e in chain["events"]], ["room"] * 5 + ["segment"])
        self.assertLess(ea.vlen(ea.vsub(taps[0]["p"], target)), 0.002)
        # Regression: skipping the failed room (or the rescan, or the discarded room) shifts the segment.
        for skip in (1, 2, 3):
            skipped = copy.deepcopy(run)
            del skipped["rooms"][skip]
            _, moved = self.placed_checkpoint(skipped)
            self.assertGreater(ea.vlen(ea.vsub(moved[0]["p"], target)), 0.5, skip)

    def test_stale_pose_breaks_every_later_item(self):
        run, _ = self.all_entries_run(stale_room=2)
        chain = ea.build_chain(run)
        states = [e["chain"] for e in chain["events"]]
        self.assertEqual(states, ["ok", "ok", "broken", "broken", "broken", "broken"])
        self.assertIn("postStart.stale", chain["events"][2]["reasons"])
        self.assertIsNone(chain["transforms"][("segment", 0)])
        taps, frame = ea.place_taps(run, chain)
        self.assertEqual(frame, "segment 0")    # falls back to the segment's own world (footprintFit path)

    def test_missing_pose_breaks_every_later_item(self):
        run, _ = self.all_entries_run(missing_room=1)
        chain = ea.build_chain(run)
        self.assertEqual([e["chain"] for e in chain["events"]], ["ok"] + ["broken"] * 5)
        self.assertIn("preRun.missing", chain["events"][1]["reasons"])

    def test_refused_segments_are_skipped(self):
        run = house_run()
        kinds = [(e["kind"], e["index"]) for e in ea.build_chain(run)["events"]]
        self.assertNotIn(("segment", 2), kinds)
        self.assertEqual(kinds[0], ("segment", 0))


class AlignmentTests(unittest.TestCase):
    def test_structure_alignment_recovers_g_and_s2(self):
        run = house_run()
        chain = ea.build_chain(run)
        records = ea.room_records(run, ea.room_storeys(run))
        sa = ea.structure_alignment(records, chain)
        self.assertTrue(sa["ok"])
        self.assertAlmostEqual(sa["rigid"].yaw_degrees, 20.0, delta=0.02)
        self.assertLess(math.hypot(sa["rigid"].tx - G_TRUE.tx, sa["rigid"].tz - G_TRUE.tz), 0.01)
        self.assertEqual({e["room"]: e["reason"] for e in sa["excluded"]}, {2: "stairs"})
        self.assertLess(sa["s2"]["medianCm"], 1)
        self.assertLess(sa["s2"]["maxCm"], 1)
        self.assertLess(sa["s2"]["yawSpreadDeg"], 0.05)
        self.assertTrue(sa["s2"]["pass"])
        # A 2° error on one room's StructureBuilder fit breaks the yaw-spread part of S2.
        bad = house_run(fit_yaw_noise={"bedroom": 2.0})
        sa_bad = ea.structure_alignment(ea.room_records(bad, ea.room_storeys(bad)), ea.build_chain(bad))
        self.assertGreater(sa_bad["s2"]["yawSpreadDeg"], 1.5)
        self.assertFalse(sa_bad["s2"]["pass"])

    def test_outer_walls_normals_away_from_centroid(self):
        rng = random.Random(4)
        walls = box_walls(0, 4, 0, 3, 0)
        for w in walls:
            if rng.random() < 0.5:
                w["yaw"] += math.pi
        rooms = [{"room": 0, "name": "salon", "storey": 1, "walls": walls},
                 {"room": 1, "name": "kitchen", "storey": 1, "walls": box_walls(4.1, 7, 0, 3, 0, flip=(2,))}]
        outer = ea.outer_walls(rooms)
        self.assertEqual(len(outer), 6)    # the partition pair (x = 4 / 4.1) is interior
        for w in outer:
            centre = (2, 1.5) if w["room"] == 0 else (5.55, 1.5)
            rel = (w["c"][0] - centre[0], w["c"][2] - centre[1])
            self.assertGreater(rel[0] * w["n"][0] + rel[1] * w["n"][1], 0)

    def test_facade_group_rejection_same_session_only(self):
        report = ea.analyze(house_run(extra_group=True), dict(TAPES))
        rejected = report["sameSession"]["rejectedGroups"]
        self.assertEqual(len(rejected), 1)
        self.assertEqual(rejected[0]["side"], "street")
        self.assertAlmostEqual(rejected[0]["distanceCm"], 330, delta=3)
        self.assertTrue(report["sameSession"]["footprint"]["closed"])
        self.assertEqual(report["sameSession"]["footprint"]["facadeCount"], 4)
        self.assertTrue(report["metrics"]["A1 sameSession"]["pass"])
        # Separate-pass path: no rejection, all five groups used (the footprint stays open).
        self.assertEqual(report["footprint"]["facadeCount"], 5)
        self.assertNotIn("rejectedGroups", report["separatePass"])
        self.assertFalse(report["separatePass"]["a1"]["ok"])

    def test_footprint_fit_30cm_and_door_disambiguation(self):
        report = ea.analyze(house_run(), dict(TAPES))
        ff = report["separatePass"]["footprintFit"]
        self.assertTrue(ff["ok"])
        self.assertAlmostEqual(ff["thicknessCm"], 30, delta=1.5)
        self.assertAlmostEqual(ff["transform"]["yawDegrees"], -20, delta=0.3)
        self.assertTrue(ff["symmetric"])           # 0° and 180° fit the rectangle equally
        self.assertTrue(ff["doorResolved"])
        self.assertFalse(ff["ambiguous"])
        self.assertLess(ff["doorDistanceCm"], 30)
        self.assertLess(report["agreement"]["structureVsFootprint"]["shiftCm"], 5)
        # Without the shared door the 180° twin cannot be resolved.
        no_door = ea.analyze(house_run(door=False), dict(TAPES))["separatePass"]["footprintFit"]
        self.assertTrue(no_door["ambiguous"])
        self.assertGreaterEqual(no_door["equivalentCandidates"], 2)

    def test_door_alignment_with_reveal_offset(self):
        report = ea.analyze(house_run(), dict(TAPES))
        da = report["doorAlignment"]
        self.assertTrue(da["ok"])
        self.assertEqual(da["room"], 0)
        self.assertAlmostEqual(da["transform"]["yawDegrees"], -20, delta=0.05)
        self.assertAlmostEqual(da["jambDistanceCm"], 90, delta=0.1)
        self.assertLess(report["agreement"]["structureVsDoor"]["shiftCm"], 2)
        self.assertAlmostEqual(da["transform"]["translationVerticalCm"], -5, delta=0.5)
        # Ignoring the reveal (0 cm) moves the door alignment by the 20 cm reveal depth.
        tapes = dict(TAPES)
        tapes["revealCm"] = 0
        off = ea.analyze(house_run(), tapes)
        self.assertAlmostEqual(off["agreement"]["structureVsDoor"]["shiftCm"], 20, delta=2)

    def test_a1_a2_containment_and_gaps(self):
        fp = ea.build_footprint(rect_groups())
        rooms = [{"room": 0, "name": "salon", "storey": 1, "walls": box_walls(0.3, 9.7, 0.3, 6.9, 0)},
                 {"room": 1, "name": "bedroom", "storey": 2, "walls": box_walls(0.3, 9.7, 0.3, 6.9, 3)}]
        walls = ea.outer_walls(rooms)
        a1 = ea.containment(fp, walls)
        self.assertTrue(a1["street"]["pass"] and a1["garden"]["pass"])
        a2 = ea.wall_gaps(fp, walls, 0.30)
        self.assertTrue(a2["pass"])
        for e in a2["edges"]:
            self.assertAlmostEqual(e["gapCm"], 30, delta=0.5)
        # Storey 2 shifted 1 m out over the garden: A1 fails on the garden side only; A2 fails on that edge.
        rooms[1]["walls"] = box_walls(0.3, 9.7, 1.3, 7.9, 3)
        walls = ea.outer_walls(rooms)
        a1 = ea.containment(fp, walls)
        self.assertTrue(a1["street"]["pass"])
        self.assertFalse(a1["garden"]["pass"])
        self.assertFalse(ea.wall_gaps(fp, walls, 0.30)["pass"])
        # t outside 15-60 cm fails A2 even when every gap matches it.
        thin = [{"room": 0, "name": "salon", "storey": 1, "walls": box_walls(0.05, 9.95, 0.05, 7.15, 0)}]
        self.assertFalse(ea.wall_gaps(fp, ea.outer_walls(thin), 0.05)["pass"])


class FollowUpTests(unittest.TestCase):
    def test_entrance_room_is_not_facade_and_not_a_neighbour(self):
        rooms = [{"room": 0, "name": "bedroom", "storey": 2, "walls": box_walls(0.3, 9.7, 0.3, 6.9, 3)},
                 {"room": 1, "name": "entrance", "storey": 2, "walls": box_walls(4.1, 5.9, 7.3, 8.6, 3)}]
        outer = ea.outer_walls(rooms)
        self.assertEqual({w["room"] for w in outer}, {0})
        self.assertEqual(len(outer), 4)       # the bedroom wall facing the porch still counts as outer
        rooms[1]["name"] = "kitchen"          # an ordinary room there makes that wall interior
        self.assertEqual(len([w for w in ea.outer_walls(rooms) if w["room"] == 0]), 3)

    def test_porch_room_override(self):
        base = ea.analyze(house_run(), dict(TAPES))
        renamed = house_run(porch_name="other")
        override = ea.analyze(copy.deepcopy(renamed), dict(TAPES), porch_room=0)
        self.assertEqual(override["doorAlignment"]["room"], 0)
        for key in ("thicknessCm", "matchedWalls"):
            self.assertEqual(override["separatePass"]["footprintFit"][key], base["separatePass"]["footprintFit"][key])
        self.assertTrue(override["metrics"]["A2 separatePass"]["pass"])
        args = ea.build_parser().parse_args(["run.json", "--porch-room", "3"])
        self.assertEqual(args.porch_room, 3)
        records = ea.room_records(renamed, ea.room_storeys(renamed), porch_room=0)
        self.assertEqual(records[0]["name"], "entrance")

    def test_later_segment_taps_stay_out_of_footprint_and_door(self):
        report = ea.analyze(house_run(), dict(TAPES))
        self.assertEqual(report["loopSegment"], 0)
        self.assertEqual(report["footprint"]["facadeCount"], 4)
        self.assertTrue(report["footprint"]["closed"])
        facade = report["crossSegment"]["facade"]
        self.assertEqual([r["segment"] for r in facade], [1])
        self.assertEqual(facade[0]["count"], 3)
        self.assertLess(facade[0]["max"], 6)
        door = report["crossSegment"]["door"]
        self.assertEqual(door[0]["count"], 2)
        self.assertAlmostEqual(door[0]["median"], 2.0, delta=0.5)
        self.assertLess(report["agreement"]["structureVsDoor"]["shiftCm"], 2)
        self.assertLess(report["drift"]["d2"]["cm"], 5)        # the loop repeat, not the segment-1 repeat
        self.assertTrue(report["metrics"]["F2"]["pass"])

    def test_loop_segment_rules(self):
        run = house_run()
        segs = run["exterior"]["segments"]
        for t in segs[0]["taps"]:
            if t["label"] == "facadeCorner" and t["repeatOf"] is not None:
                t["repeatOf"] = None          # no loop repeat: the first segment with >= 3 facade groups wins
        self.assertEqual(ea.loop_segment(run), 0)
        segs[0]["taps"] = [t for t in segs[0]["taps"] if t["label"] != "facadeCorner"]
        self.assertEqual(ea.loop_segment(run), 1)   # fallback: the segment with the most facade taps

    def test_path_length_jump_rule(self):
        samples = [{"t": float(k), "tracking": "normal", "room": None, "ext": 0, "cam": [float(k), 1.4, 0.0]}
                   for k in range(5)]                                            # 4 x 1 m
        samples.append({"t": 5.0, "tracking": "normal", "room": None, "ext": 0, "cam": [10.0, 1.4, 0.0]})  # 6 m / 1 s
        samples.append({"t": 8.0, "tracking": "normal", "room": None, "ext": 0, "cam": [14.0, 1.4, 0.0]})  # 4 m / 3 s
        samples.append({"t": 9.0, "tracking": "limited.excessiveMotion", "room": None, "ext": 0,
                        "cam": [40.0, 1.4, 0.0]})                                # not normal: skipped
        samples.append({"t": 10.0, "tracking": "normal", "room": None, "ext": 0, "cam": [15.0, 1.4, 0.0]})
        length, jumps = ea.path_length(samples, 0, 10)
        self.assertAlmostEqual(length, 4 + 4 + 1, places=9)
        self.assertEqual(jumps, 1)

    def test_baseline_far_aim_beyond_6m_reported_separately(self):
        taps = Taps()
        w = ea.Rigid()
        group = [taps.tap(w, "baseline", 1, (0, 0, 0), (0, 1.2, -0.5), 1, 0),
                 taps.tap(w, "baseline", 1, (7.5, 0, 0), (7.5, 1.2, -0.5), 2, 0),
                 taps.tap(w, "baseline", 1, (7.52, 0, 0), (-0.5, 1.2, 0), 3, 0)]   # far aim from the 0 end: 8 m
        placed = [ea.place_tap(t, w, 0) for t in group]
        early = ea.baseline(placed, 7.5)["early"]
        self.assertAlmostEqual(early["lengthM"], 7.5, places=4)
        self.assertAlmostEqual(early["farAimLengthM"], 7.52, places=4)
        self.assertAlmostEqual(early["farAimErrorCm"], 2.0, places=2)
        self.assertTrue(early["standoffOk"])      # only the 0 and L taps are standoff-checked
        self.assertTrue(early["pass"])


class OutPathTests(unittest.TestCase):
    def test_out_inside_the_work_tree_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_path = os.path.join(tmp, "synthetic-run.json")
            with open(run_path, "w", encoding="utf-8") as fh:
                json.dump(house_run(), fh)
            target = os.path.join(REPO, "tools", "p3", "refused-report.json")
            self.assertTrue(ea.path_inside_repo(target))
            self.assertTrue(ea.path_inside_repo(os.path.join(REPO, "no", "such", "dir", "x.json")))
            stderr = sys.stderr
            try:
                sys.stderr = open(os.devnull, "w")
                code = ea.main([run_path, "--out", target])
            finally:
                sys.stderr.close()
                sys.stderr = stderr
            self.assertEqual(code, 2)
            self.assertFalse(os.path.exists(target))
            # Outside the tree it writes the report.
            out = os.path.join(tmp, "report.json")
            self.assertFalse(ea.path_inside_repo(out))
            stdout = sys.stdout
            try:
                sys.stdout = open(os.devnull, "w")
                code = ea.main([run_path, "--out", out, "--baseline-m", "7.5"])
            finally:
                sys.stdout.close()
                sys.stdout = stdout
            self.assertEqual(code, 0)
            with open(out, "r", encoding="utf-8") as fh:
                self.assertIn("metrics", json.load(fh))


if __name__ == "__main__":
    unittest.main()
