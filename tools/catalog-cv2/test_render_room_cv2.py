"""05a7a2 synthetic tests: no Blender, container or model download."""
import ast
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
A_TOOLS = Path(os.environ['KEYIF_A_TOOLS']).absolute()
spec = importlib.util.spec_from_file_location('cv2_room', HERE / 'render-room-cv2.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def row(sid='tv-40-stand'):
    return dict(schema_version=1, source_id=sid, source_path='/synthetic/primary.glb',
                input_sha256='a' * 64, expected_bounds={'min': [-.4, 0, -.1], 'max': [.4, .5, .1]},
                expected_triangle_count=12, blender_image_digest=m.BLENDER_IMAGE.split('@')[1],
                import_ready=False)


class RoomTests(unittest.TestCase):
    def test_all_fifteen_contract_scenes_and_mounts(self):
        expected = {
            'basin-countertop-rect': 'bath_counter', 'basin-pedestal': 'bath_floor',
            'bin-steel-50l': 'kitchen_floor', 'coffee-machine-espresso': 'kitchen_counter',
            'coffee-maker-drip': 'kitchen_counter', 'fan-tower': 'living_floor',
            'faucet-basin': 'bath_counter', 'hob-ceramic-77': 'kitchen_counter',
            'hob-induction-portable': 'kitchen_counter', 'split-ac-indoor': 'living_wall',
            'toaster-oven': 'kitchen_counter', 'tv-40-stand': 'tv_unit',
            'water-heater-instant-3l': 'bath_wall', 'fixture-hob-ceramic-60': 'kitchen_counter',
            'fixture-hob-gas-60': 'kitchen_counter',
        }
        self.assertEqual(set(expected), set(m.ITEMS))
        for sid, scene in expected.items():
            with self.subTest(sid=sid):
                r = m.normalize_row(row(sid))
                self.assertEqual(r['scene_kind'], scene)
                self.assertEqual(r['surface_hint'], r['mount'] == 'surface')
                self.assertEqual(r['anchor'], 'WALL' if r['mount'] == 'wall' else 'FLOOR')

    def test_wrong_category_mount_scene_anchor_or_hash_rejected(self):
        for changes in ({'category': 'ocak'}, {'category_slug': 'ocak'}, {'mount': 'floor'},
                        {'scene_kind': 'kitchen_counter'}, {'surface_hint': False}, {'anchor': 'WALL'},
                        {'source_sha256': 'b' * 64}, {'input_sha256': 'bad'},
                        {'blender_image_digest': 'sha256:' + '0' * 64}, {'source_id': 'unknown'}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                m.normalize_row(dict(row(), **changes))
        for bounds in ({'min': [0, 0, 0], 'max': [0, 1, 1]},
                       {'min': [0, 0, 0], 'max': [1, float('nan'), 1]}):
            with self.assertRaisesRegex(ValueError, 'BOUNDS'):
                m.normalize_row(dict(row(), expected_bounds=bounds))
        with self.assertRaisesRegex(ValueError, 'CATEGORY_MOUNT'):
            m.scene_kind('televizyon', 'floor')

    def test_wall_heights_are_category_specific_without_model_translation(self):
        for lo, hi in (([-.4, -.1, 0], [.4, .1, .3]), ([4, 2, -7], [5, 3, -6.2])):
            original = json.dumps([lo, hi])
            floor = m.placement('klima', 'wall', lo, hi)['floor_z']
            self.assertAlmostEqual(hi[2] - floor, 2.1)
            floor = m.placement('termosifon', 'wall', lo, hi)['floor_z']
            self.assertAlmostEqual((lo[2] + hi[2]) / 2 - floor, 1.5)
            self.assertEqual(json.dumps([lo, hi]), original)

    def test_surface_host_heights_and_floor_contact(self):
        for category, height, host in (('lavabo', .85, 'bath_counter'), ('batarya', .85, 'bath_counter'),
                                       ('televizyon', .5, 'tv_unit'), ('ocak', .9, 'kitchen_counter'),
                                       ('kucuk-ev-aleti', .9, 'kitchen_counter')):
            p = m.placement(category, 'surface', [-.4, -.2, -2], [.4, .2, -1])
            self.assertAlmostEqual(-2 - p['floor_z'], height)
            self.assertEqual(p['host'], host)
            self.assertAlmostEqual(p['host_height'], height)
            self.assertGreaterEqual(p['host_width'], .8 + .3)
            self.assertGreaterEqual(p['host_depth'], .4 + .12)
            self.assertGreater(p['wall_y'], p['host_depth'] / 2)
            # Top slab spans [model bottom - .04, model bottom]; cabinet reaches slab underside.
            self.assertAlmostEqual(p['floor_z'] + (p['host_height'] - .04), -2 - .04)
        for category in ('lavabo-dolabi', 'kutu-sepet', 'vantilator'):
            p = m.placement(category, 'floor', [0, 0, -2], [1, 1, -1])
            self.assertEqual(p['floor_z'], -2)
            self.assertIsNone(p['host'])

    def test_receipt_matches_original_a09c_shape_and_hashes(self):
        a_spec = importlib.util.spec_from_file_location('a09c', A_TOOLS / 'run-a09c.py')
        a = importlib.util.module_from_spec(a_spec)
        a_spec.loader.exec_module(a)
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp).resolve() / 'room.png'
            image.write_bytes(b'\x89PNG\r\n\x1a\n' + struct.pack('>I', 13) + b'IHDR' + struct.pack('>II', 1600, 1200))
            r = m.normalize_row(row())
            digest = hashlib.sha256((HERE / 'render-room-cv2.py').read_bytes()).hexdigest()
            actual = m.receipt(r, image, digest)
            self.assertEqual(actual, a.receipt(r, image, digest))
            self.assertFalse(actual['visual_pass'])
            self.assertFalse(actual['import_ready'])
            self.assertEqual(actual['image_sha256'], hashlib.sha256(image.read_bytes()).hexdigest())
            self.assertEqual(actual['renderer_sha256'], digest)
            for w, h in ((1599, 1200), (1600, 1199), (3200, 2400)):
                image.write_bytes(image.read_bytes()[:16] + struct.pack('>II', w, h))
                with self.assertRaisesRegex(ValueError, 'PNG_SIZE'):
                    m.receipt(r, image, digest)
            image.write_bytes(b'not png')
            with self.assertRaisesRegex(ValueError, 'PNG_HEADER'):
                m.receipt(r, image, digest)

    def test_evidence_import_uses_only_pinned_sibling_bytes(self):
        raw = (A_TOOLS / 'render-evidence.py').read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), m.EVIDENCE_SHA256)
        original_file = m.__file__
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                m.__file__ = str(root / 'render-room-cv2.py')
                # A valid module elsewhere on sys.path cannot replace the staged sibling.
                with self.assertRaises(FileNotFoundError):
                    m.load_evidence()
                sibling = root / 'render-evidence.py'
                sibling.write_bytes(raw)
                loaded = m.load_evidence()
                self.assertEqual(loaded.__file__, str(sibling))
                self.assertTrue(callable(loaded.glb))
                sibling.write_text("raise RuntimeError('UNVERIFIED_CODE_EXECUTED')")
                with self.assertRaisesRegex(ValueError, 'RENDER_EVIDENCE_HASH'):
                    m.load_evidence()
                sibling.unlink()
                sibling.symlink_to(A_TOOLS / 'render-evidence.py')
                with self.assertRaisesRegex(ValueError, 'SYMLINK_PATH'):
                    m.load_evidence()
        finally:
            m.__file__ = original_file

    def test_integrity_gates_reject_model_material_source_changes(self):
        e = types.SimpleNamespace(require=m.need, shader_snapshot=lambda material: material)
        obj = types.SimpleNamespace(matrix_world='matrix', data='mesh')
        bpy = types.SimpleNamespace(data=types.SimpleNamespace(materials={'original': 'shader'}))
        imported = {'materials': [{'shader_evidence': [{'name': 'original', 'shader_snapshot': 'shader'}]}]}
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp).resolve() / 'primary.glb'
            source.write_bytes(b'synthetic unchanged bytes')
            r = dict(source_sha256=m.sha(source))
            originals = [(obj, 'matrix', 'mesh')]
            m.verify_integrity(e, bpy, originals, imported, source, r)
            for field in ('matrix_world', 'data'):
                old = getattr(obj, field)
                setattr(obj, field, 'changed')
                with self.assertRaisesRegex(ValueError, 'MODEL_CHANGED'):
                    m.verify_integrity(e, bpy, originals, imported, source, r)
                setattr(obj, field, old)
            bpy.data.materials['original'] = 'changed'
            with self.assertRaisesRegex(ValueError, 'MATERIAL_CHANGED'):
                m.verify_integrity(e, bpy, originals, imported, source, r)
            bpy.data.materials['original'] = 'shader'
            source.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'SOURCE_CHANGED'):
                m.verify_integrity(e, bpy, originals, imported, source, r)

    def test_integrity_checks_are_unmodified_a_statements(self):
        a = ast.parse((A_TOOLS / 'render-sam-room.py').read_text())
        original = next(n for n in a.body if isinstance(n, ast.FunctionDef) and n.name == 'main').body
        start = next(i for i, n in enumerate(original) if 'MODEL_CHANGED' in ast.unparse(n))
        ours = ast.parse((HERE / 'render-room-cv2.py').read_text())
        guard = next(n for n in ours.body if isinstance(n, ast.FunctionDef) and n.name == 'verify_integrity')
        self.assertEqual([ast.dump(n) for n in guard.body], [ast.dump(n) for n in original[start:start+3]])
        main = next(n for n in ours.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
        text = ast.unparse(main)
        self.assertLess(text.index('bpy.ops.render.render('), text.index('verify_integrity('))
        for gate in ('BLENDER_VERSION', 'SOURCE_HASH', 'EXTERNAL_RESOURCE', 'EXCLUSIVE_ITEM_OUTPUT', 'PNG_SIZE', 'CAMERA_FIT'):
            self.assertIn(gate, text)
        self.assertIn('e.equal_bounds(', text)
        self.assertIn('1600, 1200', text)
        self.assertIn("r['scene_sha256'] = sha(", text)

    def test_paths_refuse_symlinks_and_forbidden_tree(self):
        with self.assertRaisesRegex(ValueError, 'FORBIDDEN_PATH'):
            m.safe('/home/ulas/renoda-veri/never-read')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            target = root / 'file'
            target.write_bytes(b'x')
            link = root / 'link'
            link.symlink_to(target)
            with self.assertRaisesRegex(ValueError, 'SYMLINK_PATH'):
                m.sha(link)

    def test_renderer_hash_row_matches_bytes_and_other_rows_are_preserved(self):
        lines = (HERE / 'cv2-05a7-tools.sha256').read_text().splitlines()
        pins = dict((line.split()[1], line.split()[0]) for line in lines if line and not line.startswith('#'))
        self.assertEqual(pins['render-room-cv2.py'], hashlib.sha256((HERE / 'render-room-cv2.py').read_bytes()).hexdigest())
        self.assertEqual(pins['render-evidence.py'], m.EVIDENCE_SHA256)
        for name in ('fit-explicit-scale.mjs', 'run-cv2-05a7.py', 'build-cv2-05a7-supplement.py', 'cv2-05a7-base-expectations.json'):
            self.assertEqual(pins[name], hashlib.sha256((HERE / name).read_bytes()).hexdigest())


def glb_bytes(extensions):
    document = {'asset': {'version': '2.0'}, 'buffers': [{'byteLength': 4}], 'scenes': [{'nodes': []}], 'scene': 0}
    if extensions:
        document['extensionsUsed'] = list(extensions)
    text = json.dumps(document).encode()
    text += b' ' * (-len(text) % 4)
    body = struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', 4, 0x004E4942) + b'\0' * 4
    return struct.pack('<III', 0x46546C67, 2, 12 + len(body)) + body


class Reached(Exception):
    pass


class MeshoptBridgeTests(unittest.TestCase):
    """Room renderer consumes A's verified meshopt bridge; no Blender, container or model download."""
    bounds = {'min': [-.4, 0, -.1], 'max': [.4, .5, .1]}

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        for name in ('tools', 'in', 'out', 'src', 'decoded'):
            (self.root / name).mkdir()
        (self.root / 'tools/render-room-cv2.py').write_bytes((HERE / 'render-room-cv2.py').read_bytes())
        (self.root / 'tools/render-evidence.py').write_bytes((A_TOOLS / 'render-evidence.py').read_bytes())
        self.source = self.root / 'src/primary.glb'
        self.source.write_bytes(glb_bytes(['EXT_meshopt_compression']))
        self.decoded = self.root / 'decoded/evidence-only.glb'
        self.decoded.write_bytes(glb_bytes([]))
        self.captured = {}

    def sha(self, data):
        return hashlib.sha256(data).hexdigest()

    def write_receipt(self, **changes):
        e = self.evidence()
        metric = {'triangles': 12, 'bounds': self.bounds}
        bridge = {'schema_version': 1, 'kind': 'meshopt_evidence_bridge', 'recipe_version': 'a03-meshopt-evidence-v1',
                  'status': 'evidence_only', 'terminal': True, 'source_id': 'tv-40-stand', 'visual_pass': False,
                  'import_ready': False, 'source_hash_unchanged': True,
                  'source': {'sha256': self.sha(self.source.read_bytes()), 'path': str(self.source), 'bytes': len(self.source.read_bytes())},
                  'removed_extensions': ['EXT_meshopt_compression'], 'source_extensions': ['EXT_meshopt_compression'],
                  'runtime': {'imageId': e.WORKER_IMAGE, 'workerSha256': e.WORKER_SHA}, 'tool_sha256': m.DECODER_TOOL_SHA256,
                  'comparison': {'canonical_sha256': 'c' * 64, 'source': metric, 'intermediate': metric, 'retained_extensions': []},
                  'intermediate': {'path': str(self.decoded), 'sha256': self.sha(self.decoded.read_bytes()), 'bytes': len(self.decoded.read_bytes())}}
        bridge.update(changes)
        path = self.root / 'decoded/receipt.json'
        path.write_text(json.dumps(bridge))
        return dict(path=str(path), sha256=self.sha(path.read_bytes()))

    def evidence(self):
        original = m.__file__
        m.__file__ = str(self.root / 'tools/render-room-cv2.py')
        try:
            return m.load_evidence()
        finally:
            m.__file__ = original

    def run_main(self, stop='import', triangles=12, output=None, **row_changes):
        value = dict(row(), source_path=str(self.source), input_sha256=self.sha(self.source.read_bytes()), **row_changes)
        (self.root / 'in/row.json').write_text(json.dumps(value))
        e = self.evidence()

        def import_document(bpy, file, document, binary):
            self.captured.update(file=Path(file), document=document)
            if stop == 'import':
                raise Reached()
            return {}
        e.import_document = import_document
        e.evaluated_geometry = lambda bpy: ({'min': [-.4, -.1, 0], 'max': [.4, .1, .5]}, triangles)
        e.source_duplicate_faces = lambda document, binary: {'source_triangle_count': 12, 'source_duplicate_face_count': 0}
        scene = types.SimpleNamespace(unit_settings=types.SimpleNamespace(), objects=[])
        bpy = types.SimpleNamespace(app=types.SimpleNamespace(version=(4, 2, 3)),
                                    ops=types.SimpleNamespace(wm=types.SimpleNamespace(read_factory_settings=lambda **k: None)),
                                    context=types.SimpleNamespace(scene=scene))
        def vector(*args):
            raise Reached()
        modules = {'bpy': bpy, 'mathutils': types.SimpleNamespace(Vector=vector),
                   'bpy_extras': types.ModuleType('bpy_extras'),
                   'bpy_extras.object_utils': types.SimpleNamespace(world_to_camera_view=None)}
        argv = ['blender', '--', '--input', str(self.root / 'in/row.json'), '--output', output or str(self.root / 'out/tv')]
        with mock.patch.dict(sys.modules, modules), mock.patch.object(sys, 'argv', argv), \
                mock.patch.object(m, 'load_evidence', lambda: e), mock.patch.object(m, '__file__', str(self.root / 'tools/render-room-cv2.py')):
            m.main()

    def test_verified_bridge_imports_decoded_glb_and_stays_bound_to_source(self):
        with self.assertRaises(Reached):
            self.run_main(decoder_receipt=self.write_receipt())
        self.assertEqual(self.captured['file'], self.decoded)
        self.assertNotIn('extensionsUsed', self.captured['document'])
        reference = self.write_receipt()
        normalized = m.normalize_row(dict(row(), decoder_receipt=reference))
        self.assertEqual((normalized['decoder_receipt'], normalized['source_sha256']), (reference, 'a' * 64))

    def test_meshopt_source_without_bridge_is_refused_before_any_output(self):
        with self.assertRaisesRegex(ValueError, 'MESHOPT_REQUIRES_VERIFIED_BRIDGE'):
            self.run_main()
        self.assertFalse((self.root / 'out/tv').exists())

    def test_uncompressed_source_without_bridge_still_imports_the_source(self):
        self.source.write_bytes(glb_bytes([]))
        with self.assertRaises(Reached):
            self.run_main()
        self.assertEqual(self.captured['file'], self.source)

    def test_bridge_tampering_is_rejected(self):
        e = self.evidence()
        other = {'sha256': 'f' * 64, 'path': str(self.source), 'bytes': len(self.source.read_bytes())}
        cases = {
            'DECODER_RECEIPT_HASH': lambda ref: dict(ref, sha256='0' * 64),
            'DECODER_SOURCE_CHAIN': lambda ref: self.write_receipt(source=other),
            'DECODER_RUNTIME_PIN': lambda ref: self.write_receipt(runtime={'imageId': e.WORKER_IMAGE, 'workerSha256': '0' * 64}),
            'DECODER_TOOL_PIN': lambda ref: self.write_receipt(tool_sha256='1' * 64),
            'DECODER_RECEIPT_CONTRACT': lambda ref: self.write_receipt(import_ready=True),
            'DECODER_TRIANGLE_CHAIN': lambda ref: self.write_receipt(comparison={'canonical_sha256': 'c' * 64, 'retained_extensions': [], **{k: {'triangles': 13, 'bounds': self.bounds} for k in ('source', 'intermediate')}}),
            'DECODER_INTERMEDIATE_HASH': lambda ref: (self.decoded.write_bytes(glb_bytes(['KHR_texture_transform'])), ref)[1],
        }
        for reason, tamper in cases.items():
            with self.subTest(reason=reason):
                self.decoded.write_bytes(glb_bytes([]))
                reference = self.write_receipt()
                with self.assertRaisesRegex(ValueError, reason):
                    self.run_main(decoder_receipt=tamper(reference))
                self.assertFalse((self.root / 'out/tv').exists())
                self.assertNotIn('file', self.captured)

    def chain_for(self, reference):
        e = self.evidence()
        value = dict(row(), source_path=str(self.source), input_sha256=self.sha(self.source.read_bytes()),
                     expected_bounds=self.bounds, decoder_receipt=reference)
        return lambda: e.verify_inputs(value, self.root / 'in/row.json', self.root / 'out/tv')

    def test_post_render_tamper_of_decoded_or_source_bytes_is_detected(self):
        reference = self.write_receipt()
        chain = self.chain_for(reference)
        (self.root / 'in/row.json').write_text('{}')
        raw, render_bytes = self.source.read_bytes(), self.decoded.read_bytes()
        m.verify_bridge(chain, raw, render_bytes)
        # Same-length swap of the decoded GLB is caught by the re-verified bridge hash.
        self.decoded.write_bytes(glb_bytes(['KHR_texture_transform']))
        with self.assertRaisesRegex(ValueError, 'DECODER_INTERMEDIATE_HASH'):
            m.verify_bridge(chain, raw, render_bytes)
        self.decoded.write_bytes(render_bytes)
        m.verify_bridge(chain, raw, render_bytes)
        # Bytes the renderer used differ from what the chain now returns.
        with self.assertRaisesRegex(ValueError, 'DECODED_CHANGED'):
            m.verify_bridge(chain, raw, render_bytes + b'x')
        with self.assertRaisesRegex(ValueError, 'DECODED_CHANGED'):
            m.verify_bridge(chain, raw + b'x', render_bytes)

    def test_receipt_records_decoder_receipt_render_input_and_comparison_hash(self):
        reference = self.write_receipt()
        value = dict(row(), source_path=str(self.source), input_sha256=self.sha(self.source.read_bytes()), decoder_receipt=reference)
        bridge = json.loads(Path(reference['path']).read_text())
        fields = m.decoder_fields(value, bridge, self.decoded, self.decoded.read_bytes())
        self.assertEqual(fields, {'decoder_receipt': reference, 'decoder_comparison_sha256': 'c' * 64,
                                  'render_input': {'path': str(self.decoded), 'sha256': self.sha(self.decoded.read_bytes())}})
        image = self.root / 'room.png'
        image.write_bytes(b'\x89PNG\r\n\x1a\n' + struct.pack('>I', 13) + b'IHDR' + struct.pack('>II', 1600, 1200))
        receipt = dict(m.receipt(m.normalize_row(value), image, 'r' * 64), **fields)
        self.assertEqual(receipt['source_sha256'], self.sha(self.source.read_bytes()))
        self.assertNotEqual(receipt['render_input']['sha256'], receipt['source_sha256'])

    def test_main_wiring_order_and_triangle_gate(self):
        main = next(n for n in ast.parse((HERE / 'render-room-cv2.py').read_text()).body if isinstance(n, ast.FunctionDef) and n.name == 'main')
        calls = {}
        for node in ast.walk(main):
            if isinstance(node, ast.Call):
                name = getattr(node.func, 'id', getattr(node.func, 'attr', None))
                calls.setdefault(name, []).append(node.lineno)
        self.assertLess(calls['verify_integrity'][0], calls['verify_bridge'][0])
        self.assertLess(calls['verify_bridge'][0], calls['decoder_fields'][0])
        self.assertLess(calls['equal_bounds'][0], calls['triangle_count_evidence'][0])

    def test_evaluated_triangle_count_is_checked_after_import(self):
        reset = lambda: shutil.rmtree(self.root / 'out/tv', ignore_errors=True)
        with self.assertRaises(Reached):
            self.run_main(stop='geometry', decoder_receipt=self.write_receipt())
        for triangles in (13, 11):
            reset()
            with self.subTest(triangles=triangles), self.assertRaisesRegex(ValueError, 'IMPORTED_TRIANGLES_MISMATCH'):
                self.run_main(stop='geometry', triangles=triangles, decoder_receipt=self.write_receipt())
        # Uncompressed source without any expected count fails closed too.
        reset()
        self.source.write_bytes(glb_bytes([]))
        with self.assertRaisesRegex(ValueError, 'IMPORTED_TRIANGLES_MISMATCH'):
            self.run_main(stop='geometry', expected_triangle_count=None)

    def test_output_path_with_parent_hops_cannot_land_in_the_input_tree(self):
        reference = self.write_receipt()
        with self.assertRaisesRegex(ValueError, 'INPUT_OUTPUT_OVERLAP'):
            self.run_main(output=str(self.root / 'out/../in/x'), decoder_receipt=reference)
        self.assertFalse((self.root / 'in/x').exists())
        with self.assertRaisesRegex(ValueError, 'OUTPUT_PATH'):
            self.run_main(output=str(self.root / 'out/..'), decoder_receipt=reference)


if __name__ == '__main__':
    unittest.main(verbosity=2)
