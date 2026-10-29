# CV2-03b3c1 — review fixes (2026-10-24)

Independent Code Reviewer: APPROVE (no blocker/major; 131/131 focused tests re-run).
Independent API/security: APPROVE (no must-fix). Orchestrator re-ran API unit 202/202, typecheck,
lint, api-client parity: pass.

Fix before commit (test/observability only; no contract change):

1. `asset-object-boundaries.spec.ts` deliver cases: assert the locked-row SQL text selects
   `status, product_id, delivered_asset_id ... FOR UPDATE` and does not touch `products` or take a
   `FOR SHARE|KEY SHARE|NO KEY UPDATE` lock.
2. 404 tests assert the exact C3 messages ('Not found.', 'Asset not found.', 'Request not found.',
   '3D job not found.').
3. Owned-SURFACE vendor request `one`: assert no tenant log and no side effects.
4. Late-race deliver cases assert the request row is unchanged (status, deliveredAssetId); approve
   mismatch case adds a second current asset of the same product and asserts it stays current.
5. Comment that "late unsupported kind" cases are defensive (kind is immutable by the 03a trigger).
6. `admin-model-requests.controller.ts` staged-key cleanup: log a failed delete
   (`{ err, key }`, error level) instead of swallowing it; response unchanged.
7. Nit: object-product import order consistent with surrounding imports.

Kept as is: a request deleted between pre-read and lock answers the existing 409 REQUEST_TRANSITION
(changing it is a contract change). Real-DB proof of the deliver SQL belongs to c2's bounded DB suite.
