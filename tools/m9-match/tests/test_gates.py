import math

import pytest

from m9_match import gates as g


def test_family_mapping():
    assert g.family_for_key("seating.sofa").name == "large"
    assert g.family_for_key("seating.sofa_bed").name == "large"
    assert g.family_for_key("seating.armchair").name == "mid"
    assert g.family_for_key("seating.chair").name == "mid"
    assert g.family_for_key("beds.nightstand").name == "mid"
    assert g.family_for_key("beds.bed").name == "large"
    assert g.family_for_key("tables.coffee").name == "mid"
    assert g.family_for_key("tables.dining").name == "large"
    assert g.family_for_key("appliances.range_hood").name == "wall"
    assert g.family_for_key("appliances.oven").name == "large"
    assert g.family_for_key("decor.mirror").name == "flat"
    assert g.family_for_key("climate.air_conditioner").name == "wall"
    assert g.family_for_key("lighting.pendant") is None


P = (2.0, 0.9, 1.0)


def test_large_exactly_at_tolerance_passes_and_beyond_fails():
    ok = g.size_gate((2.2, 0.9, 1.0), P, "seating.sofa")  # w +10 % exactly
    assert ok["axes"]["w"]
    over = g.size_gate((2.0 * 1.101, 0.9, 1.0), P, "seating.sofa")
    assert not over["axes"]["w"] and over["code"] == "SIZE_MISMATCH"


def test_one_percent_around_each_tolerance():
    for tol, key in [(0.10, "seating.sofa")]:
        inside = g.size_gate((2.0, 0.9 * (1 + tol * 0.99), 1.0), P, key)["axes"]["h"]
        outside = g.size_gate((2.0, 0.9 * (1 + tol * 1.01), 1.0), P, key)["axes"]["h"]
        assert inside and not outside
    # mid furniture depth 12 %
    mid = (0.5, 0.9, 0.5)
    assert g.size_gate((0.5, 0.9, 0.5 * 1.1188), mid, "seating.chair")["axes"]["d"]
    assert not g.size_gate((0.5, 0.9, 0.5 * 1.1212), mid, "seating.chair")["axes"]["d"]
    # flat 8 %
    flat = (1.0, 1.0, 0.05)
    assert g.size_gate((1.0792, 1.0, 0.5), flat, "decor.mirror")["axes"]["w"]
    assert not g.size_gate((1.0808, 1.0, 0.5), flat, "decor.mirror")["axes"]["w"]


def test_absolute_floor_for_small_products():
    # 10 % of 0.2 m is 2 cm, the floor of 3 cm applies
    assert g.axis_ok(0.229, 0.2, 0.10)
    assert not g.axis_ok(0.2331, 0.2, 0.10)


def test_flat_items_ignore_depth_and_aspect():
    r = g.size_gate((1.0, 1.0, 0.9), (1.0, 1.0, 0.03), "textiles.rug")
    assert r["passed"] and "d" not in r["axes"]


def test_aspect_limit():
    # same axis tolerances satisfied individually but aspect w/h drifts: w +10 %, h -10 % -> ratio 1.222 > 1.12
    r = g.size_gate((1.1, 0.9, 1.0), (1.0, 1.0, 1.0), "seating.sofa")
    assert r["axes"]["w"] and r["axes"]["h"] and not r["aspect"] and not r["passed"]
    ok = g.size_gate((1.05, 0.97, 1.0), (1.0, 1.0, 1.0), "seating.sofa")
    assert ok["passed"]


def test_circular_table_swaps_w_and_d():
    r = g.size_gate((1.2, 0.75, 0.8), (0.8, 0.75, 1.2), "tables.dining", circular=True)
    assert r["passed"]
    assert not g.size_gate((1.2, 0.75, 0.8), (0.8, 0.75, 1.2), "tables.dining")["passed"]


def test_unknown_family_is_untrusted():
    assert g.size_gate(P, P, "lighting.pendant")["code"] == "SIZE_UNTRUSTED"


def test_bounds_agreement_five_percent():
    assert g.bounds_agree((1.0, 1.0, 1.0), (1.04, 0.96, 1.0))
    assert not g.bounds_agree((1.0, 1.0, 1.0), (1.06, 1.0, 1.0))
    assert not g.bounds_agree((1.0, 1.0, 1.0), (0.0, 1.0, 1.0))


@pytest.mark.parametrize("box,prod", [((0, 0.9, 1.0), P), ((2.0, -0.9, 1.0), P), (P, (2.0, 0.9, 0.0)), ((float("nan"), 1, 1), P), (P, (2.0, float("inf"), 1.0)), ((1, 1), P)])
def test_invalid_dimensions_rejected(box, prod):
    r = g.size_gate(box, prod, "seating.sofa")
    assert not r["passed"] and r["code"] == "SIZE_UNTRUSTED"


def test_flat_item_may_have_zero_thickness():
    assert g.size_gate((1.0, 1.0, 0.0), (1.0, 1.0, 0.0), "textiles.rug")["passed"]
    assert not g.size_gate((0.0, 1.0, 0.0), (1.0, 1.0, 0.0), "textiles.rug")["passed"]


def test_bounds_agree_needs_equal_lengths():
    assert not g.bounds_agree((1.0, 1.0), (1.0, 1.0, 1.0))
    assert not g.bounds_agree((1.0, 1.0, 1.0), (1.0, 1.0))
    assert not g.bounds_agree((), ())
    assert not g.bounds_agree((float("nan"), 1, 1), (1, 1, 1))
