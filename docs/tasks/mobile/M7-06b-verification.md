# M7-06b — Raw scan library implementation and verification — 2026-10-09

Implemented on `feature/mobile-m7`, on top of M7-06a commit `445b93e`, including the architect overrides.
No commits, dependency additions/updates, physical-device builds/installs, or server restarts. All temporary,
cache, build, export, trace and log paths use `/tmp/keyif-m7-06b-*`. Prebuild regenerated ignored native files
under `apps/mobile/ios/`; they are not included in the implementation changes.

## Behavior

The Foundation/CryptoKit store runs on the simulator too. It writes the serializer's geometry-only JSON under
Application Support `room-scans/<sha256(ownerKey)>/<epochMillis>-<UUID>.json`. Owner keys must match
`^[A-Za-z0-9_-]{1,64}$`; file ids require a 13-digit epoch prefix and a valid uppercase UUID. Root, owner and
file paths use the existing symlink-aware `isCapturePathContained` helper. The root is excluded from backup,
owner directories have complete file protection, and JSON writes are atomic with complete file protection.

Confirmation saves after the JSON validity check and before resolving capture. A failed write logs a generic
message and returns `rawScan: null` while allowing normal review. A subsequent JS normalization failure leaves
a successful native save on disk and adds the translated Settings sharing hint to its error toast. Raw files
never enter the API save payload.

Pruning uses filename timestamps only: newest 10 per owner, at most 30 across the device, and removal of files
older than 14 days or more than one day in the future. It runs on a utility queue after saves and module
creation, and also on list/share lookups. A lock
serializes saves, directory snapshots, deletion and pruning. List takes only a name snapshot under the lock;
its device-wide prune and protected JSON summary parsing run after releasing that lock, so main-thread saves
do not wait behind summary parsing. Single-file share/delete lookup prunes first and rejects expired ids even
if removal could not complete. Pruning never reads JSON. A missing owner directory lists as empty; an existing
unreadable directory rejects and the screen shows error/retry. Protected/corrupt JSON reads are handled without
a crash. Listings are newest first; counts are optional if JSON cannot be
read or parsed. `version` is `null` when the protected/corrupt JSON does not yield a recognized version, and
`bytes` falls back to 0 if size metadata is unavailable. These are library metadata, not changes to CaptureResult.

The four library bridge methods run on Expo's default serial queue, independently of `activeOperation`/BUSY.
They never touch main-isolated capture state. Invalid owner keys reject `INVALID_OWNER`; invalid/missing file
ids reject `NOT_FOUND`. Deleting all from an existing but unreadable owner directory rejects rather than
reporting false success; an absent directory is a successful no-op. Delete all attempts every eligible file,
collects failures and rejects once after the loop. JS clears eligible review references and invalidates the
list in finally, including partial/failed deletion, so remaining files can be retried from the refreshed list.
Android/web/clients without library functions list an empty array; deletion wrappers
are harmless no-ops and file sharing rejects `UNSUPPORTED`.

`ownerKey` travels separately from labels through startCapture → presentCapture → RoomCaptureHost. New clients
resolve `{result, rawScan}` at the existing guarded promise settlement. JS detects old clients by the absence
of `listRoomScans`, calls startCapture with only labels, and handles their bare v1/v2 result. The JS result is
`{scan, rawScan}`. An absent authenticated principal rejects `UNSUPPORTED` before native lookup.

Review state contains `rawScanId`, not raw JSON. Production review shares only `Share.share({url})`, using the
native file URL, with no message/title or JSON text. It hides the action without an id. Saved files remain
available after leaving or saving review; discard/save/account switches clear only the memory reference.

Settings shows Raw scans on class-A iOS regardless of consent. The privacy header appears for either this row
or active capture consent. The new top-level `settings/raw-scans` Stack screen lists localized timestamps, sizes
and optional counts, with share, confirmed delete/delete-all, empty/error states, and a retention footnote.
It waits for consent loading and the withdrawn-consent purge before enabling the list query. Its query is
`['rawScans', principalId]`, with `staleTime: 0` and refetch on route/app focus; the first route-focus refetch is
skipped because mounting or enabling the query already fetches it. A null principal shows the empty state
without native calls. Changing accounts uses a separate query and resets confirmations.

The withdrawn-elsewhere purge hook runs in **Settings and the Raw scans route**. Successful purges are
remembered once per login session; failed attempts settle the current mount and are retried on a later hook
mount. Concurrent hooks share one in-flight attempt. It runs when CAPTURE consent has been withdrawn and no
active CAPTURE consent exists, using the latest valid `withdrawnAt` **minus a five-minute clock-skew margin**.
Only files strictly older than that adjusted cutoff are deleted. The list stays disabled and hides cached rows
until the purge attempt settles. A new scan made after withdrawal survives while waiting for a new grant on save. Local withdrawal first attempts deletion with
`Date.now()`, shows the generic error toast on local failure, then still calls the server. Local deletion still
happens if the server fails. Deletion finally blocks clear an eligible review id and invalidate the owner's
list even when native reports partial failure. An account change during the local withdrawal step prevents the old action from calling the server as the
new account.

**Logout and account deletion leave the per-account files until expiry.** Files have a 14-day expiry; cleanup
runs on the next app launch, list, save or share, rather than on a background timer. Logout clears review/query
state and resets the session purge marker;
signing back into the same account can access its retained files. Another account accesses its own folder.
Remote-withdrawal purge markers reset on logout/account switches, not on token refresh or Settings remount.

EN/TR consent names Renoda and appends the architect's exact raw-file retention/share wording. Turkish keeps
the curly apostrophes, including `Renoda’ya` and `taramalar’dan`. `NSCameraUsageDescription` and its translations
are unchanged. The fixture README now describes sharing a real `.json` file from review or Settings.

## Review fixes and current verification — 2026-10-09

Applied all eight items in `M7-06b-review-fixes.md`:

- Native delete-all attempts every eligible file, collects removal/metadata failures and throws at the end.
  Both JS delete wrappers run review-id cleanup and list invalidation in `finally`. Local withdrawal shows a
  generic error for failed deletion while still making the server call; a subsequent offline server failure
  does not undo local file deletion.
- Pruning rejects filenames more than one day into the future. The shared expiry predicate also prevents
  single-file sharing/deletion after retention expiry, even if physical pruning fails. Lookup prunes first.
- Purge success is marked only after deletion resolves, with a five-minute server-clock skew margin. Failed
  attempts can retry on later mounts; Settings and Raw scans share an in-flight job, and an old-session job
  cannot mark a new session as purged. Raw scans disables its query and hides cached rows until settlement.
- List snapshots only directory names while holding the lock; protected JSON reads and device-wide prune run
  after unlocking. Existing unreadable folders reject instead of masquerading as an empty library.
- The first focus refetch is skipped, including when a purge initially holds the query disabled. Subsequent
  route focus still refetches.
- The shared filename includes the scan's creation time; this disclosure is accepted. Expiry cleanup runs on
  the next app launch/list/save/share. Logout and account deletion keep files until that cleanup, with the
  14-day expiry and count limits still applying. Complete file protection can interrupt a long AirDrop if the
  phone locks; owner QA must check this and retry unlocked if needed.

| Required review check                       | Result                                                                                                         | Evidence                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Mobile `eslint src --max-warnings 0`        | Passed, exit 0                                                                                                 | [log](/tmp/keyif-m7-06b-review-lint.log)         |
| Mobile typecheck                            | Passed, exit 0                                                                                                 | [log](/tmp/keyif-m7-06b-review-typecheck.log)    |
| Full mobile Jest                            | **52 suites, 717 tests passed, 1 TODO**, exit 0                                                                | [log](/tmp/keyif-m7-06b-review-jest.log)         |
| Focused library/capture Jest                | 3 suites, 93 tests passed, exit 0                                                                              | [log](/tmp/keyif-m7-06b-review-focused-jest.log) |
| Standalone Swift pure-helper checks         | Passed, exit 0: owner/name validation, expiry/future boundaries, future-file slot exclusion, owner/device caps | [log](/tmp/keyif-m7-06b-review-helpers.log)      |
| Swift SDK typecheck with warnings-as-errors | Passed, exit 0                                                                                                 | [log](/tmp/keyif-m7-06b-review-swift.log)        |
| Simulator-only KeyifCapabilities pod build  | **BUILD SUCCEEDED**, exit 0; final store recompiled                                                            | [log](/tmp/keyif-m7-06b-review-native-build.log) |
| `git diff --check`                          | Passed                                                                                                         | Final working-tree check                         |

Added eight Jest regressions: finally cleanup after partial/individual failures, purge-before-list ordering,
first-focus fetch count, purge retry after failure, unreadable-folder error/retry, skew-margin preservation,
and direct-entry consent-loading/purge gating.
Updated the existing cutoff and local-withdrawal failure cases. The standalone Swift test invokes the actual
store's pure helpers on the Mac; it uses no application storage, simulator app or physical device.

The exact review Swift SDK command:

```bash
TMPDIR=/tmp/keyif-m7-06b-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/RoomScanStore.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-06b-swift-cache \
  -warnings-as-errors > /tmp/keyif-m7-06b-review-swift.log 2>&1
```

Standalone pure-helper command (warnings-as-errors, with all output under the task's temporary paths):

```bash
TMPDIR=/tmp/keyif-m7-06b-tmp xcrun swiftc \
  -module-cache-path /tmp/keyif-m7-06b-helper-cache -warnings-as-errors \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/RoomScanStore.swift \
  apps/mobile/modules/capabilities/tests/RoomScanStoreTests.swift \
  -o /tmp/keyif-m7-06b-room-scan-helper-tests > /tmp/keyif-m7-06b-review-helpers.log 2>&1
TMPDIR=/tmp/keyif-m7-06b-tmp /tmp/keyif-m7-06b-room-scan-helper-tests \
  >> /tmp/keyif-m7-06b-review-helpers.log 2>&1
```

The simulator pod build reused the exact previously approved command below. Its initial successful output was
archived before rerunning; review output was copied to the review log. The final pod build has the existing
manual target-order and Hermes script-phase warnings. The SDK typecheck and helper checks have no diagnostics.
No dependency changes, device builds/installs, commits or server restarts. Prebuild, exports, full browser e2e,
Doctor and workspace checks were not rerun for this review; their earlier results remain explicitly labeled
below. Runtime file-protection/locked-folder/AirDrop behavior remains owner QA, not claimed by compilation or
mocked Jest native calls.

Review changed `RoomScanStore.swift`, `rawScans.ts`, Settings `index.tsx`/`raw-scans.tsx`, `rawScans.test.tsx`,
new `modules/capabilities/tests/RoomScanStoreTests.swift`, and this document.

## Interfaces

```ts
interface RawScanRecord {
  id: string;
  createdAt: string; // ISO 8601 UTC with milliseconds, derived from the filename
  bytes: number;
}
interface RawScanEntry extends RawScanRecord {
  version: 1 | 2 | null;
  summary?: { walls: number; openings: number; objects: number };
}

// New native client:
startCapture(labels: Record<string, string>, options: { ownerKey: string }):
  Promise<{ result: CaptureResult; rawScan: RawScanRecord | null }>;
listRoomScans(ownerKey: string): Promise<RawScanEntry[]>;
roomScanFileURL(ownerKey: string, id: string): Promise<string>;
deleteRoomScan(ownerKey: string, id: string): Promise<void>;
deleteRoomScans(ownerKey: string, beforeEpochMs: number | null): Promise<void>;

// App-facing wrappers:
startCapture(): Promise<{ scan: CaptureResult; rawScan: RawScanRecord | null }>;
deleteRoomScans(ownerKey: string, beforeEpochMs?: number): Promise<void>;
```

The JS delete-all wrapper sends an explicit null second argument when no cutoff is provided, matching Expo's
native optional argument. Saved record ids are base names without `.json`; file URLs include the extension.

## Initial implementation results (before review fixes)

| Check                                                                  | Result                                                                      | Evidence                                                                                         |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Mobile `eslint src e2e/web/account.spec.ts --max-warnings 0`           | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06b-lint.log)                                                                |
| Mobile typecheck                                                       | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06b-typecheck.log)                                                           |
| Full mobile Jest, final workspace run                                  | **52 suites, 709 tests passed, 1 TODO**, exit 0                             | [log](/tmp/keyif-m7-06b-workspace-tests.log)                                                     |
| Final capture/native/library Jest after the Turkish wording correction | **4 suites, 105 tests passed**, exit 0                                      | [log](/tmp/keyif-m7-06b-final-focused-jest.log)                                                  |
| Workspace `pnpm lint` / `pnpm typecheck`                               | Passed, exit 0                                                              | [lint](/tmp/keyif-m7-06b-workspace-lint.log), [types](/tmp/keyif-m7-06b-workspace-typecheck.log) |
| Workspace `pnpm test`                                                  | Passed, exit 0; non-mobile 286 tests passed/2 skipped, mobile results above | [log](/tmp/keyif-m7-06b-workspace-tests.log)                                                     |
| Full mobile `test:e2e:web`                                             | **35 passed (3.0m)**, exit 0, including no Raw scans row on web Settings    | [log](/tmp/keyif-m7-06b-e2e.log)                                                                 |
| Expo export, all platforms                                             | Passed, exit 0; iOS, Android and web emitted to `/tmp/keyif-m7-06b-export`  | [log](/tmp/keyif-m7-06b-export.log)                                                              |
| iOS prebuild with CocoaPods                                            | Passed on approved network-enabled retry, exit 0                            | [log](/tmp/keyif-m7-06b-prebuild-retry.log)                                                      |
| Simulator-only KeyifCapabilities pod                                   | **BUILD SUCCEEDED**, exit 0; arm64 iOS Simulator SDK 27.0 / target iOS 17.0 | [log](/tmp/keyif-m7-06b-initial-native-build-retry.log)                                          |
| Swift SDK typecheck, warnings-as-errors                                | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06b-swift.log)                                                               |
| Mobile React resolution                                                | Only `react@19.2.3` in mobile graph                                         | [log](/tmp/keyif-m7-06b-react.log)                                                               |
| Expo Doctor                                                            | **20/21 passed**, exit 1; existing four patch mismatches                    | [log](/tmp/keyif-m7-06b-doctor-retry.log)                                                        |
| `git diff --check`                                                     | Passed                                                                      | Final working-tree check                                                                         |
| Native runtime / real device QA                                        | Owner-run, pending                                                          | Steps below                                                                                      |

Jest covers new envelopes including nonfatal `rawScan: null`, old-client one-argument calls/bare results,
owner-key plumbing, production URL-only sharing/hidden controls/errors, kept-file normalization hints,
review id clearing, list/summary/empty/error/account-switch behavior, confirmed deletion, list invalidation,
cutoff preservation, logout retention/session purge reset, platform/class visibility, and withdrawal even when
the API or local deletion fails. Existing v1/v2 API payload privacy assertions still pass and reject rawScanId.
The one TODO remains the real RoomPlan golden recordings; none were fabricated.

The full Jest log has a React `act(...)` warning from the untouched `messaging.test.tsx` suite; it does not fail
the suite. The successful native build reports upstream Expo header/nullability warnings, generated codegen
objects without symbols, manual target-order deprecation and the existing Hermes script-phase warning. The
standalone Swift typecheck has no diagnostics.

Doctor expects expo 57.0.27, expo-constants 57.0.21, expo-linking 57.0.12 and expo-router 57.0.25; installed
versions remain 57.0.26, 57.0.20, 57.0.11 and 57.0.24. These are the same existing M7-06a mismatches; no
dependencies were changed. No install command was needed for this task.

The sandboxed prebuild could not reach the CocoaPods CDN, and Expo returned exit 0 despite reporting failed
pod installation; that attempt was not counted as success. The approved retry completed CocoaPods. The initial
simulator build exited 65 on Xcode's module session cache file; the approved retry succeeded. Sandbox-only
localhost/Doctor probes also failed; approved retries reached the existing server and validation services.
Initial attempt logs: [prebuild](/tmp/keyif-m7-06b-prebuild.log), [build](/tmp/keyif-m7-06b-native-build.log),
[Doctor](/tmp/keyif-m7-06b-doctor.log). Initial implementation typecheck found old test references to the removed
rawScan field and then a test-only query-options type assertion; these were corrected before final verification.

The browser suite used a temporary config importing the repository config and overriding `webServer` with
undefined, so it could not start/restart a server. Traces/results and browser temporary files use the task's
temporary paths. Prebuild registered `RoomScanStore.swift` in the generated Sources phase, and the successful
pod build compiled it along with the changed bridge and host.

## Exact native and browser commands

Swift SDK typecheck:

```bash
TMPDIR=/tmp/keyif-m7-06b-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/RoomScanStore.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-06b-swift-cache \
  -warnings-as-errors > /tmp/keyif-m7-06b-swift.log 2>&1
```

Prebuild:

```bash
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m7-06b-expo-home \
  TMPDIR=/tmp/keyif-m7-06b-tmp CP_HOME_DIR=/tmp/keyif-m7-06b-cocoapods \
  CP_CACHE_DIR=/tmp/keyif-m7-06b-pod-cache \
  pnpm --filter @keyif/mobile exec expo prebuild --platform ios \
  > /tmp/keyif-m7-06b-prebuild-retry.log 2>&1
```

Simulator-only pod build (no app build/install):

```bash
TMPDIR=/tmp/keyif-m7-06b-tmp CFFIXED_USER_HOME=/tmp/keyif-m7-06b-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-06b-native-build OBJROOT=/tmp/keyif-m7-06b-native-objects \
  CACHE_ROOT=/tmp/keyif-m7-06b-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m7-06b-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-06b-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-06b-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build \
  > /tmp/keyif-m7-06b-native-build-retry.log 2>&1
```

Browser tests:

```bash
TMPDIR=/tmp/keyif-m7-06b-tmp pnpm --filter @keyif/mobile test:e2e:web \
  --config /tmp/keyif-m7-06b-playwright.config.ts > /tmp/keyif-m7-06b-e2e.log 2>&1
```

The temporary config imports `apps/mobile/e2e/web/playwright.config.ts`, keeps all 35 tests, sets the absolute
testDir, uses `/tmp/keyif-m7-06b-e2e-results` for output, and disables `webServer` entirely.

## Owner device QA — pending

A new native development client is required; the agent did not build/install one on a physical device. SDK and
pod compilation do not verify iOS file protection, backup exclusion, actual AirDrop file sharing, real disk
pruning, or RoomPlan runtime callbacks. Native owner/name/pruning helpers now have standalone host-side regressions;
there is no XCTest target and no native filesystem fault-injection or on-device runtime test. Keep the existing servers running during owner QA.

1. **Scan and share from review:** on the iPhone 17 Pro, sign in with capture enabled and scan a room. Tap Done
   then Use scan. Review should offer **Share raw scan** in production too. AirDrop must deliver a real `.json`
   file, whose name has an epoch/UUID and whose contents are the v2 geometry whitelist. No JSON text message or
   `.txt` renaming should be needed. The epoch in the shared filename discloses the creation time, as accepted.
   Confirm the outgoing room save still has only normalized geometry/name/
   optional consent. Save or Scan again clears the review id while preserving the file in the library.
2. **Library:** leave review and open **Settings → Raw scans**. Check the newest-first date/time, size and
   optional counts, share the same file, cancel a Delete confirmation, then confirm deletion. Confirm Delete all
   separately. Empty state and retention footnote should remain. Check English/Turkish, large text and VoiceOver
   action labels. If the review references a deleted file, its share button should disappear.
3. **Retention:** complete 11 scans for one account; the list must contain only the newest 10. If practical,
   populate more than 30 total across accounts and check oldest device-wide scans are removed. Owner-run debug
   timestamp fixtures can check the 14-day expiry without altering the phone's system clock; do not present
   synthetic data as golden recordings. Actual disk pruning remains unclaimed until observed.
4. **Withdraw:** with stored scans, withdraw capture consent. Older files should disappear and the list should
   be empty; existing saved rooms remain. Test a failing API call if possible: the local deletion should still
   happen. Also withdraw on another device, revisit Settings on this phone, and verify one purge to the latest
   withdrawnAt minus five minutes. A failed purge should retry on a later visit, including direct Raw scans
   access. A fresh scan made after withdrawal but before saving the new consent must survive that cutoff.
5. **Accounts/logout:** sign out, sign into another account, and confirm none of the first account's files are
   shown. Sign back into the first account: logout itself must have kept its retained files. Deleting one
   account's scans must not delete the other account's files. Guest access to the route should show empty state.
6. **Lock/unlock:** lock immediately after confirming a scan, then foreground/unlock and open the list. It must
   not crash; unavailable JSON may omit summaries/version. Check the first-launch-before-unlock path with the
   owner's debugger if practical. Inspect file protection and root backup exclusion in the app container.
7. **Failure/compatibility:** if a scan exceeds normalization limits, verify the kept-file hint only when native
   saving succeeded, and share it from Settings. A failed disk write must still allow review without its share
   control. During a long AirDrop, lock the phone: complete protection may make that transfer fail. Unlock and
   retry; record the result rather than treating a short successful share as proof of long/locked sharing. An
   old native client must still scan via one argument and return review without a stored-file id.

Record device/iOS/build, received JSON filenames, retention/withdrawal results and any unobserved checks here.
The existing real golden manifest remains empty until the owner supplies measured v2 recordings.

## Changed files

- `apps/mobile/modules/capabilities/ios/RoomScanStore.swift` (new)
- `apps/mobile/modules/capabilities/tests/RoomScanStoreTests.swift` (new, standalone pure-helper regressions)
- `apps/mobile/modules/capabilities/ios/CapabilitiesModule.swift`
- `apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift`
- `apps/mobile/src/capture/capture.ts`
- `apps/mobile/src/capture/rawScans.ts` (new)
- `apps/mobile/src/capture/store.ts`
- `apps/mobile/src/app/rooms/capture.tsx`
- `apps/mobile/src/app/rooms/capture-review.tsx`
- `apps/mobile/src/app/settings/index.tsx`
- `apps/mobile/src/app/settings/raw-scans.tsx` (new)
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/__tests__/captureNative.test.ts`
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/src/__tests__/rawScans.test.tsx` (new)
- `apps/mobile/e2e/web/account.spec.ts`
- `apps/mobile/src/capture/__fixtures__/roomplan/README.md`
- `docs/tasks/mobile/M7-06b-verification.md` (new)

The untracked M7-06b task/review specs and M7-06d room-name task spec were left untouched. No API, web, worker, shared
package, manifest contents, camera-permission wording, dependency or lockfile changes were made.
