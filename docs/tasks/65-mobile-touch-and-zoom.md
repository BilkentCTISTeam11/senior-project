# Task 65: phone editor, page zoom lock and touch arbitration

Owner, 2026-11-10: "bu gestureların ve tıklamaların gözden geçirilmesi lazım, telefonda sürekli bir zoomlama ya da
ekran kayması sıkıntılarıyla karşılaşıyorum."
Branch `feature/editor-mobile-gestures` from main f7a5a02e. Web editor and the phone app's editor WebView. No API,
schema or data change.

This task carries out the parts of `docs/tasks/catalog/CV2-13-mobile-editor-gestures.md` (2026-10-28, never built)
that cause the complaint. The owner's answers recorded there still hold: an item moves only when it is already
selected and the finger passed a small slop; page zoom is locked only inside the editor; double-tap zoom is part of
the lock; no two-finger twist. Line numbers in CV2-13 are stale; the ones below were read from main f7a5a02e (not run).

## 1. Causes found (read from code)

C1. Page pinch and double-tap zoom on everything except the canvas: `apps/web/index.html:5` has no scale limit; only
    the canvas wrapper (`three/Viewport.tsx:279`) is `touch-none`; no `gesturestart` handling; the 2D plan SVG
    (`FloorPlanView.tsx:68`) has no touch handling. The editor root is `fixed inset-0`, so after a page zoom the HUD
    is partly off screen and nothing restores it.
C2. iOS zooms the page when an input under 16 px is focused: `components/ui/Field.tsx:15` (15 px; Dimensions,
    Structures, Style, AI sheets), `CatalogSheet.tsx:423`, `SurfaceCatalog.tsx:258`, `EditorMenu.tsx:18`,
    `ShareDialog.tsx:173,221`, `CapturedObjectToolbar.tsx:203`, `CapturedRetypeSheet.tsx:27` (14 px).
C3. A finger on any item starts a drag at pointerdown (`three/PlacedItemMesh.tsx:1480-1535`): no slop, no "already
    selected". The camera is disabled while dragging (`CameraRig.tsx:465`), so an orbit or pinch that starts on
    furniture moves the furniture instead. Every lift re-settles a floor item with `snap: true` (`:1650`), so a plain
    tap can shift an item to a wall.
C4. A second finger that lands on an unlocked item during an orbit or pinch selects it and starts a drag; the camera
    freezes mid-gesture (`isMultiTouchGesture()` is checked for locked modules only, `:1487`).
C5. Two fingers zoom toward the orbit target, not the pinch centre (`CameraRig.tsx:494`, no `zoomToCursor`), so a
    pinch also slides the view.
C6. No `overscroll-behavior` on html/body (pull-to-refresh and rubber-band in phone browsers); no `user-select` or
    callout rules; the WebView leaves `textInteractionEnabled`, `allowsLinkPreview`, `dataDetectorTypes` at defaults
    (`apps/mobile/src/app/editor/[designId].tsx:107-130`).

## 2. Part A: lock the page (one commit)

A1. `apps/web/src/editor/useEditorGestureLock.ts`, mounted once by the editor page, everything restored on unmount:
    - viewport meta gets `minimum-scale=1, maximum-scale=1, user-scalable=no` (honoured by WKWebView and Android);
    - non-passive `gesturestart` / `gesturechange` / `gestureend` listeners on `document` that `preventDefault()`
      (iOS Safari ignores the meta);
    - `visualViewport` `resize`/`scroll` guard: when `scale > 1.01` and no text field is focused, re-assert the meta
      (remove and re-add the scale limits) so a stuck zoom heals; when a text field loses focus and the visual
      viewport is offset (`offsetTop`/`offsetLeft` > 1 px) with scale 1, `window.scrollTo(0, 0)`;
    - `html` and `body`: `overscroll-behavior: none; overflow: hidden` while mounted.
A2. Editor root (`EditorShell.tsx` root div): `touch-action: pan-x pan-y` (blocks pinch and double-tap zoom, keeps
    sheet scrolling; not `manipulation`, not `none`), `user-select: none`, `-webkit-touch-callout: none`,
    `-webkit-tap-highlight-color: transparent`. Inside it `input, textarea, select, [contenteditable]` keep
    `user-select: text`. The plan SVG gets `touch-none`.
A3. Inputs inside the editor are at least 16 px on touch devices: one CSS rule scoped to the editor root under
    `@media (pointer: coarse)` (`font-size: max(16px, 1em)` on `input, textarea, select`), so desktop density does
    not change. List the affected inputs in the report with a phone screenshot of the two densest sheets.
A4. WebView (`[designId].tsx`): `textInteractionEnabled={false}`, `allowsLinkPreview={false}`,
    `dataDetectorTypes="none"`, `setSupportZoom={false}` (Android). Check that typing in the catalogue search and a
    number field still works with `textInteractionEnabled={false}`; if the library blocks input focus with it, leave
    it out and say so.
A5. Tests: unit test of the hook (meta set and restored, listeners added and removed, heal path, html/body styles);
    Playwright mobile: computed `touch-action` and `user-select` on the root, a HUD button and a sheet; inputs keep
    `user-select: text` and compute to 16 px or more; the viewport meta is restored after leaving the editor; a
    sheet still scrolls with a touch drag.

## 3. Part B: touch arbitration (one commit)

Applies to `pointerType === 'touch'` only. Mouse and pen keep today's behaviour exactly.

B1. Finger down on an item that is NOT selected: no selection and no drag at pointerdown; the camera keeps the
    gesture (generalise the existing locked-module path: `lockedTap` + `holdOrbitWhileDown`, `PlacedItemMesh.tsx:1487`).
    If it lifts as a one-finger tap (within `TAP_SLOP_PX`, no multi-touch during it), the item is selected.
B2. Finger down on the SELECTED item: a pending drag. The camera is held off for this pointer. The drag starts
    (`setDragging(true)`) only when the finger has moved more than 6 px; the grab offset is taken at pointerdown so
    the item does not jump when the drag starts. A lift before the slop is a tap: nothing moves and no
    `moveItem(..., {snap: true})` runs.
B3. A second finger landing while a drag is pending or active cancels it: the item returns to where the drag started
    (restore `dragStartScene`, no undo entry), `dragging` is cleared and both fingers go to the camera. A second
    finger never starts a selection or a drag (`isMultiTouchGesture()` check for every item, not only locked ones).
B4. `zoomToCursor` on the OrbitControls, so a pinch zooms about its centre. The target clamp
    (`clampOrbitTarget`) keeps applying. Check wheel zoom on desktop: if `zoomToCursor` changes the desktop feel in
    a way the camera tests or the flights depend on, enable it for touch only and say so.
B5. The same rules for the other draggable things under a finger where they share this code: structures
    (`shellPointer.ts` / structure move) and openings (`DraggableOpening.tsx`) must at least never start a drag from
    a second finger. Report what was found; do not redesign them here.
B6. Tests: unit tests of the arbitration as a pure state machine (down on unselected, down on selected, slop, tap,
    second finger before and after the drag starts, pointercancel); Playwright mobile with CDP touches: a swipe
    that starts on an unselected chair orbits the camera and does not move the chair; a tap selects it; a swipe on
    the selected chair moves it; a tap on the selected chair leaves its position unchanged; a pinch that starts on
    the selected chair zooms the camera and leaves the chair where it was; desktop mouse drag of an unselected
    chair still moves it at once.

## 4. Not in this task (stay in CV2-13 / ClickUp)

Camera collision with walls and items and relative minimum distance (B2 there), HUD fade during gestures, pan and
pinch for the 2D plan (it only stops zooming the page here), landscape layout, the "recover layout" pill, part C
(haptics and the rest), the first-open camera distance on phones (z8tj1huz74).

## 5. Verification limits

Playwright here runs Chromium with phone emulation. iOS page pinch, the Safari `gesturestart` path, input focus
zoom and WKWebView props cannot be shown there. The owner allowed a local Playwright WebKit download (CV2-13 owner
answers); run the Part A spec on WebKit if it installs cleanly, and list what still needs the owner's iPhone:
pinch on header, rail, sheet and plan; double-tap on the zoom buttons; focus a number field and the catalogue
search; long-press on text; the app WebView on iOS and Android.

## 6. Risks

- `user-scalable=no` is an accessibility trade-off, limited to the editor (owner decision 2026-10-28).
- `user-select: none` must exempt inputs or iOS typing breaks.
- B1 changes how furniture is picked up on a phone: first tap selects, then drag. Desktop is unchanged.
- Existing phone e2e specs that drag an unselected item with touch must select first; list each changed spec.

## 7. Revision 2 (architect review 2026-11-10); overrides sections 1 to 3 where they differ

Corrections: `Field.tsx:22` is the 15 px line; the WebView block is `[designId].tsx:113-143`. The camera does receive
a pointerdown that lands on an item (r3f and OrbitControls listen on the same element; r3f `stopPropagation` is an
internal flag). It is blocked today only because `enabled={!dragging}` has already been committed.

Part A changes:
- Scope: `CapturedRetypeSheet` portals to `document.body` and `ShareDialog` is a sibling of `EditorShell`
  (`EditorPage.tsx:234`), so root-scoped CSS misses them. The hook sets `data-editor-lock` on `<html>` while mounted,
  and every rule of A2 and A3 is written against `html[data-editor-lock]` in `styles.css`. Canvas wrapper, sheet
  header, toolbar grip, sun dial and walkthrough controls keep their own `touch-none` (touch-action intersects down
  the tree).
- Inputs keep `user-select: text` with the `-webkit-` prefix too.
- Compact fields: the toolbar inputs (`PlacedItemMesh.tsx:524,598,660,735`) and `DropInput.tsx:109` are `w-10` to
  `w-12` with `text-xs`; at 16 px a 4 to 5 digit value clips. Widen them under `pointer: coarse` and include them in
  the phone screenshots.
- `setSupportZoom` does not exist in react-native-webview 13.16.1: drop it (`setBuiltInZoomControls={false}` is
  already set). Keep `textInteractionEnabled={false}`, `allowsLinkPreview={false}`, `dataDetectorTypes="none"`;
  whether `textInteractionEnabled` blocks typing cannot be tested here and goes on the owner's phone checklist.

Part B changes (now two commits: B-drag = B1 to B3 and B5; B-zoom = B4):
- The arbitration is a pure module (`three/touchArbitration.ts`) used by item, opening and structure code.
- Pending drag: its own ref (the store subscriber at `PlacedItemMesh.tsx:1471-1476` clears `dragState` whenever
  `dragging` is false), with pointer capture taken at pointerdown so a fast finger that leaves the item still
  delivers the slop move.
- `holdOrbitWhileDown` returns unless `enableRotate` is true (`:1704`); in TOP_DOWN one finger pans, so the hold
  must cover `enablePan` there.
- Second finger (B3): it may land on empty canvas, where no item handler runs. `watchTouchGesture` gains a callback
  (window capture, non-primary touch pointerdown) that cancels a pending or active drag through the existing
  `cancelDrag()` (`editor.store.ts:3612`; it restores `dragStartScene` with no undo entry). `cancelDrag()` must not
  set `dirty` when nothing changed.
- Handing over to the camera: while `enabled` is false OrbitControls ignores the second pointerdown, so after the
  cancel no pinch would start. For touch, keep the controls enabled during an item drag and switch off only
  `enableRotate` and `enablePan` for it (restored on drop or cancel), or set `controls.enabled = true` synchronously
  in the capture-phase callback before OrbitControls' own listener runs. Pick one, test it with a real two-finger
  CDP sequence.
- B4: `zoomToCursor` for touch only (flag toggled on window pointerdown by `pointerType`), so desktop wheel zoom is
  unchanged. Below about 20 degrees of tilt OrbitControls does not re-place the target and `clampOrbitTarget` may
  snap the view: test in ELEVATION and TOP_DOWN; if it snaps there, leave `zoomToCursor` off in those modes.
- B5: `DraggableOpening.tsx:65-71`, structures (`RoomShell.tsx:919-920`), `SunHandle.tsx:74-82` and
  `useCapturedDrag.ts:24-46` call `setDragging(true)` at pointerdown with no multi-touch check, and the first three
  pass no pointer id (so `PointerCaptureSafetyNet`, `Viewport.tsx:35-45`, ends the drag on any finger's lift). In
  this task: none of them starts from a second finger, all pass their pointer id, and the second-finger cancel
  applies to them. No slop or select-first change for them.
- Tests to update: `DraggableLockedTap.ui.test.tsx`; e2e `recessed-placement.spec.ts:222` (mobile touch drag of an
  unselected item needs a select first). List every changed spec in the report.
