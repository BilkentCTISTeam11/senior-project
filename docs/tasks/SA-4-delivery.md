# SA-4 delivery and payout

SA-4 starts from a provider-verified held order. It adds vendor dispatch evidence, delivery and buyer confirmation, conservative configurable timers, and durable integration points for a payout or a non-shipment refund. Keep these operations behind `COMMERCE_ENABLED`. Legal and account activation decisions remain in the commerce activation checklist. Delivery timers must not replace proof of delivery or independent provider evidence. Disputes must fence payout operations. [S8 activation checklist](../ops/commerce-activation.md)

## Vendor dispatch evidence

An approved store owner submits a tracking number, one to three shipment photos, expected order revision and an idempotency key through the vendor order API. The authenticated buyer and eligible vendor owner can read evidence on their own order. Use direct authenticated, private, no-store photo reads. Do not expose evidence in catalog, search or public asset storage. Accept JPEG, PNG or WebP with bounded input size and pixels, normalize each image through the shared decoder mutex, and encode sanitized JPEG without source filenames, EXIF or GPS data. Limit each stored JPEG to 512 KiB. This slice stores evidence in separate Postgres rows so images, shipment metadata and the order transition commit together. Read projections select only metadata until an individual photo is requested.

Fence vendor status, ownership, order state and revision. Create one immutable shipment record and transition `PAID_HELD` to `SHIPPED` using the existing state transition primitive in the same transaction. Scope replays to the order's idempotency key and upload fingerprint. Reject changed payloads, unpaid orders and unrelated storefronts. Keep real payment, delivery confirmation, timeout and payout actions outside this shipment slice. Exercise positive and unauthorized paths, rejected images, concurrent replay, flag off and sibling orders for a mixed checkout.

Vendor instructions must ask for photos of the packaged item and exclude visible addresses or shipping labels. Metadata stripping cannot remove information photographed in the image. Retention and erasure handling for shipment evidence require a decision before production use. Browser shipment controls are a separate web slice.

### API validation

Independent architecture and code reviews accepted the shipment evidence slice. Prisma validation and migration succeeded on `keyif_s8` and `keyif_s8_e2e`. The isolated commerce API run passed 45 tests across nine files, including upload rejection, concurrent replay, owner and buyer access, metadata removal, mixed checkout isolation and flag-off routes. API typechecking, OpenAPI export, and API client generation and build succeeded.

## Shipment in the order screens

Show the dispatch form to an approved vendor owner on a held order. Require a tracking number and one to three photos. Explain supported formats, size and visible-address restrictions in Turkish and English. Reuse the current order revision and retain the idempotency key for an unchanged retry. Refresh the order after an ambiguous result or completed upload. Show tracking details per order on vendor detail and buyer checkout so sellers in a split checkout remain distinct. Read photos through the scoped bearer client on demand. Keep bytes and object URLs local to the mounted view and revoke URLs when the view closes. Keep photo requests cancellable and bind refreshes and retries to the original principal and tenant. Browser coverage should exercise upload, resulting status, and authenticated evidence reads.

This slice exercises shipment recording with sandbox fixtures. A production shipping workflow still requires durable delivery-address capture, minimum disclosure to the fulfilling seller and a retention policy, as recorded in SA-2. [SA-2 payment and billing design](SA-2-iyzico-sandbox.md)

### Web validation

Independent architecture and code reviews accepted the web slice. Four Playwright cases passed across mobile and desktop Chromium with a mocked API. They cover the original submission key and revision after a dropped response, per-order shipment evidence in a split checkout, bearer-authenticated on-demand photo loading, and preview URL revocation. Web typechecking and 23 focused API-client and localization unit tests passed.

## Explicit buyer confirmation

The buyer confirms physical receipt on an individual shipped or delivered order from checkout detail. Shipment tracking and photos alone establish dispatch. An authenticated buyer statement supplies evidence of receipt for a shipped order, so one transaction appends a buyer-sourced `DELIVERED` event and a buyer-sourced `CONFIRMED` event. When there is already a `DELIVERED` event, append only `CONFIRMED`. The API verifies ownership, recorded shipment, current eligible state and expected revision under the order row lock. An open dispute, cancellation, refund or receipt with a stale revision prevents a new confirmation.

The confirmation is a single operation per order. Record and retrieve the original durable receipt from the state event, with reason distinguishing a confirmation submitted from `SHIPPED` versus `DELIVERED`. Return the same historical receipt to a repeat of the original revision, including after a later state change. The checkout read is authoritative for the current state. A valid request cannot confirm other orders in a split checkout. The route has no payment-provider dependency and schedules no payment or timeout work.

Expose the state revision on buyer order detail and require an explicit receipt prompt before submitting. Scope requests and refreshes to the signed-in buyer, fence the form by order and revision, and refresh the checkout after an ambiguous response. Use localized copy asking the buyer to confirm only once the package has arrived. Verify tenant access, pre-shipment and dispute refusal, both eligible transitions, concurrent replay and per-order behavior in API and browser coverage.

### Buyer confirmation validation

Independent architecture and code reviews accepted the implementation. The isolated API run passed 48 tests across nine files. The new scenarios cover both eligible transitions, concurrent retries, historical replay during a later dispute, ownership, split checkout isolation and refusal of stale or unsupported states. Six mocked-API Playwright scenarios passed on mobile and desktop Chromium, including the explicit confirmation prompt, denial of cross-order effects, a dropped reply and a separate payment-status outage. API typechecking and OpenAPI export, API client generation and build succeeded. There is no schema migration for this slice.

## Automatic confirmation after verified delivery

Add `COMMERCE_AUTO_CONFIRM_HOURS`, an integer count of elapsed hours from verified delivery. The default `0` disables this worker. Keep the value at `0` in the checked-in example and leave the worktree configuration untouched. A configured delay applies to still-pending deliveries, measured from their durable event timestamp. Lowering it is a policy change because that can make already-pending orders eligible sooner. No production timing is selected in this slice.

Use the database UTC clock and select only current `DELIVERED` orders with a recorded shipment, linked buyer and seller, and a provider-sourced `DELIVERED` event at the current order revision with reason `carrier-delivery-verified`. Evidence must be recorded at or after dispatch. This leaves dispatch-only and manually asserted delivery outside the timer. A dispute or later restoration event invalidates that evidence as a timer anchor and leaves the explicit buyer path available where eligible. A future verified carrier intake must authenticate and deduplicate delivery signals, bind each signal to exactly one immutable shipment, and timestamp intake locally in UTC, independent of the carrier's reported date.

Process bounded batches of candidate orders using `FOR UPDATE OF commerce_order SKIP LOCKED` and the existing state transition primitive. With the order lock held, append one `CONFIRMED` event with source `SYSTEM` and a distinct reason. The state and evidence predicate contains the revision, so concurrent worker instances, explicit buyer confirmation and dispute transitions arbitrate at the same row. No refund, inventory, or payout side effects run here. Test the delay boundary, disabled behavior, dispatch without delivery evidence, vendor-only and disputed deliveries, missing shipment, duplicate work, and mixed orders.

Use one delay across worker replicas. Stop and drain all running workers before changing the delay or disabling it, so an older process cannot apply its prior setting. Evaluate the candidate query with realistic row counts before activation and add an index for current delivered orders if the query plan warrants it.

### Automatic confirmation validation

Independent architecture and code reviews accepted the worker. The isolated PostgreSQL API run passed 50 tests across nine files. The added worker scenarios verified the disabled setting, elapsed and unelapsed delays, evidence provenance and chronology, dispatch-only and disputed orders, dispute restoration, concurrent workers and an explicit buyer race. The focused configuration and commerce unit run passed 90 tests. API typechecking and repository lint passed. Tests use simulated delivery events. This slice has no carrier connection and no schema migration.
