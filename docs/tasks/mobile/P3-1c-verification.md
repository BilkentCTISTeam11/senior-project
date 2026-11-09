# P3-1c — verification

Spec: [P3-1c-exterior-probe.md](P3-1c-exterior-probe.md) (rev 3, architect-approved; implementation review CHANGES
REQUESTED, all ten items applied, spec §0). Date: 2026-10-31. Branch `feature/p3-0-home-model`. Nothing is committed,
nothing is installed on the phone, no `pod install` was run, and the detector model was not copied.

*Update 2026-11-10: committed in `32854541` (2026-10-31). No run result of the P3-1c exterior probe is recorded in the repo docs; see [P3-open-items.md](P3-open-items.md).*

## Files changed
- `apps/mobile/modules/capabilities/ios/MultiRoomProbeHost.swift` (DEBUG):
  - phase `.exterior`, `MultiRoomProbeExteriorOptions` (`startWith`, `overlay`) through presenter → host;
  - controls: "Dış" in `.between`, label / attribute / preview chips, the centre crosshair, "Nokta ekle" (long press =
    repeat of the nearest original of the label), "Geri al", "Yeni grup", "Dışı bitir";
  - entry: hold-still prompt, configuration copy or fresh gravity configuration (`planeDetection` on,
    `sceneReconstruction = []`, `environmentTexturing = .none`), `run(options: [])`, entry poll (`entryGapMs`,
    `framesAdvancingAfterRun`, `trackingAfterRunMs`), taps blocked until a normal frame after the run;
  - taps: raycasts in the spec order inside `autoreleasepool`, 6 m cap for near labels except the far-aim L baseline
    tap, far labels ray only, named anchors `p3c-<run>-<id>` found and removed by name at segment end and checked again
    before the next room (`anchorsLeft`);
  - 1 Hz plane poll (latest values only, no boundary), far-plane filter and cap at segment end;
  - overlay `ARSCNView` with the delegate identity check; a changed delegate ends the run (`overlayRefused`);
  - per-room `afterExteriorGate` (5 s timer, `roomPlanCode` null without an error, `lateDidStartSeconds`);
  - room 0 `preRun` after an exterior segment; `planeAnchorsPreRun` / `planeAnchorsPostStart` in the frame metrics;
  - thermal: critical ends the run in every active phase, serious warns, an unknown state is `unknown` and never ends
    the run; run-start gate only for exterior-first runs; debounced persist with `persistMsMax`;
  - room chip `entrance` (Giriş) after `garden`.
- `MultiRoomProbeMath.swift` (DEBUG): signed `fit` in `mergeMovement` rows, sampler `ext` / `planes` / `battery`,
  `probeFrameVerdict(hasPreRun:)`, `probeHorizontalDistance`, `probePathLength`, `probeStartReturn`,
  `probeExteriorPreconditions`, `probeExteriorRepeatOriginal`, `probeExteriorKeptPlanes`, `ProbeExteriorTap` /
  `ProbeExteriorPlane` / `ProbeExteriorSegment`, run file v3 and the `exteriorSegments` list field.
- `CapabilitiesModule.swift` (DEBUG block): parses `startWith` and `overlay`.
- `tests/MultiRoomProbeTests.swift`; `tests/MultiRoomProbeReleaseGuardTests.py` (regex
  `probeExterior|ProbeExterior|ExteriorProbe|exteriorSegment`). No new Swift file (it would need `pod install`), so
  `PROBE_FILES` is unchanged.
- JS: `src/capture/multiRoomProbe.ts`, `src/app/dev/multiroom.tsx` (start radio, overlay switch, segment summary,
  refusal and `overlayRefused` texts), `src/__tests__/multiRoomProbe.test.tsx`, `src/i18n/locales/{en,tr}.json`.
- Mac: `tools/p3/exterior_analysis.py`, `tools/p3/test_exterior_analysis.py`, `tools/p3/README.md`,
  `tools/p3/fixtures/apply_fit_parity.json` (synthetic; expected values written by Swift `probeApplyFitToWalls`).
- `.gitignore`: `tools/p3/*.json` (the fixture sits in a subfolder and stays tracked).
- Not changed: `HomeCaptureHost.swift`, `RoomCaptureHost.swift`, `RoomFrameTap.swift`, `SurfacePlacement.swift`, the
  podspec, the Pods.

## Results
| Check | Result |
| --- | --- |
| Swift host tests `MultiRoomProbeTests` | **PASS** (`MultiRoomProbeTests: all checks passed`). New: `hasPreRun` verdicts (room 0 with a 3 m shift → `sessionReset`, continuous → `world`, no preRun → `undetermined`), diagnosis counts a judged room 0; preconditions (nil / gravity accepted, gravityAndHeading / camera refused, start 79 % or serious refused, later 30 % serious → warning, 24 % refused, critical refused, unknown thermal); signed `mergeMovement` fit (existing keys kept, null when unmatched); fit parity against the fixture (1 mm, 1e-6 rad); path length with a 6 m jump; start return; horizontal distance; nearest repeat original; plane filter and cap; segment / tap / plane keys and a CON-12 key scan; run file v3, v3 list entry, v1 / v2 entries unchanged, v3 `end: null` → crashed; sampler fields. |
| Python `MultiRoomProbeReleaseGuardTests.py` | **PASS**, 4 tests. |
| Python `DetectorReleaseGuardTests.py` | **PASS**, 1 test. |
| Python `tools/p3/test_exterior_analysis.py` (`python3 -I`) | **PASS**, 38 tests. |
| Jest `src/__tests__/multiRoomProbe.test.tsx` | **PASS**, 25 tests. |
| Jest, full mobile suite (`jest --runInBand --forceExit`) | **PASS**: 94 suites, 1480 passed, 1 todo. Without `--forceExit` the run passed too but Jest did not exit afterwards (open handle; not investigated). |
| `pnpm --filter @keyif/mobile typecheck` | **PASS** (exit 0). |
| ESLint on the touched TS/TSX files, `--max-warnings 0` | **PASS** (exit 0). |
| `KeyifCapabilities` scheme, **Debug**, `generic/platform=iOS`, existing dev-build derived data, `DEVELOPMENT_TEAM=C47AB9ULR5` | **`** BUILD SUCCEEDED **`**, 0 warnings from the probe files or `CapabilitiesModule.swift`. Compile only, nothing installed. |
| `Renoda` app scheme | **Not run.** The installed Pods still list `Detector/RenodaDetector.mlmodelc` in the copy-resources script (`KEYIF_DETECTOR_INCLUDED=1`) while `Detector/` is empty, so the app build stops at "[CP] Copy Pods Resources". It needs the local model back or a `pod install` without `KEYIF_DETECTOR`. |
| Release build plus `nm` / `strings` symbol scan | **Pending** (needs the non-detector Pods; see P3-1b-verification.md for the command). Source-level exclusion holds: all new code is in the files wrapped whole in `#if DEBUG` or in the DEBUG block of `CapabilitiesModule.swift`, and the guard passes. |

## Commands
```sh
TMPDIR=/tmp/keyif-p3-1c-tmp xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-p3-1c-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeMath.swift \
  apps/mobile/modules/capabilities/ios/MultiRoomProbeStore.swift \
  apps/mobile/modules/capabilities/tests/MultiRoomProbeTests.swift -o /tmp/keyif-p3-1c-probe-tests
/tmp/keyif-p3-1c-probe-tests
python3 apps/mobile/modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py -v
python3 apps/mobile/modules/capabilities/tests/DetectorReleaseGuardTests.py
python3 -I tools/p3/test_exterior_analysis.py -v

(cd apps/mobile/ios && xcodebuild -workspace Renoda.xcworkspace -scheme KeyifCapabilities -configuration Debug \
  -destination generic/platform=iOS -derivedDataPath <scratchpad>/dev-build DEVELOPMENT_TEAM=C47AB9ULR5 build)

pnpm --filter @keyif/mobile exec jest src/__tests__/multiRoomProbe.test.tsx
pnpm --filter @keyif/mobile exec jest --runInBand --forceExit
pnpm --filter @keyif/mobile typecheck
(cd apps/mobile && pnpm exec eslint --max-warnings 0 src/capture/multiRoomProbe.ts src/app/dev/multiroom.tsx \
  src/__tests__/multiRoomProbe.test.tsx)
```

## Device-only checks (new dev client required; not covered by host tests)
**E0 (separate short session):**
1. Dev screen: Başlangıç Dış, Önizleme katmanı off. At < 80 % battery the probe refuses with the TR text (no run file).
2. "Telefonu 3 sn sabit tutun" shows; "Nokta ekle" stays disabled until tracking is normal after the run. In the file:
   `entry.postRun` not stale, `framesAdvancingAfterRun: true`, `entryGapMs` and `trackingAfterRunMs` present,
   `configSource: "fresh"`, `applied.planeDetection` 3.
3. Answer the preview chip (canlı / karanlık) → `previewMode` / `previewLive`.
4. Baseline pair, "Dışı bitir", "Evi bitir": the segment has two taps with `anchorPoint` and `anchorShiftCm`.
5. If the preview was dark: repeat with the overlay on. `previewMode: "overlay"` and `delegateUnchanged: true`, or the
   run ends with `overlayRefused` (shown as text on the dev screen).

**Run A:**
1. After the first segment, room 0 has `frame.preRun`, a real `verdict` and `afterExteriorGate.result: "passed"`
   (`roomPlanCode` null); `planeAnchorsPreRun` shows the planes left by the segment, `planeAnchorsPostStart` after the
   RoomPlan run.
2. The segment record has `anchorsLeft: 0` (every anchor removed by name before RoomPlan ran), `droppedFar` and plane
   counts within the cap, and `overlayDetachFramesAdvance: true` if the overlay was used.
3. Every room after the second segment carries `afterExteriorGate`; a timeout keeps the run going, and a late start
   shows `lateDidStartSeconds`.
4. A long press on "Nokta ekle" after the loop gives a facadeCorner tap whose `repeatOf` is the nearest original.
5. The far-aim L baseline tap from the 0 end is accepted beyond 6 m.
6. Thermal: serious shows the warning and blocks nothing; critical ends with reason `thermal`.

## Notes
- **Thermal critical now ends room-only runs too** (P3-1b continued at critical). ANE thermal curves from P3-1c runs
  are not comparable with P3-1b runs past the critical point.
- The run-start gate (battery ≥ 80 %, thermal nominal or fair) applies only to exterior-first runs.
- Planes reach the run file only at segment end, after the far filter; a crash mid-segment loses that segment's planes.
- `anchorsLeft` is null when no room follows the segment.
- Run files are never committed; the Mac script refuses run, tape and output paths inside the work tree.
