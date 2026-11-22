#!/usr/bin/env python3
"""era9a S0 coverage report. READ-ONLY, stdlib only, counts only.

Run on the ai-server (the data lives there):
    python3 -I ml/tools/era9_coverage.py --prepared <public>/cache/<sha>/prepared.json --out report.json
Never opens or decodes an image (only os.stat on images/<source>/<split>/<id>.jpg), never prints an image id,
file name or owner path, never uses the network, writes nothing except stdout and an optional NEW --out file.
Self check: python3 -I ml/tools/era9_coverage.py --selftest
"""
import argparse
import csv
import hashlib
import json
import os
import re
import sys
import tempfile
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

OI_SPLITS = ('train', 'validation', 'test')
LVIS_SPLITS = ('train', 'val')
OI_LICENCE = 'https://creativecommons.org/licenses/by/2.0'  # same rule as _build / build_stairs_manifest
LVIS_OK_IDS = {4, 5, 7, 8}  # mirrors export.KNOWN_LICENCES (BY, BY-SA, no known restrictions, US gov)
KNOWN_LICENCE_URLS = {'http://creativecommons.org/licenses/by/2.0/', 'http://creativecommons.org/licenses/by-sa/2.0/',
                      'http://flickr.com/commons/usage/', 'http://www.usa.gov/copyright.shtml'}
# (class, tier, LVIS names, OI MIDs). OI None = take the MIDs from the class map (spec A2: "per class map").
TARGETS = [
    ('trash_can', 1, ['trash_can'], ['/m/0bjyj5']), ('fan', 1, ['fan'], ['/m/02x984l']),
    ('stool', 1, ['stool'], ['/m/0fqt361']), ('heater', 1, ['heater'], ['/m/03qhv5']),
    ('radiator', 1, ['radiator'], []), ('water_heater', 1, ['water_heater'], []),
    ('vacuum_cleaner', 1, ['vacuum_cleaner'], []),
    ('piano', 2, ['piano'], ['/m/05r5c']), ('whiteboard', 2, [], ['/m/02d9qx']),
    ('roller_blind', 2, [], ['/m/031b6r']), ('printer', 2, ['printer'], ['/m/01m4t']),
    ('filing_cabinet', 2, ['file_cabinet'], ['/m/047j0r']),
    ('speaker', 2, ['speaker_(stero_equipment)', 'speaker_(stereo_equipment)'], None),
    ('hob', 2, ['stove'], None), ('range_hood', 2, ['fume_hood'], None),
    ('air_conditioner', 2, ['air_conditioner'], None), ('table_lamp', 2, ['table_lamp'], None),
    ('water_dispenser', 2, ['water_cooler'], None), ('spotlight', 2, ['spotlight'], None)]
EXCLUDED = ['shower (OI Shower /m/02f9f_, LVIS shower_head)', 'box', 'lamp (OI Lamp)', 'towel_rack',
            'towel_radiator', 'combi_boiler', 'robot_vacuum', 'smoke_detector', 'freezer', 'dryer',
            'security_camera', 'coat_rack', 'ceiling_light', 'led_panel', 'troffer_light', 'linear_light',
            'office_chair', 'glass_door', 'tv_upper_module']


class Missing(Exception):
    pass


STAGE = ['start']


def stage(name):
    STAGE[0] = name


def sha_size(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest(), os.path.getsize(path)


def load_json(path):
    if str(path).endswith('.zip'):  # as public_meta._load_lvis
        with zipfile.ZipFile(path) as archive:
            names = [n for n in archive.namelist() if n.endswith('.json')]
            if len(names) != 1:  # as _load_lvis: exactly one json member
                raise Missing('invalid LVIS archive (need exactly one .json member)')
            with archive.open(names[0]) as stream:
                return json.load(stream)
    with open(path, encoding='utf-8') as stream:
        return json.load(stream)


def rows(path, required):
    with open(path, newline='', encoding='utf-8-sig') as stream:
        reader = csv.DictReader(stream)
        if not set(required) <= set(reader.fieldnames or []):
            raise Missing(f'{path.name}: columns {required} not all present')
        yield from reader


def first(root, *names):
    for name in names:
        path = root / 'meta/downloads' / name
        if path.is_file():
            return path
    return None


def oi_display(path):
    """MID -> display name from oi-classes.csv (headerless or with the LabelName,DisplayName header)."""
    out = {}
    if path:
        with open(path, newline='', encoding='utf-8-sig') as stream:
            for row in csv.reader(stream):
                if len(row) == 2 and row[0].startswith('/') and row[0] != 'LabelName':
                    out[row[0]] = row[1]
    return out


def hierarchy(path):
    """Direct parents/children from 'Subcategory' only (the same edges public_meta._hierarchy walks)."""
    parents, children = defaultdict(set), defaultdict(set)

    def visit(node):
        for child in node.get('Subcategory', []):
            parents[child['LabelName']].add(node['LabelName'])
            children[node['LabelName']].add(child['LabelName'])
            visit(child)
    visit(load_json(path))
    return parents, children


def closure(start, edges):
    """Transitive set reachable from `start` through `edges` (ancestors or descendants, as _hierarchy)."""
    seen, todo = set(), [start]
    while todo:
        for nxt in edges.get(todo.pop(), ()):
            if nxt not in seen:
                seen.add(nxt)
                todo.append(nxt)
    return seen


def classmap_ids(entry, source):
    """Raw OI/LVIS ids a class-map entry holds for `source` (aliases as public_meta._mapping)."""
    aliases = ('OI', 'oi', 'openimages') if source == 'oi' else ('LVIS', 'lvis')
    values = next((entry[k] for k in aliases if k in entry), []) if isinstance(entry, dict) else []
    out = []
    for v in values if isinstance(values, list) else []:
        out.append(str(v.get('id', v.get('label_id', v.get('name'))) if isinstance(v, dict) else v))
    return out


def scan_oi(root, wanted):
    """Per split: label -> set(image ids) (any box) and -> set(image ids with >=1 unflagged box: IsGroupOf,
    IsDepiction, IsInside all 0, the only boxes _oi turns into positives), plus distinct-label/row counts."""
    by_split, pos_split, info = {}, {}, {}
    for split in OI_SPLITS:
        path = first(root, f'oi-{split}-boxes.csv')
        if not path:
            info[split] = 'missing: oi-%s-boxes.csv' % split
            continue
        found, pos, labels, total = defaultdict(set), defaultdict(set), set(), 0
        for row in rows(path, ['ImageID', 'LabelName']):
            total += 1
            labels.add(row['LabelName'])
            if row['LabelName'] in wanted:
                found[row['LabelName']].add(row['ImageID'])
                if all(str(row.get(k) or '0').strip() in ('0', '0.0') for k in ('IsGroupOf', 'IsDepiction', 'IsInside')):
                    pos[row['LabelName']].add(row['ImageID'])
        by_split[split], pos_split[split] = found, pos
        info[split] = {'box_rows': total, 'distinct_labels': len(labels)}
    return by_split, pos_split, info


def oi_licence_ok(root, split, ids):
    """image id -> (cc_by_2_0, rotation_0) for ids, from oi-<split>-images.csv (same rule as _build)."""
    path = first(root, f'oi-{split}-images.csv')
    out = {}
    if not path:
        return None
    for row in rows(path, ['ImageID', 'License', 'Rotation']):
        if row['ImageID'] in ids:
            out[row['ImageID']] = (row['License'].rstrip('/') == OI_LICENCE,
                                   row['Rotation'].strip() in ('', '0', '0.0'))
    return out


def scan_lvis(root, split):
    """(path, summary) with only what S0 needs; the big json is freed before returning."""
    path = first(root, f'lvis-{split}.json', f'lvis_v1_{split}.json', f'lvis-{split}.json.zip')
    if not path:
        return None, None
    data = load_json(path)
    ann = defaultdict(set)
    for x in data['annotations']:
        ann[x['category_id']].add(x['image_id'])
    summary = {'categories': data['categories'], 'licenses': data.get('licenses', []),
               'img_lic': {i['id']: i.get('license') for i in data['images']}, 'ann': ann}
    del data
    return path, summary


def manifest_index(path):
    """Set of (source, split, id), on-disk spelling of each source, and counts of unknown sources/rows."""
    keys, spelling, extra = set(), {}, Counter()
    with open(path, encoding='utf-8') as stream:
        for line in stream:
            if line.strip():
                row = json.loads(line)
                low = str(row['source']).lower()
                src = 'openimages' if low in ('oi', 'openimages', 'open_images') else 'lvis' if low == 'lvis' else None
                if src is None:
                    extra['unknown_source_rows'] += 1
                    continue
                split = 'val' if src == 'lvis' and row['split'] in ('val', 'validation') else row['split']
                keys.add((src, split, str(row['id'])))
                spelling.setdefault(src, row['source'])
                if spelling[src] != row['source']:
                    extra[f'mixed_{src}_spelling_rows'] += 1
                if 'file_name' in row or 'file' in row:
                    extra['rows_with_file_override'] += 1
    return keys, spelling, extra


def sources_counts(prepared, train_json):
    """(prepared per class: images/boxes public only), (train.json owner/public boxes per class). Counts only."""
    names, prep, exp = {}, {}, {}
    if train_json is not None:
        names = {c['id']: c['name'] for c in train_json['categories']}
        origin = {i['id']: i['source'] for i in train_json['images']}
        for a in train_json['annotations']:
            if a['category_id'] not in names or a['image_id'] not in origin:
                exp.setdefault('?unknown', Counter())['rows'] += 1
                continue
            exp.setdefault(names[a['category_id']], Counter())['owner' if origin[a['image_id']] == 'owner'
                                                               else 'public'] += 1
    if prepared is not None and names:
        for rec in prepared['records']:
            if rec['image']['source'] == 'owner':
                continue
            split = rec['split']
            anns = [a for a in rec['annotations'] if a['category_id'] in names]
            for cid in {a['category_id'] for a in anns}:
                prep.setdefault(names[cid], Counter())[f'images_{split}'] += 1
            for a in anns:
                prep.setdefault(names[a['category_id']], Counter())[f'boxes_{split}'] += 1
    return prep, exp


MID = re.compile(r'/(?:m|g)/[A-Za-z0-9_]+')


def coverage(a):
    root = Path(a.public_root).expanduser()
    report = {'notes': [], 'pins': {}, 'classes': {}}
    note = report['notes'].append
    cmap_path = root / 'meta/results/class-map.json'
    manifest = Path(a.manifest).expanduser() if a.manifest else root / 'manifest-era8.jsonl'
    if not cmap_path.is_file() or not manifest.is_file():
        raise Missing('required input missing: class-map.json and/or manifest-era8.jsonl (flags --public-root, --manifest)')
    stage('class-map')
    cmap = load_json(cmap_path)
    cmap_rows = cmap.get('classes', cmap) if isinstance(cmap, dict) else cmap
    if isinstance(cmap_rows, list):  # list form accepted by _mapping
        cmap_rows = {r.get('key', r.get('class')): r for r in cmap_rows if isinstance(r, dict)}
    if not isinstance(cmap_rows, dict):
        raise Missing('class-map.json: unsupported structure')
    # Name -> MID: the class map's OI_ids is authoritative, oi-classes.csv fills missing names (_resolve_oi).
    display = oi_display(first(root, 'oi-classes.csv'))
    by_name, ambiguous = {}, set()
    for mid, name in display.items():
        if by_name.setdefault(name, mid) != mid:
            ambiguous.add(name)
    by_name.update((cmap.get('OI_ids') or {}) if isinstance(cmap, dict) else {})
    if ambiguous:
        note('oi-classes.csv: %d display names map to more than one MID' % len(ambiguous))
    stage('manifest')
    keys, spelling, extra = manifest_index(manifest)
    for k, v in sorted(extra.items()):
        note(f'manifest: {k}={v} (S0 in_manifest/on_disk ignore these; _build would reject unknown sources / honour file overrides)')
    # Resolve targets: OI MIDs (built-in, else class map), LVIS names -> ids, via the LVIS categories.
    stage('lvis')
    lvis = {s: scan_lvis(root, s) for s in LVIS_SPLITS}
    cats = next((d['categories'] for _, d in lvis.values() if d), [])
    lvis_by_name = {c['name']: c for c in cats}
    plan = {}
    for name, tier, lnames, mids in TARGETS:
        entry = cmap_rows.get(name, {})
        if mids is None:
            raw = classmap_ids(entry, 'oi')
            mids = [m if MID.fullmatch(m) else by_name.get(m) for m in raw]
            mids = [m for m in mids if m]
        ids = [lvis_by_name[n]['id'] for n in lnames if n in lvis_by_name]
        plan[name] = {'tier': tier, 'oi_mids': mids, 'lvis_ids': ids, 'lvis_names_asked': lnames,
                      'classmap_oi': classmap_ids(entry, 'oi'), 'classmap_lvis': classmap_ids(entry, 'lvis')}
        if lnames and not ids:
            stems = [n.split('_')[0] for n in lnames]
            plan[name]['lvis_unresolved_candidates'] = sorted(n for n in lvis_by_name
                                                              if any(s in n for s in stems))[:8]
    # Hierarchy relatives of every target MID: direct and transitive (_hierarchy links all ancestors+descendants).
    stage('hierarchy')
    hier = first(root, 'bbox_labels_600_hierarchy.json')
    parents, children = hierarchy(hier) if hier else ({}, {})
    if not hier:
        note('missing: bbox_labels_600_hierarchy.json')
    rel = {}
    for name, p in plan.items():
        for mid in p['oi_mids']:
            par, chi = parents.get(mid, set()), children.get(mid, set())
            rel[mid] = {'parents': par, 'children': chi, 'siblings': {s for x in par for s in children[x]} - {mid},
                        'ancestors': closure(mid, parents), 'descendants': closure(mid, children)}
    wanted = {m for p in plan.values() for m in p['oi_mids']} | {r for v in rel.values() for g in v.values() for r in g}
    stage('oi-boxes')
    labels, positive, oi_info = scan_oi(root, wanted)
    report['oi_box_csv'] = oi_info
    for split, v in oi_info.items():
        if isinstance(v, str):
            note(v)
        elif v['distinct_labels'] < 500:
            note(f'oi {split} box csv has only {v["distinct_labels"]} distinct labels (OI has ~600): probably pre-filtered')
    report['oi_relatives'] = {}
    for mid, groups in rel.items():
        out = {'name': display.get(mid, ''), 'ignored_by_oi_pipeline': len(groups['ancestors'] | groups['descendants'])}
        for kind, members in groups.items():
            out[kind] = [{'mid': r, 'name': display.get(r, ''),
                          'images': {s: len(labels[s].get(r, ())) for s in labels}} for r in sorted(members)]
        report['oi_relatives'][mid] = out
    # OI licence table of the labelled images.
    stage('oi-images')
    ok_info = {}
    for split in labels:
        ids = {i for p in plan.values() for m in p['oi_mids'] for i in labels[split].get(m, ())}
        ok_info[split] = oi_licence_ok(root, split, ids)
        if ok_info[split] is None:
            note(f'missing: oi-{split}-images.csv')
    for s, (path, d) in lvis.items():
        if d:
            report.setdefault('lvis_licences', {})[s] = {str(x['id']): [x.get('name', ''), x.get('url', ''),
                                                                       x.get('url') in KNOWN_LICENCE_URLS]
                                                         for x in d['licenses']}
        else:
            note(f'missing: lvis {s} json')
    stage('prepared/export')
    prepared = load_json(a.prepared) if a.prepared and Path(a.prepared).is_file() else None
    train_json = load_json(Path(a.export_dir) / 'train.json') if (Path(a.export_dir) / 'train.json').is_file() else None
    if prepared is None:
        note('missing: --prepared (era8b prepared.json); candidates: %s' % sorted(
            str(p.parent.name) for p in (root / 'cache').glob('*/prepared.json')))
    if train_json is None:
        note('missing: --export-dir/train.json (era8b export); prepared class names need it too')
    prep, exp = sources_counts(prepared, train_json)
    del prepared, train_json
    note('accepted/gap are upper bounds: EXIF orientation != 1 and min_box_px cannot be checked without decoding images')
    note('in_manifest_era8 counts any manifest row with the key; _build also needs a row class hit on a mapped label')
    stage('classes')
    images_dir = root / 'images'

    def on_disk(k):
        src, split, i = k
        for d in ([split, 'validation'] if (src, split) == ('lvis', 'val') else [split]):
            if (images_dir / spelling.get(src, src) / d / f'{i}.jpg').is_file():  # stat only
                return True
        return False
    for name, p in plan.items():
        r = dict(p, oi={}, lvis={})
        accepted = set()
        for split in labels:
            ids = {i for m in p['oi_mids'] for i in labels[split].get(m, ())}
            pos = {i for m in p['oi_mids'] for i in positive[split].get(m, ())}
            info = ok_info[split]
            r['oi'][split] = {'images': len(ids), 'positive_images': len(pos)}
            if info is not None:
                r['oi'][split]['cc_by_2_0_rot0'] = sum(1 for i in ids if info.get(i) == (True, True))
                good = {i for i in pos if info.get(i) == (True, True)}
                r['oi'][split]['positive_cc_by_2_0_rot0'] = len(good)
                accepted |= {('openimages', split, i) for i in good}
        for s, (path, d) in lvis.items():
            if not d:
                r['lvis'][s] = 'missing: lvis json'
                continue
            ids = set().union(*[d['ann'].get(c, set()) for c in p['lvis_ids']]) if p['lvis_ids'] else set()
            good = {i for i in ids if d['img_lic'].get(i) in LVIS_OK_IDS}
            r['lvis'][s] = {'images': len(ids), 'licence_ok': len(good)}
            accepted |= {('lvis', s, str(i)) for i in good}
        in_manifest = {k for k in accepted if k in keys}
        present = sum(1 for k in accepted if on_disk(k))
        r.update(accepted=len(accepted), in_manifest_era8=len(in_manifest), on_disk=present,
                 gap=len(accepted) - len(in_manifest), gap_vs_disk=len(accepted) - present,  # gap: spec A2.1
                 era8b_prepared_public=dict(prep.get(name, {})) if prep else None,
                 era8b_train_json_boxes=dict(exp.get(name, {})) if exp else None)
        report['classes'][name] = r
    del lvis_by_name
    # LVIS dictionary strings (public text) for the look-alike audit.
    report['lvis_dictionary'] = {n: [{'name': c['name'], 'synonyms': c.get('synonyms', []),
                                      'def120': (c.get('def') or '')[:120]} for c in cats if c['id'] in p['lvis_ids']]
                                 for n, p in plan.items()}
    report['excluded_proxy_only_or_unsourced'] = EXCLUDED
    # Pins: path + sha256 + size.
    stage('pins')
    pins = {'class-map': cmap_path, 'manifest-era8': manifest, 'oi-classes': first(root, 'oi-classes.csv'),
            'hierarchy': hier, 'related-classes': Path(a.related) if a.related else None,
            'prepared': Path(a.prepared) if a.prepared else None,
            'export-train.json': Path(a.export_dir) / 'train.json', 'export-export.json': Path(a.export_dir) / 'export.json'}
    for s in OI_SPLITS:
        for k in (f'oi-{s}-boxes.csv', f'oi-{s}-images.csv', f'{s}-annotations-human-imagelabels-boxable.csv'):
            pins[k] = first(root, k)
    for s in LVIS_SPLITS:
        pins[f'lvis-{s}'] = lvis[s][0]
    for key, path in sorted(pins.items()):
        if path and Path(path).is_file():
            digest, size = sha_size(path)
            report['pins'][key] = {'path': str(path), 'sha256': digest, 'bytes': size}
        else:
            report['pins'][key] = f'missing: {key}'
    return report


def table(rep):
    out = ['class            tier  OI img tr/va/te        OI unflagged+ccby2+rot0 tr/va/te  LVIS tr/va  LVISlic tr/va  accepted  in_era8  disk  gap  era8b-sel(img/box,train)  era8b-train.json own/pub']
    for n, r in rep['classes'].items():
        oi = [r['oi'].get(s, {}) for s in OI_SPLITS]
        lv = [r['lvis'].get(s, {}) for s in LVIS_SPLITS]
        g = lambda d, k: d.get(k, '?') if isinstance(d, dict) else '?'
        p, e = r['era8b_prepared_public'], r['era8b_train_json_boxes']
        out.append('%-16s %-4s  %-22s %-22s %-11s %-13s %8s %8s %5s %5s  %-25s %s' % (
            n, r['tier'], '/'.join(str(g(d, 'images')) for d in oi), '/'.join(str(g(d, 'positive_cc_by_2_0_rot0')) for d in oi),
            '/'.join(str(g(d, 'images')) for d in lv), '/'.join(str(g(d, 'licence_ok')) for d in lv), r['accepted'],
            r['in_manifest_era8'], r['on_disk'], r['gap'],
            'n/a' if p is None else '%s/%s' % (p.get('images_train', 0), p.get('boxes_train', 0)),
            'n/a' if e is None else '%s/%s' % (e.get('owner', 0), e.get('public', 0))))
    out.append('')
    out.append('OI box CSV (pre-filter check): ' + json.dumps(rep['oi_box_csv'], sort_keys=True))
    for n, r in rep['classes'].items():
        extra = []
        if r['oi_mids'] == []:
            extra.append('OI: no MID (class map OI=%s)' % r['classmap_oi'])
        for s in OI_SPLITS:
            if r['oi_mids'] and s in rep['oi_box_csv'] and not isinstance(r['oi'].get(s), dict):
                extra.append(f'oi {s}: missing')
        if r['oi_mids'] and r['oi'] and all(r['oi'][s]['images'] == 0 for s in r['oi']):
            extra.append('OI label absent from local box CSV (possibly pre-filtered)')
        if r['lvis_names_asked'] and not r['lvis_ids']:
            extra.append('LVIS name not found, candidates %s' % r.get('lvis_unresolved_candidates'))
        if extra:
            out.append(f'  {n}: ' + '; '.join(extra))
    out.append('Relatives (images per OI split tr/va/te; ancestors+descendants = what _oi turns into ignore regions):')
    for mid, v in rep['oi_relatives'].items():
        out.append(f'  {v["name"]} {mid} (ignored_by_oi_pipeline={v["ignored_by_oi_pipeline"]})')
        for kind in ('parents', 'children', 'siblings', 'ancestors', 'descendants'):
            out.append('    %s: %s' % (kind, '; '.join('%s %s %s' % (x['name'], x['mid'], '/'.join(
                str(x['images'].get(s, 0)) for s in OI_SPLITS)) for x in v[kind]) or '-'))
    out.append('LVIS dictionary (name | synonyms | def[:120]):')
    for n, rows_ in rep['lvis_dictionary'].items():
        for c in rows_:
            out.append(f'  {n}: {c["name"]} | {c["synonyms"]} | {c["def120"]}')
    out.append('Excluded (proxy-only / no usable source, no fetch): ' + ', '.join(rep['excluded_proxy_only_or_unsourced']))
    out.append('Pins:')
    for k, v in rep['pins'].items():
        out.append('  %-26s %s' % (k, v if isinstance(v, str) else f'{v["sha256"]} {v["bytes"]}B'))
    out += ['Notes: ' + n for n in rep['notes']]
    return '\n'.join(out)


def parse(argv):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--public-root', default='~/renoda/data/public')
    ap.add_argument('--manifest', help='default <public-root>/manifest-era8.jsonl')
    ap.add_argument('--prepared', help='era8b cache <public-root>/cache/<config sha>/prepared.json')
    ap.add_argument('--export-dir', default='~/renoda-veri/exports/final-2026-11-era8b')
    ap.add_argument('--related', default=str(Path(__file__).resolve().parents[1] / 'detector-data/src/renoda_data/related-classes.json'))
    ap.add_argument('--out', help='JSON report path; must not exist')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args(argv)
    a.export_dir = str(Path(a.export_dir).expanduser())
    return a


def main(argv=None):
    a = parse(argv)
    if a.selftest:
        return selftest()
    sink = None
    try:
        if a.out:  # claim the output first ('x' = never overwrite, also refuses a symlink)
            sink = open(a.out, 'x')
    except OSError as error:
        sys.exit(f'refusing: cannot create --out ({type(error).__name__})')
    try:
        rep = coverage(a)
        if sink:
            json.dump(rep, sink, indent=1, sort_keys=True)
            sink.close()
            sink = None
        print(table(rep))
    except Missing as error:  # message is our own text: file names / flags only
        sys.exit(f'error: {error}')
    except Exception as error:  # never print exception text: it could carry a row value
        sys.exit(f'error: {type(error).__name__} in stage {STAGE[0]}')
    finally:
        if sink:
            sink.close()
    return 0


def selftest():
    import contextlib
    import io
    secrets = ['IMG_SECRET_7f3a', '/home/owner/private/frame_0042.jpg', 'OWNER_FRAME_9c1d']
    S = secrets[0]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / 'meta/downloads').mkdir(parents=True)
        (root / 'meta/results').mkdir(parents=True)
        d = root / 'meta/downloads'
        (root / 'meta/results/class-map.json').write_text(json.dumps({'classes': {'fan': {'OI': ['Mechanical fan'], 'LVIS': ['fan']}}}))
        (d / 'oi-classes.csv').write_text('/m/02x984l,Mechanical fan\n/m/0par,Home appliance\n/m/0sib,Ceiling fan\n/m/0kid,Fan blade\n')
        (d / 'bbox_labels_600_hierarchy.json').write_text(json.dumps({'LabelName': '/m/0bl9f', 'Subcategory': [
            {'LabelName': '/m/0par', 'Subcategory': [{'LabelName': '/m/02x984l', 'Subcategory': [{'LabelName': '/m/0kid'}]},
                                                     {'LabelName': '/m/0sib'}]}]}))
        for s in OI_SPLITS:
            tr = s == 'train'
            (d / f'oi-{s}-boxes.csv').write_text('ImageID,LabelName,IsGroupOf,IsDepiction,IsInside\n' + (
                f'a,/m/02x984l,0,0,0\na,/m/02x984l,0,0,0\nb,/m/02x984l,0,0,0\nc,/m/0sib,0,0,0\n{S},/m/02x984l,1,0,0\n'
                'e,/m/0kid,0,0,0\n' if tr else 'z,/m/other,0,0,0\n'))
            (d / f'oi-{s}-images.csv').write_text('ImageID,License,Rotation\n' + ''.join(
                f'{i},{lic},{rot}\n' for i, lic, rot in (('a', OI_LICENCE + '/', ''), ('b', OI_LICENCE + '/', '90'), ('c', 'x', '0'),
                                                         (S, OI_LICENCE, '0.0'), ('e', 'x', ''), ('z', 'x', ''))))
        lv = {'categories': [{'id': 7, 'name': 'fan', 'synonyms': ['fan'], 'def': 'a fan'}], 'licenses': [{'id': 4, 'url': 'http://creativecommons.org/licenses/by/2.0/'}],
              'images': [{'id': 1, 'license': 4}, {'id': 2, 'license': 1}], 'annotations': [
                  {'image_id': 1, 'category_id': 7}, {'image_id': 2, 'category_id': 7}]}
        (d / 'lvis_v1_train.json').write_text(json.dumps(lv))
        (d / 'lvis_v1_val.json').write_text(json.dumps(dict(lv, annotations=[], images=[])))
        (root / 'manifest-era8.jsonl').write_text(json.dumps({'source': 'openimages', 'split': 'train', 'id': 'a'}) + '\n' +
                                                  json.dumps({'source': 'weird', 'split': 'train', 'id': 'q'}) + '\n')
        (root / 'images/openimages/train').mkdir(parents=True)
        (root / 'images/openimages/train/a.jpg').write_bytes(b'')  # stat-only, never read
        ex = root / 'exp'
        ex.mkdir()
        (ex / 'train.json').write_text(json.dumps({'categories': [{'id': 1, 'name': 'fan'}], 'images': [
            {'id': 1, 'source': 'owner', 'file_name': secrets[1]}, {'id': 2, 'source': 'openimages', 'file_name': S}], 'annotations': [
            {'image_id': 1, 'category_id': 1}, {'image_id': 2, 'category_id': 1}, {'image_id': 2, 'category_id': 1},
            {'image_id': 99, 'category_id': 1}]}))
        (root / 'prepared.json').write_text(json.dumps({'records': [{'split': 'train', 'key': secrets[2], 'image': {'source': 'openimages', 'file_name': secrets[1]},
                                                                      'annotations': [{'category_id': 1}] * 2}]}))
        argv = ['--public-root', str(root), '--export-dir', str(ex), '--prepared', str(root / 'prepared.json')]
        rep = coverage(parse(argv))
        r = rep['classes']['fan']
        assert r['oi']['train'] == {'images': 3, 'positive_images': 2, 'cc_by_2_0_rot0': 2, 'positive_cc_by_2_0_rot0': 1}, r['oi']
        assert r['lvis']['train'] == {'images': 2, 'licence_ok': 1}, r['lvis']
        assert (r['accepted'], r['in_manifest_era8'], r['on_disk'], r['gap']) == (2, 1, 1, 1), r
        assert r['era8b_train_json_boxes'] == {'owner': 1, 'public': 2}, r
        assert r['era8b_prepared_public'] == {'images_train': 1, 'boxes_train': 2}, r
        relatives = rep['oi_relatives']['/m/02x984l']
        assert [x['name'] for x in relatives['siblings']] == ['Ceiling fan']
        assert relatives['siblings'][0]['images']['train'] == 1
        assert [x['name'] for x in relatives['descendants']] == ['Fan blade'] and relatives['ignored_by_oi_pipeline'] == 3
        assert any('unknown_source_rows=1' in n for n in rep['notes'])
        # Privacy: nothing planted in any input may reach stdout or the JSON.
        out = root / 'r.json'
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            assert main(argv + ['--out', str(out)]) == 0
        text = buffer.getvalue() + out.read_text()
        assert 'fan' in text and all(x not in text for x in secrets), 'privacy leak'
        # Overwrite refusal (non-vacuous: same valid inputs, existing --out stays untouched).
        before = out.read_text()
        try:
            main(argv + ['--out', str(out)])
            raise AssertionError('overwrite not refused')
        except SystemExit as exit_:
            assert 'refusing' in str(exit_) and out.read_text() == before
        # Error path prints only type + stage, never row content.
        (root / 'prepared.json').write_text('{"records": [{"split": "train", "key": "%s"}]}' % secrets[2])
        err = io.StringIO()
        try:
            with contextlib.redirect_stderr(err):
                main(argv)
            raise AssertionError('expected failure')
        except SystemExit as exit_:
            assert 'KeyError' in str(exit_) and secrets[2] not in str(exit_), exit_
        # All OI box CSVs missing: notes, no crash.
        for s in OI_SPLITS:
            (d / f'oi-{s}-boxes.csv').unlink()
        (root / 'prepared.json').unlink()
        rep = coverage(parse(argv))
        assert table(rep) and any('missing: oi-train-boxes.csv' in n for n in rep['notes'])
    print('selftest ok')
    return 0


if __name__ == '__main__':
    sys.exit(main())
