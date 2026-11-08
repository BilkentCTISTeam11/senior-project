"""Crops of the room's objects, keyed by KIND and index (MATCH-0.jpg, GEN-0.jpg) so the two kinds can never overwrite each other.

Sources, in order: the trial's own cache, the generation cache (<data>/gen/<room>/<object>/views/gen-<i>.jpg), the loopback
bucket (read-only GET, sha256 checked against the database row). Photos are copied only inside ~/m9-match-data; nothing is uploaded.
"""
from __future__ import annotations

import hashlib
import io
import json
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..embed import l2_normalise
from ..paths import data_root, ensure_private_dir
from ..run import tight_crop
from ..gen.common import write_private

SAFE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")


def crop_name(kind: str, index: int) -> str:
    if not re.fullmatch(r"[A-Z]{2,8}", kind or ""):
        raise ValueError(f"bad crop kind {kind!r}")
    return f"{kind}-{int(index)}.jpg"


@dataclass
class CropItem:
    object_id: str
    kind: str
    index: int
    path: Path
    sha256: str
    box: object  # normalised (x, y, w, h) as found in the crop meta, or None
    azimuth_bin: int
    origin: str  # trial-cache | gen-cache | bucket

    @property
    def key(self) -> str:
        """Cache key: object, kind-index, image hash AND the crop box (a changed box changes the tight crop and so the vector)."""
        box = hashlib.sha1(json.dumps(self.box, sort_keys=True, default=str).encode()).hexdigest()[:8]
        return f"{self.object_id}|{crop_name(self.kind, self.index)}|{self.sha256[:12]}|{box}"


def box_of(meta: dict | None):
    m = meta or {}
    return m.get("boxInCrop") if m.get("boxInCrop") is not None else m.get("objectRectInCrop")


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def collect_crops(room, trial_dir: Path, *, gen_dir: Path | None = None, s3=None) -> tuple[dict[str, list[CropItem]], list[str]]:
    """-> ({object_id: [CropItem sorted by kind, index]}, warnings). A crop that cannot be obtained is skipped with a warning."""
    if not SAFE.match(room.room_id):
        raise ValueError("unsafe room id")
    gen_dir = gen_dir if gen_dir is not None else data_root() / "gen" / room.room_id
    out: dict[str, list[CropItem]] = {}
    warnings: list[str] = []
    for c in sorted(room.crops, key=lambda c: (c.object_ref, c.kind, c.index)):
        if not SAFE.match(c.object_ref):
            warnings.append(f"skipped crop of unsafe object ref {c.object_ref!r}")
            continue
        name = crop_name(c.kind, c.index)
        dest_dir = ensure_private_dir(trial_dir / "crops" / c.object_ref)
        dest = dest_dir / name
        body, origin = None, ""
        if dest.is_file() and _sha(dest.read_bytes()) == c.sha256:
            origin = "trial-cache"
        else:
            local = gen_dir / c.object_ref / "views" / f"gen-{c.index}.jpg"
            if c.kind == "GEN" and local.is_file():
                b = local.read_bytes()
                if _sha(b) == c.sha256:
                    body, origin = b, "gen-cache"
            if body is None and s3 is not None:
                try:
                    b = s3.get(c.storage_key)
                    if _sha(b) != c.sha256:
                        raise RuntimeError("sha256 differs from the database row")
                    body, origin = b, "bucket"
                except Exception as ex:  # unreachable bucket, 404, bad hash: report and go on without this crop
                    warnings.append(f"{c.object_ref[:8]} {name}: {type(ex).__name__}: {ex}")
            if body is None:
                if not any(w.startswith(f"{c.object_ref[:8]} {name}") for w in warnings):
                    warnings.append(f"{c.object_ref[:8]} {name}: not in any local cache and no bucket access")
                continue
            write_private(dest, body)
        out.setdefault(c.object_ref, []).append(CropItem(c.object_ref, c.kind, c.index, dest, c.sha256, box_of(c.meta), c.azimuth_bin, origin))
    return out, warnings


def open_tight(item: CropItem):
    from PIL import Image

    im = Image.open(item.path)
    im.load()
    return tight_crop(im.convert("RGB"), item.box)


# ---------------------------------------------------------------- vectors (cached per crop sha256 and model version)


class VectorCache:
    """npz of {crop key: vector} per model, plus the zero-shot material text matrix. A cache hit never loads the model."""

    def __init__(self, trial_dir: Path, model_key: str, version: str):
        self.path = ensure_private_dir(trial_dir / "vectors") / f"{model_key}.npz"
        self.version = version
        self.vecs: dict[str, np.ndarray] = {}
        if self.path.is_file():
            try:  # a truncated or foreign file is just a cold cache
                with np.load(self.path, allow_pickle=False) as z:
                    if str(z["__version__"]) == version:
                        self.vecs = {k: z[k] for k in z.files if k != "__version__"}
            except Exception:
                self.vecs = {}

    def save(self) -> None:
        tmp = self.path.with_name(self.path.name + ".tmp.npz")
        np.savez(tmp, __version__=np.array(self.version), **self.vecs)
        tmp.replace(self.path)


def embed_crops(crops: dict[str, list[CropItem]], backend, cache: VectorCache, *, allow_compute: bool = True) -> dict[str, np.ndarray]:
    """-> {object_id: L2-normalised mean of its crop vectors}. Missing vectors are computed only when allow_compute."""
    todo = [(c, c.key) for items in crops.values() for c in items if c.key not in cache.vecs]
    if todo and allow_compute:
        backend.load()
        for i in range(0, len(todo), 8):
            chunk = todo[i:i + 8]
            vecs = l2_normalise(backend.embed_images([open_tight(c) for c, _ in chunk]))
            for (_, k), v in zip(chunk, vecs):
                cache.vecs[k] = v.astype(np.float32)
        cache.save()
    out = {}
    for oid, items in crops.items():
        vs = [cache.vecs[c.key] for c in items if c.key in cache.vecs]
        if vs:
            out[oid] = l2_normalise(np.mean(np.stack(vs), axis=0))
    return out


def crop_vectors(crops: dict[str, list[CropItem]], cache: VectorCache) -> dict[str, np.ndarray]:
    """Per-crop vectors for the material classifier: {object_id: (n, dim)}."""
    return {oid: np.stack([cache.vecs[c.key] for c in items if c.key in cache.vecs]) for oid, items in crops.items() if any(c.key in cache.vecs for c in items)}
