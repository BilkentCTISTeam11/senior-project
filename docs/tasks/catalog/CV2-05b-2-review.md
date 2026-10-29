# CV2-05b-2 review: independent code review and API/data-security review

Reviewer: Code Reviewer sub-agent (read-only; no edits, no DB commands, no server or tmux contact).
Date: 2026-10-28. Branch `feature/catalog-v2`, base `41d73bf`, working tree uncommitted.
Spec: `CV2-05b-seed-import-plan.md` rev 3 (row 05b-2, §2.4–§2.7, §2.10, §2.12, §2.13), `CV2-05b-architect-review.md` (F2, F11, F14–F19, F22, R2-1, R2-4), evidence `CV2-05b-2-validation.md`.

Files read in full: `schema.prisma` diff, `migration.sql`, `apps/worker/src/catalog-import/{apply,rollback,snapshot,profile,target,cli}.ts`, `profile.test.ts`, `test/catalog-import.db-check.ts`, `test/run-catalog-import.cjs`, `vitest.catalog-import.config.ts`, the `package.json` and `eslint.config.mjs` diffs. I also read the relevant parts of `planSeedImport` (`packages/catalog-manifest/src/seed-import.ts`), the products content-touch trigger (`20261003180000`, replaced in `20261027213000`) and the API delete paths.

Cheap checks I ran (read-only):

- `pnpm --filter @keyif/worker typecheck`: exit 0.
- `cd apps/worker && npx vitest run` (unit tests only): 17 files, 196 tests passed.

I did **not** re-run the DB-check or the runner; its result rests on the implementer's evidence, which I found plausible and internally consistent.

## Verdict: CHANGES REQUIRED

The design is sound and conforms to the spec for the most part. The transaction skeleton, advisory lock, the plan_stale re-read, the F11 column guard, the profile guard, the RESTRICT/CASCADE choices and the runner's isolation are all good. Four findings are worth fixing before the local commit because they are cheap now and expensive after a live apply:

- M1: `deactivate`/`reactivate` rewrite the status of products they should not touch.
- M2: `rollback` marks a batch `ROLLED_BACK` while it still leaves public products behind, which disables the kill switch for exactly those products.
- M3: the rollback reference scan depends on privilege-filtered `information_schema` views and fails silently.
- M4: the retention rules (the main data-loss defence) are barely tested.

No blocker for a **local** commit in the sense of an exploitable hole: the apply path is not wired to the CLI and nothing here can reach live. M1–M3 are data-integrity defects on paths that will be used on live (kill switch, rollback).

## What is good (keep)

- `apply` ordering is right: early plan and digest compare, then public-object HEAD **before** `BEGIN`, so no network I/O is held under the advisory lock. Then lock, then `plan(true)` with `FOR SHARE` on categories, rules and plan, then the digest compare again. The concurrency test and the mutation check (removing the lock makes only that test fail) show the claim is real.
- All writes of a batch (batch row, users, vendor profiles, bindings, products, assets, images, provenance, moderation) are in one transaction. A throw anywhere rolls back everything (`apply.ts:102-113`).
- Insert column contracts (`INSERT_COLUMNS`, enforced at runtime at `apply.ts:95` and checked against `information_schema` by DB-check test 1) are a good F11 guard. No value is ever interpolated into SQL; table names are code constants and `ident()` in `rollback.ts` escapes properly.
- The profile guard is fail-closed and layered: exact DB name per profile, loopback-only host (or compose `postgres` for live), port 5432, any query parameter other than `schema=public` refused (blocks `?host=`, `?options=`), fragment refused, bucket and public URL checks, then `connectTarget` re-asserts `current_database()/current_schema()/inet_server_port()` against the resolved profile (F17). Error text never leaks the URL (`cliFailure`).
- RESTRICT on products, assets, users, vendor profiles and batches, CASCADE only on `catalog_source_images.product_image_id` (F16). I checked the API: `src/**` has no hard `product`/`asset3D`/`user`/`vendorProfile` delete (products are soft-deleted with `status DELETED` + `deleted_at`, vendor-products.controller.ts:300), and the only hard delete near this data is `productImage.delete` (vendor-products.controller.ts:379), which the CASCADE covers. So RESTRICT will not turn an ordinary API flow into a 500.
- Deviation 3 is correct and clever: `products_content_touch` is a BEFORE UPDATE trigger that bumps the version only when one of the listed columns (including `status`) changes. A second UPDATE that sets only `content_version`/`content_updated_at` does not re-trigger it, so the restore is sound. The DB-check compares every column except `status` (`select *`), so a future trigger change would be caught.
- The importer password hash goes through the API's own `verifyPassword` and resolves `false` rather than throwing (test line 562).
- The runner is properly isolated: URL rewritten to e2e only, `current_database()` asserted, previous migrations checksum-verified, a uniquely named scratch DB dropped in `finally`, explicit minimal env for child processes, 0700/0600 evidence files.

## Findings

Severity: Major (fix before commit), Minor (fix before 05b-3 / 05h or record), Nit.

### M1. Major. `deactivate`/`reactivate` overwrite statuses they never set (resurrection of DELETED, DRAFT and manually INACTIVE products)

`rollback.ts:133-136` (the `UPDATE products SET status=$1 ... AND status<>$1`).

`DEACTIVATE` sets every non-INACTIVE bound product to INACTIVE, including `DRAFT` and `DELETED` ones. `REACTIVATE` sets every non-ACTIVE one to ACTIVE, including products that:

- a vendor soft-deleted (`status DELETED` + `deleted_at`, vendor-products.controller.ts:300),
- a vendor or admin put back to `DRAFT`,
- an admin set `INACTIVE` for a licence complaint before the kill switch was ever used.

Visibility queries also check `deleted_at` and `taken_down_at` (home.service.ts:34, categories.controller.ts:37), which hides some of these. `DRAFT`/`INACTIVE` products with `deleted_at` NULL become public. A DELETED product becomes ACTIVE with `deleted_at` set, which is an inconsistent state the API treats as "DB admits DELETED + deleted_at" only. This contradicts D4/§2.7 ("nothing resurrected"; admin/vendor edits are never touched), and the test at `db-check.ts:559-560` enshrines it (the INACTIVE + soft-deleted row returns to ACTIVE). The implementer raised this as open question 1; the licence angle makes it more than cosmetic (CC BY takedown by an admin silently undone by `reactivate`).

**Fix:**
- `DEACTIVATE`: `WHERE status='ACTIVE' AND deleted_at IS NULL`, and record the ids it changed (for example `counts: {changed, productIds}` in the audit row, or a small child table; no migration change is needed with JSONB `counts`).
- `REACTIVATE`: restore only ids recorded by DEACTIVATE rows with `ref_batch_id = batch` and that are still `INACTIVE AND deleted_at IS NULL AND taken_down_at IS NULL`.
- Without recorded ids, the minimum is `status='INACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL` for `REACTIVATE`.
- Change the test: a product a human set INACTIVE/DRAFT/DELETED before `deactivate` must keep exactly that status after `deactivate` + `reactivate`.

### M2. Major. `rollback` marks the batch `ROLLED_BACK` even when products were retained; the kill switch then refuses and a retry is a no-op

`rollback.ts:48` (early return), `rollback.ts:110` (status update), `rollback.ts:124` (`batch_rolled_back`), test `db-check.ts:579-580`.

Retained products keep their provenance, stay `ACTIVE` and stay public. After that:

- `changeStatus` throws `batch_rolled_back`, so the only bulk kill switch cannot deactivate the retained products. F14 exists precisely because "rollback keeps any product that a design already references ... the admin UI has no bulk action".
- A second `rollback` returns `{removed: [], retained: []}` (line 48) and never retries the leftovers once their references disappear. It also misreports `retained` as empty.
- A later re-apply plans these records as NOOP (provenance exists), so nothing re-evaluates them either.

The rollback precondition (live traffic creates `interaction_events` rows quickly, which also count as references) makes "retained" the normal outcome after publication, so this will bite on live.

**Fix:**
- Set `ROLLED_BACK` + `rolled_back_at` only when `retained` is empty. Otherwise keep `APPLIED` and record `{removed, retained}` in an audit row or in `counts`.
- Make `rollback` re-runnable on the remaining provenance rows. On replay, recompute and return `retained` from the live provenance table, not `[]`.
- Allow `deactivate`/`reactivate` while any bound product remains (guard on provenance rows, not on batch status).
- Do not change the migration's CHECK for this (the e2e DB already carries the committed checksum; see m8). Keep the two statuses and use `rolled_back_at`/`counts` for the partial state.
- CLI: exit non-zero (for example 3) when `retained` is non-empty, so scripts cannot read a partial rollback as success.

### M3. Major. The reference scan reads privilege-filtered `information_schema` views; a non-owner role silently disables the data-loss guard

`rollback.ts:13` (the `referenced()` query over `table_constraints`, `key_column_usage`, `constraint_column_usage`).

Per the PostgreSQL docs, `constraint_column_usage` lists only columns of tables **owned by a currently enabled role**, and `key_column_usage` only columns the current role owns or holds a non-SELECT privilege on. If the live importer connects as a role that is not the table owner (a read/write app role, which is common), the result is empty, `referenced()` is always false, and rollback deletes products whose `product_variants`, reviews, favourites, questions, bundle members and campaigns are `ON DELETE CASCADE`. FKs with RESTRICT/NO ACTION would still stop the DELETE, but cascades would silently destroy vendor/user data. The join is also on constraint name only (names are unique per table, not per schema), so unrelated constraints can cross-match (that only over-retains or errors, which is safe).

**Fix:**
- Query `pg_constraint` instead (`contype='f' AND confrelid='public.products'::regclass`, columns from `conkey`/`attname`), which needs no ownership.
- Add a runtime sanity assertion before any delete: the discovered FK set for `products` must include a fixed minimum (for example `product_variants`, `favorites`, `product_reviews`, `inquiry_threads`, `model_requests`), otherwise abort with a safe error code.
- Add a DB-check that lists the discovered FK tables for `products`, `assets_3d`, `product_images`, `vendor_profiles` and `users` and compares them with `pg_constraint`.

### M4. Major. The retention rules are largely untested, and the claims in deviation 3 / "what changed" have no direct test

`db-check.ts:585-618` (the only retention scenario).

Evidence says `product_variants` and the new `childReferenced` were added precisely because variants cascade. The DB-check proves retention only for `designs.scene` (soft text reference) and `model_requests` (FK). It does not cover:

- a `product_variants` row (the cascade the validation note says was silently destroying data),
- a favourite, a product review, an inquiry thread (the cascade/SET NULL families),
- a vendor retained because of `vendor_members`, a vendor product or an inquiry (only "credential changed" is tested, line 566),
- `childReferenced` (a row pointing at the product's asset or image).

There is also no atomicity test for apply or rollback: every negative apply case fails before the first write (preflight, digest, ack, plan_blocked). Nothing proves that a failure **after** the first INSERT leaves the database untouched.

**Fix (add tests):**
- A table-driven retention test: one imported product per reference kind (variant, favourite, review, question, inquiry thread, bundle member, campaign product, an `assets_3d`-referencing row, a `product_images`-referencing row, a design scene). For each, assert `retained`, assert the referencing row still exists, and assert the provenance and product rows are intact.
- A vendor-retention test via `vendor_members` and via an unrelated product of the vendor.
- An apply atomicity test: make the second record's insert fail deterministically after the plan (for example pre-insert a `users` row with the uuid5 id of the importer vendor user but another email, which the plan cannot see as a conflict, or a `catalog_source_*` row), then assert the whole-DB fingerprint is unchanged.
- A rollback atomicity test (inject a failing FK late) with the same fingerprint assertion.

### m1. Minor. `snapshot` loads every user email into memory to check two addresses

`snapshot.ts:22` (`SELECT email FROM users`) and `snapshot.ts:29` (hard-coded `['renoda-acik-katalog','renoda-studyo']` and `@renoda.invalid`).

On live this reads all customer emails (PII) into the importer process and into the CLI memory for no reason, and the vendor slugs/emails are duplicated instead of coming from the plan defaults (`vendor.email`), so a defaults change would silently stop detecting collisions. The comparison is also case-sensitive.

**Fix:** pass the vendor emails from `verified.defaults.vendors` and run `SELECT lower(email) FROM users WHERE lower(email) = ANY($1)`. Same for `products`: select only `id = ANY(planned ids) OR slug = ANY(planned slugs)`.

### m2. Minor. `plan` and `snapshot` cannot run against the `live` profile

`profile.ts:49-56`, `cli.ts:30` (resolveProfile is called with the digest for every mode).

`live` requires `--plan-sha256` and `--ack <12 hex>`, but the plan digest is the output of `plan`. The read-only modes therefore cannot run on live, and operators will be tempted to relax the guard. Separate the two: `resolveProfile(env, profile, {mutating, ack, planSha})` with the ack required only for `apply`, `rollback`, `deactivate`, `reactivate`. Also open the read-only modes with `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY` so `snapshot`/`plan` cannot write even by mistake.

### m3. Minor. Rollback scans `designs.scene::text` once per product

`rollback.ts:56`.

267 sequential `scene::text LIKE '%id%'` scans of the whole `designs` table, with the advisory lock and product row locks held. Fine for a few designs, slow on live with thousands of multi-hundred-KB scenes. Do one pass: `SELECT DISTINCT m[1] FROM designs d, regexp_matches(d.scene::text, '(id1|id2|...)', 'g') m` (ids are uuid5, no regex metacharacters, still bind them), or `unnest($1::text[]) p JOIN designs d ON position(p in d.scene::text) > 0` as a single statement.

A design saved after the check but before COMMIT can still reference a product that is then deleted (soft reference, no FK). This is inherent; document it and run rollback before traffic or after `deactivate`.

### m4. Minor. Mutating helpers do not tie the client to the target and set no timeouts

`apply.ts:102-113` (`transaction`), `rollback.ts` (no `target` parameter), `apply.ts:114`.

`apply` receives `client` and `target` separately; nothing checks that `client` is the connection `connectTarget` validated. `rollback` and `changeStatus` take no target at all. Today the CLI is the only caller, so this is defense in depth. Also add `SET LOCAL lock_timeout='10s'` and a statement timeout inside `transaction()` so `FOR UPDATE`/`FOR SHARE` cannot wait indefinitely behind an admin transaction on live, and re-assert `current_database()` as the first statement after `BEGIN`. In the `catch`, guard the `ROLLBACK` so a failing rollback does not mask the original error.

### m5. Minor. `new Date()` is written to `TIMESTAMP(3)` (without time zone) columns

`apply.ts:178, 192, 264, 284` (`updated_at`), and the same pattern in the DB-check helpers.

node-postgres serialises a `Date` as local time with an offset; PostgreSQL ignores the offset for `timestamp without time zone`. On an operator machine that is not UTC (Ulaş's Mac, TR = UTC+3) every importer `updated_at` is stored three hours in the future relative to Prisma-written values. In the compose container (UTC) it is correct, so this only bites the first local real apply, but it is invisible and permanent. **Fix:** write `CURRENT_TIMESTAMP` from SQL (support a `now()` sentinel in `insert`) or pass `new Date().toISOString()` through `($n::timestamptz AT TIME ZONE 'UTC')`. Add one assertion to the DB-check that `updated_at` is within a few seconds of `now()` in the DB's own clock.

### m6. Minor. Apply never records `metadata_sha256`; staged height maps are outside the plan digest

`apply.ts:153-166` (column omitted), `apply.ts:345` (`metadataDigest` exported but unused), `apply.ts:149-151`, `apply.ts:280`.

The batch row has a `metadata_sha256` column that is never filled, and `staged.heightMap` is only checked for non-null and then stored verbatim: it is not covered by `planSha256` and not schema-checked. Within 05b-2 this is acceptable (stage is 05b-3), but record it as a 05b-3 requirement: validate the height-map shape in `stage`, hash the staged set into the batch (`metadata_sha256` or `counts`), and write it here.

### m7. Minor. Local profiles do not require a loopback `ASSET_PUBLIC_URL` host

`profile.ts:57`.

Spec conformant (it asks for a path of `/keyif-catalog`), but a local profile with `ASSET_PUBLIC_URL=https://other.example/keyif-catalog` writes foreign URLs into the local DB and later makes the apply preflight HEAD fetch that host. Require `localhost`/`127.0.0.1`/`[::1]` for `e2e` and `local-catalog`.

### m8. Minor. Migration notes (additive and safe; operational and hygiene points)

`migration.sql`.

- Additive only: `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ... ADD CONSTRAINT CHECK` on **new empty tables**. No existing rows are rewritten, no column added to an existing table. The seven CHECKs validate instantly on empty tables. I confirm "additive only".
- Lock impact: each `REFERENCES` takes a `SHARE ROW EXCLUSIVE` lock on `users`, `vendor_profiles`, `products`, `assets_3d` and `product_images` for the statement, which blocks writers to those tables, and waits behind any long-running transaction (which then queues all other writers). With about 300 products and low traffic this is milliseconds. For `deploy.sh` add `SET lock_timeout='5s'` (or deploy off-peak) and take the backup first (already planned).
- Missing indexes on FK child columns used by rollback: `catalog_import_vendors.batch_id`, `catalog_source_models.source_product_id`, `catalog_import_batches.ref_batch_id`. Tiny tables, so Nit-level performance, but the first two are filtered in `rollback`.
- No CHECK on `catalog_import_batches.profile` (`e2e|local-catalog|live`).
- New tables use `TIMESTAMPTZ`; every other table uses `TIMESTAMP(3)`. Not wrong (Prisma schema declares `@db.Timestamptz`) but inconsistent.
- If you want any CHECK/index changes: the migration was already applied to e2e with its checksum. The runner only checksum-verifies **previous** migrations, but `prisma migrate deploy` on e2e will not re-apply an edited migration. Since nothing is committed, the owner can either reset the e2e migration row by hand (not done by me) or add the changes in a second migration. This is why M2 should be fixed in code, not in the schema.
- `schema.prisma` matches the SQL (relations, `onDelete: Restrict`, Cascade on the image FK, uniques); the validation note reports no drift and I found none by reading.

### m9. Minor. Vendor account hardening and hash provenance

`apply.ts:13-14` and `apply.ts:171-193`.

Login is disabled by a fixed argon2id hash of "a discarded random secret". It verifies to `false` (good) and the `.invalid` TLD cannot receive reset mail. Two residual points:

- The hash is a public constant shared by every vendor in every environment. Its safety rests on the secret never having been recorded; the evidence does not say how or where it was generated. State that in the validation doc (generated with a CSPRNG, discarded, not in shell history or logs). If that cannot be vouched for, generate a fresh random hash per vendor at apply time and record it (rollback's "unchanged credential" test then compares against the bound row instead of a constant).
- Optional defense in depth: set the placeholder user `status='SUSPENDED'` (`suspendedUntil` NULL), which the API enforces on sign-in, refresh and every request (`schema.prisma` User.status). Check first that suspending the profile owner does not hide the store or block the later `vendor_members` binding (Q6) before adopting it.

Email collisions are handled: an existing user with the importer address yields CONFLICT `vendor_unbound` and no write (test 6 checks the foreign credential and name are untouched). A PK collision on the deterministic user id (an existing row with that uuid5 but another email) is not planned as a conflict; it just fails the transaction (safe, see the atomicity test in M4).

### m10. Minor. Rollback scope and reporting

`rollback.ts:56-70`, `rollback.ts:84-103`.

- Rollback deletes **all** `assets_3d` and `product_images` of a product, including rows a vendor added after import and which have no provenance; the R2 objects stay orphaned. Spec-conformant ("unreferenced products are deleted") but state it in the runbook, and consider retaining the product if it holds rows without provenance.
- Retained vendors: only a changed `password_hash` or any referencing row protects a vendor. A real person who changed only the company name is not detected (open question 2); acceptable per spec text.
- Reference scan includes SET NULL families (`interaction_events`), so after publication nearly every viewed product is retained (see M2).

### n1. Nit. Test structure

`db-check.ts:343-620`.

Test 3 is one 280-line test with order-dependent state; a failure in the middle gives poor diagnostics. Split into apply/mapping, idempotency, constraints, status, rollback/re-apply, retention. The "migration preservation" probe in the runner uses an empty scratch database, so it shows only that the DDL does not touch rows that were never there. It is harmless; the meaningful proof is the e2e whole-database fingerprint (58 tables, equal before/after), which I accept.

### n2. Nit. `insert()` contract and quoting

`apply.ts:92-101`.

`table` is a free `string`; the column contract applies only to the five legacy tables and column names are quoted without escaping. All callers pass constants, so there is no injection today. Make `table` a closed union and escape quotes (or reuse `ident`) so a future caller cannot reintroduce it.

### n3. Nit. Snapshot consistency

`snapshot.ts:5-26`.

Each query runs in READ COMMITTED, so the snapshot is not a single point in time. Unique constraints and the post-lock recompute make this safe (worst case `plan_stale` or a unique violation inside the transaction, which rolls back); a comment would help the next reader.

## Specific questions from the brief

- **Spec conformance:** conforms, with the deviations below. Gaps are M1/M2 (F14 semantics: "exactly the batch's products" is met literally but breaks D4), the tests in M4 and m6.
- **Migration safety:** additive only, constraints correct, lock impact negligible for about 300 products (m8).
- **Transactional correctness:** advisory lock, `FOR SHARE` re-read, digest compare, idempotent re-apply and one-transaction atomicity are right. Partial failure is correct by construction (single transaction) but untested (M4). Cascade handling is right in design and weak in implementation (M3, M2).
- **FK cascades:** `product_variants`, reviews, favourites, inquiries are protected by the generic FK scan (M3 caveat). `designs` is a soft reference handled by text search (m3). Retained-product rules work for the cases tested; the rest are untested (M4).
- **Profile and target guard:** I found no path to the wrong database. Name, host, port, query, fragment, bucket and public URL are validated, the connected target is re-asserted, and the DB-check refuses wrong expectations. Remaining points: m2 (live read-only modes), m4 (client/target coupling), m7 (public URL host).
- **SQL injection / identifier interpolation:** none exploitable. All values are bound; interpolated identifiers are code constants (`insert`) or escaped (`ident`); the runner and DB-check validate table names by regex.
- **Moderation/content_version (deviation 3):** accepted. Verified against the trigger body. The restore is sound and the DB-check proves every other column is unchanged.
- **DB-check quality:** the 7 tests prove the apply mapping, idempotency, constraints, concurrency, preflight and conflict claims credibly (exact rows, whole-DB fingerprints, mutation sensitivity for the lock). They do not prove the retention rules, partial-failure atomicity, or sane status semantics (M1, M2, M4).

## Deviations 1–8

| # | Deviation | Verdict |
|---|---|---|
| 1 | `apply` not wired in the CLI (throws `public_object_preflight_unavailable`) | Acceptable. The function is complete and DB-checked with an injected verifier, and no unguarded path exists. 05b-3 must wire it with the real HEAD verifier and add the exit-code mapping. |
| 2 | `rollback --purge-objects` deferred | Acceptable (needs the upload plan and S3 client from 05b-3). Keep it on the 05b-3 list. |
| 3 | `deactivate`/`reactivate` restore `content_version`/`content_updated_at` | Acceptable and correct (verified against the trigger). Update the spec wording "never touches content columns". |
| 4 | Whole-table fingerprints instead of scoped ones | Acceptable for the isolated e2e DB; failure mode is a false failure, not a false pass. The session advisory lock only serialises this check, not 03c's: keep "one DB-check at a time". |
| 5 | Legacy `seed.ts` re-run not executed; static regex test instead | Acceptable for the commit (a seed run against any DB was ruled out), but it is a weak proxy. Make the real re-run a hard gate before the first real-data local apply (05b-3) and before `G-A1`. |
| 6 | 401 shown at verifier level, not over HTTP | Acceptable; the API 401-vs-500 test belongs with 05g. Note the verifier test does not prove the secret is unknown (m9). |
| 7 | `product_images.thumbnail_url` does not exist | Acceptable; fix the spec mapping row. |
| 8 | Column is `"searchVector"`, not `search_vector` | Acceptable; fix the spec text. |

Not listed by the implementer but worth recording: `metadata_sha256` never written (m6), `rollback` exit code with retained products (M2), apply's timestamps (m5).

## Required before the local commit

1. M1: status semantics for `deactivate`/`reactivate` (and the test).
2. M2: `rollback` partial state, re-runnable rollback, kill switch on remaining products.
3. M3: `pg_constraint` FK discovery plus the sanity assertion.
4. M4: retention, vendor-retention and atomicity tests.

Recommended in the same pass because each is a few lines: m5 (timestamps), m1 (email query), m2 (live read-only modes), m4 (timeouts), m6 (record `metadata_sha256`). The rest can go on the 05b-3/05h list.

After these, a short re-check of the diff in `rollback.ts`, `snapshot.ts`, `apply.ts` and the DB-check is enough; no second full review is needed.

---

## Verification of the review fixes (second round)

Date: 2026-10-28. Read-only. I re-read `apply.ts`, `rollback.ts`, `snapshot.ts`, `profile.ts`, `target.ts`, `cli.ts`, `profile.test.ts`, `test/run-catalog-import.cjs` and the new/changed parts of `test/catalog-import.db-check.ts` (M1, M2, M3, M4, vendor retention, atomicity, legacy-seed test). I confirmed `migration.sql` is unchanged (mtime before the fixes, 4111 bytes).
Checks I ran: `pnpm --filter @keyif/worker typecheck` exit 0; `cd apps/worker && npx vitest run` 17 files, 197 tests passed. I did not run the DB-check, the runner or the seed; the DB results rest on the implementer's evidence.

### Verdict: APPROVE

All of M1-M4 and m1, m2, m4, m5, m6 are fixed in the code as claimed, and the three owner decisions are implemented. No blocker or major finding remains. The notes below are minor and none needs to hold the local commit.

### Finding by finding

| # | Result | Evidence |
|---|---|---|
| M1 | Fixed | `rollback.ts:239-254`: DEACTIVATE updates only `status='ACTIVE' AND deleted_at IS NULL` and records the changed ids in `counts.productIds`. REACTIVATE considers only ids that a DEACTIVATE recorded and no later REACTIVATE closed (event replay, lines 227-235), and only `INACTIVE AND deleted_at IS NULL AND taken_down_at IS NULL`. A REACTIVATE row records the whole pending set it closes (line 264), so repeats and a later human INACTIVE are not undone. Content version restore is limited to rows that actually changed (256-261). Test (db-check 670-728) covers human INACTIVE, vendor DELETED, DRAFT, taken-down, repeat, all-columns-but-status equality. Owner decision 1 satisfied. |
| M2 | Fixed | `rollback.ts:185-194`: `ROLLED_BACK` only when `retained` is empty, otherwise `counts.rollback` is recorded and the batch stays `APPLIED`. `changeStatus` is guarded on remaining provenance rows (220-224). Replay recomputes `retained` from live rows. CLI returns 3 on a partial rollback (`cli.ts:80`). Test 730-787 covers partial, kill switch on the leftover, replay, exit 3 through `run()`, retry to `ROLLED_BACK`, re-apply. |
| M3 | Fixed | `rollback.ts:35-56` reads `pg_constraint` (no ownership needed), refuses composite keys (`reference_scan_unsupported`) and aborts on a missing minimum set (`reference_scan_incomplete`) before any delete (loaded at line 120, before the first DELETE). The new codes are in `SAFE_FAILURES`. Test 789-824 compares the discovered tables with an independent `pg_constraint` query for all five tables and exercises both abort paths with stubs. |
| M4 | Fixed | Retention is now table-driven for ten reference kinds with product, asset, image, provenance and the reference itself asserted (826-968); probe tables with real FKs exercise `childReferenced`; vendor retention covers password, company name, description, contact prefs, user name, `vendor_members`, another product, plus an untouched baseline pair that is removed (970-1036); atomicity tests make apply fail after the batch row insert (pre-existing user row with the deterministic id) and rollback fail at the last step (temporary BEFORE DELETE trigger dropped in `finally`), each with a whole-DB fingerprint (1038-1072). |
| m1 | Fixed | `snapshot.ts:20-27, 52-63`: scope derived from the plan (vendor slugs, lower-cased vendor emails, planned product ids and slugs). No customer email or unrelated product is read; match is case-insensitive. Test 1194 plus the case-insensitive collision in 1146. |
| m2 | Fixed | `profile.ts:106-160`: live `--ack`/`--plan-sha256` required only when `mutating` (default true, fail closed); every other live check still applies. `cli.ts:30-36`: `snapshot`/`plan` are non-mutating and open a read-only session (`target.ts:194-195`). Unit test (`profile.test.ts:85`) and a DB test that a read-only session refuses writes (db-check 426). |
| m4 | Fixed | `apply.ts:124-150`: `lock_timeout 10s`, `statement_timeout 300s`, UTC, `current_database()` re-asserted against the target right after BEGIN, a failing ROLLBACK no longer masks the original error. `BatchMutation` carries the target. `insert()` takes a closed table union and quotes names (`apply.ts:93-119`). |
| m5 | Fixed | No `new Date()` remains in `src/catalog-import`; `updated_at` and `moderated_at` are `(now() AT TIME ZONE 'UTC')` (`apply.ts:92-93, 400-403`). Test asserts all importer timestamps are within 60 s of the DB's own UTC clock (db-check 491). |
| m6 | Fixed | `apply.ts:212-217` writes `metadata_sha256` over the manifest part plus the staged set; the test asserts the value (db-check 511). The 05b-3 requirement to validate the height-map shape in `stage` stays open, as stated. |
| Owner 2 (profile change protects vendor) | Fixed | `apply.ts:151-158, 273-282` stores `md5(profile row || user row)` per created vendor in `counts.vendorFingerprints`; `rollback.ts:163-180, 198-210` deletes a vendor only if the current fingerprint equals it (a missing fingerprint counts as changed, fail closed), in addition to the password and reference checks. Any column of either row protects the vendor, which also covers the company-name gap of open question 2. Over-protection (an automatic update of the profile) fails in the safe direction. |
| Owner 3 (legacy seed on e2e only) | Accepted, see isolation below. | |

### Runner and legacy-seed isolation

- The runner still forces e2e: `DATABASE_URL` must be `keyif_catalog` or `keyif_catalog_e2e` on loopback:5432 with no extra query parameters, and is then rewritten to `keyif_catalog_e2e`; `current_database()/schema/port` are asserted; prior migrations are checksum-verified; the child environment is built explicitly from that e2e URL (`run-catalog-import.cjs:112-119, 141-151`). `--with-legacy-seed` only sets `CV2_05B_LEGACY_SEED=1` for the DB-check child; no other argument is read.
- The seed step runs inside the DB-check, whose `target` comes from `resolveProfile(..., 'e2e')` (name pinned to `keyif_catalog_e2e`) and whose connection is re-verified by `connectTarget`. The seed child gets an explicit environment: `DATABASE_URL = target.databaseUrl` (e2e), all `S3_*` set to a loopback fake server on an ephemeral port, `ASSET_PUBLIC_URL` a plain string. I read `prisma/seed.ts` and `prisma/seed/catalog.ts`: `dotenv` is loaded without override, so the explicit variables win; every S3 setting the seed needs is `requireEnv` or defaulted and all are set; the seed never `fetch`es `ASSET_PUBLIC_URL` (only builds URL strings). So the seed cannot reach `keyif_catalog` or real storage. The test is skipped unless the runner sets the flag.
- The e2e restore (row backup before, restore under `session_replication_role='replica'`, fingerprint equality asserted, `failure` rethrown after the restore) is sound for an exclusive e2e database.

### New minor notes (none blocks the commit)

1. **Restore needs exclusive use of e2e (Minor).** The restore deletes every row, in every table, that is not in the pre-run backup. If the e2e API (3101), 03c's surface-admission check or any other writer uses `keyif_catalog_e2e` during the run, its rows are deleted. Say so in the runner header and the runbook ("run `--with-legacy-seed` with nothing else on e2e"); a failure leaves the backup file in the 0600 run directory for manual recovery.
2. **Event order uses `created_at` (Nit).** `changeStatus` replays DEACTIVATE/REACTIVATE rows ordered by `created_at,id` (`rollback.ts:228`); `created_at` defaults to `now()`, the transaction start time. Two operators starting kill-switch commands within microseconds of each other could be ordered differently from their lock acquisition. Use `clock_timestamp()` for those audit rows (or order by an insert sequence) if you ever allow concurrent operators.
3. **`referencingColumns` does not check that the FK targets `id` (Nit).** `pg_constraint` returns every FK to the table; the old code filtered `column_name='id'`. An FK to another column (for example a slug) would be compared with the id value: a false negative for that FK, or a type error that aborts (safe). Add `c.confkey[1] = (SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')`. No such FK exists today (the independent-query test would not notice it because it compares tables, not columns).
4. **Pending semantics are inherent (Info).** A product the kill switch deactivated and that an admin then leaves INACTIVE on purpose is indistinguishable from a kill-switched one and will be restored by `reactivate`. A takedown (`taken_down_at`) is protected; an admin who wants a product to stay off should use a takedown. Mention it in the runbook.
5. **Still open from round one (not requested, not blocking):** m3 (single-pass `designs.scene` scan), m7 (loopback public URL for local profiles), m8 (migration hygiene and lock timeout in deploy), m9 (record how the discarded secret of `IMPORT_PASSWORD_HASH` was generated; optional SUSPENDED placeholder users), m10 (rollback deletes non-provenance assets/images; document), n1-n3. m9 should be answered before the first live apply.

### Final verdict: APPROVE

Ready for the local commit once the author is content to leave notes 1-5 as follow-ups (note 1 is a one-line comment worth adding now).
