# CV2-03b3c — Legacy assets, model requests and current-model writers

ClickUp z8tj1hpghm, remaining03b ancillary boundary. Architect-approved direction (CV2-03b3c-architect-review.md); concrete parts CV2-03b3c1 (guards) then CV2-03b3c2 (lock order). Follows03b3b closure. ProductKind admission stays CLOSED; no nullable schema/Surface route, new model generation, source assets or CV2-05 variant implementation.

## Current source and bounded ownership

Use CV2-03b-legacy-paths.md sections5/7 and approved umbrella. Remaining API files: assets/vendor-assets.controller.ts; vendor/vendor-model-requests.controller.ts; admin/admin-model-requests.controller.ts; admin/admin-assets.controller.ts; admin/admin-costs.controller.ts. Any shared helper belongs only to this asset/object boundary. Worker03b1 already validates stored asset-parent-OBJECT tuples and locks product before asset during promotion; do not introduce a worker Prisma dependency or change algorithms/results.

Publication status is insufficient: these paths intentionally accept draft/inactive OBJECTs. Vendor upload/storage, model request quota/photos/create, admin delivery/storage and retry/queue claims must reject unsupported parents before effects. Old current-model mutations are product-wide: vendor makeCurrent and admin approval do not yet use the worker's product-first promotion serialization. Guarding GET alone cannot close direct decision paths.

## 1. Identity, geometry and tenant semantics

Use explicit stored OBJECT identity, never a missing-kind default or trusted queued/input assertion. A vendor by-id path fetches unscoped record -> existing TenantService/assertOwned audit -> kind rejection; wrong-kind owned rows stay hidden under that route's existing generic not-found contract. Do not suppress foreign-tenant audit by filtering the initial lookup. List/count filters can apply OBJECT at source before limits. Preserve existing unknown nested-asset/status errors rather than invent a uniform new API error.

Metadata/list/ownership/claim checks require identity only. Apply structural required dimensions/anchor immediately before declared geometry, comparison or numeric rich response; no new positivity/finite/publication/eligibility rule and no fabricated sizes. Preserve old unavailable OBJECT behavior and all validated historical versions.

## 2. Vendor and model request boundaries

- VendorAssets common owned guard covers list/upload/parametric/one/makeCurrent before storage writes, asset row creation, photo fetch, queue/current flags. Upload/generation declared geometry is narrowed before any side effect; existing format/budgets/enqueue-failure behavior stays unchanged.
- VendorModelRequests create checks existing product ownership then OBJECT before open-request/quota/photo/storage/request writes. List/count require an OBJECT parent. By-id request lookup preserves its existing tenant assertion/audit order before inspecting stored parent kind; minimal metadata summaries do not gain geometry requirements.
- AdminModelRequests list/count/geometry selects require OBJECT parent. Status and deliver must check the authoritative request->stored product tuple, including atomic claim predicates/zero-claim behavior, before audit/storage/delivered asset/request/queue effects. Re-read/constrain the verified parent when claiming; do not trust an earlier mutable request association. Preserve existing one-winner409/status/notification behavior. No new endpoint/payment/model conversion policy.

## 3. Admin asset and retry boundaries

- AdminAssets list/count/detail and rich comparison use stored OBJECT parents; reject before signing a model preview or nullable-sensitive comparison. Approve/reject atomic claim also requires OBJECT, and fallback existence must not disclose unsupported parents through a distinct conflict. Existing status eligibility/audit/delivered-request semantics remain.
- AdminCosts retry validates stored asset->OBJECT and required declared geometry before state claim, audit or queue. Atomic claim constrains verified parent/object as needed; queue-failure compensation retains current behavior, with no unrelated retry/status policy change. Pure cost/usage/metadata aggregates remain all-commercial unless they expose geometry or advertise an actionable unsupported asset target; name any exact additional failed-list selector required for the existing retry UI in the concrete extraction.
- Wrong-kind real-handler tests observe zero storage/queue/quota/asset/request/product/audit effects as appropriate. Existing tenant audit is allowed and must still occur. A transaction opening/read is not itself a forbidden product mutation. Actual Surface associations remain impossible under03a; synthetic repository negatives are honest defensive coverage.

## 4. Shared promotion lock contract

Align vendor makeCurrent and admin approve with existing worker promotion: lock verified OBJECT product FIRST, then lock/re-read target asset and authoritative parent tuple, then perform eligibility claim/clear/set under the same transaction. Reject a moved/missing/mismatched target before current flags/audit/request delivery. Do not hold an asset lock first and then wait on its product. All flag writes remain constrained to the verified parent; one committed current asset per product after competing successful promotions.

Vendor validated-version selection rechecks its existing VALIDATED condition under lock; admin approval rechecks existing ADMIN_REVIEW claim under lock. Do not impose a new status rule on the worker helper or alter ordinary error/result contracts. Existing audit and model-request delivery remain in the transaction. A rejected operation rolls back its scoped writes and releases locks.

This is product-wide current-pointer alignment only. Do not add variant relations, change version numbering/domain, introduce unique version migrations or renumber old scene pins here. Those need the separately architect-reviewed CV2-05 consumer/history/allocator contract. Do not claim arbitrary queued object keys/photo URLs, conversion quality or global model lifecycle correctness is newly certified by a kind/tuple guard.

## 5. Reviewable delivery split and execution gates

Proposed sequence for architect approval, each with its own concrete extracted spec/review/checks/local commit:
1.03b3c1 API parent/tuple/geometry guards for vendor/admin asset/model/retry routes. Current-pointer all-writer alignment remains explicitly pending while admission is closed.
2.03b3c2 shared API promotion helper/product-first vendor/admin alignment, plus bounded actual worker/vendor/admin competing-promotion evidence. Worker03b1 source stays unchanged unless a concrete compatibility finding requires a separately reviewed fix.

Do not admit Surface rows between parts. No new DB association trigger is needed while the closed gate remains; future admission must enforce same-kind associations and test actual persisted negative rows before any relaxation. Finish03b3c before declaring03b isolation complete.

Focused tests call real controller/service paths and predicate-aware adapters for side effects, tuple mismatch, quota ordering, tenant audit and status conflicts. Static/API tests and public OpenAPI/client parity stay scoped; no UI/native/full-workspace replay without a changed consumer/failure. Positive actual OBJECT promotion evidence uses only uniquely owned fixture rows and real independent PostgreSQL connections. Reuse reviewed local e2e conventions, no new worker daemon or paid/model generation required. If external storage/queue paths need an API positive case, use reviewed test adapters and state their limit; do not quietly enqueue conversion against accepted assets.

Before ANY DB/storage-backed check: complete source/config/setup/target/fixture/cleanup command and STOP for orchestrator inspection. Only keyif_catalog_e2e/public, Redis6 and keyif-catalog; preserve dev5273 CORS and current services/M8. Independent helper transactions need committed fixture setup and exact owned cleanup, not an unrelated rollback claim. No reset/seed/migration/gate disabling, ai-server/R2/live operation. No credentials/raw existing rows in logs. No push/PR/deploy.

Independent architect -> dedicated%46 -> Code/API-security review -> fixes -> meaningful scoped checks -> local commit. Main-owned asset inputs and CV2-05 docs remain separate WIP and are not imported here.
