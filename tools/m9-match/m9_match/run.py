"""`run --room <id>`: read a saved room, apply gates, embed crops, rank, write runs/<roomId>/report.json (spec C5)."""
from __future__ import annotations

import io
import json
import os
import re
import time
from pathlib import Path

import numpy as np

from . import catalog, engine, imagejob
from .colour import DominantColour
from .embed import EmbeddingStore, l2_normalise
from .paths import data_root, ensure_private_dir
from .roomdata import RoomData

REPORT_NAME = "report.json"
SAFE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")


def runs_dir(room_id: str) -> Path:
    if not SAFE.match(room_id):
        raise ValueError("unsafe room id")
    return ensure_private_dir(data_root() / "runs" / room_id)


def thresholds_path() -> Path:
    return data_root() / "thresholds.json"


def tight_crop(img, box):
    """box: meta.boxInCrop as {x,y,w,h} or [x,y,w,h], normalised to the crop. Anything unusable -> the whole crop."""
    try:
        if isinstance(box, dict):
            x, y, w, h = (float(box[k]) for k in ("x", "y", "w", "h")) if "w" in box else (float(box["x"]), float(box["y"]), float(box["width"]), float(box["height"]))
        else:
            x, y, w, h = (float(v) for v in box)
    except (KeyError, TypeError, ValueError):
        return img
    W, H = img.size
    l, t, r, b = max(0, int(x * W)), max(0, int(y * H)), min(W, int(np.ceil((x + w) * W))), min(H, int(np.ceil((y + h) * H)))
    if r - l < 16 or b - t < 16:
        return img
    return img.crop((l, t, r, b))


def colours_from_features(path: Path | None = None) -> dict[str, DominantColour]:
    """Per product: the dominant colour of the first (lowest image_id order of appearance) non-low-confidence image, else the first."""
    path = path or (data_root() / "features" / "images.jsonl")
    best: dict[str, tuple[bool, DominantColour]] = {}
    if not Path(path).is_file():
        return {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        d = json.loads(line)
        c = d["colour"]
        dc = DominantColour(
            lab=tuple(c["lab"]), hex=c["hex"], chroma=c["chroma"], achromatic=c["achromatic"], lightness_class=c["lightness_class"],
            share=c["share"], background_fraction=c["background_fraction"], clusters=[tuple(x) for x in c["clusters"]],
            low_confidence=c.get("low_confidence", False), low_confidence_reason=c.get("low_confidence_reason", ""),
            background_lab=None if c.get("background_lab") is None else tuple(c["background_lab"]),
        )
        pid = d["product_id"]
        cur = best.get(pid)
        if cur is None or (cur[1].low_confidence and not dc.low_confidence):
            best[pid] = (True, dc)
    return {pid: dc for pid, (_, dc) in best.items()}


def run_room(
    room: RoomData,
    *,
    catalog_conn,
    crop_source,
    backend,
    store: EmbeddingStore,
    open_image=None,
    thresholds: engine.Thresholds | None = None,
    colours: dict | None = None,
    slug_map: dict | None = None,
    out_dir: Path | None = None,
    k: int = 5,
    now=time.time,
) -> dict:
    from PIL import Image

    out_dir = out_dir or runs_dir(room.room_id)
    slug_map = slug_map if slug_map is not None else catalog.capture_slug_map()
    colours = colours if colours is not None else colours_from_features()
    objects = [o for o in room.document.get("capturedObjects", []) if o.get("visible", True)]
    by_obj: dict[str, list] = {}
    for c in room.crops:
        by_obj.setdefault(c.object_ref, []).append(c)

    backend.load()
    meta = store.meta() or {}
    version = backend.version()
    cand_cache: dict[str, list] = {}
    gallery_rows, gallery_mat = store.load()
    report_objects, skipped = [], []
    for obj in objects:
        crops = sorted(by_obj.get(str(obj.get("id")), []), key=lambda c: c.index)
        if not crops:
            skipped.append({"object_id": obj.get("id"), "category": obj.get("category"), "reason": "no crops"})
            continue
        slug = catalog.slug_for_capture_key(str(obj.get("category", "")), slug_map)
        cands = []
        if slug:
            if slug not in cand_cache:
                cand_cache[slug] = catalog.fetch_candidates(catalog_conn, slug)
            cands = cand_cache[slug]
        # save crops for the label page, embed them tightly
        odir = ensure_private_dir(Path(out_dir) / "crops" / str(obj["id"]))
        imgs, bins, files = [], [], []
        for c in crops:
            body = crop_source.get(c.storage_key)
            if hashlib_sha(body) != c.sha256:
                raise RuntimeError(f"crop {c.storage_key}: sha256 differs from the database row")
            fn = f"{c.index}.jpg"
            (odir / fn).write_bytes(body)
            im = Image.open(io.BytesIO(body))
            im.load()
            imgs.append(tight_crop(im.convert("RGB"), (c.meta or {}).get("boxInCrop")))
            bins.append(c.azimuth_bin)
            files.append({"index": c.index, "file": f"crops/{obj['id']}/{fn}", "azimuth_bin": c.azimuth_bin})
        vecs = l2_normalise(backend.embed_images(imgs))
        pids = {c.product_id for c in cands}
        sel = [(r, i) for i, r in enumerate(gallery_rows) if r.product_id in pids]
        g_mat = gallery_mat[[i for _, i in sel]] if sel else np.zeros((0, vecs.shape[1]), dtype=np.float32)
        g_pids = [r.product_id for r, _ in sel]
        res = engine.match_object(
            obj, slug=slug, crop_vecs=vecs, azimuth_bins=bins, candidates=[c for c in cands if c.product_id in set(g_pids)] if sel else [],
            gallery=g_mat, gallery_pids=g_pids, colours=colours, thresholds=thresholds, k=k,
        )
        res["n_candidates_without_embeddings"] = len(cands) - len({c.product_id for c in cands if c.product_id in set(g_pids)})
        res["crops"] = files
        reps = {}
        for r, _ in sel:
            reps.setdefault(r.product_id, []).append((r.sort_order, r.image_id))
        for cand in res["candidates"]:
            cand["image_ids"] = [iid for _, iid in sorted(reps.get(cand["product_id"], []))]
        report_objects.append(res)

    report = {
        "room_id": room.room_id,
        "engine_version": engine.ENGINE_VERSION,
        "created_at": now(),
        "model": version,
        "model_meta": {k2: meta.get(k2) for k2 in ("model_id", "revision", "dim")},
        "thresholds": None if thresholds is None else {"t1": thresholds.t1, "m": thresholds.m, "version": thresholds.version},
        "n_objects": len(objects),
        "n_matched_objects": len(report_objects),
        "skipped_objects": skipped,
        "objects": report_objects,
    }
    path = Path(out_dir) / REPORT_NAME
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(report, indent=2, ensure_ascii=False, default=float), encoding="utf-8")
    os.replace(tmp, path)
    return report


def hashlib_sha(body: bytes) -> str:
    import hashlib

    return hashlib.sha256(body).hexdigest()
