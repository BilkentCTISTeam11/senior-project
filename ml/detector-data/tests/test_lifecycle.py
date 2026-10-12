"""Consent, ingest, held-out leakage, forgetting and status with synthetic data."""

import copy
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

from support import CLASSES, init, queue, synthetic_root

from renoda_data import data
from renoda_data.cli import main
from renoda_data.config import load_config
from renoda_data.pipeline import extract, prelabel
from renoda_data.privacy import PrivacyError


class LifecycleTests(unittest.TestCase):
    def test_role_consent_and_code_rules(self):
        with synthetic_root() as private:
            for code, kind, role, uses, error in (
                ('M01', 'store', 'test', 'train,test', 'StoreMustTrain'),
                ('E01', 'home', 'test', 'train', 'ConsentUseRequired'),
                ('E01', 'home', 'calibration', 'train', 'ConsentUseRequired'),
                ('E01', 'home', 'train', 'test', 'ConsentUseRequired'),
                ('M01', 'home', 'train', 'train', 'CodeKindMismatch'),
                ('E1', 'home', 'train', 'train', 'InvalidCode'),
                ('E01', 'home', 'train', 'marketing', 'InvalidConsent'),
            ):
                with self.subTest(code=code, role=role, uses=uses), self.assertRaisesRegex(ValueError, '^' + error + '$'):
                    init(private, code, role, uses=uses, kind=kind)
            init(private, 'E001', 'test', uses='test')
            init(private, 'E02', 'calibration', uses='test')
            init(private, 'M03', kind='store', uses='train')
            with self.assertRaisesRegex(ValueError, 'Invalid isoformat string'):
                data.init(private, 'E04', 'site', 'home', 'train', 'train', 'not-a-date', 'ref')

    def test_role_immutable_after_labels(self):
        with synthetic_root() as private:
            queue(private)
            with self.assertRaisesRegex(ValueError, '^ImmutableRole$'):
                init(private, role='test')
            init(private, 'E02')
            init(private, 'E02', role='test')
            self.assertEqual(data.meta(private, 'E02')['role'], 'test')

    def test_heldout_site_and_hash_refusals(self):
        with synthetic_root() as private:
            init(private)
            video = private.path('inbox', 'a.mov')
            video.write_bytes(b'synthetic-video-a')
            data.ingest(private, 'E01', [video])
            digest = data.hashes(data.meta(private, 'E01'))[0]
            private.append_row('runs.jsonl', {'run_id': 'r1', 'codes': {'train': ['E01']}})
            for role in ('test', 'calibration'):
                with self.assertRaisesRegex(ValueError, '^HeldoutLeak$'):
                    init(private, 'E02', role=role, site='e01')
            private.append_row('forgotten.jsonl', {'code': 'E90', 'site_id': 'forgotten',
                               'video_sha256': [digest], 'counts': {}, 'date': 'synthetic'})
            with self.assertRaisesRegex(ValueError, '^HeldoutLeak$'):
                init(private, 'E04', role='test', site='forgotten')
            with self.assertRaisesRegex(ValueError, '^ForgottenCode$'):
                init(private, 'E90')

    def test_ingest_inbox_duplicate_and_batch_validation(self):
        with synthetic_root() as private:
            init(private)
            init(private, 'E02')
            outside = private.path('outside.mov')
            outside.write_bytes(b'only-generated-numbers')
            with self.assertRaisesRegex(ValueError, '^InboxSourceRequired$'):
                data.ingest(private, 'E01', [outside])
            with self.assertRaisesRegex(PrivacyError, '^OutsideRoot$'):
                data.ingest(private, 'E01', [private.root.parent / 'outside.mov'])
            source = private.path('inbox', 'a.mov')
            source.write_bytes(b'synthetic-1')
            with self.assertRaisesRegex(ValueError, '^InboxSourceRequired$'):
                data.ingest(private, 'E01', [source, outside])
            self.assertTrue(source.exists())
            data.ingest(private, 'E01', [source])
            self.assertFalse(source.exists())
            for code in ('E01', 'E02'):
                duplicate = private.path('inbox', 'duplicate.mov')
                duplicate.write_bytes(b'synthetic-1')
                with self.assertRaisesRegex(ValueError, '^DuplicateVideo$'):
                    data.ingest(private, code, [duplicate])
            link = private.path('inbox', 'link.mov')
            link.symlink_to(outside)
            with self.assertRaisesRegex(PrivacyError, '^SymlinkPath$'):
                data.ingest(private, 'E01', [link])

    def test_extract_and_prelabel_refuse_before_pixel_import(self):
        with synthetic_root() as private:
            store = queue(private)
            value = data.meta(private, 'E01')
            video = private.path(store.root / 'videos' / 'synthetic.mov')
            video.write_bytes(b'synthetic-video')
            value['videos'] = [{'file': video.name, 'sha256': data.sha256(video)}]
            private.write_json(store.root / 'meta.json', value)
            with self.assertRaisesRegex(ValueError, '^LabelsExist$'):
                extract(private, 'E01', load_config(private), 1)
            models = private.mkdir('mock-public-models')
            (models / 'model-revisions.json').write_text(json.dumps({'dino': {'revision': 'abc'}}))
            for code, role in (('E02', 'test'), ('E03', 'calibration')):
                init(private, code, role)
                root = data.home(private, code)
                private.write_json(root / 'frames.json', private.read_json(store.root / 'frames.json'))
                with patch('renoda_data.pipeline.model_root', return_value=models), self.assertRaisesRegex(
                    ValueError, '^TeachersRequireTrainingRole$'
                ):
                    prelabel(private, code, load_config(private), ['dino'])

    def test_forget_lock_exports_runs_and_tombstone(self):
        with synthetic_root() as private:
            store = queue(private)
            video = private.path('inbox', 'source.mov')
            video.write_bytes(b'synthetic-video')
            # Add numeric video metadata; extraction/label immutability is tested separately.
            value = data.meta(private, 'E01')
            value['videos'] = [{'file': 'source.mov', 'sha256': data.sha256(video)}]
            private.write_json(store.root / 'meta.json', value)
            for parent, name, code in (('exports', 'train', 'E01'), ('eval', 'blind', 'E01'),
                                       ('exports', 'keep', 'E02')):
                target = private.mkdir(parent, name)
                private.write_json(target / 'export.json', {'codes': {'train': [code]}})
            private.append_row('runs.jsonl', {'run_id': 'affected', 'codes': {'train': ['E01']},
                                             'tainted': False})
            private.append_row('runs.jsonl', {'run_id': 'clean', 'codes': {'train': ['E02']},
                                             'tainted': False})
            lock = private.path(store.root / '.review.lock')
            lock.write_text(str(os.getpid()))
            with self.assertRaisesRegex(ValueError, '^ReviewLocked$'):
                data.forget(private, 'E01', 'E01')
            self.assertEqual(private.rows('forgotten.jsonl'), [])
            lock.unlink()
            with self.assertRaisesRegex(ValueError, '^ConfirmationMismatch$'):
                data.forget(private, 'E01', 'E02')
            result = data.forget(private, 'E01', 'E01')
            self.assertEqual(result['tainted_runs'], ['affected'])
            self.assertFalse(store.root.exists())
            self.assertFalse(private.path('exports', 'train').exists())
            self.assertFalse(private.path('eval', 'blind').exists())
            self.assertTrue(private.path('exports', 'keep').exists())
            self.assertTrue(private.rows('runs.jsonl')[0]['tainted'])
            self.assertFalse(private.rows('runs.jsonl')[1]['tainted'])
            row = private.rows('forgotten.jsonl')[0]
            self.assertEqual(set(row), {'code', 'site_id', 'video_sha256', 'date', 'counts'})
            self.assertEqual(row['counts']['boxes'], 1)
            self.assertNotIn('consent', json.dumps(result) + json.dumps(row))
            with self.assertRaisesRegex(ValueError, '^HeldoutLeak$'):
                init(private, 'E03', role='test', site='e01')

    def test_status_distinct_instances_roles_g3_and_private_output(self):
        with synthetic_root() as private:
            for code in ('E01', 'E02', 'E03', 'E04', 'E05'):
                store = queue(private, code, teacher=False, frames=2)
                record = copy.deepcopy(store.labels)
                record['objects'] = [{'id': f'm{i}', 'class': 'mirror'} for i in range(7)]
                for key, frame in record['frames'].items():
                    frame['reviewed'] = True
                    frame['boxes'] = [{'id': f'{key}-m{i}', 'instance_id': f'm{i}', 'class': 'mirror',
                        'box': [1, 2, 50, 60], 'ignore': False, 'accepted': True,
                        'origin': ('owner', 'teacher', 'teacher-corrected')[i % 3], 'provenance': []}
                        for i in range(7)]
                store.write(record, 1)
                if code in ('E04', 'E05'):
                    value = data.meta(private, code)
                    value['role'] = 'test' if code == 'E04' else 'calibration'
                    private.write_json(store.root / 'meta.json', value)
            result = data.status(private, CLASSES)
            count = result['classes']['mirror']
            self.assertEqual(count['g3'], {'instances': 21, 'homes': 3, 'pass': True})
            self.assertEqual(count['by_role']['train']['reviewed_frames'], 6)
            self.assertEqual(count['by_role']['test']['instances'], 7)
            self.assertAlmostEqual(sum(result['origin_shares'].values()), 1)
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(main(['status', '--json']), 0)
            output = out.getvalue()
            for secret in ('synthetic-consent-secret', 'consent_ref', 'synthetic-0.jpg',
                           str(private.root), 'base64', 'frames/'):
                self.assertNotIn(secret, output)
            self.assertEqual(json.loads(output)['classes']['mirror']['g3']['instances'], 21)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'ffmpeg required for lavfi no-network command test')
    def test_cli_private_commands_never_open_sockets(self):
        with synthetic_root() as private:
            private.mkdir('inbox')
            video = private.path('inbox', 'synthetic.mov')
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                'testsrc=size=320x240:rate=12:duration=8', '-vf',
                'drawbox=x=20:y=30:w=60:h=80:color=red:t=3', '-c:v', 'mpeg4', '-y', str(video)],
                check=True, capture_output=True)
            consent = private.path('inbox', 'consent.txt')
            consent.write_text('synthetic-consent-secret')
            models = private.mkdir('mock-public-models')
            (models / 'model-revisions.json').write_text(json.dumps({'dino': {'revision': 'abc'}}))
            fake = types.ModuleType('renoda_data.teachers')
            def teacher(private, root, name, config, models):
                frames = private.read_json(root / 'frames.json')['keyframes']
                private.write_json(root / f'teacher-{name}.json', {'frames': {key: [] for key in frames}})
            fake.run_teacher = teacher
            commands = [
                ['status'], ['init', 'E01', '--site', 's1', '--kind', 'home', '--role', 'train',
                    '--consent-uses', 'train', '--consent-date', '2026-10-12',
                    '--consent-ref-file', str(consent)],
                ['ingest', 'E01', str(video)], ['extract', 'E01', '--keyframes', '3'],
                ['prelabel', 'E01', '--teachers', 'dino'], ['forget', 'E01', '--confirm', 'E01'],
            ]
            class NoSocket(socket.socket):
                def __init__(self, *args, **kwargs):
                    raise AssertionError('SocketAttempt')
            out, err = io.StringIO(), io.StringIO()
            with patch('socket.socket', NoSocket), patch.dict(sys.modules, {'renoda_data.teachers': fake}), patch(
                'renoda_data.pipeline.model_root', return_value=models
            ), redirect_stdout(out), redirect_stderr(err):
                self.assertEqual([main(args) for args in commands], [0] * len(commands), err.getvalue())
            self.assertNotIn('synthetic-consent-secret', out.getvalue())
            self.assertTrue(consent.exists())

    def test_same_physical_site_does_not_inflate_g3(self):
        with synthetic_root() as private:
            for code in ('E01', 'E02', 'E03'):
                store = queue(private, code, teacher=False)
                value = data.meta(private, code)
                value['site_id'] = 'same-place'
                private.write_json(store.root / 'meta.json', value)
                labels = copy.deepcopy(store.labels)
                labels['objects'] = [{'id': 'mirror_1', 'class': 'mirror'}]
                labels['frames']['f0'].update(reviewed=True, boxes=[{
                    'id': 'b1', 'instance_id': 'mirror_1', 'class': 'mirror', 'box': [1, 2, 30, 40],
                    'accepted': True, 'ignore': False, 'origin': 'owner', 'provenance': []}])
                store.write(labels, 1)
            count = data.status(private, CLASSES)['classes']['mirror']
            self.assertEqual(count['g3'], {'instances': 1, 'homes': 1, 'pass': False})

    def test_review_lock_lifetime_binding_and_no_outbound_sockets(self):
        with synthetic_root() as private:
            store = queue(private)
            observed = []
            class SyntheticServer:
                server_port = 8765
                def __init__(self, address, handler):
                    observed.append(address)
                def serve_forever(self):
                    self.assert_lock()
                    with self_test.assertRaises(ValueError):
                        data.forget(private, 'E01', 'E01')
                    raise KeyboardInterrupt
                def assert_lock(self):
                    self_test.assertTrue(private.path(store.root / '.review.lock').exists())
                    self_test.assertTrue(private.path(store.root / '.review-token').exists())
                def server_close(self):
                    observed.append('closed')
            self_test = self
            class NoSocket(socket.socket):
                def __init__(self, *args, **kwargs):
                    raise AssertionError('SocketAttempt')
            with patch('renoda_data.review_server.LoopbackServer', SyntheticServer), patch(
                'socket.socket', NoSocket
            ), redirect_stdout(io.StringIO()):
                self.assertEqual(main(['review', 'E01']), 0)
            self.assertEqual(observed, [('127.0.0.1', 8765), 'closed'])
            self.assertFalse(private.path(store.root / '.review.lock').exists())
            self.assertFalse(private.path(store.root / '.review-token').exists())

    def test_status_frozen_exhaustive_negative_frames(self):
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            labels = copy.deepcopy(store.labels)
            labels['frames']['f0'].update(reviewed=True, exhaustive=True, exhaustive_classes=['mirror'])
            store.write(labels, 1)
            result = data.status(private, CLASSES + ['radiator'])
            self.assertEqual(result['classes']['mirror']['by_home']['E01']['reviewed_frames'], 1)
            self.assertEqual(result['classes']['radiator']['by_home']['E01']['reviewed_frames'], 0)
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(main(['status']), 0)
            self.assertIn('mirror: G3', out.getvalue())
            self.assertNotIn('synthetic-consent-secret', out.getvalue())
