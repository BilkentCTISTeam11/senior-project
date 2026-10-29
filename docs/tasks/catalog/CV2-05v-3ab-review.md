# CV2-05v-3a / 3b - independent review

Branch `feature/cv2-05v-3ab` at 10f7cea (base main 7d70c08). Reviewer: Claude (Code Reviewer), 2026-10-29.
Spec: `CV2-05v-2-6-wave2-spec.md` sections 5, 5.1, 6.1, 10. Record: `CV2-05v-3ab-validation.md`.

## Verdict: APPROVE (no blockers; five suggestions worth taking before the PR)

Web-only change, no API/schema/scene-engine diff, as claimed. The store logic is sound: in-place and re-mount swaps each commit once, so each is one undo step. The item id and pose are kept and `variantId` becomes null. The guard order matches the spec. Q5 (notice + undo, no nudge), Q7 (per variant by construction), Q9 (FLOOR<->WALL re-mount, SURFACE/CEILING refused) and "never parse labels" are all honoured.

## What I ran

- `pnpm typecheck` in apps/web (incl. e2e tsconfig): clean.
- eslint `--max-warnings 0` on `src/catalog`, `src/components/catalog`, `src/editor`, `src/pages`: clean.
- vitest on the same folders: 89 files, 942 passed, 1 skipped.
- en/tr: every `editor.family.*` / `catalog.family.*` key used in code exists in en.json, and en and tr have the same new keys. The only en/tr key differences are old plural-style keys unrelated to this change.
- I read the screenshots (card swatches and swap sheet, phone) and the fixture SQL.
- I did **not** run the Playwright family spec. I judged the static review plus the implementer's 12/12 record sufficient and did not build a scratch stack. This is not independent evidence for the e2e.

## Findings

### 🟡 1. `familySwapRefusal` does not check that `current` is the item's present product
`editor.store.ts` `familySwapRefusal`: the sibling test is `current.familyId !== product.familyId`, but nothing checks `current.id === item.productId`.

`FamilyOptionsSection.choose` fetches `[item.productId, member.productId]` from the **prop** `item`, awaits, then calls `swapFamilyMember(item.id, candidate, current)`. If the scene item changes product during the await (another replace, or an undo), the stale `current` still passes the family check. The item could then be swapped to a sibling of its *former* product, which may be a different family.

The window is narrow because the sheet is modal. The fix is one line: refuse with `notSibling`/`swapFailed` when `current.id !== item.productId`, and add a unit test. The same check covers "navigating while loading". The scene lookup by id already makes a removed item fail safely, and the read-only guard returns `undefined`, which the component handles.

### 🟡 2. Misleading test: "refuses the re-mount as a whole when a hosted guest cannot be re-based"
`editor.family.test.ts` ~l.474: the title and comment promise a refusal, but the body asserts `swap(wallOnly).ok === true`, so the refusal path of `carryAndRelevel` in `remountForSwap` is untested.

Related parity gaps with `replaceItem` in `remountForSwap`:
- it does not re-check the host capability (`carriesItems` / `acceptsRecessed`);
- it does not drop `lighting.fixtureItemId` / `fixtures` when the sibling is not a fixture.

Siblings share a category, so the capabilities and fixture type should match, as the spec says. Please add a real refusal test (a recess guest that loses its support) and a one-line comment recording that assumption.

### 🟡 3. Contrast and informational opacity
Computed from `styles.css`:
- `text-warning-600` (#b7791f) at `text-xs` on white is about 3.6:1, and lower on ink-50. This is used for the swap error in `FamilyOptionsSection`. It fails AA for small text. Use `danger-600` (about 6:1) or a darker warning token.
- Disabled options get `opacity-50` on the **whole** button, including the visible reason (for example "Bu seçeneğin 3D modeli yok."). Disabled controls are exempt from contrast, but the reason is the information a sighted user needs. Dim only the chip face, and keep the details at full contrast.
- Swatch and colour-dot rings use `ring-ink-300` / `border-ink-300` (#b8afa4, about 2.2:1 on white). A white or cream colour is likely in furniture, and its edge is then below the 3:1 non-text boundary. Use an inner dark hairline or `ink-500`.
- Minor: in the screenshot, "Siyah" and "Siyah · Zemin" are indistinguishable dots. The name is in the accessible name and `title`, so this is only a visual hint that colour-only chips have limits. Consider a small mount glyph when labels differ only by the mount phrase.

### 🟡 4. `keepPreviousData` is global to `useProduct`
Any navigation to an unrelated product (related items, deep links) now shows the previous product, `aria-busy`, with place/inquire disabled. Favourite and review actions stay enabled on the old product while the URL shows the new one. The validation doc notes this as an open risk. Cheap narrowing: `placeholderData: (prev) => prev && prev.family?.members.some(m => m.slug === slug) ? prev : undefined`. Sibling navigation then keeps the old page, and everything else shows the normal loader.

### 🟡 5. Sheet closes after every successful swap (deviation 5)
Reasonable on a phone (the sheet covers the viewport) and focus returns to the opener via `Sheet`. But a silent in-place colour swap gives no confirmation, and trying three colours means reopening three times. Accept for v1, but consider keeping the sheet open on `md+` when no notice is raised. Also, `PlacementNotice` uses the same key for a second swap within 10 s, so the timer does not restart. React sees no change, so the second notice and its undo can vanish early. A nonce or `key` on the effect would fix it (💭 for the notice alone).

### 💭 Nits
- `catalog.family.moreOptions` en: "{{count}} more options" reads "1 more options". Use `_one/_other`.
- The Turkish "₺58.900'den" suffix follows the last spoken *number* word (correct for all digits/tens/hundreds/thousands/millions I checked). Reading the symbol first would give "lira'dan"/"liradan". The number-based choice is common usage, but have a native reader confirm it. Also, `trAblativeSuffix` ignores currency: any non-TRY product would be wrong (not currently possible?).
- Unused keys: `editor.family.anchorRefused`, `editor.family.current`, `catalog.family.selected`.
- In `FamilyOptionsSection`, the wall guard uses the *current* product's `categorySlug` while the store uses the candidate's. This is harmless, since the store re-judges on fresh data, but the two should be the same call.
- A withdrawn *current* member is both `checked` and shown as disabled with "Şu an yok". Skip the disabled state when `checked`.
- `CatalogSheet.add` guards only per id, so two different swatches tapped back to back can add two items. This is not new behaviour, but there are now more targets.
- The e2e fixture SQL is reasonable: only `e2e-fam-%` rows, idempotent, cloned from seed products, and covers colour/material/size/photo plus one wall and one floor mirror. Add a guard at the top (`DO $$ BEGIN IF current_database() NOT LIKE '%e2e%' THEN RAISE EXCEPTION ...`) so it cannot be run on a dev or live DB by accident. CI does not run it, so the guard and the README line matter. The spec skips itself without the fixture, which is fine.

## Per-focus answers

- **Undo/redo:** `replaceItem` and `remountForSwap` each commit once, and `addProducts` is a plain `set`, so there is one history entry. `undo` clears family notices. The "Geri al" button runs `undo` then `clear`. Redo works and raises no notice (acceptable).
- **Save round trip / id / PLACE:** the id is stable and `dirty` is set by `commit`. Server PLACE accounting keys on `(id, productId)`, so a swap counts once. A->B->A counts twice, as documented in 2c.
- **Validation / collisions:** before/after comparison by `code|itemIds` is sensible. A BLOCK that already existed with the same key raises no `sizeBlocked` (deviation 3). I accept this, because the issue banner still shows. `ITEM_OVERLAP` as a WARNING gives `sizeChanged` (deviation 4), also fine. The in-place swap validates against the cached product when it was already cached (`replaceItem` only calls `addProducts` for uncached products). That is pre-existing and slightly inconsistent with the fresh size used for placement. Consider `addProducts([product])` unconditionally in `swapFamilyMember`.
- **Lazy loading / stale state:** the family is fetched only when the sheet opens (`refetchOnMount: 'always'`). Loading, retry and empty states exist. `busy` guards double taps in the sheet, because discrete events flush between clicks. Finding 1 closes the remaining stale-`current` hole.
- **Q9 / plan:** `familySwapPlan` matches spec 5.1. The `inPlace` rule wins when the sibling allows the current anchor. Fresh `wallMountRefusal` with the room's walls is applied for WALL in-place and for re-mount to WALL (F4).
- **Deviations 1-7:** all acceptable. 1 (signature without state/current) is fine, since the decision needs neither. 2 (new `variantReset` key) is fine. 6 (catalog.spec excludes swatch links) is correct. 7 (label kept verbatim) is required by the no-parsing rule. 3 and 5 are covered above.
- **Accessibility:** the radiogroup roles, `aria-checked`, `aria-labelledby` heading, roving tabindex, Home/End/arrow focus movement, and Space/Enter choose (arrows move focus only, which is justified because choosing navigates) are good. Disabled options stay focusable with `aria-disabled` and a described reason. 44 px targets are met. The selected state is ring + check, never colour alone. Six swatches wrap to two rows at phone width, which is acceptable. See finding 3 for contrast.
- **Performance:** card swatches use the list payload (no extra fetches), the editor fetches the family only on sheet open, and the catalogue sheet swatch fetches one product on tap. No concerns.

## Praise
Allow-list `isPickerMember` (instead of `!== 'MOUNT'`), keeping the swap as a pure plan plus one commit, real-i18n component tests, and the honest "open risks" list in the validation doc.
