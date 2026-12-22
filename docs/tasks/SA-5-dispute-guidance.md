# SA-5 guidance after a declined refund proposal

Appendix C's final step points participants to the consumer dispute process if they cannot agree. In the existing open case view, show both the buyer and the seller the official Ministry of Trade guidance after the buyer's persisted decision is DECLINED. Use the existing trusted decision receipt and the open-case view's owner and tenant scopes. Render no guidance for an accepted or pending proposal. [Revenue model, Appendix C](https://docs.google.com/document/d/1FjME2ThJPoDIv1mwayX5gnY-bvfhIFD9/edit)

The Turkish and English text says the proposal was declined and points to Ministry guidance on next steps, including the Consumer Arbitration Committees. Use a fixed government URL, isolate the external navigation, and send no referrer or case data. Present no specific threshold, eligibility determination, duration or legal advice. The product does not submit an application. This read-only step leaves the dispute, evidence, stock and funds untouched. [Ministry of Trade guidance](https://ticaret.gov.tr/tuketici/tuketici-hakem-heyetleri/tuketici-hakem-heyetlerine-iliskin-bilgilendirme-metni)

Verify the buyer and seller views show it only after recorded decline and exercise the existing accepted outcome, seller readback and scoped data regressions.

## Validation

Independent architecture and implementation reviews accepted the change. Web typecheck and focused lint passed. The final isolated Chromium run passed 24 mobile and desktop scenarios. It exercised a seller seeing the link after buyer decline, a buyer losing access to the receipt on refresh, and the absence of guidance from accepted proposals.
