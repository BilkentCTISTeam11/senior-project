"""Read-only access to the local catalogue copy (keyif_m9_catalog).

Only SELECTs are issued. The connection refuses any database outside the allowlist and any non-loopback host, and the session is
switched to read-only. Nothing here runs unless a caller connects explicitly; the tests use a fake connection.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Callable, Iterable, Sequence
from urllib.parse import urlsplit, unquote

from .paths import REPO_ROOT

ALLOWED_DATABASES = frozenset({"keyif_m9_catalog"})
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
DEFAULT_DSN = "postgresql://keyif:keyif@localhost:5432/keyif_m9_catalog"
CATALOG_TS = REPO_ROOT / "packages/scene-schema/src/taxonomy/catalog.ts"

_IMAGES_SQL_HEAD = """
SELECT pi.id, pi.product_id, pi.url, pi.sort_order, c.slug, p.name
FROM product_images pi
JOIN products p ON p.id = pi.product_id
JOIN categories c ON c.id = p.category_id
WHERE p.status = 'ACTIVE'
"""
IMAGES_SQL = _IMAGES_SQL_HEAD + "ORDER BY (c.slug = ANY(:priority)) DESC, c.slug, p.id, pi.sort_order, pi.id\n"
# an empty list has no usable type for ANY(...) in PostgreSQL, so that case skips the clause
IMAGES_SQL_NO_PRIORITY = _IMAGES_SQL_HEAD + "ORDER BY c.slug, p.id, pi.sort_order, pi.id\n"


@dataclass(frozen=True)
class ImageRef:
    image_id: str
    product_id: str
    url: str
    sort_order: int
    category_slug: str
    product_name: str = ""


def check_dsn(dsn: str, allowed=None) -> dict:
    """Validate the DSN against the allowlist and return connection parameters."""
    parts = urlsplit(dsn)
    if parts.scheme not in ("postgresql", "postgres"):
        raise ValueError("DSN must be a postgresql:// URL")
    host = parts.hostname or ""
    if host not in LOOPBACK_HOSTS:
        raise ValueError(f"refusing non-loopback database host {host!r}")
    database = (parts.path or "").lstrip("/")
    allowed = ALLOWED_DATABASES if allowed is None else allowed
    if database not in allowed:
        raise ValueError(f"refusing database {database!r}; allowed: {sorted(allowed)}")
    return {
        "user": unquote(parts.username or ""),
        "password": unquote(parts.password or ""),
        "host": host,
        "port": parts.port or 5432,
        "database": database,
    }


def connect_readonly(dsn: str = DEFAULT_DSN, allowed=None):  # pragma: no cover - needs a database
    params = check_dsn(dsn, allowed)
    import pg8000.native

    conn = pg8000.native.Connection(**params)
    conn.run("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
    return conn


def mapped_slugs(ts_path: Path = CATALOG_TS) -> list[str]:
    """Catalogue slugs that capture keys map to (CAPTURE_CATEGORY_SLUG), for 'mapped categories first'."""
    text = Path(ts_path).read_text(encoding="utf-8")
    block = text.split("CAPTURE_CATEGORY_SLUG", 1)[1].split("});", 1)[0]
    return sorted(set(re.findall(r":\s*'([a-z0-9-]+)'", block)))


def fetch_image_refs(conn, priority_slugs: Sequence[str] = ()) -> list[ImageRef]:
    """conn is anything with pg8000.native's run(sql, **params) -> rows."""
    if priority_slugs:
        rows = conn.run(IMAGES_SQL, priority=list(priority_slugs))
    else:
        rows = conn.run(IMAGES_SQL_NO_PRIORITY)
    return [ImageRef(str(r[0]), str(r[1]), str(r[2]), int(r[3] or 0), str(r[4]), str(r[5] or "")) for r in rows]


def read_manifest(path: Path) -> list[ImageRef]:
    """JSONL alternative to the database: one object per line with the ImageRef fields."""
    refs = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        d = json.loads(line)
        refs.append(
            ImageRef(
                d["image_id"],
                d["product_id"],
                d["url"],
                int(d.get("sort_order", 0)),
                d.get("category_slug", ""),
                d.get("product_name", ""),
            )
        )
    return refs


def write_manifest(path: Path, refs: Iterable[ImageRef]) -> None:
    with open(path, "w", encoding="utf-8") as f:
        for r in refs:
            f.write(json.dumps(asdict(r), ensure_ascii=False) + "\n")


LoadRefs = Callable[[], list[ImageRef]]


CANDIDATES_SQL = """
WITH RECURSIVE tree AS (
  SELECT id FROM categories WHERE slug = :slug
  UNION ALL
  SELECT c.id FROM categories c JOIN tree t ON c.parent_id = t.id
)
SELECT p.id, p.name, p.width, p.height, p.depth, cat.slug, fm.family_id
FROM products p
JOIN categories cat ON cat.id = p.category_id
LEFT JOIN product_family_members fm ON fm.product_id = p.id
WHERE p.status = 'ACTIVE' AND p.category_id IN (SELECT id FROM tree)
ORDER BY p.id
"""


@dataclass(frozen=True)
class ProductRef:
    product_id: str
    name: str
    width: float
    height: float
    depth: float
    category_slug: str
    family_id: str | None = None


def fetch_candidates(conn, slug: str) -> list[ProductRef]:
    """ACTIVE products of the category and all its descendants (read-only SELECT)."""
    rows = conn.run(CANDIDATES_SQL, slug=slug)
    return [ProductRef(str(r[0]), str(r[1] or ""), float(r[2] or 0), float(r[3] or 0), float(r[4] or 0), str(r[5]), None if r[6] is None else str(r[6])) for r in rows]


def capture_slug_map(ts_path: Path = CATALOG_TS) -> dict[str, str | None]:
    """Full CAPTURE_CATEGORY_SLUG as {capture key: slug or None}."""
    text = Path(ts_path).read_text(encoding="utf-8")
    block = text.split("CAPTURE_CATEGORY_SLUG", 1)[1].split("});", 1)[0]
    out: dict[str, str | None] = {}
    for m in re.finditer(r"""['"]?([A-Za-z0-9_.]+)['"]?\s*:\s*(?:'([a-z0-9-]+)'|(null))""", block):
        out[m.group(1)] = m.group(2)
    return out


def slug_for_capture_key(key: str, mapping: dict[str, str | None]) -> str | None:
    """Exact key, then dotted ancestors (as catalogCategoryForCaptureKey does); null/unknown -> None."""
    parts = key.split(".")
    while parts:
        k = ".".join(parts)
        if k in mapping:
            return mapping[k]
        parts.pop()
    return None
