# P3-6m — the wall handrail is visible (3B and plan), the wall beside the stair comes from the scan

Status: spec, rev 2 (2026-11-13; architect review applied: planLines shape, wall strip from room edges, cut and cap handling). Owner decision (E23c, 2026-11-12): the wall handrail must be visible in the 3B and in the plan,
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
- `StairRailingsGeometry.planLines` is `{ lower: Vec2[][]; upper: Vec2[][] }` (stairRailings.ts:138; `lower` is the filter of inner / outer /
  well paths at :753, wall paths are excluded on purpose). Add `wall: { lower: Vec2[][]; upper: Vec2[][] }` next to it (wall paths'
  polylines); `homeStairs.ts` (:279, :323, :339) copies it into a new `PlanStair.wallRails: Vec2[][]` (not into `railings`, which would
  make wall rails look like side rails).
- Drawn in `apps/web/src/editor/PlanHomeStairs.tsx` (:50, the only consumer, via FloorPlanView and the stair editor plan) as a thinner,
  darker line than the side rails. There is no dashed convention in that component today: wall rails of the upper part use the same
  stroke as the lower ones. Mobile has no plan consumer (it reads `railings.autoWall` only). No API contract change: stair geometry is
  derived client-side from the stored params.
- Editor legend text: "Duvar küpeşte".

### 2.2 3B: the wall behind the rail stays full height
- Rails need a wall. Along each wall path (its extent ± 0.20 m) the room's wall is **not cut low**; elsewhere the E22b cut stays.
- Source of the wall: the room wall edges, not the contact ranges. `stairWallContact` returns `StairWallRange {pts, surface, outward,
  length}` (stairWalls.ts:66) without a wall index, while `stairContactWalls` (:43) produces `StairContactWall {a, b, inward}`. Extend the
  contact result with `wallIndex` (room polygon edge, and `bodyId` when the wall is a shared body) and the u-range along that edge.
- Mechanism (option a): `homeDollhouseStairs` returns `wallLifts: { spaceId, wallIndex, u0, u1 }[]`. In `HomeDollhouse.tsx` the room wall
  mesh already carries `wallIndex` (:66); for each lifted wall the clip plane (`clip: [cut.plane]`, :431) is not applied to that wall
  mesh and the cap (`buildWallCaps`, cutWalls.ts:38) is omitted over `[u0, u1]`. No new wall mesh, so no z-fighting. Shared bodies
  (`bodyCutY`, :443, :579) get the same treatment: a rail on a wall shared with another room lifts the body's cut.
- The room whose wall is used is the stair's lower room (`homeStairs.ts:160` `contactRooms`); with a nested scan the strip follows that
  room (P3-6n shows the overlap).
- The wall handrail mesh (`wallHandrails`) is drawn with the stair material in the classic 3B and the editor preview. The overview keeps
  its rule (rails outside only, walls cut). Room editor and API unchanged.
- No wall contact: no rail is drawn and the editor shows the existing auto-wall info row (`StairEditorPanel.tsx:468`,
  `StairEditor.tsx:350`) with a new key `stair.wallHandrail.noWall` ("Duvar yok: küpeşte çizilmedi").

### 2.3 What stays
- The overview rules (rails outside only, walls cut) stay. Room editor and API unchanged.

## 3. Acceptance
- Engine: `planLines.wall` exists for wallHandrail LEFT / RIGHT / BOTH and is empty for NONE; `wallLifts` lists wall edge, u-range and shared
  body id; none without contact.
- Web: the classic 3B and the editor preview show the rail and the full-height wall beside the stair for the Evim stair (stored
  wallHandrail RIGHT); the plan shows the wall rail; Yok removes all; outer posts stay in every case (regression of the `process.env`
  fix); no z-fighting at the cut boundary (screenshot check); shared-body case covered by a test.
- No change to the stair solid check obstacles.

## 4. Decided defaults (owner may change)
- The lifted wall is drawn in the classic 3B and the editor preview only, not in the overview or the room view.
