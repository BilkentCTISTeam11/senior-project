# GENEL-11: A saved door or window can be moved

ClickUp: z8tj1jaqt1 (related: z8tj1htfka). Branch `fix/genel-aciklik-tasi`, from `main` 609c3d690. Status: implemented, waiting for
review.

## Goal

In the web editor a door or window that is already in its wall can be put somewhere else on that wall, by dragging it or by typing
the place, without losing its product, colour or anything else. Before, it had to be deleted and added again.

## Cause

Moving was built only for the unconfirmed draft. `RoomShell` wraps `o.id === draftOpeningId` in `DraggableOpening`; every other
opening only gets the click and hover handlers. The card saves a changed size with `offset: o.offset` and has no field for the
place. The sill height did have a field (windows); nothing pointed to it as "the height on the wall".

## Decisions

- **State.** The live place is kept in a small store, `openingMove.ts` (`live`, `request`, `refusal`), not in `room` and not in
  `editor.store.ts` (open Pro branches change that file). `Viewport` draws it over the saved room, as `structureDrafts` does for a
  column. The room changes only with the server's answer, through `useOpeningsPersist` and `replaceRoom` (GENEL-08).
- **What starts a drag.** A press on the opening that is already selected (by a tap in 3D or by its card), with the left button or
  one finger. A press on any other opening keeps turning the camera. Products on a touch screen work the same way (select, then
  drag); a column can be dragged without selecting it, but a wall full of windows is where people grab the room to turn it. The drag
  begins after 8 px, the same limit that ends a click, so a tap never moves anything. A second finger puts the opening back and
  becomes a pinch. A pointer cancelled by the system puts it back too.
- **How it moves.** It keeps its distance to the pointer and stops at the wall's ends (the engine's `clampOpeningOffset`), the
  floor and the ceiling, in whole centimetres. A window also moves up and down; each direction lets go of its old value only after
  5 cm, so sliding a window sideways keeps its height. Smaller corrections are typed. From nearly straight above only the place
  along the wall changes. A door stays on the floor.
- **What is allowed.** `openingProblem` only calls the engine: `validateOpeningResize`, `validateStructureOpenings` (interior
  walls) and `validateStructures` (a column or interior wall in front). A drag can pass over another opening; a drop there is not
  sent, the opening goes back and the reason is shown. An unconfirmed door/window counts as another opening.
- **Where the reason is shown.** In the opening's card when the panel is open, like a refused size; otherwise in the red line at
  the top that the other direct actions use (`shellActionError`), also when a phone sheet is at its smallest height.
- **The card.** One more field next to width and height: "Soldan uzaklık (cm)" (seen from inside the room, the wall's start is on
  the left), for an interior wall "Duvar başından (cm)" (it has two sides). It is saved with the same button, also for an
  unconfirmed opening. A field that was not changed keeps its exact value; before, saving one size rounded the others to whole
  centimetres. The card's numbers follow the drag. The hint line stands above the cards and not in the picked one: a line that
  appears when a card is pressed pushes the pressed button away, and the click is lost. With a fitted product the size stays locked and the place is free.
- **Undo.** As for a column: the room is not part of undo/redo, so a move adds no step; an earlier step can still be undone. The
  way back is to drag it back or type the old number.
- **Interior walls** (`structureOpenings`) use the same drag and the same save.
- **What follows a moved window.** The existing room save (CV2-16d0b) moves a curtain rail with its window, in every design of the room. Nothing else
  in the room changes.
- **Not draggable:** read-only designs, presentation, walkthrough, the 2D plan, the render view, while inspecting an item or
  picking a wall, a designed wall opening (`dz:`), and while the previous drop is being saved.
- The save hook is mounted from `useOpeningRemovePersister`: both share one error line, and `EditorShell.tsx` is being changed by a
  Pro branch.

## Files

`apps/web/src/editor/`: `openingMove.ts`, `useOpeningMovePersister.ts`, `three/openingDrag.ts`, `three/useOpeningDrag.ts` (new);
`three/RoomShell.tsx`, `three/Viewport.tsx`, `three/wallDrag.ts`, `three/cursors.ts`, `sheets/StyleSheets.tsx`,
`ShellSelectionToolbar.tsx`, `useOpeningsPersist.ts`; five texts in both locale files; tests; `apps/web/e2e/opening-move.spec.ts`.

## Acceptance criteria

1. A saved door/window is dragged on its wall with the mouse and with one finger at 390 px; the new place is there after a reload.
2. Its card has the distance from the left and, for a window, the height above the floor; the numbers follow the drag.
3. A place outside the wall, on another opening, above the ceiling, at a junction or behind a column is not saved; the opening goes
   back and the reason is shown.
4. Id, product, colour, swing, size and every other opening stay as they were.
5. A tap only selects; a drag on an opening that is not selected turns the camera; a second finger zooms.
6. After a failed save (409, no connection) the opening is back at its old place with the known message, and an unconfirmed
   door/window is still there, still unconfirmed.
7. Nothing moves in the views listed above.

## Follow-ups (not in this change)

- Dragging the edges to resize (z8tj1htfka).
- Window products in other sizes; stacked fixed glazing.
- Moving in the 2D plan, and to another wall.
- The free wall a sliding door needs beside it is not checked when it is moved (nor when it is resized); its card shows the note.
- The browser specs `opening-snap` and `openings` need `pnpm --filter @keyif/worker height-map:backfill` after `pnpm seed`, and
  `opening-product-picker` needs "PW …" door products that no seed or fixture creates.

## Not touched

`editor.store.ts`, `EditorPage.tsx`, `EditorShell.tsx`, `CameraRig.tsx`, `FloatingSelectionToolbar.tsx`, `packages/*`, the API, the
database and the api-client.
