"""Final presentation render: forma GLB + photo swatches (by material name) + clearcoat on glossy materials, 6 Cycles views,
textured GLB out.  blender -b -P final_render.py -- <in.glb> <swatches.json> <outdir>"""
import bpy, sys, json
from mathutils import Vector

GLB, SW, OUT = sys.argv[sys.argv.index('--') + 1:][:3]
jobs = {j['material']: j for j in json.load(open(SW))}
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)

def base_name(n):
    return n.split('.')[0]

for mat in list(bpy.data.materials):
    if not mat.use_nodes: continue
    p = mat.node_tree.nodes.get('Principled BSDF')
    if not p: continue
    rough = p.inputs['Roughness'].default_value
    if rough <= 0.12:
        p.inputs['Coat Weight'].default_value = 1.0; p.inputs['Coat Roughness'].default_value = 0.03
        p.inputs['Roughness'].default_value = max(rough, 0.15)
    j = jobs.get(base_name(mat.name))
    if j:
        tex = mat.node_tree.nodes.new('ShaderNodeTexImage'); tex.image = bpy.data.images.load(j['png'].replace('/w/', '/w/'))
        mat.node_tree.links.new(tex.outputs['Color'], p.inputs['Base Color'])

for o in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
    names = {base_name(m.name) for m in o.data.materials if m}
    tile = next((jobs[n]['tile_m'] for n in names if n in jobs), None)
    if tile:
        bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.cube_project(cube_size=tile, scale_to_bounds=False); bpy.ops.object.mode_set(mode='OBJECT')

bpy.ops.export_scene.gltf(filepath=f'{OUT}/model_textured.glb', export_apply=True)

sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = 96; sc.cycles.use_denoising = True
sc.render.resolution_x = sc.render.resolution_y = 768; sc.view_settings.view_transform = 'Standard'
world = bpy.data.worlds.new('w'); sc.world = world; world.use_nodes = True
bg = world.node_tree.nodes['Background']; bg.inputs['Color'].default_value = (0.8, 0.8, 0.82, 1); bg.inputs['Strength'].default_value = 0.25
bpy.ops.mesh.primitive_plane_add(size=8); fl = bpy.context.active_object
fm = bpy.data.materials.new('floor'); fm.use_nodes = True
fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.5, 0.5, 0.5, 1); fl.data.materials.append(fm)
def area(loc, size, power):
    bpy.ops.object.light_add(type='AREA', location=loc); l = bpy.context.active_object
    l.data.size = size; l.data.energy = power
    l.rotation_euler = (Vector((0, 0, 0.3)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
area((1.6, -1.8, 2.4), 1.8, 140); area((-2.0, -0.8, 1.4), 2.5, 45); area((0, 2.2, 2.0), 3.0, 60)
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.lens = 50
sc.collection.objects.link(cam); sc.camera = cam
pts = [o.matrix_world @ Vector(c) for o in sc.objects if o.type == 'MESH' and o != fl for c in o.bound_box]
hi = max(p.z for p in pts); target = Vector((0, 0, hi / 2)); dist = max(1.6, hi * 3.6)
views = {'front': (0, -1, 0.25), 'front_left': (-0.75, -0.75, 0.35), 'front_right': (0.75, -0.75, 0.35),
         'left': (-1, 0, 0.25), 'top_front': (0, -0.55, 1.0), 'low_front': (0.35, -1, 0.02)}
for name, d in views.items():
    cam.location = target + Vector(d).normalized() * dist
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.render.filepath = f'{OUT}/{name}.png'; bpy.ops.render.render(write_still=True)
