"""Synthetic lifecycle checks; no real YOLOX, private data or outbound sockets."""

import copy
import json
import os
import random
import socket
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
import torch
from renoda_data.privacy import PrivacyError, PrivateRoot, offline

from renoda_train import train


class Clock:
    def __init__(self):
        self.now = 0.

    def __call__(self):
        return self.now


class SyntheticHead(torch.nn.Module):
    def __init__(self, num_classes):
        super().__init__()
        self.num_classes = num_classes
        self.last_loss_stats = {}
        self.seen = []

    def set_mask_metadata(self, batch):
        assert all(batch[key].dtype == torch.float32 for key in ('targets', 'zones', 'ignores'))
        assert batch['zones'].shape[-1] == 4 + self.num_classes
        self.seen.append(tuple(batch['images'].shape[-2:]))


class SyntheticModel(torch.nn.Module):
    def __init__(self, nonfinite=False, num_classes=48):
        super().__init__()
        self.weight = torch.nn.Parameter(torch.tensor(0.))
        self.head = SyntheticHead(num_classes)
        self.nonfinite = nonfinite

    def forward(self, images, targets=None):
        if targets is None:
            values = images.new_zeros((len(images), 1, 5 + self.head.num_classes))
            values[..., :4] = images.new_tensor([16, 16, 16, 16])
            values[..., 4:6] = .9
            return values
        assert targets.dtype == torch.float32
        loss = (self.weight - 1).square()
        if self.nonfinite:
            loss = loss * float('nan')
        self.head.last_loss_stats = dict(loss_bg=loss.detach() * .1,
            masked_obj_fraction=0., masked_cls_fraction=0., num_fg=float(len(images)))
        return dict(total_loss=loss, conf_loss=loss, cls_loss=loss, iou_loss=loss)


class SyntheticExperiment:
    def __init__(self, nonfinite=False, num_classes=48):
        self.model = SyntheticModel(nonfinite, num_classes)

    def get_model(self):
        return self.model

    def get_optimizer(self, batch_size):
        return torch.optim.SGD(self.model.parameters(), lr=.01, momentum=.9)

    def get_lr_scheduler(self, learning_rate, iterations):
        return SimpleNamespace(update_lr=lambda step: learning_rate)


class SyntheticEMA:
    def __init__(self, model):
        self.ema = copy.deepcopy(model)
        self.updates = 0

    def update(self, model):
        self.ema.load_state_dict(model.state_dict())
        self.updates += 1


@pytest.fixture
def private_export(tmp_path, monkeypatch, request):
    num_classes = getattr(request, 'param', 48)
    root = tmp_path.resolve()
    monkeypatch.setenv('RENODA_PRIVATE_ROOT', str(root))
    monkeypatch.setenv('RENODA_TEST_UNENCRYPTED_ROOT', '1')
    monkeypatch.setenv('RENODA_TRAIN_GIT_COMMIT', 'a' * 40)
    # Keep production startup's process-global temp/core changes out of pytest.
    monkeypatch.setattr(PrivateRoot, 'startup', lambda self: None)
    monkeypatch.setattr(train.shutil, 'disk_usage', lambda path: SimpleNamespace(free=100 * 1024 ** 3))
    private = PrivateRoot(root)
    folder = private.mkdir('exports', 'synthetic')
    image = private.path('generated.jpg')
    assert cv2.imwrite(str(image), np.full((16, 16, 3), 75, dtype=np.uint8))
    categories = [dict(id=index + 1, name=f'class_{index}') for index in range(num_classes)]
    payload = dict(categories=categories, images=[dict(id=index, source='owner',
        site_id='synthetic-site', file_name=str(image), width=16, height=16,
        exhaustive_category_ids=list(range(1, num_classes + 1)), ignore_regions=[]) for index in range(4)],
        annotations=[dict(id=index, image_id=index, category_id=1, bbox=[4, 4, 8, 8])
                     for index in range(4)])
    for name in ('train.json', 'val.json'):
        private.write_json(folder / name, payload)
    names = [category['name'] for category in categories]
    private.write_json(folder / 'export.json', dict(codes=['M21'], classes=names,
        classes_sha256='b' * 64, class_list_sha256=train.digest(names)))
    private.append_row('runs.jsonl', dict(run_id='export:synthetic', codes=['M21'],
        site_ids=['synthetic-site'], video_sha256=['c' * 64], tainted=False))
    return private


SETTINGS = dict(epochs=2, batch_size=2, workers=0, input_size=(32, 32),
                multiscale_range=0, no_aug_epochs=1, eval_interval=1)


def fit(private, *, experiments=None, **kwargs):
    def factory(num_classes, **options):
        experiment = SyntheticExperiment(num_classes=num_classes)
        assert options['bg_cls_weight'] == 1 / num_classes
        if experiments is not None:
            experiments.append(experiment)
        return experiment
    return train.fit(private, 'synthetic', settings=SETTINGS, device='cpu',
                     experiment_factory=factory, ema_factory=SyntheticEMA, **kwargs)


def run_root(private):
    return private.path('runs', 'yolox-synthetic-pilot')


def checkpoint(private):
    return torch.load(run_root(private) / 'checkpoint.pt', weights_only=False, map_location='cpu')


@pytest.mark.parametrize('private_export', [48, 58, 61], indirect=True)
def test_two_epoch_cpu_lifecycle_checkpoint_ledger_masks_metrics(private_export, capsys):
    private = private_export
    experiments = []
    result = fit(private, experiments=experiments)
    assert result['completed'] == 1 and result['epochs'] == 2 and result['steps'] == 4
    root = run_root(private)
    assert not (root / '.active').exists()
    state = checkpoint(private)
    assert set(('model', 'ema', 'optimizer', 'scaler', 'rng', 'wall_clock_seconds',
                'epoch', 'step', 'contract')).issubset(state)
    assert state['epoch'] == 2 and state['ema_updates'] == 4
    assert state['model']['weight'] > 0
    assert len(experiments[0].model.head.seen) == 4
    rows = private.rows('runs.jsonl')
    run = [row for row in rows if row['run_id'] == root.name]
    assert len(run) == 1
    assert run[0]['codes'] == ['M21'] and run[0]['video_sha256'] == ['c' * 64]
    assert run[0]['site_ids'] == ['synthetic-site']
    assert private.read_json(root / 'status.json')['state'] == 'completed'
    model = private.read_json(root / 'model.json')
    num_classes = len(state['contract']['categories'])
    assert model['input_color'] == 'BGR' and model['num_classes'] == num_classes
    assert model['outputs'] == num_classes and len(model['classes']) == num_classes
    assert model['output_contract'] == (
        f'decoded cx,cy,w,h,objectness,{num_classes} class probabilities')
    assert state['contract']['settings']['bg_cls_weight'] == 1 / num_classes
    metrics = private.read_json(root / 'metrics.json')
    assert set(metrics['scores']) == {'obj_cls', 'cls'}
    assert (root / 'metrics.md').is_file()
    printed = capsys.readouterr().out
    assert str(private.root) not in printed and 'M21' not in printed
    events = [json.loads(line) for line in printed.splitlines()]
    assert sum(event['kind'] == 'epoch' for event in events) == 2


def test_projected_stop_then_resume_restores_progress_and_single_ledger_row(private_export):
    private = private_export
    clock = Clock()

    def evaluator(*args, **kwargs):
        report = train.evaluate_dataset(*args, bootstrap=0, **kwargs)
        clock.now = 6000
        return report

    first = fit(private, clock=clock, evaluator=evaluator)
    assert first['stopped'] == 1 and first['epochs'] == 1 and first['steps'] == 2
    assert private.read_json(run_root(private) / 'status.json')['reason'] == 'projected_overrun'
    first_weight = checkpoint(private)['model']['weight'].clone()
    resumed = fit(private, resume=True, clock=Clock())
    assert resumed['completed'] == 1 and resumed['epochs'] == 2 and resumed['steps'] == 4
    state = checkpoint(private)
    assert state['ema_updates'] == 4 and state['wall_clock_seconds'] >= 6000
    assert state['model']['weight'] > first_weight
    assert sum(row['run_id'] == run_root(private).name for row in private.rows('runs.jsonl')) == 1


def test_forget_after_epoch_one_stops_before_next_epoch(private_export):
    private = private_export

    def evaluator(*args, **kwargs):
        private.append_row('forgotten.jsonl', dict(code='M21', video_sha256=['c' * 64]))
        return {}

    result = fit(private, evaluator=evaluator)
    assert result['stopped'] == 1 and result['epochs'] == 1 and result['steps'] == 2
    assert private.read_json(run_root(private) / 'status.json')['reason'] == 'export_unavailable_or_forgotten'
    assert (run_root(private) / 'checkpoint.pt').is_file()
    assert not (run_root(private) / '.active').exists()


def test_initialization_error_cleans_active_and_records_only_error_type(private_export):
    def unavailable(*args, **kwargs):
        raise RuntimeError('synthetic-private-do-not-print')

    result = train.fit(private_export, 'synthetic', device='cpu', settings=SETTINGS,
                       experiment_factory=unavailable)
    assert result['stopped'] == 1
    status = private_export.read_json(run_root(private_export) / 'status.json')
    assert status['error_type'] == 'RuntimeError' and status['reason'] == 'error'
    assert 'synthetic-private' not in json.dumps(status)
    assert not (run_root(private_export) / '.active').exists()


@pytest.mark.parametrize('kind', ['corrupt', 'mismatch'])
def test_failed_resume_preserves_original_checkpoint(private_export, kind):
    private = private_export
    assert fit(private)['completed'] == 1
    path = run_root(private) / 'checkpoint.pt'
    if kind == 'corrupt':
        path.write_bytes(b'synthetic-invalid-checkpoint')
    else:
        state = checkpoint(private)
        state['contract']['settings']['seed'] += 1
        torch.save(state, path)
    original = path.read_bytes()
    previous = private.read_json(run_root(private) / 'status.json')
    previous['wall_clock_seconds'] = 900
    private.write_json(run_root(private) / 'status.json', previous)
    result = fit(private, resume=True)
    assert result['stopped'] == 1
    assert path.read_bytes() == original
    status = private.read_json(run_root(private) / 'status.json')
    assert status['reason'] == 'error' and status['wall_clock_seconds'] >= 900
    assert not (run_root(private) / '.active').exists()


def test_partial_epoch_stop_keeps_boundary_checkpoint_separate(private_export):
    private = private_export
    clock, calls = Clock(), []

    def temperature():
        calls.append(1)
        # Epoch admission + first step pass, then stop before second update.
        if len(calls) == 3:
            clock.now = 3 * 3600
        return 0

    result = fit(private, clock=clock, temperature=temperature)
    assert result['stopped'] == 1 and result['epochs'] == 0 and result['steps'] == 2
    boundary = checkpoint(private)
    stopped = torch.load(run_root(private) / 'stop-checkpoint.pt', weights_only=False)
    assert boundary['epoch'] == boundary['step'] == 0
    assert stopped['epoch'] == 0 and stopped['step'] == 2
    assert boundary['model']['weight'] == 0
    assert stopped['model']['weight'] > 0


def test_nonfinite_streak_crosses_epoch_boundary(private_export):
    result = train.fit(private_export, 'synthetic', settings=SETTINGS, device='cpu',
        experiment_factory=lambda *args, **kwargs: SyntheticExperiment(nonfinite=True),
        ema_factory=SyntheticEMA, evaluator=lambda *args, **kwargs: {})
    assert result['stopped'] == 1 and result['steps'] == 3
    assert private_export.read_json(run_root(private_export) / 'status.json')['reason'] == 'nonfinite_loss'
    assert (run_root(private_export) / 'stop-checkpoint.pt').is_file()


@pytest.mark.parametrize('reason', ['disk_space', 'wall_clock', 'export_unavailable_or_forgotten'])
def test_stop_policy_immediate_reasons(reason):
    clock = Clock()
    policy = train.StopPolicy(100, clock=clock)
    options = {}
    if reason == 'disk_space':
        options['free_bytes'] = 20 * 1024 ** 3 - 1
    elif reason == 'wall_clock':
        clock.now = 100
    else:
        options['export_valid'] = False
    assert policy.check(**options) == reason


def test_stop_policy_nan_streak_and_temperature_duration_reset():
    clock = Clock()
    policy = train.StopPolicy(10000, clock=clock)
    assert policy.check(finite=False) is None
    assert policy.check(finite=False) is None
    assert policy.check(finite=True) is None
    for _ in range(2):
        assert policy.check(finite=False) is None
    assert policy.check(finite=False) == 'nonfinite_loss'
    policy = train.StopPolicy(10000, clock=clock)
    assert policy.check(temperature=86) is None
    clock.now = 299
    assert policy.check(temperature=86) is None
    assert policy.check(temperature=85) is None
    clock.now = 300
    assert policy.check(temperature=86) is None
    clock.now = 600
    assert policy.check(temperature=86) == 'gpu_temperature'


def test_projection_prior_wall_time_and_rng_roundtrip():
    clock = Clock()
    policy = train.StopPolicy(100, prior_seconds=10, clock=clock)
    clock.now = 41
    assert policy.elapsed == 51
    assert policy.projected_overrun(1, 2)
    assert not policy.projected_overrun(2, 2)
    train.seed_all(91)
    state = train.rng_state()
    expected = (random.random(), np.random.random(), torch.rand(3))
    train.restore_rng(state)
    assert random.random() == expected[0]
    assert np.random.random() == expected[1]
    assert torch.equal(torch.rand(3), expected[2])


def test_offline_socket_guard_before_any_connection():
    with offline():
        with pytest.raises(PrivacyError, match='NetworkDisabled'):
            socket.create_connection(('127.0.0.1', 9))
        with socket.socket() as connection:
            with pytest.raises(PrivacyError, match='NetworkDisabled'):
                connection.connect(('127.0.0.1', 9))


def test_active_lock_and_eval_training_path_fail_closed(private_export):
    private = private_export
    with pytest.raises(ValueError, match='InvalidRunName'):
        train.fit(private, 'eval/synthetic', settings=SETTINGS, device='cpu')
    root = private.mkdir('runs', 'yolox-synthetic-pilot')
    private.write_text(root / '.active', str(os.getpid()))
    with pytest.raises(ValueError, match='ActiveRun'):
        fit(private, resume=True)


@pytest.mark.skipif(not torch.cuda.is_available() or not Path(os.environ.get(
    'RENODA_YOLOX_ROOT', '~/renoda/YOLOX')).expanduser().is_dir(),
    reason='requires external pinned YOLOX and CUDA; orchestrator runs synthetic smoke')
def test_real_yolox_cuda_two_epoch_synthetic_smoke(private_export):
    options = dict(SETTINGS, input_size=(64, 64), batch_size=2)
    result = train.fit(private_export, 'synthetic', settings=options, device='cuda',
                       temperature=lambda: 0)
    assert result['completed'] == 1 and result['epochs'] == 2
    assert (run_root(private_export) / 'checkpoint.pt').is_file()
    assert (run_root(private_export) / 'metrics.json').is_file()
    events = [json.loads(line) for line in (run_root(private_export) / 'events.jsonl').read_text().splitlines()]
    losses = [event['loss'] for event in events if event['kind'] == 'step']
    assert losses and all(value is not None and np.isfinite(value) for value in losses)


@pytest.mark.parametrize('private_export', [48, 58, 61], indirect=True)
@pytest.mark.parametrize('kind', ['count', 'duplicate_name', 'duplicate_id', 'val_order'])
def test_export_class_contract_mismatch_fails_closed(private_export, kind):
    path = private_export.path('exports', 'synthetic', 'train.json')
    payload = private_export.read_json(path)
    if kind == 'count':
        payload['categories'].pop()
    elif kind == 'duplicate_name':
        payload['categories'][-1]['name'] = payload['categories'][0]['name']
    elif kind == 'duplicate_id':
        payload['categories'][-1]['id'] = payload['categories'][0]['id']
    else:
        path = private_export.path('exports', 'synthetic', 'val.json')
        payload['categories'].reverse()
    private_export.write_json(path, payload)
    if kind != 'val_order':
        private_export.write_json(private_export.path('exports', 'synthetic', 'val.json'), payload)
    if kind == 'duplicate_name':
        manifest_path = private_export.path('exports', 'synthetic', 'export.json')
        manifest = private_export.read_json(manifest_path)
        manifest['classes'] = [category['name'] for category in payload['categories']]
        manifest['class_list_sha256'] = train.digest(manifest['classes'])
        private_export.write_json(manifest_path, manifest)
    with pytest.raises(ValueError, match='TrainingClassContractMismatch'):
        train.exported(private_export, 'synthetic')
