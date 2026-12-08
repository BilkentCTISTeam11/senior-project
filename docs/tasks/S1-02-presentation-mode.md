# S1-02 — Presentation mode (clean shot)

Status: in-progress (architect review 1 folded in; owner approved P1-P4 as recommended, 2026-12-08)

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
