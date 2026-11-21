"""LV-2b parity fixtures: runs the Python floor extractor (scripts/lv1/lv2_floor.py through replay.regions_block) on SYNTHETIC grids of
lv2_synth.py and writes, per case, the exact inputs the extractor was called with and the block it returned, as one JSON file, for
LevelExtractorTests.swift. Nothing real: every grid is generated from a seed; the output goes to a folder the caller names (a scratch
folder such as $TMPDIR/lv2b-fixtures), never into the repo.

Real scans (private, owner's own): `--scan <raw-scan.json>` (repeatable) adds a case named real0, real1, ... whose fixture is written to <out-dir> only (a scratch
folder, never the repo); the case holds per-cell data, so delete the folder afterwards.

Usage: python3 -I -B LevelExtractorParityGen.py <out-dir> [--all] [--seeds N] [--scan <raw-scan.json> ...] [--refine]   (--all: every acceptance scenario; --seeds: N seeds per case;
--refine: the real scans run with the depth refine forced, the third alignment candidate, as `replay.py --refine` does)
(-B keeps __pycache__ out of scripts/lv1; the modules are loaded by path.)
"""
import importlib.util
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
LV1 = os.path.normpath(os.path.join(HERE, "..", "..", "..", "scripts", "lv1"))
sys.dont_write_bytecode = True


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(LV1, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


replay = load("replay")
synth = load("lv2_synth")
lv2 = replay._lv2_floor()

# The acceptance cases of lv2_synth.SCENARIOS (8 mm cell noise) that cover LV-2 section 9 plus the Rev 4 / Rev 6 cases; step_* run at 8 mm.
CURATED = ["flat", "salon", "salon_diag", "salon_aligned", "salon_owner", "step_band", "rot33", "lroom", "podium", "sunken_mid", "sunken_small",
           "tub", "ramp", "two", "patches", "table_shadow", "sill", "rug", "table", "table_fp", "bed_fp", "stairs", "stairs_wide", "sofa_fp",
           "strip", "stairs_11"]
STEP_CASES = ["step_hidden", "step_hidden_short", "step_stopped", "step_bent", "step_tread", "poor_fit", "box", "platform45", "sunken_big",
              # Rev 8: edges snapped to an obstacle face and ended on a wall stub / stairs box / column
              "stub_edge", "stub_edge_plain", "stub_stairs", "stub_flat", "stub_rot", "stub_column", "stub_far", "stub_stopped", "stub_short", "stub_furniture",
              "stub_11", "stub_13", "stub_tread_in", "stub_tread_out", "stub_l1"]
# Rev 8: the same case with every stairs box flagged (the flag has no producer in the raw scan: set on the extractor's objects here)
FLAGGED = [("stub_stairs", "vetoed"), ("stub_stairs", "suggested"), ("stub_edge", "vetoed")]


def pt(p):
    return [float(p[0]), float(p[1])]


def cell_row(k, row):
    def mode(m):
        return None if m is None else [m[0], m[1], m[2]]
    return [k[0], k[1], row.get("upCount"), row.get("upMedianMm"), row.get("upMadMm"), mode(row.get("upLow")), mode(row.get("upHigh"))]


def run_case(name, case, noise, seed=1, raw=None, flag=None, refine=None):
    raw = synth.build_scan(case, noise, seed) if raw is None else raw
    cap = {"extract": None, "gates": []}
    orig_extract, orig_gate = lv2.extract, lv2.alignment_gate

    def extract(*args):
        if flag:
            args = args[:5] + ([dict(o, **({flag: True} if o.get("category") == "stairs" else {})) for o in args[5]],) + args[6:]
        cap["extract"] = args
        return orig_extract(*args)

    def gate(walls, geometry=None, matched_fraction=None, normal_span=None):
        res = orig_gate(walls, geometry, matched_fraction, normal_span)
        cap["gates"].append({"walls": walls, "geometry": None if geometry is None else {str(k): [pt(v[0]), pt(v[1])] for k, v in geometry.items()},
                             "matched": matched_fraction, "span": normal_span, "result": json.loads(json.dumps(res))})
        return res
    lv2.extract, lv2.alignment_gate = extract, gate
    try:
        block, diag = replay.regions_block(raw, refine)
    finally:
        lv2.extract, lv2.alignment_gate = orig_extract, orig_gate
    cells, cell, xf, poly, walls, objects, align, sampling = cap["extract"]
    return {
        "name": name, "cell": cell, "cells": [cell_row(k, r) for k, r in cells.items()],
        "xf": None if xf is None else {"yaw": xf.yaw, "tx": xf.tx, "tz": xf.tz},
        "poly": None if poly is None else [pt(p) for p in poly], "walls": [[pt(a), pt(b)] for a, b in walls],
        "objects": [{"category": o.get("category"), "centre": pt(o["centre"]), "height": o["dims"][1], "rect": [pt(p) for p in o["rect"]],
                     "top": o.get("y1"), "vetoed": bool(o.get("vetoed")), "suggested": bool(o.get("suggested"))} for o in objects],
        "align": align, "sampling": sampling, "block": block,
        "diag": {"levelsMm": diag.get("levels_mm"), "baseMm": diag.get("base_mm"), "noiseMm": diag.get("noise_mm"), "joinMm": diag.get("join_mm"),
                 "lowRules": [r["lowRules"] for r in diag["regions"]], "caps": [r["caps"] for r in diag["regions"]], "obstacles": diag.get("obstacles")},
    }, cap["gates"]


def main(argv):
    if not argv or argv[0].startswith("--"):
        raise SystemExit("usage: LevelExtractorParityGen.py <out-dir> [--all] [--seeds N]")
    out_dir = argv[0]
    os.makedirs(out_dir, exist_ok=True)
    names = [n for n in synth.SCENARIOS] if "--all" in argv else CURATED
    if "--scan" in argv and "--all" not in argv:
        names = []     # real scans only (plus the hand-made gate calls)
    seeds = int(argv[argv.index("--seeds") + 1]) if "--seeds" in argv else 1
    cases, gates = [], []
    for seed in range(1, seeds + 1):
        for n in names:
            t = time.time()
            case, noise = synth.scenario(n)
            c, g = run_case(n if seed == 1 else "%s#%d" % (n, seed), case, noise, seed)
            cases.append(c)
            gates += g
            print("%-18s %5.1f s  regions %d" % (c["name"], time.time() - t, len((c["block"] or {}).get("floor", {}).get("regions", []))), flush=True)
        for n in (STEP_CASES if names else []):
            t = time.time()
            c, g = run_case(n if seed == 1 else "%s#%d" % (n, seed), synth.CASES[n](), synth.Noise(cell_mad_mm=8.0), seed)
            cases.append(c)
            gates += g
            print("%-18s %5.1f s  regions %d" % (c["name"], time.time() - t, len((c["block"] or {}).get("floor", {}).get("regions", []))), flush=True)
    for n, flag in (FLAGGED if names else []):
        t = time.time()
        c, g = run_case("%s+%s" % (n, flag), synth.CASES[n](), synth.Noise(cell_mad_mm=8.0), 1, flag=flag)
        cases.append(c)
        gates += g
        print("%-18s %5.1f s  regions %d" % (c["name"], time.time() - t, len((c["block"] or {}).get("floor", {}).get("regions", []))), flush=True)
    for i, path in enumerate(a for k, a in enumerate(argv) if k and argv[k - 1] == "--scan"):
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        raw = raw.get("result", raw) if "probe" not in raw and isinstance(raw.get("result"), dict) else raw
        t = time.time()
        c, g = run_case("real%d" % i, None, None, 1, raw, refine=True if "--refine" in argv else None)
        cases.append(c)
        gates += g
        print("%-18s %5.1f s  regions %d" % (c["name"], time.time() - t, len((c["block"] or {}).get("floor", {}).get("regions", []))), flush=True)
    # alignment gate: the calls of the cases above plus hand-made ones (outliers, small, unmeasured, an alias partner, no inlier, no geometry)
    square = {"0": [[0, 0], [5, 0]], "1": [[5, 0], [5, 3]], "2": [[5, 3], [0, 3]], "3": [[0, 3], [0, 0]], "4": [[0, 1.3], [5, 1.3]]}
    geo = {int(k): (tuple(v[0]), tuple(v[1])) for k, v in square.items()}
    hand = [
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 1, "matched": 800, "peakCm": -1.0, "madCm": 1.2},
          {"id": 2, "matched": 700, "peakCm": 2.0, "madCm": 2.0}, {"id": 3, "matched": 150, "peakCm": 9.0, "madCm": 1.0}], geo, 0.8, None),
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 1, "matched": 2100, "peakCm": 130.0, "madCm": 1.2},
          {"id": 2, "matched": 700, "peakCm": 2.0, "madCm": 5.0}, {"id": 3, "matched": 300, "peakCm": None, "madCm": None}], geo, 0.7, None),
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 2, "matched": 700, "peakCm": -0.4, "madCm": 1.0}], geo, 0.9, None),
        ([{"id": 0, "matched": 900, "peakCm": 6.0, "madCm": 1.0}], geo, 0.9, None),
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 1, "matched": 900, "peakCm": 0.9, "madCm": 1.0}], None, 0.9, 89.0),
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 1, "matched": 900, "peakCm": 0.9, "madCm": 1.0}], None, 0.3, 89.0),
        ([{"id": 0, "matched": 900, "peakCm": 0.5, "madCm": 1.0}, {"id": 1, "matched": 900, "peakCm": 0.9, "madCm": 1.0}], None, 0.9, 20.0),
        ([], None, None, None),
    ]
    for walls, g, matched, span in hand:
        res = lv2.alignment_gate(walls, g, matched, span)
        gates.append({"walls": walls, "geometry": None if g is None else {str(k): [pt(v[0]), pt(v[1])] for k, v in g.items()}, "matched": matched, "span": span, "result": res})
    consts = {n: float(getattr(lv2, n)) for n in lv2.CONSTANT_NAMES if isinstance(getattr(lv2, n), (int, float)) and not isinstance(getattr(lv2, n), bool)}
    path = os.path.join(out_dir, "lv2b-fixtures.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"constants": consts, "cases": cases, "gates": gates}, f, allow_nan=False)
    print("wrote %s (%d cases, %d gate calls)" % (path, len(cases), len(gates)))


if __name__ == "__main__":
    main(sys.argv[1:])
