#!/usr/bin/env python3
"""PRO-V1-3: read the furniture-plan DXFs with ezdxf (MIT) and check them.

Usage (from the repository root):

    mkdir -p /tmp/furn && PLAN_FURNITURE_DXF_OUT=/tmp/furn \
      pnpm --filter @keyif/scene-engine exec vitest run src/planFurniture.test.ts
    python3 -m pip install ezdxf && python3 tools/dxf-check/check_furniture_dxf.py /tmp/furn

For every `<name>.dxf` next to `<name>.json` (the drawing's `furniture` list, written by the test): `ezdxf.recover` + `doc.audit()`
with no errors and no fixes, both I-FURN layers in the layer table, and exactly one closed LWPOLYLINE on I-FURN--E- per item whose
vertices match the item's corners (DXF Y = -y) within 1 mm. Exits non-zero on the first failure. Dev tool only, not shipped.
"""

import json
import pathlib
import sys

import ezdxf
from ezdxf import recover

OUTLINE, TEXT = "I-FURN--E-", "I-FURN--T-"


def check(dxf_path: pathlib.Path) -> int:
    expected = json.loads(dxf_path.with_suffix(".json").read_text())
    doc, auditor = recover.readfile(str(dxf_path))
    audit = doc.audit()
    problems = []
    if auditor.has_errors or audit.has_errors:
        problems.append(f"audit errors: {[e.message for e in auditor.errors + audit.errors]}")
    if audit.has_fixes or auditor.has_fixes:
        problems.append(f"audit fixes: {[f.message for f in auditor.fixes + audit.fixes]}")
    for layer in (OUTLINE, TEXT):
        if layer not in doc.layers:
            problems.append(f"layer {layer} missing")
    outlines = [e for e in doc.modelspace().query("LWPOLYLINE") if e.dxf.layer == OUTLINE]
    rings = [[(round(x, 3), round(y, 3)) for x, y, *_ in e.get_points()] for e in outlines if e.closed]
    if len(rings) != len(expected):
        problems.append(f"{len(rings)} closed outlines on {OUTLINE}, expected {len(expected)}")
    for item in expected:
        want = [(p[0], -p[1]) for p in item["polygon"]]
        hit = any(len(r) == 4 and all(any(abs(a[0] - w[0]) <= 1 and abs(a[1] - w[1]) <= 1 for a in r) for w in want) for r in rings)
        if not hit:
            problems.append(f"item {item['itemId']}: no outline at {want}")
    numbers = {e.dxf.text for e in doc.modelspace().query("TEXT") if e.dxf.layer == TEXT}
    for item in expected:
        if str(item["number"]) not in numbers:
            problems.append(f"item {item['itemId']}: number {item['number']} not written")
    status = "OK" if not problems else "FAIL"
    print(f"{status} {dxf_path.name}: ezdxf {ezdxf.__version__}, DXF {doc.dxfversion}, {len(outlines)} outlines, {len(expected)} items")
    for p in problems:
        print(f"  - {p}")
    return 0 if not problems else 1


def main() -> int:
    folder = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".")
    files = sorted(folder.glob("*.dxf"))
    if not files:
        print(f"no .dxf in {folder}")
        return 1
    return max(check(f) for f in files)


if __name__ == "__main__":
    sys.exit(main())
