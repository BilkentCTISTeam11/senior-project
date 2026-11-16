# LV-1c — Grid additions and the stair probe run (LV-6p) (spec)

Status: rev 2, 2026-11-13 (software-architect review applied, §8; the owner approved coding it: "kodla"). The LV window's part of `LV-6-stair-evidence.md` (rev 4, RoomPlan window, PR #143:
§4, §8, §9) and the DEBUG additions that LV-2 §7 and LV-5a §3 ask for, so that **one native build** serves the LV-1
run, the stair probe and the later offline steps. DEBUG only; nothing here reaches Release or the server. Specs only
until the owner says otherwise.

## 1. Why now

The LV-1 code is on main but the owner has not scanned yet, and the phone needs a new native build anyway. Three
gaps in what the grid records would force a second round of scans:

1. **Mixed cells.** One reservoir per cell and direction; only its median and MAD are serialized. A cell that saw
   two heights (a tread and the floor under an open flight, a nosing, a table over the floor, a drifted second pass)
   is unusable offline, although the 24 raw heights were in memory.
2. **Slopes.** The down class ends at 15° of tilt; a steeper ceiling face is stored nowhere. The owner's tray
   ceiling has a sloped edge.
3. **No stair case** in LV-1's run plan, and `replay.py` reads walls only, not RoomPlan's boxes.

## 2. Native additions (`LevelGridMath.swift`, `RoomFrameProbe.swift`; DEBUG)

### 2.1 Two modes per mixed cell

- At serialization, for each direction of a cell whose reservoir MAD is over 8 mm and holds ≥ 8 heights: the split
  of the sorted heights that maximises the between-class variance (one pass). It is a **mixed cell** when both sides
  hold ≥ 4 heights, their medians differ by ≥ 20 mm, and that gap is ≥ 6 × the larger of the two sides' MADs (at
  least 3 mm): two halves of one wide, noisy spread have a gap of only about four MADs and must not pass as two
  surfaces. The low thresholds are deliberate: a tread seen from the foot and again on the walk-up with 2–4 cm of
  drift must come out as two modes, not as an unusable cell (found on a synthetic walk-up: a 36 mm drift lost
  almost every cell under the first thresholds of 15 mm and 40 mm).
- A cell with a mixed entry is always read through its modes, never through its single median.
- Serialized sparsely (single-mode cells cost nothing): `grid.mixedUp` and `grid.mixedDown`, each
  `{row: [...], lowMm: [...], lowMadMm: [...], lowN: [...], highMm: [...], highMadMm: [...], highN: [...]}` where
  `row` indexes the cell columns and `N` counts reservoir heights (the cell's `upCount` scales them).
- The existing columns do not change, so an old replay still reads a new scan.
- `row` is the index into the **final kept key list of that build attempt** (the serializer may build twice, the
  second time without cells under 3 samples); the sparse sections are built inside `build`, never before it.
- This split is the single definition (`levelModeSplit`, a pure function): LV-2 and LV-6 use it in Swift on the raw
  reservoir and in Python on these sections, so both see the same modes. A mode is **usable** as a cell height
  when its scaled count (`N` / reservoir size × the cell's count) is ≥ 3† and its MAD is within the limit.

### 2.2 Slope class

- A sample whose normal faces down with a tilt of 15°–75° from straight down goes to a third per-cell record:
  count, a 24-height reservoir, the sum of tilts, and the sums of sin and cos of the normal's horizontal azimuth.
  No height condition during the scan (the floor is not known yet); the ceiling band is applied offline.
- Allocated lazily: the count and sums from the first sample, the height reservoir from the **third** (depth normals
  at a 4 px baseline are noisy, and many cells will collect one or two stray slope samples; they cost 16 bytes, not
  a reservoir). Serialized sparsely as `grid.slope {row, count, medianMm, madMm, tiltDeciDeg, azimuthDeg}` for cells
  with ≥ 5 slope samples (so the median stands on at least three heights). Azimuth is `atan2(n.x, n.z)` of the
  normal's horizontal part: 0° is +Z, +90° is +X, in (−180°, 180°].
- A slope sample in a cell with no up or down sample creates the cell (counted against the same 120 000 cap), but
  only while the grid is under 80 % of the cap, so slopes cannot crowd out floor and ceiling cells.
- `LevelGridCell.total` includes the slope count, and the range and incidence sums include slope samples; a
  slope-only cell therefore has finite means (today's serializer divides by `total` and would write NaN). `rangeCm`
  and `incidenceDeg` are thus means over all classes of the cell, as they already were over up and down.
- The three sections are always present in a new grid (empty when nothing qualifies), so replay can tell a new scan
  from an old one. A slope sample refused by the 80 % rule is counted (`gridStats.slopeSamplesRefused`).
- The run reports the prevalence (`slopeSamples`, cells with ≥ 5) so the memory and the 4 MB cap are judged on
  measured numbers.
- `gridStats` gains `slopeSamples`; the `downTilt` histogram is unchanged.

### 2.3 Limits and guards

- The 4 MB grid cap counts the new sections. Drop order: all cells with sections → cells with ≥ 3 samples with
  sections → those cells with the three sections **emptied** (`gridSectionsDropped: true`, `mixedCells` 0) → the
  grid is dropped. The sections can therefore never cost a grid that would have fitted without them. `gridBytes`
  stays measured on the real JSON.
- Memory: the slope reservoirs are bounded by the cell cap; the footprint gate G-C (150 MB) is re-read on the run.
- Cost: classification adds one branch per sample; `processMs` p95 stays under G-C's 15 ms or the slope class is
  put behind the setup `level2` only.
- `probe.level` (the JS summary) gains two numbers, `mixedCells` and `slopeCells`, and one boolean,
  `gridSectionsDropped`. Whitelist and contract tests updated. No strings, no per-cell values across the bridge.
- Measured on synthetic data (independent review, 100 000 draws of 24 heights): a flat but noisy surface reads as
  mixed in 0.02 % of cells at σ 8 mm, 0.8 % at 12 mm, 1.9 % at 15 mm and about 3 % from 20 mm up. The two modes of
  such a cell lie within about one σ of the truth, inside the level tolerance of the extractors; the run reports
  the real share on the flat floor (false-step room).
- Release guard: `mixedUp`, `mixedDown`, `slopeSamples`, `slopeCells`, `mixedCells`, `levelModeSplit` join the
  names that must be absent from a Release object.
- Retention is the raw scan's (last 10 scans, 14 days, deletable in Ayarlar → Ham taramalar), on the owner's phone.

## 3. `replay.py` (stdlib only, run with `python3 -I`)

- **Objects loader**: RoomPlan boxes from the raw scan (category, transform, dimensions), in the processed frame.
- **Mixed and slope sections** read into the cell table (`upLow`, `upHigh`, `slope…`); absent on old scans.
- **`--stairs`**: LV-6 §4 as written there (ROI from the `stairs` boxes of 0.5 m and more, cells, levels, patches
  with hulls), then a report per scan: patches by elevation, the ladder LV-6 §5.1 finds, mean interior riser,
  counted / derived / ambiguous, going by centre and by nosing edge, mixed share per flight box before and after
  the split, MAD against incidence, the fit numbers, and the differences to a tape file given with `--tape`.
  `--patches-out` writes the patch JSON (numbers only) that becomes an engine fixture.
- Tape file: a small JSON the LV window writes from the owner's numbers (risers, goings, widths, winders); it holds
  measurements of the stair only.
- `test_replay.py`: a synthetic straight flight, a U with a landing, a flight over a visible floor (mixed cells),
  a walk-up with 2 cm drift.
- `--regions` (LV-2a) and `--ceiling` (LV-5a) are later parts and reuse the loaders.

## 4. Run plan (replaces the table of `LV-1-calibration-capture.md` §6)

Single-room capture, detector off, phone cool at the start; the RoomPlan window freezes `apps/mobile/src` saves and
dist rebuilds for the whole session. Raw files go to the owner's `~/Downloads` by AirDrop.

| # | Case | Setup | Scans | Tape needed |
|---|---|---|---|---|
| L0 | The three setups are listed in the developer menu | — | — | — |
| L1–L3 | Salon (golden): raised kitchen side 30 cm, tray ceiling with a sloped edge; look up along the walls for 20–30 s in each | `level2` | 3 | step line ends in cm from a named corner; frame border width; slope run; ceiling height in the middle |
| L4 | Salon, comparison with LV-0b | `level4` | 1 | — |
| L5–L6 | False-step room: flat floor, a door sill, a sofa | `level2` | 2 | — |
| L7 | Glossy or dark floor, any room | `level2` | 1 | — |
| S1–S2 | Stair hall (floor 1 → 2), from the foot only | `level2` | 2 | LV-6 §9 protocol, once |
| S3–S4 | Stair hall, walking up to the top while scanning | `level2` | 2 | — |
| S5 | Stair hall, walking up, the upper landing kept in view at the end | `level2` | 1 | — |
| S6 | Stair hall, from the foot | `level4` | 1 | — |
| S7 | Stair hall, walking up | `level4` | 1 | — |

- 14 scans, about an hour with pauses to let the phone cool to `nominal` between scans.
- Minimum useful set when time is short: L1–L3, L5, S1, S3, S5.
- Already taped: the 15 risers of each flight (305.5, 290.5, 296.5 cm). Still needed for the stair: going on each
  straight tread, nosing projection and slab depth of one tread, width at three places, each winder at the walking
  line and at 15 cm from the inner edge, the column, the hall's interior dimensions, finishes at foot and top.
- For each scan the owner notes: finished normally or not, and how warm the phone was.

## 5. Results documents

- `LV-1-calibration.md`: gates G-R, G-N, G-S, G-F, G-C, G-V (LV-1 spec §7), the chosen stride and placement.
- `LV-6p-results.md`: the nine questions of LV-6 §8 and the gates of its §9, with the † values, sent to the RoomPlan
  window with the patch fixtures.
- Only scans that pass G-R and G-N are read for LV-6p.

## 6. Tests (before the build)

- Swift host tests: the split (bimodal, unimodal, short reservoir, equal halves), sparse sections and their byte
  accounting, slope classification at 14°, 16°, 74°, 76°, azimuth mean across the ±180° wrap, a slope-only cell,
  the cap with slope cells, sanitising of non-finite values.
- Bridge and contract tests: the two new numbers, nothing else.
- Release guard test with the new names.
- Full mobile Jest, `tsc`, the release guards before the commit; a new Swift file would need `pod install`, so the
  additions stay in the existing files.

## 7. Out of scope

The extractors themselves (LV-2, LV-5a, LV-6b), any production sampling, home capture (LV-7p), uploading anything.

## 8. Review record (rev 1 → rev 2, software architect)

1. Slope-only cells divided by a zero `total` → `total` and the sums include slope samples (§2.2).
2. Sparse `row` must index the final kept list of each build attempt (§2.1).
3. Slope-class noise at a 4 px baseline → lazy reservoir from the third sample, 80 % rule, prevalence reported
   (§2.2).
4. LV-2 §7 defined a different split → this section is the single definition, shared by Swift and Python (§2.1).

Found while building (2026-11-13): the first split gates (MAD 15 mm, gap 40 mm) lost a drifted second pass →
8 mm, 20 mm and a bimodality factor; slope cells serialized from 5 samples; the sections can no longer cost the
grid; a slope-only cell is a row with zero up and down counts. Independent code reviews of the Swift/JS diff (no
blocking finding) and of `replay.py` (one: a partial `fit` the schema rejects) are applied.
