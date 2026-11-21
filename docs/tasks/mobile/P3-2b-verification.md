# P3-2b — verification (native home capture)

Spec: [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md) rev 3, owner decisions §10, review fixes §11.
Date: 2026-10-30. Branch `feature/p3-0-home-model`. Nothing is committed, nothing is installed on the phone, and no
`pod install` was run. The iOS/RoomPlan and privacy reviews both returned APPROVE WITH CHANGES; every fix is applied
(see "Review fixes" below).

*Update 2026-11-10: committed in `7e0d28c3` (2026-10-30).*

## Files
New, production (not DEBUG), in `apps/mobile/modules/capabilities/ios/`:
- `HomeCaptureHost.swift`: `HomeCaptureHost` (scanner) and `HomeCapturePresenter` (camera permission, scene
  activation, full-screen modal, 2 s settle). Copied from the probe and trimmed. The sampler, battery, memory, door
  residuals, loop closure, scale test, `presentFallback`, run document and detector are all gone. Added: chips with
  pre-selection, "Kat değiştir" (+1/−1 action sheet), "Son odayı sil", a thermal observer, the 20-room banner, and
  StructureBuilder after each room with gauged `layout.json`.
- `HomeCaptureMath.swift` (Foundation only):
  - matching: `homeCaptureFitRooms`;
  - the frame gauge: `homeCaptureGauge`, plus `homeCaptureCompose` and `homeCaptureTransformWalls`;
  - `HomeCaptureLayout`: anchor, datum, placements, storey floors and the `layout.json` shape;
  - the chips;
  - the pure `HomeCapturePhaseMachine` (events → actions).
- `HomeCaptureStore.swift`:
  - the pending store and the bridge validation helpers;
  - `Application Support/home-captures/<sha256(ownerKey)>/<sessionId>/`, excluded from backup;
  - `FileProtectionType.completeUntilFirstUserAuthentication` on folders, and
    `[.atomic, .completeFileProtectionUntilFirstUserAuthentication]` on every write (privacy review P2);
  - 14-day retention, with a +1 day future grace;
  - an active session is never pruned or deleted.

Changed:
- `CaptureUtilities.swift`: `CapabilityOperation.homeCapture`, outside `#if DEBUG`.
- `CapabilitiesModule.swift`:
  - the six bridge functions and two events next to `startCapture`;
  - home-capture pruning in `OnCreate`;
  - `homeCapture?.interrupt()` in `OnDestroy`.
  The detector variables, the DEBUG block and `startCapture` are untouched.

Tests: `tests/HomeCaptureTests.swift` and `tests/HomeCaptureReleaseGuardTests.py`.

Not touched: `apps/api`, `packages/api-client`, `apps/mobile/src`, `MultiRoomProbe*`, `RoomCaptureHost.swift`,
`RoomCaptureSerializer.swift` and the Pods.

## Bridge contract (for P3-2c)
`startHomeCapture(labels: Record<string,string>, options: {ownerKey, sessionId, homeName})`
- **Rejects before a session starts:**
  - `INVALID_ARGUMENT`: bad owner key, non-canonical UUID, a name that is not 1–80 characters or has control
    characters, or a session id already on disk;
  - `BUSY`, `UNSUPPORTED`, `CAMERA_DENIED`, `INTERRUPTED`;
  - `STORAGE_FAILED`: `session.json` could not be written.
- **Resolves** once `session.json` exists: `{sessionId, rooms: <live room count>, endReason}`. `endReason` is one of:
  - `finished`, `background`, `restartFailed`, `trackingFailure`;
  - `deviceTooHot`: RoomPlan's error;
  - `thermal`: `.critical` caused an automatic "Evi bitir";
  - `interrupted`: JS teardown or an unexpected dismissal.

**Events** (nudges only; the files are the truth):
- `onHomeCaptureRoom {sessionId, index}` fires on every room-file write: built, chip change, final, removed;
- `onHomeCaptureLayout {sessionId, revision}`.

**File functions** run on Expo's default queue. Errors are `INVALID_ARGUMENT`, `NOT_FOUND`, `BUSY` and
`STORAGE_FAILED`.
- `listHomeCaptures(ownerKey)` → `[{sessionId, startedAt, homeName, end, rooms, pendingRooms, removedRooms,
  uploadedRooms, layoutRevision, hasLedger, active}]`, newest first.
- `readHomeCaptureFile(ownerKey, sessionId, name)` → the JSON **text**, or `null` when the session exists but the file
  does not. `name` must match `^(room-(0|[1-9][0-9]{0,2})|layout|session|upload)\.json$`.
- `writeHomeCaptureLedger(ownerKey, sessionId, json: string)` takes a JSON object of at most 256 kB.
- `markHomeCaptureUploaded(ownerKey, sessionId, index: number, {homeId, roomId, spaceId})`:
  - the index is an integer 0–999 and the ids are UUIDs;
  - it leaves the tombstone `{version, index, captureKey, uploaded: true, final: true, removed?, homeId, roomId,
    spaceId}`. The ids are lowercase.
- `deleteHomeCapture(ownerKey, sessionId)` returns `BUSY` for the session being scanned.
- `deleteAllHomeCaptures(ownerKey, beforeEpochMs?: number)`: the consent-withdrawal purge. It **interrupts** a running
  scan first (which resolves `startHomeCapture` with `endReason: "interrupted"`), then deletes the owner's sessions
  (all, or those started before `beforeEpochMs`). A session still active is marked and deleted the moment the host
  releases it, so nothing is left on disk. Rejects `STORAGE_FAILED` if any folder cannot be removed.

**Session ids** are matched case-insensitively and stored lowercase.

**Files:**
- `session.json`: `{version: 1, sessionId, startedAt, homeName, end: null | {reason, at}}`.
- `room-<i>.json`: `{version: 1, index, captureKey (lowercase UUID), chip | null, final, storyHint?, removed?, scan}`.
  - `scan` is `RoomCaptureSerializer.serialize` v2, with `session.durationSeconds` only, no colours and no marks.
  - **Upload only when `final` is true, or when the session is not `active`.** A crashed session has no end, and
    then all of its rooms count as final. The chip stays editable until "Sonraki oda".
- `layout.json`: `{version: 1, revision, ok, error?, datumY, anchor, rooms: [{index, placement: {yaw, x, z, floorY} |
  null, story, rms, estimated}], stories: [{story, floorY}]}`.
  - `home = rotateY(p, yaw) + (x, z)`, with yaw in radians.
  - `floorY` and `stories[].floorY` are metres **relative to the datum**, so `levelElevation = stories[s].floorY`
    and `spaceElevation = placement.floorY − stories[story].floorY`.
  - Removed rooms are absent.
  - `error` is `STRUCTURE_FAILED` or `GAUGE_FAILED`.

**Chips:** `living kitchen dining bedroom kids study bathroom wc laundry corridor stairs balcony storage other`.

**Label keys:**
- buttons and sheet: `finishHome`, `finishRoom`, `nextRoom`, `changeFloor`, `changeFloorHint`, `floorUp`,
  `floorDown`, `cancel`, `removeLastRoom`, `chip.<chip>`;
- status lines: `scanning` {n}, `processing`, `roomSaved` {name, n, k}, `roomNumbered` {n}, `roomLost` {reason},
  `roomRemoved` {n}, `removeFailed`, `storyHintUp`, `storyHintDown`, `finishing`;
- error reasons, `error.<CODE>`: `SCENE_TOO_LARGE`, `TRACKING_LOST`, `INTERRUPTED`, `BUILD_FAILED`,
  `STORAGE_FAILED`, `TOO_MANY_ROOMS`;
- warnings: `warningRooms`, `warningThermal`.

## Results
| Check | Result |
| --- | --- |
| `HomeCaptureTests` (production compile, no `-D DEBUG`, `-warnings-as-errors`) | **PASS**. See the coverage list below. |
| Same tests compiled with `-D DEBUG` | **PASS** |
| `HomeCaptureReleaseGuardTests.py` | **PASS**, 6 tests: no DEBUG wrapping; CON-12 forbidden APIs absent from code (comments ignored); `CapturedRoomData` only feeds `RoomBuilder`; one protected atomic write; bridge and events outside DEBUG with the validators; self-test of the guard. |
| `MultiRoomProbeReleaseGuardTests.py` / `DetectorReleaseGuardTests.py` | **PASS**, 4 tests and 1 test. A header comment that named the probe class was reworded so the probe guard stays green. |
| `MultiRoomProbeTests`, `CaptureUtilitiesTests`, `RoomScanStoreTests` | **PASS** |
| `KeyifCapabilities` pod, **Debug**, iphonesimulator arm64, clean | **`** BUILD SUCCEEDED **`**, with **0** warnings from `modules/capabilities`. The only warning is the existing script-phase "no outputs" notice. The archive has 635 home-capture symbols, and `startHomeCapture` appears in the strings. See the note below. |
| `KeyifCapabilities` pod, **Release** | **Blocked** by "Reject private detector weights in Release", because the Pods carry `KEYIF_DETECTOR_INCLUDED=1`. Not worked around. |
| `git diff --check` | clean |

`HomeCaptureTests` coverage:
- the sign convention and composition;
- the identifier fit recovering 37° / (6, −1.5, 3);
- a merged structure room serving two inputs;
- the centroid fallback: accepted at 8 m / 4°, and rejected with 2 walls, with RMS > 0.25, with no structure, with
  no walls, or with 1 id match;
- a claimed room is not reused;
- the **gauge across runs 2/3/4** in different frames: placements agree within 1 mm, and the `fit: null` room keeps
  its run 3 placement;
- `GAUGE_FAILED` keeps placements and leaves new rooms unplaced;
- estimated rooms are left out of G_k, and an estimated-only gauge is flagged;
- storey floors with stairs excluded, a stairs-only storey, and the median;
- R2: the datum is fixed after room 1 is removed, and the home re-anchors when no placed room remains;
- chips and pre-selection;
- the phase machine: finish during a build, Evi bitir while scanning, background while stopping or scanning,
  an error back to "between", deviceTooHot, thermal critical, the restart gate, the watchdog, an unexpected stop,
  and an end before start;
- the store: validation helpers, a duplicate session, a hashed owner folder, backup exclusion, atomic writes with
  no temporary files left, whitelist and traversal rejections, a foreign owner, ledger object/size/missing-session
  checks, a tombstone with ids, bad ids, `removed`, list counts, active-session BUSY, and retention at 13, 15 and
  +2 days.

**Debug build note:** the Pods project lists source files explicitly, so the build used a throw-away copy,
`Pods/P32bTemp.xcodeproj`. The three new files were added to it with CocoaPods' own `xcodeproj` gem, and the copy was
deleted afterwards. The real `Pods.xcodeproj` was not changed.

## Commands
```sh
M=apps/mobile/modules/capabilities
TMPDIR=/tmp/keyif-p3-2b-tmp xcrun swiftc -swift-version 5 -warnings-as-errors -module-cache-path /tmp/keyif-p3-2b-helper-cache \
  $M/ios/CaptureUtilities.swift $M/ios/RoomScanStore.swift $M/ios/HomeCaptureMath.swift $M/ios/HomeCaptureStore.swift \
  $M/tests/HomeCaptureTests.swift -o /tmp/keyif-p3-2b-home-tests && /tmp/keyif-p3-2b-home-tests   # also with -D DEBUG
python3 $M/tests/HomeCaptureReleaseGuardTests.py -v
python3 $M/tests/MultiRoomProbeReleaseGuardTests.py; python3 $M/tests/DetectorReleaseGuardTests.py
# Probe tests: the P3-1b command. Pod builds: the P3-1b xcodebuild command with -project Pods/P32bTemp.xcodeproj
# (a temporary copy with the new files added) and /tmp/keyif-p3-2b-* build roots.
```

## Deviations from the spec
1. **Owner folder.** The owner key is hashed (`sha256(ownerKey)`), as in `RoomScanStore`, not written raw.
2. **Room-file `final` flag.** It is extra. Because the chip stays editable until "Sonraki oda", the uploader must not
   post a room before it is final (see the contract).
3. **`layout.json` extras.**
   - It adds `version` and `anchor`.
   - All heights are datum-relative. That is the spec's "relative to it", made explicit.
   - A placed room missing from the latest run takes the story whose floor is nearest to its own, because story
     indices renumber between runs.
4. **Matching.**
   - The identifier path needs at least 2 identifier matches, the `fitRoomWalls` minimum. With fewer, the room goes
     to the fallback.
   - Identifiers are looked up across all structure rooms, so a merged corridor + stairs room serves both inputs.
   - A fallback candidate is never a structure room already holding an identifier-matched room.
5. **Gauge.**
   - Centroid-fallback fits never anchor G_k.
   - When the non-estimated rooms give fewer than 2 walls, identifier fits with RMS > 0.25 m are used, and every
     placement of that run is `estimated`. Without this, "room 1 = Merdiven" could never place room 2.
6. **Anchor reset.** R2 (the datum never moves) holds while any placed room remains. When no live room is placed,
   for example when room 1 is removed before anything else is placed, the earliest live room becomes the identity
   anchor and the datum is measured again.
7. **File names.** The file-name regex is stricter: ASCII digits and no leading zero.
8. **`readHomeCaptureFile`** resolves `null` for a missing file inside an existing session.
9. **Phase machine.** The pure phase machine lives in `HomeCaptureMath.swift`.
10. **Stop watchdog.** There is a 10 s stop watchdog even without a pending end, so a lost `didEndWith` never strands
    "stopping".
11. **End reasons and room-lost codes.**
    - A `.critical` thermal state ends the home with `thermal`; RoomPlan's error ends it with `deviceTooHot`.
    - There are two extra room-lost codes: `STORAGE_FAILED` and `TOO_MANY_ROOMS`. The second applies above index
      999.

## Open points
- **`pod install` is required before any app build.** `CapabilitiesModule.swift` now references the new files, which
  are not in the current `Pods.xcodeproj`. The owner's dev client will not compile until `pod install` runs, with or
  without `KEYIF_DETECTOR`, which is the owner's choice.
  After a `pod install` without `KEYIF_DETECTOR`, the Release build and the Release symbol scan must still run:
  `HomeCapture*` present, probe symbols 0.
- **Phone-only behaviour.** The host imports RoomPlan, ARKit and UIKit. Its behaviour (restart gate, background,
  thermal, StructureBuilder cadence) is only verifiable in the P3-2d phone protocol.
- **P3-2c follow-ups from the reviews** (spec §6): withdraw-flow wiring of `deleteAllHomeCaptures`, queue stop while
  consent is inactive, `principal.id` re-check after each await, level-mapping reset when `anchor` changes, the
  consent sentence (TR/EN) and the `CAPTURE_CONSENT_TEXT_VERSION` bump.

## Review fixes (2026-10-30)
| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| Privacy P2 | File protection | `completeUntilFirstUserAuthentication` on folders and writes; decision and reason in spec §3.3 (also closes iOS 3) | Python guard: exactly 2 folder attributes, the write option, no `complete` left |
| Privacy P5 | Withdrawal purge | `HomeCaptureStore.deleteAll(ownerKey, beforeEpochMs?)` + bridge `deleteAllHomeCaptures`. Choice: **interrupt** the running host first; the store also deletes a still-active session on release. Fails loudly. Wiring is P3-2c (spec §6) | Swift: all / before-epoch / other owner untouched / active kept then deleted on release / no folder / NaN and bad owner / read-only folder → `STORAGE_FAILED`; Python: registration |
| Privacy P7 | Consent text | Sentences recorded in spec §6 and §10 D5; JS unchanged (P3-2c, with the version bump) | — |
| iOS 1 | `interrupt()` after `performEnd` | With a session, always `endSession(endReason ?? "interrupted")` and resolve `.finished` | on device |
| iOS 2 | Re-anchoring | Documented in spec §3.2 and §7; P3-2c resets level mapping on `anchor` change (§6); estimated-gauge error carry-over noted in §3.2 | existing re-anchor tests |
| iOS 4 | `structureInputs` on failure | Recorded only after a successful run; at the end at most one final run plus one retry (`finalRunsLeft`) | on device |
| iOS 5 | Finishing can hang | 15 s finishing watchdog → `finishEnd` (cancelled in `finishEnd` and teardown) | on device |
| iOS 6 | Late `didEndWith` ends the next room | Per-room generation token in `HomeCapturePhaseMachine`: an end after an abandoned stop, or after a restart but before that room's `didStartWith`, is dropped; the host keeps `captureRunning` | Swift: abandoned end dropped, next real end counts, pre-start end dropped while the restart gate still fires, room 1 early error counts |
| iOS 7 | Prune on every read | `read` no longer prunes; `list` and OnCreate do | Swift: expired session readable until `list`; Python: no `prune` in `read` |
| iOS 8 | `markRemoved` failure | Room stays in memory, no event, status `removeFailed` | on device |

**Re-review (2026-10-30), last items:**
- **A:** `abandonedEnd` clears 2 s after the next room's `didStartWith` (`armAbandonGrace` / `abandonGraceElapsed`,
  generation-checked). Test: the grace is armed, a stale generation changes nothing, and a real mid-scan error
  after the grace counts.
- **B:** `deleteAllHomeCaptures` interrupts only a scan of the same owner whose session started before the cutoff
  (or any, without a cutoff), via `HomeCapturePresenter.interruptForPurge` and `homeCaptureWithinPurge`. Tests: the
  cutoff bounds; the guard checks the call.
- **C:** iOS fixes 1, 4, 5 and 8 are added to the spec §8.4 phone protocol as item 9.

Re-run after the fixes: `HomeCaptureTests` without and with `-D DEBUG` **PASS**; `HomeCaptureReleaseGuardTests.py` **PASS**
(6); probe guard **PASS** (4); detector guard **PASS** (1); `MultiRoomProbeTests` **PASS**; Debug pod build from a
throw-away Pods copy **`** BUILD SUCCEEDED **`**, 0 warnings from module sources, `deleteAllHomeCaptures` present
(copy deleted afterwards); `git diff --check` clean. Release still blocked by the detector Pods (not worked around).
