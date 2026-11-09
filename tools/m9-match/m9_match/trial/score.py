"""B: nearest-look scoring of catalogue products for one group.

score = weighted mean of the components that exist:
  category   compatibility of the product's catalogue category with the object's (objects.COMPAT)
  appearance shape/look: cosine of the object's photo vector against the product's catalogue photos (SigLIP 2 and DINOv2, best photo
             per product, mean over members with photos), mapped from [lo, hi] to [0, 1]
  material   zero-shot material overlap (SigLIP 2 text tower), photos only
  colour     exp(-dE2000 / 30) of the RoomPlan colour (or the masked crop colour) against the product's dominant colour
  size       1 - weighted mean relative axis error / 0.5, over all group members
`size` is reported twice: raw (scale 1, what the editor places today) and scaled (best uniform scale in +-15 %, a later editor feature).
Ranking uses the scaled score; `score_raw` and `score_tinted` (colour set to 1, a later tint feature) are reported next to it."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from ..colour import delta_e2000
from ..families import dedupe_family_candidates

SCALE_RANGE = 0.15
SCALE_STEPS = 31
AXIS_W = (1.0, 0.6, 1.0)  # w, h, d: RoomPlan heights are the least reliable axis
DIM_FLOOR = 0.08
ERR_AT_ZERO = 0.5
FIT_TOL = (0.15, 0.50, 0.15)  # after scaling: w, h, d relative to the (scaled) product. Height is loose on purpose: RoomPlan heights are
# inflated (chairs 1.29 m, base cabinets 1.20 m, M9-1e plan O3); a strict-height miss is reported as `height_off` instead of vetoing
HEIGHT_STRICT = 0.25
FIT_ABS = 0.04
WEIGHTS_PHOTO = {"category": 0.10, "appearance": 0.40, "material": 0.10, "colour": 0.10, "size": 0.30}
WEIGHTS_NO_PHOTO = {"category": 0.15, "colour": 0.25, "size": 0.60}
# cosine range mapped to 0..1 per model (starting values from the observed spread of crop-vs-catalogue cosines, see plan.json params)
APP_RANGE = {"siglip2": (0.45, 0.80), "dinov2": (0.10, 0.45)}
COLOUR_SCALE = 30.0
# Gathered textiles: the catalogue sells fixed widths (140/200/280) at a fixed drop, while RoomPlan boxes cover only the part of the
# curtain it saw. Size compares the width only (no +-15 % veto) and the family member with the nearest width wins; height is the product's.
FLEX_WIDTH_CATEGORIES = frozenset({"textiles.curtain"})


def _clip01(x: float) -> float:
    return max(0.0, min(1.0, x))


def axis_err(o: float, p: float) -> float:
    return abs(o - p) / max(o, p, DIM_FLOOR)


def _weighted_err(o: tuple, p: tuple) -> float:
    return sum(w * axis_err(a, b) for w, a, b in zip(AXIS_W, o, p)) / sum(AXIS_W)


def size_score_from_err(err: float) -> float:
    return _clip01(1.0 - err / ERR_AT_ZERO)


def fits(o: tuple, p: tuple) -> bool:
    return all(abs(a - b) <= max(t * b, FIT_ABS) + 1e-12 for a, b, t in zip(o, p, FIT_TOL))


def size_eval(members: list[tuple], prod: tuple, *, allow_swap: bool = True, scale_range: float = SCALE_RANGE) -> dict:
    """members: [(w, h, d)] of the group; prod: (w, h, d). Orientation: w/d may swap (not for wall things). The scale is one
    uniform factor for the whole group (it is one product applied to every member)."""
    orients = [(prod, False)] + ([((prod[2], prod[1], prod[0]), True)] if allow_swap and abs(prod[0] - prod[2]) > 1e-6 else [])
    scales = np.linspace(1 - scale_range, 1 + scale_range, SCALE_STEPS)

    def mean_err(p, s):
        return float(np.mean([_weighted_err(m, (p[0] * s, p[1] * s, p[2] * s)) for m in members]))

    raw = min(((mean_err(p, 1.0), sw, p) for p, sw in orients), key=lambda t: t[0])
    sc = min(((mean_err(p, float(s)), sw, p, float(s)) for p, sw in orients for s in scales), key=lambda t: (t[0], abs(t[3] - 1.0)))
    raw_p, sc_p, s = raw[2], sc[2], sc[3]
    return {
        "raw_score": size_score_from_err(raw[0]), "scaled_score": size_score_from_err(sc[0]),
        "raw_err": raw[0], "scaled_err": sc[0], "scale": s, "swapped_raw": raw[1], "swapped_scaled": sc[1],
        "fits_raw": all(fits(m, raw_p) for m in members),
        "fits_scaled": all(fits(m, (sc_p[0] * s, sc_p[1] * s, sc_p[2] * s)) for m in members),
        "_raw_p": raw_p, "_sc_p": (sc_p[0] * s, sc_p[1] * s, sc_p[2] * s),
    }


def width_eval(members: list[tuple], prod: tuple) -> dict:
    """Size for FLEX_WIDTH_CATEGORIES: width error only, scale 1, always fits (the drop is the product's own)."""
    err = float(np.mean([axis_err(m[0], prod[0]) for m in members]))
    sc = size_score_from_err(err)
    return {"raw_score": sc, "scaled_score": sc, "raw_err": err, "scaled_err": err, "scale": 1.0, "swapped_raw": False, "swapped_scaled": False,
            "fits_raw": True, "fits_scaled": True, "_raw_p": prod, "_sc_p": prod, "flex_width": True}


def member_size(dims: tuple, ev: dict) -> dict:
    """Per-member numbers for the table, using the orientation/scale the group chose."""
    if ev.get("flex_width"):
        sc = size_score_from_err(axis_err(dims[0], ev["_sc_p"][0]))
        return {"raw_score": sc, "scaled_score": sc}
    return {"raw_score": size_score_from_err(_weighted_err(dims, ev["_raw_p"])), "scaled_score": size_score_from_err(_weighted_err(dims, ev["_sc_p"]))}


def colour_score(obj_lab, prod_lab) -> tuple[float, float]:
    de = float(delta_e2000(np.asarray(obj_lab, dtype=float), np.asarray(prod_lab, dtype=float)))
    return math.exp(-de / COLOUR_SCALE), de


def material_overlap(p, q) -> float:
    return float(np.minimum(np.asarray(p), np.asarray(q)).sum())


@dataclass
class Gallery:
    """Catalogue photo vectors of one model, grouped per product for a fast best-photo cosine."""
    pids: list[str]
    starts: np.ndarray
    image_ids: list[str]
    matrix: np.ndarray
    sort_orders: list[int] = field(default_factory=list)

    @classmethod
    def from_store(cls, rows, matrix) -> "Gallery":
        order = sorted(range(len(rows)), key=lambda i: (rows[i].product_id, rows[i].sort_order, rows[i].image_id))
        m = np.asarray(matrix, dtype=np.float32)[order] if len(order) else np.zeros((0, 1), dtype=np.float32)
        prows = [rows[i] for i in order]
        pids, starts = [], []
        for i, r in enumerate(prows):
            if not pids or pids[-1] != r.product_id:
                pids.append(r.product_id)
                starts.append(i)
        return cls(pids, np.asarray(starts, dtype=np.int64), [r.image_id for r in prows], m, [r.sort_order for r in prows])

    def best(self, vec: np.ndarray) -> dict[str, tuple[float, str]]:
        """{product id: (best cosine, image id of that photo)}"""
        if not len(self.pids):
            return {}
        sims = self.matrix @ np.asarray(vec, dtype=np.float32)
        ends = np.append(self.starts[1:], len(sims))
        out = {}
        for pid, a, b in zip(self.pids, self.starts, ends):
            j = a + int(np.argmax(sims[a:b]))
            out[pid] = (float(sims[j]), self.image_ids[j])
        return out

    def first_image(self, pid: str) -> str | None:
        try:
            i = self.pids.index(pid)
        except ValueError:
            return None
        return self.image_ids[int(self.starts[i])]

    def product_means(self, per_row: np.ndarray) -> dict[str, np.ndarray]:
        ends = np.append(self.starts[1:], len(per_row))
        return {pid: per_row[a:b].mean(axis=0) for pid, a, b in zip(self.pids, self.starts, ends)}


def map_cos(model: str, c: float) -> float:
    lo, hi = APP_RANGE[model]
    return _clip01((c - lo) / (hi - lo))


@dataclass
class GroupCtx:
    category: str
    member_dims: list[tuple]
    compat: dict[str, float]
    wall_type: bool
    vecs: list[dict]  # per member with photos: {model: vector}
    colour_lab: tuple | None
    material: np.ndarray | None  # mean zero-shot probabilities of the members' crops


def rank_group(ctx: GroupCtx, products: list, galleries: dict[str, Gallery], *, product_colours: dict, product_material: dict[str, np.ndarray] | None,
               top: int = 3) -> tuple[list[dict], dict]:
    """-> (top candidates after family de-dup, stats). Candidate rows carry every component."""
    app_sims: dict[str, dict[str, tuple[float, str]]] = {}
    for model, gal in galleries.items():
        per_member = [gal.best(v[model]) for v in ctx.vecs if model in v]
        if per_member:
            app_sims[model] = {pid: (float(np.mean([m[pid][0] for m in per_member if pid in m])), max((m[pid] for m in per_member if pid in m), key=lambda t: t[0])[1])
                               for pid in per_member[0] if all(pid in m for m in per_member)}
    # photos but no catalogue gallery (no model has stored vectors): appearance cannot be scored, so use the no-photo weights instead of scoring it 0
    has_photo = bool(ctx.vecs) and bool(app_sims)
    weights = WEIGHTS_PHOTO if has_photo else WEIGHTS_NO_PHOTO
    rows, excluded = [], {"no_compat": 0, "bounds": 0, "bad_dims": 0}
    cos_seen: dict[str, list[float]] = {m: [] for m in app_sims}
    for p in products:
        c = ctx.compat.get(p.slug, 0.0)
        if c <= 0:
            excluded["no_compat"] += 1
            continue
        if not p.bounds_ok:
            excluded["bounds"] += 1
            continue
        if min(p.dims) <= 0:
            excluded["bad_dims"] += 1
            continue
        ev = (width_eval(ctx.member_dims, p.dims) if ctx.category in FLEX_WIDTH_CATEGORIES
              else size_eval(ctx.member_dims, p.dims, allow_swap=not ctx.wall_type))
        comp: dict[str, float | None] = {"category": c, "size": ev["scaled_score"]}
        app_detail, thumb = {}, None
        if has_photo:
            mapped = []
            for model, sims in app_sims.items():
                if p.product_id in sims:
                    cos, img = sims[p.product_id]
                    app_detail[model] = round(cos, 4)
                    cos_seen[model].append(cos)
                    mapped.append(map_cos(model, cos))
                    thumb = thumb or img
                else:
                    mapped.append(0.0)  # no embedding for this product: it cannot win on look
            comp["appearance"] = float(np.mean(mapped)) if mapped else 0.0
            pm = (product_material or {}).get(p.product_id)
            comp["material"] = material_overlap(ctx.material, pm) if ctx.material is not None and pm is not None else None
        dc = product_colours.get(p.product_id)
        de = None
        if ctx.colour_lab is not None and dc is not None:
            comp["colour"], de = colour_score(ctx.colour_lab, dc.lab)
        else:
            comp["colour"] = None

        def total(size_key: str, colour_override: float | None = None) -> float:
            vals = dict(comp)
            vals["size"] = ev[size_key]
            if colour_override is not None and vals.get("colour") is not None:
                vals["colour"] = colour_override
            used = {k: weights[k] for k in weights if vals.get(k) is not None}
            return sum(vals[k] * w for k, w in used.items()) / sum(used.values())

        rows.append({
            "product_id": p.product_id, "name": p.name, "slug": p.slug, "family_id": p.family_id, "glb": p.glb_key.rsplit("/", 1)[-1], "glb_url": p.glb_url,
            "size_m": [round(x, 3) for x in p.dims], "anchor": p.anchor, "image_id": thumb,
            "components": {
                "category": round(c, 3), "appearance": None if "appearance" not in comp else round(comp["appearance"], 4), "appearance_cos": app_detail,
                "material": None if comp.get("material") is None else round(comp["material"], 4),
                "colour": None if comp["colour"] is None else round(comp["colour"], 4), "colour_dE2000": None if de is None else round(de, 2),
                "size_raw": round(ev["raw_score"], 4), "size_scaled": round(ev["scaled_score"], 4), "scale": round(ev["scale"], 4),
                "swapped": ev["swapped_scaled"], "fits_raw": ev["fits_raw"], "fits_scaled": ev["fits_scaled"],
                "height_off": False if ev.get("flex_width") else any(abs(m[1] - ev["_sc_p"][1]) > max(HEIGHT_STRICT * ev["_sc_p"][1], FIT_ABS) for m in ctx.member_dims),
            },
            "score_scaled": round(total("scaled_score"), 4), "score_raw": round(total("raw_score"), 4),
            "score_tinted": round(total("scaled_score", 1.0), 4),
            "score": round(total("scaled_score"), 4),
            "_ev": ev,
        })
    rows.sort(key=lambda r: (-r["score"], r["_ev"]["scaled_err"], r["product_id"]))
    kept, hidden = dedupe_family_candidates(rows[: top * 30])
    stats = {"candidates": len(rows), "excluded": excluded, "family_hidden": hidden, "weights": "photo" if has_photo else "no-photo",
             "cos_percentiles": {m: [round(float(x), 3) for x in np.percentile(v, [5, 50, 95, 100])] for m, v in cos_seen.items() if v}}
    return kept[:top], stats
