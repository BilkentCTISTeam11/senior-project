# CV2-17 validation

Evidence for `CV2-17-slug-tr-fold.md` (rev 3, §10 implementation notes) on branch `feat/cv2-17-slug-tr` (base `docs/cv2-slug-tr`
2f2f199c = origin/main 8af52ce0 + the spec). Mac, 2026-11-04. No push, no server, no R2, no network. Databases: only scratch databases
`keyif_cv216_scratch_<8hex>` created and dropped here (local Postgres 5432); `keyif_catalog`, `keyif_catalog_e2e`, `keyif_mobile*`,
`keyif_editor` were never connected to. No port of the off-limits list was used (the API ran in-process inside vitest; no web server).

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
