# 40 — Columns and interior walls in the room

Status: done (uncommitted on feature/editor). ClickUp: "Editör: Odaya kolon ekleme özelliği" (`z8tj1hbrua`).

The user widened the scope on 2026-10-10: besides columns, rooms also need walls that jut into the room. Both had to
be built.

## Decision: one concept, two kinds

A column and an interior wall are both **a footprint extruded from the floor to the ceiling**. They share:

- the schema;
- drawing;
- collision;
- snapping;
- the walkthrough;
- the API.

Only the editor presents them differently.

- **`RoomDocument.structures?: RoomStructure[]`** (`packages/scene-schema`) holds
  `{ id, kind: 'COLUMN' | 'WALL', shape: 'RECT' | 'ROUND', x, z, width, depth, rotationY }`.
  - `x`/`z` are the centre.
  - A WALL is always `RECT`: `width` is its length and `depth` its thickness.
  - A `ROUND` column has diameter `width`.
- **Optional, no schema bump.** A room without structures stores no `structures` key, so older documents, templates,
  test fixtures and the mobile client are unchanged.
- **Height.** There is no height field; structures always run floor to ceiling. Half-height walls would be a separate
  feature.
- **Wall-mounted items.** A wall-anchored item (a painting, a TV) cannot hang on an interior wall yet, because wall
  anchors index the room polygon's walls. This is a follow-up.

## Engine (`packages/scene-engine/src/structures.ts`, new)

**Geometry**

- `structureCorners`: a CCW outline; 24 segments for a round column.
- `structureFootprint`.
- `structureFaces`: the sides of a rectangular structure as wall segments with an outward normal. They have negative
  indices, so they never match a door or window.

**`validateStructures` rules**

| Code                       | Rule                                                                         |
| -------------------------- | ---------------------------------------------------------------------------- |
| `TOO_MANY_STRUCTURES`      | At most 20 per room.                                                         |
| `STRUCTURE_SHAPE`          | A WALL must be RECT.                                                         |
| `STRUCTURE_SIZE_RANGE`     | Column sides 10–300 cm. Wall length 20–3000 cm, thickness 5–50 cm.           |
| `STRUCTURE_OUTSIDE`        | Must lie inside the room, with a 1 mm tolerance so a flush wall is accepted. |
| `STRUCTURE_BLOCKS_OPENING` | Must not cover a door/window frame or a window sill.                         |
| `STRUCTURE_DOOR_SWING`     | Must not stand in an inward door's swing.                                    |

Structures **may overlap each other**: L and T walls, or a column built into a wall.

**Attached interior walls**

- `interiorWallFromAttachment(polygon, { wallIndex, offset }, { length, thickness })` builds the wall square to its
  room wall, running into the room.
- `wallAttachmentOf` is the inverse. It works within a few mm, so stored values still read as attached.
- `reanchorStructures(structures, oldPolygon, newPolygon)` handles a room resize:
  - An attached wall stays on its room wall. The point where it meets the wall keeps its place: it is projected onto
    the moved wall and clamped to the wall's length.
  - Columns and free walls keep their place relative to the room's min corner.
  - If the wall count changes, nothing is re-attached.

**Wiring into existing code**

- **Mesh:** `extrudeRoom` returns `structures: StructureMesh[]`, made by `structureMesh(s, h)`:
  - floor-to-ceiling sides with UVs in metres;
  - smooth radial normals on a round column;
  - a top face at ceiling height.
- **Validation:** `validateScene` adds a new **BLOCK** `STRUCTURE_COLLISION` for any non-rug item that overlaps a
  structure, whatever its anchor (floor, wall, surface or ceiling). Structures are also walkway obstacles.
- **Snapping:** `snapFootprintToWalls(..., extraWalls)` pulls floor items flush against structure faces. Round columns
  have no flat face, so they do not snap.
- **Walkthrough:** `clampMoveToPolygon(..., obstacles)` keeps the walker 25 cm away from structures and slides them
  along their edges.

## API (`apps/api/src/rooms`)

**Requests.** `structures?: unknown` is accepted on create rect, create polygon and PATCH; templates carry theirs over.

**Validation in `buildDocument`:**

- Parsed with zod. A schema failure returns `400 STRUCTURE_INVALID` with `STRUCTURE_SCHEMA` details.
- Shifted to the room origin. They are not rounded like the areas: a wall attached at an angle must stay exactly on its
  room wall.
- Checked with `validateStructures`. A failure returns `400 STRUCTURE_INVALID` with the engine's issues.

**PATCH behaviour:**

- `structures` omitted: they are kept.
- `structures: []`: all are removed.
- Only `floorPolygon` sent: `reanchorStructures` is applied.
- Openings changed: the opening checks run again. A new door behind a column is refused.

**Client.** `packages/api-client` was regenerated with `openapi:export` and `generate`. The diff also contains drift
from earlier tasks: bundle members, asset bounds and ceilingAreas were missing from it.

## Web

**New panel: "Kolon & duvar"** (tool menu, `sheets/StructuresTab.tsx`, logic in `editor/structures.ts`)

- "Kolon ekle" places a new 40×40 cm column at the room's area centroid.
- "İç duvar ekle" adds a 10 cm thick wall from the middle of the longest wall. Its length is the smaller of 120 cm and
  40 % of the room.
- **Column card:**
  - shape: Köşeli / Yuvarlak;
  - width and depth, or diameter for a round column;
  - centre X/Z;
  - angle, for square-edged columns only.
- **Interior wall card:**
  - placement: **Duvardan çıkan** (which wall, a slider plus a cm field for the position along it, length, thickness)
    or **Serbest** (centre X/Z and angle);
  - switching placement does not move the wall.
- Every keystroke is drawn live in 3D and on the plan (`structureDrafts` in the store). A card's issues show inline,
  and its button stays disabled while it has any.
- The save button ("Odaya ekle" / "Kaydet", or Enter) PATCHes only that card's change. "Geri al" drops the edit. The
  trash button removes the structure.
- Change detection is geometric. Only switching placement mode, or rounding a saved value to whole cm, does not count
  as a change.

**3D (`RoomShell`)**

- Structures are painted with the room's default wall material and never fade.
- They block clicks to whatever stands behind them.
- With the panel open, a click on one picks its card and highlights it.
- They have their own shadow casters.

**Elsewhere**

- **2D plan:** structures are drawn as solid dark polygons.
- **Walkthrough:** structures are obstacles.
- **Magnet:** `moveItem` passes `structureFaces`.
- **Ölçüler tab:** a resize that leaves a structure outside the room shows a localised message, "Bu ölçüyle bir kolon
  veya iç duvar sorun çıkarıyor: …".
- **Kapı & pencere tab:** a refused door/window says "Bu konumda bir kolon veya iç duvar var…".
- **i18n:** `editor.structures.*` and `editor.issues.STRUCTURE_COLLISION`, in tr and en.

## QA (2026-10-10, desktop Chrome, :5173)

A local QA user and a 5 × 4 m room with a door and a window were used. All 16 test cases pass.

| #   | Case                                                                                                                                            | Result |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | Panel opens from the tool menu; empty state text shown.                                                                                         | ✓      |
| 2   | Add a column: live preview at the room centre. "Odaya ekle" saves it, and the API document has it.                                              | ✓      |
| 3   | Square → round, diameter 50, Enter saves it. A smooth cylinder is drawn.                                                                        | ✓      |
| 4   | X = 480: the column pokes out, "Tamamen odanın içinde olmalı.", and the save button is disabled.                                                | ✓      |
| 5   | Column in the door swing: "Bir kapının açılma alanında kalıyor."                                                                                | ✓      |
| 5b  | "Geri al" returns the card and the 3D view to the saved column.                                                                                 | ✓      |
| 6   | Add an interior wall: from wall 1, the slider moves it live, switch to wall 4 (offset reset to the middle), length 200, saved.                  | ✓      |
| 7   | "Serbest" keeps the wall in place. Angle 30 rotates it, and since it stays inside, no false error.                                              | ✓      |
| 8   | A sofa added on the column: red box and "Bu eşya bir kolonun veya iç duvarın içine giriyor."                                                    | ✓      |
| 9   | Magnet, through the store's `moveItem(snap)`: back face 6 cm off the wall's face snaps to 0.5 mm; no issues.                                    | ✓      |
| 10  | 2D plan: the round column and the interior wall are drawn.                                                                                      | ✓      |
| 11  | Design saved (v2) and reloaded: column, wall and sofa are unchanged.                                                                            | ✓      |
| 12  | With the panel open, a 3D click on the column or wall picks and highlights its card. A reloaded wall reads as "Duvardan çıkan · Duvar 4 · 200". | ✓      |
| 13  | Room depth 400 → 320: the attached wall stays at z = 2 on wall 4, the column stays.                                                             | ✓      |
| 14  | Depth 210 (column outside): refused with the localised message.                                                                                 | ✓      |
| 15  | A door on wall 4 behind the interior wall: refused with "Bu konumda bir kolon veya iç duvar var…".                                              | ✓      |
| 16  | Trash on the column: "Kaldırıldı.", and it is gone from 3D. No console errors.                                                                  | ✓      |

**Fixed during QA:**

- "Geri al" wrapped onto two lines.
- Switching placement alone enabled the save button.
- The re-anchoring slid an attached wall along its wall when the wall's start corner moved. It now projects instead.
- The Ölçüler and Kapı & pencere errors were not localised.

**Automated tests** (all pass):

- engine: 220, including `structures.test.ts` (20 new);
- web unit: 178, including `editor/structures.test.ts`;
- API rooms e2e: 7, one new;
- lint and typecheck: clean.

The mobile `authScreens.test.tsx` timed out once under the full parallel run and passes alone (6/6). No mobile files
were changed.

## Known, not changed / follow-ups

- **Door/window placement:** a new draft door or window, and dragging one, do not avoid structures. Confirming is
  refused with a clear message, and the user drags it elsewhere.
- **Interior wall paint:** an interior wall has no separate paint; it uses the room's default wall material.
- **Dragging in 3D:** columns and walls cannot be dragged in 3D; they are edited from the panel.
- **Measurements:** the measurement overlay and item spacing do not count structures as neighbours.
- **Mobile:** the app ignores `structures`.
