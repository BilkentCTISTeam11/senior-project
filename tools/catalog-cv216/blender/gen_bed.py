"""CV2-24 wave B1 undressed bed generator (`yatak`). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Blender is a build tool only: this script runs headless (pinned image `renoda/blender:4.2.3` for the frozen run) and writes, per asset,

    <out>/<assetId>/<assetId>.glb   glTF Y-up, metres, bed faces +Z (foot), headboard at -Z, origin bottom-centre of the bbox
    <out>/<assetId>/studio.webp     studio render (Cycles, GPU when BLENDER_GPU allows it (gen_common), fixed seed/threads, no denoise)
    <out>/<assetId>/room.webp       the bed in a bedroom corner
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, outputs[{path, sha256, bytes}], measured}

Server run (owner's SSH pane, no sudo, no network; the prototype is ONE asset per style via --only):

    docker run --rm --network none -v ~/catalog-gen/cv216-24b:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_bed.py -- \\
        --params /work/params-24b1.json --out /work/out-b1-proto \\
        --only yatak-baza-kapitone-gri-160x200,yatak-ahsap-karyola-mese-160x200,yatak-metal-karyola-siyah-160x200,yatak-dosemeli-cerceve-adacayi-160x200 \\
        --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

CLI, receipt, atomic `.tmp-<id>` directories, the strict pinned-Blender guard and `--allow-other-blender` (dry run: receipt `"dryRun": true`,
`imageDigest` `local-dry-run`, the importer's `freeze` refuses it) are the same as `gen_textile.py`; `--check-params` validates without `bpy`.

Contract (CV2-24 rev 8 section 4 / 4.1), asserted per asset before the receipt is written and again by `test_gen_bed.py`:

* axes: X = bed width, +Z = foot, -Z = headboard, Y up; origin bottom-centre of the bbox; mattress centred in X;
* the mattress is bare quilted ticking with a piped edge, visible height 22-25 cm, top at 0.48-0.55 m and NOTHING on top;
* H (outer height, the headboard top) = mattressTopY / 0.45 so the seat plane 0.45 x H is the mattress top (error <= 1 cm; here ~0.2 mm);
* mattress W <= bbox width <= W + 0.06; bbox depth >= mattress L + 0.04;
* footboard: bbox.zmax - mattress.z1 <= 0.01; headboard depth hb = mattress.z0 - bbox.zmin in [0.04, 0.08];
* (params use the stricter bands: sideT >= 2 cm, headT 4.5-7.5 cm, so float noise never crosses the spec limits.)
* the GLB bbox equals the intended dims within 1 mm (66-D reads geometricSize from the asset bounds); <= 25 000 triangles; file <= 6 MB.

Geometry is built in DESIGN space (glTF axes) and mapped to Blender with (x, y, z) -> (x, -z, y), a proper rotation; the exporter's Y-up
conversion then gives back the design coordinates. Wood is a procedural BAKE SOURCE (`<Name>__proc`), as in the door generator; fabrics are
procedural weave bake sources too; metal / feet / piping are factor materials.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys

SCRIPT_NAME = "gen_bed.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)

SET_ID = "cv224-b1"
BLENDER_VERSION = "4.2.3"
IMAGE_DIGEST_PREFIX = "sha256:"
GENERATOR_TAG = "Renoda gen_bed.py (CV2-24 B1)"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
KINDS = ("upholstered-divan", "wood-frame", "metal-frame", "upholstered-frame")
MATERIAL_ROLES = ("ticking", "piping", "upholstery", "wood", "woodRail", "metal", "feet")
# contract constants (spec 4 / 4.1)
SEAT_RATIO = 0.45
HEAD_ZONE_MIN, HEAD_ZONE_MAX = 0.04, 0.08
TOP_Y_MIN, TOP_Y_MAX = 0.48, 0.55
MATTRESS_H_MIN, MATTRESS_H_MAX = 0.22, 0.25
H_MIN, H_MAX = 0.6, 1.3
WIDTH_SLACK = 0.06
FOOT_MAX = 0.01
DEPTH_SLACK = 0.04
SEAT_TOL = 0.01
DIM_TOL = 0.001


# mirror of apps/web/src/editor/three/glassMaterial.ts (same lists as gen_textile.py; test_gen_bed.py checks parity with gen_textile and the web source)
GLASS_WORDS = ("glass", "glazing", "glazed", "pane", "panes", "cam", "cami")
FRAME_WORDS = ("frame", "frames", "framing", "border", "trim", "edge", "handle", "seal", "gasket", "cerceve", "\u00e7er\u00e7eve", "kasa", "kenar")


def name_words(name):
    s = re.sub(r"([a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc\d])([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dc])", r"\1 \2", name)
    s = re.sub(r"([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dc])([A-Z\u00c7\u011e\u0130\u00d6\u015e\u00dc][a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc])", r"\1 \2", s)
    parts = re.split(r"[^A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc\d]+|(?<=[A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc])(?=\d)|(?<=\d)(?=[A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc])", s)
    return [w.lower().replace("\u0131", "i") for w in parts if w]


def looks_like_glass(name):
    words = name_words(name)
    idx = next((i for i, w in enumerate(words) if w in GLASS_WORDS or w.startswith("glass") or w.startswith("glaz")), -1)
    return idx >= 0 and not any(w in FRAME_WORDS for w in words[idx + 1 :])


class ParamsError(ValueError):
    pass


class ContractError(ValueError):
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


def _str(v, where):
    if not isinstance(v, str) or not v or len(v) > 80:
        raise ParamsError(f"{where}: non-empty string expected")


def _rgb(v, where):
    if not isinstance(v, list) or len(v) != 3:
        raise ParamsError(f"{where}: [r, g, b] expected")
    for i, c in enumerate(v):
        _num(c, f"{where}[{i}]", 0, 1)


def size_label(w, l):
    return f"{round(w * 100)}x{round(l * 100)}"


def asset_id_of(a):
    return f"yatak-{a['style']}-{a['colour']}-{a['size']}"


def validate_params(p):
    _keys(p, ["blender", "set", "licence", "render", "bake", "geometry", "materials", "ticking", "sizes", "defaultSize", "styles", "assets"], "params")
    if p["blender"] != BLENDER_VERSION:
        raise ParamsError(f"blender must be {BLENDER_VERSION}")
    if p["set"] != SET_ID:
        raise ParamsError(f"set must be {SET_ID}")
    _keys(p["licence"], ["id", "author", "note"], "licence")
    if p["licence"]["id"] != "CC0-1.0" or p["licence"]["author"] != "Renoda":
        raise ParamsError("licence must be CC0-1.0 by Renoda")
    r = p["render"]
    _keys(r, ["px", "samples", "seed", "threads", "webpQuality"], "render")
    _int(r["px"], "render.px", 1024, 1024)
    _int(r["samples"], "render.samples", 1, 512)
    _int(r["seed"], "render.seed", 0, 2**31 - 1)
    _int(r["threads"], "render.threads", 1, 64)
    _int(r["webpQuality"], "render.webpQuality", 50, 100)
    b = p["bake"]
    _keys(b, ["densityPxPerM", "baseColorPx", "ormPx", "jpegQuality", "reliefM"], "bake")
    _int(b["densityPxPerM"], "bake.densityPxPerM", 100, 2000)
    if b["baseColorPx"] != 2048 or b["ormPx"] != 1024:  # spec 4.1 budgets: base colour 2048, ORM and normal 1024
        raise ParamsError("bake: baseColorPx 2048 and ormPx 1024 are the spec budgets")
    _int(b["jpegQuality"], "bake.jpegQuality", 50, 100)
    _num(b["reliefM"], "bake.reliefM", 0, 0.01)
    g = p["geometry"]
    _keys(g, ["footGapM", "edgeRadiusM", "quiltCellM", "quiltDepthM", "seatRatio", "maxTriangles", "maxBytes"], "geometry")
    _num(g["footGapM"], "geometry.footGapM", 0.004, FOOT_MAX)
    _num(g["edgeRadiusM"], "geometry.edgeRadiusM", 0.01, 0.04)
    _num(g["quiltCellM"], "geometry.quiltCellM", 0.08, 0.2)
    _num(g["quiltDepthM"], "geometry.quiltDepthM", 0.004, 0.02)
    if g["seatRatio"] != SEAT_RATIO:
        raise ParamsError("geometry.seatRatio must be 0.45")
    if g["maxTriangles"] != 25000 or g["maxBytes"] != 6 * 1024 * 1024:
        raise ParamsError("geometry: budgets are 25000 triangles and 6 MB")
    _keys(p["materials"], list(MATERIAL_ROLES), "materials")
    names = []
    for role in MATERIAL_ROLES:
        _str(p["materials"][role], f"materials.{role}")
        if looks_like_glass(p["materials"][role]):
            raise ParamsError(f"materials.{role}: {p['materials'][role]!r} reads as glass to the web")
        names.append(p["materials"][role])
    if len(set(names)) != len(names):
        raise ParamsError("materials: names must be unique")
    _keys(p["ticking"], ["color", "pipingColor", "roughness"], "ticking")
    _rgb(p["ticking"]["color"], "ticking.color")
    _rgb(p["ticking"]["pipingColor"], "ticking.pipingColor")
    _num(p["ticking"]["roughness"], "ticking.roughness", 0, 1)
    if not isinstance(p["sizes"], list) or len(p["sizes"]) != 6:
        raise ParamsError("sizes: six mattress sizes expected")
    labels = []
    for i, s in enumerate(p["sizes"]):
        _keys(s, ["label", "w", "l"], f"sizes[{i}]")
        _num(s["w"], f"sizes[{i}].w", 0.8, 2.0)
        _num(s["l"], f"sizes[{i}].l", 1.8, 2.1)
        if s["label"] != size_label(s["w"], s["l"]):
            raise ParamsError(f"sizes[{i}].label must be {size_label(s['w'], s['l'])}")
        labels.append(s["label"])
    if len(set(labels)) != 6:
        raise ParamsError("sizes: labels must be unique")
    if p["defaultSize"] not in labels:
        raise ParamsError("defaultSize must be one of the sizes")
    if not isinstance(p["styles"], dict) or not p["styles"]:
        raise ParamsError("styles: non-empty object expected")
    for name, st in p["styles"].items():
        if not ID_RE.match(name):
            raise ParamsError(f"styles.{name}: bad name")
        _keys(st, ["kind", "sideT", "headT", "topY", "mattressH", "colours"], f"styles.{name}")
        if st["kind"] not in KINDS:
            raise ParamsError(f"styles.{name}.kind must be one of {KINDS}")
        _num(st["sideT"], f"styles.{name}.sideT", 0.02, 0.03)  # >= 2 cm so metal rails / posts cannot clip the mattress; 2 x sideT <= 0.06 with margin
        _num(st["headT"], f"styles.{name}.headT", HEAD_ZONE_MIN + 0.005, HEAD_ZONE_MAX - 0.005)
        _num(st["topY"], f"styles.{name}.topY", TOP_Y_MIN, TOP_Y_MAX)
        _num(st["mattressH"], f"styles.{name}.mattressH", MATTRESS_H_MIN, MATTRESS_H_MAX)
        if not isinstance(st["colours"], dict) or not st["colours"]:
            raise ParamsError(f"styles.{name}.colours: non-empty object expected")
        for cname, c in st["colours"].items():
            if not ID_RE.match(cname):
                raise ParamsError(f"styles.{name}.colours.{cname}: bad name")
            if st["kind"] in ("upholstered-divan", "upholstered-frame"):
                _keys(c, ["color"], f"styles.{name}.colours.{cname}")
                _rgb(c["color"], f"styles.{name}.colours.{cname}.color")
            elif st["kind"] == "wood-frame":
                _keys(c, ["kind", "light", "dark"], f"styles.{name}.colours.{cname}")
                if c["kind"] != "wood":
                    raise ParamsError(f"styles.{name}.colours.{cname}.kind must be wood")
                _rgb(c["light"], f"styles.{name}.colours.{cname}.light")
                _rgb(c["dark"], f"styles.{name}.colours.{cname}.dark")
            else:
                _keys(c, ["color", "roughness", "metallic"], f"styles.{name}.colours.{cname}")
                _rgb(c["color"], f"styles.{name}.colours.{cname}.color")
                _num(c["roughness"], f"styles.{name}.colours.{cname}.roughness", 0, 1)
                _num(c["metallic"], f"styles.{name}.colours.{cname}.metallic", 0, 1)
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty array expected")
    seen = set()
    per_family = {}
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "style", "colour", "size"], f"assets[{i}]")
        if a["style"] not in p["styles"] or a["colour"] not in p["styles"][a["style"]]["colours"]:
            raise ParamsError(f"assets[{i}]: unknown style / colour")
        if a["size"] not in labels:
            raise ParamsError(f"assets[{i}]: unknown size")
        if a["assetId"] != asset_id_of(a) or not ID_RE.match(a["assetId"]):
            raise ParamsError(f"assets[{i}].assetId must be {asset_id_of(a)}")
        if a["assetId"] in seen:
            raise ParamsError(f"assets[{i}]: duplicate assetId")
        seen.add(a["assetId"])
        per_family.setdefault((a["style"], a["colour"]), set()).add(a["size"])
    for st, cols in ((s, list(d["colours"])) for s, d in p["styles"].items()):
        for c in cols:
            if per_family.get((st, c)) != set(labels):
                raise ParamsError(f"family {st}/{c}: needs all six sizes")
    return p


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


# ------------------------------------------------------------------------------------ dimensions (pure)


def derive(params, style_name, size_label_):
    """Every number of one bed in DESIGN space (X width, Y up, +Z foot; origin bottom-centre of the bbox). Pure, deterministic."""
    st = params["styles"][style_name]
    sz = next(s for s in params["sizes"] if s["label"] == size_label_)
    g = params["geometry"]
    w, l = sz["w"], sz["l"]
    t, hb, fg = st["sideT"], st["headT"], g["footGapM"]
    top = st["topY"]
    height = round(top / SEAT_RATIO, 3)
    outer_w, depth = round(w + 2 * t, 6), round(hb + l + fg, 6)
    zmin = -depth / 2
    z0 = round(zmin + hb, 6)
    z1 = round(z0 + l, 6)
    return {
        "w": w, "l": l, "t": t, "hb": hb, "fg": fg,
        "outerW": outer_w, "H": height, "D": depth,
        "zmin": round(zmin, 6), "zmax": round(depth / 2, 6),
        "topY": top, "baseTop": round(top - st["mattressH"], 6), "mattressH": st["mattressH"],
        "x0": round(-w / 2, 6), "x1": round(w / 2, 6), "z0": z0, "z1": z1,
    }


def check_contract(d, measured):
    """Assert the spec 4 / 4.1 contract. `d` = derive(...); `measured` = {min, max (glTF), mattress {w,l,topY,x0,x1,z0,z1}, triangles, bytes, maxTriangles,
    maxBytes}. Returns {} when all hold, else raises ContractError listing every failure."""
    mt, lo, hi = measured["mattress"], measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    bad = []

    def need(ok, msg):
        if not ok:
            bad.append(msg)

    need(abs(outer[0] - d["outerW"]) <= DIM_TOL and abs(outer[1] - d["H"]) <= DIM_TOL and abs(outer[2] - d["D"]) <= DIM_TOL, f"outer {outer} != intended {[d['outerW'], d['H'], d['D']]} (1 mm)")
    need(abs(lo[1]) <= DIM_TOL, f"min y {lo[1]} not 0 (origin bottom)")
    need(abs(lo[0] + hi[0]) <= 0.002 and abs(lo[2] + hi[2]) <= 0.002, "bbox not centred in x / z")
    need(H_MIN <= outer[1] <= H_MAX, f"H {outer[1]} outside [{H_MIN}, {H_MAX}]")
    need(abs(mt["topY"] - SEAT_RATIO * outer[1]) <= SEAT_TOL, f"seat error {abs(mt['topY'] - SEAT_RATIO * outer[1]):.4f} > {SEAT_TOL}")
    need(TOP_Y_MIN <= mt["topY"] <= TOP_Y_MAX, f"mattress top {mt['topY']} outside [{TOP_Y_MIN}, {TOP_Y_MAX}]")
    vis = mt["h"] if "h" in mt else d["mattressH"]
    need(MATTRESS_H_MIN - 1e-6 <= vis <= MATTRESS_H_MAX + 1e-6, f"mattress visible height {vis} outside 22-25 cm")
    need(abs(vis - d["mattressH"]) <= 0.001, "mattress visible height differs from the intended one")
    need(mt["w"] <= outer[0] + 1e-9 and outer[0] <= mt["w"] + WIDTH_SLACK + 1e-9, f"bbox width {outer[0]} not in [W, W + {WIDTH_SLACK}] with W {mt['w']}")
    need(abs(mt["x0"] + mt["x1"]) <= 0.005, "mattress not centred in x")
    need(abs((mt["x1"] - mt["x0"]) - mt["w"]) <= 0.001 and abs((mt["z1"] - mt["z0"]) - mt["l"]) <= 0.001, "mattress extents differ from W / L")
    need(hi[2] - mt["z1"] <= FOOT_MAX + 1e-9 and hi[2] - mt["z1"] >= -1e-9, f"footboard {hi[2] - mt['z1']:.4f} not in [0, {FOOT_MAX}]")
    hb = mt["z0"] - lo[2]
    need(HEAD_ZONE_MIN <= hb <= HEAD_ZONE_MAX, f"headboard depth {hb:.4f} not in [{HEAD_ZONE_MIN}, {HEAD_ZONE_MAX}]")
    need(outer[2] >= mt["l"] + DEPTH_SLACK - 1e-9, f"bbox depth {outer[2]} < mattress L + {DEPTH_SLACK}")
    need(measured["triangles"] <= measured["maxTriangles"], f"{measured['triangles']} triangles > {measured['maxTriangles']}")
    need(measured["bytes"] <= measured["maxBytes"], f"{measured['bytes']} bytes > {measured['maxBytes']}")
    if bad:
        raise ContractError("; ".join(bad))
    return {}


def materials_of(params, style_name):
    """Material names one style uses, in a fixed order: [(role, name)]. Roles ending in `__proc` bake sources are named by the builder."""
    m = params["materials"]
    kind = params["styles"][style_name]["kind"]
    out = [("ticking", m["ticking"]), ("piping", m["piping"])]
    if kind == "upholstered-divan":
        out += [("upholstery", m["upholstery"]), ("feet", m["feet"])]
    elif kind == "wood-frame":
        out += [("wood", m["wood"]), ("woodRail", m["woodRail"])]
    elif kind == "metal-frame":
        out += [("metal", m["metal"])]
    else:
        out += [("upholstery", m["upholstery"]), ("feet", m["feet"])]
    return out


def axis_nodes(a0, a1, cell, edge_r):
    """Grid coordinates along one axis of a puffed block: half-cell steps (centres of the quilt cells are nodes) plus extra nodes in the rounded edge."""
    n = max(1, round((a1 - a0) / cell))
    step = (a1 - a0) / n
    pts = [a0 + k * step / 2 for k in range(2 * n + 1)]
    for e in (0.003, edge_r * 0.35, edge_r * 0.7, edge_r):
        for v in (a0 + e, a1 - e):
            if all(abs(v - q) > 2e-4 for q in pts):
                pts.append(v)
    pts = sorted(round(v, 7) for v in pts)
    pts[0], pts[-1] = a0, a1
    return pts, step


def edge_drop(d, r):
    """Height lost at distance d from the block boundary: a quarter-circle roll-off of radius r (r at the rim, 0 from d >= r on)."""
    if d >= r:
        return 0.0
    return r - math.sqrt(max(r * r - (r - d) ** 2, 0.0))


def seat_plane(d, ratio=SEAT_RATIO):
    return ratio * d["H"]


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_bed: this step needs Blender (run it with `blender -b -P gen_bed.py -- ...`)")
    return C.bpy


def B(x, y, z):
    """Design (glTF) -> Blender coordinates."""
    return (x, -z, y)


def dbox(name, x0, x1, y0, y1, z0, z1, mat, bevel=0.004):
    return C.box(name, B((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), (x1 - x0, z1 - z0, y1 - y0), mat, bevel)


def dtube(name, axis, cx, cy, cz, r, length, mat, seg=16):
    return C.cyl(name, B(cx, cy, cz), r, length, {"x": "x", "y": "z", "z": "y"}[axis], mat, seg=seg)


def puffed(name, mat, axis, a0, a1, b0, b1, back, front, cell_a, cell_b, edge_r, depth, pattern, closed_back=True, tuft=None):
    """A closed (or back-less) block whose front surface is quilted / tufted, in design space.

    axis "y": surface faces +Y (u = x, v = z, offset along y), the block spans back..front in y (a mattress);
    axis "z": surface faces +Z (u = x, v = y, offset along z), the block spans back..front in z (a headboard facing the foot).
    The surface rolls off at the rim (quarter circle radius edge_r) and reaches `front` at the centres of the quilt cells (those are grid nodes)."""
    bmesh = C.bmesh
    As, step_a = axis_nodes(a0, a1, cell_a, edge_r)
    Bs, step_b = axis_nodes(b0, b1, cell_b, edge_r)
    lattice = []
    if pattern == "tuft":
        pu, pv, sg = tuft["pitchU"], tuft["pitchV"], tuft["sigma"]
        j = 0
        v = b0 + pv / 2
        while v < b1:
            u = a0 + (pu / 2 if j % 2 == 0 else pu)
            while u < a1:
                lattice.append((u, v))
                u += pu
            v += pv
            j += 1

    def height(a, b):
        d = min(a - a0, a1 - a, b - b0, b1 - b)
        if pattern == "quilt":
            s = abs(math.sin(math.pi * (a - a0) / step_a)) * abs(math.sin(math.pi * (b - b0) / step_b))
            pit = 1.0 - s ** 0.6
        else:
            pit = max((math.exp(-((a - u) ** 2 + (b - v) ** 2) / (2 * tuft["sigma"] ** 2)) for u, v in lattice), default=0.0)
        return front - edge_drop(d, edge_r) - depth * pit

    def pos(a, b, w):
        return (a, w, b) if axis == "y" else (a, b, w)

    bm = bmesh.new()
    grid = [[bm.verts.new(B(*pos(a, b, height(a, b)))) for b in Bs] for a in As]
    centre = pos((a0 + a1) / 2, (b0 + b1) / 2, (back + front) / 2)

    def newell(pts):
        nx = ny = nz = 0.0
        for i, p in enumerate(pts):
            q = pts[(i + 1) % len(pts)]
            nx += (p[1] - q[1]) * (p[2] + q[2])
            ny += (p[2] - q[2]) * (p[0] + q[0])
            nz += (p[0] - q[0]) * (p[1] + q[1])
        return nx, ny, nz

    def design(v):  # Blender vertex -> design coordinates
        return (v.co.x, v.co.z, -v.co.y)

    def add(verts, outward):
        pts = [design(v) for v in verts]
        n = newell(pts)
        cx = sum(p[0] for p in pts) / len(pts) - outward[0]
        cy = sum(p[1] for p in pts) / len(pts) - outward[1]
        cz = sum(p[2] for p in pts) / len(pts) - outward[2]
        dot = n[0] * cx + n[1] * cy + n[2] * cz
        bm.faces.new(verts if dot >= 0 else list(reversed(verts)))

    # surface (normal toward the front), winding chosen by the front direction
    front_dir = (0, 1, 0) if axis == "y" else (0, 0, 1)
    for i in range(len(As) - 1):
        for j in range(len(Bs) - 1):
            quad = [grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]
            pts = [design(v) for v in quad]
            n = newell(pts)
            bm.faces.new(quad if n[0] * front_dir[0] + n[1] * front_dir[1] + n[2] * front_dir[2] >= 0 else list(reversed(quad)))
    # perimeter loop (grid indices) and the matching bottom vertices on the back plane
    loop = [(i, 0) for i in range(len(As))] + [(len(As) - 1, j) for j in range(1, len(Bs))] + [(i, len(Bs) - 1) for i in range(len(As) - 2, -1, -1)] + \
           [(0, j) for j in range(len(Bs) - 2, 0, -1)]
    bottom = [bm.verts.new(B(*pos(As[i], Bs[j], back))) for i, j in loop]
    for k in range(len(loop)):
        k2 = (k + 1) % len(loop)
        (i1, j1), (i2, j2) = loop[k], loop[k2]
        add([grid[i1][j1], grid[i2][j2], bottom[k2], bottom[k]], centre)
    if closed_back:
        add(bottom, centre)
    ob = C.make_obj(name, bm, mat, True, smooth=True, sharp_angle=0.6)
    return ob


def fabric_proc_mat(name, anchor, color, weave_scale, rough, seed):
    """Woven fabric: BAKE SOURCE ONLY (colour mottling, fine weave as height / roughness)."""
    import random  # noqa: PLC0415

    rnd = random.Random(seed)
    m, nt, out = C.newmat(name)
    oc = C.obj_coord(nt, anchor)
    loc = (rnd.uniform(0, 5), rnd.uniform(0, 5), rnd.uniform(0, 5))
    p = C.mapping(nt, oc, (1, 1, 1), loc)
    big = C.noise(nt, p, 3.0, 3, 0.55)
    fine = C.noise(nt, p, weave_scale, 1, 0.5)
    cross = C.noise(nt, C.mapping(nt, oc, (1, 0.25, 1), loc), weave_scale * 1.3, 1, 0.5)
    dark = (color[0] * 0.8, color[1] * 0.8, color[2] * 0.8, 1)
    col = C.mixc(nt, C.math_(nt, "MULTIPLY", big, 0.45), (*color, 1), dark)
    col = C.mixc(nt, C.math_(nt, "MULTIPLY", fine, 0.25), col, (color[0] * 0.7, color[1] * 0.7, color[2] * 0.7, 1))
    height = C.math_(nt, "ADD", C.math_(nt, "MULTIPLY", fine, 0.6), C.math_(nt, "MULTIPLY", cross, 0.4))
    rough_v = C.maprange(nt, fine, 0.0, 1.0, max(rough - 0.06, 0.0), min(rough + 0.1, 1.0))
    pr = C.principled(nt, Base_Color=col, Roughness=rough_v, Normal=C.bump(nt, height, 0.35, 0.0006))
    pr.inputs["Specular IOR Level"].default_value = 0.3
    C.finish(nt, out, pr.outputs[0])
    m["height_node"] = height.node.name
    m["height_index"] = list(height.node.outputs).index(height)
    return m


def make_wood(name, anchor, colour, seed, grain):
    return C.wood_proc_mat(name, anchor, tuple(colour["light"]) + (1,), tuple(colour["dark"]) + (1,), grain, 26, 2.2, (0.4, 0.52), seed, 0.35, 0.9,
                           [(0.55, 4.5, 0.55), (1.2, -4.0, 0.5)], [])


def build_bed(params, asset, d, anchors, seed):
    """Builds every product object of one bed; returns {mattress: object} (the quilted ticking body, for measuring)."""
    st = params["styles"][asset["style"]]
    colour = st["colours"][asset["colour"]]
    g = params["geometry"]
    nm = params["materials"]
    tk = params["ticking"]
    ov, rv = anchors
    M = {"ticking": fabric_proc_mat(nm["ticking"] + "__proc", ov, tk["color"], 700.0, tk["roughness"], seed % 997),
         "piping": C.factor_mat(nm["piping"], tk["pipingColor"], 0.85)}
    kind = st["kind"]
    W, Wo, H, D = d["w"], d["outerW"], d["H"], d["D"]
    zmin, zmax, z0, z1, bt, top = d["zmin"], d["zmax"], d["z0"], d["z1"], d["baseTop"], d["topY"]
    hx = Wo / 2
    # ---- mattress: quilted, rolled edge; nothing on top
    mattress = puffed("mattress", M["ticking"], "y", -W / 2, W / 2, z0, z1, bt, top, g["quiltCellM"], g["quiltCellM"], g["edgeRadiusM"], g["quiltDepthM"], "quilt",
                      closed_back=False)
    pr, py = 0.006, top - g["edgeRadiusM"] - 0.004  # piping tube centre line, flush inside the mattress footprint
    for sgn in (-1, 1):
        dtube("piping_x", "x", 0, py, z0 + pr if sgn < 0 else z1 - pr, pr, W - 2 * pr, M["piping"], 8)
        dtube("piping_z", "z", sgn * (W / 2 - pr), py, (z0 + z1) / 2, pr, (z1 - z0) - 2 * pr, M["piping"], 8)
    if kind in ("upholstered-divan", "upholstered-frame"):
        fab = fabric_proc_mat(nm["upholstery"] + "__proc", ov, colour["color"], 450.0, 0.9, seed % 991)
        feet = C.factor_mat(nm["feet"], (0.02, 0.02, 0.022) if kind == "upholstered-divan" else (0.45, 0.30, 0.16), 0.55)
        if kind == "upholstered-divan":
            leg = 0.07
            dbox("base", -hx, hx, leg, bt, zmin, zmax, fab, 0.008)
            for fx in (-1, 1):
                for fz in (zmin + 0.07, zmax - 0.07):
                    dbox("foot", fx * (hx - 0.07) - 0.025, fx * (hx - 0.07) + 0.025, 0, leg + 0.005, fz - 0.025, fz + 0.025, feet, 0.004)
            puffed("headboard", fab, "z", -hx, hx, bt, H, zmin, z0, 0.13, 0.11, 0.012, 0.016, "tuft", True,
                   {"pitchU": 0.13, "pitchV": 0.11, "sigma": 0.02})
        else:
            leg = 0.11
            dbox("base", -hx, hx, leg, bt, zmin, zmax, fab, 0.01)
            for fx in (-1, 1):
                for fz in (zmin + 0.06, zmax - 0.06):
                    dbox("foot", fx * (hx - 0.06) - 0.025, fx * (hx - 0.06) + 0.025, 0, leg + 0.005, fz - 0.025, fz + 0.025, feet, 0.005)
            puffed("headboard", fab, "z", -hx, hx, bt, H, zmin, z0, 0.2, 0.2, 0.02, 0.02, "quilt", True)
    elif kind == "wood-frame":
        wv = make_wood(nm["wood"] + "__proc", ov, colour, seed % 983, "Z")
        wh = make_wood(nm["woodRail"] + "__proc", rv, colour, seed % 977, "X")  # anchor rotated 90 deg: the grain runs along the bed (blender y)
        rail_h = 0.12
        for sx in (-1, 1):
            dbox("rail", min(sx * W / 2, sx * hx), max(sx * W / 2, sx * hx), bt - rail_h, bt, zmin, zmax, wh, 0.004)
            for fz in (zmin, zmax - 0.06):
                dbox("leg", min(sx * hx, sx * (hx - 0.06)), max(sx * hx, sx * (hx - 0.06)), 0, bt - rail_h + 0.01, fz, fz + 0.06, wv, 0.004)
        dbox("deck", -W / 2, W / 2, bt - 0.035, bt, z0, z1, wh, 0.0)
        dbox("foot_rail", -W / 2, W / 2, bt - rail_h, bt, z1, zmax, wh, 0.003)
        n = max(3, round(Wo / 0.1))
        gap = 0.004
        pw = (Wo - (n - 1) * gap) / n
        for i in range(n):
            x0 = -hx + i * (pw + gap)
            dbox("board", x0, x0 + pw, 0.12, H, zmin, z0, wv, 0.006)
    else:  # metal-frame
        metal = C.factor_mat(nm["metal"], colour["color"], colour["roughness"], colour["metallic"])
        r_post, r_rail, r_bar = 0.0125, 0.01, 0.006
        for sx in (-1, 1):
            dtube("side_rail", "z", sx * (hx - r_rail), bt - 0.035, 0, r_rail, D, metal)
            dtube("head_post", "y", sx * (hx - r_post), H / 2, zmin + r_post, r_post, H, metal)
            dtube("foot_post", "y", sx * (hx - 0.008), (bt + 0.1) / 2, zmax - 0.008, 0.008, bt + 0.1, metal)
        dtube("head_top", "x", 0, H - r_post, zmin + r_post, r_post, Wo - 2 * r_post, metal)
        low = bt + 0.08
        dtube("head_low", "x", 0, low, zmin + r_post, 0.008, Wo - 2 * r_post, metal)
        dtube("foot_bar", "x", 0, bt - 0.035, zmax - 0.008, 0.008, Wo - 0.016, metal)
        nb = max(6, round((Wo - 2 * r_post) / 0.075))
        span = Wo - 2 * r_post
        for i in range(1, nb):
            dtube("bar", "y", -hx + r_post + i * span / nb, (low + H - r_post) / 2, zmin + r_post, r_bar, H - r_post - low, metal, 10)
        dbox("deck", -W / 2, W / 2, bt - 0.02, bt, z0, z1, metal, 0.0)
    return mattress


# ---- render rigs (render-only, not products) -------------------------------------------------------------


def render_room(params, d, seed, samples, path):
    plaster = C.plaster_mat()
    D = d["D"]
    yw = D / 2 + 0.05  # wall behind the headboard (blender +y)
    C.box("floor", (0, 0, -0.05), (6.5, 6.5, 0.1), C.parquet_mat(), 0, product=False)
    C.box("wall_back", (0, yw, 1.35), (6.5, 0.1, 2.7), plaster, 0, product=False)
    C.box("wall_left", (-2.7, 0, 1.35), (0.1, 6.5, 2.7), plaster, 0, product=False)
    C.box("ceiling", (0, 0, 2.75), (6.5, 6.5, 0.1), plaster, 0, product=False)
    skirt = C.factor_mat("skirt_r", (0.82, 0.82, 0.80), 0.4)
    C.box("skirt", (0, D / 2 + 0.008, 0.05), (6.5, 0.016, 0.1), skirt, 0.002, product=False)
    C.world((0.60, 0.74, 1.0), 0.9)
    C.add_sun("sun", (0.8, -0.35, -0.55), 10.0, 3.0)
    C.add_area("fill", (1.8, -D / 2 - 2.0, 2.3), (0, 0, 0.6), 3.0, 120, (1.0, 0.95, 0.9))
    C.add_area("fill2", (-1.6, -D / 2 - 1.4, 2.4), (0, 0, 0.7), 3.0, 70, (1.0, 0.97, 0.93))
    C.camera((2.1, -D / 2 - 2.5, 1.55), (0.0, -0.1, 0.5), 32)
    C.setup_render(params["render"], seed, samples, exposure=0.7)
    C.render_to(path)
    C.clear_non_products()


def render_studio(params, d, seed, samples, path):
    wall = C.factor_mat("studio_wall", (0.42, 0.43, 0.45), 0.85)
    floor = C.factor_mat("studio_floor", (0.24, 0.24, 0.25), 0.6)
    D = d["D"]
    C.box("floor", (0, 0, -0.05), (8, 8, 0.1), floor, 0, product=False)
    C.box("backdrop", (0, D / 2 + 0.3, 1.5), (8, 0.1, 3.0), wall, 0, product=False)
    C.world((0.78, 0.78, 0.80), 0.4)
    C.add_area("key", (-2.2, -D / 2 - 2.0, 3.0), (0, 0, 0.5), 2.4, 160, (1.0, 0.95, 0.88))
    C.add_area("fill", (2.6, -D / 2 - 1.5, 1.8), (0, 0, 0.5), 3.0, 50, (0.92, 0.95, 1.0))
    C.add_area("back", (0.0, D / 2 + 0.2, 2.9), (0, 0, 0.6), 2.4, 60, (1.0, 0.97, 0.92))
    C.camera((1.7, -D / 2 - 2.9, 1.5), (0.0, 0.0, 0.5), 38)
    C.setup_render(params["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


def mesh_extents(ob):
    """Design-space (x0, x1, y0, y1, z0, z1) of a mesh at identity transform."""
    vs = ob.data.vertices
    return (min(v.co.x for v in vs), max(v.co.x for v in vs), min(v.co.z for v in vs), max(v.co.z for v in vs), min(-v.co.y for v in vs), max(-v.co.y for v in vs))


def generate_asset(params, asset, directory, image_digest, params_sha, script_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    g = params["geometry"]
    aid = asset["assetId"]
    seed = C.seed_of(aid)
    d = derive(params, asset["style"], asset["size"])
    C.reset()
    C.configure_cycles(params["render"], seed, 1)
    ov = bpy.data.objects.new("anchor_v", None)
    rv = bpy.data.objects.new("anchor_h", None)
    rv.rotation_euler = (0.0, 0.0, math.pi / 2)
    for a in (ov, rv):
        bpy.context.scene.collection.objects.link(a)
    mattress = build_bed(params, asset, d, (ov, rv), seed)
    ex = mesh_extents(mattress)  # before the merge: the quilted body alone
    mattress_measured = {"w": round(ex[1] - ex[0], 4), "l": round(ex[5] - ex[4], 4), "topY": round(ex[3], 4), "h": round(ex[3] - ex[2], 4), "x0": round(ex[0], 4), "x1": round(ex[1], 4),
                         "z0": round(ex[4], 4), "z1": round(ex[5], 4)}
    merged = C.merge_by_material()
    textures, bake_info, export_objs = {}, {}, []
    tex_dir = os.path.join(directory, "_tex")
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
    tris = C.tri_count(export_objs)
    if tris > g["maxTriangles"]:
        raise SystemExit(f"gen_bed: {aid} has {tris} triangles (> {g['maxTriangles']})")
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(export_objs, raw_glb)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    glb = C.patch_glb(raw, textures, None, GENERATOR_TAG)
    glb_path = os.path.join(directory, f"{aid}.glb")
    write_exclusive(glb_path, glb)
    stats = C.glb_stats(glb)
    measured = {"min": stats["min"], "max": stats["max"], "mattress": mattress_measured, "triangles": stats["triangles"], "bytes": len(glb),
                "maxTriangles": g["maxTriangles"], "maxBytes": g["maxBytes"]}
    try:
        check_contract(d, measured)
    except ContractError as error:
        raise SystemExit(f"gen_bed: {aid} violates the bed contract: {error}")
    outputs_names = [f"{aid}.glb"]
    if do_render:
        for ob in export_objs:
            if ob.name in textures:
                ob.data.materials[0] = C.textured_render_mat(ob.name + "_r", tex_dir, ob.name)
        s_n = samples if samples else params["render"]["samples"]
        render_studio(params, d, seed, s_n, os.path.join(directory, "studio.webp"))
        render_room(params, d, seed, s_n, os.path.join(directory, "room.webp"))
        outputs_names += ["studio.webp", "room.webp"]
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
        "style": asset["style"],
        "colour": asset["colour"],
        "size": asset["size"],
        "paramsSha256": params_sha,
        "scriptSha256": script_sha,
        "blender": version,
        "imageDigest": image_digest or "local-dry-run",
        "dryRun": bool(dry_run),
        "seed": seed,
        "outputs": outputs,
        "measured": {
            "outer": {"width": size[0], "height": size[1], "depth": size[2]},
            "mattress": mattress_measured,
            "min": stats["min"],
            "max": stats["max"],
            "triangles": stats["triangles"],
            "primitiveMaterials": stats["primitiveMaterials"],
            "extensionsUsed": stats["extensionsUsed"],
            "glbBytes": len(glb),
            "seatPlaneY": round(SEAT_RATIO * size[1], 4),
            "seatErrorM": round(abs(mattress_measured["topY"] - SEAT_RATIO * size[1]), 4),
            "headboardDepth": round(mattress_measured["z0"] - stats["min"][2], 4),
            "footboard": round(stats["max"][2] - mattress_measured["z1"], 4),
            "bboxMinusMattressW": round(size[0] - mattress_measured["w"], 4),
            "mattressVisibleH": mattress_measured["h"],
            "intended": {"width": d["outerW"], "height": d["H"], "depth": d["D"]},
            "bake": bake_info,
        },
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def script_sha():
    blob = b""
    for name in (SCRIPT_NAME, "gen_common.py"):
        with open(os.path.join(HERE, name), "rb") as fh:
            blob += fh.read()
    return C.sha256_bytes(blob)


def generate(params_path, out_dir, image_digest, allow_other_blender, only, samples, do_render):
    bpy = _bpy()
    raw, params = read_params(params_path)
    version = bpy.app.version_string.split(" ")[0]
    if version != params["blender"] and not allow_other_blender:
        raise SystemExit(f"gen_bed: Blender {version} is not the pinned {params['blender']} (use the renoda/blender image)")
    if not allow_other_blender and not (image_digest or "").startswith(IMAGE_DIGEST_PREFIX):
        raise SystemExit("gen_bed: --image-digest sha256:... of renoda/blender:4.2.3 is required")
    if os.environ.get("PYTHONHASHSEED") != "0" and not allow_other_blender:
        raise SystemExit("gen_bed: PYTHONHASHSEED=0 is required")
    params_sha = C.sha256_bytes(raw)
    sha = script_sha()
    assets = [a for a in params["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_bed: --only names an unknown assetId")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    for asset in assets:  # fail fast: nothing is generated when any target already exists
        final = os.path.join(out_dir, asset["assetId"])
        if os.path.exists(final):
            raise SystemExit(f"gen_bed: {final} already exists (outputs are never overwritten)")
    for asset in assets:
        t0 = time.time()
        final = os.path.join(out_dir, asset["assetId"])
        directory = os.path.join(out_dir, f".tmp-{asset['assetId']}")
        if os.path.isdir(directory):
            shutil.rmtree(directory)
        os.makedirs(directory)
        receipt, tris = generate_asset(params, asset, directory, image_digest, params_sha, sha, version, samples, do_render, allow_other_blender)
        os.rename(directory, final)
        print(json.dumps({"assetId": asset["assetId"], "seconds": round(time.time() - t0, 1), "triangles": tris, "measured": receipt["measured"]["outer"],
                          "mattress": receipt["measured"]["mattress"], "seatErrorM": receipt["measured"]["seatErrorM"], "glbBytes": receipt["measured"]["glbBytes"],
                          "outputs": receipt["outputs"]}, sort_keys=True))


def parse_args(argv):
    parser = argparse.ArgumentParser(prog=SCRIPT_NAME)
    parser.add_argument("--params", required=True)
    parser.add_argument("--out")
    parser.add_argument("--check-params", action="store_true")
    parser.add_argument("--image-digest")
    parser.add_argument("--only", help="comma separated assetIds")
    parser.add_argument("--samples", type=int)
    parser.add_argument("--no-render", action="store_true")
    parser.add_argument("--allow-other-blender", action="store_true", help="local dry run on another Blender (receipt says so, `freeze` refuses it)")
    return parser.parse_args(argv)


def main(argv):
    args = parse_args(argv)
    if args.check_params:
        try:
            raw, params = read_params(args.params)
        except (ParamsError, ValueError) as error:
            print(f"params_invalid: {error}", file=sys.stderr)
            return 2
        print(json.dumps({"ok": True, "paramsSha256": C.sha256_bytes(raw), "assets": [a["assetId"] for a in params["assets"]]}))
        return 0
    if not args.out:
        print("--out is required", file=sys.stderr)
        return 2
    only = set(args.only.split(",")) if args.only else None
    generate(args.params, args.out, args.image_digest, args.allow_other_blender, only, args.samples, not args.no_render)
    return 0


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    sys.exit(main(argv))
