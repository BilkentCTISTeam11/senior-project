# CV2-03b3c1 — implementation validation

## Scope, authority and preserved work

Base and final observed HEAD: `110688f`, branch `feature/catalog-v2`, worktree `/Users/ulasctmac/projects/keyif-catalog-v2`. Implementation follows `CV2-03b3c1-api-guards.md`, including binding C1–C13, and `CV2-03b3c-architect-review.md`. Claude in `renoda:catalog %29` owns orchestration; independent Code Reviewer and API/security both approved the pre-fix source, as recorded in `CV2-03b3c1-review-fixes.md`; final acceptance and commit remain with orchestrator Claude. The implementation pane applied the requested review follow-ups and does not claim a new independent review of that revised snapshot. The architect report approves the specification/staging direction, not this implementation.

Changed production files only:

- `apps/api/src/assets/vendor-assets.controller.ts`
- `apps/api/src/vendor/vendor-model-requests.controller.ts`
- `apps/api/src/admin/admin-assets.controller.ts`
- `apps/api/src/admin/admin-model-requests.controller.ts`
- `apps/api/src/admin/admin-costs.controller.ts`

Added one focused unit source, `apps/api/src/assets/asset-object-boundaries.spec.ts`, and this validation document. Reused existing `catalog/object-product.ts` without modifying it; no shared helper was needed. Parent-owned AGENTS/handoff/spec/architect documents and main-owned assets/handoff WIP were preserved. No DTO/decorator, schema, worker, version allocation, web/mobile or existing app-helper edit was made.

## Implemented behavior

Vendor by-id product paths retain unscoped fetch → TenantService ownership/audit → explicit stored OBJECT identity. Owned unsupported roots retain generic NOT_FOUND; foreign access still records tenant audit. Vendor request `one` checks request ownership before product identity and strips the internally selected kind. Request creation rejects unsupported roots before photo-count/open-request/quota/storage work. Metadata routes remain identity-only, preserving malformed historical OBJECT metadata and existing nested BadRequest contracts.

Upload checks dimensions after file/format checks and before version count/storage. Parametric checks geometry before version count/photo lookup. Admin asset detail checks identity/geometry before version/request reads or presign, strips internal kind and only includes a same-parent linked request. No positivity, finite, ACTIVE or vendor-status policy was introduced.

Admin asset list/count and admin request list/count filter parent OBJECT before pagination. Vendor request list filters identity at source. Retry's actionable FAILED selector filters before take20. Commercial usage/queue/average/cost totals and consumed vendor quota remain all-kind: those totals can legitimately differ from actionable list sizes.

Approve/reject and request status actual updateMany claims include the OBJECT parent; their zero-claim fallbacks retain the same parent scope while omitting only state eligibility. Retry claim/fallback and pending-state queue-failure compensation additionally constrain the captured productId. Missing/unsupported/moved tuples return existing not-found; ordinary supported state conflicts retain existing 409 codes.

Approval checks a delivered-linked request inside the transaction after the claim; a different parent rejects and rolls back before other-current clearing, completion or audit. Same-parent automatic completion requires deliveredAssetId + productId + IN_PROGRESS. Admin request read enrichment matches asset id + productId and strips its internal productId from the deliveredAsset summary.

Delivery checks stored OBJECT/dimensions and any existing previous-delivery association before staging storage. The existing request FOR UPDATE select now includes product_id; captured-parent mismatch is rejected before asset creation. Previous-delivery status inspection also validates its parent. Missing previous assets retain existing behavior. Existing file/format/state, response, audit and enqueue-failure contracts remain. No product re-read/lock was added: this follows C9 and the closed gate's immutable-kind trigger contract.

## Checks actually executed

All commands ran from the worktree root. No DB-backed configuration was invoked.

| Command | Final result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/api test src/assets/asset-object-boundaries.spec.ts` | Exit 0, interim 42/42 focused cases | `/tmp/cv2-03b3c1-focused-unit.log` |
| `pnpm --filter @keyif/api test` | Exit 0, 17 files / 202 tests passed; includes final 46 new cases | `/tmp/cv2-03b3c1-unit.log` |
| `pnpm --filter @keyif/api typecheck` | Exit 0 | `/tmp/cv2-03b3c1-typecheck.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | Exit 0, no warnings | `/tmp/cv2-03b3c1-lint.log` |
| `pnpm --filter @keyif/api-client check` | Exit 0 | `/tmp/cv2-03b3c1-parity.log` |
| `git diff --exit-code -- packages/api-client` | Exit 0, no public artifact diff | Final diff check |
| `git diff --check` | Exit 0 | Final whitespace check |

The parity script runs API `openapi:export` (Nest build then preview-mode document export without app initialization/listening), regenerates the client schema and checks its package diff. Committed public OpenAPI and generated client remain byte-identical. It is not Prisma client generation and does not exercise app lifecycle/storage connections.

Development failures were test-only: the first focused run passed 41/42 and exposed missing array handling in the synthetic adapter's nested photo select; that adapter was corrected and the next focused run passed 42/42. A subsequent typecheck reported test adapter recursive inference, unchecked indexed accesses and zero-argument mock signatures; those types were corrected. Four additional contract cases were then included in the successful full API unit run. The logs above contain the successful final/interim runs, not preserved raw transcripts of those initial diagnostics. No product-source failure or DB failure was observed in these checks.

## Evidence and limits

The focused tests invoke the five real controller classes with predicate-aware repositories, in-memory storage/queue adapters and the real TenantService. They exercise unsupported/missing identity and malformed geometry, tenant audit order, pre-limit selection/counts, claim/fallback 404 versus 409, same-parent completion and enrichment, non-ACTIVE OBJECT behavior, nested errors, declared job/response shapes, enqueue compensation and delivery late status/parent/previous-delivery changes.

Initial unsupported/malformed targets produce no staged key/put, presign, queue add, photo lookup, quota or decision effects where applicable. Claim tests assert no committed audit/state mutation on rejection. Controlled transactions restore synthetic state on rejection; these tests are not real PostgreSQL isolation/concurrency proof. Adapter calendar comparisons are deliberately outside scope; accounting period correctness is not newly certified.

Late delivery races deliberately stage a new key before the request lock, preserving the existing protocol. Tests assert delete is attempted only for `new/staged-key`, never an accepted raw/GLB key, with no new asset/request/audit committed and no enqueue. A separate failing-delete adapter case preserves the original error and proves only that exact-key cleanup was attempted: deletion failure now emits an error-level `{ err, key }` log while preserving the existing response contract; physical cleanup is NOT claimed. The test spies on the actual Nest Logger error call and checks the exact failed-delete error and newly staged key. Successful delivery and enqueue-failure-after-commit do not delete accepted staged assets.

All unsupported rows are synthetic. The 03a admission gate remains CLOSED. No actual SURFACE persistence, real storage/queue operation, HTTP auth integration, PostgreSQL claim/race, fixture cleanup, conversion, version-allocation concurrency or full asset lifecycle correctness is claimed. Product-first promotion/delivery lock-order alignment remains pending in CV2-03b3c2; c1 does not certify current-pointer cross-writer correctness.

## Independent review follow-ups (items 1–7)

Applied exactly the requested test/observability/import-order follow-ups in `CV2-03b3c1-review-fixes.md`; no lifecycle or HTTP contract change:

1. Delivery tests inspect the actual tagged SQL invocation for `SELECT status, product_id, delivered_asset_id FROM model_requests ... FOR UPDATE`. They reject product-table access and FOR SHARE / KEY SHARE / NO KEY UPDATE locks. This is controlled SQL-shape evidence, not PostgreSQL lock proof.
2. Every 404 assertion now checks the exact C3 route message: `Not found.`, `Asset not found.`, `Request not found.` or `3D job not found.`; the shared test assertion requires a message for any 404.
3. Owned-SURFACE vendor request `one` additionally asserts no tenant log and no storage/queue/quota/decision effects.
4. Late delivery race tests assert unchanged request status/deliveredAssetId. The approval mismatch fixture includes a second current asset on the same product and verifies it remains current after rollback.
5. A test-source comment explicitly identifies late unsupported-kind mutations as defensive adapter scenarios: the 03a trigger makes persisted kind immutable.
6. Failed staged-key deletion now logs `{ err, key }` at error level using Nest Logger; the original delivery rejection remains unchanged. A logger spy verifies the exact error/key and is restored in finally. No accepted key is deleted.
7. All five object-product imports now sit among the surrounding relative imports.

Independent Code Reviewer: APPROVE (reported 131/131 focused tests); independent API/security: APPROVE. Orchestrator Claude also recorded pre-fix API unit 202/202, typecheck/lint/parity success. Those are attributed peer/orchestrator results, separate from the following implementation-pane reruns after applying items 1–7:

| Post-fix command | Actual result | Log |
| --- | --- | --- |
| `pnpm exec eslint apps/api --max-warnings 0` | Exit 0, no warnings | `/tmp/cv2-03b3c1-review-lint.log` |
| `pnpm --filter @keyif/api typecheck` | Exit 0 | `/tmp/cv2-03b3c1-review-typecheck.log` |
| `pnpm --filter @keyif/api test` | Exit 0, 17 files / 202 passed (46 boundary cases) | `/tmp/cv2-03b3c1-review-unit.log` |
| `pnpm --filter @keyif/api-client check` | Exit 0, build/export/regenerate with no public diff | `/tmp/cv2-03b3c1-review-parity.log` |
| `git diff --check` and `git diff --exit-code -- packages/api-client` | Exit 0 | Final workspace checks |

No post-fix check failed. No DB-backed run, new agent or commit was performed. A request deleted between pre-read and lock intentionally retains the existing 409 REQUEST_TRANSITION. Real-DB delivery SQL/lock proof remains c2 work; the admission gate remains closed.

## Execution STOP / handoff

Ready for review of the requested follow-ups; the pre-fix source has independent Code Reviewer and API/security approvals. No DB-backed suite or new integration runner/fixture was proposed or executed in this part; real-DB evidence is optional under the approved c1 spec. Before any later DB-backed run, the orchestrator must review the exact runner, target/config, fixture writes and bounded cleanup. Only catalogue e2e/public, Redis 6, catalogue bucket and API 3101/web 5274 are in scope; preserve dev5273 CORS and all existing services.

No new subagent/model, commit, push, PR, deploy, migration/reset/seed, gate change, storage write, R2/live DB, paid call, ai-server or service/daemon intervention was performed.
