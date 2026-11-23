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


# -- era9 C3: --near-dup-limit ------------------------------------------------------------------

def seven_percent_world(private):
    world = World(private, count=100)
    for index in range(7):  # 7 of 100 is 7 %: above the .05 default, under .08
        plant(world, 'old' if index % 2 else 'new', index, f'dup{index}')
    return world.build()


def test_near_dup_limit_default_refuses_seven_percent_and_option_accepts_it(private_export):  # noqa: F811
    world = seven_percent_world(private_export)
    result, predictor = compare(world)
    assert result['status'] == 'stopped' and result['stop_reason'] == 'near_duplicates_over_limit'
    assert predictor.calls == []
    result, predictor = compare(world, near_dup_limit=.08)
    assert result['status'] == 'scored' and result['images']['near_dup_dropped'] == 7
    # An explicit limit equal to the default behaves like the default.
    assert compare(world, near_dup_limit=.05)[0]['status'] == 'stopped'


def test_default_limit_still_reads_the_module_constant(private_export, monkeypatch):  # noqa: F811
    world = seven_percent_world(private_export)
    monkeypatch.setattr(shared_compare, 'MAX_NEAR_DUP_FRACTION', .08)
    assert compare(world)[0]['status'] == 'scored'


@pytest.mark.parametrize('value', [0, -.1, 1.5, float('nan'), float('inf'), True, '0.05', None.__class__])
def test_near_dup_limit_is_validated(value):
    with pytest.raises(ValueError, match='^InvalidEvaluationConfig$'):
        shared_compare.check_near_dup_limit(value)
    assert shared_compare.check_near_dup_limit(1) == 1.0


def test_cli_wires_near_dup_limit_and_validates(monkeypatch, capsys):
    seen = {}

    class Private:
        def startup(self):
            pass

    monkeypatch.setattr(cli, 'PrivateRoot', Private)
    monkeypatch.setattr(train, 'shared_compare', lambda p, r, b, c, **o: seen.update(o, classes=c) or dict(status='scored'))
    base = ['shared-compare', '--run', 'a', '--baseline', 'b']
    assert cli.main(base) == 0 and seen == dict(classes=None)  # default: nothing extra is passed
    assert cli.main(base + ['--near-dup-limit', '.08', '--val-from', 'exp', '--val-from-classes', 'a,b',
                            '--class-floor']) == 0
    assert seen == dict(classes=None, near_dup_limit=.08, val_from='exp', val_from_classes=['a', 'b'],
                        class_floor=True)
    assert cli.main(base + ['--val-from', 'exp']) == 1  # classes are required with --val-from
    assert cli.main(base + ['--val-from-classes', 'a']) == 1
    assert cli.main(base + ['--near-dup-limit', '2']) == 1
    with pytest.raises(SystemExit):
        cli.main(base + ['--near-dup-limit', 'x'])
    capsys.readouterr()


# -- era9 C3: --val-from ------------------------------------------------------------------------

@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    return tmp_path / 'home'


class ValFrom:
    """A 'new' run (6 classes) and 'old' run (5) plus an era9-style val export with public and owner frames."""

    def __init__(self, private, home, public=60, owner=5):
        self.private = private
        self.world = World(private)
        cats = self.world.cats_new
        folder = home / 'renoda' / 'data' / 'public' / 'images'
        folder.mkdir(parents=True, exist_ok=True)
        self.paths = []
        for i in range(public + owner):  # public frames live under the (HOME-relative) public root
            if i < public:
                pixels = np.random.default_rng(300 + i).integers(0, 255, (SIZE, SIZE, 3), dtype=np.uint8)
                assert cv2.imwrite(str(folder / f'vf{i}.jpg'), pixels)
                self.paths.append(str(folder / f'vf{i}.jpg'))
            else:
                self.paths.append(image_file(private, f'vf{i}', 300 + i))
        images = [record(p, 700 + i, cats) for i, p in enumerate(self.paths)]
        for i, image in enumerate(images):
            image['source'] = 'owner' if i >= public else 'openimages'
        # public image 3 carries no class of the first 5 at all (only class 6): not eligible; owner frames always are
        images[3]['exhaustive_category_ids'] = [6]
        annotations = [dict(id=i * 3 + k + 1, image_id=im['id'], category_id=c, bbox=[4, 4, 8, 8])
                       for i, im in enumerate(images) for k, c in enumerate((1, 2)) if i != 3]
        self.val = dict(categories=cats, images=images, annotations=annotations)

    def build(self):
        w = self.world
        w.build()
        folder = self.private.mkdir('exports', 'export-vf')
        self.private.write_json(folder / 'val.json', self.val)
        return self


def compare_vf(vf, predictor=None, **options):
    options.setdefault('val_from_classes', ['c0', 'c1'])
    return compare(vf.world, predictor, val_from='export-vf', **options)


def test_val_from_scores_eligible_and_owner_images_on_one_renumbered_payload(private_export, home):  # noqa: F811
    vf = ValFrom(private_export, home).build()
    result, predictor = compare_vf(vf, min_images=10)
    assert result['status'] == 'scored' and result['classes'] == 5
    assert result['images'] == dict(val_from=65, eligible=64, owner=5, near_dup_dropped=0, near_dup_run_train=0,
                                    near_dup_baseline_train=0, scored=64, no_eligible_class=0)
    new_call, old_call = predictor.calls
    assert new_call['payload'] is old_call['payload']
    assert [im['id'] for im in new_call['payload']['images']] == list(range(1, 65))
    assert new_call['annotation'] == old_call['annotation']  # both models read the val-from export
    assert vf.paths[3] not in [im['file_name'] for im in new_call['payload']['images']]
    assert all(r['insufficient'] is (r['boxes'] < 20) and 'delta' in r for r in result['per_class'])
    assert result['per_class'][0]['delta'] == result['per_class'][0]['ap50_run'] - result['per_class'][0]['ap50_baseline']
    # Owner domain: the owner frames only, per class.
    assert result['owner']['images'] == 5
    assert result['owner']['per_class'][0]['boxes'] == 5 and result['owner']['per_class'][0]['insufficient']
    assert 'delta_ci95' not in result['owner']
    json.dumps(result, allow_nan=False)
    assert private_export.read_json('runs', 'new', 'shared-old-valfrom.json') == result
    assert not private_export.path('runs', 'new', 'shared-old.json').exists()


@pytest.mark.parametrize('side', ['new', 'old'])
def test_val_from_leaked_key_in_either_train_is_refused(private_export, home, side):  # noqa: F811
    vf = ValFrom(private_export, home)
    target = vf.world.train_new if side == 'new' else vf.world.train_old
    target['images'][0]['file_name'] = vf.paths[10]
    target['images'][0]['source'] = 'openimages'
    vf.build()
    with pytest.raises(ValueError, match='^SharedValLeak$'):
        compare_vf(vf, min_images=10)


@pytest.mark.parametrize('side,field', [('new', 'near_dup_run_train'), ('old', 'near_dup_baseline_train')])
def test_val_from_near_duplicates_are_dropped_and_counted_per_side(private_export, home, side, field):  # noqa: F811
    vf = ValFrom(private_export, home)
    copy_path = private_export.path('vfdup.jpg')
    shutil.copy(vf.paths[7], copy_path)
    target = vf.world.train_new if side == 'new' else vf.world.train_old
    target['images'].append(record(str(copy_path), 995, vf.world.cats_new if side == 'new' else vf.world.cats_old))
    vf.build()
    result, predictor = compare_vf(vf, min_images=10)
    assert result['images'][field] == 1 and result['images']['near_dup_dropped'] == 1
    assert result['images']['scored'] == 63
    assert vf.paths[7] not in [im['file_name'] for im in predictor.calls[0]['payload']['images']]


def test_val_from_respects_the_near_dup_limit(private_export, home):  # noqa: F811
    vf = ValFrom(private_export, home)
    for index in range(10):  # 10 of 64 eligible is over .05
        copy_path = private_export.path(f'vfd{index}.jpg')
        shutil.copy(vf.paths[10 + index], copy_path)
        vf.world.train_old['images'].append(record(str(copy_path), 900 + index, vf.world.cats_old))
    vf.build()
    result, predictor = compare_vf(vf, min_images=10)
    assert result['status'] == 'stopped' and predictor.calls == []
    assert compare_vf(vf, min_images=10, near_dup_limit=.2)[0]['status'] == 'scored'


def test_val_from_class_contract_and_size_checks(private_export, home):  # noqa: F811
    vf = ValFrom(private_export, home)
    vf.val['categories'] = copy.deepcopy(vf.val['categories'])
    vf.val['categories'][1]['name'] = 'other'
    vf.build()
    with pytest.raises(ValueError, match='^SharedClassPrefixMismatch$'):
        compare_vf(vf, min_images=10)
    with pytest.raises(ValueError, match='^SharedSetTooSmall$'):
        compare_vf(ValFrom(private_export, home).build(), min_images=100)


# -- era9 C3: per-class AP50 floor --------------------------------------------------------------

def test_class_floor_function_boundaries():
    rows = [dict(category_id=1, boxes=50, ap50_run=.5, ap50_baseline=.61),   # drop .11 with 50 boxes: breach
            dict(category_id=2, boxes=49, ap50_run=.0, ap50_baseline=.9),    # too few boxes
            dict(category_id=3, boxes=80, ap50_run=.5, ap50_baseline=.6),    # exactly .10: not a breach
            dict(category_id=4, boxes=80, ap50_run=None, ap50_baseline=None),
            dict(category_id=5, boxes=80, ap50_run=.7, ap50_baseline=.1)]
    floor = shared_compare.class_floor(rows)
    assert [b['category_id'] for b in floor['breaches']] == [1]
    assert (floor['min_boxes'], floor['max_drop']) == (50, .10)


def test_class_floor_is_opt_in_and_reported(private_export):  # noqa: F811
    world = World(private_export).build()
    assert 'class_floor' not in compare(world)[0] and 'delta' not in compare(world)[0]['per_class'][0]
    # new hits every box, old every other image: old AP50 below new, no drop of the run vs baseline
    result, _ = compare(world, class_floor=True)
    assert result['class_floor']['breaches'] == [] and 'delta' in result['per_class'][0]
    # Run misses every box while the baseline hits them all: both classes with 60 boxes breach.
    class RunMisses(Predictor):
        def __call__(self, private, model, annotation, **kwargs):
            self.calls.append(None)
            payload = kwargs['payload']
            hit = len(self.calls) == 2  # run (first call) misses, baseline hits
            prepared = {im['id']: [(.9 if hit else .1, c['id'], (4., 4., 12., 12.) if hit else (9., 9., 15., 15.))
                                   for c in payload['categories'][:2]] for im in payload['images']}
            return payload, {score: prepared for score in SCORE_DEFINITIONS}, 0, [], len(payload['images'])

    result, _ = compare(world, RunMisses(), class_floor=True)
    assert [b['category_id'] for b in result['class_floor']['breaches']] == [1, 2]


def test_val_from_needs_known_target_classes(private_export, home):  # noqa: F811
    vf = ValFrom(private_export, home).build()
    for bad in ([], ['nope'], ['c0', 'c5']):  # empty, unknown, outside the first 5 classes
        with pytest.raises(ValueError, match='^(InvalidEvaluationConfig|UnknownTargetClass)$'):
            compare_vf(vf, min_images=10, val_from_classes=bad)
    with pytest.raises(ValueError, match='^InvalidEvaluationConfig$'):
        compare(vf.world, val_from_classes=['c0'])  # classes without --val-from


def test_val_from_excludes_a_public_image_with_only_non_target_classes(private_export, home):  # noqa: F811
    vf = ValFrom(private_export, home)
    image = vf.val['images'][5]
    image['exhaustive_category_ids'] = [3]  # class c2 only
    vf.val['annotations'] = [a for a in vf.val['annotations'] if a['image_id'] != image['id']]
    vf.val['annotations'].append(dict(id=9999, image_id=image['id'], category_id=3, bbox=[4, 4, 8, 8]))
    vf.build()
    result, predictor = compare_vf(vf, min_images=10)
    assert result['images']['eligible'] == 63
    assert vf.paths[5] not in [im['file_name'] for im in predictor.calls[0]['payload']['images']]
    wide, _ = compare_vf(vf, min_images=10, val_from_classes=['c0', 'c2'])
    assert wide['images']['eligible'] == 64  # naming c2 brings it back


def test_val_from_has_no_absolute_image_floor_by_default(private_export, home):  # noqa: F811
    ValFrom(private_export, home).build()
    result = train.shared_compare(private_export, 'new', 'old', None, device='cpu', experiment_factory=factory,
                                  predictor=Predictor(), draws=20, val_from='export-vf', val_from_classes=['c0'])
    assert result['status'] == 'scored'  # 64 images, far below the 1000 floor of the intersection mode
    with pytest.raises(ValueError, match='^SharedSetTooSmall$'):
        train.shared_compare(private_export, 'new', 'old', None, device='cpu', experiment_factory=factory,
                             predictor=Predictor(), draws=20)  # the default mode keeps its floor
