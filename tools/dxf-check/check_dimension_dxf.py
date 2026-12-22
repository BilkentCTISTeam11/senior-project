#!/usr/bin/env python3
"""PRO-V1-4: read the plan DXFs with ezdxf (MIT) and check the exploded room dimensions on A-DIMS--T-.

Usage (from the repository root):

    mkdir -p /tmp/dims && PLAN_DIMENSION_DXF_OUT=/tmp/dims \\
      pnpm --filter @keyif/scene-engine exec vitest run src/planDimensions.test.ts
    python3 -m pip install ezdxf && python3 tools/dxf-check/check_dimension_dxf.py /tmp/dims

For every `<name>.dxf` next to `<name>.json` (the drawing's dimension entities with their drawn parts, written by the test):
`ezdxf.recover` + `doc.audit()` with no errors and no fixes; the layer A-DIMS--T- in the layer table with colour 7 and lineweight 13;
on that layer only LINE and TEXT entities, exactly 5 LINEs and 1 TEXT per dimension and no DIMENSION entity; for each dimension, the
dimension line (DXF Y = -y) present within 0.01 mm, its distance from the measured edge equal to |offset|, and a TEXT with the
centimetre text whose value is the measured length (mm / 10, rounded), at the given height. Dev tool only, not shipped.
"""

import json
import math
import pathlib
import sys

from ezdxf import recover

LAYER = "A-DIMS--T-"


def flip(p):
    return (p[0], -p[1])


def near(a, b, tol=0.01):
    return math.hypot(a[0] - b[0], a[1] - b[1]) <= tol


def check(dxf_path: pathlib.Path) -> int:
    expected = json.loads(dxf_path.with_suffix(".json").read_text())
    doc, auditor = recover.readfile(str(dxf_path))
    audit = doc.audit()
    problems = []
    if auditor.has_errors or audit.has_errors:
        problems.append(f"audit errors: {[e.message for e in auditor.errors + audit.errors]}")
    if audit.has_fixes or auditor.has_fixes:
        problems.append(f"audit fixes: {[f.message for f in auditor.fixes + audit.fixes]}")
    if LAYER not in doc.layers:
        problems.append(f"layer {LAYER} missing")
    else:
        layer = doc.layers.get(LAYER)
        if layer.dxf.color != 7 or layer.dxf.lineweight != 13:
            problems.append(f"layer {LAYER}: colour {layer.dxf.color}, lineweight {layer.dxf.lineweight}")
    on_layer = [e for e in doc.modelspace() if e.dxf.layer == LAYER]
    kinds = {e.dxftype() for e in on_layer}
    if not kinds <= {"LINE", "TEXT"}:
        problems.append(f"unexpected entity types on {LAYER}: {sorted(kinds)}")
    lines = [((e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)) for e in on_layer if e.dxftype() == "LINE"]
    texts = [e for e in on_layer if e.dxftype() == "TEXT"]
    if len(lines) != 5 * len(expected) or len(texts) != len(expected):
        problems.append(f"{len(lines)} LINEs and {len(texts)} TEXTs for {len(expected)} dimensions (expected 5 and 1 each)")
    for d in expected:
        a, b = flip(d["a"]), flip(d["b"])
        l0, l1 = (flip(p) for p in d["geometry"]["line"])
        if not any((near(s, l0) and near(t, l1)) or (near(s, l1) and near(t, l0)) for s, t in lines):
            problems.append(f"dimension {d['text']}: no dimension line {l0} -> {l1}")
        ux, uy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(ux, uy)
        dist = abs((l0[0] - a[0]) * uy - (l0[1] - a[1]) * ux) / length
        if abs(dist - abs(d["offset"])) > 0.01:
            problems.append(f"dimension {d['text']}: line {dist:.3f} mm from the face, offset {d['offset']}")
        if str(round(length / 10 + 1e-6)) != d["text"]:
            problems.append(f"dimension {d['text']}: measured {length:.1f} mm")
        at = flip(d["geometry"]["text"]["at"])
        hits = [t for t in texts if t.dxf.text == d["text"] and near((t.dxf.align_point.x, t.dxf.align_point.y), at)]
        if len(hits) != 1 or abs(hits[0].dxf.height - d["height"]) > 1e-6:
            problems.append(f"dimension {d['text']}: {len(hits)} TEXTs at {at}")
    if problems:
        print(f"FAIL {dxf_path.name}:")
        for p in problems:
            print(f"  - {p}")
        return 1
    print(f"OK {dxf_path.name}: {len(expected)} dimensions, {len(lines)} LINEs, {len(texts)} TEXTs on {LAYER}")
    return 0


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    files = sorted(pathlib.Path(sys.argv[1]).glob("*.dxf"))
    if not files:
        print("no DXF files")
        return 1
    return max(check(f) for f in files)


if __name__ == "__main__":
    sys.exit(main())
