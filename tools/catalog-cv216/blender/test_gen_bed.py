"""CV2-24 B1 tests of gen_bed.py (undressed beds).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_bed.py'      (pytest collects the same classes)

The params / dimension / contract tests need no Blender. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else
`blender` on PATH) and are skipped when there is none; in CI they run in the pinned image (`renoda/blender:4.2.3`).
"""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
SPEC = importlib.util.spec_from_file_location("gen_bed", HERE / "gen_bed.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
import test_gen_16g as T16  # noqa: E402  (helper only)

PARAMS = HERE / "params-24b1.json"
BLENDER = T16.find_blender()
SIZES = ["90x190", "100x200", "120x200", "140x190", "160x200", "180x200"]


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def fake_measured(d, **over):
    """What a perfect GLB of `d` would measure (glTF space, origin bottom-centre)."""
    m = {
        "min": [-d["outerW"] / 2, 0.0, d["zmin"]],
        "max": [d["outerW"] / 2, d["H"], d["zmax"]],
        "mattress": {"w": d["w"], "l": d["l"], "topY": d["topY"], "x0": d["x0"], "x1": d["x1"], "z0": d["z0"], "z1": d["z1"]},
        "triangles": 6000,
        "bytes": 3_000_000,
        "maxTriangles": 25000,
        "maxBytes": 6 * 1024 * 1024,
    }
    m.update(over)
    return m


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())
        self.assertEqual(len(p["assets"]), 48)
        self.assertEqual(p["defaultSize"], "160x200")
        self.assertEqual([s["label"] for s in p["sizes"]], SIZES)
        fam = {}
        for a in p["assets"]:
            fam.setdefault((a["style"], a["colour"]), []).append(a["size"])
            self.assertRegex(a["assetId"], r"^yatak-[a-z0-9-]+-(90x190|100x200|120x200|140x190|160x200|180x200)$")
        self.assertEqual(len(fam), 8)  # one SIZE family per style x colour
        self.assertEqual({s: sorted(v["colours"]) for s, v in p["styles"].items()},
                         {"baza-kapitone": ["antrasit", "bej", "gri"], "ahsap-karyola": ["ceviz", "mese"], "metal-karyola": ["beyaz", "siyah"],
                          "dosemeli-cerceve": ["adacayi"]})
        self.assertEqual(p["licence"]["id"], "CC0-1.0")

    def test_material_names_are_not_glass_words(self):
        for n in params()["materials"].values():
            self.assertFalse(gen.looks_like_glass(n), n)

    def test_check_params_cli_runs_without_bpy(self):
        res = subprocess.run([sys.executable, str(HERE / "gen_bed.py"), "--params", str(PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(len(out["assets"]), 48)
        self.assertEqual(out["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))

    def test_mutations_are_rejected(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(gen.ParamsError):
                gen.validate_params(p)

        bad(lambda p: p.update(extra=1))
        bad(lambda p: p.update(blender="4.1.0"))
        bad(lambda p: p["geometry"].update(maxTriangles=30000))
        bad(lambda p: p["geometry"].update(footGapM=0.02))
        bad(lambda p: p["bake"].update(baseColorPx=4096))
        bad(lambda p: p["styles"]["baza-kapitone"].update(topY=0.6))
        bad(lambda p: p["styles"]["baza-kapitone"].update(mattressH=0.3))
        bad(lambda p: p["styles"]["baza-kapitone"].update(headT=0.1))
        bad(lambda p: p["styles"]["baza-kapitone"].update(sideT=0.05))
        bad(lambda p: p["materials"].update(ticking="Glass"))
        bad(lambda p: p["materials"].update(piping="Ticking"))
        bad(lambda p: p["assets"].pop())
        bad(lambda p: p["assets"][0].update(assetId="yatak-nope"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["sizes"].pop())
        bad(lambda p: p["sizes"][0].update(label="91x190"))


class DimensionsTest(unittest.TestCase):
    """The pure dimension / seat / bounds maths for every one of the 48 products."""

    def all_dims(self):
        p = gen.validate_params(params())
        for a in p["assets"]:
            yield a, gen.derive(p, a["style"], a["size"])

    def test_derive_is_deterministic(self):
        p = params()
        for a in p["assets"]:
            self.assertEqual(json.dumps(gen.derive(p, a["style"], a["size"]), sort_keys=True), json.dumps(gen.derive(p, a["style"], a["size"]), sort_keys=True))

    def test_every_product_meets_the_contract(self):
        n = 0
        for a, d in self.all_dims():
            n += 1
            gen.check_contract(d, fake_measured(d))
            self.assertLessEqual(abs(d["topY"] - 0.45 * d["H"]), 0.01, a["assetId"])  # seat error <= 1 cm
            self.assertGreaterEqual(d["outerW"], d["w"], a["assetId"])
            self.assertLessEqual(d["outerW"], d["w"] + 0.06, a["assetId"])  # W <= bbox <= W + 0.06
            self.assertTrue(0.48 <= d["topY"] <= 0.55 and 0.22 <= d["mattressH"] <= 0.25, a["assetId"])
            self.assertTrue(0.6 <= d["H"] <= 1.3, a["assetId"])
            self.assertTrue(0.04 <= d["z0"] - d["zmin"] <= 0.08, a["assetId"])  # headboard depth
            self.assertLessEqual(d["zmax"] - d["z1"], 0.01 + 1e-9, a["assetId"])  # footboard
            self.assertGreaterEqual(d["D"], d["l"] + 0.04 - 1e-9, a["assetId"])  # bbox depth >= L + 0.04
            self.assertGreaterEqual(d["D"] - 1.92, 0.02 - 1e-9, a["assetId"])  # pillow - duvet gap
            self.assertAlmostEqual(d["x0"] + d["x1"], 0.0, places=6)
        self.assertEqual(n, 48)

    def test_worked_example_from_the_spec(self):
        d = gen.derive(params(), "baza-kapitone", "160x200")  # top 0.52 -> H 1.156
        self.assertEqual(d["H"], 1.156)
        self.assertEqual((d["w"], d["l"], d["outerW"], d["D"]), (1.6, 2.0, 1.64, 2.068))

    def test_contract_rejects_violations(self):
        d = gen.derive(params(), "ahsap-karyola", "160x200")

        def bad(**over):
            with self.assertRaises(gen.ContractError):
                gen.check_contract(d, fake_measured(d, **over))

        m = fake_measured(d)
        bad(triangles=25001)
        bad(bytes=6 * 1024 * 1024 + 1)
        bad(max=[m["max"][0] + 0.002, m["max"][1], m["max"][2]])  # 1 mm dims tolerance (width off by 4 mm)
        bad(max=[m["max"][0], m["max"][1] + 0.01, m["max"][2]])  # H no longer matches the seat plane
        bad(min=[m["min"][0], 0.01, m["min"][2]])  # origin not at the bottom
        bad(max=[m["max"][0], m["max"][1], m["max"][2] + 0.02])  # footboard too thick
        bad(mattress=dict(m["mattress"], z0=m["mattress"]["z0"] + 0.05, z1=m["mattress"]["z1"] + 0.05))  # headboard depth out of band
        bad(mattress=dict(m["mattress"], topY=0.47))  # seat plane off
        bad(mattress=dict(m["mattress"], w=1.72, x0=-0.86, x1=0.86))  # mattress wider than the bed
        bad(mattress=dict(m["mattress"], x0=-0.7, x1=0.9))  # not centred

    def test_axis_nodes_contain_quilt_cell_centres(self):
        pts, step = gen.axis_nodes(-0.8, 0.8, 0.12, 0.025)
        self.assertEqual(pts[0], -0.8)
        self.assertEqual(pts[-1], 0.8)
        self.assertEqual(pts, sorted(set(pts)))
        for k in range(1, 2 * round(1.6 / 0.12), 2):  # odd half-steps are the cell centres: the quilt peaks sit on grid nodes
            self.assertTrue(any(abs(p - (-0.8 + k * step / 2)) < 1e-6 for p in pts))
        self.assertEqual(gen.edge_drop(0.0, 0.025), 0.025)
        self.assertEqual(gen.edge_drop(0.025, 0.025), 0.0)


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    """Real generation (no render): the whole catalogue once (contract + budgets), a double run of one asset per style plus the size extremes."""
    SUBSET = ["yatak-baza-kapitone-gri-160x200", "yatak-ahsap-karyola-ceviz-160x200", "yatak-metal-karyola-beyaz-160x200", "yatak-dosemeli-cerceve-adacayi-160x200",
              "yatak-baza-kapitone-bej-90x190", "yatak-ahsap-karyola-mese-180x200"]

    @classmethod
    def run_gen(cls, out, only=None, *extra):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bed.py"), "--", "--params", str(PARAMS), "--out", out, "--allow-other-blender",
               "--no-render", *extra]
        if only:
            cmd += ["--only", ",".join(only)]
        res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
        if res.returncode != 0:
            raise RuntimeError(res.stdout[-2500:] + res.stderr[-2500:])

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen24b1-")
        cls.full = os.path.join(cls.tmp, "full")
        cls.run_gen(cls.full)
        cls.again = os.path.join(cls.tmp, "again")
        cls.run_gen(cls.again, cls.SUBSET)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def receipt(self, aid, root=None):
        return json.loads((Path(root or self.full) / aid / "receipt.json").read_text("utf-8"))

    def test_double_run_is_byte_identical(self):
        for aid in self.SUBSET:
            a = (Path(self.full) / aid / f"{aid}.glb").read_bytes()
            b = (Path(self.again) / aid / f"{aid}.glb").read_bytes()
            self.assertEqual(C.sha256_bytes(a), C.sha256_bytes(b), aid)
            doc, _ = C.parse_glb(a)
            self.assertGreaterEqual(len(doc["images"]), 3, aid)  # the comparison included real textures

    def test_all_48_meet_the_contract_and_budgets(self):
        p = gen.validate_params(params())
        self.assertEqual(sorted(os.listdir(self.full)), sorted(a["assetId"] for a in p["assets"]))
        for a in p["assets"]:
            aid = a["assetId"]
            d = gen.derive(p, a["style"], a["size"])
            rec = self.receipt(aid)
            glb = (Path(self.full) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(glb)
            measured = {"min": st["min"], "max": st["max"], "mattress": rec["measured"]["mattress"], "triangles": st["triangles"], "bytes": len(glb),
                        "maxTriangles": 25000, "maxBytes": 6 * 1024 * 1024}
            gen.check_contract(d, measured)  # raises with every failed assertion
            m = rec["measured"]
            self.assertLessEqual(m["seatErrorM"], 0.01, aid)
            self.assertAlmostEqual(m["outer"]["width"], d["outerW"], delta=0.001, msg=aid)
            self.assertAlmostEqual(m["outer"]["height"], d["H"], delta=0.001, msg=aid)
            self.assertAlmostEqual(m["outer"]["depth"], d["D"], delta=0.001, msg=aid)
            self.assertGreaterEqual(m["bboxMinusMattressW"], 0.0, aid)
            self.assertLessEqual(m["bboxMinusMattressW"], 0.06, aid)
            self.assertLessEqual(m["triangles"], 25000, aid)
            self.assertLessEqual(len(glb), 6 * 1024 * 1024, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            self.assertFalse(any(gen.looks_like_glass(n) for n in st["materials"]), aid)
            self.assertNotIn("KHR_materials_volume", st["extensionsUsed"], aid)
            self.assertIs(rec["dryRun"], True)
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha())

    def test_nothing_on_top_of_the_mattress(self):
        # the highest geometry over the mattress footprint IS the mattress top: no bedding mesh above topY except the headboard (z < mattress.z0)
        for aid in self.SUBSET:
            rec = self.receipt(aid)
            mt = rec["measured"]["mattress"]
            doc, binary = C.parse_glb((Path(self.full) / aid / f"{aid}.glb").read_bytes())
            import struct  # noqa: PLC0415

            top_over = -1e9
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    acc = doc["accessors"][prim["attributes"]["POSITION"]]
                    view = doc["bufferViews"][acc["bufferView"]]
                    off = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
                    stride = view.get("byteStride", 12)
                    for i in range(acc["count"]):
                        x, y, z = struct.unpack_from("<3f", binary, off + i * stride)
                        if mt["z0"] + 0.002 < z < mt["z1"] - 0.002 and abs(x) < mt["w"] / 2 - 0.002:
                            top_over = max(top_over, y)
            self.assertLessEqual(top_over, mt["topY"] + 0.0005, aid)


@unittest.skipUnless(BLENDER, "no local Blender")
class GuardTest(unittest.TestCase):
    ID = "yatak-metal-karyola-siyah-100x200"

    def run_gen(self, out, *extra, env=None, only=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bed.py"), "--", "--params", str(PARAMS), "--out", out, "--only", only or self.ID, *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, **(env or {})))

    def test_strict_path_refuses_unpinned_blender(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--no-render", "--image-digest", "sha256:" + "0" * 64, env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("is not the pinned 4.2.3", res.stdout + res.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_unknown_only_id_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--allow-other-blender", "--no-render", only="yatak-nope", env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("unknown assetId", res.stdout + res.stderr)

    def test_renders_exist_are_reproducible_and_a_finished_asset_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            shas = []
            for run in ("a", "b"):
                out = os.path.join(tmp, run)
                res = self.run_gen(out, "--allow-other-blender", "--samples", "4", env={"PYTHONHASHSEED": "0"})
                self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
                self.assertEqual(sorted(os.listdir(Path(out, self.ID))), sorted([f"{self.ID}.glb", "receipt.json", "room.webp", "studio.webp"]))
                rec = json.loads(Path(out, self.ID, "receipt.json").read_text("utf-8"))
                shas.append({o["path"]: o["sha256"] for o in rec["outputs"]})
                for img in ("studio.webp", "room.webp"):
                    data = Path(out, self.ID, img).read_bytes()
                    self.assertEqual(data[:4], b"RIFF")
                    self.assertEqual(data[8:12], b"WEBP")
            self.assertEqual(shas[0], shas[1])
            res = self.run_gen(os.path.join(tmp, "a"), "--allow-other-blender", "--no-render", env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)


if __name__ == "__main__":
    unittest.main()
