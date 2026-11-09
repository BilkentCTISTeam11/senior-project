"""Rank Objaverse candidates for the objects of one trial room, the way trial/score.py ranks catalogue products.

score = weighted mean of: category compatibility, appearance (SigLIP 2 + DINOv2 cosine of the crop vectors against the candidate's thumbnail,
mapped with the same ranges), colour (dE2000 of the object colour against the thumbnail's dominant colour) and size. Differences from the
catalogue run, all deliberate:
  * material is not scored (no text-tower pass here): the weights renormalise over the components that exist, exactly as when a catalogue
    product has no material vector;
  * Objaverse models carry arbitrary units. Size is therefore the SHAPE of the bounding box: the model is rescaled by the best uniform
    factor to the object's box (the same +-15 % window as the catalogue then applies on top) and `native_scale` records how far from
    1 that factor was (1.0 = already metre-sized). The vertical axis is Y (glTF) or, when that fits clearly worse, Z (reported as `upright`);
  * look is ranked first from thumbnails (cheap, whole pool), GLBs are fetched only for the top candidates that pass the metadata prefilter,
    quality filters run on the real GLB, and the final score (size included) is computed on up to three that pass.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from ..colour import DominantColour, delta_e2000, hex_to_lab
from ..embed import EmbeddingStore, l2_normalise
from ..trial import objects as objects_mod
from ..trial import score as score_mod
from . import categories, fetch, glb as glb_mod

TOP_N = 3
MAX_TRIES = 8  # GLBs fetched per group before giving up (candidates that fail the quality filters are replaced by the next ones)
Z_UP_PENALTY = 0.03  # added to the size error of a Z-up reading, so Y-up (the glTF rule) wins unless Z-up fits clearly better
SCALE_GRID = np.geomspace(1e-3, 1e3, 700)
MODELS = ("siglip2", "dinov2")
PRELIM_WEIGHTS = {"category": 0.10, "appearance": 0.40, "colour": 0.10}
PRELIM_WEIGHTS_NO_PHOTO = {"category": 0.15, "colour": 0.25}


@dataclass(frozen=True)
class Cand:
    """What score.rank_group needs from a product."""
    product_id: str
    name: str
    slug: str
    family_id: None
    glb_key: str
    glb_url: str
    dims: tuple
    anchor: str
    bounds_ok: bool


# ---------------------------------------------------------------- pure helpers


def object_vectors(npz_by_model: dict[str, dict[str, np.ndarray]]) -> dict[str, dict[str, np.ndarray]]:
    """{model: {crop key 'oid|KIND-i.jpg|sha|box': vec}} -> {oid: {model: L2-normalised mean of the object's crop vectors}} (as embed_crops)."""
    out: dict[str, dict[str, np.ndarray]] = {}
    for model, vecs in npz_by_model.items():
        per: dict[str, list[np.ndarray]] = {}
        for key, v in vecs.items():
            if key.startswith("__"):
                continue
            per.setdefault(key.split("|", 1)[0], []).append(v)
        for oid, vs in per.items():
            out.setdefault(oid, {})[model] = l2_normalise(np.mean(np.stack(vs), axis=0))
    return out


def load_vector_cache(path: Path) -> dict[str, np.ndarray]:
    with np.load(path, allow_pickle=False) as z:
        return {k: z[k] for k in z.files if k != "__version__"}


def fit_dims(member_dims: list[tuple], ext: tuple, *, wall_type: bool = False) -> dict:
    """Orientation + uniform scale of a model with bounding-box extents `ext` (x, y, z in its own units) onto a group's (w, h, d) boxes.
    Returns dims (w, h, d) already scaled, the scale, the upright reading and the residual error."""
    best = None
    for vert, label, pen in ((1, "y-up", 0.0), (2, "z-up", Z_UP_PENALTY)):
        horiz = [i for i in (0, 1, 2) if i != vert]
        for w_i, d_i in ((horiz[0], horiz[1]), (horiz[1], horiz[0])):
            base = (ext[w_i], ext[vert], ext[d_i])
            errs = np.mean([[score_mod._weighted_err(m, (base[0] * s, base[1] * s, base[2] * s)) for s in SCALE_GRID] for m in member_dims], axis=0)
            j = int(np.argmin(errs))
            e = float(errs[j]) + pen
            if best is None or e < best[0]:
                best = (e, float(SCALE_GRID[j]), base, label, (w_i, vert, d_i))
    e, s, base, label, axes = best
    return {"dims": tuple(x * s for x in base), "scale": s, "upright": label, "err": e, "axes": axes, "native_ratio": s}


def prelim_score(category_c: float, appearance: float | None, colour: float | None) -> float:
    w = PRELIM_WEIGHTS if appearance is not None else PRELIM_WEIGHTS_NO_PHOTO
    vals = {"category": category_c, "appearance": appearance, "colour": colour}
    used = {k: w[k] for k in w if vals.get(k) is not None}
    return sum(vals[k] * v for k, v in used.items()) / sum(used.values())


def dominant_from_json(d: dict | None) -> DominantColour | None:
    if not d:
        return None
    return DominantColour(lab=tuple(d["lab"]), hex=d["hex"], chroma=d["chroma"], achromatic=d["achromatic"], lightness_class=d["lightness_class"], share=d["share"],
                          background_fraction=d["background_fraction"], clusters=[tuple(x) for x in d["clusters"]], low_confidence=d.get("low_confidence", False),
                          low_confidence_reason=d.get("low_confidence_reason", ""), background_lab=None if d.get("background_lab") is None else tuple(d["background_lab"]))


def passes(score: float, threshold: float) -> bool:
    return score >= threshold


# ---------------------------------------------------------------- pool


class Pool:
    """The embedded Objaverse candidates: records, galleries (one thumbnail vector per uid), thumbnail colours."""

    def __init__(self, root: Path, recs: list[dict]):
        by_uid = {r["uid"]: r for r in recs}
        self.galleries: dict[str, score_mod.Gallery] = {}
        for m in MODELS:
            store = EmbeddingStore(m, root=root / "embeddings")
            rows, mat = store.load()
            rows2, keep = [], []
            for i, r in enumerate(rows):
                if r.product_id in by_uid:
                    rows2.append(r)
                    keep.append(i)
            self.galleries[m] = score_mod.Gallery.from_store(rows2, mat[keep] if keep else mat)
        uids = set.intersection(*[set(g.pids) for g in self.galleries.values()])
        self.recs = {u: by_uid[u] for u in uids}
        self.colours: dict[str, DominantColour] = {}
        cp = root / "colours.jsonl"
        if cp.is_file():
            for line in cp.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    d = json.loads(line)
                    dc = dominant_from_json(d.get("colour"))
                    if dc is not None and not dc.low_confidence and d["uid"] in self.recs:
                        self.colours[d["uid"]] = dc


def stage1(pool: Pool, obj_category: str, vecs: list[dict], colour_lab, compat_fn) -> list[dict]:
    """Rank the whole pool without size. -> [{uid, prelim, category, appearance, colour, cos}] best first."""
    app: dict[str, dict[str, float]] = {}
    for model, gal in pool.galleries.items():
        per_member = [gal.best(v[model]) for v in vecs if model in v]
        if per_member:
            app[model] = {pid: float(np.mean([m[pid][0] for m in per_member])) for pid in per_member[0]}
    rows = []
    for uid, rec in pool.recs.items():
        c = compat_fn(obj_category, rec["capture"])
        if c <= 0:
            continue
        a = None
        cos = {}
        if app:
            mapped = []
            for model, sims in app.items():
                if uid in sims:
                    cos[model] = sims[uid]
                    mapped.append(score_mod.map_cos(model, sims[uid]))
            a = float(np.mean(mapped)) if mapped else 0.0
        col = None
        dc = pool.colours.get(uid)
        if colour_lab is not None and dc is not None:
            col = score_mod.colour_score(colour_lab, dc.lab)[0]
        rows.append({"uid": uid, "prelim": prelim_score(c, a, col), "category": c, "appearance": a, "colour": col, "cos": cos})
    rows.sort(key=lambda r: (-r["prelim"], r["uid"]))
    return rows
