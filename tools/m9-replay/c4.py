"""M9-1d C4 (false mirror / chandelier / air-conditioner marks): a port of the rules in `RoomDetectorMath.swift` (`detectorC4Verdict`,
`detectorC4MirrorRules`, `detectorC4CeilingMerge`, the L4 repetition pass) and the offline evaluation of a raw scan (stdlib only).

The Swift maths is the contract. The golden fixtures in `apps/mobile/modules/capabilities/tests/c4-fixtures/*.json` are loaded by both
`RoomC4Tests.swift` and `test_replay.py`, so the two ports cannot drift apart silently.

Every gate is `pass`, `fail` (the rule would reject or demote) or `undecidable`. A raw scan from before C4 has no `clusters[].c4` counters:
the ROI shares of M1 and the ceiling gap need them, so those gates are undecidable there (the observation rows are a 1-in-8 frame sample and
carry no ROI samples); the rest runs in the LIVE frame from `liveWalls` and the final `liveObjects`, and A2 / the L3 depth point come from
the matched `depthTracks` row.
"""
from __future__ import annotations

import json
import math
import uuid
from pathlib import Path

FAN_KEY, TRACK_KEY = 'climate.ceiling_fan', 'lighting.track'
# Rev 2.5: the fan (L5 twin rule) and the track light (L6 only) join the C4 keys; neither is a LIGHT_KEYS member, so L1-L4 / the L2 merge gate never apply to them.
C4_KEYS = {'decor.mirror', 'climate.air_conditioner', 'lighting.chandelier', 'lighting.spotlight', 'lighting.ceiling', FAN_KEY, TRACK_KEY}
LIGHT_KEYS = {'lighting.chandelier', 'lighting.spotlight', 'lighting.ceiling'}
SIZE_CLASSES = {'vacuum_cleaner', 'robot_vacuum'}  # rev 2.5 L7: floor classes (by cls, not the whole `appliances` key) with a size sanity verdict
FLAT_KEYS = {'textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track'}  # `detectorFlatKeys`
# Recorded only, never demote (rev 2.3): a flush chandelier stays a chandelier, L4 is logged until relabel is applied, an unlocated light is no evidence.
INFORMATIONAL = {'flushReading', 'loneSpot', 'unlocated'}
MIRROR_KEY = 'decor.mirror'
REFLECTION_KEY = 'decor.wall_art'
AC_KEY = 'climate.air_conditioner'
MIN_OBS, MIN_VIEWS, MIN_ROI = 3, 2, 10
BEHIND_SHARE, IMAGE_SHARE = 0.3, 0.5
FRONT_SHARE, FRONT_M, MIN_NEAR = 0.5, 0.2, 10
STORAGE_GROW, STORAGE_DEPTH = 0.05, 0.15
STORAGE_CATEGORIES = {'storage', 'refrigerator', 'oven'}
SCREEN_IOU, SCREEN_PLANE = 0.3, 0.3
# Rev 2.4 (M3): the TV may stand up to SCREEN_WALL_M in front of the wall plane (console, RoomPlan wall offset; a test-scan TV: 0.305 m) and a mirror-class
# cluster within SCREEN_MARGIN of the TV rectangle (touching or overlapping included) is the screen's frame or reflection. [1-scan] placeholders.
SCREEN_WALL_M, SCREEN_MARGIN = 0.5, 0.15
PAINTING_TWIN_IOU = 0.5  # rev 2.4 (A3): a painting frame with this IoU against a C4-rejected mirror is its twin, no glass of its own
MIRROR_GAP = 0.5
FLUSH_GAP, SPOT_SIZE, GAP_MIN_OBS = 0.25, 0.35, 3
NEAR_WALL, FIXTURE_REACH, FIXTURE_TOP = 0.5, 1.2, 0.35
CHANDELIER_MIN_N, TOO_LOW_BELOW_CEILING, PLANT_REACH = 5, 1.6, 0.6
MERGE_MEET, MERGE_ANGLE, MERGE_APART, MERGE_ABOVE_FLOOR = 0.35, 15.0, 0.6, 1.2
AC_MIN_N, AC_MIN_VIEWS, AC_SPREAD, AC_MOUNT = 5, 3, 20.0, 1.6
AC_RESIDUAL_BASE, AC_RESIDUAL_SHARE = 0.15, 0.05
# Rev 2.5 [1-scan] placeholders: L5 (a chandelier and a fan that overlap are one object; the chandelier stays unless the fan has FAN_DOMINANCE x its observations),
# L6 (a located light whose depth point is this far outside a closed footprint is a reflection), L7 (a vacuum taller than VACUUM_MAX_HEIGHT or a robot wider than ROBOT_MAX_WIDTH).
TWIN_IOU, TWIN_CENTRE, FAN_DOMINANCE, PLANT_CONFLICT_REACH = 0.5, 0.4, 2, 0.8
REFLECTION_MARGIN, FOOTPRINT_MIN_WALLS = 0.05, 3
VACUUM_MAX_HEIGHT, ROBOT_MAX_WIDTH = 1.4, 0.6
# Rev 2.6 (L8, confusable pairs; Swift `DetectorC4.alt*`): the second-choice class of a detection / cluster. YOLOX scores are objectness x class score and the second-class score is
# uncalibrated, so the decisions use RATIOS and the observation share; ALT_FLOOR and ALT_MIN_RATIO are PROVISIONAL until second-class scores are measured on device scans.
ALT_MIN_RATIO, ALT_FLOOR, ALT_SHARE, ALT_DEFAULT_RATIO, ALT_MAX_CLASSES = 0.5, 0.2, 0.4, 0.85, 6
HOOD_COOK_REACH, HOOD_MOUNT = 1.2, 1.6
OVERLAP_GROW, OVERLAP_EDGE = 0.05, 0.15  # `detectorRoomPlanOverlap` (A1c) margins, used for the television overlap
COOKING_CATEGORIES = {'stove', 'oven'}
CONFUSABLE_PAIRS = [('mirror', 'television'), ('mirror', 'painting_frame'), ('television', 'tv_unit'), ('air_conditioner', 'range_hood'), ('chandelier', 'ceiling_fan'),
                    ('chandelier', 'pendant_light'), ('vacuum_cleaner', 'potted_plant'), ('cushion', 'rug'), ('spotlight', 'track_light'), ('radiator', 'heater'), ('sink', 'bathtub')]
KEY_LIMITS = {'decor.mirror': 2, 'lighting.chandelier': 3, 'climate.air_conditioner': 2}
DEFAULT_MIN_SIZE = (0.10, 0.10)
MIN_SIZES = {'textiles.curtain': (0.3, 0.5), 'decor.plant': (0.15, 0.2), 'lighting.ceiling': (0.05, 0.05),
             'lighting.spotlight': (0.05, 0.05), 'lighting.track': (0.05, 0.05)}
FIXTURES = Path(__file__).resolve().parents[2] / 'apps/mobile/modules/capabilities/tests/c4-fixtures'


# ---------------------------------------------------------------- small maths

def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def add(a, b):
    return tuple(x + y for x, y in zip(a, b))


def scale(a, k):
    return tuple(x * k for x in a)


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def length(a):
    return math.sqrt(dot(a, a))


def unit(a):
    n = length(a)
    return scale(a, 1 / n)


def dist(a, b):
    return length(sub(a, b))


def angle_deg(a, b):
    return math.degrees(math.acos(min(1.0, max(-1.0, dot(a, b)))))


def median(values):
    if not values:
        return None
    s = sorted(values)
    return (s[(len(s) - 1) // 2] + s[len(s) // 2]) / 2


class Wall:
    def __init__(self, ident, x, y, z, yaw, width, height):
        self.id, self.centre, self.yaw, self.width, self.height = ident, (x, y, z), yaw, width, height
        self.normal = (math.sin(yaw), 0.0, math.cos(yaw))
        self.axis = (self.normal[2], 0.0, -self.normal[0])  # = (cos, 0, -sin): the wall-local x axis

    @property
    def top(self):
        return self.centre[1] + self.height / 2

    def local(self, p):
        d = sub(p, self.centre)
        return (dot(d, self.axis), p[1] - self.centre[1])

    def point(self, p):
        """`placementWallPoint`: the nearest point of the wall rectangle."""
        d = sub(p, self.centre)
        along = min(self.width / 2, max(-self.width / 2, dot(d, self.axis)))
        up = min(self.height / 2, max(-self.height / 2, p[1] - self.centre[1]))
        return add(add(self.centre, scale(self.axis, along)), (0.0, up, 0.0))

    def distance_xz(self, p):
        """`detectorC4WallDistanceXZ`: horizontal distance to the centre line."""
        c = (self.centre[0], self.centre[2])
        axis = (self.axis[0], self.axis[2])
        d = (p[0] - c[0], p[2] - c[1])
        along = min(self.width / 2, max(-self.width / 2, d[0] * axis[0] + d[1] * axis[1]))
        return math.hypot(d[0] - axis[0] * along, d[1] - axis[1] * along)

    def finite(self):
        return all(math.isfinite(v) for v in (*self.centre, self.yaw, self.width, self.height)) and self.width > 0 and self.height > 0


class Opening:
    def __init__(self, ident, parent, x, y, z, yaw, width, height):
        self.id, self.parent, self.centre, self.yaw, self.width, self.height = ident, parent, (x, y, z), yaw, width, height


def yaw_difference(a, b):
    d = abs(math.remainder(a - b, math.pi))
    return min(d, math.pi - d)


def in_opening(local, wall: Wall, openings, margin=0.10):
    """`detectorInOpening`."""
    for o in openings:
        if o.parent:
            if o.parent.upper() != wall.id.upper():
                continue
        else:
            if yaw_difference(o.yaw, wall.yaw) > math.pi / 12 or abs(dot(sub(o.centre, wall.centre), wall.normal)) > 0.3:
                continue
        at = wall.local(o.centre)
        if abs(at[0] - local[0]) <= o.width / 2 + margin and abs(at[1] - local[1]) <= o.height / 2 + margin:
            return True
    return False


class Obj:
    """A RoomPlan box: `axes` are the columns of the rotation, `size` the full extents."""

    def __init__(self, ident, category, pos, axes, size):
        self.id, self.category, self.pos, self.axes, self.size = ident, category, pos, axes, size

    @classmethod
    def from_center_yaw(cls, ident, category, center, size, yaw):
        c, s = math.cos(yaw), math.sin(yaw)
        return cls(ident, category, tuple(center), ((c, 0.0, -s), (0.0, 1.0, 0.0), (s, 0.0, c)), tuple(size))

    @classmethod
    def from_scan(cls, o):
        t = o['transform']
        d = o['dimensions']
        size = tuple(d) if isinstance(d, list) else (d['x'], d['y'], d['z'])
        return cls(o.get('id') or o.get('identifier', ''), o.get('category', ''), (t[12], t[13], t[14]),
                   ((t[0], t[1], t[2]), (t[4], t[5], t[6]), (t[8], t[9], t[10])), tuple(float(v) for v in size))

    def local(self, p):
        d = sub(p, self.pos)
        return tuple(dot(d, a) for a in self.axes)

    def local_dir(self, v):
        return tuple(dot(v, a) for a in self.axes)

    def corners(self):
        out = []
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    off = (sx * self.size[0] / 2, sy * self.size[1] / 2, sz * self.size[2] / 2)
                    out.append(add(self.pos, add(add(scale(self.axes[0], off[0]), scale(self.axes[1], off[1])), scale(self.axes[2], off[2]))))
        return out

    def usable(self):
        return all(math.isfinite(v) and v > 0 for v in self.size)


class Ctx:
    def __init__(self, floor, ceiling, walls, openings=(), objects=(), enabled=False, counters=True):
        self.floor, self.ceiling, self.walls, self.openings, self.objects = floor, ceiling, list(walls), list(openings), list(objects)
        self.enabled = enabled
        #  False: the scan has no `clusters[].c4`, so a missing ceiling gap is a gap in the log, not in the room (no `unlocated`).
        self.counters = counters


def nearest_wall(p, ctx: Ctx):
    best = None
    for w in ctx.walls:
        if not w.finite():
            continue
        d = w.distance_xz(p)
        if best is None or d < best[0]:
            best = (d, w.top)
    return best if best else (math.inf, ctx.ceiling)


def wall_edges(ctx: Ctx):
    """`detectorC4Footprint`: the wall centre lines of the usable walls when >= FOOTPRINT_MIN_WALLS of them close a room (the floor polygon is not in a raw scan; the
    device uses it when it has one), else None: one wall or an open pair is no footprint."""
    usable = [w for w in ctx.walls if w.finite()]
    if len(usable) < FOOTPRINT_MIN_WALLS:
        return None
    edges = []
    for w in usable:
        c, a = (w.centre[0], w.centre[2]), (w.axis[0] * w.width / 2, w.axis[2] * w.width / 2)
        edges.append(((c[0] - a[0], c[1] - a[1]), (c[0] + a[0], c[1] + a[1])))
    return edges


def polygon_contains(point, edges) -> bool:
    inside = False
    for a, b in edges:
        if (a[1] > point[1]) != (b[1] > point[1]) and point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]:
            inside = not inside
    return inside


def polygon_edge_distance(point, edges) -> float:
    best = math.inf
    for a, b in edges:
        d = (b[0] - a[0], b[1] - a[1])
        sq = d[0] * d[0] + d[1] * d[1]
        t = min(1.0, max(0.0, ((point[0] - a[0]) * d[0] + (point[1] - a[1]) * d[1]) / sq)) if sq > 0 else 0.0
        best = min(best, math.hypot(point[0] - (a[0] + t * d[0]), point[1] - (a[1] + t * d[1])))
    return best


def reflection_rule(v, s: dict, ctx: Ctx):
    """`detectorC4ReflectionRule` (L6): a light whose depth point lies outside the closed footprint (the depth shadow's `outside` / `beyondWall`) is a reflection."""
    edges = wall_edges(ctx)
    if s['point'] is None or s['obs'] < MIN_OBS or edges is None:
        v.gates['L6'] = 'undecidable'
        return
    xz = (s['point'][0], s['point'][2])
    outside = not polygon_contains(xz, edges) and polygon_edge_distance(xz, edges) > REFLECTION_MARGIN
    v.gates['L6'] = 'fail' if outside else 'pass'
    if outside and v.reject is None:
        v.reject = 'reflection'


def footprint(c: 'C4Cluster'):
    """`detectorFootprint`: size x size for an upright key, width x depth for a flat one."""
    return (c.size[0], c.size[1]) if c.key in FLAT_KEYS else (c.size[0], c.size[0])


def footprint_rect(c: 'C4Cluster'):
    f = footprint(c)
    return (c.position[0] - f[0] / 2, c.position[2] - f[1] / 2, c.position[0] + f[0] / 2, c.position[2] + f[1] / 2)


# ---------------------------------------------------------------- evidence summary

def summarize(raw: dict) -> dict:
    """`DetectorC4Evidence.summary` from the raw accumulators of a fixture (counters + tops/sizes/depths/points/views)."""
    s = {k: int(raw.get(k, 0)) for k in ('obs', 'depthOk', 'invalid', 'vetoed', 'roiSamples', 'roiBehind', 'roiImage', 'nearPts', 'front')}
    views = raw.get('views', [])
    s['views'] = len(views)
    spread = 0.0
    for i in range(len(views)):
        for j in range(i + 1, len(views)):
            spread = max(spread, angle_deg(unit(views[i]['ray']), unit(views[j]['ray'])))
    s['spreadDeg'] = spread
    s['topY'] = median(raw.get('tops', []))
    s['size'] = median(raw.get('sizes', []))
    s['depthM'] = median(raw.get('depths', []))
    pts = [tuple(p) for p in raw.get('points', [])]
    s['point'], s['residual'] = None, None
    if len(pts) >= 2:
        m = tuple(median([p[k] for p in pts]) for k in range(3))
        s['point'] = m
        s['residual'] = math.sqrt(sum(dot(sub(p, m), sub(p, m)) for p in pts) / len(pts))
    elif pts:
        s['point'] = pts[0]
    return s


def summary_from_json(ev: dict) -> dict:
    """The serialised `clusters[].c4.ev`: absent members are zero or None."""
    s = {k: int(ev.get(k, 0)) for k in ('obs', 'depthOk', 'invalid', 'vetoed', 'roiSamples', 'roiBehind', 'roiImage', 'nearPts', 'front', 'views')}
    s['spreadDeg'] = float(ev.get('spreadDeg', 0))
    for k in ('topY', 'size', 'residual', 'depthM'):
        s[k] = ev.get(k)
    s['point'] = tuple(ev['point']) if ev.get('point') else None
    return s


EMPTY = summarize({})


class C4Cluster:
    def __init__(self, ident, cls, key, surface, surface_id, position, size, n, max_score, summary=None, views=None, glass_prone=False,
                 threshold=0.7, anchors=()):
        self.id, self.cls, self.key, self.surface, self.surface_id = ident, cls, key, surface, surface_id
        self.position, self.size, self.n, self.max_score = tuple(position), tuple(size), n, max_score
        self.summary = summary or EMPTY
        self.views = views or []  # raw {cam, ray} views, only for L2
        self.glass_prone, self.threshold, self.anchors = glass_prone, threshold, list(anchors)
        # Rev 2.6: the cluster's mean top score and its second-choice classes [{cls, key, n, meanScore}] (None / [] = undecidable: a scan from before rev 2.6 has none).
        self.mean_score, self.alternatives = None, []

    @property
    def rank(self):
        return self.max_score * min(self.n, 10)


# ---------------------------------------------------------------- surface hits

def surface_hit(c: C4Cluster, ctx: Ctx):
    """`detectorSurfaceHit` for a wall cluster: (wall, local) or None; floor / ceiling clusters have no wall."""
    if c.surface != 'wall':
        return ('plane', None, None)
    usable = [w for w in ctx.walls if w.finite()]
    by_id = next((w for w in usable if w.id == c.surface_id), None) if c.surface_id else None
    near = [(dist(c.position, w.point(c.position)), w) for w in usable]
    near = [t for t in near if math.isfinite(t[0]) and t[0] <= 0.3]
    nearest = min(near, key=lambda t: t[0])[1] if near else None
    wall = by_id or nearest
    if wall is None:
        return None
    return ('wall', wall, wall.local(c.position))


def is_tiny(c: C4Cluster):
    mw, mh = MIN_SIZES.get(c.key, DEFAULT_MIN_SIZE)
    return c.size[0] < mw or c.size[1] < mh


# ---------------------------------------------------------------- geometry rules

def rect_of(local, size):
    return (local[0] - size[0] / 2, local[1] - size[1] / 2, local[0] + size[0] / 2, local[1] + size[1] / 2)


def rect_gap(a, b):
    ax, ay, bx, by = (a[0] + a[2]) / 2, (a[1] + a[3]) / 2, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    dx = max(0.0, abs(ax - bx) - ((a[2] - a[0]) + (b[2] - b[0])) / 2)
    dy = max(0.0, abs(ay - by) - ((a[3] - a[1]) + (b[3] - b[1])) / 2)
    return math.hypot(dx, dy)


def rect_iou(a, b):
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    inter = w * h if w > 0 and h > 0 else 0.0
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def rect_contains(r, p):
    return r[0] <= p[0] <= r[2] and r[1] <= p[1] <= r[3]


def storage_overlap(p, normal, objects):
    """M2 geometry: within 0.05 m in the face axes and 0.15 m along the box axis most aligned with the wall normal."""
    for o in objects:
        if o.category not in STORAGE_CATEGORIES or not o.usable():
            continue
        l = o.local(p)
        nl = [abs(v) for v in o.local_dir(normal)]
        axis = 0 if nl[0] >= nl[1] and nl[0] >= nl[2] else (1 if nl[1] >= nl[2] else 2)
        if all(max(0.0, abs(l[i]) - o.size[i] / 2) <= (STORAGE_DEPTH if i == axis else STORAGE_GROW) for i in range(3)):
            return True
    return False


def screen_overlap(rect, wall: Wall, objects):
    """M3: a television on the same wall (a corner within SCREEN_WALL_M of the plane) whose wall-local rectangle holds the centre, has IoU >= 0.3
    or lies within SCREEN_MARGIN of the cluster rectangle (rev 2.4)."""
    for o in objects:
        if o.category != 'television' or not o.usable():
            continue
        lo, hi, plane = [math.inf, math.inf], [-math.inf, -math.inf], math.inf
        for c in o.corners():
            l = wall.local(c)
            lo = [min(lo[0], l[0]), min(lo[1], l[1])]
            hi = [max(hi[0], l[0]), max(hi[1], l[1])]
            plane = min(plane, abs(dot(sub(c, wall.centre), wall.normal)))
        if plane > SCREEN_WALL_M:
            continue
        tv = (lo[0], lo[1], hi[0], hi[1])
        centre = ((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2)
        if rect_contains(tv, centre) or rect_iou(rect, tv) >= SCREEN_IOU or rect_gap(rect, tv) <= SCREEN_MARGIN:
            return True
    return False


# ---------------------------------------------------------------- the verdict

class Verdict:
    def __init__(self):
        self.reject = None
        self.tier_reasons = []
        self.gates = {}
        self.relabel = None
        self.l2 = None
        self.l4 = None
        self.conflict = None          # rev 2.5: the conflict rule (fanChandelierTwin / vacuumPlant) and whether this cluster is the default preselection
        self.conflict_default = None

    @property
    def tier_low(self):
        return any(r not in INFORMATIONAL for r in self.tier_reasons)

    def json(self):
        j = {'reason': self.reject or 'eligible', 'gates': dict(self.gates)}
        if self.tier_low:
            j['tier'] = 'low'
        if self.tier_reasons:
            j['tierReasons'] = list(self.tier_reasons)
        if self.relabel:
            j['relabel'] = self.relabel
        if self.l2:
            j['l2'] = self.l2
        if self.l4:
            j['l4'] = self.l4
        if self.conflict:
            j['conflict'] = {'rule': self.conflict, 'default': self.conflict_default}
        return j


def _is_uuid(text) -> bool:
    try:
        uuid.UUID(str(text))
        return True
    except ValueError:
        return False


def verdict(index: int, clusters: list, excluded: set, hit, ctx: Ctx, kept_mirrors: set = frozenset(), rejected_mirrors: set = frozenset()) -> Verdict:
    """`detectorC4Verdict`."""
    c = clusters[index]
    v = Verdict()
    key, s, p, size = c.key, c.summary, c.position, c.size

    def reject(r):
        if v.reject is None:
            v.reject = r

    def demote(r):
        if r not in v.tier_reasons:
            v.tier_reasons.append(r)

    kind, wall, local = hit
    # Swift resolves the live wall through the UUID of the hit (`detectorLiveWall`): a wall whose identifier is not a UUID is no live wall.
    if key == MIRROR_KEY and kind == 'wall' and _is_uuid(wall.id):
        if s['obs'] < MIN_OBS or s['views'] < MIN_VIEWS or s['roiSamples'] < MIN_ROI:
            m1 = 'undecidable'
        else:
            behind = s['roiBehind'] / s['roiSamples']
            image = s['roiImage'] / s['roiBehind'] if s['roiBehind'] > 0 else 0.0
            m1 = 'pass' if behind >= BEHIND_SHARE and image >= IMAGE_SHARE else 'fail'
        v.gates['M1'] = m1
        rect = rect_of(local, size)
        screen = screen_overlap(rect, wall, ctx.objects)
        v.gates['M3'] = 'fail' if screen else 'pass'
        if screen:
            reject('screen')
        front = s['nearPts'] >= MIN_NEAR and s['front'] / s['nearPts'] >= FRONT_SHARE
        overlap = storage_overlap(p, wall.normal, ctx.objects) or front
        v.gates['M2'] = 'fail' if overlap else ('pass' if s['nearPts'] >= MIN_NEAR else 'undecidable')
        if overlap:
            if m1 == 'fail':   # rev 2.3: glassFront only when M1 fails; undecidable is tier low
                reject('glassFront')
            else:
                demote('storageOverlap')
        if v.reject is None and m1 == 'fail':
            demote('noReflection')
    elif key == MIRROR_KEY:
        # Rev 2.4: a mirror that is not on a live wall (a floor-standing reading) has no M1 evidence at all; tier low only, `noWall`.
        v.gates['M1'] = 'undecidable'
        demote('noWall')
    elif key in LIGHT_KEYS and c.surface == 'ceiling':
        near_dist, top = nearest_wall(p, ctx)
        ceiling_local = top if math.isfinite(top) else ctx.ceiling
        if near_dist <= NEAR_WALL:
            neighbour = False
            for j, o in enumerate(clusters):
                if j == index or j in excluded or o.surface != 'wall' or o.n < 3 or o.key not in (AC_KEY, 'textiles.curtain'):
                    continue
                q = o.position
                if q[1] + o.size[1] / 2 >= nearest_wall(q, ctx)[1] - FIXTURE_TOP and math.hypot(q[0] - p[0], q[2] - p[2]) <= FIXTURE_REACH:
                    neighbour = True
                    break
            v.gates['L1'] = 'fail'
            demote('wallFixture' if neighbour else 'nearWall')   # rev 2.2: a [1-scan] geometry threshold demotes, it never rejects
        else:
            v.gates['L1'] = 'pass'
        if key == 'lighting.chandelier':
            v.gates['L3n'] = 'pass' if c.n >= CHANDELIER_MIN_N else 'fail'
            if c.n < CHANDELIER_MIN_N:
                demote('fewObservations')
        if s['point'] is not None and s['obs'] >= MIN_OBS:
            pt = s['point']
            low = pt[1] < nearest_wall(pt, ctx)[1] - TOO_LOW_BELOW_CEILING
            v.gates['L3tooLow'] = 'fail' if low else 'pass'
            if low:
                reject('tooLow')
            plant = False
            for j, o in enumerate(clusters):
                if j in excluded or o.key != 'decor.plant' or o.surface != 'floor' or o.n < 3:
                    continue
                q = o.position
                if math.hypot(q[0] - pt[0], q[2] - pt[2]) <= PLANT_REACH and q[1] + o.size[1] >= pt[1] - 0.1:
                    plant = True
                    break
            v.gates['L3plant'] = 'fail' if plant else 'pass'
            if plant:
                demote('plantConflict')
        else:
            v.gates['L3tooLow'] = 'undecidable'
            v.gates['L3plant'] = 'undecidable'
        reflection_rule(v, s, ctx)
        if s['depthOk'] >= GAP_MIN_OBS and s['topY'] is not None:
            gap = ceiling_local - s['topY']
            extent = s['size'] if s['size'] is not None else max(size)
            v.gates['L4gap'] = 'pass'
            if gap < FLUSH_GAP:
                if extent <= SPOT_SIZE:
                    v.relabel = 'lighting.spotlight'
                elif c.cls in ('chandelier', 'pendant_light') and c.n >= CHANDELIER_MIN_N:
                    demote('flushReading')
                else:
                    v.relabel = 'lighting.ceiling'
            else:
                v.relabel = 'lighting.chandelier'
            if v.relabel == key:
                v.relabel = None
        else:
            v.gates['L4gap'] = 'undecidable'
            if ctx.counters:
                demote('unlocated')
    elif key == TRACK_KEY and c.surface == 'ceiling':
        reflection_rule(v, s, ctx)   # rev 2.5: a track light has L6 only
    elif c.cls in SIZE_CLASSES and c.surface == 'floor':
        bad = size[1] > VACUUM_MAX_HEIGHT or (c.cls == 'robot_vacuum' and size[0] > ROBOT_MAX_WIDTH)
        v.gates['L7'] = 'fail' if bad else 'pass'   # rev 2.5: tier low, never a reject
        if bad:
            demote('implausibleSize')
    elif key == AC_KEY and c.surface == 'wall' and kind == 'wall':
        v.gates['A1'] = 'pass' if c.n >= AC_MIN_N else 'fail'
        if c.n < AC_MIN_N:
            demote('fewObservations')
        if s['obs'] == 0:
            v.gates['A2'] = 'undecidable'
        else:
            limit = max(AC_RESIDUAL_BASE, AC_RESIDUAL_SHARE * (s['depthM'] or 0))
            ok = s['views'] >= AC_MIN_VIEWS and s['spreadDeg'] >= AC_SPREAD and s['residual'] is not None and s['residual'] <= 2 * limit
            v.gates['A2'] = 'pass' if ok else 'fail'
            if not ok:
                demote('unverified')
        rect = rect_of(local, size)
        glass = False
        for j, o in enumerate(clusters):
            if j == index or j in excluded or not ((o.cls == 'mirror' and j in kept_mirrors) or o.cls == 'painting_frame') or o.surface != 'wall' or o.n < c.n:
                continue
            other = surface_hit(o, ctx)
            if other is None or other[0] != 'wall' or other[1].id != wall.id:
                continue
            r = rect_of(other[2], o.size)
            if rect_gap(rect, r) > MIRROR_GAP:
                continue
            if o.cls == 'painting_frame':
                if screen_overlap(r, other[1], ctx.objects):
                    continue
                twin = False
                for k in rejected_mirrors:
                    m = clusters[k]
                    mh = surface_hit(m, ctx) if k not in excluded and m.surface == 'wall' else None
                    if mh is not None and mh[0] == 'wall' and mh[1].id == other[1].id and rect_iou(r, rect_of(mh[2], m.size)) >= PAINTING_TWIN_IOU:
                        twin = True
                        break
                if twin:
                    continue
            glass = True
            break
        v.gates['A3'] = 'fail' if glass else 'pass'
        if glass:
            reject('glassConflict')
        v.gates['A4'] = 'fail' if p[1] - ctx.floor < AC_MOUNT else 'pass'
        if p[1] - ctx.floor < AC_MOUNT:
            demote('lowMount')
    return v


def mirror_rules(v: Verdict, c: C4Cluster, hit, mirrors: list):
    """`detectorC4MirrorRules`: M5 one kept mirror per location, M6 only kept mirrors suppress a wall_art / wall AC (rev 2.1)."""
    kind, wall, local = hit
    if kind != 'wall':
        return
    box = rect_of(local, c.size)
    if c.key == MIRROR_KEY:
        if v.reject is not None:
            return
        if any(w == wall.id and rect_gap(b, box) <= MIRROR_GAP for w, b in mirrors):
            v.reject = 'duplicate'
            v.gates['M5'] = 'fail'
        else:
            mirrors.append((wall.id, box))
            v.gates['M5'] = 'pass'
    elif c.key in (REFLECTION_KEY, AC_KEY):
        if v.reject is not None:
            return
        if any(w == wall.id and rect_contains(b, local) for w, b in mirrors):
            v.reject = 'reflection'
            v.gates['M6'] = 'fail'
        elif mirrors:
            v.gates['M6'] = 'pass'


def ray_meet(a, b):
    """`detectorC4RayMeet`: (point, gap, angle) of the closest approach of two rays, or None."""
    if length(a['ray']) == 0 or length(b['ray']) == 0:
        return None
    d1, d2 = unit(a['ray']), unit(b['ray'])
    w = sub(a['cam'], b['cam'])
    bb, d, e = dot(d1, d2), dot(d1, w), dot(d2, w)
    denom = 1 - bb * bb
    if abs(denom) <= 1e-4:
        return None
    s, t = (bb * e - d) / denom, (e - bb * d) / denom
    if s <= 0 or t <= 0:
        return None
    p1, p2 = add(a['cam'], scale(d1, s)), add(b['cam'], scale(d2, t))
    return (scale(add(p1, p2), 0.5), dist(p1, p2), angle_deg(d1, d2))


def ceiling_merge(a: C4Cluster, b: C4Cluster, ctx: Ctx):
    """`detectorC4CeilingMerge` (L2): 'allow' | 'deny' | 'undecidable'."""
    pa, pb = a.summary['point'], b.summary['point']
    if pa is not None and pb is not None and dist(pa, pb) > MERGE_APART:
        return 'deny'
    if len(a.views) < 2 or len(b.views) < 2:
        return 'undecidable'
    for va in a.views:
        for vb in b.views:
            m = ray_meet(va, vb)
            if m is None or m[1] > MERGE_MEET or m[2] < MERGE_ANGLE:
                continue
            if m[0][1] >= ctx.floor + MERGE_ABOVE_FLOOR and m[0][1] <= nearest_wall(m[0], ctx)[1]:
                return 'allow'
    return 'deny'


class Plan(dict):
    """{cluster id: Verdict}, plus `conflicts` {cluster id: conflict info} (a plant has a conflict but no verdict)."""

    def __init__(self):
        super().__init__()
        self.conflicts = {}


def conflicts(clusters: list, eligible: list) -> dict:
    """`detectorC4Conflicts` (rev 2.5, "Hangisi?" groups): {index: {'rule', 'group', 'default', 'with': [indices]}} among the `eligible` clusters.
    L5: a ceiling chandelier and fan (n >= 3 each) with footprint IoU >= TWIN_IOU or centres within TWIN_CENTRE; the chandelier is the default unless the fan has
    FAN_DOMINANCE x its observations. L7b: an implausibly tall vacuum / robot floor box and a `decor.plant` floor cluster (n >= 3) within PLANT_CONFLICT_REACH or with
    overlapping footprints; the plant is the default. Pairs join into groups; a member is the default when it wins every pair it is in. Nothing is rejected."""
    pairs = []
    for ai, a in enumerate(eligible):
        for b in eligible[ai + 1:]:
            ca, cb = clusters[a], clusters[b]
            centre = math.hypot(ca.position[0] - cb.position[0], ca.position[2] - cb.position[2])
            for x, y in ((a, b), (b, a)):
                cx, cy = clusters[x], clusters[y]
                if cx.key == 'lighting.chandelier' and cy.key == FAN_KEY and cx.surface == 'ceiling' and cy.surface == 'ceiling' and cx.n >= 3 and cy.n >= 3 \
                        and (centre <= TWIN_CENTRE or rect_iou(footprint_rect(cx), footprint_rect(cy)) >= TWIN_IOU):
                    pairs.append((a, b, 'fanChandelierTwin', y if cy.n >= FAN_DOMINANCE * cx.n else x))
                if cx.cls in SIZE_CLASSES and cy.key == 'decor.plant' and cx.surface == 'floor' and cy.surface == 'floor' and cy.n >= 3 and cx.size[1] > VACUUM_MAX_HEIGHT \
                        and (centre <= PLANT_CONFLICT_REACH or rect_iou(footprint_rect(cx), footprint_rect(cy)) > 0):
                    pairs.append((a, b, 'vacuumPlant', y))
    parent: dict = {}

    def root(i):
        while parent[i] != i:
            i = parent[i]
        return i
    for a, b, _, _ in pairs:
        parent.setdefault(a, a)
        parent.setdefault(b, b)
        parent[root(b)] = root(a)
    groups: dict = {}
    for i in parent:
        groups.setdefault(root(i), []).append(i)
    out = {}
    for members in groups.values():
        gid = 'cg-' + '-'.join(sorted(clusters[i].id[:8] for i in members))
        for i in members:
            mine = [p for p in pairs if i in (p[0], p[1])]
            out[i] = {'rule': mine[0][2], 'group': gid, 'default': all(p[3] == i for p in mine), 'with': sorted(j for j in members if j != i)}
    return out


def is_confusable(a: str, b: str) -> bool:
    return any({a, b} == set(p) for p in CONFUSABLE_PAIRS)


def box_overlaps(p, objects) -> bool:
    """`detectorRoomPlanOverlap`: inside (grown by 0.05 m) or within 0.15 m of one of the boxes."""
    for o in objects:
        if not o.usable():
            continue
        l = o.local(p)
        out = [max(0.0, abs(l[k]) - o.size[k] / 2) for k in range(3)]
        if length(tuple(max(0.0, v - OVERLAP_GROW) for v in out)) == 0 or length(tuple(out)) <= OVERLAP_EDGE:
            return True
    return False


def alt_conflicts(clusters: list, eligible: list, ctx: Ctx) -> dict:
    """`detectorC4AltConflicts` (rev 2.6, L8): {index: conflict info} for eligible clusters whose confusable twin is a qualifying second-choice class (see Swift for the rules)."""
    out = {}
    for i in eligible:
        c = clusters[i]
        mean = c.mean_score
        if mean is None or not math.isfinite(mean):
            continue
        alt = next((a for a in sorted(c.alternatives, key=lambda a: (-a['n'], a['cls']))
                    if is_confusable(c.cls, a['cls']) and a['meanScore'] >= max(ALT_FLOOR, ALT_MIN_RATIO * mean)), None)
        if alt is None:
            continue
        alt_wins, decided_by = alt['meanScore'] >= ALT_DEFAULT_RATIO * mean, 'ratio'
        pair = {c.cls, alt['cls']}
        if pair == {'air_conditioner', 'range_hood'}:
            cooking = any(o.category in COOKING_CATEGORIES and math.hypot(o.pos[0] - c.position[0], o.pos[2] - c.position[2]) <= HOOD_COOK_REACH for o in ctx.objects)
            if not cooking and c.surface == 'wall' and c.position[1] - ctx.floor > HOOD_MOUNT:
                alt_wins, decided_by = alt['cls'] == 'air_conditioner', 'hoodNoCooktop'
        elif pair == {'mirror', 'television'} and box_overlaps(c.position, [o for o in ctx.objects if o.category == 'television']):
            alt_wins, decided_by = alt['cls'] == 'television', 'tvOverlap'
        out[i] = {'rule': 'confusablePair', 'group': 'ca-' + c.id[:8], 'default': not alt_wins, 'source': 'alt', 'defaultCls': alt['cls'] if alt_wins else c.cls,
                  'decidedBy': decided_by, 'alternatives': [{'key': alt.get('key', ''), 'cls': alt['cls'], 'n': alt['n'], 'meanScore': alt['meanScore']}], 'with': []}
    return out


def plan(clusters: list, ctx: Ctx, old_reasons: dict | None = None, excluded_ids: set | None = None) -> dict:
    """The verdicts of the clusters that reach the C4 rules, in the order of `detectorMarkPlan` (mirrors first, then rank).

    `old_reasons` (id -> the old reason) replaces the fixture precondition; only `eligible`, `duplicate`, `keyLimit` and `limit` clusters
    reach the rules (the others were decided before them). Returns {id: Verdict}."""
    excluded = {i for i, c in enumerate(clusters) if excluded_ids and c.id in excluded_ids}
    order = sorted(range(len(clusters)), key=lambda i: (-clusters[i].rank, i))
    order = [i for i in order if clusters[i].key == MIRROR_KEY] + [i for i in order if clusters[i].key != MIRROR_KEY]
    def reaches(i):
        """Whether cluster i gets as far as the C4 rules (the old rules' gates before them)."""
        c = clusters[i]
        hit = surface_hit(c, ctx)
        if hit is None:
            return False
        if old_reasons is not None:
            return old_reasons.get(c.id) in ('eligible', 'duplicate', 'keyLimit', 'limit')
        if c.n < 3 or c.max_score < c.threshold or (c.surface.upper() not in c.anchors) or is_tiny(c):
            return False
        return not (c.glass_prone and hit[0] == 'wall' and in_opening(hit[2], hit[1], ctx.openings))

    verdicts = Plan()
    mirrors: list = []
    kept_mirrors: set = set()
    rejected_mirrors: set = set()
    for i in order:
        c = clusters[i]
        if i in excluded or (c.key not in C4_KEYS and c.cls not in SIZE_CLASSES):
            continue
        hit = surface_hit(c, ctx)
        if old_reasons is not None:
            if old_reasons.get(c.id) not in ('eligible', 'duplicate', 'keyLimit', 'limit') or hit is None:
                continue
        else:
            if c.n < 3 or c.max_score < c.threshold or (c.surface.upper() not in c.anchors) or hit is None or is_tiny(c):
                continue
            if c.glass_prone and hit[0] == 'wall' and in_opening(hit[2], hit[1], ctx.openings):
                continue
        v = verdict(i, clusters, excluded, hit, ctx, kept_mirrors, rejected_mirrors)
        mirror_rules(v, c, hit, mirrors)
        # Rev 2.4 (A3): only a mirror that M1 confirmed (reflection evidence) can conflict an AC; undecidable or failed M1 cannot.
        if c.key == MIRROR_KEY and v.reject is None and hit[0] == 'wall' and v.gates.get('M1') == 'pass':
            kept_mirrors.add(i)
        if c.key == MIRROR_KEY and v.reject not in (None, 'duplicate'):
            rejected_mirrors.add(i)
        verdicts[c.id] = v
    # L4 counts only the relabelled spots whose old reason is `eligible` (Swift: `reasons[i] == "eligible"`); without `old_reasons` (fixtures) every
    # verdict that reached the rules is taken to be eligible.
    spots = [cid for cid, v in verdicts.items() if v.relabel == 'lighting.spotlight' and (old_reasons is None or old_reasons.get(cid) == 'eligible')]
    for cid in spots:
        if len(spots) >= 3:
            verdicts[cid].l4 = 'high'
        elif len(spots) == 1:
            verdicts[cid].l4 = 'low'
            verdicts[cid].tier_reasons.append('loneSpot')
    # Rev 2.5: conflict groups among the clusters that reach the rules and are not C4-rejected; scan mode: only old `eligible` ones (Swift: the final `eligible` reason).
    candidates = [i for i, c in enumerate(clusters) if i not in excluded and reaches(i) and (c.id not in verdicts or verdicts[c.id].reject is None)
                  and (old_reasons is None or old_reasons.get(c.id) == 'eligible')]
    for i, info in conflicts(clusters, candidates).items():
        v = verdicts.get(clusters[i].id)
        if v is not None:
            v.gates['L5' if info['rule'] == 'fanChandelierTwin' else 'L7b'] = 'conflict'
            v.conflict, v.conflict_default = info['rule'], info['default']
        verdicts.conflicts[clusters[i].id] = info
    # Rev 2.6 (L8): clusters outside the rev 2.5 groups whose second-choice class is their confusable twin (also clusters without a C4 key, which then get a verdict row).
    for i, info in alt_conflicts(clusters, [i for i in candidates if clusters[i].id not in verdicts.conflicts], ctx).items():
        v = verdicts.get(clusters[i].id)
        if v is None:
            v = verdicts[clusters[i].id] = Verdict()
        v.gates['L8'] = 'conflict'
        v.conflict, v.conflict_default = info['rule'], info['default']
        verdicts.conflicts[clusters[i].id] = info
    return verdicts


# ---------------------------------------------------------------- golden fixtures (shared with RoomC4Tests.swift)

def load_fixtures(directory: Path = FIXTURES) -> list:
    return [json.loads(p.read_text(encoding='utf-8')) | {'file': p.stem} for p in sorted(directory.glob('*.json'))]


def fixture_context(fx: dict) -> Ctx:
    room = fx['room']
    walls = [Wall(w['id'], w['x'], w['y'], w['z'], w['yaw'], w['width'], w['height']) for w in room['walls']]
    openings = [Opening(o['id'], o.get('parent'), o['x'], o['y'], o['z'], o['yaw'], o['width'], o['height']) for o in room.get('openings', [])]
    objects = [Obj.from_center_yaw(o['id'], o['category'], o['center'], o['size'], o['yaw']) for o in room.get('objects', [])]
    return Ctx(room['floor'], room['ceiling'], walls, openings, objects)


def fixture_clusters(fx: dict, ctx: Ctx) -> list:
    out = []
    for row in fx['clusters']:
        spec = fx['classes'][row['cls']]
        ev = row.get('ev') or {}
        wall_id = ctx.walls[row['wall']].id if row['surface'] == 'wall' else None
        out.append(C4Cluster(row['id'], row['cls'], spec['key'], row['surface'], wall_id, row['position'], row['size'], row['n'], row['maxScore'],
                             summary=summarize(ev), views=ev.get('views', []), glass_prone=spec.get('glassProne', False),
                             threshold=spec.get('threshold', 0.7), anchors=spec['anchors']))
        if row.get('meanScore') is not None:
            out[-1].mean_score = float(row['meanScore'])
        out[-1].alternatives = [dict(a) for a in row.get('alt', []) if a['n'] >= ALT_SHARE * row['n']]
    return out


def run_fixture(fx: dict) -> dict:
    """{'verdicts': {id: Verdict}, 'merge': [state, ...]} for one golden fixture."""
    ctx = fixture_context(fx)
    clusters = fixture_clusters(fx, ctx)
    by_id = {c.id: c for c in clusters}
    return {'verdicts': plan(clusters, ctx), 'merge': [ceiling_merge(by_id[m['a']], by_id[m['b']], ctx) for m in fx.get('merge', [])]}


def check_fixture(fx: dict) -> list:
    """Mismatches against the fixture's `expect` / `merge` (empty when the Python port agrees)."""
    out = run_fixture(fx)
    problems = []
    for cid, want in fx.get('expect', {}).items():
        v = out['verdicts'].get(cid)
        if v is None:
            problems.append(f"{fx['file']}/{cid}: no verdict")
            continue
        if 'reject' in want and want['reject'] != v.reject:
            problems.append(f"{fx['file']}/{cid}: reject {v.reject} != {want['reject']}")
        if 'tierReasons' in want and set(want['tierReasons']) != set(v.tier_reasons):
            problems.append(f"{fx['file']}/{cid}: tierReasons {v.tier_reasons} != {want['tierReasons']}")
        if 'conflictDefault' in want and want['conflictDefault'] != v.conflict_default:
            problems.append(f"{fx['file']}/{cid}: conflictDefault {v.conflict_default} != {want['conflictDefault']}")
        for k in ('relabel', 'l4'):
            if k in want and want[k] != getattr(v, k):
                problems.append(f"{fx['file']}/{cid}: {k} {getattr(v, k)} != {want[k]}")
        for gate, state in want.get('gates', {}).items():
            if v.gates.get(gate) != state:
                problems.append(f"{fx['file']}/{cid}: gate {gate} {v.gates.get(gate)} != {state}")
    if 'conflictGroups' in fx:
        got: dict = {}
        for cid, info in out['verdicts'].conflicts.items():
            g = got.setdefault(info['group'], {'rule': info['rule'], 'members': set(), 'default': set()})
            g['members'].add(cid)
            if info['default']:
                g['default'].add(cid)
        have = sorted((g['rule'], tuple(sorted(g['members'])), tuple(sorted(g['default']))) for g in got.values())
        want_groups = sorted((g['rule'], tuple(sorted(g['members'])), tuple(sorted(g['default']))) for g in fx['conflictGroups'])
        if have != want_groups:
            problems.append(f"{fx['file']}: conflict groups {have} != {want_groups}")
    if 'altConflicts' in fx:
        ctx = fixture_context(fx)
        clusters = fixture_clusters(fx, ctx)
        ids = [c.id for c in clusters]
        got = alt_conflicts(clusters, list(range(len(clusters))), ctx)
        for want in fx['altConflicts']:
            info = got.get(ids.index(want['id']))
            if info is None:
                problems.append(f"{fx['file']}/{want['id']}: no alt conflict")
            elif (info['default'], info['defaultCls'], info['decidedBy'], info['source']) != (want['default'], want['defaultCls'], want['decidedBy'], 'alt'):
                problems.append(f"{fx['file']}/{want['id']}: alt conflict {info['default']} {info['defaultCls']} {info['decidedBy']}")
        for cid in fx.get('noAltConflict', []):
            if ids.index(cid) in got:
                problems.append(f"{fx['file']}/{cid}: must not conflict")
    for m, state in zip(fx.get('merge', []), out['merge']):
        if state != m['state']:
            problems.append(f"{fx['file']}: merge {m['a']}/{m['b']} {state} != {m['state']}")
    return problems


# ---------------------------------------------------------------- offline evaluation of a raw scan

def _wall_from_scan(w: dict) -> Wall:
    t, d = w['transform'], w['dimensions']
    return Wall(w.get('identifier', ''), t[12], t[13], t[14], math.atan2(-t[2], t[0]), d['x'], d['y'])


def live_openings(scan: dict, live_walls: list) -> tuple:
    """Parent-bound doors, windows and openings as live-frame openings. A raw scan keeps them in the processed frame; the wall-local position
    on the parent wall is the same in both frames (the fit is rigid), so each is re-seated on its live wall by wall id. Returns (openings, unparented)."""
    processed = {w['identifier'].upper(): _wall_from_scan(w) for w in scan.get('walls', [])}
    live = {w.id.upper(): w for w in live_walls}
    out, unparented = [], 0
    for o in scan.get('doors', []) + scan.get('windows', []) + scan.get('openings', []):
        parent = (o.get('parentIdentifier') or '').upper()
        if parent not in processed or parent not in live:
            unparented += 1
            continue
        t, d = o['transform'], o['dimensions']
        lx, ly = processed[parent].local((t[12], t[13], t[14]))
        w = live[parent]
        c = add(add(w.centre, scale(w.axis, lx)), (0.0, ly, 0.0))
        out.append(Opening(o.get('identifier', ''), live[parent].id, c[0], c[1], c[2], w.yaw, d['x'], d['y']))
    return out, unparented


def _track_summary(track: dict) -> dict:
    """B-shadow track evidence as a cluster summary: only views, spread, residual, the depth/triangulated point and the depth."""
    ev = track.get('evidence', {})
    s = dict(EMPTY)
    located = track.get('placement') in ('depth', 'triangulation')
    s.update(obs=int(track.get('n', 0)), depthOk=int(track.get('n', 0)) if track.get('placement') == 'depth' else 0, views=int(ev.get('views', 0)),
             spreadDeg=float(ev.get('spreadDeg', 0)), residual=ev.get('residualM'), depthM=ev.get('depthNear'),
             point=tuple(track['position']) if located and track.get('position') else None)
    return s


def mirror_observation_estimates(det: dict, clusters: list, ctx: Ctx) -> dict:
    """INFORMATIONAL (never a gate): M1/M2 counters from the logged observation rows (each row is one near-mode point, a 1-in-8 frame
    sample, not the ROI samples the device counters hold). A row belongs to the mirror cluster whose wall-local rectangle (grown 0.3 m) holds
    the crossing of its camera-to-point ray with a live wall."""
    boxes = []
    for c in clusters:
        if c.key != MIRROR_KEY:
            continue
        hit = surface_hit(c, ctx)
        if hit and hit[0] == 'wall':
            r = rect_of(hit[2], c.size)
            boxes.append((c, hit[1], (r[0] - 0.3, r[1] - 0.3, r[2] + 0.3, r[3] + 0.3)))
    out: dict = {}
    for o in det.get('observations', []):
        if o.get('cls') != 'mirror':
            continue
        pos, cam = o.get('position'), o.get('cam')
        invalid = not pos or not cam
        crossing = None
        if not invalid:
            pos, cam = tuple(pos), tuple(cam)
            d = sub(pos, cam)
            rng = length(d)
            if rng < 0.3:
                continue
            direction = scale(d, 1 / rng)
            for w in ctx.walls:
                den = dot(direction, w.normal)
                if not w.finite() or abs(den) < 1e-6:
                    continue
                t = dot(sub(w.centre, cam), w.normal) / den
                if t <= 0 or t > 8:
                    continue
                pt = add(cam, scale(direction, t))
                if dist(pt, w.point(pt)) < 0.001 and (crossing is None or t < crossing[0]):
                    crossing = (t, w, pt)
        if invalid or crossing is None:
            continue
        t, w, pt = crossing
        local = w.local(pt)
        for c, wall, box in boxes:
            if wall.id != w.id or not rect_contains(box, local):
                continue
            e = out.setdefault(c.id, {'rows': 0, 'vetoed': 0, 'behind': 0, 'imageOnSurface': 0, 'front': 0})
            if o.get('veto'):
                e['vetoed'] += 1
                continue
            e['rows'] += 1
            if rng - t > 0.3 and not in_opening(local, w, ctx.openings):
                e['behind'] += 1
                image = sub(pos, scale(w.normal, 2 * dot(sub(pos, w.centre), w.normal)))
                if on_surface(image, ctx):
                    e['imageOnSurface'] += 1
            elif t - rng >= FRONT_M:
                e['front'] += 1
    return out


def on_surface(p, ctx: Ctx) -> bool:
    if abs(p[1] - ctx.floor) <= SCREEN_PLANE or abs(p[1] - ctx.ceiling) <= SCREEN_PLANE:
        return True
    if any(w.finite() and dist(p, w.point(p)) <= SCREEN_PLANE for w in ctx.walls):
        return True
    for o in ctx.objects:
        if not o.usable():
            continue
        l = o.local(p)
        out = [max(0.0, abs(l[k]) - o.size[k] / 2) for k in range(3)]
        if math.sqrt(sum(v * v for v in out)) <= SCREEN_PLANE:
            return True
    return False


def evaluate_scan(scan: dict, truth: dict | None = None) -> dict:
    """Every C4 rule on a raw scan, in the live frame. Returns the per-cluster verdicts and a before / after count per key."""
    det = scan['detector']
    walls = [Wall(w['id'], w['x'], w['y'], w['z'], w['yaw'], w['width'], w['height']) for w in det.get('liveWalls', [])]
    if not walls:
        return {'available': False, 'reason': 'no liveWalls in the detector block'}
    ceiling = median([w.top for w in walls])
    floor = min(w.centre[1] - w.height / 2 for w in walls)
    final = [o for o in det.get('liveObjects', []) if o.get('final')]
    objects = [Obj.from_scan(o) for o in (final[-1] if final else (det.get('liveObjects') or [{'objects': []}])[-1])['objects']]
    openings, unparented = live_openings(scan, walls)
    rows = det.get('clusters', [])
    counters = any('c4' in r for r in rows)
    ctx = Ctx(floor, ceiling, walls, openings, objects, counters=counters)
    tracks_by_cluster: dict = {}
    for t in det.get('depthTracks', []):
        old = (t.get('old') or {}).get('clusterId')
        if old and (old not in tracks_by_cluster or t.get('n', 0) > tracks_by_cluster[old].get('n', 0)):
            tracks_by_cluster[old] = t
    clusters, old_reasons, absorbed = [], {}, set()
    for i, r in enumerate(rows):
        cid = r.get('clusterId') or f'row{i}'
        if r.get('reason') == 'merged':
            absorbed.add(cid)
        summary = EMPTY
        source = 'none'
        if 'c4' in r and (r['c4'] or {}).get('ev') is not None:
            summary, source = summary_from_json(r['c4']['ev']), 'c4'
        elif cid in tracks_by_cluster:
            summary, source = _track_summary(tracks_by_cluster[cid]), 'track'
        clusters.append(C4Cluster(cid, r.get('cls', ''), r.get('key'), r.get('surface', ''), r.get('surfaceId'), r['position'], r.get('size') or (0, 0),
                                  int(r.get('n', 0)), float(r.get('maxScore', 0)), summary=summary))
        clusters[-1].source = source
        if r.get('meanScore') is not None and r.get('alternatives'):
            clusters[-1].mean_score = float(r['meanScore'])
            clusters[-1].alternatives = [dict(a) for a in r['alternatives']]
        old_reasons[cid] = r.get('reason')
    verdicts = plan(clusters, ctx, old_reasons=old_reasons, excluded_ids=absorbed)
    estimates = mirror_observation_estimates(det, clusters, ctx)
    settings = det.get('settings', {})
    key_limits = settings.get('keyLimits', {})
    default_limit = int(settings.get('keyLimitDefault', 6))
    by_id = {c.id: c for c in clusters}
    truth_clusters = {k: list(v) for k, v in (truth or {}).get('clusters', {}).items()}

    def truth_key(c):
        return next((k for k, ids in truth_clusters.items() if k == c.key and any(c.id and c.id.startswith(i) for i in ids)), None)

    result_rows = []
    for c in clusters:
        v = verdicts.get(c.id)
        if v is None:
            continue
        row = {'id': c.id[:8], 'key': c.key, 'cls': c.cls, 'n': c.n, 'surface': c.surface, 'old': old_reasons[c.id], 'evidence': c.source if hasattr(c, 'source') else 'none',
               'would': v.json(), 'truth': bool(truth_key(c))}
        if c.id in estimates:
            row['obsEstimate'] = estimates[c.id]
        if c.id in verdicts.conflicts:
            row['conflict'] = {k: v for k, v in verdicts.conflicts[c.id].items() if k != 'with'}
        result_rows.append(row)
    by_key: dict = {}
    for key in sorted(C4_KEYS | {'appliances'}):
        members = sorted([c for c in clusters if c.key == key and c.id in verdicts], key=lambda c: (-c.rank, clusters.index(c)))
        before = [c for c in clusters if c.key == key and old_reasons[c.id] == 'eligible' and (key != 'appliances' or c.id in verdicts)]
        cap = min(key_limits.get(key, default_limit), KEY_LIMITS.get(key, 10 ** 6))
        # After: the rejects leave; a `keyLimit` / `limit` cluster may take a freed slot, `duplicate` stays a duplicate; the C4 cap applies in rank order.
        pool = [c for c in members if verdicts[c.id].reject is None and old_reasons[c.id] in ('eligible', 'keyLimit', 'limit')]
        # Rev 2.2: the C4 cap counts the visible (not tier low) marks; tier-low marks keep the scan's own limit separately.
        after = [c for c in pool if not verdicts[c.id].tier_low][:cap] + [c for c in pool if verdicts[c.id].tier_low][:key_limits.get(key, default_limit)]
        entry = {'before': len(before), 'after': len(after), 'afterTierLow': sum(1 for c in after if verdicts[c.id].tier_low),
                 'rejected': {}, 'beforeIds': [c.id[:4] for c in before], 'afterIds': [c.id[:4] for c in after]}
        for c in members:
            if verdicts[c.id].reject and old_reasons[c.id] == 'eligible':
                entry['rejected'].setdefault(verdicts[c.id].reject, []).append(c.id[:4])
        if truth:
            want = (truth.get('counts') or {}).get(key)
            ids = truth_clusters.get(key, [])
            entry['truth'] = want
            if key in truth_clusters:
                entry['truthIds'] = ids
                entry['truePositive'] = [i for i in ids if any(c.id.startswith(i) for c in after)]
                entry['falsePositive'] = [c.id[:4] for c in after if not any(c.id.startswith(i) for i in ids)]
                entry['lostReal'] = [i for i in ids if not any(c.id.startswith(i) for c in after)]
                entry['beforeFalsePositive'] = [c.id[:4] for c in before if not any(c.id.startswith(i) for i in ids)]
        if before or after or entry['rejected'] or (truth and key in (truth.get('counts') or {})):
            by_key[key] = entry
    index_of = {c.id: i for i, c in enumerate(clusters)}
    groups: dict = {}
    for cid, info in verdicts.conflicts.items():
        groups.setdefault(info['group'], {'rule': info['rule'], 'members': []})['members'].append(
            {'id': cid[:8], 'key': clusters[index_of[cid]].key, 'cls': clusters[index_of[cid]].cls, 'n': clusters[index_of[cid]].n, 'default': info['default'],
             **({'defaultCls': info['defaultCls'], 'decidedBy': info['decidedBy'], 'alternatives': [a['cls'] for a in info['alternatives']]} if info.get('source') == 'alt' else {})})
    conflict_groups = [dict(group=g, **v) for g, v in sorted(groups.items())]
    gate_counts: dict = {}
    for v in verdicts.values():
        for g, state in v.gates.items():
            gate_counts.setdefault(g, {'pass': 0, 'fail': 0, 'undecidable': 0, 'conflict': 0})[state] += 1
    return {'available': True, 'frame': 'live', 'counters': counters, 'floor': round(floor, 3), 'ceiling': round(ceiling, 3), 'liveObjects': len(objects),
            'openings': len(openings), 'openingsUnparented': unparented, 'clusters': len(result_rows), 'byKey': by_key, 'gates': dict(sorted(gate_counts.items())),
            'conflictGroups': conflict_groups, 'rows': result_rows,
            # Rev 2.6: a scan from before the field has no `alt` rows / `alternatives`: the L8 pairs are undecidable there and change nothing.
            'alt': {'detectionRowsWithAlt': sum(1 for r in det.get('detections', []) if r.get('alt')), 'clustersWithAlternatives': sum(1 for c in clusters if c.alternatives),
                    'decidable': any(c.alternatives for c in clusters)},
            'notes': ['evidence column: c4 = device counters, track = B-shadow depth track matched by old.clusterId (views, spread, residual, depth point), none = geometry only',
                      'M1 / M2 front / the ceiling gap need device counters: undecidable in a scan from before C4 (obsEstimate is a sample, informational only)',
                      'after = clusters without a C4 reject, in rank order: the visible ones within min(scan key limit, C4 key limit), tier-low ones within the scan key limit; relabel and L2 are logged, never applied']}
