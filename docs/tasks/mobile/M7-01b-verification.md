# M7-01b implementation and verification — 2026-10-09

## Current checklist execution — 2026-10-09

The owner requested execution of this checklist on the current `feature/mobile-m7` checkout
(`bcfd92f`) and confirmed readiness to participate in physical-device checks. The sections below this
execution record describe the original M7-01b implementation and its historical results.

Current M7-06 changes supersede three original expectations: new captures use CaptureResult v2;
`startCapture` accepts account options and the app-facing API returns scan/file metadata; raw scans are
stored locally per account (up to 10 for up to 14 days), and Share exports a JSON file in both development
and production. Settings → Raw scans provides access after leaving review. See the M7-06a/b verification
documents and the fixture README. Do not use the original memory-only/v1 expectations as current failures.

| Check | Current result | Evidence |
| --- | --- | --- |
| Workspace `pnpm lint` | PASS | `/tmp/keyif-m7-01b-qa-lint.log` |
| Workspace `pnpm typecheck` | PASS | `/tmp/keyif-m7-01b-qa-typecheck.log` |
| Mobile React dependency graph | Only react@19.2.3 appears | `/tmp/keyif-m7-01b-qa-react.log` |
| Workspace `pnpm test` | PASS; mobile: 54 suites, 775 passed, 1 TODO | `/tmp/keyif-m7-01b-qa-tests.log` |
| Real-scan `captureGolden` | Pending recordings; 1 TODO, no measured fixtures | `/tmp/keyif-m7-01b-qa-golden.log`; manifest remains empty |
| Expo export, iOS/Android/web | PASS | `/tmp/keyif-m7-01b-qa-export.log`; `/tmp/keyif-m7-01b-qa-export/metadata.json` |
| Expo Doctor | 20/21; existing four patch mismatches remain | `/tmp/keyif-m7-01b-qa-doctor-retry.log` |
| iOS prebuild including CocoaPods | PASS on authorized retry | `/tmp/keyif-m7-01b-qa-prebuild-retry.log` |
| Full mobile browser suite | PASS: 35 tests (3.2 minutes) | `/tmp/keyif-m7-01b-qa-e2e.log` |
| Signed physical-device Debug build | PASS: BUILD SUCCEEDED | `/tmp/keyif-m7-01b-qa-device-build.log` |
| Physical-device install | PASS: com.keyif.app installed | `/tmp/keyif-m7-01b-qa-device-install.log` |
| Physical-device launch | PASS: CoreDevice launched com.keyif.app; owner confirmed the app opened | `/tmp/keyif-m7-01b-qa-device-launch.log` |
| Checklist steps 3–10 and four review-fix device checks | Owner confirmed app launch only; duplicate Start and scanning Cancel requested next; behavior results pending | |

Device identified through CoreDevice: physical iPhone 17 Pro (`iPhone18,1`), iOS 27.0.1
(24A446), Developer Mode enabled, paired over the local network. The existing signing team and
device provisioning profile were reused. Installed build: Renoda 0.1.0 (1), Debug, iOS 27 SDK,
minimum iOS 17.0; executable built 2026-10-09 22:29:28 +03, SHA-256
`5f0d5a9297ad1ec92b1b792e72f5d61dab8585fd0684ca327e216397a6c07b12`.
Both en/tr InfoPlist.strings, camera usage text and UIKit scene configuration are present. The configured API and web URLs use
`ulass-macbook-pro.local`; Metro, API and web health probes passed. No server was restarted.
The browser run uses a temporary config with `webServer: undefined`, so it cannot start/restart servers.

Initial sandbox failures were environmental: CoreDevice initialization/tmux socket access, CocoaPods
`Spec_Lock`, and Expo Doctor network access. Authorized retries resolved those access failures.
Doctor still reports expo 57.0.26 → ~57.0.27, expo-constants 57.0.20 → ~57.0.21,
expo-linking 57.0.11 → ~57.0.12, expo-router 57.0.24 → ~57.0.25. No dependencies changed.

No new real scan, measured accuracy, true overlapping native BUSY rejection, processing failure,
lost UIKit completion fallback or breakpoint observation is claimed until observed. Existing owner
results in `M7-qa-status.md` are historical and are not a rerun of this checklist on the new build.

Implemented on `feature/mobile-m7`. **Native pod compiled for the simulator; physical-device QA and
2–3 real-scan recordings remain for the owner.** No commits, npm dependency changes, physical-device builds or
installs, or restarts of servers in `keyif:servers` were performed. Generated `apps/mobile/ios/` files are ignored
and untracked.

The smaller permitted option was used: extend the existing `modules/capabilities` iOS module. Android's module
is unchanged, and Android/web retain `UNSUPPORTED`. Support still comes from `capabilityClass === 'A'`.

The full-screen host is presented on the main queue through
`appContext.utilities.currentViewController()`, with a scene activation wait for a foreground-inactive window. It supplies Cancel and
Done, uses **only RoomCaptureView's built-in processing**, returns true from `shouldPresent` after Done stops
the session, and enables **Use scan** only after `didPresent` receives the processed room. The user confirms before dismissal begins. The promise normally settles on dismissal completion; a guarded
2 s fallback settles it and clears BUSY if UIKit omits that completion. This follows Apple's
[RoomCaptureViewDelegate processing callbacks](https://developer.apple.com/documentation/roomplan/roomcaptureviewdelegate).

The bridge reserves the operation before requesting camera permission, rejects overlapping calls with BUSY,
and tears down delegates, observers, scan state and AR tracking on every terminal path. Background notifications
cover both the application and the host's window scene. Session errors become INTERRUPTED; interruptions require
a fresh scan. Cancel is silent in the React UI, and the other native errors have English/Turkish messages. The
host implements NSCoding without restoring or persisting a capture. Native controls have at least 44 pt targets,
localized accessibility labels and a 1.6× font cap.

Serialization whitelists CaptureResult v1 rather than encoding the whole CapturedRoom. Matrices are 16
column-major floats, vectors are x/y/z, parent ids are omitted when absent, doors include their isOpen value,
and floors contain only their transform and local polygonCorners. All known object categories are switched
explicitly to lower-case strings, with an unknown fallback. There are no images, meshes, point clouds or USDZ
exports. The existing CaptureResult type and normalizer were not changed.

The review screen's development-only **Share raw scan JSON** uses React Native's system share sheet with JSON
text. Only development retains the raw result, in memory; discard, a successful save/navigation, scan-again,
account changes and app restart clear it. Production retains only normalized geometry and has no share control.
Review edits do not change the shared raw JSON. A late native result/error is ignored after an account change, so it cannot repopulate another account’s review. Existing outgoing-payload privacy checks still pass.

## Swift / JS API

The existing Expo module name remains `KeyifCapabilities`:

```ts
// Existing native capability query:
getCapabilityClass(): 'A' | 'B';

// Native iOS bridge, registered with AsyncFunction on the main queue:
startCapture(labels: {
  cancel: string;
  done: string;
  confirm: string;
  scanning: string;
  processing: string;
  preview: string;
}): Promise<CaptureResult>;

// Public app-facing JS API, supplies the current i18n labels:
startCapture(): Promise<CaptureResult>;
```

Swift registration is `AsyncFunction("startCapture") { (labels: [String: String], promise: Promise) in ... }`
with `.runOnQueue(.main)`. The helper classes are `RoomCaptureHost` and `RoomCaptureSerializer`.

Rejection codes: `UNSUPPORTED`, `BUSY`, `CAMERA_DENIED`, `CANCELLED`, `INTERRUPTED`, `PROCESSING_FAILED`.
Missing native capture support in an older dev client safely rejects UNSUPPORTED. The result is exactly the
CaptureResult v1 contract in `M7-01a-verification.md`; its `version` is 1, independently of RoomPlan's own version.

## Initial implementation verification (before review fixes)

| Check                                                       | Result                                                              | Output                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm lint`                                                 | Passed                                                              | [log](/tmp/keyif-m7-01b-lint.log)                                                                      |
| `pnpm typecheck`                                            | Whole workspace passed                                              | [log](/tmp/keyif-m7-01b-typecheck.log)                                                                 |
| `pnpm test`                                                 | Whole workspace passed; mobile 43 suites, 527 passing tests, 1 TODO | [log](/tmp/keyif-m7-01b-workspace-tests.log)                                                           |
| Mobile `jest --runInBand`                                   | 43 suites, 528 passing tests, 1 TODO                                | [log](/tmp/keyif-m7-01b-jest.log)                                                                      |
| `expo prebuild --platform ios`                              | Passed, including CocoaPods                                         | [log](/tmp/keyif-m7-01b-prebuild.log)                                                                  |
| Capabilities pod, arm64 iOS Simulator                       | `BUILD SUCCEEDED`                                                   | [log](/tmp/keyif-m7-01b-native-build.log)                                                              |
| Swift host/serializer SDK typecheck with warnings-as-errors | Passed                                                              | [log](/tmp/keyif-m7-01b-swift.log)                                                                     |
| `expo export --platform all`                                | iOS, Android, web bundles emitted                                   | [log](/tmp/keyif-m7-01b-export.log)                                                                    |
| Full mobile browser e2e                                     | 35 tests passed (2.8m)                                              | [log](/tmp/keyif-m7-01b-mobile-e2e.log)                                                                |
| Final capture browser rerun                                 | 1 test passed (7.3s)                                                | [log](/tmp/keyif-m7-01b-capture-e2e.log)                                                               |
| Final mobile ESLint / typecheck                             | Passed after account-change guard                                   | [lint](/tmp/keyif-m7-01b-final-mobile-lint.log), [types](/tmp/keyif-m7-01b-final-mobile-typecheck.log) |
| `expo-doctor`                                               | 20/21 checks passed; same existing four patch mismatches            | [log](/tmp/keyif-m7-01b-doctor.log)                                                                    |

After the final account-change guard, mobile ESLint and typecheck passed again, and the full mobile Jest rerun has **528 passing tests, 1 TODO**. The final capture browser rerun passed (1 test), and all three platform exports passed again; the logs are in the table.

The TODO is explicitly for real iPhone scans; no fabricated goldens were added. The fixture runner already checks
measured wall lengths/ceiling/area, API and room-schema bounds, opening spans on walls, furniture centres inside
the floor (including the accepted 20 cm boundary tolerance), reviewed counts and warnings. Its manifest must
contain 2–3 real recordings once populated. Follow the fixture README below.

CocoaPods registered `CapabilitiesModule.swift`, `RoomCaptureHost.swift` and `RoomCaptureSerializer.swift` in
its generated Sources phase, and `Pods-Renoda/ExpoModulesProvider.swift` imports KeyifCapabilities. The generated
Info.plist contains NSCameraUsageDescription; en.lproj and tr.lproj both contain localized InfoPlist.strings.
UIKit scene support remains enabled. The generated workspace and scheme are now **Renoda**, matching the app
config; the older device-build example using Keyif does not apply to this regenerated project.

The first sandboxed CocoaPods run failed on its cache lock; the approved rerun succeeded. The first simulator
pod build failed at Xcode's cache session file; the approved rerun succeeded. The initial sandboxed browser
probe timed out; the subsequent full suite uses localhost access and reuses existing servers. These are recorded
as environment failures, not native scan results. The SDK typecheck and simulator pod compile are not proof of
camera/LiDAR capture on an iPhone.

Doctor expects `expo ~57.0.27`, `expo-constants ~57.0.21`, `expo-linking ~57.0.12`, and `expo-router ~57.0.25`;
this checkout has 57.0.26, 57.0.20, 57.0.11 and 57.0.24. Dependencies were left unchanged. No API e2e rerun was
needed: this task changes no API, web, worker or shared-package code.

Simulator-only pod compilation command used (no app build/install):

```bash
xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-01b-native-build OBJROOT=/tmp/keyif-m7-01b-native-objects \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-01b-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-01b-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build
```

## Exact owner-run device QA

1. Use the **iPhone 17 Pro**, its existing UDID and signing team. The phone and Mac must share a network.
   Keep the existing API/web/worker/Metro servers running. `apps/mobile/.env.local` must use the Mac's lowercase
   Bonjour hostname for the API and web URLs, as documented in `docs/ops/mobile.md`. Do not restart the server
   session for this task. A new dev-client build is required; an OTA/Metro reload cannot add native Swift code.
2. From the repository root, replace the two placeholders, then run these commands yourself:

   ```bash
   export ROOMPLAN_QA_UDID='<iphone-udid>'
   export ROOMPLAN_QA_TEAM='<apple-team-id>'
   pnpm --filter @keyif/mobile exec expo prebuild --platform ios
   cd apps/mobile/ios
   xcodebuild -workspace Renoda.xcworkspace -configuration Debug -scheme Renoda \
     -destination "id=$ROOMPLAN_QA_UDID" -derivedDataPath build-device \
     DEVELOPMENT_TEAM="$ROOMPLAN_QA_TEAM" \
     -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
   xcrun devicectl device install app --device "$ROOMPLAN_QA_UDID" \
     build-device/Build/Products/Debug-iphoneos/Renoda.app
   xcrun devicectl device process launch --device "$ROOMPLAN_QA_UDID" com.keyif.app
   ```

   Trust the developer certificate in iPhone Settings if required. In the dev-client launcher open the existing
   Metro URL `http://<mac-bonjour-name>.local:8081`. These physical-device commands were **not** run by the agent.

3. Sign in as a premium customer. Go to **My Rooms → create room → Scan your room**. On first consent, check the
   box, tap **Start scan**, allow camera access, and verify one full-screen RoomPlan host opens. Repeated start
   taps must never produce multiple capture hosts. Read the built-in coaching and walk slowly around one room.
4. Tap **Cancel** while scanning. Expect a return to consent with no error toast or room creation. Start again;
   after scanning, tap **Done**. Expect disabled Done during processing, then RoomPlan's processed preview and
   **Use scan**. The React review must not open before Use scan. Cancel this preview once and verify discard.
   Repeat, confirm Use scan, and check the floor, ceiling, openings, furniture counts/visibility and warnings.
5. Tap **Share raw scan JSON** in development review, explicitly choose AirDrop, and save the JSON text on the
   Mac. Repeat for **2–3 measured rooms**. Record tape/laser wall lengths, ceiling height, area, reviewed counts
   and expected warning codes. Add the files and manifest entries using the fixture README. From the repo root:

   ```bash
   pnpm --filter @keyif/mobile test --runInBand captureGolden
   ```

   The TODO should disappear and every measured fixture should pass. Do not use the sample scan as a real golden.

6. Hide one furniture item, edit the name/ceiling and **Save and open editor**. Confirm grey proxy boxes render
   for visible furniture only and remain non-interactive. In React Native DevTools' network panel inspect
   `POST /api/v1/rooms/capture`: only name, ceilingHeight, floorPolygon, openings, capturedObjects and optional
   consent are allowed. No floors, raw transforms, raw identifiers, media, point cloud, mesh or USDZ may be sent.
   Existing Jest/browser privacy assertions also check this payload.
7. Start a fresh scan, background the app (Home/lock) while scanning, return, and verify an interruption message
   and a new-scan retry, with no resumed scan. Repeat backgrounding during processing. If RoomPlan reports a
   session error, expect the same interruption path. If its processing fails, expect the processing-failure
   message, dismissal and a new-scan retry. Do not treat a device run without a naturally occurring processing
   failure as verification of that failure callback.
8. Disable **Settings → Apps → Renoda → Camera** and retry. Expect the localized permission message and no
   capture host. Re-enable Camera and retry successfully. For a first-request denial, use a fresh install or reset
   Location & Privacy deliberately, deny the camera prompt, and verify the same path. Check English and Turkish
   camera prompts on a fresh permission request; changing the app language alone does not reset iOS permission.
9. Check the free-plan class-A card opens Premium plans without starting capture; a class-B phone shows the depth
   note; web has no scan card. Withdraw Room scan consent in Settings, then verify the next scan requires the
   checkbox and existing rooms remain. Scan again must clear review/raw data. Restarting the app must discard an
   unsaved review. Check VoiceOver labels and large text up to 1.6× on both native controls and React review.
10. Record the iOS version, dev-client build, room measurements, screenshots, errors encountered and golden-test
    output here. Physical QA, BUSY bridge rejection under a true overlapping native call, and real-scan accuracy
    remain unclaimed until observed on-device.

## Review-fix device QA (owner-run, not yet performed)

Use the same new dev-client build/install commands above, after these Swift changes. Add all four checks:

1. **Auto-Lock / idle timer:** enable Low Power Mode (30 s Auto-Lock), start a real scan, and walk without touching
   the screen for at least 35–45 s. The phone must stay awake and the scan must continue. Check Done/preview too.
   Cancel or confirm; when back in the app, leave the phone untouched and verify normal Auto-Lock returns. Repeat
   an interruption and processing error if available. If the idle timer was already disabled before the scan,
   verify that it remains disabled afterward rather than being forcibly enabled.
2. **First permission grant:** on a fresh camera permission request, tap Allow and let the system alert finish
   closing. Expect one full-screen scan without an immediate INTERRUPTED toast. The bridge and host wait once for
   this scene's didActivate notification, for up to 3 s. If the notification is missing but the scene is still
   foreground-inactive, the timeout permits it to proceed rather than treating inactivity as backgrounding.
   Background the app during this wait; it must interrupt and allow a fresh retry after foregrounding.
3. **Presentation/dismissal race:** tap Start and immediately press Home or lock the phone while the full-screen
   presentation is animating. Foreground it again; expect an interruption and a working Start retry, never
   permanent BUSY. Repeat with Cancel at the earliest point the native button is visible. Dismissal should wait
   for an in-flight transition. If UIKit omits its completion, the 2 s guard must still settle/reset the operation;
   if an ended host remains visible, its Cancel must dismiss it. Record whether the fallback path was actually
   observed; the ordinary path alone is not evidence that UIKit omitted a callback.
4. **Abort without processing:** with Xcode attached, use breakpoints in captureView(shouldPresent:error:) and
   captureView(didPresent:error:). Cancel a running scan, then background a second running scan. Any shouldPresent
   callback for these aborts must return false, with no processed preview/didPresent result or processing pass.
   Verify the delegates remain installed during stop and are cleared afterward. Then complete a normal scan with
   Done: shouldPresent must return true, didPresent must enable Use scan, and confirmation must still open review.

Also rapidly double-tap Start on the phone: one host, no BUSY toast from the duplicate tap. Check the informal
Turkish native/error wording; the Turkish camera permission description remains unchanged.

## Review fixes implementation and verification — 2026-10-09

Applied all items from `M7-01b-review-fixes.md`:

- Save the pre-scan idle-timer setting immediately before session.run, disable Auto-Lock, and restore that exact
  setting in teardown on every terminal path.
- Wait once for the relevant foreground-inactive scene to activate, with a 3 s timeout and foreground fallback;
  real backgrounding interrupts immediately. Cancel observers/timers on teardown and guard stale wait callbacks.
- Defer dismissal until an active transition completes (or until presentation completes if no coordinator is
  available). A 2 s safety net guarded by finishing/captureID settles once and resets BUSY even if completion is
  lost. An already-ended host can still dismiss through Cancel.
- Mark the phase ended, call stop with the delegates installed so shouldPresent declines processing, then clear
  the delegates and pause AR.
- Use a synchronous useRef guard for native Start/sample actions; React busy state only controls the display.
  Two Jest cases invoke the same rendered handlers before React commits a busy render, cover confirmation and
  cancellation, assert one native call/no toast, and verify controls unlock and retries work only after settlement.
- Change the new Turkish capture error/native instructions to informal singular; leave NSCameraUsageDescription
  unchanged. No XCTest target or changes to the serializer/normalizer/CaptureResult contract.

| Check                                                   | Result                              | Output                                           |
| ------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ |
| Mobile ESLint (`eslint src --max-warnings 0`)           | Passed                              | [log](/tmp/keyif-m7-01b-review-lint.log)         |
| Mobile typecheck                                        | Passed                              | [log](/tmp/keyif-m7-01b-review-typecheck.log)    |
| Focused capture flow Jest                               | 31 tests passed                     | [log](/tmp/keyif-m7-01b-review-focused-jest.log) |
| Full mobile Jest                                        | 43 suites; 530 tests passed, 1 TODO | [log](/tmp/keyif-m7-01b-review-jest.log)         |
| Swift host/serializer SDK typecheck, warnings-as-errors | Passed                              | [log](/tmp/keyif-m7-01b-review-swift.log)        |
| `expo prebuild --platform ios`                          | Passed, including CocoaPods         | [log](/tmp/keyif-m7-01b-review-prebuild.log)     |
| Capabilities pod, arm64 iOS Simulator                   | `BUILD SUCCEEDED`                   | [log](/tmp/keyif-m7-01b-review-native-build.log) |

The first sandboxed prebuild's pod install was blocked on CocoaPods' Spec_Lock cache file; the authorized rerun
completed successfully with cache access. The simulator-only pod build also passed, with no diagnostics in the changed Swift files. The real-scan TODO and phone QA remain pending the owner. No npm dependencies, physical-device
build/install, commits or server restarts. Generated ios files remain ignored.

Files changed **in this review pass**:

- `apps/mobile/modules/capabilities/ios/CapabilitiesModule.swift`
- `apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift`
- `apps/mobile/src/app/rooms/capture.tsx`
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/src/i18n/locales/tr.json`
- `docs/tasks/mobile/M7-01b-verification.md`

## Files added / changed (complete M7-01b work)

- `apps/mobile/app.config.ts`
- `apps/mobile/locales/en.json`
- `apps/mobile/locales/tr.json`
- `apps/mobile/modules/capabilities/ios/CapabilitiesModule.swift`
- `apps/mobile/modules/capabilities/ios/KeyifCapabilities.podspec`
- `apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift`
- `apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift`
- `apps/mobile/src/capture/capture.ts`
- `apps/mobile/src/capture/store.ts`
- `apps/mobile/src/capture/__fixtures__/roomplan/manifest.json`
- `apps/mobile/src/capture/__fixtures__/roomplan/README.md`
- `apps/mobile/src/app/rooms/capture.tsx`
- `apps/mobile/src/app/rooms/capture-review.tsx`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/src/__tests__/captureNative.test.ts`
- `apps/mobile/src/__tests__/captureGolden.test.ts`
- `docs/tasks/mobile/M7-01b-verification.md`
