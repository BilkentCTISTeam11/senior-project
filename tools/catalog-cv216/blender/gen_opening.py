"""CV2-16g door generator (wave G1a). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Blender is a build tool only: this script runs headless (pinned image `renoda/blender:4.2.3` for the frozen run) and writes, per asset,

    <out>/<assetId>/<assetId>.glb   glTF Y-up, metres, +Z toward the room, origin opening-bottom-centre, z = 0 at the wall centre
    <out>/<assetId>/studio.webp     studio render (Cycles, GPU when BLENDER_GPU allows it (gen_common), fixed seed/threads, no denoise)
    <out>/<assetId>/room.webp       the door in a room
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, outputs[{path, sha256, bytes}], measured}

Server run (owner's SSH pane, no sudo, no network):

    docker run --rm --network none -v ~/catalog-gen/cv216-16g:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_opening.py -- \\
        --params /work/params-16g-g1a.json --out /work/out --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

`--check-params` validates the params file without Blender (no `bpy` import) and prints its sha256; `--only A,B` generates a subset;
`--samples N` overrides the render samples; `--no-render` skips the two renders (tests); `--allow-other-blender` is a local dry run
(the receipt carries `"dryRun": true` and the importer's `freeze` MUST refuse any receipt with `dryRun` true or an `imageDigest`
of `local-dry-run`; without the flag the script itself refuses a Blender that is not the pinned 4.2.3). Renders use Cycles (the GPU when BLENDER_GPU allows it, else the CPU; bakes always CPU) with a
fixed seed and thread count; a double render at the same samples is asserted equal in the tests, but only the GLB bytes are pinned.

Model (hinged single leaf, interior): leaf 40 mm in a kasa (frame) of the wall's thickness with a 3 mm reveal, 12 mm stops on the back,
mitred pervaz (architrave) on both faces, three butt hinges, lever on rozet + key rosette on both faces. Handing: the hinge is on the
LEFT (x < 0) seen from the room (+Z) for hand `L`, mirrored for `R` (RoomShell rotates a GLB about the hinge jamb and never mirrors).
`nominal` = the clear opening between the stops (derived from the leaf width, stated in the receipt); the outer size is MEASURED.

CV2-16g2a: a params file with `"set": "cv216-16g-g2a"` (`params-16g-g2a.json`: kind `window` / `balcony`, PVC windows and balcony doors) is validated and
built by `gen_window.py` through the same CLI, receipts and guards (`python3 gen_opening.py --check-params --params params-16g-g2a.json`); its receipts also
carry `studio-3q.webp`, and `scriptSha256` then covers `gen_window.py` too. The door path above is unchanged.

CV2-16g1b-2: a params file with `"set": "cv216-16g-g1b"` (`params-16g-g1b.json`: barn / pocket / PVC sürme sliding doors) is validated and built by
`gen_sliding.py` the same way; its receipts carry `measured.slide` and `scriptSha256` covers `gen_window.py` and `gen_sliding.py`.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys

SCRIPT_NAME = "gen_opening.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)

SET_ID = "cv216-16g-g1a"
WINDOW_SET_ID = "cv216-16g-g2a"  # kind window / balcony, built by gen_window.py
SLIDING_SET_ID = "cv216-16g-g1b"  # barn / pocket / sürme sliding doors, built by gen_sliding.py
BLENDER_VERSION = "4.2.3"
IMAGE_DIGEST_PREFIX = "sha256:"
GENERATOR_TAG = "Renoda gen_opening.py (CV2-16g)"
GEOMETRIES = ("panel6", "flat", "groove3", "shaker4", "halfglass")
HANDS = ("L", "R")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")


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


def _str(v, where):
    if not isinstance(v, str) or not v or len(v) > 80:
        raise ParamsError(f"{where}: non-empty string expected")


def _rgb(v, where):
    if not isinstance(v, list) or len(v) != 3:
        raise ParamsError(f"{where}: [r, g, b] expected")
    for i, c in enumerate(v):
        _num(c, f"{where}[{i}]", 0, 1)


def validate_params(p):
    if isinstance(p, dict) and p.get("set") == WINDOW_SET_ID:  # CV2-16g2a windows and balcony doors: gen_window.py owns that params shape
        import gen_window as W  # noqa: PLC0415

        return W.validate_params(p)
    if isinstance(p, dict) and p.get("set") == SLIDING_SET_ID:  # CV2-16g1b sliding doors: gen_sliding.py owns that params shape
        import gen_sliding as S  # noqa: PLC0415

        return S.validate_params(p)
    _keys(p, ["blender", "set", "licence", "render", "bake", "glassVolume", "geometry", "hardware", "finishes", "looks", "assets"], "params")
    if p["blender"] != BLENDER_VERSION:
        raise ParamsError(f"blender must be {BLENDER_VERSION}")
    if p["set"] != SET_ID:
        raise ParamsError(f"set must be {SET_ID}")
    _keys(p["licence"], ["id", "author", "note"], "licence")
    if p["licence"]["id"] != "CC0-1.0":
        raise ParamsError("licence.id must be CC0-1.0")
    r = p["render"]
    _keys(r, ["px", "samples", "seed", "threads", "webpQuality"], "render")
    _int(r["px"], "render.px", 256, 2048)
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
    _keys(gv, ["thickness", "attenuationDistance", "attenuationColor", "roughness"], "glassVolume")
    _num(gv["thickness"], "glassVolume.thickness", 0.001, 0.02)
    _num(gv["attenuationDistance"], "glassVolume.attenuationDistance", 0.01, 100)
    _rgb(gv["attenuationColor"], "glassVolume.attenuationColor")
    _num(gv["roughness"], "glassVolume.roughness", 0.2, 0.7)
    g = p["geometry"]
    _keys(
        g,
        ["leafHeight", "leafThickness", "gap", "undercut", "edgeRadius", "kasaThickness", "kasaDepth", "stopWidth", "stopThickness",
         "pervazWidth", "pervazThickness", "handleHeight", "backset", "paneThickness", "pervazBothSides"],
        "geometry",
    )
    for k, lo, hi in (("leafHeight", 1.9, 2.2), ("leafThickness", 0.03, 0.05), ("gap", 0.001, 0.006), ("undercut", 0.004, 0.02),
                      ("edgeRadius", 0.0005, 0.004), ("kasaThickness", 0.02, 0.04), ("kasaDepth", 0.1, 0.13), ("stopWidth", 0.008, 0.02),
                      ("stopThickness", 0.008, 0.02), ("pervazWidth", 0.06, 0.08), ("pervazThickness", 0.008, 0.015),
                      ("handleHeight", 0.9, 1.1), ("backset", 0.04, 0.08), ("paneThickness", 0.004, 0.01)):
        _num(g[k], f"geometry.{k}", lo, hi)
    if not isinstance(g["pervazBothSides"], bool):
        raise ParamsError("geometry.pervazBothSides: boolean expected")
    for name, h in p["hardware"].items():
        _keys(h, ["materialName", "color", "roughness", "metallic"], f"hardware.{name}")
        _str(h["materialName"], f"hardware.{name}.materialName")
        _rgb(h["color"], f"hardware.{name}.color")
        _num(h["roughness"], f"hardware.{name}.roughness", 0, 1)
        _num(h["metallic"], f"hardware.{name}.metallic", 0, 1)
        if h["materialName"].startswith("Glass"):
            raise ParamsError("only glass panes may be named Glass*")
    for name, f in p["finishes"].items():
        if f.get("kind") == "paint":
            _keys(f, ["kind", "materialName", "color", "roughness"], f"finishes.{name}")
            _rgb(f["color"], f"finishes.{name}.color")
            _num(f["roughness"], f"finishes.{name}.roughness", 0, 1)
        elif f.get("kind") == "wood":
            _keys(f, ["kind", "materialName", "light", "dark", "across", "along", "roughness", "pore", "ringContrast", "arches", "knots"], f"finishes.{name}")
            _rgb(f["light"], f"finishes.{name}.light")
            _rgb(f["dark"], f"finishes.{name}.dark")
            _num(f["across"], f"finishes.{name}.across", 5, 80)
            _num(f["along"], f"finishes.{name}.along", 0.5, 10)
            if not (isinstance(f["roughness"], list) and len(f["roughness"]) == 2):
                raise ParamsError(f"finishes.{name}.roughness: [lo, hi] expected")
            for i in (0, 1):
                _num(f["roughness"][i], f"finishes.{name}.roughness[{i}]", 0, 1)
            _num(f["pore"], f"finishes.{name}.pore", 0, 1)
            _num(f["ringContrast"], f"finishes.{name}.ringContrast", 0, 1)
            if not isinstance(f["arches"], list) or len(f["arches"]) > 4:
                raise ParamsError(f"finishes.{name}.arches: up to 4 [z0, amp, width] rows")
            for i, a in enumerate(f["arches"]):
                if not isinstance(a, list) or len(a) != 3:
                    raise ParamsError(f"finishes.{name}.arches[{i}]: [z0, amp, width]")
                _num(a[0], "arch z0", -1, 3)
                _num(a[1], "arch amp", -5, 5)
                _num(a[2], "arch width", 0.1, 2)
            if not isinstance(f["knots"], list) or len(f["knots"]) > 4:
                raise ParamsError(f"finishes.{name}.knots: up to 4 [across, along, rx, rz, push] rows")
            for i, k in enumerate(f["knots"]):
                if not isinstance(k, list) or len(k) != 5:
                    raise ParamsError(f"finishes.{name}.knots[{i}]: [across, along, rx, rz, push]")
                _num(k[0], "knot across", -1, 1)
                _num(k[1], "knot along", -1, 3)
                _num(k[2], "knot rx", 0.005, 0.3)
                _num(k[3], "knot rz", 0.005, 0.3)
                _num(k[4], "knot push", -3, 3)
        else:
            raise ParamsError(f"finishes.{name}.kind must be paint or wood")
        _str(f["materialName"], f"finishes.{name}.materialName")
        if f["materialName"].startswith("Glass"):
            raise ParamsError("only glass panes may be named Glass*")
    names = ["Dark", "GlassFrosted"]
    for f in p["finishes"].values():
        names.append(f["materialName"])
        if f["kind"] == "wood":
            names.append(f["materialName"] + "H")  # the horizontal-grain twin
    names += [h["materialName"] for h in p["hardware"].values()]
    if len(set(names)) != len(names):
        raise ParamsError("material names must be unique across finishes, hardware, Dark and GlassFrosted")
    for name, look in p["looks"].items():
        _keys(look, ["geometry", "finish", "hardware", "glass"], f"looks.{name}")
        if look["geometry"] not in GEOMETRIES:
            raise ParamsError(f"looks.{name}.geometry unknown")
        if look["finish"] not in p["finishes"]:
            raise ParamsError(f"looks.{name}.finish unknown")
        if look["hardware"] not in p["hardware"]:
            raise ParamsError(f"looks.{name}.hardware unknown")
        if not isinstance(look["glass"], bool) or look["glass"] != (look["geometry"] == "halfglass"):
            raise ParamsError(f"looks.{name}.glass must be true exactly for halfglass")
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty list expected")
    seen = set()
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "look", "leafWidth", "hand", "kasaBand"], f"assets[{i}]")
        if not isinstance(a["assetId"], str) or not ID_RE.match(a["assetId"]) or a["assetId"] in seen:
            raise ParamsError(f"assets[{i}].assetId invalid or duplicate")
        seen.add(a["assetId"])
        if a["look"] not in p["looks"]:
            raise ParamsError(f"assets[{i}].look unknown")
        if a["leafWidth"] not in (0.76, 0.86, 0.96):
            raise ParamsError(f"assets[{i}].leafWidth must be 0.76, 0.86 or 0.96")
        if a["hand"] not in HANDS:
            raise ParamsError(f"assets[{i}].hand must be L or R")
        if a["kasaBand"] != "10-13":
            raise ParamsError(f"assets[{i}].kasaBand must be 10-13 (engine wall 0.10)")
        cm = int(round(a["leafWidth"] * 100))
        # the catalogue ships the L hand only (the engine mirrors for right swings): L ids end -<cm>, an R variant ends -<cm>-r
        if not a["assetId"].endswith(f"-{cm}" if a["hand"] == "L" else f"-{cm}-r"):
            raise ParamsError(f"assets[{i}].assetId must end with -<leaf cm> (hand L) or -<leaf cm>-r (hand R)")
    return p


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


def derived(g, leaf_w):
    """Derived dimensions (pure): the clear opening between the stops is the stated `nominal`."""
    hw = leaf_w / 2
    ki = hw + g["gap"]
    zh0 = g["undercut"] + g["leafHeight"] + g["gap"]
    return {
        "hw": hw,
        "ki": ki,
        "ko": ki + g["kasaThickness"],
        "z0": g["undercut"],
        "z1": g["undercut"] + g["leafHeight"],
        "zh0": zh0,
        "zh1": zh0 + g["kasaThickness"],
        "yf": (g["kasaDepth"] - g["leafThickness"]) / 2,
        "nominal": {
            "width": round(2 * (ki - g["stopWidth"]), 4),
            "height": round(zh0 - g["stopWidth"], 4),
        },
    }


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_opening: run inside Blender (blender -b --factory-startup -P gen_opening.py -- ...)")
    return C.bpy


def _dd(a):
    out = [a[0]]
    for v in a[1:]:
        if v - out[-1] > 2e-4:
            out.append(v)
    if abs(out[-1] - a[-1]) > 1e-9:
        out[-1] = a[-1]
    return out


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def sd_rrect(x, z, cx, cz, hw, hh, r):
    qx = abs(x - cx) - (hw - r)
    qz = abs(z - cz) - (hh - r)
    return math.hypot(max(qx, 0), max(qz, 0)) + min(max(qx, qz), 0) - r


def slab(name, x0, x1, z0, z1, yf, yb, mat, ch, hf=None, xs_extra=(), zs_extra=()):
    """Closed solid whose front (room-side, -Y) surface follows hf(x,z) = recess depth (+Y), 45 deg edge chamfer `ch`.
    The back face is a coarse 3x3 grid (flat), the sides are n-gons joining the dense front rim to it (keeps the triangle count low)."""
    bmesh = C.bmesh
    xs = _dd(sorted(set([x0, x0 + ch, x1 - ch, x1] + [v for v in xs_extra if x0 < v < x1])))
    zs = _dd(sorted(set([z0, z0 + ch, z1 - ch, z1] + [v for v in zs_extra if z0 < v < z1])))
    nx, nz = len(xs) - 1, len(zs) - 1

    def near(arr, val):
        return min(range(len(arr)), key=lambda i: abs(arr[i] - val))

    bi = [near(xs, v) for v in (x0, x0 + ch, x1 - ch, x1)]
    bj = [near(zs, v) for v in (z0, z0 + ch, z1 - ch, z1)]
    bm = bmesh.new()

    def cham(x, z):
        return max(0.0, ch - min(x - x0, x1 - x, z - z0, z1 - z))

    F = [[bm.verts.new((x, yf + (hf(x, z) if hf else 0.0) + cham(x, z), z)) for z in zs] for x in xs]
    B = [[bm.verts.new((xs[bi[a]], yb - cham(xs[bi[a]], zs[bj[b]]), zs[bj[b]])) for b in range(4)] for a in range(4)]
    for i in range(nx):
        for j in range(nz):
            bm.faces.new((F[i][j], F[i + 1][j], F[i + 1][j + 1], F[i][j + 1]))
    for a in range(3):
        for b in range(3):
            bm.faces.new((B[a][b], B[a][b + 1], B[a + 1][b + 1], B[a + 1][b]))
    for k in range(3):
        lo, hi = bj[k], bj[k + 1]
        bm.faces.new([F[0][j] for j in range(lo, hi + 1)] + [B[0][k + 1], B[0][k]])
        bm.faces.new([F[nx][j] for j in range(hi, lo - 1, -1)] + [B[3][k], B[3][k + 1]])
        lo, hi = bi[k], bi[k + 1]
        bm.faces.new([F[i][0] for i in range(hi, lo - 1, -1)] + [B[k][0], B[k + 1][0]])
        bm.faces.new([F[i][nz] for i in range(lo, hi + 1)] + [B[k + 1][3], B[k][3]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return C.make_obj(name, bm, mat, True, smooth=True, sharp_angle=0.75)


def panel_hf(panels, depth, slope, radius):
    def hf(x, z):
        h = 0.0
        for (cx, cz, hw, hh) in panels:
            d = sd_rrect(x, z, cx, cz, hw, hh, radius)
            if d < 0:
                h = max(h, depth * smoothstep(-d / slope))
        return h

    return hf


def panel_lines(panels, slope, n=8, out=0.003):
    xs, zs = [], []
    for (cx, cz, hw, hh) in panels:
        for sgn, lst, c, hhalf in ((-1, xs, cx, hw), (1, xs, cx, hw), (-1, zs, cz, hh), (1, zs, cz, hh)):
            e = c + sgn * hhalf
            lst.append(e + sgn * out)
            for k in range(0, n + 1):
                lst.append(e - sgn * slope * k / n)
    return xs, zs


def grid_panels(cols_x, rows_z):
    return [((a + b) / 2, (c + d) / 2, (b - a) / 2, (d - c) / 2) for (a, b) in cols_x for (c, d) in rows_z]


def hardware(g, d, M):
    """Levers + rosettes on both faces, key rosette on the room face, three butt hinges on the room face (hinge at x < 0)."""
    box, cyl, sphere = C.box, C.cyl, C.sphere
    fin, dark = M["hw"], M["dark"]
    z = g["handleHeight"]
    x = d["hw"] - g["backset"]
    yf, yb = d["yf"], d["yf"] + g["leafThickness"]
    for tag, y0, s in (("F", yf, -1.0), ("B", yb, 1.0)):  # s = direction away from the leaf
        cyl(f"rozet{tag}", (x, y0 + s * 0.0045, z), 0.0265, 0.009, "y", fin, seg=40, bevel=0.0022)
        cyl(f"rozet_ring{tag}", (x, y0 + s * 0.0095, z), 0.0185, 0.003, "y", fin, seg=32, bevel=0.001)
        cyl(f"neck{tag}", (x, y0 + s * 0.028, z), 0.0092, 0.040, "y", fin, seg=20)
        cyl(f"hub{tag}", (x, y0 + s * 0.0465, z), 0.0125, 0.013, "y", fin, seg=24, bevel=0.002)
        box(f"lever{tag}", (x - 0.050, y0 + s * 0.0505, z), (0.128, 0.0125, 0.0205), fin, bevel=0.0058, segs=3)
        sphere(f"lever_tip{tag}", (x - 0.114, y0 + s * 0.0505, z), 0.0105, fin, seg=14, rings=8, scale=(0.9, 0.62, 1.0))
    zk = z - 0.078
    cyl("rosette", (x, yf - 0.002, zk), 0.0125, 0.0042, "y", fin, seg=28, bevel=0.0012)
    cyl("keyhole", (x, yf - 0.0044, zk + 0.0018), 0.0027, 0.0004, "y", dark, seg=14, bevel=0)
    box("keyslot", (x, yf - 0.0044, zk - 0.0035), (0.0034, 0.0004, 0.011), dark, bevel=0)
    xh = -d["ki"] + (d["ki"] - d["hw"]) / 2
    for k, zc in enumerate((d["z1"] - 0.20, (d["z0"] + d["z1"]) / 2, d["z0"] + 0.25)):
        for s in (-1, 0, 1):
            cyl(f"knuckle{k}{s}", (xh, yf - 0.0012, zc + s * 0.0305), 0.0055, 0.0285, "z", fin, seg=16, bevel=0.0006)
        cyl(f"pin{k}", (xh, yf - 0.0012, zc + 0.0485), 0.0033, 0.003, "z", fin, seg=12)
        box(f"plate{k}", (xh + 0.0165, yf - 0.0006, zc), (0.023, 0.0012, 0.088), fin, bevel=0.0004, segs=1)
        for dz in (-0.03, 0.0, 0.03):
            cyl(f"scr{k}{dz}", (xh + 0.0195, yf - 0.0016, zc + dz), 0.0029, 0.0012, "y", fin, seg=12)
            box(f"scrslot{k}{dz}", (xh + 0.0195, yf - 0.0023, zc + dz), (0.0042, 0.0003, 0.0007), dark, bevel=0)


def frame(g, d, M):
    """Kasa (depth = wall), stops on the back, mitred pervaz on the room face (and the outer face)."""
    box, prism = C.box, C.prism_xz
    kt, wt, ki = g["kasaThickness"], g["kasaDepth"], d["ki"]
    h, zh0 = d["zh1"], d["zh0"]
    box("kasa_L", (-(ki + kt / 2), wt / 2, h / 2), (kt, wt, h), M["kasaV"])
    box("kasa_R", ((ki + kt / 2), wt / 2, h / 2), (kt, wt, h), M["kasaV"])
    box("kasa_head", (0, wt / 2, zh0 + kt / 2), (2 * ki, wt, kt), M["kasaH"])
    sw, st = g["stopWidth"], g["stopThickness"]
    ys = d["yf"] + g["leafThickness"] + st / 2
    box("stop_L", (-(ki - sw / 2), ys, zh0 / 2), (sw, st, zh0), M["kasaV"], bevel=0.001)
    box("stop_R", ((ki - sw / 2), ys, zh0 / 2), (sw, st, zh0), M["kasaV"], bevel=0.001)
    box("stop_H", (0, ys, zh0 - sw / 2), (2 * ki - 2 * sw, st, sw), M["kasaH"], bevel=0.001)
    w, pt = g["pervazWidth"], g["pervazThickness"]
    sides = [(-1.0, 0.0)]  # (direction, face plane): room face y = 0, pervaz towards -Y
    if g["pervazBothSides"]:
        sides.append((1.0, wt))
    for sgn, plane in sides:
        for tag, wd, o0, o1 in (("a", w, 0.0, 0.008), ("b", 0.036, 0.008, pt)):
            ya, yb = sorted((plane + sgn * o0, plane + sgn * o1))
            xo, zo = ki + wd, zh0 + wd
            t = f"{tag}{'F' if sgn < 0 else 'B'}"
            prism(f"pervaz_L{t}", [(-xo, 0), (-ki, 0), (-ki, zh0), (-xo, zo)], ya, yb, M["pervV"], 0.0014)
            prism(f"pervaz_R{t}", [(ki, 0), (xo, 0), (xo, zo), (ki, zh0)], ya, yb, M["pervV"], 0.0014)
            prism(f"pervaz_H{t}", [(-ki, zh0), (ki, zh0), (xo, zo), (-xo, zo)], ya, yb, M["pervH"], 0.0014)


def build_leaf(geom, g, d, M):
    hw, z0, z1, yf, lt, ch = d["hw"], d["z0"], d["z1"], d["yf"], g["leafThickness"], g["edgeRadius"]
    yb = yf + lt
    lw = 2 * hw
    if geom == "panel6":
        st, rb, rt, rm = 0.11, 0.16, 0.11, 0.11
        pw = (lw - 3 * st) / 2
        cols = [(-hw + st, -hw + st + pw), (st / 2, st / 2 + pw)]
        rh = (g["leafHeight"] - rb - rt - 2 * rm) / 3
        rows, z = [], z0 + rb
        for _ in range(3):
            rows.append((z, z + rh))
            z += rh + rm
        pan = grid_panels(cols, rows)
        sl = 0.016
        xs, zs = panel_lines(pan, sl, 8)
        slab("leaf", -hw, hw, z0, z1, yf, yb, M["leaf"], ch, panel_hf(pan, 0.005, sl, 0.028), xs, zs)
    elif geom == "flat":
        slab("leaf", -hw, hw, z0, z1, yf, yb, M["leaf"], ch)
    elif geom == "groove3":
        gz = [1.30, 1.50, 1.70]
        wg, dg = 0.0055, 0.0028

        def hf(x, z):
            for gg in gz:
                dd = abs(z - gg)
                if dd < wg / 2:
                    return dg * (1 - dd / (wg / 2))
            return 0.0

        zs = []
        for gg in gz:
            zs += [gg - wg / 2, gg, gg + wg / 2, gg - wg / 2 - 0.0008, gg + wg / 2 + 0.0008]
        slab("leaf", -hw, hw, z0, z1, yf, yb, M["leaf"], ch, hf, (), zs)
    elif geom == "shaker4":
        st, rb, rt, rm = 0.09, 0.14, 0.09, 0.16
        pw = (lw - 3 * st) / 2
        cols = [(-hw + st, -hw + st + pw), (st / 2, st / 2 + pw)]
        mid = z0 + g["leafHeight"] * 0.44
        rows = [(z0 + rb, mid), (mid + rm, z1 - rt)]
        pan = grid_panels(cols, rows)
        sl = 0.0022
        xs, zs = panel_lines(pan, sl, 3, 0.002)
        slab("leaf", -hw, hw, z0, z1, yf, yb, M["leaf"], ch, panel_hf(pan, 0.007, sl, 0.0015), xs, zs)
    elif geom == "halfglass":
        zs_top = 1.05
        sl = 0.016
        pan = grid_panels([(-hw + 0.11, -0.055), (0.055, hw - 0.11)], [(z0 + 0.16, zs_top - 0.12)])
        xs, zs = panel_lines(pan, sl, 8)
        slab("leaf_lower", -hw, hw, z0, zs_top, yf, yb, M["leaf"], ch, panel_hf(pan, 0.005, sl, 0.028), xs, zs)
        box = C.box
        sw = 0.10
        ow = hw - sw
        top_rail = 0.11
        zg0, zg1 = zs_top, z1 - top_rail
        ym = (yf + yb) / 2
        box("stile_L", (-(hw - sw / 2), ym, (zs_top + z1) / 2), (sw, lt, z1 - zs_top), M["leaf"])
        box("stile_R", ((hw - sw / 2), ym, (zs_top + z1) / 2), (sw, lt, z1 - zs_top), M["leaf"])
        box("rail_T", (0, ym, z1 - top_rail / 2), (2 * ow, lt, top_rail), M["leaf"])
        gh = zg1 - zg0
        pt = g["paneThickness"]
        box("glass", (0, ym, (zg0 + zg1) / 2), (2 * ow + 0.016, pt, gh + 0.016), M["glass"], bevel=0.0006, segs=1)
        bw = 0.011
        for side, (ya, yb_) in (("F", (yf, ym - pt / 2)), ("B", (ym + pt / 2, yb))):
            yc, dd_ = (ya + yb_) / 2, yb_ - ya
            box(f"bead{side}_L", (-ow + bw / 2, yc, (zg0 + zg1) / 2), (bw, dd_, gh), M["leaf"], bevel=0.0008, segs=1)
            box(f"bead{side}_R", (ow - bw / 2, yc, (zg0 + zg1) / 2), (bw, dd_, gh), M["leaf"], bevel=0.0008, segs=1)
            box(f"bead{side}_T", (0, yc, zg1 - bw / 2), (2 * ow - 2 * bw, dd_, bw), M["leaf"], bevel=0.0008, segs=1)
            box(f"bead{side}_B", (0, yc, zg0 + bw / 2), (2 * ow - 2 * bw, dd_, bw), M["leaf"], bevel=0.0008, segs=1)
        gw = 0.022
        ow2 = ow - bw
        pane = (2 * ow2 - 2 * gw) / 3
        for i in (1, 2):
            xb = -ow2 + i * pane + (i - 0.5) * gw
            box(f"bar{i}F", (xb, (yf + ym - pt / 2) / 2 + 0.0003, (zg0 + zg1) / 2), (gw, 0.0132, gh - 2 * bw), M["leaf"], bevel=0.0012)
            box(f"bar{i}B", (xb, (ym + pt / 2 + yb) / 2 - 0.0003, (zg0 + zg1) / 2), (gw, 0.0132, gh - 2 * bw), M["leaf"], bevel=0.0012)


def make_materials(params, look, anchor, seed):
    """Source materials. Paint / hardware / glass are factor materials; wood is a procedural BAKE SOURCE named `<Name>__proc`."""
    fin = params["finishes"][look["finish"]]
    hwr = params["hardware"][look["hardware"]]
    gv = params["glassVolume"]
    M = {}
    if fin["kind"] == "paint":
        p = C.factor_mat(fin["materialName"], fin["color"], fin["roughness"])
        for k in ("leaf", "kasaV", "kasaH", "pervV", "pervH"):
            M[k] = p
    else:
        name = fin["materialName"]
        kw = dict(light=tuple(fin["light"]) + (1,), dark=tuple(fin["dark"]) + (1,), across=fin["across"], along=fin["along"],
                  rough=tuple(fin["roughness"]), seed=seed, pore=fin["pore"], ring_contrast=fin["ringContrast"])
        arches = [tuple(a) for a in fin["arches"]]
        knots = [tuple(k) for k in fin["knots"]]
        v = C.wood_proc_mat(f"{name}__proc", anchor, grain="Z", arches=arches, knots=knots, **kw)
        h = C.wood_proc_mat(f"{name}H__proc", anchor, grain="X", arches=arches, knots=[], **kw)
        M.update(leaf=v, kasaV=v, pervV=v, kasaH=h, pervH=h)
    M["hw"] = C.factor_mat(hwr["materialName"], hwr["color"], hwr["roughness"], hwr["metallic"])
    M["dark"] = C.factor_mat("Dark", (0.005, 0.005, 0.005), 0.9)
    M["glass"] = C.factor_mat("GlassFrosted", (0.93, 0.96, 0.96), gv["roughness"], 0.0, 1.0, 1.45)
    return M


def build_room(g, d, params):
    """Render-only room around the door (non-product objects). Built with the room face at y = 0, then shifted to the wall centre."""
    bpy = _bpy()
    before = set(bpy.context.scene.objects)
    box = C.box
    wt = g["kasaDepth"]
    plaster = _plaster()
    skirt = C.factor_mat("skirt_r", (0.82, 0.82, 0.80), 0.4)
    x0, x1, ceil = -2.6, 2.6, 2.6
    box("floor", (0, -1.05, -0.05), (5.2, 6.5, 0.1), _parquet(), 0, product=False)
    box("ceiling", (0, -2.15, ceil + 0.05), (5.2, 4.3, 0.1), plaster, 0, product=False)
    box("wall_left", (x0 - 0.05, -2.075, ceil / 2), (0.1, 4.15 + wt, ceil), plaster, 0, product=False)
    box("wall_right", (x1 + 0.05, -2.075, ceil / 2), (0.1, 4.15 + wt, ceil), plaster, 0, product=False)
    ko, zh1 = d["ko"], d["zh1"]
    box("wall_L", ((x0 - ko) / 2, wt / 2, ceil / 2), (-ko - x0, wt, ceil), plaster, 0, product=False)
    box("wall_R", ((x1 + ko) / 2, wt / 2, ceil / 2), (x1 - ko, wt, ceil), plaster, 0, product=False)
    box("wall_T", (0, wt / 2, (zh1 + ceil) / 2), (2 * ko, wt, ceil - zh1), plaster, 0, product=False)
    sk_x = d["ki"] + g["pervazWidth"]
    for i, (xa, xb) in enumerate(((x0, -sk_x), (sk_x, x1))):
        box(f"skirt{i}", ((xa + xb) / 2, -0.008, 0.05), (xb - xa, 0.016, 0.10), skirt, 0.002, product=False)
    # corridor behind the door
    box("cor_back", (0, wt + 1.7, 1.3), (5.2, 0.1, 2.6), plaster, 0, product=False)
    box("cor_ceil", (0, wt + 0.85, 2.65), (5.2, 1.7, 0.1), plaster, 0, product=False)
    for sx in (-1, 1):
        box(f"cor_side{sx}", (sx * 2.65, wt + 0.85, 1.3), (0.1, 1.7, 2.6), plaster, 0, product=False)
    for ob in set(bpy.context.scene.objects) - before:
        ob.location.y -= wt / 2


def _plaster():
    return C.plaster_mat()


def _parquet():
    return C.parquet_mat()


def render_room(params, asset, d, seed, samples, path, glass):
    bpy = _bpy()
    g = params["geometry"]
    build_room(g, d, params)
    C.world((0.65, 0.78, 1.0), 0.25)
    C.add_area("key", (-2.45, -1.35, 1.9), (0.1, -0.05, 1.0), 2.0, 300, (1.0, 0.92, 0.82))
    C.add_area("fill", (1.8, -3.65, 2.2), (0, -0.05, 1.0), 3.5, 60, (0.9, 0.95, 1.0))
    C.add_area("corridor", (0.0, 1.3, 1.7), (0, -0.5, 1.2), 1.8, 130 if glass else 60, (1.0, 0.97, 0.92))
    cam_x = 0.95 if asset["hand"] == "L" else -0.95
    C.camera((cam_x, -2.75, 1.5), (0.02 * (1 if asset["hand"] == "L" else -1), -0.05, 1.06), 34)
    C.setup_render(params["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def render_studio(params, asset, d, seed, samples, path):
    bpy = _bpy()
    g = params["geometry"]
    before = set(bpy.context.scene.objects)
    wt = g["kasaDepth"]
    white = C.factor_mat("studio_wall", (0.30, 0.31, 0.33), 0.85)
    floor = C.factor_mat("studio_floor", (0.22, 0.22, 0.23), 0.6)
    ko, zh1 = d["ko"], d["zh1"]
    C.box("floor", (0, 0, -0.05), (7, 7, 0.1), floor, 0, product=False)
    C.box("wall_L", ((-1.2 - ko) / 2, wt / 2, 1.3), (-ko + 1.2, wt, 2.6), white, 0, product=False)
    C.box("wall_R", ((1.2 + ko) / 2, wt / 2, 1.3), (1.2 - ko, wt, 2.6), white, 0, product=False)
    C.box("wall_T", (0, wt / 2, (zh1 + 2.6) / 2), (2 * ko, wt, 2.6 - zh1), white, 0, product=False)
    # lit card behind the door so frosted glass reads
    em, nt, out = C.newmat("card")
    e = C.N(nt, "ShaderNodeEmission")
    e.inputs["Color"].default_value = (1.0, 0.98, 0.95, 1)
    e.inputs["Strength"].default_value = 3.0
    C.finish(nt, out, e.outputs[0])
    C.box("card", (0, wt + 0.9, 1.2), (3.0, 0.02, 3.0), em, 0, product=False)
    for ob in set(bpy.context.scene.objects) - before:
        ob.location.y -= wt / 2
    C.world((0.78, 0.78, 0.80), 0.7)
    C.add_area("key", (-1.9, -2.6, 2.5), (0, -0.05, 1.0), 2.2, 230, (1.0, 0.95, 0.88))
    C.add_area("fill", (2.2, -2.8, 1.6), (0, -0.05, 1.0), 2.8, 70, (0.92, 0.95, 1.0))
    sign = 1 if asset["hand"] == "L" else -1
    C.camera((0.55 * sign, -3.6, 1.2), (0.0, -0.05, 1.02), 38)
    C.setup_render(params["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def generate_asset(params, asset, directory, image_digest, params_sha, script_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    g = params["geometry"]
    look = params["looks"][asset["look"]]
    aid = asset["assetId"]
    seed = C.seed_of(aid)
    d = derived(g, asset["leafWidth"])
    C.reset()
    C.configure_cycles(params["render"], seed, 1)
    anchor = bpy.data.objects.new("door_anchor", None)
    bpy.context.scene.collection.objects.link(anchor)
    M = make_materials(params, look, anchor, seed % 997)
    frame(g, d, M)
    build_leaf(look["geometry"], g, d, M)
    hardware(g, d, M)
    merged = C.merge_by_material()
    if asset["hand"] == "R":
        for ob in merged.values():
            C.mirror_x(ob)
    # bake the wood groups to textures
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
    for ob in export_objs:
        C.shift_y(ob, -g["kasaDepth"] / 2)
    tris = C.tri_count(export_objs)
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(export_objs, raw_glb)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    glb = C.patch_glb(raw, textures, {"thickness": params["glassVolume"]["thickness"], "attenuationDistance": params["glassVolume"]["attenuationDistance"],
                                      "attenuationColor": params["glassVolume"]["attenuationColor"]}, GENERATOR_TAG)
    glb_path = os.path.join(directory, f"{aid}.glb")
    write_exclusive(glb_path, glb)
    stats = C.glb_stats(glb)
    outputs_names = [f"{aid}.glb"]
    if do_render:
        # swap in the render twins of the textured materials, then render
        for ob in export_objs:
            if ob.name in textures:
                ob.data.materials[0] = C.textured_render_mat(ob.name + "_r", tex_dir, ob.name)
        s = samples if samples else params["render"]["samples"]
        render_studio(params, asset, d, seed, s, os.path.join(directory, "studio.webp"))
        render_room(params, asset, d, seed, s, os.path.join(directory, "room.webp"), look["glass"])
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
        "look": asset["look"],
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
            "nominal": d["nominal"],
            "min": stats["min"],
            "max": stats["max"],
            "triangles": stats["triangles"],
            "primitiveMaterials": stats["primitiveMaterials"],
            "extensionsUsed": stats["extensionsUsed"],
            "bake": bake_info,
        },
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


def script_sha(extra=()):
    blob = b""
    for name in (SCRIPT_NAME, "gen_common.py", *extra):
        with open(os.path.join(HERE, name), "rb") as fh:
            blob += fh.read()
    return C.sha256_bytes(blob)


def generate(params_path, out_dir, image_digest, allow_other_blender, only, samples, do_render):
    bpy = _bpy()
    raw, params = read_params(params_path)
    version = bpy.app.version_string.split(" ")[0]
    if version != params["blender"] and not allow_other_blender:
        raise SystemExit(f"gen_opening: Blender {version} is not the pinned {params['blender']} (use the renoda/blender image)")
    if not allow_other_blender and not (image_digest or "").startswith(IMAGE_DIGEST_PREFIX):
        raise SystemExit("gen_opening: --image-digest sha256:… of renoda/blender:4.2.3 is required")
    if os.environ.get("PYTHONHASHSEED") != "0" and not allow_other_blender:
        raise SystemExit("gen_opening: PYTHONHASHSEED=0 is required")
    params_sha = C.sha256_bytes(raw)
    is_window = params["set"] == WINDOW_SET_ID
    is_sliding = params["set"] == SLIDING_SET_ID
    sha = script_sha(("gen_window.py", "gen_sliding.py") if is_sliding else ("gen_window.py",) if is_window else ())
    assets = [a for a in params["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_opening: --only names an unknown assetId")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    for asset in assets:
        t0 = time.time()
        final = os.path.join(out_dir, asset["assetId"])
        if os.path.exists(final):
            raise SystemExit(f"gen_opening: {final} already exists (outputs are never overwritten)")
        directory = os.path.join(out_dir, f".tmp-{asset['assetId']}")
        if os.path.isdir(directory):  # left behind by a crashed run: it was never renamed, so it is incomplete
            shutil.rmtree(directory)
        os.makedirs(directory)
        make = generate_asset
        if is_window:
            import gen_window as W  # noqa: PLC0415

            make = W.generate_asset
        if is_sliding:
            import gen_sliding as S  # noqa: PLC0415

            make = S.generate_asset
        receipt, tris = make(params, asset, directory, image_digest, params_sha, sha, version, samples, do_render, allow_other_blender)
        os.rename(directory, final)
        print(json.dumps({"assetId": asset["assetId"], "seconds": round(time.time() - t0, 1), "triangles": tris, "measured": receipt["measured"]["outer"],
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
