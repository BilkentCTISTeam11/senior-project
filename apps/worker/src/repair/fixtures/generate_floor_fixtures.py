"""Generates the synthetic GLBs of the OC-11 floor-removal Blender test (floor.integration.test.ts).

Run with Blender, never imported by the worker:
    blender --background --python generate_floor_fixtures.py -- <output-directory>

Everything is built from numbers here. Sizes in metres; the comments give glTF coordinates (Y up), the code builds Blender
ones (x, -z, y). Each part is a closed shell; parts may overlap, as a reconstruction's fused floor overlaps the tubes in it.

- sled_on_slab: a cantilever chair (seat, back, two runners, a back crossbar, two front uprights) standing in a flat-topped
  floor slab with a lumpy underside, which reaches into the runners: must be detected and removed.
- sled: the same chair without the slab: must not be detected.
- plinth_cabinet: a cabinet on a recessed plinth: no thin layer with air above.
- rug: a thin flat-topped mat with a lumpy underside and nothing above it.
- base_plate_table: a pedestal table on a made, flat-bottomed round plate.
"""
import bpy, bmesh, sys, os, math
from mathutils import Matrix, Vector

out_dir = sys.argv[sys.argv.index('--') + 1]
os.makedirs(out_dir, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, srgb):
    """A Principled material whose base colour is a 4x4 image (not uniform, so the exporter keeps the texture)."""
    image = bpy.data.images.new(name + ' texture', 4, 4)
    pixels = [srgb[0], srgb[1], srgb[2], 1.0] * 16
    pixels[0:4] = [srgb[0] * 0.9, srgb[1] * 0.9, srgb[2] * 0.9, 1.0]
    image.pixels = pixels
    image.pack()
    result = bpy.data.materials.new(name)
    result.use_nodes = True
    nodes = result.node_tree.nodes
    shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = image
    result.node_tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
    return result


def link(name, bm, mat):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(mat)
    uv_layer = mesh.uv_layers.new(name='UVMap')
    for polygon in mesh.polygons:
        for loop_index in polygon.loop_indices:
            uv_layer.data[loop_index].uv = (0.6, 0.6)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def blender(x, y, z):
    """glTF (x, y up, z) to Blender (x, -z, y)."""
    return Vector((x, -z, y))


def box(name, mat, x0, x1, y0, y1, z0, z1):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bm.transform(Matrix.Translation(blender((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)) @ Matrix.Diagonal((x1 - x0, z1 - z0, y1 - y0, 1.0)))
    return link(name, bm, mat)


def tube(name, mat, start, end, radius, segments=24, ring_step=0.01):
    """A closed cylinder from glTF point `start` to `end`, with a ring of vertices every `ring_step` along it (a scanned
    tube has vertices all along its length, which the rounded closure reads its sections from)."""
    a, b = blender(*start), blender(*end)
    axis = b - a
    rings = max(1, int(math.ceil(axis.length / ring_step)))
    bm = bmesh.new()
    loops = []
    for r in range(rings + 1):
        z = -axis.length / 2 + axis.length * r / rings
        loops.append([bm.verts.new((radius * math.cos(2 * math.pi * s / segments), radius * math.sin(2 * math.pi * s / segments), z)) for s in range(segments)])
    for r in range(rings):
        for s in range(segments):
            t = (s + 1) % segments
            bm.faces.new([loops[r][s], loops[r][t], loops[r + 1][t], loops[r + 1][s]])
    bm.faces.new(list(reversed(loops[0])))
    bm.faces.new(loops[-1])
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    rotation = Vector((0.0, 0.0, 1.0)).rotation_difference(axis.normalized()).to_matrix().to_4x4()
    bm.transform(Matrix.Translation((a + b) / 2) @ rotation)
    return link(name, bm, mat)


def slab(name, mat, x0, x1, z0, z1, top, bottom, steps=24, open_front=0):
    """A slab on a grid: a flat top at glTF y = top, an underside at y = bottom(x, z). Closed, or with `open_front` rim
    faces left out in the middle of its z1 edge (the slit the capture box cut in the owner's floor of 2026-11-26)."""
    bm = bmesh.new()
    upper = {}
    lower = {}
    for i in range(steps + 1):
        for k in range(steps + 1):
            x = x0 + (x1 - x0) * i / steps
            z = z0 + (z1 - z0) * k / steps
            upper[(i, k)] = bm.verts.new(blender(x, top, z))
            lower[(i, k)] = bm.verts.new(blender(x, bottom(x, z), z))
    for i in range(steps):
        for k in range(steps):
            q = [(i, k), (i + 1, k), (i + 1, k + 1), (i, k + 1)]
            bm.faces.new([upper[c] for c in q])
            bm.faces.new([lower[c] for c in reversed(q)])
    rim = [(i, 0) for i in range(steps)] + [(steps, k) for k in range(steps)] + [(i, steps) for i in range(steps, 0, -1)] + [(0, k) for k in range(steps, 0, -1)]
    gap = set(range((steps - open_front) // 2, (steps - open_front) // 2 + open_front))
    for n, c in enumerate(rim):
        d = rim[(n + 1) % len(rim)]
        if c[1] == steps and d[1] == steps and min(c[0], d[0]) in gap:
            continue
        bm.faces.new([upper[c], upper[d], lower[d], lower[c]])
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    return link(name, bm, mat)


def export(name):
    path = os.path.join(out_dir, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True, export_yup=True)
    print('KEYIF_FLOOR_FIXTURE', name, os.path.getsize(path), flush=True)


def sled_chair():
    red = material('Seat', (0.7, 0.05, 0.05))
    chrome = material('Chrome', (0.8, 0.8, 0.82))
    box('Seat', red, -0.25, 0.25, 0.42, 0.47, -0.25, 0.25)
    box('Back', red, -0.25, 0.25, 0.47, 0.85, -0.27, -0.23)
    # Runners along z with their axis 25 mm up (radius 15 mm), a crossbar behind, uprights at the front. The shells overlap
    # but share no vertex (a shared cap centre would weld them into one piece that the cut then splits).
    for x in (-0.22, 0.22):
        tube('Runner', chrome, (x, 0.025, -0.28), (x, 0.025, 0.22), 0.015)
        tube('Upright', chrome, (x, 0.03, 0.21), (x, 0.44, 0.21), 0.015)
    tube('Crossbar', chrome, (-0.232, 0.025, -0.27), (0.232, 0.025, -0.27), 0.015)


reset()
sled_chair()
floor = material('Floor', (0.75, 0.72, 0.68))
# The floor: flat top 25 mm up (the runners' axis), an underside between 0 and 14 mm, reaching 8 mm into the runners and
# the crossbar from inside (their outer halves stand clear of it, as the owner's chair's runners did).
slab('Floor', floor, -0.213, 0.213, -0.263, 0.22, 0.025, lambda x, z: 0.007 + 0.007 * math.sin(9 * x) * math.cos(11 * z))
export('sled_on_slab')

# 2026-11-26: the same floor cut open at its front edge (8 of 24 rim faces missing, all below the cut): measured and removed.
reset()
sled_chair()
floor = material('Floor', (0.75, 0.72, 0.68))
slab('Floor', floor, -0.213, 0.213, -0.263, 0.22, 0.025, lambda x, z: 0.007 + 0.007 * math.sin(9 * x) * math.cos(11 * z), open_front=8)
export('sled_on_open_slab')

# ... and with a hole in the seat as well (an open edge far above the floor band): not measured.
reset()
sled_chair()
seat = [o for o in bpy.context.scene.objects if o.name.startswith('Seat')][0]
bm = bmesh.new(); bm.from_mesh(seat.data)
bmesh.ops.delete(bm, geom=[max(bm.faces, key=lambda f: f.calc_center_median().z)], context='FACES_ONLY')
bm.to_mesh(seat.data); bm.free()
floor = material('Floor', (0.75, 0.72, 0.68))
slab('Floor', floor, -0.213, 0.213, -0.263, 0.22, 0.025, lambda x, z: 0.007 + 0.007 * math.sin(9 * x) * math.cos(11 * z), open_front=8)
export('sled_on_open_slab_seat_hole')

reset()
sled_chair()
export('sled')

reset()
wood = material('Wood', (0.55, 0.4, 0.25))
box('Plinth', wood, -0.28, 0.28, 0.0, 0.08, -0.18, 0.18)
box('Cabinet', wood, -0.3, 0.3, 0.08, 0.9, -0.2, 0.2)
export('plinth_cabinet')

reset()
wool = material('Wool', (0.6, 0.55, 0.5))
slab('Rug', wool, -0.8, 0.8, -0.5, 0.5, 0.012, lambda x, z: 0.002 + 0.002 * math.sin(5 * x) * math.cos(7 * z))
export('rug')

reset()
steel = material('Steel', (0.3, 0.3, 0.32))
oak = material('Oak', (0.6, 0.45, 0.3))
tube('Plate', steel, (0.0, 0.0, 0.0), (0.0, 0.015, 0.0), 0.25, segments=48)
tube('Column', steel, (0.0, 0.015, 0.0), (0.0, 0.7, 0.0), 0.03)
tube('Top', oak, (0.0, 0.7, 0.0), (0.0, 0.73, 0.0), 0.35, segments=48)
export('base_plate_table')
