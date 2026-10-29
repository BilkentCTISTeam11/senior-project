# M8-02 verification — frame tap and DEBUG phase 0 probe

Date: 2026-10-11. Worktree: `~/projects/keyif-mobile-m8`, branch `feature/mobile-m8`.
Status: implementation and Mac/simulator checks complete; owner's LiDAR-device QA pending.
The task's Architect review was treated as authoritative. No commit was made.

## Review fixes applied (2026-10-11)

All six items in `M8-02-review-fixes.md` are addressed:

1. `RoomFrameTap.start` stops existing work and returns before retaining session/scanning state, installing an observer or creating a timer when `shouldStartRoomFrameTap(consumerCount:)` is false. The Foundation-only decision is tested with zero, one and two consumers. Off and Release currently have no registered consumers and perform no frame polling.
2. Fair thermal state uses `min(configuredRate, 1)` after sanitizing the configured rate. The new 0.5 Hz/fair regression assertion verifies that thermal policy does not increase the rate.
3. The consumer callback is now `roomFrameTap(didSample:)`: it receives only the immutable `FrameSample`. The utility work closure does not capture or pass the MainActor tap. Buffer lifetime and the no-retention contract are unchanged.
4. `RoomProbeLatestRoom` retains only the lock-protected latest COW room and closed flag. `didUpdate` replaces it directly; the pending-hop flag, acknowledgment method and no-op main dispatch are removed. Done still atomically closes the mailbox and extracts walls once.
5. `recordConfiguration` reads elapsed time through `locked { }`; error/result timestamp reads already occur inside the lock, and `second()` is documented as requiring the caller's lock. No `startedAt` read occurs outside a locked path after initialization.
6. The podspec keeps the redundant `[config=Debug] DEBUG` condition with the requested explanatory comment: it documents that the probe compiles only in Debug, while acknowledging CocoaPods already supplies DEBUG. The generated compilation setting is unchanged, so prebuild is unnecessary for this comment-only podspec change.

All listed review checks passed: mobile lint/typecheck/full Jest suite, both full-source Swift typechecks, standalone helpers, both simulator pod configurations, and Debug/Release symbol inspection. Prebuild, Expo export, Doctor and React-graph results below remain initial-implementation evidence; they were not rerun for this review.

## Implementation

- `RoomFrameTap.swift`: MainActor polling of RoomPlan's existing ARSession only when consumers are registered; configurable 2 Hz default, 3 Hz ceiling; timestamp deduplication/counting (including Release); one lock-protected busy admission and one serial utility consumer queue. No ARSession delegate replacement, ARFrame capture in a closure, image copy, or depth-map retention. Consumer callbacks must not retain the sample/buffer. Samples exceeding 150 ms log duration only.
- Thermal policy: nominal uses the configured rate (finite input clamped to 0.1–3 Hz, otherwise 2 Hz), fair uses the lesser of the configured rate and 1 Hz, serious/critical pause. Notifications hop to main, recheck scanning, and restart the timer on improvement. A queued tick also checks thermal state. Timer invalidation precedes RoomPlan stop on Done, Cancel, interruption and teardown.
- `RoomFrameProbe.swift`: entirely `#if DEBUG`. The default setup uses today's view. Both custom setups inject an **un-run** ARSession. The rerun setup copies RoomPlan's world-tracking configuration after `didStartWith`, inserts only supported depth semantics, and runs once with `options: []`. No reset/remove-anchor options or changed teardown pause behavior.
- Configuration copies are measured after start (before an optional rerun) and five seconds after the start callback's main hop. Scans stopped sooner have only the first measurement. Off-main `didUpdate` callbacks replace one latest COW room under a lock, with no main dispatch or session capture. Done closes the mailbox and extracts walls once.
- Confirm waits asynchronously for the utility queue to drain, then the host adds `probe` **after** the unchanged serializer call. `JSONSerialization.isValidJSONObject` still gates storage/return. Preview/teardown cannot overwrite the last scanning thermal measurement.
- `CapabilitiesModule.swift` keeps the Expo `[String: String]` options and argument count. Only DEBUG parses `options["probe"]`. Known-main bridge boundaries use `MainActor.assumeIsolated` for the explicitly MainActor host.
- JS adds an optional typed `probe` option, forwards it only in `__DEV__`, and preserves old-client detection through `listRoomScans`. The capture screen has localized English/Turkish radio buttons, default Off, visible only in `__DEV__`; existing Button targets are at least 44 pt. Production native builds have no probe setup type or switch.
- `CaptureUtilities.swift` adds Foundation-only thermal, busy gate, wall matching and rigid-fit helpers. `sample.ts` stays unchanged and has no probe. The normalizer stays unchanged and ignores probe data, including in upload input.

## Final FrameSample shape

`final class FrameSample: @unchecked Sendable` contains immutable properties:

| Property | Swift type | Lifetime/meaning |
| --- | --- | --- |
| `timestamp` | `TimeInterval` | ARFrame timestamp |
| `cameraTransform` | `simd_float4x4` | Copied camera-to-world transform |
| `intrinsics` | `simd_float3x3` | Copied camera intrinsics |
| `imageResolution` | `CGSize` | Camera image resolution |
| `capturedImage` | `CVPixelBuffer` | One retained reference, no copy; released when the consumer work closure finishes |
| `trackingState` | `ARCamera.TrackingState` | Copied tracking state |
| `hasSceneDepth` | `Bool` | Availability only |
| `hasSmoothedSceneDepth` | `Bool` | Availability only |

The unchecked conformance is documented: immutable metadata plus a CoreVideo reference consumed on one serial queue. The sample does not contain an ARFrame, ARDepthData or depthMap. Consumers register before scanning and implement `roomFrameTap(didSample:)`; the callback receives only the immutable sample, never the MainActor tap. Consumers must not retain the sample or buffer. The gate remains busy until the work closure has released its captures. No main-thread synchronous wait is used to drain consumers.

## Exact optional DEBUG probe contract

`CaptureResultV2.probe?: CaptureProbe` has **only numbers and booleans as leaf values**, with arrays/objects for structure. Identifiers, wall transforms, dimensions, pixel values, images and depth maps are absent from this block. The existing raw-scan surface data is unchanged. All floating-point output is made finite; unavailable numeric values are 0 with an accompanying availability flag.

The exact nested key lists below are also enforced by `whitelist()` in `captureV2Contract.test.ts`:

| Object | Exact keys |
| --- | --- |
| `probe` | `setup`, `durationSeconds`, `configurations`, `rerun`, `seconds`, `pixelBuffer`, `walls`, `outcome` |
| `configurations[*]` | `seconds`, `available`, `worldTracking`, `frameSemantics`, `planeDetection`, `sceneReconstruction`, `videoWidth`, `videoHeight`, `videoFps` |
| `rerun` | `status`, `sceneDepthSupported`, `smoothedSceneDepthSupported` |
| `seconds[*]` | `second`, `durationSeconds`, `rateHz`, `thermal`, `sampled`, `dropped`, `nilFrames`, `duplicates`, `sceneDepth`, `smoothedSceneDepth`, `tracking`, `slowSamples`, `maxProcessingMs`, `maxFrameGapMs` |
| `seconds[*].tracking` | `normal`, `unavailable`, `initializing`, `excessiveMotion`, `insufficientFeatures`, `relocalizing`, `unknown` |
| `pixelBuffer` | `available`, `format`, `width`, `height` |
| `walls` | `liveCount`, `processedCount`, `matchedByIdentifier`, `unmatchedLive`, `unmatchedProcessed`, `pairs`, `medianCentroidCm`, `maxCentroidCm`, `medianYawDegrees`, `maxYawDegrees`, `fit` |
| `walls.pairs[*]` | `byIdentifier`, `centroidCm`, `yawDegrees` |
| `walls.fit` | `available`, `yawDegrees`, `translationXCm`, `translationYCm`, `translationZCm`, `rmsCm` |
| `outcome` | `started`, `processingSucceeded`, `instructionTransitions`, `deviceTooHot`, `errors` |
| `outcome.errors[*]` | `seconds`, `code`, `roomPlanCode` |

Codes and units:

- `setup`: 1 default, 2 custom session, 3 custom session + rerun. Off omits the entire probe block.
- `rerun.status`: 0 not requested, 1 ran, 2 skipped (no configuration), 3 skipped (copy was not world tracking). Skip codes are logged numerically. Depth-support flags indicate what was supported/inserted in setup 3.
- `thermal`: 0 nominal, 1 fair, 2 serious, 3 critical. Configuration enum fields are native raw-value bitmasks/enums. `pixelBuffer.format` is the numeric CoreVideo OSType (not bytes or a pixel value).
- Rows are keyed by elapsed integer second internally and exported in ascending order. A separate DEBUG timer records thermal/rate during thermal pauses. `sampled` counts admitted samples; `dropped` counts busy ticks; `nilFrames` counts missing frames or invalid timestamps; `duplicates` counts timestamps equal to the last admitted timestamp. Depth/tracking counts refer to admitted samples. `durationSeconds` allows rates to be computed for the final partial row; ignore any zero-duration boundary row.
- `maxFrameGapMs` is the largest ARFrame timestamp gap between admitted samples ending in that row, including gaps caused by pauses/drops; `maxProcessingMs` and `slowSamples` measure consumer work, attributed to the completion second (clamped to the final scanning row after Done). There is no claim to measure ARKit's full camera frame rate.
- Error `code` is NSError's numeric code; `roomPlanCode`: 0 other/unknown, 1 scene size, 2 device too hot, 3 tracking failure, 4 invalid configuration, 5 unsupported device, 6 internal error. Terminal errors normally prevent a raw-scan file; those errors are logged as numbers and remain visible through the existing localized capture error. No fabricated successful raw scan is stored on failure.
- Instruction timing/counts remain in `session.instructions`; `outcome.instructionTransitions` also counts returns to normal. `started` and `processingSucceeded` measure whether RoomPlan reached those callbacks.

Wall comparison uses Y-up, yaw `atan2(-X-column.z, X-column.x)`. Yaw differences are modulo π, so opposite facings compare equal. All identifier matches are reserved first; remaining pairs use nearest centroid, at most 2 m and 15° apart, one-to-one, with stable array-order ties. Distances are 3D centimetres. Median/max use matched pairs only; no matches give zero metrics plus explicit unmatched counts. The least-squares live → processed fit uses `x' = cos(yaw)x + sin(yaw)z + tx`, `z' = -sin(yaw)x + cos(yaw)z + tz`, and mean Y translation; no scale, pitch or roll. Fewer than two matches or degenerate centroids give `fit.available = false`. `rmsCm` is the 3D centroid residual after fitting.

## Verification results

| Check | Result / evidence |
| --- | --- |
| Mobile ESLint, max warnings 0 | PASS — `/tmp/keyif-m8-02-review-lint.log` |
| Mobile TypeScript | PASS — `/tmp/keyif-m8-02-review-typecheck.log` |
| Full mobile Jest | PASS — 57 suites; 821 passed, 1 existing todo — `/tmp/keyif-m8-02-review-jest.log` |
| Standalone Swift helpers, warnings as errors | PASS — `/tmp/keyif-m8-02-review-helpers.log`; no-consumer startup, sub-1-Hz fair policy, thermal/rate cap/pause/resume, concurrent busy rejection, ID priority, nearest/yaw gating, flipped facing, nonfinite/empty walls, known rigid transform, identity/noise and degenerate fits; previous utility checks retained |
| All 12 native Swift files typechecked with `-D DEBUG` and without it | PASS, Swift 5 language mode, `-warnings-as-errors`; both diagnostic logs empty — `/tmp/keyif-m8-02-review-full-typecheck{,-debug,-release}.log` |
| iOS prebuild / CocoaPods | PASS on approved network retry — `/tmp/keyif-m8-02-prebuild-retry.log` |
| Debug compilation condition | Generated pod xcconfig includes `SWIFT_ACTIVE_COMPILATION_CONDITIONS[config=Debug] = $(inherited) DEBUG`; resolved Debug setting is `DEBUG DEBUG` — `/tmp/keyif-m8-02-build-settings.log` |
| Simulator-only Debug pod build | PASS — `/tmp/keyif-m8-02-review-pod-debug.log` |
| Simulator-only Release pod build | PASS — `/tmp/keyif-m8-02-review-pod-release.log` |
| Release exclusion / Debug inclusion | PASS — demangled `nm -j` has 326 Probe symbols in Debug, 0 in Release — `/tmp/keyif-m8-02-review-symbol-check.log`; `.o:` archive-member headings are not symbols |
| Expo export, all platforms | PASS — iOS, Android, web; `/tmp/keyif-m8-02-export`, `/tmp/keyif-m8-02-export-final.log` |
| Expo Doctor | 20/21 checks pass on network retry; existing pinned packages are one patch behind: expo 57.0.26 vs ~57.0.27, constants 57.0.20 vs ~57.0.21, linking 57.0.11 vs ~57.0.12, router 57.0.24 vs ~57.0.25 — `/tmp/keyif-m8-02-doctor-retry.log` |
| React graph | Mobile React/ReactDOM 19.2.3 — `/tmp/keyif-m8-02-react.log` |
| Whitespace / scope | `git diff --check` PASS; no dependency, lockfile, workspace config, sample fixture or out-of-scope source change |

The worktree initially lacked shared package `dist` outputs, causing missing-module failures in TypeScript, Jest and export. Building the existing api-client/scene-schema/scene-engine scripts fixed those prerequisites without source edits or dependency installation (`/tmp/keyif-m8-02-packages-build.log`). A JSON roundtrip assertion initially compared unchanged sample transform negative zero to JSON's zero; it now compares the probe alone. The new screen tests explicitly supply their AppState subscription mock. All final mobile checks pass.

CocoaPods/Doctor needed approved network retries. Xcode needed approved retries for its module-session initialization. An initial native attempt treated prebuilt Expo Objective-C header warnings as errors; final checks suppress imported **Clang** diagnostics with `-Xcc -w` while retaining Swift warnings-as-errors. Swift source diagnostics are clean. Native builds still report upstream script-phase/target-order and empty-object libtool warnings. The explicit MainActor host also required main-queue bridge boundaries, checked by the full-source typecheck and pod builds.

The generated Expo project cache was moved to `/tmp/keyif-m8-02-expo-project` and `.expo` now symlinks there. Mobile `.gitignore` matches both a directory and symlink at `.expo`, keeping that generated cache out of Git. All final task logs, binaries, exports and requested caches use `/tmp/keyif-m8-02-*`. Initial Xcode attempts additionally selected macOS's default SDK-stat/module-session cache paths despite `CACHE_ROOT`/`MODULE_CACHE_DIR`; final compiler commands pin the session file under `/tmp/keyif-m8-02-clang-cache` and disable SDK stat caching. Xcode's own platform-service initialization remains outside those build-setting controls. Generated native folders and shared package outputs are ignored build artifacts. No physical-device build/install, app launch, dev-DB/storage write, or commit occurred. No Metro dev server or other listening server was started: the required `expo export` prints “Starting Metro Bundler” but uses `isExporting: true` → `mockServer: true`, with file watching disabled, in the installed Expo CLI.

## Reproduce the native checks

The full-source typecheck harness is `/tmp/keyif-m8-02-review-typecheck.py`. It reads the final pod Swift-driver command to collect the actual Expo/React include/framework paths and runs `xcrun swiftc -typecheck -swift-version 5 -warnings-as-errors` over all 12 sources, twice. Exact commands are `/tmp/keyif-m8-02-review-full-typecheck-debug.command` and `/tmp/keyif-m8-02-review-full-typecheck-release.command`. No physical-device target is used.

```sh
mkdir -p /tmp/keyif-m8-02-tmp /tmp/keyif-m8-02-clang-cache
touch /tmp/keyif-m8-02-clang-cache/Session.modulevalidation
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-02-expo-home \
  TMPDIR=/tmp/keyif-m8-02-tmp CP_HOME_DIR=/tmp/keyif-m8-02-cocoapods \
  CP_CACHE_DIR=/tmp/keyif-m8-02-pod-cache \
  pnpm --filter @keyif/mobile exec expo prebuild --platform ios
TMPDIR=/tmp/keyif-m8-02-tmp CFFIXED_USER_HOME=/tmp/keyif-m8-02-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m8-02-native-build OBJROOT=/tmp/keyif-m8-02-native-objects \
  CACHE_ROOT=/tmp/keyif-m8-02-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m8-02-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m8-02-clang-cache SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m8-02-swift-cache \
  CLANG_MODULES_BUILD_SESSION_FILE=/tmp/keyif-m8-02-clang-cache/Session.modulevalidation \
  SDK_STAT_CACHE_ENABLE=NO SDK_STAT_CACHE_DIR=/tmp/keyif-m8-02-sdk-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO SWIFT_TREAT_WARNINGS_AS_ERRORS=YES \
  'OTHER_SWIFT_FLAGS=$(inherited) -Xcc -w' build
```

Repeat the same command with `-configuration Release`, sequentially. Inspect each `.../{Debug,Release}-iphonesimulator/KeyifCapabilities/libKeyifCapabilities.a` with `xcrun nm -j` and `xcrun swift-demangle`; exclude archive headings ending in `:` before testing for `Probe`.

## Owner device QA — still required

**Wait until the owner has finished the M7 iPhone tests.** An M8 development client has the same `com.keyif.app` bundle ID and replaces the M7 client. The agent did not build or install a physical-device client. The owner controls that step and any development server needed for their client.

1. After M7 phone QA is complete, the owner builds/installs a **Debug** development client from this worktree. Sign in with a capture-enabled account on a LiDAR iPhone. Use the room capture screen; the selector must show Probe with Off selected. Complete the normal consent step if required.
2. Run one short Off scan. Tap native Done, wait for built-in processing/preview, then Confirm. Share the raw JSON from review or Settings → Raw scans. Verify v2 `session` exists and top-level `probe` is absent. Do not save/upload the normalized room just to obtain probe evidence.
3. Scan the **same room** three times, about **three minutes per scan**, selecting Default session, Custom session, then Custom session + rerun. Start from approximately the same position and follow the same path; let the phone cool between scans to make thermal comparisons meaningful. Note scan duration, coaching behavior, visual tracking, any error alert, normal final processing and whether the native preview still appears.
4. For each scan tap Done → wait for built-in preview → Confirm, then share the raw scan locally. Label the three files by setup outside the JSON. Settings retains at most 10 scans per account for 14 days, so export the evidence promptly. Sharing does not require a room API/storage upload.
5. Check setup values 1/2/3, `outcome.started`/`processingSucceeded`, both configuration rows (for scans >5 seconds), and depth-semantic differences. Setup 2 must have `rerun.status = 0`; setup 3 should have status 1 or an explicit skip 2/3. Confirm RoomPlan's coaching/processing still works after the rerun.
6. For each second compare admitted rate (`sampled / durationSeconds`), busy drops, duplicates, nil frames, both depth counts, tracking histogram, `maxFrameGapMs`, `maxProcessingMs`, slow samples and thermal/rate fields. The configured tap rate is 2 Hz, fair is 1 Hz, serious/critical rows have no polling; normal resumption follows improvement. Do not interpret admitted sample rate as full camera FPS. Record the thermal progression over the three minutes.
7. Inspect wall match counts, per-pair cm/degree deltas, median/max and rigid-fit yaw/translation/residual. Large unmatched counts or an unavailable fit are evidence, not a QA pass/fail by themselves. Compare them across setups before deciding whether custom-session depth is usable.
8. If RoomPlan fails, record the setup and existing localized alert code. Capture only the **numeric** `Room probe error`/rerun-skip/slow-duration console entries on the owner's Mac. `.deviceTooHot` maps to RoomPlan code 2 / existing `TOO_HOT` alert. A terminal failure may have no shareable raw file; do not expect an unsuccessful scan to be saved.
9. Check Cancel, background interruption, and starting a fresh scan afterward in each setup. Confirm no new polling after Done/Cancel/interruption and no new ARFrame-retention warnings; an already admitted consumer may finish once after stop. If thermal worsening occurs naturally, verify pause/resume; do not artificially overheat the phone. Verify Off remains normal, and a separately owner-built Release client has no selector and emits no probe block.

The simulator cannot establish G3: real depth availability, tracking behavior after rerun, live-to-processed drift and thermal behavior remain device measurements. No success claims are made for those pending observations.
