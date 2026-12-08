# S1-02 — Presentation mode (clean shot)

Status: implemented on `s1-02-presentation`, review pending (architect review 1 folded in; owner approved P1-P4 as recommended, 2026-12-08)

Source: `~/projects/handoffs/01-cekim-hazirligi/HANDOFF.md` §2; ClickUp "Editör: sunum (temiz çekim) modu"
https://app.clickup.com/t/z8tj1j71zq. Shot list `handoffs/03-lp-01-landing/design/Cekim.dc.html`: H4 needs the sofa
selected, dragged, the size label visible, and no "Kaydedilmemiş değişiklikler", no price; H1/H2/H5/H6/H7 need frames
without any UI. S1-01 found that a canvas screenshot taken without this mode picks up toasts and the undo/redo state.
Paths below are relative to `apps/web/src/editor`.

## 1. Goal

One toggle turns the editor into a clean frame: every piece of editor chrome is gone from the DOM, the 3D view keeps
working (orbit, zoom, select, drag in H4), and two things stay switchable: the selection outline and the size label.
Esc leaves. Desktop and phone. Not persisted; view state only, never dirty, never in undo.

Offered in the 3D views only (ORBIT, TOP_3D, DOLLHOUSE, ELEVATION, TOP_DOWN): not in the plan (no Viewport) and not in the
walkthrough (S5 keeps the walkthrough UI on purpose; `WalkthroughPause` has its own keys).

## 2. Decisions for the owner

- **P1. Entry.** Recommendation: a "Sunum modu" item in the Kamera menu (desktop and phone) plus the `P` key on desktop
  (no editor shortcut uses `P`; ignored in a text field or with a modifier).
- **P2. Leaving on a phone** (no Esc). Recommendation: one 44 px round "Sunumdan çık" button in the bottom-left safe area.
  It fades to fully transparent 2 s after entering. It stays hit-testable: the first tap on the transparent button only
  reveals it, a tap while it is visible leaves; keyboard focus (`:focus-visible`) also reveals it. Nothing listens on the
  canvas (a canvas tap selects or deselects, which H4 must keep). Desktop shows the same button; Esc and `P` also leave.
- **P3. Open panels on entry.** Recommendation: entering closes every sheet, panel, picker, menu and dialog (see §4) and
  keeps the selection. Leaving does not reopen them.
- **P4. The two switches.** Recommendation: two checkboxes under "Sunum modu" in the Kamera menu, "Seçim çerçevesi" and
  "Ölçü etiketi", both on by default (H4 needs both), kept in memory for the session. Set before entering, no keys
  (`O` already opens a storage item, `StorageLifecycle.tsx:33-44`). For a read-only viewer they do nothing: a viewer never
  sees an outline or a size label (`editable` is false, `three/Viewport.tsx:174`).

## 3. What is hidden

Visual chrome goes into one `{!presenting && …}` block in `EditorShell.tsx`; renderless/runtime components stay mounted
outside it: `AiRuntime` (unmounting unbinds the AI query client, `sheets/AiSheet.tsx:21-24`), `StorageLifecycle`,
`KitchenAnnouncer` and `EditorAnnouncements` (live regions; only their visible notices hide), `SurfacePlacementUI` (owns
the delete dialogs, closed on entry instead), autosave.

Hidden (removed from the DOM):

- Top: the `topBar` prop (SharePage read-only banner), menu, save button + dirty dot, issues status button, save status,
  running total + "Özet", kitchen / storage / wall estimate chips.
- Notices column: `PlacementNotice` (its notice is cleared on entry, else its timer never runs and it comes back on exit),
  place / spots alerts, match banner + chip, save error, issue pills, elevation wall chips, `shellActionError`,
  `structureMoveError`, the wallPick prompt, `JoineryHintText`, `PlacementHintText`.
- Right / panels: `ToolRail` (+ `ZoomButtons`), `CapturedObjectToolbar`, AI status pill, AI preview banner, every sheet
  (catalogue, room tabs, variant, custom design hub, wall tool, storage, kitchen, cost, issues, guests, match, AI),
  `ModuleSheet`, `KitchenOptionPicker`, `KitchenModulePicker`, DesignZones / DesignWalls / DesignOpenings panels, the
  pending placements tray, the chat blocked-placement portal (`useChatPlacement.tsx:221`).
- Bottom row: Kamera menu, reset view, undo/redo.
- Toasts: `ToastViewport` (EditorPage) renders nothing; a toast raised meanwhile is dropped.
- In the canvas (`three/Viewport.tsx`, `three/PlacedItemMesh.tsx`): `SelectedItemToolbar` (item, group, kitchen toolbars,
  `DeselectButton`), `ShellSelectionToolbar`, `AreaEditToolbar3D`, `SunHandle`, `RoomMeasurements`, `SpacingLines`,
  `KitchenTargetChips`, `KitchenGhost`, issue markers and `SelectionRing` (the red/amber issue ring), `FloorTargetMarker`,
  `VerticalHeightHandle`, the lamp `DropReadout`, area-edit handles, the **hover** outline (`itemOutlineState` gets
  `hovered=false`).
- Kept by the P4 switches: the selection outline (`three/ItemOutline.tsx`), and the size label = `ItemMeasurement`
  (`three/MeasurementOverlay.tsx:137`, the W/D/H label shown while selecting and dragging) for the selected item,
  shown whatever the persisted measurements preference is; plus `InspectDimensionsLabel` when inspecting.
- Cross-check: every object tagged by `renderExclude` (`render/renderTags.ts`) is hidden except the `outline` / `label`
  ones the switches allow (a test asserts it).
- Out of scope: the dev-only `?perf=1` meters (`PerfMeter`, `RendererInfoProbe`). The editor route is outside
  `AppLayout`, so there is no assistant bubble or cookie banner to hide.

Not hidden: the canvas and the P2 exit button. Interaction stays: orbit, zoom, select, drag.

## 4. State and keys

- `editor.store.ts`: `presenting: boolean` and `presentationOptions: { outline: boolean; sizeLabel: boolean }`
  (session memory, both true). `enterPresentation(): boolean` refuses unless the view is a 3D one, `aiPhase === 'idle'`
  (an AI preview must not be framed without its banner), no modular sheet is open (the Viewport is unmounted then) and the
  render view is closed. On entry, in one `set`: `sheet: null` with the same kitchen/storage patch `openSheet` applies but
  without its guest-list return, `surfacePick`, `deleteTarget`, `openingDeleteTarget`, `placementNotice` and
  `hoveredItemId` cleared; EditorPage closes its `ShareDialog` and open dropdown menus close (they unmount).
  `exitPresentation()`, `setPresentationOption(key, value)`. `load` and a design switch set `presenting: false`.
  Enter/exit/options are in `VIEWER_ACTIONS` (viewers may present; the AI check is inside `enterPresentation`).
- Keys, `editorShortcuts.ts`: the presentation branch sits right after the drag block (`:56-62`; an Esc during a drag
  cancels the drag first, the next Esc leaves) and before `readOnly` (`:73`), `surfacePick` / `deleteTarget` (`:81-82`) and
  `handleCapturedKey` (`:104`); the viewer Esc in `EditorShell.tsx:97-107` gets the same branch. In the mode: Esc and `P`
  leave; undo/redo work; Ctrl+S saves as usual (no browser dialog); every other editor shortcut is ignored.

## 5. Tests

- Store: entry refused in the plan, the walkthrough, an AI phase, with the modular sheet or render view open; entry closes
  sheets incl. the catalogue opened from the guest list (no `'guests'` return), clears surfacePick / delete targets /
  placement notice, keeps the selection; options survive exit/enter; load clears; not dirty, no undo entry.
- Shell (RTL): in the mode none of the §3 elements are in the DOM; `AiRuntime`, `StorageLifecycle` stay mounted; the exit
  button is present and labelled; Esc and `P` leave and everything returns; `P` in a text field types; Esc during a drag
  cancels only the drag; viewer Esc / `P`; fake timers for the 2 s fade and the reveal-then-exit taps.
- Canvas: with the mode on, no visible object tagged `renderExclude` except the allowed `outline` / `label` ones.
- Web e2e (own config like `playwright.saved-cameras.config.ts`, 1440×900 DPR 1 and Pixel 7, mocked API): enter via the
  menu; after the fade, `elementsFromPoint` over a grid of the viewport finds only the canvas (or the transparent exit
  button in its corner); H4: select a chair, drag it, outline and W/D/H label visible, no toolbar on it; Esc restores the
  chrome; phone: first tap on the corner reveals, second leaves.

## 6. Not touched

Lighting (S1-03), render export (S1-04), saved cameras (S1-01). No API or schema change.

## 7. Validation

Branch `s1-02-presentation` (from 068113615), web only, no API / schema change. Implementation 2026-12-08.

### What was built

- Store (`editor.store.ts`): `presenting`, `presentationOptions` (both true, session memory), `enterPresentation()` /
  `exitPresentation()` / `setPresentationOption()` (all three in `VIEWER_ACTIONS`); `presentationBlockReason()` is the one refusal
  rule for the action and the Kamera menu; `presentationClosePatch()` is `openSheet(null)`'s close patch without the guest-list
  return, plus surface pick (+ `pendingPick`), both delete targets, the placement notice, every hover (`hoveredItemId`, shell,
  captured, handle) and `wallPick` (else `editable` stays false and no outline shows). `load` (so a design switch), the plan, the
  walkthrough and a non-idle AI phase set `presenting: false`; `exitPresentation` also clears a notice raised meanwhile.
- Shell: one `{!presenting && …}` block (incl. `topBar`); `AiRuntime`, `KitchenAnnouncer`, `StorageLifecycle`,
  `SurfacePlacementUI`, `EditorAnnouncements` and `RenderHost` stay mounted outside it. The kitchen toast and the two recess notes
  of `SurfacePlacementUI` hide themselves. EditorShell's unmount leaves the mode (the store is global).
- `chrome/PresentationExit.tsx` (P2): 44 px, bottom-left safe area, fades after 2 s, pointer tap while transparent reveals, tap
  while visible leaves, `:focus-visible` reveals, keyboard activation (click `detail === 0`) leaves at once, no `title` tooltip.
  Mounted only while presenting (each entry starts visible). Not auto-focused (focus-visible would pin it on screen).
- Kamera menu: "Sunum modu" (disabled + reason text via `aria-describedby`), "Seçim çerçevesi" / "Ölçü etiketi"
  (`menuitemcheckbox`). i18n tr + en under `editor.presentation.*`.
- Keys: `presentationKeys.ts`, shared by `editorKeydown` (in-mode branch right after the drag block; `P`-to-enter just before
  `handleCapturedKey`, after the typing / menu / panel / surface-pick / delete-dialog rules) and the viewer handler in
  `EditorShell`. Whoever acts calls `preventDefault`; the other skips a `defaultPrevented` event, so a read-only editor page (both
  listeners) toggles once per `P`. `P` ignores text fields, Ctrl/Cmd/Alt and key repeat. `StorageLifecycle`'s `O` is ignored
  in the mode.
- EditorPage: `ToastViewport` not rendered while presenting; the toast queue is emptied on entry, on every new toast and on exit;
  the share dialog closes on entry (store subscription); Ctrl+S from the mode does not open the issues panel on a
  `PLACEMENT_BLOCKED` refusal (it would appear on exit). The chat blocked-placement portal returns null while presenting.
- Canvas: gates in the leaf components (so the live-scene test exercises them): `SunHandle`, `RoomMeasurements`,
  `SpacingLines`, `PlacedItemMesh` (hover off, outline per switch, `SelectionRing`, `FloorTargetMarker`, `VerticalHeightHandle`
  and its `DropReadout` off, `ItemMeasurement` per `sizeLabel` regardless of the preference), `PlacementHintLine`,
  `CeilingHolePreview`; in `Viewport.tsx` for `SelectedItemToolbar`, `ShellSelectionToolbar`, `AreaEditToolbar3D`,
  area-edit / zone handles, `KitchenGhost`, `KitchenTargetChips`; `InspectDimensionsLabel` per `sizeLabel`.

### Decisions beyond the letter of §3 (found by the `renderExclude` sweep)

- **Needs the owner's confirmation:** a scanned object without a model is drawn as a translucent stand-in box (`proxy-box`).
  Presentation mode hides it, as the render does, so such an object disappears from the frame (visible room content). This is
  the one place the mode removes content; it is a one-line gate in `CapturedObjectsMesh.tsx` (`CapturedBox`) if it should stay.
- Shell outlines (wall / floor / ceiling / opening / structure): hover outline never; the selected element's outline follows
  "Seçim çerçevesi" (it is the same selection outline as an item's).
- Captured (scanned) object: its selection `Edges` follow "Seçim çerçevesi"; the translucent stand-in box (`proxy-box`, a scan
  without a model) is hidden, like in the render.
- Door swing arc (`door-arc`): hidden (it shows for the selected / hovered / active door only).
- A draft door / window left from the openings sheet (closing the sheet does not cancel it): its emerald "placing" outline is
  hidden; the draft itself stays (the wall already has its hole). Cancelling it on entry would change the room, not view state.
- Not hidden, by design (test policy `content` / `colourless`): `sky-card` (the sky through a skylight is part of the picture),
  `leaving` (a finish's fade-out after an undo), `shadow-caster` and `pick-box` (no colour write: they change no pixel).
- Viewer: the two switches are not offered in a read-only Kamera menu (they would do nothing, P4). A viewer's Ctrl/Cmd+S in the
  mode is ignored by the mode and so still opens the browser's own dialog, as it does outside the mode (a viewer has no save).
- The exit button blurs itself after a pointer reveal (a focused button could turn `:focus-visible` on a later key press and pin
  itself on screen).

### Other edits

- `three/surfacePickGuards.test.tsx`: `SunHandle({ room, scene })!` — the component now returns null in the mode, so its return
  type includes null.
- This spec's Status line.

### Tests

- `editor.presentation.store.test.ts` (17): every refusal, what entry closes (incl. the catalogue opened from the guest list
  closing to nothing), selection kept, not dirty / no undo entry, viewer, options survive exit/enter, load / plan / tour / AI leave.
- `EditorShell.presentation.ui.test.tsx` (12): no chrome and only the exit button in the DOM, runtime stays mounted, Esc / `P`
  leave and restore, `P` in a text field types, Esc during a drag cancels only the drag, undo / redo / save work and other keys are
  ignored, fake-timer fade + reveal-then-exit, keyboard press exits at once, menu entry + switches + disabled reason in the plan,
  viewer Esc / `P`, read-only page with both listeners toggles once in either registration order (in EditorPage the page's
  listener is installed first, the shell mounts after the load).
- `render/presentation.canvas.test.tsx` (6), full live scene (LV-8i kit): an exhaustive `Record<RenderExcludeReason, policy>`;
  with the mode on, every visible (ancestors visible, material visible + colorWrite + opacity > 0, or an `Html` label) object
  inside an excluded subtree is the selected item's outline / W/D/H label, the selected scanned object's or door's outline, with its
  switch on; a control run without the mode finds the sun handle, spacing, door arc, height handle, proxy box and hover outline;
  a draft window keeps its frame and loses its outline (control: the outline is there outside the mode).
  Not mounted by the kit (so gated and covered elsewhere): KitchenGhost / KitchenTargetChips / area-edit handles (Viewport gates),
  placement hint line and ceiling hole preview (need a drag; one-line component gates).
- `e2e/presentation-mode.spec.ts` + `playwright.presentation.config.ts` (port 5352, desktop 1440×900 DPR 1 and Pixel 7,
  mocked API, reload retry), in `testIgnore` of `playwright.config.ts`. Desktop: menu entry, no chrome by test id / role (only one
  button left), exit button visible then opacity 0, `elementsFromPoint` on a 16×12 grid hits only the canvas (or the exit button),
  a toast raised meanwhile is dropped from the toast store at once and never shows, H4: click selects a chair (projected from the
  camera probe), drag (store `dragging`) with W/D/H labels visible and no toolbar, outline red pixels present mid-drag and after
  the drop, and gone with the switch off, Escape restores the chrome and the
  item toolbar, `P` enters and leaves. Phone: menu entry, no chrome, grid check, 44 px bottom-left, first tap reveals, then after
  the fade a tap reveals and the next leaves.

### Results (2026-12-08, shared machine, load average 10-18 on 16 cores)

- `pnpm --filter @keyif/web typecheck`: pass (exit 0).
- `npx eslint apps/web --max-warnings 0`: pass (exit 0).
- `npx vitest run src/editor src/i18n` (apps/web): 407 files passed, 1 skipped; 5016 tests passed, 3 skipped (final run; two
  earlier full runs were green too, 5014 before the review follow-ups). The three new files alone: 35/35.
- `pnpm exec playwright test -c playwright.presentation.config.ts`: 2 passed (desktop 28 s, mobile 22 s), 2 skipped (each test
  is project-specific); green before and after the review follow-ups (one run each). Earlier runs failed on timing only, fixed
  in the spec: a locator `tap()` took ~1 s on the loaded box, so
  the second tap landed after the 2 s re-fade (now raw touchscreen taps after waiting for the fade); the hover sweep that found the
  chair was too slow (now a camera projection plus a small confirm sweep).

### Review follow-ups 2 (2026-12-08)

- Host back (`embed/EmbedHost.tsx`): leaves presentation mode first (no `nav`), the next back follows the old order.
- `PresentationExit`: the safe-area inset is kept at md+ (`md:left/bottom-[max(2rem,env(safe-area-inset-*))]`).
- `StorageLifecycle`: entering the mode from the custom-design (kitchen) sheet no longer runs `closeAll()`, so doors the user
  opened stay open for the shot (and after exit). Unchanged by design: the close patch (§4) still clears the kitchen draft,
  pickers, the module sheet and so the interior editor's auto-opened doors, exactly as closing the sheet does; the sheet is not
  reopened on exit. Keeping the draft across the mode would need the sheet restored on exit (an owner decision, not done).
- Cursor: `cursorFor({ presenting })` shows no hover hint (product, scan, shell, handle); a live drag (`grabbing`) and a camera
  turn still change it.
- Known limit (accessibility): with a screen reader, a double-tap on the faded exit button is a pointer activation, so it takes
  two activations — the first reveals the button, the second leaves. A keyboard activation (`detail === 0`) leaves at once.
- e2e: besides the `elementsFromPoint` grid, `noVisibleChrome` walks every element under the editor root: nothing with a box
  larger than zero, `visibility: visible` and an opacity above zero along its ancestors may remain but the canvas, its wrappers
  and its R3F container, the exit button and `.sr-only` nodes; a planted `pointer-events: none` badge is reported (self-check).
- Results: typecheck exit 0; eslint exit 0; `vitest src/editor src/i18n src/embed` 417 files passed, 1 skipped, 5158 tests passed,
  3 skipped; presentation e2e 2 passed, 2 skipped (project-specific); saved-cameras e2e 2 passed, 2 skipped.


- Owner 2026-12-08: a scanned object without a 3D model (the translucent stand-in box) stays hidden in the mode, as in the render.
- Owner 2026-12-08 (kitchen draft, option A): entry is refused while a kitchen or storage draft is open (`editor.presentation.draftOpen`, shown as the menu item's disabled reason); the draft and the sheet stay. Store test added.
