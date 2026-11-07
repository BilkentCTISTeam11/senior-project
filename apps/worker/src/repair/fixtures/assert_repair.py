"""Python-level assertions on a Blender repair output (test-only, run by repair.integration.test.ts).

    blender --background --python-exit-code 1 --python assert_repair.py -- <source.glb> <repaired.glb> <spec.json> <result.json>

Any failed assertion raises, which exits Blender non-zero and fails the test. Coordinates are glTF Y-up metres.
Checks, driven by the spec taken from manifest.json:
  * every source triangle (position AND winding) is still present, unmoved, in the repaired model;
  * the number of added triangles equals metrics.newFaceCount;
  * welded, the repaired surface is closed (no boundary edge), manifold, consistently wound and outward facing;
  * the new triangles lie where the repair kind says (base cap at y=0 facing down, hole patch in the wall plane, ...).
"""
import bpy, sys, json, math
from collections import Counter

source_path, repaired_path, spec_path, result_path = sys.argv[sys.argv.index('--') + 1:]
spec = json.load(open(spec_path))
DIGITS = 5


def gltf(v):
    return (round(v.x, DIGITS) + 0.0, round(v.z, DIGITS) + 0.0, round(-v.y, DIGITS) + 0.0)


def load_triangles(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = []
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH':
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            for tri in mesh.loop_triangles:
                points = [gltf(obj.matrix_world @ mesh.vertices[i].co) for i in tri.vertices]
                triangles.append(points)
        finally:
            evaluated.to_mesh_clear()
    return triangles


def canonical(points):
    """Cyclic rotation starting at the smallest vertex: keeps winding, ignores which corner comes first."""
    start = min(range(3), key=lambda i: points[i])
    return tuple(points[(start + k) % 3] for k in range(3))


def area_normal(points):
    a, b, c = points
    u = [b[k] - a[k] for k in range(3)]
    v = [c[k] - a[k] for k in range(3)]
    n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    length = math.sqrt(sum(x * x for x in n))
    return length / 2, [x / length for x in n] if length > 1e-12 else [0.0, 0.0, 0.0]


source = load_triangles(source_path)
repaired = load_triangles(repaired_path)
source_counter = Counter(canonical(t) for t in source)
repaired_counter = Counter(canonical(t) for t in repaired)

# 1. No change to source triangles: each one survives with the same corners and winding.
lost = source_counter - repaired_counter
assert not lost, 'source triangles changed or lost: %d, e.g. %s' % (sum(lost.values()), list(lost)[:2])

# 2. Added triangle count matches what the repair claims.
added = list((repaired_counter - source_counter).elements())
assert len(repaired) == len(source) + spec['newFaceCount'], 'triangle count %d != %d + %d' % (len(repaired), len(source), spec['newFaceCount'])
assert len(added) == spec['newFaceCount'], 'added %d triangles, metrics say %d' % (len(added), spec['newFaceCount'])
assert added, 'a repair that adds nothing must not reach this check'

# 3. Welded topology of the whole repaired model.
directed = Counter()
for t in repaired:
    for k in range(3):
        directed[(t[k], t[(k + 1) % 3])] += 1
undirected = Counter()
for (a, b), count in directed.items():
    undirected[frozenset((a, b))] += count
boundary = sum(1 for count in undirected.values() if count == 1)
non_manifold = sum(1 for count in undirected.values() if count > 2)
inconsistent = sum(1 for count in directed.values() if count > 1)
volume = sum(sum(t[0][k] * (t[1][(k + 1) % 3] * t[2][(k + 2) % 3] - t[1][(k + 2) % 3] * t[2][(k + 1) % 3]) for k in range(3)) for t in repaired) / 6
if spec.get('closedAfter'):
    assert boundary == 0, 'repaired surface still has %d boundary edges' % boundary
assert non_manifold == 0, '%d non-manifold edges' % non_manifold
assert inconsistent == 0, '%d edges traversed twice in the same direction (inconsistent winding)' % inconsistent
if spec.get('closedAfter') and spec.get('volume') is not None:
    # Positive signed volume of the exact expected size: normals point outward.
    assert abs(volume - spec['volume']) < spec['volume'] * 0.01, 'signed volume %.6f, expected %.6f' % (volume, spec['volume'])

# 4. Where the new triangles are.
facts = dict(sourceTriangles=len(source), repairedTriangles=len(repaired), addedTriangles=len(added), boundaryEdgesAfter=boundary, signedVolume=volume)
plane = spec.get('addedPlane')
if plane:
    axis = 'xyz'.index(plane['axis'])
    for t in added:
        for p in t:
            assert abs(p[axis] - plane['value']) < 2e-5, 'added vertex %s is off the %s=%s plane' % (p, plane['axis'], plane['value'])
        _, normal = area_normal(t)
        assert normal[axis] * plane['normalSign'] > 0.99, 'added triangle normal %s does not face %+d on %s' % (normal, plane['normalSign'], plane['axis'])
    total = sum(area_normal(t)[0] for t in added)
    facts['addedArea'] = total
    if plane.get('area') is not None:
        assert abs(total - plane['area']) < plane['area'] * 0.01, 'added area %.6f, expected %.6f' % (total, plane['area'])
    assert not any(area_normal(t)[0] <= 1e-9 for t in added), 'zero-area triangle added'
# No new triangle may be degenerate, whatever the repair kind.
assert not any(area_normal(t)[0] <= 1e-10 for t in added), 'degenerate (zero-area) added triangle'

# 5. Colour of the new patch is in LINEAR space (sRGB texel 0.8,0.4,0.2 -> 0.6038,0.1329,0.0331).
expected_colour = spec.get('patchColourLinear')
if expected_colour:
    names = [m.name for m in bpy.data.materials if m.name.startswith('Repair neighbouring colour')]
    assert names, 'no repair colour material found'
    material = bpy.data.materials[names[0]]
    shader = next(n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    colour = list(shader.inputs['Base Color'].default_value)[:3]
    facts['patchColour'] = colour
    for got, want in zip(colour, expected_colour):
        assert abs(got - want) < 0.01, 'patch colour %s != linear %s' % (colour, expected_colour)

json.dump(facts, open(result_path, 'w'))
print('KEYIF_ASSERT_OK', json.dumps(facts), flush=True)
