# GENEL-08: An unconfirmed door never locks "+ Ekle"

ClickUp: z8tj1htfk9. Branch `fix/genel-kapi-ekle`, from `main` 1009d16f7. Status: implemented, waiting for review.

## Goal

In the web editor a door or window can always be added again without a reload. An unconfirmed (draft) one is kept, or it is
removed with a message. It is never saved unless the user confirms it.

## Cause

The draft lives in two store fields: the opening itself is inside `room` (`openings` or `structureOpenings`), its id is in
`draftOpeningId`. The server does not know the draft, so every room it returns is without it. `setRoom(serverRoom)` therefore
removes the opening and leaves the id. The "+ Ekle" button is disabled while the id is set, and the card with "İptal" is gone.

Each caller had to put the draft back by itself. Some did (door/window saves, room dimensions, `refreshRoom`), but the last
two only for outer walls. The others did not: column and wall saves, the 3D drag of a column, the two wall thickness hooks,
the wall-id minting of the "Duvar" panel, the AI opening resize and the captured-object retype.

Found next to it:

- Saving, swinging or removing another door from its card sent the draft along and confirmed it.
- "Kapı ekle" / "Pencere ekle" on a selected wall made a second draft. The first one stayed in the room without its id, like a
  saved door.

## Decision

- One helper, `replaceRoom(document)` in `apps/web/src/editor/replaceRoom.ts`, puts a server room into the store. It carries
  the draft over at its latest position, or cancels it (`cancelOpeningDraft`, which also cleans undo/redo) and says so.
- The draft is kept when its wall is still there and it fits it by the engine's own rules: `validateOpeningResize` for an
  outer wall, `validateStructureOpenings` for an interior wall. A column in front of it does not remove it: it can be dragged
  away, and confirming it there already gives a clear error.
- `replaceRoom` itself shows the message, as a toast for 6 seconds, so no caller can forget it. The panels that had their own
  copy of the text no longer show it. (The editor's alert at the top was tried first: on a desktop the open panel covers it.)
- When the server's room already has a new opening equal to the draft (same wall, type, offset, width, height, sill height and
  swing), "Onayla" was saved and only its answer was lost: that opening becomes the confirmed one and keeps the look. Nothing is
  shown. A draft that was changed since is not equal any more: it is dropped with the message when it overlaps the saved one,
  and otherwise stays a draft.
- While a draft waits, adding from a wall's toolbar opens the panel at the draft instead of making a second one.
- "+ Ekle" is disabled only while the draft is really in the room.
- The door/window cards save with `draft: 'keep'`. Only "Onayla" sends the draft.

`setRoom` itself is not changed: `editor.store.ts` and `editor.api.ts` are being changed by `feat/pro-v1-8b-*`. For the same
reason `useRetypeCapturedObject` moves to its own file, and its old copy in `editor.api.ts` stays there unused.
**Follow-up after that branch is merged:** delete `useRetypeCapturedObject` from `editor.api.ts` (and from the list in
`replaceRoom.guard.test.ts`).

## Other follow-ups (not in this change)

- `openModularSheet` in `editor.store.ts` cancels a draft without a message.
- After a 409 a draft that still fits can be dropped when another device made a wall slant or built a column into the draft's
  inner wall next to it.
- `confirmOpeningDraft` in `editor.store.ts` still matches by wall, type, offset and width only: with two new openings of the
  same span in one answer the look can go to the wrong one.
- The toast region is not on screen in presentation mode (`EditorPage.tsx`), so a message there can pass unseen.
- `replaceRoom` does not check that the editor still shows the room the answer belongs to (as `setRoom` did not).

## Files

`apps/web/src/editor/`: `replaceRoom.ts` (new), `useRetypeCapturedObject.ts` (new), `refreshRoom.ts`, `useOpeningsPersist.ts`,
`useStructureMovePersister.ts`, `useThickenInteriorWall.ts`, `designWalls/useWallThickness.ts`, `designWalls/DesignWallsPanel.tsx`,
`ai/useOpeningResize.ts`, `CapturedRetypeSheet.tsx`, `sheets/StructuresTab.tsx`, `sheets/DimensionsTab.tsx`,
`sheets/StyleSheets.tsx`, `ShellSelectionToolbar.tsx`; `components/ui/Toast.tsx` (a time per message, side margin on a phone, the
empty live region stays mounted); one text in both locale files; tests; `apps/web/e2e/opening-draft-lock.spec.ts`.

## Acceptance criteria

1. With a draft on an outer or interior wall, saving a column or wall, or a 409 on that save, keeps the draft; it can still be
   confirmed or cancelled.
2. When the draft no longer fits (its wall was removed or shortened, or another opening is there now) it is removed, a toast
   says so, and "+ Ekle" is enabled.
3. The same holds for the other places listed under "Cause".
4. Until "Onayla" the server never receives the draft, whatever else is saved.
5. Undo and redo work across these changes, and keep or lose the draft's look together with the draft.
6. Adding from a wall's toolbar never leaves a draft behind.
7. A test fails when a new caller uses `setRoom` directly.

## Not touched

`editor.store.ts`, `editor.api.ts`, `EditorPage.tsx`, `EditorShell.tsx`, `CatalogSheet.tsx`, `CostSheet.tsx`, `Sheet.tsx`,
`sheetSnap.ts`, `packages/*`, the API, the database and the api-client.
