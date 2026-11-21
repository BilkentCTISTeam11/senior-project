"""CV2-24 step 4j: the `drape_version` rules table of `drape-v1.json` (spec CV2-24 rev 15 4.2b.7, architect F1 / F8 / F9) and its pure evaluator.

The rules table is DATA inside `drape-v1.json` (`rules`, keyed by `drape_version`). The engine mirrors it as `DRAPE_RULES_BY_VERSION` (parity test against the JSON, step 4k)
and the catalogue importer mirrors it in `packages/catalog-manifest/src/drape-rules.ts` (parity test against the same JSON and against the guard fixture
`drape-guard-matrix-24b2.json`). This module is the reference implementation of the consistency guard:

    violations(rules, leaf, version, bounds, drape, ref) -> [reason, ...]      ([] = the drape describes the bounds in use)

Rules per leaf (version 4), with tolerance `toleranceM` (0.005), `headOffsetM[leaf]` and `supportMarginM {w, l}`:

* `width`:  |bounds.width - 2 * side - (refW + marginW)| <= tol
* `depth`:  |bounds.depth - foot - (refL + marginL - headOffset)| <= tol
* `side`, `foot`: inside the leaf's `sideM` / `footM` range (the fitted sheet is exactly 0; the DB CHECK is 0 <= x <= 0.35)
* `down`:   0 < down < bounds.height and down <= 0.6 (the DB CHECKs of migration 20261114120000_catalog_asset_drape)
* `height_above_rest`: bounds.height - down inside the leaf's `heightAboveRestM` range (duvet 0.05..0.20, no thickness equality; bedspread 0.02..0.06, the thin slab; sheet = its 7 mm skin +- 2 mm)

An unknown `drape_version` (including the retired version 3) fails closed with `unknown_version`; a leaf without a row in the version's table fails closed with
`no_leaf_rule` (the bedspread has had its row since step 4m-b). Pure Python, no bpy, no dependency on the generator.
"""

from __future__ import annotations

EPS = 1e-9
DOWN_MAX_M = 0.6  # CHECK drape_down <= 0.6
SIDE_FOOT_MAX_M = 0.35  # CHECK 0 <= drape_side, drape_foot <= 0.35 (widened by #146)
CONSISTENCY_TOL_M = 0.005  # the metadata tolerance of the existing guard (spec 4.2b.4 / 4.2b.7, architect F4)
REASONS = ("unknown_version", "no_leaf_rule", "width", "depth", "side", "foot", "down", "height_above_rest")


def _in(value, rng):
    return rng["min"] - EPS <= value <= rng["max"] + EPS


def violations(rules, leaf, version, bounds, drape, ref):
    """The reasons the drape does not describe the bounds, `[]` when it does. `rules` is the `rules` object of drape-v1.json (keyed by the version as a string);
    `bounds` {width, depth, height}; `drape` {side, foot, down}; `ref` {w, l} (the reference mattress). Never raises on a well-formed call."""
    table = rules.get(str(version)) if isinstance(version, int) and not isinstance(version, bool) else None
    if table is None:
        return ["unknown_version"]
    lr = table["leaves"].get(leaf)
    if lr is None or leaf not in table["headOffsetM"]:
        return ["no_leaf_rule"]
    tol, head, m = table["toleranceM"], table["headOffsetM"][leaf], lr["supportMarginM"]
    out = []
    if abs(bounds["width"] - 2 * drape["side"] - (ref["w"] + m["w"])) > tol + EPS:
        out.append("width")
    if abs(bounds["depth"] - drape["foot"] - (ref["l"] + m["l"] - head)) > tol + EPS:
        out.append("depth")
    if not _in(drape["side"], lr["sideM"]):
        out.append("side")
    if not _in(drape["foot"], lr["footM"]):
        out.append("foot")
    if not (0 < drape["down"] < bounds["height"] and drape["down"] <= DOWN_MAX_M + EPS):
        out.append("down")
    if not _in(bounds["height"] - drape["down"], lr["heightAboveRestM"]):
        out.append("height_above_rest")
    return out


def head_offset(rules, version, leaf):
    """`headOffsetM` of a leaf in a version's table (0 for a leaf or version without a row: such a member never drapes, the offset is not used)."""
    table = rules.get(str(version)) or {}
    return table.get("headOffsetM", {}).get(leaf, 0.0)
