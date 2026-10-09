# M7-03b verification — Parts 1 and 2

2026-10-09, branch `feature/mobile-m7`. Part 1 and its review fixes were reviewed and committed by the owner.
Part 2 and all ten Part 2 review fixes are implemented and uncommitted. Hardware QA remains for the owner.

## Part 1 changes (previously reviewed)

Paths below are relative to `apps/mobile/` unless prefixed with `docs/`.

- `modules/capabilities/ios/CapabilitiesModule.swift`: six Object Capture functions and progress event; one shared
  `activeOperation` for RoomPlan, AR, object capture and reconstruction. Same-operation cancellation remains allowed;
  another operation (including list/discard while reconstructing) rejects BUSY. Invalid capture IDs reject NOT_FOUND
  before constructing paths. Support is cached once on the main thread in OnCreate; the getter never dispatches
  synchronously to main. The cache conservatively starts unsupported. Simulator support is unsupported and every new
  asynchronous function rejects UNSUPPORTED.
- `modules/capabilities/ios/KeyifCapabilities.podspec`: RealityKit framework.
- `modules/capabilities/ios/CaptureUtilities.swift`: shared admission gate, UUID validation, 1.5 GB threshold, labels,
  canonical path containment (including nonexistent leaves, dangling links and cycles), 4 Hz progress throttle, sticky
  interruption history/grace, empty-folder cleanup policy, separate promise/release gates, and thread-safe support cache.
  Contains no Object Capture SDK symbols and is usable by Quick Look on the simulator.
- `modules/capabilities/ios/ObjectCaptureStore.swift`: backup-excluded Application Support/object-capture/UUID storage;
  Images/Snapshots/Models and flat metadata written before capture; list/discard and cleanup. `hasModel` means raw
  folders have been removed after successful processing, so a partial model left by a killed reconstruction is retried.
- `modules/capabilities/ios/ObjectCaptureModel.swift`: main-actor state machine and SwiftUI ObjectCaptureView controls;
  tracking/feedback, detection warmup/retry, 12-second readiness hint, manual shot, new pass, flip, and notification-based
  pause/resume in interactive states only. Labels come from JS, controls are at least 44 pt and font scaling caps at 1.6.
  ViewThatFits sizes the panel to its content, falling back to scrolling within 35% of screen height. Polling publishes
  only changed values. Background history stays sticky for the scan; activation adds a five-second grace window. The
  readiness timeout appears only during initializing/ready/detecting and never recommends discarding saved photos.
  Cancel is hidden while finishing; the handler also rejects user cancellation after Finish has been requested.
  iOS 18 automatic-capture toggle and iOS 17.4 feedback are guarded for the iOS 17 deployment target.
- `modules/capabilities/ios/ObjectCapturePresentation.swift`: camera permission and scene activation; full-screen Expo
  presenter; saved idle timer; terminal-state teardown followed by a weak session-release gate; settle-once dismissal
  handling, including present-animation dismissal and a two-second lost-completion fallback. After ten seconds of
  teardown, a retained session is logged and the promise settles with the original result/error; the idle timer restores.
  The separate release callback keeps activeOperation/objectCapture BUSY until the weak SDK session is nil. Cleanup
  waits for release: CANCELLED/CAPTURE_FAILED and INTERRUPTED with zero images remove the folder; other INTERRUPTED
  captures keep their images.
- `modules/capabilities/ios/ObjectReconstruction.swift`: sequential/high sensitivity/masking/checkpoints, reduced USDZ,
  intermediate events throttled to 4 Hz, an unconditional final fraction=1 event, matching-ID cancellation, idle-timer restoration, background-failure classification, preserved
  images on failure/cancel, and raw-folder deletion after success. A cancelled request cannot delete an already
  completed cached model.
- `modules/capabilities/ios/ARQuickLookPresentation.swift`: local files restricted to the resolved capture root, bypassing
  downloads/cache, with content scaling disabled. Remote URL/size/cache rules remain intact; HTTP redirects to file
  URLs are rejected.
- `modules/capabilities/tests/CaptureUtilitiesTests.swift`: standalone host-side Swift checks, outside the pod's source
  glob; no XCTest target. Includes interruption/grace, cleanup, deadline/late-release and concurrent-cache regressions.
- `src/objectCapture/objectCapture.ts`: typed optional-module wrapper, unsupported fallbacks, translated errors/labels,
  and progress hook with matching-ID filtering and subscription cleanup.
- `src/__tests__/objectCapture.test.tsx`: wrapper fallbacks, each error in both languages, complete labels, result/argument
  forwarding, and progress filtering, clamping, ID changes, stale-listener protection and unsubscription.
- `src/i18n/locales/en.json`, `src/i18n/locales/tr.json`: Object Capture UI labels and error messages.
- `docs/tasks/mobile/M7-03b-verification.md`: this report.

During Part 1 the owner prototype was read only. That pass added no dependencies, Android native edits, commits, server
restarts, device build/install, API tests, dev DB/object-storage writes or migrations. Camera permission configuration
and its localized plist strings remain unchanged.

## Part 1 review fixes — historical files and results

This review pass changed these nine files; the other Part 1 files listed above were left intact:

- `apps/mobile/modules/capabilities/ios/CapabilitiesModule.swift`
- `apps/mobile/modules/capabilities/ios/CaptureUtilities.swift`
- `apps/mobile/modules/capabilities/ios/ObjectCaptureModel.swift`
- `apps/mobile/modules/capabilities/ios/ObjectCapturePresentation.swift`
- `apps/mobile/modules/capabilities/ios/ObjectReconstruction.swift`
- `apps/mobile/modules/capabilities/tests/CaptureUtilitiesTests.swift`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `docs/tasks/mobile/M7-03b-verification.md`

All ten review items are applied. The support cache is computed once at module creation on main (asynchronously if the
module was created elsewhere); synchronous JS reads use a short lock and never wait for main-thread work. Capture
interruption history remains sticky for the entire scan, protecting delayed SDK failures after resume; a five-second
activation window also protects a resume where no resign notification was observed. Finishing cannot be cancelled by
the user. A ten-second release deadline settles the promise once, independently of the resource-release lock. Late
release performs cleanup and unlocks without settling a second time. Post-flip resume is attempted only in an interactive
state while active; polling also handles a transition into ready after the pause request.

| Review check | Result |
| --- | --- |
| `pnpm --filter @keyif/mobile exec eslint src --max-warnings 0` | Exit 0, no diagnostics |
| `pnpm --filter @keyif/mobile typecheck` | Exit 0, `tsc --noEmit` |
| `pnpm --filter @keyif/mobile test --runInBand` | 46 suites passed; 573 tests passed, 1 existing todo; 0 snapshots |
| `pnpm --filter @keyif/mobile exec expo prebuild --platform ios` | Exit 0; prebuild and CocoaPods completed; package.json unchanged |
| Simulator-only KeyifCapabilities pod build (command below) | `** BUILD SUCCEEDED **`, arm64 iPhone Simulator, signing disabled |
| Standalone Swift helper regressions (command below) | Exit 0; UUID, space, labels, containment, throttle, BUSY, sticky interruption/grace, empty-folder cleanup, timeout settlement/late release, support cache |
| Device-SDK Swift frontend typecheck | Exit 0, all capabilities Swift sources including device-only bodies and Expo entry points; no Swift errors/warnings (dependency include notes in log) |
| `git diff --check` | Exit 0 |

The full Jest run includes existing RoomPlan and AR tests and still emits existing React `act(...)` warnings in messaging
tests. The first prebuild attempt generated iOS successfully but CocoaPods hit its sandbox-restricted Spec_Lock cache;
the authorized retry installed pods successfully. The simulator build emitted existing Expo dependency header
nullability/protocol warnings. No dependencies were changed.

Original Part 1 verification also exported iOS/Android/web bundles successfully and ran Expo Doctor (20/21 checks,
existing patch-version drift). Those two checks were not repeated for this review. Original Doctor recommendations were
`expo` ~57.0.27 vs 57.0.26; `expo-constants` ~57.0.21 vs 57.0.20; `expo-linking` ~57.0.12 vs 57.0.11;
`expo-router` ~57.0.25 vs 57.0.24. Installed versions remain unchanged.

RoomPlan and AR compile in the same pod with the new gate. The standalone admission test covers every active operation
against a new entry and against matching/nonmatching cancellation. Source review confirms RoomPlan/AR reserve the gate
before starting and retain it until their existing dismissal settlement; capture holds BUSY until the actual
ObjectCaptureSession release, including when the ten-second deadline has already settled the promise. UIKit transitions and real SDK capture/reconstruction still require device QA below.

Review logs: `/tmp/keyif-m7-03b-part1-review-{lint,tsc,jest,prebuild,pod-build,helper-tests,full-typecheck}.log`.
Original logs remain under `/tmp/keyif-m7-03b-part1-*.log`.

```sh
xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-03b-part1-native-build OBJROOT=/tmp/keyif-m7-03b-part1-native-objects \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-03b-part1-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-03b-part1-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build

xcrun swiftc -module-cache-path /tmp/keyif-m7-03b-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/tests/CaptureUtilitiesTests.swift \
  -o /tmp/keyif-m7-03b-review-helper-tests
/tmp/keyif-m7-03b-review-helper-tests
```

Additional proof: `/tmp/keyif-m7-03b-full-typecheck.py` invokes `xcrun swiftc -typecheck -swift-version 5
-target arm64-apple-ios17.0` on every `modules/capabilities/ios/*.swift`, with the installed iPhoneOS SDK and existing
prebuilt device framework/header paths. This is frontend checking only: no object files, linking, app build or install.
The all-source frontend check was rerun for this review after the source changes and again after prebuild; it creates
no device binary.

## Accepted prototype omissions

As accepted in the Part 1 review, these prototype features were dropped intentionally:

- Point-cloud review.
- Restart Camera and Retry buttons (Cancel, then start again). The timeout text does not instruct users to cancel once
  photos exist, and Cancel is unavailable while saving.
- Pass number (the photo count is retained).
- A separate flip screen hiding the camera while paused (the capture view remains visible behind flip controls).

## Camera permission text proposed for owner review

The current text describes measuring rooms and says only room geometry is saved to the account. Product capture also
photographs objects and, in Part 2, uploads a chosen product model. Proposed replacements (not applied):

- **en:** Renoda uses the camera to measure rooms and take product photos to create 3D models on this phone. Room geometry
  and the product models you upload are saved to your account.
- **tr:** Renoda, odanı ölçmek ve bu telefonda 3D modeller oluşturmak için ürün fotoğrafları çekmek üzere kamerayı kullanır.
  Oda geometrisi ve yüklediğin ürün modelleri hesabına kaydedilir.

## Part 2 changes

Paths below are relative to `apps/mobile/` unless prefixed with `docs/`.

- `src/vendor/VendorOverview.tsx`: approved-vendor scan card on supported iOS clients, for OWNER and MEMBER alike;
  vendor tools are unchanged.
- `src/app/_layout.tsx`: scan and status routes inside the existing `VENDOR_USER` protected stack.
- `src/app/vendor-scan/index.tsx`, `src/app/vendor-scan/status.tsx`: route entry points.
- `src/objectCapture/ScanScreen.tsx`: saved captures before the picker, vendor-scoped Continue and other-account
  Discard only; paged products with loaded-page search, thumbnails and **current model** labels; four capture tips;
  native capture, reconstruction progress/cancel, review, local Quick Look, upload progress/cancel and accepted state.
  Completed captures retrieve their cached model URL through the existing native method without starting photogrammetry.
  Back steps from tips to picker and review to saved scans/picker. Leaving reconstruction/upload requires confirmation;
  blur/unmount cancels reconstruction, upload or Quick Look as applicable. Late callbacks cannot advance the old flow.
  Only INTERRUPTED capture errors open Resume; cancelled/failed captures return to tips with the same product.
- `src/objectCapture/StatusScreen.tsx`: the exact accepted asset, translated final states/reasons, cleanup warning,
  web panel link and Done. Polling stops on blur and retains its original deadline on refocus/retry.
- `src/objectCapture/Progress.tsx`: accessible progress bar and localized percentage.
- `src/objectCapture/model.ts`: flow types, visibility/resume/current-model/processing rules and route ID validation.
- `src/objectCapture/products.api.ts`: paged products, the existing specific-asset GET endpoint and all-version asset
  lookup for post-send reconciliation using the shared client.
- `src/objectCapture/upload.ts`: React Native XHR multipart USDZ, 300-second timeout, progress and immediate cancellation
  (including pending token lookup/refresh). Uses native session tokens, one 401 refresh/retry, unauthorized handling,
  403 vendor-status refetch and translated 413/ASSET_FORMAT errors. Thrown refresh errors are NETWORK; null refresh
  results call onUnauthorized. ACCOUNT_SUSPENDED signs out with the version captured before sending. At full body
  progress Cancel is hidden and Finishing is shown. TIMEOUT/NETWORK after a fully sent body checks all versions for
  matching fileSize created after upload start; a match follows the accepted path without another POST. Failed checks
  show the uncertainty message, Check again before Upload again, and preserve that requirement across Back/relaunch.
  Account changes prevent late sends and further upload work.
- `src/objectCapture/uploadReceipts.ts`: AsyncStorage acceptance receipts keyed by capture ID with assetId/productId,
  persisted before discard and cleared only after successful discard. Resume silently retries uploaded-folder cleanup;
  retained folders show Already uploaded, Discard and (for the same vendor) View status, never Continue/Upload.
  It also preserves uncertain attempts, including confirmed navigation cancelling a fully sent upload. Failed storage
  writes protect the model and retain an in-process receipt; persistence is retried on entry before cleanup.
- `src/objectCapture/polling.ts`: one request at a time, three-second polling for PENDING/CONVERTING/VALIDATING,
  three consecutive failed polls before reporting an error (success resets the count), abort/timer cleanup and a
  ten-minute hard limit including stalled requests.
- `src/objectCapture/assetReason.ts`: structured worker reason parsing, locale-formatted parameters, scale hint and
  per-issue UNKNOWN translation for unknown codes. Structured `text` is used only without issues; plain legacy/admin
  reasons remain unchanged.
- `src/i18n/locales/en.json`, `src/i18n/locales/tr.json`: all flow strings and the complete web `assetIssues` set,
  including USDZ errors. New controls have accessibility labels, shared 44-point-minimum buttons and the 1.6 text cap.
- `src/__tests__/objectCaptureFlow.test.ts`: eligibility/resume/current-model rules, reasons in both languages,
  processing/final statuses, polling cancellation/deadline/no-overlap regressions.
- `src/__tests__/objectCaptureUpload.test.ts`: fake-XHR multipart/auth/progress/errors, abort, token-lookup cancellation,
  account change, accepted-before-discard ordering and cleanup failure.
- `src/__tests__/objectCaptureScreens.test.tsx`: mocked native capture/resume/reconstruction/preview/upload screens,
  lifecycle cancellation and terminal status/panel navigation.
- `src/__tests__/objectCaptureRecovery.test.ts`: real matcher criteria, API-failure/no-match distinction and receipt
  persistence/cleanup ordering.
- `src/__tests__/vendorOverview.test.tsx`, `src/__tests__/roleGuard.test.tsx`: entry-card and protected-route checks.
- `e2e/web/roles.spec.ts`: approved vendor has no card on web; customer deep links cannot reach either scan route or
  request vendor products.
- `docs/tasks/mobile/M7-03b-verification.md`: this report and owner device QA.

No new dependencies, native changes, commits, server restarts, device build/install or migrations in Part 2. The owner
prototype was not edited. The full authorized mobile web suite used the existing servers and its normal fixture writes;
no real USDZ uploads or object-storage writes were performed. The M7-03a dev migration remains unapplied and must be
applied by the owner before upload/device QA. Part 1 native sources and wrapper remain unchanged in this pass.

## Part 2 review fixes — files

This review pass changed 14 files; the other Part 2 files above remain intact:

- `apps/mobile/src/objectCapture/ScanScreen.tsx`
- `apps/mobile/src/objectCapture/upload.ts`
- `apps/mobile/src/objectCapture/uploadReceipts.ts` (new)
- `apps/mobile/src/objectCapture/products.api.ts`
- `apps/mobile/src/objectCapture/polling.ts`
- `apps/mobile/src/objectCapture/assetReason.ts`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/__tests__/objectCaptureUpload.test.ts`
- `apps/mobile/src/__tests__/objectCaptureFlow.test.ts`
- `apps/mobile/src/__tests__/objectCaptureScreens.test.tsx`
- `apps/mobile/src/__tests__/objectCaptureRecovery.test.ts` (new)
- `apps/mobile/src/__tests__/vendorOverview.test.tsx`
- `docs/tasks/mobile/M7-03b-verification.md`

All ten review items are applied. Additional screen regressions cover supported iOS PENDING/SUSPENDED vendors, both
unapproved routes, mixed-vendor captures, uploaded models across remounts, silent discard retry, double Start/Upload,
real upload-error translations, Finishing, uncertain-upload recovery/resume, Back confirmation/steps and capture error
routing. The thumbnail is decorative and Resume's Retry has the specific Reload saved scans accessibility label.
Acceptance receipts fix the original claim, which previously applied only within the active screen: a retained folder
is now protected across relaunch after its receipt is persisted. Reconciliation uses the requested timestamp/file-size
heuristic, not a server idempotency key; real network recovery and local-storage durability remain device QA.

## Part 2 review results

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/mobile exec eslint src --max-warnings 0` | Exit 0, no diagnostics |
| `pnpm --filter @keyif/mobile typecheck` | Exit 0, `tsc --noEmit` |
| `pnpm --filter @keyif/mobile test --runInBand` | 50 suites passed; 660 tests passed, 1 existing todo; 0 snapshots |
| `pnpm --filter @keyif/mobile test:e2e:web` | 35 passed (2.8m), existing servers |
| `pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m7-03b-part2-review-export` | Exit 0; iOS, Android and web exported |
| `git diff --check` | Exit 0 |

Jest retains existing messaging `act(...)` warnings. The first concurrent full Jest invocation exited without a test
failure diagnostic or summary; a standalone rerun passed, and the final run after the last source change passed again.
Exports verify the JS bundles; native capture, Quick Look and real uploads are mocked in Jest and still require hardware
QA. No prebuild, pod build or device-SDK check was needed for this JS-only pass. Browser tests verify web eligibility and
routing, not the native flow. A sandbox localhost probe failed; the authorized browser run first checked existing Metro
and then reused the running servers, without starting or restarting them.

Logs: `/tmp/keyif-m7-03b-part2-review-{lint,tsc,jest,e2e,export}.log`.
Bundles: `/tmp/keyif-m7-03b-part2-review-export`.
Original Part 2 logs remain under `/tmp/keyif-m7-03b-part2-*.log`.

## Owner device QA — native Part 1

Not run here. Owner builds/installs a dev client after review. Use the Part 2 screens for the normal path and an owner
QA harness/debugger for the native edge cases. These native checks require no DB migration or upload.

1. On a supported LiDAR iPhone with iOS 17+, check `getObjectCaptureSupport()`. Also check simulator, Android/web, a
   non-LiDAR phone and an older client: unsupported; simulator new calls reject UNSUPPORTED; older clients never attempt
   missing methods. On hardware, both SDK support checks must pass. Test cold start and JS calls while main is busy: the getter must
   not deadlock, and the cache must report supported after its one-time main-thread initialization.
2. Call `startObjectCapture({productId, productName, vendorId})`. Deny camera access and verify CAMERA_DENIED, then allow
   it in Settings and retry. Verify capture opens only after the permission alert's scene activation. Test less than
   1.5 GB free: STORAGE_FULL without starting a camera session.
3. Verify the UUID folder, backup exclusion and metadata exist before session start. Capture a chair-sized object:
   detect/reset, manual shot, complete a pass, new pass, prepare flip, cancel flip, then flip and finish. Test tr/en,
   VoiceOver and the 1.6 text-size cap; every control remains reachable, the panel uses only its content height (at most
   35%), and bounding-box handles, the object base and capture dial remain visible/usable. Verify that after a flip,
   Detect becomes enabled again. Trigger poor light/tracking/distance feedback: the 12-second timeout appears only in
   initializing/ready/detecting, never during capturing/finishing, and does not recommend Cancel. While saving, Cancel
   is hidden and a stale cancellation callback cannot discard the scan. Inspect publications with Instruments/breakpoints:
   unchanged 10 Hz polls do not re-render ObjectCaptureView.
   Background/foreground during capture: pause/resume; a flip pause survives foreground return. Test initializing → ready
   while inactive: pause only once interactive. A phone call and delayed failure after resume (including within the five
   seconds after activation) must produce INTERRUPTED and keep nonempty images. No pause/resume calls occur during
   initializing/finishing/completed/failed.
4. During room capture/AR/object capture/reconstruction, try each other operation and list/discard: BUSY. Matching
   reconstruction cancellation must work; another capture ID must not cancel it. Also attempt AR cancellation during
   another operation: BUSY. Retry each operation after settlement. Stress rapid finish/cancel and backgrounding during
   presentation/dismissal; every promise settles once and the idle timer returns to its previous value.
5. Finish capture; inspect `{captureId,imageCount}` and saved images. Start reconstruction immediately. With native
   breakpoints, verify normal settlement waits for the weak session reference to become nil before photogrammetry
   starts. For the deadline path, use the debugger to retain the terminal SDK session: after about ten seconds, the
   original promise settles once, the idle timer restores and the retention case is logged, but reconstruction and
   other operations still return BUSY. Release the debugger's reference: the lock clears without another settlement.
   Observe matching progress events in [0,1], at most 4/s for intermediate events; success always emits a final 1.0,
   even immediately after another progress event. Success returns a local model
   URL and byte count, removes Images/Snapshots, and keeps only model.usdz plus metadata. List now reports `hasModel`.
6. Cancel capture: CANCELLED and folder removed. Force a capture failure: CAPTURE_FAILED and folder removed. Interrupt
   presentation/module lifetime: INTERRUPTED with saved images discoverable by list. Interrupt before the first photo:
   the empty folder is deleted on session release and is absent from list. Kill after successful capture and
   relaunch: list includes the capture and reconstruction can continue.
7. Cancel reconstruction: its original promise rejects CANCELLED and images remain for retry. Background during
   reconstruction; if the SDK fails, expect INTERRUPTED and retry after returning. Kill mid-reconstruction and relaunch:
   a partial USDZ is not listed as complete; reconstruction retries from the saved images. Reconstruction failure keeps
   images and returns RECONSTRUCTION_FAILED. Idle timer restores on every outcome.
8. Preview the result through `presentARQuickLook(uri, productName)`: true scale, no download/cache creation. Reject a
   file outside the capture root, a sibling-prefix path and a symlink escaping it. Verify remote product AR still opens
   under the existing URL/50 MiB rules. Discard the capture and verify it disappears from list; invalid IDs return
   NOT_FOUND without constructing an external path.

## Owner device QA — full M7 vendor flow

Not run here. Apply the M7-03a dev DB migration yourself before testing USDZ uploads; this pass did not apply it.

1. Sign in as an APPROVED vendor on a supported LiDAR iPhone/iOS 17+. Check both OWNER and MEMBER see the scan card,
   the tools list is unchanged, and pending/suspended vendors do not see it. Check web, Android, a non-LiDAR iPhone and
   an older native client show no card. Customers cannot reach the scan/status routes.
2. Enter with saved captures first. Same-vendor photos offer Continue/Discard; completed models continue straight to
   Review without new reconstruction. Switch accounts/vendors: other-vendor captures show only Discard, without
   exposing the old product name. Discard removes the folder. Pick another product, search loaded pages and load more;
   check thumbnails and **current model** states, including a live current asset with a newer version awaiting review.
3. Read the four tips; scan a chair-sized object with one flip, manual shots and another pass. Verify Detect becomes
   available again after the flip. Finish, observe reconstruction percentage/cancel and the keep-app-open notice, then
   preview the local USDZ at true scale. Test Turkish/English, VoiceOver, 44-point targets and large text up to 1.6.
4. Cancel before capture via Back, cancel within native capture, cancel reconstruction, close Preview, cancel upload
   and discard Review. Reconstruction/upload cancellation must retain the local data for retry; native capture cancel
   follows its reviewed cleanup rules. Rapid taps must not start duplicate operations. Leave the JS screen while an
   operation is pending: reconstruction/upload Back must first ask for confirmation; Keep working must not cancel.
   Confirmed leaving cancels work. At 100% sent, Cancel is hidden and Finishing appears; leaving then records uncertain
   acceptance for resume. Tips Back returns to picker; Review Back returns to saved scans/picker. No late callback should
   start reconstruction or navigate to status. Cancelled/failed capture returns to tips for the same product; only
   INTERRUPTED opens saved scans. Check decorative thumbnails and the Reload saved scans VoiceOver label.
5. Background during reconstruction; if interrupted, return and Continue to retry. Kill after successful capture,
   relaunch and Continue from saved images; repeat after a completed reconstruction to confirm direct Review. Retry
   BUSY after a delayed native session release without deleting the saved capture.
6. Upload over Wi-Fi. Verify progress, the 300-second timeout path, cancellation/retry and the multipart USDZ request.
   Exercise one expired-token 401 refresh/retry, repeated 401 sign-out, 403 vendor-status refresh, 413 and ASSET_FORMAT.
   Switch accounts during token lookup/upload: the old flow must not send a new request for the new account.
7. On 202, verify status uses that exact asset ID, local data is discarded only after acceptance, and a cleanup failure
   shows the warning without another upload. Kill/relaunch after acceptance with a retained model: silent cleanup retry
   succeeds or Already uploaded offers only Discard/View status, never Upload. Verify the receipt is removed after
   successful discard. Interrupt network after full body send: matching new fileSize/createdAt recovers the asset with
   no second POST; a failed check shows Check again before Upload again. Back/relaunch retains this check requirement.
   Thrown refresh errors keep the session and show NETWORK; null refresh expires it; ACCOUNT_SUSPENDED signs out.
   Observe three-second processing polling, tolerate two consecutive failures, report the third, and reset the count
   after success. Blur stops polling; refocus resumes
   within the original ten-minute deadline, and timeout offers the web panel. Verify ADMIN_REVIEW shows Sent for review,
   VALIDATED shows live, and REJECTED/FAILED show localized structured USDZ reasons. Mixed known/unknown codes must show
   both the known translation and UNKNOWN, with English text used only when there are no issues.
8. Open the panel at `/vendor/products/<productId>/model`; an admin approves the uploaded model there. Verify the public
   product page shows the 3D preview and View in your room. Check iOS Quick Look at true scale and the M7-02 Android
   Scene Viewer HTTPS entry on the S24. Done returns to the vendor overview.
