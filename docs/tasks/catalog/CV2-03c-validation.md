# CV2-03c validation: surface admission and authoring

Date: 2026-10-27. Branch `feature/catalog-v2`, base HEAD `08b50eb`. Spec:
[CV2-03c-surface-admission.md](CV2-03c-surface-admission.md) (architect APPROVE). Implemented by a Claude Sonnet 5.5
agent; nothing is committed, pushed or stashed. This is implementation evidence, not an independent review: code,
API/security and web reviews are still required by the workflow before this is considered complete.

## What was implemented

- Migration `20261027213000_surface_draft_admission` (SHA-256 `69cdda6e2fb1f2b6bc06dbacc2f080cb4990d2883c2a97b14f2e0654a19137f4`),
  one transactional script with local `lock_timeout 10s` / `statement_timeout 120s`: double preflight (before and under
  table locks) that STOPs on unexpected SURFACE rows, nonpositive/nonfinite OBJECT dimensions or broken associations;
  `SurfaceTarget` enum and `product_surface_profiles` (+ `surface_profile_targets_valid`); five NOT NULLs dropped;
  `products_kind_shape`, `products_surface_publication_closed`, `products_surface_commercial`; association triggers on
  `assets_3d`, `model_requests`, `product_variants`, `bundle_members` (SQLSTATE 23514, named constraints, FK semantics kept);
  deferred constraint triggers for profile/kind; profile parent-immutable and immediate delete guard; `surface_profile_content_touch`;
  `products_content_touch` extended with a SURFACE-only SKU comparison; `products_kind_admission` dropped last. No UPDATE, no
  seed, 03a SQL untouched.
- Schema (`schema.prisma`): `SurfaceTarget`, `ProductSurfaceProfile`, nullable geometry/anchor/fixture, comments.
- API: `SurfaceProductsService`, `surfaceDraftReadiness`, `VendorSurfaceProductsController`
  (`vendor/surface-products`), `AdminSurfaceProductsController` (`admin/surface-products`), DTOs/responses, the
  `X-Surface-Revision` parser, shared `product-identity.ts` (slug/SKU helpers extracted from the legacy controller, behaviour
  unchanged). Generated client: additive routes/DTOs only.
- Nullable-type fallout fixed behind the existing OBJECT guards (no `!`, `Number(null)` or fake defaults).

## Verification (all fresh, all in this session)

Database targets: only `keyif_catalog_e2e` (migration applied with `prisma migrate deploy`, after a rolled-back dry run in a
transaction) and read-only queries on `keyif_catalog`. Redis DB 6 only, bucket keyif-catalog, no listener on 3101/5274.
Runner scripts (reviewed by me only, not independently): `/private/tmp/catalog-cv2-03c/` (`run.cjs`, `run-with-worker.cjs`,
`env.cjs`, modelled on the 09b1 runner; forces local host/5432, e2e DB/public, Redis 6, minimal env, pre/post preflight with
checksum verification of all 31 migrations, live 3100/5273 listener snapshot, owned worker group torn down). Logs and
`evidence.json` per run live in `run-*` directories there.

| Check | Result |
| --- | --- |
| `pnpm build` | PASS (exit 0; api 218 files, TSC 0 issues) |
| `pnpm typecheck` (all packages) | PASS |
| `pnpm lint` (`eslint . --max-warnings 0`) | PASS |
| Unit suites (`pnpm test`) | PASS: api 33 files / 497 tests (was 31/435 before; +62 new: 49 service/DTO/header, 13 readiness); worker 16/178; web 53/580; scene-engine 26/435; scene-schema 2/16; catalog-manifest 5/208; api-client 1/13; mobile run in the same command, exit 0 |
| Release-blocking DB matrix `surface-admission.db-check.ts` (new config `vitest.surface-admission.config.ts`, script `test:surface-admission:reviewed`) | PASS 53 tests: migration/history/checksums/trigger metadata, every SQL negative of spec section 6 (shape, publication, commercial, kind immutability both ways, targets empty/duplicate/NULL/NULL-array/non-1-based/unknown label, missing/OBJECT profile at COMMIT, profile delete/reparent/DELETE+INSERT refusal, legitimate cascade, each association INSERT and FK reassignment, content-version table), concurrency over 3 separate pools (same-token edits: one wins; double review: one wins, one audit row; 12 review-vs-edit rounds; 10 delete-vs-edit rounds; 120 coherent concurrent reads, no torn content/revision; category rename + edit + review + delete interleave without deadlock), worker tuple/promotion/job with a real OBJECT asset and a real SURFACE product. Evidence: preservation fingerprints of 11 unrelated tables equal before/after, leftovers 0. |
| Persisted-draft HTTP matrix `surface-matrix.e2e.ts` (real AppModule, real guards/pipe) | PASS 27 tests: ordinary, reviewed-then-edited, soft-deleted, second-tenant and other-vendor NULL-geometry drafts sharing category/vendor with OBJECT controls; every row of the spec's section 6 table; recording spies on storage put/delete/presign, asset queue and mailer prove no external effect (storage spies are not real storage validation) |
| Authoring contract `surface-authoring.e2e.ts` | PASS 85 tests (create/list/detail/patch/delete, 48 validation rejections under the real pipe, category eligibility incl. hidden ancestor/nonleaf/outside/cycle/added descendant/category later hidden, SKU all-kind uniqueness, header rejections, stale tokens, tenant/role/status guards, admin queue/filters/review/audit, ANALYST read-only) |
| Full API e2e on `keyif_catalog_e2e` with one owned worker (`run-with-worker.cjs`) | PASS 33 files / 368 tests (dir `run-e2efull-d45bd4a7-...`), worker gone, queue idle afterwards, live 3100/5273 listeners unchanged |
| Existing guard DB checks, adapted to the replacement constraints | `product-kind.migration-check` 7/7, `promotion-locks.db-check` 8/8, worker `asset-target.db-check` 4/4: PASS |
| OpenAPI export + client generate + client typecheck | PASS. Structural diff against HEAD: 5 paths and 12 schemas added; 0 paths, 0 schemas removed or changed (`/private/tmp/catalog-cv2-03c/openapi-old.json` vs new) |
| `git diff --check` | PASS |

## Deviations from the spec and from the code's reality (with reasons)

1. **Existing DB checks rewritten.** 03a's first-deployment branch (running `migrate deploy`, before/after fingerprints) cannot run
   once its successor exists, so `product-kind.migration-check.ts` now only repeats verification (asserts nothing pending, 03a
   checksum, replacement constraints instead of `products_kind_admission`, and a SURFACE clone with object geometry fails
   `products_kind_shape`). The historical first-deploy evidence in CV2-03a-validation.md is unchanged. The promotion-locks and
   worker asset-target checks assert the three replacement constraints instead of the old gate (and dropped "no non-OBJECT rows").
2. **Pending migration also applied.** `keyif_catalog_e2e` still lacked `20261027200000_catalog_mount_widening`; `migrate deploy`
   applied it together with 03c (it was a committed, reviewed migration). The preservation fingerprints in the DB-check were
   taken after that, so they prove 03c-era test isolation, not a pre-03c first-deploy baseline.
3. **Extra source helpers.** `hasRequiredPlacement` in `object-product.ts` (geometry plus `fixtureType`, needed because
   `fixtureType` became nullable; spec allowed narrow nullable types behind the OBJECT guard). `admin-costs.controller.ts` retry
   narrows `product` instead of re-reading `asset.product`; `admin-placement.controller.ts` only widens a count helper's key
   type; `products.service.ts` `cardsByIds` filter rewritten as `flatMap` for narrowing; `test/rooms.e2e.ts` narrows a nullable
   with an explicit throw. No behaviour change for OBJECT.
4. **`product-identity.ts`** extracted slug/SKU helpers from `VendorProductsController` (spec allowed, shared by the new service);
   the controller now delegates, legacy behaviour kept (legacy e2e green).
5. **Readiness price check** is `price > 0`: a zero price is admitted as a draft value (spec admits 0 to 10,000,000) but the
   `price` check is false so `SURFACE_METADATA_INCOMPLETE` is listed. This is my reading of the spec's "price" check.
6. **Extra error code `SURFACE_BUSY` (409)** when the bounded 5 s `lock_timeout` of an authoring/review transaction expires, and
   `SURFACE_UPDATE_EMPTY` (400) for an edit with no editable property (currency/priceUnit alone do not count). The spec requires
   bounded locks and "at least one editable property" without naming codes.
7. **`POST admin/surface-products/:id/reviewed`** returns 200 with the admin detail projection (spec gave no body or status).
8. **Matrix scope.** The matrix drives the real controllers/services over HTTP and the real database. Legacy children that cannot
   legally persist for a SURFACE are not fabricated; the pre-existing synthetic wrong-kind unit suites (object-boundaries etc.)
   remain and still pass. Review lists: `GET products/:id/reviews` for a surface id answers 200 with an empty list (it is a
   read of the review table and was never kind-aware); all review/question/inquiry writes answer 404.
9. **Padded revision header** (` 1`) is covered by the parser unit test only; HTTP trims header whitespace before the handler.
10. **Category eligibility** treats the canonical root itself as ineligible (strict descendant required) and requires every
    ancestor ACTIVE; evaluated in one recursive SQL statement without category locks.
11. **Review conflict ordering:** a stale `expectedRevision` is reported before `SURFACE_ALREADY_REVIEWED`.

## Environment effects to know about (nothing hidden)

- **Dev API watcher restarted itself.** `pnpm build` / `openapi:export` rewrote `apps/api/dist`, and the existing `nest start
  --watch` process on 3100 (not touched by me) re-launched (PID changed). It runs against `keyif_catalog`, which does **not**
  have the new migration (confirmed: no `surface_draft_admission` row there). Legacy routes keep working; the new surface routes
  and the regenerated Prisma client expect the migration, so apply it to `keyif_catalog` (owner/orchestrator step, I did not)
  before using them on 3100/5273. The regenerated client only widened nullable types.
- **Residue in `keyif_catalog_e2e`.** My first full API e2e run (no worker) timed out in the asset-pipeline tests and left one
  product `Kanepe ast-mvqvlqj7-qf0x0b` with 4 assets (3 PENDING, no worker). The existing suites (assets, messaging) already leave
  similar products by design (12 such rows predate this session). I left it: no broad deletion. I did remove only my five
  stranded jobs (matched by creation window) from Redis DB 6; the queue is idle (wait/active 0, no consumers).
- CV2-03c fixtures are fully removed: 0 products/profiles/categories/users/audit rows with the 03c stamps, 0 SURFACE rows left.

## Live data impact (documented only, nothing run)

A live deploy runs the migration in one transaction taking `ACCESS EXCLUSIVE` on `products` and `SHARE ROW EXCLUSIVE` on four
child tables for the duration of the preflight and DDL (short on current data volumes; the dev DBs checked had 0 bad rows:
no unexpected SURFACE, no nonpositive/nonfinite OBJECT dimension, no broken association). If live data violates the
positivity preflight the migration aborts with counts/ids and changes nothing; repair needs separate review. Live needs a manual
backup and the owner's go; no rollback to OBJECT-only gate or NOT NULL columns once drafts exist.

## Open questions

1. Apply the migration to `keyif_catalog` (the dev 3100 DB) now, or leave to the orchestrator's normal flow?
2. Remove the leftover `Kanepe ast-*` fixture product/assets from `keyif_catalog_e2e` (exact ids known) or leave as the
   suites' existing residue?
3. Is `price > 0` the intended meaning of the readiness price check, or should 0 count as complete?

## Review fixes (CV2-03c-review-code.md CR-01..CR-10, CV2-03c-review-api-security.md F-01..F-09)

The migration SQL is **unchanged** (SHA-256 `69cdda6e2fb1f2b6bc06dbacc2f080cb4990d2883c2a97b14f2e0654a19137f4`, still equal to
the checksum recorded in `keyif_catalog` and `keyif_catalog_e2e`), so nothing needs re-applying locally.

| Item | Fix |
| --- | --- |
| CR-01 / F-04 | The three locking transactions now run with `{ timeout: 15000, maxWait: 5000 }` (`SURFACE_WRITE_TX`); `lock_timeout` is `3s` (`SURFACE_LOCK_TIMEOUT`). `isLockTimeout` matches driver codes 55P03 and 40P01 (also through `cause`/`meta`/`originalCode`) as well as message text. Unit tests: five error shapes map to 409 `SURFACE_BUSY` for edit, delete and review without write or audit; an unrelated error (P2028) is not disguised. DB-check: a third connection holds `FOR UPDATE` past the bound and all three calls answer `SURFACE_BUSY` (measured 6019 ms, no write, no audit, retry succeeds afterwards). |
| F-02 | The review-vs-edit and delete-vs-edit tests now force both orders: a third connection holds `FOR UPDATE`, callers are started one at a time and each is proven blocked in `pg_stat_activity` before the next starts. Both orders are asserted to occur: review/edit 3 + 3, delete/edit 3 + 3. |
| CR-04 | A targets-only PATCH also writes `products.updated_at` (unit + e2e: `updatedAt` moves with the revision; a no-op does not). Review acknowledgement stays a deliberate non-edit (does not touch `updated_at`). |
| CR-05 | `admin-insights` `durations().product` has `kind = 'OBJECT'`; matrix test shows `responseTimes` unchanged after a surface acknowledgement. |
| CR-09 | `ownedSurface` runs before the empty-PATCH check, so a foreign empty edit is audited (unit + e2e). |
| F-05 | Shared `NoNulChar` validator on every surface text field and the review note (400 `VALIDATION_FAILED`); unit cases for name/description/brand/sku/note and two e2e rejection rows plus edit/review cases. |
| CR-06..08, CR-10 | `hasRequiredPlacement` tested and used by `detailBySlug`; ternary in `admin-costs` retry commented; dead `isPositiveRevision` removed; duplicate import fixed; the targets cast replaced by a throwing canonical call; the post-review unit test scripts a reviewed row and asserts `reviewPending: false`; the lock-timeout literal is the exported constant; review `note` passed as `dto.note || undefined`; `price` check description in the response DTO ("true when the price is greater than 0"). Not done: `SURFACE_BUSY`-independent `skuRace` unit test, an `@ApiConflictResponse` contract (F-07), a per-vendor draft cap (F-06, decision for 03d/05), a shared constants module for the parser. |
| Readiness | `price > 0` is kept and documented in the OpenAPI description. |
| CR-03 | The db-check runner is in the repo: `apps/api/test/run-surface-admission.cjs`, script `pnpm --filter @keyif/api test:surface-admission:reviewed` (forces local 5432 / `keyif_catalog_e2e` / public, Redis DB 6, local MinIO, minimal env, checksum preflight of every migration before and after, 3100/5273 listener check, 0700 output directory under `os.tmpdir()`). The db-check `beforeAll` no longer requires zero non-OBJECT rows: leaked drafts from other runs are tolerated (recorded as `preexistingSurfaceRows`), only its own run-scoped ids are removed and asserted absent. A scoped `**/*.cjs` override in `eslint.config.mjs` allows Node globals in that runner. |

### F-01 / CR-02: preflight abort and preservation evidence (throwaway database)

One scratch database `keyif_catalog_scratch_03c` on the same local PostgreSQL (created and dropped by
`/private/tmp/catalog-cv2-03c/scratch.cjs`, `DROP DATABASE ... WITH (FORCE)`, dropped: true), migrated with `prisma migrate deploy` through
`20261027200000_catalog_mount_widening` (30 migrations), result in `/private/tmp/catalog-cv2-03c/scratch-evidence.json`.

- **Run 1, violating data** (OBJECT rows with width 0 and width NaN plus clean OBJECTs with variant, asset and bundle rows): `migrate deploy`
  failed with P3018 / P0001 `surface_draft_admission preflight: 2 OBJECT product(s) without positive finite dimensions; ids: <both ids>`
  (message names the count and both ids). Afterwards: fingerprints of all 50 tables unchanged (products 4 rows, same md5), no
  `product_surface_profiles`, `products_kind_admission` still present, no new check, `width` still NOT NULL, exactly one history row for the
  migration with `finished_at` NULL and `rolled_back_at` NULL (the failed row), zero successful rows. Recovery per runbook below
  (`migrate resolve --rolled-back`, repair, retry) worked.
- **Run 2, clean data** (after the injected rows were deleted and the retry): clean apply succeeded, history now holds the rolled-back row and
  one successful row with `applied_steps_count` 1 and the file checksum; per-table fingerprints (count and md5 of every row) of all 50 tables are
  identical before and after the apply; `product_surface_profiles` empty; the legacy gate is gone; all products still OBJECT.
- **`keyif_catalog` (dev, 3100):** the coordinator had already applied mount widening and 03c there (history 2026-10-27T17:29:42Z, checksums above equal the files,
  312 products, 0 SURFACE, three new checks present, gate absent) before I could capture the before/after fingerprints, so that apply has no own
  fingerprint pair; the scratch Run 2 is the preservation evidence for the identical SQL. I did not touch `keyif_catalog` and did not restart 3100.

### Live apply runbook (F-03)

Read-only first, on live, before any decision (counts must be 0 except the total):

```sql
SELECT count(*) FROM products WHERE kind <> 'OBJECT';
SELECT count(*) FROM products WHERE NOT (width > 0 AND depth > 0 AND height > 0 AND width < 'Infinity'::float8 AND depth < 'Infinity'::float8 AND height < 'Infinity'::float8);
SELECT count(*) FROM products WHERE anchor_type IS NULL OR fixture_type IS NULL;
SELECT (SELECT count(*) FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE p.kind <> 'OBJECT')
     + (SELECT count(*) FROM model_requests r JOIN products p ON p.id = r.product_id WHERE p.kind <> 'OBJECT')
     + (SELECT count(*) FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.kind <> 'OBJECT')
     + (SELECT count(*) FROM bundle_members b JOIN products p ON p.id IN (b.bundle_product_id, b.member_product_id) WHERE p.kind <> 'OBJECT');
SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5;  -- nothing failed or pending before this one
SELECT count(*) FROM pg_stat_activity WHERE state <> 'idle' AND xact_start < now() - interval '30 seconds';  -- long transactions
```

0. **Mandatory read-only precondition (R3), before anything else.** Run
   `apps/api/prisma/preconditions/20261027213000_surface_draft_admission.precheck.sql` against the target database (for example
   `psql "$DATABASE_URL" -f ...`; it is a single `SELECT` and writes nothing). It must return **zero rows**. A row means the
   immutability trigger `products_kind_immutable_trg` is missing, disabled (`tgenabled 'D'`), replica-only (`'R'`) or not the
   `ROW BEFORE UPDATE OF kind` trigger calling `public.products_kind_immutable()`: STOP, do not deploy, repair only through a
   separately reviewed forward change (never edit the applied 03a/03c SQL or checksums). The migration's own preflight only checks that
   the trigger exists, so this gate is external by design.
1. **Owner go and manual backup first** (`pg_dump` of the catalogue database; keep the file until the drafts are verified). No data is converted, so the backup is for safety, not for the DDL.
2. **Quiesce writers:** stop the asset worker (it holds product/asset locks during promotion) and make sure no import or long report is running. The migration takes `ACCESS EXCLUSIVE` on `products` and `SHARE ROW EXCLUSIVE` on `assets_3d`, `model_requests`, `product_variants`, `bundle_members`; while `LOCK TABLE products` waits (at most the 10 s `lock_timeout`) new statements on `products` queue behind it. Hold time after acquisition is milliseconds at current volumes (about 7,500 rows after the import: three CHECK scans).
3. **Apply** through the normal deploy (`infra/deploy.sh origin/main`: `migrate` finishes before `api` starts). The script is atomic: a timeout or preflight failure rolls everything back and leaves 03b state (closed gate). A retry is safe.
4. **If it fails:** the failure leaves a failed row in `_prisma_migrations` (P3009 on every later deploy). Read the error (a preflight message lists counts and up to 20 ids), repair data in a separately reviewed step (never a silent fix), then `prisma migrate resolve --rolled-back 20261027213000_surface_draft_admission` and redeploy. A lock timeout needs only the resolve and a retry in a quieter window.
5. **After:** verify `products_kind_admission` absent, the three constraints validated, history row with `applied_steps_count` 1, then restart the worker.
6. **Rollback:** forward-only. There is no runtime switch; operational rollback is redeploying the previous image (schema and guards stay, kind guards keep surfaces invisible to old code) or leaving the routes up. Do not reinstall the OBJECT-only gate or the NOT NULL columns once drafts exist.

### Check results after the review fixes (this session)

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck`, api-client, scene-schema, scene-engine, jobs, web typecheck | PASS |
| `eslint` on `apps/api apps/worker packages/api-client eslint.config.mjs --max-warnings 0` | PASS |
| API unit suite | PASS 33 files / 511 tests (was 497; +14: busy/lock-error mapping, NUL, CR-04, CR-09, tx budget, placement guard) |
| Other unit suites | web 54 files / 582, scene-engine 26/435, scene-schema 2/16, catalog-manifest 5/208, api-client 1/13: PASS |
| `pnpm --filter @keyif/api test:surface-admission:reviewed` (new in-repo runner) | PASS 54 tests, liveUnchanged true, 31 migrations verified, forced orders review 3+3 / delete 3+3, `SURFACE_BUSY` 6019 ms, 141 coherent reads, leftovers 0, 11-table fingerprints equal |
| `surface-authoring.e2e` + `surface-matrix.e2e` | PASS 117 tests (89 + 28) |
| Full API e2e with one owned worker | PASS 33 files / 373 tests, worker gone, queue idle, 3100/5273 listeners unchanged |
| OpenAPI | regenerated through a temporary swc build (no `nest build`, `apps/api/dist` and the 3100 watcher untouched); 0 paths/schemas changed against HEAD, only the new `price` description differs from the previous export |
| Scratch migration evidence | PASS (see above), scratch database dropped |

**Not green, not mine:** `pnpm typecheck` at the root and the worker unit suite currently fail in `apps/worker/src/catalog/{a09-cli,cli,freeze-r3}.ts`
(`canonicalLeaves` is no longer exported by `packages/catalog-manifest/src/index.ts`, 11 worker tests). These files and the manifest package are
the orchestrator's concurrent CV2-05 work-in-progress (modified/untracked in the worktree; the manifest `src/index.ts` was edited after my last good
full run at 19:31); I did not touch them. `pnpm build` was not re-run for the same reason and to leave `dist` and the dev watcher alone; the API
compiled cleanly with `tsc -p tsconfig.build.json` into a temporary directory.

## Re-review fixes (CV2-03c-rereview.md R1-R4)

The migration SQL and its checksum are untouched (`69cdda6e...19137f4`).

- **R1 / R2: one shared history rule.** `apps/api/test/migration-history.cjs` (`migrationHistoryProblems`) is used by the runner preflight
  (`test/run-surface-admission.cjs`, before the child is spawned) and by the db-check `beforeAll` (before the first fixture INSERT, so a
  failure skips every test and writes nothing). Rules: reject every row that is unfinished and unresolved, whatever its name; require exactly
  one successful (finished, not rolled back) row per repository migration with the file's SHA-256; ignore resolved rollback rows, so the
  documented `migrate resolve --rolled-back` plus successful retry shape passes; tolerate applied migrations that have no directory here.
  The in-test history check now uses the same function and reads the replacement migration's successful row only. DB-free tests
  `src/catalog/migration-history.spec.ts` (7): clean, recovery shape (resolved row before/after the successful one), foreign applied
  migration, unresolved failed row (outside the checkout and next to a successful same-name row), zero successful rows (also a resolved-only
  one), checksum mismatch, duplicate successful rows, all problems reported, and the real directories hash to 64-hex checksums.
  The runner cannot reach the spawn after a failing history by construction (`preflight()` throws first).
- **R3: external read-only precondition.** `apps/api/prisma/preconditions/20261027213000_surface_draft_admission.precheck.sql` plus runbook
  step 0 above. Proven on a throwaway database `keyif_catalog_scratch_03c` (migrated to the pre-03c state, dropped afterwards; evidence
  `/private/tmp/catalog-cv2-03c/precheck-evidence.json`): enabled origin 0 problems; disabled 1; replica-only 1; enabled always 0; missing 1;
  recreated correctly 0; wrong shape (any UPDATE, or AFTER UPDATE OF kind) 1 each; wrong function 1; and the migration's own existence check
  still passes for a disabled trigger (the gap this gate closes). Read-only runs on `keyif_catalog_e2e` and `keyif_catalog`: 0 rows each.
- **R4: bounded lock-error inspection.** `isLockTimeout` reads only `code`/`originalCode`/`sqlState`, `message`, `meta.code`,
  `meta.message` and `cause` (bounded depth 4, visited set, strings capped at 1000 chars), never serialises metadata, takes SQLSTATEs from exact
  fields and matches only specific lock/deadlock phrases in messages (a code mentioned in free text or in unrelated meta is not enough).
  New unit cases: cyclic meta, BigInt meta and a cyclic cause all rethrow the ORIGINAL error object (no TypeError, no `SURFACE_BUSY`);
  wrapped `originalCode` and a Prisma message carrying the SQLSTATE map to `SURFACE_BUSY`; a real code next to cyclic/BigInt metadata is still
  found; `P2025` with "55P03" in text and meta is not relabelled.

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` | PASS |
| `eslint apps/api eslint.config.mjs --max-warnings 0` | PASS |
| API unit suite | PASS 34 files / 522 tests (was 33 / 511; +7 history, +4 R4) |
| `pnpm --filter @keyif/api test:surface-admission:reviewed` (shared gate active, isolated as before) | PASS 54 tests, 31 migrations verified, listeners unchanged |
| Precheck scratch regression | PASS (values above), scratch database dropped |

Not re-run (unchanged code paths, other than the history gate): the HTTP surface e2e and the full API e2e with worker. `packages/catalog-manifest`,
`apps/worker` and `tools/catalog-cv2` were not touched.
