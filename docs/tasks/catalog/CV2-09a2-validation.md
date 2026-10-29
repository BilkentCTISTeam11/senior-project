# CV2-09a2 implementation validation

Implementation: Claude (Sonnet 5.5 sub-agent), 2026-10-27, branch `feature/catalog-v2`, base `c00a2e1` (CV2-09a1).
Binding spec: [CV2-09a2](CV2-09a2-recess-engine.md) with owner decisions D1-D8, E1, E2, split review S-01..S-09 and the
09a1 review carry-overs (web `dimsOf` in the parity matrix, one shared server/web dims mapper, one place for the `recess`
map, consumers read only `currentValidatedAsset` and the resolved fields, `recessCutoutsByHost`/`RecessCutout` owned here).
No commit, push, stash, migration, seed, deploy or new dependency. `PlacedItemSchema` and `SCHEMA_VERSION` are untouched
(`packages/scene-schema` and `surfaceBindings.ts`/`surfaceSupport.ts` have an empty diff). No docs outside this file were edited.

## What was implemented

**Engine** (`packages/scene-engine/src`)
- `recessPlacement.ts` (new): constants (`RECESS_MARGIN` 0.03, `RECESS_CLEARANCE` 0.02, `RECESS_INSET` 0.015,
  `RECESS_BAND` 0.001, `RECESS_MAX_CUTOUTS` 4, `RECESS_OVERLAP_EPSILON` 1e-7); `RECESS_ISSUE_REASONS` (the nine new
  `details.reason` strings, no new `IssueCode`); `RecessCutout`; `isRecessGuest`, `isRecessWallHost`; `recessGeometry`
  (pure core: original-root support, 3 cm margin on all four root-local edges, 2 cm clearance, `baseY = topY - depth`,
  cutout, `cutout-size`); `recessMaskContainsPoint` (inclusive on every face, defined once); `recessFootprintsOverlap`
  (SAT at 1e-7); `recessCutoutsByHost` (first four by ascending guest id, shuffle-independent, `overflow`);
  `recessOverflowOf` (the `cutout-limit` itemIds source); `recessPlacement` (candidate query on the proposed scene:
  graph canonicalised by unique id, wall/capability, geometry, cap, pair overlap; moving within one host never counts).
- `productDims.ts` (new): the one mapper `productDimsOf` (server `catalogFor` and web `dimsOf` both call it),
  `recessRootGeometryOf` (the per-query strict-current root override, never merged into the shared dims map),
  `recessFieldsOf` (the `recess` map slice is derived from the dims entry, mapped in one place).
- `validation.ts`: `ProductDims` gains `acceptsRecessed`, `resolvedRecessDepth`, `recessShape`, `recessPlacementReason`,
  `recessEligible`, `recessAssetId`, `recessAssetVersion` (all optional, default false/0/null); `ValidationOptions.recessRootGeometry`.
  Recessed SURFACE guest: wall kitchen/vanity root -> `recess-wall-host`; no `acceptsRecessed` -> `SURFACE_HOST_NO_LONGER_ALLOWED`
  WARNING only for the unchanged saved tuple, else `recess-host-disabled`; `carriesItems` is not required; geometry reasons;
  `base-height` against the derived base (tolerance 0.01 + 1e-7, the existing constants). A SURFACE guest with a
  `recessPlacementReason` gets that BLOCK (`recess-depth`/`recess-shape`). After the loop: one host-level `cutout-limit`
  BLOCK (host + all positive-depth children, ascending id); two recessed guests that intersect give one `recess-overlap`
  BLOCK and never the legacy `ITEM_OVERLAP`; ordinary-over-recessed and ordinary/ordinary keep the single legacy WARNING.
  Gate off nothing new is reachable (`isRecessGuest` is false, reason is null).
- `surfacePlacement.ts`: `surfaceGuestBase(topY, depth = 0)`; `surfaceSpot` and `clampSurfaceGuest` are recess-aware
  from the guest dims (base at `baseY`; 3 cm margin instead of the 2 cm overhang).
- `index.ts` exports both new modules. `surfaceHostOf`/`surfaceItemIndex` are unchanged and every new relation goes through them.

**API**: `DesignsService.catalogFor` builds `dims` with `productDimsOf` (strict-current row is both geometry and recess
source) and derives the existing `recess` map from the same entry. `validateScene` now receives the resolved fields.

**Web**: `dimsOf` is `productDimsOf` (exported); new `recessRootGeometryMapOf`; `validateEditorScene` (exported) passes it as
`recessRootGeometry`. Nothing else in the store changed (picker, notices, resnap are 09b1).

**Fixtures**: `apps/worker/scripts/genRecessFixtures.ts` generates `fixtures/recess-support.json` with the production
worker raster (`computeHeightMap`): `counter`, `counter-lipped`, `counter-precut` (real null cells), `counter-two-heights`.

## Verification (exact)

| Check | Result |
| --- | --- |
| `pnpm build` | exit 0 (all packages, web bundle) |
| `pnpm typecheck` | all 9 packages Done, no errors |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0, no output |
| scene-engine `vitest run` | 25 files, **424 passed** (was 370: +54) |
| api `vitest run` | **426 passed** (was 420) |
| web `vitest run` | 46 files, **403 passed** (was 391: +12) |
| worker `vitest run` | **174 passed** (was 172: +2) |
| mobile (jest) | 40 suites, **473 passed** (unchanged) |
| scene-schema 16, catalog-manifest 182, jobs 13 | all passed (unchanged) |
| API e2e, `keyif_catalog_e2e` / Redis DB 6 / `RATE_LIMIT_ENABLED=false`: rooms, catalog-placement, catalog, catalog-bundle, recess-placement, recess-gate-on, recess-metadata, **recess-engine (new, gate on, 6)**, **recess-engine-gate-off (new, 2)**, admin-object-products, tenancy | 11 files, **88 tests passed** |
| `surface-support.e2e` via its own reviewed config, same DB/Redis | 1 file, 1 test passed |
| Leftover rows of the new e2e (`cv2-09a2*` users/products/categories/rooms/designs) after the run | 0 in each table |

Databases touched: only `keyif_catalog_e2e` (read/insert/delete of the run's own stamped rows; the existing approved vendor is a
read-only FK reference). No migration was needed or run. `keyif_catalog` dev DB, API 3100, web 5273, tmux and other worktrees untouched.
The e2e app listens on an ephemeral port in process (the 3101/5274 harness was not needed).

**Gate off is byte-identical (S-01).** Besides the unit/e2e gate-off tests, a throwaway differential harness
(`.../scratchpad/gate-off-compare.ts`, not committed) ran the `HEAD` copy of `packages/scene-engine/src` against the new
`validateScene` on 20 000 seeded random scenes (hosts FLOOR/WALL, guests with missing/nested/duplicate parents, taps, floor/wall/
ceiling items, saved bindings on and off, 67 951 issues in total): old dims without recess fields vs new dims with populated but
inert metadata (acceptsRecessed true, shape, asset ids, resolved 0/false/null): **0 differences** in `JSON.stringify(result)`.
Mutation checks on the engine constants (margin, SAT epsilon, id sort, clearance, inset, cap, wall non-hosts, footprint ->
margin mapping) each made at least one test fail, so the thresholds are really pinned.

## Tests added or changed

- `recessPlacement.test.ts` (25): descriptor values; bounds vs map top; 6 mm lip; pre-cut hole; uneven; invalid map falls back;
  exactly 3 cm on all four edges (root and guest rotated, root rotated), just-failing 1e-6; all four wall normals; raised floor;
  exact 2 cm clearance; degenerate cutout; mask boundary tests; feed shuffle independence, five children = four cutouts +
  `overflow`, matches `cutout-limit` itemIds; stored-base fallback; root override; unknown/duplicate IDs and products,
  nested/cyclic/CEILING/SURFACE roots, cloned references and unchanged `surfaceHostOf`; candidate host rules; touching vs
  micro-overlap (5e-8 allowed, 2e-7 blocked); fifth opening incl. a lower-UUID candidate and same-host move; reparent.
- `recessValidation.test.ts` (20): gate-off byte identity (5 scenes), FLOOR cooker with authored depth is ordinary,
  base-height 1 cm +/- (incl. NaN, raised floor), margin/clearance/cutout-size, hole/uneven, recess-depth/shape and the rounded-corner
  fixture, no-current ordinary sink gets legacy `base-height`, capability/carriesItems independence, wall units, downgrade warning vs
  changed tuple vs no geometry exemption, overlap BLOCK without warning, tap-over-opening exactly one WARNING, ordinary/ordinary
  preserved, saved overflow once with host + all five in ascending order (also reversed order), graph strictness.
- `productDims.test.ts` (5): mapper defaults and sources; S-04 override test (shared dims keep today's geometry, override carries the
  strict-current one); server-shaped vs web-shaped parity of `validateScene` output and cutout feed (identical JSON), and the
  no-current root case (identical with the override, different without it).
- `surfacePlacement.test.ts` (+4): base policy, spot at `baseY`, no spot when the margin cannot be kept, 3 cm clamp vs 2 cm overhang.
- `recess-gate.spec.ts` (API): the S-02 matrix now has a **web `dimsOf` column** and a second matrix proving server and web dims
  give identical `validateScene` output for a saved sink at `baseY` (current/newest-only/none x default null/positive); the 09a1
  test "dims identical to a product without recess metadata" was rewritten (see deviation 5).
- `editor.recess.test.ts` (web, 12): the matrix through the real `dimsOf`; no raw/non-current reads; S-04 override; the editor
  validator entry gives server verdicts for saved sinks (current at baseY clean, ordinary top blocked, gate-off triple ordinary,
  no-current legacy base-height, no-current root uses listing geometry).
- Worker `recess-fixtures.test.ts` (2): the checked-in map regenerates byte for byte; the lip, the null cells and the two heights
  are really present after rasterization.
- API e2e `recess-engine.e2e.ts` (6, gate on, real HTTP check/save/load with the real raster map) and
  `recess-engine-gate-off.e2e.ts` (2), helper `test/helpers/recess-fixture.ts`.

## Deviations from the spec, with reasons

1. **`recessCutoutsByHost(scene, dimsById, polygon, rootGeometry?)`** instead of `(scene, dimsById)`. The `topY` band and a WALL
   root's rotation come from the root's support, which needs the room's floor polygon (the same convention as `recessPlacement`,
   `footprintOf`, `surfaceSpot`). Without it a WALL root or a root on a raised floor could not match validation. 09b1's
   `recessSelectors.ts` passes `room.floorPolygon`. When support fails for a child, the feed uses the stored base (`topY = y + depth`)
   so the hole still follows the model that is drawn; a child whose inset extent is not positive yields no cutout.
2. **`recessPlacement(scene, products, guest, candidateHost, polygon, rootGeometry?)`**: `candidateHost` is only an id carrier. The
   root is looked up by unique id in `scene.items` and the scene's copy decides its pose (the spec's "canonicalise by unique ID").
   It returns support/graph reasons in addition to the nine new ones, plus `not-recessed` (ordinary guest: use the ordinary path).
3. **New files outside the spec's list** (all needed by the carry-overs or the tests): `productDims.ts` (+ test), `recessTestKit.ts`
   (shared fixtures, not exported from the package), `apps/worker/scripts/genRecessFixtures.ts` + `recess-fixtures.test.ts`
   (the spec's `recess-support.json` must be worker-rasterized), `editor.recess.test.ts`, the API e2e files and helper.
   `apps/web/src/editor/editor.store.ts` is touched minimally (spec says 09b1 owns store wiring) because the carry-over requires the web
   `dimsOf` in the parity matrix and one shared mapper; `dimsOf` and `validateEditorScene` became `export`.
4. **A recessed guest that overhangs the root reports `recess-margin`, not `footprint`**: the ordinary 2 cm overhang allowance does not
   apply, and "spanning units" is listed under `recess-margin` in the spec table. The other support reasons (`geometry`, `no-support`,
   `hole`, `uneven`) keep their meaning.
5. **The 09a1 test "ProductDims and validateScene identical with gate on" in `recess-gate.spec.ts` could not stay** (it asserted that
   09a2 does not read the metadata). It now asserts: gate off, existing dims fields untouched, the triple is 0/false/null and
   `validateScene` JSON is identical; gate on, the resolved depth reaches the validator (a sink at the ordinary top becomes `base-height`).
6. **Mixed pairs (ordinary guest vs recessed guest) use the legacy full-footprint test** (one WARNING, `details.kind=surface-guests`).
   The inset opening is contained in the footprint, so any overlap with the opening is also a footprint overlap; the only difference
   from "opening only" is that an ordinary item touching just the 1.5 cm rim also warns, which matches today's behaviour. If the
   product wants opening-only warnings that is a one-line change in the pair loop.
7. **Check order**: wall-host (always BLOCK, no warning exemption) before capability; geometry always runs even when the host is
   disabled; `recess-depth`/`recess-shape` BLOCK is emitted only when the host relation resolved and in addition to (not instead of)
   the ordinary support checks, so an unusable request that also stands at the wrong height shows both reasons.
8. **`cutout-limit` counts positive-depth children by the strict host relation only**, independent of capability or other BLOCKs on
   them, so the validator itemIds and the renderer feed (`overflow`) cannot disagree.
9. **`surfaceSpot`/`clampSurfaceGuest` are recess-aware by the guest dims** rather than adding separate `recessSpot`/`recessClamp`
   exports. They do not apply scene-level pair/cap rules (no scene argument); `recessPlacement` is the authorising candidate query.
10. **Fixture bounds**: `supportMap` rejects a map whose max exceeds the bounds height + 1 mm, so each fixture records its own
    measured height (the lip fixture is 0.90625 high; the lip top rasterizes to 0.907).

## Open items and risks for later parts

- **09b1 must make the store resnap recess-aware.** `load` and the drag/commit paths still call `supportGuest` (ordinary support,
  top height). With the gate on and the old store, a saved recessed sink would be resnapped to the ordinary top on load and then
  blocked with `base-height`. This is why the slice must stay gate-off until 09b1+09b2 are deployed (already the release rule).
  The web tests call `validateEditorScene` directly for that reason.
- The candidate query checks the cap before pair overlap, so a fifth overlapping opening reports `cutout-limit`. Not specified;
  trivially reorderable.
- The 3101/5274 isolated real-API harness and any browser/WebGL run were not needed for this slice (pure engine plus HTTP
  validation); independent code/API-security review of this slice has not been run (the spec requires it before the isolated real
  harness).
- No `openapi.json`/api-client change (no DTO changed).

## Review fixes (independent code and API/security reviews, both ACCEPT WITH FIXES)

Reviews: [code](CV2-09a2-review-code.md), [API/security](CV2-09a2-review-api-security.md). Still no commit, push, stash, migration;
databases touched: `keyif_catalog_e2e` only (Redis DB 6). `tools/catalog-cv2`, other worktrees and servers untouched.

| Finding | Fix |
| --- | --- |
| F1 | `productDimsOf` turns a positive resolved depth without an authored RECTANGLE on the strict-current asset (null, ELLIPSE, no asset) into `{0, false, 'recess-shape'}` once, so server and web agree and `validateScene` BLOCKs loudly. Tests in `productDims.test.ts` (2). Gate off stays identical (resolved depth 0). |
| F2 | `recessPlacement.test.ts`: override flips `recessPlacement` clearance/margin/topY; `surfaceSpot` with `withRootGeometry`; `validateScene`, the feed, the candidate query, `recessOverflowOf` and `surfaceSpot` run on deep-frozen dims and override without throwing or changing them (3 tests). |
| F3 | `recessGateOff.test.ts` (3): seeded 300-scene population (raised area, captured object, door + window, FLOOR/WALL hosts incl. kitchen/vanity slugs, flat/holed/uneven/absent maps, duplicate ids, unknown parents/products, saved bindings): inert-populated dims vs pristine dims are byte-identical for `validateScene`; `surfaceSpot`/`clampSurfaceGuest` identical with inert dims; sha256 digest of the ordinary output pinned. The digest `e0b80461...71b6` was computed with the pre-change `HEAD` (c00a2e1) engine and equals the new engine's. Note: the first 20 000-scene loop of the original throwaway harness was dead code (computed and discarded); the reported numbers came from its second loop, and the reviewer re-ran it independently with 76 999 issues and 0 differences. |
| F4 | Descriptor test asserts the literals `0.001`/`0.015`; a constants test pins `RECESS_BAND` 0.001, `RECESS_INSET` 0.015, `RECESS_MARGIN` 0.03, `RECESS_CLEARANCE` 0.02, `RECESS_MAX_CUTOUTS` 4, `RECESS_OVERLAP_EPSILON` 1e-7. |
| F5 | 09a2 spec §2 now states the built signature `recessCutoutsByHost(scene, dimsById, polygon, rootGeometry?)` and `recessPlacement(..., polygon, rootGeometry?)`, plus a new §7 as-built notes; `CV2-09b1-recess-editor.md` §5 lists the five 09b1 duties (selector arguments, recess-aware `supportGuest`, `recessPlacement` after `surfaceSpot`, `withRootGeometry` for `hostDims`, grouped issue UI and lazy override map). |
| F6-F8 | Notes only: per-products memoisation of the override map and grouped stacked-overlap issues are 09b1 duties (spec §5 item 5); the saved-ordinary-sink capability WARNING is D5 and is listed by the preflight (`recess` WARNING rows); `index.ts` exports of `withRootGeometry`/`recessCutoutOf` are accepted as public engine API. |
| R-01 | New read-only `apps/api/prisma/scripts/recessPreflight.ts` (+ `recessPreflight.test.ts`, 5 tests). See "Enable-step checklist" below. |
| R-02 | Over-cap host: no pairwise `recess-overlap` BLOCKs (one `cutout-limit` only; within the cap each pair stays a BLOCK, max 6). The `PLACEMENT_BLOCKED` 400 body is capped by `blockedDetails` in `designs.service.ts`: at most 10 issues (BLOCKs first) plus `issueCount` and `truncated: true`; a refusal with <= 10 issues keeps the old body unchanged. Applied to the response body only: `validateScene` output (and gate-off output) is untouched; the byte-identity tests and all API contract/e2e suites pass. |
| R-03 | The recess capability downgrade WARNING now reads "The saved supporting surface no longer accepts recessed items." with `details.kind = 'recess'` (the ordinary warning text is unchanged). Documented risk: the exemption follows the persistence-only baseline (spec §4/D5), so a crafted PUT can relevel a saved ordinary sink to `baseY` on a root that never accepted recess and get only this WARNING; geometry, margin, depth and cap still apply. The preflight lists these. |
| R-04 | e2e (`recess-engine.e2e.ts`, now 11 tests): injected recess keys (`resolvedRecessDepth`, `recessEligible`, `recessShape`, `rootGeometry`, ...) give an identical verdict, are stripped, and are absent from the reloaded design; `recess-depth` through the real catalogue (raw depth >= bounds height, and no current asset with a positive default); a root without a current asset uses listing geometry (a non-current 1.4 m model is ignored); stale-sink flip: a design stored with the sink at the ordinary top is GET 200 with `base-height`, PUT 400 `PLACEMENT_BLOCKED` until relevelled, then 200; capped 400 body. `recess-shape` is not reachable through the DB (CHECK `assets_3d_recess_positive_shape_check` forbids positive depth without RECTANGLE), so it stays unit-tested (`productDims.test.ts`, `recessValidation.test.ts`). `recess-wall-host`, `recess-clearance`, `cutout-size` remain engine-unit tests. |
| R-05 | `createRecessWorld` registers cleanup incrementally and runs it (then rethrows) on any setup failure; `assertE2eDatabase` refuses unless the `DATABASE_URL` database name ends in `_e2e` (checked by hand: accepts `keyif_catalog_e2e`, refuses `keyif_catalog`). Comment: Redis refresh-token keys in DB 6 are not cleaned (harmless) and the helper needs one existing APPROVED vendor as a read-only FK reference. |
| R-06 | Note: `catalogFor` has no status or vendor filter, so an authenticated user who knows a product id can read `recess-depth`/`recess-shape` diagnostics for it on `/check` (ids are UUIDv7; geometry reasons already leak the same way). Filtering by public status is a later, separate hardening. |
| R-07 | Note: wall-host exclusion is slug-based (`mutfak-dolabi`, `lavabo-dolabi`); a category rename silently re-admits wall units (09d slug-rename safety; a seed test pinning the slugs is advisable). Cap is checked before overlap in the candidate query (no security effect). |

### Stale saved sinks are save-blockers (restated for the enable step)

Turning `RECESS_ENABLED` on makes every stored design with an ordinary-top sink on a product that now resolves a positive depth return the
`base-height` BLOCK on get/check/save. GET stays readable with the issue; every PUT of that design (also an autosave that touches an
unrelated item, and an old client's autosave) returns 400 `PLACEMENT_BLOCKED` until the sink is relevelled in a recess-aware editor (09b1 load
resnap). An ordinary SURFACE guest of a product with a positive category default and no current asset gets `recess-depth` with no warning
exemption. This is accepted (D5, index §1) and is why the gate flips only after 09b1+09b2 are deployed.

### Enable-step checklist (before `RECESS_ENABLED=true` in an environment)

1. 09b1 and 09b2 deployed there; owner's go for the gate (and a backup if recess metadata is written in the same step).
2. Run the read-only dry run against the target database (a restored snapshot or the target itself; it only issues `findMany` on rooms, designs and
   products and refuses every other access):
   `DATABASE_URL=<target> pnpm --filter @keyif/api exec tsx prisma/scripts/recessPreflight.ts [--json] [--limit N]`.
   It prints the target database name first, then per label the number of new results the gate would add (gate-off vs gate-on `validateScene` over
   every non-deleted design with a SURFACE item): `BLOCK ANCHOR_SURFACE base-height`, `recess-*`, `cutout-limit`, and
   `WARNING SURFACE_HOST_NO_LONGER_ALLOWED recess` (saved sinks on roots that do not accept recess, D5).
3. Record the counts in the enable-step note and decide per design owner communication (no automatic rewrite exists).
4. Smoke run for this slice: `keyif_catalog_e2e` only: `designs read: 57, with new issues when the gate is on: 0, skipped: 0` (the e2e DB holds no recessed sinks).

### Results after the review fixes

| Check | Result |
| --- | --- |
| `pnpm build` | exit 0 |
| `pnpm typecheck` | exit 0 (all packages) |
| `pnpm lint` | exit 0, no output |
| scene-engine | 27 files, **435 passed** (424 before; +11: gate-off 3, frozen/override 3, F1 2, constants 1, over-cap 1, R-03 1) |
| api | **431 passed** (426 before; +5 preflight). `recess-gate.spec.ts` unchanged and green |
| web | **403 passed** |
| worker | **174 passed** |
| mobile | **473 passed** |
| scene-schema / catalog-manifest | 16 / 182 passed |
| API e2e on `keyif_catalog_e2e`, Redis DB 6, `RATE_LIMIT_ENABLED=false` (rooms, catalog-placement, catalog, catalog-bundle, recess-placement, recess-gate-on, recess-metadata, recess-engine (11), recess-engine-gate-off (2), admin-object-products, tenancy) | 11 files, **93 passed** (88 before; +5 R-04/R-02 tests) |
| `surface-support.e2e` via `vitest.surface-support.config.ts` | 1 passed |
| `cv2-09a2*` leftover rows (users, products, categories, rooms, designs) | 0 in each |
| Scratch file `src/recessGateOff.test.dbg.test.ts` and `.tmp-old` | deleted |

Exact e2e command (derives the e2e URL from `.env`, never prints the password; the helper additionally refuses a non-`_e2e` database):

```
cd apps/api
export DATABASE_URL="$(grep ^DATABASE_URL ../../.env | cut -d= -f2- | sed 's/keyif_catalog?/keyif_catalog_e2e?/')" \
  REDIS_URL=redis://localhost:6379/6 RATE_LIMIT_ENABLED=false
npx vitest run --config vitest.e2e.config.ts test/recess-engine.e2e.ts test/recess-engine-gate-off.e2e.ts   # plus the files listed above
```
