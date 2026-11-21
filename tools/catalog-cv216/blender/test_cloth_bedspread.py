"""CV2-24 step 4m tests: the bedspread (`yatak-ortusu`) rebuilt as a thin slab in the cloth script (pure Python, no Blender; spec CV2-24 §4.2b.3, D19, D23).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_cloth_bedspread.py'

The Blender side (simulation, gates, the frozen file) runs on the 4.2.3 image (server bake, step 4m); these tests pin the tune decisions and the guarantees
that the duvet's frozen bake cannot be disturbed by the bedspread options.
"""
import importlib.util
import json
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


CD = _load("gen_cloth_drape_bedspread_t", HERE / "cloth_drape" / "gen_cloth_drape.py")
FZ = _load("cloth_freeze_bedspread_t", HERE / "cloth_drape" / "freeze.py")
import gen_bedding as GB  # noqa: E402
import gen_bed as G  # noqa: E402

FROZEN = HERE / "cloth_drape" / "frozen" / "cloth-drape-v1"


def tune_of(leaf):
    t = dict(CD.COMMON)
    t.update(CD.DEFAULTS[leaf])
    t["tileM"] = 0.5
    return t


class BedspreadTuneTest(unittest.TestCase):
    def setUp(self):
        self.t = tune_of("yatak-ortusu")
        self.inputs, self.bed = CD.load_inputs()

    def test_thin_slab_decisions(self):
        t = self.t
        self.assertEqual((t["collider"], t["tentShape"]), ("tent", "plateau"))  # the duvet's slab method, never the old single sheet on the bed
        self.assertEqual(t["turnDownM"], 0.0)  # D19: no turn-down
        self.assertTrue(t["cornerMap"])  # smooth mapped foot corners, not dropped grid nodes (the old ragged r 0.30 corners)
        self.assertTrue(t["fittedSheet"])  # simulated against the fitted-sheet envelope (the gates inflate the mattress by the 7 mm skin)
        self.assertTrue(0.010 <= t["thicknessM"] <= 0.015)  # spec 4.2b.3: 1-1.5 cm
        self.assertFalse(t["smoothLook"])  # keeps the pike / kapitone pattern ...
        self.assertEqual(t["reliefOnlyScale"], 0.3)  # ... with the duvet's relief scale
        self.assertTrue(t["perturbSymmetric"])

    def test_head_offset_clears_the_pillow_zone(self):
        # D19: the head end does not go under the pillows. The pillows end at bbox.zmin + HEAD_ZONE_OFFSET + PILLOW_ALONG on every B1 bed; relative to the
        # mattress head end z0 that is 0.54 m. The bedspread starts at z0 + headOffset.
        for st in ("baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve"):
            for size in ("90x190", "160x200"):
                d = G.derive(self.bed, st, size)
                pillow_end = d["zmin"] + GB.HEAD_ZONE_OFFSET + GB.PILLOW_ALONG - d["z0"]
                self.assertLessEqual(pillow_end, self.t["headOffsetM"], (st, size))
        self.assertEqual(self.t["headOffsetM"], CD.DEFAULTS["yorgan-nevresim"]["headOffsetM"])

    def test_plateau_face_covers_the_hang(self):
        env = CD.envelope(self.inputs, self.bed, "160")
        tp = CD.tent_profile(env, self.t)
        face_bottom = max(y for y, _, _ in tp["samples"]) - self.t["tentLoftM"]  # below the mattress top
        hang = self.t["hemExtraM"] + self.t["plateauEdgeR"] - self.t["tentLoftM"]  # straight hang below the mattress top at the plateau edge
        self.assertGreaterEqual(face_bottom, hang)
        wp, lp = CD.tent_sheet_size(env, self.t)
        self.assertGreater(wp, env["w"] + 2 * (env["hxMax"] - env["w"] / 2))

    def test_perturbation_is_mirror_symmetric(self):
        env = CD.envelope(self.inputs, self.bed, "160")
        seed = 12345
        for x in (0.85, 0.9, 1.0, 1.05):
            for z in (0.3, 0.9, 1.05, 1.15, 1.25):
                self.assertEqual(CD.perturbation(seed, self.t, env, x, z), CD.perturbation(seed, self.t, env, -x, z), (x, z))


class DuvetUnchangedTest(unittest.TestCase):
    """The bedspread options are off for the duvet, so its frozen bake (cloth-drape-v1) still describes the code."""

    def test_duvet_tune_has_no_bedspread_options(self):
        d = CD.DEFAULTS["yorgan-nevresim"]
        for k in ("perturbSymmetric", "plateauFaceDepthM", "reliefOnlyScale"):
            self.assertNotIn(k, d)
            self.assertNotIn(k, CD.COMMON)

    def test_duvet_perturbation_keeps_its_asymmetry(self):
        ins, bed = CD.load_inputs()
        env = CD.envelope(ins, bed, "160")
        t = tune_of("yorgan-nevresim")
        self.assertNotEqual(CD.perturbation(7, t, env, 1.0, 1.15), CD.perturbation(7, t, env, -1.0, 1.15))

    def test_duvet_envelope_hash_still_matches_the_frozen_manifest(self):
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        ins, bed = CD.load_inputs()
        for stem, e in man["files"].items():
            if e["leaf"] != "yorgan-nevresim":
                continue
            env = CD.envelope(ins, bed, e["member"])
            env["inflate"] = e["tune"]["sheetOffsetM"] + e["tune"]["sheetThickM"]
            self.assertEqual(FZ.envelope_sha(CD, env, e["tune"]), e["envelopeSha256"], stem)


if __name__ == "__main__":
    unittest.main()


class MemberOverrideTest(unittest.TestCase):
    """Step 4m-c: the per-width override touches only the 140 bedspread; every other frozen entry's tune is exactly what the code produces today."""

    def test_only_the_140_bedspread_is_overridden(self):
        self.assertEqual(set(CD.MEMBER_DEFAULTS), {("yatak-ortusu", "140")})
        o = CD.MEMBER_DEFAULTS[("yatak-ortusu", "140")]
        self.assertEqual(o, {"plateauOverSideM": 0.10, "plateauOverFootM": 0.10})
        for k in o:  # an existing bedspread key, not a new option (no SIM function changes)
            self.assertIn(k, CD.DEFAULTS["yatak-ortusu"])
        for k in ("headOffsetM", "sheetOffsetM", "sheetThickM", "reliefOnlyScale", "smoothLook", "tileM", "thicknessM"):  # keys the 4m-b generator / look read
            self.assertNotIn(k, o)

    def test_the_other_frozen_entries_still_describe_the_code(self):
        man = json.loads((FROZEN / "manifest.json").read_text("utf-8"))
        ins, bed = CD.load_inputs()
        for stem, e in sorted(man["files"].items()):
            t = dict(CD.COMMON)
            t.update(CD.DEFAULTS[e["leaf"]])
            t.update(CD.MEMBER_DEFAULTS.get((e["leaf"], e["member"]), {}))
            t["tileM"] = e["tune"]["tileM"]
            if stem == "yatak-ortusu-140":  # the step 4m bake (8 cm plateau) until the 4m-c re-bake is merged, then the override
                before = dict(t, plateauOverSideM=CD.DEFAULTS["yatak-ortusu"]["plateauOverSideM"], plateauOverFootM=CD.DEFAULTS["yatak-ortusu"]["plateauOverFootM"])
                self.assertIn(e["tune"], (t, before))
                continue
            self.assertEqual(t, e["tune"], stem)
            env = CD.envelope(ins, bed, e["member"])
            env["inflate"] = t["sheetOffsetM"] + t["sheetThickM"]
            self.assertEqual(FZ.envelope_sha(CD, env, t), e["envelopeSha256"], stem)


class ManifestMergeTest(unittest.TestCase):
    """Step 4m pin discipline: adding the bedspread files to cloth-drape-v1 must carry every duvet entry over unchanged (`freeze.py manifest --keep-from`)."""

    def _meta(self, d, stem, leaf, member, data):
        (Path(d) / f"{stem}.bin").write_bytes(data)
        meta = {"leaf": leaf, "member": member, "meshSha256": FZ.sha256(data), "envelopeSha256": "e" * 64, "paramsSha256": "p" * 64,
                "simSourceSha256": {"combined": "c" * 64}, "scriptSha256": "s" * 64, "tune": {}, "seed": 1, "blender": "4.2.3", "runs": []}
        (Path(d) / f"{stem}.meta.json").write_text(json.dumps(meta))

    def test_keep_from_accepts_an_added_leaf_and_rejects_a_changed_entry(self):
        import tempfile
        mesh = FZ.encode_mesh([(0, 0, 0), (1, 0, 0), (0, 0, 1)], [(0, 1, 2)], [(0, 0), (1, 0), (0, 1)])
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as r1, tempfile.TemporaryDirectory() as r2:
            self._meta(d, "yorgan-nevresim-90", "yorgan-nevresim", "90", mesh)
            Path(r1, "yorgan-nevresim-90.report.json").write_text("{}")
            old = FZ.build_manifest(d, "sha256:x", "y", r1)
            Path(d, "manifest.json").write_bytes(FZ.manifest_bytes(old))
            self._meta(d, "yatak-ortusu-90", "yatak-ortusu", "90", mesh + b"")
            Path(r2, "yatak-ortusu-90.report.json").write_text("{}")
            new = FZ.build_manifest(d, "sha256:x", "y", [r1, r2])
            self.assertEqual(FZ.kept_entries(old, new), [])
            self.assertEqual(new["files"]["yatak-ortusu-90"]["serverReceipt"]["file"], "yatak-ortusu-90.report.json")
            self.assertEqual(FZ.main(["manifest", "--dir", d, "--image-digest", "sha256:x", "--archive-sha256", "y", "--receipts-dir", r1, "--receipts-dir", r2,
                                      "--keep-from", str(Path(d, "manifest.json"))]), 0)
            changed = FZ.build_manifest(d, "sha256:other", "y", [r1, r2])
            self.assertIn("<manifest>.imageDigest", FZ.kept_entries(old, changed))
            without = FZ.build_manifest(d, "sha256:x", "y", [r2])  # the duvet's receipt not found: its entry changes
            self.assertEqual(FZ.kept_entries(old, without), ["yorgan-nevresim-90"])

    def test_replace_accepts_exactly_one_rebaked_entry(self):
        """Step 4m-c: the 140 bedspread re-bake replaces only `yatak-ortusu-140` (`freeze.py manifest --keep-from OLD --replace yatak-ortusu-140`); any other
        changed / added entry, a manifest-level change, or a replace that changed nothing is refused and nothing is written."""
        import tempfile
        mesh = FZ.encode_mesh([(0, 0, 0), (1, 0, 0), (0, 0, 1)], [(0, 1, 2)], [(0, 0), (1, 0), (0, 1)])
        mesh2 = FZ.encode_mesh([(0, 0, 0), (2, 0, 0), (0, 0, 1)], [(0, 1, 2)], [(0, 0), (1, 0), (0, 1)])
        stems = (("yorgan-nevresim-140", "yorgan-nevresim", "140"), ("yatak-ortusu-120", "yatak-ortusu", "120"), ("yatak-ortusu-140", "yatak-ortusu", "140"))
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as r_old, tempfile.TemporaryDirectory() as r_new:
            for stem, leaf, member in stems:
                self._meta(d, stem, leaf, member, mesh)
                Path(r_old, f"{stem}.report.json").write_text("{}")
            old = FZ.build_manifest(d, "sha256:x", "y", r_old)
            old_path = Path(r_old, "manifest.old.json")
            old_path.write_bytes(FZ.manifest_bytes(old))
            args = ["manifest", "--dir", d, "--image-digest", "sha256:x", "--archive-sha256", "y", "--receipts-dir", r_new, "--receipts-dir", r_old,
                    "--keep-from", str(old_path)]
            # nothing re-baked yet: a replace that changes nothing is refused
            self.assertIn("yatak-ortusu-140: unchanged (the re-baked files were not copied in)", FZ.kept_entries(old, FZ.build_manifest(d, "sha256:x", "y", [r_new, r_old]), "yatak-ortusu-140"))
            self.assertEqual(FZ.main(args + ["--replace", "yatak-ortusu-140"]), 1)
            self.assertFalse(Path(d, "manifest.json").exists())
            # the 140 re-baked (new bytes + its new receipt, found first): accepted, the other entries are byte-identical
            self._meta(d, "yatak-ortusu-140", "yatak-ortusu", "140", mesh2)
            Path(r_new, "yatak-ortusu-140.report.json").write_text('{"rebake": 1}')
            new = FZ.build_manifest(d, "sha256:x", "y", [r_new, r_old])
            self.assertEqual(FZ.kept_entries(old, new, "yatak-ortusu-140"), [])
            self.assertEqual(new["files"]["yatak-ortusu-140"]["serverReceipt"]["sha256"], FZ.sha256(b'{"rebake": 1}'))
            for stem in ("yorgan-nevresim-140", "yatak-ortusu-120"):
                self.assertEqual(new["files"][stem], old["files"][stem])
            self.assertEqual(FZ.kept_entries(old, new), ["yatak-ortusu-140"])  # without --replace the plain --keep-from still refuses it
            stale = FZ.build_manifest(d, "sha256:x", "y", [r_old, r_new])  # receipts in the wrong order: the OLD 140 report would be pinned
            self.assertEqual(FZ.kept_entries(old, stale, "yatak-ortusu-140"), ["yatak-ortusu-140: server receipt unchanged (list the re-bake's receipts directory first)"])
            self.assertEqual(FZ.main(args + ["--replace", "yatak-ortusu-140"]), 0)
            self.assertEqual(json.loads(Path(d, "manifest.json").read_text())["files"], new["files"])
            Path(d, "manifest.json").unlink()
            # replacing a different stem than the one re-baked is refused (the 140 counts as a changed entry)
            self.assertEqual(FZ.kept_entries(old, new, "yatak-ortusu-120"), ["yatak-ortusu-120: unchanged (the re-baked files were not copied in)", "yatak-ortusu-140"])
            # a second changed entry is refused
            self._meta(d, "yatak-ortusu-120", "yatak-ortusu", "120", mesh2)
            self.assertEqual(FZ.kept_entries(old, FZ.build_manifest(d, "sha256:x", "y", [r_new, r_old]), "yatak-ortusu-140"), ["yatak-ortusu-120"])
            self.assertEqual(FZ.main(args + ["--replace", "yatak-ortusu-140"]), 1)
            self.assertFalse(Path(d, "manifest.json").exists())
            self._meta(d, "yatak-ortusu-120", "yatak-ortusu", "120", mesh)
            # an added entry, a manifest-level change, an unknown stem, --replace without --keep-from: all refused
            self._meta(d, "yatak-ortusu-200", "yatak-ortusu", "200", mesh)
            self.assertEqual(FZ.kept_entries(old, FZ.build_manifest(d, "sha256:x", "y", [r_new, r_old]), "yatak-ortusu-140"),
                             ["yatak-ortusu-200: added (a --replace merge may not add entries)"])
            for ext in (".bin", ".meta.json"):
                Path(d, "yatak-ortusu-200" + ext).unlink()
            self.assertEqual(FZ.kept_entries(old, FZ.build_manifest(d, "sha256:other", "y", [r_new, r_old]), "yatak-ortusu-140"), ["<manifest>.imageDigest"])
            self.assertEqual(FZ.kept_entries(old, new, "yatak-ortusu-999"), ["yatak-ortusu-999: not in the previous manifest (nothing to replace)", "yatak-ortusu-140"])
            self.assertEqual(FZ.main(["manifest", "--dir", d, "--image-digest", "sha256:x", "--archive-sha256", "y", "--replace", "yatak-ortusu-140"]), 2)
            self.assertFalse(Path(d, "manifest.json").exists())
