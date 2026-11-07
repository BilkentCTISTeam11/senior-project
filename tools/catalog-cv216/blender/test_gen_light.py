"""CV2-16c1 tests of gen_light.py without Blender (no `bpy`): the strict params check, `--check-params` and the pure geometry.

    python3 -m unittest tools/catalog-cv216/blender/test_gen_light.py
"""
import copy
import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location("gen_light", HERE / "gen_light.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
PARAMS = HERE / "params-16c1.json"
PARAMS_REC = HERE / "params-04g.json"


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def params_rec():
    return json.loads(PARAMS_REC.read_text("utf-8"))


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())
        self.assertEqual([a["assetId"] for a in p["assets"]], [row[0] for row in gen.SIZE_TABLE])
        self.assertEqual(len(p["assets"]), 9)
        self.assertEqual(p["blender"], "4.2.3")
        self.assertEqual(p["licence"]["id"], "CC0-1.0")

    def test_spec_dimensions_and_photometry(self):
        assets = {a["assetId"]: a for a in params()["assets"]}
        slim, cyl = assets["spot-slim-100"], assets["spot-cyl-90"]
        self.assertEqual((slim["build"]["bodyDiameter"], slim["build"]["bodyHeight"]), (0.1, 0.035))
        self.assertEqual((slim["build"]["glowDiameter"], slim["build"]["glowY"], slim["build"]["chamfer"]), (0.084, 0.0005, 0.004))
        self.assertEqual(slim["photometry"], {"watts": 12, "lumen": 1000, "colorTemp": 3000, "beamDeg": 100, "cri": 80})
        self.assertEqual((cyl["build"]["bodyDiameter"], cyl["build"]["bodyHeight"]), (0.09, 0.1))
        self.assertEqual((cyl["build"]["glowDiameter"], cyl["build"]["glowY"]), (0.06, 0.01))
        self.assertEqual(cyl["photometry"]["lumen"], 800)
        self.assertEqual(assets["spot-slim-200"]["build"]["bodyDiameter"], 0.2)
        self.assertEqual(assets["spot-cyl-110"]["photometry"]["lumen"], 1200)
        for asset in assets.values():
            self.assertEqual(asset["build"]["segments"], 32)
            listing = asset["listing"]
            # Listing = dimensions + "tahmini"; photometrics stay internal (owner 2026-11-03).
            self.assertIn("Fiyat tahminidir", listing["descriptionTr"])
            self.assertIn(f"Ø{round(asset['build']['bodyDiameter'] * 1000)}", listing["nameTr"])
            for token in ("lm", "lümen", " W", "K,", "CRI"):
                self.assertNotIn(token, listing["nameTr"] + listing["descriptionTr"])

    def refuse(self, mutate, needle):
        p = params()
        mutate(p)
        with self.assertRaises(gen.ParamsError) as ctx:
            gen.validate_params(p)
        self.assertIn(needle, str(ctx.exception))

    def test_refusals(self):
        self.refuse(lambda p: p.update(extra=1), "params: keys")
        self.refuse(lambda p: p["assets"][0].update(origin="bottom-centre"), "assets[0]: keys")
        self.refuse(lambda p: p.update(blender="5.2.2"), "params.blender")
        self.refuse(lambda p: p["render"].update(px=512), "render.px")
        self.refuse(lambda p: p["assets"][0].update(kind="panel"), "kind must be")
        self.refuse(lambda p: p["assets"][0]["build"].update(glowDiameter=0.2), "glow must fit")
        self.refuse(lambda p: p.update(maxTriangles=300), "over maxTriangles")
        self.refuse(lambda p: p["glow"].update(factor=0.5), "0.8 Glow rule")
        self.refuse(lambda p: p["assets"][2].update(assetId="spot-slim-100"), "duplicate")
        self.refuse(lambda p: p["assets"][0]["listing"].update(mount="wall"), "ceiling spot")
        self.refuse(lambda p: p["assets"][0]["build"].update(reflector=True), "reflector belongs")
        self.refuse(lambda p: p["licence"].update(author="Someone"), "licence")
        self.refuse(lambda p: p["assets"][0]["photometry"].update(lumen=True), "integer expected")
        self.refuse(lambda p: p["assets"][1]["photometry"].update(lumen=1100), "SIZE_TABLE")
        self.refuse(lambda p: p["assets"].pop(), "SIZE_TABLE")
        self.refuse(lambda p: p["assets"][0]["build"].update(bodyHeight=0.031), "SIZE_TABLE")

    def test_check_params_cli(self):
        ok = subprocess.run([sys.executable, str(HERE / "gen_light.py"), "--check-params", "--params", str(PARAMS)], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        out = json.loads(ok.stdout)
        self.assertEqual(out["paramsSha256"], gen.sha256_bytes(PARAMS.read_bytes()))
        with tempfile.TemporaryDirectory() as d:
            bad = copy.deepcopy(params())
            bad["assets"][0]["build"]["segments"] = 4
            path = Path(d) / "bad.json"
            path.write_text(json.dumps(bad), "utf-8")
            res = subprocess.run([sys.executable, str(HERE / "gen_light.py"), "--check-params", "--params", str(path)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2)
            self.assertIn("params_invalid", res.stderr)


class GeometryTest(unittest.TestCase):
    def test_triangles_within_budget(self):
        for asset in params()["assets"]:
            self.assertLessEqual(gen.estimate_triangles(asset["build"]), 2000)

    def test_revolve_bounds_are_bottom_centre(self):
        for asset in params()["assets"]:
            build = asset["build"]
            verts, faces = gen.revolve(gen.profile_points(build), build["segments"])
            gv, _ = gen.disc_down(build["glowDiameter"] / 2, build["glowY"], build["segments"])
            xs = [v[0] for v in verts + gv]
            ys = [v[1] for v in verts + gv]
            zs = [v[2] for v in verts + gv]
            self.assertAlmostEqual(min(zs), 0.0)
            self.assertAlmostEqual(max(zs), build["bodyHeight"])
            self.assertAlmostEqual(max(xs), build["bodyDiameter"] / 2)
            self.assertAlmostEqual(min(xs) + max(xs), 0.0, places=9)
            self.assertAlmostEqual(min(ys) + max(ys), 0.0, places=6)
            self.assertTrue(all(len(f) in (3, 4) for f in faces))

    def test_glow_disc_faces_down(self):
        verts, faces = gen.disc_down(0.042, 0.0005, 32)
        a, b, c = (verts[i] for i in faces[0])
        u = [b[i] - a[i] for i in range(3)]
        v = [c[i] - a[i] for i in range(3)]
        nz = u[0] * v[1] - u[1] * v[0]
        self.assertLess(nz, 0)

    def test_kelvin_tint_is_warm_at_3000(self):
        r, g, b = gen.colour_of_kelvin(3000)
        self.assertEqual(r, 1.0)
        self.assertTrue(r > g > b > 0)
        self.assertFalse(any(math.isnan(x) for x in (r, g, b)))



class RecessedParamsTest(unittest.TestCase):
    """CV2-04g S3: the `spot_recessed` set (params-04g.json), spec CV2-04g §6."""

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params_rec())
        self.assertEqual([a["assetId"] for a in p["assets"]], ["spot-rec-80", "spot-rec-100", "spot-rec-120"])
        self.assertEqual([row[0] for row in gen.SIZE_TABLE_REC], [a["assetId"] for a in p["assets"]])
        self.assertEqual(p["setId"], "cv216-04g-recessed")
        self.assertEqual(p["blender"], "4.2.3")
        self.assertEqual(p["licence"]["id"], "CC0-1.0")
        self.assertIn("spot_recessed", gen.KINDS)
        self.assertIn("spot_surface", gen.KINDS)

    def test_spec_table(self):
        assets = {a["assetId"]: a for a in params_rec()["assets"]}
        expected = {
            # ring Ø, H, flange, depth, glow Ø, glow above the plane, cut-out Ø, lumen
            "spot-rec-80": (0.08, 0.06, 0.003, 0.057, 0.052, 0.008, 0.064, 700),
            "spot-rec-100": (0.1, 0.068, 0.003, 0.065, 0.07, 0.01, 0.084, 1000),
            "spot-rec-120": (0.12, 0.072, 0.003, 0.069, 0.088, 0.012, 0.104, 1400),
        }
        for aid, (ring, h, t, depth, glow, above, cut, lm) in expected.items():
            b = assets[aid]["build"]
            self.assertEqual((b["ringDiameter"], b["height"], b["flange"], b["glowDiameter"], b["glowAbovePlane"], b["cutDiameter"]), (ring, h, t, glow, above, cut))
            self.assertAlmostEqual(b["recessDepth"], depth, places=9)
            self.assertAlmostEqual(b["recessDepth"], b["height"] - b["flange"], places=9)
            self.assertEqual(assets[aid]["photometry"]["lumen"], lm)
            self.assertEqual((b["segments"], b["cavityClosed"]), (32, True))
            listing = assets[aid]["listing"]
            self.assertIn(f"Ø{round(ring * 1000)}", listing["nameTr"])
            self.assertIn(f"montaj deliği Ø{round(cut * 1000)} mm", listing["descriptionTr"])
            self.assertNotIn("gömme led spot", (listing["nameTr"] + listing["descriptionTr"]).casefold())
            for token in ("lm", "lümen", " W", "K,", "CRI"):
                self.assertNotIn(token, listing["nameTr"] + listing["descriptionTr"])

    def refuse(self, mutate, needle):
        p = params_rec()
        mutate(p)
        with self.assertRaises(gen.ParamsError) as ctx:
            gen.validate_params(p)
        self.assertIn(needle, str(ctx.exception))

    def test_refusals(self):
        b = lambda p, n=1: p["assets"][n]["build"]  # noqa: E731
        self.refuse(lambda p: p.update(extra=1), "params: keys")
        self.refuse(lambda p: p.pop("reflector"), "params: keys")
        self.refuse(lambda p: p["assets"][0].update(kind="spot_surface"), "kind must be")
        self.refuse(lambda p: b(p).update(cavityClosed=False), "cavityClosed must be true")
        self.refuse(lambda p: b(p).update(recessDepth=0.06), "recessDepth must equal height - flange")
        self.refuse(lambda p: b(p).update(cutDiameter=0.086), "cutDiameter must be the ring minus")
        self.refuse(lambda p: b(p).update(canDiameter=0.088), "can radius below the cut radius + 4 mm")
        self.refuse(lambda p: b(p).update(canDiameter=0.101), "can must not be wider")
        self.refuse(lambda p: b(p).update(glowDiameter=0.08), "glow must fit inside the opening")
        self.refuse(lambda p: b(p).update(openingDiameter=0.09), "glow must fit inside the opening")
        self.refuse(lambda p: b(p).update(glowAbovePlane=0.0), "outside")
        self.refuse(lambda p: b(p).update(glowAbovePlane=0.066), "lens must lie above the plane line and under the top cap")
        self.refuse(lambda p: p.update(maxTriangles=300), "over maxTriangles")
        self.refuse(lambda p: p["assets"][1]["listing"].update(mount="wall"), "ceiling spot")
        self.refuse(lambda p: p["assets"][1]["listing"].update(nameTr="Gömme LED Spot Ø100"), "legacy name")
        self.refuse(lambda p: p["assets"][1]["listing"].update(nameTr="Gömme Downlight LED"), "ring diameter")
        self.refuse(lambda p: p["assets"][1]["listing"].update(descriptionTr="Gömme spot Ø 100. Fiyat tahminidir."), "cut-out")
        self.refuse(lambda p: p["assets"][1]["photometry"].update(lumen=1100), "SIZE_TABLE_REC")
        self.refuse(lambda p: p["assets"].pop(), "SIZE_TABLE_REC")
        self.refuse(lambda p: b(p).update(height=0.069, recessDepth=0.066), "SIZE_TABLE_REC")
        self.refuse(lambda p: p.update(setId="cv216-16c1-spots"), "params: keys")  # the surface validator takes over and refuses the reflector block

    def test_surface_params_still_dispatch(self):
        self.assertEqual(gen.validate_params(params())["setId"], "cv216-16c1-spots")

    def test_check_params_cli(self):
        ok = subprocess.run([sys.executable, str(HERE / "gen_light.py"), "--check-params", "--params", str(PARAMS_REC)], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        out = json.loads(ok.stdout)
        self.assertEqual(out["paramsSha256"], gen.sha256_bytes(PARAMS_REC.read_bytes()))
        self.assertEqual(out["assets"], ["spot-rec-80", "spot-rec-100", "spot-rec-120"])
        with tempfile.TemporaryDirectory() as d:
            bad = copy.deepcopy(params_rec())
            bad["assets"][0]["build"]["cavityClosed"] = False
            path = Path(d) / "bad.json"
            path.write_text(json.dumps(bad), "utf-8")
            res = subprocess.run([sys.executable, str(HERE / "gen_light.py"), "--check-params", "--params", str(path)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2)
            self.assertIn("params_invalid", res.stderr)


class RecessedGeometryTest(unittest.TestCase):
    def test_triangles_within_budget(self):
        for asset in params_rec()["assets"]:
            self.assertLessEqual(gen.estimate_triangles_recessed(asset["build"]), 2000)

    def test_profile_is_a_closed_can(self):
        for asset in params_rec()["assets"]:
            b = asset["build"]
            profile = gen.recessed_profile(b)
            ring_r, can_r, cut_r = b["ringDiameter"] / 2, b["canDiameter"] / 2, b["cutDiameter"] / 2
            t, h = b["flange"], b["height"]
            # ring underside at z = 0, flange top (the ceiling plane) at z = t, can wall to the top, then a cap to the axis
            self.assertEqual(profile[0][1], 0.0)
            self.assertAlmostEqual(profile[1][0], ring_r)
            self.assertAlmostEqual(profile[2][1], t)
            self.assertEqual(profile[-1], (0.0, h))
            self.assertAlmostEqual(profile[-2][1], h)
            self.assertGreaterEqual(profile[-2][0], cut_r + 0.004 - 1e-9)
            self.assertLessEqual(profile[-2][0], ring_r)
            # lens above the plane line and under the cap; flange covers the cut by >= 8 mm; depth = H - t
            self.assertGreater(gen.recessed_glow_z(b), t)
            self.assertLess(gen.recessed_glow_z(b), h)
            self.assertGreaterEqual(ring_r - cut_r, 0.008 - 1e-9)
            self.assertAlmostEqual(b["recessDepth"], h - t)

    def test_bounds_are_bottom_centre(self):
        for asset in params_rec()["assets"]:
            b = asset["build"]
            verts, faces = gen.revolve(gen.recessed_profile(b), b["segments"])
            gv, _ = gen.disc_down(b["glowDiameter"] / 2, gen.recessed_glow_z(b), b["segments"])
            rv, _ = gen.recessed_reflector(b)
            allv = verts + gv + rv
            zs = [v[2] for v in allv]
            xs = [v[0] for v in allv]
            ys = [v[1] for v in allv]
            self.assertAlmostEqual(min(zs), 0.0)
            self.assertAlmostEqual(max(zs), b["height"])
            self.assertAlmostEqual(max(xs), b["ringDiameter"] / 2)
            self.assertAlmostEqual(min(xs) + max(xs), 0.0, places=9)
            self.assertAlmostEqual(min(ys) + max(ys), 0.0, places=6)
            self.assertTrue(all(len(f) in (3, 4) for f in faces))

    def test_reflector_spans_opening_to_lens(self):
        b = params_rec()["assets"][1]["build"]
        verts, faces = gen.recessed_reflector(b)
        zs = sorted({round(v[2], 9) for v in verts})
        self.assertEqual(zs, [0.0, round(gen.recessed_glow_z(b), 9)])
        self.assertEqual(len(faces), b["segments"])

    def test_extent_selects_the_kind(self):
        rec = params_rec()["assets"][1]
        for got, want in zip(gen.extent(rec), (0.1, 0.068, 0.003, 0.013, 0.07)):
            self.assertAlmostEqual(got, want, places=9)
        surf = params()["assets"][1]
        self.assertEqual(gen.extent(surf), (0.1, 0.035, 0.035, 0.0005, 0.084))


if __name__ == "__main__":
    unittest.main()
