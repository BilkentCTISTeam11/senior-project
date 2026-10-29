# M7-06e verification — phone-test fixes

Implemented on `feature/mobile-m7`, starting at HEAD `16bd540`, on 2026-10-10. The task's Architect review and subsequent `M7-06e-review-fixes.md` govern this work. Changes are uncommitted.

## Delivered behavior

- **B5:** Capture errors persist in a `Card` with an alert/live-region `Text` above Start. Active errors also toast; inactive/background errors do not. Errors received while inactive/backgrounded queue one `AccessibilityInfo` announcement on the next return to active. The pending ref is then cleared; errors received while active never announce on later returns. The next Start clears the message, and `CANCELLED` remains silent. Existing native/normalizer translations and the raw-scan-kept suffix are preserved.
- **D3:** `CaptureUtilities.swift` contains the pure mapped-key detection-blocking policy. Only `tooDark`, `outOfView`, `tooClose`, `tooFar`, and `notDetected` block detection. `lowLight` remains a warning and also shows `detectHint` when Detect is enabled. Tracking, warmup and retry timing remain intact. The existing EN/TR surface tip now recommends a plain, matte, contrasting surface rather than a patterned rug.
- **B1:** My Rooms offers Scan summary / Tarama özeti for CAPTURE rooms. The customer Stack registers `rooms/[id]/scan-summary`, and the screen redirects guests before rendering summary data. `useRoom(id)` fetches `GET /api/v1/rooms/{id}`. The screen validates `Room.document` with `RoomDocumentSchema.safeParse`, renders an error/retry state for invalid data, and displays the current plan, floor-edge wall count, openings, furniture count, ceiling height, server `Room.area`, localized object labels, and visible/hidden text. A sentence explains that the summary includes current editor changes, while the hints card explicitly describes the original scan.

### Local summary data and privacy

`summaryStorage.ts` stores one list under `keyif.capture-summary.<principalId>`. Each entry contains only `{ roomId, savedAt, hints, warnings, objects: [{ category, attributes? }] }`. Nested Zod schemas whitelist known hint/warning codes and parameters and supported attribute enum values, stripping other keys. No raw geometry, native identifiers, source IDs, session metadata or file references are stored. The capture API payload remains unchanged; existing payload-denylist tests pass.

The write starts immediately after the room ID is set, guarded by the existing capture-input identity check, before design creation. Its rejection is caught so storage failures cannot fail saving. Upserts are idempotent by room ID, mutations are serialized per account, and only the newest 50 entries remain.

`deleteRoomScans` purges summaries in its `finally`, even if the native module is missing or throws. A cutoff removes only entries with `savedAt < beforeEpochMs`; Delete all raw scans removes all entries for that account. The summary screen invokes `usePurgeWithdrawnRoomScans` and hides cached hints and attributes whenever CAPTURE consent is inactive or still unknown. The hints card shows a spinner while account consent or the purge is pending, “Hints need room scan consent.” / “İpuçları için oda tarama onayı gerekir.” when consent is inactive, and the “only available on the phone that scanned this room” note only when consent is active and no local entry exists. Hint and warning row keys include an index suffix so repeated codes render independently. Attribute names are used only when both object-array lengths and the category at the same index match.

My Rooms passes `rooms.dataUpdatedAt` into orphan pruning, and skips pruning while the rooms query is fetching or in an error state. An unlisted entry is pruned only when `savedAt < dataUpdatedAt - 60_000`; summaries written during a refetch and entries exactly at the grace boundary survive until a later successful fetch. Successful room deletion removes its local entry. Logout and account deletion **keep** local summary entries, partitioned per account, like raw scans; changing accounts does not expose another account's cached summary.

## Review-fixes verification (latest)

Applied all five review items on the same branch and HEAD. In addition to the behavior above, the redundant second input-identity check in `saveCapture` was removed; the original guard immediately after the room-creation response remains. EN/TR surface guidance now uses “object” / “Nesneyi” consistently with neighboring tips.

| Requested check | Latest result / evidence |
| --- | --- |
| Mobile eslint (`pnpm exec eslint . --max-warnings 0` from `apps/mobile`) | Passed: [log](/tmp/keyif-m7-06e-review-eslint.log) |
| Mobile typecheck | Passed: [log](/tmp/keyif-m7-06e-review-typecheck.log) |
| Full mobile Jest | 57 suites passed; 807 tests passed, 1 existing TODO: [log](/tmp/keyif-m7-06e-review-jest.log) |
| Full browser suite, no-server config | Passed: 36/36 tests in 2.9 minutes, using existing servers only: [log](/tmp/keyif-m7-06e-review-e2e.log), [config](/tmp/keyif-m7-06e-playwright.config.ts) |
| Swift simulator SDK typecheck, warnings-as-errors | Passed, no diagnostics: [log](/tmp/keyif-m7-06e-review-swift-typecheck.log) |
| ObjectCapture iPhoneOS SDK typecheck, warnings-as-errors | Passed, no diagnostics; typecheck only, no device build: [log](/tmp/keyif-m7-06e-review-object-swift-typecheck.log) |

The strengthened tests verify the strict orphan-prune grace boundary and a later successful prune, both fetching/error guards and forwarding the fetch timestamp, one-time background announcements and zero later announcements for active errors, and clearing an unannounced pending message on Start. They compare the stored v2 object categories/attributes against normalized metadata and inspect the actual AsyncStorage JSON for absence of `sourceId` and `identifier`. Storage failures cover both a failing disk write and a rejected upsert, allow an event-loop turn for rejection reporting, and assert that no `unhandledRejection` handler is called. Screen tests exercise a cached summary during a pending withdrawal purge, active-consent purge loading, account-consent loading, consent-required copy in EN/TR, original-scan copy, and repeated hint/warning codes. The browser test now expects consent-required copy after withdrawal.

The current summary screen was also visually checked in the [browser screenshot](/tmp/keyif-m7-06e-scan-summary.png); the original-scan line and all summary content fit the phone layout.

The first focused run's new spinner assertions used `getByRole`, which does not match the existing Spinner wrapper in React Native Testing Library. The assertions now check the loading label and its `progressbar` role; the full Jest run passes without console warnings.

Only the listed review checks were rerun. Earlier workspace, helper, prebuild/pod-build, exports, Doctor and React-resolution results below are retained as initial-implementation evidence; they are not new review runs.

```sh
# From apps/mobile
pnpm exec eslint . --max-warnings 0
# From the repository root
pnpm --filter @keyif/mobile typecheck
pnpm --filter @keyif/mobile test --runInBand
TMPDIR=/tmp/keyif-m7-06e-tmp pnpm --filter @keyif/mobile test:e2e:web \
  --config /tmp/keyif-m7-06e-playwright.config.ts
```

The Swift typecheck commands are unchanged and are reproduced below; review output uses the `review-*` log paths above. No dependencies, builds, server starts/restarts, commits, or QA-status edits were made during this review pass.

## Initial implementation verification (before review fixes)

| Check | Result / evidence |
| --- | --- |
| Workspace lint | Passed: [log](/tmp/keyif-m7-06e-final-lint.log) |
| Workspace typecheck | Passed for mobile, web, API, worker and packages: [log](/tmp/keyif-m7-06e-final-typecheck.log) |
| Workspace tests | Passed: non-mobile Vitest suites have 303 passing tests and 2 existing skips; mobile Jest has 57 passing suites, 797 passing tests and 1 existing TODO: [log](/tmp/keyif-m7-06e-final-workspace-test.log) |
| Final i18n / screen / rooms integration checks | Passed after the final summary-hints heading change: [log](/tmp/keyif-m7-06e-final-focused-jest.log) |
| Standalone Swift helpers, warnings-as-errors | Capture utilities and RoomScanStore tests passed: [capture log](/tmp/keyif-m7-06e-swift-host.log), [store log](/tmp/keyif-m7-06e-room-scan-host.log) |
| Swift simulator SDK typecheck, warnings-as-errors | Passed: [log](/tmp/keyif-m7-06e-swift-typecheck.log) |
| Object-capture iPhoneOS SDK typecheck, warnings-as-errors | Passed; compiler typecheck only, no device binary/build/install: [log](/tmp/keyif-m7-06e-object-swift-typecheck.log) |
| iOS prebuild with CocoaPods | Passed on approved retry: [log](/tmp/keyif-m7-06e-prebuild-retry.log) |
| Simulator-only `KeyifCapabilities` pod build | Passed on approved retry: [log](/tmp/keyif-m7-06e-pod-build-retry.log) |
| Expo export iOS, Android, web | Passed with `--platform all`: [log](/tmp/keyif-m7-06e-final-export.log), [output](/tmp/keyif-m7-06e-export) |
| Full browser suite, temporary config without servers | Passed: 36/36 tests using existing servers only: [log](/tmp/keyif-m7-06e-e2e-final.log), [config](/tmp/keyif-m7-06e-playwright.config.ts) |
| Expo Doctor | 20/21 checks passed. Existing versions trail the checked patch requirements: Expo 57.0.26 → ~57.0.27; constants 57.0.20 → ~57.0.21; linking 57.0.11 → ~57.0.12; router 57.0.24 → ~57.0.25. Dependencies were left unchanged: [log](/tmp/keyif-m7-06e-doctor-retry.log) |
| React resolution | Mobile directly resolves React and React DOM 19.2.3. `pnpm why react --depth=10` also lists workspace web 19.2.8 and Prisma Studio 19.3.0: [resolution](/tmp/keyif-m7-06e-mobile-react-resolution.log), [graph](/tmp/keyif-m7-06e-react.log) |

New automated coverage checks active/inactive/background interruption behavior, announcements, retry clearing, summary write timing before design failure, storage failure isolation, discarded-input guards, nested storage allowlists, concurrent account writes, retention/idempotency, orphan pruning, room deletion, native-absent/throwing cutoff and full purges, attribute alignment, guest access, invalid documents, EN/TR summary rendering, and immediately hiding cached hints after withdrawal. The browser capture flow saves a sample CAPTURE room, opens its summary from My Rooms, checks the plan/counts/list, and verifies withdrawal hides local hints. A separate browser test checks the guest deep link.

The initial browser run was blocked by sandbox permissions. The first approved run had 34 passes and two failures: the new capture test had skipped normal room onboarding (corrected in test setup); the existing freeform configurator Back-to-My-Rooms expectation returned `/` once and passed on the subsequent full run. Sandbox prebuild and pod-build attempts failed on CocoaPods access and Xcode module-cache access respectively; their approved retries succeeded. The successful pod build still emits upstream framework-header nullability/protocol warnings, no-symbol libtool warnings, and existing target-order/Hermes script-phase warnings. The standalone Swift typechecks emit no diagnostics.

## Reproducible commands

All temporary outputs/config/cache paths use the task prefix. Dependencies were already installed; no npm dependencies or dependency-file changes were made.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @keyif/mobile test --runInBand i18n scanSummary roomsSummaryIntegration
TMPDIR=/tmp/keyif-m7-06e-tmp pnpm --filter @keyif/mobile test:e2e:web \
  --config /tmp/keyif-m7-06e-playwright.config.ts
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m7-06e-expo-home \
  TMPDIR=/tmp/keyif-m7-06e-tmp pnpm --filter @keyif/mobile exec expo export \
  --platform all --output-dir /tmp/keyif-m7-06e-export
```

Swift simulator typecheck:

```sh
TMPDIR=/tmp/keyif-m7-06e-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/RoomScanStore.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureModel.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-06e-swift-cache -warnings-as-errors
```

The simulator excludes ObjectCapture SDK code, so that code was separately **typechecked** with:

```sh
TMPDIR=/tmp/keyif-m7-06e-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureStore.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureModel.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.0.sdk \
  -target arm64-apple-ios17.0 \
  -module-cache-path /tmp/keyif-m7-06e-ios-sdk-cache -warnings-as-errors
```

Prebuild and simulator-only pod build:

```sh
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m7-06e-expo-home \
  TMPDIR=/tmp/keyif-m7-06e-tmp CP_HOME_DIR=/tmp/keyif-m7-06e-cocoapods \
  CP_CACHE_DIR=/tmp/keyif-m7-06e-pod-cache \
  pnpm --filter @keyif/mobile exec expo prebuild --platform ios
TMPDIR=/tmp/keyif-m7-06e-tmp CFFIXED_USER_HOME=/tmp/keyif-m7-06e-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-06e-native-build OBJROOT=/tmp/keyif-m7-06e-native-objects \
  CACHE_ROOT=/tmp/keyif-m7-06e-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m7-06e-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-06e-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-06e-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build
```

## Owner phone steps — pending device verification

1. **B5:** Start a room scan, background the app during scanning, then return. Confirm the translated interruption alert remains above Start, VoiceOver announces it once on return when pending, and the next Start clears it. Later background/active cycles should not re-announce the same message. Cancel should stay silent. An error received while active should also toast and stay inline, with no announcement on later returns.
2. **D3:** In normal evening light, place the object on a plain, matte surface that contrasts with it. Let tracking stabilize and confirm Detect is enabled even if the low-light warning appears; the Detect hint should also appear. Check true darkness, too-close/too-far and out-of-view still prevent detection, and retry timing still works.
3. **B1:** Save a room capture and open the editor. Return to My Rooms → ⋯ → Tarama özeti. Confirm the current plan, counts, ceiling/area, localized object list, visible/hidden text, hints and warnings. Make an editor change and reopen to check the summary reflects the current room. Check an account/device with active CAPTURE consent but without local metadata shows the “only on this phone” note. Confirm the original-scan explanation appears above the hints. Withdraw CAPTURE consent and confirm hints/attributes disappear, the card shows loading while the purge is pending, then the consent-required message; Delete all raw scans should clear summaries too.

B5's cause remains **plausible, unproven**: the toast timer may run while backgrounded, or the toast may be hidden under the native modal. The persistent inline fix covers both. Browser/Jest tests cannot prove native RoomPlan interruptions or evening-light ObjectCapture behavior; owner device QA remains required.

F7 blur-commit stays, accepted by the owner on 2026-10-10. `M7-qa-status.md` was not edited; the owner maintains it. No physical-device build/install, commits, server starts or restarts were performed. No files outside mobile and this verification document were changed; the supplied task file remains as received.
