# M9-2: detector, manual marks and live boxes in home capture ("Ev tara")

Status: **rev 5** (2026-11-15). This revision is for implementation now. Rev 5 applies the independent architect review
of rev 4 (`M9-2-architect-review-rev4.md`: B1–B2, H1–H5 and M1–M10). Rev 4 replaced rev 3.1 (2026-11-10, commit
2e94d2f0). No code is changed by this document.

## Change list, rev 5
1. **B1, the raw-scan count cap.** `RoomScanStore` keeps 10 raw scans per owner and 30 per device, and each prune also
   sweeps crop sidecars. The new slice N0 raises the caps to 40/60 for the test round (owner Q2), and the raw-scan list
   labels home rooms (D9).
2. **B2, the join always fires.** `joinRoom` calls `then` exactly once, always async on main, also when there is no
   run, after a discard and at `tearDown`. The build background task is held until the join closure ends it (D3, §4.2,
   §4.3).
3. **H1, withdrawal during a session.**
   - Raw scans carry `homeCapture.sessionStartedAtMs`, and the native home strip cuts by session start.
   - `captureHome`'s `finally` runs the sweep after the scan.
   - J3 drops the uploader's cached room files after a strip.
   - The residual stays as a lawyer item: rooms of a running session keep detecting on the phone (D11, §6.4).
4. **H2:** home never passes the DEBUG `devMode` override (§6.1).
5. **H3:** one POST helper. It retries without detections only on `VALIDATION_FAILED` that is not a pause code, on the
   first POST and on every interior-wall retry (§6.3).
6. **H4:**
   - `endRoom` freezes the live room synchronously, so a late room still reseats its manual marks.
   - `lateMarksDropped` is dropped.
7. **H5:** `commitRoom` runs after `saveRoom`'s refusals (§4.3).
8. **MEDIUMs:**
   - M1: the detector stops in `endRoom` right after `snapshot`.
   - M2: a session model lease.
   - M3: the home T4 notice with `photos: false` and the 400 ms deferral.
   - M4: the pipeline guard imports the CON-12 list.
   - M5: the `liveToProcessed` expression.
   - M6: mark keys are decoded in the module.
   - M7: Q3, the home detector in non-dev builds.
   - M8: `stripDetections` under the store lock.
   - M9: the `document` cast.
   - M10: N2 is split into N2a and N2b.
9. **LOWs:**
   - the router note;
   - the `didStartRepeats` count;
   - the dev toggle read at mount;
   - JS anchors named by call;
   - the §15/§16 numbering.
10. **Owner Q1 answered (2026-11-15): (a).** Manual marks only where the detector runs, this round (§15).

**Owner decision 2026-11-15.**
- The on-device detector runs in the home scan in this test round. This is Phase 1 below.
- The M9-6 live boxes (detector boxes and manual marks drawn live) work there too. This is M9-6 S2
  (`M9-6-live-detector-boxes-spec.md` rev 2 §9), which was blocked on this spec.

**Basis.** Every file:line below was read on 2026-11-15 in worktree `renoda-m9-6`, branch
`feature/m9-6-live-boxes`, head 01773cf1 (main 320969b5 plus M9-6 S0/S1-core/S1-view/S3).
- **The JS line numbers are a snapshot.** The RoomPlan window has unmerged JS changes to the home flow that are not in
  this worktree: `capture/homeUploader.ts` (ledger resume, `buildLayoutBody`), `capture/homeCaptureStore.ts`,
  `capture/resumeIntents.ts` and `capture/homeCapture.api.ts`.
- **Implementation starts from the RoomPlan window's final head.** JS slices locate code by function name, not by the
  line numbers given here.

## Change list, rev 4
1. **Phase 1 is re-scoped for this round:**
   - per-room detector and live boxes in production `HomeCaptureHost`;
   - manual "Eşya ekle" marks;
   - visible DETECTOR objects in the room POST.
   - Phase 0 (the throwaway probe A/B) is dropped. The production-host OFF/ON pair (§12) is this round's evidence and
     its stop rule.
2. **A fresh pipeline per room** (tap, detector, live-room mailbox, overlay) replaces rev 3.1's `beginRoom()`, reopenable
   mailboxes and slot swap (§3 D1).
3. **The snapshot is joined before `saveRoom`**, with a 3 s cap, so the marks go into the same single room-file write.
   This drops rev 3.1's `detector: pending|committed|late` state, "final waits for commit", the compare-and-set and
   `updateMarks` (§3 D3).
4. **The B1 seam (`detectorSeam.ts`) is dropped.** `normalizeCapture` already turns detected marks into
   `source: 'DETECTOR'` suggestions (verified, §0.4). The uploader merges the room's marks into the scan in memory and
   accepts the suggestions (Q-O1 visible).
5. **No sidecar files in the session folder.**
   - The room file gets one new top-level field, `marks` (§5.1).
   - The full detector block goes to a `RoomScanStore` raw scan, as for a single room, under that store's own
     retention and its existing withdrawal strip (§3 D9).
6. **No API change and no new POST key** in Phase 1 (§0.5, §7).
7. **Out of Phase 1:** crops, colours, depth copies, `detectionSummary`, the ladder, and the wall-occlusion test.
   - Crops remain Phase 2, with its server security spec.
8. **Hard rules H1–H6** from the RoomPlan window are written in (§2).
9. **Corrections to rev 3.1's "what the code does":**
   - not every room end passes `.stopSession`;
   - the RoomCaptureSession delegate is set;
   - the Q-O6 `__DEV__` gate is superseded by runtime model download (§0).

## 0. What the code does today (verified)

### 0.1 Home host
- **One `ARSession` for the whole home**, injected into one `RoomCaptureView` (`HomeCaptureHost.swift:110,171`).
- **The capture view and RoomCaptureSession delegates are set** (`:183-184`).
  - Only the **ARSession** delegate is never set (header `:13-15`).
  - The host does **not** implement `captureSession(_:didUpdate:)`, so there is no live room.
- **No detector, frame tap, live overlay, mark UI or mark keys.**
  - The bridge passes only `ownerKey`, `sessionId` and `homeName` (`CapabilitiesModule.swift:297-313`).
  - The JS signature matches (`homeCapture.ts:97,177`).
- **Room loop:**
  1. `startRoom` calls `captureSession.run` on every room (`HomeCaptureHost.swift:470-489`, run at `:476`).
  2. `didStartWith` becomes `.didStart` (`:550-557`).
  3. "Odayı bitir" becomes `.finishRoom`, then `.stopSession` (`:491-495`; `HomeCaptureMath.swift:446-448`). The action
     calls `stop(pauseARSession: false)` (`HomeCaptureHost.swift:432-433`).
  4. `didEndWith` becomes `sessionEnded`, then a `RoomBuilder` build in a detached task (`:566-589`).
  5. `roomBuilt` calls `saveRoom` (`:595-634`). It writes `room-<i>.json` once, with `captureKey` created natively
     (`:617`) and `final: false`.
  6. "Sonraki oda" calls `finalizeLastRoom` (`:651-661`), which writes `final: true`.
- **Room ends that are NOT `.stopSession`** (rev 3.1 said all were):
  - `requestEnd(keepRoom: false)` while scanning goes straight to `end()` (`HomeCaptureMath.swift:485-486`). This is the
    path for background (`HomeCaptureHost.swift:393`) and tracking failure (`:421`).
  - `restartTimeout` (`HomeCaptureMath.swift:442-445`) and the stop watchdog (`:472-477`) also skip it, as do
    `performEnd` (`HomeCaptureHost.swift:745-763`) and `tearDown` (`:906-931`).
  - Only "Odayı bitir" and `requestEnd(keepRoom: true)` while scanning (thermal critical `:401`, "Evi bitir" `:505`)
    emit `.stopSession` (`HomeCaptureMath.swift:446-448,485-489`). **Those are the only rooms that are built.**
- **The generation token is `roomGeneration`.** It is bumped on every run; `startedGeneration` is set at `.didStart`
  (`HomeCaptureMath.swift:414-438`).
- **Every `run` resets the ARKit origin.** The P3 run-2 verdict was `sharedFrame: false`, with 18 of 23 rooms
  `sessionReset` (`P3-1c-exterior-probe.md:196-206`).
  - The reset is a translation: median 314 cm between rooms, max 1193 cm.
  - The heading is kept: yaw median 0.35°, max 4.21°.
  - Even translation-corrected, 4.21° at 5 m is about 0.37 m sideways, which is above the 0.3 m wall tolerance. So
    per-room state is necessary (D1; review §1 has a worked example).

### 0.2 Home store and files
- **Folder:** `Application Support/home-captures/<sha256(owner)>/<sessionId>/`. Excluded from backup,
  `completeUntilFirstUserAuthentication`, 14-day retention (`HomeCaptureStore.swift:4-9,111,138-146`).
- **One private atomic `write`** (`:184-191`). The guard asserts exactly one `.write(to:` in the store
  (`HomeCaptureReleaseGuardTests.py:83-85`).
- **File names:** `isHomeCaptureFileName` allows `room-<0..999>|layout|session|upload` only (`HomeCaptureStore.swift:37-39`).
- **Session id:** `homeCaptureSessionId` validates a canonical UUID and returns it lower-cased (`:30-34`). JS already
  lower-cases it (`homeCapture.ts:165-175`), so this is an identity in practice.
- **Room-file writes:**
  - `markRemoved` drops `scan` and keeps every other field (`HomeCaptureStore.swift:249-258`);
  - `updateRoom` merges fields (`:261-269`);
  - `markUploaded` rebuilds the file as a tombstone that holds only version, index, captureKey, uploaded, final, removed
    and the ids (`:274-285`). Any new field is therefore dropped at upload.
- **Purges:** `deleteAll` (consent purge, marks active sessions `purgeOnRelease`, `:346-371`) and `prune`
  (`:386-405`).

### 0.3 Single-room wiring to mirror (`RoomCaptureHost.swift`)
- **Detector install,** after the mode guard (`:117-135`):
  - `RoomDetector(mode:classes:room:modelVersion:keyLimits:)`;
  - `frameTap.register`;
  - `frameTap.captureDepth`;
  - `RoomCropRecorder`.
- **Overlay** in `viewDidLoad` (`:162-178`): `setLiveBoxesWanted(true)` before `start()`, then
  `overlay.setDetectorSource(detector.liveBoxMailbox)`.
- **Manual marks:**
  - `manualPoints()` is the single marks → `DetectorManualPoint` mapping (`:249`);
  - `updateMarkCount` offers the manual mailbox, `setManual` and the colour marks (`:250-259`);
  - picker, mark mode, crosshair, placement and undo (5 s) are at `:260-348`;
  - the limit is 40 (`:263,310`).
- **Done** (`:444-491`):
  1. freeze the session, stop the tap, read the overlay stats, stop the overlay;
  2. `finishSampling`;
  3. `whenIdle` then `latestRoom.close()`, live walls and openings;
  4. `takeDetectorSnapshot()`, with a 3 s timeout and `late` (`:510-550`).
- **Reseat:** `reseatMarks` = `matchRoomWalls` + `fitRoomWalls` + wall/floor/ceiling reseat (`:349-378`).
- **`completeScan`** (`:552-608`):
  - marks are filtered to finite ones;
  - `detectorSurfaceRoomLocal` gives the lane rows;
  - `detectorFinishBlock(…, liveToProcessed:)` and `detectorBoundedJSON` build the block;
  - `RoomScanStore.save`, then `cropRecorder?.commit`.
- **`didUpdate`** goes to `latestRoom.offer` (`:636-638`).
- **`tearDown`** (`:767-805`).
- **The objects mirrored here are terminal or append-only:**
  - every mailbox `close()` is terminal: `LiveRoomMailbox` (`SurfacePlacement.swift:225-234`), the live-box and manual
    mailboxes (`RoomLiveBoxMath.swift:49-75`), the surface-box mailbox (`RoomSurfaceLane.swift:406-412`);
  - `RoomFrameTap.register` is append-only before start (`RoomFrameTap.swift:82-85`);
  - `RoomDetector.stop()` releases the model lease and clears all state (`RoomDetector.swift:522-537`);
  - the M9-6 mailboxes are `let` and "never reassigned" (`:116-119`);
  - `overlay.setDetectorSource` resets its tracker (`RoomLiveBoxOverlay.swift:109-115`;
    `RoomLiveBoxGuardTests.py:119-122`).
- **Tap rate by thermal state:** 1 Hz at `fair`, 0 Hz at `serious` and `critical` (`CaptureUtilities.swift:151-157`).
- **The DEBUG multi-room probe** used one detector per session and restarted its tap per room
  (`MultiRoomProbeHost.swift:282-293,990-994,1829-1843`). Clusters were accumulated across rooms there, which was fine
  for numbers-only measurement but would be wrong for marks (§3 D1).

### 0.4 JS today
- **Single-room gate** (`capture.ts:56-74`): the detector runs only with `consentCurrent(me, 'OBJECT_PHOTOS')`.
  - That check implies flagged (`ROOM_DETECTOR` + `captureEnabled`) and a current DETECTOR consent (the chain,
    `detectorConsent.ts:27-29,46-52`).
  - It also needs readiness `!== 'off'`.
  - The DEBUG switch cannot bypass it for a flagged account.
  - `scanStarted()` and `scanEnded()` bracket the native call (`capture.ts:75`).
  - The T4 notice runs before a detector scan (`capture.tsx:137-145`).
- **Home start** (`capture.tsx:214-246`):
  - `newSessionId()` at `:222`;
  - the one per-session consent write `useHomeCaptureStore.setState({consent: {[sessionId]: …}})` at `:223-225`;
  - `startHomeCapture({ownerKey, sessionId, homeName})` at `:231`;
  - `CANCELLED` at `:239`;
  - no T4 notice, no `scanStarted()`.
- **Detected marks are no longer a B1 hazard** (rev 3.1 §4.5 is obsolete):
  - `normalizeCapture` reads `scan.marks` of a v2 scan (`normalizeCapture.ts:487`);
  - a detected `openings.glass_door` is dropped (`:495`);
  - a detected floor or ceiling box more than `DETECTED_OUTSIDE_MAX` (0.5 m, `:63`) outside the polygon is dropped
    (`:567-572`);
  - a detected mark becomes `source: 'DETECTOR'` with meta `suggested: true` and `sourceId det:<clusterId>`
    (`:577-587`);
  - manual marks become MANUAL, and glass doors become DOOR openings (`:503-537,589-591`);
  - suggestions never become structures (`structures.ts:121-124`);
  - `buildCapturePayload` drops every suggested object (`flow.ts:120-121`);
  - `acceptSuggestions` clears `suggested` (`store.ts:181-200`).
- **Home uploader** (this worktree):
  - `normalizeCapture` + `buildCapturePayload({level: null, saveColors: false})` (`homeUploader.ts:727-731`);
  - POST, then the interior-wall retries (`:783-808`);
  - ledger `saved`, then `save()` (`:839-851`);
  - `markHomeCaptureUploaded` + `forgetRoomFile` (`:852-853`; `forgetRoomFile` `:382-384`);
  - the folder is deleted once reviewed, every room is terminal and the final layout is acknowledged (`:870-873`);
  - the per-session consent is read at `:558-561`.
- **The withdrawal purge skips pending home scans** (`detectorConsentPurge.ts:12-16`). Its parts:
  `purgeLocalForWithdrawal` (`:27-33`), `sweepDetectorData` (`:82-110`), `stripRoomScansDetector`
  (`rawScans.ts:110`).

### 0.5 API today
- **The home body is the room body.** `CaptureHomeRoomDto extends CaptureRoomDto` (`home-capture.dto.ts:32`).
  `capturedObjects[].source: 'DETECTOR'` and `detectionSummary` are existing keys (`room.dto.ts:559,588,655`).
- **Home rooms already take the single-room paths** (`home-capture.service.ts:60-84`):
  - `decideSummaryGate` (`:67`);
  - `createCaptureInTx` with the DETECTOR tripwire, which strips detector boxes without a DETECTOR consent and returns
    no 400 (`rooms.service.ts:313-321`);
  - `enqueueMatch` (`home-capture.service.ts:80-82`).
- **A replay by `captureKey` ignores the body** (`:62-63,86-113`).
- **Unknown keys answer 400** (`main.ts:34`, `forbidNonWhitelisted`).
- **Detector boxes stay on the server after a withdrawal** (owner and lawyer L7, commit b902b551), as for single rooms.

## 1. Scope and phases

| Phase | Content | Gate |
|---|---|---|
| **1 (this round)** | Per-room detector, live boxes (M9-6 S2) and manual marks in production `HomeCaptureHost`. Visible DETECTOR objects in each room POST. The per-room raw scan (full detector block) on the phone. The withdrawal strip for pending home rooms | A1–A8 (§10.6) and the §12 OFF/ON pair |
| 1b (after the round) | Wall-occlusion test for live boxes (M9-6 §9); manual marks for unflagged accounts if Q1 says so; `beginRoom` model reuse if §12 shows model load per room > 1.5 s p95; single-room/home mark-flow consolidation (§11 C1) | own review |
| 2 (later) | MATCH/GEN crops per home room behind `HOME_OBJECT_CROPS`. **Requires the Phase 2 server security spec first** (rev 3.1 §5.1, kept) | own spec |
| 3 (later) | Home review: per-room detections list, the "Masa/raf üstü" card, then `detectionSummary` from home | own spec |

**Out of Phase 1:**
- crops (no `RoomCropRecorder` in home);
- colours (`saveColors: false` stays);
- depth copies (`captureDepth` is never set in home);
- `detectionSummary` from home: no card shows the lane rows (`flow.ts:83-87`; `store.ts:43`);
- the degradation ladder;
- the level candidate (`level: null` stays);
- resuming a session;
- C4 enabling;
- sampling between rooms;
- customers and unflagged accounts.

## 2. Hard rules (from the RoomPlan window; every slice is reviewed against them)

- **H1 Session id.**
  - The home session id is created in JS (`newSessionId()`, `capture.tsx:222`) before `startHomeCapture`, and is
    lower-cased everywhere.
  - Native code never creates or re-cases it. The pipeline uses the host's `sessionId` as given. Raw-scan links copy it
    verbatim.
  - `homeCaptureSessionId`'s existing validation stays as it is.
- **H2 Start order.**
  - Between `rememberResumeIntent` and `startHomeCapture` there are no awaits and no early returns.
  - Every detector option (readiness, consent, classes, key limits, mark keys) is computed synchronously **before**
    `rememberResumeIntent`.
  - `scanStarted()` is synchronous and may sit between them.
  - `CANCELLED` keeps calling `forgetResumeIntent`.
- **H3 No geometry change.**
  - `layout.json` poses and `datumY` semantics do not change.
  - The room file's `scan` (its geometry) does not change.
  - Detector and mark data are a **new** top-level room-file field (`marks`, §5.1) and a **new** raw-scan file (§5.2).
    Neither is ever written into `layout.json` or `scan`.
  - The uploader merges marks into a **copy** of the scan in memory.
- **H4 Upload retention.**
  - The uploader drops the room's scan file after upload (`markHomeCaptureUploaded` writes the tombstone,
    `forgetRoomFile` drops the cache).
  - The session folder is deleted once reviewed and the final layout is acknowledged.
  - Detector data needed later is therefore **uploaded with the room** (DETECTOR objects) or **kept under its own
    retention** (the raw scan in `RoomScanStore`, 14 days, `RoomScanStore.swift:12`).
  - The `marks` field dies with the tombstone, by design.
- **H5 Upload order and body keys.**
  - The order POST room → ledger → mark is load-tested and does not change.
  - Phase 1 adds **no new key** to the POST body; DETECTOR objects are existing `capturedObjects`.
  - Any later new key (for example `detectionSummary` from home in Phase 3, or a crop field) is sent only behind a
    capability flag, because the API answers 400 on unknown keys.
  - The ledger detections note is written in the existing `saved` or `failed` write; no extra ledger write is added
    before the POST.
- **H6 Consent write.**
  - Capture consent stays in `useHomeCaptureStore().consent[sessionId]`, written once before the scan
    (`capture.tsx:223-225`). No second consent write is added.
  - Detector consents are account consents read from `/me` (§8).

## 3. Design decisions, with reasons

- **D1 Lifecycle: a fresh pipeline per room** (new `LiveRoomMailbox`, `RoomFrameTap`, `RoomDetector`,
  `RoomLiveBoxOverlay` and mark state), created at the room's `.didStart` and released at its commit or discard.
  - **Why not one session detector with clusters partitioned at room end?**
    - Each `run` resets the ARKit origin (§0.1). A session-wide cluster list would mix frames, and partitioning by
      polygon would assign clusters in the wrong frame.
    - The premise that world coordinates are session-wide does not hold on the measured device.
    - Per-room state is correct whether or not the frame is shared; partitioning is correct only if it is.
  - **Why not rev 3.1's `beginRoom()` plus reopenable mailboxes?**
    - Every mailbox close is terminal, `register` is append-only, and the M9-6 mailboxes are `let` by design (§0.3).
    - Reopening would change reviewed M9-6 invariants and the single-room path.
    - A fresh object per room is exactly the single-room code path, run N times.
  - **Cost:** one model load per room (`DetectorModelLease` acquire and release, `RoomDetector.swift:159-195`). The
    first ~0.3–1 s of each room is not sampled.
    - `stats.modelLoadMs` is recorded in every room's block.
    - Model reuse is a Phase 1b item if the p95 exceeds 1.5 s (§12).
- **D2 Cluster ownership and doorways.**
  - A cluster belongs to the room whose tap sampled it. Nothing carries over.
  - At commit, the existing rules decide what that room keeps:
    - the native plan's reasons;
    - JS `normalizeCapture` drops wall marks more than 0.3 m from a wall (`normalizeCapture.ts:502`) and floor or ceiling
      boxes more than 0.5 m outside the polygon (`:567-572`).
  - **An object seen through a doorway** has its ray placed against the current room's live walls and planes only
    (`RoomDetector.swift:299-307`). It either lands outside the polygon (and is dropped) or on the current room's wall
    plane near the door (and is kept as a wall item if it is within 0.3 m of that wall).
    - That second case is accepted and counted in the round: the A1 false-positive count per room.
  - The live overlay already hides floor and ceiling boxes outside the room (M9-6 §4.2).
  - An object missed in its own room is added there with "Eşya ekle" or later in the editor.
  - No cross-room deduplication.
- **D3 Snapshot timing.**
  - At `.stopSession`, before `stop(pauseARSession: false)`, the pipeline does this, synchronously on the main actor:
    1. stops the tap and the overlay;
    2. freezes the manual marks;
    3. closes the live-room mailbox and keeps the frozen live room's walls, openings and objects on the run (rev 5, H4;
       `close()` is lock-protected, so a tap sample in flight just peeks nil).
  - Then, after `tap.whenIdle`, it calls `detector.snapshot(…)` with the frozen inputs (as `RoomCaptureHost.swift:514-516`)
    and **at once `detector.stop()`** (rev 5, M1).
    - The detector queue is serial, so the snapshot reads the full state before `stop()`'s clearing block runs
      (`RoomDetector.swift:49,427,529-536`).
    - The model is therefore freed during the build, and two models never coexist.
  - The stop of the capture session itself is **not** delayed.
  - `roomBuilt(.success)` joins the snapshot before `saveRoom`, with a deadline of **3 s after `endRoom`**:
    - the build usually outlasts the snapshot, so the join normally returns at once;
    - if the deadline passes, the room is saved with its manual marks (reseated with the frozen walls) and
      `state: "late"`, and its raw scan has `detector: {status: "SNAPSHOT_LATE", late: true}`;
    - a later snapshot result is dropped. It is not counted anywhere persistent, because the raw scan has already been
      saved.
  - **The join always fires (rev 5, B2).** `joinRoom` calls `then` exactly once, always with `DispatchQueue.main.async`:
    - at once when no run exists for the generation (for example `.didStart` arrived while `.stopping`), or the run
      was discarded;
    - on snapshot arrival;
    - at the deadline;
    - from `discardRoom` and `tearDown` while a join is pending.
    The host closure's `guard machine.phase == .building` makes the last case save nothing. `.building` has no
    watchdog (`HomeCaptureMath.swift:478-481`), so a join that never fired would freeze the home.
  - **Background task (rev 5, B2).**
    - The detached build today ends its task right after `roomBuilt` returns (`HomeCaptureHost.swift:584-587`), and
      `roomBuilt` clears `buildTask` (`:597`).
    - With a pipeline, `roomBuilt` takes the task, `buildTask` stays set, and the join closure calls `task.end()` and
      `buildTask = nil` after `saveRoom`, also when the guard returns.
    - `tearDown` still ends it (`:928`).
    - This way a locked or backgrounded phone still saves the room.
  - The machine stays in `.building` during the join, so "Sonraki oda" waits at most about 3 s more (only when the
    build finished first). Nothing else waits.
  - Result: the marks go into the **single** `writeRoom` of `saveRoom`, and `final` needs no new rule.
- **D4 Manual marks: in scope.**
  - The owner asked for manual marks drawn live in home. Home has no mark UI today (§0.1).
  - A new M9 file `RoomMarkFlow.swift` provides the "Eşya ekle" picker, mark mode, crosshair, "Ortala" and "Geri al".
    The host places its three buttons in its bottom stack.
  - **This round: only when the detector runs** (flagged test accounts). Unflagged home scans stay byte-identical for
    P3. Q1 answered (a) on 2026-11-15 (§15).
  - `RoomCaptureHost` is **not** refactored in this round. The ~90 lines of mark UI glue are written anew against the
    same shared placement functions (`placementRay`, `CapturedRoomSurfacePlacer`, `placementAllows`), so the reviewed
    single-room path keeps zero risk. Consolidation is C1 (§11).
- **D5 Crops: out of Phase 1.**
  - Home never constructs `RoomCropRecorder`. The guard `test_recorder_is_only_constructed_by_the_single_room_host`
    (`RoomCropGuardTests.py:39-43`) stays green.
  - Reason: crops commit against a `RoomScanStore` scan id and need pairing after the POST and the Phase 2 server
    security spec.
  - OBJECT_PHOTOS is still required to run the detector, because the gate is identical to single-room (D8).
- **D6 Live overlay across rooms.**
  - One overlay per room, created at `.didStart` and pinned to `captureView`, so the tracker and the statistics are
    per room by construction. It is stopped at `endRoom`, after its `statsJSON` has been read into that room's block
    as `liveDisplay`.
  - Nothing is drawn between rooms or in the merged preview.
  - Rotation goes through `viewWillTransition`, which forwards `setTransitioning`, as at `RoomCaptureHost.swift:232-237`.
- **D7 Thermal.**
  - No new ladder. The tap already runs at 1 Hz at `fair` and 0 Hz at `serious` (`CaptureUtilities.swift:151-157`).
  - The overlay slows at `serious` and pauses at `critical`.
  - Thermal critical ends the home and keeps the room (`HomeCaptureHost.swift:400-401`).
  - Phase 1 removes the two biggest extra costs: no crops/GEN encoding and no depth copies.
  - The round's §12 pair is the measurement.
  - **The OFF arm and the routine off switch** are a dev-client-only home toggle ("Ev taramasında dedektör", J1). It
    makes `homeStartOptions` omit every detector and mark key and touches no data.
  - Withdrawing a consent or removing the flag are **not** routine switches:
    - a DETECTOR withdrawal strips the detector block from every earlier raw scan, single-room evidence included
      (`detectorConsentPurge.ts:27-33,82-110`);
    - a missing OBJECT_PHOTOS or flag clears the model and deletes not-yet-uploaded single-room crops
      (`deleteObjectCrops`, the `!photosOk` branch).
  - A DEBUG `detector: 'off'` does not help either: `capture.ts:62-63` falls back to `'ane'` for a consented, ready
    account.
  - **Home ignores the single-room DEBUG detector switch entirely (rev 5, H2).** That switch would give an unflagged dev
    account a mode without consent (`capture.ts:62`).
  - Flag removal stays the **emergency** kill switch only, with those side effects: model cleared, crops deleted, model
    re-download needed.
- **D8 Consent and flag gating identical to single-room.**
  - The detector runs only when the shared options builder (§6.1) returns a mode:
    - flagged (`ROOM_DETECTOR` + `captureEnabled`);
    - DETECTOR **and** OBJECT_PHOTOS current at the required text versions;
    - readiness `!== 'off'`;
    - the T4 notice accepted.
  - Model, version, classes and key limits come from the same builder.
- **D9 Where the per-room detector data lives.**
  - **Room file field `marks`** (JS-readable, §5.1): the marks the uploader needs. It contains keys, positions in the
    built room's frame, sizes, view directions, cluster ids and tiers. **No camera poses.** It goes with the upload
    tombstone (H4).
  - **One raw scan per home room in `RoomScanStore`** (§5.2): the scan, the marks, the lane rows and the full detector
    block, with poses ≤ 1 500 rows. This is the same D2 data class as a single-room raw scan
    (`M9-3-detector-consent-and-release.md:74`). It comes with:
    - 14-day retention;
    - the existing DETECTOR withdrawal strip (`stripRoomScansDetector`), plus the session-start strip (D11);
    - CAPTURE purge;
    - the delete UI;
    - sharing only in `__DEV__` builds (`settings/raw-scans.tsx:61,119`).
  - **The count cap (rev 5, B1).**
    - Retention is also a count: the newest 10 per owner and 30 per device (`RoomScanStore.swift:57-73`), applied on
      every `save` (`:135`).
    - Each prune also sweeps the crop sidecars of evicted scan ids (`:322-330`).
    - At 10 per owner, one 10-room home would evict the A1 single-room references, the pending single-room crops and its
      own first rooms.
    - **N0 raises the caps to 40 per owner and 60 per device** (owner Q2, §15; the DETECTOR text promises only "en
      fazla 14 gün").
    - The "Ham taramalar" list labels a home room "Ev taraması · oda {n}" from `homeCapture.index`.
    - Stats-only home blocks (no poses) remain the privacy fallback if Q2 says no. In that case the cap stays at 10, and
      the round runs at most 8 rooms per run, with no pending single-room review.
  - This keeps poses out of the session folder, so the folder rule and H4 are unchanged. It gives the round its
    evidence without a new export, and needs no new guard exception.
  - **Trade-off:** `RoomScanStore` writes with `.completeFileProtection` (`RoomScanStore.swift:134`). A room built
    while the phone is locked loses its raw scan; its `marks` still go into the room file.
  - **Reversible:** stats-only blocks need only a commit change.
- **D10 Server and matcher.**
  - No API change. DETECTOR objects are posted **visible** (Q-O1, 2026-11-10) and stored like single-room ones, behind
    the tripwire.
  - The matcher is already enqueued for home rooms (`home-capture.service.ts:80-82`). Its SIZE pass reads these objects.
  - `detection_summary` stays empty for home rooms until Phase 3.
- **D11 Withdrawal and purge.**
  - **DETECTOR withdrawal** (in-app or swept from `/me`) additionally calls a new native
    `stripHomeCaptureDetector(owner, beforeEpochMs)`. It removes the detected items, `surfaceSuggestions` and
    `rawScanId` from the `marks` field of every room file in sessions started before the cutoff. Manual marks stay, as in
    the single-room strip (`RoomScanStore.swift:171-176`).
  - The home raw scans are covered by the existing raw-scan strip (by file epoch) **and** by the same native call,
    which also strips every owner raw scan whose `homeCapture.sessionStartedAtMs` is before the cutoff (rev 5, H1).
    - Without the session-start strip, a home session reads the consent once at its start, so rooms committed more
      than 5 minutes after a withdrawal made elsewhere would escape the epoch cutoff (`detectorConsentPurge.ts:63-66`).
  - **Accepted residual (lawyer item L-a):** until the running scan ends, its later rooms keep detecting on the phone.
    The sweep runs at the scan's end (§6.4), and the upload drops detections (below).
  - **The uploader re-checks `consentCurrent(me, 'DETECTOR')` at POST time** and drops detected items if it is not
    current. The server tripwire is the last line.
  - **CAPTURE withdrawal:** `deleteAllHomeCaptures` and the raw-scan purge, unchanged.
  - **"Son odayı sil":** `markRemoved` also drops `marks`, and the pipeline deletes that room's raw scan.
  - **Room delete on the server:** as single-room. Boxes stay after a withdrawal (L7).

## 4. Native design

### 4.1 Files
| File | New/changed | Content |
|---|---|---|
| `RoomScanStore.swift` | changed (N0) | caps 40 per owner / 60 per device; `stripHomeSessions(_ ownerKey:, beforeEpochMs:)` strips the detector block of raw scans with `homeCapture.sessionStartedAtMs < cutoff` (through `stripDetectorFile`) |
| `RoomCapturePipeline.swift` | new (M9; not `Home*`) | `protocol HomeRoomPipeline`, `func homeRoomPipeline(options:labels:markKeys:ownerKey:sessionId:) -> HomeRoomPipeline?`, the session coordinator, the per-room run, `struct HomeRoomRunState` (pure) |
| `RoomCapturePipelineMath.swift` | new (pure; Foundation and simd only, host-compilable) | `HomeRoomRunState` transitions, the join deadline, `homeRoomMarksField(...)`, `roomDetectorStartOptions(_:)` parsing, `roomReseatMarkPositions(...)` over `PlacementRoom`/`RoomWallSnapshot` values |
| `RoomMarkFlow.swift` | new (M9, UIKit) | the home mark UI (D4) |
| `HomeCaptureHost.swift` | changed | hooks (§4.3), `didUpdate`, `viewWillTransition`/`viewDidLayoutSubviews`, three button slots, header comment |
| `HomeCaptureStore.swift` | changed | `markRemoved` drops `marks`; `stripDetections(owner, beforeEpochMs:)` |
| `CapabilitiesModule.swift` | changed | `startHomeCapture` parses the detector and mark options and passes them through the presenter; `stripHomeCaptureDetector` bridge function |
| `RoomCaptureHost.swift` | **unchanged** in Phase 1 | — |

### 4.2 The protocol (the only M9 surface `Home*` files see)
```swift
/// Declared in RoomCapturePipeline.swift. Lock-protected, @unchecked Sendable (the LiveRoomMailbox pattern,
/// RoomCaptureHost.swift:21): the only object the host's nonisolated didUpdate touches.
final class HomeRoomLiveRouter: @unchecked Sendable {
  func offer(_ room: CapturedRoom)   // to the open run's LiveRoomMailbox; dropped when no run is open
}

@MainActor protocol HomeRoomPipeline: AnyObject {
  /// Created by the factory with the pipeline; the host stores it as `private nonisolated let liveRouter`.
  var liveRouter: HomeRoomLiveRouter { get }
  /// The room's three mark buttons (add, centre, undo); the host places them, the flow owns their state.
  var markControls: [UIView] { get }
  /// At `.didStart` while the machine is `.scanning`; idempotent for the same generation.
  func roomStarted(generation: Int, session: ARSession, captureView: UIView, in view: UIView)
  /// At `.stopSession`, before `stop(pauseARSession: false)`: tap and overlay stop, marks freeze, snapshot starts.
  func endRoom(generation: Int)
  /// In `roomBuilt(.success)`: calls `then` EXACTLY ONCE, always via DispatchQueue.main.async: at once without a run
  /// (or after a discard), on snapshot arrival, at 3 s after `endRoom`, or from discardRoom/tearDown while pending.
  func joinRoom(generation: Int, then: @escaping @MainActor () -> Void)
  /// In `saveRoom`, synchronously: reseat, raw-scan save, and the room file's `marks` field (§5.1).
  /// nil when no run exists for this generation (e.g. `.didStart` arrived while `.stopping`): the host writes no `marks`.
  func commitRoom(generation: Int, index: Int, built: CapturedRoom, scan: [String: Any], captureKey: String) -> [String: Any]?
  /// The room file write failed after commit: delete that room's raw scan.
  func commitFailed(index: Int)
  /// Lost or abandoned room (roomLost, built failure, stopWatchdog, performEnd while scanning, interrupt).
  func discardRoom(generation: Int)
  /// "Son odayı sil": delete that room's raw scan.
  func roomRemoved(index: Int)
  func transition(_ active: Bool)
  func layoutChanged(_ orientation: UIInterfaceOrientation)
  func tearDown()
}
```
- `homeRoomPipeline(...)` returns `nil` unless the options carry a detector mode (D8, §6.1). With `nil`, the host behaves
  exactly as today: no button, no `didUpdate` work, nothing in the room file.
- **Generation guard.** Each call carries the machine's `roomGeneration` and is ignored when it is older than the
  current run's. `roomStarted` for a generation that already has a run does nothing (the restart path can report
  `didStartWith` twice). This logic is the pure `HomeRoomRunState` (host-tested).
- **`liveRouter.offer`** forwards to the current run's `LiveRoomMailbox` under the router's lock. It drops the update
  when no run is open (between rooms, after `endRoom`). The run opens and closes the router slot on the main actor.
- **The `@MainActor` protocol existential is never stored `nonisolated`.** The host keeps `private var pipeline` on the
  main actor and `private nonisolated let liveRouter` separately. This avoids a Sendable error under the module's
  concurrency settings, which were not verified (§16).

### 4.3 Host hooks (`HomeCaptureHost.swift`)
| Event (current code) | Hook |
|---|---|
| init (`:162-173`) | `pipeline = homeRoomPipeline(...)` from the new presenter argument (`:1306,1338`); `liveRouter = pipeline?.liveRouter` as `nonisolated let` |
| `viewDidLoad` bottom stack (`:228`) | a fourth row `UIStackView(arrangedSubviews: pipeline?.markControls ?? [])`, hidden when empty |
| `.didStart` (`:550-557`) | after `perform(machine.handle(.didStart))`: `if machine.phase == .scanning { pipeline?.roomStarted(generation: machine.roomGeneration, ...) }` |
| new `captureSession(_:didUpdate:)` (nonisolated) | `liveRouter?.offer(room)` |
| `.stopSession` (`:432-433`) | `pipeline?.endRoom(generation: machine.roomGeneration)` **first**, then the existing stop |
| `roomBuilt(.success)` (`:601-603`) | `roomBuilt(_:duration:task:)` gets the build task. With a pipeline: `pipeline.joinRoom(generation:) { defer { task.end(); buildTask = nil }; guard machine.phase == .building else { return }; saveRoom…; perform(.built) }`, and `buildTask` stays set until then. The re-check is required because an `interrupt` or `tearDown` can land inside the ≤ 3 s window. The detached build closure (`:584-587`) no longer ends the task itself when a pipeline exists. Without a pipeline, unchanged |
| `saveRoom` (`:608-634`) | `if let marks = pipeline?.commitRoom(...) { file["marks"] = marks }` (nil adds nothing), placed **after** the `TOO_MANY_ROOMS` and `isValidJSONObject(scan)` refusals (`:610-612`) and before the one `writeRoom` (rev 5, H5). On a write failure: `pipeline?.commitFailed(index:)` |
| `.roomLost` (`:454-455`), `roomBuilt(.failure)`, `performEnd` (`:745`), `interrupt` (`:887`) | `pipeline?.discardRoom(generation: machine.roomGeneration)` |
| `removeLastRoom` success (`:540-542`) | `pipeline?.roomRemoved(index: index)` |
| new `viewWillTransition`, `viewDidLayoutSubviews` | `pipeline?.transition(_)` / `pipeline?.layoutChanged(_)` |
| `tearDown` (`:906-931`) | `pipeline?.tearDown()` before `captureView.captureSession.stop()` |

- The header (`:8-17`) is rewritten. It names:
  - the pipeline;
  - the flags and consents;
  - the test-account exception;
  - that the room file gains `marks` (no poses);
  - that the raw scans (with poses) live in `RoomScanStore`.
  The "ARSession delegate is never set" sentence stays true.
- **`CapturedRoomData` still feeds only `RoomBuilder`.** The pipeline gets the built `CapturedRoom`. The guard
  `test_captured_room_data_only_feeds_room_builder` stays.

### 4.4 Per-room run (`RoomCapturePipeline.swift`)
- **Session model lease (rev 5, M2).**
  - At the first `roomStarted`, the coordinator calls `DetectorModelLease.acquire(in:version:)` with the pinned
    version. It releases the lease at `tearDown`.
  - Why: each detector holds a lease only for its own room (`RoomDetector.swift:175`). Between rooms a model sync could
    otherwise remove the pinned folder (`DetectorModelStore.swift:413,425,433`).
  - Not covered: `DetectorModelStore.clear()` (the kill switch and sign-out, `:389-392`) ignores leases. The accepted
    result is `MODEL_MISSING` per later room, i.e. `marks.state: "failed"`.
- **`roomStarted`:**
  - A second call for the same generation increments `didStartRepeats` (written to the block's `home` member) and
    changes nothing else. Double starts are unverified for home.
  1. Create `LiveRoomMailbox`, `RoomFrameTap` and `RoomDetector(mode:classes:room:modelVersion:keyLimits:)` with the
     parsed options (`c4Enabled` default false).
  2. `tap.register(detector)`. No `captureDepth` and no crop recorder (D5, D7).
  3. Create the `RoomLiveBoxOverlay(session:orientation:)`, inserted above `captureView` and pinned to it.
  4. `detector.setLiveBoxesWanted(true)`, then `overlay.setDetectorSource(detector.liveBoxMailbox)`. Both happen before
     `detector.start()`, as at `RoomCaptureHost.swift:170-173`.
  5. `detector.setOrientation`, `detector.start()`, `tap.start(session:) { run is open }`, `overlay.start()`.
  6. Enable the mark flow for this run (marks empty).
- **Marks:**
  - Each change feeds `detector.manualMailbox.offer(points)` and `overlay.setManual(boxes)` through **one**
    marks → points mapping, as `RoomCaptureHost.swift:249-256` does.
  - The 40-mark limit, the 5 s undo and the anchor checks follow single-room.
- **`endRoom`:**
  1. Disable the mark flow and clear mark mode.
  2. Close the router slot.
  3. `tap.stop()`.
  4. Read `overlay.statsJSON`, then `overlay.stop()`.
  5. `detector.finishSampling()`.
  6. Freeze the manual points.
  7. **Synchronously** run `mailbox.close()`. It gives the frozen live room; keep `placementWalls`,
     `placementOpenings` and `roomCropObjects` of it on the run (H4).
  8. Arm the 3 s deadline (D3).
  9. On `tap.whenIdle`, call `detector.snapshot(manual:liveWalls:liveOpenings:liveObjects:placementRoom:)` with the
     frozen values, then immediately `detector.stop()` (M1).
  10. The snapshot result is kept on the run: `json`, `eligible`, `surface`.
- **`commitRoom`** (main actor, synchronous; mirrors `completeScan`, `RoomCaptureHost.swift:552-601`, without colours or
  crops):
  1. `marks = manual + detectedMarks.prefix(max(0, detectorMarkLimit - manual.count))`, where `detectedMarks` comes
     from `detectorRoomMark(eligible, liveWalls:)` as at `:525`.
  2. Reseat against `built` with the `reseatMarks` algorithm (`:349-378`), as a pure function over
     `PlacementRoom(built)` and the frozen live walls.
  3. Keep finite marks only.
  4. Lane rows: `detectorSurfaceRoomLocal(surface, floors: scan["floors"])`.
  5. Block: `detectorFinishBlock(json, matches:, fit:, liveToProcessed:)`, plus `liveDisplay`, `late`, and
     `home: {index, generation, didStartRepeats}`; then `detectorBoundedJSON`.
     - `liveToProcessed` is
       `roomCropProcessedIds(live: roomCropObjects(frozen), processed: roomCropObjects(built), liveWalls:, processedWalls: placementWalls(built))`,
       as at `RoomCaptureHost.swift:569` (M5).
     - A missing snapshot gives `{status: "SNAPSHOT_LATE", late: true}`.
  6. Raw scan: `scan` + `marks` + `surfaceSuggestions` + `detector` +
     `homeCapture: {sessionId, sessionStartedAtMs, index, captureKey}`.
     If it is not valid JSON, `detector` is removed first (as at `:589`). Then `RoomScanStore.save(ownerKey, json:)`;
     a failure gives `rawScanId: null` and an NSLog without positions.
  7. Return `homeRoomMarksField(...)` (§5.1).
  8. Release the tap and mailbox. `detector.stop()` is idempotent and has already run in `endRoom`. The run closes.
- **`discardRoom`:**
  - stops the tap, the overlay and the detector, closes the router slot and clears the marks. No raw scan.
  - A pending join is fired (D3).
  - A snapshot that arrives later finds a closed run and is dropped.
  - With no open run (already committed), it is a no-op.
- **`tearDown`:**
  - discards the open run and fires a pending join;
  - releases the session lease;
  - forgets the raw-scan ids. The files stay under their own retention.
- **Router (LOW).** `offer` has no generation, because one `RoomCaptureSession` serves every room. It is safe because
  the slot opens only in `roomStarted` and closes in `endRoom` and `discardRoom`. Optionally, the run latches the first
  `CapturedRoom.identifier` and drops the others. Checked on the phone (§10.5).

### 4.5 Store and bridge changes
- **`HomeCaptureStore.markRemoved`** also removes `marks`.
- **New `HomeCaptureStore.stripDetections(_ ownerKey:, beforeEpochMs: Double?)`:**
  - Scope: every session of the owner (or those started before the cutoff, dated as in `deleteAll`, `:359-365`), and
    within it every `room-<i>.json` with a `marks` object. **Active sessions are skipped**; the sweep repeats after the
    scan.
  - It rewrites the field through the private `write`, under `HomeCaptureStore.lock` for the whole read-modify-write
    (M8): drops `items[]` with `origin == "detected"`, `surfaceSuggestions` and `rawScanId`, and sets
    `state: "stripped"`.
  - It skips files that are `uploaded` or `removed`. Tombstones have no `marks` anyway.
  - It throws `STORAGE_FAILED` when a file fails, and is idempotent.
  - **Active sessions are skipped.** The JS sweep runs again when the scan ends (§6.4).
- **The bridge `stripHomeCaptureDetector` also calls `RoomScanStore.stripHomeSessions(owner, beforeEpochMs)`** (N0/N4;
  H1). That call reads each owner raw scan's `homeCapture.sessionStartedAtMs`, strips the detector block of those
  before the cutoff, and skips files it cannot read (locked device) with `STORAGE_FAILED`, so the sweep retries.
- **`isHomeCaptureFileName` is unchanged.** No new file is added to the session folder.
- **`CapabilitiesModule.startHomeCapture`:**
  - Parses `detector`, `detectorClasses`, `detectorKeyLimits`, `detectorVersion` and `markKeys` with
    `roomDetectorStartOptions(options)`. That function keeps the same keys and the same rules as `:384-389`, including
    the `detectorVersionValid` and `.off` handling, and the same 64 kB `markKeys` cap as `:381-383`.
    - **It returns the size-checked `markKeys` string, not decoded keys (M6).** `RoomMarkKey` sits inside
      `#if canImport(RoomPlan)` (`SurfacePlacement.swift:219,274`), so the module decodes `[RoomMarkKey]` as at
      `:381-383`.
    - The function may stay in `CapabilitiesModule.swift`'s side if `detectorVersionValid`
      (`DetectorModelStore.swift:62`) does not compile in the host target. Its key matrix is then covered by a Python
      guard instead of a host test.
  - Passes them to `HomeCapturePresenter.start` and on to `HomeCaptureHost.init`.
  - Unknown or absent keys mean detector off. An old JS bundle therefore gets today's behaviour.
- **New bridge `AsyncFunction("stripHomeCaptureDetector") { (ownerKey: String, beforeEpochMs: Double?, promise) }`:**
  - registered outside `#if DEBUG`, through `homeCaptureFileWork`;
  - validated like `deleteAllHomeCaptures` (`:106-112`), without the host interrupt.

## 5. Data formats (additive, versioned)

### 5.1 Room file `room-<i>.json`: new optional top-level field `marks`
```json
"marks": {
  "version": 1,
  "state": "committed" | "late" | "failed" | "stripped",
  "detectorStatus": "MODEL_MISSING" | "LOAD_FAILED" | "MODEL_CONTRACT" | "CLASSES_INVALID" | null,
  "items": [ /* CaptureMark (types.ts:78-99), raw-scan v2 shape; manual (origin absent/"manual") first, then detected */ ],
  "surfaceSuggestions": [ /* detectorSurfaceRoomLocal rows; omitted when empty */ ],
  "rawScanId": "<epoch>-<UUID>" | null
}
```
- **State values:**
  - `committed`: the snapshot joined;
  - `late`: the deadline passed, manual items only;
  - `failed`: the model was refused or missing, manual items only, with `detectorStatus`;
  - `stripped`: after a DETECTOR withdrawal.
- **Bounds.** `items` ≤ 100 (40 manual + `detectorMarkLimit` 60, the detected share never above
  60 − manual). Every number is finite. The field is under 64 kB.
- **The field is absent** when there is no pipeline. It is written only in the `saveRoom` write and stripped only by
  `stripDetections`. `updateRoom` callers never pass it.
- **Positions are in the built room's ARKit frame**, the frame `scan` uses, as in a single-room raw scan. No camera pose,
  intrinsics or frame timing.

### 5.2 Raw scan per home room (`RoomScanStore`, `room-scans/<owner>/<epoch>-<UUID>.json`)
- It is the single-room raw-scan shape (v2 `scan` keys, `marks`, `surfaceSuggestions`, `detector`), plus
  `homeCapture: {sessionId, sessionStartedAtMs, index, captureKey}`. The `sessionId` is copied verbatim (H1).
  `sessionStartedAtMs` comes from the host's `sessionStartedAt` (`HomeCaptureHost.swift:104`).
- The `detector` block is the single-room block plus `home: {index, generation, didStartRepeats}` and `liveDisplay`.
- The settings "Ham taramalar" list shows it like any raw scan, labelled "Ev taraması · oda {index + 1}" (B1). It can be
  shared in `__DEV__` builds only and deleted everywhere (`settings/raw-scans.tsx:59-77`). The label needs the list
  bridge to return `homeCapture.index`, or the summary to carry it; N0 adds it to `RoomScanStore.list`'s entry.

### 5.3 Bridge `startHomeCapture` options (`[String: String]`)
- Existing: `ownerKey`, `sessionId`, `homeName`.
- New, each optional: `detector` (`"ane"`; DEBUG may pass another mode), `detectorClasses` (JSON), `detectorKeyLimits`
  (JSON), `detectorVersion`, `markKeys` (JSON, ≤ 64 kB).
- `labels` gains the single-room mark labels: `addItem`, `searchItems`, `markPrompt`, `markCentre`, `markAdded`,
  `markMiss`, `markSteady`, `markLimit`, `markAnchor`, `undo` and `surfaceWall|Floor|Ceiling|Surface`, from
  `capture.native.*` as in `capture.ts:50`.

### 5.4 Ledger room entry (`upload.json`, JS-owned): new optional field
`detections?: { included: number; reason?: 'NO_CONSENT' | 'API_400' | 'BUILD_ERROR' | 'LATE' | 'FAILED' }`.
- It is written in the existing `saved` or `failed` `save()`.
- It is a few bytes per room, well under the 256 kB cap.

## 6. JS design

### 6.1 One options builder (`capture/detectorStartOptions.ts`, new, pure)
- `detectorStartOptions(me, readiness, { devMode?, language }): { native: {...}; mode?: DetectorMode }` is moved
  verbatim from `capture.ts:56-72`: the consent chain, the DEBUG override rule, classes, key limits and version.
- `capture.ts` calls it, with the same result for every input (table test). The single-room `surfaceCrops` stays in
  `capture.ts`, because home never passes it.
- Home adds `markKeys` only when `mode` is set (D4).
- **Home calls it without `devMode` (rev 5, H2).** The single-room DEBUG override gives an unflagged dev account a mode
  without consent (`capture.ts:62`). In home, the mode comes only from flag, consents and readiness.
- **Q3 (§15):** if the owner says the home detector is dev-client-only this round, home also requires `__DEV__`.

### 6.2 Home start (`capture.tsx`, the RoomPlan window's final version)
1. **`requestHomeStart()`** (new; it replaces the direct `captureHome()` call of the intro's begin button,
   `capture.tsx:365`):
   - When the home options (§6.1, without `devMode`) have a mode, it shows the T4 `ScanNotice` first.
   - The notice gets a target (`'room' | 'home'`) and `photos={false}` for home, because home takes no crops and the
     photo line would be untrue (M3).
   - "Anladım" calls `captureHome()` after the same 400 ms deferral as single-room (`capture.tsx:422-427`), because a
     native view controller cannot be presented while an RN Modal dismisses.
   - **The dev-only home toggle** (J1) is read from AsyncStorage once at screen mount into state. `captureHome` reads
     that state synchronously (H2).
2. **`captureHome()`**, synchronous prefix:
   - entitlement check;
   - `ownerKey`;
   - `const sessionId = newSessionId()`;
   - the one consent write (H6);
   - `const options = homeStartOptions(...)` (detector, classes, limits, version, mark keys, labels).
   - **Then** `rememberResumeIntent(...)`, `scanStarted()` and `await startHomeCapture({ ownerKey, sessionId, homeName, ...options })`
     with nothing awaited and no return in between (H2).
   - `finally` calls `scanEnded()`. It then calls `void sweepDetectorData(queryClient.getQueryData(['me']), ownerKey)`
     (rev 5, H1): the sweep skipped every withdrawal strip while the scan ran, and nothing else re-triggers it.
   - `CANCELLED` calls `forgetResumeIntent` as today.
3. **`homeCapture.ts`:**
   - `startHomeCapture` takes the optional fields and merges the mark labels.
   - `stripHomeCaptureDetector(owner, before?)` is feature-detected. It is **not** added to `FUNCTIONS`
     (`homeCapture.ts:110`), so an older client keeps home capture; without it the strip is a no-op.
   - `HomeCaptureRoomFile` gains `marks?: HomeRoomMarks` (§5.1).

### 6.3 Uploader (`homeUploader.ts`, payload build of a pending final room)
1. **Read `file.marks`** through a validator (`version === 1`, an `items` array of at most 100). Anything else counts as
   absent.
2. **Detected items:**
   - `allowDetected = consentCurrent(me, 'DETECTOR')`, using `me` from the pass's existing `ensureMe()`.
   - Detected items are kept only when allowed; manual items are always kept.
   - `scanForUpload = items.length ? { ...file.scan, marks: items } : file.scan` is a copy (H3).
   - `excludeScanOpenings` and `describeScanOpenings` keep reading `file.scan` for E22c numbering. Manual glass doors
     reuse the "manual mark involved" path (`homeUploader.ts:768-771`).
3. **Accept every detected suggestion:**
   - After `normalizeCapture(scanForUpload)`, `acceptDetectedSuggestions(meta)` (new, pure, in `store.ts` beside
     `acceptSuggestions`) removes `suggested` from every DETECTOR entry. This is Q-O1 visible: tier `low` is visible
     too, and `tier`/`overlap` stay in meta.
   - Suggestions remain non-structures (`structures.ts:121-124`).
4. **Build:** `buildCapturePayload({input, meta, level: null, saveColors: false})`, unchanged. No `surfaceRows`, so no
   `detectionSummary` (H5).
5. **Fallbacks:**
   - **Build error:** an exception from the marks merge or the accept step makes the uploader rebuild from `file.scan`
     alone and record `BUILD_ERROR`. It never fails the room.
   - **POST fallback (rev 5, H3):** one helper `postWithDetectionFallback(body)` wraps **every** `postCaptureHomeRoom(`
     call: the first POST and each interior-wall retry (`homeUploader.ts:784,801`). It retries once with the body's
     DETECTOR objects removed and records `API_400`, only when all of these hold:
     - the error is an `ApiError` with `statusCode === 400`;
     - `error.code === 'VALIDATION_FAILED'` (`http-exception.filter.ts:51`);
     - `pauseFor(error) === null`, so the CAPTURE consent codes are never retried;
     - `!isInteriorWallRejection(error)`;
     - `count(body.capturedObjects, source === 'DETECTOR') > 0`.
     Any other error is rethrown unchanged into the existing paths.
     - This is safe because a 400 stores nothing, so the `captureKey` replay never sees the first body.
     - The detection-free body is what the interior-wall retries continue from.
6. **Ledger note:** `room.detections = { included, reason? }`, in the existing `saved` or `failed` write.
   - **`included` is counted from the response,** `result.room.document.capturedObjects` with `source === 'DETECTOR'`,
     never from the body. `document` is loosely typed; cast it as `postedSpace` does (`homeUploader.ts:388`), M9.
   - Why: a kill after an `API_400` retry stored the room without detections. The next pass rebuilds the body with
     them, and the replay returns the stripped room. Counting from the response keeps the note true for a create and a
     replay alike.
   - `reason` is the local reason of the pass that built the body.
7. **Order:** POST → ledger → `markHomeCaptureUploaded` → `forgetRoomFile` is unchanged (H5). The tombstone drops
   `marks` (H4).

### 6.4 Purge (`detectorConsentPurge.ts`)
- **`purgeLocalForWithdrawal('DETECTOR')`** adds `stripHomeCaptureDetector(owner, before)`.
- **`sweepDetectorData`, when `scansDue`,** adds `stripHomeCaptureDetector(owner, withdrawalCutoff(...))`.
- **The sweep is skipped while `isScanRunning()`** (`:83`), which is now true during a home scan (§6.2).
  - `purgeLocalForWithdrawal` has no such skip (`:27-33`). It is unreachable during a home scan anyway, because the
    native host is modal. Rev 4 claimed both were skipped; that was wrong.
  - The sweep re-runs at the home scan's end (§6.2, H1).
- **After a successful `stripHomeCaptureDetector`,** J3 drops the uploader's cached room files of the owner's sessions
  (`fileCache`, `homeUploader.ts:361-384`; a new exported `forgetHomeCaptureFiles(ownerKey)`). Otherwise, after a
  re-grant, the cache would post detections that were stripped on disk.
- **The header comment `:12-16` is rewritten:** pending home rooms are now stripped.

## 7. API
- **No change in Phase 1.** No DTO, migration or capability flag (§0.5).
- **New e2e tests only** (M9 e2e DB). A home POST with visible DETECTOR objects:
  - with a current DETECTOR consent: the objects are stored, `source` is DETECTOR, `visible: true`, and `enqueueMatch`
    is called;
  - without the consent: the tripwire strips them, the room is saved and the counter rises;
  - replay with another body returns the stored room unchanged;
  - a `detectionSummary`-free home body stores no `detection_summary`.

## 8. Privacy and consent

| Data | Where | Readable by | Retention | Removed by |
|---|---|---|---|---|
| Camera frames, depth | memory only (tap, one frame per tick); no depth copies in home | — | per frame | — |
| Live room, clusters, votes | memory only, per room | — | until commit or discard | `discardRoom`, `tearDown` |
| Detector block with camera poses (≤ 1 500), intrinsics, clusters, votes, live walls | raw scan per home room in `RoomScanStore` (§5.2) | native; JS lists, deletes, shares (test builds) | 14 days (`RoomScanStore.swift:12`) | DETECTOR withdrawal (`stripRoomScansDetector`); CAPTURE purge; raw-scan delete; "Son odayı sil"; prune |
| Room-file `marks` (keys, room-frame positions, sizes, view directions, cluster ids, tiers; no poses) | session folder, `room-<i>.json` | JS (uploader) | until upload (tombstone) or session delete; 14 days | DETECTOR withdrawal (`stripDetections`, detected items only); CAPTURE purge (`deleteAll`); "Son odayı sil" (`markRemoved`); prune |
| DETECTOR captured objects | server room document | owner, editor, matcher | room lifetime; **kept after a withdrawal (L7)** | room delete; account deletion (`purgeUser`) |
| Crops, GEN views, colours, `detectionSummary` from home | **not produced in Phase 1** | — | — | — |

**Gates:**
- **Run:** all of these:
  - flagged (`ROOM_DETECTOR` + `captureEnabled`);
  - DETECTOR and OBJECT_PHOTOS current (the chain);
  - readiness ≠ off;
  - the T4 notice accepted.
  Nothing else turns the home detector on. Removing the flag or the consent turns it off at the next scan.
- **Post:** DETECTOR current at upload time (client), then the server tripwire.
- **Manual marks:** only with the detector this round (D4; Q1 answered (a)).

**Consent text check** (`packages/legal/documents/detector/tr/v1.md`, read 2026-11-15):
- The DETECTOR text speaks of "tarama" in general: the phone recognises the items in the room, and camera positions
  stay on the phone (`:3-7`). It does not limit this to single-room scans.
- **But `:9` names sharing only for "tek oda taraması".** A home raw scan is shareable too, in test builds only
  (`settings/raw-scans.tsx:59`).
- **This round:** sharing is `__DEV__`-only **in code** (`settings/raw-scans.tsx:61,119`), which means the owner's dev
  clients. This is the same CON-12 test-account exception. So the `:9` gap cannot happen in a Release build.
- **The home detector itself is not dev-only in code (M7).** It runs for any flagged, consented account in a build
  where `homeCaptureFlagEnabled()` holds (`__DEV__ || EXPO_PUBLIC_HOME_CAPTURE === '1'`). Q3 (§15) decides whether
  this round gates it on `__DEV__`.
- **Before any Release or TestFlight tester gets the home detector,** the text gets a lawyer-reviewed amendment: home
  scans named, and the sharing line generalised. This goes on the M9-3 lawyer list.
- The OBJECT_PHOTOS and T4 texts were not re-read for home wording (§16).

This revision adds no new data class: the home raw scan is D2 (`M9-3-detector-consent-and-release.md:74`). The
KVKK/consent v4 gate before customers is unchanged.

## 9. Guards
- **`HomeCaptureReleaseGuardTests.py`:**
  - `HOME_FILES` becomes the glob `Home*.swift`. `FORBIDDEN` is unchanged, so the host still names no `ARFrame`,
    `capturedImage` or `CVPixelBuffer`.
  - `BRIDGE_FUNCTIONS` gains `stripHomeCaptureDetector`.
  - New tests:
    1. `Home*.swift` name only `HomeRoomPipeline`, `HomeRoomLiveRouter` and `homeRoomPipeline(` of the M9 pipeline. No `RoomDetector`,
       `RoomFrameTap`, `RoomLiveBox`, `RoomScanStore`, `RoomMark`, `LiveRoomMailbox` or `DetectorManualPoint` token.
    2. Every use is `pipeline?.` or `liveRouter?.`.
    3. In the `.stopSession` case, `pipeline?.endRoom(` comes before `stop(pauseARSession: false)`. The `joinRoom`
       closure starts with `guard machine.phase == .building`.
    4. `saveRoom` has exactly one `store.writeRoom(` and sets `file["marks"]` before it.
  - The store still has exactly one `.write(to:`.
  - Every new test gets a negative self-test, like `test_guard_detects_violations`.
- **New `RoomCapturePipelineGuardTests.py`** (over `RoomCapturePipeline*.swift` and `RoomMarkFlow.swift`):
  - they match no line of `HomeCaptureReleaseGuardTests.FORBIDDEN`, imported, not copied (M4);
  - they also name no `captureDepth|RoomCropRecorder|RoomCropStore`;
  - `RoomScanStore.save(` appears once, inside `commitRoom`;
  - the detector is constructed only in `roomStarted`, after the options guard;
  - `setLiveBoxesWanted(true)` comes before `start()`;
  - exactly one `DetectorManualPoint(` mapping;
  - `NSLog` lines carry no position format;
  - in `endRoom`, `.snapshot(` comes before `.stop()`, and `mailbox.close()` sits outside the `whenIdle` closure;
  - `DetectorModelLease.acquire` and `.release` each appear once, in the coordinator.
- **`HomeCaptureReleaseGuardTests.py` additions (rev 5):**
  - in `saveRoom`, `pipeline?.commitRoom(` comes after `isValidJSONObject(scan)` and before `store.writeRoom(`;
  - `task.end()` sits inside the `joinRoom` closure.
- **Unchanged and still green:**
  - `RoomCropGuardTests.py`: the recorder only in `RoomCaptureHost`; Home files free of crop, vote and depth tokens; the
    `sceneDepth` users list;
  - `RoomLiveBoxGuardTests.py`;
  - `RoomLiveBoxParityGuardTests.py`;
  - `DetectorReleaseGuardTests.py`.

## 10. Test plan

### 10.1 Host tests (`tests/run-host-tests.sh`, new target `homepipe`; and `HomeCaptureTests.swift`)
- **`HomeRoomRunState`:**
  - `roomStarted` is idempotent per generation;
  - a stale-generation `endRoom`, `discardRoom` or `commitRoom` is ignored;
  - the join fires exactly once in every case: arrival, the 3 s deadline, no run for the generation (at once), after
    a discard, and from a discard or `tearDown` while pending;
  - a late arrival after the deadline is dropped;
  - a late room's manual marks keep their frozen live walls (reseat input present);
  - `commitRoom` without a run for the generation returns nil;
  - the join callback after the machine has left `.building` (an interrupt in the window) saves nothing. The host's
    phase guard is asserted by the Python guard.
- **`homeRoomMarksField`:**
  - bounds (≤ 100 items, the detected share ≤ 60 − manual);
  - finite values;
  - manual items first;
  - `state` for committed, late and failed;
  - valid JSON under 64 kB;
  - no pose-like keys (`poses`, `camera`, `t`).
- **`roomReseatMarkPositions`:** equals `RoomCaptureHost.reseatMarks` on the existing reseat fixtures (wall, floor,
  ceiling, no fit).
- **`roomDetectorStartOptions`:** the same results as the single-room parsing for the key matrix (mode, invalid version,
  `.off`, oversized `markKeys`).
- **`HomeCaptureStore`:**
  - `markRemoved` drops `marks`;
  - `markUploaded`'s tombstone has no `marks`;
  - `stripDetections` keeps manual items, drops detected items, `surfaceSuggestions` and `rawScanId`, skips active
    sessions, respects the cutoff, is idempotent and never touches `scan` or `layout.json`;
  - `isHomeCaptureFileName` is unchanged.
- **`RoomScanStore` (N0):**
  - `pruningKeys` at 40 per owner and 60 per device;
  - `stripHomeSessions` strips by `sessionStartedAtMs` and leaves single-room scans and later sessions alone;
  - a 12-room home followed by a single-room scan keeps the single-room crop sidecar.
- **Regression:** the existing targets `detector`, `c4` (including `c4-golden`), `livebox`, `liveplan`, `crop`,
  `scanstore` and `planopt` pass unchanged.

### 10.2 Python guards
§9, each with negative self-tests.

### 10.3 Jest
- **`detectorStartOptions`:** a table of flagged/unflagged × consent chain × readiness × DEBUG override, identical to
  today's `startCapture` options.
- **Home start:**
  - option computation happens before `rememberResumeIntent`;
  - no await between it and `startHomeCapture` (a mocked order log);
  - the T4 notice shows for the home scan when the detector runs, and not otherwise;
  - `scanStarted`/`scanEnded` bracket the call, also on reject;
  - `CANCELLED` calls `forgetResumeIntent`;
  - an unflagged account sends no detector, mark or label keys, also with the DEBUG detector switch on (H2);
  - the home T4 notice has no photo line and starts the scan after the 400 ms deferral;
  - `sweepDetectorData` runs once after `scanEnded`, also on reject;
  - exactly one consent write per session.
- **Uploader:**
  - with `marks` and DETECTOR current, the body has visible DETECTOR objects after the RoomPlan objects, at most 150;
  - with DETECTOR not current, only manual objects (`NO_CONSENT`);
  - without `marks`, the body is byte-identical to today's;
  - no `detectionSummary` key ever;
  - a `VALIDATION_FAILED` 400 with detections retries once without them (`API_400`), on the first POST and on an
    interior-wall retry;
  - `CAPTURE_CONSENT_REQUIRED` and `CAPTURE_CONSENT_OUTDATED` are never retried (they pause);
  - an interior-wall rejection keeps the existing retries;
  - a `BUILD_ERROR` posts the room without detections;
  - `detections.included` is counted from the response, including a kill after `API_400`; the replay then reports 0;
  - the order POST → ledger → mark is unchanged;
  - the tombstone and folder deletion are unchanged;
  - detections never become openings or structures (fixture with a detected glass door and a detected column key).
- **Purge:**
  - DETECTOR withdrawal calls `stripHomeCaptureDetector`;
  - the sweep calls it once per withdrawal;
  - the sweep is skipped while a home scan runs and re-runs at its end;
  - a successful strip drops the uploader's cached room files;
  - an old client without the function does not throw.

### 10.4 API e2e
§7.

### 10.5 Phone only (owner's iPhone 17 Pro; single-device evidence)
- The detector and live boxes in each room:
  - boxes appear within about 2 s of the first plan;
  - the tracker resets at each room;
  - nothing is drawn between rooms or in the preview.
- "Eşya ekle" in home: place, undo, the limit, the live marker, its object in the editor.
- "Evi bitir" while scanning: the last room has its detections, so the join works on the end path.
- Lock the phone during a build: the room is saved and keeps its `marks`; the raw scan may be missing (D9).
- Background mid-room: the room is discarded, nothing is written.
- A restart after "Sonraki oda": `didStartWith` twice gives one run; no late `didUpdate` from the previous room draws a
  box in the new room.
- Model load per room (`modelLoadMs`) and the first-plan delay.
- The §12 OFF/ON pair.
- An unflagged run: no button, no `marks`, no raw scan.

### 10.6 Acceptance (Phase 1)
- **A1 Detections.** In the salon (against the S2 truth sheet) and two other rooms (against same-day single-room
  scans):
  - true positives within 2 of single-room, false positives no higher;
  - doorway false positives counted per room (D2).
- **A2 No RoomPlan regression:** in the §12 pair, rooms saved, RoomPlan errors, merge RMS and the restart gate are in
  the Go bands.
- **A3 Thermal:** the §12 rule. Never `critical` in ON.
- **A4 Unflagged:** no tap, no `marks`, no raw scan, no DETECTOR object (jest, guards, a device run).
- **A5 A detection never fails a room:** the `API_400` and `BUILD_ERROR` paths (jest); no room `failed` because of
  detections.
- **A6 Visible in the editor:** a home room's DETECTOR objects show in the editor and the matcher's SIZE pass runs for
  them (API log).
- **A7 Purge:**
  - a DETECTOR withdrawal strips detected marks from pending home rooms and the detector block from home raw scans;
  - "Son odayı sil" removes the room's `marks` and its raw scan;
  - CAPTURE withdrawal removes everything local.
- **A8 Live boxes:** M9-6 §8 alignment (`alignPt` p95) and tick cost in home within the single-room numbers ±20 %.

## 11. Slices (each sized for a Sonnet-level implementer; spec → architect → implement → review → commit)

| # | Slice | Files | Depends on | Size |
|---|---|---|---|---|
| **N0** | Raw-scan caps 40/60, `stripHomeSessions`, the home label field in `list`; `RoomScanStoreTests` (after Q2) | `RoomScanStore.swift`, tests, `settings/raw-scans.tsx` label | — | S |
| **N1** | Pure core: `HomeRoomRunState` (always-fires join, late rules, `didStartRepeats`), join deadline, `homeRoomMarksField`, `roomReseatMarkPositions`, `roomDetectorStartOptions` (string `markKeys`); host target `homepipe` | `RoomCapturePipelineMath.swift`, tests | — | S |
| **N2a** | Pipeline lifecycle: protocol, factory, coordinator with session lease, router, per-room run (tap, detector, mailbox, overlay), `endRoom` (synchronous freeze, snapshot, then `stop()`), the always-fires join, discard, `tearDown` | `RoomCapturePipeline.swift` | N1 | M |
| **N2b** | `commitRoom`: reseat, block (with the M5 mapping), raw scan with `homeCapture`, marks field, `commitFailed`, `roomRemoved`; the pipeline guard | `RoomCapturePipeline.swift`, `RoomCapturePipelineGuardTests.py` | N2a | M |
| **N3** | Host and bridge wiring: the §4.3 hooks (including the build task in the join and the `commitRoom` position), `didUpdate`, rotation, presenter and bridge options; header comment; `HomeCaptureReleaseGuardTests.py` changes | `HomeCaptureHost.swift`, `CapabilitiesModule.swift`, guard | N2b | M |
| **N4** | Store: `markRemoved` drops `marks`, `stripDetections` (under the lock), bridge `stripHomeCaptureDetector` (which also calls `stripHomeSessions`); `HomeCaptureTests.swift` | `HomeCaptureStore.swift`, `CapabilitiesModule.swift`, tests | N0 | S |
| **N5** | Home mark flow: `RoomMarkFlow.swift` (picker, mark mode, centre, undo, limit), wired into the run; manual live markers | `RoomMarkFlow.swift`, `RoomCapturePipeline.swift`, `HomeCaptureHost.swift` (button row) | N3 | M |
| **J1** | Options builder extracted from `capture.ts` (home without `devMode`); `requestHomeStart`, home start order, T4 notice (`photos: false`, 400 ms), `scanStarted`/`scanEnded` plus the post-scan sweep, labels; `homeCapture.ts` types; the dev-client-only home detector toggle (read at mount, default on, `__DEV__` only; it omits the detector and mark keys, D7); the Q3 gate | `detectorStartOptions.ts`, `capture.ts`, `capture.tsx`, `ScanNotice.tsx`, `homeCapture.ts`, tests | N3 (bridge keys) | M |
| **J2** | Uploader: `marks` validator and merge, consent re-check, `acceptDetectedSuggestions`, `postWithDetectionFallback` around every POST, the build fallback, ledger note | `homeUploader.ts`, `store.ts`, tests | N3 format (§5.1) | M |
| **J3** | Purge wiring, the cache drop after a strip, comment | `detectorConsentPurge.ts`, `homeCapture.ts`, `homeUploader.ts` (`forgetHomeCaptureFiles`), tests | N4 | S |
| **A1** | API e2e tests (§7) | `apps/api` test files | — | S |
| **R1** | Round: §12 pair and A1–A8 evidence in `M9-2-phase1-results.md`, plus the per-window Turkish test artifact | docs | all | owner runs |
| C1 (1b) | Move `RoomCaptureHost`'s mark UI onto `RoomMarkFlow` behind a parity test | later | after the round | M |

- **Order:**
  - N1 → N2a → N2b → N3 → N5 natively;
  - N0 (after Q2) → N4, and A1, in parallel;
  - **JS anchors by call, not line:** `captureHome`, `openHomeIntro`, the `ScanNotice` element, the
    `normalizeCapture(excludeScanOpenings(` call in `runOnce`, each `postCaptureHomeRoom(` call,
    `isInteriorWallRejection`;
  - J1 after N3's bridge keys are fixed;
  - J2 after §5.1 is frozen (it can be built against fixtures earlier);
  - J3 after N4.
- **Base:** the JS slices are made on the RoomPlan window's final head (its uploader, store and resume files). The
  native slices are independent of it.
- **If N5 slips,** the round can start with the detector boxes only. The marks then follow in the same round (D4). This
  is the only slice whose slip does not block the detector.

## 12. Round measurement and stop rule (replaces Phase 0)
- **The pair:** the production host, about 10 rooms and 15 min each run.
  - The same day: OFF, using the dev-only home toggle (D7; the flag and the consents stay as they are), then ON, after
    at least 45 min cool-down to `nominal`.
  - Battery is recharged to within 5 points.
  - Same route, same pace.
- **Bands:** the rev 3.1 bands are kept as the Go limits:
  - RoomPlan errors and rooms saved: Δ = 0;
  - median merge RMS: Δ ≤ +2 cm;
  - restart gate p95: Δ ≤ +0.5 s;
  - peak `phys_footprint`: Δ ≤ +350 MB, and the minimum available memory ≥ 900 MB;
  - battery: Δ ≤ +8 points per 15 min;
  - detector inference p95 ≤ 30 ms;
  - busy skips ≤ 10 %.
- **Stop rule (any one ends ON for home until re-planned):**
  - any `critical`;
  - a jetsam;
  - an extra RoomPlan error or a lost room;
  - `serious` more than 5 min earlier than in OFF.
- **Off switch:** the dev-only home toggle (no data touched). The emergency kill switch is `ROOM_DETECTOR` removal, which
  needs no build but clears the model and the pending crops (D7).
- **Also recorded per room:** `modelLoadMs`, the first-plan delay, `liveDisplay`, outside and doorway counts, and the
  `marks.state` distribution.

## 13. Risks
| Risk | Mitigation |
|---|---|
| Heat over a long multi-room session | no crops, no depth copies; the tap ladder; the §12 stop rule and the flag kill switch |
| Model load per room is slow | measured per room; Phase 1b `beginRoom` reuse past 1.5 s p95 |
| A late `didUpdate` from the previous room after the restart | the router opens a mailbox only at `roomStarted`; the detector places nothing until a live room exists; phone check §10.5 |
| A snapshot misses the 3 s join on a hot phone | `state: "late"`, manual marks kept, counted; never blocks the room |
| A doorway object is kept as a wall item | counted in A1; per-room review is Phase 3; the user hides or deletes it in the editor |
| Visible false positives in home rooms (Q-O1) | tier and outside rules; counted in A1; the editor hide/delete |
| A locked phone loses the raw scan | accepted (D9); detections still reach the server through `marks` |
| Two mark-flow copies drift | C1 after the round; the shared placement functions; the guard on one points mapping per file |
| RoomPlan window JS lands differently | JS slices locate code by function name; H1–H6 are tested by behaviour (jest order log), not line numbers |
| An unknown POST key reaches an older API | none added (H5); future keys behind a capability flag |

## 14. Kept from rev 3.1 for later phases (not Phase 1)
- **Phase 2 crops:**
  - `HOME_OBJECT_CROPS`, crops under the session folder or the raw-scan sidecar (to be decided in that spec);
  - pairing after the POST (`pairSavedObjects` on the `sent` list), the `unpaired` recovery;
  - Wi-Fi-only GEN, a 40 MB per room cap.
  - It needs the server security spec (`M9-2-phase2-server-security-spec.md`) first: a flag re-check on every crop
    call, retention, the purge on flag removal, the home-level purge without `DELETE /homes/:id`.
- **Phase 3 review:**
  - a per-room detections list ("Göster/Gizle", visibility PATCH ≤ 50 ids per call, `room.dto.ts:411-421`);
  - the "Masa/raf üstü" card per room, then `detectionSummary` from home behind a capability flag (H5);
  - duplicate hints across rooms (hint only, never automatic).
- **Owner decisions of 2026-11-10 that still hold:**
  - Q-O1 visible;
  - Q-O2 colours for all accounts (P3, later);
  - Q-O3 about 400 MB per home on Wi-Fi (Phase 2);
  - Q-O5 export off.
  - Q-O6 is superseded: runtime model download (commit b902b551; `capture.ts:56-58`).

## 15. Owner questions
- **Q1. "Eşya ekle" in the home scan: who gets it?** **Answered 2026-11-15: (a).** Only accounts where the detector runs
  (test accounts), this round. Unflagged home scans stay unchanged while P3 tests (D4).
  - Not chosen: (b) every account from the start; (c) not this round.
- **Q2. Raw-scan count cap (B1).** Today: 10 per owner, 30 per device. One raw scan per home room evicts the single-room
  references and pending single-room crops after about 10 rooms.
  - **(a) Raise to 40 per owner / 60 per device for the test round.** Recommended. Still 14 days; the DETECTOR text
    names only the days.
  - (b) Keep 10/30 and store stats-only home blocks (no poses). Then the round runs at most 8 rooms per run with no
    pending single-room review.
- **Q3. Home detector outside dev clients this round (M7).**
  - **(a) Only in `__DEV__` builds.** Recommended until the lawyer amendment below.
  - (b) Any build where home capture is enabled (`EXPO_PUBLIC_HOME_CAPTURE=1`), for flagged, consented accounts.
- **For the lawyer (M9-3 list):**
  - `detector/tr/v1.md:9` names raw-scan sharing only for "tek oda taraması". Generalise it to home scans before any
    non-dev build shares one.
  - **L-a:** a withdrawal made on another device during a running home scan takes effect at the scan's end on the
    phone. Detections are not uploaded after it, and the local data is stripped at the scan's end. Is that acceptable
    under "istediğin zaman geri çekebilirsin"?

## 16. Not verified here
- **The RoomPlan window's unmerged JS** (`homeUploader.ts` ledger resume and `buildLayoutBody`, `homeCaptureStore.ts`,
  `resumeIntents.ts`, `homeCapture.api.ts`). H1–H6 come from that window. The JS slices must re-locate every hook on
  its final head.
- **Whether the module's Swift concurrency settings accept** the planned storage. §4.2 avoids a nonisolated `@MainActor`
  existential for that reason.
- **The home wording of the OBJECT_PHOTOS and T4 texts** (only the DETECTOR text was read, §8).
- **Phone-only:**
  - the model load time per room;
  - a late `didUpdate` from the previous room after a restart;
  - snapshot-versus-build timing on a hot phone;
  - overlay alignment in the home host.
- **The doorway false-positive rate** (D2). It is measured in the round.

## Owner answers (2026-11-15, question dialog)

- **Q1:** (a) "Eşya ekle" in the home scan only for accounts where the detector runs, this round.
- **Q2 raw-scan cap:** (a) raise to 40 per owner / 60 per device for the test round (slice N0); the 14-day limit is unchanged.
- **Q3 home detector outside dev clients:** (b) in any build with `EXPO_PUBLIC_HOME_CAPTURE=1`, for accounts that carry ROOM_DETECTOR and hold the current DETECTOR + OBJECT_PHOTOS consents. Orchestrator note (standing rule, unchanged): ROOM_DETECTOR is still set per account by the owner only; no bulk assignment and no release to real users before the licence review (16.4) and the lawyer; sharing a home raw scan stays dev-only in code until the lawyer amendment of the DETECTOR text. No `__DEV__` gate on the home detector itself.
- **Q2 revised 2026-11-16:** single-room raw scans keep 10/30 (matches KVKK notice v1 'son 10 tarama'); home-room raw scans of detector accounts 40/60 in a separate pool (a `homeCapture` member tells them apart; neither pool evicts the other). Lawyer item L15: the privacy notice must mention home-scan raw retention before any PR to main.
