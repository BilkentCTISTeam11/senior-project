# M8-12b verification — editor retype

Implemented on `feature/mobile-m8` in the requested worktree on 2026-10-17. Architect review and subsequent owner decisions take precedence. No dependencies, migration, mobile UI, shared e2e harness or CI changes. No install, seed, browser e2e, dev server, commit or `M8-qa-status.md` edit.

## Delivered

- Owner-only `PATCH /api/v1/rooms/:id/captured-objects/:objectId`, UUID parameters and bounded category DTO; OpenAPI and generated API-client types updated.
- Shared pure `retypeCapturedObject` accepts live canonical keys only, preserves scan data, rejects incompatible MANUAL anchors and clears incompatible scanned anchors. Exact stored-category no-ops do not write or bump `updatedAt`; legacy labels can be corrected to canonical keys.
- Room document is parsed, one object mapped, and parsed again without rebuilding geometry. An `updateMany` compare-and-set on the read `updatedAt` returns `409 ROOM_CHANGED` if another writer won. One structured room/object/from/to log is emitted after a successful change. Designs are never rewritten.
- Engine owns `capturedPermissions`; web re-exports it. Effective motion is gated using the raw scan. Hide/colour still apply; live replacement links remain honoured for every role. Retained motion resumes when the room type becomes movable again.
- Editor sheet offers suggestions, the fixed Building parts list, Turkish-folded search, a selected current row and 44 px option rows. The confirmation uses the room view's design count in TR/EN, has alertdialog labelling, focuses Cancel, traps Tab, handles Escape and restores focus to Change type. Submission disables controls.
- Success updates the room query cache and calls `setRoom`; validation, permissions and proxy selection update without adding a design undo entry. Selection stays unless the scan becomes invisible. A 409 reloads the room/cache and shows the existing toast. API errors also use the existing toast.

## Verify results

All paths below are local logs under `/tmp/keyif-m8-12b-*`.

| Check | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/scene-schema build` | PASS | `/tmp/keyif-m8-12b-schema-build.log` |
| `pnpm --filter @keyif/scene-engine build` | PASS | `/tmp/keyif-m8-12b-engine-build.log` |
| `pnpm --filter @keyif/api openapi:export` (includes API build) | PASS | `/tmp/keyif-m8-12b-openapi.log` |
| `pnpm --filter @keyif/api-client build` | PASS | `/tmp/keyif-m8-12b-client-build.log` |
| `pnpm --filter @keyif/web build` | PASS; existing large-chunk warning | `/tmp/keyif-m8-12b-web-build.log` |
| scene-schema / scene-engine `typecheck` | PASS | `/tmp/keyif-m8-12b-schema-typecheck.log`, `/tmp/keyif-m8-12b-engine-typecheck.log` |
| `pnpm --filter @keyif/scene-schema test` | PASS: 9 files, 130 tests | `/tmp/keyif-m8-12b-schema-test.log` |
| `pnpm --filter @keyif/scene-engine test` | PASS: 19 files, 311 tests | `/tmp/keyif-m8-12b-engine-test.log` |
| `pnpm --filter @keyif/web typecheck` | PASS; final web build also typechecks | `/tmp/keyif-m8-12b-web-typecheck.log` |
| `pnpm exec eslint apps/web packages/scene-schema packages/scene-engine --max-warnings 0` | PASS | `/tmp/keyif-m8-12b-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS: 41 files, 363 passed, 1 existing skipped | `/tmp/keyif-m8-12b-web-test.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | PASS | `/tmp/keyif-m8-12b-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | PASS | `/tmp/keyif-m8-12b-api-typecheck.log` |
| Whole isolated API e2e via wrapper | PASS: 27 files, 252 tests, including 7 retype tests | `/tmp/keyif-m8-12b-e2e.log` |
| `pnpm --filter @keyif/api-client check` | Exit 1 at its final Git diff check: expected uncommitted endpoint/DTO contract changes. Export and generation succeed; both generated files remain byte-identical on regeneration. | `/tmp/keyif-m8-12b-api-client-check.log`, `/tmp/keyif-m8-12b-api-client-stability.log` |
| `pnpm --filter @keyif/mobile typecheck` | PASS after client generation | `/tmp/keyif-m8-12b-mobile-typecheck.log` |
| `pnpm --filter @keyif/mobile test --runInBand` | PASS: 68 suites, 1051 tests, 3 snapshots; 1 existing todo | `/tmp/keyif-m8-12b-mobile-test.log` |
| `git diff --check` | PASS | `/tmp/keyif-m8-12b-diff-check.log` |

The existing web skip is the real RoomPlan normalization fixture test when its manifest is empty. The mobile todo asks for real-room iPhone captures. Existing Three.js CJS and pg query deprecation warnings remain. Initial web fixture/mock/lint issues found during implementation were corrected before the final successful checks.

API e2e used `/tmp/keyif-m8-12b-e2e.cjs`, copied from `/tmp/keyif-m8-11-e2e.cjs` and shown before execution. It checks the connection URL and live `current_database()` before writes, migrations and worker/test launch. Targets: **`keyif_mobile_e2e`**, **Redis database 5**, isolated **`keyif-m8-12b-e2e`** bucket/public URL, and `/tmp/keyif-m8-12b-worker-tmp`. No dev DB or shared bucket access was used. The initial sandbox connection attempt failed before writes; the authorized rerun completed. No seed ran. Migration deploy reported no pending migrations. The wrapper waited for temporary worker PID 68738 to exit in `finally`; its final log confirms it stopped. Worker log: `/tmp/keyif-m8-12b-worker.log`.

Coverage includes owner round-trip, exact no-write, invalid keys/DTOs, other-owner and missing-object 404s, MANUAL rejection, incompatible scanned anchor removal, legacy canonicalization, a room below current geometry business limits, deterministic stale-`updatedAt` 409, and byte-identical structures/raised areas/colours/designs. Unit tests cover raw permissions, motion restoration, preserved replacements, unchanged validation output for an un-retyped item fixture, picker/search/selection, confirmation/count/focus/cancellation, cache/store/undo behaviour, conflict reload and item → item template / item → structure box changes.

## Release note

**Deploy the API first**, including its updated scene-schema and scene-engine packages, then deploy the web editor. There is no database migration for this task. Scanned type corrections now change the room across all its designs, while per-design movement, hide, colour and replacement records remain stored. Building parts remain captured objects: they use box proxies and can produce floor-obstacle warnings, but are not converted into placement-blocking `RoomStructure` records.

Other open sessions remain stale until reloaded; design saves validate against the latest server room. The general room `update()` concurrency guard remains the architect's separate follow-up.

## Browser / phone steps — not run

Run these against deployments containing this work, after deploying the API first. Repeat the editor checks inside the phone WebView in TR and EN.

1. Open a captured room with at least two designs. Select an item; open Change type / Türü değiştir. Check current selection, Suggestions, Building parts and Search. Search `kose` in TR and find Köşe koltuk; opening/surface/unknown targets must not be offered. Check that opening/surface scans do not offer Change type.
2. Pick another item type. Continue to confirmation: the count must match the room's live design count (check singular and plural). Cancel or press Escape; no room change occurs and focus returns to Change type. Reopen and confirm. While saving, controls must be disabled. Confirm the label and proxy update immediately; refresh and check persistence.
3. Move/rotate a scanned item, then retype it to Column / Kolon via Building parts. Its movement is no longer applied, its proxy becomes a box, and move/rotate/replace controls disappear; hide/colour still work. Selection stays on the visible scan. Undo must not undo the room type. Retype back to the original item and check the retained movement resumes.
4. Open another design of the room after reload: it uses the corrected type and its own retained edits. Keep an already-open second tab to confirm the documented reload requirement. A previously replaced scan must remain replaced by its catalogue product after retyping from another design.
5. In browser devtools, pause the retype request after the server ownership read in a controlled test environment and let a second room write win; resume. Expect 409 ROOM_CHANGED, room refetch, updated toolbar/cache and a toast. Retry against the refreshed room. Also check a rejected request shows the existing error toast without changing the room or undo history.
6. Check keyboard-only operation: focus remains in the modal, Cancel is focused on confirmation, Escape cancels, editor shortcuts do not fire through the modal, and focus returns to Change type. On the phone check scrolling/search keyboard, visible selection and 44 px touch rows. Confirm walkthrough does not expose editing actions.
7. Verify room geometry, raised areas, surface/object colours, other scan data and both designs' saved JSON are retained. A retyped building part should warn as a captured obstacle without becoming a real room structure.

No browser rendering, physical phone, screen reader, live two-tab race or deployment smoke test was performed. These manual checks remain for the owner. The API-client Git-clean check cannot pass while its required generated changes remain uncommitted; regeneration stability was verified separately.

## Review fixes

Applied all six items in `M8-12b-review-fixes.md` on 2026-10-17 to the existing uncommitted implementation:

1. Retype errors use `toErrorText(t, error)` and shared TR/EN translations for `ROOM_CHANGED`, `RETYPE_KEY_INVALID`, `RETYPE_ANCHOR` and `CAPTURED_NOT_FOUND`. A conflict produces exactly one localized toast even if the room refetch fails. Tests assert the requested Turkish conflict message for both refetch outcomes and localized messages for the other codes.
2. Confirmation mounts a separate `role="alertdialog"` element with its own title/description references; the picker is removed and Cancel inside the new dialog receives focus. Unit tests verify the old picker element disconnects, the new dialog is labelled, and focus/cancellation still work. Actual assistive-technology speech remains a manual check.
3. The shared helper rejects opening/surface **source** roles with `RETYPE_KEY_INVALID`, including a captured door exercised through the API. Schema tests cover opening and surface source objects.
4. A compatible current effective anchor is stored explicitly on a retype, including when the scan had no stored anchor. An incompatible scanned anchor falls back to the new type's default; MANUAL incompatibility still returns `RETYPE_ANCHOR`. Tests cover an implicit FLOOR sofa becoming a WALL-default air conditioner that allows FLOOR: it remains FLOOR and keeps move controls.
5. Building parts excludes keys already in Suggestions. A structure-source picker test checks the combined options do not repeat suggested building parts.
6. The API fixture now contains a ceiling area and ceiling frame. Retype byte-identity assertions include both `ceilingAreas` and `ceilingFrame`, alongside the existing room/design preservation assertions.

Review verification results (logs use `/tmp/keyif-m8-12b-review-*`):

| Check | Result | Log |
| --- | --- | --- |
| scene-schema / scene-engine build prerequisites | PASS | `/tmp/keyif-m8-12b-review-schema-build.log`, `/tmp/keyif-m8-12b-review-engine-build.log` |
| `pnpm --filter @keyif/scene-schema test` | PASS: 9 files, 134 tests | `/tmp/keyif-m8-12b-review-schema-test.log` |
| `pnpm --filter @keyif/scene-engine test` | PASS: 19 files, 311 tests | `/tmp/keyif-m8-12b-review-engine-test.log` |
| `pnpm --filter @keyif/web typecheck` | PASS | `/tmp/keyif-m8-12b-review-web-typecheck.log` |
| `pnpm exec eslint apps/web --max-warnings 0` | PASS | `/tmp/keyif-m8-12b-review-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS: 41 files, 370 passed, 1 existing skipped | `/tmp/keyif-m8-12b-review-web-test.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | PASS | `/tmp/keyif-m8-12b-review-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | PASS | `/tmp/keyif-m8-12b-review-api-typecheck.log` |
| Whole isolated API e2e, unchanged wrapper | PASS: 27 files, 253 tests, including 8 retype tests | `/tmp/keyif-m8-12b-review-e2e.log` |
| `pnpm --filter @keyif/api-client check` | Exit 1 only at final Git diff check for the existing uncommitted contract changes; export/build/generation succeed and regeneration is byte-identical | `/tmp/keyif-m8-12b-review-api-client-check.log`, `/tmp/keyif-m8-12b-review-api-client-stability.log` |
| Wrapper integrity / `git diff --check` | PASS | `/tmp/keyif-m8-12b-review-wrapper-integrity.log`, `/tmp/keyif-m8-12b-review-diff-check.log` |

The unchanged `/tmp/keyif-m8-12b-e2e.cjs` has SHA-256 `61478f8b2372c303254ffce357d37a919c5a6da097466611dfbe1bc6c16c27f0`, matching before and after this work. The same DB/Redis/bucket guards passed. No migrations were pending, and no seed ran. Temporary isolated worker PID 83904 exited; the wrapper confirms it stopped. Its worker log remains `/tmp/keyif-m8-12b-worker.log` (the unchanged wrapper reuses this path). No dev DB/shared bucket, dependency install, shared harness/CI edits, server launch, browser e2e, QA-status edit or commit was used.

Accepted follow-up: general room **`update()` has no `updatedAt` guard**, so a parallel room edit can overwrite a retype. The retype endpoint's own guard does not prevent that opposite ordering; adding the general guard remains separate work.

The earlier release requirement still applies: **deploy the API first**. Browser/phone/screen-reader and deployed two-tab checks were not performed. In addition to the steps above, manually check that confirmation is announced when it opens, the Turkish conflict toast appears once, a floor scan remains movable after an allowed WALL-default retype, and suggested building parts are not repeated.
