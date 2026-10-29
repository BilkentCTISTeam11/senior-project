# M8-12 — Review fixes

Two read-only reviews (Code Reviewer: data and logic; Frontend Developer: UI and interaction). Apply all items; the
M8-12 rules still apply (guarded `/tmp/keyif-m8-12-e2e.cjs` for API e2e, never the dev DB, no seed, no shared harness
change, `/tmp/keyif-m8-12-*`, no servers, no browser e2e, do not edit `M8-qa-status.md`, no commit).

## MUST-FIX (UI)
1. **A scanned box must not steal a click from what is inside or behind it** (`CapturedObjectsMesh.tsx` ≈ 28–38).
   Placed items win over translucent proxies: ignore the captured click when any intersection belongs to a placed
   item, an opening, a sun handle or another editor handle; or select on pointerdown with the same frontmost rule as
   items. Test: an item inside a box keeps its selection and drag; a draft opening behind a box keeps working.
2. **Orbit or pan from a box must not select it**: return early when `e.delta > CLICK_SLOP_PX` (the
   `clickClearsSelection` rule). Test.

## SHOULD-FIX
3. **Keys while a sheet is open** (`capturedKeyboard.ts` ≈ 6–25, `EditorPage.tsx` ≈ 140): captured keys do nothing
   when `s.sheet` is set or focus is inside a sheet/dialog; no `preventDefault` when nothing changes. Test.
4. **CatalogSheet lock while the tree loads** (`CatalogSheet.tsx` ≈ 41–47): use
   `lockedRoot?.slug ?? (categories.isSuccess ? undefined : fixedCategory)`, so the "Dekorasyon" tool and captured
   replace stay filtered while loading or on error; a slug missing from a loaded tree still falls back to none. Test
   loading, error and loaded-missing.
5. **Performance:** narrow store selectors in `CapturedObjectToolbar.tsx` (≈ 29, 51, 191); one memoised effective-
   objects selector keyed on `capturedEdits` and the set of replacing item ids (not `scene.items`), shared by
   `Viewport`, `FloorPlanView` and the toolbar, so a transient item drag does not rebuild it.
6. **Focus after Hide/Replace** (`CapturedObjectToolbar.tsx` ≈ 63): move focus to a stable target (the editor menu
   trigger) and announce "Hidden. Restore it from the menu." / "Gizlendi. Menüden geri getirebilirsin." through the
   live region in item 7.
7. **One persistent live region** in `EditorPage` for selection and hide announcements (not a region mounted with
   content).
8. **Colour palette:** a visible ring/check on the applied swatch; a stronger border on light swatches; accessible
   colour names (reuse the M8-08 colour-name idea: a small hue/lightness name table in the web i18n), not hex.
9. **Nudge and rotate labels:** localised direction labels ("Sola / Sağa / İleri / Geri" in plan terms, or arrow
   icons with aria-labels) and the degree strings in i18n; the label must not promise 5 cm when Shift gives 1 cm (say
   "5 cm (Shift: 1 cm)" in the tooltip only on desktop).
10. **WALL replace keeps the fixed-height rule** (`buildPlacedItem.ts` ≈ 69–74): use `pose.y` only when
    `isHeightAdjustable(product)`; otherwise `maxY`, like `replaceItem`, `moveItem` and `pinFixedItems`. Vitest.
11. **Stale replacement links** (`capturedEdits.ts` ≈ 20–41): `withCapturedEdit` drops `replacedByItemId` when that id
    is not in `scene.items`, so later edits take effect. Test with a loaded stale link.
12. **Forward axis of a FLOOR replace** (`buildPlacedItem.ts` ≈ 28): add the spec's test using a real RoomPlan
    fixture from `apps/mobile/src/capture/__fixtures__` through `normalizeCapture` (the rotation convention at
    `normalizeCapture.ts` ≈ 485) and document the assumed product convention (GLB front = +Z) in a code comment. The
    verification doc adds an explicit phone step: a replaced sofa/fridge must face the room, not the wall, with width
    and depth not swapped. If the fixture shows a fixed offset, record it as an open question; do not guess a
    correction.

## NIT
13. Hidden list returns null when empty; plural forms (`_one`/`_other`) for EN.
14. Escape with the colour palette open closes the palette first.
15. Captured boxes get a pointer cursor on hover (`CursorController`). Hide the captured toolbar in FLOOR_PLAN 3D mode
    if the item toolbar is hidden there (match the item behaviour).
16. A failed captured replace (target gone, anchor mismatch, quota reached late) shows the existing quota or a generic
    notice, or closes the sheet when the target is gone.
17. WALL replace corner tie-break by the angle between the captured `rotationY` and the wall's inward normal.
18. Undo/redo clears `selectedId` when that item no longer exists.
19. Regression tests for ordinary adds through `buildPlacedItem` (default wall 0, nudge sequence, clamp into an
    L-shaped room, WALL default position) so later changes cannot move ordinary placements.

## Verify
Rerun: scene-schema/scene-engine tests if touched; web typecheck, lint, unit tests; mobile typecheck and jest; API
lint, typecheck, the whole isolated e2e (unchanged wrapper), `api-client check`. Add a "## Review fixes" section to
`M8-12-verification.md` and correct the WALL claim.
