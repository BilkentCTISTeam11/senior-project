# LV-1 — calibration capture: horizontal registration and 5 cm height grid (DEBUG)

Rev 2, 2026-11-10 (rev 1 + software-architect review: 7 blocking items fixed, see §9). Track LV (kot-plan). Parent
plan `LV-00-plan.md` (order item 2). Inputs: `LV-0-results.md` (Gate F = channel B), `LV-5c-validation.md` (owner's
salon tape values).

## 1. Goal

LV-0b showed that RoomPlan's own `sceneDepth` reads the owner's 30 cm floor step and 11 cm ceiling step correctly, but
only as heights for the whole scan. It did not say **where** they are. LV-1 answers the two questions that block the
extractor (LV-2) and the first delivery (LV-3):

1. **Registration.** Do depth points land on the room in the same place? Measured as the distance of near-vertical
   depth points to the walls, in cm: first against RoomPlan's **live** walls (same session frame as the depth by
   construction), then against the **processed** walls through the app's existing live → processed fit. If this is
   poor, measured regions cannot be placed in the room and LV-3 is blocked.
2. **Spatial height grid.** With 5 cm cells, are the floor noise, the step height and the step edge good enough
   (targets in §7) on the owner's salon, and does a flat room give no false step?

LV-1 is DEBUG only and has no user-facing behaviour. It produces numbers for calibration and a grid kept on the owner's
phone (owner decision 3, 2026-11-10). It does not detect, propose or save anything into a room.

Out of scope: region extraction, polygons, confidence rules (LV-2); review UI and room schema (LV-3, LV-3s); ceiling
slope detection (LV-5e-d; LV-1 only records the evidence); mesh (channel A', closed); home capture.

## 2. Current code (verified 2026-11-10)

- `apps/mobile/modules/capabilities/ios/RoomFrameProbe.swift` (DEBUG): `ProbeConsumer` is both a registered tap
  consumer and the tap's single `observer` (`RoomFrameTap.swift:62,156-158`). `copyDepth(_:)` copies `sceneDepth` +
  confidence on main into a one-slot `depthStash`; `processDepth()` runs on the tap's serial queue and folds the copy
  into `DepthAccumulator`. `recordTick` / `recordSample` take the consumer's lock on main.
- `LevelProbeMath.swift` (DEBUG): `DepthFrameCopy`, `DepthProjection`, `DepthAccumulator.accumulate(_:stride:)`. The
  normal is built from the neighbours **at `stride` pixels** (l.230, 250), so stride sets both density and the
  normal baseline.
- `RoomFrameTap.swift`: polls `currentFrame` at 2 Hz, 1 Hz at thermal `fair`, single in-flight; never the delegate.
- `RoomCaptureHost.swift`: DEBUG `probeSetup`; `result["probe"]` at Done (l.458); invalid JSON drops only `detector`
  (l.461) and otherwise fails the scan as `PROCESSING_FAILED` (l.463); `RoomScanStore.save` (l.466) stores the result
  on device; the **same dictionary** is resolved to JS (`CapabilitiesModule.swift:429`). `reseatMarks` (l.287-300) and
  `RoomColorSampler.swift:154-155` already map live-session positions to the processed room with
  `matchRoomWalls` + `fitRoomWalls` (`CaptureUtilities.swift`), i.e. the processed room is **not** assumed to be in
  the session frame. LV-0a recorded that fit's RMS at 39–78 cm and yaw up to 2.5° (`LV-0-results.md`, centroid-based).
- JS: `capture.ts` passes `probe` only when `__DEV__`; `app/rooms/capture.tsx` has the DEBUG setup picker; the
  normalizer ignores `probe` (tests `captureNormalizer.test.ts:529`, `captureLevels.test.ts:114`).
- Release guard: `tests/RoomProbeReleaseGuardTests.py` (`PROBE_FILES` and a symbol list, l.18-21).

## 3. Design

### 3.1 Where it runs

- New DEBUG probe setups **`level2`, `level3`, `level4`** (the number is the sampling stride), on RoomPlan's default
  session (no injection, no re-run). They go through the one existing bridge string `probe`.
- The grid lives **inside `ProbeConsumer`** (`RoomProbeSetup.level*`): `processDepth()` also calls
  `levelGrid.accumulate(stash)`. No second consumer, no change to the LV-0b copy path or to `RoomFrameTap`.
- **Threading.** The grid and wall store are touched only on the tap's serial queue, outside `locked {}` (the lock is
  also taken on main by `recordTick` / `recordSample`; holding it for ~10 ms would stall RoomPlan's UI). They are read
  at Done only after the tap is idle (`whenIdle`, as the preview path does).
- Same gates as LV-0b: tracking `.normal`, not after stop, one copy per tap tick, no `ARFrame` retained, no delegate.
- A RoomPlan restart (B5) or a tracking loss longer than 2 s marks the result `interrupted: true` with the second it
  happened; LV-1 does not merge across it.

### 3.2 Per-point work (pure, `LevelGridMath.swift`, Foundation + simd only, host-tested)

- **Normal baseline fixed at 4 px** (as LV-0b) whatever the stride; the stride only sets which pixels are sampled.
  (At 3 m a 2 px baseline is about 3 cm; with 1 cm depth noise the normal error is about 17°, above the 15° class
  thresholds.)
- Classes as LV-0b: `n.y ≥ cos 15°` up; `n.y ≤ −cos 15°` down; `|n.y| ≤ sin 15°` wall.
- Points beyond 5.0 m from the camera are dropped.

Cell `(⌊x/0.05⌋, ⌊z/0.05⌋)` statistics, per surface (up, down):
- `count`;
- a reservoir of up to 24 heights as `Int16` millimetres relative to the first frame's camera Y (deterministic
  index-hash reservoir, so replays are reproducible) → median and MAD at the end;
- mean camera range (cm) and mean incidence (angle between the ray and the normal), so noise can be attributed;
- for down cells, the mean tilt (angle of `−n` to +Y).
- the tap-tick indices of the first and last sample (drift between early and late samples).

Bounds: at most **120 000 cells** (lazy hash map, `Int32` keys); refused samples counted as `cellCapHit`. Size:
measured in LV-1a at the cap with both surfaces about 42 MB (hash table ≈ 15 MB plus two reservoir allocations
per cell), inside the 150 MB footprint gate.

### 3.3 Horizontal registration (the first question)

**Wall store.** Voxels of 5 cm keyed by `(voxel, time bucket)`, the buckets being 0–30 s, 30–60 s, 60–90 s and
after 90 s of scan time; one point per key: the first, with its normal. Cap 150 000 keys (≈ 6 MB). Also recorded
per tick: camera angular speed (deg/s, from consecutive poses), so residuals can be bucketed by it.

**Walls used.** Only planar walls (`CapturedRoom.Surface` with no curve), height band **1.0 m to (height − 0.3 m)**
above the floor (above most furniture), excluding the rectangles of the wall's openings, doors and windows (from the
same `CapturedRoom`), with 10 cm margins.

**Steps at Done:**
1. **Against live walls** (last `LiveRoomMailbox` snapshot; session frame by construction):
   - coarse: per wall, the signed distance histogram of its compatible points (normal within 20°, projection on the
     wall with 20 cm slack) over ±1.5 m at 2 cm; its peak is the wall's coarse offset;
   - fine: points within ±10 cm of that peak; per wall: matched count, matched fraction of the compatible points,
     peak position and MAD of the signed distance (cm), split by time bucket and by angular-speed bucket
     (< 20, 20–60, > 60 deg/s).
2. **Rigid fit to live walls**, depth → walls: 2D point-to-line ICP (yaw about the mean of the wall midpoints, then X/Z), re-match
   each iteration with the fine window, at most 10 iterations, Huber weights at 5 cm. Conditioning check: if the
   matched normals span less than 30° of directions (for example only parallel walls), the fit is not solved in the
   weak direction and `fitDegenerate: true` is recorded. Record correction (yaw °, translation cm) and the per-wall
   peak / MAD after it.
3. **Against processed walls**: apply the app's existing `matchRoomWalls` + `fitRoomWalls` (live → processed) to the
   depth points, then repeat 1 and 2 against the processed walls. Record both fits, so it is clear whether the
   existing live → processed fit is enough or a depth-based fit is needed.
4. Vertical check (kept from LV-0b): heaviest up-facing bin near the processed floor minus the processed floor Y.

Output is numbers and histograms only. Wall points are never written out.

### 3.4 Output, bridge and retention (owner decision 3)

`probe.level` (only for `level*` setups):

- `version: 1`, `cell: 0.05`, `stride`, `normalBaselinePx: 4`, `interrupted`, `cellCapHit`, durations and memory
  (as LV-0b; the per-second rows already carry the rate and thermal timeline);
- `registration` (§3.3): live and processed, before and after each fit, per wall and whole room;
- `histograms`: up and down heights at 2 cm relative to the processed floor, camera range, down tilt;
- **`grid`**, kept only in the raw scan on the phone:
  - `origin: [ix0, iz0]`, `cols`, `rows`, in the session world frame, plus the fits of §3.3 so LV-2 can place it;
  - flat integer arrays, one entry per kept cell, row-major: `ix`, `iz` (relative to the origin), `upCount`,
    `upMedianMm`, `upMadMm`, `downCount`, `downMedianMm`, `downMadMm`, `downTiltDeciDeg`, `rangeCm`,
    `incidenceDeg`, `firstTick`, `lastTick`; heights relative to the processed floor Y;
  - size cap **4 MB** of serialized JSON (measured on the real output, not estimated): cells with
    `upCount + downCount < 3` are dropped first; if still above, `gridDropped: true` and the summary still comes.
  - Every value is checked finite before it is written; a non-finite one is written as the sentinel `-32768` and
    counted.

**Bridge and failure rules** (`RoomCaptureHost.completeScan`):
- If `result` with `probe` is not valid JSON, `probe` is removed (as `detector` is today) instead of failing the scan.
- `RoomScanStore.save` gets the full result (with the grid). The dictionary resolved to JS is a copy **without
  `probe.level.grid`** (the summary stays, for the probe card). The grid is never on the bridge.
- Building and serializing the grid runs off main (tap queue / utility queue) before `end(.success…)`; its duration
  is recorded (`gridBuildMs`, `gridBytes`).

**Privacy** (owner exception to CON-12 for his own scans, 2026-11-10):
- The grid **is** a world-aligned height map of the room (cell indices + origin). It is allowed only under the owner's
  exception: DEBUG builds only, on the owner's phone, stored only with the raw scan (`RoomScanStore`, same retention,
  deletable in Ayarlar → Ham taramalar), never uploaded, no export except the raw-scan AirDrop the owner already uses.
- No image, no depth map, no individual points. No `NSLog` / `print` of grid or wall-store values (guard test).
- Release guard: `PROBE_FILES` gains `LevelGridMath.swift`; the symbol list gains `LevelGrid`, `WallStore`,
  `levelGrid`, `RoomProbeSetup.level`, `probe.level`.
- Upload: extend the existing probe-ignored tests with a fixture holding `probe.level.grid`; assert no `probe`,
  `level` or `grid` key reaches the upload payload. (Home capture has no probe path; not touched.)

### 3.5 Calibration parameters measured in the run

Per scan: `processMs` (p50/p95/max) and points per frame; footprint before / peak / after; thermal timeline and tap
rate (existing rows); `gridBuildMs`, `gridBytes`; coverage:
- floor: fraction of the processed floor area whose cells have `upCount ≥ 3` **and** a median within 5 cm of a floor
  level (base or the raised side), so a sofa top does not count;
- ceiling: the same for `downCount ≥ 3` within 5 cm of the main ceiling or the frame level.

Stride from the setup: `level2` first. If its `processMs` p95 exceeds 15 ms or the footprint delta exceeds 150 MB, the
remaining scans use `level3`.

### 3.6 Offline replay (in repo, minimal)

`apps/mobile/scripts/lv1/replay.py` (Python 3, standard library only, run with `-I`, the raw-scan path as an argument,
never copies the file). It prints:
- the registration summary;
- floor levels (1D kernel density at 1 cm on cells with `upCount ≥ 3`) and their connected components
  (8-connectivity, ≥ 0.25 m²), each with height, area, and the distance of its edge to the nearest processed walls;
- floor noise (MAD of base cells ≥ 15 cm from any level edge), and its split by range and incidence buckets;
- a height profile along a line given on the command line (two wall-relative points), with where it crosses half the
  step.

Region extraction itself is LV-2. Output numbers go to `LV-1-calibration.md`.

## 4. Implementation parts

| Part | Content | Files |
|---|---|---|
| LV-1a | `LevelGridMath.swift`: cells, reservoir, fixed-baseline normals, wall store, coarse/fine wall matching, ICP with conditioning check; host tests | new `ios/LevelGridMath.swift`, new `tests/LevelGridTests.swift` |
| LV-1b | `RoomProbeSetup.level2/3/4`, grid inside `ProbeConsumer`, `probe.level` output, bridge/failure rules, release guard; JS types, picker entries + i18n, upload test | `ios/RoomFrameProbe.swift`, `ios/RoomCaptureHost.swift` (DEBUG), `tests/RoomProbeReleaseGuardTests.py`, `src/capture/types.ts`, `src/app/rooms/capture.tsx`, `src/i18n/locales/{tr,en}.json`, `src/capture/__tests__/` |
| LV-1c | Replay script and its test on a synthetic file | new `apps/mobile/scripts/lv1/replay.py`, `test_replay.py` |

A new Swift file needs `pod install` and a native rebuild on the phone: the RoomPlan window does both (tell it before;
Metro 8083 is theirs). No Release build in the shared worktree.

## 5. Tests

- Host tests (`swiftc`, like the existing ones in `modules/capabilities/tests/`):
  - a synthetic flat floor 1.5 m below a camera looking down 45°, with 1 cm depth noise, at strides 2, 3 and 4: the
    up-class share is the same within 5 % (fixed baseline); the median of the cell medians is 0 ± 2 mm and 95 % of
    single cells are within 10 mm (one cell of ≤ 24 samples has σ ≈ 2.6 mm);
  - a 30 cm step across a frame: two populations, no cell mixing farther than 5 cm from the edge;
  - a synthetic 4 × 3 m box: walls shifted by 30 cm and rotated by 2° are recovered by coarse + ICP within 0.5 cm and
    0.1°; with only two parallel walls, `fitDegenerate` is set; furniture faces at 0.5 m height are outside the band;
  - points in an opening rectangle are excluded;
  - the cell cap, the drop-first rule and the 4 MB cap behave as specified; the reservoir is deterministic;
  - non-finite depth, wrong formats and empty frames are skipped; non-finite stats become the sentinel.
- Release guard: new file and symbols only in `#if DEBUG`; no `NSLog`/`print` in `LevelGridMath.swift`.
- Swift-side (host-testable helper): the bridge copy has no `probe.level.grid`; an invalid `probe` is removed and the
  scan still succeeds.
- Jest: upload exclusion with a grid fixture; `types.ts` for `probe.level`; picker shows `level*` only in `__DEV__`.
- Replay: a synthetic grid with a known 30 cm step at a known distance from a wall gives that distance ± 5 cm.

## 6. Device run (owner, after LV-1a/b are on the phone)

> 2026-11-13: the run plan is extended with stair cases and two grid additions in
> `LV-1c-grid-additions-stair-probe.md` §4; when that build is on the phone its table replaces the one below.

Single-room capture, detector off, phone cool (`nominal`) at the start. Before the run, the RoomPlan window freezes
`apps/mobile/src` saves and dist rebuilds (a Metro reload voids a scan).

| Case | Setup | Scans | Needed tape |
|---|---|---|---|
| Salon (golden): raised kitchen side 30 cm, tray ceiling 10–12 cm | `level2` (or `level3`, §3.5) | 3 | both ends of the floor step line in cm from a named corner; frame border width; slope run |
| Salon, comparison with LV-0b | `level4` | 1 | — |
| False-step room: flat floor, a door sill and a sofa | `level2` | 2 | — (expected: zero raised regions) |
| Glossy or dark floor (tile, polished stone, dark parquet), any room | `level2` | 1 | — |

About 7 scans of 2–3 minutes each. Raw files stay in the owner's `~/Downloads` as in LV-0b.

## 7. Gates (decided on the run, recorded in `LV-1-calibration.md`)

- **G-R registration** (blocks LV-3 if it fails): against the processed walls after the better of the two fits of
  §3.3, in every salon scan: on each wall with ≥ 200 matched points the peak of the signed distance is within 3 cm and
  its MAD ≤ 3 cm, and the matched fraction of compatible points is ≥ 50 %. (Rev 4 of LV-2, 2026-11-16: judged as a consensus: walls with at least 200 points, inliers within 5 cm and MAD 4 cm hold at least 60 % of the points, median |peak| at most 3 cm, directions spanning at least 60 degrees. See LV-2 §14.) If it passes only with the depth-based
  fit, LV-2 applies that fit; if it fails even then, the plan is revised before LV-2. Peak movement between time
  buckets is reported (drift) but not gated.
- **G-N noise**: base floor MAD ≤ 1.0 cm (cells with `upCount ≥ 3`, ≥ 15 cm from a level edge), reported by range.
- **G-S step**: salon step height from the grid within ±3 cm of the 30 cm tape in every scan; step edge within
  ±10 cm of the tape at both ends.
- **G-F false step**: in the false-step room, no floor-level component of ≥ 0.25 m² between 5 and 60 cm above the base
  outside RoomPlan's furniture footprints.
- **G-C cost**: `processMs` p95 ≤ 15 ms, footprint delta ≤ 150 MB, no RoomPlan error, no `deviceTooHot`, no thermal
  `serious`; `fair` and the 1 Hz drop are reported with their time.
- **G-V coverage**: salon floor coverage (§3.5 definition) ≥ 80 % of the processed floor area. (Measured as `floor.coverage` of the LV-2a extractor, which counts every floor level: base and each offered raised level; see LV-2 §14.)
- The glossy/dark scan is informative only (reported noise and coverage, no gate).

Expectation stated to the owner: about ±3 cm for large platforms and ±5–10 cm for edges.

## 8. Risks

- RoomPlan may merge or split walls between live and processed; per-wall numbers show which.
- Rooms with only parallel walls in view give a degenerate fit (`fitDegenerate`).
- Stride 2 may cost too much heat in long scans; §3.5 falls back to 3.
- Drift inside one scan shows as peak movement between time buckets and cell spread (first/last tick); LV-1 measures it but
  cannot remove it.
- One device and one home: results are not generalised beyond the iPhone 17 Pro.

## 9. Review log

Rev 2 (software-architect review, 2026-11-10), all blocking items accepted after checking the code:
1. The processed room is not assumed to be in the session frame: registration runs against live walls first, then
   through the existing live → processed fit, with a ±1.5 m coarse search (§3.3).
2. G-R no longer measures furniture or openings: 1.0 m height band, opening rectangles excluded, gate on per-wall
   peak + MAD + matched fraction (§3.3, §7).
3. Wall store keeps one point per voxel per 30 s time bucket, plus angular speed per tick (§3.3).
4. Normal baseline fixed at 4 px; stride only sets density (§3.2).
5. The grid never crosses the bridge; an invalid probe is removed instead of failing the scan; the grid is built off
   main (§3.4).
6. Grid inside `ProbeConsumer`, outside the lock, read after `whenIdle`; release guard file list extended (§3.1, §3.4).
7. Device run gains a glossy/dark floor scan; per-cell range and incidence; coverage counts only floor-level cells;
   thermal gate is "no `serious`" (§3.2, §3.5, §6, §7).
Non-blocking taken: `Int16` reservoir, drop-first size cap, fit direction and pivot, privacy wording, `level2/3/4`
setups, minimal replay, `downTiltedCount` and a separate rate timeline cut.
