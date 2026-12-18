# SA-1 — Cart, vendor orders, and the commerce flag

S8 handoff task `z8tj1j71zz`. The independent architecture review approved the design with changes. This revision incorporates its requirements for account erasure, flag evaluation, cart serialization, variant eligibility, and dispute transitions.

## Baseline and scope

Verified GitHub `main` at `f58bbcf38`. S5 (`b47b96c47`, PR #220) and S6 (`2d6a99ab2`, PR #224) are ancestors. S5 defines `isDisplayOnly`, `isPurchasable`, `assertPurchasable` and `DISPLAY_ONLY_PRODUCT_SELECT` in `apps/api/src/catalog/display-only.ts`. The rule covers the Açık Katalog vendor slug, a restricted source on the product, and a restricted source inherited through its attached model. The shared restricted-source list currently contains `abo`. `catalog/public-where.ts` already defines listing and vendor visibility, and `catalog/price-indicative.ts` identifies importer estimates. The product schema stores a decimal price, currency and stock. Variant rows store a price delta, availability and independent stock. S6's `PAYMENTS_ENABLED` governs subscription checkout and remains independent.

SA-1 adds persistent carts, atomic order creation split by vendor, and a state transition contract. SA-3 follows with commission configuration and snapshots. SA-2 connects the iyzico sandbox, and SA-4–6 connect shipment, returns, disputes and fraud checks. SA-1 stores order totals in TRY and creates unpaid orders. It collects no payment or delivery details. The S8 release gate remains off.

## Flag and entry points

- `COMMERCE_ENABLED` is a server-side `on`/`off` enum and defaults to `off`. Invalid values fail startup validation. Production startup refuses `on` during S8 development. `.env.example` and an operator document under `docs/` record the release prerequisites from the handoff: company incorporation, live iyzico marketplace agreement, and legal review of withdrawal, held funds and return shipping. Lifting the production startup check requires a separately reviewed release change.
- Register the commerce HTTP module only when the validated flag is on. Disabled routes are absent before authentication, role/tenant guards and DTO validation, so requests with or without a token receive the same 404. Build the typed OpenAPI contract with an isolated, explicitly enabled document-generation configuration. The running app's OpenAPI follows actual route registration.
- Expose `commerceAvailable` and `commerceVariantIds` only for eligible product detail when the API enables commerce. `commerceVariantIds` lists the eligible variants and is empty for a non-variant product. In enabled development, eligible product details offer `Sepete ekle` and require an eligible selection for variant products. `Satın al` remains absent until a payment flow can take the buyer through checkout. The current inquiry actions stay as they are.

## Eligibility and pricing

- Use a shared commerce service for eligibility on product detail, cart additions/quantity changes, and order creation. At both write boundaries load S5 provenance and call `assertPurchasable`. All S5 branches return `409 PRODUCT_DISPLAY_ONLY` and take precedence over other eligibility failures. Revalidate on every new checkout; a cart created before a takedown or provenance change cannot bypass the rule. A stale line may still be removed.
- Apply existing public product/vendor visibility, exclude demo vendors in every environment, and require a `CommerceApproval` for the listing and current vendor. Existing rows start ineligible. An approval requires verified commercial rights and a vendor sale price. Block importer-managed vendors and listings with provenance on the product, attached model, imported family, model assets, or images and textures. Conversion of imported stock requires a separate rights decision. The test fixtures enroll controlled products. Vendor onboarding and approval management follow separately.
- Start with fixed-price, commercially authorized TRY products sold per piece and backed by tracked stock. Defer area/volume prices, stretch pricing, bundles, configured/modular products and untracked/made-to-order stock until their quantity, pricing or consent rules exist. Treat zero stock and an unavailable variant as ineligible. Require a variant for variant products and verify it belongs to the listing. Read price from the product plus its selected variant's delta and reject nonpositive results. Use exact decimal conversion to integer kuruş and serialize monetary values as base-10 minor-unit strings. The client supplies only identities, desired quantities and a cart revision.

## Persistence and API

Add a Prisma migration for carts, their lines, checkouts, orders, order lines, commerce approvals, and append-only order events. Enforce one cart per customer, one cart line per selection even when the listing has no variants, one checkout key per buyer, and one order per vendor per checkout. Enforce positive bounded quantities and exact line totals. Line identifiers are catalog snapshots, including in the cart so a physically removed item remains removable. Account erasure cascades carts and nulls the buyer reference on orders/checkouts. Vendor deletion nulls the order vendor reference. Keep historical order snapshots and use actor roles in events without raw personal actor IDs. Store no buyer address, contact or payment instrument snapshot. Order retention policy must be reviewed before live activation.

| Route under `/api/v1/commerce` | Contract |
| --- | --- |
| `GET /cart` | Return the customer's cart, current per-line availability, server prices and a quote token for a valid cart. The first read performs no writes. |
| `PUT /cart/lines` | Upsert a line to the desired quantity using the current cart revision, product ID and optional variant ID. Return the updated cart. |
| `DELETE /cart/lines/:id` | Remove the customer's line using the current cart revision, including a line that has become ineligible. Repeated removal is safe. |
| `POST /checkouts` | Accept a cart revision, quote token and required `Idempotency-Key`. Create one unpaid order per vendor and return that checkout with its orders. |
| `GET /orders` and `GET /orders/:id` | Return paginated summaries or full immutable line snapshots scoped to the authenticated buyer. Unknown and other buyers' orders return 404. |

All routes use existing authentication and `CustomerOnly`, with existing host/surface controls and bounded request sizes, pagination, quantity and line count. No caller can supply a buyer or vendor ID or a transition. Vendor workflows join the existing partner tenant guards in later slices. Public product detail continues to use the S5 `displayOnly` field.

Checkout is a single serializable database transaction with bounded retries on serialization failures. Cart mutations use the same isolation and lock the cart row on upsert. The service checks the checkout key under that lock before testing revision freshness. An exact retry returns the original order set, and changed input with the same key returns a conflict. Cart reads use a stable database snapshot. Sign the quote with a versioned, domain-separated HMAC over the buyer, revision, currency and ordered list of product/variant/vendor identities, quantities and unit amounts. Checkout rereads stock, provenance, visibility and pricing. A changed quote returns a conflict with refreshed pricing. Any failed line or order insert rolls back the checkout and preserves the cart. Success clears the cart and advances its revision in the same transaction. SA-1 creates unpaid orders without inventory mutations. SA-2 must add atomic reservation and a retry/release policy before attempting any payment.

## Order states and authority

| From | Allowed next | Authoritative event |
| --- | --- | --- |
| `CREATED` | `PAID_HELD`, `CANCELLED` | Verified provider hold or unpaid cancellation |
| `PAID_HELD` | `SHIPPED`, `DISPUTED`, `REFUNDED` | Shipment evidence, dispute opened or provider refund confirmed |
| `SHIPPED` | `DELIVERED`, `DISPUTED`, `REFUNDED` | Delivery evidence, dispute opened or provider refund confirmed |
| `DELIVERED` | `CONFIRMED`, `DISPUTED`, `REFUNDED` | Buyer or permitted timeout confirmation, dispute opened or provider refund confirmed |
| `CONFIRMED` | `DISPUTED`, `REFUNDED` | Post-confirmation claim or provider refund confirmed, per SA-5 policy |
| `DISPUTED` | Prior state, `REFUNDED` | Authorized resolution restores the verified state preceding the dispute, or the provider confirms the refund |
| `CANCELLED`, `REFUNDED` | — | Terminal for fulfillment |

Enforce transitions through a compare-and-set on the monotonic order revision and write its sequenced event in the same transaction. Record a creation event at sequence zero, and a reason and source on each event. SA-1 exposes creation and reads. Internal callers that can verify the evidence and authority arrive in SA-2/4/5. `PAID_HELD` requires verified provider evidence for funds on hold. Paid fulfillment cancellation is recorded as a reason and only becomes `REFUNDED` after provider confirmation. `CONFIRMED` describes fulfillment. Payout settlement is a separate provider fact. An open dispute blocks release while funds are held. SA-5 defines claims after payout. Transfer, refund, cancellation and timeout side effects each need their own idempotency before those paths ship.

## Acceptance and review points

- **Flag off, API and web/mobile regression:** every listed HTTP verb/path gets 404 for guests, customers and other roles, including malformed IDs/bodies handled by route DTOs. Assert commerce is absent from the running OpenAPI. On ordinary products, the Turkish `Satıcıya yaz` action still opens an inquiry successfully in the existing path. On display-only products, the S5 label and inquiry block remain in effect. Check mobile and desktop web, plus the native mobile component tests. No cart/purchase controls appear when disabled or when older API responses omit `commerceAvailable`.
- **Flag on, API e2e:** use verified fixtures for two vendors. Direct attempts to add an ABO vendor product, an ABO source anchor under a different vendor, an attached ABO sibling, or other imported/licensed inventory fail. A previously eligible line whose rights/provenance or availability changes is blocked at checkout and can be removed. Cover missing, foreign and unavailable variants, zero stock and price changes; guard cart and order ownership for guests, vendor/admin tokens and other buyers. Assert two vendor orders, exact totals, snapshot stability, no partial writes, one result under identical retries, rejection of conflicting key reuse and stale cart revisions, and event atomicity under concurrent transitions.
- **Enabled client check:** eligible fixed-price fixtures can be added from product detail; blocked products never show the affordance. Guard rails remain server-side for manipulated requests.
- **Isolated validation:** fast-forward the S8 branch to the verified baseline before implementing. Isolate dev/e2e on `keyif_s8`/`keyif_s8_e2e`, API 3208/3258, web 5308/5358, Valkey DB 14 and bucket `keyif-s8`. Check the effective connection targets before any migration, seed or E2E. Use `flock /tmp/renoda-heavy.lock` for typecheck, tests, E2E and build, `NODE_OPTIONS=--max-old-space-size=3072`, Vitest `--maxWorkers=2` and Playwright `--workers=1`. Run lint, typecheck, focused unit/API E2E and web E2E before the implementation review checkpoint.

## Validation

- Independent architecture review approved with changes. Independent implementation review approved after strict request validation and test isolation fixes. Added a deletion check for retained order history.
- Applied all 121 migrations to `keyif_s8` and `keyif_s8_e2e`. Bootstrapped only the E2E plan catalog. Verified Valkey DB 14 and the `keyif-s8` bucket. The temporary E2E API and web processes were stopped after validation.
- Workspace typecheck and root lint passed. API compile, OpenAPI export, client type generation and final API typecheck passed.
- Targeted checks passed: 58 API unit tests, 11 API E2E tests (SA-1 and S5), 15 native product-screen tests, and 6 Chromium Playwright tests across mobile and desktop. The browser suite combines the real isolated API for sign-in with mocked product/cart responses. The API E2E suite uses the real isolated Postgres database for cart, order and account deletion checks.
- The full S8 sandbox payment and Ek C scenarios follow the corresponding integrations.
