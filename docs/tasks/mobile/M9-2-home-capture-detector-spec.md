# M9-2: detector, marks and object crops in home capture (joint spec, M9 + P3)

Status: **rev 3.1** (2026-11-10): rev 3 after the P3 window's review, plus the owner's answers to Q-O1..6 (below)
(`renoda-roomplan/docs/tasks/mobile/P3-review-of-M9-2-home-capture-detector.md`: 3 blockers B1-B3, 7 should-fix S1-S7,
privacy notes). Rev 2 followed the architect review (2 BLOCK, 8 SHOULD, 2 NIT). No code is changed by this document.
Every P3 file:line below was re-read in the P3 worktree on 2026-11-10 (read-only).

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

**Owner decisions (2026-11-10, answered in the M9 window; rev 3.1):**
- **Q-O1: detections arrive VISIBLE** (not the recommended hidden option). This is option (c) of §4.4: DETECTOR objects
  are posted with `visible: true`; the user hides or deletes wrong ones. Consequences, to be written into §4.4, §4.5,
  §1 and A-tests in rev 4 before Phase 1 code (text below that still says "hidden" is superseded by this line):
  - no accept PATCH is needed; the existing visibility PATCH becomes the "hide" path (same 50-id cap);
  - the 150-object cap and the capture report / 61-H checks now see detections, so both must be re-checked;
  - false marks are visible at once, so the C4 rules and tier (`low`) matter more: open point for the architect,
    whether tier-`low` detections should still be visible (default until decided: all visible, as the owner said);
  - the `detectionsReviewed` ledger flag stays as the "new" badge; the 400 fallback (retry without detections) stays.
- **Q-O2: colours for all accounts.** P3 owns the tap-in-every-home-scan change (§6); still subject to Phase 0 heat.
- **Q-O3: about 400 MB per home, Wi-Fi only** (provisional; re-measured after the first home scan).
- **Q-O4: yes**, two same-day home rounds (pipeline off, then on), repeat in swapped order if the result is borderline.
- **Q-O5: export stays off.**
- **Q-O6: dev client only for now** (option A). Separately the owner told the P3 window (relayed, to be confirmed in
  the M9 window): prepare the documents the legal review needs, have them accepted in the app, then move the detector
  to Release. That is a follow-up track (consent documents, versioned consent record, Release gate "never without
  consent"), not part of Phase 0 or 1; it gets its own spec.

**Rev 3 changes (P3 review):**
- §4.5 (new): detections never pass through `normalizeCapture`; a separate seam builds DETECTOR objects (B1).
- §4.2: a detection never fails a room POST; the first fallback on a 400 is a retry without detections, recorded (B2).
- §4.1: crops live under `<session>/crops/<i>/`, so prune, delete, deleteAll and backup exclusion reach them (B3).
- §4.1: two sidecars, one native-only (poses) and one JS-readable (marks, pairs), with locked read-modify-write (S1).
- §2.2, §4.1: `final` waits for the detector commit via `detector: pending|committed|late|failed|none` (S2).
- §2.1: the hook is the `.stopSession` action, with the machine's `roomGeneration` (S3).
- §4.2: `unpaired` placement, ledger note, replay, reset, `roomTerminal`, layout PUT, crop job start (S4).
- §4.4: the 50-per-PATCH cap; "unreviewed" lives in the ledger, not in `userCorrected` (S5).
- §3.3: no `captureAnchor` on `RoomView`; the ledger's `room.origin` is used (S6).
- §5.3, §1.2, §1.3: guard changes, a committed-head probe branch scheduled with P3, a production-host re-measure (S7).
- §0, §3.1: the run-2 frame verdict is `P3-1c-exterior-probe.md:196-206` (`sharedFrame:false`, 18 of 23 `sessionReset`).
- §1.1: the same-day OFF run is the baseline; the route and room list of run 1 come from P3.
- §1, §5.1, §7, §8.6: the Phase 2 server side needs its own security spec before any Phase 2 code.
- §5.4, §8.2: new owner question Q-O6 (Release and TestFlight builds); P3 questions replaced (§8.3).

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
- **Rooms end through one action.** Thermal critical, tracking failure, backgrounding, the stop watchdog and
  `restartTimeout` all arrive as the phase machine's `.stopSession` action (`HomeCaptureHost.swift:432-433`); the machine
  keeps a `roomGeneration` (`HomeCaptureMath.swift:417-454`). `final` is set only by `finalizeLastRoom` (`:651-662`).
- **The uploader passes `level: null, saveColors: false`** (`homeUploader.ts:680`).
  - Its write order is: POST, then ledger `saved` (`:776-788`), then `markHomeCaptureUploaded` (`:789`).
  - That last call removes the room file's `scan`.
  - On restart, a room that is `saved` with its `scan` still present only re-marks (`:658-664`). It never re-POSTs.
  - **A 400 today loses the scan:** the room becomes `failed`; only an interior-wall rejection is retried
    (`:726`, retries at `:713-737`).
  - Replay by `captureKey` returns the stored room and ignores the new body (`home-capture.service.ts:80-93`).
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
  - the guard's `HOME_FILES` is a hard list of three files (`:15`) and `BRIDGE_FUNCTIONS` a hard list (`:21`);
  - M9 `RoomCropGuardTests.py:9,31-37,119-134,136-170`: no crop, vote or depth tokens in `Home*` or `MultiRoomProbe*`
    files (`M9-1b-match-spec.md:204-213`: "Home crops are a later joint spec").
- **Each room comes back in its own frame** (`P3-1-results.md:50-56`). Placement comes from StructureBuilder
  (`:349-351`).
  - **Run-2 verdict** (`P3-1c-exterior-probe.md:196-206`, a desk check of the run-2 file; not in `P3-1-results.md`,
    which only has run 1): `sharedFrame: false`; over the 23 inputs `sessionReset` 18, `unknown` 2, `world` 1,
    `both` 1, `undetermined` 1. Every `captureSession.run` moves the ARKit origin to the device and keeps the heading
    (a translation-only reset; yaw continuity median 0.35 degrees).
  - So H1 (session reset, `P3-1b-probe-fixes.md:75-77`) is the main cause, and 5 of 23 rooms are not `sessionReset`.
  - **This spec does not assume a shared ARKit world frame across rooms.** Room-local, reset per room, is accepted by P3.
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
  - Capture input carries `visible` (P3 `room.dto.ts:490`), `capturedObjects` at most 150 (`:546`).
  - The room PATCH takes `capturedObjectVisibility` (`room.dto.ts:411-421`), **at most 50 entries per PATCH** (`:418`),
    applied by `withCapturedObjectVisibility` (`rooms.service.ts:389,1602-1617`). It sets `visible` only: it does not
    set `userCorrected`.
  - The editor acts only on visible objects (`CapturedObjectToolbar.tsx:32`).

## 1. Scope and phases
| Phase | Content | Branch | Gate |
|---|---|---|---|
| **0** | Same-day A/B measurement: a whole home session with the pipeline off, then on (§1.1) | a throwaway DEBUG branch cut from a **committed** head of P3's merged branch, with M9's detector, vote, depth, crop and colour files copied in (§1.2). It replaces P3's dev client on the owner's phone: scheduled with P3 | §1.1 bands |
| **P-1** | M9 + P3 on one integration branch | needed **before Phase 1 only** | builds and every guard passes |
| **1** | Per-room detections, votes and the detector block in production `HomeCaptureHost`, behind `ROOM_DETECTOR`. Detections are posted as hidden DETECTOR objects built by the seam of §4.5, never through `normalizeCapture` | integration | A1–A4, A9, and the production-host re-measure of §1.3 |
| **2** | MATCH crops and GEN photos, behind a new flag `HOME_OBJECT_CROPS`. **Required before any Phase 2 code: a Phase 2 server-side security spec** (`M9-2-phase2-server-security-spec.md`, §5.1) | integration | A5–A7 |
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
- The owner's iPhone 17 Pro, DEBUG dev client, unplugged. **Route: the route and room list of P3's run 1** (17 rooms,
  33 min, all storeys), which P3 offers for this purpose. Run 1's own numbers are not the baseline (it ran on another
  day and build).
- **The baseline is the same-day run OFF**, first (the probe with no consumers), then **run ON** (the pipeline at
  Phase 1+2 defaults, depth shadow off).
- **Caveat on route length.** Run 2's `serious` started at 1836 s (about 31 min). A 33 min route may end before
  `serious` in both runs, which leaves the thermal rows blind. If ON has not reached `serious` by the end of the route,
  the rows are judged on the onset of `fair`, battery and memory only, and the pair is repeated (order swapped) with
  both runs extended to at least 40 min by scanning the same extra rooms in the same order (a room list from P3: **[P]**).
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

Results go to `M9-2-phase0-results.md`, with the commit sha of the throwaway branch and of the P3 head it was cut from.

### 1.2 Phase 0 harness
- `MultiRoomProbeHost` is DEBUG-only. It already runs a detector tap per room, sampling thermal, memory and battery,
  and records frame verdicts (`MultiRoomProbeHost.swift:199-200,282-293,590,978,992-993`).
- **The branch is cut from a committed head** of `feature/p3-0-home-model` (no uncommitted state; the sha is recorded),
  so it can be rebuilt and P3's own client restored exactly.
- **It replaces P3's dev client on the owner's only phone.** Install and restore are scheduled with P3: a day slot for
  the two runs plus the cool-down (at least 45 min between them), and P3 reinstalls its own dev client afterwards.
  Nothing else of P3's runs on that phone in that slot.
- On the throwaway branch:
  - replace P3's `RoomDetector.swift` with M9's, and port `roomStats` / `ProbeDetectorRoomMarks` into the copy;
  - add M9's vote, depth, crop and colour files;
  - add the per-room reset of §2.2;
  - crops write to tmp and are discarded at each room's end, so nothing is committed or uploaded.
- The branch is never merged. M9's guard exception for `MultiRoomProbe*` exists only there.

### 1.3 Phase 1 exit: production-host re-measure
The Phase 0 probe has no uploader, no layout persistence and no preview, so its A/B does not cover the production host.
At the end of Phase 1 the same-day pair is run again, briefly, on the production `HomeCaptureHost` (about 10 rooms,
15 min, OFF then ON, the same cool-down):
- RoomPlan errors, rooms saved, merge RMS, restart gate and detector latency use the §1.1 bands as they are;
- peak memory and battery use are compared per minute; the thermal rows are information unless ON reaches `serious`
  earlier than OFF, which is a No-go for Phase 1 exit;
- a No-go row stops Phase 1 exit; the result goes into the Phase 1 results note.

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
    func roomStarted(index: Int, generation: Int, session: ARSession, orientation: UIInterfaceOrientation)  // at didStartWith; idempotent per generation
    func liveRoomUpdated(_ room: CapturedRoom)       // from the new didUpdate delegate method
    func endRoom(generation: Int, completion: @escaping @MainActor () -> Void)   // tap idle + frozen live room + snapshot, ≤ 3 s
    func commitRoom(index: Int, generation: Int, built: CapturedRoom, ownerKey: String, sessionId: String)  // off the main actor: fit, reseat, sidecars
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
  - **the end hook is the `.stopSession` action** (`HomeCaptureHost.swift:432-433`), not `finishRoom` alone: a room also
    ends through thermal critical, tracking failure, backgrounding, the stop watchdog and `restartTimeout`, and all of
    them pass that action. `pipeline?.endRoom` is called there; `finishRoom` (`:491`), `backgrounded` (`:387-394`) and
    `thermalChanged` (`:396-406`) need no hook of their own for room ends (`thermalChanged` still forwards the state
    for the ladder);
  - other `pipeline?.` calls: `.didStart` (`:550-557`, `roomStarted`), `saveRoom` success (`:608-634`, `commitRoom`),
    room lost or abandoned and `removeLastRoom` (`:530-548`, `discardRoom`), `tearDown`;
  - **the generation is the machine's `roomGeneration`** (`HomeCaptureMath.swift:417-454`), passed to every call. The
    pipeline ignores a call whose generation is older than the one it holds; `roomStarted` is idempotent for the same
    generation (the restart path can report `didStartWith` twice);
  - `commitRoom` and every sidecar write run **off the main actor**; only the completion that sets `final` or the
    `detector` state hops back.
- `CapturedRoomData` still feeds only `RoomBuilder` (the guard `test_captured_room_data_only_feeds_room_builder` holds).

### 2.2 Per-room lifecycle
- **`roomStarted`, at `didStartWith`** (as the probe starts its tap at `MultiRoomProbeHost.swift:992-993`), not at
  `run`:
  - adopt the machine's room **generation** (above);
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
- **`commitRoom`, after the room file is written** (and `saveRoom` writes `detector: "pending"` into the room file in
  the same write when a pipeline exists, `"none"` otherwise):
  - join the snapshot (else `SNAPSHOT_LATE`, as `RoomCaptureHost.swift:495-498`);
  - fit and reseat (§3.3);
  - write the two sidecars (§4.1);
  - set the room file's `detector` to `committed`, `late` or `failed` with one locked compare-and-set (§4.1);
  - commit the crops (Phase 2).
- **`final` waits for the detector commit (S2).** `finalizeLastRoom` (`:651-662`) is changed:
  - a room whose `detector` is `pending` is not made `final`; the host remembers "finalise requested" for it;
  - when the commit sets a terminal `detector` state it also sets `final: true` in the same `updateRoom` write if
    finalisation was requested;
  - the session end (`finishEnd`) keeps the order the guard asserts (`HomeCaptureReleaseGuardTests.py:128,162`). The
    pending commits are joined inside the existing 15 s finish watchdog (`:758-760`); at the watchdog every room still
    `pending` gets `detector: failed` (`COMMIT_TIMEOUT`) and `final: true`, and a late commit result is discarded by the
    compare-and-set (it applies only while the state is still `pending`).
- **Clusters are reset per room, never carried over.** Phase 0's frame verdict decides whether a later spec may
  revisit that.
- **Between rooms, in corridors and on stairs,** nothing is sampled: the tap runs only while scanning
  (`RoomFrameTap.swift:142`).
  - A staircase scanned as a room (chip `stairs`, known after the build, `HomeCaptureHost.swift:613-616`) keeps its
    detections at tier `low`: ceiling heuristics fail on 5.3–5.5 m walls (`P3-1-results.md:65-68`).
- **Removal and loss:** `discardRoom` deletes that room's two sidecars and its crop folder. A room already uploaded is purged on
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
Everything stays **room-local**. This matches the run-2 verdict of §0 (`sharedFrame: false`, 18 of 23 rooms
`sessionReset`) and P3's acceptance of "room-local, reset per room":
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
  - GEN metadata keeps the built frame, `meta.frame` (`objectCropUpload.ts:132-148`) and the polygon origin the
    uploader already holds: the ledger's `room.origin` (`homeUploader.ts:687-690`, the polygon minimum x/z).
  - **There is no `captureAnchor` on `RoomView`.** It exists only as `HomeSpace.captureAnchorX/Z` in the database; the
    crop code must not expect it in a room response.
- **Home re-fits** (StructureBuilder, the layout PUT) change only the `HomeSpace` placement. They never change room
  documents, crops or sidecars. A consumer that needs home-frame poses computes them on the server at read time.

## 4. Storage and upload
### 4.1 Per-room sidecars and crops
Two sidecars per room, because the bridge can read any file whose name `isHomeCaptureFileName` accepts
(`HomeCaptureStore.swift:36-38,176`) and JS must never see camera poses:
- **`detector-<i>.json`, native only.** Not added to `isHomeCaptureFileName`, so `readHomeCaptureFile` cannot reach it.
  Content: poses (≤ 1 500 rows), intrinsics, depth-derived scalars, live objects and walls, votes, clusters, the full
  `detector` block (under 1 MB, `RoomDetectorMath.swift:859-860`). Written once by `commitRoom`; no JS writer.
- **`marks-<i>.json`, JS-readable.** The name is added to `isHomeCaptureFileName` (the regex gains `marks-<0..999>`).
  Content: `{version:1, index, generation, state: committed|late|failed|off, fit, marks[], crops?}`.
  - `marks` use the raw-scan v2 format (`normalizeCapture.ts:390-492`); they feed the seam of §4.5 only.
  - `crops` holds the pairs (§4.2). Small: no poses.
- **Writes (S1).** Both the host's commit and the bridge's pairs write touch `marks-<i>.json`, so every write goes through
  a new `HomeCaptureStore` function with the store lock and a read-modify-write like `updateRoom`
  (`HomeCaptureStore.swift:261`): `updateMarks(owner, session, index, fields)`. `marks[]` is set once at commit and is
  immutable afterwards; the pairs write may only add `crops`. The store's private `write` (`:184`, atomic,
  `completeUntilFirstUserAuthentication`) is reused; no second write path exists. Retention (14 days), consent purge
  and the backup exclusion of the session folder apply (`prepare`, `:139-144`).
- **The room file** gets one field, `detector: pending|committed|late|failed|none` (§2.2). It is written through
  `updateRoom` under the same lock.
- **Crop JPEGs (Phase 2) live under the session folder (B3):** `<session>/crops/<i>/<processedId>/…`.
  - Because they are inside the session folder, `prune` (`HomeCaptureStore.swift:379-398`), `delete` (`:335`),
    `deleteAll` (`:346`) and the backup exclusion of the session folder reach them with no new sweep. The earlier
    separate root `home-object-crops/` is dropped; the old root cannot be reused either
    (`RoomScanStore.prune` sweeps any `object-crops/<owner>/<scanId>` without a raw scan, `RoomScanStore.swift:286-299`).
  - `Home*` files must not name `RoomCrop*` (guard, §5.3). So `HomeCaptureStore` gets one function,
    `cropsFolder(owner, session, index) -> URL` (contained, created with `prepare`), and the M9 `RoomCropStore` writes
    JPEGs into the URL it is given. The Home file names no crop symbol.
  - Files keep `.complete` protection, so a room committed while the phone is locked loses its crops
    (`commitFailed: locked`); its detections survive.
- **The session folder** is deleted only when every room and its crop state are terminal (an extension of P3-2 §3.3;
  `roomTerminal`, `homeUploader.ts:409`, must include the crop state, §4.2). Retention stays 14 days.

### 4.2 Upload: post at once, pair in the same step, join the sidecar at crop time
- **No wait, and a detection never fails a room (B2).**
  - A final room is posted as soon as the uploader reaches it (unchanged). The uploader gate stays
    `!file.final && entry.active -> wait` (`homeUploader.ts:668`), with one addition: a room whose `detector` is `pending`
    while the host is active waits; in an inactive session (the app was killed) `pending` counts as `none`.
  - If `marks-<i>.json` is `committed` or `late` at that moment, the uploader calls the seam (§4.5) with the marks and
    `meta.frame`, and `buildCapturePayload` appends the resulting hidden DETECTOR objects. Otherwise the room is posted
    without them and the miss is counted (`marksMissedPost`). It should be rare: `final` now waits for the commit (§2.2).
  - **Building detections is inside a try/catch of its own.** Any error there posts the room without detections and
    records `detections: {included: 0, reason: 'BUILD_ERROR'}`. It never sets `room.state = 'failed'`.
  - **First fallback on a 400:** if the body carried detections (n > 0) and the POST fails with a 400 `ApiError`, the
    uploader rebuilds the payload with no detections, posts again, and records
    `detections: {included: 0, reason: 'API_400', code}`. Only after that retry do the existing interior-wall retries
    (`:726`) and the usual failure paths run, on the stripped body. A detection can therefore never lose a scan
    (today a 400 marks the room `failed`, `:713-737`).
- **Ledger note before the POST (S4).** The ledger room entry gets `detections: {included: n, reason?}`, written
  (`save()`) before the first POST and updated before a retry. A replay returns the stored room and ignores bodies
  (`home-capture.service.ts:80-93`), so recovery needs to know what the first POST carried.
- **Write order per room** (it replaces `:776-790` for flagged accounts):
  1. POST, as today.
  2. **Pairs:** `pairSavedObjects(sent, result.room.document)` (`objectCropUpload.ts:82-95`). **`sent` is the list after
     `buildCapturePayload`**, i.e. `body.capturedObjects` of the POST that succeeded (RoomPlan objects, the appended
     detections, or none after a fallback), so RoomPlan and `det:` GEN photos pair in one pass. The native call
     `writeHomeCropPairs(owner, session, index, {roomId, pairs, anchor, frame})` writes them into `marks-<i>.json`
     through `updateMarks`. `anchor` is the ledger's `room.origin`. Pairs are not put in the ledger: about 12 kB per room
     would push 20 rooms against the 256 kB ledger cap.
  3. Ledger `saved` (`:776-788`), now with `crops: 'pending' | 'unpaired' | 'off'`.
  4. `markHomeCaptureUploaded` (`:789`).
- **Recovery, by where the app was killed:**
  - **After 1, before 3:** the ledger is still `pending`. The replay POST with the same `captureKey` returns the same
    document, and steps 2–4 repeat; `sent` is rebuilt from the scan and the ledger's `detections.included`.
  - **After 3, pairs missing or step 2 failed:** the new `unpaired` branch goes **inside the existing
    `saved && file.scan && !file.uploaded` block** (`:658-664`), **before** the `markHomeCaptureUploaded` call there:
    for `crops = 'unpaired'` it rebuilds `sent` from the scan with the same deterministic payload builder and the
    ledger's `detections.included` (the marks are immutable, so the same list results), `GET /rooms/:roomId`, pairs,
    writes, then marks.
  - **After 3 and 4 (scan already gone) and pairs missing:** `crops = 'failed'` (`PAIRS_LOST`). No guessing.
  - A pairing count or category mismatch pairs nothing, as today (`objectCropUpload.ts:88-91`), and sets
    `crops = 'failed'` (`PAIR_MISMATCH`).
  - **The mismatch rate on home POSTs is measured**: a counter in the ledger and the Phase 1 results.
- **Other ledger interactions (S4):**
  - **`HOME_NOT_FOUND` reset** (`reset()`, the loop that flips `saved` rooms to `deleted`, `:558`): those rooms' crop state
    becomes `off` and their local crops are deleted (the rooms are gone on the server).
  - **`roomTerminal`** (`:409`) and the final delete of the session folder include the crop state: a room is terminal
    only when its crops are `done`, `off` or `failed`-and-dismissed.
  - **No race with the layout PUT:** the layout PUT touches placements, connections, levels and stair seeds only, never
    objects, pairs or crops.
  - **The crop job starts only after the session has ended** (not while the host is active), so it cannot compete with
    the room queue and the thermal budget during scanning.
- **The crop job (Phase 2)** reads the pairs from `marks-<i>.json` and runs MATCH (any network) and GEN (Wi-Fi only; a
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
| **(a) First POST: hidden DETECTOR objects (`visible: false`, `source: DETECTOR`); accept = room PATCH `capturedObjectVisibility`** | one pass (in `sent`) | none: `visible` and the visibility PATCH exist (`room.dto.ts:411-421,490`) | hidden; one tap shows each, also from the existing room screen | a hidden DETECTOR object is not distinguishable from one the user hid; the visibility PATCH does not set `userCorrected` (`rooms.service.ts:1602-1617`), so "unreviewed" lives in the ledger (below); counts against the 150-object cap; the PATCH takes 50 ids at most (`room.dto.ts:418`) |
| (b) A separate `suggestions` field on the room | a second id space | additive schema plus a review API | invisible | most new surface; GEN must be re-keyed on accept |
| (c) Auto-add as visible objects (test accounts) | one pass | none | visible at once, wrong ones too | the owner rule "never auto-change; suggestions need approval" (AI window) argues against it |
| (d) New `POST /rooms/:id/captured-objects` on accept | GEN after accept, a second pass | a new endpoint | nothing until review | rev 1's choice; the most latency and code |

- **Owner decision 2026-11-10: (c), visible** (see the decisions block at the top). The analysis below is rev 3's and is kept
  for the record; rev 4 rewrites this section.
- **Rev 3 chose (a).** It is the only option that needs no API or schema change, pairs crops in one pass, and survives
  with no Phase 3: the user can already show an object.
- The rule "suggestions need approval" holds, because nothing becomes visible without a tap.
- **Where "unreviewed" lives (S5).**
  - The truth about what is hidden is the room document: a DETECTOR object with `visible: false`. The Phase 3 list is built from
    that, so it stays correct with no local state.
  - Whether the user has looked at a room's detections ("new" badge) is a ledger field per room,
    `detectionsReviewed: boolean`, set when the user opens that room's detection list. It is phone-only and goes with the
    session (14-day retention); after that, or on another phone, the list shows no badge but every hidden DETECTOR object.
  - A server field (or the PATCH setting `userCorrected`) is a later option, not needed for test accounts.
  - "Göster" for more than 50 objects sends several PATCHes of at most 50 ids, in order, and a failure leaves the rest hidden.
- Phase 3 adds a home-level "Göster/Gizle" list.
- To verify in Phase 1:
  - the capture report and 61-H checks ignore hidden objects (`rooms.service.ts:685`);
  - detections survive `buildCapturePayload` through the seam of §4.5 (not `normalizeCapture`), only for flagged accounts.

### 4.5 The detection seam (B1)
**Detections must not go through `normalizeCapture`.** A merged mark becomes `source: 'MANUAL', visible: true`
(`normalizeCapture.ts:523-526`); door and window marks create openings (`:474-507`); the objects enter the 150 slice and
feed `deriveRoomStructure` (`flow.ts:69-75`), so a detected cabinet could become a bulkhead or a column. Instead:
- **P3 owns the merged `buildCapturePayload`** (`flow.ts`). M9 hands over DETECTOR objects through a separate seam and
  does not edit that function. The only P3 change is one optional input and one append.
- **M9 owns one new JS file, `apps/mobile/src/capture/detectorSeam.ts`**, with these types and one function:
  ```ts
  /** A CapturedObjectInputDto of source DETECTOR (apps/api room.dto.ts:467): no null and no undefined keys. */
  export interface DetectorObjectInput {
    category: string;                 // a capture key, /^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/, length 1..40, lower case
    source: 'DETECTOR';
    anchor?: AnchorType;              // omitted when unknown, never null
    width: number; depth: number;     // clamped to 0.05..10
    height: number;                   // clamped to 0.01..10
    position: { x: number; y: number; z: number };   // finite, in the posted polygon frame
    rotationY: number;                // finite
    visible: false;
    userCorrected: false;
    colorHex?: string;                // only when /^#[0-9a-f]{6}$/
  }
  export interface DetectorSeamInput {
    marks: readonly RawMarkV2[];      // from marks-<i>.json (§4.1)
    frame: { rotation: number; minX: number; minZ: number; floorY: number };  // meta.frame (normalizeCapture.ts:656)
    floorPolygon: readonly [number, number][];
    ceilingHeight: number;
    limit: number;                    // an upper bound (150); buildCapturePayload slices to 150 - RoomPlan count
  }
  export interface DetectorSeamResult {
    objects: DetectorObjectInput[];   // at most `limit`
    dropped: { openingKey: number; outside: number; invalid: number; overLimit: number };
  }
  export function buildDetectorObjects(input: DetectorSeamInput): DetectorSeamResult;
  ```
- **`buildDetectorObjects`:**
  - projects each mark with `meta.frame` (the same rotation, `minX`, `minZ` as `project`, `normalizeCapture.ts:259-262`)
    and uses `markSize` and `pickableCaptureKey` from `markDefaults.ts`;
  - **skips `openings.*` keys** (`dropped.openingKey`): detections never create or change an opening;
  - drops a point outside the polygon (`dropped.outside`) instead of nudging it inside; drops non-finite values
    (`dropped.invalid`);
  - clamps sizes to the DTO bounds, omits every null or undefined field, and sets `visible: false`, `userCorrected: false`;
  - returns at most `limit`, highest confidence first (`dropped.overLimit` counts the rest); a pure, deterministic
    function (same input, same order), because recovery rebuilds `sent` from it (§4.2).
- **P3's change to `buildCapturePayload`:** `CapturePayloadState` gains `detections?: readonly DetectorObjectInput[]`.
  After `remaining` is computed (`flow.ts:74-75`) and before the payload object (`:78-87`), the function appends
  `detections.slice(0, 150 - remaining.length)` after `remaining`. They are not given to `deriveRoomStructure` (which
  sees `state.input` only, `:69`), so a detection can never become a structure, a ceiling area or a level source. The
  result gains `detectionsIncluded: number`. The uploader passes `detections` only for flagged accounts with a committed
  `marks-<i>.json`; the seam is called with `limit = 150` and the append in `buildCapturePayload` does the final
  slicing against the real RoomPlan count, so the 150 cap is enforced in one place (P3's function).
- **Tests:** a seam table test (bounds, nulls, opening keys, polygon, the limit, determinism); a
  `buildCapturePayload` test (RoomPlan objects first, the 150 cap, no structure derived from a detection); the existing
  `normalizeCapture` tests unchanged (nothing in it changes).

### 4.6 Surface suggestions per room (added 2026-11-10 from M9-1f rev 2)
In home capture, each room's detector snapshot also yields `surfaceSuggestions`
(M9-1f §3). They are stored per room in the home-capture sidecar/ledger next to that room's detections, under the room's id. Each item
keeps its `clusterId`, which must stay stable across the room commit and the processed-id mapping (like `det:<clusterId>` detections).
They are not posted to the room document. The home review shows the M9-1f "Masa/raf üstü" card per room. Class picks are handed to the
editor of that room's design through the M9-1f one-shot `placePending` message, and land in the shared pending-placements tray
(`source: 'home'`). Lane crops follow `HOME_OBJECT_CROPS` + OBJECT_PHOTOS and the M9-1f §4 rules (never uploaded, purged with the
home's scan). The Q-O1 "visible" rule does not apply to them: they have no box.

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
- **Phase 2 server security spec (required deliverable, before any Phase 2 code):** `M9-2-phase2-server-security-spec.md`,
  written by M9, reviewed by the security reviewer and P3. It decides and tests at least:
  - the flag re-check on **every** crop call (PUT, list, delete), not at login or session start;
  - crop retention versus room retention (today 30 days for crops, `object-crops.ts`, against a room's lifetime);
  - the purge when `ROOM_DETECTOR` or `HOME_OBJECT_CROPS` is removed from an account (when, by what job, and how it is
    proven);
  - who can read a crop (owner only), key layout, signed-URL lifetime, size and count limits per room and per home;
  - the home-level purge path given that there is no `DELETE /homes/:id`;
  - what DETECTOR geometry the server accepts from an unflagged account (it is plain geometry today, §5.2).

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
- **`HomeCaptureReleaseGuardTests.py`: the forbidden list is unchanged**, with these changes (S7):
  - `HOME_FILES` (`:15`, a hard list of three) becomes a glob `Home*.swift`, so every Home file is covered;
  - every new bridge function (`writeHomeCropPairs`, the marks read, `cropsFolder` if bridged) is added to
    `BRIDGE_FUNCTIONS` (`:21`), so the "registered outside DEBUG and validates" test covers it;
  - `writeSidecar` / `updateMarks` reuse the private `write` of `HomeCaptureStore.swift:184` (no second write path);
  - the guard changes are made with negative self-tests, as `test_guard_detects_violations`.
  New tests:
  - **(a)** `Home*` files name exactly two M9 symbols, `HomeRoomPipeline` and `RoomCapturePipelineFactory`. Any other
    `Room*Detector|RoomCrop*|RoomFrameTap|RoomColorSampler|LiveRoomMailbox` token fails the test.
  - **(b)** The factory is called once, and only behind the detector option; every call is `pipeline?.`.
  - **(c)** the sidecar writers accept only `detector-<i>.json` and `marks-<i>.json`, through the store's single atomic
    `completeUntilFirstUserAuthentication` write; no Home file names a `RoomCrop*` symbol.
  - **(d)** The header comment (`HomeCaptureHost.swift:13-15`) is rewritten. It must name the pipeline, the sidecar,
    the flags and the test-account exception. P3-2 §3.3 "CON-12: geometry JSON only" (`P3-2-multi-room-capture.md:244-247`)
    gets the same amendment, and it also states that camera poses (the native-only `detector-<i>.json`) stay on the phone
    for the 14-day retention for flagged test accounts.
- **Frame-reader allowlist** (new, shared guard; **it is the real control**, because the symbol lists in Home files are
  only a backstop): only these files may name `capturedImage`, `CVPixelBuffer`,
  `sceneDepth` or `smoothedSceneDepth`:
  - today: `RoomFrameTap.swift`, `RoomDetector.swift`, `RoomDetectorInput.swift`, `RoomColorSampler.swift`,
    `RoomCropRecorder.swift`, `RoomDepthCopy.swift`, `RoomFrameProbe.swift` (DEBUG);
  - on P3: `LevelProbeMath.swift` as well.
  - `RoomCapturePipeline.swift` is **not** on the list.
  - Any addition is a reviewed guard change.
- **M9 `RoomCropGuardTests.py`:**
  - The recorder may be constructed only in `RoomCaptureHost.swift` and `RoomCapturePipeline.swift`, each after the
    mode guard; in the pipeline, also after `guard options.crops`.
  - The pipeline writes JSON only through the store's sidecar writers and JPEGs only through `RoomCropStore` into the URL
    `HomeCaptureStore.cropsFolder` returns (`<session>/crops/<i>/`).
  - `MultiRoomProbe*` stays forbidden on the integration branch.
- **Jest:** with the flag off, there is no sidecar read, no pairs call and no crop PUT, and no detection is posted.

### 5.4 Release and TestFlight builds (owner decision, Q-O6)
Today P3 gates the detector on `__DEV__` (`capture.ts:38,49,55`; home capture itself is on in dev, or with
`EXPO_PUBLIC_HOME_CAPTURE=1`, `homeCapture.ts:143`), and `DetectorReleaseGuard.sh` fails a Release build when the private
model is configured or present in the bundle. So **a flagged test account on a Release or TestFlight build gets no home
detector**; only dev clients do. Options:
| Option | What changes | Cost and risk |
|---|---|---|
| **A. Dev client only** | nothing | testers need a dev client (the owner's phone today); no new risk |
| B. A separate internal build configuration (for example `ReleaseInternal`) that may bundle the model; the App Store configuration keeps the guard | a new Xcode configuration, the guard and its tests changed to allow it for that configuration only, a `__DEV__`-independent JS gate (flag plus build constant) | the model ships to TestFlight testers inside the binary (licence and weights exposure); one more configuration to keep clean |
| C. Download the model at runtime for flagged accounts (private bucket, checksum, flag re-check on each download) | server endpoint, download and verify code, cache purge on flag removal | no weights in any binary; the most new surface; needs the Phase 2-style security spec |
**Recommendation: A through Phase 1 and the Phase 0 runs** (the owner's own dev client, as P3's probe already is).
**Decide B or C before any tester other than the owner gets the home detector**, and not later than Phase 2 (a purge and
retention story is needed anyway). B is cheaper; C is the cleaner privacy answer.

## 6. Colours and the level candidate
- **`saveColors: false`: M9 + P3, Phase 1, flagged accounts.**
  - The colour sampler rides the pipeline. Colours go into the room's `scan` through a P3 `updateRoom` field merge
    before `final`.
  - The uploader passes `saveColors: true` when the scan has colours.
  - For all accounts, see Q-O2: it needs the tap in every home scan. Owner of that change: P3.
- **`level: null`: P3/LV own it** (`LV-00-plan.md:115-116`). This spec only stays compatible with it.

## 7. Privacy and security
- **Who:** test accounts with `ROOM_DETECTOR`; photos only with `HOME_OBJECT_CROPS` as well. Which builds: §5.4.
- **What the server can and cannot enforce.** Crop endpoints are server-gated. DETECTOR geometry is not: it is plain
  geometry accepted from any client (§5.2). An unflagged account's images cannot leave the phone except by client trust.
  Phase 2's server side has its own security spec (§5.1).
- **Where:**
  - Server: private bucket under `u/<user>/rooms/<room>/crops/` (`object-crops.ts:29-31`), 30-day retention, purged on
    room delete, last-room home delete, flag removal, account deletion and by script.
  - Phone: 14-day retention; the consent purge `deleteAll` and `delete` (`HomeCaptureStore.swift:335-398`) remove crops
    because they live in the session folder (`<session>/crops/`); no backup (the folder's exclusion).
- **Persisted per room (the O13 answer: allowed for test accounts, consent v4 before customers):**
  - `detector-<i>.json`, **on the phone only and native-only** (JS cannot read it): poses (≤ 1 500 rows), intrinsics,
    depth-derived scalars, live objects and walls, votes, clusters. It stays for the 14-day retention, which is why P3-2
    §3.3 is amended (§5.3). `marks-<i>.json` (marks and pairs, no poses) is the JS-readable one.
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
  2. The flags are re-read server-side on every crop call; removing a flag purges crops (specified in the Phase 2 security
     spec of §5.1, which is reviewed first).
  3. The guards of §5.3, including the frame-reader allowlist.
  4. Sidecar names and paths are validated and contained; crop paths are owner-hashed and UUID-checked.
  5. Purge completeness:
     - "Son odayı sil" after upload;
     - room delete, and last-room home delete;
     - consent withdrawal and retention;
     - the crop folder under each session folder, and the ledger reset (`HOME_NOT_FOUND`) path.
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
| Hidden detections mistaken for user-hidden objects | the room document's hidden DETECTOR objects drive the Phase 3 list; the "new" badge is a ledger flag (§4.4); `userCorrected` is not used |
| A detection loses a scan (400) | detections are built in a try/catch and the first fallback on a 400 retries without them (§4.2) |
| `final` posts a room before the detector commit | `detector: pending` blocks `final` and the upload while the host is active (§2.2) |
| A `Home*` file reads a pose or a crop | native-only pose file, the `Home*.swift` glob guard, the frame-reader allowlist (§5.3) |
| Detector unavailable on Release builds | `__DEV__` gate and the Release guard stay; Q-O6 |
| Disk and Wi-Fi volume of 17–22 rooms of GEN | 40 MB per room; session budget [P]; GEN goes first in the ladder |
| Incidental people or documents in crops | notice, delete, consent v4 text; customers blocked |

### 8.2 Questions for the owner (6): all answered 2026-11-10, see the decisions block at the top
- **Q-O1** Option (a): detections arrive in the editor **hidden**, and you show each with one tap (later from a home
  list). Agreed, instead of auto-visible?
- **Q-O2** Colours in home capture: test accounts only, or all accounts if Phase 0 shows that the tap plus colours is
  cheap (the camera image is read in memory, never stored)?
- **Q-O3** The photo budget per home on the phone and on Wi-Fi, to be proposed from Phase 0. Is a ceiling of about
  400 MB acceptable?
- **Q-O4** The A/B bands of §1.1, and the repeat rule.
- **Q-O5** A "share home scan data" export of the sidecars (with the trajectory) for test accounts? Default: no.
- **Q-O6** (new) The detector is `__DEV__`-gated and the Release guard rejects the model, so flagged test accounts on
  Release or TestFlight builds get no home detector. Options in §5.4: A dev client only (recommended through Phase 1),
  B an internal build configuration that may bundle the model, C a runtime model download. Which, and when?

### 8.3 P3 window: agreed on 2026-11-10, and what is still open
**Agreed with P3 on 2026-11-10** (review `P3-review-of-M9-2-home-capture-detector.md`):
- the frame verdict: room-local, reset per room (`P3-1c-exterior-probe.md:196-206`);
- the `didUpdate` method, the `.stopSession` hook, the sidecar and the folder rule, with S1–S3 and S6 (§2, §4.1);
- the uploader order, `unpaired`, hidden detections, with B1, B2, S3 and S4 (§4.2, §4.5);
- P3 owns the merged `buildCapturePayload`; M9 hands over through the seam of §4.5;
- the throwaway probe branch and the same-day baseline, on the conditions of S7 (§1.2).

**Still open with P3:**
- the slot for Phase 0 on the owner's phone, and P3 re-installing its dev client afterwards (§1.2);
- P3 sends the route and room list of run 1 (and, if needed, extra rooms to reach 40 min, §1.1);
- P3 confirms the seam types of §4.5 (the optional `detections` input and the append in `buildCapturePayload`) and the
  `isHomeCaptureFileName` regex change for `marks-<i>.json`;
- the guard changes of §5.3 and the P3-2 §3.3 amendment text.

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
  consent withdrawal, retention or a flag removal; local crops under `<session>/crops/` go with `prune`, `delete`,
  `deleteAll` and a `HOME_NOT_FOUND` reset.
- **A8, review:** "Göster" makes a detection visible in the editor, and its GEN photos are already paired; more than 50
  objects take several PATCHes.
- **A9, a detection never fails a room (B2, B1):**
  - with detections that the API rejects with a 400 (fault injection), the room is saved without them, the ledger
    records `API_400`, and the room never becomes `failed` because of detections;
  - an error inside `buildDetectorObjects` posts the room without detections (`BUILD_ERROR`);
  - no detection becomes an opening, a structure, a ceiling area or a level source;
  - the detections are appended after the RoomPlan objects and never push the total above 150.
- **A10, `final` and commit (S2):** a room is never posted while its `detector` is `pending` in an active session, and a
  killed commit ends as `failed`/`none` with the room still posted.

### 8.5 Test plan
- **Host tests** (`modules/capabilities/tests/run-host-tests.sh`):
  - `beginRoom` keeps the model and clears per-room state;
  - mailbox generations, and frames dropped before the first live update;
  - the slot swap;
  - the ownership polygon and the wall-side tie;
  - the `outside` counters;
  - the 3-level ladder as a table test (with no time-at-fair trigger);
  - the sidecars are bounded and finite; `marks-<i>.json` read-modify-write under the lock (concurrent commit and pairs
    write); the compare-and-set of `detector` (`pending` only);
  - the crop folder under the session folder is removed by `prune`, `delete` and `deleteAll`;
  - the hook at `.stopSession` for each end cause (thermal, tracking, background, watchdog, `restartTimeout`), and
    `roomStarted` idempotence.
- **Python guards:** §5.3 (the `Home*.swift` glob, `BRIDGE_FUNCTIONS`, the frame-reader allowlist, the native-only pose
  file not in `isHomeCaptureFileName`), with negative self-tests.
- **Jest:**
  - write order 1–4, plus a kill after each step: a replay POST; `unpaired` → GET and pair; scan gone →
    `PAIRS_LOST`;
  - the mismatch path;
  - post with no wait, and `marksMissedPost`; `detector: pending` waits in an active session;
  - a 400 with detections retries without them and records `API_400`; a seam error posts without detections;
  - the ledger `detections` note is written before the POST, and recovery rebuilds `sent` from it;
  - `unpaired` is handled inside the `saved && scan && !uploaded` block, before the mark; a `HOME_NOT_FOUND` reset turns
    crops `off`;
  - hidden detections posted only when flagged;
  - Wi-Fi-only GEN;
  - flag off means no calls.
- **API e2e** (M9 `keyif_m9_e2e`, P3 `keyif_roomplan_e2e`):
  - hidden DETECTOR objects in a home POST (with the null-free, clamped shape of §4.5);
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
| Phase 0 throwaway branch (from a committed P3 head), harness, A/B runs, results doc; slot agreed with P3 | M | M9 (wiring, analysis); owner runs | P3 |
| P-1 integration (both branches now on origin/main; conflicts in `RoomDetector.swift`, `flow.ts`, guard tests, `CapabilitiesModule.swift`; the count is re-checked at that time) | M | M9 (detector side) + P3 (home side) | both |
| Phase 1: pipeline, `beginRoom`, mailbox generation, reseat extraction, `detector-<i>.json`, ladder | L | M9 | P3, security |
| Phase 1: the seam `detectorSeam.ts` and its tests (§4.5) | S | M9 | P3 |
| Phase 1: host hooks at `.stopSession`, `didUpdate`, `updateMarks`/`marks-<i>.json`, `final`/`detector` state, uploader order, ledger note, 400 fallback, `buildCapturePayload` append, colours | M | P3 | M9 |
| Phase 1 exit: production-host re-measure (§1.3) | S | owner runs; M9 analysis | P3 |
| **Phase 2 server security spec** (required before Phase 2 code, §5.1) | S | M9 | security, P3 |
| Phase 2: `<session>/crops` folder function, pairs bridge, crop job, `HOME_OBJECT_CROPS` gate and migration, `roomTerminal` with crop state | L | M9; P3 (ledger, session-folder rule) | security |
| Phase 3: home "Göster/Gizle" list, crop state; duplicate hints [P] | S–M | P3 (UI); M9 (review) | web |
| Total | L–XL | | |
