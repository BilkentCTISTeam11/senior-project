"""OC-07 07a: a partial scan made from a complete model. Evaluation tooling, never run by the worker.

Arguments after `--`: work directory, arc in degrees, yaw in degrees. Reads `model.glb` (floor-centred, +Z front),
writes `skin.glb` (the ground truth: one fused surface), `partial.glb` (what cameras on the arc see, turned by the
yaw) and `partial.json`. No random numbers: the same input gives the same output.

Blender is Z-up: glTF +Z (front) is Blender -Y, glTF +X is Blender +X, glTF +Y is Blender +Z."""
import bpy, bmesh, sys, math, json, os
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

work, arc, yaw = sys.argv[sys.argv.index('--') + 1:][:3]
arc = float(arc)
yaw = float(yaw)

MIN_VOXEL = 0.008
MAX_TRIANGLES = 40000
CAMERA_STEP = 15.0
CAMERA_HEIGHTS = (0.4, 1.0, 1.7)
# A surface seen from less than about 8.6 degrees above itself is not reconstructed.
GRAZING = 0.15
SMALL_COMPONENT = 0.001
RAY_SLACK = 5e-4
FACINGS = ('front', 'back', 'left', 'right', 'top', 'bottom')


def facing(normal):
    x, y, z = abs(normal.x), abs(normal.y), abs(normal.z)
    if y >= x and y >= z:
        return 'front' if normal.y < 0 else 'back'
    if x >= z:
        return 'right' if normal.x > 0 else 'left'
    return 'top' if normal.z > 0 else 'bottom'


def area_by_facing(bm):
    areas = dict.fromkeys(FACINGS, 0.0)
    for face in bm.faces:
        areas[facing(face.normal)] += face.calc_area()
    return areas


def extents(bm):
    lo = Vector([min(v.co[a] for v in bm.verts) for a in range(3)])
    hi = Vector([max(v.co[a] for v in bm.verts) for a in range(3)])
    return lo, hi


def boundary_edges(vertex):
    return [e for e in vertex.link_edges if len(e.link_faces) == 1]


def branched(bm):
    return sum(1 for v in bm.verts if len(boundary_edges(v)) > 2)


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(work, 'model.glb'))
meshes = sorted((o for o in bpy.context.scene.objects if o.type == 'MESH'), key=lambda o: o.name)
if not meshes:
    raise RuntimeError('The model has no mesh')
# World transforms go into the vertices: a parent's scale would otherwise be lost when the meshes are joined.
for o in meshes:
    world = o.matrix_world.copy()
    o.data = o.data.copy()
    o.parent = None
    o.data.transform(world)
    o.matrix_world = Matrix.Identity(4)
    o.data.materials.clear()
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
obj = bpy.context.view_layer.objects.active
for other in [o for o in bpy.context.scene.objects if o != obj]:
    bpy.data.objects.remove(other, do_unlink=True)
original = obj.data.copy()

# The skin: one closed surface of even triangles. The voxel grows until the triangle budget holds, so a large
# product is not decimated into a few huge triangles (the cut would then follow those, not the visibility).
voxel = MIN_VOXEL
for _attempt in range(6):
    obj.data = original.copy()
    remesh = obj.modifiers.new('skin', 'REMESH')
    remesh.mode = 'VOXEL'
    remesh.voxel_size = voxel
    remesh.adaptivity = 0.0
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    triangles = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    if triangles <= MAX_TRIANGLES:
        break
    voxel *= math.sqrt(triangles / MAX_TRIANGLES) * 1.03
else:
    raise RuntimeError('The skin does not fit the triangle budget')
if triangles == 0:
    raise RuntimeError('The skin is empty')

bm = bmesh.new()
bm.from_mesh(obj.data)
bmesh.ops.triangulate(bm, faces=list(bm.faces))
bm.normal_update()
bm.to_mesh(obj.data)
obj.data.update()
bpy.ops.export_scene.gltf(filepath=os.path.join(work, 'skin.glb'), export_format='GLB', export_apply=True, export_yup=True)

bm.verts.ensure_lookup_table()
bm.faces.ensure_lookup_table()
skin_triangles = len(bm.faces)
skin_area = area_by_facing(bm)
lo, hi = extents(bm)
size = hi - lo
radius = max(1.2, 1.2 * size.length)
centre_x = (lo.x + hi.x) / 2
centre_y = (lo.y + hi.y) / 2
cameras = []
steps = int(math.floor(arc / CAMERA_STEP + 1e-6))
for step in range(steps + 1):
    # Centred on the front, also for an arc that is not a whole number of steps.
    angle = math.radians((step - steps / 2) * CAMERA_STEP)
    for height in CAMERA_HEIGHTS:
        cameras.append(Vector((centre_x + radius * math.sin(angle), centre_y - radius * math.cos(angle), lo.z + height)))
tree = BVHTree.FromBMesh(bm, epsilon=0.0)


def seen(point, normal):
    for camera in cameras:
        to = point - camera
        distance = to.length
        if normal.dot(-to) / distance < GRAZING:
            continue
        hit = tree.ray_cast(camera, to / distance, distance + 1e-3)
        if hit[0] is not None and abs(hit[3] - distance) < RAY_SLACK:
            return True
    return False


# A face stays when its own centre and all three of its corners are seen.
seen_vertices = {v.index for v in bm.verts if seen(v.co, v.normal)}
unseen = [f for f in bm.faces if not (all(v.index in seen_vertices for v in f.verts) and seen(f.calc_center_median(), f.normal))]
bmesh.ops.delete(bm, geom=unseen, context='FACES')
branched_before = branched(bm)

# Culling leaves faces that hang on one vertex or stick out as a tooth. Take them away until every boundary vertex
# has exactly two boundary edges.
passes = 0
while passes < 200:
    bad = set()
    for vertex in bm.verts:
        if len(boundary_edges(vertex)) > 2:
            bad.update(vertex.link_faces)
    for face in bm.faces:
        if sum(1 for e in face.edges if len(e.link_faces) == 1) >= 2:
            bad.add(face)
    if not bad:
        break
    bmesh.ops.delete(bm, geom=list(bad), context='FACES')
    passes += 1

total = sum(f.calc_area() for f in bm.faces)
visited = set()
dropped_components = 0
dropped_area = 0.0
small = []
for face in list(bm.faces):
    if face in visited:
        continue
    component = [face]
    visited.add(face)
    stack = [face]
    while stack:
        current = stack.pop()
        for edge in current.edges:
            for other in edge.link_faces:
                if other not in visited:
                    visited.add(other)
                    component.append(other)
                    stack.append(other)
    component_area = sum(f.calc_area() for f in component)
    if component_area < SMALL_COMPONENT * total:
        small.extend(component)
        dropped_components += 1
        dropped_area += component_area
if small:
    bmesh.ops.delete(bm, geom=small, context='FACES')
loose = [v for v in bm.verts if not v.link_faces]
if loose:
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
if not bm.faces:
    raise RuntimeError('Nothing of the model is seen from this arc')

bm.normal_update()
kept_area = area_by_facing(bm)
partial_lo, partial_hi = extents(bm)
partial_size = partial_hi - partial_lo
report = dict(
    arc=arc, yaw=yaw, cameras=len(cameras), voxel=voxel, skinTriangles=skin_triangles, keptTriangles=len(bm.faces),
    branchedBefore=branched_before, branchedAfter=branched(bm), tidyPasses=passes,
    droppedComponents=dropped_components, droppedArea=dropped_area, skinArea=skin_area, keptArea=kept_area,
    # Width, depth, height.
    skinSize=[size.x, size.y, size.z], partialSize=[partial_size.x, partial_size.y, partial_size.z],
)
bm.to_mesh(obj.data)
bm.free()
obj.data.transform(Matrix.Rotation(math.radians(yaw), 4, 'Z'))
obj.data.update()
bpy.ops.export_scene.gltf(filepath=os.path.join(work, 'partial.glb'), export_format='GLB', export_apply=True, export_yup=True)
with open(os.path.join(work, 'partial.json'), 'w') as f:
    json.dump(report, f, allow_nan=False)
