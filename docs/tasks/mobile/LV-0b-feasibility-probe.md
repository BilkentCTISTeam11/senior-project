# LV-0b — Level-geometry feasibility probe (DEBUG only)

Status: architect-reviewed 2026-10-30 (4 blocking items applied: async join on the tap queue, postPass lifecycle,
live-frame continuity reference, session-liveness check); ready for implementation after owner OK. Plan: [LV-00-plan.md](LV-00-plan.md) §3 channels, §7 LV-0a/LV-0b.
Branch: current P3 branch in `~/projects/renoda-roomplan`. Depends on LV-0a (owner runs the existing M8-02 probe
unchanged first).

## Why

The level-capture plan needs one of four data channels. Apple's documentation does not say which ARKit data RoomPlan's
session provides, or whether changing its configuration is safe:
- **A** mesh already present in RoomPlan's session;
- **A'** mesh present only after re-running the session with `sceneReconstruction` added;
- **B** LiDAR depth (`sceneDepth`) present, default or after re-run;
- **C** a skippable post-scan pass on the same (own) ARSession after `stop(pauseARSession: false)`;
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

Run the existing probe unchanged (`Probe: default`, `customSession`, `customSessionRerun`), one scan each in the same
room, share the raw scans locally. The orchestrator records the result in `LV-0-results.md` (configuration flags, depth
counts, frame gaps, wall drift, `floors`). LV-0b setups and thresholds below are adjusted only if LV-0a shows a setup
crashes or cannot start.

## What to build

### 1. New setups (`RoomProbeSetup`, `CaptureProbeSetup`)

| Code | Name | Session | Change to RoomPlan's configuration |
|---|---|---|---|
| 1 | `default` (existing) | RoomPlan's own | none |
| 2 | `customSession` (existing) | injected, un-run `ARSession()` | none |
| 3 | `customSessionRerun` (existing) | injected | re-run copy + `.sceneDepth`/`.smoothedSceneDepth` |
| 4 | `customSessionMesh` (new) | injected | re-run copy + `sceneReconstruction = .meshWithClassification` (or `.mesh` if only that is supported); nothing else changed |
| 5 | `postPass` (new) | injected | none during the scan; see §4 |

Setup 4 reuses the `didStart(session:)` rerun path: copy RoomPlan's configuration, insert only the mesh option checked
with `ARWorldTrackingConfiguration.supportsSceneReconstruction(_:)`, `session.run(copy, options: [])`. `rerun.status`
gains `4 = mesh unsupported`; `rerun.sceneReconstructionApplied` (number, the raw value applied).
- Host `init` (`RoomCaptureHost.swift:72-73`) injects `ARSession()` for setups 2, 3, 4 **and 5**.
- `didStart` (`RoomFrameProbe.swift:180`) re-runs for setups 3 **and 4**; each inserts only its own option.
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

### 4. `postPass` setup (channel C)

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
- `rerun`: `sceneReconstructionApplied`;
- `mesh`: `available`, `anchors`, `faces`, `vertices`, `bytes`, `copyMs`, `processMs`, `footprintBeforeMb`,
  `footprintPeakMb`, `footprintAfterMb`, `classificationAvailable`, `classes` (number[8]), `upFaces`, `downFaces`,
  `verticalFaces`, `upHeights` / `downHeights` (`{y, areaM2}[]`), `floorDeltaCm` (number[]), `upLevelsCm`
  (`{cm, areaM2}[]`);
- `postPass` (setup 5 only): `processingSucceeded`, `processingMs`, `didEndWithError`, `framesAdvancingAfterPresent`,
  `framesAdvancingAfterRun`, `trackingAfterRunMs`, `mesh` (same shape), `floorResidualCm`, `wallResidualMedianCm`,
  `wallResidualMaxCm`, `wallsMeasured`, `floorResidualProcessedCm`, `wallResidualMedianProcessedCm`.
TS types in `src/capture/types.ts`; exact key lists in `src/__tests__/helpers/captureV2Whitelist.ts`; the normalizer
and upload continue to ignore `probe`.

## Gate F (decided before the device run)

Baselines: setup 1 (RoomPlan as today) and setup 2 (injected session, to separate injection effects for setups 4/5).
Each setup is scanned **3 times** in the same room with a tape-measured floor step or platform. Setups are
**interleaved** (1,2,4,3,5, then again ×3), each run starting at `thermal` nominal after a cooldown; the starting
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
- **B:** setup 1 or 3 (passing) has `sceneDepth` in ≥ 80 % of sampled frames.
- **C:** setup 5 passes, `framesAdvancingAfterRun` true, `trackingAfterRunMs` ≤ 3000, `|floorResidualCm|` ≤ 2,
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
  Add `RoomFrameProbe.swift` to the whole-file `#if DEBUG` list and `snapshotMesh|postPass|customSessionMesh|
  ProbeConsumer|RoomProbeSetup` to the Release symbol regex (in that file or a new `RoomProbeReleaseGuardTests.py`).
- JS: `helpers/captureV2Whitelist.ts` key lists + `captureV2Contract.test.ts` cases: unknown keys, NaN and non-finite
  values rejected, including inside object arrays (`upHeights`, `upLevelsCm`); `captureFlow.test.tsx` unchanged
  (probe never uploaded).
- Lifecycle: Swift/host-level cases for background during the postPass (ends `INTERRUPTED`, no completion, timer
  cancelled) and Cancel during the postPass.
- Mobile lint/typecheck/full Jest; both full-source Swift typechecks; simulator pod builds (Debug/Release); Debug vs
  Release symbol inspection, as in M8-02.

## Owner phone protocol (after implementation)

1. LV-0a first (above). 2. Build Debug on the iPhone 17 Pro. 3. In one room with a step/platform (tape-measure its
height first; a bulkhead helps), run setups interleaved 1,2,4,3,5 three rounds, same path, ~60 s each, waiting for the
phone to cool between runs; in postPass, walk along the walls, then point at the step and the ceiling for the 20 s.
4. Share raw scans locally from review/Settings. Nothing leaves the phone otherwise.

## Out of scope

Height grid, extractor, any production change, any upload or schema change, plane detection during the RoomPlan scan
(only in postPass), ARWorldMap.
