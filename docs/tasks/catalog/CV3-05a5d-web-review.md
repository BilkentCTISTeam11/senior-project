# CV3-05a5d web/editor and accessibility review

Branch feature/cv3-01a, commits e050bd2a, 8755f695, 68c8b994. Spec: CV3-05a5-catalog-picker.md rev 2, section 5.3 and the 05a5d row.
Read-only review. No browser was run, so the layout items below come from reading the classes, not from screenshots.

## Verdict

**Approve with changes.** The estimate math, the freeze, the spoken twins and the focus-return fix are sound, and the test suite is green.
One Major (the share/read-only guard was removed) and a few Minor items should be fixed before the owner phone card.

Checks run:
- `vitest run src/editor` in apps/web: 145 files passed, 1768 tests passed, 1 skipped.
- `tsc -b --noEmit` in apps/web: clean (exit 0).
- `prettier --check`: warns on EditorShell.tsx, KitchenEstimateChip.tsx, CostSheet.tsx, KitchenTargetList.tsx.
  The EditorShell warning is pre-existing in the file at e050bd2a~1, but the inner children of the new wrapper div are left unindented (new). The chip file and the CostSheet hunk are new files or hunks that are not prettier-formatted.

## What is right

- KDV is applied once, in `displayTry` (`kitchenPrice.ts`: `kurus * KDV_FACTOR`, rounded to 100 lira). Chip and CostSheet range both go through it from `estimate.low/high`, so they always match.
- The estimate is attached only when `costOf` is given the card (`costOf.ts`). `{...priced, estimate: undefined}` equals the plain summary, so `total` and the vendors are untouched, and the test pins that.
- Freeze: `useCostSummary` reads `scene` and `runLines` through `useFrozenDuringRunDrag`. The Profiler and `costStats` test shows 0 extra evaluations and 0 renders during a drag, and one release on drop.
- Spoken twins: `spokenNumber` is used in the chip name, the CostSheet line amounts and the total. The range reads "X ile Y arası" and the tests ban en dash and minus.
- The wrapper keeps `pointer-events-auto` on both the pill and the chip, so the pill (which opens Özet) and the chip stay tappable. The wrapper itself is `pointer-events-none`, so it cannot shadow Kaydet (top-left) or the menu.

## Blocking

None.

## Major

**M1. The chip and group lost their read-only guard and rely on `publicCost` being truthy.**
- `KitchenEstimateChip.tsx:17-19` and `sheets/CostSheet.tsx:122` (`customFurniture && cost.estimate`). `68c8b994` removed the `readOnly` prop from the chip.
- `SharePage.tsx:46-67` loads `publicCost: design.cost as unknown as CostSummary` (a cast) together with `customFurnitureEnabled: share.data.features?.customFurniture`.
- `useCostSummary` returns `publicCost` only if it is truthy. If a share response ever lacks `design.cost` (older API, a null cost, a schema change hidden by the cast), the hook falls through to `costOf(..., RENODA_REFERENCE_CARD_V1)`.
- Scenario: a share link of a design with a kitchen, flag on, `cost` null. The anonymous viewer then sees "+ Mutfak ~..." and the "Mutfak (tahmini)" group. Spec section 5.3 says public share shows none (Q6).
- The tests only cover `publicCost` set, never `readOnly` with `publicCost` absent.
- Fix: gate on `!readOnly` as well, preferably inside `useCostSummary` (`readOnly ? undefined : card`), plus a test with `readOnly: true` and no `publicCost`.

## Minor

**m1. Two or three full cost evaluations per scene change.**
- `KitchenEstimateChip.tsx:16` calls `useCostSummary()`, as does the shell (pill) and, when open, `CostSheet`. Each runs `costOf`, which runs `summarizeCost` and `referencePrice`.
- Before this change the shell evaluated once. Now every committed edit of a flag-on user does the full evaluation twice, three times with the sheet open, even for scenes without a kitchen.
- The freeze test proves only that a drag adds none.
- Suggest a single shared selector or memo (for example the shell passes `cost` down) and a timing check on the 05a3 perf fixture.

**m2. Estimate group does not replace the "fiyat teklifle" rows.**
- `CostSheet.tsx:121-122` still renders `RunCostRows` (title "Mutfak dizisi ölçüleri (fiyat teklifle)", worktop/plinth/cornice again) directly above the new group, which lists the same three line kinds with prices.
- The spec says the group replaces them. The rows carry measures (length, joints, cutouts), which are useful, but the heading "(fiyat teklifle)" next to priced rows of the same parts is contradictory.
- Suggest renaming the measures section when the estimate is on, or merging.

**m3. Nothing says the vendor Genel toplam excludes the estimate.**
- The group sits right above the grand total (`CostSheet.tsx:122-124`). A reader can assume the total includes it. Add a one-line "Genel toplam mutfak tahminini içermez" or move the group below the total.

**m4. Per-line display rounding.**
- Each line is rounded to 100 lira (`CostSheet.tsx`, `lira()`), so a small line such as a cornice can show "₺0" or "₺100", and the visible lines do not add up to anything shown (the lines are mids, the footer is a range).
- This follows the spec (display-only rounding), but consider showing a "no price" dash-free text ("dahil") for a line rounded to 0, spoken as such.

**m5. Fallback label for a module line without an item.**
- `CostSheet.tsx` module label falls back to `line.moduleType` (a raw engine id) and `0 cm`. This is only reachable if the scene and estimate disagree, but it would render "base_unit · 0 cm". Prefer omitting the width when `item?.config` is missing.

**m6. Section name and badge in the heading.**
- `CostSheet.tsx` h3 `#cost-estimate` contains `<IndicativeBadge/>`. The section's accessible name (aria-labelledby) becomes "Mutfak (tahmini) Tahmini — hint text", which says "tahmini" twice and carries an em dash (the existing badge text; the test regex only bans en dash and minus).
- Suggest `aria-labelledby` pointing to a span with just the title, or a visually hidden duplicate.

**m7. Chip accessible name versus visible label (WCAG 2.5.3).**
- The visible text ("+ Mutfak ~₺62.000–72.000 tahmini", `KDV dahil`) is `aria-hidden` and the name is `aria-label` "Mutfak tahmini: yaklaşık ...". Nothing is hidden from a screen-reader user: range, KDV and "tahmini" are all in the name.
- A voice-control user saying the visible "Mutfak ... tahmini" will normally still match, since both words appear, but the visible string is not a contiguous substring of the name. Consider putting the visible words first in the label.
- The chip has no `IndicativeBadge` or disclaimer. Spec D8 says every price surface carries both. "tahmini" is in the text. Confirm with the owner that this satisfies D8 for the chip.

**m8. `kitchenContrast.test.ts` does not scan the new files.**
- Line 17 `SOURCES` lacks `KitchenEstimateChip`, and CostSheet is not scanned either. The colour pairs used (ink-700 on ink-50, ink-700 on white) are pinned by token, so contrast passes today, but a later `text-ink-500` in these files would not be caught. Add `KitchenEstimateChip` to `SOURCES`.

**m9. Phone layout collision to verify on a device.**
- `EditorShell.tsx:213-222`. On 390 px the chip sits below the pill at about y 56-106, right-aligned, with `flex-wrap` allowing two lines (about 290 px of text in a 378 px column; fine).
- The notices stack is `absolute top-[68px]`, centred, 92vw wide, later in DOM order and `z-10` as well. A placement notice or Alert (`pointer-events-auto`) will sit on top of the chip and hide it and block its taps.
- Not blocking (transient notices). The Playwright test does not capture this state. Please include it in the owner phone card.
- On desktop the chip sits to the left of the pill and clear of the sheet. I could not verify the width with the kitchen sheet open and the long Turkish string, so please eyeball it at 1024 and 1280.

**m10. Focus-return fix: untested edges.**
- `KitchenTargetList.tsx:30-49`. The fix restores focus on Vazgeç, X and Esc, and the test covers all three. The guards are good: it acts only if focus is on `<body>` and the module picker is not open.
- Untested: (a) a successful insert (the effect also runs when `insert` goes to null; it focuses "Modül ekle" first and then the sheet's `kitchenFocus` effect moves to the new row). The existing "focuses the new row" test passes, but nothing asserts that the screen reader does not first land on "Modül ekle"; (b) a cancel caused by a pointer click on the canvas (focus is on body, so focus jumps to "Modül ekle" although the user did not use the keyboard; a small focus-steal; use `:focus-visible` or a recorded "keyboard" origin if this matters); (c) the connected-opener branch (the opener is always null in the test, since focus is inside the picker).
- Not blocking.

**m11. Unused i18n key.**
- `editor.kitchen.estimate.part` ("{{part}} · {{run}}") is defined in tr.json and en.json but not used (the label is built from `costRuns.*` and `runLabel`). Parity between tr and en is otherwise complete (title, chip, chipSr, vat, module, part, total, totalSr, disclaimer all present in both).

**m12. English text.**
- The chip keeps tr-TR lira formatting for English (`formatPrice` always uses tr-TR) as the rule says, and the spoken twin uses en-US. Fine.
- The en disclaimer ("Prices are estimates calculated with Renoda reference rates and are not binding.") is a translation of the TR one. The TR sentence is verified verbatim by the test; the EN is not asserted (the legal sign-off covers TR only).

## Test quality

- Good: render-count test with `costStats`, absence on three paths, the English spoken range, and the Playwright flow (no chip before a kitchen, the chip moves with Kapak, the vendor total is unchanged, the disclaimer is exact).
- Gaps: the read-only-without-`publicCost` case (M1); the pointer-events-none wrapper is asserted only indirectly (the Playwright `chip.click()` works, but there is no Kaydet/menu click assertion after the wrapper change, and no check that the pill still opens Özet); no mobile viewport assertion for the chip position; the chip test never renders the shell, so the wrapper layout is untested in vitest.
- The row `key` in the group (`kind:itemId ?? runId`) is unique today. If a run ever has two worktop lines it would collide; low risk.

## As fixed (2026-11-07)

- **M1 fixed.** `useCostSummary` is split into `useComputedCost(enabled)` plus a shell-level provider. The reference card is passed only when `customFurnitureEnabled && !readOnly`, independent of `publicCost`. Test: `readOnly: true` with no `publicCost` shows no chip, no group and no "excluded" note.
- **m1 fixed.** `EditorShell` computes the summary once (`useShellCost`) and shares it through `CostSummaryProvider`; the chip and `CostSheet` read it. Test: chip and sheet together add exactly one evaluation per commit. Standalone uses (tests, other callers) still compute their own.
- **m2 fixed.** With the estimate on, the "(fiyat teklifle)" rows are not rendered; the measures (length, joints, cutouts) moved into the priced worktop/plinth/cornice rows of the estimate group. With the estimate off the old rows stay.
- **m3 fixed.** One line under the grand total: "Genel toplam mutfak tahminini içermez." (tr/en).
- **m4 fixed.** A line that rounds to 0 shows "Dahil" and is spoken "diğer kalemlere dahil, tahmini".
- **m5 fixed.** A module line whose item is missing reads "Modül" with no width.
- **m6 fixed.** The section is named by a span holding only "Mutfak (tahmini)"; the badge sits outside it.
- **m7 fixed.** The chip name now starts with the visible words: "Mutfak tahmini, KDV dahil, yaklaşık X ile Y lira arası. Maliyet özetini aç." (test checks the visible words are in the name). The visible en dash stays aria-hidden. Whether "tahmini" in the chip text satisfies D8 without the badge is left to the owner.
- **m8 fixed.** `KitchenEstimateChip` is in `kitchenContrast.test.ts` SOURCES; a second test pins the CostSheet group to ink-700/950 text.
- **m10 fixed.** Focus return skips a successful insert (the `kitchenFocus` sequence changed); tests: an insert never calls focus on "Modül ekle", and a connected opener outside the picker gets focus back. The pointer-cancel focus move to "Modül ekle" is accepted (focus would otherwise be on body).
- **m11 fixed.** Unused key `editor.kitchen.estimate.part` removed.
- **Playwright.** The 05a5d test now also asserts the chip is fully in the viewport, Kaydet is enabled, the menu opens and closes, and the pill's "Özet" opens the cost sheet.
- **Prettier.** New files were formatted. `EditorShell.tsx` and `CostSheet.tsx` are not reformatted wholesale (pre-existing style warnings); the wrapper hunk is indented. The provider wrap in `EditorShell` leaves the inner JSX at its old indentation to avoid a 280-line churn.
- **Left for the phone card.** m9: at 390 px a placement notice or Alert (z-10, later in DOM) can sit over the chip and block its taps; also eyeball the desktop chip at 1024 and 1280 with the kitchen sheet open. m12: no change.
