"""Annotations: LVIS category lists + per-object Sketchfab metadata (licence, author, source URL, thumbnails, face count).

Files (all under ~/m9-match-data/objaverse/raw/): lvis-annotations.json.gz, object-paths.json.gz, metadata/<shard>.json.gz.
Outputs: candidates.jsonl (one line per kept object: category + licence filter applied), selection-report.json (counts)."""
from __future__ import annotations

import gzip
import json
from pathlib import Path

from ..gen.common import write_json, write_private
from . import categories, fetch, licence

FACE_MIN, FACE_MAX = 300, 300_000  # metadata-level triangle range (Sketchfab faceCount); GLB-level count is re-checked after download


def read_gz_json(path: Path):
    with gzip.open(path, "rb") as f:
        return json.loads(f.read())


def shard_of(path: str) -> str | None:
    """'glbs/000-023/<uid>.glb' -> '000-023'."""
    parts = str(path).split("/")
    if len(parts) == 3 and fetch.SHARD_RE.match(parts[1]):
        return parts[1]
    return None


def record_from_meta(uid: str, meta: dict, kept: dict, glb_path: str) -> dict:
    """The fields kept for every object: uid, name, licence, author, source URL, plus what the filters and the scorer need."""
    user = meta.get("user") or {}
    thumbs = [t for t in ((meta.get("thumbnails") or {}).get("images") or []) if isinstance(t, dict)]
    # the smallest thumbnail that is at least 512 px wide (720 wide in practice), else the widest one
    ok = sorted((t for t in thumbs if int(t.get("width") or 0) >= 512), key=lambda t: int(t.get("width") or 0))
    pick = ok[0] if ok else (max(thumbs, key=lambda t: int(t.get("width") or 0)) if thumbs else None)
    url = str(pick.get("url")) if pick else ""
    return {
        "uid": uid, "name": str(meta.get("name") or "")[:200], "licence": licence.slug_of(meta.get("license")), "spdx": licence.spdx(meta.get("license")),
        "author": str(user.get("displayName") or user.get("username") or "")[:120], "author_url": str(user.get("profileUrl") or ""),
        "source_url": f"https://sketchfab.com/3d-models/{uid}", "lvis": kept["lvis"], "capture": kept["capture"], "glb_path": glb_path,
        "face_count": meta.get("faceCount"), "vertex_count": meta.get("vertexCount"), "animations": meta.get("animationCount"),
        "age_restricted": bool(meta.get("isAgeRestricted")), "thumb_url": url if fetch.THUMB_RE.match(url) else "",
        "tags": [str(t.get("name")) for t in (meta.get("tags") or []) if isinstance(t, dict)][:12],
    }


def meta_ok(rec: dict) -> tuple[bool, str]:
    """Metadata-level quality prefilter (before any GLB is downloaded)."""
    if rec["age_restricted"]:
        return False, "age_restricted"
    if not rec["thumb_url"]:
        return False, "no_thumbnail"
    fc = rec["face_count"]
    if isinstance(fc, int) and not (FACE_MIN <= fc <= FACE_MAX):
        return False, "faces_out_of_range"
    if (rec["animations"] or 0) > 0:
        return False, "animated"
    return True, ""


def needed_shards(kept: dict[str, dict], paths: dict[str, str]) -> list[str]:
    return sorted({s for uid in kept if (s := shard_of(paths.get(uid, ""))) is not None})


def fetch_meta(root: Path, *, interval: float = 0.3, out=print) -> dict:
    """Download the LVIS list, the object paths and the metadata shards that hold kept-category objects."""
    raw = fetch.ensure_private_dir(root / "raw")
    guard = fetch.DiskGuard(root)
    for name, cap in (("lvis-annotations.json.gz", 5 * 10**6), ("object-paths.json.gz", 60 * 10**6)):
        if not (raw / name).is_file():
            n = fetch.download(f"{fetch.HF_BASE}/{name}", raw / name, guard=guard, max_bytes=cap)
            out(f"downloaded {name} ({n} bytes)")
    lvis = read_gz_json(raw / "lvis-annotations.json.gz")
    paths = read_gz_json(raw / "object-paths.json.gz")
    kept = categories.split_by_category(lvis)
    shards = needed_shards(kept, paths)
    mdir = fetch.ensure_private_dir(raw / "metadata")
    for i, s in enumerate(shards, 1):
        dest = mdir / f"{s}.json.gz"
        if dest.is_file():
            continue
        n = fetch.download(f"{fetch.HF_BASE}/metadata/{s}.json.gz", dest, guard=guard, max_bytes=40 * 10**6, interval=interval)
        out(f"[{i}/{len(shards)}] metadata/{s}.json.gz ({n} bytes), disk {guard.used() / 1e6:.0f} MB")
    return {"lvis_total": len({u for v in lvis.values() for u in v}), "kept_category": len(kept), "shards": len(shards)}


def select(root: Path) -> dict:
    """candidates.jsonl = kept categories + licence CC0/CC-BY + metadata quality prefilter. Counts go to selection-report.json."""
    raw = root / "raw"
    lvis = read_gz_json(raw / "lvis-annotations.json.gz")
    paths = read_gz_json(raw / "object-paths.json.gz")
    kept = categories.split_by_category(lvis)
    by_shard: dict[str, list[str]] = {}
    for uid in kept:
        s = shard_of(paths.get(uid, ""))
        if s:
            by_shard.setdefault(s, []).append(uid)
    counts = {"lvis_total_objects": len({u for v in lvis.values() for u in v}), "lvis_categories": len(lvis), "kept_categories": len({n for n in lvis if categories.capture_key_for(n)}),
              "kept_after_category": len(kept), "no_path": sum(1 for u in kept if not shard_of(paths.get(u, ""))), "metadata_missing": 0,
              "licence_counts_after_category": {}, "kept_after_licence": 0, "excluded_by_meta_quality": {}, "kept_after_meta_quality": 0}
    lic_counts: dict[str, int] = {}
    rows = []
    for s, uids in sorted(by_shard.items()):
        p = raw / "metadata" / f"{s}.json.gz"
        if not p.is_file():
            counts["metadata_missing"] += len(uids)
            continue
        md = read_gz_json(p)
        for uid in uids:
            m = md.get(uid)
            if not isinstance(m, dict):
                counts["metadata_missing"] += 1
                continue
            lic = licence.slug_of(m.get("license")) or "unknown"
            lic_counts[lic] = lic_counts.get(lic, 0) + 1
            if not licence.is_allowed(m.get("license")):
                continue
            counts["kept_after_licence"] += 1
            rec = record_from_meta(uid, m, kept[uid], paths[uid])
            ok, why = meta_ok(rec)
            if not ok:
                counts["excluded_by_meta_quality"][why] = counts["excluded_by_meta_quality"].get(why, 0) + 1
                continue
            rows.append(rec)
    counts["licence_counts_after_category"] = dict(sorted(lic_counts.items(), key=lambda kv: -kv[1]))
    counts["kept_after_meta_quality"] = len(rows)
    rows.sort(key=lambda r: (r["capture"], r["uid"]))
    counts["by_capture_key"] = {}
    for r in rows:
        counts["by_capture_key"][r["capture"]] = counts["by_capture_key"].get(r["capture"], 0) + 1
    write_private(root / "candidates.jsonl", "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    write_json(root / "selection-report.json", counts)
    return counts
