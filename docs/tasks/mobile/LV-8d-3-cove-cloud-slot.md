# LV-8d-3 — cove lip, cloud panel, light slot

Status: spec rev 1 (2026-11-15), not reviewed. Follow-up of LV-8d (`LV-8d-frame-profile.md` §9). Types C3, C8, C9 of
`LV-8d-ceiling-floor-reference-list.md`. Built on a follow-up branch after the integration PR (#156); not added to it.
Every default is an estimate until the owner approves it. The LED strip / linear light itself is a Katalog product
(stretchable products, z8tj1hpgxy); this spec only builds the place it sits in.

## 1. One new primitive: a thin slab instead of a solid drop

Today a dropped area and a frame band are solid from their soffit up to the main ceiling. Cove and cloud are the same
thing seen two ways: a soffit at drop D that is only `thickness` thick, with open air above it.

- `CeilingArea.thickness?: number` and `FrameStep.thickness?: number` (metres, 0.01–0.30, and < the band's own drop
  minus 0.02 so there is air above). Absent = solid, unchanged in every byte.
- Heights and collisions do not change: `ceilingElevationAt`, `minCeilingOverFootprint`, mounts, fits and headroom use
  the soffit as today (a slab is as low as a solid drop). Only the mesh and the recess rule change.
- Mesh (`extrude.ts`): soffit as today; an edge fascia of height `thickness` on every free edge (instead of the riser
  up to the ceiling); a top face at `soffit + thickness` (visible from below at the gap, and for the home view); no
  riser above the slab. At walls: the slab meets the wall (no LV-8c cap above it; the cap is `thickness` high).
- Recess (`recessCeiling.ts`): a recessed spot in a slab is allowed when the product's recess depth <= the air above
  the soffit (always true when it fits a solid drop of the same D); the hole is cut through soffit and top face.
- Validation: `CEILING_SLAB_THICKNESS` (range, or not thinner than the drop), reason codes as in 8d. A `thickness` on
  an area with a `transition` (slope) or on a sloped frame step is refused (`SLAB_ON_SLOPE`).

## 2. Cove lip (C3, gizli ışık)

A frame whose last flat band is a slab that reaches past the closing riser: the riser stands back, the slab's lip hides
the strip, the light washes the main ceiling.

- Profile form: `[…, {run: W, drop: D}, {run: S, drop: D, thickness: T}]` — the solid ledge, then a lip of `S`
  (default 0.07 E) with `T` (default 0.03 E). The closing riser of §2 of 8d is drawn at the lip's OUTER ring (the back
  of the trough), from the main ceiling down to `soffit + T`… i.e. it closes the solid ledge; the lip has only its
  fascia and top face. Engine rule: the closing riser belongs to the last SOLID band; slab bands after it get none.
- A slab band may only be the last entry or follow another slab band (`SLAB_NOT_LAST`).
- Web (`VITE_FRAME_PROFILE`): a checkbox "Gizli ışık dudağı" on the Düz çerçeve (as a profile), Eğimli kenar and Çift
  kademe options with fields dudak genişliği and kalınlık; Özel gains a kalınlık column.
- The same lip on a dropped AREA edge is not in this part (areas get whole-area slabs only, §3).

## 3. Cloud panel (C8, asılı bulut panel)

A ceiling area with `thickness`: a panel hung below the slab with air around and above it.

- Preset `CLOUD` (generator in `areaPresets.ts`, flag `VITE_AREA_PRESETS`): `{anchor, width, depth, drop (default
  0.30 E), thickness (default 0.05 E), shape: 'RECT' | 'ROUND'}` → one area (ROUND = a 32-gon polygon), `groupId`,
  `preset`. It must not touch a wall (min 0.10 from every wall, `CLOUD_AT_WALL`), which is what makes it a cloud and
  not an island.
- Any hand-drawn area may also get a kalınlık field in the list row (flag `VITE_AREA_SLABS`, default off).
- Hanging rods are not modelled (a note in the retest list; Katalog can add a product later).

## 4. Light slot / shadow gap (C9)

A thin groove in a ceiling plane. It has no effect on heights or placement; it is drawn, and it is a place a linear
light product can snap to later.

- Room field `ceilingSlots?: CeilingSlot[]` (cap 32): `{id, a: Vec2, b: Vec2, width (0.008–0.05, default 0.02 E),
  depth (0.01–0.06, default 0.04 E), origin?}`; additive, no version bump; stale-client rule as for other optional
  room arrays (absent key keeps the stored list; `shapes: 5` clients own it).
- Validation: both ends inside the room; the whole segment on ONE flat ceiling plane (main ceiling, one flat frame
  band, one flat area, not a slab thinner than `depth`), not crossing a ceiling opening or a recess hole, min length
  0.10; slots do not cross each other (`SLOT_*` reasons). An edit that moves planes under a slot reports it; never a
  throw, an invalid slot is not drawn.
- Mesh: a recessed channel (two side faces and a dark bottom) cut into the plane mesh; if cutting a plane with holes
  is not available for that plane kind, a dark inset strip 1 mm below the plane is the fallback (stated per plane kind
  in the implementation report).
- Preset `SHADOW_GAP` (web): a slot along one wall (by `wallId`) at an offset (default 0.02) or along the open-centre
  edge of the frame; `SLOT` between two typed points. Plan view: a thin double line.
- Re-anchoring: `a`/`b` shift with the room frame like area polygons (API `shiftIntoNewFrame`, design shifts).

## 5. Order, flags, tests

1. **8d-3a** slab primitive in schema + engine (+ API pass-through, `sameFrameGeometry` and area guards compare
   `thickness`, Swagger, api-client).
2. **8d-3b** cove option and cloud preset on the web.
3. **8d-3c** slots (schema, engine, API, web).

Tests: legacy byte-identity (no `thickness`, no `ceilingSlots`); slab mesh faces (soffit, fascia, top, no riser), wall
junction; heights identical to the solid twin; cove riser position; `SLAB_*` reasons; recess through a slab; cloud
refusals; slot validation on every plane kind, shift on re-anchoring, stale client; web round trips; retest list
section.

## 6. Open points for the architect review

- Is `thickness` on `FrameStep` and `CeilingArea` the right single primitive, or should the cove be a property of a
  riser (`setback`)? (Chosen: slab, because cloud and cove then share mesh, validation and recess code.)
- Does a slab change anything for CV2-23 `ceilingMembers` or the LV-8g skylight (`ceilingExposure`)?
- Slot as a room field vs a design-layer zone (ADR-1): a built slot is room reality; a planned one is design. Chosen:
  room field now, design zone later if asked.
