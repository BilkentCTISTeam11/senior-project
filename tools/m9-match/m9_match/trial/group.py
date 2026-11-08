"""C: duplicate grouping. One catalogue choice per group, applied to every member.

Two objects are linked when they have the same (effective) category, every box axis agrees within SIZE_TOL (the w/d swap is allowed),
their RoomPlan colours (when both exist) are within COLOUR_DE, and, when BOTH have photo vectors, their mean cosine over the shared
models is at least TAU. A member without vectors joins by category + size (+ colour) only and is listed as `inherited`.
Groups are complete-linkage (every pair must link), built greedily from the largest object down, so chains cannot drift."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from ..colour import delta_e2000, hex_to_lab

SIZE_TOL = 0.10
SIZE_FLOOR_M = 0.04
COLOUR_DE = 25.0
TAU = 0.80  # starting value (plan.json diagnostics.pair_stats lists the observed same-category cosines so it can be re-set)


@dataclass
class GItem:
    id: str
    category: str
    dims: tuple[float, float, float]  # w, h, d
    color_hex: str | None = None
    vecs: dict[str, np.ndarray] = field(default_factory=dict)  # model key -> L2-normalised object vector


def _axis(a: float, b: float, tol: float, floor: float) -> bool:
    return abs(a - b) <= max(tol * max(a, b), floor) + 1e-12


def size_similar(a: tuple, b: tuple, tol: float = SIZE_TOL, floor: float = SIZE_FLOOR_M) -> bool:
    (aw, ah, ad), (bw, bh, bd) = a, b
    if not _axis(ah, bh, tol, floor):
        return False
    return (_axis(aw, bw, tol, floor) and _axis(ad, bd, tol, floor)) or (_axis(aw, bd, tol, floor) and _axis(ad, bw, tol, floor))


PRIMARY_MODEL = "siglip2"  # object-to-object cosine: SigLIP 2 gives chairs 0.83 vs a 0.67 median over unrelated pairs; DINOv2 is too view-sensitive (0.33)


def _size_dist(a: tuple, b: tuple) -> float:
    """Mean relative axis difference, using the better of the direct and the w/d-swapped orientation."""
    def d(x, y):
        return float(np.mean([abs(p - q) / max(p, q, 1e-6) for p, q in zip(x, y)]))

    return min(d(a, b), d(a, (b[2], b[1], b[0])))


def embedding_similarity(a: GItem, b: GItem) -> float | None:
    models = sorted(set(a.vecs) & set(b.vecs))
    if not models:
        return None
    if PRIMARY_MODEL not in models:
        return None  # only DINOv2 in common: its cross-view cosines (chairs 0.33, unrelated p95 0.40) cannot be held against a SigLIP threshold, so the gate is skipped
    return float(np.dot(a.vecs[PRIMARY_MODEL], b.vecs[PRIMARY_MODEL]))


def link(a: GItem, b: GItem, *, tau: float = TAU, tol: float = SIZE_TOL) -> dict:
    """-> {"ok", "why", "sim"}; why names the first failing rule or the basis of the link."""
    if a.category != b.category:
        return {"ok": False, "why": "category", "sim": None}
    if not size_similar(a.dims, b.dims, tol):
        return {"ok": False, "why": "size", "sim": None}
    if a.color_hex and b.color_hex:
        try:
            if float(delta_e2000(hex_to_lab(a.color_hex), hex_to_lab(b.color_hex))) > COLOUR_DE:
                return {"ok": False, "why": "colour", "sim": None}
        except ValueError:
            pass
    sim = embedding_similarity(a, b)
    if sim is None:
        return {"ok": True, "why": "size-only", "sim": None}
    return {"ok": sim >= tau, "why": "size+embedding" if sim >= tau else "embedding", "sim": sim}


def group_items(items: list[GItem], *, tau: float = TAU, tol: float = SIZE_TOL) -> list[dict]:
    """-> [{"id": "G01", "category", "members": [ids], "basis", "inherited": [ids], "min_sim": float|None}], deterministic."""
    order = sorted(items, key=lambda i: (i.category, -(i.dims[0] * i.dims[1] * i.dims[2]), i.id))
    groups: list[list[GItem]] = []
    for it in order:
        best, best_key = None, None
        for n, g in enumerate(groups):
            if g[0].category != it.category:
                continue
            links = [link(it, m, tau=tau, tol=tol) for m in g]
            if not all(l["ok"] for l in links):
                continue
            sims = [l["sim"] for l in links if l["sim"] is not None]
            # best fit: closest size to the group's members, then the most similar look, then the earliest group
            dist = round(float(np.mean([_size_dist(it.dims, m.dims) for m in g])), 4)
            key = (dist, -(float(np.mean(sims)) if sims else 0.0), n)
            if best_key is None or key < best_key:
                best, best_key = g, key
        if best is None:
            groups.append([it])
        else:
            best.append(it)
    out = []
    for g in sorted(groups, key=lambda g: (g[0].category, -len(g), min(m.id for m in g))):
        pairs = [link(a, b, tau=tau, tol=tol) for i, a in enumerate(g) for b in g[i + 1:]]
        sims = [p["sim"] for p in pairs if p["sim"] is not None]
        with_vec = [m for m in g if m.vecs]
        out.append({
            "category": g[0].category,
            "members": sorted(m.id for m in g),
            "basis": "single" if len(g) == 1 else ("size+embedding" if sims and len(sims) == len(pairs) else ("size-only" if not sims else "mixed")),
            "inherited": sorted(m.id for m in g if not m.vecs) if with_vec else [],
            "min_sim": min(sims) if sims else None,
        })
    for n, g in enumerate(out, 1):
        g["id"] = f"G{n:02d}"
    return out


def same_category_similarities(items: list[GItem]) -> list[dict]:
    """Observed pair statistics for tuning TAU: every same-category pair with the size verdict and the embedding cosine."""
    rows = []
    for i, a in enumerate(items):
        for b in items[i + 1:]:
            if a.category == b.category:
                rows.append({"category": a.category, "a": a.id[:8], "b": b.id[:8], "size_similar": size_similar(a.dims, b.dims), "sim": embedding_similarity(a, b)})
    return rows
