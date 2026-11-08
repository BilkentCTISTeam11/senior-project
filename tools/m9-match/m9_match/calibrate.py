"""`calibrate`: leave-one-object-out selection of t1 and m from labels (spec B3). Report only; writes no thresholds."""
from __future__ import annotations

import json
import math
from pathlib import Path

from . import engine

TARGET = 0.95


def _binom_cdf(k: int, n: int, p: float) -> float:
    if p <= 0:
        return 1.0
    if p >= 1:
        return 1.0 if k >= n else 0.0
    return sum(math.exp(math.lgamma(n + 1) - math.lgamma(i + 1) - math.lgamma(n - i + 1) + i * math.log(p) + (n - i) * math.log1p(-p)) for i in range(0, k + 1))


def _bisect(f, lo=0.0, hi=1.0, it=80):
    for _ in range(it):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if f(mid) else (lo, mid)
    return (lo + hi) / 2


def clopper_pearson(k: int, n: int, alpha: float = 0.05) -> dict:
    """Exact interval for k successes of n: two-sided (1-alpha) and the one-sided lower bound at 1-alpha."""
    if n <= 0:
        return {"k": k, "n": n, "lower": None, "upper": None, "one_sided_lower_95": None}

    def lower(a):
        return 0.0 if k == 0 else _bisect(lambda p: 1 - _binom_cdf(k - 1, n, p) < a)

    def upper(a):
        return 1.0 if k == n else _bisect(lambda p: _binom_cdf(k, n, p) > a)

    return {"k": k, "n": n, "lower": lower(alpha / 2), "upper": upper(alpha / 2), "one_sided_lower_95": lower(alpha)}


CORRECT = ("same", "near")  # owner's rule: correct = same or nearly same; shape/different/unsure/none are not


def _label(cur: dict, oid: str, c: dict) -> str | None:
    """The candidate's own label; else a label given to a hidden member of its shared-photo family (labelled before the
    family dedupe), since those members share the photos the label judged."""
    own = cur.get((oid, c["product_id"]))
    if own is not None:
        return own
    for m in c.get("family_members") or []:
        if (oid, m["product_id"]) in cur:
            return cur[(oid, m["product_id"])]
    return None


def object_records(report: dict, labels: list[dict], families: dict | None = None) -> list[dict]:
    """One record per labelled object: eligible candidates (score, label) sorted best first, family and the object's capture family."""
    cur: dict[tuple, str] = {}
    for l in labels:
        cur[(l["object_id"], l["product_id"])] = l["verdict"]
    objs = []
    for o in report["objects"]:
        oid = o["object_id"]
        if not any(k[0] == oid for k in cur):
            continue
        if not o["evidence"]["passed"]:
            objs.append({"object_id": oid, "family": o.get("category"), "eligible": []})
            continue
        el = [c for c in o["candidates"] if c["gates"]["passed"] and not c["vetoes"] and c["s_app_median"] is not None]
        el.sort(key=lambda c: -c["s_app_median"])
        objs.append({
            "object_id": oid,
            "family": o.get("category"),
            "none": cur.get((oid, None)) == "none",
            "eligible": [{"product_id": c["product_id"], "s": c["s_app_median"], "family_id": c.get("family_id") or (families or {}).get(c["product_id"]), "label": _label(cur, oid, c)} for c in el],
        })
    return objs


def accept_at(rec: dict, t1: float, m: float) -> dict | None:
    """Apply B2 to a record. Returns the accepted candidate (with 'correct') or None."""
    el = rec["eligible"]
    if not el:
        return None
    d = engine.decide([{"product_id": c["product_id"], "s_app_median": c["s"], "family_id": c["family_id"]} for c in el], t1, m)
    if not d["accept"]:
        return None
    c = next(x for x in el if x["product_id"] == d["product_id"])
    return {"product_id": c["product_id"], "correct": c["label"] in CORRECT, "labelled": c["label"] is not None}


def evaluate(recs: list[dict], t1: float, m: float) -> dict:
    acc = [a for a in (accept_at(r, t1, m) for r in recs) if a]
    ok = sum(a["correct"] for a in acc)
    return {"accepted": len(acc), "correct": ok, "precision": (ok / len(acc)) if acc else None, "unlabelled_accepts": sum(not a["labelled"] for a in acc)}


def select(recs: list[dict], target: float = TARGET) -> dict | None:
    """Smallest (t1, then m) whose precision on accepted matches is >= target with at least one accept."""
    ts = sorted({c["s"] for r in recs for c in r["eligible"]})
    ms = sorted({0.0} | {a["s"] - b["s"] for r in recs for i, a in enumerate(r["eligible"]) for b in r["eligible"][i + 1 :]})
    for t1 in ts:
        for m in ms:
            e = evaluate(recs, t1, m)
            if e["accepted"] and e["precision"] >= target:
                return {"t1": t1, "m": m, **e}
    return None


def looo(recs: list[dict], target: float = TARGET) -> dict:
    accepted = correct = 0
    folds, no_sel = [], 0
    for i, held in enumerate(recs):
        train = recs[:i] + recs[i + 1 :]
        sel = select(train, target)
        if sel is None:
            no_sel += 1
            folds.append({"object_id": held["object_id"], "selected": None})
            continue
        a = accept_at(held, sel["t1"], sel["m"])
        if a:
            accepted += 1
            correct += a["correct"]
        folds.append({"object_id": held["object_id"], "selected": {"t1": sel["t1"], "m": sel["m"]}, "accepted": bool(a), "correct": bool(a and a["correct"])})
    return {"accepted": accepted, "correct": correct, "precision": (correct / accepted) if accepted else None,
            "match_share": accepted / len(recs) if recs else None, "folds_without_selection": no_sel, "interval": clopper_pearson(correct, accepted), "folds": folds}


def shape_report(report: dict, labels: list[dict]) -> dict:
    """Objects with a `shape` label (same shape, different finish) and the rank of that candidate: feeds 'reuse shape, regenerate material'."""
    cur: dict[tuple, str] = {}
    for l in labels:
        cur[(l["object_id"], l["product_id"])] = l["verdict"]
    rows = []
    for o in report["objects"]:
        for c in o["candidates"]:
            if cur.get((o["object_id"], c["product_id"])) == "shape":
                rows.append({"object_id": o["object_id"], "product_id": c["product_id"], "rank": c.get("rank")})
    return {"objects_with_shape_label": len({r["object_id"] for r in rows}), "labels": rows}


def calibrate(report: dict, labels: list[dict], target: float = TARGET, families: dict | None = None) -> dict:
    recs = object_records(report, labels, families)
    full = select(recs, target)
    per_family = {}
    if full:
        for fam in sorted({r["family"] for r in recs}):
            per_family[fam] = evaluate([r for r in recs if r["family"] == fam], full["t1"], full["m"]) | {"objects": sum(r["family"] == fam for r in recs)}
    return {
        "report_only": True,
        "target_precision": target,
        "labelled_objects": len(recs),
        "correct_means": list(CORRECT),
        "shape": shape_report(report, labels),
        "objects_labelled_none": sum(bool(r.get("none")) for r in recs),
        "selection_on_all_labels": full,
        "leave_one_object_out": looo(recs, target),
        "per_family_at_selection": per_family,
        "note": "Nothing is written to thresholds.json; the owner decides when to freeze t1 and m.",
    }
