# M8-12c — Captured drag verification

Implemented on `feature/mobile-m8` in this worktree, 2026-10-17. The Architect review and final Owner decisions in
`M8-12c-captured-drag.md` take precedence: **select first, then drag**; Escape does not cancel a drag.

## Implemented behavior

- Only an already selected, movable raw FLOOR item/fixture starts dragging on primary pointerdown. Unselected scans
  retain click selection and orbit/pan behavior. The named picking box remains the only scan ray target on layer 2;
  placed items, openings and handles retain priority, including when inside/behind the box.
- `useCapturedDrag` captures one pointer immediately, freezes a horizontal plane at the pressed hit point's y,
  preserves the grab offset, and rebuilds move rays using the shared `pointerRay` helper also used by placed items.
  Other pointer ids cannot move or release the scan, including through the viewport safety net.
- Drag moves use transient commits while `dragging`; pointerup/cancel or the window safety net ends a changed drag
  with one undo entry and full validation. A press without movement or a drag ending at its start adds no entry.
  Touch validation stays deferred until release. Undo/redo retain the captured selection; Reset removes its overrides.
- `clampCapturedMove` clamps the raw width/depth at the effective yaw into the floor polygon and rounds world-frame
  dx/dz to mm. Absolute moves, nudges and rotation all use it. A scan initially crossing a wall snaps inside on its
  first move. Up to 0.5 mm boundary overshoot from rounding is accepted by the spec.
- The shared cursor is `move` over a selected movable scan, `pointer` over another selectable scan, and `grabbing`
  during a drag. All editor keyboard shortcuts pause during an active item or scan drag; after release, ordinary
  Escape deselection and editing shortcuts still work.
- Proxy-template picks are memoized per scan kind/anchor/size and template list, independent of pose/color. The web
  effective-object selector preserves unaffected object references, including previously edited objects.

Accepted v1 limits: y never changes, so a scan dragged off a platform floats at its scanned height. There is no wall
or item snapping, structure blocking or new structure warning. Existing placed-item `CAPTURED_OVERLAP` warnings
continue to follow the effective scan pose. FLOOR_PLAN, WALKTHROUGH, wall-pick mode, WALL/CEILING anchors and
structure/opening/surface roles do not gain scan dragging. When idle, arrow-key nudges remain available and are now clamped.

## Required checks

Initial implementation results follow; the final review rerun is recorded under **Review fixes** below.

| Check | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/web typecheck` | PASS, exit 0 | `/tmp/keyif-m8-12c-web-typecheck.log` |
| `pnpm exec eslint apps/web --max-warnings 0` | PASS, exit 0 | `/tmp/keyif-m8-12c-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS, exit 0: 39 files, 338 passed, 1 existing skip | `/tmp/keyif-m8-12c-web-unit.log` |
| `git diff --check` | PASS, exit 0 | `/tmp/keyif-m8-12c-diff-check.log` |
| Scene-engine tests, if touched | Not applicable: no scene-engine changes | — |
| Mobile typecheck/Jest, if shared packages changed | Not applicable: no shared-package changes | — |

New/extended Vitest coverage includes rectangle/L-room clamps, rotated footprints, rotation and nudges against a
wall, scans starting outside, finite-input/permission gates, mm deltas, transient/final history, undo/redo, Reset,
reference stability, template-pick reuse and overlap validation. jsdom tests drive `CapturedObjectProxyView` handlers
with fake events and real Three.js camera/ray geometry: unselected orbit/click, immediate selected drag, protected
intersections, forbidden anchors/roles/modes, wall picking, second pointers, pointercancel, the actual viewport
window safety net, no-movement release, touch validation and TOP_DOWN grab offsets. A rendered `EditorPage` test
exercises its real Escape listener for both scan and item selections. Cursor decisions have regression coverage.

The full web suite reports the existing Three.js CommonJS deprecation warning. Its existing real RoomPlan facing
test in `capturedNormalization.test.ts` remains skipped because the fixture manifest is empty; this task did not
add a real scan fixture. All required web checks passed after correcting test setup/type issues during development.

Only web source/tests and this report changed. No dependencies were added, no install ran, no API/schema/mobile or
shared-package files changed, no server or browser e2e ran, `M8-qa-status.md` was not edited, and no commit was made.

## Browser steps — pending manual verification

Use an environment serving **this worktree's changes** through the owner's normal workflow, with an existing
captured room/design containing a FLOOR sofa. These steps have not been executed here.

1. Clear selection. Press and move from the unselected sofa: the camera should orbit/pan and the sofa should remain
   unselected and unmoved. A simple click should select it without moving it.
2. Hover the selected sofa (`move` cursor), then press and drag it (`grabbing`). The camera should stop orbiting
   during the drag, the grab point should remain under the pointer, and the scan should keep its y and yaw. Release
   and check camera interaction resumes.
3. Drag toward every edge and corner of a rectangular room, then an L-shaped room. The rotated footprint should
   stay inside within mm rounding tolerance. Check toolbar rotation, arrow nudges and Shift+arrow nudges near walls;
   they should also clamp. If a scan already crosses a wall, its first move should bring it inside.
4. Drag through several positions and release. One Undo should restore the pre-drag pose; one Redo should restore
   the final pose, retaining selection. Press/release without moving and confirm no extra undo entry. Reset should
   restore the raw scan pose and be undoable.
5. Place a catalogue item inside/in front of the scan box, select the scan, and drag from the item. The item should
   drag while the scan stays put. Repeat with an opening and an editor handle to check their priority.
6. Switch to TOP_DOWN and repeat selection, dragging, clamping and undo/redo with the orthographic camera. In
   FLOOR_PLAN and WALKTHROUGH, scans should not drag. WALL/CEILING and structure/opening/surface scans should not
   drag in any view; wall picking should retain control.
7. During a drag, press Escape: it should not restore the start pose or deselect. Release first, then Escape with
   no panel/menu open should deselect. Drag beyond the canvas and release, then re-enter: selection, camera and
   subsequent drags should work without a stuck capture.
8. If an elevated scan is available, drag it off its platform: it should retain its scanned y (accepted floating
   limit). Moving through a structure should not be blocked or gain a new warning; overlapping a placed item
   should retain its existing `CAPTURED_OVERLAP` warning.

## Phone / WebView steps — pending manual verification

Use the phone's existing editor WebView pointed at an environment containing these web changes; no native app
change is required. These steps have not been executed here.

1. Starting with no selection, drag from the sofa to orbit/pan; lift, then tap once to select. Start a new one-finger
   drag from the selected sofa. Confirm smooth movement, a steady camera, preserved grab offset and fixed y.
2. Drag against room boundaries, release, then use Undo/Redo and Reset. Confirm one undo entry per completed drag
   and that touch interaction remains responsive; validation should settle on release.
3. While one finger owns the drag, add/move/lift a second finger. It should neither move the scan independently nor
   end the first finger's drag. Lift/cancel the owning finger, then verify subsequent orbit/selection/drag works.
4. Repeat TOP_DOWN and the catalogue-item-inside-scan test. Confirm FLOOR_PLAN/WALKTHROUGH and nonmovable scans stay
   protected. Check the existing nudge controls remain usable near walls.

## Not verified

Actual browser/WebGL rendering, R3F/native pointer-capture delivery, real OrbitControls gestures, real multitouch,
phone/WebView performance and device cancellation are pending the manual steps above. jsdom verifies handlers,
store behavior and camera math; it does not establish device interaction or visual correctness. The existing real
RoomPlan fixture test remains skipped as described above.

## Review fixes

Applied all six items in `M8-12c-review-fixes.md` to the uncommitted work on `feature/mobile-m8`, 2026-10-17.

| Item | Change and regression coverage |
| --- | --- |
| 1. Pressed scan owns the drag | Pointerdown requires the frontmost intersection object to equal `event.eventObject`. A two-scan fake-event test proves pressing an unselected front scan leaves the selected rear scan unmoved and does not capture or stop the event. |
| 2. No keyboard edits during a drag | The page key handler returns for every key while dragging, and the captured-key router has its own guard. Rendered page tests exercise R, arrows, Delete/Backspace, Ctrl/Cmd+Z, redo and Escape with actual item/scan state, available undo/redo, and exactly one history entry on release. Direct-router tests also check no mutation or default prevention. |
| 3. Second pointer cannot hijack/end the drag | `Draggable` stops propagation and returns before selecting/capturing when another drag is active. It records and checks the owning pointer on moves/releases. `setDragging(false, pointerId)` rejects mismatched known owners, and scan/item releases plus the viewport safety net pass the pointer id. Tests drive real scan and placed-item handlers together: a second pointer on an item cannot select/move it or end the scan drag; a placed-item drag also ignores a second pointer. |
| 4. Plane at hit height | The scan's fixed horizontal plane passes through the pressed hit point, retaining the x/z grab offset and leaving scanned y unchanged. An oblique perspective test projects world points through a real camera and verifies an off-centre upper grab follows the pointer. |
| 5. No history for a return to start | Drag completion compares scene content, with captured edits sorted by id for comparison because updating an edit can reorder the array; an empty edit array compares as absent. Raw (including a loaded empty array), coloured and already-moved scan return trips, plus an item return trip, add no undo entry and retain redo history. The comparison does not mutate either scene. |
| 6. Additional regressions | A selector test drives a drag, Undo and Redo and checks stable references for unaffected edited/raw scans. `Draggable` WALL tests preserve front-face movement, along-wall grab offset and adjustable/fixed height behavior. CEILING tests preserve floor-ray projection and distinguish fixed fixtures following a dropped ceiling from adjustable fixtures retaining their height. Move events deliberately carry stale R3F rays, so these tests exercise `pointerRay` reconstruction. |

Final review checks:

| Check | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/web typecheck` | PASS, exit 0 | `/tmp/keyif-m8-12c-review-web-typecheck.log` |
| `pnpm exec eslint apps/web --max-warnings 0` | PASS, exit 0 | `/tmp/keyif-m8-12c-review-web-lint.log` |
| `pnpm --filter @keyif/web test` | PASS, exit 0: 40 files, 356 passed, 1 existing skip | `/tmp/keyif-m8-12c-review-web-unit.log` |
| `git diff --check` | PASS, exit 0 | `/tmp/keyif-m8-12c-review-diff-check.log` |

The existing real RoomPlan fixture skip and Three.js CommonJS deprecation warning remain unchanged. Shared packages,
API, schema and mobile code were not changed, so the original conditional scene-engine/mobile checks do not apply.
No install, new dependency, server, browser e2e, QA-status edit or commit occurred.

Additional browser/phone checks, **not executed here**:

1. Select a rear scan, then press an unselected scan in front of it. The rear scan must not drag; click/orbit on the
   front scan should retain the select-first interaction.
2. In an oblique perspective view, grab a selected scan near its upper edge and move it. The grabbed point should
   follow the pointer/finger while the scan keeps its original y. Repeat in TOP_DOWN.
3. While dragging a scan and then a placed item, try R, arrows, Delete/Backspace, Undo/Redo and Escape. No editor key
   should change selection or scene during the drag. Release should add only the drag's one undo entry. A drag
   returned to precisely its starting stored pose should add no entry and preserve available Redo.
4. On the phone, keep one finger dragging a scan while pressing/moving/lifting another finger over a placed item.
   The item must remain unchanged and the first finger must keep control of the scan until it releases. Repeat
   with an owning placed-item drag.
5. Drag a WALL item along its wall from an off-centre grab, checking offset and height. Drag a CEILING item by aiming
   at the floor; check a fixed spot follows a dropped ceiling while an adjustable hanging fixture retains its
   chosen height. Undo/Redo should restore each completed drag in one step.

Real browser/WebGL rendering, native pointer-capture routing, touch/OrbitControls behavior and phone/WebView
performance remain pending manual QA. The automated evidence above is Vitest/jsdom only.
