# P3-E22b — Coherent selected-level slices, low walls and continuous navigation

Status: architecture contract ready for implementation review, 2026-11-11. Baseline: `9837b217`.
Architectural advice incorporated from the independent E22 advisor. Covers feedback 2 (display height), 3 (tall hall display),
4, 7, 8 and 9. Evidence transfer is E22c; physical model conflict guards are E22d. Neither is replaced by this visual cut.

## Context and decision

`overviewStage.stageTarget` leaves lower levels visible and dimmed. Only `renderLevel` gets individual rooms and low-wall cuts;
lower levels remain baked and include shell parts. A shared body is owned by its lower room's `levelId`, although its physical
Y interval can cross the selected floor. `HomeOverview.apply` ties the main stair visibility to its lower level. Classic
`HomeDollhouse` still hides full walls by camera angle. Stair geometry merges wall handrails into a single main mesh, preventing
host-aware visibility. These facts explain risks; they do not prove the root cause of every owner screenshot.

Choose an isolated selected-level display, with explicit context for vertical elements and incoming stairs. Earlier P3-3e
requirements to keep lower ghost levels are superseded for the overview level/room stages. Alternative: retain ghosts and make
them clickable; this creates ambiguous room selection and prevents a simple visible-floor contract. Selected isolation costs
cross-storey massing context; Outside remains the whole-house view and level navigation remains in the bar/chips.

## Ownership and boundaries

One renderer implementer owns E22a plus this spec:

- `apps/web/src/rooms/{HomeOverview,HomeDollhouse}.tsx` and their tests.
- `apps/web/src/rooms/{overviewStage,dollhouseView,wallCap}.ts` and their tests; `cutWalls.ts` (shared cap/body visuals and the context caps) plus tests.
- `packages/scene-engine/src/homeDollhouse.ts` and `homeDollhouse.test.ts` ONLY for additive transient stair-part output below.
- `packages/scene-engine/src/stairWalls.ts` / `stairRailings.ts` only if host provenance cannot be derived from existing contact
  output; coordinate before editing these shared geometry helpers. Prefer a focused new helper for deriving wall-rail parts.
- Focused web strings/tests, `EmbedHomeView` tests only if needed to prove the unchanged common overview entry.

E22c owns `sharedWalls*`; E22d owns new canonical solids/conflict modules, validation/API. Do not add viewport logic to canonical
geometry, opening persistence, placement height, or the collision validator. New slice/rail metadata is never serialized.
Land pure slice helper and transient rail part shape before renderer wiring where practical. No migration or API change.

## B1 — Slice contract and low walls

1. Outside retains every level's full uncut massing, ground and closing shell. In settled level/room stages, render the selected
   level's room floor/slabs only. Other storeys' floors, roof/terrace caps, exterior skirts/gap fillers, labels and furniture are
   absent and non-pickable. Keep level/room/back/stair destination controls, so navigation does not require clicking ghosts.
2. A selected floor keeps its actual `level.elevation + space.elevation`; never flatten steps or adjust saved heights. Use
   `lowWallHeight` (quarter height, clamped 0.5–0.8 m) above that room's actual floor. Apply to every room wall face, corners,
   reveals, internal wall/column/other vertical structure body, and shared-wall body belonging to that selected slice. Preserve
   floor/slab and low raised surfaces, but clip tall raised risers consistently where they obscure the view. Stairs and free
   guards retain useful height under their separate policy. Keep closed cap cross-sections on visibly cut vertical bodies;
   do not leave tall body ends or roofs behind a short room face.
3. Select by physical extent as well as data ownership. A tall hall wall/shared body/column owned by a lower space can intersect
   the chosen storey. Include only that vertical element's section in the selected band, never its lower floor or the full lower
   room. The section starts at the chosen level's floor datum (allow slab thickness below), and ends at its low cut. For the
   connected stair hall, use its actual upper landing space floor as the context datum; otherwise use selected level elevation.
   A selected room retains its own local floor datum. Clip to the element's actual Y extent as well; a short lower wall that
   stops below the selected floor does not reappear upstairs. No invented floor plane is added in a tall void.
4. A shared body crossing the band must appear exactly once despite its lower-level `levelId`. Classify drawable slices by
   `yMin/yMax` and their actual wall footprint, not by `body.levelId` alone. Its aperture positions remain home-frame Y values.
   Where an adjacent selected room and context hall share a body, use a single common slice cut; never use the original lower
   hall's floor to compute the upper-storey cut. Document the tie-breaker in the pure helper and cover stepped-floor cases.
5. Context geometry is non-pickable and has no room label/card. Only selected-level room floors select rooms. Room stage keeps
   coherent selected-level context with existing dimming of neighbors, with no lower storey shown as an unreachable room.
   Owner addition E22-12: remove the centered room-name/area overlay entirely in room stage, including the selected room's box.
   Breadcrumb and room card retain identity/area. Level-stage room labels remain; the room viewport is reserved for the design.
6. Incoming stair: a stair connecting into the selected floor is visible as explicitly non-pickable stair context through its
   actual modeled floor opening; it does not disappear because its lower level group is hidden. Keep the incoming flight's
   useful geometry below the opening, while other lower-storey rooms/floors remain absent; depth test against the real selected
   floor provides occlusion. Do not invent/remove a stair to make the view look clean. Outgoing stair/upper guard remains tied
   to the physical slice it belongs to. Keep incoming/outgoing destination chips coherent with visible stairs.
7. Classic 3D uses the same low-wall policy for all visible levels, including the stair-editor preview. All-level classic mode
   may keep stacked storeys because it is explicitly all-level, but each visible room's vertical bodies are cut consistently.
   Single-level classic uses the same selected-slice contract, including spanning halls and incoming stairs. Remove camera-angle
   wall disappearance from these low-wall modes so low perimeter walls remain readable from 360 degrees. Main room editor 3D
   (`editor/three/*`) is outside this task.

## B2 — Rails follow the actual wall that supports them

Add transient additive `DollhouseStair` output for wall-mounted handrail parts. Preserve existing `mesh`/`meshUpper` behavior
for callers that do not opt into separated wall rails. Suggested option: `homeDollhouseStairs(..., { separateWallHandrails: true })`
or equivalent additive option propagated by `homeDollhouse`; default output stays compatible. With separation requested:

- main mesh includes stair, well, free-standing side rails/newels; upper mesh retains upper guard; wall handrails are omitted
  from these merged parts and exposed separately with geometry and host reference/ranges. The sum of the parts represents the
  same geometry before display cuts. No missing or duplicate rails in legacy default mode.
- host identity means space/wall or internal structure id plus supported horizontal and vertical ranges, using real contact
  information. This metadata is optional derived data, never a new stair schema/version. Forced wall-side settings alone do
  not establish that a physical wall exists at that height.
- A wall rail is shown only where its supporting wall face is shown and remains at the rail's actual Y. If the low cut removes
  the wall at the handrail's height, hide that rail segment too; never lower a rail to the wall top or leave it suspended. If
  host attribution is unresolved, omit the wall-mounted rail in cut views and keep the full/default representation in Outside.
  Partial supported spans require segment clipping or whole-segment omission; do not extend across a doorway.
- Free-standing side rails, landing guards, well guards and newels are independent geometry and are not hidden merely because
  a neighboring wall is cut. Rendering policy never suppresses the conflict diagnostics about an actual wall/column intersection.

E22d may read canonical rail geometry via `homeStairs`; it must not depend on this optional separated display output. Coordinate
any `homeDollhouse.ts` change with the conflict implementer; neither agent changes the other's helper or tests.

## B3 — One continuous visual state through transitions

Keep the existing single demand-loop animation driver and reduced-motion behavior. Change its state contract so departing and
arriving slices coexist through a transition and reuse stable underlying geometry/material identities. Interpolate camera,
walls' cut planes/cap heights, context clipping, alpha and shell visibility from the actual currently displayed values. New
navigation, including Back and rapid level changes, starts from that intermediate state.

Do not switch `renderLevel` to only the new level on the first React render and unmount the departing cut rooms immediately.
Do not swap cut per-room geometry for a full baked mesh at a non-equivalent visual state. Fade/clip before releasing obsolete
groups, release only on animation completion/cancellation cleanup, and preserve cap/aperture alignment at each sampled frame.
Outside ↔ level and level ↔ level have no full-height wall, cap or whole-storey one-frame pop. Pointer preview and room picking
are suppressed during motion, then enabled on the settled target; interrupted animation never retains stale pick targets.
Reduced motion switches directly to a coherent complete target without leaving old geometry visible for one frame.

## Verification

- Pure geometry fixtures: three floors; lower tall hall and column spanning upper floor; ordinary short lower room; upper room
  with nonzero elevation; cross-storey shared body with exact opening; incoming/outgoing stairs; missing upper-floor geometry.
  Assert actual intersected Y ranges, world clip-plane signs, caps at cut, absence of lower slabs/pick targets, and no mutation of
  canonical input. Test translated/rotated fixtures. Keep real mesh geometry; source-string expectations are not acceptance.
- Rail tests: default merged versus separated total geometry; actual attached rail above cut omitted; supported low segment;
  doorway unsupported range; free-standing guard stays; unresolved host safely omitted only in cut view. Assert mesh vertices
  and host visibility, not merely an option flag.
- Animation tests with controlled frames at 0%, 25%, 50%, 75%, 100%: cap/cut and group continuity, outgoing/incoming coexistence,
  material disposal after use, interruption at midpoint to another level/back, reduced motion, same-home geometry refetch.
- Label tests: level stage retains room labels; room stage renders no centered name/area overlay, while breadcrumb/card still
  identify the selected room. Both page and embed use the common behavior.
- Run focused `HomeOverview`, `HomeDollhouse`, `overviewStage`, `dollhouseView`, `wallCap` and new slice/rail tests, relevant
  scene-engine dollhouse/stair tests, web/engine typechecks and changed-file lint.
- Browser evidence via isolated synthetic harness when owner app/API is unavailable: screenshots of each settled stage and
  sampled transitions, classic single/all modes, orbit from both sides, incoming stair visible through opening, no floating wall
  rails, narrow viewport. Actual device/owner-home check stays pending until performed. Record harness URL, fixture, commands and
  evidence; do not claim a device run from jsdom or screenshots of a synthetic fixture.

Review: independent geometry/code, web/editor and accessibility. This spec deliberately changes the old ghost-level product
behavior; it does not modify saved elevations or certify physical scan correctness.

## Implementation status — renderer worker, 2026-11-11 (uncommitted)

Done (overview, `HomeOverview.tsx` / `overviewStage.ts` / `cutWalls.ts`):

- **B1 isolation by clipping.** Every level now carries a `clipBand` in every stage: the whole home's height range outside, for the chosen
  level and for levels that slide away; and for the levels BELOW the chosen one in the level/room stage only the physical cross-section
  `contextBand` = [lowest chosen room floor, highest chosen low-wall cut]. A lower storey's floors, short walls, roof, cap and shell
  therefore disappear (they lie below the band); a 4.97 m stair-hall wall (or a shared body owned by the lower hall) stays exactly where
  it crosses the chosen floor, cut at the same low height, drawn once through the lower level's baked walls. Closing shell fraction is 0
  in level/room stages; outdoor (balcony/terrace) slabs show only for the chosen level. Pickability: floors of context levels are
  clipped, and `roomPick` additionally accepts only rooms of the chosen level; level picking is off in those stages.
- **Stairs.** A stair is shown only while it touches the chosen level (incoming through its opening, outgoing); others fade out with
  per-stair materials. Wall-mounted handrails are requested separately (`separateWallHandrails`) and hidden wherever walls are cut
  (host attribution is unresolved, so the spec's "omit in cut views" rule applies); they fade in/out with the cut, so they never hang
  where a wall was. Free-standing rails, guards and newels stay in the main mesh.
- **B3.** Departing and arriving levels coexist through a move (`retainedLevels`), the clip band, wall cut, closing shell, outdoor
  slabs, stair alpha and rail alpha all interpolate from the values actually displayed (an interrupted move starts from them), caps are
  hidden while their cut lies outside the level's band, release happens only on settle. Picks stay suppressed while moving.
- **Classic 3D (finding 4).** `HomeDollhouse` cuts every visible room (all-level and single-level) with a per-room clip plane at the same
  low height, lays the same caps and cuts shared bodies at `bodyCutY`; camera-angle wall hiding is removed.
- **Orbit hover.** Exterior hover is suppressed for the whole gesture and for 150 ms after the last camera change (damping tail).

Not done / limits (honest):

- Classic single-level mode (`levelMode="only"`) still draws only that level: no cross-section of a tall lower hall and no incoming stair
  (B1.7 "single-level uses the same selected-slice contract"). The stair-editor preview gets low walls but not that slice.
- Review fix (cross-section caps): every room or shared body of a lower storey that the band top passes through (a tall hall wall that
  reaches into the chosen storey) gets a solid cap at the band top (`buildContextCaps` / `contextCapY` in `cutWalls.ts`, the same wall
  cap machinery, same material and darkening, the level's own dim and fade through `look`). The cap shape is built once for the FINAL band
  top of the chosen level (the last chosen level is kept while leaving for the outside); during a move it is moved with the animated band
  top and shown only while that top lies inside the wall. Limit: a room whose wall the final band top does not pass through gets no cap
  mid-move even if the interpolated top does for a moment. The band's lower end is the chosen floor slab and needs no cap. The cut of a
  lower storey uses the highest chosen-room cut, not each shared body's `bodyCutY`.
- Clipping is skipped (no clip planes at all) for a level whose band is the whole home's range (`bandFull`: outside, the chosen level,
  sliding levels); the flag survives a move only when both ends have it. Plane arrays on a material are only rewritten when the plane
  set changes (`setClipping`), not every frame.
- Hover resumes after an orbit without a mouse move: one synthetic pointer move at the last real pointer position, 160 ms after the last
  camera change (cleared on unmount, skipped while orbiting or moving). Not verified in a real browser.
- Datum is the lowest floor of the chosen level; a stair hall's own upper-landing floor is not used separately.
- No rail host attribution: wall handrails vanish in every cut view (the overview's level and room stages AND the classic 3D, which now builds the stairs with `separateWallHandrails` and does not draw the wall-rail mesh). This is deliberate: a rail on a cut wall would float even where their wall would still be visible. Segment-level
  clipping needs engine host/contact data (B2 proper) and is not implemented.
- No browser/WebGL evidence yet (see validation file). `levelSlice.ts` (an earlier pure helper) was deleted: the renderer does not use it.
