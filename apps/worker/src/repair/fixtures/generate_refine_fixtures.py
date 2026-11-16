"""Generates the synthetic GLB of the OC-11 slice 2a refinement Blender test (refine.integration.test.ts).

Run with Blender, never imported by the worker:
    blender --background --python generate_refine_fixtures.py -- <output-directory>

Sizes in metres; comments give glTF coordinates (Y up), the code builds Blender ones (x, -z, y).

- body_with_faults: a 0.5 m box standing on y = 0 (x and z from -0.25 to 0.25) with
  - a 10 x 10 cm hole in its front face (glTF z = -0.25, centred at x = 0, y = 0.25),
  - a closed horizontal tube (radius 2 cm) from its right face (x = 0.25) to x = 0.45 at y = 0.25, z = 0, whose far end is
    open (a tube cut end),
  - a 1 cm loose sphere at x = 0, y = 0.25, z = 0.40 (in front of nothing, 15 cm behind the back face): a piece that sets the
    model's back bound, so the clean-up without AI keeps it (rule 19) and only a located `remove_piece` removes it,
  - a 1 cm loose sphere at x = 0.1, y = 0.1, z = 0.30 (5 cm behind the back face, inside every bound, hidden from the front):
    debris the clean-up without AI removes.
- debris_cloud: a closed 0.5 m box with 70 loose 3 mm specks inside it (more than the 64 targets the metrics list).
- box_with_plates: a closed 0.5 m box with two loose 0.2 x 0.2 m plates beside its right face (x = 0.40), one low, one high;
  each about 2.5 % of the surface, the two together over the 5 % a step may remove.
"""
import bpy, bmesh, sys, os
from mathutils import Matrix, Vector

out_dir = sys.argv[sys.argv.index('--') + 1]
os.makedirs(out_dir, exist_ok=True)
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


wood = material('wood', (0.55, 0.35, 0.2))
steel = material('steel', (0.6, 0.6, 0.62))
dust = material('dust', (0.3, 0.3, 0.3))

# The body: a subdivided cube (10 cm cells), its front centre cell removed.
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=0.5)
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=4, use_grid_fill=True)
bmesh.ops.translate(bm, verts=bm.verts[:], vec=Vector((0, 0, 0.25)))
bm.faces.ensure_lookup_table()
# glTF front (z = -0.25) is Blender y = +0.25; the cell centred at x = 0, height 0.25.
hole = [f for f in bm.faces if abs(f.calc_center_median().y - 0.25) < 1e-4 and abs(f.calc_center_median().x) < 0.05
        and abs(f.calc_center_median().z - 0.25) < 0.05]
assert len(hole) == 1, len(hole)
bmesh.ops.delete(bm, geom=hole, context='FACES_ONLY')
link('body', bm, wood)

# The tube: closed at the body, open at x = 0.45 (Blender: along +x, at height 0.25, y = 0).
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=0.02, radius2=0.02, depth=0.2,
                      matrix=Matrix.Translation((0.35, 0, 0.25)) @ Matrix.Rotation(1.5707963267948966, 4, 'Y'))
bm.faces.ensure_lookup_table()
far = [f for f in bm.faces if len(f.verts) > 4 and f.calc_center_median().x > 0.44]
assert len(far) == 1, len(far)
bmesh.ops.delete(bm, geom=far, context='FACES_ONLY')
link('tube', bm, steel)

# The loose piece that sets the back bound: glTF (0, 0.25, 0.40) is Blender (0, -0.40, 0.25).
bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.01, matrix=Matrix.Translation((0, -0.40, 0.25)))
link('debris', bm, dust)

# The debris inside every bound: glTF (0.1, 0.1, 0.30) is Blender (0.1, -0.30, 0.1).
bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.01, matrix=Matrix.Translation((0.1, -0.30, 0.1)))
link('inner_debris', bm, dust)


def export(name):
    path = os.path.join(out_dir, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True, export_yup=True)
    print('KEYIF_REFINE_FIXTURE', name, os.path.getsize(path), flush=True)


def clear():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def closed_box():
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=0.5)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=4, use_grid_fill=True)
    bmesh.ops.translate(bm, verts=bm.verts[:], vec=Vector((0, 0, 0.25)))
    link('box', bm, wood)


export('body_with_faults')

# debris_cloud: 70 specks (5 x 7 x 2) well inside the box, each at least 10 cm from its faces.
clear()
closed_box()
for i in range(5):
    for j in range(7):
        for k in range(2):
            bm = bmesh.new()
            bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.003,
                                       matrix=Matrix.Translation((-0.1 + 0.05 * i, -0.12 + 0.04 * j, 0.2 + 0.1 * k)))
            link('speck', bm, dust)
export('debris_cloud')

# box_with_plates: two one-sided 0.2 x 0.2 m plates facing +x at glTF x = 0.40, z from -0.1 to 0.1; the low one from
# y = 0.02 to 0.22, the high one from y = 0.28 to 0.48 (Blender: x, y = -z, z = y).
clear()
closed_box()
for name, low in (('plate_low', 0.02), ('plate_high', 0.28)):
    bm = bmesh.new()
    corners = [bm.verts.new((0.40, y, z)) for y, z in ((-0.1, low), (0.1, low), (0.1, low + 0.2), (-0.1, low + 0.2))]
    face = bm.faces.new(corners)
    bm.normal_update()
    if face.normal.x < 0:
        face.normal_flip()
    link(name, bm, steel)
export('box_with_plates')
