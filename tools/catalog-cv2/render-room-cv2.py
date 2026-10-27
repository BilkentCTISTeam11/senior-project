"""Blender 4.2.3: B-side CV2 room evidence; derived from A render-sam-room.py (read-only)."""
import argparse
import hashlib
import itertools
import json
from pathlib import Path
import sys
import math
import struct
import types


EVIDENCE_SHA256 = '2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632'
DECODER_TOOL_SHA256 = 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0'
BLENDER_IMAGE = 'renoda/blender:4.2.3@sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
# Category/mount contract from CV2-05a7 §1. Fixture rows are opt-in G2 rerenders.
ITEMS = {
    'basin-countertop-rect': ('lavabo', 'surface'),
    'basin-pedestal': ('lavabo-dolabi', 'floor'),
    'bin-steel-50l': ('kutu-sepet', 'floor'),
    'coffee-machine-espresso': ('kucuk-ev-aleti', 'surface'),
    'coffee-maker-drip': ('kucuk-ev-aleti', 'surface'),
    'fan-tower': ('vantilator', 'floor'),
    'faucet-basin': ('batarya', 'surface'),
    'hob-ceramic-77': ('ocak', 'surface'),
    'hob-induction-portable': ('ocak', 'surface'),
    'split-ac-indoor': ('klima', 'wall'),
    'toaster-oven': ('kucuk-ev-aleti', 'surface'),
    'tv-40-stand': ('televizyon', 'surface'),
    'water-heater-instant-3l': ('termosifon', 'wall'),
    'fixture-hob-ceramic-60': ('ocak', 'surface'),
    'fixture-hob-gas-60': ('ocak', 'surface'),
}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def safe(path):
    path = Path(path).absolute()
    need('renoda-veri' not in path.parts, 'FORBIDDEN_PATH')
    need(not any(p.is_symlink() for p in (path, *path.parents)), 'SYMLINK_PATH')
    resolved = path.resolve(strict=True)
    need('renoda-veri' not in resolved.parts, 'FORBIDDEN_PATH')
    return resolved


def sha(path):
    return hashlib.sha256(safe(path).read_bytes()).hexdigest()


def load_evidence():
    # Execute the exact bytes checked, never a second import read or a sys.path lookup.
    path = safe(Path(__file__).with_name('render-evidence.py'))
    raw = path.read_bytes()
    need(hashlib.sha256(raw).hexdigest() == EVIDENCE_SHA256, 'RENDER_EVIDENCE_HASH')
    module = types.ModuleType('room_evidence')
    module.__file__ = str(path)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def scene_kind(category, mount):
    scenes = {
        ('lavabo', 'surface'): 'bath_counter', ('batarya', 'surface'): 'bath_counter',
        ('kucuk-ev-aleti', 'surface'): 'kitchen_counter', ('ocak', 'surface'): 'kitchen_counter',
        ('televizyon', 'surface'): 'tv_unit', ('lavabo-dolabi', 'floor'): 'bath_floor',
        ('kutu-sepet', 'floor'): 'kitchen_floor', ('vantilator', 'floor'): 'living_floor',
        ('klima', 'wall'): 'living_wall', ('termosifon', 'wall'): 'bath_wall',
    }
    need((category, mount) in scenes, 'CATEGORY_MOUNT')
    return scenes[category, mount]


def normalize_row(value):
    row = dict(value)
    sid = row.get('source_id')
    need(sid in ITEMS, 'UNKNOWN_ITEM')
    category, mount = ITEMS[sid]
    for key in ('category', 'category_slug'):
        need(key not in row or row[key] == category, 'CATEGORY_MOUNT')
    need('mount' not in row or row['mount'] == mount, 'CATEGORY_MOUNT')
    room = scene_kind(category, mount)
    anchor, surface = ('WALL' if mount == 'wall' else 'FLOOR'), mount == 'surface'
    need(row.get('scene_kind', room) == room, 'SCENE_KIND')
    need(row.get('anchor', anchor) == anchor and row.get('surface_hint', surface) is surface, 'ANCHOR')
    source_hash = row.get('source_sha256', row.get('input_sha256'))
    need(isinstance(source_hash, str) and len(source_hash) == 64
         and all(c in '0123456789abcdef' for c in source_hash), 'SOURCE_HASH')
    need('input_sha256' not in row or row['input_sha256'] == source_hash, 'SOURCE_HASH')
    bounds = row.get('bounds', row.get('expected_bounds'))
    need(isinstance(bounds, dict) and set(bounds) == {'min', 'max'}, 'BOUNDS')
    need(all(isinstance(bounds[k], list) and len(bounds[k]) == 3 for k in bounds), 'BOUNDS')
    need(all(type(v) in (int, float) and math.isfinite(v) for k in bounds for v in bounds[k])
         and all(bounds['max'][i] > bounds['min'][i] for i in range(3)), 'BOUNDS')
    need('expected_bounds' not in row or row['expected_bounds'] == bounds, 'BOUNDS')
    need(row.get('blender_image_digest', BLENDER_IMAGE.split('@')[1]) == BLENDER_IMAGE.split('@')[1], 'BLENDER_IMAGE')
    row.update(category=category, mount=mount, scene_kind=room, anchor=anchor,
               surface_hint=surface, source_sha256=source_hash, bounds=bounds)
    return row


def placement(category, mount, lo, hi):
    room = scene_kind(category, mount)
    if mount == 'wall':
        # Move the procedural room only, never the imported model.
        floor = hi[2] - 2.1 if category == 'klima' else (lo[2] + hi[2]) / 2 - 1.5
    else:
        height = {'bath_counter': .85, 'tv_unit': .5, 'kitchen_counter': .9}.get(room, 0)
        floor = lo[2] - height
    result = dict(scene_kind=room, floor_z=floor, host=room if mount == 'surface' else None,
                  wall_y=hi[1] + .001)
    if mount == 'surface':
        width = max(1.2, hi[0] - lo[0] + .3)
        depth = max(.4 if room == 'tv_unit' else .62, hi[1] - lo[1] + .12)
        result.update(host_width=width, host_depth=depth, host_height=lo[2] - floor,
                      wall_y=max(hi[1], (lo[1] + hi[1]) / 2 + depth / 2) + .001)
    return result


def receipt(row, image, renderer_sha):
    image = safe(image)
    data = image.read_bytes()
    need(len(data) >= 24 and data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR', 'PNG_HEADER')
    w, h = struct.unpack('>II', data[16:24])
    need((w, h) == (1600, 1200), 'PNG_SIZE')
    return dict(schema_version=1, source_id=row['source_id'], source_path=row['source_path'],
                source_sha256=row['source_sha256'], image_path=str(image), image_sha256=hashlib.sha256(data).hexdigest(),
                width=w, height=h, scene_kind=row['scene_kind'], anchor=row['anchor'],
                surface_hint=row['surface_hint'], renderer_sha256=renderer_sha,
                blender_image=BLENDER_IMAGE, licence='CC0-1.0', author='Renoda',
                source_hash_unchanged=True, model_unchanged=True, status='rendered_pending_review',
                visual_pass=False, import_ready=False)


def verify_integrity(e, bpy, originals, imported, source, row):
    e.require(all(o.matrix_world == matrix and o.data == data for o, matrix, data in originals), 'MODEL_CHANGED')
    for material in imported['materials']:
        for variant in material['shader_evidence']:
            e.require(e.shader_snapshot(bpy.data.materials[variant['name']]) == variant['shader_snapshot'], 'MATERIAL_CHANGED')
    e.require(hashlib.sha256(source.read_bytes()).hexdigest() == row['source_sha256'], 'SOURCE_CHANGED')


def verify_bridge(chain, raw, render_bytes):
    """Post-render: the whole bridge chain still verifies and both the source and decoded bytes are unchanged."""
    checked = chain()
    need(checked[1] == raw and checked[3] == render_bytes, 'DECODED_CHANGED')


def decoder_fields(row, bridge, render_file, render_bytes):
    return dict(decoder_receipt=row['decoder_receipt'], decoder_comparison_sha256=bridge['comparison']['canonical_sha256'],
                render_input=dict(path=str(render_file), sha256=hashlib.sha256(render_bytes).hexdigest()))


def main():
    from mathutils import Vector
    from bpy_extras.object_utils import world_to_camera_view
    p = argparse.ArgumentParser()
    inputs = p.add_mutually_exclusive_group(required=True)
    inputs.add_argument('--row')
    inputs.add_argument('--input', type=Path)
    p.add_argument('--output', required=True, type=Path)
    a = p.parse_args(sys.argv[sys.argv.index('--') + 1:])
    row = normalize_row(json.loads(safe(a.input).read_bytes() if a.input else a.row))
    renderer_sha = sha(__file__)
    e = load_evidence()
    import bpy
    e.require(tuple(bpy.app.version) == (4, 2, 3), 'BLENDER_VERSION')
    source = safe(row['source_path'])
    raw = source.read_bytes()
    e.require(hashlib.sha256(raw).hexdigest() == row['source_sha256'], 'SOURCE_HASH')
    document, binary = e.glb(raw)
    # Canonical output path before any overlap check or mkdir (no '..' hops into the input or tools trees).
    e.require(a.output.name not in ('', '.', '..'), 'OUTPUT_PATH')
    a.output = safe(a.output.parent) / a.output.name
    render_file, render_bytes, bridge, chain = source, raw, None, None
    if row.get('decoder_receipt'):
        # Same verified A bridge as render-evidence.py: import the decoded GLB, stay bound to the source sha256.
        e.require(a.input is not None, 'DECODER_REQUIRES_INPUT_FILE')
        def chain():
            checked = e.verify_inputs(dict(row, expected_bounds=row['bounds']), a.input, a.output)
            e.require(checked[6]['tool_sha256'] == DECODER_TOOL_SHA256, 'DECODER_TOOL_PIN')
            return checked
        _, _, render_file, render_bytes, document, binary, bridge = chain()
    else:
        e.require(e.TRANSPORT not in e.extension_inventory(document), 'MESHOPT_REQUIRES_VERIFIED_BRIDGE')
    e.require(not any(v.get('uri') for k in ('buffers', 'images') for v in document.get(k, [])), 'EXTERNAL_RESOURCE')
    a.output.mkdir()
    a.output = safe(a.output)
    e.require(a.output.is_dir() and not any(a.output.iterdir()), 'EXCLUSIVE_ITEM_OUTPUT')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.scale_length = 1
    imported = e.import_document(bpy, render_file, document, binary)
    originals = [(o, o.matrix_world.copy(), o.data) for o in scene.objects]
    for o, _, _ in originals:
        if o.type in ('LIGHT', 'CAMERA'):
            o.hide_render = True
    bounds, triangles = e.evaluated_geometry(bpy)
    expected = row['bounds']
    e.equal_bounds(bounds, {'min': [expected['min'][0], -expected['max'][2], expected['min'][1]],
                            'max': [expected['max'][0], -expected['min'][2], expected['max'][1]]})
    e.triangle_count_evidence(document, binary, row.get('expected_triangle_count'), triangles,
                              lambda: e.evaluated_triangle_topology(bpy))
    lo, hi = Vector(bounds['min']), Vector(bounds['max'])
    dims = hi - lo
    size = max(dims)
    centre = (lo + hi) / 2
    room = row['scene_kind']
    counter = row['mount'] == 'surface'
    layout = placement(row['category'], row['mount'], lo, hi)
    floor_z, wall_y = layout['floor_z'], layout['wall_y']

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
        width, depth, height = layout['host_width'], layout['host_depth'], layout['host_height']
        box('tv_unit_top' if room == 'tv_unit' else 'bath_counter_top' if bath else 'counter', (width, depth, .04), (centre.x, centre.y, lo.z - .02), mat('Worktop', (.82, .8, .76), .25))
        box('cabinets', (width, depth - .04, height - .04), (centre.x, centre.y, floor_z + (height - .04) / 2), white)
        if room != 'tv_unit':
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
    verify_integrity(e, bpy, originals, imported, source, row)
    if bridge:
        verify_bridge(chain, raw, render_bytes)
    image = bpy.data.images.load(str(a.output / 'room.png'), check_existing=False)
    decoded = e.decoded_image(bpy, image)
    e.require(decoded['width'] == 1600 and decoded['height'] == 1200, 'PNG_SIZE')
    with (a.output / 'scene.json').open('x') as f:
        json.dump(dict(source_sha256=row['source_sha256'], scene_kind=room, anchor=row['anchor'],
                       surface_hint=row['surface_hint'], model_unchanged=True, floor_z=floor_z,
                       world_bounds=bounds, projected_corners=[list(v) for v in projected], **decoded), f)

    e.require(sha(__file__) == renderer_sha, 'RENDERER_CHANGED')
    e.require(sha(Path(__file__).with_name('render-evidence.py')) == EVIDENCE_SHA256, 'RENDER_EVIDENCE_HASH')
    r = receipt(row, a.output / 'room.png', renderer_sha)
    r['scene_sha256'] = sha(a.output / 'scene.json')
    if bridge:
        r.update(decoder_fields(row, bridge, render_file, render_bytes))
    with (a.output / 'receipt.json').open('x') as f:
        json.dump(r, f, sort_keys=True, indent=2, allow_nan=False)
        f.write('\n')


if __name__ == '__main__':
    main()
