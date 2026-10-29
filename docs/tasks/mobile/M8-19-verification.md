# M8-19 verification — mark items during the scan

Date: 2026-10-12. Branch: `feature/mobile-m8`, starting HEAD `6733c8c`.
The Architect review overrides the original task body. No commit was made.

Status: implementation and automated checks pass, including the orchestrator-approved 1 cm rug API change. Phone measurements remain pending. No physical-device build/install or phone QA was performed.

## Second API change (orchestrator decision, reported to the owner) — 2026-10-12

The owner explicitly approved lowering **only** `CapturedObjectInputDto.height` from `minimum: 0.05` / `@Min(0.05)` to `minimum: 0.01` / `@Min(0.01)`. This resolves the required 1 cm manual rug's save incompatibility and is the **second API change**, in addition to the Architect review's MANUAL/DETECTOR key-validation rule. Width/depth remain at 0.05 m, the maximum remains 10 m, and other DTO height limits are unchanged. This loosens validation without affecting older app payloads; scene-schema already accepts positive heights. No Prisma migration was added or run.

The isolated e2e case saves a **0.01 m MANUAL `textiles.rug` with FLOOR anchor and no rawCategory**, checks its exact saved fields and subsequent GET, and rejects height 0.009 m, width 0.049 m and depth 0.049 m with `VALIDATION_FAILED`. The full suite passed **23 files / 206 tests** with the same `/tmp/keyif-m8-19-api-e2e.cjs` wrapper, database **keyif_mobile_e2e** and Redis **DB 5**. Its temporary worker stopped in `finally`, and a process check confirmed neither the wrapper nor worker remained.

OpenAPI/api-client regeneration updates `packages/api-client/openapi.json` with exactly one diff: `components.schemas.CapturedObjectInputDto.properties.height.minimum` is 0.01. Generated `src/schema.d.ts` is byte-identical: TypeScript generation does not encode numeric minimums. `pnpm --filter @keyif/api-client check` completed API build/export and generation, then exited **1 solely for that expected uncommitted OpenAPI diff**. A structural comparison to HEAD proved no other OpenAPI field changed; repeat export/generation was byte-identical. Evidence: `/tmp/keyif-m8-19-api-client-check.log`, `/tmp/keyif-m8-19-api-client-repeat-generation.log`, `/tmp/keyif-m8-19-api-client-generated-check.json`.

Affected checks were rerun after building scene-schema, then scene-engine, before consumers: API typecheck/lint, the full isolated e2e suite, api-client generation/build/typecheck/13 tests, mobile typecheck, and the focused mobile mark/flow Jest tests. Native simulator builds and exports from the original implementation remain applicable; no native/mobile implementation changed for this approval. No commit was made.

## Review fixes — 2026-10-12

All 14 items in [M8-19-review-fixes.md](M8-19-review-fixes.md) are addressed on the same uncommitted change. The orchestrator-decision API wording above is preserved.

1. Without a rigid fit, a wall mark is projected directly onto the processed wall and clamped. Wall-centre translation is removed. A Swift regression extends one end of the processed wall by 1 m and proves the mark's along-wall position stays unchanged; reversed facing, fit and unmatched cases remain covered.
2. Re-seating checks whether the saved surface id still appears in the live Done snapshot. Only a missing id uses the nearest finite live wall within 0.3 m by `placementWallPoint` distance, then that wall's match. Swift tests cover changed ids, identifier priority, a too-distant fallback and a missing match. DEBUG logs add `wallLookup=identifier|nearest|none`; the stored original surface id is retained.
3. Hold-steady, miss and wrong-surface failures retain the selected type, transparent overlay and centre button. `clearMarkMode()` occurs only after `marks.append` succeeds, or existing explicit selection/Done/Cancel/lifecycle cleanup. Failures still announce their feedback, so a second tap or centre-button attempt needs no new type selection.
4. Mark/Undo actions are pinned 8 pt above `statusLabel.topAnchor`; the bottom prompt can grow at capped 1.6× Dynamic Type without being covered by those buttons.
5. A CEILING mark whose key also allows WALL attaches to a polygon wall within 0.3 m, using the wall's inward offset and orientation with its top at the ceiling. Its explicit CEILING anchor is preserved. Jest covers a near-wall curtain, a far-wall curtain and a ceiling-only chandelier that keeps its previous position.
6. An oversized UTF-8 `markKeys` payload falls back to the ordered eight quick keys and warns only in development. Jest supplies a list exceeding 64 KB, verifies the bounded quick-key payload and successful native capture, and confirms production does not warn.
7. The unused `placementRay` orientation argument is removed; orientation is still correctly supplied when copying the frame's display transform.
8. Each tap builds one `PlacementRoom` snapshot and passes it to both the CapturedRoom placer and AR-hit snap. The existing CapturedRoom/metadata protocol entry point remains available for future callers.
9. DEBUG per-mark diagnostics now include `surface` and `arSurface` alongside `arDeltaCm`. AR surface is the snapped live surface, `unavailable` with no AR hit or `unsnapped` when no valid live-surface snap exists; it does not invent a semantic surface for an unmatched AR point.
10. Undo uses a non-scheduled Timer explicitly added to `RunLoop.main` in `.common` mode, retaining the existing five-second lifetime and cleanup.
11. Before raw result serialization, any mark with a non-finite position, hit geometry/distance or optional AR delta is filtered out. The count is logged as `Room marks dropped nonfinite`; a bad mark cannot invalidate otherwise valid scan JSON. Swift tests include NaN position/distance and an infinite delta and verify the surviving marks form valid JSON.
12. A new glass door overlapping same-wall windows is shifted to the nearest fitting free span, merging blocked opening spans (including other doors/openings) and choosing the lower offset for equal-distance ties. If no span fits, it produces `MARKS_DROPPED`. Jest covers the shifted door, a neighboring captured door that must also be avoided, metadata alignment and a wall fully blocked by merged windows. Existing DOOR/OPENING conversion still avoids duplication.
13. Successful Remove clears the selected object through the screen's existing `onSelect(null)` callback. Added UI coverage verifies the sheet closes, the next manual object's `meta.manual/method/reseated` remains aligned, the next RoomPlan entry has no manual flag and reopening the first row selects the retained rug.
14. Phone steps now explicitly check the counted three-button bar at 1.6×, prompt/button separation, retry without leaving mark mode, and continued RoomPlan coaching/camera rendering below the transparent overlay. These visual/device measurements remain pending for the owner.

Review verification rebuilt scene-schema then scene-engine before mobile consumers. The checks below use only `/tmp/keyif-m8-19-*` paths; no new prebuild or dependency installation was needed because the existing pod source glob already includes these files.

| Check | Result / evidence |
| --- | --- |
| Standalone Swift placement tests, warnings as errors | PASS; projection/extension, changed-id fallback, finite marks and prior placement/folding cases; `/tmp/keyif-m8-19-review-placement-tests.log` |
| Existing standalone Swift utilities / raw-store helpers | PASS; `/tmp/keyif-m8-19-review-utilities-tests.log`, `/tmp/keyif-m8-19-review-store-tests.log` |
| Full native Swift typecheck, Debug and Release | PASS; all 14 files, Swift 5 mode, warnings as errors; `/tmp/keyif-m8-19-review-full-typecheck.log` |
| Simulator-only Debug pod build | PASS; arm64 iphonesimulator, signing disabled, Swift warnings as errors; `/tmp/keyif-m8-19-review-pod-debug.log` |
| Simulator-only Release pod build | PASS; same settings; `/tmp/keyif-m8-19-review-pod-release.log` |
| Debug/Release symbols after review | PASS; Debug has 274 Probe symbols, Release has 0 and retains marking/metadata symbols; `/tmp/keyif-m8-19-review-symbols.log` |
| Mobile ESLint / typecheck | PASS; `/tmp/keyif-m8-19-review-mobile-lint.log`, `/tmp/keyif-m8-19-review-mobile-typecheck.log` |
| Full mobile Jest | PASS; 65 suites, 977 passed, 1 existing todo, 3 snapshots; `/tmp/keyif-m8-19-review-mobile-jest.log` |
| Expo export: iOS / Android / web | PASS; `/tmp/keyif-m8-19-review-export.log`, outputs `/tmp/keyif-m8-19-export` |
| Whitespace | `git diff --check` PASS |

The initial focused oversized-list test used a non-registry key that was correctly filtered out, so it did not trigger the limit; it now uses repeated valid wall-art entries, and the full suite passes. Review fixes change no API DTO/client output, so the prior isolated 206-test API run and expected-diff API-client check remain applicable; no e2e worker or API was started during this review. No physical-device build/install, Metro/server, migration, dependency addition, .expo symlink, .gitignore or M8-qa-status edit, or commit occurred.

## Final implementation

- `SurfacePlacement.swift` defines the reusable world-space `PlacementRay`, surface/method enums, `SurfaceHit`, `SurfacePlacer` and CapturedRoom implementation. Finite wall rectangles and bounded horizontal planes choose the nearest hit within 8 m. The ceiling is the median wall top; floor uses the largest iOS 17 floor or the lowest wall bottom. Horizontal containment uses floor edges, or live wall segments when no floor exists.
- Metadata-only `RoomFrameTap.metadata(session:viewport:orientation:)` copies camera transform, intrinsics, image resolution, display transform and tracking state within the function. It returns no ARFrame, image buffer, depth map or mesh, and works with probe Off and in Release without starting polling. Non-normal tracking refuses the mark with localized hold-steady feedback.
- Screen coordinates belong to `captureView`, not the entire host. The aspect-fill display transform is inverted, scaled by image resolution, unprojected through intrinsics with the specified ARKit signs and transformed by the camera pose.
- The host uses CapturedRoom first for every saved mark. It also queries ARKit using `ARRaycastQuery` from the same world ray. ARKit is a fallback only when the captured surfaces miss, and only after a live-surface snap within 0.25 m. Both hits produce optional `arDeltaCm`; per-mark DEBUG logs include the saved and AR-snapped surface kinds. Unavailable AR results do not fabricate a delta.
- Production `LiveRoomMailbox.peek/close` supports each tap and atomically freezes the live room at Done, in all configurations. The DEBUG probe shares that snapshot and production wall extraction. Wall matching/fitting remains in `CaptureUtilities.swift`. Re-seating applies the rigid fit to the world point before projecting/clamping to the matched processed wall, avoiding mirrored along coordinates when facing flips. Without a fit, the live point is projected directly onto the matched processed wall; unmatched wall points remain unchanged with `reseated: false` and retain the original `surfaceId`. Floor/ceiling XZ uses the fit when available and Y is replaced with the processed plane; without a fit these marks are flagged false.
- The native in-host bottom panel receives bounded UTF-8 JSON (`markKeys`, at most 64 KB) generated from the JS registry in localized picker order. The eight quick keys appear first; search folds with NFC and the same exported `foldCaptureText` character map, then ranks exact name, prefix and substring. No native taxonomy copy or modal presentation was introduced.
- Add item is available only while scanning. A clear, non-opaque, non-accessibility-element overlay catches one tap and is pinned to the capture viewport. The crosshair is centered there; Mark at centre remains above the overlay and is the primary VoiceOver path. Labels, prompts, refusals and confirmations come from JS in EN/TR. Buttons have 44 pt targets and capped fonts; the control layout can wrap at larger type sizes.
- Marks enforce allowed anchors and the 40-mark limit, announce prompts/results, give a light haptic, count on Add item and offer a five-second Undo. Done/failure clears placement mode; teardown releases marks, overlay, panel, mailbox and timer. The scan remains running while selecting/marking.
- Normalization gives manual marks explicit anchors, `source: MANUAL`, no `rawCategory` and `userCorrected: false`. Ceiling box tops sit at the ceiling, floor bottoms at 0, and wall backs sit against the nearest polygon wall within 0.3 m with its inward orientation. Manual points are clamped into the polygon; failures produce `MARKS_DROPPED`. Marks take priority under both the 150-object and area-sorted 20-opening caps, with aligned metadata. A glass-door mark converts a DOOR/OPENING whose same-wall span contains the hit instead of duplicating it; otherwise it creates a clamped 0.9 × 2.1 m door.
- The seven prescribed quick-key sizes and generic anchor defaults live in `markDefaults.ts`; curtain height is capped by the ceiling. **A curtain whose bottom is 0 is a thin floor obstacle, as accepted by the review.** Rugs/descendants and FLOOR objects at most 3 cm tall are excluded from the shared obstacle predicate, which is used by overlap, clearance and walkway checks.
- Manual review rows show Added by you / Sen ekledin. Only manual objects have locale-aware width/depth/height fields and Remove. Size edits set `userCorrected`, retain ceiling attachment/wall back placement, and reject invalid dimensions. Retype filters by the retained explicit anchor and preserves MANUAL source. Remove splices objects, metadata and edit flags atomically; RoomPlan hide behavior remains.
- The API's authorized change lowercases and requires a well-formed key for any record with `rawCategory` or MANUAL/DETECTOR source. Legacy records keep their previous category behavior. Manual records with absent `rawCategory` are accepted; the orchestrator-approved height minimum is 0.01 m while width/depth stay at 0.05 m.
- Raw-scan summaries count marks and add manual objects/glass doors to their relevant counts. Memory metadata contains `{ manual: true, method, reseated }`. Consent stays v2. The POST contains only normalized objects/openings and existing room fields; marks, method, reseated, surfaceId, arDeltaCm and camera values never enter it.

## Additive raw v2 contract

`marks?: CaptureMark[]` has exactly:

| Key | Value |
| --- | --- |
| `key` | canonical capture key |
| `anchor` | FLOOR / WALL / CEILING |
| `surface` | floor / wall / ceiling |
| `position` | three finite processed-world coordinates `[x,y,z]` |
| `surfaceId?` | original live wall UUID for wall marks |
| `method` | capturedRoom / arRaycast |
| `reseated` | boolean |
| `arDeltaCm?` | finite numeric difference when both methods hit |

No along/up, camera fields, images or depth are serialized. Existing v1/v2 sample fixtures remain unchanged. Marks stay in protected on-device raw scans; review corrections do not rewrite that original scan.

## Automated verification

Shared package builds ran **scene-schema → scene-engine → consumers** before typechecks, Jest, API e2e and exports. No dependencies were added or upgraded.

| Check | Result / log |
| --- | --- |
| scene-schema build, typecheck, Vitest | PASS; 5 files / 94 tests; `/tmp/keyif-m8-19-schema-{build,typecheck,test}.log` |
| scene-engine build, typecheck, Vitest | PASS; 12 files / 157 tests; `/tmp/keyif-m8-19-engine-{build,typecheck,test}.log` |
| Mobile ESLint, zero warnings | PASS; `/tmp/keyif-m8-19-mobile-lint.log` |
| Mobile TypeScript | PASS; `/tmp/keyif-m8-19-mobile-typecheck.log` |
| Full mobile Jest | PASS after review; 65 suites, 977 passed, 1 existing todo, 3 snapshots; `/tmp/keyif-m8-19-review-mobile-jest.log` |
| API TypeScript; lint of changed API/shared files | PASS; `/tmp/keyif-m8-19-api-typecheck.log`, `/tmp/keyif-m8-19-shared-api-lint.log` |
| API e2e, including orchestrator-approved 1 cm rug | PASS; 23 files / 206 tests; `/tmp/keyif-m8-19-api-e2e.log` |
| Orchestrator-approved height change: API lint/typecheck | PASS; `/tmp/keyif-m8-19-rug-api-lint.log`, `/tmp/keyif-m8-19-api-typecheck.log` |
| API-client check / expected-diff audit | API export/generation PASS, check exit 1 only for the authorized uncommitted OpenAPI height diff; `/tmp/keyif-m8-19-api-client-check.log`, `/tmp/keyif-m8-19-api-client-generated-check.json` |
| API-client repeat generation | PASS, byte-identical JSON and TypeScript; `/tmp/keyif-m8-19-api-client-repeat-generation.log` |
| API-client build, typecheck, tests | PASS; 1 file / 13 tests; `/tmp/keyif-m8-19-api-client-{build,typecheck,test}.log` |
| Mobile mark/flow Jest after height approval | PASS; 3 suites / 125 tests; `/tmp/keyif-m8-19-rug-mobile-jest.log` |
| Standalone Swift placement tests | PASS; `/tmp/keyif-m8-19-placement-tests`; ray/plane/finite rectangle, nearest/range/parallel/outside, anchor compatibility, reversed wall facing, rigid fit, unmatched wall and NFC Turkish folding parity generated from JS |
| Existing Swift utilities | PASS; `/tmp/keyif-m8-19-utilities-tests.log` |
| Swift raw-store helpers including mark summary | PASS; `/tmp/keyif-m8-19-store-tests.log` |
| Full Swift typecheck, Debug and Release | PASS; 14 files, Swift 5 mode, warnings as errors; `/tmp/keyif-m8-19-full-typecheck.log`, `/tmp/keyif-m8-19-review-full-typecheck-{debug,release}.log` |
| iOS prebuild / CocoaPods | PASS after permitted network retry; `/tmp/keyif-m8-19-prebuild-retry.log` |
| Simulator Debug pod build | PASS after review, arm64 iphonesimulator, signing disabled, Swift warnings as errors; `/tmp/keyif-m8-19-review-pod-debug.log` |
| Simulator Release pod build | PASS after review, same simulator-only settings; `/tmp/keyif-m8-19-review-pod-release.log` |
| Debug/Release symbol inspection | PASS; 274 Probe symbols in Debug, 0 in Release; placement/marking/metadata symbols remain in Release; `/tmp/keyif-m8-19-symbols.log` |
| Expo export, all three platforms | PASS after review; `/tmp/keyif-m8-19-review-export.log`, artifacts `/tmp/keyif-m8-19-export` |
| Expo Doctor | 20/21 after network retry; one existing patch-version check fails for 7 pinned packages; `/tmp/keyif-m8-19-doctor-retry.log`; no upgrade performed |
| React graph | React / ReactDOM 19.2.3; `/tmp/keyif-m8-19-react.log` |
| Diff whitespace | `git diff --check` PASS |

After the final additional localized support-surface label, the native-options Jest suite, mobile lint/typecheck and all-platform export were checked again (`/tmp/keyif-m8-19-final-native-options-jest.log`).

New mobile coverage includes anchor placement/defaults, clamp/failure warnings, both caps and metadata alignment, glass-door conversion, bounded registry options and folded search terms, manual classifier/key/anchor behavior, review badge/sizes/remove/retype, v2 mark whitelist and the final POST privacy boundary. Engine tests cover rugs/descendants and the 3 cm FLOOR exclusion. API e2e covers MANUAL/DETECTOR key normalization and malformed-key rejection without rawCategory, plus the orchestrator-approved 1 cm manual rug roundtrip and unchanged width/depth limits.

Native build retries were required for Xcode's module-session initialization and CocoaPods metadata access under the sandbox. Imported upstream Clang diagnostics were suppressed with `-Xcc -w`; Swift diagnostics stayed warnings-as-errors. Native builds report existing upstream script-phase / empty-object library warnings. Final full-source typecheck commands are recorded in `/tmp/keyif-m8-19-review-full-typecheck-{debug,release}.command`; the harness is `/tmp/keyif-m8-19-typecheck.py`.

The isolated API harness `/tmp/keyif-m8-19-api-e2e.cjs` reads the existing local environment privately, rewrites and guards the database URL to **keyif_mobile_e2e**, sets **redis://localhost:6379/5**, verifies the existing schema/seed, and runs Vitest with `/tmp/keyif-m8-19-vitest.e2e.config.mts`. It performs no reset, seed or migration. The temporary worker uses `/tmp/keyif-m8-19-worker.log` and is terminated in `finally`; its stopped state and absence of the harness/worker process were verified. The original dev DB was never used. Initial harness attempts failed on sandbox access, then a corrected preflight table name and duplicate Vitest config arguments; the final full run passed.

No persistent Metro or application server was started. Expo export uses its installed CLI's exporting/mock-server path; its “Starting Metro Bundler” message describes file bundling. No physical-device build/install, Prisma migration, npm/CocoaPods dependency addition, .expo symlink, .gitignore edit, M8-qa-status edit or commit occurred. All task-specific temporary paths use `/tmp/keyif-m8-19-*`.

## Reproduce the Swift and simulator checks

```sh
xcrun swiftc -swift-version 5 -warnings-as-errors \
  -module-cache-path /tmp/keyif-m8-19-helper-cache \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/SurfacePlacement.swift \
  apps/mobile/modules/capabilities/tests/SurfacePlacementTests.swift \
  -o /tmp/keyif-m8-19-placement-tests
/tmp/keyif-m8-19-placement-tests
python3 /tmp/keyif-m8-19-typecheck.py
```

The placement harness reads `/tmp/keyif-m8-19-fold.json`, generated by requiring the built scene-schema `foldCaptureText` on `İIıŞşĞğÇçÖöÜüâÂîÎûÛ`, `KÖŞE koltuk`, `AVİZE`, `petek`, decomposed `I\u0307STANBUL`, `GÜNEŞ` and `şömine`. Utilities/store harnesses compile with CaptureUtilities, adding RoomScanStore for the store tests. No SDK/app launch is needed for these host tests.

```sh
TMPDIR=/tmp/keyif-m8-19-tmp CFFIXED_USER_HOME=/tmp/keyif-m8-19-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m8-19-native-build OBJROOT=/tmp/keyif-m8-19-native-objects \
  CACHE_ROOT=/tmp/keyif-m8-19-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m8-19-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m8-19-clang-cache SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m8-19-swift-cache \
  CLANG_MODULES_BUILD_SESSION_FILE=/tmp/keyif-m8-19-clang-cache/Session.modulevalidation \
  SDK_STAT_CACHE_ENABLE=NO SDK_STAT_CACHE_DIR=/tmp/keyif-m8-19-sdk-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO SWIFT_TREAT_WARNINGS_AS_ERRORS=YES \
  'OTHER_SWIFT_FLAGS=$(inherited) -Xcc -w' build
```

Repeat sequentially with Release. Prebuild uses the existing Expo/pod dependencies and the M8-19 Expo/CocoaPods cache variables shown in its log. No physical-device destination is used.

## Owner phone QA — pending

Wait until the M7 phone tests are finished: this development client has the same `com.keyif.app` bundle ID and replaces the M7 client. Only the owner builds/installs the LiDAR iPhone client and starts any device-development infrastructure. Simulator checks cannot establish tracking, ray alignment, AR estimated-plane availability, RoomPlan coaching visibility or live-to-processed drift.

1. Build/install a Debug client as the owner. Sign in to a capture-enabled account and complete the current CAPTURE v2 consent if needed. Test English and Turkish. First use Probe Off and confirm marking works without probe polling. Check Add item is absent/disabled outside scanning and its count starts at zero on a new scan. At 1.6× Dynamic Type, check **Cancel | Ekle (12) | Bitti** (or the equivalent localized counted labels) fully displays without truncation, and Mark at centre/Undo stays above the entire multiline prompt.
2. Scan one room. Add a chandelier, two spots, a curtain, a rug, a radiator and one glass door using Add item → quick type → viewport tap. Also mark a curtain at the ceiling within 0.3 m of a wall: its top must stay at the ceiling while its back and rotation follow that wall. Search `KÖŞE`, `kose`, `PETEK` and decomposed Turkish text; verify translated results and matching anchors. Note confirmations, announced surface, haptic, count, continued scan/coaching and clear overlay rendering. Verify **RoomPlan’s coaching overlay and the camera feed still show underneath the mark overlay**, including while aiming the crosshair and tapping.
3. Choose rug and tap a wall: hear/read the floor-only refusal, with no count increase. Aim away from any captured surface, and try again to exercise the miss. Move too quickly/while tracking initializes to exercise hold steady. After hold-steady, miss or wrong-surface feedback, the selected type, overlay and Mark at centre button must remain active. Retry with a valid aim without reopening Add item, and confirm only the successful attempt increments the count. Use normal tracking again afterward. Verify the 40-mark limit in a separate scan.
4. Turn VoiceOver on. Select a type, aim the crosshair at the item and activate **Mark at centre / Ortadakini işaretle**. Confirm entering mode announces the prompt; focus reaches the centre button, the transparent overlay does not become a focus target, and no direct-interaction gesture is needed. Check larger text, the picker/search labels, multi-line list rows and reachable controls.
5. Undo one successful mark within five seconds. Verify its count decreases; wait more than five seconds after another mark and check Undo disappears. Cancel the picker/mode or scan, start a fresh scan, and verify no stale marks/panel/timer remain. Background a scan and verify interruption cleanup.
6. Finish → RoomPlan processing/preview → Use scan. Check manual boxes on the review floor plan and editor: ceiling tops touch the ceiling, rug bottom is 0, radiator/curtain back is against the proper wall, and rotated rooms still face inward. Manual rows show **Added by you / Sen ekledin**, size fields accept locale decimal notation, size/retype keeps MANUAL source and anchor, and Remove deletes the intended row without shifting another item's metadata. Retype offers only anchor-compatible keys. RoomPlan rows retain hide behavior and lack manual-only size/Remove fields. A bottom-0 curtain may affect floor clearance; a 1 cm rug must not.
7. Mark a glass door inside an already captured DOOR/OPENING span. In review there must be one converted DOOR, not a duplicate, and the M8-04 opening editor must edit it. In a separate scan mark a missing door span and verify its width/height/offset clamps fit the wall. Tap a new glass door over a window: it must move to the nearest free same-wall span, or produce a marked-item warning if none fits. Save the room with its 1 cm rug; inspect saved objects/openings with no placement/camera metadata.
8. Repeat with **Probe: default** enabled, then share the raw scan locally from review/Settings. Read per-mark **method**, **surface**, **arSurface**, optional **arDeltaCm**, **reseated**, matched-wall count, **byIdentifier** count and **wallLookup** selection from the DEBUG `Room mark` log. Compare the same scan's `probe.configurations[*].planeDetection` and its drift/fit metrics. Missing arDeltaCm means ARKit had no comparison hit; capturedRoom remains the default. Record any arRaycast fallback and whether it stayed within the live-surface snap. Do not infer successful AR plane detection from a simulator build.
9. Test the screen-to-image transform on a known door: tap its **four corners**, record successful hit points from the numeric log/raw marks and compare the re-seated points to the processed door/wall corner coordinates (translation/rotation/dimensions). Record horizontal/vertical error in cm, refusals at borders, portrait/landscape orientation, and any systematic crop offset. Repeat with taps near viewport edges. This is the pending aspect-fill/device check; no image/pixel/depth capture is needed or permitted.
10. In the same scans compare final mark positions with live taps after RoomPlan processing. Record whether walls matched by identifier or nearest/yaw and whether the rigid fit was available. Check an unmatched/false mark's position manually in review rather than treating `reseated: false` as success. Finally, have the owner test a Release client: marking must still work, while probe controls/logs/serialization are absent. No new frame-retention warnings or timers after Done/Cancel/background should appear.

Record device model/iOS, language/orientation, probe setup, mark counts and measured corner/drift errors. Numeric geometry and local raw JSON suffice; no home camera images, depth maps or mesh should be collected.
