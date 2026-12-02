# CV2-03r independent review (code, DB migration, API security)

Reviewed: `origin/feature/catalog-v2` 870d6e8 (PR #27), commits 8f9670f..870d6e8 on top of the previous tip 016b0d0.
Spec: `CV2-03r-surface-rebase-on-main.md` rev 2 (owner answers binding) and `CV2-03r-architect-review.md`.
Method: own detached worktree, scratch databases only (`rev03r_scratch`, `chain_*`, all dropped), a scratch MinIO bucket (removed),
Redis DB 11 (emptied). No named database, dev server or tmux pane was touched. Nothing was committed or pushed.

## Verdict: CHANGES REQUIRED

The rework is sound. The migration is correct, fail-closed, creates none of #25's objects, and applies cleanly from empty and from
main's 25 migrations. The hand-merges of #25/#26/#28 behaviour are faithful. One item must be fixed before merge because it turns the
new CI job red for the next change after #27 lands (finding 1). The rest are small.

## Checks run (worktree at 870d6e8)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile`, package build, `prisma generate` | pass |
| `pnpm typecheck` (all packages, web, mobile, worker, api) | pass |
| `pnpm lint` (`--max-warnings 0`) | pass |
| unit: api 420, web 745, scene-engine 521, mobile 488 | pass |
| unit: worker | 282 pass, 1 file fails: `pipeline.test.ts` needs worker env (no `.env` in the worktree). Environmental, not a regression |
| `test:migration-chain` with `CHAIN_BASE_REF=dc1e729` (main): S1, S3 (35 cases), S2, S2b, S4, S5 | all pass |
| same runner with `CHAIN_BASE_REF=870d6e8` (base = head, i.e. the state after #27 merges) | **S2b FAILS** (finding 1) |
| `api-client check` (openapi export, regenerate, `git diff --exit-code`) | pass, no diff |
| `pnpm seed` on a chain-built scratch DB, then a second and third run | exit 0 each time; see finding 8 |
| API e2e on scratch DB: surface-parity, catalog-surfaces, opening-products, sharing, reviews-customer, structure-openings, rooms, catalog | 8 files, 61 tests pass |
| `psql -At -f -` of the standalone precheck | prints exactly `BEGIN\nDO\nROLLBACK` as the 05h helper expects |
| `promotion-locks.db-check`, `asset-target.db-check`, web Playwright | not run: the first is hard-wired to `keyif_catalog_e2e` (and `CV2_PROMOTION_DB_REVIEWED=1`), the others need live servers |

## Findings

Severity: HIGH = fix before merge; MEDIUM = fix soon, not a merge blocker on its own; LOW = nit or note.

### 1. HIGH: S2b becomes permanently red once #27 is on main (standing job is a time bomb)
`apps/api/test/run-migration-chain.cjs`, `s2b()` (around lines 183-210); ci.yml "Migration chain" step.

S2b deploys the base, inserts the fixtures, then runs `UPDATE products SET stock = 3 WHERE id = 'chain-surf'` and expects PR #25's schema to
accept it. That only holds while the base does not yet contain `20261027213000_surface_integrity_on_specs`. After #27 merges, every later PR
has a base (main) that already carries `products_surface_commercial`, so the UPDATE itself is refused and S2b fails with
`new row for relation "products" violates check constraint "products_surface_commercial"`. I reproduced it with `CHAIN_BASE_REF=870d6e8`
(S1, S2, S3, S4, S5 pass, S2b fails, exit 1). CI is red for the first PR or push after the merge, and the spec calls this a standing job
(section 9).

Fix: in `s2b`, read `to_regclass`/`pg_constraint` on the freshly deployed base and `record('S2b ...', 'skip', 'the base already carries the
integrity rules')` when `products_surface_commercial` exists. Keep the scenario only for bases that predate the migration, and document that
it retires itself. Add a unit-level check, or CI run, with `CHAIN_BASE_REF` set to head, so this is caught in the PR that introduces S2b.
The 05h runbook sentence "Rehearsed in CI ... scenario S2b" should say "while the base predates the migration".

### 2. MEDIUM: one fixture file serves two schemas (S2 on the base, S3 on head)
`apps/api/test/fixtures/chain-base.sql`, `run-migration-chain.cjs` `s2()` and `s3()`.

The header says the file is "versioned with the BASE schema", but `s3()` runs the same file on the head database. A later PR that adds a
NOT NULL column without default (or renames one) to `users`, `vendor_profiles`, `products`, `designs`, `rooms` or the other tables used there
cannot make one file valid on both the old base and its own head. The author will have to fork the fixture or special-case the runner.
Low risk today, a recurring papercut later.

Fix: either have S3 use its own head-schema fixture (the S3 cases only need a vendor, a category, an OBJECT and a SURFACE), or let the
fixture check `information_schema.columns` for the new column before inserting it (as it already does for the spec tables). Document the rule
in the header.

### 3. MEDIUM: admin moderation reuses the OBJECT check keys for SURFACE, with misleading labels
`apps/api/src/admin/admin-product-moderation.service.ts` (SQL, lines ~87-107); `apps/web/src/pages/admin/AdminProductDetailPage.tsx:167`;
`apps/web/src/admin/products.api.ts:22`.

For a SURFACE the `dimensions` check now means "price above zero and repeat/coats in range", `materials` is forced true, `placement` is
forced true, `images` needs one image, and `category` uses the `yuzey-malzemeleri` rule. The failed-check keys the UI shows are still
`dimensions`, `materials`, `placement`, so a moderator sees "Dimensions" failing for a finish whose price is 0. The detail page also renders
the placeholder `1 x 1 x 0.01 m` size, ignores the `surface`/`opening` payload that the controller now returns, and `hasModel: false` reads as
a missing 3D model. The API behaves correctly (owner answer 3 is met); the labels are wrong.

Fix: add `kind` to the queue row and detail `checks`, and have the UI relabel (`dimensions` -> "Price and tile size", hide `materials` and
`placement`, hide the size line and the 3D line for SURFACE), or give SURFACE its own check keys. At minimum record the reuse in the 03r doc
and the admin docs so it is deliberate. The `failed` count feeds `risk.highFailedChecks`, so forced-true checks lower a surface's risk
score slightly versus an object; confirm that is intended.

### 4. MEDIUM: public share still shows taken-down products (inherited from main, now reachable for SURFACE)
`apps/api/src/sharing/sharing.service.ts` `publicShare()` (the `published` query, ~line 112).

The query filters `status = ACTIVE`, `deletedAt = null`, `vendor.status = APPROVED` but not `takenDownAt`. `editorBatch` then returns the row
(with `available: false`) to anonymous viewers, so an admin takedown does not remove the product from an already shared link. This is #25's
behaviour for objects and is not introduced by 03r. It matters more now because 03r re-enables admin takedown for SURFACE and adds
`takenDownAt` to the design reference rules; the share path is the one public path that still ignores it. Related and also inherited:
`publicShare` builds `ids` from `scene.items` only, so product-bound surface and opening finishes never reach the viewer's `products`.

Fix: add `takenDownAt: null` to the `published` filter (one line), and decide whether finish and opening product ids belong in the shared
payload. Add a sharing e2e: take a product down, the share no longer lists it. Not a blocker for #27 if the owner prefers a separate fix on main.

### 5. LOW: the migration preflight checks `price < 0 OR price = NaN` but the constraint also forbids `Infinity`
`20261027213000_surface_integrity_on_specs/migration.sql` (preflight, commercial-shape block) vs `products_surface_commercial`
(`price < 'Infinity'::numeric`); the standalone precheck is a byte copy, so it has the same gap.

A SURFACE row with an infinite price would pass the preflight and then fail `ADD CONSTRAINT`. The migration is still atomic and fail-closed,
so nothing is applied, but the error is the generic constraint message with no ids. In practice `price` is a constrained `numeric`, which
cannot hold Infinity, so this is theoretical. Fix: add `OR price = 'Infinity'::numeric` to both texts (the unit test compares them).

### 6. LOW: deleting `seed/surfaces.ts`-style leaves from `catalog.json` is justified, but the seeded surface categories are inconsistent
`apps/api/prisma/seed/surfaces.ts` (`demoLeaves`, deviation 1); `seed/catalog.json`.

The `hali-kaplama` and `tas` leaves live in `seedDemoLeaves()` because `seed/catalog.json` is byte-pinned. That is the right call and I
confirmed `git diff 016b0d0 870d6e8` touches no catalogue pin, manifest, `packages/catalog-manifest` file or worker import code. Two side
effects, both minor:
- The seeded surface leaves differ: only `hali-kaplama` and `tas` get a `category_placement_rules` row. `parke`, `fayans`, `boya` and
  `duvar-kagidi` have none in the seeded DB (main's `catalog.ts` carried a rule for each; our `catalog.ts` map is gone). Nothing reads the
  rule for a SURFACE today (moderation `placement_ok` short-circuits on kind), so this is not a bug, but the two sets should match.
- The 03r spec (section 6) says main's `duvar-paneli` category stays; it does not exist in the seeded tree (its two wallpaper-panel products
  were re-homed under `duvar-kagidi`). Update the spec text, or restore the category if a test of main's relies on it. None found.

### 7. LOW: ACTIVE surfaces that are already on live under another category become uneditable until recategorised
`vendor-products.controller.ts` PATCH path (`assertSurfaceReady` for ACTIVE surfaces) and `surface-readiness.ts`.

Owner answer 2 makes the `yuzey-malzemeleri` chain a publish rule, and the rework also applies it to edits of ACTIVE surfaces. A SURFACE a
vendor activated on live under #25 (any leaf) stays public after the deploy, but every later PATCH returns 400 `SURFACE_CATEGORY_INVALID`
until the vendor moves it, and the admin queue marks its category check failed. The vendor form's category picker now offers only the
`yuzey-malzemeleri` subtree for SURFACE, so the fix is available. Live is a fresh bootstrap, so this is probably empty today.
Fix: add a read-only count of ACTIVE SURFACE rows outside the subtree to the 05h precheck output (informational, not a refusal), and tell
vendors in the release note.

### 8. LOW: "seed twice changes nothing" holds for surfaces, not literally for the whole DB
`apps/api/prisma/seed/surfaces.ts`, `catalog.ts` (image replacement).

Seed run 1 -> 2 -> 3 on a chain-built DB all exit 0 (the deferred spec trigger is satisfied by the per-demo `$transaction`; the architect's
finding 1 is fixed). SURFACE rows and specs are content-stable (`content_version` stays 3, `content_updated_at` unchanged, the guard against
rewriting identical image rows works). But `updated_at` moves on every SURFACE upsert, and all 45 OBJECT products get `content_version`
+1 per run because `product images: 45 replaced` deletes and recreates image rows. That OBJECT behaviour is older than 03r. The spec gate
"seed twice = no change" should be worded as "no change to surface content, ids, specs, categories or rules", or the OBJECT image replacement
fixed separately (it also re-queues every seeded product for admin re-review).

### 9. LOW: coverage gaps after deleting the 03b specs
Deleted: `product-object-boundaries.spec.ts`, `vendor-object-boundaries.spec.ts`, `moderation-placement-object.spec.ts`,
`surface-products.spec.ts`, plus the largely removed `catalog/object-boundaries.spec.ts` (96 lines). The deletion is correct because they
asserted the OBJECT-only reads the owner reversed. `surface-parity.e2e.ts` (12 tests) replaces the guard-parity part well. Not covered by any
test I could find:
- a CSV import row that matches a SURFACE (`vendor-imports.service.ts`, `PRODUCT_KIND_UNSUPPORTED`); the stock PATCH path is covered;
- `isBundle: true` and `opening` on a SURFACE through create and PATCH (`SURFACE_SPEC_INVALID` / `OPENING_SPEC_INVALID`);
- category change of an ACTIVE surface, and a texture DELETE on an ACTIVE surface (both re-run readiness);
- the admin moderation SQL for SURFACE (`category_ok`, `images_ok = 1`, `dimensions_ok`) beyond the "category not failed" assertion;
- sharing viewer with a bound surface/opening material (see finding 4);
- `surfaceCategoryEligibleSql` edge cases: inactive ancestor, the root itself (`lvl > 0`), a non-leaf (the unit spec covers the pure part only).
Add these as short e2e cases in `surface-parity.e2e.ts`.

### 10. LOW: smaller notes
- Public list cards used to carry `surface`/`opening` at runtime (undocumented in OpenAPI); `cardsByIds` no longer includes them. No client
  reads them (`SurfaceCatalog` takes the spec from `/products/batch`), so this is fine, but it is a payload change worth one line in the
  PR note. Detail and batch still carry the spec.
- `vendor-surface-textures.controller.ts` (main's code) decodes uploads with sharp's default pixel limit (268 MP); an 8 MB PNG can expand to
  a very large bitmap. Inherited; consider `limitInputPixels` (about 40 MP) there.
- `product_surface_spec_consistency` is a per-row deferred constraint trigger; the 05b/05e import of ~7,500 OBJECT rows pays one lookup per
  row at commit. Negligible and already noted in the spec (4.5).
- A SURFACE variant may still carry stock or lead time (accepted gap D5); nothing reads or sells against it. Keep the 03d reminder.
- The PR note (spec section 13) about `prisma migrate reset` for DBs built from the old #27 tip must actually be posted before others pull.

## Focus-area answers

**1. Merge correctness against main.** Good. I diffed every file both sides changed and checked each main-added line against the tip.
- `editor.store`: the read-only guard is intact (`guardEditing` wraps every action not in `VIEWER_ACTIONS`; the set is identical to main), the
  sharing viewer's `load({ readOnly })`, `openSheet` guard and `publicCost` are present; `floorElevationAt` placement and the curtain/rail and
  spot-recess logic moved into `scene-engine/mountRules.ts` (a faithful port of main's `heightRules`, including `pinnedHeight` with rails and
  `recessOf`). Deleting `heightRules.ts` was the right resolution of a modify/delete conflict.
- `PlacedItemMesh`: main's task 52-A proxy-material fix, 54-E item fade (`applyItemFade`), the grab-height drag and the spot-recess input
  are all present, merged with our recess/surface-pick code. Drag handlers still gate on `editable`.
- `StyleSheets`, `SurfaceCatalog`/`SurfacePicker`, `EditorShell`, share dialog: present; web unit suite (745) passes.
- `products.service`: both kinds public by default, `kind`/`surfaceTarget` filters honoured, `asset: null`, `assetVersions: []`,
  `has3d: false` for SURFACE; `PUBLIC_WHERE` still hides taken-down and unapproved-vendor rows.
- `designs.service`: `takenDownAt` and `vendor.status = APPROVED` added to the SURFACE and OPENING reference rules, `catalogFor` and
  `surfaceLines`; unchanged stale refs still save (e2e passes). A SURFACE id in `scene.items` stays an unknown BLOCK. `productFilter` and the
  `stored` baseline are threaded through `evaluate` correctly, and the sharing call passes the scene as its own baseline, so a viewer never
  sees a BLOCK for a rule that narrowed later.
- `sharing.service`: only the `evaluate` signature changed; the public payload shape test in `sharing.e2e` passes. See finding 4 for the one
  inherited gap.
- `reviews.service`: placing a store's product makes the customer eligible (our change), and #26 moderation paths are untouched.
- #28 bootstrap: the branch copy was kept; the runbook link wording is the only difference. `run-bootstrap.cjs` text still says "categories
  only come from the development seed", which matches the tip.

**2. Migration `20261027213000_surface_integrity_on_specs`.** Correct.
- Creates no type, column or table of #25 (a unit test asserts no `CREATE TYPE/TABLE`, `ADD COLUMN`, `ALTER TYPE`, or top-level data DML).
- Order is preflight, `ACCESS EXCLUSIVE` on products and `SHARE ROW EXCLUSIVE` on the child tables, preflight again, then DDL, inside one
  transaction with `lock_timeout 10s` and `statement_timeout 120s`. A violating row aborts the whole migration with counts and up to 20 ids
  (S2b proves nothing is left behind and the row is untouched).
- It never repairs data. Paint-shape, opening-on-SURFACE and duplicate-target predicates are now in the preflight (architect finding 9).
- The deferred consistency triggers do not break #25 features: nested create/upsert (vendor create, PATCH, opening products) works, the
  seed is fixed, hard delete cascades, kind conversion is the only #25 capability removed (D6, announced in the spec).
- Live path: S2 applies main's 25 migrations, inserts #25-style rows (ACTIVE SURFACE with spec, variants and image, DRAFT LITRE paint, OBJECT
  door with an opening spec, a design), then deploys head (the 10 older-timestamp migrations apply after `20261026192410`); the fixture
  rows are byte-identical afterwards and `migrate status` is clean. Prisma `migrate diff` (S4) shows no drift.
- Standalone precheck equals the preflight body (unit test) and is read-only (`BEGIN READ ONLY ... ROLLBACK`). Only the Infinity nit (5).

**3. Chain runner and CI step.** S1, S2, S3, S4, S5 are sound and pass; S5's generic "no M/D on a base directory" rule is correct, and a
first push or force-push (unresolvable `before`) skips instead of failing. `fetch-depth: 0` is set on the right job. In a PR the
checked-out `HEAD` is the merge commit, which is what S5 needs, and `pull_request.base.sha` is the right base. Defects: findings 1 and 2.
Superuser `CREATE/DROP DATABASE ... WITH (FORCE)` and the local-host guard are correct; no `chain_*` database was left behind.

**4. API.**
- Public SURFACE reads: `kind`, `surface` spec, `has3d: false`, `asset: null`; `has3d=true` filters exclude SURFACE; the editor object sheet
  and opening picker send `kind=OBJECT`. No new unauthenticated exposure beyond the spec's texture URLs.
- Readiness at activate and on edits of ACTIVE surfaces (spec, price, category) works; `SURFACE_CATEGORY_INVALID`/`SURFACE_PRICE_INVALID`
  are returned before any write. There is an unavoidable read-then-write window (as in main), harmless.
- `PRODUCT_KIND_IMMUTABLE` is checked after tenant ownership and before any lookup or write, so it leaks nothing and cannot become a 500.
- Parity 400s verified in code and e2e: duplicate targets (zod refine), bundle member, model request, asset upload/parametric, stock PATCH,
  CSV import, opening spec on SURFACE, bundle flag on SURFACE.
- Admin: takedown, restore, review, bulk review and detail accept SURFACE; claims remain race-safe (`claimLost`). See finding 3 for labels.

**5. Seed.** Transactions in place; seed runs three times without error. See findings 6 and 8.

**6. Removed surface APIs.** `vendor/surface-products*`, `admin/surface-products*` and `X-Surface-Revision` have no consumer in web, mobile
or `packages/api-client` (grep clean; `api-client check` clean; mobile typecheck and tests pass).

**7. Test debt.** Finding 9.

**8. Catalogue pins and the 05b importer.** Unchanged: no diff under `seed/catalog.json`, `packages/catalog-manifest`, `apps/worker/src/catalog-import`
or the importer apply code; the only worker edits are three test strings (`bundle.test.ts`, `inspect.test.ts`, `mobile-weld.test.ts`, and the
asset-target db-check constraint list). The new CHECK `products_dims_positive_finite` applies to importer OBJECT rows; the manifest dims are
positive (preflight would stop a bad row on an existing DB; the reviewed importer db-check against a rebuilt DB remains a Part F/G step as
the spec says).

## Verdict recap
CHANGES REQUIRED, for finding 1 only. After that fix, APPROVE; findings 2-4 are best fixed in the same PR, the rest can follow.

## Verification of the fixes (origin/feature/catalog-v2 8bfbe8f = 870d6e8 + b8e4488, e7cb14c, 8bfbe8f)

Same method: own detached worktree, scratch DB/bucket/Redis DB 11 (all removed), no named DB, server or tmux touched.

| Point | Result |
| --- | --- |
| 1. S2b retires itself | Verified. `CHAIN_BASE_REF=dc1e729`: S1, S3, S2, S2b (runs, preflight refused), S4, S5 pass. `CHAIN_BASE_REF=8bfbe8f` (base = head): S2b `SKIP ... base already carries the integrity rules (retired scenario)`, all others pass, exit 0. 05h runbook wording updated ("for as long as the base predates the migration"). |
| 2. S3 own fixture | Verified. `fixtures/chain-head.sql` is used by `s3()`; `chain-base.sql` keeps S2 and says not to reuse it. 35 S3 cases pass. It is a copy, so the two files must be kept in step by hand; acceptable. |
| 3. Admin UI labels | Verified in code and tests. `productKind` is returned by the queue and detail; SURFACE shows four checks (images, description, dimensions, category), relabelled "size/price" and "images", hides materials, placement, the 3D chip and the placeholder size, and shows targets/unit/price/tile instead. `productChecks.test.ts` and the e2e (`checks.productKind`, no materials/placement, empty failed list for a complete finish) pass. I did not run the admin pages in a browser. |
| 4. publicShare takedown | Verified. `takenDownAt: null` is in the query; the new sharing e2e takes a product down (gone from products, scene items and cost lines) and restores it; passes. The second inherited gap (finish/opening ids absent from the shared payload) is still open and is noted as outside this fix. |
| 5. Infinity | Verified. `price = 'Infinity'::numeric` is in the migration preflight and the precheck; the unit test compares the texts and asserts the new predicate. The migration file was edited in place, acceptable as it is on neither main nor live (S5 against main passes). |
| 6. Placement rules | Verified. After `pnpm seed` (twice, exit 0) all six surface categories have a rule: parke {FLOOR}, fayans {FLOOR,WALL}, boya {WALL,CEILING}, duvar-kagidi {WALL}, hali-kaplama {FLOOR}, tas {FLOOR,WALL}. Create-only, so admin edits are not overwritten. |
| 7. Precheck NOTICE | Verified with `psql -v ON_ERROR_STOP=1 -At -f -`: stdout is exactly `BEGIN DO DO ROLLBACK` (the 05h helper matches); stderr carries `NOTICE: surface_integrity info: N ACTIVE surface product(s) sit outside yuzey-malzemeleri`. N was 0 on a seeded DB and 2 after I moved surfaces out of the subtree. It never raises. |
| 8. New tests | Present and passing: api unit 421, web unit 747 (73 files); surface-parity, catalog-surfaces, opening-products, sharing and admin-object-products e2e pass (53 tests). New cases cover hidden-ancestor and non-leaf category, admin surface checks, CSV import on a surface, bundle/opening on a surface at create and update, share takedown. |
| Also | typecheck, lint and package build pass. `admin-moderation.e2e` has one failure (a team-made GLB delivery that times out) because it needs the asset worker, which I did not start; unrelated to 03r. Still not run: promotion-locks/asset-target db-checks and Playwright. |

Remaining open, non-blocking: finding 4's second half (finish and opening product ids missing from the shared payload), the sharp pixel limit on texture upload (inherited), and the spec-text update for `duvar-paneli` was made in the doc (not re-checked line by line).

### Final verdict: APPROVE
