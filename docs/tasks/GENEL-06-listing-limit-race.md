# GENEL-06: the active listing limit holds under simultaneous requests

ClickUp: z8tj1j4xhh. Branch `fix/genel-ilan-siniri`, from `main` 0280d0af5. Status: implemented, waiting for review.
Requirement: FR-SUB-03.

## Goal

A store never gets more active listings than its plan allows by sending `POST /vendor/products/:id/activate` several times at
once, whoever sends them (the owner or members).

## Cause

`VendorProductsController.activate` asked `EntitlementsService.assertVendor` (which counts the active listings) and then updated
the product, with no lock and no transaction. Requests that count at the same moment all see the free place.

Reproduced on `main`: free plan (limit 10), 10 active, one switched off, two activations at once: both 201, 11 active. Limit 1,
five at once: 5 active.

## Decision

The pattern of `assertRoomCreate` and `assertDesignCreate`: a check that runs inside the caller's transaction, takes the lock and
holds it to commit. The lock is the store's row, through the existing `withVendorLock` (`billing/vendor-scan-credits.service.ts`),
which is also the row `switchVendorPlan` locks.

- `EntitlementsService.assertListingActivate(vendorId, productId, tx)` replaces `assertVendor`, whose only caller was `activate`.
  Under the lock it reads the plan, counts the store's **other** active listings and refuses when one more does not fit. Leaving
  the listing itself out of the count means that the same listing sent twice takes one place and both answers are 201.
- `activate` runs that check and the update to `ACTIVE` in one transaction. Every other check stays before it, in the same
  order. Nothing in the transaction leaves the database.
- An activation and a plan switch of one store queue up: the activation is checked against the plan that is committed.

Lock order: the store's row, then the product. It is the order of a store rename (a trigger on `vendor_profiles.company_name`
updates the store's products) and of the payment reservations. The plan switch locks no product, so it cannot form a cycle.

Known limit: starting a photo-to-model run (`photo-model/run-store.ts`, `enrolIn`, behind `PHOTO_MODEL_ENABLED`, off by default)
locks the product first and the store second. If it runs at the same instant as an activation of the **same** product, Postgres
ends one of the two and that request fails; nothing is stored wrongly. The rename already has this conflict with it on `main`.

## Other paths that make a listing ACTIVE or raise the count

The count is every product of the store with `status = ACTIVE` and no `deleted_at`; a taken-down listing keeps its place.

| Path                                                                                                                                   | Checks the limit                                                                            | Same race           |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------- |
| `POST /vendor/products/:id/activate` (web list and edit page; there is no bulk activation)                                             | yes                                                                                         | yes, fixed here     |
| Create and edit a listing, bundles and variants (`vendor-products.controller.ts`)                                                      | not needed: created as `DRAFT`, an edit cannot set the status, variants are not listings    | no                  |
| CSV import (`vendor/vendor-imports.service.ts`, `operations`)                                                                          | not needed: creates `DRAFT`, an update leaves the status                                    | no                  |
| Bulk stock update (`vendor/vendor-stock.controller.ts`)                                                                                | not needed: never writes the status                                                         | no                  |
| Admin take-down, restore, review (`admin/admin-products.controller.ts`)                                                                | not needed: only `taken_down_at` and moderation columns, the place was never given up       | no                  |
| Admin approve or reinstate a store, bind an owner (`admin/admin-vendors.controller.ts`)                                                | not needed: no product is written                                                           | no                  |
| Plan switch (`EntitlementsService.switchVendorPlan`)                                                                                   | no, on purpose: a smaller plan leaves the listings above it active and refuses the next one | no                  |
| Platform module templates (`config-lines/config-lines.service.ts`, `createTemplate`)                                                   | no: creates `ACTIVE` for the platform's own suspended store, admin or seed only             | not a store's limit |
| Catalogue importer in the worker: `catalog-import/apply.ts`, `attach.ts`, `bulk.ts`, `object.ts`, `surface.ts`, `live-mirror-write.ts` | no, on purpose: run by an operator for the importer's own stores (runbook CV2-05h)          | not a store's limit |
| `reactivate` of the importer (`catalog-import/rollback.ts`, `changeStatus`)                                                            | no, on purpose, same reason                                                                 | not a store's limit |
| Development seeds (`apps/api/prisma/seed`, `prisma/dev`)                                                                               | no                                                                                          | not in production   |

No scheduled job or queue consumer activates a listing.

## Files

- `apps/api/src/entitlements/entitlements.service.ts`
- `apps/api/src/catalog/vendor-products.controller.ts`
- Tests: `apps/api/test/vendor-listing-limit.e2e.ts` (new), `apps/api/src/entitlements/listing-limit.spec.ts` (new),
  `apps/api/src/catalog/vendor-products.controller.spec.ts`

## Acceptance criteria

1. Free plan, one free place, two simultaneous activations (owner and member): one 201, one 403, 10 active.
2. Limit 1, five at once: one 201, four 403, 1 active.
3. The refused answer is unchanged: 403 `QUOTA_EXCEEDED`, the same text, `details { action: 'listing.activate', used, limit }`
   with `used` counting the refused listing.
4. An active listing answers 201 as before, also in a store above its limit; the same listing sent several times at once takes
   one place.
5. A plan without a limit publishes every simultaneous request.
6. An activation sent during a plan switch is checked against the new plan; activations, plan switches and a rename together
   end without a server error.
7. No change to the schema, migrations, OpenAPI or `packages/api-client`.

## Not touched

The checks before activation, web and mobile, the importer, the platform templates, the monthly model request quota
(`vendor/vendor-model-requests.controller.ts` has a similar race, reported separately), vendor documents and appeals.
