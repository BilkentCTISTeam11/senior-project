# LV-2 — Floor extractor and the `architecture` block (spec)

Status: rev 1, 2026-11-13. Written before the LV-1 device run; every threshold marked † is set by that run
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
  version: 1;
  frame: 'processed';          // the frame of `walls`, `floors`, `objects` in the same result; metres
  extractor: string;           // "lv2-1": family and revision; an unknown family is ignored by the normalizer
  sampling: { cell: number; stride: number; frames: number; seconds: number; reducedRateSeconds: number;
              interrupted: boolean; cellCapHit: boolean };
  alignment: {
    applied: 'walls' | 'wallsRefined' | 'none';   // the app's wall fit, that fit plus the depth-to-wall refine, or no usable fit
    wallPeak: number; wallMad: number;            // worst |peak| and MAD of the signed wall distance over walls with >= 20 matches, m, for the transform applied
    matchedFraction: number;
    degenerate: boolean;                          // matched wall normals span under 30 degrees: one direction unsolved
    floorY: number;                               // processed floor Y (the mean corner Y of RoomPlan's floor)
    floorDelta: number | null;                    // depth floor minus floorY, m; null when no depth floor was found
  };
  floor?: CaptureFloorLevels;    // this spec, §4.1
  ceiling?: unknown;             // LV-5a / LV-5b / LV-5d
  stairs?: unknown;              // LV-6 (StairEvidence[]; its `fit` and `floorY` are read from `alignment`)
}
```

- **Frame.** Everything is in the processed RoomPlan frame, like the objects. This replaces `frame: 'arkitWorld'` of
  LV-00 §4. The normalizer applies its own `meta.frame {rotation, minX, minZ}` and floor shift, as for objects.
- **Zero of heights.** Elevations in `floor` are relative to the **depth floor** (`floorY + floorDelta`), not to
  RoomPlan's floor: depth is compared with depth (LV-00 §3 "Alignment", vertical). When no depth floor is found there
  is no `floor` section.
- `alignment.applied = 'none'` (no wall fit, or G-R's limits† failed for this scan): `floor.levels` are still
  reported (heights do not need the horizontal fit), `floor.regions` is empty and `unplaced: true`.
- Numbers, booleans, enums and polygons only (CON-12). No cell grid, no depth, no image, no mesh, in any build.

### 4.1 `floor`

```ts
CaptureFloorLevels {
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

1. **Cell heights.** A cell is usable with `upCount ≥ 3`† and MAD ≤ 15 mm†. A cell over the MAD limit is split in two
   modes (2-means on its reservoir); a mode with ≥ 6 samples and its own MAD under the limit is a usable height. A
   cell can therefore carry a low and a high height. (Python needs this from the serializer: §7.)
2. **Band.** Heights from −1.2 m to +1.2 m about `floorY`. Higher up-facing surfaces are furniture tops and are not
   read.
3. **Base floor.** Largest KDE mode (count-weighted, σ 10 mm†) of the cells inside the floor polygon within ±10 cm of
   `floorY` → `floorDelta`. All heights are re-zeroed to it.
4. **Levels.** KDE over the usable heights inside the polygon grown by 10 cm; a peak is a level when its cells hold
   ≥ 0.25 m²† and it lies ≥ max(3 cm, 3 × `noiseMad`)† from every stronger level. A height joins the nearest level
   within ±2.5 cm†. Differences under the minimum are counted in `belowResolution` (door sills, rugs).
5. **Rebase.** The base is the **lowest** level holding ≥ max(1.0 m², 10 % of the observed floor)† (M8-00 item 6:
   lowest is the base, the rest is raised). When that is not the level of step 3, elevations are re-zeroed to it and
   `floorDelta` is updated; the normalizer then moves its floor (LV-3 §4).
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

- The grid, the wall store, the fit and the extractor move out of `#if DEBUG`. The **grid serializer**, the probe
  summary (`levelAssemble`), the setups `level2/3/4` and everything under `probe.level` stay DEBUG; the Release guard
  (`RoomProbeReleaseGuardTests.py`) is rewritten to assert exactly that split (no `upMedianMm`, `gridDropped`,
  `probe.level` strings in Release).
- A production `LevelSampler` is a second `RoomFrameTap` consumer with the LV-1 rules: tracking `.normal`, one depth
  copy per tick, no `ARFrame` retained, no delegate, touched only on the tap's serial queue, read at Done after the
  tap is idle. Stride and rate are the values G-C chose†.
- The grid lives in memory for the scan and is released at teardown. In Release nothing per-cell is written to disk
  or crosses the bridge.
- Interruption (tracking loss over 2 s, RoomPlan restart): `sampling.interrupted = true` and no `floor` section
  (LV-1 does not merge across it).
- Thermal: at `fair` the tap already halves; at `serious` the sampler stops and reports what it has with
  `reducedRateSeconds`.
- A switch `levelCapture` (build default off; the implementer uses the mechanism that gates the detector, verified
  in code) turns the sampler on. It goes on for the owner first, for everyone only after §8's breadth gate.
- Home capture (`HomeCaptureHost.swift`, own `ARSession`, `stop(pauseARSession:false)` between rooms): one grid per
  room, reset at each room start. Depth presence with the injected session is checked on the device first (LV-0b
  measured RoomPlan's default session). Wired with the RoomPlan window.

## 7. LV-1 additions needed first (DEBUG, small)

- Serializer: four more columns per cell, `upLowMm`, `upLowCount`, `upHighMm`, `upHighCount` (the two modes of step
  1; sentinel when the cell is single-mode), same for down. About +15 % grid bytes; the 4 MB cap and drop rule stay.
- `replay.py`: an object loader (RoomPlan boxes are in the raw scan) and `--regions`.
- These ride on the one native build that LV-1 and LV-6p need. They change no gate of LV-1.

## 8. Gates

| Gate | Threshold | Decides |
|---|---|---|
| G2-step | salon: one region for the raised side, elevation within 3 cm of the tape, in every scan | LV-2b |
| G2-edge | its step edge within 10 cm of the tape at both ends | LV-3's split candidate |
| G2-false | false-step room: zero regions of MEDIUM or HIGH confidence; LOW ones listed | LV-2b |
| G2-furniture | salon: no MEDIUM or HIGH region on a sofa, table, bed or TV unit | LV-2b |
| G2-repeat | scans of one room agree: same region count, elevations within 2 cm, edges within 10 cm | LV-2b |
| G2-parity | Swift and Python give the same regions on the synthetic fixtures (elevation 1 mm, vertices 1 cm) | LV-2d |
| G2-cost | extraction under 150 ms; sampler within G-C | LV-2c |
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

1. The serializer change of §7 goes into the next native build (with LV-6p). RoomPlan window does the build.
2. If G-R passes only with the refine, `alignment.applied = 'wallsRefined'` everywhere and the refine becomes part of
   the placement (also for LV-6).
3. Whether a region's `polygon` is kept at cell resolution (stair-stepped outline) for diagonals is decided on the
   salon scans (G2-edge): the fitted `edges` are what LV-3 uses.
