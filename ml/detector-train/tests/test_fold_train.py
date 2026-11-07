"""DETECTOR-FOLDS-01 Part B: fold export acceptance, test-split evaluation. Synthetic only."""

import builtins
from pathlib import Path

import pytest
import torch
from renoda_data.privacy import PrivateRoot
from test_train import SyntheticExperiment, fit, run_root
from test_train import private_export as private_export  # noqa: F401

from renoda_train import evaluate, train

SHA = 'd' * 64
CODES = dict(train=['M01'], val=['M02'], test=['M03', 'M04', 'M05', 'M06'])


def make_fold(private, tainted=..., fold=None, row=None):
    """Turn the plain synthetic export into a fold export (what the exporter writes)."""
    folder = private.path('exports', 'synthetic')
    manifest = private.read_json(folder / 'export.json')
    manifest.update(codes=CODES, tainted=dict(val_same_site=True, test_same_site=True, reason='fold-cv') if tainted is ... else tainted,
                    fold=fold or dict(manifest_id='folds-2026-11-v1', manifest_sha256=SHA, fold_id='f1',
                                      seed=1, algorithm='folds-algo-v1', group_split={}))
    private.write_json(folder / 'export.json', manifest)
    train_json = private.read_json(folder / 'val.json')
    images = [dict(image, id=i + 1, code=f'M0{i + 3}', domain='store-fold-test')
              for i, image in enumerate(train_json['images'])]
    annotations = [dict(a, id=a['image_id'] + 1, image_id=a['image_id'] + 1) for a in train_json['annotations']]
    private.write_json(folder / 'test.json', dict(train_json, images=images, annotations=annotations))
    rows = [r for r in private.rows('runs.jsonl') if r['run_id'] != 'export:synthetic']
    private.write_rows('runs.jsonl', rows + [{
        **dict(run_id='export:synthetic', codes=CODES, site_ids=['synthetic-site'], video_sha256=['c' * 64],
               tainted=False, fold_id='f1', fold_manifest_sha256=SHA), **(row or {})}])
    return private


@pytest.fixture
def fold_export(private_export):  # noqa: F811
    return make_fold(private_export)


def test_fold_taint_accepted_without_flag(fold_export):
    _, manifest, row, _, _ = train.exported(fold_export, 'synthetic')
    assert manifest['codes'] == CODES and row['fold_id'] == 'f1'


@pytest.mark.parametrize('tainted', [
    dict(val_same_site=True, test_same_site=True, reason='other'),
    dict(val_same_site=True, test_same_site=True),
    dict(val_same_site=True, test_same_site=True, reason='fold-cv', extra=True),
    dict(val_same_site='yes', test_same_site=True, reason='fold-cv'),
    False])
def test_fold_taint_shape_rejected(private_export, tainted):  # noqa: F811
    make_fold(private_export, tainted=tainted)
    with pytest.raises(ValueError, match='InvalidValidationTaint'):
        train.exported(private_export, 'synthetic', allow_tainted_val=True)


@pytest.mark.parametrize('fold', [dict(manifest_sha256='G' * 64, fold_id='f1'),
                                  dict(manifest_sha256='d' * 63, fold_id='f1'),
                                  dict(manifest_sha256=SHA)])
def test_fold_block_rejected(private_export, fold):  # noqa: F811
    make_fold(private_export, fold=fold)
    with pytest.raises(ValueError, match='InvalidValidationTaint'):
        train.exported(private_export, 'synthetic')


def test_fold_requires_all_three_json_files(fold_export):
    fold_export.path('exports', 'synthetic', 'test.json').unlink()
    with pytest.raises(ValueError, match='InvalidValidationTaint'):
        train.exported(fold_export, 'synthetic')


@pytest.mark.parametrize('row', [dict(fold_id='f2'), dict(fold_manifest_sha256='e' * 64),
                                 dict(codes=dict(CODES, test=['M03']))])
def test_fold_ledger_mismatch(private_export, row):  # noqa: F811
    make_fold(private_export, row=row)
    with pytest.raises(ValueError, match='FoldLedgerMismatch|ExportLedgerMismatch'):
        train.exported(private_export, 'synthetic')


def test_fold_ledger_hash_and_missing_fold_id(private_export):  # noqa: F811
    make_fold(private_export)
    train.exported(private_export, 'synthetic')
    for key in ('fold_id', 'fold_manifest_sha256'):
        rows = private_export.rows('runs.jsonl')
        saved = rows[-1].pop(key)
        private_export.write_rows('runs.jsonl', rows)
        with pytest.raises(ValueError, match='FoldLedgerMismatch'):
            train.exported(private_export, 'synthetic')
        rows[-1][key] = saved
        private_export.write_rows('runs.jsonl', rows)


def test_fold_id_in_ledger_without_fold_block_rejected(private_export):  # noqa: F811
    rows = private_export.rows('runs.jsonl')
    rows[-1]['fold_id'] = 'f1'
    private_export.write_rows('runs.jsonl', rows)
    with pytest.raises(ValueError, match='FoldLedgerMismatch'):
        train.exported(private_export, 'synthetic')


def test_plain_val_same_site_still_needs_flag(private_export):  # noqa: F811
    path = private_export.path('exports', 'synthetic', 'export.json')
    manifest = private_export.read_json(path)
    for tainted in (dict(val_same_site=True), dict(val_same_site=True, test_same_site=True, reason='fold-cv')):
        private_export.write_json(path, dict(manifest, tainted=tainted))
        if len(tainted) == 1:
            with pytest.raises(ValueError, match='TaintedValidation'):
                train.exported(private_export, 'synthetic')
            train.exported(private_export, 'synthetic', allow_tainted_val=True)
        else:  # fold-style keys without a fold block are an unknown taint, even with the flag
            with pytest.raises(ValueError, match='InvalidValidationTaint'):
                train.exported(private_export, 'synthetic', allow_tainted_val=True)


def test_fit_never_opens_test_json_and_records_fold(fold_export, monkeypatch):
    seen = []
    real_open, real_read_text, real_path_open = builtins.open, Path.read_text, Path.open
    real_read_json = PrivateRoot.read_json

    def spy(path):
        seen.append(str(path))

    monkeypatch.setattr(builtins, 'open', lambda f, *a, **k: (spy(f), real_open(f, *a, **k))[1])
    monkeypatch.setattr(Path, 'read_text', lambda self, *a, **k: (spy(self), real_read_text(self, *a, **k))[1])
    monkeypatch.setattr(Path, 'open', lambda self, *a, **k: (spy(self), real_path_open(self, *a, **k))[1])
    monkeypatch.setattr(PrivateRoot, 'read_json', lambda self, *p, **k: (spy(Path(*p)), real_read_json(self, *p, **k))[1])
    assert fit(fold_export)['completed'] == 1
    assert seen and not any(name.endswith('test.json') for name in seen)
    row = next(r for r in fold_export.rows('runs.jsonl') if r['run_id'] == 'yolox-synthetic-pilot')
    assert row['fold_id'] == 'f1' and row['fold_manifest_sha256'] == SHA and row['codes'] == CODES


def test_check_epoch_export_applies_fold_rule(fold_export):
    fit(fold_export)
    sha = train.exported(fold_export, 'synthetic')[-1]
    assert train.check_epoch_export(fold_export, 'synthetic', sha, 'yolox-synthetic-pilot') is True
    rows = fold_export.rows('runs.jsonl')
    export_row = next(r for r in rows if r['run_id'] == 'export:synthetic')
    export_row['fold_id'] = 'f9'
    fold_export.write_rows('runs.jsonl', rows)
    assert train.check_epoch_export(fold_export, 'synthetic', sha, 'yolox-synthetic-pilot') is False


# ---- evaluate --split test -------------------------------------------------------------------

def factory(num_classes, **options):
    return SyntheticExperiment(num_classes=num_classes)


def run_test_split(private, **kwargs):
    return train.evaluate_run(private, 'yolox-synthetic-pilot', 'test', device='cpu',
                              experiment_factory=factory, **kwargs)


def test_test_split_writes_under_run_and_marks_evaluated(fold_export):
    fit(fold_export)
    result = run_test_split(fold_export)
    folder = run_root(fold_export) / 'test'
    assert result['score_definitions'] == 2
    assert (folder / 'metrics.json').is_file() and (folder / 'metrics.md').is_file()
    assert (folder / '.evaluated').is_file() and not (folder / '.evaluating').exists()
    split = fold_export.read_json(folder / 'metrics.json')['scores']['obj_cls']['splits']['store-test']
    assert split['mean_ap50_95'] is not None and 'mean_ap50_ok_classes' in split
    with pytest.raises(ValueError, match='TestAlreadyEvaluated'):
        run_test_split(fold_export)


def test_val_split_of_fold_run_uses_iou_sweep(fold_export):
    fit(fold_export)
    train.evaluate_run(fold_export, 'yolox-synthetic-pilot', 'val', device='cpu', experiment_factory=factory)
    metrics = fold_export.read_json(run_root(fold_export) / 'metrics.json')
    domains = metrics['scores']['obj_cls']['splits']
    assert all('ap50_95' in d['classes'][0] and 'mean_ap50_95' in d for d in domains.values())


def test_test_split_refuses_non_fold_incomplete_and_active_runs(private_export, monkeypatch):  # noqa: F811
    fit(private_export)
    with pytest.raises(ValueError, match='TestEvaluationNotAllowed'):
        run_test_split(private_export)
    make_fold(private_export)
    rows = private_export.rows('runs.jsonl')
    next(r for r in rows if r['run_id'] == 'yolox-synthetic-pilot')['fold_id'] = 'f1'
    private_export.write_rows('runs.jsonl', rows)
    status = private_export.read_json(run_root(private_export) / 'status.json')
    private_export.write_json(run_root(private_export) / 'status.json', dict(status, state='stopped'))
    with pytest.raises(ValueError, match='TestEvaluationNotAllowed'):
        run_test_split(private_export)
    private_export.write_json(run_root(private_export) / 'status.json', status)
    (run_root(private_export) / '.active').write_text('1')
    with pytest.raises(ValueError, match='TestEvaluationNotAllowed|ActiveRun'):
        run_test_split(private_export)
    assert not (run_root(private_export) / 'test').exists()


def crashing(*args, **kwargs):
    raise RuntimeError('boom')


def test_crash_retry_allowed_then_completes(fold_export):
    fit(fold_export)
    with pytest.raises(RuntimeError):
        run_test_split(fold_export, evaluator=crashing)
    folder = run_root(fold_export) / 'test'
    assert (folder / '.evaluating').is_file() and not (folder / '.evaluated').exists()
    run_test_split(fold_export)
    assert (folder / '.evaluated').is_file() and not (folder / '.evaluating').exists()
    retries = fold_export.rows('test_retries.jsonl')
    assert len(retries) == 1 and retries[0]['retries'] == 1


def test_retry_refused_with_metrics_present(fold_export):
    fit(fold_export)
    with pytest.raises(RuntimeError):
        run_test_split(fold_export, evaluator=crashing)
    (run_root(fold_export) / 'test' / 'metrics.json').write_text('{}')
    with pytest.raises(ValueError, match='TestEvaluationInconsistent'):
        run_test_split(fold_export)


def test_retry_refused_with_changed_checkpoint(fold_export):
    fit(fold_export)
    with pytest.raises(RuntimeError):
        run_test_split(fold_export, evaluator=crashing)
    checkpoint = run_root(fold_export) / 'checkpoint.pt'
    state = torch.load(checkpoint, weights_only=False, map_location='cpu')
    state['ema_updates'] += 1
    torch.save(state, checkpoint)
    with pytest.raises(ValueError, match='TestEvaluationInconsistent'):
        run_test_split(fold_export)


def test_test_split_class_contract_checked(fold_export):
    fit(fold_export)
    path = fold_export.path('exports', 'synthetic', 'test.json')
    payload = fold_export.read_json(path)
    payload['categories'].reverse()
    fold_export.write_json(path, payload)
    with pytest.raises(ValueError, match='EvaluationClassContractMismatch'):
        run_test_split(fold_export)
    assert not (run_root(fold_export) / 'test' / '.evaluating').exists()


def test_evaluator_module_exposes_grid():
    assert evaluate.IOU_GRID[0] == .5 and evaluate.IOU_GRID[-1] == .95 and len(evaluate.IOU_GRID) == 10


def test_home_eval_split_unchanged(private_export):  # noqa: F811
    """eval/<name> keeps the old path: no sweep, no markers, output under eval-<name>."""
    fit(private_export)
    folder = private_export.mkdir('eval', 'home1')
    payload = private_export.read_json(private_export.path('exports', 'synthetic', 'val.json'))
    private_export.write_json(folder / 'val.json', payload)
    seen = {}

    def evaluator(private, model, annotation, output, **kwargs):
        seen.update(annotation=annotation, output=output, **kwargs)
        return dict(scores={})

    train.evaluate_run(private_export, 'yolox-synthetic-pilot', 'eval/home1', device='cpu',
                       experiment_factory=factory, evaluator=evaluator)
    assert seen['annotation'] == folder / 'val.json' and seen['allow_eval'] is True
    assert seen['output'] == run_root(private_export) / 'eval-home1' and 'iou_sweep' not in seen
    assert not (run_root(private_export) / 'test').exists()


def test_test_split_refuses_export_changed_after_training(fold_export):
    fit(fold_export)
    path = fold_export.path('exports', 'synthetic', 'export.json')
    manifest = fold_export.read_json(path)
    fold_export.write_json(path, dict(manifest, note='edited after training'))
    with pytest.raises(ValueError, match='FoldLedgerMismatch'):
        run_test_split(fold_export)
    assert not (run_root(fold_export) / 'test').exists()
    # A changed fold id in the export also fails (ledger row of the export updated to match).
    fold_export.write_json(path, manifest)
    fold_export.write_json(path, dict(manifest, fold=dict(manifest['fold'], fold_id='f9')))
    rows = fold_export.rows('runs.jsonl')
    next(r for r in rows if r['run_id'] == 'export:synthetic')['fold_id'] = 'f9'
    fold_export.write_rows('runs.jsonl', rows)
    with pytest.raises(ValueError, match='FoldLedgerMismatch'):
        run_test_split(fold_export)
    assert not (run_root(fold_export) / 'test').exists()


@pytest.mark.parametrize('body', ['', 'not json', '[]', '{"checkpoint_sha256": 1}', '{"retries": 0}'])
def test_garbage_evaluating_marker_is_inconsistent(fold_export, body):
    fit(fold_export)
    folder = fold_export.mkdir(run_root(fold_export) / 'test')
    (folder / '.evaluating').write_text(body)
    with pytest.raises(ValueError, match='TestEvaluationInconsistent'):
        run_test_split(fold_export)


def test_evaluated_marker_written_before_metrics_md(fold_export):
    fit(fold_export)

    def evaluator(private, model, annotation, output, *, after_metrics, **kwargs):
        private.write_json(output / 'metrics.json', {})
        after_metrics()
        raise RuntimeError('crash before metrics.md')

    private = fold_export
    private.mkdir(run_root(private) / 'test')
    with pytest.raises(RuntimeError):
        run_test_split(private, evaluator=evaluator)
    folder = run_root(private) / 'test'
    assert (folder / '.evaluated').is_file() and not (folder / '.evaluating').exists()
    assert not (folder / 'metrics.md').exists()
    with pytest.raises(ValueError, match='TestAlreadyEvaluated'):
        run_test_split(private)
