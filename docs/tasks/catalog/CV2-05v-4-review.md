# CV2-05v-4 - independent review (mobile family variants)

Date 2026-10-29. Reviewed: `feature/cv2-05v-4` at bbd6f00, base `origin/main` b0ae8a3. Spec: `CV2-05v-2-6-wave2-spec.md` 6.2 and the owner answers. Reference: `apps/web/src/catalog/family.ts`, `FamilyPicker.tsx`, web `ProductCard.tsx` and `ProductPage.tsx` (05v-3a/3b). No device, simulator or server was used. No code was changed.

## Verdict: APPROVE

No blocker. The rules are a faithful mirror of the web, the three owner rules hold, and the navigation and state handling is sound. The findings below are suggestions for a follow-up or for the device pass; none needs to hold this branch back. Two of them (S1, S2) I would schedule before release.

Checks I ran in the worktree: `tsc --noEmit` (mobile) clean; `eslint --max-warnings 0` on `src/catalog`, `src/app/product` and the four new test files plus fixtures clean; mobile jest on `family`, `familyPicker`, `productCardFamily`, `productFamilyScreen`, `i18n`: 5 suites, 58 tests passed. I did not re-run the full 84-suite run or `expo export`; the implementer's record covers them and the diff touches only `apps/mobile`.

## Owner rules

| rule | result |
| --- | --- |
| Pickers never parse label text | Holds. `chip` (API) decides dot / text / photo; the allow-list and heading come from `axis`. Labels are only displayed and spoken. A test pins a colour word on a text chip and a "Seçenek 2" label on a colour chip. |
| Reviews, favourites, inquiries per variant | Holds. The screen is keyed by the slug in the route, `useProduct(slug)` has no placeholder, so `p` is always the shown member. `ask-vendor`, favourite, place, share, AR and credits all read `p.id` / `p.slug`. Nothing can use the old slug (the web review's hazard cannot occur here, see N2). |
| "₺…'den" wording | Holds for Turkish TRY: symbol first, suffix by the last spoken word. I checked the suffix function against the Turkish number words for every last digit and for 10-90, 100, 1.000, 10.000, 100.000 and 1.000.000; all correct. |

## Parity with the web (duplicated rules)

`trAblativeSuffix` and the `PICKER_AXES` set are byte-identical to the web (verified with diff). `isPickerMember`, `familyAxisFlags`, `familyHeadingKeys`, `pickerMembers`, `familyIsEffective` and `priceDelta` are the same logic. `familyPriceFrom` rounds consistently (`Intl` half-expand and `Math.round` agree for positive prices). Picker option content (label, size only for a size-flag axis, delta against the selected member, unavailable reason) matches the web. Locale keys match the web's customer keys; mobile adds `priceFromAny` and drops the web-only `photoOption` / editor keys, which is right.

Judgement on risk 1 (duplicated, not shared): acceptable for now, since the spec forbids a package change in this part. The real exposure is silent drift, because nothing ties the two copies together except two hand-written tables. See S3.

## Findings

### Suggestions (should do, non-blocking)

**S1. The card's "+N" is a dead end and the phone grid shows two options.** `swatchesThatFit` gives `floor(width / 44)` slots and keeps the last for "+N". A phone grid column (about 158-175 pt) is 3 slots, so a family shows two dots and "+5"; a family whose first member is a text chip (size families, "460 cm") shows one chip and "+N". The count is not a target, so from the list the shopper cannot reach the other options without opening the card. This honours "up to 6" literally but not its intent, and it is a visible step down from the web, which wraps. The one-row choice is defensible (equal card heights in a two-column FlatList is worth keeping), but then "+N" should do something. *Suggestion:* make "+N" a 44 pt button that opens the card's product (where the whole picker is) with the label "N seçenek daha" kept as its name. That costs one `Pressable` and keeps the row at one line. Also consider the case `slots <= 1`: `swatchesThatFit` returns zero swatches and the row is just "+memberCount" with no option shown; harmless at today's widths (needs a card under 88 pt) but worth a guard (`Math.max(2, ...)`).

**S2. Device pass is a release gate, with three specific things to listen for.** Risk 2 (not tested on a device) is accepted for the branch, because jest does assert role, name, state, 44 pt and 1.6x-safe layout props, but the following can only be settled on hardware and should be written into the QA status doc:
1. iOS: `accessibilityRole="radio"` has no UIKit trait. Check that VoiceOver says the option is a radio button and that "checked" is spoken for the selected one (the repo's tint chips use `selected`; if VoiceOver does not speak `checked`, add `selected: checked` next to it, as both are cheap and the card swatch already uses `selected`).
2. The `radiogroup` container is deliberately not `accessible`, so on iOS its `accessibilityLabel` is not spoken and on Android a non-focusable container's label usually is not either. The visible heading ("Renk") is a separate `header` element, so the group is still announced via the heading, but the group label and `accessibilityState.busy` are probably silent. That is fine functionally; just do not rely on them. TalkBack will not say "n of N" for the options.
3. Swipe the whole product screen with TalkBack and VoiceOver at 1.6x: the chips wrap (the screenshots show uneven row heights because a chip stretches to the tallest chip in its row, see N4) and the focus order should be heading, options in API order, then the tint chips.

**S3. Add a drift guard between the two copies.** A cheap option is a mobile jest test that imports `apps/web/src/catalog/family.ts` (it only has a type import from the api-client schema, which babel strips) and compares `isPickerMember` over every `FamilyAxis` value from the generated schema, `familyHeadingKeys` over all eight axes, `priceDelta` and `trAblativeSuffix` over 0-120 and the round numbers up to 1e9. If importing across apps is unwelcome, a short checklist line in the web `family.ts` header ("mirrored in apps/mobile/src/catalog/family.ts") is the minimum; today only the mobile file mentions the web. The generated `FamilyAxis` union also makes a stale allow-list easy to catch: a test that iterates the schema's axis values would fail the day CV2-12g adds `MOUNT` and someone decides whether it is a picker axis.

**S4. `router.replace` animates as a push on a stack.** Risk 3 (loader flash) is real but the flash is the smaller part. With the default stack options (`_layout.tsx` sets none for `product/[slug]`), `replace` of the same route name slides a new screen in over the old one (react-navigation's default `animationTypeForReplace` is `push`), and for an uncached sibling that screen shows the skeleton and the app bar title falls back to "Keşfet" until the data arrives. For a colour change that is more movement than the user asked for, and the scroll position returns to the top. I judge the "no stale product" trade-off correct (a placeholder would keep the old member's actions live, which is exactly the hazard the web review found) and it is not a defect, but it is worth a device look. Cheap mitigations, in order of effort: set `animation: 'none'` (or `fade`) on `product/[slug]` replace transitions; prefetch the sibling on press-in (`queryClient.prefetchQuery(['product', slug])`) so the skeleton rarely shows; or, if the product is cached, nothing is needed. If the owner prefers the web's keep-previous behaviour, it must come with `busy` on the picker and disabled actions until `slug === p.slug`; `FamilyPicker` already has the `busy` prop and the screen never passes it.

**S5. Test gaps (all small).**
- `productFamilyScreen.test.tsx` mocks `expo-router` and `useProduct`, so it proves the render-phase reset when the mocked slug changes but not what the real router does (remount or not). The comments say the gallery `ScrollView` is keyed by slug, but no test asserts `photoIndex` returns to 0 or the key change. Add one assertion (page dots: the first dot is active after the slug change) so the second half of the reset has a test.
- The nested `act` warnings: `familyPicker.test.tsx` switches language with `i18n.changeLanguage` while earlier renders are still mounted (two `console.error` blocks, line 65), and the run printed "Jest did not exit one second after the test run has completed". The record says these are pre-existing for other suites; this file adds a new instance. Unmount before switching or wrap in `act`.
- No test for a non-TRY currency with the Turkish locale ("En düşük …") on the card, only in the helper test; no test that a card from an old AsyncStorage entry (no `family` key at all) renders; no test for the "+N" case with an unavailable (`matches: false`) swatch. `toBeChecked` / `toHaveStyle` on the Pressable style function worked, so the assertions are meaningful.

### Nits

- **N1. Check glyph at large text.** The "✓" is a `Text` at 11 pt in a fixed 18 pt circle; at the global 1.6x cap it is 17.6 pt and will touch the circle's edge. Use the repo's `lucide-react-native` `Check` icon (no font scaling) or `maxFontSizeMultiplier={1}`. Same idea for the swatch text chip: `numberOfLines={1}` at 17.6 pt in a face that keeps `minHeight: 24` is fine, but the face is clipped at 88 pt wide.
- **N2. A stale-slug check for the record:** also verified that `recordRecentlyViewed` fires for the sibling only after its data arrives, and that `cardFromDetail` puts the shown member first so the recently-viewed card keeps the ring on the right dot. Stored entries keep prices from the day they were viewed; an entry whose sibling was later withdrawn opens the "product unavailable" screen. Acceptable (same as the existing recently-viewed behaviour).
- **N3. Slot arithmetic.** A text chip takes two 44 pt slots (88 pt) but its pressable is up to 92 pt (88 plus 2 pt padding each side), so a full row of text chips can overflow by a few points and the container's `overflow: hidden` clips the last chip's edge. Cosmetic; compute slots from `ceil(width_of_chip / 44)` or give the text face `maxWidth: 84`.
- **N4. Row stretch.** Chips in a wrapped row stretch to the tallest chip (see `tr-2b` screenshot: "Lacivert" is as tall as the photo chip). `alignItems: 'flex-start'` on the group wrapper would keep each chip its natural height.
- **N5. Unselected chip border** is `ink[200]` (#d9d2c8, about 1.5:1 on white). The label text is what identifies the control and the web uses the same ring colour, so this is not a failure of the "never colour alone" rule (the selected option also has the check and `checked`), but the boundary of an unselected chip is faint for low-vision users; `ink[300]` would be an easy lift.
- **N6. `accessibilityRole="list"`** on the swatch container is on a non-accessible `View` with a label and its children are buttons, not list items; on iOS the role and label are ignored and on Android it produces a collection with no item info. Dropping the role (keep the label off too) loses nothing.
- **N7. `new Intl.NumberFormat` per card render** in `familyPriceFrom` (and `formatPrice`, already so) is the most expensive call in the card render path on Hermes. `ProductCard` is `memo`ed and the row builds once per product, so I would not change it now; if a profile on a long list ever shows card mount cost, cache one formatter per locale in `catalog.ts` for both functions.
- **N8. Swatch thumbnails** use `expo-image` without `cachePolicy` or `recyclingKey` (the card photo uses `memory-disk`). In a long FlatList each visible card mounts up to 3 small images on phones; recycled cells may briefly show the previous cell's swatch. Add `cachePolicy="memory-disk"` and `recyclingKey={swatch.productId}`.

## Judgement of the implementer's open risks

1. **Rules duplicated, not shared.** Accepted, with S3 as the mitigation. The duplication is small (about 100 lines of pure functions) and currently identical.
2. **Not tested on a device.** Accepted for the branch, required before release (S2). The semantics are the right ones for React Native (`radio` with `checked`/`disabled`, one `accessibilityLabel` per option, inner text `accessible={false}` so there is a single spoken name, 44 pt `minHeight`/`minWidth`, text that grows the chip instead of clipping). The group-level label and `busy` state are probably not spoken, which does not matter because the heading is.
3. **Loader flash on `router.replace`.** Right call on state safety; the cost is the transition (S4), which should be looked at on a device and mitigated cheaply.
4. **Fewer swatches on phones.** Accepted in principle (equal card heights), but the "+N" must become actionable (S1) or the row does too little on the screen where most traffic is.

## What is good

- The chip decision is taken in exactly one place and the tests prove the label cannot change it.
- One spoken name per option, built from the label first and then size, price difference and availability, with the visual text hidden from the accessibility tree: the screen reader does not hear the label twice.
- The selected state is a ring, a check and `checked`, never colour alone; unavailable options stay focusable and give their reason in an undimmed line.
- The render-phase reset (instead of an effect) satisfies the repo's `set-state-in-effect` lint rule and works whether or not the router remounts the screen; keying the gallery by slug covers the one child that keeps its own scroll state.
- `cardFromDetail` ordering (this product first) and the allow-list on both card swatches and picker members mean a future `MOUNT` member cannot leak into the UI.
- Turkish suffix logic is correct for the whole number range, with the symbol-first form that avoids the "₺'dan" ambiguity, and the English / non-TRY path is a sensible fallback.
- The validation record is candid about what was not verified, and the screenshots match the behaviour described.

Result: **APPROVE**
