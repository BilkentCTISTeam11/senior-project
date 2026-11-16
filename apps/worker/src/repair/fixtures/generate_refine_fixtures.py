"""Generates the synthetic GLB of the OC-11 slice 2a refinement Blender test (refine.integration.test.ts).

Run with Blender, never imported by the worker:
    blender --background --python generate_refine_fixtures.py -- <output-directory>

Sizes in metres; comments give glTF coordinates (Y up), the code builds Blender ones (x, -z, y).

- body_with_faults: a 0.5 m box standing on y = 0 (x and z from -0.25 to 0.25) with
  - a 10 x 10 cm hole in its front face (glTF z = -0.25, centred at x = 0, y = 0.25),
  - a closed horizontal tube (radius 2 cm) from its right face (x = 0.25) to x = 0.45 at y = 0.25, z = 0, whose far end is
    open (a tube cut end),
  - a 1 cm loose sphere at x = 0, y = 0.25, z = 0.40 (in front of nothing, 15 cm behind the back face: debris).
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

# The debris: glTF (0, 0.25, 0.40) is Blender (0, -0.40, 0.25).
bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=0.01, matrix=Matrix.Translation((0, -0.40, 0.25)))
link('debris', bm, dust)

path = os.path.join(out_dir, 'body_with_faults.glb')
bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True, export_yup=True)
print('KEYIF_REFINE_FIXTURE', 'body_with_faults', os.path.getsize(path), flush=True)
