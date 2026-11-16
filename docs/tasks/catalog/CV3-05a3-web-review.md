# CV3-05a3 — independent code + web/editor review

- Commit: `9ce787bc` (feature/cv3-01a), "CV3-05a3 module editing — toolbar, palette and target chips, module sheet, run gestures".
- Spec: CV3-05a-kitchen-editor-ux.md rev 2 (§5.3, §6.2, §6.4, §6.5, §8), CV3-05a-architect-review.md (M1, M2, M8, M9, m7, m10).
- Reviewer: independent sub-agent (Claude), read-only. No servers, Playwright, DB, edits or commits.
- Checks run here: `apps/web` `pnpm typecheck` passed (tsc -b + e2e tsconfig). `apps/web` vitest: 1248 passed, 1 skipped.
  `packages/scene-engine` vitest: 1059 passed (61 files). eslint on the 17 changed source files: clean.
- Library behaviour checked in `node_modules`: @react-three/fiber 9.7.0 (`events-156d8d12.esm.js`) and three 0.186.0
  `OrbitControls.js`.

## Verdict

**Changes requested: 0 Blocking, 5 Major, 11 Minor.** The store side holds up. The drag protocol (`startRunDrag` /
`moveRunDrag` / `endRunDrag`) keeps the last valid position, takes one undo step and checks parity. Steppers check every
press. The sun stops redrawing during a run drag. The problems are in the pointer layer and the DOM layer, and the tests
miss them because they stub the parts that fail: the controls are a plain object and the handlers are called directly.
The pointer problems: in real OrbitControls an unselected finger does not orbit. A real `pointercancel` never reaches
the hook. A mouse press can be left stale. On the DOM side, Enter is taken from every focused button, and on phones the
member toolbar sits under the kitchen sheet.

## Major

### MJ1 — An unselected finger does not orbit (M1 not met with the real OrbitControls)
- **Where:** `three/useRunMemberGesture.ts:125-128` with `PlacedItemMesh.tsx:1493-1497` (`holdOrbitWhileDown`).
- **Scenario:** on a phone, one finger goes down on an unselected cabinet and swipes to turn the view. The hold sets
  `enableRotate = false` before OrbitControls sees the pointerdown. In three 0.186, `onTouchStart` case 1 then does
  `if (this.enableRotate === false) return;` before it sets `state`, so `state` stays `NONE`. After 6 px the hook
  releases the hold (`enableRotate = true`), but `onTouchMove` switches on `state`. `NONE` falls through to `default`,
  so the camera never turns for that gesture. Kitchens cover most of the wall area on screen, so a one-finger orbit that
  starts on any module does nothing. The spec row says "release the hold → orbit" and asks for the `rotateStart` jump to
  be checked.
- **Why the tests pass:** `RunMemberGesture.ui.test.tsx:75-88` mocks the controls as `{ enableRotate, enabled }` and only
  checks that the flag is back to `true`.
- **Fix:** when the hold is released for orbiting, seed the controls from the current point. OrbitControls does this
  itself for the remaining finger after a pinch (`OrbitControls.js:1639`):
  `controls._onTouchStart({ pointerId, pageX, pageY })`. That sets `rotateStart` to the current point, so there is no
  jump, and sets `state = TOUCH_ROTATE`. Wrap it in a small helper that also checks `_pointers.length === 1`. Add a
  jsdom test against a real `OrbitControls` on a canvas: after the slop, a touch move changes the azimuth.

### MJ2 — A stale mouse press drags a module on hover, with no button down
- **Where:** `three/useRunMemberGesture.ts:105-124, 157-160`.
- **Scenario:** with the mouse, press on a member near its edge and flick off it quickly. The first pointermove already
  misses the member, so R3F never calls its `onPointerMove`; nothing is captured before the slop. The pointerup lands off
  the member, so `up` is never called either. The hold's window listener restores rotation, but `press.current` stays
  set. A mouse always has `pointerId` 1, so the next time the cursor merely hovers that member, `move` matches the stale
  press. The travel is far over 3 px, so it calls `select` and then `startRunDrag`. The R3F `setPointerCapture` closure
  writes `capturedMap` even when the DOM capture is a no-op without buttons. The module then follows the hovering cursor,
  with the orbit disabled (`dragging`), until the next click drops it as an undo step.
- **Fix:** make the press end itself. On `down`, add window capture `pointerup`/`pointercancel` listeners for that
  `pointerId` that call `finish` (or the cancel path); `holdOrbitWhileDown` already does this for the hold. Also, in
  `move`, `if (p.mouse && e.buttons === 0) { finish(p); return false; }`. Add a unit test for down, then a window
  pointerup off the member, then a move with `buttons: 0`: no drag.

### MJ3 — `pointercancel` never reaches the hook: the move is committed, not reverted, and the second-finger handler leaks
- **Where:** `PlacedItemMesh.tsx:1415-1419` (`onPointerCancel`), `three/Viewport.tsx:43-46`,
  `three/useRunMemberGesture.ts:141-147`, `three/touchGesture.ts:34-36`.
- **Scenario:** R3F 9.7 maps `onPointerCancel` to `cancelPointer([])` (`events-156d8d12.esm.js:821-822`), which only
  sends pointer-out and pointer-leave events. Object `onPointerCancel` handlers are never called with the event. So
  `runGesture.up(e, true)` never runs on a real cancel, such as an iOS system gesture, an incoming call or an overlay
  taking the touch. Instead, Viewport's window safety net calls `setDragging(false, id)`, which routes to
  `endRunDrag`. That **commits** the last valid position as an undo step, against §5.3: "`cancelRunDrag()` (second
  finger, Esc, pointercancel): revert, no undo entry". The hook's `press` is also never cleared, and its `onSecondFinger`
  handler stays registered. On the next two-finger touch, that stale handler runs: `orbit.enabled = true` (even during a
  free-item drag) and `p.release()`, which forces `enableRotate = true` and cancels the current locked-tap or member
  hold. The 03c tap drift comes back for that gesture.
- **Fix:** handle cancel in the hook from a window capture `pointercancel` listener for the press's pointer: call
  `cancelRunDrag`, release capture, then `finish`. The same listener as MJ2 can do it. In Viewport's safety net, call
  `cancelDrag()` on `pointercancel` instead of `setDragging(false)`. `cancelDrag` already routes to `cancelRunDrag`.
  Also handle `lostpointercapture`. In `finish`, clear `secondFinger` only if it is this press's handler (compare
  identity), not unconditionally. Add a test that dispatches a window `pointercancel` mid-drag: the scene reverts and
  `past` is unchanged.
- **Pre-existing, same cause:** `Draggable`'s `onPointerCancel` for free items is dead code too. Free drags rely on the
  same safety net, which keeps the moved position.

### MJ4 — Enter (and ←/→) are taken from every focused control outside a dialog while a member is selected
- **Where:** `editorShortcuts.ts:52-66`.
- **Scenario:** with a member selected and focus on a toolbar button or a top-bar button (Kaydet, Özelleştir, Geri al),
  the keyboard handler runs `preventDefault()` on Enter and opens the module sheet. Enter on the member toolbar's own Sil,
  ◀, ▶ or "+" button, or on the top-bar buttons, never activates them. Only Space still works. The input/menu/modal guard
  at `:17-23` does not cover plain buttons, and `FloatingSelectionToolbar` has no `role="dialog"`. ←/→ are taken in the
  same way from any focused element outside a sheet. That is a WCAG 2.1.1 problem for keyboard users. The unit test
  (`KitchenModuleEditing.ui.test.tsx:163`) sends events without a target, so it cannot catch this.
- **Fix:** handle the member keys only when the event target is the body, the canvas or the viewport container, not an
  interactive element. For example, return early when
  `target?.closest('button, a, [role="button"], [role="radio"], [tabindex]:not([tabindex="-1"])')`. Add a test that
  presses Enter on a focused toolbar button: it activates the button, and `kitchenModule` stays null.

### MJ5 — On phones the member toolbar sits under the kitchen sheet
- **Where:** `PlacedItemMesh.tsx:250-256` (the toolbar is now shown while `sheet === 'kitchen'`),
  `FloatingSelectionToolbar.tsx:34` and `:42`.
- **Scenario:** the member toolbar is meant to show beside the non-modal kitchen sheet. Its default position is
  `viewportSize.height − h/2 − 104`, near the bottom, in a `z-[5]` layer. On phones the kitchen sheet is a `z-20`
  bottom panel up to 45 % of the height, and the palette fills it. So the toolbar (◀ ▶ + Ayarla Sil) is behind the sheet
  and cannot be tapped while the Mutfak tool is open, unless the user has dragged the toolbar up before. The e2e never
  covers this: it selects through the store and uses the toolbar with the sheet closed (`kitchen-editor.spec.ts`,
  "module editing").
- **Fix:** keep the default toolbar position above `kitchenSheetHeight`, which the store already measures (review m3).
  Or lift the toolbar layer above the sheet while `sheet === 'kitchen'`. Add a mobile Playwright step that opens the
  Mutfak sheet, taps a member and taps "Ayarla", checked with `elementFromPoint`. Confirm on the phone.

## Minor

- **mn1 — Perf sampling runs in production and leaves a global.** `kitchenPerf.ts:18-22` records on every drag frame,
  sorts up to 240 samples on each record, and writes `window.__kitchenDragPerf` regardless of `?perf=1` or dev. The
  meter itself is only shown in `EmbedHost` with `?perf=1`. *Fix:* turn on recording only when `?perf=1` (read once) or
  in `import.meta.env.DEV`/e2e. Compute the summary lazily (a getter, or when `PerfMeter` polls), not on every record.
- **mn2 — Pinch start after the second-finger cancel can jump.** `useRunMemberGesture.ts:141-147`. OrbitControls stops
  tracking finger 1 while `enabled` is false, because `onPointerMove` returns early. When finger 2 arrives, the dolly's
  start distance uses finger 1's pointerdown position, which is up to the whole drag travel out of date. The first move
  then zooms by a jump. *Check on the phone;* if it shows, update the pointer position inside the second-finger
  handler before OrbitControls sees the pointerdown, using `controls._trackPointer({ pointerId, pageX, pageY })` with the
  last move of finger 1.
- **mn3 — A second finger before the slop does not release the hold at capture.** The spec row says "before or during a
  drag"; the handler is only registered once the drag has started (`:141`). The hold is released only when the
  member's own `move` sees finger 1 (`:125`). If finger 1 has moved off the member, nothing releases it. When the pinch
  ends, OrbitControls re-seeds the remaining finger while `enableRotate` is still false, so that finger cannot rotate
  until it lifts. *Fix:* register the second-finger handler on `down` (release the hold; cancel the drag only if one
  started).
- **mn4 — There is no 300 ms limit on the tap.** `useRunMemberGesture.ts:170` selects on any lift within the slop; §6.4
  says "< 300 ms". *Fix:* store `timeStamp` at `down`, compare it at `up`, and add a test.
- **mn5 — The reason a corner ◀ ▶ is disabled reaches neither touch nor screen-reader users.**
  `KitchenMemberToolbar.tsx:107-118, 130-134`. The reason is only in `title`, which shows no tooltip on touch and is
  often not announced because `aria-label` overrides it. A press does nothing. §6.5 asks for `aria-describedby`.
  *Fix:* link a visually hidden reason with `aria-describedby`, and on press call `swapModule` anyway. It already fails
  with `cornerSwap`, and the announcer reads that out.
- **mn6 — The toolbar's Sil skips the delete confirmation.** `KitchenMemberToolbar.tsx:149` calls `removeModule`
  directly. The Delete key goes through `requestRemoveItem`, which asks to confirm when more than the item goes (review
  m5). So a module carrying a sink or hob guest, or the run's last member (which removes the run and the partner's corner
  module), is deleted with no confirmation. It can be undone. *Fix:* call `requestRemoveItem(item.id)`.
- **mn7 — Target chips are not fully checked, and not frozen during stepper chains.** `kitchenTargets.ts:158-167` uses
  the engine's checks (insert, obstacles, fill) but not the parity check, so a chip can still lead to a refusal. The
  store explains it and never commits a BLOCK, but §6.2 says chips appear "where the module may go". Separately,
  `KitchenTargetChips.tsx:231-234` freezes on `dragging` only. Keyboard or stepper presses with insert mode still on
  (select a member after "Hedef seçin") recompute `layoutRuns` plus obstacles on every press. *Fix:* add `runSteps` to
  the freeze. Optionally `dryRun` the final ≤ 12 targets once per settled scene. Still open as noted: chips under the
  desktop panel.
- **mn8 — On desktop the module sheet can drift from the selection.** The stacked sheet's backdrop is `md:hidden`, so on
  desktop the canvas stays interactive. Tapping another member selects B while the sheet keeps editing A, and ←/→ (focus
  on the body after the click) then move B. *Fix:* when `selectedId` changes to another member, retarget
  `kitchenModule` to it, or close it (in `select`, or with an effect in `KitchenModuleSheet`).
- **mn9 — A refused press is announced twice.** `KitchenModuleSheet.tsx:86, 239` writes it to the sheet's own
  `role=status`, and the store's `failWith` also sets `runNotice`, which `KitchenAnnouncer` reads out. Screen readers
  hear the text twice. *Fix:* use one live region (drop the sheet's `aria-live`, or keep the sheet line visual only).
- **mn10 — The toolbar "+" does nothing visible during "Yeni mutfak".** `KitchenMemberToolbar.tsx:138-142`. When the
  kitchen sheet is already open at its pick or setup step, "+" only re-selects the member; the palette is not shown.
  *Fix:* have it switch the sheet to the `modules` step, for example with a store flag or an event the sheet listens to.
- **mn11 — Some tests do not exercise real behaviour.** `RunMemberGesture.ui.test.tsx` uses mocked controls (MJ1) and
  calls handlers directly, so cancel and lost-lift paths are untested (MJ2, MJ3). The Playwright second-finger test
  checks the revert but not that the pinch then zooms, which is the point of M2: assert a camera distance change. The
  keyboard test sends events without a target (MJ4).

## Answers to the brief's specific questions

- **Stepper coalescing:** `step()` checks every press synchronously against the scene before it
  (`kitchen.store.ts:360-387`). A refused press changes nothing and is explained, through `failWith` (the announcer) and
  `report` (the module sheet). Each accepted press restarts the 600 ms timer. A refused press leaves the timer alone,
  but does not split the chain. A chain is split only by a deliberate flush: another run action, `startRunDrag`,
  closing the module sheet, undo or save. Two related effects:
  - presses on different steppers (width plus Konum) within 600 ms become one undo entry, which is acceptable;
  - during a chain the width and option chip reasons are frozen (`settled === 'busy'`). A chip can look enabled and then
    refuse (the refusal is explained), or stay disabled for up to 600 ms after it became valid.
  Apart from the duplicate announcement (mn9), I found no unexplained refusal.
- **Konum stepper:** works from the sheet's `layout` `member.t0` and coalesces. It goes through `runDragCheck`, which
  explains a refusal, then `step`. It is fine.
- **Module sheet stacking:** `Sheet stacked` gives z-30 and `aria-modal="true"`. Esc is caught on the wrapper with
  `stopPropagation`, so it closes the module sheet before the kitchen sheet. With focus outside the sheet, the
  `editorShortcuts.ts:68-73` branch does the same, and the Esc order (drag, then module sheet, then kitchen sheet, then
  selection) holds. Focus returns to the opener when the sheet closes.
- **Lights:** the subscription and `useFrame` both skip while `runDrag` is set. The first state without `runDrag` (drop,
  refused drop that reverts, cancel) calls `refresh()` once. The view-only keys added are correct; the ghost casts no
  shadow. Nothing stays stale after the drag. During the drag the moved module's old shadow stays where it was, as
  intended.
- **Drag rules:** a position over an obstacle or a wall end sets `invalid` and keeps the last valid offset; the red ring
  comes through `dragInvalid`. The drop is one parity-checked undo step. The ray falls back to the floor plane when it
  runs parallel to the wall plane (top views). The grab offset keeps the hand-to-module parallax constant. Moves are
  filtered by `pointerId` and throttled with rAF; on lift the last pending move is flushed before `endRunDrag`. Capture
  starts only after the slop.
- **No regressions found in:** free-item drags (the hook returns false for non-members), the locked tap with run editing
  off (unchanged, apart from the shared 6 px slop that the spec asks for), the 03c pinch flag, Ctrl/Meta shortcuts
  (excluded), or arrows inside sheets (ignored through `closest('[role="dialog"]')`).
