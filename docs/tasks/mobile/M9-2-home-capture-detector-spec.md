# M9-2: detector, marks and object crops in home capture (joint spec, M9 + P3)

Status: **rev 2** (2026-11-10), after the architect review ("after fixes": 2 BLOCK, 8 SHOULD, 2 NIT). No code is changed
by this document.

Windows:
- **M9** (`renoda-m9`, `feature/m9-1a-detector`, merged with origin/main locally as `merge/m9-main` c259c948): detector,
  marks, votes, depth shadow, crops.
- **P3** (`renoda-roomplan`, `feature/p3-0-home-model`, merged with origin/main and pushed): multi-room home capture.
  Its worktree was read, not changed.

Basis:
- The owner's goal: "see a likeness of the place I scanned in my editor". He approved this work on 2026-11-10
  (`M9-cross-plan-review-2026-11-10.md:58-59,79-80`).
- The approval covers the detector, marks and crops in home capture, **for flagged test accounts only**, after a
  combined thermal measurement. The CON-12 photo exception now covers home scans, again for test accounts only.
- KVKK documents and consent v4 are still required before any customer.
- Owner decisions since rev 1:
  - the room quota counts a home scan as one home;
  - resuming a session later is out of the first release.

**Rev 2 changes:**
- §4.2: pairing order and recovery (BLOCK 1).
- §1.1: a same-day A/B thermal gate (BLOCK 2).
- §1, §8.6: P-1 is needed only before Phase 1, and it is re-estimated.
- §4.4: option (a), hidden DETECTOR objects in the first POST.
- §4.2: no sidecar wait.
- §2.2: the tap starts at `didStartWith`, with a generation.
- §2.4: a 3-level ladder.
- §5.3: guards.
- §7: privacy.
- Provisional items are marked **[P]**.
- Nits fixed.

## 0. What the code does today
- **The home host runs no M9 pipeline.**
  - `HomeCaptureHost.swift:96-173` holds one `ARSession` (`:110`), injected into one `RoomCaptureView` (`:171`).
  - Header `:13-15`: geometry JSON only, and the ARSession delegate is never set.
  - It does not implement `captureSession(_:didUpdate:)`, so **no live room exists there**.
  - Each room runs: `startRoom` (`:470-489`), then `stop(pauseARSession: false)` (`:433`), then a `RoomBuilder`
    build in a detached task (`:566-589`), then `saveRoom` writes `room-<i>.json` (`:608-634`).
- **The uploader passes `level: null, saveColors: false`** (`homeUploader.ts:680`).
  - Its write order is: POST, then ledger `saved` (`:776-788`), then `markHomeCaptureUploaded` (`:789`).
  - That last call removes the room file's `scan`.
  - On restart, a room that is `saved` with its `scan` still present only re-marks (`:658-664`). It never re-POSTs.
- **The M9 pipeline is single-room only** (`RoomCaptureHost.swift:106-124`, comment `:121`):
  - `RoomFrameTap` polls at 2 Hz. `roomFrameRate` gives 1 Hz at `fair` and **0 Hz at `serious`**
    (`CaptureUtilities.swift:126-133`).
  - Consumers are append-only, and only before the tap runs (`RoomFrameTap.swift:82-85`).
  - `RoomDetector.stop()` unloads the model and clears all state (`RoomDetector.swift:430-440`); there is no per-room
    reset.
  - `LiveRoomMailbox.close()` is terminal (`SurfacePlacement.swift:215-224`).
  - `RoomCropRecorder` commits once against a `RoomScanStore` scan id (`RoomCropRecorder.swift:277-345`).
- **Guards keep all of it out of home files:**
  - `HomeCaptureReleaseGuardTests.py:15-19`: no `capturedImage`, `sceneDepth`, `CVPixelBuffer`, `ARFrame`, `CIImage`,
    `UIImage` or `jpegData` in the three `Home*` files;
  - `:65-70`: no `#if DEBUG` in them;
  - M9 `RoomCropGuardTests.py:9,31-37,119-134,136-170`: no crop, vote or depth tokens in `Home*` or `MultiRoomProbe*`
    files (`M9-1b-match-spec.md:204-213`: "Home crops are a later joint spec").
- **Each room comes back in its own frame** (`P3-1-results.md:50-56`). Placement comes from StructureBuilder
  (`:349-351`).
  - Whether the session resets (H1) or the builder re-frames (H2) is not settled (`P3-1b-probe-fixes.md:75-77`).
  - No run-2 frame verdict is reported.
  - **This spec does not assume a shared ARKit world frame across rooms.**
- **Thermal evidence** (one iPhone 17 Pro, the owner's home; single-device evidence):
  - **Run 1** (detector off, 17 rooms, 33 min): never above `fair`; peak 2122 MB; battery 85 → 70 %.
  - **Run 2** (P3's older detector fork alone, 22 rooms, 40 min; `P3-1-results.md:169-190`):
    - thermal `fair` from about minute 7, `serious` from 1836 to 2185 s;
    - peak 2221 MB, minimum available 1155 MB;
    - battery 70 → 45 %.
    - The tap was at 0 Hz during `serious`, so that heat was mostly RoomPlan and ARKit plus residual heat.
- **Two forks.**
  - P3's `RoomDetector.swift` is older: it has `roomStats` and `ProbeDetectorRoomMarks` (`renoda-roomplan/.../RoomDetector.swift:59,218`).
  - M9's has votes, the depth shadow and C4.
  - In `flow.ts`, P3 extracted `buildCapturePayload`; M9 strips suggestions (`flow.ts:57-60`).
- **A saved room's objects can already be hidden and shown.**
  - Capture input carries `visible` (P3 `room.dto.ts:490`).
  - The room PATCH takes `capturedObjectVisibility` (`room.dto.ts:411-421`), applied by `withCapturedObjectVisibility`
    (`rooms.service.ts:389,1602-1617`).
  - The editor acts only on visible objects (`CapturedObjectToolbar.tsx:32`).

## 1. Scope and phases
| Phase | Content | Branch | Gate |
|---|---|---|---|
| **0** | Same-day A/B measurement: a whole home session with the pipeline off, then on (§1.1) | a throwaway DEBUG branch off P3's merged branch, with M9's detector, vote, depth, crop and colour files copied in (§1.2) | §1.1 bands |
| **P-1** | M9 + P3 on one integration branch | needed **before Phase 1 only** | builds and every guard passes |
| **1** | Per-room detections, votes and the detector block in production `HomeCaptureHost`, behind `ROOM_DETECTOR`. Detections are posted as hidden DETECTOR objects (§4.4) | integration | A1–A4 |
| **2** | MATCH crops and GEN photos, behind a new flag `HOME_OBJECT_CROPS` | integration | A5–A7 |
| **3** | Home review: per-room "Göster" / "Gizle" for detections, crop state. Duplicate hints **[P]** | integration | A8 |

**Out of scope:**
- customers and unflagged accounts;
- matching, catalogue similarity and generation (a separate worker-job spec);
- resuming a session later;
- C4 enabling;
- the level candidate (§6);
- sampling between rooms.

### 1.1 Phase 0 gates: same-day A/B, judged on the difference (written before the runs)
**Protocol:**
- The owner's iPhone 17 Pro, DEBUG dev client, unplugged, the same route as run 2 (all storeys, at least 17 rooms,
  about 40 min).
- **Run OFF** first (the probe with no consumers), then **run ON** (the pipeline at Phase 1+2 defaults, depth shadow
  off).
- **Cool-down between the runs:**
  - at least 45 min, until thermal is `nominal` and the case is at room temperature;
  - recharge to within 5 points of run OFF's starting battery, and at least 80 %;
  - force-quit the app.
- Same lighting, same walking pace, chips set after the build.
- **Optional run ON+depth**, if the day allows: the depth shadow as a measured option.

Run ON starts second, so warmer conditions bias against it; the gate accepts that bias. At `serious` the tap is
already at 0 Hz, so a difference in time at `serious` is mostly RoomPlan and ARKit heat triggered earlier.

**Bands, Δ = ON − OFF:**

| Metric | Go | Marginal | No-go |
|---|---|---|---|
| Time at `serious` | Δ ≤ +3 min | +3 to +6 min | > +6 min, or any `critical` in ON |
| First `serious` onset | not earlier than OFF − 5 min (or none) | 5–10 min earlier | > 10 min earlier |
| Peak `phys_footprint` | Δ ≤ +350 MB, and ON's minimum available ≥ 900 MB | +350 to +600 MB | > +600 MB, or a jetsam |
| Battery used | Δ ≤ +8 points | +8 to +15 points | > +15 points |
| RoomPlan errors, rooms saved | Δ = 0 | — | any extra error or lost room |
| Median per-room merge RMS | Δ ≤ +2 cm | +2 to +4 cm | > +4 cm |
| Restart gate p95 | Δ ≤ +0.5 s | +0.5 to +1 s | > 1 s, or a `restartFailed` |
| Detector (ON only) | inference p95 ≤ 30 ms; busy skips ≤ 10 % | ≤ 50 ms | > 50 ms |

**Decision rule:**
- **Go:** every row is in Go.
- **Marginal:** at most two rows are Marginal and none is No-go. Repeat the pair on another day **with the order
  swapped** (ON first). Go if the mean Δ of the two pairs is in Go for every row; otherwise tune the ladder (§2.4) and
  repeat once more.
- **No-go:** any No-go row. Stop and re-plan; Phase 1 does not start.

**Also recorded, as information:**
- per room: the frame verdict (P3-1b `probeFrameVerdict`), the fit path (identifier/centroid vs none), and the count
  of clusters rejected as `outside` / `beyondWall`;
- the ladder level over time.

Results go to `M9-2-phase0-results.md`.

### 1.2 Phase 0 harness
- `MultiRoomProbeHost` is DEBUG-only. It already runs a detector tap per room, sampling thermal, memory and battery,
  and records frame verdicts (`MultiRoomProbeHost.swift:199-200,282-293,590,978,992-993`).
- On the throwaway branch:
  - replace P3's `RoomDetector.swift` with M9's, and port `roomStats` / `ProbeDetectorRoomMarks` into the copy;
  - add M9's vote, depth, crop and colour files;
  - add the per-room reset of §2.2;
  - crops write to tmp and are discarded at each room's end, so nothing is committed or uploaded.
- The branch is never merged. M9's guard exception for `MultiRoomProbe*` exists only there.

## 2. Native design
### 2.1 Attachment: a narrow protocol; frame consumers outside `Home*` files
- **New M9 file `RoomCapturePipeline.swift`.** It owns, for the session:
  - one `RoomFrameTap`;
  - one `RoomDetector` (the model loads once);
  - one `RoomColorSampler`;
  - a forwarding `RoomConsumerSlot`, which holds the current room's `RoomCropRecorder`. The tap cannot unregister
    consumers.
- **`HomeCaptureHost` sees only this:**
  ```swift
  protocol HomeRoomPipeline: AnyObject {            // declared in RoomCapturePipeline.swift
    func roomStarted(index: Int, session: ARSession, orientation: UIInterfaceOrientation)  // at didStartWith
    func liveRoomUpdated(_ room: CapturedRoom)       // from the new didUpdate delegate method
    func endRoom(completion: @escaping @MainActor () -> Void)   // tap idle + frozen live room + snapshot, ≤ 3 s
    func commitRoom(index: Int, built: CapturedRoom, ownerKey: String, sessionId: String)  // fit, reseat, sidecar
    func discardRoom(index: Int)
    func thermalChanged(_ state: ProcessInfo.ThermalState)
    func tearDown()
  }
  ```
  `RoomCapturePipelineFactory.make(options:)` returns `nil` unless JS passed a detector mode. JS does that only for
  `ROOM_DETECTOR` accounts with a ready model (`capture.ts:49-59`). With `nil`, the host behaves exactly as today.
- **P3 host changes**, all additive, with no `#if DEBUG` and no forbidden symbol:
  - an optional `pipeline` property;
  - `captureSession(_:didUpdate:)` forwarding the live room;
  - `pipeline?.` calls at:
    - `.didStart` (`:550-557`);
    - `finishRoom` (`:491`);
    - `saveRoom` success (`:608-634`);
    - room lost or abandoned;
    - `removeLastRoom` (`:530-548`);
    - `backgrounded` (`:387-394`);
    - `thermalChanged` (`:396-406`);
    - `tearDown`.
- `CapturedRoomData` still feeds only `RoomBuilder` (the guard `test_captured_room_data_only_feeds_room_builder` holds).

### 2.2 Per-room lifecycle
- **`roomStarted`, at `didStartWith`** (as the probe starts its tap at `MultiRoomProbeHost.swift:992-993`), not at
  `run`:
  - bump the room **generation**;
  - `LiveRoomMailbox.reopen(generation)`: new; today `close()` is terminal;
  - `RoomDetector.beginRoom()`: new. It is the queue body of `stop()` (`RoomDetector.swift:434-439`) without
    `model = nil` and without releasing the lease;
  - put a fresh recorder in the slot (Phase 2);
  - `frameTap.start`.
  - **Frames are dropped until the first live-room update of the current generation.** The slot and the detector check
    `mailbox.generation == current && peek() != nil` before any work. That rules out stale frames from the previous
    room or a reset origin.
- **`endRoom`:**
  - stop the tap; after `whenIdle`, close the mailbox (the frozen live room);
  - take `detector.snapshot(…)` with the inputs of `RoomCaptureHost.swift:442-472`, a 3 s timeout and `late`.
  - It runs **in parallel** with `stop(pauseARSession: false)`; the restart gate and the build never wait for it.
- **`commitRoom`, after the room file is written:**
  - join the snapshot (else `SNAPSHOT_LATE`, as `RoomCaptureHost.swift:495-498`);
  - fit and reseat (§3.3);
  - write `detector-<i>.json` (§4.1);
  - commit the crops (Phase 2).
- **Clusters are reset per room, never carried over.** Phase 0's frame verdict decides whether a later spec may
  revisit that.
- **Between rooms, in corridors and on stairs,** nothing is sampled: the tap runs only while scanning
  (`RoomFrameTap.swift:142`).
  - A staircase scanned as a room (chip `stairs`, known after the build, `HomeCaptureHost.swift:613-616`) keeps its
    detections at tier `low`: ceiling heuristics fail on 5.3–5.5 m walls (`P3-1-results.md:65-68`).
- **Removal and loss:** `discardRoom` deletes that room's sidecar and tmp crops. A room already uploaded is purged on
  the server by room delete (`object-crops.service.ts:211-218`).

### 2.3 Key limits
- **Per room,** as in single-room:
  - `keyLimits` from JS, default 6 (`RoomDetectorMath.swift:63`);
  - mark limit 60 (`:365`);
  - at most 60 cluster boxes (`RoomDetector.swift:351`);
  - GEN for at most 20 clusters (`RoomCropGen.swift:29`).
- **Per session [P]:** caps on detections, MATCH crops and disk (rev 1 proposed 600 / 1 500 / 400 MB). They are set
  from Phase 0's per-room counts and disk use. Until then, only the per-room limits and a 40 MB per-room GEN cap apply.

### 2.4 Degradation ladder: 3 levels, tuned from Phase 0
| Level | Content | Enter | Leave |
|---|---|---|---|
| **Full** | tap at 2 Hz (1 Hz at `fair`, existing), detector, votes, colours, MATCH, GEN (1 per 3 s at `fair`, existing). Depth shadow **off** by default | session start | — |
| **Reduced** | tap at 1 Hz, detector, votes and colours; MATCH on; **GEN off** | (1) back at `fair` or better after any `serious`, at the next `roomStarted`, then for the rest of the session; or (2) a Phase 0-set trigger [P], e.g. tap consumer p95 > 150 ms or busy skips > 20 % over 60 s | never, within the session |
| **Paused** | tap at 0 Hz: nothing samples (already true at `serious`, `CaptureUtilities.swift:131`) | `serious` | the next `roomStarted` at `fair` or better, into Reduced |

- At `critical`, P3 ends the home as today (`HomeCaptureHost.swift:400-401`), and the current room still commits.
- **Time at `fair` is never a trigger.** Run 2 was at `fair` from about minute 7, so a time-at-fair trigger would turn
  crops off for most of a long home.
- Every change is logged in `stats.degradation` per room.
- Memory: the row logs are capped per room (`RoomDetector.swift:77-89`) and reset in `beginRoom`.

## 3. Assigning clusters to rooms
### 3.1 Frame
Everything stays **room-local**:
- the poses, live room and clusters share that room's ARSession frame within one room (the single-room assumption);
- the sidecar stores them in the live frame, plus the live → built fit;
- nothing is put into the home frame on the phone.

### 3.2 Ownership rule
- A cluster belongs to the room being scanned, and only when its footprint centre lies in that room's frozen live
  floor polygon, expanded by 0.15 m.
- Clusters outside it keep the existing `outside` / `beyondWall` reasons. They are logged, never offered, never
  forwarded, and **counted per room** (`stats.outsideClusters`), so Phase 0 shows what the room-local design loses
  (doorways, glazing, stairwells, partly scanned rooms).
- A room's state is its own, so no cluster appears in two rooms' blocks.
- A wall item within 0.15 m of a shared wall goes to the room on the side of its mean view direction
  (`RoomDetector.swift:275-276`).
- Floor-item duplicates across rooms in the home frame: **[P]**, decided after Phase 0, in the Phase 3 review as a
  hint only. Nothing is removed automatically.
- Late evidence for a finished room does not exist by design. A missed object is added in the room screen.

### 3.3 Live → built fit, and the server's shifts
- **At commit:**
  - `matchRoomWalls` + `fitRoomWalls` (`CaptureUtilities.swift:196-241`);
  - the reseat of `RoomCaptureHost.reseatMarks` (`:304-334`), moved into a shared M9 function;
  - `roomCropLiveToProcessed` (`RoomCropSelection.swift:240-244`).
- **When there is no fit** (H2 with fresh ids beyond the 2 m centroid gate), detections and GEN views are stored with
  `fitApplied: false` and tier `low`.
  - Promoting P3-1b's `probeShapeFit` (`P3-1b-verification.md:33`) is **[P]**, only if Phase 0 shows that fits fail.
- **Server `originShift`** (`home-capture.service.ts:111-130`) re-anchors the polygon and compensates the space
  placement, as in single-room.
  - GEN metadata keeps the built frame, `meta.frame` (`objectCropUpload.ts:132-148`) and the room's `captureAnchor`
    from the response.
- **Home re-fits** (StructureBuilder, the layout PUT) change only the `HomeSpace` placement. They never change room
  documents, crops or sidecars. A consumer that needs home-frame poses computes them on the server at read time.

## 4. Storage and upload
### 4.1 Per-room sidecars
- **`detector-<i>.json`** in the session folder, written atomically through a new `HomeCaptureStore.writeSidecar` (a
  P3 file):
  - `completeUntilFirstUserAuthentication`, no backup, 14-day retention, consent purge;
  - P3 adds the name to `isHomeCaptureFileName` (`HomeCaptureStore.swift:36-38`).
  - Content: `{version:1, index, generation, state: committed|late|failed|off, fit, marks[], detector, crops?}`.
    - `detector` is the bounded block, under 1 MB (`RoomDetectorMath.swift:859-860`).
    - `marks` use the raw-scan v2 format, which `normalizeCapture` reads (`normalizeCapture.ts:390-492`).
    - `crops` holds the pairs (§4.2).
  - The room file stays geometry-only.
- **Crop JPEGs (Phase 2):** a new root `home-object-crops/<sha256(owner)>/<sessionId>/<i>/<processedId>/…`.
  - The old root cannot be reused: `RoomScanStore.prune` sweeps any `object-crops/<owner>/<scanId>` without a raw scan
    (`RoomScanStore.swift:286-299`).
  - The new root is swept when its session folder is gone.
  - Files keep `.complete` protection, so a room committed while the phone is locked loses its crops
    (`commitFailed: locked`); its detections survive.
- **The session folder** is deleted only when every room and its crop state are terminal (an extension of P3-2 §3.3).
  Retention stays 14 days.

### 4.2 Upload: post at once, pair in the same step, join the sidecar at crop time
- **No wait.**
  - A final room is posted as soon as the uploader reaches it (unchanged).
  - If its sidecar is `committed` or `late` at that moment, `sidecar.marks` are merged into the scan before
    `normalizeCapture` (`homeUploader.ts:677`) and posted as hidden DETECTOR objects (§4.4).
  - Otherwise the room is posted without them and the miss is counted (`marksMissedPost`). It should be rare: `final`
    follows a user tap after the build.
- **Write order per room** (it replaces `:776-790` for flagged accounts):
  1. POST, as today.
  2. **Pairs:** `pairSavedObjects(sent, result.room.document)` (`objectCropUpload.ts:82-95`). `sent` is the posted
     object list (detections included), so RoomPlan and `det:` GEN photos pair in one pass. The native call
     `writeHomeCropPairs(owner, session, index, {roomId, pairs, anchor, frame})` writes them into `detector-<i>.json`.
     Pairs are not put in the ledger: about 12 kB per room would push 20 rooms against the 256 kB ledger cap.
  3. Ledger `saved` (`:776-788`), now with `crops: 'pending' | 'unpaired' | 'off'`.
  4. `markHomeCaptureUploaded` (`:789`).
- **Recovery, by where the app was killed:**
  - **After 1, before 3:** the ledger is still `pending`. The replay POST with the same `captureKey` returns the same
    document (`home-capture.service.ts:80-93`), and steps 2–4 repeat.
  - **After 3, pairs missing or step 2 failed:** a new branch next to `:658-664`. For `saved` with
    `crops = 'unpaired'` and the scan present, rebuild `sent` from the scan with the same deterministic payload
    builder, `GET /rooms/:roomId`, pair, write, then mark.
  - **After 3, scan already gone and pairs missing:** `crops = 'failed'` (`PAIRS_LOST`). No guessing.
  - **After 4:** normal.
  - A pairing count or category mismatch pairs nothing, as today (`objectCropUpload.ts:88-91`), and sets
    `crops = 'failed'` (`PAIR_MISMATCH`).
  - **The mismatch rate on home POSTs is measured**: a counter in the ledger and the Phase 1 results.
- **The crop job (Phase 2)** reads the pairs from the sidecar and runs MATCH (any network) and GEN (Wi-Fi only; a
  failed probe counts as no Wi-Fi, `objectCropUpload.ts:187-192,243-249`):
  - one room at a time, after the room queue's pass;
  - idempotent by sha256;
  - states `pending` → `done`, `off` (flag gone, 404 `CROPS_DISABLED`, or a 410 / deleted room, whose local crops are
    removed), or `failed` after 3 passes;
  - it never blocks the room or layout queue.

### 4.3 Budgets
- **Firm:**
  - per-room GEN cap of 40 MB (single-room: 60 MB, `RoomCropGen.swift:31`);
  - server limits unchanged (`object-crops.ts:6,18`).
- **[P]:** the session disk and upload budget is set from Phase 0 (Q-O3).

### 4.4 Making detections useful before Phase 3: options
Single-room never uploads a suggestion the user did not accept (`store.ts:166-180`, `flow.ts:57-58`), and home rooms
have no per-room review.

| Option | Pairing | API / schema | Editor before review | Trade-off |
|---|---|---|---|---|
| **(a) First POST: hidden DETECTOR objects (`visible: false`, `source: DETECTOR`); accept = room PATCH `capturedObjectVisibility`** | one pass (in `sent`) | none: `visible` and the visibility PATCH exist (`room.dto.ts:411-421,490`) | hidden; one tap shows each, also from the existing room screen | not distinguishable from objects the user hid, unless `userCorrected`/`source` are used (unreviewed = `DETECTOR` and not `userCorrected`); counts against the 150-object cap |
| (b) A separate `suggestions` field on the room | a second id space | additive schema plus a review API | invisible | most new surface; GEN must be re-keyed on accept |
| (c) Auto-add as visible objects (test accounts) | one pass | none | visible at once, wrong ones too | the owner rule "never auto-change; suggestions need approval" (AI window) argues against it |
| (d) New `POST /rooms/:id/captured-objects` on accept | GEN after accept, a second pass | a new endpoint | nothing until review | rev 1's choice; the most latency and code |

- **Chosen: (a).** It is the only option that needs no API or schema change, pairs crops in one pass, and survives
  with no Phase 3: the user can already show an object.
- The rule "suggestions need approval" holds, because nothing becomes visible without a tap.
- Phase 3 adds a home-level "Göster/Gizle" list.
- To verify in Phase 1:
  - the capture report and 61-H checks ignore hidden objects (`rooms.service.ts:685`);
  - `normalizeCapture` and `buildCapturePayload` keep detections when posting hidden objects (a flagged-only switch).

## 5. Contracts
### 5.1 API
- **`CaptureHomeRoomDto`: no change.** Hidden DETECTOR objects are ordinary `CaptureRoomDto` objects.
- **Object-crop endpoints: unchanged.** A home room is an owned `Room` (`object-crops.service.ts:60-68`).
  - A gate method `isHomeCropsAllowed` checks the second flag.
  - Room delete purges crops (`:211-218`).
- **Home delete:** there is no `DELETE /homes/:id`. A home is soft-deleted when its last room is deleted
  (`homes.service.ts:346`). Each room delete purges that room's crops, and account deletion runs `purgeUser`.
  - An e2e test asserts that the last room's delete leaves no crop of that home.
- **Schema:** `UserFeature.HOME_OBJECT_CROPS`, an additive migration on each window's dev and e2e DB only. Live needs
  the owner's go.

### 5.2 Flags
- **Phase 1:** `ROOM_DETECTOR` plus a ready model. The server reads the flag on each call (`detector-account-gate.ts:20-29`).
- **Phase 2:** `ROOM_DETECTOR` **and** `HOME_OBJECT_CROPS`. JS passes `crops: true` only then, and the server re-checks
  on every PUT.
- **"Unflagged stays clean" is a runtime property trusted from the client:**
  - The native side runs the pipeline only when JS asks for it.
  - The server protects crops: no flag, no crop accepted.
  - It does not protect detections: hidden DETECTOR objects are plain geometry, accepted from any client.
  - Tests and the device run cover our client; a modified client is out of the threat model, as for single-room.

### 5.3 Release guards
- **`HomeCaptureReleaseGuardTests.py`: the forbidden list is unchanged.** New tests:
  - **(a)** `Home*` files name exactly two M9 symbols, `HomeRoomPipeline` and `RoomCapturePipelineFactory`. Any other
    `Room*Detector|RoomCrop*|RoomFrameTap|RoomColorSampler|LiveRoomMailbox` token fails the test.
  - **(b)** The factory is called once, and only behind the detector option; every call is `pipeline?.`.
  - **(c)** `writeSidecar` accepts only `detector-<i>.json`, with the single atomic `completeUntilFirstUserAuthentication`
    write.
  - **(d)** The header comment (`HomeCaptureHost.swift:13-15`) is rewritten. It must name the pipeline, the sidecar,
    the flags and the test-account exception. P3-2 §3.3 "CON-12: geometry JSON only" (`P3-2-multi-room-capture.md:244-247`)
    gets the same amendment.
- **Frame-reader allowlist** (new, shared guard): only these files may name `capturedImage`, `CVPixelBuffer`,
  `sceneDepth` or `smoothedSceneDepth`:
  - today: `RoomFrameTap.swift`, `RoomDetector.swift`, `RoomDetectorInput.swift`, `RoomColorSampler.swift`,
    `RoomCropRecorder.swift`, `RoomDepthCopy.swift`, `RoomFrameProbe.swift` (DEBUG);
  - on P3: `LevelProbeMath.swift` as well.
  - `RoomCapturePipeline.swift` is **not** on the list.
  - Any addition is a reviewed guard change.
- **M9 `RoomCropGuardTests.py`:**
  - The recorder may be constructed only in `RoomCaptureHost.swift` and `RoomCapturePipeline.swift`, each after the
    mode guard; in the pipeline, also after `guard options.crops`.
  - The pipeline writes JSON only through `writeSidecar` and JPEGs only through `RoomCropStore` under
    `home-object-crops`.
  - `MultiRoomProbe*` stays forbidden on the integration branch.
- **Jest:** with the flag off, there is no sidecar read, no pairs call and no crop PUT, and no detection is posted.

## 6. Colours and the level candidate
- **`saveColors: false`: M9 + P3, Phase 1, flagged accounts.**
  - The colour sampler rides the pipeline. Colours go into the room's `scan` through a P3 `updateRoom` field merge
    before `final`.
  - The uploader passes `saveColors: true` when the scan has colours.
  - For all accounts, see Q-O2: it needs the tap in every home scan. Owner of that change: P3.
- **`level: null`: P3/LV own it** (`LV-00-plan.md:115-116`). This spec only stays compatible with it.

## 7. Privacy and security
- **Who:** test accounts with `ROOM_DETECTOR`; photos only with `HOME_OBJECT_CROPS` as well.
- **Where:**
  - Server: private bucket under `u/<user>/rooms/<room>/crops/` (`object-crops.ts:29-31`), 30-day retention, purged on
    room delete, last-room home delete, flag removal, account deletion and by script.
  - Phone: 14-day retention; the consent purge (`deleteAllHomeCaptures` must also clear `home-object-crops`); no
    backup.
- **Persisted per room (the O13 answer: allowed for test accounts, consent v4 before customers):**
  - `detector-<i>.json`, **on the phone only**: poses (≤ 1 500 rows), intrinsics, depth-derived scalars, live objects
    and walls, votes, clusters and marks.
  - Uploaded: crops and GEN metadata, with a camera pose per view in room-local frame.
  - Never: depth maps, pixels outside crops, meshes, `ARWorldMap` (`M9-1d-roomplan-first-detector-spec.md:306-311`).
- **The home trajectory can be rebuilt on the server.** The space placements plus the GEN view poses give the
  camera's positions room by room, across the whole home. This is accepted for test accounts and named in the
  consent v4 text.
  - It is limited by: no sampling between rooms, at most 4 GEN views per object, no home-frame pose stored.
- **Incidental content.** A crop can show people, faces, screens, documents, photos on walls or mail.
  - Crops are object-box regions, but backgrounds leak.
  - Mitigations for test accounts: a scan-start notice ("odada kimse olmasın, ekranları kapatın"), crop review and
    delete per room (room delete purges).
  - The consent v4 text names incidental capture. A blur pass is out of scope and noted for customers.
- **Q-O5 export** of home sidecars **defaults to no**. Nothing is built unless the owner says yes.
- **Consent v4 and KVKK** are a hard gate before customers.
- **The security review must check:**
  1. Unflagged accounts: no tap, no file, no crop call (a client runtime property, §5.2).
  2. The flags are re-read server-side on every crop call; removing a flag purges crops.
  3. The guards of §5.3, including the frame-reader allowlist.
  4. Sidecar names and paths are validated and contained; crop paths are owner-hashed and UUID-checked.
  5. Purge completeness:
     - "Son odayı sil" after upload;
     - room delete, and last-room home delete;
     - consent withdrawal and retention;
     - both local roots.
  6. No crop attaches to the wrong object (a mismatch pairs nothing).
  7. Locked-phone crop loss by design.
  8. GEN on Wi-Fi only.
  9. The `M9-1a-2-security-review.md:31` wording.
  10. The bucket ACL.
  11. Incidental-content handling and the trajectory statement in the consent v4 draft.

## 8. Risks, questions and acceptance
### 8.1 Risks
| Risk | Mitigation |
|---|---|
| Heat from the full pipeline | the A/B gate; depth shadow off; the 3-level ladder; at `serious` the tap is 0 Hz anyway |
| No live → built fit (H2) | `fitApplied: false` with tier `low`; shape fit [P] |
| Pairing lost on a kill | the §4.2 order and recovery branches; kill tests at each step; the mismatch rate measured |
| Merge of the two forks (P-1) | before Phase 1 only; Phase 0 runs on a throwaway branch |
| Hidden detections mistaken for user-hidden objects | unreviewed = `DETECTOR` and not `userCorrected`; Phase 3 list |
| Disk and Wi-Fi volume of 17–22 rooms of GEN | 40 MB per room; session budget [P]; GEN goes first in the ladder |
| Incidental people or documents in crops | notice, delete, consent v4 text; customers blocked |

### 8.2 Open questions for the owner
- **Q-O1** Option (a): detections arrive in the editor **hidden**, and you show each with one tap (later from a home
  list). Agreed, instead of auto-visible?
- **Q-O2** Colours in home capture: test accounts only, or all accounts if Phase 0 shows that the tap plus colours is
  cheap (the camera image is read in memory, never stored)?
- **Q-O3** The photo budget per home on the phone and on Wi-Fi, to be proposed from Phase 0. Is a ceiling of about
  400 MB acceptable?
- **Q-O4** The A/B bands of §1.1, and the repeat rule.
- **Q-O5** A "share home scan data" export of the sidecars (with the trajectory) for test accounts? Default: no.

### 8.3 Open questions for the P3 window
- **Q-P1** Is a run-2 `frameDiagnosis` (H1 vs H2) recorded anywhere? Can Phase 0 reuse the probe's verdict as is?
- **Q-P2** Do you accept:
  - the `didUpdate` method and the `pipeline?.` calls;
  - `writeSidecar(detector-<i>.json)`;
  - the session folder living until crop states are terminal;
  - the header and §3.3 amendments?
- **Q-P3** Do you accept the uploader change: pairs before the ledger `saved`, the `unpaired` recovery branch next to
  `:658`, and posting hidden detections for flagged accounts?
- **Q-P4** After P-1, who owns the merged `buildCapturePayload` (hidden detections, `saveColors` from the scan)?
  Proposal: P3, with an M9 review.
- **Q-P5** May the Phase 0 throwaway branch replace your `RoomDetector.swift` in the probe? Do you want a run OFF of
  your own as the baseline?

### 8.4 Acceptance criteria
All device evidence is single-device evidence (the owner's iPhone 17 Pro).
- **A1, detections:**
  - The salon is compared against the ground-truth sheet `tools/m9-replay/truth/salon2-1794253674862.json`: true
    positives within 2 of the single-room salon scan's count, and false positives no higher than it.
  - The kitchen and a bedroom are compared with same-day single-room scans of those rooms: eligible detections within
    ±25 % or ±2, whichever is larger. At least 70 % are matched (same key, ≤ 0.5 m after each scan's fit).
- **A2, no RoomPlan regression:** the §1.1 rows for RoomPlan errors, rooms saved, merge RMS and the restart gate are
  in Go.
- **A3, thermal:** §1.1 Go, or the Marginal rule passes. Never `critical`.
- **A4, unflagged:**
  - the tap never starts;
  - zero sidecar, zero crop file, zero crop request, zero DETECTOR objects posted;
  - shown by the guards, jest and an unflagged device run.
- **A5, crops:**
  - ≥ 90 % of committed crops of saved rooms are uploaded within one Wi-Fi pass;
  - kill tests at each §4.2 step pass;
  - the pair mismatch rate is reported, and ≤ 2 % of home POSTs;
  - no crop on the wrong object.
- **A6, budgets:** at most 40 MB per room, the session budget once it is set, and each sidecar under 1 MB.
- **A7, purge:** nothing local or in the bucket survives "Son odayı sil" after upload, room or last-room delete,
  consent withdrawal or retention.
- **A8, review:** "Göster" makes a detection visible in the editor, and its GEN photos are already paired.

### 8.5 Test plan
- **Host tests** (`modules/capabilities/tests/run-host-tests.sh`):
  - `beginRoom` keeps the model and clears per-room state;
  - mailbox generations, and frames dropped before the first live update;
  - the slot swap;
  - the ownership polygon and the wall-side tie;
  - the `outside` counters;
  - the 3-level ladder as a table test (with no time-at-fair trigger);
  - the sidecar is bounded and finite;
  - the `home-object-crops` sweep.
- **Python guards:** §5.3, with negative self-tests.
- **Jest:**
  - write order 1–4, plus a kill after each step: a replay POST; `unpaired` → GET and pair; scan gone →
    `PAIRS_LOST`;
  - the mismatch path;
  - post with no wait, and `marksMissedPost`;
  - hidden detections posted only when flagged;
  - Wi-Fi-only GEN;
  - flag off means no calls.
- **API e2e** (M9 `keyif_m9_e2e`, P3 `keyif_roomplan_e2e`):
  - hidden DETECTOR objects in a home POST;
  - visibility PATCH, then the report and 61-H;
  - a replay keeps the object order;
  - crop PUT with and without `HOME_OBJECT_CROPS`;
  - the last-room delete purges a home's crops.
- **Device:**
  - the Phase 0 A/B (§1.1);
  - the A1 rooms;
  - a kill, a lock and a background mid-room;
  - "Son odayı sil" after upload;
  - an unflagged run.

### 8.6 Effort and ownership
| Work | Size | Implements | Reviews |
|---|---|---|---|
| Phase 0 throwaway branch, harness, A/B runs, results doc | M | M9 (wiring, analysis); owner runs | P3 |
| P-1 integration (both branches now on origin/main; conflicts in `RoomDetector.swift`, `flow.ts`, guard tests, `CapabilitiesModule.swift`; the count is re-checked at that time) | M | M9 (detector side) + P3 (home side) | both |
| Phase 1: pipeline, `beginRoom`, mailbox generation, reseat extraction, sidecar, ladder | L | M9 | P3, security |
| Phase 1: host hooks, `didUpdate`, `writeSidecar`, uploader order and recovery, hidden detections, colours | M | P3 | M9 |
| Phase 2: crop root and sweep, pairs bridge, crop job, `HOME_OBJECT_CROPS` gate and migration | L | M9; P3 (ledger, session-folder rule) | security |
| Phase 3: home "Göster/Gizle" list, crop state; duplicate hints [P] | S–M | P3 (UI); M9 (review) | web |
| Total | L–XL | | |
