# CV2-03r — Rebase the surface/product-kind work onto Dilara's merged PR #25 model (rev 2)

ClickUp `z8tj1hpghm` (and `z8tj1hpghn` for the opening overlap). Status: SPEC rev 2 (2026-10-28), parts A-E implemented on `feature/catalog-v2` (F local DB repair and G forward merge into `-next` remain with the orchestrator), option A approved by the owner (layer on
top of #25, do not duplicate it). Rev 2 folds in [the architect review](CV2-03r-architect-review.md) (APPROVE WITH CHANGES, 14 findings; table in
section 15). No code, DB write, commit or deploy was done to write this. Facts: `origin/main` dc1e729 (#25 c6a34af, #26, #28 bootstrap), our
`feature/catalog-v2-next`, read-only counts of the local DBs, scratch DBs only for proofs. Supersedes the DDL and the vendor/admin surface routes
of [03a](CV2-03a-kind-foundation.md) and [03c](CV2-03c-surface-admission.md); their validation docs stay as history.

## 1. The collision and the live state (verified)

- Main migration `20261011173430_surface_and_opening_products` creates enums `ProductKind`, `SurfaceTarget`, `SurfacePriceUnit`,
  `OpeningProductType`, `OpeningOperation`, column `products.kind`, tables `product_surface_specs`, `product_opening_specs`. `20261011173407_design_sharing`
  and `20261026192410_review_moderation_gaps` (#26) follow. **Live changed on 2026-10-28 (~20:40 UTC): main incl. #28 was deployed, so live now runs
  main's 25 migrations (#25/#26 included).** Vendors can create SURFACE rows on live today; ours are not on live.
- Ours: `20261023080000_product_kind_foundation` (03a) and `20261027213000_surface_draft_admission` (03c) re-create `ProductKind`, `kind`, `SurfaceTarget`,
  add a closed publication gate, a parallel `product_surface_profiles` table, nullable dims and OBJECT-only association guards.
- Proof: `chain.cjs` (full chain, scratch DB, timestamp order) fails at 20261023080000 with `type "ProductKind" already exists`. `git merge-tree` shows
  26 conflicts plus a silent one: `schema.prisma` auto-merges to duplicate `ProductKind`/`SurfaceTarget` AND a duplicate `kind` field (plus `surface`/`opening`
  next to our `surfaceProfile`) inside `model Product`. CI (`pnpm db:deploy` on an empty DB) fails the moment main is merged.
- Rule: our migration files may be rewritten (never on live); #25/#26/#28 migration files are never edited. The architect proved on scratch DBs that
  `prisma migrate deploy` AND `migrate dev` apply the pending older-timestamp migrations after `20261026192410` with identical `products` md5, so developers on main are fine.

## 2. Decisions

| # | Question | Decision |
| --- | --- | --- |
| D1 | Canonical model | `product_surface_specs` (#25). `product_surface_profiles`, our `SurfaceTarget`, `Product.surfaceProfile` and all profile triggers/code are deleted. `targets` lives on the spec. |
| D2 | Publication | #25's flow wins (>= 1 image, valid spec, M2 needs a colour map). Closed gate `products_surface_publication_closed` removed. Our 03c readiness becomes service checks at **activate** and on category/price/spec edits of an ACTIVE surface (5.2). Draft create/PATCH keeps #25 behaviour (`assertLeafCategory`). Owner answer 2: category must be under `yuzey-malzemeleri` at publish. |
| D2b | Licence/appearance | Not in 03r. Demo textures are procedural; 03d is later re-planned on top of the spec table (columns/versioning there, never a second table). |
| D3 | Dims | Keep NOT NULL `width/depth/height/anchor_type/fixture_type`. For a SURFACE they are **placeholders** (#25 stores 1/1/0.01; the real tile size is `repeat_width/height`; defaults FLOOR/NONE; `AnchorType.SURFACE` still means stacking only). SURFACE rows are excluded from dims statistics and cost views (`admin-costs.controller.ts` OBJECT filters revisited). New CHECK: dims positive and finite. No data migration. |
| D4 | Rewrite shape | Delete the 03a and 03c directories; add ONE incremental migration (4). It creates no type/column/table of #25. |
| D5 | Variants | `product_variants` allowed on SURFACE (editor variant chips). `assets_3d`, `model_requests`, `bundle_members` stay OBJECT-only; families (05v) OBJECT-only. Accepted gap: a SURFACE variant may still carry stock/lead fields (inventory pages are OBJECT-only so nothing reads or sells against them); revisit in 03d. |
| D6 | Kind immutability | Kept. **This removes a #25 capability** (conversion of an existing product, `VendorProductEditPage.tsx:735-746`, `surfaceUpdateData`): drop `kind` from the update DTO (or reject a different value) with 400 `PRODUCT_KIND_IMMUTABLE`, checked BEFORE the transaction and before `surfaceUpdateData`; lock the form radio on existing products. Tell Dilara before the merge. |
| D7 | Routes | 5.1: #25's routes canonical; our 8 `surface-products` routes and `X-Surface-Revision` are removed (no consumer). |
| D8 | Category tree | Root stays `yuzey-malzemeleri`; #25's `zemin-ve-duvar` is not adopted; seed rows and Playwright specs are re-pointed (6, 8). |
| D9 | Openings | `product_opening_specs` is the only opening table; CV2-04 extends it (7). |

## 3. What 03a/03c content is kept, changed, dropped

| Item | Fate |
| --- | --- |
| `products_kind_immutable` function + trigger | kept, same body/error text |
| `products_kind_admission`, `products_kind_shape`, `products_surface_publication_closed` | dropped |
| `products_surface_commercial` (SURFACE: TRY, price finite >= 0, stock/min_stock/lead NULL) | kept; #25's DTO never sets these, but main's stock bulk update/CSV import can (5.3 parity) |
| `is_bundle = false` for SURFACE | kept as `products_surface_not_bundle` |
| `require_object_product_parent` + triggers on `assets_3d`, `model_requests`, `bundle_members` | kept; same function now also guards `product_opening_specs` (new, D9) |
| same trigger on `product_variants` | dropped (D5) |
| `surface_profile_targets_valid` | moved to the spec: `surface_spec_targets_valid` |
| Deferred consistency (SURFACE has one spec, OBJECT none) | retargeted: `product_surface_spec_required` / `_object_forbidden`. Commit-time, so every SURFACE writer must create product+spec in one transaction (4.5) |
| Parent-immutable and delete-guard triggers | retargeted to the spec |
| `surface_profile_content_touch` | replaced by `surface_spec_content_touch` on ALL spec columns. Note: a vendor PATCH touching product and spec columns bumps `content_version` twice (+2); tests never assert +1 |
| `products_content_touch` SURFACE SKU clause | dropped (SKU non-content for both kinds) |
| Dual preflight, `LOCK TABLE`, `SET LOCAL` timeouts, named 23514 errors, no data UPDATE | kept (4.2) |

## 4. The new migration

### 4.1 Name and place
`apps/api/prisma/migrations/20261027213000_surface_integrity_on_specs/migration.sql`: the 03c slot, after #26, after tree/placement/recess migrations and before
provenance (`20261028090000`). One implicit transaction. The two old names disappear (references in 8).

### 4.2 Exact SQL shape (in this order)
1. `SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '120s';`
2. Temporary `surface_integrity_preflight()` run before and after the locks, then dropped. It RAISES with counts AND up to 20 ids (as 03c) on: `ProductKind`
   labels other than `{OBJECT,SURFACE}`; missing `product_surface_specs`/`product_opening_specs`; non-positive/non-finite dims; kind/spec presence disagreeing; SURFACE rows
   with `is_bundle`, non-TRY currency, stock/min_stock/lead set, price < 0 or NaN; `assets_3d`/`model_requests`/`bundle_members` pointing at a SURFACE; a `product_opening_specs`
   row on a SURFACE; spec rows outside targets/ranges; **spec rows violating the paint shape** (LITRE without `paint_hex` or coverage, or with a map URL). It never repairs.
3. `LOCK TABLE products IN ACCESS EXCLUSIVE MODE; LOCK TABLE product_surface_specs, product_opening_specs, assets_3d, model_requests, bundle_members IN SHARE ROW EXCLUSIVE MODE;`
4. `products_kind_immutable()` + `products_kind_immutable_trg BEFORE UPDATE OF kind`.
5. `products` CHECKs: `products_dims_positive_finite`, `products_surface_not_bundle`, `products_surface_commercial`.
6. `product_surface_specs` CHECKs: `surface_spec_targets_valid` (non-empty, 1-D, no NULL, unique, <= 3), `surface_spec_ranges` (repeat 0.05..5, coats 1..3),
   `surface_spec_paint_shape` (LITRE requires hex + coverage, forbids the three map URLs).
7. `require_object_product_parent()` + insert/reparent triggers on `assets_3d`, `model_requests`, `bundle_members`, and **`product_opening_specs`** (`product_opening_spec_object_only`; decision:
   add the SURFACE guard now, it is the same pattern). "Opening spec requires WALL anchor" stays service-only until 04a.
8. Spec consistency: `product_surface_spec_consistency()` as deferred constraint triggers on `products` (INSERT, UPDATE OF kind) and `product_surface_specs`;
   `product_surface_specs_parent_immutable_trg`; `product_surface_specs_delete_guard_trg`; `surface_spec_content_touch_trg`.
9. No category DML, no `UPDATE` of existing rows, no `ALTER TYPE`. (Owner answer 1's `hali-kaplama`/`tas` leaves live in the seed, 6.)
Documented local inverse (comment only): drop the named objects in reverse. Deployed rollback is forward-only.

### 4.3 Prisma schema
After the merge: one `ProductKind`, one `SurfaceTarget`, ONE `kind` field and one `surface`/`opening` relation pair in `model Product`; `ProductSurfaceProfile` and
`surfaceProfile` removed; dims/anchor/fixture non-null. `object-product.ts` guards become no-ops on narrower types: run `pnpm lint` in Part B and delete them if
`no-unnecessary-condition` trips.

### 4.4 Proof run
37 directories (main's three + ours minus 03a/03c + the draft above) applied in order on a scratch DB: all applied. The architect re-proved it with real `prisma migrate deploy`,
the main-first live path, and the row-level contract (kind change, orphan/extra spec at commit, bundle/stock/commercial/dims/targets/paint refusals, delete guard, nested product+spec insert OK,
content-version bump). Draft SQL: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/r03/migrations/20261027213000_surface_integrity_on_specs/migration.sql`
(scratch, not durable; rewrite from 4.2 with the rev 2 additions, which the draft lacks).

### 4.5 Consequence of the deferred trigger (review finding 1)
A SURFACE inserted in autocommit with a separate spec statement now fails at commit. Main's `seedSurfaces` (`product.upsert` then `productSurfaceSpec.upsert`) does exactly that and would break
`pnpm seed` in CI and locally. Rule: every SURFACE writer uses one transaction or a nested create/upsert. Fixed in Part B: `seed/surfaces.ts` wraps each demo's product, spec, image in `prisma.$transaction`;
fixtures in `test/helpers/surface-world.ts`, `recess-fixture.ts`, `product-family.db-check.ts` do the same. **Gate: `pnpm seed` twice on a chain-built DB leaves surface content, ids, specs, categories and placement rules unchanged** (it is not literal for the whole database: `updated_at` moves on upserts, and the older OBJECT image replacement raises each seeded OBJECT's `content_version` per run; fixing that is a separate change). S3 includes an autocommit SURFACE insert (refused).
Perf note for 05b/05e: the ~7,500-row ABO import (all OBJECT) pays one deferred-trigger lookup per row at commit; negligible, but not a surprise.

## 5. API reconciliation

### 5.1 Routes and OpenAPI
| Route | Fate |
| --- | --- |
| `POST/PATCH /vendor/products` with `kind`, `surface`, `opening` | canonical; update DTO has no `kind` (D6) |
| `activate`, `deactivate` | canonical; activate gains 5.2 checks |
| `POST/DELETE /vendor/products/:id/surface-textures/:slot` | canonical, untouched (texture writes bump the content version via the trigger) |
| `GET /products?kind=&surfaceTarget=`, `/products/batch`, `/products/:slug`, `/vendor/products` | canonical (5.3 reopens the reads our 03b closed) |
| `vendor/surface-products*`, `admin/surface-products*` | removed with `surface-products.service.ts`, both controllers, DTO/response files, `surface-revision.ts`, `surface-readiness`'s draft form, their specs and e2e (Part B deletes them with the schema, so B compiles) |

Generated `openapi.json`/`schema.d.ts` take main's version on conflict and are regenerated (`openapi:export`, api-client `generate`); `api-client check` in CI proves it. Codes: keep main's
`SURFACE_SPEC_INVALID`, `SURFACE_PRODUCT_INVALID`, `OPENING_SPEC_INVALID`, ours `SURFACE_CATEGORY_INVALID`; add `PRODUCT_KIND_IMMUTABLE`, `SURFACE_PRICE_INVALID`; drop `SURFACE_REVISION_*`.

### 5.2 Publication readiness (replaces the closed gate)
Pure `surfaceReadiness(product, spec, categoryEligible)`: `spec` (main's `assertSurfaceSpec`), `price` > 0, `category` (active leaf under an active `yuzey-malzemeleri` chain, one SQL snapshot, no category lock after
the product lock). Used by:
- `activate`: all checks, then main's image/quota/vendor rules (`SURFACE_SPEC_INVALID` w/ field, `SURFACE_PRICE_INVALID`, `SURFACE_CATEGORY_INVALID`).
- PATCH/texture DELETE/category change of an ACTIVE surface: re-run (an ACTIVE surface cannot be edited unpublishable).
- Draft create/PATCH: unchanged from #25 (no category-tree check), so main's API e2e only edits the fixture at its activate step.
- Admin moderation `checks`: SURFACE branch using the same function; no GLB/placement/proxy checks. `takeDown`, `restore`, `reviewed`, detail, list accept SURFACE (owner answer 3: existing admin products list).
- **Design reference rules (review finding 8):** main's `SURFACE_PRODUCT_INVALID` and `OPENING_PRODUCT_INVALID` tests (`designs.service.ts`) add `takenDownAt IS NULL` and `vendor.status = 'APPROVED'`, mirrored in `catalogFor` and the `surfaceLines` cost path
  (to match `PUBLIC_WHERE`). Unchanged stale refs still save. E2E: take a surface down, a changed ref returns 422.

### 5.3 Our 03b OBJECT guards versus main's reads
| Area | Decision |
| --- | --- |
| `PUBLIC_WHERE`, `list`, `cardsByIds` | drop hard `kind='OBJECT'`; honour `kind`; absent = both kinds (main; category pages such as `parke` are not empty). Cards carry `kind` |
| `editorBatch`, `detailBySlug` | both kinds; SURFACE payload `asset:null`, `assetVersions:[]`, `has3d:false` |
| `catalogFor` | OBJECT lookup for `scene.items` (a SURFACE id in items stays BLOCK `UNKNOWN_PRODUCT`); SURFACE ACTIVE lookup for material refs; main's `surfaceLines`/recipient filtering |
| `/vendor/products` list/get/update/activate | all kinds; stock page, CSV import, campaigns, bundles, model requests, asset routes stay OBJECT-only |
| worker promotion, backfills, recess/mount/support, placement overview | OBJECT-only, unchanged |
| direct inquiry, reviews | allowed for SURFACE |

Consumer table (deliberate `kind`, not whatever the merge leaves): editor object sheet sends `kind=OBJECT`; editor material panels `kind=SURFACE`; web catalogue pages, search, related products, home, favourites, vendor counts: both (main); mobile lists: both,
cards render without 3D (confirm in Part C); category counts/facets checked once because `parke` can now count surfaces.

**Guard parity (every DB guard users can reach has an API pre-check returning 400, and a test).** Part A takes OUR side of the kind-check hunks in the files marked (A).
| DB guard | Reachable by | API pre-check (400) | Test |
| --- | --- | --- | --- |
| `surface_spec_targets_valid` | duplicate `targets` | `surfaceSpecSchema` unique refine, `SURFACE_SPEC_INVALID` field `targets` | e2e + zod unit |
| `bundle_members_object_parents` | SURFACE as bundle member | `assertBundleMembers` adds `kind:'OBJECT'` (A), `BUNDLE_MEMBER_UNKNOWN` | e2e |
| `model_requests_object_parent`, `assets_3d_object_parent` | model request / asset route on a SURFACE | model-requests controller kind check (A); asset routes (main) | e2e |
| `products_surface_commercial` | stock bulk PATCH, CSV import row matching a SURFACE | `vendor-stock.controller.ts` and `vendor-imports.service.ts` OBJECT filters (A), `E_PRODUCT_KIND_UNSUPPORTED` | e2e |
| `products_surface_not_bundle`, `product_opening_spec_object_only` | `isBundle`/`opening` on SURFACE | `assertProductSpecs` (main) | e2e |
| `products_kind_immutable` | PATCH with another kind | D6 check before the transaction | e2e |
| `product_surface_spec_*` consistency | two-statement writers | none (internal); 4.5 | S3 |
Section 9's boundary e2e asserts status 400, never 500, for each row.

## 6. Seed and category reconciliation
- `seed/catalog.json` conflict: keep our tree; drop `zemin-ve-duvar`; `duvar-kagidi`, `parke`, `fayans`, `boya` stay under `yuzey-malzemeleri`. Owner answer 1: add the `hali-kaplama` and `tas` leaves
  under `yuzey-malzemeleri` **in `seed/catalog.json`** (not in a migration; they serve the dev demos, live gets them only if the owner later wants them via the CV2-02 tree lineage) with #25's placement rules in
  `seed/catalog.ts`. Main's `duvar-paneli` category was **not** adopted (the curated tree and its byte-pinned `seed/catalog.json` have no such leaf): the two wallpaper-panel OBJECT products stay, under `duvar-kagidi`. Every seeded surface category (`parke`, `fayans`, `boya`, `duvar-kagidi` and the two new leaves) gets a create-only placement rule from `seed/surfaces.ts`. `seed/surfaces.ts`: `laminat -> parke`, `seramik -> fayans`; slugs `surface-demo-*` unchanged.
- Demos stay ACTIVE with dims 1/1/0.01. Seed idempotence plus the transaction rule of 4.5 is a Part B gate.
- The 05b upload plan and ~266 seed pins are unchanged (OBJECT products, category slugs, manifest hashes).

## 7. Opening products (CV2-04 builds on #25)
`product_opening_specs(opening_type DOOR|WINDOW, operation SINGLE_LEAF|DOUBLE_LEAF|SLIDING|FIXED|TILT_TURN)` is canonical; CV2-04's `product_opening_profiles` becomes extensions of it. 04a is two migrations: `04a-1`
`ALTER TYPE "OpeningProductType" ADD VALUE 'CURTAIN','ROD'` (irreversible; forward-only rollback), `04a-2` nullable columns (`door_type`, `leaves`, `slide_depth`, `clear_*`, `sill_height`, `tolerance`, `swings`, `z_min/z_max`,
`overhang`, `min/max_width`), CHECKs, a content-version touch, and a **CHECK tying `leaves` to `operation`** (`SINGLE_LEAF` => 1, `DOUBLE_LEAF` => 2) so "never stored twice" holds; CV2-04's `operation HINGED|SLIDING` is derived.
The OBJECT-only guard already exists from 4.2 step 7. "Bound opening product" = spec row with `clear_width IS NOT NULL` (not mere row presence; #25's seeded placeholder doors have spec rows). CV2-04 rev 3 must reconcile with
`openingProducts.ts`, `structureOpenings.ts`, `curtainRails.ts` and `OPENING_PRODUCT_INVALID`; add an e2e that a CURTAIN/ROD product is refused as an opening finish; CV2-04's stale-client note (architect review line 89)
is partly moot because main ships `OpeningFinish.productId`. Doc-only here.

## 8. Impact on dependents, checksums, runners, inventory
| Dependent | Impact |
| --- | --- |
| 05b importer (`apply.ts`), provenance `20261028090000` | no SQL change; apply writes `kind 'OBJECT'`; re-run `catalog-import.db-check.ts` on the rebuilt DB |
| CV2-12 (`27190000`, `27200000`, `28150000`), CV2-14a (`28160000`), 05v-1 (`28120000`) | no SQL change; 05v/14a reviewed runners re-run in Part G on a chain built from the merged tree (fixtures change) |
| 05h ops runbook | delete the `…surface_draft_admission.precheck.sql` precondition and `A03` check; add the new live precheck and order (12) |

Files naming old migrations/constraints or null dims (all change): `apps/api/src/catalog/migration-history.spec.ts`; `apps/api/prisma/seed/catalog-kirlent.test.ts:10` (threshold `'20261022101000'`);
`apps/worker/test/asset-target.db-check.ts` (name at 107 AND the expected constraint list ~100-102); `apps/api/test/promotion-locks.db-check.ts` (186-187, 258-259: `products_kind_shape`, `products_surface_publication_closed`; reviewed runner);
`apps/api/test/rooms.e2e.ts:23`; `apps/api/src/admin/admin-placement.controller.ts:111` (comment); `catalog.module.ts`, `admin.module.ts` (controller/provider removal); `product-kind.migration-check.ts` (deleted);
`surface-admission.db-check.ts`, `run-surface-admission.cjs`, `vitest.surface-admission.config.ts` and the `test:surface-admission:reviewed` script in `apps/api/package.json` (renamed `surface-integrity`, matrix rewritten);
`prisma/preconditions/20261027213000_surface_draft_admission.precheck.sql` (replaced by the new precheck, 12); `test/helpers/surface-world.ts`, `recess-fixture.ts`, `product-family.db-check.ts`, every spec found by `grep SURFACE`;
web e2e: `vendor-surface-product.spec.ts:35-36` (looks up `zemin-ve-duvar`/`parke`), `surface-products.spec.ts`, `structure-materials.spec.ts` (seeded categories). Checksums: runners compare applied `_prisma_migrations` checksums to the checkout
(`migration-history.cjs`) and refuse old-file DBs; the rebuilt DBs carry the new ones.

## 9. Tests, including the base-to-head chain job that becomes CI
New `apps/api/test/run-migration-chain.cjs` (script `test:migration-chain`; scratch `chain_*` DBs created and `DROP … WITH (FORCE)` on the CI Postgres superuser; local-host guard from `chain.cjs`; never a named dev DB),
CI step in the API integration job before `pnpm db:deploy`, checkout with `fetch-depth: 0`:
- **S1 empty to head** with the real `prisma migrate deploy` (named regression for `type "ProductKind" already exists`).
- **S2 base then head** (the live path) with real `migrate deploy`: apply the migration dirs of the **base** (parameter: PR base SHA via `git archive`, or the last release tag), insert fixtures from a base-versioned SQL file valid on the base schema
  (ACTIVE SURFACE + spec + variants + image; DRAFT LITRE paint; OBJECT door with opening spec; a design referencing them), then deploy head. Assert fingerprints equal, kinds preserved, `migrate status` clean. Standing job, not tied to "main".
- **S3 row-level contract** (S1 DB): all architect-proved refusals, plus autocommit SURFACE insert refused, `product_opening_spec_object_only`, spec update +1 (and +2 with a product column), no-op +0.
- **S4 drift:** `prisma migrate diff --from-migrations … --to-schema … --exit-code` with `datasource.shadowDatabaseUrl` in a CI-only `prisma.config.ts` (Prisma 7.10 has no `--shadow-database-url`). It cannot see CHECKs/triggers, so it complements S3.
- **S5 immutability:** `git diff --name-status <base> -- apps/api/prisma/migrations` shows no `M`/`D` for a directory that exists on base (generic, protects every future migration).
- Plus: `pnpm seed` twice (4.5), `api-client check`.
API/web: main's `catalog-surfaces`, `opening-products`, `sharing` e2e and the web surface specs pass with only the category fixture edits (8); new e2e per 5.2/5.3 (kind immutability, activate readiness, takedown then changed ref 422, parity table 400s,
default list returns surfaces, `scene.items` SURFACE still BLOCK). Web unit: kind radio locked on existing products; **vendor form category picker is kind-aware** (SURFACE offers only `yuzey-malzemeleri` leaves) so publish never fails with an unexplained `SURFACE_CATEGORY_INVALID`.

## 10. Part split (each: architect review, code/API reviewers, local commit, no push)
Workspace: **Parts A–E run in a separate `git worktree`** (e.g. `keyif-catalog-v2-03r`) on a branch from `feature/catalog-v2`, never in this worktree (it feeds the running API watch 3100/web 5273 on `keyif_catalog` and holds untracked handoff files),
and never against `keyif_catalog`. They use **disposable scratch DBs** (fresh DB, `migrate deploy`, `seed`, run): `keyif_catalog_e2e` carries `-next` migrations (`28120000`, `28160000`) that this tree lacks, so the history guard would refuse it.
| Part | Content | Gate |
| --- | --- | --- |
| 03r-A merge | `git merge origin/main` (26 conflicts: editor, i18n union, `designs.service.ts`, controllers, DTOs, seed); take main's generated client then regenerate; fix duplicate enums AND the duplicate `kind`/relations in `model Product`; take OUR side of the kind-check hunks (5.3 parity) | `prisma validate`, typecheck, web/engine unit |
| 03r-B migrations | 4 + schema + deletion of the dead profile code/routes/tests/specs (so B compiles) + seed/fixture transactions (4.5) + runner (9) + renames (8) | S1–S5, `pnpm seed` twice, typecheck, lint |
| 03r-C API | 5.1–5.3: readiness at activate, kind-aware reads/admin, parity pre-checks, design ref rules, kind-aware picker | unit + e2e on a scratch DB |
| 03r-D seed/web e2e | 6, Playwright spec edits (8) | seed twice = no change; specs green |
| 03r-E docs | banner on 03a/03c, 05h runbook, CV2-04 rev 3, CV2-00/01 notes | review |
| 03r-F local repair | 11, once on the merged `-next` tree | counts, orphan scan, fingerprints |
| 03r-G forward merge | merge into `feature/catalog-v2-next`; re-run 05v-1 and 14a reviewed runners on a merged-tree chain | all reviewed runners green |

## 11. Local database repair (keyif_catalog, keyif_catalog_e2e)
Read-only facts: `keyif_catalog` 312 ACTIVE + 1 DELETED OBJECT, 2 DELETED SURFACE test drafts (NULL dims, no images/favourites) with 2 profile rows, `designs` **84 rows (5 not deleted)**, 267 `catalog_source_products`, last migration
`20261028160000`, `spatial_ref_sys` 8,500 rows; `keyif_catalog_e2e` 86 OBJECT, 12 designs, no SURFACE. A guarded in-place inverse is rejected (dropping `kind` cascades into the 05v-1 `UPDATE OF "kind"` trigger, plus hand-edited #25 SQL and manual
history rows). Rebuild instead, once, on the merged `-next` tree, by the orchestrator. Owner answer 4: dev API/web/worker may be stopped any time (no tmux touched here).
1. Backup outside the repo (0700): `docker exec keyif-postgres-1 pg_dump -U keyif -Fc keyif_catalog` (and `_e2e`); record size, sha256, `pg_restore -l | wc -l`. (`psql`/`pg_dump` are not on the host PATH; `keyif` is a superuser.)
2. Fingerprint the source: row count and `md5(jsonb_agg(to_jsonb(t) ORDER BY <pk>))` for **every** public table (generated from `pg_tables`), saved as `before.json`. Expect 313 OBJECT products, 84 designs.
3. `CREATE DATABASE kc_new`; `prisma migrate deploy` from the merged tree. `CREATE DATABASE kc_old` from the dump.
4. In `kc_old` only: list the 2 SURFACE ids, require `DELETED` with no image/variant/asset/request/bundle/design reference (else abort), delete them (profiles cascade).
5. **In `kc_new`: `TRUNCATE` every public table except `_prisma_migrations` and `spatial_ref_sys` in one `TRUNCATE … CASCADE`** (list generated from `pg_tables`). Migrations seed random-id rows (`catalog_v2_tree` uses `gen_random_uuid()`), and a data-only restore on top
   collides (`categories_slug_key`) or leaves dangling FKs hidden by `--disable-triggers`. Then `pg_dump --data-only --disable-triggers -Fc kc_old` and `pg_restore --data-only --disable-triggers -L <list>`, list excluding `_prisma_migrations`, `spatial_ref_sys` and `product_surface_profiles`.
6. Verify: **orphan scan over every FK in `pg_constraint`** (child key not null with no parent row) = 0; fingerprints of all tables equal `before.json` (`products` without the two removed rows; migration-seeded tables equal the source because they were replaced, not merged); preflight re-run clean;
   reviewed runners pass; `migrate status` clean; `pnpm seed` twice no change; `GET /products/batch` for 5 sample ids returns the same payloads.
7. Cutover after the services are stopped: `ALTER DATABASE keyif_catalog RENAME TO keyif_catalog_pre_cv2_03r; ALTER DATABASE kc_new RENAME TO keyif_catalog;` restart; Redis DB 3 and bucket unchanged. Rollback = swap the names back; drop the old DB only after owner acceptance.
8. `keyif_catalog_e2e`: same (step 4 skipped); disposable, so on any failure `DROP`/`CREATE`, `migrate deploy`, seed.
9. `pnpm db:generate`; rerun reviewed runners (new checksums).

## 12. Live deploy order (each step needs the owner's explicit go and a manual backup)
Live already runs main incl. #28 (the bootstrap and its docs/Dockerfile/`.env` example are on main; the importer snapshot/apply/cli parts ride with #27).
1. Merge reworked PR #27 after CI green (S1–S5, `pnpm seed`, `api-client check`).
2. **Standalone read-only live precheck** (`apps/api/prisma/preconditions/20261027213000_surface_integrity.precheck.sql`, the same predicates as the migration preflight; a test compares the two texts), run via the runbook's `c exec psql` helper (05h step 3 / 1.1) immediately before the deploy. In the window since
   today's main deploy vendors can create SURFACE rows that are valid for #25 yet trip the new guards (product `stock`, a bundle membership, a model request, duplicate `targets`, LITRE paint shape). Policy on a hit: the deploy stops; a separately reviewed repair statement, never a silent UPDATE inside the migration; owner decides (Q1).
3. Backup, `infra/deploy.sh origin/main`: `migrate deploy` applies our migrations (older timestamps) on top of the 25 on live; the in-migration preflight is the second fence (fail-closed, deploy stops before restart).
4. Continue the 05h runbook from its step 3 (importer self-check, R2 upload, apply). The old 03c precondition is gone.

## 13. PR note for Dilara / testers (post in PR #27 before pushing the rework; I contact no one)
> DBs built from #27 (`feature/catalog-v2`) need `prisma migrate reset` after this rework (03a/03c are replaced by one incremental migration). DBs built from `main` are unaffected: `migrate deploy`/`migrate dev` applies the pending older migrations. The rework also removes #25's kind conversion on existing products (D6).

## 14. Risks and non-goals
- The merge is the largest risk; Part A keeps behaviour changes out of the merge commit.
- Reopening public SURFACE reads is deliberate; each row has a test so no OBJECT-only consumer silently widens.
- Without the revision token, concurrent edits follow main's last-write semantics; content-version bumps still invalidate moderation.
- Non-goals: appearance/licence versioning (03d), scene-reference/area changes (main ships them), surface families, editor UX.

## 15. Architect findings resolution (rev 2)
| # | Finding | Resolution |
| --- | --- | --- |
| 1 | deferred trigger breaks `seedSurfaces`/CI seed | 4.5, Part B gate "seed twice", S3 autocommit case, fixtures listed (8) |
| 2 | data-only restore corrupts data; designs figure | 11 steps 2, 5, 6 (TRUNCATE, exclusions, orphan scan, all-table fingerprints, 84 designs) |
| 3 | guard parity, duplicate targets, Part A sides | 5.3 parity table, unique-targets refine, "take our side" in Part A; SURFACE variant stock = D5 accepted gap |
| 4 | live state, precheck | 1, 12 (step 1/Q4 dropped, standalone precheck), 13 |
| 5 | worktree, scratch DBs, B/C cut, duplicate `kind` | 10, 4.3 |
| 6 | CI runner | 9 (real deploy, base SHA, generic immutability, shadow URL via config) |
| 7 | category rule scope, Playwright, picker | D2, 5.2, 8, 9 |
| 8 | takenDownAt/vendor approval | 5.2 |
| 9 | paint preflight, categories, opening guard, +2 note | 4.2 steps 2, 7, 9; 6; 3 |
| 10 | inventory, placeholders, D6, D9 CHECK | 8, D3, D6, 7 |
| 11–14 | wording, CV2-04 adjustments, deletion safety, consumer table | D3/D6, 7, 13, 5.3 |

## Owner questions (Türkçe, sadece gerçek karar)
1. **Canlı ön kontrol:** `main` bugün canlıya çıktı; araya satıcıların oluşturduğu yüzey ürünleri girmiş olabilir ve yeni korumalara takılabilir. Ön kontrol bir satır bulursa önerim: deploy durur, satır incelenir, ayrı ve gözden geçirilmiş bir düzeltme ile elle onarılır (migration içinde sessiz UPDATE yok). Uygun mu?

## Owner answers (2026-10-28, binding)
1. Yes: add the `hali-kaplama` and `tas` leaves under `yuzey-malzemeleri`.
2. Yes: a surface must sit under `yuzey-malzemeleri` when it is published.
3. Admin takedown and review of surfaces use the existing admin products list.
4. The local dev API, web and worker may be stopped for the DB cutover at any time.

## Implementation notes (2026-10-29, after the independent review)
- **Admin moderation of surfaces:** the six check keys are reused with these meanings for a SURFACE: `images` needs one image, `dimensions` is price above zero plus the repeat tile and coats in range, `category` is the surface-root rule, and `materials` and
  `placement` are not applicable (always pass, and the admin UI hides them; the detail page shows the surface summary instead of the placeholder size and the 3D chip). Not applicable checks never count towards `risk.highFailedChecks`, so a finish
  is scored on fewer checks than an object; that is intended.
- **Chain runner:** S2b ("fail-closed on a violating base row") retires itself (skips) as soon as the base already carries `products_surface_commercial`; S3 uses its own head-schema fixture (`chain-head.sql`), S2 the base-versioned `chain-base.sql`.
- **Preflight and precheck** also refuse an infinite SURFACE price; the standalone precheck prints a NOTICE with the number of ACTIVE surfaces outside `yuzey-malzemeleri` (informational: they stay public, but an edit answers 400 `SURFACE_CATEGORY_INVALID` until moved).
- **Public share:** an already shared link no longer lists a taken-down product. Product-bound surface and opening finishes are still not part of the shared payload (inherited from main).
- **Payload note:** public list cards no longer carry the `surface`/`opening` objects at runtime (they were never in the OpenAPI schema); batch and detail still do.
