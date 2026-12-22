"""Unit tests of the product-mask service's own code (standard library only: no torch, no model). `python3 -I -B test_service.py`."""
import base64
import http.client
import json
import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from perception_service import core, server  # noqa: E402

KEY = 'k' * 24
GOOD = {'confidence': 0.98, 'pieces': 1, 'stability': 0.99, 'box_iou': 0.98}


class Fake:
    def __init__(self, free=12000, oom=False, fail=None):
        self.free, self.oom, self.fail, self.devices, self.running, self.most = free, oom, fail, [], 0, 0

    def free_vram_mb(self):
        return self.free

    def prepare(self, req):
        if self.fail:
            raise self.fail

    def mask(self, req, device):
        self.devices.append(device)
        self.running += 1
        self.most = max(self.most, self.running)
        time.sleep(0.02)
        self.running -= 1
        if self.oom and device == 'cuda':
            raise core.OutOfMemory()
        return {'width': 8, 'height': 8, 'timings': {'infer_s': 0.1}}

    def status(self):
        return {'usable': self.fail is None}


class Service(unittest.TestCase):
    def start(self, backend, **env):
        cfg = core.load_config({'PERCEPTION_SERVICE_KEY': KEY, 'PERCEPTION_MAX_WAIT_S': '0', 'PERCEPTION_PORT': '1', **env})
        httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), server.make_handler(cfg, backend, core.JobQueue(cfg.max_pending), core.Counters()))
        httpd.daemon_threads = True
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return httpd.server_address[1]

    def call(self, port, body=None, key=KEY, method='POST', path='/v1/mask'):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        conn.request(method, path, body if isinstance(body, (bytes, str)) or body is None else json.dumps(body), {'Authorization': f'Key {key}'})
        res = conn.getresponse()
        return res.status, json.loads(res.read())

    BODY = {'image_b64': base64.b64encode(b'x').decode(), 'box': [0, 0, 20, 20]}

    def test_gpu_job_and_health(self):
        fake = Fake()
        port = self.start(fake)
        status, out = self.call(port, self.BODY)
        self.assertEqual((status, out['device'], fake.devices), (200, 'cuda', ['cuda']))
        status, out = self.call(port, method='GET', path='/health')
        self.assertEqual((status, out['ok'], out['counters']['completed']), (200, True, 1))
        self.assertNotIn(KEY, json.dumps(out))

    def test_a_full_card_or_none_runs_on_the_cpu_and_never_waits_for_long(self):
        for free in (100, None):
            fake = Fake(free=free)
            self.assertEqual(self.call(self.start(fake), self.BODY)[1]['device'], 'cpu')
            self.assertEqual(fake.devices, ['cpu'])
        status, out = self.call(self.start(Fake(free=100), PERCEPTION_CPU_FALLBACK='0'), self.BODY)
        self.assertEqual((status, out['error_type']), (503, 'insufficient_vram'))

    def test_out_of_memory_in_the_job_is_done_again_on_the_cpu(self):
        fake = Fake(oom=True)
        self.assertEqual(self.call(self.start(fake), self.BODY)[1]['device'], 'cpu')
        self.assertEqual(fake.devices, ['cuda', 'cpu'])

    def test_refusals(self):
        port = self.start(Fake())
        self.assertEqual(self.call(port, self.BODY, key='x' * 24)[0], 401)
        self.assertEqual(self.call(port, 'not json')[1]['error_type'], 'invalid_input')
        self.assertEqual(self.call(port, {**self.BODY, 'path': '/etc/passwd'})[0], 422)
        self.assertEqual(self.call(port, {**self.BODY, 'box': [0, 0, float('nan'), 1]})[0], 422)
        self.assertEqual(self.call(port, {**self.BODY, 'box': [0, 0, True, 1]})[0], 422)
        self.assertEqual(self.call(port, {**self.BODY, 'image_b64': '%%%'})[0], 422)
        self.assertEqual(self.call(port, self.BODY, path='/v1/other')[0], 404)
        down = self.start(Fake(fail=core.busy('model_unavailable', 'no weights')))
        self.assertEqual(self.call(down, self.BODY)[0], 503)
        self.assertFalse(self.call(down, method='GET', path='/health')[1]['ok'])

    def test_an_unexpected_error_says_nothing_about_the_input(self):
        status, out = self.call(self.start(Fake(fail=RuntimeError('secret photo'))), self.BODY)
        self.assertEqual((status, out), (500, {'error_type': 'internal', 'detail': 'internal error'}))

    def test_one_job_at_a_time_and_a_bounded_queue(self):
        fake = Fake()
        port = self.start(fake, PERCEPTION_MAX_PENDING='1')
        got = []
        threads = [threading.Thread(target=lambda: got.append(self.call(port, self.BODY)[0])) for _ in range(6)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(fake.most, 1)
        self.assertEqual(sorted(set(got)), [200, 503])

    def test_a_job_nobody_waits_for_is_not_run(self):
        fake, started, release = Fake(), threading.Event(), threading.Event()
        first = fake.mask

        def held(req, device):
            started.set()
            release.wait(5)
            return first(req, device)
        fake.mask = held
        port = self.start(fake)
        slow = threading.Thread(target=lambda: self.call(port, self.BODY))
        slow.start()
        self.assertTrue(started.wait(5))
        got = []
        late = threading.Thread(target=lambda: got.append(self.call(port, {**self.BODY, 'timeout_ms': 50})))
        late.start()
        time.sleep(0.2)
        release.set()
        slow.join()
        late.join()
        self.assertEqual((got[0][0], got[0][1]['error_type'], len(fake.devices)), (503, 'expired', 1))

    def test_a_value_error_inside_a_job_is_the_services_fault(self):
        self.assertEqual(self.call(self.start(Fake(fail=ValueError('shape'))), self.BODY)[0], 500)


class Recovery(unittest.TestCase):
    """The backend's moves between the devices, with stand-ins for torch and the model."""

    def test_a_move_that_fails_half_way_ends_with_everything_on_the_cpu(self):
        import types
        cuda = types.SimpleNamespace(is_available=lambda: True, empty_cache=lambda: emptied.append(1))
        emptied, where = [], ['cpu', 'cpu', 'cpu']
        had = sys.modules.get('torch')
        sys.modules['torch'] = types.SimpleNamespace(cuda=cuda)
        self.addCleanup(lambda: sys.modules.__setitem__('torch', had) if had else sys.modules.pop('torch'))
        from perception_service.backend import Sam2Backend

        class Model:
            broken = False

            def to(self, device):
                for i in range(3):
                    if device == 'cuda' and i == 2 or self.broken:
                        raise RuntimeError('CUDA out of memory')
                    where[i] = device
        model = Model()
        backend = Sam2Backend.__new__(Sam2Backend)
        backend.predictor, backend.device = types.SimpleNamespace(model=model, reset_predictor=lambda: None), 'cpu'
        with self.assertRaises(RuntimeError):
            backend._to('cuda')
        self.assertEqual((where, backend.device), (['cuda', 'cuda', 'cpu'], 'cuda'))
        backend._recover()
        self.assertEqual((where, backend.device, len(emptied)), (['cpu'] * 3, 'cpu', 1))
        model.broken = True
        backend._recover()
        self.assertIsNone(backend.predictor)


class Numbers(unittest.TestCase):
    def test_flags(self):
        flags = core.flags_of((10, 10, 90, 90), 100, 100, GOOD)
        self.assertEqual((flags['cut'], flags['ambiguous'], flags['occluded']), (False, False, None))
        self.assertEqual(core.flags_of((2, 10, 98, 90), 100, 100, GOOD)['cut_sides'], ['left', 'right'])
        for key, value, why in (('confidence', 0.89, 'CONFIDENCE'), ('pieces', 21, 'PIECES'), ('stability', 0.89, 'UNSTABLE'), ('box_iou', 0.59, 'BOX')):
            flags = core.flags_of((10, 10, 90, 90), 100, 100, {**GOOD, key: value})
            self.assertEqual((flags['ambiguous'], flags['ambiguous_why']), (True, [why]))

    def test_no_answer_key_is_called_score(self):
        # The API's run store refuses any key of that name at any depth.
        with open(os.path.join(os.path.dirname(core.__file__), 'backend.py')) as file:
            self.assertNotIn("'score'", file.read())

    def test_boxes(self):
        self.assertEqual(core.clamp_box((-5, -5, 50, 200), 100, 100), (0, 0, 50, 100))
        with self.assertRaises(core.ServiceError):
            core.clamp_box((90, 90, 300, 95), 100, 100)
        moved = core.moved_boxes((10, 10, 90, 90), 100, 100)
        self.assertEqual(len(moved), 4)
        self.assertTrue(all(0 <= x0 < x1 <= 100 and 0 <= y0 < y1 <= 100 for x0, y0, x1, y1 in moved))
        self.assertEqual(core.pad_box((0, 50, 100, 100), 100, 100), [0, 48, 100, 100])
        self.assertAlmostEqual(core.rect_iou((0, 0, 10, 10), (5, 0, 15, 10)), 1 / 3)

    def test_config(self):
        with self.assertRaises(ValueError):
            core.load_config({'PERCEPTION_SERVICE_KEY': 'short'})
        with self.assertRaises(ValueError):
            core.load_config({'PERCEPTION_SERVICE_KEY': KEY, 'PERCEPTION_NEED_MB': 'x'})
        self.assertEqual(core.load_config({'PERCEPTION_SERVICE_KEY': KEY}).required_free_mb, 2560 + 2048)


if __name__ == '__main__':
    unittest.main()
