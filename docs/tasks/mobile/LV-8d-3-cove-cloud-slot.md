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

## 7. Rev 2 — architect review (2026-11-15); overrides the sections above where it differs

**Scope.** §4 (light slot, 8d-3c) is CUT from this spec. Reasons: ADR-1 §1 places C9 with the design-layer ceiling
presets, a scan cannot observe a slot, a recessed linear light is not possible yet (`isCeilingRecessGuest` is
circle-only) and Katalog has not decided who owns a linear cut; the plane-cutting pipeline takes circles only. It
returns later as a design-zone field once Katalog's linear light exists. Parts now: **8d-3a** slab primitive in
schema + engine + API (guards, marker, Swagger, api-client); **8d-3b** web (cove option, cloud preset, kalınlık field).

**Why a slab band and not a riser `setback`** (the reference list words C3 as a setback): every band reader (recess,
holes, rails, spots, plan) already handles the lip as a flat band at drop D with its own ring and `frame:k` key; a
setback would add an implicit ring to each of them.

**Heights.** The slab top is NOT added to `ceilingFaces` (heights, stairwell overlap and capture checks read it).
Skylight over a cloud stays excluded as for any area (`openingMeetsNonFlatCeiling`). The void is lit as today (dropped
tops do not cast). `STRUCTURE_HIDDEN_BY_CEILING` stays for a cloud. A curtain rod under a cloud near a wall is lowered
to the soffit as under a solid drop (the earlier sentence that `CLOUD_AT_WALL` excludes rails was wrong).

**Slab validity (reasons of `CEILING_SLAB_INVALID`).**
- `THICKNESS_RANGE`: thickness outside 0.01–0.30, or 0, or drop − thickness < 0.02.
- `SLAB_ON_SLOPE` (area with a `transition`, sloped frame entry), `SLAB_ON_RISER` (`run: 0` entry), `SLAB_ON_RING`
  (area with `holes`), `SLAB_ON_SPLIT` (`split` / `bandSplit`), `SLAB_AT_WALL` (any slab AREA closer than 0.10 to a
  wall; frame lips are exempt, they never touch a wall because a solid band precedes them), `SLAB_OVERLAP` (a slab
  area overlapping another area or a frame band).
- Frame profile: exactly one slab entry, it is the last entry, flat with `run > 0`, and the entry before it is a
  solid flat entry with `run > 0` and the SAME drop (`SLAB_NOT_LAST`, `SLAB_NEEDS_LEDGE`).
- Editing a preset group's elevation re-validates the slab.

**Mesh.**
- Closing riser of a cove: on `rings[lastSolid]`, from the main ceiling down to drop `D − T` (the slab's top level);
  `frameRisers` uses the last solid band, not `geo.open`.
- New `RoomGeometry.slabTops` array for top faces (ceiling material, not pickable). Slab top faces never go into
  `droppedCeilingTops` / `ceilingFrameTops` (their index is used for hole replacement). Fascia are `riserMesh` entries
  in the existing riser arrays, height `T`. `droppedCeilingWallCaps` and the four riser branches of `extrude.ts`
  (ring, chamfer, FULL, plain) skip the riser-to-ceiling for a slab.
- Fallback: a cove whose profile no longer fits falls back through `legacyFrameOf` to a solid band of the total run;
  faces and meshes must agree (test).
- Recess in a slab is REFUSED in v1 (`recess-slab`): no second hole plane at the top face. Frame lips take no spot
  anyway (margin). Spots go on the solid ledge.
- Material: fascia and top use the ceiling material; a `CEILING_ZONE` finish on a slab covers the soffit only.

**Schema / API.**
- `thickness: z.number().finite().positive().optional()` on `CeilingAreaSchema` and explicitly on `FrameStepSchema`.
- Marker `shapes: 5` = the client knows `thickness`. `keepStoredCeilingThickness` (mirrors
  `keepStoredCeilingTransitions`): for clients below 5, an area sent without the key keeps the stored thickness by id;
  profile entries keep it by index where run and drop match at cm; `thickness: null` clears (stripped before the
  parse) for any client. `sameAreaGeometry` and `sameFrameGeometry` compare `thickness` (a thickness-only change flips
  `origin.source` to USER). Capture refuses `thickness` (`captureAreaIssue`). Swagger area item and profile item gain
  the key; api-client regenerated (never merged by hand). Sharing view passes it through.
- Rollout: API first (an older API parse strips `thickness` from an area and the cloud becomes a solid drop).

**Web defaults.** Cove: dudak 7 cm, kalınlık 3 cm, and the option requires drop ≥ 15 cm (C3: 15–25 cm gap) with a
plain message otherwise. Cloud: drop 30, kalınlık 5.

**Coordination.** CV2-23 C6a overlaps in scene-schema `index.ts`, `ceilingSurface.ts`, `extrude.ts`,
`room-area-guards.ts`, `rooms.service.ts`, `room.dto.ts`: build after #156 is merged and tell Katalog first. A cloud
through a ceiling member is theirs to rule on.

**More tests.** Stale-client PATCH round trips (markers 4 and 5); origin flip on a thickness-only change; legacy byte
identity incl. goldens with the new `slabTops` array empty; cove-to-solid fallback; normals of fascia and top; a slab
beside a chamfer area (hole indexing unchanged); every reason.
