"""DETECTOR-FOLDS-01 Part C: aggregate per-fold metrics into one counts-and-metrics-only report.

Reads only ledger rows, ``status.json``, ``export.json``/``stats.json`` and the runs' ``metrics.json``
files (val: run root, test: ``test/metrics.json``). Never opens frames, labels or ``test.json``.
"""

import re

import numpy as np

PREVIOUS_RUN = 'yolox-second-2026-10-all-full'
PREVIOUS_PUBLIC_VAL_MAP50 = 0.321
SHARED_CLASSES = 61
STATEMENT = ('All 60 videos are one store (erkanlar-ayvali), so test numbers measure unseen recordings of the '
             'same store, not generalisation to an unseen store or home. Folds are repeated random grouped '
             'splits (test sets may overlap between folds); they are not a rotation, so mean ± std is a '
             'spread estimate, not a classical K-fold CV.')
CAVEATS = [
    'Five repeated splits are not independent; intervals resample 12 videos and are coarse.',
    'Classes with fewer than 20 boxes or fewer than 3 videos with GT are flagged insufficient.',
    'Random initialisation with a fixed seed and the final EMA checkpoint (no best-epoch selection).',
    'Public-val comparison: the previous run had 12 store videos in train and no store val, 61 classes; '
    'these folds train on 36 store videos and the current class set. Use the shared-61 figure.',
    'Test is never used to select a model or tune a recipe; folds with different videos measure recipe '
    'stability, not a model to ship.',
]
ROLES = ('train', 'val', 'test')


def _stats(values):
    values = [v for v in values if v is not None]
    if not values:
        return dict(mean=None, std=None, n=0)
    return dict(mean=float(np.mean(values)), std=float(np.std(values, ddof=1)) if len(values) > 1 else None,
                n=len(values))


def _profile(run_id, export):
    match = re.fullmatch(re.escape(f'yolox-{export}-') + r'(pilot|full)(?:-[A-Za-z0-9-]+)?', run_id)
    if not match:
        raise ValueError('FoldRunNameInvalid')
    return match.group(1)


def _domain(metrics, name):
    scored = (metrics or {}).get('scores', {}).get(metrics.get('chosen_score') if metrics else None, {})
    return scored.get('splits', {}).get(name)


def _store(domain):
    if domain is None:
        return None
    keys = ('images', 'mean_ap50', 'mean_ap50_95', 'mean_ap50_ok_classes', 'mean_ap50_95_ok_classes',
            'mean_ap50_ci95', 'mean_ap50_95_ci95', 'classes_without_gt')
    value = {k: domain.get(k) for k in keys}
    value['bootstrap'] = domain.get('bootstrap')
    value['classes'] = [dict(name=c['name'], status=c['status'], images=c['images'], videos=c.get('videos'),
                             boxes=c['boxes'], ap50=c['ap50'], ap50_95=c.get('ap50_95'))
                        for c in domain['classes']]
    return value


def _public(domain):
    if domain is None:
        return None
    subset = domain.get('subset') or {}
    return dict(images=domain.get('images'), mean_ap50=domain.get('mean_ap50'),
                mean_ap50_95=domain.get('mean_ap50_95'), classes=len(domain['classes']),
                subset_classes=subset.get('classes'), subset_mean_ap50=subset.get('mean_ap50'),
                subset_mean_ap50_95=subset.get('mean_ap50_95'))


def _fold(private, run_id, partial):
    rows = [r for r in private.rows('runs.jsonl') if r['run_id'] == run_id]
    if len(rows) != 1 or not rows[0].get('fold_id'):
        raise ValueError('FoldRunRequired')
    row = rows[0]
    root = private.path('runs', run_id)
    export = private.path('exports', row['export'])
    manifest = private.read_json(export / 'export.json', default={})
    fold = manifest.get('fold') or {}
    if (fold.get('fold_id') != row['fold_id'] or fold.get('manifest_sha256') != row['fold_manifest_sha256']
            or not isinstance(manifest.get('codes'), dict) or set(manifest['codes']) != set(ROLES)):
        raise ValueError('FoldLedgerMismatch')
    status = private.read_json(root / 'status.json', default={})
    val_metrics = private.read_json(root / 'metrics.json', default=None)
    test_metrics = private.read_json(root / 'test' / 'metrics.json', default=None)
    problems = []
    if status.get('state') != 'completed' or private.path(root / '.active').exists():
        problems.append('run-not-completed')
    store_val = _store(_domain(val_metrics, 'store-val'))
    if store_val is None or store_val['mean_ap50_95'] is None:
        problems.append('val-evaluation-missing')
    store_test = _store(_domain(test_metrics, 'store-test'))
    if store_test is None or not private.path(root / 'test' / '.evaluated').exists():
        problems.append('test-evaluation-missing')
        store_test = None
    if problems and not partial:
        raise ValueError('IncompleteFold')
    stats = private.read_json(export / 'stats.json', default={})
    dropped = {k: v for k, v in (stats.get('dropped') or {}).items() if isinstance(v, int)}
    return dict(run_id=run_id, export=row['export'], fold_id=row['fold_id'], seed=fold.get('seed'),
                manifest_id=fold.get('manifest_id'), manifest_sha256=fold['manifest_sha256'],
                profile=_profile(run_id, row['export']), epochs_done=status.get('epoch'),
                chosen_score=(val_metrics or {}).get('chosen_score'),
                partial=problems, splits={r: sorted(manifest['codes'][r]) for r in ROLES},
                group_split=fold.get('group_split'), near_duplicate_drops=dropped,
                store_test=store_test, store_val=store_val,
                public_val=_public(_domain(val_metrics, 'public-val')))


def _per_class(folds, key):
    names = []
    for fold in folds:
        for c in (fold[key] or {}).get('classes', []):
            if c['name'] not in names:
                names.append(c['name'])
    out = []
    for name in names:
        rows = [c for f in folds for c in (f[key] or {}).get('classes', []) if c['name'] == name]
        defined = [c for c in rows if c['ap50'] is not None]
        out.append(dict(name=name, n_folds_defined=len(defined),
                        ap50=_stats([c['ap50'] for c in defined]),
                        ap50_95=_stats([c['ap50_95'] for c in defined]),
                        videos=_stats([c['videos'] for c in rows if c['videos'] is not None]),
                        boxes=_stats([c['boxes'] for c in rows]),
                        insufficient_folds=sum(c['status'] != 'ok' for c in rows)))
    return out


def build_report(private, run_ids, *, partial=False):
    if (not run_ids or any(not isinstance(r, str) or not r for r in run_ids)
            or len(set(run_ids)) != len(run_ids)):
        raise ValueError('InvalidFoldRuns')
    folds = [_fold(private, r, partial) for r in run_ids]
    if len({f['profile'] for f in folds}) != 1:
        raise ValueError('MixedProfiles')
    if len({f['manifest_sha256'] for f in folds}) != 1:
        raise ValueError('MixedFoldManifests')
    if len({f['fold_id'] for f in folds}) != len(folds):
        raise ValueError('DuplicateFold')
    summary = {}
    for key in ('store_test', 'store_val'):
        present = [f for f in folds if f[key]]
        summary[key] = {m: _stats([f[key][m] for f in present]) for m in
                          ('mean_ap50', 'mean_ap50_95', 'mean_ap50_ok_classes', 'mean_ap50_95_ok_classes')}
    present = [f for f in folds if f['public_val']]
    summary['public_val'] = {m: _stats([f['public_val'][m] for f in present]) for m in
                             ('mean_ap50', 'mean_ap50_95', 'subset_mean_ap50', 'subset_mean_ap50_95')}
    classes = sorted({f['public_val']['classes'] for f in present})
    subset_n = sorted({f['public_val']['subset_classes'] for f in present if f['public_val']['subset_classes']})
    codes = sorted({c for f in folds for r in ROLES for c in f['splits'][r]})
    role_counts = {c: {r: sum(c in f['splits'][r] for f in folds) for r in ROLES} for c in codes}
    warnings = []
    if not subset_n:
        warnings.append('shared-61 public-val figure missing: evaluate with --classes-subset 61')
    if any(f['partial'] for f in folds):
        warnings.append('PARTIAL: some folds are incomplete; aggregates use the folds that have the metric')
    return dict(schema=1, statement=STATEMENT, partial=any(f['partial'] for f in folds),
                profile=folds[0]['profile'], manifest_id=folds[0]['manifest_id'],
                manifest_sha256=folds[0]['manifest_sha256'], folds=folds, n_folds=len(folds),
                summary=summary, per_class=dict(store_test=_per_class(folds, 'store_test'),
                                                store_val=_per_class(folds, 'store_val')),
                video_role_counts=role_counts,
                public_val_comparison=dict(previous_run=PREVIOUS_RUN, previous_mean_ap50=PREVIOUS_PUBLIC_VAL_MAP50,
                                           class_counts=classes, shared_classes=subset_n or [SHARED_CLASSES]),
                caveats=CAVEATS, warnings=warnings)


def _f(value, digits=4):
    return '—' if value is None else f'{value:.{digits}f}'


def _ms(stat):
    return '—' if stat['mean'] is None else (f"{stat['mean']:.4f} ± {_f(stat['std'])} (n={stat['n']})")


def markdown(report):
    lines = ['# Fold report', '', report['statement'], '']
    if report['partial']:
        lines += ['**PARTIAL REPORT: some folds are incomplete.**', '']
    lines += [f"Manifest `{report['manifest_id']}` sha256 `{report['manifest_sha256']}`; profile "
              f"{report['profile']}; {report['n_folds']} folds.", '', '## Mean ± std over folds (ddof=1)', '',
              '| Domain | mAP50 | mAP50-95 | mAP50 ok classes | mAP50-95 ok classes |', '|---|---|---|---|---|']
    for label in ('store_test', 'store_val'):
        s = report['summary'][label]
        lines.append(f"| {label} | {_ms(s['mean_ap50'])} | {_ms(s['mean_ap50_95'])} | "
                     f"{_ms(s['mean_ap50_ok_classes'])} | {_ms(s['mean_ap50_95_ok_classes'])} |")
    p = report['summary']['public_val']
    comparison = report['public_val_comparison']
    lines += ['', f"Public-val mAP50, all classes ({'/'.join(map(str, comparison['class_counts']))}): "
              f"{_ms(p['mean_ap50'])}", '',
              f"Public-val mAP50, shared {'/'.join(map(str, comparison['shared_classes']))} classes: "
              f"{_ms(p['subset_mean_ap50'])} (previous run `{comparison['previous_run']}`: "
              f"{comparison['previous_mean_ap50']})", '', '## Per fold', '',
              '| Fold | Run | Seed | Test mAP50 | Test mAP50-95 | Val mAP50 | Val mAP50-95 | Public-val mAP50 '
              '| Public-val shared mAP50 | Partial |', '|---|---|---:|---:|---:|---:|---:|---:|---:|---|']
    for f in report['folds']:
        t, v, pv = f['store_test'] or {}, f['store_val'] or {}, f['public_val'] or {}
        lines.append(f"| {f['fold_id']} | {f['run_id']} | {f['seed']} | {_f(t.get('mean_ap50'))} | "
                     f"{_f(t.get('mean_ap50_95'))} | {_f(v.get('mean_ap50'))} | {_f(v.get('mean_ap50_95'))} | "
                     f"{_f(pv.get('mean_ap50'))} | {_f(pv.get('subset_mean_ap50'))} | "
                     f"{', '.join(f['partial']) or 'no'} |")
    lines += ['', '## Videos per role across folds (number of folds)', '', '| Video | train | val | test |',
              '|---|---:|---:|---:|']
    for code, counts in report['video_role_counts'].items():
        lines.append(f"| {code} | {counts['train']} | {counts['val']} | {counts['test']} |")
    for label in ('store_test', 'store_val'):
        lines += ['', f'## Per class, {label} (mean ± std over folds where defined)', '',
                  '| Class | Folds defined | Videos (mean) | Boxes (mean) | AP50 | AP50-95 | Insufficient folds |',
                  '|---|---:|---:|---:|---|---|---:|']
        for c in report['per_class'][label]:
            name = c['name'].replace('|', ' ').replace('\n', ' ')
            lines.append(f"| {name} | {c['n_folds_defined']} | {_f(c['videos']['mean'], 1)} | "
                         f"{_f(c['boxes']['mean'], 1)} | {_ms(c['ap50'])} | {_ms(c['ap50_95'])} | "
                         f"{c['insufficient_folds']} |")
    lines += ['', '## Caveats', ''] + [f'- {c}' for c in report['caveats']]
    if report['warnings']:
        lines += ['', '## Warnings', ''] + [f'- {w}' for w in report['warnings']]
    return '\n'.join(lines) + '\n'


def write_report(private, run_ids, out, *, partial=False):
    from .train import safe_name

    private.startup()
    name = 'folds-report-' + safe_name(out)
    report = build_report(private, [safe_name(r) for r in run_ids], partial=partial)
    folder = private.mkdir('runs', name)
    private.write_json(folder / 'report.json', report)
    private.write_text(folder / 'report.md', markdown(report))
    return dict(folds=report['n_folds'], partial=report['partial'], profile=report['profile'],
                test_map50_mean=report['summary']['store_test']['mean_ap50']['mean'],
                test_map50_95_mean=report['summary']['store_test']['mean_ap50_95']['mean'])
