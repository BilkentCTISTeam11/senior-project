# M8-12c — Drag scanned items in the 3D editor

Status: open (architect-reviewed; owner decisions 2026-10-17). Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

**Read first:** [M8-12-captured-edits.md](M8-12-captured-edits.md) (owner decision 2: v1 moves with nudges and rotate,
3D drag is M8-12c), its review fixes (picking rules: placed items, openings and handles win; orbit does not select),
and [M8-13-proxy-templates.md](M8-13-proxy-templates.md) (the named picking box on raycast layer 2 is the only ray
target of a scan).

**Rules:** web only (the phone uses the same editor in its WebView); no new dependencies; no API, schema or mobile
change; never start servers; no browser e2e; vitest/jsdom only; `/tmp/keyif-m8-12c-*`; do not edit `M8-qa-status.md`;
do not commit.

## Today (verified)
- `capturedEdits[].move = { dx, dz, dRotationY }`, world-frame deltas from the scanned pose (M8-12). The store has
  `nudgeCaptured(id, dx, dz)` and a rotate action; every change goes through `commit` (one undo entry).
- `capturedPermissions(object).move` allows moving only FLOOR `item`/`fixture` roles (`capturedEdits.ts` ≈ 11).
- Items drag with `Draggable` (`PlacedItemMesh.tsx` ≈ 773–971): pointerdown selects and records a floor-plane grab
  offset, `setPointerCapture`, `setDragging(true)`; pointermove intersects the plane and calls `moveItem` with
  `{ transient: true }`; pointerup calls `setDragging(false)`, which pushes one undo entry (`dragStartScene`) and runs
  full validation (`editor.store.ts` ≈ 568–582). A Viewport safety net clears a stuck drag.
- Scans are picked through the named box (`CapturedObjectsMesh.tsx`, `capturedPicking.ts`); a click after more than
  `CLICK_SLOP_PX` of travel does not select.

## Design
1. **Store:** `moveCapturedTo(id, x, z, options?: { transient?: boolean })` sets `move.dx/dz` so the effective centre
   is (x, z) after clamping the footprint into the floor polygon (`clampFootprintToPolygon`, the same helper as the
   M8-12 FLOOR replace). Rounded to mm. Ignored unless `capturedPermissions(object).move`.
2. **Drag on the picking box** (`CapturedObjectsMesh.tsx`):
   - pointerdown (button 0, `editable && !wallPick`, and `capturedPickAllowed`, so items and handles still win):
     select the scan, record the floor-plane grab offset at the object's `position.y`, capture the pointer. The drag
     only **starts** after `CLICK_SLOP_PX` of travel; below that it stays a click (selection) and an orbit gesture
     that starts on a box still orbits (camera controls are disabled only once the drag has started, as for items).
   - pointermove: `moveCapturedTo(..., { transient: true })` with `setDragging(true)` on the first move.
   - pointerup / pointercancel: `setDragging(false)` → one undo entry and full validation.
   - Escape during a drag restores the start scene (same as items, if items support it; otherwise not in scope).
   - Not in WALKTHROUGH or FLOOR_PLAN modes; not for WALL/CEILING scans or structure/opening/surface roles.
3. **No snapping** to walls or items in v1; y stays the scanned y (M8-12 rule).
4. **Cursor:** `grab` on hover over a movable scan, `grabbing` while dragging (the shared `CursorController`).

## Tests (vitest/jsdom)
- `moveCapturedTo`: delta from the scanned pose, clamp into a rectangular and an L-shaped room, mm rounding,
  permission gate, transient vs final commit (exactly one undo entry for a drag; redo restores it).
- Drag component: below-slop click selects without moving; above-slop drag moves; pointerdown on a box with a placed
  item in front still drags the item; WALL/structure scans do not drag; walkthrough/plan modes do not drag; the
  safety net ends a stuck drag; touch path defers validation until release.
- Undo after a drag returns the scan to its pre-drag pose; Reset clears the move.

## Verify
Web typecheck, lint, unit tests; scene-engine tests if touched; mobile typecheck/jest only if shared packages change.
Write `docs/tasks/mobile/M8-12c-verification.md` with browser and phone (WebView) steps: drag a scanned sofa, check it
stays inside the room, undo/redo, orbit starting on a scan, an item standing inside a scan box still drags.

## Architect review (must follow; overrides anything above)
1. **Corrections.** Items have no slop rule: `Draggable` (`PlacedItemMesh.tsx` ≈ 773–987) captures the pointer and calls
   `setDragging(true)` on pointerdown (≈ 844–845), and `dragging` disables the camera (`CameraRig.tsx` ≈ 345). `moveItem`
   derives `transient` from `get().dragging` (`editor.store.ts` ≈ 799) and clamps itself (≈ 770–783). `commit` ≈ 584–606
   (touch defers validation ≈ 590–593); `setDragging` ≈ 568–582. `nudgeCaptured` (≈ 445–464) and `setCapturedRotation`
   (≈ 435–444) do not clamp. The picking box has only over/out/click handlers (`CapturedObjectsMesh.tsx` ≈ 88–125);
   `cursorFor` returns `pointer` for a hovered scan (`cursors.ts` ≈ 54). Escape never cancels a drag; with no panel open it
   clears the selection (`EditorPage.tsx` ≈ 162–168).
2. **Gesture: select first, then drag** (replaces the slop rule, which contradicts "orbit still orbits"). Pointerdown on
   an **already selected** scan that passes `capturedPermissions(raw).move` and `capturedPickAllowed` behaves like an
   item (stopPropagation, pointer capture, `setDragging(true)` at once). On an unselected scan pointerdown does nothing,
   so it orbits or clicks as today (click selects through `capturedPickAllowed`, `capturedPicking.ts` ≈ 12–31).
3. **Reuse without a refactor:** extract only the pointer → NDC → `raycaster.setFromCamera` block (≈ 857–862) into an
   exported `pointerRay(e, gl, camera, raycaster)` used by `Draggable` and a new `useCapturedDrag(object)`; copy the
   safety-net guard (≈ 852–856) and the release pattern (≈ 947–953) (`PointerCaptureSafetyNet`, `Viewport.tsx` ≈ 26–42);
   track the `pointerId` and ignore other pointers.
4. **Plane:** one horizontal plane at the effective `position.y` with a grab offset; no raised-plane switching (scan y
   never changes). A scan dragged off a platform floats: the accepted v1 limit, stated in the verification doc.
5. **Structures:** no blocking and no new warning (parity with nudges); `CAPTURED_OVERLAP` on items keeps working.
6. **One clamp for every move path:** a pure `clampCapturedMove(room, raw, move)` in `capturedEdits.ts` (footprint at
   `raw.position + (dx, dz)`, raw width/depth, `rotationY = raw.rotationY + dRotationY`, `clampFootprintToPolygon`
   (`geometry.ts` ≈ 283), then `dx/dz = round_mm(cx − raw.x)`). Deltas always from the raw object. `moveCapturedTo`,
   `nudgeCaptured` **and** `setCapturedRotation` use it. ≤ 0.5 mm overshoot after rounding is accepted; a scan that already
   pokes through a wall snaps inside on its first move (tested).
7. **Undo:** one entry from `setDragging(false)` when the scene changed; a press without movement adds none;
   `moveCapturedTo` commits with `{ transient: get().dragging }`; undo/redo keep `selectedCapturedId` (≈ 1110–1145).
8. **Performance:** memoise the template pick per object (id/category/size) so a drag does not re-run
   `pickProxyTemplate` for every object (`CapturedObjectsMesh.tsx` ≈ 39–45); unchanged objects keep their references.
9. **Cursor:** a new `hoveredCapturedMovable` flag (hovered, selected, movable) → `move` (item parity); `grabbing` while
   dragging; update `cursors.test.ts`.
10. **Modes:** `editable` already excludes FLOOR_PLAN, WALKTHROUGH, wallPick (`Viewport.tsx` ≈ 85); TOP_DOWN works through
    `setFromCamera` (browser steps); no drag in `FloorPlanView`.
11. **Escape:** cancel is out of scope (as for items); Escape while `dragging` does nothing (no mid-drag deselect).
12. **Keyboard/a11y:** nothing new; arrow nudges stay the accessible path, now clamped.
13. **Tests:** `clampCapturedMove` (rectangle, L-shape, rotated footprint, rotate that pushes out, nudge into a wall, a
    scan starting outside); unselected scan does not drag and leaves the camera on, selected does; a second pointerId is
    ignored; the safety net ends the local drag; WALL/CEILING and structure roles do not drag; Escape during a drag keeps
    the selection; unchanged objects keep references during a transient move; handlers driven through
    `CapturedObjectProxyView` with fake events (as `CapturedObjectsMesh.test.tsx`).

## Owner decisions after the review (2026-10-17; override anything above)
1. **Select first, then drag** for scans (architect item 2).
2. **Escape cancels a drag** (restores the start position, items and scans) is a separate later task (a shared
   `cancelDrag()`), not M8-12c.
