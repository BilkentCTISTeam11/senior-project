"""LV-1c offline replay of a raw scan's probe.level (docs/tasks/mobile/LV-1-calibration-capture.md 3.6).

Run:  python3 -I apps/mobile/scripts/lv1/replay.py <raw-scan.json> [--profile x1,z1,x2,z2] [--refine]
Reads the file only (never copies or writes it); standard library only; numbers only.
Frames: grid cells are in the session world frame; walls and --profile points are in the processed frame.
Session -> processed is the stored live->processed fit, p' = R(yaw) p + t with x' = c x + s z + tx, z' = -s x + c z + tz
(RoomRigidFit / LevelRigid2D). --refine also applies the processed registration fit that follows it at Done.
Heights are mm relative to the processed floor in the grid, cm relative to the base level in the report.
"""
import json
import math
import sys
from collections import deque

SENTINEL = -32768
MIN_CELLS = 100  # 0.25 m2 at 5 cm
FIELDS = ("upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg",
          "rangeCm", "incidenceDeg", "firstTick", "lastTick")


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


def load_cells(level):
    """{(ix, iz): {field: value or None}} with absolute cell indices (origin added), plus the cell size in metres."""
    g = level.get("grid")
    if not g:
        raise SystemExit("no probe.level.grid in this scan (gridDropped=%s)" % level.get("gridDropped"))
    ox, oz = g["origin"]
    cols = {k: g[k] for k in ("ix", "iz") + FIELDS}
    cells = {}
    for i in range(g["cells"]):
        row = {k: (None if cols[k][i] == SENTINEL else cols[k][i]) for k in FIELDS}
        cells[(ox + cols["ix"][i], oz + cols["iz"][i])] = row
    return cells, float(level.get("cell", 0.05))


def scan_walls(raw):
    """Processed walls [(id, (ax, az), (bx, bz), curved)]; the id is the index among finite walls (LevelWall.id)."""
    out = []
    for w in raw.get("walls", []):
        m, dim = w.get("transform"), w.get("dimensions")
        if not m or not dim or not all(math.isfinite(v) for v in list(m) + list(dim)):
            continue
        ln = math.hypot(m[0], m[2])
        if ln <= 1e-6:
            continue
        dx, dz, half = m[0] / ln, m[2] / ln, dim[0] / 2
        out.append((len(out), (m[12] - dx * half, m[14] - dz * half), (m[12] + dx * half, m[14] + dz * half), "curve" in w))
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


# ---- report -------------------------------------------------------------------------------------------------------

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
    args, i = [], 0
    while i < len(argv):  # "--profile -1,2,3,4" would look like an option to argparse-style parsers; accept both forms
        if argv[i] == "--profile" and i + 1 < len(argv):
            args.append("--profile=" + argv[i + 1])
            i += 1
        else:
            args.append(argv[i])
        i += 1
    argv = args
    refine = "--refine" in argv
    profile_arg = next((a.split("=", 1)[1] for a in argv if a.startswith("--profile=")), None)
    paths = [a for a in argv if not a.startswith("--")]
    if len(paths) != 1:
        raise SystemExit("usage: replay.py <raw-scan.json> [--profile x1,z1,x2,z2] [--refine]")
    with open(paths[0], encoding="utf-8") as f:
        raw = json.load(f)
    raw = raw.get("result", raw) if "probe" not in raw and isinstance(raw.get("result"), dict) else raw
    level = get(raw, "probe", "level")
    if not level:
        raise SystemExit("no probe.level in this scan")
    print_registration(level)
    cells, cell = load_cells(level)
    xf = fit_from(get(level, "placement", "liveToProcessed"))
    note = "live->processed fit"
    if xf is None:
        xf, note = Xform(), "identity (no live->processed fit)"
    if refine and fit_from(get(level, "registration", "processed")) is not None and not get(level, "registration", "processed", "fitDegenerate"):
        xf, note = xf.then(fit_from(get(level, "registration", "processed"))), note + " + processed refinement"
    walls = scan_walls(raw)
    print("\n== 2. floor levels (frame: %s; %d cells, cell %.0f cm)" % (note, len(cells), cell * 100))
    print("processed walls: " + ", ".join("w%d len %.0f cm%s" % (w[0], math.hypot(w[2][0] - w[1][0], w[2][1] - w[1][1]) * 100, " curved" if w[3] else "") for w in walls))
    levels = find_levels(cells)
    if not levels:
        print("no floor level with >= %d cells" % MIN_CELLS)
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


if __name__ == "__main__":
    main(sys.argv[1:])
