# CV2-03b3c1 — Asset / model-request / retry API guards

ClickUp z8tj1hpghm. Concrete part 1 of CV2-03b3c (umbrella `CV2-03b3c-assets-models.md`, architect
report `CV2-03b3c-architect-review.md`, binding). Base `110688f`. ProductKind admission stays CLOSED
(03a gate). Part 2 (CV2-03b3c2: product-first promotion/delivery lock order) is NOT in this part.

## Scope (five API files + focused tests only)

`assets/vendor-assets.controller.ts`, `vendor/vendor-model-requests.controller.ts`,
`admin/admin-model-requests.controller.ts`, `admin/admin-assets.controller.ts`,
`admin/admin-costs.controller.ts`. Reuse `catalog/object-product.ts` (`isObjectProduct`,
`hasRequiredDimensions`, `hasRequiredGeometry`); add an asset-boundary helper only if two or more of
these files share it. No worker, schema, DTO, OpenAPI shape, web/mobile, version/variant or lock-order
change. Existing OpenAPI/client must stay byte-identical.

## Rules (from the architect report; numbers refer to its sections)

1. **Identity** is the stored `product.kind === 'OBJECT'` of the authoritative parent (asset→product,
   request→product). Never a default, input or queued assertion.
2. **Tenant order (§2):** vendor by-id paths keep unscoped fetch → existing TenantService
   ownership/audit → kind check. An owned non-OBJECT root answers the route's existing generic
   not-found. Vendor request `one`: ownership of the request first, then its product kind; the
   minimal product summary stays minimal (no new kind field in responses).
3. **Lists/counts before pagination:** AdminAssets list/count, AdminModelRequests list/count, vendor
   asset list and vendor request list/count filter `product.kind = OBJECT` in the query, before
   `take/skip`. **AdminCosts `failed` (`admin-costs.controller.ts:97-111`) adds the OBJECT parent
   filter inside the `findMany` before `take: 20`** (§1). Usage, queue counts, average processing,
   estimates and vendor `quota()` consumed-usage stay all-commercial (document that totals may differ
   from the actionable list).
4. **Geometry only where consumed:** metadata, ownership, status/reject claims need identity only.
   Upload, parametric generation, retry, delivery and rich comparison/preview check structural
   geometry (`hasRequiredDimensions` / `hasRequiredGeometry` as the consumer needs) before any write
   or storage effect that uses it. No positivity/finite/ACTIVE rule; unavailable historical OBJECT
   paths keep working.
5. **Side-effect order:** controlled unsupported/malformed targets cause zero storage put, photo
   fetch, queue add, quota/open-request check effects, asset/request/product writes and decision
   audit. Existing tenant audit for foreign access still happens.
6. **Atomic claims (§3):** every claim `updateMany` adds the parent scope —
   AdminAssets `claim()` (approve/reject), AdminCosts retry claim, AdminModelRequests status claim —
   as `product: { kind: 'OBJECT' }` plus the captured `productId` where one was captured for storage
   or job data. Zero-claim fallbacks use the same supported-association scope minus only the expected
   state predicate: missing/unsupported/moved → existing not-found; supported OBJECT in a wrong state
   → existing 409 (`ASSET_NOT_IN_REVIEW`, `ASSET_NOT_FAILED`, `REQUEST_TRANSITION`). A `count({id})`
   or `findUnique(id)`-only fallback is not allowed.
7. **Same-parent delivered tuple (§3):** admin approval completes a ModelRequest only where
   `deliveredAssetId = id AND productId = asset.productId AND status = IN_PROGRESS`. Admin request
   list enrichment of `deliveredAsset` and delivery's previous-delivery inspection require the same
   product; an unrelated linked asset is omitted from read enrichment and, in a mutation, rejects
   before the decision with the existing not-found semantics (no link repair/delete).
8. **Delivery staging (§4):** keep identity/geometry/association validation before the storage put;
   revalidate the captured request→product (OBJECT, same id) inside the existing `FOR UPDATE`
   transaction before asset creation/request update. A late race keeps the existing exact-new-key
   delete compensation; tests assert cleanup of only that key and report a failed cleanup honestly.
   Never delete an existing accepted object. No change to transaction length or version allocation.
9. **Retry compensation** stays scoped to the verified asset/product tuple and the existing pending
   state; error/result contracts unchanged.
10. **Preserved contracts:** vendor nested-asset BadRequest `NOT_FOUND`, makeCurrent
    `ASSET_NOT_VALIDATED`, one-winner 409s, notifications, format/budget/enqueue-failure behaviour.

Current-pointer cross-writer alignment (vendor makeCurrent/admin approve/worker/delivery lock order)
remains explicitly pending for CV2-03b3c2; c1 must not claim lifecycle concurrency correctness.

## Architect closure clarifications (2026-10-24, binding; override rules above where more exact)

C1. Geometry per route — identity only: VendorAssets list/one/makeCurrent, vendor request
    list/one/create, AdminAssets approve/reject, AdminModelRequests status. `hasRequiredDimensions`:
    vendor upload (after FILE_REQUIRED/ASSET_FORMAT, before count/put, `vendor-assets.controller.ts:
    105-127`), admin deliver (before put, `admin-model-requests.controller.ts:184`), retry of a
    non-GENERATED source. `hasRequiredGeometry`: parametric (before the photo `findFirst`, :146),
    retry of a GENERATED source (`admin-costs.controller.ts:149`), AdminAssets detail (before
    presign and the versions/modelRequest reads, `admin-assets.controller.ts:155-174`).
C2. Lists/counts get the identity filter only (dimensions are NOT NULL in the schema). No filtering
    after pagination. The vendor asset list is already scoped by `owned()` + kind (query filter
    optional); the vendor request list has no pagination: only its `findMany` where changes.
C3. Errors for wrong kind / malformed geometry keep each route's existing not-found: vendor routes
    `NOT_FOUND 'Not found.'` (assertOwned), deliver 'Request not found.', retry '3D job not found.',
    AdminAssets detail and claims 'Asset not found.'.
C4. Retry: identity/geometry check before `ASSET_NOT_RETRYABLE` (admin-costs:141).
C5. Captured productId — AdminAssets claim: none (relation filter only; fallback
    `count({ id, product: { kind: 'OBJECT' } })`). Status claim: none; fallback
    `findFirst({ id, product: { kind: 'OBJECT' } }, select status)` so the existing message stays.
    Retry: `asset.productId` in claim, fallback and compensation. Deliver: `request.productId`.
C6. Approve: inside the transaction after the claim, `findUnique({ deliveredAssetId: id })`; if a
    request exists with `productId !== asset.productId` → 404 'Asset not found.' and roll back;
    else `updateMany({ deliveredAssetId: id, productId: asset.productId, status: IN_PROGRESS })`.
C7. AdminAssets detail `modelRequest` enrichment (:169) uses the same-product tuple; mismatch → null.
C8. Admin request list `deliveredAsset` enrichment (:117-123) matches (id, productId); response shape
    {id, status, version, rejectionReason} unchanged (strip any internal productId).
C9. Deliver revalidation: add `product_id` to the `FOR UPDATE` select and compare with
    `request.productId`; mismatch → 404 'Request not found.'. Kind is immutable (03a trigger), so no
    product re-read. **No product row lock of any strength (c2).** Previous-delivery check selects
    productId; mismatch → 404; a missing previous asset passes as today.
C10. Vendor request `one`: select kind internally and strip it from the response.
C11. Vendor request create: kind check right after assertOwned (:123), before PHOTOS_COUNT (:129).
     Nested NOT_FOUND / ASSET_NOT_VALIDATED stay reachable only for owned OBJECT roots.
C12. Late races left in deliver are request status, product_id and previous delivery: test those.
C13. OpenAPI/client byte-identical holds (no swagger plugin, Prisma return types): evidence is
     `openapi:export` vs committed spec and regenerated `packages/api-client` with no diff; no
     decorator/DTO change.

## Tests and evidence

- Focused unit specs call the real controllers with predicate-aware repository/storage/queue
  adapters: wrong-kind and malformed-geometry negatives with zero forbidden effects (tenant audit
  allowed), list/count/failed-selector query scope before limits, claim + fallback scoping (404 vs
  409), same-parent delivered-tuple completion and enrichment, delivery late-race cleanup of only the
  new key, ordinary OBJECT regressions (status conflict, enqueue compensation, data shape). Synthetic
  SURFACE rows only; never disable the DB gate.
- Scoped API lint, typecheck, unit tests, OpenAPI/client parity (no diff). No browser/mobile/workspace
  replay.
- Real-DB evidence is optional for c1 (claims are single-statement); if %46 proposes a bounded OBJECT
  API suite, it must stop with the exact runner, fixtures and cleanup for orchestrator review first.
  Only `keyif_catalog_e2e`/public, Redis DB 6, bucket `keyif-catalog`, API 3101 / web 5274. No
  reset/seed/migration, no dev DB, M7/M8, R2, ai-server or live action.
- `CV2-03b3c1-validation.md`: exact runs, results, limits, closed gate, pending c2.

Workflow: architect closure → %46 → independent Code + API/security review → fixes → scoped checks →
local commit. No push/PR/deploy.
