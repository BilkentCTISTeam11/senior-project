# 53 — Report: interior walls and columns (drag, baseboard, wall pickers)

Implemented by Claude: Codex is at its usage limit until 21:09, and the user asked to go on
without it. Branch `feature/editor-fixes`, on top of 52.

## A. Drag with the cursor (z8tj1hgku5)

- Press on a column or interior wall in the 3D view (orbit, top-down or dollhouse; not floor plan
  or walkthrough) and drag. It follows the floor-plane point under the ray, so the grabbed spot
  stays put, with no rotation. A move under 2 cm is still a click, which selects the card as
  before.
- `draggedStructure` (`editor/structures.ts`):
  - an interior wall attached to a room wall slides along that wall only, kept half its
    thickness inside the wall's ends;
  - a free wall or a column moves freely and is clamped into the room by the same
    nearest-valid-centre clamp items use (52-A).
- Live feedback goes through `structureDrafts`, the panel's own path. The base is the saved room
  layout, so a card's unsaved typed values are never saved by a drag.
- **Drop rule:** the moved layout is checked with `validateStructures`. A refused drop (outside the
  room, blocking a door/window, in a door swing) **snaps back** to the saved position, and the
  reason shows in a red banner for 4 s. A valid drop asks the page to PATCH
  `structures` (`requestStructureMove`). `useStructureMovePersister` does the PATCH outside the
  canvas and snaps back with the server's message if that fails.
- Doors/windows in an interior wall (50-E) move with it, since their offset is along the wall.
  Furniture is not pushed.

## B. Baseboard (z8tj1hgku7)

- `structureBaseboards(room, height, thickness)` in `scene-engine/extrude.ts`. When
  `scene.baseboard` is on, the same strip (height, thickness, colour) runs round every column
  and interior wall automatically.
  - It follows the outline offset by the thickness, so the corners mitre like the room walls'.
  - A round column gets a ring.
- Cuts:
  - at floor-level openings in an interior wall, on both faces, with closed ends; solid under
    windows;
  - where another structure meets the face, so the strip never runs inside another body;
  - an edge whose strip would sit outside the room (an attached wall's end against its room
    wall) is left out.
- One small visual seam: at a T junction the two strips meet with closed ends, leaving a
  thickness-sized gap in the inner corner instead of a mitre. Unit-tested geometry otherwise.
- Rendered in `RoomShell` (named `structure-baseboard-<id>`), with a shadow caster.

## C. In the wall pickers (z8tj1hgku8)

- The wall sheet's target chips list "İç duvar N" and "Kolon N" after the room walls, numbered
  as in Kolon & duvar.
  - `wallTarget` can now be `structure:<id>`.
  - Picking a material for such a target writes `scene.structureFinishes`
    (`setStructureMaterial`), the same data the structure card writes (51-B), so the two places
    stay in sync.
- The wall sheet's "Duvar seç" also takes a click on a column or interior wall, with a hover
  highlight. The targeted structure stays highlighted while the wall sheet is open.
- Door/window picking (50-B/E) already accepted interior walls and refused columns with a notice.
  That is unchanged.

## Tests and checks

- Unit tests:
  - `structureOpenings.test.ts` +4: baseboard round a free wall, door cut on both faces,
    attached end and crossing wall left out, round column ring;
  - `structures.test.ts` +2: attached slide with end clamp, free column clamp;
  - `editor.store.test.ts` +1: material pick on a structure targets it.
- Browser, new `interior-walls.spec.ts`:
  - drag a column (desktop): saved and kept after reload;
  - baseboard meshes exist round an interior wall and a column;
  - the wall sheet lists and paints "İç duvar 1" (`structureFinishes` saved, `walls` untouched).

- `pnpm lint && pnpm typecheck && pnpm test`: pass.
  - Vitest: engine 268, web 257, schema 19, API 18, jobs 13, worker 8.
  - Mobile Jest: 469/469.
- Playwright (`--workers=1`, mobile + desktop): `interior-walls`, `structure-materials`,
  `opening-products`, `editor-visible-bugs` and `surface-products` gave **21 passed**, 0 failed.
  3 were skipped: the mouse-drag tests run on desktop only, by design.

## Manual test steps

1. Add a column and an interior wall (Kolon & duvar). Close the panel and drag each in orbit
   view. They follow the cursor and stay in the room. An attached interior wall only slides
   along its room wall. Drop a column onto a door: it snaps back with the reason. Reload: the
   new positions are kept.
2. Turn the baseboard on in the wall panel. Columns and interior walls get it on every face,
   cut at an interior-wall door, with no strip inside a crossing wall.
3. In the wall panel, pick "İç duvar 1" (or use "Duvar seç" and click it) and choose a paint. It
   changes, and the Kolon & duvar card shows the same material.

## Not done / open

- The inner-corner seam at T junctions (above).
- Structure drag in the 2D floor plan (it is a plain SVG view without drag handling).
