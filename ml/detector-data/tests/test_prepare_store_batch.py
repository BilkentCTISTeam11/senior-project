"""Synthetic metadata and placeholder bytes only; no tmux, network or image decoder."""

import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from support import synthetic_root
from renoda_data import data
from renoda_data.privacy import offline, pipeline_lock


SPEC = importlib.util.spec_from_file_location(
    'prepare_store_batch', Path(__file__).parents[1] / 'tools/prepare_store_batch.py')
batch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(batch)


class PolicyTests(unittest.TestCase):
    def test_duration_budgets_boundaries_and_cap(self):
        for duration, count in [(1, 60), (90, 60), (90.01, 90), (180, 90),
                                (180.01, 120), (240, 120), (240.01, 150),
                                (327.1, 180), (330, 180), (720, 360), (2000, 360)]:
            self.assertEqual(batch.budget(duration, 30), count)
        for value in (0, -1, float('inf'), float('nan')):
            for duration, fps in ((value, 30), (90, value)):
                with self.assertRaises(ValueError):
                    batch.budget(duration, fps)

    def test_probe_uses_metadata_and_file_protocol_no_decode(self):
        stream = SimpleNamespace(duration=3271, time_base=.1, average_rate=30)
        container = SimpleNamespace(streams=SimpleNamespace(video=[stream]))
        opened = []
        @contextlib.contextmanager
        def open_video(*args, **kwargs):
            opened.append(kwargs)
            yield container
        av = SimpleNamespace(open=open_video, logging=SimpleNamespace(PANIC=0, set_level=lambda level: None))
        with patch.dict('sys.modules', {'av': av}):
            duration, fps, count = batch.probe(Path('/synthetic.mov'))
        self.assertAlmostEqual(duration, 327.1)
        self.assertEqual((fps, count), (30, 180))
        self.assertEqual(opened, [{'format': 'mov', 'options': {'protocol_whitelist': 'file'}}])


class BatchTests(unittest.TestCase):
    def setUp(self):
        self.context = synthetic_root()
        self.private = self.context.__enter__()
        self.addCleanup(self.context.__exit__, None, None, None)
        data.init(self.private, 'M01', 'same_store', 'store', 'train', 'train', '2026-10-12', 'synthetic-consent-not-for-output')
        self.rows = []
        self.inbox = self.private.mkdir('inbox', batch.BATCH)
        for code in batch.CODES:
            content = ('synthetic-' + code).encode()
            name = code + '-synthetic.mov'
            (self.inbox / name).write_bytes(content)
            self.rows.append(dict(code=code, name=name, size=len(content), birth=123,
                                  sha256=hashlib.sha256(content).hexdigest()))
        self.manifest = self.private.path('inbox', 'synthetic-manifest.json')
        self.private.write_json(self.manifest, self.rows)
        self.calls, self.contexts, self.fail = [], {'lock': False, 'offline': False}, set()
        @contextlib.contextmanager
        def locked(private):
            with pipeline_lock(private):
                self.contexts['lock'] = True
                try:
                    yield
                finally:
                    self.contexts['lock'] = False
        @contextlib.contextmanager
        def disconnected():
            with offline():
                self.contexts['offline'] = True
                try:
                    yield
                finally:
                    self.contexts['offline'] = False
        def wrapped(name, fn):
            def call(private, code, *args):
                self.assertTrue(all(self.contexts.values()))
                ownership = private.read_json(private.path('.tmp', batch.BATCH, 'progress.json'))
                self.assertEqual(len(ownership['rows']), 40)
                self.calls.append((name, code))
                return fn(private, code, *args)
            return call
        def extract(private, code, config, requested):
            self.assertTrue(all(self.contexts.values()))
            self.calls.append(('extract', code))
            if code in self.fail:
                raise RuntimeError('private path/token/consent must not escape')
            root = private.path('homes', code)
            frames = [dict(id=f'f{i}', file=f'f{i}.jpg') for i in range(requested)]
            for frame in frames:
                private.path(root / 'frames' / frame['file']).write_bytes(b'synthetic-placeholder')
            private.write_json(root / 'frames.json', dict(frames=frames, keyframes=[f['id'] for f in frames]))
        def prelabel(private, code, config, names):
            self.assertTrue(all(self.contexts.values()))
            self.assertEqual(names, ['dino', 'owl'])
            self.calls.append(('prelabel', code))
            root = private.path('homes', code)
            ids = private.read_json(root / 'frames.json')['keyframes']
            for name in ('teacher-dino.json', 'teacher-owl.json', 'prelabels.json'):
                private.write_json(root / name, {'frames': {key: [] for key in ids}})
        api_data = SimpleNamespace(**{name: getattr(data, name) for name in ('meta', 'all_meta', 'hashes', 'sha256')},
                                   init=wrapped('init', data.init), ingest=wrapped('ingest', data.ingest))
        self.api = SimpleNamespace(data=api_data, extract=extract, prelabel=prelabel,
                                   offline=disconnected, pipeline_lock=locked)
        self.worker = batch.Batch(self.private, self.api, {})
        parent = self
        class Reviews:
            def __init__(self):
                self.started, self.conflict = set(), None
            def preflight(self, code, claimed, ids):
                parent.assertFalse(parent.contexts['offline'])
                if code == self.conflict or (code in self.started and not claimed):
                    raise ValueError('Conflict')
            def start(self, code, ids):
                parent.assertFalse(any(parent.contexts.values()))
                parent.assertEqual(len(ids), 60)
                self.started.add(code)
        self.worker.reviews = Reviews()
        self.probe = patch.object(batch, 'probe', return_value=(80, 30, 60))
        self.probe.start()
        self.addCleanup(self.probe.stop)

    def run_worker(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            result = self.worker.run(self.manifest)
        text = output.getvalue()
        self.assertNotIn('synthetic-consent', text)
        self.assertNotIn('synthetic.mov', text)
        self.assertNotIn('private path/token', text)
        return result, text

    def test_serial_full_batch_then_resume_without_mutating_labels_or_reprocessing(self):
        result, output = self.run_worker()
        self.assertEqual(result, 0)
        self.assertEqual(json.loads(output.splitlines()[-1]), {'total': 40, 'ready': 40, 'failed': 0})
        self.assertEqual(len(self.calls), 160)
        for i, code in enumerate(batch.CODES):
            self.assertEqual(self.calls[i*4:i*4+4], [(s, code) for s in ('init', 'ingest', 'extract', 'prelabel')])
        labels = self.private.path('homes', 'M21', 'labels.json')
        labels.write_text('synthetic human edits, never read or overwritten')
        mtime = labels.stat().st_mtime_ns
        before = list(self.calls)
        self.assertEqual(self.run_worker()[0], 0)
        self.assertEqual(self.calls, before)
        self.assertEqual(labels.stat().st_mtime_ns, mtime)

    def test_safe_per_code_failure_continues_then_resumes(self):
        self.fail.add('M22')
        result, output = self.run_worker()
        self.assertEqual(result, 1)
        self.assertIn('RuntimeError', output)
        self.assertEqual(json.loads(output.splitlines()[-1])['ready'], 39)
        self.assertFalse(self.worker.state['progress']['M22']['ready'])
        self.fail.clear()
        self.assertEqual(self.run_worker()[0], 0)
        self.assertEqual(self.calls.count(('ingest', 'M22')), 1)
        self.assertEqual(self.calls.count(('init', 'M22')), 1)

    def test_preflight_refuses_unowned_code_before_any_init(self):
        self.private.mkdir('homes', 'M60')
        with self.assertRaises(ValueError):
            self.run_worker()
        self.assertEqual(self.calls, [])

    def test_all_ports_checked_before_any_init(self):
        self.worker.reviews.conflict = 'M60'
        with self.assertRaises(ValueError):
            self.run_worker()
        self.assertEqual(self.calls, [])

    def test_duplicate_incoming_existing_tombstone_or_invalid_order_refused(self):
        for kind in ('incoming', 'existing', 'forgotten', 'order', 'size', 'symlink'):
            with self.subTest(kind=kind):
                rows = json.loads(json.dumps(self.rows))
                if kind == 'incoming':
                    rows[1]['sha256'] = rows[0]['sha256']
                elif kind == 'existing':
                    original = data.meta(self.private, 'M01')
                    changed = dict(original, videos=[{'file': 'synthetic.mov', 'sha256': rows[0]['sha256']}])
                    self.private.write_json(self.private.path('homes', 'M01', 'meta.json'), changed)
                elif kind == 'forgotten':
                    self.private.write_rows('forgotten.jsonl', [{'code': 'M99', 'video_sha256': [rows[0]['sha256']]}])
                elif kind == 'order':
                    rows.reverse()
                elif kind == 'size':
                    rows[-1]['size'] += 1
                elif kind == 'symlink':
                    path = self.inbox / rows[0]['name']
                    original_bytes = path.read_bytes()
                    path.unlink()
                    path.symlink_to(self.inbox / rows[1]['name'])
                self.private.write_json(self.manifest, rows)
                with self.assertRaises(ValueError):
                    self.run_worker()
                self.assertEqual(self.calls, [])
                if kind == 'existing':
                    self.private.write_json(self.private.path('homes', 'M01', 'meta.json'), original)
                if kind == 'forgotten':
                    self.private.write_rows('forgotten.jsonl', [])
                if kind == 'symlink':
                    path.unlink()
                    path.write_bytes(original_bytes)

    def test_hash_mismatch_no_init(self):
        path = self.inbox / self.rows[0]['name']
        path.write_bytes(b'x' * self.rows[0]['size'])
        with self.assertRaises(ValueError):
            self.run_worker()
        self.assertEqual(self.calls, [])

    def test_completed_init_and_ingest_recovered_from_disk_after_progress_crash(self):
        rows = batch.manifest_rows(self.rows)
        with self.api.pipeline_lock(self.private), self.api.offline():
            template = self.worker.preflight(rows)
        row = rows[0]
        data.init(self.private, row['code'], template['site_id'], 'store', 'train', 'train',
                  template['consent']['date'], template['consent']['consent_ref'])
        data.ingest(self.private, row['code'], [self.inbox / row['name']])
        self.assertEqual(self.run_worker()[0], 0)
        self.assertNotIn(('init', 'M21'), self.calls)
        self.assertNotIn(('ingest', 'M21'), self.calls)

    def test_human_labels_prevent_incomplete_predictions_recompute(self):
        self.run_worker()
        labels = self.private.path('homes', 'M21', 'labels.json')
        labels.write_text('human edits remain byte identical')
        self.private.path('homes', 'M21', 'teacher-owl.json').unlink()
        before = list(self.calls)
        self.assertEqual(self.run_worker()[0], 1)
        self.assertEqual(self.calls, before)
        self.assertEqual(labels.read_text(), 'human edits remain byte identical')

    def test_exact_frame_sets_required_not_just_counts(self):
        self.run_worker()
        path = self.private.path('homes', 'M21', 'teacher-owl.json')
        teacher = self.private.read_json(path)
        teacher['frames']['wrong'] = teacher['frames'].pop('f0')
        self.private.write_json(path, teacher)
        with self.assertRaises(ValueError):
            self.worker.outputs('M21', 60)


class ReviewTests(unittest.TestCase):
    def test_readiness_get_state_internal_cookie_no_proxy_or_redirect(self):
        private = SimpleNamespace(path=lambda *parts: Path('/synthetic-token'))
        reviews = batch.Reviews(private, Path('/synthetic'))
        from unittest.mock import MagicMock
        response = MagicMock()
        response.__enter__.return_value = response
        response.status = 200
        response.read.return_value = json.dumps(dict(token='synthetic', revision=1,
            manifest={'keyframes': ['f1'], 'frames': [{'id': 'f1'}]}, labels={'frames': {'f1': {}}})).encode()
        opener = MagicMock()
        opener.open.return_value = response
        with patch.object(Path, 'read_text', return_value='synthetic'), patch.object(
            batch.urllib.request, 'build_opener', return_value=opener):
            reviews.ready('M21', {'f1'})
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, 'http://127.0.0.1:8780/api/state')
        self.assertEqual(request.get_method(), 'GET')
        self.assertEqual(request.get_header('Cookie'), 'renoda_review=synthetic')

    def test_tmux_launcher_two_positional_args_and_no_shell_subprocess(self):
        private = SimpleNamespace(path=lambda value: value)
        reviews = batch.Reviews(private, Path('/synthetic'))
        with patch.object(reviews, 'exists', return_value=False), patch.object(
            reviews, 'preflight'), patch.object(reviews, 'ready'), patch.object(
            batch.subprocess, 'run') as run:
            reviews.start('M21', {'f1'})
        command = run.call_args.args[0]
        self.assertEqual(command[:4], ['tmux', 'new-session', '-d', '-s'])
        self.assertIn(' M21 8780 ', command[-1])
        self.assertNotIn('--port', command[-1])
        self.assertNotIn('shell', run.call_args.kwargs)

    def test_existing_unclaimed_session_rejected_without_changes(self):
        reviews = batch.Reviews(None, None)
        with patch.object(reviews, 'exists', return_value=True), self.assertRaises(ValueError):
            reviews.preflight('M21', False, {'f1'})


if __name__ == '__main__':
    unittest.main()
