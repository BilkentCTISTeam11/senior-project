# CV2-03r — Rebase the surface/product-kind work onto Dilara's merged PR #25 model

ClickUp `z8tj1hpghm` (and `z8tj1hpghn` for the opening overlap). Status: SPEC, owner approved option A on 2026-10-28
(layer on top of #25, do not duplicate it). No code, DB write, commit or deploy was done to write this. Facts were read from
`origin/main` (2a1cf80: #25 c6a34af, #26), `feature/catalog-v2-next` (3f07f85), the local `keyif_catalog*` databases
(read-only counts) and one throwaway scratch DB (proof in section 4.4). Supersedes the DDL and the vendor/admin surface routes of
[03a](CV2-03a-kind-foundation.md) and [03c](CV2-03c-surface-admission.md); their validation docs stay as history.

## 1. The collision (verified)

- Main migration `20261011173430_surface_and_opening_products` (on main, NOT on live; live's last migration is 20261006190000) creates
  enums `ProductKind`, `SurfaceTarget`, `SurfacePriceUnit`, `OpeningProductType`, `OpeningOperation`, column `products.kind`, tables
  `product_surface_specs` and `product_opening_specs`. `20261011173407_design_sharing` and `20261026192410_review_moderation_gaps` (#26) follow.
- Ours: `20261023080000_product_kind_foundation` (03a) and `20261027213000_surface_draft_admission` (03c) re-create `ProductKind`, `kind` and
  `SurfaceTarget`, a closed publication gate, a parallel `product_surface_profiles` table, nullable dims, and OBJECT-only association guards.
- Proof: `chain.cjs` (full chain on a scratch DB, timestamp order) fails at 20261023080000 with `type "ProductKind" already exists`.
  `git merge-tree` of `HEAD` with `origin/main` also shows 26 conflicts and a silent one: `schema.prisma` auto-merges to duplicate
  `ProductKind`/`SurfaceTarget` declarations. CI (`pnpm db:deploy` on an empty DB) will therefore fail the moment main is merged.
- Rule: nothing of ours is on live, so OUR migration files may be rewritten; #25/#26 migration files are never edited (other developers' DBs
  have them). Prisma applies pending older-timestamp migrations with `migrate deploy`, which is the live path; section 9 proves it in CI.

## 2. Decisions

| # | Question | Decision |
| --- | --- | --- |
| D1 | Canonical surface model | `product_surface_specs` (#25). `product_surface_profiles`, its `SurfaceTarget` enum, `Product.surfaceProfile` and every profile trigger are deleted from our chain. `targets` lives on the spec. |
| D2 | Publication | #25's flow wins: a vendor activates a SURFACE (>= 1 image, spec valid, M2 needs a colour map). The DB closed gate `products_surface_publication_closed` is removed. Our 03c readiness becomes extra service checks at activate and on edits of an ACTIVE surface (section 5.2). No new licence gate (see D2b). |
| D2b | Licence/appearance | Not part of 03r. Demo/seed textures are procedural (no third-party licence); vendor textures follow the vendor terms. The 03d immutable-appearance/licence contract is re-planned later on top of `product_surface_specs` (it will add columns/versioning there, never a second table). |
| D3 | Dims | Keep #25's NOT NULL `width/depth/height/anchor_type/fixture_type`. For a SURFACE they are informational (tile/plank size, thickness; defaults FLOOR/NONE, `AnchorType.SURFACE` still means stacking only). NULL dims are not adopted. A new CHECK keeps all dims positive and finite. No data migration is needed in the chain (nothing is relaxed). |
| D4 | Rewrite shape | Delete the 03a and 03c migration directories; add ONE incremental migration (section 4). It creates no type, column or table of #25. |
| D5 | Variants | #25's editor shows variant chips for surfaces, so `product_variants` is allowed on SURFACE (our trigger is dropped). `assets_3d`, `model_requests`, `bundle_members` stay OBJECT-only (triggers kept). Product families (05v) stay OBJECT-only. |
| D6 | Kind immutability | Kept (the OBJECT-only guards depend on it). The API rejects a kind change with 400 `PRODUCT_KIND_IMMUTABLE` before the DB does; #25's vendor form must lock the kind radio on existing products. |
| D7 | Routes | Section 5.1: #25's routes are canonical; our `vendor/surface-products` and `admin/surface-products` (8 routes) and the `X-Surface-Revision` token are removed (no web/mobile consumer exists, never on live). |
| D8 | Category tree | Canonical root stays `yuzey-malzemeleri` (CV2-02, in migrations, owner-approved). #25's `zemin-ve-duvar` root is not adopted; its seed rows are re-pointed (section 6). |
| D9 | Openings | `product_opening_specs` is the only opening table; CV2-04 extends it (section 7). `product_opening_profiles` is dropped from CV2-04. |

## 3. What 03a/03c content is kept, changed, dropped

| Item | Fate |
| --- | --- |
| `products_kind_immutable` function + trigger | kept (moved into the new migration, same body and error text) |
| `products_kind_admission` closed gate, `products_kind_shape`, `products_surface_publication_closed` | dropped (D2, D3) |
| `products_surface_commercial` (SURFACE: currency TRY, price finite >= 0, stock/min_stock/lead NULL) | kept; #25's DTO never sets stock or currency |
| `is_bundle = false` for SURFACE | kept as `products_surface_not_bundle` (the service already enforces it) |
| `require_object_product_parent` + triggers on `assets_3d`, `model_requests`, `bundle_members` | kept |
| same trigger on `product_variants` | dropped (D5) |
| `surface_profile_targets_valid` | moved to `product_surface_specs` as `surface_spec_targets_valid` |
| Deferred consistency (SURFACE has exactly one profile, OBJECT none) | retargeted to the spec: `product_surface_spec_required` / `product_surface_spec_object_forbidden`. #25 creates product+spec in one Prisma transaction, so commit-time checking is safe |
| Parent-immutable and delete-guard triggers | retargeted to the spec (the delete guard stops DELETE+INSERT bypassing the content-version bump; #25 only upserts) |
| `surface_profile_content_touch` | replaced by `surface_spec_content_touch` on ALL spec columns (maps and paint matter to moderation now), not only targets |
| `products_content_touch` replacement with a SURFACE SKU clause | dropped (SKU stays non-content for both kinds; the 20261003180000 body stays) |
| Dual preflight, `LOCK TABLE`, `SET LOCAL lock_timeout/statement_timeout`, named 23514 errors, no data UPDATE | kept (section 4.2) |

## 4. The new migration

### 4.1 Name, place, effect on history

`apps/api/prisma/migrations/20261027213000_surface_integrity_on_specs/migration.sql`. It keeps the 03c slot, so it sorts after #26
(`20261026192410`), after tree/placement/recess migrations and before provenance (`20261028090000`). The two old names disappear; every
reference to them is listed in section 8. Single migration, single implicit transaction.

### 4.2 Exact SQL shape (statements in this order)

1. `SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '120s';`
2. Temporary `surface_integrity_preflight()` run twice (before and after the locks), then dropped. It RAISES, with counts, on: `ProductKind` labels
   other than `{OBJECT,SURFACE}`; missing `product_surface_specs`; any product with a non-positive/non-finite dim; kind and spec presence
   disagreeing (SURFACE without spec, OBJECT with spec); SURFACE rows with `is_bundle`, currency other than TRY, stock/min_stock/lead set,
   price < 0 or NaN; any `assets_3d`/`model_requests`/`bundle_members` row pointing at a non-OBJECT product; spec rows outside the CHECK ranges.
   It never repairs. Valid #25 data (ACTIVE SURFACE with spec, placeholder dims 1/1/0.01, variants) passes.
3. `LOCK TABLE products IN ACCESS EXCLUSIVE MODE; LOCK TABLE product_surface_specs, assets_3d, model_requests, bundle_members IN SHARE ROW EXCLUSIVE MODE;`
4. `CREATE FUNCTION products_kind_immutable()` + `CREATE TRIGGER products_kind_immutable_trg BEFORE UPDATE OF kind ON products`.
5. `ALTER TABLE products ADD CONSTRAINT`: `products_dims_positive_finite`, `products_surface_not_bundle`, `products_surface_commercial`.
6. `ALTER TABLE product_surface_specs ADD CONSTRAINT`: `surface_spec_targets_valid` (non-empty, 1-dimensional, no NULL element, unique, <= 3),
   `surface_spec_ranges` (repeat 0.05..5, coats 1..3, mirrors `surfaceSpecSchema`), `surface_spec_paint_shape` (LITRE requires `paint_hex` and
   coverage and forbids the three map URLs, mirrors the zod refine).
7. `CREATE FUNCTION require_object_product_parent()` + insert/reparent triggers on `assets_3d`, `model_requests`, `bundle_members` (bodies as 03c).
8. Spec consistency: function `product_surface_spec_consistency()`, deferred constraint triggers on `products` (INSERT, UPDATE OF kind) and
   `product_surface_specs` (INSERT/UPDATE/DELETE); `product_surface_specs_parent_immutable_trg`; `product_surface_specs_delete_guard_trg`;
   `surface_spec_content_touch_trg` (AFTER UPDATE, bumps `content_version` and `content_updated_at` only when a content column differs).
9. Category leaves (decision Q1): idempotent `INSERT ... ON CONFLICT (slug) DO NOTHING` of `hali-kaplama` and `tas` under `yuzey-malzemeleri`
   with the FLOOR / FLOOR+WALL placement rules #25 seeds, only if the owner keeps those two demo categories. No existing row is updated.
10. No `UPDATE` of existing rows anywhere; no `ALTER TYPE`; nothing is dropped except the preflight function.

Documented local inverse (comment at the top, not executable in the chain): drop triggers/functions/constraints named above in reverse order.
Rollback in a deployed environment is forward-only (new migration), same stance as 03c.

### 4.3 Prisma schema

`schema.prisma` after the merge keeps exactly one `ProductKind` and one `SurfaceTarget` (main's), removes `ProductSurfaceProfile` and
`Product.surfaceProfile`, and returns `width/depth/height/anchorType/fixtureType` to non-null. `prisma migrate diff` against the migrated
scratch DB must report no difference (CHECKs and triggers are not Prisma-tracked, as for the existing ones). `object-product.ts` guards stay
valid no-ops on the narrower types; their removal is optional cleanup, not part of 03r.

### 4.4 Proof already run (scratch only)

The 37 migration directories (`origin/main`'s three plus ours minus 03a/03c) with the draft above, applied in timestamp order by
`chain.cjs` on a throwaway database: `ALL 37 MIGRATIONS APPLIED`. Draft SQL and tree:
`/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/r03/migrations/20261027213000_surface_integrity_on_specs/migration.sql`
(scratch, not durable; the implementer rewrites it from this section). Not yet proven: the negative/row-level behaviour (section 9, S3).

## 5. API reconciliation

### 5.1 Routes and OpenAPI

| Route | Fate |
| --- | --- |
| `POST/PATCH /vendor/products` with `kind`, `surface`, `opening` (main) | canonical. PATCH with a different `kind` -> 400 `PRODUCT_KIND_IMMUTABLE` (edit `surfaceUpdateData`) |
| `POST /vendor/products/:id/activate`, `deactivate` | canonical; activate gains section 5.2 checks |
| `POST/DELETE /vendor/products/:id/surface-textures/:slot` (`VendorSurfaceTexturesController`) | canonical, untouched. Each texture write already bumps the content version via the new trigger |
| `GET /products?kind=&surfaceTarget=`, `/products/batch`, `/products/:slug`, `/vendor/products` (kind/surface/opening in responses) | canonical (section 5.3 re-opens the reads our 03b closed) |
| `GET/POST/PATCH/DELETE /vendor/surface-products*`, `GET/POST /admin/surface-products*` | removed with `surface-products.service.ts`, both controllers, DTO/response files, `surface-revision.ts`, `surface-products.spec.ts`, `surface-authoring.e2e.ts`, `surface-matrix.e2e.ts` |

Client compatibility: generated `openapi.json`/`schema.d.ts` take main's version on conflict and are regenerated
(`pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate`), as #25's own merge report did. No web/mobile source
references the removed routes (only the generated `schema.d.ts` does), so no consumer breaks; `pnpm --filter @keyif/api-client check` in CI
proves the regenerated files are committed. Error codes: keep main's `SURFACE_SPEC_INVALID`, `SURFACE_PRODUCT_INVALID`, `OPENING_SPEC_INVALID`;
keep ours `SURFACE_CATEGORY_INVALID`; drop `SURFACE_REVISION_*`; add `PRODUCT_KIND_IMMUTABLE`, `SURFACE_PRICE_INVALID`.

### 5.2 Publication readiness (replaces the closed gate)

One pure `surfaceReadiness(product, spec, categoryEligible)` (renamed from `surfaceDraftReadiness`, `surface-readiness.ts` stays) with checks
`spec` (main's `assertSurfaceSpec`, which already needs a colour map for M2), `price` (> 0), `category` (active leaf under an active
`yuzey-malzemeleri` chain, judged in one SQL snapshot, no category lock after the product lock, as 03c). Used by:

- `activate`: all checks, then main's image/quota/vendor rules. Failure codes: `SURFACE_SPEC_INVALID` (field), `SURFACE_PRICE_INVALID`,
  `SURFACE_CATEGORY_INVALID`. #25's e2e keeps passing except that its fixture category must sit under `yuzey-malzemeleri` (fixture edit).
- `PATCH`/texture DELETE on an ACTIVE surface: re-run, so an ACTIVE surface cannot be edited into an unpublishable state (extends main's `active` flag).
- Create/PATCH of a draft: the category check only (drafts may lack price/maps, as #25).
- Admin moderation: `AdminProductModerationService.checks` gets a SURFACE branch using the same function; no GLB/placement/proxy checks, no signed
  model preview. `takeDown`, `restore`, `reviewed`, detail and list accept SURFACE again (they are public products now).
Category validity after publication stays a fresh read-time flag, not an invariant (unchanged 03c stance).

### 5.3 Our 03b OBJECT guards versus main's public surface reads

| Area | Decision |
| --- | --- |
| `PUBLIC_WHERE` / `ProductsService.list` / `cardsByIds` | drop the hard `kind = 'OBJECT'`; honour the `kind` filter; with no `kind` both kinds are public (main behaviour, so category pages such as `parke` are not empty). Cards carry `kind`. The editor object sheet passes `kind=OBJECT` |
| `editorBatch`, `detailBySlug` | both kinds; SURFACE payload has `asset: null`, `assetVersions: []`, `has3d: false` (main). OBJECT placement/recess assembly unchanged |
| `catalogFor` (designs/messaging) | two lookups: OBJECT rows for `scene.items` (a SURFACE id in items stays BLOCK `UNKNOWN_PRODUCT`), SURFACE ACTIVE rows for material refs, filtered by main's `SURFACE_PRODUCT_INVALID` rule; cost lines, inquiry snapshots and recipient filtering take main's `surfaceLines` |
| `/vendor/products` list/get/update/activate | all kinds again (our `kind: 'OBJECT'` filters and `assertFormProduct` OBJECT-only assumptions removed on the main path); stock page, CSV import (`E_PRODUCT_KIND_UNSUPPORTED`), campaigns, bundles, model requests, asset routes stay OBJECT-only (main already rejects SURFACE in asset routes) |
| favorites, vendor public profile counts, home, category counts | follow main (both kinds); revisit only if QA shows a regression |
| worker promotion, mobile/height-map backfills, recess/mount/support, placement overview | OBJECT-only, unchanged |
| direct product inquiry, reviews | allowed for SURFACE (main) |

## 6. Seed and category reconciliation

- `seed/catalog.json` conflict: keep our category tree (CV2-02) and drop main's `zemin-ve-duvar` entry; re-parent `duvar-kagidi`, `parke`,
  `fayans`, `boya` stay under `yuzey-malzemeleri`. Main's moved `duvar-paneli` category and the two re-categorised wallpaper-panel OBJECT products
  stay (they are OBJECT, outside the surface tree). `apps/api/prisma/seed/catalog.ts`: keep `CATEGORY_NAME_EN` additions, the placement rules
  upsert and `seedSurfaces`.
- `seed/surfaces.ts` demos: `laminat -> parke`, `seramik -> fayans`, `hali-kaplama`/`tas` per Q1. Slugs `surface-demo-*` and asset keys do not change.
- The 10 demos keep `status ACTIVE` and dims 1/1/0.01 (valid under D3 and the CHECKs); the seed must stay idempotent.
- The 05b upload plan and the ~266-product seed pins are unchanged: they reference OBJECT products, category slugs and manifest hashes, none of
  which move. Only `seed/catalog.json` category rows and `seed/surfaces.ts` are touched.

## 7. Opening products (CV2-04 builds on #25)

`product_opening_specs(product_id, opening_type DOOR|WINDOW, operation SINGLE_LEAF|DOUBLE_LEAF|SLIDING|FIXED|TILT_TURN)` is canonical; CV2-04
`product_opening_profiles` is renamed in spec and code to extensions of it. CV2-04a becomes two migrations (PostgreSQL cannot use a new enum value in the
transaction that adds it): `04a-1` `ALTER TYPE "OpeningProductType" ADD VALUE 'CURTAIN'`, `'ROD'`; `04a-2` adds nullable columns `door_type` (HINGED|DOUBLE|SLIDING|BALCONY, DOOR only),
`leaves`, `slide_depth`, `clear_width`, `clear_height`, `sill_height`, `tolerance`, `swings`, `z_min`, `z_max`, `overhang`, `min_width`, `max_width`, the same
CHECKs, an OBJECT-only deferred trigger (pattern of section 4.2 step 8) and a content-version touch. Mapping: `SINGLE_LEAF` = hinged one leaf, `DOUBLE_LEAF` = hinged two leaves,
`SLIDING` = sliding; CV2-04's `operation HINGED|SLIDING` is derived from it, never stored twice. CV2-04's "profile row means not an item" must become
"spec row with `clear_width IS NOT NULL` is a bound opening product", because #25's seeded placeholder doors/windows already have spec rows and are fitted through
`OpeningFinish.productId`. CV2-04 rev 3 must also reconcile with main's `openingProducts.ts`, `structureOpenings.ts` and `curtainRails.ts`
(scene-engine) and `OPENING_PRODUCT_INVALID`. Doc-only change here; implementation stays in 04a.

## 8. Impact on dependents, checksums and runners

| Dependent | Impact |
| --- | --- |
| 05b-1/05b-2 importer (`apps/worker/src/catalog-import/apply.ts`), `20261028090000_catalog_import_provenance` | none in SQL; apply writes `kind 'OBJECT'` with NOT NULL dims, valid unchanged. Re-run `catalog-import.db-check.ts` on the rebuilt DB |
| CV2-12 (`27190000` recess, `27200000` widening, `28150000` narrowing) | category-rule data only; unchanged. Their web/engine files conflict with main's editor (section 10, part A) |
| CV2-14a (`28160000_catalog_fixture_types`, `-next`) | unchanged; its UPDATEs now also pass `products_dims_positive_finite` |
| 05v-1 (`28120000_product_families`, `-next`) | unchanged SQL (reads `p.kind`); `product-family.db-check.ts` builds its SURFACE refusal fixture through the new shape (spec row + dims) |
| CV2-04 | section 7 |
| 05h ops runbook | delete the `20261027213000_surface_draft_admission.precheck.sql` precondition (1.1, `precheck()`), its `A03` history check and the order-of-events row; add the deploy order of section 11 |

Files that name the old migrations and must change: `apps/api/src/catalog/migration-history.spec.ts` (name list), `apps/api/prisma/seed/catalog-kirlent.test.ts:10`
(threshold becomes `'20261022101000'`), `apps/worker/test/asset-target.db-check.ts:107`, `apps/api/test/product-kind.migration-check.ts` (deleted; its
first-deployment fingerprint idea moves to scenario S2), `apps/api/test/surface-admission.db-check.ts` + `run-surface-admission.cjs` +
`vitest.surface-admission.config.ts` + script `test:surface-admission:reviewed` (renamed `surface-integrity`, matrix rewritten for section 4.2),
`apps/api/prisma/preconditions/20261027213000_surface_draft_admission.precheck.sql` (deleted). `test/helpers/surface-world.ts`, `recess-fixture.ts` and the
specs listed by `grep SURFACE` move to the spec-row fixture. Checksums: the runners compare applied `_prisma_migrations` checksums with the checkout
(`migration-history.cjs`), so they refuse to start on any DB built from the old files; the rebuilt DBs (section 9 repair) carry the new checksums. The three
main-owned migration directories get a frozen `sha256` list asserted in CI so nobody edits them by accident.

## 9. Tests, including the full-chain check that becomes CI

New `apps/api/test/run-migration-chain.cjs` (pnpm script `test:migration-chain`; scratch databases `chain_*` created and force-dropped on the CI
Postgres, local host only, never a named dev DB; derived from `chain.cjs`) and a CI step in the API integration job before `pnpm db:deploy`:

- **S1 empty to head**: apply every directory in timestamp order; fail on the first error. This is the regression for `type "ProductKind" already exists`.
- **S2 main first, then ours** (the live path): apply only the main-owned set (git archive of `origin/main`, or the frozen name+sha256 list when git history is
  unavailable), insert fixtures (ACTIVE SURFACE with spec, variants, image; OBJECT door with opening spec; a design referencing both), then run `prisma migrate deploy` with
  the full directory (older timestamps apply after #26). Assert row fingerprints equal before/after, kinds preserved, `migrate status` clean.
- **S3 row-level contract** on the S1 DB: kind change refused; SURFACE without spec or OBJECT with spec refused at commit; `assets_3d`/`model_requests`/`bundle_members`
  on a SURFACE refused (23514, named constraint); variants on a SURFACE allowed; ACTIVE SURFACE allowed; dims <= 0, NaN, bad targets (empty, duplicate, NULL element),
  LITRE with a map, spec delete while product exists, DELETE+INSERT replacement refused; legitimate cascade on product hard delete allowed; spec update bumps `content_version`, no-op does not.
- **S4 drift**: `prisma migrate diff --from-migrations <scratch> --to-schema schema.prisma --exit-code` (shadow-schema recipe from #25's report 49).
- **S5 main immutability**: sha256 of `20261011173407`, `20261011173430`, `20261026192410` equals the frozen list.

API/web: main's `catalog-surfaces.e2e.ts`, `opening-products.e2e.ts`, `sharing.e2e.ts` and the web surface specs pass unchanged except the category fixture;
add e2e for `PRODUCT_KIND_IMMUTABLE`, activate readiness failures, admin takeDown/restore of a SURFACE, an OBJECT-only boundary row per section 5.3 (asset upload, stock list,
CSV match, bundle member, campaign pick all still refuse a SURFACE), `kind=SURFACE` and default list both returning surfaces, and an old `scene.items` SURFACE id still BLOCK.
Web unit: vendor form locks the kind radio on an existing product.

## 10. Part split (each part has its own architect review, code/API reviewers and local commit; no push)

| Part | Content | Gate |
| --- | --- | --- |
| 03r-A merge | work on a new branch from `feature/catalog-v2` (not `-next`); `git merge origin/main`; resolve the 26 conflicts (editor store/StyleSheets/CatalogSheet/PlacedItemMesh/Viewport/DraggableOpening, i18n union, `designs.service.ts`, products/vendor controllers, DTOs, seed); take main's generated client then regenerate; fix duplicate Prisma enums | `prisma validate`, typecheck, web/engine unit, no behaviour change yet |
| 03r-B migrations | section 4 + schema + delete 03a/03c + S1-S5 runner + CI step + rename db-check/runner + helper fixtures | S1-S5 green on scratch DBs |
| 03r-C API | section 5 (route removal, readiness, kind-aware reads/admin, immutability error), e2e updates | API unit + e2e on `keyif_catalog_e2e` after rebuild |
| 03r-D seed/categories | section 6 and Q1 | seed twice = no change; tree test green |
| 03r-E docs | banner on 03a/03c, 05h runbook, CV2-04 rev 3 (section 7), CV2-00/CV2-01 notes | review only |
| 03r-F local repair | section 11 (run once on the merged `-next` tree) | counts and fingerprints equal |
| 03r-G forward merge | merge the reworked `feature/catalog-v2` into `feature/catalog-v2-next`, fix 05v/14a tests, re-run their reviewed runners | all reviewed runners green |

## 11. Local database repair (keyif_catalog, keyif_catalog_e2e)

Read-only facts: `keyif_catalog` has 312 ACTIVE + 1 DELETED OBJECT, 2 DELETED SURFACE test drafts with NULL dims and 2 profile rows, 5 live designs, last migration
`20261028160000_catalog_fixture_types`; `keyif_catalog_e2e` has 86 OBJECT rows, 12 designs, no SURFACE, same last migration. Neither has `product_surface_specs`. A guarded
in-place inverse is rejected: it would still need #25's DDL minus the objects we created (hand-edited #25 SQL plus manual `_prisma_migrations` rows), which is more fragile than a rebuild.
Chosen: rebuild a DB from the new chain and copy data in. Run once, on the merged `-next` tree, by the orchestrator; the dev API (3100), web (5273), worker and any e2e run must be stopped by their
owners for the cutover (this spec touches no tmux). M8 databases are never involved.

1. Backup (outside the repo, mode 0700, e.g. `/Users/ulasctmac/backups/keyif-catalog/<ts>/`): `docker exec keyif-postgres-1 pg_dump -U keyif -Fc keyif_catalog` (and `_e2e`) to a file; record size, sha256 and `pg_restore -l | wc -l`. Neither `psql` nor `pg_dump` is on the host PATH.
2. Fingerprint the source: per-table row counts and `md5(jsonb_agg(to_jsonb(t) ORDER BY id))` for `products`, `product_images`, `product_variants`, `assets_3d`, `categories`, `vendor_profiles`, `rooms`,
   `designs`, `catalog_*`; save as `before.json`. Expected: 313 OBJECT products, 5 designs.
3. Rehearse on scratch: `CREATE DATABASE kc_new`; run `prisma migrate deploy` from the merged tree against it (this is S1 again, with extensions); `CREATE DATABASE kc_old` from the dump (`pg_restore`).
4. In `kc_old` only: list the 2 SURFACE ids and confirm every one is `DELETED` with no image, variant, asset, request, bundle or design reference (abort otherwise); delete them (their profiles cascade).
5. Copy: `pg_dump --data-only --disable-triggers -Fc kc_old`, then `pg_restore --data-only --disable-triggers -L <list> -d kc_new` where the list excludes `_prisma_migrations` and
   `product_surface_profiles` (needs the superuser role; verify `rolsuper` first). Sequences are not used (uuid keys).
6. Verify on `kc_new`: fingerprints equal `before.json` for every table (products compared without the removed rows); preflight function re-run clean; reviewed runners pass; `migrate status` clean;
   `pnpm seed` twice changes nothing; `GET /products/batch` for 5 sample ids (one per kind of local data) returns the same payloads as before.
7. Cutover (after the owner/orchestrator stops the services): `ALTER DATABASE keyif_catalog RENAME TO keyif_catalog_pre_cv2_03r; ALTER DATABASE kc_new RENAME TO keyif_catalog;` restart API/web; keep Redis DB 3 and bucket `keyif-catalog` (object keys are unchanged).
   Rollback = swap the names back. Delete the pre-03r DB only after the owner has accepted the result.
8. `keyif_catalog_e2e`: same procedure with the e2e dump (no SURFACE rows, so step 4 is skipped); if the copy ever fails it is disposable: `DROP`/`CREATE`, `migrate deploy`, seed.
9. Regenerate the Prisma client (`pnpm db:generate`) and rerun the reviewed runners, which now see new checksums.

## 12. Live deploy order after the rework (no step runs without the owner's explicit go and a manual backup)

1. Bootstrap onto main: commit `385ee1d` (production bootstrap) exists only on our branch and also touches the importer preflight; land its bootstrap part on `main` as a small separate PR.
2. Deploy `main` (now #25, #26, bootstrap): `infra/deploy.sh origin/main` after a backup; live gets `20261011173407`, `20261011173430`, `20261026192410`. Live has no surface categories yet
   (they arrive with our tree migration), so no SURFACE row is expected before step 4.
3. Merge reworked PR #27 into `main` after CI (S1-S5 green).
4. Deploy `main` again after a backup: `migrate deploy` applies our migrations (older timestamps) on top of #25/#26; the preflight stops the deploy on any surprising row, valid #25 rows pass.
5. Continue the 05h runbook from its step 3 (importer self-check, R2 upload, apply). The runbook's 03c precondition is gone.

## 13. Risks and non-goals

- The merge is the largest risk (editor files). Part A keeps behaviour changes out of the merge commit.
- Re-opening public reads for SURFACE (5.3) is deliberate; each row gets a test so no OBJECT-only consumer (worker, stock, imports, campaigns) silently widens.
- Without the revision token, concurrent vendor/admin edits of a surface follow main's last-write semantics; content-version bumps still invalidate moderation.
- Non-goals: appearance versioning/licences (03d), scene-reference/area changes (main already ships them), surface families/variants for families (05v is OBJECT-only), editor UX.

## 14. Owner questions (Türkçe, sadece gerçek kararlar)

1. **Kategori:** #25'in demo yüzeyleri `hali-kaplama` (halı kaplama) ve `tas` (taş) kategorilerini kullanıyor; bizim ağaçta bunlar yok (`laminat` -> `parke`, `seramik` -> `fayans` olarak birleşiyor). Varsayılan öneri: iki yaprağı `yuzey-malzemeleri` altına ekleyelim. Yoksa iki demo yüzeyi `parke`/`fayans` altına mı taşıyalım?
2. **Yayın kuralı:** Yüzey ürünü yayına alınırken kategori `yuzey-malzemeleri` altında olmak zorunda olsun mu (öneri: evet; Dilara'nın e2e testindeki kategori fixture'ı değişir), yoksa herhangi bir yaprak kategori kabul edilsin mi?
3. **Admin takedown/inceleme:** Yüzeyler artık herkese açık olduğundan admin ürün listesinde ve takedown/restore akışında görünecek (yeni "yüzey" kontrol seti ile). Ayrı bir `admin/surface-products` kuyruğu istemiyorsak bu varsayılan kalsın; onaylıyor musun?
4. **Sıra:** Canlıya önce bootstrap'i ayrı küçük bir PR ile `main`'e alıp `main`'i dağıtmak (bölüm 12, adım 1-2), sonra PR #27. Bootstrap commit'i importer preflight'ına da dokunduğu için bölünecek; bu plan uygun mu?
5. **Yerel DB:** `keyif_catalog` yeniden kurulum (bölüm 11) sırasında dev API/web/worker kısa süre durmalı. Ne zaman uygun? (İki silinmiş test taslağı yüzey kaybolur; 312 ürün ve 5 demo tasarım korunur.)

## Owner answers (2026-10-28, binding)
1. Yes: add the `hali-kaplama` and `tas` leaves under `yuzey-malzemeleri`.
2. Yes: a surface must sit under `yuzey-malzemeleri` when it is published.
3. Admin takedown and review of surfaces use the existing admin products list.
4. The local dev API, web and worker may be stopped for the DB cutover at any time.
