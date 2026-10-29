# CV2-03c independent code review

Reviewer: independent code reviewer (did not write the code). Date: 2026-10-27. Worktree `keyif-catalog-v2`, branch
`feature/catalog-v2`, base HEAD `5795212`, changes uncommitted. Reviewed against
[CV2-03c-surface-admission.md](CV2-03c-surface-admission.md) and [CV2-03c-validation.md](CV2-03c-validation.md)
(deviations 1-11). Review only: no file edited except this doc, no database or server touched, nothing committed.

## Verdict: ACCEPT WITH FIXES

The implementation is clean, follows the spec closely and matches the surrounding code style. I found no blocker that
corrupts data or opens a public/OBJECT path. One real defect (CR-01: the new `SURFACE_BUSY` path cannot work as
written) and one evidence gap (CR-02) should be closed before commit/apply. The rest are suggestions and nits.

## What I ran

| Command | Result |
| --- | --- |
| `pnpm typecheck` (all packages) | PASS, exit 0 |
| `pnpm lint` (`eslint . --max-warnings 0`) | PASS, exit 0 |
| `apps/api` `pnpm test` (unit) | PASS: 33 files, 497 tests |
| OpenAPI structural diff (HEAD `openapi.json` vs working tree, my own node script) | 0 paths and 0 schemas changed or removed; 5 paths and 12 schemas added; `schema.d.ts` is +455/-0 (the `-` lines in the `openapi.json` text diff are alignment artefacts of the alphabetical insertion) |

DB-gated suites (`surface-admission.db-check`, e2e) were not run: they need a database, which this review must not touch.
I read them and the migration instead.

## Findings

Severity: 🔴 blocker, 🟡 should fix, 💭 nit.

### CR-01 🟡 `SURFACE_BUSY` is unreachable: `lock_timeout` equals Prisma's default transaction timeout

- File: `apps/api/src/catalog/surface-products.service.ts:27` (`LOCK_TIMEOUT = SET LOCAL lock_timeout = '5s'`), used at
  `:207`, `:238`, `:273`; handler at `:386-389`, `isLockTimeout` at `:112-115`.
- Scenario: `PrismaService` sets no `transactionOptions` (`apps/api/src/prisma/prisma.service.ts`), so every interactive
  transaction has Prisma's default 5000 ms `timeout`, counted from transaction start. The lock wait is bounded at 5 s
  counted from the blocking statement, which starts later. When another writer holds the product row (long admin review,
  a slow concurrent edit), Prisma's transaction timer fires first and the call fails with a Prisma transaction-expired
  error (P2028). `isLockTimeout` only matches `55P03` or "lock timeout" text, so `busy` rethrows and the client sees a 500,
  not the documented 409 `SURFACE_BUSY`. The path is also untested: no unit, e2e or db-check test asserts `SURFACE_BUSY`
  (`grep` finds the code only in the service); the db-check even asserts that no `55P03` occurs.
- Fix: make the database bound strictly shorter than the transaction timeout, for example `lock_timeout = '3s'`, or pass
  `{ timeout: 15_000 }` to the three `$transaction` calls so 5 s remains the binding limit. Add one test that holds the
  row lock from a second connection (the db-check already has three pools) and expects 409 `SURFACE_BUSY` within the bound.
  Also make `isLockTimeout` robust (check `error.cause?.code`/driver error code, not only message text).

### CR-02 🟡 No first-migration row-preservation evidence (spec section 8, item 3)

- Files: `docs/tasks/catalog/CV2-03c-validation.md` deviations 1 and 2; `apps/api/test/product-kind.migration-check.ts:130-141`.
- Scenario: spec 8.3 requires that the first migration run preserves existing row fingerprints and applied history.
  The e2e database already had the migration applied (together with the pending `catalog_mount_widening`) before any
  fingerprint was taken, and the only pre-apply evidence is a rolled-back dry run. So "03c preserves existing rows" is
  proven only by reading the SQL (it contains no UPDATE), not by a before/after measurement. The first live-like
  application is the next one: `keyif_catalog` (3100), or live.
- Fix: do not treat this as closed. When the migration is applied to `keyif_catalog` (open question 1 in the validation
  doc), capture the same fingerprint set the db-check uses (`preserved` tables) before and after, and record the result in
  the validation doc. The same applies to the live deploy together with the manual backup.

### CR-03 🟡 The reviewed runner lives outside the repository

- Files: `apps/api/vitest.surface-admission.config.ts:3-5`, `apps/api/test/surface-admission.db-check.ts:4-5`,
  `apps/api/package.json` (`test:surface-admission:reviewed`).
- Scenario: the db-check and config say "Run only through `/private/tmp/catalog-cv2-03c/run.cjs`" and the db-check
  refuses to start without `CV2_03C_REVIEWED=1`. `run.cjs` (forced host/DB, minimal env, checksum verification, worker
  teardown) is not in the commit, so after a reboot or on another machine the release-blocking matrix cannot be
  reproduced as reviewed. The other reviewed suites (`promotion-locks`) do not depend on a temp-directory runner. The
  `beforeAll` URL guard (localhost:5432, `keyif_catalog_e2e`, `schema=public`) is good and keeps the suite safe on its own.
- Fix: commit the runner (for example `apps/api/test/runners/surface-admission.run.cjs`, reviewed once) or fold its
  guarantees into the db-check and document the exact invocation in the validation doc. Related fragility: the db-check
  `beforeAll` fails if any non-OBJECT product exists (`expect(...kind <> 'OBJECT').n).toBe(0)`), so one leaked draft
  from an aborted e2e run makes every later db-check fail. Prefer asserting that rows with its own stamp are absent.

### CR-04 🟡 A targets-only edit does not change `updatedAt` (and list order)

- File: `apps/api/src/catalog/surface-products.service.ts:225-226` (`product.update` only runs when scalar `data` is
  non-empty; `updateTargets` writes the profile table only); `:137` and `:257` order lists by `p.updated_at` / `p.content_updated_at`.
- Scenario: a vendor changes only `targets`. `content_version` and `content_updated_at` move (profile trigger), but
  `products.updated_at` (Prisma `@updatedAt`, client-managed, no DB trigger) does not. The response shows a new `revision`
  with an old `updatedAt`, and the vendor list ("`updated_at DESC`") does not move that draft to the top. `adminReview`
  uses raw SQL and also leaves `updated_at` unchanged; that one is defensible (review is not an edit) but should be a
  conscious choice.
- Fix: when targets change, also `tx.product.update({ data: { updatedAt: new Date() } })` (does not affect the content
  comparison list), or order the vendor list by `content_updated_at`. Add a test next to "edits metadata, bumps the revision per real change".

### CR-05 🟡 Surface acknowledgements leak into the object review-duration metric

- File: `apps/api/src/admin/admin-insights.controller.ts:162-163` (`durations()`: median of `moderated_at - content_updated_at`
  over every product with `moderated_at >= since`, no `kind` filter), fed by the new `UPDATE products SET moderated_at =
  now()` at `surface-products.service.ts:283-285`.
- Scenario: each surface metadata acknowledgement now counts as a "product review" in the admin overview median hours,
  skewing a metric whose meaning is "time to review a live object listing". (The oldest-pending query at `:77` is safe: it
  requires `status = 'ACTIVE'`, and surfaces cannot be ACTIVE.) The spec's all-kind exception list names only the
  vendor-insights timeline, not this duration.
- Fix: add `AND kind = 'OBJECT'` to that subquery, or record it as a deliberate all-kind metric in the spec. Add a line to
  the matrix test for "safe all-commercial exceptions".

### CR-06 💭 `hasRequiredPlacement` is untested; `detailBySlug` still returns a nullable `fixtureType`

- Files: `apps/api/src/catalog/object-product.ts:20-25`; `apps/api/src/catalog/products.service.ts:402` (guard) and `:437`
  (`fixtureType: p.fixtureType`).
- Analysis of the nullable fallout (focus item 2): I found no OBJECT regression. `hasRequiredPlacement` is
  `hasRequiredGeometry` plus `typeof fixtureType === 'string'`; for OBJECT rows `products_kind_shape` guarantees both, so
  the editor paths (`toEditorProduct`, `editorBatch`, bundle members, which are loaded with a full `include`, so
  `fixtureType` is present) filter exactly as before. `cardsByIds` `flatMap` is equivalent to the old `filter`+`map`.
  `admin-costs` retry: `product`/`geometry` split is equivalent to the old condition (`generated` requires geometry,
  otherwise dimensions) and audit labels and job fields read the same values. `admin-placement` only widens a type
  parameter; the query is still `kind: 'OBJECT'` (`live`).
- Remaining nits: (a) `hasRequiredPlacement` is not in `object-boundaries.spec.ts` next to the other two guards; add the
  null/number/non-string-fixture cases. (b) `detailBySlug` guards with `hasRequiredGeometry`, so its inferred public return
  type now has `fixtureType: string | null`; use `hasRequiredPlacement` there for type honesty (the 404 behaviour is
  unchanged for OBJECT). (c) In `admin-costs.controller.ts:156-160` the `generated && geometry ? ... : process-asset`
  ternary falls through to a `process-asset` job for the unreachable case `generated && !geometry`; an early narrowing or
  a comment that it is unreachable would help the next reader.

### CR-07 💭 Dead export, misleading comment, duplicate import

- `apps/api/src/catalog/dto/surface-product.dto.ts:232-234`: `isPositiveRevision` is documented as "used by the DTO tests
  and the header parser alike" but has no caller (grep over `src` and `test`); the parser re-implements the check with a
  regex. Delete it or use it.
- `apps/api/src/catalog/surface-products.spec.ts:1-3`: `ValidationPipe` and `Logger` are imported from `@nestjs/common` in
  two statements.
- `surface-products.service.ts:392`: `(canonicalSurfaceTargets(row.targets) ?? row.targets) as SurfaceTarget[]` hides an
  invalid database value behind a cast. The DB check makes this impossible, so prefer a plain canonical call that throws.

### CR-08 💭 Test quality

- `surface-products.spec.ts:269`: after a successful review the test asserts `reviewPending` is `true`, which only
  documents that the scripted snapshot is unreviewed (a mock artefact) and reads like a bug. Script the post-review row
  (`moderated_version: 4`) and assert `reviewPending: false`.
- `surface-products.spec.ts:143,207,258` hard-code the literal `"exec:SET LOCAL lock_timeout = '5s'"`; export the constant
  so CR-01's fix does not require three string edits.
- Not covered anywhere: `SURFACE_BUSY` (CR-01), the `skuRace` branch (unique violation on create/update under a race),
  update of `sku` to its own case-variant. The DTO rejection table is partly duplicated between the unit suite and the 48
  e2e rejections (`surface-authoring.e2e.ts:54-109`); acceptable (unit pins the pipe, e2e the HTTP error shape), but keep one
  authoritative list.
- Positive: the recording-client test of lock order (`lock:products` -> category read -> `write:product` -> `lock:profile`
  -> `write:profile` -> `read`) pins the property the spec cares most about; the matrix drives real controllers and rows.

### CR-09 💭 Ownership check order on an empty PATCH

- File: `surface-products.service.ts:200-204`. The `SURFACE_UPDATE_EMPTY` and target checks run before `ownedSurface`. A
  foreign vendor sending an empty body to someone else's id gets a 400 and no tenant-access audit row, whereas spec 4
  says "unscoped lookup, then `assertOwned`, then SURFACE identity; foreign attempts keep existing audit". No information
  leaks (the 400 does not depend on the id), but the audit record is skipped. Move the body-only checks after `ownedSurface`,
  or accept and note it.

### CR-10 💭 Small contract and wording points

- `SurfaceReadinessChecksDto` (`dto/surface-product.response.ts:247-251`) has no description for `price`; because of
  deviation 5 it should say "true when price is greater than 0".
- `POST admin/surface-products/:id/reviewed` returns 200 (`@HttpCode(200)`), while the legacy `admin/products/:id/reviewed`
  returns the default 201. Fine as a new contract (deviation 7); keep it in mind for the generated client users.
- `ReviewSurfaceProductDto.note` is trimmed to `''` if blank and passed to the audit as `''`; pass `dto.note || undefined`.
- `surface-revision.ts:5` re-imports a constant from the DTO file; a shared constant module would avoid the DTO <-> parser coupling.

## Deviations 1-11

| # | Deviation | Verdict | Notes |
| --- | --- | --- | --- |
| 1 | 03a migration-check lost its first-deploy branch; guard checks assert the replacement constraints | Acceptable | Spec section 7 says first-deploy checks belong to a pre-admission snapshot and old DDL must never be re-run on the current DB. Removing `execFileSync migrate deploy` is therefore correct; verification of 03a checksum, "nothing pending", the three replacement constraints and the SURFACE-clone `products_kind_shape` rejection is kept. The `IN (...)` query returning exactly three rows also proves `products_kind_admission` is gone. Cost: the first-deploy mechanism is now gone from the repo for good, which is what makes CR-02 matter. Dropping "no non-OBJECT rows" from promotion-locks and asset-target is right. |
| 2 | Pending `catalog_mount_widening` applied together; fingerprints taken afterwards | Acceptable as a fact, not as evidence | Committed, reviewed migration. But it means no pre-03c baseline: see CR-02. |
| 3 | `hasRequiredPlacement` and the other nullable-type edits | Acceptable | See CR-06; no OBJECT regression found; no `!`, `Number(null)` or fake defaults. |
| 4 | `product-identity.ts` extracted from `VendorProductsController` | Acceptable | Moved code is byte-for-byte equivalent (slug map, 50-try loop, 3-attempt retry, case-insensitive SKU check); the controller keeps thin delegating wrappers, so call sites and legacy behaviour are untouched. `withFreshSlug` correctly requires `create` to be a whole transaction (new code does that). |
| 5 | Readiness `price > 0` | Acceptable | Create admits 0..10,000,000 (spec), so a `price` check that can fail needs a rule; `> 0` is the only meaningful one, and it is explicit, tested (zero/NaN/Infinity) and visible in `checks`. Document it in the DTO (CR-10) and in the 03d contract. |
| 6 | Extra codes `SURFACE_BUSY`, `SURFACE_UPDATE_EMPTY` | `SURFACE_UPDATE_EMPTY` fine; `SURFACE_BUSY` needs CR-01 | The spec asks for bounded locks and an editable-property minimum without naming codes, so additions are fine, but the busy mapping does not currently work. |
| 7 | Review returns 200 with the admin projection | Acceptable | Reasonable and documented (CR-10 note on 201 vs 200). |
| 8 | Matrix scope; review list for a surface id returns 200 empty | Acceptable | `GET products/:id/reviews` was never kind-aware and returns no surface data. Writes 404. |
| 9 | Padded revision header tested only in the parser unit test | Acceptable | Node/HTTP trims header whitespace before the handler; the parser test pins the contract. |
| 10 | Root itself ineligible; every ancestor ACTIVE; one recursive SQL, no category locks | Acceptable and good | The SQL (`categoryEligibleSql`) handles cycle, hidden ancestor, non-descendant, non-leaf and missing root in one statement and avoids the category-rename lock inversion. A hidden child still makes a node non-leaf (consistent with the legacy leaf rule). |
| 11 | Stale `expectedRevision` reported before `SURFACE_ALREADY_REVIEWED` | Acceptable | Both are 409 and both write nothing. Stale-first tells the admin to reload content they have not seen; a retry of a lost response for the same revision still gets `ALREADY_REVIEWED`; two admins racing on the same revision get exactly one winner (row lock plus recheck). The order is covered by a unit test. |

## Positives

- Locking discipline matches the spec: product row first (`FOR UPDATE`), identity/tenant/deleted/revision rechecked under
  it, profile second, category validated by a snapshot SELECT with no category locks, no storage or network under locks.
- Coherent reads: one SQL projection per row and REPEATABLE READ for pages, so revision and content cannot straddle an edit.
- DTO design: reading the raw JSON value (`@Transform(raw)`) to defeat implicit conversion of `null`/`false`/`''` to `0`
  and strings to arrays is the right fix, and the "two-decimal money" validator is exact (`Math.round(v*100)/100 === v`).
  `whenPresent` makes `null` an error instead of "omitted", as specified. Update is not a `PartialType`, so geometry,
  kind, status and stock stay unknown properties under `forbidNonWhitelisted`.
- Everything is parameterised (`Prisma.sql`); the only `Prisma.raw` is the constant column reference.
- Migration: preflight run twice (before and under locks) with a clear STOP, replacement constraints created before the
  old gate is dropped, deferred profile/kind triggers, immediate profile delete guard, and the replaced
  `products_content_touch` body is identical to migration `20261003180000` plus the SURFACE-only SKU clause.
- OpenAPI/client change is strictly additive (verified).

## Suggested order of work

1. CR-01 (fix the bound, add the test) and CR-04 (updatedAt), CR-05 (one-line filter), then re-run the unit tests,
   typecheck and lint.
2. CR-03 (commit or document the runner) before relying on the matrix as release evidence.
3. CR-02 at the time the migration is applied to `keyif_catalog`/live: capture before/after fingerprints.
4. Nits CR-06 to CR-10 at the implementer's discretion; none changes behaviour.
