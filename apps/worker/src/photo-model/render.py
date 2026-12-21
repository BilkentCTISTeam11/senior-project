"""OC-01 photo-model renders.

Arguments after `--`, in one of two forms (OC-10a part 3b):
 - the worker's Blender path (`convert.ts` `blenderWorkspace`, every mode of it: runner, docker, local): the model's
   path, the path of the first output, then the arguments below. Outputs are written beside the first output, under
   the names the job asked for (`front.png`, `front_left.png`, ...);
 - the CLI's local runner (`blender/runner.ts`): the work directory, which holds `model.glb` and takes the outputs,
   then the arguments below.
The first argument tells which: a directory is the second form.

The arguments: mode (views | masks), size in px, samples, declared width, depth, height in metres, then for masks a
comma-separated list of yaw angles in degrees, and for views optionally a list of close-ups:
`x,y,scale,width,height[,left|back]` each, separated by `;` (see `closeups.ts`, which works them out). The
production render job asks for the six overall views only: no close-ups, no masks.

glTF (x, y, z) is Blender (x, -z, y): the product's front (+Z in glTF) faces Blender -Y. The six views and the masks
frame a box of the declared size whose floor centre is the origin, so a built model and a reference model are framed
alike. The model itself was normalised on its own bounds, which include handles that stand proud of the declared box:
the declared box may lie a little off that origin. The overall views do not mind; a close-up is given its centre in
this scene by the caller, who knows the offset.
"""
import bpy, sys, os, math
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
if os.path.isdir(argv[0]):
    work, model = argv[0], os.path.join(argv[0], 'model.glb')
    argv = argv[1:]
else:
    model, work = argv[0], os.path.dirname(argv[1])
    argv = argv[2:]
# From here on `argv` starts at the mode, whichever form was used: the indices below are one less than they were.
mode = argv[0]
# OC-22: `look=detailed` (the DETAILED engine's versions only, after the declared size; the close-up list, when there is
# one, stays the seventh argument) lights the studio as the owner's reference render did, so a photo swatch's grain stays
# visible under a gloss coat. Without it every line below runs exactly as before (FAST renders are unchanged).
DETAILED_LOOK = 'look=detailed'
detailed = mode == 'views' and DETAILED_LOOK in argv[6:]
if detailed:
    argv = argv[:6] + [value for value in argv[6:] if value != DETAILED_LOOK]
# OC-27 §5.0b: `light=top` (a DETAILED version only, sent with `look=detailed` when the worker's
# PHOTO_MODEL_DETAILED_TOP_LIGHT is on) adds `DETAILED_TOP_LIGHT` to the three lights. Without it the DETAILED look is
# exactly as before. The token is read only together with `look=detailed`; the worker never sends it otherwise.
DETAILED_TOP = 'light=top'
detailed_top = detailed and DETAILED_TOP in argv[6:]
if detailed_top:
    argv = argv[:6] + [value for value in argv[6:] if value != DETAILED_TOP]
# OC-30 step 3: `light=<name>[+room]` with a name of `DETAILED_BALANCES` (read only together with `look=detailed`, and not
# together with `light=top`: they share the last of the runner's eight arguments) lights the product so that a texture's
# colour survives the render; `+room` adds a room that only reflected rays see (`light=today+room` changes nothing else).
# Candidates for the owner's choice: the worker sends the one of `PHOTO_MODEL_F4_LIGHT`, none yet, for finish f4 only.
balance_token = next((value for value in argv[6:] if detailed and not detailed_top and value.startswith('light=')), None)
if balance_token is not None:
    argv = argv[:6] + [value for value in argv[6:] if value != balance_token]
size, samples = int(argv[1]), int(argv[2])
width, depth, height = (float(value) for value in argv[3:6])
if mode not in ('views', 'masks'):
    raise SystemExit('unknown mode')
yaws = [float(value) for value in argv[6].split(',')] if mode == 'masks' and len(argv) > 6 else [0.0]
# Close-ups: where each looks (metres to the right of the origin and above the floor), how many metres its longer
# side covers, and its size in pixels.
closeups = []
if mode == 'views' and len(argv) > 6 and argv[6]:
    for entry in argv[6].split(';'):
        fields = entry.split(',')
        x, y, scale, wide, high = fields[:5]
        view = fields[5] if len(fields) > 5 else 'front'
        if view not in ('front', 'left', 'back'):
            raise SystemExit('unknown close-up view')
        closeups.append((float(x), float(y), float(scale), int(wide), int(high), view))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=model)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
# The device is not set here: the worker's GPU prelude (blender/keyif_blender_gpu.py) puts Cycles on the GPU when
# BLENDER_GPU allows it and enough VRAM is free; without it Cycles stays on its default, the CPU.
scene.cycles.samples = samples
scene.cycles.use_denoising = mode == 'views'
scene.render.resolution_x = scene.render.resolution_y = size
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA' if mode == 'masks' else 'RGB'
scene.render.film_transparent = mode == 'masks'
scene.view_settings.exposure = 0
scene.view_settings.look = 'None'

radius = 0.5 * math.sqrt(width * width + depth * depth + height * height)
target = Vector((0, 0, height / 2))
# An orthographic camera stands this far from the target; the model lies within one radius of it.
ORTHO_DISTANCE = radius * 4


def nodes_of(datablock):
    # use_nodes is needed up to Blender 4.x and deprecated (always on) from 5.0.
    try:
        datablock.use_nodes = True
    except Exception:
        pass
    return datablock.node_tree


# The studio light, and the room that reflected rays see instead of it (see the world below).
STUDIO_STRENGTH = 0.5
ROOM_STRENGTH = 3.0
# Non-metals at least this rough are matte or satin: they do not mirror the room.
MATTE_ROUGHNESS = 0.3


def temper_sheen(material, factor):
    """Scales the specular of an opaque, matte or satin non-metal; leaves every other material as it is."""
    tree = getattr(material, 'node_tree', None)
    if tree is None:
        return
    for node in tree.nodes:
        if node.type != 'BSDF_PRINCIPLED':
            continue
        def value(name, fallback):
            socket = node.inputs.get(name)
            return fallback if socket is None or socket.is_linked else socket.default_value
        transmission = value('Transmission Weight', value('Transmission', 0))
        if value('Metallic', 0) >= 0.5 or value('Roughness', 0.5) < MATTE_ROUGHNESS or value('Alpha', 1) < 0.999 or transmission > 0:
            continue
        for name in ('Specular IOR Level', 'Specular'):
            socket = node.inputs.get(name)
            if socket is not None and not socket.is_linked:
                socket.default_value = socket.default_value * factor
                break


def direction(azimuth, elevation):
    """Unit vector from the target to a viewer at `azimuth` (0 = in front, + = the viewer's right) and `elevation`."""
    a, e = math.radians(azimuth), math.radians(elevation)
    return Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))


def camera(name, azimuth, elevation, ortho_scale=None):
    data = bpy.data.cameras.new(name)
    if ortho_scale is None:
        data.lens = 50
        data.sensor_width = 36
        distance = radius / math.sin(math.atan(18 / 50)) * 1.08
    else:
        data.type = 'ORTHO'
        data.ortho_scale = ortho_scale
        distance = ORTHO_DISTANCE
    data.clip_start = 0.01
    data.clip_end = max(100, distance * 4)
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = target + direction(azimuth, elevation) * distance
    obj.rotation_euler = (target - obj.location).to_track_quat('-Z', 'Y').to_euler()
    return obj


def render(name, cam):
    scene.camera = cam
    scene.render.filepath = os.path.join(work, name + '.png')
    bpy.ops.render.render(write_still=True)


# OC-22, the DETAILED look: the world's strength, and the reference render's lights (name, place in metres from the
# floor centre, size in metres, power in W) for a product of radius `DETAILED_RADIUS` (its 640 x 640 x 660 mm table).
DETAILED_WORLD_STRENGTH = 0.25
DETAILED_RADIUS = 0.562
DETAILED_LIGHTS = (
    ('key', (1.6, -1.8, 2.4), 1.8, 140),
    ('fill', (-2.0, -0.8, 1.4), 2.5, 45),
    ('rim', (0, 2.2, 2.0), 3.0, 60),
)
# OC-27 §5.0b (owner sign-off on the harness): one large light above, a little in front, for `light=top`. Without it
# the photo's upward faces (an armchair's seat) are lighter than its vertical ones and the render's are darker. Harness of
# 20 Dec (step2 armchair, approved sehpa): at 40 W the armchair's seat top minus shell back goes from -2.5 to -0.3 L*
# (photo +5.3; every fabric region also lightens 1-3 L*), the sehpa's apron lightens about 1 L* and the floor near the
# product from about sRGB 227 to 246; 80 W reaches +1.8 but lightens the sehpa 2.5 L* and nearly clips the floor.
# Same form as `DETAILED_LIGHTS`.
DETAILED_TOP_LIGHT = ('top', (0, -0.3, 3.0), 3.0, 40)


# OC-30 step 3: the candidate balances of `light=<name>`. Measured with a grey card (a matte 20 % box of four products'
# sizes; what the render shows over the card's albedo, linear: 1.0 means the texture's colour survives). The size does not
# matter; per face, as front / left / right / back / top:
#   today    1.3 / 1.0 / 1.1 / 0.8 / 1.65  the key light alone gives the top 0.85 and the floor's bounce adds 0.2-0.35 to
#                                         every side, so a mid tone's top gains 12-15 L* and a near-white one clips
#   mild     1.0 / 0.7 / 0.8 / 0.6 / 1.25  the same lights and world, weaker
#   strong   0.8 / 0.6 / 0.7 / 0.5 / 1.0   the same, until the top is right; the sides are then too dark
#   balanced 0.9 / 0.8 / 0.8 / 0.8 / 1.0   lower and weaker lights, a stronger even world, a lighter floor
# Keys, each optional: `lights` (name: place and power in place of the one in `DETAILED_LIGHTS`), `power` (a factor on the
# lights and the world), `world` (its strength), `floor` (its albedo).
DETAILED_BALANCES = {
    'today': {},
    'mild': {'power': 0.76},
    'strong': {'power': 0.62},
    'balanced': {
        'lights': {'key': ((1.6, -1.8, 2.1), 58), 'fill': ((-2.0, -0.8, 1.4), 26), 'rim': ((0, 2.2, 1.7), 37)},
        'world': 0.4,
        'floor': 0.7,
    },
}
# The room that reflected rays see with `+room`: Blender's bundled interior (CC0), its brightness only and limited, because
# its windows, far brighter than the rest, would glare on a gloss coat and leave bright specks.
# Known fault, seen on the sehpa and a black marble top: at a low angle from behind (`back_left`) a gloss top still mirrors the
# window wall and turns white. The room must not reach clearcoats and polished stone before a version may use it.
DETAILED_ROOM_STRENGTH = 1.2
DETAILED_ROOM_LIMIT = 1.0
balance, detailed_room = {}, False
if balance_token is not None:
    balance_name, plus, extra = balance_token[len('light='):].partition('+')
    if balance_name not in DETAILED_BALANCES or (plus and extra != 'room'):
        raise SystemExit('unknown light')
    balance, detailed_room = DETAILED_BALANCES[balance_name], bool(plus)


# A pane is a closed solid: a ray towards a light crosses two of its surfaces, and each takes the square root of the tint.
GLASS_MIN_TRANSMISSION = 0.5
# Cycles stops at 8 surfaces, four panes: a cabinet with glass shelves behind a glass door has more.
GLASS_MAX_SURFACES = 32


def light_through_glass():
    """OC-30: Cycles gives refracting glass a full shadow, so the inside of a glass door stays unlit and reads dark. For shadow rays
    alone, a transmissive material is a clear filter of its own colour. Per material, not per object: an opaque part of the same
    mesh keeps its shadow, and a smoked pane still darkens what is behind it. Mirrors, metals and lacquers have no transmission."""
    scene.cycles.transparent_max_bounces = GLASS_MAX_SURFACES
    for material in bpy.data.materials:
        shaders = material.node_tree
        if shaders is None:
            continue
        glass = next((node for node in shaders.nodes if node.type == 'BSDF_PRINCIPLED'), None)
        output = next((node for node in shaders.nodes if node.type == 'OUTPUT_MATERIAL' and node.is_active_output), None)
        if glass is None or output is None or not output.inputs['Surface'].is_linked:
            continue
        transmission, metallic = glass.inputs['Transmission Weight'], glass.inputs['Metallic']
        if transmission.is_linked or metallic.is_linked or transmission.default_value < GLASS_MIN_TRANSMISSION or metallic.default_value >= 0.5:
            continue
        clear = shaders.nodes.new('ShaderNodeBsdfTransparent')
        colour = glass.inputs['Base Color']
        if colour.is_linked:
            root = shaders.nodes.new('ShaderNodeGamma')
            root.inputs['Gamma'].default_value = 0.5
            shaders.links.new(colour.links[0].from_socket, root.inputs['Color'])
            shaders.links.new(root.outputs[0], clear.inputs['Color'])
        else:
            clear.inputs['Color'].default_value = (*[math.sqrt(min(1, max(0, value))) for value in colour.default_value[:3]], 1)
        path = shaders.nodes.new('ShaderNodeLightPath')
        either = shaders.nodes.new('ShaderNodeMixShader')
        surface = output.inputs['Surface'].links[0].from_socket
        shaders.links.new(path.outputs['Is Shadow Ray'], either.inputs[0])
        shaders.links.new(surface, either.inputs[1])
        shaders.links.new(clear.outputs[0], either.inputs[2])
        shaders.links.new(either.outputs[0], output.inputs['Surface'])


def key_light(key_power):
    data = bpy.data.lights.new('key', 'AREA')
    data.shape = 'DISK'
    data.size = radius * 2
    data.energy = key_power * radius * radius
    light = bpy.data.objects.new('key', data)
    scene.collection.objects.link(light)
    light.location = target + direction(-35, 50) * radius * 3
    light.rotation_euler = (target - light.location).to_track_quat('-Z', 'Y').to_euler()


def detailed_lights():
    """OC-22: the reference render's three area lights (key, fill, rim), scaled with the product: the reference lit a
    table of radius `DETAILED_RADIUS` from these places (metres from the floor centre) at these powers (W)."""
    scale = radius / DETAILED_RADIUS
    aim = Vector((0, 0, 0.3 * scale))
    for name, place, extent, power in DETAILED_LIGHTS + ((DETAILED_TOP_LIGHT,) if detailed_top else ()):
        place, power = balance.get('lights', {}).get(name, (place, power))
        data = bpy.data.lights.new(name, 'AREA')
        data.size = extent * scale
        data.energy = power * balance.get('power', 1) * scale * scale
        light = bpy.data.objects.new(name, data)
        scene.collection.objects.link(light)
        light.location = Vector(place) * scale
        light.rotation_euler = (aim - light.location).to_track_quat('-Z', 'Y').to_euler()


def room_for_reflections(rays, background):
    """OC-30 step 3: a world that is `background` for the light and a room for reflected rays, so chrome, mirror and glass
    have something to show. No `temper_sheen` as in the FAST look: the limited room is at most about twice as bright as the
    world (0.42 on average against 0.2 to 0.32 for `today` and `balanced`), and tempering would also dim the lights' own
    highlights on satin surfaces."""
    path = os.path.join(bpy.utils.system_resource('DATAFILES'), 'studiolights', 'world', 'interior.exr')
    # No silent fallback: without the room this would be another look under the same name.
    if not os.path.exists(path):
        raise SystemExit('the room image is missing')
    room = tree.nodes.new('ShaderNodeTexEnvironment')
    room.image = bpy.data.images.load(path)
    grey = tree.nodes.new('ShaderNodeRGBToBW')
    tree.links.new(room.outputs['Color'], grey.inputs['Color'])
    reflected = tree.nodes.new('ShaderNodeBackground')
    limited = tree.nodes.new('ShaderNodeMath')
    limited.operation = 'MINIMUM'
    limited.inputs[1].default_value = DETAILED_ROOM_LIMIT
    tree.links.new(grey.outputs['Val'], limited.inputs[0])
    tree.links.new(limited.outputs[0], reflected.inputs['Color'])
    reflected.inputs['Strength'].default_value = DETAILED_ROOM_STRENGTH
    glossy = tree.nodes.new('ShaderNodeMixShader')
    tree.links.new(rays.outputs['Is Glossy Ray'], glossy.inputs[0])
    tree.links.new(background.outputs[0], glossy.inputs[1])
    tree.links.new(reflected.outputs[0], glossy.inputs[2])
    return glossy.outputs[0]


def floor_and_cameras(add_lights):
    """The floor, the lights `add_lights` makes, the six views and the close-ups, in that order."""
    # A matte floor gives the product a contact shadow.
    half = radius * 12
    mesh = bpy.data.meshes.new('floor')
    mesh.from_pydata([(-half, -half, 0), (half, -half, 0), (half, half, 0), (-half, half, 0)], [], [(0, 1, 2, 3)])
    floor = bpy.data.objects.new('floor', mesh)
    scene.collection.objects.link(floor)
    material = bpy.data.materials.new('floor')
    shader = nodes_of(material).nodes.get('Principled BSDF')
    if shader:
        shader.inputs['Base Color'].default_value = (*[balance.get('floor', 0.5)] * 3, 1)
        shader.inputs['Roughness'].default_value = 0.9
    mesh.materials.append(material)
    add_lights()
    for name, azimuth, elevation in (
        ('front', 0, 6),
        ('front_left', -35, 16),
        ('front_right', 35, 16),
        ('left', -90, 6),
        ('top_front', 20, 55),
        ('back_left', -145, 16),
    ):
        render(name, camera(name, azimuth, elevation))
    # Close-ups last, in the same studio and light: an orthographic camera straight in front of its rectangle.
    # `ortho_scale` spans the longer side of the image (sensor fit is automatic).
    for index, (x, y, scale, wide, high, view) in enumerate(closeups):
        name = 'closeup_%d' % index
        data = bpy.data.cameras.new(name)
        data.type = 'ORTHO'
        data.ortho_scale = scale
        data.clip_start = 0.01
        data.clip_end = max(100, ORTHO_DISTANCE * 4)
        cam = bpy.data.objects.new(name, data)
        scene.collection.objects.link(cam)
        # In front the camera stands at -Y looking +Y; on the left at -X looking +X; behind at +Y looking -Y. `x` is
        # along the scene's X axis for the front and the back, along its Y axis for the left.
        if view == 'left':
            cam.location, looking = Vector((-ORTHO_DISTANCE, x, y)), Vector((1, 0, 0))
        elif view == 'back':
            cam.location, looking = Vector((x, ORTHO_DISTANCE, y)), Vector((0, -1, 0))
        else:
            cam.location, looking = Vector((x, -ORTHO_DISTANCE, y)), Vector((0, 1, 0))
        cam.rotation_euler = looking.to_track_quat('-Z', 'Y').to_euler()
        scene.render.resolution_x, scene.render.resolution_y = wide, high
        render(name, cam)


world = bpy.data.worlds.new('studio')
scene.world = world
tree = nodes_of(world)
background = tree.nodes.get('Background') or tree.nodes.new('ShaderNodeBackground')
output = tree.nodes.get('World Output') or tree.nodes.new('ShaderNodeOutputWorld')
tree.links.new(background.outputs[0], output.inputs[0])

if mode == 'views' and detailed:
    scene.view_settings.view_transform = 'Standard'
    # OC-22, the DETAILED look (the owner's reference render, `combo.py` of 2026-12-14): a dim, even world lights the
    # product and is all a gloss coat reflects (no bright room: its glare hid the grain of a photo swatch), three area
    # lights model it, and the camera sees the same plain backdrop as every other render.
    background.inputs['Color'].default_value = (0.8, 0.8, 0.82, 1)
    background.inputs['Strength'].default_value = balance.get('world', DETAILED_WORLD_STRENGTH) * balance.get('power', 1)
    backdrop = tree.nodes.new('ShaderNodeBackground')
    backdrop.inputs['Color'].default_value = (0.74, 0.74, 0.76, 1)
    rays = tree.nodes.new('ShaderNodeLightPath')
    mix = tree.nodes.new('ShaderNodeMixShader')
    tree.links.new(rays.outputs['Is Camera Ray'], mix.inputs[0])
    tree.links.new(room_for_reflections(rays, background) if detailed_room else background.outputs[0], mix.inputs[1])
    tree.links.new(backdrop.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], output.inputs[0])
    # Only with a light other than today's (`today` is empty): today's look and every older version keep their pixels.
    if balance:
        light_through_glass()
    floor_and_cameras(detailed_lights)
elif mode == 'views':
    scene.view_settings.view_transform = 'Standard'
    # Mirror, chrome and gloss look like what they are only when there is something to reflect: Blender's bundled
    # studio environment (CC0) lights the scene, while the camera itself sees a plain backdrop.
    studio = None
    try:
        studio = os.path.join(bpy.utils.system_resource('DATAFILES'), 'studiolights', 'world', 'studio.exr')
    except Exception:
        studio = None
    if studio and os.path.exists(studio):
        environment = tree.nodes.new('ShaderNodeTexEnvironment')
        environment.image = bpy.data.images.load(studio)
        # Light with the environment's brightness only: its colour cast must not tint the product.
        grey = tree.nodes.new('ShaderNodeRGBToBW')
        tree.links.new(environment.outputs['Color'], grey.inputs['Color'])
        tree.links.new(grey.outputs['Val'], background.inputs['Color'])
        background.inputs['Strength'].default_value = STUDIO_STRENGTH
        backdrop = tree.nodes.new('ShaderNodeBackground')
        backdrop.inputs['Color'].default_value = (0.74, 0.74, 0.76, 1)
        rays = tree.nodes.new('ShaderNodeLightPath')
        mix = tree.nodes.new('ShaderNodeMixShader')
        lit = background.outputs[0]
        # A mirror in an empty studio reflects a dark void above a grey floor and reads as a two-tone brown slab. What a
        # mirror, chrome or gloss surface reflects is therefore a room: Blender's bundled interior environment (CC0),
        # seen by reflected rays only. The floor has a faint reflection of it and comes out a little lighter and warmer
        # than under the studio light alone: renders made before this change are not strictly comparable with later ones.
        interior = os.path.join(os.path.dirname(studio), 'interior.exr')
        if os.path.exists(interior):
            room = tree.nodes.new('ShaderNodeTexEnvironment')
            room.image = bpy.data.images.load(interior)
            reflected = tree.nodes.new('ShaderNodeBackground')
            tree.links.new(room.outputs['Color'], reflected.inputs['Color'])
            reflected.inputs['Strength'].default_value = ROOM_STRENGTH
            # The room is this bright so that a mirror reads as one. A surface that is not meant to mirror it saw it as
            # bright in its sheen: a near-black powder-coated bar came out mid-grey and metallic (measured on a 50 mm
            # #1e1e20 bar: 85 of 255, now 41; chrome and mirror unchanged; a matte white box 225, now 222). So the
            # specular of an opaque matte or satin non-metal is scaled by the studio's strength over the room's: it
            # sees the room as bright as the light that lights it. Mirror, chrome, brushed metal, gloss and glass keep
            # theirs. Renders made before this change show such surfaces lighter.
            for material in bpy.data.materials:
                temper_sheen(material, STUDIO_STRENGTH / ROOM_STRENGTH)
            glossy = tree.nodes.new('ShaderNodeMixShader')
            tree.links.new(rays.outputs['Is Glossy Ray'], glossy.inputs[0])
            tree.links.new(background.outputs[0], glossy.inputs[1])
            tree.links.new(reflected.outputs[0], glossy.inputs[2])
            lit = glossy.outputs[0]
        tree.links.new(rays.outputs['Is Camera Ray'], mix.inputs[0])
        tree.links.new(lit, mix.inputs[1])
        tree.links.new(backdrop.outputs[0], mix.inputs[2])
        tree.links.new(mix.outputs[0], output.inputs[0])
        key_power = 14
    else:
        background.inputs[0].default_value = (0.74, 0.74, 0.76, 1)
        background.inputs[1].default_value = 0.35
        key_power = 60
    floor_and_cameras(lambda: key_light(key_power))
else:
    # Alpha is the silhouette and the red channel is depth, both from one opaque material on everything: glass and
    # a solid door count alike. Raw values and 16 bits keep the depth linear: 0 is one radius in front of the target,
    # 1 is one radius behind it.
    scene.view_settings.view_transform = 'Raw'
    scene.render.image_settings.color_depth = '16'
    background.inputs[1].default_value = 0
    depth_material = bpy.data.materials.new('depth')
    nodes = nodes_of(depth_material)
    nodes.nodes.clear()
    view = nodes.nodes.new('ShaderNodeCameraData')
    scale = nodes.nodes.new('ShaderNodeMapRange')
    scale.clamp = True
    scale.inputs['From Min'].default_value = ORTHO_DISTANCE - radius
    scale.inputs['From Max'].default_value = ORTHO_DISTANCE + radius
    scale.inputs['To Min'].default_value = 0
    scale.inputs['To Max'].default_value = 1
    emission = nodes.nodes.new('ShaderNodeEmission')
    surface = nodes.nodes.new('ShaderNodeOutputMaterial')
    nodes.links.new(view.outputs['View Z Depth'], scale.inputs['Value'])
    nodes.links.new(scale.outputs['Result'], emission.inputs['Color'])
    nodes.links.new(emission.outputs[0], surface.inputs['Surface'])
    bpy.context.view_layer.material_override = depth_material
    # Turn the whole model about the vertical axis: a reference model's front is not known in advance.
    pivot = bpy.data.objects.new('pivot', None)
    scene.collection.objects.link(pivot)
    for obj in [o for o in scene.objects if o.parent is None and o is not pivot]:
        obj.parent = pivot
    frame = max(width, depth, height) * 1.15
    cameras = [('front', camera('front', 0, 0, frame)), ('side', camera('side', -90, 0, frame)), ('top', camera('top', 0, 90, frame))]
    for yaw in yaws:
        pivot.rotation_euler = (0, 0, math.radians(yaw))
        for name, cam in cameras:
            render('mask_%d_%s' % (round(yaw), name), cam)
