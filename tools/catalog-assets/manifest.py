"""Fail-closed offline catalogue gate; Python stdlib only."""
import argparse
import hashlib
import json
import math
import os
import tempfile
from pathlib import Path

AXES = ('width', 'depth', 'height')
HOLDS = {'toaster-2-slot', 'fan-pedestal', 'sink-kitchen-steel'}

def digest(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()

def dimensions(d):
    return isinstance(d, dict) and all(isinstance(d.get(k), (float, int)) and not isinstance(d[k], bool) and math.isfinite(d[k]) and d[k] > 0 for k in AXES)

def overlay(rows, corrections):
    out = {r['source_id']: r for r in rows}
    names = {r['name']: r['source_id'] for r in rows}
    for r in corrections:
        if r['name'] not in names or names[r['name']] != r['source_id']:
            raise ValueError('correction must replace an existing name/id')
        out[r['source_id']] = r
    return list(out.values())

def gate(c, receipt, visual):
    reasons = []
    if not receipt or receipt.get('status') != 'numeric_pass' or not receipt.get('terminal'):
        return (['prepared_unverified'] if not receipt else ['NUMERIC_FAILURE']), False
    if receipt.get('input_sha256') != c.get('input_sha256'):
        reasons.append('INPUT_IDENTITY')
    try:
        if digest(c['source_path']) != c['input_sha256']:
            reasons.append('SOURCE_HASH')
        if digest(receipt['primary']['path']) != receipt['primary']['sha256']:
            reasons.append('OUTPUT_HASH')
    except (OSError, KeyError):
        reasons.append('MISSING_FILE')
    measured = receipt.get('primary', {}).get('stats', {}).get('size', {})
    for field, tolerance in [('declared_dimensions', .05), ('target_dimensions', .10)]:
        d = c.get(field)
        if field == 'target_dimensions' and c.get('source_kind') != 'sam':
            continue
        if not dimensions(d) or not dimensions(measured):
            reasons.append(field.upper())
        elif any(abs(measured[k] / d[k] - 1) > tolerance + 1e-12 for k in AXES):
            reasons.append(field.upper() + '_MISMATCH')
    for field in ('family_id', 'variant_id', 'category_slug', 'mount', 'front', 'origin', 'unit_evidence', 'licence', 'author', 'source_url', 'licence_url'):
        if not isinstance(c.get(field), str) or not c[field].strip() or c[field] in ('unknown', 'unresolved'):
            reasons.append('MISSING_' + field.upper())
    photos = c.get('photos', [])
    if len(photos) < 2:
        reasons.append('PHOTO_COUNT')
    for p in photos:
        if p.get('source_id') != c['source_id'] or not all(p.get(k) for k in ('author', 'licence', 'source_url', 'licence_url', 'path', 'sha256')):
            reasons.append('PHOTO_PROVENANCE')
        if not all(isinstance(p.get(k), int) and p[k] >= 800 for k in ('width', 'height')):
            reasons.append('PHOTO_SIZE')
        try:
            if digest(p['path']) != p['sha256']:
                reasons.append('PHOTO_HASH')
        except (OSError, KeyError):
            reasons.append('PHOTO_FILE')
    if not dimensions(c.get('source_dimensions')):
        reasons.append('SOURCE_DIMENSIONS')
    kinds = {p.get('role') for p in photos}
    expected_roles = {'studio', 'room'} if c.get('source_kind') == 'fixture' else {'source', 'studio'} if c.get('source_kind') == 'sam' else {'source'}
    if not expected_roles.issubset(kinds) or len({p.get('sha256') for p in photos}) < 2:
        reasons.append('PHOTO_ROLES_OR_DUPLICATE')
    provenance = not reasons
    if not visual or visual.get('decision') != 'pass' or visual.get('primary_sha256') != receipt['primary']['sha256'] or not visual.get('reviewer'):
        reasons.append('needs_visual_review')
    if c.get('name') in HOLDS and not (visual or {}).get('clears_prior_hold'):
        reasons.append('PRIOR_VISUAL_HOLD')
    return sorted(set(reasons)), provenance

def load(p):
    return [strict_json(x) for x in Path(p).read_text().splitlines() if x.strip()] if p else []

BUNDLE_FILES = ('accepted.jsonl', 'rejected.jsonl', 'prepared_unverified.jsonl', 'curated.jsonl', 'report.json')

def serialize(value):
    return json.dumps(value, sort_keys=True, allow_nan=False)

def write_file(path, data):
    with path.open('xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())

def publish_bundle(out, groups, curated, report):
    # All serialization, including otherwise-unused candidate metadata, precedes
    # any output creation. A directory without COMPLETE.json is never consumable.
    payloads = {k + '.jsonl': ''.join(serialize(row) + '\n' for row in rows).encode()
                for k, rows in {**groups, 'curated': curated}.items()}
    payloads['report.json'] = (serialize(report) + '\n').encode()
    if set(payloads) != set(BUNDLE_FILES):
        raise ValueError('invalid bundle deliverables')
    complete = (serialize({'schema_version': 1, 'files': {
        name: {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
        for name, data in payloads.items()}}) + '\n').encode()
    out = Path(out)
    out.mkdir()  # Exclusive new directory; interrupted runs cannot be overwritten.
    for name, data in payloads.items():
        write_file(out / name, data)
    fd, temporary = tempfile.mkstemp(prefix='.completion-', dir=out)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(complete)
            f.flush()
            os.fsync(f.fileno())
        os.link(temporary, out / 'COMPLETE.json')  # Atomic exclusive commit point.
    finally:
        os.unlink(temporary)

def strict_json(text):
    def invalid(value):
        raise ValueError('non-finite JSON: ' + value)
    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            invalid(value)
        return number
    return json.loads(text, parse_constant=invalid, parse_float=finite_float)

def verify_bundle(out):
    """Consumers must use this gate; return the verified in-memory snapshot."""
    out = Path(out)
    marker = out / 'COMPLETE.json'
    if marker.is_symlink():
        raise ValueError('symlink completion marker')
    complete = strict_json(marker.read_bytes())
    if complete.get('schema_version') != 1 or set(complete.get('files', {})) != set(BUNDLE_FILES):
        raise ValueError('invalid completion marker')
    verified = {}
    for name in BUNDLE_FILES:
        file = out / name
        if file.is_symlink():
            raise ValueError('symlink deliverable')
        data = file.read_bytes()
        expected = complete['files'][name]
        if len(data) != expected['bytes'] or hashlib.sha256(data).hexdigest() != expected['sha256']:
            raise ValueError('bundle hash mismatch: ' + name)
        verified[name] = ([strict_json(line) for line in data.splitlines() if line.strip()]
                          if name.endswith('.jsonl') else strict_json(data))
    return verified

def select_curated(accepted, selected):
    curated, failures = [], []
    for selection in selected:
        candidate = accepted.get(selection['source_id'])
        if candidate is None:
            failures.append({**selection, 'reason': 'NOT_ACCEPTED'})
        elif candidate['category_slug'] != selection['category_slug']:
            failures.append({**selection, 'reason': 'SELECTED_CATEGORY_MISMATCH',
                             'actual_category_slug': candidate['category_slug']})
        else:
            curated.append(candidate)
    return curated, failures

def main():
    a = argparse.ArgumentParser()
    for k in ('candidates', 'receipts', 'visual', 'selection', 'output'):
        a.add_argument('--' + k)
    a.add_argument('--verify-bundle')
    a.add_argument('--corrections')
    o = a.parse_args()
    if o.verify_bundle:
        verify_bundle(o.verify_bundle)
        print('bundle verified')
        return
    if not all(getattr(o, k) for k in ('candidates', 'receipts', 'visual', 'selection', 'output')):
        a.error('candidates, receipts, visual, selection and output are required')
    candidates = load(o.candidates)
    if len({c['source_id'] for c in candidates}) != len(candidates):
        raise ValueError('duplicate candidate')
    candidates = overlay(candidates, load(o.corrections))
    receipts = {}
    # Ordered append-only receipts: latest terminal observation wins, including failures.
    for r in load(o.receipts):
        if r.get('terminal'):
            receipts[r['source_id']] = r
    visual = {v['source_id']: v for v in load(o.visual)}
    groups = {'accepted': [], 'rejected': [], 'prepared_unverified': []}
    for c in sorted(candidates, key=lambda c: c['source_id']):
        r = receipts.get(c['source_id'])
        reasons, provenance = gate(c, r, visual.get(c['source_id']))
        group = 'prepared_unverified' if reasons == ['prepared_unverified'] else 'rejected' if reasons else 'accepted'
        groups[group].append({**c, 'receipt': r, 'reasons': reasons, 'numeric_pass': bool(r and r.get('status') == 'numeric_pass'), 'provenance_pass': provenance, 'visual_pass': bool(r and r.get('status') == 'numeric_pass') and not any(x in reasons for x in ('needs_visual_review', 'PRIOR_VISUAL_HOLD', 'prepared_unverified')), 'import_ready': group == 'accepted'})
    selected = load(o.selection)
    if len({s['source_id'] for s in selected}) != len(selected):
        raise ValueError('duplicate selection')
    accepted = {c['source_id']: c for c in groups['accepted']}
    curated, failures = select_curated(accepted, selected)
    coverage = {}
    for c in curated:
        coverage[c['category_slug']] = coverage.get(c['category_slug'], 0) + 1
    report = {'schema_version': 1, 'counts': {k: len(v) for k, v in groups.items()}, 'curated_count': len(curated), 'selected_failures': failures, 'category_coverage': coverage, 'category_gaps': sorted({s['category_slug'] for s in selected} - set(coverage)), 'shortfall_to_266': max(0, 266 - len(curated)), 'substitutes': []}
    publish_bundle(o.output, groups, curated, report)
    verify_bundle(o.output)
    print(serialize(report))

if __name__ == '__main__':
    main()
