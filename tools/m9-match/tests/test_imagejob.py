import hashlib
import json

import pytest

from m9_match import imagejob as ij
from m9_match.catalog import ImageRef, write_manifest
from m9_match.paths import REPO_ROOT, CACHE_MARKER

from conftest import solid_jpeg

URL = "https://assets.renoda.app/products/{p}/images/{i}.jpg"


def ref(i, p="p1", url=None, cat="kanepe"):
    return ImageRef(f"img{i}", p, url or URL.format(p=p, i=i), i, cat)


class FakeClock:
    def __init__(self):
        self.t = 1000.0
        self.sleeps = []

    def now(self):
        return self.t

    def sleep(self, s):
        self.sleeps.append(s)
        self.t += s


class FakeFetcher:
    """Scripted responses per URL; advances the fake clock by 0.01 s per request."""

    def __init__(self, clock, script=None, default=None):
        self.clock, self.script, self.default = clock, script or {}, default
        self.log = []

    def get(self, url):
        self.log.append((url, self.clock.t))
        self.clock.t += 0.01
        queue = self.script.get(url)
        if queue:
            item = queue.pop(0)
            if isinstance(item, Exception):
                raise item
            return item
        return self.default or ij.Response(200, {"content-type": "image/jpeg"}, solid_jpeg())

    def close(self):
        pass


def make(tmp_path, clock, **kw):
    cache = ij.ImageCache(tmp_path / "cache")
    th = ij.Throttle(clock=clock.now, sleep=clock.sleep)
    return cache, th


def run(todo, cache, fetcher, clock, th, **kw):
    kw.setdefault("jitter", lambda: 0.0)
    return ij.run_fetch(todo, cache, fetcher, throttle=th, sleep=clock.sleep, clock=clock.now, **kw)


# ---- host restriction


@pytest.mark.parametrize(
    "url",
    [
        "http://assets.renoda.app/a.jpg",
        "https://evil.example/a.jpg",
        "https://assets.renoda.app.evil.example/a.jpg",
        "https://user:pw@assets.renoda.app/a.jpg",
        "https://assets.renoda.app:8443/a.jpg",
        "https://renoda.app/a.jpg",
        "file:///etc/passwd",
    ],
)
def test_only_assets_host_is_allowed(url):
    with pytest.raises(ij.UrlRejected):
        ij.check_url(url)


def test_allowed_url_returns_path():
    assert ij.check_url("https://assets.renoda.app/products/x/images/y.jpg") == "/products/x/images/y.jpg"


def test_foreign_hosts_never_fetched(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock)
    plan, todo = ij.make_plan([ref(1), ref(2, url="https://evil.example/x.jpg")], cache)
    assert (plan.total, plan.allowed, plan.rejected_host, plan.to_fetch) == (2, 1, 1, 1)
    run(todo, cache, f, clock, th)
    assert [u for u, _ in f.log] == [URL.format(p="p1", i=1)]
    with pytest.raises(ij.UrlRejected):
        run([ref(3, url="https://evil.example/x.jpg")], cache, f, clock, th)


# ---- politeness


def test_throttle_enforces_gap(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock)
    run([ref(i) for i in range(5)], cache, f, clock, th)
    starts = [t for _, t in f.log]
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    assert len(f.log) == 5 and all(g >= 0.35 for g in gaps)


def test_interval_below_minimum_refused():
    with pytest.raises(ValueError):
        ij.Throttle(0.2)


def test_retry_with_backoff_then_success(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    u = URL.format(p="p1", i=1)
    f = FakeFetcher(clock, {u: [ij.Response(500, {}), ij.Response(503, {}), ij.Response(200, {"content-type": "image/jpeg"}, solid_jpeg())]})
    stats = run([ref(1)], cache, f, clock, th)
    assert stats.fetched == 1 and stats.retries == 2 and len(f.log) == 3
    big = [s for s in clock.sleeps if s >= 1.9]
    assert big == [2.0, 4.0]  # exponential: 2, 4


def test_retry_after_is_honoured(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    u = URL.format(p="p1", i=1)
    f = FakeFetcher(clock, {u: [ij.Response(429, {"retry-after": "37"}), ij.Response(200, {"content-type": "image/jpeg"}, solid_jpeg())]})
    stats = run([ref(1)], cache, f, clock, th)
    assert stats.fetched == 1
    assert f.log[1][1] - f.log[0][1] >= 37


def test_retry_after_capped_and_http_date():
    assert ij.parse_retry_after("99999") == ij.MAX_RETRY_AFTER
    assert ij.parse_retry_after("Wed, 21 Oct 2026 07:28:00 GMT", now=1792567650.0) is not None
    assert ij.parse_retry_after("garbage") is None and ij.parse_retry_after(None) is None


def test_gives_up_after_max_attempts_and_is_not_recorded(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(500, {}))
    stats = run([ref(1)], cache, f, clock, th, max_attempts=3)
    assert stats.failed == 1 and len(f.log) == 3
    assert not cache.is_done("img1")  # a later run retries it


def test_network_error_is_retried(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    u = URL.format(p="p1", i=1)
    f = FakeFetcher(clock, {u: [ConnectionResetError("x")]})
    assert run([ref(1)], cache, f, clock, th).fetched == 1


def test_404_is_permanent_and_recorded(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(404, {}))
    stats = run([ref(1)], cache, f, clock, th)
    assert stats.missing == 1 and len(f.log) == 1 and cache.is_done("img1")


def test_aborts_after_consecutive_failures(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(500, {}))
    stats = run([ref(i) for i in range(10)], cache, f, clock, th, max_attempts=1, max_consecutive_failures=3)
    assert stats.aborted and stats.failed == 3 and len(f.log) == 3


# ---- content, sha256, resume


def test_sha256_and_file_written(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    body = solid_jpeg((10, 200, 10))
    f = FakeFetcher(clock, default=ij.Response(200, {"content-type": "image/jpeg"}, body))
    run([ref(1)], cache, f, clock, th)
    e = cache.entries["img1"]
    assert e.sha256 == hashlib.sha256(body).hexdigest() and e.bytes == len(body) and e.status == "ok"
    assert (cache.root / e.file).read_bytes() == body
    assert oct((cache.root).stat().st_mode & 0o777) == "0o700"


def test_non_image_body_is_corrupt_not_stored(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(200, {"content-type": "text/html"}, b"<html>nope</html>"))
    stats = run([ref(1)], cache, f, clock, th)
    assert stats.corrupt == 1 and not cache.ok_entries()


def test_resumable(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock)
    refs = [ref(i) for i in range(4)]
    plan, todo = ij.make_plan(refs, cache, limit=2)
    assert plan.to_fetch == 2
    run(todo, cache, f, clock, th)
    # a fresh process reads the index
    cache2 = ij.ImageCache(tmp_path / "cache")
    plan2, todo2 = ij.make_plan(refs, cache2)
    assert (plan2.cached, plan2.to_fetch) == (2, 2)
    f2 = FakeFetcher(clock)
    run(todo2, cache2, f2, clock, th)
    assert len(f2.log) == 2
    plan3, _ = ij.make_plan(refs, ij.ImageCache(tmp_path / "cache"))
    assert (plan3.cached, plan3.to_fetch) == (4, 0)


def test_cached_entry_with_missing_file_is_refetched(tmp_path):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    run([ref(1)], cache, FakeFetcher(clock), clock, th)
    (cache.root / cache.entries["img1"].file).unlink()
    assert ij.make_plan([ref(1)], cache)[0].to_fetch == 1


def test_duplicate_refs_counted_once(tmp_path):
    cache = ij.ImageCache(tmp_path / "cache")
    plan, todo = ij.make_plan([ref(1), ref(1)], cache)
    assert plan.total == 1 and len(todo) == 1


def test_dry_run_plan_numbers(tmp_path):
    cache = ij.ImageCache(tmp_path / "cache")
    plan, _ = ij.make_plan([ref(i) for i in range(100)], cache)
    assert plan.to_fetch == 100 and plan.est_seconds == pytest.approx(35.0)
    assert "to fetch: 100" in plan.render()


# ---- cache location and purge


def test_cache_inside_repo_refused():
    with pytest.raises(ValueError):
        ij.ImageCache(REPO_ROOT / "tools" / "m9-match" / "cache")
    with pytest.raises(ValueError):
        ij.ImageCache(REPO_ROOT / "x", create=False)


def test_purge_removes_images_keeps_other_dirs(tmp_path, data_home):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    run([ref(1), ref(2)], cache, FakeFetcher(clock), clock, th)
    emb = tmp_path / "cache" / "embeddings-sibling.txt"
    emb.write_text("keep")
    out = cache.purge()
    assert out["files"] == 2 and out["bytes"] > 0
    assert not (cache.root / "files").exists() and not cache.index_path.exists()
    assert emb.exists() and (cache.root / CACHE_MARKER).exists()
    assert ij.ImageCache(tmp_path / "cache").ok_entries() == []


def test_purge_refuses_unmarked_directory(tmp_path):
    d = tmp_path / "somewhere"
    d.mkdir()
    (d / "files").mkdir()
    (d / "files" / "keep.jpg").write_bytes(b"x")
    c = ij.ImageCache(d, create=False)
    with pytest.raises(RuntimeError):
        c.purge()
    assert (d / "files" / "keep.jpg").exists()


def test_dry_run_creates_nothing(tmp_path):
    ij.ImageCache(tmp_path / "ghost", create=False)
    assert not (tmp_path / "ghost").exists()


# ---- review fixes: ids, statuses, formats


@pytest.mark.parametrize("bad", ["../evil", "a/b", "", "x" * 65, "a b", "..", "a.b"])
def test_write_file_rejects_unsafe_ids(tmp_path, bad):
    cache = ij.ImageCache(tmp_path / "cache")
    with pytest.raises(ValueError):
        cache.write_file(bad, "jpg", b"x")
    assert not (tmp_path / "evil.jpg").exists()


def test_write_file_accepts_uuid_and_stays_inside(tmp_path):
    cache = ij.ImageCache(tmp_path / "cache")
    rel = cache.write_file("0194a6f0-7c5b-7d3e-8f10-aa11bb22cc33", "webp", b"x")
    assert (cache.root / rel).resolve().parent == (cache.root / "files").resolve()


@pytest.mark.parametrize("status", [301, 302, 400, 401, 403, 404, 410, 418])
def test_permanent_statuses_recorded_once(tmp_path, status):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(status, {}))
    stats = run([ref(1)], cache, f, clock, th)
    assert len(f.log) == 1 and stats.missing == 1 and cache.is_done("img1")
    assert cache.entries["img1"].http_status == status
    f2 = FakeFetcher(clock)
    plan, todo = ij.make_plan([ref(1)], ij.ImageCache(tmp_path / "cache"))
    assert plan.to_fetch == 0 and todo == []


@pytest.mark.parametrize("status", [408, 429, 500, 502, 503, 504])
def test_retryable_statuses_are_retried(tmp_path, status):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    f = FakeFetcher(clock, default=ij.Response(status, {}))
    run([ref(1)], cache, f, clock, th, max_attempts=3)
    assert len(f.log) == 3 and not cache.is_done("img1")


def _encode(fmt, **kw):
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (40, 40), (10, 120, 200)).save(buf, fmt, **kw)
    return buf.getvalue()


@pytest.mark.parametrize("fmt,ext", [("GIF", "gif"), ("WEBP", "webp"), ("PNG", "png"), ("JPEG", "jpg")])
def test_other_image_formats_accepted(tmp_path, fmt, ext):
    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    body = _encode(fmt)
    stats = run([ref(1)], cache, FakeFetcher(clock, default=ij.Response(200, {"content-type": "x"}, body)), clock, th)
    e = cache.entries["img1"]
    assert stats.fetched == 1 and e.status == "ok" and e.file.endswith("." + ext)


def test_avif_is_ok_or_unsupported_never_corrupt(tmp_path):
    from PIL import features

    clock = FakeClock()
    cache, th = make(tmp_path, clock)
    body = _encode("AVIF") if features.check("avif") else b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1"
    stats = run([ref(1)], cache, FakeFetcher(clock, default=ij.Response(200, {}, body)), clock, th)
    assert cache.entries["img1"].status in ("ok", "unsupported") and stats.corrupt == 0
    assert cache.is_done("img1")


def test_avif_magic_without_decoder_is_unsupported():
    status, ext = ij.classify(b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1" + b"\x00" * 20)
    assert (status, ext) == ("unsupported", "avif")


def test_unknown_and_damaged_bytes_are_corrupt():
    assert ij.classify(b"<html></html>")[0] == "corrupt"
    assert ij.classify(_encode("JPEG")[:30])[0] == "corrupt"
    assert ij.sniff(b"GIF89a....") == "gif" and ij.sniff(b"RIFF\x00\x00\x00\x00WEBPVP8 ") == "webp"
