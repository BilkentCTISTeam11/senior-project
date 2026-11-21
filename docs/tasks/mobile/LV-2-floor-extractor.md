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
    applied: 'live' | 'processed' | 'none';       // as emitted: the placement in the live session frame, the processed-frame placement, or no usable fit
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

## Rev 8 — step edges bounded by obstacles (2026-11-21, rev 2 after architect review; Python reference first, then Swift parity; Rev 6 and 7 live on `test/lv-floor-step`)

Motivation: salon L1. Rev 6 extends only to processed walls and floor-polygon edges within 1.5 m; the edge ran (5.64, 5.68) to (6.26, 2.46), `['observed','wall']`, 10.9 degrees off the axes,
just beyond `SNAP_ANGLE_DEG` 10; its north end sat on the east face of a 35 cm `stairs` box (a tread). A ray from there at 10.9 degrees passes 0.6 m east of the wall stub w-1 where the tape
says the edge ends (4.05 m) and would stop on the box face (about 3.2 m). So the rule is snap first, extend second. Prototype: `/private/tmp/claude-501/lvdev/lv2_proto.py` (scratch).

**Order for the main edge of an offered (MEDIUM/HIGH) region, per region:**
1. **Obstacle faces** (processed frame, all >= `FACE_MIN_M` 0.5 m): RoomPlan walls (interior stubs included, `suggested`/vetoed objects excluded), the four faces of each `stairs` box
   (not vetoed, not on observed flat floor), columns. A stairs box is a **tread** only if the region overlaps >= 15 % of its footprint AND its top is within 10 cm of the region's elevation (or of a tread height in a detected run): never a snap target
   and never a stop; its footprint cells count as neither support nor contradiction, and are treated as unobserved only within the 1.5 m extension cap (`EDGE_EXT_MAX_M`), never beyond it. Any other stairs box
   on the snapped line (a real stair) STOPS the edge at its near end (kind `obstacle`).
2. **Snap.** Axis = the polygon wall direction nearest to the edge; if the edge is within `SNAP_AXIS_DEG` 12 of it (and more than 0.5 degrees), choose the target face: parallel to the
   axis within `SNAP_FACE_DEG` 3, nearest point within `SNAP_REACH_M` 1.2 of an end, line within `SNAP_OFFSET_M` 0.6 of that end; nearest line wins. Refit the edge to that line (axis
   direction, the face's coordinate); refuse when an observed end moves more than `SNAP_SHIFT_MAX_M` 0.5 (provisional: fitted on L1 and L2 only, to be checked on the held-out scans). Report `snapped`, `snapAngleDeg`, `snapShifts`.
3. **Extend** each end that is not on a wall, at most `EDGE_EXT_MAX_M` 1.5 m (unchanged), to the first of: a wall/floor-polygon edge (as Rev 6), or the near end of an obstacle face **on the
   snapped line** (within `STUB_ON_LINE_M` 0.05), or a perpendicular obstacle face. The Rev 6 contradiction scan runs along the stretch (`stopped`).
4. End kinds `observed|wall|obstacle|stopped`; an `obstacle` end reports `obstacleFace` (two points) and `obstacleType`. `inferredLength` covers the snap shift and the extension.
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
