# P3-6n — rooms scanned inside each other: warning, stair footprint rule, "yine de kaydet"

Status: spec, rev 2 (2026-11-13; architect review applied: nestedPairs extraction, no rescan entry point yet, API flag details, picking and storage decisions). Owner decisions (E23c/E29e, 2026-11-12/13): (1) Stairs hall and Corridor are scanned as two rooms
(each scan stops at the opening or sliding door line; matching openings become a connection); (2) an overlap warning after placement
with "Yeniden tara / Birini sil / Yine de bırak", also shown in the stair editor as the reason for wall conflicts; (3) the stair
footprint must lie inside its lower room; "Merdiven odası yap" stays for rooms that are not stair rooms; (4) the editor offers
"N hata var, yine de kaydet?" on blocking stair conflicts (E28f style). Background: Evim's scan has Corridor / Hall overlapping the
Stairs hall by 96 % (4.25 of 4.42 m²), so every stair position collides and Kaydet stays disabled.

## 1. Overlap warning (rooms)
- One function `nestedPairs(home): { aId, bId, share }[]` in the engine (share = intersection area / the smaller area; the pair key
  stays `a|b` as in `placementAlign.ts:148`). Refactor: the three copies use it: `roomOverlaps` (placementAlign.ts ~640-655), the
  `NESTED` skip (:302) and `overlaps` in `homePlan.ts:239-249` (`OVERLAP_SHARE`, :135).
- Data for the card: `HomePlanLevel.rooms[].overlaps` (homePlan.ts:239) already flags nested rooms per level and `HomePlanSvg.tsx`
  (:696-700) draws them in the warning colour; the card reuses it. Where shown: (a) phone home screen
  (`apps/mobile/src/app/homes/[id].tsx`, above the level list) and web home page: "Corridor / Hall ve Stairs %96 üst üste"; (b) the
  placement summary ("Kaymaları düzelt") keeps its NESTED residual and links to the card; (c) the stair editor: a solid conflict whose
  obstacle room belongs to a nested pair gets the extra line "Bu oda X ile iç içe taranmış".
- Buttons now: **Birini sil** (picker of the two rooms; uses the room delete action of the home screen, verify its name in the code before
  building) and **Yine de bırak** (dismisses the card for the pair).
- **Yeniden tara**: no rescan-room-by-name entry exists in the capture flow (rooms are named by index). Cut from this build; the user
  scans the room again as a new room and deletes the old one. A follow-up spec may add a route with a preset name and a swap of the old
  space; the card text then says "Odayı yeniden tarayıp eskisini sil".
- Dismissal ("Yine de bırak"): the Home model has no settings column (schema.prisma ~1518: id, userId, name, timestamps). Stored per
  device (localStorage on web, AsyncStorage on the phone), key per home and pair. Not synced between web and phone (decided default).

## 2. Footprint rule
- New engine issue `STAIR_FOOTPRINT_OUTSIDE_ROOM` (blocking): the stair footprint (`stairFootprint`) is not inside the lower space's
  polygon within `STAIR_FIT_TOLERANCE` (2 cm, the `stairFits` rule). Editor: Kaydet disabled with the reason; API
  `POST/PATCH /homes/:id/connections` for a STAIR: 422 `STAIR_FOOTPRINT_OUTSIDE_ROOM` from the same engine function. It covers a
  stair in a living room (the living room is the lower space; it is eligible when it has a scanned stairs object or is marked).
- Order of checks on POST/PATCH: STAIR_ROOM_NOT_ELIGIBLE, then STAIR_OVERLAP, then STAIR_FOOTPRINT_OUTSIDE_ROOM, then the solid check.
- Legacy stairs (Evim) stay readable. The check runs on a PATCH only when it changes the footprint (origin, direction, type, width,
  flight split, winders, tread, landing, lower space); a railing-only or note-only PATCH is not blocked (decided default). The editor
  applies the same rule: the reason shows, Kaydet is disabled only while the footprint is outside AND the draft footprint differs from
  the stored one.

## 3. "N hata var, yine de kaydet?"
- Applies to the **solid conflict only**: engine `stairSolidCheck` status CONFIRMED_MODEL_INTERSECTION, API error
  `STAIR_GEOMETRY_CONFLICT` (homes.solids.ts:39-40 `solidError`, raised by `assertStairSolids` :50-60 from homes.service.ts:728 create
  and :798 patch). `assertPlacementSolids` (homes.solids.ts:70, placements) is NOT affected by the flag. All other blocking issues
  (overlap with another stair, room not eligible, footprint outside the room, STAIR_GEOMETRY_UNRESOLVED, schema) stay hard.
- Editor (web and phone): when the only blocking issues are solid conflicts, Kaydet turns into "N çakışma var, yine de kaydet?" with a
  confirm dialog listing the conflicts (room + wall, computed locally by `stairSolidCheck`); confirming saves with
  `acknowledgeConflicts: true`.
- API: `CreateConnectionDto` / `UpdateConnectionDto` (home.dto.ts:115, :142) get optional `acknowledgeConflicts: boolean`; with it the
  STAIR_GEOMETRY_CONFLICT of `assertStairSolids` is skipped (the check still runs; unresolved geometry still throws). No response field:
  the editor recomputes the conflicts locally, nothing is stored (acknowledgement is per request). Update the `@ApiConflictResponse` text
  (homes.controller.ts:117/135/146), regenerate `packages/api-client` (openapi.json, schema.d.ts) in the merge worktree, and send the flag
  from `apps/web/src/rooms/homes.api.ts` (:209/238/274) and `apps/mobile/src/capture/homeCapture.api.ts` (:116/151/171).

## 4. Picking and labels (reported symptom)
- The overview resolves a tap by r3f raycast per room mesh (`HomeOverview.tsx:779` `roomPick` -> `onPickRoom`, `RoomMesh onSelect` :828),
  first hit wins: for a nested pair the pick depends on the mesh depth, not on the polygon. Rule: `roomPick` does a point-in-polygon test
  against the nested pair: inside the smaller room's polygon picks the smaller, otherwise the larger.
- The mobile card list is one Pressable per room (no ambiguity). The report "the card shows Corridor / Hall where Stairs is meant" is
  probably a label problem: `HomeOverview.tsx:454` weights labels by area and hides the smaller label. Investigate separately and fix
  there (no change in this spec's data model).

## 6. Acceptance
- Engine: `nestedPairs` (shared by the three former copies) returns Evim's Corridor/Stairs pair with the share; `STAIR_FOOTPRINT_OUTSIDE_ROOM` for a stair dragged into the
  living room; both unit-tested with the Evim geometry fixture.
- API e2e (`keyif_roomplan_e2e`, Redis 13): footprint outside → 422; solid conflict without flag → 409, with flag → 200 and warnings.
- Web + phone: card with the two buttons (Birini sil, Yine de bırak); Kaydet flow with the confirm; the stair editor reason line.
- The Stairs card on the home screen shows the right room names (the "Corridor / Hall shows as Stairs" report).
