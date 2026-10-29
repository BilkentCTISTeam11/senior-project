# CV2-03a independent API / database safety review

Date: 2026-10-23. Reviewer: successor Codex Application Security Engineer.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, base `fbc41e7`.

**Verdict: production schema/migration direction approved; CHANGES REQUIRED in the verification harness before executing/committing its final evidence.** No high/critical production security issue was found in the narrow migration. The findings below concern reliable, repeatable verification and secret-safe failure handling. Runtime PostgreSQL behavior has not been exercised by this reviewer.

## Scope and limits

Read AGENTS.md, the final reduced CV2-03a spec/architect closure, the schema diff, migration SQL, dedicated Vitest configuration, migration-check source and relevant existing serializers, SKU constraint and content-version trigger. The application review was read-only. No database query, test, migration, server, storage operation, environment modification or source/spec edit was performed. This report is the only write.

## Findings requiring correction

### R1 — P2: the committed verifier cannot rerun its behavioral checks after its first persistent deployment

Evidence: `apps/api/test/product-kind.migration-check.ts:76–108`, especially the unconditional `pending == [migration]` assertion at line 83; validation document explicitly describes this as one-time.

The first execution permanently applies the migration. Every subsequent execution fails before defaults/admission/immutability/rollback tests, even when the migration checksum is unchanged and the database is healthy. A test assertion failure after deployment similarly prevents running the corrected test against the same isolated database. This is not a production exploit, but it makes the repository's only focused database regression harness unusable after its first run and creates avoidable pressure for resets/checksum edits that the spec correctly prohibits.

Minimal fix: separate first-deployment preservation evidence from repeatable post-deployment constraint/fixture checks. Accept either exactly this pending migration or an already-applied, successfully completed, checksum-matching migration with no unrelated pending/failed migrations. Capture and report before/after-deploy preservation only on the genuine first deployment; label a rerun as post-deployment verification, never as new pre-migration evidence. Keep rollback fixtures, strict target checks and the no-reset policy in both modes. Alternatively keep the one-off deployment probe outside the ordinary committed regression test and provide a repeatable committed post-deploy check. Do not weaken the production admission gate to construct fixtures.

### R2 — P2: malformed connection configuration can escape the intended secret-safe failure boundary

Evidence: `product-kind.migration-check.ts:63–64` directly calls `new URL(process.env.DATABASE_URL ?? '')` outside a sanitized catch. Captured Prisma command failure is correctly suppressed at lines 95–104, but the earlier parse failure is not.

Node's invalid-URL TypeError can carry the original input. A test reporter may print serialized error properties, exposing a credential-bearing malformed DATABASE_URL. The explicit requirement is not to print credentials even on failure.

Minimal fix: parse the URL inside a small catch and throw a fresh generic configuration error without the raw value or an attached cause; similarly ensure any added validation messages do not interpolate the DSN. Restricting the accepted protocol to postgres/postgresql is a useful adjacent validation, but the essential fix is sanitizing the parse exception. Continue withholding captured Prisma output. No test here requires the real credential value to appear in logs.

### R3 — P2: cloned fixture can violate the pre-existing live-SKU unique index before the intended admission failure

Evidence: `product-kind.migration-check.ts:53–56` clones the complete sample row, changing only id/slug/kind/status. The rollback-chain test first inserts an OBJECT clone. Existing migration `20260930235950_sku_unique_and_import_claim/migration.sql:3` enforces unique `(vendor_id, lower(sku))` for nonnull SKU and undeleted products.

The sample is simply the first product by id, without a null-SKU condition. If it has a nonnull SKU and is undeleted, the initial OBJECT clone fails with 23505, so the test never creates the related fixture or reaches its intended SURFACE CHECK failure. This depends on valid existing data, not a broken migration.

Minimal fix: make clone SKU null or unique to the new fixture id (and retain exact rollback), or use an explicit ordinary fixture field list. Do not alter the sampled existing row or relax the unique index. The explicit omitted-kind insert already avoids this issue by not copying SKU.

## Checks that are sound by source inspection

- SQL creates a named enum and nonnullable constant-default column, then a named CHECK allowing only OBJECT. All persisted SURFACE rows, including drafts and internal writes, are denied. No index, broad data UPDATE, delete, backfill, API route or texture/worker change was introduced.
- The BEFORE UPDATE OF kind trigger checks `IS DISTINCT FROM`, raises a named 23514 check-style error on a true change, and returns NEW without touching timestamps/content. The existing content-version trigger compares an explicit tuple that does not include kind, so a direct same-kind no-op is intended to preserve it. Actual behavior still needs the planned DB test.
- The harness gates execution before dotenv loading, forces pathname `keyif_catalog_e2e`, rejects nonlocal URL hosts, clears URL options and verifies actual database/schema before writes. It does not inherit the dev pathname. The single pending-migration preflight and suppressed migrate output bound the persistent write to the intended additive deployment in ordinary serial execution.
- Fixture ids/slugs are generated UUIDs. Values use parameters; dynamic table identifiers come from a closed literal list. No attacker-controlled SQL or shell interpolation was found.
- Expected statement failures recover using savepoint rollback before assertions. Transactional fixtures and the final fingerprints check avoid broad deletes; product/variant rollback is asserted. No public schema reset, seed, trigger disabling or admitted SURFACE fixture is present.
- The dedicated `vitest.product-kind.config.ts` includes only the named migration-check file. Default DB-free API unit discovery and normal API e2e discovery do not include it; there is no new global catalogue-only guard that breaks the existing CI database convention.
- Documented public ProductCard/Detail/Batch DTO mappings remain unchanged and numeric. Existing untyped own/admin serializers can add constant `kind: OBJECT` through row spreads after generation, exactly as the final spec permits. No new write DTO admits kind. The database gate closes unsupported surface state regardless of a hypothetical direct/internal write.
- No dependency or paid service was added. No new auth/tenant boundary is opened by this schema-only part. Generated Prisma must not be deployed against an unmigrated database; the spec/runtime record already identifies the local dev mismatch.

## Required closure evidence

After the small harness corrections, inspect the final script again before writes. The orchestrator should retain the actual local database identity, first-deploy versus rerun mode, matching migration checksum, preservation result, constraint/default/immutability/no-op/rollback outcomes, and fixture cleanup. Follow with the specified generated-client/typecheck/unit/OpenAPI parity checks; do not claim this read-only review executed them. No full browser/native suite is required solely for this narrow schema change.

## Reviewed file snapshot

- `apps/api/prisma/schema.prisma` — SHA-256 `e15373c07971128e852b6faf2dfe42f92b2feaf2726a9fc07655c9b92177499a`.
- `apps/api/prisma/migrations/20261023080000_product_kind_foundation/migration.sql` — SHA-256 `0e932a6ade08a9d4ba3cba3812b02587ab827b84cf7bb69a63ee98ef6b0d60a6`.
- `apps/api/test/product-kind.migration-check.ts` — SHA-256 `b90214e99b0d387c0c7787f66ff4c78c2f38feeb4e993d5ac8735f479709028a`.
- `apps/api/vitest.product-kind.config.ts` — SHA-256 `9459806fff41e928ea774aafb50cd1e423de7aa9956bfa39d44ef43f63ea2e97`.
