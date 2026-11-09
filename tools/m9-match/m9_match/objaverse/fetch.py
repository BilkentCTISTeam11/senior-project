"""Polite, allow-listed downloads with a hard disk cap. Everything fetched is untrusted data; this module only writes bytes to files."""
from __future__ import annotations

import os
import re
import shutil
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from ..paths import assert_outside_repo, data_root, ensure_private_dir

HF_BASE = "https://huggingface.co/datasets/allenai/objaverse/resolve/main"
USER_AGENT = os.environ.get("M9_USER_AGENT", "renoda-m9-objaverse-trial/0.1 (research; contact: ulas@renoda.app)")
DISK_CAP_BYTES = 20 * 10**9   # owner's hard cap for ~/m9-match-data/objaverse
DISK_STOP_BYTES = 18 * 10**9  # stop before the cap
UID_RE = re.compile(r"^[0-9a-f]{32}$")
SHARD_RE = re.compile(r"^\d{3}-\d{3}$")
THUMB_RE = re.compile(r"^https://media\.sketchfab\.com/models/[0-9a-f]{32}/thumbnails/[0-9a-f]{32}/([0-9a-f]{32}|\d{2,4}x\d{2,4})\.(jpeg|jpg|png)$")


def objaverse_root() -> Path:
    return ensure_private_dir(data_root() / "objaverse")


def host_allowed(url: str) -> bool:
    """https only, no userinfo/port; hosts: Hugging Face (and its hf.co CDN redirect targets) and the Sketchfab media CDN."""
    try:
        p = urlsplit(url)
    except ValueError:
        return False
    h = p.hostname or ""
    ok = h in ("huggingface.co", "media.sketchfab.com") or h.endswith(".hf.co") or h.endswith(".huggingface.co")
    return p.scheme == "https" and ok and p.username is None and p.password is None and p.port in (None, 443)


def dir_bytes(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


class DiskGuard:
    """Refuses to write once the trial directory would pass the stop line (18 GB; the owner's cap is 20 GB)."""

    def __init__(self, root: Path, stop: int = DISK_STOP_BYTES):
        self.root, self.stop = root, stop
        self._used = dir_bytes(root)
        self._n = 0

    def used(self) -> int:
        return self._used

    def check(self, incoming: int = 0) -> None:
        if self._used + incoming > self.stop:
            raise RuntimeError(f"disk cap: {self._used + incoming} bytes would pass the stop line {self.stop} (hard cap {DISK_CAP_BYTES})")

    def add(self, n: int) -> None:
        self._used += n
        self._n += 1
        if self._n % 200 == 0:
            self._used = dir_bytes(self.root)


class _Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not host_allowed(newurl):
            raise urllib.error.URLError(f"redirect to a host outside the allow-list refused: {urlsplit(newurl).hostname}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_Redirect)


class Missing(Exception):
    """404/403/410: do not retry."""


def head_size(url: str, timeout: float = 30) -> int | None:
    if not host_allowed(url):
        raise ValueError("host not allowed")
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    try:
        with _OPENER.open(req, timeout=timeout) as r:
            n = r.headers.get("Content-Length")
            return int(n) if n else None
    except urllib.error.HTTPError as ex:
        if ex.code in (403, 404, 410):
            raise Missing(str(ex.code))
        return None
    except Exception:
        return None


def download(url: str, dest: Path, *, guard: DiskGuard, max_bytes: int, attempts: int = 4, timeout: float = 60, interval: float = 0.0) -> int:
    """Stream `url` to `dest` (atomic, mode 0600). Returns the byte count. Raises Missing on 403/404/410, RuntimeError over max_bytes
    or the disk stop line. The destination must be outside the repo."""
    if not host_allowed(url):
        raise ValueError(f"host not allowed: {urlsplit(url).hostname}")
    assert_outside_repo(dest.parent)
    last = None
    for i in range(attempts):
        tmp = dest.with_name(dest.name + ".part")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with _OPENER.open(req, timeout=timeout) as r:
                n = r.headers.get("Content-Length")
                if n and int(n) > max_bytes:
                    raise RuntimeError(f"too large: {n} > {max_bytes}")
                guard.check(int(n) if n else 0)
                got = 0
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "wb") as f:
                    while True:
                        chunk = r.read(1 << 20)
                        if not chunk:
                            break
                        got += len(chunk)
                        if got > max_bytes:
                            raise RuntimeError(f"too large: more than {max_bytes}")
                        guard.check(got)
                        f.write(chunk)
            os.replace(tmp, dest)
            guard.add(got)
            if interval:
                time.sleep(interval)
            return got
        except urllib.error.HTTPError as ex:
            last = ex
            if ex.code in (403, 404, 410):
                tmp.unlink(missing_ok=True)
                raise Missing(str(ex.code))
            time.sleep(min(60, 2 ** (i + 1) * (5 if ex.code == 429 else 1)))
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as ex:
            last = ex
            time.sleep(2 ** (i + 1))
        finally:
            tmp.unlink(missing_ok=True) if tmp.exists() and not dest.exists() else None
    raise RuntimeError(f"download failed after {attempts} attempts: {last}")


def free_disk_ok(path: Path, need: int = 5 * 10**9) -> bool:
    return shutil.disk_usage(path).free > need
