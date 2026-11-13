# LV-0b — Level-geometry feasibility probe (DEBUG only)

Status: rev 3, 2026-11-08 — updated after the LV-0a run (`LV-0-results.md`): RoomPlan's own session already has
`sceneDepth`, so a depth-usefulness measurement is added (§3b); re-runs wait until the configuration is readable and
insert options instead of replacing them; the post-scan pass (setup 5) is deferred to LV-0c. Rev 2 (2026-10-30) was
architect-reviewed (async join on the tap queue, postPass lifecycle, live-frame continuity reference, session liveness). Plan: [LV-00-plan.md](LV-00-plan.md) §3 channels, §7 LV-0a/LV-0b.
Branch: current P3 branch in `~/projects/renoda-roomplan`. Depends on LV-0a (owner runs the existing M8-02 probe
unchanged first).

## Why

The level-capture plan needs one of four data channels. Apple's documentation does not say which ARKit data RoomPlan's
session provides, or whether changing its configuration is safe:
- **A** mesh already present in RoomPlan's session;
- **A'** mesh present only after re-running the session with `sceneReconstruction` added;
- **B** LiDAR depth (`sceneDepth`) present, default or after re-run;
- **C** (LV-0c, only if A/A'/B fail) a skippable post-scan pass on the same (own) ARSession after `stop(pauseARSession: false)`;
- **D** none → M8-11 manual path.

This probe measures exactly that, on the owner's iPhone 17 Pro, with numbers only. It does not build the extractor.

## Rules

- Everything new is inside `#if DEBUG`; Release contains no new symbol or switch (extend the existing release guard).
- **Never** set `arSession.delegate`; never call `add(anchor:)` on RoomPlan's session; never retain an `ARFrame`,
  `ARMeshAnchor` or geometry buffer after the measuring function returns.
- **CON-12:** never serialize, store or log vertices, faces, normals, depth maps, pixels or images. Only counts,
  durations, bytes, booleans, histograms of derived heights, and distances in cm (leaf values are numbers/booleans).
- No npm dependencies. No physical-device build/install by agents (the owner does it). Never start Metro on 8081
  (this window uses 8083). No dev DB/storage writes. Commits follow the normal review flow.

## LV-0a (owner run, no code)

Done 2026-11-08, see `LV-0-results.md`. Facts that shape this spec:
- RoomPlan's configuration (readable only after ~5 s) has `frameSemantics = 24` (`.sceneDepth` + `.smoothedSceneDepth`),
  `sceneReconstruction = 24` (not a public value; *inference:* private bits), `planeDetection = 0`.
- Depth is present in ≥ 99.7 % of sampled frames in the default setup → channel B is present; its **usefulness** is
  unmeasured.
- The existing rerun in `didStart` was skipped (`status 2`) because `session.configuration` was still nil.
- All runs were back to back and reached `fair`; no setup crashed; setup comparisons were not valid.

## What to build

### 1. New setups (`RoomProbeSetup`, `CaptureProbeSetup`)

| Code | Name | Session | Change to RoomPlan's configuration |
|---|---|---|---|
| 1 | `default` (existing) | RoomPlan's own | none |
| 2 | `customSession` (existing) | injected, un-run `ARSession()` | none |
| 3 | `customSessionRerun` (existing) | injected | re-run copy + `.sceneDepth`/`.smoothedSceneDepth` (already present per LV-0a, so this is a no-op control for the re-run itself) |
| 4 | `customSessionMesh` (new) | injected | re-run copy with `sceneReconstruction.insert(.meshWithClassification)` (or `.mesh`); RoomPlan's existing bits kept; nothing else changed |
| 5 | `postPass` | — | **deferred to LV-0c** (§4), built only if channels A and B both fail Gate F |

**Re-run timing (fix from LV-0a):** only the re-run moves out of `didStart`; `didStart` and the 5 s check keep calling
`recordConfiguration`. `start(tap:)` (`RoomFrameProbe.swift:39`) becomes `start(tap:session:)`, and the 1 Hz MainActor
timer captures the session **weakly**. On the first tick where `session.configuration` is non-nil, it re-runs once
(setups 3 and 4) and records `rerun.delaySeconds`. Guards:
- a `didRerun` flag set **before** `session.run`;
- the host phase is still `.scanning`;
- `probe.start` is idempotent (a second call neither adds a timer nor resets `didRerun`).

`stop(tap:)` from `stopFrameSampling` (`RoomCaptureHost.swift:467-471`) invalidates the timer on cancel, background and
teardown. If the configuration is still nil after 15 s, the new `status = 5` (never readable) applies. `status = 2` is
kept only for old files. Setup 4 copies the configuration, inserts the mesh option checked with
`ARWorldTrackingConfiguration.supportsSceneReconstruction(_:)` into the existing `sceneReconstruction` value (union,
never assignment), and runs `session.run(copy, options: [])`. `rerun.status` gains `4 = mesh unsupported`;
`rerun.sceneReconstructionBefore` / `rerun.sceneReconstructionApplied` (raw numbers). After the re-run, the next
configuration row must show the union (records whether ARKit kept RoomPlan's private bits).
- Host `init` (`RoomCaptureHost.swift:72-73`) injects `ARSession()` for setups 2, 3 and 4.
JS: extend `CaptureProbeSetup` (`types.ts:159`) and the dev radio list on the capture screen (English/Turkish labels).

### 2. Live anchor statistics (all setups)

In a new `@MainActor func recordAnchors(session:)` called from the probe's 1 Hz MainActor timer (`recordSecond` itself
is not annotated; it only runs on main), read `session.currentFrame?.anchors` once and add to the row: `meshAnchors`, `meshFaces` (sum of `geometry.faces.count`), `planeAnchors`, `planeFloor`, `planeCeiling`,
`planeOther`, `anchorReadMs`. Read counts only; do not touch vertex buffers here. The `currentFrame` reference must not
outlive the function. The probe needs the session: pass it to `start(tap:session:)`.

### 3. Final mesh snapshot (all setups, before stop)

In `RoomCaptureHost.finish()` `.scanning` branch, call `probe?.snapshotMesh(session:)` on main immediately before
`captureView.captureSession.stop()` in **both** places: inside the detector path's `whenIdle` closure
(`RoomCaptureHost.swift:397-401`) and in the non-detector path (l.408). The probe timer is already stopped by
`stopFrameSampling()` at that point; the snapshot does not depend on it.
1. Read `currentFrame?.anchors`, keep `ARMeshAnchor`s.
2. Copy **one anchor at a time** (vertex, face-index and, if present, classification buffers into local `Data`) and
   reduce it before copying the next, so peak memory does not overlap RoomPlan's processing. Measure `copyMs` (sum of
   main-thread copy time), `bytes`, `anchors`, `faces`, `vertices`, `classificationAvailable`, and `footprintBeforeMb`
   / `footprintPeakMb` (right after the largest copy, before release) / `footprintAfterMb`. Move `physFootprint`
   (`MultiRoomProbeHost.swift:373-380`) into `CaptureUtilities.swift` and reuse it in both places.
3. Release the `ARFrame`/anchors immediately; hand only the copied `Data` + anchor transforms on.
4. **Threading/join:** the reduction runs on `frameTap`'s serial utility queue (`RoomFrameTap.swift:51`), so the
   existing `whenIdle` before `completeScan` (l.412) guarantees it has finished before `result(live:processed:)` reads
   it. All writes go through `locked {}`. Compute and keep only numbers:
   - `classes`: face count per `ARMeshClassification` raw value (0–7);
   - face normals from triangle vertices (world space via anchor transform); counts `upFaces`, `downFaces`,
     `verticalFaces` with `|n·y| ≥ cos 15°` for horizontal and `≤ sin 15°` for vertical (provisional);
   - `upHeights` / `downHeights`: 2 cm bins of world Y of horizontal face centroids, weighted by face area, as
     `[{y, areaM2}]` with only bins ≥ 0.05 m² (sorted, max 60 entries);
   - `processMs`.
   Then drop the copied data.
5. After RoomPlan processing (`result(live:processed:)`), add `mesh.floorDeltaCm`: per `processed.floors` entry, the
   largest `upHeights` bin within ±10 cm of its y, as `(binY − floorY) × 100`; and `mesh.upLevelsCm`: up bins relative to
   the lowest processed floor y. These show whether a platform/step appears as a separate level (owner's room with a step).

If no mesh anchors exist, `mesh = {available: false, anchors: 0, …zeros}`; with `.mesh` (no classification buffer)
`classes` is eight zeros, never omitted. No live snapshot loop; one snapshot only. CON-12: only 1-D height aggregates
are emitted; **no x/z coordinate, vertex, face or normal is ever emitted**, so the shape cannot be rebuilt.

### 3b. Depth usefulness (all setups; channel B)

LV-0a showed depth in RoomPlan's own frames, so this measures whether it shows the level changes.
1. **Where:** `RoomFrameTap.tick()` (`RoomFrameTap.swift` ~118-160) reads the frame on main but hands consumers only
   `FrameSample`. Add a DEBUG-only hook `observer?.copyDepth(frame)`, called on main **before** `queue.async`, inside
   the same `shouldStart`, tracking `.normal` and thermal gates. Thermal gating then comes for free: 2 Hz, 1 Hz at
   `fair`, none at `serious` and above.
   - The hook copies `sceneDepth.depthMap` (Float32) and `confidenceMap` (UInt8) row by row using
     `CVPixelBufferGetBytesPerRow` (rows are padded), under `CVPixelBufferLockBaseAddress(.readOnly)`.
   - It stashes the copy plus `camera.intrinsics`, `camera.imageResolution` and `camera.transform` under the probe
     lock. It never keeps the frame.
   - The stash is consumed in `roomFrameTap(didSample:)` on the tap's serial queue. The existing single-in-flight gate
     and `autoreleasepool` therefore stay the backpressure.
   - The hook sits inside `#if DEBUG` in `RoomFrameTap.swift`, like the existing `observer`.
   - Record `depth.copyMs` (p50/p95/max).
2. **On the tap's serial queue:**
   - **Sampling:** only `ARConfidenceLevel.high` pixels (raw 2), stride 4 in both axes.
   - **Orientation:** the depth map is in the sensor's native landscape orientation, as `capturedImage` is, so no
     display rotation applies.
   - **Intrinsics:** with depth size (dw, dh) and image size (iw, ih):
     `fx' = fx·dw/iw`, `fy' = fy·dh/ih`, `cx' = cx·dw/iw`, `cy' = cy·dh/ih`.
   - **Camera space:** ARKit's camera space is x right, y up, z backward, and image v runs down. So
     `x_c = (u−cx')/fx'·d`, `y_c = −(v−cy')/fy'·d`, `z_c = −d`.
   - **World space:** apply `camera.transform`.
   - Normals come from the cross product of the neighbouring stride-4 points.
   - Up-facing is `n·y ≥ cos 15°` and down-facing is `n·y ≤ −cos 15°` (provisional).
   - Accumulate 2 cm world-Y bins of up-facing and down-facing point counts across frames.
   - Record `depth.processMs` (p50/p95/max), `framesUsed` and `pointsUsed`.
3. **Output:**
   - `upHeights` / `downHeights` as `[{y, count}]`, bins with count ≥ 200, sorted, max 60;
   - after `result(live:processed:)`, `depth.floorDeltaCm` and `depth.upLevelsCm` exactly as §3 step 5, using counts
     instead of areas;
   - `depth.downLevelsCm`: down bins relative to the highest substantial down bin (the main ceiling), so the 20 cm
     ceiling step should show up as a level about −20 cm.
   - Also record `depth.normalAngleP50Deg` (angle of up-facing normals to +y), so the 15° threshold can be judged
     against measured noise. At stride 4, the point spacing is about 6 cm at 3 m.
4. **Rules:**
   - Per-frame pose drift is accepted at this stage; the bins are 1-D histograms only.
   - No buffer outlives the tick. No x/z, pixel, depth value or point is emitted (CON-12).
   - With no depth, `depth = {available: false, …zeros}`.

### 4. `postPass` setup (channel C) — deferred to LV-0c

Kept here as the design for LV-0c. **Not built in LV-0b.**

1. Host creates `ARSession()` and `RoomCaptureView(frame:arSession:)` (as setup 2).
2. On Done, the probe takes the §3 snapshot, then calls `captureView.captureSession.stop(pauseARSession: false)`
   instead of `stop()` (API already used at `MultiRoomProbeHost.swift:416`). Record whether `shouldPresent`,
   `didPresent` and `didEndWith` (with/without error) arrive and processing succeeds (`postPass.processingSucceeded`,
   `processingMs`, `didEndWithError`).
3. **Session liveness (gate for interpreting everything below):** `framesAdvancingAfterPresent` and
   `framesAdvancingAfterRun` — whether `currentFrame.timestamp` advances within 2 s after `didPresent` and after the
   re-run. RoomCaptureView's processing/preview may pause or cover the session (undocumented); a zero mesh without
   advancing frames means "not measurable", not "no mesh".
4. After `didPresent`, **Confirm stays disabled** (overrides l.523 for setup 5 only) and a dev status line reads
   "Post pass: walk along the walls, then point at floor steps and the ceiling (20 s)". Copy `session.configuration`,
   set `sceneReconstruction` (as setup 4), `planeDetection = [.horizontal]`, `session.run(copy, options: [])` (no reset
   options). A dedicated `@MainActor` postPass timer (the tap and probe timers are stopped by `stopFrameSampling()`,
   l.382) polls at **10 Hz** for `trackingAfterRunMs` (time to `.normal`) and liveness; it is cancelled in
   `stopFrameSampling`, `tearDown` (l.619) and every end path.
5. After 20 s (or a dev Stop button), take a §3 snapshot again (`postPass.mesh`, same queue/join rule) and then enable
   Confirm. Compute **continuity** without adding anchors, **against the live ARKit-frame geometry** (`liveWalls` and
   the last live `CapturedRoom` floor from `latestRoom.close()`, l.384-386), because processed geometry drifts from the
   live frame:
   - `floorResidualCm`: (largest up bin within ±10 cm of the live floor y) − live floor y;
   - `wallResidualMedianCm` / `MaxCm`: per live wall, median absolute distance of vertical-face centroids within the
     wall's extent ±10 cm along it and ≤ 30 cm from its plane, over walls with ≥ 50 faces; `wallsMeasured`;
   - secondary only: the same two numbers against processed floors/walls (`…ProcessedCm`).
   - No origin-shift anchor is added.
6. Background/interruption or Cancel during the postPass ends like a scan (`INTERRUPTED` / `CANCELLED`, no completion,
   timer cancelled, `session.pause()`); Confirm/teardown pause the session as today.
7. Usability finding to record: the preview hides the camera feed, so the user cannot see where to point (input for
   the product design of channel C).

### 5. Output contract

`probe` gains (all numbers/booleans, exact keys enforced by `whitelist()` in `captureV2Contract.test.ts`):
- `seconds[*]`: `meshAnchors`, `meshFaces`, `planeAnchors`, `planeFloor`, `planeCeiling`, `planeOther`, `anchorReadMs`;
- `rerun`: `status` (adds 4 = mesh unsupported, 5 = configuration never readable), `delaySeconds`, `sceneReconstructionBefore`, `sceneReconstructionApplied`;
- `depth`: `available`, `framesUsed`, `pointsUsed`, `normalAngleP50Deg`, `copyMs` / `processMs` (`{p50, p95, max}`), `upHeights` /
  `downHeights` (`{y, count}[]`), `floorDeltaCm` (number[]), `upLevelsCm` / `downLevelsCm` (`{cm, count}[]`);
- `mesh`: `available`, `anchors`, `faces`, `vertices`, `bytes`, `copyMs`, `processMs`, `footprintBeforeMb`,
  `footprintPeakMb`, `footprintAfterMb`, `classificationAvailable`, `classes` (number[8]), `upFaces`, `downFaces`,
  `verticalFaces`, `upHeights` / `downHeights` (`{y, areaM2}[]`), `floorDeltaCm` (number[]), `upLevelsCm`
  (`{cm, areaM2}[]`);
- `postPass` (LV-0c only, not in LV-0b): `processingSucceeded`, `processingMs`, `didEndWithError`, `framesAdvancingAfterPresent`,
  `framesAdvancingAfterRun`, `trackingAfterRunMs`, `mesh` (same shape), `floorResidualCm`, `wallResidualMedianCm`,
  `wallResidualMaxCm`, `wallsMeasured`, `floorResidualProcessedCm`, `wallResidualMedianProcessedCm`.
TS types in `src/capture/types.ts`; exact key lists (including `exactKeys(probe.rerun, …)` at
`captureV2Whitelist.ts:59`) in `src/__tests__/helpers/captureV2Whitelist.ts`; the normalizer
and upload continue to ignore `probe`.

## Gate F (decided before the device run)

Baselines: setup 1 (RoomPlan as today) and setup 2 (injected session, to separate injection effects for setup 4).
Each setup is scanned **3 times** in the same room with a tape-measured floor step or platform and, if present, a
ceiling step (owner's living room: 30 cm raised floor, 20 cm ceiling step). Setups are **interleaved** (1,2,4,3, then
again ×3), each run starting at `thermal` nominal after a cooldown; the starting
thermal state is recorded. A setup **passes** only if all 3 runs:
- RoomPlan processing succeeds; no `deviceTooHot`; no new RoomPlan error;
- wall drift `walls.medianCentroidCm` ≤ baseline median + 2 cm, and `fit.rmsCm` ≤ baseline + 2 cm;
- stall detector: p95 of `maxFrameGapMs` ≤ 1.5 × baseline (the tap samples at 2 Hz, so this only catches stalls
  ≳ 750 ms); peak `thermal` ≤ baseline peak;
- instruction transitions within ±50 % of baseline (coarse health signal only).

Channel decision (first that holds):
- **A:** setup 1 has `mesh.anchors > 0`, `copyMs` ≤ 50 ms, `bytes` ≤ 60 MB, and the step appears in `upLevelsCm`
  within ±2 cm of the tape-measured height (usefulness, not only presence).
- **A':** setup 4 passes against both baselines and meets the A limits.
- **B:** setup 1 has `sceneDepth` in ≥ 80 % of sampled frames (met in LV-0a), `depth.upLevelsCm` shows the floor step
  within ±3 cm of tape in all 3 runs (2 cm bins plus per-frame pose drift; LV-1 calibrates the real accuracy), `depth.copyMs` p95 ≤ 3 ms and `depth.processMs` p95 ≤ 20 ms, and setup 1's
  frame-gap/thermal numbers stay within the setup-wide limits above. Ceiling: `downLevelsCm` shows the ceiling step
  within ±3 cm when the user pointed at it (recorded, not required for B).
- If both A and B hold, prefer **A** (one refined snapshot, no per-frame cost) unless its memory/copy limits fail.
- **C (LV-0c, only if A, A' and B fail):** setup 5 passes, `framesAdvancingAfterRun` true, `trackingAfterRunMs` ≤ 3000, `|floorResidualCm|` ≤ 2,
  `wallsMeasured` ≥ 2 and `wallResidualMedianCm` ≤ 3.
- **D:** otherwise.

These limits are provisional engineering limits for choosing a channel, not accuracy claims. The orchestrator records
the decision and raw numbers in `LV-0-results.md`; the owner approves the channel before LV-1.

## Tests and checks

- Swift (`apps/mobile/modules/capabilities/tests/`): Foundation-only helpers for normal classification, area-weighted
  2 cm binning, bin pruning/cap, floor-delta and wall-residual math (`CaptureUtilitiesTests.swift` or a new
  `LevelProbeMathTests.swift`), using synthetic triangles.
  Include the `.mesh` path without classification (eight zero classes) and the 60-entry cap.
- Release guard: neither existing guard covers `RoomFrameProbe.swift` (`MultiRoomProbeReleaseGuardTests.py:13-17`).
  Add `RoomFrameProbe.swift` to the whole-file `#if DEBUG` list and `snapshotMesh|depthProbe|DepthHistogram|customSessionMesh|
  ProbeConsumer|RoomProbeSetup` to the Release symbol regex (in that file or a new `RoomProbeReleaseGuardTests.py`).
- JS: `helpers/captureV2Whitelist.ts` key lists + `captureV2Contract.test.ts` cases: unknown keys, NaN and non-finite
  values rejected, including inside object arrays (`upHeights`, `upLevelsCm`); `captureFlow.test.tsx` unchanged
  (probe never uploaded).
- Release guard: also the `#if DEBUG` hook in `RoomFrameTap.swift`. A new depth-math file goes on the whole-file
  `#if DEBUG` list.
- Swift math tests also cover depth back-projection (sign convention: a floor below the camera must give up-facing
  normals; padded rows) (synthetic depth grid of a 30 cm step and a 20 cm ceiling drop →
  expected `upLevelsCm`/`downLevelsCm`), intrinsics scaling and confidence filtering.
- Lifecycle: the delayed re-run fires once and never after stop/cancel/background; no depth copy after stop.
- Mobile lint/typecheck/full Jest; both full-source Swift typechecks; simulator pod builds (Debug/Release); Debug vs
  Release symbol inspection, as in M8-02.

## Owner phone protocol (after implementation)

1. LV-0a done. 2. Build Debug on the iPhone 17 Pro. 3. In the living room (30 cm raised floor, 20 cm ceiling step;
tape values in `P3-1-results.md` §3b), run setups interleaved 1,2,4,3 three rounds, same path, ~2 min each, with the
phone cooled to nominal before each run (about 5–10 min; Ayarlar shows no warning). During each scan, point the phone at
the step edge and at the ceiling step for a few seconds.
4. Share raw scans locally from review/Settings. Nothing leaves the phone otherwise.

## Out of scope

Height grid, extractor, any production change, any upload or schema change, plane detection, ARWorldMap, and the
post-scan pass (LV-0c).
