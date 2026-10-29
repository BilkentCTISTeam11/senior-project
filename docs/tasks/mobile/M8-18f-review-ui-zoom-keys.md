# M8-18f — Review page: zoom, Mac delete key, arrow-key box navigation, Save now status

Status: deployed 2026-10-19 (see Deployment result); spec + architect fixes; rollback target review.html SHA-256 e1d70db6a920b6a3c51eaee36e4d84a0e332b0509cd58b79859107c0f6c50fcf. Requested by the owner (teammate feedback). This is a requested
UI change; it must not reintroduce the withdrawn action-feedback UI
(`M8-18c-action-feedback-fix.md`) or change anything not listed here.

## Verified facts (`ml/detector-data/src/renoda_data/review.html`, 98 lines)

- Canvas CSS (line 5): `max-width:100%; max-height:72vh`, sidebar column 370 px. Canvas
  bitmap = frame size (`paint()`, line 65). On a laptop the frame is drawn small.
- `point()` (line 67) maps pointer → image coordinates through `getBoundingClientRect()`,
  so it already works for any CSS display size.
- Keyboard handler (line 93): ignores events from INPUT/SELECT/TEXTAREA and before
  `inventory_done`; `Delete` deletes the selected box. Mac keyboards have no Delete key;
  the key labelled "delete" sends `Backspace`.
- Box list `#boxes` (line 27, 64): one button per box, `max-height:370px; overflow:auto`;
  clicking sets `selected` and calls `render()`. `paint()` highlights `selected`.
- `Save now` (line 35, 91) calls `save()`; success/failure is reported only in the
  `#saveStatus` line at the top of the page, far from the button. `Finish all review`
  reports in `#finishStatus` next to its button (line 92); `changed()` clears it.

## Required behavior

1. **Zoom.**
   - Wrap the canvas in a scroll container (`#viewport`, `overflow:auto`, max height about
     80vh, full column width). Zoom factor `z` (1 = today's fitted size; steps ×1.25,
     range 1–6). At `z > 1` the canvas CSS width/height = fitted size × `z` and the
     container scrolls (scrollbars, trackpad two-finger scroll, mouse wheel).
   - Controls next to Previous/Next: `−`, `+`, `Fit` buttons and a percentage label.
     Keys (outside form fields, like the other shortcuts): `+`/`=` zoom in, `-` zoom out,
     `0` fit.
   - Ctrl/Cmd + wheel and trackpad pinch (Chrome/Safari send `wheel` with `ctrlKey`) zoom
     around the cursor (the image point under the cursor stays under it);
     `preventDefault` only in that case (non-passive listener). Plain wheel keeps scrolling.
   - Zoom persists across frames within the page (same frame size); `Fit` resets.
   - Drawing, selecting and ignore-region drawing must give the same image coordinates at
     every zoom level (keep `point()`; verify). No change to the label font logic.
   - The canvas bitmap stays the frame size; zoom is CSS only. Do not fetch higher
     resolution images; pixels stay served by the existing `/frames/` route only.
2. **Mac delete.** `Backspace` behaves exactly like `Delete` (delete the selected box),
   same guards (not in form fields, only when a box is selected), with `preventDefault`.
   Update the shortcut help text: "Delete/Backspace".
3. **Arrow-key box navigation.** Outside form fields, after `inventory_done`:
   `ArrowDown` selects the next box in the list, `ArrowUp` the previous; with no selection,
   `ArrowDown` selects box 1 and `ArrowUp` the last box; no wrap-around at the ends; no-op
   when the frame has no boxes. `preventDefault` so the page does not scroll. The newly
   selected list button is scrolled into view inside `#boxes` only
   (`scrollIntoView({block:'nearest'})` on that button, triggered by the arrow key only —
   this is not the withdrawn automatic scrolling). When `z > 1`, also scroll `#viewport`
   minimally so the selected box is visible. Left/Right arrows are not assigned (P/N
   remain frame navigation). Mention ↑/↓ in the help text.
4. **Save now status.** Add `<p id="saveNowStatus" role="status">` next to the Save now
   button (same pattern as `#finishStatus`). On a Save now click: on success show
   "Saved. Labels and backup are on the server." (with the local time, e.g. "· 14:32");
   on failure show "Save failed. Keep this page open and retry; changes remain in this
   tab." with the existing error style. `changed()` clears it (like `#finishStatus`). Ctrl/Cmd+S
   uses the same path. Autosaves and `#saveStatus` stay unchanged. No other feedback.

## Scope and restrictions

Implementation owns only `review.html`, `tests/test_review_ui.cjs` (and
`tests/test_review_ui.py` if it drives the cjs harness), and this document's
verification section. No server code, classes, private data, dependencies, deployment,
service restarts, commits or pushes. Keep the page one self-contained file.

## Tests

Extend the synthetic DOM harness: Backspace deletes the selected box and is ignored in an
input; ArrowDown/ArrowUp selection sequence incl. empty frame and ends; zoom in/out/fit
clamps and changes canvas CSS size; `point()` returns the same image coordinates for the
same relative position at z=1 and z=3; Save now success/failure messages and clearing on
change. Run `cd ml/detector-data && UV_OFFLINE=1 uv run pytest -q` and
`node tests/test_review_ui.cjs` if standalone; `git diff --check`.

## Deployment (orchestrator, after review and owner approval)

All review services must restart to serve the new page; tokens change. Coordinate with
active labellers (save and close pages first), restart sequentially with the existing
launcher, verify numerically (services up, labels valid, served HTML sha equals repo).

## Architect review fixes (2026-10-19) — binding, override the sections above

1. **No `scrollIntoView`, no `focus()`, no window scrolling anywhere** (the M8-18c rollback
   cause). Arrow navigation adjusts `#boxes.scrollTop` directly from the new button's
   `getBoundingClientRect()` relative to `#boxes`, after `render()` rebuilt the list, and
   only when the button is outside the visible list area. At z>1 `#viewport`
   scrollLeft/scrollTop is adjusted only when the selected box is outside the visible area
   (small margin); never at z=1.
2. **Safari pinch:** handle `gesturestart`/`gesturechange`/`gestureend` on `#viewport`
   with `preventDefault`, cursor-anchored zoom by the scale ratio. Chrome/Edge/Firefox pinch
   arrives as ctrl+wheel.
3. **Continuous wheel/pinch zoom:** `z *= exp(-deltaY_px * k)` with deltaMode normalised to
   pixels, clamped to [1, 6]. Buttons/keys keep ×1.25 steps. Always `preventDefault` a
   ctrl/meta wheel over `#viewport`, even at the clamps. Listener:
   `#viewport.addEventListener('wheel', fn, {passive:false})`, not on document.
4. **Fit and sizing:** one `applyZoom()` always sets canvas `style.width`/`style.height`
   explicitly (also at z=1); remove the canvas `max-width`/`max-height` CSS.
   `fit = min(1, colW / m.width, 0.72 * innerHeight / m.height)` from `meta()` dimensions.
   `colW` comes from the parent column width (not `#viewport.clientWidth`, which scrollbars
   change). Account for the 1px canvas border (e.g. `box-sizing:border-box`). Viewport max
   height matches so that z=1 shows no scrollbars.
5. **When to recompute:** `applyZoom()` from `loadFrame()`, window `resize` (covers the
   <950px layout switch) and zoom changes; never from `paint()`; no ResizeObserver on
   `#viewport`. Across frames keep `z`, recompute fit from each frame's meta, keep the
   normalised scroll centre.
6. **Cursor anchoring** uses `getBoundingClientRect()` before and after resizing (holds
   only within scroll limits; `margin-inline:auto` shifts narrow canvases).
7. **Modifier guard:** `+ = - 0`, Backspace and the arrows act only when ctrlKey, metaKey and
   altKey are false (Shift allowed for `+`). Use `event.key`. Browser Cmd/Ctrl +/−/0 page
   zoom stays untouched. Arrows are ignored while dragging (`startPoint` set). Add
   `preventDefault` to Delete as well.
8. **Save now status:**
   - Show the result through `save().then(ok, fail)` at the Save now and Ctrl/Cmd+S call
     sites, so every rejection (HTTP, network, JSON) shows the failure text.
   - Success shows only if no change happened since the click (generation counter
     incremented in `changed()` and wherever `queueSave()` is called for a local edit).
   - `#saveNowStatus` also clears when any later save fails (any rejection of a save
     promise). Implement this without changing `save()`'s behaviour or `#saveStatus`.
   - Time text: `toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})`.
9. **Harness first:** extend `test_review_ui.cjs` to record document/element listeners,
   dispatch fake key events (`target.tagName` BODY/BUTTON/INPUT/SELECT, `key`, modifiers,
   preventDefault spy), give elements `style`, scroll properties, `clientWidth`, window
   `innerHeight`, a canvas rect derived from style size minus viewport scroll, a fetch
   failure switch (revision must not advance), and a throwing `scrollIntoView` stub.
   Required asserts: z clamps at 1 and 6; Ctrl+`+` does not zoom; Backspace ignored in
   INPUT/SELECT; arrows on an empty frame and both ends; `point()` same image coordinates at
   z=1 and z=3; Save now success then a failed autosave clears the status; a change during an
   in-flight Save now leaves no "Saved". Keep the `synthetic_review_ui_` output prefix.
10. **Verification commands:** `node ml/detector-data/tests/test_review_ui.cjs`;
    `PYTHONPATH=ml/detector-data/src:ml/detector-data/tests python3 -m unittest -v test_review_ui test_review test_class_addition`;
    pytest optional (report known `av` errors honestly); `git diff --check`.

Recorded limits: no auto-pan while dragging past the viewport edge (coordinates stay
correct and clamped); `touch-action:none` blocks two-finger touch panning on tablets
(scrollbars work). Zoom label shows "Fit" at z=1, otherwise "×1.5" etc.; disable `−`/Fit
at z=1 and `+` at z=6. Deployment adds: preserve-backups launcher, before/after label and
backup hashes, restart only after each active labeller confirms save-and-pause; rollback
target is the current HTML SHA-256.

## Implementation and verification

Implemented on 2026-10-19 in `feature/mobile-m7`, within the task's allowed files.

- Added a scrolling viewport and CSS-only zoom (1–6), stepped buttons/shortcuts,
  normalized continuous wheel zoom and Safari gesture handlers. Fit is computed from
  the column and frame metadata; resize and frame changes preserve the normalized
  viewport centre within scroll limits. Explicit cursor anchors use canvas rectangles
  before and after sizing. The column has `min-width:0` for the responsive grid.
  Fit uses the floored column bounding-rectangle width and floored fitted pixel
  dimensions before applying zoom, avoiding fit-mode overflow from rounding.
- Added guarded Delete/Backspace and up/down selection. Only arrow selection adjusts
  the box list and zoomed viewport scroll offsets directly. There are no
  `scrollIntoView`, `focus`, or window scrolling calls.
- Added Save now status shared with Ctrl/Cmd+S. A local-edit generation prevents stale
  success after edits; subsequent save rejections clear the status and error class.
  `queueSave()` only schedules saves; `changed()` and the direct local-edit callers
  explicitly advance the generation. Activity-only timer ticks leave the generation
  and Save now status intact, including during an in-flight explicit save. HTTP, network and
  JSON errors reach the explicit-save failure message. Existing save-chain, autosave
  and top-level status behavior is preserved.
- Extended the synthetic DOM harness before implementation with recorded listeners,
  clamped scroll offsets, centred canvas geometry, modifier-aware key events, failed
  and delayed saves, and forbidden scroll/focus stubs. Tests cover zoom bounds,
  delta modes, Safari scale ratios, cursor anchoring including auto margins, resize,
  unequal-aspect frame transitions, drawing/selection/regions at zoom, keyboard
  guards and selection endpoints, and explicit-save races/failures. The follow-up
  harness captures the activity interval with a fake `Date.now()` and verifies
  successful timer autosaves and ticks during an in-flight Save now; it also covers
  direct local-edit status clearing, fractional fit limits, error-class reset, and
  arrow keys after the last keyframe has been dropped.
- Architect and independent code reviews completed. The follow-up findings in
  `M8-18f-review-fixes.md` (timer status, fractional fit dimensions, empty-keyframe
  arrows, and stale error class) were resolved and independently reviewed on
  2026-10-19; no unresolved concrete findings remain.

Toolbar addendum implementation (2026-10-19):

- Added a compact, wrapping 13px toolbar immediately above `#viewport`, inside
  `#frameColumn`, with a named toolbar role and shortcut labels. Existing controls
  remain in place; only the zoom controls/label moved, preserving their IDs.
  Drop frame is last, visually separated and styled as a destructive action.
- Keyboard branches and toolbar buttons share named actions that delegate to the
  original handlers and checkbox paths. The existing form/modifier/save guards and
  privacy confirmation are preserved. No focus/blur or page scrolling calls were added.
- Toolbar disabled states synchronize in `render()`; zoom bounds still synchronize in
  `applyZoom()`. Pointer start/end/cancel also synchronize box-arrow availability so
  arrows cannot select boxes during a drag. Empty frames and no-keyframe states are covered.
- Extended the synthetic harness with disabled-button click semantics, HTML checks
  for toolbar placement/labels/unique IDs, button-versus-key action comparisons,
  Background auto-ID changes, navigation save paths, save failure feedback, and
  cancelled/accepted Drop confirmations through both keys and toolbar buttons.
- Architect review preceded implementation; independent code review found no
  unresolved concrete findings. The verification commands below were rerun for
  the toolbar addendum and passed (including all 10 Python tests).

Verification:

- PASS — `node ml/detector-data/tests/test_review_ui.cjs` (output retains the
  `synthetic_review_ui_` prefix).
- PASS — `PYTHONPATH=ml/detector-data/src:ml/detector-data/tests python3 -m unittest -v test_review_ui test_review test_class_addition`
  (10 tests). The first sandboxed run could not bind loopback ports; the authorized
  rerun passed using temporary synthetic fixtures and localhost only.
- PASS — `git diff --check`.
- Not run — optional pytest; it is not required by the binding verification commands.

Manual/browser verification remains pending; no Chrome/Safari or physical trackpad
pass is claimed. Deployment, restarts, server/private-data access, commits and pushes
were not performed.

Copyable manual results (use PASS/FAIL/SKIP and notes for each):

- [ ] Chrome: fit/resize across 950px; zoom 1–6; cursor anchor; plain wheel scrolling.
- [ ] Safari: pinch scale ratios/cursor anchor and scroll limits.
- [ ] Drawing/selection/ignore regions at fit and zoom; frame zoom/centre persistence.
- [ ] Mac Backspace and arrows; form/modifier/drag guards; only internal containers move.
- [ ] Save now/Ctrl+S/Cmd+S success, failed save, and edits during an in-flight save.
- [ ] Toolbar: narrow-width wrapping, button focus plus shortcuts, disabled states, and Drop confirmation.

## Addendum — shortcut toolbar above the frame (owner request, 2026-10-19)

Owner tried the mock page; everything else is accepted. Add a toolbar directly above `#viewport`
(inside `#frameColumn`) that shows one button for every keyboard shortcut, each labelled with its key:

`◀ Prev (P)`, `Next (N) ▶`, `Draw box (D)`, `Ignore region (R)`, `Accept (A)`, `Ignore (I)`,
`Background (B)`, `Labels (L)`, `Delete (⌫)`, `↑ Prev box`, `↓ Next box`, the existing zoom
controls `− / + / Fit (0)` with the zoom label (move them into the toolbar, keep their ids),
`Save (⌘S)`, and `Drop frame (X)` (visually separated at the end, danger style; it keeps its confirm).

- Each toolbar button runs exactly the same code path as its key (refactor the keydown branches into
  small named action functions used by both the keys and the buttons; no behaviour change to keys).
- Disabled state mirrors the key guards: Prev/Next follow `#prev`/`#next`; Accept/Ignore/Background/
  Delete need a selected box; ↑/↓ need boxes in the frame; zoom − / Fit disabled at z=1, + at z=6.
  Update the states in `render()`/`applyZoom()` (not in `paint()`).
- Keep the existing buttons elsewhere on the page unchanged (no duplicate ids: toolbar buttons get new
  ids such as `tbPrev`). Toolbar buttons must not keep keyboard focus in a way that breaks shortcuts
  (buttons are not form fields, so shortcuts keep working; do not call focus()/blur hacks that scroll).
- Compact: one row that wraps on narrow widths, small font (13–14px), `role="toolbar"` with an
  aria-label. Not sticky. No scrolling side effects.
- Update the help text line to say the toolbar above the frame lists every shortcut.
- Tests: each toolbar button triggers the same state change as its key in the harness; disabled
  states for no selection / empty frame / zoom clamps.

## Deployment result (2026-10-19, owner-authorized)

- No label saves in the 10 minutes before the restart. Installed review.html SHA-256
  `be5adf91165814ee3ca4dc6135f97611ee996a5b76f1ee6295c37e7b826b8022` (repo commit 8969223);
  previous file kept at `~/renoda-veri/.tmp/review.before-m8-18f.html` (`e1d70db6…`, rollback target).
- 61 services restarted sequentially on the same ports and sessions (inventory
  `~/renoda-veri/.tmp/services-before-m8-18f.txt`); team ACL watcher kept running. M13 took ~40 s to
  bind; all 61 up. Tokens changed.
- Verified numerically: 61/61 serve the new HTML, served state equals disk with 58 classes, 61/61
  labels validate, no backup lost. 59 labels files byte-identical; M01 and M13 got one new revision at
  startup (existing drop-tombstone re-application in `Store.__init__`), no content loss.
- Real-browser checks were done by the owner on the synthetic mock page before deployment.
