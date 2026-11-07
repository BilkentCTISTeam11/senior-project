# AI-20b: existing-item suggestions in the review (web, spec rev 2)

Status: rev 2 after the architect review (section 7 overrides the sections above where they differ); first reviewed (reviewed together with `AI-20a-existing-suggestions-spec.md`). Owner rules: every suggestion is
its own row, **off by default**; approved suggestions apply in the **same single undo step** as the new items; the review numbers
are honest (suggestion price changes are in the total and the budget check, D3 reversed). The mobile app shows this review in its
WebView, so no native change.

## 1. Types (`ai/ai.types.ts`)

- `AiProposal.existingSuggestions?: AiSuggestion[]` (mirror of the API contract, AI-20a §5).
- `AiSelection.acceptedSuggestions: ReadonlySet<string>` (suggestion ids). `ALL_SELECTED` and `initialSelection` give an empty set;
  nothing ever adds to it except the user's toggle.

## 2. Review model (`ai/aiReview.ts`)

- New group `suggestions` (last but one, before `finishes`; title "Mevcut eşyalar için öneriler") with rows `kind: 'suggestion'`,
  `id: suggestion.id`, `itemIds: [itemId]`, `productId`: the current product (REMOVE/MOVE) or the swap product (SWAP).
- **Drift / availability:** a row is `disabled` with a reason when the item is gone from the current scene, its product or pose
  changed since the request (`from` vs current item: productId, position within 1e-6, rotationY), or (SWAP) the swap product is not
  loaded or is unavailable. A disabled row cannot be turned on; `setRowOn` ignores it.
- `isRowOn(row)` = `acceptedSuggestions.has(row.id)`; `setRowOn` adds/removes; `setGroupOn` on the group toggles all enabled rows.
- `rowTotal(row)` = `priceDeltaTry` when on, else 0 (may be negative). Shown on the row as `+₺X` / `−₺X` (MOVE: no price).

## 3. Merge (`ai/mergeProposal.ts`)

After step 3 (new items and "Başka öner" swaps), before the finishes, apply the accepted, non-drifted suggestions to the scene
built so far, in this order:
1. REMOVE: drop the item (it has no guests and no dependants by AI-20a rule 1; a guest that appeared since the request makes the row
   drift-disabled, never a cascade).
2. SWAP: `computeReplacement(room, scene, products, itemId, products[swap.productId])` (the same pure core as "Değiştir");
   failure → `AiMergeError('SWAP_FAILED')` (the preview shows the existing swap-failed alert).
3. MOVE: set `position` and `rotationY` from `to` (FLOOR items only).
The function stays pure; `applyAiProposal` stays one `commit`, so one undo restores everything (new items and suggestions).
The step-5 lighting filter already clears fixtures of removed items.

## 4. UI (`sheets/AiReview.tsx`)

- Row: item name (current product), action text ("Duvar 3'e taşı" / "Bölge: …" for MOVE, "X yerine Y" for SWAP, "Kaldır" for
  REMOVE), the reason chip and the note (plain text node, clamped 120), price delta, a switch. Disabled rows show their reason.
  Tapping/hovering a row highlights the item in the 3D preview (`setHoveredItem(itemId)`; cleared on leave). A short hint under the
  group title: "Bunlar varsayılan olarak kapalı; açtığınız öneriler uygulanır."
- **Totals (honest numbers):** `added = next.total - current.total` already includes accepted suggestions (a removed priced item
  leaves the design's cost, a swap changes its line). The footer keeps "Önerilen: ₺added / bütçe ₺max" and the over-budget line
  (so the band check covers suggestions) and adds, when any suggestion is on, a second line "Bunun ₺Y kadarı mevcut eşya
  değişikliği" (Y = Σ accepted deltas, signed).
- The existing preview guard is unchanged: a toggle combination with a new BLOCK issue shows the issue and disables "Uygula".

## 5. Accept metric

`fireAccept(..., applied: { itemCount, totalTry, suggestionsOffered, suggestionsAccepted })` (API AI-20a §5).

## 6. Tests

- `aiReview.test.ts`: group/rows built, default off, drift (moved, swapped, removed item, missing product) disables, toggle, row
  totals signed.
- `mergeProposal.test.ts`: order REMOVE → SWAP → MOVE; unaccepted suggestions change nothing; a REMOVE of a fixture clears it.
- `ai.store.test.ts`: apply with suggestions is ONE commit; one undo restores the exact pre-apply scene; `fireAccept` counts.
- `AiSheet.test.tsx`: rows render off, toggling changes the footer total and the "mevcut eşya değişikliği" line; over budget shows.
- Playwright (mobile + desktop): a mocked proposal with 3 suggestions, toggle one, apply, undo. i18n keys in tr and en.

## 7. Rev 2: architect review items 4-6 (web)

- **4. Unsafe warnings and drift.** A new unsafe warning (`UNSAFE_WARNING_CODES`: overlaps, door/walkway clearances, the solver's
  `unsafeCodes`) naming an approved suggestion's item disables "Uygula" with its own alert (`ai-suggestion-unsafe`). With the global
  `drift` flag (the editor scene differs from the request scene) every suggestion row is disabled (`disabled.drift`).
- **5. Swap failure is per row.** `suggestionProblem` trials each SWAP with `computeReplacement` on the current scene when the
  review is built; a SWAP that cannot replace the item (or whose product is missing/unavailable) disables only its row. The merge
  skips any suggestion with a problem; a swap that still fails on the merged scene throws `SWAP_FAILED` (visible, never silent).
- **6. Apply bookkeeping.** `totalTry` is no longer clamped at 0 (approved removals can make it negative; the API DTO accepts
  -10M..10M). `applyAiProposal`'s `itemIds` (the applied-items count) excludes items changed by approved suggestions; the accept
  call carries `suggestionsOffered` / `suggestionsAccepted`.
- MOVE rows say "Yerini değiştir (önizlemede görün)"; no wall number is shown (no numbering can disagree with the server's).
- Playwright: one mobile case (the AI panel spec is Pixel-7 only) checks the group, the off/disabled state with its reason and the
  plain-text note; it is typechecked, not run here (it needs the dev API and a DB; the precedent of AI-06).

## 8. Code review (no blocker, 5 should-fix) and fixes

1. The unsafe guard is computed by the store against the same selection **without** the suggestions (`suggestionUnsafe`): new BLOCK
   or unsafe issues the suggestions alone add, so a walkway warning (it names no item) counts and an issue of the new items never does.
2. `applied.suggestionCount`: the toast and the applied card say "N mevcut eşya değişikliği de uygulandı" (never hidden behind "0 ürün").
3. A suggestion row clears its item's hover highlight when it unmounts (Apply / Discard / Close on the phone).
4. A swap that fails on the merged scene names its suggestion (`AiMergeError` message `suggestion:<id>`); that row shows why.
5. A disabled switch is `aria-disabled` (stays focusable, click is a no-op) and `aria-describedby` its reason.
- Nits: the group toggle counts enabled rows only and is hidden when none is enabled; the note is not re-sliced. Kept as is (recorded):
  the "existing items" footer line uses the server's `priceDeltaTry` while `added` uses client prices (a catalogue price change in
  between can make them differ slightly); a REMOVE row's highlight shows only while it is off (the item leaves the preview when on).
