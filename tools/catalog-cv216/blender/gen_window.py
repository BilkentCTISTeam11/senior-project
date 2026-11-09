"""CV2-16g2a window and balcony-door generator (set `cv216-16g-g2a`). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Driven by `gen_opening.py` (same CLI, same receipts): when the params file says `"set": "cv216-16g-g2a"` its `validate_params` and
`generate_asset` are this module's. Door (g1a) and curtain (g3a) code paths are not touched.

Per asset, in `<out>/<assetId>/`:

    <assetId>.glb   glTF Y-up, metres, +Z toward the room, origin opening-bottom-centre, z = 0 at the wall centre (engine wall 0.10)
    studio.webp     studio front view      studio-3q.webp  studio three-quarter view      room.webp  the window in a room with daylight
    receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, dryRun, outputs[...], measured}

Model (PVC, 70 mm 5-chamber look, double glazing 4+16+4), rev 2 of the spec (section 8 overrides 2-5):

* NO sideways denizlik overhang: outer width = frame width = nominal. The inner denizlik (`Sill`, marble look, 2 cm) and the outer drip (the `Hinge`
  hardware material, coloured per frame colour, which also covers the hinges and the balcony threshold) project only in z (inner to +0.08, outer to -0.08). Outer height = frame height + 0.02 (the sill slab, so min y = 0).
* Frame 70 mm deep centred on the wall centre, visible face 6 cm (incl. a 4 mm grey gasket line), sash face 7.5 cm sitting 1 cm proud of the frame,
  glazing beads, 2 mm rounded edges, grey gasket lines, drainage caps, hinge covers on the left, handle on the right (seen from the room).
* Glazing: two 4 mm clear panes that share ONE `Glass` material (one primitive, two slabs 16 mm apart) and a 16 mm grey `Spacer` frame between them.
  Only `Glass` starts with `Glass`. The GLB is one node / one mesh with one primitive per material; no material name carries a Blender `.001` suffix.
* Foil colours (antrasit, altin-mese) are baked textures (the g1a oak bake): vertical members grain along Z (`Frame`, `Sash`), horizontal members the twin
  `FrameH` / `SashH`, the balcony's lower panel `Panel`. Beyaz is factor materials only.
* Balcony door: SINGLE_LEAF sash with a mid rail, an opaque `Panel` below (top of the panel zone 42 cm) and glass above, a 2 cm threshold, no denizlik.
"""

from __future__ import annotations

import json
import math
import os
import re

import sys

SCRIPT_NAME = "gen_window.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)

SET_ID = "cv216-16g-g2a"
BLENDER_VERSION = "4.2.3"
GENERATOR_TAG = "Renoda gen_window.py (CV2-16g2a)"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
KINDS = ("window", "balcony")
OPERATIONS = ("FIXED", "TILT_TURN", "DOUBLE_LEAF", "SINGLE_LEAF")
COLOURS = ("beyaz", "antrasit", "altin-mese")
TYPE_SIZES_CM = {
    "sabit": [(60, 120), (90, 120), (120, 120)],
    "vasistas": [(60, 120), (90, 120), (90, 140)],
    "cift-kanat": [(120, 120), (150, 140), (180, 140)],
    "balkon": [(80, 220), (90, 220)],
}
MAX_TRIANGLES = {"window": 15000, "balcony": 20000}
MAX_BYTES = 5 * 1024 * 1024
# every material of a g2a GLB (the foil colours add the H twins and a baked Panel); only the two panes start with Glass
GLASS_NAMES = ("Glass",)  # ONE shared material for both panes (one primitive); the panes are two slabs of it
BASE_MATERIALS = ("Frame", "Sash", "Bead", "Spacer", "Gasket", "Sill", "Handle", "Hinge", "Panel")
WOOD_TWINS = ("FrameH", "SashH")


class ParamsError(ValueError):
    pass


# ------------------------------------------------------------------------------------ params (pure)


def _keys(obj, expected, where):
    if not isinstance(obj, dict):
        raise ParamsError(f"{where}: object expected")
    if sorted(obj) != sorted(expected):
        raise ParamsError(f"{where}: keys must be exactly {sorted(expected)}, got {sorted(obj)}")


def _num(v, where, lo, hi):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise ParamsError(f"{where}: number in [{lo}, {hi}] expected")


def _int(v, where, lo, hi):
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        raise ParamsError(f"{where}: integer in [{lo}, {hi}] expected")


def _rgb(v, where):
    if not isinstance(v, list) or len(v) != 3:
        raise ParamsError(f"{where}: [r, g, b] expected")
    for i, c in enumerate(v):
        _num(c, f"{where}[{i}]", 0, 1)


def _factor(m, where):
    _keys(m, ["color", "roughness", "metallic"], where)
    _rgb(m["color"], f"{where}.color")
    _num(m["roughness"], f"{where}.roughness", 0, 1)
    _num(m["metallic"], f"{where}.metallic", 0, 1)


def asset_id_of(a):
    slug = {"sabit": "pencere-sabit", "vasistas": "pencere-vasistas", "cift-kanat": "pencere-cift-kanat", "balkon": "kapi-balkon"}[a["type"]]
    return f"{slug}-{a['colour']}-{int(round(a['width'] * 100))}x{int(round(a['height'] * 100))}"


GEOMETRY_RANGES = (
    ("frameDepth", 0.06, 0.08), ("frameFace", 0.05, 0.07), ("gasketGap", 0.002, 0.006), ("sashFace", 0.06, 0.09),
    ("sashDepth", 0.04, 0.06), ("sashProud", 0.005, 0.015), ("beadFace", 0.01, 0.02), ("glassRebate", 0.006, 0.02),
    ("paneThickness", 0.003, 0.006), ("spacerGap", 0.012, 0.02), ("spacerFace", 0.01, 0.02), ("sillThickness", 0.02, 0.02),
    ("sillInner", 0.06, 0.1), ("dripOuter", 0.06, 0.1), ("edgeRadius", 0.001, 0.004), ("balconyFrameBottom", 0.02, 0.05),
    ("balconyBottomRail", 0.08, 0.14), ("balconyPanelTop", 0.35, 0.5), ("windowSillHeight", 0.9, 0.9), ("handleLength", 0.1, 0.14),
)


def validate_params(p):
    """Validate a g2a params object; every failure, including a wrongly typed value, is a ParamsError (params_invalid)."""
    try:
        return _validate(p)
    except ParamsError:
        raise
    except (TypeError, AttributeError, KeyError, IndexError, ValueError, OverflowError) as error:
        raise ParamsError(f"params: malformed value ({type(error).__name__}: {error})") from error


def _validate(p):
    _keys(p, ["blender", "set", "licence", "render", "bake", "glassVolume", "geometry", "materials", "colours", "types", "assets"], "params")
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
    gv = p["glassVolume"]
    _keys(gv, ["thickness", "attenuationDistance", "attenuationColor", "roughness", "ior"], "glassVolume")
    _num(gv["thickness"], "glassVolume.thickness", 0.001, 0.02)
    _num(gv["attenuationDistance"], "glassVolume.attenuationDistance", 0.01, 100)
    _rgb(gv["attenuationColor"], "glassVolume.attenuationColor")
    _num(gv["roughness"], "glassVolume.roughness", 0, 0.1)
    _num(gv["ior"], "glassVolume.ior", 1.4, 1.6)
    g = p["geometry"]
    _keys(g, [k for k, _, _ in GEOMETRY_RANGES], "geometry")
    for k, lo, hi in GEOMETRY_RANGES:
        _num(g[k], f"geometry.{k}", lo, hi)
    # the engine fits the hole to the outer size: nothing may leave the frame width; z reach stays inside the gate (-0.205, +0.175)
    if g["frameDepth"] / 2 + g["sashProud"] > 0.06:
        raise ParamsError("frame half depth + sash proud must stay <= 0.06")
    m = p["materials"]
    _keys(m, ["gasket", "spacer", "sill"], "materials")
    for k in m:
        _factor(m[k], f"materials.{k}")
    for name, c in p["colours"].items():
        if name not in COLOURS:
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
    if sorted(p["colours"]) != sorted(COLOURS):
        raise ParamsError(f"colours must be exactly {sorted(COLOURS)}")
    _keys(p["types"], list(TYPE_SIZES_CM), "types")
    for tname, t in p["types"].items():
        _keys(t, ["kind", "operation", "category", "sashes", "sizesCm"], f"types.{tname}")
        if t["kind"] not in KINDS or t["operation"] not in OPERATIONS:
            raise ParamsError(f"types.{tname}: kind or operation unknown")
        if (t["kind"], t["category"]) not in (("window", "pencere"), ("balcony", "kapi")):
            raise ParamsError(f"types.{tname}.category must be pencere for a window and kapi for a balcony door")
        if t["sashes"] != {"FIXED": 0, "TILT_TURN": 1, "DOUBLE_LEAF": 2, "SINGLE_LEAF": 1}[t["operation"]]:
            raise ParamsError(f"types.{tname}.sashes does not match the operation")
        if (t["kind"] == "balcony") != (t["operation"] == "SINGLE_LEAF"):
            raise ParamsError(f"types.{tname}: SINGLE_LEAF is the balcony door's operation, windows use the others")
        if [tuple(s) for s in t["sizesCm"]] != TYPE_SIZES_CM[tname]:
            raise ParamsError(f"types.{tname}.sizesCm must be {TYPE_SIZES_CM[tname]}")
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty list expected")
    seen = set()
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "kind", "type", "colour", "width", "height", "hand", "sillHeight", "priceTry"], f"assets[{i}]")
        if not isinstance(a["assetId"], str) or not ID_RE.match(a["assetId"]) or a["assetId"] in seen:
            raise ParamsError(f"assets[{i}].assetId invalid or duplicate")
        seen.add(a["assetId"])
        if a["type"] not in p["types"] or a["colour"] not in p["colours"]:
            raise ParamsError(f"assets[{i}].type or colour unknown")
        t = p["types"][a["type"]]
        if a["kind"] != t["kind"]:
            raise ParamsError(f"assets[{i}].kind must be {t['kind']}")
        if (round(a["width"] * 100), round(a["height"] * 100)) not in TYPE_SIZES_CM[a["type"]]:
            raise ParamsError(f"assets[{i}].width x height is not a size of the type")
        if abs(a["width"] * 100 - round(a["width"] * 100)) > 1e-6 or abs(a["height"] * 100 - round(a["height"] * 100)) > 1e-6:
            raise ParamsError(f"assets[{i}].width / height must be whole centimetres")
        if a["hand"] not in ("L", "R") or (a["kind"] == "window" and a["hand"] != "L"):
            raise ParamsError(f"assets[{i}].hand: windows ship L only, balcony doors L or R")
        want = g["windowSillHeight"] if a["kind"] == "window" else 0
        if a["sillHeight"] != want:
            raise ParamsError(f"assets[{i}].sillHeight must be {want}")
        _int(a["priceTry"], f"assets[{i}].priceTry", 500, 100000)
        if a["priceTry"] % 50:
            raise ParamsError(f"assets[{i}].priceTry must be a multiple of 50")
        if a["assetId"] != asset_id_of(a) + ("" if a["hand"] == "L" else "-r"):
            raise ParamsError(f"assets[{i}].assetId must be {asset_id_of(a)}" + ("" if a["hand"] == "L" else "-r"))
    return p


def material_names(colour_kind, type_name):
    """Material names a g2a GLB carries (pure; the tests compare it with the exported file)."""
    names = {"Frame", "Bead", "Spacer", "Gasket", "Hinge", "Glass"}  # Hinge: hinge covers and the outer drip / threshold
    if type_name != "sabit":
        names |= {"Sash", "Handle"}
    if type_name == "balkon":
        names.add("Panel")
    else:
        names.add("Sill")
    if colour_kind == "wood":
        names.add("FrameH")
        if type_name != "sabit":
            names.add("SashH")
    return sorted(names)


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_opening: run inside Blender (blender -b --factory-startup -P gen_opening.py -- ...)")
    return C.bpy


def inset(r, left, right, top, bottom):
    """Rect (x0, x1, h0, h1) shrunk by the given amounts (negative grows it)."""
    return (r[0] + left, r[1] - right, r[2] + bottom, r[3] - top)


def box_d(name, x0, x1, h0, h1, d0, d1, mat, bevel):
    """Box in (x, height, depth toward the room) coordinates (Blender y = -depth)."""
    return C.box(name, ((x0 + x1) / 2, -(d0 + d1) / 2, (h0 + h1) / 2), (x1 - x0, d1 - d0, h1 - h0), mat, bevel=bevel)


def ring_d(name, outer, inner, d0, d1, mv, mh, bevel):
    """Mitred rectangular ring: vertical members take `mv`, horizontal members `mh`, depth d0..d1 (toward the room)."""
    ox0, ox1, oh0, oh1 = outer
    ix0, ix1, ih0, ih1 = inner
    y0, y1 = -d1, -d0
    C.prism_xz(f"{name}_L", [(ox0, oh0), (ix0, ih0), (ix0, ih1), (ox0, oh1)], y0, y1, mv, bevel)
    C.prism_xz(f"{name}_R", [(ix1, ih0), (ox1, oh0), (ox1, oh1), (ix1, ih1)], y0, y1, mv, bevel)
    C.prism_xz(f"{name}_B", [(ox0, oh0), (ox1, oh0), (ix1, ih0), (ix0, ih0)], y0, y1, mh, bevel)
    C.prism_xz(f"{name}_T", [(ix0, ih1), (ix1, ih1), (ox1, oh1), (ox0, oh1)], y0, y1, mh, bevel)


def make_materials(params, colour, anchor, seed):
    """Source materials. Wood foils are BAKE SOURCES named `<Name>__proc`; everything else is a factor material."""
    c = params["colours"][colour]
    m = params["materials"]
    gv = params["glassVolume"]
    M = {}
    if c["kind"] == "paint":
        for key, name in (("FV", "Frame"), ("SV", "Sash"), ("panel", "Panel")):
            M[key] = C.factor_mat(name, c["color"], c["roughness"])
        M["FH"], M["SH"] = M["FV"], M["SV"]
    else:
        kw = dict(light=tuple(c["light"]) + (1,), dark=tuple(c["dark"]) + (1,), across=c["across"], along=c["along"], rough=tuple(c["roughness"]),
                  pore=c["pore"], ring_contrast=c["ringContrast"])
        arches = [tuple(a) for a in c["arches"]]
        for k, (key, name, grain, off) in enumerate((("FV", "Frame", "Z", 0), ("FH", "FrameH", "X", 0), ("SV", "Sash", "Z", 1), ("SH", "SashH", "X", 1),
                                                     ("panel", "Panel", "X", 2))):
            M[key] = C.wood_proc_mat(f"{name}__proc", anchor, grain=grain, arches=arches if grain == "Z" else [], knots=[], seed=seed + off, **kw)
    M["bead"] = C.factor_mat("Bead", c["bead"], 0.4)
    for key, name in (("gasket", "Gasket"), ("spacer", "Spacer"), ("sill", "Sill")):
        f = m[key]
        M[key] = C.factor_mat(name, f["color"], f["roughness"], f["metallic"])
    for key, name in (("handle", "Handle"), ("hinge", "Hinge")):
        f = c[key]
        M[key] = C.factor_mat(name, f["color"], f["roughness"], f["metallic"])
    clear = (0.98, 1.0, 0.99)
    M["glass"] = C.factor_mat("Glass", clear, gv["roughness"], 0.0, 1.0, gv["ior"])
    return M


def light_zone(g, rect, kind, c, d_front, d_back, M, tag):
    """One glazed (kind glass) or opaque (kind panel) zone held by beads: `rect` is the visible opening, the pane or panel reaches `glassRebate`
    into the surrounding member, beads on both faces of the package at depth centre `c`, front/back limits `d_front`/`d_back`."""
    r, reb, pt, bf = g["edgeRadius"], g["glassRebate"], g["paneThickness"], g["beadFace"]
    half = g["spacerGap"] / 2
    G = inset(rect, -reb, -reb, -reb, -reb)
    if kind == "glass":
        box_d(f"paneO{tag}", G[0], G[1], G[2], G[3], c - half - pt, c - half, M["glass"], 0)
        box_d(f"paneI{tag}", G[0], G[1], G[2], G[3], c + half, c + half + pt, M["glass"], 0)
        ring_d(f"spacer{tag}", G, inset(G, g["spacerFace"], g["spacerFace"], g["spacerFace"], g["spacerFace"]), c - half, c + half, M["spacer"], M["spacer"], 0.0007)
        # thin seal line on the room pane next to the bead
        ring_d(f"seal{tag}", inset(rect, bf, bf, bf, bf), inset(rect, bf + 0.003, bf + 0.003, bf + 0.003, bf + 0.003), c + half + pt, c + half + pt + 0.003,
               M["gasket"], M["gasket"], 0.0004)
    else:
        box_d(f"panel{tag}", G[0], G[1], G[2], G[3], c - half - pt, c + half + pt, M["panel"], 0.0015)
    inner = inset(rect, bf, bf, bf, bf)
    ring_d(f"beadF{tag}", rect, inner, c + half + pt, d_front, M["bead"], M["bead"], 0.0008)
    ring_d(f"beadB{tag}", rect, inner, d_back, c - half - pt, M["bead"], M["bead"], 0.0008)


def hinge_cover(name, side, S, hz, d_sash_front, d_frame_front, g, M):
    """Hinge on the sash edge `side` ('L' x0 / 'R' x1): barrel on the sash face, a cover plate on the sash and one on the frame."""
    gg = g["gasketGap"]
    sg = 1.0 if side == "L" else -1.0  # direction from the sash edge into the sash
    xe = S[0] if side == "L" else S[1]
    ht = 0.09
    C.cyl(f"{name}barrel", (xe + sg * 0.005, -(d_sash_front + 0.003), hz), 0.0055, ht, "z", M["hinge"], seg=12)
    lo, hi = sorted((xe + sg * 0.008, xe + sg * 0.03))
    box_d(f"{name}plateS", lo, hi, hz - ht / 2, hz + ht / 2, d_sash_front, d_sash_front + 0.004, M["hinge"], 0.0008)
    lo, hi = sorted((xe - sg * (gg + 0.004), xe - sg * (gg + 0.026)))
    box_d(f"{name}plateF", lo, hi, hz - ht / 2, hz + ht / 2, d_frame_front, d_frame_front + 0.004, M["hinge"], 0.0008)


def handle_at(name, x, hz, d_front, g, M):
    """Tilt-turn handle: rosette, neck and a lever pointing down (closed position)."""
    ln = g["handleLength"]
    C.cyl(f"{name}rosette", (x, -(d_front + 0.003), hz + 0.0), 0.0135, 0.006, "y", M["handle"], seg=24, bevel=0.0012)
    C.cyl(f"{name}neck", (x, -(d_front + 0.016), hz), 0.0085, 0.02, "y", M["handle"], seg=16)
    C.cyl(f"{name}hub", (x, -(d_front + 0.030), hz), 0.0115, 0.012, "y", M["handle"], seg=20, bevel=0.0015)
    box_d(f"{name}lever", x - 0.0105, x + 0.0105, hz - ln + 0.008, hz + 0.008, d_front + 0.026, d_front + 0.04, M["handle"], 0.0045)
    C.sphere(f"{name}tip", (x, -(d_front + 0.033), hz - ln + 0.006), 0.0105, M["handle"], seg=12, rings=6, scale=(1.0, 0.7, 1.0))


def build_product(g, asset, tdef, M):
    """Build the whole product in wall-centre coordinates (x, height, depth) and return the nominal size."""
    W, H = asset["width"], asset["height"]
    kind, op = tdef["kind"], tdef["operation"]
    balc = kind == "balcony"
    st, ft = g["sillThickness"], g["frameDepth"]
    ff, gg, sf, bf = g["frameFace"], g["gasketGap"], g["sashFace"], g["beadFace"]
    fb = g["balconyFrameBottom"] if balc else ff
    sb = g["balconyBottomRail"] if balc else sf
    r = g["edgeRadius"]
    fa = ft / 2
    F = (-W / 2, W / 2, st, st + H)
    FI = inset(F, ff, ff, ff, fb)
    ring_d("frame", F, FI, -fa, fa, M["FV"], M["FH"], r)
    # denizlik (window) or threshold (balcony door): the only things under the frame, so min y = 0
    if balc:
        box_d("threshold", -W / 2, W / 2, 0.0, st, -fa, fa, M["hinge"], 0.002)
    else:
        box_d("sillIn", -W / 2, W / 2, 0.0, st, -fa, g["sillInner"], M["sill"], 0.002)
        box_d("dripPlate", -W / 2, W / 2, st - 0.01, st, -g["dripOuter"], -fa, M["hinge"], 0.001)
        box_d("dripLip", -W / 2, W / 2, 0.0, st, -g["dripOuter"], -g["dripOuter"] + 0.01, M["hinge"], 0.001)
        for sx in (-0.3, 0.3):  # drainage slot caps on the outer bottom frame
            box_d(f"cap{sx}", sx * W - 0.025, sx * W + 0.025, st + 0.012, st + 0.024, -fa - 0.003, -fa, M["gasket"], 0.001)
    if op == "FIXED":
        light_zone(g, FI, "glass", 0.0, fa - 0.001, -fa + 0.001, M, "")
        return {"width": W, "height": H}
    # sash types: lip behind the sash, seal ring between frame and sash
    ring_d("lip", FI, inset(FI, 0.012, 0.012, 0.012, 0.012), -fa, -0.005, M["FV"], M["FH"], r * 0.5)
    S0 = inset(FI, gg, gg, gg, gg)
    ring_d("fseal", FI, S0, 0.012, fa - 0.001, M["gasket"], M["gasket"], 0.0007)
    d_front = fa + g["sashProud"]
    d_back = d_front - g["sashDepth"]
    c = (d_front + d_back) / 2
    if op == "DOUBLE_LEAF":
        hg = 0.002
        sashes = [{"rect": (S0[0], -hg, S0[2], S0[3]), "hinge": "L", "handle": False}, {"rect": (hg, S0[1], S0[2], S0[3]), "hinge": "R", "handle": True}]
        box_d("cseal", -hg, hg, S0[2], S0[3], 0.0, d_front - 0.005, M["gasket"], 0)
    else:
        sashes = [{"rect": S0, "hinge": "L", "handle": True}]
    for k, sh in enumerate(sashes):
        S = sh["rect"]
        SI = inset(S, sf, sf, sf, sb)
        ring_d(f"sash{k}", S, SI, d_back, d_front, M["SV"], M["SH"], r)
        if balc:
            top_panel = g["balconyPanelTop"] + 0.0
            mid = (st + top_panel - 0.075, st + top_panel)
            box_d(f"mid{k}", SI[0] - 0.002, SI[1] + 0.002, mid[0], mid[1], d_back, d_front, M["SH"], r)
            light_zone(g, (SI[0], SI[1], SI[2], mid[0]), "panel", c, d_front - 0.001, d_back + 0.001, M, f"P{k}")
            light_zone(g, (SI[0], SI[1], mid[1], SI[3]), "glass", c, d_front - 0.001, d_back + 0.001, M, f"G{k}")
            hz = [S[2] + 0.30, (S[2] + S[3]) / 2, S[3] - 0.30]
            hh = 1.05
        else:
            light_zone(g, SI, "glass", c, d_front - 0.001, d_back + 0.001, M, f"G{k}")
            hz = [S[2] + 0.17, S[3] - 0.17]
            hh = (S[2] + S[3]) / 2
        for j, z in enumerate(hz):
            hinge_cover(f"hinge{k}{j}", sh["hinge"], S, z, d_front, fa, g, M)
        if sh["handle"]:
            hx = S[1] - sf / 2 if sh["hinge"] == "L" else S[0] + sf / 2
            handle_at(f"handle{k}", hx, hh, d_front, g, M)
    return {"width": W, "height": H}


# ---- render scenes (non-product objects) -----------------------------------------------------------------


def _wall_pieces(prefix, mat, x_lo, x_hi, h_lo, h_hi, hole, t=0.1):
    """Wall plane (depth -t/2..t/2) with a rectangular hole (x0, x1, h0, h1). Blender y = -depth."""
    hx0, hx1, hh0, hh1 = hole
    pieces = [(x_lo, hx0, h_lo, h_hi), (hx1, x_hi, h_lo, h_hi), (hx0, hx1, h_lo, hh0), (hx0, hx1, hh1, h_hi)]
    for k, (x0, x1, h0, h1) in enumerate(pieces):
        if x1 - x0 > 1e-6 and h1 - h0 > 1e-6:
            C.box(f"{prefix}{k}", ((x0 + x1) / 2, 0.0, (h0 + h1) / 2), (x1 - x0, t, h1 - h0), mat, 0, product=False)


def render_room(params, asset, hole, sill, seed, samples, path):
    ceil, half = 2.6, 2.6
    plaster = C.plaster_mat()
    trim = C.factor_mat("skirt_r", (0.82, 0.82, 0.80), 0.4)
    C.box("floor", (0, -2.6, -0.05), (5.4, 6.0, 0.1), C.parquet_mat(), 0, product=False)
    C.box("ceiling", (0, -2.6, ceil + 0.05), (5.4, 6.0, 0.1), plaster, 0, product=False)
    C.box("wall_l", (-half - 0.05, -2.6, ceil / 2), (0.1, 6.0, ceil), plaster, 0, product=False)
    C.box("wall_r", (half + 0.05, -2.6, ceil / 2), (0.1, 6.0, ceil), plaster, 0, product=False)
    C.box("wall_back", (0, -5.65, ceil / 2), (5.4, 0.1, ceil), plaster, 0, product=False)
    _wall_pieces("wall", plaster, -half, half, 0.0, ceil, hole)
    for i, (xa, xb) in enumerate(((-half, hole[0]), (hole[1], half))):
        C.box(f"skirt{i}", ((xa + xb) / 2, -0.058, 0.05), (xb - xa, 0.016, 0.10), trim, 0.002, product=False)
    # outside: ground, a bright sky through the window, the sun coming in
    C.box("ground", (0, 12.0, -0.06), (60, 24, 0.1), C.factor_mat("ground_r", (0.18, 0.2, 0.14), 0.9), 0, product=False)
    C.world((0.55, 0.72, 1.0), 1.1)
    C.add_sun("sun", (0.45, -0.8, -0.55), 6.0, 3.0)
    C.add_area("fill", (-1.6, -3.9, 2.3), (0, 0, 1.0), 3.0, 90, (1.0, 0.95, 0.9))
    W = asset["width"]
    balc = asset["kind"] == "balcony"
    dist = (3.1 if balc else 1.9) + (0.5 if W > 1.4 else 0.0)
    C.camera((0.5, -dist, 1.2 if not balc else 1.15), (0.0, 0.0, sill + (hole[3] - hole[2]) * 0.45), 30)
    C.setup_render(params["render"], seed, samples, exposure=0.9)
    C.render_to(path)
    C.clear_non_products()


def render_studio(params, asset, hole, seed, samples, path, three_q):
    W, H = asset["width"], asset["height"] + 0.02
    wallm = C.factor_mat("studio_wall", (0.34, 0.35, 0.37), 0.85)
    floor = C.factor_mat("studio_floor", (0.22, 0.22, 0.23), 0.6)
    m = 0.35
    _wall_pieces("wall", wallm, -W / 2 - m, W / 2 + m, -m, H + m, hole)
    C.box("floor", (0, 1.5, -m - 0.05), (7, 8, 0.1), floor, 0, product=False)
    em, nt, out = C.newmat("card")
    e = C.N(nt, "ShaderNodeEmission")
    e.inputs["Color"].default_value = (0.82, 0.9, 1.0, 1)
    e.inputs["Strength"].default_value = 4.0
    C.finish(nt, out, e.outputs[0])
    C.box("card", (0, 2.6, H / 2), (W + 12.0, 0.02, H + 12.0), em, 0, product=False)
    C.world((0.78, 0.78, 0.80), 0.7)
    C.add_area("key", (-1.9, -2.6, H + 1.2), (0, 0, H / 2), 2.2, 260, (1.0, 0.95, 0.88))
    C.add_area("fill", (2.2, -2.8, H * 0.6), (0, 0, H / 2), 2.8, 90, (0.92, 0.95, 1.0))
    dist = max(W, H) * 1.7 + 0.5
    if three_q:
        a = math.radians(38)
        loc = (math.sin(a) * dist, -math.cos(a) * dist, H * 0.5 + 0.35)
    else:
        loc = (0.0, -dist, H * 0.5)
    C.camera(loc, (0.0, 0.0, H * 0.5), 38)
    C.setup_render(params["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def join_copies(objs, name):
    """One object holding copies of `objs` (identity transforms, one material slot each, in the given order); the originals stay for the renders."""
    bpy = _bpy()
    copies = []
    for k, ob in enumerate(objs):
        c = ob.copy()
        c.data = ob.data.copy()
        if "product" in c:
            del c["product"]
        c.name = f"join{k:02d}"
        bpy.context.scene.collection.objects.link(c)
        copies.append(c)
    bpy.ops.object.select_all(action="DESELECT")
    for c in copies:
        c.select_set(True)
    bpy.context.view_layer.objects.active = copies[0]
    bpy.ops.object.join()
    joined = bpy.context.view_layer.objects.active
    joined.name = name
    joined.data.name = name
    return joined


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


def generate_asset(params, asset, directory, image_digest, params_sha, script_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    g = params["geometry"]
    tdef = params["types"][asset["type"]]
    colour = params["colours"][asset["colour"]]
    aid = asset["assetId"]
    seed = C.seed_of(aid[: -len("-r")] if asset["hand"] == "R" else aid)  # the -r variant reuses its L twin's seed (same foil grain parameters)
    C.reset()
    C.configure_cycles(params["render"], seed, 1)
    anchor = bpy.data.objects.new("window_anchor", None)
    bpy.context.scene.collection.objects.link(anchor)
    M = make_materials(params, asset["colour"], anchor, seed % 997)
    nominal = build_product(g, asset, tdef, M)
    merged = C.merge_by_material()
    if asset["hand"] == "R":
        for ob in merged.values():
            C.mirror_x(ob)
    textures, bake_info = {}, {}
    tex_dir = os.path.join(directory, "_tex")
    export_objs = []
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
        else:
            ob.name = key
        export_objs.append(ob)
    joined = join_copies(export_objs, "BalconyDoor" if asset["kind"] == "balcony" else "Window")  # one node, one mesh, a primitive per material
    tris = C.tri_count([joined])
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb([joined], raw_glb)
    bpy.data.objects.remove(joined, do_unlink=True)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    gv = params["glassVolume"]
    glb = C.patch_glb(raw, textures, {"thickness": gv["thickness"], "attenuationDistance": gv["attenuationDistance"], "attenuationColor": gv["attenuationColor"]},
                      GENERATOR_TAG)
    glb_path = os.path.join(directory, f"{aid}.glb")
    write_exclusive(glb_path, glb)
    stats = C.glb_stats(glb)
    outputs_names = [f"{aid}.glb"]
    if do_render:
        for ob in export_objs:
            if ob.name in textures:
                ob.data.materials[0] = C.textured_render_mat(ob.name + "_r", tex_dir, ob.name)
            if ob.name.startswith("Glass"):
                ob.visible_shadow = False  # render only: the sun reaches the room through the panes
        s = samples if samples else params["render"]["samples"]
        W, Ho = asset["width"], asset["height"] + g["sillThickness"]
        sill = asset["sillHeight"]
        for ob in export_objs:
            ob.location.z = sill
        render_room(params, asset, (-W / 2, W / 2, sill, sill + Ho), sill, seed, s, os.path.join(directory, "room.webp"))
        for ob in export_objs:
            ob.location.z = 0.0
        render_studio(params, asset, (-W / 2, W / 2, 0.0, Ho), seed, s, os.path.join(directory, "studio.webp"), False)
        render_studio(params, asset, (-W / 2, W / 2, 0.0, Ho), seed, s, os.path.join(directory, "studio-3q.webp"), True)
        outputs_names += ["studio.webp", "studio-3q.webp", "room.webp"]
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
        "kind": asset["kind"],
        "type": asset["type"],
        "colour": asset["colour"],
        "operation": tdef["operation"],
        "category": tdef["category"],
        "sillHeight": asset["sillHeight"],
        "priceTry": asset["priceTry"],
        "hand": asset["hand"],
        "paramsSha256": params_sha,
        "scriptSha256": script_sha,
        "blender": version,
        "imageDigest": image_digest or "local-dry-run",
        "dryRun": bool(dry_run),
        "seed": seed,
        "outputs": outputs,
        "measured": {
            "outer": {"width": size[0], "height": size[1], "depth": size[2]},
            "nominal": nominal,
            "min": stats["min"],
            "max": stats["max"],
            "triangles": stats["triangles"],
            "primitiveMaterials": stats["primitiveMaterials"],
            "glassMeshes": [m for m in stats["primitiveMaterials"] if m.startswith("Glass")],
            "extensionsUsed": stats["extensionsUsed"],
            "bake": bake_info,
        },
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris
