"""Consented private data lifecycle. Output is numeric metadata only."""

import hashlib
import os
import re
import shutil
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path

from .privacy import clear_review_lock


def now():
    return datetime.now(timezone.utc).isoformat()


def home(private, code):
    if not re.fullmatch(r'[EM]\d{2,3}', code):
        raise ValueError('InvalidCode')
    return private.path('homes', code)


def meta(private, code):
    value = private.read_json(home(private, code) / 'meta.json')
    if value is None:
        raise ValueError('UnknownCode')
    return value


def hashes(value):
    return [v['sha256'] for v in value.get('videos', [])]


def codes_in_run(run):
    codes = run.get('codes', run.get('codes_per_split', {}))
    if isinstance(codes, dict):
        return {code for values in codes.values() for code in values}
    return set(codes)


def all_meta(private):
    homes = private.path('homes')
    if not homes.exists():
        return []
    return [meta(private, p.name) for p in sorted(homes.iterdir()) if private.path(p).is_dir()]


def heldout_check(private, site_id, video_hashes):
    forbidden = private.rows('forgotten.jsonl')
    current = {m['code']: m for m in all_meta(private)}
    for run in private.rows('runs.jsonl'):
        forbidden.append(run)
        forbidden.extend(current[c] for c in codes_in_run(run) if c in current)
    for item in forbidden:
        sites = set(item.get('site_ids', []))
        if item.get('site_id'):
            sites.add(item['site_id'])
        sites.update(v for group in item.get('sites_per_split', {}).values() for v in group)
        used = set(item.get('video_sha256', [])) | set(hashes(item))
        used.update(v for group in item.get('video_hashes_per_split', {}).values() for v in group)
        if site_id in sites or set(video_hashes) & used:
            raise ValueError('HeldoutLeak')


def init(private, code, site, kind, role, consent_uses, consent_date, consent_ref):
    target = home(private, code)
    if kind not in ('home', 'store') or code[0] != ('E' if kind == 'home' else 'M'):
        raise ValueError('CodeKindMismatch')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', site):
        raise ValueError('InvalidSitePseudonym')
    uses = set(consent_uses.split(','))
    date.fromisoformat(consent_date)
    if not consent_ref.strip() or not uses or not uses <= {'train', 'test'}:
        raise ValueError('InvalidConsent')
    if role not in ('train', 'test', 'calibration'):
        raise ValueError('InvalidRole')
    if kind == 'store' and role != 'train':
        raise ValueError('StoreMustTrain')
    if ('train' if role == 'train' else 'test') not in uses:
        raise ValueError('ConsentUseRequired')
    if any(row['code'] == code for row in private.rows('forgotten.jsonl')):
        raise ValueError('ForgottenCode')
    clear_review_lock(private, target)
    previous = private.read_json(target / 'meta.json')
    if previous:
        if previous['site_id'] != site or previous['kind'] != kind:
            raise ValueError('ImmutableSite')
        if previous['role'] != role and (private.path(target / 'labels.json').exists()
            or private.path(target / 'prelabels.json').exists()
            or any(target.glob('teacher-*.json'))):
            raise ValueError('ImmutableRole')
    if role != 'train':
        heldout_check(private, site, hashes(previous or {}))
    value = {
        'code': code, 'site_id': site, 'kind': kind, 'role': role,
        'consent': {'uses': sorted(uses), 'date': consent_date, 'consent_ref': consent_ref},
        'created_at': (previous or {}).get('created_at', now()),
        'videos': (previous or {}).get('videos', []),
    }
    private.mkdir(target)
    private.mkdir('inbox')
    private.mkdir(target / 'videos')
    private.mkdir(target / 'frames')
    private.write_json(target / 'meta.json', value)
    return {'code': code, 'role': role}


def assert_mutable(private, code):
    target = home(private, code)
    clear_review_lock(private, target)
    if private.path(target / 'labels.json').exists():
        raise ValueError('LabelsExist')
    return target


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def ingest(private, code, files):
    value = meta(private, code)
    target = assert_mutable(private, code)
    inbox = private.path('inbox')
    existing = {h for m in all_meta(private) for h in hashes(m)}
    existing.update(h for row in private.rows('forgotten.jsonl') for h in row['video_sha256'])
    pending = []
    destinations = set()
    for file in files:
        source = private.path(Path(file).expanduser().absolute())
        if not source.is_relative_to(inbox) or not source.is_file():
            raise ValueError('InboxSourceRequired')
        if source.suffix.lower() not in ('.mov', '.mp4', '.mkv', '.avi', '.m4v'):
            raise ValueError('VideoRequired')
        destination = private.path(target / 'videos' / source.name)
        if destination.exists() or destination in destinations:
            raise ValueError('VideoNameCollision')
        digest = sha256(source)
        if value['role'] != 'train':
            heldout_check(private, value['site_id'], [digest])
        if digest in existing:
            raise ValueError('DuplicateVideo')
        existing.add(digest)
        destinations.add(destination)
        pending.append((source, destination, digest))
    # Validate the entire batch before moving anything. Persist metadata after each move.
    for source, destination, digest in pending:
        source.rename(destination)
        value['videos'].append({'file': destination.name, 'sha256': digest})
        private.write_json(target / 'meta.json', value)
    return {'code': code, 'ingested': len(pending)}


def status(private, classes):
    counts = {}
    origins = Counter()
    for value in all_meta(private):
        code, role = value['code'], value['role']
        record = private.read_json(home(private, code) / 'labels.json', default={})
        labels = record.get('labels', {})
        per_class = {c: {'instances': set(), 'frames': set(), 'origins': Counter()} for c in classes}
        for key, frame in labels.get('frames', {}).items():
            if not frame.get('reviewed'):
                continue
            if frame.get('exhaustive'):
                for c in frame.get('exhaustive_classes', []):
                    count = per_class.setdefault(c, {'instances': set(), 'frames': set(), 'origins': Counter()})
                    count['frames'].add(key)
            for box in frame['boxes']:
                if not box['accepted'] or box['ignore']:
                    continue
                c = box['class']
                count = per_class.setdefault(c, {'instances': set(), 'frames': set(), 'origins': Counter()})
                if box['instance_id']:
                    count['instances'].add(box['instance_id'])
                count['frames'].add(key)
                count['origins'][box['origin']] += 1
                origins[box['origin']] += 1
        for c, count in per_class.items():
            entry = counts.setdefault(c, {'by_role': {}, 'by_home': {}, '_train_homes': set(), '_instances': {}})
            numeric = {'instances': len(count['instances']), 'reviewed_frames': len(count['frames']),
                       'origins': dict(count['origins'])}
            entry['by_home'][code] = dict(numeric, role=role)
            aggregate = entry['by_role'].setdefault(role, {'instances': 0, 'reviewed_frames': 0})
            aggregate['reviewed_frames'] += numeric['reviewed_frames']
            identities = entry['_instances'].setdefault(role, set())
            identities.update((value['site_id'], identity) for identity in count['instances'])
            aggregate['instances'] = len(identities)
            if role == 'train' and value['kind'] == 'home' and numeric['instances']:
                entry['_train_homes'].add(value['site_id'])
    for c in classes:
        counts.setdefault(c, {'by_role': {}, 'by_home': {}, '_train_homes': set(), '_instances': {}})
    for entry in counts.values():
        homes = len(entry.pop('_train_homes'))
        entry.pop('_instances')
        train = entry['by_role'].get('train', {}).get('instances', 0)
        entry['g3'] = {'instances': train, 'homes': homes, 'pass': train >= 20 and homes >= 3}
    total = sum(origins.values())
    return {'classes': counts, 'origin_counts': dict(origins), 'origin_shares': {
        origin: origins[origin] / total if total else 0
        for origin in ('teacher', 'teacher-corrected', 'owner')
    }}


def forget(private, code, confirm):
    if code != confirm:
        raise ValueError('ConfirmationMismatch')
    # Caller holds pipeline_lock, shared with training-run registration. Never
    # erase inputs while a registered trainer still has them open in workers.
    for run in private.rows('runs.jsonl'):
        if code not in codes_in_run(run):
            continue
        active = private.path('runs', run['run_id'], '.active')
        if not active.exists():
            continue
        try:
            pid = int(active.read_text().strip())
            if pid <= 0:
                raise ValueError('InvalidPid')
            os.kill(pid, 0)
        except ProcessLookupError:
            continue  # Dead PID: retain the stale marker and retained checkpoints.
        except (OSError, ValueError) as error:
            raise ValueError('ActiveRun') from error
        raise ValueError('ActiveRun')
    target = home(private, code)
    clear_review_lock(private, target)
    tombstone = next((row for row in private.rows('forgotten.jsonl') if row['code'] == code), None)
    value = None if tombstone else meta(private, code)
    if target.exists():
        private.check_tree(target)
    deletes = []
    for folder in ('exports', 'eval'):
        parent = private.path(folder)
        if not parent.exists():
            continue
        for candidate in parent.iterdir():
            candidate = private.path(candidate)
            if not candidate.is_dir():
                continue
            try:
                manifest = private.read_json(candidate / 'export.json')
                codes = manifest['codes']
                if not isinstance(codes, (list, dict)):
                    raise ValueError('InvalidCodes')
                if isinstance(codes, dict) and any(not isinstance(v, list) for v in codes.values()):
                    raise ValueError('InvalidCodes')
                members = codes_in_run(manifest)
                if any(not isinstance(c, str) for c in members):
                    raise ValueError('InvalidCodes')
            except (OSError, ValueError, TypeError, KeyError) as error:
                raise ValueError('UnreadableExport') from error
            if code in members:
                deletes.append(private.check_tree(candidate))
    tainted = []
    if tombstone:
        counts = tombstone['counts']
    else:
        runs = private.rows('runs.jsonl')
        for run in runs:
            if code in codes_in_run(run):
                run['tainted'] = True
                run['site_ids'] = sorted(set(run.get('site_ids', [])) | {value['site_id']})
                run['video_sha256'] = sorted(set(run.get('video_sha256', [])) | set(hashes(value)))
                tainted.append(run['run_id'])
        frames = private.read_json(target / 'frames.json', default={'keyframes': []})
        record = private.read_json(target / 'labels.json', default={})
        counts = {'videos': len(value['videos']), 'frames': len(frames['keyframes']),
                  'boxes': sum(len(f['boxes']) for f in record.get('labels', {}).get('frames', {}).values()),
                  'exports': len(deletes)}
        # Taint first: retry after a durable tombstone must only need to finish deletion.
        if runs:
            private.write_rows('runs.jsonl', runs)
        private.append_row('forgotten.jsonl', {'code': code, 'site_id': value['site_id'],
                           'video_sha256': hashes(value), 'date': now(), 'counts': counts})
    scratch = private.path('.tmp', f'extract-{code}')
    if scratch.exists():
        shutil.rmtree(private.check_tree(scratch))
    for candidate in deletes:
        shutil.rmtree(candidate)
    if target.exists():
        shutil.rmtree(target)
    return {'code': code, 'deleted': counts, 'tainted_runs': tainted}
