# M9-2 rev 4: independent architect review (2026-11-15)

**Input.** `M9-2-home-capture-detector-spec.md` rev 4, at commit de2898ef in worktree `renoda-m9-6`.

**Method.**
- Every file:line below was read in this worktree today.
- The JS line numbers are a snapshot. The RoomPlan window's head is not here.
- No code was run. This is a desk review only: no xcodebuild, jest or DB.

**Verdict.**
- The design direction holds: a fresh pipeline per room, a snapshot joined before `saveRoom`, no API change, and no
  session-folder sidecar.
- Two BLOCKs (the raw-scan count cap and the join contract) and five HIGHs must be fixed in the spec before
  implementation starts. All of them are applied in rev 5.
- Most of the §0 "verified" claims check out line by line. The exceptions are listed under "Claims checked" at the end.

## BLOCK

### B1. `RoomScanStore` keeps at most 10 raw scans per owner and 30 per device
- **The code.** Retention is not only 14 days: `pruningKeys` also removes everything beyond the newest 10 per owner and
  30 per device (`RoomScanStore.swift:57-73`). Every `save` triggers a prune (`:135`).
- **Each prune also sweeps the object-crop sidecars** of every scan id that is no longer stored
  (`sidecarKeeping` → `RoomCropStore.sweep`, `:322-330`).
- **What rev 4 does with this.** One raw scan per home room, "with its own 14-day retention" (D9, §8). Consequences:
  - **The round evidence evicts itself.** §12 asks for about 10 rooms per run. A1 compares against same-day
    single-room scans. P3 run 2 had 23 rooms.
    - The 11th home room evicts the owner's oldest raw scan, which may be one of the A1 single-room references or
      the home's own room 1.
    - In a 23-room home, rooms 1–13 lose their detector blocks during the session, so the §12 per-room numbers
      (`modelLoadMs`, inference, `liveDisplay`, `alignPt`) and A8 are lost.
  - **Pending single-room crops are deleted.** A single-room review not yet uploaded holds crops under its raw-scan id.
    When a home scan evicts that raw scan, the sweep deletes the crops.
  - **"Ham taramalar" fills with 10 unlabelled home rooms** and pushes everything else out.
- **Fix (rev 5 D9).**
  - **Recommended:** raise the caps for the owner's test round to **40 per owner / 60 per device** (one constant pair,
    `RoomScanStoreTests` updated). This is a new slice N0.
    - The DETECTOR text promises only "en fazla 14 gün", so a higher count does not contradict it.
    - It is still a retention number, so it goes to the owner as Q2.
  - **The raw-scan list labels a home room** (`homeCapture.index`) so the owner can tell the rooms apart.
  - **Rejected alternatives:**
    - one aggregate raw scan per session: a growing rewrite on the main actor and memory per room;
    - one file at session end: lost on a jetsam, and on a lock because of `.completeFileProtection`;
    - a filename marker for home scans: changes `parseName`, the JS ids and the strip-by-epoch logic.
  - **Stats-only home blocks (no poses)** remain the privacy fallback. They do not fix the count on their own.

### B2. `joinRoom` has no defined outcome without a run, and the build background task ends before the join
- **No run, no outcome.** The spec's own case "`.didStart` arrived while `.stopping`" leaves no run for the
  generation (§4.2). Neither do a run discarded before the build or a `tearDown`. In all three cases rev 4 does not
  say whether `then` is called.
- **`.building` has no watchdog.** It leaves only through `.built` (`HomeCaptureMath.swift:478-481`). "Evi bitir"
  while building only sets `pendingEnd` (`:490-493`). So a join that never calls `then` freezes the home: no "Sonraki
  oda" and no end.
- **The background task.** The detached build ends its background task right after `roomBuilt` returns
  (`HomeCaptureHost.swift:584-587`), and `roomBuilt` clears `buildTask` first (`:597`).
  - With an asynchronous join, `saveRoom` runs after the task has ended. A phone locked or backgrounded during the
    build can be suspended before the room is written. Rev 4 D3 claims the opposite.
  - `tearDown`'s `buildTask?.end()` (`:928`) cannot end a task it no longer holds.
- **Fix (rev 5 §4.2, §4.3, D3):**
  - `joinRoom` calls `then` **exactly once**, always with `DispatchQueue.main.async`:
    - at once when no run exists for the generation, or the run is already discarded;
    - on snapshot arrival;
    - at the deadline;
    - on `discardRoom` or `tearDown` (the closure's phase guard then saves nothing).
  - `roomBuilt` takes the task. `buildTask` stays set until the closure ends it. `tearDown` still ends it. Verified:
    `machine.close()` sets `.closed` (`HomeCaptureMath.swift:512`), so the guard `machine.phase == .building` holds
    after a `tearDown`.
  - Host test: "join without a run fires once". Python guard: `task.end()` appears inside the join closure, and the
    build closure no longer calls `task.end()` directly after `roomBuilt` when a pipeline exists.

## HIGH

### H1. Withdrawal during or just before a long home scan leaves pose data, and nothing re-runs the sweep
- **The cutoff.**
  - The raw-scan strip cutoff is `withdrawnAt + 5 min`, compared with each raw scan's own epoch
    (`detectorConsentPurge.ts:63-66`, `rawScans.ts:118`).
  - A home session reads the consent once at its start and keeps committing raw scans with poses for 15 minutes or
    more.
  - A withdrawal made on another device mid-session leaves every room committed more than 5 minutes later with its
    detector block, until prune.
- **The sweep never re-runs.**
  - `stripDetections` "skips active sessions; the sweep repeats after the scan" (§4.5).
  - The sweep runs only at launch and on a `/me` change (`detectorConsentPurge.ts:68-75`), and returns early while
    `isScanRunning()` (`:83`). It does not mark itself swept then.
  - Nothing triggers it again at the scan's end.
- **§6.4 is also wrong on one point.** `purgeLocalForWithdrawal` (`:27-33`) has no `isScanRunning()` skip. The risk is
  small, because the native host is modal, so in-app withdrawal cannot happen during a home scan.
- **Fix (rev 5 §4.5, §6.4, D11):**
  - The raw scan's `homeCapture` gains `sessionStartedAtMs` (from `sessionStartedAt`, `HomeCaptureHost.swift:104`).
  - The native home strip also strips every owner raw scan whose `homeCapture.sessionStartedAtMs` is before the
    cutoff, so the cut is by session start, not by file epoch.
  - `captureHome`'s `finally`, after `scanEnded()`, runs `sweepDetectorData(cached /me, ownerKey)`.
  - After a successful strip, J3 drops the uploader's cached room files for the stripped sessions (`fileCache`,
    `homeUploader.ts:361-384`). Otherwise, after a re-grant the cache would post detections that were already stripped
    on disk.
  - Accepted residual (lawyer item L-a): until the scan ends, the rooms of a running session keep detecting on the
    phone. Uploads already drop detections through the uploader's DETECTOR check and the server tripwire.

### H2. The "verbatim" options builder carries the DEBUG override into home
- **The override.** `capture.ts:62` gives `devMode` to an **unflagged** dev account with no consent at all
  (`consented || !detectorAccountFlagged`).
- **The conflict.** Moved verbatim (§6.1) and passed by home, it runs the home detector, its raw scans with poses and
  the mark UI for an unflagged account. That contradicts D4, D8 and A4.
- **Fix:** home calls the builder without `devMode`. Its only dev control is the dev-only home toggle (J1). Jest:
  in home, the DEBUG switch on an unflagged account sends no detector or mark key.

### H3. The API_400 fallback is too broad and wraps only the first POST
- **Too broad.** Rev 4 retries on "a 400 that is not an interior-wall rejection". That includes
  `CAPTURE_CONSENT_REQUIRED` and `CAPTURE_CONSENT_OUTDATED`, which are pause codes (`homeUploader.ts:248-256`), so the
  room would be posted twice.
- **First POST only.** A 400 caused by detections on an interior-wall retry body is rethrown at `:804`, and the room
  fails.
- **Fix:** one helper wraps every `postCaptureHomeRoom` call: the first POST and each interior-wall retry. It retries
  once without detections only when all of these hold:
  - `pauseFor(error) === null`;
  - `error.code === 'VALIDATION_FAILED'` (`http-exception.filter.ts:51`);
  - the body has DETECTOR objects;
  - the rejection is not an interior-wall one.
  The detection-free body then follows the existing path.

### H4. The late path cannot reseat manual marks and writes a counter it cannot write
- **No live walls.** The frozen live room and its walls come only from the `whenIdle` callback (§4.4 step 6). If the
  deadline passes first (tap queue busy on a hot phone), `commitRoom` has no live walls. The fit is then nil, so the
  manual wall marks keep live positions, and `normalizeCapture` can drop them when they are more than 0.3 m from a
  wall.
- **An impossible write.** "Counted in the raw scan as `lateMarksDropped`" (D3) is impossible: the raw scan has
  already been saved by then, and `RoomScanStore` has no update.
- **Fix:** `endRoom` closes the live-room mailbox **synchronously** on the main actor and keeps the walls and openings
  on the run. `close()` is lock-protected (`SurfacePlacement.swift:226-234`); a tap sample in flight then simply peeks
  nil. `whenIdle` only orders the snapshot after the last sample. `lateMarksDropped` is dropped. A late room is
  `state: "late"` in `marks` and `SNAPSHOT_LATE` in its raw scan.

### H5. `commitRoom` must come after `saveRoom`'s refusals
- **The refusals.** `saveRoom` returns `TOO_MANY_ROOMS` and `BUILD_FAILED` before the write
  (`HomeCaptureHost.swift:610-612`).
- **The gap.** Rev 4 says only "before the one `writeRoom`". A `commitRoom` placed before those guards saves an
  orphan raw scan and releases the run for a room that is then lost.
- **Fix:** `commitRoom` comes right after `isValidJSONObject(scan)` and before `writeRoom`. `commitFailed` covers only
  the write failure. A Python guard checks the order.

## MEDIUM

- **M1. Release the detector at `endRoom`.**
  - `RoomDetector`'s queue is serial (`RoomDetector.swift:49`).
  - `snapshot` is queued before `stop()`'s clearing block (`:427`, `:529-536`) and does not check `active`. So
    `detector.stop()` called right after `detector.snapshot(…)` still yields the full block and frees the model during
    the build.
  - Rev 4 releases it at commit. In the late path the model then lives on, and room N+1's detector can load while room
    N's model is still held. Rev 5 stops it in `endRoom`.
- **M2. Model lease gaps between rooms.**
  - **The gap.** Each detector holds its lease only for its own room (`RoomDetector.swift:175`). Between rooms no
    lease is held, so a model sync can remove the pinned folder (`removeUnheld`, `DetectorModelStore.swift:433`;
    `removeIfUnheld`, `:413,425`). The next room then gets `MODEL_MISSING`, or rooms in one home use different
    versions.
  - **Fix:** the coordinator acquires a session lease (`DetectorModelLease.acquire(in:version:)`) at the first
    `roomStarted` and releases it at `tearDown`.
  - **Not covered:** `DetectorModelStore.clear()` (`:389-392`, kill switch, sign-out) ignores leases. The accepted
    result is per-room `MODEL_MISSING`, i.e. `marks.state: "failed"`.
- **M3. The T4 notice in home.**
  - `ScanNotice`'s `photos` line says crops are taken (`ScanNotice.tsx:23`). Home takes none, so home passes
    `photos={false}`.
  - Home must also keep the 400 ms deferral before presenting native (`capture.tsx:422-427`), because a native view
    controller cannot be presented while an RN Modal dismisses.
  - `requestHomeStart` is a **new** function; it is not in today's code. It replaces the direct `captureHome()` call
    of the intro's begin button (`capture.tsx:365`).
- **M4. The pipeline guard reuses the CON-12 list.**
  - `RoomCapturePipeline*.swift` and `RoomMarkFlow.swift` are not `Home*`, so `HomeCaptureReleaseGuardTests.FORBIDDEN`
    does not cover them.
  - The new guard imports that `FORBIDDEN` pattern (ARWorldMap, encoders, USDZ, mesh, image, depth) and adds its own
    tokens.
- **M5. The `liveToProcessed` mapping is not specified.** Use the single-room expression
  (`RoomCaptureHost.swift:569`):
  ```swift
  roomCropProcessedIds(live: roomCropObjects(frozen), processed: roomCropObjects(built), liveWalls:, processedWalls: placementWalls(built))
  ```
  Neither name contains a crop-guard token.
- **M6. `roomDetectorStartOptions` cannot decode mark keys in a Foundation+simd file.**
  - `RoomMarkKey` sits inside `#if canImport(RoomPlan)` (`SurfacePlacement.swift:219,274`). `detectorVersionValid`
    lives in `DetectorModelStore.swift:62`.
  - The pure function therefore returns the mode, raw classes, limits, version and the size-checked `markKeys` string.
    `CapabilitiesModule` decodes `[RoomMarkKey]`, as at `:381-383`.
- **M7. "Test builds only" is half enforced.**
  - Raw-scan sharing is enforced as `__DEV__`-only (`settings/raw-scans.tsx:61,119`), so the consent-text gap at
    `detector/tr/v1.md:9` cannot happen in Release.
  - The home detector itself is **not** dev-only. It runs for any flagged account in a build where
    `homeCaptureFlagEnabled()` is true (`homeCapture.ts`: `__DEV__ || EXPO_PUBLIC_HOME_CAPTURE === '1'`).
  - This goes to the owner as Q3. Recommended: gate the home detector options on `__DEV__` for this round. It does not
    block.
- **M8. `stripDetections` runs under `HomeCaptureStore.lock`** (`HomeCaptureStore.swift:114`), as `markUploaded` does.
  Otherwise a read-modify-write could race a tombstone write and bring `scan` back. It skips files that are
  `uploaded` or `removed`.
- **M9. `included` is read with the existing cast.** `result.room.document` is typed loosely; `postedSpace` casts it
  (`homeUploader.ts:388`). J2 uses the same cast and counts `capturedObjects` with `source === 'DETECTOR'`.
- **M10. Split N2.** As one Sonnet slice it is too large:
  - N2a: coordinator, router, run lifecycle, the always-fires join, release at `endRoom`, session lease;
  - N2b: `commitRoom` (reseat, block, raw scan) and the pipeline guard.

## LOW

- **L1. Router staleness.** `liveRouter.offer` carries no generation, because the same `RoomCaptureSession` serves
  every room. Closing the slot at `endRoom` or discard makes this safe in practice. Optional: latch the first
  `CapturedRoom.identifier` per run and drop the others. Phone check §10.5.
- **L2. "`didStartWith` twice" is unverified.** No code or doc in this worktree shows it for home. If it does happen
  inside one run, the origin may move mid-room. Rev 5 counts it (`stats.home.didStartRepeats`) and leaves the
  behaviour unchanged.
- **L3. The dev home toggle is read once at mount**, from AsyncStorage into state. `captureHome` reads the state
  synchronously (H2).
- **L4. JS anchors by call, not line:**
  - the `normalizeCapture(excludeScanOpenings(` call in `runOnce`;
  - each `postCaptureHomeRoom(` call;
  - `isInteriorWallRejection`;
  - `captureHome`, `openHomeIntro` and the `ScanNotice` element.
- **L5. `commitRoom` runs on the main actor:** JSON plus a protected write of up to about 1 MB. This is acceptable in
  `.between`, as single-room `completeScan` does.
- **L6. Numbering.** §16 came before §15.

## Attack points, answered

### 1. Lifecycle and frames
- **Every exit path:**
  - `finishRoom` and `requestEnd(keep: true)` go through `.stopSession`, then `endRoom`.
  - `requestEnd(keep: false)` while scanning (background, tracking failure), `restartTimeout` and the watchdog with
    `pendingEnd` reach `performEnd`, then discard.
  - The watchdog without `pendingEnd` and a `didEndWith` error go to `.roomLost`, then discard.
  - A build failure is discarded. A save failure ends in `commitFailed` and `.roomLost` (discard is a no-op, the run
    is closed).
  - `interrupt` and `cancel` go through `tearDown`.
- **Each path releases once:**
  - `stop()` is idempotent: the lease is released once because `leased` becomes nil.
  - The mailbox `close()` is terminal.
  - A late snapshot completion holds its run object, finds it closed and drops.
- **Generation numbers are nearly redundant on the main actor.** The real hazard was the router (L1).
- **Frames (P3-1c run 2, `P3-1c-exterior-probe.md:196-206`).**
  - What was measured: every `run` moves the ARKit origin to the device and keeps the heading. The translation
    between rooms has a median of 314 cm (max 1193). The residual yaw has a median of 0.35° (max 4.21°).
  - **Example.** A chair at (1.0, −1.2, −2.0) in room 1's frame. The user walks 3.14 m along +x and starts room 2.
    - In room 2's frame the chair is at (−2.14, −1.2, −2.0).
    - A session-wide cluster list would keep the room-1 value and read it in room 2's frame, so the box lands 3.14 m
      off.
    - Even with the translation corrected, a 4.21° yaw error at 5 m gives 5 × tan 4.21° ≈ 0.37 m of lateral error.
      That is above the 0.3 m wall tolerance (`normalizeCapture.ts:502`).
  - So per-room state (D1) is **necessary**.
  - **What gets saved.** Room N's clusters, live walls and manual marks are all in room N's run frame. `commitRoom`
    reseats them into the built room's frame through the wall fit (`matchRoomWalls`/`fitRoomWalls`, as
    `RoomCaptureHost.swift:349-378`).
  - The `marks` therefore share `scan`'s frame. The uploader projects them with the same `normalizeCapture` frame,
    and `layout.json` places the room as a whole.

### 2. The 3 s join
- **It cannot delay the next room's start.** The machine stays in `.building`, so "Sonraki oda" is disabled for at
  most about 3 s more, and only when the build finished first.
- **Manual marks** are kept in every built room, also when late (H4). They are lost only with the room itself
  (`interrupt` during the build, as today).
- **No deadlock.** Every wait is `async` on main and nothing is `sync`. The real hazard was a missing `then` (B2).

### 3. Model per room
- Two detectors could be alive only in the late path; M1 closes that.
- One MLModel load per room happens after `didStartWith`, so it does not touch the 5 s restart gate.
- Thermal and memory are measured by §12.

### 4. The hard rules
| Rule | Rev 4 | Gap |
|---|---|---|
| H1 Session id | respected | — |
| H2 Start order | respected | with L3 and M3 |
| H3 Geometry | respected | — |
| H4 Upload retention | violated in effect: the raw scans are not under "their own 14 days" but under a count cap | B1 |
| H5 POST keys | respected | H3 |
| H6 Consent write | respected | — |

### 5. Privacy
- **The gate.** Identical to single-room only once H2 is applied.
- **Withdrawal:** see H1.
- **Retention:** see B1.
- **The text gap:** see M7.
- **Purges.** Account deletion and CAPTURE purge of local raw scans follow single-room (not re-verified here).
- **The delete UI** lists home rooms beside single-room scans (labels in B1).

### 6. No API change
Verified, and it holds:
- detected marks become `source: 'DETECTOR'` objects (`normalizeCapture.ts:577-587`);
- they pass `CapturedObjectInputDto` (`room.dto.ts:559,588`; at most 150 objects, `:679`, and normalize caps at 150 with
  detections last, `normalizeCapture.ts:467,679-680`);
- the tripwire (`rooms.service.ts:313-321`) runs for home through `createCaptureInTx`
  (`home-capture.service.ts:134`);
- `enqueueMatch` (`:82`) gives SIZE, and PHOTO finds no crops.

`detection_summary` is not needed this round.
- Old API (before M9-3b): the narrowed H3 fallback.
- Old app with the new API: unchanged.

### 7. JS hooks
Name the anchors as in L4. `requestHomeStart` is new (M3).

### 8. Slices
See the verdicts below. The missing items were:
- the cap change (N0);
- the session-start strip (N4);
- the post-scan sweep (J3);
- the N2 split.

### 9. Owner questions
Q1 is not the only one:
- **Q2:** the raw-scan count cap (B1);
- **Q3:** the home detector in non-dev builds this round (M7).

## Claims checked
- **Confirmed:** §0.1–§0.5 line references (host, machine, store, single-room host, JS start and uploader, API).
- **Corrected:**
  - D9 retention: the count cap (B1);
  - D3: the background task (B2) and `lateMarksDropped` (H4);
  - §4.5: "the sweep repeats after the scan" (H1);
  - §6.4: the skip in `purgeLocalForWithdrawal` (H1);
  - §0.1: the reset is translation-only, with the heading kept.
- **Unchanged guards really are unchanged:**
  - `RoomLiveBoxGuardTests` pins only `RoomLiveBoxMath.swift`/`RoomLiveBoxOverlay.swift` and reads
    `RoomCaptureHost.swift` (`:16,89,99`);
  - `DetectorReleaseGuardTests` and `RoomLiveBoxParityGuardTests` pin no construction site.

## Slice verdicts (against rev 5)
| Slice | Verdict |
|---|---|
| N0 cap | ready, after Q2 |
| N1 | ready, with the always-fires join and the late rules |
| N2a | ready |
| N2b | ready |
| N3 | ready, with the B2 build-task change |
| N4 | ready, with the session-start strip |
| N5 | ready |
| J1 | ready, with H2, M3, L3 and Q3 |
| J2 | ready, with H3 |
| J3 | ready, with the post-scan sweep and cache drop |
| A1 | ready |

None was ready against rev 4.
