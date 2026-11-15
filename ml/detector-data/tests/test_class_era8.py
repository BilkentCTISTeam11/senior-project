"""Era8 (stairs group, 85 -> 88, pure append): synthetic metadata only, never pixels."""

import copy
import hashlib
import json
import re
from unittest.mock import patch

import pytest
from support import init, queue, synthetic_root  # noqa: F401
from test_class_era6 import state6  # noqa: F401
from test_class_era7 import export_rows, ids_of, prepare7, serve7, snapshot7

from renoda_data import cli, data, export, folds, pending

NEW = ['stairs', 'balustrade', 'handrail']


@pytest.fixture
def state8(state6):  # noqa: F811
    # state6 unserves era5+ on a copy of the real eras (now 7 entries incl. era8).
    assert len(export.CLASS_ERAS) == 7
    return state6


def file85(private):
    value = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        value[key] = value[key][:85]
    path = private.path('era7-classes.json')
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n')
    return path


def prepare8(private, config):
    """Era7 snapshot taken and served; f5 reviewed (frozen at 85) and a later frame f6 left unreviewed."""
    root = prepare7(private, config)
    with patch.object(export, 'CLASSES_PATH', file85(private)):
        snapshot7(private, config)
    serve7()
    record = private.read_json(root / 'labels.json')
    frames = record['labels']['frames']
    frames['f6'] = copy.deepcopy(frames['f5'])
    frames['f5']['reviewed'] = True
    frames['f6']['reviewed'] = False
    private.write_json(root / 'labels.json', record)
    return root


def snapshot8(private, config, codes=None):
    return export.snapshot_class_era(private, config, 'era8', codes or [
        m['code'] for m in data.all_meta(private)])


def serve8():
    export.CLASS_ERAS[6]['served_from'] = '2026-11-03T00:00:00Z'


def resolve8(private, config, code='E01'):
    return export.era_decision(private, data.home(private, code), code, config,
                               export.latest_classes(require_served=False)[0])


def test_prefix_is_byte_identical_and_unserved_era8_fails_closed(state8):
    private, config = state8
    value = json.loads(export.CLASSES_PATH.read_text())
    assert len(value['classes']) == len(value['prompts']) == 88
    era = export.CLASS_ERAS[6]
    prefix = json.dumps(dict(classes=value['classes'][:85], prompts=value['prompts'][:85]),
                        separators=(',', ':')).encode()
    assert hashlib.sha256(prefix).hexdigest() == era['prefix_sha256']
    old = {key: value[key][:85] for key in ('classes', 'prompts')}
    assert hashlib.sha256((json.dumps(dict(value, **old), indent=2, ensure_ascii=False) + '\n').encode()
                          ).hexdigest() == export.CLASS_ERAS[5]['classes_sha256']
    assert hashlib.sha256(export.CLASSES_PATH.read_bytes()).hexdigest() == era['classes_sha256']
    assert (era['class_count'], era['prior_count'], era['served_from']) == (88, 85, None)
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export.latest_classes()
    assert len(export.latest_classes(require_served=False)[0]) == 88


def test_new_classes_exact_order_unique_prompts_and_no_new_split_parents():
    value = json.loads(export.CLASSES_PATH.read_text())
    assert value['classes'][85:] == NEW
    assert value['prompts'][85:] == ['staircase', 'stair railing balustrade', 'stair handrail']
    def normalized(text):
        return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]', ' ', text.lower()).strip())
    assert len({normalized(p) for p in value['prompts']}) == 88
    assert len(export.SPLIT_PARENTS) == 9 and not export.SPLIT_PARENTS & set(NEW)
    pytest.importorskip('torch')
    pytest.importorskip('transformers')
    from renoda_data import teachers
    for name, prompt in zip(value['classes'], value['prompts'], strict=True):
        assert teachers.canonical(prompt, value['prompts'], value['classes']) == name


def test_tags_dispatch_and_cli_choices():
    assert pending.TAGS['era8'] == export.ERA8_INDEX == 6
    assert list(pending.new_class_range('era8')) == [85, 86, 87]
    assert folds.ERA_TAGS[7] == 'era8'
    assert cli.parser().parse_args(['class-era', 'snapshot', '--tag', 'era8', 'M51']).tag == 'era8'
    assert cli.parser().parse_args(['add-pending', 'M51', '--tag', 'era8']).tag == 'era8'


def test_snapshot_freezes_85_and_requires_served_era7(state8):
    private, config = state8
    root = prepare7(private, config)
    with patch.object(export, 'CLASSES_PATH', file85(private)):
        snapshot7(private, config)
    # era7 not served yet: the predecessor gate refuses and leaves nothing behind.
    with pytest.raises(ValueError, match='UnknownClassEra'):
        snapshot8(private, config)
    assert not private.path('class-eras/era8-homes.json').exists()
    serve7()
    record = private.read_json(root / 'labels.json')
    record['labels']['frames']['f6'] = copy.deepcopy(record['labels']['frames']['f5'])
    record['labels']['frames']['f5']['reviewed'] = True
    private.write_json(root / 'labels.json', record)
    assert snapshot8(private, config)['reviewed_frames'] == 2
    value = private.read_json(root / 'class-era-era8.json')
    assert value['frozen'] == dict(f0=40, f1=48, f2=58, f3=61, f4=62, f5=85)
    assert value['source_registry_sha256'] == data.sha256(private.path('class-eras/era7-homes.json'))


def test_snapshot_round_trip_dispatch_picks_era8_and_era7_still_resolves(state8):
    private, config = state8
    prepare8(private, config)
    snapshot8(private, config)
    # Unserved era8 refuses resolution (export and review stay blocked until serving).
    with pytest.raises(ValueError, match='UnknownClassEra'):
        resolve8(private, config)
    serve8()
    classes = export.latest_classes()[0]
    root = data.home(private, 'E01')
    decision, scope = export.era_decision(private, root, 'E01', config, classes)
    assert decision['era_tag'] == 'era8' and decision['rule'] == 'frozen_era7_sizes_plus_era8'
    assert decision['source_registry_sha256'] == data.sha256(private.path('class-eras/era7-homes.json'))
    assert [len(scope(k)) for k in ('f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6')] == [40, 48, 58, 61, 62, 85, 88]
    old, old_scope = export.era7_decision(private, root, 'E01', config, classes[:85])
    assert old['rule'] == 'frozen_era6_sizes_plus_era7' and len(old_scope('f6')) == 85


@pytest.mark.parametrize('failure', ['hash', 'source', 'missing', 'size'])
def test_era8_snapshot_tampering_fails_closed(state8, failure):
    private, config = state8
    root = prepare8(private, config)
    snapshot8(private, config)
    serve8()
    path = root / 'class-era-era8.json'
    if failure == 'hash':
        path.write_bytes(path.read_bytes() + b' ')
        expected = 'EraSnapshotHashMismatch'
    elif failure == 'missing':
        path.unlink()
        expected = 'EraSnapshotMissing'
    else:
        value = private.read_json(path)
        if failure == 'source':
            value['source_registry_sha256'] = '0' * 64
        else:
            value['frozen']['f5'] = 88
        private.write_json(path, value)
        registry = private.read_json('class-eras/era8-homes.json')
        registry['homes']['E01'] = data.sha256(path)
        private.write_json('class-eras/era8-homes.json', registry)
        expected = 'InvalidEraSnapshot'
    with pytest.raises(ValueError, match=expected):
        resolve8(private, config)


def test_home_created_in_era8_gets_88(state8):
    private, config = state8
    prepare8(private, config)
    snapshot8(private, config)
    serve8()
    init(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-11-02T23:59:59Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    with pytest.raises(ValueError, match='EraSnapshotMissing'):
        resolve8(private, config, 'E02')
    metadata['created_at'] = '2026-11-03T00:00:00Z'
    private.write_json(data.home(private, 'E02') / 'meta.json', metadata)
    decision, scope = resolve8(private, config, 'E02')
    assert decision['rule'] == 'created_in_era8' and len(scope('f0')) == 88


# ---- export semantics: an 85-class certification stays valid ----------------------------------

def build8(private, config, *, strict=False):
    """build7-style labels on the era8 chain: every frame reviewed; f6 holds a stairs object."""
    root = prepare8(private, config)
    snapshot8(private, config)
    serve8()
    classes = export.latest_classes()[0]
    config.update(classes=classes, exclude_origins=[], min_box_px=4, strict_scope=strict)
    config['owner'].update(codes='all-finished', val_codes=[])
    record = private.read_json(root / 'labels.json')
    record['labels'].update(finished=True, objects=[
        {'id': 'tbl1', 'class': 'table'}, {'id': 'lamp1', 'class': 'floor_lamp'}, {'id': 'st1', 'class': 'stairs'}])
    items = []
    for key, frame in record['labels']['frames'].items():
        frame.update(reviewed=True, ignore_regions=[], exhaustive=True, exhaustive_classes=list(classes[:85]),
                     boxes=[])
        private.path(root / 'frames' / (key + '.jpg')).write_bytes(b'synthetic-placeholder')
        items.append(dict(id=key, file=key + '.jpg', width=100, height=80, video_sha256='synthetic'))
        for ident, name, box in (('tbl1', 'table', [10, 10, 40, 40]), ('lamp1', 'floor_lamp', [50, 10, 70, 60])):
            frame['boxes'].append({'id': f'{key}-{name}', 'class': name, 'box': box, 'accepted': True,
                                   'ignore': False, 'origin': 'owner', 'instance_id': ident})
    # f6 was certified after era8 serving: its explicit scope names all 88 classes.
    record['labels']['frames']['f6'].update(exhaustive_classes=list(classes))
    record['labels']['frames']['f6']['boxes'].append({
        'id': 'f6-stairs', 'class': 'stairs', 'box': [5, 40, 60, 78], 'accepted': True, 'ignore': False,
        'origin': 'owner', 'instance_id': 'st1'})
    private.write_json(root / 'labels.json', record)
    private.write_json(root / 'frames.json', dict(frames=items, keyframes=list(record['labels']['frames'])))
    return root, record, classes


def test_85_scope_frames_keep_85_and_are_not_stale_under_strict_scope(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    records, snapshots, _ = export_rows(private, config, root, record)
    by = {r['image']['frame_id']: r for r in records}
    stairs_group = ids_of(classes, NEW)
    for key in ('f0', 'f1', 'f2', 'f3', 'f4', 'f5'):
        image = by[key]['image']
        # Frozen sizes widen to the explicit 85 names; the stairs group is federated (not negative).
        assert set(image['exhaustive_category_ids']) == set(range(1, 86)), key
        assert image['ignore_regions'] == []
        assert sorted(a['category_id'] for a in by[key]['annotations']) == sorted(
            ids_of(classes, ['table', 'floor_lamp']))
    f6 = by['f6']
    assert set(f6['image']['exhaustive_category_ids']) == set(range(1, 89))
    assert stairs_group <= set(f6['image']['exhaustive_category_ids'])
    assert classes.index('stairs') + 1 in {a['category_id'] for a in f6['annotations']}
    decision = snapshots['E01']['exhaustive_decision']
    assert (decision['stale_frames'], decision['rescoped_frames']) == (0, 7)
    assert decision['frame_counts_by_class_count'] == {
        '40': 1, '48': 1, '58': 1, '61': 1, '62': 1, '65': 0, '85': 1, '88': 1}


def test_strict_scope_refuses_a_frame_missing_from_the_snapshot_with_a_narrower_explicit_scope(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    # f6 is not frozen (default scope 88) but its explicit scope names only the 85 era7 classes.
    record['labels']['frames']['f6'].update(exhaustive_classes=list(classes[:85]))
    with pytest.raises(export.ScopeWidensExplicit):
        export_rows(private, config, root, record)
    # Without strict_scope the pre-existing union is unchanged: the stairs group still counts as negatives.
    config['strict_scope'] = False
    records, _, _ = export_rows(private, config, root, record)
    f6 = next(r for r in records if r['image']['frame_id'] == 'f6')['image']
    assert set(f6['exhaustive_category_ids']) == set(range(1, 89))
    # An 88-name explicit scope on the same frame passes under strict scope, as do the 85-frozen frames.
    record['labels']['frames']['f6'].update(exhaustive_classes=list(classes))
    config['strict_scope'] = True
    records, _, _ = export_rows(private, config, root, record)
    by = {r['image']['frame_id']: r['image']['exhaustive_category_ids'] for r in records}
    assert set(by['f5']) == set(range(1, 86)) and set(by['f6']) == set(range(1, 89))


def test_strict_scope_guard_ignores_widening_by_classes_the_config_does_not_train(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    # An era7 (85-class) config: f6's default 88-class scope differs from its 85-name explicit scope only
    # by the stairs group, which this export never trains, so no exported negative changes.
    config['classes'] = list(classes[:85])
    record['labels']['frames']['f6'].update(exhaustive_classes=list(classes[:85]))
    record['labels']['frames']['f6']['boxes'] = [b for b in record['labels']['frames']['f6']['boxes']
                                                 if b['class'] != 'stairs']
    records, _, _ = export_rows(private, config, root, record)
    f6 = next(r for r in records if r['image']['frame_id'] == 'f6')['image']
    assert set(f6['exhaustive_category_ids']) == set(range(1, 86))
    # A widening by a trained class still raises: here the config trains the stairs group too.
    config['classes'] = list(classes)
    with pytest.raises(export.ScopeWidensExplicit):
        export_rows(private, config, root, record)


def test_frame_without_85_name_scope_is_still_era7_stale(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    record['labels']['frames']['f4'].update(exhaustive=False, exhaustive_classes=[])
    with pytest.raises(export.StaleScopeFrames):
        export_rows(private, config, root, record)
    config['strict_scope'] = False
    records, snapshots, _ = export_rows(private, config, root, record)
    f4 = next(r for r in records if r['image']['frame_id'] == 'f4')['image']
    assert set(f4['exhaustive_category_ids']) == set(range(1, 63)) - ids_of(classes, export.SPLIT_PARENTS)
    assert snapshots['E01']['exhaustive_decision']['stale_frames'] == 1


def test_excluded_stairs_group_in_one_home_is_neither_negative_nor_positive(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    config['exclude_classes_by_home'] = {'E01': list(NEW)}
    records, snapshots, _ = export_rows(private, config, root, record)
    by = {r['image']['frame_id']: r for r in records}
    stairs = classes.index('stairs') + 1
    f6 = by['f6']
    assert set(f6['image']['exhaustive_category_ids']) == set(range(1, 86))
    assert stairs not in {a['category_id'] for a in f6['annotations']}
    assert f6['image']['ignore_regions'] == [dict(bbox=[5, 40, 60, 78], category_id=stairs)]
    assert set(by['f5']['image']['exhaustive_category_ids']) == set(range(1, 86))
    decision = snapshots['E01']['exhaustive_decision']
    assert (decision['excluded_classes'], decision['excluded_boxes']) == (sorted(NEW), 1)
    assert decision['stale_frames'] == 0
    config['exclude_classes_by_home'] = {'E01': ['not_a_class']}
    with pytest.raises(ValueError, match='UnknownExclusionClass'):
        export_rows(private, config, root, record)


def test_stairs_group_exclusion_refuses_a_test_home_and_targets_a_train_home(state8):
    private, config = state8
    root, record, classes = build8(private, config, strict=True)
    assert data.meta(private, 'E01')['role'] != 'test'
    init(private, 'E02', role='test')
    config['exclude_classes_by_home'] = {'E02': list(NEW)}
    with pytest.raises(ValueError, match='ExclusionNamesTestHome'):
        export_rows(private, config, root, record)
    config['exclude_classes_by_home'] = {'E01': list(NEW)}
    export_rows(private, dict(config, owner=dict(config['owner'], codes=['E01'])), root, record)


def test_stale_frames_never_keep_era8_classes_as_negatives(state8):
    private, config = state8
    root, record, classes = build8(private, config)
    # f6 is outside the era8 frozen map (scope 88) and has no explicit scope: era7-stale.
    record['labels']['frames']['f6'].update(exhaustive=False, exhaustive_classes=[])
    private.write_json(root / 'labels.json', record)
    # A home created in era8 (scope 88 everywhere) whose frames carry no explicit scope.
    init(private, 'E02')
    metadata = data.meta(private, 'E02')
    metadata['created_at'] = '2026-11-03T00:00:00Z'
    other = data.home(private, 'E02')
    private.write_json(other / 'meta.json', metadata)
    copied = copy.deepcopy(record)
    for frame in copied['labels']['frames'].values():
        frame.update(exhaustive=False, exhaustive_classes=[])
        private.path(other / 'frames' / (frame['boxes'][0]['id'].split('-')[0] + '.jpg')).write_bytes(b'x')
    private.write_json(other / 'labels.json', copied)
    private.write_json(other / 'frames.json', private.read_json(root / 'frames.json'))
    records, snapshots, _ = export.snapshot_owner(private, copy.deepcopy(config))
    assert snapshots['E02']['exhaustive_decision']['rule'] == 'created_in_era8'
    stale = [r for r in records if r['key'] == ('E01', 'f6') or r['image']['code'] == 'E02']
    assert len(stale) == 8
    added = ids_of(classes, classes[65:])
    for row in stale:
        assert not added & set(row['image']['exhaustive_category_ids']), row['key']
        assert not ids_of(classes, export.SPLIT_PARENTS) & set(row['image']['exhaustive_category_ids'])


def test_unserved_era8_refuses_owner_export(state8):
    private, config = state8
    root, record, classes = build8(private, config)
    export.CLASS_ERAS[6]['served_from'] = None
    with pytest.raises(ValueError, match='UnknownClassEra'):
        export_rows(private, config, root, record)


def test_new_class_positives_report_era7_and_era8_additions():
    classes = json.loads(export.CLASSES_PATH.read_text())['classes']
    counts = dict(class_box_counts=dict(train=dict(owner={'desk': 3, 'stairs': 2}, openimages={'stairs': 5})))
    result = export.new_class_positives(counts, ['table', 'desk', 'stairs', 'handrail'], classes)
    assert list(result) == ['desk', 'stairs', 'handrail']
    assert result['stairs'] == dict(lvis=0, openimages=5, owner=2)
    assert result['handrail'] == dict(lvis=0, openimages=0, owner=0)


# ---- certification: the review server writes the configured class list -----------------------

def test_certification_stamps_88_only_where_era8_additions_were_applied():
    classes = json.loads(export.CLASSES_PATH.read_text())['classes']
    assert len(classes) == 88
    with synthetic_root() as private:
        store = queue(private, teacher=False, frames=3)
        store.classes = list(classes)
        labels = copy.deepcopy(store.labels)
        for key in ('f0', 'f1', 'f2'):
            # All three carry an era7 certification from before serving; only f0 went through add-pending.
            labels['frames'][key].update(reviewed=True, exhaustive=True, exhaustive_classes=list(classes[:85]),
                                         applied_class_additions=['era7'])
        labels['frames']['f0']['applied_class_additions'].append('era8')
        store.write(labels, store.revision + 1)
        # certifyAndFinish: save exhaustive=false on every frame, then exhaustive=true.
        labels = copy.deepcopy(store.labels)
        for frame in labels['frames'].values():
            frame.update(exhaustive=False, exhaustive_classes=[])
        store.write(store.compute(labels), store.revision + 1)
        labels = copy.deepcopy(store.labels)
        for frame in labels['frames'].values():
            frame['exhaustive'] = True
        saved = store.compute(labels)
        assert saved['frames']['f0']['exhaustive_classes'] == list(classes)
        # Untouched 85-scope frames re-certified through false -> true keep the 85 era7 names.
        assert saved['frames']['f1']['exhaustive_classes'] == list(classes[:85])
        assert saved['frames']['f2']['exhaustive_classes'] == list(classes[:85])
        # A still-certified frame keeps its stored scope.
        store.write(saved, store.revision + 1)
        labels = copy.deepcopy(store.labels)
        assert store.compute(labels)['frames']['f1']['exhaustive_classes'] == list(classes[:85])


def test_review_cli_refuses_unserved_era8(state8, monkeypatch):
    private, _ = state8
    init(private, 'E01')
    served = []
    monkeypatch.setattr('renoda_data.review_server.serve', lambda *args: served.append(args[2]))
    args = cli.parser().parse_args(['review', 'E01'])
    with pytest.raises(ValueError, match='UnknownClassEra'):
        cli.execute(args)
    assert served == []
    for index in range(3, 7):
        export.CLASS_ERAS[index]['served_from'] = '2026-11-03T00:00:00Z'
    cli.execute(args)
    assert served == [export.latest_classes()[0]] and len(served[0]) == 88
