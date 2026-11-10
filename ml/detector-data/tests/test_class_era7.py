"""Era7 (65 -> 85, with split parents): synthetic metadata only, never pixels."""

import copy
import hashlib
import json
import re
from unittest.mock import patch

import pytest
import yaml
from support import init, queue, synthetic_root  # noqa: F401
from test_class_era6 import prepare6, serve6, snapshot6, state6  # noqa: F401

from renoda_data import cli, data, export, public_meta


@pytest.fixture
def state7(state6):  # noqa: F811
    # state6 already unserves era5+ on a copy of the real eras (now 6 entries incl. era7).
    assert len(export.CLASS_ERAS) == 6
    return state6


def file65(private):
    value = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        value[key] = value[key][:65]
    path = private.path('era6-classes.json')
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n')
    return path


def prepare7(private, config, *, role='train'):
    root = prepare6(private, config, role=role)
    with patch.object(export, 'CLASSES_PATH', file65(private)):
        snapshot6(private, config)
    serve6()
    return root


def snapshot7(private, config, codes=None):
    return export.snapshot_class_era(private, config, 'era7', codes or [
        m['code'] for m in data.all_meta(private)])


def serve7():
    export.CLASS_ERAS[5]['served_from'] = '2026-11-02T00:00:00Z'


def resolve7(private, config, code='E01'):
    return export.era_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def test_prefix_is_byte_identical_and_unserved_era7_fails_closed(state7):
    private, config = state7
    value = json.loads(export.CLASSES_PATH.read_text())
    assert len(value['classes']) == len(value['prompts']) == 85
    era = export.CLASS_ERAS[5]
    prefix = json.dumps(dict(classes=value['classes'][:65], prompts=value['prompts'][:65]),
                        separators=(',', ':')).encode()
    assert hashlib.sha256(prefix).hexdigest() == era['prefix_sha256']
    old = {key: value[key][:65] for key in ('classes', 'prompts')}
    assert hashlib.sha256((json.dumps(dict(value, **old), indent=2, ensure_ascii=False) + '\n').encode()
                          ).hexdigest() == export.CLASS_ERAS[4]['classes_sha256']
    assert hashlib.sha256(export.CLASSES_PATH.read_bytes()).hexdigest() == era['classes_sha256']
    assert (era['class_count'], era['prior_count'], era['served_from']) == (85, 65, None)
    # latest_classes() rejects the unserved 85-class file; the snapshot variant accepts it.
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    assert len(export.latest_classes(require_served=False)[0]) == 85
    prepare7(private, config)
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve7(private, config)


def test_new_classes_exact_order_and_unique_prompts():
    value = json.loads(export.CLASSES_PATH.read_text())
    assert value['classes'][65:] == [
        'window', 'roller_blind', 'desk', 'office_chair', 'monitor', 'computer_case', 'printer',
        'whiteboard', 'filing_cabinet', 'nightstand', 'side_table', 'sideboard', 'worktop', 'faucet',
        'towel_radiator', 'socket_switch', 'vase', 'piano', 'musical_instrument', 'speaker']
    def normalized(text):
        return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]', ' ', text.lower()).strip())
    assert len({normalized(p) for p in value['prompts']}) == 85
    pytest.importorskip('torch')
    pytest.importorskip('transformers')
    from renoda_data import teachers
    for name, prompt in zip(value['classes'], value['prompts'], strict=True):
        assert teachers.canonical(prompt, value['prompts'], value['classes']) == name
    assert export.SPLIT_PARENTS <= set(value['classes'][:65]) and len(export.SPLIT_PARENTS) == 9


def test_snapshot_freezes_65_and_requires_served_era6(state7):
    private, config = state7
    root = prepare6(private, config)
    with patch.object(export, 'CLASSES_PATH', file65(private)):
        snapshot6(private, config)
    # era6 not served yet: the predecessor gate refuses and leaves nothing behind.
    with pytest.raises(ValueError, match='UnknownClassEra'):
        snapshot7(private, config)
    assert not private.path('class-eras/era7-homes.json').exists()
    serve6()
    assert snapshot7(private, config)['reviewed_frames'] == 1
    value = private.read_json(root / 'class-era-era7.json')
    assert value['frozen'] == dict(f0=40, f1=48, f2=58, f3=61, f4=62)
    assert value['source_registry_sha256'] == data.sha256(private.path('class-eras/era6-homes.json'))
    args = cli.parser().parse_args(['class-era', 'snapshot', '--tag', 'era7', 'M51'])
    assert args.tag == 'era7'


def test_historical_era6_still_resolves_and_dispatch_picks_era7(state7):
    private, config = state7
    prepare7(private, config)
    snapshot7(private, config)
    serve7()
    classes = export.latest_classes()[0]
    root = data.home(private, 'E01')
    decision, scope = export.era_decision(private, root, 'E01', config, classes)
    assert decision['rule'] == 'frozen_era6_sizes_plus_era7'
    assert [len(scope(k)) for k in ('f0', 'f1', 'f2', 'f3', 'f4', 'f5')] == [40, 48, 58, 61, 62, 85]
    old, old_scope = export.era6_decision(private, root, 'E01', config, classes[:65])
    assert old['rule'] == 'frozen_era5_sizes_plus_era6' and len(old_scope('f5')) == 65


@pytest.mark.parametrize('failure', ['hash', 'source', 'missing'])
def test_era7_snapshot_tampering_fails_closed(state7, failure):
    private, config = state7
    root = prepare7(private, config)
    snapshot7(private, config)
    serve7()
    path = root / 'class-era-era7.json'
    if failure == 'hash':
        path.write_bytes(path.read_bytes() + b' ')
        expected = 'EraSnapshotHashMismatch'
    elif failure == 'missing':
        path.unlink()
        expected = 'EraSnapshotMissing'
    else:
        value = private.read_json(path)
        value['source_registry_sha256'] = '0' * 64
        private.write_json(path, value)
        registry = private.read_json('class-eras/era7-homes.json')
        registry['homes']['E01'] = data.sha256(path)
        private.write_json('class-eras/era7-homes.json', registry)
        expected = 'InvalidEraSnapshot'
    with pytest.raises(ValueError, match=expected):
        resolve7(private, config)


# ---- stale vs rescoped export semantics -------------------------------------------------------

def build7(private, config, *, strict=False):
    root = prepare7(private, config)
    snapshot7(private, config)
    serve7()
    classes = export.latest_classes()[0]
    config.update(classes=classes, exclude_origins=[], min_box_px=4, strict_scope=strict)
    config['owner'].update(codes='all-finished', val_codes=[])
    record = private.read_json(root / 'labels.json')
    record['labels'].update(finished=True, objects=[
        {'id': 'tbl1', 'class': 'table'}, {'id': 'des1', 'class': 'desk'}, {'id': 'lamp1', 'class': 'floor_lamp'}])
    items = []
    for key, frame in record['labels']['frames'].items():
        frame.update(reviewed=True, ignore_regions=[], exhaustive=False, exhaustive_classes=[], boxes=[])
        private.path(root / 'frames' / (key + '.jpg')).write_bytes(b'synthetic-placeholder')
        items.append(dict(id=key, file=key + '.jpg', width=100, height=80, video_sha256='synthetic'))
        for ident, name, box in (('tbl1', 'table', [10, 10, 40, 40]), ('lamp1', 'floor_lamp', [50, 10, 70, 60])):
            frame['boxes'].append({'id': f'{key}-{name}', 'class': name, 'box': box, 'accepted': True,
                                   'ignore': False, 'origin': 'owner', 'instance_id': ident})
    record['labels']['frames']['f5']['boxes'].append({
        'id': 'f5-desk', 'class': 'desk', 'box': [5, 50, 30, 75], 'accepted': True, 'ignore': False,
        'origin': 'owner', 'instance_id': 'des1'})
    private.write_json(root / 'labels.json', record)
    private.write_json(root / 'frames.json', dict(frames=items, keyframes=list(record['labels']['frames'])))
    return root, record, classes


def export_rows(private, config, root, record):
    private.write_json(root / 'labels.json', record)
    return export.snapshot_owner(private, copy.deepcopy(config))


def ids_of(classes, names):
    return {classes.index(n) + 1 for n in names}


def test_stale_frames_drop_parents_and_rescoped_frame_keeps_everything(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    frames = record['labels']['frames']
    frames['f5'].update(exhaustive=True, exhaustive_classes=list(classes))
    # A frame certified under only the 65 old names is still stale.
    frames['f3'].update(exhaustive=True, exhaustive_classes=list(classes[:65]))
    records, snapshots, _ = export_rows(private, config, root, record)
    parents, new = ids_of(classes, export.SPLIT_PARENTS), ids_of(classes, classes[65:])
    by = {r['image']['frame_id']: r for r in records}
    for key in ('f0', 'f1', 'f2', 'f3', 'f4'):
        image = by[key]['image']
        assert not parents & set(image['exhaustive_category_ids'])
        assert not new & set(image['exhaustive_category_ids'])
        # The accepted parent box is an ignore region for the parent, not a positive.
        assert [a['category_id'] for a in by[key]['annotations']] == [classes.index('floor_lamp') + 1]
        assert image['ignore_regions'] == [dict(bbox=[10, 10, 40, 40], category_id=classes.index('table') + 1)]
    for key, size in (('f0', 40), ('f1', 48), ('f2', 58), ('f3', 65), ('f4', 62)):
        # f3 carries an explicit 65-name scope; the others their frozen era sizes.
        assert set(by[key]['image']['exhaustive_category_ids']) == (
            set(range(1, size + 1)) - parents), key
    f5 = by['f5']
    assert set(f5['image']['exhaustive_category_ids']) == set(range(1, 86))
    assert sorted(a['category_id'] for a in f5['annotations']) == sorted(
        ids_of(classes, ['table', 'floor_lamp', 'desk']))
    assert f5['image']['ignore_regions'] == []
    decision = snapshots['E01']['exhaustive_decision']
    assert (decision['stale_frames'], decision['rescoped_frames']) == (5, 1)
    buckets = decision['frame_counts_by_class_count']
    assert buckets == {'40': 1, '48': 1, '58': 1, '61': 1, '62': 1, '65': 0, '85': 1}
    assert sum(buckets.values()) == 6


def test_parent_not_in_exhaustive_set_on_frozen_frame_with_size_62(state7):
    private, config = state7
    root, record, classes = build7(private, config)
    rows = {r['image']['frame_id']: r for r in export_rows(private, config, root, record)[0]}
    assert len(rows['f4']['image']['exhaustive_category_ids']) == 62 - len(
        export.SPLIT_PARENTS & set(classes[:62]))


def test_strict_scope_raises_on_stale_and_passes_when_all_rescoped(state7):
    private, config = state7
    root, record, classes = build7(private, config, strict=True)
    with pytest.raises(export.StaleScopeFrames):
        export_rows(private, config, root, record)
    for frame in record['labels']['frames'].values():
        frame.update(exhaustive=True, exhaustive_classes=list(classes))
    records, snapshots, _ = export_rows(private, config, root, record)
    assert snapshots['E01']['exhaustive_decision']['stale_frames'] == 0
    assert all(r['image']['ignore_regions'] == [] for r in records)
    # Not strict: stale frames are tolerated.
    config['strict_scope'] = False
    for frame in record['labels']['frames'].values():
        frame.update(exhaustive=False, exhaustive_classes=[])
    assert export_rows(private, config, root, record)[1]['E01']['exhaustive_decision']['stale_frames'] == 6


def test_unreviewed_frames_are_not_counted_stale(state7):
    private, config = state7
    root, record, classes = build7(private, config, strict=True)
    for frame in record['labels']['frames'].values():
        frame.update(exhaustive=True, exhaustive_classes=list(classes))
    record['labels']['frames']['f2'].update(reviewed=False, exhaustive=False, exhaustive_classes=[])
    record['labels']['finished'] = True
    _, snapshots, _ = export_rows(private, config, root, record)
    assert snapshots['E01']['exhaustive_decision']['stale_frames'] == 0


def test_strict_scope_config_flag_is_validated(tmp_path):
    path = tmp_path / 'c.yaml'
    base = dict(classes=['mirror'], owner={}, public={})
    path.write_text(yaml.safe_dump(base))
    assert public_meta.load_export_config(path)['strict_scope'] is False
    path.write_text(yaml.safe_dump(dict(base, strict_scope=True)))
    assert public_meta.load_export_config(path)['strict_scope'] is True
    path.write_text(yaml.safe_dump(dict(base, strict_scope='yes')))
    with pytest.raises(public_meta.PublicMetadataError, match='InvalidExportConfig'):
        public_meta.load_export_config(path)


def test_new_class_positive_counts_include_zeros():
    classes = json.loads(export.CLASSES_PATH.read_text())['classes']
    counts = dict(class_box_counts=dict(train=dict(owner={'desk': 3, 'table': 9}, openimages={'desk': 2}),
                                        val=dict(owner={'desk': 1})))
    result = export.new_class_positives(counts, ['table', 'desk', 'vase', 'window'], classes)
    assert list(result) == ['desk', 'vase', 'window']
    assert result['desk'] == dict(lvis=0, openimages=2, owner=4)
    assert result['vase'] == dict(lvis=0, openimages=0, owner=0)


# ---- review server protocol on 85 classes -------------------------------------------------------

def test_two_save_protocol_sets_explicit_85_class_scope():
    classes = json.loads(export.CLASSES_PATH.read_text())['classes']
    with synthetic_root() as private:
        store = queue(private, teacher=False)
        store.classes = list(classes)
        labels = copy.deepcopy(store.labels)
        labels['frames']['f0']['reviewed'] = True
        saved = store.compute(labels)
        assert saved['frames']['f0']['exhaustive'] is False
        store.write(saved, store.revision + 1)
        labels = copy.deepcopy(store.labels)
        labels['frames']['f0']['exhaustive'] = True
        saved = store.compute(labels)
        assert saved['frames']['f0']['exhaustive_classes'] == list(classes) and len(classes) == 85
        store.write(saved, store.revision + 1)
        # Any later edit drops the certification again.
        labels = copy.deepcopy(store.labels)
        labels['frames']['f0']['ignore_regions'] = [[1, 1, 10, 10]]
        edited = store.compute(labels)
        assert edited['frames']['f0']['exhaustive'] is False
        assert edited['frames']['f0']['exhaustive_classes'] == []
