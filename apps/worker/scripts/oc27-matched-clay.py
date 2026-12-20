"""OC-27 §5.0c, architect review of 5.0b/5.0c item 9: a DEV HARNESS for the owner's review, not production code.

Renders a build's GLB in clay from a camera fitted to one product photo and writes one sheet beside that photo:

    [ the photo | the clay render from the photo's camera | the photo with the render's silhouette outlined ]

C (the per-part form lines) checks a build only against the agent's own reading; this view puts the build next to what the
camera saw. The default camera is photo 00 of the armchair pack (run 4a58fb15, research3: azimuth 0, pitch 36 degrees, camera
1.725 m above the floor and 2.0 m in front of the product's centre, focal 1200 px on a 1024 px high image), as research3's
rv.py renders it (this script frames research3's b5 render the same way). It is a hand fit, not a calibration: on b5 the
outline's legs end about 10 px (of 1024) above the photo's feet, so judge shapes and proportions, not a few pixels.

    blender -b --python apps/worker/scripts/oc27-matched-clay.py -- <out.glb> <photo.jpg> <sheet.png>
        [--cam az:pitch:height_m:distance_m:focal_px_at_1024] [--samples 24]

The GLB is read as forma writes it (millimetres in, metres out, the floor centre at the origin, the front towards -Y in
Blender). Every material becomes the clay tone the worker's plan-mode previews use for it (`CLAY_TONES`, in the order of the
materials' names). The render is 768 x 1024 (the photo's half size, portrait); the photo is scaled to it. Keep the sheet
outside git: it holds the vendor's photo. The clay render alone (RGBA) is written beside it as <sheet>-clay.png.
"""
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

# sculpt-report.ts CLAY_TONES (the plan-mode previews' tones, one per material in the order of their names).
CLAY_TONES = [(0.8, 0.77, 0.72), (0.62, 0.7, 0.78), (0.78, 0.66, 0.56), (0.66, 0.75, 0.62), (0.8, 0.72, 0.78), (0.7, 0.7, 0.7),
              (0.84, 0.8, 0.58), (0.58, 0.74, 0.72)]
PHOTO00 = '0:36:1.725:2.0:1200'
W, H = 768, 1024
OUTLINE = (1.0, 0.1, 0.8)


def args():
    argv = sys.argv[sys.argv.index('--') + 1:]
    opts = {'cam': PHOTO00, 'samples': '24'}
    rest = []
    i = 0
    while i < len(argv):
        if argv[i] in ('--cam', '--samples'):
            opts[argv[i][2:]] = argv[i + 1]
            i += 2
        else:
            rest.append(argv[i])
            i += 1
    if len(rest) != 3:
        raise SystemExit(__doc__)
    return rest[0], rest[1], rest[2], opts['cam'], int(opts['samples'])


def to_srgb(c):
    """The tone as forma writes it (sRGB 0..1) in Blender's linear base colour."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def clay_scene(glb, samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    scene = bpy.context.scene
    names = sorted({slot.material.name for obj in scene.objects if obj.type == 'MESH' for slot in obj.material_slots if slot.material})
    clay = {}
    for k, name in enumerate(names):
        mat = bpy.data.materials.new('clay_%d' % k)
        tree = mat.node_tree if mat.node_tree else None
        if tree is None:
            mat.use_nodes = True
            tree = mat.node_tree
        bsdf = next(node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED')
        r, g, b = CLAY_TONES[k % len(CLAY_TONES)]
        bsdf.inputs['Base Color'].default_value = (to_srgb(r), to_srgb(g), to_srgb(b), 1)
        bsdf.inputs['Roughness'].default_value = 0.9
        if 'Specular IOR Level' in bsdf.inputs:
            bsdf.inputs['Specular IOR Level'].default_value = 0.2
        clay[name] = mat
    for obj in scene.objects:
        if obj.type != 'MESH':
            continue
        for slot in obj.material_slots:
            slot.material = clay.get(slot.material.name if slot.material else None, clay[names[0]] if names else None)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = W, H, 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    world = bpy.data.worlds.new('w')
    world.color = (0.25, 0.25, 0.25)
    scene.world = world
    # A key light over the camera's shoulder and a soft fill, so faces and rounded edges read as they do in clay.
    for name, loc, energy, size in (('key', (-1.5, -2.5, 3.0), 150.0, 1.5), ('fill', (2.5, -1.5, 1.5), 40.0, 2.5), ('top', (0, 0.5, 3.5), 60.0, 2.0)):
        light = bpy.data.lights.new(name, 'AREA')
        light.energy, light.size = energy, size
        obj = bpy.data.objects.new(name, light)
        obj.location = Vector(loc)
        obj.rotation_euler = (Vector((0, 0, 0.4)) - obj.location).to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(obj)
    return scene


def camera(scene, spec):
    """research3 rv.py's matched camera: az:pitch:H:D:fpx (D the horizontal distance from the origin, fpx at 1024 px high)."""
    az, pitch, hc, dc, fpx = (float(v) for v in spec.split(':'))
    data = bpy.data.cameras.new('photo')
    data.sensor_fit = 'VERTICAL'
    data.sensor_height = 24
    data.lens = 24 * fpx / 1024
    data.clip_start, data.clip_end = 0.01, 100
    cam = bpy.data.objects.new('photo', data)
    scene.collection.objects.link(cam)
    a, p = math.radians(az), math.radians(pitch)
    cam.location = Vector((math.sin(a) * dc, -math.cos(a) * dc, hc))
    look = Vector((-math.sin(a) * math.cos(p), math.cos(a) * math.cos(p), -math.sin(p)))
    cam.rotation_euler = look.to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam


def pixels(image):
    out = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32)
    image.pixels.foreach_get(out)
    return out.reshape(image.size[1], image.size[0], 4)


def main():
    glb, photo_path, sheet_path, spec, samples = args()
    scene = clay_scene(glb, samples)
    camera(scene, spec)
    render_path = os.path.splitext(sheet_path)[0] + '-clay.png'
    scene.render.filepath = render_path
    bpy.ops.render.render(write_still=True)
    clay = pixels(bpy.data.images.load(render_path))
    photo = pixels(bpy.data.images.load(photo_path))
    ph, pw = photo.shape[:2]
    if (pw, ph) != (2 * W, 2 * H):
        raise SystemExit('the photo must be %d x %d (portrait); it is %d x %d' % (2 * W, 2 * H, pw, ph))
    small = photo.reshape(H, 2, W, 2, 4).mean(axis=(1, 3))
    alpha = clay[..., 3:4]
    on_grey = clay[..., :3] * alpha + 0.93 * (1 - alpha)
    mask = clay[..., 3] > 0.5
    inner = mask.copy()
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
        inner &= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    edge = mask & ~inner
    edge |= np.roll(edge, 1, axis=0) | np.roll(edge, 1, axis=1)
    outlined = small[..., :3].copy()
    outlined[edge] = OUTLINE
    sheet = np.ones((H, 3 * W, 4), dtype=np.float32)
    sheet[:, :W, :3] = small[..., :3]
    sheet[:, W:2 * W, :3] = on_grey
    sheet[:, 2 * W:, :3] = outlined
    out = bpy.data.images.new('sheet', 3 * W, H, alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = sheet_path
    out.file_format = 'PNG'
    out.save()
    print('oc27-matched-clay: wrote %s (camera %s, %d materials)' % (sheet_path, spec, len({s.material.name for o in scene.objects if o.type == 'MESH' for s in o.material_slots if s.material})))


main()
