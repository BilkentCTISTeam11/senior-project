"""OC-07 07a: how much of the ground truth a candidate covers. Evaluation tooling, never run by the worker.

Arguments after `--`: work directory, the yaw in degrees the candidate was turned by, tolerance in metres. Reads
`truth.glb` and `candidate.glb`, writes `measure.json`. The candidate is turned back, then both are compared where
they stand: nothing is recentred, because a missing back must not read as a shifted front."""
import bpy, bmesh, sys, math, json, os
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

work, yaw, tolerance = sys.argv[sys.argv.index('--') + 1:][:3]
yaw = float(yaw)
tolerance = float(tolerance)
FACINGS = ('front', 'back', 'left', 'right', 'top', 'bottom')
# One sample per this much surface, so that a large flat triangle is not judged by its centre alone.
SAMPLE_SPACING = 0.03
MAX_SPLIT = 12
FAR = 1.0


def facing(normal):
    x, y, z = abs(normal.x), abs(normal.y), abs(normal.z)
    if y >= x and y >= z:
        return 'front' if normal.y < 0 else 'back'
    if x >= z:
        return 'right' if normal.x > 0 else 'left'
    return 'top' if normal.z > 0 else 'bottom'


def load(name, turn):
    """All meshes of a file as one triangulated world-space bmesh."""
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(work, name))
    bm = bmesh.new()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in sorted((o for o in bpy.context.scene.objects if o not in before and o.type == 'MESH'), key=lambda o: o.name):
        mesh = obj.evaluated_get(depsgraph).to_mesh()
        mesh.transform(turn @ obj.matrix_world)
        bm.from_mesh(mesh)
        obj.evaluated_get(depsgraph).to_mesh_clear()
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.normal_update()
    bm.faces.ensure_lookup_table()
    return bm


def samples(face):
    """(point, area) pairs: the centres of k x k equal parts of a triangle."""
    a, b, c = (v.co for v in face.verts)
    area = face.calc_area()
    k = max(1, min(MAX_SPLIT, math.ceil(math.sqrt(area) / SAMPLE_SPACING)))
    share = area / (k * k)
    for i in range(k):
        for j in range(k - i):
            u, v = (i + 1 / 3) / k, (j + 1 / 3) / k
            yield a + (b - a) * u + (c - a) * v, share
            if j < k - i - 1:
                u, v = (i + 2 / 3) / k, (j + 2 / 3) / k
                yield a + (b - a) * u + (c - a) * v, share


def distance(tree, point):
    if tree is None:
        return FAR
    found = tree.find_nearest(point, FAR)
    return found[3] if found and found[3] is not None else FAR


def size(bm):
    if not bm.verts:
        return [0.0, 0.0, 0.0]
    return [max(v.co[a] for v in bm.verts) - min(v.co[a] for v in bm.verts) for a in range(3)]


bpy.ops.wm.read_factory_settings(use_empty=True)
truth = load('truth.glb', Matrix.Identity(4))
candidate = load('candidate.glb', Matrix.Rotation(math.radians(-yaw), 4, 'Z'))
truth_tree = BVHTree.FromBMesh(truth, epsilon=0.0) if truth.faces else None
candidate_tree = BVHTree.FromBMesh(candidate, epsilon=0.0) if candidate.faces else None

area = dict.fromkeys(FACINGS, 0.0)
covered = dict.fromkeys(FACINGS, 0.0)
gap = dict.fromkeys(FACINGS, 0.0)
for face in truth.faces:
    side = facing(face.normal)
    for point, share in samples(face):
        d = distance(candidate_tree, point)
        area[side] += share
        gap[side] += d * share
        if d <= tolerance:
            covered[side] += share
candidate_area = 0.0
excess_area = 0.0
for face in candidate.faces:
    for point, share in samples(face):
        candidate_area += share
        if distance(truth_tree, point) > tolerance:
            excess_area += share

truth_area = sum(area.values())
truth_size = size(truth)
candidate_size = size(candidate)
report = dict(
    tolerance=tolerance,
    truthArea=truth_area,
    candidateArea=candidate_area,
    # Share of the ground truth within the tolerance of the candidate; null where the truth has no such surface.
    coverage={**{side: (covered[side] / area[side] if area[side] > 1e-9 else None) for side in FACINGS},
              'all': sum(covered.values()) / truth_area if truth_area > 1e-9 else None},
    # Mean distance in metres, capped at one metre per sample.
    meanGap={**{side: (gap[side] / area[side] if area[side] > 1e-9 else None) for side in FACINGS},
             'all': sum(gap.values()) / truth_area if truth_area > 1e-9 else None},
    truthAreaByFacing=area,
    excessArea=excess_area,
    excessShare=excess_area / candidate_area if candidate_area > 1e-9 else None,
    # Width, depth, height of the candidate over the ground truth's.
    sizeRatio=[candidate_size[a] / truth_size[a] if truth_size[a] > 1e-9 else None for a in (0, 1, 2)],
)
with open(os.path.join(work, 'measure.json'), 'w') as f:
    json.dump(report, f, allow_nan=False)
