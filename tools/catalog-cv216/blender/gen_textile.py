"""CV2-16g3a curtain generator (tül and fon pairs). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Blender is a build tool only: this script runs headless (pinned image `renoda/blender:4.2.3` for the frozen run) and writes, per asset,

    <out>/<assetId>/<assetId>.glb   glTF Y-up, metres, +Z toward the room, origin bottom-centre (x-centred, min y = 0 at the hem, bbox z-centre 0)
    <out>/<assetId>/studio.webp     studio render (Cycles CPU, fixed seed/threads, no denoise)
    <out>/<assetId>/room.webp       the pair hanging in a window wall with daylight
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, blender, imageDigest, outputs[{path, sha256, bytes}], measured}

Server run (owner's SSH pane, no sudo, no network):

    docker run --rm --network none -v ~/catalog-gen/cv216-16g:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_textile.py -- \\
        --params /work/params-16g-g3a.json --out /work/out-g3a --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

CLI, receipt, atomic `.tmp-<id>` directories, the strict pinned-Blender guard and `--allow-other-blender` (dry run: receipt `"dryRun": true`,
`imageDigest` `local-dry-run`, the importer's `freeze` refuses it) are the same as `gen_opening.py`; `--check-params` validates without `bpy`.

Model (one GLB per pair, two panels split at the centre with a 0-3 cm overlap; NO rod in the GLB):

* Fold model of the approved prototype: the fabric centre line is integrated from a tangent angle theta(u) = theta0 cos(phi) so the fabric length
  is conserved (fullness 1/2, 1/2.5, 1/3 sets the real fabric length), the fold depth is scaled to the pile's band (8-10 / 6-8 / 4-6 cm), period and
  amplitude jitter 15-20 % per fold (seeded per assetId), the top is pinched to the heading, the hem is damped, weighted (8-10 cm, own material with a
  stitch line) and hangs with a small sag and a hand-made wobble.
* Headings: `buzgu` (pleat tape band at the top, the tape top is the heading top), `kruse` (rings ID 40 mm every 10 cm, ring top = heading top),
  `wave` (S-folds up to a carrier every 9 cm, carrier top = heading top).
* Origin: bottom-centre. Height = hem to the TOP of the heading (the engine puts that top on the rod line). The bbox is recentred in z; the offset
  of the rod line from the new origin is `rodOffsetZ` in the receipt, `headingTopToRingCentre` is the distance from the heading top down to the rod
  axis (ring centre for kruşe, 0 for the other headings).
* Materials: tül = alphaMode BLEND, baseColorFactor alpha exactly 0.85, base colour texture with alpha (weave and slubs), no transmission, double
  sided, no ORM/normal. Fon = opaque, KHR_materials_sheen (kadife: sheen colour toward the edge colour, roughness 0.7 + baked nap; keten: low
  sheen), baked base colour + ORM + normal. Textures are tileable and synthesised with numpy (no Cycles bake), then embedded by `patch_glb`.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import re
import shutil
import sys

SCRIPT_NAME = "gen_textile.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)

SET_ID = "cv216-16g-g3a"
BLENDER_VERSION = "4.2.3"
IMAGE_DIGEST_PREFIX = "sha256:"
GENERATOR_TAG = "Renoda gen_textile.py (CV2-16g3a)"
HEADINGS = ("buzgu", "kruse", "wave")
KINDS = ("sheer", "linen", "velvet")
WIDTHS = (1.4, 2.0, 2.8)
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
MAX_TRIANGLES = 25000
# mirror of apps/web/src/editor/three/glassMaterial.ts (GLASS_WORDS / FRAME_WORDS); the tests re-derive it from that file
GLASS_WORDS = ("glass", "glazing", "glazed", "pane", "panes", "cam", "cami")
FRAME_WORDS = ("frame", "frames", "framing", "border", "trim", "edge", "handle", "seal", "gasket", "cerceve", "çerçeve", "kasa", "kenar")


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


def name_words(name):
    """Words of a material name as the web's `nameWords` splits them (camelCase, digits, separators), lower-cased."""
    s = re.sub(r"([a-zçğıöşü\d])([A-ZÇĞİÖŞÜ])", r"\1 \2", name)
    s = re.sub(r"([A-ZÇĞİÖŞÜ])([A-ZÇĞİÖŞÜ][a-zçğıöşü])", r"\1 \2", s)
    parts = re.split(r"[^A-Za-zÇĞİÖŞÜçğıöşü\d]+|(?<=[A-Za-zÇĞİÖŞÜçğıöşü])(?=\d)|(?<=\d)(?=[A-Za-zÇĞİÖŞÜçğıöşü])", s)
    return [w.lower().replace("ı", "i") for w in parts if w]


def looks_like_glass(name):
    words = name_words(name)
    idx = next((i for i, w in enumerate(words) if w in GLASS_WORDS or w.startswith("glass") or w.startswith("glaz")), -1)
    return idx >= 0 and not any(w in FRAME_WORDS for w in words[idx + 1 :])


def validate_params(p):
    _keys(p, ["blender", "set", "licence", "render", "bake", "geometry", "piles", "headings", "tape", "ring", "carrier", "fabrics", "looks", "assets"], "params")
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
    _keys(b, ["tileM", "baseColorPx", "ormPx", "hemPx", "jpegQuality", "reliefM"], "bake")
    if not isinstance(b["tileM"], list) or len(b["tileM"]) != 2:
        raise ParamsError("bake.tileM: [u, v] metres expected")
    _num(b["tileM"][0], "bake.tileM[0]", 0.2, 2.0)
    _num(b["tileM"][1], "bake.tileM[1]", 0.2, 2.0)
    for k, lo, hi in (("baseColorPx", 256, 2048), ("ormPx", 256, 1024), ("hemPx", 64, 512)):
        _int(b[k], f"bake.{k}", lo, hi)
        if b[k] & (b[k] - 1):
            raise ParamsError(f"bake.{k}: power of two expected")
    if b["baseColorPx"] % b["ormPx"] and b["ormPx"] % b["baseColorPx"]:
        raise ParamsError("bake.ormPx must divide or be divided by baseColorPx")
    if b["ormPx"] > b["baseColorPx"]:
        raise ParamsError("bake.ormPx must not exceed baseColorPx")
    _int(b["jpegQuality"], "bake.jpegQuality", 50, 100)
    _num(b["reliefM"], "bake.reliefM", 0, 0.01)
    g = p["geometry"]
    _keys(g, ["length", "hemHeight", "overlapM", "pairGap", "jitter", "sagM", "wobbleM", "colsPerFold", "floorGap", "maxDepth", "maxTriangles"], "geometry")
    _num(g["length"], "geometry.length", 2.4, 2.7)
    _num(g["hemHeight"], "geometry.hemHeight", 0.08, 0.10)
    for k in ("overlapM", "jitter"):
        if not isinstance(g[k], list) or len(g[k]) != 2:
            raise ParamsError(f"geometry.{k}: [lo, hi] expected")
    _num(g["overlapM"][0], "geometry.overlapM[0]", 0, 0.03)
    _num(g["overlapM"][1], "geometry.overlapM[1]", g["overlapM"][0], 0.03)
    _num(g["jitter"][0], "geometry.jitter[0]", 0.15, 0.20)
    _num(g["jitter"][1], "geometry.jitter[1]", g["jitter"][0], 0.20)
    _num(g["pairGap"], "geometry.pairGap", 0.005, 0.03)
    _num(g["sagM"], "geometry.sagM", 0, 0.006)
    _num(g["wobbleM"], "geometry.wobbleM", 0, 0.004)
    _int(g["colsPerFold"], "geometry.colsPerFold", 6, 20)
    _num(g["floorGap"], "geometry.floorGap", 0, 0.03)
    _num(g["maxDepth"], "geometry.maxDepth", 0.05, 0.20)
    _int(g["maxTriangles"], "geometry.maxTriangles", 1000, MAX_TRIANGLES)
    if sorted(p["piles"]) != ["2", "2.5", "3"]:
        raise ParamsError("piles: keys must be exactly 2, 2.5, 3")
    prev = 1.0
    for key in ("2", "2.5", "3"):
        band = p["piles"][key]
        if not isinstance(band, list) or len(band) != 2:
            raise ParamsError(f"piles.{key}: [lo, hi] metres expected")
        _num(band[0], f"piles.{key}[0]", 0.02, 0.12)
        _num(band[1], f"piles.{key}[1]", band[0], 0.12)
        if band[1] >= prev:
            raise ParamsError("fold depth must fall as the pile gets denser")
        prev = band[1]
    h = p["headings"]
    _keys(h, list(HEADINGS), "headings")
    for name, hd in h.items():
        _keys(hd, ["periodM", "pinch", "taper", "hemDamp", "drift", "tape"], f"headings.{name}")
        _num(hd["periodM"], f"headings.{name}.periodM", 0.06, 0.25)
        _num(hd["pinch"], f"headings.{name}.pinch", 0.05, 1.0)
        _num(hd["taper"], f"headings.{name}.taper", 0.05, 0.4)
        _num(hd["hemDamp"], f"headings.{name}.hemDamp", 0.5, 1.0)
        _num(hd["drift"], f"headings.{name}.drift", 0, 0.01)
        if not isinstance(hd["tape"], bool):
            raise ParamsError(f"headings.{name}.tape: boolean expected")
    _keys(p["tape"], ["materialName", "heightM"], "tape")
    _str(p["tape"]["materialName"], "tape.materialName")
    _num(p["tape"]["heightM"], "tape.heightM", 0.02, 0.06)
    _keys(p["ring"], ["materialName", "innerDiameterM", "tubeM", "pitchM", "color", "roughness", "metallic"], "ring")
    _str(p["ring"]["materialName"], "ring.materialName")
    _num(p["ring"]["innerDiameterM"], "ring.innerDiameterM", 0.03, 0.05)
    _num(p["ring"]["tubeM"], "ring.tubeM", 0.002, 0.006)
    _num(p["ring"]["pitchM"], "ring.pitchM", 0.08, 0.15)
    _rgb(p["ring"]["color"], "ring.color")
    _num(p["ring"]["roughness"], "ring.roughness", 0, 1)
    _num(p["ring"]["metallic"], "ring.metallic", 0, 1)
    _keys(p["carrier"], ["materialName", "pitchM", "sizeM", "color", "roughness"], "carrier")
    _str(p["carrier"]["materialName"], "carrier.materialName")
    _num(p["carrier"]["pitchM"], "carrier.pitchM", 0.07, 0.12)
    if not isinstance(p["carrier"]["sizeM"], list) or len(p["carrier"]["sizeM"]) != 3:
        raise ParamsError("carrier.sizeM: [x, y, z] expected")
    for i, v in enumerate(p["carrier"]["sizeM"]):
        _num(v, f"carrier.sizeM[{i}]", 0.004, 0.03)
    _rgb(p["carrier"]["color"], "carrier.color")
    _num(p["carrier"]["roughness"], "carrier.roughness", 0, 1)
    if abs(h["kruse"]["periodM"] - p["ring"]["pitchM"]) > 1e-9:
        raise ParamsError("headings.kruse.periodM must equal ring.pitchM (one ring per fold)")
    if abs(h["wave"]["periodM"] - 2 * p["carrier"]["pitchM"]) > 1e-9:
        raise ParamsError("headings.wave.periodM must be twice carrier.pitchM (a carrier at each fold crossing)")
    if not (h["buzgu"]["tape"] and not h["kruse"]["tape"] and not h["wave"]["tape"]):
        raise ParamsError("only the buzgu heading has a tape")
    names = [p["tape"]["materialName"], p["ring"]["materialName"], p["carrier"]["materialName"]]
    fabric_keys = {
        "sheer": ["kind", "materialName", "hemMaterialName", "weaveM", "slub", "baseAlpha", "alpha"],
        "linen": ["kind", "materialName", "hemMaterialName", "weaveM", "roughness", "sheenLighten", "sheenStrength", "sheenRoughness"],
        "velvet": ["kind", "materialName", "hemMaterialName", "roughness", "sheenRoughness", "napStrength"],
    }
    for name, f in p["fabrics"].items():
        kind = f.get("kind")
        if kind not in KINDS:
            raise ParamsError(f"fabrics.{name}.kind must be one of {KINDS}")
        _keys(f, fabric_keys[kind], f"fabrics.{name}")
        _str(f["materialName"], f"fabrics.{name}.materialName")
        _str(f["hemMaterialName"], f"fabrics.{name}.hemMaterialName")
        names += [f["materialName"], f["hemMaterialName"]]
        if kind == "sheer":
            _num(f["weaveM"], f"fabrics.{name}.weaveM", 0.001, 0.006)
            _num(f["slub"], f"fabrics.{name}.slub", 0, 1.5)
            _num(f["baseAlpha"], f"fabrics.{name}.baseAlpha", 0.1, 0.8)
            if f["alpha"] != 0.85:
                raise ParamsError(f"fabrics.{name}.alpha must be exactly 0.85 (the web treats opacity < 0.9 as glass: no shadow)")
        elif kind == "linen":
            _num(f["weaveM"], f"fabrics.{name}.weaveM", 0.001, 0.006)
            _num(f["roughness"], f"fabrics.{name}.roughness", 0.5, 1)
            _num(f["sheenLighten"], f"fabrics.{name}.sheenLighten", 0, 1)
            _num(f["sheenStrength"], f"fabrics.{name}.sheenStrength", 0, 0.5)
            _num(f["sheenRoughness"], f"fabrics.{name}.sheenRoughness", 0.3, 0.6)
        else:
            _num(f["roughness"], f"fabrics.{name}.roughness", 0.5, 1)
            _num(f["sheenRoughness"], f"fabrics.{name}.sheenRoughness", 0.6, 0.8)
            _num(f["napStrength"], f"fabrics.{name}.napStrength", 0, 1)
    if len(set(names)) != len(names):
        raise ParamsError("material names must be unique across fabrics, hems, tape, ring and carrier")
    for n in names:
        if looks_like_glass(n):
            raise ParamsError(f"material name {n!r} would be classed as glass by the web (isGlassName)")
    for name, look in p["looks"].items():
        _keys(look, ["fabric", "heading", "fullness", "colours"], f"looks.{name}")
        if look["fabric"] not in p["fabrics"]:
            raise ParamsError(f"looks.{name}.fabric unknown")
        if look["heading"] not in HEADINGS:
            raise ParamsError(f"looks.{name}.heading unknown")
        if look["fullness"] not in (2, 2.5, 3):
            raise ParamsError(f"looks.{name}.fullness must be 2, 2.5 or 3")
        kind = p["fabrics"][look["fabric"]]["kind"]
        if (look["heading"] == "wave") != (kind == "velvet"):
            raise ParamsError(f"looks.{name}: velvet hangs on wave, other fabrics on buzgu or kruse")
        if not look["colours"]:
            raise ParamsError(f"looks.{name}.colours: non-empty expected")
        for cname, c in look["colours"].items():
            if not ID_RE.match(cname):
                raise ParamsError(f"looks.{name}.colours.{cname}: id-safe name expected")
            _keys(c, ["color", "edge"] if kind == "velvet" else ["color"], f"looks.{name}.colours.{cname}")
            _rgb(c["color"], f"looks.{name}.colours.{cname}.color")
            if kind == "velvet":
                _rgb(c["edge"], f"looks.{name}.colours.{cname}.edge")
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty list expected")
    seen = set()
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "look", "colour", "width", "length"], f"assets[{i}]")
        if not isinstance(a["assetId"], str) or not ID_RE.match(a["assetId"]) or a["assetId"] in seen:
            raise ParamsError(f"assets[{i}].assetId invalid or duplicate")
        seen.add(a["assetId"])
        if a["look"] not in p["looks"]:
            raise ParamsError(f"assets[{i}].look unknown")
        if a["colour"] not in p["looks"][a["look"]]["colours"]:
            raise ParamsError(f"assets[{i}].colour unknown for the look")
        if a["width"] not in WIDTHS:
            raise ParamsError(f"assets[{i}].width must be one of {WIDTHS}")
        if a["length"] != g["length"]:
            raise ParamsError(f"assets[{i}].length must equal geometry.length")
        if a["assetId"] != asset_id_of(a):
            raise ParamsError(f"assets[{i}].assetId must be {asset_id_of(a)}")
    return p


def asset_id_of(a):
    return f"perde-{a['look']}-{a['colour']}-{int(round(a['width'] * 100))}"


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


def materials_of(params, look):
    """Names and roles of the materials one look uses: [(role, materialName)] in a fixed order."""
    fab = params["fabrics"][look["fabric"]]
    out = [("body", fab["materialName"]), ("hem", fab["hemMaterialName"])]
    if look["heading"] == "buzgu":
        out.append(("tape", params["tape"]["materialName"]))
    elif look["heading"] == "kruse":
        out.append(("ring", params["ring"]["materialName"]))
    else:
        out.append(("carrier", params["carrier"]["materialName"]))
    return out


def fold_depth_target(params, fullness):
    lo, hi = params["piles"][f"{fullness:g}"]
    return (lo + hi) / 2


# ------------------------------------------------------------------------------------ textures (numpy, needs no bpy)


def _np():
    import numpy as np  # noqa: PLC0415 - Blender ships numpy

    return np


def vnoise(seed, h, w, cu, cv):
    """Periodic value noise in [0, 1]: a cu x cv lattice, smoothstep-interpolated, wrapping in both directions (tileable)."""
    np = _np()
    lat = np.random.default_rng(seed).random((cv, cu))
    ys = (np.arange(h) + 0.5) * cv / h
    xs = (np.arange(w) + 0.5) * cu / w
    y0, x0 = np.floor(ys).astype(int), np.floor(xs).astype(int)
    fy, fx = ys - y0, xs - x0
    fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
    y0, x0 = y0 % cv, x0 % cu
    y1, x1 = (y0 + 1) % cv, (x0 + 1) % cu
    a, b, c, d = lat[np.ix_(y0, x0)], lat[np.ix_(y0, x1)], lat[np.ix_(y1, x0)], lat[np.ix_(y1, x1)]
    top = a + (b - a) * fx[None, :]
    bot = c + (d - c) * fx[None, :]
    return top + (bot - top) * fy[:, None]


def fbm(seed, h, w, cu, cv, octaves=3, gain=0.5):
    np = _np()
    tot, amp, acc = 0.0, 1.0, np.zeros((h, w))
    for o in range(octaves):
        acc += amp * vnoise(seed + 17 * o, h, w, max(1, cu * 2**o), max(1, cv * 2**o))
        tot += amp
        amp *= gain
    return acc / tot


def qramp(a, qlo, qhi):
    np = _np()
    lo, hi = np.quantile(a, [qlo, qhi])
    return np.clip((a - lo) / (hi - lo + 1e-9), 0.0, 1.0)


def _cells(scale_per_m, extent, lo=2):
    return max(lo, int(round(scale_per_m * extent)))


def fabric_field(kind, fab, seed, h, w, tu, tv, v0, hem_height=None):
    """Tileable fields of one fabric tile of tu x tv metres starting at height v0 (rows bottom-up): dict of float arrays
    mix (colour darkening 0..1), alpha (sheer only), rough, height. `hem_height` set -> the weighted hem layer with its stitch line."""
    np = _np()
    u = (np.arange(w) + 0.5) / w * tu
    v = v0 + (np.arange(h) + 0.5) / h * tv
    out = {}

    def stitch_line():
        ht = hem_height - 0.003
        pitch = tu / max(1, round(tu / 0.0045))
        line = np.clip((0.0012 - np.abs(v - ht)) / (0.0012 - 0.0004), 0.0, 1.0)
        dash = np.clip((np.sin(2 * math.pi * u / pitch) + 0.2) / 0.4, 0.0, 1.0)
        return line[:, None] * dash[None, :]

    if kind == "sheer":
        nu, nv = max(2, round(tu / fab["weaveM"])), max(2, round(tv / fab["weaveM"]))
        cov = (np.abs(np.sin(np.pi * nu * u / tu))[None, :] + np.abs(np.sin(np.pi * nv * (v - v0) / tv + 0.7))[:, None]) / 2.0
        cov = 0.28 + 0.72 * cov
        s1 = qramp(fbm(seed + 1, h, w, 2, _cells(95, tv)), 0.84, 0.94)
        s2 = 0.6 * qramp(fbm(seed + 2, h, w, _cells(60, tu), _cells(3, tv), 2), 0.88, 0.96)
        sl = np.maximum(s1, s2) * fab["slub"]
        cloud = fbm(seed + 3, h, w, 2, 2, 3)
        alpha = cov * fab["baseAlpha"] + sl * 0.42 + (cloud - 0.5) * 0.12
        mix = np.clip(sl * 0.55, 0.0, 1.0)
        if hem_height is not None:
            st = stitch_line()
            alpha = np.maximum(alpha, 0.92)
            alpha = np.maximum(alpha, st)
            mix = np.maximum(mix, st * 0.5)
        out.update(mix=mix, alpha=np.clip(alpha, 0.0, 1.0), rough=np.full((h, w), 0.92), height=None)
    elif kind == "linen":
        nu, nv = max(2, round(tu / fab["weaveM"])), max(2, round(tv / fab["weaveM"]))
        wv = np.sin(np.pi * nu * u / tu)[None, :] * np.sin(np.pi * nv * (v - v0) / tv + 1.0)[:, None]
        slub = qramp(fbm(seed + 1, h, w, _cells(2.5, tu), _cells(140, tv)), 0.35, 0.95)
        slub2 = 0.6 * qramp(fbm(seed + 2, h, w, _cells(80, tu), _cells(3, tv), 2), 0.5, 0.9)
        cloud = fbm(seed + 3, h, w, 2, 2, 3)
        cv = np.clip(np.maximum(slub, slub2) * 0.55 + cloud * 0.35, 0.0, 1.0)
        height = wv * 0.5 + slub * 0.7
        rough = fab["roughness"] + (cloud - 0.5) * 0.08
        if hem_height is not None:
            st = stitch_line()
            cv = np.maximum(cv, st * 0.9)
            height = height - st * 1.2 + 0.4
        out.update(mix=cv, alpha=None, rough=rough, height=height)
    else:
        crush = fbm(seed + 1, h, w, _cells(9, tu), _cells(3, tv), 4)
        nap = fbm(seed + 2, h, w, min(w // 2, 512), min(h // 2, 512), 2)
        tone = qramp(crush, 0.05, 0.95)
        rough = fab["roughness"] + 0.12 * (tone - 0.5)
        height = nap * fab["napStrength"]
        mix = tone
        if hem_height is not None:
            st = stitch_line()
            mix = np.clip(tone * 0.8, 0.0, 1.0)
            height = height - st * 1.0
            out["stitch"] = st
        out.update(mix=mix, nap=nap, alpha=None, rough=rough, height=height)
    return out


def colourize(kind, field, color, hem):
    """Linear RGB (h, w, 3) of a fabric tile from its fields and the base colour."""
    np = _np()
    c = np.array(color, dtype=np.float64)
    m = field["mix"][..., None]
    if kind == "sheer":
        return c * (1 - m) + c * np.array([0.78, 0.74, 0.62]) * m
    if kind == "linen":
        return c * (1 - m) + c * np.array([0.72, 0.70, 0.66]) * m
    tone = 0.78 + 0.55 * m
    rgb = c * tone * (0.92 + 0.16 * field["nap"][..., None])
    if hem:
        rgb = rgb * (1.0 - 0.45 * field["stitch"][..., None])
    return rgb


def _down(a, f):
    if f == 1:
        return a
    h, w = a.shape[:2]
    return a.reshape(h // f, f, w // f, f, *a.shape[2:]).mean(axis=(1, 3))


def synth_textures(kind, fab, color, seed, tile, base_px, orm_px, hem_px, hem_height, relief, jpeg_q, tex_dir, mat_name, hem_name):
    """Tileable base colour (+ ORM + normal for fon) of the body tile and the hem strip. Writes the files the render twin loads and returns
    ({materialName: {"baseColor": (bytes, mime), ["orm": ..., "normal": ...]}}, info)."""
    np = _np()
    os.makedirs(tex_dir, exist_ok=True)
    tu, tv = tile
    result, info = {}, {}
    for name, hem, h, w, ttv, v0, sd in (
        (mat_name, False, base_px, base_px, tv, hem_height, seed),
        (hem_name, True, hem_px, base_px, hem_height, 0.0, seed + 101),
    ):
        field = fabric_field(kind, fab, sd, h, w, tu, ttv, v0, hem_height if hem else None)
        lin = colourize(kind, field, color, hem)
        srgb = C.srgb_encode(lin)
        if kind == "sheer":
            rgba = np.concatenate([srgb, field["alpha"][..., None]], axis=-1)
            blob = C.png_encode(np.clip(np.rint(rgba * 255.0), 0, 255).astype(np.uint8))
            with open(os.path.join(tex_dir, f"{name}_basecolor.png"), "wb") as fh:
                fh.write(blob)
            result[name] = {"baseColor": (blob, "image/png")}
            info[name] = {"basePx": [w, h]}
            continue
        f = base_px // orm_px
        oh, ow = h // f, w // f
        rough = _down(np.clip(field["rough"], 0.0, 1.0), f)
        nrm = C.normal_from_height(_down(field["height"], f), tu / ow, ttv / oh, relief)
        orm = np.zeros((oh, ow, 3), dtype=np.float32)
        orm[..., 0] = 1.0
        orm[..., 1] = rough
        files = {}
        for key, arr, ext, fmt, q in (("baseColor", srgb.astype(np.float32), "jpg", "JPEG", jpeg_q), ("orm", orm, "jpg", "JPEG", 95), ("normal", nrm, "jpg", "JPEG", 95)):
            suffix = {"baseColor": "basecolor", "orm": "orm", "normal": "normal"}[key]
            path = os.path.join(tex_dir, f"{name}_{suffix}.{ext}")
            files[key] = (C._save_image(arr, path, fmt, q), "image/jpeg")
        result[name] = files
        info[name] = {"basePx": [w, h], "ormPx": [ow, oh]}
    return result, info


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_textile: run inside Blender (blender -b --factory-startup -P gen_textile.py -- ...)")
    return C.bpy


def solve_theta(f):
    """theta0 such that mean(cos(theta0 cos(phi))) == 1 / f (the fabric length is f times the hung width)."""

    def mean_cos(t):
        n = 256
        return sum(math.cos(t * math.cos(2 * math.pi * (i + 0.5) / n)) for i in range(n)) / n

    lo, hi = 0.0, 2.3
    for _ in range(50):
        mid = (lo + hi) / 2
        if mean_cos(mid) > 1.0 / f:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def natural_depth(th0, period, cols=96):
    """Peak-to-peak lateral depth (m) of one un-jittered fold of the given period."""
    y, lo, hi = 0.0, 0.0, 0.0
    for c in range(cols):
        phi = 2 * math.pi * (c + 0.5) / cols
        y += math.sin(th0 * math.cos(phi)) * period / cols
        lo, hi = min(lo, y), max(hi, y)
    return hi - lo


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def z_rows(total, hem_h, tape_h):
    """Row offsets below the fabric top (0 = top edge); the tape and hem boundaries are rows of their own."""
    top = [0.0, 0.012, 0.03, 0.055, 0.085, 0.12, 0.16]
    if tape_h:
        top.append(tape_h)
    lo, hi = 0.2, total - 0.30
    mid = [lo + (hi - lo) * i / 8 for i in range(9)]
    hem = [total - hem_h, total - 0.062, total - 0.035, total - 0.015, total]
    rows = []
    for r in sorted(set(round(t, 5) for t in top + mid + hem)):
        if not rows or r - rows[-1] >= 0.006 or r in (tape_h, total - hem_h, total):
            if rows and r - rows[-1] < 0.006:
                rows.pop()  # keep the structural row, drop its too-close neighbour
            rows.append(r)
    return rows


def fabric_panel(name, mats, x0, x1, fullness, depth, heading, g, ztop, zbot, tape_h, rnd, tile, y_rail, u_off, jitter):
    """One panel. `mats` = {"body": mat, "hem": mat, "tape": mat|None}. Returns (objects, top-row points [(x, y)] per fold column, cols per fold)."""
    hd = heading
    period, cols = hd["periodM"], g["colsPerFold"]
    width = x1 - x0
    nf = max(2, round(width / period))
    lam = [1 + jitter * rnd.uniform(-1, 1) for _ in range(nf)]
    s = sum(lam)
    lam = [v * width * fullness / s for v in lam]
    th0 = solve_theta(fullness)
    amp = depth / natural_depth(th0, period * fullness)  # the arc length of one fold is period x fullness
    pts = [(0.0, 0.0, 0.0)]
    x = y = u = 0.0
    for k in range(nf):
        thk = th0 * (1 + jitter * rnd.uniform(-1, 1))
        for c in range(cols):
            phi = 2 * math.pi * (c + 0.5) / cols
            th = thk * math.cos(phi)
            du = lam[k] / cols
            x += math.cos(th) * du
            y += math.sin(th) * du
            u += du
            pts.append((x, y * amp, u))
    sc = width / x
    pts = [(x0 + p[0] * sc, p[1], p[2]) for p in pts]
    total = ztop - zbot
    hem_h = g["hemHeight"]
    rows = z_rows(total, hem_h, tape_h)
    j_tape = rows.index(round(tape_h, 5)) if tape_h else 0
    j_hem = rows.index(round(total - hem_h, 5))
    seed_ph = rnd.uniform(0, 6.28)
    pinch, taper, hem_damp, drift = hd["pinch"], hd["taper"], hd["hemDamp"], hd["drift"]
    grid = []
    for px, py, pu in pts:
        col = []
        for j, dz in enumerate(rows):
            m = pinch + (1 - pinch) * smooth(dz / taper)
            m *= 1 - (1 - hem_damp) * smooth((dz - (total - 0.14)) / 0.12)
            n1 = 0.07 * math.sin(pu * 41.0 + dz * 2.3 + seed_ph) + 0.05 * math.sin(pu * 97.0 - dz * 5.1 + seed_ph * 2)
            xx = px + drift * math.sin(dz * 2.6 + pu * 3.7 + seed_ph) * smooth(dz / 0.4)
            col.append([xx, y_rail + py * m * (1 + n1), ztop - dz])
        grid.append(col)
    # hem line: a hand-made wobble plus a small sag between the fold supports, all >= 0 and exactly 0 at its lowest point
    mean_lam = width * fullness / nf
    wob = []
    for _, _, pu in pts:
        wob.append(g["wobbleM"] * (0.5 + 0.5 * math.sin(pu * 13.0 + seed_ph)) + 0.6 * g["wobbleM"] * (0.5 + 0.5 * math.sin(pu * 31.0))
                   + g["sagM"] * (0.5 + 0.5 * math.cos(2 * math.pi * pu / mean_lam)))
    lowest = min(wob)
    for i in range(len(pts)):
        grid[i][-1][2] += wob[i] - lowest
    objs = []
    tu_tile, tv_tile = tile
    groups = []
    if tape_h:
        groups.append(("tape", 0, j_tape))
    groups.append(("body", j_tape, j_hem))
    groups.append(("hem", j_hem, len(rows) - 1))
    bmesh = C.bmesh
    for key, j0, j1 in groups:
        bm = bmesh.new()
        uvl = bm.loops.layers.uv.new("UVMap")
        verts = [[bm.verts.new(grid[i][j]) for j in range(j0, j1 + 1)] for i in range(len(pts))]
        for i in range(len(pts) - 1):
            for jj in range(j1 - j0):
                f = bm.faces.new((verts[i][jj], verts[i][jj + 1], verts[i + 1][jj + 1], verts[i + 1][jj]))
                for lp, (ii, jr) in zip(f.loops, ((i, jj), (i, jj + 1), (i + 1, jj + 1), (i + 1, jj))):
                    dz = rows[j0 + jr]
                    uu = (pts[ii][2] + u_off) / tu_tile
                    vv = (total - dz) / hem_h if key == "hem" else (total - hem_h - dz) / tv_tile
                    lp[uvl].uv = (uu, vv)
        objs.append(C.make_obj(f"{name}_{key}", bm, mats[key], True, smooth=True, sharp_angle=3.2))
    return objs, [(grid[i][0][0], grid[i][0][1]) for i in range(len(pts))], cols


def build_pair(params, look, asset, M, rnd):
    """Builds the pair in rod-line coordinates (rod axis = x at y 0, z 0; room toward -y). Returns the heading geometry facts."""
    g = params["geometry"]
    hdn = look["heading"]
    hd = params["headings"][hdn]
    width = asset["width"]
    fullness = look["fullness"]
    depth = fold_depth_target(params, fullness)
    jitter = rnd.uniform(*g["jitter"])
    overlap = rnd.uniform(*g["overlapM"])
    tape_h = params["tape"]["heightM"] if hd["tape"] else 0.0
    ring_r = params["ring"]["tubeM"]
    ring_R = params["ring"]["innerDiameterM"] / 2 + ring_r
    if hdn == "kruse":  # the rod runs through the rings; the heading top is the ring top, the fabric hangs from the ring bottom
        top_above, ztop = ring_R + ring_r, -(ring_R + ring_r) + 0.001
    elif hdn == "wave":  # carriers straddle the fabric edge; the heading top is the carrier top
        top_above, ztop = params["carrier"]["sizeM"][2] / 2, 0.0
    else:  # the pleat tape top is the fabric top is the heading top
        top_above, ztop = 0.0, 0.0
    heading_top = top_above
    zbot = heading_top - asset["length"]
    tile = tuple(params["bake"]["tileM"])
    mats = {"body": M["body"], "hem": M["hem"], "tape": M.get("tape")}
    objs, tops = [], []
    spans = ((-width / 2, overlap / 2, 0.0, 0.0), (-overlap / 2, width / 2, -g["pairGap"], rnd.uniform(0, tile[0])))
    cols = g["colsPerFold"]
    for n, (x0, x1, y_rail, u_off) in enumerate(spans):
        o, top, cols = fabric_panel(f"panel{n}", mats, x0, x1, fullness, depth, hd, g, ztop, zbot, tape_h, rnd, tile, y_rail, u_off, jitter)
        objs += o
        tops.append(top)
    marks = []
    for top in tops:
        nf = (len(top) - 1) // cols
        if hdn == "kruse":
            marks += [top[k * cols + cols // 2] for k in range(nf)]
        elif hdn == "wave":
            marks += [top[k * cols] for k in range(nf)] + [top[k * cols + cols // 2] for k in range(nf)] + [top[nf * cols]]
    if hdn == "kruse":
        for n, (mx, my) in enumerate(marks):
            C.torus_x(f"ring{n}", (mx, my, 0.0), ring_R, ring_r, M["ring"])
    elif hdn == "wave":
        sx, sy, sz = params["carrier"]["sizeM"]
        for n, (mx, my) in enumerate(marks):
            C.box(f"carrier{n}", (mx, my, ztop), (sx, sy, sz), M["carrier"], bevel=0.0, segs=1)
    return {"headingTop": heading_top, "ringCentreBelowTop": top_above if hdn == "kruse" else 0.0, "overlap": overlap, "jitter": jitter,
            "foldDepthTarget": depth, "marks": len(marks), "fullness": fullness}


def holder_mat(name):
    """Plain factor material plus an image node, so the exporter writes TEXCOORD_0 (`patch_glb` strips the placeholder image)."""
    bpy = _bpy()
    m = C.factor_mat(name, (1, 1, 1), 1.0)
    holder = m.node_tree.nodes.new("ShaderNodeTexImage")
    holder.image = bpy.data.images.new("holder", 4, 4)
    for n in m.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            m.node_tree.links.new(holder.outputs["Color"], n.inputs["Base Color"])
    return m


def render_twin(kind, fab, name, tex_dir, sheen):
    """Render-side twin of a textured fabric material (loads the files that go into the GLB)."""
    bpy = _bpy()
    m, nt, out = C.newmat(name + "_r")

    def img(suffix, ext, srgb):
        node = C.N(nt, "ShaderNodeTexImage")
        node.image = bpy.data.images.load(os.path.join(tex_dir, f"{name}_{suffix}.{ext}"))
        node.image.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
        if ext == "png":
            node.image.alpha_mode = "STRAIGHT"
        node.image.pack()
        return node

    if kind == "sheer":
        b = img("basecolor", "png", True)
        d = C.N(nt, "ShaderNodeBsdfDiffuse")
        tr = C.N(nt, "ShaderNodeBsdfTranslucent")
        nt.links.new(b.outputs["Color"], d.inputs["Color"])
        nt.links.new(b.outputs["Color"], tr.inputs["Color"])
        m1 = C.N(nt, "ShaderNodeMixShader")
        m1.inputs[0].default_value = 0.6
        nt.links.new(d.outputs[0], m1.inputs[1])
        nt.links.new(tr.outputs[0], m1.inputs[2])
        tp = C.N(nt, "ShaderNodeBsdfTransparent")
        a = C.math_(nt, "MULTIPLY", b.outputs["Alpha"], fab["alpha"])
        m2 = C.N(nt, "ShaderNodeMixShader")
        nt.links.new(a, m2.inputs[0])
        nt.links.new(tp.outputs[0], m2.inputs[1])
        nt.links.new(m1.outputs[0], m2.inputs[2])
        C.finish(nt, out, m2.outputs[0])
        return m
    b, o, nm = img("basecolor", "jpg", True), img("orm", "jpg", False), img("normal", "jpg", False)
    sepc = C.N(nt, "ShaderNodeSeparateColor")
    nt.links.new(o.outputs["Color"], sepc.inputs[0])
    nmap = C.N(nt, "ShaderNodeNormalMap")
    nt.links.new(nm.outputs["Color"], nmap.inputs["Color"])
    pr = C.principled(nt, Base_Color=b.outputs["Color"], Roughness=sepc.outputs[1], Normal=nmap.outputs["Normal"])
    pr.inputs["Sheen Weight"].default_value = 1.0
    pr.inputs["Sheen Roughness"].default_value = sheen["roughness"]
    pr.inputs["Sheen Tint"].default_value = (*sheen["color"], 1.0)
    if kind == "linen":  # thin cloth passes some light when the sun is behind it (render only)
        tr = C.N(nt, "ShaderNodeBsdfTranslucent")
        nt.links.new(b.outputs["Color"], tr.inputs["Color"])
        mx = C.N(nt, "ShaderNodeMixShader")
        mx.inputs[0].default_value = 0.12
        nt.links.new(pr.outputs[0], mx.inputs[1])
        nt.links.new(tr.outputs[0], mx.inputs[2])
        C.finish(nt, out, mx.outputs[0])
    else:
        C.finish(nt, out, pr.outputs[0])
    return m


def sheen_of(fab, colour):
    """Sheen colour (linear) and roughness of a fon; kadife: toward the edge colour, keten: a low, light-tinted sheen."""
    if fab["kind"] == "velvet":
        return [round(v, 4) for v in colour["edge"]], fab["sheenRoughness"]
    lit = [c + (1 - c) * fab["sheenLighten"] for c in colour["color"]]
    return [round(v * fab["sheenStrength"], 4) for v in lit], fab["sheenRoughness"]


def rod_scene(rod, half, heading, track_w, y_wall=0.0):
    """Render-only hardware (never exported): a black rustik rod with finials and wall brackets, or a white track for the wave heading.
    `rod` = (0, y, z) of the rod line in world coordinates."""
    black = C.factor_mat("rod_r", (0.012, 0.012, 0.013), 0.5, 0.2)
    x, y, z = rod
    if heading == "wave":
        white = C.factor_mat("track_r", (0.85, 0.85, 0.83), 0.35)
        C.box("track", (0, y, z + 0.026), (track_w, 0.04, 0.036), white, 0.003, product=False)
        C.box("track_fascia", (0, y - 0.022, z + 0.012), (track_w, 0.004, 0.045), white, 0.001, product=False)
        return
    r = 0.0125
    C.cyl("rod", (0, y, z), r, 2 * half, "x", black, seg=24, product=False)
    for s in (-1, 1):
        C.cyl(f"collar{s}", (s * (half + 0.004), y, z), r * 1.35, 0.008, "x", black, seg=20, bevel=0.0008, product=False)
        C.sphere(f"fin{s}", (s * (half + 0.026), y, z), 0.021, black, seg=20, rings=12, product=False)
    for bx in (-half + 0.1, 0.0, half - 0.1):
        C.cyl(f"arm{bx}", (bx, (y + y_wall) / 2, z), 0.0065, abs(y - y_wall), "y", black, seg=14, product=False)
        C.cyl(f"plate{bx}", (bx, y_wall - 0.007, z), 0.030, 0.014, "y", black, seg=28, bevel=0.0025, product=False)
        C.cyl(f"cup{bx}", (bx, y, z), r + 0.0055, 0.018, "x", black, seg=20, bevel=0.0015, product=False)


def build_window_room():
    """Render-only window wall (wall face at y = 0, room toward -y) as in the approved prototype: 1.6 m window, plaster, parquet, skirting."""
    bpy = _bpy()
    before = set(bpy.context.scene.objects)
    plaster = C.plaster_mat()
    x0, x1, ceil, wt = -2.6, 2.6, 2.6, 0.15
    wx, z0, z1 = 0.8, 0.90, 2.15
    box = C.box
    box("floor", (0, -1.05, -0.05), (5.2, 6.5, 0.1), C.parquet_mat(), 0, product=False)
    box("ceiling", (0, -2.15, ceil + 0.05), (5.2, 4.3, 0.1), plaster, 0, product=False)
    box("wall_left", (x0 - 0.05, -2.075, ceil / 2), (0.1, 4.3, ceil), plaster, 0, product=False)
    box("wall_right", (x1 + 0.05, -2.075, ceil / 2), (0.1, 4.3, ceil), plaster, 0, product=False)
    box("wall_L", ((x0 - wx) / 2, wt / 2, ceil / 2), (x1 - wx, wt, ceil), plaster, 0, product=False)
    box("wall_R", ((x1 + wx) / 2, wt / 2, ceil / 2), (x1 - wx, wt, ceil), plaster, 0, product=False)
    box("wall_B", (0, wt / 2, z0 / 2), (2 * wx, wt, z0), plaster, 0, product=False)
    box("wall_T", (0, wt / 2, (z1 + ceil) / 2), (2 * wx, wt, ceil - z1), plaster, 0, product=False)
    pvc = C.factor_mat("pvc_r", (0.80, 0.80, 0.78), 0.30)
    fw, fd = 0.068, 0.07
    yc, hh = 0.04 + fd / 2, z1 - z0
    box("fr_L", (-wx + fw / 2, yc, (z0 + z1) / 2), (fw, fd, hh), pvc, 0.003, product=False)
    box("fr_R", (wx - fw / 2, yc, (z0 + z1) / 2), (fw, fd, hh), pvc, 0.003, product=False)
    box("fr_T", (0, yc, z1 - fw / 2), (2 * wx - 2 * fw, fd, fw), pvc, 0.003, product=False)
    box("fr_B", (0, yc, z0 + fw / 2), (2 * wx - 2 * fw, fd, fw), pvc, 0.003, product=False)
    box("mullion", (0, yc - 0.008, (z0 + z1) / 2), (0.085, fd + 0.016, hh - 2 * fw), pvc, 0.003, product=False)
    box("sill", (0, 0.06, z0), (2 * wx + 0.16, 0.18, 0.03), pvc, 0.003, product=False)
    skirt = C.factor_mat("skirt_r", (0.82, 0.82, 0.80), 0.4)
    box("skirt", (0, -0.008, 0.05), (5.2, 0.016, 0.10), skirt, 0.002, product=False)
    return set(bpy.context.scene.objects) - before


def render_room(params, hang, seed, samples, path):
    build_window_room()
    rod_scene(**hang)
    C.world((0.60, 0.74, 1.0), 0.6)
    C.add_sun("sun", (0.7, -1.0, -0.65), 14.0, 3.0)
    C.add_area("fill", (1.6, -3.4, 2.1), (0, 0, 1.2), 3.0, 40, (1.0, 0.95, 0.9))
    C.camera((0.4, -3.2, 1.5), (0.0, 0.0, 1.3), 30)
    C.setup_render(params["render"], seed, samples, exposure=0.6)
    C.render_to(path)
    C.clear_non_products()


def render_studio(params, hang, seed, samples, path):
    wall = C.factor_mat("studio_wall", (0.42, 0.43, 0.45), 0.85)
    floor = C.factor_mat("studio_floor", (0.24, 0.24, 0.25), 0.6)
    C.box("floor", (0, -1.5, -0.05), (8, 8, 0.1), floor, 0, product=False)
    C.box("backdrop", (0, 0.05, 1.5), (8, 0.1, 3.0), wall, 0, product=False)
    rod_scene(**hang)
    C.world((0.78, 0.78, 0.80), 0.4)
    C.add_area("key", (-1.9, -2.8, 2.9), (0, 0, 1.2), 2.4, 150, (1.0, 0.95, 0.88))
    C.add_area("fill", (2.4, -3.0, 1.8), (0, 0, 1.2), 3.0, 45, (0.92, 0.95, 1.0))
    C.add_area("back", (0.0, 0.8, 2.9), (0, -0.2, 1.4), 2.4, 70, (1.0, 0.97, 0.92))
    C.camera((0.3, -3.9, 1.3), (0.0, 0.0, 1.27), 33)
    C.setup_render(params["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def generate_asset(params, asset, directory, image_digest, params_sha, script_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    g = params["geometry"]
    look = params["looks"][asset["look"]]
    fab = params["fabrics"][look["fabric"]]
    colour = look["colours"][asset["colour"]]
    aid = asset["assetId"]
    seed = C.seed_of(aid)
    rnd = random.Random(seed)
    C.reset()
    C.configure_cycles(params["render"], seed, 1)
    mats = dict(materials_of(params, look))
    tex_dir = os.path.join(directory, "_tex")
    tile = tuple(params["bake"]["tileM"])
    textures, bake_info = synth_textures(fab["kind"], fab, colour["color"], seed % 100003, tile, params["bake"]["baseColorPx"], params["bake"]["ormPx"],
                                         params["bake"]["hemPx"], g["hemHeight"], params["bake"]["reliefM"], params["bake"]["jpegQuality"], tex_dir,
                                         mats["body"], mats["hem"])
    M = {"body": holder_mat(mats["body"]), "hem": holder_mat(mats["hem"])}
    tape_color = colour["color"]
    if "tape" in mats:
        M["tape"] = C.factor_mat(mats["tape"], tape_color, 0.9)
    if "ring" in mats:
        rg = params["ring"]
        M["ring"] = C.factor_mat(mats["ring"], rg["color"], rg["roughness"], rg["metallic"])
    if "carrier" in mats:
        cr = params["carrier"]
        M["carrier"] = C.factor_mat(mats["carrier"], cr["color"], cr["roughness"])
    heading_facts = build_pair(params, look, asset, M, rnd)
    merged = C.merge_by_material()
    export_objs = []
    for key in sorted(merged):
        ob = merged[key]
        ob.name = key
        export_objs.append(ob)
    # origin: x-centred, min y (blender z) = 0 at the hem, bbox z-centre (blender y) = 0; the rod line moves with the shift
    lo, hi = C.bbox_of(export_objs)
    dx, dy, dz = -round((lo[0] + hi[0]) / 2, 7), -round((lo[1] + hi[1]) / 2, 7), -round(lo[2], 7)
    for ob in export_objs:
        C.shift_xyz(ob, dx, dy, dz)
    rod_y_blender, rod_z_blender = dy, dz  # the rod line was at y 0, z 0 before the shift
    tris = C.tri_count(export_objs)
    if tris > g["maxTriangles"]:
        raise SystemExit(f"gen_textile: {aid} has {tris} triangles (> {g['maxTriangles']})")
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(export_objs, raw_glb)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    overrides = {}
    sheen_colour, sheen_rough = sheen_of(fab, colour) if fab["kind"] != "sheer" else (None, None)
    for role in ("body", "hem"):
        if fab["kind"] == "sheer":
            overrides[mats[role]] = {"alphaMode": "BLEND", "alpha": fab["alpha"], "doubleSided": True, "pbr": {"metallicFactor": 0.0, "roughnessFactor": 0.92}}
        else:
            overrides[mats[role]] = {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sheen_colour, "sheenRoughnessFactor": sheen_rough}}}
    if "tape" in mats:
        overrides[mats["tape"]] = ({"alphaMode": "BLEND", "alpha": fab["alpha"], "doubleSided": True} if fab["kind"] == "sheer" else {"doubleSided": True})
    glb = C.patch_glb(raw, textures, None, GENERATOR_TAG, overrides)
    glb_path = os.path.join(directory, f"{aid}.glb")
    write_exclusive(glb_path, glb)
    stats = C.glb_stats(glb)
    outputs_names = [f"{aid}.glb"]
    size = [round(stats["max"][i] - stats["min"][i], 4) for i in range(3)]
    if do_render:
        sheen = {"color": sheen_colour, "roughness": sheen_rough}
        for ob in export_objs:
            if ob.name in (mats["body"], mats["hem"]):
                ob.data.materials[0] = render_twin(fab["kind"], fab, ob.name, tex_dir, sheen)
        y_o, z_o = -(0.045 + size[2] / 2), g["floorGap"]
        for ob in export_objs:  # hang the pair in front of the window wall (the export is done; object transforms are render-only)
            ob.location = (0.0, y_o, z_o)
        hang = {"rod": (0.0, y_o + rod_y_blender, z_o + rod_z_blender), "half": asset["width"] / 2 + 0.06, "heading": look["heading"],
                "track_w": asset["width"] + 0.12}
        s_n = samples if samples else params["render"]["samples"]
        render_studio(params, hang, seed, s_n, os.path.join(directory, "studio.webp"))
        render_room(params, hang, seed, s_n, os.path.join(directory, "room.webp"))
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
    receipt = {
        "assetId": aid,
        "look": asset["look"],
        "colour": asset["colour"],
        "paramsSha256": params_sha,
        "scriptSha256": script_sha,
        "blender": version,
        "imageDigest": image_digest or "local-dry-run",
        "dryRun": bool(dry_run),
        "seed": seed,
        "outputs": outputs,
        "measured": {
            "outer": {"width": size[0], "height": size[1], "depth": size[2]},
            "hungWidth": asset["width"],
            "length": asset["length"],
            "min": stats["min"],
            "max": stats["max"],
            "triangles": stats["triangles"],
            "primitiveMaterials": stats["primitiveMaterials"],
            "extensionsUsed": stats["extensionsUsed"],
            "headingTopToRingCentre": round(heading_facts["ringCentreBelowTop"], 4),
            "rodOffsetZ": round(-rod_y_blender, 4),
            "heading": look["heading"],
            "fullness": look["fullness"],
            "panelOverlapM": round(heading_facts["overlap"], 4),
            "foldJitter": round(heading_facts["jitter"], 4),
            "foldDepthTargetM": round(heading_facts["foldDepthTarget"], 4),
            "bake": bake_info,
        },
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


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
        raise SystemExit(f"gen_textile: Blender {version} is not the pinned {params['blender']} (use the renoda/blender image)")
    if not allow_other_blender and not (image_digest or "").startswith(IMAGE_DIGEST_PREFIX):
        raise SystemExit("gen_textile: --image-digest sha256:… of renoda/blender:4.2.3 is required")
    if os.environ.get("PYTHONHASHSEED") != "0" and not allow_other_blender:
        raise SystemExit("gen_textile: PYTHONHASHSEED=0 is required")
    params_sha = C.sha256_bytes(raw)
    sha = script_sha()
    assets = [a for a in params["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_textile: --only names an unknown assetId")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    for asset in assets:
        t0 = time.time()
        final = os.path.join(out_dir, asset["assetId"])
        if os.path.exists(final):
            raise SystemExit(f"gen_textile: {final} already exists (outputs are never overwritten)")
        directory = os.path.join(out_dir, f".tmp-{asset['assetId']}")
        if os.path.isdir(directory):  # left behind by a crashed run: it was never renamed, so it is incomplete
            shutil.rmtree(directory)
        os.makedirs(directory)
        receipt, tris = generate_asset(params, asset, directory, image_digest, params_sha, sha, version, samples, do_render, allow_other_blender)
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
