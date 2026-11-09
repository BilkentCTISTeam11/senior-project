# CV2-16g1b-1b-UI validation record

Part G1b-1b-UI of `CV2-16g1b-sliding-doors.md` (rev 2; section 9 overrides 1-8, 9.12, 9.13 and section 11 apply). Branch `feat/cv2-16g1b-1b-ui`, on top of G1b-1b-render
(`feat/cv2-16g1b-1b-render`), which sits on G1b-1a-ii (PR #98, merged with main e0dce917). Local commits only, nothing pushed. Editor UI only (web): no engine, API, DB, worker or
generator change, so the scene-engine, API and worker suites are untouched and were not re-run.

## What changed

| Area | Change |
|---|---|
| `editor/slidingDoorUi.ts` (new) | Pure rules: `slideSideBlocks` (per stack side, `NO_STACK_SPACE` via the engine's `slideStackSpace`; SURFACE and POCKET only), `stackSideOfSwing`, `passesFacet` / `isSlidingProduct` (the picker facets), `neededFreeWallCm` (outer width + 2 cm, rounded up, SURFACE and POCKET), `thickenInteriorWall` (the structures with one interior wall at a new depth, or `NOT_FOUND` / `THICKER` / `INVALID`), `slideStackArrow` (plan arrow). `slideProductSpec` = `slideSpecOf` (a product WITH a `slideMode`). |
| `ShellSelectionToolbar.tsx` | A door whose fitted product has a slide mode shows two stack-side buttons (`ArrowLeftToLine` "Sola topla", `ArrowRightToLine` "Sağa topla") in the swing group instead of inward / outward / none; same `setSwing` flow with `INWARD_LEFT/RIGHT`. A side with no free wall is `unavailable` with `editor.openingNoStackSpace` and saves nothing. The aç/kapat button is untouched (still shown when `swing !== NONE`, it drives `openDoors`, which the render part animates). Every other door (hinged, no product, a SLIDING product with a NULL mode) keeps the three hinge buttons exactly. |
| `sheets/StyleSheets.tsx` | `DoorSwingControls` shows the same two chips (title "Toplanma yönü") for a sliding product, disabled with the reason (also as a status line); aç/kapat as before. The picker gets `interiorWallId` (only for an interior-wall opening). |
| `sheets/OpeningProductPicker.tsx` | Facet chips **Tümü / Menteşeli / Sürgülü** (DOOR only), under Sürgülü the sub-modes **Ray (barn) / Duvar içi (cep) / Çerçeve içi (sürme)**; client-side over the loaded pages (spec 8 answer 8, no server filter). The chips show only once a sliding product is loaded or while `hasNextPage` (so today's catalogue of hinged doors, which is under one page, looks exactly as before). A facet with no loaded product says so. Cards of slide-mode products name the mode and ("Yanında N cm boş duvar gerekir") the free wall they need. Blocked cards stay disabled with the reason text (`NO_STACK_SPACE`, `WALL_TOO_THIN`, `TOO_TALL` already had tr/en text from 1a-ii). The card is now a `div` holding the card button and, when applicable, the wall action. |
| "Duvarı 12,5 cm yap" | See below. `useThickenInteriorWall.ts` (new): `useSetInteriorWallDepth` -> `thicken` / `restore` (room `PATCH` with `structures` only, then `setRoom`; 409 refreshes the room). |
| `FloorPlanView.tsx` | Optional item done (small): a sliding door of an outer wall draws a short arrow (`data-testid="slide-stack"`) just inside the wall, from the hole's stack-side edge, 0.2 to 0.6 m long. Nothing for hinged doors, no product, NULL-mode SLIDING products (they keep their arc) or `swing = NONE`. |
| i18n | tr and en: `editor.slideSide.{title,left,right}`, `editor.openingProducts.{slideModes,facets,freeWall,thicken,thickened,restoreWall,thickenFailed,thickenBlocked}`. No new issue codes were surfaced in the UI (`OPENING_SLIDE_NO_SPACE`, `OPENING_POCKET_WALL_THIN`, `DOOR_POCKET_RUN_ITEM` and the block texts came with 1a-ii). |

### "Duvarı 12,5 cm yap" (owner decision section 11.3)

- Shown as a button **under the blocked card** in the picker, only when `effectiveFit` returns `blocked: 'WALL_TOO_THIN'` with `minWallDepth` (0.125) AND the opening stands in an interior wall (`interiorWallId`). Never for an outer wall (an outer wall is no structure; the outer-wall card stays blocked, no button) and never for another block reason.
- One tap runs: `thickenInteriorWall` (client `validateStructures`: refused when the result has an issue the saved room did not have, e.g. a wall flush with the outer wall that would poke through it) -> room `PATCH` with `structures` only (the same call the "Kolon & duvar" panel makes; the server runs its own validation) -> `effectiveFit` again with `wallDepth = minWallDepth` -> the normal pick (`apply`, the one atomic opening-product call).
- A refused wall `PATCH` picks nothing and shows `thickenBlocked`; a refused pick **puts the depth back** (second `PATCH`).
- **Undo (deviation from "one step, if the history allows it").** The editor history (`past` / `future`) holds the **scene** only; the room (structures included) is server state outside it (the store comment: "the room is not in history"; the same is true of the opening resize a pick makes, task 50-A). So the thickening cannot be one history step. What the user gets: **Ctrl+Z** takes back the pick (one history entry, scene restored exactly, checked), and the wall stays 12.5 cm; beside the picker a status "Duvar 12,5 cm yapıldı (önceden 10 cm)." with **"Eski kalınlığa dön (10 cm)"** restores the wall (a second `PATCH`; the button hides once the wall is no longer the depth the action set). So the whole action is two consecutive steps: Ctrl+Z, then the restore button (or the depth field of the "Kolon & duvar" panel). Making room edits undoable would need a server-side room history; out of scope here.

## Tests (new)

- `slidingDoorUi.test.ts` (15): sides, `slideSideBlocks` (free, left only, exact minimum run, sibling, pocket, in-frame never), facets (all, hinged, sliding and each sub-mode, a NULL-mode product counts as sliding), `neededFreeWallCm`, `thickenInteriorWall` (ok keeps the other structures; column, unknown id and an outer-wall id are `NOT_FOUND`; `THICKER`; a flush wall is `INVALID` with `STRUCTURE_OUTSIDE`; an issue the room already had is not blamed).
- `ShellSelectionToolbar.slide.test.tsx` (11): per mode (SURFACE, POCKET, IN_FRAME) two stack buttons, group name, no inward / outward / none; pressed state follows the swing, NONE presses neither and shows no aç/kapat; pressing the other side saves `INWARD_RIGHT` through the room PATCH and the store; the already-set side saves nothing; a side with no free wall is unavailable with the reason and saves nothing; in-frame never blocks; aç/kapat toggles `openDoors`; hinged door, no product and a NULL-mode SLIDING product keep the three hinge buttons.
- `StyleSheets.slideSide.test.tsx` (6): card chips and title for a sliding door, aç/kapat, saving INWARD_RIGHT, a blocked side disabled with its reason, hinged card unchanged (five chips, "Açılış yönü"), no product / NULL mode unchanged; the sheet's interior-wall picker offers the wall action and PATCHes that wall only while the pick goes through the real `/designs/:id/opening-product` call.
- `OpeningProductPicker.slide.test.tsx` (19): no facets for hinged-only catalogue; facets with a sliding product; Menteşeli / Sürgülü / each sub-mode filter and reset; empty facet text; facets while more pages exist; mode and free-wall notes; blocked cards `NO_STACK_SPACE`, `TOO_TALL`, `WALL_TOO_THIN` disabled with the reason; the wall action only for interior `WALL_TOO_THIN` (not outer wall, not at 12.5 cm, not for `NO_STACK_SPACE`); one tap (PATCH carries only `structures`, depth 0.125, then the pick with the new-depth patch, order, status text); the resize patch kept; a refused pick restores (two PATCHes, store back at 0.10); a refused wall PATCH picks nothing; structure validation respected (flush wall: no PATCH, no pick); never an outer wall or opening list in the PATCH; **undo flow** (Ctrl+Z restores the scene exactly, the wall stays 12.5, the restore button puts it back); the restore button hides when the depth changed.
- `slidingStackArrow.ui.test.tsx` (5): arrow from the left / right hole edge toward the wall start / end, numbers on wall 0, just inside the room, absent for hinged / no product / NULL mode / no side, length clamp.
- Mutation checks: dropping the `interiorWallId` condition fails the outer-wall test; dropping the restore after a refused pick fails the restore test.

## Checks (one package at a time; no server, no port, no DB)

Setup: `pnpm install --frozen-lockfile --offline --ignore-scripts` and `pnpm build` of scene-schema and scene-engine in the worktree (no source change in them).

| Check | Result |
|---|---|
| web `vitest run` (all) | 225 files, see the last section for the final count |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| eslint `--max-warnings 0` on every changed or new .ts/.tsx file | clean |
| goldens (`hinged-doors`, `opening-product-pose`, `window-rails*`, `live-product-shapes`, ...) | unchanged and passing; the diff touches no `__golden__` file |

Not run: Playwright (the spec's isolated 3101/5274 run needs servers; not started here), scene-engine / api / worker (untouched), catalog-manifest.

## Deviations and notes

1. **Wall thickening is two steps, not one** (history is scene-only; see above). One tap does the whole action; undo is Ctrl+Z plus the restore button.
2. **Stack-side pre-check covers space only** (`slideSideBlocks`: the free run, as `effectiveFit` and the server use). The spec's "or a blocking item" is not pre-checked: items in the clearance strip stay a server WARNING and the `DOOR_SLIDE_CLEARANCE` validation issue after the flip (spec 2.7: a side flip bypasses the atomic pick).
3. **Only a product with a `slideMode` is a slide product in the UI** (as in the render part). A NULL-mode SLIDING product keeps the three hinge buttons, the arc and no facet note.
4. **Facets use plain wrapped chips**, not `ChipRow` (no drag-scroll or `ResizeObserver` in the picker), and are hidden until a sliding product is loaded or `hasNextPage`.
5. **Plan arrow** is drawn for outer-wall doors only (`FloorPlanView` draws `room.openings` only; interior-wall openings are not in the plan). `FloorPlanSvg` (the list thumbnail) has no product knowledge and gets no arrow, like its arc.
6. The picker card is now a wrapper `div` (button inside) so the wall action is a sibling, not a nested button; `block w-full` keeps the layout. Existing picker tests pass unchanged.
7. `OUTWARD` stays disabled for interior SURFACE doors only through the fit (1a-ii); the toolbar and chips never offer outward for a slide product, so nothing extra was needed here. Face 1 is G1b-1c.
8. Interior architect still to confirm `POCKET_MIN_WALL_DEPTH` 0.125 and the pocket run (1a-ii note); the button text takes its number from `minWallDepth`, so a changed constant changes the text and the patch together.

## Review round (independent review; fixes in new commits)

1. **Restore can no longer leave a pocket door in a thin wall.** The "Eski kalınlığa dön" button is replaced by a note ("Cep kapı bu kalınlığı gerektirir; ... önce kapıyı kaldırın (geri al)") while a POCKET product is fitted to a door of that wall (`pocketDoorOnStructure`, read from the live scene and room), and appears once the door is gone (after Ctrl+Z). The hook's `restore` refuses too (defence in depth, no PATCH). Tests: restore hidden without undo, allowed after undo, hook refusal.
2. **Thickening that would add a BLOCK is refused before the PATCH.** `useSetInteriorWallDepth.thicken` runs `validateEditorScene` on the current room and on the thickened room against the current scene and refuses on any NEW BLOCK issue (`newBlockIssues`; ones the room already had are not blamed). `STRUCTURE_COLLISION` names the cause ("Duvarın yanındaki eşya çakışır: ... {{count}} eşya ..."), any other new BLOCK gets a generic text; tr/en. Tests: an item 5 mm off the wall is refused (no PATCH, no pick); the same room with the item clear, with no items, and with an item the wall already collided with all thicken.
3. **A failed rollback is not silent.** If the pick is refused and the rollback PATCH fails, the alert says "Kapı uygulanamadı ve duvar eski haline getirilemedi: duvar 12,5 cm kaldı (önceden 10 cm) ...", the thickened state is kept (without the misleading "yapıldı" line) and the restore button appears (subject to item 1). Test: rollback fails, wall stays 0.125, then the button restores it.
4. **Autosave is held** (`autosaveHold`, as the default-door sequence does) across the wall PATCH and the pick, and across the restore PATCH; released in `finally`. Test: hold is 1 while the pick runs, 0 after success, a refused pick and a refused wall PATCH (mutation check: dropping the hold fails it).
5. **Card layout.** The wrapper is `flex min-w-0 flex-col` and the card button `flex-1 w-full`, so a card is as tall as its grid row, as before. Test asserts the classes and that the wrapper holds one button when there is no wall action.
6. **Plan arrow** only for SURFACE and POCKET (not IN_FRAME).
7. **Stack side.** With `swing = NONE` the effective side (`stackHint`, else LEFT) is pressed on the toolbar and the sheet and the arrow points to it; pressing it from NONE saves `INWARD_<side>`. An OUTWARD door shows its side pressed and pressing it saves nothing (`stackSideAction`); the other side saves `INWARD_<side>`. The sheet's status lines name the blocked side and the reason ("Kanat sola toplanamaz: yeterli boş duvar yok."), visible without hover.
8. **Locale numbers.** `formatCm` uses `Intl.NumberFormat(i18n.language)`: "12,5" in tr, "12.5" in en. Test renders the button and status in en.

Re-run: web `vitest run` 225 files, 2625 passed, 1 skipped (after the shared-wall rule); `tsc --noEmit -p tsconfig.app.json` clean; eslint `--max-warnings 0` on the changed files clean; goldens unchanged.

## Shared-wall rule (coordinator follow-up)

The pre-check sees only the open design's items, but the wall depth is room-level: another design of the same room could become unsaveable. So **"Duvarı 12,5 cm yap" is offered only when the room has no other design** (`otherDesigns === 0`; then the flow with the pre-check is unchanged). With `otherDesigns` > 0 nothing is thickened from the picker: the card stays blocked as before and a short text under it says "Bu duvar N tasarımda ortak; kalınlığı Kolon & duvar panelinden değiştirin." (en: "This wall is shared by N designs; change its thickness in the Columns & walls panel."), N counting this design too. The text shows only for a `WALL_TOO_THIN` card of an interior wall. The earlier "N diğer tasarım ... kalınlaşır" button note and status addition were removed (their keys replaced by `thickenSharedWall`). Tests: with other designs no button, no PATCH, no pick, the text (tr and en), blocked card unchanged; with none the action works and no text; the text is absent for a fitting card and for an outer-wall opening.
