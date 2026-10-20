"""Summarise the dev-only detector block of a shared raw room scan (M8-01b field test).

  python3 analyze_raw_scan.py SCAN.json [SCAN2.json ...] [--json]

The raw scan comes from Settings → Ham taramalar → Paylaş. It holds numbers only (no images).
Reports: model and speed, per-class detections, fused clusters and why they would or would not
become items, and the alignment of our 3D points with RoomPlan's own boxes for the classes
RoomPlan also detects (distance from our point to the RoomPlan box footprint and centre).
"""

import argparse
import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

# Our detector class -> RoomPlan object categories it should coincide with.
ROOMPLAN = {
    'sofa': ['sofa'], 'armchair': ['chair', 'sofa'], 'chair': ['chair'], 'table': ['table'],
    'bed': ['bed'], 'wardrobe': ['storage'], 'shelf': ['storage'], 'cabinet': ['storage'],
    'tv_unit': ['storage'], 'refrigerator': ['refrigerator'], 'oven': ['oven', 'stove'],
    'hob': ['stove'], 'dishwasher': ['dishwasher'], 'washing_machine': ['washerdryer'],
    'dryer': ['washerdryer'], 'toilet': ['toilet'], 'bathtub': ['bathtub'], 'sink': ['sink'],
    'television': ['television'],
}


def find_block(node):
    """Return (scan, detector) wherever the capture result sits inside the file."""
    if isinstance(node, dict):
        if isinstance(node.get('detector'), dict) and 'objects' in node:
            return node, node['detector']
        for value in node.values():
            found = find_block(value)
            if found:
                return found
    elif isinstance(node, list):
        for value in node:
            found = find_block(value)
            if found:
                return found
    return None


def object_frame(obj):
    m = obj['transform']  # column-major 4x4
    columns = [m[0:3], m[4:7], m[8:11]]
    origin = m[12:15]
    dims = obj['dimensions']
    return columns, origin, (dims['x'], dims['y'], dims['z'])


def footprint_distance(point, obj):
    """Horizontal distance from point to the object's footprint (0 inside) and to its centre;
    plus whether the point's height is within the box's vertical extent (±10 cm)."""
    columns, origin, (dx, dy, dz) = object_frame(obj)
    rel = [point[i] - origin[i] for i in range(3)]
    local = [sum(rel[i] * columns[axis][i] for i in range(3)) for axis in range(3)]
    outside_x = max(abs(local[0]) - dx / 2, 0.0)
    outside_z = max(abs(local[2]) - dz / 2, 0.0)
    centre = math.hypot(rel[0], rel[2])
    within_height = abs(local[1]) <= dy / 2 + 0.10
    return math.hypot(outside_x, outside_z), centre, within_height


def latency(stats, key):
    value = (stats or {}).get(key) or {}
    fmt = lambda v: '-' if v is None else f'{v:.0f}'
    return f"p50 {fmt(value.get('p50'))} / p95 {fmt(value.get('p95'))} / max {fmt(value.get('max'))} ms"


def analyse(path):
    raw = json.loads(Path(path).read_text())
    found = find_block(raw)
    if not found:
        return dict(file=str(path), error='no detector block (detector was off or this is not a raw scan)')
    scan, det = found
    stats = det.get('stats') or {}
    model = det.get('model') or {}
    detections = det.get('detections') or []
    clusters = det.get('clusters') or []
    per_class = defaultdict(lambda: dict(rows=0, strong=0, max=0.0, placed=0))
    times = []
    for row in detections:
        c = per_class[row.get('cls', '?')]
        c['rows'] += 1
        score = row.get('score') or 0
        c['strong'] += score >= 0.5
        c['max'] = max(c['max'], score)
        c['placed'] += 'placed' in row
        if isinstance(row.get('t'), (int, float)):
            times.append(row['t'])
    objects = scan.get('objects') or []
    alignment, matched_objects = [], set()
    for cluster in clusters:
        categories = ROOMPLAN.get(cluster.get('cls'))
        if not categories:
            continue
        point = cluster.get('processedPosition') or cluster.get('position')
        if not point or len(point) != 3:
            continue
        frame = 'processed' if cluster.get('processedPosition') else 'live'
        candidates = [(index, o) for index, o in enumerate(objects) if o.get('category') in categories]
        if not candidates:
            alignment.append(dict(cls=cluster['cls'], n=cluster.get('n'), roomplan=None, frame=frame))
            continue
        scored = [(footprint_distance(point, o), index, o) for index, o in candidates]
        (foot, centre, height_ok), index, obj = min(scored, key=lambda s: (s[0][0], s[0][1]))
        matched_objects.add(index)
        alignment.append(dict(cls=cluster['cls'], n=cluster.get('n'), maxScore=cluster.get('maxScore'),
                              roomplan=obj.get('category'), footprint_m=round(foot, 3), centre_m=round(centre, 3),
                              height_ok=height_ok, frame=frame))
    covered = {c for values in ROOMPLAN.values() for c in values}
    missed = Counter(o.get('category') for index, o in enumerate(objects)
                     if o.get('category') in covered and index not in matched_objects)
    return dict(
        file=str(path), status=det.get('status'), model=model, fit=det.get('fit'),
        stats=dict(framesSeen=stats.get('framesSeen'), inferred=stats.get('inferred'),
                   skippedBusy=stats.get('skippedBusy'), unplacedTracking=stats.get('unplacedTracking'),
                   modelLoadMs=stats.get('modelLoadMs'), thermalSeconds=stats.get('thermalSeconds'),
                   rowsDropped=dict(frames=stats.get('frameRowsDropped'), detections=stats.get('detectionRowsDropped')),
                   preprocess=latency(stats, 'preprocess'), inference=latency(stats, 'inference'),
                   post=latency(stats, 'post')),
        scan_seconds=round(max(times) - min(times), 1) if len(times) > 1 else None,
        classes=dict(sorted(per_class.items(), key=lambda kv: -kv[1]['strong'])),
        clusters=dict(total=len(clusters), would_mark=sum(1 for c in clusters if c.get('wouldMark')),
                      reasons=dict(Counter(c.get('reason') for c in clusters)),
                      eligible=[dict(cls=c.get('cls'), key=c.get('key'), n=c.get('n'), maxScore=c.get('maxScore'),
                                     surface=c.get('surface'), size=c.get('size'))
                                for c in clusters if c.get('wouldMark')]),
        roomplan_objects=dict(Counter(o.get('category') for o in objects)),
        alignment=alignment,
        alignment_summary=dict(
            pairs=sum(1 for a in alignment if a.get('roomplan')),
            footprint_median_m=statistics.median([a['footprint_m'] for a in alignment if a.get('roomplan')])
            if any(a.get('roomplan') for a in alignment) else None,
            inside_footprint=sum(1 for a in alignment if a.get('roomplan') and a['footprint_m'] == 0),
            no_roomplan_match=[a['cls'] for a in alignment if not a.get('roomplan')],
            roomplan_missed_by_detector=dict(missed)),
    )


def print_report(r):
    print(f"\n=== {r['file']}")
    if 'error' in r:
        print(r['error'])
        return
    m, s = r['model'], r['stats']
    print(f"model {m.get('run_id')} epoch {m.get('epoch')} · {m.get('classCount')} classes · {m.get('computeUnits')} · status {r['status']}")
    print(f"frames seen {s['framesSeen']} · inferred {s['inferred']} · busy-skipped {s['skippedBusy']} · "
          f"unplaced (tracking) {s['unplacedTracking']} · scan ~{r['scan_seconds']} s · model load {s['modelLoadMs']} ms")
    print(f"preprocess {s['preprocess']}\ninference  {s['inference']}\npost       {s['post']}")
    print(f"thermal seconds {s['thermalSeconds']} · rows dropped {s['rowsDropped']}")
    print("\nclass                 rows  ≥0.5  max   placed")
    for name, c in list(r['classes'].items())[:25]:
        print(f"{name[:20]:<20} {c['rows']:>5} {c['strong']:>5} {c['max']:.2f} {c['placed']:>6}")
    cl = r['clusters']
    print(f"\nclusters {cl['total']} · would become items {cl['would_mark']} · reasons {cl['reasons']}")
    for e in cl['eligible']:
        print(f"  item: {e['cls']} → {e['key']} · seen {e['n']}× · max {e['maxScore']:.2f} · {e['surface']} · size {e['size']}")
    print(f"\nRoomPlan objects {r['roomplan_objects']} · fit {r['fit']}")
    a = r['alignment_summary']
    print(f"alignment pairs {a['pairs']} · median distance to RoomPlan footprint {a['footprint_median_m']} m · "
          f"inside footprint {a['inside_footprint']}")
    for row in r['alignment']:
        if row.get('roomplan'):
            print(f"  {row['cls']:<14} ↔ {row['roomplan']:<11} footprint {row['footprint_m']:.2f} m · centre {row['centre_m']:.2f} m · "
                  f"height {'ok' if row['height_ok'] else 'off'} · {row['frame']} · seen {row['n']}×")
    if a['no_roomplan_match']:
        print(f"  detector-only (no RoomPlan box of that kind): {a['no_roomplan_match']}")
    if a['roomplan_missed_by_detector']:
        print(f"  RoomPlan boxes with no detector cluster: {a['roomplan_missed_by_detector']}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('files', nargs='+')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    reports = [analyse(f) for f in args.files]
    if args.json:
        print(json.dumps(reports, indent=1))
    else:
        for r in reports:
            print_report(r)
    sys.exit(0 if all('error' not in r for r in reports) else 1)


if __name__ == '__main__':
    main()
