"""Generates the synthetic GLBs of the OC-11 slice 3 part-replacement Blender test (tube.integration.test.ts).

Run with Blender, never imported by the worker:
    blender --background --python generate_tube_fixtures.py -- <output-directory>

Everything is built from numbers here, in glTF coordinates (Y up, metres; `B` turns a point into Blender's x, -z, y). Every
tube is a closed swept shell (24 sides, a ring every 3 mm, flat end caps); a "melted" stretch is the same tube swollen by a
smooth bump with a deterministic ripple, as a scan of chrome comes out. Prints `KEYIF_TUBE_FIXTURE <name>` for each file.

- straight_blob: a straight tube (radius 12 mm) along X from -0.30 to 0.30 m at y = 0.40, z = 0, swollen to about 2.2x its
  radius over |x| < 5 cm; and a separate 0.4 x 0.05 x 0.3 m block above it (y 0.55 to 0.60), so the model has a body.
- straight_gap: the same tube broken: nothing between x = -0.02 and 0.02 (both pieces capped), and the block.
- sled: two sled runners (radius 12 mm, z = -0.2 and z = +0.2), each lying along X at y = 0.012 from x = -0.25 to 0.15, bending
  up through a quarter circle of radius 6 cm and rising to y = 0.45; each melted on the runner around x = -0.05; and the
  block on top (y 0.45 to 0.50).
- tapered_leg: a vertical leg at x = z = 0 from y = 0.02 (radius 10 mm) to y = 0.44 (radius 15 mm), melted around y = 0.22,
  under the block (y 0.44 to 0.50).
- beaded: a straight tube along X whose radius jumps every 1 cm to a fixed pseudo-random value between 10 and 14.5 mm (each
  section a clean circle, the radii disagree): a fit too noisy to trust.
- end_blob: a straight tube along X from -0.30 to 0.30 whose last 8 cm (x > 0.22) are one swollen blob up to its end.
"""
import bpy, bmesh, sys, os, math
from mathutils import Vector

out_dir = sys.argv[sys.argv.index('--') + 1]
os.makedirs(out_dir, exist_ok=True)


def B(p):
    return Vector((p[0], -p[2], p[1]))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, srgb):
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
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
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


def block(lo, hi, mat):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    size = [hi[a] - lo[a] for a in range(3)]
    middle = [(hi[a] + lo[a]) / 2 for a in range(3)]
    for v in bm.verts:
        g = Vector((v.co.x * size[0], v.co.z * size[1], -v.co.y * size[2]))
        v.co = B(Vector(middle) + g)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=6, use_grid_fill=True)
    link('block', bm, mat)


def frames(path):
    tangents = []
    for k in range(len(path)):
        a = path[max(0, k - 1)]
        b = path[min(len(path) - 1, k + 1)]
        tangents.append((b - a).normalized())
    helper = Vector((0, 0, 1)) if abs(tangents[0].z) < 0.9 else Vector((1, 0, 0))
    normals = [tangents[0].cross(helper).normalized()]
    for t in tangents[1:]:
        n = normals[-1] - t * normals[-1].dot(t)
        normals.append(n.normalized())
    return tangents, normals


def sweep(name, path, radius, mat, swell=None, sides=24):
    """A closed tube along `path` (glTF points). radius(k) gives each ring's radius; swell(k, angle) its factor."""
    tangents, normals = frames(path)
    bm = bmesh.new()
    rings = []
    for k, (p, t, n) in enumerate(zip(path, tangents, normals)):
        b = t.cross(n)
        ring = []
        for j in range(sides):
            a = 2 * math.pi * j / sides
            factor = swell(k, a) if swell else 1.0
            ring.append(bm.verts.new(B(p + (n * math.cos(a) + b * math.sin(a)) * radius(k) * factor)))
        rings.append(ring)
    for k in range(len(rings) - 1):
        for j in range(sides):
            jn = (j + 1) % sides
            bm.faces.new((rings[k][j], rings[k][jn], rings[k + 1][jn], rings[k + 1][j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    link(name, bm, mat)


def line(a, b, step=0.003):
    count = max(2, int(math.ceil((b - a).length / step)) + 1)
    return [a.lerp(b, i / (count - 1)) for i in range(count)]


def bump(s, s0, width, height):
    return 1.0 + height * math.exp(-((s - s0) / width) ** 2)


def ripple(k, a, amount):
    return 1.0 + amount * math.sin(3 * a + 0.7 * k) * math.cos(5 * a - 0.3 * k)


def save(name):
    path = os.path.join(out_dir, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True, export_yup=True)
    print('KEYIF_TUBE_FIXTURE', name)


R = 0.012

# straight_blob
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
xs = [p.x for p in path]
sweep('tube', path, lambda k: R, steel, lambda k, a: bump(xs[k], 0.0, 0.03, 1.2) * (ripple(k, a, 0.08) if abs(xs[k]) < 0.06 else 1.0))
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('straight_blob')

# straight_gap
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
sweep('tube left', line(Vector((-0.30, 0.40, 0.0)), Vector((-0.02, 0.40, 0.0))), lambda k: R, steel)
sweep('tube right', line(Vector((0.02, 0.40, 0.0)), Vector((0.30, 0.40, 0.0))), lambda k: R, steel)
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('straight_gap')

# sled: runner, quarter bend (radius 6 cm), upright
def sled_path(z):
    runner = line(Vector((-0.25, R, z)), Vector((0.15, R, z)))
    bend = []
    for i in range(1, 31):
        angle = -math.pi / 2 + (math.pi / 2) * i / 30
        bend.append(Vector((0.15 + 0.06 * math.cos(angle), R + 0.06 + 0.06 * math.sin(angle), z)))
    upright = line(Vector((0.21, R + 0.06, z)), Vector((0.21, 0.45, z)))[1:]
    return runner + bend + upright

reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
for name, z in (('runner left', -0.2), ('runner right', 0.2)):
    path = sled_path(z)
    sweep(name, path, lambda k: R, steel,
          lambda k, a, path=path: bump(path[k].x, -0.05, 0.025, 1.0) * (ripple(k, a, 0.08) if abs(path[k].x + 0.05) < 0.05 and path[k].y < 0.05 else 1.0))
block(Vector((-0.25, 0.45, -0.25)), Vector((0.25, 0.50, 0.25)), wood)
save('sled')

# tapered_leg
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((0.0, 0.02, 0.0)), Vector((0.0, 0.44, 0.0)))
ys = [p.y for p in path]
sweep('leg', path, lambda k: 0.010 + 0.005 * (ys[k] - 0.02) / 0.42, steel,
      lambda k, a: bump(ys[k], 0.22, 0.025, 1.0) * (ripple(k, a, 0.08) if abs(ys[k] - 0.22) < 0.05 else 1.0))
block(Vector((-0.2, 0.44, -0.2)), Vector((0.2, 0.50, 0.2)), wood)
save('tapered_leg')

# beaded
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
def bead(k):
    i = int((path[k].x + 0.30) / 0.01)
    return 0.010 + 0.0045 * ((math.sin(i * 12.9898) * 43758.5453) % 1.0)
sweep('tube', path, bead, steel)
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('beaded')

# end_blob
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
sweep('tube', path, lambda k: R, steel, lambda k, a: (1.0 + 1.3 * min(1.0, max(0.0, (path[k].x - 0.22) / 0.02))) * (ripple(k, a, 0.1) if path[k].x > 0.22 else 1.0))
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('end_blob')


def jitter(k, j, amount):
    """A fixed pseudo-random radial factor per vertex, uniform in 1 +- amount / R (a scanned chrome surface's noise)."""
    return 1.0 + (((math.sin(k * 12.9898 + j * 78.233) * 43758.5453) % 1.0) - 0.5) * 2 * amount / R


def sweep_noisy(name, path, mat, amount, swell=None, sides=24):
    tangents, normals = frames(path)
    bm = bmesh.new()
    rings = []
    for k, (p, t, n) in enumerate(zip(path, tangents, normals)):
        b = t.cross(n)
        ring = []
        for j in range(sides):
            a = 2 * math.pi * j / sides
            factor = jitter(k, j, amount) * (swell(k, a) if swell else 1.0)
            ring.append(bm.verts.new(B(p + (n * math.cos(a) + b * math.sin(a)) * R * factor)))
        rings.append(ring)
    for k in range(len(rings) - 1):
        for j in range(sides):
            jn = (j + 1) % sides
            bm.faces.new((rings[k][j], rings[k][jn], rings[k + 1][jn], rings[k + 1][j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    link(name, bm, mat)


# noisy_chrome / noisy_rough: the straight blob tube with every vertex jittered (uniform +-2 mm: sections fit at about
# 1 mm rms, within the 2 mm slice limit; +-6 mm: about 3 mm rms, no section fits).
for name, amount in (('noisy_chrome', 0.002), ('noisy_rough', 0.006)):
    reset()
    steel = material('steel', (0.62, 0.62, 0.64))
    wood = material('wood', (0.55, 0.35, 0.2))
    path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
    xs = [p.x for p in path]
    sweep_noisy('tube', path, steel, amount, lambda k, a: bump(xs[k], 0.0, 0.03, 1.2))
    block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
    save(name)

# bracket: the straight tube, sound, with a small 3 x 1 cm lug welded on its side at x = 0, reaching 25.5 mm from the axis
# along -z: small enough that a bridge's delete band would take it whole, without a trace in the cut's loops.
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
sweep('tube', line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0))), lambda k: R, steel)
block(Vector((-0.015, 0.395, -0.0255)), Vector((0.015, 0.405, -0.005)), steel)
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('bracket')

# sled_swollen: one sled runner (radius 12 mm) whose runner is swollen to 1.4 x its radius from its back end to the start of
# the bend (x < 0.15), with the bend and the upright sound: the region covers only the swollen runner (rule 38).
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = sled_path(0.0)
sweep('runner', path, lambda k: R, steel,
      lambda k, a, path=path: (1.0 + 0.4 * min(1.0, max(0.0, (0.15 - path[k].x) / 0.02)) if path[k].y < 0.02 else 1.0) * (ripple(k, a, 0.04) if path[k].x < 0.15 and path[k].y < 0.02 else 1.0))
block(Vector((-0.25, 0.45, -0.15)), Vector((0.25, 0.50, 0.15)), wood)
save('sled_swollen')

# swollen_alone: a straight tube swollen to 1.4 x and lumpy everywhere (sections at about 2.5 mm rms): no sound part
# anywhere (rule 38 refuses).
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
sweep('tube', path, lambda k: R * 1.4, steel, lambda k, a: ripple(k, a, 0.3))
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('swollen_alone')

# crossing: two straight tubes crossing at x = z = 0 (one along X, one along Z), the X one melted near the crossing: its new
# tube would pass through the Z tube's kept surface.
reset()
steel = material('steel', (0.62, 0.62, 0.64))
wood = material('wood', (0.55, 0.35, 0.2))
path = line(Vector((-0.30, 0.40, 0.0)), Vector((0.30, 0.40, 0.0)))
xs = [p.x for p in path]
sweep('tube x', path, lambda k: R, steel, lambda k, a: bump(xs[k], 0.06, 0.02, 1.0))
sweep('tube z', line(Vector((0.0, 0.40, -0.25)), Vector((0.0, 0.40, 0.25))), lambda k: R, steel)
block(Vector((-0.2, 0.55, -0.15)), Vector((0.2, 0.60, 0.15)), wood)
save('crossing')
