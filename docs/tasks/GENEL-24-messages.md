# GENEL-24: messages are sent once, and a message that was not sent says so

ClickUp z8tj1j8tp8 and z8tj1j8tpq. Branch `fix/genel-mesajlar`, from `main` 88f79b133. Status: implemented, not merged. Bug fix, web only, no flag.

## Goal

A buyer who writes to a shop knows whether the message arrived, never sends it twice by accident, and can finish a question to several shops.

## Causes

1. **Question about a design:** the loop over the shops stops at the first error it does not know and forgets which shops already have the message.
   A shop that is closed or suspended answers 404, so the question could never be finished and every press sent the others another copy.
2. **Enter twice:** the send button is off while a message is on its way, but the Enter key does not go through the button.
3. **Silence:** the buyer's conversation has no error handling, and ignores `status: CLOSED`, `vendorAvailable` and `blockedByUser`, which the API sends.
   Without a connection the request does not fail either: it waits, and goes out later without a word. `/messages/new` ignores a failed product request.
4. **Width:** the message frame has no column width below `md`, so a long shop name makes the column wider than the phone.

## Decisions

1. **Shops of a design.** A 404 for a shop is skipped and named like the shops of CV2-05g F15 / S5. The same 404 comes when the *design* was deleted, so
   the page then asks for the design once more and says that instead. Any other error still stops the loop (CV2-05g, round 3), but the page now names the
   shops that have the message and those that do not, with the reason, and the button sends to the rest only. This holds as long as the page is open.
2. **One message while a send is running:** a guard in all three composers. The text cannot be changed until the answer is there, because an accepted
   message empties the box.
3. **A failed send** shows the reason (`role="alert"`) and keeps the text. Sending no longer waits for the connection to come back (`networkMode: 'always'`).
   A refusal also reads the conversation again, so that a closed one shows its state. A failed refresh no longer replaces an open conversation.
4. **Nobody can write here:** the buyer sees one line in the place of the `restricted` line, in the order in which the API refuses: shop not available,
   closed, restricted, blocked by the buyer. The box is not shown; a text that was already written stays readable, without a send button that works.
   `restricted` keeps its switched-off box (SA-6 and its test). The payment notice (SA-6) belongs to the box and goes with it.
   The vendor's composer, which is already switched off for a closed conversation, does the same for a restricted or blocked one.
5. **`/messages/new`:** a product that is not public, a deleted design and an address without either say so and link to the catalogue or the rooms.
   Any other failure offers another try.
6. **Another conversation starts empty.** Text, error and the running send belong to one conversation. Before, a text typed for one shop stood in the
   box of the next one.
7. **Width:** the frame's column is `minmax(0,1fr)`, long words break. The controls of both conversations are 44 px high on a phone.

## Files

`apps/web/src/messaging/{designInquiry,messaging.api,sendError}.ts`, `apps/web/src/pages/messages/{NewMessagePage,ThreadPage,MessagesPage}.tsx`,
`apps/web/src/vendor/components/VendorConversation.tsx`, `apps/web/src/pages/vendor/VendorInboxPage.tsx`, locales (`messages`, `vendorInbox`), tests.

## Acceptance

1. Two shops, one closed: the open one gets one message, the closed one is named, the buyer lands in the conversation.
2. Two shops, the second send fails: both are named with their state; pressing again sends one more request, to the second shop.
3. Enter twice, or Enter and the button, while the answer is slow: one message. Buyer, vendor and first question.
4. Offline or refused: a readable reason, and the text is still there.
5. Closed conversation, closed shop, blocked or restricted conversation: said in words, no way to write. Buyer and vendor.
6. A product that is not public: said in words, with a way on.
7. 390 px, a shop name of 48 letters and a word of 120: no sideways scroll, the send button is inside the screen. Buyer and vendor.

Tests: vitest next to the files, `apps/web/e2e/messages-send.spec.ts` (desktop and phone). `messaging.spec.ts` failed on `main` before it reached a
conversation (the first category has no children any more); its set-up now looks for the first leaf.

## Not touched

API, packages, migrations, OpenAPI, api-client, the phone app.

## Follow-ups

- **The answer got lost and the person sends again:** the message is stored twice. The browser cannot know it; this needs a request key in
  `POST /inquiries` and `POST /inquiries/:id/messages`, with a migration. Until then the page can name a shop under "not sent" that has the message.
- The web has no way to lift a block; only the phone app has.
