import bpy, sys, math, os
OUT = os.path.expanduser('~/work/oc-spike/out')
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.ply_import(filepath=f'{OUT}/chair_mesh.ply')
ob = bpy.context.selected_objects[0]
ob.rotation_euler = (math.radians(90), 0, 0)  # y-up -> z-up
mat = bpy.data.materials.new('m'); mat.use_nodes = True
mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.75, 0.68, 0.55, 1); ob.data.materials.append(mat)
for p in ob.data.polygons: p.use_smooth = True
scn = bpy.context.scene; scn.render.engine = 'BLENDER_EEVEE'; scn.render.resolution_x = 640; scn.render.resolution_y = 640
w = bpy.data.worlds.new('w'); w.use_nodes = True; w.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.2; scn.world = w
bpy.ops.object.light_add(type='SUN', rotation=(math.radians(50), 0, math.radians(30))); bpy.context.object.data.energy = 3
bpy.ops.object.camera_add(); cam = bpy.context.object; scn.camera = cam; cam.data.lens = 50
tgt = bpy.data.objects.new('t', None); scn.collection.objects.link(tgt); tgt.location = (0, 0, 0.5)
con = cam.constraints.new('TRACK_TO'); con.target = tgt
for k, az in enumerate((20, 110, 200, 290)):
    a = math.radians(az); cam.location = (2.6 * math.cos(a), 2.6 * math.sin(a), 1.4)
    scn.render.filepath = f'{OUT}/render_{k}.png'; bpy.ops.render.render(write_still=True)
