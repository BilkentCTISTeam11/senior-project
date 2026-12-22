"""CV2-16g2a tests of gen_window.py (PVC windows and balcony doors, set cv216-16g-g2a), driven through gen_opening.py.

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_window.py'

The params / name tests need no Blender. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else `blender`
on PATH) and are skipped when there is none; in CI they run in the pinned image (`renoda/blender:4.2.3`).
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
SPEC = importlib.util.spec_from_file_location("gen_opening", HERE / "gen_opening.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
import gen_window as W  # noqa: E402
import test_gen_16g as T16  # noqa: E402  (helpers only)
import test_gen_textile as TT  # noqa: E402  (web isGlassName re-derived from glassMaterial.ts)

PARAMS = HERE / "params-16g-g2a.json"
BLENDER = T16.find_blender()
# gate constants mirrored from packages/catalog-manifest/src/opening.ts
Z_MIN_ABS, Z_MAX_ABS = -0.205, 0.175
G1A_SHA = "3309b4b42167260c1aa479d5cd575f1293163c621d31f1732d487e30616de61c"
G3A_SHA = "604d558214e130ff6b7aa789dfcc8ce4d67ef1b9a65cc4107ed6469023041b21"
PRICES = {  # CV2-16g2a section 2: beyaz, antrasit, altin-mese
    ("sabit", 60, 120): (3000, 3450, 3600), ("sabit", 90, 120): (3600, 4150, 4300), ("sabit", 120, 120): (4300, 4950, 5150),
    ("vasistas", 60, 120): (4200, 4850, 5050), ("vasistas", 90, 120): (5000, 5750, 6000), ("vasistas", 90, 140): (5500, 6300, 6600),
    ("cift-kanat", 120, 120): (6500, 7450, 7800), ("cift-kanat", 150, 140): (7800, 8950, 9350), ("cift-kanat", 180, 140): (8800, 10100, 10550),
    ("balkon", 80, 220): (9000, 10350, 10800), ("balkon", 90, 220): (9800, 11250, 11750),
}


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def prim_bounds(doc, binary, material):
    """(min, max) of the vertices of the primitive(s) of a material."""
    lo, hi = [1e9] * 3, [-1e9] * 3
    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            if doc["materials"][prim["material"]]["name"] != material:
                continue
            for v in T16.read_accessor(doc, binary, prim["attributes"]["POSITION"]):
                for i in range(3):
                    lo[i], hi[i] = min(lo[i], v[i]), max(hi[i], v[i])
    return lo, hi


def signed_volume(doc, binary, prim):
    """Signed volume of a primitive's triangles (sum of a . (b x c) / 6): positive when the closed shells wind outward."""
    pos = T16.read_accessor(doc, binary, prim["attributes"]["POSITION"])
    idx = [i[0] for i in T16.read_accessor(doc, binary, prim["indices"])]
    vol = 0.0
    for k in range(0, len(idx), 3):
        a, b, c = pos[idx[k]], pos[idx[k + 1]], pos[idx[k + 2]]
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    return vol


def assert_outward_winding(test, doc, binary, label):
    for prim in doc["meshes"][0]["primitives"]:
        name = doc["materials"][prim["material"]]["name"]
        test.assertGreater(signed_volume(doc, binary, prim), 0.0, f"{label}: primitive {name} winds inward")


def assert_one_mesh_one_glass_no_suffix(test, doc, label):
    """The import contract: one node / one mesh, one primitive per material, both panes in the ONE shared Glass material, no Blender `.001` names."""
    import re  # noqa: PLC0415

    names = [m["name"] for m in doc["materials"]]
    test.assertEqual(len(names), len(set(names)), label)  # no duplicate material objects
    test.assertEqual(names.count("Glass"), 1, label)
    glass_index = names.index("Glass")
    test.assertEqual(len(doc["nodes"]), 1, label)
    test.assertEqual(len(doc["meshes"]), 1, label)
    prims = doc["meshes"][0]["primitives"]
    test.assertEqual(len(prims), len(names), label)  # one primitive per material, none unused
    test.assertEqual(sum(p["material"] == glass_index for p in prims), 1, label)
    test.assertEqual({p["material"] for p in prims}, set(range(len(names))), label)
    for n in names + [m["name"] for m in doc["meshes"]] + [n["name"] for n in doc["nodes"]]:
        test.assertIsNone(re.search(r"\.\d+$", n), f"{label}: Blender suffix in {n!r}")


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())  # gen_opening dispatches on the set
        self.assertEqual(len(p["assets"]), 33)
        self.assertEqual(sum(a["kind"] == "window" for a in p["assets"]), 27)
        self.assertEqual(sum(a["kind"] == "balcony" for a in p["assets"]), 6)
        self.assertEqual(len({(a["type"], a["colour"]) for a in p["assets"]}), 12)
        self.assertEqual({a["colour"] for a in p["assets"]}, {"beyaz", "antrasit", "altin-mese"})
        self.assertEqual(p["render"]["px"], 1024)
        self.assertEqual(p["licence"]["id"], "CC0-1.0")
        ids = [a["assetId"] for a in p["assets"]]
        self.assertIn("pencere-vasistas-beyaz-90x120", ids)
        self.assertIn("kapi-balkon-altin-mese-90x220", ids)
        for a in p["assets"]:
            self.assertEqual(a["sillHeight"], 0 if a["kind"] == "balcony" else 0.9, a["assetId"])
            self.assertEqual(a["hand"], "L")
            self.assertEqual(p["types"][a["type"]]["category"], "kapi" if a["kind"] == "balcony" else "pencere")

    def test_prices_follow_the_spec_table(self):
        p = params()
        got = {(a["type"], round(a["width"] * 100), round(a["height"] * 100), a["colour"]): a["priceTry"] for a in p["assets"]}
        for (t, w, h), row in PRICES.items():
            for colour, price in zip(("beyaz", "antrasit", "altin-mese"), row):
                self.assertEqual(got[(t, w, h, colour)], price, (t, w, h, colour))
            self.assertLessEqual(abs(row[1] - row[0] * 1.15), 50)  # +15 % rounded to 50
            self.assertLessEqual(abs(row[2] - row[0] * 1.20), 50)  # +20 % rounded to 50
        self.assertEqual(len(got), 33)

    def test_g1a_and_g3a_params_are_byte_identical(self):
        self.assertEqual(C.sha256_bytes((HERE / "params-16g-g1a.json").read_bytes()), G1A_SHA)
        self.assertEqual(C.sha256_bytes((HERE / "params-16g-g3a.json").read_bytes()), G3A_SHA)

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
        bad(lambda p: p["geometry"].update(frameDepth=0.2))
        bad(lambda p: p["geometry"].update(windowSillHeight=1.0))
        bad(lambda p: p["assets"][0].update(width=0.65))
        bad(lambda p: p["assets"][0].update(assetId="pencere-sabit-beyaz-61x120"))
        bad(lambda p: p["assets"][0].update(kind="balcony"))
        bad(lambda p: p["assets"][0].update(sillHeight=0))
        bad(lambda p: p["assets"][0].update(priceTry=3025))
        bad(lambda p: p["assets"][0].update(hand="R"))  # windows ship one hand
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["types"]["balkon"].update(category="pencere"))
        bad(lambda p: p["types"]["vasistas"].update(operation="SINGLE_LEAF"))
        bad(lambda p: p["types"]["sabit"].update(sashes=1))
        bad(lambda p: p["colours"].pop("antrasit"))
        bad(lambda p: p["colours"]["beyaz"].update(kind="gloss"))
        bad(lambda p: p["glassVolume"].update(ior=2.4))

    def test_check_params_cli(self):
        out = subprocess.run([sys.executable, str(HERE / "gen_opening.py"), "--check-params", "--params", str(PARAMS)], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        info = json.loads(out.stdout)
        self.assertEqual(len(info["assets"]), 33)
        self.assertEqual(info["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))

    def test_g1a_still_validates_and_refuses_the_g2a_set_name(self):
        gen.validate_params(json.loads((HERE / "params-16g-g1a.json").read_text("utf-8")))
        p = json.loads((HERE / "params-16g-g1a.json").read_text("utf-8"))
        p["set"] = "cv216-16g-g2a"
        with self.assertRaises(ValueError):
            gen.validate_params(p)  # routed to the window validator, which refuses the door shape

    def test_script_sha_covers_gen_window_only_for_the_g2a_set(self):
        door = C.sha256_bytes((HERE / "gen_opening.py").read_bytes() + (HERE / "gen_common.py").read_bytes())
        window = C.sha256_bytes((HERE / "gen_opening.py").read_bytes() + (HERE / "gen_common.py").read_bytes() + (HERE / "gen_window.py").read_bytes())
        self.assertEqual(gen.script_sha(), door)  # a door (g1a) run hashes exactly gen_opening.py + gen_common.py
        self.assertEqual(gen.script_sha(("gen_window.py",)), window)  # a g2a run also hashes gen_window.py
        self.assertNotEqual(door, window)

    def test_wrongly_typed_values_raise_params_error(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(W.ParamsError):
                W.validate_params(p)
            with self.assertRaises(ValueError):  # through gen_opening's dispatch too (a non-g2a `set` is the door validator's ParamsError)
                gen.validate_params(p)

        a0 = lambda p: p["assets"][0]  # noqa: E731
        bad(lambda p: a0(p).update(width="0.9"))
        bad(lambda p: a0(p).update(height=None))
        bad(lambda p: a0(p).update(assetId=5))
        bad(lambda p: a0(p).update(type=["sabit"]))  # unhashable
        bad(lambda p: a0(p).update(colour={}))  # unhashable
        bad(lambda p: a0(p).update(kind=[]))
        bad(lambda p: a0(p).update(priceTry="3000"))
        bad(lambda p: a0(p).update(priceTry=3000.5))
        bad(lambda p: a0(p).update(sillHeight="0.9"))
        bad(lambda p: a0(p).update(hand=[]))
        bad(lambda p: p.update(assets="x"))
        bad(lambda p: p.update(assets=[5]))
        bad(lambda p: p.update(assets=[None]))
        bad(lambda p: p.update(set=["cv216-16g-g2a"]))
        bad(lambda p: p.update(blender=4.2))
        bad(lambda p: p.update(licence=[]))
        bad(lambda p: p.update(render=5))
        bad(lambda p: p["render"].update(px="1024"))
        bad(lambda p: p["render"].update(seed=True))
        bad(lambda p: p["bake"].update(jpegQuality=None))
        bad(lambda p: p.update(geometry=[]))
        bad(lambda p: p["geometry"].update(frameDepth="0.07"))
        bad(lambda p: p["glassVolume"].update(attenuationColor=[0.9, "a", 1]))
        bad(lambda p: p["glassVolume"].update(attenuationColor="red"))
        bad(lambda p: p["materials"].update(gasket=None))
        bad(lambda p: p["materials"]["sill"].update(color="white"))
        bad(lambda p: p.update(colours=[]))
        bad(lambda p: p["colours"].update(beyaz=5))
        bad(lambda p: p["colours"]["beyaz"].update(color="red"))
        bad(lambda p: p["colours"]["antrasit"].update(arches="x"))
        bad(lambda p: p["colours"]["antrasit"].update(arches=[5]))
        bad(lambda p: p["colours"]["antrasit"].update(roughness=0.5))
        bad(lambda p: p["colours"]["beyaz"].update(kind=[]))
        bad(lambda p: p["colours"]["beyaz"]["hinge"].update(metallic="1"))
        bad(lambda p: p.update(types=[]))
        bad(lambda p: p["types"].update(sabit=5))
        bad(lambda p: p["types"]["sabit"].update(sizesCm=5))
        bad(lambda p: p["types"]["sabit"].update(sizesCm=[[60], [90, 120], [120, 120]]))
        bad(lambda p: p["types"]["sabit"].update(sizesCm=[5, 6, 7]))
        bad(lambda p: p["types"]["sabit"].update(kind=[]))
        bad(lambda p: p["types"]["sabit"].update(operation={}))
        bad(lambda p: p["types"]["sabit"].update(sashes="0"))
        bad(lambda p: p["types"]["sabit"].update(category=None))
        bad(lambda p: p.clear())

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


class NameAgreementTest(unittest.TestCase):
    """Only the two panes start with `Glass`; every other material name is a frame/hardware name for the web's isGlassName too."""

    def test_names_agree_with_the_web(self):
        is_glass, _ = TT.web_is_glass_name()
        seen = set()
        for kind in ("paint", "wood"):
            for t in W.TYPE_SIZES_CM:
                for name in W.material_names(kind, t):
                    seen.add(name)
                    self.assertEqual(is_glass(name), name in W.GLASS_NAMES, name)
                    self.assertEqual(name.startswith("Glass"), name in W.GLASS_NAMES, name)
        self.assertEqual(seen, set(W.BASE_MATERIALS) | set(W.GLASS_NAMES) | set(W.WOOD_TWINS))
        # the names the gate refuses (`glass`, `WindowGlass`) are exactly the ones where the web and the case-sensitive prefix rule differ
        for bad in ("glass", "WindowGlass", "Pane"):
            self.assertNotEqual(is_glass(bad), bad.startswith("Glass"), bad)

    def test_material_names_by_type(self):
        self.assertEqual(W.material_names("paint", "sabit"), sorted(["Frame", "Bead", "Spacer", "Gasket", "Hinge", "Glass", "Sill"]))
        self.assertIn("Panel", W.material_names("paint", "balkon"))
        self.assertNotIn("Sill", W.material_names("paint", "balkon"))
        self.assertEqual(W.material_names("wood", "vasistas"), sorted(["Frame", "FrameH", "Sash", "SashH", "Bead", "Spacer", "Gasket", "Handle", "Hinge", "Glass", "Sill"]))


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    OAK = "pencere-vasistas-altin-mese-90x120"  # textured: the determinism subject
    PAINT_DOUBLE = "pencere-cift-kanat-beyaz-120x120"
    FIXED = "pencere-sabit-antrasit-60x120"
    BALCONY = "kapi-balkon-altin-mese-80x220"
    IDS = (OAK, PAINT_DOUBLE, FIXED, BALCONY)

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g2a-")
        env = dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off")  # determinism is pinned on the CPU
        cls.dirs = []
        for run in ("a", "b"):
            out = os.path.join(cls.tmp, run)
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out,
                   "--only", ",".join(cls.IDS), "--allow-other-blender", "--no-render"]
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

    def asset(self, aid):
        return next(a for a in params()["assets"] if a["assetId"] == aid)

    def test_double_run_is_byte_identical_including_textures(self):
        for aid in self.IDS:
            self.assertEqual(C.sha256_bytes(self.glb(aid, 0)), C.sha256_bytes(self.glb(aid, 1)), aid)
        doc, _ = C.parse_glb(self.glb(self.OAK))
        self.assertEqual(len(doc["images"]), 12)  # Frame, FrameH, Sash, SashH x three maps: the double run compared real textures
        self.assertEqual(sorted(m["name"] for m in doc["materials"] if "normalTexture" in m), ["Frame", "FrameH", "Sash", "SashH"])

    def test_receipts(self):
        for aid in self.IDS:
            rec = self.receipt(aid)
            self.assertIs(rec["dryRun"], True)
            self.assertEqual(rec["imageDigest"], "local-dry-run")
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha(("gen_window.py",)))
            for o in rec["outputs"]:
                data = (Path(self.dirs[0]) / aid / o["path"]).read_bytes()
                self.assertEqual((o["sha256"], o["bytes"]), (C.sha256_bytes(data), len(data)))
            self.assertEqual(rec["operation"], params()["types"][rec["type"]]["operation"])
            self.assertEqual(rec["measured"]["glassMeshes"], ["Glass"])

    def test_bounds_origin_z_layout_and_nominal(self):
        for aid in self.IDS:
            a = self.asset(aid)
            rec = self.receipt(aid)
            st = C.glb_stats(self.glb(aid))
            lo, hi = st["min"], st["max"]
            W_, H_ = a["width"], a["height"]
            self.assertAlmostEqual(lo[0], -W_ / 2, places=4, msg=aid)  # origin bottom-centre, x symmetric
            self.assertAlmostEqual(hi[0], W_ / 2, places=4, msg=aid)  # NO sideways overhang: outer width = frame width = nominal
            self.assertAlmostEqual(lo[1], 0.0, places=5, msg=aid)  # min y = 0
            self.assertAlmostEqual(hi[1], H_ + 0.02, places=4, msg=aid)  # outer height = frame height + 0.02
            self.assertEqual(rec["measured"]["nominal"], {"width": W_, "height": H_})
            outer = rec["measured"]["outer"]
            self.assertAlmostEqual(outer["width"] - rec["measured"]["nominal"]["width"], 0.0, places=4)
            self.assertAlmostEqual(outer["height"] - rec["measured"]["nominal"]["height"], 0.02, places=4)
            # z: the denizlik projects only in z; the gate allows [-0.205, +0.175] about the wall centre
            self.assertGreater(lo[2], Z_MIN_ABS, aid)
            self.assertLess(hi[2], Z_MAX_ABS, aid)
            self.assertLess(hi[2] - lo[2], 0.375, aid)
            self.assertTrue(-0.10 <= lo[2] and hi[2] <= 0.10, aid)  # the import side's expectation: z within +-0.10
            if a["kind"] == "window":
                self.assertAlmostEqual(lo[2], -0.08, places=4, msg=aid)  # outer drip
                self.assertGreaterEqual(hi[2], 0.08 - 1e-4, aid)  # inner denizlik reaches +0.08
            else:
                self.assertAlmostEqual(lo[2], -0.035, places=4, msg=aid)  # threshold: frame depth only
            doc, binary = C.parse_glb(self.glb(aid))
            if a["kind"] == "window":
                slo, shi = prim_bounds(doc, binary, "Sill")
                self.assertAlmostEqual(slo[1], 0.0, places=5)
                self.assertAlmostEqual(shi[1], 0.02, places=5)
                self.assertAlmostEqual(shi[2], 0.08, places=5)
                self.assertAlmostEqual(slo[0], -W_ / 2, places=4)
                self.assertAlmostEqual(shi[0], W_ / 2, places=4)
            present = [m for m in ("Frame", "FrameH") if m in C.glb_stats(self.glb(aid))["primitiveMaterials"]]
            parts = [prim_bounds(doc, binary, m) for m in present]  # foil colours split vertical / horizontal members
            frame_lo = [min(p[0][i] for p in parts) for i in range(3)]
            frame_hi = [max(p[1][i] for p in parts) for i in range(3)]
            self.assertAlmostEqual(frame_lo[2], -0.035, places=4)
            self.assertAlmostEqual(frame_hi[2], 0.035, places=4)
            self.assertAlmostEqual(frame_lo[1], 0.02, places=4)  # the frame starts on the denizlik / threshold
            self.assertAlmostEqual(frame_hi[1] - frame_lo[1], H_, places=4)
            self.assertAlmostEqual(frame_hi[0] - frame_lo[0], W_, places=4)

    def test_glazing_two_panes_one_glass_material_and_a_spacer(self):
        for aid in self.IDS:
            st = C.glb_stats(self.glb(aid))
            mats = st["primitiveMaterials"]
            self.assertEqual([m for m in mats if m.startswith("Glass")], ["Glass"], aid)
            self.assertIn("Spacer", mats, aid)
            doc, binary = C.parse_glb(self.glb(aid))
            # two 4 mm panes of the ONE Glass material: four distinct z planes, a 16 mm cavity between the panes, which the spacer fills
            zs = sorted({round(v[2], 4) for mesh in doc["meshes"] for prim in mesh["primitives"] if doc["materials"][prim["material"]]["name"] == "Glass"
                         for v in T16.read_accessor(doc, binary, prim["attributes"]["POSITION"])})
            self.assertEqual(len(zs), 4, (aid, zs))
            self.assertAlmostEqual(zs[1] - zs[0], 0.004, places=4, msg=aid)
            self.assertAlmostEqual(zs[2] - zs[1], 0.016, places=4, msg=aid)
            self.assertAlmostEqual(zs[3] - zs[2], 0.004, places=4, msg=aid)
            sp = prim_bounds(doc, binary, "Spacer")
            self.assertAlmostEqual(sp[0][2], zs[1], places=4, msg=aid)
            self.assertAlmostEqual(sp[1][2], zs[2], places=4, msg=aid)
            self.assertIn("KHR_materials_transmission", st["extensionsUsed"], aid)
            self.assertIn("KHR_materials_volume", st["extensionsUsed"], aid)
            mat = next(m for m in doc["materials"] if m["name"] == "Glass")
            self.assertEqual(mat["extensions"]["KHR_materials_transmission"]["transmissionFactor"], 1.0)
            self.assertAlmostEqual(mat["pbrMetallicRoughness"]["roughnessFactor"], 0.02, places=3)
            self.assertAlmostEqual(mat["extensions"].get("KHR_materials_ior", {"ior": 1.5})["ior"], 1.5, places=3)  # 1.5 is the glTF default
            self.assertGreater(mat["extensions"]["KHR_materials_volume"]["thicknessFactor"], 0)

    def test_one_shared_glass_material_one_mesh_and_no_blender_suffixes(self):
        for aid in self.IDS:
            assert_one_mesh_one_glass_no_suffix(self, C.parse_glb(self.glb(aid))[0], aid)

    def test_materials_per_type_and_name_agreement(self):
        is_glass, _ = TT.web_is_glass_name()
        for aid in self.IDS:
            a = self.asset(aid)
            kind = params()["colours"][a["colour"]]["kind"]
            names = C.glb_stats(self.glb(aid))["primitiveMaterials"]
            self.assertEqual(names, W.material_names(kind, a["type"]), aid)
            for n in names:
                self.assertEqual(is_glass(n), n.startswith("Glass"), n)
        self.assertEqual(self.asset(self.PAINT_DOUBLE)["colour"], "beyaz")

    def test_schema_budgets_and_uvs(self):
        for aid in self.IDS:
            blob = self.glb(aid)
            st = C.glb_stats(blob)
            doc, binary = C.parse_glb(blob)
            kind = self.asset(aid)["kind"]
            self.assertLessEqual(st["triangles"], W.MAX_TRIANGLES[kind], aid)
            self.assertLessEqual(len(blob), W.MAX_BYTES, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            T16.assert_schema_clean(self, doc)
            for im in doc.get("images", []):
                view = doc["bufferViews"][im["bufferView"]]
                self.assertLessEqual(max(T16.image_size(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]])), 2048, aid)
            # textured materials carry TEXCOORD_0 in range; factor materials none
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    mat = doc["materials"][prim["material"]]
                    has_uv = "TEXCOORD_0" in prim["attributes"]
                    textured = "baseColorTexture" in mat["pbrMetallicRoughness"]
                    if textured:  # one joined mesh: the factor primitives carry (zero) UVs too, the textured ones must carry real ones
                        self.assertTrue(has_uv, (aid, mat["name"]))
                    if textured:
                        for u, v in T16.read_accessor(doc, binary, prim["attributes"]["TEXCOORD_0"]):
                            self.assertTrue(-0.001 <= u <= 1.001 and -0.001 <= v <= 1.001, (aid, mat["name"]))

    def test_beyaz_has_no_textures_and_foil_colours_do(self):
        self.assertEqual(C.glb_stats(self.glb(self.PAINT_DOUBLE))["images"], 0)
        self.assertGreater(C.glb_stats(self.glb(self.FIXED))["images"], 0)
        self.assertEqual(C.glb_stats(self.glb(self.BALCONY))["images"], 15)  # Frame, FrameH, Sash, SashH, Panel x three maps

    def test_balcony_panel_zone_and_threshold(self):
        g = params()["geometry"]
        st, reb = g["sillThickness"], g["glassRebate"]
        mid_top = st + g["balconyPanelTop"]  # top of the mid rail
        mid_bottom = mid_top - 0.075
        sash_bottom = st + g["balconyFrameBottom"] + g["gasketGap"] + g["balconyBottomRail"]  # inner edge of the sash bottom rail
        doc, binary = C.parse_glb(self.glb(self.BALCONY))
        plo, phi = prim_bounds(doc, binary, "Panel")
        self.assertAlmostEqual(phi[1], mid_bottom + reb, delta=0.003)  # the panel reaches the 12 mm rebate into the mid rail
        self.assertAlmostEqual(plo[1], sash_bottom - reb, delta=0.003)
        glo, ghi = prim_bounds(doc, binary, "Glass")
        self.assertAlmostEqual(glo[1], mid_top - reb, delta=0.003)  # glass starts above the mid rail, also with the rebate
        self.assertGreater(glo[1], phi[1] + 0.03)  # opaque zone and glass zone do not overlap
        self.assertNotIn("Sill", C.glb_stats(self.glb(self.BALCONY))["primitiveMaterials"])  # no inner denizlik on a door
        hlo, hhi = prim_bounds(doc, binary, "Hinge")
        self.assertAlmostEqual(hlo[1], 0.0, places=5)  # the 2 cm threshold (Hinge material) is the lowest thing

    def test_handle_right_hinges_left_seen_from_the_room(self):
        doc, binary = C.parse_glb(self.glb(self.OAK))
        hlo, hhi = prim_bounds(doc, binary, "Handle")
        self.assertGreater((hlo[0] + hhi[0]) / 2, 0.2)  # handle right (x > 0) on a 90 cm sash
        verts = [v for mesh in doc["meshes"] for prim in mesh["primitives"] if doc["materials"][prim["material"]]["name"] == "Hinge"
                 for v in T16.read_accessor(doc, binary, prim["attributes"]["POSITION"]) if v[1] > 0.1]
        self.assertTrue(verts)
        self.assertLess(sum(v[0] for v in verts) / len(verts), -0.3)  # hinge covers on the left (above the denizlik)
        # the double window: handle at the centre (right sash), hinges on both outer edges
        doc2, binary2 = C.parse_glb(self.glb(self.PAINT_DOUBLE))
        hlo2, hhi2 = prim_bounds(doc2, binary2, "Handle")
        self.assertTrue(0.0 < (hlo2[0] + hhi2[0]) / 2 < 0.12)

    def test_winding_agrees_with_normals_and_every_primitive_has_positive_volume(self):
        import math  # noqa: PLC0415

        for aid in self.IDS:
            doc, binary = C.parse_glb(self.glb(aid))
            assert_outward_winding(self, doc, binary, aid)
            bad = total = 0
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    pos = T16.read_accessor(doc, binary, prim["attributes"]["POSITION"])
                    nor = T16.read_accessor(doc, binary, prim["attributes"]["NORMAL"])
                    idx = [i[0] for i in T16.read_accessor(doc, binary, prim["indices"])]
                    for k in range(0, len(idx), 3):
                        a, b, c = (pos[i] for i in idx[k : k + 3])
                        e1 = [b[j] - a[j] for j in range(3)]
                        e2 = [c[j] - a[j] for j in range(3)]
                        n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
                        ln = math.sqrt(sum(x * x for x in n))
                        if ln < 1e-12:
                            continue
                        vn = [sum(nor[i][j] for i in idx[k : k + 3]) for j in range(3)]
                        total += 1
                        if sum(n[j] * vn[j] for j in range(3)) < 0:
                            bad += 1
            self.assertLess(bad / total, 0.001, aid)


@unittest.skipUnless(BLENDER, "no local Blender")
class BalconyHandTest(unittest.TestCase):
    def run_pair(self, base_id):
        p = params()
        a = next(x for x in p["assets"] if x["assetId"] == base_id)
        r = dict(a, assetId=a["assetId"] + "-r", hand="R")
        p["assets"] = [a, r]
        tmp = tempfile.mkdtemp(prefix="gen16g2a-r-")
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        path = os.path.join(tmp, "p.json")
        Path(path).write_text(json.dumps(p, indent=2), "utf-8")
        out = os.path.join(tmp, "o")
        res = subprocess.run([BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", path, "--out", out, "--allow-other-blender",
                              "--no-render"], capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off"))  # determinism is pinned on the CPU
        self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
        docs, recs = {}, {}
        for x in (a, r):
            aid = x["assetId"]
            docs[x["hand"]] = C.parse_glb((Path(out) / aid / f"{aid}.glb").read_bytes())
            recs[x["hand"]] = json.loads((Path(out) / aid / "receipt.json").read_text("utf-8"))
        return docs, recs

    def test_r_hand_is_a_mirror_of_l(self):
        docs, _ = self.run_pair("kapi-balkon-beyaz-90x220")
        hl = prim_bounds(*docs["L"], "Handle")
        hr = prim_bounds(*docs["R"], "Handle")
        self.assertAlmostEqual(hl[0][0], -hr[1][0], places=4)
        self.assertGreater(hl[0][0], 0)
        self.assertLess(hr[1][0], 0)
        for hand in ("L", "R"):  # the mirror flips the winding with the geometry: every primitive keeps a positive signed volume
            assert_outward_winding(self, *docs[hand], f"balcony {hand}")
            assert_one_mesh_one_glass_no_suffix(self, docs[hand][0], f"balcony {hand}")

    def test_r_variant_reuses_the_l_twin_seed(self):
        docs, recs = self.run_pair("kapi-balkon-altin-mese-90x220")
        self.assertEqual(recs["R"]["seed"], recs["L"]["seed"])
        self.assertEqual(recs["R"]["seed"], C.seed_of("kapi-balkon-altin-mese-90x220"))
        assert_outward_winding(self, *docs["R"], "balcony meşe R")


@unittest.skipUnless(BLENDER, "no local Blender")
class WholeSetTest(unittest.TestCase):
    """All 33 assets generated once without renders: budgets, gate-shaped bounds, glass naming, schema."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g2a-all-")
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", cls.tmp, "--allow-other-blender",
               "--no-render"]
        res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off"))  # determinism is pinned on the CPU
        if res.returncode != 0:
            raise RuntimeError(res.stdout[-2000:] + res.stderr[-2000:])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_every_asset(self):
        p = params()
        self.assertEqual(sorted(os.listdir(self.tmp)), sorted(a["assetId"] for a in p["assets"]))  # no .tmp- leftovers
        is_glass, _ = TT.web_is_glass_name()
        rows = []
        for a in p["assets"]:
            aid = a["assetId"]
            blob = (Path(self.tmp) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(blob)
            doc, binary = C.parse_glb(blob)
            self.assertLessEqual(st["triangles"], W.MAX_TRIANGLES[a["kind"]], aid)
            self.assertLessEqual(len(blob), W.MAX_BYTES, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            T16.assert_schema_clean(self, doc)
            lo, hi = st["min"], st["max"]
            self.assertAlmostEqual((lo[0] + hi[0]) / 2, 0.0, places=4, msg=aid)
            self.assertAlmostEqual(hi[0] - lo[0], a["width"], places=4, msg=aid)
            self.assertAlmostEqual(lo[1], 0.0, places=5, msg=aid)
            self.assertAlmostEqual(hi[1], a["height"] + 0.02, places=4, msg=aid)
            self.assertTrue(Z_MIN_ABS < lo[2] and hi[2] < Z_MAX_ABS and hi[2] - lo[2] < 0.375, aid)
            self.assertEqual([m for m in st["materials"] if m.startswith("Glass")], ["Glass"], aid)
            self.assertIn("Spacer", st["materials"], aid)
            self.assertTrue(all(is_glass(n) == n.startswith("Glass") for n in st["materials"]), aid)
            assert_one_mesh_one_glass_no_suffix(self, doc, aid)
            rec = json.loads((Path(self.tmp) / aid / "receipt.json").read_text("utf-8"))
            self.assertIs(rec["dryRun"], True)
            # the import receipt contract, checked against the GLB the receipt describes
            me = rec["measured"]
            self.assertEqual(rec["assetId"], aid)
            for i, key in enumerate(("width", "height", "depth")):
                self.assertAlmostEqual(me["outer"][key], st["max"][i] - st["min"][i], delta=0.003, msg=f"{aid} outer.{key}")
            self.assertEqual(me["triangles"], st["triangles"], aid)
            self.assertEqual(me["min"], st["min"], aid)
            self.assertEqual(me["max"], st["max"], aid)
            self.assertAlmostEqual(me["outer"]["width"], me["nominal"]["width"], delta=0.003, msg=aid)
            self.assertAlmostEqual(me["outer"]["height"], me["nominal"]["height"] + 0.02, delta=0.003, msg=aid)
            self.assertAlmostEqual(me["min"][1], 0.0, delta=1e-5, msg=aid)
            self.assertTrue(-0.10 <= me["min"][2] and me["max"][2] <= 0.10, aid)
            assert_outward_winding(self, doc, binary, aid)
            rows.append((aid, st["triangles"], len(blob)))
        print("\n" + "\n".join(f"{aid:48s} {t:6d} tris {b / 1024:8.0f} KB" for aid, t, b in rows))


@unittest.skipUnless(BLENDER, "no local Blender")
class GuardTest(unittest.TestCase):
    ID = "pencere-vasistas-beyaz-90x120"

    def run_gen(self, out, *extra, env=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_opening.py"), "--", "--params", str(PARAMS), "--out", out, "--only", self.ID, *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, **{"BLENDER_GPU": "off", **(env or {})}))  # determinism is pinned on the CPU

    def test_strict_path_refuses_unpinned_blender(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--no-render", "--image-digest", "sha256:" + "0" * 64, env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("is not the pinned 4.2.3", res.stdout + res.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_renders_three_views_reproducibly_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp:
            shas = []
            for run in ("a", "b"):
                out = os.path.join(tmp, run)
                res = self.run_gen(out, "--allow-other-blender", "--samples", "2", env={"PYTHONHASHSEED": "0"})
                self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
                self.assertEqual(os.listdir(out), [self.ID])
                rec = json.loads(Path(out, self.ID, "receipt.json").read_text("utf-8"))
                self.assertEqual([o["path"] for o in rec["outputs"]], [f"{self.ID}.glb", "studio.webp", "studio-3q.webp", "room.webp"])
                shas.append({o["path"]: o["sha256"] for o in rec["outputs"]})
            self.assertEqual(shas[0], shas[1])  # GLB and the three renders
            res = self.run_gen(os.path.join(tmp, "a"), "--allow-other-blender", "--no-render", env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)  # a finished asset is never overwritten


if __name__ == "__main__":
    unittest.main()
