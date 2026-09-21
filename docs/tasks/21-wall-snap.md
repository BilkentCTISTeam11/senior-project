# 21 — Floor furniture snaps to walls like a magnet (zero gap)

Status: done — committed as "feat(scene-engine,web): floor furniture snaps to walls (task 21)". ClickUp: "Editör: eşyalar duvara mıknatıs gibi yapışsın (snap, 0 boşluk)"
(`z8tj1h8wzw`): "Eşyalar duvara yanaştığında belli bir yakınlıktan sonra aradaki boşluk mıknatıs çekercesine
kapanmalı ve duvar ile ürün arasındaki mesafe 0 olmalı."

## Background (verified)

- WALL items already sit against their wall (`x = start + dir·t + inwardNormal·depth/2`). The gap is for
  **FLOOR** items: `Draggable` in `apps/web/src/editor/three/PlacedItemMesh.tsx` moves them freely on the floor
  plane and calls `moveItem(id, {x,y,z}, wallIndex)` (`editor.store.ts`) with no wall snapping. SURFACE and
  CEILING items must not snap to walls.
- Walls now have a body that grows **outward** (task 15), so the room's inner faces are exactly the authored
  polygon: "flush" means the item's footprint edge touches `wallsOf(polygon)[i]`'s line.
- Floor items have a rotated rectangular footprint: `footprintCorners({cx,cz,width,depth,rotationY})` in
  `packages/scene-engine/src/geometry.ts` (local x → world `(cos r, −sin r)`, local z → `(sin r, cos r)`).
- Validation treats an item touching a wall as fine as long as it is inside within a tiny tolerance — do not
  leave the footprint 1e-16 outside because of float error.
- The measurement labels (task B6) round to whole cm; a ≤ 1 mm residual gap shows as "0 cm".

## What to build

1. **`packages/scene-engine/src/snap.ts`** (new, pure, exported from `index.ts`):
   `snapFootprintToWalls(footprint: Footprint, polygon: readonly Vec2[], threshold = SNAP_THRESHOLD): { cx: number; cz: number; walls: number[] }`
   with `SNAP_THRESHOLD = 0.12` m and `SNAP_INSET = 0.0005` m (exported).
   - For each wall of `wallsOf(polygon)`: the footprint's half-extent along the wall's inward normal is
     `hw·|n·ex| + hd·|n·ez|` (ex, ez = the footprint's rotated local axes). `gap = dot(center − wall.start, n) −
     extent`. If `0 ≤ gap ≤ threshold` **and** the footprint's projection onto the wall direction overlaps the
     wall's segment (`[0, wall.length]`, with the footprint's own half-extent along `dir`; no snapping to the
     infinite plane of a far-away or non-facing wall — matters in the L-shaped room), snap: shift the centre by
     `−n·(gap − SNAP_INSET)` so the residual gap is exactly `SNAP_INSET`.
   - Apply walls in order of increasing gap, **re-evaluating** the gap for each next wall after the previous shift
     (a corner snaps to two walls; a non-perpendicular corner must not overshoot). Return the new centre and the
     indices of the walls it snapped to. `gap < 0` (already penetrating) is left alone — validation reports it.
2. **Store:** extend `moveItem(id, position, wallIndex?, options?: { snap?: boolean })`. When `snap` is true and
   the item's anchor is `FLOOR`, run `snapFootprintToWalls` on the *target* footprint (product width/depth, the
   item's facing from `placedItemRotationY`) and store the snapped `x/z`; keep `y` as today (raised-floor levels
   from task 14 are unchanged). Default `snap: false`, so `addItem`, tests and other callers behave as before.
3. **`Draggable` (`PlacedItemMesh.tsx`):** pass `snap: !event.altKey` for FLOOR items on every drag move — holding
   **Alt** moves freely (like the existing Alt handling on the floor's pointer-down); document it in the
   walkthrough hint / a tooltip only if there is an obvious existing place (no new UI required). Keep the task-12
   single-undo-entry drag behaviour and the `dragging` / `dragStartScene` mechanics intact.
4. No schema/API change. Do not touch wall geometry, visibility or lighting.

## Tests (browser-less)

`packages/scene-engine/src/snap.test.ts`: 6×5 rectangle — an item 8 cm from the wall snaps to a residual gap of
exactly `SNAP_INSET`; 15 cm does not move; rotated 30° and 45° items use the OBB extent (the *corner* touches);
a corner position snaps to both walls; an item already overlapping the wall (`gap < 0`) is untouched; the
threshold parameter is honoured; L-shaped room `[[0,0],[6,0],[6,3],[3,3],[3,5],[0,5]]` — an item near the notch's
inner corner snaps to the wall it actually faces but **not** to the collinear extension of a wall whose segment it
does not overlap; returns the snapped wall indices. `editor.store.test.ts`: `moveItem` with `{snap:true}` snaps a
FLOOR item, ignores SURFACE and WALL items, and `{snap:false}`/default leaves the position exactly as given.

## Out of scope

Snapping to other furniture, rotation snapping, a snap highlight/animation, touch-specific behaviour, changing the
threshold per product, wall items, ceiling items.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; rebuild the engine (`pnpm --filter @keyif/scene-engine build`) and
re-run typecheck; `pnpm --filter @keyif/web test:e2e --project=desktop e2e/editor.spec.ts e2e/raised-floor.spec.ts`.
Do **not** commit. Report what changed and what I should look at: drag a sofa towards a wall — within ~12 cm it
jumps flush and the measurement label reads 0 cm; hold Alt to move freely; rotated furniture; a corner; the L-shaped
room's notch; undo after a drag is one step.
