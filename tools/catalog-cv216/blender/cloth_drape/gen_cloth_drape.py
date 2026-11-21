"""CV2-24 B4e PROTOTYPE: a Blender cloth-simulated drape for the duvet / bedspread (replaces the swept skirt of gen_bedding.py rev 13 if approved).

Not a production generator yet: no receipts are frozen, nothing here is imported by gen_bedding.py, and the existing B2 outputs and tests are untouched.
Plan, parameters tried, determinism evidence and the contract changes: docs/tasks/catalog/CV2-24-cloth-drape-plan.md.

What it does, per (leaf, mattress width) - the geometry does not depend on the colourway, so 12 simulations cover the 72 draped assets:

1. a grid plane of the REAL retail size (bedding-sizes-v1.json, or a coverage-minimum size with --size-mode cover), head edge at the mattress head end z0, lying
   `startGap` above the mattress top, centred in x; the plane's own metric UVs (x / tile, z / tile) are kept through the simulation (topology never changes);
2. Blender cloth physics, headless, factory startup: colliders are the CONSERVATIVE ENVELOPE of the four B1 bed styles of that width, aligned at the mattress
   top (the rest plane) and the foot edge, exactly as the engine places a drape guest: a flat-topped rounded mattress box (the quilted B1 mattress only removes
   material below that envelope) of the deepest mattress, plus every `gen_bedding.frame_boxes` box of all four styles (the pure mirror of gen_bed.build_bed
   that the B2 Blender test checks against the real builder) and the highest floor; the inner top is pinned (mass vertex group) so the top stays flat and the
   sheet cannot slide; small seeded perturbations of the overhang break the symmetry; fixed frames, quality, collision quality, one thread;
3. the settled frame is read through the depsgraph (`new_from_object`), mapped to glTF design space, translated so min y = 0 and x / z are centred on the
   bbox; `down` = mattress top above the origin; receipts-like facts: per-side real drops, hem heights against the mattress bottom, clearance to every
   frame box of all four styles, the engine placement error, triangles;
4. export through gen_bedding.export_model (same sheen material, baked textures, patch_glb), hashing the evaluated vertex buffer and the GLB bytes;
5. optional renders on the real B1 bed (gen_bed.build_bed), optionally with pillows lying on the cloth (not simulated).

Run (local, Blender 5.2.2 dry run; the server uses the pinned renoda/blender:4.2.3 image with the same arguments minus --allow-other-blender):

    blender -b --factory-startup -t 1 -P cloth_drape/gen_cloth_drape.py -- --leaf yorgan-nevresim --member 160 --out /tmp/x --runs 2 --allow-other-blender
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PARENT = os.path.dirname(HERE)
sys.path.insert(0, PARENT)
import gen_bedding as GB  # noqa: E402
import gen_common as C  # noqa: E402
import gen_bed as G  # noqa: E402
import gen_textile as T  # noqa: E402

BLENDER_PINNED = "4.2.3"
MATTRESS_EDGE_R = 0.025  # params-24b1 geometry.edgeRadiusM (the B1 mattress rolled top edge)
FLOOR_CLEARANCE = 0.02  # DRAPE_FLOOR_CLEARANCE of the engine
GATES = {"coverageMarginM": 0.05, "frameClearanceM": 0.005, "maxTriangles": 20000, "hemOutsideFrameM": 0.05, "printThroughDeg": 20.0}
STYLES = ("baza-kapitone", "ahsap-karyola", "metal-karyola", "dosemeli-cerceve")
# tuned defaults (the table in the plan doc lists what was tried); per leaf, overridable with --tune '{"key": value}'
TUNE = {}  # the active tune (read by export_glb for the look override)
# keys every leaf has (the rev 15 tent and the rev 2 pressure knobs); a leaf's DEFAULTS entry overrides them
COMMON = {"collider": "bed", "solidifyOffset": 1.0, "tentLoftM": 0.03, "tentShoulderR": 0.06, "tentHemDropM": 0.30, "tentOutM": 0.15, "tentOutFootM": 0.04, "tentCornerR": 0.05,
          "tentDepthM": 0.62, "hemExtraM": 0.0, "pressure": 0.0, "loft0": 0.01, "pressureFactor": 1.0, "targetLoftM": 0.0, "internalMaxM": 0.0,
          "internalStiff": 15.0, "rollM": 0.02, "flatInsetM": 0.15, "exportTop": False, "tentShape": "line", "crownM": 0.0, "crownRampM": 0.35,
          "cornerThinInsetM": 0.02, "cornerThickFactor": 1.0, "rimBevelM": 0.0, "smoothLook": False, "reliefScale": 1.0, "cornerMap": False,
          "headOffsetM": 0.0, "plateauOverSideM": 0.12, "plateauOverFootM": 0.10, "plateauEdgeR": 0.04, "turnDownM": 0.0, "turnDownH": 0.03,
          "fittedSheet": False, "sheetOffsetM": 0.004, "sheetThickM": 0.003, "rimRound": False,
          # rev 17 options (OFF by default; the owner accepted rev 16b on 2026-11-14 and stopped rev 17): uneven plateau foot corners, seeded
          # softening (loft undulation, wavy outline, uneven sag, varying edge-roll thickness) and a folded turn-down band
          "tentFootCornerR": None, "soften": False, "loftWaveM": 0.0, "edgeWaveM": 0.0, "sagM": 0.0, "foldBand": False, "foldRollM": 0.05}
DEFAULTS = {
    # rev 16b duvet (owner's Kreativ screenshots): a thick puffy SLAB on the mattress top: simulated over a wide plateau 12 cm past the frame sides and 10 cm
    # past the foot, so the edge rolls over and droops only a few cm (no skirt); starts 0.55 m after the mattress head end (pillows lie on the fitted sheet),
    # turn-down band at the head, 6 cm shell with a rounded rim, smooth cotton look. Covering the mattress side is the fitted sheet's job (fittedSheet).
    "yorgan-nevresim": {"collider": "tent", "tentShape": "plateau", "gridM": 0.03, "startGap": 0.01, "frames": 150, "quality": 10, "mass": 0.15, "air": 1.5,
                        "tension": 15.0, "compression": 2.0, "shear": 5.0, "bending": 2.0, "bendingDamping": 1.0, "collisionQuality": 4, "distance": 0.004,
                        "colliderOuter": 0.004, "friction": 10.0, "selfCollision": False, "selfDistance": 0.006, "pinInsetM": 0.10, "perturbM": 0.008,
                        "perturbWaveM": 0.30, "perturbRampM": 0.1, "cornerLiftM": 0.02, "cornerRadiusM": 0.10, "cornerMap": True, "tileM": None,
                        "targetTris": 7000, "planarDeg": 0.5, "thicknessM": 0.06, "solidifyOffset": -1.0, "hemExtraM": 0.07, "tentLoftM": 0.075,
                        "plateauOverSideM": 0.12, "plateauOverFootM": 0.10, "plateauEdgeR": 0.04, "tentDepthM": 0.2, "crownM": 0.025, "crownRampM": 0.4,
                        "rimBevelM": 0.0, "rimRound": True, "cornerThickFactor": 0.6, "smoothLook": True, "reliefScale": 0.3, "headOffsetM": 0.55, "turnDownM": 0.28,
                        "turnDownH": 0.035, "fittedSheet": True},
    # step 4m bedspread (owner Q12/Q16, D19): a THIN slab like the duvet, no turn-down, head end after the pillow zone (head offset 0.55, the pillows end at
    # z0 + 0.54), a longer hang (side hem ~0.18 m below the mattress top, corners ~0.28) over a plateau 8 cm past the frame faces, mapped (smooth) foot corners, a 1.2 cm
    # rounded shell, simulated against the fitted-sheet envelope (the plateau sits above the sheet's 7 mm skin; the gates inflate the mattress by the skin)
    "yatak-ortusu": {"collider": "tent", "tentShape": "plateau", "gridM": 0.03, "startGap": 0.008, "frames": 150, "quality": 10, "mass": 0.10, "air": 1.5,
                     "tension": 12.0, "compression": 1.5, "shear": 4.0, "bending": 0.8, "bendingDamping": 1.0, "collisionQuality": 4, "distance": 0.003,
                     "colliderOuter": 0.003, "friction": 10.0, "selfCollision": False, "selfDistance": 0.005, "pinInsetM": 0.10, "perturbM": 0.008,
                     "perturbWaveM": 0.30, "perturbRampM": 0.1, "cornerLiftM": 0.01, "cornerRadiusM": 0.12, "cornerMap": True, "tileM": None,
                     "targetTris": 7000, "planarDeg": 0.5, "thicknessM": 0.012, "solidifyOffset": -1.0, "hemExtraM": 0.20, "tentLoftM": 0.024,
                     "plateauOverSideM": 0.08, "plateauOverFootM": 0.08, "plateauEdgeR": 0.04, "plateauFaceDepthM": 0.36, "crownM": 0.008, "crownRampM": 0.4,
                     "rimBevelM": 0.0, "rimRound": True, "cornerThickFactor": 0.6, "smoothLook": False, "reliefOnlyScale": 0.3, "headOffsetM": 0.55,
                     "turnDownM": 0.0, "fittedSheet": True, "perturbSymmetric": True},
}
# step 4m-c (2026-11-21): per-width tune overrides, merged in `run` after DEFAULTS[leaf] and before --tune (the server bake passes no --tune). Only the 140 bedspread:
# its 4.2.3 bake settled 0.0291 m off-centre with the hem 0.0485 outside the widest frame face at the engine placement (gate 0.05). A plateau 10 cm (not 8 cm) past
# the frame faces gives the hem ~2.5 cm more room. Mac ensembles (seed salts, 0.1 mm start-gap / 2 % perturbation jitters; frozen README, step 4m-c): 8 cm,
# 20 runs: placed hem < 0.05 in 2, |x| > 0.015 in 2; 10 cm, 33 runs: placed hem >= 0.072, |x| > 0.012 in 2, > 0.015 in 1 (the corner folds stay chaotic).
# Every other width and the duvet keep DEFAULTS unchanged (their frozen 4.2.3 bakes stay valid).
MEMBER_DEFAULTS = {
    ("yatak-ortusu", "140"): {"plateauOverSideM": 0.10, "plateauOverFootM": 0.10},
}


# ------------------------------------------------------------------------------------------------ pure part


def load_inputs():
    inputs = GB.read_inputs(os.path.join(PARENT, "params-24b2.json"))
    with open(os.path.join(PARENT, inputs["params"]["bed"]["paramsFile"]), "rb") as fh:
        bed_raw = fh.read()
    bed_params = json.loads(bed_raw.decode("utf-8"))
    G.validate_params(bed_params)
    return inputs, bed_params


def cloth_size(inputs, leaf, member, mode, bed_params, roll=0.02):
    """(Wp, Lp) of the simulated sheet.
    `ideal` (default, owner decision D9): an oversized MODEL sheet whose sides and foot fall about the leaf's idealised drop (duvet 0.30, bedspread 0.38)
    below the top plane: Wp = Wm + 2 (drop + roll), Lp = Lm + 0.008 + drop + roll; `roll` is the length the rolled mattress edge takes. The real retail size
    stays in the product name only.
    `real`: the retail size of bedding-sizes-v1.json (comparison only: shows the sponge on 160 / 180)."""
    s = inputs["sizes"]["leaves"][leaf]["sizes"][member]
    if mode == "real":
        return s["wCm"] / 100.0, s["lCm"] / 100.0
    wd = GB.width_of(inputs["params"], member)
    drop = inputs["params"]["leaves"][leaf]["dropM"]
    return round(wd["w"] + 2 * (drop + roll), 4), round(wd["l"] + GB.FOOT_GAP + drop + roll, 4)


def envelope(inputs, bed_params, member):
    """The collider envelope of one width in SIM space (design axes, mattress top at y = 0): the mattress box, every frame box of the four styles shifted by
    -topY, the highest floor. Also returns the per-style derive() for the clearance and floor checks."""
    size = GB.width_of(inputs["params"], member)["bedSize"]
    ds = {st: G.derive(bed_params, st, size) for st in STYLES}
    z0s = {round(d["z0"], 6) for d in ds.values()}
    z1s = {round(d["z1"], 6) for d in ds.values()}
    zmaxs = {round(d["zmax"], 6) for d in ds.values()}
    if len(z0s) != 1 or len(z1s) != 1 or len(zmaxs) != 1:
        raise SystemExit("cloth_drape: the four styles do not share the mattress z range / foot edge (headT / footGap changed?)")
    d0 = ds[STYLES[0]]
    mh = max(d["mattressH"] for d in ds.values())
    boxes = []
    for st, d in ds.items():
        for b in GB.frame_boxes(bed_params, st, size):
            name, x0, x1, y0, y1, bz0, bz1, head = b
            boxes.append((f"{st}:{name}", x0, x1, y0 - d["topY"], y1 - d["topY"], bz0, bz1, head))
    floor = -min(d["topY"] for d in ds.values())
    return {"w": d0["w"], "l": d0["l"], "z0": d0["z0"], "z1": d0["z1"], "zmax": d0["zmax"], "mattressH": mh, "boxes": boxes, "floor": floor, "derive": ds,
            "size": size, "hxMax": max(d["outerW"] for d in ds.values()) / 2.0, "zMin": min(d["zmin"] for d in ds.values())}


def _tent_side(r, yh, oh):
    """One tent side: shoulder arc radius r leaving the plateau horizontally, then a straight slope reaching offset oh at depth yh. Returns (theta1, k, y1)."""
    def f(th):
        y1 = r * (1 - math.cos(th))
        return r * math.sin(th) + (yh - y1) / math.tan(th) - oh

    lo, hi = 1e-3, math.pi / 2 - 1e-6
    for _ in range(80):  # f decreases in theta
        mid = (lo + hi) / 2
        if f(mid) > 0:
            lo = mid
        else:
            hi = mid
    th1 = (lo + hi) / 2
    return th1, 1 / math.tan(th1), r * (1 - math.cos(th1))


def _tent_offset(y, r, th1, k, y1):
    if y <= y1:
        return r * math.sin(math.acos(max(-1.0, min(1.0, 1 - y / r))))
    return r * math.sin(th1) + k * (y - y1)


def tent_profile(env, tune):
    """rev 15 TENT collider profile (pure). The cloth never touches the real bed: it rests on a smooth invisible tent whose plateau is the mattress top
    raised by `tentLoftM` (the duvet's loft), whose shoulder is a circular arc of radius `tentShoulderR` leaving the plateau horizontally, and whose sides
    then run straight outward-and-down so that at the hem depth (`tentHemDropM` below the MATTRESS top) they are `tentOutM` (long sides) / `tentOutFootM`
    (foot) outside the widest frame face. Returns {samples [(Y below the tent top, side offset, foot offset)], per-side slope numbers, arc lengths, loft}."""
    r, loft = tune["tentShoulderR"], tune["tentLoftM"]
    yh = tune["tentHemDropM"] + loft
    sides = {"side": (env["hxMax"] - env["w"] / 2.0) + tune["tentOutM"], "foot": (env["zmax"] - env["z1"]) + tune["tentOutFootM"]}
    if tune["tentShape"] == "plateau":
        # rev 16 SLAB: a wide flat plateau at the duvet's top-of-loft height, reaching `plateauOverSideM` beyond the widest frame face on the long sides and
        # `plateauOverFootM` beyond the foot face, with a rounded edge of radius `plateauEdgeR`, then a short vertical face; the sheet is only slightly larger
        # than the plateau, so the edge rolls over and droops a few cm (no skirt)
        re = tune["plateauEdgeR"]
        side0 = (env["hxMax"] - env["w"] / 2.0) + tune["plateauOverSideM"] - re
        foot0 = (env["zmax"] - env["z1"]) + tune["plateauOverFootM"] - re
        face = tune.get("plateauFaceDepthM")  # rev 4m: a deeper vertical face for the bedspread's longer hang (None = the duvet's 0.15 m, unchanged)
        n_face = 5 if face is None else max(1, int(math.ceil(face / 0.03 - 1e-9)))
        ys = sorted({round(re * (1 - math.cos(0.5 * math.pi * i / 10)), 7) for i in range(11)} | {round(re + 0.03 * i, 7) for i in range(1, n_face + 1)})

        def arc(y):
            return re * math.sin(math.acos(max(-1.0, min(1.0, 1 - y / re)))) if y < re else re

        samples = [(y, round(side0 + arc(y), 7), round(foot0 + arc(y), 7)) for y in ys]
        out = {"samples": samples, "loft": loft, "shape": "plateau"}
        for name, base in (("side", side0), ("foot", foot0)):
            out[name] = {"plateauOffset": round(base, 6), "edgeR": re, "arcToHem": round(base + 0.5 * math.pi * re, 6), "offsetAtHem": round(base + re, 6)}
        return out
    if tune["tentShape"] == "ellipse":
        # rev 16: a convex BELLY: a quarter ellipse per side, leaving the plateau horizontally (the shoulder) and arriving at the hem depth vertically, with
        # semi-axes (offset at the hem, hem depth); below the hem depth the tent goes straight down
        ts = [0.5 * math.pi * i / 24 for i in range(25)]
        samples, ys = [], sorted({round(yh * (1 - math.cos(t)), 7) for t in ts} | {round(yh + 0.04 * i, 7) for i in range(1, 40) if yh + 0.04 * i <= tune["tentDepthM"]})

        def ell(y, a):
            if y >= yh:
                return a
            return a * math.sqrt(max(0.0, 1 - (1 - y / yh) ** 2))

        samples = [(y, round(ell(y, sides["side"]), 7), round(ell(y, sides["foot"]), 7)) for y in ys]
        out = {"samples": samples, "loft": loft, "shape": "ellipse"}
        for name, a in sides.items():
            pts = [(a * math.sin(t), yh * (1 - math.cos(t))) for t in [0.5 * math.pi * i / 400 for i in range(401)]]
            arc = sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
            out[name] = {"chordFromHorizontalDeg": round(math.degrees(math.atan2(yh, a)), 2), "arcToHem": round(arc, 6), "offsetAtHem": round(a, 6),
                         "shoulderRadiusM": round(a * a / yh, 4)}
        return out
    par = {k: _tent_side(r, yh, oh) for k, oh in sides.items()}
    ys = set()
    for th1, k, y1 in par.values():
        ys.update(round(r * (1 - math.cos(th1 * i / 8)), 7) for i in range(9))
    y = 0.0
    while y < tune["tentDepthM"]:
        y = min(y + 0.04, tune["tentDepthM"])
        ys.add(round(y, 7))
    samples = [(yy, round(_tent_offset(yy, r, *par["side"]), 7), round(_tent_offset(yy, r, *par["foot"]), 7)) for yy in sorted(ys)]
    out = {"samples": samples, "loft": loft}
    for name, (th1, k, y1) in par.items():
        out[name] = {"slopeFromHorizontalDeg": round(math.degrees(math.atan2(1.0, k)), 2), "k": round(k, 5),
                     "arcToHem": round(r * th1 + (yh - y1) * math.sqrt(1 + k * k), 6), "offsetAtHem": round(sides[name], 6)}
    return out


def turn_down_band(env, tune, pp_verts, seed):
    """rev 16: the head turn-down as its own soft slab (gen_bedding.slab_mesh) lying on the duvet top from the duvet's head edge, `turnDownM` long,
    `turnDownH` thick, as wide as the duvet's flat top plus half the rolled edge. Returns a pure mesh in SIM space."""
    tp = tent_profile(env, tune)
    hw = env["w"] / 2.0
    zs = env["z0"] + tune["headOffsetM"]
    region = [v[1] for v in pp_verts if zs <= v[2] <= zs + tune["turnDownM"] and abs(v[0]) < hw - 0.05]
    ytop = max(region) if region else tune["tentLoftM"]
    w = 2 * (hw + tp["side"]["plateauOffset"]) - 0.04  # inside the rolled edge: the fold sits on the flat top
    spec = {"w": round(w, 6), "l": tune["turnDownM"], "h": tune["turnDownH"], "rx": 0.03, "rz": 0.03, "step": 0.03, "ripple": 0.0015,
            "pattern": {"kind": "none"}, "grooves": [], "tile": tune["tileM"]}
    m = GB.slab_mesh(spec, seed)
    return GB.translated(m, 0.0, ytop - 0.006, zs + tune["turnDownM"] / 2.0)


def fitted_sheet(env, mattress_h, tune):
    """rev 16 FITTED SHEET (çarşaf), procedural: a thin closed shell hugging the mattress envelope `sheetOffsetM` outside it, over the top (following the
    rolled top edge, r 0.025) and down the sides to 2 mm above the mattress bottom (= the base top on B1); corners round with the offset. SIM space (mattress
    top y = 0). Returns {verts, uvs, faces}."""
    hw, z0, z1 = env["w"] / 2.0, env["z0"], env["z1"]
    R = MATTRESS_EDGE_R
    seg = 6
    ys = [R * (1 - math.cos(0.5 * math.pi * i / 6)) for i in range(7)] + [R + (mattress_h - 0.002 - R) * i / 4 for i in range(1, 5)]

    def inset(y):
        return R - math.sqrt(max(0.0, R * R - (R - y) ** 2)) if y < R else 0.0

    verts, rings = [], []
    for off, top in ((tune["sheetOffsetM"] + tune["sheetThickM"], tune["sheetOffsetM"] + tune["sheetThickM"]), (tune["sheetOffsetM"], tune["sheetOffsetM"])):
        layer = []
        for y in ys:
            ring = []
            ex, ez0, ez1 = hw - inset(y), z0 + inset(y), z1 - inset(y)
            for cx, cz, a0 in ((ex, ez1, 0.0), (-ex, ez1, 0.5 * math.pi), (-ex, ez0, math.pi), (ex, ez0, 1.5 * math.pi)):
                for i in range(seg + 1):
                    a = a0 + 0.5 * math.pi * i / seg
                    ring.append(len(verts))
                    verts.append((round(cx + off * math.cos(a), 7), round(top - y if y > 0 else top, 7), round(cz + off * math.sin(a), 7)))
            layer.append(ring)
        rings.append(layer)
    tagged = []  # (face, +1 = must face away from the mattress centre, -1 = towards it, 'down' = the bottom rim)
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
    return {"verts": verts, "uvs": [(v[0] / tune["tileM"], v[2] / tune["tileM"]) for v in verts], "faces": faces}


def _waves(rnd, n, lam_lo, lam_hi):
    return [(2 * math.pi / rnd.uniform(lam_lo, lam_hi), rnd.uniform(0, 2 * math.pi), rnd.uniform(0.5, 1.0)) for _ in range(n)]


def _wsum(ws, t):
    tot = sum(a for _, _, a in ws)
    return sum(a * math.sin(k * t + ph) for k, ph, a in ws) / tot


def soften(verts, sh, env, tune, seed):
    """rev 17 (pure, seeded): make the settled slab read as a soft filled duvet. On the top: the crown plus a broad low-frequency loft undulation; on the
    free edge (outside the plateau): a seeded in-plane waviness of the outline and an uneven sag along each long side / the foot. Displacements are
    weighted by how far a point lies outside the plateau edge, so the top stays where the cloth rests."""
    rnd = random.Random(seed * 7 + 3)
    hw = env["w"] / 2.0
    tp = tent_profile(env, tune)
    px, pz = hw + tp["side"]["plateauOffset"], env["z1"] + tp["foot"]["plateauOffset"]
    zs = env["z0"] + tune["headOffsetM"]
    loft_w = _waves(rnd, 3, 0.6, 1.1)
    loft_w2 = _waves(rnd, 3, 0.6, 1.1)
    side_w = {sgn: _waves(rnd, 3, 0.35, 0.8) for sgn in (-1, 1)}
    foot_w = _waves(rnd, 3, 0.35, 0.8)
    sag_s = {sgn: _waves(rnd, 2, 0.9, 1.6) for sgn in (-1, 1)}
    sag_f = _waves(rnd, 2, 0.8, 1.4)

    def ramp(dist, r):
        t = min(1.0, max(0.0, dist / r))
        return 0.5 - 0.5 * math.cos(math.pi * t)

    out = []
    for v, (x, z) in zip(verts, sh["xz"]):
        y = v[1]
        vx, vz = v[0], v[2]
        top = ramp(hw - 0.03 - abs(x), tune["crownRampM"]) * ramp(z - zs - 0.03, tune["crownRampM"]) * ramp(env["z1"] - 0.03 - z, tune["crownRampM"])
        y += top * (tune["crownM"] + tune["loftWaveM"] * 0.5 * (_wsum(loft_w, x) + _wsum(loft_w2, z)))
        ex, ez = max(0.0, abs(vx) - px), max(0.0, vz - pz)
        wx, wz = min(1.0, ex / 0.08), min(1.0, ez / 0.08)
        if wx > 0:
            sg = 1 if vx > 0 else -1
            vx += sg * tune["edgeWaveM"] * wx * _wsum(side_w[sg], z)
            y -= tune["sagM"] * wx * (0.5 + 0.5 * _wsum(sag_s[sg], z))
        if wz > 0:
            vz += tune["edgeWaveM"] * wz * _wsum(foot_w, x)
            y -= tune["sagM"] * wz * (0.5 + 0.5 * _wsum(sag_f, x))
        out.append((vx, y, vz))
    return out


def thickness_weights(sh, env, tune, seed):
    """rev 17: per-vertex weights of the solidify thickness group: 1 on the top, a seeded low-frequency 0.35..1 along the free edge (the edge roll varies in
    thickness), 0 in the corner folds."""
    rnd = random.Random(seed * 11 + 5)
    hw = env["w"] / 2.0
    tp = tent_profile(env, tune)
    px, pz = hw + tp["side"]["plateauOffset"], env["z1"] + tp["foot"]["plateauOffset"]
    ws = _waves(rnd, 3, 0.4, 0.9)
    thin = set(sh.get("thin") or [])
    out = []
    for k, (x, z) in enumerate(sh["xz"]):
        if k in thin:
            out.append(0.0)
            continue
        e = max(abs(x) - px + 0.06, z - pz + 0.06, 0.0)
        w = min(1.0, e / 0.08)
        out.append(round(1.0 - w * (0.325 - 0.325 * _wsum(ws, x + z)), 4))
    return out


def fold_band(env, tune, pp_verts, seed):
    """rev 17 TURN-DOWN as a soft folded double layer (pure): a closed band lying on the duvet's actual top surface (height looked up from the final mesh),
    from the duvet head edge `turnDownM` (+- a seeded wavy free edge) towards the foot, as wide as the duvet including its rolled edge; a rounded fold roll
    (`foldRollM` high) along the fold line, `turnDownH` single-layer thickness after it, tapering to a rounded lip at the free edge."""
    rnd = random.Random(seed * 13 + 1)
    hw = env["w"] / 2.0
    tp = tent_profile(env, tune)
    zs = env["z0"] + tune["headOffsetM"]
    half = hw + tp["side"]["plateauOffset"] + 0.8 * tune["plateauEdgeR"]
    cell = 0.03
    bins = {}
    for v in pp_verts:
        key = (round(v[0] / cell), round(v[2] / cell))
        if v[1] > bins.get(key, -9.0):
            bins[key] = v[1]

    def base(x, z):
        ix, iz = round(x / cell), round(z / cell)
        for r in range(0, 4):
            vals = [bins[(ix + a, iz + b)] for a in range(-r, r + 1) for b in range(-r, r + 1) if (ix + a, iz + b) in bins]
            if vals:
                return max(vals)
        return tune["tentLoftM"]

    ws = _waves(rnd, 3, 0.25, 0.7)
    nx = max(8, int(round(2 * half / 0.03)))
    ns = 18
    rf, tb = tune["foldRollM"], tune["turnDownH"]

    def h(t, L):
        s = t * L
        roll = rf * max(0.0, math.cos(min(1.0, s / (2.5 * rf)) * 0.5 * math.pi))  # the fold roll, thickest at the fold line
        lip = math.sqrt(min(1.0, (L - s) / 0.03)) if L > s else 0.0  # rounded free edge
        front = math.sqrt(min(1.0, s / 0.015 + 0.05))  # rounded fold face
        return max(tb * lip, roll) * front + 0.002

    top, bot, uvs, verts = [], [], [], []
    for i in range(nx + 1):
        x = -half + 2 * half * i / nx
        L = tune["turnDownM"] + 0.02 * _wsum(ws, x)
        rowt, rowb = [], []
        for j in range(ns + 1):
            t = (j / ns) ** 1.4  # denser near the fold
            z = zs + t * L
            b = base(x, z)
            rowt.append(len(verts))
            verts.append((round(x, 7), round(b + h(t, L), 7), round(z, 7)))
            uvs.append((x / tune["tileM"], (z - zs) / tune["tileM"]))
            rowb.append(len(verts))
            verts.append((round(x, 7), round(b + 0.001, 7), round(z, 7)))
            uvs.append((x / tune["tileM"], (z - zs) / tune["tileM"]))
        top.append(rowt)
        bot.append(rowb)
    faces = []
    for i in range(nx):
        for j in range(ns):
            faces.append((top[i][j], top[i][j + 1], top[i + 1][j + 1], top[i + 1][j]))
            faces.append((bot[i][j], bot[i + 1][j], bot[i + 1][j + 1], bot[i][j + 1]))
    for i in range(nx):  # fold face (j = 0) and free edge (j = ns)
        faces.append((top[i][0], top[i + 1][0], bot[i + 1][0], bot[i][0]))
        faces.append((top[i][ns], bot[i][ns], bot[i + 1][ns], top[i + 1][ns]))
    for j in range(ns):  # the two ends
        faces.append((top[0][j], bot[0][j], bot[0][j + 1], top[0][j + 1]))
        faces.append((top[nx][j], top[nx][j + 1], bot[nx][j + 1], bot[nx][j]))
    return GB.orient({"verts": verts, "uvs": uvs, "faces": faces})


def tent_sheet_size(env, tune):
    """The sheet that reaches the hem depth along the tent: Wp = W + 2 (arc + hemExtra), Lp = (z1 - z0) + arc + hemExtra."""
    tp = tent_profile(env, tune)
    return (round(env["w"] + 2 * (tp["side"]["arcToHem"] + tune["hemExtraM"]), 4),
            round(env["z1"] - env["z0"] - tune["headOffsetM"] + tp["foot"]["arcToHem"] + tune["hemExtraM"], 4))


def plane_grid(wp, lp, step, z0):
    xs_n = max(2, math.ceil(wp / step - 1e-9))
    zs_n = max(2, math.ceil(lp / step - 1e-9))
    xs = [round(-wp / 2 + wp * i / xs_n, 7) for i in range(xs_n + 1)]
    zs = [round(z0 + lp * j / zs_n, 7) for j in range(zs_n + 1)]
    return xs, zs


def sheet(wp, lp, step, z0, radius, tile, corner_map=False):
    """The flat sheet as a grid of quads with the two foot corners rounded (`radius`, 0 = square): grid nodes outside the rounded rectangle and the faces that
    touch them are dropped. Returns {xz, ij, faces, uvs, head (indices of the head row), hem (boundary indices except the head row)}. Pure."""
    xs, zs = plane_grid(wp, lp, step, z0)
    hx, z1 = wp / 2, z0 + lp

    def inside(x, z):
        if radius <= 0 or corner_map:
            return True
        cx = min(max(x, -hx + radius), hx - radius)
        cz = min(z, z1 - radius)  # only the two FOOT corners are rounded: a rounded head corner lifts the side hem next to the headboard
        return math.hypot(x - cx, z - cz) <= radius + 1e-9

    keep = {}
    xz, ij = [], []
    for i, x in enumerate(xs):
        for j, z in enumerate(zs):
            if inside(x, z):
                keep[(i, j)] = len(xz)
                xz.append((x, z))
                ij.append((i, j))
    faces = []
    for i in range(len(xs) - 1):
        for j in range(len(zs) - 1):
            q = [(i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j)]
            if all(k in keep for k in q):
                faces.append(tuple(keep[k] for k in q))
    if corner_map and radius > 0:
        # rev 16: the corner square is MAPPED onto the quarter disc (square-to-disc, boundary edges of the square fixed) instead of dropping grid nodes:
        # a smooth arc outline, no stair-step hem that crumples at the corner tips
        def mapped(x, z):
            dx, dz = abs(x) - (hx - radius), z - (z1 - radius)
            if dx <= 0 or dz <= 0:
                return x, z
            sc = max(dx, dz) / math.hypot(dx, dz)
            return math.copysign(hx - radius + dx * sc, x), z1 - radius + dz * sc

        xz = [tuple(round(c, 7) for c in mapped(x, z)) for x, z in xz]
    used = sorted({v for fc in faces for v in fc})
    remap = {old: new for new, old in enumerate(used)}
    xz = [xz[k] for k in used]
    ij = [ij[k] for k in used]
    faces = [tuple(remap[v] for v in fc) for fc in faces]
    edges = {}
    for fc in faces:
        for a, b in zip(fc, fc[1:] + fc[:1]):
            e = (min(a, b), max(a, b))
            edges[e] = edges.get(e, 0) + 1
    boundary = sorted({v for e, n in edges.items() if n == 1 for v in e})
    head = [k for k in range(len(xz)) if ij[k][1] == 0]
    hs = set(head)
    return {"xz": xz, "ij": ij, "faces": faces, "uvs": [(x / tile, (z - z0) / tile) for x, z in xz], "head": head, "hem": [k for k in boundary if k not in hs]}


def pillow_sheet(sh):
    """PRESSURE duvet: the sheet as a closed thin pillow. Top layer = the sheet's vertices (indices unchanged, so `hem` / `head` stay valid), bottom layer =
    a copy of every NON-boundary vertex appended after them; the boundary vertices are shared (the seam), the bottom faces are the top faces with the
    bottom indices and reversed winding (outward normals). Returns a new sheet dict with `layer` (0 top or seam, 1 bottom) and `bottomOf` {top: bottom}."""
    boundary = set(sh["hem"]) | set(sh["head"])
    n = len(sh["xz"])
    bottom_of, xz, uvs, layer = {}, list(sh["xz"]), list(sh["uvs"]), [0] * n
    for k in range(n):
        if k not in boundary:
            bottom_of[k] = len(xz)
            xz.append(sh["xz"][k])
            uvs.append(sh["uvs"][k])
            layer.append(1)
    faces = list(sh["faces"]) + [tuple(reversed([bottom_of.get(k, k) for k in fc])) for fc in sh["faces"]]
    out = dict(sh)
    out.update({"xz": xz, "uvs": uvs, "faces": faces, "layer": layer, "bottomOf": bottom_of, "boundary": sorted(boundary), "nTop": n})
    return out


def perturbation(seed, tune, env, x, z):
    """Seeded vertical lift of the overhang only (0 on the mattress top), a few low-frequency waves along the edge + a lift of the free corners, so the drape
    does not fold symmetrically. Pure and deterministic."""
    rnd = random.Random(seed)
    waves = [(rnd.uniform(0.6, 1.4) / tune["perturbWaveM"], rnd.uniform(0, 2 * math.pi), rnd.uniform(0.4, 1.0)) for _ in range(3)]
    hw = env["w"] / 2
    out_x = max(0.0, abs(x) - hw)
    out_z = max(0.0, z - env["z1"])
    out = max(out_x, out_z)
    if out <= 0:
        return 0.0
    sym = tune.get("perturbSymmetric", False)  # rev 4m bedspread: mirror-symmetric in x (the bbox stays centred on the support; off by default)
    along = z if out_x >= out_z else (abs(x) if sym else x)
    s = sum(a * math.sin(2 * math.pi * f * along + ph) for f, ph, a in waves) / 3.0
    corner = 0.0
    if out_x > 0 and out_z > 0:
        corner = tune["cornerLiftM"] * min(1.0, min(out_x, out_z) / 0.15) * rnd.uniform(0.5, 1.0) * (1 if (x > 0 or sym) else 0.6)
    return tune["perturbM"] * s * min(1.0, out / tune["perturbRampM"]) + corner


def box_distance(pt, box):
    return GB.box_distance(pt, box)


def facts_of(verts, env, sh):
    """Measured facts in SIM space (mattress top y = 0), before normalisation: drops per side, hem heights, coverage, clearance."""
    hw = env["w"] / 2
    mb = -env["mattressH"]
    hem = [verts[k] for k in sh["hem"]]
    head = [verts[k] for k in sh["head"]]
    left = [v for v in hem if v[0] < -hw]
    right = [v for v in hem if v[0] > hw]
    foot = [v for v in hem if v[2] > env["z1"] and abs(v[0]) <= hw]

    def stats(row):
        ys = [v[1] for v in row]
        return {"lowest": round(min(ys), 4), "highest": round(max(ys), 4)} if ys else None

    hems = {"left": stats(left), "right": stats(right), "foot": stats(foot)}
    # coverage (owner minimum, D9): EVERY hem vertex except the head row (the two sides incl. their head ends, the foot and the corners) hangs below the bottom
    # of the deepest B1 mattress; the margin is how far the highest hem point is below it
    hem_top = max(v[1] for v in hem)
    where = max(hem, key=lambda v: v[1])
    coverage = {"highestHemY": round(hem_top, 4), "marginBelowMattressM": round(mb - hem_top, 4), "at": [round(c, 3) for c in where], "covered": hem_top < mb}
    # rev 15: how far the hem sits OUTSIDE the outer face of the widest frame (horizontal, 2D distance to the frame footprint x in +-hxMax, z <= zmax;
    # negative = the hem is above / inside the frame footprint)
    hx, zm = env["hxMax"], env["zmax"]

    def outside(v):
        ox, oz = abs(v[0]) - hx, v[2] - zm
        if ox > 0 and oz > 0:
            return math.hypot(ox, oz)
        if ox > 0 or oz > 0:
            return max(ox, oz)
        return max(ox, oz)

    hem_out = [(outside(v), v) for v in hem]
    worst = min(hem_out, key=lambda t: t[0])
    sides_out = {"left": min(outside(v) for v in left), "right": min(outside(v) for v in right), "foot": min(outside(v) for v in foot)}
    hem_frame = {"minM": round(worst[0], 4), "at": [round(c, 3) for c in worst[1]], "perSideMinM": {k: round(v, 4) for k, v in sides_out.items()},
                 "hemHeightBelowFrameTopM": {st: round(-(min(v[1] for v in hem) - (d["baseTop"] - d["topY"])), 4) for st, d in env["derive"].items()}}
    # rev 15: print-through: the largest bend between neighbouring quads of the simulated skirt in the band around the mattress bottom (where the
    # mattress / base step would print), on the straight sides and the foot only (the corners fold on purpose); a control band higher up for comparison
    pts_ = verts

    def qn(fc):
        a, b, c, d4 = (pts_[i] for i in fc[:4]) if len(fc) == 4 else (pts_[fc[0]], pts_[fc[1]], pts_[fc[2]], pts_[fc[2]])
        u = [c[i] - a[i] for i in range(3)]
        w = [d4[i] - b[i] for i in range(3)]
        n = (u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])
        ln = math.sqrt(sum(t * t for t in n)) or 1.0
        return tuple(t / ln for t in n)

    top_faces = sh["faces"][: len(sh["faces"]) // 2] if sh.get("nTop") else sh["faces"]
    cents = [tuple(sum(pts_[i][a] for i in fc) / len(fc) for a in range(3)) for fc in top_faces]

    def straight(cn):
        side = abs(cn[0]) > hw + 0.01 and env["z0"] + 0.15 < cn[2] < env["z1"] - 0.15
        footz = cn[2] > env["z1"] + 0.01 and abs(cn[0]) < hw - 0.15
        return side or footz

    nrm = [qn(fc) for fc in top_faces]
    emap = {}
    for fi, fc in enumerate(top_faces):
        for a, b in zip(fc, fc[1:] + fc[:1]):
            emap.setdefault((min(a, b), max(a, b)), []).append(fi)
    bands = {"mattressBottom": (mb - 0.03, mb + 0.03), "control": (-0.15, -0.09)}
    pt = {}
    for name, (y0, y1) in bands.items():
        best = 0.0
        for fl in emap.values():
            if len(fl) != 2:
                continue
            a, b = fl
            if all(straight(cents[i]) and y0 <= cents[i][1] <= y1 for i in (a, b)):
                dot = max(-1.0, min(1.0, sum(nrm[a][t] * nrm[b][t] for t in range(3))))
                best = max(best, math.degrees(math.acos(dot)))
        pt[name] = round(best, 2)
    ys = [v[1] for v in verts]
    clear = {}
    for st in STYLES:
        bx = [b for b in env["boxes"] if b[0].startswith(st + ":")]
        best, wbox = 1e9, None
        for v in verts:
            if v[1] > -0.02:
                continue
            for b in bx:
                dd = box_distance(v, b)
                if dd < best:
                    best, wbox = dd, b[0]
        clear[st] = {"minM": round(best, 4), "box": wbox}
    # exact penetration into the B1 mattress shape (sharp vertical corners, rolled top edge r 0.025) at the vertices and the edge midpoints of the sheet
    pts = list(verts)
    seen = set()
    for fc in sh["faces"]:
        for a, b in zip(fc, fc[1:] + fc[:1]):
            e = (min(a, b), max(a, b))
            if e not in seen:
                seen.add(e)
                pts.append(tuple((verts[a][i] + verts[b][i]) / 2 for i in range(3)))
    pen = [mattress_penetration(p, env) for p in pts]
    inside = sum(1 for d in pen if d > 0)
    max_pen = max(pen)
    top = [v[1] for v in verts if abs(v[0]) < hw - 0.05 and env["z0"] + 0.05 < v[2] < env["z1"] - 0.05]
    lowest = min(verts, key=lambda v: v[1])
    return {"minY": round(min(ys), 4), "lowestAt": [round(c, 3) for c in lowest], "coverage": coverage, "hemOutsideFrame": hem_frame, "printThroughDeg": pt, "hems": hems, "clearance": clear, "mattressPenetration": {"points": inside, "maxM": round(max(0.0, max_pen), 5), "checked": len(pts)},
            "top": {"min": round(min(top), 4), "max": round(max(top), 4)}, "headRowZ": {"min": round(min(v[2] for v in head), 4), "max": round(max(v[2] for v in head), 4)},
            "realDrop": {"left": round(-min(v[1] for v in left), 4), "right": round(-min(v[1] for v in right), 4), "foot": round(-min(v[1] for v in foot), 4)}}


def mattress_penetration(p, env):
    """Depth (> 0) of a point inside the B1 mattress shape in SIM space (top y = 0): planar side walls, sharp vertical corners, the top edge rolled off by
    gen_bed.edge_drop(d, 0.025); <= 0 outside."""
    x, y, z = p
    inf = env.get("inflate", 0.0)  # rev 16: the fitted sheet's outer surface (mattress + sheet offset + thickness) counts as the mattress
    d = min(env["w"] / 2 + inf - abs(x), z - env["z0"] + inf, env["z1"] + inf - z)
    if d <= 0:
        return d
    top = inf - G.edge_drop(d, MATTRESS_EDGE_R + inf)
    return min(d, top - y, y + env["mattressH"])


def post_checks(pp, env):
    """The same mattress / frame checks on the FINAL (post-processed, decimated) mesh, at its vertices, edge midpoints and face centroids (sim space):
    a decimated chord can cut into the bed even when every simulated vertex is clear."""
    v = pp["verts"]
    pts = list(v)
    seen = set()
    for fc in pp["faces"]:
        pts.append(tuple(sum(v[i][a] for i in fc) / len(fc) for a in range(3)))
        for a, b in zip(fc, fc[1:] + fc[:1]):
            e = (min(a, b), max(a, b))
            if e not in seen:
                seen.add(e)
                pts.append(tuple((v[a][i] + v[b][i]) / 2 for i in range(3)))
    pen = [mattress_penetration(p, env) for p in pts]
    low = [p for p in pts if p[1] <= -0.02]
    clear = min(box_distance(p, b) for p in low for b in env["boxes"]) if low else 1.0
    # self intersections of the final shell (the two layers of the pressure duvet crossing each other read as dark / see-through spots): face pairs
    # that intersect and do not share a vertex
    from mathutils.bvhtree import BVHTree  # noqa: PLC0415
    tree = BVHTree.FromPolygons([tuple(p) for p in v], [list(fc) for fc in pp["faces"]], all_triangles=False, epsilon=0.0)
    fs = [set(fc) for fc in pp["faces"]]
    selfx = sum(1 for a, b in tree.overlap(tree) if a < b and not (fs[a] & fs[b]))
    return {"checked": len(pts), "mattressPoints": sum(1 for d in pen if d > 0), "maxPenetrationM": round(max(0.0, max(pen)), 5), "frameClearanceM": round(clear, 4),
            "selfIntersections": selfx}


def gates_of(facts, info, tris):
    """The production gates on the settled mesh; returns {name: {value, limit, ok}}."""
    g = {
        "coverage": {"value": facts["coverage"]["marginBelowMattressM"], "limit": GATES["coverageMarginM"],
                     "ok": facts.get("slab", False) or facts["coverage"]["marginBelowMattressM"] >= GATES["coverageMarginM"], "gated": not facts.get("slab", False)},
        "frameClearance": {"value": min(c["minM"] for c in facts["clearance"].values()), "limit": GATES["frameClearanceM"]},
        "mattressPenetration": {"value": facts["mattressPenetration"]["maxM"], "limit": 0.0, "ok": facts["mattressPenetration"]["points"] == 0},
        "floor": {"value": info["down"], "limit": round(info["minTopY"] - FLOOR_CLEARANCE, 4)},
        "triangles": {"value": tris, "limit": GATES["maxTriangles"], "ok": tris <= GATES["maxTriangles"]},
    }
    g["frameClearance"]["ok"] = g["frameClearance"]["value"] >= GATES["frameClearanceM"]
    if facts.get("tent"):  # rev 15 / 16 gate: the hem outside the frame
        g["hemOutsideFrame"] = {"value": facts["hemOutsideFrame"]["minM"], "limit": GATES["hemOutsideFrameM"], "ok": facts["hemOutsideFrame"]["minM"] >= GATES["hemOutsideFrameM"]}
    if facts.get("tent") and not facts.get("slab"):  # rev 15 gate: no print-through of the mattress / base step (the rev 16 slab never reaches that band)
        g["printThrough"] = {"value": facts["printThroughDeg"]["mattressBottom"], "limit": GATES["printThroughDeg"],
                             "ok": facts["printThroughDeg"]["mattressBottom"] <= GATES["printThroughDeg"]}
    if "postMesh" in facts:
        pm = facts["postMesh"]
        g["postMattress"] = {"value": pm["maxPenetrationM"], "limit": 0.0, "ok": pm["mattressPoints"] == 0}
        g["postFrameClearance"] = {"value": pm["frameClearanceM"], "limit": 0.001, "ok": pm["frameClearanceM"] >= 0.001}
        if facts.get("closedShell"):  # the pressure duvet: its two layers must never cross (crossings render as dark / see-through spots)
            g["selfIntersections"] = {"value": pm["selfIntersections"], "limit": 0, "ok": pm["selfIntersections"] == 0}
    g["floor"]["ok"] = info["down"] <= g["floor"]["limit"] + 1e-9
    return g


def normalise(verts, env, sl):
    """Translate sim-space vertices so min y = 0 and x / z are centred on the bbox. Returns (verts, info) with `down` (mattress top above the origin), the
    outer bbox, the side / foot numbers the engine metadata would carry, and the engine placement error (support at the head end z0)."""
    lo = [min(v[i] for v in verts) for i in range(3)]
    hi = [max(v[i] for v in verts) for i in range(3)]
    cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2
    dy = -lo[1]
    out = [(round(v[0] - cx, 7) + 0.0, round(v[1] + dy, 7) + 0.0, round(v[2] - cz, 7) + 0.0) for v in verts]
    sw = round(env["w"] + 2 * GB.SUPPORT_OVERHANG, 6)
    outer = {"w": round(hi[0] - lo[0], 6), "h": round(hi[1] - lo[1], 6), "l": round(hi[2] - lo[2], 6)}
    foot = round(hi[2] - env["zmax"], 6)  # outer foot beyond the support foot edge (= the bed bbox zmax)
    side = round((outer["w"] - sw) / 2, 6)
    # engine: product z-centre = zmax - (sl - foot) / 2; the sim says it is cz
    engine_cz = env["zmax"] - (sl - foot) / 2
    return out, {"down": round(dy, 6), "outer": outer, "drape": {"side": side, "foot": foot, "down": round(dy, 6)}, "support": {"w": sw, "l": sl},
                 "placementError": {"x": round(cx, 4), "z": round(cz - engine_cz, 4)}, "headOverhangM": round(env["z0"] - lo[2], 4),
                 "sideAsymmetryM": round((hi[0] + lo[0]), 4)}


def floor_check(env, down):
    """Per style: seat - down >= 0.02 (DRAPE_FLOOR_CLEARANCE): else the engine falls back to the folded model."""
    return {st: round(d["topY"] - down, 4) for st, d in env["derive"].items()}


# ------------------------------------------------------------------------------------------------ Blender part


def bpy_():
    if C.bpy is None:
        raise SystemExit("cloth_drape: run inside Blender")
    return C.bpy


def B(x, y, z):
    return (x, -z, y)


def mattress_collider(env, mat):
    """The mattress envelope like the B1 `puffed` mattress: planar side walls with SHARP vertical corners, only the four TOP edges rolled (r 0.025)."""
    bm = C.bmesh.new()
    C.bmesh.ops.create_cube(bm, size=1.0)
    w, l, h = env["w"], env["z1"] - env["z0"], env["mattressH"]
    cz = (env["z0"] + env["z1"]) / 2
    for v in bm.verts:
        x, y, z = v.co.x * w, v.co.y * l, v.co.z * h  # blender axes: y = -design z, z = design y
        v.co = C.Vector((x, y - cz, z - h / 2))
    top = [e for e in bm.edges if all(vv.co.z > -1e-6 for vv in e.verts)]
    C.bmesh.ops.bevel(bm, geom=top, offset=MATTRESS_EDGE_R, offset_type="OFFSET", segments=6, profile=0.5, affect="EDGES", clamp_overlap=True)
    me = C.bpy.data.meshes.new("c_mattress")
    bm.to_mesh(me)
    bm.free()
    ob = C.bpy.data.objects.new("c_mattress", me)
    C.bpy.context.scene.collection.objects.link(ob)
    me.materials.append(mat)
    return ob


def tent_collider(env, tune, mat):
    """The tent of `tent_profile` as a closed mesh: rings of rounded rectangles around the mattress footprint (extended 0.6 m past the head end so the side
    skirt near the headboard behaves like the rest of the side), top cap at the plateau, bottom cap at `tentDepthM`."""
    tp = tent_profile(env, tune)
    hw, za, zb, rc0 = env["w"] / 2.0, env["z0"] - 0.6, env["z1"], tune["tentCornerR"]
    seg = 10
    # rev 17: the two FOOT corners of the plateau can be rounded more (and unevenly): the cloth corner then loses its support and folds DOWN instead of
    # poking out as an ear
    rr = tune["tentFootCornerR"][1] if tune["tentFootCornerR"] else rc0
    rl = tune["tentFootCornerR"][0] if tune["tentFootCornerR"] else rc0
    corners = [(hw - rr, zb - rr, 0.0, rr), (-(hw - rl), zb - rl, 0.5 * math.pi, rl), (-(hw - rc0), za + rc0, math.pi, rc0), (hw - rc0, za + rc0, 1.5 * math.pi, rc0)]
    bm = C.bmesh.new()
    rings = []
    for (yy, off_s, off_f) in tp["samples"]:
        ring = []
        for cx, cz, a0, rc in corners:
            # corner: elliptic arc with the side offset in x and the foot offset in z (the head end uses the side offset)
            rz = rc + (off_f if cz > 0 else off_s)
            rx = rc + off_s
            for i in range(seg + 1):
                a = a0 + 0.5 * math.pi * i / seg
                ring.append(bm.verts.new(B(cx + rx * math.cos(a), tp["loft"] - yy, cz + rz * math.sin(a))))
        rings.append(ring)
    n = len(rings[0])
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([r0[i], r0[j], r1[j], r1[i]])
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    C.bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = C.bpy.data.meshes.new("c_tent")
    bm.to_mesh(me)
    bm.free()
    ob = C.bpy.data.objects.new("c_tent", me)
    C.bpy.context.scene.collection.objects.link(ob)
    me.materials.append(mat)
    return ob


def build_colliders(env, tune):
    bpy = bpy_()
    mat = C.factor_mat("collider", (0.5, 0.5, 0.5), 0.8)
    if tune["collider"] == "tent":  # rev 15: the cloth only meets the tent (and the floor); the real bed is used for the checks only
        obs = [tent_collider(env, tune, mat), C.box("c_floor", B(0.0, env["floor"] - 0.05, 0.0), (6.0, 6.0, 0.1), mat, 0.0, 1, product=False)]
        for ob in obs:
            ob.modifiers.new("Collision", "COLLISION")
            cs = ob.collision
            cs.thickness_outer = tune["colliderOuter"]
            cs.thickness_inner = 0.02
            cs.cloth_friction = tune["friction"]
            cs.damping = 0.5
            cs.use_culling = True
        return obs
    obs = []
    # the mattress envelope: flat top, rolled edge 0.025 (the B1 mattress edge radius)
    hw = env["w"] / 2
    obs.append(mattress_collider(env, mat))
    for k, b in enumerate(env["boxes"]):
        name, x0, x1, y0, y1, z0, z1, head = b
        obs.append(C.box(f"c{k}", B((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), (x1 - x0, z1 - z0, y1 - y0), mat, 0.0, 1, product=False))
    obs.append(C.box("c_floor", B(0.0, env["floor"] - 0.05, 0.0), (6.0, 6.0, 0.1), mat, 0.0, 1, product=False))
    for ob in obs:
        ob.modifiers.new("Collision", "COLLISION")
        cs = ob.collision
        cs.thickness_outer = tune["colliderOuter"]
        cs.thickness_inner = 0.02
        cs.cloth_friction = tune["friction"]
        cs.damping = 0.5
        cs.use_culling = True
    del hw
    return obs


def build_cloth(env, tune, wp, lp, seed):
    bpy = bpy_()
    sh = sheet(wp, lp, tune["gridM"], env["z0"] + tune["headOffsetM"], tune["cornerRadiusM"], tune["tileM"], tune["cornerMap"])
    hw = env["w"] / 2
    pressure = tune["pressure"] > 0
    if pressure:
        sh = pillow_sheet(sh)
        bset = set(sh["boundary"])
        # top layer starts `loft0` above the bottom (ramped to 0 at the seam over ~2 grid steps), the bottom lies at startGap
        lift = [0.0] * len(sh["xz"])
        for k in range(sh["nTop"]):
            if k not in bset:
                lift[k] = tune["loft0"]
    else:
        lift = [0.0] * len(sh["xz"])
    bm = C.bmesh.new()
    base_y = tune["tentLoftM"] if tune["collider"] == "tent" else 0.0
    vs = [bm.verts.new(B(x, round(base_y + tune["startGap"] + lift[k] + perturbation(seed, tune, env, x, z), 7), z)) for k, (x, z) in enumerate(sh["xz"])]
    uvl = bm.loops.layers.uv.new("UVMap")
    for fc in sh["faces"]:
        f = bm.faces.new([vs[k] for k in fc])
        for lp_, k in zip(f.loops, fc):
            lp_[uvl].uv = sh["uvs"][k]
    me = bpy.data.meshes.new("cloth")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("cloth", me)
    bpy.context.scene.collection.objects.link(ob)
    # pin: inner top (inset from the mattress edges and the foot) + the head row over the mattress
    vg = ob.vertex_groups.new(name="pin")
    ins = tune["pinInsetM"]
    hs = set(sh["head"])
    inner = lambda x, z: abs(x) <= hw - ins and env["z0"] <= z <= env["z1"] - ins  # noqa: E731
    if pressure:  # the BOTTOM layer's inner part lies pinned on the mattress, the top layer is free to loft; the seam head row is pinned
        pins = [k for k, (x, z) in enumerate(sh["xz"]) if (sh["layer"][k] == 1 and inner(x, z)) or (k in hs and abs(x) <= hw)]
    else:
        pins = [k for k, (x, z) in enumerate(sh["xz"]) if inner(x, z) or (k in hs and abs(x) <= hw)]
    vg.add(pins, 1.0, "REPLACE")
    mod = ob.modifiers.new("Cloth", "CLOTH")
    s = mod.settings
    s.quality = tune["quality"]
    s.mass = tune["mass"]
    s.air_damping = tune["air"]
    s.tension_stiffness = tune["tension"]
    s.compression_stiffness = tune["compression"]
    s.shear_stiffness = tune["shear"]
    s.bending_stiffness = tune["bending"]
    s.bending_damping = tune["bendingDamping"]
    s.bending_model = "ANGULAR"
    s.vertex_group_mass = "pin"
    s.pin_stiffness = 1.0
    if pressure:
        s.use_pressure = True
        s.uniform_pressure_force = tune["pressure"]
        s.pressure_factor = tune["pressureFactor"]
        s.fluid_density = 0.0
        if tune["targetLoftM"] > 0:  # regulate the air volume to (sheet area x loft) instead of a fixed force only
            s.use_pressure_volume = True
            s.target_volume = round(wp * lp * tune["targetLoftM"], 6)
        if tune["internalMaxM"] > 0:  # internal springs top <-> bottom: the baffles of a real duvet, they cap the loft so the bag does not balloon
            s.use_internal_springs = True
            s.internal_spring_max_length = tune["internalMaxM"]
            s.internal_spring_max_diversion = math.radians(45)
            s.internal_spring_normal_check = True
            s.internal_tension_stiffness = tune["internalStiff"]
            s.internal_compression_stiffness = tune["internalStiff"]
    cs = mod.collision_settings
    cs.use_collision = True
    cs.collision_quality = tune["collisionQuality"]
    cs.distance_min = tune["distance"]
    cs.use_self_collision = bool(tune["selfCollision"])
    cs.self_distance_min = tune["selfDistance"]
    mod.point_cache.frame_start = 1
    mod.point_cache.frame_end = tune["frames"]
    return ob, sh, len(pins)


def evaluated_verts(ob):
    bpy = bpy_()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    out = [(v.co.x, v.co.z, -v.co.y) for v in me.vertices]  # Blender -> design
    bpy.data.meshes.remove(me)
    return out


def simulate(env, tune, wp, lp, seed):
    """Build the scene from scratch (factory settings) and run the cloth; returns (sim-space verts, grid, stats)."""
    bpy = bpy_()
    C.reset()
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = 1, tune["frames"]
    sc.render.fps = 24
    build_colliders(env, tune)
    ob, sh, npin = build_cloth(env, tune, wp, lp, seed)
    t0 = time.time()
    prev = None
    motion = []
    for f in range(1, tune["frames"] + 1):
        sc.frame_set(f)
        if f >= tune["frames"] - 5:
            cur = evaluated_verts(ob)
            if prev is not None:
                motion.append(round(max(math.dist(a, b) for a, b in zip(cur, prev)), 5))
            prev = cur
    secs = time.time() - t0
    verts = prev
    return verts, sh, {"simSeconds": round(secs, 1), "settleMotionM": motion, "verts": len(verts), "pinned": npin}


def post_process(verts, sh, tune):
    """Deterministic post-process of the settled sheet (Blender modifiers, evaluated once): optional decimate (collapse, to `targetTris` surface triangles;
    the flat pinned top collapses first, the folds keep their vertices), then solidify (`thicknessM`, offset +1: the cloth grows outward / upward from the
    simulated surface, rim on, even thickness). The plane's UVs ride along (decimate interpolates them). Returns a pure mesh in SIM design space."""
    bpy = bpy_()
    base = {"verts": verts, "uvs": sh["uvs"], "faces": sh["faces"]}
    flat = sh.get("flat") or []
    if sh.get("nTop") and tune["exportTop"]:
        # pressure duvet: the bottom layer only carried the air in the simulation; export the TOP layer (an open sheet that keeps the lofted shoulder and the
        # flare). The two layers may cross inside the hang, which renders as dark / see-through spots on a closed shell; on the top sheet alone they vanish.
        nf = len(sh["faces"]) // 2
        used = sorted({k for fc in sh["faces"][:nf] for k in fc})
        remap = {o: n for n, o in enumerate(used)}
        base = {"verts": [verts[k] for k in used], "uvs": [sh["uvs"][k] for k in used], "faces": [tuple(remap[k] for k in fc) for fc in sh["faces"][:nf]]}
        flat = [remap[k] for k in flat if k in remap]
    bm = C.bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    bv = [bm.verts.new(B(*v)) for v in base["verts"]]
    for fc in base["faces"]:
        face = bm.faces.new([bv[i] for i in fc])
        for lp_, i in zip(face.loops, fc):
            lp_[uvl].uv = base["uvs"][i]
    me = bpy.data.meshes.new("pp")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("pp", me)
    bpy.context.scene.collection.objects.link(ob)
    thin = sh.get("thin") or []
    if sh.get("thickW") and not (sh.get("nTop") and tune["exportTop"]):  # rev 17: seeded per-vertex thickness (varying edge roll)
        vgt = ob.vertex_groups.new(name="thick")
        for k, w in enumerate(sh["thickW"]):
            if w > 0:
                vgt.add([k], w, "REPLACE")
        thin = [1]
    elif thin and not (sh.get("nTop") and tune["exportTop"]):
        vgt = ob.vertex_groups.new(name="thick")
        ths = set(thin)
        vgt.add([k for k in range(len(base["verts"])) if k not in ths], 1.0, "REPLACE")
    else:
        thin = []
    if flat:  # only the flat top (away from the shoulders and the hang) may be collapsed: chords on the curved shoulder would cut into the bed
        vgf = ob.vertex_groups.new(name="flat")
        vgf.add(flat, 1.0, "REPLACE")
    surf = 2 * len(base["faces"])
    if tune["planarDeg"] > 0:  # planar dissolve: only the flat (pinned) top loses vertices, the folds keep every simulated vertex
        dm = ob.modifiers.new("Planar", "DECIMATE")
        dm.decimate_type = "DISSOLVE"
        dm.angle_limit = math.radians(tune["planarDeg"])
        dm.use_dissolve_boundaries = False
        tr = ob.modifiers.new("Triangulate", "TRIANGULATE")
        tr.quad_method = "FIXED"
        tr.ngon_method = "BEAUTY"
    if tune["targetTris"] and surf > tune["targetTris"]:  # collapse only what is still above the target AFTER the planar dissolve
        dg0 = bpy.context.evaluated_depsgraph_get()
        m0 = bpy.data.meshes.new_from_object(ob.evaluated_get(dg0))
        now = sum(len(p.vertices) - 2 for p in m0.polygons)
        bpy.data.meshes.remove(m0)
        if now > tune["targetTris"]:
            dm = ob.modifiers.new("Decimate", "DECIMATE")
            dm.decimate_type = "COLLAPSE"
            dm.ratio = tune["targetTris"] / now
            dm.use_collapse_triangulate = True
            if flat:
                dm.vertex_group = "flat"
                dm.vertex_group_factor = 1.0
    if tune["thicknessM"] > 0:
        so = ob.modifiers.new("Solidify", "SOLIDIFY")
        so.thickness = tune["thicknessM"]
        so.offset = tune["solidifyOffset"]
        so.use_rim = True
        so.use_even_offset = False
        so.use_quality_normals = True
        if tune["rimRound"]:  # rev 16: Solidify "complex" mode with a ROUND boundary: a rounded quilt edge (the Bevel modifier left UV noise run to run)
            so.solidify_mode = "NON_MANIFOLD"
            so.nonmanifold_boundary_mode = "ROUND"
            so.nonmanifold_thickness_mode = "CONSTRAINTS"
        if thin:  # rev 16: thinner shell in the corner folds, where the full thickness crosses itself
            so.vertex_group = "thick"
            so.thickness_vertex_group = tune["cornerThickFactor"]
        if tune["rimBevelM"] > 0:  # rev 16: a rounded quilt edge instead of the square solidify rim
            bv = ob.modifiers.new("RimBevel", "BEVEL")
            bv.width = tune["rimBevelM"]
            bv.segments = 2
            bv.limit_method = "ANGLE"
            bv.angle_limit = math.radians(70)
            bv.harden_normals = False
    dg = bpy.context.evaluated_depsgraph_get()
    em = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    uvd = em.uv_layers[0].data
    out_v = [(v.co.x, v.co.z, -v.co.y) for v in em.vertices]
    out_uv = [None] * len(out_v)
    faces = []
    for poly in em.polygons:
        faces.append(tuple(poly.vertices))
        for li in poly.loop_indices:
            vi = em.loops[li].vertex_index
            if out_uv[vi] is None:
                out_uv[vi] = tuple(uvd[li].uv)
    # quantise the UVs: the bevel / decimate interpolation leaves run-to-run noise in the last float bits of a few UVs (seen as 5 differing bytes)
    out_uv = [(round(u[0], 5) + 0.0, round(u[1], 5) + 0.0) if u is not None else (0.0, 0.0) for u in out_uv]
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)
    bpy.data.meshes.remove(em)
    return {"verts": out_v, "uvs": out_uv, "faces": faces}


def vert_hash(verts):
    return hashlib.sha256(b"".join(struct.pack("<3d", *v) for v in verts)).hexdigest()


def export_glb(inputs, asset, mesh, directory):
    """The draped mesh through gen_bedding's exporter (holder material, baked textures, KHR_materials_sheen, patch_glb). Returns (glb bytes, stats, tris,
    textures dir, look, sheen)."""
    p = inputs["params"]
    lv, look, cw = GB.asset_view(p, asset)
    if TUNE.get("smoothLook"):  # rev 16 look: a smooth cotton field (no weave / slub streaks) with a weaker relief (prototype; production = a params change)
        look = dict(look, kind="satin", reliefM=round(look["reliefM"] * TUNE["reliefScale"], 6))
    elif TUNE.get("reliefOnlyScale"):  # rev 4m bedspread: keep the look's pattern (pike / kapitone character), soften only its relief
        look = dict(look, reliefM=round(look["reliefM"] * TUNE["reliefOnlyScale"], 6))
    mat_name = lv["material"]
    tex_dir = os.path.join(directory, "_tex")
    textures, _ = GB.synth_textures(look, cw["color"], cw.get("color2"), C.seed_of(f"{asset['leaf']}-{asset['colourway']}") % 100003, lv["baseColorPx"],
                                    p["bake"]["ormPx"], p["bake"]["jpegQuality"], tex_dir, mat_name)
    mat = T.holder_mat(mat_name)
    sheen_colour, sheen_rough = GB.sheen_of(look, cw["color"])
    overrides = {mat_name: {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sheen_colour, "sheenRoughnessFactor": sheen_rough}}}}
    name = f"{asset['assetId']}.glb"
    path = os.path.join(directory, name)
    if os.path.exists(path):
        os.remove(path)
    glb, stats, tris = GB.export_model(mesh if isinstance(mesh, list) else [mesh], mat, mat_name, 3.2, textures, overrides, directory, name, lv["maxTriangles"])
    return glb, stats, tris, tex_dir, look, (sheen_colour, sheen_rough), mat


def export_textures_for(inputs, asset, directory):
    """(textures, overrides) of the duvet material, re-synthesised (used for the fitted-sheet GLB in the prototype; the sheet gets its own material later)."""
    p = inputs["params"]
    lv, look, cw = GB.asset_view(p, asset)
    if TUNE.get("smoothLook"):
        look = dict(look, kind="satin", reliefM=round(look["reliefM"] * TUNE["reliefScale"], 6))
    elif TUNE.get("reliefOnlyScale"):  # rev 4m bedspread: keep the look's pattern (pike / kapitone character), soften only its relief
        look = dict(look, reliefM=round(look["reliefM"] * TUNE["reliefOnlyScale"], 6))
    mat_name = lv["material"]
    textures, _ = GB.synth_textures(look, cw["color"], cw.get("color2"), C.seed_of(f"{asset['leaf']}-{asset['colourway']}") % 100003, lv["baseColorPx"],
                                    p["bake"]["ormPx"], p["bake"]["jpegQuality"], os.path.join(directory, "_tex"), mat_name)
    sc, sr = GB.sheen_of(look, cw["color"])
    return textures, {mat_name: {"doubleSided": True, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": sc, "sheenRoughnessFactor": sr}}}}


def pillow_objects(inputs, member, top_y, bed, look_tex_dir):
    """Two (or one) B2 pillows lying ON the cloth at the head zone (not simulated): gen_bedding.pillow_mesh, plain factor material."""
    p = inputs["params"]
    lv = p["leaves"]["yastik"]
    n = 2 if GB.width_of(p, member)["w"] >= 1.4 else 1
    mats = [C.factor_mat("pillow_r", (0.86, 0.85, 0.82), 0.8), C.factor_mat("cushion_r", (0.05, 0.05, 0.055), 0.85)]
    objs = []
    width, depth, height = lv["widthM"], lv["depthM"], lv["heightM"]
    gap = lv["gapM"]
    zc = bed["zmin"] + GB.HEAD_ZONE_OFFSET + depth / 2
    for k in range(n):
        cx = 0.0 if n == 1 else (k - 0.5) * (width + gap)
        m = GB.pillow_mesh(lv, 11 + k, width, depth, height, cx, 0.5)
        ob = GB.build_object(f"pillow{k}", GB.translated(m, 0.0, top_y, zc), mats[0], 3.2)
        objs.append(ob)
    # one dark accent cushion standing in front of the pillows (the reference's look; plain, no flange: the real pillowcase/cushion models are a later task)
    m2 = GB.pillow_mesh(lv, 31, 0.45, 0.16, 0.42, 0.0, 0.5)
    objs.append(GB.build_object("cushion", GB.translated(m2, 0.0, top_y, zc + depth / 2 + 0.03), mats[1], 3.2))
    return objs


def camera_for(view, D):
    """(location, target, lens) in Blender coordinates for the non-room views; the foot is at Blender -y, design +x is Blender +x."""
    if view == "corner":
        return (1.75, -D / 2 - 1.15, 0.62), (0.55, -D / 2 + 0.25, 0.25), 38
    if view == "ref":
        return (-1.45, -D / 2 - 1.75, 1.7), (0.05, -0.15, 0.3), 35
    if view == "match":  # the owner reference: elevated 3/4 view from the foot on the +x side (the foot face lower left, the +x side lower right)
        return (1.55, -D / 2 - 1.55, 1.9), (-0.12, -0.2, 0.3), 33
    if view == "side":  # low view of the +x side
        return (2.45, -0.35, 0.55), (0.0, -0.25, 0.3), 35
    if view == "foot":  # low view of the foot, slightly from +x
        return (0.45, -D / 2 - 2.4, 0.62), (0.0, -D / 2, 0.3), 35
    if view == "kside":  # Kreativ k1: low view along the long side, from beyond the foot, bed at the right
        return (-1.25, -D / 2 - 1.55, 0.78), (0.45, 0.25, 0.45), 26
    if view == "k34":  # Kreativ k2: 3/4 view from the long side, head on the left, foot on the right
        return (-2.15, -D / 2 - 0.35, 1.55), (0.05, -0.15, 0.38), 32
    if view == "ktop":  # Kreativ k3: straight down, head at the top of the image
        return (0.0, -0.001, 4.2), (0.0, 0.0, 0.0), 35
    raise SystemExit(f"cloth_drape: unknown view {view}")


def render_view(inputs, bed_params, env, asset, mesh_n, info, look, tex_dir, sheen, mat, style, colour, view, pillows, path, samples):
    bpy = bpy_()
    p = inputs["params"]
    C.clear_non_products()  # the simulation scene (colliders, the cloth object) must not render
    objs = GB.make_objects(mesh_n if isinstance(mesh_n, list) else [mesh_n], mat, p["leaves"][asset["leaf"]]["material"], 3.2)
    for ob in objs:
        ob.data.materials[0] = T.render_twin(look["kind"], None, ob.name, tex_dir, {"color": sheen[0], "roughness": sheen[1]})
    bed_asset = next(x for x in bed_params["assets"] if x["style"] == style and x["colour"] == colour and x["size"] == env["size"])
    d = G.derive(bed_params, style, env["size"])
    ov = bpy.data.objects.new("anchor_v", None)
    rv = bpy.data.objects.new("anchor_h", None)
    rv.rotation_euler = (0.0, 0.0, math.pi / 2)
    for an in (ov, rv):
        bpy.context.scene.collection.objects.link(an)
    G.build_bed(bed_params, bed_asset, d, (ov, rv), C.seed_of(bed_asset["assetId"]))
    bed = GB.bed_box(bed_params, style, env["size"])
    x, y, z = 0.0, bed["seat"] - info["down"], bed["zmax"] - (info["support"]["l"] - info["drape"]["foot"]) / 2.0  # the engine rule (spec 5a)
    for ob in objs:
        ob.location = B(x, y, z)
    if TUNE.get("fittedSheet"):  # rev 16: the fitted sheet for THIS bed's mattress height, on the mattress
        sh_m = fitted_sheet(env, d["mattressH"], TUNE)
        smat = C.factor_mat("sheet_r", (0.86, 0.86, 0.84), 0.85)
        sob = GB.build_object("fitted_sheet", GB.translated(sh_m, 0.0, bed["seat"], 0.0), smat, 1.2)
        sob["product"] = True
    if pillows:
        if TUNE.get("headOffsetM", 0) > 0:
            top_y = bed["seat"] + TUNE["sheetOffsetM"] + TUNE["sheetThickM"]
        else:
            top_y = bed["seat"] + max(v[1] for v in mesh_n["verts"]) - info["down"] - 0.003
        for ob in pillow_objects(inputs, asset["member"], top_y, bed, tex_dir):
            ob["product"] = True
    D = d["D"]
    if view == "room":
        G.render_room(bed_params, d, 7, samples, path)
    else:
        cam_loc, cam_tgt, lens = camera_for(view, D)
        plaster = C.plaster_mat()
        yw = D / 2 + 0.05
        C.box("floor", (0, 0, -0.05), (6.5, 6.5, 0.1), C.parquet_mat(), 0, product=False)
        C.box("wall_back", (0, yw, 1.35), (6.5, 0.1, 2.7), plaster, 0, product=False)
        C.box("wall_left", (-2.7, 0, 1.35), (0.1, 6.5, 2.7), plaster, 0, product=False)
        C.box("wall_right", (2.7, 0, 1.35), (0.1, 6.5, 2.7), plaster, 0, product=False)
        if view in ("match", "side", "foot", "kside", "k34", "ktop"):  # no sun: soft, even indoor light like the reference screenshot
            C.world((0.95, 0.95, 0.95), 0.55)
            C.add_area("key", (-1.2, -D / 2 - 1.6, 2.6), (0, -0.2, 0.4), 3.5, 160, (1.0, 0.97, 0.93))
            C.add_area("fill", (1.8, -D / 2 - 0.8, 2.2), (0, 0, 0.4), 3.0, 60, (1.0, 0.98, 0.95))
            exposure = 0.0
        else:
            C.world((0.60, 0.74, 1.0), 0.9)
            C.add_sun("sun", (0.8, -0.35, -0.55), 10.0 if view == "corner" else 4.0, 3.0)
            C.add_area("fill", (1.8, -D / 2 - 2.0, 2.3), (0, 0, 0.6), 3.0, 120, (1.0, 0.95, 0.9))
            C.add_area("fill2", (-1.6, -D / 2 - 1.4, 2.4), (0, 0, 0.7), 3.0, 70, (1.0, 0.97, 0.93))
            exposure = 0.7 if view == "corner" else 0.2
        C.camera(cam_loc, cam_tgt, lens)
        C.setup_render(p["render"], 7, samples, exposure=exposure)
        C.render_to(path)
        C.clear_non_products()
    for ob in list(C.products()):
        bpy.data.objects.remove(ob, do_unlink=True)


def run(args):
    bpy = bpy_()
    version = bpy.app.version_string.split(" ")[0]
    if version != BLENDER_PINNED and not args.allow_other_blender:
        raise SystemExit(f"cloth_drape: Blender {version} is not the pinned {BLENDER_PINNED}")
    inputs, bed_params = load_inputs()
    p = inputs["params"]
    tune = dict(COMMON)
    tune.update(DEFAULTS[args.leaf])
    tune.update(MEMBER_DEFAULTS.get((args.leaf, args.member), {}))  # step 4m-c: the 140 bedspread only
    TUNE.clear()
    TUNE.update(tune)
    if args.tune:
        tune.update(json.loads(args.tune))
        TUNE.update(tune)
    if tune["tileM"] is None:
        cw = p["colourways"][args.colourway]
        tune["tileM"] = p["looks"][cw["look"]]["tileM"]
    TUNE.update(tune)
    asset = next(a for a in p["assets"] if a["leaf"] == args.leaf and a["member"] == args.member and a["colourway"] == args.colourway)
    env = envelope(inputs, bed_params, args.member)
    if tune["fittedSheet"]:  # the duvet must clear the fitted sheet's outer surface, not only the mattress
        env["inflate"] = tune["sheetOffsetM"] + tune["sheetThickM"]
    if tune["collider"] == "tent":
        wp, lp = tent_sheet_size(env, tune)
    else:
        wp, lp = cloth_size(inputs, args.leaf, args.member, args.size_mode, bed_params, tune["rollM"])
    seed = C.seed_of(f"{args.leaf}-{args.member}")
    os.makedirs(args.out, exist_ok=True)
    runs = []
    result = None
    for r in range(args.runs):
        t0 = time.time()
        verts, sh, stats = simulate(env, tune, wp, lp, seed)
        sim_hash = vert_hash(verts)
        if tune["soften"]:
            verts = soften(verts, sh, env, tune, seed)
        facts = facts_of(verts, env, sh)
        sl = round(env["l"] + GB.FOOT_GAP, 6)
        hw0 = env["w"] / 2
        sh["flat"] = [k for k, (x, z) in enumerate(sh["xz"]) if abs(x) <= hw0 - tune["flatInsetM"] and z <= env["z1"] - tune["flatInsetM"]]
        z1c = env["z1"]
        sh["thin"] = [k for k, (x, z) in enumerate(sh["xz"]) if abs(x) > hw0 + tune["cornerThinInsetM"] and z > z1c + tune["cornerThinInsetM"]]
        if tune["soften"]:
            sh["thickW"] = thickness_weights(sh, env, tune, seed)
        if tune["crownM"] > 0 and not tune["soften"]:  # rev 16: a gentle loft crown on the top (0 at the shoulder band, full crownM in the middle), smooth cosine ramps
            def ramp(dist):
                t = min(1.0, max(0.0, dist / tune["crownRampM"]))
                return 0.5 - 0.5 * math.cos(math.pi * t)

            def crown(x, z):
                return tune["crownM"] * ramp(hw0 - 0.03 - abs(x)) * ramp(z - env["z0"] - tune["headOffsetM"] - 0.03) * ramp(z1c - 0.03 - z)

            verts = [(v[0], v[1] + crown(x, z), v[2]) for v, (x, z) in zip(verts, sh["xz"])]
        hi = max(verts, key=lambda v: v[1])
        facts["highestAt"] = [round(c, 4) for c in hi]
        pp = post_process(verts, sh, tune)
        facts["postMesh"] = post_checks(pp, env)
        hp = max(pp["verts"], key=lambda v: v[1])
        facts["postMesh"]["highestAt"] = [round(c, 4) for c in hp]
        facts["closedShell"] = tune["pressure"] > 0 and not tune["exportTop"]
        facts["tent"] = tune["collider"] == "tent"
        facts["slab"] = tune["tentShape"] == "plateau"
        if facts["slab"]:  # rev 16: the hem must still be outside the frame; the mattress side is the fitted sheet's job
            pass
        if facts["tent"]:
            facts["tentProfile"] = {k: v for k, v in tent_profile(env, tune).items() if k != "samples"}
        parts_sim = [pp]
        if tune["turnDownM"] > 0:
            parts_sim.append(fold_band(env, tune, pp["verts"], seed) if tune["foldBand"] else turn_down_band(env, tune, pp["verts"], seed))
        sl_eff = round(sl - tune["headOffsetM"], 6)  # the duvet's support starts headOffset after the mattress head end (rev 16)
        allv = [v for m in parts_sim for v in m["verts"]]
        vn_all, info = normalise(allv, env, sl_eff)
        info["minTopY"] = min(d["topY"] for d in env["derive"].values())
        info["headOffsetM"] = tune["headOffsetM"]
        # UVs are the plane's own (head edge at v = 0); after normalisation the mesh is translated, UVs are not
        mesh_parts, k0 = [], 0
        for m in parts_sim:
            mesh_parts.append({"verts": vn_all[k0:k0 + len(m["verts"])], "uvs": m["uvs"], "faces": m["faces"]})
            k0 += len(m["verts"])
        vn = vn_all
        mesh_n = mesh_parts
        glb, gstats, tris, tex_dir, look, sheen, mat = export_glb(inputs, asset, mesh_n, args.out)
        gdoc, gbin = C.parse_glb(glb)
        if os.environ.get("CLOTH_KEEP_GLB"):
            with open(os.path.join(args.out, f"run{r}.glb"), "wb") as fh:
                fh.write(glb)
        runs.append({"run": r, "simVertsSha256": sim_hash, "postVertsSha256": vert_hash(vn), "glbSha256": C.sha256_bytes(glb),
                     "glbJsonSha256": C.sha256_bytes(json.dumps(gdoc, sort_keys=True).encode()), "glbBinSha256": C.sha256_bytes(gbin), "seconds": round(time.time() - t0, 1), **stats})
        result = {"verts": vn, "info": info, "facts": facts, "tris": tris, "glbBytes": len(glb), "gstats": gstats, "mesh": mesh_n, "tex_dir": tex_dir, "look": look,
                  "sheen": sheen, "mat": mat, "parts_sim": parts_sim}
    info, facts = result["info"], result["facts"]
    sheets = {}
    if tune["fittedSheet"]:
        for mh in sorted({d["mattressH"] for d in env["derive"].values()}):
            sm = fitted_sheet(env, mh, tune)
            lo = [min(v[i] for v in sm["verts"]) for i in range(3)]
            hi_ = [max(v[i] for v in sm["verts"]) for i in range(3)]
            smn = GB.translated(sm, -(lo[0] + hi_[0]) / 2, -lo[1], -(lo[2] + hi_[2]) / 2)
            pen = max(mattress_penetration(v, dict(env, mattressH=mh, inflate=0.0)) for v in sm["verts"])
            name = f"carsaf-{args.member}-h{round(mh * 1000)}.glb"
            sglb, sstats, stris = GB.export_model([smn], result["mat"], p["leaves"][args.leaf]["material"], 1.2,
                                                  *export_textures_for(inputs, asset, args.out), args.out, name, 20000)
            sheets[name] = {"triangles": stris, "bytes": len(sglb), "sha256": C.sha256_bytes(sglb), "outer": [round(hi_[i] - lo[i], 4) for i in range(3)],
                            "bottomAboveMattressBottomM": 0.002, "maxPenetrationIntoMattressM": round(max(0.0, pen), 5), "topAboveMattressM": round(hi_[1], 4)}
    report_sheets = sheets
    report = {"blender": version, "threads": os.environ.get("CLOTH_THREADS", "?"), "leaf": args.leaf, "member": args.member,
              "colourway": args.colourway, "sizeMode": args.size_mode, "clothSize": {"w": wp, "l": lp}, "seed": seed, "tune": tune, "runs": runs,
              "identicalInProcess": len({(x["simVertsSha256"], x["postVertsSha256"], x["glbSha256"]) for x in runs}) == 1, "triangles": result["tris"], "glbBytes": result["glbBytes"],
              "bbox": {"min": result["gstats"]["min"], "max": result["gstats"]["max"]}, "normalised": info, "facts": facts,
              "seatMinusDown": floor_check(env, info["down"]), "gates": gates_of(facts, info, result["tris"]), "mattress": {"w": env["w"], "l": env["l"], "deepestH": env["mattressH"]}, "fittedSheets": report_sheets}
    with open(os.path.join(args.out, "report.json"), "w") as fh:
        json.dump(report, fh, indent=1, sort_keys=True)
    report["gatesOk"] = all(g["ok"] for g in report["gates"].values())
    with open(os.path.join(args.out, "report.json"), "w") as fh:
        json.dump(report, fh, indent=1, sort_keys=True)
    print("CLOTH_REPORT " + json.dumps({k: report[k] for k in ("runs", "identicalInProcess", "triangles", "glbBytes", "normalised", "facts", "seatMinusDown", "gates", "gatesOk")}, sort_keys=True))
    if args.freeze_out:
        freeze_out(args, tune, env, seed, version, report, result)
    if args.renders and args.renders != "none":
        samples = args.samples
        for spec in args.renders.split(","):
            # view:style/colour[:pillows]
            parts = spec.split(":")
            view, sc = parts[0], parts[1]
            style, colour = sc.split("/")
            pill = len(parts) > 2 and parts[2] == "pillows"
            name = f"{args.leaf}-{args.member}-{args.size_mode}-{view}-{style}{'-pillows' if pill else ''}.webp"
            if args.render_tag:
                name = args.render_tag + "-" + name
            path = os.path.join(args.render_dir, name)
            t0 = time.time()
            render_view(inputs, bed_params, env, asset, result["mesh"], info, result["look"], result["tex_dir"], result["sheen"], result["mat"], style, colour, view,
                        pill, path, samples)
            print(f"RENDER {path} {round(time.time() - t0, 1)}s")
    if not report["gatesOk"]:
        print("CLOTH_GATES_FAILED " + json.dumps({k: v for k, v in report["gates"].items() if not v["ok"]}, sort_keys=True))
        return 3
    return 0


def freeze_out(args, tune, env, seed, version, report, result):
    """Step 4g (spec CV2-24 rev 15 §4.2b.2): write the settled, post-processed mesh of the LAST run (SIM space, metric UVs) as a byte-canonical
    `<leaf>-<member>.bin` plus `<leaf>-<member>.meta.json` (mesh sha256, collider-envelope / params / sim-source hashes, tune, seed, Blender version, the
    run hashes). Refuses unless every gate passed and the in-process runs were identical. The default outputs (GLB, report) are not affected."""
    import importlib.util  # noqa: PLC0415

    if not (report["gatesOk"] and report["identicalInProcess"]):
        raise SystemExit("cloth_drape: --freeze-out refused: gates failed or the in-process runs differ")
    fz_spec = importlib.util.spec_from_file_location("cloth_freeze", os.path.join(HERE, "freeze.py"))
    FZ = importlib.util.module_from_spec(fz_spec)
    fz_spec.loader.exec_module(FZ)
    src_spec = importlib.util.spec_from_file_location("gen_cloth_drape_src", os.path.abspath(__file__))
    SRC = importlib.util.module_from_spec(src_spec)
    src_spec.loader.exec_module(SRC)  # a plain import of this file, for inspect.getsource (the -P script runs as __main__)
    tile = tune["tileM"]
    verts, faces, uvs = [], [], []
    for part in result["parts_sim"]:
        base = len(verts)
        verts += [tuple(v) for v in part["verts"]]
        uvs += [(u[0] * tile, u[1] * tile) for u in part["uvs"]]
        faces += [tuple(base + i for i in fc) for fc in part["faces"]]
    data = FZ.encode_mesh(verts, faces, uvs)
    os.makedirs(args.freeze_out, exist_ok=True)
    stem = f"{args.leaf}-{args.member}"
    with open(os.path.join(args.freeze_out, stem + ".bin"), "wb") as fh:
        fh.write(data)
    meta = {"leaf": args.leaf, "member": args.member, "colourwayForUv": args.colourway, "tileM": tile, "meshSha256": FZ.sha256(data),
            "counts": FZ.decode_mesh(data)["counts"], "envelopeSha256": FZ.envelope_sha(SRC, env, tune), "paramsSha256": FZ.params_sha(PARENT),
            "simSourceSha256": FZ.sim_source_hashes(SRC), "scriptSha256": FZ.file_sha(os.path.abspath(__file__)), "tune": tune, "seed": seed,
            "blender": version, "threads": os.environ.get("CLOTH_THREADS", "?"),
            "runs": [{k: r[k] for k in ("simVertsSha256", "postVertsSha256", "glbSha256")} for r in report["runs"]]}
    with open(os.path.join(args.freeze_out, stem + ".meta.json"), "wb") as fh:
        fh.write((json.dumps(meta, sort_keys=True, indent=1) + "\n").encode("utf-8"))
    print("CLOTH_FREEZE " + json.dumps({"file": stem + ".bin", "sha256": meta["meshSha256"], "counts": meta["counts"], "envelopeSha256": meta["envelopeSha256"]}))


def parse_args(argv):
    ap = argparse.ArgumentParser(prog="gen_cloth_drape.py")
    ap.add_argument("--leaf", required=True, choices=list(DEFAULTS))
    ap.add_argument("--member", required=True)
    ap.add_argument("--colourway", default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--size-mode", choices=("ideal", "real"), default="ideal")
    ap.add_argument("--tune", help="JSON object overriding the tuned defaults")
    ap.add_argument("--renders", help="comma list view:style/colour[:pillows], views room|corner|ref")
    ap.add_argument("--render-dir", default="/private/tmp/claude-501/b4e-renders")
    ap.add_argument("--render-tag", default="")
    ap.add_argument("--samples", type=int, default=32)
    ap.add_argument("--allow-other-blender", action="store_true")
    ap.add_argument("--freeze-out", help="step 4g: also write the byte-canonical frozen mesh + meta of this (leaf, width) into this directory")
    a = ap.parse_args(argv)
    if a.colourway is None:
        a.colourway = "ranforce-beyaz" if a.leaf == "yorgan-nevresim" else "pike-beyaz"
    return a


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    sys.exit(run(parse_args(argv)))
