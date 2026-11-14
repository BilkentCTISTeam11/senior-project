# LV-8c — Closed faces at walls: steps, platforms and slopes must not look open (spec)

Status: rev 2, 2026-11-14 (architect review applied, §7). First part of the LV-8 plan (owner order: 8c → 8a → 8b → 8h). Rendering/geometry only: no
schema, API or capture change. Specs only until the owner approves coding.

## 1. Problem (owner, first manual test)

Seen through a faded (transparent) wall, the diagonal ceiling step and the raised floor look **open** from that side.
They must look closed.

## 2. Cause (verified by reading the code on origin/main at 2026-11-14; browser confirmation is the first implementation step)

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

Emit explicit **wall-side cap** faces in **separate arrays**; never change what the existing arrays contain.

1. **Raised areas.** For every wall-covered interval of an area's outline (intervals merged first: the covered list
   clamps but does not merge overlaps), a vertical quad from y = 0 to the area's elevation on the polygon line (the
   authored polygon is the wall's inner face). Built beside `raisedRiserSegments` from the **complement of the same
   covered list**, into a new `raisedWallCaps` array of the geometry type (`extrude.ts` ~188-196). Raised areas have
   no holes (`raisedOutline` is one polygon); no shared-edge logic exists today, so none is added here (LV-4 extends
   it later).
2. **Dropped ceiling areas.** For each wall-covered edge, into `droppedCeilingWallCaps`:
   - vertical step: a rectangle from the main ceiling height `h` down to the dropped height;
   - CHAMFER: `chamferGeometry` rejects any edge partly on a wall, so each edge is wholly covered or wholly free. For a
     covered edge the cap is the single planar trapezoid outline[i]@h, outline[i+1]@h, flat[i+1]@droppedY,
     flat[i]@droppedY: `flat[i]` and `flat[i+1]` both lie on the wall edge's own line (its inward offset is 0), so
     the band-end triangles are already inside it;
   - FULL split ends at a wall: the trapezoid/triangle between the wall line, `h` and the plane's wall-side edge.
3. **Ceiling frame: no cap.** The frame already has a full-perimeter lip riser from `h` to the frame height, 2 cm
   inside the wall (`extrude.ts` ~837-845), and the slope ring starts at the frame height at the wall
   (`ceilingSurface.ts` ~232-246). The browser check must confirm the frame looks closed; if it does not, that is a
   separate finding.
4. **Coplanarity with the wall.** The caps lie on the wall's inner face; with the wall visible they would z-fight and
   steal picking. Caps use a material `polygonOffset` (factor 1, units 1) so the opaque wall's inner face always
   wins; geometry stays on the line, so no corner notch appears. This needs a new `SurfaceMaterial` prop
   (`RoomShell.tsx` ~87-132). The alternative, gating each cap on its own wall's fade, would need
   `wallCoveredIntervals` to return the wall index and is not chosen.
5. **Visibility and material.** Caps are `doubleSided` and visible from outside through a faded wall. Floor caps use
   the **floor material** (as the raised risers do; there is no per-wall colour in the engine) and join the
   `raisedRiserMeshes` visibility (`floorVisibility`); ceiling caps use the ceiling material and join `ceilingAlpha`
   (as the dropped and frame meshes do). They never follow wall alpha.
6. **Picking and shadows.** `raycast={() => null}` (a pickable cap coplanar with a wall would steal wall clicks;
   dropped risers stay pickable through `ceilingPick` as today). No new shadow casters: the wall faces already cast
   and are coplanar with the caps.
7. **Openings.** A cap lies on the wall line and so also covers door and window holes. Decision: a platform cap blocks
   a floor-level door (correct, the door opens onto the platform's side), and a dropped-ceiling cap covers only the
   band between `h` and the dropped height, which can overlap the top of a window; accepted, since the dropped
   ceiling really is there.
8. **Stairwell cuts.** `stairwell.ts` (~456-460) and `roomStairwell.ts` (~52-93) cut `raisedRisers` and check the
   count. Caps are clipped by the stairwell hole the same way, or the case (raised area with a stairwell hole on the
   same wall) is excluded explicitly with a test; the implementer picks and says which.
9. **Unchanged.** `stepEdges`, floor profile, skirting and every consumer of `raisedRiserSegments` /
   `freeEdgeIntervals` keep the omitted-interval semantics. The home dollhouse (`homeDollhouse.ts` copies the parts
   field by field; `homeShell.ts`, `HomeDollhouse.tsx`, being rewritten on `fix/p3-owner-walls-e31`) is not edited:
   the new arrays are silently absent there, so the faded-wall dollhouse stays open until that branch adopts them.

## 4. Order of work

1. Reproduce in a browser (owner case: salon-like room with a raised side and a diagonal ceiling step, wall faded):
   confirm the wall-side gap and check whether the platform's top face is see-through from below.
2. Engine: new functions and arrays, unit tests. 3. Web: render, fade, shadows, picking. 4. Browser check, both
   web and the phone WebView.

## 5. Tests

- **Engine unit**: raised area against one wall, two walls (corner) (the shared-edge case belongs to LV-4); a CHAMFER
  against a wall; a FULL split ending on two walls; a ceiling frame; each asserts the cap exists, lies on the wall
  line within 1 mm, spans the right heights, faces into the room, and covers exactly the intervals the riser omits
  (property: risers ∪ caps = full outline length, tolerance about 1e-5 because intervals under 1 µm are dropped).
- **Regression**: existing counts/sums on `raisedRisers`, `droppedCeilingRisers` (raisedSide*, ceilingChamfer,
  ceilingSplit, ceilingAreas, homeDollhouse tests) unchanged, because the caps are separate arrays.
- **Web**: a snapshot or structural test that caps mount with `raycast` disabled and the fade refs; a browser pass:
  orbit low outside a faded wall, nothing visible through a step, slope or platform edge; fade in/out, picking,
  shadows.
- **Callers**: the only `extrudeRoom` callers are `RoomShell`, `homeDollhouse.ts` and `extrude.ts` itself; nothing
  else (export, share, plan) reads the geometry, which a test over the callers pins.

## 6. Out of scope

New zone kinds, multi-area editors (8a), the dollhouse rewrite, wall transparency behaviour itself.

## 6b. Follow-ups from the M9 architect review (2026-11-14)

Finite guard for `raisedWallCaps` in `applyStairwellCut`; one merged cap mesh per visibility group instead of one
per interval (needed at 32 + 64 areas on a phone); the platform side reads as floor material through a faded wall
(retest line); the dollhouse follow-up is RoomPlan's (tracked in their branch for the e31 rewrite).

## 7. Review record (rev 1 → rev 2, software architect)

Blocking: 1 coplanarity with the wall (polygonOffset); 2 the frame already has a full lip, no cap; 3 CHAMFER cap
geometry. Should-fix: visibility wording, floor material, fade rules (floor caps follow `floorVisibility`, ceiling
caps `ceilingAlpha`), picking claim, redundant shadows, stairwell cuts, dollhouse copies field by field, openings,
shared-edge claim removed, interval merging and tolerance. Nits: stale commit reference, callers, raised areas have
no holes.
