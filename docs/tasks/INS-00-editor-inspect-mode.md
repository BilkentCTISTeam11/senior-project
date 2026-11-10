# INS-00: product inspect mode in the 3D editor

Owner, 2026-11-10: "orbitten bağımsız 3d'de ürünü başka açıdan görebilme" — while working on a placed product, look at
that product from another angle without losing the room camera. Web editor (desktop and phone browsers) and the
phone app's editor WebView. View only: no API, schema, scene or undo change.

Branch `feat/editor-inspect-mode` from `origin/main` 7e86d9a3. Line numbers below were read from that commit
and from PR #104 (`origin/feature/editor-mobile-gestures`); they are not run. Re-read them before each step.

## 1. Owner decisions

2026-11-10 (this task):
- D1. Order: "Önce İncele modu, sonra sürüklerken bakma". INS-1 to INS-5 (inspect mode) ship first. INS-6 (peek while
  dragging) is built only after the owner has tried inspect mode on the phone and confirms it.
- D2. Inside inspect mode the item cannot be dragged or moved by touch or mouse. It is view only. The toolbar's 15°
  rotate, variant/material and replace keep working.
- D3. Inspect mode ends only through the × pill, back (Android hardware back via the WebView bridge, Esc on desktop;
  browser history back is optional, see INS-5) or an automatic exit (section 3.4). A tap or click on empty space does
  NOT exit.
- D4. No two-finger twist. No picture-in-picture view.

Still valid from `docs/tasks/catalog/CV2-13-mobile-editor-gestures.md` (owner answers 2026-10-28):
- Two-finger twist to rotate an item: no.
- An item moves only when it is already selected and the finger moved past a small slop.
- Page zoom (pinch and double-tap) is locked inside the editor only.
- Landscape is supported in the editor.
- A local Playwright WebKit download for gesture tests is allowed.

## 2. Dependency: PR #104 (task 65)

INS-5 and INS-6 build on PR #104 `feature/editor-mobile-gestures` (task 65: page zoom lock and touch arbitration),
which is not yet on `main`. Before INS-5, merge `main` into this branch after #104 merges, or rebase. INS-1 to INS-4 do
not touch the files below and may start before #104 merges.

Files from #104 that this task uses (paths on that branch):
- `apps/web/src/editor/three/touchArbitration.ts` — pure state machine (`touchDown`, `touchMove`, `touchUp`,
  `touchCancel`, `touchSecondFinger`; `DRAG_SLOP_PX` 6, `TAP_SLOP_PX` 10).
- `apps/web/src/editor/three/touchGesture.ts` — window-capture pointer tracker (`isMultiTouchGesture`, `isTouchDown`,
  `onSecondFinger`).
- `apps/web/src/editor/three/SecondFingerCancel.tsx` — `cancelTouchDrag`, `handOverToCamera` (B3).
- `apps/web/src/editor/three/CameraRig.tsx` — the second-finger hand-over and pinch zoom about the finger centre
  (`pinchZoom.ts`).
- `apps/web/src/editor/useEditorGestureLock.ts` — page zoom and double-tap lock (makes a double-tap on the canvas safe).
- `docs/tasks/65-mobile-touch-and-zoom.md` — rules B1 to B5. This task must not change any of them except as stated in
  INS-6, which needs the owner's go (D1).

## 3. Behaviour

### 3.1 Enter
- Toolbar button "İncele" / "Inspect" in the item toolbar (`SelectionToolbar`, `three/PlacedItemMesh.tsx:311`), next
  to rotate. Icon: eye. `aria-pressed` reflects the state. It is also shown for locked modular members (view only).
- Phone: double-tap on the selected item (two one-finger taps on the same selected item within 300 ms and 10 px,
  each lifting before the drag slop). It must not move the item, run a snap or zoom the page.
- Desktop: double-click on the selected item, or the `F` key while an item is selected and focus is not in an input.
- From `TOP_DOWN`, `ELEVATION` or `FLOOR_PLAN` the camera switches to `ORBIT` for the duration; the previous mode is
  restored on exit. Not available in `WALKTHROUGH` (the button is hidden there).

### 3.2 In inspect mode
- The camera flies to frame the item (existing transition; instant when `prefers-reduced-motion`). The orbit target
  is the centre of the item's world bounding box.
- Phone: one finger anywhere on the canvas orbits around the item. A pinch zooms within the item limits (3.5). Pan is off.
- Desktop: left-drag orbits, wheel or two-finger trackpad scroll zooms, right/middle-drag pan is off.
- Keyboard: ←/→ azimuth 15°, ↑/↓ polar 10°, `+`/`-` zoom one step, Esc exits.
- No select, drag, hover-select or surface pick on the canvas (D2). The item toolbar stays. Rotate 15°, variant,
  material and replace work, and the camera target follows the item if its box changes. Duplicate, delete and the
  dimensions fields stay too. Delete exits (3.4).
- A × pill at the top centre, "İncelemeden çık" / "Exit inspect", min 44×44 px hit area, in a safe area.
- A W×D×H label (cm, from the item's world box) under the pill.
- A polite live region announces "İnceleme: <ürün adı>" on enter and "İnceleme kapandı" on exit.

### 3.3 Exit (D3)
× pill, Esc, the app's back (`host/back`), or optionally browser back. The camera eases back to the exact
pre-inspect pose and camera mode (instant with reduced motion). A tap on empty space does nothing in inspect mode.

### 3.4 Automatic exit
The inspected item is removed (delete, undo, redo, remote update, design switch); the selection moves to another
item; the camera mode changes; walkthrough, the modular configurator or the lighting sheet opens. The variant,
material, dimensions and catalogue-replace sheets do not exit.

### 3.5 Camera math (pure, INS-1)
- `box` = the world `Box3` of the rendered item group (rotation and scale included), `c` = its centre, `r` =
  `|size| / 2`.
- Effective half angle `a = min(vfov, hfov) / 2`. Start distance `d0 = 1.25 · r / sin(a)`.
- Zoom limits: `min = max(1.1 · r, 0.25 m)`, `max = min(3 · d0, 1.5 · roomSpan)`, and `max >= d0`. The rig's
  `MIN_DISTANCE` (1.2 m, `CameraRig.tsx:30`) does not apply while inspecting.
- Near plane: `clamp(0.05 · (d − r), 0.01, 0.1)` while inspecting. It is updated when the distance changes and
  restored on exit.
- Start azimuth = the current camera azimuth around `c`. Start polar 60°. A wall item starts on its wall normal. A
  corner item (two walls within 0.3 m of its box) starts on the bisector into the room.
- Polar / azimuth limits by anchor:
  - floor and surface items: polar 15° to 85°; camera `y >= 0.05 m`;
  - ceiling items: polar 95° to 165° (looking up);
  - wall items: polar 20° to 160°, azimuth within ±80° of the wall's inward normal.
- Walls and ceiling: cut-away, not collision. A wall fades when the segment camera→`c` crosses its plane inside the
  wall's extent. The ceiling slab is hidden for ceiling items and whenever the camera is above `ceilingHeight`.
- Restore: the existing transition to `returnPose`. Stop the damping glide first, as `frame()` does today
  (`CameraRig.tsx:256`).

### 3.6 Visual treatment (INS-4)
- The inspected item is fully opaque, with a subtle outline or the existing selection highlight.
- Occluders are other items whose world box is hit by any of 5 rays from the camera: one to `c` and four to the box
  corners projected towards the camera. They fade to 0.15 opacity with `depthWrite` off and do not cast shadows.
  The test is recomputed only when the camera moves. It uses box tests, not mesh raycasts.
- All other items: 0.6 opacity is optional. Decide during INS-4 on the phone; default is no dim.
- Item materials are already cloned per instance (`PlacedItemMesh.tsx:~897`), so fading one chair must not fade an
  identical one. Set `transparent` on the faded materials once on enter (no per-frame `needsUpdate`) and restore
  every material property on exit.

## 4. Steps

Each step has its own commit, an architect review of this spec before INS-1, and code and web reviewers after each
step.

### INS-1: camera math module
- Scope: pure functions (no React, no store) for 3.5. They cover the fit distance, zoom limits, near plane, start
  pose (azimuth carry-over, wall normal, corner bisector), clamps by anchor and the segment-versus-wall-quad cut-away
  test.
- Files: new `apps/web/src/editor/three/inspectCamera.ts`, `inspectCamera.test.ts`.
- Acceptance: for a cushion 0.45×0.45×0.15 m, a dining chair, a wardrobe 2.0×0.6×2.4 m in a 3×3×2.6 m room, a
  ceiling spot, a wall shelf and a corner armchair:
  - at the start pose the item's projected box fills 45–65 % of the shorter screen side (portrait 390×844 and
    desktop 1440×900);
  - the camera is never below the floor;
  - limits hold at both clamp ends;
  - the cut-away test returns exactly the walls between the camera and the item.
- Tests: Vitest table tests for each case above.

### INS-2: store state and transitions
- Scope: `inspect: { itemId, returnPose, returnMode } | null`, `enterInspect(itemId)`, `exitInspect()`. Add the auto-exit
  rules of 3.4 to the actions that cause them, and list both actions in `VIEWER_ACTIONS` (`editor.store.ts:2772`).
  `returnPose` is filled by CameraRig on enter (as `modularCameraPose` is). Never sets `dirty`, never adds an undo
  entry, never persisted or autosaved.
- Files: `apps/web/src/editor/editor.store.ts`, a store test file next to the existing store tests.
- Acceptance: enter → exit restores `returnMode`. Every auto-exit trigger in 3.4 clears `inspect`. `dirty` and the
  undo stack are unchanged across enter and exit. A viewer (read-only) can inspect.
- Tests: Vitest store unit tests, one per trigger.

### INS-3: CameraRig inspect mode
- Scope: in `CameraRig.tsx`, on enter save the live pose, switch the mode to ORBIT if needed and fly to the INS-1
  start pose. While inspecting:
  - the OrbitControls target is `c`, pan is off and the zoom and polar limits are INS-1's;
  - wall-item azimuth is clamped in `onChange`;
  - the near plane follows the distance;
  - `clampOrbitTarget` is not applied;
  - the target follows `c` when the item's box changes (rotate, variant, replace).
  On exit, stop the damping glide and fly back to `returnPose`. In `PlacedItemMesh.tsx`, while `inspect` is set, item
  pointer handlers do not select, hover or drag (D2). `RoomShell` and surface picking ignore taps (D3).
- Files: `three/CameraRig.tsx`, `three/PlacedItemMesh.tsx`, `three/RoomShell.tsx`, `three/SurfacePicker.tsx` (guard only).
- Acceptance: the pose after exit equals the pre-inspect pose to 1e-3 m and 1e-3 rad. A swipe on the item in inspect
  mode never changes its position. A tap on empty space neither exits nor deselects. Reduced motion gives instant
  cuts both ways.
- Tests: Vitest UI tests (r3f test renderer) for pose save/restore, limits and the drag guard.

### INS-4: visual treatment
- Scope: 3.6, and the segment-based wall cut-away while inspecting (the direction-based fade in `RoomShell.tsx`
  resumes on exit), ceiling hide, the W×D×H label.
- Files: `three/RoomShell.tsx`, `three/PlacedItemMesh.tsx` (per-instance fade), new
  `three/inspectOcclusion.ts` + test, label component under `apps/web/src/editor/`.
- Acceptance:
  - of two identical chairs, only the one between the camera and the item fades;
  - after exit every material has its original `opacity`, `transparent`, `depthWrite` and shadow flags;
  - no `material.needsUpdate` while orbiting (spy);
  - an item in a corner or against a wall stays visible from every allowed angle.
- Tests: Vitest for the occluder selection, plus a UI test of fade and restore.

### INS-5: entry points, exit, accessibility, WebView (needs #104 merged)
- Scope:
  - the "İncele" toolbar button and the × pill;
  - the double-tap on the selected item, as a pure `doubleTap` effect added to
    `three/touchArbitration.ts`: two `endPending` lifts on the same item within 300 ms / 10 px, with no change to B1
    to B5;
  - double-click and `F` on desktop; the Esc/arrow/`+`/`-` keys;
  - the live region;
  - a one-time coach mark on the first item selection on touch ("Ürünü her açıdan görmek için İncele'ye dokun ya da
    çift dokun"), stored in `localStorage` inside try/catch;
  - i18n keys in `apps/web/src/i18n/locales/en.json` and the Turkish locale;
  - `host/back`: in `apps/web/src/embed/EmbedHost.tsx:73-90` add `else if (store.inspect) store.exitInspect()` after
    the open-sheet branch and before walkthrough. No app change is needed: `apps/mobile/src/app/editor/[designId].tsx:91-98`
    already sends `host/back`.
  - Optional, only if the router allows it cleanly: a history entry on enter so browser back exits inspect. Report
    if skipped.
- Files: `three/PlacedItemMesh.tsx` (toolbar), `three/touchArbitration.ts` + test, `EditorShell.tsx` or a new
  `chrome/InspectPill.tsx`, `embed/EmbedHost.tsx`, locales.
- Acceptance:
  - each entry path enters inspect;
  - the double-tap leaves the item position unchanged, does not zoom the page and does not trigger on an
    unselected item, where the first tap only selects;
  - every #104 arbitration unit and e2e test still passes unchanged;
  - Android back closes an open sheet first, then inspect, then leaves;
  - the pill and button are reachable by keyboard and have accessible names.
- Tests: Vitest for `doubleTap` and the key handling. Playwright mobile (Chromium phone emulation and WebKit iPhone):
  - tap a chair, then tap İncele: the camera target equals the item centre (test hook) and a screenshot is taken;
  - a one-finger swipe changes the azimuth and leaves the chair position unchanged;
  - a pinch is clamped at the min and max distance;
  - × restores the pose;
  - a tap on empty space in inspect does not exit;
  - a double-tap on the selected chair enters inspect;
  - screenshots of a cushion, a wardrobe and a corner item.

  Playwright desktop: double-click, `F`, Esc, the wheel. Use the e2e ports from AGENTS.md.

### INS-6: peek while dragging (only after the owner confirms, D1)
- Scope: during an active one-finger item drag, a second finger on the canvas pauses the drag instead of #104 B3's
  abort. A pause needs the drag active ≥ 250 ms and moved ≥ 24 px, and the second finger's pointerdown target must
  be the canvas; otherwise B3 runs unchanged.
  - While paused, the item freezes at its current position and the second finger orbits around it with the INS-1
    clamps.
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
- Tiny items: the near plane and the 0.25 m floor (INS-1).
- Huge items: the camera may leave the room; the cut-away handles it.
- Stacked items (a cushion on a sofa): only the selected item is inspected; the support fades only if it occludes.
- Items in cabinets or niches: the carcass fades as an occluder. Recessed and in-wall items use the wall clamp.
- Fingers resting on the toolbar or a sheet are DOM chrome. They never count towards an inspect orbit or a peek;
  check the pointerdown target.
- iOS app: check that the stack's edge swipe-back does not fire during an orbit that starts near the left edge; if
  it does, disable it on the editor screen (`apps/mobile/src/app/editor/[designId].tsx`) in INS-5.
- A remote or undo removal of the item while inspecting triggers the auto-exit (3.4).

## 6. Real-device checklist (owner)
iPhone Safari and the app WebView on iOS, plus one mid-range Android (browser and app):
- the double-tap does not zoom the page;
- the orbit stays smooth with a corner item and about 30 items;
- Android back exits inspect;
- the iOS edge swipe does not leave the editor;
- with reduced motion on, transitions are cuts;
- landscape layout of the pill and label;
- INS-6 after confirmation: one-handed and two-handed peek comfort.

## 7. Risks
- Material restore after a fade (INS-4) is the most likely regression. Cover every flag in tests.
- Double-tap timing adds up to 300 ms of ambiguity after a tap on the selected item; nothing waits on it, because a
  single tap on the selected item already does nothing (#104 B2).
- INS-6 changes an approved #104 rule. It is gated on the owner (D1) and keeps B3 for fast pinches.
