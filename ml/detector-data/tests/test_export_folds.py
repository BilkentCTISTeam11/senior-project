"""Fold export on a six-store synthetic root (two videos per group, 2/2/2 split)."""

import copy
import hashlib
import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pytest
import test_export

from renoda_data import cli, data, folds
from renoda_data import export as exporter
from renoda_data.public_meta import PublicMetadataError

Base = test_export.ExportTests


class FoldExportTests(unittest.TestCase):
    box, owner, save_owner, run_export = Base.box, Base.owner, Base.save_owner, Base.run_export
    snapshot_era, write_config, read = Base.snapshot_era, Base.write_config, Base.read

    def setUp(self):
        Base.setUp(self)
        self.enterContext(patch.object(folds, 'VAL_SIZE', 2))
        self.enterContext(patch.object(folds, 'TEST_SIZE', 2))
        self.package = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.package, True)
        self.enterContext(patch.object(folds, 'PACKAGE_ROOT', self.package))
        for n in range(1, 7):
            self.owner(f'M0{n}', site='store-site', frames=2)
        self.snapshot_era()
        self.counts, excluded, classes_sha = folds.collect(self.private, 'store-site')
        self.manifest = folds.build_manifest(
            self.counts, manifest_id='folds-toy', seeds=[1, 2], site_id='store-site',
            known_groups={'GA': ['M03', 'M04']}, batch_boundaries=[], block_size=3,
            created_at='t', excluded=excluded, classes_sha256=classes_sha)
        self.path = self.write_manifest(self.manifest)
        self.use_fold('f1')

    def write_manifest(self, manifest):
        (self.package / 'folds').mkdir(exist_ok=True)
        path = self.package / 'folds' / 'folds-toy.json'
        path.write_text(folds.dump(manifest))
        return path

    def use_fold(self, fold_id, audit=100):
        self.config['owner'] = {'fold': dict(
            manifest='folds/folds-toy.json', id=fold_id,
            sha256=hashlib.sha256(self.path.read_bytes()).hexdigest(), audit_max_pairs=audit)}

    def split(self, fold_id='f1'):
        return next(f for f in self.manifest['folds'] if f['id'] == fold_id)['split']

    def test_verify_passes_and_prints_rotation(self):
        result = folds.verify(self.private, self.path)
        self.assertEqual(result['folds'], 2)
        self.assertTrue(all(sum(r.values()) == 2 for r in result['rotation'].values()))

    def rebuild(self):
        self.counts, excluded, sha = folds.collect(self.private, 'store-site')
        self.manifest = folds.build_manifest(
            self.counts, manifest_id='folds-toy', seeds=[1, 2], site_id='store-site',
            known_groups={'GA': ['M03', 'M04']}, batch_boundaries=[], block_size=3,
            created_at='t', excluded=excluded, classes_sha256=sha)
        self.path = self.write_manifest(self.manifest)
        self.use_fold('f1')

    def test_explicit_scope_frames_land_in_their_own_splits(self):
        for n in range(1, 7):
            code = f'M0{n}'
            record = self.private.read_json(data.home(self.private, code) / 'labels.json')
            record['labels']['frames']['f0'].update(
                exhaustive=True, exhaustive_classes=['mirror', 'refrigerator'])
            self.save_owner(code, record)
        self.rebuild()
        with patch.object(exporter, 'explicit_scope_enabled', return_value=True):
            self.run_export('scope')
        export = self.read('export.json', name='scope')
        for role, codes in self.split().items():
            images = self.read(f'{role}.json', name='scope')['images']
            self.assertEqual({i['code'] for i in images}, set(codes))
            self.assertTrue(all(i['exhaustive_category_ids'] == [1, 2]
                                for i in images if i['frame_id'] == 'f0'))
            for code in codes:
                self.assertEqual(export['owner_snapshots'][code]['explicit_scope']['frames'], 1)

    def test_heldout_test_home_at_the_same_site_still_leaks(self):
        self.owner('E09', role='test', site='store-site')
        with self.assertRaisesRegex(ValueError, 'TestTrainingLeak'):
            self.run_export('leak')

    def test_classes_and_rng_pins_fail_closed(self):
        value = json.loads(self.path.read_text())
        value['inputs']['classes_sha256'] = '0' * 64
        self.path.write_text(folds.dump(value))
        self.use_fold('f1')
        with self.assertRaises(ValueError):
            self.run_export('classes')
        value = copy.deepcopy(self.manifest)
        value['rng']['python'] = [3, 11]
        self.path.write_text(folds.dump(value))
        self.use_fold('f1')
        with self.assertRaises(folds.FoldManifestInvalid):
            self.run_export('python')

    def test_cli_build_writes_counts_only_manifest_and_refuses_overwrite(self):
        groups = self.package / 'groups.json'
        groups.write_text(json.dumps({'GA': ['M03', 'M04']}))
        out = self.package / 'built.json'
        args = cli.parser().parse_args(['folds', 'build', '--seeds', '1,2', '--out', str(out),
                                        '--site', 'store-site', '--known-groups-file', str(groups),
                                        '--batch-boundaries', 'M99'])
        result = folds.cli_build(self.private, args)
        self.assertEqual((result['codes'], result['groups']), (6, 3))
        self.assertEqual(result['sha256'], hashlib.sha256(out.read_bytes()).hexdigest())
        self.assertEqual(json.loads(out.read_text())['inputs']['codes'], sorted(self.counts))
        self.assertEqual(folds.verify(self.private, out)['codes'], 6)
        with self.assertRaises(FileExistsError):
            folds.cli_build(self.private, args)

    def test_fold_export_writes_three_files_and_records_the_fold(self):
        stats = self.run_export('f1')
        self.assertEqual(stats['images'], dict(train=4, val=4, test=4))
        split = self.split()
        for role in ('train', 'val', 'test'):
            images = self.read(f'{role}.json', name='f1')['images']
            self.assertEqual({i['code'] for i in images}, set(split[role]))
            self.assertEqual({i.get('domain') for i in images},
                             {None} if role == 'train' else {'store-fold-' + role})
        export = self.read('export.json', name='f1')
        self.assertEqual(export['codes'], split)
        self.assertEqual(export['tainted'], dict(val_same_site=True, test_same_site=True, reason='fold-cv'))
        self.assertEqual(export['fold']['fold_id'], 'f1')
        self.assertEqual(export['fold']['manifest_sha256'], self.config['owner']['fold']['sha256'])
        self.assertIn('folds.py', export['source_sha256'])
        row = self.private.rows('runs.jsonl')[0]
        self.assertEqual((row['codes'], row['fold_id']), (split, 'f1'))
        self.assertEqual(row['fold_manifest_sha256'], export['fold']['manifest_sha256'])
        for key in ('train_vs_val', 'train_vs_test', 'val_vs_test'):
            self.assertIn('near_duplicates_' + key, export['dropped'])

    def test_same_fold_twice_is_byte_identical(self):
        self.run_export('a')
        self.run_export('b')
        for name in ('train.json', 'val.json', 'test.json'):
            self.assertEqual((self.private.path('exports', 'a') / name).read_bytes(),
                             (self.private.path('exports', 'b') / name).read_bytes())

    def test_fold_config_is_refused_by_export_test_and_with_val_codes_or_codes(self):
        with self.assertRaises(folds.FoldConfigNotAllowedForTest):
            self.run_export('t', test=True)
        self.config['owner']['val_codes'] = ['M01']
        with self.assertRaises(folds.FoldWithValCodes):
            self.run_export('v')
        self.config['owner']['val_codes'] = []
        self.config['owner']['codes'] = ['M01']
        with self.assertRaises(PublicMetadataError):
            self.run_export('c')
        self.config['owner'].update(codes='fold')
        self.config['owner']['fold']['sha256'] = 'XYZ'
        with self.assertRaises(PublicMetadataError):
            self.run_export('s')

    def test_manifest_edit_after_pinning_invalidates_the_export(self):
        self.path.write_text(self.path.read_text() + ' ')
        with self.assertRaises(folds.FoldManifestShaMismatch):
            self.run_export('x')
        self.assertFalse(self.private.path('exports', 'x').exists())

    def test_changed_labels_and_registry_fail_closed(self):
        record = self.private.read_json(data.home(self.private, 'M02') / 'labels.json')
        original = copy.deepcopy(record)
        record['revision'] += 1  # a review-service restart bumps revision/saved_at only
        self.save_owner('M02', record)
        folds.verify(self.private, self.path)
        frame = next(f for f in record['labels']['frames'].values() if f['boxes'])
        frame['boxes'][0]['box'] = [v + 1 for v in frame['boxes'][0]['box']]
        self.save_owner('M02', record)
        with self.assertRaises(folds.FoldLabelsChanged):
            self.run_export('x')
        with self.assertRaises(folds.FoldLabelsChanged):
            folds.verify(self.private, self.path)
        self.save_owner('M02', original)
        registry = self.private.read_json('class-eras', 'era4-homes.json')
        registry['homes']['M05'] = '0' * 64
        self.private.write_json(self.private.path('class-eras', 'era4-homes.json'), registry)
        with self.assertRaises(folds.FoldRegistryChanged):
            folds.verify(self.private, self.path)

    def test_store_site_role_and_val_pending_requirements(self):
        for field, value, error in (('kind', 'home', 'FoldStoreRequired'),
                                    ('site_id', 'other', 'InvalidExportRole'),
                                    ('role', 'calibration', 'InvalidExportRole|HeldoutHomeRequired')):
            with self.subTest(field=field):
                meta = data.meta(self.private, 'M03')
                old = meta[field]
                self.private.write_json(data.home(self.private, 'M03') / 'meta.json', dict(meta, **{field: value}))
                with self.assertRaisesRegex(ValueError, error):
                    self.run_export('x' + field)
                with self.assertRaisesRegex(ValueError, error):
                    folds.verify(self.private, self.path)
                self.private.write_json(data.home(self.private, 'M03') / 'meta.json', dict(meta, **{field: old}))
        record = self.private.read_json(data.home(self.private, 'M01') / 'labels.json')
        record['labels']['frames']['f0']['pending_classes'] = ['mirror']
        self.save_owner('M01', record)
        with self.assertRaisesRegex(ValueError, 'PendingReviewRequired'):
            self.run_export('pending')

    def test_shared_video_hash_across_splits_and_forgotten_code_refuse(self):
        meta = data.meta(self.private, 'M05')
        meta['videos'] = meta['videos'] + data.meta(self.private, 'M01')['videos']
        self.private.write_json(data.home(self.private, 'M05') / 'meta.json', meta)
        with self.assertRaisesRegex(ValueError, 'VideoSplitLeak'):
            self.run_export('leak')
        with self.assertRaisesRegex(ValueError, 'VideoSplitLeak'):
            folds.verify(self.private, self.path)
        self.private.write_json(data.home(self.private, 'M05') / 'meta.json', data.meta(self.private, 'M05') | dict(
            videos=meta['videos'][:1]))
        self.private.append_row('forgotten.jsonl', dict(code='M06', video_sha256=[]))
        with self.assertRaisesRegex(ValueError, 'ForgottenExportInput'):
            self.run_export('forgotten')

    def test_era_precondition_fails_closed_while_latest_era_is_unserved(self):
        exporter.CLASS_ERAS[-1]['served_from'] = None
        with self.assertRaisesRegex(ValueError, 'UnknownClassEra'):
            self.run_export('x')
        with self.assertRaisesRegex(ValueError, 'UnknownClassEra'):
            folds.verify(self.private, self.path)
        with self.assertRaisesRegex(ValueError, 'UnknownClassEra'):
            folds.collect(self.private, 'store-site')

    def dhash_by_frame(self, forced):
        def synthetic(path):
            code, frame = re.search(r'/(M\d+)/frames/synthetic-(\d)', str(path)).groups()
            if (code, frame) in forced:
                return forced[(code, frame)]
            return int.from_bytes(hashlib.sha256(f'{code}{frame}'.encode()).digest()[:8], 'big')
        return patch('renoda_data.public_meta.dhash', side_effect=synthetic)

    def test_near_duplicates_test_frames_never_dropped(self):
        split = self.split()
        train, val, test = (split[r][0] for r in ('train', 'val', 'test'))
        # train == val == test: train is attributed to val, val to test, test is kept.
        with self.dhash_by_frame({(c, '0'): 0 for c in (train, val, test)}):
            self.run_export('all')
        dropped = self.read('export.json', name='all')['dropped']
        self.assertEqual((dropped['near_duplicates_train_vs_val'], dropped['near_duplicates_val_vs_test'],
                          dropped['near_duplicates_train_vs_test']), (1, 1, 0))
        self.assertEqual(len(self.read('test.json', name='all')['images']), 4)
        # train == test only.
        with self.dhash_by_frame({(c, '0'): 0 for c in (train, test)}):
            self.run_export('tt')
        dropped = self.read('export.json', name='tt')['dropped']
        self.assertEqual((dropped['near_duplicates_train_vs_test'], dropped['near_duplicates_train_vs_val']), (1, 0))
        self.assertEqual(len(self.read('train.json', name='tt')['images']), 3)

    def test_audit_gate_counts_cross_split_group_pairs(self):
        split = self.split()
        forced = {(split['train'][0], '0'): 0, (split['test'][0], '0'): 0}
        with self.dhash_by_frame(forced):
            self.use_fold('f1', audit=0)
            with self.assertRaises(folds.GroupOverlapAudit):
                self.run_export('gate')
            self.use_fold('f1', audit=1)
            self.run_export('gate-ok')

    def test_public_val_rows_stay_in_val_and_never_enter_test(self):
        image = dict(file_name='/p.jpg', width=10, height=10, source='openimages',
                     exhaustive_category_ids=[], ignore_regions=[])
        self.cache['records'] = [dict(key=('oi', 'x'), split='val', image=image, annotations=[],
                                      attribution={'licence': 'CC BY 4.0'}, dhash=(1 << 40) - 1)]
        with patch.object(exporter, 'check_image_paths'), patch('renoda_data.public_meta.assert_oi_mapping'):
            stats = self.run_export('pub')
        self.assertEqual(stats['images'], dict(train=4, val=5, test=4))
        self.assertEqual({i['source'] for i in self.read('test.json', name='pub')['images']}, {'owner'})

    def test_non_fold_exports_are_unchanged_by_fold_support(self):
        self.config['owner'] = {'codes': ['M01', 'M02'], 'val_codes': ['M02']}
        stats = self.run_export('plain')
        self.assertEqual(stats['images'], dict(train=2, val=2))
        self.assertFalse(self.private.path('exports', 'plain', 'test.json').exists())
        self.assertNotIn('fold', self.read('export.json', name='plain'))
        self.assertTrue(self.read('export.json', name='plain')['tainted']['val_same_site'])


class CliTests(unittest.TestCase):
    def test_folds_subcommands_parse(self):
        args = cli.parser().parse_args(['folds', 'build', '--seeds', '1,2', '--out', 'x.json'])
        self.assertEqual((args.folds_command, args.site), ('build', 'erkanlar-ayvali'))
        self.assertEqual(cli.parser().parse_args(['folds', 'verify', 'm.json']).folds_command, 'verify')
        self.assertEqual(cli.parser().parse_args(['folds', 'audit', 'm.json']).folds_command, 'audit')


if __name__ == '__main__':
    pytest.main([__file__])
