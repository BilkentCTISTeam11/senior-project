# LV-8c — Closed faces at walls: steps, platforms and slopes must not look open (spec)

Status: rev 1, 2026-11-14. First part of the LV-8 plan (owner order: 8c → 8a → 8b → 8h). Rendering/geometry only: no
schema, API or capture change. Specs only until the owner approves coding.

## 1. Problem (owner, first manual test)

Seen through a faded (transparent) wall, the diagonal ceiling step and the raised floor look **open** from that side.
They must look closed.

## 2. Cause (verified by reading the code on main eaf4a1f5; browser confirmation is the first implementation step)

The faces that would close a platform, a dropped ceiling or a slope **against a wall** are never built. The riser code
deliberately omits every edge portion that coincides with a room wall, on the assumption the wall hides it. When the
wall fades to alpha ~0 (`applyAlpha` hides the whole group below 0.02), the wall-side end is open.

- Raised floor: top face `planeMesh(...,true)` (`extrude.ts` ~755), one-sided, up-facing; riser `riserMesh` (~1444) only
  for `raisedRiserSegments` (`floorProfile.ts` 54-82), which subtracts `wallCoveredIntervals` (`wallCoincidence.ts`
  26-44). No face between the platform and the wall; no underside.
- Dropped ceiling: top via `ceilingFaces`/`faceMesh` (~764); risers skip `freeEdgeIntervals` wall-covered intervals
  (~793, 800). A valid CHAMFER `continue`s past every riser (~782), a valid FULL split skips the riser on the cut (~790):
  the diagonal step is the inclined face alone and its ends at the walls have **no cap**. Frame risers exist only along
  the inner edge and lip (~828, 841).
- Materials are not the problem: `SurfaceMaterial` is FrontSide unless `doubleSided`, and the riser/dropped meshes are
  already `doubleSided` (`RoomShell.tsx` 1253, 1273, 1289, 1309, 1327). The gap is **missing geometry**, so switching to
  DoubleSide would not help.

## 3. Fix

Emit explicit **wall-side cap** faces; never change what the existing arrays contain.

1. **Raised areas.** For every wall-covered interval of an area's outline, a vertical quad from the floor (y = 0) up
   to the area's elevation, lying exactly on the wall line (inner face of the wall), facing into the room. Built by a
   new function next to `raisedRiserSegments` (it reuses the same segmentation with the complement set, so no
   interval is missed or doubled); the result goes into a **new** `raisedWallCaps` array of the geometry type
   (`extrude.ts` ~188-196). Shared edges between two raised areas (LV-4) get the cap of the **difference** only.
2. **Underside.** A platform is solid: besides the wall-side quads, nothing is drawn under it (the viewer looks at the
   riser and caps from outside; the top face is one-sided and must not be visible from below through the platform,
   which the caps and the riser already close). If the browser check shows a see-through top from below, add a
   down-facing top face as a separate array (`raisedUndersides`), double-sided off.
3. **Dropped ceiling areas and the frame.** For each wall-covered interval, a vertical quad from the main ceiling
   height `h` down to the dropped height (a rectangle for a vertical step, a trapezoid for the end of a sloped
   face, a triangle where the slope meets the wall at a point), into new `droppedCeilingWallCaps`. A valid CHAMFER and
   a FULL split get their end caps from the face's own wall-side edges (the cap's lower edge follows the slope
   polygon edge, its upper edge is at `h`). Frame: the same along the outer (wall) edge of the band and the slope.
4. **Material and fade.** Caps use the wall colour of the wall they sit on (floor caps) or the ceiling material (ceiling
   caps), `doubleSided`, and join the same fade refs as the riser/top meshes so they fade with the room, not with
   the wall (they must stay visible when the wall is transparent and fade with the cut-away/ceiling logic that
   already governs risers).
5. **Picking and shadows.** Caps are not pickable (`raycast={() => null}`) and join the shadow casters list
   (`RoomShell.tsx` ~1796) like the risers.
6. **Unchanged.** `stepEdges`, floor profile, skirting and every consumer of `raisedRiserSegments` /
   `freeEdgeIntervals` keep the omitted-interval semantics; the home dollhouse/overview (`homeShell.ts`,
   `HomeDollhouse.tsx`, being rewritten on `fix/p3-owner-walls-e31`) is **not edited**: caps appear there only if
   that branch's code reads the new arrays, which is its owner's call; its materials are already DoubleSide.

## 4. Order of work

1. Reproduce in a browser (owner case: salon-like room with a raised side and a diagonal ceiling step, wall faded):
   confirm the wall-side gap and check whether the platform's top face is see-through from below.
2. Engine: new functions and arrays, unit tests. 3. Web: render, fade, shadows, picking. 4. Browser check, both
   web and the phone WebView.

## 5. Tests

- **Engine unit**: raised area against one wall, two walls (corner), on a shared edge with another area; a CHAMFER
  against a wall; a FULL split ending on two walls; a ceiling frame; each asserts the cap exists, lies on the wall
  line within 1 mm, spans the right heights, faces into the room, and covers exactly the intervals the riser omits
  (property: risers ∪ caps = full outline length).
- **Regression**: existing counts/sums on `raisedRisers`, `droppedCeilingRisers` (raisedSide*, ceilingChamfer,
  ceilingSplit, ceilingAreas, homeDollhouse tests) unchanged, because the caps are separate arrays.
- **Web**: a snapshot or structural test that caps mount with `raycast` disabled and the fade refs; a browser pass:
  orbit low outside a faded wall, nothing visible through a step, slope or platform edge; fade in/out, picking,
  shadows.
- **Export/share/plan**: caps are a view detail; GLB/plan exports and share views are checked to not change
  (tests pin them).

## 6. Out of scope

New zone kinds, multi-area editors (8a), the dollhouse rewrite, wall transparency behaviour itself.
