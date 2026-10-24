# CV2-03b3c2 — Product-first lock order for current-model writers and delivery

ClickUp z8tj1hpghm. Concrete part 2 of CV2-03b3c (umbrella `CV2-03b3c-assets-models.md` §4-5,
architect report `CV2-03b3c-architect-review.md` §5-6, binding). Base `59db53b` (c1 = `75ed387`).
ProductKind admission stays CLOSED. No schema, DTO, OpenAPI, worker algorithm, version/variant change.

## Current state (verified)

| Writer | File | Today |
| --- | --- | --- |
| Worker promotion | `apps/worker/src/db.ts:75-100` `promoteAsset` | `products FOR UPDATE` (kind OBJECT) → `assets_3d FOR UPDATE OF a` + tuple → clear others → set target. Already product-first (03b1). |
| Vendor makeCurrent | `apps/api/src/assets/vendor-assets.controller.ts:183-198` | Unlocked `findFirst(VALIDATED)` outside a transaction, then batch clear-all + set. No product lock; VALIDATED not rechecked. |
| Admin approve | `apps/api/src/admin/admin-assets.controller.ts:113-140` | Claims the asset row first (`updateMany` ADMIN_REVIEW), then clears siblings, then completes the linked ModelRequest. Asset lock before any product lock. |
| Admin deliver | `apps/api/src/admin/admin-model-requests.controller.ts:166-249` | Storage put, then tx: `model_requests FOR UPDATE` → previous-delivery read → `asset3D.create` (FK takes KEY SHARE on the product) → request update. Request lock before product. |

Deadlock (architect §5): approve holds Product P (after c2) and waits for request R; deliver holds R
and its asset INSERT waits for P's key-share. Worker-vs-worker serialisation alone cannot prevent it.

## One lock order for every path that takes more than one of these rows

**Product (FOR UPDATE) → target asset (FOR UPDATE) → model request (FOR UPDATE)**, all in the same
transaction. Never take a product lock after an asset or request lock in these paths.

1. **API helper** (`apps/api/src/assets/object-promotion.ts`, small, API-local): given the caller's
   Prisma transaction:
   - `lockObjectProduct(tx, productId)`: `SELECT kind FROM products WHERE id = $1 FOR UPDATE`;
     returns false when missing or not OBJECT. Uses the same SQL as the worker; no worker import, no
     pg pool in the API, no Prisma in the worker.
   - `setCurrent(tx, productId, assetId)`: `UPDATE assets_3d SET is_current = false WHERE product_id =
     $1 AND id <> $2`, then set the target `WHERE id = $2 AND product_id = $1`; a target row count
     other than 1 throws (caller maps to its existing error). Eligibility stays with the caller.
2. **Vendor makeCurrent:** after `owned()` (unchanged tenant/kind order from c1), one interactive
   transaction: `lockObjectProduct` (false → existing `NOT_FOUND 'Not found.'`) → `SELECT … FROM
   assets_3d WHERE id = $asset AND product_id = $product AND status = 'VALIDATED' FOR UPDATE` (none →
   existing `ASSET_NOT_VALIDATED`) → `setCurrent`. Response shape unchanged (`{ ...asset, isCurrent:
   true }` from the locked row).
3. **Admin approve:** tx: read the asset's `productId` (plain read; missing → existing 404 'Asset not
   found.') → `lockObjectProduct` (false → 404) → existing c1 claim, now also with `productId` →
   existing scoped fallback 404/409 → `setCurrent` → C6 linked-request check and completion →
   audit. The ModelRequest row is touched only after the product and asset.
4. **Admin deliver:** keep c1's pre-checks and staging put before the transaction. Inside the
   transaction, **first** `lockObjectProduct(request.productId)` (false → 404 'Request not found.'),
   **then** the existing `model_requests … FOR UPDATE` with c1's product_id revalidation, previous-
   delivery rules, version count, asset create, request update, audit. Late-race cleanup unchanged
   (exact new key only).
5. **Not changed:** admin reject, vendor/admin status-only paths, retry, upload/parametric creation
   (single-row or no multi-resource wait), worker source (`promoteAsset` already matches; change it
   only if a concrete incompatibility is found and separately reviewed). Version numbering
   (`count + 1`) stays as is and is not claimed race-free. No variant/default domains (CV2-05).

Invariant claimed: after any set of **successful** promotions on one product, exactly one row has
`is_current = true`, and it is the last committed promoter's target. Not claimed: single-current
after arbitrary rejects/deletes, global lifecycle correctness, conversion quality.

## Architect closure clarifications (2026-10-24, binding; override the text above where more exact)

K1. Order: **Product → target asset → sibling assets (clear) → request.** No cycle: reject, retry,
    status route, worker `updateAsset`, product edit/soft-delete and reindex triggers each lock one
    row class and never wait on a product afterwards; asset/request UPDATEs never change FK columns
    (no KEY SHARE). Retry holds its asset lock across `queue.add` (may stall, cannot deadlock).
K2. Product lock is `FOR UPDATE` everywhere in c2 (matches worker `db.ts:82`; conflicts with FK KEY
    SHARE). Never mix strengths; no storage/queue I/O while the product is held.
K3. Scenario 5 outcomes: DELIVERY_OPEN includes ADMIN_REVIEW, so deliver on the request linked to the
    asset under approval is a defensive case — approve-first: approve 200, request DELIVERED, deliver
    409 REQUEST_TRANSITION; deliver-first: deliver 409 DELIVERY_IN_PROGRESS, then approve 200.
    **Add 5b:** deliver on a second open request R2 of the same product overlapping the approval →
    both succeed (exercises KEY SHARE vs FOR UPDATE).
K4. Deterministic overlap: a gate connection holds `products … FOR UPDATE`; start actor 1, poll
    `pg_stat_activity` until it waits on the gate pid (`pg_blocking_pids`), then actor 2 (count 2),
    then roll back the gate; FIFO gives the commit order. Scenario 2 asserts the current asset is the
    target of the last-started promoter (approve → makeCurrent → worker). Hold the gate ≤ ~1.5 s
    (Prisma interactive defaults 5000 ms timeout / 2000 ms maxWait). Set `lock_timeout=3000` via
    `PGOPTIONS` before PrismaPg and the worker pool exist; assert with `SHOW` on both pools and that it
    exceeds `deadlock_timeout`. Fail on 40P01, 55P03, P2028 or any outcome not listed.
K5. Scenario 3 per path: makeCurrent with another product's asset → existing 400
    ASSET_NOT_VALIDATED; approve with a linked request of another product → 404 (C6). Unsupported
    kind cannot exist while the admission gate holds → unit tests only.
K6. Approve's plain productId read before the lock is safe (product_id never reassigned); the claim
    and its 404/409 fallback both filter on that productId.
K7. Helpers run only on the given `tx` (never `this.prisma` inside the transaction); keep READ
    COMMITTED.
K8. makeCurrent: lock with `SELECT id … FOR UPDATE`, build the response from
    `tx.asset3D.findUniqueOrThrow` (camelCase shape unchanged). `setCurrent` uses
    `tx.asset3D.updateMany` (keeps `updatedAt` bump; costs metric reads it), target count must be 1.
K9. DB check setup: own vitest config with the swc plugin (as `vitest.e2e.config.ts`), no
    globalSetup, no AppModule (no BullMQ/Redis/mail): `new PrismaService({ get: () => url,
    isProduction: false } as AppConfigService)`, real AuditService and TenantService, recording
    storage/queue stubs. Worker: force env first, then `await import()` the worker module through a
    non-literal path typed by a small local interface (a static import breaks the API rootDir
    typecheck; without forced env the worker loads the root `.env` dev DB). Close the worker pool and
    `prisma.$disconnect()` before cleanup.
K10. Cleanup: fixture admin actor is a made-up UUID with no user row (no FK on
    `admin_audit_logs.actor_id`; do not reuse E2E_ADMIN_EMAIL); delete audit rows with `actor_id = $1
    AND target_id = ANY(fixture ids)` inside a transaction with `SET LOCAL keyif.audit_maintenance =
    'on'`. Deliver's asset id comes from the response; fixture product deletion cascades as backstop.
    Prefer reading existing vendor/category ids (no new user/vendor rows) with fingerprint evidence,
    as `apps/worker/test/asset-target.db-check.ts:114`.

## Tests and evidence

**Unit (fast):** predicate-aware adapters that record the SQL/operation sequence prove, per path,
product lock before asset/request locks and before any write; makeCurrent rechecks VALIDATED under
lock; approve with a moved/mismatched tuple leaves flags unchanged and returns 404; existing error
shapes and response shapes preserved.

**Real PostgreSQL proof (required by architect §6):** one new bounded check
(`apps/api/test/promotion-locks.db-check.ts` + its own vitest config, not part of `pnpm test` or the
e2e suite) that drives the **actual** API handlers (Nest testing module or the real controller
classes with the real `PrismaService`) and the **actual** worker `promoteAsset` on independent
connections, with storage/queue/mail replaced by recording adapters (state this limit: no upload,
conversion or HTTP auth exercised). Scenarios, each with bounded `lock_timeout`/test timeout:
1. Same asset, two concurrent admin approvals → exactly one winner, the other the existing 409.
2. Different targets of one product promoted concurrently by admin approve, vendor makeCurrent and
   worker `promoteAsset` → all succeed serially, exactly one current = last committed target.
3. Tuple mismatch / unsupported → 404, flags unchanged.
4. Linked request: approve completes only the same-product delivered request (C6).
5. Deliver vs approve on the same product with a linked request, started concurrently → no deadlock
   (no `40P01`, both finish within the timeout with their documented outcomes).
6. Deliver happy path on real SQL (covers c1's locked-row `product_id` select).

Fixtures: unique vendor/category/products/assets/requests created by the check and removed in
`finally` by exact ids; audit rows written by the fixture admin removed through the existing
`keyif.audit_maintenance` switch exactly as `apps/api/test/global-setup.ts` does; no broad DELETE,
no seed/reset/migration, gate never disabled.

**Execution gate:** %46/%30 prepares source, config, fixture writes, cleanup and the exact command,
then STOPS. The orchestrator reviews and runs it. Only `keyif_catalog_e2e`/public, Redis DB 6,
bucket `keyif-catalog`; no dev DB, M7/M8, R2, ai-server or live action.

Scoped checks: API (and worker if touched) lint, typecheck, unit tests, api-client parity (no diff).
`CV2-03b3c2-validation.md` records exact runs, results and limits.

Workflow: architect closure → %30 → independent Code + API/security review → fixes → reviewed DB
check → local commit. Then CV2-03b isolation is complete.
