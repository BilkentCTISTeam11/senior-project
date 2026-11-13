# P3-6n — rooms scanned inside each other: warning, stair footprint rule, "yine de kaydet"

Status: spec, rev 1 (2026-11-13). Owner decisions (E23c/E29e, 2026-11-12/13): (1) Stairs hall and Corridor are scanned as two rooms
(each scan stops at the opening or sliding door line; matching openings become a connection); (2) an overlap warning after placement
with "Yeniden tara / Birini sil / Yine de bırak", also shown in the stair editor as the reason for wall conflicts; (3) the stair
footprint must lie inside its lower room; "Merdiven odası yap" stays for rooms that are not stair rooms; (4) the editor offers
"N hata var, yine de kaydet?" on blocking stair conflicts (E28f style). Background: Evim's scan has Corridor / Hall overlapping the
Stairs hall by 96 % (4.25 of 4.42 m²), so every stair position collides and Kaydet stays disabled.

## 1. Overlap warning (rooms)
- Pairs: two placed spaces on the same level whose home-frame floors overlap by more than `OVERLAP_SHARE` of the smaller
  (`placementAlign.ts`, the `NESTED` rule: same constant, one function `nestedPairs(home)` exported from the engine).
- Where shown: (a) phone home screen and web home page: a card above the level list "Corridor / Hall ve Stairs %96 üst üste"
  with three buttons; (b) the placement summary ("Kaymaları düzelt") keeps its NESTED residual and links to the same card; (c) the
  stair editor: a STAIR_SOLID_CONFLICT whose obstacle room is one of a nested pair gets the extra line "Bu oda X ile iç içe taranmış".
- Buttons: **Yeniden tara** (starts the capture flow for that room name, the old space is kept until the new one is saved), **Birini
  sil** (picker of the two, uses the existing delete room dialog), **Yine de bırak** (dismisses the card for this pair; stored per home
  as a list of pair ids in the home's metadata, see §5).

## 2. Footprint rule
- New engine issue `STAIR_FOOTPRINT_OUTSIDE_ROOM` (blocking): the stair footprint (`stairFootprint`) is not inside the lower space's
  polygon within `STAIR_FIT_TOLERANCE` (2 cm, the `stairFits` rule). Editor: Kaydet disabled with the reason; API
  `POST/PATCH /homes/:id/connections` for a STAIR: 422 `STAIR_FOOTPRINT_OUTSIDE_ROOM` from the same engine function. It covers a
  stair in a living room (the living room is the lower space; it is eligible when it has a scanned stairs object or is marked).
- Existing stairs that already violate it stay readable; a later save must fix it (like P3-6k overlap).

## 3. "N hata var, yine de kaydet?"
- Applies to **STAIR_SOLID_CONFLICT only** (walls, columns, shared bodies). All other blocking issues (overlap with another stair, room
  not eligible, footprint outside the room, geometry unresolved, schema) stay hard.
- Editor (web and phone): when the only blocking issues are solid conflicts, Kaydet turns into "N çakışma var, yine de kaydet?"
  with a confirm dialog listing the conflicts (room + wall); confirming saves with `acknowledgeConflicts: true`.
- API: a STAIR POST/PATCH whose solid check reports CONFIRMED_MODEL_INTERSECTION answers 409 `STAIR_GEOMETRY_CONFLICT` as today
  unless the body has `acknowledgeConflicts: true`; then it saves and stores `params.acknowledgedConflicts = <count>` is NOT added to
  params; instead the response carries the conflicts in `warnings` and the row stays valid. (No schema change: acknowledgement is per
  request.) Unresolved geometry (422 STAIR_GEOMETRY_UNRESOLVED) is never acknowledgeable.
- The home views keep showing the stair's own warning chips (RAILING_IN_WALL, STAIRWELL_UNDER_WALL ...) as today.

## 4. Picking (the reported symptom)
- The overview and the card list resolve a tap to the smallest room at the point. For a nested pair that makes the larger room hard to
  pick. Rule: on a nested pair, a tap outside the smaller room's polygon (inside the larger) picks the larger; inside the smaller picks
  the smaller. Verify on Evim (card shows "Corridor / Hall" where Stairs is meant: see §6).

## 5. Storage
- "Yine de bırak" for a pair needs a place: `Home.settings` does not exist; use a small `dismissedOverlaps: string[]` in the home's
  JSON metadata if one exists, else a localStorage key per home on the device (no migration). Decide in the architect review.

## 6. Acceptance
- Engine: `nestedPairs` returns Evim's Corridor/Stairs pair with the share; `STAIR_FOOTPRINT_OUTSIDE_ROOM` for a stair dragged into the
  living room; both unit-tested with the Evim geometry fixture.
- API e2e (`keyif_roomplan_e2e`, Redis 13): footprint outside → 422; solid conflict without flag → 409, with flag → 200 and warnings.
- Web + phone: card with the three buttons; Kaydet flow with the confirm; the stair editor reason line.
- The Stairs card on the home screen shows the right room names (the "Corridor / Hall shows as Stairs" report).
