# LV-6 — Stair evidence from depth (spec)

Status: rev 5, 2026-11-13 (LV-6a part 1, schema and engine, is built; §12 lists what the build settled). Rev 1 was reviewed by a software architect ("rework") and a building architect
("do not approve until going, winders and wording are corrected"); rev 2 applied both; the software architect's second
pass ("approve with changes") is applied in rev 3; the LV (kot-plan) window's review against the grid code is applied
in rev 4 (§12). Written by the RoomPlan window at the owner's request. Ownership agreed with the LV window: LV-6a and
LV-6e in the RoomPlan window; LV-6p, 6b and 6c in the LV window.

## Why

Owner, 2026-11-13, on the 15 cm tread depth that "Taramadaki merdivene oturt" proposes for his stair:
"15 cm basamak payından emin olamadım. Normalde RoomPlan'de LiDAR ile ... kot-plan tarafında algılaması gerekirdi
merdivenin boyutlarını."

- RoomPlan reports a stair only as `stairs` boxes. A box has no steps: the riser count, the riser height and the
  going are **not measured** by anything today.
- `stairFromScan.ts` therefore guesses. The riser count is the draft's (else `rise / 0.17`), the tread depth comes from
  the boxes' spans, and a winder turn in a short hall falls back to the editor minimum of 0.15 m, marked
  `TREAD_ESTIMATED` since d5792214. 15 cm is the editor's floor, not a plausible reading: with 21.7 cm risers it
  means 2a + b = 58 and a 55° pitch.
- The same boxes read as a U at 15 risers and are refused at 19 (`__fixtures__/evimStairBoxes.json`). The reading is
  only as good as the riser count the person already typed.
- LV-0b showed that back-projected high-confidence depth reads a 30 cm floor step as 28–30 cm (2 cm bins). A stair is
  a sequence of such steps. LV-6 measures them and hands the numbers to the stair reading.

Part of the LV plan (`LV-00-plan.md`, row "LV-6 stairs evidence", rule "Single level change vs stairs"). The plan's
item 5 said "riser count and type stay user choices". The owner's words change that for the **count and sizes in a
suggestion**. The **type** and everything the person edits stay theirs. A saved stair the person made is never
changed by evidence; the only entry points are the editor's button and the capture seed (§5.5).

## 0. Terms (as-built survey usage)

- **Riser height** (rıht): vertical distance between two consecutive tread tops.
- **Going** (basamak genişliği, iz düşümü): horizontal distance between consecutive riser faces = distance between
  consecutive nosing lines. This is what `StairParams.treadDepth` holds (the layout's treads are "no nosing").
- **Visible depth**: what a top-down view sees of one tread top. The nosing of the tread above hides the back of the
  tread below, so the visible depth is about the going, shifted forward by the nosing. It is **not** the tread slab
  depth and is never shown as a size.
- **Nosing projection, tread slab depth, open or closed risers, stringers, railings, the well's column, headroom,
  landing depth**: not measured by LV-6. The spec and the UI say "ölçülmedi" for them, never a number.
- **Walking line**: for a stair under about 1 m wide, the middle of the width. A winder's going is defined there.
  LV-6 never measures a winder's going (§6).
- **Total rise**: finished floor to finished floor at the stair. In the product it is the home's level difference,
  which comes from separately scanned rooms; it can be several cm off.

## 1. Current state (verified, main 59a93340 + d5792214)

**What exists**
- Sampler and grid, **DEBUG only** (`apps/mobile/modules/capabilities/ios/LevelGridMath.swift`, whole file
  `#if DEBUG`): `LevelGrid`, 5 cm cells keyed in the ARKit session frame; per cell a 24-sample reservoir of up-facing
  heights (Int16 mm) with median and MAD, a count, range and incidence. Cap 120 000 cells (about 42 MB). Filled from
  `RoomFrameTap` at 2 Hz (1 Hz at thermal `fair`), only in the DEBUG setups `level2/3/4`.
- Placement: `probe.level.placement {floorYProcessed, floorYSession, cell, liveToProcessed}` (one rigid fit per
  scan) and `verticalCheck.floorDeltaCm`. `levelBridgeCopy` strips the grid before JS; the grid stays in the raw scan
  on the phone (owner decision 3 of the plan).
- Offline replay: `apps/mobile/scripts/lv1/replay.py` reads a raw scan's `probe.level.grid`, applies the transform,
  finds levels by KDE and components.
- Stairs boxes: RoomPlan `stairs` → `structure.stairs` in `document.capturedObjects` (stored room frame: the
  normalizer applies `meta.frame {rotation, minX, minZ}`) → home read `room.stairObjects` (`homes.service.ts:174-195`:
  category filter, invisible and invalid dropped, capped at 12) → `stairSuggestionForSpace`.
- Engine input: `StairScanEvidence {riserHeights?, treadDepths?, totalRise?, observed}`. With `observed`,
  `totalRise` replaces the rise inside the reading when it differs by more than 3 cm, and `riserHeights.length`
  becomes the riser count (`stairFromScan.ts`, step 6). The heights themselves and `treadDepths` are read nowhere.
  **No caller passes evidence**; `StairScanSpace` and `stairSuggestionForSpace` have no evidence parameter. The seed
  (`stairSeed.ts`) calls the reading without a draft.

**What does not exist**
- No extractor: nothing finds patches, treads or risers in the grid. No `CaptureResultV2.architecture`.
- No depth sampling outside DEBUG (LV-2 not started). Home capture has no probe path (`homeUploader.ts` passes
  `level: null`).
- LV-1's device run is not recorded (`LV-1-calibration.md` does not exist) and its run plan has **no stair case**.
  Registration, noise and scale on a stair are unknown.
- No recorded depth or grid fixture in the repo.
- LV-00 decision 4 (consent text for uploading derived level geometry) is open.

## 2. What can be measured

A stair scanned from its hall shows the phone the tread tops it can look down on: the lower ones from the foot, more
when the person walks up while scanning. Each is a small horizontal patch at one height.

| Quantity | How | Status after LV-6 |
|---|---|---|
| Tread elevations | height clusters of up-facing cells in the stair's area | measured |
| Riser height (mean, interior risers) | spacing of the tread elevations | measured, "≈" |
| Riser count | counted when floor, every tread and the top are seen in one scan; else derived from the home's rise, only when exactly one count is possible (§5.2) | counted, or derived and said so, or not offered |
| Going of a straight flight | spacing of consecutive nosing lines along the run, 5 or more treads | measured, "≈" |
| Going of a short flight (under 5 treads), winders | not measurable at this resolution | stays a guess; later fitted (§6), never "measured" |
| Stair width | extent across the run | note only, ±5–10 cm; never changes the suggestion in v1, never used for compliance |
| Direction, uneven first or last riser | from the sequence | notes |

Physical limits, not tunable:
- A 5 cm cell gives 4–5 cells across a 20–25 cm going. A winder's narrow end (7–13 cm) is under 3 cells. One tread's
  own depth is never a measurement; only spacings over several treads are.
- **The grid holds one up-facing height per cell.** Every cell that saw two heights is a mixed cell: a nosing, but
  also the floor under an open flight or landing, the upper flight of a U above a visible under-stair void, a
  handrail top over a tread, and a tread seen from the foot and again, drifted, on the walk-up. With only a median
  and a MAD such a cell is lost; in a U the whole upper flight can be mixed. The DEBUG serializer therefore gets a
  two-mode split per cell (§4 step 2, the LV window adds it before the stair scans).
- **What a scan from the foot sees.** Up-facing means a normal within 15° of vertical, the range cut is 5 m, and a
  tread top above the camera (about 1.4 m) is never seen: at most about 6 treads from the foot, the upper ones at
  grazing incidence. `observed` (5 rungs) is marginal from the foot, and a derived count (k ≥ 6) needs a walk-up.
- Glossy, dark and glass treads may return no depth at all.

The accuracy figures in this spec are **targets for the probe (§8), not facts**. Thresholds marked † are set by the
probe.

## 3. Phases and what each delivers

| Step | Content | Depends on | Where |
|---|---|---|---|
| **LV-6p** probe | Stair case added to LV-1's run plan. Owner scans (§9), exports the raw scans; `replay.py --stairs` builds the patches (§4), writes them as JSON and a report against the tape. Decides † thresholds, the scale bias, centroid vs nosing edge, whether a walk-up scan survives the MAD filter | LV-1 native build on the phone | Python only |
| **LV-6a** engine v1 | §5: evidence types, patch classification, riser count and mean riser, straight-run going, notes and texts. Fed from fixtures (the probe's JSON) and a DEBUG-only loader; **no API field** | thresholds from LV-6p (may be coded before, behind constants) | scene-schema, scene-engine, web, mobile texts |
| **LV-6b** extractor | §4 in Swift with host tests; `architecture.stairs` on the capture result in DEBUG `level*` setups; normalizer transform | LV-6p gates passed | Swift, mobile |
| **LV-6c** storage and API | §7: server-owned `capturedStairEvidence`, home read, engine wiring; home capture; Release when LV-2 ships the sampler | LV-2, LV-6b, consent decision | API, mobile |
| **LV-6e** winder fit | §6: a winder turn fitted to the patches, labelled as a fit | LV-6a, probe shows usable patch hulls | engine |

Out of scope: a stair going **down** from the scanned room and the upper room's view of the stair (no stairs box
there, so no area to look in; a later LV-6d), spiral and helical stairs, uneven risers into `steps`, width override,
turning the reading's direction round, scan coaching.

Until LV-6c the evidence exists only on the owner's DEBUG phone. That is where he tests.

## 4. Patches (phone side: LV-6p in Python, LV-6b in Swift, same algorithm)

The phone reports **raw horizontal patches** and nothing else: no flags, no classification, no counts. Every
judgement is the engine's (§5), so rules can change without a native build.

`levelStairPatches(grid, placement, stairBoxes) → StairEvidence[]`, once at the end of the scan, when the processed
room has `stairs` boxes of 0.5 m height or more. All geometry in the **processed RoomPlan frame**, the frame the
capture result's objects are in; heights relative to `floorYProcessed`.

1. **Area**: boxes whose plan rectangles overlap or lie within 0.25 m of each other (rectangle to rectangle distance)
   are one stair. Its `roi` is the convex hull of those rectangles grown by 0.30 m (so the floor at the foot and the
   landing are inside). Cells are mapped session → processed with the placement LV-1 settles on (today
   `liveToProcessed` from the wall-centre fit; the depth-to-wall refine becomes part of it only if LV-1's G-R says so).
2. **Cells**: in the ROI, height from −0.05 m to the highest box top + 0.30 m. A cell with `upCount ≥ 6` whose
   reservoir is one height gives its median. A mixed cell is read through its modes: the grid writes them as sparse
   `mixedUp {row, lowMm, lowMadMm, lowN, highMm, highMadMm, highN}` from one shared `levelModeSplit` (LV-1c §2.1:
   reservoir of 8 or more heights with MAD over 8 mm; mixed when both sides hold at least 4 heights, their medians
   differ by 20 mm or more and the gap is at least 6 × max(side MADs, 3 mm); numbers only, on the phone only like the
   rest of the grid). The limits are LV-1c's, not this spec's: a synthetic walk-up with 36 mm drift lost about 2 100
   of 2 176 ROI cells at the earlier 15 mm / 40 mm. A usable mode gives a height, so one cell may give two.
   `mixedCells` counts the ROI cells that had samples and still gave no height (split cells are reported separately
   by the probe). Python reads the serialized modes; Swift may use the reservoir; both must give the same patches on
   the same scan (a contract test on a recorded grid).
3. **Levels**: count-weighted histogram of the cell medians (5 mm bins, Gaussian σ 6 mm†); peaks at least 8 cm apart;
   a cell joins the nearest peak within 3 cm.
4. **Patches**: per level, 8-connected components of at least 6 cells†. Each gives one patch:

```ts
StairEvidencePatch {
  elevation: number;   // count-weighted median of the cells, m above the room's floor
  mad: number;         // MAD of the cell medians, m
  area: number;        // cells x 0.0025, m2
  samples: number;     // sum of upCount of the patch's cells
  hull: Vec2[];        // convex hull of the cell centres, simplified to at most 8 vertices, counter-clockwise
  centre: Vec2;        // count-weighted centre
}
StairEvidence {
  version: 1;
  roi: Vec2[];                     // the area searched (step 1), at most 16 vertices
  patches: StairEvidencePatch[];   // by elevation, at most 60; when cut, the smallest floor-level patches (|elevation| <= 0.03) beyond the largest two go first, then the smallest of the rest
  floorY: number;                  // floorYProcessed the elevations are relative to, m (processed frame): the normalizer checks it against its own floor
  cells: number;                   // cells in the ROI with upCount >= 6
  roiCells: number;                // cells the ROI holds (roi area / 0.0025)
  mixedCells?: number;             // ROI cells that had samples and gave no height: not usable alone, not split (step 2)
  // The scan's alignment, for the transform actually used. Worst |peak| and MAD over walls with at least 20 matches,
  // the vertical check's floor delta (all m; LV-1's registration JSON is in cm), and the ICP's degenerate flag (a
  // narrow hall with long parallel walls is unconstrained along the run). Optional here: LV-2 defines the capture
  // block `architecture { version, frame: 'processed', alignment, floor?, ceiling?, stairs? }`, and `fit` and
  // `floorY` then live once in `alignment`. LV-6b ships no top-level shape of its own.
  fit?: { wallPeak: number; wallMad: number; floorDelta: number; degenerate?: boolean };
  extractor: string;               // e.g. "lv6-1"
}
```

- Numbers and polygons only (CON-12): no cell grid, no depth, no image, no mesh. At most 2 evidences per room,
  60 patches each: about 230 B a patch, so up to about 28 kB a room in the worst case, typically under 10 kB. The
  grown hull of an L or U covers much of a small hall, so furniture tops arrive as patches too; the engine's ladder
  search ignores them (§5.1).
- Evidence is bound to its stair by `roi` overlap with the flight boxes, never by a box index (the home read filters
  and caps the boxes, and objects can be hidden or retyped).
- Cost target: under 50 ms for a 4 m² ROI; no memory beyond the grid.

## 5. Engine v1 (`stairFromScan.ts` and a new `stairEvidence.ts`, pure)

### 5.1 Classifying the patches

`stairEvidenceSummary(evidence, rise) → StairEvidenceSummary`:

1. **Fit**: `fitPoor` = `fit.wallPeak > 0.03`, `fit.wallMad > 0.03` or `fit.degenerate`. It does **not** stop the
   reading: riser count, mean riser and going are spacings and do not depend on the horizontal placement. It only
   limits the binding to a stair (§5.5) and LV-6e's hull overlap. There is no gate on `floorDelta`.
2. **Floor and zero**: patches with |elevation| ≤ 0.05 and area ≥ 0.10 m² are the room's floor (`floorSeen`).
   Depth is compared with depth: the ladder's zero `z0` is the largest floor patch's elevation when `floorSeen`,
   else `fit.floorDelta`, else 0. Every elevation below is relative to `z0`.
3. **Ladder**: rungs are numbered from the room's floor, which is **rung 0** at `z0` whether or not a floor
   patch was seen; tread tops are rungs 1, 2, …; the upper floor is rung n (n = the riser count). Search the riser
   height h in 0.10–0.25 m (1 mm steps) for the ladder `i·h` that holds the **longest chain**: consecutive rungs, each
   with a patch within ±1.5 cm† of its height, with at most one empty rung between occupied ones. Ties: the lowest
   RMS residual, then the larger h (this refuses the half-height ladder, which has an empty rung between every pair).
   When several patches fall on one rung the largest by area represents it; the others, and every patch off the
   ladder, are outliers and ignored, so a bench top, a cupboard or a second patch at one height breaks nothing.
   The lowest occupied rung, when it is rung 1, and the highest occupied rung may be off by up to 3 cm (floor
   finishes): they stay in the chain and are noted (`EVIDENCE_END_RISER_DIFFERS`, value = the difference). The
   **interior rungs** are the chain without those two.
4. **Plan check**: between consecutive occupied rungs, neither of them a landing (rule 6), no centre step is over
   0.60 m per rung†, and the **mean** step is at least 0.12 m per rung†. A pair that includes a landing is exempt.
   There is no direction test (winder centres turn) and no per-pair minimum (a 15 cm going with ±5 cm position noise
   fails pair by pair; things stacked in one place stay near zero on average). The owner-like winder stair passes on
   at least 95 of 100 noisy seeds, whole and seen up to rung 9; stacked shelves are refused (tests).
5. **`observed`** is true with at least **5** occupied tread rungs in the chain and rule 4 holding. Else
   `EVIDENCE_NOT_OBSERVED`. A landing is one rung.
6. **Landing**: a ladder patch with area over 2.5 × the median tread area, or whose least width (its smaller plan
   dimension: a tread is wide and shallow, so this is its extent along the way up, with no direction to guess) is
   over 1.6 × the median, **or that is cut off by the ROI** (a hull vertex within 0.08 m† of the ROI's boundary), is
   a landing: it counts as a rung, not in any going fit. The last case is the upper floor of a stair whose boxes hold
   only the flight: the 0.30 m growth shows it as a strip no bigger than a tread, and without this rule nothing was
   ever counted. Treads lie inside the boxes, at least 0.30 m from the boundary.
7. **Top candidate**: the chain's highest rung, when it is a landing (rule 6) and no patch lies above it (an absolute
   area test made every ordinary 1.0 × 0.3 m tread a candidate). This alone does not prove the top: the mid landing of an L or U looks the same when the upper flight is out
   of view. §5.2 decides.
8. `meanRiser` = slope of elevation against rung number, least squares over the interior rungs; `sigmaRiser` =
   `√2·σ_t / k` with σ_t the RMS residual of that fit (at least 5 mm†) and k the number of interior risers (interior
   rungs − 1).

### 5.2 Riser count

- **Counted**: `floorSeen`, a top candidate at rung n ≤ 40, every rung 1 … n occupied, the count agreeing with the
  home's rise: `|n·meanRiser − rise| ≤ max(0.10, 0.03·rise)`, and `rise / n` buildable (0.10–0.25 m; the reading
  refuses any other count, like a draft's). The count is n. Reason `EVIDENCE_RISERS_COUNTED`.
  A top candidate that fails the rise check is a mid landing or a wrong storey height: note
  `EVIDENCE_TOP_UNCERTAIN`, and the derived rule below applies. With no usable `rise` (unknown levels) nothing is
  counted or derived; the evidence only gives the mean riser as a note.
- **Derived**: otherwise, with k ≥ 6 interior risers, the candidates are the integers n with
  `|rise / n − meanRiser| ≤ u`, where `u = 2·sigmaRiser + β·meanRiser + δ / n`, β = the scale bias bound† (the probe
  measures it; 0.02 until then) and δ = 0.05 m (the home's rise comes from separate scans). Exactly one candidate:
  it is offered, reason `EVIDENCE_RISERS_DERIVED` (value = n), always shown as derived. On the owner's stair
  (rise 3.258 m; 14, 15, 16 risers are 23.3, 21.7, 20.4 cm) with σ_t 5 mm and k 6, u ≈ 1.0 cm: 15 is the only
  candidate when the measured mean lies between 21.35 and 22.2 cm, about ±0.4 cm around the true value. Outside that
  band, or with a larger β, the result is ambiguous. Expect ambiguous to be common; it is the honest answer.
- A derived count is **applied only once the probe passes G6-scale** (`STAIR_EVIDENCE_APPLY_DERIVED`, false now);
  until then it is a note. Synthetic sweep (9 stairs × 50 seeds per case): with a rise off by ±8 cm or a scale off by
  ±2 % no counted or derived count was wrong; with a ±5 % scale 602 of 900 derived counts were wrong, always by one
  riser, while a counted count was never wrong. Candidates below the highest rung seen are excluded.
- **Otherwise**: the draft's count stays (the seed keeps its estimate). The note
  `EVIDENCE_RISERS_AMBIGUOUS` gives the measured mean riser and the candidate counts ("≈ 21 cm: 15 veya 16 basamak").
- A count that differs from the draft's is said before the press (§10).
- Engine contract change: `StairScanEvidence` becomes `{ observed, riserCount?, meanRiser?, going? }`.
  `riserHeights`, `treadDepths` and `totalRise` are **removed** (a partial `riserHeights` list set the count from its
  length; nothing read the other two). Existing tests of the old rule move to `riserCount`; `stairEvidenceSummary`
  is the only producer.
- The rise is **never replaced** by evidence. A counted stair whose top elevation differs from the home's rise by
  more than 3 cm adds the note `EVIDENCE_RISE_DIFFERS` (value = the difference, "kat yükseklikleri X cm farklı
  görünüyor"); the drawn stair keeps the home's rise, so the editor's numbers agree with the drawing.
  `EVIDENCE_RISE_USED` is retired.

### 5.3 Going of a straight run

- A **run** is 5 or more consecutive ladder treads (landings excluded) whose centre steps stay within 15° of one
  direction or within 10 cm of its line (the angle alone fails on ±5 cm noise), and whose nosing positions lie within
  5 cm RMS† of a straight line. Raw patches cannot tell a winder wedge from a flight tread, so the reading never uses
  an evidence going for a layout with winders.
- Going = least-squares slope of the **nosing position** against the **rung number** (not the patch ordinal, so an
  empty rung does not halve it) along the run direction. The run direction is the unit vector from the lowest to the
  highest tread centre of the run; the nosing position of a patch is `min over hull vertices of dot(v, runDir)`. (The centre drifts toward the nosing as treads get
  higher and more hidden; the probe reports both and may switch this†.)
- Expected error: σ_pos / √Σ(i − ī)², about ±1.6 cm at 5 treads and ±1.2 cm at 6 for ±5 cm positions. Synthetic
  (200 seeds, true going 25 cm): median 0.7 cm and p95 1.9 cm at 5 treads, 0.5 / 1.4 at 6, 0.3 / 0.9 at 8, no bias.
- A measured going replaces the tread depth read from the boxes for STRAIGHT, and for the flights of an L or U when
  the runs hold at least half of its treads (the number of runs says nothing: one flight can split into two); clamped to the editor's limits;
  reason `EVIDENCE_GOING_USED` (value = the going). Two runs average by tread count; differing by more than 3 cm
  lowers the confidence to medium.
- No run: nothing changes; the present tread depth stays, with `TREAD_ESTIMATED` where it applies. In particular a
  winder turn (short flights, wedge treads) keeps its guess in v1.

### 5.4 Notes plumbing

`EVIDENCE_RISERS_DERIVED`, `EVIDENCE_RISERS_AMBIGUOUS`, `EVIDENCE_RISE_DIFFERS`, `EVIDENCE_END_RISER_DIFFERS`,
`EVIDENCE_TOP_UNCERTAIN` and `EVIDENCE_FIT_POOR` join `ALWAYS_NOTED` (shown at any confidence).
`EVIDENCE_RISERS_COUNTED` and `EVIDENCE_GOING_USED` join `INFO_REASONS` next to `EVIDENCE_NOT_OBSERVED` (never in
the warning list; §10 shows them as information lines). Measured width is one information value in the summary and
changes nothing.

### 5.5 Where it is used

- `StairScanSpace.room.stairEvidence?: StairEvidence[]`; `stairSuggestionForSpace` picks the evidence with the highest
  `Σ area(flight box ∩ roi) ÷ Σ area(flight box)` over the flight boxes it reads, none when that is under 0.5, and
  passes the summary on. Boxes that are raised platforms are not flight boxes; only the room's first two evidences
  are looked at. With `fitPoor` the ROI's place is uncertain: the evidence is bound only when it is the room's only
  one and its ROI still holds at least 0.2 of the boxes (so another stair's evidence is not taken); otherwise none is
  bound and the suggestion carries `EVIDENCE_FIT_POOR`.
- Editors: `stairScanPreview` and `applyScan` as today.
- Seed (`stairSeed.ts`): no draft exists, so a counted or derived count replaces the `rise / 0.17` estimate and a
  measured going replaces the boxes'. The seeded stair is already saved as `source: CAPTURE` and shown as
  "tahmini" until the person saves it, so this is still a suggestion, not a silent change.
- Without evidence, or `observed` false: results are identical to today's (tested).

## 6. LV-6e — a winder turn fitted to the patches (later, not "measured")

For a U or L on winders the going at the walking line follows from the layout (width, column, winders per quarter),
not from a tread depth, and the short flights hold too few treads for §5.3. So `fitWindersTurn` gets a second score:

- Each ladder patch is matched to the candidate layout's tread or winder whose `y` is within half a riser of the
  patch's elevation (the layout exposes `flights[].treads[].y/polygon` and `winders[].y/polygon`; no index is used).
- Score = mean over the patches of (hull ∩ polygon area ÷ hull area), maximised over an along-run shift of the
  candidate of ±10 cm in 5 cm steps (the origin comes from the boxes and is that uncertain).
- One pass over the candidates: ranking is patch score, then the boxes' F1; the "0.20 m or more" tread preference
  applies only as the final tie-break. The larger tread set costs about 75 % more evaluations: cap the grid and keep
  the reading under 250 ms (cost test).
- The result is labelled **"taramadaki basamaklara oturtuldu"**, never "ölçüldü". `TREAD_ESTIMATED` is replaced by
  `TREAD_FITTED` only with at least 6 matched patches, of which at least 3 lie on straight flights, and a score of
  0.6 or more†. The UI then shows the going at the walking line computed from the fitted layout and the narrow-end
  width, both as "yaklaşık".
- Needs the probe to show that patch hulls of winders are usable at 5 cm cells; if not, winders keep the guess mark
  and the person measures by hand.

## 7. Storage and API (LV-6c)

| Step | Change |
|---|---|
| Capture result | `CaptureResultV2.architecture.stairs: StairEvidence[]` inside LV-2's block (`{ version, frame: 'processed', alignment, floor?, ceiling?, stairs? }`, defined in the LV-2 spec; LV-00 §4 is amended to the processed frame and to patches instead of treads and risers). Swift encoder whitelist, contract test |
| Normalizer | applies `meta.frame {rotation, minX, minZ}` to `roi`, `hull`, `centre` exactly as to `capturedObjects`; the native `floorY` (`PlacementRoom(processed).floor`) and the normalizer's floor (mean corner y of the largest floor) are different definitions, so the elevations are shifted by (evidence `floorY` − normalizer floor) and the evidence is dropped only when that is over 5 cm; LV-3's re-basing of the floor for sunken rooms applies the same delta; `floorY` is not stored |
| Room document | `capturedStairEvidence` in scene-schema: strict, finite numbers, limits of §4, patches sorted by elevation, area ≥ 0, hull 3–8 vertices, unknown `version` or `extractor` family → dropped. Validated with Zod in the service (the capture DTOs carry it as an `@Allow() unknown` field, like the other capture parts; the home-capture DTO the same). **Server-owned**: written only by the capture and home-capture routes; a room PATCH that carries it is refused by `forbidNonWhitelisted` |
| `rooms.service.ts` | `buildDocument` (private, 15 positional parameters, called from create and update) takes an options object; update passes `current.capturedStairEvidence`; it is shifted next to `shiftedCaptured` on an origin change and added to the object given to `RoomDocumentSchema.safeParse` (a non-strict `z.object`, so a key the schema lacks is stripped). Retype spreads `...current` and is safe once the schema has the field; the other document writers in the file (the second retype path, the generated-model path) are checked the same way |
| Read | home read: a new select in the `roomGeometries` SQL next to the stairs objects, parsed with the schema and `.catch` → `room.stairEvidence` (DTO, api-client regenerated). Left out of the room editor's document read, share (`sharing.views.ts`) and export projections, each with a test |
| Size | the default body limit is 100 kB; check the capture and home-capture routes' limits with 2 × 60 patches (up to about 28 kB) added |
| Home capture | `homeUploader` sends each room's evidence; needs the probe path in home capture |

No migration: the room document is JSON. Old clients never see the field; an old API strips it.

Gate before any upload outside the owner's DEBUG phone: LV-00 decision 4 (consent text for derived level geometry).

## 8. LV-6p probe: what it must answer

1. Do tread tops come out as separate patches at 5 cm cells, on the owner's stair, from the foot and walking up?
2. Scale: Σ of the measured interior risers against the tape (β). Under 2 %: derived counts allowed. Over: only
   counted ones.
3. A walk-up scan sees each tread twice, the second time drifted. Synthetic result from the LV window's port: with a
   15 mm drift the blurred cells pass and the stair is counted; with a 36 mm drift the cells are recovered through
   their modes (2 175 of 2 176) but the two passes sit under the 8 cm peak separation, each tread's peak goes to one
   pass or the other, and the rungs alternate between two ladders offset by the drift (observed, 5 of 8 treads, count
   open). So the question is which pass a level belongs to, not whether the MAD survives. Measure the drift in the
   owner's walk-up scans first; then choose between taking one pass per cell (needs a tick per mode in the grid, a
   native addition) and searching the ladder with a second, offset copy.
4. Centre or nosing edge for the going: which is closer to the tape.
5. Are winder patches (narrow end 2–3 cells) usable for §6.
6. Fit quality on a stair hall: `wallPeak`, `wallMad`, `floorDelta`, `degenerate`.
7. Mixed cells: the share of ROI cells that are mixed, per flight box, before and after the two-mode split.
8. A walk-up scan and RoomPlan: climbing during a single-room scan pulls the upper storey into the room (extra walls
   and floors, `story`, the normalizer's MULTIPLE_FLOORS, the floor Y, the wall fit). What do the processed room, the
   floor Y, the fit and the boxes look like?
9. Cell MAD against the cell's incidence angle (a filter candidate†), and stride: `level2` against `level4`
   (`upCount ≥ 6` on a 5 cm cell needs seconds of dwell at a 64 × 48 lattice and 2 Hz).

Only scans whose LV-1 G-R and G-N pass are read for the gates. LV-0b's "28–30 against 30 cm" used 2 cm bins: nothing
sub-centimetre has been shown yet.

Output: `LV-6p-results.md`, the patch JSON of each scan as engine fixtures under
`packages/scene-engine/src/__fixtures__/` (numbers only), and the † values.

## 9. Ground truth and gates

**Tape protocol (owner, before the scans; instrument and date recorded)**
- Total rise at the stair opening, finished floor to finished floor (spirit level and tape).
- Every riser, first and last included; the riser count.
- Going, riser face to riser face, on every straight tread; nosing projection and tread slab depth of one tread.
- Width between wall faces (or wall and string) at three places.
- Each winder: depth at the walking line (mid-width), at 15 cm from the inner edge, and at the wide end.
- Column diameter and its centre from two walls; the hall's interior dimensions.
- Floor finishes at the foot and at the top (tile, parquet), headroom at the lowest point (recorded, not used).

The golden case is described by these numbers, not by the stored parameters (U, winders 4, column 0.4, width 1.0,
15 risers, in a 2.99 × 1.64 m hall with the flights across the short side): those were typed by hand to look right.

**Scans**: the owner's stair, DEBUG `level4` and `level2`: from the foot and walking up in each, twice, and once with
the upper landing in view; plus the salon (30 cm platform with a `stairs` box) as the false case. The LV window adds
these cases and the tape protocol to LV-1's run plan and its test page.

| Gate | Threshold | Blocks |
|---|---|---|
| G6-count | a counted or derived count equals the tape's in every scan where one is offered; "not offered" is allowed, wrong is not | LV-6b |
| G6-false | the salon platform, a flat hall, a bookcase next to a stairs box: `observed: false` | LV-6b |
| G6-scale | β ≤ 1.5 % (0.33 cm on a 21.7 cm riser, inside the derived band and G6-rise) | derived counts |
| G6-rise | mean interior riser within 0.3 cm of the tape's mean | LV-6b |
| G6-going | a run's going within 2 cm of the tape | measured going (else it stays a guess) |
| G6-repeat | scans of one stair agree on the count and within 0.5 cm on the mean riser | LV-6b |
| G6-cost | extraction under 50 ms, no extra memory | LV-6b |
| G6-breadth | before Release (LV-6c): at least 3 stairs in 2 houses (straight, L or U with landing, winders), 6 scans, one dark or glossy finish reported | Release |

## 10. What the person sees (tr; en alongside)

The words "ölçüldü" and "sayıldı" are used only for what was seen; anything derived or fitted says so.

- After the press, under "Taramadan önerildi, kontrol edin":
  - counted: "Taramada 15 basamak sayıldı, yükseklik ≈ 21,7 cm."
  - derived: "9 basamak görüldü, yükseklik ≈ 21,7 cm. 15 basamak, kat yüksekliğinden (3,26 m) hesaplandı; sayarak
    doğrulayın."
  - ambiguous: "9 basamak görüldü, yükseklik ≈ 21 cm: 15 veya 16 basamak olabilir. Sayarak girin."
  - going: "Basamak genişliği ≈ 24 cm (düz kolda ölçüldü)." Without a run the present guess line stays.
- A counted result needs the whole stair in one scan. In home capture rooms are scanned one by one and nobody is told
  to climb; coaching for that is out of scope here, so expect "derived" or "ambiguous" there.
- Before the press, when the offered count differs from the stair on screen: "Tarama 15 basamak buldu, merdivende
  19 var."
- Notes: uneven first or last riser, rise mismatch, poor fit ("Tarama hizası zayıf, basamaklar okunmadı").
- A stair whose sizes came from a scan and were not confirmed keeps the existing "tahmini" state (`isEstimatedStair`:
  the stair list and the editors, web and phone). Plan exports do not mark estimated stairs today; marking them
  "taramadan okundu, doğrulanmadı" is a separate item, not part of LV-6.
- Width from the scan is shown only as "≈ 1,0 m" in the information line and never feeds compliance notes.

## 11. Tests

- **Engine**: fixtures are synthetic until the probe's exist: tread rectangles of a `stairLayout` cut to what is
  visible from above, elevation noise σ 5 mm, centre and hull noise ±5 cm, a seeded generator. Ladder search with
  outliers (a bench top, a duplicate height, a cupboard), the half-height ladder refused, one empty rung, an off
  first and last riser, a landing in the middle (one rung, exempt from the plan check), a U seen only up to its mid
  landing (not counted: `EVIDENCE_TOP_UNCERTAIN`), an unknown rise (nothing counted or derived), the owner-like
  winder turn passing the plan check, two stairs in one room (two evidences, bound by ROI), a hidden or
  retyped box, a 3-step podium and stacked shelves (`observed: false`), a 5-step terrace stair (true); count:
  counted, derived unique, ambiguous, with ±5 % scale and ±8 cm rise perturbations never giving a wrong count;
  going with ±5 cm position noise at 5, 6 and 8 treads, a landing excluded; poor-fit gate; no evidence →
  results identical to today's; `riserHeights` no longer sets the count.
- **Schema / API (6c)**: limits, strictness, malformed evidence refused at the capture route, a room PATCH
  round-trip keeps it and shifts it with the origin, normalizer rotation, projections that must not carry it.
- **Swift host tests (6b)**: synthetic depth frames of a straight flight, a flight with a landing, a winder turn with
  a 10 cm narrow end, a flat floor, a single platform, the same flight seen twice with a 2 cm drift.
- **Python (6p)**: `test_replay.py` with a synthetic stair.
- **Web and phone**: the counted, derived and ambiguous lines, the count-differs line.

## 12. Review record (rev 1 → rev 2)

Software architect, verdict "rework":
1. Count rule ignored scale bias and rise error → scale-free count, σ/β/δ margin, k ≥ 6 (§5.2).
2. Box-index binding → ROI polygon (§4, §5.5).
3. Frame and storage contract → processed frame, normalizer transform, server-owned key carried through
   `buildDocument` (§7).
4. Winder agreement scoring unsound (index, centroid bias, origin offset, "measured" from wedges) → deferred to
   LV-6e with elevation matching, hull overlap, shift, straight-tread requirement (§6).
5. `riserHeights.length` as count, rise replacement → `riserCount`, rise never replaced (§5.2).
6. Going accuracy and landings → 5 treads, nosing edges, landing classification (§5.1, §5.3).
7. Fragile sequence rule → robust ladder search, `topSeen` without the home rise (§5.1).
8. Gating → per-wall fit and `floorDelta`; walk-up drift is a probe question (§5.1, §8).
9. Split of responsibility → phone emits raw patches with hulls, engine owns every threshold (§4).
10. Size and trust → limits, strict validation, server-owned, not re-sent by clients (§7).
11–15. Seed behaviour (§5.5), direction dropped from v1 (§3), notes plumbing (§5.4), descending stairs and upper
    room out of scope (§3), consent gate and projections (§7).

Software architect, second pass on rev 2, verdict "approve with changes" (applied in rev 3):
N1 a mid landing read as the top → counted needs the rise check, `EVIDENCE_TOP_UNCERTAIN`, rung numbering from the
floor (§5.1, §5.2). N2 half-height ladder → longest chain with at most one empty rung, tie-breaks (§5.1). N3 plan
check against landings and winders → landing pairs exempt, winder limits from the probe (§5.1). N4 the worked
numbers are conditional → stated band (§5.2). N5 §7 against the code → options object for `buildDocument`, Zod in the
service, other writers, SQL select, `floorY` in the evidence (§4, §7). N6 size → 60 patches, real size (§4, §7).
N7 dead fields removed, information reasons in `INFO_REASONS`, rung number and nosing definitions (§5.2–§5.4).
N8 overlap measure (§5.5). Vague points for LV-6a: rung representative, empty rung, floor as rung 0, landing as one
rung, unknown rise, fixture noise model (§5.1, §5.2, §11).

LV (kot-plan) window, against `LevelGridMath.swift`, `RoomFrameProbe.swift`, `replay.py` (applied in rev 4):
B1 one height per cell loses every mixed cell, not only nosings → two-mode split in the DEBUG serializer,
`mixedCells`, probe question (§2, §4, §8). B2 which transform and fit numbers; the fit gate was too broad → the
placement LV-1 settles on, `fit` for the transform used with `degenerate`, `fitPoor` limits only binding and LV-6e
(§4, §5.1, §5.5). S1 vertical zero from the depth floor (§5.1). S2 normalizer floor: shift, drop above 5 cm (§7).
S3 what a foot scan sees (§2). S4 walk-up scans and RoomPlan, coaching out of scope (§8, §10). S5 stride (§8, §9).
S6 gates made consistent, β ≤ 1.5 % (§9). S7 the capture block is LV-2's (§4, §7). N1–N5 `samples`, units, the
`--stairs` loader is the LV window's, caps kept, LV-1 run plan and LV-00 item 5 updated by the LV window.

Build of LV-6a part 1 (rev 5): the top candidate is a landing only; the plan check is a mean step with a 0.60 m
ceiling and no direction test; a landing's extent is the patch's least width; runs tolerate 10 cm lateral and need
5 cm RMS; derived counts are held back by `STAIR_EVIDENCE_APPLY_DERIVED` until G6-scale; `StairScanEvidence` also
carries `goingRuns` and `goingTreads` for §5.3's L/U rule; `EVIDENCE_END_RISER_DIFFERS` is one note above 1.5 cm;
five treads are observed, four are not. From the LV window's port to `replay.py --stairs`: a patch cut off by the ROI
is a landing (the upper floor of a flight-only box), `mixedCells` has one meaning, §4 step 2 follows LV-1c's mode
split; end rungs are decided by position only (the engine keeps no "loose" mark). Code review of fdc35f01 (applied): unbuildable and over-40 counts refused,
poor-fit binding needs 0.2 overlap and is always said when refused, platform boxes left out of the overlap, the
L/U going rule is by treads only, untrusted patches never throw. Code: `packages/scene-schema/src/stairEvidence.ts`,
`packages/scene-engine/src/stairEvidence.ts`, `stairFromScan.ts`. Part 2 (the editor lines of §10) is not built.

Building architect:
1. Terms: going vs visible depth vs slab depth (§0); `depth` field removed.
2. Winders never "measured"; a fit is labelled a fit (§6, §10).
3. Golden case by tape, not by stored parameters; 15 cm is the editor floor, not a reading (Why, §9).
4. Rise provenance, interior mean, end risers ±3 cm, plan progression, ≥ 5 treads (§0, §5.1).
5. Wording that does not over-claim (§10).
6. Tape protocol and breadth before Release (§9).
7. Unmeasured items named (§0).

## 13. Open points for the owner and the LV window

1. **Who builds it** (agreed 2026-11-13): LV-6a and LV-6e in the RoomPlan window (they are `stairFromScan`); LV-6p,
   6b, 6c in the LV window, which also writes the missing LV specs (LV-2 … LV-7) in its own worktree.
2. **The probe needs the owner**: the LV-1 native build on the phone, the tape protocol of §9 (about 30 minutes) and
   six short scans.
3. **Winders come last.** For the owner's own stair, v1 can give the riser count and riser height; the tread sizes of
   the winder turn stay a guess until LV-6e, and even then they are a fit, not a measurement.
4. **Consent text** (LV-00 decision 4) is needed before evidence is uploaded for anyone but the owner.
