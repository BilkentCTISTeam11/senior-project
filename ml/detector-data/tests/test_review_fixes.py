"""Regression cases for the privacy/code review; synthetic inputs and fake teachers only."""

import ctypes
import io
import json
import os
import signal
import socket
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from support import CLASSES, init, queue, synthetic_root

from renoda_data import data
from renoda_data.cli import main
from renoda_data.config import load_config
from renoda_data.pipeline import extract, prelabel
from renoda_data.privacy import (
    PrivacyError,
    PrivateRoot,
    clear_review_lock,
    pipeline_lock,
    real_temp_base,
)
from renoda_data.review_server import Store


def fake_teacher(private, root, name, config, models):
    frames = private.read_json(root / 'frames.json')['keyframes']
    private.write_json(root / f'teacher-{name}.json', {'frames': {key: [
        {'class': 'mirror', 'box': [1, 2, 20, 30], 'score': 0.8, 'teacher': name}
    ] for key in frames}})
    print('untrusted-library-output')


class ReviewFixTests(unittest.TestCase):
    def test_teacher_role_freeze_and_test_review_seeding(self):
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            store.path.unlink()
            models = private.mkdir('mock-models')
            (models / 'model-revisions.json').write_text(json.dumps({'dino': {'revision': 'abc'}}))
            module = types.ModuleType('renoda_data.teachers')
            module.run_teacher = fake_teacher
            out = io.StringIO()
            with patch.dict(sys.modules, {'renoda_data.teachers': module}), patch(
                'renoda_data.pipeline.model_root', return_value=models
            ), redirect_stdout(out):
                prelabel(private, 'E01', load_config(private), ['dino'])
            lines = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertEqual(len(lines), 1)
            self.assertEqual(lines[0]['frames_done'], 1)
            self.assertEqual(lines[0]['boxes'], 1)
            self.assertEqual(set(lines[0]), {'teacher', 'frames_done', 'boxes', 'seconds'})
            for role in ('test', 'calibration'):
                with self.assertRaisesRegex(ValueError, '^ImmutableRole$'):
                    init(private, role=role)
            # Each file independently freezes the role; labels are still absent.
            private.path(store.root / 'prelabels.json').unlink()
            with self.assertRaisesRegex(ValueError, '^ImmutableRole$'):
                init(private, role='test')
            value = data.meta(private, 'E01')
            value['role'] = 'test'
            private.write_json(store.root / 'meta.json', value)
            private.write_json(store.root / 'prelabels.json', {'frames': {'f0': [
                {'class': 'mirror', 'box': [1, 2, 20, 30]}
            ]}})
            restarted = Store(store.root, private, CLASSES)
            self.assertEqual(restarted.labels['frames']['f0']['boxes'], [])

    def test_runs_only_video_hash_blocks_heldout_ingest(self):
        with synthetic_root() as private:
            init(private, role='test')
            source = private.path('inbox', 'new.mov')
            source.write_bytes(b'synthetic-run-only-video')
            private.append_row('runs.jsonl', {'run_id': 'old-run', 'codes': {'train': ['E99']},
                'video_sha256': [data.sha256(source)], 'tainted': False})
            self.assertFalse(data.home(private, 'E99').exists())
            self.assertEqual(private.rows('forgotten.jsonl'), [])
            self.assertEqual(data.meta(private, 'E01')['videos'], [])
            with self.assertRaisesRegex(ValueError, '^HeldoutLeak$'):
                data.ingest(private, 'E01', [source])
            self.assertTrue(source.exists())

    def test_live_dead_and_invalid_review_pids(self):
        with synthetic_root() as private:
            init(private)
            root = data.home(private, 'E01')
            lock = private.path(root / '.review.lock')
            token = private.path(root / '.review-token')
            lock.write_text(str(os.getpid()))
            for action in (lambda: init(private), lambda: data.assert_mutable(private, 'E01'),
                           lambda: data.forget(private, 'E01', 'E01')):
                with self.assertRaisesRegex(ValueError, '^ReviewLocked$'):
                    action()
            lock.write_text('invalid-pid')
            with self.assertRaisesRegex(ValueError, '^ReviewLocked$'):
                clear_review_lock(private, root)
            lock.write_text('99999999')
            token.write_text('dead-token')
            with patch('renoda_data.privacy.os.kill', side_effect=ProcessLookupError) as kill:
                data.assert_mutable(private, 'E01')
            kill.assert_called_once_with(99999999, 0)
            self.assertFalse(lock.exists())
            self.assertFalse(token.exists())
            for action in (lambda: init(private), lambda: data.forget(private, 'E01', 'E01')):
                lock.write_text('99999999')
                token.write_text('dead-token')
                with patch('renoda_data.privacy.os.kill', side_effect=ProcessLookupError):
                    action()
                self.assertFalse(lock.exists())
                self.assertFalse(token.exists())

    def test_serve_dead_lock_and_signals_cleanup(self):
        with synthetic_root() as private:
            store = queue(private)
            lock = private.path(store.root / '.review.lock')
            original = {sig: signal.getsignal(sig) for sig in (signal.SIGHUP, signal.SIGTERM)}
            self_test = self
            for stopped_by in (signal.SIGHUP, signal.SIGTERM):
                lock.write_text('99999999')
                class Server:
                    server_port = 8765
                    def __init__(self, address, handler):
                        self_test.assertEqual(address, ('127.0.0.1', 8765))
                    def serve_forever(self):
                        self_test.assertEqual(lock.read_text(), str(os.getpid()))
                        signal.getsignal(stopped_by)(stopped_by, None)
                    def server_close(self):
                        pass
                with patch('renoda_data.review_server.LoopbackServer', Server), patch(
                    'renoda_data.privacy.os.kill', side_effect=ProcessLookupError
                ), redirect_stdout(io.StringIO()):
                    self.assertEqual(main(['review', 'E01']), 0)
                self.assertFalse(lock.exists())
                self.assertFalse(private.path(store.root / '.review-token').exists())
                for sig, handler in original.items():
                    self.assertEqual(signal.getsignal(sig), handler)

    def test_scratch_start_interrupt_cleanup_and_forget(self):
        with synthetic_root() as private:
            init(private)
            video = private.path('inbox', 'synthetic.mov')
            video.write_bytes(b'synthetic-video')
            data.ingest(private, 'E01', [video])
            scratch = private.mkdir('.tmp', 'extract-E01')
            (scratch / 'old.png').write_bytes(b'synthetic-scratch')
            module = types.ModuleType('renoda_data.extract_frames')
            self_test = self
            def interrupt(private, root, video, config, prefix, dropped, sha, scratch_root):
                self_test.assertEqual(scratch_root, scratch)
                self_test.assertFalse((scratch_root / 'old.png').exists())
                (scratch_root / 'new.png').write_bytes(b'synthetic-scratch')
                private.path(root / 'frames' / 'new.jpg').write_bytes(b'synthetic-frame')
                raise KeyboardInterrupt
            module.extract_video = interrupt
            with patch.dict(sys.modules, {'renoda_data.extract_frames': module}), self.assertRaises(KeyboardInterrupt):
                extract(private, 'E01', {}, 1)
            self.assertFalse(scratch.exists())
            self.assertEqual(list(private.path('homes', 'E01', 'frames').iterdir()), [])
            private.mkdir(scratch)
            (scratch / 'crash.png').write_bytes(b'synthetic-scratch')
            data.forget(private, 'E01', 'E01')
            self.assertFalse(scratch.exists())

    def test_global_pick_from_all_candidates(self):
        with synthetic_root() as private:
            init(private)
            for i in range(2):
                video = private.path('inbox', f'generated-{i}.mov')
                video.write_bytes(f'synthetic-video-{i}'.encode())
                data.ingest(private, 'E01', [video])
            module = types.ModuleType('renoda_data.extract_frames')
            def decode(private, root, video, config, prefix, dropped, sha, scratch):
                frames = []
                for i in range(1 if prefix == 'v000' else 9):
                    frame = {'id': f'{prefix}-t{i:012d}', 'file': f'{prefix}-{i}.jpg', 'time_s': i}
                    private.path(root / 'frames' / frame['file']).write_bytes(b'synthetic-frame')
                    frames.append(frame)
                return {'metadata': {}, 'frames': frames}
            module.extract_video = decode
            with patch.dict(sys.modules, {'renoda_data.extract_frames': module}):
                self.assertEqual(extract(private, 'E01', {}, 5)['keyframes'], 5)
            root = data.home(private, 'E01')
            ids = private.read_json(root / 'frames.json')['keyframes']
            self.assertEqual(ids, ['v000-t000000000000', 'v001-t000000000001',
                                    'v001-t000000000003', 'v001-t000000000006', 'v001-t000000000008'])
            self.assertEqual(len(list((root / 'frames').iterdir())), 5)

    def test_status_does_not_wait_and_mutations_report_busy(self):
        with synthetic_root() as private:
            init(private)
            with pipeline_lock(private), redirect_stdout(io.StringIO()):
                self.assertEqual(main(['status', '--json']), 0)
                with self.assertRaisesRegex(ValueError, '^PipelineBusy$'):
                    with pipeline_lock(private):
                        self.fail('Acquired occupied lock')
                self.assertEqual(main(['forget', 'E01', '--confirm', 'E01']), 1)
            self.assertTrue(data.home(private, 'E01').exists())

    def test_forget_idempotence_after_interrupted_deletion(self):
        with synthetic_root() as private:
            store = queue(private)
            export = private.mkdir('exports', 'synthetic-export')
            private.write_json(export / 'export.json', {'codes': {'train': ['E01']}})
            private.append_row('runs.jsonl', {'run_id': 'run', 'codes': {'train': ['E01']}, 'tainted': False})
            with patch('renoda_data.data.shutil.rmtree', side_effect=OSError('SyntheticInterrupt')), self.assertRaises(OSError):
                data.forget(private, 'E01', 'E01')
            self.assertEqual(len(private.rows('forgotten.jsonl')), 1)
            self.assertTrue(private.rows('runs.jsonl')[0]['tainted'])
            with patch.object(private, 'append_row', side_effect=AssertionError('DuplicateTombstone')), patch.object(
                private, 'write_rows', side_effect=AssertionError('RepeatedLedgerStep')
            ):
                data.forget(private, 'E01', 'E01')
                data.forget(private, 'E01', 'E01')
            self.assertFalse(store.root.exists())
            self.assertFalse(export.exists())

    def test_forget_unreadable_export_fails_before_any_deletion(self):
        with synthetic_root() as private:
            store = queue(private)
            export = private.mkdir('eval', 'bad-export')
            for value in (None, {}, {'codes': None}, {'codes': {'test': 'E01'}}):
                if value is not None:
                    private.write_json(export / 'export.json', value)
                with self.assertRaisesRegex(ValueError, '^UnreadableExport$'):
                    data.forget(private, 'E01', 'E01')
                self.assertTrue(store.root.exists())
                self.assertEqual(private.rows('forgotten.jsonl'), [])
            (export / 'export.json').write_text('invalid-json')
            with self.assertRaisesRegex(ValueError, '^UnreadableExport$'):
                data.forget(private, 'E01', 'E01')

    def test_consent_file_and_interactive_prompt(self):
        with synthetic_root() as private:
            private.mkdir('inbox')
            consent = private.path('inbox', 'consent.txt')
            consent.write_text('synthetic-secret-reference\n')
            command = ['init', 'E01', '--site', 'site', '--kind', 'home', '--role', 'train',
                       '--consent-uses', 'train', '--consent-date', '2026-10-12']
            out = io.StringIO()
            with redirect_stdout(out), patch('renoda_data.cli.getpass.getpass', side_effect=AssertionError('Prompted')):
                self.assertEqual(main(command + ['--consent-ref-file', str(consent)]), 0)
            self.assertEqual(data.meta(private, 'E01')['consent']['consent_ref'], 'synthetic-secret-reference')
            self.assertTrue(consent.exists())
            self.assertNotIn('synthetic-secret-reference', out.getvalue())
            with patch('renoda_data.cli.getpass.getpass', return_value='synthetic-prompt-secret') as prompt, redirect_stdout(out):
                self.assertEqual(main(command), 0)
            prompt.assert_called_once()
            outside = private.path('outside.txt')
            outside.write_text('synthetic-secret')
            with redirect_stdout(out):
                self.assertEqual(main(command + ['--consent-ref-file', str(outside)]), 1)

    def test_environment_cannot_widen_bypass(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            root = Path(directory).resolve()
            self.assertFalse(root.is_relative_to(real_temp_base()))
            with patch.dict(os.environ, {'TMPDIR': '/', 'HOME': '/x',
                                        'RENODA_TEST_UNENCRYPTED_ROOT': '1'}):
                with self.assertRaisesRegex(PrivacyError, '^EncryptedRootRequired$'):
                    PrivateRoot(root, sysfs=root / 'no-sysfs')

    def test_safe_creation_collision_mode_and_device(self):
        with synthetic_root() as private:
            target = private.path('safe.json')
            private.write_json(target, {'synthetic': True})
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            collision = private.path('.safe.json-fixed.tmp')
            collision.write_text('preserved')
            with patch('renoda_data.privacy.secrets.token_hex', return_value='fixed'), self.assertRaises(FileExistsError):
                private.write_json(target, {})
            self.assertEqual(collision.read_text(), 'preserved')
            self.assertEqual(private.read_json(target), {'synthetic': True})
            collision.unlink()
            collision.symlink_to(target)
            with patch('renoda_data.privacy.secrets.token_hex', return_value='fixed'), self.assertRaises(PrivacyError):
                private.write_json(target, {})
            private.dev += 1  # Simulate a parent on a different mounted device.
            for action in (lambda: private.path('new', 'child'), lambda: private.mkdir('new')):
                with self.assertRaisesRegex(PrivacyError, '^CrossDevicePath$'):
                    action()

    def test_linux_dumpable_guard(self):
        with synthetic_root() as private:
            libc = types.SimpleNamespace(prctl=lambda *args: 0)
            with patch('renoda_data.privacy.sys.platform', 'linux'), patch(
                'renoda_data.privacy.ctypes.CDLL', return_value=libc
            ) as load:
                private.startup()
            load.assert_called_once_with(None, use_errno=True)
            if sys.platform == 'linux':
                private.startup()
                actual = ctypes.CDLL(None)
                self.assertEqual(actual.prctl(3, 0, 0, 0, 0), 0)  # PR_GET_DUMPABLE

    def test_crypt_name_override_is_ignored_outside_test_mode(self):
        with tempfile.TemporaryDirectory(dir=real_temp_base()) as directory:
            root = Path(directory).resolve()
            dev = root.stat().st_dev
            sysfs = root / 'sysfs'
            dm = sysfs / f'{os.major(dev)}:{os.minor(dev)}' / 'dm'
            dm.mkdir(parents=True)
            (dm / 'uuid').write_text('CRYPT-LUKS2-synthetic')
            (dm / 'name').write_text('custom')
            with patch.dict(os.environ, {'RENODA_TEST_UNENCRYPTED_ROOT': '0', 'RENODA_CRYPT_NAME': 'custom'}):
                with self.assertRaisesRegex(PrivacyError, '^EncryptedRootRequired$'):
                    PrivateRoot(root, sysfs=sysfs)
                (dm / 'name').write_text('renoda-veri')
                PrivateRoot(root, sysfs=sysfs)

    def test_filtered_candidates_timestamp_ids_and_secure_images(self):
        import av
        import numpy as np

        from renoda_data.extract_frames import extract_video

        with synthetic_root() as private:
            init(private)
            video = private.path('inbox', 'generated.mov')
            video.write_bytes(b'synthetic-decoder-input')
            data.ingest(private, 'E01', [video])
            value = data.meta(private, 'E01')['videos'][0]
            root = data.home(private, 'E01')
            video = private.path(root / 'videos' / value['file'])
            scratch = private.mkdir('.tmp', 'extract-E01')
            rgb = np.zeros((80, 100, 3), dtype=np.uint8)
            rgb[10:70, 20:80] = [50, 140, 230]  # Synthetic rectangle only.
            class Frame:
                width, height, rotation = 100, 80, 0
                def __init__(self, t):
                    self.time = t
                def reformat(self, **kwargs):
                    return self
                def to_ndarray(self):
                    return rgb.copy()
            stream = types.SimpleNamespace(duration=4, time_base=1, start_time=0,
                average_rate=4, codec_context=types.SimpleNamespace(color_trc=1, colorspace=1))
            def container():
                return types.SimpleNamespace(streams=types.SimpleNamespace(video=[stream]),
                    decode=lambda stream: iter(Frame(i / 4) for i in range(16)), close=lambda: None)
            config = dict(load_config(private), target_frames=8, target_keyframes=2,
                          blur_laplacian_threshold=0, near_duplicate_mae_threshold=0)
            with patch.object(av, 'open', side_effect=lambda *args, **kwargs: container()) as opened:
                first = extract_video(private, root, video, config, 'v000', [], value['sha256'], scratch)
                opened.assert_called_once_with(str(video), format='mov', options={'protocol_whitelist': 'file'})
                self.assertEqual(len(first['frames']), 8)  # No per-video truncation to two keyframes.
                config['target_frames'] = 4
                second = extract_video(private, root, video, config, 'v000', [], value['sha256'], scratch)
                self.assertTrue({f['id'] for f in second['frames']} <= {f['id'] for f in first['frames']})
                tombstone = [{'frame_id': 'v000-t000000001000', 'reason': 'person',
                              'video_sha256': value['sha256'], 'time_s': 1.0}]
                after = extract_video(private, root, video, config, 'v000', tombstone, value['sha256'], scratch)
                self.assertEqual([f['time_s'] for f in after['frames']], [3.0])
            for frame in first['frames']:
                self.assertEqual((root / 'frames' / frame['file']).stat().st_mode & 0o777, 0o600)

    def test_training_prelabel_command_succeeds_with_sockets_blocked(self):
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            store.path.unlink()
            models = private.mkdir('mock-models')
            (models / 'model-revisions.json').write_text(json.dumps({'dino': {'revision': 'abc'}}))
            module = types.ModuleType('renoda_data.teachers')
            module.run_teacher = fake_teacher
            class NoSocket(socket.socket):
                def __init__(self, *args, **kwargs):
                    raise AssertionError('SocketAttempt')
            with patch('socket.socket', NoSocket), patch.dict(sys.modules, {'renoda_data.teachers': module}), patch(
                'renoda_data.pipeline.model_root', return_value=models
            ), redirect_stdout(io.StringIO()):
                self.assertEqual(main(['prelabel', 'E01', '--teachers', 'dino']), 0)
            self.assertEqual(len(private.read_json(store.root / 'prelabels.json')['frames']['f0']), 1)
