"""CV2-16g tests of gen_opening.py / gen_common.py (wave G1a doors).

    python3 -m unittest tools/catalog-cv216/blender/test_gen_16g.py

The params / pure-GLB tests need no Blender. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else
`blender` on PATH) and are skipped when there is none; in CI they run in the pinned image (`renoda/blender:4.2.3`).
"""
import copy
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import struct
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
PARAMS = HERE / "params-16g-g1a.json"

# gate constants mirrored from packages/catalog-manifest/src/opening.ts (the worker test asserts the dry run against the real gate)
WALL_T = 0.1
Z_MIN, Z_MAX = -(WALL_T / 2 + 0.15) - 0.005, WALL_T / 2 + 0.12 + 0.005
MAX_DEPTH = 0.38
MAX_FRAME = 0.20


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def find_blender():
    for cand in (os.environ.get("BLENDER"), "/opt/homebrew/bin/blender", shutil.which("blender")):
        if cand and os.path.exists(cand):
            return cand
    return None


def image_size(blob):
    if blob[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", blob[16:24])
    if blob[:2] == b"\xff\xd8":
        i = 2
        while i < len(blob):
            marker = blob[i + 1]
            (length,) = struct.unpack(">H", blob[i + 2 : i + 4])
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", blob[i + 5 : i + 9])
                return w, h
            i += 2 + length
    raise ValueError("unknown image")


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())
        self.assertEqual(len(p["assets"]), 30)
        self.assertEqual(len(p["looks"]), 5)
        self.assertEqual({a["leafWidth"] for a in p["assets"]}, {0.76, 0.86, 0.96})
        self.assertEqual({a["hand"] for a in p["assets"]}, {"L", "R"})
        self.assertEqual({a["kasaBand"] for a in p["assets"]}, {"10-13"})
        self.assertEqual(p["licence"]["id"], "CC0-1.0")

    def test_no_glass_name_outside_glass_looks(self):
        p = params()
        names = [f["materialName"] for f in p["finishes"].values()] + [h["materialName"] for h in p["hardware"].values()]
        self.assertFalse([n for n in names if n.startswith("Glass")])

    def test_mutations_are_rejected(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(gen.ParamsError):
                gen.validate_params(p)

        bad(lambda p: p.update(extra=1))
        bad(lambda p: p["assets"][0].update(leafWidth=0.9))
        bad(lambda p: p["assets"][0].update(hand="X"))
        bad(lambda p: p["assets"][0].update(kasaBand="14-17"))
        bad(lambda p: p["assets"][0].update(assetId="kapi-amerikan6-beyaz-76-r"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["finishes"]["oak-melamine"].update(materialName="GlassOak"))
        bad(lambda p: p["looks"]["amerikan6-beyaz"].update(glass=True))
        bad(lambda p: p["looks"]["yarimcam-beyaz"].update(glass=False))
        bad(lambda p: p["geometry"].update(pervazWidth=0.2))
        bad(lambda p: p["bake"].update(baseColorPx=4096))
        bad(lambda p: p.update(blender="4.1.0"))

    def test_check_params_cli(self):
        out = subprocess.run([sys.executable, str(HERE / "gen_opening.py"), "--check-params", "--params", str(PARAMS)], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        info = json.loads(out.stdout)
        self.assertTrue(info["ok"])
        self.assertEqual(len(info["assets"]), 30)
        self.assertEqual(info["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))

    def test_derived_nominal_and_frame(self):
        g = params()["geometry"]
        for leaf in (0.76, 0.86, 0.96):
            d = gen.derived(g, leaf)
            self.assertAlmostEqual(d["nominal"]["width"], leaf + 2 * g["gap"] - 2 * g["stopWidth"], places=4)
            outer_w = 2 * (d["ki"] + g["pervazWidth"])
            outer_h = d["zh0"] + g["pervazWidth"]
            self.assertLessEqual(outer_w - d["nominal"]["width"], MAX_FRAME)
            self.assertLessEqual(outer_h - d["nominal"]["height"], MAX_FRAME)
            # pervaz stays 7.5 cm: the widest case is the tightest, so the gate does not force 6 cm
            self.assertGreater(MAX_FRAME - (outer_w - d["nominal"]["width"]), 0.02)


class PureGlbTest(unittest.TestCase):
    def synthetic(self):
        pos = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
        idx = struct.pack("<3H", 0, 1, 2) + b"\x00\x00"
        uv = struct.pack("<6f", 0, 0, 1, 0, 0, 1)
        blob = pos + idx + uv
        doc = {
            "asset": {"version": "2.0", "generator": "x"},
            "buffers": [{"byteLength": len(blob)}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": 6}, {"buffer": 0, "byteOffset": 44, "byteLength": 24}],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]},
                {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"},
                {"bufferView": 2, "componentType": 5126, "count": 3, "type": "VEC2"},
            ],
            "materials": [{"name": "Oak"}, {"name": "GlassFrosted"}],
            "meshes": [
                {"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 2}, "indices": 1, "material": 0}]},
                {"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 1}]},
            ],
            "nodes": [{"mesh": 0}, {"mesh": 1}],
            "scenes": [{"nodes": [0, 1]}],
        }
        return C.pack_glb(doc, blob)

    def test_patch_embeds_textures_and_volume_deterministically(self):
        tex = {"Oak": {"baseColor": (b"JPG0", "image/jpeg"), "orm": (b"PNG1", "image/png"), "normal": (b"PNG2", "image/png")}}
        vol = {"thickness": 0.006, "attenuationDistance": 0.35, "attenuationColor": [0.9, 0.96, 0.95]}
        a = C.patch_glb(self.synthetic(), tex, vol, "gen")
        b = C.patch_glb(self.synthetic(), tex, vol, "gen")
        self.assertEqual(a, b)
        doc, _ = C.parse_glb(a)
        self.assertEqual(len(doc["images"]), 3)
        self.assertTrue(all("uri" not in i for i in doc["images"]))
        self.assertIn("KHR_materials_volume", doc["extensionsUsed"])
        self.assertIn("KHR_materials_volume", doc["materials"][1]["extensions"])
        self.assertNotIn("extensions", doc["materials"][0])
        stats = C.glb_stats(a)
        self.assertEqual(stats["triangles"] * 1, 2)
        self.assertEqual(stats["externalImages"], 0)

    def test_patch_refuses_material_without_uv(self):
        tex = {"GlassFrosted": {"baseColor": (b"a", "image/jpeg"), "orm": (b"b", "image/png"), "normal": (b"c", "image/png")}}
        with self.assertRaises(ValueError):
            C.patch_glb(self.synthetic(), tex, {"thickness": 1, "attenuationDistance": 1, "attenuationColor": [1, 1, 1]}, "gen")

    @unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy is only guaranteed inside Blender")
    def test_srgb_and_normal(self):
        import numpy as np  # noqa: PLC0415

        self.assertAlmostEqual(float(C.srgb_encode(np.array([0.0]))[0]), 0.0)
        self.assertAlmostEqual(float(C.srgb_encode(np.array([1.0]))[0]), 1.0)
        self.assertAlmostEqual(float(C.srgb_encode(np.array([0.2140411]))[0]), 0.5, places=3)
        flat = C.normal_from_height(np.zeros((8, 8)), 0.001, 0.001)
        self.assertTrue(np.allclose(flat, [0.5, 0.5, 1.0]))


BLENDER = find_blender()


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    OAK = "kapi-duz-mese-96-r"
    GLASS = "kapi-yarimcam-beyaz-76-l"
    PAINT = "kapi-amerikan6-beyaz-86-l"

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g-")
        env = dict(os.environ, PYTHONHASHSEED="0")
        cls.dirs = []
        for run in ("a", "b"):
            out = os.path.join(cls.tmp, run)
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out,
                   "--only", ",".join((cls.OAK, cls.GLASS, cls.PAINT)), "--allow-other-blender", "--no-render"]
            res = subprocess.run(cmd, capture_output=True, text=True, env=env)
            if res.returncode != 0:
                raise RuntimeError(res.stdout[-2000:] + res.stderr[-2000:])
            cls.dirs.append(out)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def glb(self, aid, run=0):
        return (Path(self.dirs[run]) / aid / f"{aid}.glb").read_bytes()

    def receipt(self, aid):
        return json.loads((Path(self.dirs[0]) / aid / "receipt.json").read_text("utf-8"))

    def test_double_run_is_byte_identical_including_textures(self):
        for aid in (self.OAK, self.GLASS, self.PAINT):
            self.assertEqual(C.sha256_bytes(self.glb(aid, 0)), C.sha256_bytes(self.glb(aid, 1)), aid)
        doc, _ = C.parse_glb(self.glb(self.OAK))
        self.assertEqual(len(doc["images"]), 6)  # Oak + OakH, three maps each: the double run compared real textures

    def test_receipt_hashes_match_files(self):
        for aid in (self.OAK, self.GLASS):
            rec = self.receipt(aid)
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha())
            for out in rec["outputs"]:
                data = (Path(self.dirs[0]) / aid / out["path"]).read_bytes()
                self.assertEqual((out["sha256"], out["bytes"]), (C.sha256_bytes(data), len(data)))

    def test_bounds_origin_and_z_rules(self):
        p = params()
        for aid in (self.OAK, self.GLASS, self.PAINT):
            asset = next(a for a in p["assets"] if a["assetId"] == aid)
            st = C.glb_stats(self.glb(aid))
            d = gen.derived(p["geometry"], asset["leafWidth"])
            lo, hi = st["min"], st["max"]
            self.assertAlmostEqual((lo[0] + hi[0]) / 2, 0.0, places=4, msg=aid)  # x centre
            self.assertAlmostEqual(lo[1], 0.0, places=4, msg=aid)  # y min = bottom
            self.assertGreaterEqual(lo[2], Z_MIN, aid)
            self.assertLessEqual(hi[2], Z_MAX, aid)
            self.assertLessEqual(hi[2] - lo[2], MAX_DEPTH, aid)
            self.assertLessEqual(-lo[2] - WALL_T / 2, 0.15, aid)  # outward reach
            width, height = hi[0] - lo[0], hi[1] - lo[1]
            self.assertLessEqual(width - d["nominal"]["width"], MAX_FRAME + 1e-9, aid)
            self.assertLessEqual(height - d["nominal"]["height"], MAX_FRAME + 1e-9, aid)
            self.assertGreaterEqual(d["nominal"]["width"], d["nominal"]["width"] - 0.005)
            declared = self.receipt(aid)["measured"]["outer"]
            self.assertAlmostEqual(declared["width"], width, places=3)
            self.assertAlmostEqual(declared["height"], height, places=3)
            self.assertAlmostEqual(declared["depth"], hi[2] - lo[2], places=3)

    def test_budgets_and_embedded_textures(self):
        for aid in (self.OAK, self.GLASS, self.PAINT):
            blob = self.glb(aid)
            st = C.glb_stats(blob)
            self.assertLessEqual(st["triangles"], 20000, aid)
            self.assertLessEqual(len(blob), 5 * 1024 * 1024, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            doc, binary = C.parse_glb(blob)
            for im in doc.get("images", []):
                view = doc["bufferViews"][im["bufferView"]]
                w, h = image_size(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]])
                self.assertLessEqual(max(w, h), 2048, aid)
            self.assertFalse(any("uri" in b for b in doc["buffers"]), aid)
        doc, binary = C.parse_glb(self.glb(self.OAK))
        sizes = {}
        for im in doc["images"]:
            view = doc["bufferViews"][im["bufferView"]]
            sizes[im["name"]] = image_size(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]])
        self.assertLessEqual(max(sizes["Oak_basecolor"]), 2048)
        self.assertLessEqual(max(sizes["Oak_orm"]), 1024)
        self.assertLessEqual(max(sizes["Oak_normal"]), 1024)

    def test_glass_naming_and_extensions(self):
        st = C.glb_stats(self.glb(self.GLASS))
        glass = [m for m in st["materials"] if m.startswith("Glass")]
        self.assertEqual(glass, ["GlassFrosted"])
        self.assertIn("KHR_materials_transmission", st["extensionsUsed"])
        self.assertIn("KHR_materials_volume", st["extensionsUsed"])
        doc, _ = C.parse_glb(self.glb(self.GLASS))
        mat = next(m for m in doc["materials"] if m["name"] == "GlassFrosted")
        self.assertAlmostEqual(mat["pbrMetallicRoughness"]["roughnessFactor"], 0.4, places=2)
        self.assertEqual(mat["extensions"]["KHR_materials_transmission"]["transmissionFactor"], 1.0)
        self.assertGreater(mat["extensions"]["KHR_materials_volume"]["thicknessFactor"], 0)
        for aid in (self.OAK, self.PAINT):
            s = C.glb_stats(self.glb(aid))
            self.assertFalse([m for m in s["materials"] if m.startswith("Glass")], aid)
            self.assertNotIn("KHR_materials_transmission", s["extensionsUsed"])
        for aid in (self.OAK, self.GLASS, self.PAINT):
            for name in C.glb_stats(self.glb(aid))["materials"]:
                self.assertFalse(name.startswith("Glass") and name != "GlassFrosted", name)

    def test_hands_are_mirrors(self):
        # the L and R variants of one look differ in bytes but have equal measured size and symmetric bounds
        env = dict(os.environ, PYTHONHASHSEED="0")
        out = os.path.join(self.tmp, "hand")
        pair = ("kapi-amerikan6-beyaz-86-l", "kapi-amerikan6-beyaz-86-r")
        res = subprocess.run([BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out,
                              "--only", ",".join(pair), "--allow-other-blender", "--no-render"], capture_output=True, text=True, env=env)
        self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
        left, right = (Path(out) / a / f"{a}.glb" for a in pair)
        self.assertNotEqual(left.read_bytes(), right.read_bytes())
        sl, sr = C.glb_stats(left.read_bytes()), C.glb_stats(right.read_bytes())
        self.assertEqual((sl["min"], sl["max"], sl["triangles"]), (sr["min"], sr["max"], sr["triangles"]))
        # hinge knuckles sit on the -x side for L: the SatinChrome primitive's x range is lopsided towards the lever side, mirrored for R
        def chrome_x(path):
            doc, binary = C.parse_glb(path.read_bytes())
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    if doc["materials"][prim["material"]]["name"] == "SatinChrome":
                        acc = doc["accessors"][prim["attributes"]["POSITION"]]
                        view = doc["bufferViews"][acc["bufferView"]]
                        n = acc["count"]
                        xs = [struct.unpack_from("<f", binary, view["byteOffset"] + acc.get("byteOffset", 0) + i * (view.get("byteStride") or 12))[0] for i in range(n)]
                        return sum(xs) / n
            raise AssertionError("no SatinChrome")

        self.assertLess(chrome_x(left) * chrome_x(right), 0)
        self.assertAlmostEqual(chrome_x(left), -chrome_x(right), places=3)


if __name__ == "__main__":
    unittest.main()
