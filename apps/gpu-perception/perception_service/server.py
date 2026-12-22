"""OC-30 step 6: the product-mask service's HTTP layer (standard library only; the model backend is injected).

  GET  /health   -> {ok, model, queue, counters}; ok is false when the model cannot be loaded      (no key; no secrets in it)
  POST /v1/mask  -> one photo and the product's box in, its mask, crop box, outline, numbers and flags out
                    (Authorization: Key <PERCEPTION_SERVICE_KEY>)

Errors are JSON {error_type, detail}: 401 unauthorized | 413 too_large | 422 invalid_input, empty_mask |
503 insufficient_vram, busy, expired, model_unavailable | 500 internal. The caller goes on without a mask; it does not retry in a loop.
"""
from __future__ import annotations

import json
import logging
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Protocol

from . import core

log = logging.getLogger('gpu-perception')
MAX_BODY = (core.MAX_IMAGE_BYTES * 4) // 3 + 4096


class Backend(Protocol):
    def free_vram_mb(self) -> 'int | None': ...

    def prepare(self, req: core.Request) -> None:
        """Decodes the image and checks the box (422), and loads the model into CPU memory (503), before the VRAM gate."""

    def mask(self, req: core.Request, device: str) -> dict: ...

    def status(self) -> dict: ...


def make_handler(cfg: core.Config, backend: Backend, queue: core.JobQueue, counters: core.Counters):
    gate = core.VramGate(backend.free_vram_mb, cfg.required_free_mb, cfg.max_wait_s, cfg.poll_s)

    def job(req: core.Request) -> dict:
        t0 = time.perf_counter()
        if req.deadline is not None and time.monotonic() >= req.deadline:
            raise core.busy('expired', 'the caller no longer waits')
        backend.prepare(req)
        device = 'cuda' if gate.wait() else 'cpu'
        if device == 'cpu' and not cfg.cpu_fallback:
            raise core.busy('insufficient_vram', 'not enough free GPU memory and the CPU fallback is off')
        try:
            out = backend.mask(req, device)
        except core.OutOfMemory:
            counters.inc('gpu_oom')
            if not cfg.cpu_fallback:
                raise core.busy('insufficient_vram', 'the job failed on the GPU') from None
            device = 'cpu'
            out = backend.mask(req, device)
        if device == 'cpu':
            counters.inc('cpu')
        return {**out, 'device': device, 'timings': {**out.get('timings', {}), 'job_s': round(time.perf_counter() - t0, 3)}}

    class Handler(BaseHTTPRequestHandler):
        server_version = 'renoda-gpu-perception'
        sys_version = ''
        timeout = 60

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
            model = backend.status()
            self._send(200, {'ok': model.get('usable') is not False, 'model': model, 'queue': {'waiting': queue.waiting, 'max_pending': cfg.max_pending}, 'counters': counters.snapshot()})

        def do_POST(self):
            if self.path.split('?')[0] != '/v1/mask':
                return self._send(404, {'error_type': 'not_found', 'detail': 'not found'})
            if not core.check_key(self.headers.get('Authorization'), cfg.key):
                self.close_connection = True
                return self._error(core.ServiceError('unauthorized', 'unauthorized', 401))
            counters.inc('requests')
            try:
                length = int(self.headers.get('Content-Length') or '0')
            except ValueError:
                length = -1
            if length <= 0 or length > MAX_BODY:
                self.close_connection = True
                return self._error(core.ServiceError('too_large', 'body too large', 413) if length > MAX_BODY else core.invalid('body missing'))
            try:
                try:
                    payload = json.loads(self.rfile.read(length))
                except ValueError:
                    raise core.invalid('body is not JSON') from None
                req = core.parse_request(payload)
                out = queue.run(lambda: job(req))
            except core.ServiceError as err:
                return self._error(err)
            except Exception as err:  # never a trace or an input in the answer
                log.error('mask job failed: %s', type(err).__name__)
                return self._error(core.ServiceError('internal', 'internal error', 500))
            counters.inc('completed')
            self._send(200, out)

    return Handler


def serve(cfg: core.Config, backend: Backend, host: str = '0.0.0.0') -> ThreadingHTTPServer:
    httpd = ThreadingHTTPServer((host, cfg.port), make_handler(cfg, backend, core.JobQueue(cfg.max_pending), core.Counters()))
    httpd.daemon_threads = True
    return httpd


def main() -> int:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format='%(asctime)s %(levelname)s %(message)s')
    cfg = core.load_config()
    from .backend import Sam2Backend  # torch, numpy and sam2 are imported here only
    httpd = serve(cfg, Sam2Backend(cfg))
    log.info('gpu-perception listening on :%d (needs %d MiB free for a GPU job; CPU fallback %s)', cfg.port, cfg.required_free_mb, 'on' if cfg.cpu_fallback else 'off')
    httpd.serve_forever()
    return 0


if __name__ == '__main__':
    sys.exit(main())
