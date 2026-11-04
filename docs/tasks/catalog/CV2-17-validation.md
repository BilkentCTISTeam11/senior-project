# CV2-17 validation

Evidence for `CV2-17-slug-tr-fold.md` (rev 3, §10 implementation notes) on branch `feat/cv2-17-slug-tr`. Mac, 2026-11-04. No push, no
server, no R2, no network. Databases: only scratch databases `keyif_cv216_scratch_<8hex>` created and dropped here (local Postgres
5432); `keyif_catalog`, `keyif_catalog_e2e`, `keyif_mobile*`, `keyif_editor` were never connected to. No port of the off-limits list
was used (the API ran in-process inside vitest; no web server).

**Current base: origin/main `c2d8d12348da48f3be7ba346ba50abe3b0e3968e` (PR #66, CV3-01…03).** §8 records the rebase and the re-run on
that base; §1–§7 are the first run on 8af52ce0 (kept as history; the rehearsal digests are identical on both bases).

## 1. Unit tests, typecheck, lint, format

| package | before (8af52ce0) | after | typecheck |
|---|---|---|---|
| `@keyif/catalog-manifest` | 705 passed, 4 skipped | **742 passed**, 4 skipped (24 files) | 0 |
| `@keyif/api` (unit) | 696 passed | **707 passed** (61 files) | 0 |
| `@keyif/worker` (unit) | 742 passed, 3 skipped | **749 passed**, 3 skipped (54 files + 1 skipped file) | 0 |
| `@keyif/web` | — | **1204 passed**, 1 skipped (113 files) | 0 |

- `eslint . --max-warnings 0`: clean (incl. the new `no-restricted-syntax` rule; a probe file with a bare `toLocaleLowerCase()` is
  reported by it).
- Prettier: every new file and every file that was prettier-clean on 8af52ce0 is clean; 8 touched files were already unformatted on
  8af52ce0 and were left as they were (no whole-file reformat in this change).
- Pins: the existing W1a/W1b/seed/object/variant-label tests pass; `slug-golden.test.ts` proves the 267 seed metadata slugs (also equal to
  the committed `slug` field), the 9 object slugs and the sibling slugs (2,000-name property corpus) are byte-identical to the pre-CV2-17
  functions, and that exactly W1a 60 + W1b 44 surface slugs change (incl. `altigen-mozaik-beyaz-0af75d35` and
  `ahsap-parke-baliksirti-acik-budakli-f7fdfd4d`). Re-planning the bound W1a/W1b sets is all NOOP before and after a refold.

## 2. Migration `20261104120000_product_slug_redirects` (scratch `keyif_cv216_scratch_e3b330c1`)

- `prisma migrate deploy` on an empty scratch database: all 51 migrations applied.
- `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma`: "This is an empty migration" (schema = migrations).
- Inverse (`--|` lines, one transaction) with an `APPLIED` run present: `ERROR: CV2-17 inverse refused: a slug refold run is not
  reverted`, rolled back (runs = 0 afterwards).
- Inverse with no run: `DROP TABLE` ×2, `COMMIT`; `to_regclass` of both tables NULL. Forward migration SQL re-run in one transaction:
  both tables back.

## 3. API e2e (in-process Nest, scratch `keyif_cv216_scratch_e3b330c1` + `seed:bootstrap`, Redis DB 6, S3 endpoint pointed at a closed port)

- `test/catalog-slug-redirects.e2e.ts`: **8/8** — old slug → 200 with the canonical slug on detail and credits; live slug wins over a
  redirect with the same text; a hidden live holder is 404 and never falls through; chains collapse (a redirect to a product renamed
  later lands on its current slug); taken-down, deleted, inactive and unapproved-vendor targets are 404 on both endpoints by old and new
  slug, body never contains the new slug; unknown slug 404; `uniqueSlug` skips a former slug; ON DELETE CASCADE frees the old slug.
- Regression set: `auth`, `catalog-credits`, `catalog-slug-redirects`, `product-family`, `product-family-guards`,
  `product-family-collapse`, `vendor-stock-import`: **94 passed, 3 skipped**. `opening-products.e2e.ts` cannot run on a bootstrap-only
  database (it needs the dev seed's demo doors/windows; failure in its `beforeAll` lookup, unrelated to CV2-17). Suites that upload to
  object storage (`catalog`, `catalog-bundle`, `catalog-surfaces`, `vendor-store`, …) were not run, to keep every bucket untouched.

## 4. Rehearsal of `refold-slugs` (scratch `keyif_cv216_scratch_9dc8f6b6`)

`prisma migrate deploy` + `seed:bootstrap`, then `test/slug-refold.db-check.ts` (**8/8**) through the real CLI (`--kind slug-refold`,
profile `scratch`). Fixtures: the 143 committed W1a/W1b records as live-shaped rows (ids, names and pre-CV2-17 slugs, bound in
`catalog_source_products`; kind OBJECT because the refold never reads the kind) and 12 synthetic vendor products (İ, â/î/û, `Café`,
decomposed i̇, a `-2` duplicate, a #7 `-73` tail, a 70-character #4 slug ending in `-`, a `Date.now()` fallback tail, an edited name,
a plain name, one taken down, one deleted).

| step | result |
|---|---|
| A = `plan --scope importer` | RENAME **104**, SKIP 0, CONFLICT 0; digest D0 `4adbcdca3f45a561e6880a455162927257b77f0bbee2bad2cb22e7c556806f07` |
| B = `plan --scope vendor` | RENAME **8**, SKIP **2** (`legacy_fallback_tail` 1, `name_changed` 1), CONFLICT 0; digest `baf2f1a3beeb864162b958c2d3ad409d0ee9e274c89c7a27d9b16891d57da0db` |
| guards | wrong ack `mutation_ack_required`; stale digest `plan_stale` (exit 4); profile `e2e` `unexpected_target`; no row changed |
| importer canary (`--only ambientcg:tiles071`) | digest `976323aa81826a28f85a4edc87183ccfa64112e0ee1eb148e7b7b0b9841aae97`; run `0f1e05aa-1117-4a8d-8ad4-1e901ed7ae97`, rows_sha256 `7f800097a291c0293cd7dc4674df44d874b62ceea3ee1da2308788ab28b84214`; slug → `altigen-mozaik-beyaz-0af75d35`, redirect `tr_fold_import`; re-plan 103 RENAME + 1 `already_refolded`, digest ≠ D0 |
| revert of the canary only | wrong ack `refold_ack_mismatch`; then REVERTED (1 row), `reverted_at` set; re-plan digest **= D0**; `id=slug` fingerprint of all products = pre-apply |
| canary again + full importer run | canary run `d2bc8f7a-b603-4199-ac27-01b883860fd3`; full digest `3130d337b3c094f249c580fe6aa02f08d490a65c6c4015ecb7fa3c9988ca315d`, run `63fd21e8-5d92-4276-beb6-cc463203a5c7` (rows_sha256 `8d5b64facd17722d90da843183ccb2a2d26e0b545684948c2c6158f4f181200e`), renamed 103; 104 `tr_fold_import` redirects in two runs; no product slug differs from its redirect's `new_slug`; re-plan RENAME 0 / SKIP 104 `already_refolded`; all-SKIP apply writes no run |
| S5 fault (trigger raising `unique_violation` on the redirect insert) | `slug_taken` (exit 3), fingerprint unchanged, no vendor run row |
| vendor canary (`--only cv217-v01`) + full | canary run `931c9237-dbcc-4369-88e8-c4b9bd3ee293`; full digest `2f4ef72fb0fd209e06f2f65472d9a4414b8b082f92878e56e72ebe345ee5c617`, run `98f8c43c-0243-449f-bd92-f3b1b6eeca7c` (rows_sha256 `eace7b740eeac6e55c98f1f4257208ad4f5b97c2e24f6be951e3dd04cf780bfb`), renamed 7 (+1 canary = 8); `content_version` and status of every vendor product unchanged; taken-down product renamed, deleted product untouched; redirects `tr_fold_import` 104 + `tr_fold_vendor` 8 |
| partial revert | slug of `cv217-v03` changed after the run → revert exit 3, PARTIALLY_REVERTED, 6 reverted, skipped `{cv217-v03, caf → cafe, slug_changed}`, its redirect kept; after restoring it, the same run reverts the last row (REVERTED) |
| revert of every run (vendor first) | all 5 runs REVERTED; `id=slug` fingerprint = pre-apply; 0 redirects; reverting a REVERTED run is `refold_run_reverted` |
| final state | importer digest again **= D0** before its canary; apply both scopes: renamed 104 + 8, 112 redirects; no former slug equals a live slug. Importer run `39c4c452-b5bb-4a1f-9ed2-9f50db8e1fd9`, vendor run `dc5377cb-5e59-4e07-a5cf-ae87001c5b03` |

HTTP on the rehearsed database (in-process API, temporary test file, not committed): `GET /products/alt-gen-mozaik-beyaz-0af75d35`,
`/products/ahsap-parke-bal-ks-rt-ac-k-budakl-f7fdfd4d`, `/products/i-c-mekan-lambasi`, `/products/k-se-2` and their `/credits` → 200 with
`altigen-mozaik-beyaz-0af75d35`, `ahsap-parke-baliksirti-acik-budakli-f7fdfd4d`, `ic-mekan-lambasi`, `kase-2`; the taken-down product
is 404 by its old and new slug.

## 5. Web

`ProductPage.test.tsx`: an old slug is replaced by the API's canonical slug (`historyAction` REPLACE), placeholder data of a family
switch never triggers the replace; the family tests still pass.

## 6. Not done here

- Live §6.1 counts (A/B on renoda.app) need the owner's pane; B is a command output after the deploy.
- No Playwright run (the canonical replace is covered by the unit test; no web server was started).
- No mobile change (see spec §10), so no mobile test run.
- The branch does not merge cleanly into the current `origin/main` (c2d8d123, PR #66): `apps/api/prisma/schema.prisma` (models
  appended at the end) and `packages/catalog-manifest/package.json` (`exports`) conflict; both are additive and need a rebase before a PR.

Scratch databases `keyif_cv216_scratch_e3b330c1` and `keyif_cv216_scratch_9dc8f6b6` were dropped at the end (§7).

## 7. Cleanup

`DROP DATABASE keyif_cv216_scratch_e3b330c1`, `DROP DATABASE keyif_cv216_scratch_9dc8f6b6` (and the earlier rehearsal copy
`keyif_cv216_scratch_64e65dd9`); `SELECT datname FROM pg_database WHERE datname LIKE 'keyif_cv216_scratch_%'` returns no row.

## 8. Rebase onto origin/main c2d8d123 and re-run (2026-11-04)

`git fetch` was refused from this machine (no SSH key for the remote in this session), so the local `origin/main` ref was used:
c2d8d123 (PR #66, committed 2026-11-04 13:16 +0300). A backup branch `backup/cv2-17-pre-rebase` keeps the pre-rebase tip (local only).

Conflict decisions:
- `packages/catalog-manifest/package.json`: main added the `./data/renoda-standard-line.v1.json` export; ours `./slug-refold` and
  `./tr-fold`. All three kept (additive).
- `apps/api/prisma/schema.prisma`: main added `configTemplate`/`configTemplateRevs` to `Product`; ours `slugRedirects`. Both kept.
  The original CV2-17 migration commit had also run `prisma format` over the whole (unformatted) schema; that reformat is dropped:
  the schema diff against main is now exactly the 38 added lines (one relation field and the two models).
- Migrations: main adds five CV3 migrations `20261030120000`…`20261030150000`; they sort before M1/M2/M4/M5 (`2026110*`), and
  `20261104120000_product_slug_redirects` still sorts last, so no rename. Main does not carry the M4/M5 runner-guard fix, so the
  cherry-pick stays. The cv216-tree order test (M1, M2, M4, M5 adjacent; later migrations write no category row) holds with the CV3
  migrations in front. Main's `prisma/rollbacks/` files are an alternative inverse convention; this migration keeps its inline `--|` inverse.
- No other file conflicted (`products.service.ts`, `vendor-products.controller.ts`, `auth.service.ts`, `admin-categories.controller.ts`,
  `vendor-imports.service.ts` merged automatically).

Re-run on the rebased branch:

| check | result |
|---|---|
| `@keyif/catalog-manifest` | 742 passed, 4 skipped (24 files) |
| `@keyif/api` unit | 810 passed (69 files) |
| `@keyif/worker` unit | 761 passed, 3 skipped (56 files + 1 skipped) |
| `@keyif/web` | 1297 passed, 1 skipped (126 files) |
| typecheck (manifest, api, worker, web) | 0 errors |
| `eslint . --max-warnings 0` | clean |
| fresh scratch `keyif_cv216_scratch_f29f585e` | `migrate deploy`: 56 migrations, last `20261104120000_product_slug_redirects`; `migrate diff` to the schema: empty |
| API e2e on it (+ `seed:bootstrap`) | `catalog-slug-redirects` 8/8; with `catalog-credits`, `product-family`, `vendor-stock-import`, `auth`: 60/60 |
| refold rehearsal, fresh scratch `keyif_cv216_scratch_f8eefbb6` | `slug-refold.db-check.ts` 8/8: A = 104 RENAME, digest D0 `4adbcdca3f45a561e6880a455162927257b77f0bbee2bad2cb22e7c556806f07` (same as on 8af52ce0); importer canary run `ad33473f-7184-44c9-b1e4-74ca86cb966e` reverted → digest = D0; canary again `01d58cc4-15f1-45fb-9b38-ab0ff74a61fb` + full run `86801633-f72c-4ca5-9263-e21eaec129c0` (103 renamed, rows_sha256 `8d5b64fa…200e`); B = 8 RENAME / 2 SKIP; vendor canary `df1e835b-7486-44aa-af70-5d6136474cb7` + full `9a9165d8-b099-4b6a-8130-c12dc773cf47` (7); partial revert, then all 5 runs reverted with the `id=slug` fingerprint equal to pre-apply; final re-apply importer `1037f7de-92ff-4e1f-ac81-2319dd6a3eda`, vendor `4b419e95-3f5b-40bc-adac-eea888fe5e67` |

Not run: the CI migration-chain runner (`test/run-migration-chain.cjs`) creates `chain_<hex>` databases, which this task's database rule
does not allow; CI runs it. Both scratch databases were dropped (`pg_database` has no `keyif_cv216_scratch_%` left).


## 9. Review fixes (code review "ship after one fix", security/API review "ship"), 2026-11-04

Commits on the rebased branch (base c2d8d123): `e0cbfdda` migration inverse also deletes its `_prisma_migrations` row; `7858b053`
planner SKIP codes; `a4a0d458` `isSlugTaken` in one statement (L1); `6ee394e1` one-statement resolver with equal miss cost (L2).

- **Inverse → deploy** (scratch `keyif_cv216_scratch_3ce89303`): `migrate deploy` (56 migrations; both tables, history row 1) →
  inverse with an `APPLIED` run: `ERROR: CV2-17 inverse refused: a slug refold run is not reverted`, rolled back → inverse:
  `BEGIN DO DROP TABLE DROP TABLE DELETE 1 COMMIT`, both tables NULL, history row 0 → `migrate deploy` again: "Applying migration
  `20261104120000_product_slug_redirects`", both tables back, history row finished; `migrate diff` to the schema empty;
  `migrate status` "Database schema is up to date!".
- **Planner:** importer product already on the folded slug without a redirect → SKIP `already_folded` (was `slug_edited`); a live
  slug that is its own former slug (refold set back by hand) → SKIP `slug_reverted_manually`, another product's former slug → SKIP
  `old_slug_held_by_redirect`, in both scopes (before: a permanent exit 3 from the redirect key clash). Unit tests +3; the DB-check
  adds the set-back case (plan SKIP, apply writes no run).
- **L1:** `isSlugTaken` is `SELECT EXISTS(products.slug) OR EXISTS(product_slug_redirects.old_slug)`; one `$queryRaw` per candidate.
- **L2:** `resolveVisibleProduct` (one statement: live slug, else a redirect when no product holds the slug live, both under the public
  visibility rule) is used by `detailBySlug` and `credits forProduct`; every miss costs that one query. The e2e adds: the old slug of a
  taken-down product and an unknown slug give the same 404 body and header set on detail and credits.

Re-run:

| check | result |
|---|---|
| `@keyif/catalog-manifest` | 745 passed, 4 skipped |
| `@keyif/api` unit | 812 passed (70 files) |
| `@keyif/worker` unit | 761 passed, 3 skipped |
| typecheck (manifest, api, worker, web) | 0 errors; `eslint .` clean |
| API e2e (scratch `keyif_cv216_scratch_3ce89303` + bootstrap) | `catalog-slug-redirects` **9/9**; with `catalog-credits`, `product-family`, `product-family-collapse`, `vendor-stock-import`, `auth`: 81 passed, 10 skipped. `catalog-placement.e2e.ts` needs a dev-seeded APPROVED vendor (`findFirstOrThrow` in its `beforeAll`) and fails on a bootstrap-only database, unrelated to CV2-17 |
| DB-check rehearsal (scratch `keyif_cv216_scratch_6e021189`) | **9/9**: A = 104 RENAME, digest D0 `4adbcdca…6f07` (unchanged); B = 8 RENAME / 2 SKIP; importer canary `9db47806-d636-4847-92a4-65a2dfa7ce1b` reverted → D0; canary `8ac95bbc-382c-401a-9e91-540a8e15c01a` + full `e423ccac-4339-4645-bb3d-ce11638ea9d9` (103); set-back case SKIP `slug_reverted_manually`; vendor canary `cfb9abdb-25cd-46dc-98cb-6aa5f73d5fcd` + full `856217e5-38d1-4a13-8337-79f90047a7c9`; all 5 runs reverted, fingerprint = pre-apply; final importer `0709f3f4-13f6-4a42-8fc6-a2025788141c`, vendor `b6482924-984d-4536-861c-ba732cc2a133` |

All scratch databases were dropped (`pg_database` has no `keyif_cv216_scratch_%`).
