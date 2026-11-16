#!/usr/bin/env python3
"""M9-7b P1 offline compare: the 3D proxy boxes a phone logged next to its ray boxes (`detector.clusters[].proxy` of a raw scan, written only by a DEBUG build with the shadow
switch on) against the owner's tape measurements (spec M9-7b section 5), per item and per class, with the P2 switch-on targets (stdlib only, no network, writes only its report).

    python3 tools/m9-replay/proxy_compare.py SCAN.json --walls                 # list the walls so the tape table can name them
    python3 tools/m9-replay/proxy_compare.py SCAN.json TRUTH.json [--json OUT.json]

TURKCE KULLANIM (orkestrator icin)
1. Tarama bitince ham JSON ile `--walls` çalıştır: duvar numaraları, uzunluklar, köşe komşuları, kapı/pencereler yazılır.
2. Odanın İÇİNDE, duvara BAKARAK sol/sağ köşeyi belirle; her eşyayı listedeki duvar numarasına bağla. `key` taramadaki sınıf anahtarıyla aynı olmalı (ör. climate.radiator).
3. Duvar eşyası: `wall`, `fromCorner` (left|right), `alongM` = köşeden eşyanın YAKIN kenarına (m), `size` [en, boy, d], `bottom` = yerden alt kenara. En (size[0]) zorunlu.
4. Duvar eşyasında d = duvardan eşyanın ÖN yüzüne mesafe (radyatörde gövde değil, duvar+boşluk+gövde).
5. Perde: ayrıca `top` = yerden kumaşın/rayın üst ucuna; d = duvardan perdenin ön yüzüne.
6. Zemin eşyası: `walls` {"1": m, "4": m} = duvar yüzeyinden eşyanın MERKEZİNE. Şerit metreyle yakın yüze ölç, o yöndeki derinliğin/çapın yarısını ekle.
7. Zemin eşyası: `bottom` = podyum yüksekliği (yerdeyse 0), `angleToWall` = "parallel" (eğikse derece: üstten bakınca, ilk duvara göre SAAT YÖNÜNDE). Tavan eşyası: `walls` merkezden (çekül), size[1] = tavandan en alt noktaya sarkma.
8. Bilinmeyen ölçüyü null bırak. `clusterId` öneki yazarsan eşleşme zorlanır.
9. `proxy_compare.py tarama.json tablo.json`: her eşya için hata (cm, %), eksen durumu ve sınıf başına switchOn.
10. switchOn için: sınıfta ≥ 2 eşya, hepsi eşleşmiş ve depth kutusu, en az bir ekseni measured, konum ölçüsü var, hepsi hedef içinde.
(Kod farkları: eşleşmeyen tablo satırı o sınıfın switchOn'unu kapatır; `size[0]` null olan duvar eşyası `warnings`'e yazılır; "saat yönü" = üstten bakışta x sağa, z aşağı.)

TRUTH.json:
  {"items": [
    {"id": "radiator-1", "key": "climate.radiator", "wall": 2, "fromCorner": "left", "alongM": 0.45, "size": [0.6, 0.6, 0.12], "bottom": 0.12},
    {"id": "plant-1", "key": "decor.plant", "walls": {"1": 0.35, "4": 1.10}, "size": [0.5, 1.1, null], "bottom": 0.0, "angleToWall": "parallel"},
    {"id": "chandelier", "key": "lighting.chandelier", "walls": {"1": 2.0, "2": 1.5}, "size": [0.76, 0.65, 0.76]}   # size[1] = the drop
  ]}
  `wall`/`walls` keys are the numbers `--walls` prints (or a wall id prefix). Optional `clusterId` (prefix) forces the row. Any size entry may be null.
Rules: truth items and rows are matched optimally (not greedily) by their wall-relative position (a wall item also by its distance from the named wall, so a twin on the opposite wall cannot match); rows that were absorbed by a merge are skipped; a `src: ray` row is judged on its
`fit` (the depth numbers), the ray box is reported next to it; a `default` axis is not an error; a floor item's centre is judged with the guessed depth shifted to the true depth;
yaw is compared modulo 180 degrees (modulo 90 where w and d may swap); rows with `noSeed` are listed apart and never pass.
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
    'curtain': {'centre': 0.10, 'top': 0.05, 'd': 0.05, 'dAbs': True},
    'floorUpright': {'centre': 0.10, 'base': 0.04, 'w': 0.15, 'h': 0.10, 'd': 0.15, 'yaw': 10},
    'ceilingHanging': {'centre': 0.10, 'drop': 0.06, 'w': 0.15, 'd': 0.15},
}
NEVER_ON = {'decor.mirror', 'decor.wall_art', 'textiles.rug', 'lighting.spotlight', 'lighting.ceiling', 'lighting.track'}
WALL_UPRIGHT = {'climate.radiator', 'climate.air_conditioner', 'appliances.range_hood'}
CEILING_HANGING = {'lighting.chandelier', 'climate.ceiling_fan', 'lighting.pendant'}
ROUND_KEYS = {'decor.plant', 'lighting.chandelier', 'climate.ceiling_fan', 'lighting.pendant'}
BIG = 1e6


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


def block_of(scan: dict) -> dict:
    return scan.get('detector') if isinstance(scan.get('detector'), dict) else scan


def clusters_of(scan: dict) -> list:
    return [c for c in (block_of(scan).get('clusters') or []) if isinstance(c, dict)]


class Wall:
    """A live wall seen from INSIDE the room: `along(p)` is the distance of a point from the wall's left end (standing inside, facing the wall), `inward(p)` its distance
    from the wall plane towards the room."""

    def __init__(self, index, row, segments):
        self.index, self.id = index, str(row.get('id', ''))
        self.cx, self.cz, self.length = row['x'], row['z'], row['width']
        yaw = row['yaw']
        self.axis = (math.cos(yaw), -math.sin(yaw))
        normal = (math.sin(yaw), math.cos(yaw))
        # The inside is decided per wall (a concave room has walls whose inside is away from the room's centre): a point 5 cm off the wall's middle along the normal is
        # inside when a ray from it crosses the wall segments an odd number of times.
        probe = (self.cx + normal[0] * 0.05, self.cz + normal[1] * 0.05)
        sign = 1 if point_in_segments(probe, segments) else -1
        self.inward = (normal[0] * sign, normal[1] * sign)
        facing = (-self.inward[0], -self.inward[1])
        left = (facing[1], -facing[0])
        self.s = 1 if self.axis[0] * left[0] + self.axis[1] * left[1] >= 0 else -1
        self.height, self.y = row.get('height'), row.get('y')

    def along(self, p) -> float:
        return self.length / 2 - self.s * ((p[0] - self.cx) * self.axis[0] + (p[1] - self.cz) * self.axis[1])

    def dist_in(self, p) -> float:
        return (p[0] - self.cx) * self.inward[0] + (p[1] - self.cz) * self.inward[1]

    def end(self, left: bool):
        t = self.length / 2 * (self.s if left else -self.s)
        return (self.cx + self.axis[0] * t, self.cz + self.axis[1] * t)


def point_in_segments(p, segments) -> bool:
    """Crossing-number test of a point against the wall segments (a ray towards +x)."""
    inside = False
    for (ax, az), (bx, bz) in segments:
        if (az > p[1]) != (bz > p[1]) and p[0] < (bx - ax) * (p[1] - az) / (bz - az) + ax:
            inside = not inside
    return inside


def walls_of(scan: dict) -> list:
    rows = [w for w in (block_of(scan).get('liveWalls') or []) if isinstance(w, dict) and all(isinstance(w.get(k), (int, float)) for k in ('x', 'z', 'yaw', 'width'))]
    if not rows:
        return []
    segments = []
    for w in rows:
        ax = (math.cos(w['yaw']), -math.sin(w['yaw']))
        segments.append(((w['x'] - ax[0] * w['width'] / 2, w['z'] - ax[1] * w['width'] / 2), (w['x'] + ax[0] * w['width'] / 2, w['z'] + ax[1] * w['width'] / 2)))
    return [Wall(i + 1, w, segments) for i, w in enumerate(rows)]


def floor_y(scan: dict) -> float:
    walls = [w for w in (block_of(scan).get('liveWalls') or []) if isinstance(w, dict) and all(isinstance(w.get(k), (int, float)) for k in ('y', 'height'))]
    return min((w['y'] - w['height'] / 2 for w in walls), default=0.0)


def resolve_wall(walls: list, ref):
    if isinstance(ref, int) or (isinstance(ref, str) and ref.isdigit()):
        return next((w for w in walls if w.index == int(ref)), None)
    return next((w for w in walls if w.id.upper().startswith(str(ref).upper())), None)


def openings_by_wall(scan: dict) -> dict:
    """Doors, windows and openings per wall id with their distance from the wall's left end (processed-frame walls give the wall-local position)."""
    processed = {str(w.get('identifier', '')).upper(): w for w in scan.get('walls', []) if isinstance(w, dict) and isinstance(w.get('transform'), list)}
    out: dict = {}
    for kind, name in (('doors', 'door'), ('windows', 'window'), ('openings', 'opening')):
        for o in scan.get(kind, []):
            if not isinstance(o, dict) or not isinstance(o.get('transform'), list) or not isinstance(o.get('dimensions'), dict):
                continue
            parent = str(o.get('parentIdentifier') or '').upper()
            w = processed.get(parent)
            if not w:
                continue
            wt = w['transform']
            axis = (wt[0], wt[2])
            ot = o['transform']
            local = (ot[12] - wt[12]) * axis[0] + (ot[14] - wt[14]) * axis[1]
            out.setdefault(parent, []).append({'kind': name, 'width': round(o['dimensions']['x'], 2), 'height': round(o['dimensions']['y'], 2), 'local': local})
    return out


def list_walls(scan: dict) -> str:
    walls = walls_of(scan)
    if not walls:
        return 'no liveWalls in this scan'
    ops = openings_by_wall(scan)
    lines = ['Standing INSIDE the room and facing a wall: "left" and "right" below are what you see.', '']
    for w in walls:
        neighbours = []
        for left in (True, False):
            e = w.end(left)
            near = [o for o in walls if o is not w and min(math.dist(e, o.end(True)), math.dist(e, o.end(False))) < 0.35]
            neighbours.append('wall ' + '/'.join(str(o.index) for o in near) if near else '-')
        line = f"wall {w.index}  id {w.id[:8]:<8}  length {w.length:.2f} m  left corner: {neighbours[0]}  right corner: {neighbours[1]}"
        lines.append(line)
        for o in sorted(ops.get(w.id.upper(), []), key=lambda o: o['local']):
            # the processed and the live wall rows share the wall axis, so the distance from the left end follows from the live wall's side sign
            left = w.length / 2 - w.s * o['local']
            lines.append(f"    {o['kind']} {o['width']:.2f} x {o['height']:.2f} m, centre {left:.2f} m from the left corner")
    return '\n'.join(lines)


# ---- expected positions from the tape -------------------------------------------------------------------------------------------------------------------------------------

def residuals(item: dict, row: dict, walls: list, centre_xz) -> list:
    """Position errors (m) of the row's centre against the tape, one per constraint; a wall item has the along distance, a floor or ceiling item one distance per named wall."""
    out = []
    if item.get('wall') is not None:
        w = resolve_wall(walls, item['wall'])
        size = item.get('size') or [None] * 3
        if w and item.get('alongM') is not None and size[0] is not None:
            edge = item['alongM'] + size[0] / 2
            want = edge if item.get('fromCorner', 'left') == 'left' else w.length - edge
            out.append(('along', w.along(centre_xz) - want))
        if w:
            # The row must stand off THIS wall by about half the tape depth (a twin on the opposite wall is metres off).
            d = size[2] if len(size) > 2 and size[2] else 0.3
            out.append(('inward', w.dist_in(centre_xz) - d / 2))
    for ref, dist in (item.get('walls') or {}).items():
        w = resolve_wall(walls, ref)
        if w:
            out.append((f'wall{w.index}', w.dist_in(centre_xz) - dist))
    return out


def fit_box(proxy: dict):
    if proxy.get('src') == 'depth':
        box = proxy.get('box')
    else:
        box = proxy.get('fit')
    return box if isinstance(box, dict) and isinstance(box.get('size'), list) and isinstance(box.get('center'), list) else None


def centre_for_judging(item: dict, proxy: dict, box: dict):
    """The box centre in xz, with the guessed depth of a `default` d shifted to the tape's depth (the front face is what was seen)."""
    c = list(box['center'])
    d_fit = box['size'][2]
    truth = (item.get('size') or [None] * 3)[2]
    if len(proxy.get('axes', [])) == 3 and proxy['axes'][2] == 'default' and truth is not None:
        yaw = box.get('yaw', 0.0)
        shift = (d_fit - truth) / 2
        c[0] += math.sin(yaw) * shift
        c[2] += math.cos(yaw) * shift
    return (c[0], c[2])


def cost(item: dict, row: dict, walls: list) -> float:
    if item.get('key') != row.get('key') or not row.get('proxy'):
        return BIG
    if item.get('clusterId'):
        return 0.0 if str(row.get('clusterId', '')).startswith(item['clusterId']) else BIG
    box = fit_box(row['proxy']) or row['proxy'].get('box')
    if not isinstance(box, dict) or not isinstance(box.get('center'), list):
        return BIG
    res = residuals(item, row, walls, (box['center'][0], box['center'][2]))
    return sum(r * r for _, r in res) + 1e-6 if res else BIG / 2


def assign(items: list, rows: list, walls: list):
    """Optimal one-to-one assignment (Kuhn-Munkres on a small matrix); pairs whose summed squared residual exceeds 3.0 m2 (or with another key) are left unmatched."""
    n, m = len(items), len(rows)
    if not n or not m:
        return {}
    size = max(n, m)
    c = [[cost(items[i], rows[j], walls) if i < n and j < m else BIG for j in range(size)] for i in range(size)]
    u, v, p, way = [0.0] * (size + 1), [0.0] * (size + 1), [0] * (size + 1), [0] * (size + 1)
    for i in range(1, size + 1):
        p[0], j0 = i, 0
        minv, used = [float('inf')] * (size + 1), [False] * (size + 1)
        while True:
            used[j0] = True
            i0, delta, j1 = p[j0], float('inf'), 0
            for j in range(1, size + 1):
                if not used[j]:
                    cur = c[i0 - 1][j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j], way[j] = cur, j0
                    if minv[j] < delta:
                        delta, j1 = minv[j], j
            for j in range(size + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while j0:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
    out = {}
    for j in range(1, size + 1):
        i = p[j] - 1
        if i < n and j - 1 < m and c[i][j - 1] < BIG / 4 and c[i][j - 1] < (3.0 if not items[i].get('clusterId') else 1.0):
            out[i] = j - 1
    return out


def compare_item(item: dict, row: dict, walls: list, floor: float) -> dict:
    proxy = row['proxy']
    group = group_of(item.get('key', ''), row.get('surface', ''))
    axes = proxy.get('axes') or ['default'] * 3
    flags = proxy.get('flags', [])
    out = {'id': item.get('id'), 'key': item.get('key'), 'group': group, 'clusterId': row.get('clusterId'), 'src': proxy.get('src'), 'axes': axes, 'frames': proxy.get('frames'),
           'flags': flags, 'errors': {}, 'status': {}}
    if proxy.get('src') != 'depth' and isinstance(proxy.get('box'), dict):
        out['rayBox'] = proxy['box']
    box = fit_box(proxy)
    if not box:
        out['verdict'], out['note'] = 'no-fit', 'the proxy row has no depth fit'
        return out
    if 'noSeed' in flags:
        out['verdict'] = 'noSeed'
        return out
    w, h, d = box['size']
    truth = item.get('size') or [None, None, None]
    targets = TARGETS.get(group, {})
    for index, (name, value) in enumerate((('w', w), ('h', h), ('d', d))):
        want = truth[index] if index < len(truth) else None
        if want:
            err = value - want
            out['errors'][name] = {'got': round(value, 3), 'want': want, 'errCm': round(err * 100, 1), 'errPct': round(err / want * 100, 1)}
            out['status'][name] = axes[index] if index < len(axes) else 'default'
    centre = box['center']
    if item.get('bottom') is not None:
        base = proxy.get('baseAboveFloor') if proxy.get('baseAboveFloor') is not None else centre[1] - h / 2 - floor
        out['errors']['base'] = {'got': round(base, 3), 'want': item['bottom'], 'errCm': round((base - item['bottom']) * 100, 1)}
    if item.get('top') is not None:
        top = centre[1] + h / 2 - floor
        out['errors']['top'] = {'got': round(top, 3), 'want': item['top'], 'errCm': round((top - item['top']) * 100, 1)}
    if group == 'ceilingHanging' and out['errors'].get('h'):
        out['errors']['drop'] = out['errors']['h']
    res = residuals(item, row, walls, centre_for_judging(item, proxy, box))
    if res:
        along = [r for k, r in res if k != 'inward']
        if along:
            out['errors']['centre'] = {'errCm': round(max(abs(r) for r in along) * 100, 1), 'parts': {k: round(r * 100, 1) for k, r in res}}
    if item.get('angleToWall') is not None and item.get('walls'):
        w0 = resolve_wall(walls, next(iter(item['walls'])))
        if w0:
            want = 0.0 if item['angleToWall'] == 'parallel' else float(item['angleToWall'])
            # clockwise on a top-down map (x right, z down), from the wall's direction left corner -> right corner as seen from inside
            wall_dir = math.atan2(-w0.s * w0.axis[1], -w0.s * w0.axis[0])
            # the item's width axis is (cos yaw, -sin yaw) in (x, z); modulo 180, and modulo 90 when w and d may swap (a round item or a default d)
            mod = 90.0 if (item.get('key') in ROUND_KEYS or axes[2] == 'default') else 180.0
            got = math.degrees(math.atan2(-math.sin(box.get('yaw', 0.0)), math.cos(box.get('yaw', 0.0))) - wall_dir)
            diff = (got - want + mod / 2) % mod - mod / 2
            out['errors']['yaw'] = {'errDeg': round(abs(diff), 1), 'mod': mod}
    fails = []
    if group != 'neverOn':
        for name in ('w', 'h', 'd'):
            e, limit = out['errors'].get(name), targets.get(name)
            if not e or limit is None or out['status'].get(name) == 'default':
                continue
            err = abs(e['errCm']) / 100 if (targets.get('dAbs') and name == 'd') else abs(e['errPct']) / 100
            if err > limit:
                fails.append(name)
        for name in ('centre', 'base', 'top', 'drop'):
            e, limit = out['errors'].get(name), targets.get(name)
            if e and limit is not None and abs(e['errCm']) / 100 > limit:
                fails.append(name)
        e = out['errors'].get('yaw')
        if e and targets.get('yaw') is not None and e['errDeg'] > targets['yaw']:
            fails.append('yaw')
        out['verdict'], out['fails'] = ('pass' if not fails else 'fail'), fails
        out['hasPosition'] = 'centre' in out['errors']
        out['anyMeasured'] = any(a == 'measured' for a in axes)
    else:
        out['verdict'] = 'ray-only'
    return out


def report(scan: dict, truth: dict) -> dict:
    rows_all = clusters_of(scan)
    rows = [c for c in rows_all if c.get('reason') != 'merged']
    walls, floor = walls_of(scan), floor_y(scan)
    items = truth.get('items', [])
    matching = assign(items, rows, walls)
    done, missing, warnings = [], [], []
    for i, item in enumerate(items):
        if i not in matching:
            missing.append(item.get('id'))
            continue
        done.append(compare_item(item, rows[matching[i]], walls, floor))
    for item in items:
        if item.get('wall') is not None and not (item.get('size') or [None])[0]:
            warnings.append(f"{item.get('id')}: wall item without size[0] (the width is required for the along distance); matched by key and wall distance only")
    classes: dict = {}
    for e in done:
        c = classes.setdefault(e['key'], {'group': e['group'], 'items': 0, 'pass': 0, 'fail': 0, 'noSeed': 0, 'measured': {'w': 0, 'h': 0, 'd': 0}, 'depthBox': 0, 'ok': 0})
        c['items'] += 1
        c['pass'] += e.get('verdict') == 'pass'
        c['fail'] += e.get('verdict') == 'fail'
        c['noSeed'] += e.get('verdict') == 'noSeed'
        c['depthBox'] += e.get('src') == 'depth'
        c['ok'] += bool(e.get('verdict') == 'pass' and e.get('src') == 'depth' and e.get('anyMeasured') and e.get('hasPosition'))
        for name, status in zip(('w', 'h', 'd'), e['axes']):
            c['measured'][name] += status == 'measured'
    lost = {}
    for i, item in enumerate(items):
        if i not in matching:
            lost[item.get('key')] = lost.get(item.get('key'), 0) + 1
            classes.setdefault(item.get('key'), {'group': group_of(item.get('key', ''), ''), 'items': 0, 'pass': 0, 'fail': 0, 'noSeed': 0, 'measured': {'w': 0, 'h': 0, 'd': 0}, 'depthBox': 0, 'ok': 0})
    for key, c in classes.items():
        c['unmatched'] = lost.get(key, 0)
        # The switch-on rule: at least 2 items, every one a depth box with a measured axis and a tape position, all within target.
        c['switchOn'] = c['group'] != 'neverOn' and c['items'] >= 2 and c['ok'] == c['items'] and c['unmatched'] == 0
    return {'floorY': round(floor, 3), 'items': done, 'unmatched': missing, 'warnings': warnings, 'classes': classes, 'proxyRows': sum(1 for c in rows if c.get('proxy')), 'clusters': len(rows_all),
            'noSeedRows': [c.get('clusterId') for c in rows if 'noSeed' in (c.get('proxy') or {}).get('flags', [])]}


def render(rep: dict) -> str:
    lines = [f"proxy rows {rep['proxyRows']} of {rep['clusters']} clusters; floor y {rep['floorY']}", '']
    for it in rep['items']:
        errs = ', '.join(f"{k} {v.get('errCm', v.get('errDeg'))}{'deg' if 'errDeg' in v else 'cm'}" + (f" ({v['errPct']}%)" if v.get('errPct') is not None else '') + (f" [{it['status'][k]}]" if k in it['status'] else '')
                         for k, v in it['errors'].items() if v)
        ray = ' ray box ' + '/'.join(f'{x:.2f}' for x in it['rayBox']['size']) if it.get('rayBox') else ''
        lines.append(f"{str(it['id']):<14} {it['key']:<26} {it['verdict']:<8} src={it['src']} axes={'/'.join(it['axes'])}  {errs}{ray}")
    if rep['unmatched']:
        lines += ['', 'no proxy row for: ' + ', '.join(str(i) for i in rep['unmatched'])]
    for w in rep.get('warnings', []):
        lines.append('warning: ' + w)
    if rep['noSeedRows']:
        lines += ['', 'rows without a seed voxel (never pass): ' + ', '.join(str(i)[:8] for i in rep['noSeedRows'])]
    lines += ['', 'per class']
    for key, c in sorted(rep['classes'].items()):
        lines.append(f"{key:<26} {c['group']:<15} items {c['items']} pass {c['pass']} fail {c['fail']}  measured w/h/d {c['measured']['w']}/{c['measured']['h']}/{c['measured']['d']}  depth box {c['depthBox']}  switch on: {c['switchOn']}")
    return '\n'.join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('scan', type=Path)
    parser.add_argument('truth', type=Path, nargs='?')
    parser.add_argument('--walls', action='store_true', help='list the walls (numbers, lengths, corners, openings) for the tape table')
    parser.add_argument('--json', type=Path, help='also write the report as JSON')
    args = parser.parse_args(argv)
    scan = json.loads(args.scan.read_text())
    if args.walls:
        print(list_walls(scan))
        return 0
    if not args.truth:
        parser.error('a truth file is needed (or --walls)')
    rep = report(scan, json.loads(args.truth.read_text()))
    print(render(rep))
    if args.json:
        args.json.write_text(json.dumps(rep, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
