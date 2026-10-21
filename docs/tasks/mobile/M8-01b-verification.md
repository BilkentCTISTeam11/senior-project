# M8-01b verification — review fixes, 2026-10-20

Implementation and all ten items in `M8-01b-review-fixes.md` are complete in `/Users/ulasctmac/projects/keyif-mobile-m8`, branch `feature/mobile-m8`. No commit. The architect's scope cut still applies: detections produce an overlay and local numeric diagnostics, **not marks**. Marks, re-seating, normalizer, shared types and golden fixtures are unchanged.

## Files

- `.gitignore`: ignores `apps/mobile/modules/capabilities/ios/Detector/`.
- Native plumbing: `CapabilitiesModule.swift`, `KeyifCapabilities.podspec`, `RoomCaptureHost.swift`.
- Native implementation: `RoomDetector.swift`, `RoomDetectorMath.swift`, `RoomDetectorInput.swift`.
- Release protection: new `DetectorReleaseGuard.sh` and `tests/DetectorReleaseGuardTests.py`.
- Native tests: `tests/RoomDetectorTests.swift`.
- JS: `src/app/rooms/capture.tsx`, `src/capture/capture.ts`, `src/capture/detectorClasses.ts`, TR/EN locale files.
- Jest: `captureNative.test.ts`, `captureFlow.test.tsx`, `detectorClasses.test.ts`, new `detectorReleaseLoad.test.ts`.
- This document. The supplied task/spec/review documents remain unchanged.

## Review fixes applied

1. Model resources require **both** the local compiled model and `ENV['KEYIF_DETECTOR'] == '1'` at pod install. CocoaPods warns when including private weights. A generated pod script phase runs `DetectorReleaseGuard.sh` before compilation. It freezes the inclusion decision into the generated build script and **fails any Release-named configuration when inclusion was enabled**, before app resource copying. It also fails if a `.app/RenodaDetector.mlmodelc` already exists in `BUILT_PRODUCTS_DIR`. This is deliberately stronger than checking the app bundle only after copying: even an incremental or archive build cannot proceed with opted-in weights. Debug remains permitted. Synthetic guard tests cover configured weights, an existing bundled model, a clean Release, Debug and Release-TestFlight. An actual Release simulator pod build with inclusion enabled was rejected by this guard as expected.
2. Each Core ML array is accessed through a nested `withUnsafeBytes` scope. Its dtype, strides and base pointer are cached once inside that scope; anchor/class loops use typed pointer offsets, with no repeated Objective-C property reads. Decode/NMS/placement/fusion now have `post` latency per frame and p50/p95/max in stats, alongside `preprocess` and `inference`. Frame `ms` remains inference latency; frame `preprocess` and `post` are milliseconds.
3. Frame and detection logs use separate bounded `DetectorRowLog`s. At half capacity, frame stride becomes 2; each subsequent threshold spends half the remaining budget and doubles stride again. Existing batches on excluded frame indices are also removed, keeping room for the rest of arbitrarily long scans. `frameRowsDropped`/`detectionRowsDropped` count all rejected and evicted rows. Byte-budget reduction samples across early/late rows and adds those removals to the same counters. Tests run 20,000 frames with varied caps/batch sizes, asserting bounded storage, increasing stride, late-scan coverage and exact drop counts.
4. Size uses **upright model box width/height divided by letterbox scale**, without clipping/permuting the extent into sensor axes. Resolution-scaled focal lengths rotate into the same upright axes. Tests use non-square boxes, unequal fx/fy and different buffer/image-resolution sizes in every orientation; portrait size[0]/size[1] remain horizontal/vertical extents.
5. Malformed, missing or over-limit class JSON remains distinguishable from a valid empty table. It reports `CLASSES_INVALID` and keeps that status during otherwise successful inference; unmapped detections remain overlay/log-only. `model.classCount` is always present (null before model validation, the dynamic label count afterward). Parser failure/valid-empty/valid-table cases are tested.
6. Fusion matches **detector class + taxonomy key + surface**, keeping `spotlight` and `surface_spotlight` separate. Regression test passes.
7. Overlay expiry is `max(1, 1.5 / effectiveRate)` seconds for a positive rate, read from the tap on main. At 1 Hz/fair it is 1.5 seconds, avoiding blink. When thermal suspension gives rate 0, expiry falls back to one second so boxes clear. Late/out-of-order handling remains; fair/nominal/suspended cases are tested.
8. `skippedTracking` is renamed `unplacedTracking`, incremented only for successfully inferred frames whose tracking prevented placement.
9. `capture.ts` has only type imports from the detector table. A runtime `require` occurs inside the enabled `__DEV__` branch. A throwing mocked module proves Release/off paths never load it; the exported production iOS JS also excludes unique detector table labels.
10. The detector shares **the tap's 2 Hz rate, 1 Hz at `.fair`**, with suspension at serious/critical heat. Observed field fps is therefore **not a model speed limit**. The first phone check is **“boxes appear on obvious objects”**: host tests cover synthetic dtype/strides/IOSurface tensors and real model metadata, but the **actual model prediction output dtype/strides are verified only on device**.

## Runtime and privacy boundaries

The Debug-only card defaults to Off and offers ANE (`.all`) and GPU (`.cpuAndGPU`). JS sends the detector mode, localized status template and independently derived taxonomy JSON only when enabled in development. All 61 intended class names occur once (47 mapped, 14 unmapped), and every mapped key exists and is pickable. Class lookup never hard-codes the model's label count.

The model loads asynchronously from `Bundle.main`. Missing/invalid models report `MODEL_MISSING`/`MODEL_CONTRACT` without failing RoomPlan. The approved **48-class pilot** came only from `/tmp/keyif-m8-01b-model/RenodaDetector.mlmodelc`; the same contract adapter used by runtime accepts its metadata (`640x640`, `bottom-right, padding 114`). This smoke test loads metadata only; it performs no real-model prediction. The folder remains ignored and unstaged. Final pods are regenerated **with `KEYIF_DETECTOR=1`**, ready for the owner's Debug phone build.

Consumer registration precedes tap start. A lock checks busy/ready/cancellation before preprocessing. The tap synchronously renders the source into an IOSurface-backed, allocation-limited pool of two derived BGRA inputs. Only that derived input, numbers and a COW placement-room snapshot reach inference. Neither the sample nor its camera buffer escapes the callback. CI disables color management/intermediate caching. No camera pixels, crops, depth, model inputs or tensors are saved, logged, serialized or uploaded.

Top-left sensor→upright→letterbox geometry uses actual buffer dimensions; CI renders with both Y flips. Anchor selection occurs upright, maps back to sensor pixels, then scales to camera image resolution before unprojection. Flat ceiling/floor exceptions use centers. Decoding picks the best class per anchor, rejects padding centers, performs per-class NMS and keeps at most 20 results. Placement uses normal tracking and permitted captured surfaces; no ARKit raycast was added.

The transparent overlay does not intercept touches or accessibility focus and stays below host controls/pickers. Done removes it and stops the tap; detector-enabled scans drain the tap before freezing the live room. Confirmation reads a queue-barrier snapshot after detector work is idle. Cancellation/teardown closes admission, discards in-flight delivery and releases the model on its queue. Detector Off creates no detector instance/registration/overlay.

Fusion retains up to 30 recent numeric points/sizes per cluster. `wouldMark`/`reason` use live manual positions, class duplicate/score/observation/surface/proximity gates and remaining slots under 40 marks, in descending score order. No marks are appended. Whole-scan latency samples feed p50/p95/max, with null percentiles for empty data. Logs remain bounded at 1,500 frame rows and 3,000 detection rows. Nonfinite values are removed and the numeric/string JSON block is thinned below 1,000,000 bytes. If full capture JSON validation fails, the detector block is removed before revalidating. `RoomScanStore` has retention/count limits, no byte limit; it was inspected read-only.

Raw keys: `model`, `settings`, `stats`, `status`, `frames`, `detections`, `clusters`. Stats include seen/inferred/busy/**unplacedTracking**, latency groups **preprocess/inference/post**, both dropped-row counters, thermal seconds and load time. Frames are `{t,n,ms,preprocess,post}`. Detections are `{t,cls,score,box,placed?}`. Clusters are `{cls,key,n,maxScore,position,size,surface,surfaceId?,wouldMark,reason}`. Normalization's existing payload construction excludes detector diagnostics, covered in Jest.

## Review verification results

All scratch paths/logs use `/tmp/keyif-m8-01b-*`. Mobile checks were rerun after the final lazy-import change; native tests/builds use the final native sources.

| Check | Result / log |
| --- | --- |
| Mobile ESLint, zero warnings | PASS; `/tmp/keyif-m8-01b-review-mobile-lint.log` |
| Mobile TypeScript | PASS; `/tmp/keyif-m8-01b-review-mobile-typecheck.log` |
| Full mobile Jest | PASS: 75 suites, 1,125 tests passed, 1 existing todo, 3 snapshots; `/tmp/keyif-m8-01b-review-mobile-jest.log` |
| Swift harness, `-D DEBUG`, warnings as errors | PASS; `/tmp/keyif-m8-01b-review-swift-tests.log` |
| Real local pilot model metadata contract | PASS, dynamic class count 48; same log; no prediction/camera data |
| Synthetic Release-guard tests | PASS; `/tmp/keyif-m8-01b-review-guard-tests.log` |
| Prebuild + pods with model and `KEYIF_DETECTOR=1` | PASS; `/tmp/keyif-m8-01b-review-prebuild-with.log` |
| Generated opted-in resources | PASS, model included; `/tmp/keyif-m8-01b-review-resources-with.log` |
| Debug simulator pod with opted-in model | PASS; `/tmp/keyif-m8-01b-review-build-with-Debug.log` |
| Release simulator with opted-in model | **EXPECTED REJECTION**, exit 65 from the private-weights guard; `/tmp/keyif-m8-01b-review-build-release-guard.log` |
| Prebuild + pods without variable, model still on disk | PASS; `/tmp/keyif-m8-01b-review-prebuild-without.log` |
| Generated default resources | PASS, model absent and guard INCLUDED=0; `/tmp/keyif-m8-01b-review-resources-without.log` |
| Release simulator pod without opt-in | PASS; `/tmp/keyif-m8-01b-review-build-Release.log` |
| Release detector symbol audit | PASS; Debug 928 / Release 0 defined detector symbols; `/tmp/keyif-m8-01b-review-symbols.log` |
| Production iOS export, non-bytecode JS audit | PASS; `/tmp/keyif-m8-01b-review-export.log`, `/tmp/keyif-m8-01b-review-release-js-audit.log` |
| Final opt-in pod install | PASS with `KEYIF_DETECTOR=1`; `/tmp/keyif-m8-01b-review-final-prebuild-with.log`, `/tmp/keyif-m8-01b-review-final-audit.log` |
| Independent native/mobile and privacy reviews | Both completed; no remaining findings |
| Diff / model / index | `git diff --check` passes; model ignored and unstaged, no unrelated source changes |

The initial implementation also passed model-free Debug pod compilation, all-platform export and React/ReactDOM 19.2.3 graph checks. Expo Doctor's initial network retry was 20/21 for existing pinned patch mismatches (eight packages); no versions were changed and Doctor was not rerun for these fixes. An initial review lint failure on a type-query import was corrected before the passing lint/typecheck/Jest runs.

Swift tests retain transform/inverse and actual rendered asymmetric-marker/114±1-padding coverage, decode/NMS/padding-center/cap checks, all anchor choices, fusion radii/medians/recent-window/mark gates, model-contract refusal cases, percentiles/nonfinite JSON and byte caps. New tests exercise mixed Float16/Float32 dtypes, padded tensor strides, **synthetic IOSurface-backed arrays**, long-scan sampling, JSON thinning counters, size axes, class parser/separation and effective-rate expiry. They never output pixels or buffers.

## Reproduce

```sh
pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
pnpm --filter @keyif/mobile typecheck
pnpm --filter @keyif/mobile test --runInBand
python3 apps/mobile/modules/capabilities/tests/DetectorReleaseGuardTests.py
xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-m8-01b-helper-cache \
  apps/mobile/modules/capabilities/ios/RoomDetectorMath.swift \
  apps/mobile/modules/capabilities/ios/RoomDetectorInput.swift \
  apps/mobile/modules/capabilities/tests/RoomDetectorTests.swift \
  -o /tmp/keyif-m8-01b-detector-tests
/tmp/keyif-m8-01b-detector-tests /tmp/keyif-m8-01b-model/RenodaDetector.mlmodelc
```

The model path is optional; omit it for synthetic-only tests. CoreVideo/IOSurface tests require the same sandbox escalation as initial verification. No camera input is used.

With model, opt in for **both** prebuild and explicit pod install:

```sh
KEYIF_DETECTOR=1 CI=1 pnpm --filter @keyif/mobile exec expo prebuild --platform ios --no-install
(cd apps/mobile/ios && KEYIF_DETECTOR=1 pod install --no-repo-update)
```

Without opt-in (even with the ignored model still on disk):

```sh
env -u KEYIF_DETECTOR CI=1 pnpm --filter @keyif/mobile exec expo prebuild --platform ios --no-install
(cd apps/mobile/ios && env -u KEYIF_DETECTOR pod install --no-repo-update)
```

Verification used `/tmp/keyif-m8-01b-prebuild.sh`, which sets `TMPDIR`, `CP_HOME_DIR`, `CP_CACHE_DIR`, `XDG_CACHE_HOME` to task-prefixed paths, runs the same prebuild and explicit pod install, and inherits the opt-in only when supplied. Each run checked generated `Pods-Renoda-resources.sh`/xcfilelists and the generated guard's frozen INCLUDED flag.

Simulator builds use `/tmp/keyif-m8-01b-build.sh Debug review-with` or `Release review-with`. The exact command is:

```sh
TMPDIR=/tmp/keyif-m8-01b-tmp xcodebuild \
  -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m8-01b-native-build-review-with \
  OBJROOT=/tmp/keyif-m8-01b-native-objects-review-with \
  CACHE_ROOT=/tmp/keyif-m8-01b-xcode-cache \
  MODULE_CACHE_DIR=/tmp/keyif-m8-01b-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m8-01b-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m8-01b-swift-cache \
  CLANG_MODULES_BUILD_SESSION_FILE=/tmp/keyif-m8-01b-clang-cache/Session.modulevalidation \
  SDK_STAT_CACHE_ENABLE=NO SDK_STAT_CACHE_DIR=/tmp/keyif-m8-01b-sdk-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO \
  SWIFT_TREAT_WARNINGS_AS_ERRORS=YES 'OTHER_SWIFT_FLAGS=$(inherited) -Xcc -w' build
```

Repeat with `-configuration Release` after pod install **without** opt-in. Run with opt-in only to verify the expected Release-guard rejection. The build script initializes the module-session directory/file. These are simulator-only pod builds, not app archives or physical-device builds. CocoaPods/Xcode needed their established network/cache sandbox escalation. Upstream script-phase/empty-object/link warnings remain; Swift warnings are errors.

## Deviations and pending risks

- Rendered-marker and synthetic tensor tests use the actual adapters on macOS, following the standalone harness pattern; the same sources compile in simulator Debug. Actual camera YCbCr/render-to-display alignment and actual model prediction layouts remain phone QA.
- `RoomDetectorInput.swift` isolates Core Image/Core ML adapters so host tests can compile them without UIKit/RoomPlan. Pure math/decoding/NMS/fusion/gates/sampling/percentiles remain in `RoomDetectorMath.swift`.
- At most 3,000 clusters are retained as additional numeric-memory protection. Pathological oversized diagnostics may thin cluster rows as well as other logs to preserve the sub-1 MB boundary and successful capture. No pixels are involved.
- The review's suggested model guard is implemented with a stronger conservative rejection before resource copying; no manual-only fallback is needed. Release archive/app packaging was not run. Existing-bundle detection is covered with synthetic empty app directories and the configured-resource rejection with the actual simulator pod build.
- The 48-class pilot is not the final 61-class model. Quality, ANE/GPU behavior, warm-up, thermal/battery/smoothness, spatial accuracy and accessibility with RoomPlan coaching require a LiDAR phone. Field fps is capped by the shared tap and cannot establish model throughput.
- Older repository-wide/API/worker/e2e/storage verification commands remain excluded by this task's restrictions. No physical-device build/install/signing, persistent Metro/dev server, dependency addition, API/worker/storage/DB/migration/e2e command, staging or commit occurred. Expo export performs file bundling only.

## Owner morning steps

1. The final worktree already has the approved ignored pilot model and pods installed with `KEYIF_DETECTOR=1`. If replacing/restoring the artifact, copy only `/tmp/keyif-m8-01b-model/RenodaDetector.mlmodelc` into `apps/mobile/modules/capabilities/ios/Detector/`, then run prebuild **and** pod install with `KEYIF_DETECTOR=1` as shown above. Never stage the weights. No class-count code change is needed for the later final model.
2. The owner builds/signs/installs a **Debug** LiDAR-phone client and starts the usual development services. Warm up first; the initial ANE compile can take seconds. Scan with detector Off, then select **Nesne tanıma (deneysel) → ANE**. **First check: boxes appear on obvious objects.** Only on device do we verify the real model's prediction dtype/strides. Repeat with GPU if useful. The shared tap is 2 Hz, 1 Hz at fair heat; observed fps is not a model limit.
3. Check TR/EN labels/status, portrait and both landscapes, horizontal/vertical size estimates, box corners, mount/floor-edge alignment and heat/smoothness. Boxes should remain stable at 1 Hz and expire when sampling stops. Check manual marks, buttons/picker, VoiceOver focus, RoomPlan coaching, Done/Cancel/background cleanup and missing/invalid model/class-table statuses. Saving must remain available, and automatic detected marks must not appear in review.
4. Share local numeric JSON via Settings → Ham taramalar. Inspect model identity/classCount, preprocess/inference/post p95, thermal seconds, unplacedTracking, dropped-row counters, early/late logged timestamps, upright sizes and wouldMark reasons. Record device/iOS/orientation and measured placement errors. Do not collect camera images/depth/crops.
5. After the field test, delete the local `Detector/` folder and run `pod install` **without** `KEYIF_DETECTOR` (`env -u KEYIF_DETECTOR pod install`). Verify generated resources omit RenodaDetector before any Release/TestFlight build. A Release build from opted-in pods intentionally fails even if the build command itself omits the variable. An existing model in a Release app bundle also fails the guard; clean that app build before retrying.

## Final model (orchestrator, 2026-10-20 ~20:45Z)
- **Model:** run `yolox-second-2026-10-all-pilot`, completed 40 epochs in 68 min on ai-server. It was trained on 12
  finished stores (9,426 store boxes) plus 10k public images, with 61 classes.
- **Public-photo validation:** mean AP50 0.217 over the 27 scorable classes. There is no store validation split,
  because the owner put all 12 stores into training.
- **Core ML parity on the Mac:**

  | Compute units | IoU p1 (score ≥ 0.25) | Max score gap |
  |---|---|---|
  | ALL | 0.979 | 0.034 |
  | CPU_AND_GPU | 0.990 | 0.001 |
  | CPU_ONLY | 0.976 | 0.011 |

- **Installed:** the 61-class `RenodaDetector.mlmodelc` (18 MB) replaced the 48-class pilot at
  `apps/mobile/modules/capabilities/ios/Detector/` and in `/tmp/keyif-m8-01b-model/`. It is ignored and unstaged.
- **Contract smoke test:** `/tmp/keyif-m8-01b-detector-tests <model>` reports "Local model contract passed; class
  count: 61" and all RoomDetector tests passed.
- Pods are unchanged: same resource path, still installed with `KEYIF_DETECTOR=1`.

**Morning build, owner:**
- Run prebuild as `KEYIF_DETECTOR=1 pnpm --filter @keyif/mobile exec expo prebuild --platform ios`. Without the
  variable the model is dropped and the status line shows `MODEL_MISSING`.
- Then follow the device commands in `M7-01b-verification.md` step 2 from this worktree.

## Addendum — processed positions

Implemented `M8-01b-addendum-processed-positions.md`. In Debug `completeScan`, only when a detector result exists, one `matchRoomWalls` → `fitRoomWalls` pass supplies `fit: {matchedWalls, byIdentifier, applied}`. The pure `detectorApplyFit` helper reuses the existing `placementFitPoint` for cluster `processedPosition` and detection `placed.processedPosition`. Live positions remain available; a missing fit produces explicit null processed positions. Nonfinite/unrepresentable input positions and nonfinite transformed outputs are dropped. The enriched block runs through `detectorBoundedJSON` again, preserving byte/row limits and dropped-row accounting, followed by the existing validate-or-remove fallback.

Changed only `RoomCaptureHost.swift`, `RoomDetectorMath.swift`, `RoomDetectorTests.swift` and this document. Marks, `reseatMarks`, serializer, normalizer and JS are unchanged. Detector-Off and Release behavior are unchanged. Independent native/mobile and privacy reviews found no issues.

| Addendum check | Result / log |
| --- | --- |
| Swift harness, DEBUG, warnings as errors | PASS; `/tmp/keyif-m8-01b-addendum-swift-tests.log`; current model contract count 61 |
| Debug simulator pod, existing opted-in pods | PASS; `/tmp/keyif-m8-01b-addendum-build-Debug.log` |
| Mobile typecheck | PASS; `/tmp/keyif-m8-01b-addendum-mobile-typecheck.log` |
| Diff / scope / ignored model | PASS; `git diff --check`, model ignored and unstaged |

The host harness now also compiles the existing pure placement/fit/color helpers, so it tests the actual shared transform without duplicating its math. Use this expanded command instead of the earlier minimal detector-only compile command:

```sh
xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-m8-01b-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/SurfacePlacement.swift \
  apps/mobile/modules/capabilities/ios/RoomColorMath.swift \
  apps/mobile/modules/capabilities/ios/RoomDetectorMath.swift \
  apps/mobile/modules/capabilities/ios/RoomDetectorInput.swift \
  apps/mobile/modules/capabilities/tests/RoomDetectorTests.swift \
  -o /tmp/keyif-m8-01b-detector-tests
/tmp/keyif-m8-01b-detector-tests /tmp/keyif-m8-01b-model/RenodaDetector.mlmodelc
zsh /tmp/keyif-m8-01b-build.sh Debug review-with
pnpm --filter @keyif/mobile typecheck
```

New tests cover known yaw plus translation, unchanged live points, nested detection placements, null without a fit, missing/malformed/Boolean coordinates, nonfinite inputs, Float overflow on input/output and valid bounded JSON. Only synthetic buffers and model metadata are used. The established CoreVideo/Xcode sandbox escalation was needed; no prebuild or pod install ran. Existing pods still include the ignored model with `KEYIF_DETECTOR=1`. No device build, camera-pixel output, prohibited services/commands, staging or commit occurred.

Phone alignment remains pending: compare `processedPosition` with raw RoomPlan object positions only when `fit.applied` is true, and record match counts. Null means no usable wall fit; it is not a successful alignment measurement.

## Morning update (orchestrator, 2026-10-21 ~03:10Z): 150-epoch model and thresholds
- **New model:** run `yolox-second-2026-10-all-full`, the same export trained with the `full` profile (150 epochs,
  multiscale 544–736) in 3.8 h.
- **Public-photo validation:** mean AP50 **0.321**, against 0.217 for the 40-epoch model.
- **M42, 19 reviewed frames, not trained on (`compare_prelabels.py`):**

  | Model | Threshold | Recall | Precision | Human-drawn boxes found (of 60) |
  |---|---|---|---|---|
  | 40-epoch | 0.5 | 0.25 | 0.28 | 16 |
  | 150-epoch | 0.5 | 0.58 | 0.22 | 36 |
  | 150-epoch | 0.7 | 0.48 | 0.36 | 27 |

  The new model at 0.7 dominates the old model at 0.5 on both recall and precision.
- **Thresholds raised for the new model's score calibration:**
  - overlay 0.5 → **0.7**;
  - placement 0.4 → **0.5**;
  - wouldMark gate 0.5 → **0.7**.

  The `settings` block logs the new values, and the tests were updated.
- **Core ML parity (synthetic pattern, 257 strong anchors):**
  - CPU_AND_GPU: IoU p1 0.984, score gap 0.002.
  - CPU_ONLY: IoU p1 0.972, score gap 0.016.
  - ALL (Neural Engine): IoU p1 0.912; score gap median 0.028, p95 0.063, max 0.089. This is just over the parity
    script's 0.08 bar, and 7 of 257 anchors flip at the 0.7 threshold.
  - Accepted for the field test. The morning page asks for a GPU scan as the exact-model reference next to the ANE
    scan.
- **Installed:** the 18 MB model at `Detector/` and `/tmp/keyif-m8-01b-model/`, ignored. The contract smoke test
  reports 61 classes, the Swift tests pass, and the Debug simulator pod build succeeds. The pod resources still
  include the model (`KEYIF_DETECTOR=1` install retained).


## Fix 2 — live floor/ceiling placement and fast decode (2026-10-21)

Implemented `M8-01b-fix-floor-ceiling.md` on `feature/mobile-m8`. Changed `SurfacePlacement.swift`,
`RoomDetector.swift`, `RoomDetectorInput.swift`, `RoomDetectorMath.swift`, `RoomDetectorTests.swift` and this
verification document. No new source file or podspec change was needed.

`PlacementRoom` now rejects floor polygons with fewer than three corners or horizontal area below 0.5 m²,
using the existing wall edges and lowest wall-bottom height instead. Wall edges are also retained when the
floor polygon is valid. Floor/ceiling ray intersections accept the floor polygon, wall polygon, or horizontal
edge distance ≤0.30 m from either polygon. `snap()` still uses only the primary polygon and its existing
0.25 m snap tolerance. The RoomPlan initializer delegates to a pure initializer so the host harness exercises
the production fallback, plane and snap implementations. Polygon area/validity, containment and segment distance
are pure free functions in the same file.

The DEBUG detector block adds `placementDebug`: `rays`, `floorPlaneHits`, `floorAccepted`, `ceilingPlaneHits`,
`ceilingAccepted`, `wallHits`, `acceptedBy: {polygon, walls, margin}`, `noHit`, `liveRooms` and `rejectedRays`.
Ray counters cover only FLOOR/CEILING-default detections that reach the ray step. Plane hits count forward
intersections within the existing 8 m range; accepted counters/reasons describe polygon acceptance before the
nearest allowed surface is selected. `wallHits` counts finite wall intersections; `noHit` counts rays with no
selected allowed hit. Wall-fallback polygons count under `acceptedBy.walls`. Live samples are at least 10 s
apart, capped at 40, and contain the requested counts/area/heights/source. Rejections retain only the first
40 plane misses, with time/class/surface/world point/edge distance. An absent edge distance is JSON null.
The existing finite-value sanitizer and sub-1 MB block bound still apply. No pixels or tensors enter diagnostics.

Each tensor is accessed through one scoped base pointer with its strides hoisted. A serial-queue-owned
`DetectorArrayDecoder` reuses Float32 score storage; `vImageConvert_Planar16FtoPlanarF` converts the Float16
score span in bulk, and contiguous rows use `vDSP_maxvi` with the runtime class count. Non-contiguous scores
use the scalar loop. A vector sum detects nonfinite scores and selects the scalar path to preserve its
ignore-nonfinite semantics. Thresholds, ties, NMS, padding-centre rules, class table, JS, normalizer and Release
guard are unchanged.

| Fix 2 check | Result / log |
| --- | --- |
| Swift host harness, `-D DEBUG -Onone`, warnings as errors | PASS; `/tmp/keyif-m8-01b-fix2-swift-tests.log`; current local model metadata contract count 61 |
| Synthetic Float16 1×8400×61 decode timing, conversion + NMS included | PASS; max **1.398 ms** over 10 runs, including first allocation; limit 15 ms; same log |
| Debug simulator pod, existing opted-in pods | PASS; `zsh /tmp/keyif-m8-01b-build.sh Debug review-with`; `/tmp/keyif-m8-01b-fix2-build-Debug.log` |
| Mobile typecheck | PASS; `/tmp/keyif-m8-01b-fix2-mobile-typecheck.log` |
| Mobile ESLint, zero warnings | PASS; `/tmp/keyif-m8-01b-fix2-mobile-lint.log` |
| Full mobile Jest | PASS; 75 suites, 1,125 tests, 1 existing todo, 3 snapshots; `/tmp/keyif-m8-01b-fix2-mobile-jest.log` |
| Existing synthetic Release-guard test | PASS; `/tmp/keyif-m8-01b-fix2-guard-tests.log` |
| Independent native/mobile and privacy reviews | Completed; source-attribution observation fixed and covered; no remaining findings |
| Diff / ignored model / index | `git diff --check` passes; model ignored and unstaged; no staging or commit |

Use the expanded host command in **Addendum — processed positions**, adding `-Onone` to `swiftc`; its file
list is unchanged. New tests cover inside/margin/1 m outside/empty edges, zero/one/two-corner and small-area
fallbacks, the exact 0.5 m² boundary, floor/ceiling hits through wall fallback, valid-floor wall-union acceptance,
unchanged snapping, diagnostic counters and caps, contiguous Float16/Float32 parity, ties and nonfinite scores.
Existing padded-stride, mixed-dtype, IOSurface, rendering, fusion and bounded-JSON tests still pass.

Initial sandbox runs could not access the existing CoreVideo IOSurface allocation or Xcode module-session
cache; the same commands passed with the established sandbox escalation. No prebuild, pod install, device
build/install/signing, dependency changes, camera-pixel output, Metro/API/worker/server action or storage
command ran. Existing opted-in pods/model remain in place.

Device verification remains necessary: the owner should rebuild the Debug client, scan floor furniture and a
ceiling fixture, and inspect `detector.placementDebug` alongside `detections[].placed.surface` and post-processing
latency. Check wall fallback source/corners/area when live floors are unusable, then confirm floor/ceiling
accepted counts and placements are nonzero for visible confident detections. Also test manual M8-19 floor and
ceiling marks. The Mac timing is synthetic decode performance, not a measured phone post-processing speedup;
actual room geometry and phone latency remain pending.
