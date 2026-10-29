"""Independent regressions for evaluation provenance and bounded-run cancellation."""

import copy
import tempfile

import numpy as np
import pytest
import torch
from renoda_data.privacy import PrivateRoot, real_temp_base

from renoda_train import evaluate, train


@pytest.fixture
def private(monkeypatch):
    monkeypatch.setenv('RENODA_TEST_UNENCRYPTED_ROOT', '1')
    with tempfile.TemporaryDirectory(dir=real_temp_base()) as temp:
        root = PrivateRoot(temp)
        # Process-global startup guards have dedicated tests in detector-data.
        monkeypatch.setattr(root, 'startup', lambda: None)
        yield root


def registered_evaluation(private):
    categories = [dict(id=1, name='synthetic_chair'), dict(id=2, name='synthetic_table')]
    root = private.mkdir('runs', 'synthetic-run')
    contract = dict(categories=categories, settings=dict(seed=7))
    private.write_json(root / 'model.json', dict(classes=[c['name'] for c in categories],
        input_size=[8, 8], chosen_score='obj_cls'))
    state = dict(contract=contract, ema={})
    with private.atomic_file(root / 'checkpoint.pt', binary=True) as file:
        torch.save(state, file)
    private.append_row('runs.jsonl', dict(run_id='synthetic-run', export='synthetic-export',
        config_sha256=train.digest(contract), seed=7))
    export = private.mkdir('eval', 'synthetic-heldout')
    annotation = export / 'val.json'
    private.write_json(annotation, dict(categories=categories, images=[], annotations=[]))
    return root, annotation, state


def no_inference(monkeypatch):
    calls = []

    def refuse(*args, **kwargs):
        calls.append(True)
        raise AssertionError('MustRejectBeforeCUDAOrInference')

    monkeypatch.setattr(torch.cuda, 'is_available', refuse)
    monkeypatch.setattr(train, 'build_experiment', refuse)
    monkeypatch.setattr(train, 'evaluate_dataset', refuse)
    return calls


@pytest.mark.parametrize('change', ['reordered', 'renamed', 'ids'])
def test_eval_rejects_changed_category_contract_before_cuda_or_inference(private, monkeypatch, change):
    _, annotation, _ = registered_evaluation(private)
    payload = private.read_json(annotation)
    if change == 'reordered':
        payload['categories'].reverse()
    elif change == 'renamed':
        payload['categories'][0]['name'] = 'different_class'
    else:
        payload['categories'][0]['id'] = 99
    private.write_json(annotation, payload)
    calls = no_inference(monkeypatch)
    with pytest.raises(ValueError, match='^EvaluationClassContractMismatch$'):
        train.evaluate_run(private, 'synthetic-run', 'eval/synthetic-heldout')
    assert calls == []
    assert not private.path('runs/synthetic-run/eval-synthetic-heldout').exists()


@pytest.mark.parametrize('change', ['checkpoint', 'model'])
def test_eval_rejects_mismatched_checkpoint_or_model_contract_before_cuda(private, monkeypatch, change):
    root, _, state = registered_evaluation(private)
    if change == 'checkpoint':
        state['contract']['settings']['seed'] = 99
        with private.atomic_file(root / 'checkpoint.pt', binary=True) as file:
            torch.save(state, file)
    else:
        model = private.read_json(root / 'model.json')
        model['classes'].reverse()
        private.write_json(root / 'model.json', model)
    checkpoint_before = (root / 'checkpoint.pt').read_bytes()
    calls = no_inference(monkeypatch)
    with pytest.raises(ValueError, match='^CheckpointContractMismatch$'):
        train.evaluate_run(private, 'synthetic-run', 'eval/synthetic-heldout')
    assert calls == []
    assert (root / 'checkpoint.pt').read_bytes() == checkpoint_before


def synthetic_export(private):
    import cv2

    path = private.path('synthetic.png')
    assert cv2.imwrite(str(path), np.zeros((6, 8, 3), dtype=np.uint8))
    images, annotations = [], []
    for i in range(3):
        images.append(dict(id=i + 1, file_name=str(path), source='owner', width=8, height=6,
            exhaustive_category_ids=[1], ignore_regions=[], site_id=f'synthetic-{i}', role='test'))
        annotations.append(dict(id=i + 1, image_id=i + 1, category_id=1, bbox=[0, 0, 8, 6]))
    directory = private.mkdir('eval', 'synthetic')
    annotation = directory / 'val.json'
    private.write_json(annotation, dict(images=images, annotations=annotations,
        categories=[dict(id=1, name='synthetic_class')]))
    return annotation


class SyntheticModel(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.calls = 0

    def forward(self, images):
        self.calls += 1
        return torch.tensor([[[4., 3., 8., 6., .9, .9]]]).repeat(images.shape[0], 1, 1)


@pytest.mark.parametrize('training', [False, True])
def test_progress_interrupts_inference_restores_mode_and_writes_no_partial_metrics(private, training):
    annotation = synthetic_export(private)
    model = SyntheticModel()
    model.train(training)
    progress_calls = []

    def progress():
        progress_calls.append(True)
        if len(progress_calls) == 2:
            raise train.TrainingStop('wall_clock')

    output = private.path('runs', 'synthetic-evaluation')
    with pytest.raises(train.TrainingStop, match='^wall_clock$'):
        evaluate.evaluate_dataset(private, model, annotation, output, input_size=(8, 8),
            allow_eval=True, bootstrap=20, progress=progress, batch_size=1)
    assert len(progress_calls) == 2
    assert model.calls == 1
    assert model.training is training
    assert not output.exists()


@pytest.mark.parametrize('training', [False, True])
def test_progress_interrupts_bootstrap_restores_mode_and_preserves_existing_metrics(private, monkeypatch, training):
    annotation = synthetic_export(private)
    model = SyntheticModel()
    model.train(training)
    output = private.mkdir('runs', 'synthetic-evaluation')
    original = dict(previous_complete_report=True)
    private.write_json(output / 'metrics.json', original)
    private.write_text(output / 'metrics.md', 'Previous complete report\n')
    before = {name: (output / name).read_bytes() for name in ('metrics.json', 'metrics.md')}
    calls, ap_calls = [], []
    original_ap = evaluate._ap

    def count_ap(*args, **kwargs):
        ap_calls.append(True)
        return original_ap(*args, **kwargs)

    def progress():
        calls.append(True)
        # 3 inference images, class entry, bootstrap iteration 0, iteration 10.
        if len(calls) == 6:
            raise train.TrainingStop('gpu_temperature')

    monkeypatch.setattr(evaluate, '_ap', count_ap)
    with pytest.raises(train.TrainingStop, match='^gpu_temperature$'):
        evaluate.evaluate_dataset(private, model, annotation, output, input_size=(8, 8),
            allow_eval=True, bootstrap=20, progress=progress)
    assert model.calls == 1  # All three source images share the default batch.
    assert len(ap_calls) == 10  # Stopped inside bootstrap, after actual iterations.
    assert model.training is training
    assert private.read_json(output / 'metrics.json') == copy.deepcopy(original)
    assert {name: (output / name).read_bytes() for name in before} == before
