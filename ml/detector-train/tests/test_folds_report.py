"""DETECTOR-FOLDS-01 Part C: aggregate fold report on synthetic metrics only."""

import json
import math

import pytest
from renoda_data.privacy import PrivateRoot

from renoda_train import cli, folds_report, train

SHA = 'e' * 64
PREVIOUS = dict(digest=folds_report.names_digest(['class_0']), count=1)
CODES = [f'M{i:02d}' for i in range(1, 7)]


def classes(ap, ap95, status='ok'):
    return [dict(name=f'class_{i}', status=status if ap is not None else 'no-eval', images=10, videos=4, boxes=30,
                 ap50=ap, ap50_95=ap95) for i in range(2)]


def domain(ap, ap95=None, **extra):
    return dict(images=12, mean_ap50=ap, mean_ap50_95=ap95, mean_ap50_ok_classes=ap, mean_ap50_95_ok_classes=ap95,
                mean_ap50_ci95=None, mean_ap50_95_ci95=None, classes_without_gt=[], bootstrap=None,
                classes=classes(ap, ap95), **extra)


def metrics(test_ap, val_ap, public):
    splits = {'store-val': domain(val_ap, val_ap / 2),
              'public-val': dict(domain(public, public / 2), subset=dict(classes=1, mean_ap50=public + .1,
                                                                        mean_ap50_95=public / 3))}
    return dict(chosen_score='obj_cls', scores={'obj_cls': dict(splits=splits)})


def store_test_metrics(ap):
    return dict(chosen_score='obj_cls', scores={'obj_cls': dict(splits={'store-test': domain(ap, ap / 2)})})


@pytest.fixture
def private(tmp_path, monkeypatch):
    monkeypatch.setenv('RENODA_PRIVATE_ROOT', str(tmp_path.resolve()))
    monkeypatch.setenv('RENODA_TEST_UNENCRYPTED_ROOT', '1')
    monkeypatch.setattr(PrivateRoot, 'startup', lambda self: None)
    return PrivateRoot(tmp_path.resolve())


def add_fold(private, n, *, profile='full', sha=SHA, test=True, state='completed', suffix='v1', val=True,
             **ledger):
    export, run_id = f'folds-2026-11-f{n}', f'yolox-folds-2026-11-f{n}-{profile}-{suffix}'
    split = dict(test=CODES[n % 3:n % 3 + 2], val=[CODES[4 + n % 2]])
    split['train'] = [c for c in CODES if c not in split['test'] + split['val']]
    folder = private.mkdir('exports', export)
    private.write_json(folder / 'export.json', dict(codes=split, fold=dict(
        manifest_id='folds-2026-11-v1', manifest_sha256=sha, fold_id=f'f{n}', seed=n, group_split={})))
    private.write_json(folder / 'stats.json', dict(dropped=dict(train_vs_test=n, note='x')))
    private.append_row('runs.jsonl', dict(run_id=run_id, export=export, fold_id=f'f{n}', fold_manifest_sha256=sha,
                                           **{**dict(seed=1, git_commit='a' * 40), **ledger}))
    root = private.mkdir('runs', run_id)
    private.write_json(root / 'status.json', dict(state=state, epoch=150))
    if val:
        private.write_json(root / 'metrics.json', metrics(.2 + n / 100, .3 + n / 100, .4 + n / 100))
    if test:
        private.mkdir(root / 'test')
        private.write_json(root / 'test' / 'metrics.json', store_test_metrics(.1 * n))
        private.write_text(root / 'test' / '.evaluated', '{}')
    return run_id


def five(private, **kwargs):
    return [add_fold(private, n, **kwargs) for n in range(1, 6)]


def test_mean_std_and_roles(private):
    report = folds_report.build_report(private, five(private), previous=PREVIOUS)
    test = report['summary']['store_test']['mean_ap50']
    values = [.1, .2, .3, .4, .5]
    assert test['n'] == 5 and math.isclose(test['mean'], .3)
    assert math.isclose(test['std'], (sum((v - .3) ** 2 for v in values) / 4) ** .5)
    assert math.isclose(report['summary']['store_test']['mean_ap50_95']['mean'], .15)
    public = report['summary']['public_val']
    assert math.isclose(public['mean_ap50']['mean'], .43) and math.isclose(public['subset_mean_ap50']['mean'], .53)
    assert report['profile'] == 'full' and not report['partial'] and not report['warnings']
    assert all(sum(c.values()) == 5 for c in report['video_role_counts'].values())
    assert report['folds'][2]['near_duplicate_drops'] == dict(train_vs_test=3)
    cls = report['per_class']['store_test'][0]
    assert cls['n_folds_defined'] == 5 and cls['videos']['mean'] == 4 and cls['ap50']['n'] == 5
    assert 'single store' not in report['statement'] and 'one store' in report['statement']


def test_single_fold_has_no_std(private):
    report = folds_report.build_report(private, [add_fold(private, 1)])
    assert report['summary']['store_test']['mean_ap50']['std'] is None


def test_refuses_incomplete_folds_unless_partial(private):
    runs = five(private)[:4] + [add_fold(private, 6, test=False)]
    with pytest.raises(ValueError, match='IncompleteFold'):
        folds_report.build_report(private, runs)
    report = folds_report.build_report(private, runs, partial=True)
    assert report['partial'] and report['folds'][4]['partial'] == ['test-evaluation-missing']
    assert report['summary']['store_test']['mean_ap50']['n'] == 4
    assert any(w.startswith('PARTIAL') for w in report['warnings'])
    assert 'PARTIAL REPORT' in folds_report.markdown(report)


@pytest.mark.parametrize('kwargs', [dict(state='stopped'), dict(val=False), dict(test=False)])
def test_each_incompleteness_is_refused(private, kwargs):
    with pytest.raises(ValueError, match='IncompleteFold'):
        folds_report.build_report(private, [add_fold(private, 1, **kwargs)])


def test_marker_required_for_test(private):
    run = add_fold(private, 1)
    private.path('runs', run, 'test', '.evaluated').unlink()
    with pytest.raises(ValueError, match='IncompleteFold'):
        folds_report.build_report(private, [run])


def test_refuses_mixed_profile_manifest_and_unknown_runs(private):
    with pytest.raises(ValueError, match='MixedProfiles'):
        folds_report.build_report(private, [add_fold(private, 1), add_fold(private, 2, profile='pilot', test=False)],
                                  partial=True)
    with pytest.raises(ValueError, match='MixedFoldManifests'):
        folds_report.build_report(private, [add_fold(private, 3), add_fold(private, 4, sha='f' * 64)])
    with pytest.raises(ValueError, match='FoldRunRequired'):
        folds_report.build_report(private, ['yolox-nope'])
    with pytest.raises(ValueError, match='InvalidFoldRuns'):
        folds_report.build_report(private, [])


def test_missing_subset_is_warned(private):
    run = add_fold(private, 1)
    value = private.read_json('runs', run, 'metrics.json')
    del value['scores']['obj_cls']['splits']['public-val']['subset']
    private.write_json(private.path('runs', run, 'metrics.json'), value)
    report = folds_report.build_report(private, [run])
    assert any('shared-61' in w for w in report['warnings'])
    assert report['summary']['public_val']['subset_mean_ap50']['mean'] is None


def test_write_report_counts_only_and_cli(private, capsys):
    runs = five(private)
    summary = folds_report.write_report(private, runs, 'folds-2026-11-v1', previous_classes=PREVIOUS['digest'])
    assert summary['folds'] == 5 and not summary['partial']
    folder = private.path('runs', 'folds-report-folds-2026-11-v1')
    report = json.loads((folder / 'report.json').read_text())
    text = (folder / 'report.md').read_text()
    assert 'one store' in text and 'Videos per role' in text and 'previous run' in text
    assert '/' not in json.dumps(report['summary'])
    assert cli.main(['folds-report', '--runs', ','.join(runs[:2]), '--out', 'second']) == 0
    assert json.loads(capsys.readouterr().out)['folds'] == 2
    assert cli.main(['folds-report', '--runs', 'yolox-missing', '--out', 'third']) == 1
    assert 'error_type' in capsys.readouterr().err
    with pytest.raises(ValueError, match='InvalidRunName'):
        folds_report.write_report(private, runs, '../escape')


def test_cli_passes_classes_subset(monkeypatch, private, capsys):
    seen = {}
    monkeypatch.setattr(train, 'evaluate_run', lambda p, run, split, **kw: seen.update(kw, run=run) or {})
    assert cli.main(['evaluate', '--run', 'r', '--split', 'val', '--classes-subset', '61']) == 0
    assert seen['classes_subset'] == 61
    seen.clear()
    cli.main(['evaluate', '--run', 'r'])
    assert 'classes_subset' not in seen


def test_previous_class_list_verification_and_cross_fold_warnings(private, tmp_path):
    runs = [add_fold(private, 1), add_fold(private, 2, git_commit='b' * 40, seed=2)]
    report = folds_report.build_report(private, runs, previous=PREVIOUS)
    assert report['public_val_comparison']['subset_matches_previous'] is True
    assert {'code commit differs across folds', 'training seed differs across folds'} <= set(report['warnings'])
    wrong = folds_report.build_report(private, runs[:1], previous=dict(digest='0' * 64, count=None))
    assert wrong['public_val_comparison']['subset_matches_previous'] is False
    assert any('do NOT match' in w for w in wrong['warnings'])
    assert any('not verified' in w for w in folds_report.build_report(private, runs[:1])['warnings'])
    listing = tmp_path / 'prev.json'
    listing.write_text(json.dumps(dict(classes=['class_0'])))
    assert folds_report.load_previous_classes(str(listing)) == PREVIOUS
    listing.write_text('{"classes":[1]}')
    with pytest.raises(ValueError, match='PreviousClassesUnreadable'):
        folds_report.load_previous_classes(str(listing))


def test_differing_chosen_score_is_warned(private):
    runs = [add_fold(private, 1), add_fold(private, 2)]
    value = private.read_json('runs', runs[1], 'metrics.json')
    value['scores']['cls'] = value['scores'].pop('obj_cls')
    value['chosen_score'] = 'cls'
    private.write_json(private.path('runs', runs[1], 'metrics.json'), value)
    assert 'chosen score definition differs across folds' in folds_report.build_report(private, runs, previous=PREVIOUS)['warnings']


def test_missing_manifest_sha_is_a_clear_error(private):
    run = add_fold(private, 1)
    rows = [{k: v for k, v in r.items() if k != 'fold_manifest_sha256'} if r['run_id'] == run else r
            for r in private.rows('runs.jsonl')]
    private.write_rows('runs.jsonl', rows)
    with pytest.raises(ValueError, match='FoldManifestShaMissing'):
        folds_report.build_report(private, [run])


def test_classes_subset_zero_is_an_error(private):
    assert cli.main(['evaluate', '--run', 'r', '--classes-subset', '0']) == 1
