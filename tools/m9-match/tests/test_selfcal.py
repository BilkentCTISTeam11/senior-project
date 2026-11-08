import json
import math
import os
import stat

import numpy as np
import pytest

from m9_match import calibrate as cal
from m9_match import engine, selfcal
from m9_match.cli import cmd_selfcal, main
from m9_match.embed import EmbeddingStore, IndexRow
from m9_match.paths import data_root
from m9_match.catalog import ProductRef

MAPPING = {"seating.sofa": "kanepe"}
PARENT = {"kanepe": "oturma-grubu", "oturma-grubu": None}


def unit(*v):
    v = np.array(v, dtype=np.float32)
    return v / np.linalg.norm(v)


def R(image_id, pid, sha, order, slug="kanepe"):
    return IndexRow(image_id, pid, slug, order, sha, "s", 0, "v")


def world():
    """A and B share the photo s1 (one family); C is another product; E has other dimensions; D has a single image."""
    imgs = [
        (R("a1", "A", "s1", 0), unit(1, 0, 0)),
        (R("a2", "A", "s2", 1), unit(0.9, 0.1, 0)),
        (R("b1", "B", "s1", 0), unit(1, 0, 0)),
        (R("b2", "B", "sb", 1), unit(0.8, 0.2, 0)),
        (R("c1", "C", "sc", 0), unit(0.5, 0.5, 0.2)),
        (R("c2", "C", "sc2", 1), unit(0.4, 0.5, 0.3)),
        (R("e1", "E", "se", 0), unit(1, 0.01, 0)),
        (R("d1", "D", "sd", 0), unit(0, 1, 0)),
    ]
    rows = [r for r, _ in imgs]
    return rows, np.stack([v for _, v in imgs])


DIMS = {"A": (2.0, 0.9, 0.9), "B": (2.0, 0.9, 0.9), "C": (2.0, 0.9, 0.9), "D": (2.0, 0.9, 0.9), "E": (0.5, 0.5, 0.5)}


def candidates_for(slug):
    return [ProductRef(p, p, *d, "kanepe") for p, d in DIMS.items()]


FAM = {"A": "fam-1", "B": "fam-1"}


def run(rows, mat, queries):
    return selfcal.run_queries(rows, mat, queries, candidates_for=candidates_for, fam_map=FAM, mapping=MAPPING, parent_of=PARENT)


def test_family_member_is_positive_own_sha_excluded_margin_vs_other_family():
    rows, mat = world()
    qrow = [r.image_id for r in rows].index("a2")
    (rec,), stats = run(rows, mat, [selfcal.Query("A", "kanepe", qrow, False)])
    assert stats["queries_used"] == 1
    # B's b1 has sha s1 (not the query's s2), so B stays a candidate; E fails the size gate; D has no gallery image of its own besides d1 (kept)
    assert rec["correct"] is True
    assert rec["top1"] in ("A", "B")
    # margin is measured against C, not against the family twin
    cos = lambda x, y: float(np.dot(x, y))
    q = mat[qrow]
    s_a, s_b = cos(q, mat[0]), max(cos(q, mat[2]), cos(q, mat[3]))
    s_c = max(cos(q, mat[4]), cos(q, mat[5]))
    s_d = cos(q, mat[7])
    best = max(s_a, s_b)
    other = max(s_c, s_d)
    assert rec["s"] == pytest.approx(best, abs=1e-6)
    assert rec["margin"] == pytest.approx(best - other, abs=1e-6)
    assert rec["n_candidates"] == 4  # A, B, C, D; E removed by size


def test_query_sha_excluded_from_gallery_even_for_other_products():
    rows, mat = world()
    # query B's hero image b1 (sha s1): a1 shares that sha and must not be A's score source; A falls back to a2
    qrow = [r.image_id for r in rows].index("b1")
    (rec,), _ = run(rows, mat, [selfcal.Query("B", "kanepe", qrow, True)])
    q = mat[qrow]
    expected_a = float(np.dot(q, mat[1]))  # only a2 remains for A
    assert expected_a < 1.0 - 1e-3  # would be 1.0 if a1 (identical photo) leaked into the gallery
    assert rec["top1"] == "B" or rec["correct"]  # A is a family member of B
    assert rec["s"] < 1.0 - 1e-3


def test_wrong_top1_is_not_correct():
    rows, mat = world()
    qrow = [r.image_id for r in rows].index("c2")
    mat = mat.copy()
    mat[qrow] = unit(0.95, 0.05, 0)  # make the query look like A
    (rec,), _ = run(rows, mat, [selfcal.Query("C", "kanepe", qrow, False)])
    assert rec["top1"] in ("A", "B") and rec["correct"] is False


def test_no_size_rule_is_skipped():
    rows, mat = world()
    recs, stats = selfcal.run_queries(rows, mat, [selfcal.Query("A", "kanepe", 1, False)], candidates_for=candidates_for, fam_map=FAM, mapping={}, parent_of=PARENT)
    assert recs == [] and stats["no_size_rule"] == 1


def test_scope_resolution():
    mapping = {"seating.sofa": "oturma-grubu", "textiles.rug": "hali", "x.nosize": "ayna"}
    parent = {"kanepe": "oturma-grubu", "oturma-grubu": None, "ayna": None}
    assert selfcal.resolve_scope("kanepe", parent, mapping) == ("oturma-grubu", "seating.sofa")
    assert selfcal.resolve_scope("kanepe", parent, mapping, "leaf") is None
    assert selfcal.resolve_scope("ayna", parent, mapping) is None  # key without a size rule


def test_build_queries_rules():
    rows, _ = world()
    qs = selfcal.build_queries(rows, 10, 0)
    pids = {q.product_id for q in qs}
    assert pids == {"A", "B", "C"}  # D and E have one image
    by = {q.product_id: q for q in qs}
    assert by["A"].hero is False and rows[by["A"].row].sort_order != 0
    assert selfcal.build_queries(rows, 10, 0) == qs  # deterministic
    assert len(selfcal.build_queries(rows, 2, 0)) == 2


def test_build_queries_stratified():
    rows = []
    for slug, n in (("s1", 10), ("s2", 2)):
        for i in range(n):
            for k in (0, 1):
                rows.append(R(f"{slug}-{i}-{k}", f"{slug}-{i}", f"sha-{slug}-{i}-{k}", k, slug))
    qs = selfcal.build_queries(rows, 6, 1)
    counts = {s: sum(q.slug == s for q in qs) for s in ("s1", "s2")}
    assert counts == {"s1": 4, "s2": 2}  # small category gives its unused share away


def test_sweep_matches_engine_decide():
    rng = np.random.RandomState(0)
    recs = []
    lists = []
    for i in range(60):
        n = rng.randint(1, 5)
        sc = sorted(rng.uniform(0.3, 1, n), reverse=True)
        fam = [f"f{rng.randint(0, 3)}" for _ in range(n)]
        ranked = [{"product_id": f"p{j}", "s_app_median": float(s), "family_id": fam[j]} for j, s in enumerate(sc)]
        d = engine.decide(ranked, -1e9, -1e9)
        recs.append({"s": ranked[0]["s_app_median"], "margin": None if d["margin"] == math.inf else d["margin"], "correct": bool(rng.rand() < 0.7)})
        lists.append(ranked)
    grid = selfcal.sweep(recs, [0.4, 0.6, 0.8], [0.0, 0.05, 0.2])
    for g in grid:
        acc = sum(engine.decide(r, g["t1"], g["m"])["accept"] for r in lists)
        assert g["accepted"] == acc


@pytest.mark.parametrize("k,n", [(95, 100), (96, 100), (590, 600), (570, 600), (48, 50), (2900, 3000), (2860, 3000)])
def test_lower_bound_test_equals_clopper_pearson(k, n):
    assert selfcal.lower_bound_ok(k, n) == (cal.clopper_pearson(k, n)["one_sided_lower_95"] >= 0.95)


def test_selection_is_loosest_point_with_lower_bound():
    grid = []
    for t1 in (0.5, 0.6):
        for m in (0.0, 0.1):
            if (t1, m) == (0.5, 0.0):
                acc, ok = 1000, 960  # point estimate 0.96 but lower bound < 0.95? 0.96 with n=1000 -> lower ~0.947
            elif (t1, m) == (0.5, 0.1):
                acc, ok = 100, 100  # lower bound ~0.97 and loosest passing
            else:
                acc, ok = 500, 500
            grid.append({"t1": t1, "m": m, "accepted": acc, "correct": ok, "accept_rate": acc / 2000, "precision": ok / acc})
    assert cal.clopper_pearson(960, 1000)["one_sided_lower_95"] < 0.95
    sel = selfcal.select_prior(grid)
    assert (sel["t1"], sel["m"]) == (0.5, 0.1)
    assert selfcal.select_point_estimate(grid)["m"] == 0.0  # calibrate.select's looser point-estimate rule differs
    assert selfcal.select_prior([{"t1": 0.5, "m": 0.0, "accepted": 5, "correct": 5, "accept_rate": 0.1, "precision": 1.0}]) is None  # too few accepts


def test_prior_file_is_not_the_thresholds_file(data_home):
    body = selfcal.prior_body("siglip2", {"selection": {"t1": 0.8, "m": 0.1}}, seed=0, max_queries=1, scope="mapped", families_sha=None, model_version="x")
    path = selfcal.write_prior("siglip2", body)
    assert path == data_root() / "calibration" / "prior-siglip2.json"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(path.parent).st_mode) == 0o700
    d = json.loads(path.read_text())
    assert d["kind"] == "prior" and d["calibrated"] is False and "t1" not in d and "m" not in d
    with pytest.raises(KeyError):
        engine.load_thresholds(path)  # a prior can never be loaded as thresholds by accident
    assert not (data_root() / "thresholds.json").exists()
    with pytest.raises(ValueError):
        selfcal.write_prior("siglip2", body, data_root() / "thresholds.json")
    with pytest.raises(ValueError):
        selfcal.write_prior("siglip2", body, data_root() / "calibration" / "thresholds.json")


def test_compare_room_places_near_candidates():
    rep = {"objects": [{"object_id": "o1", "category": "tables.coffee", "evidence": {"passed": True, "crops": 3},
                        "candidates": [{"product_id": "p1", "s_app_median": 0.9, "rank": 1, "gates": {"passed": True}, "vetoes": [], "family_id": None},
                                       {"product_id": "p2", "s_app_median": 0.7, "rank": 2, "gates": {"passed": True}, "vetoes": [], "family_id": None}]}]}
    labels = [{"object_id": "o1", "product_id": "p1", "verdict": "near"}, {"object_id": "o1", "product_id": "zz", "verdict": "same"}]
    rows = selfcal.compare_room(rep, labels, 0.8, 0.1)
    by = {r["product_id"]: r for r in rows}
    assert by["p1"]["passes_t1"] is True and by["p1"]["margin_if_eligible_top"] == pytest.approx(0.2) and by["p1"]["passes_margin"] is True
    assert by["zz"]["shown"] is False


class FakeConn:
    def run(self, sql, **kw):
        if "FROM categories c LEFT JOIN" in sql:
            return [["kanepe", "oturma-grubu"], ["oturma-grubu", None]]
        if "WITH RECURSIVE" in sql:
            return [[p, p, *d, "kanepe", None] for p, d in DIMS.items()]
        raise AssertionError(sql)

    def close(self):
        pass


def test_cli_selfcal_writes_prior_only(data_home, monkeypatch):
    from m9_match import catalog

    monkeypatch.setattr(catalog, "capture_slug_map", lambda *a, **k: MAPPING)
    rows, mat = world()
    store = EmbeddingStore("siglip2")
    store.add([{"image_id": r.image_id, "product_id": r.product_id, "category_slug": r.category_slug, "sort_order": r.sort_order, "sha256": r.sha256} for r in rows], mat, "v")
    out = []
    from m9_match.cli import build_parser

    a = build_parser().parse_args(["selfcal", "--model", "siglip2", "--max-queries", "10"])
    assert cmd_selfcal(a, conn=FakeConn(), out=out.append) == 0
    assert (data_root() / "calibration" / "prior-siglip2.json").is_file()
    assert not (data_root() / "thresholds.json").exists()
    assert any("PRIOR (not calibrated)" in x for x in out)
