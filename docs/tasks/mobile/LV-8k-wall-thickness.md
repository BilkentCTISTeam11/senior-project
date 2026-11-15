# LV-8k — wall thickness per wall (deeper niches first)

Status: spec rev 1 (2026-11-15), not reviewed. Plan: `LV-8ijk-future-parts-plan.md` (LV-8k). Owner decisions: the
thickness is **typed per wall by the user**; **deeper niches first** (exact net areas later). Built on a follow-up
branch after #156; touches files of RoomPlan (home views) and Katalog (opening products) only where listed in §6.

## 1. Model

- The room polygon stays the INNER face of the walls. A wall's body grows outward by its thickness, as today.
- `RoomWallSchema` gains `thickness?: number` (metres). Absent = `WALL_THICKNESS` (0.10), unchanged in every byte.
  Validator range 0.10–0.60 (`WALL_THICKNESS_RANGE`); thinner than today's shell is not offered (every reader assumes
  at least 0.10).
- `wallThicknessOf(room, wallIndex)` (new, `wallIds.ts` or `walls.ts`): the stored value in range, else 0.10. The only
  reader of the field.
- Slabs are decoupled: `FLOOR_SLAB_THICKNESS` and `CEILING_EDGE_THICKNESS` become their own constants (0.10), no
  longer aliases of the wall constant. No value changes.

## 2. What uses it in this part (8k-1)

1. **Room shell in the editor** (`extrudeRoom`): the outer polygon is built per edge with each wall's thickness (the
   corner is the intersection of the two offset lines; parallel neighbours and reflex corners as today's
   `outerEndAt` rules, generalised), so wall bodies, caps, corner wedges and opening reveals have the real depth.
   `extrudeRoom(room, wallThickness, options)` keeps its scalar parameter as the fallback for walls without a stored
   value; new option `perWallThickness?: boolean` (default false). The editor's `RoomShell` passes true; every other
   caller is unchanged (§4).
2. **Niches** (`nicheMax(room, wallIndex)` = `wallThicknessOf − 0.02`, capped by the schema's niche bound 0.25): a
   25 cm wall takes a 23 cm niche. The clamp in `extrude.ts` (`min(depth, wallThickness)`) uses the wall's own value.
   Texts that hard-code "8 cm" take the number from the function.
3. **Linings and wall zones** of 8f that reference the body depth use the same function.

Openings in a thicker wall: the opening product stays where it is today, on the 0.10 reference measured from the
inner face (centre 5 cm behind the inner face); the reveal behind it is drawn to the outer face. `openingHostOf`,
pocket-door rules and the catalogue's `OPENING_WALL_THICKNESS` do not change in this part (Katalog decides later
whether a thick outer wall may host a pocket door or a deep-set window).

## 3. Editing (web, flag `VITE_WALL_THICKNESS`, default off)

- In the wall panel (where 8f's wall tools live, by wall name from `wallNames.ts`): **Duvar kalınlığı** in cm
  (10–60), with "Varsayılan (10 cm)" to clear it. One undo step. The niche depth limit text updates at once.
- Room PATCH gains `wallThickness?: Record<wallId, number | null>` (null clears). The server validates the range and
  that every id exists; unknown ids → 400 `WALL_THICKNESS_INVALID` with reason. It is not part of `shapes` markers:
  walls are kept by id, a client that does not send the key changes nothing.
- A room without wall ids gets them first through the existing `ensureWallIds` path.

## 4. What does NOT change in this part

- Home views and placement (`homeShell`, `homeDollhouse`, `sharedWalls`, `placementAlign/Snap`, overview, mobile
  home plan): they keep the uniform 0.10 shell. Reason: between two rooms the body is already derived from the
  distance between their inner faces; a typed thickness on a shared wall would contradict it. In the dollhouse the
  room shells are extruded with `perWallThickness: false`, and a niche deeper than the uniform shell is drawn clamped
  to it there (existing clamp). 8k-2 (with RoomPlan) defines: typed thickness applies to walls with no neighbour
  (exterior walls); a shared wall shows its derived thickness read-only.
- `stairSolidObstacles` (uniform offset), AI layout, capture, phone drawing, areas.
- No scan-derived thickness (RoomPlan surfaces carry none).

## 5. Server and stored data

- `reconcileWallIds` returns fresh `{id}` objects today: it must carry `thickness` by id through outline edits
  (a wall that is split gives both parts the value; a removed wall's value goes with it); re-anchoring does not touch
  walls. `apps/worker/src/wall-ids-backfill.ts` and `mintWallIds` create walls without a thickness.
- Design zones (8f niches) are validated against `nicheMax` with the room's stored thickness: lowering a wall's
  thickness under a stored niche is refused on the room PATCH (`WALL_THICKNESS_INVALID`, reason `NICHE_DEEPER`, lists
  the zone ids of live designs), like the existing `ROOM_HAS_DESIGN_ZONES` style gates.
- Sharing view passes `walls` through (already does); Swagger + api-client regenerated; no migration.
- Rollout: API first. An older API parse strips `thickness` (`z.object`), so a room re-saved by an old API loses it
  and deep niches become `WALL_ZONE_NICHE_TOO_DEEP` warnings (stored content is a WARNING, never deleted).

## 6. Other teams' files touched

- Katalog: `RoomShell.tsx` `OpeningProduct` call for outer walls (reveal only; product position unchanged).
- RoomPlan: none in 8k-1 (their callers keep the default). 8k-2 is a joint spec.
- Shared: `extrude.ts`, `designZones.ts` (`nicheMax`, `WALL_BODY`), scene-schema `index.ts`, `rooms.service.ts`.

## 7. Tests

- Legacy byte identity: every room without a stored thickness, and every caller without `perWallThickness`
  (`extrudeLegacyRegression` hashes untouched).
- Geometry: rectangle with one 25 cm wall and three default: outer corners at the right points, caps, wedges, no
  gap or overlap at the two mixed corners; L room with a thick wall at the reflex corner; a slanted wall; an opening
  in the thick wall (reveal depth 0.25, product position unchanged); a 23 cm niche (back face inside the body, outer
  face intact); shared-interval skipping still works.
- `nicheMax` per wall; 8f conflict codes; text numbers.
- API: PATCH set/clear, range, unknown id, carried through an outline edit (split, remove), niche gate, sharing,
  Swagger; old client PATCH without the key keeps values.
- Web: field, undo, limit text, flag off (no field, stored values untouched on save).
- Dollhouse: unchanged hashes with a thick wall stored; deep niche clamped there.

## 8. Open points for the architect review

- Is "inner face fixed, grow outward" right for the editor when the dollhouse stays uniform (visible mismatch between
  the two views until 8k-2)?
- Is a separate `perWallThickness` option the safest switch, or should `extrudeRoom` always read the room and the
  dollhouse strip the values?
- Opening product depth position in thick walls (inner-face reference) — acceptable for v1?
- PATCH shape (`wallThickness` map vs `walls` array).
