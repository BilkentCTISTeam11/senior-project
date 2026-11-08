"""`gen place`: put chosen fitted.glb files into the LOCAL asset bucket and set `generatedModel` on the named captured objects.

Writes to the keyif_m9 room row only (loopback + database allowlist); the row is backed up to a file first; only the named
objects' `generatedModel` ({key, source, fit}) changes. A key, never a URL. Re-placing the same file reuses its key (idempotent).
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import time
import uuid
from pathlib import Path

from .. import catalog
from ..roomdata import ROOM_DATABASES, check_room_dsn
from .common import ENDPOINT_SOURCE, call_dir, read_json, room_dir, safe, split_pick, write_json, write_private
from .fit import fit_dir

KEY_RE = re.compile(r"^gen/[0-9a-f-]{36}/[0-9a-f-]{36}\.glb$")
CONTENT_TYPE = "model/gltf-binary"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def connect_room_write(dsn: str):  # pragma: no cover - needs a database
    params = check_room_dsn(dsn)
    import pg8000.native

    return pg8000.native.Connection(**params)


def asset_writer_from_env():  # pragma: no cover - reads the real .env
    """S3Reader for the asset bucket (the one ASSET_PUBLIC_URL serves). Endpoint may be overridden with M9_MATCH_S3_ENDPOINT."""
    from urllib.parse import urlsplit

    from ..roomdata import API_ENV, S3Reader, read_env

    env = read_env(API_ENV)
    pub = (env.get("ASSET_PUBLIC_URL") or "").rstrip("/")
    if not pub or urlsplit(pub).path.strip("/") != env.get("S3_BUCKET"):
        raise ValueError("ASSET_PUBLIC_URL does not point at S3_BUCKET; refusing to guess the asset bucket")
    return S3Reader.from_env_file(API_ENV, bucket_var="S3_BUCKET")


def parse_pairs(items: list[str], what: str) -> dict[str, str]:
    out = {}
    for it in items or []:
        if "=" not in it:
            raise ValueError(f"{what} expects OBJECT=VALUE, got {it!r}")
        k, v = it.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def resolve_object(plan: dict, ref: str) -> str:
    ids = [o["object_id"] for o in plan["objects"]]
    hits = [i for i in ids if i == ref] or [i for i in ids if len(ref) >= 8 and i.startswith(ref)]
    if len(hits) != 1:
        raise ValueError(f"object {ref!r} is not (uniquely) in the plan")
    return hits[0]


def place(room_id: str, picks: dict[str, str], *, plan: dict, conn, s3, yaw: dict[str, float] | None = None, now=time.time, new_uuid=lambda: str(uuid.uuid4()), out=print) -> dict:
    """picks: {object_id: endpoint}. conn: pg8000.native-like (run(sql, **params)); s3: object with put(key, body, content_type)."""
    safe(room_id)
    rd = room_dir(room_id)
    objs = {o["object_id"]: o for o in plan["objects"]}
    for oid, ep in picks.items():
        if oid not in objs:
            raise ValueError(f"object {oid} is not in the plan")
        if split_pick(ep)[0] not in ENDPOINT_SOURCE:
            raise ValueError(f"unknown endpoint {ep!r}")
    # optional yaw override: refit the pick with an extra rotation (90 deg steps)
    for oid, deg in (yaw or {}).items():
        if oid not in picks:
            raise ValueError(f"--yaw {oid}: object is not among the picks")
        if float(deg) % 90 != 0:
            raise ValueError("--yaw is in 90 degree steps")
        o = objs[oid]
        fit_dir(call_dir(room_id, oid, *split_pick(picks[oid])), category=o["category"], box=o["box"], azimuth_bin=o["azimuth_bin"], yaw_override_deg=float(deg), now=now)
    glbs = {}
    for oid, ep in picks.items():
        d = call_dir(room_id, oid, *split_pick(ep))
        fit = read_json(d / "fit.json")
        if not (d / "fitted.glb").is_file() or not fit:
            raise ValueError(f"{oid}/{ep}: no fitted.glb; run `gen fit` first")
        glbs[oid] = ((d / "fitted.glb").read_bytes(), fit)

    conn.run("START TRANSACTION")
    try:
        rows = conn.run("SELECT document FROM rooms WHERE id = :id AND deleted_at IS NULL FOR UPDATE", id=room_id)
        if not rows:
            raise ValueError(f"room {room_id} not found (or deleted)")
        doc = rows[0][0]
        doc = json.loads(doc) if isinstance(doc, (str, bytes)) else doc
        present = {str(o.get("id")) for o in doc.get("capturedObjects", [])}
        missing = [o for o in picks if o not in present]
        if missing:
            raise ValueError(f"objects not in the room document: {missing}")
        # backup of the row BEFORE any write
        bdir = rd / "backups"
        bdir.mkdir(mode=0o700, exist_ok=True)
        backup = bdir / f"room-{room_id}-{int(now())}.json"
        write_private(backup, json.dumps({"room_id": room_id, "backed_up_at": now(), "document": doc}, ensure_ascii=False))
        placed = read_json(rd / "placed.json", {})
        new_doc = copy.deepcopy(doc)
        report = {}
        for o in new_doc["capturedObjects"]:
            oid = str(o.get("id"))
            if oid not in picks:
                continue
            body, fit = glbs[oid]
            sha = hashlib.sha256(body).hexdigest()
            prev = placed.get(oid)
            t0 = now()
            if prev and prev.get("sha256") == sha and KEY_RE.match(prev["key"]):
                key, uploaded = prev["key"], False
            else:
                key = f"gen/{room_id}/{new_uuid()}.glb"
                if not KEY_RE.match(key):
                    raise ValueError(f"room id {room_id!r} does not make a valid asset key")
                s3.put(key, body, CONTENT_TYPE)
                uploaded = True
            o["generatedModel"] = {"key": key, "source": ENDPOINT_SOURCE[split_pick(picks[oid])[0]], "fit": fit["fit"]}
            placed[oid] = {"key": key, "sha256": sha, "endpoint": picks[oid], "placed_at": now(), "upload_s": round(now() - t0, 3), "bytes": len(body)}
            report[oid] = {"key": key, "uploaded": uploaded, "fit": fit["fit"], "source": ENDPOINT_SOURCE[split_pick(picks[oid])[0]]}
        changed = [o for o in picks if (next(x for x in doc["capturedObjects"] if str(x.get("id")) == o).get("generatedModel")) != next(x for x in new_doc["capturedObjects"] if str(x.get("id")) == o)["generatedModel"]]
        for a, b in zip(doc["capturedObjects"], new_doc["capturedObjects"]):  # nothing but the named objects' generatedModel may differ
            if str(a.get("id")) in picks:
                a2 = {k: v for k, v in b.items() if k != "generatedModel"}
                a1 = {k: v for k, v in a.items() if k != "generatedModel"}
                if a1 != a2:
                    raise RuntimeError("refusing: a non-generatedModel field changed")
            else:
                if a != b:
                    raise RuntimeError("refusing: an unnamed object changed")
        if {k: v for k, v in doc.items() if k != "capturedObjects"} != {k: v for k, v in new_doc.items() if k != "capturedObjects"}:
            raise RuntimeError("refusing: the document outside capturedObjects changed")
        if changed:
            conn.run("UPDATE rooms SET document = CAST(:doc AS jsonb), updated_at = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), updated_at + interval '1 millisecond') WHERE id = :id AND deleted_at IS NULL", doc=json.dumps(new_doc, ensure_ascii=False), id=room_id)
        conn.run("COMMIT")
    except BaseException:
        try:
            conn.run("ROLLBACK")
        except Exception:
            pass
        raise
    write_json(rd / "placed.json", placed)
    out(f"placed {len(picks)} object(s), {len(changed)} document change(s); backup {backup}")
    return {"backup": str(backup), "objects": report, "changed": changed}
