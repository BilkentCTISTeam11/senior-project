"""Read-only E3 numeric probe. No render, mesh edit, save or evidence publication."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import struct
import sys


def accessor(document, binary, index):
    a = document['accessors'][index]
    assert not a.get('sparse') and a.get('bufferView') is not None
    view = document['bufferViews'][a['bufferView']]
    assert view.get('buffer', 0) == 0 and not view.get('extensions')
    code, size = {5120: ('b', 1), 5121: ('B', 1), 5122: ('h', 2),
                  5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}[a['componentType']]
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    stride = view.get('byteStride', size * width)
    offset = view.get('byteOffset', 0) + a.get('byteOffset', 0)
    values = [struct.unpack_from('<' + code * width, binary, offset + stride * i)
              for i in range(a['count'])]
    if a.get('normalized'):
        divisor = {5120: 127, 5121: 255, 5122: 32767, 5123: 65535}[a['componentType']]
        values = [tuple(max(v / divisor, -1) for v in row) for row in values]
    return values


def analyze(document, binary):
    result = collections.Counter()
    modes = collections.Counter()
    nodes = collections.Counter(n['mesh'] for n in document.get('nodes', []) if 'mesh' in n)
    result.update(meshes=len(document.get('meshes', [])), mesh_nodes=sum(nodes.values()))
    for mi, mesh in enumerate(document.get('meshes', [])):
        for primitive in mesh['primitives']:
            result['primitives'] += 1
            mode = primitive.get('mode', 4)
            modes[str(mode)] += 1
            positions = accessor(document, binary, primitive['attributes']['POSITION'])
            indices = ([r[0] for r in accessor(document, binary, primitive['indices'])]
                       if 'indices' in primitive else list(range(len(positions))))
            if mode == 4:
                assert len(indices) % 3 == 0
                triangles = list(zip(indices[::3], indices[1::3], indices[2::3]))
            elif mode == 5:
                triangles = [tuple(indices[i:i+3]) for i in range(len(indices)-2)]
            elif mode == 6:
                triangles = [(indices[0], indices[i], indices[i+1]) for i in range(1, len(indices)-1)]
            else:
                result['non_triangle_primitives'] += 1
                continue
            seen = set()
            for tri in triangles:
                result['source_triangles'] += 1
                key = tuple(sorted(tri))
                result['duplicate_index_faces'] += key in seen
                seen.add(key)
                result['repeated_index_triangles'] += len(set(tri)) < 3
                a, b, c = [positions[i] for i in tri]
                result['coincident_position_triangles'] += len(set((a, b, c))) < 3
                ab = [b[i] - a[i] for i in range(3)]
                ac = [c[i] - a[i] for i in range(3)]
                cross = [ab[1]*ac[2]-ab[2]*ac[1], ab[2]*ac[0]-ab[0]*ac[2], ab[0]*ac[1]-ab[1]*ac[0]]
                result['exact_zero_area_triangles'] += all(v == 0 for v in cross)
            result['unreferenced_positions'] += len(positions) - len(set(indices))
    return {**result, 'modes': dict(modes), 'mesh_node_instances': dict(nodes)}


def main():
    import bpy
    assert tuple(bpy.app.version) == (4, 2, 3)
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--renderer', required=True)
    parser.add_argument('--output-root', required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    spec = importlib.util.spec_from_file_location('renderer', args.renderer)
    r = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(r)
    input_file = Path(args.input)
    row = r.strict_json(r.read_file(input_file))
    original, source_bytes, render_file, render_bytes, document, binary, bridge = r.verify_inputs(
        row, input_file, Path(args.output_root))
    before = analyze(document, binary)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    r.import_document(bpy, render_file, document, binary)
    bounds, count = r.evaluated_geometry(bpy)
    r.verify_inputs(row, input_file, Path(args.output_root))
    assert r.digest(r.read_file(original)) == r.digest(source_bytes)
    assert r.digest(r.read_file(render_file)) == r.digest(render_bytes)
    print('E3_NUMERIC ' + json.dumps(dict(source_id=row['source_id'], worker=row['expected_triangle_count'],
          blender=count, difference=row['expected_triangle_count']-count, **before,
          original_unchanged=True, bridge_unchanged=True, blender_version=bpy.app.version_string)))


if __name__ == '__main__':
    main()
