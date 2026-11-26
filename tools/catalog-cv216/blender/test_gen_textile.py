"""CV2-16g3a tests of gen_textile.py (curtain pairs) and the textile parts of gen_common.py.

    python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_textile.py'

The params / pure-GLB tests need no Blender. The generation tests run a local Blender (env BLENDER, else /opt/homebrew/bin/blender, else
`blender` on PATH) and are skipped when there is none; in CI they run in the pinned image (`renoda/blender:4.2.3`).
"""
import copy
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
SPEC = importlib.util.spec_from_file_location("gen_textile", HERE / "gen_textile.py")
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)
C = gen.C
import test_gen_16g as T16  # noqa: E402  (helpers only; its test classes are not imported into this module)

PARAMS = HERE / "params-16g-g3a.json"
REPO = HERE.parents[2]
GLASS_TS = REPO / "apps" / "web" / "src" / "editor" / "three" / "glassMaterial.ts"
BLENDER = T16.find_blender()
MAX_TRIANGLES = 25000
MAX_BYTES = 5 * 1024 * 1024


def params():
    return json.loads(PARAMS.read_text("utf-8"))


def web_is_glass_name():
    """The web's `isGlassName`, re-derived from glassMaterial.ts (word lists read from the source, rule re-implemented)."""
    src = GLASS_TS.read_text("utf-8")
    glass = set(re.findall(r"'([^']+)'", re.search(r"GLASS_WORDS = new Set\(\[(.*?)\]\)", src, re.S).group(1)))
    frame = set(re.findall(r"'([^']+)'", re.search(r"FRAME_WORDS = new Set\(\[(.*?)\]\)", src, re.S).group(1)))

    def words(name):
        s = re.sub(r"([a-z\d])([A-Z])", r"\1 \2", name)
        s = re.sub(r"([A-Z])([A-Z][a-z])", r"\1 \2", s)
        return [w.lower() for w in re.split(r"[^A-Za-z\d]+|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])", s) if w]

    def is_glass(name):
        w = words(name)
        idx = next((i for i, x in enumerate(w) if x in glass or x.startswith("glass") or x.startswith("glaz")), -1)
        return idx >= 0 and not any(x in frame for x in w[idx + 1 :])

    return is_glass, glass


def png_color_type(blob):
    return blob[25]


def doc_images(doc, binary):
    out = {}
    for im in doc.get("images", []):
        view = doc["bufferViews"][im["bufferView"]]
        out[im["name"]] = binary[view["byteOffset"] : view["byteOffset"] + view["byteLength"]]
    return out


class ParamsTest(unittest.TestCase):
    def test_module_does_not_import_bpy(self):
        self.assertNotIn("bpy", sys.modules)

    def test_committed_params_are_valid(self):
        p = gen.validate_params(params())
        self.assertEqual(len(p["assets"]), 33)
        self.assertEqual(sorted(p["looks"]), ["kadife-fon", "keten-fon", "kruse-tul", "santuk-tul"])
        self.assertEqual({a["width"] for a in p["assets"]}, {1.4, 2.0, 2.8})
        self.assertEqual({a["length"] for a in p["assets"]}, {2.5})
        counts = {}
        for a in p["assets"]:
            counts[a["look"]] = counts.get(a["look"], 0) + 1
            self.assertRegex(a["assetId"], r"^perde-[a-z0-9-]+-(140|200|280)$")
        self.assertEqual(counts, {"santuk-tul": 9, "kruse-tul": 6, "keten-fon": 9, "kadife-fon": 9})
        self.assertEqual(set(p["looks"]["santuk-tul"]["colours"]), {"ekru", "beyaz", "krem"})
        self.assertEqual(set(p["looks"]["kruse-tul"]["colours"]), {"beyaz", "ekru"})
        self.assertEqual(set(p["looks"]["keten-fon"]["colours"]), {"bej", "acik-gri", "antrasit"})
        self.assertEqual(set(p["looks"]["kadife-fon"]["colours"]), {"gri", "bordo", "zumrut"})
        self.assertIn("perde-santuk-tul-ekru-200", [a["assetId"] for a in p["assets"]])
        self.assertEqual(p["render"]["px"], 1024)
        self.assertEqual(p["licence"]["id"], "CC0-1.0")

    def test_material_names_are_not_glass_words(self):
        is_glass, glass_words = web_is_glass_name()
        self.assertTrue({"glass", "cam", "cami", "pane", "glazing"} <= glass_words)
        p = params()
        names = [p["tape"]["materialName"], p["ring"]["materialName"], p["carrier"]["materialName"]]
        for f in p["fabrics"].values():
            names += [f["materialName"], f["hemMaterialName"]]
        self.assertGreaterEqual(len(names), 9)
        for n in names:
            self.assertFalse(is_glass(n), n)
            self.assertFalse(gen.looks_like_glass(n), n)
        # the in-script mirror agrees with the web rule on a sample of glassy and innocent names
        for n in ("Glass", "GlassFrosted", "WindowPane_02", "KapiCam", "Cami", "Glazing", "Glaze1", "Panel", "Camera", "Sheer", "Velvet", "Ring", "Tape",
                  "Gauze", "Linen", "Carrier", "CamFrame", "GlassFrame", "Pane2"):
            self.assertEqual(gen.looks_like_glass(n), is_glass(n), n)

    def test_mutations_are_rejected(self):
        def bad(mutate):
            p = params()
            mutate(p)
            with self.assertRaises(gen.ParamsError):
                gen.validate_params(p)

        bad(lambda p: p.update(extra=1))
        bad(lambda p: p.update(blender="4.1.0"))
        bad(lambda p: p["render"].update(px=640))
        bad(lambda p: p["bake"].update(baseColorPx=4096))
        bad(lambda p: p["bake"].update(ormPx=2048))
        bad(lambda p: p["bake"].update(ormPx=1000))
        bad(lambda p: p["geometry"].update(maxTriangles=30000))
        bad(lambda p: p["geometry"].update(hemHeight=0.2))
        bad(lambda p: p["geometry"].update(overlapM=[0.0, 0.05]))
        bad(lambda p: p["geometry"].update(jitter=[0.05, 0.1]))
        bad(lambda p: p["fabrics"]["santuk"].update(alpha=0.8))
        bad(lambda p: p["fabrics"]["santuk"].update(alpha=0.9))
        bad(lambda p: p["fabrics"]["santuk"].update(materialName="GlassSheer"))
        bad(lambda p: p["fabrics"]["santuk"].update(materialName="Cami"))
        bad(lambda p: p["fabrics"]["keten"].update(hemMaterialName="WindowPane"))
        bad(lambda p: p["fabrics"]["kadife"].update(materialName="Linen"))
        bad(lambda p: p["fabrics"]["kadife"].update(sheenRoughness=0.3))
        bad(lambda p: p["tape"].update(materialName="Glazing"))
        bad(lambda p: p["ring"].update(pitchM=0.12))
        bad(lambda p: p["carrier"].update(pitchM=0.1))
        bad(lambda p: p["headings"]["kruse"].update(tape=True))
        bad(lambda p: p["piles"].update({"2.5": [0.09, 0.1]}))
        bad(lambda p: p["looks"]["santuk-tul"].update(fullness=4))
        bad(lambda p: p["looks"]["santuk-tul"].update(heading="wave"))
        bad(lambda p: p["looks"]["kadife-fon"].update(heading="buzgu"))
        bad(lambda p: p["looks"]["kadife-fon"]["colours"]["gri"].pop("edge"))
        bad(lambda p: p["looks"]["santuk-tul"]["colours"]["ekru"].update(edge=[0, 0, 0]))
        bad(lambda p: p["assets"][0].update(width=3.0))
        bad(lambda p: p["assets"][0].update(length=2.6))
        bad(lambda p: p["assets"][0].update(assetId="perde-santuk-tul-ekru-201"))
        bad(lambda p: p["assets"][0].update(colour="mor"))
        bad(lambda p: p["assets"].append(copy.deepcopy(p["assets"][0])))

    def test_check_params_cli(self):
        out = subprocess.run([sys.executable, str(HERE / "gen_textile.py"), "--check-params", "--params", str(PARAMS)], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        info = json.loads(out.stdout)
        self.assertTrue(info["ok"])
        self.assertEqual(len(info["assets"]), 33)
        self.assertEqual(info["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
        with tempfile.TemporaryDirectory() as tmp:
            p = params()
            p["fabrics"]["santuk"]["alpha"] = 0.5
            path = Path(tmp) / "bad.json"
            path.write_text(json.dumps(p), "utf-8")
            res = subprocess.run([sys.executable, str(HERE / "gen_textile.py"), "--check-params", "--params", str(path)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2)
            self.assertIn("params_invalid", res.stderr)

    def test_fold_depth_bands_follow_the_pile(self):
        p = params()
        self.assertEqual([gen.fold_depth_target(p, f) for f in (2, 2.5, 3)], [0.09, 0.07, 0.05])


class PatchGlbTest(unittest.TestCase):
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
            "materials": [{"name": "Sheer", "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]}, "doubleSided": True, "alphaMode": "MASK", "alphaCutoff": 0.5},
                          {"name": "Velvet"}, {"name": "Ring", "extensions": {"KHR_materials_ior": {"ior": 1.4}}}],
            "extensionsUsed": ["KHR_materials_ior"],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 2}, "indices": 1, "material": m}]} for m in (0, 1)]
            + [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 2}]}],
            "nodes": [{"mesh": 0}, {"mesh": 1}, {"mesh": 2}],
            "scenes": [{"nodes": [0, 1, 2]}],
        }
        return C.pack_glb(doc, blob)

    def test_overrides_make_a_blended_sheer_and_a_sheen_fon(self):
        tex = {"Sheer": {"baseColor": (b"PNG0", "image/png")},
               "Velvet": {"baseColor": (b"JPG1", "image/jpeg"), "orm": (b"JPG2", "image/jpeg"), "normal": (b"JPG3", "image/jpeg")}}
        ov = {"Sheer": {"alphaMode": "BLEND", "alpha": 0.85, "doubleSided": True, "pbr": {"metallicFactor": 0.0, "roughnessFactor": 0.92}},
              "Velvet": {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": [0.5, 0.5, 0.5], "sheenRoughnessFactor": 0.7}}}}
        a = C.patch_glb(self.synthetic(), tex, None, "gen", ov)
        self.assertEqual(a, C.patch_glb(self.synthetic(), tex, None, "gen", ov))
        doc, _ = C.parse_glb(a)
        sheer, velvet, ring = doc["materials"]
        self.assertEqual(sheer["alphaMode"], "BLEND")
        self.assertNotIn("alphaCutoff", sheer)
        self.assertEqual(sheer["pbrMetallicRoughness"]["baseColorFactor"][3], 0.85)
        self.assertEqual(sheer["pbrMetallicRoughness"]["roughnessFactor"], 0.92)
        self.assertNotIn("metallicRoughnessTexture", sheer["pbrMetallicRoughness"])
        self.assertNotIn("normalTexture", sheer)
        self.assertNotIn("alphaMode", velvet)
        self.assertEqual(velvet["extensions"]["KHR_materials_sheen"]["sheenRoughnessFactor"], 0.7)
        self.assertEqual(doc["extensionsUsed"], sorted(["KHR_materials_sheen", "KHR_materials_ior"]))
        self.assertEqual(len(doc["images"]), 4)
        T16.assert_schema_clean(self, doc)

    def test_no_overrides_keeps_the_door_behaviour(self):
        tex = {"Velvet": {"baseColor": (b"JPG1", "image/jpeg"), "orm": (b"PNG2", "image/png"), "normal": (b"PNG3", "image/png")}}
        vol = {"thickness": 0.006, "attenuationDistance": 0.35, "attenuationColor": [0.9, 0.96, 0.95]}
        doc, _ = C.parse_glb(C.patch_glb(self.synthetic(), tex, vol, "gen"))
        self.assertEqual(doc["extensionsUsed"], ["KHR_materials_ior"])  # the exporter's list is kept as is
        self.assertEqual([i["name"] for i in doc["images"]], ["Velvet_basecolor", "Velvet_orm", "Velvet_normal"])

    def test_override_for_an_unknown_material_is_refused(self):
        with self.assertRaises(ValueError):
            C.patch_glb(self.synthetic(), {}, None, "gen", {"Nope": {"doubleSided": True}})

    def test_no_empty_arrays_without_textures_or_extensions(self):
        doc, _ = C.parse_glb(self.synthetic())
        doc["materials"] = [{"name": "Ring"}]
        doc["meshes"] = [doc["meshes"][2]]
        doc["nodes"] = [{"mesh": 0}]
        doc["scenes"] = [{"nodes": [0]}]
        doc.pop("extensionsUsed")
        out, _ = C.parse_glb(C.patch_glb(C.pack_glb(doc, self.synthetic()[-80:]), {}, None, "gen", {"Ring": {"doubleSided": True}}))
        for key in ("extensionsUsed", "images", "textures", "samplers"):
            self.assertNotIn(key, out)

    @unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy is only guaranteed inside Blender")
    def test_png_encoder_is_valid_and_deterministic(self):
        import numpy as np  # noqa: PLC0415
        import zlib  # noqa: PLC0415

        arr = (np.arange(4 * 8 * 4) % 251).astype(np.uint8).reshape(4, 8, 4)
        blob = C.png_encode(arr)
        self.assertEqual(blob, C.png_encode(arr))
        self.assertEqual(blob[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(png_color_type(blob), 6)
        self.assertEqual(T16.image_size(blob), (8, 4))
        # decode: the file is top-down, the array bottom-up
        pos = 8
        idat = b""
        while pos < len(blob):
            (ln,) = struct.unpack(">I", blob[pos : pos + 4])
            if blob[pos + 4 : pos + 8] == b"IDAT":
                idat += blob[pos + 8 : pos + 8 + ln]
            pos += 12 + ln
        raw = zlib.decompress(idat)
        rows = [raw[i * (1 + 32) : (i + 1) * (1 + 32)] for i in range(4)]
        self.assertTrue(all(r[0] == 1 for r in rows))
        first = np.frombuffer(rows[0][1:], dtype=np.uint8).reshape(8, 4).copy()
        first = (np.cumsum(first.astype(np.int64), axis=0) % 256).astype(np.uint8)
        self.assertTrue(np.array_equal(first, arr[-1]))  # top file row = last bottom-up row

    @unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy is only guaranteed inside Blender")
    def test_textures_are_tileable_and_deterministic(self):
        import numpy as np  # noqa: PLC0415

        p = params()
        fab = p["fabrics"]["santuk"]
        a = gen.fabric_field("sheer", fab, 5, 64, 64, 0.6, 0.6, 0.09)
        b = gen.fabric_field("sheer", fab, 5, 64, 64, 0.6, 0.6, 0.09)
        self.assertTrue(np.array_equal(a["alpha"], b["alpha"]))
        self.assertTrue(0.0 <= a["alpha"].min() and a["alpha"].max() <= 1.0)
        # periodic: stepping one tile in u or v reproduces the field (wrap-around continuity of the lattice)
        n = gen.vnoise(3, 32, 32, 4, 4)
        self.assertTrue(np.allclose(n[:, 0], n[:, -1], atol=0.25))
        hem = gen.fabric_field("sheer", fab, 6, 32, 128, 0.6, 0.09, 0.0, 0.09)
        self.assertGreaterEqual(hem["alpha"].min(), 0.92)  # the weighted hem is a denser double layer


@unittest.skipUnless(BLENDER, "no local Blender")
class GenerationTest(unittest.TestCase):
    IDS = {"santuk": "perde-santuk-tul-ekru-200", "kruse": "perde-kruse-tul-beyaz-280", "keten": "perde-keten-fon-bej-140", "kadife": "perde-kadife-fon-bordo-280"}

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g3a-")
        env = dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off")  # determinism is pinned on the CPU
        cls.dirs = []
        for run in ("a", "b"):
            out = os.path.join(cls.tmp, run)
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_textile.py"), "--", "--params", str(PARAMS), "--out", out,
                   "--only", ",".join(cls.IDS.values()), "--allow-other-blender", "--no-render"]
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

    def doc(self, aid):
        return C.parse_glb(self.glb(aid))

    def test_double_run_is_byte_identical_including_textures(self):
        for aid in self.IDS.values():
            self.assertEqual(C.sha256_bytes(self.glb(aid, 0)), C.sha256_bytes(self.glb(aid, 1)), aid)
        doc, _ = self.doc(self.IDS["santuk"])
        self.assertEqual(len(doc["images"]), 2)  # body + hem: the double run compared real textures
        doc, _ = self.doc(self.IDS["kadife"])
        self.assertEqual(len(doc["images"]), 6)

    def test_receipt_hashes_match_files(self):
        for aid in self.IDS.values():
            rec = self.receipt(aid)
            self.assertIs(rec["dryRun"], True)
            self.assertEqual(rec["imageDigest"], "local-dry-run")
            self.assertEqual(rec["paramsSha256"], C.sha256_bytes(PARAMS.read_bytes()))
            self.assertEqual(rec["scriptSha256"], gen.script_sha())
            for out in rec["outputs"]:
                data = (Path(self.dirs[0]) / aid / out["path"]).read_bytes()
                self.assertEqual((out["sha256"], out["bytes"]), (C.sha256_bytes(data), len(data)))

    def test_bounds_origin_and_declared_dimensions(self):
        p = gen.validate_params(params())
        for aid in self.IDS.values():
            asset = next(a for a in p["assets"] if a["assetId"] == aid)
            st = C.glb_stats(self.glb(aid))
            lo, hi = st["min"], st["max"]
            self.assertAlmostEqual((lo[0] + hi[0]) / 2, 0.0, places=4, msg=aid)  # x-centred
            self.assertAlmostEqual(lo[1], 0.0, places=5, msg=aid)  # hem at y = 0
            self.assertAlmostEqual(hi[1], asset["length"], places=4, msg=aid)  # max y = hem to the top of the heading
            self.assertLessEqual(abs((lo[2] + hi[2]) / 2), 0.001, aid)  # bbox z-centre on the rod line within 1 mm
            self.assertLessEqual(hi[2] - lo[2], 0.20, aid)
            self.assertLessEqual(abs((hi[0] - lo[0]) - asset["width"]), 0.03, aid)  # hung width, measured
            rec = self.receipt(aid)["measured"]
            self.assertAlmostEqual(rec["outer"]["width"], hi[0] - lo[0], places=3)
            self.assertAlmostEqual(rec["outer"]["height"], hi[1] - lo[1], places=3)
            self.assertAlmostEqual(rec["outer"]["depth"], hi[2] - lo[2], places=3)
            self.assertAlmostEqual(rec["max"][1], asset["length"], places=4)
            self.assertEqual(rec["hungWidth"], asset["width"])
            self.assertIn("rodOffsetZ", rec)
            self.assertLessEqual(abs(rec["rodOffsetZ"]), 0.1, aid)
            self.assertGreaterEqual(rec["panelOverlapM"], 0.0)
            self.assertLessEqual(rec["panelOverlapM"], 0.03)
        self.assertAlmostEqual(self.receipt(self.IDS["kruse"])["measured"]["headingTopToRingCentre"], params()["ring"]["innerDiameterM"] / 2 + 2 * params()["ring"]["tubeM"], places=4)
        for k in ("santuk", "keten", "kadife"):
            self.assertEqual(self.receipt(self.IDS[k])["measured"]["headingTopToRingCentre"], 0.0)

    def test_no_rod_in_the_glb(self):
        for aid in self.IDS.values():
            doc, _ = self.doc(aid)
            names = [m["name"] for m in doc["materials"]] + [n.get("name", "") for n in doc["nodes"]] + [m.get("name", "") for m in doc["meshes"]]
            for n in names:
                self.assertIsNone(re.search(r"rod|rail|kornis|track|pipe|bracket|finial", n, re.I), (aid, n))
            st = C.glb_stats(self.glb(aid))
            width = st["max"][0] - st["min"][0]
            self.assertLess(width, int(aid.rsplit("-", 1)[1]) / 100 + 0.03, aid)  # nothing sticks out past the hung width (a rod would)
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    acc = doc["accessors"][prim["attributes"]["POSITION"]]
                    ext = [acc["max"][i] - acc["min"][i] for i in range(3)]
                    # the long thin x-aligned cylinder of a rod would be >= 1 m long with a depth and height under 5 cm
                    if doc["materials"][prim["material"]]["name"] not in ("Tape", "Carrier", "Ring"):  # tape, carriers and rings are rows of small parts, not a rod
                        self.assertFalse(ext[0] >= 1.0 and ext[1] < 0.05 and ext[2] < 0.05, (aid, ext))
        rings = [m for m in self.doc(self.IDS["kruse"])[0]["materials"] if m["name"] == "Ring"]
        self.assertEqual(len(rings), 1)  # rings are part of the kruşe curtain

    def test_tul_is_blend_085_without_transmission(self):
        for k in ("santuk", "kruse"):
            aid = self.IDS[k]
            doc, _ = self.doc(aid)
            st = C.glb_stats(self.glb(aid))
            self.assertNotIn("KHR_materials_transmission", st["extensionsUsed"])
            self.assertNotIn("KHR_materials_volume", st["extensionsUsed"])
            fabric = [m for m in doc["materials"] if m["name"] in ("Sheer", "SheerHem", "Gauze", "GauzeHem", "Tape")]
            self.assertGreaterEqual(len(fabric), 2, aid)
            for m in fabric:
                self.assertEqual(m["alphaMode"], "BLEND", m["name"])
                self.assertEqual(m["pbrMetallicRoughness"]["baseColorFactor"][3], 0.85, m["name"])
                self.assertTrue(m["doubleSided"], m["name"])
                self.assertNotIn("transmission", json.dumps(m).lower())
                if "baseColorTexture" in m["pbrMetallicRoughness"]:
                    self.assertNotIn("normalTexture", m)
            images = doc_images(doc, self.doc(aid)[1])
            body = next(v for k2, v in images.items() if k2.endswith("_basecolor") and "Hem" not in k2)
            self.assertEqual(png_color_type(body), 6, "base colour carries an alpha channel")

    def test_fon_is_opaque_with_sheen(self):
        for k, rough in (("keten", (0.3, 0.6)), ("kadife", (0.6, 0.8))):
            aid = self.IDS[k]
            doc, binary = self.doc(aid)
            st = C.glb_stats(self.glb(aid))
            self.assertEqual(st["extensionsUsed"], ["KHR_materials_sheen"], aid)
            fabric = [m for m in doc["materials"] if m["name"] in ("Linen", "LinenHem", "Velvet", "VelvetHem")]
            self.assertEqual(len(fabric), 2)
            for m in fabric:
                self.assertNotIn("alphaMode", m)  # OPAQUE
                self.assertEqual(m["pbrMetallicRoughness"]["baseColorFactor"][3], 1.0)
                sheen = m["extensions"]["KHR_materials_sheen"]
                self.assertTrue(rough[0] <= sheen["sheenRoughnessFactor"] <= rough[1], (aid, sheen))
                self.assertTrue(all(0 <= c <= 1 for c in sheen["sheenColorFactor"]))
                for key in ("baseColorTexture", "metallicRoughnessTexture"):
                    self.assertIn(key, m["pbrMetallicRoughness"])
                self.assertIn("normalTexture", m)
            self.assertNotIn("KHR_materials_transmission", st["extensionsUsed"])
        # kadife: sheen colour is the edge colour of the look
        p = params()
        edge = p["looks"]["kadife-fon"]["colours"]["bordo"]["edge"]
        doc, _ = self.doc(self.IDS["kadife"])
        velvet = next(m for m in doc["materials"] if m["name"] == "Velvet")
        for got, want in zip(velvet["extensions"]["KHR_materials_sheen"]["sheenColorFactor"], edge):
            self.assertAlmostEqual(got, want, places=3)

    def test_material_names_are_not_glass(self):
        is_glass, _ = web_is_glass_name()
        expected = {"santuk": {"Sheer", "SheerHem", "Tape"}, "kruse": {"Gauze", "GauzeHem", "Ring"}, "keten": {"Linen", "LinenHem", "Tape"},
                    "kadife": {"Velvet", "VelvetHem", "Carrier"}}
        for k, aid in self.IDS.items():
            doc, _ = self.doc(aid)
            names = {m["name"] for m in doc["materials"]}
            self.assertEqual(names, expected[k], aid)
            for n in names | {x.get("name", "") for x in doc["nodes"]} | {x.get("name", "") for x in doc["meshes"]}:
                self.assertFalse(is_glass(n), (aid, n))

    def test_budgets_textures_and_schema(self):
        for aid in self.IDS.values():
            blob = self.glb(aid)
            st = C.glb_stats(blob)
            self.assertLessEqual(st["triangles"], MAX_TRIANGLES, aid)
            self.assertLessEqual(len(blob), MAX_BYTES, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            doc, binary = C.parse_glb(blob)
            T16.assert_schema_clean(self, doc)
            self.assertFalse(any("uri" in b for b in doc["buffers"]), aid)
            for name, data in doc_images(doc, binary).items():
                w, h = T16.image_size(data)
                limit = 2048 if name.endswith("_basecolor") else 1024
                self.assertLessEqual(max(w, h), limit, (aid, name))
            self.assertEqual(self.receipt(aid)["measured"]["triangles"], st["triangles"])

    def test_every_primitive_is_textured_only_where_expected(self):
        for aid in self.IDS.values():
            doc, binary = self.doc(aid)
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    mat = doc["materials"][prim["material"]]
                    textured = "baseColorTexture" in mat["pbrMetallicRoughness"]
                    self.assertEqual(textured, mat["name"] in ("Sheer", "SheerHem", "Gauze", "GauzeHem", "Linen", "LinenHem", "Velvet", "VelvetHem"), (aid, mat["name"]))
                    if textured:
                        self.assertIn("TEXCOORD_0", prim["attributes"])
                        uvs = T16.read_accessor(doc, binary, prim["attributes"]["TEXCOORD_0"])
                        self.assertTrue(all(map(lambda t: all(abs(x) < 50 for x in t), uvs)))

    def test_fabric_faces_the_room_and_normals_agree(self):
        for aid in self.IDS.values():
            doc, binary = self.doc(aid)
            toward, total = 0, 0
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    if doc["materials"][prim["material"]]["name"] in ("Ring", "Carrier"):
                        continue
                    pos = T16.read_accessor(doc, binary, prim["attributes"]["POSITION"])
                    nor = T16.read_accessor(doc, binary, prim["attributes"]["NORMAL"])
                    idx = [i[0] for i in T16.read_accessor(doc, binary, prim["indices"])]
                    for k in range(0, len(idx), 3):
                        a, b, c = (pos[i] for i in idx[k : k + 3])
                        u = [b[j] - a[j] for j in range(3)]
                        v = [c[j] - a[j] for j in range(3)]
                        fn = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
                        vn = [sum(nor[i][j] for i in idx[k : k + 3]) for j in range(3)]
                        total += 1
                        toward += sum(fn[j] * vn[j] for j in range(3)) > 0
            self.assertGreater(toward / total, 0.99, aid)

    def test_hem_is_a_separate_weighted_band(self):
        for aid in self.IDS.values():
            doc, binary = self.doc(aid)
            hem_names = {"SheerHem", "GauzeHem", "LinenHem", "VelvetHem"}
            ys = []
            for mesh in doc["meshes"]:
                for prim in mesh["primitives"]:
                    if doc["materials"][prim["material"]]["name"] in hem_names:
                        acc = doc["accessors"][prim["attributes"]["POSITION"]]
                        ys += [acc["min"][1], acc["max"][1]]
            self.assertTrue(ys, aid)
            self.assertAlmostEqual(min(ys), 0.0, places=5, msg=aid)
            hem = max(ys)
            self.assertTrue(0.08 <= hem <= 0.115, (aid, hem))  # 8-10 cm plus the sag and wobble of the hem line


@unittest.skipUnless(BLENDER, "no local Blender")
class WholeSetTest(unittest.TestCase):
    """All 33 assets generated once without renders: budgets, bounds, schema, names, per-look materials."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="gen16g3a-all-")
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_textile.py"), "--", "--params", str(PARAMS), "--out", cls.tmp,
               "--allow-other-blender", "--no-render"]
        res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off"))  # determinism is pinned on the CPU
        if res.returncode != 0:
            raise RuntimeError(res.stdout[-2000:] + res.stderr[-2000:])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_every_asset(self):
        p = params()
        is_glass, _ = web_is_glass_name()
        self.assertEqual(sorted(os.listdir(self.tmp)), sorted(a["assetId"] for a in p["assets"]))  # no .tmp- leftovers
        for asset in p["assets"]:
            aid = asset["assetId"]
            blob = (Path(self.tmp) / aid / f"{aid}.glb").read_bytes()
            st = C.glb_stats(blob)
            doc, binary = C.parse_glb(blob)
            self.assertLessEqual(st["triangles"], MAX_TRIANGLES, aid)
            self.assertLessEqual(len(blob), MAX_BYTES, aid)
            self.assertEqual(st["externalImages"], 0, aid)
            T16.assert_schema_clean(self, doc)
            for name, data in doc_images(doc, binary).items():
                self.assertLessEqual(max(T16.image_size(data)), 2048 if name.endswith("_basecolor") else 1024, (aid, name))
            lo, hi = st["min"], st["max"]
            self.assertAlmostEqual((lo[0] + hi[0]) / 2, 0.0, places=4, msg=aid)
            self.assertAlmostEqual(lo[1], 0.0, places=5, msg=aid)
            self.assertAlmostEqual(hi[1], asset["length"], places=4, msg=aid)
            self.assertLessEqual(abs((lo[2] + hi[2]) / 2), 0.001, aid)
            self.assertLessEqual(hi[2] - lo[2], 0.20, aid)
            self.assertFalse([n for n in st["materials"] if is_glass(n)], aid)
            self.assertNotIn("KHR_materials_transmission", st["extensionsUsed"], aid)
            sheer = p["fabrics"][p["looks"][asset["look"]]["fabric"]]["kind"] == "sheer"
            self.assertEqual(st["extensionsUsed"], [] if sheer else ["KHR_materials_sheen"], aid)
            blend = [m for m in doc["materials"] if m.get("alphaMode") == "BLEND"]
            self.assertEqual(bool(blend), sheer, aid)
            rec = json.loads((Path(self.tmp) / aid / "receipt.json").read_text("utf-8"))
            self.assertIs(rec["dryRun"], True)


@unittest.skipUnless(BLENDER, "no local Blender")
class GuardTest(unittest.TestCase):
    ID = "perde-kruse-tul-ekru-140"

    def run_gen(self, out, *extra, env=None):
        cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_textile.py"), "--", "--params", str(PARAMS), "--out", out, "--only", self.ID, *extra]
        return subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, **{"BLENDER_GPU": "off", **(env or {})}))  # determinism is pinned on the CPU

    def test_strict_path_refuses_unpinned_blender(self):
        with tempfile.TemporaryDirectory() as tmp:
            res = self.run_gen(tmp, "--no-render", "--image-digest", "sha256:" + "0" * 64, env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("is not the pinned 4.2.3", res.stdout + res.stderr)
            self.assertEqual(os.listdir(tmp), [])

    def test_unknown_only_id_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            cmd = [BLENDER, "-b", "--factory-startup", "-P", str(HERE / "gen_textile.py"), "--", "--params", str(PARAMS), "--out", tmp, "--only", "perde-nope-1",
                   "--allow-other-blender", "--no-render"]
            res = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, PYTHONHASHSEED="0", BLENDER_GPU="off"))  # determinism is pinned on the CPU
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("unknown assetId", res.stdout + res.stderr)

    def test_renders_are_reproducible_big_enough_and_crash_leftovers_are_cleaned(self):
        with tempfile.TemporaryDirectory() as tmp:
            shas = []
            for run in ("a", "b"):
                out = os.path.join(tmp, run)
                if run == "b":  # a crashed earlier run left its temp dir behind
                    os.makedirs(os.path.join(out, f".tmp-{self.ID}", "_tex"))
                    Path(out, f".tmp-{self.ID}", "_raw.glb").write_bytes(b"x")
                res = self.run_gen(out, "--allow-other-blender", "--samples", "4", env={"PYTHONHASHSEED": "0"})
                self.assertEqual(res.returncode, 0, res.stdout[-1500:] + res.stderr[-1500:])
                self.assertEqual(os.listdir(out), [self.ID])
                self.assertEqual(sorted(os.listdir(Path(out, self.ID))), ["perde-kruse-tul-ekru-140.glb", "receipt.json", "room.webp", "studio.webp"])
                rec = json.loads(Path(out, self.ID, "receipt.json").read_text("utf-8"))
                shas.append({o["path"]: o["sha256"] for o in rec["outputs"]})
                for img in ("studio.webp", "room.webp"):
                    data = Path(out, self.ID, img).read_bytes()
                    self.assertEqual(data[:4], b"RIFF")
                    self.assertEqual(data[8:12], b"WEBP")
                    # VP8 / VP8X / VP8L canvas size: the catalogue gate needs a short edge of at least 800
                    if data[12:16] == b"VP8 ":
                        w, h = struct.unpack("<HH", data[26:30])
                        self.assertGreaterEqual(min(w & 0x3FFF, h & 0x3FFF), 800)
            self.assertEqual(shas[0], shas[1])  # GLB, studio.webp and room.webp
            res = self.run_gen(os.path.join(tmp, "a"), "--allow-other-blender", "--no-render", env={"PYTHONHASHSEED": "0"})
            self.assertNotEqual(res.returncode, 0)  # a finished asset is never overwritten


if __name__ == "__main__":
    unittest.main()
