# GENEL-14: Resize a door or window by dragging its edges

ClickUp: z8tj1htfka. Branch `feat/genel-aciklik-boyut`, from `main` 2ffbfaa68. Builds on GENEL-11 (moving a saved opening). Status:
implemented behind the flag, reviewed.

## Goal

The owner: "sizing a door, a window or a raised/dropped area means typing numbers without seeing the effect. Drag handles to move an
opening along its wall and to change its width; drag the edges of raised/dropped areas; show the numbers live while dragging, so typing
becomes optional." Moving is on `main` (GENEL-11). Raised/dropped areas have handles behind their own flags (see "Areas"). This task adds
the missing part: dragging the edges of a door/window in the 3D view.

## Decisions

- **One mechanism.** The drag is `useOpeningDrag` with an `edge`; the live size travels in `openingMove` next to the live place, and the
  drop is saved by `useOpeningMovePersister`. So tap, second finger, cancel, Escape, unmount, the busy state, 409, offline and "another
  room meanwhile" are the ones of GENEL-11.
- **Handles.** Left, right and top; a window also has one at the bottom (the sill). A dot of 14 px with a hit disc of 44 px at every zoom,
  the look of the area handles. They show on the selected opening, over the room, and only while its wall is drawn. While one is dragged
  the others are hidden.
- **Small openings.** The middle 44 px of the opening always stay free for moving it: when an edge is nearer to the middle than 44 px on
  the screen, its handle stands further out. Where two press areas overlap, the nearer dot takes the press. On a wall seen from the side a top or
  bottom handle that would stand inside a side handle's press area is not shown; another view, or the card, changes the height.
- **What a drag changes.** Only the dragged edge. The size becomes a whole centimetre and the opposite edge keeps its exact place, so
  after a drag of the left edge the distance is whole only if the right edge was at a whole centimetre.
- **Limits.** The engine's `validateOpeningResize` is asked for the nearest size that it accepts: smallest and largest size, the wall's
  ends (5 cm before them, as the move, or nearer if it already stood nearer), floor and ceiling. Another opening, a junction or a column
  does not stop the drag; there the drop goes back with the reason, as for the move (`openingProblem`).
- **From above** a wall is a line: only the sides can be dragged there. What counts is the way from the camera to the handle, so on a wide
  screen an opening far from the middle can still show its top.
- **Fitted product.** The size is locked in the card (`resolveOpeningProduct`), so there are no handles.
- **The numbers.** All four card fields follow. When the card is not visible, the existing `DimensionLine` shows the width or the height
  that is being changed; for the bottom edge also the height above the floor.
- **Curtain rail.** It grows or shrinks with its window and stays over its middle, as when a size is typed (the engine's
  `reconcileOpeningBindings`). It follows when the save has answered, not during the drag.
- **Unconfirmed opening.** It has the same handles; the drop changes it locally and it stays unconfirmed.
- **Flag.** `VITE_OPENING_RESIZE_3D`, `1` = on, empty = off, baked in at build time like `VITE_CAMERA_LENS`. Off: nothing is mounted.

## Areas (only their build flags)

Edge handles for raised/dropped areas exist (LV-8b): in the 2D plan with `VITE_AREA_LISTS=1` and `VITE_AREA_EDIT=1`, in 3D with
`VITE_AREA_EDIT_3D=1` too, after pressing "Düzenle" in the area's panel. The web image could only be built with `VITE_AREA_LISTS`; this
change passes the other two as well, both off.

## Files

`apps/web/src/editor/`: `three/OpeningResizeHandles.tsx` (new), `three/openingDrag.ts`, `three/useOpeningDrag.ts`, `three/cursors.ts`,
`three/Viewport.tsx`, `openingMove.ts`, `useOpeningMovePersister.ts`, `sheets/StyleSheets.tsx`; one text in both locale files; tests;
`apps/web/e2e/opening-resize.spec.ts`, `apps/web/e2e/openingWorld.ts` (helpers shared with `opening-move.spec.ts`), `apps/web/playwright.opening-resize.config.ts`, `apps/web/playwright.config.ts`. The flag:
`.env.example`, `infra/.env.production.example`, `infra/docker/web.Dockerfile`, `infra/docker-compose.tunnel.yml`.

## Acceptance criteria

1. With the flag, the selected saved door/window is resized by its handles with the mouse (1280 px) and one finger (390 px); the new size
   is there after a reload and everything else about it is the same.
2. The opposite edge does not move; a door stays on the floor; the size is in whole centimetres and stops at the limits above.
3. A size that overlaps another opening is not saved; the opening goes back and the reason is shown.
4. The card's fields follow; without the card a label shows the size.
5. No handles: with a fitted product, on another opening, read-only, presentation, walkthrough, plan, inspect and pick modes.
6. A tap on a handle changes nothing; the body still moves the opening; a second finger, a cancelled pointer, Escape and leaving the view
   put it back and free the camera. No drag starts while another door/window save runs.
7. A failed save (409, no connection) puts it back with the message; an unconfirmed opening elsewhere stays unconfirmed; the curtain rail
   and the colour stay with the opening. Interior walls too.
8. Without the flag no handle, no text and no other behaviour.

## Not touched

`editor.store.ts`, `EditorPage.tsx`, `EditorShell.tsx`, `FloatingSelectionToolbar.tsx`, `areaEdit/`, `packages/*`, the API, the schema and
the api-client.

## Follow-ups (not in this change)

- A live label for the move when the card is closed.
- Whether to turn the area flags on (owner).
- "Görseli paylaş" draws the selection outline and the handles of a selected opening into the picture.
- Dragging edges in the 2D plan.
- A test that a faded wall hides its handles.
