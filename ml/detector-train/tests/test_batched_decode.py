"""Synthetic-only regressions for bounded, multi-label tensor evaluation."""

import tempfile

import numpy as np
import pytest
import torch
import torchvision.ops
from renoda_data.privacy import PrivateRoot, real_temp_base

from renoda_train import data, evaluate


def metadata(count=2, width=100, height=100):
    return [dict(id=i + 1, width=width, height=height) for i in range(count)]


def old_small_decode(raw, images, scales, categories, definition):
    """The previous small-case oracle, deliberately only used on tiny tensors."""
    predictions = []
    for image, rows, (sx, sy) in zip(images, raw.tolist(), scales, strict=True):
        for cx, cy, width, height, obj, *scores in rows:
            x1, y1 = max(0, (cx - width / 2) / sx), max(0, (cy - height / 2) / sy)
            x2 = min(image['width'], (cx + width / 2) / sx)
            y2 = min(image['height'], (cy + height / 2) / sy)
            if x2 <= x1 or y2 <= y1:
                continue
            for category, score in zip(categories, scores, strict=True):
                predictions.append(dict(image_id=image['id'], category_id=category,
                    bbox=[x1, y1, x2 - x1, y2 - y1], objectness=obj, class_score=score))
    coco = dict(images=images, categories=[dict(id=c) for c in categories])
    return evaluate._prepare_predictions(coco, predictions, definition, .01, .65, 300)


def test_batched_decode_equals_old_small_case_both_scores_and_integer_inverse():
    images = metadata()
    images[0].update(width=13, height=7)
    scales = [(10 / 13, 5 / 7), (.5, .5)]
    raw = torch.tensor([
        [[5., 2.5, 10., 5., .9, .8, .7], [5., 2.5, 10., 5., .8, .6, .5],
         [80., 80., 1., 1., .9, .5, .4]],
        [[20., 20., 5., 5., .8, .6, .9], [1., 1., 4., 4., .9, .8, .2],
         [80., 80., 1., 1., .9, .5, .4]],
    ])
    decoded, invalid = evaluate._decode_batch(raw, images, scales, [2, 7])
    assert invalid == 0
    for definition in evaluate.SCORE_DEFINITIONS:
        expected = old_small_decode(raw, images, scales, [2, 7], definition)
        for image in images:
            actual = decoded[definition][image['id']]
            assert len(actual) == len(expected[image['id']])
            for a, e in zip(actual, expected[image['id']], strict=True):
                assert a[0] == pytest.approx(e[0])
                assert a[1] == e[1]
                assert a[2] == pytest.approx(e[2])
    assert decoded['cls'][1][0][2] == pytest.approx((0, 0, 13, 7))


def test_multilabel_nms_keeps_distinct_classes_and_images():
    raw = torch.tensor([[[10., 10., 8., 8., .9, .8, .7], [10., 10., 8., 8., .8, .6, .5]]]).repeat(2, 1, 1)
    decoded, invalid = evaluate._decode_batch(raw, metadata(), [(1, 1)] * 2, [1, 2])
    assert invalid == 0
    for result in decoded.values():
        assert set(result) == {1, 2}
        assert all([row[1] for row in rows] == [1, 2] for rows in result.values())


def test_nonfinite_rows_counted_once_and_masked_before_topk():
    raw = torch.tensor([[[10., 10., 8., 8., .9, .05], [20., 20., 4., 4., .9, .99],
                         [30., 30., 4., 4., .9, .99], [40., 40., 4., 4., .9, .99]]])
    raw[0, 1, 0] = float('nan')
    raw[0, 2, 4] = float('inf')
    raw[0, 3, 5] = -float('inf')
    decoded, invalid = evaluate._decode_batch(raw, metadata(1), [(1, 1)], [1], topk=1)
    assert invalid == 3  # Not once per score definition or nonfinite cell.
    for result in decoded.values():
        assert len(result[1]) == 1
        assert result[1][0][2] == (6., 6., 14., 14.)


def test_all_nonfinite_rows_and_empty_anchors_produce_no_detections():
    for raw, count in [(torch.full((2, 3, 7), float('nan')), 6), (torch.empty((2, 0, 7)), 0)]:
        decoded, invalid = evaluate._decode_batch(raw, metadata(), [(1, 1)] * 2, [1, 2])
        assert invalid == count
        assert decoded == {score: {1: [], 2: []} for score in evaluate.SCORE_DEFINITIONS}


def test_top1000_anchors_keep_all_qualifying_classes_but_only300_transfer_to_cpu(monkeypatch):
    anchors, classes = 1100, 3
    raw = torch.zeros((2, anchors, 5 + classes))
    raw[..., 0] = torch.arange(anchors) * 3 + 2
    raw[..., 1:4] = torch.tensor([2., 1., 1.])
    raw[..., 4] = .9
    raw[..., 5:] = torch.linspace(.1, .99, anchors)[None, :, None]
    counts, transfers = [], []
    real_nms, real_cpu = torchvision.ops.batched_nms, torch.Tensor.cpu

    def nms(boxes, scores, groups, threshold):
        counts.append(len(boxes))
        assert len(boxes) == 2 * 1000 * classes
        assert set(groups.unique().tolist()) == set(range(2 * classes))
        return real_nms(boxes, scores, groups, threshold)

    def cpu(tensor, *args, **kwargs):
        transfers.append(tuple(tensor.shape))
        assert tensor.shape[0] <= 300
        return real_cpu(tensor, *args, **kwargs)

    monkeypatch.setattr(torchvision.ops, 'batched_nms', nms)
    monkeypatch.setattr(torch.Tensor, 'cpu', cpu)
    decoded, invalid = evaluate._decode_batch(raw, metadata(width=4000), [(1, 1)] * 2, [1, 2, 3])
    assert invalid == 0
    assert counts == [6000, 6000]
    assert transfers == [(300, 6)] * 4
    for result in decoded.values():
        assert all(len(rows) == 300 for rows in result.values())
        # Highest-scoring anchor (last in raw order) survives the top-k/cap.
        assert all(rows[0][2][0] == 3298.5 for rows in result.values())


def test_score_definitions_select_top_anchors_independently():
    raw = torch.tensor([[[10., 10., 2., 2., .1, .9], [20., 20., 2., 2., .9, .8]]])
    decoded, _ = evaluate._decode_batch(raw, metadata(1), [(1, 1)], [1], topk=1)
    assert decoded['cls'][1][0][2][0] == 9
    assert decoded['obj_cls'][1][0][2][0] == 19


@pytest.mark.skipif(not torch.cuda.is_available(), reason='CUDA server verification required')
def test_decode_runs_on_cuda_and_matches_cpu():
    raw = torch.tensor([[[10., 10., 8., 8., .9, .8, .7]]]).repeat(2, 1, 1)
    args = (metadata(), [(1, 1)] * 2, [1, 2])
    cpu, _ = evaluate._decode_batch(raw, *args)
    gpu, _ = evaluate._decode_batch(raw.cuda(), *args)
    assert cpu == gpu


@pytest.fixture
def private(monkeypatch):
    monkeypatch.setenv('RENODA_TEST_UNENCRYPTED_ROOT', '1')
    with tempfile.TemporaryDirectory(dir=real_temp_base()) as temp:
        root = PrivateRoot(temp)
        monkeypatch.setattr(root, 'startup', lambda: None)
        yield root


def synthetic_export(private, count=7):
    import cv2

    path = private.path('synthetic.png')
    assert cv2.imwrite(str(path), np.zeros((6, 8, 3), dtype=np.uint8))
    images = [dict(id=i + 1, file_name=str(path), source='owner', width=8, height=6,
        exhaustive_category_ids=[1], ignore_regions=[], site_id=f'synthetic-{i}', role='test')
        for i in range(count)]
    annotations = [dict(id=i + 1, image_id=i + 1, category_id=1, bbox=[0, 0, 8, 6]) for i in range(count)]
    directory = private.mkdir('exports', 'synthetic')
    annotation = directory / 'val.json'
    private.write_json(annotation, dict(images=images, annotations=annotations,
        categories=[dict(id=1, name='synthetic_class')]))
    return annotation


class SyntheticModel(torch.nn.Module):
    def __init__(self, nonfinite=False):
        super().__init__()
        self.batches = []
        self.nonfinite = nonfinite

    def forward(self, images):
        self.batches.append(len(images))
        raw = torch.tensor([[[4., 3., 8., 6., .9, .9]]]).repeat(len(images), 1, 1)
        if self.nonfinite:
            invalid = raw.clone()
            invalid[..., 0] = float('nan')
            raw = torch.cat((raw, invalid), dim=1)
        return raw


def test_dataset_batches_default_full_and_counts_bad_rows_once(private):
    model = SyntheticModel(nonfinite=True)
    report = evaluate.evaluate_dataset(private, model, synthetic_export(private, 10),
        private.path('runs/synthetic'), input_size=(8, 8), bootstrap=0)
    assert model.batches == [8, 2]
    assert report['evaluation'] == dict(mode='full', total_images=10, images=10, seed=0,
                                      nonfinite_rows=10, batch_size=8)
    for result in report['scores'].values():
        row = result['splits']['test']['classes'][0]
        assert row['images'] == row['boxes'] == 10
        assert row['ap50'] == 1


def test_fixed_seed_subset_sorted_indices_and_ground_truth_filtered(private, monkeypatch):
    annotation = synthetic_export(private)
    decoded_indices, seen_coco = [], []
    raw, evaluate_predictions = data.ExportDataset.raw, evaluate.evaluate_predictions

    def record_raw(dataset, index):
        decoded_indices.append(index)
        return raw(dataset, index)

    def record_coco(coco, *args, **kwargs):
        seen_coco.append(([im['id'] for im in coco['images']], [ann['image_id'] for ann in coco['annotations']]))
        return evaluate_predictions(coco, *args, **kwargs)

    monkeypatch.setattr(data.ExportDataset, 'raw', record_raw)
    monkeypatch.setattr(evaluate, 'evaluate_predictions', record_coco)
    expected = sorted(np.random.default_rng(23).choice(7, 3, replace=False).tolist())
    reports = []
    for repeat in range(2):
        reports.append(evaluate.evaluate_dataset(private, SyntheticModel(), annotation,
            private.path('runs', f'synthetic-{repeat}'), input_size=(8, 8), seed=23,
            subset_size=3, batch_size=2, bootstrap=0))
    assert decoded_indices == expected * 2
    ids = [index + 1 for index in expected]
    assert seen_coco == [(ids, ids)] * 4  # Both score definitions, both deterministic repeats.
    assert reports[0] == reports[1]
    assert reports[0]['evaluation'] == dict(mode='subset', total_images=7, images=3, seed=23,
                                          nonfinite_rows=0, batch_size=2)
    assert reports[0]['scores']['cls']['splits']['test']['classes'][0]['boxes'] == 3


@pytest.mark.parametrize('options', [dict(batch_size=0), dict(batch_size=1.5),
                                    dict(subset_size=0), dict(subset_size=True)])
def test_invalid_batch_or_subset_rejected(private, options):
    annotation = synthetic_export(private)
    with pytest.raises(ValueError, match='InvalidEvaluationBatchOrSubset'):
        evaluate.evaluate_dataset(private, SyntheticModel(), annotation, private.path('runs/synthetic'), **options)
