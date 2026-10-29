# 44 — No gap where the roof meets a wall at a room corner

Status: done (uncommitted on feature/editor). ClickUp: "Editör: Oda köşesinde tavan/duvar birleşiminde açıklık
görünüyor" (`z8tj1hbu56`).

## Cause (reproduced in Chrome)

In the dollhouse view, the walls nearest the camera fade out, but the roof slab (`ceilingTop`) was a single piece.
It stayed at 0.85 opacity all the way out to the wall body's outer line. The convex corner block went with
whichever neighbouring wall faded. The result was three visible problems:

- **Floating edge:** the roof edge over a faded wall hung in the air.
- **Overhang:** the roof stuck out past the end of the visible wall.
- **Hole:** there was a 10 × 10 cm hole under the corner. The single-sided slab edges let the background show through.

## Fix

**Geometry** (`packages/scene-engine/src/extrude.ts`): the roof is split into pieces that each fade with what they
sit on.

| Piece | Covers | Fades with |
| --- | --- | --- |
| `ceilingTop` | the room's own footprint, plus a thin face along every inner wall line | the dollhouse mode only |
| `roofBands[i]` | wall `i`'s body: top, outer edge, both end faces | wall `i` |
| `CornerMesh.roof` | a convex corner block: top and its two outer edges | the corner block (either neighbouring wall) |

- **No gaps or overlaps:** the tops tile the outer polygon exactly.
- **Closed edges:** the inner-line faces and the end faces close the slab wherever a neighbouring piece has faded.
- **Removed:** `ceilingEdge` / `CeilingEdgeStrip` are gone. `RoofBand` is new.
- **`crossSection`:** takes an optional `base` height. Its output is unchanged for the existing wall end caps.

**Rendering** (`apps/web/src/editor/three/RoomShell.tsx`):

- **Wall bands:** each one is rendered in its wall's fade group.
- **Corner squares:** each one is rendered in its corner's group.
- **Dollhouse only:** both use `base: 0` outside the dollhouse view, the same as the old edge strip.
- **Shadows:** the shadow casters now use the new pieces.

## Tests

- **Unit** (`extrude.test.ts`, replacing the old `ceilingTop`/`ceilingEdge` tests), for both the rectangle and the
  L-shaped room:
  - the tops tile the outer footprint, and the room part matches the room area;
  - the room part's inner-line faces span the full perimeter;
  - each wall band has an outer edge and two end faces, and each corner square has its two outer edges;
  - every piece is wound toward its normals.
- **Manual, in Chrome** (dollhouse view of an existing rectangular room, camera only, nothing edited):
  - the roof over the faded front walls now fades with them;
  - the roof ends flush with the visible walls at both side corners;
  - the closed slab edge shows at the front, with no hole;
  - a second camera angle looks the same;
  - the plain 3D view is unchanged.

## Not covered

The L-room's concave corner was not checked in the browser. Changing the room shape would persist to the user's
room, and the account is at its room limit. The unit tests cover the L shape.
