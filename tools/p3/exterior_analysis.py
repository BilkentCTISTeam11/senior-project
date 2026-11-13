#!/usr/bin/env python3
"""P3-1c exterior capture probe: Mac analysis of a v3 multi-room run file.

Spec: docs/tasks/mobile/P3-1c-exterior-probe.md (§4.2 chain, §7 drift, §8 script, §9 tapes, §13 metrics).

Run from OUTSIDE the repository:
    python3 -I /path/to/tools/p3/exterior_analysis.py run.json --out ~/p3/report.json --baseline-m 7.5 ...

Rules (spec §2, §8.1):
- Python 3 standard library only.
- The run file is only read. It is never written or copied, and it must not live inside the git work tree.
- `--out` must resolve outside the git work tree.
- The report holds lengths, angles, residuals, counts and pass flags only: never per-point coordinates.

Conventions (match apps/mobile/modules/capabilities/ios):
- Rigid fits follow `RoomRigidFit` / `probeApplyFit`: x' = c x + s z + tx, y' = y + ty, z' = -s x + c z + tz
  (positive yaw rotates X toward -Z; the standard rotation about Y).
- Wall snapshot from a serialized column-major transform m: centre = (m[12], m[13], m[14]),
  yaw = atan2(-m[2], m[0]), normal (sin yaw, 0, cos yaw), direction along the wall (cos yaw, 0, -sin yaw).
- ProbePose yaw = atan2(h.x, -h.z) of the camera -Z axis. A camera rotated by fit-yaw a has pose yaw -a, so a link
  new -> old world has fit yaw = postStart.yaw - preRun.yaw (spec §4.2 Δyaw).
- Plane yawDegrees (phone, `probeExteriorNormalYaw`) = atan2(n.x, n.z): the same convention as wall yaw.
"""

import argparse
import json
import math
import os
import subprocess
import sys

# ---------------------------------------------------------------------------------------------------------------
# Constants (spec §8, §13)

FLOOR_CM = {1: 0.0, 2: 305.5, 3: 596.0, 4: 892.0}       # storey floors above the storey-1 floor (results §3b)
SIDE_STOREY = {"street": 1, "garden": 2}                  # storey that meets the ground on that side
TARGET_STOREY = {"s2": 2, "s3": 3, "s4": 4}
STAIR_NAMES = {"stairs"}                                  # excluded from every alignment fit
# Rooms whose "walls" are glazing or cantilevers, not the facade line (§8.3 outer-wall test). The probe's room names
# are salon, kitchen, bedroom, bathroom, corridor, stairs, balcony, storage, garden, other; the porch is expected
# under "garden" (garden entrance). Choice: exclude these names from outer walls / footprintFit / A1 / A2.
# The owner labels the glazed garden porch "entrance" (room chip); "garden" is kept for older runs.
PORCH_NAMES = {"entrance", "garden"}
NON_FACADE_NAMES = {"stairs", "balcony"} | PORCH_NAMES
# Outside spaces (balcony, porch) are not neighbours in the outer-wall test: a wall facing the porch is still a facade
# wall. Stairs are inside the house, so a wall facing the stair room is interior.
OUTSIDE_NAMES = {"balcony"} | PORCH_NAMES
MAX_FIT_RMS_CM = 25.0
NEAR_LABELS_POLYGON = ("gardenBoundary", "carPort", "pool")
FAR_LABELS = ("floorLine", "roofEdge")

SECTION_MISS_MAX_CM = 15.0
RAY_ANGLE_MIN_DEG = 10.0
STEP_BACK_MIN_M = 3.0
CORNER_MIN_ANGLE_DEG = 30.0
CORNER_REACH_M = 3.0
PATH_JUMP_M = 5.0
PER_10M_FLOOR_M = 10.0


# ---------------------------------------------------------------------------------------------------------------
# Small math helpers

def vsub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def vadd(a, b):
    return tuple(x + y for x, y in zip(a, b))


def vscale(a, k):
    return tuple(x * k for x in a)


def vdot(a, b):
    return sum(x * y for x, y in zip(a, b))


def vlen(a):
    return math.sqrt(vdot(a, a))


def hdist(a, b):
    """Horizontal (XZ) distance of two 3D points."""
    return math.hypot(a[0] - b[0], a[2] - b[2])


def xz(p):
    return (p[0], p[2])


def median(values):
    vals = sorted(v for v in values if v is not None and math.isfinite(v))
    if not vals:
        return None
    mid = len(vals) // 2
    return vals[mid] if len(vals) % 2 else (vals[mid - 1] + vals[mid]) / 2


def stats(values):
    vals = [v for v in values if v is not None and math.isfinite(v)]
    if not vals:
        return {"count": 0, "median": None, "max": None, "mean": None}
    return {"count": len(vals), "median": rnd(median(vals)), "max": rnd(max(vals)), "mean": rnd(sum(vals) / len(vals))}


def rnd(value, digits=2):
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and math.isfinite(value):
        return round(value, digits)
    return None


def wrap180(deg):
    deg = math.fmod(deg, 360.0)
    if deg > 180:
        deg -= 360
    elif deg <= -180:
        deg += 360
    return deg


def axis_angle_deg(a, b):
    """Angle between two horizontal directions modulo 180 (lines), in [0, 90]."""
    la, lb = math.hypot(*a), math.hypot(*b)
    if la < 1e-12 or lb < 1e-12:
        return None
    c = abs((a[0] * b[0] + a[1] * b[1]) / (la * lb))
    return math.degrees(math.acos(min(1.0, c)))


def solve(a, b):
    """Gaussian elimination with partial pivoting; returns None for a singular system."""
    n = len(b)
    m = [list(row) + [b[i]] for i, row in enumerate(a)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[piv][col]) < 1e-12:
            return None
        m[col], m[piv] = m[piv], m[col]
        for r in range(n):
            if r != col:
                f = m[r][col] / m[col][col]
                for k in range(col, n + 1):
                    m[r][k] -= f * m[col][k]
    return [m[i][n] / m[i][i] for i in range(n)]


def heading_angle(v):
    """Fit-convention angle of a horizontal (x, z) direction: (sin a, cos a) has angle a."""
    return math.atan2(v[0], v[1])


# ---------------------------------------------------------------------------------------------------------------
# Rigid transforms (RoomRigidFit convention)

class Rigid:
    """p' = Ry(yaw) p + t with x' = c x + s z, z' = -s x + c z (probeApplyFit)."""

    def __init__(self, yaw=0.0, tx=0.0, ty=0.0, tz=0.0):
        self.yaw, self.tx, self.ty, self.tz = yaw, tx, ty, tz

    def rotate(self, p):
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        return (c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2])

    def rotate2(self, v):
        r = self.rotate((v[0], 0.0, v[1]))
        return (r[0], r[2])

    def apply(self, p):
        r = self.rotate(p)
        return (r[0] + self.tx, r[1] + self.ty, r[2] + self.tz)

    def compose(self, other):
        """self ∘ other: first other, then self."""
        t = self.rotate((other.tx, other.ty, other.tz))
        return Rigid(self.yaw + other.yaw, t[0] + self.tx, t[1] + self.ty, t[2] + self.tz)

    def inverse(self):
        inv = Rigid(-self.yaw)
        t = inv.rotate((-self.tx, -self.ty, -self.tz))
        inv.tx, inv.ty, inv.tz = t
        return inv

    @property
    def yaw_degrees(self):
        return wrap180(math.degrees(self.yaw))

    def summary(self):
        """Yaw and translation magnitudes only (no coordinates)."""
        return {"yawDegrees": rnd(self.yaw_degrees, 3), "translationHorizontalCm": rnd(math.hypot(self.tx, self.tz) * 100),
                "translationVerticalCm": rnd(self.ty * 100)}


def rigid_from_fit_json(fit):
    t = fit.get("translationCm") or {}
    return Rigid(math.radians(fit["yawDegrees"]), t.get("x", 0) / 100.0, t.get("y", 0) / 100.0, t.get("z", 0) / 100.0)


def apply_fit(fit, walls):
    """Python twin of Swift probeApplyFitToWalls with a probeFitJSON fit (yawDegrees, translationCm)."""
    rigid = rigid_from_fit_json(fit)
    out = []
    for w in walls:
        moved = rigid.apply((w["x"], w["y"], w["z"]))
        item = dict(w)
        item.update({"x": moved[0], "y": moved[1], "z": moved[2], "yaw": w["yaw"] + rigid.yaw})
        out.append(item)
    return out


def transform_walls(rigid, walls):
    return apply_fit({"yawDegrees": math.degrees(rigid.yaw),
                      "translationCm": {"x": rigid.tx * 100, "y": rigid.ty * 100, "z": rigid.tz * 100}}, walls)


def fit_rigid(src, dst):
    """Least-squares src -> dst rigid fit (Swift fitRoomWalls). Returns (Rigid, rms m) or (None, None)."""
    n = len(src)
    if n < 2 or len(dst) != n:
        return None, None
    lx = sum(p[0] for p in src) / n
    lz = sum(p[2] for p in src) / n
    px = sum(p[0] for p in dst) / n
    pz = sum(p[2] for p in dst) / n
    dot = cross = 0.0
    for a, b in zip(src, dst):
        x, z = a[0] - lx, a[2] - lz
        u, v = b[0] - px, b[2] - pz
        dot += x * u + z * v
        cross += z * u - x * v
    if math.hypot(dot, cross) <= 1e-12:
        return None, None
    yaw = math.atan2(cross, dot)
    c, s = math.cos(yaw), math.sin(yaw)
    tx = px - c * lx - s * lz
    tz = pz + s * lx - c * lz
    ty = sum(b[1] - a[1] for a, b in zip(src, dst)) / n
    rigid = Rigid(yaw, tx, ty, tz)
    rms = math.sqrt(sum(vlen(vsub(rigid.apply(a), b)) ** 2 for a, b in zip(src, dst)) / n)
    return rigid, rms


# ---------------------------------------------------------------------------------------------------------------
# Run file readers

def walls_from_room(room):
    """Wall snapshots {x, y, z, yaw, width, height} from a serialized CapturedRoom (placementWalls)."""
    out = []
    for w in (room or {}).get("walls") or []:
        snap = element_snapshot(w)
        if snap:
            out.append(snap)
    return out


def doors_from_room(room):
    out = []
    for d in (room or {}).get("doors") or []:
        snap = element_snapshot(d)
        if snap:
            out.append(snap)
    return out


def element_snapshot(element):
    m = element.get("transform")
    dims = element.get("dimensions") or {}
    if not m or len(m) != 16 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in m):
        return None
    return {"x": m[12], "y": m[13], "z": m[14], "yaw": math.atan2(-m[2], m[0]),
            "width": float(dims.get("x", 0.0)), "height": float(dims.get("y", 0.0))}


def pose_values(pose):
    """(position, yawDegrees) of a pose JSON, or None."""
    if not isinstance(pose, dict):
        return None
    pos = pose.get("position")
    yaw = pose.get("yawDegrees")
    if not pos or len(pos) != 3 or yaw is None:
        return None
    return tuple(float(v) for v in pos), float(yaw)


def pose_problems(pose, name):
    if not isinstance(pose, dict) or pose_values(pose) is None:
        return [name + ".missing"]
    problems = []
    if pose.get("stale"):
        problems.append(name + ".stale")
    if pose.get("tracking") != "normal":
        problems.append(name + ".tracking")
    return problems


def segments_of(run):
    return list(((run.get("exterior") or {}).get("segments")) or [])


def active_segments(run):
    return [s for s in segments_of(run) if not s.get("refused")]


# ---------------------------------------------------------------------------------------------------------------
# §4.2 frame chain

def chain_link(pre, post, kind):
    """Link new world -> old world from the held-still pose pair. RoomPlan links zero |Δyaw| ≤ 1°."""
    problems = pose_problems(pre, "preRun") + pose_problems(post, "postRun" if kind == "segment" else "postStart")
    if problems:
        return {"broken": True, "reasons": problems}
    (p_pre, y_pre), (p_post, y_post) = pose_values(pre), pose_values(post)
    dyaw = wrap180(y_post - y_pre)
    if kind == "room" and abs(dyaw) <= 1.0:
        yaw, applied = 0.0, False
    else:
        yaw, applied = dyaw, True
    rot = Rigid(math.radians(yaw))
    r = rot.rotate(p_post)
    link = Rigid(rot.yaw, p_pre[0] - r[0], p_pre[1] - r[1], p_pre[2] - r[2])
    return {"broken": False, "rigid": link, "linkYawDegrees": dyaw, "yawApplied": applied}


def chain_events(run):
    """All room entries and all non-refused segments, in start order (spec §4.2)."""
    events = []
    for i, entry in enumerate(run.get("rooms") or []):
        metrics = entry.get("metrics") or {}
        frame = metrics.get("frame") or {}
        events.append({"kind": "room", "index": i, "t": metrics.get("startedAtSeconds"),
                       "pre": frame.get("preRun"), "post": frame.get("postStart"), "order": len(events)})
    for seg in active_segments(run):
        entry = seg.get("entry") or {}
        events.append({"kind": "segment", "index": seg.get("index"), "t": seg.get("startedAtSeconds"),
                       "pre": entry.get("preRun"), "post": entry.get("postRun"), "order": len(events)})
    events.sort(key=lambda e: (e["t"] if isinstance(e["t"], (int, float)) else float("inf"), e["order"]))
    return events


def build_chain(run):
    """Chains world_k -> session frame. Returns {'transforms': {(kind, index): Rigid|None}, 'events': [...]}."""
    events = chain_events(run)
    transforms = {}
    rows = []
    current = Rigid()
    broken_from = None
    for k, ev in enumerate(events):
        row = {"kind": ev["kind"], "index": ev["index"]}
        if k == 0:
            row.update({"chain": "ok", "link": "sessionFrame"})
            transforms[(ev["kind"], ev["index"])] = Rigid()
        elif broken_from is not None:
            row.update({"chain": "broken", "brokenAt": broken_from})
            transforms[(ev["kind"], ev["index"])] = None
        else:
            link = chain_link(ev["pre"], ev["post"], ev["kind"])
            if link["broken"]:
                broken_from = k
                row.update({"chain": "broken", "brokenAt": k, "reasons": link["reasons"]})
                transforms[(ev["kind"], ev["index"])] = None
            else:
                current = current.compose(link["rigid"])
                transforms[(ev["kind"], ev["index"])] = current
                row.update({"chain": "ok", "linkYawDegrees": rnd(link["linkYawDegrees"], 3),
                            "yawApplied": link["yawApplied"],
                            "linkShiftCm": rnd(math.hypot(link["rigid"].tx, link["rigid"].tz) * 100)})
        rows.append(row)
    return {"transforms": transforms, "events": rows, "broken": broken_from is not None,
            "brokenAtEvent": broken_from}


def chain_vs_hidden(run, chain):
    """Informational: chained origin shift vs the hidden referenceOriginTransform translation (spec §3 c).

    §3 found hidden_k - hidden_0 = -Σ(preRun - postStart) = -(origin_k - origin_0); the residual of that identity is
    reported per room in cm.
    """
    ref = None
    out = []
    for i, entry in enumerate(run.get("rooms") or []):
        m = ((((entry.get("metrics") or {}).get("frame") or {}).get("hiddenTransforms")) or {}).get(
            "referenceOriginTransform")
        rigid = chain["transforms"].get(("room", i))
        if not m or len(m) != 16 or rigid is None:
            continue
        hidden = (m[12], m[13], m[14])
        origin = (rigid.tx, rigid.ty, rigid.tz)
        if ref is None:
            ref = (hidden, origin)
            continue
        dh = vsub(hidden, ref[0])
        do = vsub(origin, ref[1])
        out.append(vlen(vadd(dh, do)) * 100)
    return stats(out)


# ---------------------------------------------------------------------------------------------------------------
# Taps in the analysis frame

def loop_segment(run):
    """The segment whose facade taps build the footprint (later segments only check against it):
    1. the segment holding a facadeCorner repeat whose original tap is in the same segment (the D2 loop repeat);
    2. else the first segment (start order) with >= 3 facade groups;
    3. else the segment with the most facade taps. None without facade taps.
    Repeat taps point at the NEAREST original of their label in the run (phone rule), not necessarily the first."""
    segs = sorted(active_segments(run), key=lambda s: (s.get("startedAtSeconds") or 0, s.get("index") or 0))

    def facade(seg):
        return [t for t in seg.get("taps") or [] if t.get("label") == "facadeCorner" and t.get("tracking") == "normal"]

    for seg in segs:
        ids = {t["id"] for t in facade(seg) if t.get("repeatOf") is None}
        if any(t.get("repeatOf") in ids for t in facade(seg)):
            return seg.get("index")
    for seg in segs:
        if len({t.get("group") for t in facade(seg) if t.get("repeatOf") is None}) >= 3:
            return seg.get("index")
    counts = [(len(facade(seg)), seg.get("index")) for seg in segs if facade(seg)]
    return max(counts, key=lambda c: c[0])[1] if counts else None


def place_taps(run, chain):
    """Normal-tracking taps of non-refused segments, placed in the session frame through the chain.

    If the loop segment (see loop_segment) cannot be placed (chain broken before it), it is used alone in its own
    world (frame "segment k"); this keeps footprintFit usable without the chain.
    """
    segs = active_segments(run)

    def placed(seg, rigid):
        out = []
        for tap in seg.get("taps") or []:
            if tap.get("tracking") != "normal":
                continue
            out.append(place_tap(tap, rigid, seg.get("index")))
        return out

    session = []
    for seg in segs:
        rigid = chain["transforms"].get(("segment", seg.get("index")))
        if rigid is not None:
            session.extend(placed(seg, rigid))
    loop = loop_segment(run)
    if loop is None or chain["transforms"].get(("segment", loop)) is not None:
        return session, "session"
    seg = next(s for s in segs if s.get("index") == loop)
    return placed(seg, Rigid()), "segment %s" % loop


def place_tap(tap, rigid, seg_index):
    def pt(value):
        return tuple(float(v) for v in value) if value and len(value) == 3 else None

    raw = pt(tap.get("point"))
    anchor = pt(tap.get("anchorPoint"))
    ray = tap.get("ray") or {}
    origin, direction = pt(ray.get("origin")), pt(ray.get("direction"))
    cam = pt((tap.get("camera") or {}).get("position"))
    item = {k: tap.get(k) for k in ("id", "label", "group", "side", "target", "cladding", "t", "repeatOf",
                                     "anchorShiftCm")}
    item["ext"] = seg_index
    item["local"] = anchor or raw            # segment world, primary (anchor first)
    item["localRaw"] = raw
    item["localCam"] = cam
    item["p"] = rigid.apply(anchor or raw) if (anchor or raw) else None
    item["raw"] = rigid.apply(raw) if raw else None
    item["cam"] = rigid.apply(cam) if cam else None
    item["origin"] = rigid.apply(origin) if origin else None
    item["dir"] = rigid.rotate(direction) if direction else None
    return item


def originals(taps, label):
    return [t for t in taps if t["label"] == label and t.get("repeatOf") is None]


def groups_of(taps, label):
    out = {}
    for t in originals(taps, label):
        out.setdefault(t["group"], []).append(t)
    for g in out.values():
        g.sort(key=lambda t: (t.get("t") or 0, t.get("id") or 0))
    return [out[k] for k in sorted(out)]


def first_attr(taps, key):
    for t in taps:
        if t.get(key):
            return t[key]
    return None


# ---------------------------------------------------------------------------------------------------------------
# §8.2 facade lines and footprint

def fit_line_xz(points, cameras=None):
    """Total-least-squares line in XZ. Direction runs from the first to the last point; the normal points toward the
    cameras (the owner stands outside), else it is left as the left-hand perpendicular."""
    n = len(points)
    if n < 2:
        return None
    cx = sum(p[0] for p in points) / n
    cz = sum(p[2] for p in points) / n
    sxx = sum((p[0] - cx) ** 2 for p in points)
    szz = sum((p[2] - cz) ** 2 for p in points)
    sxz = sum((p[0] - cx) * (p[2] - cz) for p in points)
    ang = 0.5 * math.atan2(2 * sxz, sxx - szz)
    d = (math.cos(ang), math.sin(ang))
    span = (points[-1][0] - points[0][0], points[-1][2] - points[0][2])
    if d[0] * span[0] + d[1] * span[1] < 0:
        d = (-d[0], -d[1])
    normal = (-d[1], d[0])
    cams = [c for c in (cameras or []) if c]
    if cams:
        mx = sum(c[0] for c in cams) / len(cams) - cx
        mz = sum(c[2] for c in cams) / len(cams) - cz
        if normal[0] * mx + normal[1] * mz < 0:
            normal = (-normal[0], -normal[1])
    residuals = [(p[0] - cx) * normal[0] + (p[2] - cz) * normal[1] for p in points]
    proj = [(p[0] - cx) * d[0] + (p[2] - cz) * d[1] for p in points]
    return {"p0": (cx, cz), "d": d, "n": normal, "rms": math.sqrt(sum(r * r for r in residuals) / n),
            "tapMin": min(proj), "tapMax": max(proj)}


def line_offset(line, p2):
    """Signed distance of an (x, z) point from the line along its outward normal."""
    return (p2[0] - line["p0"][0]) * line["n"][0] + (p2[1] - line["p0"][1]) * line["n"][1]


def line_along(line, p2):
    return (p2[0] - line["p0"][0]) * line["d"][0] + (p2[1] - line["p0"][1]) * line["d"][1]


def intersect_lines(a, b):
    cross = a["d"][0] * b["d"][1] - a["d"][1] * b["d"][0]
    angle = math.degrees(math.asin(min(1.0, abs(cross))))
    if abs(cross) < 1e-9:
        return None, angle
    dx, dz = b["p0"][0] - a["p0"][0], b["p0"][1] - a["p0"][1]
    s = (dx * b["d"][1] - dz * b["d"][0]) / cross
    return (a["p0"][0] + s * a["d"][0], a["p0"][1] + s * a["d"][1]), angle


def corner_ok(a, b, point, angle):
    if point is None or angle < CORNER_MIN_ANGLE_DEG:
        return False
    for line in (a, b):
        s = line_along(line, point)
        if s < line["tapMin"] - CORNER_REACH_M or s > line["tapMax"] + CORNER_REACH_M:
            return False
    return True


def build_footprint(groups):
    """groups: walking-ordered [{group, side, cladding, points [3D], cameras [3D]}] (≥ 2 base taps each).

    Corners are intersections of consecutive lines (closing last -> first when there are ≥ 3 lines). A corner is
    accepted when the lines cross at ≥ 30° within 3 m of both tap spans; otherwise the footprint is open there
    (choice: this is how a missing facade group shows up).
    """
    facades = []
    for g in groups:
        line = fit_line_xz(g["points"], g.get("cameras"))
        if line is None:
            continue
        line.update({"group": g["group"], "side": g.get("side"), "cladding": g.get("cladding"),
                     "taps": len(g["points"])})
        facades.append(line)
    n = len(facades)
    pairs = [(i, i + 1) for i in range(n - 1)] + ([(n - 1, 0)] if n >= 3 else [])
    corners = {}
    angles = []
    for i, j in pairs:
        point, angle = intersect_lines(facades[i], facades[j])
        if corner_ok(facades[i], facades[j], point, angle):
            corners[(i, j)] = point
            angles.append(angle)
    for i, f in enumerate(facades):
        before = corners.get((i - 1, i)) if i > 0 else corners.get((n - 1, 0)) if n >= 3 else None
        after = corners.get((i, i + 1)) if i < n - 1 else corners.get((n - 1, 0)) if n >= 3 else None
        f["cornerBefore"], f["cornerAfter"] = before, after
        f["length"] = math.hypot(after[0] - before[0], after[1] - before[1]) if before and after else None
        proj = [line_along(f, c) for c in (before, after) if c]
        f["smin"] = min([f["tapMin"]] + proj)
        f["smax"] = max([f["tapMax"]] + proj)
    closed = n >= 3 and len(corners) == len(pairs)
    polygon = [corners[(i, j)] for i, j in pairs] if closed else None
    polygon = [polygon[-1]] + polygon[:-1] if polygon else None   # vertex k = corner before facade k
    return {"facades": facades, "closed": closed, "polygon": polygon, "cornerAnglesDeg": angles,
            "perimeter": polygon_perimeter(polygon, True) if polygon else None,
            "area": polygon_area(polygon) if polygon else None}


def footprint_groups(taps, loop=None):
    """Facade groups of the loop segment only (later-segment facade taps are cross-segment checks)."""
    out = []
    taps = [t for t in taps if loop is None or t["ext"] == loop]
    for group in groups_of(taps, "facadeCorner"):
        points = [t["p"] for t in group if t["p"]]
        if len(points) < 2:
            continue
        out.append({"group": group[0]["group"], "side": first_attr(group, "side"),
                    "cladding": first_attr(group, "cladding"), "points": points,
                    "cameras": [t["cam"] for t in group if t["cam"]], "ids": [t["id"] for t in group]})
    return out


def ground_y(taps, loop=None):
    """Median y of the street and garden facade base taps of the loop segment; flank taps never enter groundY."""
    out = {}
    for side in ("street", "garden"):
        ys = [t["p"][1] for t in originals(taps, "facadeCorner") if t.get("side") == side and t["p"]
              and (loop is None or t["ext"] == loop)]
        out[side] = median(ys)
    return out


def footprint_report(fp):
    return {"closed": fp["closed"], "facadeCount": len(fp["facades"]),
            "perimeterCm": rnd(fp["perimeter"] * 100) if fp["perimeter"] else None,
            "areaM2": rnd(fp["area"]) if fp["area"] else None,
            "cornerAnglesDeg": [rnd(a) for a in fp["cornerAnglesDeg"]],
            "facades": [{"group": f["group"], "side": f["side"], "cladding": f["cladding"], "taps": f["taps"],
                         "straightnessRmsCm": rnd(f["rms"] * 100),
                         "lengthCm": rnd(f["length"] * 100) if f["length"] else None} for f in fp["facades"]]}


# ---------------------------------------------------------------------------------------------------------------
# Polygons (outlines, containment)

def polygon_perimeter(poly, closed):
    if not poly or len(poly) < 2:
        return 0.0
    edges = polygon_edges(poly, closed)
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in edges)


def polygon_edges(poly, closed):
    edges = [(poly[i], poly[i + 1]) for i in range(len(poly) - 1)]
    if closed and len(poly) >= 3:
        edges.append((poly[-1], poly[0]))
    return edges


def polygon_area(poly):
    s = 0.0
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        s += a[0] * b[1] - b[0] * a[1]
    return abs(s) / 2


def segments_cross(a, b, c, d):
    def orient(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    o1, o2, o3, o4 = orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)
    return o1 * o2 < 0 and o3 * o4 < 0


def self_intersects(poly):
    edges = polygon_edges(poly, True)
    for i in range(len(edges)):
        for j in range(i + 1, len(edges)):
            if j == i + 1 or (i == 0 and j == len(edges) - 1):
                continue
            if segments_cross(edges[i][0], edges[i][1], edges[j][0], edges[j][1]):
                return True
    return False


def point_in_polygon(p, poly):
    inside = False
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        if (a[1] > p[1]) != (b[1] > p[1]):
            x = a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            if x > p[0]:
                inside = not inside
    return inside


def distance_to_polygon(p, poly):
    best = float("inf")
    for a, b in polygon_edges(poly, True):
        ab = (b[0] - a[0], b[1] - a[1])
        L2 = ab[0] ** 2 + ab[1] ** 2
        u = 0.0 if L2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / L2))
        q = (a[0] + u * ab[0], a[1] + u * ab[1])
        best = min(best, math.hypot(p[0] - q[0], p[1] - q[1]))
    return best


def outline_report(group):
    pts = [t["p"] for t in group if t["p"]]
    poly = [xz(p) for p in pts]
    closed = len(poly) >= 3
    edges = polygon_edges(poly, closed)
    return {"group": group[0]["group"], "label": group[0]["label"], "taps": len(poly), "closed": closed,
            "edgesCm": [rnd(math.hypot(b[0] - a[0], b[1] - a[1]) * 100) for a, b in edges],
            "perimeterCm": rnd(polygon_perimeter(poly, closed) * 100),
            "areaM2": rnd(polygon_area(poly)) if closed else None,
            "selfIntersecting": self_intersects(poly) if closed else None,
            "_medianY": median([p[1] for p in pts])}


def garden_edges(taps, key):
    """Straight garden edges in walking order (group order, tap order, closing edge last), in metres."""
    edges = []
    for group in groups_of(taps, "gardenBoundary"):
        poly = [xz(t[key]) for t in group if t[key]]
        edges.extend(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in polygon_edges(poly, len(poly) >= 3))
    return edges


# ---------------------------------------------------------------------------------------------------------------
# §8.2 heights: section solve, triangulation, facadeRay

def section_solve(rays, line):
    """Line target (Kat hattı, Çatı kenarı): solve height h and offset e of a horizontal edge parallel to the facade.

    Each ray (origin, direction) is projected into the vertical section normal to the facade line: u = horizontal
    distance in front of the line (outward normal), v = height. The edge is the point (e, h) in that plane; it is the
    least-squares intersection of the projected 2D lines. Returns h (absolute y, m), e (m), sectionMissCm (RMS
    distance of (e, h) from the projected lines), the projected ray angle and the step-back distance difference.
    """
    lines2d = []
    us = []
    dirs = []
    for origin, direction in rays:
        u0 = line_offset(line, xz(origin))
        du = direction[0] * line["n"][0] + direction[2] * line["n"][1]
        dv = direction[1]
        norm = math.hypot(du, dv)
        if norm < 1e-9:
            continue
        a, b = -dv / norm, du / norm                 # unit normal of the projected line
        lines2d.append((a, b, a * u0 + b * origin[1]))
        us.append(u0)
        dirs.append((du / norm, dv / norm))
    result = {"rays": len(lines2d), "rejected": []}
    if len(lines2d) < 2:
        result["rejected"].append("tooFewRays")
        return result
    ata = [[sum(l[0] * l[0] for l in lines2d), sum(l[0] * l[1] for l in lines2d)],
           [sum(l[0] * l[1] for l in lines2d), sum(l[1] * l[1] for l in lines2d)]]
    atb = [sum(l[0] * l[2] for l in lines2d), sum(l[1] * l[2] for l in lines2d)]
    sol = solve(ata, atb)
    angle = max(math.degrees(math.acos(max(-1.0, min(1.0, p[0] * q[0] + p[1] * q[1]))))
                for i, p in enumerate(dirs) for q in dirs[i + 1:])
    result["angleDeg"] = angle
    result["distanceDiffM"] = max(us) - min(us)
    if sol is None:
        result["rejected"].append("parallel")
        return result
    e, h = sol
    miss = math.sqrt(sum((l[0] * e + l[1] * h - l[2]) ** 2 for l in lines2d) / len(lines2d))
    result.update({"h": h, "e": e, "sectionMissCm": miss * 100})
    if miss * 100 > SECTION_MISS_MAX_CM:
        result["rejected"].append("sectionMiss")
    if angle < RAY_ANGLE_MIN_DEG:
        result["rejected"].append("rayAngle")
    if result["distanceDiffM"] < STEP_BACK_MIN_M:
        result["rejected"].append("stepBack")
    return result


def triangulate(ray1, ray2):
    """Point target: midpoint of the shortest segment between two rays (H0). missCm = that segment's length."""
    (o1, d1), (o2, d2) = ray1, ray2
    w0 = vsub(o1, o2)
    a, b, c = vdot(d1, d1), vdot(d1, d2), vdot(d2, d2)
    d, e = vdot(d1, w0), vdot(d2, w0)
    den = a * c - b * b
    angle = math.degrees(math.acos(max(-1.0, min(1.0, b / math.sqrt(a * c)))))
    result = {"angleDeg": angle, "baselineM": vlen(vsub(o1, o2)), "rejected": []}
    if abs(den) < 1e-12:
        result["rejected"].append("parallel")
        return result
    s = (b * e - c * d) / den
    t = (a * e - b * d) / den
    p1, p2 = vadd(o1, vscale(d1, s)), vadd(o2, vscale(d2, t))
    result.update({"point": vscale(vadd(p1, p2), 0.5), "missCm": vlen(vsub(p1, p2)) * 100})
    if result["missCm"] > SECTION_MISS_MAX_CM:
        result["rejected"].append("miss")
    if angle < RAY_ANGLE_MIN_DEG:
        result["rejected"].append("rayAngle")
    if result["baselineM"] < STEP_BACK_MIN_M:
        result["rejected"].append("baseline")
    if s <= 0 or t <= 0:
        result["rejected"].append("behind")
    return result


def facade_ray(origin, direction, line):
    """Cross-check: the ray intersected with the vertical plane of the fitted facade line. Returns the 3D point."""
    du = direction[0] * line["n"][0] + direction[2] * line["n"][1]
    if abs(du) < 1e-9:
        return None
    t = -line_offset(line, xz(origin)) / du
    if t <= 0:
        return None
    return vadd(origin, vscale(direction, t))


def pick_facade(rays, facades, side):
    """The facade the rays look at: same side if any, the first ray's facadeRay hit within the span (±2 m), nearest."""
    pool = [f for f in facades if side and f["side"] == side] or facades
    origin, direction = rays[0]
    best, best_t = None, float("inf")
    for f in pool:
        hit = facade_ray(origin, direction, f)
        if hit is None:
            continue
        s = line_along(f, xz(hit))
        if f["smin"] - 2 <= s <= f["smax"] + 2:
            t = hdist(hit, origin)
            if t < best_t:
                best, best_t = f, t
    if best is None and pool:
        best = min(pool, key=lambda f: abs(line_offset(f, xz(origin))))
    return best


def heights(taps, facades, gy, tapes):
    """H0 (car port), H1 (floor lines per side), H2 (facadeRay vs solve), H3 (roof edge)."""
    out = {"floorLines": [], "roofEdges": [], "underside": [], "h2": []}
    steps = {"street": tapes.get("stepStreetCm"), "garden": tapes.get("stepGardenCm")}
    for label in FAR_LABELS:
        for group in groups_of(taps, label):
            rays = [(t["origin"], t["dir"]) for t in group if t["origin"] and t["dir"]]
            side = first_attr(group, "side")
            target = first_attr(group, "target")
            row = {"label": label, "group": group[0]["group"], "side": side, "target": target, "rays": len(rays)}
            if label == "floorLine" and target == "underside":
                if len(rays) < 2:
                    row["rejected"] = ["tooFewRays"]
                else:
                    tri = triangulate(rays[0], rays[1])
                    row.update({"missCm": rnd(tri.get("missCm")), "angleDeg": rnd(tri["angleDeg"]),
                                "baselineM": rnd(tri["baselineM"], 3), "rejected": tri["rejected"]})
                    if "point" in tri:
                        row["_y"] = tri["point"][1]
                out["underside"].append(row)
                continue
            if len(rays) < 2 or not facades:
                row["rejected"] = ["tooFewRays" if len(rays) < 2 else "noFacade"]
                (out["floorLines"] if label == "floorLine" else out["roofEdges"]).append(row)
                continue
            facade = pick_facade(rays, facades, side)
            side = side or facade["side"]
            sol = section_solve(rays, facade)
            row.update({"facadeGroup": facade["group"], "side": side, "rejected": sol["rejected"],
                        "sectionMissCm": rnd(sol.get("sectionMissCm")), "angleDeg": rnd(sol.get("angleDeg")),
                        "distanceDiffM": rnd(sol.get("distanceDiffM"), 3),
                        "edgeOffsetCm": rnd(sol["e"] * 100) if "e" in sol else None})
            base = gy.get(side)
            if "h" in sol and base is not None:
                row["heightCm"] = rnd((sol["h"] - base) * 100)
                ray_heights = [facade_ray(o, d, facade) for o, d in rays]
                ray_cm = [(p[1] - base) * 100 for p in ray_heights if p]
                if ray_cm and sol["h"] - base > 0:
                    diffs = [abs(v - (sol["h"] - base) * 100) / ((sol["h"] - base) * 100) * 100 for v in ray_cm]
                    out["h2"].append({"label": label, "group": row["group"], "facadeRayHeightCm": [rnd(v) for v in ray_cm],
                                      "diffPct": rnd(max(diffs)), "pass": max(diffs) <= 5.0})
            if label == "floorLine" and target in TARGET_STOREY and side in SIDE_STOREY:
                step = steps.get(side)
                if step is not None:
                    expected = FLOOR_CM[TARGET_STOREY[target]] - FLOOR_CM[SIDE_STOREY[side]] + step
                    row["expectedCm"] = rnd(expected)
                    if row.get("heightCm") is not None and not row["rejected"]:
                        err = row["heightCm"] - expected
                        row["errorCm"] = rnd(err)
                        row["pass"] = abs(err) <= 0.05 * expected
                else:
                    row["expectedCm"] = None
                    row["note"] = "groundStep tape missing"
            (out["floorLines"] if label == "floorLine" else out["roofEdges"]).append(row)
    # H0: underside above the car-port ground (car-port taps if any, else the street groundY).
    carport_ys = [t["p"][1] for t in originals(taps, "carPort") if t["p"]]
    ground = median(carport_ys) if carport_ys else gy.get("street")
    for row in out["underside"]:
        y = row.pop("_y", None)
        if y is not None and ground is not None:
            row["heightCm"] = rnd((y - ground) * 100)
            if tapes.get("carportCm") is not None and not row["rejected"]:
                err = row["heightCm"] - tapes["carportCm"]
                row["errorCm"] = rnd(err)
                row["pass"] = abs(err) <= max(0.05 * tapes["carportCm"], 10.0)
    return out


# ---------------------------------------------------------------------------------------------------------------
# Drift, baseline, path

def path_length(samples, t0, t1):
    """Horizontal path between two times from the 1 Hz samples, as the phone's probePathLength: steps between
    consecutive normal-tracking samples (with a camera); a step over 5 m * max(1, dt) is a tracking jump, counted and
    not added. Extra rule here: a step between samples of different (room, ext) worlds (an origin reset) is skipped,
    neither added nor counted. Returns (length m, jumps)."""
    lo, hi = min(t0, t1), max(t0, t1)
    rows = [s for s in samples if isinstance(s.get("t"), (int, float)) and lo <= s["t"] <= hi
            and s.get("tracking") == "normal" and s.get("cam")]
    rows.sort(key=lambda s: s["t"])
    total, jumps = 0.0, 0
    for a, b in zip(rows, rows[1:]):
        if (a.get("room"), a.get("ext")) != (b.get("room"), b.get("ext")):
            continue
        ca, cb = a["cam"], b["cam"]
        step = math.hypot(cb[0] - ca[0], cb[2] - ca[2])
        if step > PATH_JUMP_M * max(1.0, b["t"] - a["t"]):
            jumps += 1
        else:
            total += step
    return total, jumps


def per_10m(cm, path_m):
    """cm per 10 m of path. Choice: the path is floored at 10 m so very short paths are judged on the raw error."""
    if cm is None:
        return None
    return cm / max(path_m, PER_10M_FLOOR_M) * 10


def distance_pair(a, b, key):
    if a.get(key) and b.get(key):
        return vlen(vsub(a[key], b[key])) * 100
    return None


def drift_row(samples, a, b, cm, raw):
    path, jumps = path_length(samples, a["t"], b["t"])
    return {"cm": rnd(cm), "rawCm": rnd(raw), "pathM": rnd(path), "pathJumps": jumps,
            "cmPer10m": rnd(per_10m(cm, path)), "pass": cm is not None and per_10m(cm, path) <= 10.0}


def drift(run, taps, local_taps, fp, loop=None):
    """D1-D4. Repeat taps point at the nearest original of their label (phone rule), so pairs are chosen by segment
    and time, not by "first tap"."""
    samples = run.get("samples") or []
    out = {"d1": [], "d4": []}
    # D1: first and last checkpoint tap within each segment (same world, no chain needed).
    by_seg = {}
    for t in local_taps:
        if t["label"] == "checkpoint":
            by_seg.setdefault(t["ext"], []).append(t)
    for seg, items in sorted(by_seg.items()):
        items.sort(key=lambda t: t.get("t") or 0)
        if len(items) < 2:
            continue
        a, b = items[0], items[-1]
        row = {"segment": seg}
        row.update(drift_row(samples, a, b, distance_pair(a, b, "local"), distance_pair(a, b, "localRaw")))
        out["d1"].append(row)
    # D4: the run's first checkpoint tap vs every checkpoint tap in later segments, through the chain.
    checks = sorted([t for t in taps if t["label"] == "checkpoint"], key=lambda t: t.get("t") or 0)
    if checks:
        first = checks[0]
        for t in checks[1:]:
            if t["ext"] == first["ext"]:
                continue
            row = {"segment": t["ext"]}
            row.update(drift_row(samples, first, t, distance_pair(first, t, "p"), distance_pair(first, t, "raw")))
            out["d4"].append(row)
    # D2 / F2: the last facadeCorner repeat in the loop segment whose original is in that segment.
    out["d2"] = None
    loop_ids = {t["id"]: t for t in originals(taps, "facadeCorner") if t["ext"] == loop}
    repeats = sorted([t for t in taps if t["label"] == "facadeCorner" and t["ext"] == loop
                      and t.get("repeatOf") in loop_ids], key=lambda t: t.get("t") or 0)
    if repeats:
        rep = repeats[-1]
        orig = loop_ids[rep["repeatOf"]]
        cm = distance_pair(orig, rep, "p")
        row = drift_row(samples, orig, rep, cm, distance_pair(orig, rep, "raw"))
        if fp["perimeter"] and cm is not None:
            row["f2PctOfPerimeter"] = rnd(cm / (fp["perimeter"] * 100) * 100, 3)
            row["f2Pass"] = cm <= 0.01 * fp["perimeter"] * 100
        out["d2"] = row
    # D3: spread of the first baseline group's 0-mark tap and its repeats in the same segment.
    out["d3"] = None
    base_groups = groups_of(taps, "baseline")
    if base_groups:
        zero = base_groups[0][0]
        pts = [zero["p"]] + [t["p"] for t in taps if t.get("repeatOf") == zero["id"] and t["ext"] == zero["ext"]
                             and t["p"]]
        if len(pts) >= 3:
            mean = tuple(sum(p[i] for p in pts) / len(pts) for i in range(3))
            spread = median([vlen(vsub(p, mean)) * 100 for p in pts])
            out["d3"] = {"taps": len(pts), "spreadCm": rnd(spread), "pass": spread <= 3.0}
    out["anchorShiftCm"] = stats([t.get("anchorShiftCm") for t in local_taps])
    return out


def cross_segment_checks(taps, fp, loop, jambs_segment):
    """Later-segment facade and door taps, chain-mapped, against the loop segment's geometry (aggregates only):
    facadeCorner taps outside the loop segment -> distance to the nearest fitted facade line (span ±1 m preferred);
    sharedDoor taps outside the jamb segment -> distance to the nearest first-segment jamb."""
    out = {"facade": {}, "door": {}}
    for t in taps:
        if t["label"] != "facadeCorner" or t["ext"] == loop or not t["p"] or not fp["facades"]:
            continue
        spanning = [f for f in fp["facades"] if f["smin"] - 1 <= line_along(f, xz(t["p"])) <= f["smax"] + 1]
        dist = min(abs(line_offset(f, xz(t["p"]))) for f in spanning or fp["facades"]) * 100
        out["facade"].setdefault(t["ext"], []).append(dist)
    jambs = [t for t in originals(taps, "sharedDoor") if t["ext"] == jambs_segment and t["p"]][:2]
    for t in taps:
        if t["label"] != "sharedDoor" or t["ext"] == jambs_segment or not t["p"] or not jambs:
            continue
        out["door"].setdefault(t["ext"], []).append(min(vlen(vsub(t["p"], j["p"])) for j in jambs) * 100)
    return {kind: [dict(segment=seg, **stats(vals)) for seg, vals in sorted(rows.items())]
            for kind, rows in out.items()}


def baseline(taps, length_m):
    """F1: each Ölçü bandı group (0 mark, L mark, optional far-aim L); early = first group, late = last."""
    groups = groups_of(taps, "baseline")

    def read(group):
        if len(group) < 2:
            return None
        zero, mark = group[0], group[1]
        row = {"group": zero["group"], "segment": zero["ext"]}
        for key, name in (("p", "lengthM"), ("raw", "rawLengthM")):
            if zero[key] and mark[key]:
                row[name] = rnd(vlen(vsub(mark[key], zero[key])), 4)
        if len(group) >= 3 and group[2]["p"] and zero["p"]:
            row["farAimLengthM"] = rnd(vlen(vsub(group[2]["p"], zero["p"])), 4)
        near = [vlen(vsub(t["cam"], t["raw"])) for t in (zero, mark) if t["cam"] and t["raw"]]
        row["standoffMaxM"] = rnd(max(near), 3) if near else None
        row["standoffOk"] = bool(near) and max(near) <= 1.5
        if length_m is not None:
            tol = max(0.015 * length_m, 0.05)
            for name in ("lengthM", "rawLengthM", "farAimLengthM"):
                if row.get(name) is not None:
                    row[name.replace("LengthM", "ErrorCm").replace("lengthM", "errorCm")] = rnd(
                        (row[name] - length_m) * 100)
            row["toleranceCm"] = rnd(tol * 100)
            if row.get("lengthM") is not None:
                row["pass"] = abs(row["lengthM"] - length_m) <= tol
        return row

    early = read(groups[0]) if groups else None
    late = read(groups[-1]) if len(groups) >= 2 else None
    ok = None
    if length_m is not None:
        ok = bool(early and late and early.get("pass") and late.get("pass"))
    return {"early": early, "late": late, "pass": ok}


# ---------------------------------------------------------------------------------------------------------------
# Rooms: storeys, outer walls

def room_storeys(run, story_offset=None):
    """Owner storey per rooms[] index: StructureBuilder's story (via mergeMovement structureRoom), else the room's
    own story. Choice: owner storey = story + offset, offset = 1 - min(story) unless --story-offset is given."""
    structure = ((run.get("structure") or {}).get("result") or {}).get("rooms") or []
    rows = ((run.get("mergeMovement") or {}).get("rooms")) or []
    raw = {}
    for row in rows:
        k = row.get("structureRoom")
        if isinstance(k, int) and 0 <= k < len(structure) and isinstance(structure[k].get("story"), int):
            raw[row.get("room")] = structure[k]["story"]
    for i, entry in enumerate(run.get("rooms") or []):
        if i in raw:
            continue
        story = ((entry.get("metrics") or {}).get("story"))
        if story is None:
            story = (entry.get("room") or {}).get("story")
        if isinstance(story, int):
            raw[i] = story
    if not raw:
        return {}
    offset = story_offset if story_offset is not None else 1 - min(raw.values())
    return {i: s + offset for i, s in raw.items()}


def wall_frame(wall):
    """Normal (sin yaw, cos yaw) and along-wall direction (cos yaw, -sin yaw) in (x, z)."""
    return (math.sin(wall["yaw"]), math.cos(wall["yaw"])), (math.cos(wall["yaw"]), -math.sin(wall["yaw"]))


def outer_walls(rooms):
    """rooms: [{room, name, storey, walls}] in one frame. Orients every wall normal away from its own room's wall
    centroid (RoomPlan gives no sign), then keeps a wall as outer when that outward normal faces no other room's
    parallel wall within 1 m: a wall of another room ahead of it (-0.1 to 1 m along the normal), overlapping along the
    wall, at the same level (1.5 m), whose own outward normal points back (a partition seen from the other side).
    Walls of NON_FACADE_NAMES rooms are never returned; OUTSIDE_NAMES rooms are not neighbours."""
    oriented = []
    for room in rooms:
        walls = room["walls"]
        if not walls:
            continue
        cx = sum(w["x"] for w in walls) / len(walls)
        cz = sum(w["z"] for w in walls) / len(walls)
        for w in walls:
            n, d = wall_frame(w)
            if (w["x"] - cx) * n[0] + (w["z"] - cz) * n[1] < 0:
                n = (-n[0], -n[1])
            oriented.append({"room": room["room"], "name": room.get("name"), "storey": room.get("storey"),
                             "c": (w["x"], w["y"], w["z"]), "n": n, "d": d, "width": w["width"],
                             "height": w.get("height", 0.0)})
    out = []
    for w in oriented:
        if w["name"] in NON_FACADE_NAMES:
            continue
        facing = False
        for o in oriented:
            if o["room"] == w["room"] or o["name"] in OUTSIDE_NAMES or abs(o["c"][1] - w["c"][1]) > 1.5:
                continue
            if o["n"][0] * w["n"][0] + o["n"][1] * w["n"][1] > -0.5:
                continue
            if axis_angle_deg(o["d"], w["d"]) > 10:
                continue
            rel = (o["c"][0] - w["c"][0], o["c"][2] - w["c"][2])
            ahead = rel[0] * w["n"][0] + rel[1] * w["n"][1]
            lateral = abs(rel[0] * w["d"][0] + rel[1] * w["d"][1])
            if -0.1 < ahead <= 1.0 and lateral < (w["width"] + o["width"]) / 2:
                facing = True
                break
        if not facing:
            out.append(w)
    return out


def move_walls(rigid, walls):
    """Outer-wall records through a rigid transform."""
    out = []
    for w in walls:
        item = dict(w)
        item["c"] = rigid.apply(w["c"])
        item["n"] = rigid.rotate2(w["n"])
        item["d"] = rigid.rotate2(w["d"])
        out.append(item)
    return out


def endpoints(w):
    h = w["width"] / 2
    return [(w["c"][0] + w["d"][0] * h, w["c"][2] + w["d"][1] * h),
            (w["c"][0] - w["d"][0] * h, w["c"][2] - w["d"][1] * h)]


def side_accepts(side, storey):
    if side in SIDE_STOREY:
        return storey == SIDE_STOREY[side]
    return True     # flank (or unknown side): both storeys


# ---------------------------------------------------------------------------------------------------------------
# §8.3 structureAlignment

def room_records(run, storeys, porch_room=None):
    """Per room: walls in the room's own world, the signed StructureBuilder fit, name, storey.
    `porch_room` (rooms[] index, --porch-room) is treated as the porch ("entrance") whatever its phone name."""
    fits = {}
    for row in ((run.get("mergeMovement") or {}).get("rooms")) or []:
        if isinstance(row.get("room"), int) and row.get("fit"):
            fits[row["room"]] = row["fit"]
    out = []
    for i, entry in enumerate(run.get("rooms") or []):
        room = entry.get("room")
        if not room:
            continue
        name = "entrance" if i == porch_room else entry.get("name")
        out.append({"room": i, "name": name, "storey": storeys.get(i), "walls": walls_from_room(room),
                    "doors": doors_from_room(room), "fit": fits.get(i),
                    "floorY": (((entry.get("metrics") or {}).get("frame") or {}).get("floorY"))})
    return out


def structure_frame_rooms(records):
    """Rooms with a StructureBuilder fit, walls and doors moved into the structure frame."""
    out = []
    for r in records:
        if not r["fit"]:
            continue
        item = dict(r)
        item["walls"] = apply_fit(r["fit"], r["walls"])
        item["doors"] = apply_fit(r["fit"], r["doors"])
        if isinstance(r["floorY"], (int, float)):
            item["floorY"] = r["floorY"] + (r["fit"].get("translationCm") or {}).get("y", 0) / 100.0
        out.append(item)
    return out


def structure_alignment(records, chain):
    """G: session frame -> structure frame over non-stair rooms with fit rms ≤ 25 cm and an intact chain.

    Each wall centre is placed twice: by the chain (session frame) and by the room's StructureBuilder fit
    (structure frame). G is the rigid least-squares fit over all such pairs; per-room residuals and the per-room yaw of
    G (fitted room by room) feed gate S2.
    """
    pairs = []
    per_room = []
    excluded = []
    for r in records:
        rigid = chain["transforms"].get(("room", r["room"]))
        reason = None
        if r["name"] in STAIR_NAMES:
            reason = "stairs"
        elif not r["fit"]:
            reason = "noFit"
        elif (r["fit"].get("rmsCm") or 0) > MAX_FIT_RMS_CM:
            reason = "fitRms"
        elif rigid is None:
            reason = "chainBroken"
        elif not r["walls"]:
            reason = "noWalls"
        if reason:
            excluded.append({"room": r["room"], "reason": reason})
            continue
        src = [rigid.apply((w["x"], w["y"], w["z"])) for w in r["walls"]]
        dst = [(w["x"], w["y"], w["z"]) for w in apply_fit(r["fit"], r["walls"])]
        per_room.append((r["room"], src, dst))
        pairs.extend(zip(src, dst))
    if len(pairs) < 2:
        return {"ok": False, "reason": "tooFewWalls", "excluded": excluded}
    g, rms = fit_rigid([p[0] for p in pairs], [p[1] for p in pairs])
    if g is None:
        return {"ok": False, "reason": "degenerate", "excluded": excluded}
    rooms = []
    yaws = []
    for room, src, dst in per_room:
        res = math.sqrt(sum(vlen(vsub(g.apply(a), b)) ** 2 for a, b in zip(src, dst)) / len(src)) * 100
        g_room, _ = fit_rigid(src, dst)
        yaw = wrap180(math.degrees(g_room.yaw) - g.yaw_degrees) if g_room else None
        if yaw is not None:
            yaws.append(yaw)
        rooms.append({"room": room, "walls": len(src), "residualCm": rnd(res),
                      "yawVsGDegrees": rnd(yaw, 3) if yaw is not None else None})
    residuals = [r["residualCm"] for r in rooms]
    spread = (max(yaws) - min(yaws)) if yaws else None
    s2 = {"medianCm": rnd(median(residuals)), "maxCm": rnd(max(residuals)), "yawSpreadDeg": rnd(spread, 3)}
    s2["pass"] = (s2["medianCm"] <= 15 and s2["maxCm"] <= 30 and spread is not None and spread <= 1.0)
    return {"ok": True, "rigid": g, "G": g.summary(), "rmsCm": rnd(rms * 100), "rooms": rooms, "excluded": excluded,
            "s2": s2}


# ---------------------------------------------------------------------------------------------------------------
# §8.3 facade-group rejection, footprintFit, door, containment and gaps

def facade_wall_distance(facade, walls):
    best = None
    for w in walls:
        if not side_accepts(facade["side"], w["storey"]):
            continue
        if axis_angle_deg(w["d"], facade["d"]) > 20:
            continue
        s = line_along(facade, xz(w["c"]))
        if not (facade["smin"] - 1 <= s <= facade["smax"] + 1):
            continue
        dist = abs(line_offset(facade, xz(w["c"])))
        best = dist if best is None else min(best, dist)
    return best


def reject_groups(fp, walls_session):
    """Same-session path only: facade groups whose line lies > 1 m from every outer wall of the matching storey."""
    rejected = []
    for f in fp["facades"]:
        dist = facade_wall_distance(f, walls_session)
        if dist is not None and dist > 1.0:
            rejected.append({"group": f["group"], "side": f["side"], "distanceCm": rnd(dist * 100)})
    return rejected


def match_walls(facades, walls, rigid, t):
    matches = []
    for w in walls:
        c = rigid.apply(w["c"])
        n = rigid.rotate2(w["n"])
        best = None
        for f in facades:
            if not side_accepts(f["side"], w["storey"]):
                continue
            if n[0] * f["n"][0] + n[1] * f["n"][1] < math.cos(math.radians(20)):
                continue
            s = line_along(f, xz(c))
            if not (f["smin"] - 1 <= s <= f["smax"] + 1):
                continue
            r = abs(line_offset(f, xz(c)) + t)
            if best is None or r < best[0]:
                best = (r, f)
        if best:
            matches.append((w, best[1]))
    return matches


def footprint_fit(facades, walls, door_target=None, doors=None):
    """Rigid structure -> footprint fit of outer walls to the facade lines with one common thickness t.

    Residual per wall endpoint: N·(R e + τ - p0) + t (the RoomPlan wall is the interior face, t inside the line).
    Candidate yaws come from every wall normal / facade normal pair; each is refined by Gauss-Newton on (yaw, τx, τz, t)
    with re-matching. Near-equivalent solutions (the 2- or 4-fold symmetry of a rectangle) are resolved by the shared
    door: the one that puts a RoomPlan door nearest the Ortak kapı jamb midpoint (resolved when within 1 m).
    """
    if not facades or not walls:
        return {"ok": False, "reason": "noFacadesOrWalls"}
    cx = sum(f["p0"][0] for f in facades) / len(facades)
    cz = sum(f["p0"][1] for f in facades) / len(facades)
    wx = sum(w["c"][0] for w in walls) / len(walls)
    wz = sum(w["c"][2] for w in walls) / len(walls)
    seeds = []
    for f in facades:
        for w in walls:
            if side_accepts(f["side"], w["storey"]):
                yaw = heading_angle(f["n"]) - heading_angle(w["n"])
                if all(abs(wrap180(math.degrees(yaw - s))) > 5 for s in seeds):
                    seeds.append(yaw)
    solutions = []
    for yaw in seeds:
        rot = Rigid(yaw)
        r = rot.rotate((wx, 0, wz))
        sol = refine_fit(facades, walls, Rigid(yaw, cx - r[0], 0.0, cz - r[2]), 0.3)
        if sol and not any(abs(wrap180(math.degrees(sol["rigid"].yaw - o["rigid"].yaw))) < 1
                           and math.hypot(sol["rigid"].tx - o["rigid"].tx, sol["rigid"].tz - o["rigid"].tz) < 0.05
                           for o in solutions):
            solutions.append(sol)
    if not solutions:
        return {"ok": False, "reason": "noSolution"}
    most = max(s["matched"] for s in solutions)
    best_rms = min(s["rms"] for s in solutions if s["matched"] >= 0.6 * most)
    equivalent = [s for s in solutions if s["matched"] >= 0.6 * most and s["rms"] <= best_rms + 0.10]
    for s in equivalent:
        s["doorDistance"] = None
        if door_target and doors:
            s["doorDistance"] = min(math.hypot(s["rigid"].apply(d)[0] - door_target[0],
                                               s["rigid"].apply(d)[2] - door_target[1]) for d in doors)
    if door_target and doors:
        chosen = min(equivalent, key=lambda s: s["doorDistance"])
    else:
        chosen = min(equivalent, key=lambda s: s["rms"])
    distinct = {round(wrap180(math.degrees(s["rigid"].yaw)) / 5) for s in equivalent}
    return {"ok": True, "rigid": chosen["rigid"], "thickness": chosen["t"], "rms": chosen["rms"],
            "matched": chosen["matched"], "candidates": len(equivalent), "symmetric": len(distinct) > 1,
            "doorDistance": chosen["doorDistance"],
            "doorResolved": chosen["doorDistance"] is not None and chosen["doorDistance"] <= 1.0,
            "ambiguous": len(distinct) > 1 and not (chosen["doorDistance"] is not None and chosen["doorDistance"] <= 1.0)}


def refine_fit(facades, walls, rigid, t):
    yaw, tx, tz = rigid.yaw, rigid.tx, rigid.tz
    matches = []
    for _ in range(30):
        current = Rigid(yaw, tx, 0.0, tz)
        matches = match_walls(facades, walls, current, t)
        if len(matches) < 2:
            return None
        jtj = [[0.0] * 4 for _ in range(4)]
        jtr = [0.0] * 4
        c, s = math.cos(yaw), math.sin(yaw)
        for w, f in matches:
            for e in endpoints(w):
                px, pz = c * e[0] + s * e[1] + tx, -s * e[0] + c * e[1] + tz
                res = (px - f["p0"][0]) * f["n"][0] + (pz - f["p0"][1]) * f["n"][1] + t
                dyx, dyz = -s * e[0] + c * e[1], -c * e[0] - s * e[1]
                jac = [dyx * f["n"][0] + dyz * f["n"][1], f["n"][0], f["n"][1], 1.0]
                for i in range(4):
                    jtr[i] += jac[i] * res
                    for k in range(4):
                        jtj[i][k] += jac[i] * jac[k]
        for i in range(4):
            jtj[i][i] += 1e-6          # tiny damping: parallel-only matches leave a direction unobserved
        step = solve(jtj, [-v for v in jtr])
        if step is None:
            return None
        yaw, tx, tz, t = yaw + step[0], tx + step[1], tz + step[2], t + step[3]
        if max(abs(v) for v in step) < 1e-7:
            break
    final = Rigid(yaw, tx, 0.0, tz)
    matches = match_walls(facades, walls, final, t)
    if len(matches) < 2:
        return None
    res = []
    for w, f in matches:
        for e in endpoints(w):
            p = final.apply((e[0], 0.0, e[1]))
            res.append(line_offset(f, xz(p)) + t)
    return {"rigid": final, "t": t, "rms": math.sqrt(sum(r * r for r in res) / len(res)), "matched": len(matches)}


def door_rooms(rooms_struct):
    """Rooms whose doors can be the shared door: the porch ("entrance") when it has doors, else every non-stair room."""
    porch = [r for r in rooms_struct if r["name"] == "entrance" and r["doors"]]
    return porch or [r for r in rooms_struct if r["name"] not in STAIR_NAMES]


def door_alignment(fp, jambs, rooms_struct, initial, reveal_m):
    """structure -> footprint transform from the shared door alone.

    - yaw: the outward normal of the RoomPlan wall that holds the door onto the outward normal of the facade line
      nearest the jamb taps;
    - tangential position: the RoomPlan door centre onto the jamb midpoint;
    - normal position: the door plane `reveal` behind the jamb taps' outside face (taped reveal depth, §9.4);
    - vertical: the jamb taps' floor-line height onto the door room's floorY (door bottom when floorY is missing).
    `initial` (structure -> footprint) only picks which RoomPlan door is the shared one.
    """
    if len(jambs) < 2 or not fp["facades"] or initial is None:
        return {"ok": False, "reason": "noJambsOrInitial"}
    mid = tuple((jambs[0][i] + jambs[1][i]) / 2 for i in range(3))
    best = None
    for room in door_rooms(rooms_struct):
        for door in room["doors"]:
            p = initial.apply((door["x"], door["y"], door["z"]))
            dist = hdist(p, mid)
            if best is None or dist < best[0]:
                best = (dist, door, room)
    if best is None:
        return {"ok": False, "reason": "noRoomPlanDoor"}
    _, door, room = best
    walls = room["walls"]
    cx = sum(w["x"] for w in walls) / len(walls)
    cz = sum(w["z"] for w in walls) / len(walls)

    def wall_score(w):
        n, d = wall_frame(w)
        rel = (door["x"] - w["x"], door["z"] - w["z"])
        return abs(rel[0] * n[0] + rel[1] * n[1]) + max(0.0, abs(rel[0] * d[0] + rel[1] * d[1]) - w["width"] / 2)

    wall = min(walls, key=wall_score)
    n, _ = wall_frame(wall)
    if (wall["x"] - cx) * n[0] + (wall["z"] - cz) * n[1] < 0:
        n = (-n[0], -n[1])
    facade = min(fp["facades"], key=lambda f: abs(line_offset(f, xz(mid))))
    yaw = heading_angle(facade["n"]) - heading_angle(n)
    rot = Rigid(yaw)
    q = rot.rotate((door["x"], door["y"], door["z"]))
    target = (mid[0] - facade["n"][0] * reveal_m, mid[2] - facade["n"][1] * reveal_m)
    floor = room["floorY"] if isinstance(room.get("floorY"), (int, float)) else door["y"] - door["height"] / 2
    jamb_y = (jambs[0][1] + jambs[1][1]) / 2
    rigid = Rigid(yaw, target[0] - q[0], jamb_y - floor, target[1] - q[2])
    return {"ok": True, "rigid": rigid, "room": room["room"], "facadeGroup": facade["group"],
            "doorWidthCm": rnd(door["width"] * 100), "jambDistanceCm": rnd(hdist(jambs[0], jambs[1]) * 100),
            "revealCm": rnd(reveal_m * 100), "pickDistanceCm": rnd(best[0] * 100)}


def containment(fp, walls):
    """A1 per side: endpoints of the matching storey's outer walls inside the footprint grown by 0.3 m (≥ 95 %)."""
    if not fp["closed"]:
        return {"ok": False, "reason": "openFootprint"}
    out = {"ok": True}
    for side, storey in SIDE_STOREY.items():
        pts = [e for w in walls if w["storey"] == storey for e in endpoints(w)]
        if not pts:
            out[side] = {"endpoints": 0, "insidePct": None, "pass": None}
            continue
        inside = sum(1 for p in pts if point_in_polygon(p, fp["polygon"]) or distance_to_polygon(p, fp["polygon"]) <= 0.3)
        pct = inside / len(pts) * 100
        out[side] = {"storey": storey, "endpoints": len(pts), "insidePct": rnd(pct), "pass": pct >= 95}
    return out


def wall_gaps(fp, walls, thickness):
    """A2 per footprint edge: the matching storey's parallel outer walls behind the line, width-weighted gap.
    `thickness` None (structureAlignment path, no fitted t) uses the median edge gap as t (choice)."""
    edges = []
    for f in fp["facades"]:
        cands = []
        for w in walls:
            if not side_accepts(f["side"], w["storey"]) or axis_angle_deg(w["d"], f["d"]) > 10:
                continue
            s = line_along(f, xz(w["c"]))
            gap = -line_offset(f, xz(w["c"]))
            if f["smin"] - 0.5 <= s <= f["smax"] + 0.5 and -1.0 <= gap <= 1.5:
                cands.append((w, gap))
        if not cands:
            edges.append({"group": f["group"], "side": f["side"], "cladding": f["cladding"], "walls": 0,
                          "pass": False, "reason": "noWall"})
            continue
        weight = sum(max(w["width"], 0.01) for w, _ in cands)
        gap = sum(max(w["width"], 0.01) * g for w, g in cands) / weight
        parallel = max(axis_angle_deg(w["d"], f["d"]) for w, _ in cands)
        edges.append({"group": f["group"], "side": f["side"], "cladding": f["cladding"], "walls": len(cands),
                      "gapCm": gap * 100, "parallelDeg": parallel})
    gaps = [e["gapCm"] for e in edges if "gapCm" in e]
    t_cm = thickness * 100 if thickness is not None else median(gaps)
    ok = bool(gaps) and t_cm is not None and 15 <= t_cm <= 60 and all(e["walls"] for e in edges)
    for e in edges:
        if "gapCm" in e:
            e["pass"] = abs(e["gapCm"] - t_cm) <= 10 and e["parallelDeg"] <= 3
            ok = ok and e["pass"]
            e["gapCm"], e["parallelDeg"] = rnd(e["gapCm"]), rnd(e["parallelDeg"], 3)
    by_cladding = {}
    for e in edges:
        if e.get("gapCm") is not None:
            by_cladding.setdefault(e["cladding"] or "unknown", []).append(e["gapCm"])
    return {"thicknessCm": rnd(t_cm), "thicknessSource": "fitted" if thickness is not None else "medianGap",
            "edges": edges, "byCladdingMedianCm": {k: rnd(median(v)) for k, v in by_cladding.items()},
            "pass": ok}


def compare_rigids(a, b, walls):
    """A3: yaw difference and horizontal displacement at the outer-wall centroid between two transforms."""
    if a is None or b is None or not walls:
        return None
    c = tuple(sum(w["c"][i] for w in walls) / len(walls) for i in range(3))
    return {"yawDeg": rnd(abs(wrap180(math.degrees(a.yaw - b.yaw))), 3),
            "shiftCm": rnd(hdist(a.apply(c), b.apply(c)) * 100)}


# ---------------------------------------------------------------------------------------------------------------
# Session health (T1, T2, S1) and planes (F4)

def tracking_thermal(run, segs):
    intervals = ((run.get("session") or {}).get("notAvailableIntervals")) or []
    rows = []
    t1 = True
    t2 = True
    for seg in segs:
        tracking = seg.get("tracking") or {}
        total = sum(v for v in tracking.values() if isinstance(v, (int, float)))
        non_normal = sum(v for k, v in tracking.items() if k != "normal" and isinstance(v, (int, float)))
        pct = non_normal / total * 100 if total else None
        lo, hi = seg.get("startedAtSeconds"), seg.get("endedAtSeconds")
        long_na = [i for i in intervals if (i.get("seconds") or 0) >= 5 and isinstance(lo, (int, float))
                   and isinstance(i.get("start"), (int, float)) and lo <= i["start"] <= (hi if hi is not None else 1e18)]
        critical = (seg.get("thermalSeconds") or {}).get("critical", 0) > 0 or seg.get("endedBy") == "thermal"
        rows.append({"segment": seg.get("index"), "nonNormalPct": rnd(pct), "notAvailable5s": len(long_na),
                     "critical": critical})
        t1 = t1 and pct is not None and pct <= 10 and not long_na
        t2 = t2 and not critical
    return {"segments": rows, "t1Pass": t1 if segs else None, "t2Pass": t2 if segs else None}


def session_survives(run, segs, chain):
    gates = []
    for i, entry in enumerate(run.get("rooms") or []):
        gate = (entry.get("metrics") or {}).get("afterExteriorGate")
        if gate:
            gates.append({"room": i, "result": gate.get("result"), "roomPlanCode": gate.get("roomPlanCode")})
    frames = [seg.get("entry", {}).get("framesAdvancingAfterRun") for seg in segs]
    ok = all(g["result"] == "passed" for g in gates) and all(f is True for f in frames) and not chain["broken"]
    return {"afterExteriorGates": gates, "framesAdvancingAfterRun": frames, "chainBroken": chain["broken"],
            "pass": ok}


def plane_agreement(run, chain, fp, frame):
    """F4: per facade, the nearest vertical plane (centre within 1 m of the line, inside its span, normal within 20°):
    angle and offset; pass ≤ 3° / ≤ 10 cm on ≥ 2 facades."""
    planes = []
    for seg in active_segments(run):
        if frame == "session":
            rigid = chain["transforms"].get(("segment", seg.get("index")))
        else:
            rigid = Rigid() if frame == "segment %s" % seg.get("index") else None
        if rigid is None:
            continue
        for p in seg.get("planes") or []:
            if p.get("alignment") != "vertical" or p.get("yawDegrees") is None or not p.get("center"):
                continue
            yaw = math.radians(p["yawDegrees"]) + rigid.yaw
            planes.append((rigid.apply(tuple(p["center"])), (math.sin(yaw), math.cos(yaw))))
    rows = []
    for f in fp["facades"]:
        best = None
        for c, n in planes:
            angle = axis_angle_deg((n[1], -n[0]), f["d"])
            s = line_along(f, xz(c))
            off = abs(line_offset(f, xz(c)))
            if angle <= 20 and off <= 1.0 and f["smin"] - 0.5 <= s <= f["smax"] + 0.5:
                if best is None or off < best[1]:
                    best = (angle, off)
        if best:
            rows.append({"group": f["group"], "angleDeg": rnd(best[0]), "offsetCm": rnd(best[1] * 100),
                         "pass": best[0] <= 3 and best[1] <= 0.10})
    return {"facades": rows, "pass": sum(1 for r in rows if r["pass"]) >= 2}


# ---------------------------------------------------------------------------------------------------------------
# Full analysis

def analyze(run, tapes=None, story_offset=None, porch_room=None):
    tapes = tapes or {}
    chain = build_chain(run)
    segs = active_segments(run)
    taps, frame = place_taps(run, chain)
    local_taps = [place_tap(t, Rigid(), s.get("index")) for s in segs for t in s.get("taps") or []
                  if t.get("tracking") == "normal"]
    loop = loop_segment(run)
    fp = build_footprint(footprint_groups(taps, loop))
    gy = ground_y(taps, loop)
    report = {"tool": "exterior_analysis", "runVersion": run.get("version"), "frame": frame, "loopSegment": loop,
              "counts": {"rooms": len(run.get("rooms") or []), "segments": len(segments_of(run)),
                         "segmentsRun": len(segs),
                         "tapsByLabel": {}, "tapsExcludedTracking": sum(
                             1 for s in segs for t in s.get("taps") or [] if t.get("tracking") != "normal")}}
    for t in taps:
        report["counts"]["tapsByLabel"][t["label"]] = report["counts"]["tapsByLabel"].get(t["label"], 0) + 1
    report["chain"] = {"events": chain["events"], "broken": chain["broken"],
                       "chainVsHiddenCm": chain_vs_hidden(run, chain)}
    report["footprint"] = footprint_report(fp)
    report["groundStepCm"] = {"gardenMinusStreetCm": rnd((gy["garden"] - gy["street"]) * 100)
                              if gy["garden"] is not None and gy["street"] is not None else None}
    # Outlines (G1, G3) and terrace steps.
    outlines = [outline_report(g) for label in NEAR_LABELS_POLYGON for g in groups_of(taps, label)]
    gardens = [o for o in outlines if o["label"] == "gardenBoundary" and o["_medianY"] is not None]
    report["terraceStepsCm"] = [rnd((b["_medianY"] - a["_medianY"]) * 100) for a, b in zip(gardens, gardens[1:])]
    for o in outlines:
        o.pop("_medianY", None)
    report["outlines"] = outlines
    g3 = all(o["closed"] and (o["areaM2"] or 0) > 0 and not o["selfIntersecting"] for o in outlines) if outlines else None
    g1 = None
    if tapes.get("gardenCm"):
        edges, raw_edges = garden_edges(taps, "p"), garden_edges(taps, "raw")
        rows = []
        for i, tape in enumerate(tapes["gardenCm"]):
            if i >= len(edges):
                rows.append({"edge": i, "tapeCm": tape, "measuredCm": None, "pass": False})
                continue
            cm = edges[i] * 100
            rows.append({"edge": i, "tapeCm": tape, "measuredCm": rnd(cm),
                         "rawCm": rnd(raw_edges[i] * 100) if i < len(raw_edges) else None,
                         "pass": abs(cm - tape) <= max(0.03 * tape, 10.0)})
        g1 = {"edges": rows, "pass": all(r["pass"] for r in rows)}
    # G2 overhang.
    overhangs = []
    for t in originals(taps, "balconyOverhang"):
        if not t["p"] or not fp["facades"]:
            continue
        spanning = [f for f in fp["facades"] if f["smin"] <= line_along(f, xz(t["p"])) <= f["smax"]]
        f = min(spanning or fp["facades"], key=lambda f: abs(line_offset(f, xz(t["p"]))))
        overhangs.append(abs(line_offset(f, xz(t["p"]))) * 100)
    g2 = {"tapsCm": [rnd(v) for v in overhangs], "medianCm": rnd(median(overhangs))}
    if tapes.get("overhangCm") is not None and overhangs:
        g2["errorCm"] = rnd(median(overhangs) - tapes["overhangCm"])
        g2["pass"] = abs(median(overhangs) - tapes["overhangCm"]) <= 10
    report["overhang"] = g2
    report["heights"] = heights(taps, fp["facades"], gy, tapes)
    report["baseline"] = baseline(taps, tapes.get("baselineM"))
    report["drift"] = drift(run, taps, local_taps, fp, loop)
    report["planes"] = plane_agreement(run, chain, fp, frame)
    report["trackingThermal"] = tracking_thermal(run, segs)
    report["sessionSurvives"] = session_survives(run, segs, chain)
    # F1f optional facade tape against facade group 1.
    f1f = None
    if tapes.get("facadeCm") is not None and fp["facades"]:
        f = fp["facades"][0]
        length = f["length"] if f["length"] else f["tapMax"] - f["tapMin"]
        f1f = {"group": f["group"], "measuredCm": rnd(length * 100), "source": "corners" if f["length"] else "tapSpan",
               "pass": abs(length * 100 - tapes["facadeCm"]) <= max(0.02 * tapes["facadeCm"], 10)}
    # H4 slope check.
    h4 = None
    if gy["garden"] is not None and gy["street"] is not None and tapes.get("stepStreetCm") is not None \
            and tapes.get("stepGardenCm") is not None:
        measured = (gy["garden"] - gy["street"]) * 100
        expected = 305.5 + tapes["stepStreetCm"] - tapes["stepGardenCm"]
        h4 = {"measuredCm": rnd(measured), "expectedCm": rnd(expected), "errorCm": rnd(measured - expected),
              "pass": abs(measured - expected) <= 10}
    report["slope"] = h4

    # Alignment (§8.3).
    storeys = room_storeys(run, story_offset)
    records = room_records(run, storeys, porch_room)
    rooms_struct = structure_frame_rooms(records)
    walls_struct = outer_walls([r for r in rooms_struct])
    sa = structure_alignment(records, chain)
    # Door: the first segment (start order) holding Ortak kapı taps; later segments' jambs are checks only.
    door_segs = [t["ext"] for t in sorted(originals(taps, "sharedDoor"), key=lambda t: t.get("t") or 0) if t["p"]]
    jamb_seg = door_segs[0] if door_segs else None
    jambs = [t["p"] for t in originals(taps, "sharedDoor") if t["p"] and t["ext"] == jamb_seg][:2]
    report["crossSegment"] = cross_segment_checks(taps, fp, loop, jamb_seg)
    door_target = xz(tuple((jambs[0][i] + jambs[1][i]) / 2 for i in range(3))) if len(jambs) == 2 else None
    door_points = [(d["x"], d["y"], d["z"]) for r in door_rooms(rooms_struct) for d in r["doors"]]
    reveal = (tapes.get("revealCm") or 0.0) / 100.0

    # Separate-pass path: footprintFit on all groups (no rejection).
    ff = footprint_fit(fp["facades"], walls_struct, door_target, door_points)
    separate = {"footprintFit": fit_summary(ff)}
    if ff["ok"]:
        walls_fp = move_walls(ff["rigid"], walls_struct)
        separate["a1"] = containment(fp, walls_fp)
        separate["a2"] = wall_gaps(fp, walls_fp, ff["thickness"])
    report["separatePass"] = separate

    # Same-session path: structureAlignment, then facade-group rejection, then A1/A2 via G.
    same = {"structureAlignment": {k: v for k, v in sa.items() if k != "rigid"}}
    g_inv = None
    if sa["ok"] and frame == "session":
        g_inv = sa["rigid"].inverse()
        walls_session = move_walls(g_inv, walls_struct)
        rejected = reject_groups(fp, walls_session)
        keep = [g for g in footprint_groups(taps, loop) if g["group"] not in {r["group"] for r in rejected}]
        fp_same = build_footprint(keep)
        same["rejectedGroups"] = rejected
        same["footprint"] = footprint_report(fp_same)
        same["a1"] = containment(fp_same, walls_session)
        same["a2"] = wall_gaps(fp_same, walls_session, None)
        ff_same = footprint_fit(fp_same["facades"], walls_struct, door_target, door_points)
        same["footprintFit"] = fit_summary(ff_same)
    else:
        same["rejectedGroups"] = []
        same["note"] = "structureAlignment unavailable or footprint not in the session frame"
    report["sameSession"] = same

    initial = ff["rigid"] if ff["ok"] else g_inv
    da = door_alignment(fp, jambs, rooms_struct, initial, reveal)
    report["doorAlignment"] = {k: v for k, v in da.items() if k != "rigid"}
    if da["ok"]:
        report["doorAlignment"]["transform"] = da["rigid"].summary()
        if not tapes.get("revealCm"):
            report["doorAlignment"]["note"] = "reveal tape missing: 0 used"
    report["agreement"] = {
        "structureVsFootprint": compare_rigids(g_inv, ff.get("rigid"), walls_struct),
        "structureVsDoor": compare_rigids(g_inv, da.get("rigid"), walls_struct),
        "footprintVsDoor": compare_rigids(ff.get("rigid"), da.get("rigid"), walls_struct)}

    # §13 metrics table.
    h1_rows = [r for r in report["heights"]["floorLines"] if "pass" in r]
    h0_rows = [r for r in report["heights"]["underside"] if "pass" in r]
    d = report["drift"]
    f3 = [f["rms"] * 100 for f in fp["facades"]]
    metrics = {
        "F1": metric(report["baseline"]["pass"], early=(report["baseline"]["early"] or {}).get("errorCm"),
                     late=(report["baseline"]["late"] or {}).get("errorCm")),
        "F1f": metric(f1f["pass"] if f1f else None, value=f1f["measuredCm"] if f1f else None),
        "F2": metric((d["d2"] or {}).get("f2Pass"), value=(d["d2"] or {}).get("f2PctOfPerimeter")),
        "F3": metric(all(v <= 5 for v in f3) if f3 else None, value=rnd(max(f3)) if f3 else None),
        "F4": metric(report["planes"]["pass"] if report["planes"]["facades"] else None,
                     value=len(report["planes"]["facades"])),
        "G1": metric(g1["pass"] if g1 else None),
        "G2": metric(g2.get("pass"), value=g2.get("errorCm")),
        "G3": metric(g3),
        "H0": metric(all(r["pass"] for r in h0_rows) if h0_rows else None),
        "H1": metric(all(r["pass"] for r in h1_rows) if h1_rows else None, value=len(h1_rows)),
        "H2": metric(all(r["pass"] for r in report["heights"]["h2"]) if report["heights"]["h2"] else None, info=True),
        "H3": metric(None, info=True, value=[r.get("heightCm") for r in report["heights"]["roofEdges"]]),
        "H4": metric(h4["pass"] if h4 else None, value=h4["errorCm"] if h4 else None, info=True),
        "D1": metric(all(r["pass"] for r in d["d1"]) if d["d1"] else None,
                     value=max((r["cmPer10m"] for r in d["d1"]), default=None)),
        "D2": metric((d["d2"] or {}).get("pass"), value=(d["d2"] or {}).get("cmPer10m")),
        "D3": metric((d["d3"] or {}).get("pass"), value=(d["d3"] or {}).get("spreadCm")),
        "D4": metric(all(r["pass"] for r in d["d4"]) if d["d4"] else None,
                     value=max((r["cmPer10m"] for r in d["d4"]), default=None)),
        "T1": metric(report["trackingThermal"]["t1Pass"]),
        "T2": metric(report["trackingThermal"]["t2Pass"]),
        "S1": metric(report["sessionSurvives"]["pass"] if segs else None),
        "S2": metric(sa["s2"]["pass"] if sa["ok"] else None, value=sa["s2"]["medianCm"] if sa["ok"] else None),
        "A1 sameSession": metric(a1_pass(same.get("a1"))),
        "A2 sameSession": metric((same.get("a2") or {}).get("pass")),
        "A1 separatePass": metric(a1_pass(separate.get("a1"))),
        "A2 separatePass": metric((separate.get("a2") or {}).get("pass")),
        "A3": metric(None, info=True),
        "chainVsHidden": metric(None, info=True, value=report["chain"]["chainVsHiddenCm"]["max"]),
    }
    report["metrics"] = metrics
    return report


def a1_pass(a1):
    if not a1 or not a1.get("ok"):
        return None
    flags = [a1[s]["pass"] for s in SIDE_STOREY if a1.get(s) and a1[s]["pass"] is not None]
    return all(flags) if flags else None


def fit_summary(ff):
    if not ff.get("ok"):
        return {"ok": False, "reason": ff.get("reason")}
    out = {"ok": True, "transform": ff["rigid"].summary(), "thicknessCm": rnd(ff["thickness"] * 100),
           "rmsCm": rnd(ff["rms"] * 100), "matchedWalls": ff["matched"], "equivalentCandidates": ff["candidates"],
           "symmetric": ff["symmetric"], "ambiguous": ff["ambiguous"], "doorDistanceCm": rnd(ff["doorDistance"] * 100)
           if ff["doorDistance"] is not None else None, "doorResolved": ff["doorResolved"]}
    return out


def metric(passed, info=False, **values):
    row = {"pass": passed}
    if info:
        row["info"] = True
    row.update(values)
    return row


# ---------------------------------------------------------------------------------------------------------------
# CLI, paths

def repo_root_of(directory):
    try:
        out = subprocess.run(["git", "-C", directory, "rev-parse", "--show-toplevel"], capture_output=True, text=True,
                             timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    return os.path.realpath(out.stdout.strip())


def script_repo_root():
    """The repository holding this script: git first, else the nearest ancestor with a .git entry."""
    here = os.path.dirname(os.path.realpath(__file__))
    root = repo_root_of(here)
    if root:
        return root
    probe = here
    while True:
        if os.path.exists(os.path.join(probe, ".git")):
            return probe
        parent = os.path.dirname(probe)
        if parent == probe:
            return None
        probe = parent


def inside(path, root):
    if not root:
        return False
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def path_inside_repo(path):
    """True when `path` resolves inside a git work tree (checked from its nearest existing parent) or inside this
    script's own repository (fallback when git is unavailable)."""
    resolved = os.path.realpath(os.path.abspath(os.path.expanduser(path)))
    parent = os.path.dirname(resolved)
    while parent and not os.path.isdir(parent):
        nxt = os.path.dirname(parent)
        if nxt == parent:
            break
        parent = nxt
    if inside(resolved, repo_root_of(parent) if os.path.isdir(parent) else None):
        return True
    return inside(resolved, script_repo_root())


def parse_cm_list(text):
    return [float(v) for v in text.split(",") if v.strip()]


def load_tapes(args):
    tapes = {}
    if args.tapes:
        with open(args.tapes, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        for key in ("baselineM", "facadeCm", "overhangCm", "revealCm", "stepStreetCm", "stepGardenCm", "carportCm"):
            if isinstance(data.get(key), (int, float)):
                tapes[key] = float(data[key])
        if isinstance(data.get("gardenCm"), list):
            tapes["gardenCm"] = [float(v) for v in data["gardenCm"]]
    for key, attr in (("baselineM", "baseline_m"), ("facadeCm", "facade_cm"), ("overhangCm", "overhang_cm"),
                      ("revealCm", "reveal_cm"), ("stepStreetCm", "step_street_cm"),
                      ("stepGardenCm", "step_garden_cm"), ("carportCm", "carport_cm")):
        if getattr(args, attr) is not None:
            tapes[key] = getattr(args, attr)
    if args.garden_cm:
        tapes["gardenCm"] = parse_cm_list(args.garden_cm)
    return tapes


def text_table(report):
    lines = ["%-16s %-6s %s" % ("metric", "pass", "value")]
    for name, row in report["metrics"].items():
        flag = {True: "yes", False: "NO", None: "-"}[row["pass"]]
        if row.get("info"):
            flag += "*"
        value = {k: v for k, v in row.items() if k not in ("pass", "info")}
        lines.append("%-16s %-6s %s" % (name, flag, json.dumps(value) if value else ""))
    lines.append("(* informational; - not computable from this run or tapes)")
    lines.append("frame: %s, chain broken: %s, footprint closed: %s" % (
        report["frame"], report["chain"]["broken"], report["footprint"]["closed"]))
    return "\n".join(lines)


def build_parser():
    p = argparse.ArgumentParser(
        description="P3-1c exterior probe analysis (spec docs/tasks/mobile/P3-1c-exterior-probe.md §8). Reads a v3 "
                    "run file from outside the repository; prints a metrics table; --out writes the JSON report "
                    "(outside the git work tree only). Never prints per-point coordinates.")
    p.add_argument("run", help="v3 run JSON (outside the repository; only read)")
    p.add_argument("--out", help="JSON report path; must resolve outside the git work tree")
    p.add_argument("--baseline-m", type=float, help="ground baseline tape length L in metres (F1)")
    p.add_argument("--facade-cm", type=float, help="optional facade tape, group 1 (F1f)")
    p.add_argument("--overhang-cm", type=float, help="balcony overhang tape (G2)")
    p.add_argument("--garden-cm", help="garden edge tapes in walking order, comma separated (G1)")
    p.add_argument("--reveal-cm", type=float, help="garden-entrance reveal depth (door alignment)")
    p.add_argument("--step-street-cm", type=float, help="car-port ground to storey-1 floor (H1, H4)")
    p.add_argument("--step-garden-cm", type=float, help="garden ground to storey-2 floor (H1, H4)")
    p.add_argument("--carport-cm", type=float, help="car-port clear height under the balcony (H0)")
    p.add_argument("--tapes", help="JSON file (outside the repository) with the tape values; CLI options win")
    p.add_argument("--porch-room", type=int, help="rooms[] index of the glazed porch (treated as \"entrance\")")
    p.add_argument("--story-offset", type=int, help="owner storey = RoomPlan story + offset (default 1 - min story)")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    for name, path in (("run file", args.run), ("tapes file", args.tapes)):
        if path and path_inside_repo(path):
            print("refused: the %s must live outside the git work tree" % name, file=sys.stderr)
            return 2
    if args.out and path_inside_repo(args.out):
        print("refused: --out must resolve outside the git work tree", file=sys.stderr)
        return 2
    with open(args.run, "r", encoding="utf-8") as fh:
        run = json.load(fh)
    if run.get("version") != 3:
        print("warning: run version %s (expected 3)" % run.get("version"), file=sys.stderr)
    report = analyze(run, load_tapes(args), args.story_offset, args.porch_room)
    print(text_table(report))
    if args.out:
        out = os.path.realpath(os.path.abspath(os.path.expanduser(args.out)))
        with open(out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2, sort_keys=True)
        print("report written (%d metrics)" % len(report["metrics"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
