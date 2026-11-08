import json

import pytest

from m9_match import cli, imagejob as ij
from m9_match.catalog import ImageRef, write_manifest
from m9_match.embed import EmbeddingStore

from conftest import StubBackend, solid_jpeg
from test_imagejob import FakeClock, FakeFetcher


def manifest(tmp_path, n=3, extra=()):
    refs = [ImageRef(f"img{i}", f"p{i // 2}", f"https://assets.renoda.app/products/p/images/{i}.jpg", i % 2, "kanepe") for i in range(n)] + list(extra)
    path = tmp_path / "m.jsonl"
    write_manifest(path, refs)
    return str(path)


def test_dry_run_prints_counts_and_touches_nothing(tmp_path, data_home):
    lines = []
    m = manifest(tmp_path, 5, [ImageRef("x", "p9", "https://elsewhere.example/a.jpg", 0, "kanepe")])
    rc = cli.main(["images", "--source", "manifest", "--manifest", m, "--dry-run"], out=lines.append, fetcher=FakeFetcher(FakeClock()))
    text = "\n".join(lines)
    assert rc == 0 and "images listed: 6" in text and "to fetch: 5" in text and "other host (skipped): 1" in text and "dry run" in text
    assert not (data_home / "images").exists()


def test_limit_and_full_cycle_with_stub_embedder(tmp_path, data_home, monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(ij.time, "sleep", clock.sleep)
    lines = []
    m = manifest(tmp_path, 4)
    f = FakeFetcher(clock, default=ij.Response(200, {"content-type": "image/jpeg"}, solid_jpeg()))
    assert cli.main(["images", "--source", "manifest", "--manifest", m, "--limit", "2"], out=lines.append, fetcher=f) == 0
    assert len(f.log) == 2
    cli.main(["images", "--source", "manifest", "--manifest", m], out=lines.append, fetcher=f)
    assert len(f.log) == 4

    def factory(key, revision=None, device=None):
        b = StubBackend()
        b.key = key
        return b

    out = []
    assert cli.main(["embed", "--model", "dinov2"], backend_factory=factory, out=out.append) == 0
    assert cli.main(["features"], out=out.append) == 0
    feats = (data_home / "features" / "images.jsonl").read_text().splitlines()
    assert len(feats) == 4 and "colour" in json.loads(feats[0])
    # search by stored id, no model needed
    res = []
    assert cli.main(["search", "--model", "dinov2", "--image-id", "img0", "-k", "2"], out=res.append) == 0
    assert "image img0" in res[0] and len(res) == 2
    # purge keeps embeddings
    assert cli.main(["images", "--purge-cache", "--yes"], out=out.append) == 0
    assert len(EmbeddingStore("dinov2").load()[0]) == 4
    assert not list((data_home / "images").glob("files/*"))


def test_cache_dir_inside_repo_is_an_error(tmp_path):
    from m9_match.paths import REPO_ROOT

    rc = cli.main(["images", "--source", "manifest", "--manifest", manifest(tmp_path, 1), "--cache-dir", str(REPO_ROOT / "cache"), "--dry-run"])
    assert rc == 2


def test_interval_below_minimum_is_an_error(tmp_path, data_home):
    m = manifest(tmp_path, 1)
    rc = cli.main(["images", "--source", "manifest", "--manifest", m, "--interval", "0.1"], fetcher=FakeFetcher(FakeClock()))
    assert rc == 2


def test_revision_with_all_models_is_refused(tmp_path, data_home):
    assert cli.main(["embed", "--model", "all", "--revision", "abc"]) == 2
