"""LV-5a: the ceiling extractor of docs/tasks/mobile/LV-5a-tray-ceiling.md (sections 3-5), offline, in Python (Rev 2 of that spec).

Pure core (stdlib only, no I/O, no clock): `extract(...)` turns the down and slope cells of a level grid into a `ceiling` block: the main
ceiling, the lowered zones, a cross-section ([{run, drop}], the LV-8d frame profile) per wall and room-wide, small lowered patches as
`ceilingAreas` candidates, and evidence for everything. `replay.py --ceiling [--ceiling-out <file>]` does the file reading and calls
`ceiling_block(raw)`, which takes the alignment decision (the consensus gate) and the lower floor from the floor extractor, so both read the
scan with the same placement.

Every threshold below is PROVISIONAL (named constants, read as module globals when they run). Heights are metres above the LOWER floor
(the base level of LV-2): grid mm minus `floor.baseOffset`. Frames: drop > 0 means lower than the main ceiling.

Geometry helpers are taken from lv2_floor.py (loaded by path); only small, stable ones (polygon tests, components); the alignment decision
comes through replay.regions_block. The level search and everything about the cross-section are this module's own (ceilings need 16-cell
levels and a 5 cm wall-distance profile, which the floor code does not).
"""
import importlib.util
import json
import math
import os

ANALYSIS = "lv5-0"
BLOCK_VERSION = 1
CELL_MIN_COUNT = 3              # LV-5a: provisional (spec 4.1): samples of a usable down or slope cell
CELL_MAD_MAX_MM = 20.0          # LV-5a: provisional (spec 4.1): usable down cell MAD (ceilings are farther than floors)
SLOPE_MAD_MAX_MM = 40.0         # LV-5a: provisional (LV-5a): a slope cell's heights spread with the plane
MODE_MIN_SCALED = 3             # LV-5a: provisional: scaled count of a usable mixed-down mode
HEIGHT_MIN_M = 1.8              # LV-5a: provisional (spec 4.1): lowest ceiling read, above the lower floor
HEIGHT_MAX_M = 6.0              # LV-5a: provisional (spec 4.1): highest
POLY_GROW_M = 0.10              # LV-5a: provisional (spec 4.1): cells this far outside the floor polygon are still read
KDE_SIGMA_MM = 10.0             # LV-5a: provisional: Gaussian sigma of the level density
LEVEL_SEP_MIN_MM = 30.0         # LV-5a: provisional: levels at least this far from a stronger level ...
LEVEL_SEP_NOISE_K = 3.0         # LV-5a: provisional: ... and this x noise MAD
LEVEL_JOIN_MM = 25.0            # LV-5a: provisional (spec 4.2 says 1.5 cm for a plane; the main ceiling sags 3 cm over a room): a height joins a level within
LEVEL_MIN_CELLS = 16            # LV-5a: provisional: 0.04 m2, the smallest level that can hold a patch
NOISE_FLOOR_MM = 3.0            # LV-5a: provisional
PATCH_MIN_CELLS = 40            # LV-5a: provisional (spec 4.3 says 0.25 m2; the entrance hanging part is 0.23 m2): 0.10 m2
PATCH_FREE_MAX_M2 = 1.0         # LV-5a: provisional: a free-standing lowered patch up to this is a lamp or a fixture, not an area
LOWZONE_MIN_M2 = 2.0            # LV-5a: provisional: a lowered patch of at least this is a lowered ceiling zone (LV-5b/5d), not a bulkhead
MAIN_MIN_SHARE = 0.20           # LV-5a: provisional (spec 4.4): the main ceiling holds at least this share of the flat ceiling cells ...
MAIN_MIN_CELLS = 200            # LV-5a: provisional (spec 4.4): ... or 0.5 m2 (the HIGHEST level that holds either)
MAIN_TOL_M = 0.03               # LV-5a: provisional: a bin within this of the local main ceiling is 'main' (the ceiling sags by up to 3 cm)
FRAME_DROP_MIN_M = 0.05         # LV-5a: provisional (spec 5.2): a band is at least this far below the main ceiling
FRAME_DROP_MAX_M = 1.00         # LV-5a: provisional (LV-8d: CEILING_FRAME_ELEVATION_RANGE)
LEDGE_FLAT_TOL_M = 0.03         # LV-5a: provisional: the bins of a ledge are within this of its median
LEDGE_MIN_W_M = 0.20            # LV-5a: provisional (spec 5.3): a band counts when its width is at least this
LEDGE_START_MAX_M = 0.25        # LV-5a: provisional: a ledge begins within this of the wall (the slope from the wall is in front of it)
INNER_GAP_BINS = 3              # LV-5a: provisional: unobserved bins (the riser's shadow) bridged when the inner edge is looked for; a bridged edge has run 0
LEDGE_END_SHARE = 0.85          # LV-5a: provisional: trailing ledge bins under this share of the ledge drop belong to the inner slope
LEDGE_GAP_BINS = 1              # LV-5a: provisional: unobserved or odd bins bridged inside a ledge
BIN_M = 0.05                    # LV-5a: provisional: wall-distance bin of the profile (a 13 cm run is 2-3 bins)
PROFILE_MAX_M = 1.50            # LV-5a: provisional: the profile reaches this far from the wall
SKIP_NEAR_M = 0.05              # LV-5a: provisional: bins nearer to the wall line than this see the wall and the corner blending: not read
BIN_MIN_SAMPLES = 3             # LV-5a: provisional: a bin needs this many cells
ALONG_MARGIN_M = 0.15           # LV-5a: provisional: the ends of a wall (corners, door jambs) are not read
SLICE_M = 0.25                  # LV-5a: provisional: along-wall slice of the observed-length and band-share counts
SLICE_MIN_SAMPLES = 3           # LV-5a: provisional: cells within OBS_ZONE_M of the wall that make a slice observed
OBS_ZONE_M = 0.60               # LV-5a: provisional
WALL_MIN_LEN_M = 0.60           # LV-5a: provisional: shorter walls (jambs, returns) hold cells but do not get a profile
OBSERVED_MIN = 0.25             # LV-5a: provisional: a wall with a smaller observed share is 'unobserved'
BAND_SLICE_SHARE_MIN = 0.50     # LV-5a: provisional: share of the observed slices that show the band (a lamp over a wall is not a band)
FAR_ZONE_M = (0.90, 1.50)       # LV-5a: provisional: the far field of a wall's profile: main (flat or moulding or band) or a lower zone
MOULD_ZONE_M = 0.15             # LV-5a: provisional: a moulding (kartonpiyer) lies within this of the wall ...
MOULD_RISE_MAX_M = 0.10         # LV-5a: provisional: ... is at most this high (the L5 control shows 4-5 cm) ...
MOULD_FACING_MIN = 0.60         # LV-5a: provisional: ... and its slope cells face the room (azimuth), unlike the slope from the wall of a frame
RAMP_RISE_MIN_M = 0.03          # LV-5a: provisional: a rise to main of at least this near the wall is a moulding or a ramp (else flat)
FULL_RAMP_RISE_MIN_M = 0.08     # LV-5a: provisional: a wide ramp to main (not a moulding) with at least this rise and
FULL_RAMP_RISE_MAX_M = 0.40     # LV-5a: provisional: a rise to main over this is something else (a soffit, a stair underside)
FULL_RAMP_RUN_MIN_M = 0.20      # LV-5a: provisional: ... this run that faces the wall is a FULL-slope band (LV-5e), else 'cove' (evidence only)
SLOPE_RUN_MIN_M = 0.05          # LV-5a: provisional (spec 5.3): a run under this is a vertical step
SLOPE_ANGLE_RANGE_DEG = (5.0, 85.0)   # LV-8d 2: a sloped entry outside this is invalid
FRAME_WALL_SHARE = 0.75         # LV-5a: provisional (spec 5.4): walls with a band hold at least this share of the observed perimeter
FRAME_DROP_AGREE_M = 0.03       # LV-5a: provisional (spec 5.4): the walls' drops agree within this
PERIMETER_OBSERVED_MIN = 0.50   # LV-5a: provisional (spec 5.6)
CENTRE_MIN_CELLS = 200          # LV-5a: provisional (spec 5.4): main-level cells at least 1 m from every wall
CENTRE_DIST_M = 1.00            # LV-5a: provisional
NEAR_WALL_M = 0.30              # LV-5a: provisional: a patch is in contact with a wall when its cells are this near
RING_M = 0.60                   # LV-5a: provisional: the surrounding ceiling of a patch is read this far outside it
HIGH_DROP_SPREAD_M = 0.015      # LV-5a: provisional
HIGH_PERIMETER = 0.80           # LV-5a: provisional
EDGE_REACH_M = 0.60             # LV-5a: provisional: samples this near a patch's cells are read for its edge profile
EDGE_MIN_SAMPLES = 15           # LV-5a: provisional: slope or mixed samples between the patch level and main (10-90 % of the drop) that make an edge profile
EDGE_FRACTION = (0.10, 0.90)    # LV-5a: provisional: spec 5.3: the slope is read between 10 % and 90 % of the drop
FRAME_GAP_MIN_M = 1.00          # LV-5a Rev 3: provisional: an observed wall of this length (flat or moulding only) without a band breaks a whole-room frame: it is an open frame
OPEN_BAND_SHARE_MIN = 0.70      # LV-5a Rev 3: provisional: a wall joins a chain only when the band is on this share of its observed slices (a frame is continuous; a plateau that ends mid-wall is not a band)
OPEN_CHAIN_MIN_M = 1.50         # LV-5a Rev 3: provisional: a chain of band walls (an open frame) has at least this much OBSERVED wall length
CHAIN_JOIN_M = 0.30             # LV-5a Rev 3: provisional: two band walls are one chain when their end points are this near (placement error, jambs)
CHAIN_DROP_AGREE_M = 0.03       # LV-5a Rev 3: provisional: the walls of a chain agree on the drop within this
CHAIN_MEDIUM_M = 3.00           # LV-5a Rev 3: provisional: observed chain length for MEDIUM (else LOW)
FLOOR_RAISED_MIN_M = 0.15       # LV-5a Rev 3: provisional: a floor cell this far above the lower floor is on the raised side
CROWN_ZONE_M = 0.45             # LV-5a Rev 5: provisional: the crown moulding (cornice) is read within this of the wall
CROWN_FACING_MIN = 0.60         # LV-5a Rev 5: provisional: its slope cells face the room
CROWN_DROP_MAX_M = 0.20         # LV-5a Rev 5: provisional: samples more than this under the wall's main ceiling are the wall, not the moulding
PATCH_CROWN_M = 0.20            # LV-5a Rev 5: provisional: slope cells this near a wall and not further than CROWN_DROP_MAX_M under main are the crown moulding: not patch cells
CROWN_CORNER_SKIP_M = 0.80      # LV-5a Rev 5: provisional: the corner legs (the moulding leaves the wall there) are not read, on walls at least 2.2 m long
CROWN_MIN_SLICE_SHARE = 0.25    # LV-5a Rev 5: provisional: share of the observed slices with room-facing slope cells that makes a moulding
CORNER_ANGLE_DEG = (60.0, 120.0)  # LV-5a Rev 5: provisional: a corner of the floor polygon that can hold a triangular corner panel
CORNER_WALL_MIN_M = 1.00        # LV-5a Rev 5: provisional: both walls of the corner are at least this long
CORNER_LEG_NOMINAL_M = 0.64     # LV-5a Rev 5: owner's tape: legs of the salon's corner triangle (zone read: 0.05 m in from the walls to 0.60 m)
CORNER_EDGE_M = 0.05            # LV-5a Rev 5: provisional: the zone starts this far from the walls (the moulding blends with the wall there)
CORNER_ZONE_M = 0.60            # LV-5a Rev 5: provisional: a + b of the zone are at most this (the moulding runs on the hypotenuse beyond)
CORNER_SHIFT_M = 0.40           # LV-5a Rev 5: provisional: `lowWindow` also counts lowered cells this far outside the nominal corner (placement error of the live fit, LV-2 Rev 4: up to ~0.36 m)
CORNER_REACH_M = 1.30           # LV-5a Rev 5: provisional: panel cells, the surrounding ceiling and the leg fit are read this far from the corner
CORNER_DROP_RANGE_M = (0.05, 0.25)  # LV-5a Rev 5: provisional: a panel is this far below the surrounding ceiling (owner: ~12 cm)
CORNER_MIN_CELLS = 8            # LV-5a Rev 5: provisional: lowered cells in the zone that make a panel (0.02 m2)
CORNER_OBSERVED_MIN = 0.30      # LV-5a Rev 5: provisional: share of the zone's cells with a usable sample for a panel read from cells
CORNER_RING_MIN_CELLS = 10      # LV-5a Rev 5: provisional: flat cells around the corner that give its local ceiling
CORNER_LEG_RANGE_M = (0.30, 1.10)   # LV-5a Rev 5: provisional: a corner panel is this long along a wall (a plateau reaching further is a zone)
CORNER_FILL_RANGE = (0.55, 1.50)    # LV-5a Rev 5: provisional: panel cell area over the triangle area legA x legB / 2
CORNER_OUTSIDE_FLAT_MIN = 3     # LV-5a Rev 5: provisional: flat cells just outside the hypotenuse that must be at the surrounding ceiling
ONSET_STRIP_M = 0.30            # LV-5a Rev 5: provisional: the moulding strip along a wall that the onset is read in
ONSET_WINDOW = 6                # LV-5a Rev 5: provisional: slices (5 cm) of the onset window ...
ONSET_NEED = 4                  # LV-5a Rev 5: provisional: ... of which this many must hold a sample
WEAK_MIN_CELLS = 3              # LV-5a Rev 5: provisional: single-sample down cells (count 1-2) in the zone that give a weak drop (evidence only)
MAX_BLOCK_BYTES = 64 * 1024
CONSTANT_NAMES = tuple(n for n in list(globals()) if n.isupper() and n not in ("ANALYSIS", "BLOCK_VERSION", "CONSTANT_NAMES"))

_LV2 = []


def _lv2():
    """lv2_floor.py by path (`python3 -I` has no sys.path entry for this folder)."""
    if not _LV2:
        here = os.path.dirname(os.path.abspath(__file__))
        spec = importlib.util.spec_from_file_location("lv2_floor_for_lv5a", os.path.join(here, "lv2_floor.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _LV2.append(mod)
    return _LV2[0]


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _r(v, nd=4):
    return round(float(v), nd) + 0.0


def _median(v):
    s = sorted(v)
    n = len(s)
    return 0.0 if not n else (s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)


# ---- step 1: samples ------------------------------------------------------------------------------------------------------

def cell_sample(row):
    """[(height_mm, weight, kind, tilt_deg, azimuth_deg)] of one grid cell: its down heights (a cell with a mixedDown entry through its
    usable modes, else its median) or, when the slope class holds more samples than the down class, the slope median instead. Never raises."""
    out = []
    if not isinstance(row, dict):
        return out
    n = row.get("downCount")
    sl = row.get("slope") if isinstance(row.get("slope"), dict) else None
    sn = sl.get("count") if sl else None
    down_n = n if _num(n) and n >= CELL_MIN_COUNT else 0
    slope_n = sn if _num(sn) and sn >= CELL_MIN_COUNT and _num(sl.get("medianMm")) and _num(sl.get("madMm")) and sl["madMm"] <= SLOPE_MAD_MAX_MM else 0
    if slope_n and slope_n > down_n:
        tilt = sl["tiltDeciDeg"] / 10.0 if _num(sl.get("tiltDeciDeg")) else None
        az = sl["azimuthDeg"] if _num(sl.get("azimuthDeg")) else None
        return [(float(sl["medianMm"]), float(slope_n), "s", tilt, az)]
    if not down_n:
        return out
    lo, hi = row.get("downLow"), row.get("downHigh")
    if isinstance(lo, (tuple, list)) and isinstance(hi, (tuple, list)) and len(lo) == 3 and len(hi) == 3 and _num(lo[2]) and _num(hi[2]) and lo[2] + hi[2] > 0:
        for mm, mad, k in (lo, hi):
            if _num(mm) and _num(mad) and mad <= CELL_MAD_MAX_MM and k / (lo[2] + hi[2]) * n >= MODE_MIN_SCALED:
                out.append((float(mm), min(k / (lo[2] + hi[2]) * n, 24.0), "d", None, None))
        return out
    mm, mad = row.get("downMedianMm"), row.get("downMadMm")
    if _num(mm) and _num(mad) and mad <= CELL_MAD_MAX_MM:
        tilt = row["downTiltDeciDeg"] / 10.0 if _num(row.get("downTiltDeciDeg")) else None
        out.append((float(mm), min(float(n), 24.0), "d", tilt, None))
    return out


# ---- step 2: levels (1-D, count weighted) ---------------------------------------------------------------------------------

def find_levels(heights, noise_mm):
    """[(centre_mm, cells)] ascending, from the KDE of [(h_mm, w)]: peaks with at least LEVEL_MIN_CELLS samples within the join window of the
    centre and at least max(LEVEL_SEP_MIN_MM, LEVEL_SEP_NOISE_K x noise) from every stronger level."""
    if not heights:
        return []
    pad = int(math.ceil(3.5 * KDE_SIGMA_MM))
    lo = int(round(min(h for h, _ in heights)))          # Rev 3: the histogram index below is round(h), so the bounds are rounded too (a floor() overflowed at the top edge)
    n = int(round(max(h for h, _ in heights))) - lo + 1 + 2 * pad
    hist = [0.0] * n
    for h, w in heights:
        hist[int(round(h)) - lo + pad] += w
    taps = [math.exp(-0.5 * (t / KDE_SIGMA_MM) ** 2) for t in range(-pad, pad + 1)]
    d = [0.0] * n
    for i, wt in enumerate(hist):
        if wt:
            for t, k in enumerate(taps):
                d[i + t - pad] += wt * k
    cand = sorted((i for i in range(1, n - 1) if d[i] > 0 and d[i] > d[i - 1] and d[i] >= d[i + 1]), key=lambda i: (-d[i], i))
    sep = max(LEVEL_SEP_MIN_MM, LEVEL_SEP_NOISE_K * noise_mm)
    join = max(LEVEL_JOIN_MM, 3 * noise_mm)
    acc = []
    for i in cand:
        if any(abs(i - q) < sep for q in acc):
            continue
        left = max((q for q in acc if q < i), default=None)
        right = min((q for q in acc if q > i), default=None)
        if any(q is not None and min(d[min(i, q):max(i, q) + 1]) > 0.85 * min(d[i], d[q]) for q in (left, right)):
            continue
        acc.append(i)
    centres = sorted(float(i + lo - pad) for i in acc)
    groups = []
    while centres:
        groups = [[] for _ in centres]
        for h, _ in heights:
            k = min(range(len(centres)), key=lambda q: abs(h - centres[q]))
            if abs(h - centres[k]) <= join:
                groups[k].append(h)
        small = [(len(g), k) for k, g in enumerate(groups) if len(g) < LEVEL_MIN_CELLS]
        if not small:
            break
        centres.pop(min(small)[1])
    return [(_median(g), len(g)) for g in groups if g] if centres else []


def _noise_mm(singles):
    """MAD of one cell height from neighbour differences of flat down cells (as lv2_floor does for floors)."""
    diffs = []
    for (i, j), h in singles.items():
        for nb in ((i + 1, j), (i, j + 1)):
            g = singles.get(nb)
            if g is not None and abs(h - g) < 60.0:
                diffs.append(abs(h - g))
    return max(NOISE_FLOOR_MM, _median(diffs) / math.sqrt(2)) if len(diffs) >= 30 else 5.0


# ---- geometry -------------------------------------------------------------------------------------------------------------

def _hull(points):
    p = sorted(set(points))
    if len(p) < 3:
        return p
    cr = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for q in p:
        while len(lower) >= 2 and cr(lower[-2], lower[-1], q) <= 0:
            lower.pop()
        lower.append(q)
    for q in reversed(p):
        while len(upper) >= 2 and cr(upper[-2], upper[-1], q) <= 0:
            upper.pop()
        upper.append(q)
    return lower[:-1] + upper[:-1]


def _min_rect(points):
    """(4 corners ccw, long side, short side) of the smallest-area rectangle around the points (over the hull edges), None for under 3 points."""
    h = _hull(points)
    if len(h) < 3:
        return None
    best = None
    for i in range(len(h)):
        a, b = h[i], h[(i + 1) % len(h)]
        ln = math.hypot(b[0] - a[0], b[1] - a[1])
        if ln < 1e-9:
            continue
        u = ((b[0] - a[0]) / ln, (b[1] - a[1]) / ln)
        v = (-u[1], u[0])
        ts = [(p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1] for p in h]
        ss = [(p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1] for p in h]
        t0, t1, s0, s1 = min(ts), max(ts), min(ss), max(ss)
        area = (t1 - t0) * (s1 - s0)
        if best is None or area < best[0]:
            corners = [(a[0] + u[0] * t + v[0] * s, a[1] + u[1] * t + v[1] * s) for t, s in ((t0, s0), (t1, s0), (t1, s1), (t0, s1))]
            best = (area, corners, max(t1 - t0, s1 - s0), min(t1 - t0, s1 - s0))
    return best[1:] if best else None


def _wall_frame(a, b, poly):
    """(origin, unit along, inward unit normal, length) of a wall; the inward side is the one inside the floor polygon."""
    ln = math.hypot(b[0] - a[0], b[1] - a[1])
    u = ((b[0] - a[0]) / ln, (b[1] - a[1]) / ln)
    n = (-u[1], u[0])
    mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    in_poly = _lv2()._in_poly
    if in_poly(poly, mid[0] - n[0] * 0.25, mid[1] - n[1] * 0.25) and not in_poly(poly, mid[0] + n[0] * 0.25, mid[1] + n[1] * 0.25):
        n = (-n[0], -n[1])
    return a, u, n, ln


def _interp_cross(ds, ys, target, start=0, bridge=0):
    """(d, bridged) of the first crossing of `target` going outward from index `start`, linear between neighbouring observed bins; a run of up to
    `bridge` unobserved bins (None) is bridged and then `bridged` is True (the crossing is only known to lie inside the gap: its middle is returned);
    None when `ys` never crosses."""
    i = max(start, 0)
    while i < len(ds) - 1:
        y0 = ys[i]
        if y0 is None:
            i += 1
            continue
        j = i + 1
        while j < len(ds) and ys[j] is None and j - i - 1 < bridge:
            j += 1
        if j >= len(ds) or ys[j] is None:
            i += 1
            continue
        y1 = ys[j]
        if (y0 - target) * (y1 - target) <= 0 and y0 != y1:
            if j - i > 1:
                return (ds[i] + ds[j]) / 2, True
            return ds[i] + (target - y0) / (y1 - y0) * (ds[j] - ds[i]), False
        i = j if j > i + 1 else i + 1
    return None


# ---- the extractor --------------------------------------------------------------------------------------------------------

def _empty(note, align):
    return {"version": BLOCK_VERSION, "analysis": ANALYSIS, "frame": "processed", "unplaced": True, "alignment": align, "main": None, "levels": [],
            "walls": [], "frameFit": None, "openFrames": [], "mouldings": None, "cornerPanels": [], "cornerProbe": [], "lowZones": [], "areas": [], "rejected": [], "unknownShare": None,
            "confidence": "LOW", "reasons": [note]}


def extract(cells, cell, xf, floor_poly, walls, base_mm, align):
    """(block, diag). `cells` {(ix, iz): row} as replay.load_cells gives (down, slope and mixedDown columns), `xf` session -> processed (.apply,
    .yaw), `floor_poly` and `walls` ([((ax, az), (bx, bz))]) in the processed frame, `base_mm` the lower floor against the grid's zero
    (floor.baseOffset x 1000; heights above the lower floor = grid mm - base_mm), `align` the alignment dict of the floor extractor (applied,
    pointShare, ...). Never raises: an internal error gives the 'unplaced' block with the error as the reason."""
    diag = {"error": None, "notes": []}
    align = {k: align[k] for k in ("applied", "pointShare", "medianPeak", "wallsUsed", "evidence") if isinstance(align, dict) and k in align}
    try:
        block = _extract(cells, cell, xf, floor_poly, walls, base_mm, align, diag)
    except Exception as exc:     # an extractor failure must never fail a scan
        diag["error"] = "%s: %s" % (type(exc).__name__, exc)
        block = _empty("internal error", align)
    try:
        size = len(json.dumps(block, allow_nan=False, separators=(",", ":")))
    except (TypeError, ValueError) as exc:
        diag["error"], size, block = "unserialisable: %s" % exc, 0, None
    diag["bytes"] = size
    if block is not None and size > MAX_BLOCK_BYTES:
        diag["notes"].append("block over %d bytes" % MAX_BLOCK_BYTES)
        block = None
    return block, diag


def _extract(cells, cell, xf, floor_poly, walls, base_mm, align, diag):
    L = _lv2()
    if not isinstance(cells, dict) or not cells or not _num(cell) or cell <= 0:
        return _empty("no cells", align)
    placed = xf is not None and align.get("applied") in ("live", "processed")
    poly = None
    if floor_poly and len(floor_poly) >= 3 and abs(L._area(floor_poly)) > 0.25:
        poly = list(floor_poly) if L._area(floor_poly) > 0 else list(reversed(floor_poly))
    reasons = []
    base_mm = base_mm if _num(base_mm) else 0.0

    # step 1: samples in the processed frame, heights in metres above the lower floor
    pos, S = {}, {}
    for k, row in cells.items():
        if not (isinstance(k, tuple) and len(k) == 2):
            continue
        keep = [((h - base_mm) / 1000.0, w, kd, t, a) for h, w, kd, t, a in cell_sample(row) if HEIGHT_MIN_M <= (h - base_mm) / 1000.0 <= HEIGHT_MAX_M]
        if not keep:
            continue
        if placed and poly is not None:
            x, z = xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell)
            if not (L._in_poly(poly, x, z) or L._poly_edge_dist(poly, (x, z)) <= POLY_GROW_M):
                continue
            pos[k] = (x, z)
        S[k] = keep
    if not S:
        return _empty("no ceiling cells", align)
    flat1 = {k: v[0][0] * 1000.0 for k, v in S.items() if len(v) == 1 and v[0][2] == "d"}
    noise = _noise_mm(flat1)
    levels = find_levels([(h * 1000.0, w) for v in S.values() for h, w, kd, _, _ in v if kd == "d"], noise)
    if not levels:
        return _empty("no ceiling level", align)
    n_flat = sum(c for _, c in levels)
    join = max(LEVEL_JOIN_MM, 3 * noise)
    # spec 4.4: the main ceiling is the HIGHEST level holding the share or the area (not the largest: a wide low panel under a strip of slab is a drop)
    big = [lv for lv in levels if lv[1] >= max(MAIN_MIN_CELLS, MAIN_MIN_SHARE * n_flat)]
    main_mm, main_cells = max(big) if big else max(levels, key=lambda lv: lv[1])
    if not big:
        reasons.append("no level holds the main-ceiling share")
    cell_area = cell * cell
    observed_area = len(S) * cell_area
    block = {"version": BLOCK_VERSION, "analysis": ANALYSIS, "frame": "processed", "unplaced": not (placed and poly is not None), "alignment": align,
             "main": {"height": _r(main_mm / 1000), "cells": main_cells, "area": _r(main_cells * cell_area, 2), "noiseMad": _r(noise / 1000),
                      "observedArea": _r(observed_area, 2)},
             "levels": [{"height": _r(h / 1000), "drop": _r((main_mm - h) / 1000), "cells": c, "area": _r(c * cell_area, 2)} for h, c in levels],
             "walls": [], "frameFit": None, "openFrames": [], "mouldings": None, "cornerPanels": [], "cornerProbe": [], "lowZones": [], "areas": [], "rejected": [],
             "unknownShare": None, "confidence": "LOW", "reasons": reasons}
    if block["unplaced"]:
        reasons.append("unplaced: no usable alignment or floor polygon, levels only")
        return block
    block["unknownShare"] = _r(max(0.0, 1.0 - observed_area / abs(L._area(poly))), 3)

    # steps 2-3: wall frames and the per-wall cross-sections
    segs = [(a, b) for a, b in walls if math.hypot(b[0] - a[0], b[1] - a[1]) >= 0.15]
    frames = [_wall_frame(a, b, poly) for a, b in segs]
    perim = sum(f[3] for f in frames if f[3] >= WALL_MIN_LEN_M)
    c_, s_ = (math.cos(xf.yaw), math.sin(xf.yaw)) if hasattr(xf, "yaw") else (1.0, 0.0)
    per_wall = [[] for _ in frames]       # (key, along, distance) of the cells nearest to each straight wall
    near_d = {}
    for k, (x, z) in pos.items():
        best = None
        for wi, (o, u, n, ln) in enumerate(frames):
            t = (x - o[0]) * u[0] + (z - o[1]) * u[1]
            tc = max(0.0, min(ln, t))
            dd = math.hypot(x - o[0] - u[0] * tc, z - o[1] - u[1] * tc)
            if best is None or dd < best[0]:
                best = (dd, wi, t, (x - o[0]) * n[0] + (z - o[1]) * n[1])
        if best is not None:
            near_d[k] = best[0]
            if best[0] <= PROFILE_MAX_M + 0.2:
                per_wall[best[1]].append((k, best[2], best[3]))
    wall_out = [_wall(wi, f[3], per_wall[wi], S, main_mm, c_, s_, f[2]) for wi, f in enumerate(frames) if f[3] >= WALL_MIN_LEN_M]
    block["walls"] = [{k: v for k, v in w.items() if not k.startswith("_")} for w in wall_out]
    _frame_fit(block, wall_out, perim, near_d, S, main_mm, join, reasons)
    levels_p = find_levels([(h * 1000.0, w) for v in S.values() for h, w, kd, _, _ in v], noise)    # down and slope cells: the patch levels
    _corners(block, S, pos, cell, poly, xf, cells, main_mm, base_mm, join, reasons)
    _patches(block, S, pos, cell, cell_area, levels_p, main_mm, join, wall_out, frames, reasons, cells, base_mm, near_d if block["cornerPanels"] else None)
    _corner_patches(block, poly)
    _open_frames(block, wall_out, frames, reasons)
    fr = block["frameFit"]
    if fr:
        block["confidence"] = fr["confidence"]
    elif block["unknownShare"] < 0.5:
        block["confidence"] = "MEDIUM"
    else:
        reasons.append("ceiling mostly unobserved (%.0f%%)" % (block["unknownShare"] * 100))
    if align.get("applied") == "live":
        reasons.append("wall distances use the live placement: widths carry its horizontal error (LV-2 Rev 4 caveat)")
    return block


def _wall(wi, ln, items, S, main_mm, c, s, inward):
    """The cross-section of one wall. `items` [(key, along, d)] of the cells nearest to it; `inward` its inward normal (processed frame)."""
    bins, slice_obs, pool = {}, {}, []
    crown, crown_obs = {}, {}
    skip = CROWN_CORNER_SKIP_M if ln >= 2.2 else ALONG_MARGIN_M
    main_m = main_mm / 1000.0
    for k, t, d in items:
        if not (ALONG_MARGIN_M <= t <= ln - ALONG_MARGIN_M):
            continue
        sl = int((t - ALONG_MARGIN_M) / SLICE_M)
        in_crown = skip <= t <= ln - skip
        for h, w, kd, tilt, az in S[k]:
            if -0.05 <= d <= OBS_ZONE_M:
                slice_obs[sl] = slice_obs.get(sl, 0) + 1
                if in_crown:
                    crown_obs[sl] = crown_obs.get(sl, 0) + 1
            if 0 <= d <= PROFILE_MAX_M:
                facing = None
                if kd == "s" and az is not None:
                    a = math.radians(az)
                    sx, sz = math.sin(a), math.cos(a)          # azimuth 0 = +Z, +90 = +X (LevelGridMath.swift), session frame -> processed
                    facing = (c * sx + s * sz) * inward[0] + (-s * sx + c * sz) * inward[1]
                bins.setdefault(int(d / BIN_M), []).append((h, kd, facing, sl))
                if in_crown and d <= CROWN_ZONE_M:
                    crown.setdefault(int(d / BIN_M), []).append((h, kd, facing, sl))
                if abs(h - main_m) <= 0.05 and d >= 0.30:
                    pool.append(h)
    n_slices = max(1, int((ln - 2 * ALONG_MARGIN_M) / SLICE_M))
    observed = min(1.0, sum(1 for v in slice_obs.values() if v >= SLICE_MIN_SAMPLES) / n_slices)
    out = {"id": wi, "length": _r(ln, 3), "observed": _r(observed, 3), "state": "unobserved"}
    local = _median(pool) if len(pool) >= 30 else main_m
    out["crownMoulding"] = _crown(crown, crown_obs, local)
    nb = int(PROFILE_MAX_M / BIN_M)
    ds = [(i + 0.5) * BIN_M for i in range(nb)]
    drop = [local - _median([h for h, _, _, _ in bins[i]]) if len(bins.get(i, [])) >= BIN_MIN_SAMPLES else None for i in range(nb)]
    if observed < OBSERVED_MIN or sum(1 for x in drop if x is not None) < 6:
        return out
    far = [x for d_, x in zip(ds, drop) if x is not None and FAR_ZONE_M[0] <= d_ <= FAR_ZONE_M[1]]
    if len(far) >= 3 and _median(far) >= FRAME_DROP_MIN_M:
        out.update(state="lowZone", drop=_r(_median(far)))
        return out
    facing = _facing_share(bins, MOULD_ZONE_M + 0.05)
    run = _ledge_run(drop, ds)
    if run is not None:
        i0, i1 = run
        D = _median([drop[i] for i in range(i0, i1 + 1) if drop[i] is not None])
        while i1 > i0 and (drop[i1] is None or drop[i1] < LEDGE_END_SHARE * D):      # a bin on the inner slope that the flatness tolerance let in
            i1 -= 1
        share = _band_slices(bins, local, D, i0, i1)
        out["bandShare"] = _r(share, 3)
        if share >= BAND_SLICE_SHARE_MIN and D <= FRAME_DROP_MAX_M:
            _fit_band(out, ds, drop, i0, i1, D, facing)
            return out
        out["note"] = "lowered bins on %.0f%% of the observed slices only" % (share * 100)
    # no ledge: moulding, a wide ramp (cove or a FULL slope), or flat
    early = [(d_, x) for d_, x in zip(ds, drop) if x is not None and SKIP_NEAR_M <= d_ <= 0.45]
    rise = max((x for d_, x in early if d_ <= 0.30), default=0.0)
    if rise >= RAMP_RISE_MIN_M:
        up = [d_ for d_, x in early if x > MAIN_TOL_M]
        run_m = max(0.0, (max(up) + BIN_M / 2 - SKIP_NEAR_M) if up else 0.0)
        out["ramp"] = {"rise": _r(rise), "run": _r(run_m), "roomFacing": None if facing is None else _r(facing, 2)}
        if run_m <= MOULD_ZONE_M + BIN_M and rise <= MOULD_RISE_MAX_M and (facing is None or facing >= MOULD_FACING_MIN):
            out["state"] = "moulding"
        elif rise > FULL_RAMP_RISE_MAX_M:
            out["state"] = "other"         # a soffit, a stair underside, a lowered object: not a ramp to the main ceiling of a frame
        elif FULL_RAMP_RISE_MIN_M <= rise and run_m >= FULL_RAMP_RUN_MIN_M and facing is not None and facing < MOULD_FACING_MIN:
            out.update(state="ramp", drop=_r(rise))        # a slope from the wall down to a plane: a FULL-slope band (LV-5e)
        else:
            out["state"] = "cove"
        return out
    out["state"] = "flat"
    return out


def _crown(crown, crown_obs, local):
    """LV-5a Rev 5: the crown moulding (cornice) of a wall from its room-facing slope cells within CROWN_ZONE_M, away from the corner legs: `run` = the
    distance from the wall line to the end of the last slope bin (bins of 5 cm, one gap bridged; carries the placement spread), `rise` = the largest
    median drop below the wall's main ceiling of its bins from the second bin on (slope and flat samples not further than CROWN_DROP_MAX_M below main:
    the wall's own points are excluded), `observed` = the share of the observed slices that hold room-facing slope cells. None under
    CROWN_MIN_SLICE_SHARE."""
    n_obs = sum(1 for v in crown_obs.values() if v >= SLICE_MIN_SAMPLES)
    if not n_obs:
        return None
    ok = lambda h: -0.03 <= local - h <= CROWN_DROP_MAX_M
    slope_bins = {i: [x for x in v if x[1] == "s" and x[2] is not None and x[2] >= CROWN_FACING_MIN and ok(x[0])] for i, v in crown.items()}
    with_slope = sorted(i for i, v in slope_bins.items() if len(v) >= BIN_MIN_SAMPLES)
    if not with_slope:
        return None
    slices = {x[3] for v in slope_bins.values() for x in v}
    observed = min(1.0, len(slices) / n_obs)
    if observed < CROWN_MIN_SLICE_SHARE:
        return None
    i0 = with_slope[0]
    i1 = i0
    for i in with_slope[1:]:
        if i - i1 <= 2:
            i1 = i
    rises = [local - _median([x[0] for x in crown[i] if ok(x[0])]) for i in range(1, i1 + 2) if len([x for x in crown.get(i, []) if ok(x[0])]) >= BIN_MIN_SAMPLES]
    return {"run": _r((i1 + 1) * BIN_M, 3), "rise": _r(max(0.0, max(rises, default=0.0)), 3), "observed": _r(observed, 3)}


def _facing_share(bins, zone):
    """Share of the slope cells within `zone` of the wall that face the room (None under 5 slope cells)."""
    n = f = 0
    for i, v in bins.items():
        if (i + 0.5) * BIN_M <= zone:
            for _, kd, facing, _ in v:
                if kd == "s" and facing is not None:
                    n += 1
                    f += facing > 0
    return f / n if n >= 5 else None


def _ledge_run(drop, ds):
    """(i0, i1) of the widest run of bins (a gap of LEDGE_GAP_BINS bridged) with drop >= FRAME_DROP_MIN_M, all within LEDGE_FLAT_TOL_M of the
    run's median, beginning within LEDGE_START_MAX_M of the wall and at least LEDGE_MIN_W_M wide; None when there is none."""
    best = None
    for i0 in range(len(drop)):
        if drop[i0] is None or drop[i0] < FRAME_DROP_MIN_M or ds[i0] < SKIP_NEAR_M or ds[i0] - BIN_M / 2 > LEDGE_START_MAX_M:
            continue
        vals, last, gap = [drop[i0]], i0, 0
        for j in range(i0 + 1, len(drop)):
            x = drop[j]
            if x is not None and x >= FRAME_DROP_MIN_M and abs(x - _median(vals)) <= LEDGE_FLAT_TOL_M:
                vals.append(x)
                last, gap = j, 0
            else:
                gap += 1
                if gap > LEDGE_GAP_BINS:
                    break
        width = (last - i0 + 1) * BIN_M
        if width >= LEDGE_MIN_W_M and (best is None or width > best[2]):
            best = (i0, last, width)
    return (best[0], best[1]) if best else None


def _band_slices(bins, local, D, i0, i1):
    """Share of the along-wall slices (that have bins in the ledge) whose ledge bins sit at the ledge drop: a lamp or a short bulkhead is a few slices."""
    per = {}
    for i in range(i0, i1 + 1):
        for h, _, _, sl in bins.get(i, []):
            per.setdefault(sl, []).append(local - h)
    return sum(1 for v in per.values() if len(v) >= 2 and abs(_median(v) - D) <= LEDGE_FLAT_TOL_M) / len(per) if per else 0.0


def _fit_band(out, ds, drop, i0, i1, D, facing):
    """The cross-section of a ledge band: outer slope or riser, ledge, inner edge (spec 5.3: run = (d90 - d10) / 0.8, width = d50 + run / 2)."""
    # height recovered 10 % / 50 % / 90 % of the drop = the drop falls to 0.9 D / 0.5 D / 0.1 D; the riser's own shadow (unobserved bins) is bridged
    x90, x50, x10 = (_interp_cross(ds, drop, f * D, i1, INNER_GAP_BINS) for f in (0.9, 0.5, 0.1))
    if x50 is None:       # the ledge never returns to the main ceiling inside the window (or before another wall): a lowered zone, not a band
        out.update(state="lowZone", drop=_r(D), note="the ledge does not return to the main ceiling within %.1f m of this wall" % PROFILE_MAX_M)
        return
    inner_seen = not x50[1]
    t50 = x50[0]
    run_in = (x10[0] - x90[0]) / 0.8 if (x10 is not None and x90 is not None and not x10[1] and not x90[1]) else 0.0
    run_in = run_in if run_in >= SLOPE_RUN_MIN_M else 0.0
    inner_start = t50 - run_in / 2
    lead = [(ds[i], drop[i]) for i in range(i0) if drop[i] is not None and ds[i] >= SKIP_NEAR_M]
    first = next(((ds[i], drop[i]) for i in range(i0 + 1) if drop[i] is not None and ds[i] >= SKIP_NEAR_M), None)
    run_out, outer = 0.0, "riser"
    if lead and lead[0][1] > D + LEDGE_FLAT_TOL_M:
        outer = "moulding"            # lower than the ledge next to the wall: a crown moulding in front of it, not part of the profile
    elif lead:
        # a slope from the wall: the profile starts at the wall at drop 0 (LV-8d), so where the drop reaches 90 % of D is 0.9 of its run; the first bins
        # next to the wall (moulding, corner blending) are not read for it
        pts = [(d_, x) for d_, x in zip(ds[:i0 + 1], drop[:i0 + 1]) if x is not None and d_ >= SKIP_NEAR_M]
        cross = None
        for (d0, x0), (d1, x1) in zip(pts, pts[1:]):
            if x0 < 0.9 * D <= x1 and x1 > x0:
                cross = d0 + (0.9 * D - x0) / (x1 - x0) * (d1 - d0)
                break
        if cross is not None and cross / 0.9 >= SLOPE_RUN_MIN_M:
            run_out, outer = cross / 0.9, "slope"
        else:
            outer = "slopeUnresolved"
    elif first is not None and first[0] - BIN_M / 2 > SKIP_NEAR_M + BIN_M:
        outer = "unobserved"
    ledge = max(0.0, inner_start - run_out)
    profile = [{"run": _r(run_out, 3), "drop": _r(D, 3)}, {"run": _r(ledge, 3), "drop": _r(D, 3)}]
    if run_in:
        profile.append({"run": _r(run_in, 3), "drop": 0.0})
    out.update(state="band", drop=_r(D, 3), profile=profile, ledge=_r(ledge, 3), run=_r(run_out, 3), innerRun=_r(run_in, 3), outer=outer,
               width=_r(t50 + run_in / 2, 3), innerObserved=inner_seen, roomFacing=None if facing is None else _r(facing, 2))
    bad = profile_issues(profile)
    if bad:
        out["profileIssues"] = bad


def profile_issues(profile):
    """LV-8d 2 rules on a [{run, drop}] list: [] when valid, else reason codes (EMPTY, TOO_MANY, RUN_RANGE, NO_WIDTH, DOUBLE_RISER, NO_DROP, SLOPE_ANGLE)."""
    if not profile:
        return ["EMPTY"]
    out = []
    if len(profile) > 8:
        out.append("TOO_MANY")
    if any(e["run"] != 0 and e["run"] < 0.02 for e in profile):
        out.append("RUN_RANGE")
    if sum(e["run"] for e in profile) <= 0:
        out.append("NO_WIDTH")
    if any(profile[i]["run"] == 0 and profile[i + 1]["run"] == 0 for i in range(len(profile) - 1)) or (profile[0]["run"] == 0 and profile[0]["drop"] == 0):
        out.append("DOUBLE_RISER")
    if max(e["drop"] for e in profile) < 0.02:
        out.append("NO_DROP")
    prev = 0.0
    for e in profile:
        if e["run"] > 0 and e["drop"] != prev:
            ang = math.degrees(math.atan2(abs(e["drop"] - prev), e["run"]))
            if not SLOPE_ANGLE_RANGE_DEG[0] <= ang <= SLOPE_ANGLE_RANGE_DEG[1]:
                out.append("SLOPE_ANGLE")
        prev = e["drop"]
    return out


def _frame_fit(block, wall_out, perim, near_d, S, main_mm, join, reasons):
    """Spec 5.4-5.6: the room frame from the walls that have a band. The band walls are grouped by drop (within FRAME_DROP_AGREE_M): the group with
    the most observed length is the candidate. Walls bordering a lowered zone are not part of the perimeter test."""
    bands = [w for w in wall_out if w["state"] == "band"]
    reading = [w for w in wall_out if w["state"] in ("band", "flat", "moulding", "cove", "ramp", "other")]
    lowz = [w for w in wall_out if w["state"] == "lowZone"]
    mould = [w for w in wall_out if w["state"] == "moulding"]
    if mould:
        block["mouldings"] = {"walls": len(mould), "run": _r(_median([w["ramp"]["run"] for w in mould]), 3),
                              "rise": _r(_median([w["ramp"]["rise"] for w in mould]), 3)}
    obs = lambda ws: sum(w["length"] * w["observed"] for w in ws)
    block["wallStates"] = {st: sum(1 for w in wall_out if w["state"] == st) for st in ("band", "flat", "moulding", "cove", "ramp", "lowZone", "other", "unobserved")}
    if lowz:
        reasons.append("%d wall(s) border a lowered zone (%.1f m observed): not a band" % (len(lowz), obs(lowz)))
    if not bands:
        reasons.append("no wall shows a lowered band at the wall")
        return
    groups = [[v for v in bands if abs(v["drop"] - w["drop"]) <= FRAME_DROP_AGREE_M / 2] for w in bands]
    group = max(groups, key=lambda g: (obs(g), len(g)))
    share = obs(group) / obs(reading)
    perim_obs = (obs(reading) + obs(lowz)) / perim if perim else 0.0
    drops = [w["drop"] for w in group]
    spread = max(drops) - min(drops)
    centre = sum(1 for k, v in S.items() if near_d.get(k, 0) >= CENTRE_DIST_M and any(kd == "d" and abs(h * 1000 - main_mm) <= join for h, _, kd, _, _ in v))
    shapes = {}
    for w in group:
        shapes.setdefault(len(w["profile"]), []).append(w)
    members = max(shapes.values(), key=obs)
    prof = [{"run": _r(_median([w["profile"][i]["run"] for w in members]), 3), "drop": _r(_median([w["profile"][i]["drop"] for w in members]), 3)}
            for i in range(len(members[0]["profile"]))]
    widths = [sum(e["run"] for e in w["profile"]) for w in members]
    fit = {"profile": prof, "width": _r(sum(e["run"] for e in prof), 3), "drop": _r(max(e["drop"] for e in prof), 3),
           "run": _r(prof[0]["run"], 3) if prof[0]["run"] > 0 else None, "ledge": _r(prof[1]["run"], 3), "walls": [w["id"] for w in members],
           "wallShare": _r(share, 3), "perimeterObserved": _r(perim_obs, 3), "dropSpread": _r(spread, 3), "widthSpread": _r(max(widths) - min(widths), 3),
           "ledgeSpread": _r(max(w["ledge"] for w in members) - min(w["ledge"] for w in members), 3), "profileIssues": profile_issues(prof), "frame": frame_repr(prof)}
    why = []
    gaps = [w for w in reading if w not in group and w["state"] in ("flat", "moulding") and w["length"] * w["observed"] >= FRAME_GAP_MIN_M]
    if gaps:
        why.append("%d observed wall(s) of %.1f m show no band (open frame, not a whole-room frame)" % (len(gaps), obs(gaps)))
    if share < FRAME_WALL_SHARE:
        why.append("bands of one drop on %.0f%% of the observed perimeter (< %.0f%%)" % (share * 100, FRAME_WALL_SHARE * 100))
    if len(group) < len(bands):
        why.append("%d other band wall(s) at another drop" % (len(bands) - len(group)))
    if centre < CENTRE_MIN_CELLS:
        why.append("no flat main-level patch away from the walls (%d cells)" % centre)
    if perim_obs < PERIMETER_OBSERVED_MIN:
        why.append("%.0f%% of the perimeter observed (< %.0f%%)" % (perim_obs * 100, PERIMETER_OBSERVED_MIN * 100))
    if why:
        reasons.append("bands on %d wall(s), not a frame: %s" % (len(group), "; ".join(why)))
        block["frameCandidate"] = dict(fit, why=why, confidence="LOW")
        return
    ok = perim_obs >= HIGH_PERIMETER and spread <= HIGH_DROP_SPREAD_M
    block["frameFit"] = dict(fit, confidence="MEDIUM" if ok else "LOW")     # offline first version: never HIGH (nothing calibrated on a tape yet)
    reasons.append("frame from %d wall(s)" % len(members))


def _patches(block, S, pos, cell, cell_area, levels, main_mm, join, wall_out, frames, reasons, cells=None, base_mm=0.0, near_d=None):
    """Lowered flat down cells (every level at least FRAME_DROP_MIN_M below main): spatial components of at least PATCH_MIN_CELLS cells (1-cell gaps
    bridged). A patch of PATCH_FREE_MAX_M2 or less that touches no wall is a lamp or fixture (rejected, kept as evidence); a patch of LOWZONE_MIN_M2 or
    more is a lowered zone; one inside a frame band is the band; the rest are `ceilingAreas` candidates (bulkheads)."""
    L = _lv2()
    segs = [(f[0], (f[0][0] + f[1][0] * f[3], f[0][1] + f[1][1] * f[3])) for f in frames]
    band_ids = {w["id"] for w in wall_out if w["state"] == "band"}
    main_hash = {}
    for k, v in S.items():      # the flat main-ceiling cells (position hash, 0.1 m buckets) for the edge profiles
        if k in pos and any(kd == "d" and abs(h * 1000.0 - main_mm) <= join for h, _, kd, _, _ in v):
            main_hash.setdefault((int(math.floor(pos[k][0] / 0.1)), int(math.floor(pos[k][1] / 0.1))), []).append(pos[k])
    by_level = {}
    near_d = near_d or {}
    for k, v in S.items():
        if k not in pos:
            continue
        for h, _, kd, _, _ in v:
            if kd == "s" and near_d.get(k, 9.0) <= PATCH_CROWN_M and main_mm / 1000.0 - h <= CROWN_DROP_MAX_M:      # Rev 5: slope cells at a wall are the crown moulding, not part of a lowered patch (a cornice would join the corner panels into a ring)
                continue
            li = min(range(len(levels)), key=lambda q: abs(h * 1000.0 - levels[q][0]))
            if abs(h * 1000.0 - levels[li][0]) <= join and (main_mm - levels[li][0]) / 1000.0 >= FRAME_DROP_MIN_M:
                by_level.setdefault(li, set()).add(k)
    for li, kset in sorted(by_level.items()):
        grown = {(i + a, j + b) for i, j in kset for a in (-1, 0, 1) for b in (-1, 0, 1)}
        for comp in L._components(grown):
            cc = [p for p in comp if p in kset]
            if len(cc) < PATCH_MIN_CELLS:
                continue
            pts = [pos[p] for p in cc]
            area = len(cc) * cell_area
            hs = [(h, kd) for p in cc for h, _, kd, _, _ in S[p] if abs(h * 1000 - levels[li][0]) <= join]
            level_m = _median([h for h, _ in hs])
            contact = sum(1 for p in pts if min(L._seg_dist(p, a, b) for a, b in segs) <= NEAR_WALL_M) / len(pts)
            rect = _min_rect(pts)
            ring = _ring_level(set(cc), S, cell, level_m)
            rec = {"level": _r(level_m), "area": _r(area, 2), "cells": len(cc), "slopeShare": _r(sum(1 for _, kd in hs if kd == "s") / len(hs), 2), "dropMain": _r(main_mm / 1000.0 - level_m),
                   "dropLocal": None if ring is None else _r(ring - level_m), "wallContact": _r(contact, 2),
                   "centre": [_r(sum(p[0] for p in pts) / len(pts), 2), _r(sum(p[1] for p in pts) / len(pts), 2)]}
            edge = _edge_profile(cc, pos, S, level_m, main_mm / 1000.0, cell, main_hash)
            if edge:
                rec["edge"] = edge
            fl = _floor_share(cc, cells, base_mm)
            if fl:
                rec["floor"] = fl
            if rect:
                rec["footprint"] = [[_r(x, 3), _r(z, 3)] for x, z in rect[0]]
                rec["size"] = [_r(rect[1], 3), _r(rect[2], 3)]
            rec["candidate"] = _area_candidate(rec, edge)
            if area >= LOWZONE_MIN_M2 and (rect is None or rect[2] >= 0.8):
                block["lowZones"].append(rec)
            elif contact < 0.15 and area < PATCH_FREE_MAX_M2:
                rec["reason"] = "free-standing, under %.1f m2: lamp or fixture" % PATCH_FREE_MAX_M2
                block["rejected"].append(rec)
            elif block["frameFit"] and band_ids and _inside_band(cc, pos, frames, band_ids, wall_out):
                rec["reason"] = "inside a frame band"
                block["rejected"].append(rec)
            else:
                rec["confidence"] = "MEDIUM" if contact >= 0.3 and area >= 0.15 and ring is not None else "LOW"
                block["areas"].append(rec)
    for key in ("lowZones", "areas", "rejected"):
        block[key] = sorted(block[key], key=lambda r: -r["area"])[:12]


def _floor_share(cc, cells, base_mm):
    """Shares {lower, raised, unknown} of the patch's cells by the floor under them (the grid's up class, heights above the LOWER floor): the ceiling of a
    raised side (kitchen, entrance) is read against its own floor. None without cells."""
    if not cells or not cc:
        return None
    lo = ra = 0
    for p in cc:
        row = cells.get(p) or {}
        n, mm, mad = row.get("upCount"), row.get("upMedianMm"), row.get("upMadMm")
        if _num(n) and n >= CELL_MIN_COUNT and _num(mm) and _num(mad) and mad <= CELL_MAD_MAX_MM:
            if (mm - base_mm) / 1000.0 >= FLOOR_RAISED_MIN_M:
                ra += 1
            else:
                lo += 1
    n = len(cc)
    return {"lower": _r(lo / n, 3), "raised": _r(ra / n, 3), "unknown": _r(1 - (lo + ra) / n, 3)}


def frame_repr(profile):
    """The plain `ceilingFrame` (width, elevation, optional CHAMFER) that equals a profile, per LV-8d section 1: [{0,D},{W,D}] is the tray, [{0,D},{L,D},{r,0}] the
    chamfer tray (width L + r, run r); None for any other shape (then only `profile` expresses it)."""
    p = profile or []
    if len(p) == 2 and p[0]["run"] == 0 and p[0]["drop"] == p[1]["drop"] > 0:
        return {"width": _r(p[1]["run"], 3), "elevation": _r(p[0]["drop"], 3)}
    if len(p) == 3 and p[0]["run"] == 0 and p[0]["drop"] == p[1]["drop"] > 0 and p[2]["drop"] == 0 and 0.02 <= p[2]["run"]:
        r = p[2]["run"]
        if 5.0 <= math.degrees(math.atan2(p[0]["drop"], r)) <= 85.0:
            return {"width": _r(p[1]["run"] + r, 3), "elevation": _r(p[0]["drop"], 3), "transition": {"kind": "CHAMFER", "run": _r(r, 3)}}
    return None


def _area_candidate(rec, edge):
    """The `ceilingAreas` entry (polygon + CHAMFER) that expresses a lowered patch TODAY: the oriented footprint, `elevation` = the drop below the local ceiling
    (else main), `transition` CHAMFER with the measured slope run on the free edges (the engine slopes only edges that are not on a wall). None without a footprint."""
    if "footprint" not in rec:
        return None
    drop = rec["dropLocal"] if rec.get("dropLocal") else rec["dropMain"]
    cand = {"kind": "polygon", "polygon": rec["footprint"], "elevation": _r(drop, 3)}
    run = edge["run"] if edge and edge.get("run") else None
    if run and run >= 0.02 and 5.0 <= math.degrees(math.atan2(drop, run)) <= 85.0:
        cand["transition"] = {"kind": "CHAMFER", "run": _r(run, 3)}
    return cand


def _chain_order(ids, frames):
    """Wall ids of one chain in walking order with the walking direction: [(id, p, q)] with p -> q the segment in processed coordinates, or None when
    the walls do not form one simple open path (a T, a closed ring)."""
    ends = {}
    for wi in ids:
        o, u, n, ln = frames[wi]
        ends[wi] = (o, (o[0] + u[0] * ln, o[1] + u[1] * ln))
    near = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1]) <= CHAIN_JOIN_M
    nb = {wi: [(wj, i, j) for wj in ids if wj != wi for i in (0, 1) for j in (0, 1) if near(ends[wi][i], ends[wj][j])] for wi in ids}
    if any(len({x[0] for x in v}) > 2 for v in nb.values()):
        return None
    start = next((wi for wi in ids if len({x[0] for x in nb[wi]}) <= 1), None)
    if start is None:
        return None
    first_free = 0 if not nb[start] else (1 if nb[start][0][1] == 0 else 0)
    out, seen, cur, ent = [], set(), start, first_free
    while cur is not None and cur not in seen:
        seen.add(cur)
        p, q = ends[cur][ent], ends[cur][1 - ent]
        out.append((cur, p, q))
        nxt = next(((wj, j) for wj, i, j in nb[cur] if i == 1 - ent and wj not in seen), None)
        cur, ent = (nxt[0], nxt[1]) if nxt else (None, 0)
    return out if len(out) == len(ids) else None


def _chain_polygon(order, frames, width):
    """The band along a chain as a polygon (outer points on the walls, inner points `width` inside, mitred between walls); None under a bad corner."""
    k = len(order)
    outer, inner = [], []
    ns = [frames[wi][2] for wi, _, _ in order]
    for i, (wi, p, q) in enumerate(order):
        if i == 0:
            outer.append(p)
            inner.append((p[0] + ns[0][0] * width, p[1] + ns[0][1] * width))
        else:
            q0 = order[i - 1][2]
            m = ((q0[0] + p[0]) / 2, (q0[1] + p[1]) / 2)
            outer.append(m)
            n0, n1 = ns[i - 1], ns[i]
            c = 1 + n0[0] * n1[0] + n0[1] * n1[1]          # miter: offset by width along (n0 + n1) / (1 + n0.n1)
            if c < 0.2:
                return None
            inner.append((m[0] + (n0[0] + n1[0]) * width / c, m[1] + (n0[1] + n1[1]) * width / c))
    q = order[-1][2]
    outer.append(q)
    inner.append((q[0] + ns[-1][0] * width, q[1] + ns[-1][1] * width))
    return [[_r(x, 3), _r(z, 3)] for x, z in outer + inner[::-1]]


def _open_frames(block, wall_out, frames, reasons):
    """LV-5a Rev 3: a frame along a CHAIN of walls (not around the whole polygon). The band walls (state `band`: slope or riser at the wall, a ledge, a return
    to main) are joined where their end points meet (CHAIN_JOIN_M) and agree on the drop (CHAIN_DROP_AGREE_M); a chain with at least OPEN_CHAIN_MIN_M observed
    wall length is an `openFrames` entry with its own cross-section [{run, drop}], the states of the walls at its two ends (`breaks`: the walls that carry
    no band, e.g. a kitchen side) and `area`, the band as a ceilingAreas polygon (the closest thing the schema holds today). Empty when the whole-room
    `frameFit` was offered. A lowered ZONE (drop that never returns to main: state `lowZone`) is never a band, so a uniform lowered ceiling is not read here."""
    block["openFrames"] = []
    if block.get("frameFit"):
        return
    by = {w["id"]: w for w in wall_out}
    bands = [w["id"] for w in wall_out if w["state"] == "band" and not w.get("profileIssues") and w.get("bandShare", 0) >= OPEN_BAND_SHARE_MIN]
    if not bands:
        return
    parent = {i: i for i in bands}
    find = lambda i: i if parent[i] == i else find(parent[i])
    ends = {}
    for wi in bands:
        o, u, n, ln = frames[wi]
        ends[wi] = (o, (o[0] + u[0] * ln, o[1] + u[1] * ln))
    for a in bands:
        for b in bands:
            if a < b and abs(by[a]["drop"] - by[b]["drop"]) <= CHAIN_DROP_AGREE_M and any(
                    math.hypot(p[0] - q[0], p[1] - q[1]) <= CHAIN_JOIN_M for p in ends[a] for q in ends[b]):
                parent[find(a)] = find(b)
    groups = {}
    for wi in bands:
        groups.setdefault(find(wi), []).append(wi)
    obs = lambda ids: sum(by[i]["length"] * by[i]["observed"] for i in ids)
    for ids in sorted(groups.values(), key=lambda g: -obs(g)):
        if obs(ids) < OPEN_CHAIN_MIN_M:
            continue
        shapes = {}
        for i in ids:
            shapes.setdefault(len(by[i]["profile"]), []).append(i)
        mem = max(shapes.values(), key=obs)
        prof = [{"run": _r(_median([by[i]["profile"][k]["run"] for i in mem]), 3), "drop": _r(_median([by[i]["profile"][k]["drop"] for i in mem]), 3)}
                for k in range(len(by[mem[0]]["profile"]))]
        drops = [by[i]["drop"] for i in ids]
        widths = [sum(e["run"] for e in by[i]["profile"]) for i in mem]
        order = _chain_order(ids, frames)
        touching = [w["id"] for w in wall_out if w["id"] not in ids and any(
            math.hypot(p[0] - q[0], p[1] - q[1]) <= CHAIN_JOIN_M for i in ids for p in ends[i]
            for q in ((frames[w["id"]][0]), (frames[w["id"]][0][0] + frames[w["id"]][1][0] * frames[w["id"]][3], frames[w["id"]][0][1] + frames[w["id"]][1][1] * frames[w["id"]][3])))]
        width = _r(sum(e["run"] for e in prof), 3)
        rec = {"walls": [i for i, _, _ in order] if order else sorted(ids), "ordered": order is not None, "length": _r(sum(by[i]["length"] for i in ids), 3),
               "observedLength": _r(obs(ids), 3), "drop": _r(_median(drops), 3), "dropSpread": _r(max(drops) - min(drops), 3), "profile": prof, "width": width,
               "ledge": _r(prof[1]["run"], 3) if len(prof) > 1 else None, "run": _r(prof[0]["run"], 3) if prof[0]["run"] > 0 else None,
               "innerRun": _r(prof[2]["run"], 3) if len(prof) > 2 else 0.0, "widthSpread": _r(max(widths) - min(widths), 3),
               "profileMembers": sorted(mem), "breaks": [{"wall": i, "state": by[i]["state"]} for i in sorted(touching) if i in by],
               "profileIssues": profile_issues(prof), "frame": frame_repr(prof), "confidence": "MEDIUM" if obs(ids) >= CHAIN_MEDIUM_M and max(drops) - min(drops) <= CHAIN_DROP_AGREE_M else "LOW"}
        if order:
            poly = _chain_polygon(order, frames, width)
            if poly:
                area = {"kind": "polygon", "polygon": poly, "elevation": rec["drop"]}
                if rec["innerRun"] >= 0.02:
                    area["transition"] = {"kind": "CHAMFER", "run": rec["innerRun"]}
                rec["area"] = area
        block["openFrames"].append(rec)
    if block["openFrames"]:
        reasons.append("open frame: %d chain(s) of band walls (not a whole-room frame)" % len(block["openFrames"]))


def _unit(p, q):
    d = math.hypot(q[0] - p[0], q[1] - p[1])
    return ((q[0] - p[0]) / d, (q[1] - p[1]) / d, d) if d > 1e-9 else None


def _onset(samples, n_slices=30):
    """Distance along a wall from its corner where wall-side samples begin: the first 5 cm slice that starts a window of ONSET_WINDOW slices with
    ONSET_NEED holding a sample; None when there is none. `samples` = along-wall distances of the cells within the moulding strip."""
    have = [0] * (n_slices + ONSET_WINDOW)
    for t in samples:
        q = int(t / BIN_M)
        if 0 <= q < n_slices:
            have[q] = 1
    for q in range(n_slices):
        if sum(have[q:q + ONSET_WINDOW]) >= ONSET_NEED:
            return _r(q * BIN_M, 3)
    return None


def _corners(block, S, pos, cell, poly, xf, cells, main_mm, base_mm, join, reasons):
    """LV-5a Rev 5: the corners of the owner's salon. The ceiling there is NOT a continuous ledge: a profiled crown moulding runs along the walls, leaves them
    at each corner and runs diagonally, and the corner behind it is a flat TRIANGULAR panel at the moulding's lower edge (legs ~0.64 m, ~12 cm below the
    ceiling). For every convex corner of the floor polygon (60-120 deg, both walls >= 1 m) the zone a, b >= 5 cm, a + b <= 0.60 m (a, b = distance
    along the two walls) is read in the corner's own frame:
      cornerProbe: the evidence of every such corner: `observed` (share of the zone's cells with a usable sample), `strong`, `weak` (single-sample down
        cells, count 1-2: far and glancing, evidence only) with `weakDrop`, `onset` = [A, B] (where wall-side samples begin along each wall, from the
        corner; the diagonal moulding leaves none inside the legs) and `patch` (a patch of `_patches` lies in the triangle).
      cornerPanels: a panel read from CELLS: flat cells in the zone 5-25 cm under the corner's own ceiling (ring around the triangle), the lowered level
        reaching 0.3-1.1 m along both walls (leg = max (a + b) of its cells within 15 cm of a wall: exact for equal legs), a triangular fill, the cells
        just outside the hypotenuse back at the ceiling (a plateau that goes on is a lowered zone, not a panel), >= 30 % of the zone observed.
        The `onset` is evidence only and never makes a panel: a corner the phone did not point at has the same onset (checked on flat and cornice
        ceilings with a hole at the corner).
    Never a ceilingFrame band; a patch of `areas` inside a read panel is moved to `rejected`."""
    L = _lv2()
    n = len(poly)
    main_m = main_mm / 1000.0
    cell_area = cell * cell
    zone_cells = max(1.0, 0.5 * (CORNER_ZONE_M - 2 * CORNER_EDGE_M) ** 2 / cell_area)
    weak = []         # (key-free) position and drop of the single-sample down cells
    if isinstance(cells, dict) and xf is not None:
        for k, row in cells.items():
            c = row.get("downCount") if isinstance(row, dict) else None
            mm = row.get("downMedianMm") if isinstance(row, dict) else None
            if _num(c) and 1 <= c < CELL_MIN_COUNT and _num(mm) and HEIGHT_MIN_M <= (mm - base_mm) / 1000.0 <= HEIGHT_MAX_M and isinstance(k, tuple) and len(k) == 2:
                x, z = xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell)
                weak.append((x, z, (mm - base_mm) / 1000.0))
    cx = lambda p, o, e: (p[0] - o[0]) * e[0] + (p[1] - o[1]) * e[1]
    for i in range(n):
        P0, A, B = poly[i], poly[(i + 1) % n], poly[i - 1]
        ua, ub = _unit(P0, A), _unit(P0, B)
        if ua is None or ub is None or min(ua[2], ub[2]) < CORNER_WALL_MIN_M:
            continue
        e1, e2 = (ua[0], ua[1]), (ub[0], ub[1])
        det = e1[0] * e2[1] - e1[1] * e2[0]
        ang = math.degrees(math.acos(max(-1.0, min(1.0, e1[0] * e2[0] + e1[1] * e2[1]))))
        if det <= 0 or not CORNER_ANGLE_DEG[0] <= ang <= CORNER_ANGLE_DEG[1]:
            continue
        nA, nB = (-e1[1], e1[0]), (e2[1], -e2[0])        # inward normals of the two walls (the polygon is counter-clockwise)
        ab = lambda p: (((p[0] - P0[0]) * e2[1] - (p[1] - P0[1]) * e2[0]) / det, (-(p[0] - P0[0]) * e1[1] + (p[1] - P0[1]) * e1[0]) / det)
        zone, ring, outer, flat, strip_a, strip_b = {}, [], [], {}, [], []
        for k, p in pos.items():
            a, b = ab(p)
            if a < -CORNER_SHIFT_M or b < -CORNER_SHIFT_M or a > CORNER_REACH_M + 0.5 or b > CORNER_REACH_M + 0.5:
                continue
            v = S[k]
            for h, w, kd, _, _ in v:
                if abs(h - main_m) <= CROWN_DROP_MAX_M + 0.1 and cx(p, P0, nA) <= ONSET_STRIP_M and cx(p, P0, e1) >= 0:
                    strip_a.append(cx(p, P0, e1))
                if abs(h - main_m) <= CROWN_DROP_MAX_M + 0.1 and cx(p, P0, nB) <= ONSET_STRIP_M and cx(p, P0, e2) >= 0:
                    strip_b.append(cx(p, P0, e2))
            d = [h for h, w, kd, _, _ in v if kd == "d"]
            if a >= CORNER_EDGE_M and b >= CORNER_EDGE_M and a + b <= CORNER_ZONE_M:
                zone[k] = (a, b, d)
            if d and a >= 0.15 and b >= 0.15 and a < CORNER_REACH_M and b < CORNER_REACH_M and a + b >= 1.0:
                ring.extend(h for h in d if abs(h - main_m) <= 0.08)
            if d:
                flat[k] = (a, b, d[0])
        observed = len(zone) / zone_cells
        wk = []
        for x, z, h in weak:
            a, b = ab((x, z))
            if a >= CORNER_EDGE_M and b >= CORNER_EDGE_M and a + b <= CORNER_ZONE_M:
                wk.append(h)
        onset = [_onset(strip_a), _onset(strip_b)]
        probe = {"corner": i, "at": [_r(P0[0], 2), _r(P0[1], 2)], "angle": _r(ang, 1), "observed": _r(min(1.0, observed), 2), "strong": len(zone), "weak": len(wk),
                 "weakDrop": _r(main_m - _median(wk), 3) if len(wk) >= WEAK_MIN_CELLS else None, "onset": onset, "patch": False}
        local = _median(ring) if len(ring) >= CORNER_RING_MIN_CELLS else None
        probe["lowWindow"] = None if local is None else sum(
            1 for (a, b, h) in flat.values() if a + b <= CORNER_REACH_M and CORNER_DROP_RANGE_M[0] <= local - h <= CORNER_DROP_RANGE_M[1])
        panel = None
        if local is not None:
            lows = [h for (a, b, d) in zone.values() for h in d if CORNER_DROP_RANGE_M[0] <= local - h <= CORNER_DROP_RANGE_M[1]]
            if len(lows) >= CORNER_MIN_CELLS and observed >= CORNER_OBSERVED_MIN:
                level = _median(lows)
                pc = {k: (a, b) for k, (a, b, h) in flat.items() if a >= 0.04 and b >= 0.04 and a + b <= CORNER_REACH_M and abs(h - level) <= max(join / 1000.0, 0.025)}
                la = max((a + b for a, b in pc.values() if b <= 0.15), default=None)
                lb = max((a + b for a, b in pc.values() if a <= 0.15), default=None)
                if la is not None and lb is not None and all(CORNER_LEG_RANGE_M[0] <= q <= CORNER_LEG_RANGE_M[1] for q in (la, lb)):
                    fill = len(pc) * cell_area / (la * lb / 2.0)
                    beyond = [h for (a, b, h) in flat.values() if a >= 0.15 and b >= 0.15 and 0.12 <= a / la + b / lb - 1.0 <= 0.45 + 0.1]
                    back = sum(1 for h in beyond if abs(h - local) <= 0.03)
                    if CORNER_FILL_RANGE[0] <= fill <= CORNER_FILL_RANGE[1] and back >= CORNER_OUTSIDE_FLAT_MIN and back >= 0.6 * len(beyond):
                        sh = len(pc) / max(1.0, 0.5 * la * lb / cell_area)
                        panel = {"corner": i, "basis": "cells", "legA": _r(la, 3), "legB": _r(lb, 3), "drop": _r(local - level, 3), "observed": _r(min(1.0, observed), 2),
                                 "confidence": "MEDIUM" if observed >= 0.6 and len(pc) >= 25 else "LOW", "cells": len(pc), "fill": _r(fill, 2)}
                        probe["patch"] = None
        block["cornerProbe"].append(probe)
        if panel:
            panel["at"] = probe["at"]
            block["cornerPanels"].append(panel)
    if block["cornerPanels"]:
        reasons.append("%d corner panel(s) (triangular, at the corners; not a ledge)" % len(block["cornerPanels"]))


def _corner_patches(block, poly):
    """After `_patches`: `cornerProbe[].patch` = a patch of the small-patch detection lies in the corner's triangle (legs of the read panel, else 0.64 m + 0.15
    m); the patch of a panel read from cells is moved from `areas` to `rejected` (it is the panel, not a ceilingAreas candidate)."""
    n = len(poly)
    by_corner = {p["corner"]: p for p in block["cornerPanels"]}
    for pr in block["cornerProbe"]:
        i = pr["corner"]
        P0, A, B = poly[i], poly[(i + 1) % n], poly[i - 1]
        ua, ub = _unit(P0, A), _unit(P0, B)
        det = ua[0] * ub[1] - ua[1] * ub[0]
        legs = (by_corner[i]["legA"], by_corner[i]["legB"]) if i in by_corner else (CORNER_LEG_NOMINAL_M, CORNER_LEG_NOMINAL_M)
        hit = None
        for key in ("areas", "rejected", "lowZones"):
            for rec in list(block[key]):
                c = rec.get("centre")
                if not c:
                    continue
                a = ((c[0] - P0[0]) * ub[1] - (c[1] - P0[1]) * ub[0]) / det
                b = (-(c[0] - P0[0]) * ua[1] + (c[1] - P0[1]) * ua[0]) / det
                if a >= -0.1 and b >= -0.1 and a / (legs[0] + 0.15) + b / (legs[1] + 0.15) <= 1.0 and rec["area"] <= 0.6:
                    hit = rec
                    if i in by_corner and by_corner[i]["basis"] == "cells" and key == "areas":
                        block["areas"].remove(rec)
                        rec["reason"] = "corner panel (see cornerPanels)"
                        block["rejected"].append(rec)
        pr["patch"] = hit is not None


def _edge_profile(cc, pos, S, level_m, main_m, cell, main_hash):
    """The cross-section of the step between a lowered patch and the main ceiling. Every sample between 10 % and 90 % of the drop with flat patch cells and
    flat main cells both within EDGE_REACH_M lies on the way between them: its distance to the nearest patch cell plus its distance to the nearest main
    cell is the centre-to-centre width of the way across. The slope's run is the median of that width less one cell (the two edge cells' centres lie half a
    cell inside their planes); `spread` is the inter-quartile range of the widths. A vertical step leaves few samples (no profile)."""
    drop = main_m - level_m
    if drop < FRAME_DROP_MIN_M:
        return None
    hb = {}
    for p in cc:
        x, z = pos[p]
        hb.setdefault((int(math.floor(x / 0.1)), int(math.floor(z / 0.1))), []).append((x, z))
    reach = int(math.ceil(EDGE_REACH_M / 0.1))
    near = lambda table, x, z: min((math.hypot(x - px, z - pz) for i in range(int(math.floor(x / 0.1)) - reach, int(math.floor(x / 0.1)) + reach + 1)
                                    for j in range(int(math.floor(z / 0.1)) - reach, int(math.floor(z / 0.1)) + reach + 1) for px, pz in table.get((i, j), ())),
                                   default=None)
    r_cells = int(EDGE_REACH_M / cell)
    cset = set(cc)
    cand = {(i + a, j + b) for (i, j) in cc for a in range(-r_cells, r_cells + 1) for b in range(-r_cells, r_cells + 1)} - cset
    gaps, ds1 = [], []
    for q in cand:
        if q not in S or q not in pos:
            continue
        x, z = pos[q]
        if not any(EDGE_FRACTION[0] <= (h - level_m) / drop <= EDGE_FRACTION[1] for h, _, _, _, _ in S[q]):
            continue
        d1, d2 = near(hb, x, z), near(main_hash, x, z)
        if d1 is not None and d2 is not None and d1 <= EDGE_REACH_M and d2 <= EDGE_REACH_M:
            gaps.append(d1 + d2)
            ds1.append(d1)
    if len(gaps) < EDGE_MIN_SAMPLES:
        return None
    g, e = sorted(gaps), sorted(ds1)
    n = len(g)
    # `gap`: flat edge to flat edge across the step (it includes the riser's shadow of unobserved cells); `run`: the slope itself, the samples between
    # 10 % and 90 % of the drop spread over its run, so run = (q90 - q10) of their distance to the patch / 0.8 (the spec's d10 / d90 construction)
    return {"gap": _r(max(0.0, _median(g) - cell), 3), "run": _r((e[int(0.9 * (n - 1))] - e[int(0.1 * (n - 1))]) / 0.8, 3), "rise": _r(drop, 3), "samples": n,
            "gapSpread": _r(g[3 * n // 4] - g[n // 4], 3)}


def _inside_band(cc, pos, frames, band_ids, wall_out):
    """At least 60 % of the patch lies within the band width of a wall that has a band."""
    by = {w["id"]: w for w in wall_out}
    hit = 0
    for p in cc:
        x, z = pos[p]
        for wi in band_ids:
            o, u, n, ln = frames[wi]
            d, t = (x - o[0]) * n[0] + (z - o[1]) * n[1], (x - o[0]) * u[0] + (z - o[1]) * u[1]
            if 0 <= d <= sum(e["run"] for e in by[wi]["profile"]) + 0.1 and 0 <= t <= ln:
                hit += 1
                break
    return hit >= 0.6 * len(cc)


def _ring_level(cset, S, cell, level_m):
    """The ceiling around a patch: median flat height (above the patch by 3 cm or more) of the down cells 0.15-RING_M outside it; None under 10 cells."""
    r = int(RING_M / cell)
    ring = set()
    for (i, j) in cset:
        for a in range(-r, r + 1):
            for b in range(-r, r + 1):
                q = (i + a, j + b)
                if q in S and q not in cset and max(abs(a), abs(b)) * cell >= 0.15:
                    ring.add(q)
    hs = [h for q in ring for h, _, kd, _, _ in S[q] if kd == "d" and h > level_m + 0.03]   # flat cells only: slope cells are blends
    return _median(hs) if len(hs) >= 10 else None


# ---- replay hook ----------------------------------------------------------------------------------------------------------

def ceiling_block(raw, refine=None):
    """(block, diag) of a raw scan: the alignment decision and the lower floor come from `replay.regions_block` (the floor extractor's
    consensus gate); the placement is rebuilt from its `alignment.applied`. replay.py is loaded by path."""
    here = os.path.dirname(os.path.abspath(__file__))
    spec = importlib.util.spec_from_file_location("lv5a_replay", os.path.join(here, "replay.py"))
    rp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(rp)
    fb, _ = rp.regions_block(raw, refine)
    level = rp.get(raw, "probe", "level") or {}
    try:
        cells, cell = rp.load_cells(level)
    except (SystemExit, KeyError, TypeError, ValueError, IndexError, AttributeError):
        cells, cell = {}, 0.05
    align = (fb or {}).get("alignment") or {}
    xf = rp.fit_from(rp.get(level, "placement", "liveToProcessed"))
    proc = rp.fit_from(rp.get(level, "registration", "processed"))
    if align.get("applied") == "processed" and xf is not None and proc is not None:
        xf = xf.then(proc)
    elif align.get("applied") not in ("live", "processed"):
        xf = None
    floor = (fb or {}).get("floor") or {}
    base_mm = floor["baseOffset"] * 1000.0 if _num(floor.get("baseOffset")) else 0.0
    block, diag = extract(cells, cell, xf, rp.scan_floor_polygon(raw), [(w[1], w[2]) for w in rp.scan_walls(raw) if not w[3]], base_mm, align)
    if block is not None:
        block["baseOffset"] = _r(base_mm / 1000)
        if not _num(floor.get("baseOffset")):
            block["reasons"].append("no floor level: heights are above RoomPlan's floor")
    return block, diag
