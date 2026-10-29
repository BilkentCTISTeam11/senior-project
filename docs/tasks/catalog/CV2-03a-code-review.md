# Independent CV2-03a code review

Date: 2026-10-23. Reviewer: successor Codex Code Reviewer.

## Verdict

**CHANGES REQUIRED before executing the DB-writing harness:** make the constraint-verification phase safely repeatable after the additive migration has already succeeded, avoid inherited SKU collisions in clone fixtures, and suppress credential-bearing malformed-URL errors. The production schema/migration implementation itself matches the reduced architect-approved scope; no application/API blocker was identified by source inspection. Real PostgreSQL checks, Prisma generation/typecheck/unit checks and OpenAPI/client parity remain unexecuted and are still required evidence before final implementation approval/local commit.

Reviewed live worktree `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `fbc41e73437f90d0cf986124fb34c117986141f3`. Read AGENTS.md, the exact reduced CV2-03a specification and final architect closure, schema diff, new migration, migration harness/config, validation document and relevant existing schema/triggers/configuration. No source edit, database connection/mutation, test execution, client generation, server command or commit was performed. Only this requested report was written. No broad tests were run.

## Findings

### P2 — Successful migration followed by any later test/setup failure makes the verifier unusable for safe retry

**Location:** `apps/api/test/product-kind.migration-check.ts:76–88`, `:95–111`.

The beforeAll hook accepts only `pending === ['20261023080000_product_kind_foundation']`, then persistently deploys the migration. All actual admission/immutability/default/fixture cases run afterwards. If any subsequent assertion, fixture, Prisma setup or test timeout fails, the migration remains applied as deliberately specified, but every later invocation fails at `expect(pending).toEqual([migration])` before it can rerun those invariant cases. A normal second invocation after a completely successful run also cannot verify the constraints. The documentation admits this limitation; labelling it intentional does not solve recovery or continued verification.

**Concrete sequence:** the migration deploy succeeds and `_prisma_migrations` records it; a later fixture assertion exposes an error; the script is corrected; retry now has `pending=[]` and stops before exercising the corrected test. Resetting the schema, deleting the migration-history row, changing its checksum, or reapplying migration SQL would violate the approved recovery/isolation rules. None is necessary if the harness separates first-deployment evidence from safe invariant reruns.

**Minimal necessary correction:**

1. **First-deployment mode:** accept exactly the new pending migration, retain the collision checks and read-only baseline capture, deploy once, validate the finished history/checksum and exact schema objects, then assert before/after fingerprints immediately. Emit/preserve an explicit successful first-deployment preservation result before later fixture tests can fail; hashes/equality summaries are sufficient, with no raw row payloads. Keep genuine before-migration evidence separate from any later baseline.
2. **Already-applied mode:** require no pending migrations, exactly one finished/not-rolled-back history record for this migration with the committed SQL checksum, and the expected enum/column/default/NOT NULL/admission constraint/immutable trigger/function state. Do **not** run migrate deploy or migration SQL again. Capture a fresh session baseline only to prove fixture cleanup/data preservation during this rerun, and run all default/admission/immutability/no-op cases against the existing schema.
3. Clearly label the latter result **post-deployment constraint verification**, never original migration preservation. Abort for unfinished/failed migration state, checksum mismatch, unexpected schema collision/drift, or unrelated pending migrations. Do not silently “repair” any of those states.

The orchestrator independently identified the same issue and proposed the two-mode correction while this review was in progress. That proposal is the appropriate scope-limited fix; no reset/new database or broad framework is needed. After implementation, the eventual DB evidence should include a real first deploy and a safe second invariant-verification invocation, with distinct truthful labels.

### P2 — Clone fixtures retain an existing product's unique live SKU

**Location:** `apps/api/test/product-kind.migration-check.ts:53–56`, `:89–91`, `:194`.

The clone replaces id/slug/kind/status but copies `sku`, vendor and deleted_at from the arbitrary representative row. Migration `20260930235950_sku_unique_and_import_claim/migration.sql:3` has a partial unique index on `(vendor_id, lower(sku))` for nonnull SKU and nondeleted products. If the chosen sample is an ordinary nondeleted product with a SKU, creating its OBJECT clone in the transaction-rollback case fails immediately with `23505/products_vendor_id_sku_live_key`, before the intended SURFACE failure. The verifier therefore depends on an accidental null/soft-deleted SKU in its representative row and cannot safely verify a general existing catalogue.

**Necessary fix:** Override SKU to null or a unique per-fixture value in the cloned row. Keep the existing exact UUID/slug and rollback handling. The API-security reviewer first reported this concern; I then directly confirmed both the clone expression and the existing partial unique-index migration. This does not require changing production SKU policy or choosing a different sample to hide the problem.

### P2 — A malformed DATABASE_URL can be exposed through the uncaught URL parser error

**Location:** `apps/api/test/product-kind.migration-check.ts:64`.

`new URL(process.env.DATABASE_URL ?? '')` is outside a sanitising catch. Node's invalid-URL TypeError carries the original input, which can contain user/password credentials and be rendered by the test runner when setup fails. This contradicts the harness's explicit private-environment/credential-redaction requirement even though the later Prisma child-process error output is correctly suppressed.

**Necessary fix:** Catch URL parsing failure and throw a fixed, noncredential message without the original error/cause/input. Continue to validate the parsed hostname, force the exact e2e database and check actual database identity before writes. The API-security reviewer originated this finding; source inspection here confirms the unsanitised parser call and the contrast with the later sanitised deploy error handling. No real environment credential was read or printed in this review.

## Production SQL/schema assessment

- `schema.prisma:496–501`, `:529`: named `ProductKind { OBJECT SURFACE }`, required kind with OBJECT default. Existing width/depth/height and relations stay unchanged. No unrelated schema/index/dependency additions.
- `migration.sql:3–8`: enum creation plus additive defaulted NOT NULL column and a named, validated CHECK admitting only OBJECT. There is no row UPDATE/reseed/delete/conversion. Both DRAFT and ACTIVE SURFACE rows are rejected, and NULL cannot evade CHECK semantics because the column is nonnullable. The default applies to existing rows and ordinary inserts without a provided kind.
- `migration.sql:10–22`: BEFORE UPDATE OF kind trigger compares using `IS DISTINCT FROM`, raises SQLSTATE `23514` with product-specific constraint diagnostics for a true change, and returns NEW unchanged for a no-op. It does not set timestamps/content/moderation fields. The existing `products_content_touch` trigger at `20261003180000.../migration.sql:29–47` compares content fields excluding kind, so a direct SQL OBJECT→OBJECT update does not become a content edit merely because this new trigger runs. Rejected updates are statement-atomic; the trigger's explicit diagnostics are testable.
- The immutable trigger remains useful after a later reviewed admission relaxation. No redundant bundle or surface-state invariants are introduced while all persisted SURFACE rows are impossible. Future gate relaxation remains explicitly tied to the downstream guards/contracts in the spec.
- The migration uses ordinary schema DDL and does not catch/ignore collisions. The verifier checks type/column/function absence before first deploy. Failed deploy output is suppressed to avoid exposing a connection URL, and the script stops without reset or automatic retry. Actual PostgreSQL execution/failure-state behaviour is not claimed as tested by this review.

## Harness correctness and safety audit

- **Target guards:** `:60–75` requires explicit orchestration-review opt-in, accepts only loopback URL hostnames, forces the exact `keyif_catalog_e2e` database, strips URL query options and verifies `current_database()` plus `current_schema()` before persistent writes. `prisma.config.ts` reads DATABASE_URL; passing the verified URL into the child process preserves this exact target. No Redis, HTTP server, storage or ordinary API E2E setup is involved.
- **Preservation checks:** the closed table-name list fingerprints all product fields except newly added kind, plus categories/vendor profiles/images/variants/assets/bundle rows. Existing dimensions/status/content and moderated versions/timestamps/relationship ids are consequently covered without a seed/reset. The separate kind/default/constraint/trigger metadata assertions supplement this. The query uses stable id ordering and every listed table has an id column. A representative existing product is required rather than creating baseline data silently.
- **Real default paths:** one direct SQL insert omits kind (`:140–150`) and one ordinary Prisma create omits kind while creating a nested variant (`:153–170`). The direct case proves the database default; the ORM case verifies a real existing-style caller/related write. The Prisma result need not expose newly generated kind because the test reads it back via SQL. Ordinary required numeric dimensions remain real values.
- **Expected failures recover properly:** `rejected()` (`:37–50`) makes a savepoint, captures the SQL failure, always rolls back/releases the savepoint before assertions or subsequent queries, and then asserts SQLSTATE and constraint diagnostics. It cannot silently count an unexpected successful statement as rejection. SURFACE/NULL/invalid-enum cases check `23514/products_kind_admission`, `23502` and `22P02` respectively.
- **Fixture rollback:** every direct fixture/UPDATE case has BEGIN/ROLLBACK in finally; the Prisma case intentionally throws inside an interactive transaction and verifies rollback of both product and nested variant using exact UUIDs. Subject to the SKU fixture correction above, the later-statement admission-failure case creates an OBJECT and a variant, fails a separate SURFACE insert and rolls the whole transaction back before checking both earlier writes. There are no broad DELETE predicates, storage writes, trigger disabling, accepted surface fixtures or destructive schema cleanup. The existing-row change/no-op cases compare the complete row before/after inside the transaction, not a query in an aborted transaction.
- **No-op preservation:** the same-kind test performs direct SQL and checks both rowCount=1 and full row equality, covering updated_at/content version/moderation/other fields. This is stronger than checking only that the update did not throw.
- **Discovery isolation:** default API unit config includes `src/**/*.spec.ts` and `prisma/**/*.test.ts`; normal API E2E includes `test/**/*.e2e.ts` with global setup. The new `.migration-check.ts` is outside both and runs only with its explicit dedicated config. Its lack of ordinary E2E global setup avoids incidental admin/server/DB reset work. No source-level issue requiring broad UI/mobile/browser tests was found.

## Scope/API and documentation

The tracked production diff is schema-only plus the new migration. No route/DTO/write/query/serializer/public model/OpenAPI/API-client source is changed in this part. Existing manual documented product DTOs therefore have no new kind field in source. Prisma's default raw own/admin row addition is explicitly permitted by the final reduced spec; byte-identical raw JSON is not promised. Actual generated OpenAPI/API-client parity still needs its planned check after generation/build.

`CV2-03a-validation.md` accurately labels DB verification/client generation and later checks as not run at this point and records that the migration must stay applied to e2e. Update its first-run-only paragraphs when the harness is corrected, and record the two kinds of evidence separately. The acknowledged generated-client/unmigrated-dev-schema issue is an operational constraint for orchestration, not permission to migrate/restart the dev stack. No runtime health or live compatibility was manually checked here.

## Verification performed by this reviewer

- Source/spec/config/triggers reviewed as described above.
- `git diff --check HEAD`: clean, exit 0. This validates the tracked diff's whitespace only; the SQL/harness/config are untracked and were read directly.
- No DB tests, migrations, generation, lint/typecheck/unit suites, API/server checks, storage writes or broad tests were executed. The preflight lint log is empty/quiet; this review does not convert that into independent exit-status evidence.

Re-review the small harness corrections before approving the DB-writing command. After genuine first-deploy and repeat invariant results plus the scoped generated/build/parity checks, review that evidence and proceed through the authorised local-commit workflow. No push/PR/deploy/dev/live migration is approved by this report.
