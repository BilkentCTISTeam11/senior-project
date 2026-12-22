# OC-37: the vendor always knows where the model is

Branch `feature/oc37-vendor-model-journey` from 212b7e38e, 2026-12-22. Nothing here is deployed.

## Progress

- [x] A spec, architect review (12 findings, 5 blockers; all taken)
- [x] B list endpoint, "Modellerim" on the phone
- [x] C model screen on the phone
- [x] D web panel
- [x] E e-mail
- [x] F capture overlay
- [ ] G small fixes
- [ ] code review, API/security review

## 1. The gap (checked at 212b7e38e)

| Vendor's question | Today |
|---|---|
| Where is my model? | Only on the guided capture screen (`guided-open-runs`, the five newest uploads of this phone, 15 s poll) |
| It is finished: who tells me? | Nobody. No push, no mail, no inbox entry. `messaging/vendor-inbox` holds customer conversations only. `MailService` (Resend) already mails vendors about account decisions |
| Can I turn it? | Only in the panel web page, below the photo, consent and size cards |
| Can I say what is wrong? | Same page. A DETAILED run takes exactly one sentence, no mark (the API answers 400 `CORRECTION_DETAILED_TEXT_ONLY`); marking exists for FAST runs only |
| Is it under my product? | The product page links to "Fotoğraflardan model" without a state; the product list says nothing |

## 2. Journey

shoot → upload → start (credits shown) → **leave the app** → working → told → look at it, turned by hand → "looks right" (accept
step, our review, on the product) or "something is wrong" (a sentence, a new version, same loop).

One state per product, derived **on the server** from the projection the model page uses, so phone, web and mail agree:

| State | From | Vendor's next step |
|---|---|---|
| `WORKING` | a round is under way or waits its turn (elapsed time shown) | nothing; may close the app |
| `PAUSED` | `WAITING_BUDGET` | nothing; continues by itself (`resumeAt`) |
| `QUESTION` | the run itself waits for an answer (`WAITING_ANSWER`; rare) | answer |
| `READY` | READY; or ACCEPTED whose model was turned down, not processed, or is gone. `reason` says which, or that the last round failed; `openQuestions` counts a FAST model's questions (optional) | look, accept or correct |
| `IN_REVIEW` | a version's asset is on its way to or in our review (`hasAssetInReview`) | nothing |
| `APPROVED` | the asset is VALIDATED, or the run ended with `MODEL_APPROVED` | nothing; it is on the product |
| `FAILED` | FAILED | read why, start again |
| `ENDED` | cancelled, expired | start again if wanted |

No separate "waiting in the queue": the row's `PENDING` also stands between two steps, and the vendor's next step is the same.
Projection fix (web page too): the turn-down of version 1 is no longer shown as the reason of a version 2 made after it.

## 3. B: list endpoint and "Modellerim"

`GET /api/v1/vendor/photo-models?page=1&pageSize=20` or `?productIds=a,b`. Guards as the product route (`VENDOR_USER`, approved
vendor, `assertOpen('read')`); 60 a minute per account. `pageSize` 1-50; at most 50 `productIds`, all answered on one page; a foreign
id gives no row.

`{ items: [{ productId, productName, runId, engine, state, step, reason, openQuestions, roundStartedAt, resumeAt, finishedAt, expiresAt, versionN, renderPath }], total, page, pageSize }`

- One row per product: its live run, else its newest. Deleted products are left out. Every statement carries `vendor_id`.
- Order: live runs not in review first, then the newest start. It does not move while a run works, so pages keep their rows.
- Four statements per page whatever its size (a fifth for `total` past the end). No migration.
- `roundStartedAt`: the start, the correction or the answer; null for added photos (no elapsed time shown).
- `renderPath` is the existing private render route; null once the run has ended (files are served for live runs only).
- No sentence of the model, no hint, no cost, no person.

Phone: a card on the vendor's home (`VendorModelsCard`) with the first five rows and "see all" (`/vendor-models`, paged). It polls
every 15 s while a row is WORKING or PAUSED and the screen is focused; otherwise it reads on focus and on pull. Every row
opens `/vendor-models/<productId>`. A 403/503 gate hides the card.

## 4. C: the model on the phone

`/vendor-models/[productId]`, native: product name, state line, elapsed time, reason, deletion date, then:

- **3D preview**: a bare panel WebView on a new page `/vendor/products/:id/photo-model/preview?v=<versionId>` that shows only `ModelCanvas`.
  Why not `GlbPreview`: it draws flat-shaded SVG polygons without textures, up to 50 000 triangles on the JS thread; a vendor judges
  wood and fabric. A native viewer needs a new native module. The page is a sibling of the panel's layout route (same shell and
  approval check, no padding or banners). It reports `photoModelPreview {state: shown | failed}` over the bridge; the native screen keeps
  the front render on top until `shown`, and for good after `failed`. Mounted only with a `glbPath` and while the screen is focused
  (two panel WebViews share one storage). It stands above the scrolling part, so a turn never scrolls; beside it in landscape.
- **"Doğru görünüyor"** opens the existing web page at its accept step (`?go=accept`). The accept needs ticks and confirmations from
  the check table; a native copy would be large and a second place to get wrong. Server rules unchanged.
- **"Bir şey yanlış"**: DETAILED: a native text box (one sentence, at most 300 characters, price above the button), sent to the
  existing `corrections` route with the previewed version as base. FAST: the web page at the correction form with its marking
  (`?go=correct`). A 409 reads the run again.
- QUESTION opens the web page at the questions; FAILED/ENDED show the reason and "Yeniden dene" (web page); APPROVED links to the
  product's 3D page.

The guided screen's result card opens this screen instead of the web page.

## 5. D: web panel

Product list (30 a page): a chip beside the 3D chip, from one `productIds` request per page, for the live states and for a FAILED run
of a product without a 3D file (the list knows no asset date). Product edit and 3D page: a line with the state, elapsed time and the link. `PhotoModelLink` keeps
its rule (nothing shown when the feature is closed). The photo-model page scrolls to `go`.

## 6. E: telling the vendor

E-mail through `MailService`, behind `PHOTO_MODEL_VENDOR_MAIL` (default off).

- New table `photo_model_notices`: one row per round, written **in the transaction that ends the round** (`finishRound`, `failRounds`),
  only while the switch is on: `READY`, `ROUND_FAILED` (an earlier version stands) or `FAILED`. A sweep each minute only sends.
- Before sending, the state is read again: a run that has moved on (a newer round, accepted, cancelled) is skipped.
- To the round's author, else who started the run, else the vendor's owner: an active user, still a member of the vendor, the vendor
  approved. At most once: the row is claimed before the send (`SKIP LOCKED`); a crash in between loses one mail, never doubles it.
- The mail names the product, says which of the three it is and links to the panel page. No image, no reason.
- Not mailed: cancel, replaced photos, expiry, a pause. **Open gaps for the owner:** our review's result (approved or turned down) has no
  mail today, nor has "this model is deleted on <date>" for an untouched one.

**iOS push, for the owner (not built):** an APNs key (.p8) in the Apple account; `expo-notifications` and the `aps-environment`
entitlement, so a new build; a permission question asked after the first start, not at launch; a `device_push_tokens` table (new
personal data: consent text, deletion with the account, sign-out); sending straight to APNs from the API (free) or by Expo's push
service (free, but the token and text pass through a third party). The notices table above is the outbox for it.

## 7. F and G

F: findings and fixes in §9. G: one sentence at the slots ("each view takes several photos"); keeping chosen photos over a reload: §9.

## 8. Sentences

All new ones behind `VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED = false` (phone and web); while false the card, the screen, the
chips and lines are not shown and the guided screen opens the web page as today. Mail: held by its switch. List in §10.

## 9. F and G, what was found

(filled with the work)

## 10. New Turkish sentences, for the owner

(filled with the work)

## 11. Tests

The list's SQL against a real PostgreSQL (own throwaway database), state table, tenant isolation, statement count;
phone and web component tests with the switch on and off.
