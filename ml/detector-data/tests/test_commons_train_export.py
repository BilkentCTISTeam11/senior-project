"""Commons TRAIN export loader (DETECTOR-ERA8B-SPEC B2/B5) on the real 88-class list; no owner homes."""

import copy
import csv
import shutil
import unittest
from pathlib import Path
from unittest.mock import patch

import test_export
from PIL import Image
from support import synthetic_root
from test_commons_train import noise

from renoda_data import commons_holdout as ch
from renoda_data import data, public_meta
from renoda_data import export as exporter

BY_SA = 'CC BY-SA 4.0'


class CommonsTrainExportTests(unittest.TestCase):
    write_config = test_export.ExportTests.write_config
    read = test_export.ExportTests.read
    public_record = test_export.ExportTests.public_record
    holdout = test_export.ExportTests.holdout

    def setUp(self):
        self.context = synthetic_root()
        self.private = self.context.__enter__()
        self.addCleanup(self.context.__exit__, None, None, None)
        self.config_path = self.private.path('config.yaml')
        self.classes = exporter.latest_classes()[0]
        self.config = {
            'classes': self.classes, 'owner': {'codes': 'all-finished', 'val_codes': [], 'm01_all_frames_rechecked': False},
            'public': {'manifest': str(self.private.path('public', 'manifest.jsonl')),
                       'train_total_cap': 10, 'train_per_class_cap': 10, 'seed': 20261017},
            'exclude_origins': [], 'min_box_px': 4}
        self.cache = {'records': [], 'dropped': {}, 'related': {}}
        self.enterContext(patch('renoda_data.public_meta.cached_public',
                                side_effect=lambda *_: copy.deepcopy(self.cache)))
        self.write_config()

    def run_export(self, name='synthetic', *, test=False):
        self.write_config()
        return exporter.export_dataset(self.private, name, self.config_path, test=test)

    NAME = 'public-labelled/ct'

    def configure(self, items=None, name='ct'):
        """Write a frozen, labelled set by hand and point the config at it (no Commons review is needed)."""
        root = self.private.path('public-labelled', name)
        images = self.private.mkdir('public-labelled', name, 'images')
        items = items or [dict(id='t0001', seed=1), dict(id='t0002', seed=2, flickr_id='90210')]
        sources, frames = {}, {}
        for item in items:
            path = images / f'{item["id"]}.jpg'
            noise(path, item['seed'], (100, 80))
            digest = data.sha256(path)
            sources[item['id']] = dict(
                title='Commons ' + item['id'], author='Author ' + item['id'],
                author_url=item.get('author_url', ''),
                licence=item.get('licence', BY_SA), original_url='https://commons.wikimedia.org/wiki/File:' + item['id'],
                flickr_id=item.get('flickr_id'), source_sha256='0' * 64, baked_sha256=digest, width=100, height=80,
                licence_kind='cc-by-sa')
            frames[item['id']] = dict(
                file=path.name, width=100, height=80,
                boxes=[dict(bbox=[10, 10, 30, 40], instance_id='stairs_1', **{'class': 'stairs'})],
                ignore_regions=[dict(bbox=[0, 0, 5, 5], **{'class': None}), dict(bbox=[50, 5, 70, 20], **{'class': 'handrail'})])
        self.private.write_json(root / 'sources.json', sources)
        self.private.write_json(root / 'labels.json', dict(classes=ch.NAMES, frames=frames))
        self.private.write_json(root / 'excluded.json', [])
        eval_dir = self.private.mkdir('eval', 'holdout-x')
        self.private.write_json(eval_dir / 'val.json', dict(images=[]))
        self.private.write_json(eval_dir / 'sources.json', dict(c0001=dict(source_sha256='1' * 64, baked_sha256='2' * 64)))
        self.private.write_json(eval_dir / 'export.json', dict(
            kind='commons-holdout', val_sha256=data.sha256(eval_dir / 'val.json'),
            sources_sha256=data.sha256(eval_dir / 'sources.json')))
        self.private.write_json(root / 'labelled.json', dict(
            labels_sha256=data.sha256(root / 'labels.json'), sources_sha256=data.sha256(root / 'sources.json'),
            excluded_sha256=data.sha256(root / 'excluded.json'), holdout_eval='holdout-x',
            holdout_sha256=data.sha256(eval_dir / 'val.json'),
            holdout_sources_sha256=data.sha256(eval_dir / 'sources.json')))
        self.config['public']['commons_train'] = 'public-labelled/' + name
        self.config['public']['holdout_dhashes'] = 'holdout.json'
        self.private.write_json(self.private.path('holdout.json'), [dict(flickr_id=1)])
        return root

    def test_records_scope_attribution_notice_and_manifest_block(self):
        self.configure([dict(id='t0001', seed=1, author_url='https://commons.wikimedia.org/wiki/User:A'),
                        dict(id='t0002', seed=2, flickr_id='90210')])
        self.cache['records'] = [self.public_record(key='pub1')]
        stats = self.run_export()
        train = self.read()
        ct = [i for i in train['images'] if i['source'] == 'commons-train']
        self.assertEqual(len(ct), 2)
        for image in ct:
            self.assertEqual(image['exhaustive_category_ids'], [86, 87, 88])  # exactly the three stairs-group classes
            self.assertEqual([r['category_id'] for r in image['ignore_regions']], [None, 88])
        self.assertEqual({a['category_id'] for a in train['annotations'] if a['image_id'] in {i['id'] for i in ct}}, {86})
        self.assertEqual(self.read('val.json')['images'], [])
        with self.private.path('exports', 'synthetic', 'ATTRIBUTION.csv').open(newline='') as handle:
            rows = [r for r in csv.DictReader(handle) if r['source'] == 'commons-train']
        self.assertEqual(len(rows), 2)
        self.assertEqual((rows[0]['author_url'], rows[0]['original_url'], rows[0]['licence'], rows[0]['title']),
                         ('https://commons.wikimedia.org/wiki/User:A', 'https://commons.wikimedia.org/wiki/File:t0001', BY_SA,
                          'Commons t0001'))
        self.assertEqual(rows[1]['author_url'], '')
        self.assertIn('Wikimedia Commons', self.private.path('exports', 'synthetic', 'NOTICE.txt').read_text())
        block = self.read('export.json')['commons_train']
        self.assertEqual((block['name'], block['loaded_images'], block['images'], block['holdout_dropped'],
                          block['flickr_val_dropped'], block['near_duplicate_dropped']), ('ct', 2, 2, 0, 0, 0))
        self.assertEqual((block['boxes'], block['licence_counts']), (dict(stairs=2, balustrade=0, handrail=0), {'cc-by-sa': 2}))
        self.assertEqual(block['labels_sha256'], data.sha256(self.private.path('public-labelled', 'ct', 'labels.json')))
        self.assertEqual(stats['dropped']['commons_train_flickr_val'], 0)

    def test_without_the_key_nothing_changes(self):
        self.cache['records'] = [self.public_record()]
        stats = self.run_export()
        self.assertNotIn('commons_train', self.read('export.json'))
        self.assertNotIn('commons_train_flickr_val', stats['dropped'])
        self.assertNotIn('Commons', self.private.path('exports', 'synthetic', 'NOTICE.txt').read_text())

    def test_public_caps_do_not_touch_commons_train_rows(self):
        self.configure([dict(id=f't000{n}', seed=n) for n in range(1, 5)])
        self.config['public'].update(train_total_cap=1, train_per_class_cap=1)
        # The caps live in public_meta._select, which runs inside cached_public (mocked here): commons-train rows
        # are appended after that selection, so they can never be capped; the cache stands for its output.
        self.cache['records'] = [self.public_record(key='pub1')]
        self.run_export()
        self.assertEqual(sum(i['source'] == 'commons-train' for i in self.read()['images']), 4)

    def test_a_planted_holdout_close_record_stops_the_export(self):
        self.configure()
        # a holdout image whose pixels equal the first commons-train image: init would have excluded it, so the
        # filters disagree and the export stops before any file is written
        directory = self.private.mkdir('public', 'holdout')
        Image.open(self.private.path('public-labelled', 'ct', 'images', 't0001.jpg')).save(directory / 'exact.png')
        self.holdout([dict(file='holdout/exact.png')])
        self.config['public']['commons_train'] = self.NAME
        with self.assertRaisesRegex(ValueError, '^CommonsTrainHoldoutDropped$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertEqual(self.private.rows('runs.jsonl'), [])

    def test_flickr_group_of_a_public_val_record_drops_the_commons_train_row(self):
        self.configure()
        val = self.public_record('lvis', split='val', key='val1')
        val['group_keys'] = ['flickr:90210']
        self.cache['records'] = [val]
        stats = self.run_export()
        self.assertEqual([i['frame_id'] for i in self.read()['images'] if i['source'] == 'commons-train'], ['t0001'])
        self.assertEqual(stats['dropped']['commons_train_flickr_val'], 1)
        self.assertEqual(self.read('export.json')['commons_train']['flickr_val_dropped'], 1)

    def test_stale_labels_and_changed_images_are_refused_before_publication(self):
        root = self.configure()
        labels = self.private.read_json(root / 'labels.json')
        labels['frames']['t0001']['boxes'][0]['bbox'] = [11, 10, 30, 40]
        self.private.write_json(root / 'labels.json', labels)
        with self.assertRaisesRegex(ValueError, '^StaleCommonsTrainLabels$'):
            self.run_export()
        root = self.configure(name='ct2')
        noise(root / 'images' / 't0001.jpg', 99, (100, 80))
        self.config['public']['commons_train'] = 'public-labelled/ct2'
        with self.assertRaisesRegex(ValueError, '^CommonsTrainImageMismatch$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        self.assertEqual(self.private.rows('runs.jsonl'), [])

    def test_holdout_binding_sources_excluded_and_holdout_images(self):
        root = self.configure()
        eval_dir = self.private.path('eval', 'holdout-x')
        # S1(b): sources.json / excluded.json are bound by sha
        for file, value in (('sources.json', None), ('excluded.json', ['x'])):
            original = (root / file).read_text()
            if value is None:
                changed = self.private.read_json(root / file)
                changed['t0001']['title'] = 'changed'
                self.private.write_json(root / file, changed)
            else:
                self.private.write_json(root / file, value)
            with self.assertRaisesRegex(ValueError, '^StaleCommonsTrainLabels$'):
                self.run_export()
            (root / file).write_text(original)
        # S1(a): the holdout val.json or sources.json changed after the freeze
        for file in ('val.json', 'sources.json'):
            original = (eval_dir / file).read_text()
            (eval_dir / file).write_text(original + ' ')
            with self.assertRaisesRegex(ValueError, '^CommonsTrainHoldoutMismatch$'):
                self.run_export()
            (eval_dir / file).write_text(original)
        # S1(c): a frozen image whose sha equals a holdout image
        sources = self.private.read_json(root / 'sources.json')
        sources['t0001']['source_sha256'] = '1' * 64
        self.private.write_json(root / 'sources.json', sources)
        labelled = self.private.read_json(root / 'labelled.json')
        labelled['sources_sha256'] = data.sha256(root / 'sources.json')
        self.private.write_json(root / 'labelled.json', labelled)
        with self.assertRaisesRegex(ValueError, '^CommonsTrainHoldoutMismatch$'):
            self.run_export()
        # a missing holdout name
        labelled['holdout_eval'] = None
        self.private.write_json(root / 'labelled.json', labelled)
        with self.assertRaisesRegex(ValueError, '^CommonsTrainHoldoutMismatch$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())

    def test_unknown_class_names_in_labels_are_a_commons_train_error(self):
        root = self.configure()
        labels = self.private.read_json(root / 'labels.json')
        labels['frames']['t0001']['boxes'][0]['class'] = 'mirror'
        self.private.write_json(root / 'labels.json', labels)
        labelled = self.private.read_json(root / 'labelled.json')
        labelled['labels_sha256'] = data.sha256(root / 'labels.json')
        self.private.write_json(root / 'labelled.json', labelled)
        with self.assertRaisesRegex(ValueError, '^CommonsTrainUnknownClass$'):
            self.run_export()

    def test_era8b_config_parses(self):
        config = public_meta.load_export_config(
            Path(__file__).resolve().parent.parent / 'configs' / 'final-2026-11-era8b-all60.yaml')
        self.assertEqual(config['public']['commons_train'], 'public-labelled/commons-train-2026-11')
        self.assertEqual(config['public']['holdout_dhashes'], 'doubts/commons-holdout.json')
        self.assertEqual(config['classes'][85:], ['stairs', 'balustrade', 'handrail'])

    def test_licence_guard_at_load_and_in_write_outputs(self):
        root = self.configure()
        sources = self.private.read_json(root / 'sources.json')
        sources['t0002']['licence'] = 'CC BY-NC 4.0'
        self.private.write_json(root / 'sources.json', sources)
        labelled = self.private.read_json(root / 'labelled.json')
        labelled['sources_sha256'] = data.sha256(root / 'sources.json')  # a re-bound set still hits the licence guard
        self.private.write_json(root / 'labelled.json', labelled)
        with self.assertRaisesRegex(ValueError, '^DisallowedLicence$'):
            self.run_export()
        self.assertFalse(self.private.path('exports', 'synthetic').exists())
        # write_outputs alone: a commons-train record with a bad licence fails before any file is written
        stage = self.private.mkdir('.tmp', 'stage')
        row = dict(key='commons-train:x', split='train', annotations=[],
                   image=dict(file_name='/x', width=1, height=1, source='commons-train', exhaustive_category_ids=[86],
                              ignore_regions=[]),
                   attribution=dict(licence='CC BY-NC 4.0', author='', author_url='', original_url='', title=''))
        with self.assertRaisesRegex(ValueError, '^DisallowedLicence$'):
            exporter.write_outputs(self.private, stage, [row], self.config['classes'])
        self.assertEqual(list(stage.iterdir()), [])

    def test_config_and_mode_guards(self):
        self.configure()
        for bad in ('eval/ct', 'public-labelled/', 'public-labelled/../x', 'public-labelled/a/b', 5, ''):
            self.config['public']['commons_train'] = bad
            self.write_config()
            with self.assertRaisesRegex(public_meta.PublicMetadataError, '^InvalidExportConfig$'):
                public_meta.load_export_config(self.config_path)
        self.config['public']['commons_train'] = self.NAME
        del self.config['public']['holdout_dhashes']  # the holdout filter is mandatory with commons_train
        self.write_config()
        with self.assertRaisesRegex(public_meta.PublicMetadataError, '^InvalidExportConfig$'):
            public_meta.load_export_config(self.config_path)
        self.config['public']['holdout_dhashes'] = 'holdout.json'
        with self.assertRaisesRegex(ValueError, '^CommonsTrainNotAllowedForTest$'):
            self.run_export('heldout', test=True)
        self.config['public']['commons_train'] = 'public-labelled/missing'
        with self.assertRaisesRegex(ValueError, '^CommonsTrainRootInvalid$'):
            self.run_export()
        self.config['public']['commons_train'] = self.NAME
        self.config['classes'] = self.classes[:85]
        with self.assertRaisesRegex(ValueError, '^CommonsTrainClassesMissing$'):
            self.run_export()

    def test_image_paths_outside_the_labelled_folder_are_refused(self):
        root = self.configure()
        config = dict(self.config)
        other = self.private.mkdir('public-labelled', 'other', 'images')
        shutil.copyfile(root / 'images' / 't0001.jpg', other / 't0001.jpg')
        record = exporter.load_commons_train(self.private, config)['records'][0]
        exporter.check_image_paths(self.private, config, [record])
        record['image']['file_name'] = str(other / 't0001.jpg')
        with self.assertRaisesRegex(ValueError, '^CommonsTrainImageOutsideLabelled$'):
            exporter.check_image_paths(self.private, config, [record])
        config['public'] = dict(config['public'])
        del config['public']['commons_train']
        record['image']['file_name'] = str(root / 'images' / 't0001.jpg')
        with self.assertRaisesRegex(ValueError, '^CommonsTrainImageOutsideLabelled$'):
            exporter.check_image_paths(self.private, config, [record])


if __name__ == '__main__':
    unittest.main()
