# CV2-05v-4 - validation (mobile family variants)

Date 2026-10-29. Spec: `CV2-05v-2-6-wave2-spec.md` rev 3, section 6.2 and the owner answers (Q1 chip kind and photo chip, Q7 per-variant reviews/favourites/inquiries, Q6 "from" price).
Branch `feature/cv2-05v-4`, based on `origin/main` b0ae8a3 (PR #40 = web 05v-3a/3b). Mobile app only (`apps/mobile`): no API, schema, web or package change. Nothing pushed.

## What changed

| area | change |
| --- | --- |
| `src/catalog/family.ts` (new) | Types from the generated api-client (`ProductCard['family']`, `ProductDetail['family']`), so no package change. Pure rules mirroring `apps/web/src/catalog/family.ts` (which is not in a package, so it could not be imported): `isPickerMember` allow-list of the eight axes (a future `MOUNT` or unknown axis is never offered), `familyAxisFlags`, `familyHeadingKeys` (`Renk · Malzeme · Boyut`, else `Seçenekler`), `pickerMembers`, `familyIsEffective`, `priceDelta`, `trAblativeSuffix`; plus `familyPriceFrom` ("₺58.900'den"), `swatchesThatFit` and `cardFamilyFromDetail` (recently-viewed card summary, this product's swatch first, at most 6). |
| `src/catalog/FamilyPicker.tsx` (new) | Group with `accessibilityRole="radiogroup"` and the heading as its label; every option is a `radio` with `accessibilityState.checked/disabled`. Chip kind from the API `chip` field only (colour dot, text chip, the member's own 56 pt photo), never from the label, so a photo chip reads `Seçenek 5 · duvara monte`. One spoken name per option: label, then size (only when the member's own axis has a size flag), then the price difference against the selected option ("+3.000 ₺"), then "Şu an yok" for an unavailable option (which stays focusable and cannot be chosen). Selected = 2 pt ring + check mark + `checked`, never colour alone. Options are at least 44 x 44 pt and wrap; labels use `Text` (the app's global 1.6x font-scale cap) and `minHeight`, so large text grows the chip instead of clipping it. Fewer than two picker members renders nothing. |
| `src/catalog/ProductCard.tsx` | Swatch row below the price, outside the card's tap targets: colour dot / text pill / round 24 pt photo, 44 pt slot each, ring on the card's own product, `matches: false` dimmed and disabled with "seçili filtrelere uymuyor" in its name, tap opens that member (`router.push`). **One row only**: as many 44 pt slots as the card is wide (a text chip takes two), at most 6, and when the family has more options the last slot is "+N" (screen reader: "N seçenek daha"). Price is "₺min'den" (Turkish TRY: symbol first, suffix by the last spoken word of the number) or "from ₺min" (English and other currencies) when `priceMin < priceMax`; the card's accessible name carries the same text. |
| `src/app/product/[slug].tsx` | Picker above the tint chips (which stay a separate group, unchanged); choosing an option `router.replace`s to the sibling slug (no history entry per option). The page shows the sibling's own photos, 3D, dimensions, price, vendor block, credits and actions by construction (slug-keyed query). Tint choice and gallery position reset when the shown product changes (render-phase reset, the gallery `ScrollView` is keyed by slug). |
| `src/catalog/searchState.ts` | `cardFromDetail` maps `detail.family` (was a placeholder `null`), so the recently-viewed list shows the swatches and from-price. |
| `src/i18n/locales/{tr,en}.json` | `catalog.family.*`: `colour`, `material`, `size`, `options`, `more`, `priceFrom`, `priceFromAny` (non-TRY or English), `openOption`, `notMatching`, `unavailableOption`, `moreOptions_one/other`. Turkish casing checked by hand (`Renk`, `Malzeme`, `Boyut`, `Seçenekler`, `Şu an yok`, `seçili filtrelere uymuyor`; no uppercase transform). `i18n.test.ts` (key parity, duplicate-key check) passes. |

Reviews, favourites and inquiries stay per variant (Q7): the screen reads them from the shown product's id/slug, and the existing `ask-vendor`, favourite and place actions use `p.id`/`p.slug` of the shown member. `product/[slug]/media.tsx` is unchanged (asserted: it opens the shown sibling's own media).

## Editor: nothing needed on the native side

The editor swap (05v-3b) runs inside the web editor WebView (`FamilyOptionsSection`, `useProductFamily`). It only calls the public API with the same injected access token and the existing `products/batch` and `products/:id/family` routes; it does not ask the host for anything new. The one host contract that touches products is the bridge's `/p/<slug>` mapping, which resolves a sibling slug like any other (`mapWebPathToRoute`, unchanged, `SLUG` pattern accepts it). No bridge change, no protocol change, no new native module, so no native rebuild.

## Tests

New (mobile jest): `family.test.ts` (allow-list incl. `MOUNT`/unknown/null, heading keys, flags, price delta, ablative suffix table, `familyPriceFrom`, `cardFamilyFromDetail`), `familyPicker.test.tsx` (tr/en headings incl. generic and size-only, radio roles and checked state, ring + check, photo chip name with the mount phrase, size and price-delta text, 44 pt targets, select / selected no-op / unavailable announced and disabled, `MOUNT` dropped, nothing below two options, busy, chip chosen by API field not by label text), `productCardFamily.test.tsx` (Turkish and English from-price, suffix cases 19.800 / 10.000 / 40 / 70 / 60, equal prices and no family keep the card price, accessible name, 6-swatch cap and "+N", one-row fitting at 170 / 220 / 330 pt incl. two-slot text chips, nothing before layout, swatch names for photo chips and navigation, dimmed non-matching swatch, `MOUNT` swatch never drawn), `productFamilyScreen.test.tsx` (picker above the tint chips, selected state and price, `router.replace` with the sibling slug and no `push`, shown option is a no-op, sibling data and tint reset on slug change, no picker without an effective family, recently-viewed card carries the family, media viewer on a sibling). Shared fixtures: `src/__tests__/helpers/familyFixtures.ts`.

Checks run in this worktree (CI order, CI env written to an untracked `.env` with scratch values; nothing connected to a database):

| check | result |
| --- | --- |
| `pnpm install --frozen-lockfile` | ok |
| `pnpm --filter './packages/*' build`, `pnpm db:generate` | ok |
| `pnpm lint` (`--max-warnings 0`) | ok (the repo's `react-hooks/set-state-in-effect` rule rejected a first draft; fixed with the render-phase reset) |
| `pnpm typecheck` (all workspaces) | ok |
| `pnpm test` (all workspaces; first pass, before the follow-up) | ok: 13, 137, 622, 465 (+4 skipped), 1,020 web (+1 skipped), 533, 407 (+3 skipped), **mobile jest 84 suites, 1,213 passed** (+1 todo; the other workspaces were run before the one-row swatch change, which touches only `apps/mobile`, and mobile was re-run after it) |
| `expo export --platform all` (CI `mobile-export` step, `apps/mobile/.env.example`, re-run on the final tree) | ok: web, iOS (hbc) and Android (hbc) bundles |

## Screenshots (`docs/tasks/catalog/screenshots/05v-4/`, 390 x 844 at 2x, Turkish `tr-*` and English `en-*`)

Rendered from `expo export --dev --platform web` (a dev bundle is required: the production web bundle refuses the dev-only web token storage by design, `tokenStorage.web.ts`), served from a static server on scratch port 8091 and talking to a **fixture-only mock** of the catalogue endpoints on 3241 (`products`, `products/:slug`, `credits`, `categories`, `favorites/ids`; two families, a plain product; images are generated SVGs). This is not the real API: it shows layout, chip kinds, labels and the replace navigation, not data from the catalogue.

- `*-1-cards.png`, `*-1b-cards-scrolled.png`: family cards with the one-row swatches ("+5"), "₺58.900'den" / "from ₺58,900", plain cards unchanged, and a "Bulut puf" card whose second swatch is dimmed (does not match the filter).
- `*-2-product-gri.png`, `*-2b-product-gri-scrolled.png`: product screen with the picker (colour dots, text chips "Deri" and "460 cm" with size and price delta, photo chip "Seçenek 5 · duvara monte" with the member's photo) above the vendor block; the selected option has ring and check.
- `*-3-product-photo-option.png`: after tapping the photo option the screen replaced itself with the sibling (its photo, ₺61.900, deltas recomputed against it, check moved).

The card photos are blank in these screenshots: `expo-image`'s web cross-dissolve does not finish in headless Chromium (the `<img>` is in the DOM, the request returned 200, and plain cards are blank too). The product screen photo and the photo-chip thumbnails render. Not changed here.

## Review follow-up (`CV2-05v-4-review.md`, APPROVE with suggestions) - applied on the same branch

- **S1** The card's "+N" is a 44 pt button (`card-swatch-more-<slug>`, name "N seçenek daha, <product>") that opens the card's product, where the whole picker is. `swatchesThatFit` never returns an empty row: a card too narrow for two slots still shows its first option (tests at 60 pt, text-first family, dimmed swatches). The pointless `list` role on the swatch container was dropped (N6).
- **S2** Radio options set `selected` next to `checked` (VoiceOver has no radio trait and speaks `selected`, TalkBack `checked`); tests pin both. Device release gate below.
- **S3** Drift guard: `familyDrift.test.ts` imports the web `apps/web/src/catalog/family.ts` (cross-app import works in jest) and compares `isPickerMember`, `familyAxisFlags`, `familyHeadingKeys`, `pickerMembers`, `familyIsEffective` over every `FamilyAxis` value read from the generated schema plus `MOUNT`, unknown, empty, null; `trAblativeSuffix` over 0-1200, every round number up to 1e9 and other spot values; `priceDelta` over a range. A second test fails when the schema gains an axis (e.g. CV2-12g `MOUNT`) that the mobile allow-list neither includes nor lists as a deliberate exception. No change to the web file (the mobile header names the test; a web-side comment is optional).
- **S4** The sibling `router.replace` carries `swap=1` and the previous product name; `_layout.tsx` fades that transition instead of sliding a new screen in, the app bar keeps the previous title while the sibling loads (the `name` param is honoured only together with `swap`, at most 120 characters, and only until the data arrives), and the picker gets `busy={product.isFetching}`. The no-stale-product design is kept (no placeholder data).
- **S5** Tests: gallery position resets when the slug changes (`product-photo-dot-*`), title carry-over and ignored stray `name`, picker `busy`, non-TRY Turkish card ("En düşük …"), a card stored without a `family` key, "+N" with dimmed swatches. The act warnings of the new suites are gone: language switches run inside `act` (`setLanguage` in the fixtures); the full run still logs three act warnings from the old `scanSummary` suite (not touched here) and no longer prints "Jest did not exit".
- Nits: `Intl.NumberFormat` is cached (card "from" price and `formatPrice`); swatch and picker thumbnails use `cachePolicy="memory-disk"` and `recyclingKey`; the unselected chip border is `ink-500` (4.5:1 on white, was 1.5:1) with the selected 2 pt ring keeping its size (1 pt + 1 pt margin when unselected); text-chip face `maxWidth` 84 so two slots (88 pt) cannot overflow; chips keep their natural height in a wrapped row (`alignItems: 'flex-start'`); the check glyph ignores font scaling (`maxFontSizeMultiplier={1}`).
- Re-run: lint (0 warnings), `tsc --noEmit` (mobile), mobile jest 85 suites, 1,226 passed (+1 todo), `expo export --platform all`; screenshots regenerated.

## Device release gate (not testable here; do before release)

On a real iPhone (VoiceOver) and a real Android phone (TalkBack), each with system text at the largest setting and with the app's 1.6x cap:

1. Product screen of a family with colour, text and photo chips: swipe through the screen. Expected order: heading ("Renk · Malzeme · Boyut"), the options in API order, then the tint chips. Each option is spoken once: label, then size / price difference / "Şu an yok", and announced as a radio button, with the selected one spoken as selected/checked (iOS: `selected`, Android: `checked`). Record what each platform actually says.
2. Choose another option: the screen fades to the sibling, the title stays, the loader gives way to the sibling's own photos, price, size and vendor block; focus lands sensibly (note where) and the previous option is not announced again.
3. Card list: each family card's swatches are separate stops with a name ("<product>: <label> seçeneği"), a dimmed swatch is announced as unavailable, "+N" reads "N seçenek daha, <product>" and opens the product. Touch each swatch and "+N" on the smallest supported phone: 44 pt targets, no mis-taps between neighbours.
4. At the largest text size: chips wrap and grow (no clipped label, check mark stays inside its circle), text-chip swatches on the card do not push "+N" off the row, rows of the grid keep equal heights.
5. A photo chip ("Seçenek 5 · duvara monte"): the label is spoken, the thumbnail is not announced separately.
6. Large lists: scroll a screenful of family cards; swatch thumbnails must not show the previous cell's image (recycling).

## Open risks

- **Shared logic is duplicated, not shared.** `apps/web/src/catalog/family.ts` is app code, not a package, and the mobile `AGENTS.md` forbids package changes unless a spec lists them; so `apps/mobile/src/catalog/family.ts` mirrors it and both carry the same unit cases. A later move of these pure rules into `packages/` (api-client or a new small package) would remove the drift risk; it needs an owner/architect go because it touches a package.
- **Not verified on a device or simulator** (not allowed here): VoiceOver/TalkBack reading of `radiogroup`/`radio`, the 44 pt targets on real hardware, and large-text behaviour (global 1.6x cap) are covered by role/label/style assertions in jest and by the web export only. React Native maps `radio` to a platform role, and the group container is deliberately not `accessible` (else the options would merge into one stop), so how the group is announced differs per platform. A VoiceOver and a TalkBack pass is advised before release.
- **The sibling screen shows the loader, not the previous product** (now faded, with the previous title kept). `router.replace` to the same dynamic route creates a new screen, so the new product's query starts empty and shows the skeleton briefly (instantly when the sibling was cached). The web keeps the previous product visible; on mobile that placeholder would have shown another member's content under the new slug for a moment, which the web review showed to be hazardous (inquiry used the old slug), so it was left out on purpose.
- **Swatch count depends on the card width.** A phone grid column (about 170 pt) fits two swatches and "+N"; a family with four colours shows two. The alternative (wrapping to two rows, as the web does) made family cards taller than their neighbours. Spec says "up to 6", which this honours.
- For Turkish non-TRY currencies the "from" label uses "En düşük {price}" (the ablative suffix after a currency symbol or code is ambiguous); the catalogue is TRY-only today.
- The "from" price and picker deltas assume prices in whole liras (as the web does, `Math.round`).
- Mobile jest still logs three pre-existing `act` warnings from `scanSummary.test.tsx`.
- The `swap` and `name` route params appear in the screen's URL on Expo web; they are ignored when the product has loaded.
