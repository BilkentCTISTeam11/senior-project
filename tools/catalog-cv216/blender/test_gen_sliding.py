"""CV2-16g1b-2 tests of gen_sliding.py (barn / pocket / PVC sürme sliding doors, set cv216-16g-g1b), driven through gen_opening.py.

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_sliding.py'

The params / name / pure-geometry tests need no Blender. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else
`blender` on PATH) and are skipped when there is none; in CI they run in the pinned image (`renoda/blender:4.2.3`).
"""
import copy
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
SPEC = importlib.util.spec_from_file_location("gen_opening", HERE / "gen_opening.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
import gen_sliding as S  # noqa: E402
import gen_window as W  # noqa: E402
import test_gen_16g as T16  # noqa: E402  (helpers only)
import test_gen_textile as TT  # noqa: E402  (web isGlassName re-derived from glassMaterial.ts)
import test_gen_window as TW  # noqa: E402  (helpers only)

PARAMS = HERE / "params-16g-g1b.json"
BLENDER = T16.find_blender()
REPO = HERE.parents[2]
OPENING_TS = REPO / "packages/catalog-manifest/src/opening.ts"
TRACK_TS = REPO / "packages/scene-engine/src/slidingTrack.ts"
# gate constants mirrored from packages/catalog-manifest/src/opening.ts (test_gate_constants_agree_with_the_source pins the source text)
WALL = 0.1
Z_MIN_ABS, Z_MAX_ABS = -(WALL / 2 + 0.15), WALL / 2 + 0.12
EPS = 0.005
SURFACE_OVERHANG_W, SURFACE_OVERHANG_H = (0.08, 0.14), (0.05, 0.20)
G1A_SHA = "3309b4b42167260c1aa479d5cd575f1293163c621d31f1732d487e30616de61c"
G2A_SHA = "0b0aa8035fb3b89d4e51be10bd4cdb970f0eddf69a16622fd151e39010047f6d"
G3A_SHA = "604d558214e130ff6b7aa789dfcc8ce4d67ef1b9a65cc4107ed6469023041b21"
PRICES = {  # spec section 3 and the owner decisions of section 11
    ("barn", "citali"): (9500, 10500, 11500), ("barn", "camli"): (11500, 12500, 13500), ("barn", "lake"): (10000, 11000, 12000),
    ("cep", "lake"): (14500, 15500, 16500),
    ("surme", "beyaz"): (20000, 24000, 28000), ("surme", "antrasit"): (23000, 27600, 32200), ("surme", "altin-mese"): (24000, 28800, 33600),
}
TRACK = {"barThickness": 0.008, "barDepth": 0.04, "overshoot": 0.02, "standoffSize": 0.03, "standoffInset": 0.1, "endStopWidth": 0.015, "endStopHeight": 0.03,
         "endStopDrop": 0.012, "color": "#1a1a1c", "roughness": 0.45}


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def gate_violations(mode, outer, nominal, bounds_min, bounds_max, slide_depth):
    """Python mirror of the gate numbers that concern a sliding record (`openingBlockViolations`, packages/catalog-manifest/src/opening.ts)."""
    codes = []
    for n, size, rng in ((nominal["width"], outer["width"], SURFACE_OVERHANG_W if mode == "SURFACE" else None),
                         (nominal["height"], outer["height"], SURFACE_OVERHANG_H if mode == "SURFACE" else None)):
        if rng:
            if size - n < rng[0] - 1e-9 or size - n > rng[1] + 1e-9:
                codes.append("opening_nominal_invalid")
        elif n > size + EPS or size - n > 0.2 + 1e-9:
            codes.append("opening_nominal_invalid")
    if bounds_min[2] < Z_MIN_ABS - EPS or bounds_max[2] > Z_MAX_ABS + EPS or bounds_max[2] - bounds_min[2] > Z_MAX_ABS - Z_MIN_ABS + EPS:
        codes.append("opening_z_extent")
    if abs(slide_depth - max(0.01, bounds_max[2] - WALL / 2)) > 0.005 + 1e-9 or slide_depth > 0.3 or slide_depth <= 0:
        codes.append("opening_slide_depth_mismatch")
    if mode == "POCKET" and (abs(bounds_min[2]) > 0.04 + 1e-9 or abs(bounds_max[2]) > 0.04 + 1e-9):
        codes.append("opening_pocket_z_extent")
    # origin rule (gate.ts): x centred and min y = 0 within 5 mm
    if abs((bounds_min[0] + bounds_max[0]) / 2) > EPS or abs(bounds_min[1]) > EPS:
        codes.append("opening_origin_rule")
    return codes


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())  # gen_opening dispatches on the set
        self.assertEqual(len(p["assets"]), 21)
        self.assertEqual(sum(a["type"] == "barn" for a in p["assets"]), 9)
        self.assertEqual(sum(a["type"] == "cep" for a in p["assets"]), 3)
        self.assertEqual(sum(a["type"] == "surme" for a in p["assets"]), 9)
        self.assertEqual(len({(a["type"], a["look"]) for a in p["assets"]}), 7)  # 7 SIZE families of 3
        for fam in {(a["type"], a["look"]) for a in p["assets"]}:
            self.assertEqual(sum((a["type"], a["look"]) == fam for a in p["assets"]), 3, fam)
        self.assertEqual(p["render"]["px"], 1024)
        self.assertEqual(p["licence"]["id"], "CC0-1.0")
        ids = [a["assetId"] for a in p["assets"]]
        for want in ("kapi-barn-citali-90", "kapi-barn-camli-90", "kapi-barn-lake-90", "kapi-cep-lake-90", "kapi-surme-antrasit-180x220"):
            self.assertIn(want, ids)  # the spec's example ids, the canary kapi-barn-lake-90 included
        for t in p["types"].values():
            self.assertEqual((t["operation"], t["category"], t["stackHint"]), ("SLIDING", "kapi", "LEFT"))
        self.assertEqual({t: p["types"][t]["slideMode"] for t in p["types"]}, {"barn": "SURFACE", "cep": "POCKET", "surme": "IN_FRAME"})

    def test_prices_follow_the_spec_table_and_rise_with_width(self):
        p = params()
        for (t, look), row in PRICES.items():
            got = [a["priceTry"] for a in sorted(p["assets"], key=lambda a: a["width"]) if (a["type"], a["look"]) == (t, look)]
            self.assertEqual(tuple(got), row, (t, look))
            self.assertEqual(sorted(set(got)), got)  # strictly increasing with width
            self.assertTrue(all(x % 50 == 0 and 9000 <= x <= 35000 for x in got))
        # the sürme colour premiums of the g2a window market line: +15 % and +20 % on the beyaz, rounded to 50
        for i in range(3):
            self.assertLessEqual(abs(PRICES[("surme", "antrasit")][i] - PRICES[("surme", "beyaz")][i] * 1.15), 50)
            self.assertLessEqual(abs(PRICES[("surme", "altin-mese")][i] - PRICES[("surme", "beyaz")][i] * 1.20), 50)

    def test_other_sets_params_are_byte_identical(self):
        self.assertEqual(C.sha256_bytes((HERE / "params-16g-g1a.json").read_bytes()), G1A_SHA)
        self.assertEqual(C.sha256_bytes((HERE / "params-16g-g2a.json").read_bytes()), G2A_SHA)
        self.assertEqual(C.sha256_bytes((HERE / "params-16g-g3a.json").read_bytes()), G3A_SHA)

    def test_sliding_track_equals_the_engine_constants(self):
        p = params()
        self.assertEqual(p["slidingTrack"], TRACK)
        src = TRACK_TS.read_text("utf-8")  # the same numbers, read from the engine source (the vitest drift test pins the object itself)
        for key, value in TRACK.items():
            m = re.search(rf"^\s*{key}:\s*([^,\n]+),", src, re.M)
            self.assertIsNotNone(m, key)
            raw = m.group(1).strip()
            if isinstance(value, str):
                self.assertEqual(raw.strip("'\""), value, key)
            elif raw not in ("SURFACE_RAIL_TOP", "SLIDE_RUN_MARGIN"):
                self.assertAlmostEqual(float(raw), value, places=9, msg=key)
        self.assertEqual(p["slide"]["runMargin"], S.SLIDE_RUN_MARGIN)
        self.assertEqual(p["slidingTrack"]["overshoot"], S.SLIDE_RUN_MARGIN)
        self.assertEqual(p["slidingTrack"]["barThickness"], S.SURFACE_RAIL_TOP)
        self.assertEqual(p["slide"]["pocketPullKeep"], S.POCKET_PULL_KEEP)

    def test_gate_constants_agree_with_the_source(self):
        src = OPENING_TS.read_text("utf-8")
        self.assertIn("OPENING_WALL_THICKNESS = 0.1", src)
        self.assertIn("OPENING_FRAME_DEPTH = 0.06", src)
        self.assertIn("OPENING_WINDOW_SILL_INWARD_REACH = 0.12", src)
        self.assertIn("OPENING_OUTER_REACH = 0.15", src)
        self.assertIn("OPENING_SURFACE_OVERHANG_WIDTH_M = Object.freeze({ min: 0.08, max: 0.14 })", src)
        self.assertIn("OPENING_SURFACE_OVERHANG_HEIGHT_M = Object.freeze({ min: 0.05, max: 0.2 })", src)
        self.assertIn("OPENING_SLIDE_DEPTH_FLOOR_M = 0.01", src)
        self.assertIn("OPENING_POCKET_MAX_Z_M = 0.04", src)
        for code in ("opening_slide_mode_missing", "opening_slide_mode_invalid", "opening_slide_mode_only", "opening_slide_depth_mismatch", "opening_pocket_z_extent"):
            self.assertIn(code, src)

    def test_mutations_are_rejected(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(ValueError):
                gen.validate_params(p)

        bad(lambda p: p.update(extra=1))
        bad(lambda p: p.update(blender="4.1.0"))
        bad(lambda p: p["licence"].update(id="MIT"))
        bad(lambda p: p["render"].update(px=512))
        bad(lambda p: p["slidingTrack"].update(overshoot=0.03))  # the engine's SLIDE_RUN_MARGIN
        bad(lambda p: p["slidingTrack"].update(barThickness=0.01))
        bad(lambda p: p["slidingTrack"].update(color="black"))
        bad(lambda p: p["slidingTrack"].update(extra=1))
        bad(lambda p: p["slide"].update(pocketMaxZ=0.05))
        bad(lambda p: p["geometry"]["barn"].update(pullMaxZ=0.2))
        bad(lambda p: p["geometry"]["barn"].update(leafBack=0.06))  # leaf would touch the wall face
        bad(lambda p: p["geometry"]["barn"].update(leafBack=0.09, leafThickness=0.045, pullMaxZ=0.14))  # the strap would stand past the pull plane
        bad(lambda p: (p["slidingTrack"].update(barDepth=0.02), p["geometry"]["barn"].update(pullMaxZ=0.15, leafBack=0.07, leafThickness=0.035)))  # bar clear of the leaf
        bad(lambda p: p["geometry"]["cep"].update(extra=1))
        bad(lambda p: p["geometry"]["cep"].update(pullInset=0.03))  # the pull plate would be partly hidden on the 4 cm strip of the open leaf
        bad(lambda p: p["geometry"]["cep"].update(pullInset=0.015, pullWidth=0.05))  # the plate would stand over the leaf's edge
        bad(lambda p: p["geometry"]["barn"].update(leafBottom=0.01, leafHeight=2.0, hangerRise=0.05))  # the leaf would overhang a 2.10 hole by 0.02 only
        bad(lambda p: p["geometry"]["barn"].update(leafBottom=0.03, leafHeight=2.2, hangerRise=0.12))  # ... or by 0.25 (gate: 0.05-0.20)
        bad(lambda p: p["geometry"]["surme"].update(trackOffset=0.02, sashDepth=0.045))  # the panels would touch
        bad(lambda p: p["assets"][0].update(width=0.85))
        bad(lambda p: p["assets"][0].update(assetId="kapi-barn-citali-91"))
        bad(lambda p: p["assets"][0].update(priceTry=9525))
        bad(lambda p: p["assets"][0].update(priceTry=8000))
        bad(lambda p: p["assets"][0].update(look="beyaz"))
        bad(lambda p: p["assets"][0].update(type="cep"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["types"]["barn"].update(slideMode="POCKET"))
        bad(lambda p: p["types"]["cep"].update(stackHint="RIGHT"))
        bad(lambda p: p["types"]["surme"].update(glazedLooks=[]))
        bad(lambda p: p["colours"].pop("antrasit"))
        bad(lambda p: p["colours"]["beyaz"].update(kind="gloss"))
        bad(lambda p: p["glass"]["frosted"].update(ior=2.4))
        bad(lambda p: p["finishes"]["lake-white"].update(materialName="GlassLake"))
        bad(lambda p: p["hardware"]["black-matt"].update(materialName="Glass"))

    def test_wrongly_typed_values_raise_params_error(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(S.ParamsError):
                S.validate_params(p)
            with self.assertRaises(ValueError):  # through gen_opening's dispatch too
                gen.validate_params(p)

        a0 = lambda p: p["assets"][0]  # noqa: E731
        bad(lambda p: a0(p).update(width="0.9"))
        bad(lambda p: a0(p).update(height=None))
        bad(lambda p: a0(p).update(assetId=5))
        bad(lambda p: a0(p).update(type=["barn"]))  # unhashable
        bad(lambda p: a0(p).update(look={}))  # unhashable
        bad(lambda p: a0(p).update(priceTry="9500"))
        bad(lambda p: a0(p).update(priceTry=9500.5))
        bad(lambda p: a0(p).update(priceTry=True))
        bad(lambda p: p.update(assets="x"))
        bad(lambda p: p.update(assets=[5]))
        bad(lambda p: p.update(assets=[None]))
        bad(lambda p: p.update(set=["cv216-16g-g1b"]))
        bad(lambda p: p.update(blender=4.2))
        bad(lambda p: p.update(licence=[]))
        bad(lambda p: p.update(render=5))
        bad(lambda p: p["render"].update(px="1024"))
        bad(lambda p: p["render"].update(seed=True))
        bad(lambda p: p["bake"].update(jpegQuality=None))
        bad(lambda p: p.update(geometry=[]))
        bad(lambda p: p["geometry"].update(barn=5))
        bad(lambda p: p["geometry"]["barn"].update(overlap="0.05"))
        bad(lambda p: p["geometry"]["surme"].update(frameDepth=None))
        bad(lambda p: p["geometry"]["cep"].update(pullY=[1.0]))
        bad(lambda p: p.update(slidingTrack=[]))
        bad(lambda p: p["slidingTrack"].update(barDepth="0.04"))
        bad(lambda p: p["slidingTrack"].update(color=5))
        bad(lambda p: p.update(slide=None))
        bad(lambda p: p["slide"].update(runMargin="0.02"))
        bad(lambda p: p["glass"].update(clear=[]))
        bad(lambda p: p["glass"]["clear"].update(attenuationColor=[0.9, "a", 1]))
        bad(lambda p: p["glass"]["frosted"].update(thickness="0.006"))
        bad(lambda p: p.update(materials=[]))
        bad(lambda p: p["materials"].update(track=None))
        bad(lambda p: p["materials"]["track"].update(color="grey"))
        bad(lambda p: p.update(colours=[]))
        bad(lambda p: p["colours"].update(beyaz=5))
        bad(lambda p: p["colours"]["beyaz"].update(color="red"))
        bad(lambda p: p["colours"]["antrasit"].update(arches="x"))
        bad(lambda p: p["colours"]["antrasit"].update(roughness=0.5))
        bad(lambda p: p["colours"]["beyaz"].update(kind=[]))
        bad(lambda p: p["colours"]["beyaz"]["hinge"].update(metallic="1"))
        bad(lambda p: p.update(finishes=[]))
        bad(lambda p: p["finishes"].update({"oak-melamine": 5}))
        bad(lambda p: p["finishes"]["oak-melamine"].update(knots=[5]))
        bad(lambda p: p["finishes"]["oak-melamine"].update(arches="x"))
        bad(lambda p: p["finishes"]["oak-melamine"].update(kind=[]))
        bad(lambda p: p["finishes"]["lake-white"].update(color="white"))
        bad(lambda p: p.update(hardware=[]))
        bad(lambda p: p["hardware"].update({"black-matt": None}))
        bad(lambda p: p["hardware"]["satin-chrome"].update(metallic="1"))
        bad(lambda p: p.update(types=[]))
        bad(lambda p: p["types"].update(barn=5))
        bad(lambda p: p["types"]["barn"].update(sizesCm=5))
        bad(lambda p: p["types"]["barn"].update(sizesCm=[[80], [90, 210], [100, 210]]))
        bad(lambda p: p["types"]["barn"].update(sizesCm=[5, 6, 7]))
        bad(lambda p: p["types"]["barn"].update(slideMode=[]))
        bad(lambda p: p["types"]["barn"].update(glazedLooks="camli"))
        bad(lambda p: p["types"]["barn"].update(operation={}))
        bad(lambda p: p.clear())

    def test_check_params_cli(self):
        out = subprocess.run([sys.executable, str(HERE / "gen_opening.py"), "--check-params", "--params", str(PARAMS)], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        info = json.loads(out.stdout)
        self.assertEqual(len(info["assets"]), 21)
        self.assertEqual(info["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))

    def test_check_params_cli_reports_params_invalid_for_a_wrong_type(self):
        p = params()
        p["assets"][0]["width"] = "0.9"
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "p.json")
            Path(path).write_text(json.dumps(p), "utf-8")
            out = subprocess.run([sys.executable, str(HERE / "gen_opening.py"), "--check-params", "--params", path], capture_output=True, text=True)
        self.assertEqual(out.returncode, 2)
        self.assertIn("params_invalid", out.stderr)
        self.assertNotIn("Traceback", out.stderr)

    def test_other_sets_still_validate_and_refuse_the_g1b_set_name(self):
        gen.validate_params(json.loads((HERE / "params-16g-g1a.json").read_text("utf-8")))
        gen.validate_params(json.loads((HERE / "params-16g-g2a.json").read_text("utf-8")))
        p = json.loads((HERE / "params-16g-g1a.json").read_text("utf-8"))
        p["set"] = "cv216-16g-g1b"
        with self.assertRaises(ValueError):
            gen.validate_params(p)  # routed to the sliding validator, which refuses the door shape

    def test_script_sha_covers_gen_window_and_gen_sliding_for_the_g1b_set_only(self):
        base = (HERE / "gen_opening.py").read_bytes() + (HERE / "gen_common.py").read_bytes()
        self.assertEqual(gen.script_sha(), C.sha256_bytes(base))  # a g1a run is unchanged: gen_opening.py + gen_common.py
        self.assertEqual(gen.script_sha(("gen_window.py",)), C.sha256_bytes(base + (HERE / "gen_window.py").read_bytes()))
        self.assertEqual(gen.script_sha(("gen_window.py", "gen_sliding.py")), C.sha256_bytes(base + (HERE / "gen_window.py").read_bytes() + (HERE / "gen_sliding.py").read_bytes()))


class PureGeometryTest(unittest.TestCase):
    """The derived sizes, travel and rail the generator promises (and the engine reads), without Blender."""

    def test_derived_per_mode(self):
        p = params()
        for a in p["assets"]:
            d = S.derived(p, a)
            g = p["geometry"][a["type"]]
            self.assertEqual(d["mode"], {"barn": "SURFACE", "cep": "POCKET", "surme": "IN_FRAME"}[a["type"]])
            self.assertEqual(d["hole"], {"width": a["width"], "height": a["height"]})
            if a["type"] == "barn":  # the leaf overhangs the hole by `overlap` per side; the GLB top is the rail underside
                self.assertAlmostEqual(d["outer"]["width"], a["width"] + 0.10, places=4)
                self.assertAlmostEqual(d["outer"]["height"], 2.20, places=4)
                self.assertAlmostEqual(d["slideDepth"], 0.095, places=4)
                self.assertAlmostEqual(d["travel"], a["width"] + 0.05, places=4)  # (W + C) / 2
            elif a["type"] == "cep":
                self.assertEqual(d["outer"], d["hole"])
                self.assertAlmostEqual(d["travel"], a["width"] - 0.04, places=4)  # the pull edge stays 4 cm inside the hole
                self.assertEqual(d["slideDepth"], 0.01)  # inside the wall: floored
            else:
                self.assertEqual(d["outer"], d["hole"])
                self.assertAlmostEqual(d["travel"], a["width"] / 2, places=4)
                self.assertAlmostEqual(d["slideDepth"], g["trackOffset"] + g["sashDepth"] / 2 + g["handleProud"] - 0.05, places=4)
            lo, hi = d["zRange"]
            self.assertEqual(gate_violations(d["mode"], d["outer"], d["hole"], [-d["outer"]["width"] / 2, 0, lo], [d["outer"]["width"] / 2, d["outer"]["height"], hi],
                                             d["slideDepth"]), [], a["assetId"])

    def test_travel_formula_mirrors_the_engine(self):
        self.assertAlmostEqual(S.slide_travel("SURFACE", 1.0, 0.9), 0.95)
        self.assertAlmostEqual(S.slide_travel("SURFACE", 1.1, 1.0), 1.05)
        self.assertAlmostEqual(S.slide_travel("POCKET", 0.9, 0.9), 0.86)
        self.assertAlmostEqual(S.slide_travel("IN_FRAME", 1.8, 1.8), 0.9)

    def test_rail_mirrors_barn_rail_boxes(self):
        t = params()["slidingTrack"]
        boxes = S.rail_boxes(t, 0.9, 1.0, 2.2, 0.095)
        bar = next(b for b in boxes if b[0] == "rail-bar")
        (cx, cy, cz), (sx, sy, sz) = bar[1], bar[2]
        self.assertAlmostEqual(cy + sy / 2, 2.208)  # the bar top is outer.height + 0.008
        self.assertAlmostEqual(cy - sy / 2, 2.2)  # its underside is outer.height: the hanger tops stop there
        self.assertAlmostEqual(sx, 0.52 + 1.47)
        self.assertAlmostEqual(cx, (-1.47 + 0.52) / 2)
        self.assertAlmostEqual(cz + sz / 2, 0.05 + 0.095)  # front face = wall face + slide_depth
        self.assertEqual(len([b for b in boxes if b[0] == "rail-standoff"]), 2)
        self.assertEqual(len([b for b in boxes if b[0] == "rail-stop"]), 2)
        self.assertEqual(len([b for b in S.rail_boxes(t, 0.9, 1.0, 2.2, 0.03) if b[0] == "rail-standoff"]), 0)

    def test_barn_hanger_and_pull_geometry_stands_behind_the_rail_front(self):
        p = params()
        g, t = p["geometry"]["barn"], p["slidingTrack"]
        front = g["leafBack"] + g["leafThickness"]
        self.assertGreaterEqual(front, g["pullMaxZ"] - t["barDepth"])  # strap and wheel overlap the bar in z: they hang from it
        self.assertLessEqual(front + g["strapThickness"], g["pullMaxZ"])
        self.assertGreaterEqual(g["leafBack"], WALL / 2 + 0.02)  # skirting: the leaf's back stands clear of the wall face
        self.assertGreaterEqual(g["leafBottom"], 0.02)


class NameAgreementTest(unittest.TestCase):
    """Only glass panes start with `Glass`; every other material name is a frame/hardware/finish name for the web's isGlassName too."""

    def test_names_agree_with_the_web(self):
        is_glass, _ = TT.web_is_glass_name()
        p = params()
        seen = set()
        for a in p["assets"]:
            for name in S.material_names(p, a):
                seen.add(name)
                self.assertEqual(is_glass(name), name.startswith("Glass"), name)
                self.assertEqual(name.startswith("Glass"), name in ("Glass", "GlassFrosted"), name)
        self.assertEqual(seen, {"Oak", "OakH", "LakeWhite", "BlackMatt", "SatinChrome", "GlassFrosted", "Frame", "FrameH", "Sash", "SashH", "Bead", "Spacer", "Gasket",
                                "Handle", "Track", "Glass"})
        for bad in ("glass", "WindowGlass", "Pane"):
            self.assertNotEqual(is_glass(bad), bad.startswith("Glass"), bad)

    def test_material_names_by_look(self):
        p = params()
        by = {(a["type"], a["look"]): S.material_names(p, a) for a in p["assets"]}
        self.assertEqual(by[("barn", "citali")], ["BlackMatt", "Oak", "OakH"])
        self.assertEqual(by[("barn", "camli")], ["BlackMatt", "GlassFrosted"])
        self.assertEqual(by[("barn", "lake")], ["BlackMatt", "LakeWhite"])
        self.assertEqual(by[("cep", "lake")], ["LakeWhite", "SatinChrome"])
        self.assertEqual(by[("surme", "beyaz")], sorted(["Frame", "Sash", "Bead", "Spacer", "Gasket", "Handle", "Track", "Glass"]))
        self.assertIn("FrameH", by[("surme", "antrasit")])
        self.assertNotIn("FrameH", by[("surme", "beyaz")])


def assert_group_contract(test, doc, order, label):
    """The node contract of the sliding GLBs: one node + one mesh per group, `Body` static, `Slide_*` moving, a primitive per material and group, ONE shared
    material per name (so one `Glass`), no Blender suffix anywhere, every node transform identity or a pure translation."""
    names = [m["name"] for m in doc["materials"]]
    test.assertEqual(len(names), len(set(names)), label)
    test.assertLessEqual(sum(n.startswith("Glass") for n in names), 1, label)
    node_names = [n["name"] for n in doc["nodes"]]
    test.assertEqual(sorted(node_names), sorted(order), label)
    test.assertEqual(len(doc["meshes"]), len(order), label)
    test.assertEqual(len(doc["scenes"][0]["nodes"]), len(order), label)
    for n in doc["nodes"]:
        test.assertFalse({"matrix", "rotation", "scale"} & set(n), label)
        test.assertEqual(doc["meshes"][n["mesh"]]["name"], n["name"], label)  # mesh named like its node: no `.001`
        prims = doc["meshes"][n["mesh"]]["primitives"]
        test.assertEqual(len({p["material"] for p in prims}), len(prims), label)  # a primitive per material
    used = {p["material"] for m in doc["meshes"] for p in m["primitives"]}
    test.assertEqual(used, set(range(len(names))), label)  # no unused material
    for n in names + [m["name"] for m in doc["meshes"]] + node_names:
        test.assertIsNone(re.search(r"\.\d+$", n), f"{label}: Blender suffix in {n!r}")


def node_prim_bounds(doc, binary, node_name, material):
    """(min, max) of the vertices of the primitive(s) of `material` in the mesh of the node `node_name` (raw generator output: nothing is quantised)."""
    lo, hi = [1e9] * 3, [-1e9] * 3
    for node in doc["nodes"]:
        if node["name"] != node_name or "mesh" not in node:
            continue
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            if doc["materials"][prim["material"]]["name"] != material:
                continue
            for v in T16.read_accessor(doc, binary, prim["attributes"]["POSITION"]):
                for i in range(3):
                    lo[i], hi[i] = min(lo[i], v[i]), max(hi[i], v[i])
    return lo, hi


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    """All 21 assets generated once (no renders) and a textured pair a second time: structure, bounds, nodes, glass, budgets, gate, travel, determinism."""

    TEXTURED = ("kapi-barn-citali-90", "kapi-surme-altin-mese-180x220")  # wood bake across two nodes; foil bake whose Sash material is shared by both nodes

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g1b-")
        env = dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off")  # determinism is pinned on the CPU
        cls.dirs = []
        for run, only in (("a", None), ("b", ",".join(cls.TEXTURED))):
            out = os.path.join(cls.tmp, run)
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out, "--allow-other-blender",
                   "--no-render"]
            if only:
                cmd += ["--only", only]
            res = subprocess.run(cmd, capture_output=True, text=True, env=env)
            if res.returncode != 0:
                raise RuntimeError(res.stdout[-2000:] + res.stderr[-2000:])
            cls.dirs.append(out)
        cls.p = params()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def glb(self, aid, run=0):
        return (Path(self.dirs[run]) / aid / f"{aid}.glb").read_bytes()

    def receipt(self, aid):
        return json.loads((Path(self.dirs[0]) / aid / "receipt.json").read_text("utf-8"))

    def stats(self, aid):
        return S.scene_stats(self.glb(aid))

    def each(self):
        for a in self.p["assets"]:
            yield a, S.derived(self.p, a)

    def test_no_leftovers_and_one_dir_per_asset(self):
        self.assertEqual(sorted(os.listdir(self.dirs[0])), sorted(a["assetId"] for a in self.p["assets"]))

    def test_double_run_is_byte_identical_including_textures_on_two_nodes(self):
        for aid in self.TEXTURED:
            self.assertEqual(C.sha256_bytes(self.glb(aid, 0)), C.sha256_bytes(self.glb(aid, 1)), aid)
            doc, _ = C.parse_glb(self.glb(aid))
            self.assertGreater(len(doc["images"]), 0, aid)  # the double run compared real textures
        doc, _ = C.parse_glb(self.glb("kapi-surme-altin-mese-180x220"))
        self.assertEqual(len(doc["images"]), 12)  # Frame, FrameH, Sash, SashH x three maps: ONE bake of Sash serves both nodes
        self.assertEqual(sorted(m["name"] for m in doc["materials"] if "normalTexture" in m), ["Frame", "FrameH", "Sash", "SashH"])
        for aid in self.TEXTURED:  # the receipts agree too (nothing time- or order-dependent in them)
            a = json.loads((Path(self.dirs[0]) / aid / "receipt.json").read_text("utf-8"))
            b = json.loads((Path(self.dirs[1]) / aid / "receipt.json").read_text("utf-8"))
            self.assertEqual(a, b, aid)

    def test_receipts(self):
        for a, d in self.each():
            aid = a["assetId"]
            rec = self.receipt(aid)
            self.assertIs(rec["dryRun"], True)
            self.assertEqual(rec["imageDigest"], "local-dry-run")
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha(("gen_window.py", "gen_sliding.py")))
            for o in rec["outputs"]:
                data = (Path(self.dirs[0]) / aid / o["path"]).read_bytes()
                self.assertEqual((o["sha256"], o["bytes"]), (C.sha256_bytes(data), len(data)))
            self.assertEqual([o["path"] for o in rec["outputs"]], [f"{aid}.glb"])  # --no-render
            self.assertEqual((rec["operation"], rec["category"], rec["stackHint"], rec["slideMode"]), ("SLIDING", "kapi", "LEFT", d["mode"]))
            self.assertEqual(rec["priceTry"], a["priceTry"])
            m = rec["measured"]
            st = self.stats(aid)
            self.assertEqual((m["min"], m["max"], m["triangles"]), (st["min"], st["max"], st["triangles"]), aid)
            for i, key in enumerate(("width", "height", "depth")):
                self.assertAlmostEqual(m["outer"][key], st["max"][i] - st["min"][i], delta=0.0001, msg=f"{aid} outer.{key}")
            self.assertEqual(m["nominal"], d["hole"])
            self.assertEqual(m["clear"], d["hole"])
            self.assertEqual(m["glassMeshes"], [n for n in st["primitiveMaterials"] if n.startswith("Glass")])
            self.assertEqual(m["primitiveMaterials"], st["primitiveMaterials"])
            self.assertEqual(sorted(m["nodes"]), sorted(S.GROUP_ORDER[a["type"]]))
            self.assertEqual(rec["slideDepth"], round(max(0.01, st["max"][2] - 0.05), 4), aid)
            self.assertAlmostEqual(rec["slideDepth"], d["slideDepth"], delta=0.0006, msg=aid)

    def test_bounds_origin_and_z_layout_per_mode(self):
        for a, d in self.each():
            aid = a["assetId"]
            st = self.stats(aid)
            lo, hi = st["min"], st["max"]
            W_, H_ = d["outer"]["width"], d["outer"]["height"]
            self.assertAlmostEqual(lo[0], -W_ / 2, places=4, msg=aid)  # origin bottom-centre, x symmetric
            self.assertAlmostEqual(hi[0], W_ / 2, places=4, msg=aid)
            self.assertAlmostEqual(lo[1], 0.0, places=5, msg=aid)  # min y = 0
            self.assertAlmostEqual(hi[1], H_, delta=0.001, msg=aid)  # the wheel top is a 20-segment cylinder: a vertex rotation moves it by < 1 mm; the gate measures outer.height
            zlo, zhi = d["zRange"]
            self.assertAlmostEqual(lo[2], zlo, delta=0.0006, msg=aid)
            self.assertAlmostEqual(hi[2], zhi, delta=0.0006, msg=aid)
            if d["mode"] == "SURFACE":
                # the leaf stands in front of the room face (0.05): back 0.08, the pull and the floor-guide pin reach 0.145 = rail front = face + slide_depth
                body, leaf = st["nodes"]["Body"], st["nodes"]["Slide_Leaf"]
                self.assertAlmostEqual(leaf["min"][2], 0.08, places=4, msg=aid)
                self.assertAlmostEqual(leaf["max"][2], 0.145, places=4, msg=aid)
                self.assertAlmostEqual(body["min"][2], 0.07, places=4, msg=aid)  # guide plate, still in front of the face (0.05) and the skirting (<= 0.066)
                self.assertGreaterEqual(lo[2], WALL / 2 + 0.02, aid)
                self.assertAlmostEqual(leaf["min"][1], 0.02, places=4, msg=aid)  # a 2 cm gap above the floor
                self.assertAlmostEqual(leaf["max"][0] - leaf["min"][0], W_, places=4, msg=aid)  # outer IS the leaf
                self.assertAlmostEqual(W_ - d["hole"]["width"], 0.10, places=4, msg=aid)
                self.assertAlmostEqual(H_ - d["hole"]["height"], 0.10, places=4, msg=aid)
            elif d["mode"] == "POCKET":
                self.assertLessEqual(max(abs(lo[2]), abs(hi[2])), 0.04, aid)  # inside the wall
                self.assertLessEqual(hi[2], 0.0215, aid)
                self.assertEqual(d["outer"], d["hole"], aid)  # outer = the hole
                self.assertAlmostEqual(st["nodes"]["Body"]["max"][1], 0.008, places=4, msg=aid)  # the 8 mm floor strip only
                self.assertAlmostEqual(st["nodes"]["Slide_Leaf"]["min"][1], 0.011, places=4, msg=aid)  # 3 mm above the strip
            else:
                self.assertAlmostEqual(lo[2], -0.06, places=4, msg=aid)  # frame 120 mm deep, z = 0 at the wall centre
                self.assertLessEqual(hi[2], 0.10, aid)  # handle within +0.10
                self.assertEqual(d["outer"], d["hole"], aid)
                self.assertAlmostEqual(st["nodes"]["Body"]["max"][2], 0.06, places=4, msg=aid)
                self.assertAlmostEqual(st["nodes"]["Slide_Panel"]["max"][2], 0.075, places=4, msg=aid)  # the moving panel's lift handle, in front of its track

    def test_gate_agreement_for_every_asset(self):
        for a, d in self.each():
            aid = a["assetId"]
            rec = self.receipt(aid)
            m = rec["measured"]
            self.assertEqual(gate_violations(d["mode"], m["outer"], m["nominal"], m["min"], m["max"], rec["slideDepth"]), [], aid)
            # a mutation per code is caught by the mirror (so the check above is not vacuous)
            bad = copy.deepcopy(m)
            if d["mode"] == "SURFACE":
                bad["nominal"]["width"] = m["outer"]["width"]  # no overhang
                self.assertIn("opening_nominal_invalid", gate_violations(d["mode"], bad["outer"], bad["nominal"], m["min"], m["max"], rec["slideDepth"]))
            self.assertIn("opening_slide_depth_mismatch", gate_violations(d["mode"], m["outer"], m["nominal"], m["min"], m["max"], rec["slideDepth"] + 0.01))
            if d["mode"] == "POCKET":
                self.assertIn("opening_pocket_z_extent", gate_violations(d["mode"], m["outer"], m["nominal"], m["min"], [m["max"][0], m["max"][1], 0.06], 0.01))

    def test_node_presence_and_static_moving_separation(self):
        for a, d in self.each():
            aid = a["assetId"]
            order = S.GROUP_ORDER[a["type"]]
            st = self.stats(aid)
            self.assertEqual(sorted(st["nodes"]), sorted(order), aid)
            moving = [n for n in st["nodes"] if n.startswith("Slide_")]
            self.assertEqual(len(moving), 1, aid)
            self.assertIn("Body", st["nodes"], aid)
            self.assertFalse("Body".startswith("Slide"), aid)  # the static node never matches the engine's `Slide` prefix
            for n in st["nodes"].values():
                self.assertEqual(n["translation"], [0.0, 0.0, 0.0], aid)  # authored in place; a translation would also be kept by the engine
            body, slide = st["nodes"]["Body"], st["nodes"][moving[0]]
            if d["mode"] == "SURFACE":  # the guide is all that stays; the leaf, hangers and pull move
                self.assertLessEqual(body["max"][1], 0.0701, aid)
                self.assertLessEqual(max(abs(body["min"][0]), abs(body["max"][0])), 0.0501, aid)
                self.assertEqual(body["materials"], ["BlackMatt"], aid)
                self.assertAlmostEqual(slide["max"][1], d["outer"]["height"], delta=0.001, msg=aid)
                self.assertGreater(slide["max"][1] - slide["min"][1], 2.1, aid)
            elif d["mode"] == "POCKET":
                self.assertEqual(body["materials"], ["SatinChrome"], aid)
                self.assertGreater(slide["max"][1] - slide["min"][1], 2.0, aid)
            else:
                # frame, fixed panel, threshold and tracks stay; only the front panel moves, inside the frame's opening
                ff = self.p["geometry"]["surme"]["frameFace"]
                self.assertAlmostEqual(body["min"][0], -d["outer"]["width"] / 2, places=4, msg=aid)
                self.assertAlmostEqual(body["max"][0], d["outer"]["width"] / 2, places=4, msg=aid)
                self.assertAlmostEqual(body["min"][1], 0.0, places=5, msg=aid)
                self.assertGreater(slide["min"][0], 0.0, aid)  # shut: on the right half
                self.assertAlmostEqual(slide["max"][0], d["outer"]["width"] / 2 - ff - self.p["geometry"]["surme"]["panelGap"], places=4, msg=aid)
                self.assertGreater(slide["min"][1], 0.06, aid)
                self.assertLess(slide["max"][1], d["outer"]["height"] - ff, aid)

    def test_hanger_tops_stop_at_the_rail_underside(self):
        t = self.p["slidingTrack"]
        for a, d in self.each():
            if a["type"] != "barn":
                continue
            aid = a["assetId"]
            doc, binary = C.parse_glb(self.glb(aid))
            bar = next(b for b in S.rail_boxes(t, d["hole"]["width"], d["outer"]["width"], d["outer"]["height"], d["slideDepth"]) if b[0] == "rail-bar")
            underside = bar[1][1] - bar[2][1] / 2
            self.assertAlmostEqual(underside, d["outer"]["height"], places=6, msg=aid)
            self.assertAlmostEqual(self.stats(aid)["max"][1], underside, delta=0.001, msg=aid)  # (1 mm: a 20-segment wheel) nothing in the GLB reaches into the bar (the rail is not in the GLB)
            _, hi = TW.prim_bounds(doc, binary, "BlackMatt")
            self.assertAlmostEqual(hi[1], underside, delta=0.001, msg=aid)  # the wheels touch the bar's underside
            # the strap and the wheel overlap the bar in z (they hang from it) and sit behind its front face
            slide_hi_z = self.stats(aid)["nodes"]["Slide_Leaf"]["max"][2]
            self.assertAlmostEqual(slide_hi_z, bar[1][2] + bar[2][2] / 2, places=3, msg=aid)  # the pull's plane = the bar front (face + slide_depth)

    def test_glass_naming_and_the_one_material_rule(self):
        is_glass, _ = TT.web_is_glass_name()
        for a, d in self.each():
            aid = a["assetId"]
            doc, binary = C.parse_glb(self.glb(aid))
            assert_group_contract(self, doc, S.GROUP_ORDER[a["type"]], aid)
            names = [m["name"] for m in doc["materials"]]
            self.assertEqual(sorted(names), S.material_names(self.p, a), aid)
            for n in names:
                self.assertEqual(is_glass(n), n.startswith("Glass"), n)
            glass = [n for n in names if n.startswith("Glass")]
            want = {"surme": ["Glass"], "barn": ["GlassFrosted"] if a["look"] == "camli" else [], "cep": []}[a["type"]]
            self.assertEqual(glass, want, aid)
            if glass:
                mat = next(m for m in doc["materials"] if m["name"] == glass[0])
                self.assertEqual(mat["extensions"]["KHR_materials_transmission"]["transmissionFactor"], 1.0)
                self.assertGreater(mat["extensions"]["KHR_materials_volume"]["thicknessFactor"], 0)
            else:
                self.assertNotIn("KHR_materials_transmission", C.glb_stats(self.glb(aid))["extensionsUsed"], aid)
            if a["type"] == "surme":  # BOTH nodes hold glass primitives, of the ONE Glass material
                idx = names.index("Glass")
                holders = [n["name"] for n in doc["nodes"] if any(p["material"] == idx for p in doc["meshes"][n["mesh"]]["primitives"])]
                self.assertEqual(sorted(holders), ["Body", "Slide_Panel"], aid)
                # a cavity between the two 4 mm panes per panel (four glass planes per panel), filled by the spacer
                for node in ("Body", "Slide_Panel"):
                    zs = sorted({round(v[2], 4) for n in doc["nodes"] if n["name"] == node for p in doc["meshes"][n["mesh"]]["primitives"] if p["material"] == idx
                                 for v in T16.read_accessor(doc, binary, p["attributes"]["POSITION"])})
                    self.assertEqual(len(zs), 4, (aid, node, zs))

    def test_budgets_size_schema_and_uvs(self):
        rows = []
        for a, d in self.each():
            aid = a["assetId"]
            blob = self.glb(aid)
            st = self.stats(aid)
            doc, binary = C.parse_glb(blob)
            self.assertLessEqual(st["triangles"], S.MAX_TRIANGLES[a["type"]], aid)
            self.assertLessEqual(len(blob), S.MAX_BYTES, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            T16.assert_schema_clean(self, doc)
            for im in doc.get("images", []):
                view = doc["bufferViews"][im["bufferView"]]
                self.assertLessEqual(max(T16.image_size(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]])), 2048, aid)
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    mat = doc["materials"][prim["material"]]
                    if "baseColorTexture" in mat["pbrMetallicRoughness"]:  # textured materials carry in-range TEXCOORD_0 on EVERY node that uses them
                        self.assertIn("TEXCOORD_0", prim["attributes"], (aid, mat["name"]))
                        for u, v in T16.read_accessor(doc, binary, prim["attributes"]["TEXCOORD_0"]):
                            self.assertTrue(-0.001 <= u <= 1.001 and -0.001 <= v <= 1.001, (aid, mat["name"]))
            for mesh in doc["meshes"]:  # every closed shell winds outward
                for prim in mesh["primitives"]:
                    self.assertGreater(TW.signed_volume(doc, binary, prim), 0.0, f"{aid}: {doc['materials'][prim['material']]['name']} winds inward")
            rows.append((aid, st["triangles"], len(blob)))
        print("\n" + "\n".join(f"{aid:34s} {t:6d} tris {b / 1024:8.0f} KB" for aid, t, b in rows))

    def test_textures_only_on_wood_materials_and_shared_between_nodes(self):
        self.assertEqual(C.glb_stats(self.glb("kapi-barn-lake-90"))["images"], 0)
        self.assertEqual(C.glb_stats(self.glb("kapi-cep-lake-90"))["images"], 0)
        self.assertEqual(C.glb_stats(self.glb("kapi-surme-beyaz-180x220"))["images"], 0)  # beyaz is factor materials only
        self.assertEqual(C.glb_stats(self.glb("kapi-barn-citali-90"))["images"], 6)  # Oak, OakH x three maps
        doc, _ = C.parse_glb(self.glb("kapi-surme-antrasit-180x220"))
        sash = next(i for i, m in enumerate(doc["materials"]) if m["name"] == "Sash")
        users = [n["name"] for n in doc["nodes"] if any(p["material"] == sash for p in doc["meshes"][n["mesh"]]["primitives"])]
        self.assertEqual(sorted(users), ["Body", "Slide_Panel"])  # one glTF material, two meshes

    def test_travel_per_mode(self):
        for a, d in self.each():
            aid = a["assetId"]
            rec = self.receipt(aid)
            slide = rec["measured"]["slide"]
            outer_w, hole_w = d["outer"]["width"], d["hole"]["width"]
            formula = S.slide_travel(d["mode"], outer_w, hole_w)
            self.assertAlmostEqual(slide["travel"], formula, delta=0.005, msg=aid)  # the drift rule of spec 4.1: +-5 mm
            self.assertAlmostEqual(slide["travel"], d["travel"], delta=0.0006, msg=aid)
            self.assertEqual((slide["mode"], slide["stackHint"]), (d["mode"], "LEFT"))
            self.assertEqual(sorted(slide["nodes"]), [n for n in S.GROUP_ORDER[a["type"]] if n.startswith("Slide_")])
            node = next(iter(slide["nodes"].values()))
            open_min, open_max = node["min"][0] - slide["travel"], node["max"][0] - slide["travel"]
            self.assertAlmostEqual(slide["openMin"][0], open_min, delta=0.0001, msg=aid)
            self.assertAlmostEqual(slide["openMax"][0], open_max, delta=0.0001, msg=aid)
            if d["mode"] == "SURFACE":
                self.assertAlmostEqual(slide["travel"], (outer_w + hole_w) / 2, delta=0.0006, msg=aid)
                self.assertAlmostEqual(open_max, -hole_w / 2, delta=0.0006, msg=aid)  # the open leaf stands beside the hole, clear of it
                rail_min = -(hole_w / 2 + outer_w + self.p["slidingTrack"]["overshoot"])
                self.assertAlmostEqual(open_min - self.p["slidingTrack"]["overshoot"], rail_min, delta=0.0006, msg=aid)  # and under the engine's rail
            elif d["mode"] == "POCKET":
                self.assertAlmostEqual(slide["travel"], outer_w - 0.04, delta=0.0006, msg=aid)
                self.assertAlmostEqual(open_max, -outer_w / 2 + 0.04, delta=0.0006, msg=aid)  # the pull edge stays 4 cm in the hole
                # the pull plate (SatinChrome in the moving node, a pull on each face) lies wholly on that 4 cm strip of the open leaf, so it can be grasped
                doc, binary = C.parse_glb(self.glb(aid))
                pull_lo, pull_hi = node_prim_bounds(doc, binary, "Slide_Leaf", "SatinChrome")
                self.assertGreaterEqual(pull_lo[0] - slide["travel"], open_max - 0.04 - 0.0006, aid)  # inside the visible strip
                self.assertLessEqual(pull_hi[0], node["max"][0] + 0.0006, aid)  # and on the leaf
                self.assertAlmostEqual(pull_hi[0] - pull_lo[0], self.p["geometry"]["cep"]["pullWidth"], delta=0.0006, msg=aid)
            else:
                self.assertAlmostEqual(slide["travel"], outer_w / 2, delta=0.0006, msg=aid)
                ff, gg = self.p["geometry"]["surme"]["frameFace"], self.p["geometry"]["surme"]["panelGap"]
                self.assertGreaterEqual(open_min, -outer_w / 2 + ff + gg - 0.0006, aid)  # the open panel stays inside the frame
                self.assertLess(open_max, 0.0, aid)  # and stands over the fixed panel on the left half

    def test_fixed_panel_overlaps_the_open_and_the_shut_panel_without_a_gap(self):
        # sürme: shut, the two panels cover the opening from jamb to jamb with the meeting overlap. Both numbers are READ FROM THE GLB (the fixed `Sash` in `Body`
        # and the moving node), never recomputed from the params.
        g = self.p["geometry"]["surme"]
        for a, d in self.each():
            if a["type"] != "surme":
                continue
            aid = a["assetId"]
            doc, binary = C.parse_glb(self.glb(aid))
            st = self.stats(aid)
            fixed_lo, fixed_hi = node_prim_bounds(doc, binary, "Body", "Sash")
            fixed_glass_lo, fixed_glass_hi = node_prim_bounds(doc, binary, "Body", "Glass")
            moving = st["nodes"]["Slide_Panel"]
            half = d["outer"]["width"] / 2
            # shut: the fixed panel's right edge stands past the moving panel's left edge by the overlap, with no gap
            self.assertAlmostEqual(fixed_hi[0] - moving["min"][0], g["overlap"], delta=0.0006, msg=aid)
            self.assertGreater(fixed_hi[0], moving["min"][0], aid)
            # the fixed panel starts at the left jamb and the moving panel ends at the right jamb: no gap to the frame either (only the panel gap)
            self.assertAlmostEqual(fixed_lo[0], -half + g["frameFace"] + g["panelGap"], delta=0.0006, msg=aid)
            self.assertAlmostEqual(moving["max"][0], half - g["frameFace"] - g["panelGap"], delta=0.0006, msg=aid)
            # open: the moving panel travels `measured.slide.travel` and then stands over the fixed panel, still overlapping it by more than the meeting overlap
            travel = self.receipt(aid)["measured"]["slide"]["travel"]
            self.assertLess(moving["max"][0] - travel, fixed_hi[0], aid)
            self.assertGreaterEqual(fixed_hi[0] - (moving["min"][0] - travel), g["overlap"], aid)
            # the fixed panel's glass lies inside its sash (the pane is not what closes the gap)
            self.assertLessEqual(fixed_glass_hi[0], fixed_hi[0], aid)
            self.assertGreaterEqual(fixed_glass_lo[0], fixed_lo[0], aid)


@unittest.skipUnless(BLENDER, "no local Blender")
class GuardAndRenderTest(unittest.TestCase):
    ID = "kapi-cep-lake-90"

    def run_gen(self, out, *extra, env=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out, "--only", self.ID, *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, **{"BLENDER_GPU": "off", **(env or {})}))  # determinism is pinned on the CPU

    def test_strict_path_refuses_unpinned_blender(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--no-render", "--image-digest", "sha256:" + "0" * 64, env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("is not the pinned 4.2.3", res.stdout + res.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_unknown_only_id_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", tmp, "--only", "kapi-nope",
                   "--allow-other-blender", "--no-render"]
            res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off"))  # determinism is pinned on the CPU
            self.assertNotEqual(res.returncode, 0)

    def test_renders_five_views_reproducibly_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp:
            shas = []
            for run in ("a", "b"):
                out = os.path.join(tmp, run)
                res = self.run_gen(out, "--allow-other-blender", "--samples", "2", env={"PYTHONHASHSEED": "0"})
                self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
                self.assertEqual(os.listdir(out), [self.ID])
                rec = json.loads(Path(out, self.ID, "receipt.json").read_text("utf-8"))
                self.assertEqual([o["path"] for o in rec["outputs"]], [f"{self.ID}.glb", "studio.webp", "studio-3q.webp", "studio-open.webp", "room.webp", "room-open.webp"])
                for o in rec["outputs"][1:]:
                    blob = Path(out, self.ID, o["path"]).read_bytes()
                    self.assertEqual(blob[:4], b"RIFF")
                    self.assertEqual(blob[8:12], b"WEBP")
                shas.append({o["path"]: o["sha256"] for o in rec["outputs"]})
            self.assertEqual(shas[0], shas[1])  # the GLB and the five renders
            self.assertNotEqual(shas[0]["room.webp"], shas[0]["room-open.webp"])  # the open state really differs
            self.assertNotEqual(shas[0]["studio.webp"], shas[0]["studio-open.webp"])
            res = self.run_gen(os.path.join(tmp, "a"), "--allow-other-blender", "--no-render", env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)  # a finished asset is never overwritten


if __name__ == "__main__":
    unittest.main()
