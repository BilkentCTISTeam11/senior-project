# 80 — Small tasks, second batch of 2026-12-25

One branch and one PR, one commit per task (or per group of tasks on the same screen). Specs live in ClickUp; this file records the
decisions and what was left out.

## Web and API

| Task                   | Result                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| z8tj1j0h0j             | `GET /vendor/products?q=`: name search with `tr_fold`, in the vendor's own products only. Search field above the vendor list.    |
| z8tj1hrq1k             | One canonical address per product family (CV2-05v-8): page head, SEO page and sitemap agree. The sitemap lists it once.          |
| z8tj1hwxr2, z8tj1hwxr0 | My Rooms as picture cards beside the list (choice kept per browser). The introduction's cards are the choice; it can be skipped. |
| z8tj1hwxrm             | Rating beside the product title; a tap goes to the reviews. The app shows the rating and opens the reviews on the web.           |
| z8tj1hwxr9             | Product page: breadcrumb and slim header. The home page half belongs to the Discover panels work (PR #333).                      |
| z8tj1hwxrp             | Product photos stay in view from `md` on, in windows at least 600 px tall.                                                       |
| z8tj1he4gq             | 768 to 1230 px: header search keeps its width, vendor card wraps instead of cutting the name.                                    |

## Editor

| Task       | Result                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| z8tj1hu2e1 | A set arrives with its floor pieces beside each other and inside the room (`packages/scene-engine/src/setLayout.ts`).       |
| z8tj1j2w6t | Selected: dashed emerald. Hovered: thinner dashed ink. Red only says "refused".                                             |
| z8tj1huz74 | Where the opening view already sets the zoom-out limit (phones), the limit is 1.5 times that distance instead of 1.25.      |
| z8tj1j2w6w | Changed sizes are marked at the field, listed before saving, and name, width, depth and ceiling height can be undone there. |

Set layout rules:

- A layout the vendor authored without overlaps is kept as it is. Otherwise the pieces are arranged by kind: dining, bedroom, seating,
  else a grid with 0.6 m between pieces.
- The group then moves as one body to the nearest free place, with quarter turns if that is nearer. A place with only a warning (close
  to a door) is used when no clean one exists.
- A set that fits nowhere is still added, with the notice `editor.setDidNotFit`.
- The overlap rule is the validator's (`floorPairConflict`), so the editor never shows a warning on a set it just placed as sound.
- The vendor form previews the result from above with the declared catalogue sizes; the editor uses the measured model sizes.

## Mobile, room scan review

| Task                   | Result                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| z8tj1j0w38, z8tj1hzu51 | The plan is pinned in portrait, zooms and pans, and shares one numbering with the lists. A tap on either highlights both. |
| z8tj1j0w3c, z8tj1j0w3b | "Benzerini bul": search, path up the catalogue, sibling categories. The review row shows the picked type.                 |

- A number follows its item: removing one leaves a gap, an added or split opening takes the next free number.
- Walls read D1, D2 (W1, W2 in English) on this screen, so they are never taken for item numbers.

## Not covered

- Canonical: price range over a family, a sitemap split above 10,000 addresses, and the tag after an in-app navigation.
- The sitemap also leaves out ceiling-recess products while `RECESS_ENABLED` is off, as their pages answer 404.
- Rows of the raised-area lists carry no "changed" mark of their own; their changes are in the list above the save button.
- Set layout ignores ceiling items already in the room.
- The scan review needs a check on a phone: pinch and two-finger pan in the pinned plan, scrolling to a row, crowded rooms, VoiceOver
  and TalkBack.
