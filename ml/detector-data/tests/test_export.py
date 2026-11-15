"""Training exports exercise generated pixels and private synthetic metadata only."""

import copy
import csv
import hashlib
import json
import random
import socket
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from support import init, synthetic_root

from renoda_data import data
from renoda_data import export as exporter


class ExportTests(unittest.TestCase):
    def setUp(self):
        eras = copy.deepcopy(exporter.CLASS_ERAS)
        eras[1]['served_from'] = '2026-10-18T00:00:00Z'
        eras[2]['served_from'] = '2026-10-20T00:00:00Z'
        self.enterContext(patch.object(exporter, 'CLASS_ERAS', eras))
        self.context = synthetic_root()
        self.private = self.context.__enter__()
        self.addCleanup(self.context.__exit__, None, None, None)
        self.config_path = self.private.path('config.yaml')
        self.config = {
            'classes': ['mirror', 'refrigerator'],
            'owner': {'codes': 'all-finished', 'val_codes': [],
                      'm01_all_frames_rechecked': False},
            'public': {'manifest': str(self.private.path('public', 'manifest.jsonl')),
                       'train_total_cap': 10, 'train_per_class_cap': 10, 'seed': 20261017},
            'exclude_origins': [], 'min_box_px': 4,
        }
        self.cache = {'records': [], 'dropped': {}, 'related': {}}
        self.cache_mock = self.enterContext(patch(
            'renoda_data.public_meta.cached_public', side_effect=lambda *_: copy.deepcopy(self.cache)))
        self.write_config()

    def write_config(self):
        self.private.write_json(self.config_path, self.config)

    def box(self, *, label='mirror', bounds=None, accepted=True, ignore=False,
            origin='owner', identity='mirror_1', identifier='box1'):
        return {'id': identifier, 'class': label, 'box': bounds or [10, 12, 50, 60],
                'accepted': accepted, 'ignore': ignore, 'origin': origin,
                'instance_id': identity, 'provenance': []}

    def owner(self, code='E01', *, role='train', site=None, finished=True,
              reviewed=None, frames=1, era_after=True, revision=4, backup_revision=0):
        private = self.private
        init(private, code, role=role, site=site, kind='store' if code.startswith('M') else 'home')
        root = data.home(private, code)
        digest = hashlib.sha256(code.encode()).hexdigest()
        metadata = data.meta(private, code)
        metadata['videos'] = [{'file': 'synthetic.mov', 'sha256': digest}]
        private.write_json(root / 'meta.json', metadata)
        items = []
        labels = {'schema_version': 1, 'inventory_done': True, 'finished': finished,
                  'objects': [{'id': 'mirror_1', 'class': 'mirror'}],
                  'timing': {}, 'frames': {}}
        for i in range(frames):
            key, filename = f'f{i}', f'synthetic-{i}.jpg'
            rng = random.Random(f'{code}-{i}')
            image = Image.new('RGB', (100, 80))
            image.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256))
                           for _ in range(8000)])
            image.save(private.path(root / 'frames' / filename), format='JPEG')
            items.append({'id': key, 'file': filename, 'width': 100, 'height': 80,
                          'time_s': float(i), 'video_sha256': digest})
            labels['frames'][key] = {
                'reviewed': finished if reviewed is None else reviewed,
                'exhaustive': False, 'exhaustive_classes': [], 'ignore_regions': [],
                'boxes': [self.box(identifier=f'b{i}')], 'pending_classes': [],
            }
        private.write_json(root / 'frames.json', {'metadata': {}, 'frames': items,
                                                'keyframes': [item['id'] for item in items]})
        record = {'revision': revision, 'saved_at': '2026-10-17T12:00:00Z', 'labels': labels}
        private.write_json(root / 'labels.json', record)
        initial = copy.deepcopy(record)
        initial.update(revision=backup_revision,
                       saved_at=('2026-10-14T08:15:00Z' if era_after else '2026-10-13T00:00:00Z'))
        for frame in initial['labels']['frames'].values():
            frame['reviewed'] = False
        private.mkdir(root / 'backups')
        private.write_json(root / 'backups' / f'labels-20261014T081500-r{backup_revision}.json', initial)
        return record

    def save_owner(self, code, record):
        self.private.write_json(data.home(self.private, code) / 'labels.json', record)

    def run_export(self, name='synthetic', *, test=False):
        self.write_config()
        if not self.private.path('class-eras', 'era4-homes.json').exists():
            self.snapshot_era()
        return exporter.export_dataset(self.private, name, self.config_path, test=test)

    def snapshot_era(self):
        codes = [meta['code'] for meta in data.all_meta(self.private)]
        if not self.private.path('class-eras', 'era3-homes.json').exists():
            exporter.snapshot_class_era(self.private, self.config, 'era3', codes)
        exporter.snapshot_class_era(self.private, self.config, 'era4', codes)

    def read(self, file='train.json', *, name='synthetic', test=False):
        return self.private.read_json(self.private.path('eval' if test else 'exports', name, file))

    def test_finished_reviewed_only_and_never_mutates_review_state(self):
        self.owner()
        self.owner('E02', finished=False, reviewed=True)
        self.owner('E03', frames=2)
        record = self.private.read_json(data.home(self.private, 'E03') / 'labels.json')
        record['labels']['frames']['f1']['reviewed'] = False
        self.save_owner('E03', record)
        # A live review token and lock must survive this read-only snapshot unchanged.
        root = data.home(self.private, 'E01')
        self.snapshot_era()
        self.private.write_text(root / '.review-token', 'synthetic-secret-token')
        self.private.write_text(root / '.review.lock', '12345')
        with patch('renoda_data.review_server.Store', side_effect=AssertionError('StoreCalled')), patch(
            'renoda_data.privacy.clear_review_lock', side_effect=AssertionError('ClearCalled')
        ), patch('renoda_data.data.clear_review_lock', side_effect=AssertionError('ClearCalled')):
            counts = self.run_export()
        self.assertEqual(counts['images'], {'train': 2, 'val': 0})
        self.assertEqual({i['code'] for i in self.read()['images']}, {'E01', 'E03'})
        self.assertEqual((root / '.review-token').read_text(), 'synthetic-secret-token')
        self.assertEqual((root / '.review.lock').read_text(), '12345')

    def test_boxes_clamp_positive_and_convert_all_removed_boxes_to_ignore(self):
        record = self.owner()
        frame = record['labels']['frames']['f0']
        frame['ignore_regions'] = [[0, 0, 10, 10]]
        frame['boxes'] = [
            self.box(bounds=[-5, 12, 105, 90], identifier='positive'),
            self.box(ignore=True, identifier='ignored'),
            self.box(origin='teacher', identifier='excluded'),
            self.box(bounds=[1, 1, 3, 30], identifier='tiny'),
            self.box(label='chair', identifier='unmapped'),
            self.box(bounds=[110, 0, 120, 15], identifier='outside'),
        ]
        self.config['exclude_origins'] = ['teacher']
        self.save_owner('E01', record)
        self.run_export()
        output = self.read()
        self.assertEqual(len(output['annotations']), 1)
        annotation = output['annotations'][0]
        self.assertEqual(annotation['bbox'], [0, 12, 100, 68])
        self.assertEqual(annotation['area'], 6800)
        self.assertFalse(annotation['background'])
        regions = output['images'][0]['ignore_regions']
        self.assertEqual(len(regions), 5)
        self.assertEqual(sum(r['category_id'] is None for r in regions), 2)
        self.assertEqual(sum(r['category_id'] == 1 for r in regions), 3)

    def test_background_and_owner_provenance(self):
        record = self.owner()
        record['labels']['objects'] = [{'id': 'arka_mirror_1', 'class': 'mirror'}]
        record['labels']['frames']['f0']['boxes'] = [
            self.box(identity='arka_mirror_1', origin='teacher-corrected')]
        self.save_owner('E01', record)
        self.run_export()
        annotation = self.read()['annotations'][0]
        self.assertTrue(annotation['background'])
        self.assertEqual(annotation['origin'], 'teacher-corrected')
        self.assertEqual(annotation['instance_id'], 'arka_mirror_1')

    def test_pending_boxes_and_classes_refuse_without_publishing(self):
        for field, value in [('pending_boxes', [self.box()]), ('pending_classes', ['mirror'])]:
            with self.subTest(field=field):
                record = self.owner('E01') if not data.home(self.private, 'E01').exists() else (
                    self.private.read_json(data.home(self.private, 'E01') / 'labels.json'))
                record['labels']['frames']['f0'].pop('pending_boxes', None)
                record['labels']['frames']['f0']['pending_classes'] = []
                record['labels']['frames']['f0'][field] = value
                self.save_owner('E01', record)
                with self.assertRaises(ValueError):
                    self.run_export(field)
                self.assertFalse(self.private.path('exports', field).exists())

    def test_current_era_revision_zero_is_exhaustive(self):
        self.owner()
        self.config['classes'].append('room_divider')
        self.run_export()
        self.assertEqual(self.read()['images'][0]['exhaustive_category_ids'], [1, 2, 3])
        manifest = self.read('export.json')
        snapshot = manifest['owner_snapshots']['E01']
        self.assertEqual(snapshot['revision'], 4)
        self.assertEqual(snapshot['saved_at'], '2026-10-17T12:00:00Z')
        self.assertEqual(snapshot['sha256'], data.sha256(data.home(self.private, 'E01') / 'labels.json'))

    def test_old_era_earliest_backup_and_owner_recheck_override(self):
        self.owner('M01', frames=2, era_after=False, backup_revision=3211)
        self.config['classes'].append('room_divider')
        backup = next((data.home(self.private, 'M01') / 'backups').glob('*.json'))
        value = self.private.read_json(backup)
        value['labels']['frames']['f0']['reviewed'] = True
        self.private.write_json(backup, value)
        self.run_export('old')
        output = {i['frame_id']: i for i in self.read(name='old')['images']}
        self.assertEqual(output['f0']['exhaustive_category_ids'], [1, 2])
        self.assertEqual(output['f1']['exhaustive_category_ids'], [1, 2, 3])
        self.config['owner']['m01_all_frames_rechecked'] = True
        # A separate generated pre-deployment fixture exercises the legacy override.
        for tag in ('era3', 'era4'):
            self.private.path('class-eras', tag + '-homes.json').unlink()
            (data.home(self.private, 'M01') / ('class-era-' + tag + '.json')).unlink()
        self.run_export('rechecked')
        self.assertTrue(all(i['exhaustive_category_ids'] == [1, 2, 3]
                            for i in self.read(name='rechecked')['images']))

    def test_train_and_test_exports_share_frozen_48_and_new_61_rule_and_count_ledger(self):
        self.config['classes'] = exporter.latest_classes()[0]
        for code, role in [('E01', 'train'), ('E02', 'test')]:
            record = self.owner(code, role=role, frames=2)
            record['labels']['frames']['f0'].update(
                exhaustive=True, exhaustive_classes=self.config['classes'][:48])
            record['labels']['frames']['f1']['reviewed'] = False
            self.save_owner(code, record)
        self.snapshot_era()
        for code in ('E01', 'E02'):
            record = self.private.read_json(data.home(self.private, code) / 'labels.json')
            record['labels']['frames']['f1']['reviewed'] = True
            self.save_owner(code, record)
        self.run_export()
        self.run_export('heldout', test=True)
        for name, test, output in [('synthetic', False, 'train.json'), ('heldout', True, 'val.json')]:
            images = self.read(output, name=name, test=test)['images']
            self.assertEqual({i['frame_id']: len(i['exhaustive_category_ids']) for i in images},
                             {'f0': 48, 'f1': 61})
        ledger = self.private.rows('runs.jsonl')[0]['class_era_decisions']['E01']
        self.assertEqual(ledger['frame_counts_by_class_count'], {'40': 0, '48': 1, '58': 0, '61': 1})
        self.assertEqual(ledger['era_tag'], 'era4')
        self.assertEqual(ledger['source_registry_sha256'], data.sha256(
            self.private.path('class-eras', 'era3-homes.json')))
        self.assertNotIn('unreviewed_frame_ids', json.dumps(ledger))

    def test_train_test_ledgers_cover_all_four_sizes_and_all_label_frames(self):
        self.config['classes'] = exporter.latest_classes()[0]
        for code, role in [('E01', 'train'), ('E02', 'test')]:
            record = self.owner(code, role=role, frames=4, era_after=False)
            for i, frame in enumerate(record['labels']['frames'].values()):
                frame['reviewed'] = i < 2
            self.save_owner(code, record)
            path = next((data.home(self.private, code) / 'backups').glob('*.json'))
            backup = self.private.read_json(path)
            backup['labels']['frames']['f0']['reviewed'] = True
            self.private.write_json(path, backup)
        codes = [meta['code'] for meta in data.all_meta(self.private)]
        exporter.snapshot_class_era(self.private, self.config, 'era3', codes)
        for code in codes:
            record = self.private.read_json(data.home(self.private, code) / 'labels.json')
            for i, frame in enumerate(record['labels']['frames'].values()):
                frame['reviewed'] = i == 2
            self.save_owner(code, record)
        self.snapshot_era()
        for code in codes:
            record = self.private.read_json(data.home(self.private, code) / 'labels.json')
            for frame in record['labels']['frames'].values():
                frame['reviewed'] = True
            self.save_owner(code, record)
        for test, name, file, code in [(False, 'train-sizes', 'train.json', 'E01'),
                                       (True, 'test-sizes', 'val.json', 'E02')]:
            self.run_export(name, test=test)
            output = self.read(file, name=name, test=test)
            self.assertEqual({image['frame_id']: len(image['exhaustive_category_ids'])
                              for image in output['images']}, dict(f0=40, f1=48, f2=58, f3=61))
            ledger = self.read('export.json', name=name, test=test)['owner_snapshots'][code][
                'exhaustive_decision']
            self.assertEqual(ledger['frame_counts_by_class_count'],
                             {'40': 1, '48': 1, '58': 1, '61': 1})
            self.assertEqual(sum(ledger['frame_counts_by_class_count'].values()), 4)
            self.assertEqual(ledger['rule'], 'frozen_era3_sizes_plus_era4')

    def test_ledger_refuses_an_unexpected_class_set_size(self):
        self.owner()
        with patch.object(exporter, 'era_decision', return_value=({}, lambda _: set(range(49)))):
            with self.assertRaisesRegex(ValueError, 'InvalidEraClassCount'):
                self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_wrong_classes_hash_fails_closed(self):
        self.owner()
        path = self.private.path('wrong-classes.json')
        self.private.write_json(path, {'classes': ['mirror']})
        with patch.object(exporter, 'CLASSES_PATH', path), self.assertRaises(ValueError):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_store_val_codes_taint_and_owner_key_includes_code(self):
        self.owner('M01', site='synthetic-site')
        self.owner('M02', site='synthetic-site')
        self.config['owner']['val_codes'] = ['M02']
        self.run_export()
        self.assertEqual(len(self.read()['images']), 1)
        self.assertEqual(len(self.read('val.json')['images']), 1)
        self.assertTrue(self.read('export.json')['tainted']['val_same_site'])
        self.assertEqual(self.read('export.json')['codes'], {'train': ['M01'], 'val': ['M02']})

    def test_cross_split_video_leak_refuses(self):
        self.owner('E01')
        self.owner('E02', role='calibration')
        value = data.meta(self.private, 'E02')
        value['videos'] = data.meta(self.private, 'E01')['videos']
        self.private.write_json(data.home(self.private, 'E02') / 'meta.json', value)
        frames_path = data.home(self.private, 'E02') / 'frames.json'
        frames = self.private.read_json(frames_path)
        frames['frames'][0]['video_sha256'] = value['videos'][0]['sha256']
        self.private.write_json(frames_path, frames)
        with self.assertRaises(ValueError):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_same_site_calibration_leak_refuses(self):
        self.owner('E01', site='same-site')
        self.owner('E02', role='calibration', site='same-site')
        with self.assertRaises(ValueError):
            self.run_export()

    def test_cross_split_near_duplicate_drops_train(self):
        self.owner('E01')
        self.owner('E02', role='calibration')
        source = data.home(self.private, 'E01') / 'frames' / 'synthetic-0.jpg'
        target = data.home(self.private, 'E02') / 'frames' / 'synthetic-0.jpg'
        target.write_bytes(source.read_bytes())
        self.run_export()
        self.assertEqual(self.read()['images'], [])
        self.assertEqual(len(self.read('val.json')['images']), 1)
        self.assertGreaterEqual(self.read('export.json')['dropped']['near_duplicates'], 1)

    def test_ledger_and_heldout_site_refusal(self):
        self.owner()
        self.run_export()
        row = self.private.rows('runs.jsonl')[0]
        self.assertEqual(row['run_id'], 'export:synthetic')
        self.assertEqual(row['codes'], {'train': ['E01'], 'val': []})
        self.assertIn('e01', row['site_ids'])
        self.assertIn(data.meta(self.private, 'E01')['videos'][0]['sha256'], row['video_sha256'])
        self.owner('E02', role='test')
        metadata = data.meta(self.private, 'E02')
        metadata['site_id'] = 'e01'
        self.private.write_json(data.home(self.private, 'E02') / 'meta.json', metadata)
        with self.assertRaisesRegex(ValueError, 'HeldoutLeak'):
            self.run_export('heldout', test=True)
        self.assertFalse(self.private.path('eval', 'heldout').exists())

    def test_training_omits_test_homes_and_export_test_keeps_physical_id(self):
        self.owner()
        self.owner('E02', role='test')
        self.run_export()
        self.assertEqual({i['code'] for i in self.read()['images']}, {'E01'})
        self.run_export('heldout', test=True)
        output = self.read('val.json', name='heldout', test=True)
        self.assertEqual({i['code'] for i in output['images']}, {'E02'})
        self.assertEqual(output['annotations'][0]['instance_id'], 'mirror_1')

    def test_training_config_cannot_name_eval(self):
        self.owner()
        self.config['output'] = str(self.private.path('eval', 'unsafe'))
        with self.assertRaises(ValueError):
            self.run_export()

    def test_output_coco_absolute_paths_and_atomic_publication(self):
        self.owner()
        import os
        rename = os.rename
        publications = []

        def observed(source, target, *args, **kwargs):
            publications.append((Path(source), Path(target)))
            self.assertTrue((Path(source) / 'export.json').is_file())
            self.assertFalse(Path(target).exists())
            return rename(source, target, *args, **kwargs)

        with patch.object(exporter.os, 'rename', side_effect=observed):
            self.run_export()
        self.assertEqual(len(publications), 1)
        source, target = publications[0]
        self.assertEqual(source, self.private.path('.tmp', 'export-synthetic'))
        self.assertEqual(target, self.private.path('exports', 'synthetic'))
        output = self.read()
        self.assertEqual(output['categories'], [{'id': 1, 'name': 'mirror'},
                                               {'id': 2, 'name': 'refrigerator'}])
        identifiers = {i['id'] for i in output['images']}
        self.assertEqual(len(identifiers), len(output['images']))
        for image in output['images']:
            path = Path(image['file_name'])
            self.assertTrue(path.is_absolute() and path.is_file() and not path.is_symlink())
            self.assertTrue(path.is_relative_to(self.private.root))
        for annotation in output['annotations']:
            self.assertIn(annotation['image_id'], identifiers)
            self.assertEqual(annotation['iscrowd'], 0)
        notice = (target / 'NOTICE.txt').read_text()
        self.assertIn('CC BY 4.0', notice)
        with (target / 'ATTRIBUTION.csv').open(newline='') as handle:
            self.assertEqual(next(csv.reader(handle)), ['image_id', 'source', 'split', 'licence',
                                                       'author', 'author_url', 'original_url', 'title'])
        self.assertIsInstance(self.read('stats.json'), dict)
        with self.assertRaises(ValueError):
            self.run_export()

    def test_forget_parses_real_export_and_taints_ledger(self):
        self.owner()
        self.run_export()
        result = data.forget(self.private, 'E01', 'E01')
        self.assertEqual(result['deleted']['exports'], 1)
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertEqual(result['tainted_runs'], ['export:synthetic'])

    def test_owner_symlink_image_refuses(self):
        self.owner()
        source = data.home(self.private, 'E01') / 'frames' / 'synthetic-0.jpg'
        destination = self.private.path('other.jpg')
        source.rename(destination)
        source.symlink_to(destination)
        with self.assertRaises(ValueError):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_export_has_no_network(self):
        self.owner()

        class NoSocket(socket.socket):
            def __init__(self, *args, **kwargs):
                raise AssertionError('SocketAttempt')

        with patch('socket.socket', NoSocket):
            self.run_export()
        self.assertEqual(len(self.read()['images']), 1)

    def test_returned_counts_do_not_contain_private_metadata(self):
        self.owner()
        result = self.run_export()
        encoded = json.dumps(result)
        for text in ('synthetic-consent-secret', str(self.private.root), 'synthetic-0.jpg',
                     'consent_ref', 'mirror_1', 'video_sha256'):
            self.assertNotIn(text, encoded)

    def test_revision_zero_before_class_era_preserves_original_classes_only(self):
        self.owner('M01', frames=2, era_after=False)
        self.config['classes'].append('room_divider')
        backup = next((data.home(self.private, 'M01') / 'backups').glob('*.json'))
        record = self.private.read_json(backup)
        record['labels']['frames']['f0']['reviewed'] = True
        self.private.write_json(backup, record)
        self.run_export()
        output = {i['frame_id']: i for i in self.read()['images']}
        self.assertEqual(output['f0']['exhaustive_category_ids'], [1, 2])
        self.assertEqual(output['f1']['exhaustive_category_ids'], [1, 2, 3])

    def public_record(self, source='openimages', *, split='train', key='public1'):
        from renoda_data import public_meta

        directory = self.private.mkdir('public', 'images')
        path = directory / f'{key}.jpg'
        rng = random.Random(key)
        image = Image.new('RGB', (100, 80))
        image.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256))
                       for _ in range(8000)])
        image.save(path, format='JPEG')
        return {'key': key, 'split': split,
                'image': {'file_name': str(path), 'width': 100, 'height': 80, 'source': source,
                          'exhaustive_category_ids': [1], 'ignore_regions': []},
                'annotations': [{'category_id': 1, 'bbox': [1, 2, 30, 40], 'area': 1200,
                                 'iscrowd': 0, 'origin': 'public', 'background': False}],
                'attribution': {'licence': 'CC BY 4.0', 'author': 'Synthetic Author',
                                'author_url': 'https://example.invalid/author',
                                'original_url': 'https://example.invalid/source',
                                'title': 'Synthetic title'},
                'dhash': public_meta.dhash(path), 'group_keys': []}

    def test_public_coco_attribution_preserves_oi_and_lvis_metadata(self):
        oi = self.public_record()
        lvis = self.public_record('lvis', split='val', key='public2')
        lvis['attribution'] = {'licence': 'CC BY-SA 2.0', 'author': '', 'author_url': '',
                               'title': '', 'original_url': 'https://example.invalid/flickr'}
        self.cache['records'] = [oi, lvis]
        self.cache['related'] = {'sofa': ['loveseat']}
        self.run_export()
        self.assertEqual(self.read()['images'][0]['source'], 'openimages')
        self.assertEqual(self.read('val.json')['images'][0]['source'], 'lvis')
        self.assertEqual(self.read('export.json')['related'], {'sofa': ['loveseat']})
        target = self.private.path('exports', 'synthetic', 'ATTRIBUTION.csv')
        with target.open(newline='') as handle:
            rows = list(csv.DictReader(handle))
        self.assertEqual(len(rows), 2)
        by_source = {row['source']: row for row in rows}
        self.assertEqual(by_source['openimages']['author'], 'Synthetic Author')
        self.assertEqual(by_source['lvis']['original_url'], 'https://example.invalid/flickr')
        self.assertEqual(by_source['lvis']['licence'], 'CC BY-SA 2.0')
        self.assertEqual(by_source['lvis']['author'], '')

    def holdout(self, entries, name='holdout.json'):
        self.private.write_json(self.private.path(name), entries)
        self.config['public']['holdout_dhashes'] = name

    def holdout_image(self, record, *, rotated=False):
        """A holdout copy of a public record's pixels; `rotated` stores them turned 90 degrees with EXIF 6."""
        directory = self.private.mkdir('public', 'holdout')
        with Image.open(record['image']['file_name']) as source:
            pixels = source.convert('RGB')
        if rotated:
            exif = Image.Exif()
            exif[274] = 6  # stored sideways; viewers rotate it back
            pixels.transpose(Image.Transpose.ROTATE_90).save(directory / 'rotated.png', exif=exif)
            return 'holdout/rotated.png'
        pixels.save(directory / 'exact.png')
        return 'holdout/exact.png'

    def test_holdout_drops_exact_and_exif_rotated_duplicates_and_counts_them(self):
        from renoda_data import public_meta

        exact, rotated = self.public_record(key='dup-exact'), self.public_record(split='val', key='dup-rotated')
        keep = self.public_record('lvis', key='keep')
        self.cache['records'] = [exact, rotated, keep]
        self.holdout([dict(file=self.holdout_image(exact)), dict(file=self.holdout_image(rotated, rotated=True))])
        # The sideways file alone would not match as stored; only the EXIF-transposed hash does.
        sideways = self.private.path('public', 'holdout', 'rotated.png')
        self.assertGreater((public_meta.dhash(sideways) ^ rotated['dhash']).bit_count(), 6)
        self.assertEqual(public_meta.dhash(sideways, transpose=True), rotated['dhash'])
        self.run_export()
        self.assertEqual([i['file_name'] for i in self.read()['images']], [keep['image']['file_name']])
        self.assertEqual(self.read('val.json')['images'], [])
        dropped = self.read('stats.json')['dropped']
        self.assertEqual((dropped['holdout_dhash'], dropped['holdout_flickr'], dropped['holdout_oi_id']), (2, 0, 0))
        self.assertEqual(self.read('export.json')['public_holdout']['entries'], 2)
        self.assertEqual(self.read('export.json')['public_holdout']['unmatched_entries'], 0)

    def test_holdout_drops_flickr_and_open_images_id_matches(self):
        by_group = self.public_record(key='by-group')
        by_group['group_keys'] = ['flickr:555', 'md5:abc']
        by_url = self.public_record('lvis', key='by-url')
        by_url['attribution']['original_url'] = 'https://farm1.staticflickr.com/7/777_abcdef.jpg'
        by_oi = self.public_record(key='openimages:train:oiabc')
        keep = self.public_record(key='keep')
        keep['group_keys'] = ['flickr:999']
        self.cache['records'] = [by_group, by_url, by_oi, keep]
        self.holdout([dict(flickr_id=555), dict(original_url='https://www.flickr.com/photos/x/777/'),
                      dict(oi_id='oiabc'), dict(original_url='https://commons.example.invalid/File:x.jpg')])
        self.run_export()
        # The Commons-style URL cannot match anything (no file, no Flickr id): reported, not silent.
        self.assertEqual(self.read('export.json')['public_holdout']['unmatched_entries'], 1)
        self.assertEqual(len(self.read()['images']) + len(self.read('val.json')['images']), 1)
        dropped = self.read('stats.json')['dropped']
        self.assertEqual((dropped['holdout_dhash'], dropped['holdout_flickr'], dropped['holdout_oi_id']), (0, 2, 1))

    def test_holdout_key_absent_changes_nothing(self):
        exact = self.public_record(key='dup-exact')
        self.cache['records'] = [exact]
        self.run_export('plain')
        self.assertEqual(len(self.read(name='plain')['images']), 1)
        self.assertFalse([k for k in self.read('stats.json', name='plain')['dropped'] if k.startswith('holdout')])
        self.assertNotIn('public_holdout', self.read('export.json', name='plain'))

    def test_malformed_holdout_list_is_invalid_export_config(self):
        from renoda_data import public_meta

        record = self.public_record()
        self.cache['records'] = [record]
        self.private.path('public', 'holdout').mkdir(exist_ok=True)
        self.private.path('public', 'holdout', 'text.png').write_bytes(b'not an image')
        for bad in ({}, [], ['x'], [{}], [{'unknown': 1}], [{'file': 'holdout/missing.png'}],
                    [{'file': 'holdout/text.png'}], [{'file': '../escape.png'}], [{'flickr_id': ''}],
                    [{'oi_id': True}], [{'file': ['a']}]):
            with self.subTest(bad=bad):
                self.holdout(bad)
                self.write_config()
                with self.assertRaisesRegex(public_meta.PublicMetadataError, '^InvalidExportConfig$'):
                    exporter.export_dataset(self.private, 'bad', self.config_path)
                self.assertFalse(self.private.path('exports', 'bad').exists())
        self.private.path('holdout.json').write_text('{not json')
        with self.assertRaisesRegex(public_meta.PublicMetadataError, '^InvalidExportConfig$'):
            exporter.export_dataset(self.private, 'bad', self.config_path)

    def test_zero_oi_boxes_sanity_refuses_before_publication_or_ledger(self):
        oi = self.public_record(split='val')
        oi['annotations'] = []
        self.cache['records'] = [oi, self.public_record('lvis', key='lvis-positive')]
        self.cache['oi_mapping'] = {'mapped_categories': [1], 'manifest_categories': [1]}
        with self.assertRaisesRegex(ValueError, '^PublicMappingSuspect$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertFalse(self.private.path('.tmp', 'export-synthetic').exists())
        self.assertEqual(self.private.rows('runs.jsonl'), [])

    def test_non_commercial_public_licence_refuses_before_publication_or_ledger(self):
        lvis = self.public_record('lvis', split='val', key='nc')
        lvis['attribution']['licence'] = 'http://creativecommons.org/licenses/by-nc-sa/2.0/'
        self.cache['records'] = [self.public_record(), lvis]
        with self.assertRaisesRegex(ValueError, '^DisallowedLicence$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertFalse(self.private.path('.tmp', 'export-synthetic').exists())
        self.assertEqual(self.private.rows('runs.jsonl'), [])

    def test_per_home_class_exclusion_turns_positives_into_ignore_regions_and_counts_them(self):
        self.owner('E01')
        self.owner('E02', site='e02')
        self.config['exclude_classes_by_home'] = {'E01': ['mirror']}
        stats = self.run_export()
        images = {i['code']: i for i in self.read()['images']}
        annotations = self.read()['annotations']
        self.assertEqual(images['E01']['exhaustive_category_ids'], [2])
        self.assertEqual(images['E01']['ignore_regions'], [dict(bbox=[10, 12, 50, 60], category_id=1)])
        self.assertEqual({a['image_id'] for a in annotations}, {images['E02']['id']})
        self.assertEqual(images['E02']['exhaustive_category_ids'], [1, 2])
        self.assertEqual(stats['excluded_class_boxes'], {'E01': 1})
        decisions = self.read('export.json')['owner_snapshots']
        self.assertEqual(decisions['E01']['exhaustive_decision']['excluded_classes'], ['mirror'])
        self.assertEqual(decisions['E01']['exhaustive_decision']['excluded_boxes'], 1)
        self.assertNotIn('excluded_classes', decisions['E02']['exhaustive_decision'])

    def test_per_home_class_exclusion_refuses_unknown_and_test_homes(self):
        self.owner('E01')
        self.owner('E02', role='test', site='e02')
        for excluded, error in (({'E09': ['mirror']}, 'UnknownExclusionHome'),
                                ({'E02': ['mirror']}, 'ExclusionNamesTestHome')):
            self.config['exclude_classes_by_home'] = excluded
            with self.assertRaisesRegex(ValueError, '^' + error + '$'):
                self.run_export()
            with self.assertRaisesRegex(ValueError, '^' + error + '$'):
                self.run_export('heldout', test=True)
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertEqual(self.private.rows('runs.jsonl'), [])

    def test_per_home_class_exclusion_config_is_validated(self):
        from renoda_data import public_meta
        for value in ({'E01': []}, {'E01': ['not_a_class']}, {'e01': ['mirror']}, ['E01'],
                      {'E01': ['mirror', 'mirror']}, {'E01': 'mirror'}):
            self.config['exclude_classes_by_home'] = value
            self.write_config()
            with self.assertRaisesRegex(public_meta.PublicMetadataError, '^InvalidExportConfig$'):
                public_meta.load_export_config(self.config_path)
        self.config['exclude_classes_by_home'] = {'E01': ['mirror', 'refrigerator']}
        self.write_config()
        self.assertEqual(public_meta.load_export_config(self.config_path)['exclude_classes_by_home'],
                         {'E01': ['mirror', 'refrigerator']})

    def test_oi_sanity_uses_final_records_after_near_duplicate_drop(self):
        oi = self.public_record()
        oi['annotations'] = []
        oi['dhash'] = 0
        lvis = self.public_record('lvis', split='val', key='val')
        lvis['dhash'] = 0
        self.cache['records'] = [oi, lvis]
        self.cache['oi_mapping'] = {'mapped_categories': [1], 'manifest_categories': [1]}
        self.run_export()
        self.assertEqual(self.read()['images'], [])
        self.assertEqual(len(self.read('val.json')['images']), 1)

    def test_owner_labels_read_once_under_lock_public_cache_prepared_outside(self):
        import contextlib

        self.owner()
        self.snapshot_era()
        state = {'locked': False, 'reads': 0, 'cache': 0}
        actual_read = Path.read_bytes
        actual_read_text = Path.read_text

        @contextlib.contextmanager
        def observed_lock(private):
            self.assertIs(private, self.private)
            self.assertFalse(state['locked'])
            state['locked'] = True
            try:
                yield
            finally:
                state['locked'] = False

        def observed_cache(*_):
            self.assertFalse(state['locked'])
            state['cache'] += 1
            return copy.deepcopy(self.cache)

        def observed_read(path):
            if path.name == 'labels.json':
                self.assertTrue(state['locked'])
                state['reads'] += 1
            return actual_read(path)

        def observed_text(path, *args, **kwargs):
            if path.name == 'labels.json':
                self.assertTrue(state['locked'])
                state['reads'] += 1
            return actual_read_text(path, *args, **kwargs)

        self.cache_mock.side_effect = observed_cache
        with patch.object(exporter, 'pipeline_lock', observed_lock), patch.object(
            Path, 'read_bytes', observed_read
        ), patch.object(Path, 'read_text', observed_text):
            self.run_export()
        self.assertEqual(state['reads'], 1)
        self.assertEqual(state['cache'], 1)
        self.assertFalse(state['locked'])

    def test_forgotten_rechecked_immediately_before_publication(self):
        self.owner()
        actual_write = self.private.write_json
        injected = []

        def observed_write(path, value):
            result = actual_write(path, value)
            if Path(path).name == 'export.json' and not injected:
                injected.append(True)
                self.private.append_row('forgotten.jsonl', {
                    'code': 'E01', 'site_id': 'e01', 'video_sha256': [],
                    'date': 'synthetic', 'counts': {}})
            return result

        with patch.object(self.private, 'write_json', side_effect=observed_write), self.assertRaises(
            ValueError
        ):
            self.run_export()
        self.assertTrue(injected)
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_export_test_refuses_automatic_training_identities(self):
        record = self.owner(role='test')
        for identity in ('on_mirror_1', 'arka_mirror_1'):
            with self.subTest(identity=identity):
                record['labels']['objects'] = [{'id': identity, 'class': 'mirror'}]
                record['labels']['frames']['f0']['boxes'][0]['instance_id'] = identity
                self.save_owner('E01', record)
                with self.assertRaisesRegex(ValueError, 'PhysicalIdentityRequired'):
                    self.run_export('automatic', test=True)
                self.assertFalse(self.private.path('eval', 'automatic').exists())

    def test_near_duplicate_hamming_threshold_six_inclusive(self):
        self.owner()
        self.owner('E02', role='calibration')
        for distance in (6, 7):
            with self.subTest(distance=distance):
                def synthetic_dhash(path):
                    return (1 << distance) - 1 if '/E02/' in str(path) else 0

                with patch('renoda_data.public_meta.dhash', side_effect=synthetic_dhash):
                    self.run_export(f'distance{distance}')
                count = len(self.read(name=f'distance{distance}')['images'])
                self.assertEqual(count, 0 if distance == 6 else 1)

    def test_duplicate_owner_key_across_splits_is_rejected(self):
        self.owner()
        config = copy.deepcopy(self.config)
        self.snapshot_era()
        records, snapshots, metadata = exporter.snapshot_owner(self.private, config)
        duplicate = copy.deepcopy(records[0])
        duplicate['split'] = 'val'
        records.append(duplicate)
        with patch.object(exporter, 'snapshot_owner', return_value=(records, snapshots, metadata)):
            with self.assertRaisesRegex(ValueError, 'DuplicateOwnerKey'):
                self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
