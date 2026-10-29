# CV2-05g review — attribution surface (independent)

Reviewer: Code Reviewer sub-agent, 2026-10-28. Scope: uncommitted 05g change on `feature/catalog-v2` (05h files ignored).
Inputs: `CV2-05b-seed-import-plan.md` rev 3 (row 05g, §2.9, F12, F15, R12, R17), `CV2-05g-validation.md`, the six screenshots, the code.

## Verdict: CHANGES REQUIRED (small)

The design is sound and the privacy-critical parts are done well. Nothing found leaks private provenance, and the product Q&A/reviews
intent is respected. Four items should be fixed or explicitly decided before commit/publication: F1 (unbounded `page`),
F2 (internal field name shown publicly), F3 (web crash risk on a missing `contactPrefs`), F4 (UI-only inquiry block, owner decision).
Everything else is a suggestion or nit.

## Checks I ran (read-only, no DB, no servers touched)

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` | PASS |
| `pnpm --filter @keyif/web typecheck` | PASS |
| `pnpm --filter @keyif/mobile typecheck` | PASS |
| `pnpm --filter @keyif/api test` | PASS, 529 tests |
| web `vitest run --exclude 'e2e/**'` | PASS, 594 tests |

I did not run the API e2e (it writes rows) or the mobile jest suite; I read both test files instead.

## What is good

- Provenance SQL uses an explicit column list, `Prisma.sql` tagged templates with bound parameters for slug, id, source, limit and offset;
  `Prisma.join` for the IN list; `Prisma.empty` for the optional filter. No string concatenation. No `SELECT *`. `private_name`,
  `record_sha256`, `derivation`, `scale_evidence`, appearance attestation and receipts are not selected; the only JSON fields read are
  fixed `#>>` paths, so extra keys in `licence`/`photo_provenance` (for example `paintedInputRetained`) can never be forwarded.
- Hidden products: `forProduct` reuses the exact `PUBLIC_WHERE` of the catalogue (and the detail endpoint uses the same predicate in Prisma
  form), so INACTIVE, deleted, taken-down, non-OBJECT and unapproved-vendor products 404 on `/credits` and are excluded from the global list.
- `safeHttpUrl` (http/https only, 2048 cap, `URL`-normalised) is applied to every stored URL including licence, source, generator terms and
  photo URLs, with a licence-id fallback map for image licences. Unknown `source` values are dropped (`toModelCredit` returns null).
- No write verbs; e2e asserts 404 for POST/PATCH/DELETE.
- Fixtures in the e2e plant sentinel strings in every private column and assert absence in the response bodies; cleanup verified in the
  validation doc (row counts equal before/after).
- Mobile opens credit links only through `isHttpUrl` (defence in depth over the API filter). Mobile `canInquire` is null-safe.
- The screenshots show the right thing: credits section with author, licence link, changed/unmodified, source links, generator terms,
  credited source photo; no "Satıcıya sor" on desktop or phone; global page with three licence groups, source chips and list.

## Product-intent check (Q&A and reviews must stay open)

Verified OK. 05g hides only the `messages/new?product=` CTA (web desktop button, web phone sticky bar, mobile `ask-vendor` button).
It touches no question/review code: `reviews-public.controller.ts` (`POST products/:id/questions`, `POST/GET products/:id/reviews`) and
`ReviewsService` do not read `contactPrefs` (`contactPrefs` is referenced only in `vendor-profile.controller.ts`, `products.service.ts`
and the new files). No guard, DTO or route for Q&A/reviews changed.

Observation for the orchestrator (not a 05g defect): neither the web `ProductPage` nor the mobile product screen contains any question
or review UI today, at HEAD or after this change (`git show HEAD:...ProductPage.tsx` has zero matches). The owner requirement
"Q&A and reviews stay visible and usable" is therefore satisfied at API level only; if the owner expects customers to see/post them on
seed product pages, that needs its own task. Also note unanswered questions on a vendor nobody serves (R17) will pile up.

## Findings

Severity: B = should block commit, S = suggestion, N = nit.

### F1 (B) `page` has no upper bound; large values likely 500
`apps/api/src/catalog/dto/credits.response.ts:16-20`, `apps/api/src/catalog/credits.service.ts:292`.
`@IsInt() @Min(1)` accepts any integer, e.g. `page=1e308` (implicit conversion gives a finite "integer") or `page=9007199254740991`.
`(page - 1) * pageSize` then becomes an enormous or non-finite number bound as `OFFSET`, which Postgres/Prisma will reject as a driver error
(500) or silently turn into a huge sequential scan. The e2e only tests `page: 0`.
Fix: add `@Max(10_000)` (or derive from total) and e2e cases for `page=1000000` (expect 400 or an empty page, not 500) and `page=1e308`.

### F2 (B before publication) Internal field name is shown to the public (deviation 6)
Screenshots `desktop-credits.png` / `mobile-credits.png`: the SAM group reads "…source photo credited in photoProvenance".
This is a public CC-BY/R12 surface; an internal JSON key looks broken and leaks naming. Verbatim-stored text is a seed-data decision, but
it must be fixed before 05c/05d. Options: reword in the seed metadata (preferred, one place), or have the API/UI build the group line from
structured fields (`generator.name`, photo credit) instead of echoing `attribution`. Do not rewrite it in the UI by string replace.
Also deviation 7 (`changes` is English technical text next to a Turkish label, e.g. "mobile derivative; see modifications") is acceptable
for legal accuracy but is the same class of polish issue; leave as is, note for owner.

### F3 (B, trivial) Web reads `contactPrefs.inquiry` without null-safety
`apps/web/src/pages/ProductPage.tsx:39`: `p.vendor.contactPrefs.inquiry` throws if the field is absent (API not yet redeployed, cached
response, any other producer of `ProductDetail`), blanking the whole product page. Mobile already uses `?.inquiry !== false`.
Fix: `const canInquire = p.vendor.contactPrefs?.inquiry !== false;` and type the field optional in `catalog.api.ts:114`, or share one helper.

### F4 (S, owner decision — I recommend doing it) `inquiry=false` is enforced in the UI only (deviation 2)
`apps/api/src/messaging/messaging.service.ts:67-110` creates a thread for any visible product; `contactPrefs` is never consulted, and
`/messages/new?product=` deep links still work (web `NewMessagePage`, mobile `messages/new`). Consequences: (a) older installed mobile
builds, which do not know the field, keep showing the CTA, so the "CTA hidden" guarantee is not real for existing installs; (b) a user can
write to a vendor nobody reads, with no feedback. Spec F15 only asks for the CTA, so the deviation is acceptable for 05g, but a small
guard is cheap: in `createThread` when `productId`/`vendorId` resolves to a vendor with `contactPrefs.inquiry === false`, throw a 409
(`INQUIRY_DISABLED`) and make the deep-link page show a short notice. This also makes the existing vendor-side "inquiry" switch honest for
real vendors. Q&A and reviews must stay outside this guard. If deferred, record it in the plan as a 05d/ops follow-up.

### F5 (S) No HTTP caching and the global endpoint is heavier than needed
`credits.controller.ts` sets no `Cache-Control` (the API sets none anywhere for public GETs). `GET /credits` runs three queries per request,
including a catalogue-wide `GROUP BY` over 4 joins, and returns `groups` again on every page and every chip click. Data changes only on
import. Suggest `Cache-Control: public, max-age=300` (and CDN-friendly) on both routes, or a short in-process cache for the groups query;
optionally return groups only when `page=1`/no filter. Throttles (120/60 per minute per IP) are reasonable. Size is fine: a 50-item page is
roughly 25-35 KB; product credits are a few KB.
Related: groups are keyed by `source, licence_id, licence_url, author, attribution`; if the live ABO import ever carries per-item
author/attribution text the summary would explode toward thousands of groups. Group by licence + source only, or cap with `LIMIT`.

### F6 (S) Web credit links lack a client-side scheme check
`apps/web/src/components/catalog/CreditLines.tsx:115-127` renders any non-null `href`. Mobile checks `isHttpUrl`; web relies on the API only.
Add the same http(s) guard in `CreditLink` (cheap, and the web test can then assert a `javascript:` value renders as plain text). Existing
tests only prove the happy path on both clients: `credits.test.tsx` (mobile) tests `isHttpUrl` as a pure function but never renders a
non-http link; the web test has no unsafe-URL case. The API side is properly proven by e2e.

### F7 (S) Accessibility
- Web external links open in a new tab with no indication for screen readers; add visually hidden "(opens in a new tab)" or an icon with
  label. Repeated link text "Kaynak"/"Kaynak 1"/"Kaynak 2" is ambiguous in a links list; use `aria-label` with the product/photo context.
- Web credits page: pager has no live region or focus/scroll reset after page change; loading and error `<p>` have no `role="status"` /
  `role="alert"`; the error state has no retry (mobile has one).
- Mobile: `CreditLink` is an inline `Text` with `onPress` (about 20 pt tall, under the 44 pt target used elsewhere in the file for the
  "all credits" button), and `accessibilityHint={href}` makes VoiceOver read a raw URL. Prefer a descriptive hint ("Opens in browser") and
  accept that inline links are small, or list long link groups as separate pressable rows.
- Contrast is fine (emerald-600 `#47664a` on the cream background).

### F8 (S) Test gaps against the privacy claims
`apps/api/test/catalog-credits.e2e.ts`
- `record_sha256` is not a sentinel (`sha('b')`); add an assertion that its value is absent (also object keys / sha256 of images).
- The "hidden" fixture is only `INACTIVE`. Since the predicate is shared this is low risk, but add one `taken_down_at` and one
  unapproved-vendor product to prove "hidden-product 404" for the cases that matter for takedowns (A11).
- No test for `page` far beyond range (F1), nor for a product with two models.
`credits.spec.ts:119-138` greps the service source for forbidden names; useful, but it can be bypassed by `SELECT *`-like constructs
(only `sm.*`/`si.*` are listed). Consider also asserting no bare `*` in the SQL.
Web: `ProductPage.test.tsx` proves the CTA text disappears but mocks the whole credits section, so no test shows the section renders for a
real page with the F15 flag off.

### F9 (S) OpenAPI and older clients
`contactPrefs` is a new required property on `ProductDetailVendorResponse`. Responses only gain a field, so deployed mobile builds
(which use `openapi-fetch` with no runtime validation) keep working; they simply do not hide the CTA (see F4). Regenerated clients are
consistent (structural diff in the validation doc: 2 paths added, none removed or changed). Making it required in the schema is correct
because the server always sends it. Mobile test fixture was updated accordingly. No action beyond F3/F4.
`contact-prefs.ts` duplicates `DEFAULT_CONTACT_PREFS` from `vendor/vendor-profile.controller.ts`; extract one shared constant so the
two "default on" rules cannot drift.

### F10 (N) Smaller items
1. Raw SQL instead of Prisma (deviation 1) is acceptable and well contained; leave a TODO to move to typed queries after `prisma generate`.
   Beware the raw column names against the schema: verified `catalog_source_*` columns match `schema.prisma`.
2. Deviation 3 (swc temp build for OpenAPI) and 4 (incidental `view_count`/interaction rows in `keyif_catalog`, a dev DB) are acceptable;
   already disclosed. Deviation 5 and 8 (skipped bucket-writing suites; no native run) are acceptable but mean no on-device check of the
   mobile screens exists; please do one smoke pass before the PR.
3. React key collisions: web `CreditsPage.tsx:341` (`slug|licenceId|sourceUrl`) collides for a product with two models and null source URL;
   `CreditLines.tsx:214` and mobile `CreditLines.tsx:76` key image links by `sourceUrl`, colliding on duplicate URLs. Use the index.
4. Dead i18n keys in both apps and both locales: `credits.by`, `credits.changesMade`, `credits.licenceTerms`. TR/EN parity otherwise
   complete; plural `products_one/other` present in both; `common.previous/nextItem` exist on both clients.
5. `canInquire` lives in `mobile/src/catalog/credits.ts`, unrelated to credits; move to a contact/detail helper.
6. Mobile `app/credits.tsx` and the `Stack.Screen name="credits"` sit inside the `customer` guard; guests are customers there, so the screen
   is reachable (matches the guest profile link). Fine.
7. Web product page: credits section is in the right column after the vendor-site link; on phones it is below the 3D/gallery and above the
   sticky bar. The full-page screenshot `mobile-product-sam.png` shows the sticky bar overlapping the section only because of full-page
   capture; `pb-28` reserves the space in real scrolling.
8. A product with several photo credits shows credits for photos only on the product page; the global list shows the model credit and the
   group summary only. Acceptable for CC-BY since the credit is on the page where the photo is shown; mention in the docs.

## Deviations 1-7: acceptability

| # | Verdict |
| --- | --- |
| 1 raw SQL | Accept (see F10.1). |
| 2 UI-only CTA hide | Accept for 05g, recommend F4 guard soon; owner decision. |
| 3 swc OpenAPI export | Accept. |
| 4 incidental dev-DB writes | Accept (disclosed, dev DB only). |
| 5 bucket suites not run | Accept. |
| 6 SAM text mentions `photoProvenance` | Not acceptable for publication, see F2. |
| 7 English `changes` text | Accept, owner polish item. |

## Suggested order

F3 and F1 (minutes), then F2 (seed text, orchestrator), F6/F7/F8 tests and a11y, then decide F4 and F5.

---

# Verification (round 2, 2026-10-28)

Scope: implementer's "Review fixes", round 2 (vendor-only guard) and round 3 (design-inquiry flow, `acceptsInquiries`), checked against the code.
Read-only; no DB, no servers, 05h files ignored. API e2e and mobile/web e2e were not run (they write rows); I read the tests.

## Checks run

| Check | Result |
| --- | --- |
| typecheck api, api-client, web, mobile | PASS (no output beyond the tsc command lines) |
| API unit | PASS 35 files / 540 tests |
| Web unit (`--exclude 'e2e/**'`) | PASS 58 files / 601 tests |
| Mobile unit | PASS 41 suites / 485 tests |

## Original findings

| # | Status | Evidence |
| --- | --- | --- |
| F1 page bound | FIXED | `dto/credits.response.ts:20` `@Max(10_000)`; e2e cases listed in the validation doc (10001, 1e6, 1e308, 2^53-1 give 400). |
| F2 internal field name | FIXED | `credits.ts` `creditLine()` builds the line from structured fields; `attribution` no longer echoed. Group SQL (`credits.service.ts:126-130`) groups by source, licence id and URL, so group count is bounded; `sm.attribution` is on the forbidden list. Screenshot text now reads "Generated with fal-ai/sam-3/3d-objects; source photos credited per product". |
| F3 web null-guard | FIXED | `contactPrefs?.inquiry !== false`. |
| F4 server guard | FIXED, see V1-V4 below | `messaging.service.ts:88-95`. |
| F5 caching | FIXED | `@Header('Cache-Control','public, max-age=300')` on both routes; Nest applies it only to successful responses, so 404s are not publicly cacheable. |
| F6 web scheme check | FIXED | web `CreditLink` renders non-http(s) as plain text; tests for `javascript:` and `data:`. |
| F7 accessibility | FIXED | web aria-labels start with the visible text (label-in-name satisfied) and add the context and "opens in a new tab"; live regions and retry added; mobile hint no longer exposes the URL. 24 pt inline target is the best RN allows; accepted. |
| F8 tests | FIXED | sentinels for sha, taken-down and unapproved-vendor 404, two-model family, wildcard ban in the contract test. |
| F9 duplicate defaults | FIXED | `vendor/contact-prefs.ts` is the single source. |
| F10 nits | FIXED | dead keys removed, keys by index, `canInquire` in `catalog/detail.ts`. |

## F4 guard and design-inquiry flow: review

Good:
- `openThread` is the only creator of inquiry threads (`messaging.controller.ts:92` is its only caller). The check runs on the resolved vendor for
  both product and vendor-only requests, before the design attachment, transaction, interaction event and mail. No thread, event or mail is created
  on refusal. Existing threads, messages, product questions and reviews do not pass through `openThread`, so they are unaffected (the e2e proves
  a message on an existing thread and a product question still return 201 after the vendor is switched off).
- Only an explicit `false` blocks (`publicContactPrefs`); null/`{}`/non-boolean stay open, so ordinary vendors and the existing messaging suites
  are unaffected.
- `DesignsService.get` is called only from `designs.controller.ts:56`, so `acceptsInquiries` cannot leak into the stored design attachment
  snapshot (`designAttachment` uses `catalogFor`, not `get`). The extra query is skipped when there are no vendors and is one indexed `IN` lookup.
  A save/check response lacks the flag; both clients treat "absent" as accepts and fall back to the 409 path, so a stale cache degrades safely.
- Web: up-front partition, mid-loop 409 skip, Send disabled when nobody is left, toast naming skipped vendors, INQUIRY_DISABLED text. Mobile:
  checkbox disabled/unchecked, per-vendor note, alert, skipped results are `permanent` so they never appear under "Retry failed vendors", `finish`
  counts skipped as done. TR/EN keys exist in all four locale files.

### V1 (S) Vendor (store) ratings become unreachable for guarded vendors
`reviews.service.ts:81-84`: rating a store requires an existing `inquiryThread` with that vendor. With new threads refused, nobody can rate an
`inquiry=false` vendor. Product reviews are not affected (eligibility is a `PLACE` or `INQUIRY` interaction; `PLACE` is written when a design
containing the product is saved, `designs.service.ts:210`), so the owner's "reviews stay open" holds for product reviews. Store ratings of the two
importer pseudo-vendors are arguably meaningless, but the owner should know, and a real vendor who has switched inquiries off cannot be rated by
new customers. Option: also accept a `PLACE` of one of the vendor's products as store-rating eligibility, or document it as intended.

### V2 (S) Behaviour change for existing real vendors
`contactPrefs.inquiry` already existed as a vendor setting that had no public effect. On deploy, any real vendor who earlier switched it off will
silently stop receiving new inquiries. That is the intended meaning of the switch, but it belongs in the release/ops note (05h runbook or PR text).

### V3 (S) Mobile single-product composer has no up-front block
`apps/mobile/src/app/messages/new.tsx:51-56`: a deep link `/messages/new?product=...` shows the composer and the user only learns about the refusal
after typing and sending (web disables Send and warns up front). The product object (with `contactPrefs`) is already loaded there; use `canInquire(p)`
to show `messages.inquiryDisabled` and disable the composer. The server guard keeps this safe, so it is polish.

### V4 (N) Smaller items
1. Message text says "product inquiries" but the guard also covers design inquiries; "is not taking inquiries right now" would be accurate.
2. Pre-existing: if the web design loop fails with a non-409 error after some threads were created, `sendDesignInquiries` throws and the created thread
   ids are lost; a retry would duplicate threads to the vendors already contacted (mobile retains successes across retries). Not a regression, but
   now that the loop is a separate helper it is cheap to return partial `threadIds` with the error.
3. In the all-vendors-skipped-mid-loop case on mobile the user ends on the screen with only the alert; acceptable, no thread is created.
4. The guard runs before the design ownership check, so a request for someone else's `designId` against a guarded vendor returns 409 instead of 403.
   The flag is public data, so there is no information leak.

### V5 (S) Unrelated formatting churn in the working tree
Pure prettier-style reformatting (no behaviour change) in files outside 05g: `apps/web/src/components/catalog/AssetRecessControls.tsx`,
`FavoriteButton.tsx`, `HomeModules.tsx`, `ProductCard.tsx`, plus a whole-file reformat of the untouched parts of `pages/messages/NewMessagePage.tsx`
(and `ProductPage.tsx` hunks). This bloats the diff, hides the real change and risks merge conflicts with the CV2-03/09 work that owns
those files. Revert the four untouched-by-05g files (`git checkout -- <file>`; confirm first that they carry no other agent's work, the diff
shows none) and reduce `NewMessagePage.tsx` to the functional hunks if the formatter was not mandated.

## Verdict (round 2): APPROVE, with V5 to be cleaned before commit

All of F1-F3 and F5-F10 are fixed in code, the F4 guard is correct, narrowly scoped and covers the product, vendor-only and design flows without
touching existing threads, questions or reviews, and the design-inquiry clients handle skipped vendors on web and mobile. Typecheck and unit suites pass.
Before committing: revert the unrelated formatting changes (V5). V1-V3 are decisions or polish and may follow separately (V1 and V2 should at
least be recorded for the owner).
