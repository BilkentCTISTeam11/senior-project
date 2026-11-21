# CV3-05a3 fix re-review (commit 3c261049)

- Reviewer: independent sub-agent, read-only (code reading plus vitest and tsc; no servers, Playwright, DB, edits or commits).
- Checks: `apps/web` `pnpm exec vitest run src/editor`: 96 files, 1032 passed, 1 skipped, 0 failed. `pnpm exec tsc -b --noEmit`: clean.
- Library checked: three-stdlib 2.36.1 `controls/OrbitControls.js` (document pointermove/pointerup listeners added at pointerdown, `pageX` read from the stored pointerdown event, `rotateSpeed` read per move; no code in the app sets `rotateSpeed` from props).

## Verdict: CHANGES REQUIRED

0 Blocking, 1 Major, 3 minor. The pointer layer, key routing, focus and announcement fixes hold up. The one Major is a regression outside the kitchen: renaming the shared Sheet close button breaks about 28 existing Playwright steps. Playwright was not run here, so this comes from reading the specs.

## New findings

### Major

**N1. Renaming the Sheet close button from "Vazgeç" to "Kapat" breaks existing e2e specs.**
- `sheets/Sheet.tsx:106` (was `common.cancel`) and `:89` (backdrop lost its name). `Sheet` is shared by CatalogSheet, StyleSheets and CostSheet. None of them has another "Vazgeç" button (`common.cancel` is not used in those three files).
- At least 28 steps of the form `panel.getByRole('button', { name: 'Vazgeç' }).last().click()` use the sheet's X to close the panel (the lighting spec comment says "close it before reaching Kaydet"). They are in about 19 specs, among them `lighting`, `structure-materials`, `opening-products`, `opening-draft`, `baseboard`, `ceiling`, `raised-floor`, `placement-and-view`, `first-increment`, `surface-products`, `wall-selection`, `interior-walls`, `reviews`, `family-variants`, `catalog-shortcuts`, `editor`.
- Failure scenario: after the fix, these steps find no matching button, time out, and the next `Kaydet` step fails. Only the kitchen spec was updated (`kitchen-editor.spec.ts` uses `Kapat`).
- Fix: update those specs to `Kapat` (a `.first()` or exact name inside the panel), then run the e2e suite. Or give `Sheet` a prop for the close label if the old name must be kept for non-kitchen sheets. The a11y finding m8 (name "Kapat") is right, so changing the specs is the cleaner path.

### minor

**N2. Delete/Backspace/R still act from a focused non-dialog button.** `editorShortcuts.ts:48-52` gates only focus inside `[role="dialog"]`. With a module selected and focus on a member-toolbar or top-bar button, Backspace still calls `requestRemoveItem`. This was not in the reviews (they only named dialogs) and it is unchanged from before. Optional: apply the `focusIsFree` rule to Delete/Backspace/R too.

**N3. Touch drag on the selected member does nothing if the finger leaves the member before R3F sees a move.** `useRunMemberGesture.ts:149` (`onMove` returns for `p.selected`). The hold stays on (`rotateSpeed` 0), so the view does not orbit either, until the finger lifts or returns over the member. A fast flick off the selected member neither drags nor orbits. Low impact, and a new press fixes it.

**N4. Insert targets can be stale during a stepper chain.** `kitchenTargetUi.ts` (`selectTargetScene` holds the scene while `runSteps` is set; the held scene is module-level state set from inside a selector). A palette target pressed within 600 ms of a stepper press inserts at a `t` computed from the pre-chain scene. `insertModule` flushes the chain first and validates, so the result is a refusal or a slightly different place, never a corrupt scene. Small, since presses on the chip list during a chain are rare. A comment that the selector has a side effect would help.

## Pointer layer: specific checks

- **Speed restore (orbitHold.ts, useRunMemberGesture.ts):** `rotateSpeed` is always restored. `release` is idempotent and runs from `finish`, which every end path goes through: R3F `up`, window `pointerup`/`pointercancel` (arm), `orbitAway`, second finger, a second press (`down` calls `finish(press.current)`), unmount (`useEffect` cleanup: `release()` then `dispose()`), and the hold's own window `pointerup`/`pointercancel` plus the "next touch primary pointerdown" rescue (`orbitHold.ts:36-47`). The hold removes its three window listeners on release. `arm` removes its three window listeners, the `lostpointercapture` listener and the second-finger registration in `dispose`. Selection change does not end a press and does not need to. A nested hold (a second instance pressing while speed is 0) is refused by `speed <= 0 → undefined`, so a second instance cannot lock in 0.
- **Mouse and non-run gestures:** the hold needs `enableRotate === true` and a positive speed, and is made only in `down` after `runEditable()`; a right button returns before it. Free items, captured items and run editing off never reach it. A mouse press with `buttons === 0` on move ends the press without a drag (MJ2).
- **mn2 workaround (`syncOrbitPointer`):** only called from the second-finger handler when a run drag has started (`p.started`) and `p.native` exists. Overriding `pageX/pageY` is in `try/catch` and `configurable`. The synthetic `pointermove` goes to `ownerDocument` only. Canvas-level `pointermove` listeners (SurfacePicker, RoomShell, WalkthroughRig) are on the canvas and never see it. The only window `pointermove` listener is the press's own `onMove`, which ignores it (started, same point). It runs before `finish` releases the hold, so the stdlib's move multiplies by speed 0 and only refreshes the position. Mouse and touch presses that never started a drag are not touched. This relies on stdlib 2.36.1 internals (the header says so, and it is a no-op elsewhere); fine, but re-check on a three-stdlib bump.
- **Viewport.tsx:** `pointercancel` runs `cancelDrag()` only when `runDrag` is set, which routes to `cancelRunDrag` (no undo entry). Free and captured drags keep `setDragging(false)`. The hook's own `onCancel` then calls `cancelRunDrag` again, which is a no-op because `runDrag` is already null. The ordering is safe.
- **touchGesture.ts:** `onSecondFinger` returns a disposer that clears only its own registration (MJ3 leak fixed).

## Shortcuts, Sheet and store: specific checks

- **editorShortcuts.ts:** the `INPUT`/`select`/`textarea`/`contenteditable` early return (`:37-43`) is before every other branch, so Ctrl+Z inside a text field stays the field's own undo, and Ctrl+S in a field is unchanged. Inside any `[role="dialog"]` only Esc, Ctrl/Cmd+Z and Ctrl/Cmd+S pass (`:48-52`). Enter and arrows need `focusIsFree` (body, html, canvas). No ancestor of the canvas has a `tabIndex`, so a click on the canvas leaves focus on body. Esc order: drag, "Hedef seçin", module sheet, kitchen sheet, selection. Behaviour change for every sheet, intended by a11y M2: Delete/Backspace/R no longer act while focus is inside the catalog, style or cost sheet.
- **Sheet.tsx for non-kitchen sheets:** `inert` and the Tab loop apply only when `stacked`. For other sheets `others` is `[]` and `trapTab` returns at once. Focus return to the opener is unchanged apart from the guard for a disconnected opener. The close button is now 44 px, named `common.close` (see N1), and the backdrop is `aria-hidden`, `tabIndex -1`, still clickable.
- **Inert handling:** inert is set on other dialogs at mount only, so a dialog that opens later is not inert; inert is removed before focus goes back to the opener. If the kitchen sheet unmounts first, `removeAttribute` on a detached node is harmless. A removal done from the module sheet tries to focus a row inside the inert kitchen sheet, which fails silently; focus then falls to the opener. Acceptable.
- **kitchen.store.ts:** `announceRun`, `showKitchenPalette` and `focusKitchen` share the counter and do nothing when no consumer is mounted (the sheet seeds its seen-sequence from the current value, so a stale request is not replayed when it opens). `removeModule` announces and sets focus only on success and not on preview. Counters are monotonic.

## Per-finding table

### Web review (CV3-05a3-web-review.md)

| ID | Status | Evidence |
|---|---|---|
| MJ1 unselected finger orbit | Fixed | `orbitHold.ts:28-46` (speed 0 instead of `enableRotate=false`; the stdlib tracks the finger); `RunMemberGesture.controls.ui.test.tsx` uses the real stdlib controls |
| MJ2 stale mouse press | Fixed | `useRunMemberGesture.ts:146,225-228`, window `pointerup` at `:163` |
| MJ3 pointercancel/leak | Fixed | `useRunMemberGesture.ts:156-157,159-161`; `Viewport.tsx:45-48`; `touchGesture.ts:25-31` |
| MJ4 Enter/arrows from any control | Fixed | `editorShortcuts.ts:23-24,80` |
| MJ5 toolbar under phone sheet | Fixed (needs a phone check) | `FloatingSelectionToolbar.tsx` `placeToolbar` with `liftAboveKitchenSheet`; Playwright step added, not run here |
| mn1 perf in production | Fixed | `kitchenPerf.ts` (`enabled` gate, lazy getter) |
| mn2 pinch jump | Fixed, relies on stdlib internals | `orbitHold.ts:68-86`, `useRunMemberGesture.ts:167-178` |
| mn3 second finger before slop | Fixed | handler registered in `arm` (`:167`) |
| mn4 300 ms tap | Fixed | `:263` (touch only; a slow mouse click still selects) |
| mn5 disabled reason | Fixed | `KitchenMemberToolbar.tsx` `aria-describedby`, press goes to the store |
| mn6 Sil confirm | Fixed | `KitchenMemberToolbar.tsx` `requestRemoveItem` |
| mn7 chips | Partly | freeze during `runSteps` added (`kitchenTargetUi.ts`); the parity check on chips was optional and is not added; see N4 |
| mn8 sheet follows selection | Fixed | `KitchenModuleSheet.tsx` retarget effect; `openKitchenModule` also selects, so no self-close |
| mn9 double announcement | Fixed | one region in `KitchenAnnouncer.tsx`; the sheet's line has no live region |
| mn10 "+" at pick/setup | Fixed | `kitchenPaletteSeq` + effect in `KitchenSheet.tsx` |
| mn11 weak tests | Fixed | real-OrbitControls, keys-with-target and cancel tests added (`RunMemberGesture.controls.ui.test.tsx`, `KitchenModuleEditing.a11y.ui.test.tsx`) |

### A11y review (CV3-05a3-a11y-review.md)

| ID | Status | Evidence |
|---|---|---|
| B1 module selection without pointer | Fixed | `KitchenModuleList.tsx` (select + Ayarla, `aria-current`), in the modules step of `KitchenSheet.tsx` |
| M1 Enter/arrows | Fixed | `editorShortcuts.ts:23-24,80` |
| M2 Delete/R in non-modal dialog | Fixed for dialogs | `editorShortcuts.ts:48-52`; see N2 for buttons outside dialogs |
| M3 target chips | Fixed | `kitchenTargetUi.ts` names, `KitchenPalette.tsx` list, focus to the first target and to the new row |
| M4 focus and announcements | Fixed | step headings (`KitchenSheet.tsx`), `kitchenFocus`, `announceRun` in `kitchen.store.ts` |
| M5 modal without trap | Fixed | `Sheet.tsx:38-71` (inert plus Tab loop, stacked only) |
| M6 contrast | Fixed | `styles.css` `warning-700`, ink-700 for reasons, no `opacity-60` on plan walls; `kitchenContrast.test.ts` |
| M7 text resize | Not fixed, by owner decision | n/a |
| m1 duplicate/repeat announce | Fixed | `KitchenAnnouncer.tsx` (empty then speak after 60 ms; toast `aria-hidden`) |
| m2 live regions | Fixed | persistent `kitchen-live` in `KitchenSheet.tsx` |
| m3 Konum direction, key feedback | Fixed | `screenSign` stepper labels; `announcePosition` in `editorShortcuts.ts` |
| m4 disabled reason | Fixed | as mn5 |
| m5 double group names | Fixed | `ChipRadios` `labelledBy` |
| m6 width labels | Fixed | chips "60 cm", stepper label without unit |
| m7 plan picker | Fixed | numbers on all walls, dashed windows and has-run walls, legend, list names include features |
| m8 close button | Fixed (but see N1) | `Sheet.tsx:103-107`, palette Vazgeç `h-11` |
| m9 Esc order | Fixed | `editorShortcuts.ts:95-100` |
| m10 wording | Fixed | tr.json `pickTarget`, `insertAfter`; commas in names |
| m11 silent run removal | Fixed | `removeModule` announces (`runRemoved`/`removed`/`removedWith`), toolbar Sil confirms |

## Next steps

1. Fix N1 (update the specs to the new name, then run the full e2e suite on the dev ports).
2. N2 to N4 are optional.
3. The phone checks still open from the reviews: one-finger orbit from an unselected module, pinch after a cancelled drag, the toolbar above the phone kitchen sheet, VoiceOver pass.

## As fixed

- **N1:** `Sheet.tsx` keeps the "Kapat" label. 31 e2e steps in 17 specs that closed a shared Sheet now click `Kapat` (baseboard, catalog-shortcuts, ceiling, ceiling-elevation, editor, family-variants, first-increment, fixture-glow, interior-walls, lighting, opening-draft, opening-products, placement-and-view, raised-floor, structure-materials, surface-products, wall-selection). Five real cancel buttons keep "Vazgeç" (admin-family form, recessed-render surface picker status, wall-selection "Duvar seçin" banner x2, reviews report form). No unit tests or mobile code drive the web sheet by that label (`apps/mobile/e2e/maestro/place.yaml` is a native screen).
- **N2:** Delete, Backspace and R now need `focusIsFree` (body, html, canvas), like Enter and arrows. Unit test added in `editorShortcuts.test.tsx`.
- **N3:** not changed. Fixing it needs a gesture-model change (orbit or drag decision once the finger leaves the member); not small or safe for this fix.
- **N4:** comment added in `kitchenTargetUi.ts` that the selector has a side effect; no behaviour change.
- **Lesson:** the close steps use `{ name: 'Kapat', exact: true }`. Without `exact`, `.last()` matched other buttons whose name contains "kapat" (for example "Tüm lambaları aç/kapat"), so the sheet stayed open and the next `Kaydet` click was blocked.
- **Checks:** web vitest 132 files, 1279 passed, 1 skipped; `tsc -b --noEmit` and the e2e tsconfig clean; eslint `--max-warnings 0` clean. Playwright (17 touched specs, mobile + desktop, `--workers=1`, API 3400 / web 5473 / `keyif_cv3_e2e` / Redis 10): 45 passed, 23 failed, 22 skipped. No failure is a blocked or missing close step. The 23 are existing data or flag failures (RECESS_ENABLED=false in the local env, seed data deep-equals in interior-walls and structure-materials, placement-and-view, first-increment catalogue wait); `editor.spec.ts:62` is the known one (ClickUp z8tj1hv4au). `lighting.spec.ts:50` and `interior-walls.spec.ts:108` also fail with the old `editorShortcuts.ts` restored, so N2 does not cause them.
