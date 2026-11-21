# INS-00: product inspect mode in the 3D editor (rev 3)

Owner, 2026-11-10: "orbitten bağımsız 3d'de ürünü başka açıdan görebilme" — while working on a placed product, look at
that product from another angle without losing the room camera. Web editor (desktop and phone browsers) and the
phone app's editor WebView. View only: no API, schema, scene or undo change.

Branch `feat/editor-inspect-mode` from `origin/main` 7e86d9a3. Line numbers were read from that commit and from PR #104
(`origin/feature/editor-mobile-gestures`); they are not run. Re-read them before each step.

Rev 2 (2026-11-10) folds in the 16 required items of the architect review of rev 1 (aa2f7285), plus the optional ones
listed in section 9. Rev 3 (2026-11-10) folds in R1 to R5 of the architect re-review of rev 2 (7637df80) and its
optional notes (section 9). The latest revision holds where they differ.

## 1. Decisions

Owner, 2026-11-10:
- D1. Order: "Önce İncele modu, sonra sürüklerken bakma". INS-1 to INS-5 (inspect mode) ship first. INS-6 (peek while
  dragging) is built only after the owner has tried inspect mode on the phone and confirms it.
- D2. Inside inspect mode the item cannot be dragged or moved by touch or mouse. It is view only. The toolbar's 15°
  rotate, variant/material and replace keep working.
- D3. Inspect mode ends only through the × pill, back (the app's hardware back via the WebView bridge, Esc on desktop;
  browser history back is optional, INS-5) or the automatic exits of 3.4. A tap or click on empty space does NOT exit.
- D4. No two-finger twist. No picture-in-picture view.

Owner answers still valid from `docs/tasks/catalog/CV2-13-mobile-editor-gestures.md` (2026-10-28):
- Two-finger twist to rotate an item: no.
- An item moves only when it is already selected and the finger moved past a small slop.
- Page zoom (pinch and double-tap) is locked inside the editor only.
- Landscape is supported in the editor.
- A local Playwright WebKit download for gesture tests is allowed.

Architect decisions for v1 (review of rev 1):
- A1. Editors only: the İncele button is hidden for viewers (read-only designs). Viewer inspect is a later task.
- A2. `TOP_DOWN` (the orthographic 2D view): the İncele button is hidden in v1. `FLOOR_PLAN` (the SVG plan) is out of
  scope; it has no item toolbar.
- A3. Duplicate exits inspect mode (the selection moves to the copy).
- A4. Inspect cannot start while `aiPhase !== 'idle'`, and it exits when `aiPhase` changes.
- A5. Run modules and structures (`RunPartsLayer`) get no occluder fade in v1.

## 2. Dependency on PR #104 (task 65) and step order

PR #104 `feature/editor-mobile-gestures` (page zoom lock and touch arbitration) is not on `main` yet. It edits
`CameraRig.tsx`, `PlacedItemMesh.tsx` (`onTouchDown`, `finishTouch`) and `RoomShell.tsx`, the same places as INS-3 to
INS-5.

- INS-1 (pure math) and INS-2 (store) are built on `main`, on this branch.
- INS-3, INS-4 and INS-5 build on #104. Either wait until #104 merges and merge `main` in, or stack this branch on
  `origin/feature/editor-mobile-gestures` and rebase when it merges. Decide at INS-3 and say which in the commit.
- INS-6 needs #104 too and the owner's go (D1).

#104 files used, by path on that branch:
- `apps/web/src/editor/three/touchArbitration.ts` — pure state machine (`touchDown`, `touchMove`, `touchUp`,
  `touchCancel`, `touchSecondFinger`; `DRAG_SLOP_PX` 6, `TAP_SLOP_PX` 10).
- `apps/web/src/editor/three/touchGesture.ts` — window-capture pointer tracker (`isMultiTouchGesture`, `isTouchDown`,
  `onSecondFinger`).
- `apps/web/src/editor/three/SecondFingerCancel.tsx` — `cancelTouchDrag`, `handOverToCamera` (B3).
- `apps/web/src/editor/three/CameraRig.tsx` — the second-finger hand-over and `applyPinchZoom` re-centring
  (`pinchZoom.ts`).
- `apps/web/src/editor/three/PlacedItemMesh.tsx` — `onPointerDown`/`onTouchDown`, `holdOrbitWhileDown`, `finishTouch`.
- `apps/web/src/editor/useEditorGestureLock.ts` — page zoom and double-tap lock.
- `docs/tasks/65-mobile-touch-and-zoom.md` — rules B1 to B5. Nothing here changes them except INS-6, which needs the
  owner's go.

## 3. Behaviour

### 3.1 Enter
- Single items: an "İncele" / "Inspect" button in the item toolbar (`SelectionToolbar`, `three/PlacedItemMesh.tsx:311`),
  next to rotate. Icon: eye. `aria-pressed`, `aria-keyshortcuts="F"`.
- Modular members: the button is in `GroupToolbar.tsx`. The inspect target is the whole composition: the union box of
  its members, built as in 3.5. A locked CV3 run module (the #104 `holdCameraLocked` / `selectLocked` path) may be
  inspected. Inspect is view only, so the lock is not touched, and the toolbar keeps its locked notices.
- Phone: double-tap on the selected item (3.7).
- Desktop: double-click on the selected item (3.7), or `F` with no modifier key while an item is selected and focus is
  not in an input, textarea, select or contenteditable.
- Not offered when:
  - the viewer is not an editor (A1);
  - the mode is `TOP_DOWN` (A2) or `WALKTHROUGH`;
  - `aiPhase !== 'idle'` (A4).
- Camera modes: from `ORBIT`, `DOLLHOUSE`, `TOP_3D` or `ELEVATION` the camera switches to `ORBIT` for the duration.
  The switch is owned by inspect mode and is not an exit trigger (3.4).
  - The `[mode, elevationWall, bounds]` effect in CameraRig (~`:388`) runs `frame('reset')` on the switch. That must
    be suppressed while the inspect flight runs, or it races the flight.
  - On exit the saved mode is restored, and the saved pose is applied instead of a reset frame.
  - R3: one merged pose field replaces `modularCameraPose` (`editor.store.ts:350`): `pendingCameraPose: { position,
    target, fov } | null`. Two consumers:
    - a rig mount consumes it instantly, as the modular restore does today;
    - the `[mode, elevationWall, bounds]` effect consumes it as a flight instead of `frame('reset')`.

    The modular sheet keeps its existing rules on the merged field. `closeModularSheet` drops the pose when the
    mode is `FLOOR_PLAN` or `WALKTHROUGH` (`editor.store.ts:5310`); that rule stays.
- Focus moves to the × pill on enter. A polite announcement goes through the existing `announceShell` live region
  ("İnceleme: <ürün adı>").

### 3.2 In inspect mode
- The camera flies to frame the item (existing transition; instant when `prefers-reduced-motion`). The orbit target
  is the item's box centre `c` (3.5).
- Phone: one finger anywhere on the canvas orbits around the item. A pinch zooms within the inspect limits. Pan is off.
  #104's `applyPinchZoom` re-centring is skipped while inspecting, so the target stays `c`.
- Desktop: left-drag orbits, wheel or two-finger trackpad scroll zooms, right/middle-drag pan is off.
- Zoom plumbing: `zoomBy`, `publishZoomLimits` and `controlDistanceLimits` use the inspect limits while inspecting.
  So the zoom buttons (`cameraRequest` `zoomIn`/`zoomOut`) step within them and grey out at their ends. A
  `cameraRequest` of `reset` or `focus` exits inspect first, then does its usual frame.
- Keyboard (3.6): ←/→ azimuth 15°, ↑/↓ polar 10°, `+`/`-` one zoom step, Esc exits.
- The canvas is not interactive (D2, D3), through one gate (3.5a). The selection outline stays.
- The item toolbar stays. Rotate 15°, variant, material and replace keep working; the target and fit follow the new
  box (3.5). Delete and duplicate exit (3.4).
- A × pill at the top centre, "İncelemeden çık" / "Exit inspect", hit area at least 44×44 px, inside the safe area.
- A W×D×H label under the pill, in cm, from the item's own dimensions (the product size, or the item's custom size
  where it has one), not from the mesh.

### 3.3 Exit (D3)
× pill, Esc, the app's back (`host/back`), or optionally browser back. Focus returns to the İncele button if it still
exists. The camera eases back to the saved pose and mode (instant with reduced motion). The pose is exact to 1e-3 m
and 1e-3 rad when the saved mode uses the same perspective camera: `ORBIT`, `DOLLHOUSE`, `TOP_3D`, `ELEVATION`. A tap
on empty space does nothing.

### 3.4 Automatic exit: one reconciler
A single store subscriber (INS-2) clears `inspect` whenever any of these becomes true:
- the item (or the composition) is no longer in the scene: delete, undo, redo, design or room switch;
- `selectedId !== inspect.itemId`, including duplicate (A3);
- `cameraMode === 'WALKTHROUGH'`;
- `modularSheet` is set (3.4a);
- `sheet` is not in the allow-list. The allow-list is `null`, `'variant'`, and `'catalog'` only while
  `replaceTarget?.id === inspect.itemId` (replace of the inspected item);
- `aiPhase !== 'idle'` (A4);
- R4: `wallPick` or `surfacePick` is truthy;
- R4 (rev 3, simplified in INS-2 review): `cameraMode !== 'ORBIT'` while `inspect` is set. `enterInspect` writes `ORBIT`
  in the same `set` as `inspect`, so the store never holds another mode between enter and the rig; any other mode is the
  user's and exits at once, the new mode wins and the saved pose is not applied. `inspect.switched` is no longer part
  of the trigger: it is only the rig's flight signal (set at once from `ORBIT`, otherwise by `markInspectSwitched()`
  when the rig has landed on `ORBIT`).

R4: the reconciler clears `inspect` and restores `returnMode` with a raw `set(...)`, not through `exitInspect()`.
`exitInspect()` is wrapped by `guardEditing` (`editor.store.ts:2835`) and becomes a no-op during an AI phase, which
is exactly when the A4 exit must happen.

3.4a. When the modular configurator sheet opens during inspect, the Viewport unmounts (MOD-3 §3.4). The pose saved
for the configurator's return must be `inspect.returnPose`, not the live inspect pose, and the return mode is
restored. The configurator then hands that pose back through `pendingCameraPose`, so closing it brings back the
pre-inspect view.

R3 subscriber order: the store subscribers (the rig's modular subscriber in `CameraRig.tsx` and the inspect
reconciler) run in subscription order. Implement exactly one of these and test both subscription orders:
- (a) the rig's modular subscriber writes `previous.inspect.returnPose` when `previous.inspect` was set, and the
  reconciler only clears; or
- (b) `openModularSheet` itself performs the inspect exit and writes `pendingCameraPose = inspect.returnPose` in the
  same `set`, and the rig's modular subscriber skips when `previous.inspect` was set.

### 3.5 Camera math (pure, INS-1)
- Box: built from the item's `geometricSize(product)` (or the item's custom size), position and rotation, as an
  oriented box turned into a world AABB. A composition uses the union of its members. Not
  `Box3.setFromObject(group)`, which includes helpers, outlines and glow. Boxes are cached on enter and recomputed on
  a scene change.
- `c` = box centre. Camera near plane stays 0.05 (`Viewport.tsx:272`, far 200); there is no dynamic near-plane change.
- Visible window: the fit uses the canvas area left after the bottom sheet at its current snap, the item toolbar and
  the × pill and label. Reuse `lightingVisibleWindow` / `sheetSnap` (CameraRig) for the sheet part.
  - The pose re-fits when the sheet snap changes, unless the user has orbited or zoomed since the last fit (same rule
    as the 60-C lighting frame).
- R2, off-centre: the camera keeps looking at `c` (the OrbitControls target stays `c`). The visible window is
  centred on screen through `PerspectiveCamera.setViewOffset(fullW, fullH, x, y, w, h)`, which shifts the projection
  so that `c` lands at the visible window's centre.
  - It is re-applied on canvas resize and on a sheet snap change.
  - `clearViewOffset()` runs on exit, before the restore flight.
  - The offset arguments come from a pure helper `viewOffsetFor(canvas, visibleWindow)`.
- Fit: the start distance `d0` is the smallest distance at which all 8 box corners, projected with the camera at the
  start angles AND the R2 view offset (a pure projection helper that applies the same offset matrix), lie inside the
  visible window. Solve it numerically by bisection on the projected box, not a bounding sphere.
  - "Fills" means `max(projected box width, projected box height) / shorter side of the visible window`. The target
    is 55 %, and the acceptance band is 45–65 %.
- Zoom limits:
  - `min = max(r + 2 · near, 0.25 m)`, where `r` is the half diagonal of the box and `near` = 0.05;
  - `max = min(3 · d0, 1.5 · roomSpan)`, and never below `d0`.
- Start angles per anchor:
  - floor and surface items: polar 60°, azimuth = the current camera azimuth around `c`, or the bisector into the
    room for a corner item (two walls within 0.3 m of its box);
  - ceiling items: polar 120° (looking up), azimuth carried over;
  - wall items: polar 80°, azimuth on the wall's inward normal.
- Polar clamp:
  - floor and surface items: min 15°; ceiling items: min 95°; wall items: min 20°;
  - max for every anchor: `min(anchorMax, acos(clamp((0.05 − c.y) / d, −1, 1)))`, so the camera stays at least
    0.05 m above the floor at the current distance `d`. `anchorMax` is 85° (floor/surface), 165° (ceiling) and 160°
    (wall).
  - R5: the acos argument is clamped to [−1, 1]; without the clamp a low item close up gives NaN.
  - The max is recomputed in `onChange` as `d` changes.
  - R5 invariant: `minPolar ≤ maxPolar` for every anchor at the minimum distance. If a geometry ever violates it,
    the helper returns `maxPolar = minPolar` and flags it. Never pass inverted limits to OrbitControls.
- Wall azimuth: OrbitControls `minAzimuthAngle`/`maxAzimuthAngle` set to the wall's inward normal ± 80°. INS-1
  converts these into OrbitControls' frame: azimuth measured from +Z towards +X, and the wrap at ±π handled.
- Restore: stop the damping glide (as `frame()` does, `CameraRig.tsx:256`), then the existing transition to
  `returnPose`. Keep `enterPose`/`exitPose` as pure functions so pose save/restore is unit-tested without a canvas.

### 3.5a Canvas gate
One value, `canvasInteractive = editable && !inspect`, computed once and passed down or read through one selector.
Every canvas pointer path checks it:
- `Viewport` `onPointerMissed` (deselect);
- `PlacedItemMesh` hover, select and drag (3.7 for the touch order);
- `DraggableOpening`, `CapturedObjectsMesh`, `SunHandle`;
- `RoomShell` `structureDown`, shell, wall, floor and ceiling selection, and the surface picker;
- `RunPartsLayer` and `ConfiguredItemMesh`.

The gate never removes the selection outline of the inspected item.

### 3.6 Keyboard (`apps/web/src/editor/editorShortcuts.ts`)
Order of the inspect handlers:
1. "Esc closes the open sheet" (existing) runs first.
2. Inspect: Esc exits; ←/→/↑/↓ orbit; `+`/`-` zoom.
3. `GROUP_NUDGE_KEYS` and "Esc deselects" (existing) run after, and do nothing while inspecting.

The arrows are skipped when focus is inside a toolbar, a `radiogroup` or a `slider`, where they already move focus or
values. `GroupToolbar` is a `[role=toolbar]` with its own arrow handling; the shortcut test covers it explicitly.
`F` enters only with no modifier key.

### 3.7 Touch and mouse order in `PlacedItemMesh` (on #104)
- The D2 guard is the very first statement of #104's `onPointerDown` / `onTouchDown`: while inspecting, return before
  `touchDown()`, `holdOrbitWhileDown`, `setPointerCapture` or any store write. The camera keeps the gesture.
  `finishTouch('select')` is gated the same way. This also skips #104's locked-module path (`holdCameraLocked` /
  `selectLocked`): no lock notice is raised while inspecting.
- Phone double-tap enters inspect only when all of these hold:
  - two `touchUp` lifts on the same selected item, each within `TAP_SLOP_PX` of its own down point;
  - the second lift within 300 ms of the first and within 10 px of it;
  - no multi-touch at any point (`isMultiTouchGesture()` resets the counter).

  It is a pure `doubleTap` effect in `touchArbitration.ts`. Both taps leave the item's position unchanged, and no
  snap runs (#104 B2 already guarantees this for a tap on the selected item).
- Desktop double-click on the selected item enters inspect and leaves position and undo stack unchanged. A mouse
  down/up with no movement must not run `moveItem(..., { snap: true })`; verify, and fix in INS-5 if it does. A
  double-click on an unselected item only selects it; it does not enter.

### 3.8 Visual treatment (INS-4)
- Walls: while inspecting, the segment test replaces `nextWallVisibility` inside RoomShell's existing
  `wallVisibility` computation (`RoomShell.tsx:~1074`), so there is still a single writer. A wall fades when the
  segment camera→`c` crosses its plane inside the wall's extent.
  - The wall the inspected item is mounted on (wall anchor, `wallIndex`) or recessed in is never cut away.
  - The ceiling is not hidden for ceiling items. The normal camera-height ceiling fade still applies.
- The inspected item: its fade alpha is forced to 1. `itemFadeAlpha` (`three/shellFade.ts:33`) has a floor of
  `CEILING_ITEM_GHOST` for ceiling items and follows its wall's fade for wall items; both are overridden for the
  inspected item.
- Camera outside the room (INS-1 review, owner-side decision): the fit may put the camera outside the floor polygon or
  above the ceiling (the 55 % rule puts a wardrobe about 6 m away in a 3 x 3 m room). That is accepted. INS-1 reports
  `frame.cameraOutsideRoom` for the start pose and exports `cameraOutsideRoom(position, walls, ceilingHeight)` for the live
  camera. Whenever it is true INS-4 hides the ceiling and fades every wall that the segment test crosses (the wall test
  uses the centre ray and the four top box corners). On narrow canvases inspect widens the vertical fov so the horizontal
  fov is at least 50 degrees (`inspectFov`, at most 100), carried in `CameraPose.fov`; exit restores the saved fov.
- Occluders:
  - One inspect controller `useFrame`, at a priority between `SHELL_FADE_PRIORITY − 0.5` and 0, computes the occluder
    set. It runs only when the camera moved.
  - R1, a continuous screen-space test (no ray sampling):
    - project the cached box of the target and of every other item to screen rects, with the R2 view offset;
    - an item is an occluder when its rect overlaps the target rect AND its nearest projected depth is less than
      the depth of the target centre `c`.
  - R1 hysteresis by margin, not by frames:
    - an item enters the set when its overlap with the target rect is greater than 0;
    - it leaves only when it no longer overlaps the target rect grown by `max(10 %, 8 px)` on each side.
  - It is a pure function `occluderSet(previous, targetBox, otherBoxes, camera)` in `three/inspectOcclusion.ts`.
  - Each item applies `min(wall/ceiling alpha, occluder alpha)` through the existing `applyItemFade` (occluder alpha
    0.15).
  - `castShadow` is unchanged.
  - Glass and other originally transparent materials are restored exactly (opacity, `transparent`, `depthWrite`, via
    the `itemOpacity`/`itemTransparent`/`itemDepthWrite` userData that `applyItemFade` already keeps).
- `RunPartsLayer` and structures are not faded in v1 (A5).

## 4. Steps

Each step gets its own commit, with code and web reviewers after each step. Rev 2 goes back to the architect before
INS-1.

### INS-1: camera math module (on main)
- Scope: pure functions for 3.5:
  - box from size, position and rotation, and the composition union;
  - visible-window fit by projected box (bisection) and the "fills" measure;
  - zoom limits;
  - start angles per anchor, with the corner bisector;
  - polar max with the floor clamp; wall azimuth limits in the OrbitControls frame, including the wrap;
  - the segment-versus-wall-quad test, with the own-wall exclusion;
  - pure `enterPose` / `exitPose` helpers;
  - R2: `viewOffsetFor(canvas, visibleWindow)` and an offset-aware corner projection.
- Files: new `apps/web/src/editor/three/inspectCamera.ts`, `inspectCamera.test.ts`.
- Acceptance: numerically, with fov 50° and the start pose, fills is in 45–65 % for:
  - a cushion 0.45×0.45×0.15 m on a sofa;
  - a dining chair;
  - a wardrobe 2.0×0.6×2.4 m against a wall of a 3×3×2.6 m room, on a portrait phone (390×844, visible window above
    a half sheet) and on desktop 1440×900;
  - a ceiling spot, a wall shelf, a corner armchair.

  Also:
  - the camera is at least 0.05 m above the floor at every allowed polar angle and distance;
  - R5: the acos argument is clamped (an item at `c.y` = 0.02 m at the minimum distance gives a finite polar), and
    `minPolar ≤ maxPolar` for every anchor at the minimum distance;
  - the wall azimuth limits are correct for walls facing ±X, ±Z and a 45° wall, including the ±π wrap;
  - the own wall is never in the cut-away set;
  - R2: `viewOffsetFor` puts `c`'s projection at the visible window centre (±1 px) for a half sheet, a full sheet and
    no sheet; the fills band above is measured with the offset projection.
- Tests: Vitest table tests for every case above.

### INS-2: store state and reconciler (on main)
- Scope:
  - `inspect: { itemId, kind: 'item' | 'composition', compositionId, returnPose, returnMode, switched, retargetedFrom } | null`;
  - R3: `modularCameraPose` merged into `pendingCameraPose: { position, target, fov } | null`, with the existing
    modular tests moved over, and the `closeModularSheet` drop rule (`:5310`) kept;
  - `enterInspect(id)`, which refuses for a viewer, `TOP_DOWN`, `FLOOR_PLAN`, `WALKTHROUGH`, `aiPhase !== 'idle'`,
    an unselected item, and while already inspecting (exit first); it writes `ORBIT` and `inspect` in one `set`;
  - `exitInspect()`;
  - the reconciler subscriber of 3.4, with 3.4a (one of R3's (a)/(b)), using a raw `set` for the clear and mode
    restore (R4);
  - not in `VIEWER_ACTIONS` (A1).

  66-A guest list hooks (editor window, `feature/editor-guest-list`, stacked on #104, not on `main`: sheet `guests`, the
  host is `selectedId`, there is no `guestHostId`; the sheet is matched by name and the tests stub the state):
  - the allow-list also holds `guests`;
  - a row pick (`select(guestId)` then `openSheet(null)`) re-targets inspect to the guest instead of exiting, only on a
    `selection` change and only when `parentItemId === inspect.itemId`: new `itemId`, kind and group, the original
    `returnPose`, `returnMode` and `switched` kept, `retargetedFrom` = the host; the rig re-enters from the live pose
    when `inspect.itemId` changes (INS-3). A duplicate (an id new in the scene) exits (A3); a state that would be
    cleared anyway clears;
  - the guest list's return (`guestListReturn`, consumed in `openSheet(null)`, re-selects the host and reopens `guests`)
    selects `retargetedFrom` again: inspect returns to the host (`retargetedFrom` cleared), it does not exit. Any other
    selection, a sibling guest included, exits;
  - `catalog` is also allowed when `replaceTarget` is a guest of the inspected host (`startGuestReplace`; after a
    re-target the host is `retargetedFrom`, so a sibling's replace keeps inspect too).

  It never sets `dirty`, never adds an undo entry, and is never persisted or autosaved. `returnPose` is written by
  CameraRig on enter (INS-3); until then it is `null` and exit just restores the mode.
- Files: `apps/web/src/editor/editor.store.ts`, a store test file next to the existing store tests.
- Acceptance: one test per trigger in 3.4:
  - item removed by delete, undo, redo, room switch; selection change; duplicate; walkthrough;
  - modular sheet, with `pendingCameraPose` equal to `returnPose` and the return mode restored, tested in both
    subscriber orders;
  - a sheet outside the allow-list; `catalog` with a different `replaceTarget`;
  - aiPhase change, which clears even though `guardEditing` blocks editing actions;
  - `wallPick` and `surfacePick`;
  - a user mode change (the reconciler exits on `cameraMode !== 'ORBIT'` at once, with or without `switched`); the
    composition changing under the target; `setPendingCameraPose` exempt from the AI lock, so an AI-phase exit's
    pending pose can be cleared. Also tested: the allow-listed sheets do not exit; the inspect-owned
  ORBIT switch does not exit; `enterInspect` is refused in each case above; `dirty` and the undo stack are
  unchanged across enter and exit.
- Tests: Vitest store unit tests.

### INS-3: CameraRig inspect mode and canvas gate (on #104)
- Scope:
  - CameraRig: save the live pose and the mode on enter. Switch to ORBIT if needed, suppressing the mode effect's
    `frame('reset')`. Fly to the INS-1 start pose.
  - While inspecting: target `c`; pan off; inspect zoom limits through `controlDistanceLimits`, `zoomBy` and
    `publishZoomLimits`; polar and azimuth limits; no `clampOrbitTarget`; no `applyPinchZoom` re-centring.
    `cameraRequest` zoomIn/zoomOut stay within the limits; reset/focus exit first.
  - Re-fit on a box change (rotate, variant, replace) and on a sheet snap change unless the user moved (3.5).
  - Apply the R2 view offset on enter, resize and sheet snap; on exit `clearViewOffset()`, then fly back to the saved
    pose and mode. `pendingCameraPose` is consumed by the mode effect as a flight (R3).
  - The canvas gate of 3.5a and the D2 guard of 3.7 (top of `onPointerDown`/`onTouchDown`, `finishTouch` gated).
  - Notes from the INS-2 review:
    - Rig store subscribers must be idempotent: the reconciler writes inside a notification, so a subscriber can be
      called with an older state after a newer one (read `useEditorStore.getState()`, as the modular subscriber does).
    - Read the live `camera.fov`, not the `DEFAULT_FOV` constant, wherever a pose is rebuilt or a distance derived:
      the sun and lighting frames (`:107`, `:168`), the pinch, `publishZoomLimits` and `:190`. Inspect widens the fov
      on narrow canvases (`inspectFov`) and the saved pose now restores `saved.fov` on a rig mount.
    - Check `enterPose` feasibility (it can return `null`) BEFORE calling `enterInspect`, so a null result never
      flips the camera mode and back.
- Files: `three/CameraRig.tsx`, `three/PlacedItemMesh.tsx`, `three/RoomShell.tsx`, `three/Viewport.tsx`,
  `three/DraggableOpening.tsx`, `CapturedObjectsMesh`, `three/SunHandle.tsx`, `RunPartsLayer`, `ConfiguredItemMesh`,
  `three/SurfacePicker.tsx` (gate checks only).
- Acceptance:
  - the pose after exit equals the pre-inspect pose to 1e-3 for each same-canvas mode (ORBIT, DOLLHOUSE, TOP_3D,
    ELEVATION), with no reset frame in between;
  - a swipe or pinch starting on the item never moves it;
  - while inspecting, a pinch leaves the target at `c`;
  - a tap on empty space, an opening, a structure, the sun handle or a captured object changes nothing;
  - the zoom buttons stop at the inspect limits;
  - reduced motion gives instant cuts both ways.
- Tests: Vitest UI tests (r3f test renderer) for pose save/restore per mode, limits, the D2 guard and the gate on
  each listed component.

### INS-4: visual treatment (on #104)
- Scope: 3.8: wall segment test inside `wallVisibility`, the own-wall rule, the inspected item at alpha 1, the
  inspect controller `useFrame` with hysteresis, `min()` composition through `applyItemFade`, the W×D×H label.
- Files: `three/RoomShell.tsx`, `three/shellFade.ts`, `three/PlacedItemMesh.tsx`, new `three/InspectController.tsx` and
  `three/inspectOcclusion.ts` + test, label component under `apps/web/src/editor/`.
- Acceptance:
  - of two identical chairs only the one between the camera and the item fades;
  - a wall shelf's own wall never fades;
  - a ceiling pendant is fully opaque and the ceiling is not hidden for it;
  - a material's `needsUpdate` is set only when the occluder set changes, never per frame while orbiting (spy over a
    100-frame orbit);
  - after exit every material, glass included, has its original `opacity`, `transparent` and `depthWrite`;
  - `castShadow` never changes;
  - R1: a pure Vitest sweep of the camera azimuth in 1° steps over 90° past one occluder gives exactly 2 set changes
    (enter once, leave once).
- Tests: Vitest for `occluderSet` (overlap, depth order, margin hysteresis, the sweep), plus a UI test of fade and
  restore.

### INS-5: entry points, exit, accessibility, WebView (on #104)
- Scope:
  - the İncele button in the item toolbar and in `GroupToolbar.tsx`;
  - the × pill and the W×D×H label;
  - focus to × on enter and back to the button on exit; `aria-keyshortcuts`; `announceShell` announcements;
  - the phone double-tap (3.7) and the desktop double-click (3.7) with the no-snap check;
  - the shortcuts of 3.6;
  - a one-time coach mark on the first item selection on touch ("Ürünü her açıdan görmek için İncele'ye dokun ya da
    çift dokun"), stored in `localStorage` inside try/catch;
  - i18n keys under `editor.inspectMode.*` in `apps/web/src/i18n/locales/en.json` and `tr.json`;
  - `host/back`: in `apps/web/src/embed/EmbedHost.tsx:73-90` add `else if (store.inspect) store.exitInspect()` after
    the open-sheet branch and before walkthrough. No app change is needed: `apps/mobile/src/app/editor/[designId].tsx:91-98`
    already sends `host/back`;
  - optional, only if the router allows it cleanly: a history entry on enter so browser back exits inspect. Report
    if skipped.
- Files: `three/PlacedItemMesh.tsx` (toolbar), `GroupToolbar.tsx`, `three/touchArbitration.ts` + test,
  `editorShortcuts.ts` + test, new `chrome/InspectPill.tsx`, `embed/EmbedHost.tsx`, locales.
- Acceptance:
  - each entry path enters inspect; the button is absent for viewers, in TOP_DOWN, in walkthrough and during AI;
  - a phone double-tap leaves the item position unchanged and does not zoom the page;
  - a double-tap with a pinch or a slide between the taps does not enter;
  - on an unselected item the first tap only selects, and neither the double-tap nor the double-click enters;
  - the desktop double-click leaves position and undo stack unchanged;
  - every #104 arbitration unit and e2e test still passes unchanged;
  - Android back closes an open sheet first, then inspect, then leaves;
  - Esc order follows 3.6, and arrows in the toolbar or a slider are not taken;
  - the toolbar with the new button fits at 360 px width with no overflow (screenshot).
- Tests: Vitest for `doubleTap`, the shortcut order and the back chain. Playwright mobile (Chromium phone emulation and
  WebKit iPhone):
  - tap a chair, then tap İncele: the camera target equals the item centre (test hook) and a screenshot is taken;
  - a one-finger swipe changes the azimuth and leaves the chair position unchanged;
  - a pinch is clamped at the min and max distance and the target stays;
  - × restores the pose;
  - a tap on empty space in inspect does not exit;
  - a double-tap on the selected chair enters inspect;
  - screenshots of a cushion, a wardrobe, a corner item and a modular composition at 360 px and 390 px.

  Playwright desktop: double-click, `F`, Esc, arrows, wheel. Use the e2e ports from AGENTS.md.

### INS-6: peek while dragging (on #104; only after the owner confirms, D1)
- Scope: during an active one-finger item drag, a second finger on the canvas pauses the drag instead of #104 B3's
  abort. A pause needs the drag active ≥ 250 ms and moved ≥ 24 px, and the second finger's pointerdown target must
  be the canvas; otherwise B3 runs unchanged.
  - While paused, the item freezes at its current position and the second finger orbits around it with the INS-1
    clamps and the INS-4 treatment.
  - Second finger lifts: the camera eases back (250 ms) and the drag resumes under the first finger, with the grab
    offset re-taken (no jump).
  - First finger lifts: a normal drop at the frozen spot (snap, one undo entry), then the camera eases back.
  - `pointercancel`: abortDrag as today.
  - Desktop: holding Alt/Option during a mouse drag pauses it and the mouse orbits. Releasing Alt resumes.
  - The first time a real drag starts on touch, a one-time hint appears: "Başka açıdan bakmak için ikinci parmağınla
    kaydır".
- Files: `three/touchArbitration.ts` (a `peek` state and effects), `three/SecondFingerCancel.tsx`,
  `three/CameraRig.tsx`, `three/PlacedItemMesh.tsx`, tests.
- Acceptance:
  - every #104 test passes unchanged, including "pinch from chair zooms the camera and leaves the chair";
  - a late second finger pauses and does not revert the item;
  - lifting the second finger resumes with < 2 px jump;
  - lifting the first finger during a peek gives exactly one undo entry.
- Tests: Vitest for the state machine. Playwright CDP two-finger sequences for the early finger (pinch) and the late
  finger (peek), plus the desktop Alt sequence.

## 5. Edge cases (all steps)
- Tiny items: the 0.25 m floor on the min distance; near stays 0.05 (INS-1).
- Huge items: the fit may put the camera outside the room; the wall cut-away handles it. The own wall is never cut.
- Stacked items (a cushion on a sofa): only the selected item is inspected; the support fades only if it occludes.
- Items in cabinets or niches: the carcass fades as an occluder. Recessed and in-wall items use the wall clamp and
  keep their own wall.
- Fingers resting on the toolbar or a sheet are DOM chrome. They never count towards an inspect orbit or a peek;
  check the pointerdown target.
- iOS app: check that the stack's edge swipe-back does not fire during an orbit that starts near the left edge; if
  it does, disable it on the editor screen (`apps/mobile/src/app/editor/[designId].tsx`) in INS-5.

## 6. Real-device checklist (owner)
iPhone Safari and the app WebView on iOS, plus one mid-range Android (browser and app):
- the double-tap does not zoom the page;
- the orbit stays smooth with a corner item and about 30 items;
- Android back exits inspect;
- the iOS edge swipe does not leave the editor;
- with reduced motion on, transitions are cuts;
- landscape layout of the pill and label;
- toolbar fit at 360 px;
- INS-6 after confirmation: one-handed and two-handed peek comfort.

## 7. Risks
- Material restore after a fade (INS-4) is the most likely regression; every flag, glass included, is covered by tests.
- The mode switch and the mode effect's reset frame can race (INS-3); the suppression is tested per mode.
- The double-tap window adds up to 300 ms of ambiguity after a tap on the selected item; nothing waits on it, because
  a single tap on the selected item already does nothing (#104 B2).
- INS-6 changes an approved #104 rule. It is gated on the owner (D1) and keeps B3 for fast pinches.

## 8. Later (not v1)
Viewer inspect (A1); inspect from TOP_DOWN and FLOOR_PLAN (A2); occluder fade for run modules and structures (A5);
clearance readouts (`MeasurementOverlay`) inside inspect.

## 9. Review items folded into rev 2
Required items 1 to 16 of the architect review are folded into: 1 → §2 and §3.7; 2 → §3.2; 3 → §3.1, §3.3 and A2;
4 → §3.4a; 5 → §3.4, A3 and A4; 6 → §3.5a; 7 → §3.6; 8 → A1; 9 → §3.1; 10 → §3.2 and §3.5; 11 → §3.5; 12 → §3.5;
13 → §3.8; 14 → §3.8 and A5; 15 → §3.5 and INS-1; 16 → §3.7.

Rev 3, re-review of rev 2: R1 → §3.8 and INS-4; R2 → §3.5, INS-1 and INS-3; R3 → §3.1, §3.4a and INS-2; R4 → §3.4
and INS-2; R5 → §3.5 and INS-1. Optional notes taken: `catalog` allowed only for a replace of the inspected item
(§3.4), the `GroupToolbar` arrow case (§3.6), and the locked-module path skipped by the D2 guard (§3.7).

Optional items taken in rev 2: `announceShell` live region, focus handling and `aria-keyshortcuts`, `editor.inspectMode.*` keys,
pure pose helpers, cached boxes, the 360 px toolbar check, and removal of the "remote update" mention.
