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


def params():
    return json.loads(PARAMS.read_text("utf-8"))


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


if __name__ == "__main__":
    unittest.main()
