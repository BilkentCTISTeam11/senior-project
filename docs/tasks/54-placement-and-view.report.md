# 54 — Report: ceiling slab, recessed spots, curtain rails, measurement lines, fading, light-panel camera

Implemented by Claude (Codex was at its usage limit; the user asked to go on without it), one
commit per part on `feature/editor-fixes`.

## A. Ceiling slab with thickness (z8tj1hgkty) — `edccbdf`

- `CEILING_EDGE_THICKNESS` is now `WALL_THICKNESS` (10 cm, as thick as the floor slab). The old
  4 cm cap read as a step and made the ceiling look lower.
- Roof bands and corner roof pieces are split like the floor's (51-A):
  - `RoofSlabBand.mesh`: the top and the cut edge toward the room, in the ceiling's colour;
  - `RoofSlabBand.side` and `CornerMesh.roofPrevSide`/`roofNextSide`: the outer edges and end
    faces, in `wallBodyColor`, same corner rule as 51-A.
- Shadow casters cover the new sides.
- Dollhouse still draws no roof (52-C). The room, wall-fade and sun tests are green.

## B. Recessed spots (z8tj1hgkuv) — `b79600c`

- **Field:** `lighting.fixtures[].recess` (metres, optional, additive; schema max 0.3), SPOT
  only.
- **Depth limit:** `maxRecess` is the slab thickness or the spot's own height, whichever is
  smaller, less 2 mm, so its face never sits on the ceiling plane and flickers.
- **Height:** `pinnedHeight`/`recessOf` put a recessed spot's top that far into the slab. The
  height follows the recess in the same undo step as the setting and is kept on move.
- **Input:** a "Tavana gömme (cm)" field in the selection toolbar beside the spot's angle field,
  which is where the angle lives. There is no lighting-section field and no drag handle; spots
  are flush fixtures without a height handle (task 43).
- **Light position:** the light comes from the spot's bottom face, so it moves with the recess.
- **Validation:** `VERTICAL_BOUNDARY` now lets a ceiling item reach up into the slab by its
  recess, never past the slab's thickness.

## C. Curtain rails (z8tj1hgkuy) — `f2beef4`

- **Data:** `SceneDocument.curtainRails?: { id, wallIndex, offset, length, height }[]` (additive,
  design-level).
- **Panel:** a window's card in Kapı & pencere has **"Korniş ekle"**. It adds a rail 15 cm past
  the window on each side and 15 cm above its head, at least 5 cm below the ceiling. Once
  there, the card shows the rail's length (cm, it grows about its centre within the wall) and
  "Kornişi kaldır". Each of these is one undo step.
- **3D:** the rail is a rod with round ends in front of the wall, fading with its wall.
- **Hanging:** a curtain (category `perde`) dragged along a wall snaps onto that wall's nearest
  rail, centred on the rod `CURTAIN_RAIL_STANDOFF` (sill reach + 10 cm) in front of the wall
  face. Its top sits at the rod, so its back stays in front of the frame (6 cm) and the sill
  (12 cm) and it never meets the glass. Adding a rail or changing its length re-hangs the
  curtains under it. On load, a curtain on a rail keeps its rail height (`pinFixedItems`).
- **Rule:** a curtain with no rail under it is **BLOCK** `CURTAIN_NOT_ON_RAIL`, with the message
  "Perde yalnızca kornişe takılabilir. Önce pencerenin kartından korniş ekleyin." Choice made:
  adding a curtain is not refused at the catalog. It lands, shows the block on the item, and the
  design cannot be saved until it hangs on a rail. Older designs with free curtains still load
  and show the block; nothing is deleted. `CURTAIN_NOT_ON_WINDOW` stays a warning.
- **Not done:** rails on interior-wall faces.

## D. Measurement lines (z8tj1hgkux) — `99ac3c4`

- **Dimensions:** with "Ürün boyutları" on, the selected item shows width, depth and height as
  dimension lines with ticks along its bounding box. They stand off the box like on a drawing,
  each has its own cm label, and they turn with the item (`DimensionLine`).
- **Spacing:** with "Ürün aralıkları" on, the hovered item gets lines on the floor to its
  nearest wall and its two nearest neighbours, between the closest points (`closestPointPair`),
  labelled with the validator's distance (`SpacingLines`).
- **While dragging:** spacing lines are hidden while anything is dragged. Size lines stay with the
  selected item, which is what the user is placing.
- **Tests:** `hover-cursor.spec` was updated for the per-edge labels.

## E. Fixed items fade with their surface (z8tj1hgkuu) — `84b530e`

- RoomShell publishes its per-frame wall and ceiling alphas (`shellFade`, a plain mutable
  object, so nothing re-renders per frame). Items read it in their own `useFrame`.
- **Wall items** (mirrors, sconces, curtains, art) fade fully with their wall and stop taking
  clicks below 25%.
- **Ceiling items:** the default 3D view looks in from above the ceiling, and ceiling lights
  must stay editable there; 52-A drags them from that view and its test caught it. So they
  fade with the ceiling to a **30% ghost** that can still be grabbed. This is the TOP_DOWN/orbit
  decision the old ticket asked for.
- **Selected item:** it stays at least 50% visible.
- **Floor furniture:** never fades.

## F. Light panel camera (z8tj1hgkut) — `b295a95`

- `sunHandleFrame` now fits the room's corners and every handle position (the upper hemisphere
  of `sunHandleRadius`) into the part of the viewport the open panel leaves visible:
  - desktop: left of the 420 px card;
  - phone: the strip above the 78% bottom sheet.
- It looks from the mode's usual direction and comes as close as fits. The camera slides so
  the content is centred in that window. The zoom limit never pulls it closer than the fit.
- Before, a fixed `span × 3.3` distance was centred on the whole viewport: on desktop the room
  sat partly behind the panel, and on a phone it was out of view above the sheet. On a phone the
  room is small, since the whole handle range must fit the narrow strip.

## Tests and checks

- `pnpm lint && pnpm typecheck`: clean.
- Unit tests: web 267 and scene-engine 273, all pass. New tests per part:
  - A: roof slab split and thickness.
  - B: recess clamp, height, undo and move; recessed spot in `VERTICAL_BOUNDARY`.
  - C: `curtainRails.test.ts` (rail over a window, snapping, standoff, block) and store tests
    (add, snap, length, remove).
  - D: `closestPointPair`.
  - E: `shellFade.test.ts`.
  - F: framing inside the visible window, desktop and phone, and closer than before.
- Browser (`--workers=1`, mobile + desktop): `placement-and-view` (54-B/C/D/E),
  `curtain` (task-18 cases given a rail, plus the new no-rail BLOCK), `opening-draft`,
  `hover-cursor`, `editor-visible-bugs` and `interior-walls` gave **35 passed**, 0 failed;
  3 desktop-only drags were skipped on mobile. The roof, sun and render specs were run for A
  and F (all green).
- Screenshots checked: the light-panel framing on desktop and phone, the dimension and spacing
  lines, and a curtain on its rail in front of the window.

## Schema fields for the mobile team (additive only)

- `SceneDocument.lighting.fixtures[].recess` (54-B)
- `SceneDocument.curtainRails` (54-C)

## Manual test steps

1. Dollhouse/orbit: the ceiling slab is as thick as the floor, and its outer edge is in the wall
   colour.
2. Add a "Gömme LED Spot". In its toolbar set "Tavana gömme" to 4 cm: it sinks into the ceiling,
   and its light still comes from its face. Save, reload.
3. Kapı & pencere → a window's "Korniş ekle". Add "Blackout Perde" and drag it along that wall:
   it hangs on the rail, in front of the window. Remove the rail: the curtain is blocked and the
   design won't save.
4. Turn on Ölçüleri göster → Ürün boyutları and Ürün aralıkları. Select an item to see its three
   dimension lines; hover another to see its spacing lines; drag and they go.
5. Orbit from above: a ceiling spot fades to a ghost and can still be dragged; a mirror on a wall
   that fades fades with it; a sofa stays.
6. Open Aydınlatma on desktop and on a phone: the room and the sun handle are framed in the
   visible area.
