"""Embedding backends (SigLIP 2 base, DINOv2 base; Apache-2.0), file store and brute-force cosine search.

torch/transformers are imported lazily inside the backends only, so importing this module (and the tests, which inject a stub
backend) never needs the weights or the model dependencies.
"""
from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Protocol, Sequence

import numpy as np

from .paths import embeddings_root, ensure_private_dir

NEUTRAL_BG = (240, 240, 240)

MODEL_SPECS = {
    # key: (hugging face id, licence, expected dim from the config; re-confirmed on load)
    "siglip2": ("google/siglip2-base-patch16-224", "Apache-2.0", 768),
    "dinov2": ("facebook/dinov2-base", "Apache-2.0", 768),
}
APACHE_ONLY = {"Apache-2.0"}


def l2_normalise(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.float32)
    n = np.linalg.norm(x, axis=-1, keepdims=True)
    return x / np.maximum(n, 1e-12)


def prepare_product_image(img):
    """Product images on a neutral background (transparent areas are composited onto it); returns an RGB PIL image."""
    from PIL import Image

    if img.mode in ("RGBA", "LA") or "transparency" in img.info:
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, NEUTRAL_BG + (255,))
        bg.alpha_composite(rgba)
        return bg.convert("RGB")
    return img.convert("RGB")


DINO_SIDE = 224  # 16 x 16 patches of 14


def letterbox_square(img, side: int = DINO_SIDE, fill=NEUTRAL_BG):
    """Resize the longest side to `side` and pad the rest with the neutral background (no centre-crop, so nothing is cut off)."""
    from PIL import Image

    img = prepare_product_image(img)
    w, h = img.size
    scale = side / max(w, h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    canvas = Image.new("RGB", (side, side), fill)
    canvas.paste(img.resize((nw, nh), Image.BICUBIC), ((side - nw) // 2, (side - nh) // 2))
    return canvas


def coerce_features(out, expected_dim: int | None, *, attrs: Sequence[str], what: str):
    """Explicit handling of both return styles of get_*_features: a plain tensor, or a model-output object whose feature field
    is one of `attrs` (transformers 5). Asserts a 2-D result of the expected width."""
    t = out
    if not hasattr(out, "shape"):
        for a in attrs:
            v = getattr(out, a, None)
            if v is not None:
                t = v
                break
        else:
            raise TypeError(f"{what}: cannot find {list(attrs)} on {type(out).__name__}")
    if len(t.shape) != 2:
        raise ValueError(f"{what}: expected a 2-D feature tensor, got shape {tuple(t.shape)}")
    if expected_dim is not None and t.shape[1] != expected_dim:
        raise ValueError(f"{what}: expected dim {expected_dim}, got {t.shape[1]}")
    return t


class Backend(Protocol):
    key: str
    model_id: str
    revision: str | None
    dim: int | None
    device: str

    def load(self) -> None: ...
    def embed_images(self, images: Sequence) -> np.ndarray: ...
    def embed_texts(self, texts: Sequence[str]) -> np.ndarray: ...
    def version(self) -> str: ...


class TransformersBackend:
    """Base for backends loaded through transformers. Weights are fetched by from_pretrained on the first load()."""

    key = ""
    model_id = ""

    def __init__(self, revision: str | None = None, device: str | None = None):
        self.revision = revision
        self.requested_device = device
        self.device = "unloaded"
        self.dim: int | None = None
        self._model = None
        self._processor = None
        self._torch = None
        self.licence = MODEL_SPECS[self.key][1]

    def load(self) -> None:  # pragma: no cover - needs torch + weights
        if self._model is not None:
            return
        import torch
        from transformers import AutoModel, AutoProcessor

        self._torch = torch
        self.device = self.requested_device or ("mps" if torch.backends.mps.is_available() else "cpu")
        kwargs = {"revision": self.revision} if self.revision else {}
        self._processor = AutoProcessor.from_pretrained(self.model_id, **kwargs)
        self._model = AutoModel.from_pretrained(self.model_id, **kwargs).to(self.device).eval()
        commit = getattr(self._model.config, "_commit_hash", None)
        if not self.revision and commit:
            self.revision = commit
        self.dim = self._read_dim()
        self._probe()

    def _probe(self) -> None:  # pragma: no cover
        """Run one blank image through the model at load time so a wrong API or dimension fails here, not mid-run."""
        from PIL import Image

        v = self.embed_images([Image.new("RGB", (64, 48), NEUTRAL_BG)])
        if v.shape != (1, self.dim):
            raise RuntimeError(f"{self.model_id}: probe returned {v.shape}, expected (1, {self.dim})")

    def _read_dim(self) -> int:  # pragma: no cover
        raise NotImplementedError

    def version(self) -> str:
        return f"{self.model_id}@{self.revision or 'unpinned'}"

    def embed_images(self, images: Sequence) -> np.ndarray:  # pragma: no cover
        raise NotImplementedError

    def embed_texts(self, texts: Sequence[str]) -> np.ndarray:
        raise NotImplementedError(f"{self.key} has no text tower")



class SigLIP2Backend(TransformersBackend):
    key = "siglip2"
    model_id = MODEL_SPECS["siglip2"][0]

    def _read_dim(self) -> int:  # pragma: no cover
        return int(self._model.config.vision_config.hidden_size)

    def _probe(self) -> None:  # pragma: no cover
        super()._probe()
        t = self.embed_texts(["probe"])
        if t.shape != (1, self.dim):
            raise RuntimeError(f"{self.model_id}: text probe returned {t.shape}, expected (1, {self.dim})")

    def embed_images(self, images: Sequence) -> np.ndarray:  # pragma: no cover
        self.load()
        inputs = self._processor(images=[prepare_product_image(i) for i in images], return_tensors="pt").to(self.device)
        with self._torch.inference_mode():
            out = self._model.get_image_features(pixel_values=inputs["pixel_values"])
            feats = coerce_features(out, self.dim, attrs=("image_embeds", "pooler_output"), what="SigLIP 2 get_image_features")
        return l2_normalise(feats.float().cpu().numpy())

    def embed_texts(self, texts: Sequence[str]) -> np.ndarray:  # pragma: no cover
        self.load()
        inputs = self._processor(text=[t.lower() for t in texts], padding="max_length", max_length=64, return_tensors="pt").to(self.device)
        with self._torch.inference_mode():
            out = self._model.get_text_features(**{k: v for k, v in inputs.items() if k != "pixel_values"})
            feats = coerce_features(out, self.dim, attrs=("text_embeds", "pooler_output"), what="SigLIP 2 get_text_features")
        return l2_normalise(feats.float().cpu().numpy())


class DinoV2Backend(TransformersBackend):
    key = "dinov2"
    model_id = MODEL_SPECS["dinov2"][0]

    def _read_dim(self) -> int:  # pragma: no cover
        return int(self._model.config.hidden_size)

    def embed_images(self, images: Sequence) -> np.ndarray:  # pragma: no cover
        self.load()
        # letterbox to a square first; the processor then neither resizes nor centre-crops
        squares = [letterbox_square(i) for i in images]
        inputs = self._processor(images=squares, do_resize=False, do_center_crop=False, return_tensors="pt").to(self.device)
        with self._torch.inference_mode():
            out = self._model(pixel_values=inputs["pixel_values"])
        feats = out.pooler_output if getattr(out, "pooler_output", None) is not None else out.last_hidden_state[:, 0]
        coerce_features(feats, self.dim, attrs=(), what="DINOv2 CLS feature")
        return l2_normalise(feats.float().cpu().numpy())


BACKENDS = {"siglip2": SigLIP2Backend, "dinov2": DinoV2Backend}


def make_backend(key: str, revision: str | None = None, device: str | None = None) -> TransformersBackend:
    if key not in BACKENDS:
        raise KeyError(f"unknown model {key!r}; choose from {sorted(BACKENDS)}")
    return BACKENDS[key](revision=revision, device=device)


# ---------------------------------------------------------------- store


@dataclass
class IndexRow:
    image_id: str
    product_id: str
    category_slug: str
    sort_order: int
    sha256: str
    shard: str
    row: int
    embedding_model_version: str


class EmbeddingStore:
    """embeddings/<model>/ : shard-NNNN.npy (float32, rows L2-normalised), index.jsonl, meta.json, runs.jsonl."""

    def __init__(self, model_key: str, root: Path | None = None):
        self.dir = ensure_private_dir((root or embeddings_root()) / model_key)
        self.index_path = self.dir / "index.jsonl"
        self.meta_path = self.dir / "meta.json"
        self.runs_path = self.dir / "runs.jsonl"
        self.rows: dict[str, IndexRow] = {}
        if self.index_path.exists():
            for line in self.index_path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    r = IndexRow(**json.loads(line))
                    self.rows[r.image_id] = r  # last row wins

    def meta(self) -> dict | None:
        return json.loads(self.meta_path.read_text()) if self.meta_path.exists() else None

    def has(self, image_id: str, sha256: str, version: str) -> bool:
        r = self.rows.get(image_id)
        return r is not None and r.sha256 == sha256 and r.embedding_model_version == version

    def write_meta(self, backend: Backend) -> None:
        old = self.meta()
        if old and (old["model_id"] != backend.model_id or old["dim"] != backend.dim or old["revision"] != backend.revision):
            raise RuntimeError(
                f"{self.dir} holds {old['model_id']}@{old['revision']} dim {old['dim']}; "
                f"refusing to mix with {backend.model_id}@{backend.revision} dim {backend.dim}"
            )
        self.meta_path.write_text(
            json.dumps(
                {
                    "model_key": backend.key,
                    "model_id": backend.model_id,
                    "revision": backend.revision,
                    "dim": backend.dim,
                    "device": backend.device,
                    "licence": getattr(backend, "licence", None),
                    "created_at": (old or {}).get("created_at", time.time()),
                },
                indent=2,
            )
        )

    def _next_shard(self) -> str:
        n = len(list(self.dir.glob("shard-*.npy")))
        return f"shard-{n:04d}.npy"

    def add(self, meta_rows: list[dict], vectors: np.ndarray, version: str) -> None:
        """meta_rows: image_id, product_id, category_slug, sort_order, sha256 for each vector."""
        assert len(meta_rows) == len(vectors)
        if not len(vectors):
            return
        shard = self._next_shard()
        tmp = self.dir / (shard + ".tmp")
        with open(tmp, "wb") as f:
            np.save(f, np.asarray(vectors, dtype=np.float32))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.dir / shard)
        with open(self.index_path, "a", encoding="utf-8") as f:
            for i, m in enumerate(meta_rows):
                row = IndexRow(m["image_id"], m["product_id"], m["category_slug"], int(m["sort_order"]), m["sha256"], shard, i, version)
                self.rows[row.image_id] = row
                f.write(json.dumps(row.__dict__, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

    def load(self, category_slugs: Iterable[str] | None = None) -> tuple[list[IndexRow], np.ndarray]:
        """Current rows (last write per image) with their vectors, optionally restricted to categories."""
        wanted = set(category_slugs) if category_slugs is not None else None
        rows = [r for r in self.rows.values() if wanted is None or r.category_slug in wanted]
        rows.sort(key=lambda r: (r.shard, r.row))
        cache: dict[str, np.ndarray] = {}
        out = []
        for r in rows:
            if r.shard not in cache:
                cache[r.shard] = np.load(self.dir / r.shard, mmap_mode="r")
            out.append(np.asarray(cache[r.shard][r.row]))
        dim = (self.meta() or {}).get("dim") or (len(out[0]) if out else 0)
        return rows, (np.stack(out) if out else np.zeros((0, dim), dtype=np.float32))

    def log_run(self, record: dict) -> None:
        with open(self.runs_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(record) + "\n")

    def last_throughput(self) -> float | None:
        if not self.runs_path.exists():
            return None
        lines = [json.loads(x) for x in self.runs_path.read_text().splitlines() if x.strip()]
        lines = [x for x in lines if x.get("images_per_s")]
        return lines[-1]["images_per_s"] if lines else None


def embed_cache(entries, backend: Backend, store: EmbeddingStore, open_image, *, batch_size: int = 16, limit: int | None = None) -> dict:
    """Embed cached images that the store does not have yet (resumable). `entries` are CacheEntry-like objects.

    open_image(entry) -> PIL image. Returns a small run record (also appended to runs.jsonl).
    """
    version = backend.version()
    backend.load()
    store.write_meta(backend)
    todo = [e for e in entries if not store.has(e.image_id, e.sha256, version)]
    if limit is not None:
        todo = todo[:limit]
    t0 = time.perf_counter()
    done = 0
    for i in range(0, len(todo), batch_size):
        batch = todo[i : i + batch_size]
        images = [open_image(e) for e in batch]
        vecs = l2_normalise(backend.embed_images(images))
        if backend.dim is not None and vecs.shape[1] != backend.dim:
            raise RuntimeError(f"embedding dim {vecs.shape[1]} != recorded dim {backend.dim}")
        store.add(
            [{"image_id": e.image_id, "product_id": e.product_id, "category_slug": e.category_slug, "sort_order": e.sort_order, "sha256": e.sha256} for e in batch],
            vecs,
            version,
        )
        done += len(batch)
    elapsed = time.perf_counter() - t0
    record = {
        "model": backend.version(),
        "device": backend.device,
        "dim": backend.dim,
        "embedded": done,
        "skipped_existing": len(entries) - len(todo) if limit is None else None,
        "seconds": round(elapsed, 3),
        "images_per_s": round(done / elapsed, 3) if done and elapsed > 0 else None,
        "batch_size": batch_size,
        "at": time.time(),
    }
    store.log_run(record)
    return record


# ---------------------------------------------------------------- search


def cosine_top_k(query: np.ndarray, matrix: np.ndarray, k: int = 5) -> list[tuple[int, float]]:
    """Brute-force cosine: indices into `matrix` with scores, best first. Inputs need not be normalised."""
    if k <= 0 or matrix.shape[0] == 0:
        return []
    q = l2_normalise(np.asarray(query, dtype=np.float32).reshape(-1))
    sims = l2_normalise(matrix) @ q
    k = min(k, len(sims))
    idx = np.argpartition(-sims, k - 1)[:k]
    idx = idx[np.argsort(-sims[idx], kind="stable")]
    return [(int(i), float(sims[i])) for i in idx]


def score_products(crops: np.ndarray, matrix: np.ndarray, product_ids: Sequence[str]) -> list[dict]:
    """Spec B1.1: per crop, max cosine over a product's images; per product the median over crops (s_app_median) and the mean of the
    best 3 crops. Returns products sorted by s_app_median, best first. No crops or no gallery images -> [] (the caller abstains with
    INSUFFICIENT_EVIDENCE / NO_CANDIDATES); never NaN."""
    crops = np.asarray(crops, dtype=np.float32)
    matrix = np.asarray(matrix, dtype=np.float32)
    if len(product_ids) != len(matrix):
        raise ValueError("product_ids must have one entry per matrix row")
    if crops.size == 0 or matrix.size == 0:
        return []
    if crops.ndim != 2 or crops.shape[1] != matrix.shape[1]:
        raise ValueError(f"crop dim {crops.shape} does not match gallery dim {matrix.shape}")
    crops = l2_normalise(crops)
    sims = crops @ l2_normalise(matrix).T  # (n_crops, n_images)
    pids = np.asarray(product_ids)
    out = []
    for pid in dict.fromkeys(product_ids):
        per_crop = sims[:, pids == pid].max(axis=1)
        best3 = np.sort(per_crop)[::-1][:3]
        out.append({"product_id": pid, "s_app_median": float(np.median(per_crop)), "best3_mean": float(best3.mean()), "per_crop": per_crop.tolist()})
    out.sort(key=lambda d: -d["s_app_median"])
    return out
