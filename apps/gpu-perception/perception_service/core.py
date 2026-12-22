"""OC-30 step 6: the parts of the product-mask service that need no GPU, no numpy and no model (standard library only).

Unit-tested by `tests/test_service.py` (run by the worker's vitest suite with `python3 -I`):
  - configuration, the key, the request contract and its limits;
  - the free-VRAM gate and the single-slot queue: the service never evicts anybody and never queues without a bound;
  - the flags of a mask, from its numbers (`flags_of`), with every threshold in one place.

The image of a request is never written to disk or logged, and no mask is kept after its answer.
"""
from __future__ import annotations

import base64
import hmac
import math
import os
import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional

# facebook/sam2.1-hiera-large (Apache-2.0, code and weights): the checkpoint's own sha256, checked before it is loaded.
MODEL_NAME = 'sam2.1_hiera_large'
MODEL_CONFIG = 'configs/sam2.1/sam2.1_hiera_l.yaml'
MODEL_URL = 'https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_large.pt'
MODEL_SHA256 = '2647878d5dfa5098f2f8649825738a9345572bae2d4350a2468587ece47dd318'
CODE_COMMIT = '2b90b9f5ceec907a1c18123530e92e794ad901a4'

MAX_IMAGE_BYTES = 12 * 1024 * 1024
MAX_IMAGE_PIXELS = 4096 * 4096
MIN_BOX_PX = 16
LOAD_RETRY_S = 300

# The flags' thresholds (OC-30 S6.2, fixed before the first gate run; the first two are OC-32 C1's). `CONSTANTS` names the set in every
# answer; the raw numbers are answered beside the flags, so a caller with a looser box (a projected 3D one) can judge for itself.
CONSTANTS = 'v1'
CONFIDENCE_MIN = 0.90
PIECES_MAX = 20
STABILITY_MIN = 0.90
BOX_IOU_MIN = 0.60
BORDER_PX = 2
# The box moved by this share of its side for the stability number.
STABILITY_SHIFT = 0.03
PIECE_MIN_SHARE = 0.005
HOLE_MAX_SHARE = 0.001
CROP_PAD = 0.04


class ServiceError(Exception):
    """An error with a stable machine-readable type; `status` is the HTTP status the server answers with."""

    def __init__(self, error_type: str, message: str, status: int):
        super().__init__(message)
        self.error_type = error_type
        self.status = status


class OutOfMemory(Exception):
    """Raised by a backend when a job failed on the GPU (mostly out of memory: another process took it after the gate). Here and not in server.py, which runs as `__main__`."""


def busy(error_type: str, message: str) -> ServiceError:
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
    need_mb: int
    reserve_mb: int
    max_wait_s: int
    poll_s: float
    max_pending: int
    idle_unload_s: int
    cpu_fallback: bool
    cpu_threads: int
    checkpoint: str
    port: int

    @property
    def required_free_mb(self) -> int:
        return self.need_mb + self.reserve_mb


def load_config(env=None) -> Config:
    env = os.environ if env is None else env
    key = env.get('PERCEPTION_SERVICE_KEY', '')
    if len(key) < 24:
        raise ValueError('PERCEPTION_SERVICE_KEY must be set (at least 24 characters): the service never runs unauthenticated')
    return Config(
        key=key,
        need_mb=_int_env(env, 'PERCEPTION_NEED_MB', 2560, 512, 65536),
        # Room for a Blender job that starts meanwhile (BLENDER_GPU_MIN_FREE_MB is 2048).
        reserve_mb=_int_env(env, 'PERCEPTION_RESERVE_MB', 2048, 0, 65536),
        max_wait_s=_int_env(env, 'PERCEPTION_MAX_WAIT_S', 1, 0, 600),
        poll_s=0.5,
        max_pending=_int_env(env, 'PERCEPTION_MAX_PENDING', 8, 0, 256),
        idle_unload_s=_int_env(env, 'PERCEPTION_IDLE_UNLOAD_S', 30, 0, 3600),
        cpu_fallback=env.get('PERCEPTION_CPU_FALLBACK', '1') == '1',
        cpu_threads=_int_env(env, 'PERCEPTION_CPU_THREADS', 4, 1, 64),
        checkpoint=env.get('PERCEPTION_CHECKPOINT', f'/models/{MODEL_NAME}.pt'),
        port=_int_env(env, 'PERCEPTION_PORT', 8000, 1, 65535),
    )


def check_key(header: Optional[str], key: str) -> bool:
    return hmac.compare_digest((header or '').encode(), f'Key {key}'.encode())


@dataclass
class Request:
    image: bytes
    box: tuple  # x0, y0, x1, y1 in the image's own pixels as stored (an EXIF rotation is not applied), half-open
    deadline: Optional[float] = None  # time.monotonic() after which nobody waits for the answer
    decoded: object = None


def parse_request(payload) -> Request:
    """POST /v1/mask: one photo (JPEG/PNG) and the product's box in its pixels."""
    if not isinstance(payload, dict):
        raise invalid('body must be a JSON object')
    extra = set(payload) - {'image_b64', 'box', 'timeout_ms'}
    if extra:
        raise invalid(f'unknown fields: {sorted(extra)}')
    raw = payload.get('image_b64')
    if not isinstance(raw, str) or not raw:
        raise invalid('image_b64 must be a base64 string')
    if len(raw) > (MAX_IMAGE_BYTES * 4) // 3 + 8:
        raise ServiceError('too_large', 'image_b64 is too large', 413)
    try:
        image = base64.b64decode(raw, validate=True)
    except Exception:
        raise invalid('image_b64 is not valid base64') from None
    box = payload.get('box')
    if not isinstance(box, list) or len(box) != 4 or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in box):
        raise invalid('box must be four finite numbers [x0, y0, x1, y1]')
    timeout = payload.get('timeout_ms')
    if timeout is not None and (not isinstance(timeout, int) or isinstance(timeout, bool) or not 1 <= timeout <= 600_000):
        raise invalid('timeout_ms must be an integer within 1..600000')
    return Request(image=image, box=tuple(float(v) for v in box), deadline=None if timeout is None else time.monotonic() + timeout / 1000)


def clamp_box(box, width: int, height: int):
    x0, y0, x1, y1 = box
    out = (max(0.0, x0), max(0.0, y0), min(float(width), x1), min(float(height), y1))
    if out[2] - out[0] < MIN_BOX_PX or out[3] - out[1] < MIN_BOX_PX:
        raise invalid(f'box is under {MIN_BOX_PX} px inside the image')
    return out


def moved_boxes(box, width: int, height: int):
    """The four boxes of the stability number: grown, shrunk, and shifted both ways by STABILITY_SHIFT of the side."""
    x0, y0, x1, y1 = box
    dx, dy = (x1 - x0) * STABILITY_SHIFT, (y1 - y0) * STABILITY_SHIFT
    raw = [(x0 - dx, y0 - dy, x1 + dx, y1 + dy), (x0 + dx, y0 + dy, x1 - dx, y1 - dy), (x0 + dx, y0 + dy, x1 + dx, y1 + dy), (x0 - dx, y0 - dy, x1 - dx, y1 - dy)]
    return [(max(0.0, a), max(0.0, b), min(float(width), c), min(float(height), d)) for a, b, c, d in raw]


def rect_iou(a, b) -> float:
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    inter = max(0.0, w) * max(0.0, h)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def pad_box(box, width: int, height: int, pad: float = CROP_PAD):
    x0, y0, x1, y1 = box
    px, py = (x1 - x0) * pad, (y1 - y0) * pad
    return [max(0, int(x0 - px)), max(0, int(y0 - py)), min(width, int(math.ceil(x1 + px))), min(height, int(math.ceil(y1 + py)))]


def flags_of(mask_box, width: int, height: int, quality: dict) -> dict:
    """What the numbers support. `occluded` is always None: one photo cannot say whether something hides the product."""
    x0, y0, x1, y1 = mask_box
    sides = [name for name, near in (('left', x0 <= BORDER_PX), ('top', y0 <= BORDER_PX), ('right', x1 >= width - BORDER_PX), ('bottom', y1 >= height - BORDER_PX)) if near]
    why = [name for name, bad in (('CONFIDENCE', quality['confidence'] < CONFIDENCE_MIN), ('PIECES', quality['pieces'] > PIECES_MAX),
                                  ('UNSTABLE', quality['stability'] < STABILITY_MIN), ('BOX', quality['box_iou'] < BOX_IOU_MIN)) if bad]
    return {'cut': bool(sides), 'cut_sides': sides, 'ambiguous': bool(why), 'ambiguous_why': why, 'occluded': None}


class VramGate:
    """True when `required_mb` is free within `max_wait_s`. It never frees memory held by others."""

    def __init__(self, free_mb: Callable[[], Optional[int]], required_mb: int, max_wait_s: float, poll_s: float = 0.5,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic):
        self.free_mb, self.required_mb, self.max_wait_s, self.poll_s, self.sleep, self.clock = free_mb, required_mb, max_wait_s, poll_s, sleep, clock

    def wait(self) -> bool:
        deadline = self.clock() + self.max_wait_s
        while True:
            free = self.free_mb()
            if free is None:
                return False
            if free >= self.required_mb:
                return True
            if self.clock() >= deadline:
                return False
            self.sleep(self.poll_s)


class JobQueue:
    """One job at a time; at most `max_pending` waiting; more are refused at once."""

    def __init__(self, max_pending: int):
        self.max_pending = max_pending
        self._slot = threading.Lock()
        self._count = threading.Lock()
        self.waiting = 0

    def run(self, fn):
        with self._count:
            if self.waiting >= self.max_pending + 1:
                raise busy('busy', 'the queue is full')
            self.waiting += 1
        try:
            with self._slot:
                return fn()
        finally:
            with self._count:
                self.waiting -= 1


class Counters:
    KEYS = ('requests', 'completed', 'cpu', 'invalid_input', 'too_large', 'empty_mask', 'insufficient_vram', 'busy', 'expired', 'gpu_oom', 'model_unavailable', 'internal', 'unauthorized')

    def __init__(self):
        self._lock = threading.Lock()
        self.values = {k: 0 for k in self.KEYS}

    def inc(self, key: str):
        with self._lock:
            self.values[key] = self.values.get(key, 0) + 1

    def snapshot(self):
        with self._lock:
            return dict(self.values)
