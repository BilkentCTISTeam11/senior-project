# P3-1b — verification

Spec: [P3-1b-probe-fixes.md](P3-1b-probe-fixes.md) (architect review APPROVE WITH CHANGES; every finding applied, §12).
Date: 2026-10-30. Branch `feature/p3-0-home-model`. Nothing is committed and nothing is installed on the phone.

*Update 2026-11-10: committed in `38584f25` (2026-10-30). Runs 2 and 3 used this probe; see [P3-1-results.md](P3-1-results.md).*

## Files changed
- `apps/mobile/modules/capabilities/ios/MultiRoomProbeHost.swift`:
  - the chips (balcony, storage, garden);
  - frame evidence: `preRun`, `postStart` (after `didStartWith`), `postStart1s`, `atFinish`, session identity,
    configuration, anchor counts, camera samples per room, live walls (generation-stamped);
  - the hidden-pose probe (in memory only);
  - the per-room verdict and the run-level `frameDiagnosis`;
  - residual frames, loop closure (`shapeFit`, `hiddenFit`, `worldFit`) and the diagnostic `structureFit` run;
  - the optional ANE detector: tap at `didStartWith`, stop at finish, end and teardown, per-room numbers, status line.
- `MultiRoomProbeMath.swift`: `ProbePose`, `probePoseJSON`, `probeShapeFit`, `probeCameraInRoom`,
  `probeFrameVerdict`, `probeFrameDiagnosis`, `probeTagResiduals`, `probeTransformWalls`, `probeHiddenFit`,
  `probeStructureLoopClosure`, `ProbeDetectorRoomMarks`, `probePercentile`. Also run file v2, the v1/v2 list
  parsing, `withinTangential35Cm`, and the sampler `cam` / `yaw` fields.
- `RoomDetector.swift` (DEBUG): the additive `roomStats(_:)`. `RoomCaptureHost` does not call it.
- `CapabilitiesModule.swift` (DEBUG block): parses `detector` (`ane`, anything else is off) and `detectorClasses`.
- `tests/MultiRoomProbeTests.swift` and `tests/MultiRoomProbeReleaseGuardTests.py` (regex +
  `probeShapeFit|probeFrameVerdict`).
- JS: `src/capture/multiRoomProbe.ts`, `src/app/dev/multiroom.tsx`, `src/__tests__/multiRoomProbe.test.tsx`, and
  `src/i18n/locales/{en,tr}.json` (Balcony/Storage/Garden; Balkon/Depo/Bahçe).
- Not changed: `RoomCaptureHost.swift`, `RoomFrameTap.swift`, `SurfacePlacement.swift` (`LiveRoomMailbox`), apps/api,
  and the P3-2 spec.

## Results
| Check | Result |
| --- | --- |
| Swift host tests `MultiRoomProbeTests` | **PASS** (`MultiRoomProbeTests: all checks passed`). New checks: `probeShapeFit` (37° / (6, −1.5, 3) m with fresh IDs → < 1 cm RMS, < 0.1°; identifier path; square → `ambiguous`; **partial rescan** of a 6 × 4 m room with one wall missing → 4 matches, < 1 cm, 20° recovered; empty / single wall → nil). `probeCameraInRoom` (inside, margin, outside, non-finite, < 3 samples, no walls). `probeFrameVerdict` table: world / sessionReset (origin + heading −Z signature) / **roomLocal** (continuous + camera outside) / both / builderReframed flag / 35 cm neither / inconclusive fraction / < 3 samples / room 0 always `undetermined`. `probeFrameDiagnosis` (shared from rooms ≥ 1 / not / undecided). Pose yaw 0 / 90 / −90°, rounding, non-finite → nil. `probeTransformWalls` and its inverse. **`probeHiddenFit`** forward and inverse (12 cm recovered), and no shared key → nil. Residual frames (pre-merge excluded with pairs kept and `withinTangential35Cm` null; after-merge `structure`, no `optional`, `withinTangential35Cm`). Structure loop closure (−1.5° fit; merged → valid outcome). **`ProbeDetectorRoomMarks`** (per-room slice, p50/p95, **after stop() cleared the arrays: clamped, no trap**). Run file v2 keys; **v1 list entry** (version 1, `sharedFrame` null, detector off, same reason and counts; v1 `end: null` → crashed; a missing version is read as 1); v2 entry. |
| Python `MultiRoomProbeReleaseGuardTests.py` | **PASS**, 4 tests. |
| Python `DetectorReleaseGuardTests.py` | **PASS**, 1 test. |
| Jest `src/__tests__/multiRoomProbe.test.tsx` | **PASS**, 12 tests. New tests: chips in en and tr; **chip order equals the Swift `roomNames`** (parsed from source); the ANE option sends `detector` + `detectorClasses` + the `detectorStatus` label and Off sends neither; the screen radio starts with ANE; a v1 run renders `v1` and a v2 ANE run renders `v2 · ANE`. |
| Jest, full mobile suite (`pnpm --filter @keyif/mobile test --runInBand`) | **PASS**: 86 suites, 1238 passed, 1 todo. |
| `pnpm --filter @keyif/mobile typecheck` | **PASS** (exit 0). |
| `pnpm exec eslint . --max-warnings 0` (apps/mobile) | **PASS** (exit 0). |
| `KeyifCapabilities` pod, **Debug**, iphonesimulator arm64, clean | **`** BUILD SUCCEEDED **`**, **0** warnings from `modules/capabilities`. Two Swift 6 Sendable-capture warnings in the first build were fixed with a `MultiRoomWeakHost` box. The archive has 163 new-helper symbols (`probeShapeFit`, `probeFrameVerdict`, `probeCameraInRoom`, `probeHiddenFit`, `roomStats`); the `dev-multiroom` string is present. |
| `KeyifCapabilities` pod, **Release**, first attempt (this agent) | Blocked by the old `KEYIF_DETECTOR=1` Pods state: the script phase "Reject private detector weights in Release" failed. Not worked around. |
| Full `Renoda.app`, **Release**, iphonesimulator, `SKIP_BUNDLING=1`, `CODE_SIGNING_ALLOWED=NO`. Run by the orchestrator after `pod install` **without** `KEYIF_DETECTOR`. Derived data: `/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-roomplan/20edcab4-09fa-464e-a7fc-011b4a810820/scratchpad/p31b-release` | **`** BUILD SUCCEEDED **`**. The Pods in `apps/mobile/ios` are now the **non-detector** ones. This build predates the code-review fixes below, which touch only the DEBUG files. |
| `nm -a … \| swift-demangle \| grep -ciE 'multiroom\|serializeStructure\|roomPlanCaptureErrorCode\|matchProbeDoors\|probeLoopClosure\|probeMergeMovement\|probeCameraInRoom\|probeHiddenFit\|ProbeDetectorRoomMarks\|roomStats\|probeShapeFit\|probeFrameVerdict'` | **0** |
| `strings -a … \| grep -ciE 'multiroom\|startMultiRoomProbe\|serializeStructure\|roomStats'` | **0** |
| Control: `RoomCaptureHost` symbols in the same binary | 365 |
| **After the code-review fixes**: Swift host tests, both Python guards, multiroom Jest (12), tsc, lint, KeyifCapabilities Debug pod build (clean) | All **PASS**. Debug build: `** BUILD SUCCEEDED **`, 0 warnings from `modules/capabilities`. No `pod install` was run by this agent. |
| `git diff --check` | clean |

### Release exclusion
On the source side, Release exclusion holds:
- the new symbols live only in the files wrapped whole in `#if DEBUG` (`MultiRoomProbeHost/Math/Store.swift`,
  `RoomDetector.swift`) or in the DEBUG block of `CapabilitiesModule.swift`;
- the Python guard passes;
- `RoomDetectorMode` is DEBUG-only, so a Release reference would not compile.

## Commands
```sh
# Swift host tests (same compile set as P3-1)
TMPDIR=/tmp/keyif-p3-1b-tmp xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-p3-1b-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeMath.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeStore.swift \
  apps/mobile/modules/capabilities/tests/MultiRoomProbeTests.swift -o /tmp/keyif-p3-1b-probe-tests
/tmp/keyif-p3-1b-probe-tests
python3 apps/mobile/modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py -v
python3 apps/mobile/modules/capabilities/tests/DetectorReleaseGuardTests.py

# Pod target, CONFIG=Debug (passed) / Release (blocked, see above)
TMPDIR=/tmp/keyif-p3-1b-tmp CFFIXED_USER_HOME=/tmp/keyif-p3-1b-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration $CONFIG -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-p3-1b-native-build-$CONFIG OBJROOT=/tmp/keyif-p3-1b-native-objects-$CONFIG \
  CACHE_ROOT=/tmp/keyif-p3-1b-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-p3-1b-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-p3-1b-clang-cache SWIFT_MODULE_CACHE_PATH=/tmp/keyif-p3-1b-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO clean build

# JS
pnpm --filter @keyif/mobile exec jest src/__tests__/multiRoomProbe.test.tsx
pnpm --filter @keyif/mobile test --runInBand
pnpm --filter @keyif/mobile typecheck
(cd apps/mobile && pnpm exec eslint . --max-warnings 0)
```

## Code-review fixes (2026-10-30)
1. Excluded pre-merge residuals also null `withinTangential35Cm` (tested).
2. The primary structure and residuals are persisted before the diagnostic `structureFit` run.
3. Room 0 is `undetermined`, and `sharedFrame` uses rooms ≥ 1 (tested).
4. A capture error or unexpected stop while scanning freezes the live walls and records the detector deltas.
5. The 2 s detector fallback writes the summary.
6. `.ane` = `MLComputeUnits.all` (documented).
7. `liveRoom.offer` runs only with the detector on.
8. The `MultiRoomLiveWalls` open/closed semantics are documented.

Nit 10 (DEBUG `RoomDetector` uses `ProbeDetectorRoomMarks`) is left as it is and noted in spec §12.

## Deviations from the spec
- **`probePercentile`** replaces `detectorPercentile` in the per-room detector numbers. The rule is the same; the
  reason is that `RoomDetectorMath.swift` depends on RoomPlan-only types, so it cannot join the host test compile.
- **Shape-fit test room:** one wall is split into 1 m + 3 m segments. A plain rectangle is 180° symmetric and is
  correctly reported `ambiguous`.
- **Verdict thresholds:** live → built identity is ≤ 10 cm / 2° and reframed is > 50 cm / 10°, as in the spec
  §6.2. All thresholds are written into `frameDiagnosis.thresholds`.
- **`structureFit`** is top-level, with one diagnostic StructureBuilder run covering all rescans, rather than
  per loop-closure item (spec §8).

## Not verifiable off-device
`MultiRoomProbeHost.swift` imports RoomPlan, ARKit and UIKit. Its behaviour is checked only by the owner's run 2
(spec §10, holding the phone still ~3 s after each "Sonraki oda"). Run 2 shows:
- the live `postStart` timing and the frame verdicts;
- whether `CapturedRoom`'s Codable payload carries a 16-number transform (`codableKeys` / `hiddenTransforms`);
- the detector's per-room frame counts and p95.

The model file has been deleted, so a detector run on the phone needs the model restored. Without it the probe
records `MODEL_MISSING` in `detector.status` and the run still completes.
