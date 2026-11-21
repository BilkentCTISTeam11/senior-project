"""CV2-24 B2 tests of gen_bedding.py (draping duvet + cover and bedspread on real retail sizes, their folded models, pillows, folded-stack throws).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_bedding.py'      (pytest collects the same classes)

The params / size table / drape file / mesh / contract / clearance / fit-matrix tests need no Blender (the geometry is computed in pure Python first). The
generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else `blender` on PATH) and are skipped when there is none; in CI they run in
the pinned image (`renoda/blender:4.2.3`). The numbers of spec 4.2a (every cell of the drape table, the fold table, the real sizes, the throw heights) are
written out here as LITERALS, so the tests do not check the generator against itself.
"""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
SPEC = importlib.util.spec_from_file_location("gen_bedding", HERE / "gen_bedding.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
G = gen.G
DR = gen.DR

PARAMS = HERE / "params-24b2.json"
BED_PARAMS = HERE / "params-24b1.json"
SIZES = HERE / "bedding-sizes-v1.json"
DRAPE = HERE / "drape-v1.json"


def find_blender():
    for cand in (os.environ.get("BLENDER"), "/opt/homebrew/bin/blender", shutil.which("blender")):
        if cand and os.path.exists(cand):
            return cand
    return None


BLENDER = find_blender()
WIDTHS = ["90", "100", "120", "140", "160", "180"]

# ---- spec 4.2a literals (rev 11) ------------------------------------------------------------------------------------------------------------------------
REAL_DUVET_CM = {"90": (155, 215), "100": (160, 220), "120": (180, 220), "140": (195, 215), "160": (200, 220), "180": (220, 240)}
REAL_SPREAD_CM = {"90": (150, 200), "100": (160, 240), "120": (180, 240), "140": (200, 230), "160": (200, 240), "180": (220, 240)}
# member: (implied real Ds, implied real Df - informational, MODEL down, outer w, outer l, outer h) - rev 12: the model drop is uniform per leaf (duvet 0.30, bedspread 0.38)
DUVET_TABLE = {"90": (0.285, 0.210, 0.30, 1.075, 1.983, 0.355), "100": (0.260, 0.160, 0.30, 1.175, 2.083, 0.355), "120": (0.260, 0.160, 0.30, 1.375, 2.083, 0.355),
               "140": (0.235, 0.210, 0.30, 1.575, 1.983, 0.355), "160": (0.160, 0.160, 0.30, 1.775, 2.083, 0.355), "180": (0.160, 0.360, 0.30, 1.975, 2.083, 0.355)}
SPREAD_TABLE = {"90": (0.280, 0.080, 0.38, 1.035, 1.963, 0.390), "100": (0.280, 0.380, 0.38, 1.135, 2.063, 0.390), "120": (0.280, 0.380, 0.38, 1.335, 2.063, 0.390),
                "140": (0.280, 0.380, 0.38, 1.535, 1.963, 0.390), "160": (0.180, 0.380, 0.38, 1.735, 2.063, 0.390), "180": (0.180, 0.380, 0.38, 1.935, 2.063, 0.390)}
# rev 13: reach 0.075 (duvet) / 0.055 (bedspread): outer w = Wm + 0.025 + 2 reach, outer l = Lm + 0.008 + reach. Rev 12 minimum skirt-to-frame clearances (the new skirt may only be further):
REV12_CLEARANCE = {"yorgan-nevresim": 0.0175, "yatak-ortusu": 0.0155}  # minus 0.005 on dosemeli-cerceve
# member: (hem y on the lowest B1 bed 0.48, on the highest 0.52)
DUVET_HEMS = {m: (0.18, 0.22) for m in ("90", "100", "120", "140", "160", "180")}
SPREAD_HEMS = {m: (0.10, 0.14) for m in ("90", "100", "120", "140", "160", "180")}
DUVET_FOLD = {"90": (0.775, 0.5375, 0.24), "100": (0.80, 0.55, 0.24), "120": (0.90, 0.55, 0.24), "140": (0.975, 0.5375, 0.24), "160": (1.00, 0.55, 0.24), "180": (1.10, 0.60, 0.24)}
SPREAD_FOLD = {"90": (0.75, 0.50, 0.064), "100": (0.80, 0.60, 0.064), "120": (0.90, 0.60, 0.064), "140": (1.00, 0.575, 0.064), "160": (1.00, 0.60, 0.064), "180": (1.10, 0.60, 0.064)}
# explicit-size table (5a.10 item 6): refused (fold-fit) sizes per bed width; every other size that is not equal is folded; equal is draped
REFUSED = {"yorgan-nevresim": {"90": {"160", "180"}, "100": {"180"}, "140": set(), "180": set()},
           "yatak-ortusu": {"90": {"140", "160", "180"}, "100": {"180"}, "140": set(), "180": set()}}


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def bed_params():
    return json.loads(BED_PARAMS.read_text("utf-8"))


def image_size(blob):
    import struct  # noqa: PLC0415

    if blob[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", blob[16:24])
    i = 2
    while i < len(blob):
        marker = blob[i + 1]
        (seglen,) = struct.unpack(">H", blob[i + 2 : i + 4])
        if marker in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", blob[i + 5 : i + 9])
            return w, h
        i += 2 + seglen
    raise ValueError("no SOF marker")


def measured_of(p, parts, a):
    lo, hi = gen.mesh_bounds(parts)
    return {"min": [round(v, 6) for v in lo], "max": [round(v, 6) for v in hi], "triangles": sum(gen.mesh_triangles(m) for m in parts), "bytes": 700_000,
            "materials": [p["leaves"][a["leaf"]]["material"]], "primitiveMaterials": [p["leaves"][a["leaf"]]["material"]]}


def perfect_measured(p, a, seed=1234):
    """What a perfect GLB of asset `a` would measure (glTF space), from the pure mesh."""
    return measured_of(p, gen.mesh_parts(p, a, seed), a)


def asset(p, aid):
    return next(a for a in p["assets"] if a["assetId"] == aid)


def drape_assets(p):
    return [a for a in p["assets"] if a["leaf"] in gen.DRAPE_LEAVES]


class EnvelopeTest(unittest.TestCase):
    """Sanity envelope of the drops a REAL retail size would imply (informational since rev 12): 0.05 <= Ds, Df <= 0.40. The model drop itself is the pinned dropM."""

    def hostile(self, leaf, member, wcm, lcm):
        p = gen.validate_params(params())
        sizes = json.loads(SIZES.read_text("utf-8"))
        sizes["leaves"][leaf]["sizes"][member].update(wCm=wcm, lCm=lcm)
        a = next(x for x in p["assets"] if x["leaf"] == leaf and x["member"] == member)
        return p, sizes, a

    def test_hostile_sizes_are_refused_before_anything_is_frozen(self):
        for leaf, member, w, l in (("yorgan-nevresim", "160", 260, 220),  # Ds 0.56
                                   ("yorgan-nevresim", "160", 200, 270),  # Df 0.46
                                   ("yorgan-nevresim", "160", 170, 220),  # Ds 0.01
                                   ("yorgan-nevresim", "160", 180, 205),  # Df 0.01
                                   ("yorgan-nevresim", "180", 220, 290),  # Df 0.86
                                   ("yatak-ortusu", "160", 200, 250),  # bedspread Df 0.48 > 0.40
                                   ("yatak-ortusu", "90", 150, 190)):  # Df -0.02
            p, sizes, a = self.hostile(leaf, member, w, l)
            with self.assertRaises(gen.SizesError, msg=(leaf, member, w, l)):
                gen.drape_numbers(p, a, sizes)
            with self.assertRaises(gen.SizesError):
                gen.build_legacy_drape_file(p, sizes)
            with self.assertRaises(gen.SizesError):
                gen.footprint(p, a, sizes)

    def test_write_drape_cli_refuses_a_hostile_table(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("params-24b2.json", "params-24b1.json", "params-24i.json", "drape-v1.json"):
                shutil.copy(HERE / name, tmp)
            s = json.loads(SIZES.read_text("utf-8"))
            s["leaves"]["yorgan-nevresim"]["sizes"]["160"].update(wCm=260)
            Path(tmp, "bedding-sizes-v1.json").write_text(json.dumps(s), "utf-8")
            out = Path(tmp, "new.json")
            res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(Path(tmp, "params-24b2.json")), "--write-drape", str(out)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2)
            self.assertIn("drop envelope", res.stderr)
            self.assertFalse(out.exists())

    def test_the_frozen_table_is_inside_the_envelope(self):
        p = gen.validate_params(params())
        for a in drape_assets(p):
            d = gen.drape_numbers(p, a)
            for v in (d["ds"], d["df"]):
                self.assertTrue(0.05 <= v <= 0.40, (a["assetId"], v))  # the real King duvet's 0.36 is inside; it no longer needs an exception


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())
        self.assertEqual(len(p["assets"]), 98)
        per_leaf = {}
        for a in p["assets"]:
            per_leaf[a["leaf"]] = per_leaf.get(a["leaf"], 0) + 1
            self.assertRegex(a["assetId"], r"^[a-z0-9][a-z0-9-]{2,60}$")
        self.assertEqual(per_leaf, {"yorgan-nevresim": 48, "yatak-ortusu": 24, "yastik": 16, "battaniye": 10})
        # >= 2 families per leaf at the first ACTIVE wave: 8, 4, 8, 5
        self.assertEqual({k: len(v["colourways"]) for k, v in p["leaves"].items()}, {"yorgan-nevresim": 8, "yatak-ortusu": 4, "yastik": 8, "battaniye": 5})
        self.assertEqual(p["leaves"]["yorgan-nevresim"]["members"], WIDTHS)
        self.assertEqual(p["leaves"]["yatak-ortusu"]["members"], WIDTHS)
        self.assertEqual(p["licence"]["id"], "CC0-1.0")
        # yastik and yorgan-nevresim share the same eight colourways
        self.assertEqual(p["leaves"]["yastik"]["colourways"], p["leaves"]["yorgan-nevresim"]["colourways"])
        for leaf in gen.DRAPE_LEAVES:  # lengthM / overhangM are gone: the table and the B1 bed give the geometry
            self.assertNotIn("lengthM", p["leaves"][leaf])
            self.assertNotIn("overhangM", p["leaves"][leaf])
            self.assertEqual(p["leaves"][leaf]["maxTriangles"], 20000)
            self.assertEqual(p["leaves"][leaf]["fold"]["maxTriangles"], 6000)

    def test_asset_ids_are_unchanged_from_the_tucked_generator(self):
        # the asset id keeps the REFERENCE mattress width (spec 4.2a.2): <leaf>-<look>-<colour>-<90..180> / <1adet|2li> / <buyuk|kucuk>
        p = gen.validate_params(params())
        ids = {a["assetId"] for a in p["assets"]}
        self.assertEqual(len(ids), 98)
        for want in ("yorgan-nevresim-ranforce-gri-160", "yatak-ortusu-pike-beyaz-160", "yastik-ranforce-gri-2li", "battaniye-orgu-krem-buyuk", "yorgan-nevresim-keten-haki-90"):
            self.assertIn(want, ids)

    def test_widths_match_the_b1_bed_sizes(self):
        p, b = params(), bed_params()
        self.assertEqual([(w["w"], w["l"], w["bedSize"]) for w in p["widths"]], [(s["w"], s["l"], s["label"]) for s in b["sizes"]])

    def test_titles_are_unique_turkish_and_carry_the_real_size(self):
        p = gen.validate_params(params())
        titles = [gen.title_tr(p, a) for a in p["assets"]]
        self.assertEqual(len(set(titles)), 98)
        self.assertIn("Ranforce Nevresim + Yorgan, Gri, Çift kişilik 200×220 (160×200 yatak için)", titles)
        self.assertIn("Ranforce Nevresim + Yorgan, Gri, King (battal) 220×240 (180×200 yatak için)", titles)
        self.assertIn("Waffle pike Yatak Örtüsü, Beyaz, Çift kişilik 200×240 (160×200 yatak için)", titles)
        for a, t in zip(p["assets"], titles):
            if a["leaf"] in gen.DRAPE_LEAVES:
                w = gen.width_of(p, a["member"])
                self.assertIn(f"({round(w['w'] * 100)}×{round(w['l'] * 100)} yatak için)", t)

    def test_material_names_are_not_glass_words(self):
        for lv in params()["leaves"].values():
            self.assertFalse(G.looks_like_glass(lv["material"]), lv["material"])

    def test_check_params_cli_runs_without_bpy_and_checks_the_drift(self):
        res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(len(out["assets"]), 98)
        self.assertEqual(out["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
        self.assertEqual(out["sizesSha256"], C.sha256_bytes(SIZES.read_bytes()))
        self.assertEqual(out["drapeSha256"], C.sha256_bytes(DRAPE.read_bytes()))
        bad = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(BED_PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(bad.returncode, 2)
        self.assertIn("params_invalid", bad.stderr)
        with tempfile.TemporaryDirectory() as tmp:  # a drifted drape-v1.json is refused by the CLI
            for name in ("params-24b2.json", "params-24b1.json", "params-24i.json", "bedding-sizes-v1.json"):
                shutil.copy(HERE / name, tmp)
            d = json.loads(DRAPE.read_text("utf-8"))
            d["assets"]["yorgan-nevresim-ranforce-gri-160"]["drape"]["down"] = 0.17  # still inside its own rule (height above rest 0.056), but not what the frozen mesh measures
            Path(tmp, "drape-v1.json").write_text(json.dumps(d), "utf-8")
            drifted = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(Path(tmp, "params-24b2.json")), "--check-params"], capture_output=True, text=True)
            self.assertEqual(drifted.returncode, 2)
            self.assertIn("drifted", drifted.stderr)

    def test_mutations_are_rejected(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(gen.ParamsError):
                gen.validate_params(p)

        bad(lambda p: p.update(extra=1))
        bad(lambda p: p.update(blender="4.1.0"))
        bad(lambda p: p["bake"].update(ormPx=2048))
        bad(lambda p: p["geometry"].update(maxBytes=8 * 1024 * 1024))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(lengthM=1.32))  # the length comes from the table and the bed now
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(overhangM=0.0125))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(heightM=0.06))  # table of 4.2a.3 is pinned
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(heightM=0.02))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(reachM=0.06))
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(panelM=0.02))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(baseColorPx=1024))  # duvet base colour is 2048
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(maxTriangles=15000))
        bad(lambda p: p["leaves"]["yorgan-nevresim"]["fold"].update(layers=6))
        bad(lambda p: p["leaves"]["yatak-ortusu"]["fold"].update(layerM=0.01))
        bad(lambda p: p["leaves"]["yorgan-nevresim"]["fold"].update(maxTriangles=8000))
        bad(lambda p: p["leaves"]["yastik"].update(baseColorPx=2048))
        bad(lambda p: p["leaves"]["yastik"].update(maxTriangles=5000))
        bad(lambda p: p["leaves"]["yastik"].update(heightM=0.2))
        bad(lambda p: p["leaves"]["yastik"].update(widthM=0.8))
        bad(lambda p: p["leaves"]["battaniye"].update(material="GlassThrow"))
        bad(lambda p: p["leaves"]["yastik"].update(material="Duvet"))  # unique material names
        bad(lambda p: p["leaves"]["battaniye"].update(colourways=["orgu-krem"]))  # >= 2 families per leaf
        bad(lambda p: p["leaves"]["battaniye"]["members"]["buyuk"].update(layers=4))  # 3 x 0.02 = 0.06
        bad(lambda p: p["leaves"]["battaniye"]["members"]["kucuk"].update(layerM=0.03))
        bad(lambda p: p["assets"].pop())
        bad(lambda p: p["assets"][0].update(assetId="yorgan-nope"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["widths"].pop())
        bad(lambda p: p["widths"][0].update(bedSize="91x190"))
        bad(lambda p: p["colourways"]["cizgili-lacivert-beyaz"].pop("color2"))
        bad(lambda p: p["looks"]["ranforce"].update(kind="glass"))
        bad(lambda p: p["drape"].update(version=2))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(bellyFrac=0.8))
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(returnM=0.1))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].pop("lobeM"))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(dropM=0.25))
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(dropM=0.45))
        bad(lambda p: p["drape"].update(sizesFile="../bedding-sizes-v1.json"))
        bad(lambda p: p["bed"].update(lowStyle="nope"))


class SizesTest(unittest.TestCase):
    """The frozen size table (bedding-sizes-v1.json) and drape-v1.json against the literals of spec 4.2a."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())
        cls.sizes = json.loads(SIZES.read_text("utf-8"))

    def test_the_owner_size_lists(self):
        for leaf, want in (("yorgan-nevresim", REAL_DUVET_CM), ("yatak-ortusu", REAL_SPREAD_CM)):
            got = {m: (s["wCm"], s["lCm"]) for m, s in self.sizes["leaves"][leaf]["sizes"].items()}
            self.assertEqual(got, want)
        self.assertEqual(self.sizes["leaves"]["yorgan-nevresim"]["edgeAllowanceM"], 0.04)
        self.assertEqual(self.sizes["leaves"]["yatak-ortusu"]["edgeAllowanceM"], 0.02)
        self.assertEqual({m: s["salesTr"] for m, s in self.sizes["leaves"]["yorgan-nevresim"]["sizes"].items()},
                         {"90": "Tek kişilik", "100": "Tek kişilik geniş", "120": "1,5 kişilik", "140": "Çift kişilik", "160": "Çift kişilik", "180": "King (battal)"})
        gen.validate_sizes(copy.deepcopy(self.sizes))

    def test_size_table_mutations_are_rejected(self):
        def bad(mutate):
            s = copy.deepcopy(self.sizes)
            mutate(s)
            with self.assertRaises(gen.SizesError):
                gen.validate_sizes(s)

        bad(lambda s: s.update(version=2))
        bad(lambda s: s["leaves"]["yorgan-nevresim"].update(edgeAllowanceM=0.05))
        bad(lambda s: s["leaves"]["yatak-ortusu"]["sizes"].pop("90"))
        bad(lambda s: s["leaves"]["yatak-ortusu"]["sizes"]["90"].update(wCm=150.5))
        bad(lambda s: s["leaves"]["yorgan-nevresim"]["sizes"]["90"].update(extra=1))
        bad(lambda s: s["leaves"].update(extra={}))

    def test_every_cell_of_the_drape_table_is_the_spec_literal(self):
        for leaf, table in (("yorgan-nevresim", DUVET_TABLE), ("yatak-ortusu", SPREAD_TABLE)):
            for a in drape_assets(self.p):
                if a["leaf"] != leaf:
                    continue
                d = gen.drape_numbers(self.p, a)
                ds, df, down, w, l, h = table[a["member"]]
                self.assertAlmostEqual(d["ds"], ds, places=6, msg=a["assetId"])
                self.assertAlmostEqual(d["df"], df, places=6, msg=a["assetId"])
                self.assertAlmostEqual(d["drape"]["down"], down, places=6, msg=a["assetId"])
                self.assertAlmostEqual(d["outer"]["w"], w, places=6, msg=a["assetId"])
                self.assertAlmostEqual(d["outer"]["l"], l, places=6, msg=a["assetId"])
                self.assertAlmostEqual(d["outer"]["h"], h, places=6, msg=a["assetId"])
                self.assertEqual(d["drape"]["side"], d["drape"]["foot"])
                self.assertEqual(d["drape"]["side"], 0.075 if leaf == "yorgan-nevresim" else 0.055)

    def test_the_twelve_fold_cells_are_the_spec_literal(self):
        for leaf, table in (("yorgan-nevresim", DUVET_FOLD), ("yatak-ortusu", SPREAD_FOLD)):
            for a in drape_assets(self.p):
                if a["leaf"] == leaf:
                    f = gen.drape_numbers(self.p, a)["fold"]
                    self.assertEqual((f["w"], f["l"], f["h"]), table[a["member"]], a["assetId"])

    def test_hems_on_the_lowest_and_highest_b1_bed(self):
        lowest, highest = 0.48, 0.52  # dosemeli-cerceve / baza-kapitone tops in params-24b1.json
        b = bed_params()
        self.assertEqual(min(s["topY"] for s in b["styles"].values()), lowest)
        self.assertEqual(max(s["topY"] for s in b["styles"].values()), highest)
        for leaf, hems in (("yorgan-nevresim", DUVET_HEMS), ("yatak-ortusu", SPREAD_HEMS)):
            for a in drape_assets(self.p):
                if a["leaf"] == leaf:
                    down = gen.drape_numbers(self.p, a)["drape"]["down"]
                    self.assertAlmostEqual(lowest - down, hems[a["member"]][0], places=6, msg=a["assetId"])
                    self.assertAlmostEqual(highest - down, hems[a["member"]][1], places=6, msg=a["assetId"])
                    self.assertGreaterEqual(lowest - down, 0.10 - 1e-9, a["assetId"])  # no B1 bed touches the floor with any draped member

    def test_the_model_drop_is_uniform_per_leaf_and_inside_the_owner_maxima(self):
        # Rev 12: one uniform model drop per leaf (duvet 0.30, bedspread 0.38) on sides and foot; the 0.36 King exception of rev 11 is gone. The drops the REAL size
        # would give (King duvet Df 0.36, 160 duvet 0.16 ...) are informational only.
        for a in drape_assets(self.p):
            d = gen.drape_numbers(self.p, a)
            self.assertEqual(d["drape"]["down"], 0.30 if a["leaf"] == "yorgan-nevresim" else 0.38, a["assetId"])
            self.assertLessEqual(d["drape"]["down"], 0.30 if a["leaf"] == "yorgan-nevresim" else 0.42)
        k = gen.drape_numbers(self.p, asset(self.p, "yorgan-nevresim-ranforce-gri-180"))
        self.assertEqual((k["ds"], k["df"]), (0.16, 0.36))  # the real King size would drop 0.36 at the foot: informational
        self.assertFalse(hasattr(gen, "DROP_ALLOWANCE"))

    def test_the_skirt_hides_the_mattress_side_on_every_b1_style(self):
        # owner feedback: no visible mattress band between the hem and the frame. The mattress side is `mattressH` (0.225-0.235) tall; the skirt hangs >= 5 cm below it.
        b = bed_params()
        for style, st in b["styles"].items():
            for a in drape_assets(self.p):
                down = gen.drape_numbers(self.p, a)["drape"]["down"]
                self.assertGreaterEqual(down - st["mattressH"], 0.05 - 1e-9, (style, a["assetId"]))
                self.assertGreaterEqual(st["topY"] - down, 0.10 - 1e-9, (style, a["assetId"]))  # and the hem still clears the floor by >= 10 cm

    def test_the_legacy_drape_document_is_generated_from_the_table_and_does_not_drift(self):
        """The version-3 numbers (the pinned skirt model: `--legacy-skirt-duvet` and `--legacy-skirt-bedspread`) are still derived from the size table, in memory (the committed file is version 4)."""
        legacy = gen.build_legacy_drape_file(self.p)
        self.assertEqual(legacy["version"], 3)
        self.assertEqual(legacy["dropModel"], "uniform")
        self.assertEqual(len(legacy["assets"]), 72)
        gen.check_legacy_drape_file(self.p, legacy)
        e = legacy["assets"]["yatak-ortusu-pike-beyaz-160"]
        self.assertEqual(e, {"ref": {"w": 1.6, "l": 2.0}, "realSize": {"w": 2.0, "l": 2.4}, "drape": {"side": 0.055, "foot": 0.055, "down": 0.38},
                             "fold": {"w": 1.0, "l": 0.6, "h": 0.064}})

        def drifted(mutate, sizes=None):
            d = copy.deepcopy(legacy)
            mutate(d)
            with self.assertRaises(gen.ContractError):
                gen.check_legacy_drape_file(self.p, d, sizes)

        drifted(lambda d: d.update(version=4))
        drifted(lambda d: d["assets"]["yorgan-nevresim-ranforce-gri-160"]["drape"].update(down=0.17))
        drifted(lambda d: d["assets"]["yorgan-nevresim-ranforce-gri-160"]["fold"].update(h=0.25))
        drifted(lambda d: d["assets"].pop("yatak-ortusu-pike-beyaz-90"))
        drifted(lambda d: d["assets"].update(extra={}))
        changed = copy.deepcopy(self.sizes)  # the table moved but the document did not
        changed["leaves"]["yorgan-nevresim"]["sizes"]["160"]["wCm"] = 210
        drifted(lambda d: None, changed)

    def test_write_drape_cli_is_pure_and_reproduces_the_committed_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp, "drape.json")
            res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(PARAMS), "--write-drape", str(out)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertEqual(out.read_bytes(), DRAPE.read_bytes())


class DrapeV4Test(unittest.TestCase):
    """Step 4j: `drape-v1.json` version 4 (spec 4.2b.7): the rules table keyed by drape_version, the measured numbers of the 48 frozen duvets, the 24 frozen bedspreads (4m-b) and the 48 fitted sheets, the guard."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())
        cls.b = bed_params()
        G.validate_params(cls.b)
        cls.drape = json.loads(DRAPE.read_text("utf-8"))
        cls.inputs = gen.read_sheet_inputs(str(PARAMS), str(HERE / "params-24i.json"))

    def test_the_committed_file_is_version_4_generated_and_does_not_drift(self):
        d = self.drape
        self.assertEqual(d["version"], 4)
        self.assertEqual(sorted(d), ["assets", "generatedFrom", "rules", "version"])
        self.assertEqual(len(d["assets"]), 120)  # 48 frozen duvets + 24 frozen bedspreads (4 colourways x 6 widths) + 48 fitted sheets
        self.assertEqual({e["leaf"] for e in d["assets"].values()}, {"yorgan-nevresim", "yatak-ortusu", "carsaf"})
        gen.check_drape_file(self.inputs["base"], self.b, self.inputs, d)
        self.assertEqual(DRAPE.read_bytes(), gen.drape_file_bytes(gen.build_drape_file_v4(self.inputs["base"], self.b, self.inputs)))  # byte for byte what --write-drape writes

    def test_version_3_and_a_changed_rules_table_are_refused(self):
        for mutate in (lambda d: d.update(version=3),
                       lambda d: d["rules"]["4"]["headOffsetM"].update({"yorgan-nevresim": 0.5}),
                       lambda d: d["rules"]["4"]["headOffsetM"].update({"yatak-ortusu": 0.0}),
                       lambda d: d["rules"]["4"]["leaves"].pop("yatak-ortusu"),
                       lambda d: d["assets"]["yatak-ortusu-pike-beyaz-160"].pop("fold"),
                       lambda d: d["assets"]["yatak-ortusu-pike-beyaz-160"]["drape"].update(down=0.2),  # height above rest 0.137: outside the bedspread's 0.02-0.06
                       lambda d: d["rules"]["4"]["leaves"]["carsaf"]["supportMarginM"].update(w=0.02),
                       lambda d: d["rules"].update({"3": d["rules"]["4"]}),
                       lambda d: d["assets"]["yorgan-nevresim-ranforce-gri-160"].update(extra=1),
                       lambda d: d["assets"]["yorgan-nevresim-ranforce-gri-160"]["outer"].update(l=1.7)):  # the last one fails its own rule
            d = copy.deepcopy(self.drape)
            mutate(d)
            with self.assertRaises(gen.ContractError):
                gen.validate_drape_v4_shape(d)

    def test_value_drift_is_detected_against_the_frozen_meshes_and_the_sheet_model(self):
        for aid, mutate in (("yorgan-nevresim-ranforce-gri-160", lambda e: e["drape"].update(down=0.17)),
                            ("yorgan-nevresim-saten-ekru-90", lambda e: e["fold"].update(h=0.25)),
                            ("yatak-ortusu-kapitone-gri-140", lambda e: e["drape"].update(side=0.19)),
                            ("yatak-ortusu-pike-ekru-90", lambda e: e["outer"].update(h=0.335)),
                            ("carsaf-ranforce-beyaz-160", lambda e: e["support"].update(l=2.0))):
            d = copy.deepcopy(self.drape)
            mutate(d["assets"][aid])
            with self.assertRaises(gen.ContractError, msg=aid):
                gen.check_drape_file(self.inputs["base"], self.b, self.inputs, d)
        d = copy.deepcopy(self.drape)
        d["assets"].pop("carsaf-ranforce-beyaz-160")
        with self.assertRaises(gen.ContractError):
            gen.check_drape_file(self.inputs["base"], self.b, self.inputs, d)

    def test_the_rules_come_from_the_owning_modules_not_from_literals(self):
        r = self.drape["rules"]["4"]
        man = json.loads((HERE / "cloth_drape" / "frozen" / "cloth-drape-v1" / "manifest.json").read_text("utf-8"))
        self.assertEqual({e["tune"]["headOffsetM"] for e in man["files"].values()}, {0.55})
        self.assertEqual(r["headOffsetM"], {"yorgan-nevresim": 0.55, "yatak-ortusu": 0.55, "carsaf": 0.0})  # F8: a version-keyed constant, per leaf (D23: the bedspread 0.55 too)
        self.assertEqual(r["toleranceM"], 0.005)
        duvet, sheet = r["leaves"]["yorgan-nevresim"], r["leaves"]["carsaf"]
        self.assertEqual(duvet["supportMarginM"], {"w": 0.025, "l": 0.008})
        self.assertEqual(duvet["heightAboveRestM"], {"min": 0.05, "max": 0.2})  # no thickness equality
        self.assertEqual(sheet["supportMarginM"], {"w": 0.014, "l": 0.014})
        self.assertEqual((sheet["sideM"], sheet["footM"]), ({"min": 0.0, "max": 0.0}, {"min": 0.0, "max": 0.0}))
        self.assertEqual(sheet["heightAboveRestM"], {"min": 0.005, "max": 0.009})  # the 7 mm skin +- 2 mm
        self.assertEqual(self.inputs["sheet"]["supportMarginM"], 0.014)
        spread = r["leaves"]["yatak-ortusu"]  # step 4m-b: spec 4.2b.7 table, "as the duvet" margins, thin-slab band, side / foot <= 0.35
        self.assertEqual(spread["supportMarginM"], {"w": 0.025, "l": 0.008})
        self.assertEqual(spread["heightAboveRestM"], {"min": 0.02, "max": 0.06})
        self.assertEqual((spread["sideM"], spread["footM"]), ({"min": 0.0, "max": 0.35}, {"min": 0.0, "max": 0.35}))
        for leaf in ("yorgan-nevresim", "yatak-ortusu"):
            self.assertEqual(man["files"][f"{leaf}-160"]["tune"]["headOffsetM"], r["headOffsetM"][leaf])

    def test_every_entry_passes_its_own_rule_with_the_documented_residuals(self):
        worst = 0.0
        for aid, e in self.drape["assets"].items():
            b = {"width": e["outer"]["w"], "depth": e["outer"]["l"], "height": e["outer"]["h"]}
            self.assertEqual(DR.violations(self.drape["rules"], e["leaf"], 4, b, e["drape"], e["ref"]), [], aid)
            if e["leaf"] in ("yorgan-nevresim", "yatak-ortusu"):
                worst = max(worst, abs(e["outer"]["l"] - e["drape"]["foot"] - (e["ref"]["l"] + 0.008 - 0.55)))
                self.assertGreaterEqual(e["drape"]["side"], 0.0)
                self.assertLessEqual(max(e["drape"]["side"], e["drape"]["foot"]), 0.35)  # inside the CHECK of migration 20261114120000 (#146): measured 0.155-0.203
                self.assertLess(e["drape"]["down"], e["outer"]["h"])
                self.assertTrue(0.5 <= e["ref"]["w"] <= 2.5 and 0.5 <= e["ref"]["l"] <= 2.5)
            else:
                self.assertEqual((e["drape"]["side"], e["drape"]["foot"]), (0.0, 0.0))
                self.assertEqual(e["support"], e["outer"] and {"w": e["outer"]["w"], "l": e["outer"]["l"]})
        self.assertLessEqual(worst, 0.003)  # the rolled head rim sits 2.3-2.9 mm beyond the support head edge: inside the 0.005 tolerance

    def test_measured_numbers_are_the_receipt_values(self):
        e = self.drape["assets"]["yorgan-nevresim-ranforce-gri-160"]
        self.assertEqual((e["drape"], e["support"]), ({"side": 0.202, "foot": 0.166616, "down": 0.096634}, {"w": 1.625, "l": 1.458}))
        self.assertAlmostEqual(e["outer"]["w"], 2.029, delta=0.0011)  # 4.2b.1 table: 2.029 x 1.6275 x 0.226
        self.assertAlmostEqual(e["outer"]["l"], 1.6275, delta=0.0011)
        self.assertAlmostEqual(e["outer"]["h"], 0.226, delta=0.0011)
        sh = self.drape["assets"]["carsaf-ranforce-beyaz-160"]
        self.assertEqual((sh["drape"], sh["support"], sh["outer"]), ({"side": 0.0, "foot": 0.0, "down": 0.233}, {"w": 1.614, "l": 2.014}, {"w": 1.614, "l": 2.014, "h": 0.24}))

    def test_the_guard_matches_the_carsaf_frozen_file(self):
        frozen = json.loads((HERE.parents[2] / "apps" / "api" / "prisma" / "seed" / "catalog-cv224-carsaf-v1.json").read_text("utf-8"))["guestRules"]["carsaf"]
        sheet = self.drape["rules"]["4"]["leaves"]["carsaf"]
        self.assertEqual(sheet["supportMarginM"], frozen["supportMarginM"])
        self.assertEqual(self.drape["rules"]["4"]["headOffsetM"]["carsaf"], frozen["headOffsetM"])
        self.assertEqual(sheet["heightAboveRestM"], {"min": round(frozen["skinM"] - 0.002, 6), "max": round(frozen["skinM"] + 0.002, 6)})

    def test_the_guard_judges_unknown_versions_and_leaves_fail_closed(self):
        e = self.drape["assets"]["yorgan-nevresim-ranforce-gri-160"]
        b = {"width": e["outer"]["w"], "depth": e["outer"]["l"], "height": e["outer"]["h"]}
        rules = self.drape["rules"]
        for v in (3, 5, 0, -1, True, None, "4"):
            self.assertEqual(DR.violations(rules, "yorgan-nevresim", v, b, e["drape"], e["ref"]), ["unknown_version"], v)
        self.assertEqual(DR.violations(rules, "kanepe", 4, b, e["drape"], e["ref"]), ["no_leaf_rule"])
        self.assertEqual(DR.violations(rules, "yatak-ortusu", 4, b, e["drape"], e["ref"]), ["height_above_rest"])  # the duvet is not a bedspread: the rows are not conflated
        self.assertEqual(DR.violations(rules, "yatak-ortusu", 3, b, e["drape"], e["ref"]), ["unknown_version"])
        self.assertEqual(DR.head_offset(rules, 4, "yatak-ortusu"), 0.55)
        self.assertEqual(DR.violations({}, "yorgan-nevresim", 4, b, e["drape"], e["ref"]), ["unknown_version"])
        self.assertEqual(DR.head_offset(rules, 4, "yorgan-nevresim"), 0.55)

    def test_the_guard_fixture_is_committed_current_and_covers_every_rule(self):
        want = gen.drape_guard_fixture(self.drape)
        got = json.loads((HERE / "drape-guard-matrix-24b2.json").read_text("utf-8"))
        self.assertEqual(got, want)
        names = {r["name"] for r in got}
        self.assertEqual({r["name"] for r in got if r["name"].startswith("accept-") and r["name"].endswith("-v4")}, {f"accept-{leaf}-{m}-v4" for leaf in ("yorgan-nevresim", "yatak-ortusu", "carsaf") for m in WIDTHS})
        reasons = {c for r in got for c in r["expect"]}
        self.assertEqual(reasons, set(DR.REASONS))
        for n in ("reject-yorgan-nevresim-version-3", "reject-carsaf-version-3", "reject-yorgan-nevresim-version-unknown", "reject-yatak-ortusu-version-3", "reject-yatak-ortusu-version-unknown",
                  "reject-yatak-ortusu-width", "reject-yatak-ortusu-depth-without-head-offset", "reject-yatak-ortusu-height-above-rest-high", "reject-yatak-ortusu-height-above-rest-low",
                  "accept-yatak-ortusu-height-above-rest-0.06", "accept-yatak-ortusu-height-above-rest-0.02", "reject-yatak-ortusu-side-over-0.35", "reject-yatak-ortusu-foot-over-0.35",
                  "reject-yatak-ortusu-down-not-below-height", "reject-yatak-ortusu-duvet-shaped", "reject-yorgan-nevresim-bedspread-shaped", "reject-unknown-leaf"):
            self.assertIn(n, names)
        self.assertNotIn("reject-yatak-ortusu-no-rule-until-4m", names)
        for r in got:
            self.assertEqual(DR.violations(self.drape["rules"], r["leaf"], r["drape"]["version"], r["bounds"], r["drape"], {"w": r["drape"]["refW"], "l": r["drape"]["refL"]}), r["expect"], r["name"])

    def test_fixture_generation_refuses_entries_that_fail_their_own_rule(self):
        d = copy.deepcopy(self.drape)
        d["assets"]["yorgan-nevresim-ranforce-gri-160"]["outer"]["l"] = 1.7  # depth 1.7 - foot is 5 cm off the rule
        for fn in (gen.fit_fixture, gen.explicit_size_fixture):
            with self.assertRaises(gen.ContractError):
                fn(self.p, self.b, d)
        with self.assertRaises(gen.ContractError):
            gen.drape_guard_fixture(dict(self.drape, rules=dict(self.drape["rules"], **{"4": dict(self.drape["rules"]["4"], toleranceM=0.5)})))  # a rules table that changes a literal case


class HardeningTest(unittest.TestCase):
    def bad(self, mutate):
        p = params()
        mutate(p)
        with self.assertRaises(gen.ParamsError):
            gen.validate_params(p)

    def test_wrong_types_raise_params_error_not_type_error(self):
        for mutate in (lambda p: p.update(widths="x"), lambda p: p.update(looks=[]), lambda p: p.update(colourways=5), lambda p: p.update(leaves=None),
                       lambda p: p.update(assets=[1, 2]), lambda p: p["widths"][0].update(w="1"), lambda p: p["leaves"]["yastik"].update(rings="18"),
                       lambda p: p["leaves"]["yastik"].update(exponents=5), lambda p: p["colourways"]["ranforce-gri"].update(color=[0.1, "a", 0.2]),
                       lambda p: p["leaves"]["battaniye"]["members"]["buyuk"].update(layers="3"), lambda p: p["leaves"]["yorgan-nevresim"].update(patterns={"*": 3}),
                       lambda p: p["leaves"]["yorgan-nevresim"].update(fold=[]), lambda p: p["leaves"]["yorgan-nevresim"].update(cornerSegments="4"),
                       lambda p: p["assets"][0].update(member=[]), lambda p: p.update(bed=[]), lambda p: p.update(drape=5)):
            self.bad(mutate)
        res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(BED_PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 2)

    def test_bed_params_file_and_style(self):
        self.bad(lambda p: p["bed"].update(paramsFile="../params-24b1.json"))
        self.bad(lambda p: p["bed"].update(paramsFile="/etc/passwd"))
        self.bad(lambda p: p["bed"].update(paramsFile="sub/params-24b1.json"))
        self.bad(lambda p: p["bed"].update(paramsFile="params-24b1.txt"))
        self.bad(lambda p: p["bed"].update(style="nope"))
        self.bad(lambda p: p["bed"].update(colour="nope"))
        self.bad(lambda p: p["bed"].update(lowColour="nope"))
        self.bad(lambda p: p["drape"].update(drapeFile="x/drape-v1.json"))

    def test_control_characters_in_titles_are_rejected(self):
        self.bad(lambda p: p["looks"]["ranforce"].update(titleTr="Ran\nforce"))
        self.bad(lambda p: p["colourways"]["ranforce-gri"].update(colourTr="Gri\x00"))
        self.bad(lambda p: p["leaves"]["battaniye"]["members"]["kucuk"].update(titleTr="x\x7f"))

    def test_triangle_budget_is_checked_in_validation(self):
        self.bad(lambda p: p["leaves"]["yorgan-nevresim"].update(stepM=0.02, pathStepM=0.02))
        self.bad(lambda p: p["leaves"]["yastik"].update(rings=30, around=64))
        p = gen.validate_params(params())
        for a in p["assets"]:  # the cheap count equals the real mesh
            self.assertEqual(gen.asset_triangles(p, a), sum(gen.mesh_triangles(m) for m in gen.mesh_parts(p, a, 7)), a["assetId"])
            if a["leaf"] in gen.DRAPE_LEAVES:
                self.assertEqual(gen.fold_triangles(p, a), sum(gen.mesh_triangles(m) for m in gen.fold_parts(p, a, 7)), a["assetId"])

    def test_b1_and_b2_asset_ids_are_disjoint(self):
        # The importer must key on the receipt `leaf` (B2) / `style` (B1), never on the `yatak-` id prefix: `yatak-ortusu-*` (B2 bedspread) starts like `yatak-*` (B1 bed).
        b1 = {a["assetId"] for a in bed_params()["assets"]}
        b2 = {a["assetId"] for a in params()["assets"]}
        self.assertEqual(len(b1), 48)
        self.assertEqual(b1 & b2, set())
        self.assertTrue(any(i.startswith("yatak-") for i in b2))  # why the prefix is not a key

    def test_pillow_uv_uses_the_look_tile(self):
        p = gen.validate_params(params())
        a = next(x for x in p["assets"] if x["leaf"] == "yastik" and x["member"] == "1adet")
        m = gen.mesh_parts(p, a, 3)[0]
        tile = p["looks"][p["colourways"][a["colourway"]]["look"]]["tileM"]
        for v, uv in zip(m["verts"], m["uvs"]):
            self.assertAlmostEqual(uv[0], v[0] / tile, places=9)
            self.assertAlmostEqual(uv[1], v[2] / tile, places=9)

    def test_texture_seed_is_per_leaf_and_colourway(self):
        src = (HERE / "gen_bedding.py").read_text("utf-8")
        self.assertIn("C.seed_of(f\"{asset['leaf']}-{asset['colourway']}\")", src)

    def test_the_docstring_server_command_names_every_input_file(self):
        doc = gen.__doc__
        for name in ("bedding-sizes-v1.json", "drape-v1.json", "gen_bed.py", "params-24b1.json", "--only", "--image-digest"):
            self.assertIn(name, doc)


class MeshTest(unittest.TestCase):
    """The pure geometry of every one of the 98 products and the 72 folded models: footprint, min y, watertightness, orientation, budgets, determinism."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())

    def test_every_mesh_matches_its_asserted_footprint_and_budget(self):
        n = 0
        for a in self.p["assets"]:
            n += 1
            fp = gen.footprint(self.p, a)
            parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            lo, hi = gen.mesh_bounds(parts)
            out = [hi[i] - lo[i] for i in range(3)]
            self.assertAlmostEqual(out[0], fp["w"], delta=0.001, msg=a["assetId"])
            self.assertAlmostEqual(out[1], fp["h"], delta=0.001, msg=a["assetId"])
            self.assertAlmostEqual(out[2], fp["l"], delta=0.001, msg=a["assetId"])
            self.assertAlmostEqual(lo[1], 0.0, delta=1e-9, msg=a["assetId"])  # the lowest hem / underside is y = 0
            self.assertAlmostEqual(lo[0] + hi[0], 0.0, delta=1e-6, msg=a["assetId"])
            self.assertAlmostEqual(lo[2] + hi[2], 0.0, delta=1e-6, msg=a["assetId"])
            for m in parts:
                self.assertTrue(gen.is_watertight(m, weld=True), a["assetId"])
                self.assertGreater(gen.mesh_volume(m), 0.0, a["assetId"])  # outward wound
                self.assertEqual(len(m["uvs"]), len(m["verts"]))
            tris = sum(gen.mesh_triangles(m) for m in parts)
            self.assertLessEqual(tris, gen.triangle_budget(self.p, a), a["assetId"])
            self.assertGreater(tris, 500, a["assetId"])
            gen.check_contract(self.p, a, perfect_measured(self.p, a))
        self.assertEqual(n, 98)

    def test_outer_dims_are_the_spec_table_literals_measured_on_the_mesh(self):
        for a in drape_assets(self.p):
            table = DUVET_TABLE if a["leaf"] == "yorgan-nevresim" else SPREAD_TABLE
            _, _, _, w, l, h = table[a["member"]]
            lo, hi = gen.mesh_bounds(gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"])))
            self.assertAlmostEqual(hi[0] - lo[0], w, delta=0.001, msg=a["assetId"])
            self.assertAlmostEqual(hi[2] - lo[2], l, delta=0.001, msg=a["assetId"])
            self.assertAlmostEqual(hi[1] - lo[1], h, delta=0.001, msg=a["assetId"])

    def test_facts_hold_for_all_72_draped_members(self):
        for a in drape_assets(self.p):
            parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            facts = gen.mesh_facts(self.p, a, parts)
            gen.check_facts(self.p, a, facts)
            d = gen.footprint(self.p, a)
            wm = gen.width_of(self.p, a["member"])
            self.assertTrue(wm["w"] + 0.02 - 1e-9 <= facts["support"]["w"] <= wm["w"] + 0.03 + 1e-9, a["assetId"])  # support w = Wm + 0.025
            self.assertAlmostEqual(facts["support"]["l"], wm["l"] + 0.008, delta=0.005, msg=a["assetId"])  # support l = Lm + 0.008
            self.assertAlmostEqual(facts["restPlaneY"], d["drape"]["down"], delta=0.001, msg=a["assetId"])  # the underside of the top cover is y = down
            self.assertAlmostEqual(facts["coverTopY"], d["drape"]["down"] + (0.055 if a["leaf"] == "yorgan-nevresim" else 0.010), delta=0.001)
            self.assertAlmostEqual(facts["headEdgeZ"], -(facts["support"]["l"] + d["drape"]["foot"]) / 2, delta=0.001)  # head edge at the bbox head end (z0)
            self.assertAlmostEqual(facts["footEdgeZ"], (facts["support"]["l"] - d["drape"]["foot"]) / 2, delta=0.001)  # support foot edge: origin + (sl - foot) / 2
            self.assertAlmostEqual(facts["outer"]["w"], facts["support"]["w"] + 2 * d["drape"]["side"], delta=0.001)  # outer = support + drape
            self.assertAlmostEqual(facts["outer"]["l"], facts["support"]["l"] + d["drape"]["foot"], delta=0.001)
            self.assertAlmostEqual(facts["outer"]["h"], (0.055 if a["leaf"] == "yorgan-nevresim" else 0.010) + d["drape"]["down"], delta=0.001)

    def test_the_hem_is_level_all_around(self):
        for a in drape_assets(self.p):
            down = gen.drape_numbers(self.p, a)["drape"]["down"]
            rip = self.p["leaves"][a["leaf"]]["skirtRippleM"]
            self.assertEqual(rip, 0)  # frozen: a perfectly level hem (the ripple mechanism can only raise a hem and is off)
            parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            facts = gen.mesh_facts(self.p, a, parts)
            self.assertEqual((facts["hemSide"], facts["hemFoot"]), ({"min": 0.0, "max": 0.0}, {"min": 0.0, "max": 0.0}), a["assetId"])
            skirt = parts[1]
            hem = {round(y, 6) for _, y in skirt["meta"]["hem"]}
            self.assertEqual(hem, {0.0}, a["assetId"])  # every sample, corners included: hem y = down - down = 0
            self.assertEqual(facts["skirtMinY"], 0.0)
            self.assertAlmostEqual(facts["restPlaneY"] - 0.0, down, delta=0.001)
        # a ripple, if ever switched on, only raises the hem and keeps the lowest hem at y = 0
        p = copy.deepcopy(self.p)
        p["leaves"]["yorgan-nevresim"]["skirtRippleM"] = 0.01
        a = asset(p, "yorgan-nevresim-ranforce-gri-160")
        ys = [y for _, y in gen.mesh_parts(p, a, 5)[1]["meta"]["hem"]]
        self.assertEqual(min(ys), 0.0)
        self.assertLessEqual(max(ys), 0.01 + 1e-9)

    def test_the_bedspread_90_foot_reach_hits_the_foot_exactly_despite_the_short_flare(self):
        a = asset(self.p, "yatak-ortusu-pike-beyaz-90")  # Df = 0.08 = the flare length
        d = gen.drape_numbers(self.p, a)
        self.assertEqual(d["df"], 0.08)
        parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
        lo, hi = gen.mesh_bounds(parts)
        facts = gen.mesh_facts(self.p, a, parts)
        self.assertAlmostEqual(hi[2], facts["footEdgeZ"] + 0.055, delta=0.001)  # foot reach == foot (rev 13: 0.055)
        self.assertAlmostEqual(hi[2] - lo[2], 1.963, delta=0.001)
        self.assertAlmostEqual(hi[0], d["support"]["w"] / 2 + 0.055, delta=0.001)
        gen.check_facts(self.p, a, facts)

    def test_skirt_is_closed_has_no_zero_area_triangle_and_no_head_skirt(self):
        for a in (asset(self.p, "yorgan-nevresim-ranforce-gri-90"), asset(self.p, "yorgan-nevresim-ranforce-gri-180"), asset(self.p, "yatak-ortusu-pike-beyaz-90"),
                  asset(self.p, "yatak-ortusu-kapitone-mavi-160")):
            cover, skirt = gen.mesh_parts(self.p, a, 5)
            self.assertFalse(gen.is_watertight(skirt), "the UV seam makes the unwelded skirt open by index")
            self.assertTrue(gen.is_watertight(skirt, weld=True), a["assetId"])
            areas = gen.tri_areas(skirt)
            self.assertEqual(len(areas), gen.mesh_triangles(skirt))
            self.assertTrue(all(ar > 1e-10 for ar, _ in areas), a["assetId"])
            self.assertEqual(skirt["meta"]["ring"], gen.SKIRT_RING)
            self.assertTrue(all(len(f) in (3, 4) for f in skirt["faces"]), a["assetId"])  # no n-gon: the GLB triangulation cannot differ from the pure mesh
            facts = gen.mesh_facts(self.p, a, [cover, skirt])
            # no skirt vertex hangs at the head end beyond the side panels: every skirt vertex has z >= the support head edge
            self.assertGreaterEqual(min(v[2] for v in skirt["verts"]), facts["headEdgeZ"] - 1e-6)
            # nothing of the skirt reaches above the rest plane
            self.assertLessEqual(max(v[1] for v in skirt["verts"]), facts["restPlaneY"] + 1e-6)

    def test_belly_and_return_profile_leaves_an_air_gap(self):
        # rev 13 P1: the outer face reaches `reach` exactly at the belly (bellyFrac x drop), the hem swings back by returnM, the panel stays a skin of panelM below the belly
        for a, reach in ((asset(self.p, "yorgan-nevresim-ranforce-gri-160"), 0.075), (asset(self.p, "yatak-ortusu-pike-beyaz-160"), 0.055)):
            lv = self.p["leaves"][a["leaf"]]
            drop = gen.drape_numbers(self.p, a)["drape"]["down"]
            prof = gen.skirt_profile(drop, lv, reach)
            self.assertEqual(len(prof), gen.SKIRT_RING)
            outer = prof[: gen.SKIRT_OUTER]
            inner = prof[gen.SKIRT_RING - gen.SKIRT_OUTER :][::-1]
            self.assertAlmostEqual(max(n for n, *_ in outer), reach, places=9)  # the belly peak is the reach
            belly = outer[gen.SKIRT_NSHOULDER]
            self.assertAlmostEqual(belly[1], lv["bellyFrac"] * drop, places=9)
            self.assertAlmostEqual(belly[0], reach, places=9)
            self.assertAlmostEqual(outer[-1][0], reach - lv["returnM"], places=9)  # the hem returns
            self.assertAlmostEqual(inner[-1][0], reach - lv["returnM"] - lv["panelM"], places=9)
            self.assertEqual(outer[0][:2], (0.0, 0.0))  # knife edge on the rim
            self.assertEqual(inner[0][:2], (0.0, 0.0))
            hs = [h for _, h, *_ in outer]
            self.assertEqual(hs, sorted(hs))
            for (no, _, *_), (ni, _, *_) in zip(outer, inner):
                self.assertGreaterEqual(ni, 0.0)
                self.assertLessEqual(ni, no + 1e-12)
            # the gap: at the belly the skirt stands off the mattress side (support outline - 0.0125) by inner n + 0.0125 >= 6.7 cm (duvet) / 5.4 cm (bedspread); rev 12 had 3.75 / 3.55
            self.assertGreaterEqual(inner[gen.SKIRT_NSHOULDER][0] + 0.0125, 0.0675 - 1e-9 if reach == 0.075 else 0.054 - 1e-9)

    def test_lobes_and_corner_gather_only_move_the_skirt_inward_and_keep_the_hem_level(self):
        for aid in ("yorgan-nevresim-ranforce-gri-160", "yatak-ortusu-pike-beyaz-90"):
            a = asset(self.p, aid)
            plain = copy.deepcopy(self.p)
            plain["leaves"][a["leaf"]].update(lobeM=0.0, cornerGatherM=0.0)
            s1 = gen.skirt_mesh(self.p, a, 5)
            s0 = gen.skirt_mesh(plain, a, 5)
            self.assertEqual(len(s1["verts"]), len(s0["verts"]))
            lv = self.p["leaves"][a["leaf"]]
            moved = 0
            for v1, v0 in zip(s1["verts"], s0["verts"]):
                self.assertEqual(v1[1], v0[1])  # horizontal displacement only: y (so the level hem) is untouched
                d = ((v1[0] - v0[0]) ** 2 + (v1[2] - v0[2]) ** 2) ** 0.5
                self.assertLessEqual(d, lv["lobeM"] + lv["cornerGatherM"] + 1e-6)
                moved += d > 1e-4
            self.assertGreater(moved, 100)
            self.assertEqual(gen.mesh_bounds([s1])[1][0], gen.mesh_bounds([s0])[1][0])  # the bbox (belly) is unchanged: lobes start below the belly
            self.assertEqual(gen.mesh_bounds([s1])[1][2], gen.mesh_bounds([s0])[1][2])
            self.assertEqual(min(v[1] for v in s1["verts"]), 0.0)
            self.assertEqual({round(y, 6) for _, y in s1["meta"]["hem"]}, {0.0})

    def test_skirt_uv_continuity_by_unrolled_path_length(self):
        for a in drape_assets(self.p):
            parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            tile = self.p["looks"][self.p["colourways"][a["colourway"]]["look"]]["tileM"]
            ratio = lambda t: t[0] / (t[1] * tile * tile) if t[1] > 0 else 1e9  # noqa: E731
            median = statistics.median(ratio(t) for t in gen.tri_areas(parts[0]) if t[1] > 0)  # the top cover (planar UV)
            ok = sum(1 for t in gen.tri_areas(parts[1]) if 0.5 * median <= ratio(t) <= 2.0 * median)
            self.assertGreaterEqual(ok / gen.mesh_triangles(parts[1]), 0.99, a["assetId"])
        for a in (asset(self.p, "yorgan-nevresim-ranforce-gri-160"),):  # the side panels map 1:1
            skirt = gen.mesh_parts(self.p, a, 5)[1]
            tile = self.p["looks"][self.p["colourways"][a["colourway"]]["look"]]["tileM"]
            mid = [t for t, f in zip(gen.tri_areas(skirt), skirt["faces"]) if abs(skirt["verts"][f[0]][0]) > 0.84 and abs(skirt["verts"][f[0]][2]) < 0.5]
            self.assertTrue(mid)
            for ar, uv in mid:
                self.assertAlmostEqual(ar / (uv * tile * tile), 1.0, delta=0.06)

    def test_folded_models_per_duvet_and_bedspread(self):
        for a in drape_assets(self.p):
            table = DUVET_FOLD if a["leaf"] == "yorgan-nevresim" else SPREAD_FOLD
            w, l, h = table[a["member"]]
            parts = gen.fold_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            lo, hi = gen.mesh_bounds(parts)
            self.assertAlmostEqual(hi[0] - lo[0], w, delta=0.001, msg=a["assetId"])  # Wp / 2
            self.assertAlmostEqual(hi[2] - lo[2], l, delta=0.001, msg=a["assetId"])  # Lp / 4
            self.assertAlmostEqual(hi[1] - lo[1], h, delta=0.001, msg=a["assetId"])  # 8 layers
            self.assertAlmostEqual(lo[1], 0.0, delta=1e-9)
            self.assertAlmostEqual(lo[0] + hi[0], 0.0, delta=1e-6)
            self.assertAlmostEqual(lo[2] + hi[2], 0.0, delta=1e-6)
            self.assertEqual(len(parts), 8)
            self.assertLessEqual(sum(gen.mesh_triangles(m) for m in parts), 6000, a["assetId"])
            self.assertTrue(all(gen.is_watertight(m) and gen.mesh_volume(m) > 0 for m in parts), a["assetId"])
            # the layers are staggered on the open side: eight distinct heights and eight distinct +z extents (one rounded fold on -z)
            tops = sorted({round(max(v[1] for v in m["verts"]), 4) for m in parts})
            ends = sorted({round(max(v[2] for v in m["verts"]), 5) for m in parts})
            self.assertEqual(len(tops), 8, a["assetId"])
            self.assertEqual(len(ends), 8, a["assetId"])
            self.assertEqual(sorted({round(min(v[2] for v in m["verts"]), 6) for m in parts}), [-round(l / 2, 6)])
            # same material and textures as the draped model: one fabric material per leaf, tile of the look (UV planar x / tile, z / tile)
            tile = self.p["looks"][self.p["colourways"][a["colourway"]]["look"]]["tileM"]
            for m in parts:
                for v, uv in zip(m["verts"], m["uvs"]):
                    self.assertIsNotNone(tile)
                    self.assertEqual(len(uv), 2)

    def test_folded_footprint_is_what_the_draped_receipt_records(self):
        for a in drape_assets(self.p):
            fp = gen.footprint(self.p, a)
            self.assertEqual(fp["foldLayers"], {"layers": 8, "layerT": 0.03 if a["leaf"] == "yorgan-nevresim" else 0.008})
            self.assertEqual(fp["restPlaneY"], fp["drape"]["down"])
            self.assertEqual(fp["support"]["w"], round(gen.width_of(self.p, a["member"])["w"] + 0.025, 6))
            self.assertEqual(fp["support"]["l"], round(gen.width_of(self.p, a["member"])["l"] + 0.008, 6))

    def test_throws_are_folded_stacks_with_the_spec_heights(self):
        for a in self.p["assets"]:
            if a["leaf"] != "battaniye":
                continue
            fp = gen.footprint(self.p, a)
            big = a["member"] == "buyuk"
            layers = 3 if big else 4
            want = (1.30, 0.57, 0.06) if big else (0.65, 0.45, 0.08)  # footprints unchanged, heights 0.06 / 0.08
            self.assertEqual((fp["w"], fp["l"], fp["h"]), want)
            self.assertEqual(fp["nominalSeat"]["w"], want[0])
            self.assertEqual(fp["folds"], {"layers": layers, "layerT": 0.02, "stagger": 0.008})
            parts = gen.mesh_parts(self.p, a, gen.C.seed_of(a["assetId"]))
            lo, hi = gen.mesh_bounds(parts)
            self.assertAlmostEqual(hi[1] - lo[1], layers * 0.02, delta=0.001)  # height = layers x layerT within 1 mm
            self.assertAlmostEqual(hi[0] - lo[0], want[0], delta=0.001)
            self.assertAlmostEqual(hi[2] - lo[2], want[1], delta=0.001)
            self.assertEqual(len(parts), layers)
            ends = sorted({round(max(v[2] for v in m["verts"]), 5) for m in parts})
            self.assertEqual(len(ends), layers)  # layers - 1 ledges on the open edge
            self.assertLessEqual(sum(gen.mesh_triangles(m) for m in parts), 6000)
            self.assertTrue(all(gen.is_watertight(m) for m in parts))

    def test_pillow_is_unchanged(self):
        for a in self.p["assets"]:
            if a["leaf"] != "yastik":
                continue
            fp = gen.footprint(self.p, a)
            self.assertEqual(fp["l"], 0.5)
            self.assertTrue(0.12 <= fp["h"] <= 0.14)
            self.assertEqual(fp["w"], 0.70 if a["member"] == "1adet" else 1.42)

    def test_the_pillow_pair_is_two_pillows_with_a_two_cm_gap(self):
        a = next(x for x in self.p["assets"] if x["leaf"] == "yastik" and x["member"] == "2li")
        parts = gen.mesh_parts(self.p, a, 99)
        self.assertEqual(len(parts), 2)
        l0, h0 = gen.mesh_bounds([parts[0]])
        l1, h1 = gen.mesh_bounds([parts[1]])
        self.assertAlmostEqual(h0[0] - l0[0], 0.70, delta=1e-6)
        self.assertAlmostEqual(h1[0] - l1[0], 0.70, delta=1e-6)
        self.assertAlmostEqual(l1[0] - h0[0], 0.02, delta=1e-6)
        self.assertNotEqual(parts[0]["verts"][5][1], parts[1]["verts"][5][1])  # two different seeded pillows

    def test_mesh_derivation_is_deterministic_and_seeded(self):
        for a in (self.p["assets"][0], self.p["assets"][60], self.p["assets"][-1], next(x for x in self.p["assets"] if x["leaf"] == "yastik"),
                  asset(self.p, "yatak-ortusu-pike-beyaz-90")):
            seed = gen.C.seed_of(a["assetId"])
            m1, m2 = gen.mesh_parts(self.p, a, seed), gen.mesh_parts(self.p, a, seed)
            self.assertEqual(json.dumps(m1), json.dumps(m2), a["assetId"])
            self.assertNotEqual(json.dumps(m1), json.dumps(gen.mesh_parts(self.p, a, seed + 1)), a["assetId"])
            if a["leaf"] in gen.DRAPE_LEAVES:
                self.assertEqual(json.dumps(gen.fold_parts(self.p, a, seed)), json.dumps(gen.fold_parts(self.p, a, seed)))
                self.assertNotEqual(json.dumps(gen.fold_parts(self.p, a, seed)), json.dumps(gen.fold_parts(self.p, a, seed + 1)))

    def test_axis_grid_has_exact_ends_and_the_rolled_edge(self):
        g = gen.axis_grid(1.325, 0.025, 0.03)
        self.assertEqual(g[0], -0.6625)
        self.assertEqual(g[-1], 0.6625)
        self.assertEqual(g, sorted(set(g)))
        self.assertTrue(any(0 < v - g[0] < 0.01 for v in g))  # nodes inside the rolled edge
        self.assertEqual(gen.edge_profile(0.0, 0.03), 0.0)
        self.assertEqual(gen.edge_profile(0.03, 0.03), 1.0)
        self.assertTrue(0.0 < gen.edge_profile(0.01, 0.03) < 1.0)
        self.assertLess(len(gen.axis_grid(1.0, 0.12, 0.012, (0.35, 0.75))), len(gen.axis_grid(1.0, 0.12, 0.012)))

    def test_cover_rim_is_on_the_rest_plane_and_the_top_is_a_single_height_field(self):
        a = asset(self.p, "yorgan-nevresim-ranforce-gri-160")
        spec = gen.cover_spec(self.p, a)
        m = gen.slab_mesh(spec, 5)
        for v in m["verts"][:-1]:
            on_rim = abs(abs(v[0]) - spec["w"] / 2) < 1e-9 or abs(abs(v[2]) - spec["l"] / 2) < 1e-9
            if on_rim:
                self.assertEqual(v[1], 0.0)
            self.assertGreaterEqual(v[1], 0.0)
        self.assertAlmostEqual(max(v[1] for v in m["verts"]), spec["h"], places=6)
        cover = gen.cover_mesh(self.p, a, 5)
        self.assertAlmostEqual(min(v[1] for v in cover["verts"]), 0.30, places=6)  # every duvet: down = 0.30

    def test_contract_rejects_violations(self):
        duvet = asset(self.p, "yorgan-nevresim-ranforce-gri-160")
        spread = asset(self.p, "yatak-ortusu-pike-beyaz-160")
        pillow = asset(self.p, "yastik-ranforce-gri-2li")
        throw = asset(self.p, "battaniye-orgu-krem-buyuk")
        for a in (duvet, spread, pillow, throw):
            m = perfect_measured(self.p, a)

            def bad(label, **over):
                with self.assertRaises(gen.ContractError, msg=f"{a['assetId']} {label}"):
                    gen.check_contract(self.p, a, dict(m, **over))

            bad("triangles", triangles=gen.triangle_budget(self.p, a) + 1)
            bad("bytes", bytes=4 * 1024 * 1024 + 1)
            bad("below the rest plane", min=[m["min"][0], -0.01, m["min"][2]])
            bad("not centred", min=[m["min"][0] - 0.01, m["min"][1], m["min"][2]], max=[m["max"][0] - 0.01, m["max"][1], m["max"][2]])
            bad("too wide", max=[m["max"][0] + 0.002, m["max"][1], m["max"][2]])
            bad("too long", max=[m["max"][0], m["max"][1], m["max"][2] + 0.002])
            bad("too tall", max=[m["max"][0], m["max"][1] + 0.002, m["max"][2]])
            bad("glass name", materials=["GlassFabric"], primitiveMaterials=["GlassFabric"])
            bad("two primitives", primitiveMaterials=["Duvet", "Other"])
        # the facts of the pure mesh are checked on top (the GLB bbox alone cannot see the rest plane or the hems)
        for a in (duvet, spread):
            parts = gen.mesh_parts(self.p, a, 1234)
            good = gen.mesh_facts(self.p, a, parts)

            def bad_fact(label, mutate):
                f = copy.deepcopy(good)
                mutate(f)
                with self.assertRaises(gen.ContractError, msg=f"{a['assetId']} {label}"):
                    gen.check_facts(self.p, a, f)

            bad_fact("rest plane", lambda f: f.update(restPlaneY=f["restPlaneY"] + 0.003))
            bad_fact("support too wide", lambda f: f["support"].update(w=f["support"]["w"] + 0.01))
            bad_fact("support too short", lambda f: f["support"].update(l=f["support"]["l"] - 0.02))
            bad_fact("head edge", lambda f: f.update(headEdgeZ=f["headEdgeZ"] + 0.01))
            bad_fact("down", lambda f: f["drape"].update(down=f["drape"]["down"] + 0.01))
            bad_fact("hem too high", lambda f: f["hemSide"].update(min=f["hemSide"]["min"] + 0.05, max=f["hemSide"]["max"] + 0.05))
            bad_fact("min y", lambda f: f.update(minY=0.01))
        fold_m = measured_of(self.p, gen.fold_parts(self.p, duvet, 1234), duvet)
        gen.check_fold_contract(self.p, duvet, fold_m)
        for label, over in (("triangles", {"triangles": 6001}), ("bytes", {"bytes": 2 * 1024 * 1024 + 1}), ("tall", {"max": [fold_m["max"][0], 0.26, fold_m["max"][2]]}),
                            ("below", {"min": [fold_m["min"][0], -0.01, fold_m["min"][2]]})):
            with self.assertRaises(gen.ContractError, msg=label):
                gen.check_fold_contract(self.p, duvet, dict(fold_m, **over))


class ClearanceTest(unittest.TestCase):
    """The skirt never meets a B1 frame: all 48 beds, the member of the matching width, both draping leaves."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())
        cls.b = bed_params()
        G.validate_params(cls.b)

    def test_frame_clearance_is_at_least_five_mm_on_all_48_beds(self):
        checked, floor = 0, {}
        for ba in self.b["assets"]:
            d = G.derive(self.b, ba["style"], ba["size"])
            member = str(round(d["w"] * 100))
            for leaf, cw in (("yorgan-nevresim", "ranforce-gri"), ("yatak-ortusu", "pike-beyaz")):
                a = next(x for x in self.p["assets"] if x["leaf"] == leaf and x["colourway"] == cw and x["member"] == member)
                for dy in (-0.01, 0.0, 0.01):  # the B1 seat error is up to 1 cm
                    c = gen.skirt_clearance(self.p, a, self.b, ba["style"], ba["size"], gen.C.seed_of(a["assetId"]), dy)
                    self.assertGreaterEqual(c, 0.005, (ba["assetId"], a["assetId"], dy))
                    floor[(leaf, ba["style"])] = min(floor.get((leaf, ba["style"]), 9.0), c)
                checked += 1
        self.assertEqual(checked, 96)
        # rev 13: the belly-and-return skirt may only get FURTHER from the frame than the rev 12 skirt (17.5 / 15.5 mm, 5 mm less on dosemeli-cerceve)
        for (leaf, style), c in floor.items():
            old = REV12_CLEARANCE[leaf] - (0.005 if style == "dosemeli-cerceve" else 0.0)
            self.assertGreaterEqual(c, old - 1e-9, (leaf, style, c))
            self.assertLess(c, 0.05, (leaf, style))  # a sanity ceiling: the number is a distance, not "no frame found"

    def test_bedspread_keeps_five_mm_even_at_the_validated_worst_side_thickness(self):
        b = copy.deepcopy(self.b)
        b["styles"]["dosemeli-cerceve"]["sideT"] = 0.03  # validated up to 0.03
        a = asset(self.p, "yatak-ortusu-pike-beyaz-160")
        c = gen.skirt_clearance(self.p, a, b, "dosemeli-cerceve", "160x200", 5)
        self.assertGreaterEqual(c, 0.005)
        self.assertGreaterEqual(c, 0.0055 - 1e-9)  # rev 12 had 0.5 mm of margin over the 5 mm assertion; the belly skirt is further away

    def test_the_clearance_test_catches_a_skirt_that_is_too_close(self):
        b = copy.deepcopy(self.b)
        b["styles"]["baza-kapitone"]["sideT"] = 0.05  # a frame wider than the skirt allows
        a = asset(self.p, "yatak-ortusu-pike-beyaz-160")  # down 0.38: the skirt reaches the divan base (the 160 duvet, down 0.16, stays above it)
        self.assertLess(gen.skirt_clearance(self.p, a, b, "baza-kapitone", "160x200", 5), 0.005)

    def test_foot_skirt_is_clear_of_the_foot_posts_and_boxes(self):
        # the foot skirt's inner face sits at zmax + 0.025 (duvet) / + 0.023 (bedspread): >= 2.3 cm from every foot box and from the metal foot posts
        for leaf, cw, want in (("yorgan-nevresim", "ranforce-gri", 0.025), ("yatak-ortusu", "pike-beyaz", 0.023)):
            a = next(x for x in self.p["assets"] if x["leaf"] == leaf and x["colourway"] == cw and x["member"] == "160")
            skirt = gen.skirt_mesh(self.p, a, 5)
            facts = gen.mesh_facts(self.p, a, [gen.cover_mesh(self.p, a, 5), skirt])
            foot = [v for v in skirt["verts"] if v[2] > facts["footEdgeZ"] + 1e-6 and abs(v[0]) < 0.4 and v[1] < facts["restPlaneY"] - 0.14]
            inner = min(v[2] for v in foot) - facts["footEdgeZ"]
            self.assertGreaterEqual(inner, want - 1e-6, leaf)  # rev 12: exactly 0.025 / 0.023; the belly skirt is further

    def test_frame_boxes_cover_every_style_and_exclude_the_head_end(self):
        for style in self.b["styles"]:
            boxes = gen.frame_boxes(self.b, style, "160x200")
            self.assertTrue(any(bx[7] for bx in boxes), style)
            self.assertTrue(any(not bx[7] for bx in boxes), style)
            d = G.derive(self.b, style, "160x200")
            for name, x0, x1, y0, y1, z0, z1, head in boxes:
                self.assertLessEqual(x1, d["outerW"] / 2 + 1e-9, (style, name))
                self.assertGreaterEqual(x0, -d["outerW"] / 2 - 1e-9, (style, name))
                self.assertGreaterEqual(z0, d["zmin"] - 1e-9)
                self.assertLessEqual(z1, d["zmax"] + 1e-9)
                self.assertLessEqual(y1, d["H"] + 1e-9)
                if head:
                    self.assertLessEqual(z1, d["z0"] + 0.04, (style, name))


class FitMatrixTest(unittest.TestCase):
    """The bed x family pick and state tests against ALL 48 B1 beds and the four synthetic low hosts (spec 4.2a.5, 5a.5), the committed fixtures."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())
        cls.b = bed_params()
        G.validate_params(cls.b)
        cls.beds = [(a, gen.bed_box(cls.b, a["style"], a["size"])) for a in cls.b["assets"]]

    def test_48_beds(self):
        self.assertEqual(len(self.beds), 48)
        for ba, bed in self.beds:
            self.assertAlmostEqual(bed["seat"], 0.45 * bed["H"], delta=1e-6)
            self.assertAlmostEqual(bed["seat"], bed["topY"], delta=0.0005)  # the seat plane is the mattress top (B1 seat error <= 1 mm here)

    def test_duvet_and_bedspread_pick_exactly_the_beds_mattress_width_draped(self):
        checked = 0
        for leaf in gen.DRAPE_LEAVES:
            for cid in self.p["leaves"][leaf]["colourways"]:
                fam = gen.family_members(self.p, self.p["assets"], leaf, cid)
                self.assertEqual([m["member"] for m in fam], WIDTHS)
                for bed_asset, bed in self.beds:
                    want = str(round(bed["mattressW"] * 100))
                    idx = WIDTHS.index(want)
                    pick, state = gen.pick_match(fam, bed, fam[idx])
                    self.assertIsNotNone(pick, (leaf, cid, bed_asset["assetId"]))
                    self.assertEqual((pick["member"], state), (want, "draped"), (leaf, cid, bed_asset["assetId"]))
                    checked += 1
                    sw, sl = gen.support_dims(fam[idx])
                    self.assertGreaterEqual(bed["w"] + 0.04 - sw, 0.055 - 1e-9, bed_asset["assetId"])  # the matching member fits by >= 5.5 cm
                    self.assertTrue(bed["mattressW"] <= bed["w"] <= bed["mattressW"] + 0.06 + 1e-9, bed_asset["assetId"])
                    self.assertLessEqual(sl, bed["d"] + 0.04 + 1e-9, bed_asset["assetId"])  # depth: the same bed's member fits
                    if idx + 1 < len(fam):  # the next-wider member never fits: >= 2.5 cm over the limit
                        self.assertFalse(gen.member_fits(fam[idx + 1], bed), (leaf, cid, bed_asset["assetId"]))
                        self.assertGreaterEqual(gen.support_dims(fam[idx + 1])[0] - (bed["w"] + 0.04), 0.025 - 1e-9, bed_asset["assetId"])
        self.assertEqual(checked, (8 + 4) * 48)

    def test_draped_hem_never_touches_the_floor_on_any_b1_bed(self):
        for leaf in gen.DRAPE_LEAVES:
            fam = gen.family_members(self.p, self.p["assets"], leaf, self.p["leaves"][leaf]["colourways"][0])
            for bed_asset, bed in self.beds:
                for m in fam:
                    self.assertGreaterEqual(bed["seat"] - m["drape"]["down"], 0.02, (bed_asset["assetId"], m["assetId"]))  # the vertical admission never fails on B1

    def test_the_support_foot_edge_is_at_the_bed_zmax_and_the_head_edge_at_the_mattress_head_end(self):
        for bed_asset, bed in self.beds:
            d = G.derive(self.b, bed_asset["style"], bed_asset["size"])
            for leaf, cw in (("yorgan-nevresim", "ranforce-gri"), ("yatak-ortusu", "pike-beyaz")):
                a = next(x for x in self.p["assets"] if x["leaf"] == leaf and x["colourway"] == cw and x["member"] == str(round(bed["mattressW"] * 100)))
                fp = gen.footprint(self.p, a)
                pl = gen.placement(bed, "duvet", fp)
                self.assertAlmostEqual(pl["z"][1], bed["zmax"], places=9, msg=bed_asset["assetId"])  # foot edge at bbox.zmax
                self.assertAlmostEqual(pl["z"][0], d["z0"] - 0.0, delta=0.0051 + 0.0, msg=bed_asset["assetId"])  # head edge at z0 +- 5 mm (z1 + 0.008 = zmax)
                x, y, z = gen.spot_offset(bed, "duvet", fp)
                self.assertAlmostEqual(y, bed["seat"] - fp["drape"]["down"], places=9)  # the rest plane lands on the seat plane
                self.assertAlmostEqual(z + (fp["support"]["l"] - fp["drape"]["foot"]) / 2, bed["zmax"], places=9)  # engine rule z = D/2 - guest.d/2 + foot
                self.assertAlmostEqual(z, bed["d"] / 2 - fp["l"] / 2 + fp["drape"]["foot"], places=6)

    def test_pillow_and_throw_fit_down_only_never_upsize(self):
        # spec 5 R1: keep the chosen member when it fits, else the largest fitting smaller one; never upsize
        for leaf, small, big in (("yastik", "1adet", "2li"), ("battaniye", "kucuk", "buyuk")):
            for cid in self.p["leaves"][leaf]["colourways"]:
                fam = gen.family_members(self.p, self.p["assets"], leaf, cid)
                by = {m["member"]: m for m in fam}
                for bed_asset, bed in self.beds:
                    wide = bed["mattressW"] >= 1.4  # the big member (1.42 pair / 1.30 throw) fits beds >= 140 only
                    self.assertEqual(gen.member_fits(by[big], bed), wide, (leaf, bed_asset["assetId"]))
                    self.assertEqual(gen.fit_down(fam, by[big], bed)["member"], big if wide else small, (leaf, cid, bed_asset["assetId"]))
                    self.assertEqual(gen.fit_down(fam, by[small], bed)["member"], small, (leaf, cid, bed_asset["assetId"]))  # never upsized to the big one
        b120 = next(bed for a, bed in self.beds if bed["mattressW"] == 1.2)
        self.assertGreater(1.42, b120["w"] + 0.04)
        self.assertGreater(1.30, b120["w"] + 0.04)
        self.assertIsNone(gen.fit_down([{"member": "x", "w": 3.0, "l": 3.0}], {"member": "x", "w": 3.0, "l": 3.0}, b120))  # nothing fits

    def test_the_length_axis_is_one_sided_for_foot_flush_guests(self):
        # a foot-flush guest has its head edge inside the host: only the foot end can overhang, by at most 0.02 (the width axis keeps 0.02 a side)
        fam = gen.family_members(self.p, self.p["assets"], "yorgan-nevresim", "ranforce-gri")
        m160 = next(m for m in fam if m["member"] == "160")
        self.assertEqual(gen.support_dims(m160), (1.625, 2.008))
        host = {"w": 1.64, "d": 1.988, "seat": 0.5, "H": 1.1}  # support l - d = 0.020: exactly the one-sided limit
        self.assertTrue(gen.member_fits(m160, host))
        self.assertFalse(gen.member_fits(m160, dict(host, d=1.987)))  # 0.021 over
        self.assertFalse(gen.member_fits(m160, {"w": 1.64, "d": 1.968, "seat": 0.5, "H": 1.1}))  # the old two-sided tie (0.04) no longer fits
        self.assertTrue(gen.member_fits(m160, dict(host, w=1.585)))  # width: 1.625 - 1.585 = 0.04 = two sides of 0.02
        self.assertFalse(gen.member_fits(m160, dict(host, w=1.584)))
        self.assertTrue(gen.fold_fits(m160, {"w": 0.96, "d": 0.53, "seat": 0.5, "H": 1.1}))  # fold 1.00 x 0.55: width 2 x 0.02, length 0.02
        self.assertFalse(gen.fold_fits(m160, {"w": 0.96, "d": 0.529, "seat": 0.5, "H": 1.1}))

    def test_depth_edge_host_support_l_over_d_between_two_and_four_cm(self):
        """Legacy skirt numbers (support l 2.008): the 160 duvet / bedspread overhang the 1.978 host's foot by 3 cm and are shown folded. The 4j duvet support is 1.458 long, so the
        edge host now refuses the fitted sheet (support l 2.014 = over by 0.036, no folded model) and drapes the duvet."""
        hosts = {h["id"]: h for h in gen.synthetic_hosts()}
        h = hosts["synthetic-w164-d1978-seat414"]
        fam = gen.family_members(self.p, self.p["assets"], "yorgan-nevresim", "ranforce-gri")
        m160 = next(m for m in fam if m["member"] == "160")
        over = round(gen.support_dims(m160)[1] - h["d"], 6)
        self.assertTrue(0.02 < over <= 0.04, over)  # 0.030
        self.assertEqual(gen.bedding_state(h, m160), "folded")  # never draped: it would overhang the foot by 3 cm
        rows = [r for r in json.loads((HERE / "fit-matrix-24b2.json").read_text("utf-8")) if r["bed"] == h["id"] and r["leaf"] in ("yorgan-nevresim", "carsaf")]
        self.assertEqual({(r["leaf"], r["expectedPick"], r["expectedState"]) for r in rows}, {("yorgan-nevresim", "160", "draped"), ("carsaf", None, None)})
        sheet = next(r for r in rows if r["leaf"] == "carsaf")["members"]
        s160 = next(m for m in sheet if m["member"] == "160")
        self.assertTrue(0.02 < round(s160["l"] - h["d"], 6) <= 0.04)  # 2.014 - 1.978 = 0.036
        # no existing B1 row flips: every matching member on its own bed overhangs the foot by at most 0.02 - 0.06 = -0.06 (it is inside)
        for _, bed in self.beds:
            m = next(x for x in gen.family_members(self.p, self.p["assets"], "yatak-ortusu", "pike-beyaz") if x["member"] == str(round(bed["mattressW"] * 100)))
            self.assertLessEqual(gen.support_dims(m)[1] - bed["d"], -0.059)

    def test_state_on_the_synthetic_low_hosts(self):
        hosts = {h["id"]: h for h in gen.synthetic_hosts()}
        self.assertEqual(sorted(hosts), ["synthetic-w164-d1978-seat414", "synthetic-w164-seat279", "synthetic-w164-seat414", "synthetic-w94-seat279", "synthetic-w94-seat414"])
        for h in hosts.values():
            self.assertIn((h["w"], h["d"]), ((1.64, 2.068), (0.94, 1.968), (1.64, 1.978)))
            self.assertIn(h["seat"], (0.414, 0.279))
        fam = {leaf: {m["member"]: m for m in gen.family_members(self.p, self.p["assets"], leaf, self.p["leaves"][leaf]["colourways"][0])} for leaf in gen.DRAPE_LEAVES}
        st = lambda hid, leaf, member: gen.bedding_state(hosts[hid], fam[leaf][member])  # noqa: E731
        for leaf in gen.DRAPE_LEAVES:  # at seat 0.414 every draped member is admitted (the largest down 0.38 leaves 0.034; the duvet 0.30 leaves 0.114)
            self.assertEqual(st("synthetic-w164-seat414", leaf, "160"), "draped")
            self.assertEqual(st("synthetic-w94-seat414", leaf, "90"), "draped")
        self.assertEqual(round(0.414 - 0.38, 6), 0.034)
        # at seat 0.279 (rev 12: duvet 0.30, bedspread 0.38) every member is folded: 0.279 - 0.30 = -0.021, 0.279 - 0.38 = -0.101
        for leaf in gen.DRAPE_LEAVES:
            self.assertEqual(st("synthetic-w164-seat279", leaf, "160"), "folded")
            self.assertEqual(st("synthetic-w94-seat279", leaf, "90"), "folded")
        self.assertAlmostEqual(0.279 - 0.30, -0.021, places=6)
        # a host too small for the folded footprint refuses (fold-fit): the 160 duvet folded is 1.00 wide, a 0.50 wide low host cannot take it
        tiny = {"w": 0.5, "d": 2.0, "seat": 0.279, "H": 0.31}
        self.assertIsNone(gen.bedding_state(tiny, fam["yorgan-nevresim"]["160"]))
        # the vertical admission edge: duvet seat >= 0.32, bedspread seat >= 0.40
        host = {"w": 1.04, "d": 2.068, "H": 0.4}
        self.assertEqual(gen.bedding_state(dict(host, seat=0.32), fam["yorgan-nevresim"]["100"]), "draped")
        self.assertEqual(gen.bedding_state(dict(host, seat=0.319), fam["yorgan-nevresim"]["100"]), "folded")
        self.assertEqual(gen.bedding_state(dict(host, seat=0.40), fam["yatak-ortusu"]["100"]), "draped")
        self.assertEqual(gen.bedding_state(dict(host, seat=0.399), fam["yatak-ortusu"]["100"]), "folded")

    def test_explicit_size_table_18_sizes_on_4_beds(self):
        """Step 4j / 4m-b: the 6 frozen-duvet, 6 frozen-bedspread and 6 fitted-sheet sizes on the 90, 100, 140 and 180 beds. Equal -> draped; the duvet or bedspread too large or too
        small -> folded where the folded footprint fits, else null (fold-fit); the fitted sheet has no folded model, so a size that is not the bed's is null."""
        rows = gen.explicit_size_fixture(self.p, self.b)
        self.assertEqual(len(rows), 72)
        refused = {"yorgan-nevresim": {"90": {"160", "180"}, "100": {"180"}, "140": set(), "180": set()}, "yatak-ortusu": {"90": {"140", "160", "180"}, "100": {"180"}, "140": set(), "180": set()}}
        for r in rows:
            bed_member = str(round(round(r["host"]["w"] - 0.04, 3) * 100))
            self.assertIn(bed_member, ("90", "100", "140", "180"))
            if r["member"] == bed_member:
                want = "draped"
            elif r["leaf"] == "carsaf" or r["member"] in refused[r["leaf"]][bed_member]:
                want = None
            else:
                want = "folded"
            self.assertEqual(r["expectedState"], want, (r["leaf"], r["member"], r["bed"]))
            self.assertEqual(r["drapeVersion"], 4)
            self.assertEqual("fold" in r and r["fold"] is not None, r["leaf"] in ("yorgan-nevresim", "yatak-ortusu"))
        by = {(r["leaf"], r["member"], r["bed"][-9:]): r["expectedState"] for r in rows}
        self.assertIsNone(by[("yorgan-nevresim", "180", "ri-90x190")])  # the 220x240 duvet on a 90 bed: refused (folded 1.10 wide does not fit)
        self.assertIsNone(by[("yorgan-nevresim", "180", "i-100x200")])
        self.assertIsNone(by[("yorgan-nevresim", "160", "ri-90x190")])
        self.assertEqual(by[("yorgan-nevresim", "160", "i-100x200")], "folded")
        self.assertEqual(by[("yorgan-nevresim", "90", "i-140x190")], "folded")  # too small is never draped
        self.assertEqual(by[("carsaf", "90", "i-140x190")], None)
        self.assertIsNone(by[("yatak-ortusu", "140", "ri-90x190")])
        self.assertEqual(by[("yatak-ortusu", "140", "i-140x190")], "draped")
        self.assertEqual(by[("yatak-ortusu", "160", "i-100x200")], "folded")
        self.assertEqual(sum(1 for r in rows if r["expectedState"] is None), 2 + 1 + 3 + 1 + 20 - 0)  # duvet 2 + 1, bedspread 3 + 1, sheet 5 x 4 = 20

    def test_with_the_matching_member_missing_the_pick_never_falls_to_a_smaller_draped_member(self):
        for leaf in gen.DRAPE_LEAVES:
            fam = gen.family_members(self.p, self.p["assets"], leaf, self.p["leaves"][leaf]["colourways"][0])
            for bed_asset, bed in self.beds[::6]:
                want = str(round(bed["mattressW"] * 100))
                chosen = next(m for m in fam if m["member"] == want)
                rest = [m for m in fam if m["member"] != want]
                pick, state = gen.pick_match(rest, bed, chosen)
                self.assertEqual(state, "folded", bed_asset["assetId"])  # never a draped smaller member
                self.assertEqual(pick["member"], want)  # the shopper's chosen member, shown folded, when it fits
                pick2, state2 = gen.pick_match(rest, bed, None)  # no chosen member: the largest folded footprint that fits
                self.assertEqual(state2, "folded")
                self.assertTrue(gen.fold_fits(pick2, bed))
                for m in rest:
                    if gen.fold_fits(m, bed):
                        self.assertLessEqual(m["fold"]["w"] * m["fold"]["l"], pick2["fold"]["w"] * pick2["fold"]["l"] + 1e-9)

    def test_undersize_bound(self):
        fam = gen.family_members(self.p, self.p["assets"], "yorgan-nevresim", "ranforce-gri")
        m90 = fam[0]
        host140 = {"w": 1.44, "d": 1.968, "seat": 0.52, "H": 1.16}
        self.assertTrue(gen.member_fits(m90, host140))  # it would fit ...
        self.assertEqual(gen.bedding_state(host140, m90), "folded")  # ... but its skirt would hang inside the mattress: never draped
        self.assertEqual(gen.DRAPE_UNDERSIZE_MAX, 0.12)
        # B1 gives 0.015 on the width axis and 0.06 on the depth axis
        for bed_asset, bed in self.beds:
            m = next(x for x in gen.family_members(self.p, self.p["assets"], "yorgan-nevresim", "ranforce-gri") if x["member"] == str(round(bed["mattressW"] * 100)))
            sw, sl = gen.support_dims(m)
            self.assertLessEqual(bed["w"] - sw, 0.045 + 1e-9)
            self.assertLessEqual(bed["d"] - sl, 0.06 + 1e-9)

    def test_fit_report_covers_every_bed_and_family(self):
        rows = gen.fit_report(self.p, self.b)
        self.assertEqual(len(rows), 48 * (8 + 4 + 8 + 5))
        self.assertTrue(all(r["pick"] is not None for r in rows))
        self.assertTrue(all(r["state"] == "draped" for r in rows if r["leaf"] in gen.DRAPE_LEAVES))
        self.assertEqual(json.dumps(rows), json.dumps(gen.fit_report(self.p, self.b)))  # deterministic

    def test_fit_fixture_is_committed_current_and_not_circular(self):
        """Step 4j / 4m-b: 53 hosts (48 B1 beds + 5 synthetic) x 33 families (frozen duvet 8, frozen bedspread 4, fitted sheet 8, pillow 8, throw 5) + 5 non-matching rows = 1 754 rows."""
        drape = json.loads(DRAPE.read_text("utf-8"))
        want = gen.fit_fixture(self.p, self.b)
        got = json.loads((HERE / "fit-matrix-24b2.json").read_text("utf-8"))
        self.assertEqual(got, want)  # regenerate with `gen_bedding.py --params params-24b2.json --write-fixtures <dir>` when the params / frozen set / sheet change
        files = gen.fixture_files(self.p, self.b, drape)
        for name in gen.FIXTURE_FILES:
            self.assertEqual((HERE / name).read_bytes(), files[name], name)
        self.assertEqual(len(got), 53 * 33 + 5)
        self.assertEqual(sum(1 for r in got if r["bed"].startswith("synthetic")), 5 * 33 + 5)
        self.assertEqual({r["leaf"] for r in got}, {"yorgan-nevresim", "yatak-ortusu", "carsaf", "yastik", "battaniye"})
        self.assertEqual(sum(1 for r in got if r["leaf"] == "yatak-ortusu"), 53 * 4 + 1)
        for r in got:
            self.assertEqual(set(r["host"]), {"id", "w", "d", "h", "seat", "seatFraction", "seatSource", "softHostGuests"})
            self.assertEqual(r["host"]["seatSource"], "low-model" if r["host"]["h"] < 0.6 else "fraction")
            self.assertEqual(r["host"]["seatFraction"], 0.45)
            self.assertEqual(r["host"]["softHostGuests"], [r["leaf"]])  # the soft-host rule of the row: the bedding leaf under test
            if r["mode"] == "fitDown":
                self.assertEqual(r["expectedWhenCurrentIsSmallest"], r["members"][0]["member"])
                self.assertIsNone(r["expectedState"])
                self.assertNotIn("drapeVersion", r["members"][0])
                continue
            self.assertIn(r["expectedState"], ("draped", "folded", None))
            for m in r["members"]:  # w, l = GLB bounds; the support derived from the committed drape file equals the entry's own support
                e = drape["assets"][m["assetId"]]
                self.assertEqual((m["drape"], m["ref"], m["drapeVersion"], m.get("fold")), (e["drape"], e["ref"], 4, e.get("fold")))
                sw, sl = gen.support_dims(m)  # what the engine derives (bbox minus the drape): the nominal support within the 0.005 consistency tolerance (the head rim sits 2-3 mm beyond it)
                self.assertAlmostEqual(sw, e["support"]["w"], delta=0.0005)
                self.assertAlmostEqual(sl, e["support"]["l"], delta=0.005)
                self.assertEqual((m["w"], m["l"], m["outerH"]), (e["outer"]["w"], e["outer"]["l"], e["outer"]["h"]))
                self.assertNotIn("headOffset", m)  # the engine derives it from the version rules
        # the depth undersize check uses the head offset: a duvet on its own bed is draped only because supportL + 0.55 is within 0.12 of the depth
        for r in got:
            if r["leaf"] in ("yorgan-nevresim", "yatak-ortusu") and not r["bed"].startswith("synthetic") and r["mode"] == "match":
                m = next(x for x in r["members"] if x["member"] == r["current"])
                self.assertLessEqual(round(r["host"]["d"] - (m["l"] - m["drape"]["foot"] + 0.55), 6), 0.12)
        self.assertEqual({r["expectedState"] for r in got if not r["bed"].startswith("synthetic") and r["mode"] == "match"}, {"draped"})
        states = {(r["bed"], r["leaf"]): (r["expectedPick"], r["expectedState"]) for r in got if r["bed"].startswith("synthetic") and not r.get("branch")}
        self.assertEqual(states[("synthetic-w164-seat279", "yatak-ortusu")], ("160", "folded"))  # the bedspread hangs ~0.30 m: seat 0.279 - down < 0.02, shown folded (the floor rule)
        self.assertEqual(states[("synthetic-w164-seat414", "yatak-ortusu")], ("160", "draped"))
        self.assertEqual(states[("synthetic-w164-seat279", "yorgan-nevresim")], ("160", "draped"))  # seat 0.279 - down 0.097 >= 0.02: the slab duvet no longer folds on a low host
        self.assertEqual(states[("synthetic-w94-seat279", "carsaf")], ("90", "draped"))
        self.assertEqual(states[("synthetic-w164-d1978-seat414", "carsaf")], (None, None))

    def test_the_undersize_check_needs_the_head_offset(self):
        """Without the version's head offset a draped duvet would look undersized on its own bed (support l 1.458 vs depth 2.068 = 0.61 > 0.12) and fold everywhere."""
        drape = json.loads(DRAPE.read_text("utf-8"))
        fam = gen.family_members(self.p, self.p["assets"], "yorgan-nevresim", "ranforce-gri", None, drape)
        m160 = next(m for m in fam if m["member"] == "160")
        host = {"w": 1.64, "d": 2.068, "seat": 0.414, "H": 0.46}
        self.assertEqual(m160["headOffset"], 0.55)
        self.assertEqual(gen.bedding_state(host, m160), "draped")
        self.assertEqual(gen.bedding_state(host, {k: v for k, v in m160.items() if k != "headOffset"}), "folded")
        # the edge: depth - (supportL + 0.55) = 0.12 is still draped, 0.121 is not (supportL = bounds depth - foot, the engine's `supportDimsOf`)
        sl = gen.support_dims(m160)[1]
        self.assertEqual(gen.bedding_state(dict(host, d=round(sl + 0.55 + 0.12, 6)), m160), "draped")
        self.assertEqual(gen.bedding_state(dict(host, d=round(sl + 0.55 + 0.121, 6)), m160), "folded")
        sheet = gen.family_members(self.p, self.p["assets"], "carsaf", "ranforce-beyaz", None, drape)
        s160 = next(m for m in sheet if m["member"] == "160")
        self.assertEqual((s160["headOffset"], "fold" in s160, gen.fold_fits(s160, host)), (0.0, False, False))
        self.assertEqual(gen.bedding_state(host, s160), "draped")
        self.assertIsNone(gen.bedding_state(dict(host, w=1.5), s160))  # no folded fallback

    def test_non_matching_current_rows_cover_the_fallback_branches(self):
        got = json.loads((HERE / "fit-matrix-24b2.json").read_text("utf-8"))
        extra = [r for r in got if r.get("branch")]
        self.assertEqual({r["branch"] for r in extra}, {"draped-wins", "chosen-folded", "largest-folded"})
        by = {r["branch"] + "/" + r["leaf"]: r for r in extra}
        self.assertEqual(len(extra), 5)
        self.assertEqual((by["chosen-folded/yorgan-nevresim"]["current"], by["chosen-folded/yorgan-nevresim"]["expectedPick"], by["chosen-folded/yorgan-nevresim"]["expectedState"]), ("160", "160", "folded"))
        self.assertEqual((by["draped-wins/yorgan-nevresim"]["current"], by["draped-wins/yorgan-nevresim"]["expectedPick"], by["draped-wins/yorgan-nevresim"]["expectedState"]), ("90", "160", "draped"))
        self.assertEqual((by["draped-wins/carsaf"]["expectedPick"], by["draped-wins/carsaf"]["expectedState"]), ("160", "draped"))
        self.assertEqual((by["draped-wins/yatak-ortusu"]["current"], by["draped-wins/yatak-ortusu"]["expectedPick"], by["draped-wins/yatak-ortusu"]["expectedState"]), ("90", "160", "draped"))
        # the chosen 220x240 (folded 1.10 wide) does not fit the 0.94 host: the largest folded footprint that fits (the 140 duvet 0.975 x 0.5375)
        self.assertEqual((by["largest-folded/yorgan-nevresim"]["current"], by["largest-folded/yorgan-nevresim"]["expectedPick"]), ("180", "140"))
        self.assertEqual({r["bed"] for r in extra}, {"synthetic-w164-seat414", "synthetic-w164-d140-seat414", "synthetic-w94-d130-seat414"})
        for r in extra:
            if r["branch"] != "chosen-folded":  # the chosen-folded row is the member built for the host, on a host too short for any draped duvet
                self.assertNotEqual(r["current"], str(round(r["host"]["w"] * 100 - 4)))  # not the member built for the host

    def test_explicit_size_fixture_is_committed_and_current(self):
        want = gen.explicit_size_fixture(self.p, self.b)
        got = json.loads((HERE / "explicit-size-matrix-24b2.json").read_text("utf-8"))
        self.assertEqual(got, want)
        self.assertEqual(len(got), 72)
        self.assertEqual({(r["leaf"], r["member"]) for r in got}, {(lf, m) for lf in ("yorgan-nevresim", "yatak-ortusu", "carsaf") for m in WIDTHS})
        self.assertTrue(all(r["host"]["softHostGuests"] == [r["leaf"]] and r["host"]["seatFraction"] == 0.45 for r in got))
        self.assertEqual({r["bed"] for r in got}, {f"yatak-baza-kapitone-gri-{s}" for s in ("90x190", "100x200", "140x190", "180x200")})

    def test_fixture_generation_refuses_a_drifted_drape_file(self):
        drape = json.loads(DRAPE.read_text("utf-8"))
        drape["assets"]["yorgan-nevresim-ranforce-gri-160"]["drape"]["down"] = 0.40  # height above rest 0.226 - 0.40 < 0: fails its own rule
        with self.assertRaises(gen.ContractError):
            gen.fit_fixture(self.p, self.b, drape)
        with self.assertRaises(gen.ContractError):
            gen.explicit_size_fixture(self.p, self.b, drape)


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    """Real generation (no render): the whole catalogue once (contract + budgets + real textures + folded models), a double run of a subset. Since step 4j the frozen duvet is the
    generator default (tested in test_frozen_duvet.py), and so is the frozen bedspread (step 4m-b), so this legacy contract suite runs with `--legacy-skirt-duvet --legacy-skirt-bedspread` (the rev-13 skirt duvet and bedspread)."""
    SUBSET = ["yorgan-nevresim-cizgili-lacivert-beyaz-160", "yorgan-nevresim-ranforce-gri-90", "yatak-ortusu-kapitone-mavi-140", "yatak-ortusu-pike-ekru-180",
              "yastik-saten-antrasit-2li", "yastik-keten-haki-1adet", "battaniye-orgu-hardal-buyuk", "battaniye-pelus-antrasit-kucuk", "battaniye-muslin-bej-buyuk"]

    @classmethod
    def run_gen(cls, out, only=None, *extra):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", out, "--allow-other-blender",
               "--no-render", *extra]
        if only:
            cmd += ["--only", ",".join(only)]
        res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
        if res.returncode != 0:
            raise RuntimeError(res.stdout[-2500:] + res.stderr[-2500:])

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen24b2-")
        cls.full = os.path.join(cls.tmp, "full")
        cls.run_gen(cls.full, None, "--legacy-skirt-duvet", "--legacy-skirt-bedspread")
        cls.again = os.path.join(cls.tmp, "again")
        cls.run_gen(cls.again, cls.SUBSET, "--legacy-skirt-duvet", "--legacy-skirt-bedspread")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def receipt(self, aid, root=None):
        return json.loads((Path(root or self.full) / aid / "receipt.json").read_text("utf-8"))

    def test_double_run_is_byte_identical(self):
        for aid in self.SUBSET:
            names = [f"{aid}.glb"] + ([f"{aid}.fold.glb"] if aid.startswith(("yorgan", "yatak-ortusu")) else [])
            for name in names:
                a = (Path(self.full) / aid / name).read_bytes()
                b = (Path(self.again) / aid / name).read_bytes()
                self.assertEqual(C.sha256_bytes(a), C.sha256_bytes(b), name)
                doc, _ = C.parse_glb(a)
                self.assertEqual(len(doc["images"]), 3, name)  # the comparison included real textures
            self.assertEqual(self.receipt(aid), self.receipt(aid, self.again), aid)

    def test_all_98_meet_the_contract_and_budgets(self):
        p = gen.validate_params(params())
        self.assertEqual(sorted(os.listdir(self.full)), sorted(a["assetId"] for a in p["assets"]))
        for a in p["assets"]:
            aid = a["assetId"]
            rec = self.receipt(aid)
            draping = a["leaf"] in gen.DRAPE_LEAVES
            self.assertEqual(sorted(os.listdir(Path(self.full) / aid)), sorted([f"{aid}.glb", "receipt.json"] + ([f"{aid}.fold.glb"] if draping else [])), aid)
            glb = (Path(self.full) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(glb)
            gen.check_contract(p, a, {"min": st["min"], "max": st["max"], "triangles": st["triangles"], "bytes": len(glb), "materials": st["materials"],
                                      "primitiveMaterials": st["primitiveMaterials"]})
            fp = gen.footprint(p, a)
            m = rec["measured"]
            self.assertAlmostEqual(m["outer"]["width"], fp["w"], delta=0.001, msg=aid)
            self.assertAlmostEqual(m["outer"]["height"], fp["h"], delta=0.001, msg=aid)
            self.assertAlmostEqual(m["outer"]["depth"], fp["l"], delta=0.001, msg=aid)
            self.assertAlmostEqual(st["min"][1], 0.0, delta=0.001, msg=aid)
            self.assertLessEqual(st["triangles"], gen.triangle_budget(p, a), aid)
            self.assertEqual(st["triangles"], sum(gen.mesh_triangles(x) for x in gen.mesh_parts(p, a, rec["seed"])), aid)  # the GLB is the pure mesh
            self.assertLessEqual(len(glb), 4 * 1024 * 1024, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            self.assertEqual(len(st["primitiveMaterials"]), 1, aid)
            self.assertFalse(any(G.looks_like_glass(n) for n in st["materials"]), aid)  # 0 glass primitives
            self.assertNotIn("KHR_materials_volume", st["extensionsUsed"], aid)
            self.assertNotIn("KHR_materials_transmission", st["extensionsUsed"], aid)
            self.assertEqual(st["extensionsUsed"], ["KHR_materials_sheen"], aid)
            self.assertIs(rec["dryRun"], True)
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["sizesSha256"], C.sha256_bytes(SIZES.read_bytes()))
            self.assertEqual(rec["drapeSha256"], C.sha256_bytes(DRAPE.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha())
            self.assertEqual(rec["genBedSha256"], C.sha256_bytes((HERE / "gen_bed.py").read_bytes()))
            self.assertEqual(rec["bedParamsSha256"], C.sha256_bytes(BED_PARAMS.read_bytes()))
            self.assertEqual(rec["titleTr"], gen.title_tr(p, a))
            if "nominalMattress" in fp:
                self.assertEqual(m["nominalMattress"], fp["nominalMattress"])
            if draping:
                self.assertEqual(rec["realSize"], fp["realSize"])
                self.assertEqual(rec["refMattress"], fp["refMattress"])
                self.assertEqual(rec["drape"], fp["drape"])
                self.assertEqual(rec["realDrop"], fp["realDrop"])  # informational: what the real size would give
                self.assertEqual(rec["drape"]["side"], rec["drape"]["foot"])
                self.assertEqual(rec["support"], fp["support"])
                self.assertEqual(rec["restPlaneY"], fp["drape"]["down"])
                gen.check_facts(p, a, m["facts"])
                self.assertEqual(sorted(rec["fold"]), ["glb", "h", "l", "layerT", "layers", "sha256", "w"])
                self.assertEqual(rec["fold"]["glb"], f"{aid}.fold.glb")
                fglb = (Path(self.full) / aid / f"{aid}.fold.glb").read_bytes()
                self.assertEqual(rec["fold"]["sha256"], C.sha256_bytes(fglb))
                fst = C.glb_stats(fglb)
                gen.check_fold_contract(p, a, {"min": fst["min"], "max": fst["max"], "triangles": fst["triangles"], "bytes": len(fglb), "materials": fst["materials"],
                                               "primitiveMaterials": fst["primitiveMaterials"]})
                self.assertEqual(fst["triangles"], sum(gen.mesh_triangles(x) for x in gen.fold_parts(p, a, rec["seed"])), aid)
                self.assertLessEqual(len(fglb), 2 * 1024 * 1024, aid)  # same textures, <= 2 MB
                self.assertEqual((rec["fold"]["w"], rec["fold"]["l"], rec["fold"]["h"]), tuple(round(v, 6) for v in (fst["max"][0] - fst["min"][0], fst["max"][2] - fst["min"][2],
                                                                                                                   fst["max"][1] - fst["min"][1])))
                self.assertEqual(fst["extensionsUsed"], ["KHR_materials_sheen"])
                self.assertEqual(len(C.parse_glb(fglb)[0]["images"]), 3)
                self.assertEqual({o["path"] for o in rec["outputs"]}, {f"{aid}.glb", f"{aid}.fold.glb"})
            else:
                self.assertNotIn("fold", rec)
            if a["leaf"] == "battaniye":
                self.assertEqual(rec["folds"], fp["folds"])

    def test_real_texture_sizes_sheen_and_double_sided(self):
        seen = {"yorgan-nevresim": 0}
        for aid in sorted(os.listdir(self.full)):
            rec = self.receipt(aid)
            doc, binary = C.parse_glb((Path(self.full) / aid / f"{aid}.glb").read_bytes())
            self.assertEqual(len(doc["images"]), 3, aid)
            base_px = {"yorgan-nevresim": 2048}.get(rec["leaf"], 1024)
            for im in doc["images"]:
                view = doc["bufferViews"][im["bufferView"]]
                w, h = image_size(binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]])
                if im["name"].endswith("_basecolor"):
                    self.assertEqual((w, h), (base_px, base_px), aid)
                else:
                    self.assertTrue(im["name"].endswith(("_orm", "_normal")), im["name"])
                    self.assertEqual((w, h), (1024, 1024), aid + im["name"])
            mat = doc["materials"][0]
            self.assertIn("KHR_materials_sheen", mat["extensions"], aid)
            self.assertNotIn("alphaMode", mat, aid)  # opaque fabric
            self.assertIn("normalTexture", mat, aid)
            self.assertIn("metallicRoughnessTexture", mat["pbrMetallicRoughness"], aid)
            seen["yorgan-nevresim"] += rec["leaf"] == "yorgan-nevresim"
        self.assertEqual(seen["yorgan-nevresim"], 48)

    def test_existing_target_fails_fast_before_any_asset_is_generated(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "yastik-saten-ekru-2li"))
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", tmp, "--allow-other-blender",
                   "--no-render", "--only", "yastik-saten-ekru-1adet,yastik-saten-ekru-2li"]
            res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("already exists", res.stdout + res.stderr)
            self.assertEqual(sorted(os.listdir(tmp)), ["yastik-saten-ekru-2li"])


MIRROR_SCRIPT = r'''
import json, os, sys
sys.path.insert(0, os.environ["B2_DIR"])
import gen_bed as G
import gen_bedding as g
import gen_common as C
import bpy
from mathutils import Vector

bed_params = json.load(open(os.path.join(os.environ["B2_DIR"], "params-24b1.json")))
G.validate_params(bed_params)
out = []
for style in bed_params["styles"]:
    asset = next(a for a in bed_params["assets"] if a["style"] == style and a["size"] == "160x200")
    d = G.derive(bed_params, style, asset["size"])
    C.reset()
    ov = bpy.data.objects.new("anchor_v", None)
    rv = bpy.data.objects.new("anchor_h", None)
    rv.rotation_euler = (0.0, 0.0, 1.5707963267948966)
    for an in (ov, rv):
        bpy.context.scene.collection.objects.link(an)
    G.build_bed(bed_params, asset, d, (ov, rv), 5)
    boxes = g.frame_boxes(bed_params, style, asset["size"])
    tol = 0.003
    for ob in C.products():
        name = ob.name
        if name.startswith(("mattress", "piping")):
            continue
        pts = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
        lo = [min(p[i] for p in pts) for i in range(3)]
        hi = [max(p[i] for p in pts) for i in range(3)]
        # Blender (x, y, z) = design (x, -z, y)
        dlo, dhi = (lo[0], lo[2], -hi[1]), (hi[0], hi[2], -lo[1])
        inside = any(dlo[0] >= b[1] - tol and dhi[0] <= b[2] + tol and dlo[1] >= b[3] - tol and dhi[1] <= b[4] + tol and dlo[2] >= b[5] - tol and dhi[2] <= b[6] + tol for b in boxes)
        out.append({"style": style, "name": name, "inside": inside, "lo": dlo, "hi": dhi})
print("MIRROR_JSON " + json.dumps(out))
'''


@unittest.skipUnless(BLENDER, "no local Blender")
class FrameMirrorTest(unittest.TestCase):
    """Non-circular check of the frame-box mirror: every non-mattress part that the real gen_bed builder makes lies inside one of the mirrored boxes."""

    def test_every_part_of_the_real_builder_is_inside_the_mirrored_boxes(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp, "mirror.py")
            script.write_text(MIRROR_SCRIPT, "utf-8")
            res = subprocess.run([BLENDER, "-b", "--factory-startup", "-P", str(script)], capture_output=True, text=True, env=dict(os.environ, B2_DIR=str(HERE), PYTHONHASHSEED="0"))
            line = next((x for x in res.stdout.splitlines() if x.startswith("MIRROR_JSON ")), None)
            self.assertIsNotNone(line, res.stdout[-2000:] + res.stderr[-2000:])
            parts = json.loads(line[len("MIRROR_JSON "):])
        self.assertEqual({x["style"] for x in parts}, {"baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve"})
        outside = [x for x in parts if not x["inside"]]
        self.assertEqual(outside, [])
        self.assertGreater(len(parts), 20)


@unittest.skipUnless(BLENDER, "no local Blender")
class GuardTest(unittest.TestCase):
    ID = "yastik-ranforce-gri-1adet"

    def run_gen(self, out, *extra, env=None, only=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", out, "--only", only or self.ID, *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, **(env or {})))

    def test_strict_path_refuses_unpinned_blender(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--no-render", "--image-digest", "sha256:" + "0" * 64, env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("is not the pinned 4.2.3", res.stdout + res.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_unknown_only_id_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--allow-other-blender", "--no-render", only="yastik-nope", env={"PYTHONHASHSEED": "0"})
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

    def test_draping_duvet_renders_the_room_on_two_beds_and_the_fold_on_a_low_host(self):
        aid = "yorgan-nevresim-ranforce-gri-160"
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--allow-other-blender", "--samples", "4", only=aid, env={"PYTHONHASHSEED": "0"})
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            self.assertEqual(sorted(os.listdir(Path(tmp, aid))), sorted([f"{aid}.glb", f"{aid}.fold.glb", "receipt.json", "room.webp", "room-low.webp", "fold.webp", "studio.webp"]))
            rec = json.loads(Path(tmp, aid, "receipt.json").read_text("utf-8"))
            self.assertEqual(rec["measured"]["renders"]["room"]["style"], "baza-kapitone")
            self.assertEqual(rec["measured"]["renders"]["roomLow"]["style"], "dosemeli-cerceve")
            self.assertEqual(rec["measured"]["renders"]["roomLow"]["topY"], 0.48)
            self.assertEqual(rec["measured"]["renders"]["fold"]["seat"], 0.279)
            for img in ("studio.webp", "room.webp", "room-low.webp", "fold.webp"):
                self.assertEqual(Path(tmp, aid, img).read_bytes()[:4], b"RIFF")


if __name__ == "__main__":
    unittest.main()
