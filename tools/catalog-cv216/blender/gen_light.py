"""CV2-16 lighting generator (CV2-16c1 §3; plan §16c "Blender generator"). Output licence: CC0-1.0, author Renoda.

Blender is a build tool only (plan 0c): this script runs headless inside the pinned image on the ai-server and writes, per asset,

    <out>/<assetId>/<assetId>.glb   Y-up, metres, front +Z, origin bottom-centre; meshes `Housing` (+ `Reflector`) and `Glow`
    <out>/<assetId>/studio.webp     studio render (1024², Cycles CPU, fixed seed/samples/threads, procedural world)
    <out>/<assetId>/lit.webp        the spot under a ceiling, switched on (room render)
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, outputs[{path, sha256, bytes}]}

Server run (owner's SSH pane, no sudo, no network):

    docker run --rm --network none -v ~/catalog-gen/cv216-16c1:/work renoda/blender:4.2.3 \
      blender -b --factory-startup -P /work/gen_light.py -- \
        --params /work/params-16c1.json --out /work/out --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

The bytes it writes are pinned by `freeze --kind object` on the Mac; they are never regenerated elsewhere. `--check-params` validates the
params file without Blender (no `bpy` import) and prints its sha256. Kinds: `spot_surface` (16c1); later 16c waves add theirs here.

No third-party inputs: every mesh is built from the params below; no add-ons, no downloaded assets.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys

SCRIPT_NAME = "gen_light.py"
SET_ID = "cv216-16c1-spots"
BLENDER_VERSION = "4.2.3"
KINDS = ("spot_surface",)
PROFILES = ("slim", "cylinder")
ASSET_ID_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789-")
IMAGE_DIGEST_PREFIX = "sha256:"
# Rev 4 §11.3 (CV2-16c1): the standard sizes, pinned like `OBJECT_SIZE_TABLE` in `object-import.ts` (same rows; `freeze` checks the params
# against that table too). (assetId, profile, Ø mm, H mm, glow Ø mm, W, lm).
SIZE_TABLE = (
    ("spot-slim-80", "slim", 80, 30, 66, 8, 700),
    ("spot-slim-100", "slim", 100, 35, 84, 12, 1000),
    ("spot-slim-120", "slim", 120, 35, 102, 16, 1400),
    ("spot-slim-150", "slim", 150, 40, 130, 22, 2000),
    ("spot-slim-200", "slim", 200, 45, 176, 30, 3000),
    ("spot-cyl-60", "cylinder", 60, 80, 40, 5, 400),
    ("spot-cyl-75", "cylinder", 75, 90, 50, 7, 600),
    ("spot-cyl-90", "cylinder", 90, 100, 60, 9, 800),
    ("spot-cyl-110", "cylinder", 110, 120, 75, 13, 1200),
)


class ParamsError(ValueError):
    """A params file that is not exactly the reviewed shape."""


# --------------------------------------------------------------------------------------------- params


def _keys(obj, expected, where):
    if not isinstance(obj, dict):
        raise ParamsError(f"{where}: object expected")
    got = set(obj)
    if got != set(expected):
        raise ParamsError(f"{where}: keys {sorted(got)} != {sorted(expected)}")


def _num(value, where, lo, hi):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ParamsError(f"{where}: number expected")
    if not lo <= value <= hi:
        raise ParamsError(f"{where}: {value} outside [{lo}, {hi}]")
    return float(value)


def _int(value, where, lo, hi):
    if isinstance(value, bool) or not isinstance(value, int):
        raise ParamsError(f"{where}: integer expected")
    if not lo <= value <= hi:
        raise ParamsError(f"{where}: {value} outside [{lo}, {hi}]")
    return value


def _str(value, where, max_len):
    if not isinstance(value, str) or not value or len(value) > max_len:
        raise ParamsError(f"{where}: non-empty string of at most {max_len} expected")
    return value


def _str_list(value, where, lo, hi):
    if not isinstance(value, list) or not lo <= len(value) <= hi:
        raise ParamsError(f"{where}: list of {lo}..{hi} strings expected")
    for i, item in enumerate(value):
        _str(item, f"{where}[{i}]", 40)
    if len(set(value)) != len(value):
        raise ParamsError(f"{where}: duplicates")
    return value


def validate_params(params):
    """Strict shape and range check of `params-16c1.json` (raises ParamsError). Pure: no Blender."""
    _keys(
        params,
        ["schemaVersion", "setId", "blender", "render", "housing", "glow", "licence", "maxTriangles", "assets"],
        "params",
    )
    if params["schemaVersion"] != 1 or params["setId"] != SET_ID:
        raise ParamsError("params: schemaVersion 1 and setId cv216-16c1-spots expected")
    if params["blender"] != BLENDER_VERSION:
        raise ParamsError(f"params.blender must be {BLENDER_VERSION}")
    render = params["render"]
    _keys(render, ["engine", "px", "samples", "seed", "threads", "webpQuality"], "render")
    if render["engine"] != "CYCLES":
        raise ParamsError("render.engine must be CYCLES")
    if _int(render["px"], "render.px", 1024, 1024) != 1024:
        raise ParamsError("render.px must be 1024")
    _int(render["samples"], "render.samples", 1, 4096)
    _int(render["seed"], "render.seed", 0, 2**31 - 1)
    _int(render["threads"], "render.threads", 1, 64)
    _int(render["webpQuality"], "render.webpQuality", 50, 100)
    housing = params["housing"]
    _keys(housing, ["base", "roughness", "metallic"], "housing")
    for k in ("base", "roughness", "metallic"):
        _num(housing[k], f"housing.{k}", 0, 1)
    glow = params["glow"]
    _keys(glow, ["emissive", "factor"], "glow")
    if not isinstance(glow["emissive"], list) or len(glow["emissive"]) != 3:
        raise ParamsError("glow.emissive: 3 numbers expected")
    for i, c in enumerate(glow["emissive"]):
        _num(c, f"glow.emissive[{i}]", 0, 1)
    if max(glow["emissive"]) * _num(glow["factor"], "glow.factor", 0, 1) < 0.8:
        raise ParamsError("glow: emissive below the 0.8 Glow rule")
    licence = params["licence"]
    _keys(licence, ["id", "author", "generator"], "licence")
    if licence != {"id": "CC0-1.0", "author": "Renoda", "generator": f"{SCRIPT_NAME} (renoda/blender:{BLENDER_VERSION})"}:
        raise ParamsError("licence: CC0-1.0 / Renoda / gen_light.py (renoda/blender:4.2.3) expected")
    max_tris = _int(params["maxTriangles"], "maxTriangles", 1, 50_000)
    assets = params["assets"]
    if not isinstance(assets, list) or not 1 <= len(assets) <= 50:
        raise ParamsError("assets: 1..50 expected")
    seen = set()
    for n, asset in enumerate(assets):
        where = f"assets[{n}]"
        _keys(asset, ["assetId", "kind", "build", "listing", "photometry"], where)
        aid = _str(asset["assetId"], f"{where}.assetId", 64)
        if not set(aid) <= ASSET_ID_CHARS or aid in seen:
            raise ParamsError(f"{where}.assetId invalid or duplicate")
        seen.add(aid)
        if asset["kind"] not in KINDS:
            raise ParamsError(f"{where}.kind must be one of {KINDS}")
        build = asset["build"]
        _keys(
            build,
            ["profile", "bodyDiameter", "bodyHeight", "chamfer", "glowDiameter", "glowY", "reflector", "segments"],
            f"{where}.build",
        )
        if build["profile"] not in PROFILES:
            raise ParamsError(f"{where}.build.profile must be one of {PROFILES}")
        d = _num(build["bodyDiameter"], f"{where}.build.bodyDiameter", 0.03, 0.5)
        h = _num(build["bodyHeight"], f"{where}.build.bodyHeight", 0.01, 0.5)
        ch = _num(build["chamfer"], f"{where}.build.chamfer", 0, 0.02)
        gd = _num(build["glowDiameter"], f"{where}.build.glowDiameter", 0.01, 0.5)
        gy = _num(build["glowY"], f"{where}.build.glowY", 0.0001, 0.1)
        if not isinstance(build["reflector"], bool):
            raise ParamsError(f"{where}.build.reflector: boolean expected")
        seg = _int(build["segments"], f"{where}.build.segments", 8, 128)
        if gd >= d or gy >= h or ch * 2 >= h or ch >= d / 4:
            raise ParamsError(f"{where}.build: glow must fit inside the body")
        if build["reflector"] != (build["profile"] == "cylinder"):
            raise ParamsError(f"{where}.build.reflector belongs to the cylinder profile")
        if estimate_triangles(build) > max_tris:
            raise ParamsError(f"{where}: over maxTriangles ({estimate_triangles(build)} > {max_tris}) with {seg} segments")
        listing = asset["listing"]
        _keys(
            listing,
            ["categorySlug", "mount", "nameTr", "descriptionTr", "materials", "colours", "styleTags"],
            f"{where}.listing",
        )
        if listing["categorySlug"] != "spot" or listing["mount"] != "ceiling":
            raise ParamsError(f"{where}.listing: spot_surface is a ceiling spot in `spot`")
        _str(listing["nameTr"], f"{where}.listing.nameTr", 120)
        _str(listing["descriptionTr"], f"{where}.listing.descriptionTr", 600)
        _str_list(listing["materials"], f"{where}.listing.materials", 1, 4)
        _str_list(listing["colours"], f"{where}.listing.colours", 1, 3)
        _str_list(listing["styleTags"], f"{where}.listing.styleTags", 0, 3)
        photometry = asset["photometry"]
        _keys(photometry, ["watts", "lumen", "colorTemp", "beamDeg", "cri"], f"{where}.photometry")
        _num(photometry["watts"], f"{where}.photometry.watts", 1, 200)
        _int(photometry["lumen"], f"{where}.photometry.lumen", 50, 20_000)
        _int(photometry["colorTemp"], f"{where}.photometry.colorTemp", 2200, 6500)
        _num(photometry["beamDeg"], f"{where}.photometry.beamDeg", 10, 160)
        _int(photometry["cri"], f"{where}.photometry.cri", 60, 100)
    got = tuple(
        (
            a["assetId"],
            a["build"]["profile"],
            round(a["build"]["bodyDiameter"] * 1000),
            round(a["build"]["bodyHeight"] * 1000),
            round(a["build"]["glowDiameter"] * 1000),
            a["photometry"]["watts"],
            a["photometry"]["lumen"],
        )
        for a in assets
    )
    if got != SIZE_TABLE:
        raise ParamsError("assets: the sizes differ from the pinned SIZE_TABLE (rev 4 §11.3)")
    return params


def estimate_triangles(build):
    """Upper bound of the triangles the profile builds (side quads ×2, fans), checked against `maxTriangles`."""
    seg = build["segments"]
    rings = len(profile_points(build)) - 1
    reflector = 2 * seg if build["reflector"] else 0
    return 2 * seg * rings + seg + reflector + seg


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


# --------------------------------------------------------------------------------------------- geometry (pure)


def profile_points(build):
    """The housing's outer revolve profile as (radius, height) pairs, bottom to top, metres. The top is closed by a fan."""
    r = build["bodyDiameter"] / 2
    h = build["bodyHeight"]
    ch = build["chamfer"]
    if build["profile"] == "slim":
        # Opal lip around the glow disc, a chamfered bottom edge, a straight side, the flat top.
        lip = build["glowDiameter"] / 2
        gy = build["glowY"]
        return [(lip, gy + 0.0001), (lip, 0.0), (r - ch, 0.0), (r, ch), (r, h), (0.0, h)]
    # Cylinder: a 5 mm lip at the mouth, the straight side, the flat top (the reflector is a separate cone inside).
    return [(r - 0.005, 0.0), (r, 0.0), (r, h), (0.0, h)]


def revolve(points, segments):
    """Vertices and quad/tri faces of a closed revolve (pure). Returns (verts[(x, y, z)], faces[[i…]]); Blender Z is up."""
    verts = []
    for ring_index, (radius, height) in enumerate(points):
        if radius == 0.0:
            verts.append((0.0, 0.0, height))
            continue
        for s in range(segments):
            a = 2 * math.pi * s / segments
            verts.append((radius * math.cos(a), radius * math.sin(a), height))
    faces = []
    starts = []
    i = 0
    for radius, _ in points:
        starts.append(i)
        i += 1 if radius == 0.0 else segments
    for k in range(len(points) - 1):
        r0, r1 = points[k][0], points[k + 1][0]
        s0, s1 = starts[k], starts[k + 1]
        for s in range(segments):
            t = (s + 1) % segments
            if r1 == 0.0:
                faces.append([s0 + s, s0 + t, s1])
            elif r0 == 0.0:
                faces.append([s0, s1 + t, s1 + s])
            else:
                faces.append([s0 + s, s0 + t, s1 + t, s1 + s])
    return verts, faces


def disc_down(radius, height, segments):
    """A fan disc at `height` whose normal points down (−Z in Blender, −Y in glTF)."""
    verts = [(0.0, 0.0, height)]
    for s in range(segments):
        a = 2 * math.pi * s / segments
        verts.append((radius * math.cos(a), radius * math.sin(a), height))
    faces = [[0, 1 + (s + 1) % segments, 1 + s] for s in range(segments)]
    return verts, faces


def reflector_cone(build):
    """The cylinder spot's inner reflector: from the mouth's lip down to the glow ring (open both ends, faces inward)."""
    r_mouth = build["bodyDiameter"] / 2 - 0.005
    r_glow = build["glowDiameter"] / 2
    seg = build["segments"]
    verts, faces = revolve([(r_mouth, 0.0), (r_glow, build["glowY"])], seg)
    return verts, [list(reversed(f)) for f in faces]


# --------------------------------------------------------------------------------------------- Blender


def _bpy():
    import bpy  # noqa: PLC0415 - only inside Blender

    return bpy


def reset_scene(bpy):
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(bpy, name, base, roughness, metallic, emissive=None, strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emissive is not None:
        bsdf.inputs["Emission Color"].default_value = (*emissive, 1.0)
        bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def make_object(bpy, name, verts, faces, material, smooth):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.validate(clean_customdata=False)
    mesh.update()
    for poly in mesh.polygons:
        # Smooth only the side quads (4 corners); fans and the flat lip stay flat.
        poly.use_smooth = smooth and len(poly.vertices) == 4 and abs(poly.normal.z) < 0.5
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def build_spot(bpy, params, asset):
    build = asset["build"]
    h = params["housing"]
    housing_mat = make_material(bpy, "Housing", (h["base"],) * 3, h["roughness"], h["metallic"])
    g = params["glow"]
    glow_mat = make_material(bpy, "Glow", tuple(g["emissive"]), 0.5, 0.0, tuple(g["emissive"]), g["factor"])
    seg = build["segments"]
    verts, faces = revolve(profile_points(build), seg)
    objects = [make_object(bpy, "Housing", verts, faces, housing_mat, True)]
    if build["reflector"]:
        reflector_mat = make_material(bpy, "Reflector", (0.95, 0.95, 0.95), 0.25, 0.0)
        rv, rf = reflector_cone(build)
        objects.append(make_object(bpy, "Reflector", rv, rf, reflector_mat, True))
    gv, gf = disc_down(build["glowDiameter"] / 2, build["glowY"], seg)
    objects.append(make_object(bpy, "Glow", gv, gf, glow_mat, False))
    return objects


def export_glb(bpy, objects, path):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_animations=False,
    )


def colour_of_kelvin(kelvin):
    """Approximate sRGB tint of a black body (Tanner Helland fit), for the lit render's lamp."""
    t = kelvin / 100.0
    r = 1.0 if t <= 66 else min(1.0, 329.698727446 * ((t - 60) ** -0.1332047592) / 255)
    g = (99.4708025861 * math.log(t) - 161.1195681661) / 255 if t <= 66 else 288.1221695283 * ((t - 60) ** -0.0755148492) / 255
    b = 1.0 if t >= 66 else (0.0 if t <= 19 else (138.5177312231 * math.log(t - 10) - 305.0447927307) / 255)
    return tuple(max(0.0, min(1.0, c)) for c in (r, g, b))


def setup_render(bpy, render, path):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = render["samples"]
    scene.cycles.seed = render["seed"]
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.render.threads_mode = "FIXED"
    scene.render.threads = render["threads"]
    scene.render.resolution_x = render["px"]
    scene.render.resolution_y = render["px"]
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.quality = render["webpQuality"]
    scene.render.filepath = path
    scene.view_settings.view_transform = "Standard"


def world(bpy, colour, strength):
    w = bpy.data.worlds.new("World")
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (*colour, 1.0)
    bg.inputs["Strength"].default_value = strength
    bpy.context.scene.world = w


def camera(bpy, location, target, lens=50):
    from mathutils import Vector  # noqa: PLC0415 - only inside Blender

    cam_data = bpy.data.cameras.new("Camera")
    cam_data.lens = lens
    cam = bpy.data.objects.new("Camera", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = location
    direction = Vector(target) - Vector(location)
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def plane(bpy, name, size, location, rotation, colour):
    verts = [(-size, -size, 0), (size, -size, 0), (size, size, 0), (-size, size, 0)]
    mat = make_material(bpy, name, colour, 0.8, 0.0)
    obj = make_object(bpy, name, verts, [[0, 1, 2, 3]], mat, False)
    obj.location = location
    obj.rotation_euler = rotation
    return obj


def area_light(bpy, name, location, target, energy, size):
    from mathutils import Vector  # noqa: PLC0415

    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.size = size
    light = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(light)
    light.location = location
    light.rotation_euler = (Vector(target) - Vector(location)).to_track_quat("-Z", "Y").to_euler()


def render_studio(bpy, params, asset, path):
    """The spot from below at three-quarters on a light-grey sweep (studio render)."""
    build = asset["build"]
    size = max(build["bodyDiameter"], build["bodyHeight"])
    world(bpy, (0.6, 0.62, 0.66), 0.15)
    plane(bpy, "Backdrop", size * 20, (0, 0, build["bodyHeight"] + 0.0005), (math.pi, 0, 0), (0.45, 0.47, 0.5))
    area_light(bpy, "Key", (size * 3, -size * 4, -size * 3), (0, 0, build["bodyHeight"] / 2), 1.2, size * 4)
    area_light(bpy, "Fill", (-size * 4, -size * 2, -size * 1), (0, 0, build["bodyHeight"] / 2), 0.4, size * 4)
    camera(bpy, (size * 2.2, -size * 3.2, -size * 2.0), (0, 0, build["bodyHeight"] * 0.4), 60)
    setup_render(bpy, params["render"], path)
    bpy.ops.render.render(write_still=True)


def render_lit(bpy, params, asset, path):
    """The spot under a white ceiling in a room corner, switched on: its glow plus a spot lamp in its beam (room render)."""
    from mathutils import Vector  # noqa: PLC0415

    build = asset["build"]
    top = build["bodyHeight"]
    world(bpy, (0.35, 0.36, 0.4), 0.08)
    plane(bpy, "Ceiling", 3.0, (0, 0, top), (math.pi, 0, 0), (0.9, 0.9, 0.9))
    plane(bpy, "Wall", 3.0, (0, 0.45, top - 1.5), (math.pi / 2, 0, 0), (0.85, 0.83, 0.8))
    plane(bpy, "Floor", 3.0, (0, 0, top - 2.6), (0, 0, 0), (0.55, 0.5, 0.45))
    beam = math.radians(asset["photometry"]["beamDeg"])
    lamp = bpy.data.lights.new("Lamp", "SPOT")
    # About 1 W of Blender radiant power per 100 lm reads like the lamp in a dim room (a picture, not photometry).
    lamp.energy = asset["photometry"]["lumen"] / 100.0
    lamp.spot_size = min(beam, math.radians(175))
    lamp.spot_blend = 0.4
    lamp.color = colour_of_kelvin(asset["photometry"]["colorTemp"])
    lamp.shadow_soft_size = build["glowDiameter"] / 2
    obj = bpy.data.objects.new("Lamp", lamp)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = (0, 0, build["glowY"] - 0.002)
    obj.rotation_euler = (0, 0, 0)  # a Blender spot points down −Z by default
    camera(bpy, (0.55, -1.0, top - 1.0), tuple(Vector((0, 0.1, top - 0.3))), 26)
    setup_render(bpy, params["render"], path)
    bpy.ops.render.render(write_still=True)


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


def generate(params_path, out_dir, image_digest, allow_other_blender):
    bpy = _bpy()
    raw, params = read_params(params_path)
    version = bpy.app.version_string.split(" ")[0]
    if version != params["blender"] and not allow_other_blender:
        raise SystemExit(f"gen_light: Blender {version} is not the pinned {params['blender']} (use the renoda/blender image)")
    if not allow_other_blender and not (image_digest or "").startswith(IMAGE_DIGEST_PREFIX):
        raise SystemExit("gen_light: --image-digest sha256:… of renoda/blender:4.2.3 is required")
    with open(os.path.abspath(__file__), "rb") as fh:
        script_sha = sha256_bytes(fh.read())
    params_sha = sha256_bytes(raw)
    os.makedirs(out_dir, exist_ok=True)
    for asset in params["assets"]:
        aid = asset["assetId"]
        directory = os.path.join(out_dir, aid)
        os.makedirs(directory, exist_ok=False)
        reset_scene(bpy)
        objects = build_spot(bpy, params, asset)
        glb = os.path.join(directory, f"{aid}.glb")
        export_glb(bpy, objects, glb)
        render_studio(bpy, params, asset, os.path.join(directory, "studio.webp"))
        # The lit render needs the room; the spot objects stay where they are.
        render_lit(bpy, params, asset, os.path.join(directory, "lit.webp"))
        outputs = []
        for name in (f"{aid}.glb", "studio.webp", "lit.webp"):
            with open(os.path.join(directory, name), "rb") as fh:
                data = fh.read()
            outputs.append({"path": name, "sha256": sha256_bytes(data), "bytes": len(data)})
        receipt = {
            "assetId": aid,
            "paramsSha256": params_sha,
            "scriptSha256": script_sha,
            "blender": version,
            "imageDigest": image_digest or "local-dry-run",
            "outputs": outputs,
        }
        write_exclusive(
            os.path.join(directory, "receipt.json"),
            (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        )
        print(json.dumps({"assetId": aid, "outputs": outputs}, sort_keys=True))


def parse_args(argv):
    parser = argparse.ArgumentParser(prog=SCRIPT_NAME)
    parser.add_argument("--params", required=True)
    parser.add_argument("--out")
    parser.add_argument("--check-params", action="store_true")
    parser.add_argument("--image-digest")
    parser.add_argument(
        "--allow-other-blender",
        action="store_true",
        help="local dry run on another Blender (the receipt says so and `freeze` refuses it)",
    )
    return parser.parse_args(argv)


def main(argv):
    args = parse_args(argv)
    if args.check_params:
        try:
            raw, params = read_params(args.params)
        except (ParamsError, ValueError) as error:
            print(f"params_invalid: {error}", file=sys.stderr)
            return 2
        print(json.dumps({"ok": True, "paramsSha256": sha256_bytes(raw), "assets": [a["assetId"] for a in params["assets"]]}))
        return 0
    if not args.out:
        print("--out is required", file=sys.stderr)
        return 2
    generate(args.params, args.out, args.image_digest, args.allow_other_blender)
    return 0


if __name__ == "__main__":
    # Inside Blender the script's own arguments follow `--`.
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    sys.exit(main(argv))
