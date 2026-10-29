# CV2-05g validation — attribution surface (read-only)

Spec: `CV2-05b-seed-import-plan.md` rev 3 row 05g, §2.9, F12, F15, R12, R17; `CV2-05b-architect-review.md` F15.
Date: 2026-10-28. Not committed (orchestrator commits). 05h files (infra, Dockerfiles, compose, importer service config) untouched.

## What was built

API (read-only, public, no migration):
- `GET /api/v1/products/{slug}/credits` — model, generator, source-photo and per-image credits of one publicly visible product; `models: []` for a product without provenance; 404 for hidden or unknown products.
- `GET /api/v1/credits?source&page&pageSize` — licence summary (groups over the whole public catalogue) plus one page of per-product credits (default 50, max 100).
- `vendor.contactPrefs {inquiry, directions, website}` added to the product detail response (F15). A missing or non-boolean value means "on"; only an explicit `false` hides.
- Provenance is read with explicit-column raw SQL (`credits.service.ts`), never `SELECT *`. `private_name`, `record_sha256`, `derivation`, `scale_evidence`, appearance attestation and receipts are not selected. A contract unit test greps the SQL for the forbidden names, and the e2e test seeds sentinel strings in those columns and asserts they never appear in a response.
- Stored URLs pass `safeHttpUrl` (http/https only); an unsafe stored URL becomes `null`, never a link.
- Visibility uses the same `PUBLIC_WHERE` as the catalogue (exported from `products.service.ts`, one word changed).

Web: product detail credits section (hidden when no provenance), global `/credits` page (licence groups, per-source filter chips, paging), "ask the vendor" hidden on desktop and on the phone sticky bar when `inquiry=false`, link rows in Profile (guest card and signed-in list). TR and EN (`credits.*`, `profile.credits`).

Mobile: product detail is a **native** screen (not a WebView), so the credits section is native (`catalog/CreditLines.tsx`), plus a native `/credits` screen reached from the credits section and from the Profile tab (guest and signed in), links open in the in-app browser (http/https only), `ask-vendor` hidden when `inquiry=false`. TR and EN.

No editing UI anywhere. No write endpoint exists (e2e asserts POST/PATCH/DELETE on the credit routes return 404).

## Decisions and deviations

1. **Raw SQL instead of the Prisma client for provenance.** `apps/api/src/generated/prisma` is stale (generated 2026-10-27 18:41, before the provenance migration; it has no `CatalogSourceModel`) and `prisma generate` was forbidden. Raw SQL works with any client revision. It can be switched to typed queries after the next `prisma generate` if wanted.
2. **Contact CTA hidden in the UI** (first round); the server-side guard was added in the review-fix round (see below).
3. **OpenAPI** regenerated through a temporary swc build (`swc src` into `apps/api/.tmp-openapi-05g`, run `openapi-export.js` with `DATABASE_URL` pointing at `keyif_catalog_e2e` and Redis DB 6, then directory removed), then `pnpm --filter @keyif/api-client generate`. No `nest build`, `apps/api/dist` not written by me. Note: the dev API watcher on 3100 recompiled itself because `apps/api/src` changed (unavoidable); it now serves the new routes (checked read-only with curl). `packages/api-client/dist` was rebuilt with tsup because mobile types resolve through it (git-ignored).
4. **Screenshot run caused small incidental writes to `keyif_catalog`**: logging in as the demo user (refresh-token/session row) and the existing product-detail endpoint's own view counter and VIEW interaction event. Result: `view_count` of the ABO and SAM products is now 2 each (each product page was loaded once per viewport, two viewports; the pre-run value was not recorded) and 4 `interaction_events` rows for the demo user. These are side effects of the product endpoint, not of my code; I ran no other writes to `keyif_catalog` and none to the bucket.
5. Existing `catalog.e2e.ts` and other suites that upload images were **not** run (they write to the `keyif-catalog` bucket). The new e2e creates its own product rows with Prisma and writes no object storage.
6. (Superseded by review fix F2: credit lines are built from structured fields.)
7. `changes` strings are shown as stored (English technical text) next to a localised "Değiştirildi"/"Değiştirilmedi" label.
8. Mobile native screens were verified with jest only; I did not run the native app or the 8082 dev server, so there are no native screenshots.

## Check results (exact)

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` | PASS (no output) |
| `pnpm --filter @keyif/api-client typecheck` | PASS |
| `pnpm --filter @keyif/web typecheck` (`tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit`) | PASS |
| `pnpm --filter @keyif/mobile typecheck` | PASS (after adding `contactPrefs` to the `ProductDetail` fixture in `product3d.test.tsx`) |
| `eslint apps/api apps/web apps/mobile packages/api-client --max-warnings 0` | PASS, exit 0 |
| API unit (`pnpm --filter @keyif/api test`) | PASS 35 files / 529 tests (new: `credits.spec.ts`, 7 tests) |
| Web unit (`vitest run --exclude 'e2e/**'`) | PASS 57 files / 594 tests (new: `CreditLines.test.tsx` 4, `ProductPage.test.tsx` 2) |
| Mobile unit (`pnpm --filter @keyif/mobile test`) | PASS 41 suites / 480 tests (new: `credits.test.tsx` 6, plus F15 test in `product3d.test.tsx`; `placement.test.tsx` got a CreditLines stub) |
| API e2e `test/catalog-credits.e2e.ts` (7 tests) | PASS 1 file / 7 tests, on `keyif_catalog_e2e`, Redis DB 6, API port 3101 settings |
| E2E DB before/after row counts (catalog_source_models / products / users) | 0/86/263 before, 0/86/263 after: fixtures cleaned up; no leftover batch, categories or accounts |
| OpenAPI structural diff vs HEAD | paths added `/api/v1/credits`, `/api/v1/products/{slug}/credits`; 0 removed, 0 changed. Schemas added: CatalogCreditsResponse, ContactPrefsResponse, CreditGroupResponse, CreditItemResponse, CreditSource, GeneratorCreditResponse, ImageCreditResponse, ModelCreditResponse, PhotoCreditResponse, ProductCreditsResponse; 0 removed; 1 changed: `ProductDetailVendorResponse` (+ required `contactPrefs`) |

E2E runner: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/run-credits-e2e.cjs` (written for this run; forces `keyif_catalog_e2e`, asserts `current_database()`, Redis 6, ports 3101/5274, local HTTP storage; the suite itself never uploads). The global setup creates and removes only the dedicated e2e admin.

E2E coverage: ABO credit with model/image credits and an unsafe stored URL dropped (`javascript:` never appears); SAM generator terms plus credited source photo (`paintedInputRetained` and sentinel private strings absent); no-provenance product returns `models: []`; INACTIVE and unknown products 404; global list with groups, hidden and provenance-less products excluded, no `images` key per item, `source` filter and `pageSize=1`; validation 400 for bad source/page/pageSize; no write verbs (404); detail `vendor.contactPrefs` is `{inquiry:false,…}` for the unserved vendor and all-true for a normal vendor.

## Real-data checks (read-only, local `keyif_catalog`, 267 imported products)

`curl http://localhost:3100/api/v1/credits?pageSize=1` returns groups: abo / CC-BY-4.0 / Amazon.com 212 products, renoda-fixture / CC0-1.0 / Renoda 27, renoda-sam3d / LicenseRef-Meta-SAM 28. Both importer vendors have `contact_prefs = {"inquiry": false}`.

## Screenshots (Playwright, against web 5273, login demo@renoda.local, tr-TR)

Script: `.../scratchpad/shots.mjs` (login, `goto`, screenshot; the request log recorded no non-GET request other than the login).
Files in `docs/tasks/catalog/CV2-05g-screenshots/`:
- `desktop-product-abo.png`, `mobile-product-abo.png` — `/p/12-inch-wall-clock-different-strokes-step-movement-black-fra-41517d3c`: "Katkılar ve lisanslar": 3B model: Amazon.com · CC BY 4.0 · Değiştirildi (...) · Kaynak; Fotoğraflar: Amazon.com · CC BY 4.0 · Değiştirilmedi · Kaynak 1 · Kaynak 2. "Satıcıya sor" count 0 on the page (desktop and phone).
- `desktop-product-sam.png`, `mobile-product-sam.png` — `/p/basin-countertop-rect-3e1037f8`: model credit with SAM License (Meta), "fal-ai/sam-3/3d-objects ile üretildi · Üretici şartları", Kaynak fotoğraf: Vivilia .com · CC BY 2.0 · Değiştirildi (...), two CC0 render credits. "Satıcıya sor" count 0.
- `desktop-credits.png`, `mobile-credits.png` — `/credits`: three licence groups (212 / 27 / 28 products), source chips, per-product list.

## Changed files

API: `apps/api/src/catalog/{credits.ts,credits.service.ts,credits.controller.ts,contact-prefs.ts,credits.spec.ts,catalog.module.ts,products.service.ts,dto/credits.response.ts,dto/product.response.ts}`, `apps/api/test/catalog-credits.e2e.ts`.
api-client: `packages/api-client/{openapi.json,src/schema.d.ts,src/index.ts}`.
Web: `apps/web/src/{catalog/credits.api.ts,catalog/catalog.api.ts,components/catalog/CreditLines.tsx,components/catalog/CreditLines.test.tsx,pages/CreditsPage.tsx,pages/ProductPage.tsx,pages/ProductPage.test.tsx,pages/ProfilePage.tsx,router.tsx,i18n/locales/{en,tr}.json}`.
Mobile: `apps/mobile/src/{catalog/credits.ts,catalog/CreditLines.tsx,app/credits.tsx,app/_layout.tsx,app/product/[slug].tsx,app/(tabs)/profile.tsx,i18n/locales/{en,tr}.json,__tests__/{credits,product3d,placement}.test.tsx}`.
Docs: this file and `docs/tasks/catalog/CV2-05g-screenshots/*.png`.
Other modified or untracked files in the worktree (`.dockerignore`, `infra/*`, `apps/worker/*`) belong to the parallel 05h agent.

## Review fixes (CV2-05g-review.md, round 1)

| Finding | Fix |
| --- | --- |
| F1 `page` unbounded | `@Max(10_000)` on `page` (OpenAPI `maximum`). E2E: `page=10001`, `1000000`, `1e308`, `9007199254740991` all 400; `page=10000` returns 200 with `items: []`. |
| F2 internal field name public | Not echoing stored `attribution` anywhere. The API builds the credit line from structured fields (`creditLine()` in `credits.ts`): author for ABO and fixtures; "Generated with <generator>; source photos credited per product" for a SAM group; "Generated with <generator> from a photo by <author> (<licence>)" per SAM model. Image credit lines are `<author> — <licence>`. The licence group query now groups by `source, licence_id, licence_url` only (also bounds the group count for the ~7,500 live import) and takes `min(author)` and `min(generator name)`. Seed metadata untouched. Unit and e2e tests assert `photoProvenance` and `paintedInputRetained` never appear. |
| F3 web null-guard | `p.vendor.contactPrefs?.inquiry !== false` (type made optional); web test with no `contactPrefs` keeps the button and does not crash. |
| F5 caching | `Cache-Control: public, max-age=300` on both routes (`@Header`; e2e asserts it). |
| F6 client scheme check | Web `CreditLink` renders anything but http(s) as plain text (`isHttpUrl`), and the callers no longer print a dangling separator for a non-http URL. Web tests (CreditLink with `javascript:` and `data:`; a model with unsafe URLs yields 0 anchors) and mobile tests (non-http link renders as plain text, press opens nothing; no `link` role). |
| F7 accessibility | Web: every external link has `aria-label` "<text> (<context>) - opens in a new tab" with distinct context (model, source photo, photo n, product name); pager count is an `aria-live` region; loading is `role="status"`; error is `role="alert"` with a retry button. Mobile: links carry a descriptive `accessibilityHint` ("Opens in the browser"), no URL, plus distinct `accessibilityLabel` (test asserts uniqueness); pager text is a polite live region. **Deviation:** React Native `Text` has no `hitSlop`; I used `pressRetentionOffset` and a 24 pt line height on inline links. The "all credits" button stays a 44 pt Pressable. |
| F8 test gaps | E2E: `record_sha256` and image `sha256` sentinels (`deadbeef…`, `c0ffee0…`) asserted absent, object key asserted absent; taken-down product and unapproved-vendor product return 404 and are excluded from the global list; a family with two models is credited twice. Unit contract: also forbids `sm.attribution` and any `x.*` / `SELECT *` / `, *`. Web `ProductPage.test.tsx` now renders the real credits section with the contact flag off. |
| F9 duplicated default | `DEFAULT_CONTACT_PREFS`, `CONTACT_KEYS`, `ContactPrefs` moved to `apps/api/src/vendor/contact-prefs.ts`; the store profile controller and `catalog/contact-prefs.ts` both import it. |
| F10 nits | Typed-query TODO added; React keys use the index; dead i18n keys `by`, `changesMade`, `licenceTerms` removed in both apps and locales; mobile `canInquire` moved to `catalog/detail.ts`. Note (F10.8): per-photo credits are shown on the product page only, the global list shows the model credit and the licence summary. Note (F10.2): no on-device smoke pass was done; do one before the PR. |

### F4 server-side inquiry guard (owner decision: yes)

- `MessagingService.openThread` (`POST /api/v1/inquiries`): when the request names a product and that product's vendor has `contact_prefs.inquiry === false`, it throws **409 `INQUIRY_DISABLED`** before the design attachment, transaction, event or mail. Only an explicit `false` blocks (same rule as the public flag, via `publicContactPrefs`). This covers `/messages/new?product=` deep links and older mobile builds.
- **Extended by owner decision (round 2): vendor-only (design) inquiries are refused too.** The check runs on the resolved vendor for every new thread (product or vendor-only), same 409 `INQUIRY_DISABLED`, before the design lookup, transaction, event or mail. Untouched: existing threads and their messages, product questions, reviews. The design-inquiry loop side effect was fixed in round 3 (below).
- Clients: the web new-message page shows a warning and disables Send when the product's vendor has inquiries off, and maps the code to a text (`apiErrors.INQUIRY_DISABLED`); the mobile new-message screen shows `messages.inquiryDisabled` for the code. TR and EN.
- Tests: unit (`messaging/object-interactions.spec.ts`, 7 new cases incl. the vendor-only design inquiry: refuses for `{inquiry:false}` with 409/`INQUIRY_DISABLED` and no transaction or mail; still opens for `null`, `{}`, `{inquiry:true}`, `{inquiry:'no'}`); e2e (`catalog-credits.e2e.ts`): inquiry to the `inquiry=false` vendor's product is 409 and creates no thread; to an accepting vendor 201; after that vendor is switched off, a second new thread and a vendor-only inquiry are 409 while a message on the existing thread is 201 and a product question is 201; the prefs are restored afterwards.
- Owner note (local only): the two seed vendors in `keyif_catalog` have been switched to inquiry ON by the owner; no code change was needed for that.

### Design-inquiry side effect fixed (round 3)

The multi-vendor design-inquiry flow now copes with vendors that have inquiries off, on web and mobile.
- **API:** `GET /api/v1/designs/{id}` adds `acceptsInquiries` (boolean, from `contact_prefs.inquiry`, missing = true) to each `cost.vendors[]` entry. `contactPrefs` was not exposed in the design response (only on product detail), so this one read-side field was needed. It is added in `DesignsService.get` only (one extra `vendor_profiles` query on read; saves and checks do not pay for it). OpenAPI is unaffected (`cost.vendors` is an open object schema). Unit tests in `rooms/designs-placement.spec.ts` (`{inquiry:false}` gives false; null and `{inquiry:true}` give true); two older rooms specs got a `vendorProfile.findMany` mock.
- **Web** (`pages/messages/NewMessagePage.tsx`, new `messaging/designInquiry.ts`): vendors with `acceptsInquiries === false` are skipped before the loop and a warning lists them (TR and EN, `messages.vendorsSkipped`); Send is disabled if nobody is left. A 409 `INQUIRY_DISABLED` during the loop marks that vendor skipped and the loop continues; any other error still aborts as before. If at least one thread opened, the user lands on the first thread with a toast naming the skipped vendors; if none opened, the page stays with the warning. Tests (`messaging/designInquiry.test.ts`, 4): partition, order, mid-loop 409 skip and continue, all refused, other error aborts.
- **Mobile** (`messaging/DesignInquiry.tsx`, `designs.ts`): same up-front skip (checkbox disabled and unchecked, per-vendor note, top alert listing the vendors), `sendDesignInquiries` records a 409 `INQUIRY_DISABLED` as `{skipped, permanent}` (never retried, not offered under "Retry failed vendors"), finish treats skipped as done, and a toast names the skipped vendors. Tests: function-level mid-loop skip (and no retry), screen-level up-front skip and mid-loop skip.
- The earlier note about a loop that stops midway no longer applies.

Round-3 results: api typecheck, api-client, web and mobile typecheck PASS; eslint on apps/api, apps/web, apps/mobile, packages/api-client exit 0; API unit 35 files / 540 tests, web 58 files / 601, mobile 41 suites / 485, all PASS; credits e2e 9 of 9 PASS on `keyif_catalog_e2e`.

### Re-run after the fixes

| Check | Result |
| --- | --- |
| typecheck api, api-client, web, mobile | PASS (all four exit 0) |
| `eslint apps/api apps/web apps/mobile packages/api-client --max-warnings 0` | PASS, exit 0 |
| API unit | PASS 35 files / 537 tests (after the round-2 extension) |
| Web unit | PASS 57 files / 597 tests |
| Mobile unit | PASS 41 suites / 482 tests |
| API e2e `catalog-credits.e2e.ts` on `keyif_catalog_e2e` | PASS 9 tests (re-run after the round-2 extension); row counts 0/86/263 before and after (clean) |
| OpenAPI regenerated (same swc temp build) | 2 paths added, 0 removed or changed; 0 schemas removed; `ProductDetailVendorResponse` changed; temp dir removed |
| Screenshots | Only the public `/credits` page was re-shot (desktop and mobile), without login: 0 non-GET requests, so no incidental writes this round. It now reads "Generated with fal-ai/sam-3/3d-objects; source photos credited per product · SAM License (Meta)". Product-page screenshots were not repeated (not needed; no login, no new view-counter writes). |
| Not run | `messaging.e2e.ts` and other suites that upload images (they write to the `keyif-catalog` bucket); covered instead by the unit tests and the credits e2e above. |

Additional files changed in this round: `apps/api/src/vendor/contact-prefs.ts` (new), `vendor/vendor-profile.controller.ts`, `messaging/messaging.service.ts`, `messaging/object-interactions.spec.ts`, `catalog/credits.controller.ts`, web `pages/messages/NewMessagePage.tsx`, mobile `app/messages/new.tsx`, both apps' locale files.

## Open questions

1. (Answered by the owner: server-side guard added for product and vendor-only inquiries, see Review fixes.)
2. (Resolved without touching seed metadata: the line is built from structured fields.)
3. Binding a real person to an importer vendor and flipping `inquiry` on remains the 05d ops step; nothing here edits it.
