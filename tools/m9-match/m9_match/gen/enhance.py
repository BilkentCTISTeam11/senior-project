"""Input v2 (spec rev 3): light correction, super-resolution and an object mask for the crop sent to SAM 3D.

A. exposure (gamma-aware, target median luma 118 on the central object region, gain 0.8-2.2) + gray-world white balance
   (+-15 % per channel) + mild denoise (OpenCV fastNlMeans, Apache-2.0; PIL median fallback) + unsharp mask.
B. if the short side is < 768 px: 2x or 4x Real-ESRGAN x4plus (BSD-3-Clause weights, pinned URL + sha256) through spandrel (MIT)
   on torch mps/cpu; falls back to Lanczos and records it. Long side capped at 1536.
C. binary object mask with SAM 2.1 hiera-small (transformers, Apache-2.0, pinned revision) prompted by the box + a centre point;
   largest component, holes filled, dilated 2 px. Coverage outside 5-95 % => box prompt instead (recorded).
Offline tool; nothing here talks to fal. Models are loaded lazily and cached per process.
"""
from __future__ import annotations

import hashlib
import io
import urllib.request
from pathlib import Path

import numpy as np

TARGET_LUMA = 118.0
GAIN_MIN, GAIN_MAX = 0.8, 2.2
WB_LIMIT = 0.15
MIN_SHORT = 768
MAX_LONG = 1536
MARGIN = 0.03
MASK_MIN, MASK_MAX = 0.05, 0.95
DILATE_PX = 2

ESRGAN_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
ESRGAN_SHA256 = "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1"
ESRGAN_LICENCE = "BSD-3-Clause (xinntao/Real-ESRGAN); loader spandrel MIT"
SAM2_ID = "facebook/sam2.1-hiera-small"
SAM2_REVISION = "ee5bba1d82bb8749febdf90f45e84b687142ba03"
SAM2_LICENCE = "Apache-2.0"


def models_dir() -> Path:
    from ..paths import data_root, ensure_private_dir

    return ensure_private_dir(data_root() / "models")


def _srgb_to_lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def _lin_to_srgb(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def luma(rgb: np.ndarray) -> np.ndarray:
    """Rec.601 luma of uint8 sRGB (H, W, 3) on a 0-255 scale."""
    f = rgb.astype(np.float64)
    return 0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2]


def centre_region(h: int, w: int, frac: float = 0.5) -> tuple[slice, slice]:
    dy, dx = int(h * (1 - frac) / 2), int(w * (1 - frac) / 2)
    return slice(dy, h - dy), slice(dx, w - dx)


def correct_light(rgb: np.ndarray) -> tuple[np.ndarray, dict]:
    """Exposure normalisation + gray-world white balance. `rgb` is uint8 (H, W, 3)."""
    ys, xs = centre_region(*rgb.shape[:2])
    luma_before = float(np.median(luma(rgb[ys, xs])))
    lin = _srgb_to_lin(rgb.astype(np.float64) / 255.0)
    # white balance first (gray-world on the object region), gains limited to +-15 % and luminance-neutral
    means = lin[ys, xs].reshape(-1, 3).mean(axis=0)
    g = np.clip(means.mean() / np.maximum(means, 1e-6), 1 - WB_LIMIT, 1 + WB_LIMIT)
    g = g / g.mean()
    g = np.clip(g, 1 - WB_LIMIT, 1 + WB_LIMIT)
    lin = lin * g
    # exposure: gain in linear light so that the median luma of the region reaches the target
    med_lin = float(np.median(0.2126 * lin[ys, xs, 0] + 0.7152 * lin[ys, xs, 1] + 0.0722 * lin[ys, xs, 2]))
    target_lin = float(_srgb_to_lin(np.array(TARGET_LUMA / 255.0)))
    gain_raw = target_lin / max(med_lin, 1e-4)
    gain = float(np.clip(gain_raw, GAIN_MIN, GAIN_MAX))
    out = (_lin_to_srgb(lin * gain) * 255.0 + 0.5).astype(np.uint8)
    return out, {"luma_before": round(luma_before, 1), "luma_after": round(float(np.median(luma(out[ys, xs]))), 1), "exposure_gain": round(gain, 3),
                 "exposure_gain_unclamped": round(gain_raw, 3), "wb_gains": [round(float(v), 3) for v in g], "target_luma": TARGET_LUMA,
                 "gain_range": [GAIN_MIN, GAIN_MAX], "wb_limit": WB_LIMIT}


def denoise(rgb: np.ndarray) -> tuple[np.ndarray, dict]:
    try:
        import cv2

        out = cv2.fastNlMeansDenoisingColored(np.ascontiguousarray(rgb), None, 3, 3, 7, 21)
        return out, {"denoise": "cv2.fastNlMeansDenoisingColored h=3 hColor=3 template=7 search=21", "opencv": cv2.__version__}
    except Exception as ex:  # opencv missing or failing: PIL median filter
        from PIL import Image, ImageFilter

        out = np.asarray(Image.fromarray(rgb).filter(ImageFilter.MedianFilter(3)))
        return out, {"denoise": "PIL MedianFilter(3)", "denoise_fallback": f"{type(ex).__name__}: {ex}"[:120]}


def unsharp(rgb: np.ndarray, radius: float = 1.2, percent: int = 60) -> tuple[np.ndarray, dict]:
    from PIL import Image, ImageFilter

    out = np.asarray(Image.fromarray(rgb).filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=2)))
    return out, {"unsharp": {"radius": radius, "percent": percent, "threshold": 2}}


# -- B. super-resolution ----------------------------------------------------------------------------------------------
_ESRGAN = {}


def ensure_esrgan_weights(path: Path | None = None, urlopen=urllib.request.urlopen) -> Path:
    p = path or models_dir() / "RealESRGAN_x4plus.pth"
    if p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == ESRGAN_SHA256:
        return p
    with urlopen(ESRGAN_URL, timeout=120) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != ESRGAN_SHA256:
        raise RuntimeError("Real-ESRGAN weights: sha256 mismatch")
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(p)
    return p


def _esrgan_model():
    if "m" not in _ESRGAN:
        import torch
        from spandrel import ModelLoader

        m = ModelLoader().load_from_file(str(ensure_esrgan_weights()))
        dev = "mps" if torch.backends.mps.is_available() else "cpu"
        _ESRGAN["m"], _ESRGAN["dev"] = m.eval(), dev
    return _ESRGAN["m"], _ESRGAN["dev"]


def esrgan_x4(rgb: np.ndarray) -> tuple[np.ndarray, str]:
    import torch

    m, dev = _esrgan_model()
    t = torch.from_numpy(rgb.astype(np.float32) / 255.0).permute(2, 0, 1)[None]
    try:
        with torch.no_grad():
            out = m.to(dev)(t.to(dev))
    except Exception:  # mps op/memory failure: cpu
        dev = "cpu"
        with torch.no_grad():
            out = m.to("cpu")(t)
    arr = (out[0].permute(1, 2, 0).clamp(0, 1).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
    return arr, dev


def upscale(rgb: np.ndarray) -> tuple[np.ndarray, dict]:
    from PIL import Image

    h, w = rgb.shape[:2]
    rec: dict = {"size_before": [w, h]}
    if min(h, w) >= MIN_SHORT:
        rec.update({"upscale": "none (short side >= 768)", "size_after": [w, h]})
        return rgb, rec
    factor = 2 if min(h, w) * 2 >= MIN_SHORT else 4
    rec["factor"] = factor
    try:
        big, dev = esrgan_x4(rgb)
        rec.update({"upscale": "Real-ESRGAN x4plus", "device": dev, "weights_sha256": ESRGAN_SHA256, "weights_url": ESRGAN_URL, "licence": ESRGAN_LICENCE})
        target = (w * factor, h * factor)
        im = Image.fromarray(big)
        if factor != 4:
            im = im.resize(target, Image.LANCZOS)
    except Exception as ex:
        rec.update({"upscale": "Lanczos (fallback)", "fallback_reason": f"{type(ex).__name__}: {ex}"[:200]})
        im = Image.fromarray(rgb).resize((w * factor, h * factor), Image.LANCZOS)
    if max(im.size) > MAX_LONG:
        s = MAX_LONG / max(im.size)
        im = im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.LANCZOS)
        rec["capped_long_side"] = MAX_LONG
    rec["size_after"] = list(im.size)
    return np.asarray(im), rec


# -- C. mask ----------------------------------------------------------------------------------------------------------
_SAM2 = {}


def _sam2():
    if "m" not in _SAM2:
        import torch
        from transformers import Sam2Model, Sam2Processor

        dev = "mps" if torch.backends.mps.is_available() else "cpu"
        _SAM2["p"] = Sam2Processor.from_pretrained(SAM2_ID, revision=SAM2_REVISION)
        _SAM2["m"] = Sam2Model.from_pretrained(SAM2_ID, revision=SAM2_REVISION).eval()
        _SAM2["dev"] = dev
    return _SAM2["p"], _SAM2["m"], _SAM2["dev"]


def sam2_mask(rgb: np.ndarray, box: list[float], point: list[float]) -> np.ndarray:
    """Raw boolean mask (H, W) from SAM 2.1, box + positive point prompt."""
    import torch
    from PIL import Image

    p, m, dev = _sam2()
    inputs = p(images=Image.fromarray(rgb), input_boxes=[[box]], input_points=[[[point]]], input_labels=[[[1]]], return_tensors="pt")
    try:
        with torch.no_grad():
            out = m.to(dev)(**{k: (v.to(dev) if hasattr(v, "to") else v) for k, v in inputs.items()}, multimask_output=False)
    except Exception:
        with torch.no_grad():
            out = m.to("cpu")(**inputs, multimask_output=False)
    masks = p.post_process_masks(out.pred_masks.cpu(), inputs["original_sizes"], binarize=True)[0]
    return np.asarray(masks[0, 0] if masks.ndim == 4 else masks[0]).astype(bool)


def clean_mask(mask: np.ndarray) -> np.ndarray:
    """Largest connected component, holes filled, dilated by 2 px."""
    from scipy import ndimage as ndi

    lab, n = ndi.label(mask)
    if n == 0:
        return mask
    sizes = ndi.sum(mask, lab, range(1, n + 1))
    keep = lab == (1 + int(np.argmax(sizes)))
    keep = ndi.binary_fill_holes(keep)
    return ndi.binary_dilation(keep, structure=np.ones((3, 3), bool), iterations=DILATE_PX)


def make_mask(rgb: np.ndarray, margin: float = MARGIN, mask_fn=None) -> tuple[np.ndarray | None, dict]:
    h, w = rgb.shape[:2]
    mx, my = w * margin, h * margin
    box = [mx, my, w - mx, h - my]
    point = [w / 2, h / 2]
    rec = {"mask_model": SAM2_ID, "mask_revision": SAM2_REVISION, "mask_licence": SAM2_LICENCE, "mask_box": [round(v, 1) for v in box], "mask_point": point}
    try:
        raw = (mask_fn or sam2_mask)(rgb, box, point)
        mask = clean_mask(raw)
    except Exception as ex:
        rec.update({"mask_coverage": None, "mask_used": False, "mask_fallback_reason": f"SAM 2.1 failed: {type(ex).__name__}: {ex}"[:200]})
        return None, rec
    cov = float(mask.mean())
    rec["mask_coverage"] = round(cov, 4)
    if cov < MASK_MIN or cov > MASK_MAX:
        rec.update({"mask_used": False, "mask_fallback_reason": f"coverage {cov:.1%} outside {MASK_MIN:.0%}-{MASK_MAX:.0%}: box_prompts used"})
        return mask, rec
    rec["mask_used"] = True
    return mask, rec


# -- the whole of input v2 ----------------------------------------------------------------------------------------------
def png_bytes(mask: np.ndarray) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray((mask.astype(np.uint8) * 255), "L").save(buf, "PNG")
    return buf.getvalue()


def build_input_v2(jpeg: bytes, *, mask_fn=None, do_upscale=True) -> tuple[bytes, bytes | None, dict]:
    """jpeg = the v1 input (tight crop + 3 % margin). Returns (enhanced jpeg, mask png or None, record)."""
    from PIL import Image

    im = Image.open(io.BytesIO(jpeg))
    im.load()
    rgb = np.asarray(im.convert("RGB"))
    rec: dict = {"version": "v2", "size_original": [rgb.shape[1], rgb.shape[0]]}
    out, r = correct_light(rgb)
    rec.update(r)
    out, r = denoise(out)
    rec.update(r)
    if do_upscale:
        out, r = upscale(out)
        rec.update(r)
    out, r = unsharp(out)
    rec.update(r)
    rec["size_enhanced"] = [out.shape[1], out.shape[0]]
    ys, xs = centre_region(*out.shape[:2])
    rec["luma_enhanced_final"] = round(float(np.median(luma(out[ys, xs]))), 1)
    mask, r = make_mask(out, mask_fn=mask_fn)
    rec.update(r)
    buf = io.BytesIO()
    Image.fromarray(out).save(buf, "JPEG", quality=95)
    return buf.getvalue(), (png_bytes(mask) if mask is not None and rec.get("mask_used") else None), rec


def write_v2_files(obj_dir: Path, jpeg: bytes, *, mask_fn=None, do_upscale=True) -> dict:
    """Build input v2 for one object and write input_v2.jpg, mask_v2.png (only when the mask is used) and input_v2.json
    (parameters, sizes, luma, coverage, box prompt in the enhanced image). Offline; returns the record."""
    from .common import write_json, write_private

    enhanced, mask_png, rec = build_input_v2(jpeg, mask_fn=mask_fn, do_upscale=do_upscale)
    W, H = rec["size_enhanced"]
    bx = rec["mask_box"]
    rec["box_prompt"] = {"x_min": int(bx[0]), "y_min": int(bx[1]), "x_max": int(bx[2] + 0.999), "y_max": int(bx[3] + 0.999)}
    rec["sha256"] = hashlib.sha256(enhanced).hexdigest()
    rec["mask_sha256"] = hashlib.sha256(mask_png).hexdigest() if mask_png else None
    write_private(obj_dir / "input_v2.jpg", enhanced)
    if mask_png:
        write_private(obj_dir / "mask_v2.png", mask_png)
    elif (obj_dir / "mask_v2.png").is_file():
        (obj_dir / "mask_v2.png").unlink()
    write_json(obj_dir / "input_v2.json", rec)
    return rec
