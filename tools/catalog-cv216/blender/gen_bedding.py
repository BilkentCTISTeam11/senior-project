"""CV2-24 wave B2 bedding generator (`yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye`). Output licence: CC0-1.0, author Renoda. No third-party inputs.

Blender is a build tool only: this script runs headless (pinned image `renoda/blender:4.2.3` for the frozen run) and writes, per asset,

    <out>/<assetId>/<assetId>.glb        glTF Y-up, metres, X = bed width, +Z = foot, origin bottom-centre of the OUTER bbox (min y 0, x / z centred)
    <out>/<assetId>/<assetId>.fold.glb   duvet and bedspread only: the folded model (Wp/2 x Lp/4, 8 layers), same material and textures, own bounds
    <out>/<assetId>/studio.webp          studio render (Cycles CPU, fixed seed/threads, no denoise)
    <out>/<assetId>/room.webp            the bedding on its matching B1 bed (highest bed style of params `bed`, gen_bed.py's builder)
    <out>/<assetId>/room-low.webp        duvet / bedspread: the same on the lowest B1 bed (params `bed.lowStyle`)
    <out>/<assetId>/fold.webp            duvet / bedspread: the folded model on a synthetic low host
    <out>/<assetId>/receipt.json         {assetId, paramsSha256, sizesSha256, drapeSha256, scriptSha256, genBedSha256, bedParamsSha256, blender, imageDigest, outputs[...], measured}

Server run (owner's SSH pane, no sudo, no network; the prototype is one draped duvet, one bedspread, one pillow, one throw via --only; the folded
models come with the duvet and the bedspread):

    docker run --rm --network none -v ~/catalog-gen/cv216-24b:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_bedding.py -- \\
        --params /work/params-24b2.json --out /work/out-b2-proto \\
        --only yorgan-nevresim-ranforce-gri-160,yatak-ortusu-pike-beyaz-160,yastik-ranforce-gri-2li,battaniye-orgu-krem-buyuk \\
        --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

The work directory needs gen_bedding.py, gen_common.py, gen_textile.py (helpers), gen_bed.py, frozen_duvet.py, fitted_sheet.py, drape_rules.py, params-24b1.json (room render bed),
bedding-sizes-v1.json and drape-v1.json next to each other, and since step 4j always `cloth_drape/freeze.py` + `cloth_drape/frozen/cloth-drape-v1/` (every run validates the drape rules
against the frozen manifest). `--check-params` validates the params, the size table and drape-v1.json (structure, rules table, and the value drift against the frozen duvet meshes
and the fitted sheets) without `bpy`; `--write-drape PATH` (pure, no `bpy`) regenerates drape-v1.json (version 4, step 4j). CLI, receipt, atomic `.tmp-<id>` directories, the strict pinned-Blender guard and
`--allow-other-blender` (dry run: receipt `"dryRun": true`, `imageDigest` `local-dry-run`, the importer's `freeze` refuses it) are the same as `gen_bed.py`.

Step 4h (spec CV2-24 rev 15 4.2b): `--frozen-duvet` builds the duvet (`yorgan-nevresim`) from the byte-canonical meshes in `cloth_drape/frozen/cloth-drape-v1/` (no
solver): `frozen_duvet.py` verifies the pinned manifest hash and every frozen file, then the mesh is normalised, its metric UVs divided by the look's `tileM`, the
spec 4.2b.1 gates are recomputed on it, and the receipt records the frozen mesh / manifest / bake image hashes (`clothMeshSha256`, `clothManifestSha256`,
`clothImageDigest`, `envelopeSha256`, ...). Any sha mismatch, missing file, unknown width or tampered manifest stops generation before anything is written. The
work directory then also needs `frozen_duvet.py` and `cloth_drape/freeze.py` + `cloth_drape/frozen/cloth-drape-v1/`. `--check-frozen` runs the same verification and
gates without `bpy`.

Step 4j (spec CV2-24 rev 15 4.2b.7): the frozen duvet is now the DEFAULT (`--frozen-duvet` stays as a no-op); the pinned skirt duvet of rev 13 is only generated with the explicit
`--legacy-skirt-duvet` (the bedspread joined the frozen slabs in step 4m-b, see below). `drape-v1.json` is version 4: a top-level `rules` table keyed by `drape_version`
(head offset 0.55 for the duvet and 0 for the sheet, support margins, consistency ranges; numbers taken from the frozen manifest and `fitted_sheet.py`, see `rules_v4`) and, per asset id,
the MEASURED `drape`, `support`, `outer`, `ref` (and `fold` / `realSize` for the duvet) of the 48 frozen duvets and the 48 fitted sheets. The consistency guard is `drape_rules.py`.
`--write-fixtures DIR` writes the three fixtures (fit matrix, explicit sizes, guard rows). Receipts carry `drapeVersion` (4, or 3 for the legacy skirt).

Step 4m-b (spec CV2-24 4.2b.3, D23): the bedspread (`yatak-ortusu`) is generated the same way, FROM the six frozen bedspread slabs of the same set (default; no flag): `frozen_duvet.py` takes a `leaf`, the
gates are the duvet's except the centring (OPEN DEVIATION, see `frozen_duvet.BEDSPREAD_GATES`) and the height above the rest plane (0.02-0.06), the look keeps the pike / kapitone pattern with its relief x 0.3
(`look_of`, tune `reliefOnlyScale`), the head offset is 0.55 and `drape-v1.json` carries the bedspread's rules row plus its 24 assets. The rev-13 skirt bedspread is only generated with the explicit
`--legacy-skirt-bedspread` (drape version 3, refused for new imports); `--legacy-skirt-duvet` drops only the duvet. `--check-frozen` reports both leaves.

Step 4i (spec CV2-24 rev 15 4.2b.5): `--fitted-sheet` generates the 48 fitted sheets (`carsaf`, 8 duvet colourways x 6 widths) from `params-24i.json` (`--sheet-params`;
its colourways, looks, bake and render come from `params-24b2.json`): `fitted_sheet.py` builds ONE procedural model per (width, colourway) for the tallest B1 mattress (0.235),
top-aligned, with the gates against the four B1 frame-box styles at the engine placement; no solver, no folded model, no frozen mesh. Outputs per asset: `<id>.glb`, `studio.webp`,
`room.webp` (highest bed), `room-low.webp` (lowest bed, mattress 0.225: the hem sinks below the mattress-bottom plane there) and `receipt.json` (drape {side 0, foot 0, down}, support,
`builtForMattressM`, `sinkBelowMattressM`, mesh / envelope / params hashes). `--check-sheet` runs the same pure gates without `bpy`; `--write-sheet-prices PATH` writes the PLACEHOLDER
price file. Server run, same pattern (the work directory also needs `fitted_sheet.py` and `params-24i.json`):

    docker run --rm --network none -v ~/catalog-gen/cv216-24b:/work renoda/blender:4.2.3 \\
      env PYTHONHASHSEED=0 blender -b --factory-startup -P /work/gen_bedding.py -- \\
        --params /work/params-24b2.json --fitted-sheet --sheet-params /work/params-24i.json --out /work/out-sheet \\
        --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"

Contract (CV2-24 rev 11 section 4.2a), asserted per asset before the receipt is written and again by `test_gen_bedding.py`:

* DRAPING duvet + cover and bedspread on REAL retail sizes (bedding-sizes-v1.json): a top cover lying on the mattress (support footprint = mattress W + 0.025 by
  mattress L + 0.008, head end at the mattress head end, foot edge at the bed bbox zmax) and a skirt (rolled edge, flare, vertical panel, rounded hem, rounded
  foot corners, seeded hem ripple) hanging on the two sides and the foot; drape (rev 12): ONE uniform model drop per leaf (duvet 0.30, bedspread 0.38) on the sides AND the foot, so the hem is level and covers the mattress side; the real retail
  size only names the product (the drops it would imply, Ds = (Wp - Wm)/2 - c and Df = (Lp - Lm) - c, are informational); the rest plane
  (underside of the top cover) is the plane y = down of the GLB; outer w = support w + 2 side, outer l = support l + foot, outer h = thickness + down;
* the folded model of every duvet / bedspread: footprint Wp/2 x Lp/4, 8 layers (duvet 0.03, bedspread 0.008 each), staggered edges, <= 6 000 triangles;
* pillow 0.70 x 0.50 x 12-14 cm (1 adet) or two with a 2 cm gap, 1.42 wide (2'li); throws are folded stacks (large 3 x 0.02 = 0.06, small 4 x 0.02 = 0.08),
  footprints 1.30 x 0.57 and 0.65 x 0.45 unchanged;
* the GLB bbox equals the asserted outer dims within 1 mm (66-D reads geometricSize from the asset bounds); min y 0; x / z centred;
* opaque fabric with KHR_materials_sheen, baked base colour + ORM + normal (numpy, tileable), no glass-like material name, 0 glass primitives;
* triangles: pillow <= 4 000, draped duvet / bedspread <= 20 000, folded models and throws <= 6 000; base colour 1024 (duvet 2048), ORM and normal 1024; file
  <= 4 MB (folded <= 2 MB);
* the bed x family pick and state tests (`bedding_state`, `pick_match`, `fit_down`, fixtures) run against the 48 B1 beds of params-24b1.json (pure,
  test_gen_bedding.py); they are local references, 66-D's real `pickFittingMember` is not on main yet.

All geometry is built in DESIGN space (glTF axes) and mapped to Blender with (x, y, z) -> (x, -z, y), a proper rotation, exactly like gen_bed.py. The
whole mesh (vertices, faces, UVs, bounds, volume, triangle count) is computed in pure Python first (`slab_mesh`, `skirt_mesh`, `stack_mesh`, `pillow_mesh`,
`mesh_parts`, `fold_parts`), so dimensions, watertightness, orientation, clearance and budgets are unit-tested without Blender; the bpy part only turns those
meshes into objects. `gen_textile.py` and `gen_common.py` are used unchanged (helpers only); `gen_bed.py` is not touched.
"""

from __future__ import annotations

import argparse
import functools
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
import frozen_duvet as FD  # noqa: E402  (step 4h: the frozen slab duvet meshes, pure)
import fitted_sheet as FS  # noqa: E402  (step 4i: the fitted sheet, pure)
import drape_rules as DR  # noqa: E402  (step 4j: the drape_version rules table and its evaluator, pure)

SET_ID = "cv224-b2"
BLENDER_VERSION = "4.2.3"
IMAGE_DIGEST_PREFIX = "sha256:"
GENERATOR_TAG = "Renoda gen_bedding.py (CV2-24 B2)"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
SHAPES = ("duvet", "bedspread", "pillow", "throw")
LEAVES = ("yorgan-nevresim", "yatak-ortusu", "yastik", "battaniye")
DRAPE_LEAVES = ("yorgan-nevresim", "yatak-ortusu")
LOOK_KINDS = ("plain", "satin", "stripe", "linen", "waffle", "quilt", "knit", "plush", "muslin")
PATTERN_KINDS = ("none", "quilt", "diamond")
# contract constants (spec 4 / 4.2 / 4.2a)
SUPPORT_OVERHANG = 0.0125  # rolled edge a side: support w = Wm + 0.025
FOOT_GAP = 0.008  # the B1 footGapM: support l = Lm + 0.008, so the foot edge is at the bed bbox zmax
SUPPORT_W_RANGE = (0.02, 0.03)
SUPPORT_L_TOL = 0.005
DRAPE_TOL = 0.002  # down against the pinned leaf drop
HEM_TOL = 0.005
PILLOW_H = (0.12, 0.14)
HEAD_ZONE_OFFSET = 0.10  # BED_HEAD_ZONE_OFFSET (66-D): pillow head edge at bbox.zmin + 0.10
PILLOW_ALONG = 0.50
FIT_OVERHANG = 0.02  # per side, the surfaceSupport footprint rule
DRAPE_UNDERSIZE_MAX = 0.12  # 66-D / engine constant: a member narrower or shorter than the host top by more than this never drapes
DRAPE_FLOOR_CLEARANCE = 0.02
SEAT_FRACTION = 0.45
FRAME_CLEARANCE = 0.005
DIM_TOL = 0.001
MAX_BYTES = 4 * 1024 * 1024
MAX_FOLD_BYTES = 2 * 1024 * 1024
MAX_FOLD_TRIANGLES = 6000
DRAPE_MAX_TRIANGLES = 20000
FOLD_LAYERS = 8
# table of 4.2a.3 (pinned): top thickness, reach (side = foot), skirt panel thickness
SLAB_PINS = {"duvet": {"heightM": 0.055, "reachM": 0.075, "panelM": 0.02, "dropM": 0.30, "edgeAllowanceM": 0.04, "foldLayerM": 0.03},
             "bedspread": {"heightM": 0.010, "reachM": 0.055, "panelM": 0.012, "dropM": 0.38, "edgeAllowanceM": 0.02, "foldLayerM": 0.008}}
# profile sampling of the skirt sweep: flare rows, vertical rows, hem cap points
THROW_LAYERS = {"buyuk": (3, 0.02), "kucuk": (4, 0.02)}
# skirt profile sampling (rev 13, belly and return): SHOULDER rows from the rim to the belly peak, RETURN rows from the belly back to the hem, CAP points of the half circle
SKIRT_NSHOULDER, SKIRT_NRETURN, SKIRT_NCAP = 6, 4, 5
SKIRT_OUTER = SKIRT_NSHOULDER + 1 + SKIRT_NRETURN  # 11 outer-face points (and 11 inner-face points)
SKIRT_RING = 2 * SKIRT_OUTER + SKIRT_NCAP  # 27 vertices per ring (outer, cap, inner)
SKIRT_HEM_INDEX = SKIRT_OUTER + (SKIRT_NCAP - 1) // 2  # ring index of the lowest hem vertex (cap theta = 90 deg)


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
    _keys(p, ["blender", "set", "licence", "render", "bake", "geometry", "bed", "drape", "widths", "looks", "colourways", "leaves", "assets"], "params")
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
    _keys(p["bed"], ["paramsFile", "style", "colour", "lowStyle", "lowColour"], "bed")
    _str(p["bed"]["paramsFile"], "bed.paramsFile")
    pf = p["bed"]["paramsFile"]
    _bare_json(pf, "bed.paramsFile")
    for k in ("style", "colour", "lowStyle", "lowColour"):
        _str(p["bed"][k], f"bed.{k}")
    bed_path = os.path.join(HERE, pf)
    if os.path.isfile(bed_path):
        with open(bed_path, "rb") as fh:
            bed_assets = json.loads(fh.read().decode("utf-8")).get("assets", [])
        for sk, ck in (("style", "colour"), ("lowStyle", "lowColour")):
            if not any(x.get("style") == p["bed"][sk] and x.get("colour") == p["bed"][ck] for x in bed_assets):
                raise ParamsError(f"bed.{sk} / bed.{ck} must exist in the B1 bed params")
    _keys(p["drape"], ["sizesFile", "drapeFile", "version"], "drape")
    _bare_json(p["drape"]["sizesFile"], "drape.sizesFile")
    _bare_json(p["drape"]["drapeFile"], "drape.drapeFile")
    if p["drape"]["version"] != 3:  # version 3 = reach 0.075 / 0.055 and the belly-and-return skirt (rev 13); 1 (derived Ds / Df) and 2 (uniform drop) were never frozen
        raise ParamsError("drape.version must be 3")
    # widths: the six mattress widths of the B1 beds
    if not isinstance(p["widths"], list) or len(p["widths"]) != 6:
        raise ParamsError("widths: six mattress widths expected")
    members = []
    for i, w in enumerate(p["widths"]):
        _keys(w, ["member", "w", "l", "bedSize"], f"widths[{i}]")
        _num(w["w"], f"widths[{i}].w", 0.8, 2.0)
        _num(w["l"], f"widths[{i}].l", 1.8, 2.1)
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
        slab = ["heightM", "reachM", "panelM", "dropM", "bellyFrac", "returnM", "lobeM", "lobeWaveM", "cornerGatherM", "edgeRadiusM", "stepM", "pathStepM", "cornerSegments", "rippleM", "skirtRippleM", "patterns", "fold"]
        extra = {"duvet": slab, "bedspread": slab, "pillow": ["widthM", "depthM", "heightM", "gapM", "exponents", "pinch", "seam", "dimple", "rings", "around"], "throw": []}[shape]
        _keys(lv, common + extra, f"leaves.{leaf}")
        _str(lv["titleTr"], f"leaves.{leaf}.titleTr")
        _str(lv["material"], f"leaves.{leaf}.material")
        if G.looks_like_glass(lv["material"]):
            raise ParamsError(f"leaves.{leaf}.material {lv['material']!r} reads as glass to the web")
        names.append(lv["material"])
        if lv["baseColorPx"] != (2048 if shape == "duvet" else 1024):
            raise ParamsError(f"leaves.{leaf}.baseColorPx: base colour 1024 (duvet 2048)")
        want_tris = {"duvet": DRAPE_MAX_TRIANGLES, "bedspread": DRAPE_MAX_TRIANGLES, "pillow": 4000, "throw": 6000}[shape]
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
            pins = SLAB_PINS[shape]
            for k in ("heightM", "reachM", "panelM", "dropM"):  # the table of 4.2a.3 is pinned
                if lv[k] != pins[k]:
                    raise ParamsError(f"leaves.{leaf}.{k} is pinned at {pins[k]} (spec 4.2a.3)")
            _num(lv["bellyFrac"], f"leaves.{leaf}.bellyFrac", 0.3, 0.6)  # belly peak at this fraction of the drop
            _num(lv["returnM"], f"leaves.{leaf}.returnM", 0.0, 0.03)  # how far the hem swings back from the belly (the air gap)
            _num(lv["lobeM"], f"leaves.{leaf}.lobeM", 0.0, 0.03)  # one-sided inward fold lobes below the belly
            _num(lv["lobeWaveM"], f"leaves.{leaf}.lobeWaveM", 0.1, 0.5)
            _num(lv["cornerGatherM"], f"leaves.{leaf}.cornerGatherM", 0.0, 0.03)  # one-sided inward gather of the two foot corners
            _num(lv["edgeRadiusM"], f"leaves.{leaf}.edgeRadiusM", 0.005, 0.05)
            _num(lv["stepM"], f"leaves.{leaf}.stepM", 0.02, 0.06)
            _num(lv["pathStepM"], f"leaves.{leaf}.pathStepM", 0.02, 0.06)
            _int(lv["cornerSegments"], f"leaves.{leaf}.cornerSegments", 3, 12)
            _num(lv["rippleM"], f"leaves.{leaf}.rippleM", 0, 0.006)
            _num(lv["skirtRippleM"], f"leaves.{leaf}.skirtRippleM", 0, 0.02)
            fd = lv["fold"]
            _keys(fd, ["layers", "layerM", "staggerM", "edgeOpenM", "edgeFoldM", "stepM", "lowerStepM", "rippleM", "maxTriangles"], f"leaves.{leaf}.fold")
            if fd["layers"] != FOLD_LAYERS or fd["layerM"] != pins["foldLayerM"]:
                raise ParamsError(f"leaves.{leaf}.fold: {FOLD_LAYERS} layers of {pins['foldLayerM']} m (spec 4.2a.6)")
            if fd["maxTriangles"] != MAX_FOLD_TRIANGLES:
                raise ParamsError(f"leaves.{leaf}.fold.maxTriangles must be {MAX_FOLD_TRIANGLES}")
            _num(fd["staggerM"], f"leaves.{leaf}.fold.staggerM", 0.002, 0.02)
            _num(fd["edgeOpenM"], f"leaves.{leaf}.fold.edgeOpenM", 0.003, 0.03)
            _num(fd["edgeFoldM"], f"leaves.{leaf}.fold.edgeFoldM", 0.003, 0.03)
            _num(fd["stepM"], f"leaves.{leaf}.fold.stepM", 0.02, 0.1)
            _num(fd["lowerStepM"], f"leaves.{leaf}.fold.lowerStepM", 0.05, 0.2)
            _num(fd["rippleM"], f"leaves.{leaf}.fold.rippleM", 0, 0.003)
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
                _keys(m, ["titleTr", "wM", "dM", "layers", "layerM", "staggerM", "edgeOpenM", "edgeFoldM", "stepM", "rippleM"], f"leaves.battaniye.members.{mk}")
                _str(m["titleTr"], f"leaves.battaniye.members.{mk}.titleTr")
                _num(m["wM"], "wM", 0.3, 1.5)
                _num(m["dM"], "dM", 0.3, 1.0)
                if (m["layers"], m["layerM"]) != THROW_LAYERS[mk]:  # spec 4.2a.7: large 3 x 0.02 = 0.06, small 4 x 0.02 = 0.08
                    raise ParamsError(f"leaves.battaniye.members.{mk}: layers x layerM must be {THROW_LAYERS[mk]}")
                _num(m["staggerM"], "staggerM", 0.002, 0.02)
                _num(m["edgeOpenM"], "edgeOpenM", 0.003, 0.05)
                _num(m["edgeFoldM"], "edgeFoldM", 0.003, 0.05)
                _num(m["stepM"], "stepM", 0.01, 0.1)
                _num(m["rippleM"], "rippleM", 0, 0.003)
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


def _bare_json(name, where):
    _str(name, where)
    if os.path.basename(name) != name or name in (".", "..") or not name.endswith(".json") or "\\" in name:
        raise ParamsError(f"{where} must be a bare .json file name next to the params")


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


def read_inputs(params_path, check_drape=True):
    """Params + the frozen size table + drape-v1.json (version 4, spec 4.2b.7) next to them, all validated: the drape file's structure, its rules table (equal to the generated one) and
    every entry against its own leaf rule. The value drift against the frozen meshes and the fitted sheets is `check_drape_file` (`--check-params`, the drift tests).
    Returns {raw, params, sizes, sizesRaw, drape, drapeRaw}; raises ParamsError / SizesError / ContractError."""
    raw, params = read_params(params_path)
    base = os.path.dirname(os.path.abspath(params_path))
    sizes_raw, sizes = read_json_bytes(os.path.join(base, params["drape"]["sizesFile"]))
    validate_sizes(sizes)
    drape_raw, drape = read_json_bytes(os.path.join(base, params["drape"]["drapeFile"]))
    if check_drape:  # `--write-drape` regenerates a stale or missing file, so it reads without the check
        validate_drape_v4_shape(drape)
    return {"raw": raw, "params": params, "sizes": sizes, "sizesRaw": sizes_raw, "drape": drape, "drapeRaw": drape_raw}


def asset_view(p, a):
    """Everything one asset needs, resolved: leaf config, look, colourway, member data."""
    lv = p["leaves"][a["leaf"]]
    cw = p["colourways"][a["colourway"]]
    return lv, p["looks"][cw["look"]], cw


def width_of(p, member):
    return next(w for w in p["widths"] if w["member"] == member)


def title_tr(p, a, sizes=None):
    lv, look, cw = asset_view(p, a)
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        w = width_of(p, a["member"])
        s = sizes_of(p, sizes)["leaves"][a["leaf"]]["sizes"][a["member"]]
        # spec 4.2a.2: `Ranforce Nevresim + Yorgan, Gri, Çift kişilik 200×220 (160×200 yatak için)`
        return (f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']}, {s['salesTr']} {s['wCm']}×{s['lCm']} "
                f"({round(w['w'] * 100)}×{round(w['l'] * 100)} yatak için)")
    if shape == "pillow":
        size = f"{round(lv['widthM'] * 100)}×{round(lv['depthM'] * 100)}"
        return f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']} — " + ("1 adet" if a["member"] == "1adet" else "2'li") + f" ({size})"
    return f"{look['titleTr']} {lv['titleTr']}, {cw['colourTr']} — {lv['members'][a['member']]['titleTr']}"


# ------------------------------------------------------------------------------------ real sizes and the drape (pure)


class SizesError(ValueError):
    pass


def validate_sizes(sz):
    """bedding-sizes-v1.json: exactly the six reference widths per drape leaf with integer centimetre sizes and the pinned edge allowance c."""
    try:
        _keys(sz, ["version", "note", "leaves"], "sizes")
        if sz["version"] != 1:
            raise ParamsError("sizes.version must be 1")
        _keys(sz["leaves"], list(DRAPE_LEAVES), "sizes.leaves")
        for leaf, shape in (("yorgan-nevresim", "duvet"), ("yatak-ortusu", "bedspread")):
            lv = sz["leaves"][leaf]
            _keys(lv, ["edgeAllowanceM", "sizes"], f"sizes.leaves.{leaf}")
            if lv["edgeAllowanceM"] != SLAB_PINS[shape]["edgeAllowanceM"]:
                raise ParamsError(f"sizes.leaves.{leaf}.edgeAllowanceM is pinned at {SLAB_PINS[shape]['edgeAllowanceM']}")
            _keys(lv["sizes"], ["90", "100", "120", "140", "160", "180"], f"sizes.leaves.{leaf}.sizes")
            for m, s in lv["sizes"].items():
                _keys(s, ["wCm", "lCm", "salesTr"], f"sizes.leaves.{leaf}.sizes.{m}")
                _int(s["wCm"], "wCm", 120, 260)
                _int(s["lCm"], "lCm", 180, 280)
                _str(s["salesTr"], "salesTr")
    except ParamsError as error:
        raise SizesError(str(error)) from error
    except (TypeError, KeyError, AttributeError) as error:
        raise SizesError(f"malformed sizes: {type(error).__name__}: {error}") from error
    return sz


def read_json_bytes(path):
    with open(path, "rb") as fh:
        raw = fh.read()
    return raw, json.loads(raw.decode("utf-8"))


@functools.lru_cache(maxsize=8)
def _cached_sizes(path, mtime):
    return validate_sizes(read_json_bytes(path)[1])


def sizes_of(p, sizes=None):
    """The validated size table named by params `drape.sizesFile` (next to this script); `sizes` overrides it (tests)."""
    if sizes is not None:
        return sizes
    path = os.path.join(HERE, p["drape"]["sizesFile"])
    return _cached_sizes(path, os.path.getmtime(path))


DROP_MIN = 0.05
DROP_MAX = 0.40
# rev 12: the MODEL drop is one pinned constant per leaf (duvet 0.30, bedspread 0.38, both within the owner's 0.30 / 0.42 maxima, no exception left); the drops
# implied by the REAL retail size (Ds, Df, informational, receipt `realDrop`) only have to stay in the sanity envelope below


def check_drop_envelope(leaf, member, ds, df):
    """Sanity envelope of the drops IMPLIED by a real retail size: 0.05 <= Ds, Df <= 0.40. Raises SizesError, so a hostile size table can never reach
    `--write-drape` or a generation. (The model's own drop is the pinned `dropM` of the leaf.)"""
    for name, v in (("Ds", ds), ("Df", df)):
        if not (DROP_MIN - 1e-9 <= v <= DROP_MAX + 1e-9):
            raise SizesError(f"{leaf} {member}: implied {name} {v} outside the drop envelope [{DROP_MIN}, {DROP_MAX}]")


def drape_numbers(p, a, sizes=None):
    """Spec 4.2a.3, per duvet / bedspread asset: real size Wp x Lp, reference mattress Wm x Lm, Ds, Df, down, support, outer, fold. Pure and deterministic;
    every number is rounded to 1 micron so the JSON files and the meshes agree exactly."""
    lv, _, _ = asset_view(p, a)
    sz = sizes_of(p, sizes)["leaves"][a["leaf"]]
    wd = width_of(p, a["member"])
    s = sz["sizes"][a["member"]]
    wp, lp = s["wCm"] / 100.0, s["lCm"] / 100.0
    c = sz["edgeAllowanceM"]
    ds = round((wp - wd["w"]) / 2.0 - c, 6)
    df = round((lp - wd["l"]) - c, 6)
    check_drop_envelope(a["leaf"], a["member"], ds, df)
    down = lv["dropM"]  # rev 12: one uniform model drop per leaf, NOT max(Ds, Df)
    side = foot = lv["reachM"]
    sw, sl = round(wd["w"] + 2 * SUPPORT_OVERHANG, 6), round(wd["l"] + FOOT_GAP, 6)
    layers = lv["fold"]["layers"]
    return {
        "ref": {"w": wd["w"], "l": wd["l"]},
        "realSize": {"w": round(wp, 6), "l": round(lp, 6)},
        "ds": ds, "df": df,  # informational: the drops the real retail size would give (receipt realDrop)
        "drape": {"side": side, "foot": foot, "down": down},
        "support": {"w": sw, "l": sl},
        "outer": {"w": round(sw + 2 * side, 6), "l": round(sl + foot, 6), "h": round(lv["heightM"] + down, 6)},
        "fold": {"w": round(wp / 2.0, 6), "l": round(lp / 4.0, 6), "h": round(layers * lv["fold"]["layerM"], 6)},
        "thickness": lv["heightM"],
        "edgeAllowanceM": c,
    }


def build_legacy_drape_file(p, sizes=None):
    """LEGACY (drape version 3, the pinned skirt model): {ref, realSize, drape, fold} per duvet / bedspread asset id derived from the size table and the leaf's pinned drop.
    In memory only since step 4j (the committed drape-v1.json is version 4): the bedspread and `--legacy-skirt-duvet` still use these numbers, and the legacy tests read them here."""
    out = {}
    for a in p["assets"]:
        if a["leaf"] in DRAPE_LEAVES:
            d = drape_numbers(p, a, sizes)
            out[a["assetId"]] = {"ref": d["ref"], "realSize": d["realSize"], "drape": d["drape"], "fold": d["fold"]}
    return {"version": p["drape"]["version"], "generatedFrom": p["drape"]["sizesFile"], "dropModel": "uniform", "assets": out}


def check_legacy_drape_file(p, drape, sizes=None):
    """Drift check of a version-3 drape document against the size table (legacy). Raises ContractError listing the differences."""
    want = build_legacy_drape_file(p, sizes)
    bad = []
    if drape.get("version") != want["version"]:
        bad.append(f"version {drape.get('version')} != {want['version']}")
    if sorted(drape.get("assets", {})) != sorted(want["assets"]):
        bad.append("asset id set differs")
    for aid, w in want["assets"].items():
        if drape.get("assets", {}).get(aid) != w:
            bad.append(f"{aid} differs")
    if bad:
        raise ContractError("legacy drape document drifted from bedding-sizes-v1.json: " + "; ".join(bad[:8]))


# ------------------------------------------------------------------------------------ drape-v1.json version 4 (step 4j, spec 4.2b.7)

DRAPE_FILE_VERSION = 4
LEGACY_DRAPE_VERSION = 3  # the pinned skirt model (bedspread, `--legacy-skirt-duvet`): no longer accepted for new imports (spec 4.2b.7), not in drape-v1.json
V4_LEAVES = (FD.LEAF, FD.BEDSPREAD_LEAF, FS.LEAF)  # the leaves with a rules row in version 4 (frozen duvet, frozen bedspread since step 4m-b, fitted sheet)
FOLDED_V4_LEAVES = FD.FROZEN_LEAVES  # the version-4 leaves that also have a folded model (`fold`, `realSize` in their drape-v1.json entries)
ASSET_KEYS = ("colourway", "drape", "fold", "leaf", "member", "outer", "realSize", "ref", "support")


def rules_v4(head_offsets):
    """The version-4 rules table (`rules["4"]`), every number taken from the module that owns it, none typed here: the head offsets of the frozen leaves from the frozen manifest's tunes
    (`head_offsets` {leaf: offset}, `frozen_head_offsets`), the duvet's and the bedspread's support margin from the generator's own constants (SUPPORT_OVERHANG, FOOT_GAP; the bedspread's
    "as the duvet" is the spec's proposal, 4.2b.7), their height bands from the frozen gates (`FD.GATES_BY_LEAF`), the sheet's margin / skin / tolerance from `fitted_sheet.py`, the side /
    foot ceiling from the DB CHECK (`DR.SIDE_FOOT_MAX_M`)."""
    skin, skin_tol = FS.SKIN_M, FS.GATES["downTol"]

    def cover(leaf):
        band = FD.GATES_BY_LEAF[leaf]["heightAboveRestM"]
        return {"supportMarginM": {"w": round(2 * SUPPORT_OVERHANG, 6), "l": FOOT_GAP}, "sideM": {"min": 0.0, "max": DR.SIDE_FOOT_MAX_M},
                "footM": {"min": 0.0, "max": DR.SIDE_FOOT_MAX_M}, "heightAboveRestM": {"min": band[0], "max": band[1]}}

    return {"4": {
        "toleranceM": DR.CONSISTENCY_TOL_M,
        "headOffsetM": {FD.LEAF: head_offsets[FD.LEAF], FD.BEDSPREAD_LEAF: head_offsets[FD.BEDSPREAD_LEAF], FS.LEAF: 0.0},
        "leaves": {
            FD.LEAF: cover(FD.LEAF),
            FD.BEDSPREAD_LEAF: cover(FD.BEDSPREAD_LEAF),
            FS.LEAF: {"supportMarginM": {"w": FS.SUPPORT_MARGIN, "l": FS.SUPPORT_MARGIN}, "sideM": {"min": 0.0, "max": 0.0}, "footM": {"min": 0.0, "max": 0.0},
                      "heightAboveRestM": {"min": round(skin - skin_tol, 6), "max": round(skin + skin_tol, 6)}},
        },
    }}


FROZEN_MEMBERS = ("90", "100", "120", "140", "160", "180")  # the six widths of each frozen leaf (duvet, bedspread)


def frozen_head_offsets(directory=None, pinned=None):
    """The head offset of each frozen leaf ({leaf: offset}): every width's manifest tune of a leaf must agree (raises ContractError otherwise); the set is verified by `load_frozen`."""
    out = {}
    for leaf in FD.FROZEN_LEAVES:
        offsets = {FD.load_frozen(member, directory, pinned, leaf)["tune"]["headOffsetM"] for member in FROZEN_MEMBERS}
        if len(offsets) != 1:
            raise ContractError(f"the frozen {leaf} widths disagree on the head offset: {sorted(offsets)}")
        out[leaf] = offsets.pop()
    return out


def build_drape_file_v4(inputs, bed_params, sheet_inputs, directory=None, pinned=None):
    """The committed `drape-v1.json` (version 4): `rules` plus, per asset id, the MEASURED numbers of the 48 frozen duvets and the 24 frozen bedspreads (`frozen_duvet`: drape, support, outer
    from the frozen mesh) and of the 48 fitted sheets (`sheet_model`). Generated, never edited by hand. Pure and deterministic."""
    p, sizes = inputs["params"], inputs["sizes"]
    assets, cache = {}, {}
    for a in p["assets"]:
        if a["leaf"] not in FD.FROZEN_LEAVES:
            continue
        if (a["leaf"], a["member"]) not in cache:
            fd = frozen_duvet(p, a, bed_params, directory, pinned, sizes)
            fp = fd["fp"]
            cache[(a["leaf"], a["member"])] = {"ref": fp["refMattress"], "realSize": fp["realSize"], "outer": {"w": fp["w"], "l": fp["l"], "h": fp["h"]}, "drape": fp["drape"],
                                               "support": fp["support"], "fold": fp["fold"]}
        assets[a["assetId"]] = dict(cache[(a["leaf"], a["member"])], leaf=a["leaf"], colourway=a["colourway"], member=a["member"])
    sp, sheet_cache = sheet_inputs["sheet"], {}
    for a in sp["assets"]:
        if a["member"] not in sheet_cache:
            model = sheet_model(sheet_inputs, bed_params, a["member"])
            info, d0 = model["info"], model["styleInputs"][0]["derive"]
            sheet_cache[a["member"]] = {"ref": {"w": d0["w"], "l": d0["l"]}, "outer": dict(info["outer"]), "drape": info["drape"], "support": info["support"]}
        assets[a["assetId"]] = dict(sheet_cache[a["member"]], leaf=a["leaf"], colourway=a["colourway"], member=a["member"], realSize=None)
    return {"version": DRAPE_FILE_VERSION, "generatedFrom": ["cloth_drape/frozen/cloth-drape-v1/manifest.json", p["drape"]["sizesFile"], "fitted_sheet.py", "params-24i.json"],
            "rules": rules_v4(frozen_head_offsets(directory, pinned)), "assets": assets}


def drape_file_bytes(doc):
    return (json.dumps(doc, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def validate_drape_v4_shape(drape):
    """Cheap structural check of a version-4 drape document (version, the rules table equal to the generated one, every entry's keys and its own leaf rule). Raises ContractError.
    The value drift against the frozen meshes and the sheet model is `check_drape_file` (needs the bed params and params-24i)."""
    if not isinstance(drape, dict) or drape.get("version") != DRAPE_FILE_VERSION:
        raise ContractError(f"drape-v1.json must be version {DRAPE_FILE_VERSION} (version 3 is no longer accepted for new imports), got {drape.get('version') if isinstance(drape, dict) else drape!r}")
    want_rules = rules_v4(frozen_head_offsets())
    if drape.get("rules") != want_rules:
        raise ContractError("drape-v1.json rules differ from the rules generated from the frozen manifest and fitted_sheet.py")
    for aid, e in drape.get("assets", {}).items():
        if e.get("leaf") not in V4_LEAVES or sorted(e) != sorted(ASSET_KEYS if e["leaf"] in FOLDED_V4_LEAVES else [k for k in ASSET_KEYS if k != "fold"]):  # only the duvet and the bedspread have a folded model
            raise ContractError(f"drape-v1.json {aid}: unexpected keys or leaf")
        bad = DR.violations(drape["rules"], e["leaf"], drape["version"], {"width": e["outer"]["w"], "depth": e["outer"]["l"], "height": e["outer"]["h"]}, e["drape"], e["ref"])
        if bad:
            raise ContractError(f"drape-v1.json {aid} fails its own rule: {bad}")


def check_drape_file(inputs, bed_params, sheet_inputs, drape=None):
    """Drift check: the committed drape-v1.json must equal what the frozen duvet meshes and the fitted-sheet model derive. Raises ContractError listing the differences."""
    drape = drape if drape is not None else inputs["drape"]
    validate_drape_v4_shape(drape)
    want = build_drape_file_v4(inputs, bed_params, sheet_inputs)
    bad = []
    if sorted(drape["assets"]) != sorted(want["assets"]):
        bad.append("asset id set differs")
    for aid, w in want["assets"].items():
        if drape["assets"].get(aid) != w:
            bad.append(f"{aid} differs")
    if drape.get("generatedFrom") != want["generatedFrom"]:
        bad.append("generatedFrom differs")
    if bad:
        raise ContractError("drape-v1.json drifted from the frozen duvet meshes / fitted sheets: " + "; ".join(bad[:8]))


def load_drape(p):
    return read_json_bytes(os.path.join(HERE, p["drape"]["drapeFile"]))


# ------------------------------------------------------------------------------------ footprint (pure)


def footprint(p, a, sizes=None):
    """The asserted outer dims {w, l, h} (X width, Z length, Y height) and the nominal numbers of one asset. Pure, deterministic."""
    lv, _, _ = asset_view(p, a)
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        d = drape_numbers(p, a, sizes)
        wd = width_of(p, a["member"])
        return {"w": d["outer"]["w"], "l": d["outer"]["l"], "h": d["outer"]["h"], "nominalMattress": {"w": wd["w"], "l": wd["l"]}, "realSize": d["realSize"],
                "refMattress": d["ref"], "drape": d["drape"], "realDrop": {"side": d["ds"], "foot": d["df"]}, "support": d["support"], "restPlaneY": d["drape"]["down"], "fold": d["fold"],
                "foldLayers": {"layers": lv["fold"]["layers"], "layerT": lv["fold"]["layerM"]}}
    if shape == "pillow":
        n = lv["members"][a["member"]]
        # nominalMattress.w: the narrowest bed the member is meant for (1 adet: 90-120 beds, 2'li: >= 140 beds)
        nm = min(w["w"] for w in p["widths"] if (w["w"] >= 1.4) == (n == 2))
        return {"w": round(n * lv["widthM"] + (n - 1) * lv["gapM"], 6), "l": lv["depthM"], "h": lv["heightM"], "count": n, "nominalMattress": {"w": nm}}
    m = lv["members"][a["member"]]
    return {"w": m["wM"], "l": m["dM"], "h": round(m["layers"] * m["layerM"], 6), "nominalSeat": {"w": m["wM"]}, "folds": {"layers": m["layers"], "layerT": m["layerM"], "stagger": m["staggerM"]}}


# ------------------------------------------------------------------------------------ pure meshes


def edge_profile(d, r):
    """Quarter-circle roll-off: 0 at the rim (d = 0) to 1 from d >= r on."""
    if r <= 0 or d >= r:
        return 1.0
    t = 1.0 - d / r
    return math.sqrt(max(1.0 - t * t, 0.0))


def axis_grid(length, step, edge_r, fracs=None):
    """Grid coordinates along one axis of a slab, -length/2 .. +length/2: uniform steps plus extra nodes inside the rolled edge (`fracs`: fractions of the
    edge radius, None = the default five nodes). Ends are exact."""
    half = length / 2.0
    n = max(1, math.ceil(length / step - 1e-9))
    pts = [-half + length * k / n for k in range(n + 1)]
    nodes = (0.0015, edge_r * 0.12, edge_r * 0.3, edge_r * 0.55, edge_r * 0.8) if fracs is None else tuple(edge_r * f for f in fracs)
    for e in nodes:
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


def pattern_of(p, a):
    lv, _, _ = asset_view(p, a)
    return lv["patterns"].get(p["colourways"][a["colourway"]]["look"], lv["patterns"].get("*"))


def cover_spec(p, a, sizes=None):
    """The top cover (height-field slab on the support footprint, rim on the rest plane) of one duvet / bedspread."""
    lv, look, _ = asset_view(p, a)
    d = drape_numbers(p, a, sizes)
    return {"w": d["support"]["w"], "l": d["support"]["l"], "h": lv["heightM"], "rx": lv["edgeRadiusM"], "rz": lv["edgeRadiusM"], "step": lv["stepM"],
            "ripple": lv["rippleM"], "pattern": pattern_of(p, a), "grooves": [], "tile": look["tileM"]}


def stack_specs(p, a, folded, sizes=None):
    """The layer specs of a folded stack: the folded duvet / bedspread (`folded` True, Wp/2 x Lp/4, 8 layers) or a throw. Layer k lies on layer k-1 and is
    inset `stagger` per layer on the open (+z) side; the -z side is the rounded fold. Returns (specs, layer offsets [(dy, dz)])."""
    lv, look, _ = asset_view(p, a)
    if folded:
        fd = lv["fold"]
        d = drape_numbers(p, a, sizes)
        w, l = d["fold"]["w"], d["fold"]["l"]
        layers, layer_t, stagger, r_open, r_fold, step, lower, ripple = fd["layers"], fd["layerM"], fd["staggerM"], fd["edgeOpenM"], fd["edgeFoldM"], fd["stepM"], fd["lowerStepM"], fd["rippleM"]
        top_pattern = pattern_of(p, a) if lv["shape"] == "duvet" else {"kind": "none"}
    else:
        m = lv["members"][a["member"]]
        w, l = m["wM"], m["dM"]
        layers, layer_t, stagger, r_open, r_fold, step, ripple = m["layers"], m["layerM"], m["staggerM"], m["edgeOpenM"], m["edgeFoldM"], m["stepM"], m["rippleM"]
        lower = 2.5 * step
        top_pattern = {"kind": "none"}
    specs, offs = [], []
    for k in range(layers):
        lk = round(l - k * stagger, 7)
        top = k == layers - 1
        specs.append({"w": w, "l": lk, "h": layer_t, "rx": r_open, "rz": max(r_open, r_fold), "rz_lo": r_fold, "rz_hi": r_open, "step": step if top else lower,
                      "ripple": ripple, "pattern": top_pattern if top else {"kind": "none"}, "grooves": [], "tile": look["tileM"], "fracs": None if top else (0.35, 0.75)})
        offs.append((round(k * layer_t, 7), round(-l / 2.0 + lk / 2.0, 7)))
    return specs, offs


def slab_waves(seed, ripple):
    rnd = random.Random(seed)
    return [(rnd.uniform(0.8, 3.2), rnd.uniform(0.8, 3.2), rnd.uniform(0.0, 2 * math.pi), ripple * rnd.uniform(0.5, 1.0) / 3.0) for _ in range(3)]


def slab_raw(spec, waves, x, z):
    """Un-normalised height at (x, z): rolled edge x puffed / pitted body + seeded ripples. Always >= 0, exactly 0 on the rim."""
    hx, hz = spec["w"] / 2.0, spec["l"] / 2.0
    if "rz_lo" in spec:  # asymmetric: the -z side is the folded roll, the +z side the open edge (stacks)
        e = edge_profile(hx - abs(x), spec["rx"]) * edge_profile(hz + z, spec["rz_lo"]) * edge_profile(hz - z, spec["rz_hi"])
    else:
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
    xs, zs = axis_grid(spec["w"], spec["step"], spec["rx"], spec.get("fracs")), axis_grid(spec["l"], spec["step"], spec["rz"], spec.get("fracs"))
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


def asset_triangles(p, a, sizes=None):
    """Triangle count of one asset (the draped model for duvet / bedspread) from the grid / ring counts alone (equals the mesh count; tested)."""
    lv, _, _ = asset_view(p, a)
    if lv["shape"] == "pillow":
        return lv["members"][a["member"]] * lv["around"] * (2 + 2 * (lv["rings"] - 2))
    if lv["shape"] == "throw":
        return sum(slab_triangles(s) for s in stack_specs(p, a, False)[0])
    return slab_triangles(cover_spec(p, a, sizes)) + skirt_triangles(p, a, sizes)


def fold_triangles(p, a, sizes=None):
    return sum(slab_triangles(s) for s in stack_specs(p, a, True, sizes)[0])


def skirt_counts(p, a, sizes=None):
    """(ns, nf, N): the samples per side segment, per foot segment and the whole path (pure arithmetic)."""
    lv, _, _ = asset_view(p, a)
    d = drape_numbers(p, a, sizes)
    ns = max(2, 2 * math.ceil(d["support"]["l"] / lv["pathStepM"] / 2.0 - 1e-9))
    nf = max(2, 2 * math.ceil(d["support"]["w"] / lv["pathStepM"] / 2.0 - 1e-9))
    mseg = lv["cornerSegments"]
    return ns, nf, 2 * (ns + 1) + (nf + 1) + 2 * (mseg - 1)


def skirt_triangles(p, a, sizes=None):
    """Triangles of the skirt sweep: 18 quads per path step, one triangle instead of two on the apex rows of the two corners, plus two end caps (2 x (SKIRT_OUTER - 1) + 6 triangles each)."""
    lv, _, _ = asset_view(p, a)
    n = skirt_counts(p, a, sizes)[2]
    return 2 * (SKIRT_RING - 1) * (n - 1) - 2 * 2 * lv["cornerSegments"] + 2 * (2 * (SKIRT_OUTER - 1) + 6)


def slab_triangles(spec):
    nx, nz = len(axis_grid(spec["w"], spec["step"], spec["rx"], spec.get("fracs"))), len(axis_grid(spec["l"], spec["step"], spec["rz"], spec.get("fracs")))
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


def smooth01(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


def translated(m, dx=0.0, dy=0.0, dz=0.0):
    return {"verts": [(round(v[0] + dx, 7) + 0.0, round(v[1] + dy, 7) + 0.0, round(v[2] + dz, 7) + 0.0) for v in m["verts"]], "uvs": m["uvs"], "faces": m["faces"]}


def cover_mesh(p, a, seed, sizes=None):
    """The top cover: the height-field slab on the support footprint, its rim (and underside) on the rest plane y = down, centred in x, shifted -foot/2 in z."""
    d = drape_numbers(p, a, sizes)
    return translated(slab_mesh(cover_spec(p, a, sizes), seed), 0.0, d["drape"]["down"], -d["drape"]["foot"] / 2.0)


def skirt_profile(drop, lv, reach):
    """One skirt cross-section for a hem `drop` below the rest plane (rev 13: shoulder, belly, return): [(n, h, w_lobe, w_corner)] outer face (a rounded shoulder from the
    rim to the belly peak `reach` at h = bellyFrac x drop, then a return of `returnM` toward the hem, 11 points), the rounded hem cap (5 points) and the inner face back up
    (11 points); n = distance outward from the support outline, h = distance below the rest plane. All curves are smoothsteps (vertical tangent at the rim, horizontal at the
    belly and at the hem), so the surface has no crease. The panel is a knife edge at the rim and `panelM` thick from the belly down (inner = outer - panel x smoothstep^2, so inner
    >= 0.6 outer); the cap is a half circle of radius panel / 2 whose lowest point is at h = drop. The weights tell how much a one-sided inward displacement applies:
    w_lobe is 0 down to the belly (so the outer bbox is exactly support + reach) and ramps to 1 at the hem, w_corner ramps 0 -> 1 from the rim to the belly."""
    panel, ret = lv["panelM"], lv["returnM"]
    rh = panel / 2.0
    hc = drop - rh
    hb = lv["bellyFrac"] * drop
    hs = [hb * j / SKIRT_NSHOULDER for j in range(SKIRT_NSHOULDER + 1)] + [hb + (hc - hb) * i / SKIRT_NRETURN for i in range(1, SKIRT_NRETURN + 1)]
    sm = [smooth01(h / hb) for h in hs]  # 0 at the rim, 1 from the belly down
    ret_k = [smooth01((h - hb) / (hc - hb)) for h in hs]
    outer = [reach * sm[j] - ret * ret_k[j] for j in range(len(hs))]
    inner = [outer[j] - panel * sm[j] ** 2 for j in range(len(hs))]
    w_lobe = ret_k
    w_corner = sm
    pts = [(outer[j], hs[j], w_lobe[j], w_corner[j]) for j in range(len(hs))]
    for k in range(1, SKIRT_NCAP + 1):
        th = math.pi * k / (SKIRT_NCAP + 1)
        pts.append(((outer[-1] - rh) + rh * math.cos(th), hc + rh * math.sin(th), 1.0, 1.0))
    pts += [(inner[j], hs[j], w_lobe[j], w_corner[j]) for j in range(len(hs) - 1, -1, -1)]
    return pts


def skirt_path(hw, zh, zf, step, mseg, n_ref, ns, nf):
    """Samples of the skirt path around the support rectangle, head-left -> down the left side -> left foot corner -> foot -> right foot corner -> up the
    right side: [{kind, p (rim point), alpha (outward normal angle), s (unrolled path length, corners measured at radius n_ref), t (corner progress), theta
    (turned angle so far)}]."""
    sl = zf - zh
    arc = n_ref * math.pi / 2.0
    out = []
    for i in range(ns + 1):
        out.append({"kind": "side", "p": (-hw, zh + sl * i / ns), "alpha": math.pi, "s": sl * i / ns, "t": 0.0, "theta": 0.0})
    for k in range(1, mseg):
        out.append({"kind": "corner", "p": (-hw, zf), "alpha": math.pi - (math.pi / 2.0) * k / mseg, "s": sl + arc * k / mseg, "t": k / mseg, "corner": 0, "theta": (math.pi / 2.0) * k / mseg})
    s1 = sl + arc
    for i in range(nf + 1):
        out.append({"kind": "foot", "p": (-hw + 2 * hw * i / nf, zf), "alpha": math.pi / 2.0, "s": s1 + 2 * hw * i / nf, "t": 0.0, "theta": math.pi / 2.0})
    s2 = s1 + 2 * hw
    for k in range(1, mseg):
        out.append({"kind": "corner", "p": (hw, zf), "alpha": math.pi / 2.0 - (math.pi / 2.0) * k / mseg, "s": s2 + arc * k / mseg, "t": k / mseg, "corner": 1, "theta": math.pi / 2.0 + (math.pi / 2.0) * k / mseg})
    s3 = s2 + arc
    for i in range(ns + 1):
        out.append({"kind": "side", "p": (hw, zf - sl * i / ns), "alpha": 0.0, "s": s3 + sl * i / ns, "t": 0.0, "theta": math.pi})
    return out


def _dedupe_face(face, verts):
    """Drop consecutive vertices that sit at the same position (a collapsed edge of a quad becomes a triangle); None when fewer than three remain."""
    out = []
    for v in face:
        if out and verts[out[-1]] == verts[v]:
            continue
        out.append(v)
    while len(out) > 1 and verts[out[0]] == verts[out[-1]]:
        out.pop()
    return tuple(out) if len(out) >= 3 else None


def skirt_mesh(p, a, seed, sizes=None):
    """The skirt of a duvet / bedspread: a profile swept (rolled edge flare, vertical panel, rounded hem) around the support rectangle (both sides and the foot,
    rounded foot corners, NO skirt at the head), closed by two flat end caps. Returns {verts, uvs, faces, meta}; the surface is closed after welding the
    vertices that share a position (the UV seam at the knife edge and the cap copies are separate vertices at one position, so each keeps its own UV).
    UVs are the unrolled path length (u, the corners measured at the panel mid radius) and the unrolled profile length (v), in tiles of the look's tileM: the
    side and foot panels map 1:1, only the thin rows of the corner cones are stretched (3D / UV area = n / n_ref)."""
    lv, look, _ = asset_view(p, a)
    d = drape_numbers(p, a, sizes)
    dr = d["drape"]
    down, reach, panel = dr["down"], dr["side"], lv["panelM"]
    hw, sl = d["support"]["w"] / 2.0, d["support"]["l"]
    zc = -dr["foot"] / 2.0
    zh, zf = zc - sl / 2.0, zc + sl / 2.0
    tile = look["tileM"]
    mseg = lv["cornerSegments"]
    ns, nf, n_total = skirt_counts(p, a, sizes)
    n_ref = 0.55 * reach  # UV corner radius: n / n_ref stays in [0.5, 2] for every row below the first shoulder rows
    path = skirt_path(hw, zh, zf, lv["pathStepM"], mseg, n_ref, ns, nf)
    assert len(path) == n_total
    # UNIFORM hem (rev 12, owner feedback on the prototype): the same drop `down` all around, sides AND foot, so the hem is level. The seeded ripple (params
    # skirtRippleM, 0 in the frozen params) can only RAISE the hem and is shifted so the lowest hem is y = 0 exactly (min y = 0, outer h = thickness + down).
    rnd = random.Random(seed * 7919 + 13)
    waves = [(rnd.uniform(4.0, 11.0), rnd.uniform(0.0, 2 * math.pi), rnd.uniform(0.5, 1.0)) for _ in range(3)]
    raw = [sum(am * math.sin(2 * math.pi * f * s["s"] + ph) for f, ph, am in waves) for s in path]
    lo, hi = min(raw), max(raw)
    rip = [lv["skirtRippleM"] * (r - lo) / (hi - lo) for r in raw]
    for s in path:
        s["pure"] = s["kind"] if s["kind"] in ("side", "foot") else "blend"
    cmin = min(rip)
    hem_y = [min(down, max(0.0, r - cmin)) for r in rip]
    # rev 13 P2: low-frequency fold lobes along the path (seeded, one-sided INWARD, only below the belly, so the outer bbox stays support + reach and the hem stays level:
    # the displacement is horizontal only) and a gathered foot corner (one-sided inward, a rounder plan outline with two soft pleats). Both only move the skirt
    # TOWARD the mattress by at most lobeM + cornerGatherM, which the params keep inside the clearance slack of the B1 frames (tested: never closer than the rev 12 skirt).
    rnd2 = random.Random(seed * 104729 + 7)
    wave = lv["lobeWaveM"]
    harm = [(rnd2.uniform(1.0 / (1.3 * wave), 1.0 / (0.75 * wave)), rnd2.uniform(0.0, 2 * math.pi), rnd2.uniform(0.6, 1.0)) for _ in range(3)]
    rawl = [sum(am * math.sin(2 * math.pi * f * s["s"] + ph) for f, ph, am in harm) for s in path]
    llo, lhi = min(rawl), max(rawl)
    lobe = [lv["lobeM"] * (r - llo) / (lhi - llo) for r in rawl]
    gather = [lv["cornerGatherM"] * (0.45 * math.sin(math.pi * s["t"]) ** 2 + 0.55 * math.sin(2 * math.pi * s["t"]) ** 2) if s["kind"] == "corner" else 0.0 for s in path]
    verts, uvs, faces = [], [], []

    def add(pos, uv):
        verts.append((round(pos[0], 7) + 0.0, round(pos[1], 7) + 0.0, round(pos[2], 7) + 0.0))
        uvs.append(uv)
        return len(verts) - 1

    rings, apex = [], {}
    for i, s in enumerate(path):
        base_prof = skirt_profile(down - hem_y[i], lv, reach)
        ca, sa = math.cos(s["alpha"]), math.sin(s["alpha"])
        ls, acc = [], 0.0
        for k, (n, h, _, _) in enumerate(base_prof):  # the UV v is the unrolled length of the undisplaced profile
            if k:
                acc += math.hypot(n - base_prof[k - 1][0], h - base_prof[k - 1][1])
            ls.append(acc)
        prof = [(n - lobe[i] * wl - gather[i] * wc, h) for n, h, wl, wc in base_prof]
        ring = []
        for k, (n, h) in enumerate(prof):
            pos = (s["p"][0] + n * ca, down - h, s["p"][1] + n * sa)
            if s["kind"] == "corner" and k in (0, SKIRT_RING - 1):
                key = (s["corner"], k)
                if key not in apex:  # all samples of a corner share one apex vertex per chain end (no zero-area triangles); its UV is the middle one
                    apex[key] = add(pos, ((s["s"] + n_ref * (math.pi / 2.0) * (0.5 - s["t"])) / tile, ls[k] / tile))
                ring.append(apex[key])
            else:
                ring.append(add(pos, (s["s"] / tile, ls[k] / tile)))
        rings.append({"ids": ring, "prof": prof})
    for i in range(n_total - 1):
        for k in range(SKIRT_RING - 1):
            f = _dedupe_face((rings[i]["ids"][k], rings[i]["ids"][k + 1], rings[i + 1]["ids"][k + 1], rings[i + 1]["ids"][k]), verts)
            if f:
                faces.append(f)
    for i, rev in ((0, True), (n_total - 1, False)):  # flat end caps with their own vertices and a planar (x, y) UV
        s, prof = path[i], rings[i]["prof"]
        ca, sa = math.cos(s["alpha"]), math.sin(s["alpha"])
        cap = [add((s["p"][0] + n * ca, down - h, s["p"][1] + n * sa), ((s["p"][0] + n * ca) / tile, (down - h) / tile)) for n, h in prof]
        m = SKIRT_OUTER - 1
        n_c, h_c = (prof[m][0] + prof[SKIRT_RING - 1 - m][0]) / 2.0, prof[m][1]  # the fan centre: the middle of the hem diameter O_m - I_m (displaced)
        centre = add((s["p"][0] + n_c * ca, down - h_c, s["p"][1] + n_c * sa), ((s["p"][0] + n_c * ca) / tile, (down - h_c) / tile))
        cap_faces = []
        for j in range(m):
            if j == m - 1:  # the hem diameter O_m - I_m passes through the fan centre (no T-junction): three explicit triangles, so no n-gon split is left to Blender
                o0, o1, i1, i0 = cap[j], cap[j + 1], cap[SKIRT_RING - 2 - j], cap[SKIRT_RING - 1 - j]
                cap_faces += [(o0, o1, centre), (o0, centre, i1), (o0, i1, i0)]
            else:
                cap_faces.append((cap[j], cap[j + 1], cap[SKIRT_RING - 2 - j], cap[SKIRT_RING - 1 - j]))
        chain = [cap[m]] + [cap[m + 1 + k] for k in range(SKIRT_NCAP)] + [cap[m + SKIRT_NCAP + 1]]
        for k in range(len(chain) - 1):
            cap_faces.append((centre, chain[k], chain[k + 1]))
        for f in cap_faces:
            g = _dedupe_face(f, verts)
            if g:
                faces.append(tuple(reversed(g)) if rev else g)
    hem = [[s["pure"], verts[rings[i]["ids"][SKIRT_HEM_INDEX]][1]] for i, s in enumerate(path)]
    out = orient({"verts": verts, "uvs": uvs, "faces": faces})
    out["meta"] = {"hem": hem, "samples": n_total, "ring": SKIRT_RING}
    return out


def stack_mesh(p, a, seed, folded, sizes=None):
    """The folded stacks (folded duvet / bedspread, throws): one closed slab per layer, layer k on layer k-1 and inset on the open side. Returns a list of meshes
    (all inside the footprint of layer 0, which defines the bounds, centred in x and z, min y 0)."""
    specs, offs = stack_specs(p, a, folded, sizes)
    return [translated(slab_mesh(sp, seed + k), 0.0, dy, dz) for k, (sp, (dy, dz)) in enumerate(zip(specs, offs))]


def mesh_parts(p, a, seed, sizes=None):
    """The meshes (design space) of one asset: [cover, skirt] for draping slabs, the layer stack for a throw, one for the single pillow, two (1.42 m wide
    pair) for 2'li."""
    lv, look, _ = asset_view(p, a)
    if lv["shape"] == "pillow":
        n = lv["members"][a["member"]]
        gap, w = lv["gapM"], lv["widthM"]
        centres = [0.0] if n == 1 else [-(w + gap) / 2, (w + gap) / 2]
        return [pillow_mesh(lv, seed + k, w, lv["depthM"], lv["heightM"], c, look["tileM"]) for k, c in enumerate(centres)]
    if lv["shape"] == "throw":
        return stack_mesh(p, a, seed, False)
    return [cover_mesh(p, a, seed, sizes), skirt_mesh(p, a, seed, sizes)]


def fold_parts(p, a, seed, sizes=None):
    """The folded model of a duvet / bedspread (spec 4.2a.6): a stack of 8 layers on the footprint Wp/2 x Lp/4."""
    return stack_mesh(p, a, seed + 101, True, sizes)


def is_watertight(m, weld=False):
    """Every undirected edge in exactly two faces, running in opposite directions (a closed, consistently wound surface). With `weld` the vertices that share a
    position (the UV seams of the skirt) count as one; zero-length edges are ignored."""
    canon = (lambda i: tuple(round(c, 6) for c in m["verts"][i])) if weld else (lambda i: i)
    directed = {}
    for f in m["faces"]:
        for k in range(len(f)):
            e = (canon(f[k]), canon(f[(k + 1) % len(f)]))
            if e[0] == e[1]:
                continue
            directed[e] = directed.get(e, 0) + 1
    if any(c != 1 for c in directed.values()):
        return False
    return all((b, a) in directed for (a, b) in directed)


def triangle_budget(p, a):
    lv, _, _ = asset_view(p, a)
    return lv["maxTriangles"]


def tri_areas(m):
    """[(area, uv_area)] per triangle of a mesh (quads split along their first diagonal)."""
    out = []
    for f in m["faces"]:
        for k in range(1, len(f) - 1):
            ids = (f[0], f[k], f[k + 1])
            v = [m["verts"][i] for i in ids]
            u = [m["uvs"][i] for i in ids]
            ab, ac = [v[1][j] - v[0][j] for j in range(3)], [v[2][j] - v[0][j] for j in range(3)]
            cx = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
            area = 0.5 * math.sqrt(cx[0] ** 2 + cx[1] ** 2 + cx[2] ** 2)
            uv_area = abs(0.5 * ((u[1][0] - u[0][0]) * (u[2][1] - u[0][1]) - (u[1][1] - u[0][1]) * (u[2][0] - u[0][0])))
            out.append((area, uv_area))
    return out


def mesh_facts(p, a, parts, sizes=None):
    """Measured facts of the pure draped meshes [cover, skirt] (spec 4.2a.8): support footprint, rest plane, head / foot edge, hems and the skirt extent."""
    cover, skirt = parts
    d = drape_numbers(p, a, sizes)
    lo, hi = mesh_bounds([cover])
    meta = skirt["meta"]
    side = [y for kind, y in meta["hem"] if kind == "side"]
    foot = [y for kind, y in meta["hem"] if kind == "foot"]
    slo, shi = mesh_bounds([skirt])
    olo, ohi = mesh_bounds(parts)
    return {"support": {"w": round(hi[0] - lo[0], 6), "l": round(hi[2] - lo[2], 6)}, "headEdgeZ": round(lo[2], 6), "footEdgeZ": round(hi[2], 6),
            "restPlaneY": round(lo[1], 6), "coverTopY": round(hi[1], 6), "hemSide": {"min": round(min(side), 6), "max": round(max(side), 6)},
            "hemFoot": {"min": round(min(foot), 6), "max": round(max(foot), 6)}, "skirtMinY": round(slo[1], 6),
            "outer": {"w": round(ohi[0] - olo[0], 6), "h": round(ohi[1] - olo[1], 6), "l": round(ohi[2] - olo[2], 6)}, "minY": round(olo[1], 6),
            "centre": {"x": round(olo[0] + ohi[0], 6), "z": round(olo[2] + ohi[2], 6)}, "drape": d["drape"]}


# ------------------------------------------------------------------------------------ contract (pure)


def check_contract(p, a, measured, sizes=None):
    """Assert the GLB-level contract of the draped model / pillow / throw. `measured` = {min, max (glTF), triangles, bytes, materials [names],
    primitiveMaterials}. Raises ContractError listing every failure; returns {} when all hold."""
    lv, _, _ = asset_view(p, a)
    fp = footprint(p, a, sizes)
    lo, hi = measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    bad = []

    def need(ok, msg):
        if not ok:
            bad.append(msg)

    need(abs(outer[0] - fp["w"]) <= DIM_TOL and abs(outer[1] - fp["h"]) <= DIM_TOL and abs(outer[2] - fp["l"]) <= DIM_TOL,
         f"outer {outer} != asserted footprint {[fp['w'], fp['h'], fp['l']]} (1 mm)")
    need(abs(lo[1]) <= DIM_TOL, f"min y {lo[1]} not 0 (the lowest hem / the underside, origin bottom)")
    need(abs(lo[0] + hi[0]) <= 0.002 and abs(lo[2] + hi[2]) <= 0.002, "bbox not centred in x / z")
    shape = lv["shape"]
    if shape in ("duvet", "bedspread"):
        d = fp["drape"]
        need(abs(outer[0] - fp["support"]["w"] - 2 * d["side"]) <= DIM_TOL, "outer w != support w + 2 side")
        need(abs(outer[2] - fp["support"]["l"] - d["foot"]) <= DIM_TOL, "outer l != support l + foot")
        need(abs(outer[1] - lv["heightM"] - d["down"]) <= DIM_TOL, "outer h != thickness + down")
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


def check_fold_contract(p, a, measured, sizes=None):
    """The folded GLB of a duvet / bedspread: footprint Wp/2 x Lp/4, 8 layers high, min y 0, centred, <= 6 000 triangles, <= 2 MB, same single fabric primitive."""
    lv, _, _ = asset_view(p, a)
    fd = footprint(p, a, sizes)["fold"]
    lo, hi = measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    bad = []
    if not (abs(outer[0] - fd["w"]) <= DIM_TOL and abs(outer[2] - fd["l"]) <= DIM_TOL and abs(outer[1] - fd["h"]) <= DIM_TOL):
        bad.append(f"folded outer {outer} != {[fd['w'], fd['h'], fd['l']]} (1 mm)")
    if abs(lo[1]) > DIM_TOL:
        bad.append(f"folded min y {lo[1]} not 0")
    if abs(lo[0] + hi[0]) > 0.002 or abs(lo[2] + hi[2]) > 0.002:
        bad.append("folded bbox not centred in x / z")
    if measured["triangles"] > lv["fold"]["maxTriangles"]:
        bad.append(f"folded {measured['triangles']} triangles > {lv['fold']['maxTriangles']}")
    if measured["bytes"] > MAX_FOLD_BYTES:
        bad.append(f"folded {measured['bytes']} bytes > {MAX_FOLD_BYTES}")
    names = list(measured.get("materials", [])) + list(measured.get("primitiveMaterials", []))
    if any(G.looks_like_glass(n) for n in names) or len(set(measured.get("primitiveMaterials", []))) != 1:
        bad.append("folded model: one non-glass fabric primitive expected")
    if bad:
        raise ContractError("; ".join(bad))
    return {}


def check_facts(p, a, facts, sizes=None):
    """Spec 4.2a.8 on the pure draped meshes (`mesh_facts`): the formulas, the support footprint, the rest plane, the head / foot edge and the hems."""
    lv, _, _ = asset_view(p, a)
    fp = footprint(p, a, sizes)
    sz = sizes_of(p, sizes)["leaves"][a["leaf"]]
    s = sz["sizes"][a["member"]]
    wd = width_of(p, a["member"])
    dr = facts["drape"]
    bad = []

    def need(ok, msg):
        if not ok:
            bad.append(msg)

    need(abs(dr["down"] - lv["dropM"]) <= DRAPE_TOL and abs(dr["down"] - fp["drape"]["down"]) <= DRAPE_TOL, f"down {dr['down']} != the leaf's uniform drop {lv['dropM']}")
    sup = facts["support"]
    need(wd["w"] + SUPPORT_W_RANGE[0] - 1e-9 <= sup["w"] <= wd["w"] + SUPPORT_W_RANGE[1] + 1e-9, f"support w {sup['w']} not in [W + 0.02, W + 0.03]")
    need(abs(sup["l"] - (wd["l"] + FOOT_GAP)) <= SUPPORT_L_TOL, f"support l {sup['l']} != Lm + 0.008")
    need(abs(sup["w"] - fp["support"]["w"]) <= DIM_TOL and abs(sup["l"] - fp["support"]["l"]) <= DIM_TOL, "support footprint != intent")
    need(abs(facts["restPlaneY"] - dr["down"]) <= DIM_TOL, f"rest plane {facts['restPlaneY']} != down {dr['down']}")
    need(abs(facts["coverTopY"] - dr["down"] - lv["heightM"]) <= DIM_TOL, "cover thickness != params")
    need(abs(facts["footEdgeZ"] - (sup["l"] - dr["foot"]) / 2.0) <= DIM_TOL, "support foot edge is not at the origin + (support l - foot) / 2")
    need(abs(facts["headEdgeZ"] - (-(sup["l"] + dr["foot"]) / 2.0)) <= DIM_TOL, "support head edge is not at the bbox head end")
    rip = lv["skirtRippleM"]
    for key in ("hemSide", "hemFoot"):  # level hem: sides and foot hang the same drop, hem y = 0 (+ the ripple, which only raises)
        h = facts[key]
        need(-1e-9 <= h["min"] and h["max"] <= rip + HEM_TOL, f"{key} {h} is not level at y = 0 (ripple {rip})")
    need(abs(facts["hemSide"]["min"] - facts["hemFoot"]["min"]) <= rip + HEM_TOL, "side and foot hems differ")
    need(abs(facts["minY"]) <= DIM_TOL and facts["skirtMinY"] >= -DIM_TOL, "min y is not 0")
    need(abs(facts["centre"]["x"]) <= 0.002 and abs(facts["centre"]["z"]) <= 0.002, "bbox not centred")
    for k, v in (("w", fp["w"]), ("l", fp["l"]), ("h", fp["h"])):
        need(abs(facts["outer"][k] - v) <= DIM_TOL, f"outer {k} {facts['outer'][k]} != {v}")
    if bad:
        raise ContractError("; ".join(bad))
    return {}


# ------------------------------------------------------------------------------------ B1 frames and the skirt clearance (pure)


def frame_boxes(bed_params, style, size):
    """Axis-aligned boxes [(name, x0, x1, y0, y1, z0, z1, head)] covering every solid, non-mattress part of one B1 bed that the skirt can meet (a mirror of
    gen_bed.build_bed in design space; a Blender test checks the mirror against the real builder). `head` marks the head end (headboard, posts, boards):
    the skirt has no head end, so those are excluded from the clearance test."""
    d = G.derive(bed_params, style, size)
    st = bed_params["styles"][style]
    W, hx, bt, top, H = d["w"], d["outerW"] / 2.0, d["baseTop"], d["topY"], d["H"]
    zmin, zmax, z0, z1 = d["zmin"], d["zmax"], d["z0"], d["z1"]
    out = []
    kind = st["kind"]
    if kind in ("upholstered-divan", "upholstered-frame"):
        leg = 0.07 if kind == "upholstered-divan" else 0.11
        out.append(("base", -hx, hx, leg, bt, zmin, zmax, False))
        out.append(("headboard", -hx, hx, bt, H, zmin, z0, True))
        for fx in (-1, 1):
            for fz, f_in in ((zmin, 0.07 if kind == "upholstered-divan" else 0.06), (zmax, 0.07 if kind == "upholstered-divan" else 0.06)):
                cz = fz + f_in if fz == zmin else fz - f_in
                cx = fx * (hx - f_in)
                out.append(("foot", cx - 0.025, cx + 0.025, 0.0, leg + 0.005, cz - 0.025, cz + 0.025, fz == zmin))
    elif kind == "wood-frame":
        for sx in (-1, 1):
            out.append(("rail", min(sx * W / 2, sx * hx), max(sx * W / 2, sx * hx), bt - 0.12, bt, zmin, zmax, False))
            for fz in (zmin, zmax - 0.06):
                out.append(("leg", min(sx * hx, sx * (hx - 0.06)), max(sx * hx, sx * (hx - 0.06)), 0.0, bt - 0.11, fz, fz + 0.06, fz == zmin))
        out.append(("foot_rail", -W / 2, W / 2, bt - 0.12, bt, z1, zmax, False))
        out.append(("deck", -W / 2, W / 2, bt - 0.035, bt, z0, z1, False))
        out.append(("boards", -hx, hx, 0.12, H, zmin, z0, True))
    else:
        r_post, r_rail = 0.0125, 0.01
        for sx in (-1, 1):
            out.append(("side_rail", sx * (hx - r_rail) - r_rail, sx * (hx - r_rail) + r_rail, bt - 0.035 - r_rail, bt - 0.035 + r_rail, zmin, zmax, False))
            out.append(("head_post", sx * (hx - r_post) - r_post, sx * (hx - r_post) + r_post, 0.0, H, zmin, zmin + 2 * r_post, True))
            out.append(("foot_post", sx * (hx - 0.008) - 0.008, sx * (hx - 0.008) + 0.008, 0.0, bt + 0.1, zmax - 0.016, zmax, False))
        out.append(("foot_bar", -hx + 0.008, hx - 0.008, bt - 0.035 - 0.008, bt - 0.035 + 0.008, zmax - 0.016, zmax, False))
        out.append(("head_bars", -hx, hx, bt + 0.08 - 0.008, H, zmin, zmin + 0.025, True))
        out.append(("deck", -W / 2, W / 2, bt - 0.02, bt, z0, z1, False))
    return out


def box_distance(pt, box):
    """Euclidean distance from a point to an axis-aligned box (0 inside)."""
    _, x0, x1, y0, y1, z0, z1, _ = box
    dx = max(x0 - pt[0], 0.0, pt[0] - x1)
    dy = max(y0 - pt[1], 0.0, pt[1] - y1)
    dz = max(z0 - pt[2], 0.0, pt[2] - z1)
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def skirt_clearance(p, a, bed_params, style, size, seed, dy=0.0, sizes=None):
    """Smallest distance between any skirt vertex (below the rest plane) of asset `a` placed at its engine spot on the B1 bed and the frame boxes of the bed
    (head end excluded). The engine rests the product at y = seat - down with the support foot edge at the bed bbox zmax; `dy` shifts it vertically."""
    d = G.derive(bed_params, style, size)
    dm = drape_numbers(p, a, sizes)
    down, foot, sl = dm["drape"]["down"], dm["drape"]["foot"], dm["support"]["l"]
    skirt = skirt_mesh(p, a, seed, sizes)
    dz = d["zmax"] - (sl - foot) / 2.0
    boxes = [b for b in frame_boxes(bed_params, style, size) if not b[7]]
    best = 1e9
    for v in skirt["verts"]:
        if v[1] >= down - 1e-6:
            continue
        pt = (v[0], v[1] - down + d["topY"] + dy, v[2] + dz)
        best = min(best, min(box_distance(pt, b) for b in boxes))
    return best


# ------------------------------------------------------------------------------------ the frozen slab duvet (pure; step 4h, spec 4.2b.1 / 4.2b.2)

FROZEN_STYLES = ("baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve")


def cloth_envelope(bed_params, member, tune, p):
    """The collider envelope of one width in SIM space (mattress top at y = 0): the mattress, every frame box of the four B1 styles shifted by -topY, the widest
    frame, the lowest bed top. A port of `cloth_drape/gen_cloth_drape.py` `envelope` (a test compares them). F6: all four styles share z0, z1 and zmax, and the
    support foot edge zmax is the mattress foot edge plus the B1 footGapM. `tune` is the bake's tune from the manifest (it decides the fitted sheet's inflate)."""
    size = width_of(p, member)["bedSize"]
    ds = {st: G.derive(bed_params, st, size) for st in FROZEN_STYLES}
    for key in ("z0", "z1", "zmax"):
        if len({round(d[key], 6) for d in ds.values()}) != 1:
            raise ContractError(f"the four B1 styles do not share {key} for the {member} bed")
    d0 = ds[FROZEN_STYLES[0]]
    if abs(d0["zmax"] - d0["z1"] - FOOT_GAP) > 1e-6:
        raise ContractError(f"zmax {d0['zmax']} != z1 {d0['z1']} + footGap {FOOT_GAP} (the support foot edge is not the mattress foot edge)")
    boxes = []
    for st, d in ds.items():
        for name, x0, x1, y0, y1, bz0, bz1, head in frame_boxes(bed_params, st, size):
            boxes.append((f"{st}:{name}", x0, x1, y0 - d["topY"], y1 - d["topY"], bz0, bz1, head))
    return {"w": d0["w"], "l": d0["l"], "z0": d0["z0"], "z1": d0["z1"], "zmax": d0["zmax"], "mattressH": max(d["mattressH"] for d in ds.values()), "boxes": boxes,
            "floor": -min(d["topY"] for d in ds.values()), "size": size, "hxMax": max(d["outerW"] for d in ds.values()) / 2.0, "zMin": min(d["zmin"] for d in ds.values()),
            "inflate": tune["sheetOffsetM"] + tune["sheetThickM"], "supportOverhang": SUPPORT_OVERHANG, "footGap": FOOT_GAP,
            "minTopY": min(d["topY"] for d in ds.values()), "topYByStyle": {st: d["topY"] for st, d in ds.items()}}


def frozen_duvet(p, a, bed_params, directory=None, pinned=None, sizes=None):
    """Everything the generator needs of one frozen draping cover (the duvet; since step 4m-b also the bedspread, `FD.FROZEN_LEAVES`): verified frozen set, design-space mesh,
    normalisation info, footprint, facts and gates (the leaf's gate numbers, `FD.GATES_BY_LEAF`). Raises FD.FrozenError (set missing / tampered / unknown width or leaf) or ContractError
    (a gate fails). Pure and deterministic."""
    if a["leaf"] not in FD.FROZEN_LEAVES:
        raise FD.FrozenError(f"{a['assetId']}: only {list(FD.FROZEN_LEAVES)} have a frozen mesh")
    fr = FD.load_frozen(a["member"], directory, pinned, a["leaf"])
    lv, look, _ = asset_view(p, a)
    look = FD.look_of(look, fr["tune"])
    env = cloth_envelope(bed_params, a["member"], fr["tune"], p)
    mesh, info, sim_verts = FD.to_design_mesh(fr, env, look["tileM"])
    facts, gates = FD.frozen_gates(sim_verts, fr["mesh"]["tris"], info, env, a["leaf"])
    bad = FD.failed(gates)
    if bad:
        raise ContractError(f"frozen {a['leaf']} gates failed: " + json.dumps(bad, sort_keys=True))
    fp = footprint(p, a, sizes)  # nominal numbers, real size, fold; the geometry below is the frozen mesh's, measured
    fp.update({"w": info["outer"]["w"], "l": info["outer"]["l"], "h": info["outer"]["h"], "drape": info["drape"], "support": info["support"], "restPlaneY": info["down"]})
    return {"frozen": fr, "look": look, "env": env, "mesh": mesh, "info": info, "facts": facts, "gates": gates, "fp": fp}


def check_frozen_glb(fd, measured):
    """The exported GLB against the frozen mesh: bbox equals the asserted outer dims within 1 mm, min y 0, centred, <= 20 000 triangles and <= 4 MB, exactly one
    fabric primitive material that does not read as glass. Raises ContractError listing every failure."""
    fp = fd["fp"]
    lo, hi = measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    bad = []
    if not (abs(outer[0] - fp["w"]) <= DIM_TOL and abs(outer[1] - fp["h"]) <= DIM_TOL and abs(outer[2] - fp["l"]) <= DIM_TOL):
        bad.append(f"outer {outer} != the frozen mesh bbox {[fp['w'], fp['h'], fp['l']]} (1 mm)")
    if abs(lo[1]) > DIM_TOL:
        bad.append(f"min y {lo[1]} not 0")
    if abs(lo[0] + hi[0]) > 0.002 or abs(lo[2] + hi[2]) > 0.002:
        bad.append("bbox not centred in x / z")
    if measured["triangles"] != fd["frozen"]["mesh"]["counts"]["tris"]:
        bad.append(f"{measured['triangles']} GLB triangles != the frozen {fd['frozen']['mesh']['counts']['tris']}")
    if measured["triangles"] > FD.GATES["maxTriangles"]:
        bad.append(f"{measured['triangles']} triangles > {FD.GATES['maxTriangles']}")
    if measured["bytes"] > MAX_BYTES:
        bad.append(f"{measured['bytes']} bytes > {MAX_BYTES}")
    names = list(measured.get("materials", [])) + list(measured.get("primitiveMaterials", []))
    if any(G.looks_like_glass(n) for n in names):
        bad.append("a material name reads as glass")
    if len(set(measured.get("primitiveMaterials", []))) != 1:
        bad.append("exactly one fabric primitive material expected")
    if bad:
        raise ContractError("; ".join(bad))
    return {}


# ------------------------------------------------------------------------------------ step 4i: fitted sheet (pure)


def sheet_style_inputs(bed_params, size):
    """Per B1 style the bed facts the sheet gates need: derive + frame boxes in BED coordinates (the same boxes the duvet's collider uses). F6: all four styles share
    z0, z1 and zmax (the sheet geometry is one per width)."""
    ds = {st: G.derive(bed_params, st, size) for st in FROZEN_STYLES}
    for key in ("w", "z0", "z1", "zmax"):
        if len({round(d[key], 6) for d in ds.values()}) != 1:
            raise ContractError(f"the four B1 styles do not share {key} for the {size} bed")
    return [{"style": st, "size": size, "derive": ds[st], "boxes": frame_boxes(bed_params, st, size)} for st in FROZEN_STYLES]


def read_sheet_inputs(params_path, sheet_params_path, check_drape=True):
    """The base inputs (params-24b2.json + sizes + drape, validated as before) plus the validated sheet params."""
    base = read_inputs(params_path, check_drape)
    sp, raw = FS.read_sheet_params(sheet_params_path, base["params"])
    base_name = os.path.basename(params_path)
    if sp["baseParams"] != base_name:
        raise FS.SheetError(f"params-24i baseParams {sp['baseParams']} != {base_name}")
    return {"base": base, "sheet": sp, "sheetRaw": raw}


def sheet_model(inputs, bed_params, member):
    """One sheet model (per width): design-space mesh, info (outer, down, drape, support), gates and facts at the engine placement on all four B1 styles.
    Raises ContractError when a gate fails. The colourway only changes textures, so the geometry is shared by the 8 colourways."""
    p, sp = inputs["base"]["params"], inputs["sheet"]
    w = width_of(p, member)
    sis = sheet_style_inputs(bed_params, w["bedSize"])
    d0 = sis[0]["derive"]
    sim = FS.sheet_sim(d0["w"], d0["z0"], d0["z1"], sp["builtForMattressM"], 1.0)
    mesh, info = FS.to_design_mesh(sim, 1.0)
    facts, gates = FS.sheet_gates(mesh, info, sis)
    bad = FS.failed(gates)
    if bad:
        raise ContractError(f"fitted sheet {member} gates failed: " + json.dumps(bad, sort_keys=True))
    return {"mesh": mesh, "info": info, "facts": facts, "gates": gates, "styleInputs": sis}


def sheet_look(look):
    """The duvet's smooth-cotton look (`frozen_duvet.look_of`: satin field, relief x 0.3) for a sheet colourway. A stripe look keeps its stripe kind (the duvet's override would
    turn the stripes into plain satin; the sheet must show them on all sides) with the same relief scaling."""
    if look["kind"] == "stripe":
        return dict(look, reliefM=round(look["reliefM"] * FS.SMOOTH_LOOK["reliefScale"], 6))
    return FD.look_of(look, FS.SMOOTH_LOOK)


def sheet_with_tile(model, tile):
    """The UV-mapped mesh for the look's metric tile (`fitted_sheet.uv_mesh`: unwrapped sides, planar caps); the geometry is shared between looks."""
    return FS.uv_mesh(model["mesh"], tile)


def sheet_mesh_sha(mesh):
    """sha256 of the canonical geometry (vertices and faces only: the UV scale belongs to the look)."""
    return C.sha256_bytes(json.dumps({"verts": mesh["verts"], "faces": [list(f) for f in mesh["faces"]]}, sort_keys=True, separators=(",", ":")).encode("utf-8"))


def sheet_envelope_sha(model, sp):
    """sha256 of the canonical collider inputs: per style the derive dict and frame boxes, plus the sheet constants."""
    doc = {"styles": [{"style": si["style"], "size": si["size"], "derive": si["derive"], "boxes": [list(b) for b in si["boxes"]]} for si in model["styleInputs"]],
           "constants": {k: sp[k] for k in ("builtForMattressM", "sheetOffsetM", "sheetThickM", "edgeRadiusM", "bottomGapM", "supportMarginM")}}
    return C.sha256_bytes(json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8"))


def sheet_footprint(p, model):
    info = model["info"]
    return {"w": info["outer"]["w"], "l": info["outer"]["l"], "h": info["outer"]["h"], "drape": info["drape"], "support": info["support"], "restPlaneY": info["down"]}


def check_sheet_glb(model, measured):
    """The exported GLB against the sheet mesh: bbox equals the outer dims within 1 mm, min y 0, centred, triangles equal the mesh's, <= 2 000 and <= 4 MB, exactly
    one fabric primitive material that does not read as glass. Raises ContractError listing every failure."""
    info = model["info"]
    lo, hi = measured["min"], measured["max"]
    outer = [round(hi[i] - lo[i], 6) for i in range(3)]
    want = [info["outer"]["w"], info["outer"]["h"], info["outer"]["l"]]
    bad = []
    if any(abs(outer[i] - want[i]) > DIM_TOL for i in range(3)):
        bad.append(f"outer {outer} != the sheet bbox {want} (1 mm)")
    if abs(lo[1]) > DIM_TOL:
        bad.append(f"min y {lo[1]} not 0")
    if abs(lo[0] + hi[0]) > 0.002 or abs(lo[2] + hi[2]) > 0.002:
        bad.append("bbox not centred in x / z")
    tris = FS.triangle_count(model["mesh"]["faces"])
    if measured["triangles"] != tris:
        bad.append(f"{measured['triangles']} GLB triangles != the sheet mesh {tris}")
    if measured["triangles"] > FS.MAX_TRIANGLES:
        bad.append(f"{measured['triangles']} triangles > {FS.MAX_TRIANGLES}")
    if measured["bytes"] > MAX_BYTES:
        bad.append(f"{measured['bytes']} bytes > {MAX_BYTES}")
    names = list(measured.get("materials", [])) + list(measured.get("primitiveMaterials", []))
    if any(G.looks_like_glass(n) for n in names):
        bad.append("a material name reads as glass")
    if len(set(measured.get("primitiveMaterials", []))) != 1:
        bad.append("exactly one fabric primitive material expected")
    if bad:
        raise ContractError("; ".join(bad))


def sheet_params_view(inputs):
    """A copy of the base params with the `carsaf` leaf added, so the shared render helpers (`asset_view`, `bed_for`, `render_on_bed`) work unchanged."""
    import copy  # noqa: PLC0415

    p = copy.deepcopy(inputs["base"]["params"])
    sp = inputs["sheet"]
    p["leaves"][FS.LEAF] = {"shape": "sheet", "material": sp["material"], "baseColorPx": sp["baseColorPx"], "maxTriangles": sp["maxTriangles"],
                            "renderBed": {w["member"]: w["bedSize"] for w in p["widths"]}}
    return p


# ------------------------------------------------------------------------------------ fit against the B1 beds (pure)


def bed_box(bed_params, style, size):
    """The bed bbox facts the spots and the pick use (from gen_bed.derive): {w, d, zmin, zmax, topY, mattressW, H, seat}; seat = 0.45 H (the soft-seat plane)."""
    d = G.derive(bed_params, style, size)
    return {"w": d["outerW"], "d": d["D"], "zmin": d["zmin"], "zmax": d["zmax"], "topY": d["topY"], "mattressW": d["w"], "mattressL": d["l"], "H": d["H"],
            "seat": round(SEAT_FRACTION * d["H"], 6)}


def synthetic_hosts():
    """Four low-seat hosts (spec 4.2a.5): w 1.64 x d 2.068 and w 0.94 x d 1.968, each at seat 0.414 and 0.279 (the 0.9 x H low-model rule with H 0.46 / 0.31), and one
    depth-edge host (w 1.64 x d 1.978, seat 0.414) for the one-sided length rule."""
    out = []
    for w, d, mw in ((1.64, 2.068, 1.6), (0.94, 1.968, 0.9)):
        for h in (0.46, 0.31):
            out.append({"id": f"synthetic-w{round(w * 100)}-seat{round(0.9 * h * 1000)}", "w": w, "d": d, "H": h, "seat": round(0.9 * h, 6), "mattressW": mw})
    # a depth-edge host: the 200-long members (support l 2.008) overhang the foot by 0.03 here (in (0.02, 0.04]): the one-sided length rule refuses to drape them
    out.append({"id": "synthetic-w164-d1978-seat414", "w": 1.64, "d": 1.978, "H": 0.46, "seat": 0.414, "mattressW": 1.6})
    return out


def family_members(p, assets, leaf, colourway, sizes=None, drape=None):
    """The SIZE family of one leaf x colourway: [{assetId, member, w, l (+ outerH, drape, fold, ref for draping members)}] ascending by width (then length).
    With a version-4 `drape` document the leaves of V4_LEAVES (frozen duvet, fitted sheet) come from its MEASURED entries (`outerH`, `drape`, `ref`, `drapeVersion`, the internal
    `headOffset` of the version rules, `fold` only where the leaf has one); without it, and for every other leaf, from the generator's pinned footprints (the legacy numbers)."""
    out = []
    if drape is not None and leaf in V4_LEAVES:
        head = DR.head_offset(drape["rules"], drape["version"], leaf)
        for aid, e in drape["assets"].items():
            if e["leaf"] == leaf and e["colourway"] == colourway:
                m = {"assetId": aid, "member": e["member"], "w": e["outer"]["w"], "l": e["outer"]["l"], "outerH": e["outer"]["h"], "drape": e["drape"], "ref": e["ref"],
                     "drapeVersion": drape["version"], "headOffset": head}
                if e.get("fold"):
                    m["fold"] = e["fold"]
                out.append(m)
        return sorted(out, key=lambda m: (m["w"], m["l"]))
    for a in assets:
        if a["leaf"] == leaf and a["colourway"] == colourway:
            fp = footprint(p, a, sizes)
            m = {"assetId": a["assetId"], "member": a["member"], "w": fp["w"], "l": fp["l"]}
            if "drape" in fp:
                m.update({"outerH": fp["h"], "drape": fp["drape"], "fold": fp["fold"], "ref": fp["refMattress"]})
            out.append(m)
    return sorted(out, key=lambda m: (m["w"], m["l"]))


def support_dims(m):
    """The footprint the engine uses for support: the bbox minus the drape (`supportDimsOf`), the bbox itself for a flat member."""
    if "drape" in m:
        return round(m["w"] - 2 * m["drape"]["side"], 6), round(m["l"] - m["drape"]["foot"], 6)
    return m["w"], m["l"]


def member_fits(member, host, overhang=FIT_OVERHANG):
    """The surfaceSupport footprint rule (support dims for a draping member), rounded to a micron (66-D parity must round the same way). WIDTH: the member is
    centred, so it may overhang `overhang` per side (2 x overhang in total). LENGTH: a foot-flush guest (draping duvet / bedspread, spot z = D/2 - guest.d/2 + foot) has
    its head edge inside the host, so only the foot end can overhang, ONE-sided: support l <= host.d + overhang. Pillows and throws (flat, also foot-flush or head-aligned)
    use the same one-sided length rule; their lengths are far below the depths, so no row depends on it."""
    sw, sl = support_dims(member)
    return round(sw - host["w"] - 2 * overhang, 6) <= 0 and round(sl - host["d"] - overhang, 6) <= 0


def fold_fits(member, host, overhang=FIT_OVERHANG):
    """The folded footprint at the foot-zone spot (z = D/2 - fold.l/2, foot-flush): width two-sided, length one-sided like `member_fits`."""
    f = member.get("fold")
    if not f:  # the fitted sheet has no folded model (spec 4.2b.5): draped or refused
        return False
    return round(f["w"] - host["w"] - 2 * overhang, 6) <= 0 and round(f["l"] - host["d"] - overhang, 6) <= 0


def bedding_state(host, member):
    """Reference of the engine's `beddingStateOf` (spec 5a.5) for a draping member on a host: 'draped' iff the support fits both axes, the hem clears the floor
    (seat - down >= 0.02) and the member is not undersized (DRAPE_UNDERSIZE_MAX); else 'folded' iff the folded footprint fits; else None (fold-fit)."""
    sw, sl = support_dims(member)
    vertical = round(host["seat"] - member["drape"]["down"], 6) >= DRAPE_FLOOR_CLEARANCE
    # rev 15 (4.2b.4): the depth bound is host.d - (supportL + headOffset); `headOffset` comes from the version rules (0 for a legacy member without one)
    not_small = round(host["w"] - sw - DRAPE_UNDERSIZE_MAX, 6) <= 0 and round(host["d"] - (sl + member.get("headOffset", 0.0)) - DRAPE_UNDERSIZE_MAX, 6) <= 0
    if member_fits(member, host) and vertical and not_small:
        return "draped"
    return "folded" if fold_fits(member, host) else None


def pick_match(members, host, chosen):
    """Reference of 66-D's match-mode pick for duvets / bedspreads: the widest draped-eligible member; none -> the shopper's chosen member folded if it fits,
    else the member with the largest folded footprint that fits; never a smaller draped member. Returns (member, state) or (None, None)."""
    draped = [m for m in members if bedding_state(host, m) == "draped"]
    if draped:
        return max(draped, key=lambda m: (support_dims(m), m["w"])), "draped"
    if chosen is not None and fold_fits(chosen, host):
        return chosen, "folded"
    fits = [m for m in members if fold_fits(m, host)]
    if fits:
        return max(fits, key=lambda m: (round(m["fold"]["w"] * m["fold"]["l"], 6), m["fold"]["w"])), "folded"
    return None, None


def fit_down(members, chosen, host, overhang=FIT_OVERHANG):
    """Spec 5 R1 for pillows and throws: keep the chosen member when it fits, else the largest fitting SMALLER member; never upsize; None if none fits."""
    if member_fits(chosen, host, overhang):
        return chosen
    smaller = [m for m in members if (m["w"], m["l"]) < (chosen["w"], chosen["l"]) and member_fits(m, host, overhang)]
    return max(smaller, key=lambda m: (m["w"], m["l"])) if smaller else None


def placement(bed, shape, fp):
    """Intervals {x: (lo, hi), z: (lo, hi)} of the product's SUPPORT footprint on the bed at its category spot (depth contract, spec 4): pillows' head edge at
    zmin + 0.10 (centred in x), duvet / bedspread / throws foot edge at zmax (the support foot edge for a draping member)."""
    if shape == "pillow":
        z0 = bed["zmin"] + HEAD_ZONE_OFFSET
        return {"x": (-fp["w"] / 2, fp["w"] / 2), "z": (z0, z0 + fp["l"])}
    sw, sl = (fp["support"]["w"], fp["support"]["l"]) if "support" in fp else (fp["w"], fp["l"])
    return {"x": (-sw / 2, sw / 2), "z": (bed["zmax"] - sl, bed["zmax"])}


def fit_report(p, bed_params, assets=None):
    """The bed x family fit matrix: for every B1 bed x every family the picked member, its state and the facts behind it (pure)."""
    assets = assets if assets is not None else p["assets"]
    rows = []
    beds = [(a["style"], a["colour"], a["size"]) for a in bed_params["assets"]]
    for style, colour, size in beds:
        bed = bed_box(bed_params, style, size)
        for leaf in LEAVES:
            for cid in p["leaves"][leaf]["colourways"]:
                fam = family_members(p, assets, leaf, cid)
                if leaf in DRAPE_LEAVES:
                    chosen = next(m for m in fam if m["member"] == str(round(bed["mattressW"] * 100)))
                    pick, state = pick_match(fam, bed, chosen)
                else:
                    pick, state = fit_down(fam, fam[-1], bed), None  # fit-down starts from the largest member
                rows.append({"bed": f"{style}/{colour}/{size}", "leaf": leaf, "colourway": cid, "pick": pick["member"] if pick else None, "state": state, "bedW": bed["w"], "bedD": bed["d"]})
    return rows


def _host_row(bed_id, host, leaf):
    """The host of a fixture row: bbox w / d, height H, the soft seat plane and the soft-host rule it carries for this row (guests = the row's leaf, fraction 0.45).
    `seat` is AUTHORITATIVE for the expectations. `seatSource` says how it was derived: 'fraction' (seat = 0.45 x h, hosts with h >= 0.6, the B1 beds) or
    'low-model' (h < 0.6: the soft-host low-model rule, seat = 0.9 x h, NOT seatFraction; `seatFraction` is then informational only)."""
    return {"id": bed_id, "w": host["w"], "d": host["d"], "h": host["H"], "seat": host["seat"], "seatFraction": SEAT_FRACTION, "seatSource": "low-model" if host["H"] < 0.6 else "fraction",
            "softHostGuests": [leaf]}


FIXTURE_LEAVES = (FD.LEAF, FD.BEDSPREAD_LEAF, FS.LEAF, "yastik", "battaniye")  # the frozen duvet, the frozen bedspread (4m-b) and the fitted sheet (version-4 drape guests), pillow and throw
# two extra hosts that only the non-matching `current` rows use (the 4 synthetic hosts of `synthetic_hosts` are unchanged): a host too short for any draped duvet (the 4j duvet support
# is 1.458 / 1.358 long, so no synthetic low host forces a fold any more) and one too narrow for the chosen member's folded footprint
EDGE_HOSTS = ({"id": "synthetic-w164-d140-seat414", "w": 1.64, "d": 1.40, "H": 0.46, "seat": 0.414, "mattressW": 1.6},
              {"id": "synthetic-w94-d130-seat414", "w": 0.94, "d": 1.30, "H": 0.46, "seat": 0.414, "mattressW": 0.9})
NON_MATCHING = (("synthetic-w164-seat414", FD.LEAF, "90"), ("synthetic-w164-d140-seat414", FD.LEAF, "160"), ("synthetic-w94-d130-seat414", FD.LEAF, "180"), ("synthetic-w164-seat414", FS.LEAF, "90"),
                ("synthetic-w164-seat414", FD.BEDSPREAD_LEAF, "90"))


def _v4_member_checks(drape):
    """Non-circular consistency of every version-4 entry the fixtures read: it must pass its own leaf rule (the same guard the importer and the engine apply)."""
    for aid, e in drape["assets"].items():
        bad = DR.violations(drape["rules"], e["leaf"], drape["version"], {"width": e["outer"]["w"], "depth": e["outer"]["l"], "height": e["outer"]["h"]}, e["drape"], e["ref"])
        if bad:
            raise ContractError(f"{aid}: drape-v1.json fails its own rule {bad}")


def _public_member(m):
    return {k: v for k, v in m.items() if k != "headOffset"}


def fit_fixture(p, bed_params, drape=None, sizes=None):
    """Parity fixture for 66-D's pickFittingMember and the engine's `beddingStateOf` (spec 4.2a.5, rev 15 4.2b.4 / 4.2b.8): 48 B1 beds + 5 synthetic hosts, each x 33 families
    (frozen duvet 8, frozen bedspread 4, fitted sheet 8, pillow 8, throw 5) + 4 non-matching `current` rows. Members carry the GLB bounds (w, l), outerH, drape, ref and `drapeVersion` (and fold
    where the leaf has one); the version-4 members come from the MEASURED entries of `drape-v1.json`, whose rules table gives the head offset the depth undersize check uses
    (`host.d - (supportL + headOffset) <= 0.12`). Match rows (duvet / sheet) carry `current` (the shopper's member: the one built for the host's mattress width), `expectedPick` and
    `expectedState` (`null` where nothing fits); fitDown rows (pillow / throw) carry the current member (the largest), `expectedPick` and the kept-small expectation."""
    drape = drape if drape is not None else load_drape(p)[1]
    _v4_member_checks(drape)
    hosts = []
    for ba in bed_params["assets"]:
        bed = bed_box(bed_params, ba["style"], ba["size"])
        hosts.append((ba["assetId"], bed, bed["mattressW"]))
    for sh in synthetic_hosts():
        hosts.append((sh["id"], {"w": sh["w"], "d": sh["d"], "H": sh["H"], "seat": sh["seat"]}, sh["mattressW"]))

    def cws(leaf):  # the sheet follows the duvet's eight colourways (D20)
        return p["leaves"][FD.LEAF if leaf == FS.LEAF else leaf]["colourways"]

    rows = []
    for bed_id, host, mattress_w in hosts:
        for leaf in FIXTURE_LEAVES:
            for cid in cws(leaf):
                fam = family_members(p, p["assets"], leaf, cid, sizes, drape)
                match = leaf in V4_LEAVES
                row = {"bed": bed_id, "host": _host_row(bed_id, host, leaf), "leaf": leaf, "colourway": cid, "mode": "match" if match else "fitDown",
                       "members": [_public_member(m) for m in fam]}
                if match:
                    chosen = next(m for m in fam if m["member"] == str(round(mattress_w * 100)))
                    pick, state = pick_match(fam, host, chosen)
                    row.update({"current": chosen["member"], "expectedPick": pick["member"] if pick else None, "expectedState": state,
                                "expectedWhenCurrentIsSmallest": None})
                else:
                    pick = fit_down(fam, fam[-1], host)
                    small = fit_down(fam, fam[0], host)
                    row.update({"current": fam[-1]["member"], "expectedPick": pick["member"] if pick else None, "expectedState": None,
                                "expectedWhenCurrentIsSmallest": small["member"] if small else None})
                rows.append(row)
    # non-matching `current` rows (the shopper's member is not the one built for the host): the 'draped member wins', 'chosen member shown folded' and 'largest folded footprint
    # that fits' branches of pick_match, plus the sheet (no fold: draped or null).
    syn = {h["id"]: h for h in list(synthetic_hosts()) + list(EDGE_HOSTS)}
    for hid, leaf, cur in NON_MATCHING:
        h = syn[hid]
        host = {"w": h["w"], "d": h["d"], "H": h["H"], "seat": h["seat"]}
        cid = cws(leaf)[0]
        fam = family_members(p, p["assets"], leaf, cid, sizes, drape)
        chosen = next(m for m in fam if m["member"] == cur)
        pick, state = pick_match(fam, host, chosen)
        branch = "draped-wins" if state == "draped" else ("chosen-folded" if pick is chosen else ("largest-folded" if pick else "refused"))
        rows.append({"bed": hid, "host": _host_row(hid, host, leaf), "leaf": leaf, "colourway": cid, "mode": "match", "members": [_public_member(m) for m in fam], "current": cur,
                     "expectedPick": pick["member"] if pick else None, "expectedState": state, "expectedWhenCurrentIsSmallest": None, "branch": branch})
    return rows


FIXTURE_FILES = ("fit-matrix-24b2.json", "explicit-size-matrix-24b2.json", "drape-guard-matrix-24b2.json")


def fixture_files(p, bed_params, drape, sizes=None):
    """{file name: canonical bytes} of the committed fixtures (sorted keys, one compact row per line, trailing newline)."""
    rows = {"fit-matrix-24b2.json": fit_fixture(p, bed_params, drape, sizes), "explicit-size-matrix-24b2.json": explicit_size_fixture(p, bed_params, drape, sizes),
            "drape-guard-matrix-24b2.json": drape_guard_fixture(drape)}
    # one compact row per line: reviewable diffs and about a quarter of the pretty-printed size
    return {n: ("[\n" + ",\n".join(json.dumps(x, sort_keys=True, ensure_ascii=False, separators=(",", ":")) for x in r) + "\n]\n").encode("utf-8") for n, r in rows.items()}


EXPLICIT_BEDS = (("baza-kapitone", "gri"), ("90x190", "100x200", "140x190", "180x200"))


def explicit_size_fixture(p, bed_params, drape=None, sizes=None):
    """The separate explicit-size table (spec 5a.10 item 6; not part of the parity matrix): the 18 sizes (6 per version-4 leaf: frozen duvet, frozen bedspread, fitted sheet) on the 90, 100, 140 and
    180 B1 beds (style baza-kapitone, colour gri) with the expected state: equal -> draped; too large -> folded where the leaf has a folded model and it fits, else null (fold-fit /
    refused); too small -> folded where it exists, never draped."""
    drape = drape if drape is not None else load_drape(p)[1]
    _v4_member_checks(drape)
    style, colour = EXPLICIT_BEDS[0]
    rows = []
    for size in EXPLICIT_BEDS[1]:
        ba = next(x for x in bed_params["assets"] if x["style"] == style and x["colour"] == colour and x["size"] == size)
        bed = bed_box(bed_params, style, size)
        for leaf in V4_LEAVES:
            cid = p["leaves"][FD.LEAF if leaf == FS.LEAF else leaf]["colourways"][0]  # the sheet follows the duvet's colourways (D20); the bedspread has its own
            for m in family_members(p, p["assets"], leaf, cid, sizes, drape):
                e = drape["assets"][m["assetId"]]
                rows.append({"bed": ba["assetId"], "host": _host_row(ba["assetId"], bed, leaf), "leaf": leaf, "member": m["member"], "realSize": e["realSize"], "ref": m["ref"],
                             "drape": m["drape"], "drapeVersion": m["drapeVersion"], "fold": m.get("fold"), "w": m["w"], "l": m["l"], "outerH": m["outerH"],
                             "expectedState": bedding_state(bed, m)})
    return rows


def drape_guard_fixture(drape):
    """The consistency-guard cases (spec 4.2b.7 / architect F1, 'version 4 accepted, version 3 rejected, unknown version rejected'): every version-4 width of both leaves accepted, plus
    one rejected case per rule on the 160 member. Each row is `{name, leaf, bounds {width, depth, height}, drape {version, side, foot, down, refW, refL}, expect [reasons]}` and is judged by
    the Python reference (`drape_rules.violations`, asserted equal to `expect` here); the importer's `drape-rules.ts` and the engine's `DRAPE_RULES_BY_VERSION` must agree row by row."""
    rules = drape["rules"]
    rows = []

    def add(name, leaf, bounds, dr, ref, expect):
        got = DR.violations(rules, leaf, dr["version"], bounds, dr, ref)
        if got != expect:
            raise ContractError(f"guard case {name}: the reference says {got}, expected {expect}")
        rows.append({"name": name, "leaf": leaf, "bounds": bounds, "drape": {"version": dr["version"], "side": dr["side"], "foot": dr["foot"], "down": dr["down"], "refW": ref["w"], "refL": ref["l"]},
                     "expect": expect})

    def case(e, **over):
        b = {"width": e["outer"]["w"], "depth": e["outer"]["l"], "height": e["outer"]["h"]}
        d = dict(e["drape"], version=drape["version"])
        for k, v in over.items():
            (b if k in b else d)[k] = v
        return b, d, e["ref"]

    for leaf in V4_LEAVES:
        for aid in sorted(drape["assets"]):
            e = drape["assets"][aid]
            if e["leaf"] == leaf and e["colourway"] == next(x["colourway"] for x in drape["assets"].values() if x["leaf"] == leaf):
                b, d, ref = case(e)
                add(f"accept-{leaf}-{e['member']}-v{drape['version']}", leaf, b, d, ref, [])
    duvet, spread, sheet = drape["assets"]["yorgan-nevresim-ranforce-gri-160"], drape["assets"]["yatak-ortusu-pike-beyaz-160"], drape["assets"]["carsaf-ranforce-beyaz-160"]
    head = rules[str(drape["version"])]["headOffsetM"][FD.LEAF]
    for leaf, e in ((FD.LEAF, duvet), (FD.BEDSPREAD_LEAF, spread), (FS.LEAF, sheet)):
        b, d, ref = case(e, version=3)
        add(f"reject-{leaf}-version-3", leaf, b, d, ref, ["unknown_version"])
        b, d, ref = case(e, version=99)
        add(f"reject-{leaf}-version-unknown", leaf, b, d, ref, ["unknown_version"])
        b, d, ref = case(e, version=0)
        add(f"reject-{leaf}-version-0", leaf, b, d, ref, ["unknown_version"])
        b, d, ref = case(e, width=round(e["outer"]["w"] + 0.011, 6))
        add(f"reject-{leaf}-width", leaf, b, d, ref, ["width"])
    side = 0.36  # over the DB CHECK 0.35; the width is kept consistent so only the range rule fires
    for leaf, e, lo, hi, label in ((FD.LEAF, duvet, 0.04, 0.21, "0.19"), (FD.BEDSPREAD_LEAF, spread, 0.01, 0.07, "0.06")):  # the duvet band 0.05..0.20, the bedspread band 0.02..0.06
        b, d, ref = case(e, depth=round(e["outer"]["l"] + head, 6))  # the pre-rev-15 depth (support l without the head offset)
        add(f"reject-{leaf}-depth-without-head-offset", leaf, b, d, ref, ["depth"])
        b, d, ref = case(e, height=round(e["drape"]["down"] + hi, 6))
        add(f"reject-{leaf}-height-above-rest-high", leaf, b, d, ref, ["height_above_rest"])
        b, d, ref = case(e, height=round(e["drape"]["down"] + lo, 6))
        add(f"reject-{leaf}-height-above-rest-low", leaf, b, d, ref, ["height_above_rest"])
        top = round(rules[str(drape["version"])]["leaves"][leaf]["heightAboveRestM"]["max"] - 0.01, 6) if leaf == FD.LEAF else rules[str(drape["version"])]["leaves"][leaf]["heightAboveRestM"]["max"]
        b, d, ref = case(e, height=round(e["drape"]["down"] + top, 6))  # no thickness equality: any height above the rest plane inside the band is accepted (the bedspread's band edge included)
        add(f"accept-{leaf}-height-above-rest-{label}", leaf, b, d, ref, [])
        margin_l = rules[str(drape["version"])]["leaves"][leaf]["supportMarginM"]
        b, d, ref = case(e, side=side, width=round(e["ref"]["w"] + margin_l["w"] + 2 * side, 6))
        add(f"reject-{leaf}-side-over-0.35", leaf, b, d, ref, ["side"])
        b, d, ref = case(e, foot=side, depth=round(e["ref"]["l"] + margin_l["l"] - head + side, 6))
        add(f"reject-{leaf}-foot-over-0.35", leaf, b, d, ref, ["foot"])
        b, d, ref = case(e, down=e["outer"]["h"])
        add(f"reject-{leaf}-down-not-below-height", leaf, b, d, ref, ["down", "height_above_rest"])
    low = rules[str(drape["version"])]["leaves"][FD.BEDSPREAD_LEAF]["heightAboveRestM"]["min"]
    b, d, ref = case(spread, height=round(spread["drape"]["down"] + low, 6))
    add(f"accept-{FD.BEDSPREAD_LEAF}-height-above-rest-{low}", FD.BEDSPREAD_LEAF, b, d, ref, [])
    b, d, ref = case(duvet)  # the rows are not conflated: a duvet-shaped drape fails the bedspread's thin band, a bedspread-shaped one the duvet's thick band
    add("reject-yatak-ortusu-duvet-shaped", FD.BEDSPREAD_LEAF, b, d, ref, ["height_above_rest"])
    b, d, ref = case(spread)
    add("reject-yorgan-nevresim-bedspread-shaped", FD.LEAF, b, d, ref, ["height_above_rest"])
    b, d, ref = case(sheet, side=0.01, width=round(sheet["ref"]["w"] + 0.014 + 0.02, 6))
    add("reject-carsaf-side-not-zero", FS.LEAF, b, d, ref, ["side"])
    b, d, ref = case(sheet, foot=0.01, depth=round(sheet["ref"]["l"] + 0.014 + 0.01, 6))
    add("reject-carsaf-foot-not-zero", FS.LEAF, b, d, ref, ["foot"])
    skin_tol = FS.GATES["downTol"]
    b, d, ref = case(sheet, down=round(sheet["drape"]["down"] - skin_tol, 6))  # the skin is exactly 0.002 over: still accepted
    add("accept-carsaf-skin-boundary-0.009", FS.LEAF, b, d, ref, [])
    b, d, ref = case(sheet, down=round(sheet["drape"]["down"] - skin_tol - 0.0005, 6))
    add("reject-carsaf-skin-too-thick", FS.LEAF, b, d, ref, ["height_above_rest"])
    b, d, ref = case(sheet, down=round(sheet["drape"]["down"] + 0.0025, 6))
    add("reject-carsaf-skin-too-thin", FS.LEAF, b, d, ref, ["height_above_rest"])
    b, d, ref = case(duvet)
    add("reject-unknown-leaf", "kanepe", b, d, ref, ["no_leaf_rule"])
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


def bed_for(p, a, bed_params, low=False, override=None):
    """The B1 bed the room render puts the asset on (gen_bed's builder): style / colour from the params (`bed`, or `bed.low*` for the lowest bed, or the
    `--room-bed style/colour` override), the size from the width or renderBed."""
    lv, _, _ = asset_view(p, a)
    size = width_of(p, a["member"])["bedSize"] if lv["shape"] in ("duvet", "bedspread") else lv["renderBed"][a["member"]]
    style, colour = (p["bed"]["lowStyle"], p["bed"]["lowColour"]) if low else ((override or (p["bed"]["style"], p["bed"]["colour"])))
    asset = next(x for x in bed_params["assets"] if x["style"] == style and x["colour"] == colour and x["size"] == size)
    return asset, G.derive(bed_params, asset["style"], asset["size"])


def spot_offset(bed, shape, fp):
    """Design-space (x, y, z) of the product's origin on its bed. Draping members follow the engine rule (spec 5a): y = seat - down so the rest plane lands on the
    seat plane, z so that the SUPPORT foot edge is at the bed bbox zmax; the others rest on the mattress top at their category spot."""
    pl = placement(bed, shape, fp)
    if "drape" in fp:
        return (0.0, bed["seat"] - fp["drape"]["down"], bed["zmax"] - (fp["support"]["l"] - fp["drape"]["foot"]) / 2.0)
    return (0.0, bed["seat"], (pl["z"][0] + pl["z"][1]) / 2)


def render_studio(p, fp, seed, samples, path):
    wall = C.factor_mat("studio_wall", (0.42, 0.43, 0.45), 0.85)
    floor = C.factor_mat("studio_floor", (0.24, 0.24, 0.25), 0.6)
    s = max(fp["w"], fp["l"])
    C.box("floor", (0, 0, -0.05), (8, 8, 0.1), floor, 0, product=False)
    C.box("backdrop", (0, fp["l"] / 2 + 1.2, 1.5), (8, 0.1, 3.0), wall, 0, product=False)
    C.world((0.78, 0.78, 0.80), 0.4)
    C.add_area("key", (-1.6 * s, -1.4 * s - 1.0, 2.2 * s + 0.8), (0, 0, 0.05), 1.6, 120 + 80 * s, (1.0, 0.95, 0.88))
    C.add_area("fill", (1.8 * s, -1.2 * s - 0.8, 1.2 * s + 0.6), (0, 0, 0.05), 2.0, 40 + 30 * s, (0.92, 0.95, 1.0))
    k = 1.3 if "drape" in fp else 1.0  # the draping models are larger than the old slabs: pull the camera back so the skirt stays in frame
    C.camera((0.4 * s * k, -0.85 * s * k - 0.2, 0.75 * s * k + 0.2), (0.0, 0.0, fp["h"] / 2), 40)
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


def make_objects(parts, mat, name, smooth_angle):
    """Meshes -> one merged Blender object per material (a glTF primitive each)."""
    for k, mesh in enumerate(parts):
        build_object(f"{name}{k}", mesh, mat, smooth_angle)
    merged = C.merge_by_material()
    objs = []
    for key in sorted(merged):
        ob = merged[key]
        ob.name = key
        objs.append(ob)
    return objs


def clear_products():
    bpy = _bpy()
    for ob in list(C.products()):
        bpy.data.objects.remove(ob, do_unlink=True)
    for me in [m for m in bpy.data.meshes if m.users == 0]:
        bpy.data.meshes.remove(me)


def export_model(parts, mat, mat_name, smooth_angle, textures, overrides, directory, filename, budget):
    """Build, export and patch one GLB (textures + sheen); returns (glb bytes, glb_stats, tris). The Blender objects are removed again."""
    objs = make_objects(parts, mat, mat_name, smooth_angle)
    tris = C.tri_count(objs)
    if tris > budget:
        raise SystemExit(f"gen_bedding: {filename} has {tris} triangles (> {budget})")
    raw_glb = os.path.join(directory, "_raw.glb")
    C.export_glb(objs, raw_glb)
    with open(raw_glb, "rb") as fh:
        raw = fh.read()
    os.remove(raw_glb)
    clear_products()
    glb = C.patch_glb(raw, textures, None, GENERATOR_TAG, overrides)
    write_exclusive(os.path.join(directory, filename), glb)
    return glb, C.glb_stats(glb), tris


def render_scene_objects(parts, mat_name, look, tex_dir, sheen, smooth_angle, mat):
    objs = make_objects(parts, mat, mat_name, smooth_angle)
    for ob in objs:
        ob.data.materials[0] = T.render_twin(look["kind"], None, ob.name, tex_dir, {"color": sheen[0], "roughness": sheen[1]})
    return objs


CORNER_VIEW = False  # --corner-view: also render `corner.webp` (a close view of the foot corner, low bed) for draping members; not part of the frozen outputs


def render_room_corner(params, d, seed, samples, path):
    """gen_bed.render_room's room rig with a camera at the foot corner (right side), close and low, to judge the gathered corner and the air gap."""
    plaster = C.plaster_mat()
    D = d["D"]
    yw = D / 2 + 0.05
    C.box("floor", (0, 0, -0.05), (6.5, 6.5, 0.1), C.parquet_mat(), 0, product=False)
    C.box("wall_back", (0, yw, 1.35), (6.5, 0.1, 2.7), plaster, 0, product=False)
    C.box("wall_left", (-2.7, 0, 1.35), (0.1, 6.5, 2.7), plaster, 0, product=False)
    C.world((0.60, 0.74, 1.0), 0.9)
    C.add_sun("sun", (0.8, -0.35, -0.55), 10.0, 3.0)
    C.add_area("fill", (1.8, -D / 2 - 2.0, 2.3), (0, 0, 0.6), 3.0, 120, (1.0, 0.95, 0.9))
    C.add_area("fill2", (-1.6, -D / 2 - 1.4, 2.4), (0, 0, 0.7), 3.0, 70, (1.0, 0.97, 0.93))
    C.camera((1.75, -D / 2 - 1.15, 0.62), (0.55, -D / 2 + 0.25, 0.25), 38)
    C.setup_render(params["render"], seed, samples, exposure=0.7)
    C.render_to(path)
    C.clear_non_products()


def render_on_bed(p, asset, bed_params, parts, fp, look, tex_dir, sheen, smooth_angle, mat, seed, samples, path, low=False, override=None, corner=False):
    bpy = _bpy()
    objs = render_scene_objects(parts, p["leaves"][asset["leaf"]]["material"], look, tex_dir, sheen, smooth_angle, mat)
    bed_asset, d = bed_for(p, asset, bed_params, low, override)
    ov = bpy.data.objects.new("anchor_v", None)
    rv = bpy.data.objects.new("anchor_h", None)
    rv.rotation_euler = (0.0, 0.0, math.pi / 2)
    for an in (ov, rv):
        bpy.context.scene.collection.objects.link(an)
    G.build_bed(bed_params, bed_asset, d, (ov, rv), seed)  # the matching B1 bed, through gen_bed.py's builder (procedural render materials)
    x, y, z = spot_offset(bed_box(bed_params, bed_asset["style"], bed_asset["size"]), asset_view(p, asset)[0]["shape"], fp)
    for ob in objs:
        ob.location = B(x, y, z)
    (render_room_corner if corner else G.render_room)(bed_params, d, seed, samples, path)
    clear_products()
    return {"style": bed_asset["style"], "colour": bed_asset["colour"], "size": bed_asset["size"], "topY": d["topY"]}


def render_fold_on_low_host(p, asset, bed_params, parts, fp, look, tex_dir, sheen, mat, seed, samples, path):
    """The folded model on a synthetic low host (a bare box, top at the 0.279 m seat of the spec's low hosts) at the foot zone, in the room rig."""
    objs = render_scene_objects(parts, p["leaves"][asset["leaf"]]["material"], look, tex_dir, sheen, 0.6, mat)
    ref = fp["refMattress"]
    hw, hd, seat = ref["w"] + 0.04, ref["l"] + FOOT_GAP + 0.06, 0.279
    host_mat = C.factor_mat("host_r", (0.30, 0.27, 0.23), 0.8)
    C.box("host", B(0.0, seat / 2, 0.0), (hw, hd, seat), host_mat, 0.004, product=False)
    for ob in objs:
        ob.location = B(0.0, seat, hd / 2 - fp["fold"]["l"] / 2)
    G.render_room(bed_params, {"D": hd}, seed, samples, path)
    clear_products()
    return {"hostW": hw, "hostD": hd, "seat": seat}


def frozen_leaves(frozen):
    """The leaves a run builds from the frozen meshes: every frozen leaf unless the run's `frozen` dict lists its own `leaves` (the legacy flags drop one)."""
    return tuple(frozen.get("leaves", FD.FROZEN_LEAVES)) if frozen is not None else ()


def generate_asset(inputs, bed_params, bed_raw, asset, directory, image_digest, version, samples, do_render, dry_run, room_bed=None, frozen=None):
    bpy = _bpy()
    p, sizes = inputs["params"], inputs["sizes"]
    lv, look, cw = asset_view(p, asset)
    aid = asset["assetId"]
    seed = C.seed_of(aid)
    fd = None
    if frozen is not None and asset["leaf"] in frozen_leaves(frozen):  # step 4h / 4m-b: the duvet and the bedspread come from the frozen cloth meshes, no solver
        try:
            fd = frozen_duvet(p, asset, bed_params, frozen.get("dir"), frozen.get("pinned"), sizes)
        except (FD.FrozenError, ContractError) as error:
            raise SystemExit(f"gen_bedding: {aid} cannot use the frozen {asset['leaf']} mesh: {error}")
        look = fd["look"]
        want = inputs["drape"]["assets"].get(aid)  # step 4j: the measured numbers of the mesh being generated are the committed drape-v1.json entry
        if want is None or want["drape"] != fd["fp"]["drape"] or want["support"] != fd["fp"]["support"] or want["outer"] != {"w": fd["fp"]["w"], "l": fd["fp"]["l"], "h": fd["fp"]["h"]}:
            raise SystemExit(f"gen_bedding: {aid}: drape-v1.json differs from the frozen mesh's measured drape (regenerate it with --write-drape)")
    fp = fd["fp"] if fd else footprint(p, asset, sizes)
    draping = lv["shape"] in ("duvet", "bedspread")
    C.reset()
    C.configure_cycles(p["render"], seed, 1)
    mat_name = lv["material"]
    tex_dir = os.path.join(directory, "_tex")
    textures, bake_info = synth_textures(look, cw["color"], cw.get("color2"), C.seed_of(f"{asset['leaf']}-{asset['colourway']}") % 100003, lv["baseColorPx"], p["bake"]["ormPx"], p["bake"]["jpegQuality"], tex_dir, mat_name)
    mat = T.holder_mat(mat_name)
    sheen_colour, sheen_rough = sheen_of(look, cw["color"])
    overrides = {mat_name: {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sheen_colour, "sheenRoughnessFactor": sheen_rough}}}}
    smooth_angle = 0.6 if lv["shape"] != "pillow" else 3.2
    if fd:
        smooth_angle = 3.2  # the cloth script's export: every edge smooth
    parts = [fd["mesh"]] if fd else mesh_parts(p, asset, seed, sizes)
    glb, stats, tris = export_model(parts, mat, mat_name, smooth_angle, textures, overrides, directory, f"{aid}.glb", lv["maxTriangles"])
    measured_in = {"min": stats["min"], "max": stats["max"], "triangles": stats["triangles"], "bytes": len(glb), "materials": stats["materials"],
                   "primitiveMaterials": stats["primitiveMaterials"]}
    facts = None
    try:
        if fd:
            check_frozen_glb(fd, measured_in)
            facts = dict(fd["facts"], gates=fd["gates"])
        else:
            check_contract(p, asset, measured_in, sizes)
            if draping:
                facts = mesh_facts(p, asset, parts, sizes)
                check_facts(p, asset, facts, sizes)
    except ContractError as error:
        raise SystemExit(f"gen_bedding: {aid} violates the bedding contract: {error}")
    outputs_names = [f"{aid}.glb"]
    fold_info = fold_measured = fold_parts_list = None
    if draping:
        fold_parts_list = fold_parts(p, asset, seed, sizes)
        fglb, fstats, ftris = export_model(fold_parts_list, mat, mat_name, 0.6, textures, overrides, directory, f"{aid}.fold.glb", lv["fold"]["maxTriangles"])
        fmeasured_in = {"min": fstats["min"], "max": fstats["max"], "triangles": fstats["triangles"], "bytes": len(fglb), "materials": fstats["materials"],
                        "primitiveMaterials": fstats["primitiveMaterials"]}
        try:
            check_fold_contract(p, asset, fmeasured_in, sizes)
        except ContractError as error:
            raise SystemExit(f"gen_bedding: {aid} folded model violates the contract: {error}")
        fsize = [round(fstats["max"][i] - fstats["min"][i], 6) for i in range(3)]
        fold_info = {"glb": f"{aid}.fold.glb", "w": fsize[0], "l": fsize[2], "h": fsize[1], "layers": lv["fold"]["layers"], "layerT": lv["fold"]["layerM"], "sha256": C.sha256_bytes(fglb)}
        fold_measured = {"min": fstats["min"], "max": fstats["max"], "triangles": fstats["triangles"], "glbBytes": len(fglb), "intended": fp["fold"]}
        outputs_names.append(f"{aid}.fold.glb")
    sheen = (sheen_colour, sheen_rough)
    render_facts = {}
    if do_render:
        s_n = samples if samples else p["render"]["samples"]
        objs = render_scene_objects(parts, mat_name, look, tex_dir, sheen, smooth_angle, mat)
        render_studio(p, fp, seed, s_n, os.path.join(directory, "studio.webp"))
        clear_products()
        render_facts["room"] = render_on_bed(p, asset, bed_params, parts, fp, look, tex_dir, sheen, smooth_angle, mat, seed, s_n, os.path.join(directory, "room.webp"), False, room_bed)
        outputs_names += ["studio.webp", "room.webp"]
        if draping:
            render_facts["roomLow"] = render_on_bed(p, asset, bed_params, parts, fp, look, tex_dir, sheen, smooth_angle, mat, seed, s_n, os.path.join(directory, "room-low.webp"), True)
            render_facts["fold"] = render_fold_on_low_host(p, asset, bed_params, fold_parts_list, fp, look, tex_dir, sheen, mat, seed, s_n, os.path.join(directory, "fold.webp"))
            outputs_names += ["room-low.webp", "fold.webp"]
            if CORNER_VIEW:
                render_on_bed(p, asset, bed_params, parts, fp, look, tex_dir, sheen, smooth_angle, mat, seed, s_n, os.path.join(directory, "corner.webp"), True, None, True)
                outputs_names.append("corner.webp")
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
    if draping:
        measured["facts"] = facts
        measured["fold"] = fold_measured
    if render_facts:
        measured["renders"] = render_facts
    receipt = {
        "assetId": aid,
        "leaf": asset["leaf"],
        "colourway": asset["colourway"],
        "member": asset["member"],
        "titleTr": title_tr(p, asset, sizes),
        "paramsSha256": C.sha256_bytes(inputs["raw"]),
        "sizesSha256": C.sha256_bytes(inputs["sizesRaw"]),
        "drapeSha256": C.sha256_bytes(inputs["drapeRaw"]),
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
    if draping:
        receipt.update({"realSize": fp["realSize"], "refMattress": fp["refMattress"], "drape": fp["drape"], "realDrop": fp["realDrop"], "support": fp["support"], "restPlaneY": fp["restPlaneY"], "fold": fold_info,
                        "drapeVersion": DRAPE_FILE_VERSION if fd else LEGACY_DRAPE_VERSION})
    if "folds" in fp:
        receipt["folds"] = fp["folds"]
    if fd:  # spec 4.2b.7: the receipt says which frozen mesh, manifest and bake image produced the duvet, and which generator code read them
        fr = fd["frozen"]
        receipt.update({"geometry": "frozen-cloth-v1", "clothMeshSha256": fr["meshSha256"], "clothManifestSha256": fr["manifestSha256"],
                        "clothImageDigest": fr["imageDigest"], "clothBlenderArchiveSha256": fr["blenderArchiveSha256"], "clothBlender": fr["bakeBlender"],
                        "envelopeSha256": fr["entry"]["envelopeSha256"], "clothParamsSha256": fr["entry"]["paramsSha256"],
                        "clothScriptSha256": fr["entry"]["scriptSha256"], "clothSimSourceSha256": fr["entry"]["simSourceSha256"]["combined"],
                        "clothSeed": fr["entry"]["seed"], "frozenDuvetSha256": sha_of_files("frozen_duvet.py"), "freezeSha256": sha_of_files(os.path.join("cloth_drape", "freeze.py"))})
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def generate_sheet_asset(inputs, bed_params, bed_raw, asset, model, directory, image_digest, version, samples, do_render, dry_run):
    """Step 4i: one fitted-sheet asset (GLB, renders, receipt). `model` is `sheet_model` of the asset's width (geometry shared by the colourways)."""
    bpy = _bpy()
    p = sheet_params_view(inputs)
    sp = inputs["sheet"]
    aid = asset["assetId"]
    lv, look, cw = asset_view(p, asset)
    look = sheet_look(look)  # the duvet's smooth-cotton look, each colourway keeps its colour
    seed = C.seed_of(aid)
    mesh = sheet_with_tile(model, look["tileM"])
    fp = sheet_footprint(p, model)
    want = inputs["base"]["drape"]["assets"].get(aid)  # step 4j: the sheet model's numbers are the committed drape-v1.json entry
    if want is None or want["drape"] != fp["drape"] or want["support"] != fp["support"] or want["outer"] != {"w": fp["w"], "l": fp["l"], "h": fp["h"]}:
        raise SystemExit(f"gen_bedding: {aid}: drape-v1.json differs from the fitted-sheet model (regenerate it with --write-drape)")
    C.reset()
    C.configure_cycles(p["render"], seed, 1)
    mat_name = lv["material"]
    tex_dir = os.path.join(directory, "_tex")
    textures, bake_info = synth_textures(look, cw["color"], cw.get("color2"), C.seed_of(f"{asset['leaf']}-{asset['colourway']}") % 100003, lv["baseColorPx"], p["bake"]["ormPx"], p["bake"]["jpegQuality"], tex_dir, mat_name)
    mat = T.holder_mat(mat_name)
    sheen_colour, sheen_rough = sheen_of(look, cw["color"])
    overrides = {mat_name: {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sheen_colour, "sheenRoughnessFactor": sheen_rough}}}}
    smooth_angle = 1.2  # the prototype's export (cloth_drape/gen_cloth_drape.py fitted-sheet GLB)
    glb, stats, tris = export_model([mesh], mat, mat_name, smooth_angle, textures, overrides, directory, f"{aid}.glb", lv["maxTriangles"])
    measured_in = {"min": stats["min"], "max": stats["max"], "triangles": stats["triangles"], "bytes": len(glb), "materials": stats["materials"], "primitiveMaterials": stats["primitiveMaterials"]}
    try:
        check_sheet_glb(model, measured_in)
    except ContractError as error:
        raise SystemExit(f"gen_bedding: {aid} violates the fitted-sheet contract: {error}")
    outputs_names = [f"{aid}.glb"]
    sheen = (sheen_colour, sheen_rough)
    render_facts = {}
    if do_render:
        s_n = samples if samples else p["render"]["samples"]
        render_scene_objects([mesh], mat_name, look, tex_dir, sheen, smooth_angle, mat)
        render_studio(p, fp, seed, s_n, os.path.join(directory, "studio.webp"))
        clear_products()
        render_facts["room"] = render_on_bed(p, asset, bed_params, [mesh], fp, look, tex_dir, sheen, smooth_angle, mat, seed, s_n, os.path.join(directory, "room.webp"), False, None)
        render_facts["roomLow"] = render_on_bed(p, asset, bed_params, [mesh], fp, look, tex_dir, sheen, smooth_angle, mat, seed, s_n, os.path.join(directory, "room-low.webp"), True)
        outputs_names += ["studio.webp", "room.webp", "room-low.webp"]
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
    info = model["info"]
    measured = {"outer": {"width": size[0], "height": size[1], "depth": size[2]}, "min": stats["min"], "max": stats["max"], "triangles": stats["triangles"],
                "primitiveMaterials": stats["primitiveMaterials"], "extensionsUsed": stats["extensionsUsed"], "glbBytes": len(glb),
                "intended": {"width": info["outer"]["w"], "height": info["outer"]["h"], "depth": info["outer"]["l"]}, "bake": bake_info,
                "facts": dict(model["facts"], gates=model["gates"])}
    if render_facts:
        measured["renders"] = render_facts
    receipt = {
        "assetId": aid, "leaf": asset["leaf"], "colourway": asset["colourway"], "member": asset["member"], "titleTr": FS.title_tr(sp, inputs["base"]["params"], asset),
        "paramsSha256": C.sha256_bytes(inputs["sheetRaw"]), "baseParamsSha256": C.sha256_bytes(inputs["base"]["raw"]), "scriptSha256": script_sha(),
        "fittedSheetSha256": sha_of_files("fitted_sheet.py"), "genBedSha256": gen_bed_sha, "bedParamsSha256": bed_params_sha,
        "blender": version, "imageDigest": image_digest or "local-dry-run", "dryRun": bool(dry_run), "seed": seed, "outputs": outputs, "measured": measured,
        "geometry": "procedural-fitted-sheet-v1", "sheetMeshSha256": sheet_mesh_sha(model["mesh"]), "envelopeSha256": sheet_envelope_sha(model, sp),
        "builtForMattressM": sp["builtForMattressM"], "refMattress": {"w": model["styleInputs"][0]["derive"]["w"], "l": model["styleInputs"][0]["derive"]["l"]},
        "drape": info["drape"], "support": info["support"], "restPlaneY": info["down"], "skinM": FS.SKIN_M, "supportMarginM": sp["supportMarginM"],
        "sinkBelowMattressM": model["facts"]["sinkBelowMattressM"], "realSize": None, "drapeVersion": DRAPE_FILE_VERSION,
    }
    write_exclusive(os.path.join(directory, "receipt.json"), (json.dumps(receipt, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return receipt, tris


def generate_sheets(params_path, sheet_params_path, out_dir, image_digest, allow_other_blender, only, samples, do_render):
    """Step 4i driver: the 48 fitted sheets (or `only`), same CLI guards and atomic `.tmp-<id>` directories as `generate`."""
    bpy = _bpy()
    inputs = read_sheet_inputs(params_path, sheet_params_path)
    p, sp = inputs["base"]["params"], inputs["sheet"]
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
    assets = [a for a in sp["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_bedding: --only names an unknown assetId")
    models = {}
    for asset in assets:  # fail fast: refuse before anything is written when a gate fails for any selected width
        if asset["member"] not in models:
            try:
                models[asset["member"]] = sheet_model(inputs, bed_params, asset["member"])
            except (ContractError, FS.SheetError) as error:
                raise SystemExit(f"gen_bedding: {asset['assetId']}: {error}")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    for asset in assets:
        if os.path.exists(os.path.join(out_dir, asset["assetId"])):
            raise SystemExit(f"gen_bedding: {os.path.join(out_dir, asset['assetId'])} already exists (outputs are never overwritten)")
    for asset in assets:
        t0 = time.time()
        final = os.path.join(out_dir, asset["assetId"])
        directory = os.path.join(out_dir, f".tmp-{asset['assetId']}")
        if os.path.isdir(directory):
            shutil.rmtree(directory)
        os.makedirs(directory)
        receipt, tris = generate_sheet_asset(inputs, bed_params, bed_raw, asset, models[asset["member"]], directory, image_digest, version, samples, do_render, allow_other_blender)
        os.rename(directory, final)
        print(json.dumps({"assetId": asset["assetId"], "seconds": round(time.time() - t0, 1), "triangles": tris, "measured": receipt["measured"]["outer"],
                          "glbBytes": receipt["measured"]["glbBytes"], "sinkBelowMattressM": receipt["sinkBelowMattressM"], "outputs": receipt["outputs"]}, sort_keys=True))


def generate(params_path, out_dir, image_digest, allow_other_blender, only, samples, do_render, room_bed=None, frozen=None):
    bpy = _bpy()
    inputs = read_inputs(params_path)
    p = inputs["params"]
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
    assets = [a for a in p["assets"] if not only or a["assetId"] in only]
    if only and len(assets) != len(only):
        raise SystemExit("gen_bedding: --only names an unknown assetId")
    os.makedirs(out_dir, exist_ok=True)
    import time  # noqa: PLC0415

    if frozen is not None:  # fail fast: refuse before anything is written when the frozen set is unusable for any selected duvet / bedspread width
        for asset in assets:
            if asset["leaf"] in frozen_leaves(frozen):
                try:
                    frozen_duvet(p, asset, bed_params, frozen.get("dir"), frozen.get("pinned"), inputs["sizes"])
                except (FD.FrozenError, ContractError) as error:
                    raise SystemExit(f"gen_bedding: {asset['assetId']} cannot use the frozen {asset['leaf']} mesh: {error}")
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
        receipt, tris = generate_asset(inputs, bed_params, bed_raw, asset, directory, image_digest, version, samples, do_render, allow_other_blender, room_bed, frozen)
        os.rename(directory, final)
        print(json.dumps({"assetId": asset["assetId"], "seconds": round(time.time() - t0, 1), "triangles": tris, "measured": receipt["measured"]["outer"],
                          "glbBytes": receipt["measured"]["glbBytes"], "fold": receipt.get("fold"), "outputs": receipt["outputs"]}, sort_keys=True))


def parse_args(argv):
    parser = argparse.ArgumentParser(prog=SCRIPT_NAME)
    parser.add_argument("--params", required=True)
    parser.add_argument("--out")
    parser.add_argument("--check-params", action="store_true")
    parser.add_argument("--write-drape", metavar="PATH", help="regenerate drape-v1.json (version 4: the rules table, the measured frozen duvets and fitted sheets; pure, no Blender) and exit")
    parser.add_argument("--write-fixtures", metavar="DIR", help="regenerate fit-matrix-24b2.json, explicit-size-matrix-24b2.json and drape-guard-matrix-24b2.json in DIR (pure)")
    parser.add_argument("--image-digest")
    parser.add_argument("--only", help="comma separated assetIds")
    parser.add_argument("--samples", type=int)
    parser.add_argument("--no-render", action="store_true")
    parser.add_argument("--corner-view", action="store_true", help="also render corner.webp (foot corner, low bed) for draping members (a look-development view)")
    parser.add_argument("--room-bed", metavar="STYLE/COLOUR", help="room.webp bed style / colour (default: params bed), e.g. dosemeli-cerceve/adacayi for the lowest B1 bed")
    parser.add_argument("--frozen-duvet", action="store_true", help="the default since step 4j (kept as a no-op for the server commands of 4h): the duvet (yorgan-nevresim) is built from the frozen cloth meshes (cloth_drape/frozen/cloth-drape-v1), no solver; refuses on any sha mismatch")
    parser.add_argument("--legacy-skirt-duvet", action="store_true", help="LEGACY: generate the duvet as the pinned skirt model of rev 13 (drape version 3, not in drape-v1.json) instead of the frozen mesh")
    parser.add_argument("--legacy-skirt-bedspread", action="store_true", help="LEGACY: generate the bedspread (yatak-ortusu) as the pinned skirt model of rev 13 (drape version 3, not in drape-v1.json) instead of the frozen slab mesh of step 4m (the default since 4m-b)")
    parser.add_argument("--frozen-dir", metavar="DIR", help="frozen set directory (default: cloth_drape/frozen/cloth-drape-v1 next to this script)")
    parser.add_argument("--check-frozen", action="store_true", help="verify the frozen set and recompute the spec 4.2b.1 gates of every duvet width (pure, no Blender) and exit")
    parser.add_argument("--fitted-sheet", action="store_true", help="step 4i: generate the fitted sheets (carsaf) from --sheet-params instead of the bedding assets")
    parser.add_argument("--sheet-params", metavar="PATH", help="params-24i.json (default: next to --params)")
    parser.add_argument("--check-sheet", action="store_true", help="step 4i: validate params-24i.json and recompute the fitted-sheet gates of every width on all four B1 styles (pure, no Blender) and exit")
    parser.add_argument("--write-sheet-prices", metavar="PATH", help="step 4i: write the PLACEHOLDER price file (seed-import-defaults-carsaf-b2.json shape) and exit (pure)")
    parser.add_argument("--allow-other-blender", action="store_true", help="local dry run on another Blender (receipt says so, `freeze` refuses it)")
    return parser.parse_args(argv)


def main(argv):
    args = parse_args(argv)
    if args.write_drape:
        try:
            base_dir = os.path.dirname(os.path.abspath(args.params))
            sheet_path = args.sheet_params or os.path.join(base_dir, "params-24i.json")
            sheet_inputs = read_sheet_inputs(args.params, sheet_path, check_drape=False)  # regenerating: a stale or missing file must not stop it
            _, bed_params = read_json_bytes(os.path.join(base_dir, sheet_inputs["base"]["params"]["bed"]["paramsFile"]))
            doc = build_drape_file_v4(sheet_inputs["base"], bed_params, sheet_inputs, args.frozen_dir)
            data = drape_file_bytes(doc)
        except (ParamsError, SizesError, ContractError, FS.SheetError, ValueError, OSError) as error:
            print(f"params_invalid: {error}", file=sys.stderr)
            return 2
        with open(args.write_drape, "wb") as fh:
            fh.write(data)
        print(json.dumps({"ok": True, "drapeSha256": C.sha256_bytes(data), "assets": len(doc["assets"])}))
        return 0
    if args.write_fixtures:
        try:
            inputs = read_inputs(args.params)
            _, bed_params = read_json_bytes(os.path.join(os.path.dirname(os.path.abspath(args.params)), inputs["params"]["bed"]["paramsFile"]))
            fixtures = fixture_files(inputs["params"], bed_params, inputs["drape"], inputs["sizes"])
        except (ParamsError, SizesError, ContractError, FD.FrozenError, ValueError, OSError) as error:
            print(f"params_invalid: {error}", file=sys.stderr)
            return 2
        for name, data in fixtures.items():
            with open(os.path.join(args.write_fixtures, name), "wb") as fh:
                fh.write(data)
        print(json.dumps({"ok": True, "files": {n: C.sha256_bytes(d) for n, d in fixtures.items()}}, sort_keys=True))
        return 0
    if args.check_sheet or args.write_sheet_prices:
        sheet_path = args.sheet_params or os.path.join(os.path.dirname(os.path.abspath(args.params)), "params-24i.json")
        try:
            inputs = read_sheet_inputs(args.params, sheet_path)
            if args.write_sheet_prices:
                data = FS.price_file_bytes(inputs["sheet"])
                with open(args.write_sheet_prices, "wb") as fh:
                    fh.write(data)
                print(json.dumps({"ok": True, "priceFileSha256": C.sha256_bytes(data), "assets": len(FS.placeholder_prices(inputs["sheet"]))}))
                return 0
            _, bed_params = read_json_bytes(os.path.join(os.path.dirname(os.path.abspath(args.params)), inputs["base"]["params"]["bed"]["paramsFile"]))
            report = {}
            for w in inputs["base"]["params"]["widths"]:
                model = sheet_model(inputs, bed_params, w["member"])
                report[w["member"]] = {"meshSha256": sheet_mesh_sha(model["mesh"]), "outer": model["info"]["outer"], "down": model["info"]["down"],
                                       "sinkBelowMattressM": model["facts"]["sinkBelowMattressM"], "gates": {k: g["value"] for k, g in model["gates"].items()}}
        except (ParamsError, SizesError, ContractError, FS.SheetError, ValueError, OSError) as error:
            print(f"sheet_invalid: {error}", file=sys.stderr)
            return 2
        print(json.dumps({"ok": True, "paramsSha256": C.sha256_bytes(inputs["sheetRaw"]), "assets": len(inputs["sheet"]["assets"]), "widths": report}, sort_keys=True))
        return 0
    if args.check_frozen:
        try:
            inputs = read_inputs(args.params)
            _, bed_params = read_json_bytes(os.path.join(os.path.dirname(os.path.abspath(args.params)), inputs["params"]["bed"]["paramsFile"]))
            reports = {leaf: {} for leaf in FD.FROZEN_LEAVES}
            for a in inputs["params"]["assets"]:
                if a["leaf"] in FD.FROZEN_LEAVES and a["colourway"] == next(x["colourway"] for x in inputs["params"]["assets"] if x["leaf"] == a["leaf"]):
                    fd = frozen_duvet(inputs["params"], a, bed_params, args.frozen_dir, None, inputs["sizes"])
                    reports[a["leaf"]][a["member"]] = {"meshSha256": fd["frozen"]["meshSha256"], "gates": {k: g["value"] for k, g in fd["gates"].items()}}
        except (ParamsError, SizesError, ContractError, FD.FrozenError, ValueError, OSError) as error:
            print(f"frozen_invalid: {error}", file=sys.stderr)
            return 2
        print(json.dumps({"ok": True, "manifestSha256": FD.PINNED_MANIFEST_SHA256, "widths": reports[FD.LEAF], "bedspreadWidths": reports[FD.BEDSPREAD_LEAF]}, sort_keys=True))
        return 0
    if args.check_params:
        try:
            inputs = read_inputs(args.params)
            base_dir = os.path.dirname(os.path.abspath(args.params))
            sheet_path = args.sheet_params or os.path.join(base_dir, "params-24i.json")
            _, bed_params = read_json_bytes(os.path.join(base_dir, inputs["params"]["bed"]["paramsFile"]))
            check_drape_file(inputs, bed_params, read_sheet_inputs(args.params, sheet_path))  # the value drift against the frozen meshes and the fitted sheets (spec 4.2b.7)
        except (ParamsError, SizesError, ContractError, FS.SheetError, ValueError, OSError) as error:
            print(f"params_invalid: {error}", file=sys.stderr)
            return 2
        print(json.dumps({"ok": True, "paramsSha256": C.sha256_bytes(inputs["raw"]), "sizesSha256": C.sha256_bytes(inputs["sizesRaw"]),
                          "drapeSha256": C.sha256_bytes(inputs["drapeRaw"]), "assets": [a["assetId"] for a in inputs["params"]["assets"]]}))
        return 0
    if not args.out:
        print("--out is required", file=sys.stderr)
        return 2
    global CORNER_VIEW
    CORNER_VIEW = args.corner_view
    only = set(args.only.split(",")) if args.only else None
    room_bed = tuple(args.room_bed.split("/", 1)) if args.room_bed else None
    if args.frozen_duvet and args.legacy_skirt_duvet:
        print("--frozen-duvet and --legacy-skirt-duvet exclude each other", file=sys.stderr)
        return 2
    legacy = {FD.LEAF: args.legacy_skirt_duvet, FD.BEDSPREAD_LEAF: args.legacy_skirt_bedspread}
    on = tuple(leaf for leaf in FD.FROZEN_LEAVES if not legacy[leaf])  # step 4j / 4m-b: the frozen duvet and the frozen bedspread are the defaults, each dropped only by its own legacy flag
    frozen = {"dir": args.frozen_dir, "leaves": on} if on else None
    if args.fitted_sheet:
        sheet_path = args.sheet_params or os.path.join(os.path.dirname(os.path.abspath(args.params)), "params-24i.json")
        generate_sheets(args.params, sheet_path, args.out, args.image_digest, args.allow_other_blender, only, args.samples, not args.no_render)
        return 0
    generate(args.params, args.out, args.image_digest, args.allow_other_blender, only, args.samples, not args.no_render, room_bed, frozen)
    return 0


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    sys.exit(main(argv))
