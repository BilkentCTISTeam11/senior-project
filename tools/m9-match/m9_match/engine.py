"""Offline match engine (spec sections A, B2, C5). Pure functions: no database, no network, no model; callers pass vectors.

Until a thresholds file exists every object ends in ABSTAIN_UNCALIBRATED (code NOT_CALIBRATED), but the ranked candidates with
all per-factor scores are still listed, plus `would_be` = what the rule would say if the object were decidable.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .colour import DominantColour, colour_compare
from .embed import score_products
from .families import dedupe_family_candidates
from .gates import size_gate

ENGINE_VERSION = "m9-match-engine-1"
MIN_CROPS = 3
MIN_BINS = 2
MATERIAL_CONFIDENT = 0.6
CIRCULAR_RATIO_TOL = 0.08

DECIDED = "ACCEPT"
ABSTAIN = "ABSTAIN"
UNCALIBRATED = "ABSTAIN_UNCALIBRATED"

CHAIR_TYPE_SLUG = {"dining": "sandalye", "stool": "tabure", "swivel": "calisma-koltugu"}
STORAGE_TYPE_SLUG = {"cabinet": "depolama", "shelf": "kitaplik"}


@dataclass(frozen=True)
class Thresholds:
    t1: float
    m: float
    version: str = "unversioned"


def load_thresholds(path: Path) -> Thresholds | None:
    path = Path(path)
    if not path.is_file():
        return None
    d = json.loads(path.read_text(encoding="utf-8"))
    return Thresholds(float(d["t1"]), float(d["m"]), str(d.get("version", "unversioned")))


def facet_check(attrs: dict, product_slug: str, product_dims, circular: bool) -> dict:
    """A3: only facets the category already implies. Returns {passed, conflicts}."""
    conflicts = []
    attrs = attrs or {}
    expected = CHAIR_TYPE_SLUG.get(str(attrs.get("chairType")))
    if expected and product_slug != expected:
        conflicts.append("chairType")
    expected = STORAGE_TYPE_SLUG.get(str(attrs.get("storageType")))
    if expected and product_slug != expected:
        conflicts.append("storageType")
    if str(attrs.get("sofaType")) in ("singleSeat", "single_seat") and product_slug != "koltuk":
        conflicts.append("sofaType")
    if circular:
        w, _, d = product_dims
        if not (w > 0 and d > 0 and abs(w / d - 1) <= CIRCULAR_RATIO_TOL):
            conflicts.append("tableShapeType")
    return {"passed": not conflicts, "conflicts": conflicts}


def material_veto(crop_probs: dict | None, product_probs: dict | None, confident: float = MATERIAL_CONFIDENT) -> dict:
    """Veto only when both top-1 materials are confident (>= 0.6) and differ. Missing data never vetoes."""
    if not crop_probs or not product_probs:
        return {"veto": False, "crop": None, "product": None}
    c, p = max(crop_probs, key=crop_probs.get), max(product_probs, key=product_probs.get)
    veto = crop_probs[c] >= confident and product_probs[p] >= confident and c != p
    return {"veto": bool(veto), "crop": c, "product": p}


def colour_factor(object_hex: str | None, product: DominantColour | None) -> dict:
    """Colour veto. No object colour or no product colour -> no veto. low_confidence never vetoes."""
    if not object_hex or product is None:
        return {"mode": None, "veto": False, "dE2000": None, "reason": "no object colour" if not object_hex else "no product colour"}
    try:
        res = colour_compare(object_hex, product)
    except ValueError:
        return {"mode": None, "veto": False, "dE2000": None, "reason": "bad object colour"}
    if res.get("product_low_confidence"):
        res = {**res, "veto": False, "suppressed": "product colour low confidence"}
    return res


def evidence(azimuth_bins: list[int]) -> dict:
    n, bins = len(azimuth_bins), len(set(azimuth_bins))
    return {"crops": n, "bins": bins, "passed": n >= MIN_CROPS and bins >= MIN_BINS}


def _box(obj: dict):
    return (float(obj["width"]), float(obj["height"]), float(obj["depth"]))


def _pick_second(ranked: list[dict]) -> dict | None:
    """Second-best eligible candidate that is not a variant of the best (same product_families entry)."""
    best = ranked[0]
    for c in ranked[1:]:
        if best.get("family_id") and c.get("family_id") == best["family_id"]:
            continue
        return c
    return None


def decide(ranked_eligible: list[dict], t1: float, m: float) -> dict:
    """B2 on already-gated, unvetoed candidates sorted by s_app_median (best first)."""
    if not ranked_eligible:
        return {"accept": False, "code": "NO_CANDIDATES"}
    best = ranked_eligible[0]
    second = _pick_second(ranked_eligible)
    margin = math.inf if second is None else best["s_app_median"] - second["s_app_median"]
    if best["s_app_median"] < t1:
        return {"accept": False, "code": "LOW_CONFIDENCE", "margin": margin}
    if margin < m:
        return {"accept": False, "code": "AMBIGUOUS", "margin": margin}
    return {"accept": True, "code": None, "product_id": best["product_id"], "margin": margin}


def _early(code: str, thresholds) -> dict:
    if thresholds is None:
        return {"decision": UNCALIBRATED, "abstain_code": "NOT_CALIBRATED", "blocking_code": code, "would_be": code}
    return {"decision": ABSTAIN, "abstain_code": code, "would_be": code}


def match_object(
    obj: dict,
    *,
    slug: str | None,
    crop_vecs: np.ndarray,
    azimuth_bins: list[int],
    candidates: list,
    gallery: np.ndarray,
    gallery_pids: list[str],
    colours: dict[str, DominantColour],
    product_materials: dict[str, dict] | None = None,
    crop_material: dict | None = None,
    thresholds: Thresholds | None = None,
    k: int = 5,
) -> dict:
    """candidates: ProductRef-like (product_id, name, width, height, depth, category_slug, family_id). obj: a capturedObject dict."""
    key = str(obj.get("category", ""))
    attrs = obj.get("attributes") or {}
    circular = str(attrs.get("tableShapeType")) in ("circularElliptic", "circular_elliptic")
    ev = evidence(azimuth_bins)
    out = {
        "object_id": obj.get("id"),
        "category": key,
        "rawCategory": obj.get("rawCategory"),
        "catalog_slug": slug,
        "box": {"w": obj.get("width"), "h": obj.get("height"), "d": obj.get("depth")},
        "colorHex": obj.get("colorHex"),
        "attributes": attrs,
        "evidence": ev,
        "candidates": [],
        "n_candidates": len(candidates),
    }
    if slug is None:
        return {**out, **_early("NO_CATEGORY", thresholds)}
    if not candidates:
        return {**out, **_early("NO_CANDIDATES", thresholds)}

    scores = {s["product_id"]: s for s in score_products(crop_vecs, gallery, gallery_pids)} if len(crop_vecs) else {}
    rows = []
    for c in candidates:
        s = scores.get(c.product_id)
        dims = (c.width, c.height, c.depth)
        size = size_gate(_box(obj), dims, key, circular=circular)
        facet = facet_check(attrs, c.category_slug, dims, circular)
        col = colour_factor(obj.get("colorHex"), colours.get(c.product_id))
        mat = material_veto(crop_material, (product_materials or {}).get(c.product_id))
        gates_ok = bool(size["passed"] and facet["passed"])
        vetoes = [code for code, flag in (("COLOUR_MISMATCH", col["veto"]), ("MATERIAL_CONFLICT", mat["veto"])) if flag]
        rows.append(
            {
                "product_id": c.product_id,
                "name": c.name,
                "dims": {"w": c.width, "h": c.height, "d": c.depth},
                "category_slug": c.category_slug,
                "family_id": c.family_id,
                "s_app_median": None if s is None else s["s_app_median"],
                "best3_mean": None if s is None else s["best3_mean"],
                "per_crop": None if s is None else s["per_crop"],
                "gates": {"category": True, "size": size, "facet": facet, "passed": gates_ok},
                "colour": col,
                "material": mat,
                "vetoes": vetoes,
                "eligible": bool(gates_ok and not vetoes and s is not None),
            }
        )
    rows.sort(key=lambda r: (not r["gates"]["passed"], r["s_app_median"] is None, -(r["s_app_median"] or 0.0), r["product_id"]))
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    old_top = [r["product_id"] for r in rows[:k]]
    shown, hidden = dedupe_family_candidates(rows)  # one row per family, ranks recomputed; k = distinct families
    out["candidates"] = shown[:k]
    kept_ids = {r["product_id"] for r in shown}
    out["n_family_hidden"] = hidden
    out["n_topk_duplicates_removed"] = sum(pid not in kept_ids for pid in old_top)  # rows the old top-k would have wasted on duplicates
    out["n_gate_passed"] = sum(r["gates"]["passed"] for r in rows)

    # what the rule says, whether or not thresholds exist
    passers = [r for r in rows if r["gates"]["passed"]]
    eligible = [r for r in rows if r["eligible"]]
    eligible.sort(key=lambda r: (-r["s_app_median"], r["product_id"]))
    if not ev["passed"]:
        verdict = {"accept": False, "code": "INSUFFICIENT_EVIDENCE"}
    elif not passers:
        facet_fail = any(not r["gates"]["facet"]["passed"] for r in rows) and all(r["gates"]["size"]["passed"] for r in rows if not r["gates"]["facet"]["passed"])
        verdict = {"accept": False, "code": "FACET_CONFLICT" if facet_fail else "SIZE_MISMATCH"}
    elif not eligible:
        top = max((r for r in passers if r["s_app_median"] is not None), key=lambda r: r["s_app_median"], default=None)
        verdict = {"accept": False, "code": (top["vetoes"][0] if top and top["vetoes"] else "NO_CANDIDATES")}
    elif thresholds is None:
        verdict = {"accept": False, "code": "NOT_CALIBRATED"}
    else:
        verdict = decide(eligible, thresholds.t1, thresholds.m)
    if "margin" in verdict and verdict["margin"] == math.inf:
        verdict["margin"] = None
    out["would_be"] = "ACCEPT_CANDIDATE" if (eligible and ev["passed"]) else verdict["code"]
    if thresholds is None:
        out.update(decision=UNCALIBRATED, abstain_code="NOT_CALIBRATED", blocking_code=verdict["code"] if verdict["code"] != "NOT_CALIBRATED" else None)
    elif verdict["accept"]:
        out.update(decision=DECIDED, abstain_code=None, product_id=verdict["product_id"], margin=verdict.get("margin"))
    else:
        out.update(decision=ABSTAIN, abstain_code=verdict["code"], margin=verdict.get("margin"))
    return out
