# AI-13c: freeform canvas fit, labels and reset (mobile)

Owner phone test 2026-11-03 (iPhone, "Yazarak oluştur", AI draft 9.73 × 5.70 m polygon, Freeform):
"Plan tam ortalanmadı ve oturmadı. Çift tıklayınca numaraları zoom yaptı. Reset zoom and pan'e tıklayınca bir etkisi
olmadı ve tıkladıktan sonra gitti."

Scope: `apps/mobile/src/rooms/FloorPlanCanvas.tsx`, `apps/mobile/src/rooms/canvasTransform.ts` and their tests.

## Causes

1. **Not centred / not fitted (AI-13 gap).** Freeform always opened with the identity camera on the fixed
   15 × 12 m grid. AI-13's `freeformFrame` only grows that grid when a plan reaches outside it; a 9.73 × 5.70 m
   draft at the origin fits, so it was drawn at the top-left of the grid at 40 px/m and nothing centred it. Before
   AI-13 freeform plans only came from taps on that grid, so this is new exposure from AI-13, not new code breaking.
2. **Numbers zoomed separately (pre-existing since M3-02, 9834233d).** The camera lived in Reanimated shared values
   and was applied through `useAnimatedProps` on the SVG group (`matrix`) and, separately, on each wall label
   (`x`, `y`, `fontSize`). Reanimated 4.5 re-sends each animated component's mount-time `initial.value` with every
   React re-render (`PropsFilter`), while the shared values keep the gesture state. Any re-render (a wall tap selects
   a wall, which is what a double tap does) can therefore leave the plan and the labels on different cameras: the
   labels are sized for one zoom and the plan drawn at another. Not reproduced on a device; this is the mechanism in
   the code that matches the report.
3. **Reset had no visible effect (same mechanism).** Reset only wrote the shared values; it caused no React render,
   so whatever the native views showed after a re-render was not necessarily what the shared values said. The button
   is always rendered in freeform; nothing in the canvas removes it. "Gitti" most likely describes the label/zoom
   state snapping, not the button; a test now pins that the button stays after repeated presses.

## Fix

- The camera is React state: `'fit' | 'grid' | CanvasCamera`. Plan, grid and labels are drawn from that one camera in
  the same render (plain `G transform="matrix(...)"`, labels as plain `SvgText`), so labels cannot detach. Labels keep
  14 pt on screen at every zoom and stay inside the visible area (unchanged `wallLabelLayout`).
- Pinch and two-finger pan run on the JS thread and update the state. They share one start camera
  (`gestureCamera`): pinch zooms about its focal point (the drawing under the fingers stays put, so a fitted plan
  pinched at the centre stays centred), pan adds its translation; when one joins mid-gesture the start is rebased.
  The static drawing (polygon, openings, corners) is a memoised `PlanDrawing`, and the grid a separate memo keyed by
  whole half-metre indices, so a gesture frame re-renders the group transform, the labels and only new grid lines.
- The grid covers the frame plus everything the camera shows, so fitted and zoomed-out views have no blank edges.
- `fitCamera(bounds, viewport, padding)` (pure): centres the plan's bounding box and fits it inside the label padding
  the quick preview already uses, clamped to the pinch range 0.5–4. `visibleBounds` replaces the inline bounds formula.
- A plan that mounts closed (AI draft, mode switch, which remounts via key `${mode}-${draftSerial}`) opens in `'fit'`;
  while in `'fit'`, wall-length edits refit. Drawing from scratch keeps the untransformed grid (`'grid'`), so
  tap-to-add-corner is unchanged. Pinch/pan switch to a manual camera. Undo that opens a fitted plan freezes the
  current view (no jump); an empty plan (Clear) always returns to the grid, so a new outline behaves like a fresh session.
  Reset returns to `'fit'` for a closed plan, otherwise to the grid, and stays available.
- Wall labels are now drawn on top of openings and corners (they were underneath); quick mode, capture review and
  scan summary otherwise render as before (identity camera, no gestures).
- Double tap has no zoom gesture (unchanged); a single-tap delay for double-tap detection would slow corner placement.

## Tests

- `canvasTransform.test.ts`: `fitCamera` centres the 9.73 × 5.70 m case inside the padding, is width-independent,
  clamps to the zoom limits, keeps identity for an empty box; `visibleBounds` maps to the viewport edges;
  `gestureCamera` keeps the focal point fixed for any start offset, clamps, then adds the pan.
- `floorPlanCamera.test.tsx` (component, captured gesture handlers): draft opens centred with all labels inside the
  canvas; open drawing keeps the identity grid; pinch keeps labels at 14 pt; a re-render keeps the camera; Reset
  restores the fitted view and stays rendered; pan + tap still hits the wall under the finger; a 22 × 19 m draft off
  the origin is centred; pinch at the centre keeps the plan centred (×1.5, ×2, ×3, ×0.7); focal-point pinch plus a
  joining pan; grid covers the canvas fitted and at 0.5 zoom; undo freezes, clear returns to the grid, closing a new
  outline does not jump; a remount (mode-switch key) refits; a finger lifting early keeps the other gesture's progress.
- Code review (independent sub-agent): one high finding (pinch drifted a fitted plan, because the old pinch kept the
  offset while scaling about the canvas centre), grid not covering the fitted view, Clear→close jump, test nits; all
  fixed above. Re-review: one medium (a gesture's finalize reset its progress while the other gesture continued);
  fixed by rebasing on the last applied camera at every start/finalize, with a test. Open: gesture smoothness is not measured on a phone (JS-thread gestures; see manual step 3).

## Manual check (phone)

1. Rooms → "Yazarak oluştur" → describe a ~10 × 6 m open-plan room → Fill with AI → Freeform. The plan is centred in
   the canvas with all wall lengths readable inside the white area.
2. Switch to "Rectangular (quick)" and back to "Freeform": the plan is centred again.
3. Pinch in and out at the middle of the plan, then at a corner, and pan with two fingers: the plan stays centred
   under the pinch (the corner stays under the fingers), the grid fills the canvas, wall-length numbers stay the same
   size beside their walls, and the motion is smooth (report any stutter).
4. Double-tap and single-tap walls (select tool): the selected wall turns copper; the zoom, plan and numbers do not jump.
5. Tap "Reset zoom and pan": the centred view from step 1 comes back. The button is still there; tap it again.
6. Tap Undo once on the closed draft: the view does not jump. Tap Clear and draw a room by tapping corners: the plain
   15 × 12 m grid is shown, corners land where tapped, and closing the outline does not jump. Reset then centres it.
