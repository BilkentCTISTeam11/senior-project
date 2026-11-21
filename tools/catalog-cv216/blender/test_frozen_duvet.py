"""CV2-24 step 4h tests: the slab duvet generated FROM the frozen cloth meshes (`gen_bedding.py --frozen-duvet`, `frozen_duvet.py`; spec CV2-24 rev 15 4.2b.1-4.2b.2).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_frozen_duvet.py'

The loader, the verification (tampered file / manifest, wrong or unknown width, missing file), the UV scaling, the envelope parity with the cloth script and the gates
recomputed on the frozen meshes are pure Python. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else `blender` on PATH) and
are skipped when there is none. GLB bytes are deterministic only on the 4.2.3 image (spec 4.2b.2 F12a): here (Blender 5.2.2, `--allow-other-blender`) the tests
assert geometry, gates, receipt content and byte equality of repeated runs on THIS machine, never equality with the server's GLB hashes.
The spec literals (outer size, down, triangles of the six duvets, spec 4.2b.1 table) are written out below, so the tests do not check the generator against itself.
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


gen = _load("gen_bedding_frozen_t", HERE / "gen_bedding.py")
FD = gen.FD
FZ = FD.freeze_module()
CD = _load("gen_cloth_drape_frozen_t", HERE / "cloth_drape" / "gen_cloth_drape.py")
C = gen.C
PARAMS = HERE / "params-24b2.json"
FROZEN = Path(FD.FROZEN_DIR)
WIDTHS = ["90", "100", "120", "140", "160", "180"]
# spec 4.2b.1 table: member -> (outer w, outer l, outer h, down, triangles, hem outside the widest frame face min)
SPEC_TABLE = {"90": (1.331, 1.523, 0.227, 0.0967, 9472, 0.0985), "100": (1.412, 1.616, 0.222, 0.0929, 10262, 0.1078), "120": (1.620, 1.624, 0.224, 0.0948, 10744, 0.1026),
              "140": (1.829, 1.522, 0.224, 0.0945, 10922, 0.0978), "160": (2.029, 1.6275, 0.226, 0.0966, 11926, 0.0977), "180": (2.227, 1.625, 0.229, 0.0988, 12340, 0.1013)}


def find_blender():
    for cand in (os.environ.get("BLENDER"), "/opt/homebrew/bin/blender", shutil.which("blender")):
        if cand and os.path.exists(cand):
            return cand
    return None


BLENDER = find_blender()
_INPUTS = {}


def inputs():
    if not _INPUTS:
        _INPUTS["inputs"] = gen.read_inputs(str(PARAMS))
        _INPUTS["bed"] = json.loads((HERE / _INPUTS["inputs"]["params"]["bed"]["paramsFile"]).read_text("utf-8"))
    return _INPUTS["inputs"], _INPUTS["bed"]


def duvet(member, colourway="ranforce-gri"):
    p = inputs()[0]["params"]
    return next(a for a in p["assets"] if a["leaf"] == "yorgan-nevresim" and a["member"] == member and a["colourway"] == colourway)


def frozen_for(member, directory=None, pinned=None):
    ins, bed = inputs()
    return gen.frozen_duvet(ins["params"], duvet(member), bed, directory, pinned, ins["sizes"])


def copy_set(tmp):
    d = Path(tmp) / "set"
    shutil.copytree(FROZEN, d)
    return d


def rewrite_manifest(d, mutate):
    """Edit the copied manifest; returns its new sha256 (what a consistent forger would re-pin)."""
    path = Path(d) / "manifest.json"
    man = json.loads(path.read_text("utf-8"))
    mutate(man)
    path.write_bytes(FZ.manifest_bytes(man))
    return FD.sha256(path.read_bytes())


class LoaderTest(unittest.TestCase):
    def test_every_width_loads_and_matches_the_manifest(self):
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        self.assertEqual(FD.file_sha256(FROZEN / "manifest.json"), FD.PINNED_MANIFEST_SHA256)
        for m in WIDTHS:
            fr = FD.load_frozen(m)
            e = man["files"][f"yorgan-nevresim-{m}"]
            self.assertEqual(fr["meshSha256"], e["sha256"])
            self.assertEqual(fr["mesh"]["counts"], e["counts"])
            self.assertEqual(fr["manifestSha256"], FD.PINNED_MANIFEST_SHA256)
            self.assertEqual(fr["imageDigest"], man["imageDigest"])
            self.assertTrue(fr["imageDigest"].startswith("sha256:8d97f648"))

    def test_the_committed_set_passes_the_cli_verifier(self):
        self.assertEqual(FZ.verify(str(FROZEN)), [])

    def test_a_tampered_frozen_file_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            b = bytearray((d / "yorgan-nevresim-100.bin").read_bytes())
            b[100] ^= 0x01  # one vertex bit, same size
            (d / "yorgan-nevresim-100.bin").write_bytes(bytes(b))
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("100", str(d))
            self.assertIn("bytes differ from the manifest", str(cm.exception))
            for other in ("90", "180"):  # fail closed: the whole set must verify, so a tampered width never hides behind a good one
                with self.assertRaises(FD.FrozenError):
                    FD.load_frozen(other, str(d))

    def test_a_truncated_or_missing_file_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            p = d / "yorgan-nevresim-140.bin"
            p.write_bytes(p.read_bytes()[:-4])
            with self.assertRaises(FD.FrozenError):
                FD.load_frozen("140", str(d))
            p.unlink()
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("140", str(d))
            self.assertIn("missing", str(cm.exception))

    def test_an_unlisted_extra_mesh_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            shutil.copy(d / "yorgan-nevresim-90.bin", d / "yorgan-nevresim-110.bin")
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("90", str(d))
            self.assertIn("not in the manifest", str(cm.exception))

    def test_wrong_or_unknown_width_is_rejected(self):
        for member in ("110", "0", "", "../100", "160 "):
            with self.assertRaises(FD.FrozenError, msg=member):
                FD.load_frozen(member)
        ins, bed = inputs()
        bad = copy.deepcopy(duvet("100"))
        bad["member"] = "110"
        with self.assertRaises(FD.FrozenError):
            gen.frozen_duvet(ins["params"], bad, bed, None, None, ins["sizes"])
        pillow = next(a for a in ins["params"]["assets"] if a["leaf"] == "yastik")  # only the duvet and the bedspread (step 4m-b) have frozen meshes
        with self.assertRaises(FD.FrozenError):
            gen.frozen_duvet(ins["params"], pillow, bed, None, None, ins["sizes"])
        with self.assertRaises(FD.FrozenError):
            FD.load_frozen("100", leaf="yastik")

    def test_an_entry_edited_to_another_width_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)

            def swap(man):
                man["files"]["yorgan-nevresim-100"]["member"] = "120"

            new_pin = rewrite_manifest(d, swap)
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("100", str(d), new_pin)  # even a re-pinned manifest must keep leaf / member / file consistent
            self.assertIn("inconsistent", str(cm.exception))

    def test_a_tampered_manifest_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            rewrite_manifest(d, lambda man: man["files"]["yorgan-nevresim-100"].update(sha256="0" * 64))
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("100", str(d))
            self.assertIn("pinned", str(cm.exception))
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            (d / "manifest.json").write_bytes((d / "manifest.json").read_bytes() + b" ")
            with self.assertRaises(FD.FrozenError):
                FD.load_frozen("100", str(d))
            (d / "manifest.json").write_bytes(b"{not json")
            with self.assertRaises(FD.FrozenError):
                FD.load_frozen("100", str(d))
            (d / "manifest.json").unlink()
            with self.assertRaises(FD.FrozenError):
                FD.load_frozen("100", str(d))

    def test_a_consistent_forgery_of_mesh_and_manifest_is_still_rejected_by_the_pin(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            path = d / "yorgan-nevresim-100.bin"
            b = bytearray(path.read_bytes())
            b[100] ^= 0x01
            path.write_bytes(bytes(b))

            def fix(man):
                man["files"]["yorgan-nevresim-100"]["sha256"] = FD.sha256(bytes(b))

            new_pin = rewrite_manifest(d, fix)
            self.assertEqual(FZ.verify(str(d)), [])  # the verifier alone is satisfied...
            with self.assertRaises(FD.FrozenError):  # ...the pinned hash in the generator is not
                FD.load_frozen("100", str(d))
            self.assertIsNotNone(FD.load_frozen("100", str(d), new_pin))  # the documented re-bake procedure: re-pin in the same commit

    def test_a_manifest_not_baked_on_the_pinned_image_is_rejected(self):
        for mutate in (lambda m: m.update(blender=["5.2.2"]), lambda m: m.update(imageDigest="local"), lambda m: m.update(set="cloth-drape-v2"),
                       lambda m: m["files"]["yorgan-nevresim-90"].update(blender="5.2.2")):
            with tempfile.TemporaryDirectory() as tmp:
                d = copy_set(tmp)
                with self.assertRaises(FD.FrozenError):
                    FD.load_frozen("90", str(d), rewrite_manifest(d, mutate))


class CliTest(unittest.TestCase):
    def run_check(self, *extra):
        return subprocess.run([sys.executable, str(HERE / "gen_bedding.py"), "--params", str(PARAMS), "--check-frozen", *extra], capture_output=True, text=True)

    def test_check_frozen_passes_on_the_committed_set(self):
        res = self.run_check()
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(sorted(out["widths"]), sorted(WIDTHS))
        self.assertEqual(sorted(out["bedspreadWidths"]), sorted(WIDTHS))
        self.assertEqual(out["manifestSha256"], FD.PINNED_MANIFEST_SHA256)

    def test_check_frozen_refuses_a_tampered_set_with_exit_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            b = bytearray((d / "yorgan-nevresim-160.bin").read_bytes())
            b[500] ^= 0xFF
            (d / "yorgan-nevresim-160.bin").write_bytes(bytes(b))
            res = self.run_check("--frozen-dir", str(d))
            self.assertEqual(res.returncode, 2)
            self.assertIn("frozen_invalid", res.stderr)
            self.assertEqual(res.stdout, "")


class ProvenanceTest(unittest.TestCase):
    """What produced the meshes is still what the generator would feed the bake (the re-bake gate's pure half; the real re-bake runs on the 4.2.3 image)."""

    def test_envelope_equals_the_cloth_scripts_and_hashes_to_the_manifest(self):
        ins, bed = inputs()
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        cins, cbed = CD.load_inputs()
        for m in WIDTHS:
            e = man["files"][f"yorgan-nevresim-{m}"]
            tune = e["tune"]
            mine = gen.cloth_envelope(bed, m, tune, ins["params"])
            theirs = CD.envelope(cins, cbed, m)
            theirs["inflate"] = tune["sheetOffsetM"] + tune["sheetThickM"]
            for k in ("w", "l", "z0", "z1", "zmax", "mattressH", "floor", "size", "hxMax", "zMin", "inflate"):
                self.assertEqual(mine[k], theirs[k], (m, k))
            self.assertEqual(mine["boxes"], theirs["boxes"], m)
            self.assertEqual(FZ.envelope_sha(CD, theirs, tune), e["envelopeSha256"], m)  # B1 / sheet constants unchanged since the bake (a change = a re-bake)
            # paramsSha256 (params-24b1/24b2 + sizes) is informational (spec 4.2b.2: the mesh hashes are the contract): later params edits (4i fitted-sheet ids, looks)
            # do not invalidate the meshes, so it is not asserted here; the receipt records it as clothParamsSha256 next to the current paramsSha256

    def test_normalise_equals_the_cloth_scripts(self):
        ins, bed = inputs()
        for m in ("90", "160"):
            fr = FD.load_frozen(m)
            env = gen.cloth_envelope(bed, m, fr["tune"], ins["params"])
            cins, cbed = CD.load_inputs()
            cenv = CD.envelope(cins, cbed, m)
            sl = round(env["l"] + gen.FOOT_GAP - fr["tune"]["headOffsetM"], 6)
            v1, i1 = FD.normalise(fr["mesh"]["verts"], env, sl)
            v2, i2 = CD.normalise(fr["mesh"]["verts"], cenv, sl)
            self.assertEqual(v1, v2)
            for k in ("down", "outer", "drape", "support", "placementError", "headOverhangM"):
                self.assertEqual(i1[k], i2[k], (m, k))

    def test_foot_edge_is_the_mattress_foot_edge_plus_the_footgap(self):  # F6
        ins, bed = inputs()
        for m in WIDTHS:
            env = gen.cloth_envelope(bed, m, FD.load_frozen(m)["tune"], ins["params"])
            self.assertAlmostEqual(env["zmax"], env["z1"] + 0.008, places=6)


class GatesTest(unittest.TestCase):
    def test_gates_are_computed_and_match_the_spec_table_on_all_six_widths(self):
        for m in WIDTHS:
            fd = frozen_for(m)
            w, l, h, down, tris, hem = SPEC_TABLE[m]
            o = fd["info"]["outer"]
            self.assertAlmostEqual(o["w"], w, delta=0.0006, msg=m)
            self.assertAlmostEqual(o["l"], l, delta=0.0006, msg=m)
            self.assertAlmostEqual(o["h"], h, delta=0.0006, msg=m)
            self.assertAlmostEqual(fd["info"]["down"], down, delta=0.0006, msg=m)
            self.assertEqual(fd["gates"]["triangles"]["value"], tris)
            self.assertEqual(sorted(fd["gates"]), sorted(["mattressPenetration", "postFrameClearance", "hemOutsideFrame", "floor", "offCentre", "heightAboveRest",
                                                          "triangles", "outwardWinding"]))
            for name, g in fd["gates"].items():
                self.assertTrue(g["ok"], (m, name, g))
            g = fd["gates"]
            self.assertEqual(g["mattressPenetration"]["points"], 0)
            self.assertGreater(g["mattressPenetration"]["checked"], 3 * fd["frozen"]["mesh"]["counts"]["verts"])
            self.assertGreaterEqual(g["hemOutsideFrame"]["value"], 0.05)
            self.assertGreaterEqual(g["hemOutsideFrame"]["value"], hem - 0.01, m)  # the hem search is outline-based: within 1 cm of the bake's own hem measure
            self.assertGreaterEqual(g["postFrameClearance"]["value"], 0.07)
            self.assertLessEqual(g["offCentre"]["value"], 0.005)
            self.assertTrue(0.092 <= fd["info"]["down"] <= 0.099)
            self.assertAlmostEqual(fd["fp"]["support"]["w"], fd["env"]["w"] + 0.025, places=6)
            self.assertAlmostEqual(fd["fp"]["support"]["l"], fd["env"]["l"] + 0.008 - 0.55, places=6)
            self.assertTrue(all(v >= 0.381 for v in fd["facts"]["seatMinusDown"].values()), fd["facts"]["seatMinusDown"])  # seat - down on every B1 style

    def test_the_design_mesh_is_normalised_and_one_primitive(self):
        for m in WIDTHS:
            fd = frozen_for(m)
            mesh = fd["mesh"]
            lo, hi = gen.mesh_bounds([mesh])
            self.assertEqual(lo[1], 0.0)
            self.assertLessEqual(abs(lo[0] + hi[0]), 1e-6)
            self.assertLessEqual(abs(lo[2] + hi[2]), 1e-6)
            self.assertEqual(len(mesh["uvs"]), len(mesh["verts"]))
            self.assertEqual(gen.mesh_triangles(mesh), fd["frozen"]["mesh"]["counts"]["tris"])
            self.assertGreater(gen.mesh_volume(mesh), 0)
            self.assertEqual(fd["fp"]["drape"], fd["info"]["drape"])
            self.assertEqual(fd["fp"]["restPlaneY"], fd["info"]["down"])
            self.assertEqual(fd["fp"]["foldLayers"], {"layers": 8, "layerT": 0.03})  # the folded model is unchanged

    def test_uvs_are_the_frozen_metric_uvs_divided_by_the_looks_tile(self):
        ins, bed = inputs()
        for tile in (0.5, 0.8, 0.25):  # every committed look has tileM 0.5, so the scaling is also checked on edited tile sizes
            p = copy.deepcopy(ins["params"])
            for look in p["looks"].values():
                look["tileM"] = tile
            for member in ("100", "180"):
                a = duvet(member, "saten-ekru")
                fd = gen.frozen_duvet(p, a, bed, None, None, ins["sizes"])
                self.assertEqual(fd["look"]["tileM"], tile)
                for (u, v), (mu, mv) in zip(fd["mesh"]["uvs"], fd["frozen"]["mesh"]["uvs"]):
                    self.assertAlmostEqual(u * tile, mu, delta=4e-6)
                    self.assertAlmostEqual(v * tile, mv, delta=4e-6)
        fd = frozen_for("100")  # at the committed tile 0.5 the metric UVs are twice the UVs
        self.assertAlmostEqual(fd["mesh"]["uvs"][10][0] * 0.5, fd["frozen"]["mesh"]["uvs"][10][0], delta=4e-6)

    def test_smooth_cotton_look_comes_from_the_bake_tune(self):
        ins, _ = inputs()
        a = duvet("100")
        fd = frozen_for("100")
        base = gen.asset_view(ins["params"], a)[1]
        self.assertEqual(fd["look"]["kind"], "satin")
        self.assertAlmostEqual(fd["look"]["reliefM"], round(base["reliefM"] * 0.3, 6))
        self.assertEqual(fd["look"]["tileM"], base["tileM"])

    def test_generation_input_is_deterministic(self):
        a, b = frozen_for("160"), frozen_for("160")
        self.assertEqual(a["mesh"], b["mesh"])
        self.assertEqual(a["gates"], b["gates"])
        self.assertEqual(a["fp"], b["fp"])

    def sim(self, m):
        fd = frozen_for(m)
        ins, bed = inputs()
        env = fd["env"]
        return fd, env, list(fd["frozen"]["mesh"]["verts"]), list(fd["frozen"]["mesh"]["tris"])

    def gates_of(self, fd, env, verts, tris):
        info = dict(fd["info"])
        return FD.frozen_gates(verts, tris, info, env)[1]

    def test_gates_fail_on_a_mesh_pushed_into_the_mattress(self):
        fd, env, verts, tris = self.sim("100")
        g = self.gates_of(fd, env, [(x, y - 0.12, z) for x, y, z in verts], tris)
        self.assertFalse(g["mattressPenetration"]["ok"])
        self.assertGreater(g["mattressPenetration"]["points"], 0)

    def test_gates_fail_when_the_hem_is_pulled_inside_the_frame_margin(self):
        fd, env, verts, tris = self.sim("100")
        k = (env["hxMax"] + 0.02) / max(abs(x) for x, _, _ in verts)  # outline only 2 cm outside the widest frame
        g = self.gates_of(fd, env, [(x * k, y, z) for x, y, z in verts], tris)
        self.assertFalse(g["hemOutsideFrame"]["ok"])
        self.assertLess(g["hemOutsideFrame"]["value"], 0.05)

    def test_gates_fail_on_frame_contact_off_centre_budget_and_inverted_winding(self):
        fd, env, verts, tris = self.sim("100")
        g = self.gates_of(fd, env, [(x, y - 0.30, z) for x, y, z in verts], tris)
        self.assertFalse(g["postFrameClearance"]["ok"])
        info = dict(fd["info"], placementError={"x": 0.006, "z": 0.0})
        self.assertFalse(FD.frozen_gates(verts, tris, info, env)[1]["offCentre"]["ok"])
        info = dict(fd["info"], down=0.47)
        self.assertFalse(FD.frozen_gates(verts, tris, info, env)[1]["floor"]["ok"])
        info = dict(fd["info"], outer=dict(fd["info"]["outer"], h=fd["info"]["down"] + 0.25))
        self.assertFalse(FD.frozen_gates(verts, tris, info, env)[1]["heightAboveRest"]["ok"])
        self.assertFalse(FD.frozen_gates(verts, tris * 2, fd["info"], env)[1]["triangles"]["ok"])
        self.assertFalse(FD.frozen_gates(verts, [t[::-1] for t in tris], fd["info"], env)[1]["outwardWinding"]["ok"])

    def test_frozen_duvet_refuses_to_build_when_a_gate_fails(self):
        ins, bed = inputs()
        a = duvet("100")
        orig = FD.frozen_gates

        def failing(*args):
            facts, gates = orig(*args)
            gates["hemOutsideFrame"] = dict(gates["hemOutsideFrame"], ok=False, value=0.01)
            return facts, gates

        FD.frozen_gates = failing
        try:
            with self.assertRaises(gen.ContractError) as cm:
                gen.frozen_duvet(ins["params"], a, bed, None, None, ins["sizes"])
            self.assertIn("hemOutsideFrame", str(cm.exception))
        finally:
            FD.frozen_gates = orig

    def test_check_frozen_glb_catches_a_wrong_export(self):
        fd = frozen_for("100")
        o = fd["info"]["outer"]
        good = {"min": [-o["w"] / 2, 0.0, -o["l"] / 2], "max": [o["w"] / 2, o["h"], o["l"] / 2], "triangles": fd["frozen"]["mesh"]["counts"]["tris"], "bytes": 500_000,
                "materials": ["Duvet"], "primitiveMaterials": ["Duvet"]}
        gen.check_frozen_glb(fd, good)
        for key, val in (("triangles", good["triangles"] - 1), ("bytes", 5 * 1024 * 1024), ("primitiveMaterials", ["Duvet", "Other"]), ("min", [-0.8, 0.01, -o["l"] / 2]),
                         ("max", [o["w"] / 2 + 0.01, o["h"], o["l"] / 2])):
            with self.assertRaises(gen.ContractError, msg=key):
                gen.check_frozen_glb(fd, dict(good, **{key: val}))


class ArrangementTest(unittest.TestCase):
    """Spec 4.2b.8 / architect F18 (step 4j, now with the fitted sheet): on every B1 bed the frozen duvet at its engine spot, the fitted sheet (layer 0, no lift), the pillows at
    their head-zone spot and the throw (lifted by the duvet's height above its rest plane) are pairwise disjoint as 3D boxes (touching allowed). The sheet's 7 mm skin above the
    mattress top is exempt: the duvet and the pillows rest on it (4.2b.4 layering), so against them the sheet box is taken up to the seat plane and the skin overlap is asserted
    to be exactly its 7 mm."""

    EPS = 1e-9

    @staticmethod
    def overlap(a, b):
        return all(min(a[i][1], b[i][1]) - max(a[i][0], b[i][0]) > ArrangementTest.EPS for i in range(3))

    def test_duvet_pillows_and_throw_are_pairwise_disjoint_on_the_48_b1_beds(self):
        ins, bed_params = inputs()
        p = ins["params"]
        pillows = [a for a in p["assets"] if a["leaf"] == "yastik" and a["colourway"] == "ranforce-gri"]
        throws = [a for a in p["assets"] if a["leaf"] == "battaniye" and a["colourway"] == "orgu-krem"]
        self.assertEqual(len(pillows), 2)
        self.assertEqual(len(throws), 2)
        sheet_inputs = gen.read_sheet_inputs(str(PARAMS), str(HERE / "params-24i.json"))
        min_gap = 1e9
        for ba in bed_params["assets"]:
            bed = gen.bed_box(bed_params, ba["style"], ba["size"])
            member = next(w["member"] for w in p["widths"] if w["bedSize"] == ba["size"])
            fd = gen.frozen_duvet(p, duvet(member), bed_params, None, None, ins["sizes"])
            fp = fd["fp"]
            seat = bed["seat"]
            info = gen.sheet_model(sheet_inputs, bed_params, member)["info"]
            sz = (-info["outer"]["w"] / 2, info["outer"]["w"] / 2)
            sz_z = (bed["zmax"] - info["outer"]["l"], bed["zmax"])  # layer 0, foot 0: the engine z-centre zmax - supportL / 2 with support = outer
            sheet_full = (sz, (seat - info["down"], seat - info["down"] + info["outer"]["h"]), sz_z)
            sheet_box = (sz, (seat - info["down"], seat), sz_z)  # the 7 mm skin above the seat plane is exempt
            self.assertAlmostEqual(sheet_full[1][1] - sheet_box[1][1], 0.007, places=6)
            cz = bed["zmax"] - (fp["support"]["l"] - fp["drape"]["foot"]) / 2.0  # the engine's z-centre (spec 4.2b.4)
            lift = fp["h"] - fp["drape"]["down"]  # height of the duvet above its rest plane
            duv = ((-fp["w"] / 2, fp["w"] / 2), (seat - fp["drape"]["down"], seat - fp["drape"]["down"] + fp["h"]), (cz - fp["l"] / 2, cz + fp["l"] / 2))
            for pa in pillows:  # 1 adet and 2'li are alternatives: each is tested with the duvet and a throw
                pf = gen.footprint(p, pa)
                pl = gen.placement(bed, "pillow", pf)
                pillow_box = (pl["x"], (seat, seat + pf["h"]), pl["z"])
                min_gap = min(min_gap, duv[2][0] - pl["z"][1])
                for ta in throws:
                    tf = gen.footprint(p, ta)
                    tl = gen.placement(bed, "throw", tf)
                    throw_box = (tl["x"], (seat + lift, seat + lift + tf["h"]), tl["z"])
                    boxes = [("duvet", duv), (pa["assetId"], pillow_box), (ta["assetId"], throw_box)]
                    # the sheet against the duvet's SUPPORT slab (rest plane to top: the skirt hangs outside the sheet and is gated against it by the mesh tests), the pillow and the throw
                    duvet_top = ((-fp["support"]["w"] / 2, fp["support"]["w"] / 2), (seat, seat + lift), (bed["zmax"] - fp["support"]["l"], bed["zmax"]))
                    for nb, bb in (("duvet-support", duvet_top), (pa["assetId"], pillow_box), (ta["assetId"], throw_box)):
                        self.assertFalse(self.overlap(sheet_box, bb), (ba["assetId"], "sheet", nb, sheet_box, bb))
                    for i, (na, ba_) in enumerate(boxes):
                        for nb, bb in boxes[i + 1:]:
                            self.assertFalse(self.overlap(ba_, bb), (ba["assetId"], na, nb, ba_, bb))
        # the sheet's skin is the only thing the full sheet box shares with the duvet and the pillows (never deeper than 7 mm) and it never reaches the throw (lifted by 0.13)
        # the duvet's head rim stays clear of the pillow zone (head-zone offset 0.10 + pillow depth 0.50 = 0.60 vs the duvet's 0.55 after z0 = zmin + 0.06): a few mm
        self.assertGreater(min_gap, 0.005)


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    """Real generation from the frozen meshes (no render, no solver) on the local Blender."""
    IDS = ["yorgan-nevresim-ranforce-gri-100", "yorgan-nevresim-saten-ekru-160", "yorgan-nevresim-keten-haki-90"]

    @staticmethod
    def run_gen(out, only, *extra, env=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", out, "--allow-other-blender", "--no-render",
               "--frozen-duvet", "--only", ",".join(only), *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", **(env or {})))

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen24b2-4h-")
        cls.a, cls.b = os.path.join(cls.tmp, "a"), os.path.join(cls.tmp, "b")
        for out in (cls.a, cls.b):
            res = cls.run_gen(out, cls.IDS)
            if res.returncode != 0:
                raise RuntimeError(res.stdout[-2500:] + res.stderr[-2500:])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def receipt(self, aid, root):
        return json.loads((Path(root) / aid / "receipt.json").read_text("utf-8"))

    def test_repeated_generation_is_byte_identical(self):
        for aid in self.IDS:
            self.assertEqual(sorted(os.listdir(Path(self.a, aid))), sorted([f"{aid}.glb", f"{aid}.fold.glb", "receipt.json"]))
            for name in (f"{aid}.glb", f"{aid}.fold.glb", "receipt.json"):
                self.assertEqual((Path(self.a) / aid / name).read_bytes(), (Path(self.b) / aid / name).read_bytes(), name)

    def test_glb_geometry_matches_the_frozen_mesh_and_the_material_contract(self):
        for aid in self.IDS:
            m = aid.rsplit("-", 1)[1]
            glb = (Path(self.a) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(glb)
            a = next(x for x in inputs()[0]["params"]["assets"] if x["assetId"] == aid)
            ins, bed = inputs()
            fd = gen.frozen_duvet(ins["params"], a, bed, None, None, ins["sizes"])
            o = fd["info"]["outer"]
            size = [round(st["max"][i] - st["min"][i], 6) for i in range(3)]
            self.assertAlmostEqual(size[0], o["w"], delta=0.001)
            self.assertAlmostEqual(size[1], o["h"], delta=0.001)
            self.assertAlmostEqual(size[2], o["l"], delta=0.001)
            self.assertAlmostEqual(st["min"][1], 0.0, delta=0.001)
            self.assertEqual(st["triangles"], fd["frozen"]["mesh"]["counts"]["tris"])
            self.assertLessEqual(st["triangles"], 20000)
            self.assertLessEqual(len(glb), 4 * 1024 * 1024)
            self.assertEqual(len(set(st["primitiveMaterials"])), 1)
            self.assertIn("KHR_materials_sheen", st["extensionsUsed"])
            doc, _ = C.parse_glb(glb)
            self.assertEqual(len(doc["images"]), 3)  # base colour + ORM + normal: the real textures were baked

    def test_receipt_records_the_frozen_provenance_gates_and_generator_hashes(self):
        man_sha = FD.file_sha256(FROZEN / "manifest.json")
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        for aid in self.IDS:
            m = aid.rsplit("-", 1)[1]
            r = self.receipt(aid, self.a)
            e = man["files"][f"yorgan-nevresim-{m}"]
            self.assertEqual(r["geometry"], "frozen-cloth-v1")
            self.assertEqual(r["clothMeshSha256"], e["sha256"])
            self.assertEqual(r["clothManifestSha256"], man_sha)
            self.assertEqual(r["clothImageDigest"], man["imageDigest"])
            self.assertEqual(r["clothBlender"], "4.2.3")
            self.assertEqual(r["clothBlenderArchiveSha256"], man["blenderArchiveSha256"])
            self.assertEqual(r["envelopeSha256"], e["envelopeSha256"])
            self.assertEqual(r["clothSimSourceSha256"], e["simSourceSha256"]["combined"])
            self.assertEqual(r["clothParamsSha256"], e["paramsSha256"])
            self.assertEqual(r["clothSeed"], e["seed"])
            self.assertEqual(r["frozenDuvetSha256"], FD.file_sha256(HERE / "frozen_duvet.py"))
            self.assertEqual(r["freezeSha256"], FD.file_sha256(HERE / "cloth_drape" / "freeze.py"))
            self.assertEqual(r["scriptSha256"], gen.script_sha())
            self.assertEqual(r["imageDigest"], "local-dry-run")  # THIS run's image; the bake image is clothImageDigest
            self.assertTrue(r["dryRun"])
            gates = r["measured"]["facts"]["gates"]
            self.assertTrue(all(g["ok"] for g in gates.values()), gates)
            self.assertGreaterEqual(gates["hemOutsideFrame"]["value"], 0.05)
            self.assertEqual(r["measured"]["triangles"], e["counts"]["tris"])
            self.assertEqual(r["drape"], r["measured"]["facts"]["drape"])
            d = r["drape"]
            self.assertAlmostEqual(r["support"]["w"] + 2 * d["side"], r["measured"]["outer"]["width"], delta=0.001)
            self.assertAlmostEqual(r["support"]["l"] + d["foot"], r["measured"]["outer"]["depth"], delta=0.005)  # the version-4 consistency tolerance: the rolled head rim sits a few mm beyond the support head edge
            self.assertAlmostEqual(r["support"]["l"], gen.width_of(inputs()[0]["params"], m)["l"] + 0.008 - 0.55, places=6)
            self.assertEqual(r["restPlaneY"], d["down"])
            self.assertIsNotNone(r["fold"])  # folded model unchanged
            self.assertEqual(r["fold"]["layers"], 8)

    def test_a_tampered_set_is_refused_before_anything_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            b = bytearray((d / "yorgan-nevresim-100.bin").read_bytes())
            b[200] ^= 0x10
            (d / "yorgan-nevresim-100.bin").write_bytes(bytes(b))
            out = os.path.join(tmp, "out")
            res = self.run_gen(out, [self.IDS[0]], "--frozen-dir", str(d))
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("cannot use the frozen yorgan-nevresim mesh", res.stdout + res.stderr)
            self.assertEqual(os.listdir(out), [])  # nothing written, no .tmp directory left

    def gen_cmd(self, tmp, *extra):
        return [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", tmp, "--allow-other-blender", "--no-render",
                "--only", self.IDS[0], *extra]

    def test_the_frozen_duvet_is_the_default_without_any_flag(self):
        """Step 4j: no flag = the frozen mesh; the receipt's drape is the committed drape-v1.json entry (version 4)."""
        with tempfile.TemporaryDirectory() as tmp:
            res = subprocess.run(self.gen_cmd(tmp), capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            rec = json.loads(Path(tmp, self.IDS[0], "receipt.json").read_text("utf-8"))
        want = json.loads((HERE / "drape-v1.json").read_text("utf-8"))["assets"][self.IDS[0]]
        self.assertEqual(rec["geometry"], "frozen-cloth-v1")
        self.assertEqual(rec["drapeVersion"], 4)
        self.assertEqual((rec["drape"], rec["support"]), (want["drape"], want["support"]))
        self.assertEqual(rec["clothMeshSha256"], json.loads((FROZEN / "manifest.json").read_text("utf-8"))["files"]["yorgan-nevresim-100"]["sha256"])

    def test_the_legacy_flag_keeps_the_pinned_skirt_duvet_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = subprocess.run(self.gen_cmd(tmp, "--legacy-skirt-duvet"), capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            rec = json.loads(Path(tmp, self.IDS[0], "receipt.json").read_text("utf-8"))
            self.assertNotIn("geometry", rec)
            self.assertNotIn("clothMeshSha256", rec)
            self.assertEqual(rec["drape"], {"side": 0.075, "foot": 0.075, "down": 0.30})  # the old pinned numbers
            self.assertEqual(rec["drapeVersion"], 3)  # the retired version: never in drape-v1.json, refused for new imports
            res = subprocess.run(self.gen_cmd(tmp + "-x", "--legacy-skirt-duvet", "--frozen-duvet"), capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0"))
            self.assertNotEqual(res.returncode, 0)  # the two flags exclude each other



# ------------------------------------------------------------------------------------ step 4m-b: the frozen bedspread (yatak-ortusu)

SPREAD = "yatak-ortusu"
# the 4.2.3 bake's own numbers, from the 4m server receipts (docs/tasks/catalog/receipts/cv2-24-b4e-4.2.3/4m/yatak-ortusu-<w>.report.json `normalised`) and the manifest's counts:
# member -> (outer w, outer l, outer h, down, triangles, off-centre x of the bake)
SPREAD_TABLE = {"90": (1.311714, 1.534112, 0.334291, 0.29432, 9040, -0.0119), "100": (1.362497, 1.652793, 0.343696, 0.303803, 9716, -0.0115),
                "120": (1.57249, 1.630234, 0.315952, 0.276027, 10120, -0.0007), "140": (1.789429, 1.535833, 0.342191, 0.302285, 10136, -0.0291),
                "160": (2.018684, 1.646009, 0.336667, 0.296731, 10968, 0.0026), "180": (2.188238, 1.643851, 0.341263, 0.301337, 11336, 0.0099)}


def bedspread(member, colourway="pike-beyaz"):
    p = inputs()[0]["params"]
    return next(a for a in p["assets"] if a["leaf"] == SPREAD and a["member"] == member and a["colourway"] == colourway)


def spread_for(member, colourway="pike-beyaz", directory=None, pinned=None):
    ins, bed = inputs()
    return gen.frozen_duvet(ins["params"], bedspread(member, colourway), bed, directory, pinned, ins["sizes"])


class BedspreadLoaderTest(unittest.TestCase):
    def test_every_width_loads_verifies_and_matches_the_manifest(self):
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        for m in WIDTHS:
            fr = FD.load_frozen(m, leaf=SPREAD)
            e = man["files"][f"{SPREAD}-{m}"]
            self.assertEqual((fr["meshSha256"], fr["mesh"]["counts"], fr["manifestSha256"]), (e["sha256"], e["counts"], FD.PINNED_MANIFEST_SHA256))
            self.assertEqual(fr["tune"]["headOffsetM"], 0.55)
            self.assertEqual(fr["tune"]["reliefOnlyScale"], 0.3)
            self.assertFalse(fr["tune"]["smoothLook"])
            self.assertEqual(fr["stem"], f"{SPREAD}-{m}")
            self.assertEqual(e["leaf"], SPREAD)

    def test_the_two_leaves_never_read_each_others_files(self):
        self.assertNotEqual(FD.load_frozen("160")["meshSha256"], FD.load_frozen("160", leaf=SPREAD)["meshSha256"])
        self.assertEqual(FD.load_frozen("160")["entry"]["leaf"], "yorgan-nevresim")  # the default leaf is unchanged

    def test_a_tampered_bedspread_file_or_manifest_entry_is_refused_for_every_leaf_and_width(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            b = bytearray((d / f"{SPREAD}-140.bin").read_bytes())
            b[300] ^= 0x04
            (d / f"{SPREAD}-140.bin").write_bytes(bytes(b))
            for leaf, member in ((SPREAD, "140"), (SPREAD, "90"), ("yorgan-nevresim", "90")):  # the whole set must verify: a bad bedspread also stops the duvets
                with self.assertRaises(FD.FrozenError, msg=(leaf, member)):
                    FD.load_frozen(member, str(d), None, leaf)
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)

            def swap(man):
                man["files"][f"{SPREAD}-100"]["leaf"] = "yorgan-nevresim"

            pin = rewrite_manifest(d, swap)  # a consistent forger re-pins: the entry is still inconsistent
            with self.assertRaises(FD.FrozenError):
                FD.load_frozen("100", str(d), pin, SPREAD)
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            (d / f"{SPREAD}-160.bin").unlink()
            with self.assertRaises(FD.FrozenError) as cm:
                FD.load_frozen("160", str(d), None, SPREAD)
            self.assertIn("missing", str(cm.exception))

    def test_an_unknown_bedspread_width_is_refused(self):
        for member in ("110", "0", "", "../100", "160 "):
            with self.assertRaises(FD.FrozenError, msg=member):
                FD.load_frozen(member, leaf=SPREAD)


class BedspreadGatesTest(unittest.TestCase):
    def test_gates_match_the_bake_receipts_on_all_six_widths(self):
        for m in WIDTHS:
            fd = spread_for(m)
            w, l, h, down, tris, cx = SPREAD_TABLE[m]
            o = fd["info"]["outer"]
            for got, want in ((o["w"], w), (o["l"], l), (o["h"], h), (fd["info"]["down"], down)):
                self.assertAlmostEqual(got, want, delta=0.0006, msg=m)
            self.assertEqual(fd["gates"]["triangles"]["value"], tris)
            self.assertAlmostEqual(fd["info"]["placementError"]["x"], cx, delta=0.0006, msg=m)
            for name, g in fd["gates"].items():
                self.assertTrue(g["ok"], (m, name, g))
            g = fd["gates"]
            self.assertEqual(g["mattressPenetration"]["points"], 0)
            self.assertGreaterEqual(g["hemOutsideFrame"]["value"], 0.05)
            self.assertGreaterEqual(g["postFrameClearance"]["value"], 0.05)
            self.assertEqual(g["heightAboveRest"]["limit"], [0.02, 0.06])
            self.assertAlmostEqual(g["heightAboveRest"]["value"], 0.04, delta=0.001)  # the 1.2 cm shell plus the 2.4 cm loft and crown
            self.assertTrue(0.27 <= fd["info"]["down"] <= 0.31)  # the owner's 0.15-0.25 side hang plus the corner tips
            self.assertAlmostEqual(fd["fp"]["support"]["w"], fd["env"]["w"] + 0.025, places=6)
            self.assertAlmostEqual(fd["fp"]["support"]["l"], fd["env"]["l"] + 0.008 - 0.55, places=6)  # head offset 0.55 (D23), not 0.0
            self.assertTrue(all(v >= 0.17 for v in fd["facts"]["seatMinusDown"].values()), fd["facts"]["seatMinusDown"])

    def test_the_centring_deviation_is_pinned_and_the_spec_value_refuses_exactly_three_widths(self):
        """OPEN DEVIATION: spec / D23 say 0.010, the 4.2.3 bake settles the 90, 100 and 140 widths further off-centre (0.0119 / 0.0115 / 0.0291). The interim limit is a single constant; with the
        specified one those three cannot be generated. This test fails when someone changes the interim limit or re-bakes, so the decision is revisited on purpose.

        Relaxing the centring does NOT make all three widths acceptable: the engine puts the bbox centre on the support centre, so the cloth moves by the off-centre x relative to the bed. Re-placed
        that way the 90 and 100 still clear every frame gate, but the 140's hem outside the widest frame face drops below the 0.05 gate (0.0485), so the 140 needs a re-bake / a dropped width
        (or a relaxed hem gate) whatever the centring tolerance."""
        self.assertEqual(FD.BEDSPREAD_OFF_CENTRE_SPEC_M, 0.010)
        self.assertEqual(FD.BEDSPREAD_GATES["offCentreM"], 0.030)
        self.assertEqual(FD.GATES["offCentreM"], 0.005)  # the duvet's gate is unchanged
        over = {m for m in WIDTHS if spread_for(m)["gates"]["offCentre"]["value"] > FD.BEDSPREAD_OFF_CENTRE_SPEC_M}
        self.assertEqual(over, {"90", "100", "140"})
        self.assertAlmostEqual(max(spread_for(m)["gates"]["offCentre"]["value"] for m in WIDTHS), 0.0291, delta=0.0006)
        placed = {}
        for m in WIDTHS:  # the gates at the engine placement: the frozen vertices moved by the bake's off-centre x
            fd = spread_for(m)
            cx = fd["info"]["placementError"]["x"]
            sim = [(x - cx, y, z) for x, y, z in fd["frozen"]["mesh"]["verts"]]
            _, g = FD.frozen_gates(sim, fd["frozen"]["mesh"]["tris"], fd["info"], fd["env"], SPREAD)
            self.assertEqual(g["mattressPenetration"]["points"], 0, m)
            self.assertGreaterEqual(g["postFrameClearance"]["value"], FD.GATES["frameClearanceM"], m)
            placed[m] = g["hemOutsideFrame"]["value"]
        self.assertLess(placed["140"], FD.GATES["hemOutsideFrameM"])  # 0.0485: fails the hem gate at placement
        self.assertAlmostEqual(placed["140"], 0.0485, delta=0.0006)
        for m in ("90", "100", "120", "160", "180"):
            self.assertGreaterEqual(placed[m], FD.GATES["hemOutsideFrameM"], m)
        orig = FD.GATES_BY_LEAF[SPREAD]
        FD.GATES_BY_LEAF[SPREAD] = dict(orig, offCentreM=FD.BEDSPREAD_OFF_CENTRE_SPEC_M)
        try:
            for m in WIDTHS:
                if m in over:
                    with self.assertRaises(gen.ContractError, msg=m) as cm:
                        spread_for(m)
                    self.assertIn("offCentre", str(cm.exception))
                else:
                    spread_for(m)
        finally:
            FD.GATES_BY_LEAF[SPREAD] = orig

    def test_the_bedspread_gate_numbers_differ_from_the_duvets_only_in_centring_and_height_band(self):
        d, b = FD.GATES_BY_LEAF["yorgan-nevresim"], FD.GATES_BY_LEAF[SPREAD]
        self.assertEqual({k for k in d if d[k] != b[k]}, {"offCentreM", "heightAboveRestM"})
        self.assertEqual(d["heightAboveRestM"], (0.05, 0.20))
        self.assertEqual(b["heightAboveRestM"], (0.02, 0.06))

    def test_gates_fail_closed_on_a_bedspread_pushed_in_off_centre_too_thick_or_inverted(self):
        fd = spread_for("120")
        env, info = fd["env"], fd["info"]
        verts = [tuple(v) for v in fd["frozen"]["mesh"]["verts"]]
        tris = fd["frozen"]["mesh"]["tris"]
        g = lambda v, t=tris, i=info: FD.frozen_gates(v, t, i, env, SPREAD)[1]  # noqa: E731
        self.assertFalse(g([(x, y - 0.12, z) for x, y, z in verts])["mattressPenetration"]["ok"])
        self.assertFalse(g([(x, y - 0.30, z) for x, y, z in verts])["postFrameClearance"]["ok"])
        self.assertFalse(g(verts, i=dict(info, placementError={"x": 0.031, "z": 0.0}))["offCentre"]["ok"])  # over the interim limit
        self.assertTrue(g(verts, i=dict(info, placementError={"x": 0.029, "z": 0.0}))["offCentre"]["ok"])
        self.assertFalse(g(verts, i=dict(info, outer=dict(info["outer"], h=info["down"] + 0.07)))["heightAboveRest"]["ok"])  # thicker than 0.06
        self.assertFalse(g(verts, i=dict(info, outer=dict(info["outer"], h=info["down"] + 0.01)))["heightAboveRest"]["ok"])  # thinner than 0.02
        self.assertFalse(g(verts, i=dict(info, down=0.47))["floor"]["ok"])
        self.assertFalse(g(verts, t=[t[::-1] for t in tris])["outwardWinding"]["ok"])

    def test_the_bedspread_look_keeps_its_pattern_and_scales_only_the_relief(self):
        p = inputs()[0]["params"]
        for colourway, kind in (("pike-beyaz", "waffle"), ("kapitone-gri", "quilt")):
            a = bedspread("120", colourway)
            _, look, _ = gen.asset_view(p, a)
            got = FD.look_of(look, FD.load_frozen("120", leaf=SPREAD)["tune"])
            self.assertEqual(got["kind"], kind)  # not the duvet's satin override
            self.assertAlmostEqual(got["reliefM"], round(look["reliefM"] * 0.3, 6), places=9)
            self.assertEqual({k: v for k, v in got.items() if k != "reliefM"}, {k: v for k, v in look.items() if k != "reliefM"})
        _, dlook, _ = gen.asset_view(p, duvet("120"))
        self.assertEqual(FD.look_of(dlook, FD.load_frozen("120")["tune"])["kind"], "satin")  # the duvet is unchanged

    def test_uvs_are_the_frozen_metric_uvs_divided_by_the_looks_tile(self):
        for colourway, tile in (("pike-beyaz", 0.48), ("kapitone-mavi", 0.6)):
            fd = spread_for("160", colourway)
            raw = fd["frozen"]["mesh"]["uvs"]
            self.assertEqual(len(fd["mesh"]["uvs"]), len(raw))
            for (u, v), (ru, rv) in list(zip(fd["mesh"]["uvs"], raw))[:200]:
                self.assertAlmostEqual(u, ru / tile, places=6)
                self.assertAlmostEqual(v, rv / tile, places=6)

    def test_generation_input_is_deterministic(self):
        a, b = spread_for("140"), spread_for("140")
        self.assertEqual(json.dumps([a["mesh"], a["gates"], a["fp"]], sort_keys=True), json.dumps([b["mesh"], b["gates"], b["fp"]], sort_keys=True))

    def test_the_drape_file_entries_are_the_frozen_measurements(self):
        drape = json.loads((HERE / "drape-v1.json").read_text("utf-8"))
        for m in WIDTHS:
            fd = spread_for(m)
            for colourway in ("pike-beyaz", "pike-ekru", "kapitone-gri", "kapitone-mavi"):
                e = drape["assets"][f"{SPREAD}-{colourway}-{m}"]
                self.assertEqual((e["drape"], e["support"], e["outer"]), (fd["fp"]["drape"], fd["fp"]["support"], {"w": fd["fp"]["w"], "l": fd["fp"]["l"], "h": fd["fp"]["h"]}))
                self.assertEqual(e["leaf"], SPREAD)
                self.assertTrue(e["fold"] and e["realSize"])
        self.assertEqual(sum(1 for e in drape["assets"].values() if e["leaf"] == SPREAD), 24)


class BedspreadArrangementTest(unittest.TestCase):
    """Spec 4.2b.8 (4m-b): on every B1 bed the frozen bedspread at its engine spot, the fitted sheet (layer 0), the pillows at their head-zone spot and the throw (lifted by the bedspread's
    height above its rest plane, 0.04) are pairwise disjoint as 3D boxes. The sheet's 7 mm skin is exempt, as in the duvet's arrangement test. The bedspread's support starts 0.55 m after the
    mattress head end and the pillow box ends 0.54 m after it (D19, D23): the gap is thin, so it is asserted positive on every bed."""

    def test_bedspread_pillows_sheet_and_throw_are_pairwise_disjoint_on_the_48_b1_beds(self):
        ins, bed_params = inputs()
        p = ins["params"]
        pillows = [a for a in p["assets"] if a["leaf"] == "yastik" and a["colourway"] == "ranforce-gri"]
        throws = [a for a in p["assets"] if a["leaf"] == "battaniye" and a["colourway"] == "orgu-krem"]
        sheet_inputs = gen.read_sheet_inputs(str(PARAMS), str(HERE / "params-24i.json"))
        overlap = ArrangementTest.overlap
        min_gap = 1e9
        for ba in bed_params["assets"]:
            bed = gen.bed_box(bed_params, ba["style"], ba["size"])
            member = next(w["member"] for w in p["widths"] if w["bedSize"] == ba["size"])
            fp = gen.frozen_duvet(p, bedspread(member), bed_params, None, None, ins["sizes"])["fp"]
            seat = bed["seat"]
            info = gen.sheet_model(sheet_inputs, bed_params, member)["info"]
            sz = (-info["outer"]["w"] / 2, info["outer"]["w"] / 2)
            sz_z = (bed["zmax"] - info["outer"]["l"], bed["zmax"])
            sheet_box = (sz, (seat - info["down"], seat), sz_z)  # the 7 mm skin above the seat plane is exempt
            cz = bed["zmax"] - (fp["support"]["l"] - fp["drape"]["foot"]) / 2.0
            lift = fp["h"] - fp["drape"]["down"]
            spread = ((-fp["w"] / 2, fp["w"] / 2), (seat - fp["drape"]["down"], seat - fp["drape"]["down"] + fp["h"]), (cz - fp["l"] / 2, cz + fp["l"] / 2))
            support_top = ((-fp["support"]["w"] / 2, fp["support"]["w"] / 2), (seat, seat + lift), (bed["zmax"] - fp["support"]["l"], bed["zmax"]))
            for pa in pillows:
                pf = gen.footprint(p, pa)
                pl = gen.placement(bed, "pillow", pf)
                pillow_box = (pl["x"], (seat, seat + pf["h"]), pl["z"])
                min_gap = min(min_gap, spread[2][0] - pl["z"][1])  # the OUTER head rim (a few mm beyond the support head edge) against the pillow box
                self.assertFalse(overlap(support_top, pillow_box), (ba["assetId"], pa["assetId"], "support", support_top, pillow_box))
                for ta in throws:
                    tf = gen.footprint(p, ta)
                    tl = gen.placement(bed, "throw", tf)
                    throw_box = (tl["x"], (seat + lift, seat + lift + tf["h"]), tl["z"])
                    for nb, bb in (("support", support_top), (pa["assetId"], pillow_box), (ta["assetId"], throw_box)):
                        self.assertFalse(overlap(sheet_box, bb), (ba["assetId"], "sheet", nb))
                    self.assertFalse(overlap(pillow_box, throw_box), (ba["assetId"], pa["assetId"], ta["assetId"]))
                    self.assertFalse(overlap(spread, pillow_box), (ba["assetId"], pa["assetId"], "bedspread", spread, pillow_box))  # the outer bbox, head rim included
                    self.assertFalse(overlap(spread, throw_box), (ba["assetId"], ta["assetId"], "bedspread", spread, throw_box))
        # the outer bbox's head rim (a few mm beyond the support head edge) is the only part of the bedspread that can reach the pillow zone
        self.assertGreater(min_gap, 0.0)


@unittest.skipUnless(BLENDER, "no local Blender")
class BedspreadGenerationTest(unittest.TestCase):
    """Real generation of frozen bedspreads (no render, no solver) on the local Blender, like the duvet's GenerationTest."""
    IDS = ["yatak-ortusu-pike-beyaz-120", "yatak-ortusu-kapitone-mavi-160", "yatak-ortusu-pike-ekru-180"]

    @staticmethod
    def run_gen(out, only, *extra, env=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_bedding.py"), "--", "--params", str(PARAMS), "--out", out, "--allow-other-blender", "--no-render",
               "--only", ",".join(only), *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", **(env or {})))

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen24b2-4mb-")
        cls.a, cls.b = os.path.join(cls.tmp, "a"), os.path.join(cls.tmp, "b")
        for out in (cls.a, cls.b):
            res = cls.run_gen(out, cls.IDS)  # no flag: the frozen bedspread is the default
            if res.returncode != 0:
                raise RuntimeError(res.stdout[-2500:] + res.stderr[-2500:])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def receipt(self, aid, root=None):
        return json.loads((Path(root or self.a) / aid / "receipt.json").read_text("utf-8"))

    def test_repeated_generation_is_byte_identical_and_the_files_are_the_documented_ones(self):
        for aid in self.IDS:
            names = [f"{aid}.glb", f"{aid}.fold.glb", "receipt.json"]
            self.assertEqual(sorted(os.listdir(Path(self.a, aid))), sorted(names))
            for name in names:
                self.assertEqual((Path(self.a) / aid / name).read_bytes(), (Path(self.b) / aid / name).read_bytes(), name)

    def test_glb_geometry_matches_the_frozen_mesh_and_the_material_contract(self):
        ins, bed = inputs()
        for aid in self.IDS:
            glb = (Path(self.a) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(glb)
            a = next(x for x in ins["params"]["assets"] if x["assetId"] == aid)
            fd = gen.frozen_duvet(ins["params"], a, bed, None, None, ins["sizes"])
            o = fd["info"]["outer"]
            size = [round(st["max"][i] - st["min"][i], 6) for i in range(3)]
            for got, want in zip(size, (o["w"], o["h"], o["l"])):
                self.assertAlmostEqual(got, want, delta=0.001)
            self.assertAlmostEqual(st["min"][1], 0.0, delta=0.001)
            self.assertEqual(st["triangles"], fd["frozen"]["mesh"]["counts"]["tris"])
            self.assertLessEqual(len(glb), 4 * 1024 * 1024)
            self.assertEqual(len(set(st["primitiveMaterials"])), 1)
            self.assertIn("KHR_materials_sheen", st["extensionsUsed"])
            doc, _ = C.parse_glb(glb)
            self.assertEqual(len(doc["images"]), 3)

    def test_receipt_records_the_frozen_provenance_gates_and_generator_hashes(self):
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        want = json.loads((HERE / "drape-v1.json").read_text("utf-8"))["assets"]
        for aid in self.IDS:
            m = aid.rsplit("-", 1)[1]
            r = self.receipt(aid)
            e = man["files"][f"{SPREAD}-{m}"]
            self.assertEqual((r["geometry"], r["drapeVersion"]), ("frozen-cloth-v1", 4))
            self.assertEqual((r["clothMeshSha256"], r["clothManifestSha256"], r["clothImageDigest"], r["clothBlender"]), (e["sha256"], FD.file_sha256(FROZEN / "manifest.json"), man["imageDigest"], "4.2.3"))
            self.assertEqual((r["envelopeSha256"], r["clothSimSourceSha256"], r["clothParamsSha256"], r["clothSeed"]), (e["envelopeSha256"], e["simSourceSha256"]["combined"], e["paramsSha256"], e["seed"]))
            self.assertEqual((r["frozenDuvetSha256"], r["scriptSha256"]), (FD.file_sha256(HERE / "frozen_duvet.py"), gen.script_sha()))
            self.assertEqual((r["drape"], r["support"]), (want[aid]["drape"], want[aid]["support"]))  # the committed drape-v1.json entry is the measured one
            self.assertTrue(all(g["ok"] for g in r["measured"]["facts"]["gates"].values()))
            self.assertEqual(r["measured"]["facts"]["gates"]["heightAboveRest"]["limit"], [0.02, 0.06])
            self.assertEqual(r["measured"]["triangles"], e["counts"]["tris"])
            self.assertAlmostEqual(r["support"]["l"], gen.width_of(inputs()[0]["params"], m)["l"] + 0.008 - 0.55, places=6)
            self.assertEqual(r["restPlaneY"], r["drape"]["down"])
            self.assertEqual((r["fold"]["layers"], r["fold"]["layerT"]), (8, 0.008))  # the folded model is unchanged

    def test_a_tampered_set_is_refused_before_anything_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = copy_set(tmp)
            b = bytearray((d / f"{SPREAD}-120.bin").read_bytes())
            b[200] ^= 0x10
            (d / f"{SPREAD}-120.bin").write_bytes(bytes(b))
            out = os.path.join(tmp, "out")
            res = self.run_gen(out, [self.IDS[0]], "--frozen-dir", str(d))
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("cannot use the frozen yatak-ortusu mesh", res.stdout + res.stderr)
            self.assertEqual(os.listdir(out), [])

    def test_the_legacy_flag_keeps_the_pinned_skirt_bedspread_and_each_flag_only_drops_its_own_leaf(self):
        with tempfile.TemporaryDirectory() as tmp:
            both = [self.IDS[0], "yorgan-nevresim-ranforce-gri-100"]
            res = self.run_gen(tmp + "/legacy", both, "--legacy-skirt-bedspread")
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            sk = json.loads(Path(tmp, "legacy", self.IDS[0], "receipt.json").read_text("utf-8"))
            self.assertNotIn("geometry", sk)
            self.assertEqual(sk["drapeVersion"], 3)  # the retired version: never in drape-v1.json, refused for new imports
            self.assertEqual(sk["drape"], {"side": 0.055, "foot": 0.055, "down": 0.38})  # the old pinned numbers
            self.assertEqual(json.loads(Path(tmp, "legacy", both[1], "receipt.json").read_text("utf-8"))["geometry"], "frozen-cloth-v1")  # the duvet stays frozen
            res = self.run_gen(tmp + "/legacy-duvet", both, "--legacy-skirt-duvet")
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            self.assertEqual(json.loads(Path(tmp, "legacy-duvet", self.IDS[0], "receipt.json").read_text("utf-8"))["geometry"], "frozen-cloth-v1")  # the bedspread stays frozen
            self.assertNotIn("geometry", json.loads(Path(tmp, "legacy-duvet", both[1], "receipt.json").read_text("utf-8")))
            res = self.run_gen(tmp + "/x", both, "--legacy-skirt-duvet", "--legacy-skirt-bedspread")
            self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
            for aid in both:
                self.assertNotIn("geometry", json.loads(Path(tmp, "x", aid, "receipt.json").read_text("utf-8")))


if __name__ == "__main__":
    unittest.main()
