#!/usr/bin/env python3
"""M9-1d offline replay: what Part A does to an existing raw room scan (stdlib only).

Reads a raw scan JSON (the phone's `RoomScanStore` file) and writes, next to each other, the old and the new view of it:

  * A1   RoomPlan classes no longer produce clusters: cluster count and detector-block bytes before / after (estimate for the
         new replay members, which an old scan does not have).
  * A1b  split ground clusters re-merge (a port of `detectorMergeGroundClusters`) and the size gate (`tiny`): marks before / after.
  * A1c  detector marks inside, or within 0.15 m of, a RoomPlan box get tier `low` (a port of `detectorRoomPlanOverlap`).
  * A2   label vote, APPROXIMATE ("cluster proximity"): an old scan has no camera poses, so the per-frame vote cannot run; this
         mode weights the saved RoomPlan-class clusters near each RoomPlan box. An indication only, never the A2 result.

  * C4   (M9-1d C4, live frame) every false-mark rule of the spec (mirror M1-M6, ceiling lights L1-L4, air conditioner A1-A4) as pass / fail /
         undecidable per cluster, with before / after counts per key and, with --truth, against the owner's ground truth (see `c4.py`).

  * S    (M9-1f B2 scans only) the surface lane: the "Masa/raf üstü" rows the phone saved next to its logged lane clusters, recomputed here
         from the logged clusters (eligibility, the 0.30 m merge, class and row limits, count-only rows from the logged peaks) and compared
         with the phone's rows. The lane never touches `marks` or `clusters`: both report sections are identical with or without it.

  * B    (B-shadow scans only) the depth observations and shadow tracks the phone logged beside the old path: depth availability, the
         near-mode statistics, raw vs smoothed depth, vetoes, the shadow verdict next to the old cluster verdict, and an OFFLINE
         re-run of the tracks and the footprint verdict from the logged observations with other thresholds
         (--depth-radius, --depth-view-move, --depth-view-angle).

It cannot show anything that needs per-frame data (the exact vote, depth, Part B) in a scan that predates the logging. The scan's own numbers are used (class
thresholds, key limits, radii from `detector.settings`). Output: `report.json`, `report.md`, `plan.svg` in --out.

    python3 tools/m9-replay/replay.py SCAN.json [--out DIR]

The Swift maths is the contract; `test_replay.py` carries the same vectors as `RoomDetectorTests.swift` / `RoomObjectVoteTests.swift`.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import defaultdict
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parent))
import c4  # noqa: E402  (the C4 rule port and the offline evaluation)

# Mirrors apps/mobile/src/capture/detectorClasses.ts (ROOM_PLAN_CATEGORIES); test_replay.py checks the parity.
ROOM_PLAN_CATEGORIES = {
    'sofa': ['sofa'], 'armchair': ['sofa', 'chair'], 'chair': ['chair'], 'table': ['table'], 'bed': ['bed'],
    'wardrobe': ['storage'], 'shelf': ['storage'], 'cabinet': ['storage'], 'tv_unit': ['storage'],
    'refrigerator': ['refrigerator'], 'oven': ['oven'], 'dishwasher': ['dishwasher'], 'washing_machine': ['washerdryer'],
    'dryer': ['washerdryer'], 'toilet': ['toilet'], 'bathtub': ['bathtub'], 'television': ['television'],
}
# Mirrors RoomDetectorMath.swift (`detectorLabelOnlyKeys`) and DETECTOR_LABEL_ONLY_KEYS in detectorClasses.ts (parity test).
LABEL_ONLY_KEYS = {'structure.skirting', 'openings.glass_door'}
# Mirrors RoomDetectorMath.swift.
FLAT_KEYS = {'textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track'}
DEFAULT_MIN_SIZE = (0.10, 0.10)
MIN_SIZES = {'textiles.curtain': (0.3, 0.5), 'decor.plant': (0.15, 0.2), 'lighting.ceiling': (0.05, 0.05),
             'lighting.spotlight': (0.05, 0.05), 'lighting.track': (0.05, 0.05)}
GROUND_CAPS = {'decor.plant': 1.5, 'lighting.chandelier': 1.5, 'textiles.rug': 4.0, 'decor.mirror': 1.0,
               'climate.air_conditioner': 0.8, 'climate.radiator': 2.5}
GROUND_CAP_DEFAULT = 2.0
GROUND_GAP = 0.15
RADIUS = {'ceiling': 0.35, 'wall': 0.4, 'floor': 0.6}
OVERLAP_GROW = 0.05
OVERLAP_EDGE = 0.15
VOTE_PROXIMITY = 0.35
# M9-1f B2 surface lane. Mirrors RoomSurfaceLane.swift (`detectorSurfaceLaneClasses`, limits) and detectorClasses.ts
# (`DETECTOR_SURFACE_LANE_CLASSES`); captureSurfaceLane.test.ts and test_replay.py check the parity.
SURFACE_LANE_CLASSES = {'decoration': 6, 'cushion': 6, 'table_lamp': 4, 'small_appliance': 3, 'microwave': 1, 'hob': 1,
                        'trash_can': 2, 'box': 3, 'security_camera': 2, 'smoke_detector': 2}
SURFACE_CLASS_LIMIT_DEFAULT = 4
SURFACE_ROW_LIMIT = 12
SURFACE_MERGE_RADIUS = 0.30
SURFACE_MIN_OBSERVATIONS = 3
SURFACE_PEAK_FRAMES = 5
SURFACE_NO_COUNT_CLASSES = {'decoration', 'box'}


# ---------------------------------------------------------------- cluster model

class Cluster:
    """One saved detector cluster row, in the processed (room) frame."""

    def __init__(self, row: dict, index: int, thresholds: dict, default_threshold: float):
        self.row = row
        self.index = index
        self.cls = row.get('cls', '')
        self.key = row.get('key') or None
        self.surface = row.get('surface', '')
        self.n = int(row.get('n', 0))
        self.max_score = float(row.get('maxScore', 0))
        p = row.get('processedPosition') or row.get('position') or [0, 0, 0]
        self.position = tuple(float(v) for v in p)
        s = row.get('size') or [0, 0]
        self.size = (float(s[0]), float(s[1]))
        self.cluster_id = row.get('clusterId')
        self.threshold = float(thresholds.get(self.cls, default_threshold))
        self.room_plan = row.get('reason') == 'roomPlanDuplicate' or self.cls in ROOM_PLAN_CATEGORIES
        self.merged = False
        self.merged_from = 1

    @property
    def rank(self) -> float:
        return self.max_score * min(self.n, 10)

    def base_reason(self) -> str:
        """`reason()` without the manual-proximity and slot rules (a saved scan has no per-run manual list)."""
        if not self.key:
            return 'unmapped'
        if self.key in LABEL_ONLY_KEYS:
            return 'labelOnly'
        if self.room_plan:
            return 'roomPlanDuplicate'
        if self.n < 3:
            return 'observations'
        if self.max_score < self.threshold:
            return 'score'
        return 'eligible'


def is_tiny(c: Cluster) -> bool:
    if not c.key:
        return False
    mw, mh = MIN_SIZES.get(c.key, DEFAULT_MIN_SIZE)
    return c.size[0] < mw or c.size[1] < mh


def footprint(c: Cluster) -> tuple[float, float]:
    return (c.size[0], c.size[1]) if c.key in FLAT_KEYS else (c.size[0], c.size[0])


def ground_related(a: Cluster, b: Cluster) -> bool:
    pa, pb = a.position, b.position
    if abs(pa[1] - pb[1]) > 0.5:
        return False
    fa, fb = footprint(a), footprint(b)
    dx, dz = abs(pa[0] - pb[0]), abs(pa[2] - pb[2])
    diagonal = max(math.hypot(*fa), math.hypot(*fb))
    if math.hypot(dx, dz) <= max(RADIUS[a.surface], diagonal / 2):
        return True
    tol = GROUND_GAP + 1e-4
    if dx - (fa[0] + fb[0]) / 2 <= tol and dz - (fa[1] + fb[1]) / 2 <= tol:
        return True
    return (dx <= fb[0] / 2 and dz <= fb[1] / 2) or (dx <= fa[0] / 2 and dz <= fa[1] / 2)


def components(count: int, related) -> list[list[int]]:
    parent = list(range(count))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(count):
        for j in range(i + 1, count):
            if related(i, j):
                parent[root(j)] = root(i)
    groups: dict[int, list[int]] = defaultdict(list)
    for i in range(count):
        groups[root(i)].append(i)
    return sorted(groups.values(), key=lambda g: g[0])


def merge_ground(clusters: list[Cluster]) -> tuple[list[Cluster], set[int]]:
    """Port of `detectorMergeGroundClusters`. Returns the clusters (leads replaced by merged copies) and the absorbed indices."""
    clusters = list(clusters)
    absorbed: set[int] = set()
    groups: dict[str, list[tuple[int, bool]]] = {}
    for i, c in enumerate(clusters):
        if not c.key or c.surface not in ('floor', 'ceiling') or c.room_plan:
            continue
        base = c.base_reason()
        whole = base == 'eligible'
        if not whole:
            if base not in ('observations', 'score'):
                continue
            probe_score = 1.0 >= c.threshold  # probe: n = max(3, n), maxScore = 1
            if not probe_score:
                continue
        groups.setdefault(f'{c.key}|{c.surface}', []).append((i, whole))
    order = sorted(range(len(clusters)), key=lambda i: (-clusters[i].rank, i))
    position = {idx: r for r, idx in enumerate(order)}

    def extent(indices):
        xs0, xs1, zs0, zs1 = math.inf, -math.inf, math.inf, -math.inf
        for i in indices:
            p, f = clusters[i].position, footprint(clusters[i])
            xs0, xs1 = min(xs0, p[0] - f[0] / 2), max(xs1, p[0] + f[0] / 2)
            zs0, zs1 = min(zs0, p[2] - f[1] / 2), max(zs1, p[2] + f[1] / 2)
        return xs1 - xs0, zs1 - zs0

    for items in groups.values():
        if len(items) < 2:
            continue
        key = clusters[items[0][0]].key
        cap = GROUND_CAPS.get(key, GROUND_CAP_DEFAULT)

        def fits(indices):
            ex, ez = extent(indices)
            return max(ex, ez) <= cap + 1e-4

        parts: list[list[int]] = []
        for comp in components(len(items), lambda a, b: ground_related(clusters[items[a][0]], clusters[items[b][0]])):
            if len(comp) < 2:
                continue
            idxs = sorted((items[k][0] for k in comp), key=lambda i: position[i])
            if fits(idxs):
                parts.append(idxs)
                continue
            taken: set[int] = set()
            for lead in idxs:
                if lead in taken:
                    continue
                part = [lead]
                taken.add(lead)
                for other in idxs:
                    if other not in taken and ground_related(clusters[lead], clusters[other]) and fits(part + [other]):
                        part.append(other)
                        taken.add(other)
                if len(part) > 1:
                    parts.append(part)
        wholes = {i for i, w in items if w}
        for part in parts:
            n = sum(clusters[i].n for i in part)
            score = max(clusters[i].max_score for i in part)
            lead = next((i for i in part if i in wholes), part[0])
            if n < 3 or score < clusters[lead].threshold:
                continue
            ex, ez = extent(part)
            m = Cluster(clusters[lead].row, lead, {}, clusters[lead].threshold)
            m.cls, m.key, m.surface, m.cluster_id, m.room_plan = (clusters[lead].cls, clusters[lead].key, clusters[lead].surface,
                                                                  clusters[lead].cluster_id, False)
            # Centred on the union extent (x/z), at the lead's height; mirrors `detectorMergeGroundClusters`.
            lp = clusters[lead].position
            cx = (min(clusters[i].position[0] - footprint(clusters[i])[0] / 2 for i in part) + max(clusters[i].position[0] + footprint(clusters[i])[0] / 2 for i in part)) / 2
            cz = (min(clusters[i].position[2] - footprint(clusters[i])[1] / 2 for i in part) + max(clusters[i].position[2] + footprint(clusters[i])[1] / 2 for i in part)) / 2
            m.position, m.n, m.max_score, m.threshold = (cx, lp[1], cz), n, score, clusters[lead].threshold
            flat = m.key in FLAT_KEYS
            m.size = (ex, ez) if flat else (max(ex, ez), max(clusters[i].size[1] for i in part))
            m.merged, m.merged_from = True, len(part)
            clusters[lead] = m
            absorbed.update(i for i in part if i != lead)
    return clusters, absorbed


def plan_ground(clusters: list[Cluster], absorbed: set[int], key_limits: dict, default_limit: int,
                wall_kept_per_key: dict) -> dict[int, str]:
    """Reasons for the non-RoomPlan clusters after the merge: base rule, `tiny`, cross-cluster `duplicate`, per-key `keyLimit`.
    Wall rows keep their saved reason (their duplicate/reflection/opening context is not in the file), except `tiny`."""
    reasons: dict[int, str] = {}
    kept: list[Cluster] = []
    per_key: dict[str, int] = dict(wall_kept_per_key)
    for i in sorted(range(len(clusters)), key=lambda i: (-clusters[i].rank, i)):
        c = clusters[i]
        if c.room_plan:
            reasons[i] = 'roomPlanDuplicate'
            continue
        if i in absorbed:
            reasons[i] = 'merged'
            continue
        if c.surface not in ('floor', 'ceiling'):
            saved = c.row.get('reason', '')
            reasons[i] = 'tiny' if saved == 'eligible' and is_tiny(c) else saved
            continue
        reason = c.base_reason()
        if reason == 'eligible':
            if is_tiny(c):
                reason = 'tiny'
            else:
                family = (c.key or '').split('.')[0]
                if any(k.surface == c.surface and math.dist(k.position, c.position) <= RADIUS[c.surface]
                       and (k.key or '').split('.')[0] == family for k in kept):
                    reason = 'duplicate'
                else:
                    kept.append(c)
                    if per_key.get(c.key, 0) >= key_limits.get(c.key, default_limit):
                        reason = 'keyLimit'
                    else:
                        per_key[c.key] = per_key.get(c.key, 0) + 1
        reasons[i] = reason
    return reasons


# ---------------------------------------------------------------- RoomPlan boxes and the overlap rule

class Box:
    def __init__(self, obj: dict):
        t = obj['transform']
        self.id = obj.get('identifier', '')
        self.category = obj.get('category', '')
        d = obj['dimensions']
        self.size = (float(d['x']), float(d['y']), float(d['z']))
        self.pos = (t[12], t[13], t[14])
        # Columns of the rotation (row-major use: local = R^T (p - pos)).
        self.axes = ((t[0], t[1], t[2]), (t[4], t[5], t[6]), (t[8], t[9], t[10]))

    def local(self, p) -> tuple[float, float, float]:
        d = (p[0] - self.pos[0], p[1] - self.pos[1], p[2] - self.pos[2])
        return tuple(sum(d[k] * a[k] for k in range(3)) for a in self.axes)

    def footprint(self) -> list[tuple[float, float]]:
        ax, az = self.axes[0], self.axes[2]
        hx, hz = self.size[0] / 2, self.size[2] / 2
        return [(self.pos[0] + sx * ax[0] * hx + sz * az[0] * hz, self.pos[2] + sx * ax[2] * hx + sz * az[2] * hz)
                for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


def roomplan_overlap(point, boxes: list[Box]):
    """Port of `detectorRoomPlanOverlap`: ('inside' | 'edge', box id) or None."""
    best = None
    for b in boxes:
        if not all(math.isfinite(v) and v > 0 for v in b.size):
            continue
        local = b.local(point)
        outside = [max(0.0, abs(local[k]) - b.size[k] / 2) for k in range(3)]
        grown = [max(0.0, o - OVERLAP_GROW) for o in outside]
        dist = math.sqrt(sum(o * o for o in outside))
        if math.sqrt(sum(g * g for g in grown)) == 0:
            found = 'inside'
        elif dist <= OVERLAP_EDGE:
            found = 'edge'
        else:
            continue
        if best is None or (found == 'inside' and best[0] == 'edge') or (found == best[0] and dist < best[2]):
            best = (found, b.id, dist)
    return (best[0], best[1]) if best else None


def mark_overlap(mark: dict, boxes: list[Box]):
    key = mark.get('key', '')
    if mark.get('surface') == 'wall' or key in FLAT_KEYS or mark.get('origin') != 'detected':
        return None
    return roomplan_overlap(mark['position'], boxes)


# ---------------------------------------------------------------- approximate label vote

def approximate_votes(clusters: list[Cluster], boxes: list[Box]) -> list[dict]:
    """Mode "cluster proximity": RoomPlan-class clusters with n >= 3 and max score >= 0.7 whose position lies within 0.35 m of
    a box footprint vote for their class (weight n x max score). Compatible classes only win; incompatible ones stay in the
    denominator. Starting rule: share >= 0.6 and at least 3 supporting clusters' observations."""
    votable = [c for c in clusters if c.room_plan and c.key and c.n >= 3 and c.max_score >= 0.7]
    out = []
    for b in boxes:
        if b.size[1] < 0.1:
            continue
        tallies: dict[str, dict] = {}
        for c in votable:
            local = b.local(c.position)
            dx, dz = max(0.0, abs(local[0]) - b.size[0] / 2), max(0.0, abs(local[2]) - b.size[2] / 2)
            if math.hypot(dx, dz) > VOTE_PROXIMITY:
                continue
            t = tallies.setdefault(c.cls, {'cls': c.cls, 'key': c.key, 'weight': 0.0, 'n': 0,
                                           'compatible': b.category in ROOM_PLAN_CATEGORIES.get(c.cls, [])})
            t['weight'] += c.n * c.max_score
            t['n'] += c.n
        total = sum(t['weight'] for t in tallies.values())
        compat = [t for t in tallies.values() if t['compatible']]
        winner = max(compat, key=lambda t: t['weight']) if compat else None
        share = winner['weight'] / total if winner and total else 0.0
        out.append({'id': b.id, 'category': b.category, 'winner': winner['cls'] if winner and share >= 0.6 and winner['n'] >= 3 else None,
                    'winnerClass': winner['cls'] if winner else None, 'share': round(share, 3),
                    'classes': sorted(({'cls': t['cls'], 'weight': round(t['weight'], 1), 'compatible': t['compatible']} for t in tallies.values()),
                                      key=lambda t: -t['weight'])})
    return out


# ---------------------------------------------------------------- bytes

def jsize(value) -> int:
    return len(json.dumps(value, separators=(',', ':')).encode())


def estimated_new_members(scan: dict) -> dict:
    """Sizes the A4 members would have in this scan (poses/camera from the frame count, liveObjects from the real objects)."""
    det = scan['detector']
    frames = len(det.get('frames', []))
    pose = {'t': 1484.769, 'p': [1.234, 1.4, -2.345], 'q': [0.1234, 0.2345, 0.3456, 0.9012], 'tr': 0}
    objects = [{'id': o.get('identifier', ''), 'category': o.get('category', ''), 'transform': [round(v, 4) for v in o['transform']],
                'dimensions': [round(o['dimensions'][k], 3) for k in 'xyz']} for o in scan.get('objects', [])]
    snapshots = min(10, max(1, int(frames / 60)))  # one per 30 s at 2 Hz
    walls = [{'id': w.get('identifier', ''), 'x': 0.0, 'y': 0.0, 'z': 0.0, 'yaw': 0.0, 'width': round(w['dimensions']['x'], 3),
              'height': round(w['dimensions']['y'], 3), 'depth': 0.0} for w in scan.get('walls', [])]
    return {'poses': jsize([pose] * frames), 'camera': 160, 'liveObjects': snapshots * jsize({'t': 30.0, 'objects': objects}) + jsize({'final': True, 'objects': objects}),
            'liveWalls': jsize(walls), 'roomPlanVotes': len(scan.get('objects', [])) * 240}


# ---------------------------------------------------------------- B-shadow (depth observations, tracks, offline re-run)

# Mirrors RoomDepthShadowMath.swift (`RoomDepth`); the scan's own `detector.settings.depth` overrides these when present.
DEPTH_DEFAULTS = {'radius': 0.3, 'viewMoveM': 0.4, 'viewAngleDeg': 12.0, 'lowViews': 3, 'lowSpreadDeg': 20.0, 'highViews': 4,
                  'highSpreadDeg': 25.0, 'residualBase': 0.15, 'residualShare': 0.05, 'minObservations': 3}
DEPTH_MERGE_FACTOR = 1.5   # RoomDepth.mergeFactor; a merged group spans at most 2 x radius x factor (RoomDepth.mergeExtent)
DEPTH_FLOATING_M = 0.3     # RoomDepth.floatingM: the full-box bottom of a FLOOR item must reach the floor within this
DEPTH_KEY_RADIUS = {'curtain': 0.6, 'rug': 0.8, 'mirror': 0.5, 'painting_frame': 0.4, 'radiator': 0.6, 'air_conditioner': 0.4, 'range_hood': 0.4}


def _percentile(values, fraction):
    values = sorted(v for v in values if isinstance(v, (int, float)) and math.isfinite(v))
    if not values:
        return None
    return values[min(len(values) - 1, max(0, math.ceil(len(values) * fraction) - 1))]


def _unit(a, b):
    d = [b[i] - a[i] for i in range(3)]
    n = math.sqrt(sum(v * v for v in d))
    return [v / n for v in d] if n > 1e-9 else None


def _angle_deg(u, v):
    return math.degrees(math.acos(max(-1.0, min(1.0, sum(u[i] * v[i] for i in range(3))))))


def wall_polygon_contains(point_xz, walls: list[dict]) -> bool:
    """Even-odd test against the live wall centre segments (the walls-only polygon of `PlacementRoom`, no floor polygon in a raw scan)."""
    x, y = point_xz
    inside = False
    for w in walls:
        yaw = w.get('yaw', 0.0)
        half = w.get('width', 0.0) / 2
        ax, az = math.cos(yaw) * half, -math.sin(yaw) * half
        (x1, z1), (x2, z2) = (w['x'] - ax, w['z'] - az), (w['x'] + ax, w['z'] + az)
        if (z1 > y) != (z2 > y) and x < (x2 - x1) * (y - z1) / (z2 - z1) + x1:
            inside = not inside
    return inside


def merge_tracks(tracks: list[dict], radius_override=None) -> list[dict]:
    """`roomDepthMergeTracks`: same-class tracks within 1.5 x radius link (single link), but a group's reference points span at most
    2 x 1.5 x radius per axis; an over-wide group splits greedily around its best (largest n) tracks."""
    def radius(t):
        return radius_override if radius_override is not None else DEPTH_KEY_RADIUS.get(t['cls'], DEPTH_DEFAULTS['radius'])

    def related(a, b):
        return math.dist(a['ref'], b['ref']) <= max(radius(a), radius(b)) * DEPTH_MERGE_FACTOR

    def fits(group):
        cap = 2 * radius(group[0]) * DEPTH_MERGE_FACTOR
        return all(max(t['ref'][k] for t in group) - min(t['ref'][k] for t in group) <= cap + 1e-4 for k in range(3))

    out, by_cls = [], {}
    for t in tracks:
        by_cls.setdefault(t['cls'], []).append(t)
    for items in by_cls.values():
        comps = components(len(items), lambda i, j: related(items[i], items[j]))
        for comp in comps:
            members = sorted((items[i] for i in comp), key=lambda t: -t['n'])
            groups = []
            if len(members) == 1 or fits(members):
                groups = [members]
            else:
                taken: set[int] = set()
                for lead in members:
                    if id(lead) in taken:
                        continue
                    part = [lead]
                    taken.add(id(lead))
                    for other in members:
                        if id(other) not in taken and related(lead, other) and fits(part + [other]):
                            part.append(other)
                            taken.add(id(other))
                    groups.append(part)
            for g in groups:
                lead = g[0]
                for other in g[1:]:
                    lead['n'] += other['n']
                    lead['maxScore'] = max(lead['maxScore'], other['maxScore'])
                    lead['points'] += other['points']
                    lead['depths'] += other['depths']
                    lead['bottoms'] += other['bottoms']
                    for v in other['views']:
                        if all(math.dist(w['cam'], v['cam']) >= DEPTH_DEFAULTS['viewMoveM'] or _angle_deg(w['ray'], v['ray']) >= DEPTH_DEFAULTS['viewAngleDeg'] for w in lead['views']):
                            lead['views'].append(v)
                lead['ref'] = [sorted(c)[len(c) // 2] for c in zip(*lead['points'])]
                out.append(lead)
    return out


def retrack(observations: list[dict], radius=None, move_m=None, angle_deg=None, min_obs=None, floor=None) -> list[dict]:
    """The B2 tracks again from the logged depth observations (vetoed ones excluded), with other thresholds. Views use the direction
    from the camera to the observation's world point (the saved rows keep no box-centre ray), an approximation of the phone's."""
    radius_override, move, angle = radius, DEPTH_DEFAULTS['viewMoveM'] if move_m is None else move_m, DEPTH_DEFAULTS['viewAngleDeg'] if angle_deg is None else angle_deg
    tracks: list[dict] = []
    for o in observations:
        if o.get('veto') or 'position' not in o or 'cam' not in o or o.get('reason') != 'ok':
            continue
        p = o['position']
        limit = radius_override if radius_override is not None else DEPTH_KEY_RADIUS.get(o['cls'], DEPTH_DEFAULTS['radius'])
        best = None
        for t in tracks:
            if t['cls'] != o['cls']:
                continue
            d = math.dist(t['ref'], p)
            if d <= limit and (best is None or d < best[1]):
                best = (t, d)
        if best is None:
            best = ({'cls': o['cls'], 'points': [], 'views': [], 'n': 0, 'maxScore': 0.0, 'ref': p, 'depths': [], 'bottoms': []}, 0)
            tracks.append(best[0])
        t = best[0]
        t['n'] += 1
        t['maxScore'] = max(t['maxScore'], o.get('score', 0.0))
        t['points'].append(p)
        t['depths'].append(o.get('d', 0.0))
        if 'bottomY' in o:
            t['bottoms'].append(o['bottomY'])
        t['ref'] = [sorted(c)[len(c) // 2] for c in zip(*t['points'])]
        ray = _unit(o['cam'], p)
        if ray and all(math.dist(v['cam'], o['cam']) >= move or _angle_deg(v['ray'], ray) >= angle for v in t['views']):
            t['views'].append({'cam': o['cam'], 'ray': ray})
    out = []
    minimum = DEPTH_DEFAULTS['minObservations'] if min_obs is None else min_obs
    for t in merge_tracks(tracks, radius_override):
        views = t['views']
        spread = max((_angle_deg(a['ray'], b['ray']) for i, a in enumerate(views) for b in views[i + 1:]), default=0.0)
        med = t['ref']
        residual = math.sqrt(sum(math.dist(p, med) ** 2 for p in t['points']) / len(t['points']))
        depth = _percentile(t['depths'], 0.5) or 0.0
        limit = max(DEPTH_DEFAULTS['residualBase'], DEPTH_DEFAULTS['residualShare'] * depth)
        out.append({'cls': t['cls'], 'n': t['n'], 'views': len(views), 'spreadDeg': round(spread, 1), 'residualM': round(residual, 3),
                    'residualLimitM': round(limit, 3), 'position': [round(v, 3) for v in med], 'enough': t['n'] >= minimum,
                    'low': len(views) < DEPTH_DEFAULTS['lowViews'] or spread < DEPTH_DEFAULTS['lowSpreadDeg'] or residual > limit,
                    'rejectedByResidual': residual > 2 * limit,
                    'floating': floor is not None and bool(t['bottoms']) and abs(_percentile(t['bottoms'], 0.5) - floor) > DEPTH_FLOATING_M})
    return out


def depth_shadow(scan: dict, radius=None, move_m=None, angle_deg=None) -> dict | None:
    """Summary of the B-shadow members of a raw scan (None for a scan without them)."""
    det = scan.get('detector', {})
    observations, tracks = det.get('observations'), det.get('depthTracks')
    if observations is None and tracks is None:
        return None
    observations, tracks = observations or [], tracks or []
    stats = det.get('stats', {})
    reasons: dict = {}
    vetoes: dict = {}
    for o in observations:
        reasons[o.get('reason', '?')] = reasons.get(o.get('reason', '?'), 0) + 1
        if o.get('veto'):
            vetoes[o['veto']] = vetoes.get(o['veto'], 0) + 1
    deltas = [abs(o['d'] - o['alt']['d']) for o in observations if o.get('reason') == 'ok' and o.get('alt') and 'reason' not in o['alt']]
    by_class: dict = {}
    for o in observations:
        if o.get('reason') == 'ok':
            by_class.setdefault(o['cls'], []).append(o)
    near = {cls: {'n': len(rows), 'dP50': round(_percentile([r['d'] for r in rows], 0.5), 3), 'nearShareP50': round(_percentile([r['nearShare'] for r in rows], 0.5), 3),
                  'q50MinusD': round(_percentile([r['q50'] - r['d'] for r in rows], 0.5), 3)} for cls, rows in sorted(by_class.items())}
    verdicts: dict = {}
    tiers: dict = {}
    placements: dict = {}
    for t in tracks:
        verdicts[t.get('reason', '?')] = verdicts.get(t.get('reason', '?'), 0) + 1
        placements[t.get('placement', '?')] = placements.get(t.get('placement', '?'), 0) + 1
        if t.get('tier'):
            tiers[t['tier']] = tiers.get(t['tier'], 0) + 1
    # Old path vs shadow: the same object by the logged `old` match.
    both = agree = shadow_only = 0
    disagreements = []
    for t in tracks:
        old = t.get('old')
        if old is None:
            shadow_only += 1 if t.get('reason') == 'eligible' else 0
            continue
        both += 1
        if (old['reason'] == 'eligible') == (t.get('reason') == 'eligible'):
            agree += 1
        else:
            disagreements.append({'cls': t['cls'], 'old': old['reason'], 'shadow': t.get('reason'), 'distanceM': old['distanceM'], 'position': t['position']})
    old_clusters = [c for c in det.get('clusters', []) if c.get('reason') == 'eligible' and c.get('position')]
    unmatched_old = [c for c in old_clusters if not any(t['cls'] == c['cls'] and math.hypot(t['position'][0] - c['position'][0], t['position'][2] - c['position'][2]) <= 1.5 for t in tracks)]
    walls = det.get('liveWalls') or []
    floor = min((w['y'] - w['height'] / 2 for w in walls), default=None)
    re_tracks = retrack(observations, radius=radius, move_m=move_m, angle_deg=angle_deg, floor=floor)
    outside = [t for t in re_tracks if walls and not wall_polygon_contains((t['position'][0], t['position'][2]), walls)]
    return {
        'depthStats': stats.get('depth'), 'trackStats': stats.get('tracks'),
        'bytes': {'observations': jsize(observations), 'depthTracks': jsize(tracks), 'observationRows': len(observations), 'trackRows': len(tracks)},
        'observations': {'reasons': reasons, 'vetoes': vetoes, 'nearMode': near,
                         'rawVsSmoothedM': {'n': len(deltas), 'p50': _percentile(deltas, 0.5), 'p95': _percentile(deltas, 0.95)}},
        'tracks': {'reasons': verdicts, 'tiers': tiers, 'placements': placements},
        'oldVsShadow': {'matched': both, 'agree': agree, 'shadowEligibleWithoutOld': shadow_only, 'oldEligibleWithoutTrack': len(unmatched_old),
                        'disagreements': disagreements[:20]},
        'offline': {'tracks': len(re_tracks), 'enough': sum(1 for t in re_tracks if t['enough']),
                    'highCandidates': sum(1 for t in re_tracks if t['enough'] and not t['low']),
                    'rejectedByResidual': sum(1 for t in re_tracks if t['rejectedByResidual']),
                    'outsideWalls': len(outside), 'floating': sum(1 for t in re_tracks if t['floating']), 'note': 'walls-only footprint, rays from camera to point; thresholds: radius %s, view move %s m, view angle %s deg' % (
                        radius if radius is not None else 'per key', DEPTH_DEFAULTS['viewMoveM'] if move_m is None else move_m,
                        DEPTH_DEFAULTS['viewAngleDeg'] if angle_deg is None else angle_deg)},
    }


# ---------------------------------------------------------------- the replay

def surface_lane(scan: dict) -> dict | None:
    """Recompute the surface lane's rows from the logged lane clusters (`detector.surfaceClusters`) and the logged peaks
    (`detector.stats.surfaceLane.peaks`), and compare them with the rows the phone saved (`surfaceSuggestions`). A port of
    `detectorSurfaceSelect`; `None` for a scan without the lane."""
    det = scan.get('detector') or {}
    logged = det.get('surfaceClusters')
    saved = scan.get('surfaceSuggestions')
    if logged is None and saved is None:
        return None
    logged = logged or []
    settings = det.get('settings', {})
    thresholds = {k: float(v) for k, v in settings.get('markThresholds', {}).items()}
    default_threshold = float(settings.get('markScore', 0.7))
    peaks = ((det.get('stats') or {}).get('surfaceLane') or {}).get('peaks') or {}
    rows = [r for r in logged if r.get('cls') in SURFACE_LANE_CLASSES]

    def rank(r):
        return float(r.get('maxScore', 0)) * min(int(r.get('n', 0)), 10)

    candidates = [i for i, r in enumerate(rows) if int(r.get('n', 0)) >= SURFACE_MIN_OBSERVATIONS
                  and float(r.get('maxScore', 0)) >= thresholds.get(r['cls'], default_threshold)]
    candidates.sort(key=lambda i: (-rank(rows[i]), i))
    absorbed, leads = set(), []
    for pos, i in enumerate(candidates):
        if i in absorbed:
            continue
        n, score = int(rows[i]['n']), float(rows[i]['maxScore'])
        for j in candidates[pos + 1:]:
            if j in absorbed or rows[j]['cls'] != rows[i]['cls']:
                continue
            if math.dist(rows[i]['position'], rows[j]['position']) <= SURFACE_MERGE_RADIUS:
                absorbed.add(j)
                n += int(rows[j]['n'])
                score = max(score, float(rows[j]['maxScore']))
        leads.append((i, n, score))
    kept: dict[str, list] = {}
    for i, n, score in leads:
        cls = rows[i]['cls']
        if len(kept.setdefault(cls, [])) < SURFACE_LANE_CLASSES.get(cls, SURFACE_CLASS_LIMIT_DEFAULT):
            kept[cls].append({'id': rows[i]['id'], 'rank': score * min(n, 10), 'observations': n})
    classes = sorted(kept, key=lambda c: (-kept[c][0]['rank'], c))
    result = [{'cls': c, 'count': len(kept[c]), 'approx': False, 'ids': [x['id'] for x in kept[c]]} for c in classes]
    count_only = sorted(((c, p) for c, p in peaks.items() if c in SURFACE_LANE_CLASSES and c not in kept and int(p.get('count', 0)) >= 1
                         and int(p.get('frames', 0)) >= SURFACE_PEAK_FRAMES), key=lambda cp: (-int(cp[1]['count']), cp[0]))
    result += [{'cls': c, 'count': 0 if c in SURFACE_NO_COUNT_CLASSES else int(p['count']), 'approx': True, 'ids': []} for c, p in count_only]
    result = result[:SURFACE_ROW_LIMIT]
    phone = [{'cls': r.get('cls'), 'count': r.get('count'), 'approx': r.get('approx'), 'ids': [i.get('id') for i in r.get('items', [])]} for r in (saved or [])]
    mismatches = [{'index': i, 'replay': a, 'phone': b} for i, (a, b) in enumerate(zip(result, phone)) if a != b]
    if len(result) != len(phone):
        mismatches.append({'rows': {'replay': len(result), 'phone': len(phone)}})
    return {'clusters': len(rows), 'rows': result, 'phoneRows': len(phone), 'matchesPhone': not mismatches and saved is not None, 'mismatches': mismatches,
            'allowlistOutside': sorted({r.get('cls') for r in logged if r.get('cls') not in SURFACE_LANE_CLASSES})}


def replay(scan: dict, depth_options: dict | None = None, truth: dict | None = None) -> dict:
    det = scan['detector']
    settings = det.get('settings', {})
    thresholds = {k: float(v) for k, v in settings.get('markThresholds', {}).items()}
    default_threshold = float(settings.get('markScore', 0.7))
    key_limits = settings.get('keyLimits', {})
    default_limit = int(settings.get('keyLimitDefault', 6))
    rows = det.get('clusters', [])
    clusters = [Cluster(r, i, thresholds, default_threshold) for i, r in enumerate(rows)]
    boxes = [Box(o) for o in scan.get('objects', [])]
    marks = [m for m in scan.get('marks', []) if m.get('origin') == 'detected']
    old_ids = {m.get('clusterId'): m for m in marks}

    # A1: no RoomPlan-class clusters.
    non_rp = [c for c in clusters if not c.room_plan]
    rp_rows = [r for r, c in zip(rows, clusters) if c.room_plan]
    rp_detection_rows = [r for r in det.get('detections', []) if r.get('cls') in ROOM_PLAN_CATEGORIES]

    # A1b: re-merge + tiny on a fresh index space of the remaining clusters.
    remaining = [Cluster(c.row, i, thresholds, default_threshold) for i, c in enumerate(non_rp)]
    merged, absorbed = merge_ground(remaining)
    wall_kept: dict[str, int] = defaultdict(int)
    for c in remaining:
        if c.surface == 'wall' and c.row.get('reason') == 'eligible':
            wall_kept[c.key] += 1
    reasons = plan_ground(merged, absorbed, key_limits, default_limit, wall_kept)
    new_marks = [merged[i] for i in sorted(reasons) if reasons[i] == 'eligible']
    old_marks_set = {c.cluster_id for c in remaining if c.row.get('reason') == 'eligible'}
    new_marks_set = {c.cluster_id for c in new_marks}

    # A1c on the new marks (processed coordinates; the mark rows carry them, merged marks use the lead's saved position).
    flagged = []
    for c in new_marks:
        # The saved mark's own (reseated) position when the lead was a mark and unmerged; the cluster's processed position otherwise.
        mark = old_ids.get(c.cluster_id) or {'key': c.key, 'surface': c.surface, 'origin': 'detected', 'position': list(c.position)}
        if c.merged:  # the merged box has a new centre: take it, with the lead mark's own (reseated) height
            mark = dict(mark, position=[c.position[0], mark['position'][1], c.position[2]])
        hit = mark_overlap(mark, boxes)
        if hit:
            flagged.append({'clusterId': c.cluster_id, 'key': c.key, 'cls': c.cls, 'surface': c.surface, 'n': c.n, 'overlap': hit[0],
                            'boxId': hit[1], 'position': [round(v, 3) for v in mark['position']]})
    old_flagged = []
    for m in marks:
        hit = mark_overlap(m, boxes)
        if hit:
            old_flagged.append({'clusterId': m.get('clusterId'), 'key': m.get('key'), 'overlap': hit[0], 'boxId': hit[1]})

    merged_groups = []
    for i, c in enumerate(merged):
        if c.merged:
            merged_groups.append({'clusterId': c.cluster_id, 'key': c.key, 'surface': c.surface, 'n': c.n, 'mergedFrom': c.merged_from,
                                  'size': [round(v, 3) for v in c.size]})
    tiny = [{'clusterId': c.cluster_id, 'key': c.key, 'surface': c.surface, 'n': c.n, 'size': [round(v, 3) for v in c.size]}
            for i, c in enumerate(merged) if reasons.get(i) == 'tiny']

    before_bytes = jsize(det)
    removed_clusters = jsize(rp_rows)
    new_members = estimated_new_members(scan)
    after_estimate = before_bytes - removed_clusters + sum(new_members.values())
    by_key = lambda marks_: dict(sorted(_count(m for m in marks_)))
    return {
        'scan': {'objects': len(boxes), 'walls': len(scan.get('walls', [])), 'frames': len(det.get('frames', [])),
                 'detectionRows': len(det.get('detections', [])), 'detectionRowsDropped': det.get('stats', {}).get('detectionRowsDropped')},
        'clusters': {'before': len(clusters), 'roomPlanClasses': len(rp_rows), 'after': len(non_rp),
                     'roomPlanShare': round(len(rp_rows) / max(1, len(clusters)), 3)},
        'bytes': {'detectorBlockBefore': before_bytes, 'roomPlanClusterRows': removed_clusters,
                  'roomPlanDetectionRows': len(rp_detection_rows), 'roomPlanDetectionRowBytes': jsize(rp_detection_rows),
                  'newMembersEstimate': new_members, 'detectorBlockAfterEstimate': after_estimate,
                  'ceiling': 1_000_000, 'note': 'after = before - RoomPlan cluster rows + estimated A4 members; RoomPlan detection rows move to voteRows'},
        'marks': {'before': len(marks), 'after': len(new_marks), 'beforeByKey': by_key(m.get('key') for m in marks),
                  'afterByKey': by_key(c.key for c in new_marks),
                  'removed': sorted(old_marks_set - new_marks_set, key=str), 'added': sorted(new_marks_set - old_marks_set, key=str)},
        'groundMerge': {'groups': len(merged_groups), 'absorbedClusters': len(absorbed), 'merged': merged_groups},
        'tiny': {'count': len(tiny), 'clusters': tiny},
        'overlap': {'flaggedAfter': len(flagged), 'flaggedBefore': len(old_flagged), 'inside': sum(1 for f in flagged if f['overlap'] == 'inside'),
                    'edge': sum(1 for f in flagged if f['overlap'] == 'edge'), 'marks': flagged},
        'votesApproximate': approximate_votes(clusters, boxes),
        'depthShadow': depth_shadow(scan, **(depth_options or {})),
        'surfaceLane': surface_lane(scan),
        'c4': c4.evaluate_scan(scan, truth),
        'cannotShow': ['exact A2 vote (no camera poses, intrinsics or live object list in the file)',
                       'any Part B depth result' if depth_shadow(scan, **(depth_options or {})) is None else 'a Part B result that acts on marks (B-live): the logged tracks are shadow only',
                       'the 4,508 detection rows dropped by the old row cap'],
        '_state': {'clusters': clusters, 'merged': merged, 'reasons': reasons, 'flagged': {f['clusterId'] for f in flagged}, 'flaggedBefore': {f['clusterId'] for f in old_flagged}},
    }


def _count(values):
    out: dict = {}
    for v in values:
        out[v] = out.get(v, 0) + 1
    return out.items()


# ---------------------------------------------------------------- output

def svg(scan: dict, result: dict) -> str:
    boxes = [Box(o) for o in scan.get('objects', [])]
    pts = []
    walls = []
    for w in scan.get('walls', []):
        t, d = w['transform'], w['dimensions']
        ax = (t[0], t[2])
        c = (t[12], t[14])
        h = d['x'] / 2
        a, b = (c[0] - ax[0] * h, c[1] - ax[1] * h), (c[0] + ax[0] * h, c[1] + ax[1] * h)
        walls.append((a, b))
        pts += [a, b]
    for b in boxes:
        pts += b.footprint()
    if not pts:
        return '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'
    x0, x1 = min(p[0] for p in pts) - 1, max(p[0] for p in pts) + 1
    z0, z1 = min(p[1] for p in pts) - 1, max(p[1] for p in pts) + 1
    scale = 55.0
    w_px, h_px = (x1 - x0) * scale, (z1 - z0) * scale

    def px(p):
        return (p[0] - x0) * scale, (p[1] - z0) * scale

    def panel(dx, title, marks, flagged_ids, removed_ids):
        out = [f'<g transform="translate({dx},30)"><text x="0" y="-10" font-size="14" font-family="sans-serif" fill="#222">{escape(title)}</text>']
        for a, b in walls:
            (ax, ay), (bx, by) = px(a), px(b)
            out.append(f'<line x1="{ax:.1f}" y1="{ay:.1f}" x2="{bx:.1f}" y2="{by:.1f}" stroke="#555" stroke-width="4"/>')
        for box in boxes:
            poly = ' '.join('%.1f,%.1f' % px(p) for p in box.footprint())
            out.append(f'<polygon points="{poly}" fill="#e7ecf3" stroke="#9aa7b8" stroke-width="1"><title>{escape(box.category)}</title></polygon>')
        for m in marks:
            x, y = px((m['position'][0], m['position'][2]))
            cid = m.get('clusterId')
            colour = '#d9822b' if cid in flagged_ids else '#2e7d32'
            if cid in removed_ids:
                out.append(f'<g stroke="#c62828" stroke-width="2"><line x1="{x-5:.1f}" y1="{y-5:.1f}" x2="{x+5:.1f}" y2="{y+5:.1f}"/>'
                           f'<line x1="{x-5:.1f}" y1="{y+5:.1f}" x2="{x+5:.1f}" y2="{y-5:.1f}"/></g>')
            else:
                out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="5" fill="{colour}" fill-opacity="0.8"><title>{escape(str(m.get("key")))} n={m.get("n")}</title></circle>')
        out.append('</g>')
        return ''.join(out)

    old_marks = [m for m in scan.get('marks', []) if m.get('origin') == 'detected']
    state = result['_state']
    new_marks = []
    for i in sorted(state['reasons']):
        if state['reasons'][i] == 'eligible':
            c = state['merged'][i]
            new_marks.append({'clusterId': c.cluster_id, 'key': c.key, 'n': c.n, 'position': list(c.position)})
    removed = set(result['marks']['removed'])
    legend = ('<text x="8" y="%d" font-size="11" font-family="sans-serif" fill="#444">green: mark; orange: inside/next to a RoomPlan box (low tier); '
              'red x: removed by A1b (absorbed or tiny); grey: RoomPlan boxes</text>') % (h_px + 52)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{2 * w_px + 30:.0f}" height="{h_px + 70:.0f}" viewBox="0 0 {2 * w_px + 30:.0f} {h_px + 70:.0f}">'
            f'<rect width="100%" height="100%" fill="#fff"/>'
            + panel(5, 'before: saved detector marks (%d)' % len(old_marks), old_marks, state['flaggedBefore'], removed)
            + panel(w_px + 25, 'after A1b + A1c: marks (%d)' % len(new_marks), new_marks, state['flagged'], set())
            + legend + '</svg>')


def c4_markdown(c: dict | None) -> list:
    if not c:
        return []
    if not c.get('available'):
        return ['', '## C4 false marks', '', f"- not available: {c.get('reason')}", '']
    lines = ['', '## C4 false marks (M9-1d, would-mark, live frame; the scan\'s own marks are unchanged)', '',
             f"- frame: {c['frame']}; ceiling {c['ceiling']} m, floor {c['floor']} m (from `liveWalls`); {c['liveObjects']} final live RoomPlan boxes; "
             f"{c['openings']} parent-bound openings re-seated on live walls ({c['openingsUnparented']} without a parent skipped); "
             f"device counters in the file: {'yes' if c['counters'] else 'no (a scan from before C4)'}", '']
    lines += ['| key | before | after (C4 would-mark) | of which tier low | truth | kept real | kept false | real lost | rejected (old eligible) |', '|---|---|---|---|---|---|---|---|---|']
    for key, e in c['byKey'].items():
        rej = ', '.join(f"{k} {','.join(v)}" for k, v in e['rejected'].items()) or '-'
        lines.append(f"| {key} | {e['before']} | {e['after']} | {e['afterTierLow']} | {e.get('truth', '-')} | {','.join(e.get('truePositive', [])) or '-'} | "
                     f"{','.join(e.get('falsePositive', [])) or '-'} | {','.join(e.get('lostReal', [])) or '-'} | {rej} |")
    lines += ['', '### Gates (pass / fail / undecidable over the clusters that reach the C4 rules)', '']
    for gate, n in c['gates'].items():
        lines.append(f"- {gate}: {n['pass']} / {n['fail']} / {n['undecidable']}" + (f" (+ {n['conflict']} in a conflict group)" if n.get('conflict') else ''))
    lines += ['', f"### \"Hangisi?\" conflict groups (rev 2.5 / 2.6; nothing is rejected): {len(c.get('conflictGroups', []))}", '']
    alt = c.get('alt') or {}
    lines.append(f"- second-choice data (rev 2.6): {alt.get('detectionRowsWithAlt', 0)} detection rows with `alt`, {alt.get('clustersWithAlternatives', 0)} clusters with `alternatives`"
                 + ('' if alt.get('decidable') else ' (none: a scan from before rev 2.6, the confusable pairs are undecidable and change nothing)'))
    for g in c.get('conflictGroups', []):
        lines.append(f"- `{g['group']}` {g['rule']}: " + ', '.join(f"{m['key']} {m['id']} n={m['n']}{' [default]' if m['default'] else ''}"
                     + (f" alt {','.join(m['alternatives'])}, preselect {m['defaultCls']} ({m['decidedBy']})" if m.get('defaultCls') else '') for m in g['members']))
    lines += ['', '### Per cluster (old reason -> C4 would-reason)', '']
    for row in c['rows']:
        if row['old'] not in ('eligible', 'keyLimit', 'limit') and not row['truth']:
            continue
        w = row['would']
        extra = f" tier low {w.get('tierReasons')}" if w.get('tier') else (f" ({','.join(w['tierReasons'])})" if w.get('tierReasons') else '')
        est = f"; obs estimate {row['obsEstimate']}" if row.get('obsEstimate') else ''
        lines.append(f"- `{row['id']}` {row['key']} n={row['n']} old `{row['old']}` -> `{w['reason']}`{extra}{' [owner: real]' if row['truth'] else ''}; "
                     f"evidence {row['evidence']}; gates {w['gates']}{est}")
    lines += [''] + [f'- {n}' for n in c['notes']] + ['']
    return lines


def markdown(result: dict) -> str:
    r = result
    lines = ['# M9-1d replay (Part A on an existing scan)', '',
             '## Clusters and bytes (A1)', '',
             f"- clusters: {r['clusters']['before']} before, {r['clusters']['after']} after A1 "
             f"({r['clusters']['roomPlanClasses']} RoomPlan-class clusters removed, {r['clusters']['roomPlanShare']:.0%})",
             f"- detector block: {r['bytes']['detectorBlockBefore']:,} B before; RoomPlan cluster rows {r['bytes']['roomPlanClusterRows']:,} B removed; "
             f"estimated A4 members +{sum(r['bytes']['newMembersEstimate'].values()):,} B; after (estimate) {r['bytes']['detectorBlockAfterEstimate']:,} B (ceiling 1,000,000)",
             f"- the {r['bytes']['roomPlanDetectionRows']} saved RoomPlan-class detection rows ({r['bytes']['roomPlanDetectionRowBytes']:,} B) move to `voteRows`", '',
             '## Marks (A1b, A1c)', '',
             f"- detector marks: {r['marks']['before']} before, {r['marks']['after']} after",
             f"- ground re-merge: {r['groundMerge']['groups']} merged group(s), {r['groundMerge']['absorbedClusters']} cluster(s) absorbed",
             f"- `tiny` (size gate): {r['tiny']['count']}",
             f"- inside or next to a RoomPlan box (A1c, tier low): {r['overlap']['flaggedAfter']} after "
             f"({r['overlap']['inside']} inside, {r['overlap']['edge']} edge); the saved marks have {r['overlap']['flaggedBefore']}", '']
    for title, rows in (('Merged', r['groundMerge']['merged']), ('Tiny', r['tiny']['clusters']), ('Flagged (low tier)', r['overlap']['marks'])):
        if rows:
            lines += [f'### {title}', ''] + [f"- `{json.dumps(row)}`" for row in rows] + ['']
    lines += ['## Approximate label votes (cluster proximity, indication only)', '']
    for v in r['votesApproximate']:
        top = ', '.join(f"{c['cls']} {c['weight']}{'' if c['compatible'] else ' (incompatible)'}" for c in v['classes'][:3]) or 'no clusters'
        lines.append(f"- {v['category']} `{v['id'][:8]}`: winner {v['winner'] or '-'} (share {v['share']}); {top}")
    lines += c4_markdown(r.get('c4'))
    lane = r.get('surfaceLane')
    if lane:
        lines += ['', '## Surface lane (M9-1f B2; logged beside the marks, never a mark)', '',
                  f"- lane clusters logged: {lane['clusters']}; rows recomputed {len(lane['rows'])}, saved by the phone {lane['phoneRows']}; "
                  f"{'identical' if lane['matchesPhone'] else 'DIFFERENT: ' + json.dumps(lane['mismatches'])}"]
        lines += [f"- {row['cls']}: {'~' if row['approx'] else 'x'}{row['count']} ({len(row['ids'])} item(s))" for row in lane['rows']]
    d = r.get('depthShadow')
    if d:
        ds = d['depthStats'] or {}
        lines += ['', '## Depth shadow (B-shadow, logged beside the old path; no mark was changed)', '',
                  f"- depth delivered: {ds.get('framesWithSceneDepth')} / {ds.get('frames')} frames raw, {ds.get('framesWithSmoothed')} smoothed; map {ds.get('width')}x{ds.get('height')}; copy failures {ds.get('copyFailed')}",
                  f"- observations: {d['bytes']['observationRows']} rows ({d['bytes']['observations']:,} B), by reason {d['observations']['reasons']}, vetoed {d['observations']['vetoes']}",
                  f"- raw vs smoothed depth: {d['observations']['rawVsSmoothedM']}",
                  f"- shadow tracks: {d['bytes']['trackRows']} rows ({d['bytes']['depthTracks']:,} B); verdicts {d['tracks']['reasons']}; tiers {d['tracks']['tiers']}; placement {d['tracks']['placements']}",
                  f"- old vs shadow: {d['oldVsShadow']['matched']} matched, {d['oldVsShadow']['agree']} agree; old eligible without a track {d['oldVsShadow']['oldEligibleWithoutTrack']}; "
                  f"shadow eligible without an old cluster {d['oldVsShadow']['shadowEligibleWithoutOld']}",
                  f"- offline re-run: {d['offline']['tracks']} tracks, {d['offline']['enough']} with >= 3 observations, {d['offline']['highCandidates']} high candidates, "
                  f"{d['offline']['outsideWalls']} outside the walls ({d['offline']['note']})", '']
        for cls, v in d['observations']['nearMode'].items():
            lines.append(f"- near mode `{cls}`: n {v['n']}, depth p50 {v['dP50']} m, near share p50 {v['nearShareP50']}, median minus near {v['q50MinusD']} m")
        for row_ in d['oldVsShadow']['disagreements']:
            lines.append(f"- disagreement: `{json.dumps(row_)}`")
    lines += ['', '## Cannot be shown from this file', ''] + [f'- {c}' for c in r['cannotShow']]
    return '\n'.join(lines) + '\n'


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('scan', type=Path)
    parser.add_argument('--out', type=Path, default=Path('m9-replay-out'))
    parser.add_argument('--depth-radius', type=float, help='B2 track radius in metres for the offline re-run (default: per key, 0.3)')
    parser.add_argument('--depth-view-move', type=float, help='camera movement that makes a new view, metres (default 0.4)')
    parser.add_argument('--truth', type=Path, help='owner ground truth JSON for C4 ({counts: {key: n}, clusters: {key: [cluster id prefixes]}}); '
                        'default: truth/<scan name>.json next to this script when it exists')
    parser.add_argument('--c4-set', action='append', default=[], metavar='NAME=VALUE',
                        help='what-if: override a C4 threshold constant of c4.py (e.g. FIXTURE_REACH=0.6); the device thresholds are the Swift constants')
    parser.add_argument('--depth-view-angle', type=float, help='ray turn that makes a new view, degrees (default 12)')
    args = parser.parse_args(argv)
    scan = json.loads(args.scan.read_text(encoding='utf-8'))
    if 'detector' not in scan:
        print('scan has no detector block', file=sys.stderr)
        return 2
    truth_path = args.truth or Path(__file__).resolve().parent / 'truth' / f'{args.scan.stem}.json'
    truth = json.loads(truth_path.read_text(encoding='utf-8')) if truth_path.exists() else None
    for item in args.c4_set:
        name, _, value = item.partition('=')
        if not hasattr(c4, name):
            parser.error(f'unknown C4 constant {name}')
        setattr(c4, name, float(value))
    result = replay(scan, {'radius': args.depth_radius, 'move_m': args.depth_view_move, 'angle_deg': args.depth_view_angle}, truth)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / 'plan.svg').write_text(svg(scan, result), encoding='utf-8')
    (args.out / 'report.md').write_text(markdown(result), encoding='utf-8')
    public = {k: v for k, v in result.items() if k != '_state'}
    (args.out / 'report.json').write_text(json.dumps(public, indent=2, sort_keys=True), encoding='utf-8')
    print(markdown(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
