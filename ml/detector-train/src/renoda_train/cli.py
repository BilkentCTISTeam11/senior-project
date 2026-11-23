"""Counts-only CLI. The orchestrator starts server runs; no training on import."""

import argparse
import json
import sys

from renoda_data.privacy import PrivacyError, PrivateRoot, offline

from .pretrained_registry import PRETRAINED


class Parser(argparse.ArgumentParser):
    def error(self, message):
        print('{"stage":"arguments","error_type":"ValueError"}', file=sys.stderr)
        raise SystemExit(2)


def parser():
    root = Parser(prog='renoda-train', allow_abbrev=False)
    commands = root.add_subparsers(dest='command', required=True)
    fit = commands.add_parser('fit', allow_abbrev=False)
    fit.add_argument('--export', required=True)
    fit.add_argument('--profile', choices=('pilot', 'full'), default='pilot')
    fit.add_argument('--resume', action='store_true')
    fit.add_argument('--allow-tainted-val', action='store_true')
    fit.add_argument('--run-suffix', help='new run id when settings change (letters, digits, -)')
    fit.add_argument('--init', choices=sorted(PRETRAINED), help='pinned pretrained init (needs --run-suffix)')
    evaluate = commands.add_parser('evaluate', allow_abbrev=False)
    evaluate.add_argument('--run', required=True)
    evaluate.add_argument('--split', default='val', help='val, test (fold runs, once only) or eval/<name>')
    evaluate.add_argument('--classes-subset', type=int, help='also report public-val means over the first N classes')
    compare = commands.add_parser('ab-compare', allow_abbrev=False)
    compare.add_argument('--run', required=True)
    compare.add_argument('--baseline', required=True)
    compare.add_argument('--split', default='val', help='val only')
    compare.add_argument('--classes-subset', type=int, default=61, help='shared classes for public-val (default 61)')
    shared = commands.add_parser('shared-compare', allow_abbrev=False)
    shared.add_argument('--run', required=True)
    shared.add_argument('--baseline', required=True)
    shared.add_argument('--classes', type=int, help='compare on the first N classes (default: the shorter model)')
    shared.add_argument('--near-dup-limit', type=float, help='stop above this fraction of near duplicates (default .05)')
    shared.add_argument('--val-from', help='score on this export\'s val.json (target-class public rows + owner frames)')
    shared.add_argument('--val-from-classes', help='comma-separated target class names (required with --val-from)')
    shared.add_argument('--class-floor', action='store_true', help='report per-class AP50 collapses (>= 50 boxes, drop > .10)')
    report = commands.add_parser('folds-report', allow_abbrev=False)
    report.add_argument('--runs', required=True, help='comma-separated fold run ids')
    report.add_argument('--out', required=True)
    report.add_argument('--partial', action='store_true', help='allow incomplete folds (marked in the report)')
    report.add_argument('--previous-classes', help='64-hex class-order digest or path (JSON class list, '
                        'export.json or model.json) of the previous run, to verify the shared-61 subset')
    commands.add_parser('status')
    return root


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        if getattr(args, 'classes_subset', None) is not None and args.classes_subset < 1:
            raise ValueError('InvalidEvaluationConfig')
        if getattr(args, 'classes', None) is not None and args.classes < 1:
            raise ValueError('InvalidEvaluationConfig')
        if args.command == 'shared-compare' and args.near_dup_limit is not None:
            from .shared_compare import check_near_dup_limit
            check_near_dup_limit(args.near_dup_limit)
        if args.command == 'shared-compare' and bool(args.val_from) != bool(args.val_from_classes):
            raise ValueError('InvalidEvaluationConfig')
        with offline():
            private = PrivateRoot()
            private.startup()
            from . import train
            if args.command == 'fit':
                options = {'allow_tainted_val': True} if args.allow_tainted_val else {}
                if args.run_suffix:
                    options['run_suffix'] = args.run_suffix
                if args.init:
                    options['init'] = args.init
                result = train.fit(private, args.export, args.profile, args.resume, **options)
            elif args.command == 'evaluate':
                options = {'classes_subset': args.classes_subset} if args.classes_subset is not None else {}
                result = train.evaluate_run(private, args.run, args.split, **options)
            elif args.command == 'ab-compare':
                result = train.ab_compare(private, args.run, args.baseline, args.split,
                                          classes_subset=args.classes_subset)
            elif args.command == 'shared-compare':
                options = {}
                if args.near_dup_limit is not None:
                    options['near_dup_limit'] = args.near_dup_limit
                if args.val_from:
                    options['val_from'] = args.val_from
                    options['val_from_classes'] = args.val_from_classes.split(',')
                if args.class_floor:
                    options['class_floor'] = True
                result = train.shared_compare(private, args.run, args.baseline, args.classes, **options)
            elif args.command == 'folds-report':
                from . import folds_report
                result = folds_report.write_report(private, args.runs.split(','), args.out, partial=args.partial,
                                                 previous_classes=args.previous_classes)
            else:
                result = train.status(private)
        print(json.dumps(result, allow_nan=False, separators=(',', ':')), flush=True)
        if args.command == 'shared-compare' and result.get('status') == 'stopped':
            return 1
        if args.command == 'shared-compare' and result.get('class_floor', {}).get('breaches'):
            return 1
        return 1 if result.get('stopped', 0) and args.command == 'fit' else 0
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        print(json.dumps({'stage': args.command, 'error_type': type(error).__name__}), file=sys.stderr)
        return 3 if isinstance(error, PrivacyError) else 1


if __name__ == '__main__':
    sys.exit(main())
