"""DETECTOR-ERA8B Part A: read-only shared-image like-for-like compare. Synthetic only."""

import copy
import hashlib
import json
import shutil
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
import torch
from test_train import SyntheticExperiment
from test_train import private_export as private_export  # noqa: F401

from renoda_train import cli, evaluate, shared_compare, train
from renoda_train.evaluate import SCORE_DEFINITIONS

COUNT = 60
SIZE = 16


def factory(n, **options):
    return SyntheticExperiment(num_classes=n)


def image_file(private, name, seed):
    path = private.path(f'{name}.jpg')
    pixels = np.random.default_rng(seed).integers(0, 255, (SIZE, SIZE, 3), dtype=np.uint8)
    assert cv2.imwrite(str(path), pixels)
    return str(path)


def record(path, image_id, categories, **extra):
    return dict(id=image_id, source='owner', file_name=path, width=SIZE, height=SIZE,
                exhaustive_category_ids=[c['id'] for c in categories], ignore_regions=[], **extra)


def coco_for(paths, categories, offset, boxes=None):
    images = [record(p, offset + i, categories) for i, p in enumerate(paths)]
    annotations = []
    for i, image in enumerate(images):
        for category in categories[:2]:
            annotations.append(dict(id=offset * 10 + len(annotations), image_id=image['id'],
                                    category_id=category['id'], bbox=(boxes or {}).get(i, [4, 4, 8, 8])))
    return dict(categories=categories, images=images, annotations=annotations)


def add_run(private, name, export, categories, val, train_coco, seed=0):
    folder = private.mkdir('exports', export)
    private.write_json(folder / 'val.json', val)
    private.write_json(folder / 'train.json', train_coco)
    contract = dict(categories=categories, export_sha256=hashlib.sha256(export.encode()).hexdigest(),
                    settings=dict(seed=seed))
    root = private.mkdir('runs', name)
    model = SyntheticExperiment(num_classes=len(categories)).get_model()
    torch.save(dict(contract=contract, ema=model.state_dict()), root / 'checkpoint.pt')
    private.write_json(root / 'model.json', dict(classes=[c['name'] for c in categories], input_size=[32, 32],
                                                  chosen_score='obj_cls'))
    private.write_rows('runs.jsonl', [r for r in private.rows('runs.jsonl') if r['run_id'] != name])
    private.append_row('runs.jsonl', dict(run_id=name, export=export, seed=seed,
                                          config_sha256=train.digest(contract)))


class World:
    """Run `new` (6 classes) against baseline `old` (5 classes), both exports sharing the first 5 classes."""

    def __init__(self, private, count=COUNT):
        self.private = private
        self.paths = [image_file(private, f'val{i}', i) for i in range(count)]
        self.cats_new = [dict(id=i + 1, name=f'c{i}') for i in range(6)]
        self.cats_old = self.cats_new[:5]
        self.val_new = coco_for(self.paths, self.cats_new, offset=100)
        self.val_old = coco_for(self.paths, self.cats_old, offset=500)
        self.train_new = coco_for([image_file(private, f'tn{i}', 1000 + i) for i in range(3)], self.cats_new, 900)
        self.train_old = coco_for([image_file(private, f'to{i}', 2000 + i) for i in range(3)], self.cats_old, 950)

    def build(self):
        add_run(self.private, 'new', 'export-new', self.cats_new, self.val_new, self.train_new)
        add_run(self.private, 'old', 'export-old', self.cats_old, self.val_old, self.train_old)
        return self


class Predictor:
    """Stub predictor: new hits every box, old misses every other image. Records what it was asked."""

    def __init__(self, old_hits=lambda image: image['id'] % 2 == 0):
        self.calls, self.old_hits = [], old_hits

    def __call__(self, private, model, annotation, **kwargs):
        payload = kwargs['payload']
        self.calls.append(dict(annotation=annotation, **{k: kwargs[k] for k in ('restrict_classes', 'seed')},
                               payload=payload, classes=model.head.num_classes))
        hit = (lambda image: True) if len(self.calls) == 1 else self.old_hits
        prepared = {}
        for image in payload['images']:
            box = (4., 4., 12., 12.) if hit(image) else (9., 9., 15., 15.)
            prepared[image['id']] = [(.9 if hit(image) else .1, c['id'], box) for c in payload['categories'][:2]]
        return payload, {score: prepared for score in SCORE_DEFINITIONS}, 0, [], len(payload['images'])


def compare(world, predictor=None, classes=None, **options):
    predictor = predictor or Predictor()
    options.setdefault('min_images', 10)
    options.setdefault('draws', 40)
    result = train.shared_compare(world.private, 'new', 'old', classes, device='cpu', experiment_factory=factory,
                                  predictor=predictor, **options)
    return result, predictor


def tree_digest(private, *parts):
    return {str(p.relative_to(private.root)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(private.path(*parts).rglob('*')) if p.is_file()}


# -- accepted -----------------------------------------------------------------------------------

def test_wide_run_vs_narrow_baseline_accepted_with_renumbered_payload(private_export):  # noqa: F811
    world = World(private_export).build()
    before = {name: tree_digest(private_export, name) for name in ('exports',)}
    result, predictor = compare(world)
    assert result['status'] == 'scored' and result['classes'] == 5
    assert result['images'] == dict(run_val=COUNT, baseline_val=COUNT, shared=COUNT, gt_mismatch=0,
                                    near_dup_dropped=0, scored=COUNT, no_eligible_class=0)
    new_call, old_call = predictor.calls
    for call in predictor.calls:
        payload = call['payload']
        assert call['restrict_classes'] == 5 and len(payload['categories']) == 5
        assert [im['id'] for im in payload['images']] == list(range(1, COUNT + 1))
        assert [a['id'] for a in payload['annotations']] == list(range(1, len(payload['annotations']) + 1))
        # Neither val file uses ids 1..M.
        assert not {im['id'] for im in world.val_new['images']} & set(range(1, COUNT + 1))
        assert not {im['id'] for im in world.val_old['images']} & set(range(1, COUNT + 1))
        assert all(c <= 5 for a in payload['annotations'] for c in [a['category_id']])
    assert new_call['payload'] is old_call['payload']
    assert new_call['annotation'] != old_call['annotation']  # each model keeps its own export path for the guard
    assert (new_call['classes'], old_call['classes']) == (6, 5)
    assert result['paired']['delta'] > 0 and result['paired']['delta_ci95'][0] > 0
    assert result['paired']['status'] == 'ok' and result['paired']['draws'] == 40
    assert result['score_definition'] == dict(run='obj_cls', baseline='obj_cls')
    assert set(result['mean_ap50_by_score']) == set(SCORE_DEFINITIONS)
    assert [row['category_id'] for row in result['per_class']] == [1, 2, 3, 4, 5]
    assert result['per_class'][0]['boxes'] == COUNT and result['per_class'][0]['images'] == COUNT
    assert result['per_class'][2]['boxes'] == 0 and result['per_class'][2]['ap50_run'] is None
    assert all(row['insufficient'] is (row['boxes'] < 20) for row in result['per_class'])
    json.dumps(result, allow_nan=False)
    assert 'c0' not in json.dumps(result)  # ids only, no names
    # Read-only: exports untouched, nothing under eval/, report beside the run.
    assert {'exports': tree_digest(private_export, 'exports')} == before
    assert not private_export.path('eval').exists()
    assert private_export.read_json('runs', 'new', 'shared-old.json') == result


def test_default_classes_is_shorter_model_and_explicit_n_can_be_smaller(private_export):  # noqa: F811
    world = World(private_export).build()
    assert compare(world)[0]['classes'] == 5
    result, predictor = compare(world, classes=3)
    assert result['classes'] == 3 and predictor.calls[0]['payload']['categories'] == world.cats_old[:3]
    assert predictor.calls[0]['restrict_classes'] == 3


# -- class contract -----------------------------------------------------------------------------

def test_renamed_class_inside_the_first_n_is_refused(private_export):  # noqa: F811
    world = World(private_export)
    renamed = copy.deepcopy(world.cats_old)
    renamed[2]['name'] = 'other'
    world.val_old['categories'] = renamed
    add_run(private_export, 'new', 'export-new', world.cats_new, world.val_new, world.train_new)
    add_run(private_export, 'old', 'export-old', renamed, world.val_old, world.train_old)
    with pytest.raises(ValueError, match='^SharedClassPrefixMismatch$'):
        compare(world)
    assert compare(world, classes=2)[0]['classes'] == 2  # the first two still agree


def test_reordered_classes_are_refused(private_export):  # noqa: F811
    world = World(private_export)
    swapped = [world.cats_old[1], world.cats_old[0], *world.cats_old[2:]]
    world.val_old['categories'] = swapped
    add_run(private_export, 'new', 'export-new', world.cats_new, world.val_new, world.train_new)
    add_run(private_export, 'old', 'export-old', swapped, world.val_old, world.train_old)
    with pytest.raises(ValueError, match='^SharedClassPrefixMismatch$'):
        compare(world)


def test_n_larger_than_a_model_or_invalid_is_refused(private_export):  # noqa: F811
    world = World(private_export).build()
    for classes in (6, 99, 0):
        with pytest.raises(ValueError, match='^SharedClassPrefixMismatch$'):
            compare(world, classes=classes)


def test_a_model_must_still_equal_its_own_export(private_export):  # noqa: F811
    world = World(private_export)
    world.val_new['categories'] = world.cats_new[:5]
    world.build()
    with pytest.raises(ValueError, match='^EvaluationClassContractMismatch$'):
        compare(world)


# -- shared set ---------------------------------------------------------------------------------

def test_too_small_or_empty_intersection_is_refused(private_export):  # noqa: F811
    world = World(private_export).build()
    with pytest.raises(ValueError, match='^SharedSetTooSmall$'):
        compare(world, min_images=COUNT + 1)
    with pytest.raises(ValueError, match='^SharedSetTooSmall$'):
        compare(world, min_images=1, min_fraction=1.01)


def test_disjoint_vals_are_refused(private_export):  # noqa: F811
    world = World(private_export)
    world.val_old = coco_for([image_file(private_export, f'x{i}', 7000 + i) for i in range(COUNT)],
                             world.cats_old, 500)
    world.build()
    with pytest.raises(ValueError, match='^SharedSetTooSmall$'):
        compare(world, min_images=1)


@pytest.mark.parametrize('side', ['new', 'old'])
def test_shared_image_in_either_train_json_is_a_leak(private_export, side):  # noqa: F811
    world = World(private_export)
    target = world.train_new if side == 'new' else world.train_old
    target['images'][0]['file_name'] = world.paths[5]
    world.build()
    with pytest.raises(ValueError, match='^SharedValLeak$'):
        compare(world)


def test_image_key_includes_the_source():
    one, two = dict(source='owner', file_name='/a'), dict(source='openimages', file_name='/a')
    assert shared_compare.image_key(one) != shared_compare.image_key(two)


# -- ground-truth projection --------------------------------------------------------------------

def test_one_mismatching_image_is_excluded_and_counted(private_export):  # noqa: F811
    world = World(private_export)
    world.val_old['annotations'][0]['bbox'] = [5, 5, 8, 8]  # image 0, class 1
    world.build()
    result, predictor = compare(world)
    assert result['images']['gt_mismatch'] == 1 and result['images']['scored'] == COUNT - 1
    assert len(predictor.calls[0]['payload']['images']) == COUNT - 1
    assert world.paths[0] not in [im['file_name'] for im in predictor.calls[0]['payload']['images']]


def test_size_mismatch_counts_as_gt_mismatch(private_export):  # noqa: F811
    world = World(private_export)
    world.val_old['images'][3]['width'] = SIZE + 1
    world.build()
    assert compare(world)[0]['images']['gt_mismatch'] == 1


def test_null_ignore_region_difference_counts_and_class_specific_is_compared(private_export):  # noqa: F811
    world = World(private_export)
    world.val_old['images'][1]['ignore_regions'] = [dict(category_id=None, bbox=[0, 0, 4, 4])]
    world.build()
    assert compare(world)[0]['images']['gt_mismatch'] == 1
    # The same null region on both sides agrees.
    world.val_new['images'][1]['ignore_regions'] = [dict(category_id=None, bbox=[0, 0, 4, 4])]
    world.build()
    assert compare(world)[0]['images']['gt_mismatch'] == 0


def test_gt_outside_the_first_n_classes_is_not_compared(private_export):  # noqa: F811
    world = World(private_export)
    # Class 6 exists only in the wide model: extra boxes, exhaustive ids and ignores on it are projected away.
    world.val_new['annotations'].append(dict(id=99999, image_id=100, category_id=6, bbox=[1, 1, 3, 3]))
    world.val_new['images'][0]['ignore_regions'] = [dict(category_id=6, bbox=[0, 0, 4, 4])]
    world.build()
    result, predictor = compare(world)
    assert result['images']['gt_mismatch'] == 0
    assert all(a['category_id'] <= 5 for a in predictor.calls[0]['payload']['annotations'])
    assert predictor.calls[0]['payload']['images'][0]['ignore_regions'] == []


def test_mismatches_above_two_percent_are_refused(private_export):  # noqa: F811
    world = World(private_export)
    for index in (0, 1):  # 2 of 60 is 3.3%
        world.val_old['annotations'][index * 2]['bbox'] = [5, 5, 8, 8]
    world.build()
    with pytest.raises(ValueError, match='^SharedGroundTruthMismatch$'):
        compare(world)


def test_mismatch_exactly_at_the_limit_is_accepted(private_export):  # noqa: F811
    world = World(private_export, count=100)
    for index in (0, 1):  # 2 of 100 is 2%: refusal is strictly above
        world.val_old['annotations'][index * 2]['bbox'] = [5, 5, 8, 8]
    world.build()
    assert compare(world)[0]['images']['gt_mismatch'] == 2


def test_images_without_an_eligible_class_are_kept_and_counted(private_export):  # noqa: F811
    world = World(private_export)
    world.val_new['images'][2]['exhaustive_category_ids'] = [6]  # projected away on the new side only...
    world.val_old['images'][2]['exhaustive_category_ids'] = []   # ...and empty on the old side
    world.build()
    result, _ = compare(world)
    assert result['images']['no_eligible_class'] == 1 and result['images']['scored'] == COUNT


# -- cross-export near duplicates ---------------------------------------------------------------

def plant(world, side, source_index, name):
    """A train image of `side` that has the same pixels as a shared val image (different file)."""
    copy_path = world.private.path(f'{name}.jpg')
    shutil.copy(world.paths[source_index], copy_path)
    target = world.train_new if side == 'new' else world.train_old
    target['images'].append(record(str(copy_path), 990 + len(target['images']),
                                   world.cats_new if side == 'new' else world.cats_old))


@pytest.mark.parametrize('side', ['new', 'old'])
def test_cross_export_near_duplicate_is_dropped_and_counted(private_export, side):  # noqa: F811
    world = World(private_export)
    plant(world, side, 7, 'dup')
    world.build()
    result, predictor = compare(world)
    assert result['status'] == 'scored'
    assert result['images']['near_dup_dropped'] == 1 and result['images']['scored'] == COUNT - 1
    assert world.paths[7] not in [im['file_name'] for im in predictor.calls[0]['payload']['images']]
    # The train hash cache sits under the run folder, not in exports/ or eval/.
    assert private_export.path('runs', 'new', 'shared-dhash-export-new.json').exists()
    assert private_export.path('runs', 'new', 'shared-dhash-export-old.json').exists()


def test_near_duplicates_above_five_percent_stop_without_scoring(private_export):  # noqa: F811
    world = World(private_export)
    for index in range(4):  # 4 of 60 is 6.7%
        plant(world, 'old' if index % 2 else 'new', index, f'dup{index}')
    world.build()
    result, predictor = compare(world)
    assert result['status'] == 'stopped' and result['stop_reason'] == 'near_duplicates_over_limit'
    assert result['images']['near_dup_dropped'] == 4 and 'paired' not in result
    assert predictor.calls == []
    assert private_export.read_json('runs', 'new', 'shared-old.json') == result


def test_exif_transposed_duplicate_is_dropped(private_export):  # noqa: F811
    from PIL import Image
    from renoda_data.public_meta import dhash
    world = World(private_export)
    upright = Image.fromarray(np.random.default_rng(555).integers(0, 255, (SIZE, SIZE, 3), dtype=np.uint8))
    exif = Image.Exif()
    exif[274] = 6  # stored rotated; displayed upright after EXIF transpose
    upright.transpose(Image.Transpose.ROTATE_90).save(world.paths[9], format='PNG', exif=exif)
    copy_path = private_export.path('upright.png')
    upright.save(copy_path)
    assert (dhash(world.paths[9]) ^ dhash(copy_path)).bit_count() > 10  # the stored hash alone misses it
    assert (dhash(world.paths[9], transpose=True) ^ dhash(copy_path)).bit_count() <= 10
    world.train_old['images'].append(record(str(copy_path), 991, world.cats_old))
    world.build()
    result, predictor = compare(world)
    assert result['images']['near_dup_dropped'] == 1
    assert world.paths[9] not in [im['file_name'] for im in predictor.calls[0]['payload']['images']]


def test_iscrowd_only_difference_is_a_gt_mismatch(private_export):  # noqa: F811
    world = World(private_export)
    world.val_old['annotations'][0]['iscrowd'] = 1
    world.build()
    assert compare(world)[0]['images']['gt_mismatch'] == 1


def test_distance_ten_boundary_of_the_hash_check():
    base = np.uint64(0)
    train = [base ^ np.uint64((1 << 10) - 1)]  # exactly 10 bits apart
    assert shared_compare.near_duplicate_mask([base], train).tolist() == [True]
    train = [base ^ np.uint64((1 << 11) - 1)]
    assert shared_compare.near_duplicate_mask([base], train).tolist() == [False]
    assert shared_compare.near_duplicate_mask([base], []).tolist() == [False]


def test_train_hash_cache_is_reused_and_invalidated_by_a_changed_train_json(private_export, monkeypatch):  # noqa: F811
    world = World(private_export).build()
    compare(world)
    import renoda_data.public_meta as public_meta
    calls = []
    real = public_meta.dhash
    monkeypatch.setattr(public_meta, 'dhash', lambda path, **kw: calls.append(path) or real(path, **kw))
    compare(world)
    assert len(calls) == 4 * COUNT  # only val hashes (both sides, stored + transposed); the train images come from the cache
    plant(world, 'new', 1, 'late')
    private_export.write_json(private_export.path('exports', 'export-new', 'train.json'), world.train_new)
    calls.clear()
    compare(world)
    assert len(calls) == 4 * COUNT + 4  # train.json changed: the new export's 4 train images are hashed again


# -- predict_dataset: payload and class slice ---------------------------------------------------

class WideModel(torch.nn.Module):
    """Emits one anchor whose box is fixed; class k has the score in `scores` (any width)."""

    def __init__(self, scores):
        super().__init__()
        self.scores, self.weight = scores, torch.nn.Parameter(torch.tensor(0.))

    def forward(self, images):
        raw = images.new_zeros((len(images), 1, 5 + len(self.scores)))
        raw[..., :4] = images.new_tensor([8., 8., 8., 8.])
        raw[..., 4] = .9
        raw[..., 5:] = images.new_tensor(self.scores)
        return raw


def tiny_payload(private, classes):
    categories = [dict(id=i + 1, name=f'c{i}') for i in range(classes)]
    path = image_file(private, 'single', 5)
    return dict(categories=categories, images=[record(path, 77, categories)],
                annotations=[dict(id=1, image_id=77, category_id=1, bbox=[4, 4, 8, 8])]), path


def test_slice_makes_a_wide_model_decode_exactly_like_a_narrow_one(private_export):  # noqa: F811
    from renoda_train.evaluate import predict_dataset
    payload, _ = tiny_payload(private_export, 5)
    payload['images'][0]['id'] = 1  # renumbered, unlike the on-disk val.json (ids 0..3)
    payload['annotations'][0]['image_id'] = 1
    narrow = WideModel([.8, .0, .0, .0, .4])
    wide = WideModel([.8, .0, .0, .0, .4, .0, 1., 1.])   # classes 6-8 would dominate top-k/NMS if decoded
    annotation = private_export.path('exports', 'synthetic', 'val.json')
    assert {im['id'] for im in private_export.read_json(annotation)['images']} == {0, 1, 2, 3}  # file differs
    kwargs = dict(device='cpu', input_size=(16, 16), payload=payload)
    expected = predict_dataset(private_export, narrow, annotation, **kwargs)
    sliced = predict_dataset(private_export, wide, annotation, restrict_classes=5, **kwargs)
    assert sliced[1] == expected[1] and sliced[1]['obj_cls'][1]
    assert {d[1] for d in sliced[1]['obj_cls'][1]} == {1, 5}
    assert sliced[0]['categories'] == payload['categories'] and len(sliced[0]['images']) == 1
    # Without the slice the 8-wide output no longer matches the 5 category ids.
    with pytest.raises(ValueError, match='^InvalidInferenceShape$'):
        predict_dataset(private_export, wide, annotation, **kwargs)
    # A payload whose category count differs from the restriction is refused.
    with pytest.raises(ValueError, match='^InvalidClassRestriction$'):
        predict_dataset(private_export, wide, annotation, restrict_classes=4, **kwargs)


def test_high_score_on_a_dropped_class_changes_nothing(private_export):  # noqa: F811
    from renoda_train.evaluate import predict_dataset
    payload, _ = tiny_payload(private_export, 5)
    annotation = private_export.path('exports', 'synthetic', 'val.json')
    base = [.5, .0, .0, .0, .0]
    quiet = predict_dataset(private_export, WideModel(base + [0.] * 3), annotation, device='cpu',
                            input_size=(16, 16), payload=payload, restrict_classes=5)
    loud = predict_dataset(private_export, WideModel(base + [0., 1., 1.]), annotation, device='cpu',
                           input_size=(16, 16), payload=payload, restrict_classes=5)
    assert loud[1] == quiet[1]


def test_payload_is_used_instead_of_the_annotation_file_but_the_path_is_still_guarded(private_export):  # noqa: F811
    from renoda_data.privacy import PrivacyError

    from renoda_train.data import ExportDataset
    payload, _ = tiny_payload(private_export, 5)
    dataset = ExportDataset(private_export, private_export.path('exports', 'synthetic', 'val.json'),
                            training=False, payload=payload)
    assert len(dataset) == 1 and dataset.images[0]['id'] == 77 and dataset.num_classes == 5
    with pytest.raises(PrivacyError):  # outside exports/ and eval/
        ExportDataset(private_export, private_export.path('generated.jpg'), training=False, payload=payload)
    with pytest.raises(PrivacyError, match='EvaluationForbidden'):  # eval/ rules unchanged
        private_export.mkdir('eval', 'x')
        private_export.write_json(private_export.path('eval', 'x', 'val.json'), payload)
        ExportDataset(private_export, private_export.path('eval', 'x', 'val.json'), training=True, payload=payload)


# -- paired image bootstrap ---------------------------------------------------------------------

CATEGORIES = [dict(id=1, name='a'), dict(id=2, name='b')]


def image_coco(images=40, boxes_for=lambda i: (1, 2)):
    coco = dict(categories=CATEGORIES, images=[], annotations=[])
    for i in range(images):
        coco['images'].append(dict(id=i + 1, width=100, height=100, exhaustive_category_ids=[1, 2],
                                   ignore_regions=[]))
        for category in boxes_for(i):
            coco['annotations'].append(dict(id=len(coco['annotations']) + 1, image_id=i + 1,
                                            category_id=category, bbox=[10, 10, 40, 40]))
    return coco


def detections(coco, quality):
    return {im['id']: [(.9 if quality(im) else .1, c, (10., 10., 50., 50.) if quality(im) else (60., 60., 90., 90.))
                       for c in (1, 2)] for im in coco['images']}


def test_paired_image_identical_models_have_zero_delta_and_zero_width_interval():
    coco = image_coco()
    prepared = detections(coco, lambda im: im['id'] % 3 == 0)
    result = evaluate.paired_image_compare(coco, prepared, prepared, seed=2, draws=60)
    assert result['delta'] == 0 and result['delta_ci95'] == [0, 0] and result['status'] == 'ok'
    assert result['draws'] == 60 and result['undefined_draws'] == 0 and result['classes_with_gt'] == 2
    assert result['images'] == 40


def test_paired_image_point_estimates_match_the_single_run_ap():
    coco = image_coco()
    prepared = detections(coco, lambda im: im['id'] % 3 == 0)
    gt = {(a['image_id'], a['category_id']): [evaluate._xyxy(a['bbox'])] for a in coco['annotations']}
    rows = [r for im in coco['images'] for r in evaluate._match(im, 1, prepared[im['id']], gt)[0]]
    result = evaluate.paired_image_compare(coco, prepared, detections(coco, lambda im: True), seed=0, draws=5)
    assert result['per_class'][0]['ap50_run'] == pytest.approx(evaluate._ap(rows, 40))
    assert result['per_class'][0]['ap50_baseline'] == 1.0 and result['ap50_baseline'] == 1.0
    assert evaluate.mean_ap50_images(coco, prepared) == result['ap50_run']


def test_paired_image_bootstrap_is_deterministic_and_paired():
    coco = image_coco(60)
    better = detections(coco, lambda im: True)
    worse = detections(coco, lambda im: im['id'] % 2 == 0)
    result = evaluate.paired_image_compare(coco, better, worse, seed=1, draws=100)
    assert result['delta'] > 0 and result['delta_ci95'][0] > 0
    assert evaluate.paired_image_compare(coco, better, worse, seed=1, draws=100) == result
    assert evaluate.paired_image_compare(coco, better, worse, seed=2, draws=100)['delta_ci95'] != result['delta_ci95']
    swapped = evaluate.paired_image_compare(coco, worse, better, seed=1, draws=100)
    assert swapped['delta'] == -result['delta'] and swapped['delta_ci95'][1] < 0
    # Paired: one shared resample per draw, so the interval is far narrower than two independent ones.
    assert result['delta_ci95'][1] - result['delta_ci95'][0] < .3


def test_paired_image_draws_without_gt_are_undefined_and_above_five_percent_withhold_the_interval():
    # Only image 1 has a box: a resample of 20 images misses it about 36% of the time.
    coco = image_coco(20, boxes_for=lambda i: (1,) if i == 0 else ())
    prepared = detections(coco, lambda im: True)
    result = evaluate.paired_image_compare(coco, prepared, prepared, seed=0, draws=200)
    assert 0 < result['undefined_draws'] and result['undefined_draws'] > .05 * 200
    assert result['delta_ci95'] is None and result['status'] == 'inconclusive'
    assert result['delta'] == 0  # the point estimate is still reported
    # Within the allowance the interval is kept.
    lenient = evaluate.paired_image_compare(coco, prepared, prepared, seed=0, draws=200, max_undefined_fraction=.9)
    assert lenient['delta_ci95'] == [0, 0] and lenient['status'] == 'ok'
    assert lenient['undefined_draws'] == result['undefined_draws']


def test_paired_image_without_any_gt_is_inconclusive():
    coco = image_coco(5, boxes_for=lambda i: ())
    result = evaluate.paired_image_compare(coco, {}, {}, draws=10)
    assert result['delta'] is None and result['delta_ci95'] is None and result['undefined_draws'] == 10
    with pytest.raises(ValueError, match='InvalidEvaluationConfig'):
        evaluate.paired_image_compare(coco, {}, {}, draws=0)


def test_paired_image_classes_without_gt_do_not_enter_the_mean():
    coco = image_coco(30, boxes_for=lambda i: (1,))
    prepared = detections(coco, lambda im: True)
    result = evaluate.paired_image_compare(coco, prepared, prepared, draws=10)
    assert result['classes_with_gt'] == 1 and result['ap50_run'] == 1.0
    assert result['per_class'][1]['ap50_run'] is None and result['per_class'][1]['boxes'] == 0


# -- CLI ----------------------------------------------------------------------------------------

def run_cli(monkeypatch, arguments, result):
    calls = []
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: SimpleNamespace(startup=lambda: None))
    monkeypatch.setattr(train, 'shared_compare', lambda *args, **kwargs: calls.append(args) or result)
    return cli.main(arguments), calls


def test_cli_wires_shared_compare(monkeypatch, capsys):
    code, calls = run_cli(monkeypatch, ['shared-compare', '--run', 'r8', '--baseline', 'r7', '--classes', '85'],
                          dict(status='scored'))
    assert code == 0 and calls[0][1:] == ('r8', 'r7', 85) and json.loads(capsys.readouterr().out) == dict(status='scored')
    code, calls = run_cli(monkeypatch, ['shared-compare', '--run', 'r8', '--baseline', 'r7'], dict(status='scored'))
    assert calls[0][1:] == ('r8', 'r7', None)
    code, _ = run_cli(monkeypatch, ['shared-compare', '--run', 'r8', '--baseline', 'r7'], dict(status='stopped'))
    assert code == 1


def test_cli_exit_code_is_one_for_a_stopped_result(monkeypatch, capsys):
    code, _ = run_cli(monkeypatch, ['shared-compare', '--run', 'a', '--baseline', 'b'],
                      dict(status='stopped', stop_reason='near_duplicates_over_limit'))
    assert code == 1 and json.loads(capsys.readouterr().out)['status'] == 'stopped'
    code, _ = run_cli(monkeypatch, ['shared-compare', '--run', 'a', '--baseline', 'b'], dict(status='scored'))
    assert code == 0


def test_bootstrap_progress_goes_to_stderr_with_counts_only(private_export, capsys):  # noqa: F811
    world = World(private_export).build()
    compare(world, draws=40)
    err = capsys.readouterr().err
    assert 'shared-compare bootstrap draws 10/40' in err and str(world.paths[0]) not in err


def test_cli_rejects_a_non_positive_class_count(monkeypatch, capsys):
    code, calls = run_cli(monkeypatch, ['shared-compare', '--run', 'a', '--baseline', 'b', '--classes', '0'], {})
    assert code == 1 and calls == []
    assert json.loads(capsys.readouterr().err) == dict(stage='shared-compare', error_type='ValueError')


# -- existing tools unchanged -------------------------------------------------------------------

def test_ab_compare_still_refuses_different_exports_and_ab_side_is_unchanged(private_export):  # noqa: F811
    world = World(private_export).build()
    with pytest.raises(ValueError, match='PairedExportMismatch'):
        train.ab_compare(private_export, 'new', 'old', 'val', classes_subset=3, device='cpu',
                         experiment_factory=factory,
                         predictor=lambda private, model, annotation, **kw: (
                             world.val_new, {s: {} for s in SCORE_DEFINITIONS}, 0, [], 0))
