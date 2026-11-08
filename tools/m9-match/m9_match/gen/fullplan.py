"""Full-room plan (M9-1c2-b): every object that has GEN photos, no 10-object and no per-category cap.

Per object: the best GEN view (score x sharpness x visibility) feeds SAM 3D; all views feed the multi-view texture.
Skip rules carry a reason that goes into the report; flat things (rugs, curtains, wall art, mirrors, panels) are not sent to
SAM 3D but get a textured flat proxy (a box with the photos projected on it).
"""
from __future__ import annotations

from ..roomdata import RoomData
from .ledger import ENDPOINTS

SAM3 = "fal-ai/sam-3/3d-objects"
SAM3_PRICE = ENDPOINTS[SAM3]["price"]
EXCLUDED_PREFIXES = ("structure.",)
FLAT_PREFIXES = ("textiles.rug", "textiles.carpet", "textiles.curtain", "textiles.blind", "decor.wall_art", "decor.mirror", "decor.picture", "decor.poster")
FLAT_THIN_M = 0.12  # any side under this on an otherwise big object = a panel (TV, painting) -> flat proxy
FLAT_BIG_M = 0.4
MIN_SIZE_M = 0.05
MIN_VIEW_VALUE = 1e-6


def flat_reason(obj: dict) -> str | None:
    cat = str(obj.get("category", ""))
    dims = [float(obj.get(k) or 0) for k in ("width", "height", "depth")]
    if cat.startswith(FLAT_PREFIXES):
        return f"flat category {cat}"
    if min(dims) < FLAT_THIN_M and max(dims) >= FLAT_BIG_M:
        return f"thin ({min(dims):.2f} m) panel"
    return None


def skip_reason(obj: dict, views: list) -> str | None:
    cat = str(obj.get("category", ""))
    if not obj.get("visible", True):
        return "not visible"
    if cat.startswith(EXCLUDED_PREFIXES):
        return "structure"
    if max(float(obj.get(k) or 0) for k in ("width", "height", "depth")) < MIN_SIZE_M:
        return "too small"
    if not views:
        return "no GEN photos"
    if not any(view_value(v) > MIN_VIEW_VALUE for v in views):
        return "no usable GEN photo (sharpness/visibility zero)"
    return None


def view_value(c) -> float:
    m = c.meta or {}
    score = m.get("score")
    return float(1.0 if score is None else score) * float(m.get("sharpness") or 0) * float(m.get("visibility") or 0)


def rect_of(meta: dict) -> list[float] | None:
    """objectRectInCrop -> [x, y, w, h] normalised. Accepts [x, y, w, h], {x, y, w|width, h|height} or {x0, y0, x1, y1}."""
    r = (meta or {}).get("objectRectInCrop")
    try:
        if isinstance(r, dict):
            if "x0" in r:
                return [float(r["x0"]), float(r["y0"]), float(r["x1"]) - float(r["x0"]), float(r["y1"]) - float(r["y0"])]
            return [float(r["x"]), float(r["y"]), float(r.get("w", r.get("width"))), float(r.get("h", r.get("height")))]
        if isinstance(r, (list, tuple)) and len(r) == 4:
            return [float(v) for v in r]
    except (KeyError, TypeError, ValueError):
        pass
    return None


def azimuth_bin8(meta: dict, fallback: int = 0) -> int:
    az = (meta or {}).get("azimuthDeg")
    return int(float(az) // 45) % 8 if isinstance(az, (int, float)) else fallback * 2


def build_full_plan(room: RoomData, times: dict | None = None) -> dict:
    gens: dict[str, list] = {}
    for c in room.crops:
        if getattr(c, "kind", "MATCH") == "GEN":
            gens.setdefault(c.object_ref, []).append(c)
    objects, skipped = [], []
    for o in room.document.get("capturedObjects", []):
        oid = str(o.get("id"))
        views = sorted(gens.get(oid, []), key=lambda c: c.index)
        why = skip_reason(o, views)
        if why:
            skipped.append({"object_id": oid, "category": o.get("category"), "reason": why})
            continue
        best = max(views, key=lambda c: (view_value(c), -c.index))
        m = best.meta or {}
        flat = flat_reason(o)
        pos = o.get("position") or {}
        objects.append({
            "object_id": oid, "category": str(o["category"]), "raw_category": o.get("rawCategory"),
            "box": {"w": float(o["width"]), "h": float(o["height"]), "d": float(o["depth"])},
            "pose": {"x": float(pos.get("x") or 0), "y": float(pos.get("y") or 0), "z": float(pos.get("z") or 0), "rotationY": float(o.get("rotationY") or 0)},
            "strategy": "FLAT" if flat else "SAM3D", "flat_reason": flat,
            "crop_index": best.index, "azimuth_bin": azimuth_bin8(m), "score": float(m.get("score") or 0), "sharpness": float(m.get("sharpness") or 0),
            "visibility": float(m.get("visibility") or 0), "rank_value": view_value(best), "crop_created_at": (times or {}).get((oid, best.index, "GEN")),
            "box_in_crop": rect_of(m), "crop_key": best.storage_key, "crop_sha256": best.sha256,
            "views": [{"index": v.index, "quadrant": v.azimuth_bin, "key": v.storage_key, "sha256": v.sha256, "width": v.width, "height": v.height, "meta": v.meta,
                       "value": view_value(v)} for v in views if view_value(v) > MIN_VIEW_VALUE],
        })
    objects.sort(key=lambda p: (-p["rank_value"], p["object_id"]))
    n_sam = sum(1 for p in objects if p["strategy"] == "SAM3D")
    calls = [{"object_id": p["object_id"], "endpoint": SAM3, "variant": "v2", "price": SAM3_PRICE} for p in objects if p["strategy"] == "SAM3D"]
    return {
        "room_id": room.room_id, "mode": "full-room", "total_usd": round(n_sam * SAM3_PRICE, 6), "objects": objects, "calls": calls, "subset": [], "skipped": skipped,
        "n_sam3d": n_sam, "n_flat": len(objects) - n_sam,
        "rules": f"every object with GEN photos; SAM 3D on the best view; flat categories {FLAT_PREFIXES} or a side < {FLAT_THIN_M} m on a >= {FLAT_BIG_M} m object get a textured flat proxy; "
                 "skipped: structure.*, invisible, < 5 cm, no usable GEN photo",
    }


def render_full_plan(plan: dict) -> str:
    L = [f"room {plan['room_id']}: {len(plan['objects'])} object(s) planned ({plan['n_sam3d']} SAM 3D, {plan['n_flat']} flat proxy), {len(plan['skipped'])} skipped"]
    for i, o in enumerate(plan["objects"], 1):
        b = o["box"]
        L.append(f"{i:3d}. {o['object_id'][:8]}  {o['category']:<24} {o['strategy']:<6} {len(o['views'])} view(s)  box {b['w']:.2f}x{b['h']:.2f}x{b['d']:.2f} m" + (f"  [{o['flat_reason']}]" if o["flat_reason"] else ""))
    for s in plan["skipped"]:
        L.append(f"  skip {str(s['object_id'])[:8]} {s['category']}: {s['reason']}")
    L.append(f"cost: {plan['n_sam3d']} x ${SAM3_PRICE:.3f} = ${plan['total_usd']:.3f}")
    return "\n".join(L)
