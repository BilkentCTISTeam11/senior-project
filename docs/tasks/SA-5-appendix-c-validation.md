# SA-5 Appendix C integrated acceptance

Exercise a stocked order on the isolated S8 API with the fake marketplace provider. Start from a verified held order, use the actual seller shipment and photo endpoint, record buyer delivery confirmation, then open the order's withdrawal case. Record each participant's private photo and the seller's returned-goods inspection. Read each photo group as an authorized buyer through the same exact-order endpoints used for comparison. Confirm that the open dispute blocks seller payout. Read and accept the seller's full refund terms, prepare and schedule the authorized sandbox refund, and confirm only the exact provider Reporting receipt. Check that the order and case finish through their normal application paths while the sibling seller order and inventory remain unchanged.

Existing scenario tests cover the damage path, partial refund and sibling handoff. Add the alternate withdrawal path as a single acceptance case. Do not add live provider calls or a new monetary action. The decline path is verified separately in the buyer and seller browsers against the private recorded response and official dispute guidance. [Revenue model, Appendix C](https://docs.google.com/document/d/1FjME2ThJPoDIv1mwayX5gnY-bvfhIFD9/edit)

Directly cover the historical refund handoff's negative cases in the existing three-seller fixture. Temporarily perturb the plan completion timestamp and the prior claim outcome disposition in the isolated database. Assert that neither invalid state can book the overdue sibling, alter its stock, or add an operation. Restore the valid fixture and finish the original handoff.

## Validation

Independent architecture and test reviews accepted the scenario. API typecheck and focused lint passed. The final isolated run passed 95 API E2E tests, including the complete withdrawal scenario and separate assertions for both rejected handoffs. The withdrawal test verifies the refund receipt in buyer and vendor views and keeps the sibling order, base product inventory, variant inventory and all original reservations unchanged.

The final Chromium runs passed 32 mobile and desktop scenarios across shipping, withdrawal and damage cases, made-to-order consent, buyer messages, partner IBAN change, product eligibility and the flag-off product experience. The product eligibility test registered temporary users through the S8-only loopback API, with purchase UI responses injected by Playwright. Payment provider results in the acceptance suite use fixtures. The real iyzico sandbox and hosted callback remain pending.
