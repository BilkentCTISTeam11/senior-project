# CV3-05a5c web/editor code review

Scope: f217f0cf (glyph model, priced card data, KitchenPalette deleted), 2044eeb6 (KitchenModulePicker), ecd18f53 (Playwright).
Spec: CV3-05a5-catalog-picker.md rev 2. Read-only review; a11y is left to the parallel auditor.

Checks run (no servers, no Playwright, no DB):
- `vitest run src/editor` in apps/web: 144 files passed, 1748 tests passed, 1 skipped.
- `tsc -b --noEmit` in apps/web: exit 0, no diagnostics.
- Not run: the Playwright spec in ecd18f53 (read only).

## Verdict

**Approve with changes: no blockers, 2 Major, 6 minor.** The structure is sound. The glyph model and the card data are pure and well tested. The Esc order, the store reset, the lazy chunk and `PickerBoundary` are correct. The price is evaluated once on open, from the frozen scene. The main gap is that the card price is not the price of the real insert in a mixed run, and the test pins only the uniform case.

## Blocking

None.

## Major

### M1. The card price is not the price of the insert point, and the "equals the real line" test only covers a uniform kitchen
`apps/web/src/editor/kitchenModuleCards.ts:44-53` (`lookForInsert`) versus `kitchen.store.ts:755-757` (`insertModule`). This answers deviation 2.

The card is priced with the most common look of the selected run, or of the whole kitchen when nothing is selected. `insertModule` instead takes the single nearest member by centre distance to `at` and uses its look (`lookOf([neighbour?.item])`). `chooseModule` passes `at = m.t1`, the far edge of the selected member. The nearest centre to that point is the narrower of the selected member and the next member, not necessarily the selected one.

Failure scenario:
- A run has [900 mm base, lake-green front] then [300 mm base, white front] and a white majority.
- The user selects the 900 mm member and taps "Alt dolap" at ~₺3.400.
- The nearest centre to `t1` is the 300 mm white neighbour, so the module is inserted white.
- If the mode were lake-green, or the mix were reversed, the real line would differ from the card by the front, handle or carcass tier.

The same applies to height in a WALL run: `insertModule` passes the neighbour's height, while the card uses `params.height.min`. Front area changes with height (`frontHeightMm` in `referencePrice.ts`), so a 0.72/0.90 wall run prices differently from the card.

Judgement: acceptable for the "Hedef seçin" path, where the target is unknown at pricing time and the card says "~". It is not acceptable for the auto-insert path, where the insert point is known and the spec and test comment promise "what the module costs once inserted". The test at `KitchenModulePicker.ui.test.tsx:142` sets one uniform kitchen look, so mode and neighbour coincide, and it cannot catch this.

Suggested fix:
- When a selected member is accepted by its run, derive the look and height with the same rule as `insertModule`. Extract a shared pure `neighbourFor(layout, at)` or `insertLookAt(...)` into the engine or store helpers and call it from both places. Otherwise `chooseModule` could compute the price at click time and show it in the announcement.
- Add a mixed-run golden test: two members with different fronts, insert, assert `card.priceKurus === real line.kurus`.
- Keep the mode for the no-selection case, and say so in the hint ("fiyat seçtiğiniz yere göre değişebilir") or drop the claim in the comment.

### M2. A refused insert leaves the picker open with only a transient toast, and `chooseModule` returns `'refused'` that the picker ignores
`KitchenModulePicker.tsx:121-133` handles `inserted`, `target` and `noPlace`. `'refused'` falls through with no `setBlocked`, no `say(...)` and no state change. `kitchenTargetUi.ts:73-75` returns `'refused'` when `insertModule` fails (for example `refuse.config`, an obstacle or wall refusal, a locked run).

Failure scenario: the selected member's run ends at a wall with no room, or the new unit hits an obstacle, and the user taps a card.
- The store raises `runNotice`. `KitchenAnnouncer` speaks it and shows a toast for 4 s at `top-[120px]`, but the stacked modal picker is on screen.
- The card stays enabled and the picker stays open, so repeating the tap gives the same refusal.
- Other runs may have a place, but the user is never routed to "Hedef seçin".
- The picker's own live region says nothing.

This is the "refusal paths" item. Suggested fix: on `'refused'`, either fall back to the target list (when `insertTargets` is non-empty) or mark the card unavailable with the refusal text, as is done for `noPlace`. Add a test; none exists for `'refused'`.

## Minor

### m1. A pending "Hedef seçin" survives an auto-insert
`kitchenTargetUi.ts:63-73` (`chooseModule` `inserted` branch) never clears `kitchenInsert`, and `select` does not either. The toolbar "+" clears it (`KitchenMemberToolbar.tsx`), but the sheet's "Modül ekle" button (`KitchenTargetList.tsx:`, `KitchenAddModule`) does not.

Scenario: the user starts "Hedef seçin" for X, selects a member in 3D, taps "Modül ekle" and picks Y. Y is inserted after the member, but X stays pending: the hint and the chips remain, and a stray tap inserts X as well. Call `s.setKitchenInsert(null)` on the `inserted` result, or in the "Modül ekle" button, to match the spec's "replaces the pending module".

### m2. Undo is one step, but the inserted path does not assert it
`KitchenModuleEditing.ui.test.tsx` checks `past` length 1 for the select-then-insert path (it did before; the test was kept). The new `KitchenModulePicker.ui.test.tsx:313` ("a selected member takes the module...") does not check `past`, and the target path asserts only length 1. By reading, `select` and `focusKitchen` are not commits, so it is one step. Please pin it where the picker drives it, together with an undo that restores the pre-insert scene and re-enables the previously blocked cards.

### m3. A silently selected member makes "Modül ekle" insert instead of choosing a place
`kitchenTargetUi.ts:63-72`. This is the spec's flow (§3.1 item 4, "as today"), and the toolbar "+" is a clear intent. For the sheet button "Modül ekle", `selectedId` can be a stale selection from earlier work, so a card tap inserts next to a member the user no longer thinks about; the toast names nothing. It is consistent with the old palette, so not blocking. Consider including the neighbour in the announcement ("Alt dolap, X'in yanına eklendi") or a one-tap undo affordance.

### m4. Unlisted spec drift: unavailable cards are shown disabled, not hidden, and the glyph never gets the front colour
- Spec §3.1 item 3 says modules the run kind does not accept are hidden. The implementation shows them with reason `noRun` (`kitchenModuleCards.ts:94`). This is arguably better UX, but it is not in the implementer's deviation list, so please record it in the spec or the validation note.
- Spec §4.3 says the glyph is "filled with the selected front colour". `KitchenModuleGlyph` supports `colourHex`, but `KitchenModulePicker.tsx` never passes it, so every glyph is the default grey.

### m5. Deviation judgements 1, 3, 4, 5
1. **A module with no place stays in the picker, disabled after the tap.** Acceptable. Checking places for every card costs ~30 `insertTargets` calls on open and is not needed, because the tap path is exact. The test (`:238`) covers disable, reason and the scene change that releases it. One gap: the blocked state is keyed on scene identity only, so after a refusing tap the card stays disabled if the user changes the selection to another run (scene unchanged) where a place might exist. The picker is modal, so reachable only through keyboard/store paths. Low risk.
2. **Price from the mode versus the neighbour.** See M1.
3. **Per-tab scroll is not kept.** Acceptable. The tab itself is kept (`kitchenModuleTab`, reset with the sheet). The list is short per tab. Record it in the validation note.
4. **"Türünü değiştir" is not reused.** Acceptable. It is a replace flow in the module sheet, a different intent. Nothing in the spec requires it for the picker.
5. **f217f0cf does not compile on its own.** It deletes `KitchenPalette.tsx` while `KitchenSheet.tsx` still imports it, so the commit breaks `git bisect` between f217f0cf and 2044eeb6. Since these are unpushed local commits, squashing or reordering (delete in the second commit) would fix it cheaply. The tip compiles.

### m6. Other observations (no action needed or very small)
- `PickerBoundary`: the boundary is mounted only while the flag is true, so its `failed` state resets on the next open. `React.lazy` caches a rejected import, so a retry without a reload will fail again; same as 05a5b, so consistent.
- Perf: one `referencePrice` per open and per settled scene; deps are `[templates, products, lineId, scene, selectedRun]` with a frozen `scene`. The test at `:384` proves no evaluation and no price re-render during a drag. `selectedRun` is read from the live store, not frozen, but it only changes with selection, so this is fine.
- `moduleCards` runs `newModuleConfig` and `resolveConfig` per template on every scene change (a settled edit, with the picker open). The picker is modal, so changes while open are rare.
- Esc: the in-component `onKeyDown` with `stopPropagation` and the shortcut branch at `editorShortcuts.ts:96` agree: drag, then module picker, option picker, "Hedef seçin", module sheet, kitchen sheet. The test at `:337` walks the chain. The branch is placed after the member Enter/arrow handler, but that handler needs `focusIsFree(target)`. The stacked dialog holds focus, and the `[role=dialog][aria-modal]` guard returns earlier, so no behind-the-modal Delete or arrow movement.
- Store reset: `openSheet` clears `kitchenModulePicker` and `kitchenModuleTab` on `sheet !== 'kitchen'`, and the scene load clears them. Re-opening the kitchen sheet from itself keeps the picker flag (intended). `EditorShell` also gates on `customFurnitureEnabled`, `!readOnly` and `!walking`. The only other `sheet: null` writes (`editor.store.ts:2548` readOnly, `:3412` variant sheet) cannot orphan this picker.
- Dead references: no `KitchenPalette` import, test id or i18n key remains in code. `showKitchenPalette` and `kitchenPaletteSeq` remain on purpose (the sheet jumps to the module step). The `palette.*` keys left (`title`, `closeTargets`, `pickTarget`, `group`, `noTarget`, `targets`, `target`) are all still used, and tr/en key parity is tested. A few old docs (CV3-05a3 reviews) mention the palette; they are history.
- Test quality: good structural tests (glyph model, keyboard, Esc chain, loading, drag freeze, key parity). Weaker points: the price-equality test is uniform-look only (M1), there is no `'refused'` test (M2), and the undo step count is not pinned for the picker path (m2). The Playwright addition asserts visible text, Esc, and the target flow. It does not check that the inserted card price matches the stored estimate, which is fine for e2e.

## Praise
- `chooseModule` is a pure store-level function with a typed result, easy to test, and it reuses `insertTargets`, `layoutRuns` and `insertModule` rather than duplicating them.
- Pricing the whole grid with one synthetic scene and one `referencePrice` call is the right shape, and the `pickerStats` counter makes it testable.
- The glyph model is separated from rendering, id-free, with a box fallback, as the spec asked.

## As fixed (2026-11-07, follow-up commit "CV3-05a5c reviews")

- **M1 fixed.** One pure `neighbourFor(members, at)` plus `neighbourHeight(...)` and `lookOfItems(...)` in `kitchenLook.ts`; `insertModule` and the
  picker price both use them. `selectedInsertPoint` (in `kitchenTargetUi.ts`) gives the insert point when a member is selected; `moduleCards` then
  prices every module its run accepts with the neighbour's look and, on WALL runs, its height (`atInsertPoint: true`). The "Hedef seçin" path
  (no insert point) keeps the run's mode look, shown with "~". Tests: mixed BASE run and WALL run, card price == real line kuruş and != mode price.
- **M2 fixed.** On a store refusal `chooseModule` falls back to "Hedef seçin" when `insertTargets` is non-empty; otherwise the card becomes
  unavailable (`refused`) with the refusal text, spoken in the picker's own region. Tests for both.
- **m1 fixed** (`inserted` clears a pending insert). **m2 fixed** (undo step pinned; undo restores). **m3** unchanged (same as the old palette).
- **m4:** unavailable modules stay visible and disabled with a reason (better discoverability); spec §3.1 item 3 carries a rev note. The glyph is
  filled with the front colour of the look the module would take.
- **m5:** the bisect gap at f217f0cf is left alone on purpose (no history rewrite; unpushed local commits, the tip compiles).
- Per-tab scroll is not kept (only the tab); "Türünü değiştir" reuse is a follow-up.
