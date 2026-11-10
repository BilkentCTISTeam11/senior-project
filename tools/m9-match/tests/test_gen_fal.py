import io
import json
import urllib.error

import pytest

from m9_match.gen import fal
from m9_match.gen.fal import FalClient, FalError, FalHttpError

KEY = "SECRETKEY-abc123:deadbeef"


class Resp:
    def __init__(self, body=b"{}"):
        self.body = body if isinstance(body, bytes) else json.dumps(body).encode()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, n=-1):
        return self.body if n < 0 else self.body[:n]


class Opener:
    def __init__(self, routes):
        self.routes, self.log = routes, []

    def __call__(self, req, timeout=None):
        key = (req.get_method(), req.full_url.split("?")[0])
        self.log.append((req.get_method(), req.full_url, dict(req.header_items()), req.data))
        r = self.routes[key]
        if isinstance(r, Exception):
            raise r
        return r


def test_key_file_parsing_and_missing(tmp_path):
    p = tmp_path / "fal.env"
    p.write_text("# c\nOTHER=1\nFAL_KEY='abc:def'\n")
    assert fal.load_key(p) == "abc:def"
    p.write_text("OTHER=1\n")
    with pytest.raises(FalError):
        fal.load_key(p)
    with pytest.raises(FalError):
        fal.load_key(tmp_path / "none")


def test_submit_uses_key_header_only_and_validates_urls():
    q = "https://queue.fal.run/fal-ai/trellis-2"
    body = {"request_id": "r1", "status_url": q + "/requests/r1/status", "response_url": q + "/requests/r1", "cancel_url": q + "/requests/r1/cancel"}
    op = Opener({("POST", q): Resp(body)})
    c = FalClient(KEY, op)
    out = c.submit("fal-ai/trellis-2", {"image_url": "https://x/y.jpg", "resolution": 512})
    assert out["request_id"] == "r1"
    method, url, headers, data = op.log[0]
    assert headers["Authorization"] == f"Key {KEY}" and KEY.encode() not in data and KEY not in url


def test_submit_response_pointing_elsewhere_is_refused():
    q = "https://queue.fal.run/fal-ai/trellis-2"
    bad = {"request_id": "r1", "status_url": "https://evil.example/s", "response_url": q, "cancel_url": q}
    with pytest.raises(FalError, match="outside"):
        FalClient(KEY, Opener({("POST", q): Resp(bad)})).submit("fal-ai/trellis-2", {})


def test_credentials_are_never_sent_to_other_hosts():
    c = FalClient(KEY, Opener({}))
    with pytest.raises(FalError, match="refusing"):
        c.status("https://evil.example/status")
    with pytest.raises(FalError, match="non-https"):
        c.status("http://queue.fal.run/x")


def test_upload_is_initiate_then_put_without_auth_on_the_signed_url():
    ini = "https://rest.alpha.fal.ai/storage/upload/initiate"
    put = "https://storage.example/signed?sig=1"
    op = Opener({("POST", ini): Resp({"file_url": "https://v3.fal.media/files/a.jpg", "upload_url": put}), ("PUT", "https://storage.example/signed"): Resp(b"")})
    url = FalClient(KEY, op).upload(b"JPEGDATA", "image/jpeg", "a.jpg")
    assert url == "https://v3.fal.media/files/a.jpg"
    (m1, u1, h1, d1), (m2, u2, h2, d2) = op.log
    assert "storage_type=fal-cdn-v3" in u1 and json.loads(d1) == {"content_type": "image/jpeg", "file_name": "a.jpg"}
    assert "expiration_duration_seconds" in h1["X-fal-object-lifecycle"] and h1["Authorization"] == f"Key {KEY}"
    assert d2 == b"JPEGDATA" and "Authorization" not in h2 and h2["Content-type"] == "image/jpeg"


def test_http_errors_carry_status_and_are_redacted():
    q = "https://queue.fal.run/fal-ai/trellis-2"
    err = urllib.error.HTTPError(q, 429, "x", {}, io.BytesIO(f"rate limited for Key {KEY} and {KEY}".encode()))
    with pytest.raises(FalHttpError) as ei:
        FalClient(KEY, Opener({("POST", q): err})).submit("fal-ai/trellis-2", {})
    assert ei.value.status == 429 and KEY not in str(ei.value) and "[redacted]" in str(ei.value)


def test_network_error_is_redacted():
    q = "https://queue.fal.run/fal-ai/trellis-2"
    c = FalClient(KEY, Opener({("POST", q): urllib.error.URLError(f"boom {KEY}")}))
    with pytest.raises(FalError) as ei:
        c.submit("fal-ai/trellis-2", {})
    assert KEY not in str(ei.value) and KEY not in repr(c) and not isinstance(ei.value, FalHttpError)


def test_cancel_codes():
    u = "https://queue.fal.run/fal-ai/trellis-2/requests/r1/cancel"
    assert FalClient(KEY, Opener({("PUT", u): Resp({"status": "OK"})})).cancel(u)[0] == 200
    e = urllib.error.HTTPError(u, 400, "x", {}, io.BytesIO(b"{}"))
    assert FalClient(KEY, Opener({("PUT", u): e})).cancel(u)[0] == 400


def test_key_never_reaches_cli_output_or_files(tmp_path, data_home, capsys):
    """End to end through the runner with a failing fal: nothing printed or written contains the key."""
    from m9_match.gen.ledger import Ledger
    from m9_match.gen.runner import Runner
    import hashlib
    from conftest import solid_jpeg

    jpeg = solid_jpeg()
    q = "https://queue.fal.run/fal-ai/trellis-2"
    ini = "https://rest.alpha.fal.ai/storage/upload/initiate"
    op = Opener({
        ("POST", ini): Resp({"file_url": "https://v3.fal.media/f.jpg", "upload_url": "https://storage.example/s"}),
        ("PUT", "https://storage.example/s"): Resp(b""),
        ("POST", q): urllib.error.HTTPError(q, 500, "x", {}, io.BytesIO(f"oops {KEY}".encode())),
    })
    plan = {"objects": [{"object_id": "o1", "crop_key": "k", "crop_sha256": hashlib.sha256(jpeg).hexdigest(), "box_in_crop": None}]}

    class Crops:
        def get(self, key):
            return jpeg

    lines = []
    r = Runner("room1", plan, client=FalClient(KEY, op), ledger=Ledger(data_home / "gen" / "ledger.jsonl"), crop_source=Crops(), gen_consent=lambda room: True, out=lines.append)
    res = r.run_call("o1", q.split("run/")[1])
    assert res["status"] == "released" and KEY not in json.dumps(res)
    blob = "".join(p.read_text(errors="ignore") for p in data_home.rglob("*") if p.is_file() and p.suffix in (".json", ".jsonl"))
    assert KEY not in blob and KEY not in "".join(lines)


def test_redirect_never_carries_credentials_off_fal_hosts():
    import urllib.request as ur
    from m9_match.gen.fal import _SafeRedirect

    h = _SafeRedirect()
    req = ur.Request("https://queue.fal.run/x", headers={"Authorization": f"Key {KEY}"})
    for bad in ("https://evil.example/x", "http://queue.fal.run/x"):
        with pytest.raises(urllib.error.HTTPError):
            h.redirect_request(req, None, 302, "Found", {}, bad)
    assert h.redirect_request(req, None, 302, "Found", {}, "https://queue.fal.run/y") is not None
