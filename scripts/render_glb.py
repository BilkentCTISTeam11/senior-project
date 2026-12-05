"""Blender headless: render a GLB (vertex colours) from 4 sides. Usage: blender -b -P render_glb.py -- <glb> <out prefix>"""
import bpy, sys, math
glb, prefix = sys.argv[sys.argv.index('--') + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
obs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
mat = bpy.data.materials.new('vc'); mat.use_nodes = True
nt = mat.node_tree; bsdf = nt.nodes['Principled BSDF']
attr = nt.nodes.new('ShaderNodeVertexColor')
nt.links.new(attr.outputs['Color'], bsdf.inputs['Base Color']); bsdf.inputs['Roughness'].default_value = 0.8
if len(sys.argv[sys.argv.index('--') + 1:]) > 2 and sys.argv[-1] == 'unlit':
    em = nt.nodes.new('ShaderNodeEmission'); nt.links.new(attr.outputs['Color'], em.inputs['Color'])
    nt.links.new(em.outputs['Emission'], nt.nodes['Material Output'].inputs['Surface'])
KEEP = sys.argv[-1] == 'keepmat'
for o in obs:
    if KEEP: continue
    if o.data.color_attributes: attr.layer_name = o.data.color_attributes[0].name
    o.data.materials.clear(); o.data.materials.append(mat)
    for p in o.data.polygons: p.use_smooth = True
scn = bpy.context.scene; scn.render.engine = 'BLENDER_EEVEE'; scn.render.resolution_x = scn.render.resolution_y = 640; scn.view_settings.view_transform = 'Standard'
w = bpy.data.worlds.new('w'); w.use_nodes = True; w.node_tree.nodes['Background'].inputs['Color'].default_value = (0.8, 0.8, 0.8, 1); w.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0; scn.world = w
bpy.ops.object.light_add(type='SUN', rotation=(math.radians(50), 0, math.radians(30))); bpy.context.object.data.energy = 2.5
bpy.ops.object.camera_add(); cam = bpy.context.object; scn.camera = cam; cam.data.lens = 50
tgt = bpy.data.objects.new('t', None); scn.collection.objects.link(tgt); tgt.location = (0, 0, 0.5)
cam.constraints.new('TRACK_TO').target = tgt
for k, az in enumerate((20, 110, 200, 290)):
    a = math.radians(az); cam.location = (2.4 * math.cos(a), 2.4 * math.sin(a), 1.3)
    scn.render.filepath = f'{prefix}_{k}.png'; bpy.ops.render.render(write_still=True)
