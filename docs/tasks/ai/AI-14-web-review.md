# AI-14 web review (F11, F7, F8 web): independent code review

Date: 2026-11-02. Scope: uncommitted `apps/web` diff on `feature/ai-assistant` (12 files). The `apps/api` changes were not reviewed.
Evidence: `pnpm run typecheck` exit 0; full web `vitest run`: 107 files, 1258 passed, 1 skipped.

**Verdict: ship.** There are no blockers. Item 1 is worth a small follow-up. Item 2 is a pre-existing bug that F11 now makes visible.

## Findings

### Suggestions

1. **Variant matched by name can collide.** `aiReview.ts:322-323` (`lineKey`) and `:353`/`:372`.
   - `summarizeCost` groups lines by **variant id** (`packages/scene-engine/src/cost.ts:129`), but the client keys them by `variantName`.
   - Failure: a product has two variants with the same name, or a named variant and a no-variant ref whose name is `''`, on the same target. Both `before` and `added` are `Map`s, so one line overwrites the other.
   - Result: the row shows the other variant's total, or no total, and the header is off by one line.
   - Fix: add `variantId: string | null` to `SurfaceCostLine` in the engine (additive) and key by it, as review item 6 asked for (`productId:variantId:target`).
   - Swaps are not affected: `mergeProposal` strips `variantId`, so both sides get `''`.

2. **The header subtotal ignores swaps on object and opening rows (pre-existing).** `AiReview.tsx:292` and `aiReview.ts:416-418`.
   - `rowTotal` uses `row.unitPrice × kept`, while `RowView` (`:120-121`) shows `product.price` after a "Başka öner" swap.
   - Failure: swap a sofa from ₺20k to ₺35k. The row shows ₺35k, but the "Oturma" header stays ₺20k.
   - F11 surface rows are now correct (from the diff). Mixed layers still disagree with the footer `added`.
   - This sits in the same function, so fixing it in this commit is cheap: pass the swapped product's price into `rowTotal`.

3. **A row whose line shrinks shows no total.** `aiReview.ts:356` (`total <= 0 → continue`).
   - Failure: the current scene's default wall is P. The proposal paints the default Q and an accent wall P. P's line shrinks, so the accent row falls back to "₺x/L" and adds 0 to the header.
   - This is consistent with "what the row adds", but the rate-only row can look like missing data. Consider a test, or a short note in the spec.

### Nits

4. `AiForm.tsx:167`: with only a minimum given, the max field shows `bandRequired` ("Bir bütçe gir."). The budget is now optional, so "Üst sınırı da gir" would say what is actually needed.
5. `tr.json:3291-3293`: only "En az" says "isteğe bağlı". With D1 the whole range is optional, but the title "Eklenecek ürünler için bütçe" reads as required. Spec F8 says "no extra hint", so this is the owner's call.
6. `AiReview.tsx:537`: `added - (bandMax ?? 0)` is only reachable when `bandMax !== null`. It is fine, but `overBudget && bandMax !== null` would narrow the type without the fallback.

## Verified correct

- **Accent split math** (`:381-400`): an accent row gets `wallArea` only for new walls, and the default row gets the rest. The last row absorbs rounding, so the parts sum to the line total exactly (test `:43`).
- **Off rows** give 0 (`rowTotal`). A row that is turned off leaves the merged scene's other row as the single owner, which then takes the whole delta.
- **Swapped surface rows** read the material from the merged scene. `finishes` is memoised on `review` and `selection`.
- **Null band** is handled everywhere it was used:
  - store: downgrades `:342`, alternatives cap `:660`, `overBudget` `:697`
  - review: `belowMin`, downgrades, bar, over-budget line
  - `ProposalGuard` is `.nullable()`
  - the request omits `priceBand`, and min without max → `BAND_MAX`
- **Sticky footer.** The submit button stays inside `<form>`, and the footer is inside the scroll container (`-bottom-5` matches the container's `pb-5`). The card's `paddingBottom: var(--kb-inset)` shrinks the scroll area above the keyboard. `data-sheet-footer` now also sets the idle sheet's peek floor; `snapKey=phase` re-attaches the observer.
- **i18n**: `totals.proposedOnly` was added to both `tr` and `en`.
- **Still open**: the Android WebView manual check (spec review item 7).
