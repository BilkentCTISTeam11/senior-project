"""Non-fold exports keep a fixed canonical byte layout (DETECTOR-FOLDS-01 6.4)."""

import hashlib
import unittest
from unittest.mock import patch

import test_export

from renoda_data import export as exporter

GOLDEN = {
    'train.json': 'e4f25c4d3f4af2ce207f61014b0de7ea0ff83ae54f019ad26b48bf51fa69867d',
    'val.json': 'c9085a749a48bd2ba6ce605a3c8c09bb57da71b07a3ff78bafcb68f2f59beca1',
    'stats.json': 'dd0de31e87c7f967a70fd754dc9357f893d2504f10c5a17b31fb7d9d14a5354b',
}


class GoldenExportTests(unittest.TestCase):
    setUp = test_export.ExportTests.setUp
    write_config = test_export.ExportTests.write_config
    box = test_export.ExportTests.box
    owner = test_export.ExportTests.owner
    save_owner = test_export.ExportTests.save_owner
    run_export = test_export.ExportTests.run_export
    snapshot_era = test_export.ExportTests.snapshot_era
    read = test_export.ExportTests.read

    def digests(self):
        out = {}
        for name in ('train.json', 'val.json', 'stats.json'):
            raw = (self.private.path('exports', 'synthetic') / name).read_bytes()
            raw = raw.replace(str(self.private.path('homes')).encode(), b'<HOMES>')
            out[name] = hashlib.sha256(raw).hexdigest()
        return out

    def test_non_fold_export_bytes_are_canonical(self):
        # Eleven frames so that f10 sorts differently as text and as insertion order.
        for code, site in (('M03', 'c'), ('M01', 'a'), ('M02', 'b')):
            self.owner(code, site=site, frames=11)
        self.config['owner']['val_codes'] = ['M02']
        self.config['owner']['codes'] = ['M01', 'M02', 'M03']
        self.run_export()
        frames = [(i['code'], i['frame_id']) for i in self.read()['images']]
        self.assertEqual(frames, sorted(frames))
        self.assertEqual(self.digests(), GOLDEN)

    def test_frame_exhaustive_fields_are_ignored_while_era6_is_unserved(self):
        record = self.owner('M01')
        record['labels']['frames']['f0'].update(exhaustive=True, exhaustive_classes=['not_a_class'])
        self.save_owner('M01', record)
        self.run_export()
        self.assertEqual(self.read('export.json')['owner_snapshots']['M01']['explicit_scope'],
                         dict(enabled=False, exhaustive_frames=1))

    def test_old_insertion_order_renumbered_by_canonical_key_equals_new_output(self):
        for code, site in (('M03', 'c'), ('M01', 'a'), ('M02', 'b')):
            self.owner(code, site=site, frames=11)
        self.config['owner'].update(val_codes=['M02'], codes=['M01', 'M02', 'M03'])
        self.write_config()
        self.snapshot_era()
        records, _, _ = exporter.snapshot_owner(self.private, self.config)
        for record in records:
            record['dhash'] = 0
        outputs = {}
        for name, key in (('old', lambda r: 0), ('new', exporter.canonical_order)):
            stage = self.private.path('.tmp', name)
            self.private.mkdir('.tmp')
            stage.mkdir(mode=0o700)
            with patch.object(exporter, 'canonical_order', key):
                exporter.write_outputs(self.private, stage, list(reversed(records)), self.config['classes'])
            outputs[name] = {s: self.private.read_json(stage / f'{s}.json') for s in ('train', 'val')}
        order = sorted((s, i['code'], i['frame_id'])
                       for s, v in outputs['old'].items() for i in v['images'])
        new_id = {(s, c, f): n for n, (s, c, f) in enumerate(order, 1)}
        annotations = 0
        expected = {}
        for split, value in outputs['old'].items():
            images = sorted(value['images'], key=lambda i: new_id[(split, i['code'], i['frame_id'])])
            grouped = {}
            for a in value['annotations']:
                grouped.setdefault(a['image_id'], []).append(a)
            out_images, out_annotations = [], []
            for image in images:
                out_images.append(dict(image, id=new_id[(split, image['code'], image['frame_id'])]))
                for a in grouped.get(image['id'], []):
                    out_annotations.append(dict(a, image_id=out_images[-1]['id']))
            expected[split] = (out_images, out_annotations)
        for split, value in outputs['new'].items():
            self.assertEqual(value['images'], expected[split][0])
            self.assertEqual([dict(a, id=0) for a in value['annotations']],
                             [dict(a, id=0) for a in expected[split][1]])
            annotations += len(value['annotations'])
        self.assertGreater(annotations, 0)
