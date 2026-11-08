"""Plain-HTTP fal client (queue REST + storage upload). No SDK, no third-party dependency.

The key is read from ~/.config/renoda/fal.env (line FAL_KEY=...) when a client is built. It only ever travels in the
Authorization header of requests to fal's own hosts; every error text goes through `redact`, so it cannot reach logs, reports,
exceptions or files. The key is never placed in argv.

Docs: queue https://fal.ai/docs/model-apis/model-endpoints/queue ; storage upload (initiate + PUT) is the flow of the official
client, https://fal.ai/docs/api-reference/client-libraries/javascript/storage (source: fal-ai/fal-js libs/client/src/storage.ts);
payload deletion https://docs.fal.ai/platform-apis/v1/models/requests/payloads
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

FAL_ENV = Path("~/.config/renoda/fal.env").expanduser()
QUEUE_HOST = "queue.fal.run"
REST_URL = "https://rest.alpha.fal.ai"
PLATFORM_URL = "https://api.fal.ai"
AUTH_HOSTS = frozenset({QUEUE_HOST, "rest.alpha.fal.ai", "api.fal.ai"})
UPLOAD_LIFETIME_S = 7 * 24 * 3600  # asks fal to expire uploaded inputs after a week (X-Fal-Object-Lifecycle)
MAX_DOWNLOAD = 200 * 1024 * 1024


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """urllib re-sends request headers (Authorization) to a redirect target. Follow only https redirects to fal's own hosts for
    authenticated requests; never to anything else with credentials."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parts = urlsplit(newurl)
        if parts.scheme != "https" or (req.has_header("Authorization") and parts.hostname not in AUTH_HOSTS):
            raise urllib.error.HTTPError(req.full_url, code, "redirect refused", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_DEFAULT_OPEN = urllib.request.build_opener(_SafeRedirect).open


class FalError(Exception):
    pass


class FalHttpError(FalError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def load_key(path: Path | None = None) -> str:
    p = Path(path) if path else FAL_ENV
    if not p.is_file():
        raise FalError(f"fal key file not found: {p}")
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line.startswith("FAL_KEY="):
            key = line.split("=", 1)[1].strip().strip("'\"")
            if key:
                return key
    raise FalError(f"no FAL_KEY= line in {p}")


class FalClient:
    def __init__(self, key: str, opener=None):
        if not key:
            raise FalError("empty fal key")
        self._key = key
        self._open = opener or _DEFAULT_OPEN

    def redact(self, text) -> str:
        t = str(text)
        for secret in {self._key, f"Key {self._key}"}:
            t = t.replace(secret, "[redacted]")
        return t

    def __repr__(self) -> str:  # never show the key
        return "FalClient(key=[redacted])"

    def _check_url(self, url: str, auth: bool) -> None:
        parts = urlsplit(url)
        if parts.scheme != "https" or not parts.hostname:
            raise FalError("refusing non-https URL")
        if auth and parts.hostname not in AUTH_HOSTS:
            raise FalError(f"refusing to send credentials to {parts.hostname}")

    def _http(self, method: str, url: str, *, body: bytes | None = None, headers: dict | None = None, auth: bool = True, timeout: float = 60, limit: int = 8 * 1024 * 1024) -> bytes:
        self._check_url(url, auth)
        h = dict(headers or {})
        if auth:
            h["Authorization"] = f"Key {self._key}"
        req = urllib.request.Request(url, data=body, headers=h, method=method)
        try:
            with self._open(req, timeout=timeout) as resp:
                data = resp.read(limit + 1)
        except urllib.error.HTTPError as ex:
            try:
                detail = ex.read(300).decode("utf-8", "replace")
            except Exception:
                detail = ""
            raise FalHttpError(ex.code, self.redact(f"{method} {urlsplit(url).path} -> HTTP {ex.code} {detail}")) from None
        except (urllib.error.URLError, OSError, TimeoutError) as ex:
            raise FalError(self.redact(f"{method} {urlsplit(url).path} failed: {type(ex).__name__}: {ex}")) from None
        if len(data) > limit:
            raise FalError(f"response from {urlsplit(url).path} is larger than {limit} bytes")
        return data

    def _json(self, *a, **kw) -> dict:
        data = self._http(*a, **kw)
        try:
            out = json.loads(data.decode("utf-8")) if data else {}
        except ValueError:
            raise FalError("fal returned a non-JSON body") from None
        return out if isinstance(out, dict) else {"_": out}

    # -- storage -----------------------------------------------------------------------------------------------------
    def upload(self, data: bytes, content_type: str, file_name: str) -> str:
        """Upload bytes to fal storage and return the file URL. Kept in one place so it is easy to fix.

        1. POST {REST_URL}/storage/upload/initiate?storage_type=fal-cdn-v3  {"content_type", "file_name"}
           (header X-Fal-Object-Lifecycle: {"expiration_duration_seconds": N})  -> {"file_url", "upload_url"}
        2. PUT upload_url with the bytes and the same Content-Type (signed URL, no Authorization header).
        """
        res = self._json("POST", f"{REST_URL}/storage/upload/initiate?storage_type=fal-cdn-v3",
                         body=json.dumps({"content_type": content_type, "file_name": file_name}).encode(),
                         headers={"Content-Type": "application/json", "X-Fal-Object-Lifecycle": json.dumps({"expiration_duration_seconds": UPLOAD_LIFETIME_S})})
        file_url, upload_url = res.get("file_url"), res.get("upload_url")
        if not isinstance(file_url, str) or not isinstance(upload_url, str):
            raise FalError("storage initiate returned no file_url/upload_url")
        self._http("PUT", upload_url, body=data, headers={"Content-Type": content_type}, auth=False, timeout=120)
        return file_url

    # -- queue -------------------------------------------------------------------------------------------------------
    def submit(self, endpoint: str, payload: dict) -> dict:
        res = self._json("POST", f"https://{QUEUE_HOST}/{endpoint}", body=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
        for k in ("request_id", "status_url", "response_url", "cancel_url"):
            if not isinstance(res.get(k), str):
                raise FalError(f"submit response lacks {k}")
        for k in ("status_url", "response_url", "cancel_url"):
            if urlsplit(res[k]).hostname != QUEUE_HOST:
                raise FalError(f"submit response {k} points outside {QUEUE_HOST}")
        return {k: res[k] for k in ("request_id", "status_url", "response_url", "cancel_url")}

    def status(self, status_url: str) -> dict:
        return self._json("GET", status_url)

    def result(self, response_url: str) -> dict:
        return self._json("GET", response_url, limit=64 * 1024 * 1024)

    def cancel(self, cancel_url: str) -> tuple[int, dict]:
        """PUT cancel_url. 200 = removed from queue (no cost); 202 = requested while running; 400 already completed."""
        try:
            return 200, self._json("PUT", cancel_url)
        except FalHttpError as ex:
            return ex.status, {}

    def delete_payloads(self, request_id: str) -> tuple[int, str]:
        """Delete stored request payloads and CDN output files (Platform API; may need an admin key)."""
        try:
            self._http("DELETE", f"{PLATFORM_URL}/v1/models/requests/{request_id}/payloads", headers={"Idempotency-Key": request_id})
            return 200, "deleted"
        except FalHttpError as ex:
            return ex.status, str(ex)

    def download(self, url: str) -> bytes:
        """Fetch an output file from fal's CDN: https only, no credentials."""
        return self._http("GET", url, auth=False, timeout=120, limit=MAX_DOWNLOAD)
