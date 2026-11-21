"""LV-1c offline replay of a raw scan's probe.level (docs/tasks/mobile/LV-1-calibration-capture.md 3.6) and the LV-6p stair probe
(docs/tasks/mobile/LV-1c-grid-additions-stair-probe.md section 3, LV-6-stair-evidence.md sections 4, 5, 8).

Run:  python3 -I apps/mobile/scripts/lv1/replay.py <raw-scan.json> [--profile x1,z1,x2,z2] [--refine]
          [--stairs [--rise <m>] [--tape <tape.json>] [--patches-out <file.json>]] [--regions [--regions-out <file.json>]]
Reads the scan only (never copies or writes it; --patches-out writes just the file it names); standard library only; numbers only: the output holds aggregates, patches and
polygons, never a per-cell value.
Frames: grid cells are in the session world frame; walls, objects and --profile points are in the processed frame.
Session -> processed is the stored live->processed fit, p' = R(yaw) p + t with x' = c x + s z + tx, z' = -s x + c z + tz
(RoomRigidFit / LevelRigid2D). --refine also applies the processed registration fit that follows it at Done.
Heights are mm relative to the processed floor in the grid, cm relative to the base level in the report.

Options of the stair probe (--rise, --tape and --patches-out need --stairs; the report is section 5):
  --stairs              LV-6 section 4 patches from the `stairs` boxes of >= 0.5 m, then the report: patches by elevation, the ladder
                        of LV-6 5.1 (a port of packages/scene-engine/src/stairEvidence.ts, report-grade), mean interior riser and
                        sigma, counted / derived / ambiguous (5.2), going by centre and by nosing edge (5.3), mixed-cell share per
                        flight box before and after the mode split, cell MAD against incidence, the fit numbers.
  --rise <m>            the home's floor-to-floor at the stair (metres); without it nothing is counted or derived.
  --tape <file.json>    differences to the owner's tape (shape below).
  --patches-out <file>  writes the StairEvidence JSON for use as an engine fixture: a JSON ARRAY (one element per stair area, at
                        most 2, like `StairScanSpace.room.stairEvidence`), matching packages/scene-schema/src/stairEvidence.ts:
                        numbers (and `degenerate`, `extractor`) only. `fit` is the registration of the transform actually used:
                        registration.processed.before without --refine, .after with it. Only measured numbers are written: wallPeak and wallMad
                        are left out when no wall has >= 20 matches, floorDelta when there is no floor bin; `fit` itself when
                        nothing was measured. Heights are relative to placement.floorYProcessed.

Tape file (cm, bottom to top; measurements of the stair only):
  {"risersCm": [20.1, 20.0, ...],   riser n is the rise from rung n-1 to rung n (rung 0 = the lower floor); every riser, first and last
                                    included
   "riserCount": 15,                optional, defaults to len(risersCm)
   "goingsCm": [24.0, 24.5, ...],   going of each straight tread, riser face to riser face (compared by their mean)
   "widthsCm": [100.0, 101.0],      optional, information only
   "winders": [{"walkingLineCm": 22.0, "innerCm": 12.0}]   optional, listed, not compared}

Option of the floor extractor (LV-2a, lv2_floor.py next to this file; LV-2 sections 4 and 5):
  --regions             appends "== 5. regions": the `architecture` block (version 1, floor section "lv2-1") as JSON, then a short summary;
                        provisional thresholds, SYNTHETIC-tested only. --refine selects the refined placement as for the other sections.
  --regions-out <file>  writes the same block to a file (never over the scan; needs --regions).
  --ceiling             appends "== 6. ceiling": the LV-5a `ceiling` block (lv5a_ceiling.py: main ceiling, lowered zones, per-wall cross-sections, frame
                        profile, ceilingAreas candidates) as JSON, then a short summary; same alignment decision as --regions; provisional thresholds.
  --ceiling-out <file>  writes that block to a file (never over the scan; needs --ceiling).

Grid sections read when present (old scans have none and work unchanged): grid.mixedUp / grid.mixedDown {row, lowMm, lowMadMm, lowN,
highMm, highMadMm, highN} and grid.slope {row, count, medianMm, madMm, tiltDeciDeg, azimuthDeg}; `row` indexes the cell columns.
"""
import json
import math
import os
import sys
from collections import deque

SENTINEL = -32768
VALUE_OPTIONS = ("--profile", "--rise", "--tape", "--patches-out", "--regions-out")  # options that take a value (joined as --name=value by main)
MIN_CELLS = 100  # 0.25 m2 at 5 cm
FIELDS = ("upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg",
          "rangeCm", "incidenceDeg", "firstTick", "lastTick")

# ---- LV-6p stair probe constants ------------------------------------------------------------------------------------
# Fixed by LV-6 section 4 / LV-1c section 2.
STAIR_BOX_CATEGORY = "stairs"
STAIR_BOX_MIN_HEIGHT = 0.5      # m, box height
STAIR_GROUP_GAP = 0.25          # m, plan rectangles closer than this are one stair
STAIR_ROI_GROW = 0.30           # m
STAIR_BAND_LOW_MM = -50.0       # cell band: from -0.05 m ...
STAIR_BAND_ABOVE_TOP_M = 0.30   # ... to the highest box top + 0.30 m
LEVEL_BIN_MM = 5.0
LEVEL_PEAK_SEPARATION_MM = 80.0
LEVEL_JOIN_MM = 30.0
PATCH_HULL_MAX = 8              # vertices, counter-clockwise
ROI_MAX_VERTICES = 16
MAX_PATCHES = 60
MAX_EVIDENCES = 2
FLOOR_PATCH_ELEVATION = 0.03    # m, the floor-level patches of the cut rule
EXTRACTOR = "lv6p-py-1"
# Set by the probe (the dagger values of LV-6 / LV-1c): the probe's job is to decide them.
CELL_MIN_COUNT = 6              # dagger: samples of a usable cell
CELL_MAD_MAX_MM = 15.0          # dagger: cell MAD limit
MODE_MIN_SCALED_STAIRS = 6      # dagger: a mode's scaled count in --stairs (LV-6 section 4 step 2)
MODE_MIN_SCALED = 3             # dagger: LV-1c section 2.1, for the other extractors (LV-2, LV-5a)
LEVEL_SIGMA_MM = 6.0            # dagger: Gaussian smoothing of the level histogram
PATCH_MIN_CELLS = 6             # dagger: cells of a patch
HULL_OF_CELL_CORNERS = False    # dagger (LV-6 section 4: hull of the cell CENTRES); degenerate hulls always fall back to the corners
INCIDENCE_EDGES = (30, 60, 75)  # deg, buckets of the MAD-against-incidence table
FIT_MIN_WALL_MATCHES = 20
# Engine rules (packages/scene-engine/src/stairEvidence.ts, fdc35f01), ported for the report. Provisional there, set by this probe.
ENG_WALL_PEAK_MAX = 0.03
ENG_WALL_MAD_MAX = 0.03
ENG_FLOOR_MAX_ELEVATION = 0.05
ENG_FLOOR_MIN_AREA = 0.1
ENG_RISER_MIN, ENG_RISER_MAX, ENG_RISER_STEP = 0.1, 0.25, 0.001
ENG_RUNG_TOLERANCE = 0.015
ENG_END_RUNG_TOLERANCE = 0.03
ENG_END_NOTE = 0.015
ENG_RESIDUAL_TIE = 0.0001
ENG_PLAN_STEP_MIN, ENG_PLAN_STEP_MAX = 0.12, 0.6
ENG_MIN_TREADS = 5
ENG_LANDING_AREA_RATIO = 2.5
ENG_LANDING_EXTENT_RATIO = 1.6
ENG_APPLY_DERIVED = False
ENG_TOP_ABOVE_MARGIN = 0.05
ENG_SIGMA_FLOOR = 0.005
ENG_COUNT_RISE_ABS, ENG_COUNT_RISE_REL = 0.1, 0.03
ENG_DERIVED_MIN_RISERS = 6
ENG_SCALE_BIAS = 0.02
ENG_RISE_UNCERTAINTY = 0.05
ENG_RISE_DIFFERS = 0.03
ENG_COUNT_MIN, ENG_COUNT_MAX = 2, 40
ENG_RUN_MIN_TREADS = 5
ENG_ROI_EDGE = 0.08   # m: a ladder patch with a hull vertex this close to the ROI boundary is a landing (cut off by the ROI)
ENG_RUN_ANGLE_DEG = 15
ENG_RUN_LATERAL = 0.1
ENG_RUN_RESIDUAL_MAX = 0.05
ENG_GOING_MIN, ENG_GOING_MAX = 0.1, 0.6
# Gates of LV-6 section 9 shown next to the tape differences.
G6_RISE_CM, G6_GOING_CM, G6_SCALE = 0.3, 2.0, 0.015


class Xform:
    """p' = R(yaw) p + t about the origin, yaw in radians (positive rotates X toward -Z)."""

    def __init__(self, yaw=0.0, tx=0.0, tz=0.0):
        self.yaw, self.tx, self.tz = yaw, tx, tz

    def apply(self, x, z):
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        return c * x + s * z + self.tx, -s * x + c * z + self.tz

    def inverse(self, x, z):
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        x, z = x - self.tx, z - self.tz
        return c * x - s * z, s * x + c * z

    def then(self, other):  # self first, then other
        tx, tz = other.apply(self.tx, self.tz)
        return Xform(self.yaw + other.yaw, tx, tz)


def median(v):
    s = sorted(v)
    n = len(s)
    return 0.0 if not n else (s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)


def mad(v, m=None):
    m = median(v) if m is None else m
    return median([abs(x - m) for x in v])


def get(d, *path, default=None):
    for k in path:
        if not isinstance(d, dict) or k not in d:
            return default
        d = d[k]
    return d


def fit_from(info):
    """Xform from a fit dict ({yawDeg, originTranslationCm:[x,z]}), or the live->processed info ({yawDeg, translationCm:[x,y,z]})."""
    if not info or not info.get("available"):
        return None
    t = info.get("originTranslationCm") or [info["translationCm"][0], info["translationCm"][2]]
    return Xform(math.radians(info.get("yawDeg", 0.0)), t[0] / 100.0, t[1] / 100.0)


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def dims3(d):
    """(x, y, z) of a `dimensions` value: the serializer writes {"x", "y", "z"}, older helpers and tests a list; None unless finite."""
    v = [d.get("x"), d.get("y"), d.get("z")] if isinstance(d, dict) else list(d[:3]) if isinstance(d, (list, tuple)) and len(d) >= 3 else None
    return tuple(float(a) for a in v) if v is not None and all(_num(a) for a in v) else None


def matrix16(m):
    """A 16-float column-major transform, or None (column c is m[4c:4c+4]; the translation is m[12:15])."""
    return list(m) if isinstance(m, (list, tuple)) and len(m) == 16 and all(_num(a) for a in m) else None


def _read_section(g, name, columns, n_rows):
    """The sparse section g[name] as [(row, {column: value or None})]; tolerant of a missing, short or malformed section."""
    sec = g.get(name)
    if not isinstance(sec, dict) or not isinstance(sec.get("row"), list):
        return []
    cols = {c: sec.get(c) if isinstance(sec.get(c), list) else [] for c in columns}
    out = []
    for k, row in enumerate(sec["row"]):
        if not isinstance(row, int) or isinstance(row, bool) or not 0 <= row < n_rows:
            continue
        out.append((row, {c: (cols[c][k] if k < len(cols[c]) and _num(cols[c][k]) and cols[c][k] != SENTINEL else None) for c in columns}))
    return out


def load_cells(level):
    """{(ix, iz): {field: value or None}} with absolute cell indices (origin added), plus the cell size in metres.
    The sparse sections of LV-1c (all absent on old scans) are merged into the rows: `upLow`, `upHigh`, `downLow`, `downHigh`
    (mm, madMm, n) of grid.mixedUp / grid.mixedDown and `slope` {count, medianMm, madMm, tiltDeciDeg, azimuthDeg} of grid.slope;
    None where a cell has none."""
    g = level.get("grid")
    if not g:
        raise SystemExit("no probe.level.grid in this scan (gridDropped=%s)" % level.get("gridDropped"))
    ox, oz = g["origin"]
    cols = {k: g[k] for k in ("ix", "iz") + FIELDS}
    cells, order = {}, []
    for i in range(g["cells"]):
        row = {k: (None if cols[k][i] == SENTINEL else cols[k][i]) for k in FIELDS}
        row.update(upLow=None, upHigh=None, downLow=None, downHigh=None, slope=None)
        key = (ox + cols["ix"][i], oz + cols["iz"][i])
        cells[key] = row
        order.append(key)
    for section, low, high in (("mixedUp", "upLow", "upHigh"), ("mixedDown", "downLow", "downHigh")):
        names = ("lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN")
        for r, v in _read_section(g, section, names, len(order)):
            cells[order[r]][low] = (v["lowMm"], v["lowMadMm"], v["lowN"]) if v["lowN"] is not None else None
            cells[order[r]][high] = (v["highMm"], v["highMadMm"], v["highN"]) if v["highN"] is not None else None
    for r, v in _read_section(g, "slope", ("count", "medianMm", "madMm", "tiltDeciDeg", "azimuthDeg"), len(order)):
        cells[order[r]]["slope"] = v
    return cells, float(level.get("cell", 0.05))


def section_prevalence(cells):
    """Aggregates of the new grid sections: (cells with a mixedUp entry, cells with a mixedDown entry, slope cells, slope samples)."""
    mu = sum(1 for c in cells.values() if c["upLow"] is not None)
    md = sum(1 for c in cells.values() if c["downLow"] is not None)
    sl = [c["slope"] for c in cells.values() if c["slope"] is not None]
    return mu, md, len(sl), sum(int(s["count"] or 0) for s in sl)


def scan_walls(raw):
    """Processed walls [(id, (ax, az), (bx, bz), curved)]; the id is the index among finite walls (LevelWall.id)."""
    out = []
    for w in raw.get("walls") or []:
        if not isinstance(w, dict):
            continue
        m, dim = matrix16(w.get("transform")), dims3(w.get("dimensions"))
        if not m or not dim:
            continue
        ln = math.hypot(m[0], m[2])
        if ln <= 1e-6:
            continue
        dx, dz, half = m[0] / ln, m[2] / ln, dim[0] / 2
        out.append((len(out), (m[12] - dx * half, m[14] - dz * half), (m[12] + dx * half, m[14] + dz * half), "curve" in w))
    return out


def ccw(poly):
    return list(poly) if signed_area(poly) >= 0 else list(reversed(poly))


def signed_area(poly):
    """Shoelace area over (x, z) pairs: positive = counter-clockwise (the engine's polygon.ts convention)."""
    return sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1] for i in range(len(poly))) / 2


def scan_objects(raw, floor_y=0.0, category=None):
    """RoomPlan objects of the raw scan in the processed frame: [{category, centre (x, z), yaw (rad, Xform convention), dims (x, y, z),
    y0, y1 (bottom and top, m above `floor_y`), rect (4 plan corners, counter-clockwise)}]. The footprint comes from the transform's
    columns 0 and 2 (never from an assumed yaw); elements that are not finite, not objects or have a dimension <= 1 mm are skipped."""
    out = []
    for o in raw.get("objects") or []:
        if not isinstance(o, dict):
            continue
        m, dim = matrix16(o.get("transform")), dims3(o.get("dimensions"))
        if not m or not dim or min(dim) <= 1e-3 or (category is not None and o.get("category") != category):
            continue
        lx, lz = math.hypot(m[0], m[2]), math.hypot(m[8], m[10])
        if lx <= 1e-6 or lz <= 1e-6:
            continue
        ex, ez = (m[0] / lx, m[2] / lx), (m[8] / lz, m[10] / lz)
        cx, cz, hx, hz = m[12], m[14], dim[0] / 2, dim[2] / 2
        rect = ccw([(cx + sx * hx * ex[0] + sz * hz * ez[0], cz + sx * hx * ex[1] + sz * hz * ez[1])
                    for sx, sz in ((1, 1), (-1, 1), (-1, -1), (1, -1))])
        out.append({"category": o.get("category"), "centre": (cx, cz), "yaw": math.atan2(-ex[1], ex[0]), "dims": dim,
                    "y0": m[13] - dim[1] / 2 - floor_y, "y1": m[13] + dim[1] / 2 - floor_y, "rect": rect})
    return out


def seg_dist(p, a, b):
    vx, vz = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / (vx * vx + vz * vz)))
    return math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vz)


# ---- floor levels -------------------------------------------------------------------------------------------------

def find_levels(cells, sigma=10.0, min_cells=MIN_CELLS):
    """Levels from a 1D Gaussian KDE (sigma mm) over up medians (upCount >= 3). Returns [(height_mm, [cell keys])] ascending."""
    pts = [(k, c["upMedianMm"]) for k, c in cells.items() if (c["upCount"] or 0) >= 3 and c["upMedianMm"] is not None]
    if not pts:
        return []
    lo = min(v for _, v in pts) - 40
    n = int(max(v for _, v in pts) - lo) + 41
    hist = [0.0] * n
    for _, v in pts:
        hist[int(round(v - lo))] += 1
    taps = [math.exp(-0.5 * (j / sigma) ** 2) for j in range(-30, 31)]
    d = [0.0] * n
    for i, h in enumerate(hist):
        if h:
            for j, w in enumerate(taps):
                if 0 <= i + j - 30 < n:
                    d[i + j - 30] += h * w
    peaks = [i for i in range(1, n - 1) if d[i] > d[i - 1] and d[i] >= d[i + 1]]

    def segments(ps):
        bounds = [min(range(a, b + 1), key=lambda i: d[i]) for a, b in zip(ps, ps[1:])]
        counts = [0] * len(ps)
        for _, v in pts:
            counts[sum(1 for b in bounds if int(round(v - lo)) > b)] += 1
        return bounds, counts

    while len(peaks) > 1 or (peaks and segments(peaks)[1][0] < min_cells):
        bounds, counts = segments(peaks)
        bad = []  # (reason score, index): too few cells, or a valley too shallow to be a separate level
        for i, c in enumerate(counts):
            if c < min_cells:
                bad.append((c, i))
        for i, b in enumerate(bounds):
            lower = min(d[peaks[i]], d[peaks[i + 1]])
            if d[b] > 0.85 * lower:
                bad.append((lower, i if d[peaks[i]] < d[peaks[i + 1]] else i + 1))
        if not bad:
            break
        peaks.pop(min(bad)[1])
    if not peaks:
        return []
    bounds, _ = segments(peaks)
    groups = [[] for _ in peaks]
    for k, v in pts:
        groups[sum(1 for b in bounds if int(round(v - lo)) > b)].append((k, v))
    return [(median([v for _, v in g]), [k for k, _ in g]) for g in groups if g]


def components(keys, min_cells=MIN_CELLS):
    left, out = set(keys), []
    while left:
        start = left.pop()
        comp, queue = [start], deque([start])
        while queue:
            i, j = queue.popleft()
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    n = (i + di, j + dj)
                    if n in left:
                        left.discard(n)
                        comp.append(n)
                        queue.append(n)
        if len(comp) >= min_cells:
            out.append(comp)
    return sorted(out, key=len, reverse=True)


def boundary(comp):
    s = set(comp)
    return [(i, j) for i, j in comp if any((i + a, j + b) not in s for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1)))]


# ---- noise and profile --------------------------------------------------------------------------------------------

def floor_noise(cells, levels, margin=3):
    """MAD (mm) of base-level up medians for cells whose whole (2*margin+1)^2 window is base-level cells."""
    if not levels:
        return {}
    base = set(levels[0][1])
    sel = [k for k in base if all((k[0] + a, k[1] + b) in base for a in range(-margin, margin + 1) for b in range(-margin, margin + 1))]
    ref = median([cells[k]["upMedianMm"] for k in base])

    def stat(keys):
        v = [cells[k]["upMedianMm"] for k in keys]
        return {"n": len(v), "mad_mm": mad(v, ref) if v else None, "within_cell_mad_mm": median([cells[k]["upMadMm"] for k in keys if cells[k]["upMadMm"] is not None]) if v else None}

    def bucket(field, edges):
        names = ["<%g" % edges[0]] + ["%g-%g" % (a, b) for a, b in zip(edges, edges[1:])] + [">%g" % edges[-1]]
        groups = [[] for _ in names]
        for k in sel:
            x = cells[k][field]
            if x is not None:
                groups[sum(1 for e in edges if x >= e)].append(k)
        return {nm: stat(g) for nm, g in zip(names, groups)}

    return {"base_median_mm": ref, "all_base": stat(list(base)), "clean": stat(sel),
            "range_m": bucket("rangeCm", (200, 350)), "incidence_deg": bucket("incidenceDeg", (30, 60))}


def profile(cells, cell, to_session, p1, p2):
    """[(distance_m, up median mm or None)] for each cell crossed by the segment p1 -> p2 (processed metres)."""
    (x1, z1), (x2, z2) = to_session(*p1), to_session(*p2)
    length = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
    rows, last = [], None
    for s in range(int(length / (cell / 5)) + 1):
        t = min(1.0, s * (cell / 5) / length) if length else 0.0
        key = (math.floor((x1 + t * (x2 - x1)) / cell), math.floor((z1 + t * (z2 - z1)) / cell))
        if key != last:
            c = cells.get(key)
            ok = c is not None and (c["upCount"] or 0) >= 3 and c["upMedianMm"] is not None
            rows.append((t * length, c["upMedianMm"] if ok else None))
            last = key
    return rows


def crossing(rows, half_mm):
    """Distance of the first crossing of half_mm between consecutive valid profile samples (linear), or None."""
    valid = [(d, h) for d, h in rows if h is not None]
    for (d0, h0), (d1, h1) in zip(valid, valid[1:]):
        if (h0 - half_mm) * (h1 - half_mm) <= 0 and h0 != h1:
            return d0 + (d1 - d0) * (half_mm - h0) / (h1 - h0)
    return None


# ---- LV-6p: geometry helpers ----------------------------------------------------------------------------------------

def cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def convex_hull(points):
    """Convex hull, counter-clockwise (monotone chain), collinear points dropped; fewer than 3 vertices when degenerate."""
    p = sorted(set((float(x), float(z)) for x, z in points))
    if len(p) < 3:
        return p
    lower, upper = [], []
    for q in p:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], q) <= 0:
            lower.pop()
        lower.append(q)
    for q in reversed(p):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], q) <= 0:
            upper.pop()
        upper.append(q)
    return lower[:-1] + upper[:-1]


def simplify_hull(h, limit):
    """Drops the vertices that change the area least until at most `limit` remain (as stairEvidenceFixture.ts)."""
    out = list(h)
    while len(out) > limit:
        k = min(range(len(out)), key=lambda i: abs(cross(out[i - 1], out[i], out[(i + 1) % len(out)])))
        out.pop(k)
    return out


def point_in_convex(poly, p, eps=1e-12):
    return all(cross(poly[i], poly[(i + 1) % len(poly)], p) >= -eps for i in range(len(poly)))


def _segments_cross(a, b, c, d):
    return cross(a, b, c) * cross(a, b, d) < 0 and cross(c, d, a) * cross(c, d, b) < 0


def poly_distance(a, b):
    """Distance between two convex polygons (0 when they overlap)."""
    if any(point_in_convex(a, q) for q in b) or any(point_in_convex(b, q) for q in a):
        return 0.0
    for i in range(len(a)):
        for j in range(len(b)):
            if _segments_cross(a[i], a[(i + 1) % len(a)], b[j], b[(j + 1) % len(b)]):
                return 0.0
    return min([seg_dist(p, b[j], b[(j + 1) % len(b)]) for p in a for j in range(len(b))] +
               [seg_dist(p, a[j], a[(j + 1) % len(a)]) for p in b for j in range(len(a))])


def grow_convex(h, r):
    """A counter-clockwise convex polygon offset outwards by r with mitred corners (always covers the round offset)."""
    n, normals = len(h), []
    for i in range(n):
        dx, dz = h[(i + 1) % n][0] - h[i][0], h[(i + 1) % n][1] - h[i][1]
        length = math.hypot(dx, dz)
        normals.append((dz / length, -dx / length))
    out = []
    for i in range(n):
        n0, n1 = normals[i - 1], normals[i]
        d = max(1 + n0[0] * n1[0] + n0[1] * n1[1], 0.05)   # a mitre longer than r / cos(84 deg) is clipped
        out.append((h[i][0] + r * (n0[0] + n1[0]) / d, h[i][1] + r * (n0[1] + n1[1]) / d))
    return out


def js_round(x):
    return math.floor(x + 0.5)   # Math.round: halves up (Python's round goes to even)


def wmedian(pairs):
    """Count-weighted median of [(value, weight)]; the midpoint when the weight splits exactly in half."""
    s = sorted(pairs)
    total, acc = sum(w for _, w in s), 0.0
    for k, (v, w) in enumerate(s):
        acc += w
        if acc > total / 2 + 1e-9:
            return v
        if abs(acc - total / 2) <= 1e-9:
            return (v + s[k + 1][0]) / 2 if k + 1 < len(s) else v
    return s[-1][0]


# ---- LV-6p: LV-6 section 4 patches ------------------------------------------------------------------------------------

def stair_groups(objects):
    """Stairs boxes of >= 0.5 m height grouped when their plan rectangles are within 0.25 m: [[box, ...]], largest plan area first."""
    boxes = [o for o in objects if o["category"] == STAIR_BOX_CATEGORY and o["dims"][1] >= STAIR_BOX_MIN_HEIGHT]
    parent = list(range(len(boxes)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            if poly_distance(boxes[i]["rect"], boxes[j]["rect"]) <= STAIR_GROUP_GAP:
                parent[find(i)] = find(j)
    groups = {}
    for i, b in enumerate(boxes):
        groups.setdefault(find(i), []).append(b)
    return sorted(groups.values(), key=lambda g: -sum(abs(signed_area(b["rect"])) for b in g))


def stair_roi(group):
    """Convex hull of the group's rectangles grown by 0.30 m, at most 16 vertices, counter-clockwise."""
    hull = convex_hull([p for b in group for p in b["rect"]])
    if len(hull) < 3:   # cannot happen with a positive-size box; keep the bounding box instead of failing
        xs, zs = [p[0] for p in hull], [p[1] for p in hull]
        hull = [(min(xs), min(zs)), (max(xs), min(zs)), (max(xs), max(zs)), (min(xs), max(zs))]
    return simplify_hull(grow_convex(hull, STAIR_ROI_GROW), ROI_MAX_VERTICES)


def has_modes(c):
    """True when the cell has a mixed entry (grid.mixedUp), i.e. it was split."""
    return bool(c["upLow"] and c["upHigh"] and c["upLow"][2] + c["upHigh"][2] > 0)


def single_usable(c):
    """The cell's own median is usable: enough samples and a MAD within the limit (ignoring any mixed entry)."""
    return ((c["upCount"] or 0) >= CELL_MIN_COUNT and c["upMedianMm"] is not None and c["upMadMm"] is not None
            and c["upMadMm"] <= CELL_MAD_MAX_MM)


def cell_up_heights(c, min_scaled):
    """What one cell gives as up heights: (kind, [(height_mm, count)]).  kind: "unseen" (< CELL_MIN_COUNT samples); "modes" or "none" for
    a cell WITH a mixed entry: its modes are read, never the single median, even when the single MAD is under the limit (a mode is
    usable when its scaled count = N / (lowN + highN) x upCount >= `min_scaled` and its own MAD is within the limit; "none" when no
    mode is); otherwise "single" (its own median, MAD within the limit) or "none" (a cell over the MAD limit that was not split)."""
    n = c["upCount"] or 0
    if n < CELL_MIN_COUNT:
        return "unseen", []
    if has_modes(c):
        lo, hi = c["upLow"], c["upHigh"]
        out = []
        for m in (lo, hi):
            scaled = m[2] / (lo[2] + hi[2]) * n
            if m[0] is not None and m[1] is not None and m[1] <= CELL_MAD_MAX_MM and scaled >= min_scaled:
                out.append((m[0], scaled))
        return ("modes" if out else "none"), out
    if single_usable(c):
        return "single", [(c["upMedianMm"], float(n))]
    return "none", []


def stair_levels(values):
    """Peaks (mm) of the count-weighted histogram of [(height_mm, weight)]: 5 mm bins, Gaussian sigma 6 mm, peaks at least 8 cm apart."""
    if not values:
        return []
    pad = int(math.ceil(4 * LEVEL_SIGMA_MM / LEVEL_BIN_MM)) + 1
    lo = min(v for v, _ in values) - pad * LEVEL_BIN_MM
    n = int((max(v for v, _ in values) - lo) // LEVEL_BIN_MM) + 1 + pad
    hist = [0.0] * n
    for v, w in values:
        hist[int((v - lo) // LEVEL_BIN_MM)] += w
    taps = [math.exp(-0.5 * (j * LEVEL_BIN_MM / LEVEL_SIGMA_MM) ** 2) for j in range(-pad, pad + 1)]
    d = [0.0] * n
    for i, h in enumerate(hist):
        if h:
            for j, t in enumerate(taps):
                if 0 <= i + j - pad < n:
                    d[i + j - pad] += h * t
    cand = sorted((i for i in range(1, n - 1) if d[i] > d[i - 1] and d[i] >= d[i + 1]), key=lambda i: -d[i])
    peaks = []
    for i in cand:
        if all(abs(i - j) * LEVEL_BIN_MM >= LEVEL_PEAK_SEPARATION_MM for j in peaks):
            peaks.append(i)
    return sorted(lo + (i + 0.5) * LEVEL_BIN_MM for i in peaks)


def patch_hull(keys, pts, cell, xf):
    """Convex hull of the cell centres (spec), counter-clockwise, at most 8 vertices; the cell corners when the centres are collinear."""
    h = [] if HULL_OF_CELL_CORNERS else convex_hull(pts)
    if len(h) < 3:
        h = convex_hull([xf.apply((i + a) * cell, (j + b) * cell) for i, j in keys for a in (0, 1) for b in (0, 1)])
    return simplify_hull(h, PATCH_HULL_MAX)


def r4(v):
    return round(float(v), 4)


def cut_patches(patches):
    """At most 60: the floor-level patches beyond the largest two go first (the smallest of them), then the smallest patches."""
    if len(patches) <= MAX_PATCHES:
        return patches
    surplus = sorted((p for p in patches if abs(p["elevation"]) <= FLOOR_PATCH_ELEVATION), key=lambda p: -p["area"])[2:]
    drop = sorted(surplus, key=lambda p: p["area"])[:len(patches) - MAX_PATCHES]
    keep = [p for p in patches if not any(p is d for d in drop)]
    if len(keep) > MAX_PATCHES:
        keep = sorted(keep, key=lambda p: -p["area"])[:MAX_PATCHES]
    return sorted(keep, key=lambda p: p["elevation"])


def build_stair_evidence(cells, cell, proc, xf, group, floor_y, fit, min_scaled=MODE_MIN_SCALED_STAIRS):
    """LV-6 section 4 for one stair (a group of stairs boxes): (StairEvidence dict, stats dict).
    `proc` maps every cell key to its processed (x, z) centre, `xf` is session -> processed; heights are mm relative to the processed floor."""
    roi = stair_roi(group)
    in_roi = [k for k, p in proc.items() if point_in_convex(roi, p)]
    top_mm = max(b["y1"] for b in group) * 1000 + STAIR_BAND_ABOVE_TOP_M * 1000
    entries, seen, mixed, split, kinds = [], 0, 0, 0, {"single": 0, "modes": 0, "none": 0, "unseen": 0}
    for k in in_roi:
        kind, hs = cell_up_heights(cells[k], min_scaled)
        kinds[kind] += 1
        if kind == "unseen":
            continue
        seen += 1
        split += has_modes(cells[k])      # cells that WERE split (a mixed entry), usable or not: reported, not an evidence field
        mixed += kind == "none"           # LV-6 section 4: cells with enough samples that gave NO usable height even after the split
        entries += [(k, mm, w) for mm, w in hs if STAIR_BAND_LOW_MM <= mm <= top_mm]
    peaks = stair_levels([(mm, w) for _, mm, w in entries])
    by_peak = [dict() for _ in peaks]
    for k, mm, w in entries:   # a cell joins the nearest peak within 3 cm; two modes of one cell on one peak: the larger count
        if not peaks:
            break
        i = min(range(len(peaks)), key=lambda q: abs(mm - peaks[q]))
        if abs(mm - peaks[i]) <= LEVEL_JOIN_MM and (k not in by_peak[i] or w > by_peak[i][k][1]):
            by_peak[i][k] = (mm, w)
    patches = []
    for members in by_peak:
        for comp in components(list(members), PATCH_MIN_CELLS):
            vals = [members[k] for k in comp]
            elev = wmedian(vals)
            total = sum(w for _, w in vals)
            pts = [proc[k] for k in comp]
            hull = patch_hull(comp, pts, cell, xf)
            patches.append({"elevation": r4(elev / 1000), "mad": r4(mad([v for v, _ in vals], elev) / 1000),
                            "area": r4(len(comp) * cell * cell), "samples": int(round(total)), "hull": [[r4(x), r4(z)] for x, z in hull],
                            "centre": [r4(sum(p[0] * w for p, (_, w) in zip(pts, vals)) / total),
                                       r4(sum(p[1] * w for p, (_, w) in zip(pts, vals)) / total)]})
    patches = cut_patches(sorted(patches, key=lambda p: p["elevation"]))
    roi_area = abs(signed_area(roi))
    ev = {"version": 1, "roi": [[r4(x), r4(z)] for x, z in roi], "patches": patches, "floorY": r4(floor_y), "cells": seen,
          "roiCells": int(round(roi_area / (cell * cell))), "mixedCells": mixed}
    if fit:
        ev["fit"] = fit
    ev["extractor"] = EXTRACTOR
    return ev, {"peaks": peaks, "kinds": kinds, "roiCellsPresent": len(in_roi), "split": split, "entries": len(entries), "band": (STAIR_BAND_LOW_MM, top_mm)}


# ---- LV-6p: the ladder of LV-6 5.1-5.3 (a report-grade port of packages/scene-engine/src/stairEvidence.ts at fdc35f01) ----
# Works on the StairEvidence dicts this script writes. Differences from the TypeScript are listed in the final report of the
# change: this port also records WHY a scan is not `observed`, keeps the rejected run candidates and computes both goings.

def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1]


def _unit(a):
    ln = math.hypot(a[0], a[1])
    return (a[0] / ln, a[1] / ln) if ln > 1e-9 else None


def lsq(xs, ys):
    """Least squares line y = a + b x as (a, b); None when x has no spread."""
    n = len(xs)
    if n < 2:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if not sxx > 1e-12:
        return None
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    return my - b * mx, b


def min_width(points):
    """The least width of a point set over the hull's edge normals, m."""
    best = math.inf
    for i, a in enumerate(points):
        b = points[(i + 1) % len(points)]
        nrm = _unit((-(b[1] - a[1]), b[0] - a[0]))
        if nrm:
            ps = [_dot(q, nrm) for q in points]
            best = min(best, max(ps) - min(ps))
    return best if math.isfinite(best) else 0.0


def patch_ok(p):
    """A patch the summary can read (the engine's `patchOk`): untrusted input is skipped, never raised on."""
    pt = lambda q: isinstance(q, (list, tuple)) and len(q) == 2 and _num(q[0]) and _num(q[1])
    return (isinstance(p, dict) and _num(p.get("elevation")) and _num(p.get("area")) and p["area"] >= 0 and pt(p.get("centre"))
            and isinstance(p.get("hull"), list) and 1 <= len(p["hull"]) <= 64 and all(pt(q) for q in p["hull"]))


def cut_by_roi(hull, roi):
    """True when a hull vertex lies within ENG_ROI_EDGE of the ROI's boundary."""
    if len(roi) < 3:
        return False
    for q in hull:
        for i, a in enumerate(roi):
            b = roi[(i + 1) % len(roi)]
            ab = _sub(b, a)
            l2 = _dot(ab, ab)
            t = max(0.0, min(1.0, _dot(_sub(q, a), ab) / l2)) if l2 > 1e-12 else 0.0
            if math.hypot(q[0] - (a[0] + ab[0] * t), q[1] - (a[1] + ab[1] * t)) <= ENG_ROI_EDGE + 1e-9:
                return True
    return False


def fit_poor(ev):
    f = ev.get("fit")
    if not f:
        return False
    # as the engine's `!(f.wallPeak <= 0.03)`: a number that is missing (or not a number) makes the fit poor
    ok = lambda k, limit: _num(f.get(k)) and f[k] <= limit
    return f.get("degenerate") is True or not ok("wallPeak", ENG_WALL_PEAK_MAX) or not ok("wallMad", ENG_WALL_MAD_MAX)


def riser_candidates(rise, mean, sigma, min_count=ENG_COUNT_MIN):
    if not rise > 0 or not mean > 0:
        return []
    return [n for n in range(max(ENG_COUNT_MIN, min_count), ENG_COUNT_MAX + 1)
            if abs(rise / n - mean) <= 2 * sigma + ENG_SCALE_BIAS * mean + ENG_RISE_UNCERTAINTY / n + 1e-12]


def _chain_for(items, h):
    strict, loose = {}, {}
    for p, e in items:
        i = js_round(e / h)
        if i < 1 or i > ENG_COUNT_MAX:
            continue
        dev = abs(e - i * h)
        if dev > ENG_END_RUNG_TOLERANCE + 1e-12:
            continue
        target = strict if dev <= ENG_RUNG_TOLERANCE + 1e-12 else loose
        cur = target.get(i)
        if cur is None or p["area"] > cur["patch"]["area"]:
            target[i] = {"rung": i, "patch": p, "e": e}
    occupied = sorted(strict)
    if not occupied:
        return None
    segments = []
    for r in occupied:
        if segments and r - segments[-1][-1] <= 2:
            segments[-1].append(r)
        else:
            segments.append([r])
    best = None
    for seg in segments:
        rungs = [strict[r] for r in seg]
        if 1 < seg[0] <= 3 and 1 not in strict and 1 in loose:
            rungs.insert(0, loose[1])
        last = seg[-1]
        up = (last + 1 if last + 1 not in strict and last + 1 in loose else
              last + 2 if last + 1 not in strict and last + 2 not in strict and last + 2 in loose else 0)
        if up:
            rungs.append(loose[up])
        num, den = sum(r["rung"] * r["e"] for r in rungs), sum(r["rung"] ** 2 for r in rungs)
        h_fit = num / den if den > 0 else h
        ss = sum((r["e"] - r["rung"] * h_fit) ** 2 for r in rungs)
        chain = {"rungs": rungs, "h": h_fit, "residual": math.sqrt(ss / len(rungs))}
        if best is None or _better(chain, best):
            best = chain
    return best


def _better(a, b):
    if len(a["rungs"]) != len(b["rungs"]):
        return len(a["rungs"]) > len(b["rungs"])
    if abs(a["residual"] - b["residual"]) > ENG_RESIDUAL_TIE:
        return a["residual"] < b["residual"]
    return a["h"] > b["h"]


def ladder_chain(items):
    best = None
    for s in range(js_round((ENG_RISER_MAX - ENG_RISER_MIN) / ENG_RISER_STEP) + 1):
        c = _chain_for(items, ENG_RISER_MIN + s * ENG_RISER_STEP)
        if c and (best is None or _better(c, best)):
            best = c
    return best


def plan_ok(chain, landing):
    """(ok, mean centre step per rung or None, largest step): landings exempt, no step over 0.6 m, the mean at least 0.12 m."""
    steps = []
    for k in range(1, len(chain)):
        if landing[k - 1] or landing[k]:
            continue
        v = _sub(chain[k]["patch"]["centre"], chain[k - 1]["patch"]["centre"])
        per = math.hypot(v[0], v[1]) / max(1, chain[k]["rung"] - chain[k - 1]["rung"])
        if per > ENG_PLAN_STEP_MAX + 1e-9:
            return False, None, per
        steps.append(per)
    if not steps:
        return False, None, 0.0
    mean = sum(steps) / len(steps)
    return mean >= ENG_PLAN_STEP_MIN - 1e-9, mean, max(steps)


def find_runs(chain, landing):
    """Runs of >= 5 consecutive tread patches. Returns every candidate (accepted or not) with the going by nosing edge (the engine's)
    and by centre (the probe's comparison), m: [{rungs, heading, going (nosing), goingCentre, rms, accepted}]."""
    segments, cur = [], []
    for r, is_landing in zip(chain, landing):
        if is_landing:
            if cur:
                segments.append(cur)
            cur = []
        else:
            cur.append(r)
    if cur:
        segments.append(cur)

    def run_ok(seg, i, j):
        d = _unit(_sub(seg[j]["patch"]["centre"], seg[i]["patch"]["centre"]))
        if not d:
            return None
        for k in range(i, j):
            s = _sub(seg[k + 1]["patch"]["centre"], seg[k]["patch"]["centre"])
            along, lateral = _dot(s, d), abs(s[0] * d[1] - s[1] * d[0])
            if along <= 0:
                return None
            if math.degrees(math.atan2(lateral, along)) > ENG_RUN_ANGLE_DEG and lateral > ENG_RUN_LATERAL:
                return None
        return d
    out = []
    for seg in segments:
        i = 0
        while i + ENG_RUN_MIN_TREADS <= len(seg):
            j = i + ENG_RUN_MIN_TREADS - 1
            if not run_ok(seg, i, j):
                i += 1
                continue
            while j + 1 < len(seg) and run_ok(seg, i, j + 1):
                j += 1
            d = run_ok(seg, i, j)
            members = seg[i:j + 1]
            xs = [m["rung"] for m in members]
            nosings = [min(_dot(q, d) for q in m["patch"]["hull"]) for m in members]
            centres = [_dot(m["patch"]["centre"], d) for m in members]
            fit, cfit = lsq(xs, nosings), lsq(xs, centres)
            rms = math.sqrt(sum((y - (fit[0] + fit[1] * x)) ** 2 for x, y in zip(xs, nosings)) / len(nosings)) if fit else math.inf
            ok = bool(fit) and rms <= ENG_RUN_RESIDUAL_MAX and ENG_GOING_MIN <= fit[1] <= ENG_GOING_MAX
            out.append({"rungs": xs, "heading": d, "going": fit[1] if fit else None, "goingCentre": cfit[1] if cfit else None,
                        "rms": rms, "accepted": ok})
            i = j + 1
    return out


def evidence_summary(ev, rise):
    """stairEvidenceSummary: the ladder, landings, `observed`, mean riser, count rule and runs of one StairEvidence dict.
    `rise`: the home's floor-to-floor in m, or None. Also returns `chain` (rung, e, area, landing per occupied rung) and the
    reason `why` when not observed. Never raises on a well-formed evidence."""
    poor = fit_poor(ev)
    allp = [p for p in ev.get("patches") or [] if patch_ok(p)]
    floors = [p for p in allp if abs(p["elevation"]) <= ENG_FLOOR_MAX_ELEVATION and p["area"] >= ENG_FLOOR_MIN_AREA]
    floor_seen = bool(floors)
    delta = (ev.get("fit") or {}).get("floorDelta")
    z0 = max(floors, key=lambda p: p["area"])["elevation"] if floor_seen else (delta if _num(delta) else 0.0)
    items = [(p, p["elevation"] - z0) for p in allp if not any(p is f for f in floors)]
    items = [(p, e) for p, e in items if e > ENG_RISER_MIN - ENG_END_RUNG_TOLERANCE]
    base = {"observed": False, "fitPoor": poor, "fitKnown": bool(ev.get("fit")), "floorSeen": floor_seen, "z0": z0, "treadsSeen": 0, "count": {"kind": "none"}, "runs": [],
            "candidates": [], "reasons": [("EVIDENCE_NOT_OBSERVED", None)], "chain": [], "why": "", "ladderH": None}
    found = ladder_chain(items)
    if not found or not found["rungs"]:
        return dict(base, why="no ladder: no patch above 7 cm lies on a riser ladder of 10-25 cm")
    chain = sorted(found["rungs"], key=lambda r: r["rung"])
    extents = [min_width([tuple(q) for q in r["patch"]["hull"]]) for r in chain]
    med_area, med_ext = median([r["patch"]["area"] for r in chain]), median(extents)
    # a landing: a big area or extent, or cut off by the ROI (the upper floor of a flight-only box is a strip no bigger than a tread)
    roi = [tuple(q) for q in ev.get("roi") or [] if isinstance(q, (list, tuple)) and len(q) == 2 and _num(q[0]) and _num(q[1])]
    landing = [r["patch"]["area"] > ENG_LANDING_AREA_RATIO * med_area + 1e-12 or extents[i] > ENG_LANDING_EXTENT_RATIO * med_ext + 1e-12
               or cut_by_roi(r["patch"]["hull"], roi) for i, r in enumerate(chain)]
    rows = [{"rung": r["rung"], "e": r["e"], "area": r["patch"]["area"], "landing": landing[i]} for i, r in enumerate(chain)]
    treads = sum(1 for x in landing if not x)
    ok, mean_step, max_step = plan_ok(chain, landing)
    base.update(chain=rows, treadsSeen=treads, ladderH=found["h"], planMeanStep=mean_step, planMaxStep=max_step)
    if treads < ENG_MIN_TREADS or not ok:
        return dict(base, why=("%d tread rungs on the ladder (need %d)" % (treads, ENG_MIN_TREADS)) if treads < ENG_MIN_TREADS else
                    "plan check failed (mean centre step %s m per rung, largest %.2f m)" % ("-" if mean_step is None else "%.2f" % mean_step, max_step))
    reasons = []
    lowest, highest = chain[0], chain[-1]
    interior = [r for r in chain if not (r is lowest and r["rung"] == 1) and r is not highest]
    line = lsq([r["rung"] for r in interior], [r["e"] for r in interior])
    mean_riser = sigma = None
    if line and line[1] > 0:
        mean_riser = line[1]
        rms = math.sqrt(sum((r["e"] - (line[0] + line[1] * r["rung"])) ** 2 for r in interior) / len(interior))
        sigma = math.sqrt(2) * max(rms, ENG_SIGMA_FLOOR) / max(1, len(interior) - 1)
        ends = [lowest, highest] if lowest["rung"] == 1 and lowest is not highest else [highest]
        worst = max([0.0] + [abs(r["e"] - (line[0] + line[1] * r["rung"])) for r in ends])
        if worst > ENG_END_NOTE:
            reasons.append(("EVIDENCE_END_RISER_DIFFERS", round(worst, 3)))
    max_e = max(e for _, e in items)
    top_candidate = landing[-1] and max_e <= highest["e"] + ENG_TOP_ABOVE_MARGIN
    count, top_differs = {"kind": "none"}, None
    if isinstance(rise, (int, float)) and math.isfinite(rise) and rise > 0 and mean_riser is not None:
        counted = False
        if top_candidate:
            n = highest["rung"]
            if abs(n * mean_riser - rise) <= max(ENG_COUNT_RISE_ABS, ENG_COUNT_RISE_REL * rise) + 1e-12:
                each = rise / n   # a count is taken only when its riser is buildable (0.10-0.25 m) and n <= 40
                if (floor_seen and lowest["rung"] == 1 and len(chain) == n and ENG_COUNT_MIN <= n <= ENG_COUNT_MAX
                        and ENG_RISER_MIN - 1e-9 <= each <= ENG_RISER_MAX + 1e-9):
                    counted, count = True, {"kind": "counted", "value": n}
                    reasons.append(("EVIDENCE_RISERS_COUNTED", n))
                    diff = highest["e"] - rise
                    if abs(diff) > ENG_RISE_DIFFERS:
                        top_differs = diff
                        reasons.append(("EVIDENCE_RISE_DIFFERS", round(abs(diff), 3)))
            else:
                reasons.append(("EVIDENCE_TOP_UNCERTAIN", None))
        if not counted and len(interior) - 1 >= ENG_DERIVED_MIN_RISERS:
            cands = riser_candidates(rise, mean_riser, sigma, highest["rung"])
            if len(cands) == 1:
                count = {"kind": "derived", "value": cands[0], "applied": ENG_APPLY_DERIVED}
                reasons.append(("EVIDENCE_RISERS_DERIVED", cands[0]))
            elif len(cands) > 1:
                count = {"kind": "ambiguous", "candidates": cands}
                reasons.append(("EVIDENCE_RISERS_AMBIGUOUS", round(mean_riser, 3)))
    cand_runs = find_runs(chain, landing)
    runs = [r for r in cand_runs if r["accepted"]]
    out = dict(base, observed=True, reasons=reasons, count=count, runs=runs, candidates=cand_runs, why="", topDiffers=top_differs,
               meanRiser=mean_riser, sigmaRiser=sigma, interiorRungs=[r["rung"] for r in interior], topCandidate=top_candidate)
    if runs:
        n_treads = sum(len(r["rungs"]) for r in runs)
        out["going"] = sum(r["going"] * len(r["rungs"]) for r in runs) / n_treads
        out["goingCentre"] = (sum(r["goingCentre"] * len(r["rungs"]) for r in runs) / n_treads
                              if all(r["goingCentre"] is not None for r in runs) else None)
        out["goingTreads"] = n_treads
        across = []
        for r in runs:
            perp = (-r["heading"][1], r["heading"][0])
            for m in chain:
                if m["rung"] in r["rungs"]:
                    ps = [_dot(q, perp) for q in m["patch"]["hull"]]
                    across.append(max(ps) - min(ps))
        out["width"] = median(across)
    return out


# ---- LV-6p: fit, mixed share, tape, report ----------------------------------------------------------------------------

def fit_parts(level, which):
    """The fit numbers that WERE measured, in metres: wallPeak and wallMad (worst |peakCm| and madCm over the processed walls with >= 20
    matches and numeric peakCm and madCm, of registration.processed[which]; "before": live->processed only, "after": with the processed
    refinement), floorDelta (verticalCheck.floorDeltaCm, absent without a floor bin) and `degenerate` (only when true)."""
    proc = get(level, "registration", "processed") or {}
    walls = [w for w in (proc.get(which) or {}).get("walls") or []
             if isinstance(w, dict) and (w.get("matched") or 0) >= FIT_MIN_WALL_MATCHES and _num(w.get("peakCm")) and _num(w.get("madCm"))]
    out = {}
    if proc.get("available") and walls:
        out["wallPeak"] = r4(max(abs(w["peakCm"]) for w in walls) / 100)
        out["wallMad"] = r4(max(w["madCm"] for w in walls) / 100)
    delta = get(level, "verticalCheck", "floorDeltaCm")
    if _num(delta):
        out["floorDelta"] = r4(delta / 100)
    if proc.get("available") and proc.get("fitDegenerate"):
        out["degenerate"] = True
    return out


def fit_numbers(level, which):
    """StairEvidence.fit: `fit` is a strict object in the schema, so it is written only when wallPeak, wallMad and floorDelta were ALL
    measured (see `fit_parts`); otherwise None and the notes say which are missing. Returns (fit or None, notes)."""
    parts = fit_parts(level, which)
    missing = [k for k in ("wallPeak", "wallMad", "floorDelta") if k not in parts]
    if missing:
        return None, ["fit omitted (not all three numbers measured; missing: %s)" % ", ".join(missing)]
    return parts, []


def mixed_share(cells, proc, rect, min_scaled):
    """Cells with >= CELL_MIN_COUNT up samples whose centre lies in `rect`: how many, how many are not usable on their own median
    (before the mode split) and how many give no height even with the modes (after)."""
    seen = before = after = 0
    for k, p in proc.items():
        if not point_in_convex(rect, p):
            continue
        kind, _ = cell_up_heights(cells[k], min_scaled)
        if kind == "unseen":
            continue
        seen += 1
        before += not single_usable(cells[k])     # not usable on its own median (MAD over the limit)
        after += kind == "none"
    return {"seen": seen, "before": before, "after": after}


def mad_by_incidence(cells, proc, roi):
    """[(bucket name, cells, median cell MAD mm, share over the MAD limit)] over the ROI cells with enough samples."""
    names = ["<%g" % INCIDENCE_EDGES[0]] + ["%g-%g" % (a, b) for a, b in zip(INCIDENCE_EDGES, INCIDENCE_EDGES[1:])] + [">%g" % INCIDENCE_EDGES[-1]]
    groups = [[] for _ in names]
    for k, p in proc.items():
        c = cells[k]
        if (c["upCount"] or 0) >= CELL_MIN_COUNT and c["upMadMm"] is not None and c["incidenceDeg"] is not None and point_in_convex(roi, p):
            groups[sum(1 for e in INCIDENCE_EDGES if c["incidenceDeg"] >= e)].append(c["upMadMm"])
    return [(n, len(g), median(g) if g else None, (sum(1 for v in g if v > CELL_MAD_MAX_MM) / len(g)) if g else None) for n, g in zip(names, groups)]


def load_tape(path):
    """The tape file (module docstring): lists of finite numbers only; raises SystemExit on a malformed file."""
    with open(path, encoding="utf-8") as f:
        t = json.load(f)
    if not isinstance(t, dict):
        raise SystemExit("tape file must be a JSON object")
    out = {}
    for k in ("risersCm", "goingsCm", "widthsCm"):
        v = t.get(k, [])
        if not isinstance(v, list) or not all(_num(a) for a in v):
            raise SystemExit("tape %s must be a list of numbers" % k)
        out[k] = [float(a) for a in v]
    out["riserCount"] = int(t["riserCount"]) if _num(t.get("riserCount")) else len(out["risersCm"]) or None
    out["winders"] = len(t["winders"]) if isinstance(t.get("winders"), list) else 0
    return out


def tape_diff(s, tape):
    """Differences of one evidence summary to the tape, cm unless stated: {risers: [(riser n, measured, tape, diff)], rungSpans, count,
    meanRiser, scale, going, goingCentre, width, gates}. Riser n is the rise from rung n-1 to rung n; rung 0 is z0."""
    d = {"risers": [], "spans": [], "gates": {}}
    e = {0: 0.0}
    e.update({r["rung"]: r["e"] for r in s["chain"]})
    tp = tape["risersCm"]
    occupied = sorted(e)
    for a, b in zip(occupied, occupied[1:]):
        if b > len(tp):
            continue
        meas, ref = (e[b] - e[a]) * 100, sum(tp[a:b])
        (d["risers"] if b - a == 1 else d["spans"]).append((b if b - a == 1 else (a, b), meas, ref, meas - ref))
    d["count"] = (tape["riserCount"], s["count"], max((r["rung"] for r in s["chain"]), default=None))
    if s.get("meanRiser") is not None and s.get("interiorRungs"):
        lo, hi = min(s["interiorRungs"]), max(s["interiorRungs"])
        if 0 <= lo < hi <= len(tp):
            ref = sum(tp[lo:hi]) / (hi - lo)
            d["meanRiser"] = (s["meanRiser"] * 100, ref, s["meanRiser"] * 100 - ref)
            d["scale"] = (s["meanRiser"] * 100 - ref) / ref
            d["gates"]["G6-rise"] = abs(d["meanRiser"][2]) <= G6_RISE_CM
            d["gates"]["G6-scale"] = abs(d["scale"]) <= G6_SCALE
    if tape["goingsCm"] and s.get("going") is not None:
        ref = sum(tape["goingsCm"]) / len(tape["goingsCm"])
        d["going"] = (s["going"] * 100, ref, s["going"] * 100 - ref)
        d["gates"]["G6-going"] = abs(d["going"][2]) <= G6_GOING_CM
        if s.get("goingCentre") is not None:
            d["goingCentre"] = (s["goingCentre"] * 100, ref, s["goingCentre"] * 100 - ref)
    if tape["widthsCm"] and s.get("width") is not None:
        ref = median(tape["widthsCm"])
        d["width"] = (s["width"] * 100, ref, s["width"] * 100 - ref)
    return d


def tape_patch_match(ev, z0, tape):
    """For a scan that is not `observed`: each patch's elevation (cm above z0) against the tape's cumulative riser heights (rung 0 = 0):
    [(patch elevation cm, nearest rung, tape height cm, difference cm)], by elevation."""
    cum = [0.0]
    for r in tape["risersCm"]:
        cum.append(cum[-1] + r)
    out = []
    for p in ev["patches"]:
        e = (p["elevation"] - z0) * 100
        k = min(range(len(cum)), key=lambda i: abs(cum[i] - e))
        out.append((e, k, cum[k], e - cum[k]))
    return out


def _pct(a, b):
    return "-" if not b else "%.0f%%" % (100.0 * a / b)


def print_stairs(level, raw, cells, cell, xf, refined, rise, tape, patches_out, placed=True):
    mu, md, sl, slope_n = section_prevalence(cells)
    print("\n== 5. stairs (LV-6p, LV-6 section 4)")
    if "mixedUp" in level["grid"]:
        print("grid format: new (sections present)")
    else:
        print("grid format: old (no mode split available: cells with two heights are lost)")
    print("grid sections: mixedUp %d cells, mixedDown %d cells, slope %d cells (%d slope samples)" % (mu, md, sl, slope_n))
    if not placed:
        print("WARNING: no live->processed placement in this scan: the identity is used, so the boxes and the ROI do not sit on the cells "
              "and the patches are unreliable")
    floor_y = level["placement"]["floorYProcessed"]
    objects = scan_objects(raw, floor_y)
    boxes = [o for o in objects if o["category"] == STAIR_BOX_CATEGORY]
    groups = stair_groups(objects)
    print("RoomPlan objects %d, stairs boxes %d (>= %.1f m high: %d), stair areas %d" % (
        len(objects), len(boxes), STAIR_BOX_MIN_HEIGHT, sum(len(g) for g in groups), len(groups)))
    for b in boxes:
        print("  stairs box: %.2f x %.2f m, height %.2f m, bottom %.2f top %.2f m above the floor, yaw %.1f deg, centre (%.2f, %.2f)%s" % (
            b["dims"][0], b["dims"][2], b["dims"][1], round(b["y0"], 2) + 0.0, b["y1"], math.degrees(b["yaw"]), b["centre"][0], b["centre"][1],
            "" if b["dims"][1] >= STAIR_BOX_MIN_HEIGHT else "  (under 0.5 m: ignored)"))
    which = "after" if refined else "before"
    fit, fit_notes = fit_numbers(level, which)
    print("\nfit numbers (registration.processed, walls with >= %d matches; worst per wall):" % FIT_MIN_WALL_MATCHES)
    for w in ("before", "after"):
        f = fit_parts(level, w)
        cm = lambda k: "-" if k not in f else "%.1f cm" % (f[k] * 100)
        print("  %-6s |peak| %s, MAD %s, floorDelta %s, degenerate %s%s" % (
            w, cm("wallPeak"), cm("wallMad"), cm("floorDelta"), f.get("degenerate", False), "   <- the transform used" if w == which else ""))
    for n in fit_notes:
        print("  note: " + n)
    if not groups:
        print("no stairs box of >= %.1f m: no patches" % STAIR_BOX_MIN_HEIGHT)
        if patches_out:
            _write_patches(patches_out, [])
        return
    proc = {k: xf.apply((k[0] + 0.5) * cell, (k[1] + 0.5) * cell) for k in cells}
    evidences = []
    if len(groups) > MAX_EVIDENCES:
        print("note: %d stair areas; the largest %d are read (at most %d evidences per room)" % (len(groups), MAX_EVIDENCES, MAX_EVIDENCES))
    for gi, group in enumerate(groups[:MAX_EVIDENCES]):
        ev, st = build_stair_evidence(cells, cell, proc, xf, group, floor_y, fit)
        evidences.append(ev)
        s = evidence_summary(ev, rise)
        print("\n-- stair area %d: %d box(es), roi %d vertices, roi cells %d, band %.0f..%.0f mm" % (
            gi, len(group), len(ev["roi"]), ev["roiCells"], st["band"][0], st["band"][1]))
        k = st["kinds"]
        print("cells in the roi: present %d, with upCount >= %d: %d (usable alone %d, read through modes %d, no usable height = mixedCells %d)" % (
            st["roiCellsPresent"], CELL_MIN_COUNT, ev["cells"], k["single"], k["modes"], k["none"]))
        print("cells that were split (a mixed entry, usable or not): %d" % st["split"])
        print("levels (peaks, cm): " + (", ".join("%.1f" % (p / 10) for p in st["peaks"]) or "none"))
        print("patches (%d, by elevation; elevation cm rel. the processed floor, mad mm, area m2, samples, centre x z m, hull vertices):" % len(ev["patches"]))
        for pi, p in enumerate(ev["patches"]):
            print("  P%-2d %7.1f  %5.1f  %5.2f  %6d  (%.2f, %.2f)  %d" % (pi, p["elevation"] * 100, p["mad"] * 1000, p["area"], p["samples"],
                                                                      p["centre"][0], p["centre"][1], len(p["hull"])))
        print_ladder(s, rise)
        print("mixed-cell share per flight box (cells with >= %d samples; before = not usable on their own median, after = still no height):" % CELL_MIN_COUNT)
        for bi, b in enumerate(group):
            m = mixed_share(cells, proc, b["rect"], MODE_MIN_SCALED_STAIRS)
            print("  box %d (%.2f x %.2f m): %d cells, mixed before %d (%s), after the split %d (%s)" % (
                bi, b["dims"][0], b["dims"][2], m["seen"], m["before"], _pct(m["before"], m["seen"]), m["after"], _pct(m["after"], m["seen"])))
        print("cell MAD against incidence in the roi (incidence deg: cells, median MAD mm, share over %g mm):" % CELL_MAD_MAX_MM)
        for name, n, med, share in mad_by_incidence(cells, proc, st_roi(ev)):
            print("  %-8s %5d  %s  %s" % (name, n, "-" if med is None else "%.1f" % med, "-" if share is None else "%.0f%%" % (share * 100)))
        if tape:
            print_tape_diff(tape_diff(s, tape), tape)
            if not s["observed"] and tape["risersCm"]:
                print("  patches against the tape's cumulative riser heights (not observed; patch cm above z0, nearest rung, tape cm, difference):")
                for i, (e, k, ref, diff) in enumerate(tape_patch_match(ev, s["z0"], tape)):
                    print("    P%-2d %7.1f  rung %-2d %7.1f  %+6.1f" % (i, e, k, ref, diff))
    if patches_out:
        _write_patches(patches_out, evidences)
        print("\npatches written: %s (%d evidence(s), %d patches)" % (patches_out, len(evidences), sum(len(e["patches"]) for e in evidences)))


def st_roi(ev):
    return [tuple(p) for p in ev["roi"]]


def _write_patches(path, evidences):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(evidences, f, allow_nan=False, indent=1)
        f.write("\n")


def print_ladder(s, rise):
    print("ladder (LV-6 5.1): floor patch %s, z0 = %.1f cm, riser search 10-25 cm%s" % (
        "seen" if s["floorSeen"] else "not seen", s["z0"] * 100, "" if s["ladderH"] is None else ", best h %.1f mm" % (s["ladderH"] * 1000)))
    for r in s["chain"]:
        print("  rung %-2d %7.1f cm  area %.2f m2%s" % (r["rung"], r["e"] * 100, r["area"], "  LANDING" if r["landing"] else ""))
    print("  tread rungs %d, fit %s" % (s["treadsSeen"], "unknown (the evidence carries no fit)" if not s["fitKnown"] else
                                       "POOR (placement not trusted; spacings are read)" if s["fitPoor"] else "ok"))
    if not s["observed"]:
        print("  observed: NO (%s)" % s["why"])
        return
    print("  observed: yes. mean interior riser %s, sigma %s; interior rungs %s" % (
        "%.2f cm" % (s["meanRiser"] * 100) if s.get("meanRiser") else "-", "%.2f cm" % (s["sigmaRiser"] * 100) if s.get("sigmaRiser") else "-",
        s["interiorRungs"]))
    c = s["count"]
    if rise is None:
        print("  riser count: no --rise: nothing counted or derived")
    elif c["kind"] == "counted":
        print("  riser count: COUNTED %d (rise %.3f m)%s" % (c["value"], rise, "" if s.get("topDiffers") is None else ", top differs from the rise by %.1f cm" % (s["topDiffers"] * 100)))
    elif c["kind"] == "derived":
        print("  riser count: DERIVED %d (rise %.3f m)%s" % (c["value"], rise, "" if c["applied"] else "; STAIR_EVIDENCE_APPLY_DERIVED is false: a note only"))
    elif c["kind"] == "ambiguous":
        print("  riser count: AMBIGUOUS, candidates %s (rise %.3f m)" % (c["candidates"], rise))
    else:
        print("  riser count: none offered (rise %.3f m; top not proven and fewer than %d interior risers)" % (rise, ENG_DERIVED_MIN_RISERS))
    print("  top candidate: %s; notes: %s" % ("yes" if s["topCandidate"] else "no", ", ".join(code if v is None else "%s=%s" % (code, v) for code, v in s["reasons"]) or "-"))
    if not s["candidates"]:
        print("  going: no run of %d or more treads" % ENG_RUN_MIN_TREADS)
    for i, r in enumerate(s["candidates"]):
        print("  run %d: rungs %d-%d (%d treads), going by nosing edge %s cm, by centre %s cm, nosing line RMS %.1f cm -> %s" % (
            i, r["rungs"][0], r["rungs"][-1], len(r["rungs"]), "-" if r["going"] is None else "%.1f" % (r["going"] * 100),
            "-" if r["goingCentre"] is None else "%.1f" % (r["goingCentre"] * 100), (r["rms"] if math.isfinite(r["rms"]) else 0) * 100,
            "used" if r["accepted"] else "rejected (not a straight flight of equal treads)"))
    if s.get("going") is not None:
        print("  going (tread-weighted over the used runs): nosing %.1f cm%s; width across the runs %.0f cm (information only)" % (
            s["going"] * 100, "" if s.get("goingCentre") is None else ", centre %.1f cm" % (s["goingCentre"] * 100), s["width"] * 100))


def print_tape_diff(d, tape):
    print("differences to the tape (cm; measured - tape):")
    n_tape, count, top_rung = d["count"]
    print("  riser count: tape %s, scan %s, highest rung seen %s" % (n_tape, count["kind"] + ("" if "value" not in count else " %d" % count["value"]), top_rung))
    for n, meas, ref, diff in d["risers"]:
        print("  riser %2d: %6.2f  %6.2f  %+5.2f" % (n, meas, ref, diff))
    for (a, b), meas, ref, diff in d["spans"]:
        print("  rungs %d-%d (an empty rung between): %6.2f  %6.2f  %+5.2f" % (a, b, meas, ref, diff))
    if "meanRiser" in d:
        print("  mean interior riser: %.2f vs tape %.2f  %+.2f cm; scale %+.2f%%" % (d["meanRiser"][0], d["meanRiser"][1], d["meanRiser"][2], d["scale"] * 100))
    for key, name in (("going", "going by nosing edge"), ("goingCentre", "going by centre")):
        if key in d:
            print("  %s: %.1f vs tape mean %.1f  %+.1f cm" % (name, *d[key]))
    if "width" in d:
        print("  width: %.0f vs tape median %.0f  %+.0f cm (information)" % d["width"])
    if tape["winders"]:
        print("  winders in the tape: %d (listed, not compared)" % tape["winders"])
    if d["gates"]:
        print("  gates: " + ", ".join("%s %s" % (k, "ok" if v else "FAIL") for k, v in d["gates"].items()))


# ---- report -------------------------------------------------------------------------------------------------------

# ---- LV-2a: the floor extractor (lv2_floor.py) --------------------------------------------------------------------------

_LV2 = []


def _lv2_floor():
    """lv2_floor.py, loaded once by path (`python3 -I` does not put this script's folder on sys.path)."""
    if not _LV2:
        import importlib.util
        here = os.path.dirname(os.path.abspath(__file__))
        path = os.path.join(here, "lv2_floor.py")
        if not os.path.isfile(path):
            raise SystemExit("replay.py: --regions needs lv2_floor.py next to it (not found: %s)" % path)
        spec = importlib.util.spec_from_file_location("lv2_floor", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _LV2.append(mod)
    return _LV2[0]


def scan_floor_polygon(raw):
    """RoomPlan's floor polygon in the processed frame [(x, z)]: floors[].transform applied to polygonCorners (the serializer writes
    {"x", "y", "z"}; a list is accepted), the floor of the LARGEST polygon area (the normalizer's rule, LV-2 4), or None."""
    best = None
    for f in raw.get("floors") or [] if isinstance(raw, dict) else []:
        m = matrix16(f.get("transform")) if isinstance(f, dict) else None
        if not m or not isinstance(f.get("polygonCorners"), list):
            continue
        pts = []
        for c in f["polygonCorners"]:
            v = (c.get("x"), c.get("y"), c.get("z")) if isinstance(c, dict) else tuple(c[:3]) if isinstance(c, (list, tuple)) and len(c) >= 3 else None
            if v is None or not all(_num(a) for a in v):
                pts = []
                break
            pts.append((m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]))
        if len(pts) >= 3 and (best is None or abs(signed_area(pts)) > abs(signed_area(best))):
            best = pts
    return best


def _gate_candidates(level, xf0, geometry, refine):
    """Rev 4: the fits the alignment gate may accept, as [(applied, evidence, xf, section, geometry, degenerate, normalSpanDeg)] (the gate takes the passing one with the larger inlier share):
    A ('live', processed.before): the app's live->processed fit, judged against the processed walls; B ('processed', processed.after): that fit
    plus the depth-to-processed-walls refinement; C ('live', live.after): the same placement judged in the live frame (depth against the live
    walls after the depth fit; no live wall geometry is in the dump). refine False: A only (the old default); True: B only; None: A, C, B."""
    proc = get(level, "registration", "processed") or {}
    live = get(level, "registration", "live") or {}
    fit = fit_from(proc)
    out = []
    if refine is not True and xf0 is not None and proc.get("available") is not False:
        out.append(("live", "processed.before", xf0, get(proc, "before") or {}, geometry, bool(proc.get("fitDegenerate")), proc.get("normalSpanDeg")))
    if refine is None and xf0 is not None and live.get("available") and fit_from(live) is not None:
        out.append(("live", "live.after", xf0, get(live, "after") or {}, None, bool(live.get("fitDegenerate")), live.get("normalSpanDeg")))
    if refine is not False and xf0 is not None and fit is not None and not proc.get("fitDegenerate"):
        out.append(("processed", "processed.after", xf0.then(fit), get(proc, "after") or {}, geometry, False, proc.get("normalSpanDeg")))
    return out


def regions_block(raw, refine=None):
    """LV-2a: (architecture block, diagnostics) of a raw scan, the path `--regions` takes. Never raises: a scan without a usable grid
    gives a block with no `floor` section. Frames and placement as the other sections (session -> processed fit). The alignment is decided by
    `lv2_floor.alignment_gate` on the per-wall aggregates of `registration` (a consensus of the inlier walls; the others are reported in
    `alignment.wallsExcluded`): `applied` is 'none' when there is no fit or no candidate passes, 'live' for the app's fit and 'processed' for
    that fit plus the depth refinement. `refine`: None chooses (a passing depth-refined candidate of `_gate_candidates` first, else the larger inlier share), False only the app's fit
    against the processed walls, True only the refined one (`--refine`)."""
    lv2 = _lv2_floor()
    try:
        level = get(raw, "probe", "level") or {}
        cells, cell = load_cells(level)
    except (SystemExit, KeyError, TypeError, ValueError, IndexError, AttributeError):
        level, cells, cell = (get(raw, "probe", "level") if isinstance(raw, dict) else None) or {}, {}, 0.05
    if not isinstance(level, dict):
        level = {}
    if level.get("version", 1) != 1:     # LV-1c wrote version 1; a grid of another version is not read (no exception, no floor section)
        block, diag = lv2.extract({}, 0.05, None, None, [], [], {}, {})
        diag["notes"] = ["unsupported grid version %r" % (level.get("version"),)]
        return block, diag
    try:
        xf0 = fit_from(get(level, "placement", "liveToProcessed"))
        scan = scan_walls(raw) if isinstance(raw, dict) else []
        geometry = {w[0]: (w[1], w[2]) for w in scan if not w[3]}
        gate, chosen, seen = None, None, []
        for applied, evidence, xf_c, section, geo, degenerate, span in _gate_candidates(level, xf0, geometry, refine):
            matched = section.get("matchedFraction")
            g = lv2.alignment_gate(section.get("walls") or [], geo, matched, span)
            g.update(applied=applied, evidence=evidence, matched=matched, degenerate=degenerate, xf=xf_c)
            if gate is None:
                gate = g
            seen.append(g)
        # Rev 8: the placement in the frame the consumer cuts in (processed room, walls, boxes): a passing depth-refined candidate wins; otherwise
        # (and among several of one kind) the larger inlier share, a tie the smaller median.
        key = lambda g: (g["applied"] == "processed", g["share"], -g["medianPeak"])
        for g in seen:
            if g["passed"] and (chosen is None or key(g) > key(chosen)):
                chosen = g
        if chosen:
            gate = chosen
        xf = chosen["xf"] if chosen else (xf0 if gate is None else gate["xf"])
        applied = chosen["applied"] if chosen else "none"
        fy = get(level, "placement", "floorYProcessed")
        dy = (get(level, "placement", "liveToProcessed", "translationCm") or [0, 0, 0])[1] / 100 if xf0 is not None else 0.0
        g = gate or {}
        align = {"applied": applied, "wallPeak": g.get("maxPeak", 0.0), "wallMad": g.get("maxMad", 0.0),
                 "matchedFraction": g["matched"] if _num(g.get("matched")) else 0.0, "degenerate": bool(g.get("degenerate", False)),
                 "floorY": fy if _num(fy) else 0.0, "floorYSession": get(level, "placement", "floorYSession", default=(fy or 0.0) - dy),
                 "liveToProcessedDy": dy, "evidence": g.get("evidence", "none"), "pointShare": g.get("share", 0.0),
                 "medianPeak": g.get("medianPeak", 0.0), "normalSpan": g.get("normalSpan", 0.0), "wallsUsed": len(g.get("used", [])), "wallsExcluded": g.get("excluded", []),
                 "candidates": [{"evidence": c["evidence"], "passed": bool(c["passed"]), "share": c["share"]} for c in seen]}
        stats = get(level, "gridStats") or {}
        sampling = {"cell": cell, "stride": level.get("stride", 0), "frames": stats.get("framesUsed", 0), "seconds": level.get("durationSeconds", 0.0),
                    "reducedRateSeconds": 0.0, "cellCapHit": level.get("cellCapHit", False),
                    "segments": 1 + int(level["restarts"]) if _num(level.get("restarts")) and 0 <= level["restarts"] <= 1000
                    else 2 if level.get("interrupted") else 1}
        walls = [(w[1], w[2]) for w in scan if not w[3]]
        objects = scan_objects(raw, fy if _num(fy) else 0.0) if isinstance(raw, dict) else []
        poly = scan_floor_polygon(raw)
    except (KeyError, TypeError, ValueError, IndexError, AttributeError, ZeroDivisionError):
        xf, align, sampling, walls, objects, poly = None, {}, {}, [], [], None
    return lv2.extract(cells, cell, xf, poly, walls, objects, align, sampling)


def print_regions(raw, refine, out_path):
    block, diag = regions_block(raw, True if refine else None)
    print("\n== 5. regions (LV-2a, provisional thresholds, SYNTHETIC-tested only; analysis lv2-1)")
    print(json.dumps(block, sort_keys=True, separators=(",", ":")) if block is not None else "null  (block dropped: %s)" % diag.get("dropped"))
    floor = (block or {}).get("floor")
    if diag.get("error"):
        print("extractor error: %s" % diag["error"])
    if floor is None:
        print("no floor section (%s)" % "; ".join(diag.get("notes", [])))
    else:
        print("applied=%s unplaced=%s base offset %.1f cm, noise MAD %.1f mm, coverage %.2f, levels %s, below resolution %d" % (
            block["alignment"]["applied"], floor["unplaced"], floor["baseOffset"] * 100, floor["noiseMad"] * 1000, floor["coverage"],
            [round(l["elevation"] * 100, 1) for l in floor["levels"]], floor["belowResolution"]))
        for i, (r, d) in enumerate(zip(floor["regions"], diag["regions"])):
            print("region %d: %+.1f cm, %.2f m2, %s, coverage %.2f, wall contact %.2f, object overlap %.2f, floor beneath %.2f, reachable %s, "
                  "edges %d %s, low rules %s" % (i, r["elevation"] * 100, r["area"], r["confidence"], r["coverage"], r["wallContact"],
                                                 r["objectOverlap"], r["floorBeneath"], r["reachable"], len(r["edges"]), d["edgeEvidence"], d["lowRules"]))
        print("ramps %d, unknown patches %d, box checks %d" % (len(floor["ramps"]), len(floor["unknown"]), len(floor["boxChecks"])))
    if block is not None:
        al = block["alignment"]
        print("alignment: applied=%s on %s; %d inlier walls, share %.2f, median |peak| %.1f cm, span %.0f deg, worst |peak| %.1f cm, worst MAD %.1f cm" % (
            al["applied"], al["evidence"], al["wallsUsed"], al["pointShare"], al["medianPeak"] * 100, al["normalSpan"], al["wallPeak"] * 100, al["wallMad"] * 100))
        for e in al["wallsExcluded"]:
            print("  excluded wall %d: %s (%d points, peak %s cm%s)" % (e["id"], e["reason"], e["matched"],
                  "%.1f" % (e["peak"] * 100) if e["peak"] is not None else "n/a", ", aliased with wall %d" % e["aliasedWith"] if e["aliasedWith"] is not None else ""))
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(block, f, sort_keys=True, indent=1)
        print("block written to %s" % out_path)


def _take_ceiling_args(argv):
    """LV-5a: (argv without --ceiling / --ceiling-out <file>, ceiling flag, out path); kept apart from VALUE_OPTIONS so the other options are untouched."""
    out, flag, path, i = [], False, None, 0
    while i < len(argv):
        if argv[i] == "--ceiling":
            flag = True
        elif argv[i] == "--ceiling-out":
            if i + 1 >= len(argv) or argv[i + 1].startswith("--"):
                raise SystemExit("--ceiling-out needs a value")
            path, i = argv[i + 1], i + 1
        else:
            out.append(argv[i])
        i += 1
    if path and not flag:
        raise SystemExit("--ceiling-out needs --ceiling")
    return out, flag, path


def print_ceiling(raw, refine, out_path):
    """LV-5a: `--ceiling`: the ceiling block of lv5a_ceiling.py as JSON and a short summary; --ceiling-out writes the block to a file."""
    import importlib.util
    here = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(here, "lv5a_ceiling.py")
    if not os.path.isfile(path):
        raise SystemExit("replay.py: --ceiling needs lv5a_ceiling.py next to it (not found: %s)" % path)
    spec = importlib.util.spec_from_file_location("lv5a_ceiling", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    block, diag = mod.ceiling_block(raw, True if refine else None)
    print("\n== 6. ceiling (LV-5a, provisional thresholds; analysis %s)" % mod.ANALYSIS)
    print(json.dumps(block, sort_keys=True, separators=(",", ":")) if block is not None else "null  (block dropped: %s)" % diag.get("notes"))
    if diag.get("error"):
        print("extractor error: %s" % diag["error"])
    if block is not None and block.get("main"):
        fit = block.get("frameFit")
        print("main ceiling %.2f m above the lower floor, %d lowered zone(s), %d area candidate(s), %d rejected, wall states %s, frame %s, confidence %s" % (
            block["main"]["height"], len(block["lowZones"]), len(block["areas"]), len(block["rejected"]), block.get("wallStates"),
            ("profile %s" % fit["profile"]) if fit else "none", block["confidence"]))
        for r in block["reasons"]:
            print("  - %s" % r)
    if out_path and block is not None:
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(block, f, sort_keys=True, indent=1)
        print("block written to %s" % out_path)


def print_registration(level):
    reg = level.get("registration") or {}
    lp = get(level, "placement", "liveToProcessed") or {}
    print("== 1. registration")
    print("live->processed (app fit): available=%s matchedWalls=%s byIdentifier=%s yaw=%.3f deg t(x,y,z)=%s cm rms=%.1f cm" % (
        lp.get("available"), lp.get("matchedWalls"), lp.get("byIdentifier"), lp.get("yawDeg", 0), [round(v, 1) for v in lp.get("translationCm", [])], lp.get("rmsCm", 0)))
    for name, fit in (("live", reg.get("live")), ("processed", reg.get("processed"))):
        if not fit or not fit.get("available"):
            print("%s fit: not available" % name)
            continue
        print("%s fit: yaw=%.3f deg origin t=(%.1f, %.1f) cm iterations=%s converged=%s degenerate=%s normalSpan=%.0f deg" % (
            name, fit.get("yawDeg", 0), *fit.get("originTranslationCm", [0, 0]), fit.get("iterations"), fit.get("converged"),
            fit.get("fitDegenerate"), fit.get("normalSpanDeg", 0)))
        b, a = fit.get("before") or {}, fit.get("after") or {}
        print("  whole room matched %s -> %s (fraction %.2f -> %.2f), rms %.1f -> %.1f cm" % (
            b.get("matched"), a.get("matched"), b.get("matchedFraction", 0), a.get("matchedFraction", 0), b.get("rmsCm", 0), a.get("rmsCm", 0)))
        for i, (tb, ta) in enumerate(zip(b.get("byTime", []), a.get("byTime", []))):
            print("  time bucket %d (%d-%ds): matched %s->%s rms %.1f->%.1f cm, median|d| %.1f->%.1f cm" % (
                i, 30 * i, 30 * i + 30, tb.get("matched"), ta.get("matched"), tb.get("rmsCm", 0), ta.get("rmsCm", 0), tb.get("medianAbsCm", 0), ta.get("medianAbsCm", 0)))
        print("  wall  matched  fraction  peak(cm) before->after  MAD(cm) before->after  per-time peak after (cm)")
        for wb, wa in zip(b.get("walls", []), a.get("walls", [])):
            print("  %4s  %7s  %8.2f  %7.1f -> %-7.1f  %6.1f -> %-6.1f  %s" % (
                wa.get("id"), wa.get("matched"), wa.get("matchedFraction", 0), wb.get("peakCm", 0), wa.get("peakCm", 0), wb.get("madCm", 0),
                wa.get("madCm", 0), "/".join("%.1f" % t.get("peakCm", 0) for t in wa.get("byTime", []))))


def main(argv):
    argv, ceiling, ceiling_out = _take_ceiling_args(argv)
    args, i = [], 0
    while i < len(argv):  # "--profile -1,2,3,4" would look like an option to argparse-style parsers; accept both forms
        if argv[i] in VALUE_OPTIONS:
            if i + 1 >= len(argv) or argv[i + 1].startswith("--"):
                raise SystemExit("%s needs a value" % argv[i])
            args.append(argv[i] + "=" + argv[i + 1])
            i += 1
        elif argv[i] in tuple(n + "=" for n in VALUE_OPTIONS):
            raise SystemExit("%s needs a value" % argv[i][:-1])
        else:
            args.append(argv[i])
        i += 1
    argv = args
    refine = "--refine" in argv

    def option(name):
        return next((a.split("=", 1)[1] for a in argv if a.startswith(name + "=")), None)
    profile_arg, rise_arg, tape_arg, out_arg, regions_out = (option(n) for n in VALUE_OPTIONS)
    stairs = "--stairs" in argv
    regions = "--regions" in argv
    paths = [a for a in argv if not a.startswith("--")]
    if len(paths) != 1:
        raise SystemExit("usage: replay.py <raw-scan.json> [--profile x1,z1,x2,z2] [--refine] "
                         "[--stairs [--rise <m>] [--tape <tape.json>] [--patches-out <file.json>]] [--regions [--regions-out <file.json>]]")
    if not stairs and (rise_arg or tape_arg or out_arg):
        raise SystemExit("--rise, --tape and --patches-out need --stairs")
    if regions_out and not regions:
        raise SystemExit("--regions-out needs --regions")
    if ceiling_out:   # LV-5a: same guard as --regions-out
        real = os.path.realpath(ceiling_out)
        if os.path.realpath(paths[0]) == real or os.path.isdir(real) or not os.access(os.path.dirname(real), os.W_OK):
            raise SystemExit("--ceiling-out: %s cannot be written (the scan itself, a folder, or no writable folder)" % ceiling_out)
    if regions_out:   # never over the scan, and the folder must be writable (checked before anything is computed)
        real = os.path.realpath(regions_out)
        if os.path.realpath(paths[0]) == real or os.path.isdir(real) or not os.access(os.path.dirname(real), os.W_OK):
            raise SystemExit("--regions-out: %s cannot be written (the scan itself, a folder, or no writable folder)" % regions_out)
    try:
        rise = float(rise_arg) if rise_arg is not None else None
    except ValueError:
        raise SystemExit("--rise needs a number of metres")
    if rise is not None and not (math.isfinite(rise) and rise > 0):
        raise SystemExit("--rise needs a positive number of metres")
    tape = load_tape(tape_arg) if tape_arg else None
    if out_arg:   # checked before anything is computed: never over the scan or the tape, and the directory must be writable
        real = os.path.realpath(out_arg)
        for label, other in (("raw scan", paths[0]), ("tape file", tape_arg)):
            if other and (os.path.realpath(other) == real or (os.path.exists(other) and os.path.exists(real) and os.path.samefile(other, real))):
                raise SystemExit("--patches-out would overwrite the %s" % label)
        folder = os.path.dirname(real)
        if os.path.isdir(real) or not os.path.isdir(folder) or not os.access(folder, os.W_OK):
            raise SystemExit("--patches-out: %s cannot be written (no such writable folder)" % out_arg)
    with open(paths[0], encoding="utf-8") as f:
        raw = json.load(f)
    raw = raw.get("result", raw) if "probe" not in raw and isinstance(raw.get("result"), dict) else raw
    level = get(raw, "probe", "level")
    if not level:
        raise SystemExit("no probe.level in this scan")
    if regions:
        _lv2_floor()   # a missing lv2_floor.py is one clear line, before anything is printed
    if stairs and not _num(get(level, "placement", "floorYProcessed")):
        raise SystemExit("--stairs needs probe.level.placement.floorYProcessed (the heights are relative to it); this scan has none")
    print_registration(level)
    cells, cell = load_cells(level)
    xf = fit_from(get(level, "placement", "liveToProcessed"))
    note, refined, placed = "live->processed fit", False, xf is not None
    if xf is None:
        xf, note = Xform(), "identity (no live->processed fit)"
    if refine and fit_from(get(level, "registration", "processed")) is not None and not get(level, "registration", "processed", "fitDegenerate"):
        xf, note, refined = xf.then(fit_from(get(level, "registration", "processed"))), note + " + processed refinement", True
    walls = scan_walls(raw)
    print("\n== 2. floor levels (frame: %s; %d cells, cell %.0f cm)" % (note, len(cells), cell * 100))
    print("processed walls: " + ", ".join("w%d len %.0f cm%s" % (w[0], math.hypot(w[2][0] - w[1][0], w[2][1] - w[1][1]) * 100, " curved" if w[3] else "") for w in walls))
    levels = find_levels(cells)
    if not levels:
        print("no floor level with >= %d cells" % MIN_CELLS)
        if stairs:
            print_stairs(level, raw, cells, cell, xf, refined, rise, tape, out_arg, placed)
        if regions:
            print_regions(raw, refine, regions_out)
        if ceiling:
            print_ceiling(raw, refine, ceiling_out)
        return
    base = levels[0][0]
    print("level  height(cm rel. base)  cells  area(m2)  [absolute rel. processed floor %.1f cm]" % (base / 10))
    for li, (h, keys) in enumerate(levels):
        print("L%d     %8.1f  %5d  %7.2f" % (li, (h - base) / 10, len(keys), len(keys) * cell * cell))
        for ci, comp in enumerate(components(keys)):
            edge = boundary(comp)
            dist = []
            for w in walls:
                best = min(seg_dist(xf.apply((i + 0.5) * cell, (j + 0.5) * cell), w[1], w[2]) for i, j in edge)
                dist.append("w%d %.0f" % (w[0], best * 100))
            print("  component %d: %d cells, %.2f m2, boundary %d cells; min boundary-cell distance (cm) to %s" % (
                ci, len(comp), len(comp) * cell * cell, len(edge), ", ".join(dist)))
    n = floor_noise(cells, levels)
    print("\n== 3. floor noise (base level; unscaled MAD about the base median %.1f mm; sigma ~ 1.4826 x MAD)" % n["base_median_mm"])

    def line(name, s):
        print("  %-14s n=%5d  MAD %s mm  (median within-cell MAD %s mm)" % (name, s["n"], "%.1f" % s["mad_mm"] if s["mad_mm"] is not None else "-",
                                                                         "%.1f" % s["within_cell_mad_mm"] if s["within_cell_mad_mm"] is not None else "-"))
    line("all base", n["all_base"])
    line("clean (>=15cm)", n["clean"])
    for title, key in (("range m: 0-2, 2-3.5, >3.5", "range_m"), ("incidence deg", "incidence_deg")):
        print(" by %s (clean cells):" % title)
        for name, s in n[key].items():
            line("  " + name, s)
    if profile_arg:
        p = [float(v) for v in profile_arg.split(",")]
        if len(p) != 4:
            raise SystemExit("--profile needs x1,z1,x2,z2")
        print("\n== 4. profile (%.2f,%.2f) -> (%.2f,%.2f) processed metres" % tuple(p))
        rows = profile(cells, cell, xf.inverse, (p[0], p[1]), (p[2], p[3]))
        for d, h in rows:
            print("  %6.1f cm  %s" % (d * 100, "-" if h is None else "%.1f cm" % ((h - base) / 10)))
        if len(levels) >= 2:
            big = sorted(levels, key=lambda lv: len(lv[1]), reverse=True)[:2]
            half = (big[0][0] + big[1][0]) / 2
            c = crossing(rows, half)
            print("half step (%.1f cm of a %.1f cm step between the two biggest levels): crossing at %s" % (
                (half - base) / 10, abs(big[0][0] - big[1][0]) / 10, "none on this line" if c is None else "%.1f cm from the first point" % (c * 100)))
        else:
            print("only one level: no step to cross")
    if stairs:
        print_stairs(level, raw, cells, cell, xf, refined, rise, tape, out_arg, placed)
    if regions:
        print_regions(raw, refine, regions_out)
    if ceiling:
        print_ceiling(raw, refine, ceiling_out)


if __name__ == "__main__":
    main(sys.argv[1:])
