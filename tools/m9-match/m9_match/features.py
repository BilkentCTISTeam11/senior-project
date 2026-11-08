"""Per-image features beyond the embedding: dominant colour, quality flags, optional material probabilities."""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np

from .colour import dominant_colour
from .paths import data_root, ensure_private_dir

QUALITY_MIN_SIDE = 200


def features_path() -> Path:
    return ensure_private_dir(data_root() / "features") / "images.jsonl"


def quality_flags(img, bg_fraction: float) -> list[str]:
    flags = []
    if min(img.size) < QUALITY_MIN_SIDE:
        flags.append("small")
    if bg_fraction < 0.05:
        flags.append("no_background_found")
    if bg_fraction > 0.95:
        flags.append("almost_empty")
    return flags


def compute_features(entries, open_image, path: Path | None = None, *, material_for=None, limit: int | None = None) -> dict:
    """entries: cache entries. Resumable on (image_id, sha256). material_for(image_id) -> dict|None adds material probabilities."""
    path = path or features_path()
    done: set[tuple[str, str]] = set()
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                done.add((d["image_id"], d["sha256"]))
    n = 0
    with open(path, "a", encoding="utf-8") as f:
        for e in entries:
            if (e.image_id, e.sha256) in done:
                continue
            if limit is not None and n >= limit:
                break
            img = open_image(e)
            dom = dominant_colour(img)
            row = {
                "image_id": e.image_id,
                "product_id": e.product_id,
                "category_slug": e.category_slug,
                "sha256": e.sha256,
                "colour": dom.to_json(),
                "quality_flags": quality_flags(img, dom.background_fraction),
            }
            if material_for:
                row["material"] = material_for(e.image_id)
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            n += 1
        f.flush()
        os.fsync(f.fileno())
    return {"written": n, "path": str(path)}
