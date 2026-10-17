# M8-10 verification — scanned building parts

Date: 2026-10-17. Branch: `feature/mobile-m8`, worktree `keyif-mobile-m8`. Implemented; automated checks below completed. Owner phone checks remain pending. No commit.

## Implemented scope

- `capture/structures.ts` derives solid rectangular columns/walls from visible, confirmed/retyped objects or MANUAL marks. Unconfirmed columns/walls stay objects; low-confidence S3 columns default OFF until confirmation, retype, or an explicit structure switch ON. Manual column/wall marks count as full height regardless of entered height. Other sources require bottom ≤ 0.10 m and top ≥ ceiling − 0.10 m. Half walls remain objects.
- The largest enabled, qualifying bulkhead becomes the single dropped ceiling; the remainder stay objects. Angles are checked modulo 90° within 5°, with width/depth swapped on odd quarter-turns. The ceiling area stores its minimum corner and drop `ceilingHeight − position.y`; headroom must be ≥ 1.8 m.
- Small boundary errors can be nudged inward by up to 3 cm plus a 2 mm inset. Larger errors, concave crossings, unsupported dimensions, blocked openings/door swings, headroom/drop problems, and the 20-structure cap fall back to objects with a reason in the card. Structures are considered confirmed/manual first, then by footprint area; each addition is validated against the accepted set.
- Memoized live derivation follows ceiling edits, opening edits/splits, object corrections, visibility, and structure switches. Save re-derives from its captured state. Index-aligned `structureOptOut` remaps on manual deletion. All switches lock during save and after `roomId` exists, including a failed-design retry.
- The review plan fills converted structures dark and outlines the ceiling area dashed. Optional canvas props default to empty for existing configurator callers. The saved scan summary also draws them. Review and summary count building parts separately from objects.
- Only the POST body removes converted objects; review input/meta remain aligned. Persisted summary object metadata filters the same original indices. Empty `structures`/`ceilingAreas` keys are omitted. Raw identifiers, classification, opt-outs and other metadata are not added to the payload. Colour stripping still applies to remaining objects.
- `CaptureRoomDto` accepts the existing structure/ceiling-area OpenAPI shapes via `@Allow()`. `createCapture` replaces client ids with UUIDs, then uses the existing schema/geometry validation, common origin shift and room/consent transaction. The API client was regenerated. No schema migration or consent-text change.
- **RoomPlan interior wall segments are excluded (M8-10b).** Hints still describe the original scan; the card shows conversion results. M8-12/M8-13 and the web editor are unchanged.

## Checks and evidence

Every path below is under `/tmp/keyif-m8-10-*`.

| Check | Result | Log / artifact |
| --- | --- | --- |
| `pnpm --filter './packages/*' build` | PASS (schema, engine, jobs, API client) | `/tmp/keyif-m8-10-packages-build.log` |
| `pnpm --filter @keyif/api build` | PASS | `/tmp/keyif-m8-10-api-build.log` |
| `pnpm build` | PASS, all workspace builds; existing web chunk-size warning | `/tmp/keyif-m8-10-build.log` |
| Mobile eslint, `--max-warnings 0` | PASS | `/tmp/keyif-m8-10-mobile-eslint.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m8-10-mobile-typecheck.log` |
| Full mobile Jest | PASS: 67 suites, 1,011 tests, 3 snapshots; 1 existing golden-scan TODO | `/tmp/keyif-m8-10-mobile-jest.log` |
| `expo export --platform all` | PASS: iOS, Android, web | `/tmp/keyif-m8-10-export.log`; output `/tmp/keyif-m8-10-export` |
| API eslint, `--max-warnings 0` | PASS | `/tmp/keyif-m8-10-api-eslint.log` |
| API typecheck | PASS | `/tmp/keyif-m8-10-api-typecheck.log` |
| Scene-engine typecheck / full tests | PASS: 19 files, 300 tests | `/tmp/keyif-m8-10-engine-typecheck.log`, `/tmp/keyif-m8-10-engine-test.log` |
| Guarded isolated API e2e | PASS: 26 files, 235 tests; no pending migrations; temporary worker stopped | `/tmp/keyif-m8-10-e2e.cjs`, `/tmp/keyif-m8-10-api-e2e.log`, `/tmp/keyif-m8-10-worker.log` |
| `pnpm --filter @keyif/api-client check` | Export/generation PASS; final git-diff assertion exits 1 because intended generated files differ from HEAD. Regeneration leaves both files byte-for-byte identical to their pre-check contents. | `/tmp/keyif-m8-10-api-client-check.log`, `/tmp/keyif-m8-10-client-before.json` |
| Root `pnpm lint`, `pnpm typecheck` | PASS | `/tmp/keyif-m8-10-root-lint.log`, `/tmp/keyif-m8-10-root-typecheck.log` |
| Root `pnpm test` | PASS across workspaces (includes engine/API/web unit tests and mobile). Final extra TR/EN summary tests were subsequently included in the full mobile rerun above. | `/tmp/keyif-m8-10-root-test.log` |
| Expo Doctor | 20/21; existing SDK patch mismatches for `@expo/metro-runtime`, `expo`, `expo-constants`, `expo-dev-client`, `expo-linking`, `expo-router`, `expo-splash-screen`, `jest-expo`. No dependency changes. Initial sandbox run could not reach Expo/RN Directory; permitted network retry completed those checks. | `/tmp/keyif-m8-10-expo-doctor.log`, `/tmp/keyif-m8-10-expo-doctor-retry.log` |
| Mobile React graph | PASS: filtered mobile graph uses React / React DOM 19.2.3. Unfiltered workspace graph also includes web/Prisma versions. | `/tmp/keyif-m8-10-mobile-react-graph.log`, `/tmp/keyif-m8-10-react-graph.log` |
| `git diff --check` | PASS | Executed after implementation and final documentation |

API client regeneration hashes (before and after `check`):

- `openapi.json`: `aa8cc458515cecde29c5ce866117d5f8e0228364bbd7c3321aeb282f05e54c99`.
- `src/schema.d.ts`: `384521a25db79ccfb15d5eda5a79d92aeeb59578e76fdddcf00b20b0ca6cf348`.

Existing installed dependencies were used; no install or workspace/lockfile changes were needed.

## Coverage and isolation

Mobile tests cover confirmation defaults, MANUAL height overrides, hidden/half-wall exclusion, height/size bounds, opening collision, opt-outs, zero/one/multiple/rotated bulkheads, the 90° dimension swap, a room scanned at 30°, live ceiling changes, headroom/drop fallback, near-boundary nudging, L-shaped-room containment, the 20 cap with invalid-candidate fallback, manual-deletion remapping, opening split followed by an inward-door correction, switch locking, original-state preservation, design retry without a second room POST, strict payload keys, summary metadata alignment and separate TR/EN counts. Real-canvas tests cover dark structures/dashed ceiling areas and empty defaults. A scene-engine test proves CAPTURE and configurator columns produce the same placement collision.

API e2e adds a capture round-trip with a nonzero room origin, copied yaw, a structure and dropped ceiling, UUID replacement, and GET persistence. Invalid structure dimensions/opening obstruction and invalid ceiling drop/containment (plus null inputs) return existing 400 codes and leave both room and CAPTURE consent counts at zero. Existing no-structure captures remain covered by the full suite.

The complete wrapper was shown before execution. It derives only the isolated DB URL and pins Redis db 5, bucket `keyif-m8-10-e2e`, its matching public URL, and `/tmp/keyif-m8-10-worker-tmp`. Configuration and `SELECT current_database()` guards precede migrations and each write-capable child process. The first attempt stopped at the guard while Docker/infrastructure was down; no worker or test writes occurred. Further e2e was paused at the owner's instruction. After the owner restarted Docker and explicitly authorized rerunning, the wrapper passed its live guards and ran the full suite. No migrations were pending and no seed ran. The wrapper's `finally` stopped and awaited its temporary worker (PID 85745), confirmed in the final log. Worker error-path logs such as missing asset keys come from existing negative upload tests; the suite passed.

No dev DB `keyif_mobile` or shared-bucket operation, Docker/container startup, persistent Metro/application server, browser e2e, shared harness/CI change, `.expo` symlink, `.gitignore` edit, `M8-qa-status.md` edit, dependency change or commit was performed. Expo export uses its bundler only to produce files; API e2e uses the existing ephemeral test app listeners.

## Release note

**Deploy the API first**, then release the mobile build. An old API has `forbidNonWhitelisted: true` and returns **400** when a converted scan sends the new `structures` or `ceilingAreas` fields. Rooms with no conversion continue omitting both keys, preserving their existing payload. No DB migration is required for this task. Nothing was deployed during verification.

## Owner phone steps — pending

1. With the updated API deployed, scan a room containing a column, an interior wall stub and a bulkhead. Retype/confirm the captured column and wall stub in review, or add MANUAL column/wall marks during scanning. Raw RoomPlan wall segments alone are M8-10b and will not appear as conversion candidates.
2. Check **Yapı elemanları / Building parts**. An unconfirmed S3 column starts OFF with the check/confirmation indication. Press **Doğru / Confirm**, or select the type yourself; it should become eligible and default ON. Confirm that S2 bulkheads default ON. A short MANUAL column/wall mark should still become full height.
3. Switch one part OFF and ON. Its plan footprint should switch between the captured-object box and dark structure fill (or dashed dropped ceiling). Object count excludes conversions, while the separate building-part count includes them. Retype or hide a part and check that the card/preview update immediately.
4. Adjust the ceiling ±0.1 m around a column's height threshold. Check live conversion/fallback. Try a low bulkhead and check the headroom/drop explanation. Edit/split an opening, then set an inward door swing toward a wall stub: check the blocked-door fallback.
5. If two bulkheads qualify, only the largest enabled one should be a dropped ceiling. Switch it OFF to allow the next qualifying one. A 90° bulkhead should convert with dimensions swapped; a noticeably rotated one should remain an object with a reason.
6. Check a slightly wall-overlapping column (≤3 cm) and one farther outside: the first may nudge inward, the latter must remain an object with a reason. Remove an earlier manual mark and check that switches still refer to the intended remaining parts.
7. Save and open the editor. Verify solid full-height column/wall geometry and the dropped ceiling appear once, with no duplicate captured boxes. Try placing furniture through the column/wall and narrowing a walkway: verify collision and walkway warnings. Check that an opted-out part is still an editable captured object.
8. Open the scan summary from My Rooms. Confirm the filled/dashed plan and separate building-part/object counts. Check TR/EN labels. If design creation fails after the room saves, retry: switches should stay locked and no duplicate room should be created.

Not verified here: real LiDAR scan accuracy, device rendering/accessibility/touch behavior, editor appearance and walkway behavior on the owner's phone, deployment/release ordering in a real environment. The real-scan fixture suite still has its pre-existing TODO. Expo Doctor patch alignment and the commit-based API-client diff assertion remain the qualifications described above.

## Review fixes

Applied all nine items from `M8-10-review-fixes.md` on 2026-10-17 to the uncommitted M8-10 work. This section supersedes the original confirmation, nudge, zero-count and selection behavior described above.

1. **Manual defaults and wall orientation:** manual walls default to 1.2 × 0.1 × ceiling; columns default to 0.4 × 0.4 × ceiling. WALL candidates whose depth exceeds width swap dimensions and add π/2 to yaw before validation, preserving the footprint. Tests cover normalized default manual marks and a captured 0.1 × 2.0 wall.
2. **Separate type confirmation:** memory-only, index-aligned `typeConfirmed` is initialized/reset with review state, set only by an actual retype or explicit confirmation, and remapped on manual removal. Derivation no longer treats `userCorrected`/`objectEdited` as type confirmation. Hide/show and visibility-only Done keep S3 columns OFF with the confirmation reason. The check badge and Confirm action also follow the new state. Payload allow-lists remain unchanged.
3. **Server geometry and clearance:** derivation validates against the floor polygon rounded to millimetres, matching the API's polygon before its origin shift. Solid structures also require 2 mm clearance from opening collision volumes and inward door-swing arcs. Regression coverage includes a near-tangent arc in a room with sub-mm polygon coordinates, a sufficiently separated candidate, and a near-frame fallback.
4. **Reliable switch ON:** trusted MANUAL, type-confirmed and high-confidence S2 candidates only clear their opt-out. Untrusted candidates explicitly confirm their type through the correction action. A manual part whose entered height exceeds a subsequently lowered ceiling can now switch back ON; geometry failures still explain why the item stays an object.
5. **Corner nudges:** the correction budget is 3 cm on each world axis, followed by the 2 mm clearance inset, rather than a hypotenuse budget. A column protruding 3 cm on both axes converts and ends 2 mm inside both walls; errors beyond the budget still fall back.
6. **Converted selection:** selecting a converted object highlights its solid structure or dropped-ceiling footprint in copper. Both the review-to-canvas props and real SVG strokes are covered by tests.
7. **Zero counts:** the separate building-parts count renders only above zero in review and scan summary. Existing rooms without structures keep their previous count presentation; TR/EN tests cover zero and nonzero cases.
8. **Explicit fallback text:** non-converted candidates first say “Will stay an object” / “Eşya olarak kalacak”, followed by the reason. The live ceiling-edit test checks this wording.
9. **Additional regression coverage:** tests verify confirmed small candidates keep the 20 slots ahead of larger unconfirmed items, turning a low-confidence candidate ON confirms it, and type-confirmation remapping remains aligned. API e2e now round-trips a rotated WALL and tests a structure near an inward door swing after mm polygon rounding, with an intersecting variant rejected without another room or consent write.

### Rerun results

| Check | Result | Evidence |
| --- | --- | --- |
| Mobile eslint, `--max-warnings 0` | PASS | `/tmp/keyif-m8-10-review-mobile-eslint.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m8-10-review-mobile-typecheck.log` |
| Full mobile Jest | PASS: 67 suites, 1,019 tests, 3 snapshots; 1 existing golden-scan TODO | `/tmp/keyif-m8-10-review-mobile-jest.log` |
| Expo export, all platforms | PASS: iOS, Android, web | `/tmp/keyif-m8-10-review-export.log`; output `/tmp/keyif-m8-10-review-export` |
| Scene-engine tests | PASS: 19 files, 300 tests | `/tmp/keyif-m8-10-review-engine-test.log` |
| API eslint, `--max-warnings 0` | PASS | `/tmp/keyif-m8-10-review-api-eslint.log` |
| API typecheck | PASS | `/tmp/keyif-m8-10-review-api-typecheck.log` |
| Whole isolated API e2e | PASS: 26 files, 237 tests; no pending migrations; temporary worker stopped (PID 94361) | `/tmp/keyif-m8-10-review-api-e2e.log`, `/tmp/keyif-m8-10-worker.log` |
| `api-client check` | OpenAPI export/API build and generation PASS; final git-diff assertion exits 1 for the intended uncommitted generated changes. Both generated file hashes are unchanged by regeneration. | `/tmp/keyif-m8-10-review-api-client-check.log`, `/tmp/keyif-m8-10-review-client-before.json`, `/tmp/keyif-m8-10-review-integrity.log` |
| Wrapper integrity / whitespace | Entire wrapper unchanged; `git diff --check` PASS | `/tmp/keyif-m8-10-review-wrapper.sha256`, `/tmp/keyif-m8-10-review-integrity.log` |

The previously shown `/tmp/keyif-m8-10-e2e.cjs` was reused without edits, including every guard and worker-cleanup step. Its SHA-256 before and after this work is `a47d085d266a832e5978cacf4f1c7b87d45d7580606e621fb1f5d6131a197a52`. The successful run again guarded `keyif_mobile_e2e`, Redis db 5, bucket `keyif-m8-10-e2e`, matching public URL and worker temp path before write-capable children, and recorded worker shutdown in the e2e log. No seed, dev DB/shared-bucket access, container/server startup, browser e2e, shared harness/CI edit, dependency/lockfile change, `.expo` symlink, `.gitignore` edit, QA-status edit or commit.

Owner phone checks remain pending. Add these checks to the phone steps above: hide then show an unconfirmed S3 column and verify it remains OFF with Confirm available; create default manual wall/column marks; select converted parts to see the copper highlight; verify no separate count at zero; toggle a manual part OFF, lower the ceiling, and toggle it ON again. Device/editor/walkway verification and deployment remain unperformed. **Deploy the API first** still applies. The original Expo Doctor patch-version qualification remains unchanged; no dependency upgrades were made.
