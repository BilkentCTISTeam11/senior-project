# 53 — Interior walls and columns: drag, baseboard, wall pickers

Status: done
Branch: `feature/editor-fixes` (same worktree, DB, ports as 52: API 3011, Vite 5183)
Depends on: 52 done
ClickUp:
- z8tj1hgku5: drag an interior wall or column with the cursor.
- z8tj1hgku7: baseboard on interior walls and columns.
- z8tj1hgku8: interior walls and columns in the wall pickers.

Context:
- PR #19 task 40: structures are `RoomDocument.structures`, edited in `StructuresTab.tsx`,
  validated by `validateStructures`, saved by `PATCH /rooms/:id`.
- Tasks 50-E and 51-B: interior-wall openings (`structureOpenings`) and
  `SceneDocument.structureFinishes`. Read `docs/tasks/50-*.report.md` and `51-*.report.md` first.

## A. Drag with the cursor (z8tj1hgku5)

- In the 3D view (orbit and dollhouse), and in the floor plan if it is simple, press on a column
  or interior wall and drag. It moves on the floor plane with the grabbed point under the cursor.
  Rotation stays the same.
- Live feedback uses `structureDrafts`, the same path the panel uses for typed values. On
  release, PATCH `structures` once. Invalid positions follow `validateStructures` (outside the
  room, blocking a door/window, swing): show the issue, then snap back to the last valid spot,
  or refuse the drop. Pick one rule and say which.
- An interior wall attached to a room wall (task 40 "attached") stays attached: it slides along
  its room wall only. A free wall or a column moves freely, clamped to the room.
- Openings in an interior wall (50-E) move with it, since their offset is along the wall.
- A plain click (not a drag) still selects the structure / opens its card, as today. Keep the
  click-vs-drag threshold used elsewhere.
- Furniture is not pushed; normal collision issues apply after the drop.

## B. Baseboard (z8tj1hgku7)

- When the scene has a baseboard (`scene.baseboard`, task 13), every column and interior wall
  gets one too, automatically. Same height, thickness and material. Its corners meet like the
  room walls' (`baseboardGeometry` corner logic): mitred or butted, with no gaps or overlaps.
- Interior walls: both long faces and the two ends. Cut at floor-level openings (doors) from
  50-E, solid under windows, as on room walls. Where an interior wall meets a room wall or
  another structure, no strip goes inside the other body.
- Columns: all faces. A round column gets a ring.
- Add the geometry to `scene-engine` (`baseboardGeometry` or a sibling) with unit tests. Render it
  in `RoomShell`.

## C. In the wall pickers (z8tj1hgku8)

The wall pickers:
- the wall-material target chips and "Duvar seç" in the wall sheet (`WallTab`);
- the openings tab's wall pick (50-B already accepts interior walls by click).

- Add interior walls and columns as targets in the wall sheet, after "Duvar N":
  - "İç duvar N" and "Kolon N" chips, numbered as in `StructuresTab`.
  - Clicking one in "Duvar seç" mode works too.
  - The material goes to `scene.structureFinishes` (`setStructureMaterial`), the same data the
    Kolon & duvar card writes, so both places stay in sync.
- The openings flow already lists and accepts interior walls (50-E). Make sure columns there show
  the "kolona eklenemez" notice and are not offered as door/window hosts.

## Tests

- Unit:
  - structure drag math: attached slide, free clamp, openings moving along;
  - baseboard geometry for an interior wall (both faces + ends, door cut) and for columns
    (rect + round);
  - store routing of wall-sheet targets to `setStructureMaterial`.
- Playwright (`--workers=1`, mobile + desktop):
  - drag a column and save, then reload;
  - turn the baseboard on and check it exists on an interior wall (e.g. via the scene/room API
    or a test id);
  - pick "İç duvar 1" in the wall sheet, apply a paint and check `structureFinishes`.

## Checks / Don't / Report

As in 52. Report: `docs/tasks/53-interior-walls-and-columns.report.md`, then print
`REPORT READY: 53`.
