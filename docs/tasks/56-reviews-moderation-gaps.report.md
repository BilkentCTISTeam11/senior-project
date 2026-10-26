# 56 — Report: reviews and moderation gaps

Branch: `feature/reviews-moderation-gaps` (from `origin/main`)
ClickUp: Yorumlar (z8tj1h9p8q), Admin moderasyon paneli (z8tj1h9p8t)

## Already on main

Most of both tasks was already built:
- product and store reviews with ratings, one per customer, CON-14 eligibility and a rate limit;
- the store's reply, approved by an admin;
- store reports, the A06 queue, A07 detail, hide/restore with a reason and the audit log.

This branch adds what was missing.

## API — `20263f2`

- **Own review:** `GET/PATCH/DELETE products/:id/reviews/mine` and `vendors/:slug/reviews/mine`.
  - The author reads, edits and deletes only their own review. The counters are recomputed.
  - An edit sets `editedAt`, and the public lists return it.
  - A hidden or removed review can't be edited (`REVIEW_MODERATED`).
  - A hidden one can still be deleted. A removed one stays: it is the moderation record and blocks a new post.
- **Customer reports:** `POST reviews/:kind/:id/report`, END_USER only, 10 per minute.
  - The review must be published and must not be your own (`REPORT_OWN_REVIEW`).
  - One open report per customer per review (`REPORT_EXISTS`).
  - Stored with `ReviewReport.source = USER`.
  - The store's "already reported" check now counts only the store's own reports.
- **Permanent removal:** `POST admin/reviews/:kind/:id/remove`, on a published or hidden review.
  - It becomes `REMOVED`: not shown, not counted, not restorable, and gone from the store's screens too.
  - Open reports on it are upheld.
  - Logged as `review.remove` with the reason and note.
- **Admin:**
  - `GET admin/reviews/reports?source=USER|VENDOR`.
  - The report detail returns `reporter`, the customer's name, plus each report's `source`.
- **Migration** `20261026192410_review_moderation_gaps`, additive only:
  - `ReviewStatus.REMOVED`
  - enum `ReportSource`
  - `review_reports.source` (default `VENDOR`)
  - `edited_at` on both review tables
  - index `(reporter_id, status)`

## Web — `f3f227a`

- **Product and store pages:** a reviews section.
  - Shows the average and count, plus the published reviews with the store's approved reply.
  - A signed-in customer can write, edit or delete their review. Delete asks first, inline, with no browser dialog.
  - A hidden or removed own review says so.
  - Signed-out visitors get a sign-in link.
- **"Şikayet et":** on other people's reviews, with a reason form. Errors show their own messages.
- **Admin moderation:**
  - a "Müşteri şikayetleri" filter;
  - the reporter type in the queue;
  - "Raporlayan müşteri: …" on the detail page;
  - "Yorumu kalıcı olarak kaldır" as the last action, with a confirm that says it can't be undone.

## Tests

- API e2e `reviews-customer.e2e.ts` (5 tests) covers:
  - own-review read, edit and delete with the counters;
  - the store rating;
  - customer reports alongside the store's;
  - removal: reports upheld, audit log, every list, no edit, restore or re-post;
  - removing a hidden review.
- The existing `vendor-reviews` and `admin-moderation` tests still pass. The one 3D-worker test fails on this machine, as on the baseline.
- Playwright `reviews.spec.ts` (mobile + desktop): write, edit, report, duplicate report, delete, then the admin removes the review through the UI.
- `pnpm lint && pnpm typecheck` are clean, and the web unit tests pass (214).
- Full API e2e: 182 passed. The 5 that fail are the 3D-worker tests, which need the worker running.
- `catalog.spec:52` and `messaging.spec` were broken on main and are fixed here:
  - `catalog.spec:52` looked for "Keyif ürün satmaz"; the app says "Renoda" now.
  - `messaging.spec` read the paged `admin/vendors` response as an array. It now gets the vendor id from `/vendor/me`.
  - `messaging.spec` also looked for the unread badge by an old class. It now finds the dot by its screen-reader label.
  - Both specs pass on mobile and desktop (12 tests).

## For the mobile team

- The `ReviewStatus` enum has a new value, `REMOVED`.
- The public review lists have a new field, `editedAt`.
- New endpoints: `…/reviews/mine` and `reviews/:kind/:id/report`.
- Nothing existing changed shape.
