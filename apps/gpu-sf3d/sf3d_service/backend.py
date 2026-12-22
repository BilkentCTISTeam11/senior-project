"""RS-05 (PR-4): the Stable Fast 3D backend (torch + SF3D; imported only by the running service, never by the CI tests).

Integration = the bench's (Company OS docs/ROOMSCAN_BENCH.md, harness/sf3d_arm.py), so its numbers carry over:
  input   one GEN crop, cut to the mask's rectangle + 3 %, alpha = the mask, SF3D's `resize_foreground(0.85)`, SF3D's default camera;
  output  the mesh straight from the triplane (marching tetrahedra; no UV unwrap or texture bake: geometry only), SF3D's own glTF export
          rotation, then the gravity correction (the phone's ARKit pitch undone about the export frame's -X; core.gravity_matrix).
          Returned: a GLB of that mesh, area-weighted surface samples, the axis-aligned dimensions (SF3D units: it normalises scale, the
          editor stretches the model into the measured box) and the pitch that was undone.

GPU sharing (docs/LOCAL_GPU.md): the model is loaded lazily and kept in CPU RAM; it is moved to the GPU only for a job, after the VRAM
gate saw enough free memory, and moved back (and the CUDA cache emptied) after `SF3D_IDLE_UNLOAD_S` without a job. Nothing else on
the GPU is ever stopped or unloaded. A CUDA out-of-memory during a job (VRAM taken meanwhile) frees our memory and answers gpu_busy.

Weights: stabilityai/stable-fast-3d at core.MODEL_REVISION, from the mounted Hugging Face cache (read-only, offline), fetched once by
`python -m sf3d_service.fetch_weights` with HF_TOKEN from the environment. Neither weights nor tokens are in the image.
"""
from __future__ import annotations

import io
import logging
import os
import threading
import time

from . import core

log = logging.getLogger('gpu-sf3d')

# SF3D's glTF export rotation (sf3d_arm.py: vp @ (rot('y', 90) @ rot('x', -90)).T).
_EXPORT = None


def _export_rotation(np):
    global _EXPORT
    if _EXPORT is None:
        import math
        a, b = math.radians(90), math.radians(-90)
        ry = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
        rx = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
        _EXPORT = ry @ rx
    return _EXPORT


class Sf3dBackend:
    def __init__(self, cfg: core.Config):
        self.cfg = cfg
        self.model = None
        self.on_gpu = False
        self.load_s = None
        self.last_job = 0.0
        self.load_failed_at = None  # a failed cold load is not retried on every request (SF3D_LOAD_RETRY_S)
        self._lock = threading.RLock()
        threading.Thread(target=self._idle_loop, daemon=True).start()

    # --- GPU memory -------------------------------------------------------------------------------------------------------------
    def free_vram_mb(self):
        import torch
        if not torch.cuda.is_available():
            return None
        free, _total = torch.cuda.mem_get_info()
        # Memory this process already holds counts as available to it (the model may still be on the GPU from the previous job).
        own = torch.cuda.memory_reserved() if self.on_gpu else 0
        return int((free + own) // (1024 * 1024))

    def status(self):
        return {'repo': core.MODEL_REPO, 'revision': core.MODEL_REVISION, 'code': core.CODE_COMMIT, 'loaded': self.model is not None,
                'on_gpu': self.on_gpu, 'load_s': self.load_s}

    def _idle_loop(self):
        while True:
            time.sleep(max(1, min(5, self.cfg.idle_unload_s or 1)))
            with self._lock:
                if self.on_gpu and time.monotonic() - self.last_job >= self.cfg.idle_unload_s:
                    self._to_cpu()

    def _to_cpu(self):
        import torch
        if self.model is not None:
            self.model.to('cpu')
        self.on_gpu = False
        torch.cuda.empty_cache()

    # --- model --------------------------------------------------------------------------------------------------------------------
    def _model_dir(self) -> str:
        if self.cfg.model_dir:
            return self.cfg.model_dir
        from huggingface_hub import snapshot_download
        try:
            # Offline (HF_HUB_OFFLINE=1 in the service): only the pinned revision already in the cache.
            return snapshot_download(core.MODEL_REPO, revision=core.MODEL_REVISION, allow_patterns=['config.yaml', 'model.safetensors'],
                                     local_files_only=os.environ.get('HF_HUB_OFFLINE') == '1')
        except Exception as err:
            raise core.busy('model_unavailable', f'SF3D weights not in the cache ({type(err).__name__}); run fetch_weights first') from None

    def _ensure_loaded(self):
        """Load once into CPU RAM. SF3D's constructor also loads its two sub-models (facebook/dinov2-large through transformers and
        laion/CLIP-ViT-B-32-laion2B-s34B-b79K through open_clip) from the same offline cache, so fetch_weights downloads all three.
        Any failure answers 503 model_unavailable, and the load is not retried for SF3D_LOAD_RETRY_S (no cold load per request)."""
        if self.model is not None:
            return
        if self.load_failed_at is not None and time.monotonic() - self.load_failed_at < core.LOAD_RETRY_S:
            raise core.busy('model_unavailable', 'the SF3D model failed to load recently; not retrying yet')
        t0 = time.perf_counter()
        try:
            import torch
            from sf3d.system import SF3D
            d = self._model_dir()
            if not os.path.isfile(os.path.join(d, 'model.safetensors')):
                raise core.busy('model_unavailable', 'SF3D weights not in the cache; run fetch_weights first')
            model = SF3D.from_pretrained(d, config_name='config.yaml', weight_name='model.safetensors')
            model.eval()
            torch.set_grad_enabled(False)
        except core.ServiceError:
            self.load_failed_at = time.monotonic()
            raise
        except Exception as err:
            self.load_failed_at = time.monotonic()
            log.error('SF3D load failed: %s', type(err).__name__)
            raise core.busy('model_unavailable', f'the SF3D model could not be loaded ({type(err).__name__}); run fetch_weights') from None
        self.model = model
        self.load_failed_at = None
        self.load_s = round(time.perf_counter() - t0, 1)
        log.info('SF3D loaded in %.1f s (CPU RAM; moved to the GPU per job)', self.load_s)

    def prepare(self, req: core.Request) -> None:
        """Before the VRAM gate (server.job): the cold load happens here, on the CPU, and a bad image is refused (422) without
        touching the GPU. The decoded image is kept on the request for `_infer`."""
        from PIL import Image
        try:
            img = Image.open(io.BytesIO(req.image))
            if img.width * img.height > core.MAX_IMAGE_PIXELS:
                raise core.invalid('image too large')
            req.decoded = img.convert('RGB')
        except core.ServiceError:
            raise
        except Exception:
            raise core.invalid('image is not a readable JPEG/PNG') from None
        with self._lock:
            self._ensure_loaded()

    # --- job ----------------------------------------------------------------------------------------------------------------------
    def reconstruct(self, req: core.Request) -> dict:
        import numpy as np
        import torch
        with self._lock:
            self._ensure_loaded()
            t0 = time.perf_counter()
            try:
                if not self.on_gpu:
                    self.model.to('cuda')
                    self.on_gpu = True
                torch.cuda.reset_peak_memory_stats()
                to_gpu_s = round(time.perf_counter() - t0, 3)
                t1 = time.perf_counter()
                vp, fi = self._infer(req)
                torch.cuda.synchronize()
                infer_s = round(time.perf_counter() - t1, 3)
                peak = int(torch.cuda.max_memory_reserved() // (1024 * 1024))
            except torch.cuda.OutOfMemoryError:
                self._to_cpu()
                raise core.OutOfMemory() from None
            except BaseException:
                self._to_cpu()  # never strand half-moved weights on the GPU
                raise
            finally:
                self.last_job = time.monotonic()
                if self.cfg.idle_unload_s == 0 and self.on_gpu:
                    self._to_cpu()
        if len(fi) == 0:
            raise core.ServiceError('empty_mesh', 'SF3D returned an empty mesh', 422)
        vp = vp @ _export_rotation(np).T                               # SF3D's export frame (+Y up)
        R = np.array(core.gravity_matrix(req.camera_to_world))
        vp = vp @ R.T                                                  # the phone's pitch undone
        pts = _surface_points(np, vp, fi, req.points)
        return {
            'glb_b64': __import__('base64').b64encode(core.glb_bytes(vp.astype(np.float32).ravel().tolist(), fi.astype(np.int64).ravel().tolist())).decode(),
            'points_b64': core.encode_points(pts.astype(np.float32).tolist()),
            'points': int(len(pts)),
            'levelled': req.camera_to_world is not None,
            'pitch_deg': round(float(np.degrees(core.camera_pitch(req.camera_to_world))), 3) if req.camera_to_world is not None else None,
            'tilt_axis': list(core.TILT_AXIS),
            'dimensions': [round(float(x), 6) for x in (vp.max(0) - vp.min(0))],
            'mesh': {'vertices': int(len(vp)), 'triangles': int(len(fi))},
            'timings': {'to_gpu_s': to_gpu_s, 'infer_s': infer_s},
            'vram': {'peak_mb': peak},
            'model': {'repo': core.MODEL_REPO, 'revision': core.MODEL_REVISION},
        }

    def _infer(self, req: core.Request):
        import numpy as np
        import torch
        from PIL import Image
        from sf3d.utils import create_intrinsic_from_fov_deg, default_cond_c2w, resize_foreground

        img = req.decoded if req.decoded is not None else Image.open(io.BytesIO(req.image)).convert('RGB')
        m = (np.frombuffer(req.mask.data, dtype=np.uint8).reshape(req.mask.height, req.mask.width) > 0).astype(np.uint8) * 255
        mask = Image.fromarray(m, 'L')
        if mask.size != img.size:
            mask = mask.resize(img.size, Image.NEAREST)
        alpha = np.asarray(mask, dtype=np.uint8)
        ys, xs = np.nonzero(alpha)
        if not len(xs):
            raise core.invalid('mask is empty at the image resolution')
        x0, y0, x1, y1 = core.pad_box(int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()), img.width, img.height)  # = core.mask_crop_box
        rgba = np.dstack([np.asarray(img), alpha])[y0:y1, x0:x1]
        image = resize_foreground(Image.fromarray(rgba, 'RGBA'), 0.85)
        model = self.model
        with torch.no_grad(), torch.autocast('cuda', dtype=torch.bfloat16):
            mask_c, rgb_c = model.prepare_image(image)
            c2w = default_cond_c2w(model.cfg.default_distance).to(model.device)
            K, Kn = create_intrinsic_from_fov_deg(model.cfg.default_fovy_deg, model.cfg.cond_image_size, model.cfg.cond_image_size)
            batch = {'rgb_cond': rgb_c, 'mask_cond': mask_c, 'c2w_cond': c2w.view(1, 1, 4, 4),  # as run_image does for one image
                     'intrinsic_cond': K.to(model.device).view(1, 1, 3, 3), 'intrinsic_normed_cond': Kn.to(model.device).view(1, 1, 3, 3)}
            batch['rgb_cond'] = model.image_processor(batch['rgb_cond'], model.cfg.cond_image_size)
            batch['mask_cond'] = model.image_processor(batch['mask_cond'], model.cfg.cond_image_size)
            codes, _ = model.get_scene_codes(batch)
        with torch.no_grad(), torch.autocast('cuda', enabled=False):
            mesh = model.triplane_to_meshes(codes)[0]
        return mesh.v_pos.float().cpu().numpy().astype(np.float64), mesh.t_pos_idx.cpu().numpy()


def _surface_points(np, v, f, n):
    tri = v[f]
    area = 0.5 * np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
    rng = np.random.default_rng(3)
    idx = rng.choice(len(f), n, p=area / area.sum())
    r1, r2 = rng.random(n), rng.random(n)
    s1 = np.sqrt(r1)
    t = tri[idx]
    return (1 - s1)[:, None] * t[:, 0] + (s1 * (1 - r2))[:, None] * t[:, 1] + (s1 * r2)[:, None] * t[:, 2]
