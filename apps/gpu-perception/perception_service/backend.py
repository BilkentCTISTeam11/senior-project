"""OC-30 step 6: the SAM 2.1 backend (torch, numpy, OpenCV and sam2; imported only by the running service).

The model is loaded once into CPU memory, moved to the GPU for a job after the VRAM gate, and moved back after
PERCEPTION_IDLE_UNLOAD_S without one. The best of SAM's three masks by its own score is taken; its low-score alternatives are not.
"""
from __future__ import annotations

import base64
import gc
import hashlib
import io
import logging
import os
import threading
import time

from . import core

log = logging.getLogger('gpu-perception')


def iou(a, b) -> float:
    union = int((a | b).sum())
    return float((a & b).sum()) / union if union else 0.0


def clean(np, raw):
    """The mask without specks (under PIECE_MIN_SHARE of it) and pinholes (under HOLE_MAX_SHARE), and the raw piece count."""
    import cv2
    count, labels = cv2.connectedComponents(raw.astype(np.uint8), connectivity=8)
    pieces = count - 1
    if pieces == 0:
        return raw, 0
    area = int(raw.sum())
    sizes = np.bincount(labels.ravel())
    keep = sizes >= core.PIECE_MIN_SHARE * area
    keep[0] = False
    out = keep[labels]
    _n, holes = cv2.connectedComponents((~out).astype(np.uint8), connectivity=4)
    hole_sizes = np.bincount(holes.ravel())
    small = hole_sizes < core.HOLE_MAX_SHARE * area
    small[0] = False
    return out | small[holes], int(pieces)


def outline_of(np, mask, tolerance: float = 1.0):
    """The mask's edges as closed polylines in pixels: outer edges and holes, simplified to `tolerance` px, the longest 32.
    Points are pixel centres [x, y] on the mask's own edge pixels; `hole` marks the inner edges."""
    import cv2
    found, tree = cv2.findContours(mask.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    out = []
    for line, node in zip(found, tree[0] if tree is not None else []):
        points = cv2.approxPolyDP(line, tolerance, True).reshape(-1, 2)
        if len(points) >= 3:
            out.append({'points': points.tolist(), 'hole': bool(node[3] >= 0), 'n': len(line)})
    out.sort(key=lambda item: -item['n'])
    return [{'points': item['points'], 'hole': item['hole']} for item in out[:32]]


class Sam2Backend:
    def __init__(self, cfg: core.Config):
        import torch
        torch.set_num_threads(cfg.cpu_threads)
        self.cfg = cfg
        self.predictor = None
        self.device = 'cpu'
        self.load_s = None
        self.last_job = 0.0
        self.load_failed_at = None
        self._lock = threading.RLock()
        threading.Thread(target=self._idle_loop, daemon=True).start()

    def free_vram_mb(self):
        import torch
        if not torch.cuda.is_available():
            return None
        try:
            free, _total = torch.cuda.mem_get_info()
        except RuntimeError:
            return None
        own = torch.cuda.memory_reserved() if self.device == 'cuda' else 0
        return int((free + own) // (1024 * 1024))

    def status(self):
        usable = os.path.isfile(self.cfg.checkpoint) and not self._failed_lately()
        return {'name': core.MODEL_NAME, 'code': core.CODE_COMMIT, 'usable': usable, 'loaded': self.predictor is not None, 'device': self.device, 'load_s': self.load_s}

    def _failed_lately(self) -> bool:
        return self.load_failed_at is not None and time.monotonic() - self.load_failed_at < core.LOAD_RETRY_S

    def _idle_loop(self):
        while True:
            time.sleep(max(1, min(5, self.cfg.idle_unload_s or 1)))
            with self._lock:
                if self.device == 'cuda' and time.monotonic() - self.last_job >= self.cfg.idle_unload_s:
                    self._to('cpu')

    def _to(self, device: str):
        import torch
        if self.device == device or self.predictor is None:
            return
        self.predictor.reset_predictor()
        # Said before the move: one that fails half-way holds GPU memory, and `_recover` must see it.
        self.device = 'cuda'
        self.predictor.model.to(device)
        self.device = device
        if device == 'cpu':
            torch.cuda.empty_cache()

    def _recover(self):
        """After a failed job, outside its `except` (whose traceback holds the tensors): everything back in CPU memory, else reloaded."""
        import torch
        try:
            if self.predictor is not None:
                self.predictor.reset_predictor()
                self.predictor.model.to('cpu')
        except Exception as err:
            log.error('the model could not be moved back (%s); it is loaded again', type(err).__name__)
            self.predictor = None
        self.device = 'cpu'
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def _ensure_loaded(self):
        if self.predictor is not None:
            return
        if self._failed_lately():
            raise core.busy('model_unavailable', 'the model failed to load recently; not retrying yet')
        t0 = time.perf_counter()
        try:
            digest = hashlib.sha256()
            with open(self.cfg.checkpoint, 'rb') as file:
                for block in iter(lambda: file.read(1 << 22), b''):
                    digest.update(block)
            if digest.hexdigest() != core.MODEL_SHA256:
                raise ValueError('checkpoint sha256 differs')
            from sam2.build_sam import build_sam2
            from sam2.sam2_image_predictor import SAM2ImagePredictor
            self.predictor = SAM2ImagePredictor(build_sam2(core.MODEL_CONFIG, self.cfg.checkpoint, device='cpu'))
        except Exception as err:
            self.load_failed_at = time.monotonic()
            log.error('SAM 2.1 load failed: %s', type(err).__name__)
            raise core.busy('model_unavailable', f'the model could not be loaded ({type(err).__name__})') from None
        self.load_failed_at = None
        self.load_s = round(time.perf_counter() - t0, 1)

    def prepare(self, req: core.Request) -> None:
        import numpy as np
        from PIL import Image
        try:
            img = Image.open(io.BytesIO(req.image))
            if img.format not in ('JPEG', 'PNG') or img.width * img.height > core.MAX_IMAGE_PIXELS:
                raise core.invalid('image is not a JPEG/PNG of a permitted size')
            req.decoded = np.array(img.convert('RGB'))
        except core.ServiceError:
            raise
        except Exception:
            raise core.invalid('image is not a readable JPEG/PNG') from None
        req.box = core.clamp_box(req.box, req.decoded.shape[1], req.decoded.shape[0])
        with self._lock:
            self._ensure_loaded()

    def _best(self, np, box):
        masks, scores, _low = self.predictor.predict(box=np.array(box, dtype=np.float32), multimask_output=True)
        best = int(np.argmax(scores))
        return masks[best] > 0, float(scores[best])

    def mask(self, req: core.Request, device: str) -> dict:
        import numpy as np
        import torch
        from PIL import Image
        height, width = req.decoded.shape[:2]
        with self._lock:
            t0 = time.perf_counter()
            failure = None
            try:
                self._ensure_loaded()
                self._to(device)
                if device == 'cuda':
                    torch.cuda.reset_peak_memory_stats()
                with torch.inference_mode(), torch.autocast(device, dtype=torch.bfloat16, enabled=device == 'cuda'):
                    self.predictor.set_image(req.decoded)
                    raw, score = self._best(np, req.box)
                    moved = [self._best(np, box)[0] for box in core.moved_boxes(req.box, width, height)]
                peak = int(torch.cuda.max_memory_reserved() // (1024 * 1024)) if device == 'cuda' else None
                self.predictor.reset_predictor()  # no photo features kept between jobs
            except core.ServiceError:
                raise
            except Exception as err:
                log.error('mask job failed on %s: %s', device, type(err).__name__)
                # Any failure on the GPU (out of memory, or a CUDA error of another name) is done again on the CPU.
                failure = core.OutOfMemory() if device == 'cuda' else core.ServiceError('internal', 'internal error', 500)
            finally:
                self.last_job = time.monotonic()
            if failure is not None:
                self._recover()
                raise failure
            infer_s = round(time.perf_counter() - t0, 3)
        mask, pieces = clean(np, raw)
        if not mask.any():
            raise core.ServiceError('empty_mask', 'the model found nothing in the box', 422)
        ys, xs = np.nonzero(mask)
        box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
        quality = {'confidence': round(score, 4), 'pieces': pieces, 'stability': round(min(iou(raw, other) for other in moved), 4),
                   'box_iou': round(core.rect_iou(box, req.box), 4), 'area_share': round(float(mask.mean()), 4)}
        png = io.BytesIO()
        Image.fromarray(mask.astype(np.uint8) * 255, 'L').convert('1').save(png, 'PNG')
        return {
            'width': width, 'height': height, 'mask_png_b64': base64.b64encode(png.getvalue()).decode(), 'mask_box': list(box),
            'crop_box': core.pad_box(box, width, height), 'outline': outline_of(np, mask), 'quality': quality,
            'flags': core.flags_of(box, width, height, quality), 'timings': {'infer_s': infer_s}, 'vram': {'peak_mb': peak}, 'model': core.MODEL_NAME, 'constants': core.CONSTANTS,
        }
