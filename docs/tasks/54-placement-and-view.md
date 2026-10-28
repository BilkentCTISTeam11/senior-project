# 54 — Placement and view: ceiling slab, recessed spots, curtain rail, measurements, fading, light-panel camera

Status: done
Branch: `feature/editor-fixes` (same worktree, DB, ports as 52)
Depends on: 52, 53
ClickUp:
- z8tj1hgkty: the ceiling slab gets thickness like the floor. Not assigned to anyone, but done
  here because the spot task depends on it.
- z8tj1hgkuv: recessed spots.
- z8tj1hgkuy: curtains only on a curtain rail (korniş), not clashing with the window.
- z8tj1hgkux: measurement lines.
- z8tj1hgkuu: wall/ceiling-fixed items fade with their surface.
- z8tj1hgkut: the light panel camera.

Do the parts in order. Each is its own section in the report.

## A. Ceiling slab with thickness (z8tj1hgkty)

The counterpart of 51-A for the ceiling (PR #19 task 45, `extrudeRoom`):
- The ceiling is a box with thickness that continues over every part of the room, including
  bays and stick-outs, with the same height everywhere and no thin step or ledge.
- Its outer sides take the wall body colour (`wallBodyColorOf`, same corner rule as 51-A).
- Don't break the dropped ceiling (`ceilingAreas`), the tray frame (`ceilingFrame`), the roof
  fading of task 44, or 52-C's "no roof in dollhouse".

## B. Recessed spots (z8tj1hgkuv)

- A spot (`fixtureType` SPOT, ceiling-anchored, pinned by task 43 `heightRules`) can be recessed
  into the ceiling slab from A.
- New optional per-item depth, additive in the scene. Prefer
  `scene.lighting.fixtures[].recess` (metres, 0 to the slab thickness), next to the existing
  fixture settings.
- Set it from the lighting section (a slider per spot, beside its angle) and by dragging the
  spot's vertical handle up into the ceiling.
- When recessed, only the light-emitting face shows; the rest is inside the slab. The light
  position follows the face.
- Validation: the recess is clamped to the slab thickness.

## C. Curtains on a curtain rail only (z8tj1hgkuy)

Analysis on the old tickets z8tj1hbru6 and z8tj1hbrub:
- There is no curtain rail (korniş) concept today.
- A curtain is a plain WALL item (`categorySlug: 'perde'`). The only rule is the
  `CURTAIN_NOT_ON_WINDOW` WARNING.
- A curtain is placed on wall 0 by default.
- Its back sits on the wall line while the window frame/sill protrude 0.06/0.12 m, so they
  intersect. Validation deliberately exempts it from its own window's frame collision.

Do:
- **Curtain rail as a scene element** (design-level, additive):
  `scene.curtainRails?: { id, wallIndex, offset, length, height }[]`.
  - Added and removed in the openings tab, on a window's card: "Korniş ekle" creates one over
    that window, a bit wider than it, at the head height.
  - Rendered as a thin rod with end caps. Its length is editable.
- **Curtains only on a rail:**
  - Placing or dragging a curtain snaps it onto a rail (the nearest on that wall, or the only
    one).
  - With no rail in the room, adding a curtain is refused with a clear message, or the rail
    is offered first. Pick one and say which.
  - A curtain off a rail is a BLOCK (`CURTAIN_NOT_ON_RAIL`), not a warning.
  - Existing designs with free curtains keep loading: show the block and let the user fix it.
    Don't delete anything.
- **No clash with the glass:** a curtain on a rail over a window sits in front of the frame and
  sill (`OPENING_FRAME_DEPTH` plus sill depth plus a small gap). Make those two constants
  consistent, as the old ticket asks.
- **Interior walls:** a rail on an interior wall face is out of scope.

## D. Measurement lines (z8tj1hgkux)

From the old ticket z8tj1hbruf: today `ItemMeasurement` in `MeasurementOverlay.tsx` shows one
drei `<Html>` text box above the item.

- Selected item, with "Ürün boyutları" on: width, depth and height are drawn as 3D dimension
  lines along the item's bounding box edges (architectural style, with ticks and offset from
  the box), each with its own label, at the item's real size. Build one reusable dimension-line
  component.
- Hovered item, with "Ürün aralıkları" on: lines with numbers from the item to its nearest
  neighbour items and walls, using the existing clearance data (`validation.clearances`).
- During a drag, the spacing lines are hidden. The size lines may stay; say what you chose.
- Keep the measurement menu choices (`measurements` pref) as they are.

## E. Fixed items fade with their surface (z8tj1hgkuu)

Analysis on the old ticket z8tj1hbru8:
- The ceiling fades via `surfaceVisible`/`ceilingAlpha`, and walls via `nextWallVisibility`
  per wall, both in RoomShell local refs.
- `PlacedItemMesh` has no visibility logic.

Do:
- Share the wall and ceiling alphas (a small store slice, or refs passed down; avoid
  re-rendering every frame).
- CEILING items (spots, chandeliers, rails) follow the ceiling's alpha.
- WALL items (mirrors, sconces, curtains, wall art, curtain rails from C) follow their wall's
  alpha.
- Floor furniture is unaffected.
- A faded item is not pickable, like a faded wall.
- Decide what happens in TOP_DOWN for ceiling lights: keep them editable (ghost/outline) or
  hidden. Recommended: hidden like the ceiling, since the lighting panel lists them. Say which.

## F. Light panel camera (z8tj1hgkut)

Opening the lighting section in 3D zooms the camera out too far (PR #19 task 36, sun handle
distance). Frame the room **and** the sun/moon handle together at the largest scale that fits
the viewport minus the open panel: fit the bounding sphere/box of room plus handle to the camera
frustum, with a small margin. Desktop and mobile (bottom sheet).

## Tests

- Unit: for each of A–F, the pure parts (geometry, clamp, snapping, alpha routing, framing math).
- Playwright (`--workers=1`, mobile + desktop):
  - add a rail on a window and drop a curtain on it, then save and reload;
  - a curtain with no rail is refused;
  - recess a spot from the lighting panel, then save and reload;
  - measurement lines appear on select and hover and are hidden while dragging (test ids are
    fine);
  - opening the light panel frames the room and the handle. Assert via camera state or
    screenshot bounds.

## Checks / Don't / Report

As in 52. Additive schema only. List every new scene/room field in the report so the mobile team
can be told. Report: `docs/tasks/54-placement-and-view.report.md`, then print `REPORT READY: 54`.
