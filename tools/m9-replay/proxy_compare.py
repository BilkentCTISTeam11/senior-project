#!/usr/bin/env python3
"""M9-7b P1 offline compare: the 3D proxy boxes a phone logged next to its ray boxes (`detector.clusters[].proxy` of a raw scan, written only by a build with the
shadow switch on) against the owner's tape measurements (spec M9-7b section 5), per item and per class group, with the P2 switch-on targets (stdlib only).

    python3 tools/m9-replay/proxy_compare.py SCAN.json TRUTH.json [--json OUT.json]

TRUTH.json:  {"items": [{"id": "radiator-1", "key": "climate.radiator", "clusterId": "<prefix, optional>", "near": [x, y, z] (live world, optional),
              "size": [w, h, d], "bottom": 0.12, "top": null, "center": [x, y, z] (optional), "yawDeg": null, "notes": "free text"}]}
  * `size` is the tape size (m): w, h and d (a wall item's standoff, a floor item's depth, a ceiling item's second diameter); any entry may be null.
  * `bottom` is the bottom height above the floor (a podium item: the podium height); for a ceiling item give `top` = null and `size[1]` = the drop.
  * An item is matched to a row by `clusterId` prefix, else to the nearest row of the same key within 0.8 m of `near`.
The compare never writes anything but its own report. An axis the proxy left `default` is not an error: it is counted in the measured rate. A group that is never
switched on (mirror, wall art, rug, flush ceiling light) is reported against the ray box's numbers only (no verdict).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

# Section 5, "Proxy-box switch-on targets (P2)", per class group. Lengths in metres, shares as fractions, yaw in degrees.
TARGETS = {
    'wallUpright': {'centre': 0.08, 'base': 0.05, 'w': 0.10, 'h': 0.15, 'd': 0.04, 'dAbs': True},
    'curtain': {'top': 0.05, 'd': 0.05, 'dAbs': True},
    'floorUpright': {'centre': 0.10, 'base': 0.04, 'w': 0.15, 'h': 0.10, 'd': 0.15, 'yaw': 10},
    'ceilingHanging': {'centre': 0.10, 'drop': 0.06, 'w': 0.15, 'd': 0.15},
}
NEVER_ON = {'decor.mirror', 'decor.wall_art', 'textiles.rug', 'lighting.spotlight', 'lighting.ceiling', 'lighting.track'}
WALL_UPRIGHT = {'climate.radiator', 'climate.air_conditioner', 'appliances.range_hood'}
CEILING_HANGING = {'lighting.chandelier', 'climate.ceiling_fan', 'lighting.pendant'}
MATCH_RADIUS = 0.8


def group_of(key: str, surface: str) -> str:
    if key in NEVER_ON:
        return 'neverOn'
    if key == 'textiles.curtain':
        return 'curtain'
    if key in WALL_UPRIGHT or surface == 'wall':
        return 'wallUpright'
    if key in CEILING_HANGING or surface == 'ceiling':
        return 'ceilingHanging'
    return 'floorUpright'


def clusters_of(scan: dict) -> list:
    block = scan.get('detector') if isinstance(scan.get('detector'), dict) else scan
    return [c for c in (block.get('clusters') or []) if isinstance(c, dict)]


def floor_y(scan: dict) -> float:
    block = scan.get('detector') if isinstance(scan.get('detector'), dict) else scan
    walls = [w for w in (block.get('liveWalls') or []) if isinstance(w, dict) and all(isinstance(w.get(k), (int, float)) for k in ('y', 'height'))]
    return min((w['y'] - w['height'] / 2 for w in walls), default=0.0)


def match(item: dict, rows: list, used: set):
    cid = item.get('clusterId')
    if cid:
        for i, c in enumerate(rows):
            if i not in used and str(c.get('clusterId', '')).startswith(cid) and c.get('proxy'):
                return i
        return None
    near = item.get('near')
    best = None
    for i, c in enumerate(rows):
        pos = c.get('position')
        if i in used or not c.get('proxy') or c.get('key') != item.get('key') or not near or not isinstance(pos, list) or len(pos) != 3:
            continue
        d = math.dist(pos, near)
        if d <= MATCH_RADIUS and (best is None or d < best[1]):
            best = (i, d)
    return best[0] if best else None


def box_of(proxy: dict):
    box = proxy.get('box') or proxy.get('fit')
    return box if isinstance(box, dict) and isinstance(box.get('size'), list) and isinstance(box.get('center'), list) else None


def compare_item(item: dict, row: dict, floor: float) -> dict:
    proxy = row['proxy']
    surface = row.get('surface', '')
    group = group_of(item.get('key', ''), surface)
    box = box_of(proxy)
    axes = proxy.get('axes') or ['default'] * 3
    out = {'id': item.get('id'), 'key': item.get('key'), 'group': group, 'clusterId': row.get('clusterId'), 'src': proxy.get('src'), 'axes': axes,
           'frames': proxy.get('frames'), 'flags': proxy.get('flags', []), 'errors': {}, 'status': {}}
    if not box:
        out['note'] = 'no box in the proxy row'
        return out
    w, h, d = box['size']
    truth = item.get('size') or [None, None, None]
    targets = TARGETS.get(group, {})

    def axis(name: str, value: float, want, index: int):
        if want is None:
            return
        err = value - want
        out['errors'][name] = {'got': round(value, 3), 'want': want, 'errCm': round(err * 100, 1), 'errPct': round(err / want * 100, 1) if want else None}
        out['status'][name] = axes[index] if index < len(axes) else 'default'

    axis('w', w, truth[0], 0)
    axis('h', h, truth[1], 1)
    axis('d', d, truth[2], 2)
    centre = box['center']
    if item.get('bottom') is not None:
        base = proxy.get('baseAboveFloor') if proxy.get('baseAboveFloor') is not None else centre[1] - h / 2 - floor
        out['errors']['base'] = {'got': round(base, 3), 'want': item['bottom'], 'errCm': round((base - item['bottom']) * 100, 1)}
    if item.get('top') is not None:
        top = centre[1] + h / 2 - floor
        out['errors']['top'] = {'got': round(top, 3), 'want': item['top'], 'errCm': round((top - item['top']) * 100, 1)}
    if group == 'ceilingHanging' and truth[1] is not None:
        out['errors']['drop'] = out['errors'].get('h')
    if item.get('center'):
        want = item['center']
        dist = math.dist([centre[0], centre[2]], [want[0], want[2]]) if group in ('floorUpright', 'ceilingHanging') else math.dist(centre, want)
        out['errors']['centre'] = {'errCm': round(dist * 100, 1)}
    if item.get('yawDeg') is not None:
        diff = abs((math.degrees(box.get('yaw', 0.0)) - item['yawDeg'] + 180) % 360 - 180)
        out['errors']['yaw'] = {'errDeg': round(diff, 1)}
    # Verdict against the group's targets. A `default` axis is not an error; a `clamped` one is checked like a measured one.
    fails = []
    if group != 'neverOn':
        for name in ('w', 'h', 'd'):
            e = out['errors'].get(name)
            limit = targets.get(name)
            if not e or limit is None or out['status'].get(name) == 'default':
                continue
            absolute = targets.get('dAbs') and name == 'd'
            err = abs(e['errCm']) / 100 if absolute else abs(e['errPct'] or 0) / 100
            if err > limit:
                fails.append(name)
        for name, limit in (('centre', targets.get('centre')), ('base', targets.get('base')), ('top', targets.get('top')), ('drop', targets.get('drop'))):
            e = out['errors'].get(name)
            if e and limit is not None and abs(e['errCm']) / 100 > limit:
                fails.append(name)
        e = out['errors'].get('yaw')
        if e and targets.get('yaw') is not None and e['errDeg'] > targets['yaw']:
            fails.append('yaw')
        out['verdict'] = 'pass' if not fails else 'fail'
        out['fails'] = fails
    else:
        out['verdict'] = 'ray-only'
    return out


def report(scan: dict, truth: dict) -> dict:
    rows = clusters_of(scan)
    floor = floor_y(scan)
    used: set = set()
    items, missing = [], []
    for item in truth.get('items', []):
        i = match(item, rows, used)
        if i is None:
            missing.append(item.get('id'))
            continue
        used.add(i)
        items.append(compare_item(item, rows[i], floor))
    classes: dict = {}
    for entry in items:
        c = classes.setdefault(entry['key'], {'group': entry['group'], 'items': 0, 'pass': 0, 'fail': 0, 'measured': {'w': 0, 'h': 0, 'd': 0}, 'depthBox': 0})
        c['items'] += 1
        c['pass'] += entry.get('verdict') == 'pass'
        c['fail'] += entry.get('verdict') == 'fail'
        c['depthBox'] += entry.get('src') == 'depth'
        for name, status in zip(('w', 'h', 'd'), entry['axes']):
            c['measured'][name] += status == 'measured'
    for c in classes.values():
        # The switch-on rule: all measured items within target, at least 2 items.
        c['switchOn'] = c['group'] != 'neverOn' and c['items'] >= 2 and c['fail'] == 0 and c['pass'] == c['items']
    return {'floorY': round(floor, 3), 'items': items, 'unmatched': missing, 'classes': classes,
            'proxyRows': sum(1 for c in rows if c.get('proxy')), 'clusters': len(rows)}


def render(rep: dict) -> str:
    lines = [f"proxy rows {rep['proxyRows']} of {rep['clusters']} clusters; floor y {rep['floorY']}", '']
    for it in rep['items']:
        errs = ', '.join(f"{k} {v.get('errCm', v.get('errDeg'))}{'deg' if 'errDeg' in v else 'cm'}" + (f" ({v['errPct']}%)" if v.get('errPct') is not None else '') + (f" [{it['status'][k]}]" if k in it['status'] else '')
                         for k, v in it['errors'].items() if v)
        lines.append(f"{it['id']:<18} {it['key']:<26} {it['verdict']:<8} src={it['src']} axes={'/'.join(it['axes'])}  {errs}")
    if rep['unmatched']:
        lines += ['', 'no proxy row for: ' + ', '.join(str(i) for i in rep['unmatched'])]
    lines += ['', 'per class']
    for key, c in sorted(rep['classes'].items()):
        lines.append(f"{key:<26} {c['group']:<15} items {c['items']} pass {c['pass']} fail {c['fail']}  measured w/h/d {c['measured']['w']}/{c['measured']['h']}/{c['measured']['d']}  depth box {c['depthBox']}  switch on: {c['switchOn']}")
    return '\n'.join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('scan', type=Path)
    parser.add_argument('truth', type=Path)
    parser.add_argument('--json', type=Path, help='also write the report as JSON')
    args = parser.parse_args(argv)
    rep = report(json.loads(args.scan.read_text()), json.loads(args.truth.read_text()))
    print(render(rep))
    if args.json:
        args.json.write_text(json.dumps(rep, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
