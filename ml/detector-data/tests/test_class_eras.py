"""Era transitions use generated labels only, never training pixels."""

import copy
import hashlib
import json
import os
import stat
from unittest.mock import patch

import pytest
from support import init, synthetic_root

from renoda_data import data, export


@pytest.fixture
def state(monkeypatch):
    eras = copy.deepcopy(export.CLASS_ERAS)
    eras[1]['served_from'] = '2026-10-18T12:00:00Z'
    monkeypatch.setattr(export, 'CLASS_ERAS', eras)
    with synthetic_root() as private:
        yield private, {'owner': {'m01_all_frames_rechecked': False}}


def home(private, code='E01', *, reviewed=(True, True, False), modern=False, role='train'):
    init(private, code, role=role, kind='store' if code.startswith('M') else 'home')
    root = data.home(private, code)
    frames = {f'f{i}': dict(reviewed=value, exhaustive=False, exhaustive_classes=[],
                           pending_classes=[], boxes=[]) for i, value in enumerate(reviewed)}
    record = dict(revision=300, saved_at='2026-10-18T10:00:00Z', labels=dict(frames=frames))
    private.write_json(root / 'labels.json', record)
    backup = copy.deepcopy(record)
    backup.update(revision=0, saved_at='2026-10-14T08:15:00Z' if modern else '2026-10-13T00:00:00Z')
    backup['labels']['frames']['f1']['reviewed'] = False
    private.mkdir(root / 'backups')
    private.write_json(root / 'backups' / 'labels-r0.json', backup)
    return root


def snapshot(private, config):
    return export.snapshot_class_era(private, config, 'era3', [m['code'] for m in data.all_meta(private)])


def resolve(private, config, code='E01'):
    return export.era3_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def edit_snapshot(private, code, change):
    path = data.home(private, code) / 'class-era-era3.json'
    value = private.read_json(path)
    change(value)
    private.write_json(path, value)
    path = private.path('class-eras', 'era3-homes.json')
    registry = private.read_json(path)
    registry['homes'][code] = data.sha256(data.home(private, code) / 'class-era-era3.json')
    private.write_json(path, registry)


def test_snapshot_placeholder_allowed_export_placeholder_and_wrong_hash_fail_closed(state, monkeypatch):
    private, config = state
    home(private)
    export.CLASS_ERAS[1]['served_from'] = None
    export.CLASS_ERAS[2]['served_from'] = None
    assert snapshot(private, config) == {'homes': 1, 'snapshots': 1, 'reviewed_frames': 2}
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve(private, config)
    monkeypatch.setattr(export, 'CLASSES_PATH', private.path('bad-classes.json'))
    private.write_json(export.CLASSES_PATH, {'classes': ['bad'], 'prompts': ['bad']})
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes(require_served=False)


def test_exact_prefix_digest_and_active_hash():
    value = json.loads(export.CLASSES_PATH.read_bytes())
    prefix = dict(classes=value['classes'][:48], prompts=value['prompts'][:48])
    assert hashlib.sha256(json.dumps(prefix, separators=(',', ':')).encode()).hexdigest() == export.PREFIX_SHA256
    assert hashlib.sha256(export.CLASSES_PATH.read_bytes()).hexdigest() == export.CLASS_ERAS[-1]['classes_sha256']
    assert [entry['class_count'] for entry in export.CLASS_ERAS] == [48, 58, 61]


def test_all_roles_empty_home_coverage_modes_no_overwrite_and_no_review_mutation(state):
    private, config = state
    root = home(private)
    home(private, 'E02', role='test')
    init(private, 'E03', role='calibration')
    before = (root / 'labels.json').read_bytes()
    with pytest.raises(ValueError, match='EraSnapshotCoverageRequired'):
        export.snapshot_class_era(private, config, 'era3', ['E01'])
    assert not (root / 'class-era-era3.json').exists()
    assert snapshot(private, config)['homes'] == 3
    registry = private.read_json('class-eras/era3-homes.json')
    for code, digest in registry['homes'].items():
        path = data.home(private, code) / 'class-era-era3.json'
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert data.sha256(path) == digest
    assert stat.S_IMODE(private.path('class-eras/era3-homes.json').stat().st_mode) == 0o600
    empty = private.read_json(data.home(private, 'E03') / 'class-era-era3.json')
    assert empty['reviewed_frame_ids'] == []
    assert empty['baseline']['default_class_count'] == 48
    assert (root / 'labels.json').read_bytes() == before
    with pytest.raises(ValueError, match='EraSnapshotExists'):
        snapshot(private, config)


@pytest.mark.parametrize('content', ['999999999', 'invalid', str(os.getpid())])
def test_any_review_lock_refuses_without_cleanup_or_partial_snapshot(state, content):
    private, config = state
    first = home(private)
    second = home(private, 'E02')
    private.write_text(second / '.review.lock', content)
    with patch('renoda_data.privacy.clear_review_lock', side_effect=AssertionError('cleanup')):
        with pytest.raises(ValueError, match='ReviewLocked'):
            snapshot(private, config)
    assert (second / '.review.lock').read_text() == content
    assert not (first / 'class-era-era3.json').exists()


def test_partial_publication_failure_rolls_back_and_retry_is_safe(state):
    private, config = state
    root = home(private)
    original = export.os.link
    calls = 0

    def fail_registry(source, destination):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError('synthetic failure')
        return original(source, destination)

    with patch.object(export.os, 'link', side_effect=fail_registry):
        with pytest.raises(OSError):
            snapshot(private, config)
    assert not (root / 'class-era-era3.json').exists()
    assert not private.path('class-eras/era3-homes.json').exists()
    assert not list(root.glob('*.tmp'))
    assert snapshot(private, config)['snapshots'] == 1


def test_frozen_mixed_baseline_survives_pruned_backups_and_later_review_changes(state):
    private, config = state
    root = home(private)
    record = private.read_json(root / 'labels.json')
    record['labels']['frames']['f1'].update(exhaustive=True, exhaustive_classes=export.latest_classes(require_served=False)[0][:48])
    private.write_json(root / 'labels.json', record)
    before = (root / 'labels.json').read_bytes()
    snapshot(private, config)
    assert (root / 'labels.json').read_bytes() == before
    assert len(private.read_json(root / 'labels.json')['labels']['frames']['f1']['exhaustive_classes']) == 48
    for path in (root / 'backups').iterdir():
        path.unlink()
    record['labels']['frames']['f0']['reviewed'] = False
    record['labels']['frames']['f1']['exhaustive_classes'] = ['trash_can']
    record['labels']['frames']['f2']['reviewed'] = True
    private.write_json(root / 'labels.json', record)
    decision, exhaustive = resolve(private, config)
    assert [len(exhaustive(key)) for key in ('f0', 'f1', 'f2')] == [40, 48, 58]
    assert decision['rule'] == 'frozen_baseline_plus_era3'
    assert 'unreviewed_frame_ids' not in decision['baseline']
    assert decision['registry_sha256'] == data.sha256(private.path('class-eras/era3-homes.json'))
    # Re-review does not upgrade either frozen frame.
    record['labels']['frames']['f0']['reviewed'] = True
    private.write_json(root / 'labels.json', record)
    assert len(resolve(private, config)[1]('f0')) == 40


@pytest.mark.parametrize('code,modern,override', [('E01', True, False), ('M01', False, True)])
def test_modern_and_m01_override_are_capped_at_48(state, code, modern, override):
    private, config = state
    home(private, code, modern=modern)
    config['owner']['m01_all_frames_rechecked'] = override
    snapshot(private, config)
    _, exhaustive = resolve(private, config, code)
    assert [len(exhaustive(key)) for key in ('f0', 'f1', 'f2')] == [48, 48, 58]


def test_hash_mismatch_unknown_snapshot_id_and_dropped_id(state):
    private, config = state
    root = home(private)
    snapshot(private, config)
    path = root / 'class-era-era3.json'
    path.write_bytes(path.read_bytes() + b' ')
    with pytest.raises(ValueError, match='EraSnapshotHashMismatch'):
        resolve(private, config)
    edit_snapshot(private, 'E01', lambda value: value['reviewed_frame_ids'].append('dropped'))
    with pytest.raises(ValueError, match='EraSnapshotFrameMismatch'):
        resolve(private, config)
    private.write_json(root / 'dropped.json', [{'frame_id': 'dropped'}])
    assert len(resolve(private, config)[1]('f0')) == 40


def test_nonregistry_home_requires_created_at_cutoff_and_registry(state):
    private, config = state
    home(private)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve(private, config)
    snapshot(private, config)
    home(private, 'E02')
    root = data.home(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-10-18T11:59:59Z'
    private.write_json(root / 'meta.json', metadata)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve(private, config, 'E02')
    metadata['created_at'] = '2026-10-18T12:00:00Z'
    private.write_json(root / 'meta.json', metadata)
    assert len(resolve(private, config, 'E02')[1]('f0')) == 58


def test_committed_rollout_timestamps_are_ordered():
    import re
    from datetime import datetime
    from renoda_data import export
    stamps = [era['served_from'] for era in export.CLASS_ERAS]
    assert all(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', s) for s in stamps)
    parsed = [datetime.fromisoformat(s.replace('Z', '+00:00')) for s in stamps]
    assert parsed == sorted(parsed) and len(set(parsed)) == len(parsed)
