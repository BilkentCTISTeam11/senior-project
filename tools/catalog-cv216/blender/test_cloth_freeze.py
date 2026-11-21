"""CV2-24 step 4g tests: byte-canonical frozen cloth meshes, the manifest and the verifier (pure Python, no Blender; spec CV2-24 rev 15 §4.2b.2).

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_cloth_freeze.py'

The CI guard for the frozen bytes is `FrozenSetTest`: when `cloth_drape/frozen/cloth-drape-v1/manifest.json` exists, every listed file must hash to the
pinned sha256 and decode to the pinned counts, and no unlisted .bin may exist. Until the server run of step 4g has produced the files the test is skipped.
"""
import copy
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
CLOTH = HERE / "cloth_drape"
FROZEN = CLOTH / "frozen" / "cloth-drape-v1"


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


FZ = _load("cloth_freeze_t", CLOTH / "freeze.py")
sys.path.insert(0, str(HERE))
CD = _load("gen_cloth_drape_t", CLOTH / "gen_cloth_drape.py")


def _mesh():
    verts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 0.1234567, 1.0), (0.0, 0.0, 1.0), (0.5, -0.25, 0.5)]
    faces = [(0, 1, 2, 3), (0, 3, 4)]
    uvs = [(x, z) for x, _, z in verts]
    return verts, faces, uvs


def _write_set(d, n=2):
    for k in range(n):
        verts, faces, uvs = _mesh()
        verts = [(x + k, y, z) for x, y, z in verts]
        data = FZ.encode_mesh(verts, faces, uvs)
        stem = f"yorgan-nevresim-{90 + 10 * k}"
        (Path(d) / f"{stem}.bin").write_bytes(data)
        meta = {"leaf": "yorgan-nevresim", "member": str(90 + 10 * k), "meshSha256": FZ.sha256(data), "envelopeSha256": "e" * 64, "paramsSha256": "p" * 64,
                "simSourceSha256": {"combined": "c" * 64}, "scriptSha256": "s" * 64, "tune": {"gridM": 0.03}, "seed": 7, "blender": "4.2.3",
                "runs": [{"glbSha256": "g" * 64}]}
        (Path(d) / f"{stem}.meta.json").write_text(json.dumps(meta))


class EncodingTest(unittest.TestCase):
    def test_roundtrip_and_canonical_bytes(self):
        verts, faces, uvs = _mesh()
        a, b = FZ.encode_mesh(verts, faces, uvs), FZ.encode_mesh(verts, faces, uvs)
        self.assertEqual(a, b)
        self.assertEqual(a[:4], b"CDM1")
        m = FZ.decode_mesh(a)
        self.assertEqual(m["counts"], {"verts": 5, "tris": 3})  # the quad fan-triangulated into 2, plus the triangle
        self.assertEqual(m["tris"], [(0, 1, 2), (0, 2, 3), (0, 3, 4)])
        for p, q in zip(m["verts"], verts):
            for i in range(3):
                self.assertAlmostEqual(p[i], q[i], delta=5e-7)
        self.assertEqual(len(a), 64 + 4 * (3 * 5 + 3 * 3 + 2 * 5))

    def test_micrometre_rounding_is_stable(self):
        # values that differ only below 0.5 micrometre encode to the same bytes (the float noise of a solver run does not leak into the hash)
        v1, f, u = _mesh()
        v2 = [(x + 1e-8, y - 2e-8, z) for x, y, z in v1]
        self.assertEqual(FZ.encode_mesh(v1, f, u), FZ.encode_mesh(v2, f, u))

    def test_rejects_bad_input(self):
        verts, faces, uvs = _mesh()
        with self.assertRaises(ValueError):
            FZ.encode_mesh(verts, [(0, 1, 9)], uvs)
        with self.assertRaises(ValueError):
            FZ.encode_mesh(verts, faces, uvs[:-1])

    def test_decode_rejects_malformed(self):
        data = FZ.encode_mesh(*_mesh())
        for bad in (b"XXXX" + data[4:], data[:-4], data[:30] + b"\x01" + data[31:], data[:10]):
            with self.assertRaises(ValueError):
                FZ.decode_mesh(bad)


class ManifestTest(unittest.TestCase):
    def test_manifest_and_verify(self):
        with tempfile.TemporaryDirectory() as d:
            _write_set(d)
            man = FZ.build_manifest(d, "sha256:8d97f648", "3a64efd1")
            Path(d, "manifest.json").write_bytes(FZ.manifest_bytes(man))
            self.assertEqual(FZ.verify(d), [])
            self.assertEqual(sorted(man["files"]), ["yorgan-nevresim-100", "yorgan-nevresim-90"])
            e = man["files"]["yorgan-nevresim-90"]
            for k in ("sha256", "counts", "envelopeSha256", "paramsSha256", "simSourceSha256", "scriptSha256", "tune", "seed", "blender"):
                self.assertIn(k, e)
            self.assertIn("CC0-1.0", man["licence"])
            self.assertEqual(man["imageDigest"], "sha256:8d97f648")
            self.assertEqual(FZ.main(["verify", "--dir", d]), 0)

    def test_verify_rejects_tampering(self):
        with tempfile.TemporaryDirectory() as d:
            _write_set(d)
            Path(d, "manifest.json").write_bytes(FZ.manifest_bytes(FZ.build_manifest(d, "x", "y")))
            p = Path(d, "yorgan-nevresim-90.bin")
            data = bytearray(p.read_bytes())
            data[100] ^= 0x01  # one flipped bit in a vertex coordinate
            p.write_bytes(bytes(data))
            self.assertTrue(any("bytes differ" in b for b in FZ.verify(d)))
            self.assertEqual(FZ.main(["verify", "--dir", d]), 1)

    def test_verify_rejects_missing_and_unlisted(self):
        with tempfile.TemporaryDirectory() as d:
            _write_set(d)
            Path(d, "manifest.json").write_bytes(FZ.manifest_bytes(FZ.build_manifest(d, "x", "y")))
            os.remove(Path(d, "yorgan-nevresim-100.bin"))
            Path(d, "extra.bin").write_bytes(FZ.encode_mesh(*_mesh()))
            bad = FZ.verify(d)
            self.assertTrue(any("missing" in b for b in bad))
            self.assertTrue(any("not in the manifest" in b for b in bad))

    def test_verify_rejects_tampered_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            _write_set(d)
            man = FZ.build_manifest(d, "x", "y")
            man2 = copy.deepcopy(man)
            man2["files"]["yorgan-nevresim-90"]["counts"]["tris"] += 1
            self.assertTrue(any("counts" in b for b in FZ.verify(d, man2)))

    def test_meta_sha_mismatch_refused(self):
        with tempfile.TemporaryDirectory() as d:
            _write_set(d, 1)
            meta = json.loads(Path(d, "yorgan-nevresim-90.meta.json").read_text())
            meta["meshSha256"] = "0" * 64
            Path(d, "yorgan-nevresim-90.meta.json").write_text(json.dumps(meta))
            with self.assertRaises(ValueError):
                FZ.build_manifest(d, "x", "y")


class InputHashTest(unittest.TestCase):
    def setUp(self):
        self.inputs, self.bed = CD.load_inputs()
        self.tune = dict(CD.COMMON)
        self.tune.update(CD.DEFAULTS["yorgan-nevresim"])
        self.env = CD.envelope(self.inputs, self.bed, "160")
        self.env["inflate"] = self.tune["sheetOffsetM"] + self.tune["sheetThickM"]

    def test_envelope_hash_is_deterministic_and_sensitive(self):
        a = FZ.envelope_sha(CD, self.env, self.tune)
        self.assertEqual(a, FZ.envelope_sha(CD, dict(self.env), dict(self.tune)))
        env2 = dict(self.env)
        b = list(env2["boxes"][0])
        b[2] += 0.001  # one frame box 1 mm wider
        env2["boxes"] = [tuple(b)] + list(env2["boxes"][1:])
        self.assertNotEqual(a, FZ.envelope_sha(CD, env2, self.tune))
        t2 = dict(self.tune, sheetOffsetM=0.005)
        self.assertNotEqual(a, FZ.envelope_sha(CD, self.env, t2))
        t3 = dict(self.tune, plateauOverSideM=0.13)
        self.assertNotEqual(a, FZ.envelope_sha(CD, self.env, t3))

    def test_params_and_source_hashes(self):
        p = FZ.params_sha(str(HERE))
        self.assertEqual(len(p), 64)
        self.assertEqual(p, FZ.params_sha(str(HERE)))
        h = FZ.sim_source_hashes(CD)
        for name in FZ.SIM_FUNCTIONS:
            self.assertIsNotNone(h[name], name)
        self.assertEqual(h["combined"], FZ.sim_source_hashes(CD)["combined"])

    def test_default_duvet_tune_is_rev16b(self):
        # the frozen set is built with the owner-accepted rev 16b defaults; the rev 17 options must stay off
        t = self.tune
        self.assertEqual((t["tentShape"], t["headOffsetM"], t["thicknessM"], t["bending"]), ("plateau", 0.55, 0.06, 2.0))
        self.assertFalse(t["soften"] or t["foldBand"] or t["tentFootCornerR"])


@unittest.skipUnless((FROZEN / "manifest.json").exists(), "frozen set not produced yet (step 4g server run)")
class FrozenSetTest(unittest.TestCase):
    def test_frozen_bytes_match_the_manifest(self):
        self.assertEqual(FZ.verify(str(FROZEN)), [])

    def test_frozen_set_is_the_six_duvets_and_six_bedspreads(self):
        man = json.loads((FROZEN / "manifest.json").read_text())
        widths = (90, 100, 120, 140, 160, 180)
        self.assertEqual(sorted(man["files"]), sorted([f"yorgan-nevresim-{w}" for w in widths] + [f"yatak-ortusu-{w}" for w in widths]))  # step 4m
        self.assertTrue(man["imageDigest"].startswith("sha256:8d97f648"))
        for e in man["files"].values():
            self.assertEqual(e["blender"], "4.2.3")


if __name__ == "__main__":
    unittest.main()
