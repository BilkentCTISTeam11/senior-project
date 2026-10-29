# CV2-03a API / DB safety follow-up

Date: 2026-10-23. Reviewer: successor Codex Application Security Engineer.

**Verdict: APPROVED for the corrected source-level schema/harness scope. All three initial findings are closed. No remaining blocking source concern was identified before the orchestrator's separately authorised DB execution.** This is not a claim that PostgreSQL checks or application gates have run.

## Findings closed

- **R1, repeatability:** the harness now distinguishes genuine first deployment from an already-applied rerun. It requires exactly the intended pending migration in the first branch, no pending migrations in the repeat branch, and rejects failed/ambiguous target history. Both paths verify exact successful migration checksum/history plus concrete enum/column/CHECK/trigger/function metadata. The repeat branch skips deploy and explicitly states that it is not first-deployment preservation evidence. Genuine before/after data fingerprints are captured and compared before fixture tests; unique exclusive 0600 evidence files preserve that actual first-deploy record across reruns. No reset, checksum rewriting or gate relaxation was introduced.
- **R2, secret-safe URL parse:** native URL parsing is inside a catch that throws a fresh generic error without the credential-bearing input or attached cause. Local hostname restriction, forced `keyif_catalog_e2e`, cleared URL options, actual database/public-schema verification, and suppressed Prisma command output remain intact.
- **R3, fixture SKU collision:** `insertClone` explicitly assigns `sku: NULL`, avoiding the existing live vendor/SKU unique index while retaining UUID id/slug identity and transaction rollback. It neither edits the sampled product nor weakens the unique constraint.

## Preserved safety boundaries

The production migration is unchanged: default OBJECT, NOT NULL, named CHECK denying every persisted SURFACE row, and true-kind-change rejection without timestamp/content mutation. Dedicated configuration remains outside ordinary DB-free unit and API e2e discovery. Fixtures use parameters/closed identifiers, savepoint recovery and rollback; the only planned persistent DB write is the exact additive first deploy. No new route, DTO, public nullable field, upload/storage/worker behavior, accepted material asset or dependency was added.

The orchestrator still owns target/command authorisation and evidence inspection. After its reviewed execution, retain the actual first-deploy/repeat mode, named constraints/SQLSTATEs, checksum, preservation and cleanup outcomes, then the required generation/typecheck/unit/OpenAPI parity results. No broadening of scope or additional browser/native tests is requested by this source follow-up.

## Review limits

Read the complete revised `product-kind.migration-check.ts`, dedicated configuration and unchanged migration. No source/spec edits, DB query, test, migration, server or storage operation was performed. This report is the only write.

## Reviewed source hashes

- `apps/api/test/product-kind.migration-check.ts` — SHA-256 `f771367112f5888ee80da8f3dd1af25de5dfd3b5518f277c2f85b031901d6644`.
- `apps/api/vitest.product-kind.config.ts` — SHA-256 `9459806fff41e928ea774aafb50cd1e423de7aa9956bfa39d44ef43f63ea2e97`.
- `apps/api/prisma/migrations/20261023080000_product_kind_foundation/migration.sql` — SHA-256 `0e932a6ade08a9d4ba3cba3812b02587ab827b84cf7bb69a63ee98ef6b0d60a6`.

## Final source and execution-evidence closure

The orchestrator subsequently supplied the actual first-deploy and repeat-run evidence. I inspected it without executing a test or contacting a database.

- `/tmp/cv2-03a-migration-check.log`: one file, **7 tests passed**, start 14:46:26, duration 977 ms.
- `/tmp/cv2-03a-migration-check-repeat.log`: one file, **7 tests passed**, start 14:46:41, duration 325 ms. The reviewed source's already-applied branch skips deployment, verifies exact history/checksum/metadata and does not claim new first-deploy preservation.
- `/private/tmp/cv2-03a-first-deploy-c5f37a61-3a3c-4ec1-9b61-799a55963fce.before.json` and `.after.json`: both mode 0600; identity is `keyif_catalog_e2e` / `public`, migration `20261023080000_product_kind_foundation`, and expected checksum `0e932a6ade08a9d4ba3cba3812b02587ab827b84cf7bb69a63ee98ef6b0d60a6`. All seven before/after table fingerprints are equal and the post-deploy record has `preservationMatches: true`. Tables covered: products (excluding the added kind), categories, vendor_profiles, product_images, product_variants, assets_3d and bundle_members.
- Live source hashes still match the source-approved SQL and harness recorded above. No post-approval source drift was found in those files.
- Scoped logs show successful Prisma generation, API unit **7 files / 28 tests passed**, and OpenAPI/client generation after an API build of 204 files with zero type issues. The API lint log is empty and the typecheck log has no errors; their successful exit statuses are recorded by the orchestrator's execution evidence. A read-only git diff of the generated OpenAPI/client files is empty.

**Final application/API-security verdict: APPROVED for this closed schema foundation and its verified isolated migration behavior.** The three initial harness findings remain resolved. The evidence supports default/admission/immutability/no-op/rollback and data-preservation checks; it does not claim implemented surface authoring, nullable public dimensions, appearance storage, scene/cost behavior or native/browser QA.

Review activity remained source/file/log inspection only: no DB query, migration, test, server/storage operation or application/spec change. Local catalogue dev-schema/runtime maintenance is handled separately by the orchestrator; this application review neither performs nor grants operational permission for it. No new blocking finding or broader test request.
