"""Synthetic boxes/images only; never accesses the server or an actual export."""

import copy
import json
import tempfile

import numpy as np
import pytest

from renoda_train.evaluate import evaluate_dataset, evaluate_predictions, wilson


def coco(images=1, categories=2):
    return dict(categories=[dict(id=i + 1, name=f'class_{i + 1}') for i in range(categories)],
                images=[dict(id=i + 1, source='openimages', exhaustive_category_ids=list(range(1, categories + 1)),
                             width=100, height=100, ignore_regions=[], file_name='/private/not-output.jpg')
                        for i in range(images)], annotations=[])


def gt(data, image=1, category=1, bbox=(0, 0, 10, 10)):
    data['annotations'].append(dict(id=len(data['annotations']) + 1, image_id=image,
                                    category_id=category, bbox=list(bbox)))


def prediction(image=1, category=1, bbox=(0, 0, 10, 10), score=.9, **kwargs):
    return dict(image_id=image, category_id=category, bbox=list(bbox), score=score, **kwargs)


def class_result(data, predictions, category=1, domain='public-val', **kwargs):
    result = evaluate_predictions(data, predictions, bootstrap=kwargs.pop('bootstrap', 0), **kwargs)
    return result['splits'][domain]['classes'][category - 1]


def test_hand_computed_ap_101_points():
    data = coco(images=2)
    gt(data, 1)
    gt(data, 2)
    # FP, TP, TP -> interpolated precision 2/3 at every recall threshold.
    predictions = [prediction(score=.99, bbox=(40, 40, 10, 10)),
                   prediction(1, score=.9), prediction(2, score=.8)]
    result = class_result(data, predictions)
    assert result['ap50'] == pytest.approx(2 / 3)
    assert result['fixed']['precision'] == pytest.approx(2 / 3)
    assert result['fixed']['recall'] == 1
    assert result['boxes'] == result['images'] == 2


def test_partial_recall_101_point_boundary():
    data = coco(images=2)
    gt(data, 1)
    gt(data, 2)
    result = class_result(data, [prediction()])
    assert result['ap50'] == pytest.approx(51 / 101)
    assert result['fixed']['recall'] == .5


def test_federated_filter_drops_detections_and_gt_on_nonexhaustive_images():
    data = coco(images=2)
    data['images'][1]['exhaustive_category_ids'] = [2]
    gt(data, 1)
    gt(data, 2)
    result = class_result(data, [prediction(2, score=.99, bbox=(40, 40, 10, 10)), prediction(1)])
    assert result['ap50'] == 1
    assert result['boxes'] == result['images'] == 1
    assert result['fixed']['false_positives'] == 0


def test_no_eval_versus_zero_ap_and_empty_gt():
    data = coco(categories=3)
    data['images'][0]['exhaustive_category_ids'] = [1, 2]
    gt(data)
    results = evaluate_predictions(data, [], bootstrap=0)['splits']['public-val']['classes']
    assert results[0]['ap50'] == 0
    assert results[0]['status'] == 'insufficient'
    assert results[1]['ap50'] is None
    assert results[1]['status'] == 'insufficient'
    assert results[2]['status'] == 'no-eval'
    assert results[2]['ap50'] is None


@pytest.mark.parametrize('ignore_category,ignored', [(None, True), (1, True), (2, False)])
def test_ignore_area_boundary_and_category(ignore_category, ignored):
    data = coco()
    # Ignore xyxy, detection xywh: exactly half the detection area.
    data['images'][0]['ignore_regions'] = [dict(bbox=[5, 0, 20, 10], category_id=ignore_category)]
    result = class_result(data, [prediction()])
    assert result['ignored_detections'] == int(ignored)
    assert result['fixed']['false_positives'] == int(not ignored)


def test_ignore_does_not_hide_gt_match():
    data = coco()
    gt(data)
    data['images'][0]['ignore_regions'] = [dict(bbox=[0, 0, 100, 100], category_id=None)]
    result = class_result(data, [prediction()])
    assert result['ap50'] == 1
    assert result['ignored_detections'] == 0


def test_ignore_uses_detection_area_not_iou():
    data = coco()
    data['images'][0]['ignore_regions'] = [dict(bbox=[0, 0, 100, 100], category_id=None)]
    result = class_result(data, [prediction(bbox=(1, 1, 2, 2))])
    assert result['ignored_detections'] == 1


def test_duplicate_gt_assignment_is_false_positive():
    data = coco()
    gt(data, bbox=(0, 0, 20, 10))
    # These overlap the GT by .5 each but do not overlap each other.
    result = class_result(data, [prediction(bbox=(0, 0, 10, 10)),
                                 prediction(bbox=(10, 0, 10, 10), score=.8)])
    assert result['fixed']['true_positives'] == 1
    assert result['fixed']['false_positives'] == 1


def test_class_aware_nms_confidence_and_maximum():
    data = coco()
    gt(data)
    gt(data, category=2)
    predictions = [prediction(), prediction(score=.8), prediction(category=2),
                   prediction(bbox=(50, 50, 10, 10), score=.009)]
    result = evaluate_predictions(data, predictions, bootstrap=0)['splits']['public-val']['classes']
    assert all(c['fixed']['true_positives'] == 1 and c['fixed']['false_positives'] == 0 for c in result)
    result = evaluate_predictions(data, predictions, bootstrap=0, max_detections=1)
    assert result['splits']['public-val']['classes'][1]['fixed']['true_positives'] == 0


def test_objectness_and_class_score_definitions():
    data = coco()
    gt(data)
    pred = prediction(objectness=.2, class_score=.9)
    assert class_result(data, [pred], score_definition='obj_cls')['fixed']['true_positives'] == 0
    assert class_result(data, [pred], score_definition='cls')['fixed']['true_positives'] == 1


def test_fixed_threshold_best_f1_is_diagnostic_only():
    data = coco()
    gt(data)
    result = class_result(data, [prediction(score=.25)])
    assert result['fixed']['threshold'] == .3
    assert result['fixed']['true_positives'] == 0
    assert result['best_f1_diagnostic']['threshold'] == .25
    assert result['best_f1_diagnostic']['f1'] == 1
    assert result['best_f1_diagnostic']['diagnostic_only'] is True


def test_best_f1_groups_tied_scores():
    data = coco()
    gt(data)
    result = class_result(data, [prediction(score=.5), prediction(score=.5, bbox=(40, 40, 10, 10))])
    assert result['best_f1_diagnostic']['f1'] == pytest.approx(2 / 3)
    assert result['best_f1_diagnostic']['false_positives'] == 1


def test_wilson_known_values():
    assert wilson(0, 0) is None
    assert wilson(5, 10) == pytest.approx([.2365930905, .7634069095])
    assert wilson(0, 10)[0] == 0
    assert wilson(10, 10)[1] == pytest.approx(1)


def test_bootstrap_images_is_deterministic_and_not_box_bootstrap():
    data = coco(images=3)
    for image in range(1, 4):
        gt(data, image)
    predictions = [prediction(1), prediction(2, bbox=(40, 40, 10, 10))]
    first = class_result(data, predictions, bootstrap=100, seed=7)
    second = class_result(data, predictions, bootstrap=100, seed=7)
    assert first == second
    assert first['bootstrap_unit'] == 'image'
    assert first['bootstrap_samples'] == 100
    assert first['ap50_ci95'][0] < first['ap50_ci95'][1]


def test_home_site_minimum_and_site_bootstrap():
    data = coco(images=3)
    for index, image in enumerate(data['images']):
        image.update(source='owner', role='test', site_id=f'synthetic-{index}')
        gt(data, image['id'])
    predictions = [prediction(i) for i in range(1, 4)]
    result = class_result(data, predictions, domain='test', bootstrap=30)
    assert result['sites'] == 3
    assert result['bootstrap_unit'] == 'site'
    assert result['bootstrap_samples'] == 30
    assert result['ap50_ci95'] == [1, 1]
    assert result['insufficient_sites'] is False
    data['images'][2]['site_id'] = data['images'][0]['site_id']
    result = class_result(data, predictions, domain='test', bootstrap=30)
    assert result['insufficient_sites'] is True
    assert result['ap50_ci95'] is None
    assert result['bootstrap_samples'] == 0


def test_split_separation_counts_only_and_no_public_quality_gate():
    data = coco(images=2)
    data['images'][1].update(source='owner', role='calibration', site_id='never-output', code='M777', token='secret')
    gt(data, 1)
    gt(data, 2)
    result = evaluate_predictions(data, [prediction(1), prediction(2)], bootstrap=0)
    assert set(result['splits']) == {'public-val', 'calibration'}
    assert all(not value['gate_judged'] for value in result['splits'].values())
    serialized = json.dumps(result)
    assert all(value not in serialized for value in ('not-output', 'never-output', 'M777', 'secret'))


@pytest.mark.parametrize('changes', [dict(score=float('nan')), dict(score=2),
                                    dict(category_id=999), dict(image_id=999),
                                    dict(bbox=[0, 0, -1, 1]),
                                    dict(class_score=-.8, objectness=-.8)])
def test_invalid_predictions_fail_closed(changes):
    pred = prediction()
    pred.update(changes)
    with pytest.raises(ValueError):
        evaluate_predictions(coco(), [pred])


@pytest.fixture
def private(monkeypatch):
    from renoda_data.privacy import PrivateRoot, real_temp_base

    monkeypatch.setenv('RENODA_TEST_UNENCRYPTED_ROOT', '1')
    with tempfile.TemporaryDirectory(dir=real_temp_base()) as temp:
        root = PrivateRoot(temp)
        # Startup's process-global protections are covered by the data package.
        monkeypatch.setattr(root, 'startup', lambda: None)
        yield root


def synthetic_export(private):
    import cv2

    frame = private.path('synthetic.png')
    assert cv2.imwrite(str(frame), np.zeros((7, 13, 3), dtype=np.uint8))
    data = coco(categories=1)
    data['images'][0].update(source='owner', role='test', width=13, height=7, file_name=str(frame))
    gt(data, bbox=(0, 0, 13, 7))
    directory = private.mkdir('exports', 'synthetic')
    annotation = directory / 'val.json'
    private.write_json(annotation, data)
    return annotation, data


def test_inference_adapter_inverse_integer_letterbox_private_output_and_model_mode(private):
    import torch

    class Model(torch.nn.Module):
        def forward(self, images):
            assert images.shape == (1, 3, 10, 10)
            assert images[0, :, -1, -1].tolist() == [114, 114, 114]
            # Actual resized shape is 5 x 10, not nominal ratio * 7 x 13.
            return torch.tensor([[[5., 2.5, 10., 5., .9, .9]]])

    annotation, _ = synthetic_export(private)
    model = Model()
    result = evaluate_dataset(private, model, annotation, private.path('runs', 'synthetic'),
                              input_size=(10, 10), bootstrap=0)
    assert model.training is True
    assert result['chosen_score'] is None  # Never select on home test data.
    for score in ('obj_cls', 'cls'):
        row = result['scores'][score]['splits']['test']['classes'][0]
        assert row['ap50'] == 1
    assert private.read_json('runs/synthetic/metrics.json') == result
    contents = private.path('runs/synthetic/metrics.md').read_text()
    assert '| obj_cls | test | class_1 |' in contents
    assert str(private.root) not in json.dumps(result) + contents


def test_inference_locks_score_selection_and_rejects_output_outside_runs(private):
    import torch

    class Model(torch.nn.Module):
        def forward(self, images):
            return torch.zeros((1, 0, 6))

    annotation, _ = synthetic_export(private)
    result = evaluate_dataset(private, Model(), annotation, private.path('runs/synthetic'),
                              bootstrap=0, chosen_score='cls')
    assert result['chosen_score'] == 'cls'
    assert 'locked' in result['score_selection']
    with pytest.raises(ValueError, match='EvaluationOutputOutsideRuns'):
        evaluate_dataset(private, Model(), annotation, private.path('exports/bad'))


def test_inference_failures_restore_training_mode(private):
    import torch

    class Model(torch.nn.Module):
        def forward(self, images):
            raise ValueError('SyntheticFailure')

    annotation, _ = synthetic_export(private)
    model = Model()
    with pytest.raises(ValueError, match='SyntheticFailure'):
        evaluate_dataset(private, model, annotation, private.path('runs/synthetic'), bootstrap=0)
    assert model.training


def test_eval_exports_require_explicit_permission(private):
    import torch

    annotation, data = synthetic_export(private)
    target = private.mkdir('eval', 'synthetic') / 'test.json'
    private.write_json(target, copy.deepcopy(data))
    with pytest.raises(ValueError, match='EvaluationForbidden'):
        evaluate_dataset(private, torch.nn.Identity(), target, private.path('runs/synthetic'), bootstrap=0)


def test_evaluate_guard_blocks_network(private, monkeypatch):
    import socket

    import torch

    class Model(torch.nn.Module):
        def forward(self, images):
            socket.create_connection(('127.0.0.1', 1))

    annotation, _ = synthetic_export(private)
    with pytest.raises(ValueError, match='NetworkDisabled'):
        evaluate_dataset(private, Model(), annotation, private.path('runs/synthetic'), bootstrap=0)


def test_inference_retains_only_capped_nms_results_and_eval_directory_is_test(private, monkeypatch):
    import torch

    import renoda_train.evaluate as module

    class Model(torch.nn.Module):
        def forward(self, images):
            return torch.tensor([[[5., 2.5, 10., 5., .9, .9]]]).repeat(images.shape[0], 500, 1)

    _, data = synthetic_export(private)
    data['images'][0].pop('role')  # eval/<arbitrary-name> itself determines the test split.
    data['images'].append(dict(data['images'][0], id=2))
    gt(data, image=2, bbox=(0, 0, 13, 7))
    annotation = private.mkdir('eval', 'arbitrary-name') / 'test.json'
    private.write_json(annotation, data)
    evaluate = module.evaluate_predictions
    calls = []

    def check(coco, predictions, **kwargs):
        assert predictions == []
        assert set(kwargs['_prepared']) == {1, 2}
        # 500 overlapping raw detections are reduced independently per image.
        assert all(len(value) == 1 for value in kwargs['_prepared'].values())
        calls.append(True)
        return evaluate(coco, predictions, **kwargs)

    monkeypatch.setattr(module, 'evaluate_predictions', check)
    result = evaluate_dataset(private, Model(), annotation, private.path('runs/synthetic'),
                              input_size=(10, 10), allow_eval=True, bootstrap=0)
    assert len(calls) == 2
    assert set(result['scores']['cls']['splits']) == {'test'}
    assert result['scores']['cls']['splits']['test']['classes'][0]['ap50'] == 1


# ---- DETECTOR-FOLDS-01 Part B: IoU sweep and store-fold domains ----------------------------------

def store_coco(videos=4, categories=2, domain='store-fold-test'):
    data = coco(images=videos, categories=categories)
    for index, image in enumerate(data['images']):
        image.update(source='owner', domain=domain, code=f'M{index + 1:02d}', site_id='store')
    return data


def sweep(data, predictions, **kwargs):
    return evaluate_predictions(data, predictions, iou_sweep=True, bootstrap=kwargs.pop('bootstrap', 0), **kwargs)


def test_default_output_has_no_sweep_keys_and_sweep_keeps_ap50():
    data = coco(images=2)
    gt(data, 1)
    gt(data, 2, bbox=(0, 0, 10, 10))
    predictions = [prediction(score=.9), prediction(2, bbox=(0, 0, 10, 8), score=.8)]
    off = evaluate_predictions(data, predictions, bootstrap=5)
    on = sweep(data, predictions, bootstrap=5)
    row_off, row_on = off['splits']['public-val']['classes'][0], on['splits']['public-val']['classes'][0]
    assert 'ap50_95' not in row_off and 'mean_ap50_95' not in off['splits']['public-val']
    extra = ('ap50_95', 'ap_by_iou')
    assert [{k: v for k, v in c.items() if k not in extra} for c in on['splits']['public-val']['classes']] \
        == off['splits']['public-val']['classes']
    assert {k: v for k, v in row_on.items() if k not in ('ap50_95', 'ap_by_iou')} == row_off


def test_iou_sweep_partial_thresholds_known_fraction():
    data = coco(images=1, categories=1)
    gt(data, bbox=(0, 0, 100, 100))
    # IoU .72: a true positive at .50-.70 only (five of ten thresholds).
    row = class_result(data, [prediction(bbox=(0, 0, 72, 100))], iou_sweep=True)
    assert row['ap_by_iou'] == [1.0] * 5 + [0.0] * 5
    assert row['ap50'] == 1.0 and row['ap50_95'] == pytest.approx(.5)


def test_ignore_region_applies_at_every_threshold():
    data = coco(images=2, categories=1)
    data['images'][0]['ignore_regions'] = [dict(bbox=[0, 0, 100, 100], category_id=None)]
    gt(data, 1, bbox=(0, 0, 100, 100))
    gt(data, 2, bbox=(0, 0, 100, 100))
    predictions = [prediction(1, bbox=(0, 0, 60, 100), score=.9), prediction(2, bbox=(0, 0, 100, 100), score=.8)]
    row = class_result(data, predictions, iou_sweep=True)
    # At .90 the first detection misses its box but sits inside the ignore region: no false positive.
    assert row['ap_by_iou'][8] == pytest.approx(51 / 101)
    assert row['ignored_detections'] == 0  # reported at IoU .50, where it is a match
    assert row['ap_by_iou'][0] == pytest.approx(1.0)


def test_store_domains_are_fold_domains_even_with_test_in_the_split_name():
    data = store_coco(videos=3, domain='store-fold-val')
    result = evaluate_predictions(data, [], bootstrap=0, split='test-export')
    assert list(result['splits']) == ['store-val']
    data = store_coco(videos=3)
    assert list(evaluate_predictions(data, [], bootstrap=0, split='val-export')['splits']) == ['store-test']
    plain = coco()
    plain['images'][0].update(source='owner', site_id='s')
    assert list(evaluate_predictions(plain, [], bootstrap=0, split='home-test')['splits']) == ['test']


def test_store_domain_uses_video_units_and_insufficient_counts_videos():
    data = store_coco(videos=4, categories=2)
    for image in (1, 2):
        for _ in range(20):
            gt(data, image, category=1)
    gt(data, 3, category=2)
    result = sweep(data, [], bootstrap=1, store_bootstrap=20)
    classes = result['splits']['store-test']['classes']
    assert classes[0]['boxes'] == 40 and classes[0]['videos'] == 2 and classes[0]['status'] == 'insufficient'
    assert 'sites' not in classes[0] and classes[0]['bootstrap_unit'] == 'video'
    for image in (3, 4):
        for _ in range(20):
            gt(data, image, category=1)
    ok = sweep(data, [], bootstrap=1, store_bootstrap=20)['splits']['store-test']['classes'][0]
    assert ok['videos'] == 4 and ok['status'] == 'ok'


def test_store_shared_resample_excludes_undefined_classes_not_zero():
    data = store_coco(videos=4, categories=2)
    for image in (1, 2, 3, 4):
        gt(data, image, category=1)
    gt(data, 1, category=2)
    predictions = [prediction(i, category=1) for i in (1, 2, 3, 4)] + [prediction(1, category=2)]
    result = sweep(data, predictions, bootstrap=1, store_bootstrap=200)
    domain = result['splits']['store-test']
    assert domain['mean_ap50'] == domain['mean_ap50_95'] == 1.0
    # Class 2 exists only in M01: draws without M01 leave it out instead of scoring it 0.
    assert domain['bootstrap'] == dict(unit='video', draws=200, videos=4, undefined_draws=domain['bootstrap']['undefined_draws'])
    assert 0 < domain['bootstrap']['undefined_draws'] < 200
    assert domain['mean_ap50_ci95'] == [1.0, 1.0] and domain['mean_ap50_95_ci95'] == [1.0, 1.0]
    assert domain['classes'][1]['ap50_ci95'] == [1.0, 1.0]
    assert domain['classes_without_gt'] == []


def test_store_bootstrap_default_is_1000_draws_and_deterministic():
    data = store_coco(videos=3, categories=1)
    for image in (1, 2, 3):
        gt(data, image)
    predictions = [prediction(1), prediction(2, bbox=(0, 0, 8, 10)), prediction(3, bbox=(50, 50, 10, 10))]
    first = evaluate_predictions(data, predictions, iou_sweep=True, seed=3)
    second = evaluate_predictions(data, predictions, iou_sweep=True, seed=3)
    assert first['splits']['store-test']['bootstrap']['draws'] == 1000
    assert first == second
    low, high = first['splits']['store-test']['mean_ap50_95_ci95']
    assert 0 <= low <= first['splits']['store-test']['mean_ap50_95'] <= high <= 1


def test_store_fewer_than_three_videos_has_no_interval():
    data = store_coco(videos=2, categories=1)
    gt(data, 1)
    result = sweep(data, [prediction()], bootstrap=1)
    domain = result['splits']['store-test']
    assert domain['mean_ap50_ci95'] is None and domain['bootstrap']['draws'] == 0


def test_empty_gt_classes_excluded_from_mean_and_listed():
    data = store_coco(videos=3, categories=3)
    gt(data, 1, category=1)
    domain = sweep(data, [prediction(1, category=1)])['splits']['store-test']
    assert domain['mean_ap50'] == domain['mean_ap50_95'] == 1.0
    assert domain['classes_without_gt'] == ['class_2', 'class_3']
    assert domain['classes'][1]['ap50_95'] is None
    assert domain['mean_ap50_ok_classes'] is None  # one class with 1 box is 'insufficient', not ok


def test_ok_class_means_use_status_ok_only():
    data = store_coco(videos=4, categories=2)
    for image in (1, 2, 3, 4):
        for _ in range(5):
            gt(data, image, category=1)
    gt(data, 1, category=2)
    predictions = [prediction(i, category=1, bbox=(0, 0, 10, 10)) for i in (1, 2, 3, 4)]
    domain = sweep(data, predictions)['splits']['store-test']
    assert [c['status'] for c in domain['classes']] == ['ok', 'insufficient']
    assert domain['mean_ap50_ok_classes'] == domain['classes'][0]['ap50']
    assert domain['mean_ap50_95_ok_classes'] == domain['classes'][0]['ap50_95']


def test_markdown_adds_ap5095_column_and_single_store_caveat(tmp_path):
    from renoda_train.evaluate import _markdown
    data = store_coco(videos=3, categories=1)
    gt(data, 1)
    report = dict(quality_gate='q', scores={'obj_cls': sweep(data, [prediction()])})
    text = _markdown(report)
    assert 'AP50-95' in text and 'one store' in text
    off = dict(quality_gate='q', scores={'obj_cls': evaluate_predictions(coco(), [], bootstrap=0)})
    assert 'AP50-95' not in _markdown(off) and 'one store' not in _markdown(off)


def _store_class_arrays(rows_by_video, boxes):
    """rows_by_video: per video list of (score, flag); builds the pre-sorted structure used by the bootstrap."""
    rows = sorted(((score, flag, video) for video, rows in enumerate(rows_by_video) for score, flag in rows),
                  key=lambda r: -r[0])
    return (np.array([r[1] for r in rows], dtype=float), np.array([r[2] for r in rows], dtype=int))


class ScriptedRng:
    def __init__(self, draws):
        self.draws = list(draws)

    def integers(self, low, high, size):
        return np.array(self.draws.pop(0))


def test_shared_bootstrap_two_videos_hand_computed():
    from renoda_train.evaluate import _shared_bootstrap
    # Video 0 holds a detected box, video 1 a missed one.
    cls = dict(id=1, ok=True, boxes=np.array([1, 1]), levels=[_store_class_arrays([[(.9, 1)], []], 0)])
    per_class, means, undefined, interval = _shared_bootstrap(
        [cls], ['A', 'B'], 4, ScriptedRng([[0, 0], [1, 1], [0, 1], [1, 0]]), False)
    assert per_class[1]['ap50'] == pytest.approx([1.0, 0.0, 51 / 101, 51 / 101])
    assert means['all', 'ap50'] == per_class[1]['ap50'] and undefined == 0
    assert interval([0., 1.]) == pytest.approx([.025, .975])


def test_shared_bootstrap_matches_naive_resample_and_reports_timing():
    import time

    from renoda_train.evaluate import _ap, _shared_bootstrap
    rng = np.random.default_rng(5)
    videos, classes, draws = 12, 65, 1000
    data = []
    for cid in range(classes):
        rows = [[(float(rng.random()), int(rng.random() < .6)) for _ in range(int(rng.integers(0, 6)))]
                for _ in range(videos)]
        boxes = [sum(f for _, f in r) + int(rng.integers(0, 3)) for r in rows]
        if sum(boxes):
            data.append((cid, rows, boxes))
    structs = [dict(id=cid, ok=True, boxes=np.array(boxes), levels=[_store_class_arrays(rows, 0)])
               for cid, rows, boxes in data]
    started = time.perf_counter()
    per_class, means, undefined, _ = _shared_bootstrap(structs, list(range(videos)), draws,
                                                       np.random.default_rng(9), False)
    elapsed = time.perf_counter() - started
    naive = np.random.default_rng(9)
    expected = {cid: [] for cid, _, _ in data}
    for _ in range(draws):
        picks = naive.integers(0, videos, size=videos)
        for cid, rows, boxes in data:
            total = sum(boxes[v] for v in picks)
            if total:
                expected[cid].append(_ap([r for v in picks for r in rows[v]], total))
    for cid, values in expected.items():
        assert per_class[cid]['ap50'] == pytest.approx(values, abs=1e-12)
    print(f'shared bootstrap 12 videos x {len(data)} classes x {draws} draws: {elapsed:.2f}s')
    assert elapsed < 60


# ---- DETECTOR-FOLDS-01 Part C: --classes-subset ---------------------------------------------------

def test_classes_subset_reports_first_n_public_val_only_and_default_is_identical():
    data = coco(images=2, categories=3)
    gt(data, 1, category=1)
    gt(data, 2, category=3)
    predictions = [prediction(1, category=1)]  # class 1 AP 1.0, class 3 AP 0, class 2 undefined
    base = evaluate_predictions(data, predictions, bootstrap=3)
    assert evaluate_predictions(data, predictions, bootstrap=3, classes_subset=None) == base
    subset = evaluate_predictions(data, predictions, bootstrap=3, classes_subset=2)
    domain = subset['splits']['public-val']
    assert domain['subset'] == dict(classes=2, mean_ap50=1.0)
    assert domain['mean_ap50'] == .5  # unrestricted mean untouched
    without = {k: v for k, v in domain.items() if k != 'subset'}
    assert without == base['splits']['public-val']
    swept = sweep(data, predictions, classes_subset=2)['splits']['public-val']['subset']
    assert swept['mean_ap50'] == 1.0 and swept['mean_ap50_95'] == 1.0


def test_classes_subset_ignored_for_store_domains_and_validated():
    data = store_coco(videos=3, categories=2)
    assert 'subset' not in sweep(data, [], classes_subset=1)['splits']['store-test']
    for bad in (0, 3, True, 1.5):
        with pytest.raises(ValueError, match='InvalidEvaluationConfig'):
            evaluate_predictions(data, [], classes_subset=bad)


def test_commons_holdout_scores_three_classes_and_ignores_inside_regions():
    data = coco(images=2, categories=88)
    for image in data['images']:
        image.update(source='commons', exhaustive_category_ids=[86, 87, 88])
    gt(data, 1, 86)
    data['images'][1]['ignore_regions'] = [dict(bbox=[0, 0, 50, 50], category_id=88)]
    predictions = [prediction(1, 86), prediction(2, 88, bbox=(5, 5, 10, 10)), prediction(2, 87, bbox=(5, 5, 10, 10))]
    result = evaluate_predictions(data, predictions, bootstrap=0)
    assert set(result['splits']) == {'public-val'}
    classes = result['splits']['public-val']['classes']
    assert [c['status'] for c in classes[:85]] == ['no-eval'] * 85
    assert classes[85]['ap50'] == 1 and classes[85]['status'] == 'insufficient'
    # handrail detection inside the class ignore region is not a false positive; the other class region is
    assert classes[87]['ignored_detections'] == 1 and classes[87]['fixed']['false_positives'] == 0
    assert classes[86]['ignored_detections'] == 0 and classes[86]['fixed']['false_positives'] == 1
