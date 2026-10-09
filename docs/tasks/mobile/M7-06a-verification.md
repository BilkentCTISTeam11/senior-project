# M7-06a — CaptureResult v2 verification — 2026-10-09

Implemented on `feature/mobile-m7`, including every architect override in the task spec. No commits,
JavaScript dependency changes, physical-device builds/installs, or server restarts. Build products, exports,
logs and temporary caches use explicit `/tmp/keyif-m7-06a-*` paths. Prebuild regenerated ignored files under
`apps/mobile/ios/`; no generated native files are part of the change.

## Behavior

The native whitelist now emits our contract `version: 2`, story, sections, confidence, deterministic sorted
completed edges, optional local surface corners/finite curves, closed object attributes and session statistics.
RoomPlan's own version is not exported. Curve angles are converted to radians and all five curve values must
be finite. Non-finite section centres are dropped, and optional surface corners are omitted if any corner is
non-finite. Absent corners, curves, parent ids and attributes are omitted. Floors retain their narrower whitelist.
Every switch over a RoomPlan enum has an `@unknown default`.

Instruction callbacks map their non-Sendable enum to a string before dispatching to main, with the callback's
monotonic timestamp. Main-only state counts instruction changes, closes intervals on normal/unknown instructions/Done, rounds total
seconds to tenths, freezes the session at Done and uses it at confirmation. Repeated identical instructions do
not increment transitions. Teardown resets all timing state. Existing phase, Cancel, background, preview and
processing guards remain. Session errors map scene-size/heat/tracking failures to `SCENE_TOO_LARGE`, `TOO_HOT`
and `TRACKING_LOST`; other session errors remain `INTERRUPTED`. Processing failures remain `PROCESSING_FAILED`.
The three new codes use the existing generic `capture.scanError` UI message.

The normalizer accepts v1/v2, rejects v3, and leaves geometry and warnings unchanged between matching versions.
Metadata is parallel to retained objects after filtering and the 150-object cap. V1 metadata contains only
`sourceId`; v2 carries confidence, story and optional attributes filtered to known keys and values. Unknown
values such as `sofaType: "sectional"` are dropped, with empty attribute maps omitted from metadata; the raw scan
remains unchanged for sharing. Review installs metadata, visibility edits
keep indices aligned, and discard/successful review save clear it. Production retains metadata only in memory.
`flow.ts` still sends only `state.input`, name and optional consent; the expanded payload privacy tests cover
both versions. No UI or API payload changed. `capture.ts` needs no change because native codes remain strings.

`sampleScan()` remains explicitly v1 and the development sample action still uses it. `sampleScanV2()` is
synthetic, derived from the v1 sample. Its whitelist and units/shape are tested separately. The real-recording
manifest remains empty and unchanged; its 2–3 real-recording rule and TODO remain. Golden entries now accept an
optional version (default 1), checked against the recording, with separate surface/door/object/floor key lists
and nested whitelists.

## Review fixes and current verification — 2026-10-09

Applied `M7-06a-review-fixes.md` to the uncommitted implementation:

- The Swift serializer drops sections with any non-finite centre coordinate and omits optional surface
  `polygonCorners` when any coordinate is non-finite, avoiding failure of the whole JSON result for these
  optional fields. Required floor/core geometry keeps its existing validation behavior.
- Each of the eight attribute enums has an explicit case-to-string switch with `@unknown default` returning
  nil, so future/unknown values omit the key. The normalizer independently filters attribute keys and values,
  omitting an empty result. It leaves the raw scan untouched and retains object/metadata alignment.
- An unknown RoomPlan instruction follows the normal-instruction path: close the active interval, clear the
  current instruction and count no transition.
- Added three normalizer regression cases: unknown sofa value omitted without losing geometry, mixed valid/
  invalid/non-string/unknown-key attributes filtered, and recognized values for all eight keys preserved.

| Required review check                        | Result                                                                      | Evidence                                         |
| -------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| Mobile `eslint src --max-warnings 0`         | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06a-review-lint.log)         |
| Mobile typecheck                             | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06a-review-typecheck.log)    |
| Full mobile Jest                             | **51 suites, 679 tests passed, 1 TODO**, exit 0; no console warnings/errors | [log](/tmp/keyif-m7-06a-review-jest.log)         |
| Swift SDK typecheck, warnings-as-errors      | Passed, exit 0                                                              | [log](/tmp/keyif-m7-06a-review-swift.log)        |
| Simulator-only `KeyifCapabilities` pod build | **BUILD SUCCEEDED**, exit 0; both changed Swift files recompiled            | [log](/tmp/keyif-m7-06a-review-native-build.log) |
| `git diff --check`                           | Passed                                                                      | Final working-tree check                         |

The simulator build reused the previously approved command and all its explicit `/tmp/keyif-m7-06a-*` paths.
The initial successful build log was archived before rerunning; the review build output was then copied to the
review log linked above. The build reports the existing Hermes script-phase and manual target-order warnings.
No prebuild, exports, Doctor or workspace checks were rerun for this review; their initial results remain below.
No dependencies, device builds/installs, commits or server restarts were performed.

The exact review Swift typecheck command was:

```bash
TMPDIR=/tmp/keyif-m7-06a-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-06a-swift-cache \
  -warnings-as-errors > /tmp/keyif-m7-06a-review-swift.log 2>&1
```

**Verification limits:** Real Swift output is checked against the contract only after the first device v2
recording is added to the golden manifest. The manifest is still empty; the synthetic v2 contract test does not
verify native serializer output. The new error-code Jest cases cannot prove that Swift emits those codes; that
requires device QA. Non-finite Swift inputs and future enum values were handled by source review and SDK/pod
compilation, not exercised through live native callbacks. Owner device QA remains pending, including Cancel,
backgrounding and `SCENE_TOO_LARGE` (**not observed**).

Files changed for this review: `RoomCaptureSerializer.swift`, `RoomCaptureHost.swift`, `normalizeCapture.ts`,
`captureNormalizer.test.ts` and this verification document. The TypeScript contract is unchanged.

## Final TypeScript contract

The following is copied from `src/capture/types.ts`, including the shared definitions, v1 compatibility and
memory-only metadata types.

```ts
import type { Vec3 } from '@keyif/scene-schema';

/** RoomPlan matrix: 16 column-major values, translation in indices 12–14. */
export type CaptureTransform = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
export interface CaptureElement {
  identifier: string;
  parentIdentifier?: string;
  transform: CaptureTransform;
  dimensions: Vec3;
}
export interface CaptureResultV1 {
  version: 1;
  walls: CaptureElement[];
  doors: (CaptureElement & { isOpen?: boolean })[];
  windows: CaptureElement[];
  openings: CaptureElement[];
  objects: (CaptureElement & { category: string })[];
  floors: { transform: CaptureTransform; polygonCorners: Vec3[] }[];
}
export type Confidence = 'low' | 'medium' | 'high';
export type CaptureEdge = 'top' | 'right' | 'bottom' | 'left';
export type CaptureSectionLabel =
  'livingRoom' | 'bedroom' | 'bathroom' | 'kitchen' | 'diningRoom' | 'unidentified';
export interface CaptureCurve {
  /** Centre in the surface's local plane, in metres. */
  centerX: number;
  centerY: number;
  /** Radius in metres. */
  radius: number;
  /** Angles in radians. */
  startAngle: number;
  endAngle: number;
}
export interface CaptureAttributes {
  chairType?: 'dining' | 'stool' | 'swivel' | 'unidentified';
  chairLegType?: 'four' | 'star' | 'unidentified';
  chairArmType?: 'existing' | 'missing';
  chairBackType?: 'existing' | 'missing';
  sofaType?: 'rectangular' | 'lShaped' | 'lShapedExtension' | 'singleSeat' | 'unidentified';
  tableType?: 'coffee' | 'dining' | 'unidentified';
  tableShapeType?: 'rectangular' | 'circularElliptic' | 'lShaped' | 'unidentified';
  storageType?: 'cabinet' | 'shelf';
}
export type CaptureInstruction =
  'moveCloseToWall' | 'moveAwayFromWall' | 'slowDown' | 'turnOnLight' | 'lowTexture';
export interface CaptureSession {
  durationSeconds: number;
  instructions: Partial<Record<CaptureInstruction, { transitions: number; seconds: number }>>;
}
export interface CaptureSurfaceV2 extends CaptureElement {
  confidence: Confidence;
  story: number;
  completedEdges: CaptureEdge[];
  polygonCorners?: Vec3[];
  curve?: CaptureCurve;
}
export interface CaptureResultV2 {
  version: 2;
  story: number;
  sections: { label: CaptureSectionLabel; center: Vec3; story: number }[];
  walls: CaptureSurfaceV2[];
  doors: (CaptureSurfaceV2 & { isOpen?: boolean })[];
  windows: CaptureSurfaceV2[];
  openings: CaptureSurfaceV2[];
  objects: (CaptureElement & {
    category: string;
    confidence: Confidence;
    story: number;
    attributes?: CaptureAttributes;
  })[];
  floors: {
    transform: CaptureTransform;
    polygonCorners: Vec3[];
    confidence: Confidence;
    story: number;
  }[];
  session: CaptureSession;
}
export type CaptureResult = CaptureResultV1 | CaptureResultV2;
export interface CapturedObjectMeta {
  sourceId: string;
  confidence?: Confidence;
  attributes?: CaptureAttributes;
  story?: number;
}
export interface CaptureMeta {
  objects: CapturedObjectMeta[];
}
```

## Initial implementation results (before review fixes)

| Check                                                              | Result                                                                                                               | Evidence                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Mobile `eslint src --max-warnings 0`                               | Passed, exit 0 (final source/tests)                                                                                  | [log](/tmp/keyif-m7-06a-mobile-lint.log)                |
| Mobile typecheck                                                   | Passed, exit 0 (final source/tests)                                                                                  | [log](/tmp/keyif-m7-06a-mobile-typecheck.log)           |
| Full mobile Jest                                                   | **51 suites, 676 tests passed, 1 TODO**, exit 0; no console warnings/errors                                          | [log](/tmp/keyif-m7-06a-mobile-jest.log)                |
| Focused capture Jest (initial run)                                 | 6 suites, 98 tests passed, 1 TODO                                                                                    | [log](/tmp/keyif-m7-06a-focused-jest.log)               |
| Workspace `pnpm lint`                                              | Passed, exit 0                                                                                                       | [log](/tmp/keyif-m7-06a-workspace-lint.log)             |
| Workspace `pnpm typecheck`                                         | Passed, exit 0                                                                                                       | [log](/tmp/keyif-m7-06a-workspace-typecheck.log)        |
| Workspace `pnpm test`                                              | Passed, exit 0: non-mobile 286 tests passed/2 skipped; mobile 675 passed/1 TODO before the final extra v2 share case | [log](/tmp/keyif-m7-06a-workspace-tests.log)            |
| `expo export --platform all --output-dir /tmp/keyif-m7-06a-export` | Passed, exit 0; iOS, Android and web emitted                                                                         | [log](/tmp/keyif-m7-06a-export.log)                     |
| `expo prebuild --platform ios` including CocoaPods                 | Passed on approved network-enabled retry, exit 0; CocoaPods installation completed                                   | [log](/tmp/keyif-m7-06a-prebuild-retry.log)             |
| Simulator-only `KeyifCapabilities` pod build                       | **BUILD SUCCEEDED**, exit 0; arm64, iOS Simulator SDK 27.0, deployment target 17.0                                   | [log](/tmp/keyif-m7-06a-initial-native-build-retry.log) |
| Swift SDK typecheck, warnings-as-errors                            | Passed, exit 0                                                                                                       | [log](/tmp/keyif-m7-06a-swift.log)                      |
| `pnpm --filter @keyif/mobile why react --depth=10`                 | Only `react@19.2.3` in mobile graph                                                                                  | [log](/tmp/keyif-m7-06a-react.log)                      |
| Expo Doctor                                                        | **20/21 passed**, exit 1; existing four patch mismatches                                                             | [log](/tmp/keyif-m7-06a-doctor-retry.log)               |
| `git diff --check`                                                 | Passed                                                                                                               | Final working-tree check                                |
| Full browser e2e                                                   | Not required by this spec: no web-visible UI files changed                                                           | No servers restarted                                    |
| Real scans / physical-device QA                                    | Owner-run, pending; **SCENE_TOO_LARGE: not observed**                                                                | Steps below                                             |

Final Jest covers v1/v2 input and warning equality (including warnings), v3 rejection, dropped/outside/capped
metadata alignment, omitted attributes, review/discard/visibility/save metadata behavior, both-version share
and privacy assertions, preservation of new native error codes, and their generic UI messages.

The first sandboxed prebuild could not add the CocoaPods CDN source; Expo returned exit 0 despite reporting a
pod-install failure, so it was not counted as success. The approved retry completed installation with pod/cache
homes under `/tmp/keyif-m7-06a-*`. The first simulator build exited 65 because Xcode could not write its module
session validation file; the approved retry with explicit cache roots succeeded. The initial Doctor network
checks failed in the sandbox; the approved retry completed them. These environment attempts are recorded in
[prebuild](/tmp/keyif-m7-06a-prebuild.log), [build](/tmp/keyif-m7-06a-native-build.log) and
[Doctor](/tmp/keyif-m7-06a-doctor.log).

Doctor expects expo 57.0.27, expo-constants 57.0.21, expo-linking 57.0.12 and expo-router 57.0.25; installed
versions remain 57.0.26, 57.0.20, 57.0.11 and 57.0.24. These match the existing M7-01b mismatch report. No
dependencies were changed. The successful pod build also reports upstream Expo header/nullability warnings,
empty generated codegen objects, manual target-order deprecation and the existing Hermes script-phase warning;
the standalone host/serializer typecheck has no Swift diagnostics. Its log contains sandboxed Xcode cache/fs-event
notices from `xcrun`, which did not prevent typechecking.

## Exact native commands

Swift SDK typecheck (the exact command run):

```bash
TMPDIR=/tmp/keyif-m7-06a-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-06a-swift-cache \
  -warnings-as-errors > /tmp/keyif-m7-06a-swift.log 2>&1
```

Successful simulator pod command (no app build or install):

```bash
TMPDIR=/tmp/keyif-m7-06a-tmp CFFIXED_USER_HOME=/tmp/keyif-m7-06a-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-06a-native-build OBJROOT=/tmp/keyif-m7-06a-native-objects \
  CACHE_ROOT=/tmp/keyif-m7-06a-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m7-06a-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-06a-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-06a-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build \
  > /tmp/keyif-m7-06a-native-build-retry.log 2>&1
```

Successful prebuild command:

```bash
CI=1 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m7-06a-expo-home \
  TMPDIR=/tmp/keyif-m7-06a-tmp CP_HOME_DIR=/tmp/keyif-m7-06a-cocoapods \
  CP_CACHE_DIR=/tmp/keyif-m7-06a-pod-cache \
  pnpm --filter @keyif/mobile exec expo prebuild --platform ios \
  > /tmp/keyif-m7-06a-prebuild-retry.log 2>&1
```

## Owner device QA — pending

The SDK check and simulator pod build do not verify real camera/LiDAR callbacks. The owner must rebuild the
native development client with these changes; the agent did not build or install a physical-device app.
Keep the existing servers running.

1. On the iPhone 17 Pro, sign in with capture enabled, accept consent as needed and perform one real room scan.
   Trigger RoomPlan coaching if possible, then tap Done, wait in preview, and confirm Use scan. Open the React
   review screen and check the floor, ceiling, openings and furniture still match the scan.
2. Tap **Share raw scan JSON** in development review and AirDrop the text to the Mac. Until M7-06b, save/rename
   that exact text as `.json`. Check `version: 2`, top-level story/sections/session, confidence/story on all
   exported geometry, and lexically sorted completedEdges on surfaces. Check non-empty local surface corners
   and finite curves where RoomPlan supplies them, metres/radians, and sofa/table/chair/storage attributes where
   recognized. Absent optional fields should be omitted, with no nulls or media. Session instructions should
   omit normal/never-seen instructions, count changes rather than callbacks, and have seconds rounded to tenths.
   Waiting in processing/preview must not extend the run-to-Done duration.
3. Save the review after hiding one object. Check that the outgoing capture body contains only normalized
   geometry, name and optional consent; no metadata, source ids, sections, session, attributes or raw surfaces.
   Review/raw/metadata should clear after successful save or Scan again.
4. Verify **Cancel** while scanning and again in preview: return to consent without an error toast; start again
   successfully. Verify backgrounding while scanning and processing still interrupts, dismisses and permits a
   fresh scan, with no resumed capture or permanent BUSY. These native checks remain pending even though the
   React cancellation/retry tests pass and native phase guards were preserved.
5. If practical, scan a very large space to force `SCENE_TOO_LARGE`. Check native rejection and the existing
   generic scan-error message, followed by a working retry. Otherwise record **not observed** (current status).
   Likewise record TOO_HOT/TRACKING_LOST only if actually observed; no physical stress/error tests were run.
6. Record the device/iOS/build, exported JSON, observed instruction/error codes, and results here. If retaining
   real goldens, follow the fixture README and supply 2–3 measured recordings with manifest `version: 2`; never
   put the synthetic v2 sample in the real-recording manifest.

## Changed files

- `apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift`
- `apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift`
- `apps/mobile/src/capture/types.ts`
- `apps/mobile/src/capture/normalizeCapture.ts`
- `apps/mobile/src/capture/store.ts`
- `apps/mobile/src/capture/sample.ts`
- `apps/mobile/src/__tests__/captureGolden.test.ts`
- `apps/mobile/src/__tests__/captureNormalizer.test.ts`
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/src/__tests__/captureNative.test.ts`
- `apps/mobile/src/__tests__/captureV2Contract.test.ts` (new)
- `apps/mobile/src/capture/__fixtures__/roomplan/README.md`
- `docs/tasks/mobile/M7-06a-verification.md` (new)

The untracked task specs `M7-06a-capture-result-v2.md`, `M7-06a-review-fixes.md` and `M7-06b-raw-scan-library.md` are not implementation
changes and were left untouched. No shared packages, API, web, worker, UI routes, native bridge registration,
manifest contents or dependency files were edited.
