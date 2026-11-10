# Task 64: columns and interior walls stop a dragged item

Owner, 2026-11-10: "iç duvarın içerisinden ürün geçemesin, bir duvar gibi davranması gerekiyor çünkü bu bir duvar."
Branch: `feature/editor-structure-drag-stop`, from `main` after PRs #101 and #102 merge. Web and scene-engine only: no
schema change, no migration, no API change.

## 1. Today (read from main f7a5a02e, not run)

- A room wall stops a dragged floor item: `settleOnFloor` (`apps/web/src/editor/editor.store.ts:1303`) snaps to nearby
  faces (`snapFootprintToWalls`, structure faces included) and then calls `clampFootprintToPolygon`
  (`packages/scene-engine/src/geometry.ts:400`), which returns the nearest centre whose footprint is inside the floor
  polygon.
- A column or interior wall (`room.structures`) does not stop anything. The item is drawn inside it, and validation then
  raises `STRUCTURE_COLLISION` (BLOCK, `packages/scene-engine/src/validation.ts:804`), so the design cannot be saved
  until the user moves the item out by hand.
- The same holds for a ceiling item (`moveItem`, the CEILING branch at `editor.store.ts:4138`, clamps to the polygon
  only) and for a modular group (`clampComposition`, `packages/scene-engine/src/compositions.ts:1300`).
- Wall items live on room walls only (`wallIndex`); an interior wall face is not a mount target today.

## 2. Target behaviour

B1. While dragging, and on drop, a floor item, a ceiling item or a modular group never rests with its footprint
    overlapping a column or interior wall. It stops flush at the face (the same 0.5 mm `SNAP_INSET` clearance as at a
    room wall) and slides along the face while the pointer keeps moving.
B2. The item stays on the side it came from while the pointer is over or just past the structure. It moves to the other
    side only when the pointer's own target position is fully free (footprint inside the room and clear of every
    structure). So a room split by a full-width interior wall still lets the user move furniture to the other part, and
    an item is never drawn inside a wall on the way. (Decision D1 below.)
B3. Rugs are exempt, exactly as `STRUCTURE_COLLISION` exempts them (`productKind(...) === 'rug'`).
B4. A new item dropped from the catalogue onto a structure lands at the nearest free position by the same rule (no
    "from" side: plain nearest).
B5. An item that already overlaps a structure (older design, or a structure moved onto it) is not moved on load. Its
    BLOCK stays as today. When the user next drags it, it leaves by the nearest free position.
B6. `STRUCTURE_COLLISION` stays in validation as the last line of defence (rotation, resize, a structure edited onto an
    item, AI apply). This task does not change validation or its messages.
B7. A wall item sliding along a room wall stops at an interior wall or column that touches that wall (part B, own
    commit): its along-wall range excludes the span the structure covers, plus `SNAP_INSET`.

Out of scope: hanging wall items on an interior wall's faces (needs a schema change; owner decision D2), rotation or
resize being refused at a structure, surface guests (they follow their host), 2D plan drag (there is none).

## 3. Design

### 3.1 Engine: one clamp for the room and its structures

New file `packages/scene-engine/src/structureClamp.ts`, exported from the index:

```ts
export interface ClearCentreOptions {
  /** Convex obstacle outlines (counter-clockwise), normally `room.structures.map((s) => structureCorners(s))`. */
  obstacles?: readonly (readonly Vec2[])[];
  /** Where the item is now. Given: the result stays on this side unless the target itself is free (B2). */
  from?: { cx: number; cz: number };
}
export function clampFootprintClear(
  footprint: Footprint,
  polygon: readonly Vec2[],
  options?: ClearCentreOptions,
): { cx: number; cz: number };
```

- `valid(c)`: footprint at `c` is inside `polygon` (`footprintInsidePolygon`) and overlaps no obstacle
  (`convexPolygonsOverlap`, the same test validation uses, so the two can never disagree).
- Target valid: return it unchanged.
- Otherwise build candidate centres the way `clampFootprintToPolygon` does. Its contact segments are "polygon edges
  translated by footprint corners, polygon vertices translated along footprint edges". The same construction applied to
  an obstacle outline gives the boundary of the obstacle grown by the footprint, so one segment list holds the room and
  every obstacle. Candidates: the projection of the target on each segment, each segment end, and each pairwise
  segment intersection. Refactor the segment and candidate code out of `clampFootprintToPolygon` into a shared helper;
  `clampFootprintToPolygon` keeps its signature and its results (its existing tests must pass unchanged).
- Each obstacle candidate is pushed `SNAP_INSET` away from the obstacle along the contact normal before `valid`, so the
  result never fails `STRUCTURE_COLLISION` through rounding.
- No `from`: the nearest valid candidate to the target.
- With `from`: among valid candidates, only those where the straight line from `from` to the candidate does not pass
  through the interior of any grown obstacle; the nearest of these to the target. None left (for example `from` is
  itself inside a structure): fall back to the plain nearest. No valid candidate at all: return `from` if given, else
  the `clampFootprintToPolygon` result (the BLOCK then shows, as today).
- Cost: segments are 8 per polygon edge or obstacle edge; a round column is 24 edges. Pairwise intersections are
  quadratic, so limit obstacles to those whose bounding circle is within (footprint diagonal + 0.5 m) of the target or
  of `from`. Budget: under 1 ms for a room with 20 structures (`MAX_STRUCTURES`) on a desktop; a benchmark test logs it.

### 3.2 Web: where it is called

- `settleOnFloor`: after the snap, replace `clampFootprintToPolygon` with `clampFootprintClear`, obstacles from
  `room.structures` unless the product is a rug, `from` = the item's current position when the call comes from
  `moveItem` (a new optional argument; `addItem` passes none).
- `moveItem`, CEILING branch: the same call, `from` = current position.
- `clampComposition`: takes an optional `from` and uses `clampFootprintClear` on the group's bounding rectangle with the
  room's structures. The existing limitation (axis-aligned bounding rectangle) stays and is noted.
- `findDuplicatePlacement` and other callers of `settleOnFloor` get the behaviour for free; check each caller and list
  it in the report.
- Part B (B7): in the wall-item drag (`Draggable` in `PlacedItemMesh.tsx`, where the along-wall position is confined to
  the wall's length), compute the blocked along-wall spans from structures whose outline touches the wall (within
  1 cm of the wall line and within the item's depth from it), and clamp the item's span out of them, staying on the
  side it came from. Engine helper `blockedWallSpans(wall, structures, depth)` with unit tests.

### 3.3 Feedback

No new notice. The item visibly stops, like at a room wall. (Task 59 pills are not raised, because no issue appears.)

## 4. Tests

Unit (scene-engine):
- Target free: unchanged. Target inside an interior wall, `from` on the south side: result flush on the south face,
  `validateScene` gives no `STRUCTURE_COLLISION`. Pointer moved along the wall: result slides (x follows, z fixed).
- Pointer past a 10 cm wall but footprint still overlapping: stays on the `from` side. Pointer far enough that the
  footprint is free on the other side: moves there.
- Corner between a room wall and an interior wall: result touches both, valid.
- Round column: stops at the 24-gon outline, valid. Rotated item (30°) at a rotated wall (15°): valid.
- `from` inside a structure: plain nearest. Room too small for any valid position: returns `from`.
- `clampFootprintToPolygon` golden results unchanged; benchmark with 20 structures.
- `blockedWallSpans`: a wall attached at 1.5 m blocks [1.45, 1.55] for a 10 cm wall; a free-standing wall blocks nothing.

Unit (web store): `moveItem` of a floor item into an interior wall stores a position that validates clean; a rug is not
moved; a ceiling item stops; a modular group stops; `addItem` with a drop point on a column lands beside it.

Playwright (`apps/web/e2e/structure-drag-stop.spec.ts`, desktop and mobile, evidence in `docs/tasks/64-evidence/`):
a room with one interior wall and one column; drag a chair with real pointer events across the wall: mid-drag the item
is never inside the wall (poll the store during the drag), no `STRUCTURE_COLLISION`, save succeeds. Then drop it
well past the wall: it is on the other side. Screenshots of the stop and of the far side.

## 5. Decisions for the owner

D1 (assumed, B2): an item may cross to the other side when the pointer's target there is fully free. The alternative,
   never crossing, would make the far part of a room split by a full-width interior wall unreachable by dragging.
D2 (separate task, not here): hanging wall items (TV, shelf, picture) on an interior wall's faces.

## 6. Risks

- The clamp runs on every pointer move; the obstacle pre-filter and the benchmark guard the cost.
- Snap then clamp order: a snap to a structure face followed by the clamp must not jitter between two faces at an
  inside corner; the corner unit test covers it.
- Modular groups use a bounding rectangle, so an L-shaped group stops early at a column inside its notch.

## 7. Revision 2 (architect review 2026-11-10); this section overrides sections 1 to 4 where they differ

Corrections to section 1:
- `addItem` does not call `settleOnFloor`. It goes through `buildPlacedItem` (`apps/web/src/editor/buildPlacedItem.ts:78`),
  which calls `clampFootprintToPolygon` directly with no snap; `replaceCaptured` uses it too. B4 is implemented there.
- `addBundle` has no clamp at all (`editor.store.ts:3876-3935`). Pre-existing; out of scope, listed in the report.
- The CEILING branch of `moveItem` starts near line 4141.

Algorithm (replaces the candidate-visibility rule and the "push along the contact normal" step of 3.1):
- Clearance: segments are built from obstacles grown by `SNAP_INSET` (`structureCorners(s, -SNAP_INSET)`); `valid` tests
  the true outline. `convexPolygonsOverlap` already tolerates 1e-4, so a flush result is valid.
- Order of rules in `clampFootprintClear`:
  1. Target valid: return it. This is the only way an item crosses a structure (B2, D1), and it is intended that the
     straight line from `from` may cross a thin wall in this case.
  2. Target invalid, `from` given and valid: collide and slide. Sweep the footprint from `from` toward the target and
     stop at the first contact with a grown obstacle or with the room boundary; project the remaining motion on the
     contact edge and sweep again; at most 3 iterations. The result is always valid and always reachable from `from`
     without entering a structure, so there is no jump and no tunnelling.
  3. No `from`, or `from` itself invalid: the plain nearest valid candidate from the shared segment list (projections,
     ends, pairwise intersections), as `clampFootprintToPolygon` does today.
  4. Nothing valid: return `from` if given, else the `clampFootprintToPolygon` result.
- Cull by distance both obstacle segments and room segments.
- Legacy overlap (B5): when the target equals `from` and `from` is invalid, return it unchanged. `moveItem` is also
  called with unchanged x/z for height edits (`editor.store.ts:4360`, `4374`) and at the drop
  (`PlacedItemMesh.tsx:1652`); these must not move a legacy overlapping item.
- Rug test: `productKind(dims, 'FLOOR') === 'rug'` with the same dims validation uses (`itemDims`), not a bare
  `geometricSize`.

Call sites (replaces 3.2):
- Get the clamp: `settleOnFloor` (callers: `moveItem` ~4134 with `from`; duplicate ~2004 with `from` = the original's
  position, so a copy stays on the original's side; wall-to-floor ~1412 without `from`); `moveItem` CEILING branch;
  `buildPlacedItem.ts:78`; `clampComposition` through a new opt-in `obstacles`/`from` parameter, passed only for move,
  nudge, drop and new group.
- Must not get it: `relayoutGroup` for rotate, resize and edit (`editor.store.ts:1718`, `5335`, `5451`);
  `reclampGroups` and its pre-check (`modularEditing.ts:138`); AI layout (`layout/solve.ts`, `layout/candidates.ts`,
  which already treat structures as obstacles); `draggedStructure` (`structures.ts:249`); `clampCapturedMove`
  (`capturedEdits.ts`).

Part B (replaces the Draggable placement and the B7 wording):
- The confinement lives in `moveItem`'s WALL branch, before the curtain-rail override, not in `Draggable` (which has
  two paths calling `wallMountPoint`, `PlacedItemMesh.tsx:1565-1575` and `1612-1623`). `from` is ignored when the wall
  index changed.
- `blockedWallSpans(wall, structures, depth, itemWidth)`: for each structure, clip its outline to the strip from the
  wall line to `depth` into the room (exact convex clipping); the blocked centre range is the clipped along-wall
  extent grown by half the item width. A wall with no allowed interval of at least the item width is skipped by
  `nearestMountWall`.

Added tests: a ceiling item crossing an interior wall; a rug is not moved; a drop with unchanged position on a legacy
overlapping item stays put; duplicate beside a structure stays on the original's side; `buildPlacedItem` with a drop
point on a column; an arrow-key nudge of a modular group into a wall; a multi-frame slide past a wall end with no
step larger than the pointer step plus the footprint depth.
