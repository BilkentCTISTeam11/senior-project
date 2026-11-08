"""Captured objects of one room as the trial sees them: effective category (owner labels may override), category compatibility with
catalogue slugs, footprint geometry and the A-candidate flag. Pure functions, no I/O except `load_labels`."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from .. import catalog

# Wall-type things: width/depth are not interchangeable and they hang on a wall.
WALL_PREFIXES = ("decor.mirror", "decor.wall_art", "appliances.range_hood", "climate.air_conditioner", "textiles.curtain", "kitchen.wall_cabinet", "textiles.blind")
NON_REPLACEABLE_PREFIXES = ("structure.",)
KITCHEN_APPLIANCES = ("appliances.refrigerator", "appliances.oven", "appliances.dishwasher", "appliances.hob", "appliances.range", "appliances.microwave", "appliances.freezer")
A_KITCHEN_CATEGORIES = ("kitchen.base_cabinet", "kitchen.wall_cabinet", "kitchen.tall_cabinet")
ADJACENT_GAP_M = 0.15

# capture category (longest prefix wins) -> [(catalogue slug, compatibility 0..1)]. Anything not listed falls back to the
# CAPTURE_CATEGORY_SLUG mapping at weight 1.0 (plus its children at 0.6 when that slug is a root group).
COMPAT: dict[str, list[tuple[str, float]]] = {
    "seating.chair": [("sandalye", 1.0), ("misafir-sandalyesi", 1.0), ("calisma-koltugu", 0.5), ("tabure", 0.4)],
    "seating.armchair": [("koltuk", 1.0), ("berjer", 1.0), ("armut-koltuk", 0.9), ("puf", 0.3)],
    "seating.lounge_chair": [("berjer", 1.0), ("koltuk", 0.9), ("armut-koltuk", 0.8)],
    "seating.sofa": [("kanepe", 1.0), ("moduler-kanepe", 0.9), ("koltuk", 0.35)],
    "seating.corner_sofa": [("moduler-kanepe", 1.0), ("kanepe", 0.9)],
    "tables.coffee": [("sehpa", 1.0), ("yan-sehpa", 0.8), ("puf", 0.3)],
    "tables.side": [("yan-sehpa", 1.0), ("sehpa", 0.9), ("komodin", 0.4)],
    "tables.dining": [("yemek-masasi", 1.0), ("calisma-masasi", 0.3)],
    "tables.console": [("konsol-dresuar", 1.0), ("sifonyer", 0.5), ("tv-unitesi", 0.5), ("dolap", 0.4)],
    "tables": [("sehpa", 0.8), ("yan-sehpa", 0.8), ("yemek-masasi", 0.7), ("calisma-masasi", 0.4), ("puf", 0.3)],
    "decor.plant": [("bitki", 1.0)],
    "decor.mirror": [("ayna", 1.0)],
    "decor.wall_art": [("tablo", 1.0)],
    "lighting.chandelier": [("avize-sarkit", 1.0), ("plafonyer", 0.4)],
    "textiles.rug": [("hali", 1.0)],
    "textiles.curtain": [("perde", 1.0), ("stor", 0.5)],
    "storage.bookcase": [("kitaplik", 1.0), ("duvar-rafi", 0.5), ("dolap", 0.4)],
    "storage.tv_unit": [("tv-unitesi", 1.0), ("konsol-dresuar", 0.8), ("dolap", 0.4)],
    "storage.sideboard": [("konsol-dresuar", 1.0), ("dolap", 0.6), ("sifonyer", 0.5)],
    "storage.cabinet": [("dolap", 1.0), ("konsol-dresuar", 0.8), ("sifonyer", 0.8), ("tv-unitesi", 0.6), ("vitrin", 0.6), ("mutfak-dolabi", 0.6), ("kitaplik", 0.5), ("ayakkabilik-portmanto", 0.5), ("gardirop", 0.4)],
    "kitchen.wall_cabinet": [("mutfak-dolabi", 1.0), ("dolap", 0.4), ("duvar-rafi", 0.4)],
    "kitchen.tall_cabinet": [("mutfak-dolabi", 1.0), ("dolap", 0.5), ("gardirop", 0.4)],
    "kitchen.base_cabinet": [("mutfak-dolabi", 1.0), ("dolap", 0.5), ("konsol-dresuar", 0.4)],
    "lighting.wall_sconce": [("duvar-aplik", 1.0)],
    "lighting.spotlight": [("spot", 1.0), ("ray-spot", 0.5)],
}


def compat_for(category: str, slug_map: dict | None = None, children_of: dict[str, list[str]] | None = None) -> dict[str, float]:
    """{catalogue slug: compatibility} for a capture category."""
    parts = category.split(".")
    while parts:
        key = ".".join(parts)
        if key in COMPAT:
            return dict(COMPAT[key])
        parts.pop()
    slug = catalog.slug_for_capture_key(category, slug_map if slug_map is not None else catalog.capture_slug_map())
    if not slug:
        return {}
    out = {slug: 1.0}
    for ch in (children_of or {}).get(slug, []):
        out.setdefault(ch, 0.6)
    return out


@dataclass
class TrialObject:
    id: str
    category: str  # effective category (an owner label may override the scan's)
    scan_category: str
    source: str
    w: float
    h: float
    d: float
    color_hex: str | None
    x: float
    y: float
    z: float
    rotation_y: float
    has_generated: bool = False
    replaceable: bool = True
    skip_reason: str | None = None
    label: dict = field(default_factory=dict)  # the owner's label entry, if any

    @property
    def short(self) -> str:
        return self.id[:8]

    @property
    def dims(self) -> tuple[float, float, float]:
        return (self.w, self.h, self.d)

    @property
    def wall_type(self) -> bool:
        return self.category.startswith(WALL_PREFIXES)


def load_labels(path: Path | None) -> dict:
    """Owner labels: {"<object id or 8-char prefix>": {"label", "category", "path", "flag"}, "_notes": {...}}. Unknown keys are kept."""
    if path is None:
        return {}
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("labels file must be a JSON object")
    for k, v in data.items():
        if not k.startswith("_") and not isinstance(v, dict):
            raise ValueError(f"label {k!r} must be an object")
        if isinstance(v, dict) and v.get("path") not in (None, "A-candidate", "B", "keep-box"):
            raise ValueError(f"label {k!r}: path must be A-candidate, B or keep-box")
    return data


def label_for(object_id: str, labels: dict) -> dict:
    if object_id in labels and isinstance(labels[object_id], dict):
        return labels[object_id]
    hits = [k for k in labels if not k.startswith("_") and len(k) >= 6 and object_id.startswith(k)]
    if len(hits) > 1:
        raise ValueError(f"label prefix ambiguous for {object_id}: {hits}")
    return labels[hits[0]] if hits else {}


def objects_from_document(document: dict, labels: dict | None = None) -> list[TrialObject]:
    labels = labels or {}
    out = []
    for o in document.get("capturedObjects", []):
        if not o.get("visible", True):
            continue
        oid = str(o["id"])
        lab = label_for(oid, labels)
        scan_cat = str(o.get("category", ""))
        cat = str(lab.get("category") or scan_cat)
        pos = o.get("position") or {}
        reason = "structure (never replaced)" if scan_cat.startswith(NON_REPLACEABLE_PREFIXES) else None
        out.append(TrialObject(
            id=oid, category=cat, scan_category=scan_cat, source=str(o.get("source", "")),
            w=float(o.get("width") or 0), h=float(o.get("height") or 0), d=float(o.get("depth") or 0),
            color_hex=o.get("colorHex") or None, x=float(pos.get("x", 0)), y=float(pos.get("y", 0)), z=float(pos.get("z", 0)),
            rotation_y=float(o.get("rotationY") or 0), has_generated=bool(o.get("generatedModel")),
            replaceable=reason is None, skip_reason=reason, label=lab,
        ))
    return sorted(out, key=lambda o: (o.category, o.id))


# ---------------------------------------------------------------- footprints, A-candidates


def footprint(o: TrialObject) -> list[tuple[float, float]]:
    c, s = math.cos(o.rotation_y), math.sin(o.rotation_y)
    pts = []
    for dx, dz in ((-o.w / 2, -o.d / 2), (o.w / 2, -o.d / 2), (o.w / 2, o.d / 2), (-o.w / 2, o.d / 2)):
        pts.append((o.x + dx * c + dz * s, o.z - dx * s + dz * c))
    return pts


def _seg_dist(p, a, b) -> float:
    ax, az, bx, bz = a[0], a[1], b[0], b[1]
    vx, vz = bx - ax, bz - az
    L = vx * vx + vz * vz
    t = 0.0 if L == 0 else max(0.0, min(1.0, ((p[0] - ax) * vx + (p[1] - az) * vz) / L))
    return math.hypot(p[0] - (ax + t * vx), p[1] - (az + t * vz))


def _inside(p, poly) -> bool:
    inside = False
    n = len(poly)
    for i in range(n):
        (x1, z1), (x2, z2) = poly[i], poly[(i + 1) % n]
        if (z1 > p[1]) != (z2 > p[1]) and p[0] < (x2 - x1) * (p[1] - z1) / (z2 - z1) + x1:
            inside = not inside
    return inside


def footprint_gap(a: TrialObject, b: TrialObject) -> float:
    """Distance in metres between the two floor footprints (0 when they touch or overlap)."""
    pa, pb = footprint(a), footprint(b)
    if any(_inside(p, pb) for p in pa) or any(_inside(p, pa) for p in pb):
        return 0.0
    best = math.inf
    for poly, other in ((pa, pb), (pb, pa)):
        for p in poly:
            for i in range(4):
                best = min(best, _seg_dist(p, other[i], other[(i + 1) % 4]))
    return best


def a_candidates(objects: list[TrialObject], gap: float = ADJACENT_GAP_M) -> dict[str, dict]:
    """{object id: {"reason", "adjacent_to", "flag"}}. Rules (owner 2026-11-09): kitchen base/wall/tall cabinets; storage boxes
    adjacent to a kitchen appliance; an owner label with path A-candidate. Planner flag only, nothing is built here."""
    out: dict[str, dict] = {}
    appliances = [o for o in objects if o.category.startswith(KITCHEN_APPLIANCES)]
    for o in objects:
        if not o.replaceable:
            continue
        forced = o.label.get("path")
        if forced in ("B", "keep-box"):
            continue
        entry = None
        if forced == "A-candidate":
            entry = {"reason": "owner label", "adjacent_to": []}
        elif o.category.startswith(A_KITCHEN_CATEGORIES):
            entry = {"reason": f"kitchen cabinet ({o.category})", "adjacent_to": []}
        elif o.category.startswith("storage.cabinet") and not o.label.get("category"):
            near = [a.short for a in appliances if footprint_gap(o, a) <= gap]
            if near:
                entry = {"reason": "storage box adjacent to a kitchen appliance", "adjacent_to": near}
        if entry:
            if o.label.get("flag"):
                entry["flag"] = o.label["flag"]
            out[o.id] = entry
    return out
