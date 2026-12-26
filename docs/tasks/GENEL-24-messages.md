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
   the page then asks for the design once more and says that instead. If that read fails too, the 404 shops count as not sent and can be tried
   again. Without a connection the read fails at once, and who has the message is noted before it. Any other error still stops the loop (CV2-05g, round 3), but the page now names the
   shops that have the message, the one that may have it (decision 8) and those that do not, with the reason, and the button sends to the rest only.
   This holds as long as the page is open. Who leaves it during the loop stays where they are and is told by a toast who has the message; the loop
   ends when the signed-in person changes. The text of a first question is not kept after leaving.
2. **One message while a send is running:** a guard in all three composers. The text cannot be changed until the answer is there, because an accepted
   message empties the box. Quick replies, the design chips and the attach button are off for the same time.
3. **A failed send** shows the reason (`role="alert"`) and keeps the text. Sending no longer waits for the connection to come back (`networkMode: 'always'`).
   A refusal also reads the conversation again, so that a closed one shows its state. A failed refresh no longer replaces an open conversation.
4. **Nobody can write here:** the buyer sees one line in the place of the `restricted` line, in the order in which the API refuses: shop not available,
   closed, restricted, blocked by the buyer. The box is not shown; a text that was already written stays readable, without a send button that works.
   `restricted` keeps its switched-off box (SA-6 and its test). The payment notice (SA-6) belongs to the box and goes with it.
   The vendor's composer, which is already switched off for a closed conversation, does the same for a restricted or blocked one.
5. **`/messages/new`:** a product that is not public, a deleted design and an address without either say so and link to the catalogue or the rooms.
   Any other failure offers another try.
6. **An unsent text belongs to its conversation** (`useComposer.ts`): text, attached design, error and the running send are kept per conversation
   while the app is open, in memory only. They are there again on return, never in another conversation, and go after a successful send and when the
   signed-in person changes or signs out. A send that fails after the person left tells them with a toast that names the other side; it goes
   when that conversation is opened. The vendor portal shows toasts now, so its locations page says "saved" only after the answers.
   Nothing of one person is read or cached after another one signed in. Before, a text typed for one shop stood in the box of the next one.
7. **Width:** the frame's column is `minmax(0,1fr)`, long words break. The controls of both conversations are 44 px high on a phone.
8. **No answer is not "not sent".** Without an answer, or after a 5xx, the message may be stored. An open conversation is read again: a new own
   message with the same text and design counts as this one. Otherwise, and on `/messages/new`, the page says that it does not know and asks to look
   before sending again; `/messages/new` links to the messages in a new tab, because leaving would drop the text and the list.
9. **The vendor portal says "siz":** its sentences are under `vendorInbox`.

## Files

`apps/web/src/messaging/{designInquiry,messaging.api,sendError,useComposer}.ts`, `apps/web/src/pages/messages/{NewMessagePage,ThreadPage,MessagesPage}.tsx`,
`apps/web/src/vendor/components/VendorConversation.tsx`, `apps/web/src/pages/vendor/VendorInboxPage.tsx`, `apps/web/src/layouts/VendorLayout.tsx`, `apps/web/src/components/ui/Toast.tsx`, locales (`messages`, `vendorInbox`), tests.

## Acceptance

1. Two shops, one closed: the open one gets one message, the closed one is named, the buyer lands in the conversation.
2. Two shops, the second send fails: both are named with their state; pressing again sends one more request, to the second shop.
3. Enter twice, or Enter and the button, while the answer is slow: one message. Buyer, vendor and first question.
4. Offline or refused: a readable reason, and the text is still there.
5. Closed conversation, closed shop, blocked or restricted conversation: said in words, no way to write. Buyer and vendor.
6. A product that is not public: said in words, with a way on.
7. Leaving a conversation while its message fails: the person is told, and finds the text there and nowhere else.
8. One shop closed and then no connection: the page answers and can send to the rest later.
9. 390 px, a shop name of 48 letters and a word of 120: no sideways scroll, the send button is inside the screen. Buyer and vendor.

Tests: vitest next to the files, `apps/web/e2e/messages-send.spec.ts` (desktop and phone). `messaging.spec.ts` failed on `main` before it reached a
conversation (the first category has no children any more); its set-up now looks for the first leaf.

## Not touched

API, packages, migrations, OpenAPI, api-client, the phone app.

## Follow-ups

- **The answer got lost and the person sends again:** the message is stored twice. On `/messages/new` the browser cannot know it; this needs a request key in
  `POST /inquiries` and `POST /inquiries/:id/messages`, with a migration. Until then the page says that it does not know (decision 8).
- The web has no way to lift a block; only the phone app has.
