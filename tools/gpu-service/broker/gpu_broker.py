#!/usr/bin/env python3
"""GPU lease broker (prototype): one 12 GB GPU shared by Ollama (Company OS), Blender and the local 3D service.

Runs on the HOST (not in a container) as the account that may use Docker, standard library only:

    python3 tools/gpu-service/broker/gpu_broker.py --socket /srv/agentic-os/data/gpu-models/run/broker.sock

Clients connect to the Unix socket (the directory is bind-mounted into the GPU service; nothing else of the host is) and
send one JSON line per request. A lease belongs to its connection: it ends when the client sends `release` or the
connection closes (a crashed job cannot keep the GPU). The broker is the only party that unloads Ollama, and it can only
run two fixed commands: `ollama ps` and `ollama stop <model>` in the Ollama container, model names checked by a regex.

    -> {"op": "acquire", "client": "gpu3d", "priority": "production|staging|batch", "need_mb": 9000, "max_wait_s": 60}
    <- {"ok": true, "lease": "…", "free_mb": 11800, "unloaded": ["qwen3:14b"], "waited_s": 0.0}
    <- {"ok": false, "error": "queue_timeout" | "insufficient_vram" | "bad_request", ...}
    -> {"op": "release"}                      <- {"ok": true}
    -> {"op": "status"}                       <- {"ok": true, "holder": …, "queue": […], "free_mb": …}

Scheduling: one exclusive lease at a time; waiters are served by priority (production < staging < batch), then arrival.
A waiter whose max_wait_s passes gets `queue_timeout` (production callers should then fall back to fal or the CPU path
rather than wait). Blender renders do not take a lease: they are short and use the GPU only when enough is free (see
apps/worker/src/blender/gpu.ts); `need_mb` of a 3D job leaves headroom for one Blender render.
"""
from __future__ import annotations

import argparse
import itertools
import json
import os
import re
import socket
import subprocess
import threading
import time

PRIORITY = {'production': 0, 'staging': 1, 'batch': 2}
MAX_WAIT_CAP = {'production': 30.0, 'staging': 600.0, 'batch': 3600.0}
MODEL_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$')
OLLAMA_CONTAINER = os.environ.get('GPU_BROKER_OLLAMA_CONTAINER', 'company-os-ollama-1')
MAX_HOLD_S = float(os.environ.get('GPU_BROKER_MAX_HOLD_S', '1800'))


def log(msg: str) -> None:
    print(time.strftime('%H:%M:%S'), msg, flush=True)


def free_mb() -> int:
    out = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits'],
                         capture_output=True, text=True, timeout=10, check=True).stdout
    return int(out.split()[0])


def ollama_loaded() -> list[str]:
    r = subprocess.run(['docker', 'exec', OLLAMA_CONTAINER, 'ollama', 'ps'], capture_output=True, text=True, timeout=20)
    if r.returncode:
        return []
    names = [line.split()[0] for line in r.stdout.splitlines()[1:] if line.strip()]
    return [n for n in names if MODEL_NAME.match(n)]


def ollama_stop(name: str) -> bool:
    if not MODEL_NAME.match(name):
        return False
    r = subprocess.run(['docker', 'exec', OLLAMA_CONTAINER, 'ollama', 'stop', name], capture_output=True, text=True, timeout=60)
    return r.returncode == 0


class Broker:
    def __init__(self):
        self.cv = threading.Condition()
        self.holder: dict | None = None
        self.waiting: list[dict] = []
        self.seq = itertools.count()
        self.stats = {'granted': 0, 'queue_timeout': 0, 'insufficient_vram': 0, 'ollama_unloads': 0, 'expired': 0}

    def _head(self) -> dict | None:
        return min(self.waiting, key=lambda w: (PRIORITY[w['priority']], w['seq'])) if self.waiting else None

    def acquire(self, req: dict) -> dict:
        prio = req.get('priority', 'batch')
        need = req.get('need_mb')
        if prio not in PRIORITY or not isinstance(need, int) or not 0 < need <= 24000:
            return {'ok': False, 'error': 'bad_request'}
        max_wait = min(float(req.get('max_wait_s', MAX_WAIT_CAP[prio])), MAX_WAIT_CAP[prio])
        me = {'seq': next(self.seq), 'priority': prio, 'client': str(req.get('client', '?'))[:40], 'need_mb': need, 't0': time.monotonic()}
        deadline = me['t0'] + max_wait
        with self.cv:
            self.waiting.append(me)
            while True:
                self._expire_locked()
                if self.holder is None and self._head() is me:
                    break
                left = deadline - time.monotonic()
                if left <= 0:
                    self.waiting.remove(me)
                    self.stats['queue_timeout'] += 1
                    self.cv.notify_all()
                    return {'ok': False, 'error': 'queue_timeout', 'waited_s': round(max_wait, 1)}
                self.cv.wait(timeout=min(left, 1.0))
            self.waiting.remove(me)
            me['lease'] = os.urandom(8).hex()
            me['granted'] = time.monotonic()
            self.holder = me
        # Outside the lock: make room, then check (the lease is held, so no other job starts meanwhile).
        unloaded = []
        try:
            free = free_mb()
            if free < need:
                for name in ollama_loaded():
                    if ollama_stop(name):
                        unloaded.append(name)
                        self.stats['ollama_unloads'] += 1
                for _ in range(40):
                    free = free_mb()
                    if free >= need:
                        break
                    time.sleep(0.5)
        except Exception as error:  # no nvidia-smi / docker: refuse rather than guess
            self.release(me['lease'])
            return {'ok': False, 'error': 'gpu_unavailable', 'detail': type(error).__name__}
        if free < need:
            self.release(me['lease'])
            self.stats['insufficient_vram'] += 1
            return {'ok': False, 'error': 'insufficient_vram', 'free_mb': free, 'need_mb': need, 'unloaded': unloaded}
        self.stats['granted'] += 1
        log(f"lease {me['lease']} -> {me['client']} ({prio}, need {need} MiB, free {free} MiB, unloaded {unloaded})")
        return {'ok': True, 'lease': me['lease'], 'free_mb': free, 'unloaded': unloaded,
                'waited_s': round(me['granted'] - me['t0'], 2), 'max_hold_s': MAX_HOLD_S}

    def _expire_locked(self) -> None:
        if self.holder and time.monotonic() - self.holder['granted'] > MAX_HOLD_S:
            log(f"lease {self.holder['lease']} expired after {MAX_HOLD_S:.0f} s")
            self.stats['expired'] += 1
            self.holder = None

    def release(self, lease: str | None) -> None:
        with self.cv:
            if self.holder and lease and self.holder.get('lease') == lease:
                log(f"lease {lease} released after {time.monotonic() - self.holder['granted']:.1f} s")
                self.holder = None
            self.cv.notify_all()

    def status(self) -> dict:
        with self.cv:
            self._expire_locked()
            h = self.holder and {k: self.holder[k] for k in ('client', 'priority', 'need_mb', 'lease')}
            q = [{k: w[k] for k in ('client', 'priority', 'need_mb')} for w in sorted(self.waiting, key=lambda w: (PRIORITY[w['priority']], w['seq']))]
        try:
            free = free_mb()
        except Exception:
            free = None
        return {'ok': True, 'holder': h, 'queue': q, 'free_mb': free, 'stats': dict(self.stats)}


def serve_client(broker: Broker, conn: socket.socket) -> None:
    lease = None
    f = conn.makefile('rwb')
    try:
        for raw in f:
            if len(raw) > 4096:
                break
            try:
                req = json.loads(raw)
            except ValueError:
                break
            op = req.get('op')
            if op == 'acquire' and lease is None:
                res = broker.acquire(req)
                lease = res.get('lease')
            elif op == 'release':
                broker.release(lease)
                lease, res = None, {'ok': True}
            elif op == 'status':
                res = broker.status()
            else:
                res = {'ok': False, 'error': 'bad_request'}
            f.write((json.dumps(res) + '\n').encode())
            f.flush()
    except (OSError, ValueError):
        pass
    finally:
        broker.release(lease)  # a closed connection ends its lease
        try:
            conn.close()
        except OSError:
            pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--socket', required=True)
    args = ap.parse_args()
    d = os.path.dirname(args.socket)
    os.makedirs(d, mode=0o770, exist_ok=True)
    if os.path.exists(args.socket):
        os.unlink(args.socket)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old = os.umask(0o117)
    srv.bind(args.socket)
    os.umask(old)
    srv.listen(16)
    broker = Broker()
    log(f'gpu broker on {args.socket}, ollama container {OLLAMA_CONTAINER}')
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=serve_client, args=(broker, conn), daemon=True).start()


if __name__ == '__main__':
    raise SystemExit(main())
