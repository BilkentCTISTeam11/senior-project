"""Non-fold exports keep a fixed canonical byte layout (DETECTOR-FOLDS-01 6.4)."""

import hashlib
import unittest

import test_export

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
        self.assertNotIn('explicit_scope', self.read('export.json')['owner_snapshots']['M01'])
