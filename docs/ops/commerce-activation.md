# Physical-goods commerce activation

Keep `COMMERCE_ENABLED=off`. S8 develops with the iyzico marketplace sandbox. Production rejects an enabled flag at startup while this work is under development.

Before requesting live activation:

- Complete company incorporation and the live iyzico marketplace agreement.
- Complete legal review of withdrawal periods, settlement after delivery, return shipping and retention of order records after account erasure. Configure the approved time limits before activation.
- Keep `COMMERCE_AUTO_CONFIRM_HOURS=0` until the timing and a verified carrier delivery feed are approved. Drain and stop every worker replica before changing the setting.
- Keep `COMMERCE_SHIPMENT_TIMEOUT_HOURS=0` until the shipment deadline and marketplace refund reporting have been verified. Confirm lead times for made-to-order capacity before making those listings available. Disabling new bookings leaves scheduled refunds available for reconciliation.
- Keep `IYZICO_SANDBOX_PAYOUT_ENABLED=off` until item approval, disapproval and the corresponding report statuses are verified on the approved sandbox account. While checkout readiness remains available, disabling new payouts keeps existing dispatches and revocations eligible for reconciliation.
- Keep `IYZICO_SANDBOX_CLAIM_REFUNDS_ENABLED=off` until the approved sandbox account proves both full and partial refund reporting, order and claim finalization is reviewed, and partial settlement is compatible with subsequent refunds and payouts for the same checkout. The local handoff permits independently verified sibling refunds. The partially refunded order remains disputed pending an approved residual payout and commission policy. Disabling this setting stops new dispatch claims. Reporting can continue for recorded sends while checkout readiness is available.
- Set the approved new-buyer window and cumulative cap together using `COMMERCE_NEW_BUYER_AGE_HOURS` and `COMMERCE_NEW_BUYER_LIMIT_MINOR` (TRY kuruş). The local zero defaults disable the limit.
- Keep sandbox payout IBAN changes unavailable until a dedicated account proves complete submerchant detail, correlated update and confirmed readback for the supported legal types. Use only a controlled fixture recipient. Confirm payout routing and operations policy before allowing changes for accounts with payment history.
- Verify sandbox payment, hold, fulfillment, release, refund and dispute flows. Confirm the S5 display-only boundary on the cart and checkout paths.
- Confirm the commission base, rule precedence and rounding against the approved revenue model and marketplace contract, including tax, shipping, discounts and refunds. Require a fresh checkout for orders without a complete commission snapshot before accepting payment.
- Review a release change that lifts the production gate and explicitly approve enabling the flag. Use the normal `main` deployment process with a backup before any data migration.

## S8 acceptance evidence

The flag-off gate is exercised against the isolated API and by the ordinary and display-only product browser scenarios. The payment, shipment, payout, refund, and dispute scenarios use an injected fake iyzico provider. The [Appendix C acceptance](../tasks/SA-5-appendix-c-validation.md) records a withdrawal from shipment evidence through confirmed refund. [Payment reconciliation cases](../tasks/SA-2-iyzico-sandbox.md) and [sandbox IBAN changes](../tasks/SA-6-sandbox-payout-iban.md) describe the remaining provider proofs.

A real sandbox run requires the approved marketplace sandbox account and distinct HTTPS callback origin. A separate readiness change must bind each verified contract to that account before exposing hosted payment or bank changes. Keep the enabled flags out of the persistent S8 environment during local validation.
