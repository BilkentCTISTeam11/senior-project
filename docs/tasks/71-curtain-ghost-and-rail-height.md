# 71 Curtain fabric visible under its korniş, rod above the fabric

Status: implemented; checked in Chromium with real catalogue curtains on three walls, two of them facing the camera (3D, dollhouse, 3D top, wall view).

## Goal

After adding a curtain, both the rail and the fabric are seen, and the rod does not cut through the fabric.

## Causes

1. In ORBIT and DOLLHOUSE a wall between the camera and the room fades to 0, and the curtain (a WALL item) fades with it. A ceiling
   korniş follows the ceiling and never goes under 0.3, so the track hung there with no fabric.
2. A wall rail over a window (sill 0.9 m, height 1.2 m) is created at 2.25 m. A 2.50 m curtain is clamped to the floor, so its top
   stood 25 cm above the rod.

## Decisions

- A curtain on a CEILING rail never fades below `CURTAIN_KORNIS_GHOST = 0.2` in ORBIT, DOLLHOUSE and TOP_3D. The value is below the
  pick threshold (0.25): the ghost takes no clicks, so furniture seen through it stays selectable. ELEVATION, walkthrough and every
  other mode are unchanged. Curtains on WALL rails vanish with the wall, rod and fabric together.
- The existing rules still compose with it: selected at least 0.5, inspected 1, inspect occluder 0.15, layer ghost by `min()`.
- A WALL rail lower than the curtain hung on it is raised to the curtain's height, in the same undo step: add, bundle add, add to a
  layer, replace and family swap, mount change to wall, and a move onto another rail (at the drop, not while dragging).
- It goes no higher than the rail height rules allow (local ceiling minus 5 cm). A curtain taller than that still stands on the floor
  with its top above the rod, as before.
- A height typed by hand is kept at or above the tallest curtain on the rail, within the same limit.
- A rail is never lowered automatically, ceiling rails are untouched, and saved designs are not rewritten on load.

## Not covered

Duplicate, AI proposals and chat placement, and room or opening edits do not raise a rail.

## Files

- `apps/web/src/editor/three/shellFade.ts`, `three/PlacedItemMesh.tsx`
- `apps/web/src/editor/editor.store.ts`

## Acceptance criteria

1. Orbiting behind a window wall with a korniş: track and faint fabric are both seen; a click goes through the fabric.
2. The same wall with a wall rail: rod and fabric disappear together.
3. ELEVATION shows no ghost.
4. Hanging a 2.50 m curtain on a 2.25 m wall rail raises the rail to 2.50 m; one undo restores both.

## Tests

`three/shellFade.test.ts`, `three/curtainLayerRender.test.tsx`, `curtainRailRaise.store.test.ts`.

## Open question for the owner

A curtain added to a window with no rail is still refused with a notice. Should the editor add a korniş automatically instead?
