"""renoda-data Part 1. No error values, generated text, or pixels in console output."""

import argparse
import getpass
import json
import sys
from pathlib import Path

from . import data
from .config import load_config
from .privacy import PrivacyError, PrivateRoot, offline, pipeline_lock


def parser():
    root = argparse.ArgumentParser(prog='renoda-data')
    commands = root.add_subparsers(dest='command', required=True)
    init = commands.add_parser('init', allow_abbrev=False)
    init.add_argument('code')
    init.add_argument('--site', required=True)
    init.add_argument('--kind', choices=('home', 'store'), required=True)
    init.add_argument('--role', choices=('train', 'test', 'calibration'), required=True)
    for option in ('consent-uses', 'consent-date'):
        init.add_argument('--' + option, required=True)
    init.add_argument('--consent-ref-file')
    ingest = commands.add_parser('ingest')
    ingest.add_argument('code')
    ingest.add_argument('files', nargs='+')
    extract = commands.add_parser('extract')
    extract.add_argument('code')
    extract.add_argument('--keyframes', type=int, default=60)
    models = commands.add_parser('models')
    models.add_subparsers(dest='model_command', required=True).add_parser('fetch')
    prelabel = commands.add_parser('prelabel')
    prelabel.add_argument('code')
    prelabel.add_argument('--teachers', default='dino,owl')
    refuse = commands.add_parser('refuse')
    refuse.add_argument('code')
    refuse.add_argument('--teachers', default='dino,owl')
    pending = commands.add_parser('add-pending')
    pending.add_argument('code')
    pending.add_argument('--tag', choices=('era7', 'era8'), required=True)
    pending.add_argument('--teachers', default='dino,owl')
    pending.add_argument('--dry-run', action='store_true')
    review = commands.add_parser('review')
    review.add_argument('code')
    review.add_argument('--port', type=int, default=8765)
    public = commands.add_parser('public').add_subparsers(dest='public_command', required=True)
    public.add_parser('fetch-meta')
    prepare = public.add_parser('prepare')
    prepare.add_argument('config')
    prepare.add_argument('--report', action='store_true',
                         help='print per-class available/selected/evicted counts (and pin-mode retention)')
    holdout = public.add_parser('commons-holdout-list')
    holdout.add_argument('--manifest', required=True)
    holdout.add_argument('--out', required=True)
    holdout.add_argument('--public-root')
    commons_init = public.add_parser('commons-review-init')
    commons_init.add_argument('name')
    commons_init.add_argument('--manifest', required=True)
    commons_review = public.add_parser('commons-review')
    commons_review.add_argument('name')
    commons_review.add_argument('--port', type=int, default=8766)
    commons_eval = public.add_parser('commons-eval')
    commons_eval.add_argument('name')
    commons_eval.add_argument('--review', required=True)
    train_init = public.add_parser('commons-train-init')
    train_init.add_argument('name')
    train_init.add_argument('--manifest', required=True)
    train_init.add_argument('--holdout-eval', required=True, help='eval/<name> folder name of the frozen holdout')
    train_init.add_argument('--holdout', help='private-relative holdout sidecar list (secondary check)')
    train_init.add_argument('--holdout-sha', help='refuse unless the holdout val.json sha256 equals this (frozen holdout: '
                            '512db992c3c4012b007bf1b7279724de583f4601d6ba5c94262b39d18234a012)')
    train_init.add_argument('--public-root', help='root the sidecar `file` entries resolve against '
                            '(default: parent of the manifest folder)')
    train_review = public.add_parser('commons-train-review')
    train_review.add_argument('name')
    train_review.add_argument('--port', type=int, default=8767)
    train_freeze = public.add_parser('commons-train-freeze')
    train_freeze.add_argument('name')
    train_freeze.add_argument('--review', required=True)
    manifest = public.add_parser('build-stairs-manifest')
    manifest.add_argument('--root', help='public pool root (default: ~/renoda/data/public)')
    manifest.add_argument('--source', help='existing manifest (default: <public root>/manifest.jsonl)')
    manifest.add_argument('--out', help='NEW manifest to write (default: <public root>/manifest-era8.jsonl)')
    manifest.add_argument('--rows-out', help='write ONLY the new rows (fetch manifest), no on-disk image check')
    manifest.add_argument('--dry-run', action='store_true')
    manifest.add_argument('--skip-missing', action='store_true',
                          help='drop stairs rows whose image is not on disk yet instead of refusing')
    era9 = public.add_parser('build-era9-manifest')
    era9.add_argument('--root', help='public pool root (default: ~/renoda/data/public)')
    era9.add_argument('--source', help='existing manifest (default: <public root>/manifest-era8.jsonl)')
    era9.add_argument('--labels', help='(all input files must live under the public root) JSON list of {class, source, label, splits}; empty/absent = no new rows')
    era9.add_argument('--class-map', help='class map (default: <public root>/meta/results/class-map.json)')
    era9.add_argument('--out', help='NEW full manifest to write (default name: manifest-era9.jsonl)')
    era9.add_argument('--rows-out', help='write ONLY the new rows (fetch manifest), no on-disk image check')
    era9.add_argument('--dry-run', action='store_true')
    era9.add_argument('--skip-missing', action='store_true')
    era9.add_argument('--verified', help='verify-fetched sidecar: keep only verified rows and dedupe; requires '
                      '--prepared and --holdout-list (or --no-holdout-check)')
    era9.add_argument('--rows', help='new-rows file the sidecar was made from (default: '
                      '<public root>/manifest-era9-new-rows.jsonl; its sha256 must match the sidecar)')
    era9.add_argument('--prepared', help='FROZEN copy of the era8b prepared.json (dedupe reference set)')
    era9.add_argument('--holdout-list', help='holdout list JSON (commons-holdout-list format, optional title keys); '
                      'copy it from the private root into the public root: it holds only public paths and ids')
    era9.add_argument('--no-holdout-check', action='store_true', help='explicitly skip the holdout leakage filter')
    verify = public.add_parser('verify-fetched')
    verify.add_argument('--root')
    verify.add_argument('--rows', help='new-rows manifest (default: <public root>/manifest-era9-new-rows.jsonl)')
    verify.add_argument('--sidecar', help='NEW sha sidecar (default: <public root>/manifest-era9-shas.jsonl)')
    for command in ('export', 'export-test'):
        export = commands.add_parser(command)
        export.add_argument('name')
        export.add_argument('--config', required=True)
    era = commands.add_parser('class-era').add_subparsers(dest='era_command', required=True)
    snapshot = era.add_parser('snapshot')
    snapshot.add_argument('--tag', choices=('era4', 'era5', 'era6', 'era7', 'era8'), required=True)
    snapshot.add_argument('codes', nargs='+')
    snapshot.add_argument('--config', help='Optional export configuration for the historical M01 override')
    fold = commands.add_parser('folds').add_subparsers(dest='folds_command', required=True)
    build = fold.add_parser('build')
    build.add_argument('--seeds', required=True)
    build.add_argument('--out', required=True)
    build.add_argument('--id')
    build.add_argument('--site', default='erkanlar-ayvali')
    build.add_argument('--known-groups-file')
    build.add_argument('--batch-boundaries', default='M21')
    build.add_argument('--block-size', type=int, default=3)
    fold.add_parser('verify').add_argument('manifest')
    fold.add_parser('audit').add_argument('manifest')
    commands.add_parser('status').add_argument('--json', action='store_true')
    forget = commands.add_parser('forget')
    forget.add_argument('code')
    forget.add_argument('--confirm', required=True)
    return root


def execute(args):
    if args.command == 'public' and args.public_command == 'fetch-meta':
        from .public_meta import fetch_meta
        return fetch_meta()
    if args.command == 'public' and args.public_command == 'build-stairs-manifest':
        from .public_meta import build_stairs_manifest
        with offline():  # Local CSV metadata only; no private root, no network.
            return build_stairs_manifest(root=args.root, source=args.source, out=args.out,
                                         rows_out=args.rows_out, dry_run=args.dry_run,
                                         skip_missing=args.skip_missing)
    if args.command == 'public' and args.public_command == 'build-era9-manifest':
        from .public_meta import build_manifest_rows
        with offline():
            return build_manifest_rows(root=args.root, source=args.source, labels=args.labels,
                                       class_map=args.class_map, out=args.out, rows_out=args.rows_out,
                                       dry_run=args.dry_run, skip_missing=args.skip_missing,
                                       verified=args.verified, prepared=args.prepared, holdout=args.holdout_list,
                                       no_holdout_check=args.no_holdout_check, rows=args.rows)
    if args.command == 'public' and args.public_command == 'verify-fetched':
        from .public_meta import verify_fetched
        with offline():
            return verify_fetched(root=args.root, rows=args.rows, sidecar=args.sidecar)
    if args.command == 'models':
        from .models import fetch
        return fetch()
    with offline():
        try:
            private = PrivateRoot()
        except (OSError, RuntimeError) as error:
            raise PrivacyError('EncryptedRootRequired') from error
        private.startup()
        config = load_config(private)
        if args.command == 'public' and args.public_command.startswith('commons-'):
            # Before the prepare fall-through below. commons-review serves like `review`: no outer pipeline_lock.
            from . import commons_holdout
            return commons_holdout.cli(private, args)
        if args.command == 'public':
            from .public_meta import prepare
            return prepare(args.config, report=True) if args.report else prepare(args.config)
        if args.command in ('export', 'export-test'):
            from .export import export_dataset
            return export_dataset(private, args.name, args.config, test=args.command == 'export-test')
        if args.command == 'class-era':
            from .export import snapshot_class_era
            if args.config:
                from .public_meta import load_export_config
                config = load_export_config(args.config)
            return snapshot_class_era(private, config, args.tag, args.codes)
        if args.command == 'review':
            from .export import latest_classes
            from .review_server import serve
            data.meta(private, args.code)
            # Review only under the served latest era: certifying writes every configured class name.
            if config['classes'] != latest_classes()[0]:
                raise ValueError('UnknownClassEra')
            serve(private, data.home(private, args.code), config['classes'], args.port)
            return None
        if args.command == 'status':
            return data.status(private, config['classes'])
        with pipeline_lock(private):
            if args.command == 'folds':
                from . import folds
                return getattr(folds, 'cli_' + args.folds_command)(private, args)
            if args.command == 'init':
                if args.consent_ref_file:
                    path = private.path(Path(args.consent_ref_file).expanduser().absolute())
                    if not path.is_relative_to(private.path('inbox')) or not path.is_file():
                        raise ValueError('InboxConsentFileRequired')
                    consent_ref = path.read_text().strip()
                else:
                    consent_ref = getpass.getpass('Consent reference: ')
                return data.init(private, args.code, args.site, args.kind, args.role,
                                 args.consent_uses, args.consent_date, consent_ref)
            if args.command == 'ingest':
                return data.ingest(private, args.code, args.files)
            if args.command == 'extract':
                from .pipeline import extract
                return extract(private, args.code, config, args.keyframes)
            if args.command == 'prelabel':
                from .pipeline import prelabel
                return prelabel(private, args.code, config, args.teachers.split(','))
            if args.command == 'add-pending':
                from .pending import add_pending_command
                return add_pending_command(private, args.code, config, args.tag,
                                           args.teachers.split(','), args.dry_run)
            if args.command == 'refuse':
                from .pipeline import refuse
                return refuse(private, args.code, config, args.teachers.split(','))
            if args.command == 'forget':
                return data.forget(private, args.code, args.confirm)
    raise ValueError('UnknownCommand')


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        result = execute(args)
        if args.command == 'status' and not args.json:
            for category, counts in result['classes'].items():
                g3 = counts['g3']
                print(f"{category}: G3 instances={g3['instances']} homes={g3['homes']} pass={g3['pass']}")
                for code, count in counts['by_home'].items():
                    print(f"  {code} role={count['role']} instances={count['instances']} reviewed_frames={count['reviewed_frames']}")
                for role, count in counts['by_role'].items():
                    print(f"  role={role} instances={count['instances']} reviewed_frames={count['reviewed_frames']}")
            print('origin_shares=' + json.dumps(result['origin_shares'], separators=(',', ':')))
        elif result is not None:
            print(json.dumps(result, separators=(',', ':'), allow_nan=False))
        return 0
    except KeyboardInterrupt:
        return 0 if args.command == 'review' or getattr(args, 'public_command', None) in ('commons-review', 'commons-train-review') else 130
    except Exception as error:
        # Never print exception values, tracebacks, arrays or pixels.
        result = {'stage': args.command + '_failed', 'error_type': type(error).__name__}
        if str(error) in ('PipelineBusy', 'ReviewLocked', 'UnreadableExport', 'RevisionConflict') \
                or type(error).__name__ == 'CommonsHoldoutError':
            result['error'] = str(error)
        print(json.dumps(result), file=sys.stderr)
        return 3 if isinstance(error, PrivacyError) else 1


if __name__ == '__main__':
    sys.exit(main())
