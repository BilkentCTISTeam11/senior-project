"""Fourth-era planning/publication and fail-closed rules, synthetic metadata only."""

import copy
import hashlib
import json
import os
import stat
from unittest.mock import patch

import pytest
from support import init, synthetic_root
from test_class_eras import home, resolve, snapshot

from renoda_data import data, export


@pytest.fixture
def state4(monkeypatch):
    eras = copy.deepcopy(export.CLASS_ERAS)
    eras[1]['served_from'] = '2026-10-18T12:00:00Z'
    eras[2]['served_from'] = '2026-10-20T12:00:00Z'
    monkeypatch.setattr(export, 'CLASS_ERAS', eras)
    with synthetic_root() as private:
        yield private, {'owner': {'m01_all_frames_rechecked': False}}


def snapshot4(private, config):
    return export.snapshot_class_era(private, config, 'era4',
                                     [m['code'] for m in data.all_meta(private)])


def resolve4(private, config, code='E01'):
    return export.era_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def edit4(private, change, code='E01'):
    path = data.home(private, code) / 'class-era-era4.json'
    value = private.read_json(path)
    change(value)
    private.write_json(path, value)
    path = private.path('class-eras', 'era4-homes.json')
    registry = private.read_json(path)
    registry['homes'][code] = data.sha256(data.home(private, code) / 'class-era-era4.json')
    private.write_json(path, registry)


def prepare(private, config):
    root = home(private, reviewed=(True, True, False, False))
    snapshot(private, config)
    record = private.read_json(root / 'labels.json')
    for key, reviewed in zip(record['labels']['frames'], (False, False, True, False)):
        record['labels']['frames'][key]['reviewed'] = reviewed
    record['labels']['frames']['f1'].update(
        exhaustive=True, exhaustive_classes=export.latest_classes(require_served=False)[0][:48])
    private.write_json(root / 'labels.json', record)
    return root


def assert_no_era4(private):
    assert not private.path('class-eras', 'era4-homes.json').exists()
    for meta in data.all_meta(private):
        root = data.home(private, meta['code'])
        assert not (root / 'class-era-era4.json').exists()
        assert not list(root.glob('.*.tmp'))


def test_mixed_40_48_58_61_scope_survives_edits_and_pruned_history(state4):
    private, config = state4
    root = prepare(private, config)
    before = (root / 'labels.json').read_bytes()
    with patch.object(export, 'baseline_decision', side_effect=AssertionError('backup reread')):
        counts = snapshot4(private, config)
    assert counts == dict(homes=1, snapshots=1, reviewed_frames=1)
    assert (root / 'labels.json').read_bytes() == before
    source = data.sha256(private.path('class-eras', 'era3-homes.json'))
    value = private.read_json(root / 'class-era-era4.json')
    assert value['frozen'] == dict(f0=40, f1=48, f2=58)
    assert value['source_registry_sha256'] == source
    registry = private.read_json('class-eras/era4-homes.json')
    assert registry['source_registry_sha256'] == source
    assert registry['homes']['E01'] == data.sha256(root / 'class-era-era4.json')
    # Latest exports consume only era-4 artifacts, not old registries or backups.
    private.path('class-eras', 'era3-homes.json').unlink()
    (root / 'class-era-era3.json').unlink()
    for path in (root / 'backups').iterdir():
        path.unlink()
    for reviewed in (True, False, True):
        record = private.read_json(root / 'labels.json')
        for frame in record['labels']['frames'].values():
            frame['reviewed'] = reviewed
        private.write_json(root / 'labels.json', record)
        decision, exhaustive = resolve4(private, config)
        assert [len(exhaustive(key)) for key in record['labels']['frames']] == [40, 48, 58, 61]
        assert decision['rule'] == 'frozen_era3_sizes_plus_era4'
        assert decision['source_registry_sha256'] == source
    assert record['labels']['frames']['f1']['exhaustive_classes'] == export.latest_classes()[0][:48]


def test_all_roles_empty_labels_modes_no_overwrite_and_single_label_read(state4, monkeypatch):
    private, config = state4
    home(private)
    home(private, 'E02', role='test')
    init(private, 'E03', role='calibration')
    snapshot(private, config)
    reads = {}
    original = private.read_json

    def once(path, *args, **kwargs):
        candidate = private.path(path)
        if candidate.name == 'labels.json':
            reads[candidate] = reads.get(candidate, 0) + 1
            assert reads[candidate] == 1
        return original(path, *args, **kwargs)

    with monkeypatch.context() as local:
        local.setattr(private, 'read_json', once)
        assert snapshot4(private, config)['homes'] == 3
    assert len(reads) == 3
    assert private.read_json(data.home(private, 'E03') / 'class-era-era4.json')['frozen'] == {}
    registry = private.read_json('class-eras/era4-homes.json')
    for code, digest in registry['homes'].items():
        path = data.home(private, code) / 'class-era-era4.json'
        assert data.sha256(path) == digest
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(private.path('class-eras', 'era4-homes.json').stat().st_mode) == 0o600
    with pytest.raises(ValueError, match='EraSnapshotExists'):
        snapshot4(private, config)


@pytest.mark.parametrize('has_labels', [False, True])
def test_invalid_late_home_aborts_all_plans_before_artifact_write(state4, has_labels):
    private, config = state4
    home(private)
    snapshot(private, config)
    root = home(private, 'E99') if has_labels else None
    if root is None:
        init(private, 'E99')
        root = data.home(private, 'E99')
    metadata = data.meta(private, 'E99')
    metadata['created_at'] = '2026-10-18T11:59:59Z'
    private.write_json(root / 'meta.json', metadata)
    with patch.object(private, 'create_file', side_effect=AssertionError('write before plan')):
        with pytest.raises(ValueError, match='EraSnapshotMissing'):
            snapshot4(private, config)
    assert_no_era4(private)


def test_era3_created_home_is_58_even_while_era4_is_unserved(state4):
    private, config = state4
    home(private)
    snapshot(private, config)
    root = home(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-10-18T12:00:00Z'
    private.write_json(root / 'meta.json', metadata)
    export.CLASS_ERAS[2]['served_from'] = None
    assert len(resolve(private, config, 'E02')[1]('f2')) == 58
    snapshot4(private, config)
    value = private.read_json(root / 'class-era-era4.json')
    assert value['frozen'] == dict(f0=58, f1=58)
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve4(private, config)
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    export.CLASS_ERAS[2]['served_from'] = '2026-10-20T12:00:00Z'
    assert [len(resolve4(private, config, 'E02')[1](key)) for key in ('f0', 'f1', 'f2')] == [58, 58, 61]


def test_latest_prefix_chain_and_historical_files_use_their_own_era(state4, monkeypatch):
    private, config = state4
    value = json.loads(export.CLASSES_PATH.read_bytes())
    assert [entry['prior_count'] for entry in export.CLASS_ERAS] == [48, 48, 58]
    for era in export.CLASS_ERAS:
        prefix = {key: value[key][:era['prior_count']] for key in ('classes', 'prompts')}
        assert hashlib.sha256(json.dumps(prefix, separators=(',', ':')).encode()).hexdigest() == era['prefix_sha256']
    path = private.path('historical.json')
    # The committed era-3 bytes are reproducible by slicing the extended file.
    value['classes'] = value['classes'][:58]
    value['prompts'] = value['prompts'][:58]
    path.write_text(json.dumps(value, indent=2) + '\n')
    assert data.sha256(path) == export.CLASS_ERAS[1]['classes_sha256']
    with monkeypatch.context() as local:
        local.setattr(export, 'CLASSES_PATH', path)
        assert len(export.latest_classes(require_served=False)[0]) == 58
        with pytest.raises(ValueError, match='UnknownClassEra'):
            export.latest_classes()
        with pytest.raises(ValueError, match='UnknownClassEra'):
            snapshot4(private, config)
    # Synthetic era-2 bytes pin the matching-era selection independently of era 4.
    value['classes'] = value['classes'][:48]
    value['prompts'] = value['prompts'][:48]
    path.write_text(json.dumps(value, indent=2) + '\n')
    export.CLASS_ERAS[0]['classes_sha256'] = data.sha256(path)
    monkeypatch.setattr(export, 'CLASSES_PATH', path)
    assert len(export.latest_classes(require_served=False)[0]) == 48
    export.CLASS_ERAS[0]['prefix_sha256'] = '0' * 64
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes(require_served=False)


@pytest.mark.parametrize('content', ['999999999', 'invalid', str(os.getpid())])
def test_era4_refuses_every_review_lock_without_cleanup(state4, content):
    private, config = state4
    first = home(private)
    second = home(private, 'E02')
    snapshot(private, config)
    private.write_text(second / '.review.lock', content)
    with patch('renoda_data.privacy.clear_review_lock', side_effect=AssertionError('cleanup')):
        with pytest.raises(ValueError, match='ReviewLocked'):
            snapshot4(private, config)
    assert (second / '.review.lock').read_text() == content
    assert not (first / 'class-era-era4.json').exists()


def test_era4_requires_coverage_refuses_orphans_and_rolls_back_publication(state4):
    private, config = state4
    root = home(private)
    home(private, 'E02')
    snapshot(private, config)
    for codes in (['E01'], ['E01', 'E02', 'E02']):
        with pytest.raises(ValueError, match='EraSnapshotCoverageRequired'):
            export.snapshot_class_era(private, config, 'era4', codes)
    path = root / 'class-era-era4.json'
    private.write_json(path, {})
    with pytest.raises(ValueError, match='EraSnapshotExists'):
        snapshot4(private, config)
    path.unlink()
    original = export.os.link
    published = []

    def fail_registry(source, destination):
        if destination.name == 'era4-homes.json':
            raise OSError('synthetic publish failure')
        published.append(destination.name)
        return original(source, destination)

    with patch.object(export.os, 'link', side_effect=fail_registry):
        with pytest.raises(OSError):
            snapshot4(private, config)
    assert len(published) == 2
    assert_no_era4(private)
    assert snapshot4(private, config)['snapshots'] == 2


@pytest.mark.parametrize('frozen', [None, [], {'f0': True}, {'f0': 48.0}, {'f0': '48'},
                                  {'f0': 39}, {'f0': 61}])
def test_era4_frozen_schema_rejects_invalid_types_and_sizes(state4, frozen):
    private, config = state4
    prepare(private, config)
    snapshot4(private, config)
    edit4(private, lambda value: value.update(frozen=frozen))
    with pytest.raises(ValueError, match='InvalidEraSnapshot'):
        resolve4(private, config)


@pytest.mark.parametrize('which', ['registry', 'snapshot'])
def test_era4_tags_are_checked_even_with_matching_hash(state4, which):
    private, config = state4
    prepare(private, config)
    snapshot4(private, config)
    if which == 'snapshot':
        edit4(private, lambda value: value.update(tag='era3'))
    else:
        value = private.read_json('class-eras/era4-homes.json')
        value['tag'] = 'era3'
        private.write_json('class-eras/era4-homes.json', value)
    with pytest.raises(ValueError, match='InvalidEraSnapshot'):
        resolve4(private, config)


@pytest.mark.parametrize('which', ['missing', 'hash'])
def test_era4_missing_or_modified_registered_snapshot_fails_closed(state4, which):
    private, config = state4
    root = prepare(private, config)
    snapshot4(private, config)
    path = root / 'class-era-era4.json'
    if which == 'missing':
        path.unlink()
    else:
        path.write_bytes(path.read_bytes() + b' ')
    with pytest.raises(ValueError, match='EraSnapshotMissing' if which == 'missing' else 'EraSnapshotHashMismatch'):
        resolve4(private, config)


def test_era4_frozen_ids_allow_only_labels_or_dropped_frames(state4):
    private, config = state4
    root = prepare(private, config)
    snapshot4(private, config)
    record = private.read_json(root / 'labels.json')
    del record['labels']['frames']['f0']
    private.write_json(root / 'labels.json', record)
    with pytest.raises(ValueError, match='EraSnapshotFrameMismatch'):
        resolve4(private, config)
    private.write_json(root / 'dropped.json', [{'frame_id': 'f0'}])
    assert len(resolve4(private, config)[1]('f1')) == 48
    edit4(private, lambda value: value['frozen'].update(unknown=40))
    with pytest.raises(ValueError, match='EraSnapshotFrameMismatch'):
        resolve4(private, config)


def test_era4_nonregistry_home_requires_its_own_created_at_cutoff(state4):
    private, config = state4
    prepare(private, config)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve4(private, config)
    snapshot4(private, config)
    root = home(private, 'E02', role='test')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-10-20T11:59:59Z'
    private.write_json(root / 'meta.json', metadata)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve4(private, config, 'E02')
    metadata['created_at'] = '2026-10-20T12:00:00Z'
    private.write_json(root / 'meta.json', metadata)
    decision, exhaustive = resolve4(private, config, 'E02')
    assert decision['rule'] == 'created_in_era4'
    assert len(exhaustive('f0')) == 61
