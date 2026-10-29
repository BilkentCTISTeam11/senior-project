import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import manifest


class Publication(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name) / 'bundle'
        self.groups = dict(accepted=[], rejected=[], prepared_unverified=[])

    def test_nonfinite_serialization_publishes_nothing(self):
        for bad in (float('nan'), float('inf'), -float('inf')):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    manifest.publish_bundle(self.out, self.groups, [], {'late_field': bad})
                self.assertFalse(self.out.exists())
        self.groups['prepared_unverified'] = [{'metadata': {'unrelated_field': float('nan')}}]
        with self.assertRaises(ValueError):
            manifest.publish_bundle(self.out, self.groups, [], {})
        self.assertFalse(self.out.exists())

    def test_interrupted_bundle_refused_by_consumer_and_retry(self):
        original = manifest.write_file
        calls = []
        def interrupt(file, data):
            calls.append(file)
            if len(calls) == 2:
                raise OSError('synthetic interruption')
            original(file, data)
        with patch.object(manifest, 'write_file', side_effect=interrupt):
            with self.assertRaises(OSError):
                manifest.publish_bundle(self.out, self.groups, [], {})
        self.assertTrue((self.out / 'accepted.jsonl').exists())
        self.assertFalse((self.out / 'COMPLETE.json').exists())
        with self.assertRaises(FileNotFoundError):
            manifest.verify_bundle(self.out)
        with self.assertRaises(FileExistsError):
            manifest.publish_bundle(self.out, self.groups, [], {})

    def test_completion_verifies_every_deliverable_and_refuses_tampering(self):
        manifest.publish_bundle(self.out, self.groups, [], {'count': 0})
        snapshot = manifest.verify_bundle(self.out)
        self.assertEqual(set(snapshot), set(manifest.BUNDLE_FILES))
        for name in manifest.BUNDLE_FILES:
            file = self.out / name
            saved = file.read_bytes()
            file.write_bytes(saved + b' ')
            with self.assertRaisesRegex(ValueError, 'hash mismatch'):
                manifest.verify_bundle(self.out)
            file.write_bytes(saved)
        (self.out / 'rejected.jsonl').unlink()
        with self.assertRaises(FileNotFoundError):
            manifest.verify_bundle(self.out)

    def test_incomplete_marker_and_nonfinite_even_with_matching_hash_refused(self):
        import hashlib
        manifest.publish_bundle(self.out, self.groups, [], {})
        marker = self.out / 'COMPLETE.json'
        complete = json.loads(marker.read_text())
        data = b'{"bad":NaN}\n'
        (self.out / 'report.json').write_bytes(data)
        complete['files']['report.json'] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
        marker.write_text(json.dumps(complete))
        with self.assertRaisesRegex(ValueError, 'non-finite'):
            manifest.verify_bundle(self.out)
        complete['files'].pop('curated.jsonl')
        marker.write_text(json.dumps(complete))
        with self.assertRaisesRegex(ValueError, 'completion marker'):
            manifest.verify_bundle(self.out)


class SelectedCategory(unittest.TestCase):
    def test_mismatch_excluded_even_when_another_selected_asset_covers_category(self):
        # Full catalogue still accepts the corrected product under its actual
        # category. Its stale seed selection must fail independently of coverage.
        accepted = {'wrong': {'source_id': 'wrong', 'category_slug': 'sofa'},
                    'right': {'source_id': 'right', 'category_slug': 'chair'}}
        selected = [{'source_id': 'wrong', 'category_slug': 'chair'},
                    {'source_id': 'right', 'category_slug': 'chair'}]
        curated, failures = manifest.select_curated(accepted, selected)
        self.assertEqual([c['source_id'] for c in curated], ['right'])
        self.assertEqual(failures, [{'source_id': 'wrong', 'category_slug': 'chair',
                                   'actual_category_slug': 'sofa', 'reason': 'SELECTED_CATEGORY_MISMATCH'}])
        self.assertEqual(set(accepted), {'wrong', 'right'})

    def test_cli_reports_mismatch_with_category_still_covered(self):
        import contextlib
        import io
        import sys
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory)
            rows = {
                'candidates': [{'source_id': 'wrong', 'name': 'wrong', 'category_slug': 'sofa'},
                               {'source_id': 'right', 'name': 'right', 'category_slug': 'chair'}],
                'receipts': [{'source_id': id, 'status': 'numeric_pass', 'terminal': True}
                             for id in ('wrong', 'right')],
                'visual': [],
                'selection': [{'source_id': id, 'category_slug': 'chair'} for id in ('wrong', 'right')],
            }
            args = ['manifest.py']
            for name, values in rows.items():
                (p / name).write_text(''.join(json.dumps(row) + '\n' for row in values))
                args += ['--' + name, str(p / name)]
            args += ['--output', str(p / 'out')]
            # Isolate selection/publication from the already independently tested
            # evidence gate; both products are explicitly accepted by that gate.
            with patch.object(sys, 'argv', args), patch.object(manifest, 'gate', return_value=([], True)), contextlib.redirect_stdout(io.StringIO()):
                manifest.main()
            bundle = manifest.verify_bundle(p / 'out')
            report = bundle['report.json']
            self.assertEqual(report['curated_count'], 1)
            self.assertEqual(report['category_coverage'], {'chair': 1})
            self.assertEqual(report['category_gaps'], [])
            self.assertEqual(report['selected_failures'][0]['source_id'], 'wrong')
            self.assertEqual(report['selected_failures'][0]['reason'], 'SELECTED_CATEGORY_MISMATCH')
            self.assertEqual(len(bundle['accepted.jsonl']), 2)


if __name__ == '__main__':
    unittest.main()
