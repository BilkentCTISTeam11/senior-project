"""Synthetic lifecycle regressions for the pre-pilot review corrections."""

import contextlib
import json

import pytest
from test_train import SETTINGS, Clock, SyntheticEMA, SyntheticExperiment, checkpoint, run_root
from test_train import private_export as private_export  # noqa: F401

from renoda_train import train


def fit(private, *, options=None, **kwargs):
    return train.fit(private, 'synthetic', device='cpu',
        settings=dict(SETTINGS, **(options or {})),
        experiment_factory=kwargs.pop('experiment_factory', lambda *a, **k: SyntheticExperiment()),
        ema_factory=SyntheticEMA, evaluator=kwargs.pop('evaluator', lambda *a, **k: {}), **kwargs)


def status(private):
    return private.read_json(run_root(private) / 'status.json')


def test_busy_lock_retries_then_acquires_without_repeating_body(monkeypatch):
    clock, attempts, sleeps, bodies = Clock(), [], [], []

    @contextlib.contextmanager
    def contested(private):
        attempts.append(1)
        if len(attempts) < 3:
            raise ValueError('PipelineBusy')
        yield

    def sleep(seconds):
        sleeps.append(seconds)
        clock.now += seconds

    monkeypatch.setattr(train, 'pipeline_lock', contested)
    with train.retry_pipeline_lock(object(), timeout=10, clock=clock, sleep=sleep) as acquired:
        assert acquired is True
        bodies.append(1)
    assert len(attempts) == 3 and len(sleeps) == 2 and bodies == [1]
    assert all(seconds > 0 for seconds in sleeps)


def test_busy_lock_timeout_is_bounded_and_yields_deferred(monkeypatch):
    clock, attempts = Clock(), []

    @contextlib.contextmanager
    def busy(private):
        attempts.append(1)
        raise ValueError('PipelineBusy')
        yield

    def sleep(seconds):
        clock.now += seconds

    monkeypatch.setattr(train, 'pipeline_lock', busy)
    with train.retry_pipeline_lock(object(), timeout=4, clock=clock, sleep=sleep) as acquired:
        assert acquired is False
    assert clock.now == 4 and 1 < len(attempts) < 20


@pytest.mark.parametrize('message', ['OtherError', 'PipelineBusy extra'])
def test_lock_retry_does_not_hide_other_errors(monkeypatch, message):
    @contextlib.contextmanager
    def broken(private):
        raise ValueError(message)
        yield

    monkeypatch.setattr(train, 'pipeline_lock', broken)
    with pytest.raises(ValueError, match=message):
        with train.retry_pipeline_lock(object(), sleep=lambda seconds: pytest.fail('must not retry')):
            pytest.fail('must not acquire')


def test_epoch_check_defers_exhausted_busy_lock_instead_of_invalid_export(private_export, monkeypatch):
    @contextlib.contextmanager
    def exhausted(private, **kwargs):
        yield False

    monkeypatch.setattr(train, 'retry_pipeline_lock', exhausted)
    monkeypatch.setattr(train, 'exported', lambda *a, **k: pytest.fail('deferred check read export'))
    assert train.check_epoch_export(private_export, 'synthetic', 'unused', 'run') is None


def test_epoch_check_invalid_export_still_returns_false(private_export):
    private_export.append_row('runs.jsonl', dict(run_id='synthetic-run', tainted=False))
    assert train.check_epoch_export(private_export, 'synthetic', 'wrong-hash', 'synthetic-run') is False


@pytest.mark.parametrize('failure', ['busy', 'other'])
def test_cleanup_failure_records_pending_and_never_raises_after_status(private_export, monkeypatch, failure):
    @contextlib.contextmanager
    def unavailable(private, **kwargs):
        if failure == 'other':
            raise OSError('synthetic-sensitive-cleanup-path')
        yield False

    monkeypatch.setattr(train, 'check_epoch_export', lambda *a, **k: True)
    monkeypatch.setattr(train, 'retry_pipeline_lock', unavailable)
    result = fit(private_export)
    assert result['completed'] == 1
    value = status(private_export)
    assert value['state'] == 'completed' and value['cleanup_pending'] is True
    assert (run_root(private_export) / '.active').exists()
    assert 'synthetic-sensitive' not in json.dumps(value)


def test_deferred_epoch_checks_keep_training(private_export, monkeypatch):
    calls = []

    def deferred(*args, **kwargs):
        calls.append(1)
        return None

    monkeypatch.setattr(train, 'check_epoch_export', deferred)
    result = fit(private_export)
    assert result['completed'] == 1 and result['epochs'] == 2 and len(calls) == 2
    assert not (run_root(private_export) / '.active').exists()


def test_evaluation_failure_records_type_and_count_and_training_continues(private_export, capsys):
    def broken(*args, **kwargs):
        raise RuntimeError('synthetic-sensitive-evaluation-path')

    result = fit(private_export, options=dict(epochs=3, eval_interval=2), evaluator=broken)
    assert result['completed'] == 1 and result['epochs'] == 3 and result['steps'] == 6
    value = status(private_export)
    assert value['evaluation_failures'] == 3 and value['evaluation_error_type'] == 'RuntimeError'
    assert 'synthetic-sensitive' not in json.dumps(value) + capsys.readouterr().out
    assert checkpoint(private_export)['epoch'] == 3


def test_evaluator_training_stop_preserves_stop_semantics(private_export):
    def stopped(*args, **kwargs):
        raise train.TrainingStop('wall_clock')

    result = fit(private_export, evaluator=stopped)
    value = status(private_export)
    assert result['stopped'] == 1 and result['epochs'] == 1
    assert value['reason'] == 'wall_clock' and value.get('evaluation_failures', 0) == 0
    assert (run_root(private_export) / 'stop-checkpoint.pt').is_file()


def set_manifest_taint(private, value):
    path = private.path('exports', 'synthetic', 'export.json')
    manifest = private.read_json(path)
    manifest['tainted'] = value
    private.write_json(path, manifest)


def test_tainted_val_requires_explicit_flag_records_flag_and_protects_resume(private_export):
    private = private_export
    set_manifest_taint(private, dict(val_same_site=True))
    with pytest.raises(ValueError):
        train.exported(private, 'synthetic')
    assert fit(private, allow_tainted_val=True)['completed'] == 1
    row = [row for row in private.rows('runs.jsonl') if row['run_id'] == run_root(private).name][0]
    assert row['allow_tainted_val'] is True
    assert status(private)['allow_tainted_val'] is True
    assert checkpoint(private)['contract']['settings']['allow_tainted_val'] is True
    with pytest.raises(ValueError):
        fit(private, resume=True, allow_tainted_val=False)


def test_allow_tainted_flag_is_immutable_resume_contract_even_if_untainted(private_export):
    assert fit(private_export)['completed'] == 1
    original = (run_root(private_export) / 'checkpoint.pt').read_bytes()
    with pytest.raises(ValueError, match='RunProvenanceMismatch'):
        fit(private_export, resume=True, allow_tainted_val=True)
    assert (run_root(private_export) / 'checkpoint.pt').read_bytes() == original


@pytest.mark.parametrize('taint', [True, dict(other=True), dict(val_same_site=1),
                                 dict(val_same_site=True, other=False)])
def test_flag_cannot_override_unknown_or_legacy_taint(private_export, taint):
    set_manifest_taint(private_export, taint)
    with pytest.raises(ValueError):
        train.exported(private_export, 'synthetic', allow_tainted_val=True)


@pytest.mark.parametrize('reason', ['ledger_tainted', 'forgotten_code', 'forgotten_hash'])
def test_flag_never_overrides_tainted_ledger_or_forgotten_data(private_export, reason):
    private = private_export
    set_manifest_taint(private, dict(val_same_site=True))
    if reason == 'ledger_tainted':
        rows = private.rows('runs.jsonl')
        rows[0]['tainted'] = True
        private.write_rows('runs.jsonl', rows)
    else:
        private.append_row('forgotten.jsonl', dict(code='M21' if reason == 'forgotten_code' else 'M60',
            video_sha256=[] if reason == 'forgotten_code' else ['c' * 64]))
    with pytest.raises(ValueError):
        train.exported(private, 'synthetic', allow_tainted_val=True)


@pytest.mark.parametrize('epochs,interval,expected', [
    (6, 2, [1000, 1000, 1000, None]),
    (4, 1, [1000, 1000, 1000, None]),
    (1, 1, [None])])
def test_epoch_one_interval_subset_then_final_full_without_duplicate(
        private_export, epochs, interval, expected):
    subsets = []

    def evaluator(*args, **kwargs):
        subsets.append(kwargs['subset_size'])
        return {}

    result = fit(private_export, options=dict(epochs=epochs, eval_interval=interval), evaluator=evaluator)
    assert result['completed'] == 1
    assert subsets == expected


def test_projection_cost_formula_counts_unique_intermediate_epochs_and_overhead():
    assert train.projected_runtime(10, 20, 10, 5, 2000, 1000, overhead=7) == 187
    # Epoch 1 is already an interval evaluation; it must not be counted twice.
    assert train.projected_runtime(10, 20, 4, 1, 2000, 1000) == 140


@pytest.mark.parametrize('limit,completed', [(150, False), (200, True)])
def test_projection_includes_measured_subset_and_scaled_full_eval_cost(private_export, limit, completed):
    private, clock, subsets = private_export, Clock(), []
    path = private.path('exports', 'synthetic', 'val.json')
    validation = private.read_json(path)
    validation['images'] = [dict(validation['images'][0], id=index) for index in range(2000)]
    validation['annotations'] = []
    private.write_json(path, validation)

    def factory(*args, **kwargs):
        experiment = SyntheticExperiment()

        def advance(module, args, result):
            clock.now += 5  # Two batches = 10 seconds per training epoch.

        experiment.model.register_forward_hook(advance)
        return experiment

    def evaluator(*args, **kwargs):
        subsets.append(kwargs['subset_size'])
        clock.now += 40 if kwargs['subset_size'] is None else 20
        return {}

    result = fit(private, options=dict(epochs=10, eval_interval=5, wall_clock_hours=limit / 3600),
                 experiment_factory=factory, evaluator=evaluator, clock=clock)
    # 100 train seconds + 2*20 subset seconds (epochs 1,5) + 40 full = 180.
    assert status(private)['projected_wall_clock_seconds'] == 180
    assert status(private)['evaluation_cost_estimated'] is True
    assert bool(result['completed']) is completed
    if completed:
        assert result['epochs'] == 10 and subsets == [1000, 1000, None]
    else:
        assert result['epochs'] == 1 and status(private)['reason'] == 'projected_overrun'
