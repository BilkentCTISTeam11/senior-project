"""Directory-level glue for the multi-view texture: GEN photos on disk -> baked fitted.glb, flat proxies, overlays.

Layout per object (<gen>/<room>/<object>/): views/gen-<i>.jpg + gen-<i>.json (the crop's meta), views/mask-<i>.png (SAM 2.1,
cached), views/overlay.jpg (model over the best photo), multiview.json (coverage and per-view decisions).
"""
from __future__ import annotations

import hashlib
import io
import time
from pathlib import Path

import numpy as np

from ..paths import ensure_private_dir
from . import multiview as MV
from .common import call_dir, read_json, room_dir, write_json, write_private
from .fullplan import SAM3, rect_of


def views_dir(room_id: str, object_id: str) -> Path:
    return ensure_private_dir(room_dir(room_id) / object_id / "views")


def fetch_views(room_id: str, o: dict, crops) -> int:
    """Download the object's GEN photos (sha256-checked against the database row) into views/. Returns how many are on disk."""
    d = views_dir(room_id, o["object_id"])
    n = 0
    for v in o["views"]:
        jp, mp = d / f"gen-{v['index']}.jpg", d / f"gen-{v['index']}.json"
        if jp.is_file() and hashlib.sha256(jp.read_bytes()).hexdigest() == v["sha256"] and mp.is_file():
            n += 1
            continue
        body = crops.get(v["key"])
        if hashlib.sha256(body).hexdigest() != v["sha256"]:
            raise RuntimeError(f"GEN crop {v['index']} of {o['object_id'][:8]}: sha256 differs from the database row")
        write_private(jp, body)
        write_json(mp, {**(v.get("meta") or {}), "index": v["index"], "quadrant": v["quadrant"]})
        n += 1
    return n


def default_mask_fn(rgb: np.ndarray, box: list[float], point: list[float]) -> np.ndarray:
    from .enhance import clean_mask, sam2_mask

    return clean_mask(sam2_mask(rgb, box, point))


def load_views(room_id: str, o: dict, *, mask_fn=None, notes: list | None = None) -> list[MV.View]:
    from PIL import Image

    d = views_dir(room_id, o["object_id"])
    out = []
    for v in o["views"]:
        meta = read_json(d / f"gen-{v['index']}.json")
        jp = d / f"gen-{v['index']}.jpg"
        if not meta or not jp.is_file():
            continue
        if meta.get("fitApplied") is False:  # pose still in the live ARKit frame, room in the processed frame: skip
            if notes is not None:
                notes.append(f"gen-{v['index']}: fitApplied false, pose not in the room frame; view not projected")
            continue
        try:
            img = np.asarray(Image.open(jp).convert("RGB"))
            mask = _mask_for(d, v["index"], img, meta, mask_fn or default_mask_fn)
            out.append(MV.view_from_meta(meta, img, meta.get("frame"), mask, f"gen-{v['index']}"))
        except (KeyError, ValueError, TypeError) as ex:  # no/odd camera metadata: this photo cannot be projected
            if notes is not None:
                notes.append(f"gen-{v['index']}: {type(ex).__name__}: {ex}"[:160])
    return out


def _mask_for(d: Path, index: int, img: np.ndarray, meta: dict, mask_fn) -> np.ndarray | None:
    from PIL import Image

    p = d / f"mask-{index}.png"
    if p.is_file():
        return np.asarray(Image.open(p).convert("L")) > 127
    rect = rect_of(meta)
    H, W = img.shape[:2]
    if rect is None:
        return None
    x, y, w, h = rect
    box = [x * W, y * H, (x + w) * W, (y + h) * H]
    try:
        m = np.asarray(mask_fn(img, box, [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])).astype(bool)
    except Exception:
        return None  # SAM 2.1 unavailable: no IoU check, no mask gate for this view
    if m.shape != (H, W) or not (0.002 < m.mean() < 0.98):
        return None
    write_private(p, _png(m))
    return m


def _png(mask: np.ndarray) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray(mask.astype(np.uint8) * 255, "L").save(buf, "PNG")
    return buf.getvalue()


def _tex_of(mesh):
    mat = getattr(mesh.visual, "material", None)
    return mat, getattr(mat, "baseColorTexture", None) or getattr(mat, "image", None)


def _set_tex(mat, arr: np.ndarray) -> None:
    from PIL import Image

    img = Image.fromarray(arr)
    if hasattr(mat, "baseColorTexture"):
        mat.baseColorTexture = img
    else:
        mat.image = img


def _bounds(meshes) -> np.ndarray:
    allv = np.vstack([m.vertices for m in meshes])
    return np.array([allv.min(axis=0), allv.max(axis=0)])


def _best_view(views: list[MV.View], report: dict, prefer: str | None) -> MV.View | None:
    used = {r["name"]: r.get("texels_used", 0) for r in report["views"] if not r.get("rejected")}
    pool = [v for v in views if v.name in used]
    if not pool:
        return None
    if prefer and any(v.name == prefer for v in pool):
        return next(v for v in pool if v.name == prefer)
    return max(pool, key=lambda v: used[v.name])


def texture_sam_object(room_id: str, o: dict, d: Path, views: list[MV.View], *, ctx="auto", clock=time.time) -> dict:
    """Multi-view bake onto the fitted SAM 3D model in `d`, then the texture v2 colour layer; writes the overlay. Returns the report."""
    from .fit import export_glb, load_geometries
    from .texture import apply_dir

    t0 = clock()
    src = d / "fitted_v1.glb" if (d / "fitted_v1.glb").is_file() else d / "fitted.glb"
    meshes = load_geometries(src)
    textures, idxs = [], []
    for i, m in enumerate(meshes):
        mat, img = _tex_of(m)
        if getattr(m.visual, "uv", None) is None or mat is None:
            continue
        textures.append(np.asarray(img.convert("RGB")) if img is not None else MV.solid_texture((128, 128, 128)))
        idxs.append(i)
    rep: dict = {"object_id": o["object_id"], "category": o["category"], "source": "SAM3D"}
    if not idxs or not views:
        rep.update({"applied": False, "reason": "model has no UVs / material to bake into" if not idxs else "no usable GEN view loaded", "coverage": 0.0})
        try:
            apply_dir(d)
        except (FileNotFoundError, ValueError):
            pass
        write_json(room_dir(room_id) / o["object_id"] / "multiview.json", rep)
        return rep
    sub = [meshes[i] for i in idxs]
    M = MV.object_matrix(o["pose"], o["box"], _bounds(meshes))
    res = MV.bake(sub, textures, M, views, ctx=ctx)
    rep.update(res.report)
    if res.report["views_used"] == 0:
        rep.update({"applied": False, "reason": "no view passed the checks"})
        try:
            apply_dir(d)  # the plain texture v2 colour layer from the SAM crop, as before
        except FileNotFoundError:
            pass
    else:
        for m, tex in zip(sub, res.textures):
            _set_tex(_tex_of(m)[0], tex)
        write_private(d / "fitted_mv.glb", export_glb(meshes))
        try:
            apply_dir(d, base=d / "fitted_mv.glb")
        except FileNotFoundError:
            write_private(d / "fitted.glb", (d / "fitted_mv.glb").read_bytes())
        rep["applied"] = True
    best = _best_view(views, rep, "gen-%s" % o.get("crop_index"))
    if best is not None and rep.get("applied"):
        write_overlay(room_id, o, d, best, ctx)
        rep["overlay"] = "overlay.jpg"
        rep["overlay_view"] = best.name
    rep["seconds"] = round(clock() - t0, 3)
    write_json(room_dir(room_id) / o["object_id"] / "multiview.json", rep)
    fit = read_json(d / "fit.json") or {}
    fit["multiview"] = {k: rep.get(k) for k in ("applied", "coverage", "views_used", "views_total", "renderer", "exposure_method")}
    write_json(d / "fit.json", fit)
    return rep


def write_overlay(room_id: str, o: dict, d: Path, view: MV.View, ctx) -> None:
    from PIL import Image
    from .fit import load_geometries

    meshes = [m for m in load_geometries(d / "fitted.glb") if getattr(m.visual, "uv", None) is not None]
    if not meshes:
        return
    texs = [np.asarray((_tex_of(m)[1]).convert("RGB")) if _tex_of(m)[1] is not None else MV.solid_texture((128, 128, 128)) for m in meshes]
    M = MV.object_matrix(o["pose"], o["box"], _bounds(load_geometries(d / "fitted.glb")))
    img = MV.overlay(meshes, texs, M, view, ctx=ctx)
    buf = io.BytesIO()
    Image.fromarray(img).save(buf, "JPEG", quality=88)
    write_private(views_dir(room_id, o["object_id"]) / "overlay.jpg", buf.getvalue())


def flat_object(room_id: str, o: dict, views: list[MV.View], *, ctx="auto", clock=time.time, now=time.time) -> dict:
    """Textured flat proxy for rugs, curtains, wall art and mirrors: a box with the photos projected on it. Written where `gen place`
    looks for the SAM 3D result of the object (fitted.glb + fit.json)."""
    import trimesh
    from .fit import export_glb

    t0 = clock()
    b = o["box"]
    mesh = MV.proxy_box(b["w"], b["h"], b["d"])
    base_rgb = (128, 128, 128)
    for v in views:
        region = v.mask if v.mask is not None and v.mask.any() else None
        px = v.image[region] if region is not None else v.image[v.image.shape[0] // 4: -v.image.shape[0] // 4, v.image.shape[1] // 4: -v.image.shape[1] // 4].reshape(-1, 3)
        base_rgb = tuple(int(c) for c in np.median(px, axis=0))
        break
    mat = trimesh.visual.material.PBRMaterial(baseColorTexture=None, metallicFactor=0.0, roughnessFactor=0.85)
    mesh.visual = trimesh.visual.TextureVisuals(uv=np.asarray(mesh.visual.uv), material=mat)
    M = MV.object_matrix(o["pose"], b, mesh.bounds)
    res = MV.bake([mesh], [MV.solid_texture(base_rgb, 512)], M, views, ctx=ctx)
    _set_tex(mat, res.textures[0])
    glb = export_glb([mesh])
    d = call_dir(room_id, o["object_id"], SAM3, "v2")
    write_private(d / "fitted.glb", glb)
    fit = {"fit": "BOX", "source": "FLAT_PROXY", "reason": o.get("flat_reason"), "aspect_error": {"w": 0.0, "h": 0.0, "d": 0.0}, "fitted_tris": int(len(mesh.faces)),
           "fitted_bytes": len(glb), "texture_kind": "baked texture", "fitted_at": now(), "fit_s": 0.0, "phi_deg": 0.0, "yaw_override_deg": 0, "multiview": {
               k: res.report.get(k) for k in ("coverage", "views_used", "views_total", "renderer", "exposure_method")}}
    write_json(d / "fit.json", fit)
    rep = {"object_id": o["object_id"], "category": o["category"], "source": "FLAT_PROXY", "applied": res.report["views_used"] > 0, **res.report}
    best = _best_view(views, rep, "gen-%s" % o.get("crop_index"))
    if best is not None:
        write_overlay(room_id, o, d, best, ctx)
        rep["overlay"], rep["overlay_view"] = "overlay.jpg", best.name
    rep["seconds"] = round(clock() - t0, 3)
    write_json(room_dir(room_id) / o["object_id"] / "multiview.json", rep)
    return rep
