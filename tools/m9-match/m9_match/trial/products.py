"""Catalogue products that have a validated GLB (keyif_m9, read-only SELECT) and the local image index for thumbnails."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from ..gates import bounds_agree
from ..paths import data_root

PRODUCTS_SQL = """
SELECT DISTINCT ON (p.id) p.id, p.name, p.width, p.height, p.depth, c.slug, p.anchor_type::text, p.materials, p.colours,
       a.glb_url, a.glb_object_key, a.bounds_width, a.bounds_height, a.bounds_depth
FROM products p
JOIN categories c ON c.id = p.category_id
JOIN assets_3d a ON a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED'
WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.kind = 'OBJECT' AND p.is_bundle = false
ORDER BY p.id, a.version DESC
"""
CHILDREN_SQL = "SELECT p.slug, c.slug FROM categories c JOIN categories p ON p.id = c.parent_id"


@dataclass(frozen=True)
class Product:
    product_id: str
    name: str
    w: float
    h: float
    d: float
    slug: str
    anchor: str
    materials: tuple[str, ...]
    glb_url: str
    glb_key: str
    bounds_ok: bool
    family_id: str | None = None

    @property
    def dims(self) -> tuple[float, float, float]:
        return (self.w, self.h, self.d)


# Catalogue size families, curtains only (the trial's width-only rule needs them); other categories keep the derived families.
FAMILY_SQL = ("SELECT fm.product_id, fm.family_id FROM product_family_members fm JOIN products p ON p.id = fm.product_id "
              "JOIN categories c ON c.id = p.category_id WHERE c.slug = 'perde' ORDER BY fm.product_id, fm.family_id")


def fetch_products(conn, fam_map: dict | None = None) -> list[Product]:
    # derived image families win; catalogue curtain size families fill the rest (one family per product: the first by id)
    db_fams: dict[str, str] = {}
    for r in conn.run(FAMILY_SQL):
        db_fams.setdefault(str(r[0]), str(r[1]))
    fam_map = {**db_fams, **(fam_map or {})}
    out = []
    for r in conn.run(PRODUCTS_SQL):
        dims = (float(r[2] or 0), float(r[3] or 0), float(r[4] or 0))
        bounds = tuple(float(x) if x is not None else 0.0 for x in (r[11], r[12], r[13]))
        out.append(Product(str(r[0]), str(r[1] or ""), *dims, str(r[5]), str(r[6] or ""), tuple(r[7] or ()), str(r[9] or ""), str(r[10] or ""),
                           bounds_agree(dims, bounds) if all(b > 0 for b in bounds) else True, fam_map.get(str(r[0]))))
    return out


def fetch_children(conn) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for parent, child in conn.run(CHILDREN_SQL):
        out.setdefault(str(parent), []).append(str(child))
    return out


def image_index(root: Path | None = None) -> dict[str, dict]:
    """image_id -> {"url", "file" (absolute path or None)} from the image job's index.jsonl (status ok only)."""
    root = Path(root) if root else data_root() / "images"
    path = root / "index.jsonl"
    out: dict[str, dict] = {}
    if not path.is_file():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        d = json.loads(line)
        if d.get("status") == "ok":
            f = root / d["file"] if d.get("file") else None
            out[d["image_id"]] = {"url": d.get("url"), "file": str(f) if f and f.is_file() else None, "product_id": d.get("product_id")}
    return out
