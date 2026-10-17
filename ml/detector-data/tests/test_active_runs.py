"""Synthetic training-run registration, erasure locks and retained weights."""

import os
import unittest
from unittest.mock import patch

from support import init, synthetic_root

from renoda_data import data
from renoda_data.privacy import pipeline_lock


class ActiveRunTests(unittest.TestCase):
    def registered(self, private, code='E01'):
        init(private, code, kind='store' if code.startswith('M') else 'home')
        root = private.mkdir('runs', 'yolox-synthetic-pilot')
        private.append_row('runs.jsonl', dict(
            run_id=root.name, export='synthetic', codes={'train': [code], 'val': []},
            site_ids=['synthetic-site'], video_sha256=[], config_sha256='0' * 64,
            classes_sha256='1' * 64, git_commit='2' * 40, seed=7, created_at='synthetic'))
        (root / 'checkpoint.pt').write_bytes(b'synthetic-weight-placeholder')
        return root

    def test_live_pid_blocks_before_erasure_or_taint(self):
        with synthetic_root() as private:
            root = self.registered(private)
            (root / '.active').write_text(str(os.getpid()))
            before = private.rows('runs.jsonl')
            with pipeline_lock(private), self.assertRaisesRegex(ValueError, '^ActiveRun$'):
                data.forget(private, 'E01', 'E01')
            self.assertEqual(private.rows('runs.jsonl'), before)
            self.assertEqual(private.rows('forgotten.jsonl'), [])
            self.assertTrue(data.home(private, 'E01').exists())

    def test_invalid_or_inaccessible_pid_fails_closed(self):
        for value, error in (('invalid', None), ('0', None), ('-1', None),
                             ('12345', PermissionError())):
            with self.subTest(value=value), synthetic_root() as private:
                root = self.registered(private)
                (root / '.active').write_text(value)
                with patch('renoda_data.data.os.kill', side_effect=error), pipeline_lock(private):
                    with self.assertRaisesRegex(ValueError, '^ActiveRun$'):
                        data.forget(private, 'E01', 'E01')
                self.assertEqual(private.rows('forgotten.jsonl'), [])

    def test_dead_pid_ignored_home_and_store_weights_retained_and_run_tainted(self):
        # Option C keeps both kinds of weights. Future conversion must inspect
        # forgotten-code provenance: only store-only taint has the exception.
        for code in ('E01', 'M01'):
            with self.subTest(code=code), synthetic_root() as private:
                root = self.registered(private, code)
                (root / '.active').write_text('12345')
                with patch('renoda_data.data.os.kill', side_effect=ProcessLookupError()), pipeline_lock(private):
                    result = data.forget(private, code, code)
                self.assertEqual(result['tainted_runs'], [root.name])
                self.assertTrue(private.rows('runs.jsonl')[0]['tainted'])
                self.assertEqual(private.rows('forgotten.jsonl')[0]['code'], code)
                self.assertEqual((root / 'checkpoint.pt').read_bytes(), b'synthetic-weight-placeholder')
                self.assertTrue((root / '.active').exists())
                self.assertFalse(data.home(private, code).exists())

    def test_unrelated_live_run_does_not_block(self):
        with synthetic_root() as private:
            root = self.registered(private)
            (root / '.active').write_text(str(os.getpid()))
            init(private, 'E02')
            with pipeline_lock(private):
                data.forget(private, 'E02', 'E02')
            self.assertFalse(private.rows('runs.jsonl')[0].get('tainted', False))
