# Blender headless: lay out GLBs in a labelled grid and render top + 3/4 views.
# Args after "--": glb_dir out_png_prefix spec.json   spec = {"cols": n, "items": [{"id":..., "label":...}]}
# Also used for join tests: items may carry "x","y","rot" (Blender metres / degrees, glTF front = Blender -Y).
import bpy, sys, json, os, math
from mathutils import Vector

glb_dir, out_prefix, spec_path = sys.argv[sys.argv.index('--') + 1:]
spec = json.load(open(spec_path))
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'BLENDER_WORKBENCH'
sc.display.shading.light = 'STUDIO'
sc.display.shading.color_type = 'TEXTURE'
sc.display.shading.show_object_outline = True
sc.render.resolution_x = spec.get('w', 1600)
sc.render.resolution_y = spec.get('h', 1000)
sc.world = bpy.data.worlds.new('w')

cols = spec.get('cols', 4)
pitch = spec.get('pitch', 2.8)
lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
for i, it in enumerate(spec['items']):
    before = set(sc.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(glb_dir, it['id'] + '.glb'))
    new = [o for o in sc.objects if o not in before]
    roots = [o for o in new if o.parent is None]
    piv = bpy.data.objects.new('piv%d' % i, None); sc.collection.objects.link(piv)
    for o in roots:
        o.parent = piv
    if 'x' in it:
        piv.location = (it['x'], it['y'], 0)
    else:
        piv.location = ((i % cols) * pitch, -(i // cols) * pitch, 0)
    piv.rotation_euler = (0, 0, math.radians(it.get('rot', 0)))
    bpy.context.view_layer.update()
    if it.get('label'):
        cu = bpy.data.curves.new('t%d' % i, 'FONT'); cu.body = it['label']; cu.size = spec.get('font', 0.22)
        t = bpy.data.objects.new('t%d' % i, cu); sc.collection.objects.link(t)
        t.location = (piv.location.x - 0.9, piv.location.y + 1.0, 1.3)
    for o in new:
        if o.type == 'MESH':
            for c in o.bound_box:
                p = o.matrix_world @ Vector(c)
                lo = Vector(map(min, lo, p)); hi = Vector(map(max, hi, p))
ctr = (lo + hi) / 2
span = max(hi.x - lo.x, hi.y - lo.y) + 2.0

def shoot(tag, loc, ortho):
    for o in [o for o in sc.objects if o.type == 'CAMERA']:
        bpy.data.objects.remove(o)
    c = bpy.data.cameras.new('c')
    if ortho:
        c.type = 'ORTHO'; c.ortho_scale = span
    o = bpy.data.objects.new('c', c); sc.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (ctr - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = o
    sc.render.filepath = out_prefix + '_' + tag + '.png'
    bpy.ops.render.render(write_still=True)

shoot('top', (ctr.x, ctr.y, ctr.z + 30), True)
shoot('persp', (ctr.x - span * 0.25, ctr.y - span * 1.0, span * 0.7), False)
