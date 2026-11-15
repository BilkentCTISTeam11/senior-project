"""LV-2a: robustness sweep of the floor extractor over SYNTHETIC noise levels. Run:  python3 -I apps/mobile/scripts/lv1/lv2_sweep.py [out.md]

Writes the whole results note (header, tables, constants) to the path when one is given, and prints it. Everything is generated from seeds;
every number describes the SYNTHETIC model of lv2_synth.py and the PROVISIONAL constants of lv2_floor.py. None of it is a calibration result.
"""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


replay = _load("lv1_replay_sweep", "replay.py")
synth = _load("lv2_synth", "lv2_synth.py")

ACCEPT_SCENARIOS = list(synth.SCENARIOS)                       # the acceptance table: every scenario at 8 mm, 5 mm as the second column
BREAK_SCENARIOS = ["flat", "salon", "salon_diag", "rot33", "lroom", "podium", "sunken_mid", "tub", "tray", "sill", "rug", "table", "bed", "stairs",
                   "sofa", "counter", "patches", "ramp", "two", "strip"]
MADS = (4, 6, 8, 10, 12, 15, 20)
SEEDS = (1, 2, 3)
BREAK_SEEDS = (1, 2)


def run_case(name, mad, seed):
    case, noise = synth.scenario(name, mad)
    block, diag = replay.regions_block(synth.build_scan(case, noise, seed))
    sc = synth.score(case, block)
    floor = (block or {}).get("floor")
    sc["measured_noise_mm"] = floor["noiseMad"] * 1000 if floor else None
    sc["expected"] = len(case.truth)
    extra = []
    if floor:
        if case.expect.get("min_below") and floor["belowResolution"] < case.expect["min_below"]:
            extra.append("belowResolution %d (expected >= %d)" % (floor["belowResolution"], case.expect["min_below"]))
        if case.expect.get("levels") and len(floor["levels"]) != case.expect["levels"]:
            extra.append("%d levels (expected %d)" % (len(floor["levels"]), case.expect["levels"]))
        if case.expect.get("min_unknown") and not floor["unknown"]:
            extra.append("no unknown patch")
        if case.expect.get("min_ramps") and not floor["ramps"]:
            extra.append("no ramp")
    elif case.expect or case.truth:
        extra.append("no floor section")
    if extra:
        sc["ok"] = False
        sc["reasons"] = sc["reasons"] + extra
    return sc, diag


def table(rows, head):
    out = ["| " + " | ".join(head) + " |", "|" + "|".join("---" for _ in head) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def _verdict(res):
    bad = next((r for r in res if not r["ok"]), None)
    return "pass" if bad is None else "FAIL: " + "; ".join(bad["reasons"][:2])


def acceptance(names=None, seeds=None):
    """The acceptance table: each scenario at 8 mm model cell noise (the columns) and the verdict at 5 mm."""
    rows = []
    for name in names or ACCEPT_SCENARIOS:
        res = [run_case(name, synth.ACCEPT_MAD, s)[0] for s in seeds or SEEDS]
        res5 = [run_case(name, 5.0, s)[0] for s in seeds or SEEDS]
        exp = res[0]["expected"]
        elev = max((m["elev_err"] for r in res for m in r["matched"]), default=None)
        edge = max((m["edge_err"] for r in res for m in r["matched"] if m["edge_err"] is not None), default=None)
        iou = min((m["iou"] for r in res for m in r["matched"]), default=None)
        conf = sorted({m["confidence"] for r in res for m in r["matched"]})
        clutter = max(r["edge_clutter"] for r in res)
        reported = max(r["edges_reported"] for r in res)
        rows.append((name, "%d/%d" % (min(len(r["matched"]) for r in res), exp), "-" if elev is None else "%.1f" % (elev * 100),
                     "-" if edge is None else "%.1f" % (edge * 100), "-" if iou is None else "%.2f" % iou, ",".join(conf) or "-",
                     "%d reported / %s expected, clutter %d" % (reported, res[0]["edges_expected"], clutter) if res[0]["edges_expected"] is not None else "-",
                     max(r["false_regions"] for r in res), max(r["low_extras"] for r in res), _verdict(res), _verdict(res5)))
    return table(rows, ["scenario", "detected/expected", "max elevation error (cm)", "max edge-end error (cm)", "min IoU", "confidence of matches",
                        "edges", "false MEDIUM/HIGH", "LOW/MEDIUM extras", "result at 8 mm (%d seeds)" % len(seeds or SEEDS), "result at 5 mm"])


def breaking_points(names=None, mads=None, seeds=None):
    rows = []
    for name in names or BREAK_SCENARIOS:
        first, why, measured = None, "", None
        for mad in mads or MADS:
            res = [run_case(name, mad, s)[0] for s in seeds or BREAK_SEEDS]
            bad = [r for r in res if not r["ok"]]
            if bad:
                first, why = mad, "; ".join(bad[0]["reasons"][:2])
                measured = [r["measured_noise_mm"] for r in res if r["measured_noise_mm"]]
                break
        top = (mads or MADS)[-1]
        rows.append((name, "no failure up to %d mm" % top if first is None else "%d mm" % first,
                     "-" if not measured else "%.1f" % (sum(measured) / len(measured)), why or "-"))
    return table(rows, ["scenario", "first failing model cell noise (MAD of cell medians)", "extractor's own noiseMad there (mm)", "first failure"])


def one_factor():
    out = []
    for title, key, values in (("second-pass drift (mm, 30 % of heights)", "drift_mm", (0, 10, 20, 30, 40, 60)),
                               ("dropout (share of cells unobserved)", "dropout", (0.0, 0.1, 0.15, 0.3, 0.5, 0.6, 0.7)),
                               ("plane tilt (mm per m along x)", "tilt_mm_per_m", (0, 2, 5, 10, 20)),
                               ("spatially correlated noise (amplitude, mm)", "corr_amp_mm", (0, 4, 8, 12, 16)),
                               ("riser smear (share of samples between the heights)", "smear", (0.0, 0.1, 0.2, 0.3, 0.5))):
        rows = []
        for v in values:
            res = []
            for s in SEEDS:
                case = synth.CASES["salon"]()
                block = replay.regions_block(synth.build_scan(case, synth.Noise(cell_mad_mm=synth.ACCEPT_MAD, **{key: v}), s))[0]
                res.append(synth.score(case, block))
            worst = max((m["elev_err"] for r in res for m in r["matched"]), default=None)
            iou = min((m["iou"] for r in res for m in r["matched"]), default=0.0)
            rows.append((v, "%d/1" % min(len(r["matched"]) for r in res), "-" if worst is None else "%.1f" % (worst * 100), "%.2f" % iou,
                         max(r["edge_clutter"] for r in res), _verdict(res)))
        out.append("**Salon at 8 mm, %s**\n\n%s" % (title, table(rows, [key, "detected/expected", "max elevation error (cm)", "min IoU", "edge clutter", "result"])))
    return "\n\n".join(out)


EDGE_SCENARIOS = ["salon", "salon_aligned", "salon_diag", "salon_owner", "rot33", "lroom", "podium", "sunken_mid", "tub", "tray", "two", "patches",
                  "table_shadow", "salon_drop15", "salon_drop30", "strip", "strip_drop15", "rot33_drop15", "salon_corr", "salon_smear"]


def edge_clutter_before_after():
    """Reported edges beyond the true ones (summed over scenarios and seeds, 8 mm): with the edge constants of the first LV-2a build
    (window 2 for boundary points, no duplicate suppression, 0.3 m gap, no observed minimum; an emulation by constants, the earlier code is gone)
    and with the current ones."""
    lv2 = replay._lv2_floor()
    old = dict(EDGE_POINT_WINDOW=lv2.EDGE_POINT_WINDOW, EDGE_DUP_M=lv2.EDGE_DUP_M, EDGE_GAP_M=lv2.EDGE_GAP_M, EDGE_MIN_OBSERVED=lv2.EDGE_MIN_OBSERVED)
    before = dict(EDGE_POINT_WINDOW=2, EDGE_DUP_M=0.0, EDGE_GAP_M=0.3, EDGE_MIN_OBSERVED=0.0)

    def total(consts):
        for k, v in consts.items():
            setattr(lv2, k, v)
        try:
            clutter, runs, weak = 0, 0, 0
            for name in EDGE_SCENARIOS:
                for s in SEEDS:
                    case, noise = synth.scenario(name)
                    block = replay.regions_block(synth.build_scan(case, noise, s))[0]
                    sc = synth.score(case, block)
                    clutter += sc["edge_clutter"]
                    weak += sum(1 for r in block["floor"]["regions"] for e in r["edges"] if e["observed"] < 0.3)
                    runs += 1
            return clutter, weak, runs
        finally:
            for k, v in old.items():
                setattr(lv2, k, v)
    b, a = total(before), total(old)
    return table([("first-build edge constants (emulated)", b[0], b[2]), ("current", a[0], a[2])],
                 ["edge rules", "extra edges (beyond the true ones)", "runs (%d scenarios x %d seeds)" % (len(EDGE_SCENARIOS), len(SEEDS))])


def pit_boundary():
    """A sunken patch of growing size in the 5.4 x 3.6 m room (0.18 m deep, 8 mm noise): where a pit becomes the base."""
    rows = []
    for w, d in ((1.0, 1.0), (1.4, 1.2), (1.6, 1.5), (1.8, 1.6), (2.0, 1.8), (2.4, 2.0), (3.0, 2.0), (3.6, 2.4)):
        res = []
        for s in SEEDS:
            case = synth._sunken("p", (1.0, 0.6, 1.0 + w, 0.6 + d), pit=True)
            block = replay.regions_block(synth.build_scan(case, synth.Noise(cell_mad_mm=synth.ACCEPT_MAD), s))[0]
            f = block["floor"]
            res.append("pit" if f["regions"] and f["regions"][0]["kind"] == "pit" else "base (rebased)")
        rows.append(("%.1f x %.1f" % (w, d), "%.2f" % (w * d), "%.0f %%" % (100 * w * d / (5.4 * 3.6)), " / ".join(res)))
    return table(rows, ["patch (m)", "area (m2)", "share of the room", "result per seed"])


def stair_margin():
    """Where the narrow-flight rejection flips: straight flight, 8 treads of 0.25 m going and the given width, regions found over the seeds,
    with the mixed-cell half weighting of this implementation (MIXED_CELL_AREA 0.5) and with the literal 'cells hold' of the spec (1.0)."""
    lv2 = replay._lv2_floor()
    rows = []
    for width in (0.8, 0.9, 1.0, 1.1, 1.2, 1.3):
        cells = ["%.3f" % (width * 0.25)]
        for weight in (0.5, 1.0):
            old, lv2.MIXED_CELL_AREA = lv2.MIXED_CELL_AREA, weight
            try:
                counts = []
                for seed in SEEDS:
                    case = synth.case_stairs(width=width, going=0.25)
                    block, _ = replay.regions_block(synth.build_scan(case, synth.Noise(cell_mad_mm=5.0), seed))
                    regs = block["floor"]["regions"]
                    counts.append("%d (%d MEDIUM/HIGH)" % (len(regs), sum(r["confidence"] != "LOW" for r in regs)))
                cells.append(" / ".join(counts))
            finally:
                lv2.MIXED_CELL_AREA = old
        rows.append((width,) + tuple(cells))
    return table(rows, ["tread width (m)", "tread area (m2)", "regions per seed, half weighting (this code)", "regions per seed, literal 'cells hold' (spec)"])


def constants_table():
    """The constants these results used, name = value and its comment, read from the source block of lv2_floor.py."""
    lv2 = replay._lv2_floor()
    with open(os.path.join(HERE, "lv2_floor.py"), encoding="utf-8") as f:
        block = f.read().split("# ---- constants")[1].split("_N8 =")[0]
    rows = []
    for line in block.splitlines():
        if line and line[0].isupper() and " = " in line:
            code, _, note = line.partition("#")
            rows.append(("`%s`" % code.strip(), note.strip().replace("LV-2a: provisional ", "").replace("|", "/")))
    assert len(rows) >= 50
    return table(rows, ["constant = value", "controls (spec section, or LV-2a when the spec gives no number)"])


HEADER = """**SYNTHETIC results: they say nothing about the phone.** Every grid below was generated by code from a seed and read by the extractor with
its **provisional** thresholds. No real scan exists yet, no number here is a calibration result and none sets a dagger value.

# LV-2a: synthetic results of the floor extractor

Files: `apps/mobile/scripts/lv1/lv2_floor.py` (extractor), `lv2_synth.py` (generator and scorer), `lv2_sweep.py` (this note), `test_lv2_floor.py`.
Regenerate this whole file: `python3 -I apps/mobile/scripts/lv1/lv2_sweep.py docs/tasks/mobile/LV-2a-synthetic-results.md` (several minutes).
Unit tests: `python3 -I -m unittest discover -s apps/mobile/scripts/lv1 -p 'test_*.py'`.

## Model

- Rooms: 5.4 x 3.6 m rectangle (cell lattice 17 degrees to it), the same turned 33 degrees with the lattice at 12 degrees (`rot33`, no axis
  alignment anywhere), an L room, a 2.6 x 2.2 m bathroom. Floor polygon with a yaw in its transform; 4 x 4 sub-samples per cell so edge cells
  hold both heights in proportion to area; cells just beyond a wall line continue the nearest floor.
- Per cell: 10-60 samples (2 % of cells 1-2 samples), a 24-height reservoir (Int16 mm), median and MAD columns, the LV-1c mode split
  (`mixedUp`) through a Python mirror of `levelModeSplit`.
- Noise: "model cell noise" is the MAD of the per-cell bias (cell medians about the truth); per-height scatter 1.5 x the bias sigma (at least
  5 mm). **The acceptance table runs at 8 mm**, 5 mm is its second column. Optional: 1 % (default) to 70 % dropout, second-pass drift, plane
  tilt, **spatially correlated bias** (four plane waves of 1.5-3 m, `corr_amp_mm`), **riser smear** (samples between the two heights of an
  edge cell), unobserved patches and occlusion shadows behind furniture.
- Success of a scenario: every expected region found with elevation error <= 3 cm, IoU >= 0.85 (5 cm raster, truth clipped to the room),
  step-edge ends <= 10 cm of the truth ends, **edge clutter 0** (reported edges not more than the true ones, none observed < 0.3), no unexpected
  MEDIUM or HIGH region, and for the false-positive cases the expected levels and `belowResolution`. Furniture without a footprint
  (`sofa`, `bench`) passes when it is at most MEDIUM.

"""

KNOWN_LIMITS = """## Known limits

- **Edge clutter** (review B1). The first build reported ragged-edge notches and unobserved holes as extra "edges" (see the before/after
  table). Now an edge needs an observed cell of the other level next to the boundary, collinear pieces across a gap (up to 1 m) are one edge
  whose `observed` carries the gap, second rows of boundary points beside an accepted line are the same edge, edges are ordered by observed
  x length and those observed on less than 0.3 of their length are dropped (the best one is kept, flagged in the diagnostics, when none is
  left). The 'before' column is an emulation by constants of the first build's rules, not the old code.
- **Pits** (B2). A level lower than the dominant floor is the base only with >= 30 % of the observed floor or >= 3.0 m2; otherwise it is a
  pit (`kind: "pit"`, negative elevation, at most MEDIUM). The boundary blurs by about 0.5 m2 around 3.0 m2 because the area is measured from
  usable cells (pit boundary table). A sunken room section keeps the old result (base lowered, ring with a hole).
- **Confidence caps** (B3). No HIGH above 0.40 m; at most MEDIUM for a region under 1.0 m wide that touches at most one wall (touch = 0.6 m of
  outline within 10 cm of a wall); above 0.60 m a region is LOW and `kind: "tooHighForFloor"`; a stair run is LOW with `stairRun`. What still
  passes: a 0.40-0.45 m low bench or sofa without a footprint reaches MEDIUM (the grid alone cannot call it furniture); a stair flight whose
  treads are under 0.25 m2 of cells simply produces no regions, and a run broken by a missing tread (two missing in a row) is not detected.
- **Correlated vs white noise.** The first tables used white per-cell bias. With bias correlated over 1.5-3 m (amplitude table) the salon
  result does not change (elevation error 0.2 cm, IoU 0.98 up to a 16 mm amplitude), but the first noise estimate, from neighbour differences,
  is blind to it: on a flat room at 5 mm it reads 5.7 mm at every amplitude, while the reported `noiseMad` grows 6.0 / 7.0 / 9.0 mm at
  amplitude 0 / 8 / 16. The level separation, join window and below-resolution threshold use the first estimate, so they are too tight when real
  noise is correlated. Real noise correlation is unknown until LV-1.
- **`belowResolution`** counts coherent cell patches under the detectable minimum (a 3 x 3 median offset between max(8 mm, 2 x noiseMad) and
  the level separation), not physical features: a rug may count 3, a sill 1. It is lost once the offset falls under the noise threshold.
- **`riser`** is not measured (the grid holds no near-vertical samples): always null.
- The break points come from this generator's coupling of per-height and per-cell scatter against the 15 mm cell limit; they say nothing
  about the phone. Cases that "pass" beyond 15-20 mm pass only because nothing is found (vacuous).
- Dropout above 50 % (IoU 0.70 at 60 %) and a second-pass drift of 40 mm or more (IoU 0.84) take the salon under the acceptance IoU at 8 mm.

"""


def main(argv):
    text = (HEADER + "## Tables\n\n### Acceptance at 8 mm model cell noise (5 mm verdict in the last column), %d seeds\n\n%s\n\n"
            "### Where each scenario starts failing (cell noise sweep %s mm, %d seeds)\n\n%s\n\n### One-factor sweeps (salon at 8 mm)\n\n%s\n\n"
            "### Edge clutter before and after (8 mm, %d scenarios)\n\n%s\n\n### Where a pit becomes the base (sunken patch, 8 mm)\n\n%s\n\n"
            "### Margin of the narrow-stair rejection (straight flight, 0.25 m going, 5 mm)\n\n%s\n\n%s"
            "## Constants these results used (all provisional; the spec's dagger values are decided in LV-1)\n\n%s\n"
            % (len(SEEDS), acceptance(), list(MADS), len(BREAK_SEEDS), breaking_points(), one_factor(), len(EDGE_SCENARIOS), edge_clutter_before_after(),
               pit_boundary(), stair_margin(), KNOWN_LIMITS, constants_table()))
    print(text)
    if argv:
        with open(argv[0], "w", encoding="utf-8") as f:
            f.write(text)


if __name__ == "__main__":
    main(sys.argv[1:])
