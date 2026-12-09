"""RS-05 (PR-4): unit tests of the SF3D service without a GPU, a model or numpy (standard library only).

Run: python3 -I apps/gpu-sf3d/tests/test_service.py   (the worker's vitest suite runs it: apps/worker/src/roomscan/gpu-sf3d-python.test.ts)
The model backend is a fake: no download, no torch, no network beyond 127.0.0.1.
"""
import base64
import json
import math
import os
import struct
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from sf3d_service import core  # noqa: E402
from sf3d_service import server  # noqa: E402

KEY = 'test-key-not-a-real-secret-0123456789'
FIXTURE = json.load(open(os.path.join(HERE, 'fixtures', 'gravity-parity.json')))


def cfg(**over):
    env = {'SF3D_SERVICE_KEY': KEY, 'SF3D_PORT': '1', 'SF3D_MAX_WAIT_S': '0'}
    env.update({k: str(v) for k, v in over.items()})
    c = core.load_config(env)
    return core.Config(**{**c.__dict__, 'port': 0, 'poll_s': 0.01})


def mask_b64(w, h, rect):
    x0, y0, x1, y1 = rect
    data = bytes(1 if x0 <= x < x1 and y0 <= y < y1 else 0 for y in range(h) for x in range(w))
    return {'width': w, 'height': h, 'data_b64': base64.b64encode(data).decode()}


def body(**over):
    b = {'image_b64': base64.b64encode(b'\xff\xd8fake-jpeg').decode(), 'mask': mask_b64(8, 6, (2, 1, 6, 5)),
         'camera_to_world': FIXTURE['objects'][0]['cameraToWorld'], 'points': 64}
    b.update(over)
    return b


class FakeBackend:
    def __init__(self, free=12000, fail=None, delay=0.0):
        self.free, self.fail, self.delay = free, fail, delay
        self.calls = 0
        self.evictions = 0  # the service must never ask anybody to free memory

    def free_vram_mb(self):
        self.gate_checks = getattr(self, 'gate_checks', 0) + 1
        return self.free

    def prepare(self, req):
        if req.image.startswith(b'BAD'):
            raise core.invalid('image is not a readable JPEG/PNG')

    def status(self):
        return {'repo': core.MODEL_REPO, 'revision': core.MODEL_REVISION, 'loaded': self.calls > 0, 'on_gpu': False}

    def reconstruct(self, req):
        self.calls += 1
        if self.delay:
            time.sleep(self.delay)
        if self.fail == 'oom':
            raise core.OutOfMemory()
        if self.fail == 'boom':
            raise RuntimeError('secret detail /models/hf/token')
        pts = [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 3]] * 16
        R = core.gravity_matrix(req.camera_to_world)
        pts = core.apply(R, pts)
        return {'glb_b64': base64.b64encode(core.glb_bytes([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2])).decode(),
                'points_b64': server.encode_points(pts), 'points': len(pts), 'levelled': req.camera_to_world is not None,
                'tilt_axis': list(core.TILT_AXIS), 'dimensions': core.dimensions(pts)}


class Running:
    def __init__(self, backend, **over):
        self.backend = backend
        self.httpd = server.serve(cfg(**over), backend, host='127.0.0.1')
        self.url = f'http://127.0.0.1:{self.httpd.server_address[1]}'
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def post(self, payload, key=KEY, raw=None):
        data = raw if raw is not None else json.dumps(payload).encode()
        req = urllib.request.Request(self.url + '/v1/sf3d', data=data, method='POST', headers={'Content-Type': 'application/json'})
        if key is not None:
            req.add_header('Authorization', f'Key {key}')
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def get(self, path):
        with urllib.request.urlopen(self.url + path, timeout=10) as r:
            return r.status, json.loads(r.read())

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class GravityTest(unittest.TestCase):
    def test_matches_the_bench_correction_on_recorded_sf3d_output(self):
        for o in FIXTURE['objects']:
            raw = [o['raw'][i:i + 3] for i in range(0, len(o['raw']), 3)]
            level = [o['level'][i:i + 3] for i in range(0, len(o['level']), 3)]
            got = core.apply(core.gravity_matrix(o['cameraToWorld']), raw)
            for a, b in zip(got, level):
                for x, y in zip(a, b):
                    self.assertAlmostEqual(x, y, delta=2e-6)
            self.assertAlmostEqual(math.degrees(core.camera_pitch(o['cameraToWorld'])), o['pitchDeg'], delta=1e-3)

    def test_no_pose_means_no_correction(self):
        self.assertEqual(core.gravity_matrix(None), [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])

    def test_a_level_camera_changes_nothing_and_a_looking_down_camera_tilts_about_minus_x(self):
        level = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1]
        R = core.gravity_matrix(level)
        for i in range(3):
            for j in range(3):
                self.assertAlmostEqual(R[i][j], 1.0 if i == j else 0.0)
        a = math.radians(30)  # pitch 30 deg down: camera -Z axis tilted down, column 2 = (0, sin a, cos a)
        down = [1, 0, 0, 0, 0, math.cos(a), -math.sin(a), 0, 0, math.sin(a), math.cos(a), 0, 0, 1.4, 0, 1]
        self.assertAlmostEqual(core.camera_pitch(down), a)
        y = core.apply(core.gravity_matrix(down), [[0, 1, 0]])[0]
        self.assertAlmostEqual(y[0], 0.0)
        self.assertAlmostEqual(math.hypot(*y), 1.0)


class ContractTest(unittest.TestCase):
    def test_config_needs_a_key_and_has_the_bench_defaults(self):
        with self.assertRaises(ValueError):
            core.load_config({})
        c = core.load_config({'SF3D_SERVICE_KEY': KEY})
        self.assertEqual((c.need_mb, c.reserve_mb, c.required_free_mb), (6656, 1536, 8192))
        with self.assertRaises(ValueError):
            core.load_config({'SF3D_SERVICE_KEY': KEY, 'SF3D_NEED_MB': 'lots'})

    def test_request_validation(self):
        r = core.parse_request(body())
        self.assertEqual((r.mask.width, r.mask.height, r.points), (8, 6, 64))
        bad = [
            body(extra=1), body(image_b64='***'), body(image_b64=''), body(mask=None), body(mask={'width': 8, 'height': 6}),
            body(mask={**mask_b64(8, 6, (0, 0, 0, 0))}), body(mask={**mask_b64(8, 6, (1, 1, 2, 2)), 'width': 9}),
            body(camera_to_world=[0] * 15), body(camera_to_world=[float('nan')] * 16), body(points=10), body(points=True),
        ]
        for b in bad:
            with self.assertRaises(core.ServiceError) as ctx:
                core.parse_request(b)
            self.assertEqual(ctx.exception.status, 422)

    def test_mask_crop_is_the_rectangle_plus_3_percent(self):
        m = core.Mask(200, 100, bytes(1 if 50 <= x < 150 and 20 <= y < 80 else 0 for y in range(100) for x in range(200)))
        self.assertEqual(core.mask_crop_box(m), (47, 18, 153, 81))

    def test_glb_is_valid_gltf2(self):
        glb = core.glb_bytes([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 1, 2, 0, 2, 3])
        magic, version, length = struct.unpack('<III', glb[:12])
        self.assertEqual((magic, version, length), (0x46546C67, 2, len(glb)))
        jlen, jtype = struct.unpack('<II', glb[12:20])
        self.assertEqual(jtype, 0x4E4F534A)
        doc = json.loads(glb[20:20 + jlen])
        self.assertEqual(doc['accessors'][0]['count'], 4)
        self.assertEqual(doc['accessors'][0]['max'], [1, 1, 1])
        blen, btype = struct.unpack('<II', glb[20 + jlen:28 + jlen])
        self.assertEqual(btype, 0x004E4942)
        self.assertEqual(blen % 4, 0)
        with self.assertRaises(ValueError):
            core.glb_bytes([0, 0, 0], [0, 1, 2])


class GateAndQueueTest(unittest.TestCase):
    def test_gate_waits_a_bounded_time_and_never_frees_memory(self):
        frees = iter([1000, 1500, 9000])
        now = [0.0]
        gate = core.VramGate(lambda: next(frees), 8192, max_wait_s=5, poll_s=1, sleep=lambda s: now.__setitem__(0, now[0] + s), clock=lambda: now[0])
        self.assertEqual(gate.wait(), 9000)
        self.assertEqual(now[0], 2.0)
        now[0] = 0.0
        gate = core.VramGate(lambda: 1750, 8192, max_wait_s=3, poll_s=1, sleep=lambda s: now.__setitem__(0, now[0] + s), clock=lambda: now[0])
        with self.assertRaises(core.ServiceError) as ctx:
            gate.wait()
        self.assertEqual((ctx.exception.error_type, ctx.exception.status), ('insufficient_vram', 503))
        self.assertEqual(now[0], 3.0)
        with self.assertRaises(core.ServiceError) as ctx:
            core.VramGate(lambda: None, 1, 0).wait()
        self.assertEqual(ctx.exception.error_type, 'gpu_unavailable')

    def test_queue_runs_one_at_a_time_and_refuses_beyond_the_bound(self):
        q = core.JobQueue(max_pending=1)
        running, peak, gate = [0], [0], threading.Event()

        def job():
            running[0] += 1
            peak[0] = max(peak[0], running[0])
            gate.wait(2)
            running[0] -= 1
            return 'ok'

        results = []
        threads = [threading.Thread(target=lambda: results.append(q.run(job))) for _ in range(2)]
        for t in threads:
            t.start()
        time.sleep(0.1)
        with self.assertRaises(core.ServiceError) as ctx:
            q.run(job)
        self.assertEqual(ctx.exception.error_type, 'gpu_busy')
        gate.set()
        for t in threads:
            t.join()
        self.assertEqual((results, peak[0]), (['ok', 'ok'], 1))


class ServerTest(unittest.TestCase):
    def test_success_auth_and_health(self):
        srv = Running(FakeBackend())
        try:
            self.assertEqual(srv.post(body(), key=None)[0], 401)
            self.assertEqual(srv.post(body(), key='wrong')[0], 401)
            status, out = srv.post(body())
            self.assertEqual(status, 200)
            self.assertTrue(out['levelled'])
            self.assertEqual(out['tilt_axis'], [-1.0, 0.0, 0.0])
            self.assertEqual(out['vram']['free_mb_at_start'], 12000)
            pts = struct.unpack(f"<{out['points'] * 3}f", base64.b64decode(out['points_b64']))
            self.assertEqual(len(pts), 64 * 3)
            status, h = srv.get('/health')
            self.assertEqual(status, 200)
            self.assertEqual(h['counters']['completed'], 1)
            self.assertEqual(h['counters']['unauthorized'], 2)
            self.assertEqual(h['model']['revision'], core.MODEL_REVISION)
            self.assertNotIn(KEY, json.dumps(h))
        finally:
            srv.close()

    def test_short_vram_is_refused_without_eviction(self):
        backend = FakeBackend(free=1750)  # Ollama (qwen3:14b) loaded: ~1.75 GB free in LOCAL_GPU.md
        srv = Running(backend)
        try:
            status, out = srv.post(body())
            self.assertEqual((status, out['error_type']), (503, 'insufficient_vram'))
            self.assertEqual((backend.calls, backend.evictions), (0, 0))
        finally:
            srv.close()

    def test_oom_is_gpu_busy_and_internal_errors_leak_nothing(self):
        srv = Running(FakeBackend(fail='oom'))
        try:
            status, out = srv.post(body())
            self.assertEqual((status, out['error_type']), (503, 'gpu_busy'))
        finally:
            srv.close()
        srv = Running(FakeBackend(fail='boom'))
        try:
            status, out = srv.post(body())
            self.assertEqual((status, out), (500, {'error_type': 'internal', 'detail': 'internal error'}))
        finally:
            srv.close()

    def test_a_bad_image_is_refused_before_the_vram_gate(self):
        backend = FakeBackend()
        srv = Running(backend)
        try:
            status, out = srv.post(body(image_b64=base64.b64encode(b'BAD').decode()))
            self.assertEqual((status, out['error_type']), (422, 'invalid_input'))
            self.assertEqual((getattr(backend, 'gate_checks', 0), backend.calls), (0, 0))
        finally:
            srv.close()

    def test_oom_class_is_shared_when_the_server_runs_as_main(self):
        # `python -m sf3d_service.server` makes server.py `__main__`: the class must live in core, and backend.py must not import server.
        self.assertIs(server.OutOfMemory, core.OutOfMemory)
        src = open(os.path.join(os.path.dirname(HERE), 'sf3d_service', 'backend.py')).read()
        self.assertNotIn('from .server', src)
        self.assertNotIn('import server', src)

    def test_bad_input_and_unknown_paths(self):
        srv = Running(FakeBackend())
        try:
            self.assertEqual(srv.post(None, raw=b'not json')[0], 422)
            self.assertEqual(srv.post(body(points=1))[1]['error_type'], 'invalid_input')
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                srv.get('/v1/other')
            ctx.exception.close()
            self.assertEqual(ctx.exception.code, 404)
        finally:
            srv.close()

    def test_a_full_queue_answers_busy_at_once(self):
        backend = FakeBackend(delay=0.5)
        srv = Running(backend, SF3D_MAX_PENDING=0)
        try:
            results = []
            t = threading.Thread(target=lambda: results.append(srv.post(body())))
            t.start()
            time.sleep(0.15)
            status, out = srv.post(body())
            self.assertEqual((status, out['error_type']), (503, 'gpu_busy'))
            t.join()
            self.assertEqual(results[0][0], 200)
            self.assertEqual(backend.calls, 1)
        finally:
            srv.close()


class NoSecretsInTheImageTest(unittest.TestCase):
    def test_dockerfile_and_compose_carry_no_token_or_weights(self):
        root = os.path.dirname(HERE)
        # Instructions only (comments may name the token to say where it is NOT).
        docker = '\n'.join(l for l in open(os.path.join(root, 'Dockerfile')).read().splitlines() if not l.lstrip().startswith('#'))
        self.assertNotIn('HF_TOKEN', docker)
        self.assertNotIn('snapshot_download', docker)
        self.assertNotIn('model.safetensors', docker)
        self.assertIn('HF_HUB_OFFLINE=1', docker)
        compose = open(os.path.join(root, 'compose.staging.yml')).read()
        self.assertNotIn('ports:', compose)
        self.assertNotIn('keyif-prod', compose.replace('never keyif-prod', ''))
        self.assertIn(':/models/hf:ro', compose)
        self.assertIn('HF_TOKEN: ${HF_TOKEN:-}', compose)  # the one-shot fetch only, from the environment
        self.assertEqual(compose.count('      HF_TOKEN:'), 1)  # only the fetch service gets it


if __name__ == '__main__':
    unittest.main(verbosity=1)
