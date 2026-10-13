# M8-12 verification — per-design captured edits

Implemented in this worktree on `feature/mobile-m8`, 2026-10-13. The Architect review and the final Owner decisions override the original design. No commit was made.

## Delivered

- Optional `SceneDocument.capturedEdits`, capped at 150 with unique captured ids and unique replacement item ids. Legacy scenes retain their payload without the optional field.
- Shared, pure `effectiveCapturedObjects` and `capturedEditFor`. Validation, 3D rendering and plan rendering use the same effective objects. World-frame translation leaves y unchanged; unknown ids are ignored; live replacements remove the scan; stale replacement links ignore the whole edit. No-edit calls retain the room array reference.
- Separate captured selection, hide/show with an editor-menu restore list, colour overrides and clearing, rotation, 5 cm nudges (1 cm with Shift), reset, and replacement. Mutations are undoable per design. Delete/Backspace hides a captured selection; R and arrow keys respect role/anchor restrictions; Escape clears either selection.
- Structure/opening/surface roles have hide, colour and reset only. Movement and rotation require a FLOOR item/fixture. Replacement requires an item/fixture anchored to FLOOR, WALL or CEILING.
- Shared floating-toolbar positioning/drag handle, translated TR/EN labels, selected-scan announcement and 44 px captured-control targets. The colour palette opens from Colour/Renk; proxies use effective colour at 60% opacity and a selected outline.
- `replaceTarget` distinguishes placed items from captures. Captured replacement resolves non-root catalogue slugs, falls back to no category for a missing slug, sends the exact scanned anchor to the server, excludes bundles, and counts against the placement quota. SURFACE exclusion uses the server's anchor filter; the counter-hosting note remains visible.
- Pure `buildPlacedItem` shared by ordinary add and captured replacement: FLOOR footprint clamp and local floor height, nearest-wall projection and scanned-height clamp for adjustable WALL products, local-ceiling pinning for fixed-height WALL products, local ceiling minus product height for CEILING, current asset version and existing fixture defaults. Item insertion and replacement link share one commit. Deleting the product clears its link in the deletion commit; undo restores both item and link, preserving unrelated captured overrides.

3D object dragging remains M8-12c. Room-level retyping remains M8-12b. Mobile has no native-editor changes.

## Verify results

Scene-schema was built before scene-engine, and both were built before consumer checks. Every required automated Verify check passed, including the whole isolated API suite after the owner restored the stopped infrastructure.

| Check | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/scene-schema build` | PASS: ESM/CJS/types | `/tmp/keyif-m8-12-schema-build.log` |
| `pnpm --filter @keyif/scene-engine build` | PASS: ESM/CJS/types | `/tmp/keyif-m8-12-engine-build.log` |
| `pnpm --filter @keyif/scene-schema test` | PASS: 8 files, 119 tests | `/tmp/keyif-m8-12-schema-tests.log` |
| `pnpm --filter @keyif/scene-engine test` | PASS: 17 files, 288 tests | `/tmp/keyif-m8-12-engine-tests.log` |
| `pnpm --filter @keyif/web typecheck` | PASS | `/tmp/keyif-m8-12-web-typecheck.log` |
| `pnpm exec eslint apps/web --max-warnings 0` | PASS | `/tmp/keyif-m8-12-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS: 31 files, 259 unit tests; existing Vitest config excludes `e2e/**` | `/tmp/keyif-m8-12-web-unit.log` |
| `pnpm --filter @keyif/mobile typecheck` | PASS | `/tmp/keyif-m8-12-mobile-typecheck.log` |
| `pnpm --filter @keyif/mobile test --runInBand` | PASS: 66 suites, 995 tests, 3 snapshots; 1 existing TODO | `/tmp/keyif-m8-12-mobile-jest.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | PASS | `/tmp/keyif-m8-12-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | PASS | `/tmp/keyif-m8-12-api-typecheck.log` |
| `node /tmp/keyif-m8-12-e2e.cjs` → `pnpm --filter @keyif/api test:e2e` | PASS: full suite, 25 files, 225 tests | `/tmp/keyif-m8-12-api-e2e.log` |
| `pnpm --filter @keyif/api-client check` | PASS: no generated OpenAPI/type diff | `/tmp/keyif-m8-12-api-client-check.log` |
| ESLint on new scene-schema/scene-engine files | PASS | `/tmp/keyif-m8-12-packages-lint.log` |
| Prettier check on new TypeScript files | PASS | `/tmp/keyif-m8-12-format-check.log` |
| `git diff --check` | PASS | `/tmp/keyif-m8-12-diff-check.log` |

Tests cover schema compatibility, duplicate ids, size/hex/finite-number validation; effective hide/colour/move/rotation/replacement, unknown ids, order, immutability and reference identity; moved/hidden/replaced obstacles; selection and per-action undo/redo, empty edits, reset, deletion, quota and role restrictions; placement poses; keyboard routing; toolbar/list labels and touch classes; plan effective polygons; 3D effective transforms, colour, outline and picking guards; recursive catalogue locking, missing-slug fallback, anchor request, bundle exclusion and quota. Web checks are unit tests, including jsdom; no browser e2e ran.

## Isolated API execution

`/tmp/keyif-m8-12-e2e.cjs` reuses the M8-20 isolation pattern without the migration-reset/deploy steps. It rewrites the connection to **`keyif_mobile_e2e`**, requires Redis **db 5**, and checks the URL names and live `current_database()` before launching anything that writes. It uses the existing isolated fixtures; no seed or migration ran. The worker scratch path is `/tmp/keyif-m8-12-worker-tmp`.

The first connection attempt could not reach PostgreSQL because the owner had stopped the Docker infrastructure outside this task. No worker or suite started on that attempt. The owner later restored the stack; both ensuing full-suite runs used the same unchanged wrapper. No container was started, restarted or modified by this task.

The first full run passed all 222 existing tests but the new suite's setup failed: its coloured capture lacked consent version 3. The fixture was corrected. Retained logs: `/tmp/keyif-m8-12-api-e2e-initial.log` and `/tmp/keyif-m8-12-worker-initial.log`.

The final full run passed all 225 tests. New API assertions verify saved edits round-trip, hidden/replaced obstacles disappear, moved obstacles overlap at their new pose, unknown ids are accepted and ignored, stale replacement links restore obstacles, room and second-design payloads stay unchanged, legacy scenes retain their payload, and duplication preserves edits and placed-item identities.

- First temporary worker PID: 56796; stopped by the wrapper.
- Final temporary worker PID: 57871; stopped by the wrapper. The worker-log path `/tmp/keyif-m8-12-worker.log` is reused on review reruns; see the retained review log below.
- Independent process-existence checks confirm both PIDs absent (`ESRCH`): `/tmp/keyif-m8-12-postcheck.cjs`, `/tmp/keyif-m8-12-postcheck.log`.
- Process-list inspection confirms no M8-12 worker or child remains: `/tmp/keyif-m8-12-worker-processes.log`. The pre-existing worker in the separate `keyif-mobile` worktree was left untouched.

Existing Vite-config and `pg` concurrent-query deprecation warnings did not fail the suite. Expected failures from negative asset tests can appear in the worker log; the asset suites passed.

The shared `apps/api/test/global-setup.ts`, CI behaviour, `.gitignore`, package manifests/lockfile, and `M8-qa-status.md` are unchanged. No dev-DB connection/write, seed, new dependency, development server startup, browser e2e, `.expo` symlink or commit was made. API e2e uses the existing ephemeral in-process test listeners.

## Owner phone/browser steps — not executed

Use an API and editor build containing this worktree's changes. The existing development servers do not serve this worktree. The phone uses the same web editor in its WebView; a native editor change is not needed. Use a scanned room containing a fridge, a FLOOR furniture object, a WALL/CEILING fixture and a structural object, plus two independent designs for that room. Keep one design unchanged as the comparison.

1. In the first design, tap/click a visible scan in 3D. Confirm its translated type, Scanned/Taranan badge and selected outline. Select a catalogue item, then a scan: only one selection/toolbar should remain. Escape and a background click should deselect. Repeat scan selection in the floor plan; the selection highlight remains there, but editing toolbars are shown in 3D, matching placed items.
2. Hide the scan with Hide/Gizle. Confirm it disappears in both views, focus returns to the editor-menu trigger, and the persistent live region announces “Hidden. Restore it from the menu.” / “Gizlendi. Menüden geri getirebilirsin.” Open the editor menu's Hidden scanned items/Gizlenen taranan eşyalar list; Show/Göster restores it. Undo and redo hide and show individually. On desktop, Delete and Backspace while a scan is selected should hide it without deleting catalogue items.
3. Open Colour/Renk. Choose a swatch; confirm 3D and plan use the same colour. Check the active swatch ring, visible light-swatch border and spoken colour name. Escape closes the palette first and returns focus to Colour/Renk without deselecting. Scanned colour/Taranan renk clears the override. Undo and redo each action. Check the palette and all buttons remain reachable on the phone, including after rotating the device.
4. On a FLOOR item/fixture, use ±15° and enter a degree angle (Enter/blur commits; Escape cancels the draft). Use R/Shift+R on desktop. Undo and redo each change. WALL/CEILING captures must have no move or rotation controls; structure/opening/surface captures must also have no replacement control.
5. Use the localised direction controls (Left/Right/Forward/Back; Sola/Sağa/İleri/Geri): each click/tap moves 5 cm in the room's world X/Z axes. Only the desktop tooltip states “5 cm (Shift: 1 cm)”; button labels do not promise a distance. Shift-click and Shift+arrow keys move 1 cm on desktop. Check direction in the plan, switch back to 3D, and undo/redo each step. Object y should remain at its scanned value even over a raised area.
6. Drag the toolbar by its handle and confirm it stays within the viewport. **Dragging the scanned object itself is deferred to M8-12c**; use nudges for v1 movement.
7. Reset to scan/Taranana dön removes the object's design overrides in one undo step. Undo restores all those overrides; redo removes them again.
8. Select a scanned fridge and choose Replace with product/Ürünle değiştir. The catalogue should lock to the refrigerator category, allow its child chips, and match the scan's FLOOR anchor. With a missing/renamed mapped category, the anchor should remain while category falls back to all. Check the counter-hosting note, absence of bundles and SURFACE products, and the existing quota message when the design is full.
9. Pick a catalogue fridge. Confirm the scan disappears and the new product is selected, positioned at the effective scanned pose, clamped inside the room and counted once. Undo/redo should switch the product and scan in a single step. After replacement, focus should return to the editor-menu trigger. Explicitly replace a sofa and a fridge: each must face the room, not the wall, with width and depth not swapped. Check for a 90°/180° facing error; record any fixed offset as an open question rather than assuming a correction.
10. Delete that replacement product. The scan should return, retaining any earlier colour/move override. Undo restores the product and replacement link; redo restores the scan. Save/reload and check the final state in both views.
11. Exercise WALL/CEILING fixture replacement: WALL uses the nearest wall (corner ties follow the captured facing angle), faces inward, and clamps scanned y only for adjustable products; fixed-height products such as curtains stay pinned at the local ceiling minus product height; CEILING uses the local ceiling minus product height, including under a dropped ceiling. Undo/redo each replacement.
12. Open the second independent design of the same room. It must show none of the first design's edits. Duplicate the edited design separately: its edits and replacement links should survive. Verify TR and EN labels and a screen-reader announcement for a selected scan.

## Remaining verification

- Phone/WebView, browser visual interaction, real touch layout and screen-reader behaviour were not executed under the task's no-server/no-browser-e2e restrictions. The steps above remain owner QA.
- The requested real RoomPlan-to-GLB FLOOR forward-axis check could not be completed. `apps/mobile/src/capture/__fixtures__/roomplan/manifest.json` is empty, and its README says real fixtures are pending; the first field-test raw JSON was lost. Unit tests verify the numeric rotation and footprint contract with synthetic poses, but cannot establish a real scan's semantic front. No guessed 90°/180° correction was added. Owner step 9 must verify this with a real scan and catalogue GLB.
- The existing mobile golden-capture TODO remains unexecuted for the same missing-real-fixtures reason.


## Review fixes

Applied the 19 items in `M8-12-review-fixes.md` on 2026-10-13, with the owner's explicit item-12 decision: no real RoomPlan fixture exists; do not look for or use local home scans. Raw scans stay on the phone. The real-fixture test remains prepared and deliberately skipped; it runs automatically when an appropriate fixture is listed in `apps/mobile/src/capture/__fixtures__/roomplan/manifest.json`.

| Item | Result |
| --- | --- |
| 1 | Placed-item, opening and editor-handle ancestors are marked for picking. A proxy ignores its click when any ray intersection belongs to those controls, preserving propagation and item/draft-opening drag behaviour. Tests cover protected intersections behind a proxy, including unnamed GLB children. |
| 2 | Captured clicks with pointer travel above `CLICK_SLOP_PX` are ignored. Orbit/pan regression passes. |
| 3 | Captured keys ignore open sheets and dialog focus. A no-op or forbidden action does not prevent the default. Keyboard regressions pass. |
| 4 | A fixed category remains active during category-tree loading or error. Only a successfully loaded missing slug drops the category filter. Loading/error/missing regressions pass. |
| 5 | 3D, plan, toolbar, hidden list and announcements share a memoised effective-object selector. It keys on room, edit reference and membership of referenced replacement ids, preserving the same result during transient item movement and unrelated additions. Toolbar/list components are memoised and use narrow store selectors. Reference-identity regressions pass. |
| 6 | Hide and successful replacement restore focus to the stable editor-menu trigger. Hide announces the restore-menu message. Focus tests pass. |
| 7 | `EditorPage` mounts one persistent, initially empty live region for selections and hide messages. It survives toolbar removal; show and undo/redo clear stale hide messages. DOM-identity and announcement regressions pass. |
| 8 | The active swatch has a visible ring and pressed state, light swatches have a stronger border, and accessible labels use localised M8-08 hue/lightness names instead of hex. Tests pass. |
| 9 | Nudge labels use localised plan directions; degree text is in i18n. Only desktop tooltips mention the 5 cm/Shift 1 cm distances. Desktop/touch regressions pass. |
| 10 | Fixed-height WALL replacement ignores captured y and uses local ceiling minus product height. Adjustable WALL replacement clamps captured y. The original WALL claims and owner steps above are corrected; both regression cases pass. |
| 11 | `withCapturedEdit` clears a stale replacement link when updating that capture, allowing colour/move overrides to take effect. A loaded-stale-link regression, including undo, passes. |
| 12 | Owner-approved exception: prepared real-fixture test is skipped with an explicit empty-manifest/real-fixture-required reason. The synthetic integration test executes the actual mobile `normalizeCapture` before replacement and checks yaw and non-square axes. The code documents captured yaw from the object local X axis and the assumed GLB +Z front. Semantic facing remains an open question; explicit sofa/fridge phone steps were added. No local real scan was sought or used after the owner's instruction, and no offset was guessed. |
| 13 | The hidden list returns null when empty. EN uses `_one`/`_other` forms. Restore-to-empty regression passes. |
| 14 | Escape closes an open palette first, returns focus to its summary, and leaves the captured selection intact. Regression passes. |
| 15 | Proxy hover feeds the shared cursor controller's pointer state, below item/handle priority. The captured toolbar is hidden in FLOOR_PLAN and walkthrough modes, matching the item toolbar's mounting behaviour. Cursor and toolbar regressions pass. |
| 16 | A target removed during product fetch closes the sheet; failed replacement/anchor mismatch shows a generic notice; a late placement limit shows the quota notice. Fetch failures also show a generic notice. Async success/anchor/quota/target-gone regressions pass. |
| 17 | Equidistant WALL candidates are resolved by the smallest angular difference from captured yaw to wall inward normal. Opposing corner-facing regressions pass. |
| 18 | Undo/redo clears a selected placed-item id when the restored scene no longer contains it. Captured-selection clearing remains intact. Regressions pass. |
| 19 | Ordinary placement tests cover default wall 0, FLOOR/WALL repeating nudge positions, WALL default height/position, and clamping an ordinary add into an L-shaped room. All pass. |

### Review reruns

Every requested command passed. Scene-schema and scene-engine were unchanged by the review fixes, but their full suites were rerun as well.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/scene-schema test` | PASS: 8 files, 119 tests | `/tmp/keyif-m8-12-review-schema-tests.log` |
| `pnpm --filter @keyif/scene-engine test` | PASS: 17 files, 288 tests | `/tmp/keyif-m8-12-review-engine-tests.log` |
| `pnpm --filter @keyif/web typecheck` | PASS | `/tmp/keyif-m8-12-review-web-typecheck.log` |
| `pnpm exec eslint apps/web --max-warnings 0` | PASS | `/tmp/keyif-m8-12-review-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS: 33 files, 283 tests; 1 owner-approved real-fixture skip | `/tmp/keyif-m8-12-review-web-unit.log` |
| `pnpm --filter @keyif/mobile typecheck` | PASS | `/tmp/keyif-m8-12-review-mobile-typecheck.log` |
| `pnpm --filter @keyif/mobile test --runInBand` | PASS: 66 suites, 995 tests, 3 snapshots; 1 existing TODO | `/tmp/keyif-m8-12-review-mobile-jest.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | PASS | `/tmp/keyif-m8-12-review-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | PASS | `/tmp/keyif-m8-12-review-api-typecheck.log` |
| `node /tmp/keyif-m8-12-e2e.cjs` → whole API e2e | PASS: 25 files, 225 tests | `/tmp/keyif-m8-12-review-api-e2e.log` |
| `pnpm --filter @keyif/api-client check` | PASS: no generated OpenAPI/type diff | `/tmp/keyif-m8-12-review-api-client-check.log` |
| Prettier check on new TypeScript files | PASS | `/tmp/keyif-m8-12-review-format-check.log` |
| `git diff --check` | PASS | `/tmp/keyif-m8-12-review-diff-check.log` |

The e2e wrapper was unchanged throughout the review: SHA-256 `9b3d2b766d62e5abc9ea43804086f18853c0c558efc94130197d2fda0b81d427`, matching the hash read before edits. Hash log: `/tmp/keyif-m8-12-review-wrapper-sha256.log`. The run logged the URL/live database guard for `keyif_mobile_e2e` and Redis db 5 before the suite. Temporary worker PID 65454 stopped in the wrapper's `finally` and was independently confirmed absent (`ESRCH`): `/tmp/keyif-m8-12-review-postcheck.log`. Retained worker output: `/tmp/keyif-m8-12-review-worker.log`.

No dev DB access, seed, migration, container modification, server startup, browser e2e, dependency, `.expo` symlink, `.gitignore`, shared harness/CI change, QA-status edit or commit was made. Existing Vite/pg warnings did not fail the e2e suite.

### Open question and remaining owner QA

Does a real RoomPlan object's bounding-box yaw (derived from its local X axis) identify the same semantic facing as a catalogue GLB whose front is +Z? This cannot be established from the empty fixture manifest or synthetic data. The prepared real-fixture test checks the normalizer/replacement numeric contract once supplied; real semantic facing still needs the explicit sofa/fridge phone check: face the room, not the wall, and preserve width/depth without a swap. Record any consistent 90°/180° discrepancy as an open question; do not assume an offset.

Phone/WebView visuals, browser interaction, actual touch layout and screen-reader operation remain unexecuted owner QA. The updated steps above include focus/announcement, palette Escape, localisation, protected picking/dragging, and both WALL-height cases. Captured-object drag remains M8-12c. The existing mobile golden TODO and the new real-fixture skip are intentional, documented, and not represented as completed device verification.
