"""`selfcal`: a starting threshold ("prior") from catalogue photos alone (spec rev 3, catalogue prior).

One catalogue image of a product stands in for a phone crop. It is only a PRIOR: studio photos are cleaner than phone crops, so these
numbers are optimistic. The result is written to calibration/prior-<model>.json with the keys `prior_t1` / `prior_m` (never `t1` / `m`),
is never read by the engine, and never touches thresholds.json: the engine keeps abstaining (NOT_CALIBRATED) until real calibration exists.

Per query (one product, one of its images as the "crop"):
  * gallery = every catalogue image of the candidate products except images with the query image's sha256 (the query photo and its
    byte-identical copies, which is also how shared-photo families are defined);
  * s_app of a product = max cosine over its remaining images. With a single crop the median over crops (engine s_app_median) is that
    one value, so it is used as is;
  * candidates = the engine's category rule (mapped category plus descendants, `catalog.fetch_candidates`) and the engine's size gate
    with the query product's OWN dimensions as the object box (easy by construction: a real scan box is noisier);
  * positive = the query product or any product of its shared-photo family; the accept rule is `engine.decide` (margin against the
    best candidate of a different family).
"""
from __future__ import annotations

import json
import math
import os
import random
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import calibrate as cal
from . import engine
from .catalog import ProductRef, fetch_candidates
from .embed import l2_normalise
from .gates import family_for_key, size_gate
from .paths import data_root, ensure_private_dir

PRIOR_VERSION = "selfcal-1"
NEG = -1e9
T1_GRID = [round(x * 0.005, 3) for x in range(0, 201)]  # 0.00 .. 1.00
M_GRID = [round(x * 0.005, 3) for x in range(0, 201)]  # 0.00 .. 1.00
MIN_ACCEPTED = 30  # a grid point with fewer accepts is never selected (its lower bound would be meaningless)
QUANTILES = (0.05, 0.25, 0.5, 0.75, 0.95)


def prior_path(model: str) -> Path:
    return data_root() / "calibration" / f"prior-{model}.json"


# ---------------------------------------------------------------- scope


def key_for_slug(slug: str, mapping: dict[str, str | None]) -> str | None:
    """A capture key that maps to exactly this slug and has a size rule (first in sorted order), else None."""
    for k in sorted(mapping):
        if mapping[k] == slug and family_for_key(k) is not None:
            return k
    return None


def resolve_scope(slug: str, parent_of: dict[str, str | None], mapping: dict[str, str | None], scope: str = "mapped") -> tuple[str, str] | None:
    """(scope slug, capture key) a real object of this product would arrive with, or None when the engine could never match it
    (no capture key with a size rule: SIZE_UNTRUSTED). `mapped`: nearest ancestor-or-self that capture keys map to;
    `leaf`: only the product's own category."""
    s: str | None = slug
    while s is not None:
        k = key_for_slug(s, mapping)
        if k is not None:
            return s, k
        if scope == "leaf":
            return None
        s = parent_of.get(s)
    return None


# ---------------------------------------------------------------- queries


@dataclass(frozen=True)
class Query:
    product_id: str
    slug: str
    row: int  # index into the store rows
    hero: bool  # the query image has sort_order 0


def build_queries(rows, max_queries: int, seed: int, allowed_slugs: set[str] | None = None) -> list[Query]:
    """Products with >= 2 distinct-sha images; one deterministic query image each (sort_order != 0 preferred); up to max_queries,
    spread over category slugs as evenly as possible (water-filling: small categories give their unused share to the others)."""
    by_prod: dict[str, list[int]] = {}
    for i, r in enumerate(rows):
        by_prod.setdefault(r.product_id, []).append(i)
    rng = random.Random(seed)
    by_slug: dict[str, list[str]] = {}
    for pid in sorted(by_prod):
        idx = by_prod[pid]
        if len({rows[i].sha256 for i in idx}) < 2:
            continue
        slug = rows[idx[0]].category_slug
        if allowed_slugs is not None and slug not in allowed_slugs:
            continue
        by_slug.setdefault(slug, []).append(pid)
    for slug in by_slug:
        rng.shuffle(by_slug[slug])
    # water-filling quota
    quota = {s: 0 for s in by_slug}
    left = max_queries
    open_slugs = sorted(by_slug)
    while left > 0 and open_slugs:
        share = max(1, left // len(open_slugs))
        nxt = []
        for s in open_slugs:
            take = min(share, len(by_slug[s]) - quota[s], left)
            quota[s] += take
            left -= take
            if quota[s] < len(by_slug[s]):
                nxt.append(s)
        open_slugs = nxt
    out = []
    for s in sorted(by_slug):
        for pid in by_slug[s][: quota[s]]:
            idx = sorted(by_prod[pid], key=lambda i: (rows[i].sort_order, rows[i].image_id))
            non_hero = [i for i in idx if rows[i].sort_order != 0]
            pick = rng.choice(non_hero or idx)
            out.append(Query(pid, s, pick, rows[pick].sort_order == 0))
    return out


# ---------------------------------------------------------------- scoring


def run_queries(rows, matrix: np.ndarray, queries: list[Query], *, candidates_for, fam_map: dict[str, str], mapping: dict[str, str | None],
                parent_of: dict[str, str | None], scope: str = "mapped") -> tuple[list[dict], dict]:
    """candidates_for(scope_slug) -> list[ProductRef] (engine category rule). Returns (records, stats)."""
    matrix = l2_normalise(np.asarray(matrix, dtype=np.float32))
    pid_of = np.array([r.product_id for r in rows])
    sha_of = np.array([r.sha256 for r in rows])
    cand_cache: dict[str, list[ProductRef]] = {}
    scope_cache: dict[str, tuple[np.ndarray, np.ndarray, list[str]]] = {}
    stats = {"queries_requested": len(queries), "no_size_rule": 0, "no_candidates": 0}
    records = []

    def scope_arrays(slug: str):
        """image row indices of embedded candidate products, sorted by product (for reduceat), plus the product list."""
        if slug not in scope_cache:
            cands = list(candidates_for(slug))
            cand_cache[slug] = cands
            pids = sorted({c.product_id for c in cands})
            order = {p: i for i, p in enumerate(pids)}
            idx = [i for i in range(len(rows)) if rows[i].product_id in order]
            idx.sort(key=lambda i: order[rows[i].product_id])
            idx_a = np.array(idx, dtype=np.int64)
            prod_a = np.array([order[rows[i].product_id] for i in idx], dtype=np.int64)
            scope_cache[slug] = (idx_a, prod_a, pids)
        return scope_cache[slug]

    for q in queries:
        resolved = resolve_scope(q.slug, parent_of, mapping, scope)
        if resolved is None:
            stats["no_size_rule"] += 1
            continue
        sslug, key = resolved
        idx_a, prod_a, pids = scope_arrays(sslug)
        by_id = {c.product_id: c for c in cand_cache[sslug]}
        me = by_id.get(q.product_id)
        if me is None or not len(idx_a):
            stats["no_candidates"] += 1
            continue
        box = (me.width, me.height, me.depth)
        size_ok = np.array([bool(size_gate(box, (by_id[p].width, by_id[p].height, by_id[p].depth), key)["passed"]) for p in pids])
        keep = (sha_of[idx_a] != rows[q.row].sha256) & size_ok[prod_a]
        if not keep.any():
            stats["no_candidates"] += 1
            continue
        sims = matrix[idx_a[keep]] @ matrix[q.row]
        p = prod_a[keep]
        starts = np.flatnonzero(np.r_[True, p[1:] != p[:-1]])
        s = np.maximum.reduceat(sims, starts)
        got = [pids[j] for j in p[starts]]
        qfam = fam_map.get(q.product_id)
        ranked = sorted(
            ({"product_id": g, "s_app_median": float(v), "family_id": fam_map.get(g)} for g, v in zip(got, s)),
            key=lambda r: (-r["s_app_median"], r["product_id"]),
        )
        positive = lambda pid: pid == q.product_id or (qfam is not None and fam_map.get(pid) == qfam)
        d = engine.decide(ranked, NEG, NEG)  # accept always; gives best and its margin to the best other-family candidate
        best = ranked[0]
        records.append({
            "product_id": q.product_id, "slug": q.slug, "scope_slug": sslug, "root": _root(q.slug, parent_of),
            "query_image": rows[q.row].image_id, "query_hero": q.hero, "n_candidates": len(ranked),
            "top1": best["product_id"], "s": best["s_app_median"], "margin": None if d["margin"] == math.inf else d["margin"], "correct": bool(positive(best["product_id"])),
            "self_in_gallery": any(r["product_id"] == q.product_id for r in ranked),
        })
    stats["queries_used"] = len(records)
    return records, stats


def _root(slug: str, parent_of: dict[str, str | None]) -> str:
    seen = set()
    while parent_of.get(slug) is not None and slug not in seen:
        seen.add(slug)
        slug = parent_of[slug]
    return slug


# ---------------------------------------------------------------- sweep and selection


def arrays(records: list[dict]):
    s = np.array([r["s"] for r in records], dtype=np.float64)
    m = np.array([np.inf if r["margin"] is None else r["margin"] for r in records], dtype=np.float64)
    ok = np.array([r["correct"] for r in records], dtype=bool)
    return s, m, ok


def accept_mask(s, m, t1: float, mm: float):
    """Same rule as engine.decide: accept iff s >= t1 and margin >= m (a small epsilon-free float comparison)."""
    return (s >= t1) & (m >= mm)


def sweep(records: list[dict], t1_grid=T1_GRID, m_grid=M_GRID) -> list[dict]:
    s, m, ok = arrays(records)
    n = len(records)
    out = []
    for t1 in t1_grid:
        a_t = s >= t1
        for mm in m_grid:
            a = a_t & (m >= mm)
            k_acc = int(a.sum())
            k_ok = int((a & ok).sum())
            out.append({"t1": t1, "m": mm, "accepted": k_acc, "correct": k_ok, "accept_rate": (k_acc / n) if n else 0.0, "precision": (k_ok / k_acc) if k_acc else None})
    return out


def lower_bound_ok(k: int, n: int, target: float = cal.TARGET, alpha: float = 0.05) -> bool:
    """One-sided Clopper-Pearson lower bound >= target, as a single binomial tail (the bound is monotone in p), so the sweep does not
    have to bisect at every grid point. Equivalent to clopper_pearson(k, n)['one_sided_lower_95'] >= target."""
    if n <= 0 or k <= 0:
        return False
    return 1 - cal._binom_cdf(k - 1, n, target) < alpha  # P(X >= k | p = target) < alpha  <=>  lower bound > target


def select_prior(grid: list[dict], target: float = cal.TARGET) -> dict | None:
    """Loosest point (smallest t1, then smallest m) whose one-sided 95 % lower bound on precision is >= target."""
    for g in grid:  # grid is ordered t1 ascending, then m ascending
        if g["accepted"] >= MIN_ACCEPTED and g["precision"] >= target and lower_bound_ok(g["correct"], g["accepted"], target):
            return {**g, "interval": cal.clopper_pearson(g["correct"], g["accepted"])}
    return None


def select_max_accept(grid: list[dict], target: float = cal.TARGET) -> dict | None:
    """Among grid points with lower bound >= target, the one that accepts most queries (ties: smaller t1, then m). Reported next to the
    loosest-point rule because that rule can land on t1 = 0 when the margin alone carries the precision."""
    cands = sorted((g for g in grid if g["accepted"] >= MIN_ACCEPTED and g["precision"] >= target), key=lambda g: (-g["accepted"], g["t1"], g["m"]))
    for g in cands:
        if lower_bound_ok(g["correct"], g["accepted"], target):
            return {**g, "interval": cal.clopper_pearson(g["correct"], g["accepted"])}
    return None


def select_point_estimate(grid: list[dict], target: float = cal.TARGET) -> dict | None:
    """calibrate.select's own rule (point precision >= target), for comparison."""
    for g in grid:
        if g["accepted"] >= MIN_ACCEPTED and g["precision"] >= target:
            return g
    return None


def best_precision(grid: list[dict]) -> dict | None:
    """Diagnostic when nothing reaches the target: the highest precision among points with >= MIN_ACCEPTED accepts."""
    ok = [g for g in grid if g["accepted"] >= MIN_ACCEPTED]
    return max(ok, key=lambda g: (g["precision"], g["accepted"]), default=None)


def frontier(grid: list[dict], target: float = cal.TARGET, t1s=(0.0, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95)) -> list[dict]:
    """For a few t1 values, the smallest m whose lower bound is >= target (None if none)."""
    out = []
    for t1 in t1s:
        pt = next((g for g in grid if g["t1"] == t1 and g["accepted"] >= MIN_ACCEPTED and g["precision"] >= target and lower_bound_ok(g["correct"], g["accepted"], target)), None)
        out.append({"t1": t1, "m": None if pt is None else pt["m"], "accept_rate": None if pt is None else pt["accept_rate"], "precision": None if pt is None else pt["precision"]})
    return out


def quantiles(values) -> dict | None:
    v = np.asarray(list(values), dtype=np.float64)
    if not len(v):
        return None
    return {"n": int(len(v)), **{f"q{int(q * 100):02d}": float(np.quantile(v, q)) for q in QUANTILES}}


def by_root(records: list[dict], t1: float, m: float) -> dict:
    out = {}
    for root in sorted({r["root"] for r in records}):
        rs = [r for r in records if r["root"] == root]
        s, mm, ok = arrays(rs)
        a = accept_mask(s, mm, t1, m)
        k = int(a.sum())
        out[root] = {"queries": len(rs), "top1_accuracy": float(ok.mean()), "accepted": k, "correct": int((a & ok).sum()),
                     "precision": float((a & ok).sum() / k) if k else None}
    return out


def summarize(records: list[dict], stats: dict, target: float = cal.TARGET) -> dict:
    grid = sweep(records)
    sel = select_prior(grid, target)
    s, m, ok = arrays(records)
    res = {
        "queries": len(records),
        "top1_accuracy": float(ok.mean()) if len(records) else None,
        "hero_queries": sum(r["query_hero"] for r in records),
        "score_correct_top1": quantiles(s[ok]),
        "score_wrong_top1": quantiles(s[~ok]),
        "margin_correct_top1": quantiles(m[ok & np.isfinite(m)]),
        "margin_wrong_top1": quantiles(m[~ok & np.isfinite(m)]),
        "selection": sel,
        "selection_max_accept": select_max_accept(grid, target),
        "frontier": frontier(grid, target),
        "best_precision_point": best_precision(grid),
        "selection_point_estimate_rule": select_point_estimate(grid, target),
        "stats": stats,
    }
    if sel:
        res["precision_by_root_category"] = by_root(records, sel["t1"], sel["m"])
    return res


# ---------------------------------------------------------------- prior file


def write_prior(model: str, body: dict, path: Path | None = None) -> Path:
    path = path or prior_path(model)
    if not path.name.startswith("prior-") or path.name == "thresholds.json":
        raise ValueError("a prior is only ever written as calibration/prior-<model>.json")
    ensure_private_dir(path.parent)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps(body, indent=1, ensure_ascii=False))
    os.replace(tmp, path)
    return path


def prior_body(model: str, summary: dict, *, seed: int, max_queries: int, scope: str, families_sha: str | None, model_version: str | None) -> dict:
    sel = summary["selection"]
    return {
        "kind": "prior",
        "calibrated": False,
        "version": PRIOR_VERSION,
        "model": model,
        "model_version": model_version,
        "prior_t1": None if sel is None else sel["t1"],
        "prior_m": None if sel is None else sel["m"],
        "note": ("PRIOR from catalogue photos only (studio image as a stand-in for a phone crop, query product's own dims as the size box). "
                 "Optimistic. Not the engine's thresholds: the engine never reads this file and abstains (NOT_CALIBRATED) until real calibration exists."),
        "target_precision": cal.TARGET,
        "selection_rule": "loosest (smallest t1, then m) grid point whose one-sided 95% Clopper-Pearson lower bound on precision is >= target",
        "seed": seed, "max_queries": max_queries, "scope": scope, "families_sha256": families_sha,
        "summary": summary,
    }


# ---------------------------------------------------------------- comparison with real labels


def compare_room(report: dict, labels: list[dict], t1: float | None, m: float | None) -> list[dict]:
    """Where the owner's correct (same/near) candidates of a labelled room fall against the prior thresholds. Looks in the report's
    shown candidates (top-k) whatever their gate state; a labelled product outside the shown list is reported as not shown."""
    cur = {(l["object_id"], l["product_id"]): l["verdict"] for l in labels}
    rows = []
    for (oid, pid), verdict in cur.items():
        if pid is None or verdict not in cal.CORRECT:
            continue
        o = next((x for x in report["objects"] if x["object_id"] == oid), None)
        if o is None:
            continue
        shown = o["candidates"]
        c = next((x for x in shown if x["product_id"] == pid or any(f["product_id"] == pid for f in x.get("family_members") or [])), None)
        row = {"object_id": oid, "category": o.get("category"), "product_id": pid, "label": verdict, "evidence_passed": o["evidence"]["passed"], "crops": o["evidence"]["crops"]}
        if c is None:
            rows.append({**row, "shown": False})
            continue
        el = sorted((x for x in shown if x["gates"]["passed"] and not x["vetoes"] and x["s_app_median"] is not None), key=lambda x: -x["s_app_median"])
        margin = None
        if el and el[0] is c:
            d = engine.decide([{"product_id": x["product_id"], "s_app_median": x["s_app_median"], "family_id": x.get("family_id")} for x in el], NEG, NEG)
            margin = None if d["margin"] == math.inf else d["margin"]
        sc = c["s_app_median"]
        rows.append({**row, "shown": True, "s": sc, "rank": c.get("rank"), "gates_passed": c["gates"]["passed"], "best_shown_s": max((x["s_app_median"] or 0) for x in shown),
                     "margin_if_eligible_top": margin, "passes_t1": None if (t1 is None or sc is None) else sc >= t1,
                     "passes_margin": None if (m is None or margin is None) else margin >= m})
    return rows
