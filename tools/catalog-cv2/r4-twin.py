"""CV2-05f2d: independent Python twin of the r4 freeze (`packages/catalog-manifest/src/r4-freeze.ts`), promoted and corrected from
`docs/tasks/catalog/cv2-05f-run-20261029/helpers/r4_draft.py.txt`. It restates the anchor rule and the families derivation from the run-1b
`report.json` and `manifests.json` so that the release packet can compare the two implementations by sha256 on the real inputs (a difference stops
the release). It is not a pinned tool and writes no pin; it needs no repository code and no network.

    python3 -I -B tools/catalog-cv2/r4-twin.py --report R --manifests M --sibling-of-seeded S --r3 R3 --out-dir D

`--r3` is the committed raw r3 file (`packages/catalog-manifest/data/selection-r3.json`). Writes `selection-r4-bulk.json` and
`selection-r4-families.json` into the new directory D (exclusive create: an existing file is an error) and prints their raw sha256. The bytes
follow `stableJson`: sorted keys, 2-space indent, LF, trailing newline; keys and values are ASCII, so `json.dumps(sort_keys=True, indent=2,
ensure_ascii=False)` is byte-identical to it.

Hard stops (the draft silently took `seeded[0]` and skipped anchorless families): `r4_duplicate_model_row`, `r4_seed_missing`,
`r4_seed_not_admitted`, `r4_family_multiple_seeded`, `r4_sibling_without_seeded_family`, `r4_sibling_outranks_anchor`, `r4_family_too_large`, `r4_r3_cite_path_mismatch`,
`r4_universe_mismatch`.
"""
import argparse
import hashlib
import json
import os
import re
import sys

RULE_TEXT = ('anchor = (admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)')
BULK_REVISION = 'r4-bulk-abo-1'
FAMILIES_REVISION = 'r4-bulk-abo-1-families'
MIN_IMAGE_SHORT_EDGE = 800   # DEFAULT_LIMITS.minImageShortEdge
MAX_FAMILY_MEMBERS = 40      # CV2-05v 7.4
FRONT_FLAGS = ('front_unscreened', 'front_not_attested')
CODE = re.compile(r'^[a-z][a-z0-9_]{0,79}$')


class Stop(Exception):
    """A stable error code, as the TypeScript tool throws it."""


def need(ok, code):
    if not ok:
        raise Stop(code)


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def dump(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def sort_key(row):
    """compareAnchorRows: admitted desc, front flag last, distinct images desc, triangles desc, id ascending (code points = byte order, ids are ASCII)."""
    return (not row['admitted'], row['front'], -row['distinct'], -row['triangles'], row['modelId'])


def universe_rows(manifests, gate_rows, additions_ids, r3_abo):
    """Every additions model plus the selected r3 ABO models (the unselected base ABO models are outside)."""
    rows = []
    for manifest in manifests:
        for record in manifest['records']:
            if record['source'] != 'abo':
                continue
            model_id = record['modelId']
            if 'abo:' + model_id not in additions_ids and model_id not in r3_abo:
                continue
            front = any(i.get('code') == 'source_flag' and i.get('flag') in FRONT_FLAGS for i in (record.get('information') or []))
            distinct = len({i['sha256'] for i in record['images'] if min(i['width'], i['height']) >= MIN_IMAGE_SHORT_EDGE})
            gate = gate_rows.get('abo:' + model_id)
            rows.append(dict(
                modelId=model_id, family=record['familyKey'], admitted=gate is not None and gate['admitted'] is True,
                front=front, distinct=distinct, triangles=(record.get('primary') or {}).get('triangles') or 0,
                reasons=list(gate['reasons']) if gate is not None else [], category=record.get('categorySlug')))
    return rows


def derive(report, report_sha, manifests, sibling_ids, r3_bytes):
    r3 = json.loads(r3_bytes)
    r3_sha = sha256(r3_bytes)
    r3_abo = {r['modelId'] for r in r3['records'] if r['source'] == 'abo'}
    bulk = report['adapter']['bulk']
    cites = [a for a in report['gate']['sourceArtifacts'] if a.get('kind') == 'selection' and a['sha256'] == r3_sha]
    need(len(cites) == 1, 'r4_r3_cite_path_mismatch')
    gate_rows = {r['id']: r for r in report['gate']['records']}
    rows = universe_rows(manifests, gate_rows, set(bulk['gateIds']), r3_abo)
    need(len({r['modelId'] for r in rows}) == len(rows), 'r4_duplicate_model_row')
    by_model = {r['modelId']: r for r in rows}
    for model_id in sorted(r3_abo):
        need(model_id in by_model, 'r4_seed_missing')
        need(by_model[model_id]['admitted'], 'r4_seed_not_admitted')
    by_family = {}
    for row in rows:
        by_family.setdefault(row['family'], []).append(row)
    families, staged, new_anchors, without_admitted = [], [], [], 0
    for family in sorted(by_family):
        members = by_family[family]
        staged.extend(dict(modelKey='abo:model:' + r['modelId'], reasons=r['reasons']) for r in members if not r['admitted'])
        admitted = [r for r in members if r['admitted']]
        if not admitted:
            without_admitted += 1
            continue
        seeded = [r for r in admitted if r['modelId'] in r3_abo]
        need(len(seeded) <= 1, 'r4_family_multiple_seeded')
        if seeded:
            anchor = seeded[0]['modelId']
        else:
            candidates = [r for r in admitted if r['modelId'] not in sibling_ids]
            need(candidates, 'r4_sibling_without_seeded_family')
            anchor = sorted(candidates, key=sort_key)[0]['modelId']
            # The loader re-derives a non-seeded family's anchor over ALL its admitted members: a sibling that outranks the best non-sibling stops the freeze.
            need(sorted(admitted, key=sort_key)[0]['modelId'] == anchor, 'r4_sibling_outranks_anchor')
            new_anchors.append(anchor)
        keys = sorted('abo:model:' + r['modelId'] for r in admitted)
        need(len(keys) <= MAX_FAMILY_MEMBERS, 'r4_family_too_large')
        families.append(dict(productKey=family, anchor='abo:model:' + anchor, members=keys))
    staged.sort(key=lambda s: s['modelKey'])
    new_anchors.sort()
    records = [dict(source=r['source'], modelId=r['modelId']) for r in r3['records']]
    records += [dict(source='abo', modelId=m) for m in new_anchors]
    records.sort(key=lambda r: r['source'] + ':' + r['modelId'])
    bulk_file = dict(
        schemaVersion=1, revision=BULK_REVISION, records=records,
        sourceArtifacts=[dict(kind='selection', path=cites[0]['path'], sha256=r3_sha)])
    families_file = dict(
        schemaVersion=1, revision=FAMILIES_REVISION, rule=dict(text=RULE_TEXT),
        derivation=dict(dryRunReportSha256=report_sha, candidatesSha256=bulk['candidatesSha256'], familiesSha256=bulk['familiesSha256']),
        families=families, staged=staged)
    admitted_total = sum(1 for r in rows if r['admitted'])
    need(len(staged) == len(rows) - admitted_total, 'r4_universe_mismatch')
    need(len(families) == len(r3_abo) + len(new_anchors), 'r4_universe_mismatch')
    summary = dict(universe=len(rows), admitted=admitted_total, staged=len(staged), newAnchors=len(new_anchors),
                   families=len(families), familiesWithoutAdmitted=without_admitted)
    return dump(bulk_file), dump(families_file), summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    for flag in ('report', 'manifests', 'sibling-of-seeded', 'r3', 'out-dir'):
        parser.add_argument('--' + flag, required=True)
    args = parser.parse_args(argv)
    def read(path):
        with open(path, 'rb') as handle:
            return handle.read()
    report_bytes = read(args.report)
    report = json.loads(report_bytes)
    manifests = json.loads(read(args.manifests))
    sibling = json.loads(read(args.sibling_of_seeded))['modelIds']
    bulk_bytes, families_bytes, summary = derive(report, sha256(report_bytes), manifests, set(sibling), read(args.r3))
    os.makedirs(args.out_dir, exist_ok=True)
    for name, raw in (('selection-r4-bulk.json', bulk_bytes), ('selection-r4-families.json', families_bytes)):
        with open(os.path.join(args.out_dir, name), 'xb') as handle:   # never overwrite
            handle.write(raw)
    print(json.dumps(dict(bulkSha256=sha256(bulk_bytes), familiesSha256=sha256(families_bytes), **summary), sort_keys=True))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Stop as stop:
        print(str(stop), file=sys.stderr)
        sys.exit(1)
