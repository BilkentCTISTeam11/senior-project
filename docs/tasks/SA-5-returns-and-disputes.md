# SA-5 returns and disputes

The owner’s revenue model, Article 7 and Appendix C, sets the in-app sequence for withdrawal and damage claims, evidence on both sides, a hold on seller funds during a dispute, seller inspection, and full or partial refund proposals. Made-to-order products require explicit consent before purchase. A defect claim remains distinct from withdrawal. Use the eight listed steps as the acceptance scenario. The production policy still requires the decisions in the commerce activation checklist. [Revenue model and Appendix C](https://docs.google.com/document/d/1FjME2ThJPoDIv1mwayX5gnY-bvfhIFD9/edit)

## Claim intake

The buyer opens an order-scoped case for damage, withdrawal, or non-receipt. Accept a structured reason and expected order revision. The opening step takes no free text or evidence. Evidence and communication belong to the next slice so their visibility and retention can be addressed separately. Receipt means that the case was recorded. It makes no decision about entitlement, time limits, fault, or a refund. All currently purchasable goods are tracked-stock standard goods. Made-to-order eligibility and consent must be implemented before those goods become purchasable.

Lock the buyer’s own order and check the submitted revision. Allow damage on a shipment-backed shipped, delivered, confirmed, refund-pending or refunded order. Allow withdrawal requests on paid fulfillment states and non-receipt on paid, shipped or refund-pending orders. An existing open case fences new requests. A prior full refund does not prevent a recorded damage claim for a previously shipped order. The order remains refunded in that case. For other eligible orders, move to DISPUTED and write the claim in the same transaction, using the same order lock as seller approval and refund dispatch. Existing in-flight money operations retain their reconciliation behavior. Claim intake neither dispatches nor promises a financial remedy.

Use an order-scoped idempotency key and match the original reason and revision to replay the same receipt. Do not increment the order revision for a replay. Enforce one open claim per order in the database. Scope the buyer and seller reads through live order ownership and the existing seller owner guard. Keep responses private and out of public order projections. The buyer order screen should show the open case and allow a submission only when the API advertises eligible reasons. Exercise ownership and tenant isolation, concurrent replay, mixed orders, denied states, post-refund damage and the seller payout fence.

### Intake validation

Independent architecture and implementation reviews accepted the change. The migration applied on `keyif_s8` and `keyif_s8_e2e`. The isolated PostgreSQL run passed 65 API tests. It exercised concurrent submission, exact replay after a later refund, buyer and seller access, mixed-order isolation, post-refund damage, and an authenticated claim winning the payout lock while the fake provider was reporting. API and web typechecks, OpenAPI contract and API client generation and build, and 128 focused unit tests passed. Eight Chromium scenarios passed across mobile and desktop with mocked APIs, including a lost claim response followed by recovery of the recorded case.

## Claim evidence photos

Both participants may append up to two submissions of one to three photos per claim. Approve seller writes only for the current store owner on an approved store. Keep seller reads consistent with order detail, including read-only access for suspended stores. Use exact order, claim and photo scope. A closed case rejects new submissions. Participants may read saved evidence and replay the original receipt after closure. Display which side submitted each batch without exposing user identities, filenames, request keys or image digests.

The existing order page presents open cases. Exact-case API reads continue to serve authorized evidence after closure, and a closed-case history view follows the resolution workflow. A suspended store owner can recover the saved receipt through the private read API. Upload and POST replay require an approved store.

Apply the shipment image format, size, decoder and metadata-stripping limits before opening a write transaction. Under the current actor, order and claim locks, recheck scope and closure, create the batch and photos atomically, and reserve a bounded slot for that side. Compare ordered input hashes for idempotency. Persist only normalized JPEG bytes behind bearer-authenticated, private, no-store photo reads. Warn both sides to keep addresses, labels and identity documents out of the frame. Confirm the retention and erasure policy before production use.

Add an evidence view to each participant's existing order case. Load private photos on demand, scope all requests to the original account and seller, and release temporary image URLs when the view closes. Exercise concurrency, scope, role changes, closure and retry behavior against isolated PostgreSQL and check mobile and desktop display.

### Evidence validation

Independent architecture and implementation reviews accepted the change. The migration applied on `keyif_s8` and `keyif_s8_e2e`. The isolated API run passed 68 tests, including idempotent concurrent writes, private access, limits, and rechecking the actor and claim after image decoding. The generated API client built successfully. The web run passed 23 focused unit tests and 10 Chromium scenarios across mobile and desktop, including a retried upload and release of the private preview URL.
