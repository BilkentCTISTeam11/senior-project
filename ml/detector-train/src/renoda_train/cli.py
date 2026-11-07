"""Counts-only CLI. The orchestrator starts server runs; no training on import."""

import argparse
import json
import sys

from renoda_data.privacy import PrivacyError, PrivateRoot, offline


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
    evaluate = commands.add_parser('evaluate', allow_abbrev=False)
    evaluate.add_argument('--run', required=True)
    evaluate.add_argument('--split', default='val', help='val, test (fold runs, once only) or eval/<name>')
    commands.add_parser('status')
    return root


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        with offline():
            private = PrivateRoot()
            private.startup()
            from . import train
            if args.command == 'fit':
                options = {'allow_tainted_val': True} if args.allow_tainted_val else {}
                if args.run_suffix:
                    options['run_suffix'] = args.run_suffix
                result = train.fit(private, args.export, args.profile, args.resume, **options)
            elif args.command == 'evaluate':
                result = train.evaluate_run(private, args.run, args.split)
            else:
                result = train.status(private)
        print(json.dumps(result, allow_nan=False, separators=(',', ':')), flush=True)
        return 1 if result.get('stopped', 0) and args.command == 'fit' else 0
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        print(json.dumps({'stage': args.command, 'error_type': type(error).__name__}), file=sys.stderr)
        return 3 if isinstance(error, PrivacyError) else 1


if __name__ == '__main__':
    sys.exit(main())
