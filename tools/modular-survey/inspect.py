# Blender headless: per-GLB bounds + front/top workbench renders. Args after "--": glb_dir out_dir candidates.jsonl
import bpy, sys, json, os, math
from mathutils import Vector

glb_dir, out_dir, cand = sys.argv[sys.argv.index('--') + 1:]
os.makedirs(os.path.join(out_dir, 'mods'), exist_ok=True)
rows = [json.loads(l) for l in open(cand)]

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'TEXTURE'
    sc.render.resolution_x = 480
    sc.render.resolution_y = 360
    sc.render.film_transparent = False
    w = bpy.data.worlds.new('w'); sc.world = w
    return sc

def bounds(objs):
    lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
    for o in objs:
        if o.type != 'MESH':
            continue
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, p)); hi = Vector(map(max, hi, p))
    return lo, hi

def cam(sc, loc, target, ortho=None):
    c = bpy.data.cameras.new('c')
    if ortho:
        c.type = 'ORTHO'; c.ortho_scale = ortho
    o = bpy.data.objects.new('c', c); sc.collection.objects.link(o)
    d = Vector(target) - Vector(loc)
    o.location = loc
    o.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    sc.camera = o
    return o

report = []
for r in rows:
    sc = reset()
    path = os.path.join(glb_dir, r['id'] + '.glb')
    bpy.ops.import_scene.gltf(filepath=path)
    objs = list(sc.objects)
    lo, hi = bounds(objs)
    size = hi - lo
    ctr = (lo + hi) / 2
    # Blender: glTF +Y up -> Blender +Z up; glTF +Z (front) -> Blender -Y.
    rec = {'id': r['id'], 'name': r['name'], 'row': [r['width'], r['depth'], r['height']],
           'bbox_blender': [round(v, 3) for v in size], 'centre_offset': [round(v, 3) for v in ctr],
           'minZ': round(lo.z, 3)}
    report.append(rec)
    m = max(size.x, size.y, size.z)
    # view from glTF +Z (Blender -Y) = presumed front; and from top
    for tag, loc, ortho in (('front', (ctr.x, ctr.y - 4 * m, ctr.z), m * 1.3),
                            ('top', (ctr.x, ctr.y, ctr.z + 4 * m), m * 1.3)):
        for o in [o for o in sc.objects if o.type == 'CAMERA']:
            bpy.data.objects.remove(o)
        cam(sc, loc, ctr, ortho)
        sc.render.filepath = os.path.join(out_dir, 'mods', f"{r['id']}_{tag}.png")
        bpy.ops.render.render(write_still=True)
json.dump(report, open(os.path.join(out_dir, 'inspect.json'), 'w'), indent=1)
