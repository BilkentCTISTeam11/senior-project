"""LV-2a: the floor extractor of docs/tasks/mobile/LV-2-floor-extractor.md (sections 4, 4.1, 5), offline, in Python.

Pure core (stdlib only, no I/O, no clock): `extract(...)` turns the cells of a level grid into the `architecture` block
(version 1, floor section "lv2-1") and a diagnostics dict that is never serialised (which confidence rule fired, why a
candidate was dropped). `replay.py --regions` does the file reading and calls it.

Every threshold below is PROVISIONAL: LV-2a has so far been exercised on SYNTHETIC grids only (lv2_synth.py); the values
are to be calibrated in LV-1 on real scans. Re-tuning is a change of the constants in this block and nothing else: all
functions read them as module globals when they run (never as default arguments).

Inputs (all plain Python values):
  cells      {(ix, iz): row} absolute 5 cm cell indices in the session frame; a row is what replay.load_cells gives
             (upCount, upMedianMm, upMadMm, upLow/upHigh = (mm, madMm, n) or None). Heights are mm relative to the processed
             floor Y (the grid's own zero).
  cell       cell side in metres (0.05).
  xf         session -> processed transform with .apply(x, z) (replay.Xform), or None (no usable fit: levels only).
  floor_poly RoomPlan's floor polygon in the processed frame [(x, z)], or None (levels only, `unplaced`).
  walls      straight processed walls [((ax, az), (bx, bz))].
  objects    RoomPlan objects in the processed frame [{category, centre, dims, rect}] (replay.scan_objects), optional.
  align      the `alignment` block (applied 'live'|'processed'|'none', wallPeak, wallMad, matchedFraction, degenerate, floorY, floorYSession,
             liveToProcessedDy, and the Rev 4 gate report: evidence, pointShare, medianPeak, wallsUsed, wallsExcluded); `floorDelta` is filled here.
  sampling   the `sampling` block.
"""
import json
import math
from collections import deque

# ---- constants -------------------------------------------------------------------------------------------------------
# Each line: LV-2a: provisional, to be calibrated in LV-1. "(spec)" = the value is written in LV-2 section 5 with a dagger;
# "(LV-2a)" = this implementation needed a number the spec does not give.
ANALYSIS = "lv2-1"
BLOCK_VERSION = 1
CELL_MIN_COUNT = 3              # LV-2a: provisional (spec 5.1): up samples of a usable cell
CELL_MAD_MAX_MM = 15.0          # LV-2a: provisional (spec 5.1): usable cell MAD
MODE_MIN_SCALED = 3             # LV-2a: provisional (spec 5.1 / LV-1c 2.1): scaled count of a usable mode
BAND_MM = 1200.0                # LV-2a: provisional (spec 5.2): heights read about the floor, +-
POLY_GROW_M = 0.10              # LV-2a: provisional (spec 5.4): polygon grown for the level search
KDE_SIGMA_MM = 10.0             # LV-2a: provisional (spec 5.4): Gaussian sigma of the level density
KDE_WEIGHT_CAP = 24             # LV-2a: provisional (LV-2a): a cell's weight is min(count, this) (the reservoir size)
LEVEL_MIN_CELLS = 100           # LV-2a: provisional (spec 5.4): 0.25 m2 of cells make a level
LEVEL_SEP_MIN_MM = 30.0         # LV-2a: provisional (spec 5.4): levels at least this far from a stronger level ...
LEVEL_SEP_NOISE_K = 3.0         # LV-2a: provisional (spec 5.4): ... and at least this x noiseMad
LEVEL_JOIN_MM = 25.0            # LV-2a: provisional (spec 5.4): a height joins the nearest level within +-
LEVEL_JOIN_NOISE_K = 3.0        # LV-2a: provisional (LV-2a): the join window is max(LEVEL_JOIN_MM, this x noise MAD): outliers do not tear holes
LEVEL_VALLEY_RATIO = 0.85       # LV-2a: provisional (LV-2a): valley under this share of the weaker peak, else one level
NOISE_DIFF_CAP_MM = 60.0        # LV-2a: provisional (LV-2a): neighbour differences above this are steps, not noise
NOISE_MIN_PAIRS = 30            # LV-2a: provisional (LV-2a): neighbour pairs needed for the first noise estimate
NOISE_FLOOR_MM = 2.0            # LV-2a: provisional (LV-2a): lower limit of the noise MAD used for separation
NOISE_EDGE_MARGIN = 3           # LV-2a: provisional (LV-1 G-N): base cells this many cells from a level edge give noiseMad
BASE_MIN_AREA_M2 = 1.0          # LV-2a: provisional (spec 5.5): the base holds at least this area ...
BASE_MIN_SHARE = 0.10           # LV-2a: provisional (spec 5.5): ... and this share of the observed floor
DELTA_WINDOW_M = 0.5            # LV-2a: provisional (spec 5.3): floorDelta: level nearest floorY within +-
MIXED_CELL_AREA = 0.5           # LV-2a: provisional (LV-2a, a deviation from the literal "cells hold"): a cell with two usable heights counts this much per level
REGION_MIN_CELLS = 100          # LV-2a: provisional (spec 5.6): a region holds at least 0.25 m2 of observed cells
HOLE_FILL_MAX_CELLS = 100       # LV-2a: provisional (spec 5.8): holes under 0.25 m2 are filled when unobserved
RAMP_MIN_CELLS = 16             # LV-2a: provisional (LV-2a): cells between two levels that make a ramp candidate
RAMP_MIN_BAND_CELLS = 4         # LV-2a: provisional (spec 5.7): band length along the slope, in cells
RAMP_MIN_CORR = 0.85            # LV-2a: provisional (LV-2a): height against position along the slope
RAMP_MIN_SPAN_SHARE = 0.5       # LV-2a: provisional (LV-2a): share of the gap between its levels a ramp must span
RAMP_TOUCH_CELLS = 3            # LV-2a: provisional (LV-2a): a ramp touches a level within this many cells
RAMP_FOOT_EXCL = 5              # LV-2a: provisional (LV-2a): cells around a ramp that belowResolution ignores
BELOW_NOISE_K = 2.0             # LV-2a: provisional (LV-2a): belowResolution offset at least this x noiseMad ...
BELOW_MIN_MM = 8.0              # LV-2a: provisional (LV-2a): ... and at least this
BELOW_MIN_CELLS = 12            # LV-2a: provisional (LV-2a): coherent cells (3 x 3 median) of one below-resolution piece
BELOW_EXCL_CELLS = 2            # LV-2a: provisional (LV-2a): cells around a real level that belowResolution ignores
SIMPLIFY_M = 0.05               # LV-2a: provisional (spec 5.8): Douglas-Peucker tolerance
SNAP_DIST_M = 0.075             # LV-2a: provisional (spec 5.8): snap an edge to a wall within this ...
SNAP_ANGLE_DEG = 10.0           # LV-2a: provisional (spec 5.8): ... and this angle
WALL_CONTACT_M = 0.10           # LV-2a: provisional (spec 4.1): outline within this of a wall counts as contact
EDGE_MIN_LEN_M = 0.30           # LV-2a: provisional (LV-2a): shortest boundary piece reported as an edge
EDGE_INLIER_M = 0.10            # LV-2a: provisional (Rev 4; was 0.04): boundary cells within this of a line belong to the straight piece (a real riser band blurs the boundary by +-10 cm)
EDGE_GAP_M = 1.00               # LV-2a: provisional (LV-2a): collinear boundary pieces are one edge across gaps up to this (the gap lowers `observed`)
EDGE_ANGLE_STEP_DEG = 2.0       # LV-2a: provisional (LV-2a): direction step of the line search
EDGE_MAX_POINTS = 2400          # LV-2a: provisional (LV-2a): boundary points beyond this are thinned evenly (cost bound of the line search)
EDGE_MAX_LINES = 24             # LV-2a: provisional (LV-2a): line searches per region (cost bound)
EDGE_DUP_M = 0.12               # LV-2a: provisional (LV-2a): boundary points this near an accepted line (along its length) are the same edge, not another
EDGE_MIN_POINTS = 6             # LV-2a: provisional (LV-2a): boundary points a piece needs
EDGE_MIN_OBSERVED = 0.3         # LV-2a: provisional (LV-2a): an edge observed on less of its length is dropped (kept, flagged, when it is the only one)
EDGE_END_REACH_M = 0.25         # LV-2a: provisional (LV-2a): an edge end is pinned to a wall line within this of its last boundary cell
EDGE_POINT_WINDOW = 1           # LV-2a: provisional (spec 5.9 says 2; 1 keeps ragged-edge notches out): a boundary point needs a cell of the other level within this many cells
EDGE_BAND_DUP_M = 0.35          # LV-2a: provisional (Rev 4): an edge about parallel to a stronger one of the same region, on the same side, overlapping it and this near is the same riser band, not another edge
EDGE_BAND_DUP_ANGLE_DEG = 20.0  # LV-2a: provisional (Rev 4): ... 'about parallel' means within this angle
COVERAGE_LEVEL_TOL_MM = 50.0    # LV-2a: provisional (LV-1 3.5): a cell counts as floor when a usable height lies within this of a floor level
EDGE_COVER_M = 0.10             # LV-2a: provisional (Rev 4; was one cell): a boundary point supports the edge this far to each side along it (20 cm bins) in `observed`
EDGE_SHADOW_CELLS = 8           # LV-2a: provisional (Rev 4): a boundary crack also counts when the lower level is observed this many cells away across the riser band (smear and shadow cells; 30-40 cm wide on a real 30 cm step)
EDGE_OBSERVED_MIN = 0.7         # LV-2a: provisional (spec 5.11): an edge this observed is 'observed' evidence
EDGE_EXT_MAX_M = 1.5            # LV-2a: provisional (Rev 6): a straight step edge is extended at most this far per end (to a wall it meets; no wall within it: not extended)
EDGE_EXT_SIDE_M = 0.30          # LV-2a: provisional (Rev 6): the extension is checked on both sides of the line at this offset (outside the 25 cm riser band)
EDGE_EXT_CONTRA_M = 0.30        # LV-2a: provisional (Rev 6): observed cells of the same level on both sides over a run longer than this contradict the step and stop the extension
EDGE_EXT_FILL_DEPTH_M = 0.50    # LV-2a: provisional (Rev 6): an extension to a wall adds the unobserved / furniture cells within this of the line on the raised side to the region outline
EDGE_MERGE_GAP_M = 1.5          # LV-2a: provisional (Rev 6): a collinear piece of the same region within this gap along the line is merged into the main edge (the gap is inferred, if not contradicted)
EDGE_EXT_KEEP_OBSERVED = 0.5    # LV-2a: provisional (Rev 6): an extended edge with walls at both ends keeps a region's confidence only when this share of it is observed
SNAP_AXIS_DEG = 12.0            # LV-2a: provisional (Rev 8): a main edge within this of the nearest floor-polygon wall direction (and over SNAP_AXIS_MIN_DEG) may snap
SNAP_AXIS_MIN_DEG = 0.5         # LV-2a: provisional (Rev 8): an edge already this close to the axis is left as fitted
SNAP_FACE_DEG = 3.0             # LV-2a: provisional (Rev 8): a target / end face is parallel (or perpendicular) to the axis within this; any other face is not orthogonal and is no obstacle end
SNAP_REACH_M = 1.2              # LV-2a: provisional (Rev 8): the target face's nearest point is within this of an end of the edge ...
SNAP_OFFSET_M = 0.6             # LV-2a: provisional (Rev 8): ... and its line within this of that end, across
SNAP_SHIFT_MAX_M = 0.5          # LV-2a: provisional (Rev 8; fitted on L1 and L2 only): the snap is refused when an end of the edge would move more than this
FACE_MIN_M = 0.5                # LV-2a: provisional (Rev 8): shortest wall / box face that is an obstacle (a shorter stub is nothing)
STUB_ON_LINE_M = 0.05           # LV-2a: provisional (Rev 8): a face on the snapped line (collinear) is within this of it at both ends
OBSTACLE_END_TOL_M = 0.05       # LV-2a: provisional (Rev 8): a perpendicular face is hit within this beyond its ends
TREAD_OVERLAP_MIN = 0.15        # LV-2a: provisional (Rev 8): a stairs box is a tread of a region when the region covers this share of its footprint ...
TREAD_TOP_TOL_M = 0.15          # LV-2a: provisional (Rev 8; was 0.10: L1's platform tread sits at 0.097, 3 mm from the old cliff): ... and its top is within this of the region's elevation
BOX_FLAT_OBSERVED_MIN = 0.6     # LV-2a: provisional (Rev 8, LV-3 3.6): a stairs box with this share of its footprint observed ...
BOX_FLAT_ELEV_M = 0.03          # LV-2a: provisional (Rev 8, LV-3 3.6): ... flat within this of the base is vetoed: no obstacle
PIT_MIN_SHARE = 0.30            # LV-2a: provisional (LV-2a): a level that is not the dominant one is the base only with this share of the observed floor ...
PIT_MIN_AREA_M2 = 3.0           # LV-2a: provisional (LV-2a): ... or this area (a sunken room section); a smaller, lower patch is a pit (tub, tray, drain)
MAX_PLAUSIBLE_RAISED_M = 0.40   # LV-2a: provisional (LV-2a): no HIGH above this elevation (a raised floor, not furniture)
TOO_HIGH_M = 0.60               # LV-2a: provisional (LV-2a): above this a region is LOW and kind 'tooHighForFloor' (counter, bench, bed)
NARROW_WIDTH_M = 1.0            # LV-2a: provisional (LV-2a): a region narrower than this that touches at most one wall is at most MEDIUM ...
WALL_TOUCH_MIN_LEN_M = 0.60     # LV-2a: provisional (LV-2a): ... where a wall is touched along at least this much outline
STAIR_GAP_M = 0.30              # LV-2a: provisional (LV-2a): treads of a run lie within this of each other (bounding boxes)
REACH_MAX_RISER_M = 0.45        # LV-2a: provisional (spec 4.1): reachable by risers of at most this
REACH_TOUCH_CELLS = 2           # LV-2a: provisional (LV-2a): regions touch within this many cells
LOW_OBJECT_OVERLAP = 0.5        # LV-2a: provisional (spec 5.11)
LOW_FLOOR_BENEATH = 0.2         # LV-2a: provisional (spec 5.11)
LOW_COVERAGE = 0.5              # LV-2a: provisional (spec 5.11)
LOW_SEAT_AREA_M2 = 1.0          # LV-2a: provisional (spec 5.11): free-standing, under this area ...
LOW_SEAT_LO_M, LOW_SEAT_HI_M = 0.30, 0.60   # LV-2a: provisional (spec 5.11): ... and this high is seat/bed/table height
FREE_STANDING_CONTACT = 0.05    # LV-2a: provisional (LV-2a): wallContact under this is 'free-standing' (spec leaves it open)
HIGH_COVERAGE = 0.8             # LV-2a: provisional (spec 5.11)
HIGH_MAD_M = 0.010              # LV-2a: provisional (spec 5.11)
HIGH_WALL_CONTACT = 0.2         # LV-2a: provisional (spec 5.11)
UNKNOWN_MIN_CELLS = 200         # LV-2a: provisional (spec 5.12): unobserved patches of at least 0.5 m2
BOX_MAX_HEIGHT_M = 0.5          # LV-2a: provisional (spec 5.13): stairs boxes under this are checked
STAIR_RUN_MIN, STAIR_RISE_LO, STAIR_RISE_HI, STAIR_TREAD_MAX_M2 = 3, 0.10, 0.25, 0.8   # LV-2a: provisional: diagnostics only
MAX_LEVELS, MAX_REGIONS, MAX_VERTS, MAX_HOLES, MAX_HOLE_VERTS, MAX_EDGES = 6, 8, 64, 4, 32, 8   # spec 4 caps
MAX_RAMPS, MAX_RAMP_VERTS, MAX_UNKNOWN, MAX_UNKNOWN_VERTS, MAX_BOXES = 4, 32, 8, 32, 12      # spec 4 caps
MAX_BLOCK_BYTES = 64 * 1024     # spec 4 cap: over this the block is dropped whole
G_R_PEAK_MAX_M, G_R_MAD_MAX_M, G_R_MATCHED_MIN = 0.03, 0.03, 0.5   # LV-2a: provisional (LV-1 G-R, spec numbers): the matched fraction limit still gates; peak/MAD are kept for reference
ALIGN_MIN_WALL_POINTS = 200     # LV-2a: provisional (LV-1 7 says 200): a wall with fewer matched points is left out of the alignment gate (and reported)
ALIGN_INLIER_PEAK_MAX_M = 0.05  # LV-2a: provisional (Rev 4): a wall is an INLIER of a fit when its |peak| is within this (RoomPlan walls are not rigid to the spec's 3 cm) ...
ALIGN_INLIER_MAD_MAX_M = 0.04   # LV-2a: provisional (Rev 4): ... and its MAD within this (the spec's 3 cm; 3.5 cm was seen on a good wall)
ALIGN_MIN_POINT_SHARE = 0.60    # LV-2a: provisional (Rev 4): the inliers hold at least this share of all matched points (a majority that agrees)
ALIGN_MEDIAN_PEAK_MAX_M = 0.03  # LV-2a: provisional (Rev 4): their point-weighted median |peak| (the spec's 3 cm, now a median)
ALIGN_NORMAL_SPAN_MIN_DEG = 60.0  # LV-2a: provisional (Rev 4): the inliers' directions span at least this: both horizontal axes are constrained
ALIGN_ALIAS_TOL_M = 0.15        # LV-2a: provisional (Rev 4): information only: an outlier whose cluster is within this of the distance to a parallel wall `aliasedWith` it
ALIGN_ALIAS_MIN_OFFSET_M = 0.50  # LV-2a: provisional (Rev 4): information only: nearer than this the offset is not read as an alias
ALIGN_ALIAS_ANGLE_DEG = 20.0    # LV-2a: provisional (Rev 4): information only: walls this near parallel are compatible
ALIGN_ALIAS_MIN_OVERLAP_M = 0.20  # LV-2a: provisional (Rev 4): information only: a partner must overlap the wall's extent by this much
CONSTANT_NAMES = tuple(n for n in list(globals()) if n.isupper() and n not in ("ANALYSIS", "BLOCK_VERSION", "CONSTANT_NAMES"))

_N8 = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1))
_N4 = ((1, 0), (-1, 0), (0, 1), (0, -1))
_BLUR = tuple((a, b, (2 - abs(a)) * (2 - abs(b))) for a in (-1, 0, 1) for b in (-1, 0, 1))   # binomial 3 x 3, sum 16


# ---- small helpers --------------------------------------------------------------------------------------------------

def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _r(v, nd=4):
    return round(float(v), nd) + 0.0


def _median(v):
    s = sorted(v)
    n = len(s)
    return 0.0 if not n else (s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)


def _mad(v, m=None):
    m = _median(v) if m is None else m
    return _median([abs(x - m) for x in v])


def _area(poly):
    return sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1] for i in range(len(poly))) / 2


def _in_poly(poly, x, z):
    inside, n = False, len(poly)
    for i in range(n):
        (ax, az), (bx, bz) = poly[i], poly[(i + 1) % n]
        if (az > z) != (bz > z) and x < ax + (z - az) * (bx - ax) / (bz - az):
            inside = not inside
    return inside


def _seg_dist(p, a, b):
    vx, vz = b[0] - a[0], b[1] - a[1]
    d2 = vx * vx + vz * vz
    t = 0.0 if d2 <= 1e-18 else max(0.0, min(1.0, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / d2))
    return math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vz)


def _poly_edge_dist(poly, p):
    return min(_seg_dist(p, poly[i], poly[(i + 1) % len(poly)]) for i in range(len(poly)))


def _in_rect(rect, x, z):
    """Point in a convex counter-clockwise polygon."""
    n = len(rect)
    return all((rect[(i + 1) % n][0] - rect[i][0]) * (z - rect[i][1]) - (rect[(i + 1) % n][1] - rect[i][1]) * (x - rect[i][0]) >= 0
               for i in range(n))


def _cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _segs_cross(a, b, c, d):
    return _cross(a, b, c) * _cross(a, b, d) < 0 and _cross(c, d, a) * _cross(c, d, b) < 0


def _is_simple(poly):
    n = len(poly)
    for i in range(n):
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            if _segs_cross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n]):
                return False
    return True


def _components(keys, conn=_N8):
    """Connected components of a set of cell keys, deterministic (sorted starts); each a sorted list."""
    left, out = set(keys), []
    for start in sorted(left):
        if start not in left:
            continue
        left.discard(start)
        comp, queue = [start], deque([start])
        while queue:
            i, j = queue.popleft()
            for di, dj in conn:
                nb = (i + di, j + dj)
                if nb in left:
                    left.discard(nb)
                    comp.append(nb)
                    queue.append(nb)
        out.append(sorted(comp))
    return out


def _dilate(keys, r):
    out = set(keys)
    for i, j in keys:
        for a in range(-r, r + 1):
            for b in range(-r, r + 1):
                out.add((i + a, j + b))
    return out


# ---- step 1: cell heights --------------------------------------------------------------------------------------------

def cell_heights(row):
    """LV-2 5.1: [(height_mm, weight)] the usable up heights of one cell. A cell WITH a mixed entry is read through its modes
    (each usable when its scaled count >= MODE_MIN_SCALED and its MAD is within the limit), never through its single median;
    other cells through their median when upCount >= CELL_MIN_COUNT and the MAD is within the limit. Never raises."""
    if not isinstance(row, dict):
        return []
    n = row.get("upCount")
    if not _num(n) or n < CELL_MIN_COUNT:
        return []
    lo, hi = row.get("upLow"), row.get("upHigh")
    if isinstance(lo, (tuple, list)) and isinstance(hi, (tuple, list)) and len(lo) == 3 and len(hi) == 3 \
            and _num(lo[2]) and _num(hi[2]) and lo[2] + hi[2] > 0:
        out = []
        for mm, mad, k in (lo, hi):
            scaled = k / (lo[2] + hi[2]) * n
            if _num(mm) and _num(mad) and mad <= CELL_MAD_MAX_MM and scaled >= MODE_MIN_SCALED:
                out.append((float(mm), min(scaled, KDE_WEIGHT_CAP)))
        return out
    mm, mad = row.get("upMedianMm"), row.get("upMadMm")
    if _num(mm) and _num(mad) and mad <= CELL_MAD_MAX_MM:
        return [(float(mm), min(float(n), KDE_WEIGHT_CAP))]
    return []


# ---- steps 3-5: noise, levels, base ---------------------------------------------------------------------------------

def _prelim_noise(singles):
    """First estimate of the MAD of one cell height (mm) from neighbour differences of single-height cells: for independent
    cell noise the median |difference| is 0.6745 x sqrt(2) x sigma, so MAD = median / sqrt(2). Steps (> cap) are left out."""
    diffs = []
    for (i, j), h in singles.items():
        for nb in ((i + 1, j), (i, j + 1)):
            g = singles.get(nb)
            if g is not None and abs(h - g) < NOISE_DIFF_CAP_MM:
                diffs.append(abs(h - g))
    return max(NOISE_FLOOR_MM, _median(diffs) / math.sqrt(2)) if len(diffs) >= NOISE_MIN_PAIRS else None


def join_window(noise_mad_mm):
    """A height joins the nearest level within +-max(LEVEL_JOIN_MM, LEVEL_JOIN_NOISE_K x noise MAD) (LV-2 5.4 gives +-2.5 cm)."""
    return max(LEVEL_JOIN_MM, LEVEL_JOIN_NOISE_K * noise_mad_mm)


def find_levels(heights, noise_mad_mm):
    """LV-2 5.4: levels from a count-weighted KDE (KDE_SIGMA_MM) over [(h_mm, w, area_share)]. A peak is a level when its cells
    (a cell that also holds another level counts half) hold >= LEVEL_MIN_CELLS, it lies >= max(LEVEL_SEP_MIN_MM, LEVEL_SEP_NOISE_K x noise) from every stronger level and the valley to
    its nearest stronger neighbour is under LEVEL_VALLEY_RATIO of the weaker peak. Returns [(centre_mm, n_cells)] ascending."""
    if not heights:
        return []
    pad = int(math.ceil(3.5 * KDE_SIGMA_MM))
    lo = int(math.floor(min(h for h, _, _ in heights)))
    n = int(math.floor(max(h for h, _, _ in heights))) - lo + 1 + 2 * pad
    hist = [0.0] * n
    for h, w, _ in heights:
        hist[int(round(h)) - lo + pad] += w
    taps = [math.exp(-0.5 * (t / KDE_SIGMA_MM) ** 2) for t in range(-pad, pad + 1)]
    d = [0.0] * n
    for i, wt in enumerate(hist):
        if wt:
            for t, k in enumerate(taps):
                d[i + t - pad] += wt * k
    cand = sorted((i for i in range(1, n - 1) if d[i] > 0 and d[i] > d[i - 1] and d[i] >= d[i + 1]), key=lambda i: (-d[i], i))
    sep = max(LEVEL_SEP_MIN_MM, LEVEL_SEP_NOISE_K * noise_mad_mm)
    join = join_window(noise_mad_mm)
    acc = []
    for i in cand:
        if any(abs(i - q) < sep for q in acc):
            continue
        left = max((q for q in acc if q < i), default=None)
        right = min((q for q in acc if q > i), default=None)
        if any(q is not None and min(d[min(i, q):max(i, q) + 1]) > LEVEL_VALLEY_RATIO * min(d[i], d[q]) for q in (left, right)):
            continue
        acc.append(i)
    centres = sorted(float(i + lo - pad) for i in acc)
    while True:
        groups = [[] for _ in centres]
        for h, _, a in heights:
            k = min(range(len(centres)), key=lambda q: abs(h - centres[q])) if centres else None
            if k is not None and abs(h - centres[k]) <= join:
                groups[k].append((h, a))
        small = [(sum(a for _, a in g), k) for k, g in enumerate(groups) if sum(a for _, a in g) < LEVEL_MIN_CELLS]
        if not small:
            break
        centres.pop(min(small)[1])
    return [(_median([h for h, _ in g]), sum(a for _, a in g)) for g in groups if g]


# ---- loops, simplification, snapping --------------------------------------------------------------------------------

def trace_loops(cellset):
    """Boundary of a set of cells as closed loops of lattice vertices (i, j), interior on the left: counter-clockwise outer
    loops, clockwise holes. At a diagonal pinch the leftmost turn is taken (the two cells stay separate loops)."""
    out = {}
    for i, j in cellset:
        if (i, j - 1) not in cellset:
            out.setdefault((i, j), []).append((i + 1, j))
        if (i + 1, j) not in cellset:
            out.setdefault((i + 1, j), []).append((i + 1, j + 1))
        if (i, j + 1) not in cellset:
            out.setdefault((i + 1, j + 1), []).append((i, j + 1))
        if (i - 1, j) not in cellset:
            out.setdefault((i, j + 1), []).append((i, j))
    used, loops = set(), []
    for start in sorted(out):
        for first in sorted(out[start]):
            if (start, first) in used:
                continue
            loop, a, b = [start], start, first
            while (a, b) not in used:
                used.add((a, b))
                loop.append(b)
                din = (b[0] - a[0], b[1] - a[1])
                nxt = [c for c in out.get(b, []) if (b, c) not in used]
                if not nxt:
                    break
                best = max(nxt, key=lambda c: math.atan2(din[0] * (c[1] - b[1]) - din[1] * (c[0] - b[0]),
                                                         din[0] * (c[0] - b[0]) + din[1] * (c[1] - b[1])))
                a, b = b, best
            if len(loop) > 3 and loop[-1] == loop[0]:
                loop.pop()
                # drop collinear lattice vertices
                m = len(loop)
                loop = [loop[k] for k in range(m) if (loop[k][0] - loop[k - 1][0]) * (loop[(k + 1) % m][1] - loop[k][1])
                        != (loop[k][1] - loop[k - 1][1]) * (loop[(k + 1) % m][0] - loop[k][0])]
                if len(loop) >= 3:
                    loops.append(loop)
    return loops


def contour_loops(field, i0, i1, j0, j1):
    """Marching squares on a signed field {(i, j): value} (missing = -1) over the cell-centre lattice i0..i1 x j0..j1: closed loops of
    (i, j) positions in cell units (a vertex (i, j) is the centre of cell (i, j), so metres = (i + 0.5) x cell), the positive side on
    the left (outer loops counter-clockwise, holes clockwise). A saddle is joined by the value at its centre."""
    v = lambda i, j: field.get((i, j), -1.0)
    nxt, pos = {}, {}
    for i in range(i0, i1):
        for j in range(j0, j1):
            a, b, c, d = v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j + 1)
            ins = (a > 0, b > 0, c > 0, d > 0)
            if all(ins) or not any(ins):
                continue
            # crossings in counter-clockwise order of the square's sides: bottom, right, top, left
            sides = [(("h", i, j), a, b, (i, j), (i + 1, j)), (("v", i + 1, j), b, c, (i + 1, j), (i + 1, j + 1)),
                     (("h", i, j + 1), c, d, (i + 1, j + 1), (i, j + 1)), (("v", i, j), d, a, (i, j + 1), (i, j))]
            cr = []
            for key, p, q, pa, pb in sides:
                if (p > 0) != (q > 0):
                    t = p / (p - q)
                    pos[key] = (pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1]))
                    cr.append((key, p > 0))     # True: in -> out along the traversal
            outs = [k for k, (_, o) in enumerate(cr) if o]
            if len(cr) == 2:
                nxt[cr[outs[0]][0]] = cr[1 - outs[0]][0]
            else:   # saddle
                centre_in = (a + b + c + d) / 4 > 0
                for k in outs:
                    nxt[cr[k][0]] = cr[(k + 1) % 4][0] if centre_in else cr[(k - 1) % 4][0]
    loops, seen = [], set()
    for start in sorted(nxt):
        if start in seen:
            continue
        loop, k = [], start
        while k not in seen and k in nxt:
            seen.add(k)
            loop.append(pos[k])
            k = nxt[k]
        if k == start and len(loop) >= 3:
            loops.append(loop)
    return loops


def _dp(pts, tol):
    n = len(pts)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        far, fd = None, tol
        for k in range(a + 1, b):
            dk = _seg_dist(pts[k], pts[a], pts[b])
            if dk > fd:
                far, fd = k, dk
        if far is not None:
            keep[far] = True
            stack += [(a, far), (far, b)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_ring(ring, max_verts, tol=None):
    """Douglas-Peucker on a closed ring; the tolerance grows by 1.5 x until at most max_verts vertices remain."""
    tol = SIMPLIFY_M if tol is None else tol
    ring = list(ring)
    for _ in range(40):
        if len(ring) <= 3:
            return ring
        k = max(range(len(ring)), key=lambda i: math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]))
        out = _dp(ring[:k + 1], tol)[:-1] + _dp(ring[k:] + [ring[0]], tol)[:-1]
        if len(out) <= max_verts and len(out) >= 3:
            return out
        if len(out) < 3:
            return ring[:3]
        tol *= 1.5
    return out[:max_verts]


def snap_to_walls(poly, walls):
    """LV-2 5.8: a side within SNAP_ANGLE_DEG of a wall line with both ends within SNAP_DIST_M of it, and its middle over the wall's
    span, is moved onto the line. Returns (polygon, snapped_vertex_count); the original when the result would not be simple."""
    pts, n, snapped = [list(p) for p in poly], len(poly), set()
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        la = math.hypot(b[0] - a[0], b[1] - a[1])
        if la < 1e-9:
            continue
        for wa, wb in walls:
            lw = math.hypot(wb[0] - wa[0], wb[1] - wa[1])
            if lw < 1e-9:
                continue
            ux, uz = (wb[0] - wa[0]) / lw, (wb[1] - wa[1]) / lw
            if abs((b[0] - a[0]) * uz - (b[1] - a[1]) * ux) / la > math.sin(math.radians(SNAP_ANGLE_DEG)):
                continue

            def perp(p):
                return (p[0] - wa[0]) * -uz + (p[1] - wa[1]) * ux

            def along(p):
                return (p[0] - wa[0]) * ux + (p[1] - wa[1]) * uz
            mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            if abs(perp(a)) <= SNAP_DIST_M and abs(perp(b)) <= SNAP_DIST_M and -SNAP_DIST_M <= along(mid) <= lw + SNAP_DIST_M:
                for k, p in ((i, a), ((i + 1) % n, b)):
                    pts[k] = [p[0] + perp(p) * uz, p[1] - perp(p) * ux]
                    snapped.add(k)
                break
    out = [tuple(p) for p in pts]
    dedup = [p for k, p in enumerate(out) if math.hypot(p[0] - out[k - 1][0], p[1] - out[k - 1][1]) > 1e-6]
    if len(dedup) < 3 or abs(_area(dedup)) < 1e-6 or not _is_simple(dedup):
        return list(poly), 0
    return dedup, len(snapped)


# ---- alignment gate (Rev 4) -----------------------------------------------------------------------------------------------

def _wall_frame(seg):
    (ax, az), (bx, bz) = seg
    ln = math.hypot(bx - ax, bz - az)
    if ln < 1e-9:
        return None
    d = ((bx - ax) / ln, (bz - az) / ln)
    return (ax, az), d, (-d[1], d[0]), ln


def alias_partner(wall_id, peak_m, geometry):
    """The wall whose surface a matched cluster at signed distance `peak_m` from wall `wall_id` could be: a compatible (near parallel) wall
    with overlapping extent whose line lies within ALIGN_ALIAS_TOL_M of that distance (unsigned: the dump's peak sign convention is not
    relied on). (partner id, |distance to the partner|) or None. `geometry` {id: ((ax, az), (bx, bz))} in the processed frame."""
    me = _wall_frame(geometry[wall_id]) if wall_id in geometry else None
    if me is None:
        return None
    a, d, n, ln = me
    best = None
    for j, seg in geometry.items():
        other = _wall_frame(seg) if j != wall_id else None
        if other is None:
            continue
        b, e, _, lm = other
        if abs(d[0] * e[0] + d[1] * e[1]) < math.cos(math.radians(ALIGN_ALIAS_ANGLE_DEG)):
            continue
        t0 = (b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1]
        t1 = t0 + (e[0] * d[0] + e[1] * d[1]) * lm
        if min(max(t0, t1), ln) - max(min(t0, t1), 0.0) < ALIGN_ALIAS_MIN_OVERLAP_M:
            continue
        dist = abs((b[0] + e[0] * lm / 2 - a[0]) * n[0] + (b[1] + e[1] * lm / 2 - a[1]) * n[1])
        gap = abs(abs(peak_m) - dist)
        if gap <= ALIGN_ALIAS_TOL_M and (best is None or gap < best[0]):
            best = (gap, j, dist)
    return None if best is None else (best[1], best[2])


def _direction_span(segs):
    """Largest angle (degrees, 0..90) between the directions of walls given as ((ax, az), (bx, bz))."""
    angs = []
    for (ax, az), (bx, bz) in segs:
        if math.hypot(bx - ax, bz - az) > 1e-9:
            angs.append(math.degrees(math.atan2(bz - az, bx - ax)) % 180)
    return max((min(abs(p - q), 180 - abs(p - q)) for p in angs for q in angs), default=0.0)


def alignment_gate(walls, geometry=None, matched_fraction=None, normal_span=None):
    """Rev 4: the G-R alignment gate as a CONSENSUS on PER-WALL AGGREGATES (the dump has no per-point data). `walls` [{id, matched, peakCm, madCm}]
    of one fit (registration.<live|processed>.<before|after>). Walls with fewer than ALIGN_MIN_WALL_POINTS matched points (`small`) or no numeric
    peak/MAD (`unmeasured`) do not vote. The largest point-weighted set of the others with |peak| <= ALIGN_INLIER_PEAK_MAX_M and MAD <=
    ALIGN_INLIER_MAD_MAX_M (the inliers; the limits are per wall, so that is every wall within them) is the consensus; the rest are `outlier`s,
    whatever the cause (a parallel wall's surface, a cabinet face, a wall RoomPlan drew wrongly). The fit is accepted when the inliers hold >=
    ALIGN_MIN_POINT_SHARE of all matched points, their point-weighted median |peak| is <= ALIGN_MEDIAN_PEAK_MAX_M, their directions span >=
    ALIGN_NORMAL_SPAN_MIN_DEG (from `geometry` {id: ((ax, az), (bx, bz))}, the processed walls; without geometry `normal_span`, the fit's own
    normalSpanDeg, is used) and (when given) the whole-room matched fraction is >= G_R_MATCHED_MIN. `aliasedWith` on an outlier is information
    only: the parallel wall whose surface its cluster could be (see `alias_partner`), never the decision. Never raises."""
    geometry = geometry or None
    inl, excluded, total = [], [], 0
    for w in walls if isinstance(walls, list) else []:
        if not isinstance(w, dict) or not _num(w.get("id")):
            continue
        n = w.get("matched") if _num(w.get("matched")) else 0
        total += n
        rec = {"id": int(w["id"]), "matched": int(n), "peak": _r(w["peakCm"] / 100) if _num(w.get("peakCm")) else None, "partner": None}
        if not (_num(w.get("peakCm")) and _num(w.get("madCm"))):
            excluded.append(dict(rec, reason="unmeasured"))
        elif n < ALIGN_MIN_WALL_POINTS:
            excluded.append(dict(rec, reason="small"))
        elif abs(w["peakCm"]) / 100 <= ALIGN_INLIER_PEAK_MAX_M and w["madCm"] / 100 <= ALIGN_INLIER_MAD_MAX_M:
            inl.append(w)
        else:
            part = None
            if geometry is not None and abs(w["peakCm"]) / 100 >= ALIGN_ALIAS_MIN_OFFSET_M and int(w["id"]) in geometry:
                hit = alias_partner(int(w["id"]), w["peakCm"] / 100, geometry)
                part = hit[0] if hit else None
            excluded.append(dict(rec, reason="outlier", partner=part))
    pts = sum(w["matched"] for w in inl)
    share = pts / total if total else 0.0
    peaks = sorted((abs(w["peakCm"]) / 100, w["matched"]) for w in inl)
    median, acc = 0.0, 0
    for p, n in peaks:
        acc += n
        if acc * 2 >= pts:
            median = p
            break
    if geometry is not None:
        span = _direction_span([geometry[int(w["id"])] for w in inl if int(w["id"]) in geometry])
    else:
        span = float(normal_span) if _num(normal_span) else 0.0
    why = []
    if not inl:
        why.append("no inlier")
    if share < ALIGN_MIN_POINT_SHARE:
        why.append("inlier share")
    if inl and median > ALIGN_MEDIAN_PEAK_MAX_M:
        why.append("median peak")
    if span < ALIGN_NORMAL_SPAN_MIN_DEG:
        why.append("normal span")
    if matched_fraction is not None and not (_num(matched_fraction) and matched_fraction >= G_R_MATCHED_MIN):
        why.append("matched fraction")
    return {"passed": not why, "failed": why, "share": _r(share), "medianPeak": _r(median),
            "maxPeak": _r(max((p for p, _ in peaks), default=0.0)), "maxMad": _r(max((w["madCm"] / 100 for w in inl), default=0.0)),
            "normalSpan": _r(span, 1), "used": sorted(int(w["id"]) for w in inl), "excluded": sorted(excluded, key=lambda e: e["id"])}


# ---- the extractor ----------------------------------------------------------------------------------------------------

def _clean_align(align):
    a = align if isinstance(align, dict) else {}
    out = {"applied": a.get("applied") if a.get("applied") in ("live", "processed", "none") else "none"}
    for k in ("wallPeak", "wallMad", "matchedFraction", "floorY", "floorYSession", "liveToProcessedDy"):
        out[k] = _r(a[k]) if _num(a.get(k)) else 0.0
    out["degenerate"] = bool(a.get("degenerate", False))
    out["floorDelta"] = None
    out["evidence"] = a["evidence"] if isinstance(a.get("evidence"), str) and len(a["evidence"]) <= 32 else "none"
    out["pointShare"] = _r(a["pointShare"]) if _num(a.get("pointShare")) else 0.0
    out["medianPeak"] = _r(a["medianPeak"]) if _num(a.get("medianPeak")) else 0.0
    out["wallsUsed"] = int(a["wallsUsed"]) if _num(a.get("wallsUsed")) else 0
    out["normalSpan"] = _r(a["normalSpan"], 1) if _num(a.get("normalSpan")) else 0.0
    ex = []
    for e in a.get("wallsExcluded") if isinstance(a.get("wallsExcluded"), list) else []:
        if isinstance(e, dict) and _num(e.get("id")) and e.get("reason") in ("unmeasured", "small", "outlier"):
            ex.append({"id": int(e["id"]), "reason": e["reason"], "matched": int(e["matched"]) if _num(e.get("matched")) else 0,
                       "peak": _r(e["peak"]) if _num(e.get("peak")) else None,
                       "aliasedWith": int(e["partner"]) if _num(e.get("partner")) else None})
    out["wallsExcluded"] = ex[:64]
    out["candidates"] = [{"evidence": c["evidence"], "passed": bool(c.get("passed")), "share": _r(c["share"]) if _num(c.get("share")) else 0.0}
                         for c in (a.get("candidates") if isinstance(a.get("candidates"), list) else [])[:4]
                         if isinstance(c, dict) and isinstance(c.get("evidence"), str) and len(c["evidence"]) <= 32]
    order = ("applied", "wallPeak", "wallMad", "matchedFraction", "degenerate", "floorY", "floorYSession", "liveToProcessedDy", "floorDelta",
             "evidence", "pointShare", "medianPeak", "normalSpan", "wallsUsed", "wallsExcluded", "candidates")
    return {k: out[k] for k in order}


def _clean_sampling(s):
    s = s if isinstance(s, dict) else {}
    num = lambda k, d=0.0: _r(s[k]) if _num(s.get(k)) else d
    return {"cell": num("cell", 0.05), "stride": int(num("stride")), "frames": int(num("frames")), "seconds": num("seconds"),
            "reducedRateSeconds": num("reducedRateSeconds"), "segments": max(1, int(num("segments", 1))),
            "cellCapHit": bool(s.get("cellCapHit", False))}


def extract(cells, cell, xf, floor_poly, walls, objects, align, sampling):
    """LV-2 4 and 5: (block, diag). `block` is the `architecture` dict (floor only), or None when its serialisation would exceed
    64 kB. Never raises: on an internal error the block carries no `floor` and diag["error"] says why."""
    diag = {"error": None, "notes": [], "regions": [], "dropped": []}
    block = {"version": BLOCK_VERSION, "frame": "processed", "sampling": _clean_sampling(sampling), "alignment": _clean_align(align)}
    try:
        floor = _floor(cells, cell, xf, floor_poly, walls, objects, block["alignment"], diag)
    except Exception as exc:  # LV-2 4: an extractor failure must never fail a scan
        diag["error"] = "%s: %s" % (type(exc).__name__, exc)
        floor = None
    if floor is not None:
        block["floor"] = floor
    try:
        size = len(json.dumps(block, allow_nan=False, separators=(",", ":")))
    except (TypeError, ValueError) as exc:
        diag["error"], size, block = "unserialisable: %s" % exc, 0, None
    diag["bytes"] = size
    if block is not None and size > MAX_BLOCK_BYTES:
        diag["dropped"].append("block over %d bytes" % MAX_BLOCK_BYTES)
        block = None
    return block, diag


def _floor(cells, cell, xf, floor_poly, walls, objects, alignment, diag):
    if not isinstance(cells, dict) or not cells or not _num(cell) or cell <= 0:
        diag["notes"].append("no cells")
        return None
    walls, objects = list(walls or []), list(objects or [])
    placed = alignment["applied"] != "none" and xf is not None
    poly = None
    if floor_poly and len(floor_poly) >= 3 and all(len(p) == 2 and _num(p[0]) and _num(p[1]) for p in floor_poly) \
            and abs(_area(floor_poly)) > 0.25:
        poly = list(floor_poly) if _area(floor_poly) > 0 else list(reversed(floor_poly))
    unplaced = not placed or poly is None
    diag["notes"].append("unplaced: %s" % ("no usable fit" if not placed else "no floor polygon") if unplaced else "placed")

    cc = {}      # processed centre of a cell
    def centre(k):
        if k not in cc:
            cc[k] = xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell)
        return cc[k]

    # lattice cells of the floor polygon (placed): `core` inside, `near` inside or within POLY_GROW_M
    core, near = None, None
    if not unplaced:
        inv = [_inv(xf, p) for p in poly]
        i0, i1 = (math.floor(min(p[0] for p in inv) / cell) - 3, math.ceil(max(p[0] for p in inv) / cell) + 3)
        j0, j1 = (math.floor(min(p[1] for p in inv) / cell) - 3, math.ceil(max(p[1] for p in inv) / cell) + 3)
        core, near = set(), set()
        for i in range(i0, i1 + 1):
            for j in range(j0, j1 + 1):
                x, z = centre((i, j))
                if _in_poly(poly, x, z):
                    core.add((i, j))
                    near.add((i, j))
                elif _poly_edge_dist(poly, (x, z)) <= POLY_GROW_M:
                    near.add((i, j))
    # step 1-2: heights in the band, per cell
    E = {}
    for k, row in cells.items():
        if not (isinstance(k, tuple) and len(k) == 2) or (near is not None and k not in near):
            continue
        hs = [(h, w) for h, w in cell_heights(row) if -BAND_MM <= h <= BAND_MM]
        if hs:
            E[k] = [[h, w, None, row.get("upCount"), 1.0 if len(hs) == 1 else MIXED_CELL_AREA] for h, w in hs]   # e[4]: area share
    if not E:
        diag["notes"].append("no usable heights")
        return None
    singles = {k: v[0][0] for k, v in E.items() if len(v) == 1}
    noise0 = _prelim_noise(singles)
    diag["noise_prelim_mm"] = noise0
    flat = [(e[0], e[1], e[4]) for v in E.values() for e in v]
    noise_for_levels = noise0 if noise0 is not None else NOISE_FLOOR_MM
    join = join_window(noise_for_levels)
    diag["join_mm"] = join
    levels = find_levels(flat, noise_for_levels)
    diag["levels_mm"] = [round(c, 1) for c, _ in levels]
    if not levels:
        diag["notes"].append("no level")
        return None
    # step 3: the measured offset to RoomPlan's floor (nearest level within +-DELTA_WINDOW_M of floorY = 0 mm)
    nearest = min(levels, key=lambda lv: abs(lv[0]))
    alignment["floorDelta"] = _r(nearest[0] / 1000) if abs(nearest[0]) <= DELTA_WINDOW_M * 1000 else None
    # step 5: the base is the LOWEST level with enough area
    observed_cells = sum(1 for k in E if core is None or k in core)
    need = max(BASE_MIN_AREA_M2 / (cell * cell), BASE_MIN_SHARE * observed_cells)
    qual = [i for i, (_, n) in enumerate(levels) if n >= need]
    if not qual:
        diag["notes"].append("no level holds the base area")
        return None
    # the base is the LOWEST qualifying level, unless that is a pit: not the dominant level, under PIT_MIN_SHARE of the observed floor and
    # under PIT_MIN_AREA_M2 (a tub bottom, a shower tray, a drain). A level lower than the base is a region of negative elevation.
    dominant = max(qual, key=lambda i: levels[i][1])
    base_i = dominant
    for i in qual:
        n = levels[i][1]
        if i == dominant or n / max(1, observed_cells) >= PIT_MIN_SHARE or n * cell * cell >= PIT_MIN_AREA_M2:
            base_i = i
            break
    diag["pits"] = [i for i in qual if i < base_i]
    centres = [c for c, _ in levels]
    base_mm = centres[base_i]
    diag["base_mm"] = base_mm
    for v in E.values():
        for e in v:
            k = min(range(len(centres)), key=lambda q: abs(e[0] - centres[q]))
            e[2] = k if abs(e[0] - centres[k]) <= join else None
    # final noise: MAD of base cells (>= NOISE_EDGE_MARGIN cells from a non-base cell), as LV-1 G-N
    base_keys = {k for k, v in E.items() if any(e[2] == base_i for e in v)}
    other = {k for k, v in E.items() if any(e[2] is not None and e[2] != base_i for e in v)}
    far = {k for k in base_keys if not any((k[0] + a, k[1] + b) in other for a in range(-NOISE_EDGE_MARGIN, NOISE_EDGE_MARGIN + 1)
                                           for b in range(-NOISE_EDGE_MARGIN, NOISE_EDGE_MARGIN + 1))}
    pool = far if len(far) >= 30 else base_keys
    bh = [e[0] for k in pool for e in E[k] if e[2] == base_i]
    noise_mm = _mad(bh, _median(bh))
    diag["noise_mm"] = noise_mm
    elev = lambda mm: (mm - base_mm) / 1000.0
    lv_cells, lv_area = {}, {}
    for k, v in E.items():
        for e in v:
            if e[2] is not None:
                lv_cells.setdefault(e[2], []).append(e[0])
                lv_area[e[2]] = lv_area.get(e[2], 0.0) + e[4]
    level_out = [{"elevation": 0.0, "mad": _r(_mad(lv_cells[base_i]) / 1000), "area": _r(lv_area[base_i] * cell * cell)}]
    others = sorted((i for i in range(len(centres)) if i != base_i), key=lambda i: centres[i])
    for i in others:
        level_out.append({"elevation": _r(elev(_median(lv_cells[i]))), "mad": _r(_mad(lv_cells[i]) / 1000),
                          "area": _r(lv_area[i] * cell * cell)})
    if len(level_out) > MAX_LEVELS:
        keep = sorted(level_out[1:], key=lambda l: -l["area"])[:MAX_LEVELS - 1]
        level_out = [level_out[0]] + sorted(keep, key=lambda l: l["elevation"])
        diag["dropped"].append("levels over %d" % MAX_LEVELS)

    ramps = _ramps(E, centres, cell, xf if not unplaced else None, join, diag)
    ramp_cells = set(k for r in ramps for k in r["cells"])
    below = _below_resolution(E, base_i, base_mm, noise_mm, centres, ramp_cells)
    diag["below_resolution"] = below
    floor = {"analysis": ANALYSIS, "baseOffset": _r(base_mm / 1000), "noiseMad": _r(noise_mm / 1000), "coverage": 0.0,
             "coverageBaseAndTop": 0.0, "unplaced": unplaced, "levels": level_out, "regions": [], "ramps": [], "belowResolution": below, "unknown": [],
             "boxChecks": []}
    if unplaced:
        return floor

    # ---- placed: coverage, unknown, regions, boxes
    fp = set()    # cells under any RoomPlan object footprint
    foot_nonstairs = set()
    for o in objects:
        rect = o.get("rect")
        if not rect or len(rect) < 3:
            continue
        inv = [_inv(xf, p) for p in rect]
        for i in range(math.floor(min(p[0] for p in inv) / cell) - 1, math.ceil(max(p[0] for p in inv) / cell) + 2):
            for j in range(math.floor(min(p[1] for p in inv) / cell) - 1, math.ceil(max(p[1] for p in inv) / cell) + 2):
                if _in_rect(rect, *centre((i, j))):
                    fp.add((i, j))
                    if o.get("category") != "stairs":
                        foot_nonstairs.add((i, j))
    obst = _obstacles(walls, objects, poly, E, cell, xf, centre, base_mm, join)
    diag["obstacles"] = [{"type": f["type"], "a": [_r(f["a"][0]), _r(f["a"][1])], "b": [_r(f["b"][0]), _r(f["b"][1])]} for f in obst["faces"]]
    obs_all = set(E)
    free = core - fp
    unk = _components(free - obs_all)
    unk = [c for c in unk if len(c) >= UNKNOWN_MIN_CELLS]
    unk.sort(key=lambda c: (-len(c), c[0]))
    for comp in unk[:MAX_UNKNOWN]:
        loops = [l for l in trace_loops(set(comp)) if _area(l) > 0]
        if loops:
            ring = [xf.apply(i * cell, j * cell) for i, j in max(loops, key=_area)]
            floor["unknown"].append([[_r(x), _r(z)] for x, z in simplify_ring(ring, MAX_UNKNOWN_VERTS)])
    if len(unk) > MAX_UNKNOWN:
        diag["dropped"].append("unknown patches over %d" % MAX_UNKNOWN)

    # regions: per level other than the base
    regions = []
    for li in others:
        mask = {k for k, v in E.items() if k in core and any(e[2] == li for e in v)}
        warea = lambda keys: sum(e[4] for k in keys for e in E[k] if e[2] == li)
        if warea(mask) < REGION_MIN_CELLS:
            if mask:
                diag["dropped"].append("level %d: %.0f cells under the region minimum" % (li, warea(mask)))
            continue
        bridged = set()
        for i, j in mask:
            for di, dj in _N8:
                c = (i + di, j + dj)
                if c in core and c not in obs_all and c not in mask and c not in bridged:
                    if any((i + di - a, j + dj - b) in mask and (i + di + a, j + dj + b) in mask for a, b in ((1, 0), (0, 1), (1, 1), (1, -1))):
                        bridged.add(c)
        for comp in _components(mask | bridged):
            obs = [k for k in comp if k in mask]
            if warea(obs) < REGION_MIN_CELLS:
                diag["dropped"].append("level %d: component of %.0f observed cells" % (li, warea(obs)))
                continue
            cset = set(comp) | _fill_holes(set(comp), core, obs_all)
            regions.append({"li": li, "set": cset, "obs": set(obs)})
    reach = _reachable(regions, E, base_i, base_mm, ramps)
    out_regions = []
    for ri, r in enumerate(regions):
        poly_edges = [(poly[q], poly[(q + 1) % len(poly)]) for q in range(len(poly))]
        rec = _region_block(r, reach[ri], E, centres, base_mm, base_i, cell, xf, walls, foot_nonstairs, core, ramp_cells, diag,
                            list(walls) + poly_edges, obst)
        if rec is not None:
            out_regions.append(rec)
    out_regions.sort(key=lambda r: (-r[0]["area"], r[0]["elevation"]))
    if len(out_regions) > MAX_REGIONS:
        diag["dropped"].append("regions over %d" % MAX_REGIONS)
    floor["regions"] = [r for r, _ in out_regions[:MAX_REGIONS]]
    diag["regions"] = [d for _, d in out_regions[:MAX_REGIONS]]
    _stair_run(floor["regions"], diag)
    # coverage (Rev 4, LV-1 3.5 G-V): share of the free floor (polygon outside object footprints) with a usable height within COVERAGE_LEVEL_TOL_MM
    # of a FLOOR level: the base and the levels of the offered (MEDIUM/HIGH) regions, never furniture levels; `coverageBaseAndTop` counts the base
    # and the single largest offered level only (the figure before Rev 4, kept for comparison).
    offered = [r for r in floor["regions"] if r["confidence"] != "LOW"]
    def covered(level_mms):
        hit = sum(1 for k in free if any(abs(e[0] - m) <= COVERAGE_LEVEL_TOL_MM for e in E.get(k, ()) for m in level_mms))
        return _r(hit / len(free)) if free else 0.0
    floor["coverage"] = covered([base_mm] + [base_mm + r["elevation"] * 1000 for r in offered])
    floor["coverageBaseAndTop"] = covered([base_mm] + [base_mm + r["elevation"] * 1000 for r in sorted(offered, key=lambda r: -r["area"])[:1]])
    diag["coverage_any_usable"] = _r(len(free & obs_all) / len(free)) if free else 0.0
    for r in ramps[:MAX_RAMPS]:
        floor["ramps"].append({"polygon": r["polygon"], "low": _r(elev(r["low_mm"])), "high": _r(elev(r["high_mm"]))})
    # step 13: boxes
    for o in objects:
        if o.get("category") == "stairs" and isinstance(o.get("dims"), (tuple, list)) and o["dims"][1] < BOX_MAX_HEIGHT_M \
                and o.get("rect") and len(floor["boxChecks"]) < MAX_BOXES:
            floor["boxChecks"].append(_box_check(o, E, cell, xf, base_mm, centre, join))
    return floor


def _is_across(e, centres, li, pit):
    """An entry assigned to the level a region steps to: below a raised region, above a pit."""
    return e[2] is not None and ((centres[e[2]] > centres[li] + 1e-9) if pit else (centres[e[2]] < centres[li] - 1e-9))


def _inv(xf, p):
    """Processed -> session (a rigid transform's inverse)."""
    return xf.inverse(p[0], p[1])


def _fill_holes(cset, core, obs_all):
    """LV-2 5.8: holes under HOLE_FILL_MAX_CELLS cells are filled only when every cell of the hole is unobserved."""
    i0, i1 = min(i for i, _ in cset) - 1, max(i for i, _ in cset) + 1
    j0, j1 = min(j for _, j in cset) - 1, max(j for _, j in cset) + 1
    outside, queue = {(i0, j0)}, deque([(i0, j0)])
    while queue:
        i, j = queue.popleft()
        for di, dj in _N4:
            c = (i + di, j + dj)
            if i0 <= c[0] <= i1 and j0 <= c[1] <= j1 and c not in cset and c not in outside:
                outside.add(c)
                queue.append(c)
    enclosed = {(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)} - cset - outside
    fill = set()
    for hole in _components(enclosed, _N4):
        if len(hole) < HOLE_FILL_MAX_CELLS and all(c in core and c not in obs_all for c in hole):
            fill.update(hole)
    return fill


def _below_resolution(E, base_i, base_mm, noise_mm, centres, ramp_cells):
    """Count of coherent offsets from the base that are under the detectable minimum (door sill, rug, a tile change): cells whose
    height nearest the base, after a 3 x 3 median, lies between max(BELOW_MIN_MM, BELOW_NOISE_K x noise) and the level separation,
    in pieces of >= BELOW_MIN_CELLS cells, away from real levels (BELOW_EXCL_CELLS) and ramps (RAMP_FOOT_EXCL)."""
    sep = max(LEVEL_SEP_MIN_MM, LEVEL_SEP_NOISE_K * noise_mm)
    lo = max(BELOW_MIN_MM, BELOW_NOISE_K * noise_mm)
    if lo >= sep:
        return 0
    off = {k: min((e[0] - base_mm for e in v), key=abs) for k, v in E.items()}
    real = {k for k, v in E.items() if any(e[2] is not None and e[2] != base_i for e in v)}
    excl = _dilate(real, BELOW_EXCL_CELLS) | (_dilate(ramp_cells, RAMP_FOOT_EXCL) if ramp_cells else set())
    cand = set()
    for (i, j) in off:
        if (i, j) in excl:
            continue
        vals = [off[(i + a, j + b)] for a in (-1, 0, 1) for b in (-1, 0, 1) if (i + a, j + b) in off]
        if len(vals) >= 8 and lo <= abs(_median(vals)) < sep:
            cand.add((i, j))
    # fragments within two cells are one piece; a piece counts with >= BELOW_MIN_CELLS cells of its own
    return sum(1 for c in _components(_dilate(cand, 1)) if len(cand.intersection(c)) >= BELOW_MIN_CELLS)


def _ramps(E, centres, cell, xf, join, diag):
    """LV-2 5.7: cells whose height lies between two adjacent levels (outside +-LEVEL_JOIN_MM of both) in a connected band of
    >= RAMP_MIN_CELLS cells, >= RAMP_MIN_BAND_CELLS long along the slope, heights rising monotonically (correlation along the
    slope >= RAMP_MIN_CORR), spanning >= RAMP_MIN_SPAN_SHARE of the gap, and touching both levels."""
    out = []
    order = sorted(centres)
    between = {}
    for k, v in E.items():
        if len(v) != 1 or v[0][2] is not None:
            continue
        h = v[0][0]
        for a, b in zip(order, order[1:]):
            if a + join < h < b - join:
                between[k] = (h, a, b)
    groups = {}
    for k, (h, a, b) in between.items():
        groups.setdefault((a, b), set()).add(k)
    for (a, b), keys in sorted(groups.items()):
        for comp in _components(keys):
            if len(comp) < RAMP_MIN_CELLS:
                continue
            hs = [between[k][0] for k in comp]
            # slope direction from the least-squares plane h = c + gx x + gz z (cell units)
            n = len(comp)
            mx, mz, mh = sum(k[0] for k in comp) / n, sum(k[1] for k in comp) / n, sum(hs) / n
            sxx = sum((k[0] - mx) ** 2 for k in comp)
            szz = sum((k[1] - mz) ** 2 for k in comp)
            sxz = sum((k[0] - mx) * (k[1] - mz) for k in comp)
            sxh = sum((k[0] - mx) * (h - mh) for k, h in zip(comp, hs))
            szh = sum((k[1] - mz) * (h - mh) for k, h in zip(comp, hs))
            det = sxx * szz - sxz * sxz
            if abs(det) < 1e-9:
                continue
            gx, gz = (sxh * szz - szh * sxz) / det, (szh * sxx - sxh * sxz) / det
            g = math.hypot(gx, gz)
            if g < 1e-9:
                continue
            ux, uz = gx / g, gz / g
            proj = [(k[0] - mx) * ux + (k[1] - mz) * uz for k in comp]
            length = max(proj) - min(proj) + 1
            vp = sum((p) ** 2 for p in proj)
            vh = sum((h - mh) ** 2 for h in hs)
            corr = sum(p * (h - mh) for p, h in zip(proj, hs)) / math.sqrt(vp * vh) if vp > 0 and vh > 0 else 0.0
            span = max(hs) - min(hs)
            if length < RAMP_MIN_BAND_CELLS or corr < RAMP_MIN_CORR or span < RAMP_MIN_SPAN_SHARE * (b - a - 2 * join):
                continue
            ring = sorted(set(comp))
            pts = []
            for i, j in ring:
                for da in (0, 1):
                    for db in (0, 1):
                        pts.append(((i + da) * cell, (j + db) * cell))
            hull = _hull(pts)
            if xf is not None:
                hull = [xf.apply(x, z) for x, z in hull]
            polygon = [[_r(x), _r(z)] for x, z in simplify_ring(hull, MAX_RAMP_VERTS)]
            out.append({"cells": set(comp), "low_mm": a, "high_mm": b, "polygon": polygon})
    out.sort(key=lambda r: -len(r["cells"]))
    diag["ramps"] = len(out)
    return out


def _hull(points):
    p = sorted(set(points))
    if len(p) < 3:
        return p
    lower, upper = [], []
    for q in p:
        while len(lower) >= 2 and _cross(lower[-2], lower[-1], q) <= 0:
            lower.pop()
        lower.append(q)
    for q in reversed(p):
        while len(upper) >= 2 and _cross(upper[-2], upper[-1], q) <= 0:
            upper.pop()
        upper.append(q)
    return lower[:-1] + upper[:-1]


def _reachable(regions, E, base_i, base_mm, ramps):
    """LV-2 4.1 `reachable`: joined to the base by one riser of at most REACH_MAX_RISER_M or a chain of such (regions touching
    within REACH_TOUCH_CELLS cells, each hop at most that high), or through a ramp (no height limit). {region index: bool}."""
    by_cell = {}
    for ri, r in enumerate(regions):
        for k in r["obs"]:
            by_cell.setdefault(k, set()).add(ri)
    base_cells = {k for k, v in E.items() if any(e[2] == base_i for e in v)}
    height = {-1: base_mm}
    for ri, r in enumerate(regions):
        height[ri] = _median([e[0] for k in r["obs"] for e in E[k] if e[2] == r["li"]])
    touch = {x: set() for x in range(-1, len(regions))}
    link = {x: set() for x in range(-1, len(regions))}

    def near(keys, radius):
        found = set()
        for i, j in keys:
            for a in range(-radius, radius + 1):
                for b in range(-radius, radius + 1):
                    c = (i + a, j + b)
                    if c in base_cells:
                        found.add(-1)
                    found.update(by_cell.get(c, ()))
        return found
    for ri, r in enumerate(regions):
        for rj in near(r["obs"], REACH_TOUCH_CELLS):
            if rj != ri:
                touch[ri].add(rj)
                touch[rj].add(ri)
    for rp in ramps:
        t = sorted(near(rp["cells"], RAMP_TOUCH_CELLS))
        for x in t:
            link[x].update(y for y in t if y != x)
    seen, queue = {-1}, deque([-1])
    while queue:
        x = queue.popleft()
        hops = [y for y in touch[x] if abs(height[y] - height[x]) <= REACH_MAX_RISER_M * 1000] + list(link[x])
        for y in sorted(set(hops)):
            if y not in seen:
                seen.add(y)
                queue.append(y)
    return {ri: ri in seen for ri in range(len(regions))}


def _ring_points(poly, step=0.05):
    pts = []
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / step))
        pts += [(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n) for t in range(n)]
    return pts


def _min_width(poly):
    """Smallest width of a polygon (rotating calipers on its convex hull), metres."""
    hull = _hull(poly)
    if len(hull) < 3:
        return 0.0
    best = 1e9
    for i in range(len(hull)):
        a, b = hull[i], hull[(i + 1) % len(hull)]
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        if length > 1e-9:
            best = min(best, max(abs(_cross(a, b, p)) for p in hull) / length)
    return best


def _region_block(r, reachable, E, centres, base_mm, base_i, cell, xf, walls, foot, core, ramp_cells, diag, wall_lines=None, obst=None):
    """One region of LV-2 4.1 from its cell set: outline (5.8), edges (5.9), evidence (5.10), confidence (5.11).
    Returns (CaptureFloorRegion dict, diagnostics dict) or None when no outline can be made."""
    li, cset, obs = r["li"], r["set"], r["obs"]
    pit = centres[li] < centres[base_i] - 1e-9
    # LV-2 5.8 outline: marching squares on the region mask as a signed field (+1 region cell, 0 a region cell mixed with the level it steps
    # to (it marks the edge), -1 every other cell: seen at another height, unobserved, outside the floor polygon: nothing is filled in),
    # smoothed 3 x 3 so a missing edge cell does not notch the outline; the zero contour is then simplified (Douglas-Peucker).
    def outline(cset):
        ci0, ci1 = min(i for i, _ in cset) - 3, max(i for i, _ in cset) + 3
        cj0, cj1 = min(j for _, j in cset) - 3, max(j for _, j in cset) + 3
        raw_f = {}
        for i in range(ci0, ci1 + 1):
            for j in range(cj0, cj1 + 1):
                k = (i, j)
                if k in cset:
                    raw_f[k] = 0.0 if any(_is_across(e, centres, li, pit) for e in E.get(k, ())) else 1.0
                else:
                    raw_f[k] = -1.0
        smooth = {}
        for i in range(ci0 + 1, ci1):
            for j in range(cj0 + 1, cj1):
                smooth[(i, j)] = sum(w * raw_f[(i + a, j + b)] for a, b, w in _BLUR) / 16.0
        loops = contour_loops(smooth, ci0 + 1, ci1 - 1, cj0 + 1, cj1 - 1)
        outers = sorted((l for l in loops if _area(l) > 0), key=_area, reverse=True)
        if not outers:
            return None
        to_p = lambda loop: [xf.apply((i + 0.5) * cell, (j + 0.5) * cell) for i, j in loop]
        pre = simplify_ring(to_p(outers[0]), MAX_VERTS)
        fallback = len(pre) < 3 or not _is_simple(pre)
        if fallback:
            pre = simplify_ring(_hull(to_p(outers[0])), MAX_VERTS)
        dropped_area = sum(_area(l) for l in outers[1:]) * cell * cell     # other outer loops (a diagonal pinch): only the largest is kept
        outer, nsnap = snap_to_walls(pre, walls)
        holes_l = sorted((l for l in loops if _area(l) < 0), key=_area)[:MAX_HOLES]
        holes_pre = [simplify_ring(to_p(h), MAX_HOLE_VERTS) for h in holes_l]
        holes_pre = [h for h in holes_pre if len(h) >= 3]
        area = abs(_area(outer)) - sum(abs(_area(h)) for h in holes_pre)
        return outer, holes_pre, area, dropped_area, fallback, nsnap
    res = outline(cset)
    if res is None:
        diag["dropped"].append("region without an outline")
        return None
    outer, holes_pre, area, dropped_area, fallback, nsnap = res
    if fallback:
        diag["notes"].append("outline fell back to the convex hull")
    hs = [e[0] for k in obs for e in E[k] if e[2] == li]
    med = _median(hs)
    elevation = (med - base_mm) / 1000
    mad = _mad(hs, med) / 1000
    contact_pts = _ring_points(outer)
    near_wall = lambda p, w: _seg_dist(p, w[0], w[1]) <= WALL_CONTACT_M
    wall_contact = (sum(1 for p in contact_pts if any(near_wall(p, w) for w in walls)) / len(contact_pts)) if contact_pts and walls else 0.0
    walls_touched = sum(1 for w in walls if sum(1 for p in contact_pts if near_wall(p, w)) * 0.05 >= WALL_TOUCH_MIN_LEN_M)
    width = _min_width(outer)
    overlap = len([k for k in obs if k in foot]) / len(obs)
    interior = [k for k in obs if all((k[0] + a, k[1] + b) in cset for a, b in _N8)]
    beneath = (sum(1 for k in interior if any(e[2] == base_i for e in E[k])) / len(interior)) if interior else 0.0
    coverage = len(obs) / len(cset)
    edges, edge_flags = _edges(cset, li, E, cell, xf, core, ramp_cells, centres, base_mm, walls, pit)
    # step 11: confidence
    low, caps = [], []
    if overlap >= LOW_OBJECT_OVERLAP:
        low.append("objectOverlap")
    if beneath >= LOW_FLOOR_BENEATH:
        low.append("floorBeneath")
    if not reachable:
        low.append("notReachable")
    if coverage < LOW_COVERAGE:
        low.append("coverage")
    if wall_contact < FREE_STANDING_CONTACT and area < LOW_SEAT_AREA_M2 and LOW_SEAT_LO_M < abs(elevation) < LOW_SEAT_HI_M:
        low.append("seatHeight")
    if elevation > TOO_HIGH_M:
        low.append("tooHighForFloor")
    if elevation > MAX_PLAUSIBLE_RAISED_M:
        caps.append("maxElevation")
    if width < NARROW_WIDTH_M and walls_touched <= 1:
        caps.append("narrow")
    if pit:
        caps.append("pit")
    best_obs = max((e["observed"] for e in edges), default=0.0)
    high = (not low and not caps and coverage >= HIGH_COVERAGE and best_obs >= EDGE_OBSERVED_MIN and mad <= HIGH_MAD_M
            and wall_contact >= HIGH_WALL_CONTACT)
    confidence = "LOW" if low else ("HIGH" if high else "MEDIUM")
    # Rev 6: the confidence above rests on the edges and the outline AS OBSERVED; the extension below never raises it, and an offered
    # region keeps it only when the extended main edge reaches walls at both ends on an observed fraction >= EDGE_EXT_KEEP_OBSERVED
    ext_note = None
    if confidence != "LOW" and edges and wall_lines:
        ext_note = _extend_main_edge(edges, cset, E, li, pit, centres, cell, xf, core, foot, wall_lines, base_i, obst, elevation)
        if ext_note and ext_note["extended"]:
            ok_keep = ext_note["bothWalls"] and edges[0]["observed"] >= EDGE_EXT_KEEP_OBSERVED
            if confidence == "HIGH" and not ok_keep:
                confidence = "MEDIUM"
            fill = ext_note["fill"]
            if fill:
                res2 = outline(cset | fill)
                if res2 is not None:
                    ext_note["areaBefore"] = _r(area)
                    outer, holes_pre, area, dropped_area, fallback, nsnap = res2
                    ext_note["areaAfter"] = _r(area)
    for e in edges:
        if "observedLength" not in e:     # an edge as fitted: its observed length is the covered share of its own length, nothing is inferred
            ln = math.dist(e["a"], e["b"])
            e["observedLength"], e["inferredLength"] = _r(e["observed"] * ln), 0.0
            e["endKinds"] = ["wall" if q else "observed" for q in e["_pin"]]
        for k in ("_c", "_u", "_t", "_ov", "_pin"):
            e.pop(k, None)
    ev = [("observed" if e["observed"] >= EDGE_OBSERVED_MIN else "inferred" if e["observed"] >= EDGE_MIN_OBSERVED else "unknown") for e in edges]
    block = {"kind": "pit" if pit else "tooHighForFloor" if elevation > TOO_HIGH_M else "raised",
             "elevation": _r(elevation), "mad": _r(mad), "polygon": [[_r(x), _r(z)] for x, z in outer],
             "holes": [[[_r(x), _r(z)] for x, z in h] for h in holes_pre], "area": _r(area),
             "samples": int(sum(E[k][0][3] or 0 for k in obs if E[k])), "coverage": _r(coverage), "edges": edges,
             "wallContact": _r(wall_contact), "objectOverlap": _r(overlap), "floorBeneath": _r(beneath), "reachable": bool(reachable),
             "confidence": confidence}
    if fallback:
        block["outlineFallback"] = True
    if dropped_area > 0:
        block["droppedOuterArea"] = _r(dropped_area)
    return block, {"level": li, "cells": len(cset), "observedCells": len(obs), "lowRules": low, "caps": caps, "high": high,
                   "edgeEvidence": ev, "edgeFlags": edge_flags, "edgeExtension": {k: v for k, v in (ext_note or {}).items() if k != "fill"}, "snappedVertices": nsnap, "stairLike": False, "minWidth": width,
                   "wallsTouched": walls_touched}


def _tls(points):
    """Total-least-squares line through points: (centroid, unit direction, RMS of the perpendicular residuals)."""
    n = len(points)
    mx, mz = sum(p[0] for p in points) / n, sum(p[1] for p in points) / n
    sxx = sum((p[0] - mx) ** 2 for p in points)
    szz = sum((p[1] - mz) ** 2 for p in points)
    sxz = sum((p[0] - mx) * (p[1] - mz) for p in points)
    ang = 0.5 * math.atan2(2 * sxz, sxx - szz)
    u = (math.cos(ang), math.sin(ang))
    return (mx, mz), u, math.sqrt(sum(((p[0] - mx) * -u[1] + (p[1] - mz) * u[0]) ** 2 for p in points) / n)


def _best_line(items, used):
    """The line with most boundary points within EDGE_INLIER_M (Hough-style scan over directions, refined by total least squares), as
    the longest contiguous run of its inliers: (items, centroid, direction, rms) or None."""
    pool = [it for k, it in enumerate(items) if k not in used]
    if len(pool) < EDGE_MIN_POINTS:
        return None
    best = None
    for step in range(int(180 / EDGE_ANGLE_STEP_DEG)):
        th = math.radians(step * EDGE_ANGLE_STEP_DEG)
        nx, nz = -math.sin(th), math.cos(th)
        offs = sorted((it[0][0] * nx + it[0][1] * nz, k) for k, it in enumerate(items) if k not in used)
        lo = 0
        for hi in range(len(offs)):
            while offs[hi][0] - offs[lo][0] > 2 * EDGE_INLIER_M:
                lo += 1
            if best is None or hi - lo + 1 > best[0]:
                best = (hi - lo + 1, step, lo, hi, offs)
    if best is None or best[0] < EDGE_MIN_POINTS:
        return None
    _, _, lo, hi, offs = best
    members = [k for _, k in offs[lo:hi + 1]]
    for _ in range(3):   # refine: fit, then take every point within the tolerance of the fitted line
        c, u, _ = _tls([items[k][0] for k in members])
        members = [k for k in range(len(items)) if k not in used
                   and abs((items[k][0][0] - c[0]) * -u[1] + (items[k][0][1] - c[1]) * u[0]) <= EDGE_INLIER_M]
        if len(members) < EDGE_MIN_POINTS:
            return None
    along = sorted(((items[k][0][0] - c[0]) * u[0] + (items[k][0][1] - c[1]) * u[1], k) for k in members)
    runs, cur = [], [along[0]]
    for prev, nxt in zip(along, along[1:]):
        if nxt[0] - prev[0] > EDGE_GAP_M:
            runs.append(cur)
            cur = []
        cur.append(nxt)
    runs.append(cur)
    run = max(runs, key=lambda r: (len(r), -r[0][0]))
    keep = [k for _, k in run]
    c, u, rms = _tls([items[k][0] for k in keep])
    return keep, c, u, rms


def _across_the_band(cset, b, n, E, core, centres, li, pit):
    """Rev 4: the entries of the nearest cell of the stepped-to level that lies beyond the crack (on its outward side, within EDGE_SHADOW_CELLS,
    with no region cell on the straight way there), else []. A real step is not sharp in the grid: the foot of a riser is a band of
    unobserved (shadow) cells and cells of intermediate height (smear), so the lower level starts several cells away from the region."""
    best = None
    r = EDGE_SHADOW_CELLS
    for dj in range(-r, r + 1):
        for di in range(-r, r + 1):
            a = (b[0] + di, b[1] + dj)
            d2 = di * di + dj * dj
            if d2 > r * r or di * n[0] + dj * n[1] < 1 or a not in core or (best is not None and d2 >= best[0]):
                continue
            hit = [e for e in E.get(a, ()) if _is_across(e, centres, li, pit)]
            if not hit:
                continue
            steps = 2 * int(math.sqrt(d2)) + 1
            if any((b[0] + round(di * q / steps), b[1] + round(dj * q / steps)) in cset for q in range(1, steps)):
                continue
            best = (d2, hit)
    return best[1] if best else []


def _edges(cset, li, E, cell, xf, core, ramp_cells, centres, base_mm, walls, pit):
    """LV-2 5.9: the straight pieces of the boundary against a LOWER level (a pit: a higher one). Boundary points are the cracks between a
    region cell and an in-room non-region cell, kept only where a cell of that other level is observed within EDGE_POINT_WINDOW cells, or
    (Rev 4) beyond the crack within EDGE_SHADOW_CELLS with no region cell on the way (a real riser is a band of shadow and smear cells, so the
    lower level starts several cells away; an outline round an unobserved hole with no lower level near is not an edge); a cell that also holds
    that level marks the edge by its centre. Lines are taken out one at a time (most boundary points within EDGE_INLIER_M, total-least-squares
    fit); collinear pieces across gaps up to EDGE_GAP_M are one edge and `observed` is the share of its length covered by boundary points
    (each supports EDGE_COVER_M to both sides along the line), so a gap lowers it; a weaker line in the riser band of a stronger one (`_same_band`)
    is dropped. Edges under EDGE_MIN_OBSERVED are dropped
    (the best one is kept, and flagged, when none reaches it); the rest are ordered by observed x length. `riser` is None: the grid holds no
    near-vertical samples (the wall class is not serialised). Returns (edges, flags)."""
    pts = {}
    for i, j in sorted(cset):
        mixed = any(_is_across(e, centres, li, pit) for e in E.get((i, j), ()))
        for di, dj in _N4:
            b = (i + di, j + dj)
            if b in cset or b not in core or b in ramp_cells:
                continue
            found = [e for dj2 in range(-EDGE_POINT_WINDOW, EDGE_POINT_WINDOW + 1) for di2 in range(-EDGE_POINT_WINDOW, EDGE_POINT_WINDOW + 1)
                     if (b[0] + di2, b[1] + dj2) in core for e in E.get((b[0] + di2, b[1] + dj2), ()) if _is_across(e, centres, li, pit)]
            if not found and not mixed:
                found = _across_the_band(cset, b, (di, dj), E, core, centres, li, pit)
            if not found and not mixed:
                continue
            p = xf.apply((i + 0.5) * cell, (j + 0.5) * cell) if mixed else xf.apply((i + 0.5 + 0.5 * di) * cell, (j + 0.5 + 0.5 * dj) * cell)
            pts.setdefault((round(p[0], 6), round(p[1], 6)), (p, (i, j), b, found))
    items = [pts[k] for k in sorted(pts)]
    if len(items) > EDGE_MAX_POINTS:
        items = items[::int(math.ceil(len(items) / EDGE_MAX_POINTS))]
    used, cands, searches = set(), [], 0
    while searches < EDGE_MAX_LINES:
        searches += 1
        found_line = _best_line(items, used)
        if found_line is None:
            break
        keep, c, u, rms = found_line
        along = sorted((items[k][0][0] - c[0]) * u[0] + (items[k][0][1] - c[1]) * u[1] for k in keep)
        length = along[-1] - along[0]
        used.update(keep)
        if length < EDGE_MIN_LEN_M:
            continue
        for k, it in enumerate(items):       # a ragged edge leaves a second row of boundary points beside the line: the same edge
            t = (it[0][0] - c[0]) * u[0] + (it[0][1] - c[1]) * u[1]
            if along[0] - cell <= t <= along[-1] + cell and abs((it[0][0] - c[0]) * -u[1] + (it[0][1] - c[1]) * u[0]) <= EDGE_DUP_M:
                used.add(k)
        covered, reach = 0.0, along[0]          # union of [t - EDGE_COVER_M, t + EDGE_COVER_M] inside [first, last]
        for t in along:
            lo, hi = max(t - EDGE_COVER_M, reach), min(t + EDGE_COVER_M, along[-1])
            if hi > lo:
                covered += hi - lo
                reach = hi
        observed = min(1.0, covered / length)
        ends_k = [_line_end(c, u, t, walls) for t in (along[0], along[-1])]
        ends = [x[0] for x in ends_k]
        lower = [(e[2], e[0]) for k in keep for e in items[k][3]]
        lv = [l for l, _ in lower if l is not None]
        to = ((centres[max(sorted(set(lv)), key=lv.count)] if lv else _median([h for _, h in lower])) - base_mm) / 1000 if lower else 0.0
        out_vec = [(xf.apply((b[0] - i) * cell, (b[1] - j) * cell)[0] - xf.apply(0.0, 0.0)[0], xf.apply((b[0] - i) * cell, (b[1] - j) * cell)[1] - xf.apply(0.0, 0.0)[1])
                   for _, (i, j), b, _ in (items[k] for k in keep)]
        ov = (sum(v[0] for v in out_vec) / len(out_vec), sum(v[1] for v in out_vec) / len(out_vec))
        cands.append({"a": [_r(ends[0][0]), _r(ends[0][1])], "b": [_r(ends[1][0]), _r(ends[1][1])], "rms": _r(rms), "observed": _r(observed),
                      "riser": None, "toElevation": _r(to), "_w": observed * length, "_c": c, "_u": u, "_t": (along[0], along[-1]), "_ov": ov, "_pin": (ends_k[0][1], ends_k[1][1])})
    cands.sort(key=lambda e: (-e["_w"], e["a"]))
    kept = []
    for e in cands:      # the same riser band seen as a second, offset line: dropped in favour of the stronger one
        if any(_same_band(e, k) for k in kept):
            continue
        kept.append(e)
    cands = kept
    good = [e for e in cands if e["observed"] >= EDGE_MIN_OBSERVED]
    flags = []
    if not good and cands:
        good = cands[:1]
        flags.append("onlyEdgeBelowObservedMinimum")
    for e in good:
        del e["_w"]
    return good[:MAX_EDGES], flags


def _same_band(e, k):
    """Rev 4: candidate edge `e` lies in the riser band of the stronger `k`: the region on the same side of both, and either about parallel
    (EDGE_BAND_DUP_ANGLE_DEG), overlapping `k` over at least half of the shorter one and within EDGE_BAND_DUP_M of it across (at e's centre),
    or both its ends within EDGE_BAND_DUP_M of the segment of `k` (a chord across a blurred band is not another edge)."""
    cu, ku = e["_u"], k["_u"]
    if (e["_ov"][0] * k["_ov"][0] + e["_ov"][1] * k["_ov"][1]) <= 0:
        return False
    ce, ck = e["_c"], k["_c"]
    ends_e = [(ce[0] + t * cu[0], ce[1] + t * cu[1]) for t in e["_t"]]
    ends_k = [(ck[0] + t * ku[0], ck[1] + t * ku[1]) for t in k["_t"]]
    if all(_seg_dist(q, ends_k[0], ends_k[1]) <= EDGE_BAND_DUP_M for q in ends_e):
        return True
    if abs(cu[0] * ku[0] + cu[1] * ku[1]) < math.cos(math.radians(EDGE_BAND_DUP_ANGLE_DEG)):
        return False
    nk = (-ku[1], ku[0])
    te = sorted((q[0] - ck[0]) * ku[0] + (q[1] - ck[1]) * ku[1] for q in ends_e)
    lo, hi = max(te[0], k["_t"][0]), min(te[1], k["_t"][1])
    shorter = min(te[1] - te[0], k["_t"][1] - k["_t"][0])
    return hi - lo >= 0.5 * shorter and abs((ce[0] - ck[0]) * nk[0] + (ce[1] - ck[1]) * nk[1]) <= EDGE_BAND_DUP_M


def _line_end(c, u, t, walls):
    """One end of a fitted line (centroid c, unit direction u) at signed distance t along it: pinned to a wall line when the line meets
    one within EDGE_END_REACH_M of that last boundary cell (and not at a flat angle), else the last boundary cell itself."""
    last = (c[0] + t * u[0], c[1] + t * u[1])
    best = None
    for wa, wb in walls:
        wx, wz = wb[0] - wa[0], wb[1] - wa[1]
        lw = math.hypot(wx, wz)
        den = u[0] * wz - u[1] * wx
        if lw < 1e-9 or abs(den) / lw < math.sin(math.radians(SNAP_ANGLE_DEG)):
            continue
        sg = ((wa[0] - c[0]) * wz - (wa[1] - c[1]) * wx) / den   # c + sg u lies on the wall line
        q = (c[0] + sg * u[0], c[1] + sg * u[1])
        w = ((q[0] - wa[0]) * wx + (q[1] - wa[1]) * wz) / (lw * lw)
        d = math.hypot(q[0] - last[0], q[1] - last[1])
        if -0.1 / lw <= w <= 1 + 0.1 / lw and d <= EDGE_END_REACH_M and (best is None or d < best[0]):
            best = (d, q)
    return (best[1], True) if best else (last, False)


def _rect_cells(rect, cell, xf, centre):
    """Lattice cells whose processed centre lies in `rect` (a processed-frame footprint)."""
    inv = [_inv(xf, p) for p in rect]
    return {(i, j) for i in range(math.floor(min(p[0] for p in inv) / cell) - 1, math.ceil(max(p[0] for p in inv) / cell) + 2)
            for j in range(math.floor(min(p[1] for p in inv) / cell) - 1, math.ceil(max(p[1] for p in inv) / cell) + 2)
            if _in_rect(rect, *centre((i, j)))}


def _obstacles(walls, objects, poly, E, cell, xf, centre, base_mm, join):
    """Rev 8: the obstacle faces of the room, processed frame, all of at least FACE_MIN_M: RoomPlan walls (interior stubs included), the four faces
    of every `stairs` box and of every `column`. Never an obstacle: a stairs box on observed flat floor (a `boxChecks` entry observed >=
    BOX_FLAT_OBSERVED_MIN and within BOX_FLAT_ELEV_M of the base), an object flagged `vetoed` or `suggested`, furniture, a face under FACE_MIN_M.
    Returns {"faces": [{type 'wall'|'stairs'|'column', a, b, rect, top}], "poly": floor polygon}. A stairs box that is a TREAD of the region
    in hand is filtered per region (`_extend_main_edge`)."""
    faces = []
    for a, b in walls:
        if math.dist(a, b) >= FACE_MIN_M:
            faces.append({"type": "wall", "a": a, "b": b, "rect": None, "top": 0.0})
    for o in objects:
        cat, rect = o.get("category"), o.get("rect")
        if cat not in ("stairs", "column") or not rect or len(rect) < 4 or o.get("vetoed") or o.get("suggested"):
            continue
        dims = o.get("dims")
        if cat == "stairs" and isinstance(dims, (tuple, list)) and dims[1] < BOX_MAX_HEIGHT_M:
            chk = _box_check(o, E, cell, xf, base_mm, centre, join)
            if chk["observed"] >= BOX_FLAT_OBSERVED_MIN and chk["elevation"] is not None and abs(chk["elevation"]) <= BOX_FLAT_ELEV_M:
                continue
        top = (o["y1"] if _num(o.get("y1")) else dims[1]) - base_mm / 1000
        for q in range(len(rect)):
            a, b = rect[q], rect[(q + 1) % len(rect)]
            if math.dist(a, b) >= FACE_MIN_M:
                faces.append({"type": cat, "a": a, "b": b, "rect": rect, "top": top})
    return {"faces": faces, "poly": list(poly) if poly else []}


def _rect_share(rect, cset, cell, xf):
    """Share of a footprint (7 x 7 sample points) lying on the cells `cset`."""
    n, inside = 7, 0
    p0, p1, p3 = rect[0], rect[1], rect[3]
    for i in range(n):
        for j in range(n):
            fx, fz = (i + 0.5) / n, (j + 0.5) / n
            q = _inv(xf, (p0[0] + fx * (p1[0] - p0[0]) + fz * (p3[0] - p0[0]), p0[1] + fx * (p1[1] - p0[1]) + fz * (p3[1] - p0[1])))
            if (math.floor(q[0] / cell), math.floor(q[1] / cell)) in cset:
                inside += 1
    return inside / (n * n)


def _snap_edge(e, obst, is_tread):
    """Rev 8 step 2: refit the main edge `e` (in place: a, b, _c, _u) to the straight line of an obstacle face. Axis: the floor-polygon wall direction
    (edges of at least 1 m) nearest to the edge; the edge must lie within SNAP_AXIS_DEG of it and over SNAP_AXIS_MIN_DEG. Target: a face parallel to
    the axis within SNAP_FACE_DEG (never a tread box of the region), its nearest point within SNAP_REACH_M of an end and its line within SNAP_OFFSET_M
    of that end across; the nearest line wins (a tie: the nearer end, then the earlier face). Refused when an end would move more than SNAP_SHIFT_MAX_M.
    Returns a note {snapped, ...}."""
    u = e["_u"]
    poly = obst["poly"]
    best = None
    for q in range(len(poly)):
        a, b = poly[q], poly[(q + 1) % len(poly)]
        if math.dist(a, b) < 1.0:
            continue
        dx, dz = b[0] - a[0], b[1] - a[1]
        l = math.hypot(dx, dz)
        ang = math.degrees(math.acos(min(1.0, abs(dx * u[0] + dz * u[1]) / l)))
        if best is None or ang < best[0]:
            best = (ang, (dx / l, dz / l))
    if best is None or best[0] > SNAP_AXIS_DEG or best[0] < SNAP_AXIS_MIN_DEG:
        return {"snapped": False, "angle": best[0] if best else None}
    axis = best[1]
    if axis[0] * u[0] + axis[1] * u[1] < 0:
        axis = (-axis[0], -axis[1])
    nrm = (-axis[1], axis[0])
    ends = [e["a"], e["b"]]
    cands = []
    for f in obst["faces"]:
        fd = (f["b"][0] - f["a"][0], f["b"][1] - f["a"][1])
        fl = math.hypot(*fd)
        if math.degrees(math.acos(min(1.0, abs(fd[0] * axis[0] + fd[1] * axis[1]) / fl))) > SNAP_FACE_DEG:
            continue
        if f["type"] == "stairs" and is_tread(f):
            continue
        for p in ends:
            o = abs((p[0] - f["a"][0]) * nrm[0] + (p[1] - f["a"][1]) * nrm[1])
            t = max(0.0, min(1.0, ((p[0] - f["a"][0]) * fd[0] + (p[1] - f["a"][1]) * fd[1]) / (fl * fl)))
            d = math.dist(p, (f["a"][0] + t * fd[0], f["a"][1] + t * fd[1]))
            if d <= SNAP_REACH_M and o <= SNAP_OFFSET_M:
                cands.append((o, d, f))
    if not cands:
        return {"snapped": False, "angle": best[0], "why": "no face"}
    cands.sort(key=lambda x: (x[0], x[1]))
    f = cands[0][2]
    coord = f["a"][0] * nrm[0] + f["a"][1] * nrm[1]
    shifts = [abs((p[0] * nrm[0] + p[1] * nrm[1]) - coord) for p in ends]
    if max(shifts) > SNAP_SHIFT_MAX_M:
        return {"snapped": False, "angle": best[0], "why": "shift %.2f" % max(shifts)}
    e["a"], e["b"] = [[p[0] - ((p[0] * nrm[0] + p[1] * nrm[1]) - coord) * nrm[0], p[1] - ((p[0] * nrm[0] + p[1] * nrm[1]) - coord) * nrm[1]] for p in ends]
    e["_u"], e["_c"] = axis, e["a"]
    return {"snapped": True, "angle": best[0], "coord": coord, "shifts": shifts, "face": f["type"]}


def _extend_main_edge(edges, cset, E, li, pit, centres, cell, xf, core, foot, wall_lines, base_i, obst=None, region_elev=0.0):
    """Rev 6: the main edge (edges[0]) of an offered region is completed up to the walls it runs into. RoomPlan knows the walls; a step edge
    is straight, so where the fitted line meets a wall segment (walls and floor-polygon edges, processed frame) within EDGE_EXT_MAX_M of an
    end, the part between is INFERRED, unless the observed cells contradict the step on the way: both sides of the line, EDGE_EXT_SIDE_M off
    it, observed at the SAME level (or the step the wrong way round) over a run longer than EDGE_EXT_CONTRA_M stops the extension where
    that run starts (`stopped`). Unobserved cells and cells under furniture footprints are let through; a lower level next to the line that
    differs from the one across it (an intermediate tread) is consistent with the step. No wall within the maximum: the end is left as seen.
    Collinear pieces of the same region (ends within EDGE_INLIER_M of the line, parallel within SNAP_ANGLE_DEG, gap up to
    EDGE_MERGE_GAP_M, not contradicted) are merged first. The edge gets `observedLength`, `inferredLength`, `endKinds` ('observed' | 'wall' |
    'stopped', ordered as `a`, `b`) and `observed` over the full length. Returns a note (with the region cells `fill` to add where an end
    reaches a wall: the unobserved or furniture cells on the raised side within EDGE_EXT_FILL_DEPTH_M of the added stretch, connected to
    the region), edits edges[0] in place and removes merged pieces from `edges`.

    Rev 8 (with `obst` from `_obstacles`): first the edge SNAPS (`_snap_edge`) to an obstacle face's straight line; only then, on a snapped
    edge, an end that is not on a wall also stops at an obstacle: the near end of a face on the snapped line (a collinear stub or box side),
    or a face across it (a stairs box or column; a wall across is a wall, as in Rev 6), whichever is first and within EDGE_EXT_MAX_M. End kind
    `obstacle`, with the face's endpoints and type per end (`obstacleFaces`, `obstacleTypes`, ordered as `endKinds`). A stairs box that is a TREAD of
    this region (>= TREAD_OVERLAP_MIN of its footprint on the region and its top within TREAD_TOP_TOL_M of `region_elev`) is never a target or
    a stop, and its footprint cells are neither support nor contradiction; any other stairs box on the line stops the edge. A face not
    orthogonal to the axis (SNAP_FACE_DEG) is no obstacle end. No snap: Rev 6 unchanged."""
    e = edges[0]
    obst = obst or {"faces": [], "poly": []}
    treads = {}

    def is_tread(f):
        if f["type"] != "stairs":
            return False
        key = id(f["rect"])
        if key not in treads:
            treads[key] = _rect_share(f["rect"], cset, cell, xf) >= TREAD_OVERLAP_MIN and abs(f["top"] - region_elev) <= TREAD_TOP_TOL_M
        return treads[key]
    snap_note = _snap_edge(e, obst, is_tread) if obst["faces"] else {"snapped": False}
    snapped = snap_note["snapped"]
    tread_cells = set()
    if snapped:
        for f in obst["faces"]:
            if f["type"] == "stairs" and is_tread(f):
                tread_cells |= _rect_cells(f["rect"], cell, xf, lambda k: xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell))
    c, u, ov = e["_c"], e["_u"], e["_ov"]
    n = (-u[1], u[0])
    out_n = n if ov[0] * n[0] + ov[1] * n[1] >= 0 else (-n[0], -n[1])
    reg_n = (-out_n[0], -out_n[1])
    al = lambda q: (q[0] - c[0]) * u[0] + (q[1] - c[1]) * u[1]
    perp = lambda q: abs((q[0] - c[0]) * n[0] + (q[1] - c[1]) * n[1])
    across = lambda x: (centres[x] > centres[li] + 1e-9) if pit else (centres[x] < centres[li] - 1e-9)

    def cls(pt):      # the floor-class levels seen at a point: a set, 'skip' (furniture footprint) or None (nothing usable)
        q = _inv(xf, pt)
        k = (math.floor(q[0] / cell), math.floor(q[1] / cell))
        if k in foot or k in tread_cells:
            return "skip"
        lv = {x[2] for x in E.get(k, ()) if x[2] is not None and (x[2] == li or across(x[2]))}
        return lv or None

    def contra(a, b):
        if a in ("skip", None) or b in ("skip", None):
            return False
        if li in a and any(across(x) for x in a):      # a mixed cell stands on the step itself
            return False
        if li in b and any(across(x) for x in b):
            return False
        return bool(a & b) or (li not in a and li in b)

    def scan(p0, d, s_max):
        """Distance along d from p0 where a contradicting run (longer than EDGE_EXT_CONTRA_M) starts, else None."""
        first = last = None
        steps = int(s_max / cell + 1e-9)
        for k in range(1, steps + 1):
            s = k * cell
            q = (p0[0] + s * d[0], p0[1] + s * d[1])
            a = cls((q[0] + EDGE_EXT_SIDE_M * reg_n[0], q[1] + EDGE_EXT_SIDE_M * reg_n[1]))
            b = cls((q[0] + EDGE_EXT_SIDE_M * out_n[0], q[1] + EDGE_EXT_SIDE_M * out_n[1]))
            if a == "skip" or b == "skip" or a is None or b is None:
                continue
            if contra(a, b):
                first = s if first is None else first
                last = s
                if last - first > EDGE_EXT_CONTRA_M:
                    return max(0.0, first - cell)
            else:
                first = None
        return None

    def wall_dist(pt, d):
        best = None
        for wa, wb in wall_lines:
            wx, wz = wb[0] - wa[0], wb[1] - wa[1]
            lw = math.hypot(wx, wz)
            den = d[0] * wz - d[1] * wx
            if lw < 1e-9 or abs(den) / lw < math.sin(math.radians(SNAP_ANGLE_DEG)):
                continue
            sg = ((wa[0] - pt[0]) * wz - (wa[1] - pt[1]) * wx) / den
            q = (pt[0] + sg * d[0], pt[1] + sg * d[1])
            w = ((q[0] - wa[0]) * wx + (q[1] - wa[1]) * wz) / (lw * lw)
            if sg >= -1e-6 and -0.1 / lw <= w <= 1 + 0.1 / lw and (best is None or sg < best):
                best = max(0.0, sg)
        return best

    pt = lambda t: (c[0] + t * u[0], c[1] + t * u[1])
    ta, tb = sorted((al(e["a"]), al(e["b"])))
    obs_len = e["observed"] * (tb - ta)
    inferred = 0.0
    pins = list(e["_pin"])
    if snapped:       # an end pinned to a wall before the snap stays pinned only where the snapped line still meets a wall
        pins = [bool(p) and min(_seg_dist(q, wa, wb) for wa, wb in wall_lines) <= SNAP_DIST_M for p, q in zip(pins, (pt(ta), pt(tb)))]
    merged = 0
    for f in sorted(edges[1:], key=lambda g: -g["observed"] * math.dist(g["a"], g["b"])):      # 1. merge collinear pieces
        fa, fb = sorted((al(f["a"]), al(f["b"])))
        if abs(f["_u"][0] * u[0] + f["_u"][1] * u[1]) < math.cos(math.radians(SNAP_ANGLE_DEG)) or max(perp(f["a"]), perp(f["b"])) > EDGE_INLIER_M \
                or f["_ov"][0] * ov[0] + f["_ov"][1] * ov[1] <= 0:
            continue
        gap = fa - tb if fa > tb else ta - fb if fb < ta else 0.0
        if gap > EDGE_MERGE_GAP_M:
            continue
        if gap > 0 and scan(pt(tb if fa > tb else ta), u if fa > tb else (-u[0], -u[1]), gap) is not None:
            continue
        obs_len = min(obs_len + f["observed"] * (fb - fa), max(tb, fb) - min(ta, fa))
        inferred += gap
        if fb > tb:
            tb, pins[1] = fb, f["_pin"][1] if abs(al(f["b"]) - fb) < abs(al(f["a"]) - fb) else f["_pin"][0]
        if fa < ta:
            ta, pins[0] = fa, f["_pin"][0] if abs(al(f["a"]) - fa) < abs(al(f["b"]) - fa) else f["_pin"][1]
        edges.remove(f)
        merged += 1
    kinds = ["wall" if q else "observed" for q in pins]
    ext = [0.0, 0.0]
    faces = [None, None]
    cos_f, sin_f = math.cos(math.radians(SNAP_FACE_DEG)), math.sin(math.radians(SNAP_FACE_DEG))

    def obstacle_dist(p0, d):
        """Rev 8: (distance along d, face, orthogonal) of the first obstacle ahead of p0 on the snapped line, else None. The distance is negative when
        p0 lies inside a collinear face (the observed edge runs along it): the end is drawn back to the face's near end. A stairs box or column
        whose face crosses the line at another angle than 0 or 90 degrees (SNAP_FACE_DEG) is `orthogonal` False: it blocks, it is no end."""
        best = None
        for f in obst["faces"]:
            if is_tread(f):
                continue
            fa_, fb_ = f["a"], f["b"]
            wx, wz = fb_[0] - fa_[0], fb_[1] - fa_[1]
            lw = math.hypot(wx, wz)
            cosang = (wx * d[0] + wz * d[1]) / lw
            ortho = True
            if abs(cosang) >= cos_f:                  # on the line: a stub or box side, its near end
                if max(perp(fa_), perp(fb_)) > STUB_ON_LINE_M:
                    continue
                ss = sorted((q[0] - p0[0]) * d[0] + (q[1] - p0[1]) * d[1] for q in (fa_, fb_))
                if ss[1] < -OBSTACLE_END_TOL_M:
                    continue
                dist = ss[0] if (ss[0] < -OBSTACLE_END_TOL_M and ss[1] > OBSTACLE_END_TOL_M) else max(0.0, ss[0])
            else:
                if f["type"] == "wall":               # a wall across is a wall (Rev 6: `wall_dist`)
                    continue
                ortho = abs(cosang) <= sin_f
                den = d[0] * wz - d[1] * wx
                if abs(den) < 1e-12:
                    continue
                sg = ((fa_[0] - p0[0]) * wz - (fa_[1] - p0[1]) * wx) / den
                q = (p0[0] + sg * d[0], p0[1] + sg * d[1])
                w = ((q[0] - fa_[0]) * wx + (q[1] - fa_[1]) * wz) / (lw * lw)
                if sg < -1e-6 or not (-OBSTACLE_END_TOL_M / lw <= w <= 1 + OBSTACLE_END_TOL_M / lw):
                    continue
                dist = max(0.0, sg)
            if best is None or dist < best[0]:
                best = (dist, f, ortho)
        return best
    for end, (t0, d) in enumerate(((ta, (-u[0], -u[1])), (tb, u))):       # 2. extend each end that is not on a wall yet
        if pins[end]:
            continue
        sw = wall_dist(pt(t0), d)
        if sw is not None and sw > EDGE_EXT_MAX_M:
            sw = None
        kind_hit, face = "wall", None
        if snapped:
            ob = obstacle_dist(pt(t0), d)
            if ob is not None and ob[0] <= EDGE_EXT_MAX_M and (sw is None or ob[0] < sw):
                if not ob[2]:
                    continue                          # a box across the line at an odd angle: the end stays as seen, nothing is inferred past it
                sw, kind_hit, face = ob[0], "obstacle", ob[1]
        if sw is None:
            continue
        stop = scan(pt(t0), d, sw) if sw > 0 else None
        if stop is not None:
            ext[end], kinds[end] = stop, "stopped"
        else:
            ext[end], kinds[end], faces[end] = sw, kind_hit, face
    for end in range(2):          # an observed end inside a collinear obstacle face is drawn back to its near end (never to a stub shorter than one cell)
        if ext[end] < 0 and tb + ext[1] - (ta - ext[0]) < EDGE_MIN_LEN_M:
            ext[end], kinds[end], faces[end] = 0.0, "observed" if not pins[end] else "wall", None
    new_ta, new_tb = ta - ext[0], tb + ext[1]
    inferred += max(0.0, ext[0]) + max(0.0, ext[1])
    obs_len = min(obs_len, new_tb - new_ta)
    total = new_tb - new_ta
    fill = set()
    for end, (lo, hi) in enumerate(((new_ta, ta), (tb, new_tb))):
        if kinds[end] not in ("wall", "obstacle") or hi - lo < cell:
            continue
        quad = [(pt(lo)[0] + dd * reg_n[0], pt(lo)[1] + dd * reg_n[1]) for dd in (0.0, EDGE_EXT_FILL_DEPTH_M)] + \
               [(pt(hi)[0] + dd * reg_n[0], pt(hi)[1] + dd * reg_n[1]) for dd in (EDGE_EXT_FILL_DEPTH_M, 0.0)]
        inv = [_inv(xf, q) for q in quad]
        cand = set()
        for i in range(math.floor(min(q[0] for q in inv) / cell) - 1, math.ceil(max(q[0] for q in inv) / cell) + 2):
            for j in range(math.floor(min(q[1] for q in inv) / cell) - 1, math.ceil(max(q[1] for q in inv) / cell) + 2):
                k = (i, j)
                if k in cset or k not in core or (k in E and k not in foot) or any(across(x[2]) for x in E.get(k, ()) if x[2] is not None):
                    continue
                x, z = xf.apply((i + 0.5) * cell, (j + 0.5) * cell)
                dd = (x - c[0]) * reg_n[0] + (z - c[1]) * reg_n[1]
                if lo - 1e-9 <= al((x, z)) <= hi + 1e-9 and 0.0 <= dd <= EDGE_EXT_FILL_DEPTH_M:
                    cand.add(k)
        grown = True
        while grown and cand:
            grown = False
            for k in sorted(cand):
                if any((k[0] + a, k[1] + b) in cset or (k[0] + a, k[1] + b) in fill for a, b in _N4):
                    fill.add(k)
                    cand.discard(k)
                    grown = True
    a_pt, b_pt = pt(new_ta), pt(new_tb)
    length0 = math.dist(e["a"], e["b"])
    e["a"], e["b"] = [_r(a_pt[0]), _r(a_pt[1])], [_r(b_pt[0]), _r(b_pt[1])]
    e["observedLength"], e["inferredLength"] = _r(obs_len), _r(inferred)
    e["observed"] = _r(min(1.0, obs_len / total)) if total > 0 else 0.0
    e["endKinds"] = kinds
    e["_pin"] = tuple(k == "wall" for k in kinds)
    if snapped:
        e["snapped"], e["snapAngleDeg"], e["snapShifts"] = True, _r(snap_note["angle"], 2), [_r(x) for x in snap_note["shifts"]]
    if any(f is not None for f in faces):
        e["obstacleFaces"] = [None if f is None else [[_r(f["a"][0]), _r(f["a"][1])], [_r(f["b"][0]), _r(f["b"][1])]] for f in faces]
        e["obstacleTypes"] = [None if f is None else f["type"] for f in faces]
    return {"extended": inferred > 1e-9 or snapped, "bothWalls": kinds == ["wall", "wall"], "lengthBefore": _r(length0), "lengthAfter": _r(total),
            "observedLength": e["observedLength"], "inferredLength": e["inferredLength"], "endKinds": kinds, "merged": merged,
            "fillCells": len(fill), "fill": fill,
            "snap": {k: (_r(v) if isinstance(v, float) else [_r(x) for x in v] if isinstance(v, list) else v) for k, v in snap_note.items()}}


def _stair_run(regions, diag):
    """LV-2a rule (spec 5.11 amendment): a run of >= STAIR_RUN_MIN small regions (each <= STAIR_TREAD_MAX_M2) next to each other (bounding boxes
    within STAIR_GAP_M), each step up STAIR_RISE_LO..STAIR_RISE_HI (one missing tread allowed), is part of a stair: LOW with reason
    `stairRun`, left for LV-6. The spec's other rules would let a wide flight through as MEDIUM or HIGH regions."""
    box = lambda r: (min(p[0] for p in r["polygon"]), min(p[1] for p in r["polygon"]), max(p[0] for p in r["polygon"]), max(p[1] for p in r["polygon"]))
    near = lambda a, b: max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]) <= STAIR_GAP_M
    order = sorted(range(len(regions)), key=lambda i: regions[i]["elevation"])
    run = []

    def close(run):
        if len(run) >= STAIR_RUN_MIN:
            for k in run:
                regions[k]["confidence"] = "LOW"
                diag["regions"][k]["stairLike"] = True
                diag["regions"][k]["lowRules"].append("stairRun")
    for i in order:
        small = regions[i]["area"] <= STAIR_TREAD_MAX_M2 and regions[i]["elevation"] > 0
        if run and small:
            rise = regions[i]["elevation"] - regions[run[-1]]["elevation"]
            if STAIR_RISE_LO <= rise <= 2 * STAIR_RISE_HI and near(box(regions[run[-1]]), box(regions[i])):
                run.append(i)
                continue
        close(run)
        run = [i] if small else []
    close(run)


def _box_check(o, E, cell, xf, base_mm, centre, join):
    """LV-2 5.13 for one `stairs` box under BOX_MAX_HEIGHT_M: observed share of its footprint, the dominant elevation and the spread."""
    rect = o["rect"]
    inv = [_inv(xf, p) for p in rect]
    cs = [(i, j) for i in range(math.floor(min(p[0] for p in inv) / cell) - 1, math.ceil(max(p[0] for p in inv) / cell) + 2)
          for j in range(math.floor(min(p[1] for p in inv) / cell) - 1, math.ceil(max(p[1] for p in inv) / cell) + 2)
          if _in_rect(rect, *centre((i, j)))]
    hs = [e[0] for k in cs for e in E.get(k, ())]
    observed = len({k for k in cs if k in E}) / len(cs) if cs else 0.0
    box = {"centre": [_r(o["centre"][0]), _r(o["centre"][1])], "height": _r(o["dims"][1]), "observed": _r(observed),
           "elevation": None, "spread": None}
    if hs:
        bins = {}
        for h in hs:
            bins[round(h / 10)] = bins.get(round(h / 10), 0) + 1
        mode = max(sorted(bins), key=lambda b: bins[b]) * 10
        dom = [h for h in hs if abs(h - mode) <= join]
        box["elevation"] = _r((_median(dom) - base_mm) / 1000)
        box["spread"] = _r(_mad(dom) / 1000)
    return box
