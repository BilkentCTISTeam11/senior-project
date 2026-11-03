# 58: Editor selection: duplicate, door arc on demand, select openings, walls and floor

Status: spec reviewed (architect 2026-11-02); implementing
Branch: `feature/editor-selection`, from `origin/main` 7ff80a19 (separate from task 57).
Environment:
- API 3610, web 5683, DB `keyif_editor_light`, Redis DB 14, bucket `keyif-editor-light`.
- Use `RATE_LIMIT_ENABLED=false`.

ClickUp tasks:
- z8tj1hu26m: door swing indicator only on hover/selection.
- Duplicate button: no ClickUp task. Creating it was refused by the auto-mode classifier; the
  owner request is dated 2026-11-02.
- Select/hover for doors, windows, walls and floor: no ClickUp task, for the same reason.

Commit order: A (duplicate), B (door arc), C (select and hover openings, walls, floor). Each part
gets its own commit.

## Owner requests (2026-11-02)

- "Editördeki görev çubuğunda duplicate butonu bulunsun."
- "Kapının nereye açılacağının görünümü sürekli yerde görünmek zorunda değil."
- "Kapıya tıklayınca diğer ürünler gibi seçilebilir ve hover yapılabilir olsun. Bu kapı, parke,
  window ve wall için de seçilebilir ve hover yapılabilir olsun."

## Owner decisions (2026-11-02)

- **Clicking the floor selects the floor. It does not deselect.**
  - Deselecting happens by clicking where nothing is pickable: the world ground plane outside the
    room, or the sky/background.
  - Esc also deselects.
  - A new "Seçimi kaldır" (X) button on every selection toolbar deselects too.
- **Orbit and click must not conflict.** Press-and-drag keeps orbiting, as today. Only a short
  click selects. The click must move at most 8 px, last at most 450 ms, and use a single pointer:
  the existing `clickGesture` rule (RoomShell.tsx ~677-712), reused.
  - A drag that starts on a wall or the floor orbits and never selects.
  - Hover highlight is suppressed while orbiting or dragging.
- **Opening, wall and floor selection opens a small floating toolbar**, like products (not the
  panel directly). The mobile bottom-sheet task (60) builds on this later.

## Current state (verified 2026-11-02)

- **Selectable today:** only placed items (`selectedId`) and captured objects
  (`selectedCapturedId`).
  - Committed openings have no pointer handlers.
  - Walls react only in wall-pick mode or when the wall sheet is open.
  - The floor click only deselects.
  - The ceiling is not pickable.
- **Item hover and selection:** `ItemOutline` drawn with drei `Edges` on the bbox, hover `#eab308`
  and selected `#b3261e` (PlacedItemMesh.tsx ~1050-1073). `select` fires on pointerdown, and drag
  starts in the same gesture.
- **Cursor:** `cursorFor` (three/cursors.ts) via `CursorController` (Viewport.tsx).
- **Deselect** (task 37): `clickClearsSelection` (three/deselect.ts), used by Canvas
  `onPointerMissed`, the floor `onClick` and the structure click.
- **Door swing arc:** `ArcOverlay` (RoomShell.tsx ~1425) is drawn for every door all the time,
  and it is pickable (it has no `raycast={() => null}`).
- **No duplicate exists.** The plan limit is enforced by callers, not by `addItem`:
  `CatalogSheet.tsx` ~97-122 and `usePlaceProduct.ts` `placeDecision`.

## Part A: Duplicate ("Çoğalt")

1. **Store action.** `duplicateItem(id): PlacementResult<string>` in `editor.store.ts`.
   - Copy the item with a new id: product, `variantId`, `rotationY`, `anchor`, mount and
     `wallIndex`, colour and material choices, scale/stretch, and recess.
   - Copy its per-item side data: `lighting.fixtures` overrides keyed by item id, and recess
     settings.
   - Do not copy guests (`parentItemId` children), captured-edit links or `origin` (it is set to
     `MANUAL`).
   - Place the copy at the nearest free spot that passes `validateScene` with no BLOCK.
     - FLOOR and CEILING items: try offsets of (item width + 0.1 m) along +x, −x, +z, −z, then the
       diagonals, rotated with the item's `rotationY`.
     - WALL items: along the same wall, either side.
     - Curtains: along their rail only.
   - If no spot is free, return `{ok:false, reason:'NO_SPACE'}` and change nothing.
   - One `commit`, so one undo step. The copy becomes selected.
2. **Plan limit.** Reuse the caller-side placement-limit check (`placeDecision`). When the limit
   is reached, show the same notice as the catalogue and do not duplicate.
3. **Toolbar.** Add a "Çoğalt" button (lucide `Copy`) in `SelectionToolbar` before
   Replace/Delete.
   - i18n: `editor.duplicate` = "Çoğalt" / "Duplicate".
   - Notices: `editor.duplicateNoSpace` and the plan-limit notice.
   - Shortcut: Ctrl/Cmd+D (`editorShortcuts.ts`), with the browser default prevented.
4. **Out of scope:** captured objects, multi-select, copy/paste between designs.
5. **Tests.**
   - Unit (store):
     - copy fields and side data;
     - offset search, including the WALL and rail cases;
     - no space;
     - undo;
     - the plan-limit helper.
   - e2e: click Çoğalt and a second item appears and is selected; save and reload keep both;
     Ctrl+D; undo.

## Part B: Door swing arc only when relevant

1. Show a door's `ArcOverlay` (room walls and interior walls) only when one of these is true:
   - the door is hovered;
   - the door is selected (part C);
   - the door is the active opening of the "Kapı & pencere" card (`activeOpeningId`);
   - the door is the draft being placed or dragged;
   - the swing buttons for that door are being used.
2. `ArcOverlay` gets `raycast={() => null}`, so it never takes clicks.
3. Keep the swing arc in the floor plan (2D) view as it is today. It is not shown there now, so
   nothing changes.
4. **Tests.**
   - Unit: an "arc visible" selector covering every condition.
   - e2e: with a door present and nothing selected there is no arc mesh. Selecting the door (C),
     or opening its card, shows the arc.

## Part C: Hover and select doors, windows, walls and floor

### Selection state

Add one store field: `selectedShell: {kind:'opening', id} | {kind:'wall', index} | {kind:'floor'}
| null`.
- It is mutually exclusive with `selectedId` and `selectedCapturedId`: selecting one clears the
  others.
- Add `selectShell(sel)` and extend `clearSelection()`.
- Interior-wall (structure) openings count as openings.
- Structures already have `activeStructureId` and keep their current flow.

### Hover

Add `hoveredShell`, set only when all of these hold:
- the editor is editable;
- no drag or orbit is in progress (track the OrbitControls start/end events);
- there is no wall pick and no surface pick.

The highlight is drawn in the item style:
- Openings: drei `Edges` outline on the opening's bbox, hover `#eab308`, selected `#b3261e`. This
  is the same `ItemOutline` look, reused.
- Walls: an `Edges` outline of the wall inner-face quad, or the existing emissive highlight with
  the hover/selected colours (whichever reads better; decide with a screenshot). Faded walls
  (alpha < 0.5) are not hoverable, matching their raycast rule.
- Floor: an outline of the floor polygon at y = 0.005 in the same colours.

The cursor is `pointer` over a hoverable shell element (`cursorFor`).

### Click

Use `clickGesture`: at most 8 px, at most 450 ms, a single pointer.
- **Opening** (a room-wall or interior-wall door or window, procedural or fitted product): click
  on the opening group (`editorInteraction:'opening'`).
- **Wall:** click on the wall inner mesh when no wall-pick or surface-pick flow is active. The
  existing wall-sheet click (`setWallTarget`) and `finishWallPick` keep priority in their modes.
- **Floor:** click on the floor or a raised-area top. This replaces `deselectOnFloorClick`.
- **Deselect:** Canvas `onPointerMissed` (sky or background), a click on the world ground outside
  the room, Esc, or the toolbar X. Items, captured objects and shell selections all clear.
- **Priority:** an item or captured object in front always wins, because the frontmost hit is
  taken. Openings win over their wall, and items on the floor win over the floor.

### Toolbar

Use a `ShellSelectionToolbar` in the same `FloatingSelectionToolbar` shell, with the same hiding
rules as `SelectionToolbar`: no sheet open, not wall pick, not surface pick, not walkthrough.
- **Opening:**
  - "Ürünle değiştir" opens the `OpeningProductPicker` flow for that opening.
  - For doors only: the swing controls (inward/outward/none) and open/close.
  - "Ayarlar" opens the "Kapı & pencere" sheet with that card active.
  - "Kaldır" uses the same remove path as the card, and respects whatever confirmation the card
    uses.
  - X.
- **Wall:**
  - "Malzeme" opens the wall sheet with `wallTarget = index`. Fix the `openSheet('wall')` reset to
    `'all'` by passing the target through.
  - "Kapı/pencere ekle" starts the existing add-opening flow on this wall.
  - X.
- **Floor:** "Malzeme" opens the floor sheet; X.

Add i18n keys in tr and en.

### Accessibility

- Toolbar buttons have `aria-label`s.
- The selection toolbar is announced (`aria-live` polite: "Kapı seçildi", etc.).
- Esc deselects.

### Touch

- There is no hover.
- A tap that passes `clickGesture` selects; drags orbit.
- Make sure `hoveredShell` is not left set by a tap: clear it on pointerup for touch.

### Keep working

- Wall-pick mode (task 30) and surface pick (and the `surfacePickGuards` tests).
- The structure drag and pick flows.
- Captured-object picking: openings already block captured picks through `editorInteraction`.
- Item drag.
- Task-37 deselect semantics, except that a floor click is now a floor selection.
- The opening draft drag.

### Tests

- Unit: store `selectShell`, mutual exclusion, clear, and the `openSheet` wall target; the hover
  gating helper; the cursor.
- e2e, desktop and mobile:
  - click a door: toolbar with swing, arc visible;
  - click a window: toolbar;
  - click a wall: toolbar, "Malzeme" opens the wall sheet on that wall;
  - click the floor: floor toolbar;
  - click the sky: deselected;
  - an orbit drag starting on a wall or the floor selects nothing;
  - Esc and X deselect;
  - item selection still works;
  - wall-pick mode is unchanged.
- r3f hover cannot be synthesised by Playwright (see `hover-cursor.spec.ts`). Assert hover
  through the store and pointer events dispatched to meshes where possible, and record a manual
  check for the rest.

## Checks

- `pnpm lint`, `pnpm typecheck`, vitest (scene-engine and web).
- Playwright, desktop and mobile, `--workers=1`: the new specs plus `wall-selection`,
  `hover-cursor`, `replace-item`, `opening-products`, `opening-draft`, `openings`, `editor`.
- Known unrelated failures: `placement-and-view.spec.ts` (6 stale tests) and `openings.spec.ts:129`
  (environment height map).
- Screenshots go to `docs/tasks/58-evidence/` (8 or fewer PNGs).

## Architect review: resolutions (2026-11-02; these override the sections above)

All blocking and should-fix items are accepted.

### Blocking

- **B1. Faded walls.**
  - Every mesh under an opening group gets the wall's raycast gate (`alphas.current[wallIndex] <
    0.5` → no hit). The gate can be set by a wrapper that assigns `raycast` to its descendants.
  - `ArcOverlay` gets `raycast={() => null}`.
  - No shell handlers for the draft opening (`draftOpeningId`); DraggableOpening owns it.
- **B2. Click gesture.**
  - Extract `three/clickGesture.ts` with a pure `isClick(down, up, pointers)`: at most 8 px,
    `upT − downT` at most 450 ms (press duration), a single pointer. Keep the capture-phase
    listeners.
  - Use it in every shell handler and in Canvas `onPointerMissed`.
  - `onPointerMissed` and Esc also clear when `selectedShell` is set.
- **B3. One selection source.**
  - Add a single `selectionPatch({item|captured|shell})` helper and use it at every `selectedId`
    writer: select, selectCaptured, addItem, addBundle, surface pick, captured replace,
    startWallPick, removeItem, undo/redo and room reload.
  - Unit test: after every action at most one of `selectedId`, `selectedCapturedId` and
    `selectedShell` is non-null. There is no `clearSelection()`; `select(null)` clears all three.
  - `selectedShell` is the canvas selection and stays set when a sheet opens (needed for task 60).
  - `openSheet(sheet, {target?})` derives `wallTarget` / `activeOpeningId` / `activeStructureId`
    from the shell selection. This replaces the forced `wallTarget:'all'`.
  - While the wall or openings sheet is open, a canvas click goes through `selectShell`, which
    writes both the selection and the target. That one action owns both writes and replaces the
    bare `setWallTarget` in `activateWall`.
  - `setWallTarget('all')` or collapsing a card clears the shell selection.
  - The emerald `activeOpeningId` wireframe is replaced by the selected outline.

### Should-fix

- **S1. Duplicate copies.**
  - The copy is `{...item, id: newId(), position, origin: 'MANUAL'}`.
  - Copy the item's `lighting.fixtures` entry; it holds 54-B `recess`.
  - Never copy `lighting.fixtureItemId`.
  - A SURFACE guest stays on the same host through `supportGuest`; if that fails the result is
    NO_SPACE.
- **S2. Placement search.**
  - Use a pure exported `findDuplicatePlacement(room, scene, products, item)`.
  - Normalise each candidate the way `moveItem` does:
    - FLOOR: `settleOnFloor`.
    - CEILING: `clampFootprintToPolygon`.
    - WALL: `wallMountPoint` at `along ± (width + 0.1)`.
    - Curtains: `railAt` / `curtainOnRail`. 54-C rails exist on main.
  - Deduplicate candidates.
  - Accept a candidate when `newIssuesFor(before, after, copyId, 'BLOCK') === 0` (validated with
    `skipWalkway`). Existing unrelated BLOCKs do not prevent a duplicate.
- **S3. Plan limit.** `duplicateItem(id, limit)` runs `placeDecision` internally. EditorPage passes
  the limit to `editorKeydown` (like `doSave`). The notice is the same as `usePlaceProduct`'s,
  with the /plans link.
- **S4. Hover.**
  - Gate it on the existing `orbiting` and `dragging` flags.
  - Set hover only for `pointerType === 'mouse'`.
  - Each shell handler does `stopPropagation()` and the frontmost check
    `e.intersections[0]?.eventObject === e.eventObject`.
  - Hover and selection subscriptions live in leaf components with boolean selectors, so
    RoomShell does not re-render on hover.
  - `hoveredWall` stays for wallPick only, and shell hover is off in wallPick.
- **S5. Interior-wall openings.**
  - Wrap each one in a single group with `userData={{editorInteraction:'opening'}}` and the
    handlers.
  - `structureDoorArcs` is gated by the same `arcVisible`.
  - A click on the interior wall body selects `{kind:'structure', id}`, mapped to
    `activeStructureId` / `wallTarget:'structure:<id>'` by the B3 rule. The structure drag still
    wins on a drag gesture.
- **S6. Deselect.** "World ground outside the room" means `onPointerMissed`, because nothing there
  is interactive. Meshes without handlers (ceiling, rim) are invisible to events.
- **S7. "Kapı/pencere ekle"** on a wall shows two buttons that call `addOpeningDraft(index,
  'DOOR' | 'WINDOW')` directly, not `startWallPick`.
- **S8. Arc visibility** is a pure `arcVisible(openingId, {hoveredShell, selectedShell,
  activeOpeningId, draftOpeningId})`. The "swing buttons being used" condition is dropped.
- **S9. Shortcuts with a shell selection.**
  - Delete/Backspace on an opening uses the card's remove path, with its confirmation.
  - Delete/Backspace on a wall, the floor or a structure does nothing.
  - R and Ctrl+D do nothing.
  - `selectedShell` is pruned on room reload (missing opening, wall index out of range) and
    cleared in WALKTHROUGH, FLOOR_PLAN and readOnly.
- **S10. Toolbar.**
  - It sits in the existing `FloatingSelectionToolbar` (shared draggable position; no 3D anchor).
  - The content is `ShellSelectionActions`, so task 60 can mount it in a bottom sheet.
  - A shared `selectionToolbarVisible(state)` selector decides visibility for both toolbars.
- **S11. Accessibility.**
  - One persistent polite live region in EditorShell announces the selection.
  - Canvas clicks do not move focus.
  - The X button is labelled "Seçimi kaldır".
  - Swing buttons use `aria-pressed`.
  - The keyboard path to select walls and openings is the existing wall and openings sheets.

### Nits

- **N1. Tests.**
  - Use fixed views (wall elevation, TOP_DOWN) with fixed coordinates for canvas clicks.
  - An orbit-drag test uses page.mouse down/move/up.
  - Test the handlers with fake ThreeEvents, as `surfacePickGuards.test.tsx` does.
  - Add pure tests for `isClick`, `arcVisible` and `findDuplicatePlacement`.
- **N2.** The `arcVisible` input `selectedShell` is optional until part C lands.
- **N3.** `ItemOutline` is generalised to accept `{width, height, depth}` so openings can use it.
- **N4.** `selectedShell` is added to the SceneContents invalidate deps.

## Implementation notes C (2026-11-03)

- **State.** `shellSelection.ts` holds `ShellSelection` (re-exported by the store; `doorArc.ts` now imports it and
  its `hoveredShell`/`selectedShell` inputs are required), `selectionPatch`, `shellTargets`, `pruneShell`,
  `shellHoverAllowed`/`shellClickAllowed`, `selectionToolbarVisible` and `shellLabel`. Store: `selectedShell`,
  `hoveredShell`, `selectShell`, `setHoveredShell`, `openSheet(sheet, {target})`, `requestRemoveOpening` /
  `finishRemoveOpening`, `shellActionError`, `openingPickerFor`. Every `selectedId`/`selectedCapturedId` writer goes
  through `selectionPatch` (undo/redo through `keptSelection`). `setOrbiting(true)` and `setDragging(true)` drop the
  hover; `setCameraMode('FLOOR_PLAN')` and `enterWalkthrough` clear the shell selection; `setRoom` prunes it.
- **B3 sync.** `setWallTarget(n | structure:id)` moves a wall/structure selection, `'all'` clears it.
  `setActiveOpening(id)` moves an opening selection; a card picked with nothing selected selects nothing (keeps the
  58-B rule that closing the sheet hides the arc). `setActiveOpening(null)` clears the selection only while the
  openings sheet is open (its unmount after closing keeps the canvas selection).
- **Click (B2).** `three/clickGesture.ts`: pure `isClick` (≤ 8 px travel at any time, ≤ 450 ms press, one pointer),
  canvas capture listeners installed once per canvas (`ClickGestureTracker` in Viewport) and `takeClick(e)`, which
  consumes the click so only the frontmost handler acts. Used by every shell handler, the wall pick, the structure
  pick and `onPointerMissed`. A non-mouse pointerup clears `hoveredShell`.
- **Handlers.** `three/shellPointer.ts` `shellHandlers(target, {enabled, onSelect})`: hover for `pointerType ===
  'mouse'` only, frontmost + `stopPropagation`, gated by `shellHoverAllowed`; click gated by `shellClickAllowed`,
  frontmost and `takeClick`. RoomShell attaches them (only when editable: not read-only, walkthrough or plan) to the
  floor and raised tops (replacing `deselectOnFloorClick`), wall inner meshes (wall pick keeps its own handlers and
  priority), committed openings (one group per opening, interior-wall openings included; never the draft) and
  structures (S5; the drag still wins on a drag). B1: room-wall opening groups get a group `raycast` that returns
  `false` (three.js then skips every child) while the wall's shared fade (`shellFade.walls`) is below 0.5, and the
  handlers check the same.
- **Look.** Openings: generalised `ItemOutline` (`three/ItemOutline.tsx`), replacing the emerald `activeOpeningId`
  wireframe (an active card also shows the selected outline). Walls: the inner-face rectangle drawn with drei `Line`
  (decided from a screenshot: an `Edges` of the inner-face mesh also traced the triangulation's T-junctions round the
  door). Floor: polygon `Line` at y = 0.005. Structures: `Edges` of their sides. All are leaf components with
  boolean selectors, so RoomShell does not re-render on hover. Cursor: `pointer` over a hovered shell element.
- **Toolbar.** `ShellSelectionToolbar` (in `FloatingSelectionToolbar`, same `selectionToolbarVisible` as the item
  toolbar) + reusable `ShellSelectionActions`: name label; opening: Ürünle değiştir (opens the openings sheet with
  that card's product picker expanded), door swing İçe/Dışa açılır/Açılmaz (`aria-pressed`, keeps the hinge side,
  saved like the card), Kapıyı aç/kapat, Ayarlar, Kaldır; wall: Malzeme, Kapı ekle / Pencere ekle
  (`addOpeningDraft` + openings sheet); floor: Malzeme; structure: Malzeme, Ayarlar; X "Seçimi kaldır" everywhere.
- **Remove path.** The card's `persist` moved to `useOpeningsPersist.ts` and is shared; Kaldır and Delete set
  `openingRemoveRequest`, which `useOpeningRemovePersister` (EditorShell) saves through that same `persist` (the card
  has no confirmation). Failures show briefly (`shellActionError`).
- **Keys / a11y.** Esc and Delete/Backspace per S9; the existing polite live region announces "Kapı 1 seçildi" etc.
- **Captured picks.** Committed openings now take events, so they carry `userData.shellOpening`; a scan in front of
  one still wins (frontmost). Only a draft opening keeps blocking a scan pick, as before.
- **Tests.** Unit: `clickGesture.test.ts`, `shellSelection.test.ts` (pure rules, invariant across writers,
  `openSheet`/sheet sync, prune, modes, hover drop, read-only), `shellPointer.test.tsx` (fake ThreeEvents incl.
  faded-wall gate, frontmost, touch, orbit/drag/pick gates; RoomShell's opening/floor handlers), cursor, shortcut and
  captured-pick cases. e2e `shell-selection.spec.ts` (desktop + mobile) with screenshots in `58-evidence/`.
- **Deviations.** The floor e2e uses the 3D top view (TOP_3D), not TOP_DOWN: the flat view remounts its canvas,
  which the loaded phone emulation was too slow to bring back. `interior-walls.spec.ts` now raises the resource
  timing buffer (as the 58 specs do): the editor loads a few more dev modules and its r3f lookup fell past 250.
  The click tracker resets on every primary press, so a lost touch release cannot block later clicks.
- **Checks (2026-11-03).** lint, typecheck, vitest web 1196 + scene-engine 641 passed. e2e `--workers=1`:
  shell-selection 3/3 (desktop 2, mobile 1; one desktop-only), duplicate-and-door-arc, hover-cursor, replace-item,
  opening-products, opening-draft, interior-walls (desktop) all pass. Failing independently of this change (also on
  the HEAD baseline, compared on a separate port, or stale): `openings.spec.ts:129` (known),
  `room-openings.spec.ts:221/238` (they expect a save on blur; task 39 moved sizes to a button), and on the phone
  project `editor.spec.ts:62` and `wall-selection.spec.ts:59` (90 s timeouts on the loaded machine; same on HEAD).
  Desktop `editor:62` and `wall-selection:59/160` timed out under load once and pass on rerun.
- **Review fixes (2026-11-03).**
  - The toolbar's swing change and the removal never send an unconfirmed draft opening: `persist(…, {draft:
    'keep'})` leaves the draft out of the PATCH, applies the result with `setRoom` and puts the draft back locally.
    The cards keep `draft: 'confirm'`. `persist` without a room id reports an error.
  - Removing a door/window (toolbar "Sil", or Delete/Backspace with no sheet open) asks first in the same modal as
    the item's guest-removal confirmation (`ConfirmDeleteDialog`; `askRemoveOpening` / `confirmRemoveOpening`); the
    draft is never offered. After the save the live region says "Kapı 1 silindi" and focus moves to the editor menu.
    Delete on a wall, the floor or a structure shows a short notice instead.
  - Swing and Sil share one busy state (a pending save or a removal in progress/confirming).
  - `hideCaptured` clears the selection only when that scan was selected; `setActiveStructure` moves a structure
    selection like `setActiveOpening`.
  - X ("Seçimi bırak") and Esc announce "Seçim bırakıldı" and keep focus on the editor menu when the toolbar had it.
  - Toolbars are `role="toolbar"` with a name (shell, item, scan); the swing buttons are a named group with a
    visible pressed style; open/close keeps its flipping label without `aria-pressed`; "Kapı/Pencere ekle" icons carry
    a small plus; an unavailable danger button is dimmed too.
- **Keyboard.** Walls, doors/windows and structures are reached by keyboard through their sheets (wall chips,
  opening and structure cards), not by tabbing through the canvas.
- **Manual check still needed.** Mouse hover (yellow outline, pointer cursor, door arc on hover) cannot be driven by
  Playwright in this setup; it is unit-tested only.

## Addendum D: ceiling selection (owner decision 2026-11-03)

Owner: "the ceiling must be hoverable and click-selectable like a wall." This extends part C.

- **Target.** A new `ShellSelection` kind `{kind:'ceiling'}`. There is one ceiling target: the flat ceiling, the
  dropped-ceiling areas (top and riser) and the whole-room ceiling frame (top and riser) all select it. They share
  one material (`scene.ceiling`), and the ceiling sheet (`CeilingTab`) edits that single surface; areas have no
  material or settings of their own in the editor, so separate targets would open the same sheet.
- **Rules.** `sameShell` (kind only), `pruneShell` (always kept, like the floor), `shellTargets` (no target fields:
  the ceiling sheet has none), `shellLabel` → "Tavan" / "Ceiling" (`editor.shell.ceiling`). Selection, mutual
  exclusion, Esc, X and the live-region announcement ("Tavan seçildi", "Seçim bırakıldı") reuse part C unchanged.
- **Pickable only when visible.** The ceiling meshes get the shell handlers only when the view is editable (not
  read-only, walkthrough or plan, as part C), and a `raycast` gate: they are hit only while the ceiling's shared fade
  (`shellFade.ceiling`, the `surfaceVisible` hysteresis + damp) is at least 0.5. From a camera above the ceiling
  (default 3D, dollhouse, top views) the ceiling is faded out and not hit, so clicks fall through to what is behind
  and a click on nothing still reaches `onPointerMissed`. A visible ceiling that is clicked is a hit, so
  `onPointerMissed` does not fire for it (r3f only calls it when no handler object was hit). The handlers also check
  the same fade (`enabled`), like a faded wall (B1).
- **Frontmost.** The usual `frontmost` + `takeClick` rule: a ceiling light, an item, an opening or a wall in front
  wins; the ceiling never acts on a click another handler took.
- **Rims.** The wall-top rims (`shell-roof-band`, `shell-roof-corner`) and the ceiling's shadow casters stay
  `raycast={() => null}`: they are wall/roof caps seen from outside, never the ceiling.
- **Look.** Hover/selected outline: the floor polygon at `ceilingHeight − 0.005`, in the item colours (yellow /
  red), drawn like `FloorOutline`. It is hidden while the ceiling is faded, so a selected ceiling does not leave a
  floating line in a top view.
- **Toolbar.** Label "Tavan"; "Malzeme" opens the ceiling sheet (`openSheet('ceiling', {target: {kind:'ceiling'}})`);
  X "Seçimi bırak". Delete/Backspace shows the polite notice "Tavan silinemez." / "The ceiling cannot be deleted."
  (`editor.shell.cannotDelete.ceiling`), as for walls.
- **Touch.** No hover; a tap passing `isClick` selects; a drag orbits.
- **Tests.** Unit: the pure rules for `ceiling`, the ceiling raycast gate and handlers in RoomShell (visible vs
  faded, read-only), the toolbar's Malzeme, the Delete notice. e2e (desktop + mobile): from the wall elevation view
  (an eye-level camera inside the room, where the ceiling is visible) a click on the ceiling shows the "Tavan"
  toolbar and Malzeme opens the ceiling sheet; from the 3D top view (ceiling faded) a click at the same room point
  selects the floor, not the ceiling.

### Implementation notes D (2026-11-03)

- **Rules.** `shellSelection.ts`: kind `ceiling` in `ShellSelection`, `pruneShell` and `shellLabel`; `sameShell` and
  `shellTargets` needed no change (kind-only equality; the ceiling sheet has no target field). The Delete notice key
  comes from the existing `editor.shell.cannotDelete.${kind}` path in `editorShortcuts.ts`.
- **RoomShell.** One `ceilingPick` prop set spread on the flat ceiling (now named `shell-ceiling`), the dropped-area
  tops and risers and the frame tops and risers: when interactive, `raycast = ceilingRaycast` (calls
  `Mesh.prototype.raycast` only while `ceilingSolid()`, i.e. `shellFade.ceiling >= 0.5`) plus
  `shellHandlers({kind:'ceiling'}, {enabled: ceilingSolid})`; otherwise `raycast={() => null}` as before. A hidden
  ceiling therefore never appears in r3f's intersections, so `onPointerMissed` and the floor behind keep working. The
  wall-top rims (`shell-roof-band`, `shell-roof-corner`) and shadow casters are unchanged (`raycast={() => null}`).
- **Look.** `CeilingOutline`: the polygon `Line` at `ceilingHeight − 0.005` in a group named `ceiling-outline`, whose
  `visible` follows `ceilingSolid()` per frame. Dropped areas are not outlined separately (one target). The outline
  follows the floor polygon at full ceiling height, so over a perimeter dropped area or ceiling frame it floats above
  the lowered surface (review 2026-11-03: accepted).
- **Ties.** A flush or recessed ceiling spot whose face lies exactly in the ceiling plane would tie with the ceiling.
  `ceilingRaycast` adds `CEILING_HIT_BIAS` (1 mm) to every ceiling hit's distance, so the item is always frontmost.
- **Toolbar.** `ShellSelectionActions`: label "Tavan", Malzeme → `openSheet('ceiling', {target: {kind:'ceiling'}})`,
  X. No Sil button (like walls and the floor).
- **i18n.** `editor.shell.ceiling` ("Tavan" / "Ceiling"), `editor.shell.cannotDelete.ceiling` ("Tavan silinemez." /
  "The ceiling cannot be deleted.").
- **Tests.** Unit: `shellSelection.test.ts` (sameShell, targets, prune, label), `shellPointer.test.tsx` (every ceiling
  part shares the gate and selects `{kind:'ceiling'}`; the gate skips the raycast below 0.5 fade; a faded click
  selects nothing; a lamp in front wins; hover; no events read-only / walkthrough), `ShellSelectionToolbar.test.tsx`
  (label, no Sil, Malzeme opens the ceiling sheet and keeps the selection), `editorShortcuts.test.tsx` (Delete
  notice). e2e `shell-selection.spec.ts` "the ceiling selects…" (desktop + mobile): ELEVATION of wall 0 (ceiling
  visible) → click a ceiling point found on the bare canvas → "Tavan" toolbar, live region "Tavan seçildi", outline;
  Delete notice (desktop); Malzeme opens the "Tavan" sheet; X; then TOP_3D (ceiling faded) → a click on a ceiling
  point selects the floor. Evidence: `58-evidence/shell-ceiling-toolbar.png` (desktop only). `shell-floor-toolbar.png` was dropped (and its
  e2e screenshot line removed) to keep the folder at 8 PNGs: the floor toolbar is the wall toolbar's Malzeme + X.
- **Manual check.** Mouse hover on the ceiling (yellow outline, pointer cursor) is unit-tested only, as in part C.
