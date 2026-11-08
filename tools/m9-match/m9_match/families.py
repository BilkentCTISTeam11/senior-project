"""Derived product families: products that share a catalogue image (same sha256) are variants / duplicate listings of one thing.

The DB table product_families is empty for the imported ABO products, so families are derived here. Only shared photos merge
products (union-find, transitive). Embedding similarity never merges: colour variants with their own photos stay separate.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from .paths import data_root, ensure_private_dir

FAMILIES_VERSION = 1
REASON = "shared_image"


def families_path() -> Path:
    return data_root() / "features" / "families.json"


class UnionFind:
    def __init__(self):
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        self.parent.setdefault(x, x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def family_id(members: list[str]) -> str:
    return "fam-" + hashlib.sha256("\n".join(sorted(members)).encode("utf-8")).hexdigest()[:12]


def build_families(pairs) -> list[dict]:
    """pairs: iterable of (product_id, sha256). Returns the multi-member families, sorted by id."""
    by_sha: dict[str, list[str]] = {}
    uf = UnionFind()
    for pid, sha in pairs:
        if not pid or not sha:
            continue
        uf.find(pid)
        by_sha.setdefault(sha, []).append(pid)
    for pids in by_sha.values():
        for p in pids[1:]:
            uf.union(pids[0], p)
    groups: dict[str, set[str]] = {}
    for pid in uf.parent:
        groups.setdefault(uf.find(pid), set()).add(pid)
    fams = [{"id": family_id(sorted(g)), "members": sorted(g), "reason": REASON} for g in groups.values() if len(g) > 1]
    return sorted(fams, key=lambda f: f["id"])


def read_pairs(root: Path | None = None) -> list[tuple[str, str]]:
    """(product_id, sha256) from features/images.jsonl and every embeddings/*/index.jsonl."""
    root = root or data_root()
    files = [root / "features" / "images.jsonl"] + sorted((root / "embeddings").glob("*/index.jsonl"))
    out = []
    for f in files:
        if not f.is_file():
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                out.append((d.get("product_id"), d.get("sha256")))
    return out


def write_families(fams: list[dict], path: Path | None = None) -> Path:
    path = path or families_path()
    ensure_private_dir(path.parent)
    body = {"version": FAMILIES_VERSION, "reason": REASON, "n_families": len(fams), "n_products": sum(len(f["members"]) for f in fams), "families": fams}
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps(body, indent=1, sort_keys=True))
    os.replace(tmp, path)
    return path


def load_families(path: Path | None = None) -> dict | None:
    """{'map': {product_id: family_id}, 'info': {...}} or None when the file is absent."""
    path = path or families_path()
    if not Path(path).is_file():
        return None
    raw = Path(path).read_bytes()
    d = json.loads(raw)
    fmap = {m: f["id"] for f in d["families"] for m in f["members"]}
    return {"map": fmap, "info": {"sha256": hashlib.sha256(raw).hexdigest(), "version": d.get("version"), "n_families": d.get("n_families"), "n_products": d.get("n_products")}}


def dedupe_family_candidates(rows: list[dict]) -> tuple[list[dict], int]:
    """rows best first. Keep the first row of every family_id; others become `family_members` of it. Ranks recomputed.
    Returns (kept, number_hidden). Rows without a family_id are never merged."""
    kept: list[dict] = []
    seen: dict[str, dict] = {}
    hidden = 0
    for r in rows:
        fid = r.get("family_id")
        if fid and fid in seen:
            seen[fid].setdefault("family_members", []).append({"product_id": r["product_id"], "name": r.get("name")})
            hidden += 1
            continue
        if fid:
            seen[fid] = r
        kept.append(r)
    for i, r in enumerate(kept, 1):
        r["rank"] = i
    return kept, hidden
