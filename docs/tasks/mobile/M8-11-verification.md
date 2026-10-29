# M8-11 verification — wall-attached raised platform

Date: 2026-10-17. Branch `feature/mobile-m8`, worktree `keyif-mobile-m8`. Implemented without a commit. Owner phone checks remain pending.

## Scope and behavior

- V1 supports one wall-attached positive raised rectangle. No second RoomPlan floor conversion, sunken area, free-standing platform, `floorCandidates`, schema migration or dependency addition.
- `capture/levels.ts` shares one pure derivation between live review and save. It selects the largest visible low stairs/step footprint, using the bulkhead's extracted quarter-turn helper: within 5° of a room axis, swapping width/depth on odd quarter-turns. A footprint already meeting an axis-aligned wall (within 1 mm of the rounded wall) and at least 0.5 m deep into the room defaults ON. Its source object is converted only when the enabled platform is valid. Small edge steps remain captured objects.
- Narrow steps, unsupported rotation and free-standing footprints use an OFF manual form on the longest axis-aligned wall: from corner 0, length min(2 m, wall length), depth 1 m, height from the original low-step maximum-height hint. Outside footprints are not clipped; they show an outside reason or start the OFF manual form with that reason when they cannot be represented against a wall. No axis-aligned wall means no editable platform form.
- The TR/EN **Seviye farkı / Level change** card has a wall picker, From corner, Length, Depth into room and Height fields in cm; steppers use 5 cm except height's 1 cm. The selected wall highlights on the plan. Enabled platforms draw a tinted rectangle and `+40 cm`-style label live; saved scan summaries draw the server area too. New canvas props default to empty for existing callers.
- The wall/along conversion handles all four wall directions. It validates against the mm-rounded polygon, rounds the minimum corner up and the far edges down to whole cm, and rejects concave crossings, invalid sizes, elevation outside 2–100 cm and headroom below 1.8 m. Invalid enabled platforms block save and show their reason. Ceiling edits re-run headroom validation.
- A valid platform takes priority over a bulkhead: M8-10 validates the dropped ceiling against it; a conflict keeps the bulkhead as an object with `headroom`. Columns/walls compare their bottom with the local raised floor for the 0.10 m rule. Captured object y values are never shifted.
- Memory-only `level` state resets on normalization/discard, remaps its source index after object removal, clears/disables on source deletion or retyping away from step/stairs, and disables on hiding the source. Opening splits leave object indices aligned. Platform controls lock while saving and after `roomId` exists.
- Only valid enabled areas add `raisedAreas: [{ id: 'r-0', x, z, width, depth, elevation }]` to the payload; otherwise the key is absent. Only its converted source is filtered from POST objects and persisted summary metadata. Remaining objects, colour stripping, consent and raw scan privacy rules retain their existing behavior. Review metadata and DEBUG evidence are never sent.
- `CaptureRoomDto` accepts the existing optional raised-area OpenAPI shape through `@Allow()`. `createCapture` uses `captureIds` to replace ids, then the existing origin shift, schema/geometry validators and room/consent transaction. Geometry API errors return the user to review with a localized message. API client artifacts were regenerated.
- DEBUG probe output records numeric-only `floors: [{ y, area }]`, using mean world-space y and horizontal polygon area, for real-scan evidence for M8-11b. Normalization still selects the largest floor and retains `MULTIPLE_FLOORS`.

## Headroom requirement correction

The spec's requested **1.0 m elevation under a 2.7 m ceiling passes** assertion contradicts both its 1.8 m minimum and its **0.8 m under 2.5 m fails** assertion: both leave 1.7 m. The existing 1.8 m rule was preserved. API tests prove both 1.7 m cases reject atomically, and 1.0 m under 2.8 m passes. The requested 2.7 m success is therefore not verified or implemented.

The new exact-limit test exposed decimal subtraction producing `1.7999999999999998` for `2.8 - 1.0`. `validateRaisedAreas` now uses a 1e-9 m comparison tolerance, with engine/API regression coverage. This fixes floating-point boundary rejection without lowering the stated minimum. The first e2e run failed this new boundary assertion (243 passed / 1 failed); the final guarded reruns pass.

## Checks and evidence

All temporary paths are `/tmp/keyif-m8-11-*`. Module-dependent checks below were rerun after the dependency restoration and Prisma generation described below; final mobile checks/export also include the final manual-height/outside-reason regressions.

| Check | Result | Log / artifact |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | PASS with install scripts enabled and existing vetted `allowBuilds`; no locked-version changes | `/tmp/keyif-m8-11-install-retry.log` |
| `pnpm --filter @keyif/api prisma:generate` | PASS; Prisma Client 7.10.0 regenerated | `/tmp/keyif-m8-11-prisma-generate.log` |
| Lockfile hash and git diff | PASS; unchanged from before restore and from HEAD | `/tmp/keyif-m8-11-lock-before.sha256`, `/tmp/keyif-m8-11-lock-after.sha256`, `/tmp/keyif-m8-11-integrity.json` |
| `pnpm build` | PASS across workspace packages, API, worker and web; existing web chunk-size warning | `/tmp/keyif-m8-11-build.log` |
| Mobile eslint `--max-warnings 0` | PASS | `/tmp/keyif-m8-11-mobile-eslint.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m8-11-mobile-typecheck.log` |
| Full mobile Jest | PASS: 68 suites, 1,040 passed tests, 3 snapshots; 1 existing golden-scan TODO | `/tmp/keyif-m8-11-mobile-jest.log` |
| `expo export --platform all` | PASS: iOS, Android, web | `/tmp/keyif-m8-11-export.log`, `/tmp/keyif-m8-11-export` |
| API eslint `--max-warnings 0` | PASS | `/tmp/keyif-m8-11-api-eslint.log` |
| API typecheck | PASS | `/tmp/keyif-m8-11-api-typecheck.log` |
| Scene-engine full tests | PASS: 19 files, 301 tests; typecheck also passes in root typecheck | `/tmp/keyif-m8-11-engine-test.log`, `/tmp/keyif-m8-11-root-typecheck.log` |
| Guarded isolated API e2e | PASS: 26 files, 244 tests; no pending migrations; temporary worker stopped (PID 43274) | `/tmp/keyif-m8-11-e2e.cjs`, `/tmp/keyif-m8-11-api-e2e.log`, `/tmp/keyif-m8-11-worker.log` |
| `pnpm --filter @keyif/api-client check` | OpenAPI build/export and generation PASS; final git-diff assertion exits 1 for intended uncommitted generated changes. Both generated files retain their pre-check hashes | `/tmp/keyif-m8-11-api-client-check.log`, `/tmp/keyif-m8-11-client-before.json`, `/tmp/keyif-m8-11-integrity.json` |
| Root `pnpm lint`, `pnpm typecheck`, `pnpm test` | PASS, including other workspaces' unit tests | `/tmp/keyif-m8-11-root-lint.log`, `/tmp/keyif-m8-11-root-typecheck.log`, `/tmp/keyif-m8-11-root-test.log` |
| Expo Doctor | 20/21; eight existing SDK patch mismatches, no dependency upgrades. Network-enabled retry completes schema/Directory checks | `/tmp/keyif-m8-11-expo-doctor.log`, `/tmp/keyif-m8-11-expo-doctor-retry.log` |
| Mobile React graph | PASS: mobile graph resolves React / React DOM 19.2.3 | `/tmp/keyif-m8-11-mobile-react-graph.log` |
| DEBUG Swift probe syntax parse | PASS (`xcrun swiftc -frontend -parse -D DEBUG`); this is not a native typecheck/device build | `/tmp/keyif-m8-11-probe-parse.log` |
| `git diff --check` and scope integrity | PASS | `/tmp/keyif-m8-11-final-integrity.log` |

Lockfile SHA-256: `981c3ef4be8c36b5a1f7e46aa71a34a0f17f76e1c3cc3950a93135b59775918b`.

API client generation hashes, unchanged by `check`:

- `openapi.json`: `300b959d9a602901e5398946a18bdcd0a9f7fa4fbab210ba32190c20b97a54b5`.
- `src/schema.d.ts`: `d4aefabc1165911aa885b4dcad2ecd18c636f02bd9ba526180a1cef8ff9fe833`.

Dependency recovery: an attempted frozen offline install failed on an uncached `long@5.3.2` tarball and removed the previous root modules. Evidence is in `/tmp/keyif-m8-11-install.log`. Following the owner's correction, restoration used the exact frozen install with scripts enabled, followed by lockfile verification and Prisma generation. No further offline install was run; no dependency manifest, workspace configuration, allowBuilds list or lockfile was edited.

Expo Doctor's existing patch mismatches are `@expo/metro-runtime`, `expo`, `expo-constants`, `expo-dev-client`, `expo-linking`, `expo-router`, `expo-splash-screen` and `jest-expo`. These remain unresolved under the no-dependency-change scope.

## Isolation and coverage

The complete wrapper was shown before its first execution. Its SHA-256 remained `09224c893edc836af83269eb1b5ee56d9b08c058d2dc13dacf9c148cf282361e`. It pins DB `keyif_mobile_e2e`, Redis `redis://localhost:6379/5`, bucket `keyif-m8-11-e2e`, the bucket-matching public URL and worker temp directory `/tmp/keyif-m8-11-worker-tmp`. Configuration checks and live `SELECT current_database()` run before migrations and each write-capable child. No seed runs. The final run again reports no pending migrations and awaits worker exit in `finally` before logging shutdown. Initial sandbox localhost access was denied at the read-only guard; permitted runs used the same wrapper. The initial boundary failure is retained in `/tmp/keyif-m8-11-initial-api-e2e.log`.

Mobile coverage includes every wall direction, approximately 90° footprint swap/snap and >5° rejection, largest-footprint selection, narrow/manual OFF defaults and hint height, free-standing/hidden/tall/below-floor exclusion, no diagonal-wall form, outside/invalid dimension/elevation/headroom cases, mm/cm rounding in an L room, no notch clipping, raised-floor column acceptance, bulkhead conflict, source deletion/retype/remap, opening split index stability, normalization reset, save locking, payload ON/OFF and unchanged keys, converted stairs filtering with edge steps retained, summary metadata alignment, TR/EN live edits/ceiling validation, canvas tint/height label/default-empty props and scan-summary propagation. DEBUG floor evidence stays outside normalization and payloads.

API coverage includes common origin shifting while preserving object y, GET persistence, server id different from `r-0`, exact 1.8 m headroom, both 1.7 m rejection cases, outside/too-high/null areas, and zero room/consent writes on rejection. Existing captures without raised areas are covered by the full suite.

No dev database `keyif_mobile` or shared-bucket operation, seed, shared e2e harness/CI change, Metro/application server startup, browser e2e, `.expo` symlink, `.gitignore` edit, QA-status edit or commit was performed. Expo export used its bundler to produce files; API e2e used existing ephemeral test app listeners and its temporary isolated worker.

## Release note

**Deploy the API first**, including the regenerated contract and exact-headroom tolerance, then release the mobile build. An older API rejects the new `raisedAreas` capture field with 400 because it forbids non-whitelisted fields. Rooms without an enabled valid platform omit this field and retain their existing payload keys. No database migration or consent-text change is required. Nothing was deployed during verification.

## Owner phone steps — pending

1. Deploy the updated API, then use the updated phone build to scan a room with a wall-attached raised platform/podium or a low step. Check **Seviye farkı / Level change** in review. A large qualifying stairs footprint should start ON; a lone narrow step/manual form should start OFF with the measured hint height.
2. Check the selected wall's highlight. Choose another numbered axis-aligned wall and verify the highlight and platform move together. Check From corner against the selected wall's start corner in all four wall directions. There should be no raw x/z fields.
3. Edit From corner, Length, Depth into room and Height. Check 5 cm steppers and the 1 cm height stepper, keyboard editing, readable TR/EN labels, touch targets and VoiceOver. With the switch ON, verify tinted fill and the live positive height label.
4. Enter an outside rectangle or one crossing an L-room notch; verify the outside explanation and blocked Save. Try height below 2 cm/above 100 cm, blank/zero dimensions, and insufficient headroom. Correct the fields and verify Save becomes available. Lower/raise the room ceiling and check the headroom result updates immediately.
5. For a room with a bulkhead above the platform, enable the platform and check that the raised area wins: the conflicting bulkhead remains an object with the headroom reason. Switch the platform OFF and check whether the bulkhead becomes an eligible dropped ceiling again. Confirm a full-height column standing on the platform is accepted after type confirmation.
6. Switch the platform OFF/ON: its large source should alternate between an object box and the raised fill; small edge steps should stay objects. Hide/retype the source or remove an earlier manual mark and verify source alignment. Split an opening and verify the same platform source remains selected.
7. Save and open the editor. Verify one raised floor, the edited dimensions/elevation, items retaining their scanned heights, no duplicate large stairs box, and retained edge steps. Toggle OFF before a separate save and verify the source remains a captured object. If design creation fails after room creation, retry and confirm the platform controls remain locked with no second room POST.
8. Open the saved scan summary from My Rooms: verify its raised area and positive height label match the editor. Repeat key review/summary checks in TR and EN. In a DEBUG scan, retain the numeric floor probe evidence for M8-11b; a second floor should still only produce the existing multiple-floors warning.

Not verified here: real LiDAR recognition/accuracy or real floor probe values, a compiled native iOS DEBUG build, phone rendering/accessibility/touch behavior, editor appearance/placement/walkway behavior on a device, or production deployment order. Known v1 limitation: normalize-time classification treats bottom ≤0.15 m as floor-standing; objects on a platform may therefore be misclassified and need review correction. Second RoomPlan floors, sunken areas and free-standing platforms remain M8-11b. The golden-scan TODO, Expo patch alignment, API-client uncommitted diff qualification and contradictory 2.7 m success request remain as described above.

## Review fixes

Applied all nine items from `M8-11-review-fixes.md` to the uncommitted M8-11 work on 2026-10-17. This section supersedes the original flush-wall requirement, source conversion/hiding behavior, height derivation, late-candidate default and native-verification limitations above. The owner's existing correction in the main spec now explicitly requires 1.0 m under 2.8 m to pass; the earlier contradictory 2.7 m success request is historical, not an outstanding requirement.

1. **Wall attachment tolerates real scans.** The largest eligible footprint considers axis-aligned walls whose near-edge distance is −0.10…+0.15 m and whose segment overlaps its along-range. It picks the nearest wall line, snaps the near edge to it, uses the far-edge distance as depth, and clamps along/length to the wall segment before inward cm rounding. Tests cover a 3 cm gap, 1 cm penetration, partial-end clamping, nearest-wall selection, tolerance rejection and a footprint entirely past the wall segment falling back to the OFF manual form. The existing polygon validator still rejects concavity crossings.
2. **Source conversion follows coverage.** A stairs/step source is removed from POST objects and summary metadata only while its centre lies inside the enabled valid platform. Moving the platform to another wall or shortening it away from the source keeps the source object. Pure and payload tests cover this.
3. **Shared headroom rule.** Scene-engine exports `MIN_HEADROOM = 1.8` and `HEADROOM_EPSILON = 1e-9` from `headroom.ts` through its public index. Raised-area validation, all three ceiling/drop-overlap/frame headroom checks and mobile's bulkhead precheck use these constants. Tests pass at 2.8 m ceiling / 1.0 m drop, 2.6 m ceiling / 0.20 m drop / 0.60 m platform, and the exact ceiling-frame limit; cases 1 mm short of the minimum still fail.
4. **Hiding retains the platform.** Neither visibility action switches the platform OFF. Its hidden source is still converted when covered, so it does not reappear in POST. Tests exercise both `setObjectVisible` and `applyObjectCorrection`. Retyping away from stairs/step still clears the source and disables its derived platform; source deletion behavior is unchanged.
5. **Elevation uses the top face.** Candidate elevation is rounded from `position.y + height` and bounded to 2–100 cm; manual fallback uses the maximum eligible top elevation. Tests include a positive bottom offset, a negative bottom with a top above the existing hint threshold, and the 100 cm upper bound. Eligibility still follows the low-stairs/below-floor hint thresholds.
6. **Late proposals require opt-in.** A candidate first appearing after normalization starts OFF, including after retyping an object to stairs. Editing a field preserves OFF until the user enables it. Normalize-time large-footprint proposals retain their ON default.
7. **Font scaling.** Both missing card reason/fallback texts now use `MAX_FONT_SCALE`.
8. **Additional regressions.** The review-screen HTTP 400 test proves `RAISED_AREA_INVALID` shows the localized geometry toast, retains input and stays on review without creating a design. The isolated API test uses an L polygon with a wall at 10.001 m after mm rounding, accepts the inward cm-rounded platform with a common origin shift and GET persistence, then rejects a rectangle crossing the notch without another room/consent write.
9. **Full native verification completed.** All 16 Swift files typecheck in Debug and Release with Swift warnings as errors. Both arm64 simulator pod builds pass with signing disabled and Swift warnings as errors. The archive audit finds 260 defined Probe symbols in Debug and **zero in Release** (also zero undefined Probe references), while retaining the production colour sampler in both. No native source fix was necessary beyond the existing M8-11 probe addition.

### Rerun results

| Check | Result | Evidence |
| --- | --- | --- |
| Shared scene-engine build / full tests | PASS; 19 files, 302 tests | `/tmp/keyif-m8-11-review-engine-build.log`, `/tmp/keyif-m8-11-review-engine-test.log` |
| Mobile eslint / typecheck | PASS, zero eslint warnings | `/tmp/keyif-m8-11-review-mobile-eslint.log`, `/tmp/keyif-m8-11-review-mobile-typecheck.log` |
| Full mobile Jest | PASS; 68 suites, 1,051 tests, 3 snapshots; 1 existing golden-scan TODO. ScanSummary emitted two non-failing act/timer warnings | `/tmp/keyif-m8-11-review-mobile-jest.log` |
| Expo export, all platforms | PASS; iOS, Android, web | `/tmp/keyif-m8-11-review-export.log`, `/tmp/keyif-m8-11-review-export` |
| API eslint / typecheck | PASS, zero eslint warnings | `/tmp/keyif-m8-11-review-api-eslint.log`, `/tmp/keyif-m8-11-review-api-typecheck.log` |
| Whole guarded isolated API e2e | PASS; 26 files, 245 tests; no pending migrations; temporary worker stopped (PID 50271) | `/tmp/keyif-m8-11-review-api-e2e.log`, `/tmp/keyif-m8-11-worker.log` |
| `api-client check` | OpenAPI export/API build and generation PASS; final git-diff assertion exits 1 for intended uncommitted generated files. Both files retain their pre-check hashes | `/tmp/keyif-m8-11-review-api-client-check.log`, `/tmp/keyif-m8-11-review-client-before.json`, `/tmp/keyif-m8-11-review-integrity.json` |
| Full Swift typecheck, Debug / Release | PASS; all 16 files, warnings as errors | `/tmp/keyif-m8-11-review-full-typecheck-debug.log`, `/tmp/keyif-m8-11-review-full-typecheck-release.log`, corresponding `.command` files, `/tmp/keyif-m8-11-review-typecheck-summary.log` |
| Simulator pod builds, Debug / Release | PASS; arm64 iphonesimulator, signing off, Swift warnings as errors | `/tmp/keyif-m8-11-review-pod-Debug.log`, `/tmp/keyif-m8-11-review-pod-Release.log`, `/tmp/keyif-m8-11-review-native-build-summary.log` |
| Release archive symbol audit | PASS; no defined Probe symbols or undefined Probe references in Release; production sampler present in both configurations | `/tmp/keyif-m8-11-review-symbols.log`, `/tmp/keyif-m8-11-review-symbol-summary.log` |
| Root build / lint / typecheck / unit tests | PASS | `/tmp/keyif-m8-11-review-build.log`, `/tmp/keyif-m8-11-review-root-lint.log`, `/tmp/keyif-m8-11-review-root-typecheck.log`, `/tmp/keyif-m8-11-review-root-test.log` |
| Wrapper / lockfile / scope / whitespace integrity | PASS; complete wrapper and lockfile unchanged | `/tmp/keyif-m8-11-review-wrapper-before.sha256`, `/tmp/keyif-m8-11-review-wrapper-after.sha256`, `/tmp/keyif-m8-11-review-integrity.json`, `/tmp/keyif-m8-11-review-final-integrity.log` |

Native commands copy the M8-08 pattern into `/tmp/keyif-m8-11-review-build.sh`, `/tmp/keyif-m8-11-review-typecheck.py` and `/tmp/keyif-m8-11-review-symbols.py`. Build products and caches use `/tmp/keyif-m8-11-*`, including `/tmp/keyif-m8-11-native-build/{Debug,Release}-iphonesimulator/KeyifCapabilities/libKeyifCapabilities.a`. The existing generated CocoaPods project was used without a pod/dependency install or refresh. The first sandbox build was blocked from creating a module-session file; the permitted retry completed both configurations. Imported Clang diagnostics use the M8-08 `-Xcc -w` setting; Swift warnings remain errors. Existing upstream pod script-phase warnings remain.

The entire API wrapper, including every guard and cleanup step, is byte-for-byte unchanged at SHA-256 `09224c893edc836af83269eb1b5ee56d9b08c058d2dc13dacf9c148cf282361e`. It was shown again by link/hash before reuse. The final run rechecked `keyif_mobile_e2e`, Redis db 5, bucket `keyif-m8-11-e2e`, its matching public URL and worker temp path before write-capable children; its `finally` awaited and logged worker shutdown. No dev DB/shared-bucket access, seed, shared e2e harness/CI edit, Metro/application server, browser e2e, `.expo` symlink, `.gitignore` or QA-status edit, dependency/lockfile edit, `pnpm install` or commit occurred during this review-fix work. The owner's pre-existing main-spec correction was left intact.

### Merge and release notes

**This review changes shared team code:** merge `packages/scene-engine/src/headroom.ts`, its public index export, both floor/ceiling validators and their boundary tests together. Mobile's bulkhead precheck also imports the shared constants. The same 1.8 m requirement and 1e-9 m tolerance now apply to raised floors, positioned dropped ceilings, overlapping platforms and whole-room ceiling frames across API/mobile/web consumers. Rebuild scene-engine before its consumers. No schema, migration or API-contract field changes were added by these review fixes.

**Deploy the API first** still applies to the overall M8-11 release. Nothing was deployed. The API-client uncommitted-diff assertion and original Expo Doctor patch-version qualification remain; dependencies were not changed or reinstalled.

### Additional owner phone checks — pending

- Scan a platform with a small gap from the wall or a slightly wall-penetrating footprint. Check that it proposes the nearest eligible wall, snaps the near edge, keeps the far edge and clamps its along-range. A footprint wholly beyond a wall segment should use the OFF manual default.
- Move the enabled platform to another wall: uncovered stairs should return as an object. Move it back over the source centre: that source should convert again. Hide the source using both visibility controls: the platform should stay ON, with no duplicate source on save. Retype away from stairs/step and verify the source association clears.
- Retype an initially non-step object to stairs. Its newly appearing card must start OFF; changing dimensions must not enable it. Check top-face elevation when the captured bottom is above the base floor, larger text for both fallback reasons, and the exact 1.8 m headroom boundary with a platform/bulkhead combination.
- Repeat saving and viewing the editor/summary from the original steps. Run a real DEBUG scan to inspect numeric floor evidence; repeat in Release to confirm probe controls are absent.

Real LiDAR values/accuracy, physical-phone rendering/accessibility/touch behavior, editor appearance/placement/walkway behavior on a device and production deployment remain unverified. The original native-build/typecheck limitation is now resolved by the checks above. The normalize-time classification limitation for objects above a platform and the M8-11b scope exclusions remain unchanged.
