# AI-20b: existing-item suggestions in the review (web, spec rev 1)

Status: spec for architect review (reviewed together with `AI-20a-existing-suggestions-spec.md`). Owner rules: every suggestion is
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
