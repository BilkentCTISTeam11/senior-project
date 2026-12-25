# 79 — Small tasks, 25 December (one pull request, 14 ClickUp tasks)

Independent, small backlog items, one commit each. No migration, no new feature flag, no change to stored data.

## Web and mobile

| Task                                      | Result                                                                                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| z8tj1j2w7d introduction button            | "Tanıtımı tekrar göster" is gone from the profile. A new user still sees the introduction once.                                                            |
| z8tj1j54df guest card on Discover         | Removed. Guests sign in from the header (desktop) or the Profile tab (phone and app).                                                                      |
| z8tj1j54dr mounting terms                 | Catalogue cards lose the surface and wall badges, the product page its "Yerleşim: …". The editor keeps them, and so does the note about a dropped ceiling. |
| z8tj1j2xc9 "yakında" texts                | Unused keys and the never-used disabled state of the stair presets are deleted.                                                                            |
| z8tj1j2xc6 AR (mobile)                    | The product page says why AR is missing: no AR file for the product yet, or no AR viewer on the phone. No 3D model: still nothing.                         |
| z8tj1hz2ty misspelt search (also the API) | See below.                                                                                                                                                 |

**Search.** Only a query without results is corrected. Each word of 4+ letters that no visible product matches is replaced by the
nearest word of a visible product or category name: trigram similarity >= 0.25 (index `products_name_trgm_idx`) selects, edit
distance decides (1 edit up to 5 letters, 2 from 6; a swap of neighbours counts once). Similarity alone is not enough: for "kanape"
it ranks "kanat" over "kanepe". The page then holds the corrected query's results and `correctedQuery`. Never corrected: quotes,
`-word`, `or`, words with digits, more than 5 words. The assistant's own searches do not use it. The search event stores
`results: 0` and the correction. A real word one letter away from a catalogue word is also offered ("table" -> "tablo").

## Editor

- **z8tj1j2w6p zoom.** One mouse notch is 3% (was 5% per event, whatever its size) and eases in about 120 ms; at once with reduced
  motion. Distance limits and the anchor (the orbit target) are unchanged.
- **z8tj1j2w6n trackpad.** A two-finger scroll pans in 3D and in the top view, its pinch zooms, a mouse wheel zooms. Browsers do not
  name the device, so `wheelInput.ts` infers it and an unclear event zooms. A tilt wheel pans. Inspect mode keeps the controls' own zoom.
- **z8tj1hrenv fading.** What stands on a wall or ceiling item fades with it, and stays visible while that item is selected.
- **z8tj1hu2t1 blank frames after a lamp switch.** Not reproducible on main: the preview rig flags its shadow maps before the draw. 48
  switches (3 lamps, day and night; desktop, Pixel 7, iPhone 15 on WebKit) drew no blank frame. A test pins the order.

## API and operations

- **z8tj1j8tgt (R-035) expired subscription.** One rule for entitlements, credits, chat and the admin counts: ACTIVE and before the end
  of the term (UTC; the end instant is expired). `SUBSCRIPTION_GRACE_DAYS` is 0 until the owner decides otherwise. An annual row
  without `expiresAt` ends on its anniversary, so an annual plan an admin assigned lapses after a year. A renewal is a new row.
- **z8tj1j8tgu (R-036) refund.** Computed from the price, rounded once, never above it. Pro with 150 of 400 credits used quotes
  12.49 USD (was 12.50). `perCreditE4` stays in the response for display.
- **z8tj1j8tkt (R-112) solver timeouts.** The solve clock starts when the worker is ready (start limit 30 s) and the optimizer gets 2 s
  after its own deadline to hand over its answer. A crash is `AI_UNAVAILABLE` (503), a timeout `AI_PROPOSAL_FAILED` / `WALL_TIME` (504).
- **z8tj1j2xbt review bucket.** `S3_REVIEW_BUCKET` is in the production template and the deploy guide, and the worker treats an unset
  or public bucket as the API does. **Still to do on the server:** create the private bucket and set the variable.

## Not covered

- Feel of the zoom and the pan on a real mouse, trackpad and phone; AR on a real phone.
- The suggestion list and the editor's catalogue also show corrected results, without the explaining line.
