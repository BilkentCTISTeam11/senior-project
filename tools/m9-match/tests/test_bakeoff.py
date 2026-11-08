import json

import numpy as np

from m9_match import bakeoff as b
from m9_match.embed import EmbeddingStore, IndexRow


def synthetic(n_products=6, imgs=3, noise=0.05, seed=0):
    rng = np.random.RandomState(seed)
    rows, vecs = [], []
    for p in range(n_products):
        centre = rng.randn(16)
        for i in range(imgs):
            v = centre + noise * rng.randn(16)
            rows.append(IndexRow(f"p{p}i{i}", f"p{p}", "kanepe" if p % 2 else "sehpa", i, "s" * 64, "shard-0000.npy", len(rows), "m@r"))
            vecs.append(v / np.linalg.norm(v))
    return rows, np.array(vecs, dtype=np.float32)


def test_same_product_top1_clean_clusters():
    rows, m = synthetic()
    r = b.same_product_top1(rows, m, n_products=200)
    assert r["top1"] == 1.0 and r["n_queries"] == 18 and set(r["per_category"]) == {"kanepe", "sehpa"}


def test_same_product_top1_noisy_is_lower():
    rows, m = synthetic(noise=5.0)
    assert b.same_product_top1(rows, m)["top1"] < 1.0


def test_single_image_products_are_not_queries():
    rows, m = synthetic(n_products=3, imgs=1)
    r = b.same_product_top1(rows, m)
    assert r["n_queries"] == 0 and r["top1"] is None


def test_sampling_is_seeded_and_capped():
    rows, _ = synthetic(n_products=20)
    a = b.sample_products(rows, 5, seed=1)
    assert a == b.sample_products(rows, 5, seed=1) and len(a) == 5


def test_labelled_pairs_top1():
    rows, m = synthetic()
    crops = {"c1": m[0] + 0.01, "c2": m[3]}  # c1 ~ p0 (sehpa), c2 ~ p1 (kanepe)
    pairs = [
        {"crop": "c1", "product_id": "p0", "verdict": "aynı", "category_slug": "sehpa"},
        {"crop": "c2", "product_id": "p1", "verdict": "same", "category_slug": "kanepe"},
        {"crop": "c2", "product_id": "p3", "verdict": "farklı", "category_slug": "kanepe"},  # not a query
    ]
    r = b.labelled_pairs_top1(pairs, crops, rows, m)
    assert r == {"n_queries": 2, "top1": 1.0}
    wrong = [{"crop": "c1", "product_id": "p2", "verdict": "same", "category_slug": "sehpa"}]
    assert b.labelled_pairs_top1(wrong, crops, rows, m)["top1"] == 0.0


def test_run_bakeoff_reads_stores_and_writes_report(tmp_path, data_home):
    from conftest import StubBackend

    rows, m = synthetic()
    for key in ("siglip2", "dinov2"):
        store = EmbeddingStore(key)
        be = StubBackend()
        be.key = key
        be.dim = 16
        store.write_meta(be)
        store.add(
            [{"image_id": r.image_id, "product_id": r.product_id, "category_slug": r.category_slug, "sort_order": r.sort_order, "sha256": r.sha256} for r in rows],
            m,
            "m@r",
        )
        store.log_run({"images_per_s": 12.5})
    rep = b.run_bakeoff(["siglip2", "dinov2"])
    assert rep["models"]["siglip2"]["same_product"]["top1"] == 1.0
    assert rep["models"]["dinov2"]["images_per_s"] == 12.5 and rep["models"]["dinov2"]["dim"] == 16
    saved = json.loads(open(rep["report_path"]).read())
    assert set(saved["models"]) == {"siglip2", "dinov2"}
