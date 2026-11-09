# P3-1b — multi-room probe fixes before run 2 (dev-only)

Status: implemented 2026-10-30 (committed in `38584f25`, 2026-10-30); verification in [P3-1b-verification.md](P3-1b-verification.md).
Architect review 2026-10-30: APPROVE WITH CHANGES; all findings are applied (§12). Parent: [P3-1-multi-room-probe.md](P3-1-multi-room-probe.md);
evidence: [P3-1-results.md](P3-1-results.md) (run 1, 17 rooms, 4 storeys) and
[P3-1-verification.md](P3-1-verification.md). Paths below are under `apps/mobile/` unless stated; line numbers are
at `c20684a8`.

## 1. Purpose
Run 1 showed that each input room came back in its own frame: floors at y ≈ −1.3…−1.9 m and centres within about
1.5 m of the origin on all four storeys. StructureBuilder then moved the rooms by 0.2–12 m. As a result, the
pre-merge door residuals and the planned loop-closure maths (P3-1 §3.3) are meaningless. Before run 2 the probe must:
1. offer the missing room chips (balcony, storage, garden);
2. record which frame each room is in, so run 2 tells us *why* it is in that frame;
3. make the after-merge door residuals the primary metric, and measure loop closure in a way that does not rely on
   a shared world frame;
4. write run files as version 2 and still list version 1 files;
5. optionally run the M8-01b detector (off / ANE), only to measure thermal, memory and battery over a
   multi-room session with the detector on.

## 2. Hard rules (unchanged from P3-1 §2)
- **DEBUG only.** Every new type, function and bridge option sits in `#if DEBUG` files or branches. The Python guard
  `modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py` only gains `probeShapeFit|probeFrameVerdict` in its
  reference regex and must still pass. New Math symbols live in the already-wrapped `MultiRoomProbeMath.swift`. The
  Release symbol scan is repeated.
- **CON-12, numbers only.** Camera poses are read as 16 floats from `arSession.currentFrame?.camera.transform`
  inside `autoreleasepool`, as the tracking poll already does (`MultiRoomProbeHost.swift:349-363`). No ARFrame,
  image, depth, mesh, USDZ, `CapturedRoomData` archive, ARWorldMap or detector output is retained or written. The
  ARSession delegate is still never set.
- **No change to single-room capture** (`RoomCaptureHost.swift`). `RoomFrameTap` and `LiveRoomMailbox`
  (production) are reused unchanged. `RoomDetector` (DEBUG) gets one additive method (§7.2), which
  `RoomCaptureHost` never calls.
- Nothing leaves the phone; storage, export and Delete all stay as they are (`MultiRoomProbeStore.swift`).

## 3. Room chips
**Where they live:** in two places that must stay in the same order.
- Native: `MultiRoomProbeHost.roomNames` (`MultiRoomProbeHost.swift:66`) builds the chips (`:163-172`). The title of
  each chip is `labels["room." + name]`, falling back to the raw key.
- JS: `MULTI_ROOM_NAMES` (`src/capture/multiRoomProbe.ts:6`) builds the `room.<name>` labels
  (`multiRoomProbeLabels`, `:59-64`) from `dev.multiroom.rooms.<name>`.
- i18n: `dev.multiroom.rooms` in `src/i18n/locales/en.json:1473` and `tr.json:1467`.

**Change:**
- Insert `balcony`, `storage` and `garden` before `other` in both lists. The new order is salon, kitchen, bedroom,
  bathroom, corridor, stairs, balcony, storage, garden, other.
- Strings: en "Balcony", "Storage", "Garden"; tr "Balkon", "Depo", "Bahçe".
- The run file stores the key (`"balcony"`, …), as before. For P3-2 the likely mapping is `garden` → `SpaceKind`
  `OUTDOOR` and balcony → owner decision. That mapping is not part of this task.
- The chip row is already a horizontal `UIScrollView`, so ten chips need no layout change.

## 4. Frame diagnosis
### 4.1 What is known and what is measured
**Known from the iOS 27.0 SDK interface** (`RoomPlan.swiftinterface`, read 2026-10-30):
- `RoomCaptureSession.run(configuration:)`, `stop()` and `stop(pauseARSession:)` (iOS 17+) exist.
  `Configuration` has only `isCoachingEnabled`.
- `RoomCaptureView(frame:arSession:)` and `RoomCaptureSession.arSession` are public.
- `CapturedRoom` has **no public room-level transform**. It exposes surfaces and objects (each with `transform`,
  `dimensions`), `floors`, `sections`, `story`, `version` and `identifier`, and it is `Codable`.
- `CapturedStructure` exposes `rooms`, the merged elements, `sections`, `identifier` and `version`.
- `StructureBuilder.BuildError.invalidRoomLocation` exists, so StructureBuilder checks where rooms are relative to
  each other.

**Known from Apple's iOS 17 guidance (WWDC23 "Explore enhancements to RoomPlan", recalled):** reuse one ARSession
with `stop(pauseARSession: false)`, then call `run` again, so that rooms share a world coordinate system; then merge
them with StructureBuilder. This is what the probe does. Run 1 contradicts the "shared" part.

**Evidence from run 1:**
- Every floor is about one camera height below the origin, and every centre is near the origin. This is what a
  gravity-aligned ARKit origin reset to the device pose at each `run` would produce.
- A builder normalisation would more likely put the floor at y = 0 or the centroid exactly at the origin.
- StructureBuilder still stacked the 4 storeys at plausible heights (2.74–2.98 m). So it had pose information that the
  public geometry does not show.

**Hypotheses that run 2 must separate:**
- **H1 — session reset:** `captureSession.run` resets the world origin, for example by running the ARSession with
  `.resetTracking`, or by swapping the session.
- **H2 — builder re-frame:** `RoomBuilder.capturedRoom(from:)` re-expresses the room in a room-local frame.
- **H3 — hidden pose:** `CapturedRoom` carries an internal reference transform in its Codable payload, and
  StructureBuilder uses it.

H1 and H2 can both be true; H3 is independent.

### 4.2 What the probe records per room (`metrics.frame`)
All values are rounded numbers. Positions are in metres at 1 mm (`probeNumber(_, scale: 1000)`), angles in degrees at
0.01°, and matrix entries at 1e-4.

1. **Camera poses.** Each is `{ t, frameTimestamp, position: [x,y,z], yawDegrees, matrix: [16], tracking }`, or
   null.
   - `preRun`: read in `startRoom` immediately **before** `captureSession.run`
     (`MultiRoomProbeHost.swift:391`). It is null for room 0, because the ARSession is not running yet.
   - `postStart`: read only **after `didStartWith`** (`:431-444`); `run` reconfigures the ARSession asynchronously,
     so a frame that is merely newer than the call can still be in the old world. From `didStartWith` the probe polls
     every 0.1 s for up to 3 s and takes the first frame with normal tracking whose `timestamp` is later than the
     `systemUptime` at `didStartWith`. If none comes, it keeps the last read with `stale: true`.
   - `postStart1s`: a second read 1 s after `postStart`, for audit.
   - `atFinish`: read in `finishRoom` before `stop(pauseARSession: false)` (`:409-417`).
   - `yawDegrees` is the heading of the camera −Z column projected on XZ.
2. **Continuity** (n ≥ 1): `continuityCm` = |postStart.position − preRun.position| and `continuityYawDegrees`.
   - The owner holds the phone still for ~3 s after "Sonraki oda" (§10). So if the world continues, both values are
     small.
   - **Reset signature:** a gravity-aligned reset puts the device at the origin heading −Z, so
     `|postStart.position| ≤ 0.25 m` and `|postStart.yawDegrees| ≤ 5°` while `|preRun.position| > 0.5 m`.
3. **Session identity:**
   - `sameARSession`: `captureView.captureSession.arSession === arSession`, read at `didStartWith`;
   - `arConfiguration`: `{ type: String(describing: type(of:)), worldAlignment: rawValue }` of
     `arSession.configuration`;
   - `anchorCount` at `preRun` and `postStart`, a count only. A drop to 0 hints at `.removeExistingAnchors`.
4. **Live room versus built room (H2).**
   - `captureSession(_:didUpdate:)`, which is empty today (`:523`), offers the room to a probe `LiveRoomMailbox`.
     The detector needs this mailbox too (§7).
   - It also stores a `placementWalls` snapshot (`SurfacePlacement.swift:219`), numbers only, in
     `MultiRoomLiveWalls` under a lock. That box uses an open/closed flag rather than a generation stamp:
     `startRoom` opens it and clears it (`begin`), and `finishRoom`, a capture error or the end closes it (`freeze`).
     Updates that arrive while it is closed, such as a late `didUpdate` of the previous run, are ignored. The probe's
     own `frame.generation` guards only the `postStart` poll.
   - `liveRoom.offer` (the detector's mailbox) runs only when the detector is on.
   - After the build, `liveToBuilt = probeShapeFit(reference: live, moving: built)` (§6.2), giving
     `{ matchedWalls, byIdentifier, yawDegrees, translationCm, rmsCm, method }`, or null when there was no live
     update.
5. **Room placement in its own frame:**
   - `floorY`: the lowest `floors[].transform` y, or null;
   - `wallBaseY`: min(wall centre y − height/2);
   - `centroid`: `{x, z}` of the wall centres.
6. **Camera in room (blocker fix).** ARKit can stay continuous while RoomPlan expresses each room (live *and* built)
   in a per-room frame. Continuity and live → built identity cannot see that case. So the probe keeps this room's
   1 Hz camera positions (scanning phase, after `didStartWith`, normal tracking only; in memory, numbers only) and
   computes `probeCameraInRoom` (pure):
   - `cameraInBuilt`: the fraction of samples whose (x, z) lies inside the built room's wall-endpoint bounding box,
     grown by 0.5 m;
   - `cameraInLive`: the same against the frozen live walls;
   - `cameraSamples`: the sample count.
   The camera is in the ARKit world, so `cameraInBuilt ≥ 0.8` means the room is in that world, and `≤ 0.2` means it
   is in a room-local frame. Between the two, or with fewer than 3 samples, the value is inconclusive. This also
   checks the assumption the detector relies on (camera-world rays against live walls, `RoomDetector.swift:169-170`).
7. **Hidden pose probe (H3).**
   - On the build task, inside `autoreleasepool`, `JSONEncoder` encodes the built `CapturedRoom` **in memory
     only**.
   - The probe records the sorted top-level key names (`codableKeys`).
   - For keys whose name matches `/transform|origin|reference/i`, it records the value only if it is a flat array of
     16 finite numbers, or 4 arrays of 4 (`hiddenTransforms: { key: [16] }`).
   - The encoded data is dropped immediately and never written or logged. Other values are never inspected or stored.
   - CON-12 (architect): acceptable. The payload is geometry and metadata; images, depth and mesh live in
     `CapturedRoomData`, which is never encoded. `simd_float4x4` encodes as a flat column-major `[16]`.
8. **Verdict:** `probeFrameVerdict` (pure, §6.2) returns `{ continuous: Bool?, sessionReset: Bool?,
   roomInWorld: Bool?, builderReframed: Bool?, verdict }`. The verdict is one of:
   - `undetermined`: always for room 0. Its ARKit origin is where its own scan starts, so a world frame and a
     room-local frame both put the camera inside the room. Its flags are still reported (code review);
   - `world`: continuous, and `roomInWorld` true;
   - `sessionReset`: reset, and `roomInWorld` true;
   - `roomLocal`: continuous, and `roomInWorld` false (the H3 shape);
   - `both`: reset, and `roomInWorld` false;
   - `unknown`: anything else.
   `builderReframed` is reported beside the verdict: it says whether the live room was already local (false) or
   RoomBuilder moved it (true).

**Run level, `frameDiagnosis`:**
- `{ sharedFrame: Bool?, counts: { verdict: n }, thresholds }`.
- `sharedFrame` rests on the built non-rescan rooms **≥ 1** only, so room 0's `undetermined` is ignored. It is true
  only if every one of them has the verdict `world`.
- It is false if any room is `sessionReset`, `roomLocal` or `both`.
- Otherwise it is null.

**Sampler (1 Hz, `:337-370`):** each sample adds `cam: [x, y, z]` (mm) and `yaw` from the same `autoreleasepool`
read. The trajectory shows where any jump happens, including between rooms. At ~2000 samples the file grows by about
100 kB.

## 5. Door residuals
- **Primary metric:** the after-merge residuals, today `mergeMovement.doorResidualsAfterMerge` with
  `optional: true` (`MultiRoomProbeHost.swift:671-673`).
  - They move to top-level `doorResiduals` with `frame: "structure"`.
  - The `optional` flag is removed.
  - Pairing is unchanged: `matchProbeDoors(…, skipSharedIdentifiers: true)`, 0.6 m, |cos| > 0.9.
  - Add `withinTangential35Cm`: the count of pairs with |tangential| ≤ 35 cm, the P3-2 candidate tolerance from the
    results §4.
- **Pre-merge residuals** (`:623`) move to `doorResidualsPreMerge` with `frame: "world"` or `"perRoom"`.
  - When `frameDiagnosis.sharedFrame != true`, they get `frame: "perRoom"` and `excluded: true`, and their
    `tangentialAbsCm` stats and `withinTangential35Cm` are replaced by null. The pairs stay for audit.
  - Order of work: `performEnd` computes the frame diagnosis first, then the residuals.
- **`mergeMovement.rooms`** gets the same `frame` tag. With `perRoom`, its translation is the room's *placement*, not
  a drift correction; the results doc must read it that way.

## 6. Loop closure
### 6.1 Decision
The rescan (`rescanOf: 0`) is still excluded from the **primary** StructureBuilder run, so the structure, the scale
test and the run-1 comparability stay the same. Loop closure has two parts:

1. **`shapeFit` (always; does not depend on the frame):**
   - `probeShapeFit(reference: room 0 walls, moving: rescan walls)` gives the RMS and the per-wall plane offsets after
     the best rigid fit.
   - It measures **scan repeatability** in cm, not drift. It works whatever frame each room is in.
2. **`structureFit` (drift in the structure frame):** a second, diagnostic `StructureBuilder` run over all
   non-rescan inputs **plus** the rescans, run after the primary build in the same detached task. The primary
   structure and residuals are written to the run file (main hop and persist) first. It is timed. Only
   metrics are kept; it is never serialized as a structure. It records:
   - `ok` / error, room count, and `merged`: true when the output has fewer rooms than inputs, for example when the
     rescan was fused into room 1;
   - when not merged: the rescan's structure room and room 0's structure room, each matched by `probeMergeMovement`.
     Both are then in one frame, so `matchRoomWalls` + `fitRoomWalls` on them give `{ yawDegrees, translationCm,
     rmsCm }` = **loop closure in the structure frame**;
   - Run 1 suggests the structure frame is the *last* input's own frame (top-storey floor −1.63 m ≈ room 17's own
     floor). Appending the rescan last therefore re-anchors the diagnostic structure; no "shift of the other rooms"
     is reported, because it would measure the anchor change.
   - `invalidRoomLocation` or a merge is expected for room 0 plus a full-overlap rescan. It is a valid outcome and is
     recorded as such, not an error to chase.
3. **`hiddenFit` (primary drift number when H3 holds):** if room 0 and the rescan both carry a hidden transform under
   the same key, `probeHiddenFit` places each room's walls through its transform and fits rescan → room 0. It tries
   the transform and its inverse (the direction is unknown) and keeps the one with more matches, then the lower RMS
   (`direction: "forward" | "inverse"`). `structureFit` then becomes secondary.
4. **`worldFit`:** the existing `probeLoopClosure` (`MultiRoomProbeMath.swift:168-181`). It is kept only when
   `sharedFrame == true`. Otherwise it is `{ frame: "perRoom", excluded: true }`.

**Why this option:**
- A wall-only fit alone cannot measure drift. Without a shared frame it removes exactly the offset we want. The run-1
  numbers suggest that its translation would be the difference between two arbitrary origins.
- The only frame where both rooms are placed is StructureBuilder's. It placed 4 storeys correctly, so it must use
  per-room pose data (H3) that carries ARKit drift.
- Including the rescan in the *primary* run would change the structure we report and the scale test, and fusing could
  hide room 1. A separate diagnostic run costs ≤ 0.25 s (results: 0.21 s at 17 rooms) and isolates the effect.
- If H3 confirms hidden transforms, `hiddenFit` gives the drift on-device, without StructureBuilder.

### 6.2 Pure helpers (`MultiRoomProbeMath.swift`)
- **`probeShapeFit(reference:moving:)`** does a rigid fit of two wall sets that may sit in unrelated frames.
  - Identifier matches are used first. If they give ≥ 2 matches and RMS ≤ 0.3 m, that fit is used
    (`method: "identifier"`).
  - Otherwise, a coarse search runs over yaw candidates. The dominant wall direction of each set (yaw modulo 90°,
    longest-wall weighted) gives 4 candidates (+0/90/180/270°). Each candidate centroid-aligns the sets, then runs
    `matchRoomWalls` + `fitRoomWalls` (`CaptureUtilities.swift:207,252`) on the pre-transformed moving set. One
    refinement pass follows.
  - The fit with the most matches wins; ties go to the lowest RMS (`method: "search"`).
  - Centroid alignment with partial coverage can push pairs past `matchRoomWalls`' 2 m gate in large rooms. The
    refinement re-runs the match on the fitted set, so one missing wall in a 6 × 4 m room still fits (test).
  - `ambiguous: true` when two candidates are within 1 cm RMS and have equal match counts, as in a square room.
  - The result is composed back into a single moving → reference `RoomRigidFit`.
- **`probeFrameVerdict(index:preRun:postStart:liveToBuilt:cameraInBuilt:cameraSamples:)`**, with thresholds kept
  in the output:
  - continuous: `continuityCm ≤ 25` and `continuityYawDegrees ≤ 5`;
  - reset: the reset signature (§4.2 item 2), or `continuityCm > 50`;
  - room in world: `cameraInBuilt ≥ 0.8` true, `≤ 0.2` false, otherwise null; null with fewer than 3 samples;
  - builder identity: `liveToBuilt` translation ≤ 10 cm and yaw ≤ 2° (beautification moves walls a little);
    reframed above 50 cm or 10°; null between;
  - missing inputs → null flags → `unknown`.
- **`probeCameraInRoom(_ camera: [ProbeVector], walls:, margin: 0.5)`** returns the fraction, or nil.
- **`probeTransformWalls(_ walls:, _ m: [Double])`** and **`probeHiddenFit`** (§6.1 item 3); the matrix is
  column-major and its inverse is the rigid inverse.
- **`probePoseJSON(_ m: [Double])`** gives position, yaw (heading of −Z on XZ, 0 at identity) and the rounded matrix.

## 7. Optional detector mode (thermal / memory / battery only)
### 7.1 Bridge and screen
- **Mode meaning:** `.ane` loads the model with `MLComputeUnits.all` (CPU + GPU + ANE; Core ML picks), recorded as
  `computeUnits: "all"`, as in M8-01b (`RoomDetector.swift:65,90`). The label stays "ANE", the existing
  `capture.detector.ane` string.
- **JS screen** (`src/app/dev/multiroom.tsx`): a radio row Off / ANE. ANE alone answers the thermal and battery
  question, so there is no GPU option. It reuses `capture.detector.title|off|ane`
  (`en.json:964`) and the pattern of `src/app/rooms/capture.tsx:196-202`. The default is Off, and the row is
  disabled while busy.
- **Wrapper** (`src/capture/multiRoomProbe.ts:66-70`): `startMultiRoomProbe({ presentFallback, detector })`. When
  detector ≠ off, it adds `detector` and `detectorClasses` exactly as `src/capture/capture.ts:48-55` does, with the
  lazy `require('./detectorClasses')`. It also adds the label `detectorStatus` = `capture.detector.status`.
- **Native** (`CapabilitiesModule.swift:183-184, 219ff`): parses `options["detector"]` with
  `RoomDetectorMode(rawValue:)`; anything but `ane` is `.off`, and the classes with `detectorClassesFromJSON`, as at `:266`.
  Both are passed to `MultiRoomProbePresenter.start` → `MultiRoomProbeHost.init`.

### 7.2 Lifecycle
It mirrors `RoomCaptureHost.swift:80-82` and `:351-357`.
- **Init:** when mode ≠ off, the host creates one `RoomDetector(mode:classes:room: liveRoom)` for the whole session.
  It registers the detector on a host-owned `RoomFrameTap` (registration must precede any `start`, see
  `RoomFrameTap.swift:67-69`). With mode off, no consumer is registered, so the tap never starts and run 2 with Off is
  identical to run 1.
- **`beginRun`:** `detector.start()` loads the model once (`RoomDetector.swift:82`).
- **At `didStartWith`** (not right after `run`, so no tick hits the session mid-reconfiguration; mirrors
  `RoomCaptureHost.swift:351-357`):
  - `detector.setOrientation(…)`;
  - `frameTap.start(session: captureView.captureSession.arSession) { phase == .scanning }`. `start` calls `stop()`
    first (`RoomFrameTap.swift:95-97`), so restarting on every "Sonraki oda" is safe.
- **Mailbox:** `LiveRoomMailbox.close()` is terminal (`SurfacePlacement.swift:215-217`), so the probe never calls it.
  Between rooms the mailbox still holds the previous room, so the detector's first frames of the next room place
  against stale geometry. This is harmless, because nothing from the detector is written.
- **`finishRoom`:**
  - `frameTap.stop()`;
  - then `frameTap.whenIdle { detector.roomStats { … } }`.
  - Between rooms no frames are delivered; the model stays loaded.
- **New DEBUG method `RoomDetector.roomStats(_ completion:)`.** It runs on the detector queue and does not check
  `active`. `stop()` enqueues `inference.removeAll()`, so a `roomStats` that runs later (a tearDown race) would slice
  past `count`. The marks live in a pure `ProbeDetectorRoomMarks` (`MultiRoomProbeMath.swift`) that clamps them to
  the current counts. It returns the deltas since the previous call of `framesSeen`, `inferred`, `skippedBusy` and
  `unplacedTracking`, plus `inferenceP50Ms` / `inferenceP95Ms` over `inference[mark...]` (`probePercentile`, the same
  nearest-rank rule as `detectorPercentile`, kept in the probe maths so host tests need no RoomPlan sources). It
  then advances the marks. It also returns `status`, `modelLoadMs` and `computeUnits`. It never returns frames,
  detections or clusters.
  - The result is merged into `rooms[index].metrics.detector`, together with `frameTap.effectiveRate` read at finish,
    by whichever arrives later: the stats or `appendRoom`. Then the file is persisted.
- **End (`performEnd`, `:597-653`):**
  - `frameTap.stop()`;
  - if a room was in progress, one last `roomStats` for the discarded room;
  - then `detector.finishSampling()`;
  - `detector.stop()` in that completion, with a 2 s fallback timer. The fallback also writes the summary from
    `detectorInfo`.
- **A room that ends without "Odayı bitir"** (a capture error, or an unexpected stop while scanning) also freezes
  its live walls and calls `stopDetectorTap`, so its detector numbers are recorded.
  - Top-level `detector` = `{ mode, computeUnits, status, modelLoadMs }`.
- **`tearDown` (`:811-842`):** `frameTap.stop()`, `detector?.stop()`, `detector = nil`, unconditionally and
  idempotently. Background and module destroy go through the same path.
- **Status line:** `detector.deliver` hops to main and, while scanning, sets a second small `UILabel` under the
  status label. The text is the `detectorStatus` template with `{n}` / `{ms}` / `{k}`, or the refusal code, for example
  `MODEL_MISSING`.
  - There is no overlay and no boxes.
  - The refusal code is also stored in `detector.status`.
- **Never written:** `detector.snapshot(…)` (detections, positions, clusters) is not called. Clusters accumulate in
  mixed per-room frames, are meaningless here and stay in memory, capped by the detector's own logs, until `stop()`.

## 8. Run file version 2
`MultiRoomRunDocument.json` (`MultiRoomProbeMath.swift:361-368`) writes `version: 2`. The changes:
- **Added:**
  - `frameDiagnosis`;
  - `doorResidualsPreMerge`;
  - `detector` (null when off);
  - per room `metrics.frame` and `metrics.detector`;
  - per sample `cam` and `yaw`;
  - `loopClosure[]` items `{ room, shapeFit, hiddenFit, worldFit }` plus top-level `structureFit` (one diagnostic
    run covers all rescans).
- **Changed:**
  - `doorResiduals` now holds the after-merge residuals with `frame: "structure"`;
  - `mergeMovement` loses `doorResidualsAfterMerge` and gains `frame`.
- **Unchanged:** everything else, including the crash rule (`end: null` → crashed) and `end.pending`.

**List (`multiRoomRunListEntry`, `:373-384`)** reads both versions:
- `version = json["version"] as? Int ?? 1`;
- `sharedFrame` from `frameDiagnosis.sharedFrame`, or null for v1 and for a missing value;
- `detector` from `detector.mode`, or `"off"`.

All other fields keep their v1 parsing.

**JS:** `MultiRoomProbeRun` gains `version: number`, `sharedFrame: boolean | null` and `detector: string`. The card
shows `v{version}` and, when not off, the detector mode.

Old v1 files stay listable, shareable and deletable. Analysis scripts must branch on `version`.

## 9. Tests
**Swift host tests** (`modules/capabilities/tests/MultiRoomProbeTests.swift`), synthetic data only, with the
unchanged P3-1 compile line (`RoomDetectorMath.swift` needs RoomPlan-dependent types, so it is not added).
- **`probeShapeFit`:**
  - a 4 × 3 m room rotated by 37° and moved by (6, −1.5, 3) m with fresh UUIDs is recovered within 1 cm / 0.1°. One
    wall is split into 1 m + 3 m segments, because a plain rectangle is 180° symmetric and correctly reports
    `ambiguous`;
  - matching by identifier is preferred;
  - a square room gives `ambiguous: true` with RMS ≈ 0;
  - a partial rescan of a 6 × 4 m room with one wall missing still fits;
  - an empty or single-wall set gives nil.
- **`probeCameraInRoom`:** inside, outside, margin, fewer than 3 samples.
- **`probeFrameVerdict`**, as a table:
  - continuous + camera in room → world;
  - preRun far, postStart ≈ 0 heading −Z, camera in room → sessionReset;
  - continuous + camera outside → roomLocal;
  - reset + camera outside → both;
  - live → built offset of 2 m → `builderReframed` true;
  - missing poses → unknown;
  - room 0 rules.
- **`probeHiddenFit`:** forward and inverse transforms are both recovered; no shared key gives nil.
- **`probePoseJSON`:** yaw for 0/90/−90°, rounding, a non-finite value → null.
- **Door residuals:**
  - `sharedFrame` false → pre-merge `excluded`, stats null, pairs kept;
  - after-merge → `frame: "structure"` and `withinTangential35Cm`, with no `optional` key.
- **Structure loop-closure maths:** two placed rooms, offset by 12 cm / 1.5° → fit within tolerance; the `merged`
  flag is set when there are fewer output rooms.
- **`ProbeDetectorRoomMarks`:** deltas and p50/p95 over consecutive marks; after the arrays are cleared (as by
  `stop()`), the marks clamp and nothing traps.
- **Run file:**
  - the v2 shape keys and `version: 2`;
  - the list entry for a v1 document (no new keys): version 1, `sharedFrame` null, `detector` "off", the same reason
    and counts as before;
  - the v2 entry;
  - `end: null` → crashed for both versions.

**Python:** `MultiRoomProbeReleaseGuardTests.py` (regex + `probeShapeFit|probeFrameVerdict`) and
`DetectorReleaseGuardTests.py` pass.

**Jest** (`src/__tests__/multiRoomProbe.test.tsx`):
- the labels contain `room.balcony|storage|garden` in en and tr ("Balkon", "Depo", "Bahçe");
- `MULTI_ROOM_NAMES` equals the Swift `roomNames` array, parsed from `MultiRoomProbeHost.swift` text (order parity);
- the detector radio sends `{ detector: 'ane', detectorClasses: <string> }` and the `detectorStatus` label only for
  ANE;
- Off sends neither;
- a v1 run (no `version`) renders as `v1`.

**Verification doc `P3-1b-verification.md`:**
- the Debug pod build;
- the Release build plus the `nm` / `strings` scan (0 probe symbols, as in P3-1);
- the test outputs.

## 10. Owner phone protocol (run 2)
Dev client, not attached to Xcode, not charging.
1. **Frame run, detector Off:** one storey, 4–5 rooms, then "İlk odayı tekrar tara", "Evi bitir" and "Ölçek testi".
   After every "Sonraki oda", **hold the phone still for ~3 s** until the preview is back: walking during
   initialisation confounds the 25 / 50 cm continuity thresholds. This answers H1/H2/H3, loop closure and
   repeatability.
2. **Thermal run, detector ANE:** the same rooms, or more, in one session. Compare thermal, memory and battery with
   run 1 and step 1.
3. Use the new chips for balconies, storage and the garden. Garden outdoors is optional (open in results §5).

## 11. Out of scope
- Any change to single-room capture, the API, the schema, the editor or `RoomDocument`.
- Storing an ARWorldMap, and resuming across sessions (P3-2, owner decision on CON-12).
- Detector output in the probe's geometry or run file.
- Fixing the frame behaviour itself. P3-2 takes placement from StructureBuilder (results §4) whatever run 2 shows.

## 12. Review fixes (architect, 2026-10-30)
| # | Finding | Applied in |
|---|---|---|
| 1 | Blocker: verdict misses continuous ARKit + per-room RoomPlan frame | §4.2 items 6, 8; §6.2 `probeCameraInRoom`, verdict `roomLocal`; §9 tests |
| 2 | postStart may be a pre-reset frame | §4.2 item 1 (after `didStartWith`, `postStart1s`), item 2 reset signature |
| 3 | structureFit anchor; `primaryShiftCm` | §6.1 item 2: `primaryShiftCm` cut; `invalidRoomLocation`/merge is a valid outcome |
| 4 | Add `hiddenFit` | §6.1 item 3; §6.2; §9 |
| 5 | `roomStats` after `stop()` can trap | §7.2 `ProbeDetectorRoomMarks` clamps; §9 |
| 6 | Mailbox semantics | §7.2 Mailbox |
| 7 | Start the tap at `didStartWith` | §7.2 |
| 8 | Hold the phone still after "Sonraki oda" | §10 step 1 |
| 9 | CON-12 on H3 acceptable | §4.2 item 7 |
| 10 | Cut GPU and `primaryShiftCm` | §1, §7.1, §10; §6.1 |
| 11 | Partial-rescan test | §6.2, §9 |
| 12 | Guard regex | §2, §9 |

**Code review (2026-10-30, APPROVE WITH CHANGES, no blockers):**

| # | Finding | Applied in |
|---|---|---|
| 1 | `withinTangential35Cm` null when excluded | §5; test `residualFrames` |
| 2 | Persist the primary structure before the diagnostic run | §6.1 item 2 |
| 3 | Room 0 cannot tell world from roomLocal | §4.2 item 8 (`undetermined`), `sharedFrame` on rooms ≥ 1; tests |
| 4 | A room that fails while scanning: detector deltas and live walls | §7.2 |
| 5 | The fallback writes the detector summary | §7.2 |
| 6 | `.ane` = `MLComputeUnits.all` | §7.1 |
| 7 | Gate `liveRoom.offer` on the detector | §4.2 item 4 |
| 8 | `MultiRoomLiveWalls` semantics | §4.2 item 4 (open/closed flag) |
| 10 | Nit: coupling (left as it is, by decision) | `RoomDetector.roomStats` uses the probe's `ProbeDetectorRoomMarks`, so DEBUG `RoomDetector` depends on `MultiRoomProbeMath.swift`. Both are DEBUG-only. |

## Architect review (2026-10-30)
**Verdict: APPROVE WITH CHANGES** (1 blocker, 7 should, 4 nits). Hard rules hold: all new code lands in already-wrapped
DEBUG files or the DEBUG bridge block (`CapabilitiesModule.swift:181-237`), `RoomDetectorMode` is DEBUG-only
(`RoomDetectorMath.swift:1,6`) so the compiler enforces it, and `RoomCaptureHost`/`RoomFrameTap` are unchanged.

1. **Blocker — the verdict cannot see the most likely case.** If ARKit stays continuous but RoomPlan expresses each
   room (live *and* built) in a per-room frame, continuity passes, live→built is identity, and §6.2 (lines 195-200)
   returns `world`. Add a pure `cameraInRoom` test: fraction of this room's 1 Hz `cam` samples (scanning phase,
   ARKit world) inside the built room's wall bbox/floor polygon (+0.5 m). `world` requires it ≳ 0.8; continuous +
   camera outside → new verdict `roomLocal` (H3 shape). It also checks the assumption the detector already relies on
   (camera-world rays against live walls, `RoomDetector.swift:169-170`). Add its table tests.
2. **Should — postStart may be a pre-reset frame.** `run` reconfigures the ARSession asynchronously; "first frame newer
   than the pre-run uptime" (lines 89-91) can still be in the old world → false `continuous`. Take postStart only from
   frames after `didStartWith` with normal tracking, keep a second read at +1 s, and add the reset signature
   `|postStart.position| ≤ 0.25 m && |yaw| ≤ 5°` (a gravity-aligned reset puts the device at origin heading −Z).
3. **Should — structureFit frame anchor.** Run 1 shows the structure frame is the *last* input's own frame (top storey
   floor −1.63 m ≈ room 17's own floor; `P3-1-results.md:37`). Appending the rescan last re-anchors the diagnostic
   structure, so `primaryShiftCm` (line 169) is the anchor change, not disturbance. Either cut `primaryShiftCm` or
   compute it after a rigid fit of diagnostic→primary. Expect `invalidRoomLocation`/merge for room 0 + full-overlap
   rescan; treat that as a valid outcome, not an error to chase.
4. **Should — add `hiddenFit`.** If `hiddenTransforms` exist, compute loop closure on-device by placing room 0 and the
   rescan walls through their hidden transforms and fitting (pure, testable). That is the drift number; structureFit
   becomes secondary.
5. **Should — `roomStats` after `stop()` can trap.** `stop()` enqueues `inference.removeAll()` (`RoomDetector.swift:224`);
   a `roomStats` queued later from `finishRoom`'s `whenIdle` (tearDown race) slices `inference[mark...]` past `count`.
   Clamp marks to `count` or return nil when stopped; test it.
6. **Should — mailbox semantics.** `LiveRoomMailbox.close()` is terminal (`SurfacePlacement.swift:215-217`): never call
   it between rooms. Between rooms it still holds the previous room, so the detector's first frames of the next room
   place against stale geometry — harmless (nothing written), document it.
7. **Should — start the tap at `didStartWith`, not right after `run`** (mirrors `RoomCaptureHost.swift:351-357`), so no
   ticks hit the session mid-reconfiguration; set orientation there too.
8. **Should — owner protocol (§10):** hold the phone still ~3 s after "Sonraki oda"; otherwise walking during
   initializing confounds the 25/50 cm continuity thresholds.
9. **CON-12 on H3: acceptable.** `CapturedRoom`'s Codable payload is geometry/metadata (surfaces, objects, polygons,
   confidence, identifiers, story, version; iOS 17+ payloads are reported to carry a room-level reference-origin
   matrix). Images, depth and mesh live in `CapturedRoomData`, which is never encoded. Keep it in-memory, top-level
   keys only, inside `autoreleasepool`, never logged. Note `simd_float4x4` encodes as a flat column-major [16].
10. **Nit — over-engineering:** cut the GPU radio option (ANE alone answers thermal/battery), and `primaryShiftCm` if not
    re-fitted (3). `sameARSession`/`arConfiguration`/`anchorCount` are cheap; keep.
11. **Nit — `probeShapeFit`:** centroid alignment with partial coverage can push pairs past `matchRoomWalls`' 2 m gate in
    large rooms; add a partial-rescan test (one wall missing, 6 × 4 m room).
12. **Nit — guard/compat:** v2 list parsing (`?? 1`) is fine; optionally add `probeShapeFit|probeFrameVerdict` to the
    Python guard regex — cheap extra protection, not required.
