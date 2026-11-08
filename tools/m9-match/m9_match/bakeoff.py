"""SigLIP 2 vs DINOv2 bake-off (spec C3). Report only: nothing here gates or decides.

1. same-product top-1: does another image of the same product rank first among the images of the sampled products of its category?
2. labelled pairs (later): for crops the owner labelled as the same product, is that product ranked first among its candidates?
"""
from __future__ import annotations

import json
import random
import time
from collections import defaultdict
from pathlib import Path
from typing import Callable, Sequence

import numpy as np

from .embed import EmbeddingStore, IndexRow, l2_normalise
from .paths import ensure_private_dir, reports_root

SAME_VERDICTS = {"same", "ayni", "aynı"}


def sample_products(rows: Sequence[IndexRow], n: int = 200, seed: int = 0) -> list[str]:
    by_product: dict[str, int] = defaultdict(int)
    for r in rows:
        by_product[r.product_id] += 1
    eligible = sorted(p for p, c in by_product.items() if c >= 2)
    rng = random.Random(seed)
    if len(eligible) > n:
        eligible = sorted(rng.sample(eligible, n))
    return eligible


def same_product_top1(rows: Sequence[IndexRow], matrix: np.ndarray, n_products: int = 200, seed: int = 0) -> dict:
    sampled = set(sample_products(rows, n_products, seed))
    idx = [i for i, r in enumerate(rows) if r.product_id in sampled]
    unit = l2_normalise(matrix)
    by_cat: dict[str, list[int]] = defaultdict(list)
    for i in idx:
        by_cat[rows[i].category_slug].append(i)
    hits, total = 0, 0
    per_cat: dict[str, list[int]] = {}
    for cat, members in by_cat.items():
        m = np.array(members)
        sims = unit[m] @ unit[m].T
        np.fill_diagonal(sims, -np.inf)
        pids = np.array([rows[i].product_id for i in members])
        best = sims.argmax(axis=1)
        # a query whose product has no other image in this category gallery cannot be answered; skip it
        valid = np.array([np.sum(pids == p) > 1 for p in pids])
        h = int(np.sum((pids[best] == pids) & valid))
        n = int(valid.sum())
        per_cat[cat] = [h, n]
        hits += h
        total += n
    return {
        "n_products_sampled": len(sampled),
        "n_queries": total,
        "top1": (hits / total) if total else None,
        "per_category": {c: {"hits": h, "queries": n, "top1": (h / n if n else None)} for c, (h, n) in sorted(per_cat.items())},
    }


def read_pairs(path: Path) -> list[dict]:
    out = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if line.strip():
            d = json.loads(line)
            out.append({"crop": d["crop"], "product_id": d["product_id"], "verdict": d["verdict"], "category_slug": d.get("category_slug")})
    return out


def labelled_pairs_top1(pairs: Sequence[dict], crop_vectors: dict[str, np.ndarray], rows: Sequence[IndexRow], matrix: np.ndarray) -> dict:
    """Pairs with a 'same' verdict are queries; the candidate set is the images of the crop's category (or everything)."""
    unit = l2_normalise(matrix)
    hits, total = 0, 0
    for p in pairs:
        if p["verdict"].lower() not in SAME_VERDICTS or p["crop"] not in crop_vectors:
            continue
        cand = [i for i, r in enumerate(rows) if p["category_slug"] is None or r.category_slug == p["category_slug"]]
        if not cand:
            continue
        sims = unit[cand] @ l2_normalise(crop_vectors[p["crop"]]).reshape(-1)
        best_per_product: dict[str, float] = {}
        for i, s in zip(cand, sims):
            pid = rows[i].product_id
            best_per_product[pid] = max(best_per_product.get(pid, -2.0), float(s))
        top = max(best_per_product, key=best_per_product.get)
        hits += int(top == p["product_id"])
        total += 1
    return {"n_queries": total, "top1": (hits / total) if total else None}


def run_bakeoff(
    model_keys: Sequence[str],
    *,
    store_root: Path | None = None,
    n_products: int = 200,
    seed: int = 0,
    pairs: Sequence[dict] | None = None,
    embed_crops: Callable[[str, Sequence[str]], dict[str, np.ndarray]] | None = None,
    out_dir: Path | None = None,
) -> dict:
    report: dict = {"at": time.time(), "n_products": n_products, "seed": seed, "models": {}}
    for key in model_keys:
        store = EmbeddingStore(key, store_root)
        rows, matrix = store.load()
        meta = store.meta() or {}
        entry = {
            "model": f"{meta.get('model_id')}@{meta.get('revision')}",
            "dim": meta.get("dim"),
            "device": meta.get("device"),
            "images_embedded": len(rows),
            "images_per_s": store.last_throughput(),
            "same_product": same_product_top1(rows, matrix, n_products, seed) if len(rows) else None,
        }
        if pairs and embed_crops:
            crops = sorted({p["crop"] for p in pairs})
            entry["labelled_pairs"] = labelled_pairs_top1(pairs, embed_crops(key, crops), rows, matrix)
        report["models"][key] = entry
    d = ensure_private_dir(out_dir or reports_root())
    path = d / f"bakeoff-{time.strftime('%Y%m%d-%H%M%S')}.json"
    path.write_text(json.dumps(report, indent=2))
    report["report_path"] = str(path)
    return report
