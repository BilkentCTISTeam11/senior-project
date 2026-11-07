"""Lighting transition uses generated metadata only and never opens training pixels."""

import copy
import json
import os
from unittest.mock import patch

import pytest
from support import init, synthetic_root
from test_class_era5 import prepare as prepare5

from renoda_data import cli, data, export


@pytest.fixture
def state6(monkeypatch):
    eras = copy.deepcopy(export.CLASS_ERAS)
    eras[1]['served_from'] = '2026-10-18T12:00:00Z'
    eras[2]['served_from'] = '2026-10-20T12:00:00Z'
    # Synthetic fixtures model the pre-rollout state independently of the committed rollout timestamps.
    for era in eras[3:]:
        era['served_from'] = None
    monkeypatch.setattr(export, 'CLASS_ERAS', eras)
    with synthetic_root() as private:
        yield private, {'owner': {'m01_all_frames_rechecked': False}}


def prepare6(private, config, *, role='train', serve_prior=True):
    root = prepare5(private, config, role=role)
    record = private.read_json(root / 'labels.json')
    record['labels']['frames']['f5'] = copy.deepcopy(record['labels']['frames']['f4'])
    private.write_json(root / 'labels.json', record)
    value = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        value[key] = value[key][:62]
    path = private.path('era5-classes.json')
    path.write_text(json.dumps(value, indent=2) + '\n')
    with patch.object(export, 'CLASSES_PATH', path):
        export.snapshot_class_era(private, config, 'era5', ['E01'])
    if serve_prior:
        export.CLASS_ERAS[3]['served_from'] = '2026-11-01T00:00:00Z'
    record = private.read_json(root / 'labels.json')
    for key, frame in record['labels']['frames'].items():
        frame['reviewed'] = key == 'f4'
    private.write_json(root / 'labels.json', record)
    return root


def snapshot6(private, config, codes=None):
    return export.snapshot_class_era(private, config, 'era6', codes or [
        m['code'] for m in data.all_meta(private)])


def resolve6(private, config, code='E01'):
    return export.era_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def serve6():
    export.CLASS_ERAS[4]['served_from'] = '2026-11-01T01:00:00Z'


def edit6(private, change):
    root = data.home(private, 'E01')
    path = root / 'class-era-era6.json'
    value = private.read_json(path)
    change(value)
    private.write_json(path, value)
    registry = private.read_json('class-eras/era6-homes.json')
    registry['homes']['E01'] = data.sha256(path)
    private.write_json('class-eras/era6-homes.json', registry)


def test_unserved_65_file_and_unserved_prior_fail_closed_without_partial_snapshots(state6):
    private, config = state6
    assert len(export.latest_classes(require_served=False)[0]) == 65
    assert export.CLASS_ERAS[3]['served_from'] is None
    assert export.CLASS_ERAS[4]['served_from'] is None
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    root = prepare6(private, config, serve_prior=False)
    with pytest.raises(ValueError, match='UnknownClassEra'):
        snapshot6(private, config)
    assert not private.path('class-eras/era6-homes.json').exists()
    assert not (root / 'class-era-era6.json').exists()
    export.CLASS_ERAS[3]['served_from'] = '2026-11-01T00:00:00Z'
    assert snapshot6(private, config)['reviewed_frames'] == 1
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve6(private, config)
    serve6()
    assert len(export.latest_classes()[0]) == 65


def test_empty_home_registry_still_requires_served_predecessor(state6):
    private, config = state6
    private.mkdir('class-eras')
    private.write_json('class-eras/era5-homes.json', dict(tag='era5', homes={}))
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.snapshot_class_era(private, config, 'era6', [])
    assert not private.path('class-eras/era6-homes.json').exists()


def test_frozen_40_48_58_61_62_scopes_survive_edits_and_pruned_history(state6):
    private, config = state6
    root = prepare6(private, config)
    before = (root / 'labels.json').read_bytes()
    assert snapshot6(private, config) == dict(homes=1, snapshots=1, reviewed_frames=1)
    assert (root / 'labels.json').read_bytes() == before
    value = private.read_json(root / 'class-era-era6.json')
    assert value['frozen'] == dict(f0=40, f1=48, f2=58, f3=61, f4=62)
    source = data.sha256(private.path('class-eras/era5-homes.json'))
    assert value['source_registry_sha256'] == source
    assert (root / 'class-era-era6.json').stat().st_mode & 0o777 == 0o600
    for tag in ('era3', 'era4', 'era5'):
        private.path('class-eras', tag + '-homes.json').unlink()
        (root / ('class-era-' + tag + '.json')).unlink()
    for path in (root / 'backups').iterdir():
        path.unlink()
    serve6()
    for reviewed in (True, False):
        record = private.read_json(root / 'labels.json')
        for frame in record['labels']['frames'].values():
            frame['reviewed'] = reviewed
        private.write_json(root / 'labels.json', record)
        decision, scope = resolve6(private, config)
        assert [len(scope(key)) for key in record['labels']['frames']] == [40, 48, 58, 61, 62, 65]
        assert decision['rule'] == 'frozen_era5_sizes_plus_era6'
        assert decision['source_registry_sha256'] == source
        assert 'linear_light' not in scope('f4')
        assert 'linear_light' in scope('f5')


@pytest.mark.parametrize('lock', ['invalid', '999999999', str(os.getpid())])
def test_review_locks_block_snapshot_without_cleanup(state6, lock):
    private, config = state6
    root = prepare6(private, config)
    private.write_text(root / '.review.lock', lock)
    with patch('renoda_data.privacy.clear_review_lock', side_effect=AssertionError('cleanup')):
        with pytest.raises(ValueError, match='ReviewLocked'):
            snapshot6(private, config)
    assert (root / '.review.lock').read_text() == lock
    assert not private.path('class-eras/era6-homes.json').exists()


def test_snapshot_coverage_no_replace_and_atomic_rollback(state6):
    private, config = state6
    root = prepare6(private, config)
    with pytest.raises(ValueError, match='EraSnapshotCoverageRequired'):
        snapshot6(private, config, ['E01', 'E01'])
    original = export.os.link

    def fail_registry(source, destination):
        if destination.name == 'era6-homes.json':
            raise OSError('synthetic publish failure')
        return original(source, destination)

    with patch.object(export.os, 'link', side_effect=fail_registry):
        with pytest.raises(OSError):
            snapshot6(private, config)
    assert not (root / 'class-era-era6.json').exists()
    assert not private.path('class-eras/era6-homes.json').exists()
    assert not list(root.glob('.*.tmp'))
    snapshot6(private, config)
    with pytest.raises(ValueError, match='EraSnapshotExists'):
        snapshot6(private, config)


@pytest.mark.parametrize('bad', [None, [], {'f0': True}, {'f0': 62.0}, {'f0': '62'},
                                  {'f0': 39}, {'f0': 65}, {'absent': 62}])
def test_invalid_frozen_scope_or_frame_fails_closed(state6, bad):
    private, config = state6
    prepare6(private, config)
    snapshot6(private, config)
    serve6()
    edit6(private, lambda value: value.update(frozen=bad))
    with pytest.raises(ValueError, match='InvalidEraSnapshot|EraSnapshotFrameMismatch'):
        resolve6(private, config)


@pytest.mark.parametrize('failure', ['missing', 'hash', 'tag', 'source', 'prior_registry'])
def test_snapshot_provenance_and_missing_prior_fail_closed(state6, failure):
    private, config = state6
    root = prepare6(private, config)
    if failure == 'prior_registry':
        private.path('class-eras/era5-homes.json').unlink()
        with pytest.raises(ValueError, match='EraSnapshotMissing'):
            snapshot6(private, config)
        return
    snapshot6(private, config)
    serve6()
    path = root / 'class-era-era6.json'
    if failure == 'missing':
        path.unlink()
    elif failure == 'hash':
        path.write_bytes(path.read_bytes() + b' ')
    elif failure == 'tag':
        edit6(private, lambda value: value.update(tag='era5'))
    else:
        edit6(private, lambda value: value.update(source_registry_sha256='0' * 64))
    with pytest.raises(ValueError, match='EraSnapshotMissing|EraSnapshotHashMismatch|InvalidEraSnapshot'):
        resolve6(private, config)


def test_nonregistry_home_requires_era6_creation_cutoff(state6):
    private, config = state6
    prepare6(private, config)
    snapshot6(private, config)
    serve6()
    init(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-11-01T00:59:59Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve6(private, config, 'E02')
    metadata['created_at'] = '2026-11-01T01:00:00Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    decision, scope = resolve6(private, config, 'E02')
    assert decision['rule'] == 'created_in_era6' and len(scope('f0')) == 65


def test_cli_accepts_era6():
    args = cli.parser().parse_args(['class-era', 'snapshot', '--tag', 'era6', 'M51'])
    assert args.tag == 'era6' and args.codes == ['M51']


@pytest.mark.parametrize('test', [False, True])
def test_explicit_lighting_positive_exports_without_widening_negative_scope(state6, test):
    private, config = state6
    root = prepare6(private, config, role='test' if test else 'train')
    snapshot6(private, config)
    serve6()
    config.update(classes=export.latest_classes()[0], exclude_origins=[], min_box_px=4)
    config['owner'].update(codes='all-finished', val_codes=[])
    record = private.read_json(root / 'labels.json')
    record['labels'].update(finished=True, objects=[{'id': 'hall_linear', 'class': 'linear_light'}])
    items = []
    for key, frame in record['labels']['frames'].items():
        frame.update(reviewed=True, ignore_regions=[])
        filename = key + '.jpg'
        private.path(root / 'frames' / filename).write_bytes(b'synthetic-placeholder')
        items.append(dict(id=key, file=filename, width=100, height=80, video_sha256='synthetic'))
    record['labels']['frames']['f4']['boxes'] = [{
        'id': 'owner-linear', 'class': 'linear_light', 'box': [10, 10, 30, 50],
        'accepted': True, 'ignore': False, 'origin': 'owner', 'instance_id': 'hall_linear',
    }]
    private.write_json(root / 'labels.json', record)
    private.write_json(root / 'frames.json', dict(frames=items, keyframes=list(record['labels']['frames'])))
    records, snapshots, _ = export.snapshot_owner(private, config, test=test)
    assert [len(row['image']['exhaustive_category_ids']) for row in records] == [40, 48, 58, 61, 62, 65]
    assert records[4]['annotations'][0]['category_id'] == 63
    assert 63 not in records[4]['image']['exhaustive_category_ids']
    assert snapshots['E01']['exhaustive_decision']['frame_counts_by_class_count'] == {
        '40': 1, '48': 1, '58': 1, '61': 1, '62': 1, '65': 1}
    record['labels']['frames']['f5']['pending_classes'] = ['linear_light']
    private.write_json(root / 'labels.json', record)
    with pytest.raises(ValueError, match='PendingReviewRequired'):
        export.snapshot_owner(private, config, test=test)
