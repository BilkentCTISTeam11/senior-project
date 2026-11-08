import subprocess
import sys

import numpy as np
import pytest
from PIL import Image

from m9_match import embed as e
from m9_match import imagejob as ij

from conftest import StubBackend


def test_importing_package_does_not_load_torch():
    code = "import sys, m9_match.embed, m9_match.material, m9_match.cli, m9_match.bakeoff; assert 'torch' not in sys.modules and 'transformers' not in sys.modules"
    assert subprocess.run([sys.executable, "-c", code], cwd=str(__import__('pathlib').Path(__file__).parents[1])).returncode == 0


def test_model_registry_is_apache_only():
    assert set(e.MODEL_SPECS) == {"siglip2", "dinov2"}
    assert all(spec[1] in e.APACHE_ONLY for spec in e.MODEL_SPECS.values())
    assert e.MODEL_SPECS["siglip2"][0] == "google/siglip2-base-patch16-224"
    assert e.MODEL_SPECS["dinov2"][0] == "facebook/dinov2-base"


def test_make_backend_does_not_load():
    b = e.make_backend("dinov2", revision="abc")
    assert b.device == "unloaded" and b._model is None and b.version() == "facebook/dinov2-base@abc"
    with pytest.raises(KeyError):
        e.make_backend("dinov3")


def test_text_tower_missing_on_dinov2():
    with pytest.raises(NotImplementedError):
        e.make_backend("dinov2").embed_texts(["x"])


def test_prepare_product_image_composites_alpha():
    im = Image.new("RGBA", (4, 4), (0, 0, 0, 0))
    out = e.prepare_product_image(im)
    assert out.mode == "RGB" and out.getpixel((0, 0)) == e.NEUTRAL_BG


def entries_in_cache(tmp_path, n=5):
    from conftest import solid_jpeg
    import hashlib

    cache = ij.ImageCache(tmp_path / "cache")
    es = []
    for i in range(n):
        body = solid_jpeg((40 * i % 255, 100, 30 * i % 255))
        rel = cache.write_file(f"img{i}", "jpg", body)
        ent = ij.CacheEntry(f"img{i}", f"p{i // 2}", "u", "kanepe", i, "ok", rel, hashlib.sha256(body).hexdigest(), len(body))
        cache.record(ent)
        es.append(ent)
    return cache, es


def opener(cache):
    return lambda ent: Image.open(cache.path_of(ent)).convert("RGB")


def test_store_records_model_revision_dim(tmp_path):
    cache, es = entries_in_cache(tmp_path)
    b = StubBackend()
    store = e.EmbeddingStore("stub")
    rec = e.embed_cache(es, b, store, opener(cache), batch_size=2)
    assert rec["embedded"] == 5 and rec["dim"] == 8
    meta = store.meta()
    assert (meta["model_id"], meta["revision"], meta["dim"]) == ("stub/model", "rev0", 8)
    rows, mat = store.load()
    assert mat.shape == (5, 8) and np.allclose(np.linalg.norm(mat, axis=1), 1, atol=1e-5)
    assert all(r.embedding_model_version == "stub/model@rev0" and len(r.sha256) == 64 for r in rows)
    assert (store.dir / "shard-0000.npy").exists() and store.index_path.exists()


def test_embedding_is_resumable_and_incremental(tmp_path):
    cache, es = entries_in_cache(tmp_path)
    b, store = StubBackend(), e.EmbeddingStore("stub")
    e.embed_cache(es, b, store, opener(cache), limit=2)
    assert b.calls == 2
    e.embed_cache(es, b, e.EmbeddingStore("stub"), opener(cache))  # fresh process
    assert b.calls == 5
    e.embed_cache(es, b, e.EmbeddingStore("stub"), opener(cache))
    assert b.calls == 5
    assert len(e.EmbeddingStore("stub").load()[0]) == 5


def test_changed_sha_reembeds_and_last_row_wins(tmp_path):
    cache, es = entries_in_cache(tmp_path, 2)
    b, store = StubBackend(), e.EmbeddingStore("stub")
    e.embed_cache(es, b, store, opener(cache))
    es[0].sha256 = "f" * 64
    e.embed_cache(es, b, e.EmbeddingStore("stub"), opener(cache))
    assert b.calls == 3
    assert len(e.EmbeddingStore("stub").load()[0]) == 2


def test_mixing_models_in_one_directory_refused(tmp_path):
    cache, es = entries_in_cache(tmp_path, 2)
    store = e.EmbeddingStore("stub")
    e.embed_cache(es, StubBackend(), store, opener(cache))
    other = StubBackend()
    other.revision = "rev1"
    with pytest.raises(RuntimeError):
        e.embed_cache(es, other, e.EmbeddingStore("stub"), opener(cache))


def test_dim_mismatch_detected(tmp_path):
    cache, es = entries_in_cache(tmp_path, 1)
    b = StubBackend()
    b.dim = 4
    with pytest.raises(RuntimeError):
        e.embed_cache(es, b, e.EmbeddingStore("stub"), opener(cache))


def test_category_filter_on_load(tmp_path):
    cache, es = entries_in_cache(tmp_path, 4)
    es[0].category_slug = "sehpa"
    e.embed_cache(es, StubBackend(), e.EmbeddingStore("stub"), opener(cache))
    rows, mat = e.EmbeddingStore("stub").load(["sehpa"])
    assert len(rows) == 1 and mat.shape == (1, 8)


def test_cosine_top_k():
    m = np.array([[1, 0, 0], [0, 1, 0], [0.9, 0.1, 0], [-1, 0, 0]], dtype=np.float32)
    top = e.cosine_top_k(np.array([2.0, 0, 0]), m, 3)
    assert [i for i, _ in top] == [0, 2, 1]
    assert top[0][1] == pytest.approx(1.0)
    assert e.cosine_top_k(np.ones(3), np.zeros((0, 3))) == []
    assert len(e.cosine_top_k(np.ones(3), m, 99)) == 4


def test_score_products_median_and_best3():
    # 2 products; product A has images near x and y, B near z
    imgs = np.array([[1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=np.float32)
    pids = ["A", "A", "B"]
    crops = np.array([[1, 0, 0], [0, 1, 0], [0.9, 0.1, 0], [0, 0, 1], [1, 0.1, 0]], dtype=np.float32)
    res = e.score_products(crops, imgs, pids)
    assert [r["product_id"] for r in res] == ["A", "B"]
    a = res[0]
    assert a["s_app_median"] > 0.99 and len(a["per_crop"]) == 5
    assert res[1]["s_app_median"] < 0.2
    assert a["best3_mean"] >= a["s_app_median"]


def test_cosine_top_k_zero_and_negative_k():
    m = np.eye(3, dtype=np.float32)
    assert e.cosine_top_k(np.ones(3), m, 0) == [] and e.cosine_top_k(np.ones(3), m, -2) == []


def test_score_products_without_crops_abstains_not_nan():
    imgs = np.eye(3, dtype=np.float32)
    assert e.score_products(np.zeros((0, 3)), imgs, ["A", "A", "B"]) == []
    assert e.score_products(np.ones((2, 3)), np.zeros((0, 3)), []) == []
    with pytest.raises(ValueError):
        e.score_products(np.ones((2, 5)), imgs, ["A", "A", "B"])
    with pytest.raises(ValueError):
        e.score_products(np.ones((2, 3)), imgs, ["A"])


def test_letterbox_square_pads_instead_of_cropping():
    wide = Image.new("RGB", (400, 100), (200, 0, 0))
    out = e.letterbox_square(wide, 224)
    assert out.size == (224, 224)
    assert out.getpixel((0, 0)) == e.NEUTRAL_BG and out.getpixel((223, 223)) == e.NEUTRAL_BG  # padding top and bottom
    assert out.getpixel((0, 112)) == (200, 0, 0) and out.getpixel((223, 112)) == (200, 0, 0)  # full width kept
    tall = e.letterbox_square(Image.new("RGB", (50, 200), (0, 0, 200)), 224)
    assert tall.getpixel((0, 100)) == e.NEUTRAL_BG and tall.getpixel((112, 0)) == (0, 0, 200)


class _Out:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def test_coerce_features_tensor_and_output_object():
    arr = np.zeros((2, 768), dtype=np.float32)
    assert e.coerce_features(arr, 768, attrs=("image_embeds",), what="t") is arr
    assert e.coerce_features(_Out(image_embeds=None, pooler_output=arr), 768, attrs=("image_embeds", "pooler_output"), what="t") is arr
    assert e.coerce_features(_Out(image_embeds=arr), 768, attrs=("image_embeds", "pooler_output"), what="t") is arr


@pytest.mark.parametrize("bad,exc", [(np.zeros((768,)), ValueError), (np.zeros((2, 512)), ValueError), (np.zeros((2, 3, 768)), ValueError), (_Out(foo=1), TypeError)])
def test_coerce_features_rejects_wrong_shape_or_object(bad, exc):
    with pytest.raises(exc):
        e.coerce_features(bad, 768, attrs=("image_embeds", "pooler_output"), what="t")
