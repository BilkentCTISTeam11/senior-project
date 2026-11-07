"""Frame-level exhaustive certification widens the era scope only when era6 is served."""

import copy
import hashlib
import json

import pytest
from test_class_era6 import prepare6, serve6, snapshot6, state6  # noqa: F401

from renoda_data import export


def build(private, config):
    root = prepare6(private, config)
    snapshot6(private, config)
    serve6()
    config.update(classes=export.latest_classes()[0], exclude_origins=[], min_box_px=4)
    config['owner'].update(codes='all-finished', val_codes=[])
    record = private.read_json(root / 'labels.json')
    record['labels'].update(finished=True, objects=[{'id': 'hall_linear', 'class': 'linear_light'}])
    items = []
    for key, frame in record['labels']['frames'].items():
        frame.update(reviewed=True, ignore_regions=[], exhaustive=False, exhaustive_classes=[])
        private.path(root / 'frames' / (key + '.jpg')).write_bytes(b'synthetic-placeholder')
        items.append(dict(id=key, file=key + '.jpg', width=100, height=80, video_sha256='synthetic'))
    record['labels']['frames']['f0']['boxes'] = [{
        'id': 'owner-linear', 'class': 'linear_light', 'box': [10, 10, 30, 50],
        'accepted': True, 'ignore': False, 'origin': 'owner', 'instance_id': 'hall_linear'}]
    private.write_json(root / 'frames.json', dict(frames=items, keyframes=list(record['labels']['frames'])))
    return root, record


def run(private, config, root, record):
    private.write_json(root / 'labels.json', record)
    return export.snapshot_owner(private, copy.deepcopy(config))


def test_override_widens_exactly_and_is_recorded(state6):  # noqa: F811
    private, config = state6
    root, record = build(private, config)
    base, _, _ = run(private, config, root, record)
    assert [len(r['image']['exhaustive_category_ids']) for r in base] == [40, 48, 58, 61, 62, 65]
    assert base[0]['annotations'][0]['category_id'] == 63  # positive, but no negatives for 63
    assert 63 not in base[0]['image']['exhaustive_category_ids']
    frames = record['labels']['frames']
    frames['f0'].update(exhaustive=True, exhaustive_classes=['linear_light'])
    # Not exhaustive: the listed names are ignored entirely, even invalid ones.
    frames['f1'].update(exhaustive=False, exhaustive_classes=['not_a_class'])
    records, snapshots, _ = run(private, config, root, record)
    ids = [r['image']['exhaustive_category_ids'] for r in records]
    assert ids[0] == [*range(1, 41), 63]
    assert [len(i) for i in ids] == [41, 48, 58, 61, 62, 65]
    digest = hashlib.sha256(json.dumps(['linear_light']).encode()).hexdigest()
    assert snapshots['E01']['explicit_scope'] == dict(enabled=True, frames=1, class_list_sha256={digest: 1})


@pytest.mark.parametrize('flag', ['yes', 1, None])
def test_non_bool_exhaustive_fails_closed(state6, flag):  # noqa: F811
    private, config = state6
    root, record = build(private, config)
    record['labels']['frames']['f0']['exhaustive'] = flag
    with pytest.raises(ValueError, match='InvalidExhaustiveScope'):
        run(private, config, root, record)


@pytest.mark.parametrize('names', [['not_a_class'], ['linear_light', 'linear_light'], 'linear_light', None])
def test_invalid_explicit_scope_fails_closed(state6, names):  # noqa: F811
    private, config = state6
    root, record = build(private, config)
    record['labels']['frames']['f0'].update(exhaustive=True, exhaustive_classes=names)
    with pytest.raises(ValueError, match='InvalidExhaustiveScope'):
        run(private, config, root, record)


def test_exhaustive_without_review_fails_closed(state6):  # noqa: F811
    private, config = state6
    root, record = build(private, config)
    record['labels']['frames']['f0'].update(
        reviewed=False, exhaustive=True, exhaustive_classes=['linear_light'])
    with pytest.raises(ValueError, match='InvalidExhaustiveScope'):
        run(private, config, root, record)
