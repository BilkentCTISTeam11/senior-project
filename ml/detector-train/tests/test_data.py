"""Synthetic-only data/geometry tests; no private images, IO or networks."""

import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import pytest
import torch
from PIL import Image
from renoda_data.privacy import PrivacyError

from renoda_train.data import (
    ExportDataset,
    RepeatFactorSampler,
    collate,
    dynamic_rescale_batch,
    letterbox,
    mosaic_samples,
    train_transform,
)


class SyntheticRoot:
    def __init__(self, root):
        self.root = root.resolve()

    def path(self, path):
        candidate = Path(path)
        if not candidate.is_absolute():
            candidate = self.root / candidate
        if not candidate.resolve().is_relative_to(self.root):
            raise PrivacyError('OutsideRoot')
        if any(p.is_symlink() for p in (candidate, *candidate.parents)):
            raise PrivacyError('SymlinkPath')
        return candidate.resolve()


def sample(*, targets=None, zones=None, ignores=None, shape=(10, 20), image_id=1):
    image = np.zeros((*shape, 3), dtype=np.uint8)
    image[:, :, :] = (10, 30, 70)
    return dict(image=image, image_id=image_id,
                targets=np.asarray(targets or [], dtype=np.float32).reshape(-1, 5),
                zones=np.asarray(zones if zones is not None else [[0, 0, shape[1], shape[0], 1, 0]],
                                 dtype=np.float32).reshape(-1, 6),
                ignores=np.asarray(ignores or [], dtype=np.float32).reshape(-1, 5))


def make_export(tmp_path, *, exif=False):
    private = SyntheticRoot(tmp_path)
    folder = tmp_path / 'exports' / 'synthetic'
    folder.mkdir(parents=True)
    path = tmp_path / 'owner.jpg'
    if exif:
        image = Image.new('RGB', (20, 10), (70, 30, 10))
        tags = image.getexif()
        tags[274] = 6
        image.save(path, exif=tags)
    else:
        assert cv2.imwrite(str(path), sample()['image'])
    payload = dict(categories=[dict(id=7, name='one'), dict(id=3, name='two')],
                   images=[dict(id=17, file_name=str(path), width=20, height=10, source='owner',
                                exhaustive_category_ids=[3],
                                ignore_regions=[dict(bbox=[1, 2, 4, 6], category_id=7),
                                                dict(bbox=[0, 0, 1, 1], category_id=None)])],
                   annotations=[dict(id=1, image_id=17, category_id=3, bbox=[2, 3, 6, 4])])
    annotation = folder / 'train.json'
    annotation.write_text(json.dumps(payload))
    return private, annotation, payload


def test_loading_class_order_masks_bgr_and_raw_eval(tmp_path):
    private, annotation, _ = make_export(tmp_path)
    dataset = ExportDataset(private, annotation, training=False)
    raw = dataset[0]
    assert raw['image'].shape == (10, 20, 3)
    assert raw['image'].dtype == np.uint8
    np.testing.assert_allclose(raw['image'][0, 0], [10, 30, 70], atol=2)
    np.testing.assert_equal(raw['targets'], [[1, 2, 3, 8, 7]])
    np.testing.assert_equal(raw['zones'], [[0, 0, 20, 10, 0, 1]])
    np.testing.assert_equal(raw['ignores'], [[1, 2, 4, 6, 0], [0, 0, 1, 1, -1]])
    assert raw['image_id'] == 17
    assert dataset.category_map == {7: 0, 3: 1}


def test_exif_is_ignored_and_shape_assertion(tmp_path):
    private, annotation, payload = make_export(tmp_path, exif=True)
    assert ExportDataset(private, annotation, training=False)[0]['image'].shape == (10, 20, 3)
    payload['images'][0]['height'] = 20
    annotation.write_text(json.dumps(payload))
    with pytest.raises(ValueError, match='DecodedImageShapeMismatch'):
        ExportDataset(private, annotation, training=False)[0]


def test_dataset_train_reproducible_and_no_fixed_cap(tmp_path):
    private, annotation, payload = make_export(tmp_path)
    payload['annotations'] *= 101
    annotation.write_text(json.dumps(payload))
    dataset = ExportDataset(private, annotation, input_size=(32, 64), seed=83)
    first, second = dataset[0], dataset[0]
    assert first['image'].shape == (3, 32, 64)
    assert first['image'].dtype == np.float32
    assert len(first['targets']) == 101
    np.testing.assert_equal(first['image'], second['image'])
    dataset.set_epoch(2)
    assert not np.array_equal(first['image'], dataset[0]['image'])


def test_eval_paths_refused_before_decode(tmp_path, monkeypatch):
    private, annotation, _ = make_export(tmp_path)
    evaluation = tmp_path / 'eval' / 'synthetic'
    evaluation.mkdir(parents=True)
    path = evaluation / 'test.json'
    path.write_bytes(annotation.read_bytes())
    monkeypatch.setattr(cv2, 'imread', lambda *a, **k: pytest.fail('eval pixels opened'))
    for training, allowed in ((True, True), (True, False), (False, False)):
        with pytest.raises(PrivacyError, match='EvaluationForbidden'):
            ExportDataset(private, path, training=training, allow_eval=allowed)
    # Evaluation opt-in validates metadata only; no source pixels are opened here.
    assert len(ExportDataset(private, path, training=False, allow_eval=True)) == 1


def test_owner_eval_image_path_refused_before_decode(tmp_path, monkeypatch):
    private, annotation, payload = make_export(tmp_path)
    hidden = tmp_path / 'eval'
    hidden.mkdir()
    path = hidden / 'synthetic.jpg'
    path.write_bytes((tmp_path / 'owner.jpg').read_bytes())
    payload['images'][0]['file_name'] = str(path)
    annotation.write_text(json.dumps(payload))
    monkeypatch.setattr(cv2, 'imread', lambda *a, **k: pytest.fail('eval pixels opened'))
    with pytest.raises(PrivacyError, match='EvaluationForbidden'):
        ExportDataset(private, annotation)


@pytest.mark.parametrize('kind', ['relative', 'outside', 'symlink'])
def test_owner_path_guards(tmp_path, kind):
    private, annotation, payload = make_export(tmp_path)
    path = tmp_path / 'owner.jpg'
    if kind == 'relative':
        value = 'owner.jpg'
    elif kind == 'outside':
        value = str(tmp_path.parent / 'no-access.jpg')
    else:
        link = tmp_path / 'link.jpg'
        link.symlink_to(path)
        value = str(link)
    payload['images'][0]['file_name'] = value
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError):
        ExportDataset(private, annotation)


def test_public_guards(tmp_path):
    private, annotation, payload = make_export(tmp_path)
    public = tmp_path / 'public-images'
    public.mkdir()
    path = public / 'generated.jpg'
    assert cv2.imwrite(str(path), sample()['image'])
    payload['images'][0].update(source='openimages', file_name=str(path))
    annotation.write_text(json.dumps(payload))
    dataset = ExportDataset(private, annotation, training=False, public_root=public)
    assert dataset[0]['image'].shape == (10, 20, 3)
    with pytest.raises(PrivacyError, match='OutsidePublicRoot'):
        ExportDataset(private, annotation, public_root=public / 'elsewhere')
    link = public / 'linked.jpg'
    link.symlink_to(path)
    payload['images'][0]['file_name'] = str(link)
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='SymlinkPath'):
        ExportDataset(private, annotation, public_root=public)


def test_letterbox_padding_has_no_zone_and_preserves_bgr():
    raw = sample(targets=[[1, 2, 3, 8, 7]], ignores=[[2, 3, 8, 7, -1]])
    result = letterbox(raw, (40, 40))
    np.testing.assert_equal(result['targets'], [[1, 4, 6, 16, 14]])
    np.testing.assert_equal(result['zones'], [[0, 0, 40, 20, 1, 0]])
    np.testing.assert_equal(result['ignores'], [[4, 6, 16, 14, -1]])
    np.testing.assert_equal(result['image'][:, 20:, :], 114)
    np.testing.assert_equal(result['image'][:, 0, 0], [10, 30, 70])
    np.testing.assert_equal(raw['targets'], [[1, 2, 3, 8, 7]])


def test_flip_tracks_every_geometry_including_empty_targets():
    raw = sample(targets=[[1, 2, 3, 8, 7]], zones=[[2, 0, 8, 10, 0, 1]],
                 ignores=[[1, 2, 6, 8, -1]])
    result = train_transform(raw, (10, 20), flip_probability=1, hsv=False)
    np.testing.assert_equal(result['targets'], [[1, 12, 3, 18, 7]])
    np.testing.assert_equal(result['zones'], [[12, 0, 18, 10, 0, 1]])
    np.testing.assert_equal(result['ignores'], [[14, 2, 19, 8, -1]])
    raw['targets'] = np.zeros((0, 5), dtype=np.float32)
    empty = train_transform(raw, (10, 20), flip_probability=1, hsv=False)
    np.testing.assert_equal(empty['ignores'], result['ignores'])
    np.testing.assert_equal(empty['zones'], result['zones'])


def test_empty_sample_hsv_branch():
    raw = sample()
    result = train_transform(raw, (10, 20), flip_probability=0, rng=np.random.default_rng(9))
    assert not np.array_equal(result['image'], raw['image'].transpose(2, 0, 1))
    assert result['targets'].shape == (0, 5)


def test_tiny_and_capped_boxes_become_class_specific_ignores():
    raw = sample(targets=[[0, 1, 1, 3, 8], [1, 5, 1, 9, 8], [0, 11, 1, 18, 8]])
    result = train_transform(raw, (10, 20), flip_probability=0, hsv=False, max_labels=1)
    np.testing.assert_equal(result['targets'], [[1, 5, 1, 9, 8]])
    np.testing.assert_equal(result['ignores'], [[1, 1, 3, 8, 0], [11, 1, 18, 8, 0]])


class FixedRng:
    """Centre at (5,5), tile scaling 1 for predictable clipping."""

    def uniform(self, low, high):
        return .5 if low == .25 else 1.0


def test_mosaic_tile_clips_low_visibility_and_keeps_zones():
    tiles = [sample(shape=(10, 10), image_id=i,
                    targets=[[0, 0, 0, 10, 10], [1, 0, 0, 9, 9]],
                    ignores=[[0, 0, 10, 10, -1]]) for i in range(4)]
    result = mosaic_samples(tiles, (10, 10), rng=FixedRng())
    assert result['image_ids'] == [0, 1, 2, 3]
    np.testing.assert_equal(result['zones'][:, :4],
                            [[0, 0, 5, 5], [5, 0, 10, 5], [0, 5, 5, 10], [5, 5, 10, 10]])
    # Top-left 9x9 box is only 16/81 visible, so becomes an ignore.
    assert len(result['targets']) == 5
    assert len(result['ignores']) == 7
    np.testing.assert_equal(result['ignores'][1], [0, 0, 4, 4, 1])
    for rows, start in ((result['targets'], 1), (result['ignores'], 0)):
        for box in rows[:, start:start + 4]:
            assert any(np.all(box[:2] >= zone[:2]) and np.all(box[2:] <= zone[2:4])
                       for zone in result['zones'])


def test_mosaic_keeps_each_tiles_zone_bits_separate():
    """A Commons TRAIN tile (3-class scope) next to full-scope tiles never widens or narrows a neighbour's scope."""
    scopes = [[1, 0], [0, 1], [1, 1], [0, 0]]
    tiles = [sample(shape=(10, 10), image_id=i, zones=[[0, 0, 10, 10, *bits]]) for i, bits in enumerate(scopes)]
    result = mosaic_samples(tiles, (10, 10), rng=FixedRng())
    assert result['image_ids'] == [0, 1, 2, 3]
    np.testing.assert_equal(result['zones'][:, 4:], scopes)
    np.testing.assert_equal(result['zones'][:, :4],
                            [[0, 0, 5, 5], [5, 0, 10, 5], [0, 5, 5, 10], [5, 5, 10, 10]])


def test_mosaic_padding_and_empty_sources_are_safe():
    tiles = [sample(shape=(1, 20), image_id=i) for i in range(4)]
    result = mosaic_samples(tiles, (20, 20), rng=FixedRng())
    assert len(result['targets']) == len(result['ignores']) == 0
    zones_area = np.sum((result['zones'][:, 2] - result['zones'][:, 0]) *
                        (result['zones'][:, 3] - result['zones'][:, 1]))
    assert zones_area < 400
    final = train_transform(result, (20, 20), flip_probability=1, hsv=False)
    assert final['image'].shape == (3, 20, 20)
    assert sum(np.prod(z[2:4] - z[:2]) for z in final['zones']) == zones_area


def test_collate_dynamic_padding_no_cap_and_multiscale():
    first = sample(targets=[[1, 2, 3, 8, 7]] * 103,
                   ignores=[[1, 2, 3, 4, -1]] * 267)
    second = sample(image_id=2)
    batch = collate([letterbox(first, (20, 40)), letterbox(second, (20, 40))])
    assert batch['targets'].shape == (2, 103, 5)
    assert batch['ignores'].shape == (2, 267, 5)
    assert batch['zones'].shape == (2, 1, 6)
    assert batch['target_counts'].tolist() == [103, 0]
    assert batch['ignore_counts'].tolist() == [267, 0]
    assert batch['image_ids'] == [1, 2]
    scaled = dynamic_rescale_batch(batch, (40, 120))
    assert scaled['images'].shape == (2, 3, 40, 120)
    torch.testing.assert_close(scaled['targets'][0, 0], torch.tensor([1., 12, 12, 48, 28]))
    torch.testing.assert_close(scaled['zones'][0, 0], torch.tensor([0., 0, 120, 40, 1, 0]))
    torch.testing.assert_close(scaled['ignores'][0, 0], torch.tensor([6., 8, 18, 16, -1]))
    assert all(scaled[n].dtype == torch.float32 for n in ('targets', 'zones', 'ignores'))
    torch.testing.assert_close(batch['targets'][0, 0], torch.tensor([1., 4, 6, 16, 14]))


@pytest.mark.parametrize('num_classes', [48, 58, 61])
def test_all_exhaustive_columns_survive_float32_collation(num_classes):
    raw = sample()
    raw['zones'] = np.asarray([[0, 0, 20, 10, *[i % 2 for i in range(num_classes)]]], dtype=np.float32)
    batch = collate([letterbox(raw, (10, 20))])
    assert batch['zones'].shape == (1, 1, 4 + num_classes)
    assert batch['zones'][0, 0, 4:].tolist() == [i % 2 for i in range(num_classes)]


def test_sampler_image_frequency_deterministic_and_epoch_seed(tmp_path):
    private, annotation, payload = make_export(tmp_path)
    image = payload['images'][0]
    payload['images'] = [dict(image, id=i) for i in range(20)]
    payload['annotations'] = [dict(id=i, image_id=i, category_id=7 if i else 3,
                                   bbox=[2, 3, 6, 4]) for i in range(20)]
    annotation.write_text(json.dumps(payload))
    dataset = ExportDataset(private, annotation)
    sampler = RepeatFactorSampler(dataset, threshold=.2, seed=10)
    assert sampler.repeat_factors[0] == 2
    assert sampler.repeat_factors[1] == 1
    first = list(sampler)
    assert first.count(0) == 2
    assert first == list(sampler)
    assert len(sampler) == 21
    sampler.set_epoch(1)
    assert list(sampler) != first
    assert sampler.stats['sampled_images'] == 21


@pytest.mark.parametrize('kind', ['categories', 'exhaustive', 'annotation', 'ignore'])
def test_invalid_categories_fail_closed(tmp_path, kind):
    private, annotation, payload = make_export(tmp_path)
    if kind == 'categories':
        payload['categories'] *= 2
    elif kind == 'exhaustive':
        payload['images'][0]['exhaustive_category_ids'] = [900]
    elif kind == 'annotation':
        payload['annotations'][0]['category_id'] = 900
    else:
        payload['images'][0]['ignore_regions'][0]['category_id'] = 900
    annotation.write_text(json.dumps(payload))
    with pytest.raises(ValueError, match='InvalidCategories|UnknownCategory'):
        ExportDataset(private, annotation)[0]


@pytest.mark.parametrize('num_classes', [48, 58, 61])
def test_loading_last_class_preserves_order_and_exhaustive_bit(tmp_path, num_classes):
    private, annotation, payload = make_export(tmp_path)
    payload['categories'] = [dict(id=index + 1, name=f'class_{index}')
                             for index in range(num_classes)]
    payload['annotations'][0]['category_id'] = num_classes
    payload['images'][0]['exhaustive_category_ids'] = [num_classes]
    payload['images'][0]['ignore_regions'] = []
    annotation.write_text(json.dumps(payload))
    dataset = ExportDataset(private, annotation, training=False)
    raw = dataset[0]
    assert dataset.num_classes == num_classes
    assert raw['targets'][0, 0] == num_classes - 1
    assert raw['zones'].shape == (1, 4 + num_classes)
    assert raw['zones'][0, 4:].tolist() == [0] * (num_classes - 1) + [1]


def make_commons(tmp_path, *, name='holdout', image_dir='images'):
    private = SyntheticRoot(tmp_path)
    folder = tmp_path / 'eval' / name
    (folder / image_dir).mkdir(parents=True)
    path = folder / image_dir / 'c0001.jpg'
    assert cv2.imwrite(str(path), sample()['image'])
    payload = dict(categories=[dict(id=i + 1, name=f'class_{i + 1}') for i in range(88)],
                   images=[dict(id=1, file_name=str(path), width=20, height=10, source='commons',
                                exhaustive_category_ids=[86, 87, 88], ignore_regions=[])],
                   annotations=[dict(id=1, image_id=1, category_id=86, bbox=[2, 3, 6, 4])])
    annotation = folder / 'val.json'
    annotation.write_text(json.dumps(payload))
    return private, annotation, payload


def test_commons_images_load_only_for_evaluation_under_their_eval_folder(tmp_path):
    private, annotation, payload = make_commons(tmp_path)
    dataset = ExportDataset(private, annotation, training=False, allow_eval=True)
    raw = dataset[0]
    assert raw['image'].shape == (10, 20, 3)
    np.testing.assert_equal(raw['targets'], [[85, 2, 3, 8, 7]])
    for training, allowed in ((True, True), (True, False), (False, False)):
        with pytest.raises(PrivacyError, match='EvaluationForbidden'):
            ExportDataset(private, annotation, training=training, allow_eval=allowed)
    # The same file list under exports/ is never accepted, even for evaluation.
    exports = tmp_path / 'exports' / 'holdout'
    exports.mkdir(parents=True)
    (exports / 'val.json').write_text(json.dumps(payload))
    for training in (True, False):
        with pytest.raises(PrivacyError, match='EvaluationForbidden'):
            ExportDataset(private, exports / 'val.json', training=training, allow_eval=True)


@pytest.mark.parametrize('place', ['sibling', 'elsewhere', 'missing'])
def test_commons_file_must_be_in_the_holdout_images_folder(tmp_path, place):
    private, annotation, payload = make_commons(tmp_path)
    path = tmp_path / 'eval' / 'holdout' / 'images' / 'c0001.jpg'
    if place == 'sibling':
        other = tmp_path / 'eval' / 'other' / 'images'
        other.mkdir(parents=True)
        (other / 'c0001.jpg').write_bytes(path.read_bytes())
        value = str(other / 'c0001.jpg')
    elif place == 'elsewhere':
        (tmp_path / 'eval' / 'holdout' / 'c0001.jpg').write_bytes(path.read_bytes())
        value = str(tmp_path / 'eval' / 'holdout' / 'c0001.jpg')
    else:
        value = str(tmp_path / 'eval' / 'holdout' / 'images' / 'absent.jpg')
    payload['images'][0]['file_name'] = value
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='CommonsImageOutsideHoldout'):
        ExportDataset(private, annotation, training=False, allow_eval=True)
    payload['images'][0]['file_name'] = 'images/c0001.jpg'
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='AbsoluteImageRequired'):
        ExportDataset(private, annotation, training=False, allow_eval=True)


# ---- Commons TRAIN source (DETECTOR-ERA8B-SPEC B2): training only, exports/<x>/train.json, public-labelled/<name>/images

def make_commons_train(tmp_path, *, name='labelled', declare=True, file_name='train.json'):
    private = SyntheticRoot(tmp_path)
    images = tmp_path / 'public-labelled' / name / 'images'
    images.mkdir(parents=True)
    path = images / 't0001.jpg'
    assert cv2.imwrite(str(path), sample()['image'])
    folder = tmp_path / 'exports' / 'era8b'
    folder.mkdir(parents=True)
    labels = tmp_path / 'public-labelled' / name / 'labels.json'
    labels.write_text('{"frames":{}}')
    if declare:
        sha = hashlib.sha256(labels.read_bytes()).hexdigest()
        (folder / 'export.json').write_text(json.dumps(dict(commons_train=dict(name=name, labels_sha256=sha))))
    payload = dict(categories=[dict(id=i + 1, name=f'class_{i + 1}') for i in range(88)],
                   images=[dict(id=1, file_name=str(path), width=20, height=10, source='commons-train',
                                exhaustive_category_ids=[86, 87, 88], ignore_regions=[])],
                   annotations=[dict(id=1, image_id=1, category_id=86, bbox=[2, 3, 6, 4])])
    annotation = folder / file_name
    annotation.write_text(json.dumps(payload))
    return private, annotation, payload


def test_commons_train_loads_for_training_with_a_three_class_scope(tmp_path):
    private, annotation, _ = make_commons_train(tmp_path)
    dataset = ExportDataset(private, annotation, training=True)
    raw = dataset.raw(0)
    np.testing.assert_equal(raw['targets'], [[85, 2, 3, 8, 7]])
    np.testing.assert_equal(raw['zones'][0, 4:], [0.0] * 85 + [1.0] * 3)


def test_commons_train_is_refused_when_not_training_or_not_train_json(tmp_path):
    private, annotation, payload = make_commons_train(tmp_path)
    for allow_eval in (False, True):
        with pytest.raises(PrivacyError, match='CommonsTrainForbidden'):
            ExportDataset(private, annotation, training=False, allow_eval=allow_eval)
    # val.json is refused even with training=True
    val = annotation.parent / 'val.json'
    val.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='CommonsTrainForbidden'):
        ExportDataset(private, val, training=True)
    # a different file name under exports/ too
    other = annotation.parent / 'train-copy.json'
    other.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='CommonsTrainForbidden'):
        ExportDataset(private, other, training=True)


def test_commons_train_is_refused_under_eval(tmp_path):
    private, annotation, payload = make_commons_train(tmp_path)
    folder = tmp_path / 'eval' / 'x'
    folder.mkdir(parents=True)
    (folder / 'val.json').write_text(json.dumps(payload))
    for training, allowed in ((True, True), (True, False), (False, True), (False, False)):
        with pytest.raises(PrivacyError):
            ExportDataset(private, folder / 'val.json', training=training, allow_eval=allowed)


@pytest.mark.parametrize('declare', ['missing-export-json', 'no-name', 'bad-name', 'other-name', 'no-sha', 'wrong-sha',
                                     'wrong-train-sha'])
def test_commons_train_needs_the_export_to_declare_the_same_set(tmp_path, declare):
    private, annotation, _ = make_commons_train(tmp_path)
    export = annotation.parent / 'export.json'
    if declare == 'missing-export-json':
        export.unlink()
    elif declare == 'no-name':
        export.write_text(json.dumps(dict(commons_train={})))
    elif declare == 'bad-name':
        export.write_text(json.dumps(dict(commons_train=dict(name='../labelled'))))
    elif declare == 'no-sha':
        export.write_text(json.dumps(dict(commons_train=dict(name='labelled'))))
    elif declare == 'wrong-sha':
        export.write_text(json.dumps(dict(commons_train=dict(name='labelled', labels_sha256='0' * 64))))
    elif declare == 'wrong-train-sha':
        value = json.loads(export.read_text())
        value['train_sha256'] = '0' * 64
        export.write_text(json.dumps(value))
    else:
        export.write_text(json.dumps(dict(commons_train=dict(name='another'))))
    with pytest.raises(PrivacyError, match='CommonsTrain'):
        ExportDataset(private, annotation, training=True)


def test_commons_train_declaration_is_read_once_and_train_sha_is_checked(tmp_path, monkeypatch):
    private, annotation, _ = make_commons_train(tmp_path)
    export = annotation.parent / 'export.json'
    value = json.loads(export.read_text())
    value['train_sha256'] = hashlib.sha256(annotation.read_bytes()).hexdigest()
    export.write_text(json.dumps(value))
    dataset = ExportDataset(private, annotation, training=True)
    export.unlink()  # the per-sample path never re-reads export.json
    assert dataset.raw(0)['image'].shape == (10, 20, 3)


@pytest.mark.parametrize('place', ['sibling-set', 'not-images', 'eval', 'missing'])
def test_commons_train_file_must_be_in_the_declared_images_folder(tmp_path, place):
    private, annotation, payload = make_commons_train(tmp_path)
    path = tmp_path / 'public-labelled' / 'labelled' / 'images' / 't0001.jpg'
    if place == 'sibling-set':
        folder = tmp_path / 'public-labelled' / 'another' / 'images'
    elif place == 'not-images':
        folder = tmp_path / 'public-labelled' / 'labelled'
    elif place == 'eval':
        folder = tmp_path / 'eval' / 'holdout' / 'images'
    else:
        folder = None
    if folder:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 't0001.jpg').write_bytes(path.read_bytes())
        payload['images'][0]['file_name'] = str(folder / 't0001.jpg')
    else:
        payload['images'][0]['file_name'] = str(path.parent / 'absent.jpg')
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='CommonsTrainImageOutsideLabelled'):
        ExportDataset(private, annotation, training=True)


def test_commons_source_in_a_train_json_is_still_refused(tmp_path):
    private, annotation, payload = make_commons_train(tmp_path)
    payload['images'][0]['source'] = 'commons'
    annotation.write_text(json.dumps(payload))
    with pytest.raises(PrivacyError, match='EvaluationForbidden'):
        ExportDataset(private, annotation, training=True)
