# 45 — The room's top and bottom show their thickness like the walls

Status: done (uncommitted on feature/editor). ClickUp: "Editör: Odanın üst ve alt kısmı yan duvarlar gibi
görünmüyor" (`z8tj1hbruj`).

## Before

Before this task, the walls showed their thickness in every camera mode, but the floor and ceiling slabs did not:

- **Floor slab:** its underside and edge showed only in the dollhouse view. They also stopped at the inner wall line,
  10 cm short of the walls' outer faces.
- **Ceiling:** once the camera rose above it in 3D or 3D-top, it vanished entirely. Nothing marked its thickness on
  top of the walls.

## Change

Task 44's split, applied to the floor, plus the ceiling's cut shown in more modes.

**Geometry** (`packages/scene-engine/src/extrude.ts`):

- **`floorBands`:** per wall, the floor slab under the wall body: top, bottom, outer edge and both end faces.
- **`CornerMesh.floor`:** the slab under each convex corner block.
- **Floor coverage:** the floor slab now reaches the wall body's outer line, and its underside tiles that footprint
  exactly.
- **`roofBands`:** each band also has a face toward the room. It shows the ceiling slab's 4 cm cut when the room part
  of the roof is hidden.

**Rendering** (`apps/web/src/editor/three/RoomShell.tsx`):

| Piece | Shown | Fades with |
| --- | --- | --- |
| floor underside and edge, under the room | every mode | — |
| floor band, corner floor | every mode | its wall or corner |
| roof band, corner roof (the ceiling's cut over the walls) | every mode except the walkthrough | its wall or corner |
| roof over the room | dollhouse only (unchanged) | — |

## Tests

- **Unit** (`extrude.test.ts`):
  - the floor underside tiles the outer footprint, and the band and corner tops close exactly the ring under the walls;
  - each floor band has an outer edge and two end faces, and each corner piece has two outer edges;
  - every piece is wound toward its normals (rectangle and L-shaped room);
  - the roof band test now counts the face toward the room.
- **Manual, in Chrome** (the user's room, camera only):
  - **3D:** the floor slab's 10 cm edge shows and meets the wall end at the corner.
  - **3D-top:** all four walls are topped by the ceiling's cut, continuous round the corners.
  - **Dollhouse:** unchanged from task 44, and the floor slab now shows.
  - **Walkthrough:** the interior is unchanged.

## Not covered

- **View from below:** the orbit camera cannot go below the floor, so the floor's underside was checked by the unit
  tests only.
- **L-shaped room:** checked by the unit tests only. The account is at its room limit.
