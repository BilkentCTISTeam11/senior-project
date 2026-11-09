"""Thumbnails: download (Sketchfab media CDN, 720 px wide JPEG), prepare for embedding, SigLIP 2 / DINOv2 vectors with the catalogue's pinned
revisions, dominant colour. Vectors live in ~/m9-match-data/objaverse/embeddings/<model>/ (EmbeddingStore layout; uid = image_id = product_id).

Preparation (documented because it differs from the catalogue photos): Sketchfab thumbnails are 16:9 with the object in the middle on a
studio backdrop. The object is tight-cropped with the same border-background separation the catalogue colour code uses (only when it
finds a clear background), with a 6 % margin, then letterboxed onto the neutral background so that neither model squashes the aspect."""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from ..colour import dominant_colour
from ..embed import EmbeddingStore, NEUTRAL_BG, letterbox_square, make_backend
from ..gen.common import write_private
from ..paths import data_root, ensure_private_dir
from . import fetch

MAX_THUMB_BYTES = 3 * 10**6
MARGIN = 0.06


def thumb_dir(root: Path) -> Path:
    return ensure_private_dir(root / "thumbs")


def load_candidates(root: Path) -> list[dict]:
    p = root / "candidates.jsonl"
    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]


def _valid_image(path: Path) -> bool:
    from PIL import Image

    try:
        with Image.open(path) as im:
            im.verify()
        with Image.open(path) as im:
            return im.format in ("JPEG", "PNG") and min(im.size) >= 32
    except Exception:
        return False


def download_thumbs(root: Path, recs: list[dict], *, workers: int = 3, interval: float = 0.25, limit: int | None = None, out=print) -> dict:
    """Resumable. thumbs/<uid>.jpg + thumbs/index.jsonl ({uid, status, sha256, bytes}). Stops after 15 consecutive failures."""
    tdir = thumb_dir(root)
    idx_path = tdir / "index.jsonl"
    done: dict[str, dict] = {}
    if idx_path.is_file():
        for line in idx_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                done[d["uid"]] = d
    todo = [r for r in recs if r["uid"] not in done and fetch.UID_RE.match(r["uid"]) and fetch.THUMB_RE.match(r["thumb_url"])]
    if limit is not None:
        todo = todo[:limit]
    guard = fetch.DiskGuard(root)
    lock = threading.Lock()
    state = {"fail_run": 0, "ok": 0, "bad": 0, "stop": False}
    idx = open(idx_path, "a", encoding="utf-8")

    def one(r):
        if state["stop"]:
            return
        dest = tdir / f"{r['uid']}.jpg"
        row = {"uid": r["uid"], "status": "ok", "sha256": "", "bytes": 0}
        try:
            n = fetch.download(r["thumb_url"], dest, guard=guard, max_bytes=MAX_THUMB_BYTES, interval=interval)
            if not _valid_image(dest):
                dest.unlink(missing_ok=True)
                row["status"] = "invalid_image"
            else:
                row["bytes"], row["sha256"] = n, hashlib.sha256(dest.read_bytes()).hexdigest()
        except fetch.Missing as ex:
            row["status"] = f"missing_{ex}"
        except RuntimeError as ex:
            if "disk cap" in str(ex):
                state["stop"] = True
            row["status"] = f"error: {str(ex)[:120]}"
        with lock:
            if row["status"] == "ok":
                state["ok"] += 1
                state["fail_run"] = 0
            else:
                state["bad"] += 1
                state["fail_run"] += 1
                if state["fail_run"] >= 15:
                    state["stop"] = True
            if not row["status"].startswith("error"):
                idx.write(json.dumps(row) + "\n")
                idx.flush()
            n_done = state["ok"] + state["bad"]
            if n_done % 250 == 0:
                out(f"thumbnails {n_done}/{len(todo)} (ok {state['ok']}, not ok {state['bad']}), disk {guard.used() / 1e6:.0f} MB")

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(one, todo))
    idx.close()
    return {"requested": len(todo), "ok": state["ok"], "not_ok": state["bad"], "stopped_early": state["stop"], "disk_bytes": guard.used()}


def thumb_ok_uids(root: Path) -> set[str]:
    p = thumb_dir(root) / "index.jsonl"
    out = set()
    if p.is_file():
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                if d.get("status") == "ok" and (thumb_dir(root) / f"{d['uid']}.jpg").is_file():
                    out.add(d["uid"])
    return out


BBOX_BG_THRESHOLD = 22.0   # looser than the catalogue colour code (10): studio backdrops are vignetted gradients
BBOX_MIN_RING_AGREEMENT = 0.6
BBOX_FG_RANGE = (0.01, 0.9)  # object share of the frame outside which no crop is made (nothing found / everything found)


def object_bbox(img) -> tuple[float, float, float, float] | None:
    """Normalised (l, t, r, b) of the object on a studio backdrop: pixels that differ from the border colour or are not connected to
    the border. None when the border is not one backdrop colour or nothing/everything is left. Unlike colour.foreground_mask a small
    object (< 15 % of the frame) is accepted, because thumbnails often show the object small."""
    from ..colour import _border_connected, _prepare, _ring, srgb_to_lab

    rgb, _alpha = _prepare(img.convert("RGB"))
    h, w, _ = rgb.shape
    lab = srgb_to_lab(rgb)
    ring = _ring((h, w), 3)
    bg = np.median(lab[ring], axis=0)
    if (np.linalg.norm(lab[ring] - bg, axis=1) <= BBOX_BG_THRESHOLD).mean() < BBOX_MIN_RING_AGREEMENT:
        return None
    fg = ~_border_connected(np.linalg.norm(lab - bg, axis=-1) <= BBOX_BG_THRESHOLD)
    if not (BBOX_FG_RANGE[0] <= fg.mean() <= BBOX_FG_RANGE[1]):
        return None
    cols, rows = np.where(fg.sum(axis=0) >= 2)[0], np.where(fg.sum(axis=1) >= 2)[0]
    if not len(cols) or not len(rows):
        return None
    return cols.min() / w, rows.min() / h, (cols.max() + 1) / w, (rows.max() + 1) / h


def prepare_for_embedding(img):
    """PIL image -> square RGB PIL image (see module doc)."""
    rgb = img.convert("RGB")
    bb = object_bbox(rgb)
    if bb is not None:
        l, t, r, b = bb
        mx, my = (r - l) * MARGIN, (b - t) * MARGIN
        W, H = rgb.size
        box = (max(0, int((l - mx) * W)), max(0, int((t - my) * H)), min(W, int(np.ceil((r + mx) * W))), min(H, int(np.ceil((b + my) * H))))
        if box[2] - box[0] >= 32 and box[3] - box[1] >= 32:
            rgb = rgb.crop(box)
    return letterbox_square(rgb, side=448, fill=NEUTRAL_BG)


def read_thumb(root: Path, uid: str):
    from PIL import Image

    im = Image.open(thumb_dir(root) / f"{uid}.jpg")
    im.load()
    return im


def pinned_revision(model_key: str) -> dict:
    meta = json.loads((data_root() / "embeddings" / model_key / "meta.json").read_text())
    return meta


def embed_thumbs(root: Path, recs: list[dict], *, models=("siglip2", "dinov2"), device: str | None = None, batch_size: int = 16, backend_factory=make_backend,
                 limit: int | None = None, out=print) -> dict:
    """Embeds every kept thumbnail that has no vector yet, with the revision the catalogue store pinned. Colour is computed once."""
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    ok = thumb_ok_uids(root)
    shas = {}
    for line in (thumb_dir(root) / "index.jsonl").read_text(encoding="utf-8").splitlines():
        if line.strip():
            d = json.loads(line)
            shas[d["uid"]] = d.get("sha256", "")
    todo_all = [r for r in recs if r["uid"] in ok]
    # colour first (cheap, no model): colours.jsonl {uid: DominantColour json}
    cpath = root / "colours.jsonl"
    have_c = {json.loads(l)["uid"] for l in cpath.read_text().splitlines() if l.strip()} if cpath.is_file() else set()
    with open(cpath, "a", encoding="utf-8") as f:
        for r in todo_all:
            if r["uid"] in have_c:
                continue
            try:
                dc = dominant_colour(prepare_for_embedding(read_thumb(root, r["uid"])))
                f.write(json.dumps({"uid": r["uid"], "colour": dc.to_json()}) + "\n")
            except Exception as ex:
                f.write(json.dumps({"uid": r["uid"], "colour": None, "error": str(ex)[:80]}) + "\n")
    summary = {}
    for key in models:
        pin = pinned_revision(key)
        backend = backend_factory(key, revision=pin["revision"], device=device)
        store = EmbeddingStore(key, root=root / "embeddings")
        version = f"{pin['model_id']}@{pin['revision']}"
        todo = [r for r in todo_all if not store.has(r["uid"], shas.get(r["uid"], ""), version)]
        if limit is not None:
            todo = todo[:limit]
        if not todo:
            summary[key] = {"embedded": 0, "already": len(todo_all), "version": version}
            continue
        backend.load()
        loaded = getattr(getattr(getattr(backend, "_model", None), "config", None), "_commit_hash", None)
        if loaded is not None and loaded != pin["revision"]:
            raise RuntimeError(f"{key}: loaded revision {loaded} differs from the catalogue store's {pin['revision']}")
        if backend.dim != pin["dim"]:
            raise RuntimeError(f"{key}: dim {backend.dim} differs from the catalogue store's {pin['dim']}")
        store.write_meta(backend)
        t0 = time.time()
        for i in range(0, len(todo), batch_size):
            chunk = todo[i:i + batch_size]
            imgs = [prepare_for_embedding(read_thumb(root, r["uid"])) for r in chunk]
            vecs = backend.embed_images(imgs)
            store.add([{"image_id": r["uid"], "product_id": r["uid"], "category_slug": r["capture"], "sort_order": 0, "sha256": shas.get(r["uid"], "")} for r in chunk], vecs, version)
            if (i // batch_size) % 20 == 0:
                out(f"{key}: {i + len(chunk)}/{len(todo)}  {time.time() - t0:.0f}s")
        summary[key] = {"embedded": len(todo), "version": version, "device": backend.device, "seconds": round(time.time() - t0, 1)}
    return summary
