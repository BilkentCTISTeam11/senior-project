# S6 release billing rules

## Vendor catalogue

- Monthly TRY prices are 2,499 for Vendor Pro and 7,599 for Vendor Business. The previously approved annual multiplier is 10, giving 24,990 and 75,990 TRY. USD amounts stay as recorded.
- The catalogue supplies bootstrap values. A new forward data migration updates only the four existing canonical VENDOR rows and only the TRY price column. Preserve all previously applied SQL checksums.
- The authenticated vendor plan screen displays TRY and USD by period. An older/custom row without TRY pricing can still display USD. Public `GET /plans` remains END_USER-only. The applicant view remains price-free, and paid self-service remains disabled.

## Annual cancellation quote

- Preserve the existing USD quote contract. The amount covers each full, future UTC credit period in the subscription's term (the annual price divided by 12) and this month's unused PLAN credits (price × unused / (12 × monthly credits)), computed from the price and rounded once to cents. `perCreditE4` stays in the response for display only. Promo and add-on balances are excluded.
- Use the active subscription's recorded expiry. When an admin-assigned annual row has no expiry, use 12 months after its start, clamping leap day to February 28 when necessary. A future month qualifies only when both its UTC start and the next month's UTC start are inside the term. Exclude the current and any partial final month. At most 11 future months can be refunded in addition to the current month. Total refund is capped at the annual price.
- Take one timestamp under the existing per-user switch lock. Use that timestamp for the balance month and the quote. The same quote continues to be returned to the caller and recorded in the admin audit transaction. A repeated switch returns no additional quote. Monthly-plan behavior stays as before.
- There are no real payments. Subscription funding, invoicing and renewal are beyond this change. An annual row priced in USD remains a simulation of that plan's published terms.

## Chat provider budget

The selected chat mode retains the published credit charge. The owner approved ceilings of USD 0.01 Fast, 0.03 Automatic, 0.13 Balanced and 0.26 Strong. The turn ceiling covers routing, chat rounds, delegation and visual search. The monthly ceiling and the provider's exact per-call preflight continue to apply.

Automatic first chooses its plan-authorized tool tier using the existing router. It then chooses a model from that tier or a lower plan-authorized tier whose worst-case first reply fits the turn ceiling, using the same maximum input and output as the existing reservation. With the configured model defaults, that is Haiku. Tool permissions still follow the authorized tool tier. Emit the actual model tier and a localized notice if the budget lowered it. If the plan allows no affordable model, return the existing turn-limit error. Explicit modes retain their configured model and exact provider preflight.

## Acceptance

- New / existing databases converge on the four TRY values. Public traffic and applicants cannot obtain them. The authenticated vendor screen shows both currencies, including monthly and annual examples.
- Verify a mid-month annual cancellation, no remaining full month, a partial final month, leap-year clamping, missing recorded expiry, and the unchanged monthly refund example. API E2E exercises the returned quote and its audit record.
- Verify provider budget arithmetic and the first-call reservation against the selected model and representative request sizes once the cap policy is set.

## Pre-push API test compatibility

Six failures reproduced on unmodified main on the release host. Keep the real SSE test server, but close each response connection so teardown cannot leave an Undici connection eligible for reuse in the next test. Keep the solver differential tests on real worker threads. In source mode, start a CommonJS worker entry that registers tsx and then loads the TypeScript worker. The compiled JavaScript worker entry still takes precedence in the deployed API. Verify both affected suites and the worker launcher contract.

## S4 demo vendor compatibility

The panel demo store keeps its fixed plan. Both self-service and admin assignment reject changes
after locking the vendor row and before resolving the requested plan. Vendor plan details return
no cards or scan-credit balance for this store. Its overview skips the scan-credit lookup, and
the web plan route redirects to the vendor home. The mobile overview hides the plan and its
scan credits, and the admin detail offers assignment only when the vendor can change plans.
