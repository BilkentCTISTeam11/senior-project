# CV2-05b-2 validation: schema, apply and rollback

Status: implemented and checked locally; **not committed**, no independent code/API-security review yet (the workflow still requires both before the commit).
Base `41d73bf` (05b-1), following `2f3b332` (03c). Spec: `CV2-05b-seed-import-plan.md` rev 3, row 05b-2 and the referenced sections, plus `CV2-05b-architect-review.md`.
Authorship: the first draft (migration, profile guard, apply, rollback, runner, first DB-check) is Codex work; the completion below (schema cleanup, apply preflight
restructure, rollback hardening, extended DB-check, this evidence) is a Claude agent continuation.

## Isolation (kept)

- All DB work went through `node apps/worker/test/run-catalog-import.cjs` (re-read before the runs; unchanged by the continuation): it forces `keyif_catalog_e2e` on
  `localhost:5432` (the repo `.env` points at `keyif_catalog`; the runner rewrites the path to e2e), creates a uniquely named scratch DB, drops it in `finally`, runs
  `prisma migrate deploy` against e2e only and then the vitest DB-check with an explicit minimal environment.
- No write to `keyif_catalog`, `keyif_mobile*`, `keyif_editor`, R2 or any live system; no network, no migrate reset, no seed (the legacy seed was **not** run, see deviation 5).
  API 3100, web 5273, Metro 8082 and every tmux pane untouched. `prisma generate` was not run (it would rewrite `apps/api/src/generated` under the running API watcher),
  `pnpm build` was not run (see below). Nothing committed or stashed. `CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` untouched.
- The migration file `20261028090000_catalog_import_provenance/migration.sql` is **unchanged** from Codex's draft (already applied to e2e with its checksum; editing it would break
  the runner's checksum check). Only `schema.prisma` was cleaned up (below).

## What changed in the continuation

- `apps/api/prisma/schema.prisma`: Codex's models were unformatted one-liners with the back-relation fields placed first in `User`, `VendorProfile`, `Product`, `ProductImage`, `Asset3D`,
  and `CatalogSourceImage` had a relation field literally named `model`. Rewritten in the repo's style (relations after columns, doc comments, `sourceModel` field name).
  `prisma format` was **not** used because it reformats about 500 unrelated lines. Diff is +120 lines, additive only. `prisma validate` is valid; `prisma migrate diff` of e2e (migration applied)
  against the schema shows **no `catalog_*` drift**; the only drift is two pre-existing `Unsupported` indexes (`products_search_vector_idx`, `store_locations_geom_idx`), unrelated.
- `apply.ts`: the public-object HEAD preflight now runs **before BEGIN** (no network I/O while the advisory lock is held; spec says "refuses to start"). Sequence: early plan from a fresh
  snapshot (digest must equal the approved one, no BLOCK) → preflight HEAD of the first CREATE primary key → `BEGIN` + advisory lock → snapshot again with `FOR SHARE` on
  `categories`, `category_placement_rules`, `plan_definitions` → digest compare (`plan_stale`) → writes. An all-NOOP apply needs no verifier and inserts no batch row.
- `rollback.ts`: `product_variants` is **no longer** in the reference-ignore list (variants cascade on product delete, so ignoring them silently destroyed vendor data; a product
  with variants is now retained). Added `childReferenced`: any FK from another table to the product's `assets_3d`/`product_images` rows (other than importer provenance) also retains the product.
- `test/catalog-import.db-check.ts` extended from 2 to 7 tests (below). `eslint` fixes (`import type`, `const`).

## Checks (exact commands, results)

All run in `/Users/ulasctmac/projects/keyif-catalog-v2` on 2026-10-28.

| check | command | result |
|---|---|---|
| worker typecheck | `pnpm --filter @keyif/worker typecheck` | exit 0, no output beyond `tsc --noEmit -p tsconfig.json` |
| api typecheck | `pnpm --filter @keyif/api typecheck` | exit 0 |
| db-check typecheck | temp tsconfig extending the worker one, include `test/catalog-import.db-check.ts` (the worker tsconfig only covers `src/`) | only 2 × TS2835 "relative import needs extension" (NodeNext vs vitest resolution, same for the existing `asset-target.db-check.ts`); no other type error |
| worker build | `npx tsc -p apps/worker/tsconfig.json --outDir <scratchpad>/worker-build` (temp dir, so dist and the dev servers are not touched) | exit 0; `catalog-import/{apply,cli,profile,rollback,snapshot,target}.js` emitted |
| lint | `npx eslint apps/worker apps/api/prisma packages/catalog-manifest --max-warnings 0` | exit 0, no output |
| prettier | `npx prettier --check apps/worker/src/catalog-import apps/worker/test/catalog-import.db-check.ts` | "All matched files use Prettier code style!" (`apps/worker/test/asset-target.db-check.ts`, committed and not mine, is not prettier-clean) |
| prisma | `prisma validate` | valid |
| worker unit tests | `cd apps/worker && npx vitest run` | 17 files, **196 tests passed** (includes `src/catalog-import/profile.test.ts`) |
| catalog-manifest tests | `pnpm --filter @keyif/catalog-manifest test` | 6 files, **242 tests passed** (unchanged package) |
| runner DB-check (final) | `node apps/worker/test/run-catalog-import.cjs` | `{"directory":"/private/tmp/cv2-05b-2-69e8c1e9da2f43c5801d2cfcccc06bfe","scratchDropped":true,"dbCheckExit":0}`; vitest: 1 file, **7 tests passed** |

Evidence files of the final run (mode 0600, directory 0700, outside the repo): `runner-evidence.json`, `db-preservation.json`, `migration.log`, `db-check.log` in the directory above.

- **Scratch migration preservation:** scratch `cv2_05b_migration_69e8c1e9da2f43c5801d2cfcccc06bfe`; migrations 1–31 applied, a probe table row added, then
  `20261028090000_catalog_import_provenance`; md5 fingerprints of all 53 non-`catalog_*` tables **before == after**; scratch dropped (`scratchDropped: true`; a follow-up
  `pg_database` query shows no `cv2_05b%` database left).
- **e2e migration:** `prisma migrate deploy` on `keyif_catalog_e2e`: "32 migrations found", "No pending migrations to apply" (already applied by the earlier Codex run).
- **e2e preservation:** whole-database md5 fingerprint of all 58 tables before and after the DB-check: **equal** (`preserved: true`); a post-run query shows 0 batches, 0 provenance rows and 0 `@renoda.invalid` users.
- **Sensitivity check (mutation):** removing the `pg_advisory_xact_lock` line made only the concurrency test fail (`duplicate key value violates unique constraint` instead of `plan_stale`) while the e2e
  database was still restored exactly (`preserved: true`); the file was then restored byte-identically (`diff` clean) and the final run above is on the restored code.

### DB-check coverage (7 tests, `keyif_catalog_e2e`)

1. Schema-drift guard (F11): for `users`, `vendor_profiles`, `products`, `assets_3d`, `product_images` every NOT NULL column without a DB default is in the importer's INSERT list, and every listed column exists.
2. F17 target recheck: `connectTarget` refuses a wrong expected port or database name.
3. Apply of the synthetic 3-family scenario (ABO, fixture, SAM with a pending-mobile derivative): preflight failures (no verifier, wrong length, 404) write nothing (whole-DB fingerprint equal); exact rows;
   §2.6 mapping (name, slug, category, dimensions, anchor, fixture, price, kind OBJECT, empty description, NULL brand/sku/external_url); `recess_*` NULL; asset current/VALIDATED/version 1/TIER1_TEAM;
   `moderated_version = content_version` (> 1: images bumped it first), `moderated_by_id` NULL, `searchVector` non-null; `contact_prefs = {"inquiry": false}`; **every URL = base + '/' + object_key**;
   `private_name` NULL; `record_sha256` equals the plan's; second apply = no batch row and identical fingerprint; a manually edited/INACTIVE/soft-deleted product survives re-apply byte-identically;
   constraints (RESTRICT on product, asset, user, vendor profile, batch, provenance parents; CHECKs on kind, status, sha, mount, product_key pattern, source; UNIQUE provenance/vendor);
   image delete cascades its provenance row (F16); `deactivate`/`reactivate` change only `status` (all other product columns identical, including moderation, content version and `deleted_at`),
   write one audit batch row, a repeat deactivate writes none, wrong digest/missing `--yes` refused, on a rolled-back batch refused; the importer password hash fails verification through the API's own `verifyPassword`;
   rollback keeps a vendor whose credential changed, deletes the untouched one, is idempotent; **re-apply** against the still-bound vendor re-creates products; rollback keeps products referenced by `designs.scene`
   (text search) and by a real `model_requests` FK, removes the unreferenced one; `designs.scene` unchanged.
4. **Concurrent apply:** two connections with identical plans, `Promise.allSettled`: exactly one fulfils, the other rejects `plan_stale`; 3 products, 3 assets, 6 images, 3 models, 2 vendors, **1 batch**; a third apply is all-NOOP and writes nothing.
5. **Negative plans:** wrong digest → `plan_stale`; `yes: false`, a non-hex digest and a hostile `toolCommit` → `mutation_ack_required`; a category set to `HIDDEN` → BLOCK `category_unusable` and `plan_blocked`; none of these changes any row
   (whole-DB fingerprint); the category row is restored; the live snapshot reports the facts the plan consumes (leaf, active, allowed anchors, `vendor_free`).
6. **Conflicts:** a non-importer product holding a planned slug → CONFLICT `slug_taken`, the other two records are created, the foreign product is untouched; a non-importer user holding an importer vendor's email → CONFLICT `vendor_unbound`, that vendor
   is not created, the user's credential/name are untouched, no binding row.
7. Static legacy-seed review (deviation 5).

## Deviations from the spec (and why)

1. **`apply` is not wired in the CLI** (`cli.ts` throws `public_object_preflight_unavailable`). The importer may not `fetch` (lint rule; only `mirror.ts` may, 05b-3), the plan inputs (`stage`: height maps, derived mobiles) and the bundle reader are
   05b-3. The `apply()` function itself is complete and DB-checked with an injected verifier; `snapshot`, `plan`, `rollback`, `deactivate`, `reactivate` are CLI-wired behind the profile guard. Apply cannot run unguarded.
2. **`rollback --purge-objects` is not implemented**: it needs the stored upload plan and an S3 client, both introduced with `upload` in 05b-3. `rollback` never touches objects (as specified).
3. **`deactivate`/`reactivate` restore `content_version`/`content_updated_at`** after flipping `status`, because `products_content_touch_trg` counts `status` as content and would otherwise bump the version past
   `moderated_version` and push the product into the admin post-publication queue. The restore is a metadata-only UPDATE in the same transaction (the trigger ignores it). The spec's "never touches content columns" is met for the
   visible content; the trigger's version bump is deliberately undone.
4. **Whole-table fingerprints** instead of per-run scoped ones (spec §2.10 asks for scoping because 03c's check shares the database). The DB-check takes a session advisory lock so two runs of this check cannot overlap, and the rule "one DB-check at a time" still applies
   against 03c's `surface-admission` check; if another writer touched e2e during a run, the fingerprint would fail (false negative of the test, never a false pass).
5. **The legacy `prisma/seed.ts` re-run check (§2.13) was not executed**, per the hard rule "never run seeds". Replaced by a static test that the legacy seed never names an importer table and has no bulk `product.deleteMany/updateMany`/raw `DELETE products`;
   every product, variant, image and asset write in it is keyed by the legacy catalogue's own slugs (reviewed by reading `seed/catalog.ts`). The real run remains an open item for an owner-approved moment.
6. **"Login as an importer vendor returns 401" is shown at the verifier level** (`verifyPassword(IMPORT_PASSWORD_HASH, …)` resolves `false`, does not throw), not through HTTP (no API server may be started here). The 401-vs-500 API test belongs with 05g.
7. `product_images.thumbnail_url` (spec §2.6) does not exist in the schema; nothing to write or assert.
8. Spec text calls the column `search_vector`; the real column is `"searchVector"` (camelCase, from migration `20260910150000_search_and_geo`). The DB-check asserts the real one.
9. **Unrun:** `pnpm build` (root) and `nest build` for the API (both write `dist/` that the dev watchers read); worker compile checked via `tsc --outDir` into a temp directory instead. `prisma generate` not run, so the generated client does not yet contain the `Catalog*` models
   (nothing in `apps/api/src` uses them; 05g will).

## Findings and open questions

- Open question 1: `reactivate` sets **every** provenance-bound product of the batch to ACTIVE, including one a human had already set INACTIVE before the kill switch (the DB-check shows an INACTIVE + soft-deleted product becoming ACTIVE again, though still not visible
  because `deleted_at` is set). The spec says exactly this; a safer variant records the ids that a `DEACTIVATE` actually changed in the audit row and restores only those. Owner/architect choice; cheap to add.
- Open question 2: for a **bound** vendor whose email/name were changed by a real person (Q6), `rollback` keys "never delete" on `password_hash !== IMPORT_PASSWORD_HASH` plus any referencing row (`vendor_members`, products, threads, …). A person bound only through
  `vendor_members` is covered by the reference check; a change of only the profile's company name is not detected. Acceptable by the spec text ("any `vendor_members` row, a changed credential or any non-import activity"); say if profile-field changes should also protect.
- The preflight HEAD checks only the first CREATE primary (spec: "one planned primary key"); 05c/05d verification covers the rest.
- Reviews still due before the local commit: independent Code Reviewer and API-security reviewer (migration RESTRICT/CASCADE, unusable credential, profile guard, SQL interpolation sites: `insert()` table/column names are code constants, `ident()` quotes information_schema names, every value is bound).

## Review fixes (2026-10-28, after `CV2-05b-2-review.md`: CHANGES REQUIRED)

Authorship: Claude agent continuation. Not committed. Deviations 1–8 above were accepted by the review. `migration.sql` is **unchanged** (checksum already applied on e2e); every fix is in code and tests.

### Owner decisions recorded (2026-10-28)

1. `reactivate` restores only the products that `deactivate` actually changed (the review's M1 fix).
2. Any change to the bound vendor's profile fields (company name, description and the rest) also protects that vendor from deletion in `rollback`. Tested.
3. The legacy `prisma/seed.ts` re-run with importer rows is approved **only on `keyif_catalog_e2e`**, through a reviewed runner path, after an apply of the synthetic bundle; importer rows and bindings must survive, then e2e is restored to its pre-run fingerprint. Never on `keyif_catalog` or any other database.

### What was fixed

- **M1** `rollback.ts changeStatus`: `DEACTIVATE` only touches `status='ACTIVE' AND deleted_at IS NULL` and records the ids it changed in the audit row (`counts.productIds`); `REACTIVATE` considers only ids recorded by DEACTIVATE rows of that batch and not released since (event order), and only if still `INACTIVE AND deleted_at IS NULL AND taken_down_at IS NULL`; a REACTIVATE row records the whole pending set it closes, so a repeat or a later human INACTIVE is never undone. Test: a human INACTIVE and a vendor soft-delete survive deactivate/reactivate byte-identically (all columns but `status` unchanged), DRAFT is untouched, a taken-down product is not reactivated, repeats write nothing.
- **M2** `rollback`: `ROLLED_BACK` + `rolled_back_at` only when nothing was retained; otherwise the batch stays `APPLIED` and `counts.rollback = {removed, retained}` is recorded; a replay recomputes `retained` from live provenance; `deactivate`/`reactivate` are guarded on remaining provenance rows (`batch_rolled_back` only when none are left); the CLI exits 3 for a partial rollback (tested through `run()`). Test: partial rollback, kill switch on the leftover, replay, retry after the reference disappears, then `ROLLED_BACK`, then re-apply.
- **M3** reference scan now reads `pg_constraint` (no ownership needed; composite FKs refused with `reference_scan_unsupported`); before any delete the discovered set must contain a fixed minimum per table or the run aborts with `reference_scan_incomplete`. Test: discovered tables for `products`, `assets_3d`, `product_images`, `vendor_profiles`, `users` equal an independently written `pg_constraint` query; stubbed incomplete/composite discovery aborts.
- **M4** new tests: one rollback per reference kind (variant, favourite, review, question, inquiry thread, bundle member, campaign product, interaction event, model request, `designs.scene`): each keeps exactly the right products with product, asset, image and provenance rows and the reference intact and the batch `APPLIED`; probe tables with real FKs to `assets_3d` and `product_images` exercise `childReferenced`; vendor retention for password, company name, description, contact prefs, user name, `vendor_members` and another product of the vendor (an untouched pair is removed); apply atomicity (a pre-existing user row with the importer vendor's deterministic id makes the transaction fail after the batch row was inserted: whole-database fingerprint unchanged) and rollback atomicity (a temporary `BEFORE DELETE` trigger on `users` injects a failure at the last step: fingerprint unchanged, trigger and function dropped in `finally`).
- **Owner decision 2** is implemented with a whole-row fingerprint: `apply` stores `md5(profile row || user row)` per created vendor in the batch's `counts.vendorFingerprints`; `rollback` deletes a vendor only if the current fingerprint equals it (a missing fingerprint counts as changed, fail closed), plus the existing password and reference checks.
- **m1** `snapshot` takes a scope derived from the plan (`snapshotScope`): vendor slugs and lower-cased emails, planned product ids and slugs. No customer email or unrelated product is read; the email match is case-insensitive. Test: an unrelated product and user never appear in the snapshot; an upper-case email collision is `vendor_unbound`.
- **m2** `resolveProfile(env, profile, {mutating, ack, planSha})`: the live `--ack`/`--plan-sha256` are required only for `apply`, `rollback`, `deactivate`, `reactivate` (default is mutating); `snapshot`/`plan` run on `live` without them (all other live checks stay) and open the session with `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY` (`connectTarget(target, {readOnly})`). Tests: profile unit tests and a read-only session that refuses UPDATE/INSERT.
- **m4** `transaction(client, target, work)`: `SET LOCAL lock_timeout='10s'`, `statement_timeout='300s'`, `TIME ZONE 'UTC'`, `current_database()` re-asserted against the target right after BEGIN (wrong name: `unexpected_target`, tested), a failing `ROLLBACK` no longer masks the original error. `BatchMutation` now carries the target. `insert()` takes a closed table union and quotes column names.
- **m5** `updated_at` and `moderated_at` are written from SQL as `(now() AT TIME ZONE 'UTC')` (`SQL_NOW` sentinel), never a JS `Date`. Test: all importer timestamps are within 60 s of the database's own UTC clock.
- **m6** `apply` writes `metadata_sha256 = sha256(stableJson({manifestPart, staged}))` into the batch. Test asserts the value. **05b-3 requirement (unchanged):** validate the height-map shape in `stage`.
- Not done (not requested): m3 (single-pass scene scan), m7, m8–m10, n1–n3; schema, defaults, and the CLI `apply` stay as accepted.

### Legacy seed re-run on e2e (owner decision 3): result

How: `node apps/worker/test/run-catalog-import.cjs --with-legacy-seed` (runner re-read before use; it still rewrites the URL to `keyif_catalog_e2e` and refuses any other target). Inside the DB-check test (gated by `CV2_05B_LEGACY_SEED=1`, set only by that flag): full row backup of all 58 e2e tables (11,435 rows, 0600 in the run dir) → apply of the synthetic 3-family bundle → `pnpm --filter @keyif/api seed` as a child process with an explicit environment (`DATABASE_URL` = the guarded e2e target; S3 settings point to a **loopback fake S3 server inside the test process**, so the seed's bucket policy and object uploads never reach real storage: 173 fake requests) → checks → restore.

- Seed exit code 0. The seed log (kept in the private run dir) shows: 6 plans, admin, 114 categories, 3 legacy vendors, 4 store locations, 45 products upserted, 31 variants, 45 image sets, 40 assets, 85 "S3 objects" (all to the fake server), 4 bundle members, 6 room templates, 12 openings.
- Importer rows after the seed are **byte-identical** by whole-row md5 for products, assets, images, provenance (`catalog_source_products/models/images`), vendor bindings, vendor profiles and vendor users (`legacy-seed-importer-survival.json`); the plan recomputed on the post-seed database is **3 NOOP, 0 CREATE/CONFLICT/BLOCK**, an apply writes no batch row. Products 89 before and after (the 45 legacy slugs already existed in e2e, so the seed updated them).
- Restore: rows not in the backup deleted and changed/missing rows re-inserted in one transaction under `session_replication_role = replica` (superuser, e2e only); whole-database fingerprint afterwards **equals the pre-run fingerprint** (`db-preservation.json`: `preserved: true`, 58 tables). Sequences are not restored (no fingerprint effect).
- The seed's effect on the importer is therefore proven for the synthetic bundle; the earlier static regex test stays as a cheap guard. Gate remains: repeat this run before the first real-data local apply (05b-3).

### Check outputs (2026-10-28, `/Users/ulasctmac/projects/keyif-catalog-v2`)

| check | command | result |
|---|---|---|
| worker typecheck | `pnpm --filter @keyif/worker typecheck` | exit 0 |
| api typecheck | `pnpm --filter @keyif/api typecheck` | exit 0 |
| db-check typecheck | temp tsconfig (deleted) extending the worker one | only the 2 known TS2835 import-extension messages |
| worker build | `tsc -p apps/worker/tsconfig.json --outDir <scratchpad>/worker-build` | exit 0 (temp dir; `dist` untouched) |
| lint | `npx eslint apps/worker apps/api/prisma packages/catalog-manifest --max-warnings 0` | exit 0 |
| prettier | `npx prettier --check apps/worker/src/catalog-import apps/worker/test/catalog-import.db-check.ts apps/worker/test/run-catalog-import.cjs` | clean |
| worker unit tests | `cd apps/worker && npx vitest run` | 17 files, **197 tests passed** (was 196: new live read-only profile test) |
| runner DB-check with seed re-run | `node apps/worker/test/run-catalog-import.cjs --with-legacy-seed` | `dbCheckExit` 0, **15 of 15 tests passed**; directory `/private/tmp/cv2-05b-2-c0e9270543f8401a8f3697804e725bc7`; scratch migration: 53 tables equal before/after, scratch dropped; e2e fingerprint equal (58 tables) |
| runner DB-check, default | `node apps/worker/test/run-catalog-import.cjs` | `dbCheckExit` 0, 14 passed, 1 skipped (the seed test); directory `/private/tmp/cv2-05b-2-67a5f3f5721c41d7b8bace96dd257e8e`; e2e fingerprint equal |

Sensitivity: removing the vendor-fingerprint check made only the vendor-touch test fail (`company_name: touched vendor kept`), e2e was still restored exactly; the code was then restored (`diff` clean). Earlier mutation (advisory lock) from the first round still applies.

Isolation reminder: only `keyif_catalog_e2e` and scratch databases were written; a read-only count query against `keyif_catalog` was attempted and failed on a missing table (nothing written). No server, tmux pane, `prisma generate` or `dist` build touched; no commit.

### Open items after the fixes

- The seed re-run proves survival for the synthetic bundle on e2e; repeat it before the first real-data local apply (05b-3).
- `counts` (jsonb) now also carries `rollback` and `vendorFingerprints`; the DEACTIVATE/REACTIVATE audit rows carry `productIds`. 05g/05h tooling that reads `counts` should treat those keys as optional.
- Second round needs only a short diff re-check of `rollback.ts`, `snapshot.ts`, `apply.ts` and the DB-check (per the review).
