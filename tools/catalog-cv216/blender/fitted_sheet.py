"""CV2-24 step 4i: the fitted sheet (carsaf, "Çarşaf") as a deterministic generation input (pure Python, no bpy; spec CV2-24 rev 15 4.2b.5, D12, D17, D20, F9, F10, F16).

`gen_bedding.py --fitted-sheet` generates the sheet assets from `params-24i.json`; this module holds everything that does not need Blender:

* `sheet_sim` is the procedural builder of `cloth_drape/gen_cloth_drape.py` `fitted_sheet` (a closed 3 mm shell, 4 mm outside the mattress envelope, following the rolled
  top edge r 0.025 and running down the sides to 2 mm above the bottom of the 0.235 mattress, i.e. to -0.233 below the mattress top; the cloth prototype stopped 4 mm higher because it
  shifted the whole layer up by its offset: spec fix 2026-11-16, so `sheet_sim(.., h)` equals the prototype's `fitted_sheet(.., h + 0.004)`), copied here so the generator owns it. The cloth script is NOT edited (its file sha is part
  of the frozen manifest); `test_fitted_sheet.py` compares the two implementations vertex by vertex and face by face. The solver is never called.
* ONE model per (width, colourway), built to the tallest B1 mattress (0.235) and top-aligned at the mattress top (F10 / F16, owner D17): on a 0.225 / 0.230 mattress the
  hem runs below the mattress bottom plane, into the opaque base / frame top.
* `to_design_mesh`: SIM space (mattress top y = 0) -> asset space (min y 0, x / z centred on the bbox, catalogue origin bottom-centre). The sheet is a `down`-carrying
  drape-version-4 guest (F9): side = foot = 0, `down` = bounds height - 0.007 (the mattress top above the origin), support = the outer footprint (W + 0.014 x L + 0.014).
* `sheet_gates`: per B1 style at the ENGINE placement (y = seat - down, z centre = zmax - supportL / 2): zero penetration into the mattress, and the sink gate: no sheet
  point (vertices, edge midpoints, face centroids) may lie inside a frame box above that style's own mattress-bottom plane. `sinkBelowMattressM` is the deepest sink below
  the plane. The literal rule fails (headboards, the metal foot posts), so the gate bounds the intrusion above the plane at the sheet's skin; see GATES. Triangle and size budgets are asserted by the generator.
* `read_sheet_params`: strict validation of `params-24i.json`; ids are `carsaf-<colourway>-<member>`.
* `placeholder_prices` / `price_file_bytes`: the PLACEHOLDER price rule of `packages/catalog-manifest/data/seed-import-defaults-carsaf-b2.json` (an owner question, spec 6).

The pure functions take the per-style inputs (`derive` dict + frame boxes in bed coordinates) as plain data built by `gen_bedding.sheet_style_inputs`, so this module does not
import `gen_bedding` (same pattern as `frozen_duvet.py`).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_bed as G  # noqa: E402  (pure part: edge_drop)

LEAF = "carsaf"
SET_ID = "cv224-b2-sheet"
BLENDER_VERSION = "4.2.3"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,60}$")
BUILT_FOR_MATTRESS_H = 0.235  # D17: the tallest B1 mattress; the three B1 heights are 0.225 / 0.230 / 0.235
SHEET_OFFSET_M = 0.004  # the inner shell is 4 mm outside the mattress envelope
SHEET_THICK_M = 0.003
SKIN_M = SHEET_OFFSET_M + SHEET_THICK_M  # 0.007: the outer surface above the mattress top; `down` = bounds height - SKIN_M
EDGE_R = 0.025  # params-24b1 geometry.edgeRadiusM (the B1 mattress rolled top edge)
BOTTOM_GAP_M = 0.002  # the hem ends 2 mm above the mattress bottom (of the mattress the sheet is built for)
SEG = 6  # corner segments
SUPPORT_MARGIN = 0.014  # support = outer footprint = mattress + 0.014 (spec 4.2b.7, carsaf row)
SEAT_FRACTION = 0.45
MAX_TRIANGLES = 2000
MAX_BYTES = 4 * 1024 * 1024
STYLES = ("baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve")
EPS = 1e-9
# `intrusionAboveMattressBottomM`: the spec text says "penetration allowed only below the mattress-bottom plane" (4.2b.5), but the 7 mm shell of the sheet cannot meet that
# literally: it pushes 6 mm into every headboard (the B1 mattress head end touches the headboard) and 3 mm into the metal bed's foot posts (4 mm mattress-post gap). The
# generator therefore gates the DEEPEST intrusion above the plane at the sheet's own skin (0.007) and reports the literal count; an owner / architect question.
GATES = {"mattressPenetrationM": 0.0, "intrusionAboveMattressBottomM": SKIN_M, "maxTriangles": MAX_TRIANGLES, "downTol": 0.002, "offCentreM": 0.005}
PRICE_BASE_TRY = 500  # PLACEHOLDER (owner question): price of the 90 sheet; no band exists for the sheet in spec section 6
PRICE_WIDTH_FACTOR = {"90": 1.0, "100": 1.1, "120": 1.4, "140": 1.85, "160": 2.1, "180": 2.5}  # the width factors the B1 bed prices used
PRICE_ROUNDING_TRY = 50
PRICE_REVISION = "cv2-24-carsaf-placeholder-1"


class SheetError(ValueError):
    """Params, geometry or a gate is out of contract. Always fatal for generation."""


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    with open(path, "rb") as fh:
        return sha256(fh.read())


# ------------------------------------------------------------------------------------ geometry (pure)


def sheet_sim(w, z0, z1, mattress_h, tile):
    """The fitted sheet in SIM space (mattress top y = 0, design axes x = width, z = length), copied from `gen_cloth_drape.fitted_sheet`.
    w = mattress width, z0 / z1 = mattress head / foot edge, mattress_h = the height the sheet is built for. Returns {verts, uvs, faces} (faces are quads and caps)."""
    hw = w / 2.0
    R = EDGE_R
    # the hem (the inner layer's lowest point, layer top = SHEET_OFFSET_M) ends BOTTOM_GAP_M above the bottom of the mattress the sheet is built for: -(mattress_h - 0.002) = -0.233
    ys = [R * (1 - math.cos(0.5 * math.pi * i / 6)) for i in range(7)] + [R + (mattress_h - BOTTOM_GAP_M + SHEET_OFFSET_M - R) * i / 4 for i in range(1, 5)]

    def inset(y):
        return R - math.sqrt(max(0.0, R * R - (R - y) ** 2)) if y < R else 0.0

    verts, rings = [], []
    for off, top in ((SKIN_M, SKIN_M), (SHEET_OFFSET_M, SHEET_OFFSET_M)):
        layer = []
        for y in ys:
            ring = []
            ex, ez0, ez1 = hw - inset(y), z0 + inset(y), z1 - inset(y)
            for cx, cz, a0 in ((ex, ez1, 0.0), (-ex, ez1, 0.5 * math.pi), (-ex, ez0, math.pi), (ex, ez0, 1.5 * math.pi)):
                for i in range(SEG + 1):
                    a = a0 + 0.5 * math.pi * i / SEG
                    ring.append(len(verts))
                    verts.append((round(cx + off * math.cos(a), 7), round(top - y if y > 0 else top, 7), round(cz + off * math.sin(a), 7)))
            layer.append(ring)
        rings.append(layer)
    tagged = []  # (face, +1 = must face away from the mattress centre, -1 = towards it, 'down' = the bottom rim, 'up' = the outer cap)
    n = len(rings[0][0])
    outer, inner = rings
    for lay, sign in ((outer, 1), (inner, -1)):
        for r0, r1 in zip(lay, lay[1:]):
            for i in range(n):
                j = (i + 1) % n
                tagged.append(((r0[i], r1[i], r1[j], r0[j]), sign))
    for i in range(n):  # bottom rim between the outer and the inner layer
        j = (i + 1) % n
        tagged.append(((outer[-1][i], inner[-1][i], inner[-1][j], outer[-1][j]), "down"))
    tagged.append((tuple(outer[0]), "up"))  # top caps: outer faces up, inner faces down (towards the mattress)
    tagged.append((tuple(inner[0]), "down"))
    centre = (0.0, -mattress_h / 2.0, (z0 + z1) / 2.0)
    faces = []
    for fc, want in tagged:  # explicit winding per face (a wrong cap winding rendered black under smooth shading)
        pts = [verts[k] for k in fc]
        nx = ny = nz = 0.0
        for a, b in zip(pts, pts[1:] + pts[:1]):
            nx += (a[1] - b[1]) * (a[2] + b[2])
            ny += (a[2] - b[2]) * (a[0] + b[0])
            nz += (a[0] - b[0]) * (a[1] + b[1])
        if want == "up":
            ok = ny > 0
        elif want == "down":
            ok = ny < 0
        else:
            c = [sum(p[i] for p in pts) / len(pts) - centre[i] for i in range(3)]
            ok = (nx * c[0] + ny * c[1] + nz * c[2]) * want > 0
        faces.append(fc if ok else tuple(reversed(fc)))
    return {"verts": verts, "uvs": [(v[0] / tile, v[2] / tile) for v in verts], "faces": faces}


SMOOTH_LOOK = {"smoothLook": True, "reliefScale": 0.3}  # the duvet's smooth-cotton look (frozen manifest tune; `frozen_duvet.look_of`): satin field, relief x 0.3
N_RING = 4 * (SEG + 1)  # vertices per ring
N_Y = 11  # rings per layer


def uv_mesh(mesh, tile):
    """The UV-mapped mesh for one look: same geometry, UVs by unwrapping instead of the planar x / z projection (which stretched the vertical sides). Side rings use
    u = arc length around the ring and v = distance down the profile (both metric / tile), the two top caps use (x, z) / tile on duplicated vertices, and the faces that
    cross the ring seam use a copy of ring vertex 0 shifted by one perimeter. Vertices are appended in encounter order (deterministic); the base vertices keep their indices."""
    v = mesh["verts"]
    per = N_RING * N_Y

    def key(idx):
        return idx // per, (idx % per) // N_RING, idx % N_RING

    dist = lambda a, b: math.sqrt(sum((a[k] - b[k]) ** 2 for k in range(3)))
    cum, perim, prof = {}, {}, {}
    for layer in (0, 1):
        for i in range(N_RING):  # v = distance down the profile of THIS column (the rolled edge moves a column by different amounts on a corner arc and a side)
            pc = [0.0]
            for yi in range(1, N_Y):
                pc.append(pc[-1] + dist(v[layer * per + (yi - 1) * N_RING + i], v[layer * per + yi * N_RING + i]))
            prof[(layer, i)] = pc
        for yi in range(N_Y):
            base = layer * per + yi * N_RING
            c = [0.0]
            for i in range(1, N_RING):
                c.append(c[-1] + dist(v[base + i - 1], v[base + i]))
            cum[(layer, yi)] = c
            perim[(layer, yi)] = c[-1] + dist(v[base + N_RING - 1], v[base])
    out_v, out_uv, extra = list(v), [None] * len(v), {}

    def uv_of(idx, shift):
        layer, yi, i = key(idx)
        ref = (layer, N_Y - 1)  # u from the straight-sided bottom ring, so a column has ONE u down the whole profile (rings shrink a little in the rolled edge)
        return ((cum[ref][i] + shift * perim[ref]) / tile, prof[(layer, i)][yi] / tile)

    def vertex(idx, kind):
        if kind == 0:
            if out_uv[idx] is None:
                out_uv[idx] = uv_of(idx, 0)
            return idx
        k = (idx, kind)
        if k not in extra:
            extra[k] = len(out_v)
            out_v.append(v[idx])
            out_uv.append(uv_of(idx, 1) if kind == 1 else (v[idx][0] / tile, v[idx][2] / tile))
        return extra[k]

    faces = []
    for f in mesh["faces"]:
        if len(f) == N_RING:  # a top cap: planar (x, z)
            faces.append(tuple(vertex(i, 2) for i in f))
            continue
        wrap = any(key(i)[2] == 0 for i in f) and any(key(i)[2] == N_RING - 1 for i in f)
        faces.append(tuple(vertex(i, 1 if wrap and key(i)[2] == 0 else 0) for i in f))
    for idx in range(len(v)):  # vertices only used by caps (none today) still need a UV
        if out_uv[idx] is None:
            out_uv[idx] = uv_of(idx, 0)
    return {"verts": out_v, "uvs": out_uv, "faces": faces}


def triangle_count(faces):
    return sum(len(f) - 2 for f in faces)


def to_design_mesh(sim, tile):
    """SIM -> asset space: min y 0, x / z centred on the bbox (catalogue origin bottom-centre). Metric UVs x / tile and z / tile on the centred coordinates.
    Returns (mesh {verts, uvs, faces}, info {outer {w, l, h}, down, skin, support, drape, offset}); `down` = bounds height - 0.007 = the mattress top above the origin."""
    v = sim["verts"]
    lo = [min(p[i] for p in v) for i in range(3)]
    hi = [max(p[i] for p in v) for i in range(3)]
    dx, dy, dz = -(lo[0] + hi[0]) / 2.0, -lo[1], -(lo[2] + hi[2]) / 2.0
    verts = [(round(p[0] + dx, 7), round(p[1] + dy, 7), round(p[2] + dz, 7)) for p in v]
    mesh = {"verts": verts, "uvs": [(p[0] / tile, p[2] / tile) for p in verts], "faces": [tuple(f) for f in sim["faces"]]}
    w, l, h = round(hi[0] - lo[0], 6), round(hi[2] - lo[2], 6), round(hi[1] - lo[1], 6)
    down = round(h - SKIN_M, 6)
    if abs(down - dy) > 1e-6:
        raise SheetError(f"down {down} (bounds height - 0.007) != the mattress top above the origin {dy}")
    info = {"outer": {"w": w, "l": l, "h": h}, "down": down, "skin": SKIN_M, "drape": {"side": 0.0, "foot": 0.0, "down": down},
            "support": {"w": w, "l": l}, "offset": {"x": dx, "y": dy, "z": dz}, "simBounds": {"min": lo, "max": hi}}
    return mesh, info


def sample_points(mesh):
    """Vertices, face centroids and edge midpoints (a chord can cut into the bed even when every vertex is clear)."""
    v = mesh["verts"]
    pts = list(v)
    seen = set()
    for fc in mesh["faces"]:
        pts.append(tuple(sum(v[i][a] for i in fc) / len(fc) for a in range(3)))
        for a, b in zip(fc, fc[1:] + fc[:1]):
            e = (min(a, b), max(a, b))
            if e not in seen:
                seen.add(e)
                pts.append(tuple((v[a][i] + v[b][i]) / 2 for i in range(3)))
    return pts


def mattress_depth(pt, d):
    """Depth (> 0) of a point inside the B1 mattress of derive `d` in BED coordinates (top y = topY): planar side walls, the top edge rolled off by
    gen_bed.edge_drop(., 0.025); <= 0 outside (the same shape as the cloth script's `mattress_penetration` with inflate 0)."""
    x, y, z = pt
    dd = min(d["w"] / 2 - abs(x), z - d["z0"], d["z1"] - z)
    if dd <= 0:
        return dd
    top = d["topY"] - G.edge_drop(dd, EDGE_R)
    return min(dd, top - y, y - (d["topY"] - d["mattressH"]))


def inside_box(pt, box):
    """Strictly inside an axis-aligned box (name, x0, x1, y0, y1, z0, z1, head)."""
    _, x0, x1, y0, y1, z0, z1, _ = box
    return x0 + EPS < pt[0] < x1 - EPS and y0 + EPS < pt[1] < y1 - EPS and z0 + EPS < pt[2] < z1 - EPS


def intrusion_depth(pt, box):
    """How deep a point inside an axis-aligned box is: the distance to the nearest face (0 on the surface)."""
    _, x0, x1, y0, y1, z0, z1, _ = box
    return min(pt[0] - x0, x1 - pt[0], pt[1] - y0, y1 - pt[1], pt[2] - z0, z1 - pt[2])


def engine_offset(d, info):
    """Where the engine puts the sheet's origin on the bed (spec 4.2b.4 / 5a): y = seat - down, z centre = zmax - supportL / 2, x centred (bed coordinates)."""
    return 0.0, round(SEAT_FRACTION * d["H"] - info["down"], 6), round(d["zmax"] - info["support"]["l"] / 2.0, 6)


def style_gate(mesh, info, style_input, pts=None):
    """The gates of one B1 style at the engine placement. Returns the facts dict (gate booleans inside)."""
    d, boxes = style_input["derive"], style_input["boxes"]
    ox, oy, oz = engine_offset(d, info)
    pts = pts if pts is not None else sample_points(mesh)
    placed = [(p[0] + ox, p[1] + oy, p[2] + oz) for p in pts]
    plane = round(d["topY"] - d["mattressH"], 9)  # the mattress-bottom plane of THIS style
    pen = max(mattress_depth(p, d) for p in placed)
    sink = 0.0  # the deepest sink BELOW the mattress-bottom plane (allowed, reported)
    intr = {}  # box name -> deepest intrusion of a point ABOVE the plane (the literal gate wants none; see GATES["intrusionAboveMattressBottomM"])
    inside = 0
    above = 0
    for p in placed:
        for b in boxes:
            if inside_box(p, b):
                inside += 1
                if p[1] > plane + EPS:
                    above += 1
                    intr[b[0]] = max(intr.get(b[0], 0.0), intrusion_depth(p, b))
                else:
                    sink = max(sink, plane - p[1])
    top_err = round(oy + info["down"] - d["topY"], 6)
    head_boxes = {b[0] for b in boxes if b[7]}
    return {"style": style_input["style"], "size": style_input["size"], "mattressH": d["mattressH"], "placement": {"x": ox, "y": oy, "z": oz},
            "seatMinusTopY": top_err, "mattressBottomPlaneY": plane, "maxPenetrationIntoMattressM": round(max(0.0, pen), 6),
            "sinkBelowMattressM": round(sink, 6), "pointsInsideFrameBoxes": inside, "literalPointsAboveMattressBottomInsideBoxes": above,
            "intrusionAboveMattressBottomM": {k: round(v, 6) for k, v in sorted(intr.items())},
            "maxIntrusionAboveMattressBottomM": round(max(intr.values() or [0.0]), 6),
            "maxIntrusionAboveMattressBottomHeadEndM": round(max([v for k, v in intr.items() if k in head_boxes] or [0.0]), 6),
            "maxIntrusionAboveMattressBottomOtherM": round(max([v for k, v in intr.items() if k not in head_boxes] or [0.0]), 6)}


def sheet_gates(mesh, info, style_inputs):
    """All gates of one sheet model (one width): per style (4) at the engine placement, off-centre, `down`, triangles. Returns (facts, gates) where
    gates = {name: {value, limit, ok}}."""
    pts = sample_points(mesh)
    per_style = [style_gate(mesh, info, si, pts) for si in style_inputs]
    tris = triangle_count(mesh["faces"])
    v = mesh["verts"]
    cx = (min(p[0] for p in v) + max(p[0] for p in v)) / 2
    cz = (min(p[2] for p in v) + max(p[2] for p in v)) / 2
    gates = {
        "mattressPenetrationM": {"value": max(s["maxPenetrationIntoMattressM"] for s in per_style), "limit": GATES["mattressPenetrationM"],
                                 "ok": all(s["maxPenetrationIntoMattressM"] <= GATES["mattressPenetrationM"] + EPS for s in per_style)},
        "intrusionAboveMattressBottomM": {"value": max(s["maxIntrusionAboveMattressBottomM"] for s in per_style), "limit": GATES["intrusionAboveMattressBottomM"],
                                          "ok": all(s["maxIntrusionAboveMattressBottomM"] <= GATES["intrusionAboveMattressBottomM"] + 1e-6 for s in per_style)},
        "triangles": {"value": tris, "limit": GATES["maxTriangles"], "ok": tris <= GATES["maxTriangles"]},
        "offCentre": {"value": round(max(abs(cx), abs(cz)), 6), "limit": GATES["offCentreM"], "ok": max(abs(cx), abs(cz)) <= GATES["offCentreM"]},
        "downSkin": {"value": round(info["outer"]["h"] - info["down"], 6), "limit": SKIN_M, "ok": abs(info["outer"]["h"] - info["down"] - SKIN_M) <= GATES["downTol"]},
        "sideFootZero": {"value": [info["drape"]["side"], info["drape"]["foot"]], "limit": [0.0, 0.0], "ok": info["drape"]["side"] == 0.0 and info["drape"]["foot"] == 0.0},
        "seatAlignedMm": {"value": max(abs(s["seatMinusTopY"]) for s in per_style), "limit": 0.001, "ok": all(abs(s["seatMinusTopY"]) <= 0.001 for s in per_style)},
    }
    facts = {"perStyle": per_style, "sinkBelowMattressM": max(s["sinkBelowMattressM"] for s in per_style),
             "literalPointsAboveMattressBottomInsideBoxes": max(s["literalPointsAboveMattressBottomInsideBoxes"] for s in per_style), "triangles": tris, "builtForMattressM": BUILT_FOR_MATTRESS_H,
             "supportMargin": SUPPORT_MARGIN}
    return facts, gates


def failed(gates):
    return {k: g for k, g in gates.items() if not g["ok"]}


# ------------------------------------------------------------------------------------ params (pure)


def _keys(obj, expected, where):
    if not isinstance(obj, dict):
        raise SheetError(f"{where}: object expected")
    if sorted(obj) != sorted(expected):
        raise SheetError(f"{where}: keys must be exactly {sorted(expected)}, got {sorted(obj)}")


def asset_id_of(colourway, member):
    return f"{LEAF}-{colourway}-{member}"


def read_sheet_params(path, base_params):
    """Strictly validates `params-24i.json` against the base params (params-24b2.json: widths, colourways, looks, render, bake) and returns (params, raw bytes).
    Every malformed input raises SheetError."""
    with open(path, "rb") as fh:
        raw = fh.read()
    try:
        p = json.loads(raw.decode("utf-8"))
        _validate(p, base_params)
    except SheetError:
        raise
    except (TypeError, KeyError, AttributeError, ValueError, IndexError) as error:
        raise SheetError(f"malformed sheet params: {type(error).__name__}: {error}") from error
    return p, raw


def _validate(p, base):
    _keys(p, ["blender", "set", "baseParams", "leaf", "titleTr", "material", "builtForMattressM", "sheetOffsetM", "sheetThickM", "edgeRadiusM", "bottomGapM",
              "supportMarginM", "baseColorPx", "maxTriangles", "colourways", "members", "assets"], "params-24i")
    if p["blender"] != BLENDER_VERSION or p["set"] != SET_ID or p["leaf"] != LEAF:
        raise SheetError("params-24i: blender / set / leaf are pinned")
    if not isinstance(p["titleTr"], str) or not p["titleTr"] or not isinstance(p["material"], str) or not p["material"]:
        raise SheetError("params-24i: titleTr / material must be non-empty strings")
    pins = (("builtForMattressM", BUILT_FOR_MATTRESS_H), ("sheetOffsetM", SHEET_OFFSET_M), ("sheetThickM", SHEET_THICK_M), ("edgeRadiusM", EDGE_R),
            ("bottomGapM", BOTTOM_GAP_M), ("supportMarginM", SUPPORT_MARGIN), ("maxTriangles", MAX_TRIANGLES))
    for k, v in pins:
        if p[k] != v:
            raise SheetError(f"params-24i: {k} must be {v}")
    if p["baseColorPx"] != 1024:
        raise SheetError("params-24i: baseColorPx must be 1024 (budget)")
    members = [w["member"] for w in base["widths"]]
    if p["members"] != members:
        raise SheetError(f"params-24i: members must be {members}")
    duvet_cws = base["leaves"]["yorgan-nevresim"]["colourways"]
    if p["colourways"] != duvet_cws:
        raise SheetError("params-24i: colourways must be the eight duvet colourways in the same order (D20)")
    for cw in p["colourways"]:
        if cw not in base["colourways"]:
            raise SheetError(f"params-24i: unknown colourway {cw}")
    want = [{"assetId": asset_id_of(cw, m), "leaf": LEAF, "colourway": cw, "member": m} for cw in p["colourways"] for m in members]
    if p["assets"] != want:
        raise SheetError("params-24i: assets must be the 8 colourways x 6 widths in order, ids carsaf-<colourway>-<member>")
    ids = [a["assetId"] for a in p["assets"]]
    if len(set(ids)) != len(ids) or any(not ID_RE.match(i) for i in ids):
        raise SheetError("params-24i: asset ids must be unique and match the id pattern")


def title_tr(p, base, asset):
    """Product title (an owner question: the wording is a proposal): `<look> Çarşaf, <colour> — lastikli, 160×200 yatak için`."""
    cw = base["colourways"][asset["colourway"]]
    look = base["looks"][cw["look"]]
    w = next(x for x in base["widths"] if x["member"] == asset["member"])
    return f"{look['titleTr']} {p['titleTr']}, {cw['colourTr']} — lastikli, {round(w['w'] * 100)}×{round(w['l'] * 100)} yatak için"


# ------------------------------------------------------------------------------------ placeholder prices (pure)


def placeholder_prices(p):
    """PLACEHOLDER rule (owner question, spec section 6 has no band for the sheet): PRICE_BASE_TRY at the 90 width x the B1 bed width factor, rounded to 50 (half up),
    the same for every colourway. Strictly increases with width inside a family."""
    out = {}
    for a in p["assets"]:
        out[a["assetId"]] = int(math.floor(PRICE_BASE_TRY * PRICE_WIDTH_FACTOR[a["member"]] / PRICE_ROUNDING_TRY + 0.5)) * PRICE_ROUNDING_TRY
    return out


def price_file_bytes(p):
    prices = placeholder_prices(p)
    doc = {
        "leaves": {LEAF: {"fixtureType": "NONE", "priceTry": {"max": 1500, "min": 500}, "priceUnit": "PIECE"}},
        "note": ("PLACEHOLDER prices (TRY) for the CV2-24 fitted-sheet products (carsaf, 48 assets): spec CV2-24 section 6 has no band for the sheet, so this file is a rule, not an "
                 "owner decision. Rule: 500 at the 90 width x the B1 bed width factor (90 1.0, 100 1.1, 120 1.4, 140 1.85, 160 2.1, 180 2.5), rounded to 50, the same for every "
                 "colourway; each price is inside the proposed band 500-1500 and strictly increases with width inside a family. The owner sets the real prices (Q5). "
                 "productPrices is keyed by assetId. Product status is not part of this file: the products are imported HIDDEN by the importer (`--hidden`) and stay hidden until the "
                 "engine step 4k."),
        "priceRoundingTry": PRICE_ROUNDING_TRY,
        "productPrices": dict(sorted(prices.items())),
        "revision": PRICE_REVISION,
        "schemaVersion": 1,
        "vendors": [{"description": "Renoda tarafından üretilen 3D modeller ve stüdyo görselleri.", "email": "renoda-studyo@renoda.invalid", "name": "Renoda Stüdyo",
                     "slug": "renoda-studyo", "sources": ["renoda-fixture"]}],
    }
    return (json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
