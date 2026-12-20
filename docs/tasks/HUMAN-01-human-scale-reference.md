# HUMAN-01: 165 cm human scale reference in the 3D room editor

Status: implemented on `claude/project-thread-bh0a2m`, awaiting review. Open decisions below are Ulaş's.

## Goal

Customer feedback: users cannot judge from the 3D view whether a product (a pendant lamp, a wall cabinet, a shelf) would hit their
head or how big it really is in the room. Add a toggleable, scale-accurate human figure, 1.65 m tall, to the editor's 3D view.

## Inputs

- Editor 3D scene: `apps/web/src/editor/three/Viewport.tsx` (`SceneContents`), items drawn by `PlacedItemMesh`.
- The "Ölçüleri göster" group of the "Özelleştir" menu (`apps/web/src/editor/chrome/ToolRail.tsx`), backed by the
  `measurements` view preference (`apps/web/src/editor/measure.ts`, persisted to `localStorage` under `keyif.editor.measurements`).
- Floor levels: `floorElevationAt` on the `effectiveRoom` (the same room the walkthrough uses for its eye height).

## Behaviour

- A fourth choice in "Ölçüleri göster": "İnsan ölçeği (165 cm)" / "Human scale (165 cm)". Off by default, remembered per browser
  like the other three. It is a view preference only: never saved in the scene, never dirty, never in undo.
- The figure is a plain, neutral grey human silhouette built in code (no third-party asset, so no licence entry), exactly 1.65 m
  from the floor to the top of the head, with a "165 cm" label above the head.
- Placement (`apps/web/src/editor/three/humanReference.ts`, pure and unit tested):
  - With a placed item selected: a CEILING item puts the figure directly under it (the head-clearance question); a WALL item puts
    it in front of the item; a kitchen run or slot member, in front first; a SURFACE guest is judged by its host (the figure stands
    next to the sideboard, not the vase); other items put it beside the item (right, then left, then front, then back). The figure faces the item.
  - Without a selection: at the room's centre (the nearest point inside the floor that fits, for L-shaped rooms).
  - A spot is used only when a 25 cm radius around it lies inside the floor outline; otherwise the next candidate is tried.
  - The figure stands on the floor level at that spot (raised areas and designed floor levels included), sampled over its
    floor disc, highest wins, so at a step it stands on the upper level.
  - Known limit: only the floor outline is checked, not other furniture, so the figure can overlap a neighbouring item.
    During an unsaved 3D area edit it uses the saved raised areas.
- The figure never takes a pointer event (raycast off), casts no shadow, and is tagged `renderExclude('helper')` so the
  photoreal render and the bake leave it out.
- Hidden in the walkthrough (the user is the person there), in the 2D floor plan (a separate view), and in presentation mode.

## Files

- New: `apps/web/src/editor/three/humanReference.ts` (+ test), `apps/web/src/editor/three/HumanReference.tsx`.
- Changed: `apps/web/src/editor/measure.ts` (+ test), `apps/web/src/editor/chrome/ToolRail.tsx`,
  `apps/web/src/editor/three/Viewport.tsx`, `apps/web/src/i18n/locales/{tr,en}.json`.

## Acceptance criteria

1. The menu shows the new choice; toggling it shows and hides the figure, and the choice survives a reload.
2. The figure's top is 1.65 m above the floor it stands on (unit test on the geometry's bounding box).
3. Selecting a ceiling lamp moves the figure under it; a wall item, in front of it; a floor item, beside it; never outside the room.
4. Clicking on the figure does not select it and does not block selecting what is behind it.
5. Not shown in walkthrough, floor plan or presentation mode; not in the render or bake output.
6. An old stored preference (`'true'`, or an object without the new key) leaves the figure off.

## Not in scope / not to touch

- The product page 3D viewer (`ProductViewerCanvas.tsx`): its auto-fit camera would need its own design. Follow-up.
- Mobile: has no 3D room view.
- Dragging the figure; choosing another height.
- Scene schema, API, server validation.

## Decisions for Ulaş (not signed off)

- D1: Height fixed at 165 cm (the customer's number) vs. a selectable height (e.g. 165 / 175 / custom). Implemented: fixed.
- D2: Visible in presentation mode and in screenshots? Implemented: hidden in presentation mode; shown in a normal editor
  screenshot when the toggle is on.
