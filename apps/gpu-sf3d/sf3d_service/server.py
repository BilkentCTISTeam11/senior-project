"""RS-05 (PR-4): the SF3D preview service's HTTP layer (standard library only; the model backend is injected).

  GET  /health    -> {ok, model: {repo, revision, loaded, on_gpu}, queue, counters}        (no key needed; no secrets in it)
  POST /v1/sf3d   -> one GEN crop + its mask (+ the ARKit camera pose) in, a geometry-only GLB + surface samples + dimensions out
                     (Authorization: Key <SF3D_SERVICE_KEY>)

Errors are JSON {error_type, detail} with a stable `error_type`:
  401 unauthorized | 413 too_large | 422 invalid_input | 503 insufficient_vram, gpu_busy, gpu_unavailable, model_unavailable | 500 internal.
A 503 means "not now": the worker keeps the box and does not retry in a loop.

Staging only (compose.staging.yml). Run: `python -m sf3d_service.server` (reads the environment; see core.load_config).
"""
from __future__ import annotations

import json
import logging
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Protocol

from . import core

log = logging.getLogger('gpu-sf3d')
MAX_BODY = core.MAX_IMAGE_BYTES * 2 + core.MAX_MASK_PIXELS * 2


class Backend(Protocol):
    def free_vram_mb(self) -> int | None: ...

    def prepare(self, req: core.Request) -> None:
        """Before the VRAM gate: load the model into CPU RAM (the ~77 s cold start) and decode/check the image (422 on a bad one),
        so the gate measures free VRAM right before the model moves to the GPU."""

    def reconstruct(self, req: core.Request) -> dict: ...

    def status(self) -> dict: ...


OutOfMemory = core.OutOfMemory
encode_points = core.encode_points


def make_handler(cfg: core.Config, backend: Backend, queue: core.JobQueue, counters: core.Counters):
    gate = core.VramGate(backend.free_vram_mb, cfg.required_free_mb, cfg.max_wait_s, cfg.poll_s)

    def job(req: core.Request) -> dict:
        backend.prepare(req)
        free = gate.wait()
        t0 = time.perf_counter()
        try:
            out = backend.reconstruct(req)
        except core.OutOfMemory:
            counters.inc('gpu_oom')
            raise core.busy('gpu_busy', 'CUDA ran out of memory during the job (VRAM was taken meanwhile); not retried')
        out.setdefault('timings', {})['job_s'] = round(time.perf_counter() - t0, 3)
        out['vram'] = {**out.get('vram', {}), 'free_mb_at_start': free}
        return out

    class Handler(BaseHTTPRequestHandler):
        server_version = 'renoda-gpu-sf3d'
        timeout = 60  # a client that stops sending its body does not hold a thread forever
        sys_version = ''

        def log_message(self, fmt, *args):  # no request lines with headers or bodies in the log
            log.debug('%s %s', self.command, self.path.split('?')[0])

        def _send(self, status: int, body: dict):
            data = json.dumps(body, separators=(',', ':')).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)

        def _error(self, err: core.ServiceError):
            counters.inc(err.error_type if err.error_type in core.Counters.KEYS else 'internal')
            self._send(err.status, {'error_type': err.error_type, 'detail': str(err)})

        def do_GET(self):
            if self.path.split('?')[0] != '/health':
                return self._send(404, {'error_type': 'not_found', 'detail': 'not found'})
            self._send(200, {'ok': True, 'model': backend.status(), 'queue': {'waiting': queue.waiting, 'max_pending': cfg.max_pending},
                             'vram': {'required_free_mb': cfg.required_free_mb}, 'counters': counters.snapshot()})

        def do_POST(self):
            if self.path.split('?')[0] != '/v1/sf3d':
                return self._send(404, {'error_type': 'not_found', 'detail': 'not found'})
            if not core.check_key(self.headers.get('Authorization'), cfg.key):
                return self._error(core.ServiceError('unauthorized', 'unauthorized', 401))
            counters.inc('requests')
            try:
                length = int(self.headers.get('Content-Length') or '0')
            except ValueError:
                length = -1
            if length <= 0 or length > MAX_BODY:
                self.close_connection = True
                return self._error(core.ServiceError('too_large' if length > MAX_BODY else 'invalid_input', 'body missing or too large', 413 if length > MAX_BODY else 422))
            try:
                payload = json.loads(self.rfile.read(length))
            except ValueError:
                return self._error(core.invalid('body is not JSON'))
            try:
                req = core.parse_request(payload)
                out = queue.run(lambda: job(req))
            except core.ServiceError as err:
                return self._error(err)
            except Exception as err:  # never leak a trace or an input to the caller
                log.error('sf3d job failed: %s', type(err).__name__)
                return self._error(core.ServiceError('internal', 'internal error', 500))
            counters.inc('completed')
            self._send(200, out)

    return Handler


def serve(cfg: core.Config, backend: Backend, host: str = '0.0.0.0') -> ThreadingHTTPServer:
    handler = make_handler(cfg, backend, core.JobQueue(cfg.max_pending), core.Counters())
    httpd = ThreadingHTTPServer((host, cfg.port), handler)
    httpd.daemon_threads = True
    return httpd


def main() -> int:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format='%(asctime)s %(levelname)s %(message)s')
    cfg = core.load_config()
    from .backend import Sf3dBackend  # torch, numpy and SF3D are imported here only
    backend = Sf3dBackend(cfg)
    httpd = serve(cfg, backend)
    log.info('gpu-sf3d listening on :%d (needs %d MiB free to start a job; never evicts)', cfg.port, cfg.required_free_mb)
    httpd.serve_forever()
    return 0


if __name__ == '__main__':
    sys.exit(main())
