"""E3 exact source duplicate topology, stdlib-only and synthetic indices."""
import copy
import importlib.util
import json
from pathlib import Path
import struct
from types import SimpleNamespace as NS
import unittest

spec = importlib.util.spec_from_file_location('renderer', Path(__file__).with_name('render-evidence.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


def fixture(indices=(0, 1, 2, 2, 1, 0, 0, 2, 3), component=5123):
    code, width = {5121: ('B', 1), 5123: ('H', 2), 5125: ('I', 4)}[component]
    binary = b'\x00' * 4 + struct.pack('<' + code * len(indices), *indices)
    document = dict(buffers=[dict(byteLength=len(binary))],
                    bufferViews=[dict(buffer=0, byteOffset=4, byteLength=width*len(indices))],
                    accessors=[dict(bufferView=0, componentType=component, type='SCALAR', count=len(indices)),
                               dict(type='VEC3', componentType=5126, count=max(indices)+1)],
                    meshes=[dict(primitives=[dict(indices=0, attributes={'POSITION': 1}, mode=4)])],
                    nodes=[dict(mesh=0)], scenes=[dict(nodes=[0])], scene=0)
    return document, binary


def actual():
    return 4, [(0, 1, 2), (0, 2, 3)]


class E3Triangles(unittest.TestCase):
    def test_exact_preserves_legacy_path_without_claiming_source_duplicate_count(self):
        def forbidden():
            self.fail('exact path requested topology')
        result = r.triangle_count_evidence({}, b'', 100, 100, forbidden)
        self.assertEqual(result['policy'], 'exact')
        self.assertNotIn('source_duplicate_face_count', result)

    def test_source_duplicate_acceptance_with_index_widths_and_padding(self):
        for component in (5121, 5123, 5125):
            with self.subTest(component=component):
                d, b = fixture(component=component)
                before = copy.deepcopy(d), b
                result = r.triangle_count_evidence(d, b + b'\x00', 3, 2, actual)
                self.assertEqual(result['source_duplicate_face_count'], 1)
                self.assertEqual(result['source_triangle_count'], 3)
                self.assertEqual(result['predicted_triangle_count'], 2)
                self.assertEqual(result['evaluated_triangle_count'], 2)
                self.assertEqual(result['source_topology_sha256'], result['evaluated_topology_sha256'])
                self.assertEqual(len(result['source_topology_sha256']), 64)
                self.assertEqual((d, b), before)
                json.dumps(result, allow_nan=False)

    def test_same_winding_reversed_rotated_and_threefold_duplicates(self):
        for face in [(0, 1, 2), (2, 1, 0), (1, 2, 0)]:
            d, b = fixture((0, 1, 2) + face + (2, 0, 1) + (0, 2, 3))
            result = r.triangle_count_evidence(d, b, 4, 2, actual)
            self.assertEqual(result['source_duplicate_face_count'], 2)

    def test_sorted_used_index_rank_mapping_with_unused_position_vertices(self):
        d, b = fixture((2, 5, 7, 7, 5, 2, 2, 7, 9))
        result = r.triangle_count_evidence(d, b, 3, 2, actual)
        self.assertEqual(result['source_position_count'], 10)
        self.assertEqual(result['import_vertex_count'], 4)

    def test_unexplained_count_loss_gain_and_worker_disagreement_refused(self):
        d, b = fixture()
        for expected, actual_count in [(3, 1), (3, 4), (4, 2), (3, 0), (True, 2), (3, 2.0)]:
            with self.subTest(expected=expected, actual=actual_count):
                with self.assertRaisesRegex(ValueError, 'IMPORTED_TRIANGLES_MISMATCH'):
                    r.triangle_count_evidence(d, b, expected, actual_count, actual)
        d, b = fixture((0, 1, 2, 0, 2, 3))
        with self.assertRaisesRegex(ValueError, 'IMPORTED_TRIANGLES_MISMATCH'):
            r.triangle_count_evidence(d, b, 2, 1, lambda: (4, [(0, 1, 2)]))

    def test_retained_duplicate_masking_unique_loss_and_vertex_topology_changes_refused(self):
        d, b = fixture()
        for topology in [(4, [(0, 1, 2)]*2), (4, [(0, 1, 2), (1, 2, 3)]),
                         (5, actual()[1]), (4, [(0, 1, 2), (0, 2, 3, 4)]),
                         (4, [(0, 1, 2), (0, 2, True)])]:
            with self.subTest(topology=topology):
                with self.assertRaisesRegex(ValueError, 'E3_EVALUATED_TOPOLOGY_MISMATCH'):
                    r.triangle_count_evidence(d, b, 3, 2, lambda: topology)

    def test_accessor_bounds_alignment_types_and_unsupported_layouts_refused(self):
        mutations = [
            lambda d: d['accessors'][0].update(count=8),
            lambda d: d['accessors'][0].update(count=True),
            lambda d: d['accessors'][0].update(count=9.0),
            lambda d: d['accessors'][0].update(count=3000000000),
            lambda d: d['accessors'][0].update(byteOffset=2),
            lambda d: d['accessors'][0].update(byteOffset=1),
            lambda d: d['accessors'][0].update(byteOffset=-1),
            lambda d: d['accessors'][0].update(componentType=5126),
            lambda d: d['accessors'][0].update(normalized=True),
            lambda d: d['accessors'][0].update(type='VEC3'),
            lambda d: d['accessors'][0].update(sparse={}),
            lambda d: d['accessors'][0].update(bufferView=True),
            lambda d: d['accessors'][1].update(sparse={}),
            lambda d: d['accessors'][1].update(count=3),
            lambda d: d['accessors'][1].update(count=False),
            lambda d: d['bufferViews'][0].update(byteStride=2),
            lambda d: d['bufferViews'][0].update(byteOffset=6),
            lambda d: d['bufferViews'][0].update(byteOffset=3),
            lambda d: d['bufferViews'][0].update(byteLength=2),
            lambda d: d['bufferViews'][0].update(buffer=True),
            lambda d: d['bufferViews'][0].update(extensions={'EXT_meshopt_compression': {}}),
            lambda d: d['buffers'][0].update(byteLength=1),
            lambda d: d['buffers'][0].update(byteLength=1000),
            lambda d: d['buffers'][0].update(uri='external.bin'),
        ]
        for i, mutate in enumerate(mutations):
            with self.subTest(mutation=i):
                d, b = fixture()
                mutate(d)
                with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                    r.source_duplicate_faces(d, b)
        d, b = fixture()
        for data in (b[:-1], b+b'\x00'*4):
            with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                r.source_duplicate_faces(d, data)

    def test_alternate_modes_multiple_meshes_primitives_and_repeated_indices_refused(self):
        for mutate in [lambda d: d['meshes'].append(copy.deepcopy(d['meshes'][0])),
                       lambda d: d['meshes'][0]['primitives'].append(copy.deepcopy(d['meshes'][0]['primitives'][0])),
                       lambda d: d['meshes'][0]['primitives'][0].update(targets=[{}]),
                       lambda d: d['meshes'][0]['primitives'][0].pop('indices')]:
            d, b = fixture()
            mutate(d)
            with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                r.source_duplicate_faces(d, b)
        for mode in (0, 1, 2, 3, 5, 6, True):
            d, b = fixture()
            d['meshes'][0]['primitives'][0]['mode'] = mode
            with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                r.source_duplicate_faces(d, b)
        d, b = fixture((0, 0, 1, 0, 1, 2))
        with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
            r.source_duplicate_faces(d, b)

    def test_scene_reachability_cycle_multiparent_and_instancing_refused(self):
        cases = [[], [0, 0], [True], [2]]
        for roots in cases:
            d, b = fixture()
            d['scenes'][0]['nodes'] = roots
            with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                r.source_duplicate_faces(d, b)
        for mutate in [lambda d: d['nodes'].append({'mesh': 0}),
                       lambda d: d['nodes'][0].update(children=[0]),
                       lambda d: d['nodes'][0].update(mesh=True),
                       lambda d: d['nodes'][0].update(skin=0),
                       lambda d: d['nodes'][0].update(extensions={'EXT_mesh_gpu_instancing': {}})]:
            d, b = fixture()
            mutate(d)
            with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
                r.source_duplicate_faces(d, b)
        d, b = fixture()
        d['nodes'] += [dict(children=[0]), dict(children=[0])]
        d['scenes'][0]['nodes'] = [1, 2]
        with self.assertRaisesRegex(ValueError, 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'):
            r.source_duplicate_faces(d, b)

    def test_evaluated_mesh_is_cleared_on_success_and_failure(self):
        cleared = []
        mesh = NS(vertices=[None]*4, loop_triangles=[NS(vertices=(2, 1, 0)), NS(vertices=(3, 2, 0))],
                  calc_loop_triangles=lambda: None)
        evaluated = NS(to_mesh=lambda: mesh, to_mesh_clear=lambda: cleared.append(True))
        obj = NS(type='MESH', evaluated_get=lambda deps: evaluated)
        bpy = NS(context=NS(scene=NS(objects=[obj]), evaluated_depsgraph_get=lambda: None))
        self.assertEqual(r.evaluated_triangle_topology(bpy), actual())
        self.assertEqual(len(cleared), 1)
        def fail():
            raise RuntimeError('synthetic')
        mesh.calc_loop_triangles = fail
        with self.assertRaises(RuntimeError):
            r.evaluated_triangle_topology(bpy)
        self.assertEqual(len(cleared), 2)
        bpy.context.scene.objects.append(obj)
        with self.assertRaisesRegex(ValueError, 'E3_EVALUATED_TOPOLOGY_MISMATCH'):
            r.evaluated_triangle_topology(bpy)


if __name__ == '__main__':
    unittest.main()
