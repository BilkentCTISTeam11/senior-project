# CV2-03c independent API, database and security review

Date: 2026-10-27. Reviewer: independent AppSec/API/DB review (did not write the code). Worktree
`/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, base HEAD `5795212`, **uncommitted** CV2-03c
changes (`git status` + `git diff` + untracked files). Reviewed against `CV2-03c-surface-admission.md`,
`CV2-03-surface-products.md`, the 03a/03b* guard specs and the implementer's `CV2-03c-validation.md` (deviations 1-11).
No existing file was edited, nothing committed. `keyif_catalog`, `keyif_mobile*`, `keyif_editor`, API 3100 and web 5273 were not touched.

## Verdict: ACCEPT WITH FIXES

No exploitable vulnerability, no authorisation gap, no legacy-guard regression and no non-additive API change was found. The
migration is correct by static analysis and its post-state is verified on `keyif_catalog_e2e`. The fixes are: two verification
gaps that must be closed **before the live migration** (F-01, F-02), a live-apply runbook (F-03) and small hardening/test items
(F-04 to F-07). None of them requires changing the migration SQL. The local commit may proceed once F-02 is addressed or
explicitly deferred by the orchestrator; F-01 is a gate for live, not for the commit.

## What I ran (all fresh, this session)

Everything went through the implementer's reviewed runner `/private/tmp/catalog-cv2-03c/run.cjs` (forces local 5432,
`keyif_catalog_e2e`/public, Redis DB 6, bucket `keyif-catalog`, minimal env, pre/post checksum preflight of all 31 migrations,
3100/5273 listener snapshot). All runs: `liveUnchanged: true`, preflight 31 migrations verified, `legacyGatePresent: false`.

| Check | Result |
| --- | --- |
| API unit tests, `pnpm exec vitest run` in `apps/api` | PASS 33 files / 497 tests (surface unit 62: 49 service/DTO/header + 13 readiness) |
| `surface-admission.db-check.ts` (config `vitest.surface-admission.config.ts`) | PASS 53/53. Evidence: leftovers 0, 11-table preservation fingerprints equal, 126 coherent concurrent reads, delete-vs-edit 7 edit-first / 3 delete-first, review-vs-edit **12 review-first / 0 edit-first** (see F-02) |
| `surface-authoring.e2e.ts` + `surface-matrix.e2e.ts` (real AppModule) | PASS 112/112 (85 + 27) |
| Legacy regression: catalog, catalog-bundle, tenancy, vendor-access, admin-object-products, vendor-stock-import, admin-moderation e2e | 48/49. The one failure is `admin-moderation.e2e.ts` A20 "delivers a team-made GLB" timing out at 30 s because **I ran it without the asset worker** (same cause the implementer documented for their first run). Not a regression; the implementer's full run with `run-with-worker.cjs` is PASS 368/368 (evidence dir `run-e2efull-d45bd4a7-...`, which I did not re-run). |
| `prisma migrate diff` (e2e DB to `schema.prisma`, read-only introspection) | Only the two pre-existing unmanaged indexes (`products_search_vector_idx`, `store_locations_geom_idx`); no schema/migration drift from 03c |
| OpenAPI structural diff HEAD vs working tree (own script) | additive only, see section 4 |
| Migration SHA-256 | `69cdda6e...19137f4`, equals the value in the validation doc and the checksum recorded by `_prisma_migrations` in the e2e DB |

Not run, on purpose: `pnpm --filter @keyif/api-client check` and `pnpm build` (they rewrite `apps/api/dist` and the `nest start
--watch` on 3100 relaunches, which the task forbids touching); web/mobile; the worker-backed full e2e.

Side effects of my runs: new `run-rev-*` directories under `/private/tmp/catalog-cv2-03c/`. My worker-less admin-moderation
run stranded one BullMQ job in Redis DB 6 (`asset-01a17e30-660e-73df-bc00-823f13d59572`), which would make the next
`run-with-worker.cjs` abort ("queue not idle"). I removed exactly that one job after asserting it was the only waiting job and
younger than 20 minutes (script in my scratchpad). Queue is back to wait 0 / active 0; the fixture product was cleaned by the test itself.
Two read-only throwaway experiments (lock-timeout behaviour, NUL byte) used only `SELECT ... FOR UPDATE` held and rolled back on a
category row of the e2e DB and a `SELECT $1::text`; nothing was written.

## 1. Migration safety

Verified by reading `migration.sql` (286 lines) and by the DB-check post-state:

- **Double preflight, no repair.** `surface_admission_preflight()` (lines 22-65) raises on: unexpected ProductKind enum, missing/unvalidated
  `products_kind_admission`, missing `products_kind_immutable_trg`, any non-OBJECT row, any OBJECT with non-positive/NaN/Infinity
  dimension (NaN is caught because `NaN < 'Infinity'` is false), NULL anchor/fixture, any association pointing at a non-OBJECT.
  It runs at line 67 (no locks), then `LOCK TABLE` (lines 70-71), then again at line 73. There is no UPDATE/DELETE/backfill anywhere
  in the script. The function is dropped at line 74 (inside the same transaction). A failure rolls the whole transaction back
  (single implicit transaction under Prisma's multi-statement simple query; `SET LOCAL` timeouts at lines 19-20 are therefore scoped correctly).
- **CHECKs.** `products_kind_shape` (103-114) uses explicit `IS NOT NULL` / `IS NULL` branches, so a NULL cannot pass; NaN/+-Infinity fail the OBJECT branch;
  SURFACE requires five NULLs and `is_bundle=false`. `products_surface_publication_closed` (117-121) admits SURFACE only as DRAFT+live or DELETED+`deleted_at`.
  `products_surface_commercial` (124-128) requires TRY, price >= 0 and not NaN, stock/min_stock/lead_time NULL. `'Infinity'::numeric` needs PostgreSQL 14+;
  the production image is `pgvector/pgvector:pg16` (`infra/docker/postgres.Dockerfile`), so it is fine. `surface_profile_targets_valid` rejects empty, duplicate,
  NULL-element, multi-dimensional and non-1-based arrays and wraps in `COALESCE(..., false)`. All constraints are validated (DB-check asserts `convalidated`).
- **Triggers.** Association triggers (156-175) are BEFORE INSERT and BEFORE UPDATE OF the parent column(s) with a `WHEN ... IS DISTINCT FROM` guard, SQLSTATE 23514 with
  the spec's constraint names, plain unlocked read of an immutable kind (no new lock, no child-to-parent lock inversion), missing parent keeps the FK error (23503 asserted).
  Deferred constraint triggers (212-219) check Product and profile writes at COMMIT, follow cascaded hard deletes by re-looking the product up (NOT FOUND is skipped).
  The immediate profile delete guard (238-249) refuses deletion while the product exists, which closes DELETE+INSERT replacement; the legitimate parent hard-delete cascade is asserted.
  `surface_profile_content_touch` bumps only on a real targets change; the extended `products_content_touch` (267-282) is byte-identical to migration `20261003180000` plus
  `OR (NEW.kind = 'SURFACE' AND NEW.sku IS DISTINCT FROM OLD.sku)`, so OBJECT behaviour (including "SKU change is not content") is unchanged (asserted both ways).
- **Publication closed in DB and API.** DB: three CHECKs apply to inserts and updates, and also to soft-deleted rows (asserted: width=1 and stock=4 on a DELETED SURFACE still fail;
  ACTIVE/INACTIVE fail on insert and update). API: the only SURFACE writers are `vendorCreate` (status `DRAFT` literal), `vendorUpdate` (no status field in the DTO or the data object)
  and `vendorRemove` (`DELETED`+`deletedAt`); there is no activation/publication route (asserted by test at `surface-authoring.e2e.ts:444`). Both layers agree.
- **Order of dropping `products_kind_admission`.** Last statement (line 286), after every replacement constraint and trigger exists, in the same transaction, so there is no unconstrained interval.
- **Lock impact on live.** `ACCESS EXCLUSIVE` on `products` (line 70) plus `SHARE ROW EXCLUSIVE` on four child tables for the second preflight, three CHECK table scans, FK and trigger DDL. On current
  volumes (hundreds to low thousands of rows, ~7,500 after the import) the hold time is milliseconds. The real operational risk is acquisition: while `LOCK TABLE` waits (up to the 10 s
  `lock_timeout`), every new statement on `products` queues behind it. It fails closed (timeout, whole transaction rolled back). See F-03.
- **Rollback.** Forward-only and fail-closed by design (documented in the SQL header and spec); no data is converted so a failed apply leaves 03a state. There is no down script and no
  runtime kill-switch for the new routes other than redeploying the previous image. Acceptable per spec; noted in F-03.
- **Schema fit.** Prisma `Product.width/depth/height/anchorType/fixtureType` nullable, `ProductSurfaceProfile`, `SurfaceTarget` match the SQL (no drift per `migrate diff`).
  An OBJECT cannot lose a guard through nullable Prisma types: the DB CHECK enforces non-null/positive for every OBJECT regardless of what Prisma accepts, and the code paths
  I traced keep `isObjectProduct` + `hasRequiredGeometry`/`hasRequiredPlacement` (the latter is a strict superset used where `fixtureType` is read).

## 2. Authorisation and API behaviour

- **Vendor ownership / IDOR.** All three id routes call `ownedSurface` (unscoped lookup, `TenantService.assertOwned` with audit of a foreign hit, then SURFACE identity, generic 404), and every
  write re-checks `vendor_id`, `kind`, `deleted_at` and the revision under `SELECT ... FOR UPDATE` (`lockVendorRow`, service line 328). The detail read is additionally filtered by `p.vendor_id`.
  A foreign OBJECT id, a foreign SURFACE id, an own OBJECT id, a deleted id and a random id all yield the same 404; foreign hits are audited (test `surface-authoring.e2e.ts:319,330`).
  Pre-lookup validation errors (header, DTO, empty edit) are id-independent, so they are no existence oracle. `vendorId` is never taken from the client (whitelist rejects it).
- **`X-Surface-Revision` concurrency.** Token parsed strictly (`^[1-9][0-9]{0,9}$`, <= 2^31-1, repeated header arrives comma-joined and is refused). The compare happens under the product row lock;
  no-op canonical edits write nothing and keep the revision; targets are compared canonically before writing. Same-token race: exactly one winner (db-check 552). Delete-vs-edit: exactly one decides (db-check 600).
- **Admin routes.** `@Roles(Role.ADMIN)` + `@AdminAreas('catalog','moderation')` (same areas as the legacy product moderation). `RolesGuard` reads the live admin membership each request and `adminMay`
  refuses every non-GET for `ANALYST` (test `surface-authoring.e2e.ts:415`), so the `reviewed` POST is write-protected and the two GETs are readable. CONTENT_EDITOR is refused by area.
  Review CAS: product lock, stale `expectedRevision` first (409 `SURFACE_REVISION_CONFLICT`), then `SURFACE_ALREADY_REVIEWED`, and the review fields and the audit row commit in one transaction; the double-review race yields one
  winner and exactly one audit row (db-check 560). Audit metadata carries `scope:'metadata_only'`; no mail is sent.
- **Mass assignment.** Separate DTO classes (not `PartialType`), global pipe `whitelist + forbidNonWhitelisted`, `@Transform(raw)` on every typed field so implicit conversion cannot turn null/false/''/'12'/'WALL' into 0 or an array,
  `ValidateIf(value !== undefined)` so explicit null is rejected, and the write objects are built field by field (`Prisma.ProductUncheckedUpdateInput` from named fields; create sets the SURFACE nulls and DRAFT explicitly). 48 rejection cases pass under the real pipe.
  `kind`, `status`, `vendorId`, geometry (even null), stock, variants, bundles, urls, images, moderation fields are all rejected as unknown properties.
- **Injection.** Every raw SQL value is a bind parameter; the only `Prisma.raw` is the constant `p.category_id`. The recursive category query is cycle-safe (path array) and bounded.
- **Error leaks.** Responses go through `HttpExceptionFilter`; non-HTTP errors become generic `INTERNAL_ERROR` (details only in the server log). The new messages carry no ids beyond the caller's own, no SQL, no other tenant's data.
  `SKU_TAKEN` only reveals a SKU clash inside the caller's own vendor.
- **New codes.** `SURFACE_UPDATE_EMPTY` (400, raised before any DB access, unit-tested) is sound: `currency`/`priceUnit` alone do not count. `SURFACE_BUSY` (409 from `isLockTimeout`) works (I reproduced the
  Prisma/pg error shape: `P2010`, `55P03`, "canceling statement due to lock timeout" after 5.06 s) but is untested and sits on a thin margin, see F-04.
- **Reads.** One SQL statement per detail/read; list/total in one REPEATABLE READ transaction; 126 concurrent reads showed no torn content/revision pair. Pagination is bounded (`page <= 1,000,000`, `pageSize <= 100`).
- **Role/status guards.** PENDING keeps editing but cannot create; REJECTED/SUSPENDED are read-only (`TenantGuard`, tested); handler-level `@VendorScoped({access:'approved'})` overrides the class-level `draft` correctly (`getAllAndOverride`, handler first).

## 3. Legacy object guards

No path found by which a SURFACE reaches an object consumer. Evidence: (a) DB: the four association triggers make SURFACE assets, model requests, variants and bundle membership impossible; (b) the matrix test drives
real HTTP/service paths over persisted NULL-geometry drafts (ordinary, reviewed-then-edited, soft-deleted, second-tenant, other-vendor) for ProductsService list/cards/editorBatch/detail, categories/vendor pages/map/home/favorites, every legacy vendor product verb, admin moderation and
placement overview, stock, CSV import, campaigns, assets/model requests/costs, designs/messaging/reviews and the all-kind exceptions, with recording spies proving no storage/queue/mail effect; (c) I re-read the changed production consumers:
`products.service.ts` `cardsByIds` (`flatMap` + `isObjectProduct` + `hasRequiredGeometry`), `editorBatch`/`toEditorProduct` (`hasRequiredPlacement`), `detailBySlug` (`isObjectProduct` + `hasRequiredGeometry`), `designs.service.ts` `catalogFor` (query `kind:'OBJECT'` plus guard),
`admin-costs.controller.ts` retry (narrowing only, queries keep `product:{kind:'OBJECT'}`), `admin-placement.controller.ts` (type-only widening; SQL keeps `p.kind='OBJECT'`), `reviews.service.ts` `livePublicProduct` (`kind:'OBJECT'`). There is no cart/order model in this codebase. The only mixed read left is the public product reviews list,
which answers 200 `[]` for any unknown id (not an existence oracle). A forged legacy `PATCH {width:null}` on an OBJECT is stopped before the database by `assertFormProduct` on the prospective form; and even if it reached the DB, `products_kind_shape` rejects it.
Legacy worker/promotion lock order (product, asset, request) is unchanged and `promotion-locks`, `product-kind` and worker `asset-target` DB-checks were adapted truthfully (they assert the replacement constraints; only the "no non-OBJECT rows" assertion was dropped, which is no longer an invariant).

## 4. OpenAPI diff

Own structural comparison of `git show HEAD:packages/api-client/openapi.json` against the working copy: same `openapi/info/servers/tags`; **0 paths removed, 0 changed, 5 added** (`/admin/surface-products`, `/{id}`, `/{id}/reviewed`, `/vendor/surface-products`, `/{id}`;
8 operations); **0 schemas removed, 0 changed, 12 added** (`AdminSurfaceProductPageResponseDto`, `AdminSurfaceProductResponseDto`, `CreateSurfaceProductDto`, `ReviewSurfaceProductDto`, `SurfaceBlocker`, `SurfaceCategoryResponseDto`, `SurfaceProductPageResponseDto`,
`SurfaceProductResponseDto`, `SurfaceReadinessChecksDto`, `SurfaceReadinessDto`, `SurfaceTarget`, `UpdateSurfaceProductDto`); other component sections unchanged; path and schema ordering of existing entries preserved.
`schema.d.ts` is +455/-0. The 66 deleted lines in the textual `openapi.json` diff are closing-brace/comma noise at insertion points. Bearer security on every new operation; the required `X-Surface-Revision` header is documented on PATCH and DELETE. See F-07 for what the contract does not say.

## 5. Test meaningfulness and runner hygiene

Strong: the SQL negatives assert the exact SQLSTATE and constraint name inside savepoints and the persisted state afterwards; concurrency uses three separate Prisma pools; coherence uses a continuous reader against a writer;
the matrix uses real persisted rows and recording adapters; unit tests run the exact production `ValidationPipe`. Weaknesses are F-01, F-02, F-04, F-05 and the CI note in F-08.

Runner hygiene (`/private/tmp/catalog-cv2-03c/`): `env.cjs` rejects any DATABASE_URL that is not local 5432 `keyif_catalog`/`keyif_catalog_e2e` with at most `schema=public`, then forces `keyif_catalog_e2e`; Redis forced to local DB 6; S3 forced to local MinIO 9000 and bucket `keyif-catalog`;
env is an allow-list (no `NODE_OPTIONS`, no proxies); `run.cjs` requires `CV2_03C_REVIEWED=1`, restricts the package to `@keyif/api|worker`, whitelists extra flags by regex, verifies SHA-256 of all migration files against `_prisma_migrations` before and after, snapshots 3100/5273 listeners, writes logs `0600` in `0700` directories
with `wx` (no overwrite); `run-with-worker.cjs` refuses a non-idle queue or an existing consumer, spawns one owned process group and tears it down (SIGTERM then SIGKILL), records `workerGone`. Logs and `evidence.json` contain no credentials or URLs (grepped). Minor items are in F-08.

## Findings

### F-01 Medium (verification gap, gate for live): preflight abort paths and first-deploy preservation were never executed
- Where: `apps/api/prisma/migrations/20261027213000_surface_draft_admission/migration.sql:22-73`; `apps/api/test/product-kind.migration-check.ts` (first-deploy branch with before/after fingerprints removed); validation doc deviation 2.
- Scenario: the safety claim "aborts with counts/ids and changes nothing" and "preserves all rows" rests on reading the SQL. The evidence DB had 03c applied together with `20261027200000_catalog_mount_widening` in one `migrate deploy`, and its fingerprints were taken after that; `dryrun.cjs` ran the SQL once on clean data (rolled back). No test runs the migration against data that violates the preflight (OBJECT width 0, negative, NaN; missing gate) and asserts the abort message, rollback and untouched `_prisma_migrations`/data; none proves a before/after fingerprint of a pre-03c snapshot. Live data is unknown to the repo.
- Fix: before the live step, on a scratch database (not `keyif_catalog`) or a restored copy of the live backup: (1) apply migrations up to 03b3c2/mount_widening, (2) insert an OBJECT with width 0 (and one with NaN) and run `migrate deploy`, assert it fails with the preflight message, `_prisma_migrations` shows a failed row only and every table fingerprint is unchanged, `migrate resolve --rolled-back`, delete the rows, (3) rerun on clean data with before/after fingerprints of products, categories, vendor_profiles, product_images, product_variants, assets_3d, bundle_members, model_requests. Also run the four preflight counts as a read-only `SELECT` on live (or on the backup) before the deploy window, so a stop is known in advance. Record the evidence in the validation doc.

### F-02 Medium (test meaningfulness): the review-versus-edit race never exercises the "edit first, review loses" branch
- Where: `apps/api/test/surface-admission.db-check.ts:571-598`.
- Scenario: both calls are started back to back from one event loop; in the recorded runs the outcome was 12/12 review-first (`reviewEditOutcomes {'review-then-edit': 12}`, in my run and the implementer's). The assertions for the other branch (`SURFACE_REVISION_CONFLICT`, `moderated_version` NULL, 0 audit rows), which is exactly the "admin never acknowledges a revision paired with unseen content" guarantee, therefore only rely on the sequential stale-token test, not on a real interleave. The spec (section 8.5) asks for concurrent edits/review/delete with separate connections and old revision losing without writes.
- Fix: force each interleaving deterministically: hold `SELECT ... FOR UPDATE` on the product in a third connection, start both service calls, confirm both are blocked (`pg_stat_activity` wait_event `transactionid`/`tuple` or a short poll), then commit the holder after applying the desired first writer; alternatively add a one-shot test hook. Assert both orders occurred (counts > 0) and keep the existing invariants. Same technique covers delete-vs-edit and F-04.

### F-03 Low (operational, live apply runbook)
- Where: `migration.sql:19-20,70-71`; `infra/deploy.sh` + `infra/docker-compose.prod.yml` (`migrate` service, `api` depends on `migrate` completing).
- Scenario / items to put in the runbook before the owner's go:
  1. `LOCK TABLE products ... ACCESS EXCLUSIVE` queues all new product reads behind it for up to 10 s; a long transaction (worker promotion/asset job, import, report) makes it time out and abort. Apply in a quiet window and stop (or confirm idle) the worker first; a retry is safe because the whole script is atomic.
  2. A failed `prisma migrate deploy` leaves a failed row in `_prisma_migrations` (P3009) that blocks every later deploy until `prisma migrate resolve --rolled-back 20261027213000_surface_draft_admission` is run. The deploy to live will apply 03a...03c and mount_widening in order, each in its own transaction, so a 03c failure leaves 03a/03b state (closed gate), which is safe.
  3. Take the manual backup first (owner rule) and keep `keyif_catalog_e2e`-style evidence of the F-01 dry run.
  4. There is no runtime switch for the new routes. Operational rollback is "redeploy the previous image" (compatible: the schema stays, kind guards stay) or leave the routes up; document that choice. A config flag such as `SURFACE_AUTHORING_ENABLED` is optional.
- Fix: add these points to `CV2-03c-validation.md` or the deploy runbook; no code change required.

### F-04 Low: `SURFACE_BUSY` has no test and shares the 5 s budget with Prisma's default interactive-transaction timeout
- Where: `surface-products.service.ts:27` (`lock_timeout '5s'`), `:112-115` (`isLockTimeout`), `:206,236,272` (`$transaction` without options), `:386-389` (`busy`).
- Scenario: a held row lock longer than 5 s should produce 409 `SURFACE_BUSY`. In my experiment (Prisma 7 pg adapter, tx with `SET LOCAL lock_timeout='5s'` then `SELECT ... FOR UPDATE` against a row held by another connection) the lock timeout won after 5,061 ms with `PrismaClientKnownRequestError P2010 / 55P03`, so the mapping works today. The Prisma transaction timeout (default 5,000 ms) starts earlier than the lock timeout, so the margin is a race of a few milliseconds that can flip on a different driver version or load, producing `P2028` and a 500 instead of the documented 409. No test exercises the path (only `SURFACE_UPDATE_EMPTY` is covered, unit spec line 178).
- Fix: pass explicit options to the three transactions, for example `{ timeout: 15_000, maxWait: 5_000 }`, keep `lock_timeout` at 5 s (or lower it to 3 s), and add a db-check/e2e case that holds `FOR UPDATE` on the product from another connection and asserts 409 `SURFACE_BUSY` with no write and no audit row. Also map SQLSTATE `40P01` (deadlock) to the same retryable 409 for completeness.

### F-05 Low: a NUL character in a text field passes validation and becomes a 500
- Where: `apps/api/src/catalog/dto/surface-product.dto.ts` (`name`, `description`, `brand`, `sku`, `ReviewSurfaceProductDto.note`: `@IsString()` + length only); the same pattern exists in the legacy DTOs.
- Scenario: `{"name":"ab\u0000cd", ...}` passes class-validator; PostgreSQL rejects the parameter (verified: `22021 invalid byte sequence for encoding "UTF8": 0x00`), so the request answers 500 `INTERNAL_ERROR` instead of 400 `VALIDATION_FAILED`, and the error is logged server-side. No data is written and nothing leaks; it is an input-hygiene and log-noise issue (and a cheap way for an authenticated vendor to generate 5xx noise).
- Fix: add one shared validator (for example `@Matches(/^[^\u0000]*$/)` or a `NoControlChars` decorator rejecting U+0000 and other C0 controls except tab/newline for description) to the text fields of the surface DTOs and add the case to the rejection table at `surface-authoring.e2e.ts:54`.

### F-06 Low: unbounded draft creation per vendor
- Where: `vendorCreate` (`surface-products.service.ts:150`), no quota or per-vendor cap; same as the legacy create (quota is enforced only at activation, which surfaces do not have).
- Scenario: an approved vendor can create arbitrarily many SURFACE drafts (each also adds a deferred-constraint evaluation and an admin queue row). Not a new class of risk (global rate limiting applies as for legacy), but the admin queue is oldest-change-first, so a flood hides real drafts.
- Fix: optional; add a per-vendor draft cap (for example 200 live SURFACE drafts, 409 `SURFACE_DRAFT_LIMIT`) or document that rate limiting is the control. Decide with the 03d/05 import plan in mind (the import is admin-side and must not be capped).

### F-07 Info: OpenAPI describes success responses only
- Where: `packages/api-client/openapi.json` new operations; controllers declare only `ApiOkResponse/ApiCreatedResponse/ApiNoContentResponse`.
- Scenario: the stable error codes that clients must handle (`SURFACE_REVISION_REQUIRED` 400, `SURFACE_REVISION_CONFLICT` / `SURFACE_ALREADY_REVIEWED` / `SURFACE_BUSY` / `SKU_TAKEN` 409, `SURFACE_CATEGORY_INVALID` / `SURFACE_UPDATE_EMPTY` / `VALIDATION_FAILED` 400, 403 role/status codes, 404) are not in the contract; the future web client must hard-code them. The existing legacy operations have the same convention, so this is consistent but worth a follow-up.
- Fix: optional `@ApiConflictResponse`/`@ApiBadRequestResponse` with the code list in descriptions; regenerate the client (additive).

### F-08 Info: runner and process hygiene notes
- `/private/tmp/catalog-cv2-03c` itself is mode `0755` (run directories are `0700`); helper scripts embed the local default credential `keyif:keyif` (`q.cjs`, `dryrun.cjs`, `deploy-e2e.cjs`); `q.cjs` accepts `keyif_catalog` as well as the e2e DB (read-only transaction). Low risk on a single-user laptop; tighten the directory to `0700` and take the URL from the guarded `env.cjs` if these scripts are kept.
- `queueclean.cjs` deletes BullMQ jobs by a hard-coded time window; `queuejobs.cjs`/`queuecheck.cjs` are read-only. Acceptable, but a stranded worker-less job (as I produced) needs this kind of manual cleanup; the worker-less `run.cjs` could warn when the target files include asset-pipeline suites.
- `db-check` writes its evidence to `process.env.CV2_03C_RUN_DIR ?? '/tmp'`; direct invocation without the runner falls back to `/tmp` (the env gate still blocks execution without `CV2_03C_REVIEWED=1` and the URL guard still limits it to the e2e DB). `pnpm test:surface-admission:reviewed` is therefore safe but not the intended entry point.
- CI (`.github/workflows/ci.yml` job `api-e2e`) runs `test:e2e` (so the 112 surface e2e tests run on a fresh migrated + seeded DB, where the canonical `yuzey-malzemeleri` tree comes from migration `20261022101000_catalog_v2_tree`) and the "generated client is up to date" check, but **not** the release-blocking `*.db-check.ts` suites. They stay a manual gate; say so in the validation doc or add a CI step on the service Postgres.

### F-09 Info: points to record, no change required
- Deviation 5 (`price > 0` in readiness): defensible and visible (a 0 draft price is admitted but reported incomplete); confirm with the owner/architect, since the spec admits 0 to 10,000,000.
- Deviations 1, 2, 3, 4, 6 (`SURFACE_BUSY`, `SURFACE_UPDATE_EMPTY`), 7 (200 + admin detail), 8, 9, 10 (root itself ineligible; every ancestor must be ACTIVE; also hidden children count as "not a leaf"), 11 (stale revision reported before already-reviewed): reviewed, consistent with the spec's intent and with the tests; no objection. Deviation 2 is the origin of F-01.
- `surface_profile_content_touch` updates the parent product from an AFTER trigger. API writers always lock the product first, so there is no inversion; a direct SQL writer that updates a profile without first locking the product takes the locks profile then product and could deadlock against an API edit. PostgreSQL would abort one side; no corruption. Keep "profiles are written only through the service" in the 03d spec.
- The dev API on 3100 was rebuilt by the implementer's `pnpm build` and runs the new code against `keyif_catalog`, which lacks the migration (the validation doc says so). Legacy routes are unaffected; the surface routes would 500 there until the migration is applied by the owner/orchestrator.

## Disposition per focus area

| Focus | Result |
| --- | --- |
| 1 Migration safety | Sound by analysis and post-state tests; verification gap F-01; runbook F-03 |
| 2 Authorisation | No finding. IDOR, CAS, ANALYST read-only, mass assignment, error leaks verified. Hardening F-04, F-05, F-06 |
| 3 Legacy object guards | No finding; SURFACE cannot reach editor, bundles, model requests, assets, inquiries or reviews (no carts exist); OBJECT keeps DB-level guards |
| 4 OpenAPI | Additive only (5 paths, 12 schemas, 0 changed); F-07 info |
| 5 Test meaningfulness / runner | Strong overall; F-02 and F-04 weaken the concurrency matrix; runner hygiene good with F-08 notes |

## Required before live (summary)

1. F-01 dry run on a pre-03c snapshot with preflight-violation and preservation evidence, plus read-only preflight counts on live.
2. F-02 deterministic race tests (and F-04 `SURFACE_BUSY` test with explicit transaction options).
3. F-03 runbook items in the validation doc / deploy notes.
4. Optional: F-05, F-06, F-07, F-08.
