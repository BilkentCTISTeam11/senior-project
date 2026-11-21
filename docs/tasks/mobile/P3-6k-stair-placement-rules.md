# P3-6k — stair placement rules: no overlap, only in a stair room

Status: spec, rev 1 (2026-11-10). Owner's E21 step 5 notes: a second stair can still be placed on top of the first;
that must be an error and the stair must not be saved there. And a stair must not be placeable in a room that has no
stair in the scan or whose type is not a stair room.

## 1. Overlap is an error

- Today `STAIR_OVERLAP` (`packages/scene-engine/src/stairOverlap.ts`) is a note. It becomes an **error**: two stairs of the
  same home whose footprints overlap (same rules as today for the overlap test and its tolerance) cannot be saved.
- Editor (phone `StairEditor.tsx`, web `StairEditorPanel.tsx`): the issue shows as an error in the summary row and the
  notes, with the other stair named; **Kaydet** is disabled with the reason under it ("Başka bir merdivenle
  çakışıyor: önce taşıyın"). Moving the stair off the other one enables Save again.
- **Merdiven ekle** places the new stair where it does not overlap: the seed placement (`seedStairParams`) is tried
  against the existing stairs first; if no free spot is found, the editor opens with the error shown.
- Server: `POST /homes/:id/connections` and `PATCH …/connections/:id` reject a STAIR whose footprint overlaps another
  live STAIR of the home with 409 `STAIR_OVERLAP` (`details.otherId`), using the same engine function the editor uses.
  Existing overlapping rows stay readable; any later save of one of them must resolve the overlap.

## 2. Only in a stair room

- A stair's **lower space** must be eligible: its kind is `STAIR_HALL`, or its room has a captured object of category
  `structure.stairs` (RoomPlan saw a stair there). The upper space is unchanged (any space on another level).
- Editor: the lower-room picker lists eligible rooms first; ineligible rooms are shown disabled with "Bu odada
  merdiven yok" and a button **Merdiven odası yap** that sets the space kind to `STAIR_HALL` (existing space PATCH,
  `kind`) after a confirm ("{room} merdiven odası olarak işaretlensin mi?"). **Merdiven ekle** starts with the first
  eligible room; when the home has none it says so and offers the same button for the chosen room.
- An existing stair whose lower space is not eligible shows the error "Merdiven, merdiveni olmayan bir odada" and
  cannot be saved until the room is marked or the stair is moved to an eligible room.
- Server: the same rule on POST/PATCH of a STAIR connection: 422 `STAIR_ROOM_NOT_ELIGIBLE`. The scan's seeded stair
  (P3-6i) already uses a stair hall; check that seeding only targets eligible spaces.

## 3. Tests

- Engine: overlap severity; eligibility helper (kind, captured stairs object, neither).
- API e2e (`keyif_roomplan_e2e`, Redis 13): overlapping POST and PATCH → 409; non-eligible lower space → 422; marking the
  room `STAIR_HALL` then succeeds; a captured-stairs room is eligible without marking.
- Phone and web editor: Save disabled with the reason on overlap and on an ineligible room; Merdiven ekle avoids the
  existing stair; Merdiven odası yap flow with confirm.
