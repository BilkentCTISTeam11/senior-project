"""CV2-24 wave B2 bedding generator (`yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye`). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Blender is a build tool only: this script runs headless (pinned image `renoda/blender:4.2.3` for the frozen run) and writes, per asset,

    <out>/<assetId>/<assetId>.glb   glTF Y-up, metres, X = bed width, +Z = foot, origin bottom-centre of the bbox (min y 0, x / z centred)
    <out>/<assetId>/studio.webp     studio render (Cycles CPU, fixed seed/threads, no denoise)
    <out>/<assetId>/room.webp       the bedding on its matching B1 bed (built through gen_bed.py's builder)
    <out>/<assetId>/receipt.json    {assetId, paramsSha256, scriptSha256, genBedSha256, bedParamsSha256, blender, imageDigest, outputs[...], measured}

Server run (owner's SSH pane, no sudo, no network; the prototype is ONE pillow, ONE duvet and ONE blanket via --only):

    docker run --rm --network none -v ~/catalog-gen/cv216-24b:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_bedding.py -- \\
        --params /work/params-24b2.json --out /work/out-b2-proto \\
        --only yastik-ranforce-gri-2li,yorgan-nevresim-ranforce-gri-160,battaniye-orgu-krem-buyuk \\
        --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

The work directory needs gen_bedding.py, gen_common.py, gen_textile.py (helpers), gen_bed.py and params-24b1.json (room render bed) next to each other.
CLI, receipt, atomic `.tmp-<id>` directories, the strict pinned-Blender guard and `--allow-other-blender` (dry run: receipt `"dryRun": true`,
`imageDigest` `local-dry-run`, the importer's `freeze` refuses it) are the same as `gen_bed.py`; `--check-params` validates without `bpy`.

Contract (CV2-24 rev 8 section 4 / 4.2), asserted per asset before the receipt is written and again by `test_gen_bedding.py`:

* tucked look, no cloth simulation: every product is a closed, parametric, seeded height-field slab (duvet, bedspread, throw) or a squashed superellipsoid
  (pillow); nothing below the rest plane (min y = 0); origin bottom-centre; X = bed width, +Z = foot;
* duvet + cover per mattress width: outer width W + 0.02 .. W + 0.03 (a 1.0-1.5 cm rolled edge a side), cover length 1.32 m for every member, 4-6 cm thick;
  bedspread: same width rule, length 1.90 m, <= 1.2 cm thick; pillow 0.70 x 0.50 x 12-14 cm (1 adet) or two with a 2 cm gap, 1.42 wide (2'li);
  throws: folded big 1.30 x 0.57 x 0.04, folded small 0.65 x 0.45 x 0.05;
* the GLB bbox equals the asserted footprint within 1 mm (66-D reads geometricSize from the asset bounds);
* opaque fabric with KHR_materials_sheen, baked base colour + ORM + normal (numpy, tileable), no glass-like material name, 0 glass primitives;
* triangles: pillow <= 4 000, duvet / bedspread <= 15 000, throw <= 6 000; base colour 1024 (duvet 2048), ORM and normal 1024; file <= 4 MB;
* the bed x family pick test (`pick_member` for duvet / bedspread, `fit_down` for pillows and throws, `fit_report`) runs against the 48 B1 beds of
  params-24b1.json (pure, test_gen_bedding.py); both are local references, 66-D's real `pickFittingMember` is not on main yet.

All geometry is built in DESIGN space (glTF axes) and mapped to Blender with (x, y, z) -> (x, -z, y), a proper rotation, exactly like gen_bed.py. The
whole mesh (vertices, faces, UVs, bounds, volume, triangle count) is computed in pure Python first (`slab_mesh`, `pillow_mesh`, `mesh_parts`), so
dimensions, watertightness, orientation and budgets are unit-tested without Blender; the bpy part only turns those meshes into objects.
`gen_textile.py` and `gen_common.py` are used unchanged (helpers only).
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

SCRIPT_NAME = "gen_bedding.py"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_common as C  # noqa: E402  (pure part works without bpy)
import gen_bed as G  # noqa: E402  (pure part: bed dimensions; its builder is used for the room render)
import gen_textile as T  # noqa: E402  (numpy helpers vnoise / fbm / qramp, holder_mat, render_twin)

SET_ID = "cv224-b2"
BLENDER_VERSION = "4.2.3"
IMAGE_DIGEST_PREFIX = "sha256:"
GENERATOR_TAG = "Renoda gen_bedding.py (CV2-24 B2)"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
SHAPES = ("duvet", "bedspread", "pillow", "throw")
LEAVES = ("yorgan-nevresim", "yatak-ortusu", "yastik", "battaniye")
LOOK_KINDS = ("plain", "satin", "stripe", "linen", "waffle", "quilt", "knit", "plush", "muslin")
PATTERN_KINDS = ("none", "quilt", "diamond")
# contract constants (spec 4 / 4.2)
WIDTH_MIN, WIDTH_MAX = 0.02, 0.03  # outer width - W for duvet and bedspread
COVER_LENGTH, COVER_TOL = 1.32, (1.30, 1.35)
SPREAD_LENGTH = 1.90
LENGTH_SLACK = 0.015
DUVET_H = (0.04, 0.06)
SPREAD_H_MAX = 0.012
PILLOW_H = (0.12, 0.14)
HEAD_ZONE_OFFSET = 0.10  # BED_HEAD_ZONE_OFFSET (66-D): pillow head edge at bbox.zmin + 0.10
PILLOW_ALONG = 0.50
FIT_OVERHANG = 0.02  # per side, the surfaceSupport footprint rule
DIM_TOL = 0.001
MAX_BYTES = 4 * 1024 * 1024
BED_TOP_WIDTH_SLACK = 0.06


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
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in v):
        raise ParamsError(f"{where}: control characters are not allowed")


def _rgb(v, where):
    if not isinstance(v, list) or len(v) != 3:
        raise ParamsError(f"{where}: [r, g, b] expected")
    for i, c in enumerate(v):
        _num(c, f"{where}[{i}]", 0, 1)


def _pattern(pt, where):
    if not isinstance(pt, dict) or pt.get("kind") not in PATTERN_KINDS:
        raise ParamsError(f"{where}.kind must be one of {PATTERN_KINDS}")
    if pt["kind"] == "none":
        _keys(pt, ["kind"], where)
    else:
        _keys(pt, ["kind", "cellM", "depth"], where)
        _num(pt["cellM"], f"{where}.cellM", 0.05, 0.4)
        _num(pt["depth"], f"{where}.depth", 0.0, 0.4)


def asset_id_of(a):
    return f"{a['leaf']}-{a['colourway']}-{a['member']}"


def validate_params(p):
    """Validates the whole params object; every malformed input (wrong types included) raises ParamsError, never TypeError / KeyError."""
    try:
        return _validate_params(p)
    except ParamsError:
        raise
    except (TypeError, KeyError, AttributeError, ValueError, IndexError, StopIteration, OverflowError) as error:
        raise ParamsError(f"malformed params: {type(error).__name__}: {error}") from error


def _validate_params(p):
    _keys(p, ["blender", "set", "licence", "render", "bake", "geometry", "bed", "widths", "looks", "colourways", "leaves", "assets"], "params")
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
    _keys(p["bake"], ["ormPx", "jpegQuality"], "bake")
    if p["bake"]["ormPx"] != 1024:  # spec 4.2 budgets: ORM and normal 1024
        raise ParamsError("bake.ormPx 1024 is the spec budget")
    _int(p["bake"]["jpegQuality"], "bake.jpegQuality", 50, 100)
    _keys(p["geometry"], ["maxBytes", "overhangFitM"], "geometry")
    if p["geometry"]["maxBytes"] != MAX_BYTES:
        raise ParamsError("geometry.maxBytes must be 4 MB")
    if p["geometry"]["overhangFitM"] != FIT_OVERHANG:
        raise ParamsError("geometry.overhangFitM must be 0.02")
    _keys(p["bed"], ["paramsFile", "style", "colour"], "bed")
    _str(p["bed"]["paramsFile"], "bed.paramsFile")
    pf = p["bed"]["paramsFile"]
    if os.path.basename(pf) != pf or pf in (".", "..") or not pf.endswith(".json") or "\\" in pf:
        raise ParamsError("bed.paramsFile must be a bare .json file name next to the params")
    bed_path = os.path.join(HERE, pf)
    if os.path.isfile(bed_path):
        with open(bed_path, "rb") as fh:
            bed_assets = json.loads(fh.read().decode("utf-8")).get("assets", [])
        if not any(x.get("style") == p["bed"]["style"] and x.get("colour") == p["bed"]["colour"] for x in bed_assets):
            raise ParamsError("bed.style / bed.colour must exist in the B1 bed params")
    # widths: the six mattress widths of the B1 beds
    if not isinstance(p["widths"], list) or len(p["widths"]) != 6:
        raise ParamsError("widths: six mattress widths expected")
    members = []
    for i, w in enumerate(p["widths"]):
        _keys(w, ["member", "w", "l", "bedSize", "salesTr"], f"widths[{i}]")
        _num(w["w"], f"widths[{i}].w", 0.8, 2.0)
        _num(w["l"], f"widths[{i}].l", 1.8, 2.1)
        _str(w["salesTr"], f"widths[{i}].salesTr")
        if w["member"] != str(round(w["w"] * 100)) or w["bedSize"] != G.size_label(w["w"], w["l"]):
            raise ParamsError(f"widths[{i}]: member / bedSize must be derived from w / l")
        members.append(w["member"])
    if len(set(members)) != 6 or [w["w"] for w in p["widths"]] != sorted(w["w"] for w in p["widths"]):
        raise ParamsError("widths: unique and ascending")
    # looks
    if not isinstance(p["looks"], dict) or not p["looks"]:
        raise ParamsError("looks: non-empty object expected")
    for name, lk in p["looks"].items():
        if not ID_RE.match(name):
            raise ParamsError(f"looks.{name}: bad name")
        _keys(lk, ["titleTr", "kind", "tileM", "weaveM", "stripeM", "roughness", "sheenStrength", "sheenLighten", "sheenRoughness", "reliefM"], f"looks.{name}")
        _str(lk["titleTr"], f"looks.{name}.titleTr")
        if lk["kind"] not in LOOK_KINDS:
            raise ParamsError(f"looks.{name}.kind must be one of {LOOK_KINDS}")
        _num(lk["tileM"], f"looks.{name}.tileM", 0.2, 1.0)
        _num(lk["weaveM"], f"looks.{name}.weaveM", 0.0005, 0.25)
        _num(lk["stripeM"], f"looks.{name}.stripeM", 0.0, 0.05)
        _num(lk["roughness"], f"looks.{name}.roughness", 0, 1)
        _num(lk["sheenStrength"], f"looks.{name}.sheenStrength", 0, 1)
        _num(lk["sheenLighten"], f"looks.{name}.sheenLighten", 0, 1)
        _num(lk["sheenRoughness"], f"looks.{name}.sheenRoughness", 0, 1)
        _num(lk["reliefM"], f"looks.{name}.reliefM", 0, 0.01)
        if lk["kind"] == "stripe" and lk["stripeM"] <= 0:
            raise ParamsError(f"looks.{name}.stripeM must be > 0 for stripes")
    # colourways
    if not isinstance(p["colourways"], dict) or not p["colourways"]:
        raise ParamsError("colourways: non-empty object expected")
    for cid, c in p["colourways"].items():
        if not ID_RE.match(cid):
            raise ParamsError(f"colourways.{cid}: bad name")
        need = ["look", "colourTr", "color"] + (["color2"] if p["looks"].get(c.get("look") if isinstance(c, dict) else None, {}).get("kind") == "stripe" else [])
        _keys(c, need, f"colourways.{cid}")
        if c["look"] not in p["looks"]:
            raise ParamsError(f"colourways.{cid}: unknown look")
        _str(c["colourTr"], f"colourways.{cid}.colourTr")
        _rgb(c["color"], f"colourways.{cid}.color")
        if "color2" in c:
            _rgb(c["color2"], f"colourways.{cid}.color2")
    # leaves
    _keys(p["leaves"], list(LEAVES), "leaves")
    names = []
    for leaf in LEAVES:
        lv = p["leaves"][leaf]
        common = ["shape", "titleTr", "material", "colourways", "members", "baseColorPx", "maxTriangles", "renderBed"]
        shape = lv.get("shape") if isinstance(lv, dict) else None
        if shape not in SHAPES or SHAPES.index(shape) != LEAVES.index(leaf):
            raise ParamsError(f"leaves.{leaf}.shape must be {SHAPES[LEAVES.index(leaf)]}")
        slab = ["lengthM", "heightM", "overhangM", "edgeRadiusM", "stepM", "rippleM", "patterns"]
        extra = {"duvet": slab, "bedspread": slab, "pillow": ["widthM", "depthM", "heightM", "gapM", "exponents", "pinch", "seam", "dimple", "rings", "around"], "throw": []}[shape]
        _keys(lv, common + extra, f"leaves.{leaf}")
        _str(lv["titleTr"], f"leaves.{leaf}.titleTr")
        _str(lv["material"], f"leaves.{leaf}.material")
        if G.looks_like_glass(lv["material"]):
            raise ParamsError(f"leaves.{leaf}.material {lv['material']!r} reads as glass to the web")
        names.append(lv["material"])
        if lv["baseColorPx"] != (2048 if shape == "duvet" else 1024):
            raise ParamsError(f"leaves.{leaf}.baseColorPx: base colour 1024 (duvet 2048)")
        want_tris = {"duvet": 15000, "bedspread": 15000, "pillow": 4000, "throw": 6000}[shape]
        if lv["maxTriangles"] != want_tris:
            raise ParamsError(f"leaves.{leaf}.maxTriangles must be {want_tris}")
        if not isinstance(lv["colourways"], list) or len(lv["colourways"]) < 2 or len(set(lv["colourways"])) != len(lv["colourways"]):
            raise ParamsError(f"leaves.{leaf}.colourways: at least two unique colourways (>= 2 families per leaf)")
        for cid in lv["colourways"]:
            if cid not in p["colourways"]:
                raise ParamsError(f"leaves.{leaf}: unknown colourway {cid}")
        if shape in ("duvet", "bedspread"):
            if lv["members"] != members:
                raise ParamsError(f"leaves.{leaf}.members must be the six widths {members}")
            want_len = COVER_LENGTH if shape == "duvet" else SPREAD_LENGTH
            if lv["lengthM"] != want_len:  # pinned: the cover is 1.32 m for every member, the bedspread 1.90 m
                raise ParamsError(f"leaves.{leaf}.lengthM is pinned at {want_len}")
            _num(lv["heightM"], f"leaves.{leaf}.heightM", *(DUVET_H if shape == "duvet" else (0.005, SPREAD_H_MAX)))
            _num(lv["overhangM"], f"leaves.{leaf}.overhangM", WIDTH_MIN / 2 + 0.0005, WIDTH_MAX / 2 - 0.0005)
            _num(lv["edgeRadiusM"], f"leaves.{leaf}.edgeRadiusM", 0.005, 0.05)
            _num(lv["stepM"], f"leaves.{leaf}.stepM", 0.015, 0.05)
            _num(lv["rippleM"], f"leaves.{leaf}.rippleM", 0, 0.006)
            if not isinstance(lv["patterns"], dict) or not lv["patterns"]:
                raise ParamsError(f"leaves.{leaf}.patterns: non-empty object expected")
            for k, pt in lv["patterns"].items():
                _pattern(pt, f"leaves.{leaf}.patterns.{k}")
            for cid in lv["colourways"]:
                if p["colourways"][cid]["look"] not in lv["patterns"] and "*" not in lv["patterns"]:
                    raise ParamsError(f"leaves.{leaf}: no pattern for look of {cid}")
            if not isinstance(lv["renderBed"], dict) or lv["renderBed"]:
                raise ParamsError(f"leaves.{leaf}.renderBed must be {{}} (the bed follows the width)")
        elif shape == "pillow":
            if lv["members"] != {"1adet": 1, "2li": 2}:
                raise ParamsError("leaves.yastik.members must be {1adet: 1, 2li: 2}")
            _num(lv["widthM"], "leaves.yastik.widthM", 0.7, 0.7)
            _num(lv["depthM"], "leaves.yastik.depthM", 0.5, 0.5)
            _num(lv["heightM"], "leaves.yastik.heightM", *PILLOW_H)
            _num(lv["gapM"], "leaves.yastik.gapM", 0.02, 0.02)
            if not isinstance(lv["exponents"], list) or len(lv["exponents"]) != 2:
                raise ParamsError("leaves.yastik.exponents: [vertical, plan]")
            for i, e in enumerate(lv["exponents"]):
                _num(e, f"leaves.yastik.exponents[{i}]", 0.3, 1.0)
            _num(lv["pinch"], "leaves.yastik.pinch", 0, 0.6)
            _num(lv["seam"], "leaves.yastik.seam", 0, 0.05)
            _num(lv["dimple"], "leaves.yastik.dimple", 0, 0.3)
            _int(lv["rings"], "leaves.yastik.rings", 8, 30)
            _int(lv["around"], "leaves.yastik.around", 16, 64)
            _render_bed_map(p, lv, members_of(lv), "yastik")
        else:
            if not isinstance(lv["members"], dict) or sorted(lv["members"]) != ["buyuk", "kucuk"]:
                raise ParamsError("leaves.battaniye.members: buyuk and kucuk")
            for mk, m in lv["members"].items():
                _keys(m, ["titleTr", "wM", "dM", "hM", "edgeOpenM", "edgeFoldM", "stepM", "rippleM", "grooves"], f"leaves.battaniye.members.{mk}")
                _str(m["titleTr"], f"leaves.battaniye.members.{mk}.titleTr")
                _num(m["wM"], "wM", 0.3, 1.5)
                _num(m["dM"], "dM", 0.3, 1.0)
                _num(m["hM"], "hM", 0.02, 0.08)
                _num(m["edgeOpenM"], "edgeOpenM", 0.005, 0.05)
                _num(m["edgeFoldM"], "edgeFoldM", 0.005, 0.05)
                _num(m["stepM"], "stepM", 0.01, 0.05)
                _num(m["rippleM"], "rippleM", 0, 0.004)
                if not isinstance(m["grooves"], list) or len(m["grooves"]) > 4:
                    raise ParamsError("grooves: at most four")
                for g in m["grooves"]:
                    _keys(g, ["axis", "posM", "depth", "widthM"], "groove")
                    if g["axis"] not in ("x", "z"):
                        raise ParamsError("groove.axis must be x or z")
                    _num(g["posM"], "groove.posM", -0.8, 0.8)
                    _num(g["depth"], "groove.depth", 0, 0.4)
                    _num(g["widthM"], "groove.widthM", 0.004, 0.05)
            _render_bed_map(p, lv, sorted(lv["members"]), "battaniye")
    if len(set(names)) != len(names):
        raise ParamsError("leaves: material names must be unique")
    # assets
    if not isinstance(p["assets"], list) or not p["assets"]:
        raise ParamsError("assets: non-empty array expected")
    seen, want = set(), set()
    for leaf in LEAVES:
        for cid in p["leaves"][leaf]["colourways"]:
            for m in members_of(p["leaves"][leaf]):
                want.add((leaf, cid, m))
    for i, a in enumerate(p["assets"]):
        _keys(a, ["assetId", "leaf", "colourway", "member"], f"assets[{i}]")
        key = (a["leaf"], a["colourway"], a["member"])
        if key not in want:
            raise ParamsError(f"assets[{i}]: unknown leaf / colourway / member")
        if a["assetId"] != asset_id_of(a) or not ID_RE.match(a["assetId"]):
            raise ParamsError(f"assets[{i}].assetId must be {asset_id_of(a)}")
        if a["assetId"] in seen:
            raise ParamsError(f"assets[{i}]: duplicate assetId")
        seen.add(a["assetId"])
    if {(a["leaf"], a["colourway"], a["member"]) for a in p["assets"]} != want:
        raise ParamsError("assets: every leaf x colourway x member must be listed exactly once")
    for a in p["assets"]:  # pure triangle budget (grid / ring counts, no mesh built)
        n, cap = asset_triangles(p, a), p["leaves"][a["leaf"]]["maxTriangles"]
        if n > cap:
            raise ParamsError(f"{a['assetId']}: {n} triangles > {cap}")
    return p


def _render_bed_map(p, lv, member_keys, leaf):
    rb = lv["renderBed"]
    if not isinstance(rb, dict) or sorted(rb) != sorted(member_keys):
        raise ParamsError(f"leaves.{leaf}.renderBed: one bed size per member {sorted(member_keys)}")
    sizes = {w["bedSize"] for w in p["widths"]}
    for k, v in rb.items():
        if v not in sizes:
            raise ParamsError(f"leaves.{leaf}.renderBed.{k}: unknown bed size")


def members_of(lv):
    return list(lv["members"]) if isinstance(lv["members"], list) else sorted(lv["members"])


def read_params(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    params = json.loads(raw.decode("utf-8"))
    validate_params(params)
    return raw, params


def asset_view(p, a):
    """Everything one asset needs, resolved: leaf config, look, colourway, member data."""
    lv = p["leaves"][a["leaf"]]
    cw = p["colourways"][a["colourway"]]
    return lv, p["looks"][cw["look"]], cw


def width_of(p, member):
    return next(w for w in p["widths"] if w["member"] == member)


def title_tr(p, a):
    lv, look, cw = asset_view(p, a)
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        w = width_of(p, a["member"])
        label = f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']}" if shape == "duvet" else f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']}"
        return f"{label} \u2014 {w['salesTr']} ({round(w['w'] * 100)}\u00d7{round(w['l'] * 100)} yatak)"
    if shape == "pillow":
        size = f"{round(lv['widthM'] * 100)}\u00d7{round(lv['depthM'] * 100)}"
        return f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']} \u2014 " + ("1 adet" if a["member"] == "1adet" else "2'li") + f" ({size})"
    return f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']} \u2014 {lv['members'][a['member']]['titleTr']}"


# ------------------------------------------------------------------------------------ footprint (pure)


def footprint(p, a):
    """The asserted outer dims {w, l, h} (X width, Z length, Y height) and the nominal numbers of one asset. Pure, deterministic."""
    lv, _, _ = asset_view(p, a)
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        wd = width_of(p, a["member"])
        return {"w": round(wd["w"] + 2 * lv["overhangM"], 6), "l": lv["lengthM"], "h": lv["heightM"], "nominalMattress": {"w": wd["w"], "l": wd["l"]}}
    if shape == "pillow":
        n = lv["members"][a["member"]]
        # nominalMattress.w: the narrowest bed the member is meant for (1 adet: 90-120 beds, 2'li: >= 140 beds)
        nm = min(w["w"] for w in p["widths"] if (w["w"] >= 1.4) == (n == 2))
        return {"w": round(n * lv["widthM"] + (n - 1) * lv["gapM"], 6), "l": lv["depthM"], "h": lv["heightM"], "count": n, "nominalMattress": {"w": nm}}
    m = lv["members"][a["member"]]
    return {"w": m["wM"], "l": m["dM"], "h": m["hM"], "nominalSeat": {"w": m["wM"]}}


# ------------------------------------------------------------------------------------ pure meshes


def edge_profile(d, r):
    """Quarter-circle roll-off: 0 at the rim (d = 0) to 1 from d >= r on."""
    if r <= 0 or d >= r:
        return 1.0
    t = 1.0 - d / r
    return math.sqrt(max(1.0 - t * t, 0.0))


def axis_grid(length, step, edge_r):
    """Grid coordinates along one axis of a slab, -length/2 .. +length/2: uniform steps plus extra nodes inside the rolled edge. Ends are exact."""
    half = length / 2.0
    n = max(1, math.ceil(length / step - 1e-9))
    pts = [-half + length * k / n for k in range(n + 1)]
    for e in (0.0015, edge_r * 0.12, edge_r * 0.3, edge_r * 0.55, edge_r * 0.8):
        if 0 < e < length / 4:
            pts += [-half + e, half - e]
    pts = sorted(round(v, 7) for v in pts)
    out = [pts[0]]
    for v in pts[1:]:
        if v - out[-1] > 3e-4:
            out.append(v)
    out[0], out[-1] = round(-half, 7), round(half, 7)
    if out[-1] - out[-2] <= 3e-4:  # the uniform end node and an edge node collided: keep the exact end
        out.pop(-2)
    return out


def slab_spec(p, a):
    """The height-field slab parameters of one duvet / bedspread / throw asset."""
    lv, look, _ = asset_view(p, a)
    fp = footprint(p, a)
    if lv["shape"] in ("duvet", "bedspread"):
        pat = lv["patterns"].get(p["colourways"][a["colourway"]]["look"], lv["patterns"].get("*"))
        return {"w": fp["w"], "l": fp["l"], "h": fp["h"], "rx": lv["edgeRadiusM"], "rz": lv["edgeRadiusM"], "step": lv["stepM"], "ripple": lv["rippleM"],
                "pattern": pat, "grooves": [], "tile": look["tileM"]}
    m = lv["members"][a["member"]]
    return {"w": fp["w"], "l": fp["l"], "h": fp["h"], "rx": m["edgeOpenM"], "rz": m["edgeFoldM"], "step": m["stepM"], "ripple": m["rippleM"],
            "pattern": {"kind": "none"}, "grooves": m["grooves"], "tile": look["tileM"]}


def slab_waves(seed, ripple):
    rnd = random.Random(seed)
    return [(rnd.uniform(0.8, 3.2), rnd.uniform(0.8, 3.2), rnd.uniform(0.0, 2 * math.pi), ripple * rnd.uniform(0.5, 1.0) / 3.0) for _ in range(3)]


def slab_raw(spec, waves, x, z):
    """Un-normalised height at (x, z): rolled edge x puffed / pitted body + seeded ripples. Always >= 0, exactly 0 on the rim."""
    hx, hz = spec["w"] / 2.0, spec["l"] / 2.0
    e = edge_profile(hx - abs(x), spec["rx"]) * edge_profile(hz - abs(z), spec["rz"])
    body, pat = 1.0, spec["pattern"]
    if pat["kind"] == "quilt":  # puffed cells aligned to the rim
        cx, cz = spec["w"] / max(1, round(spec["w"] / pat["cellM"])), spec["l"] / max(1, round(spec["l"] / pat["cellM"]))
        s = abs(math.sin(math.pi * (x + hx) / cx)) * abs(math.sin(math.pi * (z + hz) / cz))
        body -= pat["depth"] * (1.0 - s**0.6)
    elif pat["kind"] == "diamond":
        c = pat["cellM"]
        s = abs(math.sin(math.pi * (x + z) / c)) * abs(math.sin(math.pi * (x - z) / c))
        body -= pat["depth"] * (1.0 - s**0.5)
    for g in spec["grooves"]:
        coord = x if g["axis"] == "x" else z
        body -= g["depth"] * math.exp(-(((coord - g["posM"]) / g["widthM"]) ** 2))
    rip = sum(amp * math.sin(2 * math.pi * (fx * x + fz * z) + ph) for fx, fz, ph, amp in waves) / spec["h"]
    return max(0.0, e * (body + rip))


def slab_mesh(spec, seed):
    """Closed slab: height-field top (rim at y 0, the peak normalised to exactly spec.h) + a flat fan bottom at y 0. Origin: x / z centred, min y 0.
    Returns {verts, uvs, faces}; faces are outward-wound (checked by `mesh_volume`)."""
    xs, zs = axis_grid(spec["w"], spec["step"], spec["rx"]), axis_grid(spec["l"], spec["step"], spec["rz"])
    nx, nz = len(xs), len(zs)
    waves = slab_waves(seed, spec["ripple"])
    raw = [[slab_raw(spec, waves, x, z) for z in zs] for x in xs]
    peak = max(max(r) for r in raw)
    scale = spec["h"] / peak
    t = spec["tile"]
    verts, uvs = [], []
    for i, x in enumerate(xs):
        for j, z in enumerate(zs):
            verts.append((x, round(raw[i][j] * scale, 7) + 0.0, z))
            uvs.append((x / t, z / t))
    verts.append((0.0, 0.0, 0.0))
    uvs.append((0.0, 0.0))
    c = nx * nz
    idx = lambda i, j: i * nz + j  # noqa: E731
    faces = [(idx(i, j), idx(i, j + 1), idx(i + 1, j + 1), idx(i + 1, j)) for i in range(nx - 1) for j in range(nz - 1)]
    loop = [(i, 0) for i in range(nx)] + [(nx - 1, j) for j in range(1, nz)] + [(i, nz - 1) for i in range(nx - 2, -1, -1)] + [(0, j) for j in range(nz - 2, 0, -1)]
    faces += [(c, idx(*loop[k]), idx(*loop[(k + 1) % len(loop)])) for k in range(len(loop))]
    return orient({"verts": verts, "uvs": uvs, "faces": faces})


def asset_triangles(p, a):
    """Triangle count of one asset from the grid / ring counts alone (equals the mesh count; tested)."""
    lv, _, _ = asset_view(p, a)
    if lv["shape"] == "pillow":
        return lv["members"][a["member"]] * lv["around"] * (2 + 2 * (lv["rings"] - 2))
    return slab_triangles(slab_spec(p, a))


def slab_triangles(spec):
    nx, nz = len(axis_grid(spec["w"], spec["step"], spec["rx"])), len(axis_grid(spec["l"], spec["step"], spec["rz"]))
    return 2 * (nx - 1) * (nz - 1) + 2 * (nx - 1) + 2 * (nz - 1)


def sp(v, e):
    return math.copysign(abs(v) ** e, v)


def pillow_mesh(lv, seed, width, depth, height, cx=0.0, tile=0.5):
    """One pillow: a squashed superellipsoid (exponents vertical / plan) with a corner pinch, a piped seam ridge at the equator, a dimpled top and a
    flat-ish underside; then normalised so the extents are EXACTLY width x depth x height with min y 0 and x / z centred at `cx`, 0."""
    rnd = random.Random(seed)
    puff = [rnd.uniform(-1.0, 1.0) for _ in range(2)]
    e1, e2 = lv["exponents"]
    rings, around = lv["rings"], lv["around"]
    raw = [(0.0, -0.4, 0.0)]  # bottom pole
    for i in range(1, rings):
        th = -math.pi / 2 + math.pi * i / rings
        ct, st = math.cos(th), math.sin(th)
        rad = sp(ct, e1) * (1.0 + lv["seam"] * math.exp(-((th / 0.14) ** 2)))
        for j in range(around):
            ph = 2 * math.pi * j / around
            kappa = abs(math.sin(2 * ph))
            y = sp(st, e1) * (1.0 - lv["pinch"] * kappa**2 * ct)
            if st > 0:
                y *= (1.0 + 0.05 * (puff[0] * math.cos(ph) + puff[1] * math.sin(ph))) * (1.0 - lv["dimple"] * st**8)
            else:
                y *= 0.4
            raw.append((rad * sp(math.cos(ph), e2), y, rad * sp(math.sin(ph), e2)))
    raw.append((0.0, 1.0 * (1.0 - lv["dimple"]), 0.0))  # top pole
    xs, ys, zs = [v[0] for v in raw], [v[1] for v in raw], [v[2] for v in raw]
    mx, my, mz = (max(xs) + min(xs)) / 2, min(ys), (max(zs) + min(zs)) / 2
    sx, sy, sz = width / (max(xs) - min(xs)), height / (max(ys) - min(ys)), depth / (max(zs) - min(zs))
    verts = [(round(cx + (v[0] - mx) * sx, 7) + 0.0, round((v[1] - my) * sy, 7) + 0.0, round((v[2] - mz) * sz, 7) + 0.0) for v in raw]
    top = len(verts) - 1
    faces = []
    ring = lambda i: 1 + (i - 1) * around  # noqa: E731
    for j in range(around):
        j2 = (j + 1) % around
        faces.append((0, ring(1) + j2, ring(1) + j))  # winding fixed by orient()
        for i in range(1, rings - 1):
            faces.append((ring(i) + j, ring(i) + j2, ring(i + 1) + j2, ring(i + 1) + j))
        faces.append((top, ring(rings - 1) + j, ring(rings - 1) + j2))
    uvs = [((v[0] - cx) / tile, v[2] / tile) for v in verts]
    return orient({"verts": verts, "uvs": uvs, "faces": faces})


def mesh_volume(m):
    """Signed volume by the divergence theorem (positive = outward-wound)."""
    vol = 0.0
    vs = m["verts"]
    for f in m["faces"]:
        a = vs[f[0]]
        for k in range(1, len(f) - 1):
            b, c = vs[f[k]], vs[f[k + 1]]
            vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    return vol


def orient(m):
    if mesh_volume(m) < 0:
        m["faces"] = [tuple(reversed(f)) for f in m["faces"]]
    return m


def mesh_bounds(meshes):
    vs = [v for m in meshes for v in m["verts"]]
    return [min(v[i] for v in vs) for i in range(3)], [max(v[i] for v in vs) for i in range(3)]


def mesh_triangles(m):
    return sum(len(f) - 2 for f in m["faces"])


def mesh_parts(p, a, seed):
    """The meshes (design space) of one asset: one for slabs and the single pillow, two (1.42 m wide pair) for 2'li."""
    lv, look, _ = asset_view(p, a)
    if lv["shape"] == "pillow":
        n = lv["members"][a["member"]]
        gap, w = lv["gapM"], lv["widthM"]
        centres = [0.0] if n == 1 else [-(w + gap) / 2, (w + gap) / 2]
        return [pillow_mesh(lv, seed + k, w, lv["depthM"], lv["heightM"], c, look["tileM"]) for k, c in enumerate(centres)]
    return [slab_mesh(slab_spec(p, a), seed)]


def is_watertight(m):
    """Every undirected edge in exactly two faces, running in opposite directions (a closed, consistently wound surface)."""
    directed = {}
    for f in m["faces"]:
        for k in range(len(f)):
            e = (f[k], f[(k + 1) % len(f)])
            directed[e] = directed.get(e, 0) + 1
    if any(c != 1 for c in directed.values()):
        return False
    return all((b, a) in directed for (a, b) in directed)


def triangle_budget(p, a):
    lv, _, _ = asset_view(p, a)
    return lv["maxTriangles"]


# ------------------------------------------------------------------------------------ contract (pure)


def check_contract(p, a, measured):
    """Assert the spec 4 / 4.2 contract. `measured` = {min, max (glTF), triangles, bytes, materials [names], primitiveMaterials}. Raises ContractError listing
    every failure; returns {} when all hold."""
    lv, _, _ = asset_view(p, a)
    fp = footprint(p, a)
    lo, hi = measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    bad = []

    def need(ok, msg):
        if not ok:
            bad.append(msg)

    need(abs(outer[0] - fp["w"]) <= DIM_TOL and abs(outer[1] - fp["h"]) <= DIM_TOL and abs(outer[2] - fp["l"]) <= DIM_TOL,
         f"outer {outer} != asserted footprint {[fp['w'], fp['h'], fp['l']]} (1 mm)")
    need(abs(lo[1]) <= DIM_TOL, f"min y {lo[1]} not 0 (nothing below the rest plane, origin bottom)")
    need(abs(lo[0] + hi[0]) <= 0.002 and abs(lo[2] + hi[2]) <= 0.002, "bbox not centred in x / z")
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        wn = fp["nominalMattress"]["w"]
        need(wn + WIDTH_MIN - 1e-9 <= outer[0] <= wn + WIDTH_MAX + 1e-9, f"outer width {outer[0]} not in [W + 0.02, W + 0.03] with W {wn}")
        pinned = COVER_LENGTH if shape == "duvet" else SPREAD_LENGTH
        need(outer[2] <= pinned + LENGTH_SLACK + 1e-9, f"length {outer[2]} > {pinned} + {LENGTH_SLACK}")
        if shape == "duvet":
            need(COVER_TOL[0] <= outer[2] <= COVER_TOL[1], f"cover length {outer[2]} outside {COVER_TOL}")
            need(DUVET_H[0] <= outer[1] <= DUVET_H[1], f"duvet thickness {outer[1]} outside 4-6 cm")
        else:
            need(pinned - LENGTH_SLACK <= outer[2], f"bedspread length {outer[2]} too short")
            need(outer[1] <= SPREAD_H_MAX + 1e-9, f"bedspread thickness {outer[1]} > 1.2 cm")
    elif shape == "pillow":
        need(PILLOW_H[0] <= outer[1] <= PILLOW_H[1], f"pillow height {outer[1]} outside 12-14 cm")
        need(abs(outer[2] - 0.50) <= DIM_TOL, f"pillow along-Z {outer[2]} != 0.50")
    need(measured["triangles"] <= lv["maxTriangles"], f"{measured['triangles']} triangles > {lv['maxTriangles']}")
    need(measured["bytes"] <= MAX_BYTES, f"{measured['bytes']} bytes > {MAX_BYTES}")
    names = list(measured.get("materials", [])) + list(measured.get("primitiveMaterials", []))
    need(not any(G.looks_like_glass(n) for n in names), "a material name reads as glass")
    need(len(set(measured.get("primitiveMaterials", []))) == 1, "exactly one fabric primitive material expected")
    if bad:
        raise ContractError("; ".join(bad))
    return {}


# ------------------------------------------------------------------------------------ fit against the B1 beds (pure)


def bed_box(bed_params, style, size):
    """The bed bbox facts the spots and the pick use (from gen_bed.derive): {w, d, zmin, zmax, topY, mattressW}."""
    d = G.derive(bed_params, style, size)
    return {"w": d["outerW"], "d": d["D"], "zmin": d["zmin"], "zmax": d["zmax"], "topY": d["topY"], "mattressW": d["w"], "mattressL": d["l"]}


def family_members(p, assets, leaf, colourway):
    """The SIZE family of one leaf x colourway: [{assetId, member, w, l}] ascending by width (width first, then length)."""
    out = []
    for a in assets:
        if a["leaf"] == leaf and a["colourway"] == colourway:
            fp = footprint(p, a)
            out.append({"assetId": a["assetId"], "member": a["member"], "w": fp["w"], "l": fp["l"]})
    return sorted(out, key=lambda m: (m["w"], m["l"]))


def member_fits(member, host, overhang=FIT_OVERHANG):
    """The surfaceSupport footprint rule on BOTH host axes: the member may overhang `overhang` per side of the host bbox width and depth."""
    return member["w"] <= host["w"] + 2 * overhang + 1e-9 and member["l"] <= host["d"] + 2 * overhang + 1e-9


def pick_member(members, host, overhang=FIT_OVERHANG):
    """Local pure reference (66-D's pickFittingMember is not on main yet) of the duvet / bedspread width match (spec 5 R1): the widest member that
    fits the host on both axes (None if none fits)."""
    fitting = [m for m in members if member_fits(m, host, overhang)]
    return max(fitting, key=lambda m: (m["w"], m["l"])) if fitting else None


def fit_down(members, chosen, host, overhang=FIT_OVERHANG):
    """Spec 5 R1 for pillows and throws: keep the chosen member when it fits, else the largest fitting SMALLER member; never upsize; None if none fits."""
    if member_fits(chosen, host, overhang):
        return chosen
    smaller = [m for m in members if (m["w"], m["l"]) < (chosen["w"], chosen["l"]) and member_fits(m, host, overhang)]
    return max(smaller, key=lambda m: (m["w"], m["l"])) if smaller else None


def placement(bed, shape, fp):
    """Intervals {x: (lo, hi), z: (lo, hi)} of the product on the bed at its category spot (depth contract, spec 4):
    pillows' head edge at zmin + 0.10 (centred in x), duvet / bedspread / throws foot edge at zmax."""
    if shape == "pillow":
        z0 = bed["zmin"] + HEAD_ZONE_OFFSET
        return {"x": (-fp["w"] / 2, fp["w"] / 2), "z": (z0, z0 + fp["l"])}
    return {"x": (-fp["w"] / 2, fp["w"] / 2), "z": (bed["zmax"] - fp["l"], bed["zmax"])}


def fit_report(p, bed_params, assets=None):
    """The bed x family fit matrix: for every B1 bed x every duvet / bedspread family the picked member and the facts behind it (pure)."""
    assets = assets if assets is not None else p["assets"]
    rows = []
    beds = [(a["style"], a["colour"], a["size"]) for a in bed_params["assets"]]
    for style, colour, size in beds:
        bed = bed_box(bed_params, style, size)
        for leaf in ("yorgan-nevresim", "yatak-ortusu", "yastik", "battaniye"):
            for cid in p["leaves"][leaf]["colourways"]:
                fam = family_members(p, assets, leaf, cid)
                pick = pick_member(fam, bed) if leaf in ("yorgan-nevresim", "yatak-ortusu") else fit_down(fam, fam[-1], bed)  # fit-down starts from the largest member
                rows.append({"bed": f"{style}/{colour}/{size}", "leaf": leaf, "colourway": cid, "pick": pick["member"] if pick else None, "bedW": bed["w"], "bedD": bed["d"]})
    return rows


def fit_fixture(p, bed_params):
    """Parity fixture for 66-D's pickFittingMember: one row per B1 bed x family with the host dims, the family members, the mode (match for duvet /
    bedspread, fitDown for pillow / throw), the current member of the fit-down case (the largest) and the expected pick; plus the kept-small expectation."""
    rows = []
    for ba in bed_params["assets"]:
        d = G.derive(bed_params, ba["style"], ba["size"])
        bed = bed_box(bed_params, ba["style"], ba["size"])
        for leaf in LEAVES:
            for cid in p["leaves"][leaf]["colourways"]:
                fam = family_members(p, p["assets"], leaf, cid)
                match = leaf in ("yorgan-nevresim", "yatak-ortusu")
                pick = pick_member(fam, bed) if match else fit_down(fam, fam[-1], bed)
                small = None if match else fit_down(fam, fam[0], bed)
                rows.append({"bed": ba["assetId"], "host": {"w": bed["w"], "d": bed["d"], "h": d["H"]}, "leaf": leaf, "colourway": cid,
                             "mode": "match" if match else "fitDown", "members": [{"member": m["member"], "w": m["w"], "l": m["l"], "assetId": m["assetId"]} for m in fam],
                             "current": None if match else fam[-1]["member"], "expectedPick": pick["member"] if pick else None,
                             "expectedWhenCurrentIsSmallest": small["member"] if small else None})
    return rows


# ------------------------------------------------------------------------------------ fabric textures (numpy)


def _np():
    import numpy as np  # noqa: PLC0415 - Blender ships numpy

    return np


def _count(tile, size, lo=2):
    return max(lo, int(round(tile / size)))


def fabric_fields(look, color, color2, seed, h, w):
    """Tileable fields of one fabric tile (look.tileM square): dict mix (colour darkening 0..1), base (h, w, 3) linear colour, rough, height. All
    patterns use integer repeat counts per tile, so the tile wraps without a seam."""
    np = _np()
    kind, tile = look["kind"], look["tileM"]
    u = ((np.arange(w) + 0.5) / w)[None, :]
    v = ((np.arange(h) + 0.5) / h)[:, None]
    cloud = T.fbm(seed + 3, h, w, 2, 2, 3)
    base = np.broadcast_to(np.array(color, dtype=np.float64), (h, w, 3)).copy()
    rough = look["roughness"] + (cloud - 0.5) * 0.08
    if kind == "plain":
        n = _count(tile, look["weaveM"])
        wv = np.sin(np.pi * n * u) * np.sin(np.pi * n * v + 1.0)
        slub = T.qramp(T.fbm(seed + 1, h, w, _count(tile, 0.2), _count(tile, 0.004, 8)), 0.55, 0.97)
        height = wv * 0.5 + slub * 0.4
        mix = np.clip(slub * 0.35 + cloud * 0.25, 0.0, 1.0)
    elif kind == "satin":
        n = _count(tile, look["weaveM"])
        height = 0.15 * np.sin(2 * np.pi * n * (u + v)) + 0.5 * cloud
        mix = np.clip(cloud * 0.3, 0.0, 1.0)
    elif kind == "stripe":
        n = _count(tile, 2 * look["stripeM"], 1)
        s = np.clip((np.sin(2 * np.pi * n * u) * 0.5) * 8.0 + 0.5, 0.0, 1.0) * np.ones((h, 1))
        c2 = np.array(color2, dtype=np.float64)
        base = base * (1 - s[..., None]) + c2 * s[..., None]
        m = _count(tile, look["weaveM"])
        height = np.sin(np.pi * m * u) * np.sin(np.pi * m * v + 1.0) * 0.5
        mix = np.clip(cloud * 0.3, 0.0, 1.0)
    elif kind == "linen":
        n = _count(tile, look["weaveM"])
        wv = np.sin(np.pi * n * u) * np.sin(np.pi * n * v + 1.0)
        slub = T.qramp(T.fbm(seed + 1, h, w, _count(tile, 0.2), _count(tile, 0.0035, 8)), 0.35, 0.95)
        slub2 = 0.6 * T.qramp(T.fbm(seed + 2, h, w, _count(tile, 0.006, 8), _count(tile, 0.2), 2), 0.5, 0.9)
        height = wv * 0.5 + np.maximum(slub, slub2) * 0.7
        mix = np.clip(np.maximum(slub, slub2) * 0.55 + cloud * 0.35, 0.0, 1.0)
    elif kind == "waffle":
        n = _count(tile, look["weaveM"], 4)
        cell = (np.sin(np.pi * n * u) * np.sin(np.pi * n * v)) ** 2
        height = cell + 0.15 * cloud
        mix = np.clip((1.0 - cell) * 0.35 + cloud * 0.1, 0.0, 1.0)
    elif kind == "quilt":
        m = _count(tile, look["weaveM"], 1)  # weaveM = diamond cell edge of the quilted seams
        d = np.abs(np.sin(np.pi * m * (u + v))) * np.abs(np.sin(np.pi * m * (u - v)))
        puff = d**0.5
        n = _count(tile, 0.0016)
        height = puff * 1.0 + 0.04 * np.sin(np.pi * n * u) * np.sin(np.pi * n * v)
        mix = np.clip((1.0 - puff) * 0.5 + cloud * 0.1, 0.0, 1.0)
    elif kind == "knit":
        nu, nv = _count(tile, look["weaveM"]), _count(tile, look["weaveM"] * 0.85)
        zig = np.abs(((v * nv) % 1.0) - 0.5) * 0.3
        col = 0.5 + 0.5 * np.sin(2 * np.pi * (u * nu + zig))
        row = 0.65 + 0.35 * np.sin(2 * np.pi * v * nv)
        height = col**1.4 * row + 0.2 * cloud
        mix = np.clip((1.0 - col) * 0.45 + cloud * 0.15, 0.0, 1.0)
        rough = look["roughness"] + (cloud - 0.5) * 0.05
    elif kind == "plush":
        nap = T.fbm(seed + 2, h, w, min(w // 2, 512), min(h // 2, 512), 2)
        height = nap * 0.7
        mix = np.clip(T.qramp(T.fbm(seed + 1, h, w, 9, 9, 4), 0.05, 0.95) * 0.5 + (nap - 0.5) * 0.4, 0.0, 1.0)
    else:  # muslin: loose gauze with crinkles
        n = _count(tile, look["weaveM"])
        gauze = (np.abs(np.sin(np.pi * n * u)) + np.abs(np.sin(np.pi * n * v))) / 2.0
        crinkle = T.fbm(seed + 1, h, w, 8, 8, 4)
        height = crinkle * 1.2 + gauze * 0.2
        mix = np.clip(crinkle * 0.35 + (1.0 - gauze) * 0.15, 0.0, 1.0)
    lin = base * (1.0 - 0.32 * mix[..., None])
    return {"lin": lin, "rough": np.clip(rough, 0.0, 1.0), "height": height}


def synth_textures(look, color, color2, seed, base_px, orm_px, jpeg_q, tex_dir, mat_name):
    """Tileable base colour + ORM + normal JPEGs; writes the files the render twin loads and returns ({mat: {baseColor, orm, normal}}, info)."""
    np = _np()
    os.makedirs(tex_dir, exist_ok=True)
    tile = look["tileM"]
    f = base_px // orm_px
    fields = fabric_fields(look, color, color2, seed, base_px, base_px)
    srgb = C.srgb_encode(fields["lin"]).astype(np.float32)
    oh = ow = orm_px
    rough = T._down(fields["rough"], f)
    nrm = C.normal_from_height(T._down(fields["height"], f), tile / ow, tile / oh, look["reliefM"])
    orm = np.zeros((oh, ow, 3), dtype=np.float32)
    orm[..., 0] = 1.0
    orm[..., 1] = rough
    files = {}
    for key, arr, q in (("baseColor", srgb, jpeg_q), ("orm", orm, 95), ("normal", nrm, 95)):
        suffix = {"baseColor": "basecolor", "orm": "orm", "normal": "normal"}[key]
        path = os.path.join(tex_dir, f"{mat_name}_{suffix}.jpg")
        files[key] = (C._save_image(arr, path, "JPEG", q), "image/jpeg")
    return {mat_name: files}, {mat_name: {"basePx": [base_px, base_px], "ormPx": [ow, oh], "tileM": tile}}


def sheen_of(look, color):
    """KHR_materials_sheen: colour (linear) = lightened base colour x strength, roughness from the look."""
    lit = [c + (1 - c) * look["sheenLighten"] for c in color]
    return [round(v * look["sheenStrength"], 4) for v in lit], look["sheenRoughness"]


# ------------------------------------------------------------------------------------ Blender part


def _bpy():
    if C.bpy is None:
        raise SystemExit("gen_bedding: this step needs Blender (run it with `blender -b -P gen_bedding.py -- ...`)")
    return C.bpy


def B(x, y, z):
    """Design (glTF) -> Blender coordinates."""
    return (x, -z, y)


def build_object(name, mesh, mat, smooth_angle):
    bmesh = C.bmesh
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    verts = [bm.verts.new(B(*v)) for v in mesh["verts"]]
    for f in mesh["faces"]:
        face = bm.faces.new([verts[i] for i in f])
        for lp, i in zip(face.loops, f):
            lp[uvl].uv = mesh["uvs"][i]
    return C.make_obj(name, bm, mat, True, smooth=True, sharp_angle=smooth_angle)


def bed_for(p, a, bed_params):
    """The B1 bed the room render puts the asset on (gen_bed's builder): style / colour from the params, the size from the width or renderBed."""
    lv, _, _ = asset_view(p, a)
    size = width_of(p, a["member"])["bedSize"] if lv["shape"] in ("duvet", "bedspread") else lv["renderBed"][a["member"]]
    asset = next(x for x in bed_params["assets"] if x["style"] == p["bed"]["style"] and x["colour"] == p["bed"]["colour"] and x["size"] == size)
    return asset, G.derive(bed_params, asset["style"], asset["size"])


def spot_offset(bed, shape, fp):
    """Design-space (x, y, z) of the product's bottom-centre on its bed (rests on the mattress top)."""
    pl = placement(bed, shape, fp)
    return (0.0, bed["topY"], (pl["z"][0] + pl["z"][1]) / 2)


def render_studio(p, fp, seed, samples, path):
    wall = C.factor_mat("studio_wall", (0.42, 0.43, 0.45), 0.85)
    floor = C.factor_mat("studio_floor", (0.24, 0.24, 0.25), 0.6)
    s = max(fp["w"], fp["l"])
    C.box("floor", (0, 0, -0.05), (8, 8, 0.1), floor, 0, product=False)
    C.box("backdrop", (0, fp["l"] / 2 + 1.2, 1.5), (8, 0.1, 3.0), wall, 0, product=False)
    C.world((0.78, 0.78, 0.80), 0.4)
    C.add_area("key", (-1.6 * s, -1.4 * s - 1.0, 2.2 * s + 0.8), (0, 0, 0.05), 1.6, 120 + 80 * s, (1.0, 0.95, 0.88))
    C.add_area("fill", (1.8 * s, -1.2 * s - 0.8, 1.2 * s + 0.6), (0, 0, 0.05), 2.0, 40 + 30 * s, (0.92, 0.95, 1.0))
    C.camera((0.4 * s, -0.85 * s - 0.2, 0.75 * s + 0.2), (0.0, 0.0, fp["h"] / 2), 40)
    C.setup_render(p["render"], seed, samples)
    C.render_to(path)
    C.clear_non_products()


def write_exclusive(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)


def sha_of_files(*names):
    blob = b""
    for name in names:
        with open(os.path.join(HERE, name), "rb") as fh:
            blob += fh.read()
    return C.sha256_bytes(blob)


def script_sha():
    return sha_of_files(SCRIPT_NAME, "gen_common.py", "gen_textile.py")


def bed_shas(bed_raw):
    """(gen_bed.py sha, sha of the B1 params bytes that were actually loaded for the room render)."""
    return sha_of_files("gen_bed.py"), C.sha256_bytes(bed_raw)


def generate_asset(p, bed_params, bed_raw, asset, directory, image_digest, params_sha, version, samples, do_render, dry_run):
    bpy = _bpy()
    lv, look, cw = asset_view(p, asset)
    aid = asset["assetId"]
    seed = C.seed_of(aid)
    fp = footprint(p, asset)
    C.reset()
    C.configure_cycles(p["render"], seed, 1)
    mat_name = lv["material"]
    tex_dir = os.path.join(directory, "_tex")
    textures, bake_info = synth_textures(look, cw["color"], cw.get("color2"), C.seed_of(f"{asset['leaf']}-{asset['colourway']}") % 100003, lv["baseColorPx"], p["bake"]["ormPx"], p["bake"]["jpegQuality"], tex_dir, mat_name)
    mat = T.holder_mat(mat_name)
    meshes = mesh_parts(p, asset, seed)
    for k, mesh in enumerate(meshes):
        build_object(f"{mat_name}{k}", mesh, mat, 0.6 if lv["shape"] != "pillow" else 3.2)
    merged = C.merge_by_material()
    export_objs = []
    for key in sorted(merged):
        ob = merged[key]
        ob.name = key
        export_objs.append(ob)
    tris = C.tri_count(export_objs)
    if tris > lv["maxTriangles"]:
        raise SystemExit(f"gen_bedding: {aid} has {tris} triangles (> {lv['maxTriangles']})")
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(export_objs, raw_glb)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    sheen_colour, sheen_rough = sheen_of(look, cw["color"])
    overrides = {mat_name: {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sheen_colour, "sheenRoughnessFactor": sheen_rough}}}}
    glb = C.patch_glb(raw, textures, None, GENERATOR_TAG, overrides)
    glb_path = os.path.join(directory, f"{aid}.glb")
    write_exclusive(glb_path, glb)
    stats = C.glb_stats(glb)
    measured_in = {"min": stats["min"], "max": stats["max"], "triangles": stats["triangles"], "bytes": len(glb), "materials": stats["materials"],
                   "primitiveMaterials": stats["primitiveMaterials"]}
    try:
        check_contract(p, asset, measured_in)
    except ContractError as error:
        raise SystemExit(f"gen_bedding: {aid} violates the bedding contract: {error}")
    outputs_names = [f"{aid}.glb"]
    if do_render:
        for ob in export_objs:
            ob.data.materials[0] = T.render_twin(look["kind"], None, ob.name, tex_dir, {"color": sheen_colour, "roughness": sheen_rough})
        s_n = samples if samples else p["render"]["samples"]
        render_studio(p, fp, seed, s_n, os.path.join(directory, "studio.webp"))
        bed_asset, d = bed_for(p, asset, bed_params)
        ov = bpy.data.objects.new("anchor_v", None)
        rv = bpy.data.objects.new("anchor_h", None)
        rv.rotation_euler = (0.0, 0.0, math.pi / 2)
        for an in (ov, rv):
            bpy.context.scene.collection.objects.link(an)
        G.build_bed(bed_params, bed_asset, d, (ov, rv), seed)  # the matching B1 bed, through gen_bed.py's builder (procedural render materials)
        x, y, z = spot_offset(bed_box(bed_params, bed_asset["style"], bed_asset["size"]), lv["shape"], fp)
        for ob in export_objs:
            ob.location = B(x, y, z)
        G.render_room(bed_params, d, seed, s_n, os.path.join(directory, "room.webp"))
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
    gen_bed_sha, bed_params_sha = bed_shas(bed_raw)
    measured = {
        "outer": {"width": size[0], "height": size[1], "depth": size[2]},
        "min": stats["min"],
        "max": stats["max"],
        "triangles": stats["triangles"],
        "primitiveMaterials": stats["primitiveMaterials"],
        "extensionsUsed": stats["extensionsUsed"],
        "glbBytes": len(glb),
        "intended": {"width": fp["w"], "height": fp["h"], "depth": fp["l"]},
        "bake": bake_info,
    }
    for key in ("nominalMattress", "nominalSeat"):
        if key in fp:
            measured[key] = fp[key]
    if lv["shape"] in ("duvet", "bedspread"):
        measured["coverLength" if lv["shape"] == "duvet" else "spreadLength"] = size[2]
    receipt = {
        "assetId": aid,
        "leaf": asset["leaf"],
        "colourway": asset["colourway"],
        "member": asset["member"],
        "titleTr": title_tr(p, asset),
        "paramsSha256": params_sha,
        "scriptSha256": script_sha(),
        "genBedSha256": gen_bed_sha,
        "bedParamsSha256": bed_params_sha,
        "blender": version,
        "imageDigest": image_digest or "local-dry-run",
        "dryRun": bool(dry_run),
        "seed": seed,
        "outputs": outputs,
        "measured": measured,
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def generate(params_path, out_dir, image_digest, allow_other_blender, only, samples, do_render):
    bpy = _bpy()
    raw, p = read_params(params_path)
    with open(os.path.join(os.path.dirname(os.path.abspath(params_path)), p["bed"]["paramsFile"]), "rb") as fh:
        bed_raw = fh.read()
    bed_params = json.loads(bed_raw.decode("utf-8"))
    G.validate_params(bed_params)
    version = bpy.app.version_string.split(" ")[0]
    if version != p["blender"] and not allow_other_blender:
        raise SystemExit(f"gen_bedding: Blender {version} is not the pinned {p['blender']} (use the renoda/blender image)")
    if not allow_other_blender and not (image_digest or "").startswith(IMAGE_DIGEST_PREFIX):
        raise SystemExit("gen_bedding: --image-digest sha256:... of renoda/blender:4.2.3 is required")
    if os.environ.get("PYTHONHASHSEED") != "0" and not allow_other_blender:
        raise SystemExit("gen_bedding: PYTHONHASHSEED=0 is required")
    params_sha = C.sha256_bytes(raw)
    assets = [a for a in p["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_bedding: --only names an unknown assetId")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    for asset in assets:  # fail fast: nothing is generated when any target already exists
        final = os.path.join(out_dir, asset["assetId"])
        if os.path.exists(final):
            raise SystemExit(f"gen_bedding: {final} already exists (outputs are never overwritten)")
    for asset in assets:
        t0 = time.time()
        final = os.path.join(out_dir, asset["assetId"])
        directory = os.path.join(out_dir, f".tmp-{asset['assetId']}")
        if os.path.isdir(directory):
            shutil.rmtree(directory)
        os.makedirs(directory)
        receipt, tris = generate_asset(p, bed_params, bed_raw, asset, directory, image_digest, params_sha, version, samples, do_render, allow_other_blender)
        os.rename(directory, final)
        print(json.dumps({"assetId": asset["assetId"], "seconds": round(time.time() - t0, 1), "triangles": tris, "measured": receipt["measured"]["outer"],
                          "glbBytes": receipt["measured"]["glbBytes"], "outputs": receipt["outputs"]}, sort_keys=True))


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
