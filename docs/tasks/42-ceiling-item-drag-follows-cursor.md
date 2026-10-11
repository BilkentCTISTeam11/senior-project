# 42 — A dragged spot (any ceiling item) stays under the cursor

Status: done (uncommitted on feature/editor). ClickUp: "Editör: Spot ışık sürüklerken belli bir noktadan sonra
imleçle uyumu kayboluyor" (`z8tj1hbruk`).

## Cause

`Draggable` (`apps/web/src/editor/three/PlacedItemMesh.tsx`) followed a CEILING item on a horizontal plane at the
item's own height (~2.7 m).

- **What the user aims at:** the floor, which is where the light lands.
- **Where the item went:** the ceiling-height plane meets the pointer ray well short of that floor point, and the gap
  grows the farther the drag goes.
- **Getting stuck:** soon the hit left the room and `clampFootprintToPolygon` pinned the item to the edge. That is
  the reported "it can't go any further".
- **Reproduced in Chrome before the fix:** releasing over the front of the floor left the spot stuck on the ceiling's
  front edge.

## Fix

- **New helper `ceilingDragTarget`** (`apps/web/src/editor/three/ceilingDrag.ts`):
  - A ceiling item goes straight above the floor point under the cursor.
  - No grab offset is kept, so the item jumps once on grab to sit over the cursor's floor point.
  - When the ray cannot reach the floor (aiming up, or almost parallel to it), it falls back to the plane at the
    item's height.
  - If neither plane works, it returns null and the item stays put.
- **`FloorTargetMarker`:** while a selected ceiling item is being dragged, a small red ring on the floor shows the
  point it is going to.
- **Unchanged:** the floor, surface and wall item paths, the height handle, and the room clamp.

## Tests

- **Unit** (`ceilingDrag.test.ts`, 3 tests):
  - the floor point wins over the item-height plane (the old plane would have stopped 3.6 m short);
  - an upward ray falls back to the item-height plane;
  - a near-parallel ray returns null.
- **Manual, in Chrome** (a spot in an existing room, nothing saved):
  - the front-floor drag that used to stick now lands with the light pool under the cursor;
  - in a top view, drags to the middle and to a point near a wall follow the cursor;
  - a drag out of the room stops in the corner, and dragging back to the middle works;
  - a coffee table drag still keeps its grab point;
  - undo restored the room.

## Notes

- **Grabbing the spot is hard.** The spot is 9 cm, so it is easy to miss, and a missed press orbits the camera. On a
  selected spot the height handle sits over the item itself, so a drag there changes the height instead of moving
  it. This is worth a follow-up, for example a larger hit area for small ceiling items.
- **Ring not seen in the browser:** the floor ring was not observed, because the automated drag gives no frame in the
  middle of a drag.
