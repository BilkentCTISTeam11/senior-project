"""CV2-24 step 4i tests: the fitted sheet (`carsaf`; `gen_bedding.py --fitted-sheet`, `fitted_sheet.py`, `params-24i.json`; spec CV2-24 rev 15 4.2b.5, D12, D17, D20).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_fitted_sheet.py'

The geometry, the gates against the four B1 frame-box styles, the params validation, the ids and the placeholder prices are pure Python. The generation tests run a local
Blender (env BLENDER, else /opt/homebrew/bin/blender, else `blender` on PATH) and are skipped when there is none; GLB bytes are deterministic only on the 4.2.3 image
(spec 4.2b.2 F12a), so they assert geometry, receipt content and byte equality of repeated runs on THIS machine, never equality with the server's GLB hashes.
The numbers below are written out as literals, so the tests do not check the generator against itself: the outer footprint (mattress + 0.014), the 1 228 triangles,
the extent -0.233 .. +0.007 (bounds height 0.240, `down` 0.233 = height - 0.007; the hem 2 mm above the bottom of the 0.235 mattress) are from spec 4.2b.5 / 4.2b.7; the per-style
sink and intrusion numbers are measured and pinned so a geometry change is noticed.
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


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


gen = _load("gen_bedding_sheet_t", HERE / "gen_bedding.py")
FS = gen.FS
G = gen.G
CD = _load("gen_cloth_drape_sheet_t", HERE / "cloth_drape" / "gen_cloth_drape.py")
PARAMS = HERE / "params-24b2.json"
SHEET_PARAMS = HERE / "params-24i.json"
PRICE_FILE = HERE.parents[2] / "packages" / "catalog-manifest" / "data" / "seed-import-defaults-carsaf-b2.json"
WIDTHS = ["90", "100", "120", "140", "160", "180"]
# member -> (outer w, outer l, mesh sha256 prefix): outer = mattress + 0.014 (spec 4.2b.7 carsaf row); height 0.240, down 0.233, 1 228 triangles on every width
SPEC = {"90": (0.914, 1.914, "9df75a4f78d617a1"), "100": (1.014, 2.014, "9af7b7b695304674"), "120": (1.214, 2.014, "de6e4183903e322c"), "140": (1.414, 1.914, "c2948212685cf99c"),
        "160": (1.614, 2.014, "07f1a5d164c0f930"), "180": (1.814, 2.014, "d0bf8d2ba1353f58")}
# the pinned bytes of the inputs the fitted sheet reads (sha256 of the committed files). Step 4j regenerated drape-v1.json (version 4), the fit matrix and the explicit-size table and re-pinned
# them here in the same change; step 4m-b regenerated the same three (the frozen bedspreads) and 4m-c (the re-baked 140) again, re-pinned each time; params-24b2.json is unchanged
UNTOUCHED = {"drape-v1.json": "1566854341b5a905e47a56e7cf3ed0c2939ffa6cf3d746674ea70db34c1153f4",
             "fit-matrix-24b2.json": "89421081addee0b920f69d65ca5d67ae754173bd4eba783ec93a260e2d942f73",
             "explicit-size-matrix-24b2.json": "8abaa0a0fdb1c591b487b3def49ed2a9cbbab6aa0e2c0d69920f0498c5f55e8f",
             "params-24b2.json": "e670ea6e77f1d2e79a5843476c0cb1d38b19420eda18675ee1516bdfe985cbd9"}


def find_blender():
    for cand in (os.environ.get("BLENDER"), "/opt/homebrew/bin/blender", shutil.which("blender")):
        if cand and os.path.exists(cand):
            return cand
    return None


BLENDER = find_blender()
_CACHE = {}


def inputs():
    if not _CACHE:
        _CACHE["inputs"] = gen.read_sheet_inputs(str(PARAMS), str(SHEET_PARAMS))
        _CACHE["bed"] = json.loads((HERE / _CACHE["inputs"]["base"]["params"]["bed"]["paramsFile"]).read_text("utf-8"))
    return _CACHE["inputs"], _CACHE["bed"]


def model(member):
    ins, bed = inputs()
    return gen.sheet_model(ins, bed, member)


class ParamsTest(unittest.TestCase):
    def test_the_params_are_valid_and_the_ids_follow_the_convention(self):
        ins, _ = inputs()
        sp = ins["sheet"]
        base = ins["base"]["params"]
        self.assertEqual(len(sp["assets"]), 48)
        self.assertEqual(sp["colourways"], base["leaves"]["yorgan-nevresim"]["colourways"])  # D20: all 8 duvet colourways
        self.assertEqual(len(sp["colourways"]), 8)
        ids = [a["assetId"] for a in sp["assets"]]
        self.assertEqual(len(set(ids)), 48)
        self.assertIn("carsaf-ranforce-gri-160", ids)
        self.assertIn("carsaf-cizgili-lacivert-beyaz-90", ids)
        self.assertTrue(all(i == f"carsaf-{a['colourway']}-{a['member']}" and FS.ID_RE.match(i) and len(i) <= 60 for i, a in zip(ids, sp["assets"])))
        self.assertEqual(sp["leaf"], "carsaf")
        self.assertEqual(sp["titleTr"], "Çarşaf")
        self.assertEqual(sp["builtForMattressM"], 0.235)

    def test_malformed_params_are_rejected(self):
        ins, _ = inputs()
        base = ins["base"]["params"]

        def bad(mutate, text):
            p = copy.deepcopy(ins["sheet"])
            mutate(p)
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "params-24i.json"
                path.write_text(json.dumps(p), "utf-8")
                with self.assertRaises(FS.SheetError) as cm:
                    FS.read_sheet_params(str(path), base)
            self.assertIn(text, str(cm.exception))

        bad(lambda p: p.update(builtForMattressM=0.23), "builtForMattressM")
        bad(lambda p: p.update(leaf="carsaf2"), "pinned")
        bad(lambda p: p.pop("material"), "keys must be exactly")
        bad(lambda p: p["colourways"].pop(), "colourways")
        bad(lambda p: p["assets"].pop(), "assets")
        bad(lambda p: p["assets"][0].update(assetId="carsaf-x-90"), "assets")
        bad(lambda p: p.update(maxTriangles=5000), "maxTriangles")
        bad(lambda p: p.update(baseColorPx=2048), "baseColorPx")
        bad(lambda p: p["members"].reverse(), "members")

    def test_a_malformed_json_file_is_a_sheet_error(self):
        ins, _ = inputs()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "params-24i.json"
            path.write_text("[1, 2", "utf-8")
            with self.assertRaises(FS.SheetError):
                FS.read_sheet_params(str(path), ins["base"]["params"])

    def test_the_pinned_input_files_are_current(self):
        for name, sha in UNTOUCHED.items():
            self.assertEqual(FS.file_sha256(HERE / name), sha, name)
        self.assertEqual(len(inputs()[0]["base"]["params"]["assets"]), 98)  # carsaf is NOT in params-24b2.json
        self.assertNotIn("carsaf", gen.LEAVES)
        self.assertNotIn("carsaf", gen.DRAPE_LEAVES)


class GeometryTest(unittest.TestCase):
    def test_the_spec_numbers_on_every_width(self):
        for m in WIDTHS:
            mod = model(m)
            w, l, sha = SPEC[m]
            info = mod["info"]
            self.assertEqual((info["outer"]["w"], info["outer"]["l"], info["outer"]["h"]), (w, l, 0.24), m)
            self.assertEqual(info["down"], 0.233, m)  # bounds height - 0.007
            self.assertAlmostEqual(info["outer"]["h"] - info["down"], 0.007, places=6)
            self.assertEqual(info["drape"], {"side": 0.0, "foot": 0.0, "down": 0.233})
            self.assertEqual(info["support"], {"w": w, "l": l})
            self.assertTrue(0 < info["down"] < info["outer"]["h"])  # the CHECK `down < bounds_height`
            self.assertEqual(FS.triangle_count(mod["mesh"]["faces"]), 1228, m)
            self.assertEqual(len(mod["mesh"]["verts"]), len(mod["mesh"]["uvs"]))
            self.assertEqual(gen.sheet_mesh_sha(mod["mesh"])[:16], sha, m)
            ref = mod["styleInputs"][0]["derive"]
            self.assertAlmostEqual(w - ref["w"], 0.014, places=6)  # support margin w / l 0.014 (spec 4.2b.7)
            self.assertAlmostEqual(l - (ref["z1"] - ref["z0"]), 0.014, places=6)

    def test_bounds_are_origin_bottom_centre(self):
        mod = model("160")
        v = mod["mesh"]["verts"]
        self.assertEqual(min(p[1] for p in v), 0.0)
        self.assertAlmostEqual(min(p[0] for p in v), -max(p[0] for p in v), places=6)
        self.assertAlmostEqual(min(p[2] for p in v), -max(p[2] for p in v), places=6)

    def test_the_mesh_is_closed_and_outward(self):
        mod = model("100")
        v, faces = mod["mesh"]["verts"], mod["mesh"]["faces"]
        edges = {}
        for f in faces:
            for a, b in zip(f, f[1:] + f[:1]):
                edges[(a, b)] = edges.get((a, b), 0) + 1
        self.assertTrue(all(c == 1 for c in edges.values()))  # no edge used twice in the same direction
        self.assertTrue(all((b, a) in edges for (a, b) in edges), "every edge has a partner (closed shell)")
        vol = 0.0  # signed volume of the closed shell: positive = outward winding
        for f in faces:
            for k in range(1, len(f) - 1):
                a, b, c = v[f[0]], v[f[k]], v[f[k + 1]]
                vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
        self.assertGreater(vol, 0.0)
        self.assertLess(vol, 0.03 * 1.014 * 2.014 * 0.24)  # a 3 mm shell, not a solid block

    def test_parity_with_the_cloth_script_fitted_sheet(self):
        """`fitted_sheet.sheet_sim(h)` is the cloth prototype's `fitted_sheet(h + 0.004)` (rev 15.1 moved the hem 4 mm down: -0.233): same vertices, faces and planar UVs."""
        _, bed = inputs()
        for m, mh in (("90", 0.235), ("160", 0.235), ("160", 0.225), ("180", 0.23)):
            d = G.derive(bed, "baza-kapitone", inputs()[0]["base"]["params"]["widths"][WIDTHS.index(m)]["bedSize"])
            env = {"w": d["w"], "z0": d["z0"], "z1": d["z1"]}
            tune = {"sheetOffsetM": 0.004, "sheetThickM": 0.003, "tileM": 0.5}
            a = CD.fitted_sheet(env, mh + 0.004, tune)
            b = FS.sheet_sim(d["w"], d["z0"], d["z1"], mh, 0.5)
            self.assertEqual(a["verts"], b["verts"])
            self.assertEqual([tuple(f) for f in a["faces"]], [tuple(f) for f in b["faces"]])
            self.assertEqual(a["uvs"], b["uvs"])

    def test_repeated_generation_is_identical(self):
        for m in ("90", "180"):
            a, b = model(m), gen.sheet_model(*inputs(), m)
            self.assertEqual(json.dumps(a["mesh"], sort_keys=True), json.dumps(b["mesh"], sort_keys=True))
            self.assertEqual(json.dumps(a["facts"], sort_keys=True), json.dumps(b["facts"], sort_keys=True))
            self.assertEqual(gen.sheet_envelope_sha(a, inputs()[0]["sheet"]), gen.sheet_envelope_sha(b, inputs()[0]["sheet"]))

    def test_uv_density_is_metric_on_the_sides(self):
        """The unwrapped UVs keep 1 UV unit = tile metres on every side-ring edge (the planar x / z projection stretched the long sides to solid colour)."""
        import math

        for m in ("90", "180"):
            mod = model(m)
            for tile in (0.5, 0.25):
                u = FS.uv_mesh(mod["mesh"], tile)
                n, per = len(mod["mesh"]["verts"]), FS.N_RING * FS.N_Y
                self.assertEqual(u["verts"][:n], mod["mesh"]["verts"])
                self.assertEqual(len(u["verts"]), len(u["uvs"]))
                self.assertEqual(FS.triangle_count(u["faces"]), 1228)
                ratios = []
                for f in u["faces"]:
                    if len(f) != 4 or len({min(i, n - 1) // per for i in f}) > 1:
                        continue  # caps and the rim between the layers
                    for a, b in zip(f, f[1:] + f[:1]):
                        ratios.append(math.dist(u["uvs"][a], u["uvs"][b]) * tile / math.dist(u["verts"][a], u["verts"][b]))
                self.assertGreater(len(ratios), 2000)
                self.assertGreater(min(ratios), 0.95)
                self.assertLess(max(ratios), 1.1)

    def test_uv_long_side_covers_its_length(self):
        mod = model("160")
        u = FS.uv_mesh(mod["mesh"], 0.5)
        us = [p[0] for p in u["uvs"]]
        self.assertGreater((max(us) - min(us)) * 0.5, 2 * (1.614 + 2.014) - 0.2)  # u runs once around the perimeter

    def test_the_sheet_uses_the_duvet_smooth_look(self):
        man = json.loads((HERE / "cloth_drape" / "frozen" / "cloth-drape-v1" / "manifest.json").read_text("utf-8"))
        tune = man["files"]["yorgan-nevresim-160"]["tune"]
        self.assertEqual((tune["smoothLook"], tune["reliefScale"]), (FS.SMOOTH_LOOK["smoothLook"], FS.SMOOTH_LOOK["reliefScale"]))
        look = inputs()[0]["base"]["params"]["looks"]["ranforce"]
        smooth = gen.FD.look_of(look, FS.SMOOTH_LOOK)
        self.assertEqual(smooth["kind"], "satin")
        self.assertAlmostEqual(smooth["reliefM"], look["reliefM"] * 0.3, places=6)
        self.assertEqual(gen.sheet_look(look), smooth)
        p = inputs()[0]["base"]["params"]
        stripe = p["looks"][p["colourways"]["cizgili-lacivert-beyaz"]["look"]]
        self.assertEqual(stripe["kind"], "stripe")
        self.assertEqual(gen.sheet_look(stripe)["kind"], "stripe")  # the stripes survive on the sheet
        self.assertAlmostEqual(gen.sheet_look(stripe)["reliefM"], stripe["reliefM"] * 0.3, places=6)


class GateTest(unittest.TestCase):
    def test_the_gates_pass_on_all_four_styles_of_every_width(self):
        for m in WIDTHS:
            mod = model(m)
            self.assertEqual(FS.failed(mod["gates"]), {}, m)
            styles = [s["style"] for s in mod["facts"]["perStyle"]]
            self.assertEqual(styles, ["baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve"])
            for s in mod["facts"]["perStyle"]:
                self.assertEqual(s["maxPenetrationIntoMattressM"], 0.0, (m, s["style"]))  # sheet vs mattress: 0
                self.assertLessEqual(abs(s["seatMinusTopY"]), 0.001)  # the engine seat plane equals the mattress top (B1 seat error <= 0.2 mm)

    def test_sink_below_the_mattress_bottom_follows_the_mattress_height(self):
        """Built to 0.235 (hem at -0.233, 2 mm above that mattress's bottom): 0 on baza-kapitone, 3.05 mm on the 0.230 mattresses (wood / metal bed bases differ), 7.85 mm on the 0.225."""
        for m in WIDTHS:
            sinks = {s["style"]: s["sinkBelowMattressM"] for s in model(m)["facts"]["perStyle"]}
            self.assertEqual(sinks["baza-kapitone"], 0.0)
            self.assertAlmostEqual(sinks["ahsap-karyola"], 0.00305, places=5)
            self.assertAlmostEqual(sinks["metal-karyola"], 0.00145, places=5)
            self.assertAlmostEqual(sinks["dosemeli-cerceve"], 0.00785, places=5)
            self.assertEqual(model(m)["facts"]["sinkBelowMattressM"], sinks["dosemeli-cerceve"])

    def test_the_documented_tolerance_replaces_the_literal_rule(self):
        """Spec 4.2b.5 (rev 15.1): the sheet may intrude above the mattress-bottom plane by at most its own skin (0.007) into a frame box the mattress already touches: 6 mm into
        every headboard (3 styles), 3 mm into the metal bed's foot posts. The literal point count is reported in the receipt."""
        mod = model("160")
        by = {s["style"]: s for s in mod["facts"]["perStyle"]}
        self.assertGreater(by["baza-kapitone"]["literalPointsAboveMattressBottomInsideBoxes"], 0)
        self.assertEqual(by["baza-kapitone"]["intrusionAboveMattressBottomM"], {"headboard": 0.006})
        self.assertEqual(by["ahsap-karyola"]["intrusionAboveMattressBottomM"], {"boards": 0.006})
        self.assertEqual(by["dosemeli-cerceve"]["intrusionAboveMattressBottomM"], {"headboard": 0.006})
        self.assertEqual(by["metal-karyola"]["intrusionAboveMattressBottomM"], {"foot_post": 0.003})
        self.assertEqual(by["metal-karyola"]["maxIntrusionAboveMattressBottomHeadEndM"], 0.0)
        for s in by.values():
            self.assertLessEqual(s["maxIntrusionAboveMattressBottomM"], FS.SKIN_M)

    def test_a_sheet_that_intrudes_deeper_than_its_skin_fails(self):
        _, bed = inputs()
        ins = inputs()[0]
        w = gen.width_of(ins["base"]["params"], "100")
        sis = gen.sheet_style_inputs(bed, w["bedSize"])
        d0 = sis[0]["derive"]
        sim = FS.sheet_sim(d0["w"], d0["z0"], d0["z1"], 0.235, 1.0)
        # an oversized sheet (0.012 skin) sinks 11 mm into the headboard: the gate must see it
        big = {"verts": [(p[0] * 1.0, p[1], p[2] + (0.006 if p[2] < d0["z0"] + 0.1 else 0.0) * -1) for p in sim["verts"]], "faces": sim["faces"], "uvs": sim["uvs"]}
        mesh, info = FS.to_design_mesh(big, 1.0)
        facts, gates = FS.sheet_gates(mesh, info, sis)
        self.assertFalse(gates["intrusionAboveMattressBottomM"]["ok"])
        self.assertIn("intrusionAboveMattressBottomM", FS.failed(gates))

    def test_a_sheet_that_cuts_into_the_mattress_fails(self):
        _, bed = inputs()
        ins = inputs()[0]
        w = gen.width_of(ins["base"]["params"], "100")
        sis = gen.sheet_style_inputs(bed, w["bedSize"])
        d0 = sis[0]["derive"]
        sim = FS.sheet_sim(d0["w"], d0["z0"], d0["z1"], 0.235, 1.0)
        thin = {"verts": [(p[0] * 0.98, p[1], p[2]) for p in sim["verts"]], "faces": sim["faces"], "uvs": sim["uvs"]}
        mesh, info = FS.to_design_mesh(thin, 1.0)
        _, gates = FS.sheet_gates(mesh, info, sis)
        self.assertFalse(gates["mattressPenetrationM"]["ok"])

    def test_a_wrong_down_or_nonzero_side_fails(self):
        mod = model("90")
        info = copy.deepcopy(mod["info"])
        info["down"] = 0.2
        _, gates = FS.sheet_gates(mod["mesh"], info, mod["styleInputs"])
        self.assertFalse(gates["downSkin"]["ok"])
        info = copy.deepcopy(mod["info"])
        info["drape"]["side"] = 0.0055
        _, gates = FS.sheet_gates(mod["mesh"], info, mod["styleInputs"])
        self.assertFalse(gates["sideFootZero"]["ok"])

    def test_the_glb_check_catches_a_wrong_export(self):
        mod = model("160")
        good = {"min": [-0.807, 0.0, -1.007], "max": [0.807, 0.24, 1.007], "triangles": 1228, "bytes": 700000, "materials": ["FittedSheet"], "primitiveMaterials": ["FittedSheet"]}
        gen.check_sheet_glb(mod, good)
        for patch, text in (({"max": [0.907, 0.236, 1.007]}, "outer"), ({"min": [-0.807, 0.01, -1.007]}, "min y"), ({"triangles": 1000}, "GLB triangles"),
                            ({"bytes": 5 * 1024 * 1024}, "bytes"), ({"materials": ["Glass"]}, "glass"), ({"primitiveMaterials": ["a", "b"]}, "exactly one")):
            with self.assertRaises(gen.ContractError) as cm:
                gen.check_sheet_glb(mod, dict(good, **patch))
            self.assertIn(text, str(cm.exception))


class ReceiptAndCliTest(unittest.TestCase):
    def test_title_wording(self):
        ins, _ = inputs()
        a = next(x for x in ins["sheet"]["assets"] if x["assetId"] == "carsaf-ranforce-gri-160")
        self.assertEqual(FS.title_tr(ins["sheet"], ins["base"]["params"], a), "Ranforce Çarşaf, Gri — lastikli, 160×200 yatak için")

    def test_check_sheet_cli(self):
        res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(PARAMS), "--check-sheet"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(out["assets"], 48)
        self.assertEqual(sorted(out["widths"]), sorted(WIDTHS))
        self.assertEqual(out["widths"]["160"]["meshSha256"][:16], SPEC["160"][2])

    def test_check_sheet_cli_refuses_a_bad_params_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("params-24b2.json", "params-24b1.json", "bedding-sizes-v1.json", "drape-v1.json"):
                shutil.copy(HERE / name, Path(tmp) / name)
            p = json.loads(SHEET_PARAMS.read_text("utf-8"))
            p["assets"].pop()
            (Path(tmp) / "params-24i.json").write_text(json.dumps(p), "utf-8")
            res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(Path(tmp) / "params-24b2.json"), "--check-sheet"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 2)
        self.assertIn("sheet_invalid", res.stderr)


class PriceTest(unittest.TestCase):
    def test_the_placeholder_rule(self):
        ins, _ = inputs()
        prices = FS.placeholder_prices(ins["sheet"])
        self.assertEqual(len(prices), 48)
        for cw in ins["sheet"]["colourways"]:
            fam = [prices[f"carsaf-{cw}-{m}"] for m in WIDTHS]
            self.assertEqual(fam, [500, 550, 700, 950, 1050, 1250])
            self.assertTrue(all(b > a for a, b in zip(fam, fam[1:])))  # strictly increasing with the width
        self.assertTrue(all(v % 50 == 0 and 500 <= v <= 1500 for v in prices.values()))

    def test_the_committed_price_file_is_the_rule_and_says_placeholder(self):
        ins, _ = inputs()
        data = PRICE_FILE.read_bytes()
        self.assertEqual(data, FS.price_file_bytes(ins["sheet"]))
        doc = json.loads(data)
        self.assertIn("PLACEHOLDER", doc["note"])
        self.assertEqual(sorted(doc["productPrices"]), sorted(a["assetId"] for a in ins["sheet"]["assets"]))
        self.assertEqual(list(doc["leaves"]), ["carsaf"])
        self.assertNotIn("status", doc)  # HIDDEN is the importer's `--hidden`, not a field of this file


@unittest.skipUnless(BLENDER, "no local Blender")
class BlenderTest(unittest.TestCase):
    def run_gen(self, out, only, extra=()):
        cmd = [BLENDER, "-b", "--factory-startup", "-t", "1", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--fitted-sheet", "--out", str(out), "--only", only,
               "--allow-other-blender", *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))

    def test_glb_receipt_and_repeated_runs_are_identical_on_this_machine(self):
        aid = "carsaf-ranforce-gri-160"
        with tempfile.TemporaryDirectory() as tmp:
            outs = []
            for i in (1, 2):
                res = self.run_gen(Path(tmp) / f"o{i}", aid, ("--no-render",))
                self.assertEqual(res.returncode, 0, res.stdout[-2000:] + res.stderr[-2000:])
                outs.append(Path(tmp) / f"o{i}" / aid)
            glbs = [(o / f"{aid}.glb").read_bytes() for o in outs]
            self.assertEqual(glbs[0], glbs[1])
            r = json.loads((outs[0] / "receipt.json").read_text("utf-8"))
            r2 = json.loads((outs[1] / "receipt.json").read_text("utf-8"))
            self.assertEqual(r, r2)
            self.assertEqual(r["assetId"], aid)
            self.assertEqual((r["leaf"], r["colourway"], r["member"]), ("carsaf", "ranforce-gri", "160"))
            self.assertEqual(r["drape"], {"side": 0.0, "foot": 0.0, "down": 0.233})
            self.assertEqual(r["support"], {"w": 1.614, "l": 2.014})
            self.assertEqual(r["restPlaneY"], 0.233)
            self.assertEqual(r["builtForMattressM"], 0.235)
            self.assertAlmostEqual(r["sinkBelowMattressM"], 0.00785, places=5)
            self.assertEqual(r["sheetMeshSha256"][:16], SPEC["160"][2])
            self.assertEqual(r["geometry"], "procedural-fitted-sheet-v1")
            self.assertEqual(r["imageDigest"], "local-dry-run")
            self.assertTrue(r["dryRun"])
            self.assertEqual(r["paramsSha256"], FS.file_sha256(SHEET_PARAMS))
            self.assertEqual(r["baseParamsSha256"], FS.file_sha256(PARAMS))
            self.assertEqual(r["fittedSheetSha256"], FS.file_sha256(HERE / "fitted_sheet.py"))
            self.assertEqual(r["measured"]["triangles"], 1228)
            self.assertEqual(r["measured"]["outer"], {"width": 1.614, "height": 0.24, "depth": 2.014})
            self.assertEqual(r["measured"]["primitiveMaterials"], ["FittedSheet"])
            self.assertIn("KHR_materials_sheen", r["measured"]["extensionsUsed"])
            self.assertTrue(all(g["ok"] for g in r["measured"]["facts"]["gates"].values()))
            self.assertLessEqual(r["measured"]["glbBytes"], 4 * 1024 * 1024)
            self.assertEqual([o["path"] for o in r["outputs"]], [f"{aid}.glb"])
            self.assertEqual(r["outputs"][0]["sha256"], FS.sha256(glbs[0]))

    def test_the_real_run_needs_the_pinned_image_guards(self):
        with tempfile.TemporaryDirectory() as tmp:
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--fitted-sheet", "--out", str(Path(tmp) / "o"),
                   "--only", "carsaf-ranforce-gri-90", "--no-render"]
            res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
            self.assertNotEqual(res.returncode, 0)  # Blender 5.2.2 is not the pinned 4.2.3
            self.assertFalse((Path(tmp) / "o" / "carsaf-ranforce-gri-90").exists())

    def test_an_unknown_id_and_an_existing_output_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(Path(tmp) / "o", "carsaf-nope-90", ("--no-render",))
            self.assertNotEqual(res.returncode, 0)
            self.assertFalse((Path(tmp) / "o" / "carsaf-nope-90").exists())


if __name__ == "__main__":
    unittest.main()
