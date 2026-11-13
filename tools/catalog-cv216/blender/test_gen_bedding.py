"""CV2-24 B2 tests of gen_bedding.py (pillows, duvet + cover, bedspread, folded throws).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_bedding.py'      (pytest collects the same classes)

The params / mesh / contract / fit-matrix tests need no Blender (the geometry is computed in pure Python first). The generation tests run a local
Blender (env BLENDER, else /opt/homebrew/bin/blender, else `blender` on PATH) and are skipped when there is none; in CI they run in the pinned image
(`renoda/blender:4.2.3`). The fit matrix runs every duvet / bedspread / pillow / throw family against ALL 48 B1 beds of params-24b1.json.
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
SPEC = importlib.util.spec_from_file_location("gen_bedding", HERE / "gen_bedding.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
G = gen.G

PARAMS = HERE / "params-24b2.json"
BED_PARAMS = HERE / "params-24b1.json"
def find_blender():
    for cand in (os.environ.get("BLENDER"), "/opt/homebrew/bin/blender", shutil.which("blender")):
        if cand and os.path.exists(cand):
            return cand
    return None


BLENDER = find_blender()
WIDTHS = ["90", "100", "120", "140", "160", "180"]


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


def perfect_measured(p, a, seed=1234):
    """What a perfect GLB of asset `a` would measure (glTF space), from the pure mesh."""
    parts = gen.mesh_parts(p, a, seed)
    lo, hi = gen.mesh_bounds(parts)
    return {"min": [round(v, 6) for v in lo], "max": [round(v, 6) for v in hi], "triangles": sum(gen.mesh_triangles(m) for m in parts), "bytes": 700_000,
            "materials": [p["leaves"][a["leaf"]]["material"]], "primitiveMaterials": [p["leaves"][a["leaf"]]["material"]]}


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
        self.assertEqual(p["leaves"]["yorgan-nevresim"]["lengthM"], 1.32)
        self.assertEqual(p["leaves"]["yatak-ortusu"]["lengthM"], 1.9)
        self.assertEqual(p["licence"]["id"], "CC0-1.0")
        # yastik and yorgan-nevresim share the same eight colourways
        self.assertEqual(p["leaves"]["yastik"]["colourways"], p["leaves"]["yorgan-nevresim"]["colourways"])

    def test_widths_match_the_b1_bed_sizes(self):
        p, b = params(), bed_params()
        self.assertEqual([(w["w"], w["l"], w["bedSize"]) for w in p["widths"]], [(s["w"], s["l"], s["label"]) for s in b["sizes"]])

    def test_titles_are_unique_turkish_and_include_the_size(self):
        p = gen.validate_params(params())
        titles = [gen.title_tr(p, a) for a in p["assets"]]
        self.assertEqual(len(set(titles)), 98)
        self.assertIn("Ranforce Nevresim + Yorgan, Gri — Çift kişilik (160×200 yatak)", titles)
        for a, t in zip(p["assets"], titles):
            if a["leaf"] in ("yorgan-nevresim", "yatak-ortusu"):
                w = gen.width_of(p, a["member"])
                self.assertIn(f"({round(w['w'] * 100)}×{round(w['l'] * 100)} yatak)", t)

    def test_material_names_are_not_glass_words(self):
        for lv in params()["leaves"].values():
            self.assertFalse(G.looks_like_glass(lv["material"]), lv["material"])

    def test_check_params_cli_runs_without_bpy(self):
        res = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(len(out["assets"]), 98)
        self.assertEqual(out["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
        bad = subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(BED_PARAMS), "--check-params"], capture_output=True, text=True)
        self.assertEqual(bad.returncode, 2)
        self.assertIn("params_invalid", bad.stderr)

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
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(lengthM=1.4))  # the cover is pinned at 1.32 for every member
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(lengthM=2.0))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(heightM=0.08))
        bad(lambda p: p["leaves"]["yatak-ortusu"].update(heightM=0.02))
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(overhangM=0.02))  # outer W + 0.04
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(overhangM=0.005))  # outer W + 0.01
        bad(lambda p: p["leaves"]["yorgan-nevresim"].update(baseColorPx=1024))  # duvet base colour is 2048
        bad(lambda p: p["leaves"]["yastik"].update(baseColorPx=2048))
        bad(lambda p: p["leaves"]["yastik"].update(maxTriangles=5000))
        bad(lambda p: p["leaves"]["yastik"].update(heightM=0.2))
        bad(lambda p: p["leaves"]["yastik"].update(widthM=0.8))
        bad(lambda p: p["leaves"]["battaniye"].update(material="GlassThrow"))
        bad(lambda p: p["leaves"]["yastik"].update(material="Duvet"))  # unique material names
        bad(lambda p: p["leaves"]["battaniye"].update(colourways=["orgu-krem"]))  # >= 2 families per leaf
        bad(lambda p: p["assets"].pop())
        bad(lambda p: p["assets"][0].update(assetId="yorgan-nope"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))
        bad(lambda p: p["widths"].pop())
        bad(lambda p: p["widths"][0].update(bedSize="91x190"))
        bad(lambda p: p["colourways"]["cizgili-lacivert-beyaz"].pop("color2"))
        bad(lambda p: p["looks"]["ranforce"].update(kind="glass"))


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
                       lambda p: p["leaves"]["battaniye"]["members"]["buyuk"].update(grooves=[1]), lambda p: p["leaves"]["yorgan-nevresim"].update(patterns={"*": 3}),
                       lambda p: p["assets"][0].update(member=[]), lambda p: p.update(bed=[])):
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

    def test_control_characters_in_titles_are_rejected(self):
        self.bad(lambda p: p["looks"]["ranforce"].update(titleTr="Ran\nforce"))
        self.bad(lambda p: p["colourways"]["ranforce-gri"].update(colourTr="Gri\x00"))
        self.bad(lambda p: p["widths"][0].update(salesTr="Tek\tki\u015filik"))
        self.bad(lambda p: p["leaves"]["battaniye"]["members"]["kucuk"].update(titleTr="x\x7f"))

    def test_triangle_budget_is_checked_in_validation(self):
        self.bad(lambda p: p["leaves"]["yorgan-nevresim"].update(stepM=0.015))
        self.bad(lambda p: p["leaves"]["yastik"].update(rings=30, around=64))
        p = gen.validate_params(params())
        for a in p["assets"]:  # the cheap count equals the real mesh
            self.assertEqual(gen.asset_triangles(p, a), sum(gen.mesh_triangles(m) for m in gen.mesh_parts(p, a, 7)), a["assetId"])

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

    def test_fit_fixture_is_committed_and_current(self):
        p = gen.validate_params(params())
        want = gen.fit_fixture(p, bed_params())
        got = json.loads((HERE / "fit-matrix-24b2.json").read_text("utf-8"))
        self.assertEqual(got, want)  # regenerate with gen_bedding.fit_fixture when params change
        self.assertEqual(len(got), 48 * 25)
        # 66-D parity (done 2026-11-14 against bedding.ts pickFittingMember, 1200/1200): match rows -> expectedPick; fitDown rows -> expectedPick from `current`,
        # and expectedWhenCurrentIsSmallest must keep the smallest member.
        for r in got:
            self.assertIsNotNone(r["expectedPick"])
            if r["mode"] == "fitDown":
                self.assertEqual(r["expectedWhenCurrentIsSmallest"], r["members"][0]["member"])

    def test_texture_seed_is_per_leaf_and_colourway(self):
        src = (HERE / "gen_bedding.py").read_text("utf-8")
        self.assertIn("C.seed_of(f\"{asset['leaf']}-{asset['colourway']}\")", src)


class MeshTest(unittest.TestCase):
    """The pure geometry of every one of the 98 products: footprint, min y, watertightness, orientation, budgets, determinism."""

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
            self.assertAlmostEqual(lo[1], 0.0, delta=1e-9, msg=a["assetId"])  # nothing below the rest plane
            self.assertAlmostEqual(lo[0] + hi[0], 0.0, delta=1e-6, msg=a["assetId"])
            self.assertAlmostEqual(lo[2] + hi[2], 0.0, delta=1e-6, msg=a["assetId"])
            for m in parts:
                self.assertTrue(gen.is_watertight(m), a["assetId"])
                self.assertGreater(gen.mesh_volume(m), 0.0, a["assetId"])  # outward wound
                self.assertEqual(len(m["uvs"]), len(m["verts"]))
            tris = sum(gen.mesh_triangles(m) for m in parts)
            self.assertLessEqual(tris, gen.triangle_budget(self.p, a), a["assetId"])
            self.assertGreater(tris, 500, a["assetId"])
            gen.check_contract(self.p, a, perfect_measured(self.p, a))
        self.assertEqual(n, 98)

    def test_spec_numbers(self):
        for a in self.p["assets"]:
            fp = gen.footprint(self.p, a)
            leaf = a["leaf"]
            if leaf in ("yorgan-nevresim", "yatak-ortusu"):
                wn = fp["nominalMattress"]["w"]
                self.assertEqual(wn, gen.width_of(self.p, a["member"])["w"])
                self.assertGreaterEqual(fp["w"], wn + 0.02 - 1e-9, a["assetId"])  # outer in [W + 0.02, W + 0.03]
                self.assertLessEqual(fp["w"], wn + 0.03 + 1e-9, a["assetId"])
                if leaf == "yorgan-nevresim":
                    self.assertEqual(fp["l"], 1.32)
                    self.assertTrue(0.04 <= fp["h"] <= 0.06)
                else:
                    self.assertEqual(fp["l"], 1.90)
                    self.assertLessEqual(fp["h"], 0.012)
            elif leaf == "yastik":
                self.assertEqual(fp["l"], 0.5)
                self.assertTrue(0.12 <= fp["h"] <= 0.14)
                self.assertEqual(fp["w"], 0.70 if a["member"] == "1adet" else 1.42)
            else:
                want = {"buyuk": (1.30, 0.57, 0.04), "kucuk": (0.65, 0.45, 0.05)}[a["member"]]
                self.assertEqual((fp["w"], fp["l"], fp["h"]), want)
                self.assertEqual(fp["nominalSeat"]["w"], want[0])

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
        for a in (self.p["assets"][0], self.p["assets"][60], self.p["assets"][-1], next(x for x in self.p["assets"] if x["leaf"] == "yastik")):
            seed = gen.C.seed_of(a["assetId"])
            m1, m2 = gen.mesh_parts(self.p, a, seed), gen.mesh_parts(self.p, a, seed)
            self.assertEqual(json.dumps(m1), json.dumps(m2), a["assetId"])
            self.assertNotEqual(json.dumps(m1), json.dumps(gen.mesh_parts(self.p, a, seed + 1)), a["assetId"])
        self.assertEqual(gen.axis_grid(1.825, 0.025, 0.03), gen.axis_grid(1.825, 0.025, 0.03))

    def test_axis_grid_has_exact_ends_and_the_rolled_edge(self):
        g = gen.axis_grid(1.325, 0.025, 0.03)
        self.assertEqual(g[0], -0.6625)
        self.assertEqual(g[-1], 0.6625)
        self.assertEqual(g, sorted(set(g)))
        self.assertTrue(any(0 < v - g[0] < 0.01 for v in g))  # nodes inside the rolled edge
        self.assertEqual(gen.edge_profile(0.0, 0.03), 0.0)
        self.assertEqual(gen.edge_profile(0.03, 0.03), 1.0)
        self.assertTrue(0.0 < gen.edge_profile(0.01, 0.03) < 1.0)

    def test_rim_is_on_the_rest_plane_and_the_top_is_a_single_height_field(self):
        a = next(x for x in self.p["assets"] if x["leaf"] == "yorgan-nevresim" and x["member"] == "160")
        m = gen.slab_mesh(gen.slab_spec(self.p, a), 5)
        spec = gen.slab_spec(self.p, a)
        for v in m["verts"][:-1]:
            on_rim = abs(abs(v[0]) - spec["w"] / 2) < 1e-9 or abs(abs(v[2]) - spec["l"] / 2) < 1e-9
            if on_rim:
                self.assertEqual(v[1], 0.0)
            self.assertGreaterEqual(v[1], 0.0)
        self.assertAlmostEqual(max(v[1] for v in m["verts"]), spec["h"], places=6)

    def test_contract_rejects_violations(self):
        duvet = next(x for x in self.p["assets"] if x["assetId"] == "yorgan-nevresim-ranforce-gri-160")
        spread = next(x for x in self.p["assets"] if x["assetId"] == "yatak-ortusu-pike-beyaz-160")
        pillow = next(x for x in self.p["assets"] if x["assetId"] == "yastik-ranforce-gri-2li")
        throw = next(x for x in self.p["assets"] if x["assetId"] == "battaniye-orgu-krem-buyuk")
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
            bad("glass name", materials=["GlassFabric"], primitiveMaterials=["GlassFabric"])
            bad("two primitives", primitiveMaterials=["Duvet", "Other"])
        # outer width outside [W + 0.02, W + 0.03] even though the asserted footprint "agrees" would still be caught by the footprint check; also check
        # the window directly with a footprint-consistent but out-of-window width (params mutation is rejected by validate_params; here the measurement)
        m = perfect_measured(self.p, duvet)
        wide = dict(m, min=[m["min"][0] - 0.01, m["min"][1], m["min"][2]], max=[m["max"][0] + 0.01, m["max"][1], m["max"][2]])
        with self.assertRaises(gen.ContractError):
            gen.check_contract(self.p, duvet, wide)
        tall = dict(m, max=[m["max"][0], 0.07, m["max"][2]])
        with self.assertRaises(gen.ContractError):
            gen.check_contract(self.p, duvet, tall)


class FitMatrixTest(unittest.TestCase):
    """The bed x family pick test (spec 4.2) against ALL 48 B1 beds: width, depth, spots, pillow-duvet gap, fit-down for pillows and throws."""

    @classmethod
    def setUpClass(cls):
        cls.p = gen.validate_params(params())
        cls.b = bed_params()
        G.validate_params(cls.b)
        cls.beds = [(a, gen.bed_box(cls.b, a["style"], a["size"])) for a in cls.b["assets"]]

    def test_48_beds(self):
        self.assertEqual(len(self.beds), 48)

    def test_duvet_and_bedspread_pick_exactly_the_beds_mattress_width(self):
        checked = 0
        for leaf in ("yorgan-nevresim", "yatak-ortusu"):
            for cid in self.p["leaves"][leaf]["colourways"]:
                fam = gen.family_members(self.p, self.p["assets"], leaf, cid)
                self.assertEqual([m["member"] for m in fam], WIDTHS)
                for bed_asset, bed in self.beds:
                    want = str(round(bed["mattressW"] * 100))
                    pick = gen.pick_member(fam, bed)
                    self.assertIsNotNone(pick, (leaf, cid, bed_asset["assetId"]))
                    self.assertEqual(pick["member"], want, (leaf, cid, bed_asset["assetId"]))
                    checked += 1
                    idx = WIDTHS.index(want)
                    # the matching member fits on BOTH host axes (width and depth), W <= bbox <= W + 0.06 holds for the bed
                    match = fam[idx]
                    self.assertTrue(match["w"] <= bed["w"] + 0.04 + 1e-9 and match["l"] <= bed["d"] + 0.04 + 1e-9, (leaf, cid, bed_asset["assetId"]))
                    self.assertTrue(bed["mattressW"] <= bed["w"] <= bed["mattressW"] + 0.06 + 1e-9, bed_asset["assetId"])
                    if idx + 1 < len(fam):  # the next-wider member never fits: W + 0.10 + 0.02 > W + 0.06 + 0.04
                        self.assertFalse(gen.member_fits(fam[idx + 1], bed), (leaf, cid, bed_asset["assetId"]))
                        self.assertGreater(fam[idx + 1]["w"], bed["w"] + 0.04, (leaf, cid, bed_asset["assetId"]))
                    for narrower in fam[:idx]:  # every narrower member fits too (it is just not the pick)
                        self.assertTrue(gen.member_fits(narrower, bed), (leaf, cid, bed_asset["assetId"], narrower["member"]))
        self.assertEqual(checked, (8 + 4) * 48)

    def test_length_is_pinned_and_fits_every_bed_depth(self):
        for bed_asset, bed in self.beds:
            self.assertGreaterEqual(bed["d"], 1.94 - 1e-9, bed_asset["assetId"])  # 190 beds >= 1.94, 200 beds >= 2.04
            self.assertGreaterEqual(bed["d"], bed["mattressL"] + 0.04 - 1e-9, bed_asset["assetId"])
            self.assertLessEqual(1.32, bed["d"] + 0.04)
            self.assertLessEqual(1.90, bed["d"] + 0.04)

    def test_spots_stay_on_the_bed_and_the_pillow_duvet_gap_is_at_least_two_cm(self):
        for bed_asset, bed in self.beds:
            duvet = gen.placement(bed, "duvet", {"w": gen.footprint(self.p, next(a for a in self.p["assets"] if a["leaf"] == "yorgan-nevresim" and a["member"] == str(round(bed["mattressW"] * 100))))["w"], "l": 1.32})
            pillow_fp = gen.footprint(self.p, next(a for a in self.p["assets"] if a["leaf"] == "yastik" and a["member"] == ("2li" if bed["mattressW"] >= 1.4 else "1adet")))
            pillow = gen.placement(bed, "pillow", pillow_fp)
            spread = gen.placement(bed, "bedspread", {"w": 1.0, "l": 1.90})
            self.assertAlmostEqual(duvet["z"][1], bed["zmax"], places=9)  # foot edge at bbox.zmax
            self.assertAlmostEqual(pillow["z"][0], bed["zmin"] + 0.10, places=9)  # head edge at bbox.zmin + BED_HEAD_ZONE_OFFSET
            self.assertGreaterEqual(duvet["z"][0] - pillow["z"][1], bed["d"] - 1.92 - 1e-9, bed_asset["assetId"])
            self.assertGreaterEqual(duvet["z"][0] - pillow["z"][1], 0.02 - 1e-9, bed_asset["assetId"])  # gap = depth - (0.10 + 0.50 + 1.32) >= 2 cm
            for iv in (duvet, pillow, spread):
                self.assertGreaterEqual(iv["z"][0], bed["zmin"] - 1e-9, bed_asset["assetId"])
                self.assertLessEqual(iv["z"][1], bed["zmax"] + 1e-9, bed_asset["assetId"])
            self.assertGreaterEqual(spread["z"][0], bed["zmin"] - 1e-9)  # 1.90 foot-aligned still starts inside the bbox (>= 6.8 cm)
            for iv in (duvet, pillow):
                self.assertGreaterEqual(iv["x"][0], -bed["w"] / 2 - 0.02 - 1e-9, bed_asset["assetId"])  # at most the 2 cm overhang a side
                self.assertLessEqual(iv["x"][1], bed["w"] / 2 + 0.02 + 1e-9, bed_asset["assetId"])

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

    def test_fit_report_covers_every_bed_and_family(self):
        rows = gen.fit_report(self.p, self.b)
        self.assertEqual(len(rows), 48 * (8 + 4 + 8 + 5))
        self.assertTrue(all(r["pick"] is not None for r in rows))
        self.assertEqual(json.dumps(rows), json.dumps(gen.fit_report(self.p, self.b)))  # deterministic


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    """Real generation (no render): the whole catalogue once (contract + budgets + real textures), a double run of a subset."""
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
            self.assertEqual(len(doc["images"]), 3, aid)  # the comparison included real textures

    def test_all_98_meet_the_contract_and_budgets(self):
        p = gen.validate_params(params())
        self.assertEqual(sorted(os.listdir(self.full)), sorted(a["assetId"] for a in p["assets"]))
        for a in p["assets"]:
            aid = a["assetId"]
            rec = self.receipt(aid)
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
            self.assertEqual(rec["scriptSha256"], gen.script_sha())
            self.assertEqual(rec["genBedSha256"], C.sha256_bytes((HERE / "gen_bed.py").read_bytes()))
            self.assertEqual(rec["bedParamsSha256"], C.sha256_bytes(BED_PARAMS.read_bytes()))
            self.assertEqual(rec["titleTr"], gen.title_tr(p, a))
            if "nominalMattress" in fp:
                self.assertEqual(m["nominalMattress"], fp["nominalMattress"])
            if a["leaf"] == "yorgan-nevresim":
                self.assertTrue(1.30 <= m["coverLength"] <= 1.35, aid)
            if a["leaf"] == "yatak-ortusu":
                self.assertAlmostEqual(m["spreadLength"], 1.90, delta=0.015, msg=aid)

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


if __name__ == "__main__":
    unittest.main()
