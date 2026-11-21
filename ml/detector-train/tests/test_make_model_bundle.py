"""make_model_bundle.py on a fake .mlpackage (no real model, no coremltools). Standard library only:

  python3 -I -m unittest discover -s ml/detector-train/tests -p 'test_make_model_bundle.py'

The archive tests need macOS `aa` and are skipped without it.
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import make_model_bundle as bundle  # noqa: E402

LABELS = ['chair', 'table', 'ceiling_fan']
COMPACT = json.dumps(LABELS, separators=(',', ':'))


def _varint(value):
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        out.append(byte | (0x80 if value else 0))
        if not value:
            return bytes(out)


def _field(number, payload):
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def fake_spec(metadata):
    """A Core ML Model message with only specificationVersion and description.metadata.userDefined."""
    entries = b''.join(_field(100, _field(1, k.encode()) + _field(2, v.encode())) for k, v in metadata.items())
    meta = _field(3, b'Renoda') + entries
    description = _field(1, b'\x0a\x05image') + _field(100, meta)
    return _varint(1 << 3 | 0) + _varint(8) + _field(2, description)


def default_metadata(**overrides):
    meta = {
        'labels': COMPACT,
        'class_order_sha256': hashlib.sha256(COMPACT.encode()).hexdigest(),
        'run_id': 'run-42',
        'epoch': '42',
        'input_size': '640x640',
        'letterbox': 'bottom-right, padding 114',
        'score': 'obj_cls',
    }
    meta.update(overrides)
    return meta


class BundleTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='model-bundle-'))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.model_dir = self.tmp / 'export'
        self.package = self.model_dir / bundle.PACKAGE_NAME
        self.write_package(default_metadata())
        (self.model_dir / 'labels.json').write_text(COMPACT + '\n')
        (self.model_dir / 'parity.json').write_text(json.dumps({'run_id': 'run-42', 'epoch': 42, 'classes': 3, 'anchors': 8400}))

    def write_package(self, metadata):
        spec = self.package / bundle.SPEC_PATH
        spec.parent.mkdir(parents=True, exist_ok=True)
        spec.write_bytes(fake_spec(metadata))
        (self.package / 'Data' / 'com.apple.CoreML' / 'weights').mkdir(exist_ok=True)
        (self.package / 'Data' / 'com.apple.CoreML' / 'weights' / 'weight.bin').write_bytes(os.urandom(2048))
        (self.package / 'Manifest.json').write_text('{"fileFormatVersion": "1.0.0"}')

    def make(self, version='m42-test.1', training_export='exports/m42', out='out', compute_units=None):
        return bundle.make_bundle(self.package, self.model_dir / 'labels.json', self.model_dir / 'parity.json',
                                  version, training_export, self.tmp / out, compute_units)

    def test_reads_the_user_defined_metadata(self):
        meta = bundle.user_defined_metadata((self.package / bundle.SPEC_PATH).read_bytes())
        self.assertEqual(meta, default_metadata())

    def test_refuses_versions_outside_the_registry_regex(self):
        for version in ['M42', '-m42', '.m42', 'm_42', 'm/42', '../x', 'a' * 65, '', 'm42\n']:
            with self.subTest(version=version), self.assertRaisesRegex(bundle.BundleError, 'version must match'):
                self.make(version=version)
        # A bidi override and a trailing newline (fix review 3: Python's `$` matches before it).
        for training_export in ['exports/\u202em42', 'exports/m42\n']:
            with self.subTest(training_export=training_export), \
                    self.assertRaisesRegex(bundle.BundleError, 'printable ASCII'):
                self.make(training_export=training_export)

    def test_inputs_must_agree_with_the_model_metadata(self):
        cases = [
            (lambda: (self.model_dir / 'labels.json').write_text('["table","chair","ceiling_fan"]\n'), 'labels.json differs'),
            (lambda: (self.model_dir / 'parity.json').write_text(json.dumps({'run_id': 'other', 'epoch': 42, 'classes': 3})), 'run_id'),
            (lambda: (self.model_dir / 'parity.json').write_text(json.dumps({'run_id': 'run-42', 'epoch': 41, 'classes': 3})), 'epoch'),
            (lambda: (self.model_dir / 'parity.json').write_text(json.dumps({'run_id': 'run-42', 'epoch': 42, 'classes': 4})), 'classes'),
            (lambda: self.write_package(default_metadata(class_order_sha256='0' * 64)), 'class_order_sha256'),
            (lambda: self.write_package(default_metadata(labels='["chair", "table", "ceiling_fan"]')), 'compact form'),
            (lambda: self.write_package({k: v for k, v in default_metadata().items() if k != 'run_id'}), 'no run_id'),
            # Fix review 3: a trailing newline must not pass `$`.
            (lambda: self.write_package(default_metadata(run_id='run-42\n')), 'run id must be'),
            (lambda: self.write_package(default_metadata(
                labels='["chair","table","ceiling_fan\\n"]',
                class_order_sha256=hashlib.sha256(b'["chair","table","ceiling_fan\\n"]').hexdigest())), 'printable ASCII'),
            # Fix review 6: digits only.
            (lambda: self.write_package(default_metadata(epoch=' 42')), 'epoch'),
            (lambda: self.write_package(default_metadata(epoch='+42')), 'epoch'),
            (lambda: self.write_package(default_metadata(epoch='4_2')), 'epoch'),
        ]
        for mutate, message in cases:
            with self.subTest(message=message):
                self.setUp()
                mutate()
                with self.assertRaisesRegex(bundle.BundleError, message):
                    bundle.read_inputs(self.package, self.model_dir / 'labels.json', self.model_dir / 'parity.json')

    def test_truncated_fixed_width_fields_are_refused(self):
        for truncated in [bytes([1 << 3 | 1]) + b'1234', bytes([1 << 3 | 5]) + b'12']:
            with self.subTest(truncated=truncated), self.assertRaisesRegex(bundle.BundleError, 'truncated'):
                list(bundle._fields(truncated))
        self.assertEqual(list(bundle._fields(bytes([1 << 3 | 5]) + b'1234')), [(1, 5, b'1234')])

    @unittest.skipUnless(shutil.which('aa'), 'needs macOS aa')
    def test_a_failed_sidecar_write_removes_the_archive(self):
        with mock.patch.object(bundle, 'open', create=True, side_effect=OSError('disk full')):
            with self.assertRaisesRegex(OSError, 'disk full'):
                self.make()
        self.assertEqual(list((self.tmp / 'out').iterdir()), [])

    def test_refuses_links_and_finder_files_in_the_package(self):
        link = self.package / 'Data' / 'link'
        link.symlink_to(self.package / 'Manifest.json')
        with self.assertRaisesRegex(bundle.BundleError, 'only directories and regular files'):
            bundle.check_package(self.package)
        link.unlink()
        (self.package / '.DS_Store').write_bytes(b'x')
        with self.assertRaisesRegex(bundle.BundleError, 'Finder files'):
            bundle.check_package(self.package)

    @unittest.skipUnless(shutil.which('aa'), 'needs macOS aa')
    def test_writes_the_archive_and_the_sidecar_detector_register_expects(self):
        archive_path, sidecar_path, sidecar = self.make()
        self.assertEqual(archive_path.name, 'm42-test.1.aar')
        self.assertEqual(sidecar_path.name, 'model.json')
        data = archive_path.read_bytes()
        on_disk = json.loads(sidecar_path.read_text())
        self.assertEqual(on_disk, sidecar)
        self.assertEqual(set(on_disk), {'version', 'archiveSha256', 'bytes', 'classOrderSha256', 'labels', 'runId',
                                        'trainingExport', 'epoch', 'contract'})
        self.assertEqual(on_disk['archiveSha256'], hashlib.sha256(data).hexdigest())
        self.assertEqual(on_disk['bytes'], len(data))
        self.assertEqual(on_disk['classOrderSha256'], hashlib.sha256(COMPACT.encode()).hexdigest())
        self.assertEqual((on_disk['labels'], on_disk['runId'], on_disk['epoch']), (LABELS, 'run-42', 42))
        self.assertEqual(on_disk['contract']['input_size'], '640x640')
        listing = json.loads(subprocess.run(['aa', 'list', '-i', str(archive_path), '-list-format', 'json'],
                                            check=True, capture_output=True, text=True).stdout)
        self.assertEqual((listing[0]['TYP'], listing[0]['PAT']), ('D', bundle.PACKAGE_NAME))
        self.assertTrue(all(e['TYP'] in 'DF' and e['PAT'].startswith(bundle.PACKAGE_NAME) for e in listing))
        self.assertTrue(all(set(e) <= {'TYP', 'PAT', 'DAT'} for e in listing), 'no owners, modes, times or xattrs')
        # Same package, same bytes; never overwrites.
        _, _, again = self.make(out='out-2')
        self.assertEqual(again['archiveSha256'], on_disk['archiveSha256'])
        with self.assertRaisesRegex(bundle.BundleError, 'exists'):
            self.make()

    @unittest.skipUnless(shutil.which('aa'), 'needs macOS aa')
    def test_compute_units_is_written_only_when_given_and_only_from_the_allow_list(self):
        _, _, plain = self.make(out='plain')
        self.assertNotIn('computeUnits', plain)
        _, sidecar_path, sidecar = self.make(out='gpu', compute_units='cpuAndGPU')
        self.assertEqual(sidecar['computeUnits'], 'cpuAndGPU')
        self.assertEqual(json.loads(sidecar_path.read_text())['computeUnits'], 'cpuAndGPU')
        with self.assertRaisesRegex(bundle.BundleError, 'compute-units'):
            self.make(out='bad', compute_units='ane')
        self.assertFalse((self.tmp / 'bad').exists(), 'nothing is written for a refused value')

    @unittest.skipUnless(shutil.which('aa'), 'needs macOS aa')
    def test_main_exit_codes(self):
        self.assertEqual(bundle.main([str(self.package), '--version', 'BAD', '--training-export', 'x', '--out-dir', str(self.tmp / 'o')]), 1)
        self.assertEqual(bundle.main([str(self.package), '--version', 'm1', '--training-export', 'x', '--out-dir', str(self.tmp / 'o')]), 0)


if __name__ == '__main__':
    unittest.main()
