# P3-6m — the wall handrail is visible (3B and plan), the wall beside the stair comes from the scan

Status: spec, rev 1 (2026-11-13). Owner decision (E23c, 2026-11-12): the wall handrail must be visible in the 3B and in the plan,
and the wall beside the stair should come from the scan. Implementation after the architect review.

## 1. Today

- The wall handrail is a path of kind `wall` in `stairRailings` (0.90 m, brackets every ~1 m, generated from `railings.wallHandrail`
  LEFT / RIGHT / BOTH, or from the auto-wall when `wallHandrail` is unset). The stair meshes split it into `wallHandrails`
  (`homeDollhouse.ts` `separateWallHandrails`).
- The classic 3B (`HomeDollhouse.tsx:535`, also the preview inside the stair editor) does not draw `wallHandrails`: every wall there is
  cut low, so a rail would float where the wall was. The overview draws them outside only (`HomeOverview.tsx`).
- The plan (`HomePlanSvg.tsx`, from `railings.planLines`) holds inner / outer / well lines only; wall paths are never in it.

## 2. What changes

### 2.1 Plan
- `planLines` gets a third list `wall` (the wall paths' polylines, lower and upper part like the other lists).
- `HomePlanSvg` and the stair editor plan draw it as a thinner, darker line along the wall, dashed when it belongs to the upper part
  (same convention as the other lines). Legend text in the editor: "Duvar küpeşte".

### 2.2 3B: a wall strip behind the rail
- A rail needs a wall. Along each wall path (extent of the path ± 0.20 m) the room's wall is drawn at **full height** (to the room's
  ceiling height, or to the rail top + 0.10 m when that is lower) instead of the low cut. Elsewhere the low-wall cut stays.
- Implementation: `cuts` per room (HomeDollhouse `cuts` / clip planes) already clip walls at floor + low-wall height. The wall strip is
  an extra mesh built by the engine (`homeDollhouseStairs` returns `wallStrips`: for each wall path the wall segment's polygon prism, 
  from the scan's wall outline of the lower room = the room polygon edges the path touches, `stairWallContact`). It is drawn unclipped
  next to the room's own low wall (no z-fight: same material, offset like the shared bodies).
- The wall handrail mesh (`wallHandrails`) is drawn in the stair colour with the stair material in the classic 3B and in the editor
  preview; in the overview it stays as today.
- The scan decides the wall: strips come from the room polygon the stair stands in (`stairWallContact` already finds the contact
  walls); no wall is invented. When the stair has no wall contact, the wall handrail is not drawn and the editor says so
  ("Duvar yok: küpeşte çizilmedi"), as today's `Duvar algılandı` text.

### 2.3 What stays
- The overview rules (rails outside only, walls cut) stay. Room editor and API unchanged.

## 3. Acceptance
- Engine: `planLines.wall` exists for wallHandrail LEFT / RIGHT / BOTH and is empty for NONE; a wall strip per wall path with the wall's
  start / end and height; no strip without contact.
- Web: the 3B shows the rail and the strip for the Evim stair (stored wallHandrail RIGHT); the plan shows the dashed line; switching Yok
  removes both; the outer posts stay in every case (regression test of `process.env` fix).
- No change to the stair solid check obstacles (the strip is a drawing aid, the room's own wall solid already exists).

## 4. Open points
- Wall strip across two rooms (nested scans, Evim Stairs/Corridor): the strip follows the room the stair stands in; P3-6n shows the overlap.
