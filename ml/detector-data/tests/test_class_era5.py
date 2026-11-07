"""Wall-sconce rollout preserves old review scopes; generated metadata/pixels only."""

import copy
import json
import os
from unittest.mock import patch

import pytest
from support import init, synthetic_root
from test_class_eras import home

from renoda_data import cli, data, export


@pytest.fixture
def state5(monkeypatch):
    eras = copy.deepcopy(export.CLASS_ERAS)
    eras[1]['served_from'] = '2026-10-18T12:00:00Z'
    eras[2]['served_from'] = '2026-10-20T12:00:00Z'
    # Synthetic fixtures model the pre-rollout state independently of the committed rollout timestamps.
    for era in eras[3:]:
        era['served_from'] = None
    monkeypatch.setattr(export, 'CLASS_ERAS', eras)
    with synthetic_root() as private:
        yield private, {'owner': {'m01_all_frames_rechecked': False}}


def historical_file(private):
    value = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        value[key] = value[key][:61]
    path = private.path('era4-classes.json')
    path.write_text(json.dumps(value, indent=2) + '\n')
    return path


def snapshot5(private, config, codes=None):
    return export.snapshot_class_era(private, config, 'era5', codes or [
        m['code'] for m in data.all_meta(private)])


def resolve5(private, config, code='E01'):
    return export.era_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def prepare(private, config, *, role="train"):
    root = home(private, reviewed=(True, True, False, False, False), role=role)
    with patch.object(export, 'CLASSES_PATH', historical_file(private)):
        export.snapshot_class_era(private, config, 'era3', ['E01'])
        record = private.read_json(root / 'labels.json')
        for key, frame in record['labels']['frames'].items():
            frame['reviewed'] = key == 'f2'
        private.write_json(root / 'labels.json', record)
        export.snapshot_class_era(private, config, 'era4', ['E01'])
    record = private.read_json(root / 'labels.json')
    for key, frame in record['labels']['frames'].items():
        frame['reviewed'] = key == 'f3'
    private.write_json(root / 'labels.json', record)
    return root


def serve5():
    export.CLASS_ERAS[3]['served_from'] = '2026-11-01T00:00:00Z'


def edit5(private, change):
    root = data.home(private, 'E01')
    path = root / 'class-era-era5.json'
    value = private.read_json(path)
    change(value)
    private.write_json(path, value)
    registry = private.read_json('class-eras/era5-homes.json')
    registry['homes']['E01'] = data.sha256(path)
    private.write_json('class-eras/era5-homes.json', registry)


def test_unserved_62_class_file_valid_for_snapshot_but_export_fails_closed(state5):
    private, config = state5
    assert len(export.latest_classes(require_served=False)[0]) == 62
    assert export.CLASS_ERAS[-1]['served_from'] is None
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    prepare(private, config)
    assert snapshot5(private, config)['reviewed_frames'] == 1
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve5(private, config)
    serve5()
    assert len(export.latest_classes()[0]) == 62


def test_mixed_scope_frozen_across_edits_and_history_removal_without_label_mutation(state5):
    private, config = state5
    root = prepare(private, config)
    before = (root / 'labels.json').read_bytes()
    assert snapshot5(private, config) == dict(homes=1, snapshots=1, reviewed_frames=1)
    assert (root / 'labels.json').read_bytes() == before
    value = private.read_json(root / 'class-era-era5.json')
    assert value['frozen'] == dict(f0=40, f1=48, f2=58, f3=61)
    source = data.sha256(private.path('class-eras/era4-homes.json'))
    assert value['source_registry_sha256'] == source
    assert (root / 'class-era-era5.json').stat().st_mode & 0o777 == 0o600
    # Latest decision must not re-read historical registries, backups, or reviewed flags.
    for tag in ('era3', 'era4'):
        private.path('class-eras', tag + '-homes.json').unlink()
        (root / ('class-era-' + tag + '.json')).unlink()
    for path in (root / 'backups').iterdir():
        path.unlink()
    serve5()
    for reviewed in (True, False):
        record = private.read_json(root / 'labels.json')
        for frame in record['labels']['frames'].values():
            frame['reviewed'] = reviewed
        private.write_json(root / 'labels.json', record)
        decision, scope = resolve5(private, config)
        assert [len(scope(key)) for key in record['labels']['frames']] == [40, 48, 58, 61, 62]
        assert decision['rule'] == 'frozen_era4_sizes_plus_era5'
        assert decision['source_registry_sha256'] == source
        assert 'wall_sconce' not in scope('f3')
        assert 'wall_sconce' in scope('f4')


@pytest.mark.parametrize('lock', ['invalid', '999999999', str(os.getpid())])
def test_every_review_lock_blocks_snapshot_without_cleanup(state5, lock):
    private, config = state5
    root = prepare(private, config)
    private.write_text(root / '.review.lock', lock)
    with patch('renoda_data.privacy.clear_review_lock', side_effect=AssertionError('cleanup')):
        with pytest.raises(ValueError, match='ReviewLocked'):
            snapshot5(private, config)
    assert (root / '.review.lock').read_text() == lock
    assert not private.path('class-eras/era5-homes.json').exists()
    assert not (root / 'class-era-era5.json').exists()


def test_snapshot_requires_62_file_complete_coverage_no_overwrite_and_rolls_back(state5):
    private, config = state5
    root = prepare(private, config)
    with patch.object(export, 'CLASSES_PATH', historical_file(private)):
        with pytest.raises(ValueError, match='UnknownClassEra'):
            snapshot5(private, config)
    with pytest.raises(ValueError, match='EraSnapshotCoverageRequired'):
        snapshot5(private, config, ['E01', 'E01'])
    original = export.os.link

    def fail_registry(source, destination):
        if destination.name == 'era5-homes.json':
            raise OSError('synthetic publish failure')
        return original(source, destination)

    with patch.object(export.os, 'link', side_effect=fail_registry):
        with pytest.raises(OSError):
            snapshot5(private, config)
    assert not (root / 'class-era-era5.json').exists()
    assert not private.path('class-eras/era5-homes.json').exists()
    assert not list(root.glob('.*.tmp'))
    assert snapshot5(private, config)['homes'] == 1
    with pytest.raises(ValueError, match='EraSnapshotExists'):
        snapshot5(private, config)


@pytest.mark.parametrize('bad', [None, [], {'f0': True}, {'f0': 61.0}, {'f0': '61'},
                                  {'f0': 39}, {'f0': 62}, {'absent': 61}])
def test_invalid_frozen_scope_or_frame_rejected_even_with_rehashed_snapshot(state5, bad):
    private, config = state5
    prepare(private, config)
    snapshot5(private, config)
    serve5()
    edit5(private, lambda value: value.update(frozen=bad))
    with pytest.raises(ValueError, match='InvalidEraSnapshot|EraSnapshotFrameMismatch'):
        resolve5(private, config)


@pytest.mark.parametrize('failure', ['missing', 'hash', 'tag', 'source'])
def test_snapshot_provenance_and_missing_files_fail_closed(state5, failure):
    private, config = state5
    root = prepare(private, config)
    snapshot5(private, config)
    serve5()
    path = root / 'class-era-era5.json'
    if failure == 'missing':
        path.unlink()
    elif failure == 'hash':
        path.write_bytes(path.read_bytes() + b' ')
    elif failure == 'tag':
        edit5(private, lambda value: value.update(tag='era4'))
    else:
        edit5(private, lambda value: value.update(source_registry_sha256='0' * 64))
    with pytest.raises(ValueError, match='EraSnapshotMissing|EraSnapshotHashMismatch|InvalidEraSnapshot'):
        resolve5(private, config)


def test_nonregistry_home_requires_era5_creation_cutoff(state5):
    private, config = state5
    prepare(private, config)
    snapshot5(private, config)
    serve5()
    init(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-10-31T23:59:59Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve5(private, config, 'E02')
    metadata['created_at'] = '2026-11-01T00:00:00Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    decision, scope = resolve5(private, config, 'E02')
    assert decision['rule'] == 'created_in_era5'
    assert len(scope('f0')) == 62


def test_cli_accepts_era5():
    args = cli.parser().parse_args(['class-era', 'snapshot', '--tag', 'era5', 'M07'])
    assert args.tag == 'era5' and args.codes == ['M07']


@pytest.mark.parametrize('test', [False, True])
def test_owner_train_and_heldout_snapshots_export_explicit_sconce_without_new_negatives(state5, test):
    private, config = state5
    root = prepare(private, config, role='test' if test else 'train')
    snapshot5(private, config)
    serve5()
    config.update(classes=export.latest_classes()[0], exclude_origins=[], min_box_px=4)
    config['owner'].update(codes='all-finished', val_codes=[])
    record = private.read_json(root / 'labels.json')
    record['labels'].update(finished=True, objects=[{'id': 'bedside_sconce', 'class': 'wall_sconce'}])
    items = []
    for key, frame in record['labels']['frames'].items():
        frame.update(reviewed=True, ignore_regions=[])
        filename = key + '.jpg'
        # snapshot_owner validates paths, dimensions, annotations and identity;
        # it intentionally does not decode pixels.
        private.path(root / 'frames' / filename).write_bytes(b'synthetic-placeholder')
        items.append(dict(id=key, file=filename, width=100, height=80, video_sha256='synthetic'))
    record['labels']['frames']['f3']['boxes'] = [{
        'id': 'owner-sconce', 'class': 'wall_sconce', 'box': [10, 10, 30, 50],
        'accepted': True, 'ignore': False, 'origin': 'owner', 'instance_id': 'bedside_sconce',
    }]
    private.write_json(root / 'labels.json', record)
    private.write_json(root / 'frames.json', dict(frames=items, keyframes=list(record['labels']['frames'])))
    records, snapshots, _ = export.snapshot_owner(private, config, test=test)
    assert [len(row['image']['exhaustive_category_ids']) for row in records] == [40, 48, 58, 61, 62]
    assert records[3]['annotations'][0]['category_id'] == 62
    assert 62 not in records[3]['image']['exhaustive_category_ids']
    assert snapshots['E01']['exhaustive_decision']['frame_counts_by_class_count'] == {
        '40': 1, '48': 1, '58': 1, '61': 1, '62': 1}
    record['labels']['frames']['f4']['pending_classes'] = ['wall_sconce']
    private.write_json(root / 'labels.json', record)
    with pytest.raises(ValueError, match='PendingReviewRequired'):
        export.snapshot_owner(private, config, test=test)
