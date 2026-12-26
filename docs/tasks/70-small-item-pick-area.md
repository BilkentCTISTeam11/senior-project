# Task 70: larger pick area for small wall and ceiling items (ClickUp z8tj1hg56j)

Status: implemented; checked in Chromium with a mouse in the 3D, 3D top and dollhouse views. Touch on a real device is not checked.

## Goal

A small ceiling item such as a recessed LED spot (9 x 9 x 6 cm) can be hovered, selected and dragged without
pixel-exact aim, with a mouse and with a finger.

## Cause

The only pick targets of a placed item were its model triangles and, on touch devices, a box of the item's exact
size. For a 9 cm spot that is a few pixels, and a press that misses it orbits the camera.

## Decision

- A CEILING or WALL item whose width, depth and height are all under 0.30 m gets an invisible box
  (`small-item-pick`) centred on its own box, each side at least 0.30 m, on desktop and touch. FLOOR and SURFACE
  items get none: the furniture or host under them would win anyway.
- The area only exists while the item can be edited; not in walkthrough, inspect or presentation mode.
- The area lets the ray pass (`padYields`) when:
  - a wall, spot or surface is being picked;
  - another item's box is in front of this item's own box on the ray;
  - the ray misses the item's own box and meets another item's box in front of the area or at most 0.30 m beyond it;
  - the same, at any distance, for another item whose footprint is at most 0.60 m a side (a vase under a spot);
  - the ray is also in another small item's area whose centre is closer to the ray (tie: lower id).
- A ray on the item's own box, with nothing in front of it, always stays. Items faded with their wall are ignored.
- Boxes are tested in each item's own rotation. The hover cursor and outline follow the area, since it is part of
  the item's group.

## Known limits

- The area is not tested against openings, captured objects or curtain rails: within 15 cm of a small wall item it
  can take a press that would have reached one of those behind it.
- Neighbours are tested as boxes, so the area can give way to the empty part of an L-shaped or hollow item's box.

## Files

- `apps/web/src/editor/three/smallItemPick.ts` (new)
- `apps/web/src/editor/three/PlacedItemMesh.tsx` (`Draggable`)
- `apps/web/src/editor/three/shellFade.ts` (`PICKABLE_FROM` exported)

## Acceptance criteria

1. A spot is hovered (cursor changes), selected and dragged from 10 cm beside it; it does not jump on grab.
2. A press 25 cm beside it orbits the camera.
3. Two spots 20 cm apart can each be selected; a vase under a spot stays clickable from above.
4. The selected spot's orange height handle still takes its own press.
5. Outlines, measurements and shadows are unchanged.

## Tests

`smallItemPick.test.ts` (the rules) and `smallItemPickRender.test.tsx` (real `PlacedItemMesh`, real raycast, fade).
`apps/web/e2e/small-item-pick.spec.ts` (real mouse, dev stack): hover, select and drag from 11 cm beside the spot, and a miss,
in the 3D, 3D top and dollhouse views. With the pick area switched off the same test fails in all three. Not covered: criteria 4
and 5, and touch input.
