"""Polite, resumable download of the public catalogue product images (assets.renoda.app only).

Rules: one connection, at least 0.35 s between requests, identifying User-Agent, retries with exponential backoff, 429/503
Retry-After honoured, sha256 per file, resumable through an append-only index, cache directory outside the repository (mode 700).
The network is injected (Fetcher) so tests never touch it.
"""
from __future__ import annotations

import email.utils
import hashlib
import http.client
import io
import json
import os
import random
import re
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Protocol
from urllib.parse import urlsplit

from .catalog import ImageRef
from .paths import CACHE_MARKER, assert_outside_repo, default_image_cache, ensure_private_dir

ALLOWED_HOST = "assets.renoda.app"
MIN_INTERVAL = 0.35
USER_AGENT = os.environ.get("M9_USER_AGENT", "renoda-m9-match/0.1 (internal one-time catalogue embedding job)")
MAX_BYTES = 20 * 1024 * 1024
MAX_RETRY_AFTER = 300.0
RETRYABLE_4XX = frozenset({408, 429})
IMAGE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def is_permanent(status: int) -> bool:
    """3xx (redirects are not followed) and 4xx other than 408/429 are final: recorded, never re-requested."""
    return 300 <= status < 500 and status not in RETRYABLE_4XX
INDEX_NAME = "index.jsonl"


class UrlRejected(ValueError):
    pass


def check_url(url: str) -> str:
    """Only https://assets.renoda.app/... is ever fetched (no userinfo, no other port, no other host)."""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.hostname != ALLOWED_HOST:
        raise UrlRejected(f"host not allowed: {url}")
    if parts.username or parts.password or parts.port not in (None, 443):
        raise UrlRejected(f"credentials or port not allowed: {url}")
    return parts.path + (f"?{parts.query}" if parts.query else "") or "/"


@dataclass
class Response:
    status: int
    headers: dict[str, str]
    body: bytes = b""


class Fetcher(Protocol):
    def get(self, url: str) -> Response: ...
    def close(self) -> None: ...


class HttpFetcher:  # pragma: no cover - real network, never used by tests
    """One persistent HTTPS connection; redirects are not followed (a redirect is treated as a failure)."""

    def __init__(self, timeout: float = 30.0):
        self.timeout = timeout
        self.conn: http.client.HTTPSConnection | None = None

    def get(self, url: str) -> Response:
        path = check_url(url)
        if self.conn is None:
            self.conn = http.client.HTTPSConnection(ALLOWED_HOST, timeout=self.timeout)
        try:
            self.conn.request("GET", path, headers={"User-Agent": USER_AGENT, "Accept": "image/*"})
            r = self.conn.getresponse()
            body = r.read(MAX_BYTES + 1)
            headers = {k.lower(): v for k, v in r.getheaders()}
            return Response(r.status, headers, body)
        except (OSError, http.client.HTTPException):
            self.close()
            raise

    def close(self) -> None:
        if self.conn is not None:
            try:
                self.conn.close()
            finally:
                self.conn = None


def parse_retry_after(value: str | None, now: float | None = None) -> float | None:
    if not value:
        return None
    value = value.strip()
    if value.isdigit():
        return min(float(value), MAX_RETRY_AFTER)
    try:
        dt = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    ref = time.time() if now is None else now
    return max(0.0, min(dt.timestamp() - ref, MAX_RETRY_AFTER))


class Throttle:
    """Guarantees at least `interval` seconds between the end of one request and the start of the next."""

    def __init__(self, interval: float = MIN_INTERVAL, clock=time.monotonic, sleep=time.sleep):
        if interval < MIN_INTERVAL:
            raise ValueError(f"interval must be >= {MIN_INTERVAL}s")
        self.interval, self.clock, self.sleep = interval, clock, sleep
        self.last_end: float | None = None

    def wait(self) -> None:
        if self.last_end is not None:
            remaining = self.interval - (self.clock() - self.last_end)
            if remaining > 0:
                self.sleep(remaining)

    def done(self) -> None:
        self.last_end = self.clock()


def sniff(body: bytes) -> str | None:
    """File type by magic bytes: jpg, png, gif, webp, avif (or None)."""
    if body[:3] == b"\xff\xd8\xff":
        return "jpg"
    if body[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if body[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "webp"
    if body[4:8] == b"ftyp" and body[8:12] in (b"avif", b"avis"):
        return "avif"
    return None


def classify(body: bytes) -> tuple[str, str | None]:
    """('ok', ext) when Pillow decodes it; ('unsupported', ext) for a recognised type Pillow cannot open here (e.g. AVIF without a
    plugin); ('corrupt', None) when the magic bytes are unknown or a decodable type fails verification."""
    from PIL import Image

    ext = sniff(body)
    if ext is None:
        return "corrupt", None
    try:
        with Image.open(io.BytesIO(body)) as im:
            im.verify()
    except Image.UnidentifiedImageError:
        # AVIF needs a Pillow plugin on some builds; a recognised-but-unreadable AVIF is unsupported, not damaged
        return ("unsupported", ext) if ext == "avif" else ("corrupt", None)
    except Exception:
        return "corrupt", None
    return "ok", ext


def image_extension(content_type: str | None, body: bytes) -> str | None:
    status, ext = classify(body)
    return ext if status == "ok" else None


@dataclass
class CacheEntry:
    image_id: str
    product_id: str
    url: str
    category_slug: str
    sort_order: int
    status: str  # ok | missing | corrupt | unsupported | failed
    file: str = ""
    sha256: str = ""
    bytes: int = 0
    http_status: int = 0
    fetched_at: float = 0.0


class ImageCache:
    def __init__(self, root: Path, create: bool = True):
        """create=False (dry run, purge, read-only use) never makes the directory."""
        self.root = ensure_private_dir(root) if create else assert_outside_repo(root)
        marker = self.root / CACHE_MARKER
        if create and not marker.exists():
            marker.write_text("m9-match image cache; --purge-cache deletes the images in here\n")
        self.index_path = self.root / INDEX_NAME
        self.entries: dict[str, CacheEntry] = {}
        if self.index_path.exists():
            for line in self.index_path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    e = CacheEntry(**json.loads(line))
                    self.entries[e.image_id] = e  # last row wins

    def is_done(self, image_id: str) -> bool:
        """Resumable: an image counts as done when it is cached with its file present, or permanently missing."""
        e = self.entries.get(image_id)
        if e is None:
            return False
        if e.status == "ok":
            return (self.root / e.file).is_file()
        return e.status in ("missing", "corrupt", "unsupported")

    def record(self, entry: CacheEntry) -> None:
        self.entries[entry.image_id] = entry
        with open(self.index_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry.__dict__, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

    def write_file(self, image_id: str, ext: str, body: bytes) -> str:
        if not IMAGE_ID_RE.match(image_id):
            raise ValueError(f"unsafe image id {image_id!r}")
        if not re.fullmatch(r"[a-z0-9]{2,5}", ext):
            raise ValueError(f"unsafe extension {ext!r}")
        rel = f"files/{image_id}.{ext}"
        dest = (self.root / rel).resolve()
        files_dir = (self.root / "files").resolve()
        if dest.parent != files_dir:
            raise ValueError(f"{dest} escapes {files_dir}")
        dest.parent.mkdir(exist_ok=True, mode=0o700)
        tmp = dest.with_suffix(dest.suffix + ".part")
        tmp.write_bytes(body)
        os.replace(tmp, dest)
        return rel

    def ok_entries(self) -> list[CacheEntry]:
        return [e for e in self.entries.values() if e.status == "ok" and (self.root / e.file).is_file()]

    def path_of(self, entry: CacheEntry) -> Path:
        p = (self.root / entry.file).resolve()
        if not p.is_relative_to(self.root.resolve()):
            raise ValueError(f"{p} escapes the cache directory")
        return p

    def purge(self) -> dict:
        """Delete cached images and the index. Refuses a directory that was not created by this tool."""
        if not (self.root / CACHE_MARKER).is_file():
            raise RuntimeError(f"{self.root} has no {CACHE_MARKER}; refusing to delete")
        n_files, n_bytes = 0, 0
        files_dir = self.root / "files"
        if files_dir.is_dir():
            for p in files_dir.iterdir():
                if p.is_file():
                    n_files += 1
                    n_bytes += p.stat().st_size
            shutil.rmtree(files_dir)
        if self.index_path.exists():
            self.index_path.unlink()
        self.entries.clear()
        return {"files": n_files, "bytes": n_bytes}


@dataclass
class Plan:
    total: int = 0
    allowed: int = 0
    rejected_host: int = 0
    cached: int = 0
    to_fetch: int = 0
    cached_bytes: int = 0
    avg_bytes: float = 0.0
    est_seconds: float = 0.0
    rejected_examples: list[str] = field(default_factory=list)

    def render(self) -> str:
        est_bytes = int(self.avg_bytes * self.to_fetch)
        return (
            f"images listed: {self.total}\n"
            f"  host {ALLOWED_HOST}: {self.allowed}   other host (skipped): {self.rejected_host}\n"
            f"  already cached: {self.cached} ({self.cached_bytes / 1e6:.1f} MB)\n"
            f"  to fetch: {self.to_fetch}"
            + (f" (about {est_bytes / 1e6:.0f} MB at the cached average)" if self.avg_bytes else " (size unknown until the first run)")
            + f"\n  delay alone at >= {MIN_INTERVAL}s: about {self.est_seconds / 60:.0f} min"
        )


def make_plan(refs: Iterable[ImageRef], cache: ImageCache, limit: int | None = None, interval: float = MIN_INTERVAL) -> tuple[Plan, list[ImageRef]]:
    plan = Plan()
    todo: list[ImageRef] = []
    seen: set[str] = set()
    for r in refs:
        if r.image_id in seen:
            continue
        seen.add(r.image_id)
        plan.total += 1
        try:
            check_url(r.url)
        except UrlRejected:
            plan.rejected_host += 1
            if len(plan.rejected_examples) < 3:
                plan.rejected_examples.append(r.url)
            continue
        plan.allowed += 1
        if cache.is_done(r.image_id):
            plan.cached += 1
            continue
        todo.append(r)
    oks = cache.ok_entries()
    plan.cached_bytes = sum(e.bytes for e in oks)
    plan.avg_bytes = plan.cached_bytes / len(oks) if oks else 0.0
    if limit is not None:
        todo = todo[: max(0, limit)]
    plan.to_fetch = len(todo)
    plan.est_seconds = plan.to_fetch * interval
    return plan, todo


@dataclass
class RunStats:
    fetched: int = 0
    missing: int = 0
    corrupt: int = 0
    unsupported: int = 0
    failed: int = 0
    retries: int = 0
    aborted: str = ""


def run_fetch(
    todo: list[ImageRef],
    cache: ImageCache,
    fetcher: Fetcher,
    *,
    throttle: Throttle | None = None,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.time,
    max_attempts: int = 5,
    backoff_base: float = 2.0,
    max_consecutive_failures: int = 10,
    jitter: Callable[[], float] = lambda: random.uniform(0.0, 0.5),
    progress: Callable[[int, int], None] | None = None,
) -> RunStats:
    throttle = throttle or Throttle(sleep=sleep)
    stats = RunStats()
    consecutive = 0
    for n, ref in enumerate(todo, 1):
        check_url(ref.url)
        resp: Response | None = None
        for attempt in range(1, max_attempts + 1):
            throttle.wait()
            try:
                resp = fetcher.get(ref.url)
            except (OSError, http.client.HTTPException):
                resp = None
            throttle.done()
            if resp is not None and resp.status == 200:
                break
            status = resp.status if resp else 0
            if resp is not None and is_permanent(status):
                break
            if attempt == max_attempts:
                break
            stats.retries += 1
            delay = backoff_base * (2 ** (attempt - 1)) + jitter()
            if resp is not None and status in (429, 503):
                ra = parse_retry_after(resp.headers.get("retry-after"), clock())
                if ra is not None:
                    delay = max(delay, ra)
            sleep(delay)
        entry = CacheEntry(ref.image_id, ref.product_id, ref.url, ref.category_slug, ref.sort_order, "failed", fetched_at=clock())
        if resp is not None:
            entry.http_status = resp.status
        if resp is not None and resp.status == 200:
            body = resp.body
            kind, ext = classify(body) if 0 < len(body) <= MAX_BYTES else ("corrupt", None)
            if kind == "unsupported":
                entry.status = "unsupported"
                entry.sha256 = hashlib.sha256(body).hexdigest()
                entry.bytes = len(body)
                stats.unsupported += 1
            elif kind != "ok":
                entry.status = "corrupt"
                stats.corrupt += 1
            else:
                entry.file = cache.write_file(ref.image_id, ext, body)
                entry.sha256 = hashlib.sha256(body).hexdigest()
                entry.bytes = len(body)
                entry.status = "ok"
                stats.fetched += 1
            consecutive = 0
        elif resp is not None and is_permanent(resp.status):
            entry.status = "missing"
            stats.missing += 1
            consecutive = 0
        else:
            stats.failed += 1
            consecutive += 1
        if entry.status != "failed":
            cache.record(entry)  # failed rows are not recorded, so the next run retries them
        if progress:
            progress(n, len(todo))
        if consecutive >= max_consecutive_failures:
            stats.aborted = f"{consecutive} consecutive failures (last status {entry.http_status}); stopped, rerun to resume"
            break
    return stats
