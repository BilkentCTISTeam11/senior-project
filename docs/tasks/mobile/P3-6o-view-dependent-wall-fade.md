# P3-6o — walls fade when they stand between the camera and what you look at (classic home 3B and the stair editor preview)

Status: spec, rev 1 (2026-11-13), for architect review. Owner input (E29/E23 screenshot of the classic home 3B, Ground floor): (1) the walls
around the stair area come from the scan, at full height there; (2) a wall becomes TRANSPARENT when the camera is behind it (view-dependent
cut-away): from every angle the interior and the walls stay readable, and a wall handrail on a middle wall is never hidden by a wall in front
of it. Reasoning: a fixed low-wall cut hides the handrail on the middle wall, a fixed tall wall blocks the view from some angles.
Supersedes the "lifted wall stays opaque" part of P3-6m §2.2 for the classic 3B: the lifted wall still stands at full height, but it fades by
this rule like any wall.

## 1. Today
- `HomeDollhouse.tsx` (classic 3B and the stair editor preview): each room's walls are cut by one clip plane at floor + low-wall height (E22b,
  `cutWalls.ts`), caps on the cut; P3-6m `wallLifts` leave the stair-side wall unclipped over the contact range ±0.20 m. Shared bodies are cut at
  `bodyCutY`. `WallGroup` already gives every wall (`${spaceId}:${index}`) and body (`body:${id}`) a registered group (imperative `visible`).
- The room editor already fades walls per frame: `RoomShell` writes `shellFade.walls[]` every frame (`shellFade.ts`, priority −0.5 after the orbit
  controls) and INS-4 fades occluders to `INSPECT_OCCLUDER_ALPHA = 0.15` (`inspectOcclusion.ts`).

## 2. Requirement
1. **Focus.** The thing the user looks at: in the stair editor preview the stair's footprint centre (at mid-rise); in the home page 3B the selected
   room's centre (room stage) or, with nothing selected, the centre of the shown level's bounding box at 1.0 m above its floor.
2. **Rule.** A wall (or shared body) is an *occluder* when the 3D segment from the camera position to the focus point crosses the wall's
   rectangle (its plan segment × [floor, top]). Occluders fade to alpha 0.15 (same constant as INS-4), everything else is opaque. Frame by frame,
   with a short ramp (~120 ms) so a wall does not flicker while orbiting. Hard hide is NOT used (the wall stays readable as a ghost).
3. **Which walls stand tall.** The walls of the rooms the stair touches (the stair hall and its upper room's walls where the stair stands) are
   drawn at full height (no E22b low cut): the scan's own wall outline, as the owner asked. All other rooms keep the E22b low cut. The fade rule
   applies to the tall walls and to the low walls alike (a low wall in front is faded too, only if the segment crosses it).
4. **Wall handrail.** Never hidden by a wall in front: the occluder test above fades that wall; the wall the rail is mounted on is never its own
   occluder (the segment may touch it only at the rail side; skip walls whose rail is mounted on them when the camera is on the inner side).
5. **Both parts of the stair.** Shared bodies between two rooms use the same segment test (no facing rule), so interior partitions in front of the
   focus fade too.

## 3. Feasibility and cost
- Test: segment vs wall rectangle in 3D = one plane crossing + a point-in-rectangle check per wall per frame. A home of 17 rooms has ~100 wall
  groups: < 0.1 ms. Run it in a `useFrame` loop (priority −0.5 like `shellFade`), only when the camera moved (compare camera position and target
  with the last frame), otherwise nothing.
- Fade: per-wall material opacity. The wall meshes of a room currently share a material per room; a faded wall needs its own material instance
  (clone once per wall group, reuse), `transparent` only while alpha < 1, `depthWrite=false` while faded so the interior shows. Sorting of
  transparent meshes is the risk on the phone WebView (three.js sorts by object distance; wall faces of one wall are one mesh): acceptable for a
  few faded walls; measure on the phone (target ≥ 30 fps on the owner's iPhone with Evim).
- Caps (`buildWallCaps`) fade together with their wall (same alpha); the lifted-wall cap omission from P3-6m stays.
- The editor's `shellFade` is a module singleton for the room editor; do NOT reuse it (different scene), reuse only the constant and the idea.

## 4. Out of scope / decided defaults
- The overview (HomeOverview) keeps its stage-driven cut (low walls, caps); only the classic 3B and the editor preview change (owner scope).
- No per-wall user toggle in this iteration.

## 5. Acceptance
- Engine (pure, testable): `wallOccluders(camera, focus, walls) → alpha[]` (segment vs rectangle), unit tests incl. camera inside, outside, on the
  wall plane, focus behind a wall, shared body.
- Web: orbiting the Evim stair preview from three sides: the wall between camera and stair ghosts, the rail on the middle wall stays visible; from
  above the full-height hall walls do not hide the stair; walls of unrelated rooms stay low; no flicker at the threshold (ramp test); frame time
  unchanged within 10 % with 60 walls (jsdom test on the pure function + manual phone check).
