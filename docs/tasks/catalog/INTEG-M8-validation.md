# INTEG-M8 - merging the M7 integration branch into mobile M8 (validation record)

Date: 2026-10-29. Branch: `integrate/mobile-m8`, created from `feature/mobile-m8` tip `9eab313` (untouched).
Merged: `integrate/mobile-m7` = origin/main `7f7b5ed` + all of M7 (see `INTEG-M7-validation.md`), merged twice:
first at `33e7d4f` (the tip when this work started), then again at `b1a211c` after that branch gained the review fix `50699c8`
(Object Capture picker lists only OBJECT products) and `INTEG-M7-review.md`. The second merge was conflict-free.
Nothing was pushed and no PR was opened. `feature/mobile-m8` and `integrate/mobile-m7` were not modified.

## 0. Migration order changed seed data: found and fixed (owner decision applied)

Schema-wise the migration chain was valid from the start. Data-wise it was **order dependent**:

- `20261013150000_capture_categories` (M8-20) inserts categories and create-only `category_placement_rules` rows and sorts **before** the
  catalogue v2 migrations. On a database already at the M7 integration state it is a no-op. On an **empty database** (CI, dev, new
  environments) it ran first, the later v2 placement migrations kept its rows, and eight rule rows differed from the upgrade path
  (full-row comparison; only `default_anchor` / `allowed_anchors` differ, the category tree itself was identical):

  | category | upgraded database (v2) | fresh database before the fix (M8-20 first) |
  | --- | --- | --- |
  | batarya | SURFACE / [SURFACE] | SURFACE / [SURFACE, WALL] |
  | firin | FLOOR / [FLOOR] | FLOOR / [FLOOR, WALL] |
  | klima | WALL / [WALL] | WALL / [WALL, CEILING, FLOOR] |
  | klozet | FLOOR / [FLOOR] | FLOOR / [FLOOR, WALL] |
  | kornis | WALL / [WALL] | WALL / [WALL, CEILING] |
  | kurutma-makinesi | FLOOR / [FLOOR] | FLOOR / [FLOOR, SURFACE] |
  | mikrodalga | SURFACE / [SURFACE] | SURFACE / [SURFACE, WALL] |
  | televizyon | SURFACE / [WALL, SURFACE] | WALL / [WALL, SURFACE] |

- Decision (coordinator): do not edit or rename the M8 migration (dev databases may have applied it); add a forward migration instead.
  **`20261029100000_capture_rules_align_v2`** sorts after `20261028160000`, contains only `UPDATE`s (no DELETE/DROP), and moves exactly those
  eight rows to the v2 values. Every update is guarded by the full M8-20 value (`default_fixture = 'NONE'`, `default_anchor` and the
  allowed set in its stored order), so it changes nothing on an upgraded database and nothing on a row an admin has edited.
- Proof: the migration chain runner has a new scenario **S6 data parity**: the S1 database (empty to head) and the S2 database (base to head) must hold
  identical `categories` and `category_placement_rules` rows (by slug, without ids and timestamps, all other columns included); S6 also runs the
  alignment SQL in a rolled-back transaction against a row set to the exact M8-20 value (must move) and one edited row (must stay). With the migration
  removed, S6 fails and prints the eight rows; with it, it passes (207 rows identical) for bases `integrate/mobile-m7` and `origin/main`.

## 1. What each side brought

- origin/main + M7 (`integrate/mobile-m7`): catalogue v2 (#27/#28/#29: category tree, surfaces and openings as products, mount rules, recess,
  fixture types, importer under `apps/worker/src/catalog*`), editor shell split (`EditorShell`, `editorShortcuts`), design sharing, reviews (#26),
  M7 mobile capture + AR/USDZ, M7-05 accessibility gate, OPS-01 tooling, ML tooling under `ml/`.
- M8 (`feature/mobile-m8`; 154 commits after the real M7/M8 fork `87ea079`, 129 after PR #19 `788a057`, which is the merge base git computes):
  room capture v2 (RoomPlan v2 contract, levels, structures, colours, objects with raw categories and manual marks, DEBUG probes/detector
  hooks), server-side room check (`RoomCaptureStatus`, report, worker `room-capture`), per-design captured edits and replacement in the web editor,
  proxy meshes for scanned items, capture categories (M8-20), consent text versions, and the catalogue A-track asset tooling (`tools/catalog-assets`,
  `seed/proxy-meshes`, A-xx task docs). Four migrations (the fifth listed in the brief, `usdz_source_format`, is M7's and already on M7), plus the alignment migration added here.
- M8 has no root `AGENTS.md`/`CLAUDE.md`, so the working-agreement conflict of the M7 merge does not recur (main's root `AGENTS.md` stays).
  `docs/tasks/mobile/M7-WORKING-AGREEMENT.md` is inherited from M7 unchanged.

Rule applied: main's behaviour wins unless the M8 change is clearly additive; where M7 and M8 both changed mobile code, both are kept.

## 2. Conflicts (44 files) and resolutions

Notation: "HEAD" is M8, "theirs" is the M7 integration branch.

### API and worker

| File | Resolution |
| --- | --- |
| `apps/api/package.json` | scripts of both kept (`test:promotion-locks:reviewed`, `test:migration-chain`, `proxy-meshes:import`, `proxy-meshes:convert`) |
| `apps/worker/package.json` | main/M7 scripts kept; M8's `room-capture:backfill` kept (same hunk) |
| `apps/worker/src/db.ts` | M8's doc comment (it now also serves the room-capture worker); `usdzUrl` already merged |
| `apps/worker/src/pipeline.ts` | theirs (imports `assertObjectAssetTarget`, `fullGlbObjectKey`); no M8 change was lost, tests pass |
| `apps/api/src/admin/admin-product-moderation.service.ts` | theirs: main's SURFACE-aware checks already contain M8's "leaf category" rule |
| `apps/api/src/rooms/dto/room.dto.ts` | imports of both; capture DTO keeps M8's fields. `CaptureRoomDto.openings` uses `OpeningInputDto` again (see section 3, item 5; a client opening id is ignored, never persisted) |
| `apps/api/src/rooms/rooms.service.ts` (8 hunks) | `create(..., structures, capturedObjects = [], tx, surfaceColors?)`; `buildDocument(..., surfaceColors?, structureOpenings = [], dropOrphanOpenings = false)`; `update` passes both the colours and the structure openings; `createCapture` keeps M8's consent-version logic and passes `captureIds(raised/ceilingAreas/structures)`; `persistDocument(db, userId, name, document, pendingCapture = false)` sets `captureStatus: PENDING` only for newly captured rooms, so a design-share copy (`copyDocument`) of a capture room does not start in PENDING without a queued job; `view(room, count, includeReport)`; main's `buildStructureOpenings` and M8's `safeParse` + `surfaceColors` both in the document build |
| `apps/api/prisma/seed/catalog.ts` | theirs (catalogue v2 seed). M8's changes to it are superseded: its category-name table (derived from `seed/catalog.json` in v2), its create-only placement rules (`category-placement.ts`, now unused and removed) and its local `ensureBucket`. The shared `src/storage/ensure-bucket.ts` (used by `importProxyMeshes`) is kept and made R2-tolerant like main's seed (a 501/`NotImplemented` on the bucket policy is logged, not fatal); its policy still allows `products/*` and `proxy-meshes/*` |
| `seed/catalog.json` | theirs (v2 tree, 114 categories). M8's 77-category variant is superseded; M8's capture mapping is checked against it (section 3, item 3) |

### Shared packages

| File | Resolution |
| --- | --- |
| `packages/scene-schema/src/index.ts` | `RoomDocumentSchema` has `structureOpenings` (main) and `surfaceColors` + its `superRefine` (M8) |
| `packages/scene-engine/src/index.ts` | export lists unioned |
| `packages/scene-engine/src/validation.test.ts` | imports unioned; M8's "captured floor obstacles" and main's "effective anchors" describes both kept (the shared tail of the file closes the last one) |
| `packages/api-client/openapi.json`, `src/schema.d.ts` | generated: theirs taken, then regenerated from the merged API (`openapi:export` + `generate`); `check` is clean |

### Web

| File | Resolution |
| --- | --- |
| `EditorPage.tsx` | main's slim page (`EditorShell`, share dialog, `editorKeydown`) taken; M8's `useEditorDeepLink(designId, loaded)` added |
| `EditorShell.tsx` (no textual conflict, hand-ported) | M8's `EditorAnnouncements`, `CapturedObjectToolbar`, `replaceTarget`-driven `CatalogSheet` (`branch` from the captured object's category, `allowsAnchor` from its effective anchor) |
| `editorShortcuts.ts` (hand-ported) | M8's drag Escape cancel, `handleCapturedKey`, Escape with a selected captured object; all behind main's read-only/picker/delete guards |
| `editor.store.ts` (20 hunks) | main's store is the base (placement results `{ ok, reason }`, surface pick, recess, catalog branch/session, structure moves). Added from M8: captured selection/edit/replace actions, `replaceTarget` instead of `replaceItemId` (catalog branch/session reset kept for both kinds), `activeOpeningId`, `dragPointerId` + pointer-owned drag + `cancelDrag`, `setDragging(…, pointerId)` merged with main's drag spots/notice, undo/redo and `setRoom` selection repair, `removeItem` unlinks `replacedByItemId` inside main's guest-aware removal. Main's `addItem` placement (wall mount refusal, default mount height) was kept: an auto-merge had silently swapped its item construction for M8's `buildPlacedItem`, which I reverted. `buildPlacedItem` is used only by `replaceCaptured` (it now takes `isHeightAdjustable` from scene-engine) |
| `sheets/CatalogSheet.tsx` | main's branch/navigation/mountable version; M8's `replaceTarget` (item or captured), captured quota and re-check after the product fetch, `capturedSurfaceNote`, `replaceCaptured` |
| `sheets/StyleSheets.tsx`, `StructuresTab.tsx` | imports unioned; the openings save sends M8's `baseUpdatedAt` together with main's `structureOpenings` split |
| `chrome/EditorMenu.tsx` | main's room-name field/status and Share item kept; M8's `HiddenCapturedList` and menu trigger marker added |
| `FloorPlanView.tsx`, `three/Viewport.tsx` | both state selectors; captured meshes get `editable`, lighting handle keeps main's `!readOnly`, click-to-deselect covers both selection kinds and read-only |
| `three/PlacedItemMesh.tsx` | the draggable toolbar shell is M8's shared `FloatingSelectionToolbar` (44 px grip); main's new buttons (lit/glow bulb, spot recess, mount switch, surface re-pick) are its children. `ModelErrorBoundary` lives in M8's own file (`RoomShell` import updated). Pointer-up combines main's wall snap on drop with M8's pointer ownership |
| `pages/admin/AdminPlacementPage.tsx`, `AdminProxyMeshesPage.tsx` | theirs (`isLeaf` from the API) |
| `i18n/locales/{en,tr}.json` (web, mobile) | 3-way JSON merge against the real base, no conflicts and no duplicate keys (mobile also cross-checked against the textual merge) |

### Mobile

| File | Resolution |
| --- | --- |
| `capture.tsx` | M8 consent flow (versions, update-required, re-consent notice) on M7-05's live-region error (`ErrorText`, no toast/`pendingAnnounce`) and the start button's `consentHint` |
| `capture-review.tsx` | M8 level/colour/structures card; M7-05's hidden canvas wrapper; document build keeps M8's `raisedAreas` and the derived `ceilingAreas` |
| `scan-summary.tsx` | M8's room-check card, plan scroll targets and building-parts count; M7-05's `maxFontSizeMultiplier` and hidden plan (an inner wrapper, so the `scan-summary-plan` test id stays queryable) |
| `ui/ListRow.tsx` | M8 `subtitle` (multi-line) + M7-05 `meta`, `metaIsDecorative`, `accessibilityState`; label is "title. subtitle, meta" (label-in-name) |
| `RoomCaptureHost.swift` | M7's VoiceOver announcement posted right after the processing status text, then M8's DEBUG detector branch / frozen live room (compile not verified, see section 6) |
| `i18n/locales/{en,tr}.json` | M8 `roomCheck` + M7/main `credits` and the rest |
| tests | `captureV2Contract.test.ts`: M7's extracted `helpers/captureV2Whitelist.ts` now carries M8's probe/marks checks; `captureFlow.test.tsx` and the new M7 accessibility tests appended after M8's last test (the settings consent row test now expects "..., Withdraw" in the name, label-in-name); `rawScans.test.tsx` uses M8's looser consent-row regex; `ar.test.tsx` has main's required asset fields; `e2e/web/capture.spec.ts` uses `testInfo.outputPath` |
| `docs/tasks/mobile/M8-qa-status.md` (add/add) | M8's file kept under its name; M7's file (M8-18e ML status) preserved verbatim as `docs/tasks/mobile/M8-18e-qa-status.md` |

## 3. Fixes after the merge (real breakages)

1. `apps/web/src/editor/buildPlacedItem.ts` imported `./heightRules`, which main moved into scene-engine (`isHeightAdjustable({ ...product, anchor })`).
2. The editor store and `Draggable`: main's `addItem` regression described above; `Draggable.ui.test.tsx` mocks `useFrame` (main's `Draggable` uses it) and
   its ceiling case follows the new behaviour (ray through the grabbed height, 0.1 m grab offset, footprint kept inside the polygon, dropped-ceiling
   area at 3.5-4.5 m).
3. `CAPTURE_CATEGORY_SLUG` (scene-schema) pointed at two categories that catalogue v2 retires: `tables` -> `masa-sandalye` is now `masalar`,
   `office` -> `calisma-odasi` is now `ofis`. Every mapped slug now exists in the canonical seed (`capture-categories.spec.ts` checks it); a replacement
   started from a scanned table or office item would otherwise have opened an unknown branch. (`RETIRED_CATEGORY_SUCCESSORS` maps `calisma-odasi` to the desk
   leaf for products; for the generic "office" capture group the top-level `ofis` is the closer parent.) Accepted by the coordinator.
4. Tests that assumed M8-only behaviour and were adapted to main's: `CatalogSheet.test.tsx`/`editor.store.test.ts` (`replaceTarget`),
   `capturedEdits.ui.test.tsx` (`branch`/`allowsAnchor` props; an unknown start branch keeps its query scope, as on main), `RoomGeometryGuards.test.tsx` (the
   openings tab now also lists door/window products on mount, so only `/rooms/*` calls follow the scripted queue), `recessGateOff.test.ts` (fixture lacked the
   required `category` of a captured object), `capture-categories.spec.ts` / `capture-categories.e2e.ts` (the old M8 tree/rule parity is replaced by the
   mapped-slug check; the migration SQL parity and idempotency tests stay).
5. Capture API contract: M7's integration made `POST /rooms/capture` reject an opening that carries an `id` (`CaptureOpeningInputDto`). M8's tree has the
   opposite, deliberate rule with its own test ("an opening may carry an id since PR #19; a new capture room never adopts it", `buildOpenings` regenerates
   every id). The two contracts cannot both hold; I kept M8's (DTO back to `OpeningInputDto`, OpenAPI and client regenerated, commit `bc1c298`).
   Capture objects still reject client ids. Confirmed by the coordinator. `buildOpenings` only keeps a client id that names an opening already on the same room, and a new capture room has none, so the id is regenerated and never trusted; `capture.e2e.ts` now also asserts that no `room_openings` row (and not the document) keeps `client`, and that the id of an existing opening of the same user is not adopted (the first room keeps its opening, no key collision).
6. Lint: `eslint .` failed on 150+ errors in the standalone Node scripts `tools/catalog-assets/*.mjs` (M8 content, no workspace). Scoped override in
   `eslint.config.mjs` for that folder only (Node globals; unused-vars, `no-empty`, `preserve-caught-error` off there).
7. Dev seed bucket policy: see the `seed/catalog.ts` row (shared, R2-tolerant `ensureBucket`).
8. Migration data parity: new migration `20261029100000_capture_rules_align_v2` and runner scenario S6 (section 0).

## 3b. Fixes after the independent review (`INTEG-M8-review.md`, CHANGES REQUIRED)

1. **Replacing a scanned item (must-fix).** `replaceCaptured` required `product.anchorType === effectiveAnchor(object)`, while the catalogue offers
   products by main's `allowsAnchor`. It now uses `allowedAnchorsOf(product).includes(anchor)` like main's `replaceItem`, and builds the item with the
   scanned anchor (`buildPlacedItem(room, scene, { ...product, anchorType: anchor }, pose)`). A new pure function `capturedReplaceRefusal` (editor.store)
   returns the reason as a translation key, in this order: not replaceable `common.error`, no model `editor.no3dModel`, bundle
   `editor.surface.bundleRefused`, anchor not allowed `editor.replaceAnchorRefused`, quota `editor.placementLimit`, wall-mount `editor.mount.*`.
   `CatalogSheet` shows that reason instead of the generic `common.error`.
2. **Wall-mount rules on replacement.** For a WALL scan `capturedReplaceRefusal` calls `wallMountRefusal` with the product as is, like `addItem`
   (`noWall` for a product wider than every wall: same reason as `addItem`) and like main's mount switch (`tooDeep`, `tooTall`, `needsVariant`). Consequence
   worth knowing: a SURFACE-default *televizyon* product replacing a wall-mounted TV scan is refused with `editor.mount.needsVariant` (owner decision 2 of
   CV2-12: a television with a visible stand is never hung without a stand-less variant); other categories with the same anchor shape (the test uses `tablo`)
   replace fine. Tests in `editor.store.test.ts`: SURFACE-default product replaces a WALL scan (item anchor WALL, wall index set); anchor/quota/bundle/model/gone
   reasons; `noWall` equals `addItem`'s reason; `tooDeep`; `needsVariant`. `capturedEdits.ui.test.tsx` now expects the distinct anchor notice.
3. **Design-share copies of a CAPTURE room.** A copy keeps `source = CAPTURE` but has no scanned objects and no capture status, so its first geometry edit
   queued capture checks (and could raise a "check" badge). `RoomsService.update` now only treats a CAPTURE room as checkable when it has a capture status
   (every room created by `createCapture` has one from the start) or still holds scanned objects. Trade-off: a pre-M8 scan with no status and no scanned
   objects is no longer re-checked on edit. Unit tests in `rooms.service.spec.ts` (copy: no job, no PENDING; pre-M8 scan with objects: still checked); the
   shared `record` fixture of that spec now models a normal M8 capture room (`VALIDATED`).
4. Formatting slip in `capture.e2e.ts` fixed by hand (only those lines, not the whole file).

## 3c. CI failure on PR #31: `structure-openings.e2e` "prices a vendor paint on an interior wall" (expected 200, got 422)

Run 40833545735, job 123313428332: 395 passed, 1 failed, 1 skipped. Not reproducible locally in the first runs, then reproduced and explained:

- **Root cause: the test picked its paint product with an unordered `findFirstOrThrow`.** The seed holds six ACTIVE SURFACE products with a WALL target; one of them
  (`surface-demo-wallpaper`, "Adacayi duvar kagidi") belongs to a vendor whose status is PENDING. The design save (`designs.service.ts`, `SURFACE_PRODUCT_INVALID`)
  correctly refuses any surface product whose vendor is not APPROVED. Which row `findFirst` returns is the heap order, and that changes with the
  order and the updates of the other e2e files (CI ran this file after `surface-parity`, `catalog-surfaces`, `surface-support`, ...; a local run with a warm vitest
  duration cache ran it in another order). Forcing the wallpaper into the lookup reproduces exactly `expected 200, got 422` locally.
- It is not caused by the M8 alignment migration, the spec-integrity rules or the seeded placement rules: the 422 comes from the vendor-status rule in the design save, the
  paint product is valid, and the interior-wall pricing itself works (the test passes with a publishable product in any order).
- **Fix (the test's selection was wrong, its expectations are unchanged).** The lookup now asks for a publishable product (ACTIVE, not deleted, not taken down, vendor APPROVED)
  with `orderBy: { slug: 'asc' }`, for the paint and for the floor-only product (so the expected 422 can only come from the missing WALL target, not from an unapproved vendor).
  The same unordered pattern does not occur in any other e2e file. This is a latent flake that also exists on main; it surfaced here because the larger suite changes the file order.
- Re-run the CI way (fresh scratch database, `db:deploy`, `seed`, worker, vitest duration cache removed, `CI=true`, `pnpm --filter @keyif/api test:e2e`): 45 files, 396 passed, 1 skipped.

## 4. Commands and results

Environment: scratch databases `keyif_integ_m8*` in `keyif-postgres-1` (role keyif), Redis DB 14, bucket `keyif-integ-m8` in `keyif-s3-1`, `.env` written
from the CI step with those values (API 3141 / web 5311 only configured; the e2e suites listen on an ephemeral port). Node v24.19.0, pnpm 12.3.4 (CI: Node 22).

| Step (as in `.github/workflows/ci.yml`) | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | ok (lockfile auto-merged cleanly) |
| `.env.example` covers the CI env keys | ok (0 missing) |
| `pnpm --filter './packages/*' build`, `pnpm db:generate` | ok |
| `pnpm build` (all workspaces) | exit 0 |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0 |
| `pnpm typecheck` (all workspaces, web incl. e2e config) | exit 0 |
| `pnpm test` (unit) | exit 0 (re-run after the review fixes). api-client 13, scene-schema 137 (9 files), scene-engine 622 (36), catalog-manifest 255 (+4 skipped), api 464 (44 files), web 940 (+1 skipped, 92 files), worker 397 (+3 skipped, 32 files + 1 skipped file), mobile jest 1173 (+1 todo, 80 suites); jobs has no tests |
| `CHAIN_BASE_REF=integrate/mobile-m7 pnpm --filter @keyif/api test:migration-chain` (also with `origin/main`) | S1 empty to head PASS (42), S3 row-level contract PASS (35), S2 base to head PASS (37 to 42, resp. 36 to 42; fixtures unchanged), **S6 data parity PASS (207 rows identical)**, S2b SKIP (retired), S4 drift PASS, S5 base migrations immutable PASS (37, resp. 36 untouched) |
| `pnpm db:deploy` on `keyif_integ_m8_e2e` | all 42 applied |
| `pnpm --filter @keyif/api-client check` | clean (after the DTO commit) |
| `pnpm seed` | ok (114 categories, 45 products, 40 3D assets, 85 S3 objects, 6 room templates) |
| `pnpm --filter @keyif/worker dev` in the background + `pnpm --filter @keyif/api test:e2e` | 45 files, 396 passed, 1 skipped (the `TRUNCATE categories` case, which only runs on `keyif_mobile_e2e`), after the alignment migration, the two new opening-id assertions and the review fixes (run again after them). Earlier runs: the recess suites refuse a database not ending in `_e2e` (so the e2e database is `keyif_integ_m8_e2e`), and two real failures (`capture.e2e` client opening id, `capture-categories.e2e` old tree), both fixed above |
| mobile bundle: `. apps/mobile/.env.example; expo export --platform all` | ios (hbc 10 MB), android (hbc 10 MB), web (7.1 MB) exported |

## 5. Migration order check

- `apps/api/prisma/migrations`: 42 directories = M7 integration's 37 + M8's `20261011120000_consent_text_version` (`user_consents.text_version`),
  `20261013150000_capture_categories`, `20261013200000_proxy_capture_keys` (`proxy_mesh_templates.capture_keys`),
  `20261017120000_room_capture_validation` (`RoomCaptureStatus`, `rooms.capture_status`, `rooms.capture_report`) + the new
  `20261029100000_capture_rules_align_v2` (data only, section 0). `usdz_source_format` is shared (M7 = M8 text). `schema.prisma` merged without
  conflict and equals the migrations (S4).
- Empty to head: chain S1 and `pnpm db:deploy` on a fresh database, 42 of 42, `migrate status` clean.
- Restored database at M7 state to head (re-run after adding the new migration): scratch database migrated with the 37 migrations of
  `integrate/mobile-m7` (`git archive`), `pg_dump -Fc`, dropped, recreated, `pg_restore`; `prisma migrate status` against the merged tree listed
  exactly the four M8 migrations plus `20261029100000_capture_rules_align_v2` as pending; `migrate deploy` applied them, `migrate status` "Database
  schema is up to date", 42 of 42 finished, `migrate diff --from-config-datasource --to-schema` "No difference detected".
  `pg_dump -s` of the first (41-migration) run differed from a fresh deploy in one line only: the parenthesisation of the `surface_spec_ranges` CHECK
  (pg_restore re-parses the expression; same logic).
- Data: a full-row comparison of `categories` and `category_placement_rules` (207 rows) between the restored and upgraded database and a database deployed
  from empty is now identical. A database that had already applied the 41 migrations (dev) gets the same result when only the new migration is
  deployed on top. The new migration reports `UPDATE 0` on an already aligned database.
- Drift (S4) clean, immutability (S5) clean: no existing migration was edited.
- Not done: `prisma migrate dev` on a database at M7 state would flag the out-of-order M8 migrations (and the out-of-order USDZ one from M7); dev only.

## 6. Not verified / open risks

- Web Playwright e2e (`apps/web/e2e`, `apps/mobile/e2e/web`), mobile native builds, Maestro and k6 are not part of CI and were not run. The mobile native
  modules (RoomPlan capture, Object Capture, AR Quick Look) were not built; `RoomCaptureHost.swift` was merged by hand (one hunk) and never compiled.
  The Swift detector guard script/test (`DetectorReleaseGuard.sh`, Python test) were not run.
- Finding 3 of the review (M8-20 against real live data, not only a migrations-only base) is handled by the coordinator as a rehearsal on a restored backup.
- Editor behaviour of the combination (captured objects with main's surface pick, recess, shared read-only view, structure moves) is covered only by unit
  tests; nobody opened the merged editor in a browser. Replacing a captured object places the new item with M8's `buildPlacedItem` (the scan's own pose and height) but is now
  gated by main's wall-mount refusal; main's default wall-mount height from `addItem` is not applied.
- Shared designs: `copyDocument` empties `capturedObjects` while the design scene keeps its `capturedEdits`; M8 loads stale edit links gracefully (its tests),
  but a copied design's edits point at objects that no longer exist. Not exercised end to end.
- `usdz-backfill.ts` and the other M7 notes of `INTEG-M7-review.md` (findings 2-6) apply unchanged.
- `ml/` and `tools/catalog-assets/*.py` (Python) were not run; the `.mjs` tests in `tools/catalog-assets` are linted but not executed. Blender-backed paths
  (USDZ, `usdz.integration.test.ts`) are skipped without Blender.
- The scratch e2e run does not compare the worker log with a run on plain main.
- Format check (`prettier --check`) is not part of CI and was not run.

### Files worth knowing about (nothing blocking)

- No raw scans, training frames, videos, model weights or ai-server data are in M8's diff. Binary additions are `seed/proxy-meshes/*.glb` (34 Kenney CC0
  templates, sources in `seed/proxy-meshes/sources.json`, licences in `seed/assets/LICENSES.md`) and the A-track evidence docs under `docs/tasks`.
- `apps/mobile/src/capture/__fixtures__/field/*.json` (from M7, not M8) are two real floor plans of the owner's home, committed with the owner's consent
  (see their README); `docs/tasks/mobile/M8-18*` carry the ai-server addresses already noted in `INTEG-M7-review.md` finding 4.

## 7. Cleanup

Scratch databases (`keyif_integ_m8`, `_e2e`, `_base`, `_fresh`, `_m7ref`; re-created for the second round and removed again), Redis DB 14, bucket `keyif-integ-m8` and the background worker were removed at the end
of the run; the worktree `wt-m8` stays for review. The `chain_*` databases are dropped by the runner itself.
