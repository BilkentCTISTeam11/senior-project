# LV-2 — Floor extractor and the `architecture` block (spec)

Status: rev 2, 2026-11-13 (software-architect review applied, §12). Written before the LV-1 device run; every threshold marked † is set by that run
(`LV-1-calibration.md`, gates of `LV-1-calibration-capture.md` §7) and by the offline step LV-2a. Specs only; no code
until the owner says so. Part of `LV-00-plan.md` (row LV-2). Depends on LV-1 (code on main), feeds LV-3, LV-5a/5b/5d,
LV-6 and LV-7.

## 1. Goal

From the depth samples of one scan, on the phone, produce **measured floor levels as regions**: polygons with an
elevation, an edge, coverage and evidence, in numbers only. No region is saved by LV-2; LV-3 turns regions into
candidates the person confirms.

Acceptance in one sentence: in the owner's salon the raised kitchen side comes out as one region, 30 ± 3 cm high, with
its step line within ± 10 cm of the tape at both ends, in every scan; in the false-step room (flat floor, a door sill,
a sofa) no region comes out.

## 2. Current state (verified on main 59a93340)

- `LevelGridMath.swift` (whole file `#if DEBUG`): `LevelGrid` with 5 cm cells keyed in the ARKit session frame. Per
  cell: `upCount`/`downCount`, one reservoir of 24 heights per direction (Int16 mm from the first camera Y), sums for
  mean range, incidence and down tilt, first and last tick. Up class: normal within 15° of vertical; wall class:
  within 15° of horizontal; range cut 5 m; cap 120 000 cells. Wall-class points go to `WallStore` (5 cm voxel × 30 s
  bucket).
- Filled only in the DEBUG probe setups `level2/3/4` (`RoomFrameProbe.swift`, `ProbeConsumer`), from `RoomFrameTap`
  (2 Hz, 1 Hz at thermal `fair`).
- At Done `levelAssemble` gives `probe.level`: registration against live and processed walls (the app's
  `fitRoomWalls` live → processed fit, and a depth-to-wall ICP that is **reported, not applied**), histograms,
  `verticalCheck.floorDeltaCm`, coverage, `placement {floorYProcessed, floorYSession, cell, liveToProcessed}` and the
  serialized grid (median and MAD per cell, 4 MB cap). The grid stays in the raw scan on the phone; the bridge copy
  strips it.
- `apps/mobile/scripts/lv1/replay.py`: offline reading of a raw scan's grid: levels by KDE, components, wall
  distances, floor noise, a profile across a line, `--refine`.
- No extractor exists. `CaptureResultV2` has no `architecture` key. Production captures (single room and home) sample
  no depth.
- Limits already known: **one reservoir per cell and direction**. A cell that saw two up-facing heights (a table over
  the floor, a nosing, a drifted second pass) has one mixed median and a large MAD.

## 3. Parts

| Part | Content | Where | Needs |
|---|---|---|---|
| **LV-2a** offline extractor | §5 in `replay.py` (`--regions`), run on the LV-1 raw scans; decides the † values; report in `LV-2a-results.md` | Python only | LV-1 scans |
| **LV-2b** Swift extractor | §5 in a new `LevelExtractor.swift` (Foundation + simd, pure, host-tested), same fixtures as the Python | Swift | LV-2a |
| **LV-2c** production sampler | §6: the grid and its feed leave DEBUG; the grid serializer and the probe summary stay DEBUG | Swift | G-C, G-R of LV-1 |
| **LV-2d** block and contract | §4: `architecture` on the capture result, encoder whitelist, `types.ts`, contract tests, raw-scan storage | Swift, mobile JS | LV-2b |

LV-2a can start the day the scans exist. LV-2b–d follow only if LV-2a meets §8.

## 4. The `architecture` block

One optional key on `CaptureResultV2`, owned by this spec; later LV specs add sections to it and do not define their
own top level.

```ts
CaptureArchitecture {
  version: 1;                  // an unknown version: the whole block is ignored by the normalizer
  frame: 'processed';          // the frame of `walls`, `floors`, `objects` in the same result; metres
  sampling: { cell: number; stride: number; frames: number; seconds: number; reducedRateSeconds: number;
              segments: number;                   // 1 + interruptions; the block describes the last segment (§6)
              cellCapHit: boolean };
  alignment: {
    applied: 'live' | 'processed' | 'none';       // Rev 4 vocabulary: the app's live -> processed fit, that fit plus the depth refine, or none = unaligned (no region is offered)
    wallPeak: number; wallMad: number;            // worst |peak| and MAD of the signed wall distance over walls with >= 20 matches, m, for the transform applied
    matchedFraction: number;
    degenerate: boolean;                          // matched wall normals span under 30 degrees: one direction unsolved
    floorY: number;                               // processed floor Y (the mean corner Y of RoomPlan's floor)
    floorYSession: number;                        // the same floor in the session world (floorY minus the fit's Y translation)
    liveToProcessedDy: number;                    // that Y translation; 0 when the room was built in the session frame (home capture)
    floorDelta: number | null;                    // depth level nearest RoomPlan's floor, minus floorY, m; null when none within 0.5 m
  };
  floor?: CaptureFloorLevels;    // this spec, §4.1
  ceiling?: unknown;             // LV-5a / LV-5b / LV-5d
  stairs?: unknown;              // LV-6: StairEvidence[] (`packages/scene-schema/src/stairEvidence.ts`); its optional `fit` and `floorY` are filled from `alignment` by the normalizer
}
```

- **Frame.** Everything is in the processed RoomPlan frame, like the objects. This replaces `frame: 'arkitWorld'` of
  LV-00 §4. The normalizer applies its own `meta.frame {rotation, minX, minZ}` and floor shift, as for objects.
- **Zero of heights.** Elevations in `floor` are relative to the **base**: the depth level §5.5 chooses, at
  `floorY + floor.baseOffset`. Depth is compared with depth (LV-00 §3 "Alignment", vertical). `alignment.floorDelta`
  is only the measured offset between RoomPlan's floor and the depth level nearest to it; it is not the zero. When
  no base is found there is no `floor` section.
- **Sections version themselves.** Each section carries `analysis` (family and revision, e.g. `"lv2-1"`); an
  unknown family means that section is ignored. Floor, ceiling and stairs extractors evolve separately (LV-3s
  stores the same string in `origin.analysis`).
- **Caps.** `levels` ≤ 6; `regions` ≤ 8, each ≤ 64 vertices, ≤ 4 holes of ≤ 32, ≤ 8 edges; `ramps` ≤ 4 of ≤ 32
  vertices; `unknown` ≤ 8 polygons of ≤ 32 vertices; `boxChecks` ≤ 12. The serialized block is at most 64 kB; over
  that it is dropped whole and the scan continues.
- **Never fails a scan.** The block is sanitised (non-finite numbers) and validated as JSON on its own; if it is
  invalid it is dropped and the capture result is delivered without it. Today's Release `completeScan` fails the
  whole scan on invalid JSON; the block must not be able to cause that. Extraction has a time budget (300 ms†); on
  overrun the result is delivered without the block.
- The `floor` section needs RoomPlan's floor **polygon** (not the wall-edge fallback, whose area is meaningless);
  without it only `levels` are reported, `unplaced: true`. Native and the normalizer must pick the same floor when
  RoomPlan returns several (native picks by bounding-box product today, the normalizer by polygon area: LV-2d
  aligns native to polygon area).
- `alignment.applied = 'none'` (no wall fit, or G-R's limits† failed for this scan): `floor.levels` are still
  reported (heights do not need the horizontal fit), `floor.regions` is empty and `unplaced: true`.
- Numbers, booleans, enums and polygons only (CON-12). No cell grid, no depth, no image, no mesh, in any build.

### 4.1 `floor`

```ts
CaptureFloorLevels {
  analysis: string;                 // "lv2-1"
  baseOffset: number;               // the base (zero of the elevations below) minus alignment.floorY, m; negative after a rebase to a lower level
  noiseMad: number;                 // MAD of the base floor cells, m
  coverage: number;                 // observed share of the floor polygon outside object footprints, 0..1
  unplaced: boolean;
  levels: { elevation: number; mad: number; area: number }[];   // base first (elevation 0), at most 6
  regions: CaptureFloorRegion[];    // at most 8, largest first; never the base
  ramps: { polygon: Vec2[]; low: number; high: number }[];      // at most 4: reported, never offered as a step
  belowResolution: number;          // count of level differences seen but under the detectable minimum
  unknown: Vec2[][];                // at most 8 unobserved patches of the floor polygon, each >= 0.5 m2
  boxChecks: { centre: Vec2; height: number; observed: number; elevation: number | null; spread: number | null }[];
}
CaptureFloorRegion {
  elevation: number;                // above the base (negative: below), m
  mad: number;
  polygon: Vec2[];                  // simple, counter-clockwise, at most 64 vertices
  holes: Vec2[][];                  // at most 4
  area: number; samples: number;
  coverage: number;                 // observed cells / cells of the polygon
  edges: { a: Vec2; b: Vec2; rms: number; observed: number; riser: number; toElevation: number }[];
                                    // straight boundary pieces against a lower level: fitted line ends, RMS of the
                                    // boundary cells about it (m), observed share, share with near-vertical samples
  wallContact: number;              // share of the outline lying within 10 cm of a wall
  objectOverlap: number;            // share of the area under RoomPlan object footprints (stairs boxes excluded)
  floorBeneath: number;             // share of its cells that also hold the base floor (a table or bench seen through)
  reachable: boolean;               // joined to the base by one riser of at most 0.45 m† or a chain of such
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}
```

`boxChecks` answers the cross-plan item "veto or confirm a `stairs` box": one entry per RoomPlan `stairs` box lower
than 0.5 m, matched later by centre (never by index): how much of its footprint was observed and at which elevation.

## 5. Extraction (LV-2a in Python, LV-2b in Swift, one algorithm)

Input: the grid, the placement LV-1 settles on (G-R: the app's wall fit, or that fit followed by the depth-to-wall
refine), the processed floor polygon, walls, objects and `floorY`.

**Lattice.** Extraction runs on the grid's own session-aligned 5 cm lattice. Room geometry (polygon, walls, boxes)
is taken into the session frame with the inverse placement for the tests that need it; only the **outputs** are
transformed to the processed frame. Cells are never resampled or rotated.

1. **Cell heights.** A cell is usable with `upCount ≥ 3`† and MAD ≤ 15 mm†. A cell over the MAD limit goes through
   the mode split of `LV-1c-grid-additions-stair-probe.md` §2.1 (one shared function, `levelModeSplit`: Swift on
   the raw reservoir, Python on the serialized sections); each usable mode is a height. A cell can therefore carry
   a low and a high height.
2. **Band.** Heights from −1.2 m to +1.2 m about `floorY`. Higher up-facing surfaces are furniture tops and are not
   read.
3. **Measured offset.** After step 4, the level nearest `floorY` within ± 0.5 m gives `alignment.floorDelta` (in a
   stepped room RoomPlan's mean-corner floor can sit between two levels, so no narrow window is used and the base
   is not chosen here).
4. **Levels.** KDE (count-weighted, σ 10 mm†) over the usable heights inside the polygon grown by 10 cm; a peak is a level when its cells hold
   ≥ 0.25 m²† and it lies ≥ max(3 cm, 3 × `noiseMad`)† from every stronger level. A height joins the nearest level
   within ±2.5 cm†. Differences under the minimum are counted in `belowResolution` (door sills, rugs).
5. **Base.** The base is the **lowest** level holding ≥ max(1.0 m², 10 % of the observed floor)† (M8-00 item 6:
   lowest is the base, the rest is raised). Elevations are zeroed to it and `floor.baseOffset` records where it
   sits against RoomPlan's floor; when that is clearly below RoomPlan's floor the normalizer may move its floor
   (LV-3 §4).
6. **Regions.** Per level other than the base: 8-connected components; a gap of one **unobserved** cell is bridged
   (never a cell observed at another height); components under 0.25 m²† are dropped.
7. **Ramps.** A band of ≥ 4 cells† whose heights rise monotonically between two levels is a ramp, reported in
   `ramps`, and the two levels it joins are not offered as a step across it.
8. **Outline.** Marching squares on the region mask, simplified (Douglas–Peucker, 5 cm†), edges within 7.5 cm and 10°
   of a wall line snapped onto it, clipped to the floor polygon, holes under 0.25 m² filled only when unobserved.
9. **Edges.** Each maximal straight piece of the boundary against a lower level: total-least-squares line through the
   boundary cells (mixed cells of step 1 mark the edge to about half a cell), its RMS, the share of its length with
   usable cells of both levels within 2 cells (`observed`), and the share with near-vertical samples between the two
   heights (`riser`; a riser is visible only from the low side, so 0 is not a veto).
10. **Evidence.** `wallContact`, `objectOverlap` (RoomPlan footprints, stairs boxes excluded), `floorBeneath`
    (cells whose low mode is the base), `reachable`.
11. **Confidence** (rules†, fixed by LV-2a on the corpus):
    - LOW when `objectOverlap ≥ 0.5`, or `floorBeneath ≥ 0.2`, or not `reachable`, or `coverage < 0.5`, or the
      region is free-standing, under 1.0 m² and between 0.30 and 0.60 m high (seat, bed and table heights);
    - HIGH when `coverage ≥ 0.8`, an edge with `observed ≥ 0.7` exists, `mad ≤ 1.0 cm`, `wallContact ≥ 0.2` and no LOW
      rule fires;
    - MEDIUM otherwise.
    No rule deletes a region: field test 1 labelled a real bulkhead `storage` and a real sunken area `stairs`.
12. **Unknown.** Cells of the floor polygon with no usable height, outside object footprints: components ≥ 0.5 m²
    become `unknown` polygons. Nothing is filled in silently.
13. **Box checks.** For every `stairs` box under 0.5 m: observed share of its footprint, the dominant elevation in
    it and the height spread.

Cost target: under 150 ms at Done for a 40 m² room, off the main thread, no memory beyond the grid.

## 6. Production sampler (LV-2c)

### 6.1 File split (named, because "move it out of DEBUG" is not one edit)

Today `LevelGridMath.swift` and `LevelProbeMath.swift` are whole-file `#if DEBUG`; `LevelGrid` depends on
`DepthFrameCopy`, `DepthProjection`, `levelHorizontalCos` and the padded-row copy in `LevelProbeMath.swift`;
`serialized` and `build` are private members of `LevelGrid`; the depth copy runs on main from the tap's `tick()`
through a DEBUG-only `observer`; `RoomFrameConsumer` receives a `FrameSample` without depth.

- **`LevelCore.swift`** (new, not DEBUG): cells and reservoirs, the wall store, the fit, the depth copy types and
  projection, the interruption tracker, `levelModeSplit`, and the extractor (`LevelExtractor.swift`, new).
- **`LevelGridMath.swift`** (stays DEBUG): `serialized`, `build`, `levelAssemble`, `levelBridgeCopy`, histograms, the
  probe setups. Members it needs become `internal`.
- New Swift files need `pod install` before a device build: the RoomPlan window is told with the commit.
- **Release guard** (`RoomProbeReleaseGuardTests.py`): two symbol lists, one that must be absent from Release
  (serializer, probe summary, setups, `probe.level`, `upMedianMm`, `gridDropped`, `mixedUp`, `slopeMedianMm`) and
  one now allowed (grid, wall store, fit, extractor). The object-level symbol check of 2026-11-11 is run again on
  both builds and recorded. The `swiftc` lines of the host tests are updated.

### 6.2 Depth hook

- A non-DEBUG `LevelDepthHook` is called from `RoomFrameTap.tick()`: it copies the depth and confidence planes on
  main (as the DEBUG probe does today), hands the copy to the tap's serial queue and returns. Rules as LV-1:
  tracking `.normal`, one copy per tick, no `ARFrame` retained, no delegate; the grid is touched only on that queue
  and read at Done after the tap is idle. Stride and rate are the values G-C chose†.
- **Home capture** has no `RoomFrameTap`, and `HomeCaptureReleaseGuardTests.py` forbids `sceneDepth`, `ARFrame` and
  `CVPixelBuffer` in the home files. The hook therefore lives in its own non-home file with its own small timer;
  the home host only registers and unregisters it, and the home guard is extended to allow exactly that file.
- In Release nothing per-cell is written to disk or crosses the bridge. The grid is released at teardown.

### 6.3 Behaviour

- **Interruption** (tracking loss over 2 s, RoomPlan restart): the grid is reset and sampling goes on; the block
  describes the last segment and `sampling.segments` says how many there were. One tracking blip must not throw a
  long scan away; coverage tells whether the last segment saw enough.
- **Thermal**: at `fair` the tap already halves; at `serious` the hook stops and the block reports
  `reducedRateSeconds`.
- **Switch.** A JS capture option `levelCapture`, set from `__DEV__ || EXPO_PUBLIC_LEVEL_CAPTURE` (the pattern of
  `homeCapture.ts`), which native honours in Release (today native reads the `probe` and `detector` options only
  under DEBUG; the detector's own gating is a DEBUG flag plus a podspec variable and cannot open a feature to one
  person). Default off; on for the owner first, for everyone only after §8's breadth gate.
- **Home capture specifics** (with the RoomPlan window):
  - Depth with an injected session is known to work (LV-0b setups with their own session read the 28–30 cm step).
    What is unmeasured is sampling across `stop(pauseARSession: false)` between rooms.
  - Rooms come from `RoomBuilder`; there is no live-room mailbox, so the app's live → processed wall fit does not
    exist there. Placement is the depth-to-wall fit against the built room alone (`alignment.applied =
    'wallsRefined'`, `liveToProcessedDy = 0`), and G-R has never been measured for it: a home registration gate is
    added (LV-7p, and G2-home below).
  - The built room arrives after the next room has started. The finished room's grid is **kept until its
    extraction is done** while a new grid collects the next room; two grids exist for a while (footprint gate
    below).

## 7. What LV-2 needs from LV-1c

The mode split and its sparse serialization, the object loader of `replay.py` and the slope class are specified in
`LV-1c-grid-additions-stair-probe.md` and ride on its native build. This spec adds `--regions` to `replay.py`
(LV-2a). Stdlib-only Python is slow on a full grid; cells are cut to the floor polygon and band first, and minutes
per scan are acceptable offline.

## 8. Gates

| Gate | Threshold | Decides |
|---|---|---|
| G2-step | salon: one region for the raised side, elevation within 3 cm of the tape, in every scan | LV-2b |
| G2-edge | its step edge within 10 cm of the tape at both ends | LV-3's split candidate |
| G2-false | false-step room: zero regions of MEDIUM or HIGH confidence; LOW ones listed | LV-2b |
| G2-furniture | salon: no MEDIUM or HIGH region on a sofa, table, bed or TV unit | LV-2b |
| G2-repeat | scans of one room agree: same region count, elevations within 2 cm, edges within 10 cm | LV-2b |
| G2-parity | Swift and Python give the same regions on the synthetic fixtures (elevation 1 mm, vertices 1 cm) | LV-2d |
| G2-cost | extraction under 150 ms; sampler within G-C; two grids (home capture) within the 150 MB footprint | LV-2c |
| G2-home | home capture: wall registration of the depth-to-wall fit within G-R's limits in every room of a 3-room run | the sampler in home capture |
| G2-breadth | before the switch opens beyond the owner: 3 homes, 10 rooms, among them 2 with a real level change and 1 glossy or dark floor; zero false MEDIUM or HIGH regions | Release for everyone |

Expectation stated to the owner (unchanged): about ± 3 cm for large platforms, ± 5–10 cm for edges.

## 9. Tests

- **Swift host tests, synthetic grids** (a generator writes cells from a described room, with noise σ 5 mm and
  optional 2 cm drift): flat room; platform along a straight diagonal line; sunken centre (rebase, ring with a
  hole); a table with the floor seen beneath; a sofa against a wall with a RoomPlan footprint; a door sill of 2 cm
  (`belowResolution`); a ramp; an unobserved patch; two platforms of different heights; a poor fit (`applied:
  'none'`, levels without regions); interruption; a low `stairs` box over a flat floor (`boxChecks`).
- **Python**: the same fixtures as JSON, `test_replay.py`.
- **Contract**: `captureV2Contract.test.ts` (block shape, caps, enums, no extra keys), encoder whitelist, bridge
  copy, raw-scan storage keeps the block.
- **Release guard**: per §6.
- No real scan and no per-cell data enters the repo; real scans are read only from the owner's `~/Downloads`.

## 10. Privacy

- The block is derived geometry of the home (polygons and heights), the same class of data as the walls and object
  boxes already in the capture result. It stays in the capture result and the raw scan **on the phone**.
- Nothing of the block is uploaded by LV-2. What reaches the server is only what the person confirms in LV-3 (a
  raised area in the room document) and, later, LV-6c's stair evidence, which is gated by LV-00 decision 4.

## 11. Open points

1. The grid additions are LV-1c's and go into the next native build. RoomPlan window does the build.
2. If G-R passes only with the refine, `alignment.applied = 'wallsRefined'` everywhere and the refine becomes part of
   the placement (also for LV-6).
3. Whether a region's `polygon` is kept at cell resolution (stair-stepped outline) for diagonals is decided on the
   salon scans (G2-edge): the fitted `edges` are what LV-3 uses.

## 12. Review record (rev 1 → rev 2, software architect)

1. The sampler could not be built as written (consumers get no depth; home files may not touch depth) → a
   non-DEBUG depth hook in its own file (§6.2).
2. An invalid block would fail a Release scan → sanitised, dropped on its own, time budget (§4).
3. "Move the grid out of DEBUG" hid a file split, private members, guard lists and `pod install` → named (§6.1).
4. §7 contradicted LV-1c's split → one definition in LV-1c (§5.1, §7).
5. The block lacked the session-frame floor → `floorYSession`, `liveToProcessedDy` (§4), for LV-7.
6. Contract hygiene: per-section `analysis`, block `version`, `baseOffset` separate from `floorDelta`, caps, floor
   polygon requirement, the same floor picked on both sides (§4).
7. Base search window removed (§5.3–§5.5). 8. Lattice statement (§5). 9. Switch mechanism (§6.3).
10. Home capture: injected-session depth is measured, the stop between rooms is not; no live fit; grid swap (§6.3).
11. Interruption keeps the last segment instead of dropping the section (§6.3).

## 13. Rev 3 — LV-2a implementation notes (2026-11-15)

What the offline implementation (`apps/mobile/scripts/lv1/lv2_floor.py`, `replay.py --regions`) does that this spec did not say, or says
differently. LV-2a ran on **synthetic grids only** (`LV-2a-synthetic-results.md`); **every number below is provisional**, a named constant in
`lv2_floor.py` to be calibrated in LV-1. LV-2b (Swift) must follow these notes, or LV-2a is changed first. Spec §4, §4.1 and §5 are otherwise
unchanged.

- **Area is share-weighted for mixed cells (§5.4, §5.6).** A cell holding two usable heights counts `MIXED_CELL_AREA` = 0.5 for each level
  when "cells hold >= 0.25 m2" is tested (level, region). The literal rule counts the edge cells of a tread in full: a 0.9 m wide flight of
  0.25 m treads (0.225 m2) then clears 0.25 m2.
- **Join window (§5.4).** A height joins the nearest level within max(25 mm, 3 x `noiseMad`) (`LEVEL_JOIN_NOISE_K` = 3), not a fixed 25 mm: at
  8 mm cell noise the fixed window tears holes into every level. The first `noiseMad` for separation and window comes from neighbour
  differences of single-height cells (independent noise assumed), the reported one is the MAD of base cells 15 cm from another level.
- **`edges[].riser` is nullable (§4.1).** It is `null`: the grid holds no near-vertical samples (the wall class goes to the DEBUG wall store,
  never to the serialised grid). The contract and `types.ts` of LV-2d must allow `number | null`.
- **Edges (§5.9).** Boundary points are cracks between a region cell and an in-room cell of another level, kept only where a cell of the
  level it steps to (lower for a raised region, higher for a pit) is observed within 1 cell (`EDGE_POINT_WINDOW`; spec text says 2). Lines are
  taken out one at a time (inliers 4 cm), collinear pieces across gaps up to 1 m are one edge, `observed` is the share of its length covered by
  boundary points (so a gap lowers it), boundary points within 12 cm along an accepted line are the same edge, edges are ordered by
  observed x length, edges under 0.3 observed are dropped (the best one is kept, flagged in the diagnostics, when none is left), at most 8.
  `toElevation` is the level the edge steps to, relative to the base.
- **Base and pits (§5.5).** The base is the lowest qualifying level unless that level is a *pit*: not the dominant (largest) level, under 30 %
  of the observed floor (`PIT_MIN_SHARE`) **and** under 3.0 m2 (`PIT_MIN_AREA_M2`). Then the dominant level is the base and the lower one is a
  region of negative elevation. A level lower than the base is always a region with `kind: "pit"`, confidence at most MEDIUM. A sunken room
  section (>= 30 % or >= 3.0 m2) is the base as before (ring with a hole). The boundary blurs by ~0.5 m2 because the area is measured.
- **New `kind` on a region (§4.1):** `"raised"` (default), `"pit"` (elevation < 0), `"tooHighForFloor"` (elevation > 0.60 m, `TOO_HIGH_M`).
  Optional keys: `outlineFallback: true` (the outline was not simple and the convex hull is reported) and `droppedOuterArea` (m2 of other outer
  loops of a diagonal pinch that were not drawn; only the largest loop is kept).
- **Confidence (§5.11) adds:**
  - LOW when the elevation is over 0.60 m (`tooHighForFloor`; kitchen counters, tables, beds stay regions, never an offer above LOW);
  - LOW with reason `stairRun` for >= 3 regions of <= 0.8 m2 each, next to each other (boxes within 0.3 m), rising 0.10-0.25 m per step (one
    missing tread allowed): part of a stair, left for LV-6;
  - HIGH only up to 0.40 m (`MAX_PLAUSIBLE_RAISED_M`);
  - not above MEDIUM when the smallest width is under 1.0 m and the region touches at most one wall (a wall is touched along >= 0.6 m of
    outline within 10 cm of it) or when it is a pit.
  - "Free-standing" (seat-height rule) means wallContact < 0.05. `floorBeneath` is counted over interior cells (edge cells excluded).
- **The grid's zero.** Grid heights are relative to RoomPlan's floor plane, in the session frame (`placement.floorYSession`, the processed
  `floorY` minus the fit's Y translation). They are the same plane; the Swift comment saying "relative to the processed floor" is imprecise.
  *Follow-up, not done in this part:* correct that comment and LV-1 §3.4 wording in the next Swift change.
- **Clipping (§5.8).** Regions are clipped to the floor polygon by cell centre (the mask), then snapped to walls within 7.5 cm; no polygon
  boolean operation. Outlines come from marching squares on a smoothed signed field (3 x 3 binomial; mixed cells are 0, other cells -1) so a
  missing edge cell does not notch them.
- **`sampling.segments`** is `1 + level.restarts` (a scan without `restarts`: 2 when `interrupted`, else 1). `reducedRateSeconds` is not in the
  dump and is 0. An unmeasured fit gives `alignment.applied = 'none'` (a measured fit over the G-R limits does too: peak 3 cm, MAD 3 cm,
  matched fraction 0.5); the floor polygon is the one of the largest polygon area (native picks by bounding box: LV-2d aligns).
- **`belowResolution`** is a count of coherent cell patches under the detectable minimum (a 3 x 3 median offset between max(8 mm, 2 x
  `noiseMad`) and the level separation), not of physical features: one rug may count 3.
- **Offline CLI:** `replay.py <scan> --regions [--regions-out <file>]` (the second flag is an addition); a grid `version` other than 1 gives a
  block without `floor` and a note, no exception.

## 14. Rev 4 — first real scan (2026-11-16)

LV-2a met its first REAL scan: salon scan L1 of the owner's home (personal exception, read only on the owner's Mac; nothing of it is in the repo,
and the tests below stay synthetic). It showed one registration problem the spec did not foresee and two extractor weaknesses. Everything is
`apps/mobile/scripts/lv1` (Python); **every number is provisional** and a named constant of `lv2_floor.py`.

**1. Aliased walls (the finding).** The on-device matcher (`LevelGridMath.swift`, the coarse offset of §3.3 step 1 of LV-1) takes `abs(normal)`,
searches +-1.5 m on both sides of a wall and has no side test. A wall's matched cluster can therefore be the surface of a PARALLEL wall 1.2-1.5 m
away: on L1 one processed wall's cluster lay 1.31 m off, exactly where the partner wall stands (another at -1.37 m against a third wall). It is not drift:
the tracking normal is fine, those walls were seen only early in the scan. The code also gated on `FIT_MIN_WALL_MATCHES = 20` matches where the spec
(LV-1 §7) says 200. The result was a failed G-R on a fit that is good everywhere else (after-fit peaks <= 4.2 cm over 85 % of the points). A
robust refit still leaves 5-11 cm on some walls: RoomPlan's own walls are not rigid to 3 cm.

**2. The alignment gate: a consensus, not an alias hunt (`lv2_floor.alignment_gate`, called from `replay.regions_block`).** The first version of this
rule looked for a parallel PARTNER wall that explained a wall's cluster (aliasing). Checked on a second salon scan (L2) it did not generalise: there a
wall's cluster sat a consistent 31 cm in front of the wall (2429 points, MAD 0.7 cm, the same in three time buckets: a non-wall surface such as a cabinet
face), explained by no wall, and the rule excluded nothing. The cause of a bad cluster is not decidable from per-wall aggregates, so the rule now asks
only whether a constrained majority agrees. The dump has no per-point data; the gate works on the per-wall aggregates of `probe.level.registration`.
Per candidate fit:
- walls under `ALIGN_MIN_WALL_POINTS` = 200 matched points (`small`) or without a numeric peak/MAD (`unmeasured`) do not vote;
- the INLIERS are the walls with |peak| <= `ALIGN_INLIER_PEAK_MAX_M` = 5 cm and MAD <= `ALIGN_INLIER_MAD_MAX_M` = 4 cm (the limits are per wall, so the largest
  point-weighted consistent set is every wall within them); every other voting wall is an `outlier`, whatever the cause. 5 cm is looser than the spec's 3 cm
  because RoomPlan's own walls are not rigid to 3 cm; 4 cm MAD because 3.5 cm was seen on a good wall;
- the fit is accepted when the inliers hold >= `ALIGN_MIN_POINT_SHARE` = 0.60 of ALL matched points (a majority), their point-weighted median |peak| is
  <= `ALIGN_MEDIAN_PEAK_MAX_M` = 3 cm, their directions span >= `ALIGN_NORMAL_SPAN_MIN_DEG` = 60 degrees (two non-parallel directions: both horizontal
  axes constrained; from the processed wall geometry, and for the live fit, which has none in the dump, from the fit's own `normalSpanDeg`) and the
  whole-room matched fraction is >= 0.5 (unchanged);
- `alignment.wallsExcluded` lists `small`, `unmeasured` and `outlier` walls; an outlier carries `aliasedWith` ONLY as information, when a compatible parallel
  wall with overlapping extent stands where its cluster lies (>= 0.5 m, tolerance 15 cm); the decision never uses it.
The numbers were chosen from these principles, not tuned to L1 or L2. Candidates (all are evaluated; `refine` None):
1. `live` on `processed.before`: the app's live -> processed fit judged against the processed walls (the old `walls`);
2. `live` on `live.after`: the same placement judged in the live frame (depth against the live walls after the depth fit);
3. `processed` on `processed.after`: the app's fit plus the depth-to-processed-walls refinement (the old `wallsRefined`).
The accepted candidate with the LARGER inlier share wins (a tie: the smaller median); `--refine` forces the third, `refine=False` only the first.
`alignment.applied` is therefore `'live' | 'processed' | 'none'` (renamed from `walls | wallsRefined | none`; read §4 so, the contract of LV-2d follows). The
alignment block gains `evidence` (which aggregate decided), `pointShare` (inlier share), `medianPeak`, `normalSpan`, `wallsUsed` (inliers) and
`wallsExcluded` (`{id, reason, matched, peak, aliasedWith}`, at most 64); `wallPeak`/`wallMad` are the worst over the inliers. No candidate accepted gives
`applied: 'none'`, with the numbers of the first candidate. Sensitivity (inlier limit 3/5/8 cm x share 0.5/0.6/0.7): both scans give `live` on `live.after`
in every cell except share 0.7 with the 3 cm limit, where both give `none`.

**Caveat, open.** `live` on `live.after` says depth matches the live walls; it does not say that the live -> processed fit places the live room on the
processed walls. On L1 that fit is off by about 36 cm against the processed walls (every non-aliased wall shows +-33..40 cm in `processed.before`), so
horizontal positions in the processed frame (edge ends, wall contact, polygon clipping) carry that error; heights, elevations and the step's shape do not.
G2-edge (+-10 cm at both ends) cannot be judged on L1 until the placement is fixed (follow-up below).

**3. Step edges (§5.9).** On L1 the raised region's boundary to the base was extracted as ONE 0.5 m edge, though the boundary is a straight run of
about 2.3-2.7 m. Cause: a real step is not sharp in the grid. Measured across the boundary: the base side has a shadow band about 25 cm wide where a
quarter to a half of the cells are unobserved; the raised side has a band about 25 cm wide where a third to a half of the cells hold ONE intermediate
height; only about a fifth of the cells at the lip are mixed two-height cells (the lip hides the floor at its foot); the boundary meanders by +-5-7 cm. Of
1226 boundary cracks of the region only 20 had a cell of the lower level within one cell, so 20 points were left for the line search. Fixes:
- a crack also counts when the lower level is observed beyond it within `EDGE_SHADOW_CELLS` = 8 cells, with no region cell on the straight way (the riser band);
- `EDGE_INLIER_M` 0.04 -> 0.10 (the blurred boundary is a band, not a ruled line);
- `observed` counts each boundary point as supporting `EDGE_COVER_M` = 0.10 m to each side along the line (20 cm bins), not one cell;
- a weaker line in the riser band of a stronger one of the same region (same side; parallel and overlapping, or both ends within `EDGE_BAND_DUP_M` = 0.35 m
  of it) is dropped (`_same_band`), so the band does not produce a second and third edge.
Tests: the seeded case `step_band` (`lv2_synth.py`: a 30 cm step 34 degrees off the room axis, the band statistics above as numbers) gives one edge of the
full length, within 3 degrees, observed >= 0.9; the same case under the old constants fragments (shorter edge, lower `observed`). The clutter checks and all
earlier cases are unchanged and green.

**4. Coverage (§4.1, LV-1 §3.5, G-V).** `floor.coverage` is now the share of the free floor (polygon outside object footprints) whose cells hold a usable
height within 5 cm (`COVERAGE_LEVEL_TOL_MM`) of a FLOOR level: the base and the level of every offered (MEDIUM or HIGH) region; never furniture levels.
`floor.coverageBaseAndTop` counts the base and the single largest offered level only (the figure before Rev 4). `diag["coverage_any_usable"]` is the share
with any usable height (not serialised). **G-V uses `coverage`** (LV-1 §3.5: "a median within 5 cm of a floor level, base or the raised side": several raised
sides count). The block key is new; contracts must allow it.

**5. Results (words and numbers; checked on two scans).**
- **L1.** `applied: live` on `live.after`: 5 inlier walls, 86 % of the matched points, median |peak| 0.9 cm, worst 4.2 cm, normals span 89 degrees; outliers:
  two walls (2114 and 838 points, clusters 1.30 and 1.38 m off), plus two walls under 200 points. `processed.before` fails (4 % inlier share); `processed.after`
  is accepted too (60 %, median 2.9 cm) but has the smaller share. One raised region +29.1 cm (tape 30), 13.8 m2, MEDIUM; main edge 2.7 m at 36 degrees to the
  processed x axis, observed 0.71 (plus a 1.1 m continuation, observed 0.31); coverage 0.69 (0.77 counting any usable cell). Six more regions are LOW
  (furniture, counters, 63 and 105-120 cm); three ramps.
- **L2 (the check).** `applied: live` on `live.after`: 6 inlier walls, 83 %, median 0.6 cm, worst 3.1 cm, span 90 degrees; outliers: the 31 cm cabinet-face wall
  (2429 points), a wall 1.33 m off (1159) and a 59 cm one (238), one wall under 200 points. `processed.after` fails (54 %). One raised region +30.9 cm, 10.3 m2,
  MEDIUM; main edge 2.95 m at 30 degrees, observed 1.00; coverage 0.63. Both scans stay below the G-V 0.80.

**6. Follow-up (Swift, after the scan session; needs a new phone build).** `LevelGridMath.swift` wall matcher: side-aware matching (a cluster must be on
the side of the wall its normal says, with the sign recorded), nearest-compatible-wall assignment (a cluster is assigned to the closest compatible wall,
so a parallel wall's surface is not taken), the 200-point minimum instead of 20, and the fit weighted by the surviving walls only. Also the live -> processed
fit (`matchRoomWalls`, 62 cm RMS on L1) should be re-solved from the surviving walls, or replaced by the depth fit, so that horizontal positions land
on the processed walls. LV-2b (Swift extractor) ports the gate, the riser-band edge rules and the coverage definition above.

### Rev 5 — on-device matcher fix (2026-11-16, item 6 implemented in `LevelGridMath.swift`, DEBUG only)

- **Processed candidate schedule (`levelFitProcessed`).** The processed fit starts from the app's live -> processed placement, which can be far off
  (36 cm on L1; a 13 degree yaw at 4 m is about 0.9 m). Bands 0.25 -> 0.6 -> 1.0 m (behind = front) are tried: the first one where a wall reaches 200
  matches and the next wider band does not bring more such walls is solved with (facing, nearest wall and the minimum apply in every pass); `after` is
  re-registered with the narrow 0.25 m band; the JSON has `bandUsedM` (the `before` numbers use that band). If even 1.0 m acquires nothing,
  `processed` is `available: false` with `reasonCode: 2` (1: no walls; the probe JSON is numbers and booleans only) (no empty identity fit). The live candidate keeps the narrow band. The
  consequence paragraph below therefore applies to the live fit only.
- **Side-aware.** A depth point matches a wall only on the room side of its plane within `levelSideBehind` = 0.25 m ... `levelSideFront` = 0.25 m, and
  only if its normal faces the room (signed dot >= cos 20 degrees; was `abs`). The room side of a wall: from the processed floor polygon when it is the real one
  (`floorPolygonSource` 1; probes 15 cm either side, `LevelWall.roomSide`), else from rays along +-n that hit other walls 0.5 m or more away: one side
  hit means the room is there, both sides hit means the nearer one is inward, none means +n; `roomSideAmbiguous` is set per wall when both hits are
  within 40 % of each other or nothing was hit. Known limit: a free-standing partition gets one face as its room side, its far face is not matched. The front limit must stay under the 31 cm cabinet face of L2 (a 0.40 m limit took it); the behind limit is the same so
  a depth/wall misregistration of up to 25 cm still acquires. Consequence: start offsets over 25 cm (the 36 cm live -> processed placement of L1) are
  no longer matched by the live fit (the processed candidate widens, see above).
- **Nearest compatible wall.** A point goes to the nearest wall by |perpendicular distance| among the walls that accept it (a tie: the lower index).
- **200-point minimum.** `levelMinWallMatches` 20 -> 200: a wall with fewer matched points is still listed but does not count in the fit, the totals
  (`compatible`, `matched`, `matchedFraction`, `rmsCm`) or the span test.
- **Serialisation (additive).** Per wall `rejectedOppositeSide` (compatible under the old rules, refused now), `reassigned` (lost to a nearer wall),
  `roomSide` (+1/-1); on the registration `smallWalls`. Existing keys keep their meaning, except that the totals now exclude walls under 200 points
  (the replay's own gate already treats them as `small`). `replay.py` is unchanged (`FIT_MIN_WALL_MATCHES` there is still 20, offline only).
- **Tests.** Host tests in `LevelGridTests.swift` (synthetic): parallel walls 1.3 m apart, cabinet face at 0.31 m inside/outside the band, 150-point wall excluded
  from the fit, clean room equals the legacy peak within 1 mm, clockwise walls, the processed schedule (36 cm + 13 degrees converges, 3.5 m away gives no fit; the older 30/-20 cm box and far-room tests run on it), clockwise L-shape and
  notched box, partition. `run-host-tests.sh level levelbridge levelprobe` runs the three level suites. Two older tests moved their synthetic misregistration inside the band.
- **Needs the phone.** A new Debug build (owner/main window builds it; nothing was built here) and 1-2 verification scans of the salon (L1 type and the L2 cabinet
  case): `processed.before` walls must no longer show clusters at 1.3 m / 0.31 m, with `rejectedOppositeSide` > 0 on those walls.

## 15. Rev 6 — step edges completed up to the walls (2026-11-16, Python only: `lv2_floor.py`, `lv2_synth.py`, `test_lv2_floor.py`)

Owner's tape (salon): the step is ONE straight edge, 405 cm, from a console against a wall to the stair's inner wall. The extractor saw 2.69 m (L1) and
2.95 m (L2): furniture hides the rest (coverage 63-69 %). RoomPlan knows the walls and a step edge is straight, so the main edge of an OFFERED (MEDIUM/HIGH)
region is completed to the walls it runs into (`_extend_main_edge`). All numbers are named, provisional constants of `lv2_floor.py`.

- **Walls.** The processed wall segments plus the floor-polygon edges (angle to the line at least `SNAP_ANGLE_DEG`). Extension per end at most `EDGE_EXT_MAX_M` = 1.5 m;
  no wall within it: the end is left as seen (nothing partial).
- **Contradiction stops it.** Along the stretch, both sides of the line at `EDGE_EXT_SIDE_M` = 0.30 m (outside the riser band) are read. Observed cells of the SAME
  level on both sides (or the step the wrong way round) over a run longer than `EDGE_EXT_CONTRA_M` = 0.30 m stop the extension where the run starts (`stopped`).
  Let through: unobserved cells, cells under furniture footprints, mixed cells, and a lower level next to the line that differs from the one across it (an
  intermediate tread is consistent with the step). A bend or a free end therefore stops it (both sides at the same level beyond the corner).
- **Merge first.** A same-region piece parallel within `SNAP_ANGLE_DEG`, with both ends within `EDGE_INLIER_M` of the line, on the same side and a gap up to
  `EDGE_MERGE_GAP_M` = 1.5 m (gap not contradicted) joins the main edge; a piece that is not collinear stays separate.
- **Reporting.** Every edge has `observedLength`, `inferredLength` (the extended or bridged parts) and `endKinds: [a, b]` of `observed | wall | stopped`
  (`wall`: pinned to a wall as before or reached by the extension). `observed` is now `observedLength` over the full length.
- **Confidence.** Computed on the observed edges and outline as before; the extension never raises it. A HIGH region whose main edge was extended keeps HIGH only
  with walls at both ends and `observed` >= `EDGE_EXT_KEEP_OBSERVED` = 0.5; otherwise it drops to MEDIUM.
- **Outline.** For an end that reached a wall, the unobserved or furniture-footprint cells on the raised side within `EDGE_EXT_FILL_DEPTH_M` = 0.5 m of the
  added stretch (connected to the region, never cells seen at the lower level) join the region: the outline follows the extended line. `diag.regions[].edgeExtension`
  has the before/after lengths and areas; wallContact, width and the confidence caps use the outline as observed.
- **Tests** (`Rev6EdgeExtension`, seeded synthetic): middle seen with both ends hidden -> `wall`/`wall`; one end against observed same-level floor -> `stopped`;
  a bent step not carried across the bend; a free-standing podium untouched; an intermediate tread does not stop it; wall beyond the maximum; flat and plain
  steps unchanged; never raised. The old-rules fragmentation test switches the extension off for its comparison.

Real scans (owner's home, read only; numbers only, nothing stored): see the report of the Rev 6 run. Limits: horizontal positions of walls carry the live ->
processed placement error (L1: about 36 cm), which moves where the line meets a wall; the stair's inner wall is not known to be a processed wall; the extension
looks at one main edge per region only; an intermediate tread under 0.25 m2 is not offered as a region.

## 16. Rev 7 — LV-2b: the Swift floor extractor (2026-11-21, DEBUG build only; numbers only)

`apps/mobile/modules/capabilities/ios/LevelExtractor.swift` (new, whole file `#if DEBUG`, Foundation only, no clock, no logging): a port of
`lv2_floor.py` as of Rev 6, same algorithm in the same order, same named constants (`LevelFloorK`, 110 values generated from `CONSTANT_NAMES`; the
parity test compares every one with the Python module's own value). Input: cell rows (`LevelFloorCell`), session -> processed transform, floor polygon,
walls, object footprints, alignment, sampling. Output: the `architecture` block (`floor` section "lv2-1", Rev 3-6 fields incl. `kind`, `observedLength`,
`inferredLength`, `endKinds`, `coverageBaseAndTop`, `edges[].riser` null) as a JSON-compatible dictionary, dropped whole over 64 kB.
Also ported: the Rev 4 alignment consensus gate (`levelFloorAlignmentGate`, `levelFloorChooseAlignment`, candidates A processed.before, C live.after,
B processed.after, the larger inlier share wins, a tie the smaller median).

**Wiring (all DEBUG).** `LevelGridMath.swift`: `levelAssembleFull` (the old `levelAssemble` is its wrapper) also returns the live and processed `LevelFit`;
`LevelGrid.floorCells` builds the extractor's rows from the full grid with the serializer's shift and Int rounding and the same mode split;
`levelArchitecture` assembles candidates, polygon, walls, objects and runs the extractor; `LevelBuildInput` gains `floorPolygon` (only when
`floorPolygonSource == 1`, else the result is `unplaced`) and `floorObjects`. `RoomFrameProbe.swift` calls it off main inside `assembleLevel` and exposes
`architectureBlock`; `RoomCaptureHost.completeScan` sets the TOP-LEVEL `result.architecture` (two DEBUG lines), not `probe.*`. `level.architectureMs` is the
extractor time. Sanitised, validated as JSON on its own (an invalid block is removed alone by `levelScanResultForStorage`, never the scan), dropped whole on
any failure. **Delivery:** the bridge copy keeps it (JS types declare the strings; the numbers-only whitelist applies to `probe` only) and strips only the
grid; the raw scan store keeps the result unchanged. **Never uploaded:** `createCaptureRoom` and the home uploader post bodies built field by field from the
normalizer's output (`buildCapturePayload`, `buildLayoutBody`, `CaptureHomeRoomBody`), no path spreads the scan; the only path that carries the whole stored
file is the DEV-only, owner-initiated Share of a raw scan (`settings/raw-scans.tsx`), the same as for `probe`. **Floor choice:** the probe now picks the
floor of the largest polygon AREA (`levelPlacementRoom`, `levelFloorLargestPolygon`), like Python; placement elsewhere keeps its bounding-box pick.
**Budget:** a deadline (300 ms) is checked between the stages and before each region, so a slow run stops at most one region late and gives no block;
the footprint is measured after the extractor's cell copy.

**Parity (G2-parity: elevation 1 mm, vertices 1 cm), `tests/run-host-tests.sh levelextract`.** The Python reference runs on synthetic grids of `lv2_synth.py`
(`LevelExtractorParityGen.py`, scratch folder, nothing stored) and Swift gets the identical extractor inputs.
- 35 cases (26 acceptance scenarios at 8 mm cell noise + step_*, poor_fit, box, platform45, sunken_big), 37 regions, 71 edges: 0 mismatches in region count,
  kind, confidence, reachable, low rules and caps, edge count and `endKinds`, level count, `belowResolution`, unknown, ramps, boxChecks; max difference
  elevation, outline distance (symmetric vertex-to-outline), edge length and end points, area share and ratios: all under 0.00005 (m, or share).
- 147 cases (all 40 scenarios + the 9 step cases, seeds 1-3), 150 regions, 295 edges: same, 0 differences. 110 alignment-gate calls (regions_block's own and
  8 hand-made: outliers, small, unmeasured, alias partner, no inlier, no geometry): equal in every field.
- 4 of the owner's real scans (read in place, never stored; the fixture lived in a scratch folder and was deleted): 16 regions, 28 edges, 0 differences.
  Python sanity numbers: salon scans +29.1 and +30.9 cm, main edge 3.89 and 4.12 m (`applied live`, `live.after`).
- Cost, `-O`, M-series Mac: slowest synthetic case (19 m2) 52 ms; `-Onone` 0.35-1.5 s. Not the phone: G2-cost (150 ms) needs the device; the 300 ms budget
  drops the block on overrun.

**One porting finding.** Douglas-Peucker on a stair-stepped lattice ring is full of exact distance ties, and the first wins. Python's `math.hypot` (3.10+) is
correctly rounded, the C library's differs in the last bit, which alone flipped a vertex (4.5 cm outline difference on `patches`). The port therefore uses a
correctly rounded hypot (`lfHypot`, double-double with fma). No change to `lv2_floor.py`. Anything that compares float distances for a first-wins rule in
another port needs the same.

**Release.** The file is in `PROBE_FILES` of `RoomProbeReleaseGuardTests.py` (whole-file DEBUG, no logging, no simd/ARKit, its names and the `architecture` key
only in the probe files, the bridge strip present); the guard and the other three release guards pass. Object-level check (iphonesimulator SDK, `-O -wmo` of the
probe sources, with and without `-D DEBUG`): 0 matching symbols in the Release object, 40 in Debug. Not done: a full Xcode Release build (needs `pod install`).

**Open for LV-2c/2d and the device.** (1) Done in Rev 7 (floor choice by area, above). (2) Sampling `reducedRateSeconds` is 0 (no thermal tracking in the probe). (3) Device: a Debug build must show the top-level `architecture`
in a stored scan and in the JS result, and `level.architectureMs` on the phone.

## Rev 8 — step edges bounded by obstacles (2026-11-21, rev 2 after architect review; Python reference first, then Swift parity; Rev 6 and 7 live on `test/lv-floor-step`)

Motivation: salon L1. Rev 6 extends only to processed walls and floor-polygon edges within 1.5 m; the edge ran (5.64, 5.68) to (6.26, 2.46), `['observed','wall']`, 10.9 degrees off the axes,
just beyond `SNAP_ANGLE_DEG` 10; its north end sat on the east face of a 35 cm `stairs` box (a tread). A ray from there at 10.9 degrees passes 0.6 m east of the wall stub w-1 where the tape
says the edge ends (4.05 m) and would stop on the box face (about 3.2 m). So the rule is snap first, extend second. Prototype: `/private/tmp/claude-501/lvdev/lv2_proto.py` (scratch).

**Order for the main edge of an offered (MEDIUM/HIGH) region, per region:**
1. **Obstacle faces** (processed frame, all >= `FACE_MIN_M` 0.5 m): RoomPlan walls (interior stubs included, `suggested`/vetoed objects excluded), the four faces of each `stairs` box
   (not vetoed, not on observed flat floor), columns. A stairs box is a **tread** only if the region overlaps >= 15 % of its footprint AND its top is within 15 cm of the region's elevation (or of a tread height in a detected run): never a snap target
   and never a stop; its footprint cells count as neither support nor contradiction, and are treated as unobserved only within the 1.5 m extension cap (`EDGE_EXT_MAX_M`), never beyond it. Any other stairs box
   on the snapped line (a real stair) STOPS the edge at its near end (kind `obstacle`).
2. **Snap.** Axis = the polygon wall direction nearest to the edge; if the edge is within `SNAP_AXIS_DEG` 12 of it (and more than 0.5 degrees), choose the target face: parallel to the
   axis within `SNAP_FACE_DEG` 3, nearest point within `SNAP_REACH_M` 1.2 of an end, line within `SNAP_OFFSET_M` 0.6 of that end; nearest line wins. Refit the edge to that line (axis
   direction, the face's coordinate); refuse when an observed end moves more than `SNAP_SHIFT_MAX_M` 0.5 (provisional: fitted on L1 and L2 only, to be checked on the held-out scans). Report `snapped`, `snapAngleDeg`, `snapShifts`.
3. **Extend** each end that is not on a wall, at most `EDGE_EXT_MAX_M` 1.5 m (unchanged), to the first of: a wall/floor-polygon edge (as Rev 6), or the near end of an obstacle face **on the
   snapped line** (within `STUB_ON_LINE_M` 0.05), or a perpendicular obstacle face. The Rev 6 contradiction scan runs along the stretch (`stopped`).
4. End kinds `observed|wall|obstacle|stopped`; an `obstacle` end reports `obstacleFaces` (per end, two points or null) and `obstacleTypes` (per end). `inferredLength` covers the snap shift and the extension.
   Confidence is never raised; `EDGE_EXT_KEEP_OBSERVED` applies as before. No snap -> Rev 6 unchanged.

**Prototype results (geometry only, numbers):**
- **L1:** snap 10.9 degrees, target x -> 5.808 (shifts 0.45 / 0.04 m), edge (5.809, 1.598) to (5.808, 5.675) = **4.077 m** (tape 4.05), angle 0, kinds `['obstacle','wall']`,
  observed 0.44, 0.291 m, MEDIUM. Without the tread rule the north end is `stopped` at 3.22 m.
- **L2** (unplaced; run with the alignment gate forced, geometry only): refined placement: snap 4.2 degrees, 4.21 m, `['wall','wall']`, 0.308 m, MEDIUM; the live fit: no snap
  (shift 0.56 > 0.5), 4.12 m, `['observed','wall']`.
- **L5** (flat bedroom): no offered region, no edge, nothing to snap.

**Tests:** synthetic: edge ending on a stairs-box face, a collinear wall stub, a perpendicular face; beyond 1.5 m; behind a contradicting same-level run (`stopped`); 11 and 13 degrees; a
tread box straddling the edge (not a stop); furniture, vetoed box, `suggested` object and a short stub are not obstacles; unchanged block without an obstacle. Swift parity as Rev 7
(zero differences on the synthetic cases and L1). Constants provisional until the held-out scans of LV-3 Rev 3 §9.

### Rev 8 implementation notes (2026-11-21; numbers only; Python `lv2_floor.py`, Swift `LevelExtractor.swift` DEBUG, same algorithm, 13 new named constants in both)

**Constants (all provisional, in `CONSTANT_NAMES`, compared by the parity test):** `SNAP_AXIS_DEG` 12, `SNAP_AXIS_MIN_DEG` 0.5, `SNAP_FACE_DEG` 3, `SNAP_REACH_M` 1.2, `SNAP_OFFSET_M` 0.6, `SNAP_SHIFT_MAX_M` 0.5, `FACE_MIN_M` 0.5, `STUB_ON_LINE_M` 0.05,
`OBSTACLE_END_TOL_M` 0.05, `TREAD_OVERLAP_MIN` 0.15, `TREAD_TOP_TOL_M` 0.15 (was 0.10; L1's platform tread sits at 0.097, 3 mm from the old cliff; provisional, LV-3 `treadTopTolerance` equal), `BOX_FLAT_OBSERVED_MIN` 0.6, `BOX_FLAT_ELEV_M` 0.03 (the last two are LV-3 §3.6's veto numbers: footprint observed >= 0.6, flat within 3 cm of the base; `SNAP_AXIS_MIN_DEG`, `OBSTACLE_END_TOL_M` and the three `TREAD_*` / `BOX_FLAT_*` thresholds are not named in the spec text).

**Block (additive, main edge only):** `snapped: true`, `snapAngleDeg`, `snapShifts [a, b]` only when snapped; `obstacleFaces [[[x,z],[x,z]] | null, ...]` and `obstacleTypes ['wall'|'stairs'|'column'|null, ...]`, one entry per end in the order of `endKinds`, present when an end is `obstacle` (the contract with LV-3: one shape, no singular fields; LV-3 keeps a synthetic fixture of this block, `src/capture/__fixtures__/lv2StubBlock.json`, and tests it); a type is `wall`, `stairs` or `column`. `diag["obstacles"]` (not serialised) lists every face. Edges that did not snap carry none of the new keys.

**Results (processed frame, refine forced as in the prototype; L1 shown also in the room frame of the prototype):**
- **L1:** applied processed, one offered region +0.291 m MEDIUM (baseOffset -0.035), snap 10.85 degrees, shifts 0.450 / 0.042, edge room frame (5.809, 1.598) to (5.808, 5.675) = 4.077 m, angle 0, endKinds obstacle (wall stub, face 1.60 m long) / wall, observed 0.442, inferred 1.946 m.
  The tread box (top 0.388 above the base, region 0.291: difference 0.097 against the 0.10 limit, margin 3 mm; footprint overlap 0.33) is a tread; the three other stairs boxes have overlap 0.0 (tops 0.336, 0.035, 1.66).
- **L2:** the alignment gate gives `none` (unplaced), no edge. Geometry only (gate forced): refined placement snap 4.22 degrees, 4.132 m, `obstacle` (a 1.58 m stairs box, overlap 0.0, so a stop, not a tread) / `wall`, +0.308 m MEDIUM (the prototype's row said `wall`/`wall` 4.21 m: it had no stop at a non-tread box); live fit: no snap (shift 0.56 m > 0.5), 4.122 m, `observed` / `wall`.
- **L5:** no offered region, no edge, nothing to snap (3 LOW regions as before).

**Synthetic cases (`lv2_synth.py`, `stub_*`, 12 cases; `Case.walls`, box yaw):** L1 mimic (stub + 1.2 m flight + 35 cm tread box straddling the line): snapped 11.5 degrees, both ends within 2 cm of x = 4.4, north end on the stub's near end (z 0.8), not the box face (z 1.6); without the tread rule the end stops on the box face; flat room with stub and stairs box: no region, the box not an obstacle;
non-tread 1.2 m box: end on its near face (z 1.6); box turned 20 degrees: end left as seen, no face; column: end on its face (z 1.8); obstacle 1.8 m away: end `observed`; contradiction: `stopped`; 11 degrees snap, 13 do not; 0.4 m stub, furniture, `vetoed` and `suggested` boxes: no obstacle; no new keys without a snap; never raised. Python: 81 tests (was 68) pass.

**Rev 8 alignment choice (2026-11-21).** The consumer (LV-3) cuts with the processed room polygon, interior walls and stairs boxes, so the extractor uses the placement in that frame: when the depth-refined candidate `processed.after` passes the gate it is chosen, even if `live.after` / `processed.before` has the larger inlier share; only when it fails does the previous rule apply (larger share among the passing, a tie the smaller median). Python `replay.regions_block` and Swift `levelFloorChooseAlignment` (parity, synthetic tests: live higher share + processed passes -> processed; processed fails -> live). `alignment.candidates` (new key, all candidates in order: `evidence`, `passed`, `share`) records the gate. Default path (no `--refine`) on the owner scans: L1 -> processed (share 0.604 against the 0.60 limit, a 0.4 % margin; live.after 0.855): snapped 10.85 degrees, 4.077 m, obstacle (wall stub) / wall, +0.291 m MEDIUM; the JS derives one drawable polygon. If L1's processed share falls under 0.60 the choice falls back to `live.after`: 3.891 m, not snapped, `observed` / `wall`, no drawable candidate (measured only, "shape"). L2 -> live (processed 0.541 fails): 4.122 m `observed` / `wall`, unsnapped, +0.309 m MEDIUM, measured only in the JS. L5: no region.

**Parity (Swift, `run-host-tests.sh levelextract`):** 53 cases (synthetic incl. 15 stub cases and 3 flagged variants; `stub_tread_in/out`, `stub_l1` added with the 0.15 tread tolerance and the LV-3 contract fixture), 57 regions, 98 edges, 16 snapped edges, 14 obstacle ends: 0 differences (elevation, outline, edge ends, key sets, face points, types, `diag.obstacles`). Seeds 1-3: 186 cases, 191 regions, 349 edges, 31 snapped, 24 obstacle ends: 0 differences. Real scans L1, L2, L5 with refine (read in place, fixture deleted): 11 regions, 21 edges, 1 snapped edge: 0 differences.
Also run: `level levelbridge levelprobe` host tests, the four release guards (`RoomProbeReleaseGuardTests.py` incl.), `test_replay.py` 42, `test_lv5a_ceiling.py` 29, jest `captureV2Contract` + `captureNormalizer` 64: all pass.

**Where this follows or differs from the text above:**
1. `inferredLength` counts the along-line extension and merge gaps only; the lateral snap shift is reported in `snapShifts`. A snapped edge counts as inferred for the HIGH to MEDIUM rule (`extended` is true), so a HIGH region with a snapped edge keeps HIGH only with walls at both ends (an `obstacle` end is not a `wall` end here, as in the prototype) and observed >= 0.5.
2. Collinear obstacle faces: an observed end that lies inside the face's span is drawn back to its near end (kind `obstacle`), unless the edge would fall under `EDGE_MIN_LEN_M`. A face across the line counts for stairs boxes and columns only (a wall across is a `wall` end, Rev 6 unchanged). A box face crossing the line at an angle that is neither within `SNAP_FACE_DEG` of parallel nor of perpendicular blocks that end: it stays as seen, no `obstacle` kind.
3. After a snap an end that was pinned to a wall stays `wall` only while the snapped line still meets a wall line within `SNAP_DIST_M`.
4. The tread clause "or of a tread height in a detected run" is not implemented (the stair run is decided after the regions); a tread is: overlap >= 0.15 and top within 0.10 of the region's elevation. The box top is the object's `y1` above the processed floor minus the base (Swift: the probe passes centre Y + height / 2, `RoomFrameProbe.levelFloorObjects`, one argument, and `levelArchitecture` subtracts `floorY`).
5. No producer exists for `column` objects or for `vetoed` / `suggested` flags: neither the raw scan nor RoomPlan's object categories carry them. Both sides read them when present (parity cases set the flags); a flat-floor stairs box is vetoed by the extractor's own box check.
6. `LV-3` Rev 3 §14 was read from the `renoda-lv-3` worktree (it is not on this branch).
