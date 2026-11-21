# P3-1 — multi-room session probe (dev-only spike)

Status: spec, 2026-10-29. The architect review (iOS/RoomPlan, 2026-10-29, APPROVE WITH CHANGES) is applied: one
blocker and findings 2–16. Parent: [P3-00-vision.md](P3-00-vision.md) §8. The owner approved starting P3 on
2026-10-29.

## 1. Purpose
Before we design the real multi-room capture (P3-2), we measure what one RoomPlan session can carry on the owner's
iPhone 17 Pro. We need numbers for:
- **Capacity:** how many rooms one continuous ARSession holds before RoomPlan or the device gives up (scene size,
  thermal, tracking);
- **Time:** scan and processing time per room;
- **Device:** memory, thermal state and battery over the session;
- **Drift:**
  - whether rooms in one world frame line up at their shared doors;
  - how far a re-scan of the first room lands from the original (loop closure);
- **StructureBuilder:**
  - time and success, and how both scale with room count;
  - how far it moves each input room;
  - what it does with stairs and storeys.

The spike decides nothing except the parameters of P3-2.

## 2. Hard rules
- **DEBUG only.**
  - The whole `MultiRoomProbeHost.swift`, its helpers and the bridge registrations sit inside `#if DEBUG`.
  - The JS screen returns `null` unless `__DEV__`.
  - Proof: a Release build plus an `nm` / `strings` scan of the app binary showing no `MultiRoomProbe` or
    `startMultiRoomProbe` symbol, recorded in the verification doc.
  - A Python check in the style of `DetectorReleaseGuardTests.py` asserts that the new Swift files start with
    `#if DEBUG`.
  - `DetectorReleaseGuard.sh` alone cannot prove this: it checks bundle files only.
- **Geometry only (CON-12).** None of these is stored or sent:
  - camera image, depth, ARFrame;
  - mesh, USDZ, texture;
  - `CapturedRoomData` archive;
  - ARWorldMap.

  The output is RoomPlan parametric geometry JSON plus numeric metrics. `CapturedRoomData` stays in memory only
  until it is processed. A room whose build fails is recorded with its error code and is lost.
- **Nothing leaves the phone automatically.**
  - Files go to `Application Support/dev-multiroom/`, excluded from backup, `.completeFileProtection`, atomic
    writes, as in `RoomScanStore.swift:84,134`.
  - Export only through the owner's Share tap.
  - No API call, upload or analytics.
- **Separate from `RoomScanStore`** and its consent and retention. The probe has its own Delete all.
- **No change to the existing single-room capture.** The only shared-code change is a pure refactor: the RoomPlan
  error-code mapping (`RoomCaptureHost.swift:490-502`) moves unchanged into a DEBUG free function in
  `CaptureUtilities.swift`, and both hosts call it.

## 3. Native: `MultiRoomProbeHost` (new, `#if DEBUG`)
A new `UIViewController`.
- **Lifecycle:** it reuses `RoomCaptureHost`'s lifecycle and the bridge pattern of `startCapture`
  (`CapabilitiesModule.swift:206-290`):
  - camera authorisation and scene activation;
  - background observer and idle timer;
  - promise settle and teardown.
  - The busy guard uses a new `CapabilityOperation.multiRoomProbe` (`CaptureUtilities.swift:4`).
- **Session:** one `RoomCaptureView(frame:arSession:)` with an injected `ARSession` for the whole run. The live
  preview is the view's own; there is no custom rendering.

### 3.1 Room loop (single build per room, blocker fix)
- **No built-in processing:** `captureView(shouldPresent:)` always returns `false` and stays installed through stop.
  RoomCaptureView's built-in processing and presentation never run.
- **"Odayı bitir":** calls `captureSession.stop(pauseARSession: false)`.
  - `didEndWith` delivers the `CapturedRoomData`.
  - The host runs `RoomBuilder(options: [.beautifyObjects]).capturedRoom(from:)` in a `Task.detached`, timed, and
    hops back to the main actor only to update state.
  - The build and the file write sit inside `beginBackgroundTask`, so backgrounding still saves the room just
    finished.
- **"Sonraki oda":**
  - disabled while a build runs, for clean timings;
  - then calls `captureSession.run(configuration:)` again on the same ARSession.
- **Early gate, recorded in the run file:** after room 1 is processed, "Sonraki oda" must bring the live preview
  back, and `didStartWith` must fire within 5 s.
  - If it does not, the run records `restartFailed`.
  - Fallback, behind a dev toggle: `shouldPresent` returns `true` and the room comes from `didPresent` instead of
    `RoomBuilder`. Still a single build.
- **Room names:** a chip per room for the report. Quick picks come from the dev locale namespace (salon, kitchen,
  bedroom, bathroom, corridor, stairs, other).
- **"İlk odayı tekrar tara" (loop closure):** a normal next room flagged `rescanOf: 0`, scanned at the end.

### 3.2 Ending and StructureBuilder
- **Endings:** "Evi bitir", an error in `didEndWith` (`exceedSceneSizeLimit`, `deviceTooHot`,
  `worldTrackingFailure`, …), backgrounding, or a tracking failure.
- **On every ending:**
  - pause the ARSession;
  - run `StructureBuilder(options: [.beautifyObjects]).capturedStructure(from:)` on every room built so far
    (loop-closure re-scans excluded), timed.
  - When the owner taps "Ölçek testi", also run it for room prefixes k = 2…N, recording time and success for each k.

### 3.3 Metrics (numeric only)
**Per room:**
- `scanSeconds`, `processSeconds`, `buildError`;
- counts: walls, doors (open or closed), openings, windows, objects (`stairs` separately, with `story`), sections
  (label and centre).

**Over the whole session** (1 Hz sampler, timestamped, so each value maps to a room):
- thermal time per state (pattern of `RoomDetector.swift:72-84`);
- `phys_footprint` peak and `os_proc_available_memory()` minimum;
- tracking state polled from `currentFrame?.camera.trackingState`, at the low rate of `RoomFrameTap.swift:136`.
  The ARSession delegate is never set and no frame is retained. Each `.limited(reason)` interval is timestamped, and
  relocalising separately.
- Battery: level and `batteryState` at start and end. Monitoring is enabled only during the run and then restored.
  Charging marks the run "charging".

**Drift:**
1. **Door residuals** in the shared world frame, before StructureBuilder:
   - Doors are paired across rooms by mutual-nearest matching:
     - door against door or opening (one room may classify the gap differently);
     - parallel normals (`|cos| > 0.9`);
     - centres within 0.6 m.
   - Each pair reports:
     - the tangential offset along the wall (the main drift number);
     - the vertical offset;
     - the normal offset (wall thickness plus drift);
     - the width difference;
     - the angle difference modulo 180°.
   - Unmatched door counts are reported too.
2. **Loop closure:** the walls of the room-1 re-scan are fitted to room 1's walls by nearest parallel wall, giving
   the plane offset in cm and the yaw in degrees.
3. **Merge movement:** for each input room, how far StructureBuilder moved it. The structure's rooms are matched to
   the inputs by wall UUID where it survives, otherwise by nearest walls. Each room reports translation in cm and
   rotation in degrees.
   - Door residuals after the merge are measured only if the doors stay separate elements, and are marked
     `optional`.

### 3.4 Run file (crash-safe)
- **Creation:** `run-<timestamp>.json` is written before room 1 with `end: null`, then rewritten atomically after
  every room and at the end.
- **Crash detection:** a file still holding `end: null` lists as `endReason: "crashed"`.
- **Shape:**
  ```
  { version: 1,
    device: utsname machine,
    osVersion, buildConfig: "Debug", startedAt,
    rooms: [ { name, rescanOf?, metrics, room } ],
    samples: [...],
    doorResiduals, loopClosure, mergeMovement,
    structure, structureScaling,
    restartGate,
    end: { reason, at } }
  ```
- `room` uses `RoomCaptureSerializer.serialize`, without colours.
- `structure` uses a new `serializeStructure`: it reuses the element encoders and adds `story` and the room/section
  membership.

## 4. Bridge
- **Native functions,** registered inside `#if DEBUG` in `definition()`:
  - `startMultiRoomProbe(labels)`, which returns `{ fileUrl, rooms, endReason }`;
  - `listMultiRoomProbes()`;
  - `deleteMultiRoomProbes()`.
- **JS wrapper:** `requireOptionalNativeModule`, as in `src/capture/capture.ts:32`, then
  `typeof mod?.startMultiRoomProbe === 'function'`. If the function is missing, the probe counts as unavailable.

## 5. JS screen `src/app/dev/multiroom.tsx`
- **Route:** registered in `src/app/_layout.tsx` next to `dev/ui`, under the same `__DEV__` guard. It is reachable
  from the existing dev entry.
- **Screen:**
  - a Start button;
  - the list of past runs: date, room count, end reason, structure ok, charging flag;
  - Share through the system share sheet;
  - Delete all.
- **Strings:** Turkish and English, in the dev namespace.

## 6. Tests
- **Swift unit tests** (`modules/capabilities/tests`), all on synthetic data:
  - door matching: mutual-nearest pairing, openings, parallel-normal filter, angle modulo 180°, splitting into
    tangential, normal and vertical parts, unmatched counts;
  - the loop-closure wall fit;
  - merge-movement matching;
  - run-file shape and crash detection (`end: null`).
- **Python guard test:** the new files start with `#if DEBUG`.
- **Jest:** the dev screen renders nothing outside `__DEV__`; the wrapper handles a missing native function.
- **Verification doc:** a Release build, plus a symbol scan showing no probe symbols.

## 7. Owner phone protocol (the actual measurement)
Dev client on the iPhone 17 Pro, **not attached to Xcode, not charging**.
1. **Gate:** scan one room, then press "Sonraki oda". Check that the live preview comes back. If it does not, switch
   on the fallback toggle and repeat.
2. **Flat, one session:** scan every space of the 4+1 flat room by room, corridor included, in a natural walking
   order. Finish with "İlk odayı tekrar tara", then "Evi bitir", then "Ölçek testi".
3. **Repeat** once in a different order, starting from the far bedroom.
4. **Stress:** keep scanning after the flat is done, re-scanning rooms, until an error ends the session.
5. **Optional:** a two-storey home or duplex, taking the stairs inside the session.
6. Share the JSON files to the Mac. The orchestrator writes `P3-1-results.md`, with tables and recommendations for
   P3-2:
   - the room cap per session;
   - the save and resume policy;
   - the door-match tolerance;
   - thermal pauses;
   - whether StructureBuilder corrects or adds drift.

## 8. Out of scope; flags for P3-2
- **Out of scope:**
  - any API, schema or editor change;
  - merging into `RoomDocument`;
  - user-facing UI;
  - colours, detector, marks.
- **For P3-2 (owner decision):** resuming across sessions needs an ARWorldMap. It contains sparse feature points
  derived from camera images, so storing it is a CON-12 question for the owner. P3-1 does not store it.
