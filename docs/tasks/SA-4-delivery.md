# SA-4 delivery and payout

SA-4 starts from a provider-verified held order. It adds vendor dispatch evidence, delivery and buyer confirmation, conservative configurable timers, and durable integration points for a payout or a non-shipment refund. Keep these operations behind `COMMERCE_ENABLED`. Legal and account activation decisions remain in the commerce activation checklist. Delivery timers must not replace proof of delivery or independent provider evidence. Disputes must fence payout operations. [S8 activation checklist](../ops/commerce-activation.md)

## Vendor dispatch evidence

An approved store owner submits a tracking number, one to three shipment photos, expected order revision and an idempotency key through the vendor order API. The authenticated buyer and eligible vendor owner can read evidence on their own order. Use direct authenticated, private, no-store photo reads. Do not expose evidence in catalog, search or public asset storage. Accept JPEG, PNG or WebP with bounded input size and pixels, normalize each image through the shared decoder mutex, and encode sanitized JPEG without source filenames, EXIF or GPS data. Limit each stored JPEG to 512 KiB. This slice stores evidence in separate Postgres rows so images, shipment metadata and the order transition commit together. Read projections select only metadata until an individual photo is requested.

Fence vendor status, ownership, order state and revision. Create one immutable shipment record and transition `PAID_HELD` to `SHIPPED` using the existing state transition primitive in the same transaction. Scope replays to the order's idempotency key and upload fingerprint. Reject changed payloads, unpaid orders and unrelated storefronts. Keep real payment, delivery confirmation, timeout and payout actions outside this shipment slice. Exercise positive and unauthorized paths, rejected images, concurrent replay, flag off and sibling orders for a mixed checkout.

Vendor instructions must ask for photos of the packaged item and exclude visible addresses or shipping labels. Metadata stripping cannot remove information photographed in the image. Retention and erasure handling for shipment evidence require a decision before production use. Browser shipment controls are a separate web slice.

### API validation

Independent architecture and code reviews accepted the shipment evidence slice. Prisma validation and migration succeeded on `keyif_s8` and `keyif_s8_e2e`. The isolated commerce API run passed 45 tests across nine files, including upload rejection, concurrent replay, owner and buyer access, metadata removal, mixed checkout isolation and flag-off routes. API typechecking, OpenAPI export, and API client generation and build succeeded.
