# P3-1 verification — multi-room session probe (dev-only spike)

Implemented on `feature/p3-0-home-model` (HEAD `7a075a6`) on 2026-10-29 against
[P3-1-multi-room-probe.md](P3-1-multi-room-probe.md). Changes are uncommitted. No device build or install, no
Metro/server start, no process kills, no commits. Files under `apps/api`, `packages/*` and API tests (edited
concurrently by another agent) were not touched.

*Update 2026-11-10: committed in `f79497d8` (2026-10-29). The probe was then run on the owner's phone; see [P3-1-results.md](P3-1-results.md).*

## Files

New (native, each wrapped whole in `#if DEBUG … #endif`):
- `apps/mobile/modules/capabilities/ios/MultiRoomProbeHost.swift` — `MultiRoomProbeHost` (UIViewController, one
  `RoomCaptureView(frame:arSession:)` with an injected `ARSession`, room loop, restart gate, fallback, 1 Hz sampler,
  StructureBuilder, scale test) and `MultiRoomProbePresenter` (bridge lifecycle: camera authorisation, scene
  activation, full-screen present, 2 s settle safety net, interrupt).
- `apps/mobile/modules/capabilities/ios/MultiRoomProbeMath.swift` — pure Foundation maths: door pairing/residuals,
  loop-closure wall fit, merge-movement matching, session accumulator (thermal/memory/tracking intervals), run
  document shape, list summary/crash detection, run file names.
- `apps/mobile/modules/capabilities/ios/MultiRoomProbeStore.swift` — `Application Support/dev-multiroom/`, excluded
  from backup, `FileProtectionType.complete` directory, atomic `.completeFileProtection` writes, list, delete all
  (never the active run). Separate from `RoomScanStore`.

Changed (native):
- `CaptureUtilities.swift` — `CapabilityOperation.multiRoomProbe` (case inside `#if DEBUG`); the RoomPlan error-code
  mapping moved unchanged from `RoomCaptureHost.probeRoomPlanCode` into the free function
  `roomPlanCaptureErrorCode(_:)` inside `#if DEBUG && canImport(RoomPlan)`.
- `RoomCaptureHost.swift` — pure refactor: the private mapping is deleted and its three call sites call
  `roomPlanCaptureErrorCode` (diff is 13 removed lines + 3 renamed calls, all already inside `#if DEBUG`).
- `RoomCaptureSerializer.swift` — appended `#if DEBUG extension RoomCaptureSerializer { static func
  serializeStructure(_:) }`; existing lines unchanged (see deviations).
- `CapabilitiesModule.swift` — inside `#if DEBUG`: `startMultiRoomProbe(labels, options)`,
  `listMultiRoomProbes()`, `deleteMultiRoomProbes()` registrations in `definition()`, the presenter property and
  `startMultiRoomProbe` helper, and `multiRoomProbe?.interrupt()` in `OnDestroy`.

New/changed (JS):
- `apps/mobile/src/capture/multiRoomProbe.ts` — wrapper: `requireOptionalNativeModule('KeyifCapabilities')`, then
  `typeof mod?.startMultiRoomProbe === 'function'` (plus list/delete); unavailable on non-iOS or outside `__DEV__`.
- `apps/mobile/src/app/dev/multiroom.tsx` — screen; the route component returns `null` unless `__DEV__`.
- `apps/mobile/src/app/_layout.tsx` — `dev/multiroom` registered next to `dev/ui` under `__DEV__ && customer`.
- `apps/mobile/src/app/rooms/capture.tsx` — one link button inside the existing `__DEV__`-only probe card.
- `apps/mobile/src/app/dev/ui.tsx` — one link button in the dev gallery.
- `apps/mobile/src/i18n/locales/{en,tr}.json` — new top-level `dev.multiroom` namespace (screen, room names,
  native labels).

Tests:
- `apps/mobile/modules/capabilities/tests/MultiRoomProbeTests.swift` (standalone host executable, synthetic data).
- `apps/mobile/modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py`.
- `apps/mobile/src/__tests__/multiRoomProbe.test.tsx`.

## Checks (all run 2026-10-29; logs under `/tmp/keyif-p3-1-*`)

| Check | Result |
| --- | --- |
| Swift host tests: `MultiRoomProbeTests` | PASS (`MultiRoomProbeTests: all checks passed`): door pairing (mutual nearest, door–opening, opening–opening rejected, same room, 0.6 m limit, `\|cos\| > 0.9`, 190° → 10° modulo 180, tangential/normal/vertical split, width difference, unmatched counts, non-finite input), loop-closure fit (plane offsets, 1° yaw, rigid fit −1°, reused IDs cannot short-circuit, empty re-scan), merge movement (ID match, nearest-wall match, 10 cm / 2° movement, unmatched input), accumulator (thermal seconds per state, memory extremes, limited/relocalising/not-available intervals, sustained not-available), run file (shape keys, `"end":null` on disk → `crashed`, active → `running`, summary counts/flags, name filter, store list order, delete-all keeps active and foreign files, excluded from backup). |
| Existing Swift host tests after the `CaptureUtilities.swift` change | `CaptureUtilitiesTests` PASS with and without `-D DEBUG`; `RoomDetectorTests` (with CaptureUtilities/SurfacePlacement/RoomColorMath/RoomDetectorMath/RoomDetectorInput) PASS. |
| Python guard `MultiRoomProbeReleaseGuardTests.py` | PASS, 4 tests: new files start with `#if DEBUG` and close only at the final `#endif`; every probe reference in `ios/*.swift` sits in a positive `#if DEBUG` branch; bridge registrations present; the guard's own parser rejects unguarded, `#else` and `#if !DEBUG` references. |
| Python guard `DetectorReleaseGuardTests.py` | PASS (1 test). |
| `expo prebuild --platform ios` (ignored `apps/mobile/ios/`, without `KEYIF_DETECTOR`) | PASS; CocoaPods installed. No tracked file changed. |
| `KeyifCapabilities` pod target, Debug, iphonesimulator arm64, clean | `** BUILD SUCCEEDED **`, zero warnings from `modules/capabilities` sources. `nm` shows 631 `MultiRoomProbe` symbols; `startMultiRoomProbe`/`listMultiRoomProbes`/`deleteMultiRoomProbes`/`dev-multiroom` strings present. |
| `KeyifCapabilities` pod target, Release | `** BUILD SUCCEEDED **`. The three probe `.o` members are empty (only module-wide `__swift_FORCE_LOAD_*` boilerplate, no `__text` code); the archive still lists their member names and DWARF source paths. |
| Full `Renoda.app`, Release, iphonesimulator (`SKIP_BUNDLING=1`, `CODE_SIGNING_ALLOWED=NO`, not installed) | `** BUILD SUCCEEDED **`, rebuilt after the last native edit. Symbol scan below. |
| Mobile Jest, full | PASS: 86 suites, 1233 tests passed, 1 existing todo. |
| Mobile Jest, focused (`multiRoomProbe i18n captureFlow captureNative`) | PASS: 5 suites, 201 tests (after the final JS edits). |
| Mobile typecheck (`pnpm --filter @keyif/mobile typecheck`) | PASS (exit 0). |
| Mobile lint (`pnpm exec eslint . --max-warnings 0` in `apps/mobile`) | PASS (exit 0). One `react-hooks/set-state-in-effect` error in the first draft of the screen was fixed. |
| `git diff --check` on mobile and the spec | clean |

The Swift unit tests follow the repository's existing convention: standalone `@main` executables compiled with
`xcrun swiftc` on the Mac (no XCTest target). They cover the pure code only. `MultiRoomProbeHost.swift` imports
RoomPlan/ARKit/UIKit, which do not exist on macOS, so it is compile-checked (simulator pod build) but cannot run
headless; its behaviour is verified only by the owner phone protocol below.

### Release symbol scan (app binary)

Binary: `/tmp/keyif-p3-1-derived-Release/Build/Products/Release-iphonesimulator/Renoda.app/Renoda`
(universal x86_64 + arm64).

| Scan | Release app |
| --- | --- |
| `nm -a … \| swift-demangle \| grep -ciE 'multiroom\|serializeStructure\|roomPlanCaptureErrorCode\|matchProbeDoors\|probeLoopClosure\|probeMergeMovement'` | **0** (includes stabs/source-path symbols) |
| `strings -a … \| grep -ci multiroom` | **0** |
| `strings -a` for `startMultiRoomProbe`, `listMultiRoomProbes`, `deleteMultiRoomProbes`, `serializeStructure` | **0** each |
| Controls in the same binary: `RoomCaptureHost` symbols / `stripRoomScanColors` / `presentARQuickLook` strings | 182 / 2 / 2 (module is linked and long function-name strings are visible to the scan) |

Short Expo names (≤ 15 bytes, e.g. `startCapture`) are stored as Swift small strings and are invisible to
`strings`; every probe function name is longer, so the controls above are the meaningful comparison.

### Commands

```sh
# Swift host tests (repeat for CaptureUtilitiesTests / RoomDetectorTests as in M8-01b-verification.md)
TMPDIR=/tmp/keyif-p3-1-tmp xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-p3-1-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeMath.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeStore.swift \
  apps/mobile/modules/capabilities/tests/MultiRoomProbeTests.swift -o /tmp/keyif-p3-1-probe-tests
/tmp/keyif-p3-1-probe-tests
python3 apps/mobile/modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py -v
python3 apps/mobile/modules/capabilities/tests/DetectorReleaseGuardTests.py

# Prebuild into the ignored ios/ dir
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-p3-1-expo-home TMPDIR=/tmp/keyif-p3-1-tmp \
  CP_HOME_DIR=/tmp/keyif-p3-1-cocoapods CP_CACHE_DIR=/tmp/keyif-p3-1-pod-cache env -u KEYIF_DETECTOR \
  pnpm --filter @keyif/mobile exec expo prebuild --platform ios

# Pod target (/tmp/keyif-p3-1-build.sh Debug|Release)
TMPDIR=/tmp/keyif-p3-1-tmp CFFIXED_USER_HOME=/tmp/keyif-p3-1-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration $CONFIG -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-p3-1-native-build-$CONFIG OBJROOT=/tmp/keyif-p3-1-native-objects-$CONFIG \
  CACHE_ROOT=/tmp/keyif-p3-1-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-p3-1-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-p3-1-clang-cache SWIFT_MODULE_CACHE_PATH=/tmp/keyif-p3-1-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build

# Release app for the symbol scan (/tmp/keyif-p3-1-app-build.sh Release); no JS bundle, no Metro, no install
cd apps/mobile/ios && SKIP_BUNDLING=1 RCT_NO_LAUNCH_PACKAGER=1 TMPDIR=/tmp/keyif-p3-1-tmp \
  CFFIXED_USER_HOME=/tmp/keyif-p3-1-xcode-home xcodebuild -workspace Renoda.xcworkspace -scheme Renoda \
  -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/keyif-p3-1-derived-Release CLANG_MODULE_CACHE_PATH=/tmp/keyif-p3-1-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-p3-1-swift-cache COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build
BIN=/tmp/keyif-p3-1-derived-Release/Build/Products/Release-iphonesimulator/Renoda.app/Renoda
nm -a "$BIN" | xcrun swift-demangle | grep -ciE 'multiroom|serializeStructure|roomPlanCaptureErrorCode'
strings -a "$BIN" | grep -ciE 'multiroom'

# JS
pnpm --filter @keyif/mobile test --runInBand
pnpm --filter @keyif/mobile typecheck
(cd apps/mobile && pnpm exec eslint . --max-warnings 0)
```

## Behaviour as implemented

- `captureView(shouldPresent:)` returns `false` unless the dev fallback is on; the view delegate stays installed
  through every `stop`. "Odayı bitir" calls `captureSession.stop(pauseARSession: false)`; `didEndWith` hands the
  `CapturedRoomData` to one `RoomBuilder(options: [.beautifyObjects]).capturedRoom(from:)` in `Task.detached`,
  timed; only state updates hop to the main actor. Build + run-file write sit inside a `beginBackgroundTask`.
  `CapturedRoomData` is never encoded or written.
- "Sonraki oda" is enabled only between rooms (never while a build runs) and calls `run(configuration:)` on the
  same session. The first restart arms a 5 s gate: `didStartWith` in time records
  `restartGate: {result: "passed", didStartSeconds}`, otherwise `{result: "restartFailed"}` and a status message.
- Fallback (`presentFallback`): `shouldPresent` returns `true` while the room is stopping/building and the room
  comes from `didPresent`; no `RoomBuilder` call, so still a single build. The run records `mode`.
- Room-name chips (salon, kitchen, bedroom, bathroom, corridor, stairs, other; labels from `dev.multiroom.rooms`).
  "İlk odayı tekrar tara" starts a normal next room flagged `rescanOf: 0`, named after room 1.
- Endings: "Evi bitir"; a `didEndWith` error (`exceedSceneSizeLimit`, `deviceTooHot`, `worldTrackingFailure`, …);
  scene backgrounding; tracking `notAvailable` for ≥ 5 s while scanning (`trackingFailure`); an unexpected stop.
  An ending during a build waits for that build. Every ending pauses the ARSession, computes door residuals and
  loop closure, runs `StructureBuilder(options: [.beautifyObjects])` on all built non-re-scan rooms (timed), merge
  movement and optional post-merge door residuals, closes the sampler and battery, writes `end`. "Ölçek testi"
  (after the end) runs StructureBuilder for prefixes k = 2…N and rewrites the file with `structureScaling`.
- Sampler: 1 Hz, `phys_footprint` (task_vm_info), `os_proc_available_memory()`, thermal state, and
  `arSession.currentFrame?.camera.trackingState` read inside an autorelease pool; the ARSession delegate is never
  set and no frame is retained. Battery monitoring is enabled for the run and restored after; charging/full at
  start or end sets `session.charging`.
- Run file `run-<13-digit epoch ms>.json`: written with `end: null` before room 1, atomically rewritten after every
  room, at the end and after the scale test. A teardown before the end (JS reload, dismissal) writes
  `end.reason: "interrupted"`; a file left with `end: null` lists as `crashed`.

## Deviations from the spec (with reasons)

1. **Bridge signature:** `startMultiRoomProbe(labels, options)` instead of `(labels)`. `options.presentFallback`
   (`"0"`/`"1"`) carries the §3.1 dev fallback toggle, which lives on the JS screen so it can be chosen before
   room 1. Result is `{ fileUrl, rooms, endReason }` as specified.
2. **`serializeStructure` placement:** a `#if DEBUG` extension appended to `RoomCaptureSerializer.swift`, not a new
   file. Swift `private` encoders are reachable only from the same file; this reuses them without changing any
   existing line or visibility. It compiles to nothing in Release (scan above). This and the DEBUG-only
   `CapabilityOperation.multiRoomProbe` case / bridge registrations (both named in the spec) are the shared-file
   additions besides the error-code refactor.
3. **Error-code function guard:** `#if DEBUG && canImport(RoomPlan)` (with a matching conditional
   `import RoomPlan`) so the existing host tests that compile `CaptureUtilities.swift` on macOS keep building.
4. **Thermal accounting** uses the 1 Hz samples (time between samples credited to the earlier state) instead of
   the `thermalStateDidChangeNotification` observer of `RoomDetector.swift:72-84`; resolution is 1 s, and each
   sample is timestamped and tagged with the room index.
5. **Extra run-file fields:** `mode`; `session` (thermal seconds, peak footprint MB, min available MB,
   limited/relocalising/not-available intervals, battery start/end, `charging`, duration, dropped samples);
   per-room `didStartSeconds`, `startedAtSeconds`, `roomPlanCode`, `doorsOpen/doorsClosed`, `story`. `loopClosure`
   is an array (one entry per re-scan of room 1, for the stress test). `mergeMovement` is
   `{rooms: [...], doorResidualsAfterMerge: {optional: true, ...}}`. `structure` is
   `{ok, seconds, error?, inputRooms, rooms, stories, result}`.
6. **"Evi bitir" during a scan** is allowed; the unfinished room is recorded with `buildError: "discardedAtEnd"`
   and no geometry, so room indices stay aligned with sampler rows. "Tracking failure" is defined as ≥ 5 s of
   continuous `notAvailable` while scanning.
7. **Door pairing** pairs door–door and door–opening only (opening–opening is not paired), per "door against door
   or opening". Unmatched doors and unmatched openings are counted separately.
8. **Dev entry:** the app has no visible dev menu (`dev/ui` itself has no link). The probe is reachable from the
   existing `__DEV__` probe card on the room-capture screen and from the `dev/ui` gallery; both links render only
   in development builds. The route keeps the `__DEV__ && customer` guard of `dev/ui`.
9. **Release proof** used a full simulator Release app build with `SKIP_BUNDLING=1` (no JS bundle, no Metro) and
   no signing/install. The Release static library still contains three empty object members whose names/DWARF
   paths mention the files; none of them reach the linked app binary.

## Owner phone protocol (copy of spec §7)

Before measuring: the native module changed, so **rebuild and reinstall the iOS dev client** on the iPhone 17 Pro
(the owner does this; this task built nothing for a device). Sign in with a customer (END_USER) account.

How to reach the screen: Odalar → yeni oda → oda tarama ekranı (`rooms/capture`); in the dev-only "probe" card at
the bottom tap **"Çok odalı ölçüm (geliştirici)"**. Alternatively open `keyif://dev/multiroom`. The screen shows
"Ölçümü başlat", the "Yedek: RoomPlan'ın kendi işlemesi" toggle (fallback), past runs (date, rooms, end reason,
structure, charging), "JSON'u paylaş" and "Tüm ölçümleri sil". In the scan view: room-name chips, "Odayı bitir",
"Sonraki oda", "İlk odayı tekrar tara", "Evi bitir"; after the end "Ölçek testi" and "Kapat".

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

**Do not lock the phone (or switch apps) to end a run; use "Evi bitir".** Locking backgrounds the app: the run
still ends and saves, but iOS may suspend it while StructureBuilder runs; such a file then lists with its reason
and a trailing "…" (`end.pending: true`) instead of full structure results.

Notes for the run: the gate result is in `restartGate` (automatic `didStartWith` check) but the "live preview comes
back" part is the owner's visual check. A run killed by the OS lists as `crashed`; a JS reload or dismissal during a
run lists as `interrupted`. Geometry only: no image, depth, ARFrame, mesh, USDZ, texture, `CapturedRoomData`
archive or ARWorldMap is stored or sent.

## Review fixes (independent iOS review: APPROVE with should-fixes; applied 2026-10-29)

P3-0 was committed meanwhile (`90d8d1b`); only P3-1 files were touched.

1. **Ending during `.stopping` no longer loses the room just finished** (`MultiRoomProbeHost.requestEnd`). "Evi
   bitir" or backgrounding while the room is stopping now sets `pendingEnd` and shows `finishingAfterBuild`;
   `sessionEnded` builds the room and `roomBuilt` then calls `performEnd`. A `didEndWith` error clears the pending
   reason, so the RoomPlan error becomes the end reason. A 5 s watchdog calls `performEnd(pendingEnd)` (room
   recorded as `discardedAtEnd`) if `didEndWith` never arrives.
2. **Fallback cannot hang in `.building`:** entering `.building` in fallback mode arms a 60 s timeout; on expiry
   `roomBuilt(.failure("presentTimeout"))` records the room and the run continues. Both timers are cancelled in
   `roomBuilt`, `performEnd` and `tearDown`. `roomBuilt` now moves to `.between` before a pending `performEnd`, so a
   fallback room delivered while still `.stopping` is never also recorded as discarded.
3. **End pending:** `performEnd`'s first write already contains `end: {reason, at, pending: true}`; `finishEnd`
   rewrites it without `pending`. The list shows such a run with its reason (flag `endPending`, rendered with a
   trailing "…"), not as crashed; a teardown during finishing still writes `interrupted`. Protocol note added above.
4. **Post-merge door residuals** use `matchProbeDoors(…, skipSharedIdentifiers: true)`: an identifier present in
   several structure rooms is not paired or counted unmatched and is reported as `sharedDoors`. Pre-merge
   behaviour is unchanged (default `false`).
5. **Tracking failure** counts `notAvailable` time from `max(since, scanStartedAt)`
   (`notAvailableSeconds(at:notBefore:)`), so time between rooms cannot end the next room early.
6. **`listMultiRoomProbes`** no longer has `.runOnQueue(.main)`; it runs on Expo's default serial queue
   (store access is lock-protected, writes are atomic).
7. **Consistent counts:** the native end message is "{rooms} rooms ({built} built)" (all room entries / rooms with
   geometry, re-scans included); the bridge result adds `builtRooms`; the JS toast and the list row use the same
   two numbers (EN/TR strings updated).
8. **Jest open handle:** the real toast's 1800 ms dismissal timer kept Jest alive ("Jest did not exit one second
   after the test run"). The probe test now spies on `toast.show` (as other suites do) and asserts the toast text.
9. Optional nits: the redundant `#available(iOS 17.0, *)` in `startMultiRoomProbe` was removed (pod minimum is
   iOS 17); a `TODO(Swift 6)` note on Sendable captures was added to the host header.

New Swift host checks: shared identifiers skipped/counted post-merge but still paired pre-merge; `sharedDoors` in
JSON; tracking timer from scan start; `end.pending` written and listed with its reason (`endPending`), finished runs
not pending.

| Rerun (after all fixes) | Result |
| --- | --- |
| `MultiRoomProbeTests` (`swiftc -D DEBUG -warnings-as-errors`) | PASS — `MultiRoomProbeTests: all checks passed` |
| `CaptureUtilitiesTests` | PASS |
| `MultiRoomProbeReleaseGuardTests.py` / `DetectorReleaseGuardTests.py` | PASS / PASS |
| Jest `multiRoomProbe` | PASS, 7 tests; no "did not exit" warning |
| Jest `multiRoomProbe i18n captureFlow captureNative detectorReleaseLoad` | PASS, 6 suites, 205 tests |
| Mobile typecheck / eslint `--max-warnings 0` / `git diff --check` | exit 0 / exit 0 / clean |
| `KeyifCapabilities` Debug, clean | BUILD SUCCEEDED, 0 module warnings, 645 `MultiRoomProbe` symbols |
| `KeyifCapabilities` Release, clean | BUILD SUCCEEDED, 0 module warnings |
| `Renoda.app` Release simulator (`SKIP_BUNDLING=1`, unsigned, not installed) | BUILD SUCCEEDED |
| Release app scan | `nm -a` probe matches **0**; `strings -i` `multiroom`, `startMultiRoomProbe`, `listMultiRoomProbes`, `deleteMultiRoomProbes`, `serializeStructure`, `presentTimeout` **0** each; controls `stripRoomScanColors` 2, `presentARQuickLook` 2, `RoomCaptureHost` symbols 182 |

Logs: `/tmp/keyif-p3-1-review-*.log`, `/tmp/keyif-p3-1-pod-build-{Debug,Release}.log`,
`/tmp/keyif-p3-1-app-build-Release.log`. The host-side state machine changes (items 1–3, 5) are compile-checked
only; they need the owner phone run to exercise.

## Re-review (2026-10-29)
Independent iOS re-review: **APPROVE** (host tests, Python guard and Jest rerun by the reviewer, all pass). Remaining optional nit, not applied: a background end during `.stopping` holds no background task until `didEndWith` starts the build; if iOS kills the app in that window the last room is lost and the run lists as `crashed`. Low risk (`didEndWith` normally arrives within a second); revisit if the phone runs show it.
