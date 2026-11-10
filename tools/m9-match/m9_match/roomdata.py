"""Read-only access to one saved room: keyif_m9 (rooms, room_object_crops) and the crop JPEGs in the local private bucket.

Only SELECTs and S3 GETs. Database name and host are allowlisted (loopback only). The S3 endpoint must be loopback too;
credentials are read from apps/api/.env at call time and never printed or returned in an error message.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote, urlsplit

from . import catalog
from .paths import REPO_ROOT

ROOM_DATABASES = frozenset({"keyif_m9"})
DEFAULT_ROOM_DSN = "postgresql://keyif:keyif@localhost:5432/keyif_m9"
API_ENV = REPO_ROOT / "apps/api/.env"
UUIDISH = re.compile(r"^[A-Za-z0-9-]{1,64}$")

CROPS_KIND_SQL = (
    'SELECT object_ref, "index", azimuth_bin, storage_key, sha256, width, height, meta, kind '
    'FROM room_object_crops WHERE room_id = :id ORDER BY object_ref, kind, "index"'
)
KIND_COLUMN_SQL = "SELECT 1 FROM information_schema.columns WHERE table_name = 'room_object_crops' AND column_name = 'kind'"
ROOM_SQL = "SELECT document FROM rooms WHERE id = :id AND deleted_at IS NULL"
CROPS_SQL = (
    'SELECT object_ref, "index", azimuth_bin, storage_key, sha256, width, height, meta '
    'FROM room_object_crops WHERE room_id = :id ORDER BY object_ref, "index"'
)


# M9-3b BLOCK 2: nothing may be sent to fal.ai (abroad) unless the crop owner has a current OBJECT_PHOTOS_GEN consent. This is checked
# here, in the tool that talks to fal, whatever the API's DETECTOR_CONSENT_ENFORCED flag says (the API never calls fal itself).
# Keep in step with apps/api/src/users/consent.ts DEFAULT_CONSENT_POLICY.required.OBJECT_PHOTOS_GEN.
GEN_CONSENT_REQUIRED_VERSION = 1
GEN_CONSENT_SQL = (
    "SELECT 1 FROM rooms r JOIN user_consents c ON c.user_id = r.user_id "
    "WHERE r.id = :id AND c.type = 'OBJECT_PHOTOS_GEN' AND c.withdrawn_at IS NULL AND c.text_version >= :v LIMIT 1"
)


def has_gen_consent(conn, room_id: str) -> bool:
    """True when the room's owner has an active OBJECT_PHOTOS_GEN row at the required text version. conn: pg8000.native-like."""
    if not UUIDISH.match(room_id):
        return False
    return bool(conn.run(GEN_CONSENT_SQL, id=room_id, v=GEN_CONSENT_REQUIRED_VERSION))


def gen_consent_checker(dsn: str = DEFAULT_ROOM_DSN):  # pragma: no cover - needs a database
    """A callable room_id -> bool that re-reads the consent (read-only connection, fresh each call) so a withdrawal applies at once.
    Any database error is a refusal: the check fails closed."""

    def check(room_id: str) -> bool:
        try:
            conn = connect_room_readonly(dsn)
        except Exception:
            return False
        try:
            return has_gen_consent(conn, room_id)
        except Exception:
            return False
        finally:
            try:
                conn.close()
            except Exception:
                pass

    return check


@dataclass
class CropRef:
    object_ref: str
    index: int
    azimuth_bin: int
    storage_key: str
    sha256: str
    width: int
    height: int
    meta: dict = field(default_factory=dict)
    kind: str = "MATCH"  # MATCH (catalogue-match crops) | GEN (M9-1c2 generation photos)


@dataclass
class RoomData:
    room_id: str
    document: dict
    crops: list[CropRef]


def connect_room_readonly(dsn: str = DEFAULT_ROOM_DSN):  # pragma: no cover - needs a database
    return catalog.connect_readonly(dsn, ROOM_DATABASES)


def check_room_dsn(dsn: str) -> dict:
    return catalog.check_dsn(dsn, ROOM_DATABASES)


def has_kind_column(conn) -> bool:
    """True once the M9-1c2 migration (room_object_crops.kind) has been applied to this database."""
    rows = conn.run(KIND_COLUMN_SQL)
    return bool(rows) and len(rows[0]) == 1 and rows[0][0] == 1


def load_room(conn, room_id: str) -> RoomData:
    """conn: anything with pg8000.native's run(sql, **params) -> rows."""
    if not UUIDISH.match(room_id):
        raise ValueError("unsafe room id")
    rows = conn.run(ROOM_SQL, id=room_id)
    if not rows:
        raise ValueError(f"room {room_id} not found (or deleted)")
    doc = rows[0][0]
    document = json.loads(doc) if isinstance(doc, (str, bytes)) else doc
    crops = []
    has_kind = has_kind_column(conn)
    for r in conn.run(CROPS_KIND_SQL if has_kind else CROPS_SQL, id=room_id):
        meta = r[7]
        meta = json.loads(meta) if isinstance(meta, (str, bytes)) else (meta or {})
        crops.append(CropRef(str(r[0]), int(r[1]), int(r[2]), str(r[3]), str(r[4]), int(r[5]), int(r[6]), meta, str(r[8]) if has_kind else "MATCH"))
    return RoomData(room_id, document, crops)


def read_env(path: Path = API_ENV) -> dict[str, str]:
    env: dict[str, str] = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip("'\"")
    return env


class S3Reader:
    """Minimal SigV4 GET client (path style) for a loopback S3/MinIO endpoint. No third-party dependency."""

    def __init__(self, endpoint: str, bucket: str, access_key: str, secret_key: str, region: str = "us-east-1", opener=None):
        parts = urlsplit(endpoint)
        if parts.scheme not in ("http", "https") or (parts.hostname or "") not in catalog.LOOPBACK_HOSTS:
            raise ValueError("refusing non-loopback S3 endpoint")
        self.base = f"{parts.scheme}://{parts.netloc}"
        self.host = parts.netloc
        self.bucket, self.region = bucket, region
        self._ak, self._sk = access_key, secret_key
        self._open = opener or urllib.request.urlopen

    @classmethod
    def from_env_file(cls, path: Path = API_ENV, bucket_var: str = "S3_PRIVATE_BUCKET", **kw) -> "S3Reader":  # pragma: no cover - reads real .env
        env = read_env(path)
        missing = [k for k in ("S3_ENDPOINT", bucket_var, "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY") if not env.get(k)]
        if missing:
            raise ValueError(f"missing {missing} in {path}")
        # The API .env names the Mac's LAN host so the phone can reach MinIO; M9_MATCH_S3_ENDPOINT points the tool at the
        # same server over loopback (still checked by __init__).
        endpoint = os.environ.get("M9_MATCH_S3_ENDPOINT") or env["S3_ENDPOINT"]
        return cls(endpoint, env[bucket_var], env["S3_ACCESS_KEY_ID"], env["S3_SECRET_ACCESS_KEY"], env.get("S3_REGION") or "us-east-1", **kw)

    def _sign(self, key: str, now: dt.datetime, method: str = "GET", body: bytes = b"", content_type: str | None = None) -> tuple[str, dict]:
        path = "/" + quote(self.bucket, safe="") + "/" + quote(key, safe="/")
        amz = now.strftime("%Y%m%dT%H%M%SZ")
        day = amz[:8]
        payload = hashlib.sha256(body).hexdigest()
        headers = {"host": self.host, "x-amz-content-sha256": payload, "x-amz-date": amz}
        if content_type:
            headers["content-type"] = content_type
        signed = ";".join(sorted(headers))
        canon = "\n".join([method, path, "", "".join(f"{h}:{headers[h]}\n" for h in sorted(headers)), signed, payload])
        scope = f"{day}/{self.region}/s3/aws4_request"
        sts = "\n".join(["AWS4-HMAC-SHA256", amz, scope, hashlib.sha256(canon.encode()).hexdigest()])

        def h(k, m):
            return hmac.new(k, m.encode(), hashlib.sha256).digest()

        k = h(h(h(h(("AWS4" + self._sk).encode(), day), self.region), "s3"), "aws4_request")
        sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
        headers["Authorization"] = f"AWS4-HMAC-SHA256 Credential={self._ak}/{scope}, SignedHeaders={signed}, Signature={sig}"
        return path, headers

    def get(self, key: str, now: dt.datetime | None = None) -> bytes:
        path, headers = self._sign(key, now or dt.datetime.now(dt.timezone.utc))
        req = urllib.request.Request(self.base + path, headers={k: v for k, v in headers.items() if k != "host"}, method="GET")
        try:
            with self._open(req, timeout=20) as resp:
                return resp.read()
        except urllib.error.HTTPError as ex:
            raise RuntimeError(f"GET {key} failed with HTTP {ex.code}") from None

    def put(self, key: str, body: bytes, content_type: str, now: dt.datetime | None = None) -> None:
        """Minimal SigV4 PUT (single part). Used only by `gen place` for the asset bucket."""
        path, headers = self._sign(key, now or dt.datetime.now(dt.timezone.utc), "PUT", body, content_type)
        req = urllib.request.Request(self.base + path, data=body, headers={k: v for k, v in headers.items() if k != "host"}, method="PUT")
        try:
            with self._open(req, timeout=60) as resp:
                resp.read()
        except urllib.error.HTTPError as ex:
            raise RuntimeError(f"PUT {key} failed with HTTP {ex.code}") from None
