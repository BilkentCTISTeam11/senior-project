"""CV2-16g1b-2 sliding-door generator (set `cv216-16g-g1b`): barn (SURFACE), pocket (POCKET) and PVC sürme (IN_FRAME). Output licence: CC0-1.0,
author Renoda. No third-party inputs.

Driven by `gen_opening.py` (same CLI, same receipts): when the params file says `"set": "cv216-16g-g1b"` its `validate_params` and `generate_asset`
are this module's. The door (g1a), window (g2a) and curtain (g3a) code paths are not touched; this module only IMPORTS helpers from `gen_window.py`
(frame rings, glazing zone, `join_copies`) and `gen_common.py`.

Per asset, in `<out>/<assetId>/`:

    <assetId>.glb      glTF Y-up, metres, +Z toward the room, origin opening-bottom-centre; min y = 0
    studio.webp        studio front view (closed)       studio-3q.webp  studio three-quarter view (closed)      studio-open.webp  front view, open
    room.webp          the door in a room, closed       room-open.webp  the door in a room, open
    receipt.json       {assetId, paramsSha256, scriptSha256, blender, imageDigest, dryRun, outputs[...], measured{..., slide}}

Node contract (spec section 4.1): the GLB has one node per group. Static parts are the node `Body`; the moving parts are nodes named `Slide_*`
(`Slide_Leaf`, `Slide_Panel`), whose x the engine animates in model space. Every node transform is identity (vertices are authored in place).
Every group is one mesh with a primitive per material; a material used by two groups (the sürme's `Sash`) is ONE glTF material shared by both
meshes, so there is exactly one `Glass` material per GLB and no Blender `.NNN` suffix anywhere.

Authored stack-LEFT: the open leaf moves toward -x by `measured.slide.travel` (the engine mirrors the model for a RIGHT stack).

z layout (the gate's reference wall is 0.10 m, z = 0 at the wall centre):

* SURFACE (barn): the leaf stands in front of the room face (face z = +0.05); leaf z [0.08, 0.12], pull / floor-guide pin to z = 0.145 (the engine's
  rail bar front is `0.05 + slide_depth` = 0.145). The rail itself is NOT in the GLB (engine-drawn, `slidingTrack.ts`); the hanger wheels stop at the
  bar's underside (= `outer.height`). `outer` is the leaf; `clear` (= `nominal`) is the hole it overhangs by 0.05 m per side.
* POCKET: leaf z [-0.02, 0.02] inside the wall + an 8 mm floor strip. `outer` = the hole. The cassette is NOT modelled (the product text says
  "kaset dahil").
* IN_FRAME (sürme): PVC frame z [-0.06, 0.06] (two tracks), fixed panel in the rear track, `Slide_Panel` in the front track, `outer` = the hole.
"""

from __future__ import annotations

import json
import math
import os
import re
import sys

SCRIPT_NAME = "gen_sliding.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)
import gen_window as W  # noqa: E402  (frame ring / glazing helpers; pure import, no bpy at import time)

SET_ID = "cv216-16g-g1b"
BLENDER_VERSION = "4.2.3"
GENERATOR_TAG = "Renoda gen_sliding.py (CV2-16g1b)"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
TYPES = ("barn", "cep", "surme")
SLIDE_MODE = {"barn": "SURFACE", "cep": "POCKET", "surme": "IN_FRAME"}
LOOKS = {"barn": ("citali", "camli", "lake"), "cep": ("lake",), "surme": ("beyaz", "antrasit", "altin-mese")}
HOLE_SIZES_CM = {"barn": [(80, 210), (90, 210), (100, 210)], "cep": [(80, 210), (90, 210), (100, 210)], "surme": [(150, 220), (180, 220), (210, 220)]}
MAX_TRIANGLES = {"barn": 10000, "cep": 8000, "surme": 20000}
MAX_BYTES = 5 * 1024 * 1024
STACK_HINT = "LEFT"
GROUP_ORDER = {"barn": ("Body", "Slide_Leaf"), "cep": ("Body", "Slide_Leaf"), "surme": ("Body", "Slide_Panel")}
TRAVEL_TOLERANCE_M = 0.005
# mirrors of packages/scene-engine/src/slidingDoors.ts; the params file repeats them under `slide` and the validator pins the values
POCKET_PULL_KEEP = 0.04
SLIDE_RUN_MARGIN = 0.02
SURFACE_RAIL_TOP = 0.008
PRICE_BAND = (9000, 35000)
SLIDING_TRACK_KEYS = ("barThickness", "barDepth", "overshoot", "standoffSize", "standoffInset", "endStopWidth", "endStopHeight", "endStopDrop", "color", "roughness")
RENDER_VIEWS = ("studio", "studio-3q", "studio-open", "room", "room-open")  # a preview script may narrow this module attribute


class ParamsError(ValueError):
    pass


# ------------------------------------------------------------------------------------ params (pure)

_keys, _num, _int, _rgb, _factor = W._keys, W._num, W._int, W._rgb, W._factor


def _wrap(fn, p):
    try:
        return fn(p)
    except ParamsError:
        raise
    except W.ParamsError as error:  # the shared helpers raise gen_window's error class
        raise ParamsError(str(error)) from error
    except (TypeError, AttributeError, KeyError, IndexError, ValueError, OverflowError) as error:
        raise ParamsError(f"params: malformed value ({type(error).__name__}: {error})") from error


GEOMETRY_RANGES = {
    "barn": (
        ("overlap", 0.04, 0.07), ("leafBottom", 0.01, 0.03), ("leafHeight", 2.0, 2.2), ("hangerRise", 0.05, 0.12), ("leafBack", 0.07, 0.09),
        ("leafThickness", 0.035, 0.045), ("slatWidth", 0.04, 0.06), ("slatGap", 0.002, 0.008), ("slatDepth", 0.02, 0.034), ("battenHeight", 0.05, 0.1),
        ("stile", 0.04, 0.08), ("bottomRail", 0.06, 0.14), ("mullion", 0.01, 0.03), ("paneThickness", 0.003, 0.006), ("paneRebate", 0.005, 0.015),
        ("strapWidth", 0.03, 0.07), ("strapThickness", 0.005, 0.012), ("strapBottom", 1.6, 1.95), ("strapInset", 0.1, 0.2), ("wheelRadius", 0.02, 0.035),
        ("wheelThickness", 0.01, 0.02), ("pullLength", 0.25, 0.5), ("pullY", 0.7, 1.2), ("pullInset", 0.025, 0.1), ("pullMaxZ", 0.14, 0.15),
        ("guideHeight", 0.008, 0.02), ("guidePinHeight", 0.04, 0.1), ("guideBack", 0.06, 0.08), ("edgeRadius", 0.0005, 0.003),
    ),
    "cep": (
        ("leafThickness", 0.035, 0.045), ("floorStrip", 0.005, 0.012), ("gap", 0.002, 0.006), ("pullWidth", 0.025, 0.05), ("pullLength", 0.08, 0.2),
        ("pullInset", 0.015, 0.08), ("pullProud", 0.0005, 0.002), ("pullY", 0.9, 1.1), ("edgeRadius", 0.0005, 0.003),
    ),
    "surme": (
        ("frameDepth", 0.1, 0.12), ("frameFace", 0.05, 0.07), ("frameBottom", 0.03, 0.06), ("threshold", 0.02, 0.02), ("ribHeight", 0.008, 0.016),
        ("ribWidth", 0.006, 0.012), ("trackOffset", 0.02, 0.03), ("panelGap", 0.002, 0.006), ("sashFace", 0.05, 0.075), ("sashDepth", 0.035, 0.045),
        ("overlap", 0.02, 0.04), ("beadFace", 0.01, 0.02), ("glassRebate", 0.006, 0.02), ("paneThickness", 0.003, 0.006), ("spacerGap", 0.012, 0.02),
        ("spacerFace", 0.01, 0.02), ("edgeRadius", 0.001, 0.004), ("handleHeight", 0.95, 1.15), ("handlePlate", 0.1, 0.2), ("handleProud", 0.025, 0.04),
    ),
}


def asset_id_of(a):
    cm = int(round(a["width"] * 100))
    if a["type"] == "surme":
        return f"kapi-surme-{a['look']}-{cm}x{int(round(a['height'] * 100))}"
    return f"kapi-{a['type']}-{a['look']}-{cm}"


def validate_params(p):
    """Validate a g1b params object; every failure, including a wrongly typed value, is a ParamsError (params_invalid)."""
    return _wrap(_validate, p)


def _validate_finish(f, where):
    if f.get("kind") == "paint":
        _keys(f, ["kind", "materialName", "color", "roughness"], where)
        _rgb(f["color"], f"{where}.color")
        _num(f["roughness"], f"{where}.roughness", 0, 1)
    elif f.get("kind") == "wood":
        _keys(f, ["kind", "materialName", "light", "dark", "across", "along", "roughness", "pore", "ringContrast", "arches", "knots"], where)
        _rgb(f["light"], f"{where}.light")
        _rgb(f["dark"], f"{where}.dark")
        _num(f["across"], f"{where}.across", 5, 80)
        _num(f["along"], f"{where}.along", 0.5, 10)
        if not (isinstance(f["roughness"], list) and len(f["roughness"]) == 2):
            raise ParamsError(f"{where}.roughness: [lo, hi] expected")
        for i in (0, 1):
            _num(f["roughness"][i], f"{where}.roughness[{i}]", 0, 1)
        _num(f["pore"], f"{where}.pore", 0, 1)
        _num(f["ringContrast"], f"{where}.ringContrast", 0, 1)
        if not isinstance(f["arches"], list) or len(f["arches"]) > 4:
            raise ParamsError(f"{where}.arches: up to 4 [z0, amp, width] rows")
        for i, a in enumerate(f["arches"]):
            if not isinstance(a, list) or len(a) != 3:
                raise ParamsError(f"{where}.arches[{i}]: [z0, amp, width]")
            _num(a[0], "arch z0", -1, 3)
            _num(a[1], "arch amp", -5, 5)
            _num(a[2], "arch width", 0.1, 2)
        if not isinstance(f["knots"], list) or len(f["knots"]) > 4:
            raise ParamsError(f"{where}.knots: up to 4 [across, along, rx, rz, push] rows")
        for i, k in enumerate(f["knots"]):
            if not isinstance(k, list) or len(k) != 5:
                raise ParamsError(f"{where}.knots[{i}]: [across, along, rx, rz, push]")
            for v, lo, hi in zip(k, (-1, -1, 0.005, 0.005, -3), (1, 3, 0.3, 0.3, 3)):
                _num(v, "knot value", lo, hi)
    else:
        raise ParamsError(f"{where}.kind must be paint or wood")
    if not isinstance(f["materialName"], str) or not f["materialName"] or f["materialName"].startswith("Glass"):
        raise ParamsError(f"{where}.materialName: non-empty and not Glass*")


def _validate(p):
    _keys(p, ["blender", "set", "licence", "render", "bake", "glass", "slidingTrack", "slide", "geometry", "hardware", "finishes", "materials", "colours",
              "types", "assets"], "params")
    if p["blender"] != BLENDER_VERSION:
        raise ParamsError(f"blender must be {BLENDER_VERSION}")
    if p["set"] != SET_ID:
        raise ParamsError(f"set must be {SET_ID}")
    _keys(p["licence"], ["id", "author", "note"], "licence")
    if p["licence"]["id"] != "CC0-1.0":
        raise ParamsError("licence.id must be CC0-1.0")
    r = p["render"]
    _keys(r, ["px", "samples", "seed", "threads", "webpQuality"], "render")
    _int(r["px"], "render.px", 800, 2048)  # the catalogue gate needs a short edge of at least 800
    _int(r["samples"], "render.samples", 1, 4096)
    _int(r["seed"], "render.seed", 0, 2**31 - 1)
    _int(r["threads"], "render.threads", 1, 64)
    _int(r["webpQuality"], "render.webpQuality", 1, 100)
    b = p["bake"]
    _keys(b, ["densityPxPerM", "baseColorPx", "ormPx", "jpegQuality", "reliefM"], "bake")
    _int(b["densityPxPerM"], "bake.densityPxPerM", 100, 4000)
    _int(b["baseColorPx"], "bake.baseColorPx", 64, 2048)
    _int(b["ormPx"], "bake.ormPx", 64, 1024)
    _int(b["jpegQuality"], "bake.jpegQuality", 50, 100)
    _num(b["reliefM"], "bake.reliefM", 0, 0.01)
    _keys(p["glass"], ["clear", "frosted"], "glass")
    for name, gv in p["glass"].items():
        _keys(gv, ["thickness", "attenuationDistance", "attenuationColor", "roughness", "ior"], f"glass.{name}")
        _num(gv["thickness"], f"glass.{name}.thickness", 0.001, 0.02)
        _num(gv["attenuationDistance"], f"glass.{name}.attenuationDistance", 0.01, 100)
        _rgb(gv["attenuationColor"], f"glass.{name}.attenuationColor")
        _num(gv["roughness"], f"glass.{name}.roughness", 0, 0.7)
        _num(gv["ior"], f"glass.{name}.ior", 1.4, 1.6)
    # the engine-drawn rail: the engine's slidingTrack.ts reads the very same numbers (drift test)
    t = p["slidingTrack"]
    _keys(t, list(SLIDING_TRACK_KEYS), "slidingTrack")
    for k, lo, hi in (("barThickness", SURFACE_RAIL_TOP, SURFACE_RAIL_TOP), ("barDepth", 0.02, 0.06), ("overshoot", SLIDE_RUN_MARGIN, SLIDE_RUN_MARGIN),
                      ("standoffSize", 0.01, 0.05), ("standoffInset", 0.05, 0.2), ("endStopWidth", 0.005, SLIDE_RUN_MARGIN), ("endStopHeight", 0.01, 0.05),
                      ("endStopDrop", 0.0, 0.03), ("roughness", 0, 1)):
        _num(t[k], f"slidingTrack.{k}", lo, hi)
    if not isinstance(t["color"], str) or not re.fullmatch(r"#[0-9a-f]{6}", t["color"]):
        raise ParamsError("slidingTrack.color: #rrggbb expected")
    s = p["slide"]
    _keys(s, ["referenceWallThickness", "runMargin", "pocketPullKeep", "pocketMaxZ", "pocketWallThickness", "travelToleranceM"], "slide")
    _num(s["referenceWallThickness"], "slide.referenceWallThickness", 0.1, 0.1)
    _num(s["runMargin"], "slide.runMargin", SLIDE_RUN_MARGIN, SLIDE_RUN_MARGIN)
    _num(s["pocketPullKeep"], "slide.pocketPullKeep", POCKET_PULL_KEEP, POCKET_PULL_KEEP)
    _num(s["pocketMaxZ"], "slide.pocketMaxZ", 0.04, 0.04)
    _num(s["pocketWallThickness"], "slide.pocketWallThickness", 0.125, 0.125)
    _num(s["travelToleranceM"], "slide.travelToleranceM", TRAVEL_TOLERANCE_M, TRAVEL_TOLERANCE_M)
    g = p["geometry"]
    _keys(g, list(TYPES), "geometry")
    for tname, ranges in GEOMETRY_RANGES.items():
        _keys(g[tname], [k for k, _, _ in ranges], f"geometry.{tname}")
        for k, lo, hi in ranges:
            _num(g[tname][k], f"geometry.{tname}.{k}", lo, hi)
    b_ = g["barn"]
    ref_face = s["referenceWallThickness"] / 2
    front = b_["leafBack"] + b_["leafThickness"]
    if not (ref_face + 0.02 <= b_["leafBack"] and front + b_["strapThickness"] <= b_["pullMaxZ"] + 1e-9):
        raise ParamsError("geometry.barn: the leaf must stand clear of the wall face and the strap must stay behind the pull plane")
    if b_["pullMaxZ"] - t["barDepth"] > front + 1e-9:  # the strap and wheel must overlap the rail bar in z (they hang from it)
        raise ParamsError("geometry.barn: the rail bar (front pullMaxZ) must reach back to the leaf's front face")
    c_ = g["cep"]
    if c_["leafThickness"] / 2 + c_["pullProud"] > s["pocketMaxZ"]:
        raise ParamsError("geometry.cep: leaf plus pull must stay within the pocket z extent")
    # the pull plate stays inside the leaf's edge and is fully visible on the strip of the OPEN leaf that stays in the hole (pocketPullKeep, review of 2026-11-09)
    if not (c_["pullWidth"] / 2 <= c_["pullInset"] and c_["pullInset"] + c_["pullWidth"] / 2 <= s["pocketPullKeep"] + 1e-9):
        raise ParamsError("geometry.cep: the pull plate must lie on the leaf and stay fully visible on the pocketPullKeep strip of the open leaf (pullInset + pullWidth / 2 <= pocketPullKeep)")
    s_ = g["surme"]
    if s_["trackOffset"] + s_["sashDepth"] / 2 > s_["frameDepth"] / 2 or s_["trackOffset"] - s_["sashDepth"] / 2 < 0.002:
        raise ParamsError("geometry.surme: the two panels must sit inside the frame depth and not touch")
    if s_["trackOffset"] + s_["sashDepth"] / 2 + s_["handleProud"] > 0.10:
        raise ParamsError("geometry.surme: the handle must stay within z 0.10")
    _keys(p["hardware"], ["black-matt", "satin-chrome"], "hardware")
    for name, h in p["hardware"].items():
        _keys(h, ["materialName", "color", "roughness", "metallic"], f"hardware.{name}")
        if not isinstance(h["materialName"], str) or not h["materialName"] or h["materialName"].startswith("Glass"):
            raise ParamsError(f"hardware.{name}.materialName: non-empty and not Glass*")
        _rgb(h["color"], f"hardware.{name}.color")
        _num(h["roughness"], f"hardware.{name}.roughness", 0, 1)
        _num(h["metallic"], f"hardware.{name}.metallic", 0, 1)
    _keys(p["finishes"], ["oak-melamine", "lake-white"], "finishes")
    for name, f in p["finishes"].items():
        _validate_finish(f, f"finishes.{name}")
    m = p["materials"]
    _keys(m, ["gasket", "spacer", "sill", "track"], "materials")
    for k in m:
        _factor(m[k], f"materials.{k}")
    for name, c in p["colours"].items():
        if name not in LOOKS["surme"]:
            raise ParamsError(f"colours.{name} unknown")
        if c.get("kind") == "paint":
            _keys(c, ["kind", "color", "roughness", "bead", "hinge", "handle"], f"colours.{name}")
            _rgb(c["color"], f"colours.{name}.color")
            _num(c["roughness"], f"colours.{name}.roughness", 0, 1)
        elif c.get("kind") == "wood":
            _keys(c, ["kind", "light", "dark", "across", "along", "roughness", "pore", "ringContrast", "arches", "bead", "hinge", "handle"], f"colours.{name}")
            _rgb(c["light"], f"colours.{name}.light")
            _rgb(c["dark"], f"colours.{name}.dark")
            _num(c["across"], f"colours.{name}.across", 5, 80)
            _num(c["along"], f"colours.{name}.along", 0.5, 10)
            if not (isinstance(c["roughness"], list) and len(c["roughness"]) == 2):
                raise ParamsError(f"colours.{name}.roughness: [lo, hi] expected")
            for i in (0, 1):
                _num(c["roughness"][i], f"colours.{name}.roughness[{i}]", 0, 1)
            _num(c["pore"], f"colours.{name}.pore", 0, 1)
            _num(c["ringContrast"], f"colours.{name}.ringContrast", 0, 1)
            if not isinstance(c["arches"], list) or len(c["arches"]) > 4:
                raise ParamsError(f"colours.{name}.arches: up to 4 [z0, amp, width] rows")
            for i, a in enumerate(c["arches"]):
                if not isinstance(a, list) or len(a) != 3:
                    raise ParamsError(f"colours.{name}.arches[{i}]: [z0, amp, width]")
                _num(a[0], "arch z0", -1, 3)
                _num(a[1], "arch amp", -5, 5)
                _num(a[2], "arch width", 0.1, 2)
        else:
            raise ParamsError(f"colours.{name}.kind must be paint or wood")
        _rgb(c["bead"], f"colours.{name}.bead")
        _factor(c["hinge"], f"colours.{name}.hinge")
        _factor(c["handle"], f"colours.{name}.handle")
    if sorted(p["colours"]) != sorted(LOOKS["surme"]):
        raise ParamsError(f"colours must be exactly {sorted(LOOKS['surme'])}")
    _keys(p["types"], list(TYPES), "types")
    for tname, t_ in p["types"].items():
        _keys(t_, ["slideMode", "operation", "category", "stackHint", "glazedLooks", "sizesCm"], f"types.{tname}")
        if t_["slideMode"] != SLIDE_MODE[tname] or t_["operation"] != "SLIDING" or t_["category"] != "kapi" or t_["stackHint"] != STACK_HINT:
            raise ParamsError(f"types.{tname}: slideMode {SLIDE_MODE[tname]}, operation SLIDING, category kapi, stackHint {STACK_HINT} expected")
        want_glazed = {"barn": ["camli"], "cep": [], "surme": list(LOOKS["surme"])}[tname]
        if t_["glazedLooks"] != want_glazed:
            raise ParamsError(f"types.{tname}.glazedLooks must be {want_glazed}")
        if [tuple(s_) for s_ in t_["sizesCm"]] != HOLE_SIZES_CM[tname]:
            raise ParamsError(f"types.{tname}.sizesCm must be {HOLE_SIZES_CM[tname]}")
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty list expected")
    seen = set()
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "type", "look", "width", "height", "priceTry"], f"assets[{i}]")
        if not isinstance(a["assetId"], str) or not ID_RE.match(a["assetId"]) or a["assetId"] in seen:
            raise ParamsError(f"assets[{i}].assetId invalid or duplicate")
        seen.add(a["assetId"])
        if not isinstance(a["type"], str) or a["type"] not in TYPES:
            raise ParamsError(f"assets[{i}].type unknown")
        if not isinstance(a["look"], str) or a["look"] not in LOOKS[a["type"]]:
            raise ParamsError(f"assets[{i}].look is not a look of the type")
        _num(a["width"], f"assets[{i}].width", 0.5, 3.0)
        _num(a["height"], f"assets[{i}].height", 1.5, 2.6)
        if (round(a["width"] * 100), round(a["height"] * 100)) not in HOLE_SIZES_CM[a["type"]]:
            raise ParamsError(f"assets[{i}].width x height is not a hole size of the type")
        if abs(a["width"] * 100 - round(a["width"] * 100)) > 1e-6 or abs(a["height"] * 100 - round(a["height"] * 100)) > 1e-6:
            raise ParamsError(f"assets[{i}].width / height must be whole centimetres")
        _int(a["priceTry"], f"assets[{i}].priceTry", PRICE_BAND[0], PRICE_BAND[1])
        if a["priceTry"] % 50:
            raise ParamsError(f"assets[{i}].priceTry must be a multiple of 50")
        if a["type"] == "barn":  # the leaf overhangs the hole in height by what the gate allows (OPENING_SURFACE_OVERHANG_HEIGHT_M 0.05-0.20)
            bg = g["barn"]
            over = bg["leafBottom"] + bg["leafHeight"] + bg["hangerRise"] - a["height"]
            if not (0.05 - 1e-9 <= over <= 0.20 + 1e-9):
                raise ParamsError(f"assets[{i}]: the barn leaf overhangs the hole by {over:.4f} m in height, 0.05-0.20 expected (leafBottom + leafHeight + hangerRise - height)")
        if a["assetId"] != asset_id_of(a):
            raise ParamsError(f"assets[{i}].assetId must be {asset_id_of(a)}")
    return p


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


# ------------------------------------------------------------------------------------ pure geometry facts (tests compare them with the GLB)


def slide_travel(mode, outer_w, hole_w):
    """Mirror of `slideTravel` in packages/scene-engine/src/slidingTrack.ts (spec section 2.1 and 9.9)."""
    if mode == "SURFACE":
        return (outer_w + hole_w) / 2
    if mode == "POCKET":
        return max(0.0, outer_w - POCKET_PULL_KEEP)
    return outer_w / 2


def derived(p, a):
    """Pure dimensions of an asset: outer size (the measured GLB bounds agree), the hole, travel, expected z extremes and the predicted slide depth."""
    t, g = a["type"], p["geometry"][a["type"]]
    hole_w, hole_h = round(a["width"], 4), round(a["height"], 4)
    if t == "barn":
        outer_w = round(hole_w + 2 * g["overlap"], 4)
        outer_h = round(g["leafBottom"] + g["leafHeight"] + g["hangerRise"], 4)
        zmin, zmax = g["guideBack"], g["pullMaxZ"]
    elif t == "cep":
        outer_w, outer_h = hole_w, hole_h
        zmin, zmax = -g["leafThickness"] / 2 - g["pullProud"], g["leafThickness"] / 2 + g["pullProud"]
    else:
        outer_w, outer_h = hole_w, hole_h
        zmin, zmax = -g["frameDepth"] / 2, g["trackOffset"] + g["sashDepth"] / 2 + g["handleProud"]
    return {
        "mode": SLIDE_MODE[t],
        "outer": {"width": outer_w, "height": outer_h},
        "hole": {"width": hole_w, "height": hole_h},
        "travel": round(slide_travel(SLIDE_MODE[t], outer_w, hole_w), 4),
        "zRange": (zmin, zmax),
        "slideDepth": round(max(0.01, zmax - p["slide"]["referenceWallThickness"] / 2), 4),
    }


def material_names(p, a):
    """Material names a GLB of this asset carries (pure; the tests compare it with the exported file)."""
    t = a["type"]
    hw = {"black": p["hardware"]["black-matt"]["materialName"], "chrome": p["hardware"]["satin-chrome"]["materialName"]}
    if t == "barn":
        if a["look"] == "citali":
            oak = p["finishes"]["oak-melamine"]["materialName"]
            return sorted([oak, oak + "H", hw["black"]])
        if a["look"] == "camli":
            return sorted([hw["black"], "GlassFrosted"])
        return sorted([p["finishes"]["lake-white"]["materialName"], hw["black"]])
    if t == "cep":
        return sorted([p["finishes"]["lake-white"]["materialName"], hw["chrome"]])
    names = {"Frame", "Bead", "Spacer", "Gasket", "Handle", "Track", "Glass", "Sash"}
    if p["colours"][a["look"]]["kind"] == "wood":
        names |= {"FrameH", "SashH"}
    return sorted(names)


def rail_boxes(track, hole_w, outer_w, outer_h, slide_depth, face_z=0.05):
    """Python mirror of `barnRailBoxes` (slidingTrack.ts): the engine-drawn rail in model space, stack-left. Only the renders draw it."""
    t = track
    min_x = -(hole_w / 2 + outer_w + t["overshoot"])
    max_x = outer_w / 2 + t["overshoot"]
    length = max_x - min_x
    front = face_z + slide_depth
    back = front - t["barDepth"]
    bar_y = outer_h + t["barThickness"] / 2
    boxes = [("rail-bar", ((min_x + max_x) / 2, bar_y, (front + back) / 2), (length, t["barThickness"], t["barDepth"]))]
    standoff_depth = back - face_z
    if standoff_depth > 1e-4:
        inset = min(t["standoffInset"], length / 4)
        for x in (min_x + inset, max_x - inset):
            boxes.append(("rail-standoff", (x, bar_y, face_z + standoff_depth / 2), (t["standoffSize"], t["standoffSize"], standoff_depth)))
    stop_y = outer_h - t["endStopDrop"] + t["endStopHeight"] / 2
    for x in (min_x + t["endStopWidth"] / 2, max_x - t["endStopWidth"] / 2):
        boxes.append(("rail-stop", (x, stop_y, (front + back) / 2), (t["endStopWidth"], t["endStopHeight"], t["barDepth"])))
    return boxes


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_opening: run inside Blender (blender -b --factory-startup -P gen_opening.py -- ...)")
    return C.bpy


inset, box_d, ring_d = W.inset, W.box_d, W.ring_d


def _srgb_to_linear(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def make_materials(p, a, anchor, seed):
    """Source materials of one asset. Wood foils are BAKE SOURCES named `<Name>__proc`; everything else is a factor material."""
    t = a["type"]
    M = {}
    if t == "surme":
        # the g2a foil / frame / glazing materials, identical numbers (the params copy them): W.make_materials builds Frame..Handle and the shared Glass
        adapter = {"colours": p["colours"], "materials": {k: p["materials"][k] for k in ("gasket", "spacer", "sill")}, "glassVolume": p["glass"]["clear"]}
        M = W.make_materials(adapter, a["look"], anchor, seed % 997)
        tr = p["materials"]["track"]
        M["track"] = C.factor_mat("Track", tr["color"], tr["roughness"], tr["metallic"])
        return M
    hb, hc = p["hardware"]["black-matt"], p["hardware"]["satin-chrome"]
    M["black"] = C.factor_mat(hb["materialName"], hb["color"], hb["roughness"], hb["metallic"])
    M["chrome"] = C.factor_mat(hc["materialName"], hc["color"], hc["roughness"], hc["metallic"])
    if a["look"] == "citali":
        fin = p["finishes"]["oak-melamine"]
        kw = dict(light=tuple(fin["light"]) + (1,), dark=tuple(fin["dark"]) + (1,), across=fin["across"], along=fin["along"], rough=tuple(fin["roughness"]),
                  seed=seed, pore=fin["pore"], ring_contrast=fin["ringContrast"])
        arches = [tuple(x) for x in fin["arches"]]
        knots = [tuple(k) for k in fin["knots"]]
        M["leafV"] = C.wood_proc_mat(f"{fin['materialName']}__proc", anchor, grain="Z", arches=arches, knots=knots, **kw)
        M["leafH"] = C.wood_proc_mat(f"{fin['materialName']}H__proc", anchor, grain="X", arches=arches, knots=[], **kw)
    elif a["look"] == "camli":
        gv = p["glass"]["frosted"]
        M["glass"] = C.factor_mat("GlassFrosted", (0.93, 0.96, 0.96), gv["roughness"], 0.0, 1.0, gv["ior"])
    else:
        fin = p["finishes"]["lake-white"]
        M["leafV"] = C.factor_mat(fin["materialName"], fin["color"], fin["roughness"])
    return M


_CURRENT_GROUP = {"name": None}


def tag_new(group):
    """Tag every product object that has no group yet (the parts built since the last call) as part of `group`."""
    for ob in C.products():
        if "grp" not in ob:
            ob["grp"] = group


def build_barn(p, a, d, M):
    g, t = p["geometry"]["barn"], p["slidingTrack"]
    hw = d["outer"]["width"] / 2
    y0 = g["leafBottom"]
    y1 = y0 + g["leafHeight"]
    d0 = g["leafBack"]
    d1 = d0 + g["leafThickness"]
    r = g["edgeRadius"]
    # --- static: the floor guide (a low plate and a pin in front of the leaf; the leaf slides behind the pin)
    pin_front = g["pullMaxZ"]
    box_d("guide", -0.05, 0.05, 0.0, g["guideHeight"], g["guideBack"], pin_front, M["black"], 0.001)
    box_d("guidePin", -0.007, 0.007, 0.0, g["guidePinHeight"], pin_front - 0.017, pin_front, M["black"], 0.001)
    tag_new("Body")
    # --- moving: the leaf, two hanger straps with wheels, the flat pull
    if a["look"] == "citali":
        gap = g["slatGap"]
        n = max(1, round((2 * hw + gap) / (g["slatWidth"] + gap)))
        w = (2 * hw - (n - 1) * gap) / n
        bt = g["leafThickness"] - g["slatDepth"]
        for i in range(n):
            x0 = -hw + i * (w + gap)
            box_d(f"slat{i:02d}", x0, x0 + w, y0, y1, d0 + bt, d1, M["leafV"], r)
        for k, yc in enumerate((y0 + 0.22, (y0 + y1) / 2, y1 - 0.22)):
            box_d(f"batten{k}", -hw + 0.004, hw - 0.004, yc - g["battenHeight"] / 2, yc + g["battenHeight"] / 2, d0, d0 + bt, M["leafH"], 0.001)
    elif a["look"] == "camli":
        rect = (-hw, hw, y0, y1)
        st, br, mu, pt, reb = g["stile"], g["bottomRail"], g["mullion"], g["paneThickness"], g["paneRebate"]
        inner = inset(rect, st, st, st, br)
        ring_d("sframe", rect, inner, d0, d1, M["black"], M["black"], r)
        dm = (d0 + d1) / 2
        box_d("pane", inner[0] - reb, inner[1] + reb, inner[2] - reb, inner[3] + reb, dm - pt / 2, dm + pt / 2, M["glass"], 0)
        iw, ih = inner[1] - inner[0], inner[3] - inner[2]
        for k in (1, 2):  # two vertical, three horizontal glazing bars, proud of the pane on both faces
            xk = inner[0] + iw * k / 3
            box_d(f"mullV{k}", xk - mu / 2, xk + mu / 2, inner[2], inner[3], dm - 0.008, dm + 0.008, M["black"], 0.0008)
        for k in (1, 2, 3):
            yk = inner[2] + ih * k / 4
            box_d(f"mullH{k}", inner[0], inner[1], yk - mu / 2, yk + mu / 2, dm - 0.008, dm + 0.008, M["black"], 0.0008)
    else:
        box_d("leaf", -hw, hw, y0, y1, d0, d1, M["leafV"], 0.002)
    H = d["outer"]["height"]
    sw, stk = g["strapWidth"], g["strapThickness"]
    wr, wt = g["wheelRadius"], g["wheelThickness"]
    for k, sx in enumerate((-(hw - g["strapInset"]), hw - g["strapInset"])):
        box_d(f"strap{k}", sx - sw / 2, sx + sw / 2, g["strapBottom"], H - wr, d1, d1 + stk, M["black"], 0.0008)
        C.cyl(f"wheel{k}", (sx, -(d1 + stk + 0.002), H - wr), wr, wt, "y", M["black"], seg=20, bevel=0.0012)  # axis along depth; the top touches the rail underside
        for j, by in enumerate((g["strapBottom"] + 0.05, g["strapBottom"] + 0.14)):
            C.cyl(f"bolt{k}{j}", (sx, -(d1 + stk + 0.002), by), 0.008, 0.004, "y", M["black"], seg=12)
    px = hw - g["pullInset"]
    pl, py = g["pullLength"], g["pullY"]
    box_d("pull", px - 0.0125, px + 0.0125, py, py + pl, g["pullMaxZ"] - 0.011, g["pullMaxZ"], M["black"], 0.0015)
    for k, yb in enumerate((py + 0.03, py + pl - 0.03)):
        box_d(f"pullPost{k}", px - 0.009, px + 0.009, yb - 0.0125, yb + 0.0125, d1, g["pullMaxZ"] - 0.011, M["black"], 0.0008)
    tag_new("Slide_Leaf")


def build_cep(p, a, d, M):
    g = p["geometry"]["cep"]
    hw = d["outer"]["width"] / 2
    H = d["outer"]["height"]
    lt = g["leafThickness"]
    box_d("strip", -hw, hw, 0.0, g["floorStrip"], -lt / 2, lt / 2, M["chrome"], 0.0008)
    tag_new("Body")
    box_d("leaf", -hw, hw, g["floorStrip"] + g["gap"], H, -lt / 2, lt / 2, M["leafV"], g["edgeRadius"])
    px = hw - g["pullInset"]
    pw, pl, py, pr = g["pullWidth"], g["pullLength"], g["pullY"], g["pullProud"]
    for tag, d0, d1 in (("F", lt / 2 - 0.0005, lt / 2 + pr), ("B", -lt / 2 - pr, -lt / 2 + 0.0005)):  # flush pulls on both faces
        box_d(f"pull{tag}", px - pw / 2, px + pw / 2, py - pl / 2, py + pl / 2, d0, d1, M["chrome"], 0.0004)
    tag_new("Slide_Leaf")


def build_surme(p, a, d, M):
    g = dict(p["geometry"]["surme"])
    Wd, H = d["outer"]["width"], d["outer"]["height"]
    st, ft, ff, fb = g["threshold"], g["frameDepth"], g["frameFace"], g["frameBottom"]
    sf, sd, gg, ov, r = g["sashFace"], g["sashDepth"], g["panelGap"], g["overlap"], g["edgeRadius"]
    fa = ft / 2
    F = (-Wd / 2, Wd / 2, st, H)
    FI = inset(F, ff, ff, ff, fb)
    ring_d("frame", F, FI, -fa, fa, M["FV"], M["FH"], r)
    box_d("threshold", -Wd / 2, Wd / 2, 0.0, st, -fa, fa, M["track"], 0.002)
    for k, dc in enumerate((-g["trackOffset"], g["trackOffset"])):  # the two tracks (front and rear)
        box_d(f"rib{k}", FI[0], FI[1], FI[2], FI[2] + g["ribHeight"], dc - g["ribWidth"] / 2, dc + g["ribWidth"] / 2, M["track"], 0.0008)
    yb, yt = FI[2] + g["ribHeight"], FI[3] - 0.004
    wi = FI[1] - FI[0]
    pw = Wd / 2 - 2 * ff - 2 * gg  # the moving panel: its travel to the left jamb is exactly outer.width / 2 (spec 2.1, 9.9)
    pwf = Wd / 2 + ov  # the fixed panel is wider by the meeting overlap
    assert abs((wi - 2 * gg - pw) - Wd / 2) < 1e-9 and abs(pw + pwf - (wi - 2 * gg) - ov) < 1e-9

    def sash(name, S, c, mv, mh, tag):
        d_front, d_back = c + sd / 2, c - sd / 2
        SI = inset(S, sf, sf, sf, sf)
        ring_d(name, S, SI, d_back, d_front, mv, mh, r)
        W.light_zone(g, SI, "glass", c, d_front - 0.001, d_back + 0.001, M, tag)

    sash("sashF", (FI[0] + gg, FI[0] + gg + pwf, yb, yt), -g["trackOffset"], M["SV"], M["SH"], "F")
    tag_new("Body")
    Sm = (FI[1] - gg - pw, FI[1] - gg, yb, yt)
    c = g["trackOffset"]
    sash("sashM", Sm, c, M["SV"], M["SH"], "M")
    box_d("brush", Sm[0], Sm[0] + 0.012, yb + 0.02, yt - 0.02, -0.005, 0.005, M["gasket"], 0.0004)
    hx = Sm[0] + sf / 2
    hy, hp = g["handleHeight"], g["handlePlate"]
    d_front = c + sd / 2
    box_d("handlePlate", hx - 0.015, hx + 0.015, hy - hp / 2, hy + hp / 2, d_front, d_front + 0.008, M["handle"], 0.002)
    box_d("handleGrip", hx - 0.01, hx + 0.01, hy - hp / 2 + 0.02, hy + hp / 2 - 0.02, d_front + 0.008, d_front + g["handleProud"], M["handle"], 0.004)
    tag_new("Slide_Panel")


def build_product(p, a, d, M):
    {"barn": build_barn, "cep": build_cep, "surme": build_surme}[a["type"]](p, a, d, M)


# ---- merge / split by group -----------------------------------------------------------------------------


def merge_by_material_with_groups(order):
    """One object per material across ALL groups, every face tagged (int layer `grp`) with its group index, so a wood material that two groups share is
    baked once and the two nodes use the same texture. Objects keep world coordinates."""
    bmesh, bpy = C.bmesh, _bpy()
    buckets = {}
    for ob in C.products():
        buckets.setdefault(ob.data.materials[0].name, []).append(ob)
    merged = {}
    for name in sorted(buckets):
        bm = bmesh.new()
        layer = bm.faces.layers.int.new("grp")
        mat = buckets[name][0].data.materials[0]
        for ob in buckets[name]:
            n0 = len(bm.faces)
            bm.from_mesh(ob.data)
            bm.faces.ensure_lookup_table()
            gi = order.index(ob["grp"])
            for f in bm.faces[n0:]:
                f[layer] = gi
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat)
        for ob in buckets[name]:
            bpy.data.objects.remove(ob, do_unlink=True)
        new = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(new)
        new["product"] = True
        merged[name] = new
    for me in [m for m in bpy.data.meshes if m.users == 0]:
        bpy.data.meshes.remove(me)
    return merged


def split_groups(ob, order, mat_name):
    """Split a merged object back into one object per group (keeps UVs); returns {group: object}. The `grp` layer is dropped (not exported)."""
    bmesh, bpy = C.bmesh, _bpy()
    bm0 = bmesh.new()
    bm0.from_mesh(ob.data)
    present = sorted({f[bm0.faces.layers.int.get("grp")] for f in bm0.faces})
    bm0.free()
    out = {}
    mat = ob.data.materials[0]
    for gi in present:
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        layer = bm.faces.layers.int.get("grp")
        kill = [f for f in bm.faces if f[layer] != gi]
        if kill:
            bmesh.ops.delete(bm, geom=kill, context="FACES")
        bm.faces.layers.int.remove(layer)
        me = bpy.data.meshes.new(f"{order[gi]}_{mat_name}")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat)
        new = bpy.data.objects.new(f"{order[gi]}__{mat_name}", me)
        bpy.context.scene.collection.objects.link(new)
        new["product"] = True
        new["grp"] = order[gi]
        new["mat"] = mat_name
        out[order[gi]] = new
    bpy.data.objects.remove(ob, do_unlink=True)
    for me in [m for m in bpy.data.meshes if m.users == 0]:
        bpy.data.meshes.remove(me)
    return out


# ---- GLB facts (node aware) ---------------------------------------------------------------------------------


def scene_stats(data):
    """Facts of a g1b GLB: per-node bounds (translation-aware, no rotation/scale allowed), union bounds, triangles, materials per node."""
    doc, _ = C.parse_glb(data)
    nodes = {}
    for node in doc.get("nodes", []):
        if any(k in node for k in ("matrix", "rotation", "scale")):
            raise ValueError("node carries a matrix, rotation or scale")
        if "mesh" not in node:
            continue
        tx = node.get("translation", [0.0, 0.0, 0.0])
        lo, hi, tris, mats = [1e9] * 3, [-1e9] * 3, 0, []
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            acc = doc["accessors"][prim["attributes"]["POSITION"]]
            for i in range(3):
                lo[i] = min(lo[i], acc["min"][i] + tx[i])
                hi[i] = max(hi[i], acc["max"][i] + tx[i])
            tris += doc["accessors"][prim["indices"]]["count"] // 3
            mats.append(doc["materials"][prim["material"]]["name"])
        nodes[node["name"]] = {"min": [round(v, 6) for v in lo], "max": [round(v, 6) for v in hi], "triangles": tris, "materials": sorted(mats), "translation": [round(v, 6) for v in tx]}
    lo = [min(n["min"][i] for n in nodes.values()) for i in range(3)]
    hi = [max(n["max"][i] for n in nodes.values()) for i in range(3)]
    mats_all = sorted({m["name"] for m in doc.get("materials", [])})
    images = doc.get("images", [])
    return {
        "nodes": nodes,
        "min": [round(v, 6) for v in lo],
        "max": [round(v, 6) for v in hi],
        "triangles": sum(n["triangles"] for n in nodes.values()),
        "materials": mats_all,
        "primitiveMaterials": sorted({m for n in nodes.values() for m in n["materials"]}),
        "extensionsUsed": sorted(doc.get("extensionsUsed", [])),
        "images": len(images),
        "externalImages": len([i for i in images if "uri" in i]),
    }


def measure_slide(p, a, d, stats):
    """The measured travel of the moving group(s): how far toward -x the open leaf moves until it stands where the mode puts it (spec 2.1, 9.9), from the
    GLB's own node bounds. The formula (`slide_travel`) must agree within 5 mm, or the asset is refused."""
    mode = d["mode"]
    slide_names = [n for n in stats["nodes"] if n.startswith("Slide_")]
    if not slide_names:
        raise SystemExit(f"gen_sliding: {a['assetId']}: no Slide_* node in the GLB")
    lo = [min(stats["nodes"][n]["min"][i] for n in slide_names) for i in range(3)]
    hi = [max(stats["nodes"][n]["max"][i] for n in slide_names) for i in range(3)]
    outer_w = stats["max"][0] - stats["min"][0]
    hole_w = d["hole"]["width"]
    if mode == "SURFACE":  # the open leaf's right edge stands at the hole's left edge
        travel = hi[0] + hole_w / 2
        stop_x = -hole_w / 2
    elif mode == "POCKET":  # the pull edge stays POCKET_PULL_KEEP inside the hole
        travel = hi[0] + outer_w / 2 - p["slide"]["pocketPullKeep"]
        stop_x = -outer_w / 2 + p["slide"]["pocketPullKeep"]
    else:  # the open panel stops at the frame's left inner edge (panel gap included)
        g = p["geometry"]["surme"]
        inner_left = -outer_w / 2 + g["frameFace"] + g["panelGap"]
        travel = lo[0] - inner_left
        stop_x = None
    formula = slide_travel(mode, outer_w, hole_w)
    if abs(travel - formula) > p["slide"]["travelToleranceM"]:
        raise SystemExit(f"gen_sliding: {a['assetId']}: measured travel {travel:.4f} differs from the formula {formula:.4f} by more than 5 mm")
    return {
        "mode": mode,
        "stackHint": STACK_HINT,
        "nodes": {n: {"min": stats["nodes"][n]["min"], "max": stats["nodes"][n]["max"]} for n in slide_names},
        "travel": round(travel, 4),
        "travelFormula": round(formula, 4),
        "openMin": [round(lo[0] - travel, 4), lo[1], lo[2]],
        "openMax": [round(hi[0] - travel, 4), hi[1], hi[2]],
        "openStopX": None if stop_x is None else round(stop_x, 4),
    }


# ---- render scenes (non-product objects) -------------------------------------------------------------------


def _rail_dummy(p, d):
    """The engine's barn rail as non-product boxes (render only)."""
    t = p["slidingTrack"]
    rgb = [_srgb_to_linear(int(t["color"][i : i + 2], 16)) for i in (1, 3, 5)]
    mat = C.factor_mat("rail_r", tuple(rgb), t["roughness"], 0.6)
    for name, (cx, cy, cz), (sx, sy, sz) in rail_boxes(t, d["hole"]["width"], d["outer"]["width"], d["outer"]["height"], d["slideDepth"]):
        C.box(name, (cx, -cz, cy), (sx, sz, sy), mat, 0, product=False)


def _wall(prefix, mat, x_lo, x_hi, h_lo, h_hi, hole, t):
    W._wall_pieces(prefix, mat, x_lo, x_hi, h_lo, h_hi, hole, t)


def view_extent(p, d):
    """x range of the closed and the open model plus margin (the studio and the room cameras frame it)."""
    Wd, Cd = d["outer"]["width"], d["hole"]["width"]
    if d["mode"] == "SURFACE":
        return -(Cd / 2 + Wd + SLIDE_RUN_MARGIN) - 0.3, Wd / 2 + SLIDE_RUN_MARGIN + 0.3
    return -Wd / 2 - 0.45, Wd / 2 + 0.45


def render_studio(p, a, d, seed, samples, path, view):
    t_wall = p["slide"]["pocketWallThickness"] if d["mode"] == "POCKET" else p["slide"]["referenceWallThickness"]
    x_lo, x_hi = view_extent(p, d)
    Hh = d["outer"]["height"] + (SURFACE_RAIL_TOP if d["mode"] == "SURFACE" else 0.0)
    m = 0.35
    hole = (-d["hole"]["width"] / 2, d["hole"]["width"] / 2, 0.0, d["hole"]["height"])
    wallm = C.factor_mat("studio_wall", (0.34, 0.35, 0.37), 0.85)
    floor = C.factor_mat("studio_floor", (0.22, 0.22, 0.23), 0.6)
    _wall("wall", wallm, x_lo - m, x_hi + m, 0.0, Hh + m, hole, t_wall)  # a door stands on the floor: the wall and the floor meet at y = 0
    cx = (x_lo + x_hi) / 2
    C.box("floor", (cx, 1.5, -0.05), (x_hi - x_lo + 7, 8, 0.1), floor, 0, product=False)
    em, nt, out = C.newmat("card")
    e = C.N(nt, "ShaderNodeEmission")
    e.inputs["Color"].default_value = (0.82, 0.9, 1.0, 1)
    e.inputs["Strength"].default_value = 4.0
    C.finish(nt, out, e.outputs[0])
    C.box("card", (cx, 2.6, Hh / 2), (x_hi - x_lo + 12.0, 0.02, Hh + 12.0), em, 0, product=False)
    if d["mode"] == "SURFACE":
        _rail_dummy(p, d)
    C.world((0.78, 0.78, 0.80), 0.7)
    C.add_area("key", (cx - 1.9, -2.6, Hh + 1.2), (cx, 0, Hh / 2), 2.2, 260, (1.0, 0.95, 0.88))
    C.add_area("fill", (cx + 2.2, -2.8, Hh * 0.6), (cx, 0, Hh / 2), 2.8, 90, (0.92, 0.95, 1.0))
    dist = max(x_hi - x_lo, Hh) * 1.45 + 0.5
    if view == "studio-3q":
        a_ = math.radians(38)
        loc = (cx + math.sin(a_) * dist, -math.cos(a_) * dist, Hh * 0.5 + 0.35)
    else:
        loc = (cx, -dist, Hh * 0.5)
    C.camera(loc, (cx, 0.0, Hh * 0.5), 38)
    C.setup_render(p["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def render_room_interior(p, a, d, seed, samples, path):
    """Barn / pocket: a room with the wall, a lit corridor behind it (the doors of a home are interior doors)."""
    ceil, half = 2.6, 2.6
    t_wall = p["slide"]["pocketWallThickness"] if d["mode"] == "POCKET" else p["slide"]["referenceWallThickness"]
    plaster = C.plaster_mat()
    skirt = C.factor_mat("skirt_r", (0.82, 0.82, 0.80), 0.4)
    C.box("floor", (0, -1.4, -0.05), (5.4, 7.2, 0.1), C.parquet_mat(), 0, product=False)
    C.box("ceiling", (0, -1.4, ceil + 0.05), (5.4, 7.2, 0.1), plaster, 0, product=False)
    for sx in (-1, 1):
        C.box(f"wall_side{sx}", (sx * (half + 0.05), -1.4, ceil / 2), (0.1, 7.2, ceil), plaster, 0, product=False)
    C.box("wall_front", (0, -5.05, ceil / 2), (5.4, 0.1, ceil), plaster, 0, product=False)
    C.box("cor_back", (0, 2.25, ceil / 2), (5.4, 0.1, ceil), plaster, 0, product=False)
    hole = (-d["hole"]["width"] / 2, d["hole"]["width"] / 2, 0.0, d["hole"]["height"])
    _wall("wall", plaster, -half, half, 0.0, ceil, hole, t_wall)
    for i, (xa, xb) in enumerate(((-half, hole[0]), (hole[1], half))):
        C.box(f"skirt{i}", ((xa + xb) / 2, -(t_wall / 2 + 0.008), 0.05), (xb - xa, 0.016, 0.10), skirt, 0.002, product=False)
    if d["mode"] == "SURFACE":
        _rail_dummy(p, d)
    C.world((0.65, 0.78, 1.0), 0.25)
    C.add_area("key", (-2.45, -1.35, 1.9), (0.1, -0.05, 1.0), 2.0, 300, (1.0, 0.92, 0.82))
    C.add_area("fill", (1.8, -3.65, 2.2), (0, -0.05, 1.0), 3.5, 70, (0.9, 0.95, 1.0))
    C.add_area("corridor", (0.0, 1.4, 1.7), (0, -0.5, 1.2), 1.8, 140, (1.0, 0.97, 0.92))
    if d["mode"] == "SURFACE":
        C.camera((-0.2, -3.5, 1.45), (-0.4, 0.0, 1.1), 32)
    else:
        C.camera((0.5, -3.2, 1.45), (0.0, 0.0, 1.05), 34)
    C.setup_render(p["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def render_room(p, a, d, seed, samples, path):
    if d["mode"] == "IN_FRAME":  # the g2a balcony scene: sky, sun, parquet
        hole = (-d["hole"]["width"] / 2, d["hole"]["width"] / 2, 0.0, d["hole"]["height"])
        W.render_room(p, {"width": d["outer"]["width"], "kind": "balcony"}, hole, 0.0, seed, samples, path)
    else:
        render_room_interior(p, a, d, seed, samples, path)


# ---- generation -------------------------------------------------------------------------------------------


def generate_asset(params, asset, directory, image_digest, params_sha, script_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    aid = asset["assetId"]
    d = derived(params, asset)
    order = list(GROUP_ORDER[asset["type"]])
    seed = C.seed_of(aid)
    C.reset()
    C.configure_cycles(params["render"], seed, 1)
    anchor = bpy.data.objects.new("door_anchor", None)
    bpy.context.scene.collection.objects.link(anchor)
    M = make_materials(params, asset, anchor, seed % 997)
    build_product(params, asset, d, M)
    merged = merge_by_material_with_groups(order)
    textures, bake_info = {}, {}
    tex_dir = os.path.join(directory, "_tex")
    pieces = {g: [] for g in order}  # group -> [object], in sorted material order
    for key in sorted(merged):
        ob = merged[key]
        mat = ob.data.materials[0]
        if key.endswith("__proc"):
            final = key[: -len("__proc")]
            ob.name = final
            tex, info = C.bake_wood(ob, mat, params["bake"]["densityPxPerM"], params["bake"], params["bake"]["jpegQuality"], tex_dir, params["bake"]["reliefM"])
            textures[final] = tex
            bake_info[final] = info
            place = C.factor_mat(final, (1, 1, 1), 1.0)
            holder = place.node_tree.nodes.new("ShaderNodeTexImage")  # makes the exporter write TEXCOORD_0; patch_glb strips its image
            holder.image = bpy.data.images.new("holder", 4, 4)
            for n in place.node_tree.nodes:
                if n.type == "BSDF_PRINCIPLED":
                    place.node_tree.links.new(holder.outputs["Color"], n.inputs["Base Color"])
            ob.data.materials[0] = place
            name = final
        else:
            name = key
        for grp, piece in split_groups(ob, order, name).items():
            pieces[grp].append(piece)
    export_objs = [W.join_copies(pieces[grp], grp) for grp in order]
    tris = C.tri_count(export_objs)
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(export_objs, raw_glb)
    for ob in export_objs:
        bpy.data.objects.remove(ob, do_unlink=True)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    gv = params["glass"]["frosted" if asset["look"] == "camli" and asset["type"] == "barn" else "clear"]
    glb = C.patch_glb(raw, textures, {"thickness": gv["thickness"], "attenuationDistance": gv["attenuationDistance"], "attenuationColor": gv["attenuationColor"]},
                      GENERATOR_TAG)
    glb_path = os.path.join(directory, f"{aid}.glb")
    W.write_exclusive(glb_path, glb)
    stats = scene_stats(glb)
    slide = measure_slide(params, asset, d, stats)
    outputs_names = [f"{aid}.glb"]
    if do_render:
        rendermat = {}
        for grp in order:
            for ob in pieces[grp]:
                name = ob["mat"]
                if name in textures:
                    if name not in rendermat:
                        rendermat[name] = C.textured_render_mat(name + "_r", tex_dir, name)
                    ob.data.materials[0] = rendermat[name]
                if name.startswith("Glass") and asset["type"] == "surme":
                    ob.visible_shadow = False  # render only: the sun reaches the room through the panes
        s = samples if samples else params["render"]["samples"]
        files = {"studio": "studio.webp", "studio-3q": "studio-3q.webp", "studio-open": "studio-open.webp", "room": "room.webp", "room-open": "room-open.webp"}

        def set_open(open_):
            for grp in order:
                if grp.startswith("Slide_"):
                    for ob in pieces[grp]:
                        ob.location.x = -slide["travel"] if open_ else 0.0

        for view in RENDER_VIEWS:
            set_open(view.endswith("open"))
            path = os.path.join(directory, files[view])
            if view.startswith("studio"):
                render_studio(params, asset, d, seed, s, path, view)
            else:
                render_room(params, asset, d, seed, s, path)
            outputs_names.append(files[view])
        set_open(False)
    if os.path.isdir(tex_dir):
        for f in os.listdir(tex_dir):
            os.remove(os.path.join(tex_dir, f))
        os.rmdir(tex_dir)
    outputs = []
    for name in outputs_names:
        with open(os.path.join(directory, name), "rb") as fh:
            data = fh.read()
        outputs.append({"path": name, "sha256": C.sha256_bytes(data), "bytes": len(data)})
    size = [round(stats["max"][i] - stats["min"][i], 4) for i in range(3)]
    receipt = {
        "assetId": aid,
        "type": asset["type"],
        "look": asset["look"],
        "slideMode": d["mode"],
        "operation": "SLIDING",
        "category": "kapi",
        "stackHint": STACK_HINT,
        "slideDepth": round(max(0.01, stats["max"][2] - params["slide"]["referenceWallThickness"] / 2), 4),
        "priceTry": asset["priceTry"],
        "paramsSha256": params_sha,
        "scriptSha256": script_sha,
        "blender": version,
        "imageDigest": image_digest or "local-dry-run",
        "dryRun": bool(dry_run),
        "seed": seed,
        "outputs": outputs,
        "measured": {
            "outer": {"width": size[0], "height": size[1], "depth": size[2]},
            "nominal": d["hole"],
            "clear": d["hole"],
            "min": stats["min"],
            "max": stats["max"],
            "triangles": stats["triangles"],
            "primitiveMaterials": stats["primitiveMaterials"],
            "glassMeshes": [m for m in stats["primitiveMaterials"] if m.startswith("Glass")],
            "extensionsUsed": stats["extensionsUsed"],
            "bake": bake_info,
            "nodes": {n: {"min": v["min"], "max": v["max"], "triangles": v["triangles"], "materials": v["materials"]} for n, v in stats["nodes"].items()},
            "slide": slide,
        },
    }
    W.write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris
