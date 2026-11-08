"""Object selection and the cost plan (spec: Inputs / Pipeline 1). Read-only: DB SELECT of the room + crop rows only."""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

from ..roomdata import RoomData
from .ledger import BUDGET, ENDPOINTS
from .common import ENDPOINT_ALIASES

N_OBJECTS = 10
SUBSET_ENDPOINTS = ("fal-ai/trellis-2", "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d")
MAX_PER_CATEGORY = 3
MIN_THIN_M = 0.12  # mirrors, wall art, TVs: flat things are a poor image-to-3D target
SUBSET_ROLES = (
    ("chair", lambda c: c == "seating.chair"),
    ("armchair/sofa", lambda c: c.startswith("seating.") and c != "seating.chair"),
    ("cabinet/storage", lambda c: c.startswith("storage.") or c == "kitchen.wall_cabinet"),
)
EXCLUDED_PREFIXES = ("structure.",)


@dataclass
class Pick:
    object_id: str
    category: str
    raw_category: str | None
    box: dict
    crop_index: int
    azimuth_bin: int
    score: float
    sharpness: float
    visibility: float
    rank_value: float
    crop_created_at: str | None
    box_in_crop: list | None
    crop_key: str
    crop_sha256: str
    subset_role: str | None = None


def _iso(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, dt.datetime):
        return v.replace(tzinfo=dt.timezone.utc).isoformat() if v.tzinfo is None else v.isoformat()
    return str(v)


def crop_times(conn, room_id: str) -> dict[tuple[str, int], str | None]:
    """created_at of every crop (naive UTC timestamps in the database). Falls back to nothing if the column is unavailable."""
    try:
        rows = conn.run('SELECT object_ref, "index", created_at FROM room_object_crops WHERE room_id = :id', id=room_id)
    except Exception:  # pragma: no cover - older schema
        return {}
    return {(str(r[0]), int(r[1])): _iso(r[2]) for r in rows}


def eligible(obj: dict) -> str | None:
    """None if usable, else the reason it is skipped."""
    cat = str(obj.get("category", ""))
    if not obj.get("visible", True):
        return "not visible"
    if cat.startswith(EXCLUDED_PREFIXES):
        return "structure"
    dims = [float(obj.get(k) or 0) for k in ("width", "height", "depth")]
    if min(dims) < MIN_THIN_M:
        return "thin (flat) object"
    return None


def best_crop(crops) -> tuple[object, float]:
    def val(c):
        m = c.meta or {}
        return float(m.get("score") or 0) * float(m.get("sharpness") or 0) * float(m.get("visibility") or 0)

    c = max(crops, key=lambda c: (val(c), -c.index))
    return c, val(c)


def rank_objects(room: RoomData, times: dict | None = None) -> tuple[list[Pick], list[dict]]:
    by_obj: dict[str, list] = {}
    for c in room.crops:
        if getattr(c, "kind", "MATCH") != "MATCH":
            continue  # GEN photos belong to the full-room plan (fullplan.py)
        by_obj.setdefault(c.object_ref, []).append(c)
    ranked, skipped = [], []
    for o in room.document.get("capturedObjects", []):
        oid = str(o.get("id"))
        why = eligible(o)
        if why is None and oid not in by_obj:
            why = "no crops"
        if why:
            skipped.append({"object_id": oid, "category": o.get("category"), "reason": why})
            continue
        c, val = best_crop(by_obj[oid])
        m = c.meta or {}
        ranked.append(Pick(oid, str(o["category"]), o.get("rawCategory"), {"w": float(o["width"]), "h": float(o["height"]), "d": float(o["depth"])}, c.index,
                           c.azimuth_bin, float(m.get("score") or 0), float(m.get("sharpness") or 0), float(m.get("visibility") or 0), val,
                           (times or {}).get((oid, c.index)), m.get("boxInCrop"), c.storage_key, c.sha256))
    ranked.sort(key=lambda p: (-p.rank_value, p.object_id))
    return ranked, skipped


def choose(ranked: list[Pick], n: int = N_OBJECTS, per_category: int = MAX_PER_CATEGORY) -> list[Pick]:
    chosen, count = [], {}
    for p in ranked:
        if count.get(p.category, 0) >= per_category:
            continue
        chosen.append(p)
        count[p.category] = count.get(p.category, 0) + 1
        if len(chosen) == n:
            break
    return chosen


def choose_subset(chosen: list[Pick], ranked: list[Pick], override: list[str] | None = None) -> list[Pick]:
    """The 3-model subset: best chair, best armchair/sofa, best cabinet/storage (owner can override by object id)."""
    by_id = {p.object_id: p for p in ranked}
    if override:
        missing = [o for o in override if o not in by_id]
        if missing:
            raise ValueError(f"subset objects not selectable (unknown, skipped or no crop): {missing}")
        out = [by_id[o] for o in dict.fromkeys(override)]
        for p in out:
            p.subset_role = "override"
        return out
    out = []
    for role, pred in SUBSET_ROLES:
        pool = [p for p in chosen if pred(p.category)] or [p for p in ranked if pred(p.category)]
        if pool:
            pool[0].subset_role = role
            out.append(pool[0])
    return out


def build_plan(room: RoomData, times: dict | None = None, subset_override: list[str] | None = None, n: int = N_OBJECTS) -> dict:
    ranked, skipped = rank_objects(room, times)
    chosen = choose(ranked, n)
    subset = choose_subset(chosen, ranked, subset_override)
    for p in subset:
        if p.object_id not in {c.object_id for c in chosen}:
            chosen.append(p)  # an override outside the top 10 still needs its SAM 3D call
    calls = [{"object_id": p.object_id, "endpoint": "fal-ai/sam-3/3d-objects", "price": ENDPOINTS["fal-ai/sam-3/3d-objects"]["price"]} for p in chosen]
    for p in subset:
        for ep in SUBSET_ENDPOINTS:
            calls.append({"object_id": p.object_id, "endpoint": ep, "price": ENDPOINTS[ep]["price"]})
    total = round(sum(c["price"] for c in calls), 6)
    if total > BUDGET + 1e-9:
        raise ValueError(f"plan costs ${total:.3f}, over the ${BUDGET:.2f} budget")
    return {
        "room_id": room.room_id,
        "budget": BUDGET,
        "total_usd": total,
        "objects": [p.__dict__ for p in chosen],
        "subset": [p.object_id for p in subset],
        "calls": calls,
        "skipped": skipped,
        "rules": f"rank = best crop score x sharpness x visibility; at most {MAX_PER_CATEGORY} per category; skipped: structure.*, objects with a side < {MIN_THIN_M} m",
    }


def render_plan(plan: dict) -> str:
    lines = [f"room {plan['room_id']}", f"{len(plan['objects'])} objects (SAM 3D), subset of {len(plan['subset'])} also on TRELLIS 2 + Hunyuan3D v3.1 Rapid", ""]
    sub = set(plan["subset"])
    for i, o in enumerate(plan["objects"], 1):
        b = o["box"]
        lines.append(f"{i:2d}. {o['object_id'][:8]}  {o['category']:<24} crop score {o['score']:5.2f}  sharp {o['sharpness']:6.1f}  vis {o['visibility']:.2f}  "
                     f"box {b['w']:.2f}x{b['h']:.2f}x{b['d']:.2f} m  bin {o['azimuth_bin']}" + (f"  [subset: {o['subset_role']}]" if o["object_id"] in sub else ""))
    lines.append("")
    by_ep: dict[str, list[float]] = {}
    for c in plan["calls"]:
        by_ep.setdefault(c["endpoint"], []).append(c["price"])
    inv = {v: k for k, v in ENDPOINT_ALIASES.items()}
    for ep, prices in by_ep.items():
        lines.append(f"{inv.get(ep, ep):<9} {ep:<46} {len(prices)} x ${prices[0]:.3f} = ${sum(prices):.3f}")
    lines.append(f"TOTAL {len(plan['calls'])} calls = ${plan['total_usd']:.3f} (budget ${plan['budget']:.2f}; headroom ${plan['budget'] - plan['total_usd']:.3f})")
    lines.append(f"rules: {plan['rules']}")
    return "\n".join(lines)
