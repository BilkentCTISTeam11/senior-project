#!/usr/bin/env python3
"""PRO-V1-3: read the furniture-plan DXFs with ezdxf (MIT) and check them.

Usage (from the repository root):

    mkdir -p /tmp/furn && PLAN_FURNITURE_DXF_OUT=/tmp/furn \
      pnpm --filter @keyif/scene-engine exec vitest run src/planFurniture.test.ts
    python3 -m pip install ezdxf && python3 tools/dxf-check/check_furniture_dxf.py /tmp/furn

For every `<name>.dxf` next to `<name>.json` (the drawing's `furniture` list, written by the test): `ezdxf.recover` + `doc.audit()`
with no errors and no fixes, both I-FURN layers in the layer table, and exactly one closed LWPOLYLINE on I-FURN--E- per item whose
vertices match the item's corners (DXF Y = -y) within 1 mm. Exits non-zero on the first failure. Dev tool only, not shipped.

Legend: every TEXT in the Ürün and Satıcı columns (found by the header texts) must end before the next column starts, measured two
independent ways: (1) Arial advance widths read with fontTools from Liberation Sans (Arial-metric; `--font`, default the Debian path),
height read as cap height; (2) ezdxf's own text measurement for the STANDARD style's arial.ttf, with whatever font ezdxf substitutes
(the font it used is printed), the way a CAD program without Arial would draw it.
"""

import json
import pathlib
import sys

import ezdxf
from ezdxf import recover
from ezdxf.fonts import fonts
from fontTools.ttLib import TTFont

OUTLINE, TEXT = "I-FURN--E-", "I-FURN--T-"
LIBERATION = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
HEADERS = ["No", "Ürün", "Satıcı", "Ölçü G×D×Y (cm)", "Adet"]


def arial_width_fn(path: str):
    font = TTFont(path)
    cmap, hmtx, upm, cap = font.getBestCmap(), font["hmtx"], font["head"].unitsPerEm, font["OS/2"].sCapHeight
    return lambda text, h: sum(hmtx[cmap[ord(c)]][0] if ord(c) in cmap else upm for c in text) / cap * h


def check_legend(doc, problems, arial_width) -> str:
    texts = [e for e in doc.modelspace().query("TEXT") if e.dxf.layer == TEXT]
    header = {e.dxf.text: e for e in texts if e.dxf.text in HEADERS}
    if set(header) != set(HEADERS):
        problems.append(f"legend headers missing: {sorted(set(HEADERS) - set(header))}")
        return "no legend"
    xs = [header[h].dxf.insert.x for h in HEADERS]
    header_y = header["No"].dxf.insert.y
    substitute = fonts.find_font_face("arial.ttf").filename
    worst = {}
    for col in (1, 2):
        cells = [e for e in texts if abs(e.dxf.insert.x - xs[col]) < 1 and e.dxf.insert.y < header_y - 1]
        if not cells:
            problems.append(f"no cells in column {HEADERS[col]}")
        for e in cells:
            h = e.dxf.height
            room = xs[col + 1] - e.dxf.insert.x
            w_arial = arial_width(e.dxf.text, h)
            w_ezdxf = fonts.make_font("arial.ttf", cap_height=h, width_factor=1).text_width(e.dxf.text)
            worst[col] = max(worst.get(col, 0), w_arial / room, w_ezdxf / room)
            if w_arial >= room or w_ezdxf >= room:
                problems.append(f"{HEADERS[col]} cell {e.dxf.text!r}: arial {w_arial:.0f} mm, ezdxf/{substitute} {w_ezdxf:.0f} mm, column {room:.0f} mm")
    return f"legend widest cell {max(worst.values(), default=0):.0%} of its column (arial + ezdxf/{substitute})"


def check(dxf_path: pathlib.Path, arial_width) -> int:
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
    legend = check_legend(doc, problems, arial_width)
    status = "OK" if not problems else "FAIL"
    print(f"{status} {dxf_path.name}: ezdxf {ezdxf.__version__}, DXF {doc.dxfversion}, {len(outlines)} outlines, {len(expected)} items, {legend}")
    for p in problems:
        print(f"  - {p}")
    return 0 if not problems else 1


def main() -> int:
    args = sys.argv[1:]
    font = LIBERATION
    if "--font" in args:
        i = args.index("--font")
        font = args[i + 1]
        del args[i : i + 2]
    arial_width = arial_width_fn(font)
    folder = pathlib.Path(args[0] if args else ".")
    files = sorted(folder.glob("*.dxf"))
    if not files:
        print(f"no .dxf in {folder}")
        return 1
    return max(check(f, arial_width) for f in files)


if __name__ == "__main__":
    sys.exit(main())
