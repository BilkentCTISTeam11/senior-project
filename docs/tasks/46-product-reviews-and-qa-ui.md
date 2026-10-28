# 46 — Customers can read and write product reviews and ask questions on the product page

Status: open (spec only, nothing implemented). ClickUp: none yet. Branch: its own, not `feature/catalog-v2`
(see "Branch and order").

## Before

The API for customer reviews and questions exists, and the vendor and admin panels already read and moderate what it
stores. No customer screen uses it. The web product page (`apps/web/src/pages/ProductPage.tsx`) and the mobile
product screen (`apps/mobile/src/app/product/[slug].tsx`) show no product rating, no review list, no way to write a
review and no questions. The product detail already carries `averageScore` and `reviewCount`
(`apps/api/src/catalog/products.service.ts:444-445`), but neither client renders them on the product page. Only the
vendor's store rating is shown (web `ProductPage.tsx:145-149`, mobile `catalog/detail.ts:9` `rating()`).

## Verified current state

Checked against the working tree on 2026-10-28 (read-only; no code changed for this spec).

### API (`apps/api/src/reviews/`)

| Endpoint | Auth | Where |
| --- | --- | --- |
| `GET /products/:id/reviews` | public | `reviews-public.controller.ts:47-52` |
| `GET /vendors/:slug/reviews` | public | `reviews-public.controller.ts:54-59` |
| `POST /products/:id/reviews` | `END_USER`, 20 per 60 s | `reviews-public.controller.ts:61-68` |
| `POST /vendors/:slug/reviews` | `END_USER`, 20 per 60 s | `reviews-public.controller.ts:70-77` |
| `POST /products/:id/questions` | `END_USER`, 20 per 60 s | `reviews-public.controller.ts:79-86` |

- **Review body:** `rating` integer 1-5, `body` 3-1500 chars (`:12-23`). **Question body:** 5-500 chars (`:31-36`).
  Both are trimmed server-side (`reviews.service.ts:68,104`).
- **Product must be live:** `OBJECT` kind, not deleted or taken down, `ACTIVE`, vendor `APPROVED`, otherwise 404
  `NOT_FOUND` (`reviews.service.ts:54-61`). The same check guards questions (`:102-105`).
- **Review eligibility (CON-14):** the user has an `InteractionEvent` of type `PLACE` or `INQUIRY` on the product,
  otherwise 403 `REVIEW_NOT_ELIGIBLE` (`:40-52`). `PLACE` is written when a design containing the product is saved
  (`apps/api/src/rooms/designs.service.ts:194`), `INQUIRY` when an inquiry thread starts
  (`apps/api/src/messaging/messaging.service.ts:119`).
- **One review per user and product:** 409 `REVIEW_EXISTS` (`reviews.service.ts:66-67`; unique
  `[productId, userId]`, `schema.prisma:825`). A review goes live at once (`status` defaults to `PUBLISHED`,
  `schema.prisma:817`); there is no pre-moderation. `Product.averageScore/reviewCount` are recomputed from published
  reviews only (`:15-25`, called at `:70`).
- **Questions have no eligibility, no duplicate guard and no limit beyond the throttle.**
- **Public list:** `publicProductReviews` returns at most 50 published reviews, newest first, as a plain array of
  `{ id, rating, body, createdAt, author, reply }` (`:107-123`). `author` is the first word of the user's name
  (`:120`). `reply` is the vendor's single reply only when its status is `PUBLISHED`, i.e. after admin approval
  (`:121`). There is no cursor, no sort option, no count or histogram.
- **There is no public list of questions.** `GET /products/:id/questions` does not exist. Questions are readable only
  through `GET /vendor/questions` (`vendor-reviews.controller.ts:147-157`, up to 200 rows, vendor-scoped).
- **Vendor answer:** `POST /vendor/questions/:id/answer`, approved vendor only, 2-1000 chars, one answer per question
  (409 `ANSWER_EXISTS`) (`vendor-reviews.controller.ts:61-65,159-164`, `vendor-reviews.service.ts:318-324`). Unlike a
  review reply it is **not moderated** and goes public at once (`ProductAnswer` has no status, `schema.prisma:914`).
- **Moderation today:**
  - Vendor reply to a review: `PENDING` until an admin approves or rejects (`ReplyStatus`, `schema.prisma:798`;
    admin `replies/:id/approve|reject`, `admin-reviews.controller.ts:213-225`).
  - Vendor report of a review: `ReviewReport` (`schema.prisma:876`; vendor `:id/report`,
    `vendor-reviews.controller.ts:105-110`), decided by an admin `uphold` (hides the review) or `dismiss`
    (`admin-reviews.controller.ts:227-262`).
  - Admin hide and restore of a review (`:191-211`), kinds `product | store` only (`:17`). `ProductQuestion.status`
    exists (`schema.prisma:903`) but **nothing can hide a question**.
  - Reports are vendor-only: `ReviewReport.vendorId` is required (`schema.prisma:882`), there is no customer endpoint.
- **Rate limits:** per-route `@Throttle` above; global default 300 per 60 s, off in non-production when
  `RATE_LIMIT_ENABLED=false` (`apps/api/src/rate-limit/rate-limit.module.ts:15-19`). Exceeding it returns 429
  `RATE_LIMITED` (`apps/api/src/common/http-exception.filter.ts:77`).
- **No "can I review?" endpoint.** The client can only learn eligibility by submitting and reading the 403.
- **Existing client text:** the web already has `REVIEW_EXISTS` and `REVIEW_NOT_ELIGIBLE` in the error tables
  (`apps/web/src/i18n/locales/tr.json:59-60`, `en.json:59-60`). The generated clients already contain the five
  customer endpoints (`packages/api-client/src/schema.d.ts:2538,2555,3990`).

### Panels

Vendor: `apps/web/src/pages/vendor/VendorReviewsPage.tsx`, `VendorReviewDetailPage.tsx`,
`VendorProductReviewsPage.tsx`, `VendorReviewAnalyticsPage.tsx`. Admin: `apps/web/src/pages/admin/AdminModerationPage.tsx`,
`AdminVendorReviewPage.tsx`. Nothing in them changes except the admin question hide in part A.

### Mobile branches (git only, nothing checked out)

`git grep` on `feature/mobile-m7` and `feature/mobile-m8` finds **no customer review or Q&A screen, route, hook or
i18n text** in `apps/mobile/src`:

- No `reviews` or `questions` route or component exists under `apps/mobile/src/app` or `apps/mobile/src/catalog` on
  either branch.
- The only hits are the generated `schema.d.ts` entries (m7 `:2453,2470,3868`; m8 `:2453,2470,3919`), the vendor-rating
  `rating()` helper (`catalog/detail.ts:9`, same as here), and an unrelated m8 string `"questions": "Do these
  measurements look right?"` (`en.json:1347`, room capture).

So there is nothing to port. The mobile product screen on both branches is unchanged apart from the work this branch
already has. Reuse only the existing patterns: `rating()` (hide the score under 3 reviews), `requireAuth(feature,
returnPath)` and `canInquire(p)` on the product screen, route-per-section files like `product/[slug]/media.tsx` and
`place.tsx`.

## Change

Four parts (see "Split"). Part A is API support the UI cannot work without; B and C are the web UI; D is mobile.

### A. API support (small, additive)

1. **`GET /products/:id/questions`** (public): published questions newest first, `{ id, body, createdAt, author
   (first name), answer: { body, createdAt } | null }`, same live-product check as `askQuestion`, `take` default 20.
2. **Paging and summary for reviews:** `GET /products/:id/reviews?limit&cursor` (default 20, max 50, cursor =
   `createdAt,id`) and `GET /products/:id/reviews/summary` returning `{ average, count, distribution: {1..5} }` from
   published reviews. Keep the existing array response shape for compatibility (no screen reads it yet, but the vendor
   tooling and tests may).
3. **`GET /products/:id/reviews/mine`** (`END_USER`): `{ eligible, reason: null | 'REVIEW_NOT_ELIGIBLE' |
   'REVIEW_EXISTS', review: { id, rating, body, status, createdAt, reply } | null }`. Reuses `assertProductEligible`.
   `status` lets the author see `HIDDEN` (see moderation visibility).
4. **Question moderation:** admin `POST /admin/reviews/question/:id/hide|restore` (extend the `kind` enum at
   `admin-reviews.controller.ts:17`), same reason code and audit trail as reviews. Public lists already filter
   `PUBLISHED` (vendor list does at `vendor-reviews.service.ts:300-301`).
5. **Vendor can answer flag:** the product detail gets `vendor.canAnswer: boolean`, false for an import-created vendor
   whose `vendor_profiles.user_id` still equals its `catalog_import_vendors.user_id` (the placeholder account, see
   "Seed and import vendors").
6. **Customer report (only if the owner approves, see open question 3):** `POST /reviews/product/:id/report`,
   `END_USER`, `@Throttle` 5 per 60 s, reason 5-500 chars, one open report per reporter and review. This needs the
   `ReviewReport` model to accept a customer reporter (today `vendorId` is required and the vendor queue assumes a
   vendor reporter), so it is its own architect-reviewed change.

Regenerate `packages/api-client` after A. Contract tests per endpoint live in `apps/api/test/vendor-reviews.e2e.ts`
style (it already seeds eligibility, questions and answers at `:213-214`).

### B. Web: rating summary, list, question list (read side)

On `ProductPage.tsx`, between the vendor card and "other from vendor" (`:257`), two sections with stable anchors
`#reviews` and `#questions`. The rating line near the product title links to `#reviews`.

- **Summary:** average (one decimal, locale format) with five stars, count, and a five-row histogram. Under 3 reviews
  show only the count, matching mobile `rating()`. With 0 reviews show the empty state, not "0.0".
- **List:** card per review: stars, first name, date (`Intl.DateTimeFormat`), body (clamped at 6 lines with "Show
  more"), vendor reply indented under it with the vendor name and "Seller's reply". "Load more" button using the
  cursor; no infinite scroll.
- **Questions:** question, first name, date, and below it the vendor answer labelled with the vendor name, or
  "Waiting for the seller's answer". Answered first, then newest. Show 5 with "Show all questions".
- **States:**

| State | Reviews and questions |
| --- | --- |
| loading | skeleton rows, section heading and anchor already present, `aria-busy` on the region |
| empty | text plus the relevant action: "No reviews yet" with the eligibility-aware button, "No questions yet. Ask the first" |
| error | inline message and a Retry button; the rest of the page keeps working (each section has its own query) |
| 429 | "Too many requests, try again in a minute" (existing `RATE_LIMITED` text) |

### C. Web: write a review, ask a question, report

- **Write a review:** button "Write a review" in the reviews header.
  - Signed out: go to login and return to `#reviews` (the existing return-path pattern).
  - Signed in as vendor or admin: button hidden (the API is `END_USER` only).
  - `END_USER`: call `reviews/mine` on open. `eligible` shows the form (5 star radio group, textarea 3-1500 with a
    live counter, Submit). `REVIEW_NOT_ELIGIBLE` shows the existing explanation with two actions: "Place it in a room"
    (editor) and "Ask the seller" (inquiry). `REVIEW_EXISTS` shows the user's own review with its status instead of the
    form. A 403 or 409 still returned on submit (race) falls back to the same messages via the existing error tables.
  - On success: the review appears at the top, summary and `reviewCount` refetch, toast "Your review is published".
    No edit or delete exists in the API (not covered).
- **Ask a question:** "Ask the seller" form in the questions header (textarea 5-500, counter). Signed-out goes to login.
  Hidden when `vendor.canAnswer` is false. On success the question appears immediately, marked "Waiting for the
  seller's answer", with a note that it is public. The existing private "Ask the seller" inquiry button stays separate;
  the copy says which is public.
- **Report (gated by open question 3):** a "Report" text button on each review, opening a small dialog (reason
  5-500). Signed-out goes to login. After sending: "Thanks, our team will look at it", the button changes to
  "Reported" for that review. If the owner defers it, ship B and C without it and keep it out of the layout.

### D. Mobile

Same behaviour, native patterns. Keep `product/[slug].tsx` short: it gets a compact rating row (stars and count) that
opens the sections, and two full-screen routes `product/[slug]/reviews.tsx` and `product/[slug]/questions.tsx`, as
`media.tsx` and `place.tsx` already do.

- Writing and asking open a bottom sheet or a pushed form screen; sign-in uses `requireAuth('reviews' | 'questions',
  '/product/<slug>/reviews')` like the place button.
- Lists use `FlatList` with `onEndReached` plus an explicit "Load more" for screen readers; pull to refresh refetches.
- The star input is a row of 44 pt buttons; the keyboard avoids the Submit button (`KeyboardAvoidingView`).
- Same states and the same eligibility-aware messages as web, using the shared strings below.
- Reports: long-press is not discoverable, so a visible "Report" action in each review's menu button.

## Seed and import vendors without a real person

CV2-05 creates vendor profiles with a placeholder `VENDOR_USER` and a random password hash nobody holds
(`apps/worker/src/catalog-import/apply.ts:262-263`, `catalog_import_vendors`, `schema.prisma:1564`). Nobody can sign in
to answer, and no real vendor exists to reply to a review.

- **Reviews still work** for imported products: eligibility needs only a `PLACE` event, and reviews do not need the
  vendor. Replies stay empty.
- **Questions would go unanswered forever,** so do not invite them. Use `vendor.canAnswer` (part A5):
  - false: hide the "Ask the seller" form and show "This listing is managed by Renoda; the seller cannot answer
    yet". Existing questions (if any) still show.
  - true after a real person is bound to the profile (the vendor's `user_id` is changed away from the placeholder, which
    also makes the rollback protection treat the profile as touched, `rollback.ts:172`).
- **No customer-side wording may suggest a human is reading,** including the private inquiry. Out of scope here: whether
  the inquiry button should also be hidden for unbound vendors; it belongs to the messaging area.
- A vendor row in the seed (not import) path uses real demo accounts and behaves normally.

## Moderation flow visibility

| Event | What the customer sees |
| --- | --- |
| submit review | live immediately; "Your review is published" |
| admin hides it (upheld report or manual) | gone from the public list and the count; in "My review" a neutral "Hidden by moderators" line, no reason text (reason codes stay internal; open question 4) |
| admin restores it | back in the list and the count |
| vendor writes a reply | not shown until an admin approves it; the author is not told about pending or rejected replies |
| vendor answers a question | immediate, no moderation (a later report path for answers is not in this task) |
| admin hides a question | removed from the public list; the asker is not notified (v1) |

No notifications are added. The vendor and admin screens need no change beyond the question hide action.

## i18n (Turkish and English)

All new strings in `apps/web/src/i18n/locales/{tr,en}.json` and `apps/mobile/src/i18n/locales/{tr,en}.json` under a
`reviews.*` and `questions.*` namespace; error codes reuse the existing tables and add `QUESTION_*` only if the API adds
new codes. Turkish is written first. Key examples:

| Key | tr | en |
| --- | --- | --- |
| `reviews.title` | Yorumlar | Reviews |
| `reviews.write` | Yorum yaz | Write a review |
| `reviews.empty` | Bu ürüne henüz yorum yazılmadı. | No reviews yet. |
| `reviews.notEligible` | Yorum yazmak için önce ürünü tasarımına yerleştir ya da satıcıya sor. | Place it in a design or ask the seller to review it. |
| `reviews.published` | Yorumun yayında. | Your review is published. |
| `reviews.hiddenMine` | Bu yorum moderatörler tarafından gizlendi. | This review was hidden by moderators. |
| `reviews.sellerReply` | Satıcının yanıtı | Seller's reply |
| `questions.title` | Sorular ve yanıtlar | Questions and answers |
| `questions.ask` | Satıcıya sor | Ask the seller |
| `questions.pending` | Satıcının yanıtı bekleniyor | Waiting for the seller's answer |
| `questions.cannotAnswer` | Bu ilanı Renoda yönetiyor, satıcı henüz yanıt veremiyor. | This listing is managed by Renoda; the seller cannot answer yet. |
| `questions.public` | Sorun herkese açık görünür. | Your question is public. |
| `reviews.report` | Bildir | Report |

Plurals use i18next plural keys (`reviews.count_one/other`); numbers and dates use `Intl` with the active language.
User-written text is shown as typed, never translated, and always rendered as text (no HTML).

## Accessibility

- Sections are `<section aria-labelledby>` with real headings in order (the page's `h2` level); the summary has a text
  alternative: "Rated 4.3 out of 5, 12 reviews", with stars `aria-hidden`.
- The histogram is a list of "5 stars: 8" rows with the numbers as text; colour is never the only signal.
- The star input is a `radiogroup` of five labelled radios ("1 star" to "5 stars"), arrow-key operable, visible focus,
  and the selected value is announced. Mobile: `accessibilityRole="radiogroup"`/`radio`, 44 pt targets.
- Form errors sit next to the field, are tied with `aria-describedby`, and move focus to the first invalid field.
  Counters are announced politely, not on every keystroke (throttled `aria-live="polite"`).
- Dialogs and sheets trap focus, close on Escape or back, and return focus to the button that opened them.
- Loading regions set `aria-busy`; results announce through a polite live region ("20 more reviews loaded").
- Text meets 4.5:1 contrast in light and dark; reviews reflow at 320 px and 200% zoom; no gesture is required.

## Caching

- **Web (TanStack Query, `staleTime` 30 s by default, `main.tsx:12-14`):** keys `['product-reviews', id, cursor]`,
  `['product-reviews-summary', id]`, `['product-questions', id]`, `['product-review-mine', id, userId]`. Reviews and
  questions use `staleTime` 60 s; `mine` uses 0 and refetches on opening the form.
- **Invalidation:** posting a review invalidates the list, the summary, `mine` and the product detail query (its
  `averageScore/reviewCount`) and the product cards that show them; posting a question invalidates the questions only.
  Signing out clears `mine`.
- **Mobile:** same keys with `staleTime` 5 min for the public lists (as `catalog/catalog.ts:28`), 0 for `mine`; pull to
  refresh forces a refetch.
- **HTTP:** the public GETs are cacheable. Part A adds `Cache-Control: public, max-age=30` to them; nothing from the
  authenticated `mine` endpoint is cached (`private, no-store`). No CDN purge is needed with a 30 s age.
- No optimistic rating change; the submit response and a refetch drive the UI. Do not persist review drafts offline.

## Tests

- **API (`apps/api/test`):** public question list (published only, hidden excluded, answer shape, unknown or draft
  product 404); review paging and summary (counts ignore `HIDDEN`); `mine` for all four eligibility states; admin
  question hide and restore with audit; `canAnswer` for placeholder and bound vendors; customer report (if built)
  including duplicate and rate limit; throttle 429 on the sixth report and 21st review.
- **Web unit (Vitest, `*.test.tsx` next to the component, as `CreditLines.test.tsx`):** summary under and over 3
  reviews, histogram text, clamp and expand, each section's empty/loading/error state, eligibility messages, form
  validation bounds (3/1500 and 5/500), success and invalidation, signed-out and wrong-role behaviour, `canAnswer`
  false hides the form.
- **Web e2e (Playwright, `apps/web/e2e/`):** an eligible customer places a product, writes a review, sees it at the top
  and the count change; a non-eligible customer sees the reason; a vendor answer shows on the page after the vendor
  answers; run on mobile and desktop viewports, and with `RATE_LIMIT_ENABLED=false` as the other e2e suites do.
- **Accessibility:** automated axe check on the product page with reviews open; keyboard-only run of the form and
  dialog; VoiceOver pass on mobile recorded as a manual check (never claimed without evidence).
- **Mobile (jest, `apps/mobile/src/__tests__/`):** the same unit matrix with the existing render helpers; a navigation
  test for `requireAuth` return; a route test for the two new screens.
- Standard gate before each part: `pnpm lint && pnpm typecheck && pnpm test`.

## Split

| Part | Scope | Depends on |
| --- | --- | --- |
| 46a | API: public questions list, review paging and summary, `mine`, `canAnswer`, cache headers, client regeneration, tests | none |
| 46b | API: admin question hide and restore, audit, admin screen action | 46a |
| 46c | Web read side (summary, list, questions, states, i18n, a11y, caching) | 46a |
| 46d | Web write side (review form, question form, eligibility, sign-in return) and web e2e | 46c |
| 46e | Mobile read and write (rating row, two routes, forms) and tests | 46a, 46d for the copy |
| 46f | Customer report (API, web, mobile), only if approved | 46b, 46d, 46e |

Each part is one architect-reviewed spec section, one commit, and ships behind no flag: the sections simply do not
exist until the part lands. 46b must land before or with 46c so no public question list ships without a hide path.

## Branch and order

- **Own branch** `feature/product-reviews-qa`, created from `main` after `feature/catalog-v2` merges. `ProductPage.tsx`
  and `apps/mobile/src/app/product/[slug].tsx` currently have uncommitted catalog-v2 edits, and the catalog-v2 plan
  also touches `packages/api-client`, so starting earlier would conflict.
- If the owner wants it before the merge, branch from `main` and rebase onto it later; the web and mobile edits are
  additive sections, so conflicts should stay small, but `packages/api-client/*` regeneration must be redone, not merged.
- Do not base it on `feature/mobile-m7` or `feature/mobile-m8` (they contain no review UI, and are unpushed).
- No push, PR or deploy without the owner's go.

## Not covered

- Editing or deleting a review, voting "helpful", photos in reviews, sorting and filtering reviews, verified-purchase
  badges, store-review UI (`/vendors/:slug/reviews` has an API but no customer screen; it belongs on the vendor page
  and is a follow-up), email or push notifications for answers, a moderation queue for answers, translating user text.
- Reviews on non-object products (surfaces, openings): the API returns 404 for them (`isObjectProduct`,
  `reviews.service.ts:59`); the UI hides the sections there.

## Açık sorular (Ulaş için)

1. **Dal ve sıra:** Bu işi catalog-v2 `main`'e birleştikten sonra `main`'den yeni bir dalda (`feature/product-reviews-qa`)
   mı başlatalım, yoksa hemen şimdi `main`'den başlayıp sonra rebase mi edelim? (Öneri: birleştikten sonra.)
2. **Soru bölümü:** Şu an müşterilerin sorularını herkese açık listeleyen bir API yok ve bir soruyu gizleyen bir
   moderasyon yolu da yok. Önce admin "soruyu gizle" aksiyonunu (46b) ekleyip sonra mı yayınlayalım? (Öneri: evet.)
3. **Müşteri şikayeti:** Yorumu şu an sadece satıcı bildirebiliyor. Müşteriler de yorum bildirebilsin mi? Bu, rapor
   modelinde şema değişikliği ister (46f). İlk sürüme koymayalım mı?
4. **Gizlenen yorum:** Admin yorumu gizlerse yorumu yazan kişi "moderatörler tarafından gizlendi" notunu görsün mü,
   yoksa hiçbir şey görmesin mi? Neden kodunu göstermeyi önermiyorum, doğru mu?
5. **Gerçek kişisi olmayan satıcılar:** Seed/import ile gelen satıcıların hesabı gerçek bir kişiye bağlanana kadar "Satıcıya
   sor" (herkese açık soru) formunu gizleyelim mi? Özel mesaj (inquiry) düğmesi de bu satıcılarda gizlensin mi, yoksa o
   ayrı bir karar mı?
6. **Yorum yazma şartı:** Mevcut kural (ürünü tasarıma yerleştirmiş ya da satıcıya sormuş olmak) aynı kalsın mı? Soru
   sormak için hiçbir şart yok; giriş yapmış herkes sorabilsin mi?
7. **Yorumu düzenleme/silme:** Kullanıcı kendi yorumunu düzenleyebilsin veya silebilsin mi? API'de yok; ilk sürümde
   olmasın önerisi doğru mu?
8. **Mağaza yorumları:** Mağaza puanlaması (`/vendors/:slug/reviews`) için müşteri ekranı bu işe dahil olsun mu, yoksa
   ayrı bir iş mi olsun?
9. **ClickUp:** Bu iş için ClickUp'ta yeni bir görev açılsın mı (açmadan önce izin bekliyorum)?
