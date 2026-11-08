"""Hard gates A2 (size, aspect) and the product-dimension consistency check (spec section 2).

Pure functions; tolerances are the spec's starting values. Boxes are (w, h, d) in metres.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

MIN_ABS = 0.03  # metres
ASPECT_LIMIT = math.log(1.12)
BOUNDS_AGREEMENT = 0.05


@dataclass(frozen=True)
class FamilyRule:
    name: str
    w: float
    h: float
    d: float | None  # None = depth ignored
    aspect: bool


FAMILIES = {
    "large": FamilyRule("large", 0.10, 0.10, 0.10, True),
    "mid": FamilyRule("mid", 0.10, 0.10, 0.12, True),
    "flat": FamilyRule("flat", 0.08, 0.08, None, False),
    "wall": FamilyRule("wall", 0.08, 0.08, 0.12, True),
}

# Ordered, specific first; matching is plain startswith on the capture key.
_FAMILY_PREFIXES: list[tuple[str, str]] = [
    ("appliances.range_hood", "wall"),
    ("climate.air_conditioner", "wall"),
    ("beds.nightstand", "mid"),
    ("seating.chair", "mid"),
    ("seating.armchair", "mid"),
    ("seating.stool", "mid"),
    ("tables.coffee", "mid"),
    ("tables.side", "mid"),
    ("decor.wall_art", "flat"),
    ("decor.mirror", "flat"),
    ("textiles.rug", "flat"),
    ("seating.sofa", "large"),
    ("seating.corner_sofa", "large"),
    ("beds.", "large"),
    ("tables.dining", "large"),
    ("tables.bar", "large"),
    ("storage.", "large"),
    ("appliances.", "large"),
    ("office.desk", "large"),
]


def family_for_key(capture_key: str) -> FamilyRule | None:
    for prefix, fam in _FAMILY_PREFIXES:
        if capture_key.startswith(prefix):
            return FAMILIES[fam]
    return None


def axis_ok(box: float, product: float, tol: float) -> bool:
    return abs(box - product) <= max(tol * product, MIN_ABS) + 1e-12


def _aspect_ok(a: float, b: float, A: float, B: float) -> bool:
    if min(a, b, A, B) <= 0:
        return False
    return abs(math.log((a / b) / (A / B))) <= ASPECT_LIMIT + 1e-12


def size_gate(box, product, capture_key: str, *, circular: bool = False) -> dict:
    """box/product are (w, h, d). Product width maps to box x, depth to box z; w/d swap only for circular/elliptic tables."""
    rule = family_for_key(capture_key)
    if rule is None:
        return {"passed": False, "code": "SIZE_UNTRUSTED", "family": None}
    n_checked = 2 if rule.d is None else 3  # flat items carry no thickness
    for label, dims in (("box", box), ("product", product)):
        if len(dims) != 3 or not all(math.isfinite(v) for v in dims) or any(v <= 0 for v in dims[:n_checked]):
            return {"passed": False, "code": "SIZE_UNTRUSTED", "family": rule.name, "reason": f"invalid {label} dimensions"}
    bw, bh, bd = box
    pw, ph, pd = product
    if circular:
        pw, pd = pd, pw
    axes = {"w": axis_ok(bw, pw, rule.w), "h": axis_ok(bh, ph, rule.h)}
    if rule.d is not None:
        axes["d"] = axis_ok(bd, pd, rule.d)
    aspect = True
    if rule.aspect:
        aspect = _aspect_ok(bw, bh, pw, ph) and _aspect_ok(bw, bd, pw, pd)
    passed = all(axes.values()) and aspect
    return {"passed": passed, "code": None if passed else "SIZE_MISMATCH", "family": rule.name, "axes": axes, "aspect": aspect}


def bounds_agree(dims, bounds, tol: float = BOUNDS_AGREEMENT) -> bool:
    """products.width/height/depth must agree with the validated asset's mesh bounds within 5 %, else the product is excluded."""
    if len(dims) != len(bounds) or not dims:
        return False
    return all(math.isfinite(d) and math.isfinite(b) and b > 0 and abs(d - b) <= tol * b + 1e-12 for d, b in zip(dims, bounds))
