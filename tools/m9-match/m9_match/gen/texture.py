"""Texture v2 (spec rev 3, D): colour layer applied to a fitted GLB's baked texture.

1. Seen texels = texels of faces whose normal is within 75 deg of the camera direction; unseen = faces pointing > 100 deg away.
   The camera direction in the fitted frame is +Z (SAM 3D's front) turned by the same Y rotations the fit applied.
2. CIELAB colour transfer: mean/std of L, a, b of the seen texels are matched to the masked crop's object pixels (L gain clamped
   to 0.7-1.8, chroma spread to 0.5-2).
3. Unseen texels that are darker than half the seen median L are blended 70 % toward the seen median colour.
4. Stats (luma median before/after, seen/unseen fractions) go to fit.json -> texture_v2. The plain fit stays as fitted_v1.glb.
Offline; trimesh + numpy + PIL only.
"""
from __future__ import annotations

import io
import math
import shutil
from pathlib import Path

import numpy as np

SEEN_DEG, UNSEEN_DEG = 75.0, 100.0
L_GAIN = (0.7, 1.8)
CHROMA_STD = (0.5, 2.0)
DARK_RATIO = 0.5
BLEND = 0.7

_M = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
_WHITE = np.array([0.95047, 1.0, 1.08883])


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb.astype(np.float64) / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = (lin @ _M.T) / _WHITE
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def lab_to_rgb(lab: np.ndarray) -> np.ndarray:
    fy = (lab[..., 0] + 16) / 116
    fx, fz = fy + lab[..., 1] / 500, fy - lab[..., 2] / 200
    f = np.stack([fx, fy, fz], axis=-1)
    xyz = np.where(f ** 3 > 216 / 24389, f ** 3, (116 * f - 16) / (24389 / 27)) * _WHITE
    lin = np.clip(xyz @ np.linalg.inv(_M).T, 0, 1)
    c = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    return (np.clip(c, 0, 1) * 255.0 + 0.5).astype(np.uint8)


def luma_u8(rgb: np.ndarray) -> np.ndarray:
    f = rgb.astype(np.float64)
    return 0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2]


def camera_dir(fit: dict) -> np.ndarray:
    """Direction from the object toward the camera in the fitted frame (unit)."""
    from .fit import up_matrix

    d = up_matrix(fit.get("up_axis") or "+Y")[:3, :3] @ np.array([0.0, 0.0, 1.0])
    th = math.radians(float(fit.get("phi_deg") or 0) + float(fit.get("yaw_override_deg") or 0) + float(fit.get("snap_deg") or 0) + (90.0 if fit.get("quarter_turn") else 0.0))
    c, s = math.cos(th), math.sin(th)
    d = np.array([c * d[0] + s * d[2], d[1], -s * d[0] + c * d[2]])  # R_y(theta), three convention
    return d / max(np.linalg.norm(d), 1e-9)


def face_labels(mesh, cam: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """(H, W) uint8 texel labels: 0 not covered, 1 seen, 2 unseen, 3 in between. Seen wins where faces overlap at a seam."""
    from PIL import Image, ImageDraw

    W, H = size
    ang = np.degrees(np.arccos(np.clip(mesh.face_normals @ cam, -1, 1)))
    cls = np.where(ang <= SEEN_DEG, 1, np.where(ang >= UNSEEN_DEG, 2, 3))
    uv = np.asarray(mesh.visual.uv, dtype=np.float64)
    px = np.stack([uv[:, 0] * (W - 1), (1.0 - uv[:, 1]) * (H - 1)], axis=-1)[mesh.faces]  # (F, 3, 2)
    img = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(img)
    for want in (3, 2, 1):  # later draws win: seen last
        for k in np.nonzero(cls == want)[0]:
            dr.polygon([tuple(p) for p in px[k]], fill=want)
    return np.asarray(img)


def _texture_image(mesh):
    mat = getattr(mesh.visual, "material", None)
    img = getattr(mat, "baseColorTexture", None) or getattr(mat, "image", None)
    return mat, img


def load_crop_pixels(d: Path) -> tuple[np.ndarray, str]:
    """Object pixels (N, 3) uint8 and a note on where they came from: the enhanced input + SAM 2.1 mask if present, else the
    plain crop's central half."""
    from PIL import Image

    obj_dir = d.parent
    v2, m2 = obj_dir / "input_v2.jpg", obj_dir / "mask_v2.png"
    if v2.is_file() and m2.is_file():
        rgb = np.asarray(Image.open(v2).convert("RGB"))
        mask = np.asarray(Image.open(m2).convert("L").resize((rgb.shape[1], rgb.shape[0]))) > 127
        if mask.any():
            return rgb[mask], "input_v2.jpg + mask_v2.png"
    p = obj_dir / "input_v2.jpg" if v2.is_file() else obj_dir / "input.jpg"
    if not p.is_file():
        raise FileNotFoundError("no crop next to the model")
    rgb = np.asarray(Image.open(p).convert("RGB"))
    h, w = rgb.shape[:2]
    return rgb[h // 4: h - h // 4, w // 4: w - w // 4].reshape(-1, 3), f"{p.name} centre half (no mask)"


def transfer(tex: np.ndarray, labels: np.ndarray, crop_px: np.ndarray) -> tuple[np.ndarray, dict]:
    """tex (H, W, 3) uint8 -> new uint8 texture plus stats."""
    cov = labels > 0
    seen, unseen = labels == 1, labels == 2
    rec: dict = {"luma_median_before": round(float(np.median(luma_u8(tex)[cov])), 1) if cov.any() else None,
                 "texels_covered": int(cov.sum()), "seen_fraction": round(float(seen.sum() / max(cov.sum(), 1)), 4),
                 "unseen_fraction": round(float(unseen.sum() / max(cov.sum(), 1)), 4)}
    if seen.sum() < 64 or len(crop_px) < 64:
        rec.update({"applied": False, "reason": "too few seen texels or crop pixels"})
        return tex, rec
    lab = rgb_to_lab(tex)
    tgt = rgb_to_lab(crop_px.reshape(-1, 1, 3)).reshape(-1, 3)
    ms, ss = lab[seen].mean(axis=0), np.maximum(lab[seen].std(axis=0), 1e-3)
    mt, st = tgt.mean(axis=0), np.maximum(tgt.std(axis=0), 1e-3)
    gain = np.clip(mt[0] / max(ms[0], 1e-3), *L_GAIN)
    out = lab.copy()
    out[..., 0] = (lab[..., 0] - ms[0]) * float(np.clip(st[0] / ss[0], *L_GAIN)) + ms[0] * gain
    for c in (1, 2):
        out[..., c] = (lab[..., c] - ms[c]) * float(np.clip(st[c] / ss[c], *CHROMA_STD)) + mt[c]
    out[..., 0] = np.clip(out[..., 0], 0, 100)
    out[..., 1:] = np.clip(out[..., 1:], -110, 110)
    # unseen faces that came out much darker than the seen part: blend toward the seen median colour
    med = np.median(out[seen], axis=0)
    dark = unseen & (out[..., 0] < DARK_RATIO * med[0])
    out[dark] = (1 - BLEND) * out[dark] + BLEND * med
    res = lab_to_rgb(out)
    rec.update({"applied": True, "luma_median_after": round(float(np.median(luma_u8(res)[cov])), 1), "unseen_filled_fraction": round(float(dark.sum() / max(cov.sum(), 1)), 4),
                "lab_seen_mean": [round(float(v), 2) for v in ms], "lab_target_mean": [round(float(v), 2) for v in mt], "l_gain": round(float(gain), 3),
                "lab_std_ratio": [round(float(v), 3) for v in st / ss], "median_seen_lab": [round(float(v), 2) for v in med]})
    return res, rec


def apply_dir(d: Path, *, now=None, base: Path | None = None) -> dict:
    """Texture v2 for the model in `d` (fit.json + fitted.glb there). Keeps the plain fit as fitted_v1.glb.
    `base`: start from this GLB (the multi-view bake) instead of fitted_v1.glb; the result is still written to fitted.glb."""
    import trimesh
    from PIL import Image
    from .common import read_json, write_json, write_private
    from .fit import export_glb, load_geometries

    fit = read_json(d / "fit.json")
    if not fit:
        raise ValueError(f"{d}: no fit.json")
    v1 = d / "fitted_v1.glb"
    if not v1.is_file():
        if not (d / "fitted.glb").is_file():
            raise ValueError(f"{d}: no fitted.glb")
        shutil.copyfile(d / "fitted.glb", v1)
    meshes = load_geometries(base or v1)
    crop_px, src = load_crop_pixels(d)
    cam = camera_dir(fit)
    recs, changed = [], False
    for m in meshes:
        mat, img = _texture_image(m)
        if img is None or getattr(m.visual, "kind", None) != "texture" or getattr(m.visual, "uv", None) is None:
            recs.append({"applied": False, "reason": "no baked texture / UVs"})
            continue
        arr = np.asarray(img.convert("RGB"))
        labels = face_labels(m, cam, (arr.shape[1], arr.shape[0]))
        new, rec = transfer(arr, labels, crop_px)
        recs.append(rec)
        if rec["applied"]:
            mat.baseColorTexture = Image.fromarray(new)
            changed = True
    glb = export_glb(meshes) if changed else (base or v1).read_bytes()
    write_private(d / "fitted.glb", glb)
    first = next((r for r in recs if r.get("applied")), recs[0] if recs else {})
    fit["texture_v2"] = {**first, "crop_source": src, "camera_dir": [round(float(v), 4) for v in cam], "thresholds_deg": {"seen": SEEN_DEG, "unseen": UNSEEN_DEG},
                         "meshes": len(recs), "applied_meshes": sum(1 for r in recs if r.get("applied"))}
    fit["fitted_bytes"] = len(glb)
    write_json(d / "fit.json", fit)
    return fit["texture_v2"]
