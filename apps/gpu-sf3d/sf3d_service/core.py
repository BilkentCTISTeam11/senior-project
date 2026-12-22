"""RS-05 (PR-4): the parts of the SF3D service that need no GPU, no numpy and no model (standard library only).

Everything here is unit-tested in CI (`tests/test_service.py`, run by the worker's vitest suite with `python3 -I`):
  - configuration from the environment (the Hugging Face token is read by the weight fetch only and never stored here);
  - the request contract (`parse_request`) and its size limits;
  - the free-VRAM gate (`VramGate`): the service never evicts anybody. It waits a bounded time for enough free memory, then gives up;
  - the single-slot job queue (`JobQueue`): one GPU job at a time, a bounded number waiting, the rest refused as busy;
  - the gravity correction (`gravity_matrix`), exactly the bench's (Company OS docs/ROOMSCAN_BENCH.md, rsb.py `stage_sf3d_place`);
  - a minimal glTF 2.0 binary writer for the geometry-only mesh.
"""
from __future__ import annotations

import base64
import hmac
import json
import math
import os
import struct
import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional, Sequence

# Hugging Face model and the revision the bench ran (stabilityai/stable-fast-3d, gated, Stability AI Community License).
MODEL_REPO = 'stabilityai/stable-fast-3d'
MODEL_REVISION = 'f0c9a8ffd62cb1bbc8a7a53c9f87a0be1b6be778'
# Code: Stability-AI/stable-fast-3d at the bench's commit (Dockerfile).
CODE_COMMIT = 'ff21fc491b4dc5314bf6734c7c0dabd86b5f5bb2'

MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_MASK_PIXELS = 4096 * 4096
MAX_POINTS = 20000
MAX_IMAGE_PIXELS = 40_000_000
LOAD_RETRY_S = 300

# SF3D's constructor loads two sub-models from the Hugging Face hub by name (sf3d/models/tokenizers/image.py: Dinov2Model
# "facebook/dinov2-large"; ClipBasedHeadEstimator: open_clip "ViT-B-32"/"laion2b_s34b_b79k"). They resolve "main" from the cache, so
# fetch_weights downloads "main" and checks it is still the commit the bench ran.
SUB_MODELS = (
    ('facebook/dinov2-large', '47b73eefe95e8d44ec3623f8890bd894b6ea2d6c', ['config.json', 'model.safetensors']),  # Apache-2.0
    ('laion/CLIP-ViT-B-32-laion2B-s34B-b79K', '1a25a446712ba5ee05982a381eed697ef9b435cf', ['open_clip_pytorch_model.bin']),  # MIT
)


class ServiceError(Exception):
    """An error with a stable machine-readable type; `status` is the HTTP status the server answers with."""

    def __init__(self, error_type: str, message: str, status: int):
        super().__init__(message)
        self.error_type = error_type
        self.status = status


class OutOfMemory(Exception):
    """Raised by a backend when CUDA ran out of memory mid-job (another process took VRAM after the gate). Defined here, not in
    server.py: the service runs as `python -m sf3d_service.server`, so server.py is `__main__` and a class defined there would not
    be the one the backend raises."""


def encode_points(points) -> str:
    """float32 little-endian xyz, base64 (what the worker's client decodes)."""
    flat = [c for p in points for c in p]
    return base64.b64encode(struct.pack(f'<{len(flat)}f', *flat)).decode()


def busy(error_type: str, message: str) -> ServiceError:
    # 503 = try later; the caller keeps the box (it never retries in a loop).
    return ServiceError(error_type, message, 503)


def invalid(message: str) -> ServiceError:
    return ServiceError('invalid_input', message, 422)


def _int_env(env, key: str, default: int, lo: int, hi: int) -> int:
    raw = env.get(key)
    if raw in (None, ''):
        return default
    try:
        v = int(raw)
    except ValueError:
        raise ValueError(f'{key} must be an integer') from None
    if not lo <= v <= hi:
        raise ValueError(f'{key} must be within {lo}..{hi}')
    return v


@dataclass(frozen=True)
class Config:
    key: str
    # Bench peak 6.3 GB (torch reserved): 6656 MiB, plus room for one Blender Cycles job (BLENDER_GPU_MIN_FREE_MB=2048 needs ~1.5 GB).
    need_mb: int
    reserve_mb: int
    max_wait_s: int
    poll_s: float
    max_pending: int
    idle_unload_s: int
    model_dir: str
    port: int

    @property
    def required_free_mb(self) -> int:
        return self.need_mb + self.reserve_mb


def load_config(env=None) -> Config:
    env = os.environ if env is None else env
    key = env.get('SF3D_SERVICE_KEY', '')
    if len(key) < 24:
        raise ValueError('SF3D_SERVICE_KEY must be set (at least 24 characters): the service never runs unauthenticated')
    return Config(
        key=key,
        need_mb=_int_env(env, 'SF3D_NEED_MB', 6656, 1024, 65536),
        reserve_mb=_int_env(env, 'SF3D_RESERVE_MB', 1536, 0, 65536),
        max_wait_s=_int_env(env, 'SF3D_MAX_WAIT_S', 20, 0, 600),
        poll_s=1.0,
        max_pending=_int_env(env, 'SF3D_MAX_PENDING', 8, 0, 256),
        idle_unload_s=_int_env(env, 'SF3D_IDLE_UNLOAD_S', 30, 0, 3600),
        model_dir=env.get('SF3D_MODEL_DIR', ''),
        port=_int_env(env, 'SF3D_PORT', 8000, 1, 65535),
    )


def check_key(header: Optional[str], key: str) -> bool:
    expected = f'Key {key}'.encode()
    return hmac.compare_digest((header or '').encode(), expected)


# --- request -------------------------------------------------------------------------------------------------------------------
@dataclass
class Mask:
    width: int
    height: int
    data: bytes  # row-major, non-zero = object


@dataclass
class Request:
    image: bytes
    mask: Mask
    camera_to_world: Optional[list]  # 16 floats, column-major (ARKit), or None = no gravity correction
    points: int
    decoded: object = None  # the decoded image (backend.prepare)


def _b64(value, what: str, limit: int) -> bytes:
    if not isinstance(value, str):
        raise invalid(f'{what} must be a base64 string')
    if len(value) > (limit * 4) // 3 + 8:
        raise invalid(f'{what} is too large')
    try:
        return base64.b64decode(value, validate=True)
    except Exception:
        raise invalid(f'{what} is not valid base64') from None


def parse_request(payload) -> Request:
    """POST /v1/sf3d body. The image is the GEN crop (JPEG/PNG bytes); the mask is required (the bench used the SAM 2.1 mask as alpha:
    SF3D's own background removal would need another model download)."""
    if not isinstance(payload, dict):
        raise invalid('body must be a JSON object')
    extra = set(payload) - {'image_b64', 'mask', 'camera_to_world', 'points'}
    if extra:
        raise invalid(f'unknown fields: {sorted(extra)}')
    image = _b64(payload.get('image_b64'), 'image_b64', MAX_IMAGE_BYTES)
    if not image:
        raise invalid('image_b64 is empty')
    m = payload.get('mask')
    if not isinstance(m, dict) or set(m) != {'width', 'height', 'data_b64'}:
        raise invalid('mask {width, height, data_b64} is required')
    w, h = m['width'], m['height']
    if not all(isinstance(x, int) and not isinstance(x, bool) and x > 0 for x in (w, h)) or w * h > MAX_MASK_PIXELS:
        raise invalid('mask width/height out of range')
    data = _b64(m['data_b64'], 'mask.data_b64', MAX_MASK_PIXELS)
    if len(data) != w * h:
        raise invalid('mask.data_b64 must hold width*height bytes')
    if not any(data):
        raise invalid('mask is empty')
    c2w = payload.get('camera_to_world')
    if c2w is not None:
        if not isinstance(c2w, list) or len(c2w) != 16 or not all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in c2w):
            raise invalid('camera_to_world must be 16 finite numbers (column-major)')
        c2w = [float(x) for x in c2w]
    points = payload.get('points', 4096)
    if not isinstance(points, int) or isinstance(points, bool) or not 64 <= points <= MAX_POINTS:
        raise invalid(f'points must be an integer within 64..{MAX_POINTS}')
    return Request(image=image, mask=Mask(w, h, data), camera_to_world=c2w, points=points)


def mask_crop_box(mask: Mask, pad: float = 0.03):
    """The mask's bounding rectangle + 3 % per side, clamped (the bench cut the crop to the object rect + 3 %). Half-open pixels."""
    w, h = mask.width, mask.height
    x0, y0, x1, y1 = w, h, -1, -1
    d = mask.data
    for y in range(h):
        row = d[y * w:(y + 1) * w]
        if not any(row):
            continue
        y0 = min(y0, y)
        y1 = y
        first = next(i for i, v in enumerate(row) if v)
        last = w - 1 - next(i for i, v in enumerate(reversed(row)) if v)
        x0, x1 = min(x0, first), max(x1, last)
    if x1 < 0:
        raise invalid('mask is empty')
    return pad_box(x0, y0, x1, y1, w, h, pad)


def pad_box(x0: int, y0: int, x1: int, y1: int, w: int, h: int, pad: float = 0.03):
    """Inclusive pixel rectangle -> half-open crop with `pad` of its size on each side, clamped to the image."""
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    return (max(0, int(x0 - pad * bw)), max(0, int(y0 - pad * bh)), min(w, int(x1 + 1 + pad * bw)), min(h, int(y1 + 1 + pad * bh)))


# --- gravity -------------------------------------------------------------------------------------------------------------------
def camera_pitch(c2w: Sequence[float]) -> float:
    """Radians, positive = the phone looked down. ARKit cameras look along -Z: forward = -column 2; column-major index 9 = (row 1, col 2)."""
    return math.asin(max(-1.0, min(1.0, c2w[9])))


# SF3D reconstructs as if seen by its own LEVEL camera. In its glTF export frame (+Y up; the export applies Ry(90) Rx(-90) to the native
# frame) the horizontal axis perpendicular to that camera's view is -X. Undoing the phone's pitch = a rotation by -pitch about it.
# Verified against the bench's own corrected samples on all 40 objects (max abs difference 1.5e-8; tests/fixtures/gravity-parity.json).
TILT_AXIS = (-1.0, 0.0, 0.0)


def rotation_about(axis, angle: float):
    n = math.sqrt(sum(a * a for a in axis))
    x, y, z = (a / n for a in axis)
    c, s, t = math.cos(angle), math.sin(angle), 1 - math.cos(angle)
    return [
        [c + x * x * t, x * y * t - z * s, x * z * t + y * s],
        [y * x * t + z * s, c + y * y * t, y * z * t - x * s],
        [z * x * t - y * s, z * y * t + x * s, c + z * z * t],
    ]


def gravity_matrix(c2w: Optional[Sequence[float]]):
    """3x3 applied to export-frame points (p' = R p). Identity without a pose."""
    if c2w is None:
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    return rotation_about(TILT_AXIS, -camera_pitch(c2w))


def apply(R, pts):
    return [[R[0][0] * x + R[0][1] * y + R[0][2] * z, R[1][0] * x + R[1][1] * y + R[1][2] * z, R[2][0] * x + R[2][1] * y + R[2][2] * z] for x, y, z in pts]


# --- VRAM gate and queue -------------------------------------------------------------------------------------------------------
class VramGate:
    """Starts a job only when `required_mb` is free on the GPU. It NEVER frees memory held by others (Ollama, Blender, another job):
    it waits up to `max_wait_s`, polling, then refuses with `insufficient_vram` (the caller keeps the box)."""

    def __init__(self, free_mb: Callable[[], Optional[int]], required_mb: int, max_wait_s: float, poll_s: float = 1.0,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic):
        self.free_mb, self.required_mb, self.max_wait_s, self.poll_s = free_mb, required_mb, max_wait_s, poll_s
        self.sleep, self.clock = sleep, clock

    def wait(self) -> int:
        deadline = self.clock() + self.max_wait_s
        while True:
            free = self.free_mb()
            if free is None:
                raise busy('gpu_unavailable', 'no CUDA device')
            if free >= self.required_mb:
                return free
            if self.clock() >= deadline:
                raise busy('insufficient_vram', f'{free} MiB free, {self.required_mb} MiB needed; not starting (nothing is evicted)')
            self.sleep(self.poll_s)


class JobQueue:
    """One GPU job at a time; at most `max_pending` waiting; more are refused at once as `gpu_busy` (no unbounded queue)."""

    def __init__(self, max_pending: int):
        self.max_pending = max_pending
        self._slot = threading.Lock()
        self._count = threading.Lock()
        self.waiting = 0

    def run(self, fn):
        with self._count:
            if self.waiting >= self.max_pending + 1:
                raise busy('gpu_busy', 'the SF3D queue is full')
            self.waiting += 1
        try:
            with self._slot:
                return fn()
        finally:
            with self._count:
                self.waiting -= 1


class Counters:
    KEYS = ('requests', 'completed', 'invalid_input', 'too_large', 'empty_mesh', 'insufficient_vram', 'gpu_busy', 'gpu_unavailable', 'gpu_oom',
            'model_unavailable', 'internal', 'unauthorized')

    def __init__(self):
        self._lock = threading.Lock()
        self.values = {k: 0 for k in self.KEYS}

    def inc(self, key: str):
        with self._lock:
            self.values[key] = self.values.get(key, 0) + 1

    def snapshot(self):
        with self._lock:
            return dict(self.values)


# --- GLB -----------------------------------------------------------------------------------------------------------------------
def glb_bytes(positions: Sequence[float], indices: Sequence[int], generator: str = 'renoda-gpu-sf3d') -> bytes:
    """A minimal glTF 2.0 binary: one mesh, POSITION (float32) + uint32 indices, no material (geometry-only, as the bench)."""
    if len(positions) % 3 or len(indices) % 3 or not positions or not indices:
        raise ValueError('positions and indices must be non-empty multiples of 3')
    n = len(positions) // 3
    if max(indices) >= n or min(indices) < 0:
        raise ValueError('index out of range')
    pos = struct.pack(f'<{len(positions)}f', *positions)
    idx = struct.pack(f'<{len(indices)}I', *indices)
    pad = lambda b, fill=b'\x00': b + fill * (-len(b) % 4)  # noqa: E731
    pos_p = pad(pos)
    bin_chunk = pos_p + pad(idx)
    lo = [min(positions[i::3]) for i in range(3)]
    hi = [max(positions[i::3]) for i in range(3)]
    gltf = {
        'asset': {'version': '2.0', 'generator': generator},
        'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1, 'mode': 4}]}],
        'buffers': [{'byteLength': len(bin_chunk)}],
        'bufferViews': [
            {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos), 'target': 34962},
            {'buffer': 0, 'byteOffset': len(pos_p), 'byteLength': len(idx), 'target': 34963},
        ],
        'accessors': [
            {'bufferView': 0, 'componentType': 5126, 'count': n, 'type': 'VEC3', 'min': lo, 'max': hi},
            {'bufferView': 1, 'componentType': 5125, 'count': len(indices), 'type': 'SCALAR'},
        ],
    }
    js = pad(json.dumps(gltf, separators=(',', ':')).encode(), b' ')
    total = 12 + 8 + len(js) + 8 + len(bin_chunk)
    return b''.join([struct.pack('<III', 0x46546C67, 2, total), struct.pack('<II', len(js), 0x4E4F534A), js,
                     struct.pack('<II', len(bin_chunk), 0x004E4942), bin_chunk])


def dimensions(points: Sequence[Sequence[float]]):
    return [round(max(p[k] for p in points) - min(p[k] for p in points), 6) for k in range(3)]
