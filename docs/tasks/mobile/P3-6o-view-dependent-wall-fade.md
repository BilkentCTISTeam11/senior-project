# P3-6o — walls fade when they stand between the camera and what you look at (classic home 3B and the stair editor preview)

Status: spec, rev 2 (2026-11-13; architect review applied in §6, it overrides §2-§3 where they differ). Owner input (E29/E23 screenshot of the classic home 3B, Ground floor): (1) the walls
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

## 2b. Overlapping and coplanar walls (owner screenshot, classic 3B, Floor 1 and Ground floor, 2026-11-13)
Observed: next to the stairwell hole one thin, very tall slab stands far above the low walls and looks as if the wall and the floor overlap.
Cause (from the P3-6m build and the Evim data, to be confirmed by the first test of this task): P3-6m `wallLifts` leave the stair-side wall
unclipped over the WHOLE wall mesh (the report of the build says so: only the cap is trimmed to the lifted range), and on Evim the lift hits
two rooms (Stairs w4 and Corridor / Hall w2), which are scanned inside each other 7 cm apart (96 % overlap). So two near-coplanar full-height
wall meshes stand side by side: z-fighting where their faces overlap and a tall slab beyond the contact range.
Requirements:
1. A lifted wall is full height ONLY over its u-range (+0.20 m). Implementation: the wall keeps its low-cut clip; a second mesh of the same
   geometry is drawn for the range, clipped from below at the cut height (y ≥ cutY) and laterally by two planes (u0, u1), so the two meshes never
   overlap (no coplanar duplicate in the low zone).
2. Nested rooms (`nestedPairs`, P3-6n): where a wall of the larger room lies within 0.15 m of a wall of the smaller room and both are tall, only
   the smaller room's wall is drawn tall; the larger room's wall stays at the low cut there. No two coplanar tall faces.
3. A wall piece never stands taller than the room's ceiling height at its end, and the cap sits exactly on the cut (existing `buildWallCaps`).
4. Test: the Evim stair with wallHandrail RIGHT, classic 3B Ground floor and Floor 1: the number of tall wall meshes in the stair area equals
   the number of distinct wall lines (nested duplicates removed); no two tall meshes share a plane within 1 cm.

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

## 6. Architect review (rev 2) - overrides earlier sections
- **Materials (B1):** every wall mesh already has its own `meshStandardMaterial` (`RoomMesh`, HomeDollhouse.tsx:162; a wall group holds several meshes);
  no clones. Fade = traverse the registered group and set opacity on each mesh material (the `applyItemFade` pattern: remember the original
  opacity in `userData`, flip `transparent` only at alpha < 1 with `needsUpdate` (a real phone bug is recorded in shellFade.ts:90-93), `depthWrite=false`
  at alpha <= 0.5). Reimplement the ~20 lines locally; HomeDollhouse must not import `editor/three/*` (keeps its chunk lean): 0.15 is a local constant.
- **Caps (B2):** caps are ONE mesh per room outside the wall groups: only walls that are NOT cut (tall, no cap) fade; low walls (<= 0.8 m) are never
  faded. A shared-body cap sits inside its body group and fades with `body.mat` when the body is cut.
- **Tall rooms (B3):** dropping a room's cut needs (a) `buildWallCaps(..., excludeSpaceIds)`: no cap for a tall room, (b) `bodyCutY` treats an uncut room as
  +Infinity so a body between a tall hall and a low neighbour is not cut low, and no body cap for it.
- **Rail wall (B4):** the clause "skip the wall the rail is mounted on" is deleted (redundant). One focus point is not enough: sample the focus box
  (stair footprint centre + 4 corners at mid-rise in the editor; the orbit target elsewhere); a wall is an occluder if ANY sample ray crosses it.
- **Focus (C1):** `controls.current.target` (HomeDollhouse.tsx:237, 268) is the focus; the editor passes an optional `fadeFocus` box from StairEditorPanel.
- **Wall rect (C4):** `room.walls[i]` (inner face, index = `parts.walls[i].wallIndex`) in home coordinates via `spaceToHome`; y = transform.y .. + room.height;
  thickness ignored (<= 0.2 m). Shared body: polygon already in the home frame, y = yMin..yMax; fade the body, not the room's wall where the body replaces it.
- **Frame loop:** the canvas runs `frameloop="demand"`: evaluate in `applyVisibility` (called on controls change, flyTo, reset, zoom) or a `useFrame` only
  while a ramp runs; keep the last camera/target and a `dirty` flag (epsilon 1e-4 m); `invalidate()` every frame until all alphas reach their target.
  Only shown rooms and bodies are candidates (`visibleRooms` / `shownBodies`).
- **Phone risks:** transparent sort is per object centre (two faded walls may pop in order: accept or set `renderOrder`); DoubleSide with depthWrite=false can
  stripe: keep ghost alpha fixed; flip material flags once (start/end), pre-warm the program once; cap simultaneous ghosts and measure fps.
- **Decided defaults (owner's questions):** every stair of the shown levels makes its rooms tall on the home page 3B; in the editor preview the edited
  stair's rooms (`highlightSpaceIds`). Ghost alpha 0.15 for walls. A camera within 0.3 m of a wall also fades that wall. A user toggle for the low cut is later.
- **Tasks:** T1 engine `wallFade.ts` (`wallOccluders`, `fadeStep`, `roomWallRects`, `bodyWallRects`) + tests; T2 `cutWalls.ts` (Infinity cut, cap exclude set) + tests;
  T3 `HomeDollhouse.tsx` wiring (+ one prop in StairEditorPanel); T4 tests and the phone frame-rate check. T1 and T2 in parallel, then T3, then T4.

## 7. Rev 3, E31 (owner, 2026-11-13) - overrides §2, §5 and §6 where they differ
Owner: the closed "Stairs" room hid the stair from every side on the home page 3B (the segment to the orbit target rarely crosses its
walls); "aynı editördeki gibi gördüğüm yerde saydamlaşma yapsın", for all outer room walls; inner walls: another solution (P3-6p).
- **Facing rule (`wallsFacingOut`, engine):** a room wall fades to the ghost alpha while the camera is more than 0.05 m beyond its plane on
  the side away from its room (plan only, the room editor's cut-away rule; inside the 0.05 m band the last state stands). It applies to
  every fade candidate that is a room wall (`WallRect.nx/nz`, from `roomWallRects`). Shared bodies have no outer side and are not touched by it.
- **Segment rule, narrowed:** every candidate against the orbit target (as before, plus the 0.3 m near rule); the stairs' boxes are tested
  against shared bodies only, at 4 samples half way from the box centre to its corners (`FADE_BOX_INSET`). A room wall behind the stair
  (with the handrail on it) therefore never opens because a corner of the stair's axis-aligned box pokes through it. On the home page the
  box of every shown stair is used; the stair editor keeps passing its own `fadeFocus`.
- **Candidates:** tall rooms' walls, uncut bodies, and now the lifted stretches of CUT rooms' walls (the stretch behind a wall handrail and
  the outer walls below), each as its own rectangle. A wall lifted over its WHOLE length fades as one piece under the wall's id and has no
  cap (the lift takes its stretch and its corners out of the room's cap). A wall lifted over a part only keeps its low band with the cap
  along all of it (overrides P3-6m "no cap over the lifted stretch"; the cap is pushed back in depth so it stays hidden under an opaque
  upper part) and only its upper part fades, under `${wallId}:lift`: a low band with a cap on it never fades.
- **Outer walls (`outerWalls="tall"`, home page only):** the stretches of the rooms' walls with no room beyond them (`exteriorWallRanges`,
  classified on all placed rooms) are wall lifts over the low cut. Where two rooms are scanned inside each other, the stretch of the larger
  room's wall that the smaller room's wall doubles is left out (the rest of that wall keeps its lift). The stair editor preview keeps the
  default (`low`). Walls between rooms keep the E22b low cut. An OUTDOOR space (balcony, terrace) counts as a room beyond the wall today.
- **No ramp from opaque for a new wall set:** the first evaluation after the wall set changes (mount, another level, a stair draft) sets the
  alphas at once, in a layout effect declared after the framing one (no opaque frame in between); the 120 ms ramp runs only on camera
  moves. A frame callback without a usable timestamp counts as one 60 Hz frame.
- **Known limit:** a room wall seen from its room side that stands between the camera and a stair (an L-shaped hall seen across its notch)
  opens only when the orbit target lies behind it.
- **Levels on the home page:** a level tab shows that level alone (`levelMode="only"`), the new "Tümü" tab every level (`upTo` on the top
  level); the "Sadece bu kat" switch is gone.
- **Openings:** nothing is invented. A hall with no opening recorded (the Evim Stairs room) stays a closed box that opens by the rule above;
  recorded doors, windows and openings are the holes `extrudeRoom` / the shared bodies already cut (test: `homeDollhouseOpenings.test.ts`).
