#!/usr/bin/env python3
"""M9 N4 coverage baseline: how much of each stored scan renders as a real product in the editor (stdlib only, SELECT only).

Reads the local demo database `keyif_m9` (docker container keyif-postgres-1, user keyif) through `docker exec ... psql` with
`default_transaction_read_only=on`, and writes a numbers-only markdown report (no images, no names beyond room names and ids).

  python3 tools/m9-replay/coverage.py [--out docs/tasks/mobile/M9-N4-coverage-2026-11-21.md] [--json OUT.json]
                                      [--container keyif-postgres-1] [--db keyif_m9] [--user keyif]

Per room it takes the LATEST READY/PARTIAL matcher run (room_match_runs.proposal; PHOTO beats SIZE only by being later, as in the
editor) and the room's newest live design (scene.items with origin MATCH, scene.capturedEdits) and classifies every captured
object that has a proposal entry:

  AUTO      tier AUTO (the matcher would place it without a tap)
  tap       tier CHOOSE, not approximate (a product that fits; one tap)
  yaklasik  tier CHOOSE with `approximate` ("Yaklaşık": nearest product, below the threshold or not fitting)
  generic   tier GENERIC (proxy template, no product)
  box       tier KEEP with no product (reasonCode NO_PRODUCT / KEEP_BOX / ...): the scanned box stays
  kept      the box stays on purpose: kitchen-config, questions (R1/R2/curtain) and entries the owner rejected in the review state

"% product" = (AUTO + tap + yaklasik) / replaceable entries. "% product+generic" adds generic templates. Demoted duplicates /
fragments (R3, R4, R5, R1_AC_DUPLICATE) are not replaceable objects and are left out of the denominator (counted separately).
"placed A / placed T" come from the design: a captured object listed in scene.capturedEdits whose replacing item exists; A when
the current run's tier is AUTO, T otherwise. Lights (capture key `lighting.*`) and table/shelf items (the proposal's `surface`
list) are reported as their own blocks, and openings (doors/windows) as a third.

Gap list: objects whose entry says no product fits (NO_PRODUCT / KEEP_BOX without candidates, generic only, DOES_NOT_FIT) ranked
by object count over all included rooms, with the scanned size range (cm; an axis the detector did not measure is left out).
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

DEMOTED = {'R3', 'R4', 'R5', 'R1_AC_DUPLICATE'}
FIXTURE_COLOUR = '#aabbcc'
BUCKETS = ['auto', 'tap', 'yaklasik', 'generic', 'box', 'kept']
GAP_REASONS = {'NO_PRODUCT': 'no product', 'KEEP_BOX': 'no product', 'GENERIC_TEMPLATE': 'template only', 'DOES_NOT_FIT': 'none fits the size'}


# ----------------------------------------------------------------------------- database (read only)

def run_select(sql: str, container: str, db: str, user: str):
    if not sql.lstrip().lower().startswith(('select', 'with')):
        raise SystemExit('refusing a non-SELECT statement')
    wrapped = f'select coalesce(json_agg(t), \'[]\'::json) from ({sql}) t'
    cmd = ['docker', 'exec', '-e', 'PGOPTIONS=-c default_transaction_read_only=on', container, 'psql', '-U', user, '-d', db, '-At', '-c', wrapped]
    out = subprocess.run(cmd, capture_output=True, text=True)
    if out.returncode != 0:
        raise SystemExit(f'psql failed: {out.stderr.strip()[:300]}')
    return json.loads(out.stdout)


def load(container: str, db: str, user: str):
    rooms = run_select(
        "select r.id, r.name, r.created_at, r.deleted_at, r.capture_status, r.document->'capturedObjects' as objects, "
        "(r.detection_summary is not null) as has_summary from rooms r "
        "where not r.is_template and r.user_id is not null and r.deleted_at is null "
        "and jsonb_array_length(coalesce(r.document->'capturedObjects', '[]'::jsonb)) > 0 order by r.created_at", container, db, user)
    runs = run_select(
        "select distinct on (room_id) room_id, id, pass, status, matcher_version, created_at, proposal from room_match_runs "
        "where status in ('READY','PARTIAL') and proposal is not null order by room_id, created_at desc", container, db, user)
    designs = run_select(
        "select distinct on (room_id) room_id, id, scene->'capturedEdits' as edits, scene->'items' as items from designs "
        "where deleted_at is null and room_id is not null order by room_id, updated_at desc", container, db, user)
    states = run_select('select design_id, entries from room_match_design_state', container, db, user)
    return rooms, {r['room_id']: r for r in runs}, {d['room_id']: d for d in designs}, {s['design_id']: s['entries'] for s in states}


# ----------------------------------------------------------------------------- classification

FIXTURE_NAMES = {'M9-3W purge', 'Scanned room', 'x', 'Shifted capture', 'Renamed colours'}  # e2e / purge fixtures of 2026-11-10 (one box each)


def is_fixture(objects, name: str = '') -> bool:
    return (bool(objects) and all((o.get('colorHex') or '').lower() == FIXTURE_COLOUR for o in objects)) or name in FIXTURE_NAMES


def segment(key: str) -> str:
    return key.split('.')[0] if key else '?'


def bucket_of(entry: dict, state: dict | None) -> str:
    if state and state.get('state') == 'rejected':
        return 'kept'
    if entry.get('kind') in ('kitchen-config', 'question'):
        return 'kept'
    tier = entry.get('tier')
    if tier == 'AUTO':
        return 'auto'
    if tier == 'CHOOSE':
        return 'yaklasik' if entry.get('approximate') else 'tap'
    if tier == 'GENERIC':
        return 'generic'
    return 'box'


def size_cm(o: dict, mask) -> list:
    """[w, d, h] in cm, None for an axis the detector did not measure (mask is [w, h, d])."""
    w, d, h = (o.get('width') or 0) * 100, (o.get('depth') or 0) * 100, (o.get('height') or 0) * 100
    m = mask or [True, True, True]
    return [round(w) if m[0] else None, round(d) if m[2] else None, round(h) if m[1] else None]


def analyse_room(room: dict, run: dict | None, design: dict | None, states: dict) -> dict:
    objs = {o['id']: o for o in room['objects']}
    res = {'id': room['id'], 'name': room['name'], 'created': room['created_at'][:10], 'objects': len(objs), 'run': None, 'rows': [], 'noEntry': Counter(),
           'demoted': 0, 'lights': Counter(), 'surface': Counter(), 'openings': Counter(), 'gaps': [], 'placed': {'auto': 0, 'tap': 0}, 'matchItems': 0,
           'reasons': Counter(), 'surfaceGaps': [], 'openingGaps': []}
    if not run:
        for o in objs.values():
            res['noEntry'][o.get('category') or '?'] += 1
        return res
    prop = run['proposal']
    res['run'] = {'pass': run['pass'], 'matcher': run['matcher_version'], 'at': run['created_at'][:16]}
    edits = {e['capturedId']: e.get('replacedByItemId') for e in ((design or {}).get('edits') or [])}
    items = {i['id']: i for i in ((design or {}).get('items') or [])}
    res['matchItems'] = sum(1 for i in items.values() if i.get('origin') == 'MATCH')
    entries = prop.get('entries', [])
    seen = set()
    per = defaultdict(lambda: Counter())
    for e in entries:
        cid = e['capturedId']
        seen.add(cid)
        o = objs.get(cid)
        key = (o or {}).get('category') or '?'
        if e.get('reasonCode') in DEMOTED:
            res['demoted'] += 1
            continue
        st = (states.get(cid) or None)
        b = bucket_of(e, st)
        row = per[key]
        row['n'] += 1
        row[b] += 1
        res['reasons'][(key, e.get('reasonCode'))] += 1
        placed = edits.get(cid) in items
        if placed:
            row['placedA' if e.get('tier') == 'AUTO' else 'placedT'] += 1
            res['placed']['auto' if e.get('tier') == 'AUTO' else 'tap'] += 1
        if key.startswith('lighting.'):
            res['lights']['n'] += 1
            res['lights'][b] += 1
        rc = e.get('reasonCode')
        if rc in GAP_REASONS or b == 'generic':
            why = 'template only' if b == 'generic' else GAP_REASONS[rc]
            if e.get('kind') == 'replace':
                top = (e.get('candidates') or [None])[0]
                res['gaps'].append({'key': key, 'why': why, 'size': size_cm(o or {}, e.get('axisMask')), 'delta': top and top.get('sizeDeltaCm'),
                                    'room': room['name'], 'roomId': room['id']})
        if rc == 'BELOW_THRESHOLD':
            res['gaps'].append({'key': key, 'why': 'weak look match', 'size': size_cm(o or {}, e.get('axisMask')), 'delta': None, 'room': room['name'], 'roomId': room['id']})
    for cid, o in objs.items():
        if cid not in seen:
            res['noEntry'][o.get('category') or '?'] += 1
    res['rows'] = per
    for s in prop.get('surface') or []:
        rc = s.get('reasonCode')
        grp = 'product' if rc in ('EXACT_PRODUCT', 'FIT_PRODUCT') else ('approximate' if s.get('candidates') else 'none')
        res['surface']['n'] += 1
        res['surface'][grp] += 1
        res['surface'][f'rc:{rc}'] += 1
        if grp == 'none':
            res['surfaceGaps'].append({'key': s.get('captureKey') or s.get('cls') or '?', 'size': s.get('sizeCm')})
    for p in prop.get('openings') or []:
        grp = 'product' if p.get('candidates') else 'none'
        res['openings']['n'] += 1
        res['openings'][grp] += 1
        if grp == 'none':
            res['openingGaps'].append({'key': f"opening.{p.get('kind')}", 'size': [p.get('widthCm'), p.get('heightCm')]})
    return res


# ----------------------------------------------------------------------------- formatting

def pct(a: int, b: int) -> str:
    return f'{100 * a / b:.0f}%' if b else '-'


def rng(vals) -> str:
    v = [x for x in vals if x is not None]
    return '-' if not v else (str(min(v)) if min(v) == max(v) else f'{min(v)}-{max(v)}')


def row_cells(c: Counter) -> list:
    prod = c['auto'] + c['tap'] + c['yaklasik']
    return [str(c['n']), *[str(c[b]) for b in BUCKETS], pct(prod, c['n']), pct(prod + c['generic'], c['n']), str(c['placedA']), str(c['placedT'])]


HEAD = ['objects', 'AUTO', 'tap', 'Yaklaşık', 'generic', 'box', 'kept', '% product', '% prod+generic', 'placed A', 'placed T']


def table(rows: list, first: str) -> list:
    out = [f'| {first} | ' + ' | '.join(HEAD) + ' |', '|' + '---|' * (len(HEAD) + 1)]
    out += ['| ' + ' | '.join(r) + ' |' for r in rows]
    return out


def total(rows) -> Counter:
    t = Counter()
    for c in rows:
        t.update(c)
    return t


def render(results: list, group_label) -> str:
    L = ['# M9 N4: coverage baseline and catalogue gap list (2026-11-21)', '',
         'Generated by `tools/m9-replay/coverage.py` from the local demo database `keyif_m9` (SELECT only). Numbers only; room names and ids are the only identifiers.', '',
         '## 1. Method and definitions', '',
         '- Matcher output = the latest READY/PARTIAL run per room (matcher version in the room table). Design = the newest live design of the room.',
         '- Buckets per replaceable captured object: AUTO (tier AUTO), tap (CHOOSE, fits), Yaklaşık (CHOOSE with `approximate`), generic (GENERIC template, no product), box (KEEP, no product), kept (box stays on purpose: kitchen-config, questions, owner-rejected).',
         '- % product = (AUTO + tap + Yaklaşık) / replaceable entries. "% prod+generic" adds generic templates. Placed A / T = in the design, via `capturedEdits` (A: current tier AUTO, T: otherwise).',
         '- Replaceable = captured objects with a proposal entry, minus demoted duplicates/fragments (R3, R4, R5, R1_AC_DUPLICATE).',
         '- Rooms skipped: soft-deleted rooms, templates, and fixtures (objects all `#aabbcc`, or the one-box e2e/purge rooms of 2026-11-10 by name).', '']
    ran = [r for r in results if r['run']]
    # ---- overview
    L += ['## 2. Overview per room', '']
    head = ['room', 'id', 'group', 'run', 'objects', 'replaceable', 'demoted', 'no entry', 'AUTO', 'tap', 'Yaklaşık', 'generic', 'box', 'kept', '% product', '% prod+generic', 'placed in design (A/T)', 'MATCH items']
    L += ['| ' + ' | '.join(head) + ' |', '|' + '---|' * len(head)]
    grand = Counter()
    groups = defaultdict(Counter)
    for r in results:
        t = total(r['rows'].values()) if r['run'] else Counter()
        prod = t['auto'] + t['tap'] + t['yaklasik']
        g = group_label(r)
        if r['run']:
            grand.update(t)
            groups[g].update(t)
        run = f"{r['run']['pass']} {r['run']['matcher']}" if r['run'] else 'none'
        L.append('| ' + ' | '.join([r['name'], r['id'][-8:], g, run, str(r['objects']), str(t['n']), str(r['demoted']), str(sum(r['noEntry'].values())),
                                    *[str(t[b]) for b in BUCKETS], pct(prod, t['n']) if r['run'] else '-', pct(prod + t['generic'], t['n']) if r['run'] else '-',
                                    f"{r['placed']['auto']}/{r['placed']['tap']}", str(r['matchItems'])]) + ' |')
    L.append('')
    L += ['Totals over rooms with a matcher run:', '']
    for g, t in sorted(groups.items()):
        prod = t['auto'] + t['tap'] + t['yaklasik']
        L.append(f"- {g}: {t['n']} replaceable objects, product {prod} ({pct(prod, t['n'])}), product+generic {pct(prod + t['generic'], t['n'])}, AUTO {t['auto']} ({pct(t['auto'], t['n'])}), tap {t['tap']}, Yaklaşık {t['yaklasik']}, generic {t['generic']}, box {t['box']}, kept {t['kept']}.")
    prod = grand['auto'] + grand['tap'] + grand['yaklasik']
    ex = grand['n'] - grand['kept']
    L.append(f"- all excluding `kept` (kitchen runs, questions, rejected): {ex} objects, product {pct(prod, ex)}, AUTO {pct(grand['auto'], ex)}.")
    L.append(f"- all: {grand['n']} replaceable objects, product {prod} ({pct(prod, grand['n'])}), AUTO without a tap {grand['auto']} ({pct(grand['auto'], grand['n'])}; product-ready AUTO share {pct(grand['auto'], prod)}).")
    L.append('')
    # ---- blocks lights / surface / openings
    L += ['## 3. Lights, table/shelf items and openings', '',
          '| room | lights n | lights AUTO/tap/Yakl./generic/box/kept | table/shelf n | product (exact/fits) | approximate (size only / low confidence) | none | openings n | with product | none |', '|' + '---|' * 10]
    lt, st, ot = Counter(), Counter(), Counter()
    for r in ran:
        l, s, o = r['lights'], r['surface'], r['openings']
        lt.update(l); st.update(s); ot.update(o)
        if not (l['n'] or s['n'] or o['n']):
            continue
        L.append(f"| {r['name']} ({r['id'][-8:]}) | {l['n']} | {l['auto']}/{l['tap']}/{l['yaklasik']}/{l['generic']}/{l['box']}/{l['kept']} | {s['n']} | {s['product']} | {s['approximate']} | {s['none']} | {o['n']} | {o['product']} | {o['none']} |")
    lp = lt['auto'] + lt['tap'] + lt['yaklasik']
    L.append(f"| all | {lt['n']} ({pct(lp, lt['n'])} product) | {lt['auto']}/{lt['tap']}/{lt['yaklasik']}/{lt['generic']}/{lt['box']}/{lt['kept']} | {st['n']} | {st['product']} | {st['approximate']} | {st['none']} | {ot['n']} | {ot['product']} | {ot['none']} |")
    L.append('')
    L.append('Lights are the `lighting.*` captured objects already counted in the section 2 totals; table/shelf items and openings are separate proposal lists (not in the section 2 totals).')
    L.append('')
    # ---- per room category tables
    L += ['## 4. Per room: capture category (segment subtotal, then full key)', '']
    for r in ran:
        L += [f"### {r['name']} ({r['id']}), {r['objects']} objects, run {r['run']['pass']} {r['run']['matcher']} {r['run']['at']}", '']
        segs = defaultdict(dict)
        for k, c in r['rows'].items():
            segs[segment(k)][k] = c
        rows = []
        for sg in sorted(segs):
            rows.append([f'**{sg}**', *row_cells(total(segs[sg].values()))])
            if len(segs[sg]) > 1 or next(iter(segs[sg])) != sg:
                for k in sorted(segs[sg]):
                    rows.append([f'&nbsp;&nbsp;{k}', *row_cells(segs[sg][k])])
        rows.append(['**all**', *row_cells(total(r['rows'].values()))])
        L += table(rows, 'category') + ['']
        if r['noEntry']:
            L.append('No proposal entry (not replaceable by the matcher): ' + ', '.join(f'{k} {n}' for k, n in sorted(r['noEntry'].items())) + '.')
            L.append('')
    nr = [r for r in results if not r['run']]
    if nr:
        L += ['### Rooms without a matcher run (objects only)', '']
        for r in nr:
            L.append(f"- {r['name']} ({r['id']}): {r['objects']} objects: " + ', '.join(f'{k} {n}' for k, n in sorted(r['noEntry'].items())))
        L.append('')
    # ---- reasons
    L += ['## 5. Reason codes (replaceable entries, all rooms)', '']
    rc = Counter()
    for r in ran:
        for (k, code), n in r['reasons'].items():
            rc[code] += n
    L += ['| reasonCode | entries |', '|---|---|'] + [f'| {c} | {n} |' for c, n in rc.most_common()] + ['']
    # ---- gaps
    L += ['## 6. Catalogue gap list (ranked by object count over all rooms)', '',
          'Counted: captured objects, table/shelf items (`surface:`) and openings (`opening.*`, size = width x - x height) with no product (no candidate), generic template only, or whose best product does not fit the scanned size. "weak look match" (BELOW_THRESHOLD) is listed apart: a product exists but looks different. Size = scanned box in cm (w x d x h; `?` = axis not measured by the detector). Best-product delta = product minus box on the top candidate (cm), only for "none fits".', '']
    agg = defaultdict(lambda: {'cnt': Counter(), 'sizes': [], 'delta': [], 'rooms': set()})
    for r in ran:
        for g in r['gaps']:
            a = agg[g['key']]
            a['cnt'][g['why']] += 1
            a['sizes'].append(g['size'])
            if g['delta']:
                a['delta'].append(g['delta'])
            a['rooms'].add(r['id'])
    for r in ran:
        for g in r['surfaceGaps']:
            sz = g['size'] or [None, None]
            a = agg['surface:' + g['key']]
            a['cnt']['no product'] += 1; a['sizes'].append([round(sz[0]) if sz[0] else None, round(sz[1]) if sz[1] else None, None]); a['rooms'].add(r['id'])
        for g in r['openingGaps']:
            a = agg[g['key']]
            a['cnt']['no product'] += 1; a['sizes'].append([g['size'][0], None, g['size'][1]]); a['rooms'].add(r['id'])
    ranked = []
    for k, a in agg.items():
        hard = a['cnt']['no product'] + a['cnt']['template only'] + a['cnt']['none fits the size']
        ranked.append((hard, k, a))
    ranked.sort(key=lambda x: (-x[0], x[1]))
    gap_rows = []
    L += ['| # | category | gap objects | no product | template only | none fits | weak look | rooms | scanned size cm (w x d x h) | best-product delta cm (w/d/h) |', '|' + '---|' * 10]
    n = 0
    for hard, k, a in ranked:
        if hard == 0:
            continue
        n += 1
        sz = f"{rng([s[0] for s in a['sizes']])} x {rng([s[1] for s in a['sizes']])} x {rng([s[2] for s in a['sizes']])}"
        dl = ' / '.join(rng([d.get(ax) for d in a['delta']]) for ax in ('w', 'd', 'h')) if a['delta'] else '-'
        gap_rows.append({'rank': n, 'key': k, 'n': hard, 'size': sz, 'noProduct': a['cnt']['no product'], 'tpl': a['cnt']['template only'], 'nofit': a['cnt']['none fits the size'], 'rooms': len(a['rooms'])})
        L.append(f"| {n} | {k} | {hard} | {a['cnt']['no product']} | {a['cnt']['template only']} | {a['cnt']['none fits the size']} | {a['cnt']['weak look match']} | {len(a['rooms'])} | {sz} | {dl} |")
    L.append('')
    weak = [(a['cnt']['weak look match'], k) for k, a in agg.items() if a['cnt']['weak look match'] and not (a['cnt']['no product'] + a['cnt']['template only'] + a['cnt']['none fits the size'])]
    if weak:
        L.append('Weak look match only (no hard gap): ' + ', '.join(f'{k} {c}' for c, k in sorted(weak, reverse=True)) + '.')
        L.append('')
    # ---- caveats
    L += ['## 7. Caveats', '',
          f'- Small sample: {len(ran)} rooms with a run ({len(results)} analysed); the same physical room scanned twice counts twice. Ranks are indicative, not statistics.',
          '- "placed A" classifies by the CURRENT run\'s tier; the owner placed items in the design from earlier (SIZE) runs, so A/T can be off. `applied` in the design review state is null for every design.',
          '- A proposal tier is a potential, not what the user saw: % product assumes every tap is made.',
          '- Detector boxes have a default depth; unmeasured axes are excluded from the size ranges (so the depth range can be empty).',
          '- No `lighting.*` object exists in any stored room document (lights are not captured as objects in these scans), so the lights block is empty; the missing-spot question belongs to the detector (N8).',
          '- Generic templates: none appeared in the stored runs, so "generic" is 0 everywhere (cause not checked: templates absent at run time, or every GENERIC candidate had a product).',
          '- Catalogue changes after the run (products added since 2026-11-16) are not reflected: rerun the matcher before reading a gap as current.']
    return '\n'.join(L), gap_rows


def message(gap_rows: list) -> str:
    top = gap_rows[:10]
    lines = ['## 8. Paste-ready message for the catalog-v2 window (not sent)', '', '```text',
             'Catalogue gap list from the M9 N4 coverage report (matcher p1b.6, stored scan rooms, local keyif_m9, 2026-11-21).',
             'Objects where no catalogue product fits the scanned size (or no product at all), ranked by object count:', '']
    for g in top:
        parts = []
        if g['noProduct']: parts.append(f"{g['noProduct']} no product")
        if g['tpl']: parts.append(f"{g['tpl']} template only")
        if g['nofit']: parts.append(f"{g['nofit']} none fits")
        lines.append(f"{g['rank']}. {g['key']}: {g['n']} objects in {g['rooms']} room(s) ({', '.join(parts)}); scanned size cm w x d x h = {g['size']}")
    lines += ['', 'Please check which of these are real catalogue holes (add products in that size range) and which are scan artefacts.',
              'Full table and method: docs/tasks/mobile/M9-N4-coverage-2026-11-21.md.', '```']
    return '\n'.join(lines)


def group_label(r: dict) -> str:
    return 'demo home rooms (2026-10-31)' if r['created'] < '2026-11-05' else 'real scans (2026-11-07 on)'


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--out', default='docs/tasks/mobile/M9-N4-coverage-2026-11-21.md')
    ap.add_argument('--json')
    ap.add_argument('--container', default='keyif-postgres-1')
    ap.add_argument('--db', default='keyif_m9')
    ap.add_argument('--user', default='keyif')
    a = ap.parse_args(argv)
    rooms, runs, designs, states = load(a.container, a.db, a.user)
    results = []
    for room in rooms:
        if is_fixture(room['objects'], room['name']):
            continue
        d = designs.get(room['id'])
        results.append(analyse_room(room, runs.get(room['id']), d, states.get(d['id'], {}) if d else {}))
    body, gap_rows = render(results, group_label)
    text = body + '\n\n' + message(gap_rows) + '\n'
    Path(a.out).write_text(text)
    if a.json:
        Path(a.json).write_text(json.dumps({'gaps': gap_rows}, indent=1))
    print(f'{len(results)} rooms, report {a.out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
