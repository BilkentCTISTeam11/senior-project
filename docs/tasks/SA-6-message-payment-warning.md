# SA-6 off-platform payment warning in buyer messages

Place a short safety notice near the buyer's message composer in both new product/design inquiries and existing customer threads. Show it when the authenticated buyer's existing commerce readiness endpoint returns true. A disabled commerce feature, an unavailable payment service, or an unavailable readiness response leaves the current inquiry and thread UI in place. Vendor composers are outside the buyer warning. The notice asks buyers to use the in-app checkout for eligible products and avoid sending card details, passwords or verification codes in messages. It does not promise universal checkout availability or mention escrow or rights.

Use the existing buyer-scoped request and read cache for readiness. Keep sending, reporting, moderation and message storage unchanged. Do not derive the warning from message text or send it as a message. Verify the new and existing customer entry points, checkout ready, disabled and error responses, shared composer behavior, and account scoping.

## Validation

Independent architecture and implementation reviews accepted the change. Web typecheck and focused lint passed. Sixteen messaging unit tests and two Chromium scenarios passed. The browser test opens both buyer composers and checks that a restricted thread and a checkout readiness 404 leave the notice hidden.
