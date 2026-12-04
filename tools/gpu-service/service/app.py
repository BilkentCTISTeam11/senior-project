"""Local GPU inference service (prototype, staging only).

Speaks the fal queue contract the Renoda generation tool uses (tools/m9-match/m9_match/gen/fal.py on the M9 branch), so a
caller switches by base URL:

  POST {base}/fal-ai/sam-3/3d-objects                 -> {request_id, status_url, response_url, cancel_url}
  GET  {base}/fal-ai/sam-3/requests/{id}/status       -> {status: IN_QUEUE|IN_PROGRESS|COMPLETED, queue_position, metrics, error?}
  GET  {base}/fal-ai/sam-3/requests/{id}              -> fal result: {model_glb{url,content_type,file_name,file_size}, metadata[], ...}
  PUT  {base}/fal-ai/sam-3/requests/{id}/cancel       -> 200 removed from queue | 400 already running/done
  POST {base}/storage/upload/initiate?storage_type=…  -> {file_url, upload_url}   (fal storage flow; PUT the bytes to upload_url)
  GET  {base}/files/{id}/{name}                       -> stored inputs/outputs

plus one non-fal job that exists to measure the GPU path end to end:

  POST {base}/local/sam2.1/box-mask  {image_url, box_prompts:[{x_min,y_min,x_max,y_max}]}  -> result {mask{url…}, score}

Every job takes an exclusive lease from the host's GPU broker first (which unloads Ollama when VRAM is short), then
checks free VRAM itself and refuses to start below what the model needs (error_type `insufficient_vram`), loads the
model, runs, frees the model and releases the lease: VRAM goes back to Ollama after every job.
"""
from __future__ import annotations

import base64
import io
import json
import os
import socket
import threading
import time
import traceback
import urllib.request
import uuid
from collections import OrderedDict
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse

BASE = os.environ.get('GPU_SERVICE_PUBLIC_URL', 'http://gpu3d:8000').rstrip('/')
KEY = os.environ.get('GPU_SERVICE_KEY', '')
BROKER = os.environ.get('GPU_BROKER_SOCKET', '/run/gpu-broker/broker.sock')
PRIORITY = os.environ.get('GPU_SERVICE_PRIORITY', 'staging')
FILES = Path(os.environ.get('GPU_SERVICE_FILES', '/tmp/gpu-service-files'))
SAM3D_CHECKPOINTS = Path(os.environ.get('SAM3D_CHECKPOINTS', '/models/sam-3d-objects/checkpoints/hf'))
# Official requirement of SAM 3D Objects (doc/setup.md: "A NVIDIA GPU with at least 32 Gb of VRAM").
SAM3D_NEED_MB = int(os.environ.get('SAM3D_NEED_MB', '32768'))
SAM2_REPO = os.environ.get('SAM2_REPO', 'facebook/sam2.1-hiera-small')
SAM2_REVISION = os.environ.get('SAM2_REVISION', 'ee5bba1d82bb8749febdf90f45e84b687142ba03')
# Measured peak 0.66-0.69 GB (torch reserved): 1024 fits next to a loaded qwen3:14b (~1.75 GB free), so no Ollama eviction.
SAM2_NEED_MB = int(os.environ.get('SAM2_NEED_MB', '1024'))
MAX_INPUT = 32 * 1024 * 1024
FETCH_HOSTS = {h for h in os.environ.get('GPU_SERVICE_FETCH_HOSTS', 'assets.renoda.app,amazon-berkeley-objects.s3.amazonaws.com,open-images-dataset.s3.amazonaws.com').split(',') if h}
# The parameters fal accepts for this endpoint in Renoda's ledger whitelist (m9_match/gen/ledger.py).
SAM3D_PARAMS = {'image_url', 'box_prompts', 'mask_urls', 'export_textured_glb', 'seed'}

FILES.mkdir(parents=True, exist_ok=True)
app = FastAPI(title='renoda-gpu-service', docs_url=None, redoc_url=None, openapi_url=None)
jobs: 'OrderedDict[str, dict]' = OrderedDict()
queue: list[str] = []
lock = threading.Condition()
counters = {'jobs': 0, 'completed': 0, 'failed': 0, 'insufficient_vram': 0, 'gpu_oom_retryable': 0, 'lease_timeout': 0}


class JobError(Exception):
    def __init__(self, error_type: str, message: str):
        super().__init__(message)
        self.error_type = error_type


def check_key(request: Request) -> None:
    if KEY and request.headers.get('authorization', '') != f'Key {KEY}':
        raise HTTPException(401, 'unauthorized')


# --- storage (fal-compatible) -------------------------------------------------------------------------------------
def store(data: bytes, name: str, content_type: str) -> dict:
    fid = uuid.uuid4().hex
    safe = ''.join(c for c in name if c.isalnum() or c in '._-')[:80] or 'file.bin'
    d = FILES / fid
    d.mkdir()
    (d / safe).write_bytes(data)
    (d / '.type').write_text(content_type)
    return {'url': f'{BASE}/files/{fid}/{safe}', 'content_type': content_type, 'file_name': safe, 'file_size': len(data)}


@app.post('/storage/upload/initiate')
async def upload_initiate(request: Request):
    check_key(request)
    body = await request.json()
    fid = uuid.uuid4().hex
    name = ''.join(c for c in str(body.get('file_name', 'upload.bin')) if c.isalnum() or c in '._-')[:80] or 'upload.bin'
    (FILES / fid).mkdir()
    (FILES / fid / '.type').write_text(str(body.get('content_type', 'application/octet-stream'))[:100])
    (FILES / fid / '.name').write_text(name)
    return {'file_url': f'{BASE}/files/{fid}/{name}', 'upload_url': f'{BASE}/storage/upload/{fid}'}


@app.put('/storage/upload/{fid}')
async def upload_put(fid: str, request: Request):
    d = FILES / fid
    if not fid.isalnum() or not (d / '.name').is_file() or any(p.name[0] != '.' for p in d.iterdir()):
        raise HTTPException(404)
    data = await request.body()
    if len(data) > MAX_INPUT:
        raise HTTPException(413)
    (d / (d / '.name').read_text()).write_bytes(data)
    return Response(status_code=200)


@app.get('/files/{fid}/{name}')
def get_file(fid: str, name: str):
    p = FILES / fid / name
    if not fid.isalnum() or name.startswith('.') or '/' in name or not p.is_file():
        raise HTTPException(404)
    return FileResponse(p, media_type=(FILES / fid / '.type').read_text())


def fetch(url: str) -> bytes:
    """image_url / mask_urls: our own /files, a data: URI, or https from an allow-listed public host (the catalogue CDN)."""
    if url.startswith('data:'):
        return base64.b64decode(url.split(',', 1)[1])
    parts = urlsplit(url)
    if url.startswith(BASE + '/files/'):
        fid, name = parts.path.split('/')[2:4]
        p = FILES / fid / name
        if not fid.isalnum() or name.startswith('.') or not p.is_file():
            raise JobError('invalid_input', 'stored file not found')
        return p.read_bytes()
    if parts.scheme != 'https' or parts.hostname not in FETCH_HOSTS:
        raise JobError('invalid_input', f'image host not allowed: {parts.hostname}')
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'renoda-gpu-service'}), timeout=60) as r:
        data = r.read(MAX_INPUT + 1)
    if len(data) > MAX_INPUT:
        raise JobError('invalid_input', 'input larger than 32 MiB')
    return data


# --- GPU lease + VRAM guard -----------------------------------------------------------------------------------------
class Lease:
    """Exclusive GPU lease from the host broker; held for the life of the connection."""

    def __init__(self, need_mb: int, client: str):
        self.need_mb, self.client, self.sock, self.info = need_mb, client, None, {}

    def __enter__(self):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            s.connect(BROKER)
        except OSError as error:
            raise JobError('gpu_unavailable', f'GPU broker not reachable: {type(error).__name__}')
        s.sendall((json.dumps({'op': 'acquire', 'client': self.client, 'priority': PRIORITY, 'need_mb': self.need_mb}) + '\n').encode())
        self.info = json.loads(s.makefile('rb').readline() or b'{}')
        if not self.info.get('ok'):
            s.close()
            err = self.info.get('error', 'gpu_unavailable')
            if err == 'queue_timeout':
                counters['lease_timeout'] += 1
            raise JobError(err, f'GPU lease refused: {self.info}')
        self.sock = s
        return self

    def __exit__(self, *exc):
        try:
            self.sock.sendall(b'{"op": "release"}\n')
        except OSError:
            pass
        self.sock.close()


def require_free_vram(need_mb: int) -> int:
    import torch
    if not torch.cuda.is_available():
        raise JobError('gpu_unavailable', 'no CUDA device in this container')
    free, _total = torch.cuda.mem_get_info()
    free_mb = free // (1024 * 1024)
    if free_mb < need_mb:
        counters['insufficient_vram'] += 1
        raise JobError('insufficient_vram', f'{free_mb} MiB free, {need_mb} MiB needed; refusing to start')
    return free_mb


def peak_vram_mb() -> int:
    import torch
    return int(torch.cuda.max_memory_reserved() // (1024 * 1024))


# --- backends -------------------------------------------------------------------------------------------------------
def run_sam2_box_mask(payload: dict) -> dict:
    import numpy as np
    import torch
    from PIL import Image
    from sam2.sam2_image_predictor import SAM2ImagePredictor

    image = Image.open(io.BytesIO(fetch(payload['image_url']))).convert('RGB')
    boxes = payload.get('box_prompts') or [{'x_min': 0, 'y_min': 0, 'x_max': image.width, 'y_max': image.height}]
    b = boxes[0]
    box = np.array([b['x_min'], b['y_min'], b['x_max'], b['y_max']], dtype=np.float32)
    timings = {}
    t0 = time.perf_counter()
    from huggingface_hub import hf_hub_download
    from sam2.build_sam import build_sam2
    ckpt = hf_hub_download(SAM2_REPO, 'sam2.1_hiera_small.pt', revision=SAM2_REVISION)  # pinned, offline cache
    predictor = SAM2ImagePredictor(build_sam2('configs/sam2.1/sam2.1_hiera_s.yaml', ckpt_path=ckpt, device='cuda'))
    torch.cuda.synchronize()
    timings['load_s'] = round(time.perf_counter() - t0, 3)
    try:
        t1 = time.perf_counter()
        with torch.inference_mode(), torch.autocast('cuda', dtype=torch.bfloat16):
            predictor.set_image(np.asarray(image))
            masks, scores, _ = predictor.predict(box=box[None, :], multimask_output=False)
        torch.cuda.synchronize()
        timings['infer_s'] = round(time.perf_counter() - t1, 3)
    finally:
        del predictor
    mask = (masks[0] > 0).astype('uint8') * 255
    buf = io.BytesIO()
    Image.fromarray(mask).save(buf, 'PNG')
    return {'mask': store(buf.getvalue(), 'mask.png', 'image/png'), 'score': float(scores[0]),
            'image_size': [image.width, image.height], 'timings': timings}


def total_vram_mb() -> int:
    import torch
    return torch.cuda.mem_get_info()[1] // (1024 * 1024) if torch.cuda.is_available() else 0


def preflight_sam3d() -> None:
    """Before any lease (so Ollama is never unloaded for a job that cannot run)."""
    if not (SAM3D_CHECKPOINTS / 'pipeline.yaml').is_file():
        raise JobError('model_unavailable',
                       'SAM 3D Objects checkpoints are not installed: facebook/sam-3d-objects is gated (manual approval on '
                       'Hugging Face, SAM License) and Meta states >=32 GB VRAM.')
    if total_vram_mb() < SAM3D_NEED_MB:
        raise JobError('insufficient_vram', f'SAM 3D Objects needs {SAM3D_NEED_MB} MiB; this GPU has {total_vram_mb()} MiB in total')


def run_sam3d_objects(payload: dict) -> dict:
    """Meta SAM 3D Objects (image + mask/box -> textured GLB + splat). Wired only once the checkpoint and a large enough GPU exist."""
    raise JobError('not_implemented', 'SAM 3D Objects inference is not wired in this prototype')


def preflight_sam2() -> None:
    from huggingface_hub import hf_hub_download
    try:
        hf_hub_download(SAM2_REPO, 'sam2.1_hiera_small.pt', revision=SAM2_REVISION)
    except Exception as error:
        raise JobError('model_unavailable', f'SAM 2.1 weights not in the cache: {type(error).__name__}')


ENDPOINTS = {
    'fal-ai/sam-3/3d-objects': (run_sam3d_objects, lambda: SAM3D_NEED_MB, preflight_sam3d),
    'local/sam2.1/box-mask': (run_sam2_box_mask, lambda: SAM2_NEED_MB, preflight_sam2),
}


def validate(endpoint: str, payload: dict) -> None:
    if not isinstance(payload.get('image_url'), str):
        raise HTTPException(422, 'image_url is required')
    if endpoint == 'fal-ai/sam-3/3d-objects':
        extra = set(payload) - SAM3D_PARAMS
        if extra:
            raise HTTPException(422, f'parameters not supported: {sorted(extra)}')
        if ('box_prompts' in payload) == ('mask_urls' in payload):
            raise HTTPException(422, 'exactly one of box_prompts, mask_urls')


# --- queue ----------------------------------------------------------------------------------------------------------
def app_id(endpoint: str) -> str:
    return '/'.join(endpoint.split('/')[:2])


def worker_loop() -> None:
    while True:
        with lock:
            while not queue:
                lock.wait()
            rid = queue.pop(0)
            job = jobs[rid]
            job['status'] = 'IN_PROGRESS'
            job['t_start'] = time.time()
        fn, need, preflight = ENDPOINTS[job['endpoint']]
        try:
            preflight()
            with Lease(need(), 'gpu3d:' + job['endpoint']) as lease:
                import torch
                torch.cuda.reset_peak_memory_stats()
                job['lease'] = {k: lease.info.get(k) for k in ('waited_s', 'free_mb', 'unloaded')}
                job['free_mb_at_start'] = require_free_vram(need())
                try:
                    job['result'] = fn(job['payload'])
                except torch.cuda.OutOfMemoryError:
                    counters['gpu_oom_retryable'] += 1
                    raise JobError('gpu_busy', 'CUDA out of memory (another process took VRAM during the job); retry')
                finally:
                    job['vram_peak_mb'] = peak_vram_mb()
                    torch.cuda.empty_cache()
            counters['completed'] += 1
        except JobError as error:
            job['error'], job['error_type'] = str(error), error.error_type
            counters['failed'] += 1
        except Exception as error:  # report, never crash the worker
            job['error'], job['error_type'] = f'{type(error).__name__}: {error}', 'internal'
            job['trace'] = traceback.format_exc()[-2000:]
            counters['failed'] += 1
        with lock:
            job['t_done'] = time.time()
            job['status'] = 'COMPLETED'


threading.Thread(target=worker_loop, daemon=True).start()


def submit(endpoint: str, payload: dict) -> dict:
    validate(endpoint, payload)
    rid = str(uuid.uuid4())
    base = f'{BASE}/{app_id(endpoint)}/requests/{rid}'
    with lock:
        jobs[rid] = {'endpoint': endpoint, 'payload': payload, 'status': 'IN_QUEUE', 't_submit': time.time()}
        while len(jobs) > 500:
            jobs.popitem(last=False)
        queue.append(rid)
        counters['jobs'] += 1
        lock.notify()
    return {'request_id': rid, 'status_url': base + '/status', 'response_url': base, 'cancel_url': base + '/cancel'}


def job_or_404(rid: str) -> dict:
    job = jobs.get(rid)
    if not job:
        raise HTTPException(404, 'request not found')
    return job


@app.get('/health')
def health():
    return {'ok': True, 'queue': len(queue), 'counters': counters}


@app.get('/{owner}/{name}/requests/{rid}/status')
def status(owner: str, name: str, rid: str, request: Request):
    check_key(request)
    job = job_or_404(rid)
    out = {'status': job['status'], 'request_id': rid}
    if job['status'] == 'IN_QUEUE':
        out['queue_position'] = queue.index(rid) if rid in queue else 0
    if job['status'] == 'COMPLETED':
        out['metrics'] = {'inference_time': round(job['t_done'] - job.get('t_start', job['t_done']), 3)}
        if job.get('error'):
            out['error'], out['error_type'] = job['error'], job['error_type']
    return out


@app.get('/{owner}/{name}/requests/{rid}')
def result(owner: str, name: str, rid: str, request: Request):
    check_key(request)
    job = job_or_404(rid)
    if job['status'] != 'COMPLETED':
        return JSONResponse({'detail': 'Request is still in progress'}, status_code=400)
    if job.get('error'):
        return JSONResponse({'detail': job['error'], 'error_type': job['error_type']}, status_code=422 if job['error_type'] in ('invalid_input',) else 503)
    res = dict(job['result'])
    res['_local'] = {'vram_peak_mb': job.get('vram_peak_mb'), 'free_mb_at_start': job.get('free_mb_at_start'), 'lease': job.get('lease'),
                     'queue_wait_s': round(job['t_start'] - job['t_submit'], 3), 'run_s': round(job['t_done'] - job['t_start'], 3)}
    return res


@app.put('/{owner}/{name}/requests/{rid}/cancel')
def cancel(owner: str, name: str, rid: str, request: Request):
    check_key(request)
    job = job_or_404(rid)
    with lock:
        if job['status'] == 'IN_QUEUE' and rid in queue:
            queue.remove(rid)
            job.update(status='COMPLETED', error='cancelled', error_type='cancelled', t_done=time.time())
            return {'status': 'CANCELLATION_REQUESTED'}
    return JSONResponse({'status': 'ALREADY_COMPLETED' if job['status'] == 'COMPLETED' else 'IN_PROGRESS'}, status_code=400)


@app.post('/{owner}/{name}/{path:path}')
async def submit_route(owner: str, name: str, path: str, request: Request):
    check_key(request)
    endpoint = f'{owner}/{name}/{path}'.rstrip('/')
    if endpoint not in ENDPOINTS:
        raise HTTPException(404, f'unknown endpoint {endpoint}')
    return submit(endpoint, await request.json())
