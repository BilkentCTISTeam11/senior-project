# GENEL-03: One product-less conversation per customer and vendor

ClickUp: z8tj1hf1ep. Branch `fix/genel-sohbet`, from `main` 858bc075f. Status: implemented, waiting for review.

## Goal

"Satıcılara sor" in a design's cost summary opens one conversation per vendor. Asking the same vendor again must continue
that conversation, so neither inbox fills with copies of the same customer.

## Cause

`MessagingService.openThread` (`POST /inquiries`) always created an `inquiry_threads` row; nothing looked for an open one.

## Decision (Ulaş)

- A product question keeps its own conversation.
- Design questions and general questions of one customer to one vendor share that pair's single product-less conversation.
- A closed conversation is not reopened by a new question; a new one is opened. (The vendor can close and reopen:
  `POST /vendor/inquiries/:id/close` and `/reopen`.)

Not decided, therefore unchanged: a second question about the same product still opens another conversation.

## Behaviour

`POST /inquiries` without `productId` joins the most recently active conversation of that customer and vendor that

1. has no product, is `OPEN`, is not restricted by the team and is not blocked by the customer;
2. was not opened by a Pro project quote request: `quote_request_id` is null **and** no `PROJECT_QUOTE` row in
   `vendor_request_events` points at it. Deleting a project sets `quote_request_id` to null, the event keeps the source.

Without such a conversation a new one is opened, as before. All checks before that point (vendor public, display-only,
inquiries switched off, design ownership) are the same for both.

| Side effect                           | New conversation   | Joined message                                                             |
| ------------------------------------- | ------------------ | -------------------------------------------------------------------------- |
| message, design snapshot              | written            | written, with this message's own snapshot                                  |
| `last_message_at`                     | set                | set                                                                        |
| `INQUIRY` interaction event           | written            | written, points at the joined conversation                                 |
| mail to the vendor                    | sent               | sent, links to the joined conversation                                     |
| `vendor_request_events` (PRO-V1-6 D9) | one row            | none: the meter counts new inquiry threads                                 |
| `professional` label (PRO-V1-6 D8)    | decided and frozen | not touched                                                                |
| `routed_at`, `vendor_note`            | empty              | not touched, as with a reply; unread and "awaiting reply" show the message |

Two readers of the old behaviour follow it:

- The admin abuse signal "wrote to N stores (7 days)" counts the stores the customer sent a message to in that time, not the
  conversations opened. Writing to the same stores again a week later counts again; many messages to one store are one store.
  A reply in an older conversation counts too. The thresholds are unchanged.
- The status badge of a request shows "new" before "routed" while there are unread messages, on web and mobile, so a new
  question in a handed-over conversation does not look handled. Once read it shows "routed" again. Filters and counts come
  from the server and do not use the badge.

Concurrency: a transaction-level advisory lock on customer + vendor (the pattern of `config-lines/platform-owner.ts`) makes
two simultaneous sends queue up, so the second one finds the first one's conversation. The found row is locked too, so a
close, restriction or block that commits first is respected.

Known limits:

- Hard-deleting a product sets `product_id` to null, and nothing else on the conversation names the product, so it cannot be told
  apart from a general one without a schema change. The app never does that: a vendor's delete is a soft delete, and the
  catalogue batch rollbacks keep a product that a conversation points at. Only the hand-run live-mirror rollback (or manual
  SQL) can. A later general question may then continue that conversation; it is the same customer and the same vendor, so
  nobody sees anything they could not see before.
- A product-less conversation does not close by itself, so it can last for years. Its professional label stays what it was
  when it opened, also when the customer becomes verified later or loses the badge, and the vendor's request meter counts
  the pair once until someone closes the conversation and a new one opens.
- Figures that count conversations by the day they opened do not see a joined question, and stay as they are: the admin
  totals, trend and per-product inquiries (`admin-insights.controller.ts`), "Bugünkü talepler" in the vendor's list, the
  answered inquiries in the vendor's analytics, and the vendor response time in the admin (first question and first answer of
  a conversation opened in the last 90 days).
- Existing duplicates stay. The most recently active open one is continued.
- The conversation keeps the name of the first attached design as its subject in the mobile list (existing rule).

## Files

- `apps/api/src/messaging/messaging.service.ts`: `openThread`.
- `apps/web/src/messaging/messaging.api.ts`: `useOpenThread` stores the returned conversation in the cache. Queries stay fresh
  for 30 s on web, so a conversation opened earlier was shown without the new message until the next poll. Mobile already
  does this.
- `apps/api/src/admin/admin-users.controller.ts`: the "wrote to N stores" signal.
- `apps/web/src/vendor/inbox.api.ts`, `apps/mobile/src/vendor/inbox.api.ts`: `badgeOf`.
- `apps/web/src/i18n/locales/{tr,en}.json`: `messages.designAttachedNote` no longer says that a conversation opens. The mobile
  files hold the same string, but no screen uses it.
- Tests: `apps/api/test/messaging.e2e.ts`, `apps/api/test/project-quote-requests.e2e.ts`, `apps/api/test/admin-users.e2e.ts`,
  `apps/web/src/messaging/messaging.api.test.tsx`, `apps/web/src/vendor/inbox.api.test.ts`,
  `apps/mobile/src/__tests__/vendorInboxApi.test.tsx`.

## Acceptance criteria

1. Two identical design questions return the same conversation id; both sides list one conversation with both messages, each
   with its design snapshot.
2. A general question joins the design conversation of that vendor and the other way round; another vendor and another customer
   are separate.
3. A product question opens its own conversation and is never joined by a product-less question.
4. Closed, restricted, blocked and quote-request conversations (also after the project is deleted) never receive the message; a
   new conversation is opened.
5. A joined message updates unread counts, `lastMessageAt` and the vendor's inbox, sends the mail and writes the interaction
   event; it adds no request event and changes neither the professional label nor `routedAt`.
6. Simultaneous sends leave one conversation holding every message.
7. After sending, web and mobile show the joined conversation with the new message, also when it was already cached.
8. No change to the schema, OpenAPI or `packages/api-client`.
9. Writing to the same stores again raises the admin's 7-day signal although the conversations are older; a back-and-forth with
   one store counts as one.
10. A handed-over conversation with an unread question shows "new" in the vendor's lists.

## Found while testing: product page wider than the phone

`e2e/messaging.spec.ts` could not press "Satıcıya sor" on a phone. The one-column grid of `ProductPage.tsx` had no
`minmax(0, …)` track, so a long store name stretched the page past the screen and moved the fixed action bar off its
visible place. The phone layout now uses `grid-cols-1`. The spec also assigns its new store a plan that may publish (S6).

## Not touched

`quote-requests.service.ts`, replies, product conversations, the block and restrict rules, existing rows, sending and
reading messages on mobile.
