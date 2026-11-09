"""DETECTOR-FOLDS-02: pinned pretrained init and paired A/B compare. Synthetic only: no YOLOX, GPU or network."""

import copy
import hashlib
import json
import os
import random
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import torch
from test_train import SETTINGS, SyntheticEMA, SyntheticExperiment, checkpoint, run_root
from test_train import private_export as private_export  # noqa: F401

from renoda_train import cli, evaluate, pretrained, pretrained_registry, train
from renoda_train.pretrained import load_pretrained
from renoda_train.pretrained_registry import (
    PRETRAINED,
    PretrainedDigestMismatch,
    PretrainedFormat,
    PretrainedIncompatible,
    PretrainedUnavailable,
    PretrainedUnpinned,
    UnknownPretrained,
)

GOLDEN_SCRATCH_DIGEST = 'ac963113c92d6d8dcabb06f80a668c392d8fb84fb39fffef2630b0ec9640b3fe'
NAME = 'yolox_s_coco'


class TinyYolox(torch.nn.Module):
    """Backbone conv + BN (with buffers) and a YOLOX-like head with three class-count dependent layers."""

    def __init__(self, classes):
        super().__init__()
        self.backbone = torch.nn.Sequential(torch.nn.Conv2d(3, 4, 1), torch.nn.BatchNorm2d(4))
        self.head = torch.nn.Module()
        self.head.stem = torch.nn.Conv2d(4, 4, 1)
        self.head.cls_preds = torch.nn.ModuleList(torch.nn.Conv2d(4, classes, 1) for _ in range(3))


def randomised(model):
    for tensor in model.state_dict().values():
        if tensor.is_floating_point():
            tensor.copy_(torch.randn_like(tensor))
    return model


def save(path, payload):
    torch.save(payload, path)
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


@pytest.fixture
def weights(tmp_path, monkeypatch):
    root = tmp_path / 'weights'
    root.mkdir()
    monkeypatch.setenv('RENODA_WEIGHTS_ROOT', str(root))

    def place(payload, pin=True):
        sha = save(root / 'yolox_s.pth', payload)
        entry = dict(PRETRAINED[NAME], sha256=sha if pin else pretrained_registry.UNPINNED)
        monkeypatch.setitem(PRETRAINED, NAME, entry)
        return sha
    return place


def source_state():
    return randomised(TinyYolox(80)).state_dict()


# -- 4.1 load path ------------------------------------------------------------------------------

def test_loads_into_65_class_model_skipping_only_cls_preds(weights):
    source = source_state()
    sha = weights({'model': source, 'optimizer': {'state': {}}, 'start_epoch': 7})
    model = TinyYolox(65)
    for layer in model.head.cls_preds:
        torch.nn.init.constant_(layer.bias, -4.6)
    before = copy.deepcopy(model.state_dict())
    report = load_pretrained(model, NAME)
    skipped = sorted(f'head.cls_preds.{i}.{kind}' for i in range(3) for kind in ('weight', 'bias'))
    assert report['skipped'] == skipped and report['sha256'] == sha
    assert report['loaded'] == len(model.state_dict()) - 6 and report['unused'] == 0
    state = model.state_dict()
    assert torch.equal(state['backbone.0.weight'], source['backbone.0.weight'])
    assert torch.equal(state['head.stem.bias'], source['head.stem.bias'])
    for key in skipped:  # The bias init (and the weights) of skipped layers stay as built.
        assert torch.equal(state[key], before[key])


def test_bn_buffers_load(weights):
    source = source_state()
    source['backbone.1.running_mean'].fill_(3.)
    source['backbone.1.running_var'].fill_(2.)
    source['backbone.1.num_batches_tracked'].fill_(11)
    weights({'model': source})
    model = TinyYolox(65)
    load_pretrained(model, NAME)
    state = model.state_dict()
    assert torch.all(state['backbone.1.running_mean'] == 3.) and torch.all(state['backbone.1.running_var'] == 2.)
    assert int(state['backbone.1.num_batches_tracked']) == 11


def test_bare_state_dict_and_extra_entries_load(weights):
    source = source_state()
    weights(dict(source))  # Bare state dict, no 'model' wrapper.
    model = TinyYolox(65)
    assert load_pretrained(model, NAME)['loaded'] > 0
    assert torch.equal(model.backbone[0].weight, source['backbone.0.weight'])
    source = source_state()
    source['unrelated.weight'] = torch.zeros(2)
    weights({'model': source, 'optimizer': {'lr': 1.}, 'start_epoch': 3})
    report = load_pretrained(TinyYolox(65), NAME)
    assert report['unused'] == 1


def test_loader_does_not_consume_rng(weights):
    weights({'model': source_state()})
    model = TinyYolox(65)
    before = (random.getstate(), np.random.get_state(), torch.get_rng_state())
    load_pretrained(model, NAME)
    after = (random.getstate(), np.random.get_state(), torch.get_rng_state())
    assert before[0] == after[0] and torch.equal(before[2], after[2])
    assert all(np.array_equal(x, y) if isinstance(x, np.ndarray) else x == y
               for x, y in zip(before[1], after[1]))


# -- 4.2 digest ---------------------------------------------------------------------------------

def test_digest_mismatch_raises_before_torch_load(weights, monkeypatch):
    weights({'model': source_state()})
    monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME], sha256='0' * 64))

    def boom(*args, **kwargs):
        raise AssertionError('torch.load must not run')
    monkeypatch.setattr(pretrained.torch, 'load', boom)
    with pytest.raises(PretrainedDigestMismatch):
        load_pretrained(TinyYolox(65), NAME)


def test_unknown_unavailable_and_unpinned(weights, monkeypatch, tmp_path):
    with pytest.raises(UnknownPretrained):
        load_pretrained(TinyYolox(65), 'nope')
    weights({'model': source_state()}, pin=False)
    with pytest.raises(PretrainedUnpinned):
        load_pretrained(TinyYolox(65), NAME)
    monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME], sha256='a' * 64))
    monkeypatch.setenv('RENODA_WEIGHTS_ROOT', str(tmp_path / 'empty'))
    with pytest.raises(PretrainedUnavailable):
        load_pretrained(TinyYolox(65), NAME)


@pytest.mark.parametrize('sha', ['UNPINNED', 'A' * 64, 'a' * 63, ''])
def test_pin_must_be_64_lowercase_hex(sha, monkeypatch):
    monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME], sha256=sha))
    with pytest.raises(PretrainedUnpinned):
        pretrained_registry.pinned_sha(NAME)


def test_shipped_registry_is_pinned_to_the_verified_download():
    assert PRETRAINED[NAME]['sha256'] == 'f55ded7181e1b0c13285c56e7790b8f0e8f8db590fe4edb37f0b7f345c913a30'
    assert pretrained_registry.pinned_sha(NAME) == PRETRAINED[NAME]['sha256']


# -- 4.3 incompatible ---------------------------------------------------------------------------

@pytest.mark.parametrize('change', ['missing-backbone', 'wrong-shape', 'missing-cls', 'matching-cls', 'missing-buffer'])
def test_incompatible_checkpoint_raises(weights, change):
    source = source_state()
    if change == 'missing-backbone':
        del source['backbone.0.weight']
    elif change == 'wrong-shape':
        source['backbone.0.weight'] = torch.zeros(5, 3, 1, 1)
    elif change == 'missing-cls':
        del source['head.cls_preds.1.bias']
    elif change == 'matching-cls':
        source = randomised(TinyYolox(65)).state_dict()
    elif change == 'missing-buffer':
        del source['backbone.1.running_var']
    weights({'model': source})
    with pytest.raises(PretrainedIncompatible):
        load_pretrained(TinyYolox(65), NAME)


# -- 4.4 format ---------------------------------------------------------------------------------

class Evil:
    def __reduce__(self):
        return (os.getcwd, ())


@pytest.mark.parametrize('kind', ['non-tensor', 'garbage', 'pickled-object', 'not-a-mapping', 'nonfinite',
                                  'non-str-key'])
def test_bad_format_raises(weights, monkeypatch, kind):
    source = source_state()
    if kind == 'non-tensor':
        payload = {'model': {'backbone.0.weight': 3}}
    elif kind == 'garbage':
        payload = None
    elif kind == 'pickled-object':
        payload = {'model': source, 'extra': Evil()}
    elif kind == 'not-a-mapping':
        payload = [1, 2]
    elif kind == 'nonfinite':
        source['backbone.0.weight'][0, 0, 0, 0] = float('nan')
        payload = {'model': source}
    else:
        payload = {'model': {1: torch.zeros(1)}}
    if kind == 'garbage':
        (Path(os.environ['RENODA_WEIGHTS_ROOT']) / 'yolox_s.pth').write_bytes(b'not a checkpoint')
        monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME],
                            sha256=hashlib.sha256(b'not a checkpoint').hexdigest()))
    else:
        weights(payload)
    with pytest.raises(PretrainedFormat):
        load_pretrained(TinyYolox(65), NAME)


def test_pickle_import_is_rejected_not_executed(weights):
    weights({'model': source_state(), 'extra': Evil()})
    with pytest.raises(PretrainedFormat):
        load_pretrained(TinyYolox(65), NAME)


def test_registry_module_is_torch_free():
    src = Path(__file__).resolve().parents[1] / 'src'
    code = 'import sys, renoda_train.pretrained_registry as r; assert "torch" not in sys.modules, "torch"; ' \
           'print(sorted(r.PRETRAINED))'
    run = subprocess.run([sys.executable, '-I', '-c', code], capture_output=True, text=True,
                         env=dict(os.environ, PYTHONPATH=str(src)))
    assert run.returncode == 0, run.stderr


# -- 4.5 contract and fit -----------------------------------------------------------------------

def pin(monkeypatch, sha='a' * 64):
    monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME], sha256=sha))


class Recorder:
    def __init__(self, events):
        self.events, self.calls = events, 0

    def __call__(self, model, name):
        self.calls += 1
        self.events.append('load')
        with torch.no_grad():
            model.weight.fill_(5.)
        self.ids = [id(p) for p in model.parameters()]
        return dict(loaded=1, skipped=['head.cls_preds.0.bias'], unused=2, sha256='a' * 64)


def init_fit(private, events=None, loader=None, **kwargs):
    events = [] if events is None else events

    def factory(num_classes, **options):
        events.append('get_model')
        return SyntheticExperiment(num_classes=num_classes)

    def ema_factory(model):
        events.append('ema')
        return SyntheticEMA(model)
    loader = loader or Recorder(events)
    kwargs.setdefault('run_suffix', 'pre-v1')
    kwargs.setdefault('init', NAME)
    result = train.fit(private, 'synthetic', settings=SETTINGS, device='cpu', experiment_factory=factory,
                       ema_factory=ema_factory, pretrained_loader=loader, **kwargs)
    return result, events, loader


def init_root(private):
    return private.path('runs', 'yolox-synthetic-pilot-pre-v1')


def test_scratch_contract_digest_is_unchanged(private_export):
    from test_train import fit
    fit(private_export)
    contract = checkpoint(private_export)['contract']
    assert 'init' not in contract['settings']
    assert train.digest(contract) == GOLDEN_SCRATCH_DIGEST
    row = [r for r in private_export.rows('runs.jsonl') if r['run_id'] == run_root(private_export).name][0]
    assert row['config_sha256'] == GOLDEN_SCRATCH_DIGEST and 'init' not in row


def test_init_requires_run_suffix_and_pin_before_any_write(private_export, monkeypatch):
    pin(monkeypatch)
    with pytest.raises(ValueError, match='InitRequiresRunSuffix'):
        init_fit(private_export, run_suffix=None)
    monkeypatch.setitem(PRETRAINED, NAME, dict(PRETRAINED[NAME], sha256='UNPINNED'))
    before = list(private_export.rows('runs.jsonl'))
    with pytest.raises(PretrainedUnpinned):
        init_fit(private_export)
    with pytest.raises(UnknownPretrained):
        init_fit(private_export, init='nope')
    assert not init_root(private_export).exists()
    assert list(private_export.rows('runs.jsonl')) == before


def test_init_run_digest_differs_and_is_recorded(private_export, monkeypatch):
    pin(monkeypatch)
    result, _, loader = init_fit(private_export)
    assert result['completed'] == 1
    state = torch.load(init_root(private_export) / 'checkpoint.pt', weights_only=False, map_location='cpu')
    contract = state['contract']
    assert contract['settings']['init'] == dict(name=NAME, sha256='a' * 64)
    assert train.digest(contract) != GOLDEN_SCRATCH_DIGEST
    row = [r for r in private_export.rows('runs.jsonl') if r['run_id'] == init_root(private_export).name][0]
    assert row['init'] == dict(name=NAME, sha256='a' * 64) and row['config_sha256'] == train.digest(contract)
    report = dict(loaded=1, skipped=['head.cls_preds.0.bias'], unused=2, sha256='a' * 64)
    assert private_export.read_json(init_root(private_export) / 'model.json')['init_report'] == report
    assert private_export.read_json(init_root(private_export) / 'status.json')['init_report'] == report


def test_loader_order_once_ema_and_optimizer(private_export, monkeypatch):
    pin(monkeypatch)
    result, events, loader = init_fit(private_export)
    assert events[:3] == ['get_model', 'load', 'ema'] and events.count('load') == 1 and loader.calls == 1
    # The EMA is created from the loaded model, and the optimizer owns the same parameter objects.
    seen, optimizers = [], []

    class Experiment(SyntheticExperiment):
        def get_optimizer(self, batch_size):
            optimizers.append(super().get_optimizer(batch_size))
            return optimizers[-1]

    def ema_factory(model):
        seen.append((float(model.weight.detach()), [id(p) for p in model.parameters()]))
        return SyntheticEMA(model)
    recorder = Recorder([])
    train.fit(private_export, 'synthetic', settings=SETTINGS, device='cpu', run_suffix='second', init=NAME,
              experiment_factory=lambda n, **o: Experiment(num_classes=n), ema_factory=ema_factory,
              pretrained_loader=recorder)
    assert seen[0][0] == 5. and seen[0][1] == recorder.ids
    assert [id(p) for p in optimizers[0].param_groups[0]['params']] == recorder.ids


def test_resume_does_not_load_and_requires_the_same_init(private_export, monkeypatch):
    pin(monkeypatch)
    clock_state = {}
    first, events, loader = init_fit(private_export, clock=lambda: clock_state.setdefault('t', 0.))
    assert loader.calls == 1
    before = private_export.read_json(init_root(private_export) / 'model.json')['init_report']
    # Resume with the init: contract matches, the loader is not called, the report is preserved.
    _, events, loader = init_fit(private_export, resume=True)
    assert loader.calls == 0 and 'load' not in events
    assert private_export.read_json(init_root(private_export) / 'model.json')['init_report'] == before
    assert private_export.read_json(init_root(private_export) / 'status.json')['init_report'] == before
    # Resume without the init: provenance mismatch.
    from test_train import fit
    with pytest.raises(ValueError, match='RunProvenanceMismatch'):
        fit(private_export, run_suffix='pre-v1', resume=True)


def test_resume_contract_mismatch_still_raises(private_export, monkeypatch):
    pin(monkeypatch)
    init_fit(private_export)
    path = init_root(private_export) / 'checkpoint.pt'
    state = torch.load(path, weights_only=False, map_location='cpu')
    state['contract']['settings']['init']['sha256'] = 'b' * 64
    torch.save(state, path)
    result, _, loader = init_fit(private_export, resume=True)
    assert result['stopped'] == 1 and loader.calls == 0
    status = private_export.read_json(init_root(private_export) / 'status.json')
    assert status['reason'] == 'error' and status['error_type'] == 'ValueError'


def test_loader_failure_is_recorded_as_error(private_export, monkeypatch):
    pin(monkeypatch)

    def failing(model, name):
        raise PretrainedDigestMismatch('PretrainedDigestMismatch')
    result, _, _ = init_fit(private_export, loader=failing)
    assert result['stopped'] == 1
    status = private_export.read_json(init_root(private_export) / 'status.json')
    assert status['reason'] == 'error' and status['error_type'] == 'PretrainedDigestMismatch'


# -- 4.7 / 9.6 CLI ------------------------------------------------------------------------------

def fake_private(monkeypatch):
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: SimpleNamespace(startup=lambda: None))


def test_cli_init_is_passed_to_fit(monkeypatch, capsys):
    fake_private(monkeypatch)
    calls = []
    monkeypatch.setattr(train, 'fit', lambda *a, **k: calls.append((a[1:], k)) or dict(completed=1, stopped=0))
    assert cli.main(['fit', '--export', 'x', '--run-suffix', 'v1', '--init', NAME]) == 0
    assert calls == [(('x', 'pilot', False), dict(run_suffix='v1', init=NAME))]


def test_cli_unknown_init_exits_nonzero(capsys):
    with pytest.raises(SystemExit) as error:
        cli.main(['fit', '--export', 'x', '--init', 'private-weights'])
    assert error.value.code == 2 and 'private-' not in capsys.readouterr().err


def test_cli_ab_compare_is_routed(monkeypatch, capsys):
    fake_private(monkeypatch)
    calls = []
    monkeypatch.setattr(train, 'ab_compare', lambda *a, **k: calls.append((a[1:], k)) or dict(verdict='inconclusive'))
    assert cli.main(['ab-compare', '--run', 'r', '--baseline', 'b']) == 0
    assert calls == [(('r', 'b', 'val'), dict(classes_subset=61))]
    assert json.loads(capsys.readouterr().out) == dict(verdict='inconclusive')


# -- 9.7 paired comparison ----------------------------------------------------------------------

CATEGORIES = [dict(id=1, name='a'), dict(id=2, name='b')]


def store_coco(videos=6, per_video=4):
    images, annotations = [], []
    for video in range(videos):
        for index in range(per_video):
            image_id = video * per_video + index
            images.append(dict(id=image_id, code=f'M{video:02d}', domain='store-fold-val', width=100, height=100,
                               exhaustive_category_ids=[1, 2], ignore_regions=[]))
            for category in (1, 2):
                annotations.append(dict(id=image_id * 2 + category, image_id=image_id, category_id=category,
                                        bbox=[10, 10, 40, 40]))
    return dict(categories=CATEGORIES, images=images, annotations=annotations)


def predictions(coco, quality):
    """quality(image) decides per image whether the detection is right (score high) or a miss (score low)."""
    output = {}
    for image in coco['images']:
        hit = quality(image)
        box = (10., 10., 50., 50.) if hit else (60., 60., 90., 90.)
        output[image['id']] = [(.9 if hit else .1, category, box) for category in (1, 2)]
    return output


def test_paired_identical_runs_have_zero_delta():
    coco = store_coco()
    prepared = predictions(coco, lambda image: image['id'] % 2 == 0)
    result = evaluate.paired_store_compare(coco, prepared, prepared, seed=3, draws=50)
    assert result['delta'] == 0 and result['delta_ci95'] == [0, 0]
    assert result['draws'] == 50 and result['undefined_draws'] == 0 and result['videos'] == 6
    assert result['ok_classes'] == 2


def test_paired_better_run_has_positive_interval_and_is_deterministic():
    coco = store_coco(videos=8)
    better = predictions(coco, lambda image: True)
    worse = predictions(coco, lambda image: False)
    result = evaluate.paired_store_compare(coco, better, worse, seed=1, draws=100)
    assert result['ap50_ok_run'] > result['ap50_ok_baseline'] and result['delta'] > 0
    assert result['delta_ci95'][0] > 0
    swapped = evaluate.paired_store_compare(coco, worse, better, seed=1, draws=100)
    assert swapped['delta'] == -result['delta'] and swapped['delta_ci95'][1] < 0
    # Deterministic for a given seed.
    assert evaluate.paired_store_compare(coco, better, worse, seed=1, draws=100) == result


def test_paired_undefined_with_fewer_than_three_videos():
    coco = store_coco(videos=2, per_video=12)
    prepared = predictions(coco, lambda image: True)
    result = evaluate.paired_store_compare(coco, prepared, prepared, seed=0, draws=20)
    assert result['delta_ci95'] is None and result['undefined_draws'] == 20


def test_paired_requires_store_validation():
    coco = store_coco()
    for image in coco['images']:
        image.pop('domain')
    with pytest.raises(ValueError, match='NoStoreValidation'):
        evaluate.paired_store_compare(coco, {}, {}, draws=5)


def two_runs(private, monkeypatch):
    pin(monkeypatch)
    from test_train import fit
    fit(private)
    init_fit(private)
    return run_root(private).name, init_root(private).name


def test_ab_compare_end_to_end_plumbing(private_export, monkeypatch):
    baseline, run = two_runs(private_export, monkeypatch)
    coco = store_coco(videos=8)
    public = [dict(id=1000 + i, source='web', domain='web', width=100, height=100,
                   exhaustive_category_ids=[1, 2], ignore_regions=[]) for i in range(4)]
    coco['images'] += public
    coco['annotations'] += [dict(id=5000 + i, image_id=1000 + i, category_id=1, bbox=[10, 10, 40, 40])
                            for i in range(4)]
    good = predictions(coco, lambda image: True)
    bad = predictions(coco, lambda image: False)
    loaded = []

    def predictor(private, model, annotation, **kwargs):
        # The run under test is the init one: it sees the good predictions.
        loaded.append(float(model.weight))
        prepared = good if len(loaded) == 1 else bad
        return coco, {'obj_cls': prepared, 'cls': prepared}, 0, [], len(coco['images'])

    result = train.ab_compare(private_export, run, baseline, 'val', classes_subset=2, device='cpu',
                              experiment_factory=lambda n, **o: SyntheticExperiment(num_classes=n),
                              predictor=predictor, draws=60)
    assert len(loaded) == 2
    assert result['run_init'] == NAME and result['baseline_init'] is None
    assert result['store_val']['delta'] > .5 and result['store_val']['delta_ci95'][0] > 0
    assert result['store_val']['draws'] == 60 and result['store_val']['videos'] == 8
    assert result['public_val']['run']['shared_classes'] == 2
    assert result['public_val']['run']['mean_ap50'] > result['public_val']['baseline']['mean_ap50']
    assert result['verdict'] == 'adopt'
    json.dumps(result, allow_nan=False)  # Counts only, finite.
    assert 'class_' not in json.dumps(result)


def test_ab_compare_rejects_the_test_split(private_export, monkeypatch):
    with pytest.raises(ValueError, match='InvalidEvaluationSplit'):
        train.ab_compare(private_export, 'a', 'b', 'test', device='cpu')


# -- review fixes: verdict, guards, mismatches, durability --------------------------------------

def store_result(delta=.1, ci=(.05, .15), draws=1000, undefined=0):
    return dict(delta=delta, delta_ci95=None if ci is None else list(ci), draws=draws, undefined_draws=undefined)


@pytest.mark.parametrize('store,drop,verdict', [
    (store_result(), .0, 'adopt'),
    (store_result(), .03, 'keep-scratch'),                   # public shared-61 dropped by 0.03
    (store_result(ci=None), .0, 'inconclusive'),             # paired CI undefined
    (store_result(), None, 'inconclusive'),                  # no public-val result
    (store_result(delta=.04, ci=(.01, .07)), .0, 'keep-scratch'),  # CI above 0 but delta below 0.05
    (store_result(ci=(-.01, .2)), .0, 'keep-scratch'),
    (store_result(undefined=51), .0, 'inconclusive'),        # more than 5% undefined draws
    (store_result(undefined=50), .0, 'adopt'),
])
def test_ab_verdict_rules(store, drop, verdict):
    assert train.ab_verdict(store, drop) == verdict


def stub_compare(private, run, baseline, *, public=True, store_images=8):
    coco = store_coco(videos=store_images)
    if public:
        coco['images'] += [dict(id=1000 + i, source='web', domain='web', width=100, height=100,
                                exhaustive_category_ids=[1, 2], ignore_regions=[]) for i in range(4)]
        coco['annotations'] += [dict(id=5000 + i, image_id=1000 + i, category_id=1, bbox=[10, 10, 40, 40])
                                for i in range(4)]
    calls = []
    good, bad = predictions(coco, lambda image: True), predictions(coco, lambda image: False)

    def predictor(private, model, annotation, **kwargs):
        calls.append(1)
        prepared = good if len(calls) == 1 else bad
        return coco, {'obj_cls': prepared, 'cls': prepared}, 0, [], len(coco['images'])
    return train.ab_compare(private, run, baseline, 'val', classes_subset=2, device='cpu',
                            experiment_factory=lambda n, **o: SyntheticExperiment(num_classes=n),
                            predictor=predictor, draws=40)


def test_ab_compare_without_public_val_is_inconclusive_and_reports_partial_draws(private_export, monkeypatch):
    baseline, run = two_runs(private_export, monkeypatch)
    result = stub_compare(private_export, run, baseline, public=False)
    assert result['public_val'] == dict(run=None, baseline=None) and result['verdict'] == 'inconclusive'
    assert result['store_val']['partial_draws'] == 0 and 'undefined_draws' in result['store_val']


def test_paired_partial_draws_are_counted():
    coco = store_coco(videos=20, per_video=1)
    # Class 2 has 21 boxes in 3 of 20 videos: ok, but a resample can miss all three.
    coco['annotations'] = [a for a in coco['annotations'] if a['category_id'] == 1]
    coco['annotations'] += [dict(id=9000 + 7 * v + i, image_id=v, category_id=2, bbox=[10, 10, 40, 40])
                            for v in range(3) for i in range(7)]
    prepared = predictions(coco, lambda image: True)
    result = evaluate.paired_store_compare(coco, prepared, prepared, seed=0, draws=400)
    assert result['ok_classes'] == 2 and result['partial_draws'] > 0
    assert result['partial_draws'] + result['undefined_draws'] <= result['draws']


def test_ab_compare_rejects_different_exports(private_export, monkeypatch):
    baseline, run = two_runs(private_export, monkeypatch)
    rows = [dict(r) for r in private_export.rows('runs.jsonl')]
    other = next(r for r in rows if r['run_id'] == baseline)
    other['export'] = 'other-export'
    private_export.write_rows('runs.jsonl', rows)
    folder = private_export.mkdir('exports', 'other-export')
    private_export.write_json(folder / 'val.json', private_export.read_json(
        private_export.path('exports', 'synthetic', 'val.json')))
    with pytest.raises(ValueError, match='PairedExportMismatch'):
        stub_compare(private_export, run, baseline)


def test_ab_compare_rejects_checkpoint_contract_mismatch(private_export, monkeypatch):
    baseline, run = two_runs(private_export, monkeypatch)
    path = private_export.path('runs', run, 'checkpoint.pt')
    state = torch.load(path, weights_only=False, map_location='cpu')
    state['contract']['settings']['seed'] += 1
    torch.save(state, path)
    with pytest.raises(ValueError, match='CheckpointContractMismatch'):
        stub_compare(private_export, run, baseline)


def test_init_report_is_durable_before_the_first_checkpoint(private_export, monkeypatch):
    pin(monkeypatch)
    seen = []
    original = train.save_checkpoint

    def spy(private, root, *args, **kwargs):
        if kwargs.get('epoch') == 0:
            seen.append((private.read_json(root / 'model.json', default={}).get('init_report'),
                         private.read_json(root / 'status.json', default={}).get('init_report')))
        return original(private, root, *args, **kwargs)
    monkeypatch.setattr(train, 'save_checkpoint', spy)
    init_fit(private_export)
    report = dict(loaded=1, skipped=['head.cls_preds.0.bias'], unused=2, sha256='a' * 64)
    assert seen[0] == (report, report)
