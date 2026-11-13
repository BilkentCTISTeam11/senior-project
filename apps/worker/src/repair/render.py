"""Six fixed orthographic cameras. glTF (x,y,z) -> Blender (x,-z,y)."""
import bpy, sys, json, os, math
from mathutils import Vector, Matrix
args = sys.argv[sys.argv.index('--')+1:]
if len(args) not in (3, 4): raise SystemExit('render.py: src destination bounds [size]')
src, destination, encoded_bounds = args[:3]
# OC-08 08b-0: an optional fourth argument sets the image size for the judge's evaluation; production passes three.
size = int(args[3]) if len(args) > 3 else 256
bounds = json.loads(encoded_bounds)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 16
scene.cycles.use_denoising = True
scene.render.resolution_x = scene.render.resolution_y = size
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.render.film_transparent = False
scene.view_settings.view_transform = 'Standard'
scene.view_settings.exposure = 0
scene.world = bpy.data.worlds.new('Neutral review world')
scene.world.use_nodes = True
scene.world.node_tree.nodes['Background'].inputs[0].default_value = (0.18,0.18,0.18,1)
scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.8
center_gltf = [(bounds['min'][i]+bounds['max'][i])/2 for i in range(3)]
center = Vector((center_gltf[0],-center_gltf[2],center_gltf[1]))
span = max(bounds['width'],bounds['height'],bounds['depth'],0.01)
directions = [('front',(0,1,0)),('back',(0,-1,0)),('left',(-1,0,0)),('right',(1,0,0)),('top',(0,0,1)),('bottom',(0,0,-1))]
for i,position in enumerate([(1,1,2),(-1,-1,2),(0,0,-2)]):
    data=bpy.data.lights.new('Review light '+str(i),'AREA')
    data.energy=150*span*span; data.shape='DISK'; data.size=2*span
    light=bpy.data.objects.new(data.name,data); scene.collection.objects.link(light)
    light.location=center+Vector(position)*span
    light.rotation_euler=(center-light.location).to_track_quat('-Z','Y').to_euler()
for view,direction in directions:
    data=bpy.data.cameras.new(view); data.type='ORTHO'; data.ortho_scale=span*1.15
    data.clip_start=0.001; data.clip_end=max(100,span*20)
    camera=bpy.data.objects.new(view,data); scene.collection.objects.link(camera)
    camera.location=center+Vector(direction)*span*3
    # Top/bottom consistently use glTF -Z as image-up (Blender +Y).
    desired_up=Vector((0,1,0)) if view in ('top','bottom') else Vector((0,0,1))
    backward=(camera.location-center).normalized()
    right=desired_up.cross(backward).normalized()
    image_up=backward.cross(right).normalized()
    camera.rotation_euler=Matrix((right,image_up,backward)).transposed().to_euler()
    scene.camera=camera
    scene.render.filepath=os.path.join(os.path.dirname(destination),view+'.png')
    bpy.ops.render.render(write_still=True)
