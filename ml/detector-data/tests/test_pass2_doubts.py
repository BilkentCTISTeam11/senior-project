"""Pass-2 doubt sidecar: per-frame ignore regions for classes that stayed uncertain."""
# ruff: noqa: F811

import copy
import hashlib
import json

import pytest
import yaml
from test_class_era6 import state6  # noqa: F401
from test_class_era7 import build7, export_rows, ids_of, state7  # noqa: F401

from renoda_data import export, public_meta


def write_doubts(private, value):
    path = private.path('doubts.json')
    raw = json.dumps(value).encode()
    path.write_bytes(raw)
    return str(path), hashlib.sha256(raw).hexdigest()


def run(private, config, root, record, doubts):
    path, digest = write_doubts(private, doubts)
    return export_rows(private, dict(config, pass2_doubts=path), root, record), digest


def rescope(record, classes):
    # f5 certified under all 85 classes: no stale parent ignore regions interfere.
    record['labels']['frames']['f5'].update(exhaustive=True, exhaustive_classes=list(classes))


def by_frame(records):
    return {r['image']['frame_id']: r['image'] for r in records}


def test_no_sidecar_is_unchanged(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    records, snapshots, _ = export_rows(private, config, root, record)
    assert 'pass2_doubts' not in snapshots['E01']['exhaustive_decision']
    path, _ = write_doubts(private, {})
    with_empty, snaps, _ = export_rows(private, dict(config, pass2_doubts=path), root, record)
    assert with_empty == records
    assert snaps['E01']['exhaustive_decision']['pass2_doubts']['applied'] == 0


def test_applied_region_has_category_and_clamped_bbox(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    rescope(record, classes)
    doubts = {'E01': [dict(frame_id='f5', bbox=[-5, 60, 20, 200], classes=['nightstand'])]}
    (records, snapshots, _), _ = run(private, config, root, record, doubts)
    image = by_frame(records)['f5']
    assert image['ignore_regions'] == [dict(bbox=[0, 60, 20, 80], category_id=classes.index('nightstand') + 1)]
    stats = snapshots['E01']['exhaustive_decision']['pass2_doubts']
    assert (stats['applied'], stats['skipped_positive'], stats['skipped_outside']) == (1, 0, 0)
    # Other frames are untouched (f4 keeps only its stale-parent ignore region).
    assert by_frame(records)['f4']['ignore_regions'] == [
        dict(bbox=[10, 10, 40, 40], category_id=classes.index('table') + 1)]
    assert ids_of(classes, ['nightstand']) <= set(image['exhaustive_category_ids'])


def test_skipped_when_same_class_positive_overlaps_and_outside_counted(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    rescope(record, classes)
    doubts = {'E01': [
        dict(frame_id='f5', bbox=[10, 10, 40, 40], classes=['table', 'side_table']),
        dict(frame_id='f5', bbox=[500, 500, 600, 600], classes=['table'])]}
    (records, snapshots, _), _ = run(private, config, root, record, doubts)
    assert by_frame(records)['f5']['ignore_regions'] == [
        dict(bbox=[10, 10, 40, 40], category_id=classes.index('side_table') + 1)]
    stats = snapshots['E01']['exhaustive_decision']['pass2_doubts']
    assert (stats['applied'], stats['skipped_positive'], stats['skipped_outside']) == (1, 1, 1)


@pytest.mark.parametrize('mutate, message', [
    (lambda d: d['E01'][0].update(frame_id='nope'), 'UnknownDoubtFrame'),
    (lambda d: d.update(Z99=d.pop('E01')), 'UnknownDoubtCode'),
    (lambda d: d['E01'][0].update(classes=['not_a_class']), 'UnknownDoubtClass'),
    (lambda d: d['E01'][0].update(classes=[]), 'InvalidDoubtClasses'),
    (lambda d: d['E01'][0].update(bbox=[1, 2, 3]), 'InvalidDoubtBounds'),
    (lambda d: d['E01'][0].update(bbox=[1, 2, 3, 'x']), 'InvalidDoubtBounds'),
    (lambda d: d['E01'][0].update(bbox=[1, 2, True, 40]), 'InvalidDoubtBounds'),
    (lambda d: d['E01'][0].update(bbox=[30, 2, 10, 40]), 'InvalidDoubtBounds'),
    (lambda d: d['E01'][0].update(bbox=[1, 20, 10, 20]), 'InvalidDoubtBounds'),
    (lambda d: d['E01'].__setitem__(0, 'nope'), 'InvalidPass2Doubts'),
    (lambda d: d['E01'][0].update(extra=1), 'InvalidPass2Doubts'),
])
def test_malformed_sidecar_raises(state7, mutate, message):
    private, config = state7
    root, record, classes = build7(private, config)
    rescope(record, classes)
    doubts = {'E01': [dict(frame_id='f5', bbox=[1, 2, 30, 40], classes=['nightstand'])]}
    mutate(doubts)
    with pytest.raises(export.InvalidPass2Doubts, match=message):
        run(private, config, root, record, doubts)


def test_order_is_deterministic_and_sha_recorded(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    rescope(record, classes)
    entries = [dict(frame_id='f5', bbox=[50, 50, 70, 70], classes=['sideboard', 'cabinet']),
               dict(frame_id='f5', bbox=[1, 1, 9, 9], classes=['nightstand'])]
    (first, snapshots, _), digest = run(private, config, root, record, {'E01': entries})
    (second, _, _), _ = run(private, config, root, record, {'E01': entries[::-1]})
    regions = by_frame(first)['f5']['ignore_regions']
    assert regions == by_frame(second)['f5']['ignore_regions']
    assert regions == sorted(regions, key=lambda r: (r['bbox'], r['category_id']))
    assert len(regions) == 3 and {r['category_id'] for r in regions} == ids_of(
        classes, ['sideboard', 'cabinet', 'nightstand'])
    assert snapshots['E01']['exhaustive_decision']['pass2_doubts']['sha256'] == digest


def test_config_key_is_validated(tmp_path):
    path = tmp_path / 'c.yaml'
    base = dict(classes=['mirror'], owner={}, public={})
    path.write_text(yaml.safe_dump(dict(base, pass2_doubts='doubts.json')))
    assert public_meta.load_export_config(path)['pass2_doubts'] == 'doubts.json'
    path.write_text(yaml.safe_dump(dict(base, pass2_doubts=3)))
    with pytest.raises(public_meta.PublicMetadataError, match='InvalidExportConfig'):
        public_meta.load_export_config(path)


def test_unreviewed_frame_is_counted_not_dropped(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    record['labels']['frames']['f2']['reviewed'] = False
    doubts = {'E01': [dict(frame_id='f2', bbox=[1, 1, 9, 9], classes=['nightstand', 'cabinet'])]}
    (records, snapshots, _), _ = run(private, config, root, record, doubts)
    assert 'f2' not in by_frame(records)
    stats = snapshots['E01']['exhaustive_decision']['pass2_doubts']
    assert (stats['applied'], stats['skipped_unreviewed']) == (0, 2)


def test_stale_frame_with_existing_ignore_regions_is_sorted(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    doubts = {'E01': [dict(frame_id='f4', bbox=[60, 60, 70, 70], classes=['nightstand']),
                      dict(frame_id='f4', bbox=[1, 1, 9, 9], classes=['nightstand'])]}
    (records, _, _), _ = run(private, config, root, record, doubts)
    assert by_frame(records)['f4']['ignore_regions'] == [
        dict(bbox=[1, 1, 9, 9], category_id=classes.index('nightstand') + 1),
        dict(bbox=[10, 10, 40, 40], category_id=classes.index('table') + 1),
        dict(bbox=[60, 60, 70, 70], category_id=classes.index('nightstand') + 1)]


def test_rejected_for_test_export(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    path, _ = write_doubts(private, {})
    private.write_json(root / 'labels.json', record)
    with pytest.raises(export.InvalidPass2Doubts, match='DoubtsNotAllowedForTest'):
        export.snapshot_owner(private, dict(copy.deepcopy(config), pass2_doubts=path), test=True)


def test_duplicates_collapse_and_annotations_unchanged(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    rescope(record, classes)
    baseline, _, _ = export_rows(private, config, root, record)
    entries = [dict(frame_id='f5', bbox=[1, 1, 9, 9], classes=['nightstand', 'cabinet', 'nightstand']),
               dict(frame_id='f5', bbox=[1, 1, 9, 9], classes=['cabinet'])]
    (records, snapshots, _), _ = run(private, config, root, record, {'E01': entries})
    assert snapshots['E01']['exhaustive_decision']['pass2_doubts']['applied'] == 2
    assert len(by_frame(records)['f5']['ignore_regions']) == 2
    assert [r['annotations'] for r in records] == [r['annotations'] for r in baseline]
