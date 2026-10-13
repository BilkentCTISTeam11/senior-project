# 33 — A newly added door/window keeps its style, colour and position after "Onayla"

Status: done (local commit on feature/editor-test, not pushed). Source: manual test step 4, C-9 (2026-09-29): "after adding a window I changed its colour, style and
placement, but when I pressed Onayla (confirm) the changes were not kept and the window was placed with the defaults.
Same for doors."

## Today (verified in code)

- Add flow: Kapı & pencere sheet → "+ Ekle" → pick wall/type → `addOpeningDraft(wallIndex, type)`
  (`apps/web/src/editor/editor.store.ts:1003`) inserts a draft opening into the **room** with a client `newId()` and sets
  `draftOpeningId`; dragging it along the wall calls `moveOpeningDraft(offset)` (`editor.store.ts:1026`).
- While it is a draft, the style / colour chips call `setOpeningFinish(o.id, …)` (`sheets/StyleSheets.tsx` ~632), which
  writes an entry keyed by the **draft id** into the **scene** (`SceneDocument.openings[].openingId`, design-level state).
- "Onayla" calls `persist(room.openings)` (`StyleSheets.tsx:399-414`): `PATCH /api/v1/rooms/:id` with every opening
  (`toOpeningInput` sends the id), then `setRoom(result.document)` and `clearDraftOpening()`.
- The API **replaces unknown ids**: `apps/api/src/rooms/rooms.service.ts:~401-414` `buildOpenings` keeps a client id only
  if it already exists on this room (`existingIds.has(o.id) ? o.id : randomUUID()`) — deliberately, see the comment
  there (a client must not be able to choose ids). So the confirmed opening gets a **new server id**, the scene's finish
  entry still points at the old draft id → the new opening renders with the default style/colour. This explains the
  style/colour part of the report.
- The **position** loss is not explained by the code above (the dragged `offset` is part of the openings sent to the
  API). Reproduce it first: check whether the drag actually reaches `moveOpeningDraft` before "Onayla", whether a
  size-field blur (`commitSize` → a PATCH while the draft exists) persists the draft early at its default offset and
  then a later confirm doesn't re-send the moved offset, and whether `setRoom(result.document)` or a re-fetch of the
  room overwrites the local offset. Fix whatever you find.

## What to build

1. **Carry the finish over to the server id on confirm.** After the PATCH succeeds, identify the confirmed opening in
   `result.document.openings` (the one whose id was not in the room before the PATCH — there is exactly one draft; match
   it by wallIndex/type/offset/width if needed) and move the scene finish entry from the draft id to that id as part of
   the same user action (one undo step; mark the design dirty so the next design Save persists it — or, if the editor
   already autosaves designs, make sure it is included). Do **not** change the API's id policy.
2. **Keep the position:** whatever the reproduction shows, the confirmed opening must be at the offset the user dragged
   it to, with the width/height/sill the user typed while it was a draft.
3. Cancel ("Vazgeç") must still drop the draft and any finish entry written for the draft id (no orphan entries left in
   the scene).
4. Same for doors and windows.

## Tests

- e2e (desktop + mobile, `room-openings.spec.ts` or a new spec): add a window → drag it along the wall → pick a
  non-default style and colour → Onayla → the 3D-backed state (`GET /api/v1/rooms/:id` for offset; design scene after
  Save for the finish keyed by the **new** id) shows the dragged offset and the chosen style/colour; reload → still
  there. Same for a door. Cancel path: no finish entry left for the draft id.
- Unit test for the id-remap helper if you extract one.
- `pnpm lint && pnpm typecheck && pnpm test`; `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e
  --project=desktop --project=mobile` (known flaky on the unchanged branch: `editor.spec.ts`, `walkthrough.spec.ts`
  mobile, `first-increment.spec.ts`).

## Environment

`/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001 (do not kill/start API processes — tell me if you need a
restart), leave the local `apps/web/vite.config.ts` port change alone, always `E2E_BASE_URL=http://localhost:5174`,
don't edit designs/rooms you did not create.

## Verify

Do **not** commit. Report the root cause of the position loss you reproduced, and how the finish is re-keyed.
