"""CV2-16 lighting generator (CV2-16c1 §3; plan §16c "Blender generator"). Output licence: CC0-1.0, author Renoda.

Blender is a build tool only (plan 0c): this script runs headless inside the pinned image on the ai-server and writes, per asset,

    <out>/<assetId>/<assetId>.glb   Y-up, metres, front +Z, origin bottom-centre; meshes `Housing` (+ `Reflector`) and `Glow`
    <out>/<assetId>/studio.webp     studio render (1024², Cycles on the GPU when BLENDER_GPU allows it, else the CPU; fixed seed/samples/threads, procedural world)
    <out>/<assetId>/lit.webp        the spot under a ceiling, switched on (room render)
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, outputs[{path, sha256, bytes}]}

Server run (owner's SSH pane, no sudo, no network):

    docker run --rm --network none -v ~/catalog-gen/cv216-16c1:/work renoda/blender:4.2.3 \
      blender -b --factory-startup -P /work/gen_light.py -- \
        --params /work/params-16c1.json --out /work/out --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

The bytes it writes are pinned by `freeze --kind object` on the Mac; they are never regenerated elsewhere. `--check-params` validates the
params file without Blender (no `bpy` import) and prints its sha256. Kinds: `spot_surface` (16c1, `params-16c1.json`), `spot_recessed` (CV2-04g
S3, `params-04g.json` Family A: the closed-can recessed ceiling downlight, spec CV2-04g §6) and `spot_recessed_deep` (Family B: the deep anti-glare can); later waves add theirs here.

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
SET_ID_REC = "cv216-04g-spots"
BLENDER_VERSION = "4.2.3"
SURFACE_KINDS = ("spot_surface",)
RECESSED_KINDS = ("spot_recessed", "spot_recessed_deep")
KINDS = SURFACE_KINDS + RECESSED_KINDS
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


# CV2-04g §2/§6: the recessed downlight. `RECESS_LIP` = flange cover of the ceiling cut-out (the cut is the ring minus 8 mm each side; mirrors
# `RECESS_CIRCLE_LIP` of the engine); `RECESS_CAN_MARGIN` = the can wall stands at least this far outside the cut radius so no ray through the
# hole reaches the background (also obliquely). Lengths in metres.
RECESS_LIP = 0.008
RECESS_CAN_MARGIN = 0.004
LENS_CLEARANCE = 0.002
# Rev 6 §2: no product has a cut-out under 50 mm (a smaller hole cannot take a lamp body); mirrors `RECESS_CIRCLE_MIN_CUTOUT` / the importer.
RECESS_MIN_CUTOUT = 0.05
RECESS_MAX_DEPTH = 0.12
# Family B (deep anti-glare): the lens sits 60-100 mm above the plane and at least 10 mm under the can top; baffle rings are 3 mm wide.
DEEP_LENS_MIN = 0.06
DEEP_LENS_MAX = 0.10
DEEP_LENS_TOP_CLEARANCE = 0.010
BAFFLE_WIDTH = 0.003
# (assetId, kind, ring Ø mm, H mm, flange t mm, glow Ø mm, glow height above the ceiling plane mm, W, lm): pinned like `OBJECT_SIZE_TABLE_REC` in
# `object-import.ts`. Depth = H - t; cut-out = ring - 16 mm (Family A nominal = ring Ø; Family B nominal = the cut-out, ring = cut-out + 16).
# Lumen/W equal the surface slim (A) and cylinder (B) of the same index.
SIZE_TABLE_REC = (
    ("spot-rec-80", "spot_recessed", 80, 60, 3, 52, 8, 8, 700),
    ("spot-rec-100", "spot_recessed", 100, 68, 3, 70, 10, 12, 1000),
    ("spot-rec-120", "spot_recessed", 120, 72, 3, 88, 12, 16, 1400),
    ("spot-rec-150", "spot_recessed", 150, 76, 3, 114, 14, 22, 2000),
    ("spot-rec-200", "spot_recessed", 200, 80, 3, 158, 16, 30, 3000),
    ("spot-recd-60", "spot_recessed_deep", 76, 88, 3, 46, 60, 5, 400),
    ("spot-recd-75", "spot_recessed_deep", 91, 98, 3, 61, 70, 7, 600),
    ("spot-recd-90", "spot_recessed_deep", 106, 108, 3, 76, 85, 9, 800),
    ("spot-recd-110", "spot_recessed_deep", 126, 123, 3, 96, 100, 13, 1200),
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


def _validate_header(params, keys, set_id):
    """The blocks both sets share: top-level keys, set id, Blender pin, render, housing, glow, licence. Returns `maxTriangles`."""
    _keys(params, keys, "params")
    if params["schemaVersion"] != 1 or params["setId"] != set_id:
        raise ParamsError(f"params: schemaVersion 1 and setId {set_id} expected")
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
    return _int(params["maxTriangles"], "maxTriangles", 1, 50_000)


def _validate_photometry(photometry, where):
    _keys(photometry, ["watts", "lumen", "colorTemp", "beamDeg", "cri"], where)
    _num(photometry["watts"], f"{where}.watts", 1, 200)
    _int(photometry["lumen"], f"{where}.lumen", 50, 20_000)
    _int(photometry["colorTemp"], f"{where}.colorTemp", 2200, 6500)
    _num(photometry["beamDeg"], f"{where}.beamDeg", 10, 160)
    _int(photometry["cri"], f"{where}.cri", 60, 100)


def validate_params(params):
    """Strict shape and range check of a params file (raises ParamsError). Dispatches on `setId`. Pure: no Blender."""
    if isinstance(params, dict) and params.get("setId") == SET_ID_REC:
        return validate_params_recessed(params)
    return validate_params_surface(params)


def validate_params_surface(params):
    """Strict shape and range check of `params-16c1.json` (the `spot_surface` set)."""
    max_tris = _validate_header(
        params,
        ["schemaVersion", "setId", "blender", "render", "housing", "glow", "licence", "maxTriangles", "assets"],
        SET_ID,
    )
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
        if asset["kind"] not in SURFACE_KINDS:
            raise ParamsError(f"{where}.kind must be one of {SURFACE_KINDS}")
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
        _validate_photometry(asset["photometry"], f"{where}.photometry")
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


def validate_params_recessed(params):
    """Strict shape, range and self-check of `params-04g.json` (the `spot_recessed` set, CV2-04g §6). Params, not pixels."""
    max_tris = _validate_header(
        params,
        ["schemaVersion", "setId", "blender", "render", "housing", "reflector", "glow", "licence", "maxTriangles", "assets"],
        SET_ID_REC,
    )
    reflector = params["reflector"]
    _keys(reflector, ["base", "roughness"], "reflector")
    for k in ("base", "roughness"):
        _num(reflector[k], f"reflector.{k}", 0, 1)
    assets = params["assets"]
    if not isinstance(assets, list) or not 1 <= len(assets) <= 20:
        raise ParamsError("assets: 1..20 expected")
    seen = set()
    for n, asset in enumerate(assets):
        where = f"assets[{n}]"
        _keys(asset, ["assetId", "kind", "build", "listing", "photometry"], where)
        aid = _str(asset["assetId"], f"{where}.assetId", 64)
        if not set(aid) <= ASSET_ID_CHARS or aid in seen:
            raise ParamsError(f"{where}.assetId invalid or duplicate")
        seen.add(aid)
        if asset["kind"] not in RECESSED_KINDS:
            raise ParamsError(f"{where}.kind must be one of {RECESSED_KINDS}")
        deep = asset["kind"] == "spot_recessed_deep"
        build = asset["build"]
        _keys(
            build,
            (["baffleCount"] if deep else []) + [
                "ringDiameter",
                "height",
                "flange",
                "recessDepth",
                "openingDiameter",
                "canDiameter",
                "cutDiameter",
                "glowDiameter",
                "glowAbovePlane",
                "segments",
                "cavityClosed",
            ],
            f"{where}.build",
        )
        ring = _num(build["ringDiameter"], f"{where}.build.ringDiameter", 0.05, 0.3)
        height = _num(build["height"], f"{where}.build.height", 0.02, 0.2)
        flange = _num(build["flange"], f"{where}.build.flange", 0.001, 0.01)
        depth = _num(build["recessDepth"], f"{where}.build.recessDepth", 0.005, RECESS_MAX_DEPTH)
        opening = _num(build["openingDiameter"], f"{where}.build.openingDiameter", 0.02, 0.3)
        can = _num(build["canDiameter"], f"{where}.build.canDiameter", 0.03, 0.3)
        cut = _num(build["cutDiameter"], f"{where}.build.cutDiameter", 0.03, 0.3)
        glow_d = _num(build["glowDiameter"], f"{where}.build.glowDiameter", 0.01, 0.3)
        above = _num(build["glowAbovePlane"], f"{where}.build.glowAbovePlane", 0.0001, 0.1)
        seg = _int(build["segments"], f"{where}.build.segments", 8, 128)
        if deep:
            _int(build["baffleCount"], f"{where}.build.baffleCount", 1, 6)
        if cut < RECESS_MIN_CUTOUT - 1e-9:
            raise ParamsError(f"{where}.build: cutDiameter below the 50 mm minimum cut-out")
        if build["cavityClosed"] is not True:
            raise ParamsError(f"{where}.build.cavityClosed must be true (a closed can: no ray through the hole reaches the background)")
        # Self-checks (CV2-04g §6): depth = H - t; the cut is the ring minus the lip on each side; the flange covers the cut by >= the lip;
        # the can wall stands >= 4 mm outside the cut radius; the lens lies above the plane line and under the top cap.
        if abs(depth - (height - flange)) > 1e-9:
            raise ParamsError(f"{where}.build: recessDepth must equal height - flange")
        if abs(cut - (ring - 2 * RECESS_LIP)) > 1e-9:
            raise ParamsError(f"{where}.build: cutDiameter must be the ring minus the 8 mm lip on each side")
        if ring / 2 - cut / 2 < RECESS_LIP - 1e-9:
            raise ParamsError(f"{where}.build: the flange must cover the cut-out by at least 8 mm")
        if can / 2 < cut / 2 + RECESS_CAN_MARGIN - 1e-9:
            raise ParamsError(f"{where}.build: can radius below the cut radius + 4 mm")
        if can > ring + 1e-9:
            raise ParamsError(f"{where}.build: the can must not be wider than the ring")
        if not glow_d < opening < cut:
            raise ParamsError(f"{where}.build: glow must fit inside the opening, and the opening inside the cut-out")
        if above <= 0 or flange + above + LENS_CLEARANCE >= height:
            raise ParamsError(f"{where}.build: the lens must lie above the plane line and under the top cap")
        if deep:
            # Family B (rev 6 §6): the lens is deep in the can, 60-100 mm above the plane and at least 10 mm under the top cap.
            if not DEEP_LENS_MIN - 1e-9 <= above <= DEEP_LENS_MAX + 1e-9:
                raise ParamsError(f"{where}.build: the lens must lie 60-100 mm above the plane (Family B)")
            if height - (flange + above) < DEEP_LENS_TOP_CLEARANCE - 1e-9:
                raise ParamsError(f"{where}.build: the lens must be at least 10 mm under the can top (Family B)")
        if estimate_triangles_recessed(build) > max_tris:
            raise ParamsError(f"{where}: over maxTriangles ({estimate_triangles_recessed(build)} > {max_tris}) with {seg} segments")
        listing = asset["listing"]
        _keys(
            listing,
            ["categorySlug", "mount", "nameTr", "descriptionTr", "materials", "colours", "styleTags"],
            f"{where}.listing",
        )
        if listing["categorySlug"] != "spot" or listing["mount"] != "ceiling":
            raise ParamsError(f"{where}.listing: a recessed spot is a ceiling spot in `spot`")
        name = _str(listing["nameTr"], f"{where}.listing.nameTr", 120)
        desc = _str(listing["descriptionTr"], f"{where}.listing.descriptionTr", 600)
        _str_list(listing["materials"], f"{where}.listing.materials", 1, 4)
        _str_list(listing["colours"], f"{where}.listing.colours", 1, 3)
        _str_list(listing["styleTags"], f"{where}.listing.styleTags", 0, 3)
        # The legacy dev product "Gömme LED Spot" is found by name in the e2e specs: the new names must not contain it.
        if "gömme led spot" in (name + " " + desc).casefold():
            raise ParamsError(f"{where}.listing: must not contain the legacy name 'Gömme LED Spot'")
        # Family A nominal = ring Ø; Family B nominal = the cut-out Ø (the ring is stated in the description).
        nominal = round(cut * 1000) if deep else round(ring * 1000)
        if f"Ø{nominal}" not in name:
            raise ParamsError(f"{where}.listing.nameTr must state the nominal diameter")
        if f"montaj deliği Ø{round(cut * 1000)} mm" not in desc or "gömme spot" not in desc or "Fiyat tahminidir" not in desc:
            raise ParamsError(f"{where}.listing.descriptionTr must state the cut-out, 'gömme spot' and 'Fiyat tahminidir'")
        if deep and (f"dış halka Ø{round(ring * 1000)} mm" not in desc or "asma tavan gerektirir" not in desc):
            raise ParamsError(f"{where}.listing.descriptionTr must state the ring and 'asma tavan gerektirir' (Family B)")
        _validate_photometry(asset["photometry"], f"{where}.photometry")
    got = tuple(
        (
            a["assetId"],
            a["kind"],
            round(a["build"]["ringDiameter"] * 1000),
            round(a["build"]["height"] * 1000),
            round(a["build"]["flange"] * 1000),
            round(a["build"]["glowDiameter"] * 1000),
            round(a["build"]["glowAbovePlane"] * 1000),
            a["photometry"]["watts"],
            a["photometry"]["lumen"],
        )
        for a in assets
    )
    if got != SIZE_TABLE_REC:
        raise ParamsError("assets: the sizes differ from the pinned SIZE_TABLE_REC (CV2-04g §6)")
    return params


def estimate_triangles_recessed(build):
    """Upper bound of the triangles of the closed can: housing revolve (side quads ×2, top fan), reflector cone, glow fan."""
    seg = build["segments"]
    rings = len(recessed_profile(build)) - 1
    return 2 * seg * (rings - 1) + seg + 2 * seg + seg + 2 * seg * build.get("baffleCount", 0)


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


def recessed_profile(build):
    """The recessed can's outer revolve profile (radius, height) bottom to top, metres, ring face at z = 0: the ring's underside annulus, its
    side, the flange top (the ceiling plane, z = t), the can wall up to the top and the top cap (a fan to the axis)."""
    ring_r = build["ringDiameter"] / 2
    can_r = build["canDiameter"] / 2
    t = build["flange"]
    h = build["height"]
    return [(build["openingDiameter"] / 2, 0.0), (ring_r, 0.0), (ring_r, t), (can_r, t), (can_r, h), (0.0, h)]


def recessed_glow_z(build):
    """Height of the lens disc: above the plane line (z = t) by `glowAbovePlane`."""
    return build["flange"] + build["glowAbovePlane"]


def recessed_reflector(build):
    """The matte reflector cone between the ring opening (z = 0) and the lens, faces inward (seen from below through the opening)."""
    verts, faces = revolve([(build["openingDiameter"] / 2, 0.0), (build["glowDiameter"] / 2, recessed_glow_z(build))], build["segments"])
    faces = [list(reversed(f)) for f in faces]
    # Family B: anti-glare baffle rings (annuli facing down) evenly up the tube, merged into the same Reflector mesh.
    n = build.get("baffleCount", 0)
    r_open, r_glow, lens_z = build["openingDiameter"] / 2, build["glowDiameter"] / 2, recessed_glow_z(build)
    for k in range(1, n + 1):
        z = lens_z * k / (n + 1)
        r_out = r_open + (r_glow - r_open) * z / lens_z
        r_in = max(r_out - BAFFLE_WIDTH, r_glow + 0.0005)
        bv, bf = revolve([(r_in, z), (r_out, z)], build["segments"])
        base = len(verts)
        verts = verts + bv
        faces = faces + [[i + base for i in f] for f in bf]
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


def build_recessed(bpy, params, asset):
    """The closed-can recessed downlight (CV2-04g §5.2/§6): `Housing` (ring + closed can), `Reflector` (dark matte cone) and `Glow` (lens, -Y)."""
    build = asset["build"]
    h = params["housing"]
    housing_mat = make_material(bpy, "Housing", (h["base"],) * 3, h["roughness"], h["metallic"])
    r = params["reflector"]
    reflector_mat = make_material(bpy, "Reflector", (r["base"],) * 3, r["roughness"], 0.0)
    g = params["glow"]
    glow_mat = make_material(bpy, "Glow", tuple(g["emissive"]), 0.5, 0.0, tuple(g["emissive"]), g["factor"])
    seg = build["segments"]
    verts, faces = revolve(recessed_profile(build), seg)
    objects = [make_object(bpy, "Housing", verts, faces, housing_mat, True)]
    rv, rf = recessed_reflector(build)
    objects.append(make_object(bpy, "Reflector", rv, rf, reflector_mat, True))
    gv, gf = disc_down(build["glowDiameter"] / 2, recessed_glow_z(build), seg)
    objects.append(make_object(bpy, "Glow", gv, gf, glow_mat, False))
    return objects


def extent(asset):
    """What the renders need of either kind: (diameter, height, ceiling plane z, lens z, lens diameter). Metres, Blender Z up, face at z = 0."""
    build = asset["build"]
    if asset["kind"] in RECESSED_KINDS:
        return build["ringDiameter"], build["height"], build["flange"], recessed_glow_z(build), build["glowDiameter"]
    return build["bodyDiameter"], build["bodyHeight"], build["bodyHeight"], build["glowY"], build["glowDiameter"]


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


_GPU = []


def gpu_helper():
    """The shared Cycles device helper (`apps/worker/src/blender/keyif_blender_gpu.py`; for a /work run, copied next to this
    file), or None when it is not found: then the renders stay on the CPU."""
    if not _GPU:
        import importlib.util  # noqa: PLC0415

        here = os.path.dirname(os.path.abspath(__file__))
        module = None
        for path in (os.path.join(here, "keyif_blender_gpu.py"),
                     os.path.join(here, "..", "..", "..", "apps", "worker", "src", "blender", "keyif_blender_gpu.py")):
            if os.path.isfile(path):
                spec = importlib.util.spec_from_file_location("keyif_blender_gpu", path)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                break
        if module is None:
            print('KEYIF_BLENDER_DEVICE {"device": "CPU", "freeMb": null, "reason": "helper-missing"}', flush=True)
        _GPU.append(module)
    return _GPU[0]


def render_still(bpy):
    """The render, on the GPU when BLENDER_GPU allows it (`setup_render`), repeated once on the CPU if the GPU fails."""
    helper = gpu_helper()
    if helper is None:
        bpy.ops.render.render(write_still=True)
    else:
        helper.with_cpu_fallback(lambda: bpy.ops.render.render(write_still=True))


def setup_render(bpy, render, path):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"  # BLENDER_GPU=auto: the helper's device override below wins over this
    helper = gpu_helper()
    if helper is not None:
        helper.enable_gpu()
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
    diameter, body_height, _, _, _ = extent(asset)
    size = max(diameter, body_height)
    world(bpy, (0.6, 0.62, 0.66), 0.15)
    plane(bpy, "Backdrop", size * 20, (0, 0, body_height + 0.0005), (math.pi, 0, 0), (0.45, 0.47, 0.5))
    area_light(bpy, "Key", (size * 3, -size * 4, -size * 3), (0, 0, body_height / 2), 1.2, size * 4)
    area_light(bpy, "Fill", (-size * 4, -size * 2, -size * 1), (0, 0, body_height / 2), 0.4, size * 4)
    camera(bpy, (size * 2.2, -size * 3.2, -size * 2.0), (0, 0, body_height * 0.4), 60)
    setup_render(bpy, params["render"], path)
    render_still(bpy)


def render_lit(bpy, params, asset, path):
    """The spot under a white ceiling in a room corner, switched on: its glow plus a spot lamp in its beam (room render)."""
    from mathutils import Vector  # noqa: PLC0415

    _, _, top, lens_z, lens_d = extent(asset)
    world(bpy, (0.35, 0.36, 0.4), 0.08)
    if asset["kind"] in RECESSED_KINDS:
        # The ceiling has the circular cut-out (an annulus facing down); the can sits above it, the ring below.
        cv, cf = revolve([(asset["build"]["cutDiameter"] / 2, top), (3.0, top)], asset["build"]["segments"])
        make_object(bpy, "Ceiling", cv, cf, make_material(bpy, "Ceiling", (0.9, 0.9, 0.9), 0.8, 0.0), False)
    else:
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
    lamp.shadow_soft_size = lens_d / 2
    obj = bpy.data.objects.new("Lamp", lamp)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = (0, 0, lens_z - 0.002)
    obj.rotation_euler = (0, 0, 0)  # a Blender spot points down −Z by default
    camera(bpy, (0.55, -1.0, top - 1.0), tuple(Vector((0, 0.1, top - 0.3))), 26)
    setup_render(bpy, params["render"], path)
    render_still(bpy)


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
        objects = build_recessed(bpy, params, asset) if asset["kind"] in RECESSED_KINDS else build_spot(bpy, params, asset)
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
