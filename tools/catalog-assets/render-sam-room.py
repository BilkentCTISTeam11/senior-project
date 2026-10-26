"""Blender 4.2.3: render an unchanged final SAM GLB in a procedural Renoda room."""
import argparse
import hashlib
import importlib.util
import itertools
import json
from pathlib import Path
import sys


def main():
    import bpy
    from mathutils import Vector
    from bpy_extras.object_utils import world_to_camera_view
    p = argparse.ArgumentParser()
    p.add_argument('--row', required=True)
    p.add_argument('--output', required=True, type=Path)
    a = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
    row = json.loads(a.row)
    spec = importlib.util.spec_from_file_location('room_evidence', Path(__file__).with_name('render-evidence.py'))
    e = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(e)
    e.require(tuple(bpy.app.version) == (4, 2, 3), 'BLENDER_VERSION')
    source = Path(row['source_path'])
    raw = source.read_bytes()
    e.require(hashlib.sha256(raw).hexdigest() == row['source_sha256'], 'SOURCE_HASH')
    document, binary = e.glb(raw)
    e.require(not any(v.get('uri') for k in ('buffers', 'images') for v in document.get(k, [])), 'EXTERNAL_RESOURCE')
    e.require(a.output.is_dir() and not any(a.output.iterdir()), 'EXCLUSIVE_ITEM_OUTPUT')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.scale_length = 1
    imported = e.import_document(bpy, source, document, binary)
    originals = [(o, o.matrix_world.copy(), o.data) for o in scene.objects]
    for o, _, _ in originals:
        if o.type in ('LIGHT', 'CAMERA'):
            o.hide_render = True
    bounds, _ = e.evaluated_geometry(bpy)
    expected = row['bounds']
    e.equal_bounds(bounds, {'min': [expected['min'][0], -expected['max'][2], expected['min'][1]],
                            'max': [expected['max'][0], -expected['min'][2], expected['max'][1]]})
    lo, hi = Vector(bounds['min']), Vector(bounds['max'])
    dims = hi - lo
    size = max(dims)
    centre = (lo + hi) / 2
    room = row['scene_kind']
    counter = room == 'kitchen_counter'
    floor_z = lo.z - (0.9 if counter else (0.85 if row['anchor'] == 'WALL' else 0))
    wall_y = hi.y + .001

    def mat(name, color, rough):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes['Principled BSDF']
        bsdf.inputs['Base Color'].default_value = (*color, 1)
        bsdf.inputs['Roughness'].default_value = rough
        return m

    def box(name, dimensions, location, material):
        # Scene boxes only. Never apply transforms to any imported object or mesh.
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        o = bpy.context.object
        o.name = name
        o.scale = dimensions
        o.data.materials.append(material)

    # Same procedural room palette and roughness as seed-fixtures/gen_fixture.py.
    paint = mat('WallPaint', (.86, .83, .78), .85)
    tile = mat('Tile', (.88, .89, .9), .15)
    oak = mat('OakFloor', (.45, .30, .18), .55)
    stone = mat('StoneFloor', (.42, .41, .39), .4)
    white = mat('MatteWhite', (.9, .9, .88), .6)
    bath = room.startswith('bath')
    span = max(8, size * 4)
    wall_h = max(3, hi.z - floor_z + 1)
    box('room_wall', (span, .02, wall_h), (centre.x, wall_y + .01, floor_z + wall_h / 2), tile if bath else paint)
    box('room_floor', (span, span, .02), (centre.x, wall_y - span / 2, floor_z - .011), stone if bath or room.startswith('kitchen') else oak)
    if room == 'bath_corner':
        box('side_wall', (.02, span, wall_h), (lo.x - .011, wall_y - span / 2, floor_z + wall_h / 2), tile)
    fit_lo, fit_hi = lo.copy(), hi.copy()
    if counter:
        width, depth = max(1.2, dims.x + .3), max(.62, dims.y + .12)
        box('counter', (width, depth, .04), (centre.x, centre.y, lo.z - .02), mat('Worktop', (.82, .8, .76), .25))
        box('cabinets', (width, depth - .04, .86), (centre.x, centre.y, floor_z + .43), white)
        box('backsplash', (width, .01, .6), (centre.x, wall_y - .005, lo.z + .3), tile)
        fit_lo = Vector((centre.x - width / 2, centre.y - depth / 2, floor_z))
        fit_hi = Vector((centre.x + width / 2, max(hi.y, centre.y + depth / 2), hi.z))
    world = bpy.data.worlds.new('room-world')
    world.use_nodes = True
    scene.world = world
    world.node_tree.nodes['Background'].inputs[0].default_value = (.95, .97, 1, 1)
    world.node_tree.nodes['Background'].inputs[1].default_value = .2
    target = (fit_lo + fit_hi) / 2
    for loc, energy in (((size * 1.6, -size * 2.2, size * 1.8), 120 * size * size),
                        ((-size * 2, -size * 1.5, size), 40 * size * size)):
        bpy.ops.object.light_add(type='AREA', location=centre + Vector(loc))
        light = bpy.context.object
        light.data.energy, light.data.size = energy, 3
        light.rotation_euler = (target - light.location).to_track_quat('-Z', 'Y').to_euler()
    cam = bpy.data.objects.new('room-camera', bpy.data.cameras.new('room-camera'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.lens = 35
    cam.data.clip_start, cam.data.clip_end = .01, span * 10
    view = max(size, 1.2)
    offset = Vector((view if room == 'bath_corner' else -view, -view * 2.2, view * .15))
    if counter:
        offset = Vector((-.9, -1.8, 1.1))
    scene.render.resolution_x, scene.render.resolution_y = 1600, 1200
    scene.render.resolution_percentage = 100
    corners = [Vector(v) for v in itertools.product(*zip(fit_lo, fit_hi))]
    for _ in range(60):
        cam.location = target + offset
        cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
        bpy.context.view_layer.update()
        projected = [world_to_camera_view(scene, cam, v) for v in corners]
        if all(.08 < v.x < .92 and .08 < v.y < .92 and cam.data.clip_start < v.z < cam.data.clip_end for v in projected):
            break
        offset *= 1.08
    else:
        raise ValueError('CAMERA_FIT')
    scene.render.engine = 'CYCLES'
    scene.cycles.device, scene.cycles.samples = 'CPU', 96
    scene.render.threads_mode, scene.render.threads = 'FIXED', 2
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.view_settings.exposure = -.3
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.filepath = str(a.output / 'room.png')
    bpy.ops.render.render(write_still=True)
    e.require(all(o.matrix_world == matrix and o.data == data for o, matrix, data in originals), 'MODEL_CHANGED')
    for material in imported['materials']:
        for variant in material['shader_evidence']:
            e.require(e.shader_snapshot(bpy.data.materials[variant['name']]) == variant['shader_snapshot'], 'MATERIAL_CHANGED')
    e.require(hashlib.sha256(source.read_bytes()).hexdigest() == row['source_sha256'], 'SOURCE_CHANGED')
    image = bpy.data.images.load(str(a.output / 'room.png'), check_existing=False)
    decoded = e.decoded_image(bpy, image)
    e.require(decoded['width'] == 1600 and decoded['height'] == 1200, 'PNG_SIZE')
    with (a.output / 'scene.json').open('x') as f:
        json.dump(dict(source_sha256=row['source_sha256'], scene_kind=room, anchor=row['anchor'],
                       surface_hint=row['surface_hint'], model_unchanged=True, floor_z=floor_z,
                       world_bounds=bounds, projected_corners=[list(v) for v in projected], **decoded), f)


if __name__ == '__main__':
    main()
