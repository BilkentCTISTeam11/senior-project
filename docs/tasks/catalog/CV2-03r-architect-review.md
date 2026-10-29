# CV2-03r architect review

Reviewed: `docs/tasks/catalog/CV2-03r-surface-rebase-on-main.md` (264 lines) on `feature/catalog-v2-next` (19dc881), against
`origin/main` dc1e729 (#25 c6a34af, #26, #28 bootstrap), the 03a/03c migrations and code, and the dependents 05b-2, CV2-12, 14a, 05v-1, CV2-04.
Read-only. No dev server, tmux, branch or named database was touched; all proofs ran on throwaway databases (`rev_live`, `rev_dev`,
`rev_shadow`, all dropped) built with the repo's own `prisma` 7.10.0 binary from a scratch directory.

## Verdict: APPROVE WITH CHANGES

The direction is right: layer one incremental, fail-closed migration on #25's tables, keep #25's API as canonical, delete our parallel
profile model. The SQL shape is sound. I proved the following on scratch databases:

- The 37-directory chain (main's three + ours minus 03a/03c + the draft `20261027213000_surface_integrity_on_specs`) applies with
  `prisma migrate deploy`.
- The live path works through Prisma, not only through the raw-pg loop. I deployed main's set first (up to and including #26's
  `20261026192410`) and inserted live-like rows: an ACTIVE SURFACE with spec, a DRAFT LITRE paint, an OBJECT door with an opening spec.
  Then I deployed the full directory. Prisma applies the interleaved older timestamps (`20261022…`–`20261025…`) after `20261026192410`.
  The products md5 before and after was identical (`548915e0f51ae4d42f675a7c2f5704c6`), and kinds and content versions were unchanged.
- `prisma migrate dev` on a main-built DB also applies those pending older migrations (no reset prompt), so developers on main are fine.
- Row-level contract (all behaved as specced): kind change refused (23514, `products_kind_immutable`), same-kind update allowed;
  OBJECT + spec refused at commit; SURFACE without spec refused at commit; nested product+spec insert in one transaction is accepted;
  variant on SURFACE allowed; `bundle_members` on SURFACE refused; stock, `is_bundle` and non-TRY currency on SURFACE refused;
  dims 0 and NaN refused; targets empty and duplicate refused; LITRE with a map, or without coverage, refused; spec delete while the
  product exists refused; product hard delete cascades cleanly; spec update bumps `content_version` once, a no-op update does not.

Three things must change before implementation starts (findings 1, 2, 3). The rest are accuracy and scope corrections.

## Findings

### 1. HIGH: the deferred spec-consistency triggers break main's own `seedSurfaces` and therefore CI `pnpm seed`

Spec: section 4.2 step 8 (line 78) and section 6 (lines 145-154), which says only "keep `seedSurfaces`".

Main's `apps/api/prisma/seed/surfaces.ts` (lines ~148-175) runs `prisma.product.upsert(... kind:'SURFACE')`. A separate
`prisma.productSurfaceSpec.upsert` follows as its own statement. Each statement commits alone. With
`products_surface_spec_consistency_trg` deferred to commit, the first commit raises `A SURFACE product requires a surface spec`.
I reproduced this on the scratch DB: an autocommit `INSERT INTO products ... kind='SURFACE'` fails and leaves 0 rows; the same pair
inside `BEGIN … COMMIT` succeeds.

Consequences:
- `.github/workflows/ci.yml` runs `pnpm db:deploy` and then `pnpm seed` ("Seed (plans + admin + demo catalog)") before `test:e2e`. CI goes red.
- Local `pnpm seed` and every e2e DB rebuild fail.
- Any test fixture or helper that creates a SURFACE with two statements fails the same way. Main's HTTP create path is safe because it
  uses a nested `surface: { create }`.

Fix: put the seed's product+spec writes into one `prisma.$transaction` (or a nested create/upsert), and move this from Part D to Part B.
Part B's gate must include "`pnpm seed` twice on a chain-built DB". Add an S3 case (autocommit SURFACE insert refused) and list
`test/helpers/surface-world.ts`, `recess-fixture.ts` and `product-family.db-check.ts` fixtures as "must create product+spec in one transaction".

### 2. HIGH: section 11 step 5 (data-only restore into a migrated DB) corrupts data silently

Spec: lines 231-236, especially 233.

Migrations seed data with random ids: `20261022101000_catalog_v2_tree` uses `gen_random_uuid()` for about 115 categories, plus
`category_placement_rules`, `placement_types` and `policies`. A data-only restore into `kc_new` collides with those rows. I reproduced
it on a scratch DB built from the chain, restoring a data-only dump of `keyif_catalog` (`categories`, `category_placement_rules`):

- `categories` COPY fails on `categories_slug_key` (`kirlent`). The whole COPY is aborted, so the table keeps the migration's random
  ids and none of the 114 real ids.
- `category_placement_rules` COPY succeeds: 186 rows, of which 93 have `category_id` values that do not exist in `categories`.
  `--disable-triggers` hides the broken FKs. Every `products.category_id` in the copy would dangle as well.
- `spatial_ref_sys` (PostGIS, 8,500 rows) would also collide unless it is excluded from the list.

Step 6's fingerprints would detect the mismatch, but the procedure as written cannot succeed. Corrected procedure:
1. After `migrate deploy` on `kc_new`, `TRUNCATE` every public table except `_prisma_migrations` and `spatial_ref_sys` (generate the list
   from `pg_tables`; `TRUNCATE … CASCADE` in one statement).
2. Restore the data-only dump with `-L` excluding `_prisma_migrations`, `spatial_ref_sys` and `product_surface_profiles`.
3. Because `--disable-triggers` bypasses the FKs, run a generated orphan scan over every FK in `pg_constraint` (child key not null and
   no parent row) and require zero.
4. Fingerprint all public tables, not the hand-picked list in step 2. Compare `products` without the two removed rows.
5. After the copy, assert that the migration-seeded tables equal the source (they were replaced, not merged). Migration-created rows
   that do not exist in the source are not carried over, so confirm none exist (the draft's step 9 would add two categories, see finding 9).

Also, the "Expected: 313 OBJECT products, 5 designs" fingerprint (line 229) is wrong for designs. `designs` has 84 rows (5 with
`deleted_at IS NULL`), and the whole-table md5 covers all 84. I verified the other quoted facts read-only: 312 ACTIVE + 1 DELETED OBJECT,
2 DELETED SURFACE (no images or favourites) with 2 profile rows, 267 `catalog_source_products` (534 images, 267 models), 27 users,
last migration `20261028160000`. The e2e DB has 86 OBJECT, 12 designs, 0 profiles, same last migration.

Alternative worth one paragraph: an in-place alignment would skip the copy entirely. Drop the 03a/03c objects but keep the `kind`
column, the `ProductKind` type and the `SurfaceTarget` type, which are label-identical to main's. Create only main's missing objects
by hand, delete the two `_prisma_migrations` rows, and `migrate resolve --applied 20261011173430`. I still prefer the rebuild: dropping
the `kind` column cascades into the 05v-1 trigger `product_family_members_*` (`UPDATE OF "kind"`), which is why the author rejected
in-place. The corrected copy keeps the rename-based rollback.

### 3. MEDIUM-HIGH: DB guards that user input can reach are not paired with 400s; main has holes the spec does not list

Spec: section 5.3 (lines 133-143), D5 (line 31), section 9 (lines 203-206).

Main's API does not know the new OBJECT-only guards and `products_surface_*` constraints. These paths reach the DB and become a
500 (23514):

- Duplicate `targets`: `surfaceSpecSchema` (`origin/main:apps/api/src/catalog/surface-spec.ts`) and `SurfaceSpecDto` allow
  `["FLOOR","FLOOR"]`, but `surface_spec_targets_valid` refuses it. Add a unique refine so it returns `SURFACE_SPEC_INVALID` (field `targets`).
- `assertBundleMembers` (main `vendor-products.controller.ts` ~line 470) selects `{id, isBundle}` with no kind filter. A SURFACE member
  hits `bundle_members_object_parents`. Add `kind: 'OBJECT'` so it returns 400 `BUNDLE_MEMBER_UNKNOWN`.
- Main's `POST /vendor/model-requests` has no kind check. Main's vendor stock bulk update (`vendor-stock.controller.ts` ~lines 214-236)
  and CSV import (`vendor-imports.service.ts` ~319) have no kind filter, so a SURFACE product with `stock` hits
  `products_surface_commercial`.

Our branch already filters stock, imports and model requests. The spec says they "stay OBJECT-only", but Part A (merge) must say
explicitly "take OUR side of these hunks", otherwise the resolution toward main silently reintroduces the 500s. Add an explicit
parity table (DB guard, API pre-check, test) to section 5. Section 9's "boundary row per 5.3" should be an e2e assertion of status 400
(not 500) for each of: bundle member, model request, stock PATCH, CSV match, asset route, duplicate target.

Also (low): D5 allows variants on SURFACE, but `products_surface_commercial` only constrains product-level stock, so SURFACE
*variants* can still carry `stock`/`min_stock`/`lead_time_days`. Decide and document, because 3D-less area-priced goods with unit stock
are the very inconsistency the constraint prevents at product level.

### 4. MEDIUM: section 12 (live order) is stale and lacks a precheck

Spec: lines 242-249, owner question 4 (line 263).

- Step 1 is done. #28 `fix(ops): bootstrap a fresh live database` is MERGED (f9a3ab2, merge dc1e729, 2026-10-28 20:30Z), carrying the
  same bootstrap as our `385ee1d`. What remains only on our branch from that commit is the importer snapshot/apply/cli change, the
  `.dockerignore`, `infra/.env.production.example`, `api.Dockerfile` and the 05h docs. These ride with #27. Drop owner question 4 and
  step 1, and fix line 244's "land its bootstrap part as a separate PR".
- Step 2 is in progress now. In the window between main on live and our deploy, #25 lets vendors on live create SURFACE rows. Those
  rows are valid for #25 but can break the new preflight: product `stock`, a bundle membership, or a model request on a SURFACE
  (finding 3 shows main permits all three). The preflight aborts the deploy (fail-closed, and `infra/deploy.sh` stops with the
  `migrate` logs before restart), which is the intended behaviour. The runbook should still carry:
  a standalone read-only copy of the preflight SQL to run on live immediately before step 4, with the owner's agreed policy for a hit
  (manual repair by a reviewed statement, never a silent UPDATE in the migration). Adding it to 05h step 3 is enough.
- Step 3's gate "S1-S5 green" also needs "`pnpm seed` green" (finding 1) and `api-client check` (already stated).

### 5. MEDIUM: part split and workspace logistics

Spec: lines 208-218, 225.

- Part A says "work on a new branch from `feature/catalog-v2`". In this worktree that swaps files under the running dev API watch
  (`catalog-codex %82`, port 3100) and web (`%71`, 5273), both pointed at `keyif_catalog`. A schema/client change under a running watcher
  with an un-migrated DB breaks the owner's dev session, and there are untracked `CV2-03-assets-handoff.md` and `assets/` here.
  Use a separate `git worktree` (for example `keyif-catalog-v2-03r`) for Parts A-E, and never run Parts A-E against `keyif_catalog`.
- Parts B/C need an e2e DB at the reduced chain, but `keyif_catalog_e2e` has the -next migrations (`28120000`, `28160000`) that the
  `feature/catalog-v2` tree lacks. The migration-history guard refuses such a DB. The e2e DB is disposable (the spec says so in step 8),
  so treat it as such in every part: create a fresh scratch DB, `migrate deploy`, `seed`, run. Only `keyif_catalog` needs the copy, once, in F.
  Say this in section 10.
- Part B is not independently green. Dropping `ProductSurfaceProfile` from the schema breaks the compile of
  `surface-products.service.ts`, `vendor-surface-products.controller.ts`, `admin-surface-products.controller.ts`, `surface-readiness.ts`
  and tests. Either fold the deletion of those files (section 5.1's removed rows) into B, or give B the gate "prisma validate + S1-S5 only,
  no typecheck" and say so. The first is cleaner: B = schema + migration + deletion of the dead profile code and routes; C = rewire reads, readiness, admin.
- Part A merge detail: the schema auto-merge also duplicates the `kind` field and `surface`/`opening` relations inside `model Product`
  (ours at the top, main's lower), not only the enums. Name it so the implementer does not stop at `ProductKind`/`SurfaceTarget`.
- The F -> G sequencing is good. Note G must re-run the families (05v-1) and fixture-types (14a) reviewed runners on a chain built
  from the merged tree, since their fixtures change (spec line 175).

### 6. MEDIUM: migration-chain CI runner design

Spec: section 9, lines 188-201.

- S1 (empty to head) is already what `ci.yml` does through `pnpm db:deploy`. It is useful as a named regression, but the new value is S2-S4.
  Implement S1 and S2 with the real `prisma migrate deploy`, not the raw-`pg` loop of `chain.cjs`: Prisma's ordering, history table
  and checksum handling are what live uses, and I proved they handle the interleaving.
- S2's baseline "git archive of `origin/main`, or the frozen name+sha256 list" fails in PR CI: `actions/checkout` uses depth 1, so
  `origin/main` is absent, and after #27 merges "main-owned" is meaningless. Make the baseline a parameter (PR base SHA with
  `fetch-depth: 0`, or the last release tag), so this becomes a standing job: "apply base migrations, insert fixtures, apply head, assert
  fingerprints and `migrate status`". The fixtures must be valid on the *base* schema, so keep them in a base-versioned SQL file.
- S5 (frozen sha256 of three main-owned directories) is a one-time ceremony. Replace it with a generic rule:
  `git diff --name-status <base> -- apps/api/prisma/migrations` must show no `M`/`D` for a directory that exists on base. That rule
  also protects every future migration, and it would have flagged our own first mistake.
- S4: `prisma migrate diff --shadow-database-url` does not exist in Prisma 7.10.0 (`unknown or unexpected option`). It works with
  `datasource.shadowDatabaseUrl` in a CI-only `prisma.config.ts`. I ran `--from-migrations … --to-schema … --exit-code` on main's own
  tree: "No difference detected". Note S4 cannot see CHECKs and triggers, so it complements, not replaces, S3.
- The runner needs `CREATE DATABASE`/`DROP DATABASE … WITH (FORCE)`: fine on the compose `keyif` superuser, and keep the local-host
  guard from `chain.cjs`.

### 7. MEDIUM: D2 category rule is stricter than needed and the spec misses the web e2e files it breaks

Spec: D2 (line 27), section 5.2 (lines 127-128), D8 (line 34), section 9 (line 203), Q2 (line 261).

- The rule applies at "create/PATCH of a draft" as well as at activate. That breaks more of #25 than necessary: its API e2e
  (`catalog-surfaces.e2e.ts`) creates drafts under a root `depth: 0` category with `slug: stamp`. Enforce the `yuzey-malzemeleri` chain
  at activate, and on a category change of an ACTIVE surface, and leave draft create/PATCH as #25 has it (`assertLeafCategory`).
  The fixture edit then touches only the activate step.
- Not adopting `zemin-ve-duvar` (D8) breaks main's Playwright specs that look the slug up from the seeded tree:
  `apps/web/e2e/vendor-surface-product.spec.ts:35-36` (`slug === 'zemin-ve-duvar'`, child `parke`), and likely `surface-products.spec.ts`
  (11 SURFACE mentions) and `structure-materials.spec.ts`. Section 9 says only "except the category fixture". List these files in
  sections 8 and 9.
- The vendor form must restrict the category picker by kind (two-level selects "Ana kategori" -> "Alt kategori" in
  `VendorProductEditPage.tsx`). Otherwise a vendor picks any leaf and gets an unexplained `SURFACE_CATEGORY_INVALID` at publish.
  The spec's only web change is locking the kind radio (line 32). Add it to the web unit scope.

### 8. MEDIUM: admin takedown of a SURFACE does not stop design selection

Spec: section 5.2 (lines 129-130), section 5.3 `catalogFor` row (line 139).

Main's `designs.service.ts` (~lines 141-153, the `SURFACE_PRODUCT_INVALID` rule) and the `OPENING_PRODUCT_INVALID` rule (~lines 176-181)
test `status === 'ACTIVE'`, `deletedAt`, `kind` and target membership. They do not test `takenDownAt` or the vendor's `APPROVED` status.
The spec re-enables admin takeDown/restore for SURFACE, but a taken-down surface can still be newly chosen in a design and priced.
Add `takenDownAt IS NULL` and `vendor.status = 'APPROVED'` to both rules, in `catalogFor`, and in the `surfaceLines` cost path
(to match `PUBLIC_WHERE`). Keep the "unchanged stale refs still save" behaviour. Add an e2e: take down, then a changed ref returns 422.

### 9. LOW-MEDIUM: migration SQL gaps

Spec: section 4.2, lines 62-82; draft at the scratchpad path in line 98.

- The draft preflight does not check the `surface_spec_paint_shape` predicate (LITRE without hex/coverage or with a map), although
  line 68 promises "spec rows outside the CHECK ranges". If such a row exists, `ADD CONSTRAINT` fails the migration atomically but with
  the generic message and no counts or ids. Add the predicate to the preflight. Also make the preflight messages list up to 20 ids as
  03c did (the draft prints counts only).
- Step 9 (insert `hali-kaplama` and `tas` categories) is DML inside an integrity migration, contradicting step 10 and the
  fail-closed posture. It couples the migration to a taxonomy question (Q1) and uses `gen_random_uuid()`. The two categories only serve
  main's *dev* demo seed, which never runs on live. Put them in `seed/catalog.json` under `yuzey-malzemeleri` (or re-point the two demos),
  or add them in the CV2-02 tree lineage if they are real taxonomy. Remove step 9 from 03r.
- No DB-level counterpart exists for "a SURFACE cannot have an opening spec" and "an opening spec requires WALL anchor". Main enforces
  both only in `assertProductSpecs`. Either add the symmetric `product_opening_spec_object_only` guard now (cheap, same pattern) or
  record it as deferred to 04a, which section 7 already describes. Pick one explicitly.
- The `surface_spec_content_touch_trg` bumps `content_version` once per spec UPDATE, and `products_content_touch` bumps it again when
  the same transaction also updates product columns (vendor PATCH). I observed +2 in one transaction. This is harmless for moderation
  (equality compare) but should be documented so nobody asserts "+1" in tests.
- The consistency triggers fire once per product INSERT. The ~7,500-row ABO import (all OBJECT) pays a deferred-trigger lookup per row at
  commit. Negligible, but state it in the 05b/05e import notes so the first live import is not a surprise.

### 10. LOW: file inventory in section 8 is incomplete

Spec: lines 179-186.

Also reference the removed names or null-dims assumptions: `apps/api/test/promotion-locks.db-check.ts` lines 186-187 and 258-259
(asserts `products_kind_shape` and `products_surface_publication_closed`; this is a reviewed runner), `apps/api/test/rooms.e2e.ts:23`,
`apps/api/src/admin/admin-placement.controller.ts:111` (comment), `apps/api/src/catalog/catalog.module.ts`, `apps/api/src/admin/admin.module.ts`,
`apps/worker/test/asset-target.db-check.ts` (the expected constraint list at lines ~100-102 as well as the migration name at 107), plus
`package.json` script entries and the web e2e files from finding 7. The `object-product.ts` guards "valid no-ops on narrower types"
(line 91) can trip `@typescript-eslint/no-unnecessary-condition` if enabled; run `pnpm lint` in Part B and delete the guards if so.

### 11. LOW: D3 and D6 wording

- D3 (line 29) calls SURFACE dims "informational (tile/plank size, thickness)". #25 stores a placeholder `1/1/0.01`; the tile size lives
  in `repeat_width/height`. Call them placeholders, and exclude SURFACE rows from any dims-based statistics or cost views
  (`admin-costs.controller.ts` has four OBJECT filters to revisit).
- D6 is right, but state that it removes a #25 capability: main's vendor edit page lets the kind radio change on an existing product
  (`VendorProductEditPage.tsx:735-746`) and `surfaceUpdateData` implements the conversion (`surface-spec.ts:89-117`, including
  `surface: { delete: true }`). With our delete guard, any conversion that slips past the new 400 becomes a 500, so the check must run
  before the transaction and before `surfaceUpdateData`. Also note `UpdateProductDto extends PartialType(CreateProductDto)` inherits
  `kind`; either drop `kind` from the update DTO or reject it when different. Tell Dilara before merge, since it changes her feature.

### 12. LOW: D9 / CV2-04

Spec: section 7, lines 156-166.

Sound. `product_opening_specs` as the only table, with the "bound opening product" discriminator moving to `clear_width IS NOT NULL`, is
the right call; main's `OpeningFinishSchema` already has `productId`/`variantId` (`scene-schema/src/index.ts:338-345`) and its
`designs.service` fits doors by `opening.openingType`. Adjustments:
- For hinged doors `leaves` duplicates `SINGLE_LEAF`/`DOUBLE_LEAF`. Specify a CHECK tying them, otherwise "never stored twice" is false.
- `ALTER TYPE … ADD VALUE` is irreversible and, under Prisma's per-file transaction, correctly needs its own migration (04a-1). Say
  explicitly that the rollback story for 04a-1 is forward-only.
- `designs.service` compares `p.opening?.openingType !== types.get(openingId)`, so a CURTAIN/ROD product will be refused as an opening
  finish, which is the intended outcome. Add an e2e for it in 04a.
- CV2-04 architect review line 89 (stale client drops `OpeningFinish.productId`) is partly moot now that main ships the field.

### 13. Safety of deleting and replacing 03a/03c (question 1)

Safe for live, with one communication step.

- Live never had them. Live's last migration is 20261006190000 (task note), and `infra/deploy.sh` deploys the named ref only.
- Local `keyif_catalog` and `keyif_catalog_e2e` have them (`_prisma_migrations` shows 35 rows ending `20261028160000`), as the spec says.
- They are not only local. `origin/feature/catalog-v2` (016b0d0) contains both directories, and PR #27 has been open since
  2026-10-28 12:21Z. CI databases are ephemeral, so no residue. A teammate who checked out #27 and ran `migrate dev` has them applied. That
  DB cannot also hold main's #25 migration (the type collision), so the only affected people are those who tested #27 on a DB built from
  it: they need `prisma migrate reset`. Developers on main are unaffected (verified above). I cannot know of such databases; the
  owner should relay one line in the PR before pushing the rework. I did not contact anyone.
- Not force-pushing is possible: the rework is an ordinary merge commit that deletes two directories and adds one, so PR history is preserved.
- The M7/M8 branches and databases do not contain either migration.

Reusing the `20261027213000` slot for a differently named directory is fine for the same reason.

### 14. Reopening 03b OBJECT-only reads (section 5.3)

Direction is correct (main's behaviour: `kind` filter honoured, both kinds public by default, `has3d:false`/`asset:null` for SURFACE).
Two additions:
- Every `/products` consumer that does not pass `kind` now shows surfaces: mobile lists, home sections (`home.service.ts` `PUBLIC_PRODUCT`),
  favourites, vendor public counts, related products (`products.service.ts` ~410). The spec lists most as "follow main". Add a short
  consumer table with the `kind` each should send (editor object sheet: OBJECT; web catalogue pages: both; mobile: decide) so the
  decision is deliberate rather than whatever the merge leaves.
- Category counts and facets should be checked once, since an object category such as `parke` can now count surfaces.

### Verified claims that need no change

- D1/D4: replacing 03a/03c with one incremental migration; the draft SQL applies and is idempotent in effect.
- D5: variants on SURFACE allowed; `assets_3d`, `model_requests`, `bundle_members` guarded; families OBJECT-only (05v-1 trigger already rejects
  SURFACE).
- D7: no web or mobile source uses the removed `vendor/surface-products` / `admin/surface-products` routes (only the generated schema does).
- 05b-2/importer, CV2-12 (27190000/27200000/28150000), 14a (28160000) and 05v-1 (28120000) migrations need no SQL change. They sort after the
  new migration and none references the removed objects (`grep` confirms only 03a/03c and the 05v-1 `kind` references).
- Local fact checks in section 11 (apart from the designs figure) and the `docker exec` constraints (`keyif` is a superuser, so
  `--disable-triggers` is available).

## Required changes before implementation

1. Wrap the seed's SURFACE writes in a transaction, and make "seed twice" a Part B gate (finding 1).
2. Rewrite section 11 step 5 with TRUNCATE-before-restore, the exclusions, an FK orphan scan and all-table fingerprints (finding 2).
3. Add the API/DB parity table and the unique-targets and bundle-member fixes (finding 3).
4. Drop the stale step 1 / Q4, add the live precheck (finding 4).
5. Use a separate worktree and disposable e2e databases, and re-cut B/C (finding 5).
6. Rework the CI runner as a base-to-head job with a generic immutability rule, and S4 via config (finding 6).
7. Move the category rule to activate, fix the web e2e inventory, restrict the vendor-form category picker (finding 7).
8. Add `takenDownAt`/vendor status to the design ref rules (finding 8).
9. Add paint shape to the preflight; remove step 9 data (finding 9).
