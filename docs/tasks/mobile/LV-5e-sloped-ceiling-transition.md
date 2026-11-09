# LV-5e — Sloped ceiling transition (spec)

Status: rev 3, 2026-11-10 (audit: stale-client guards match by id, errors visible in frame mode; rev 2 architect review applied: per-edge exact offset, partly-free edges rejected, FULL sign
check, separate stale guard, `.optional()` + server null-strip, per-face footprint minimum, one footprint rule for
ceiling items, split milestones).

## Owner request

Owner clarification, 2026-11-10, while testing LV-5c:
- The ceiling step in the owner's home is not a box with a vertical riser. The lowered part joins the main ceiling
  along an **inclined face**.
- The owner wants **both** shapes to be drawable:
  - **Chamfered transition (`CHAMFER`):** a flat lowered band, then an inclined face up to the main ceiling.
  - **Fully sloped ceiling (`FULL`):** no flat band. The ceiling rises in one plane from its lowest point to the
    step line, like an attic.
- LV-5c (plan-diagonal step line, vertical riser) passed the owner's manual check (Bölüm 2) and stays as it is.

LV-5e adds the transition to it and to the other dropped-ceiling forms.

Part of the LV plan (`LV-00-plan.md`). Implemented by Claude Sonnet sub-agents. No LV-0 dependency: this is a manual
editor feature. The owner's home is the acceptance case (§7).

## 1. Current state (verified, HEAD 3094eed2)

**Model**
- `CeilingAreaSchema = AreaBaseSchema.extend({ split? })` (`packages/scene-schema/src/index.ts:217`).
- `elevation` is the drop in metres. The area is a rectangle, a free `polygon`, or a `split` region.
- `CeilingFrameSchema {width, elevation}` (l.227) is the whole-room border band.

**Geometry** (`packages/scene-engine/src/extrude.ts`)
- **Dropped area (l.582-619):**
  - a flat underside at `h − elevation` (`planeMesh`);
  - a **vertical** riser from `h` down to it along every outline edge not lying on a wall.
- **Frame (l.621-664):**
  - ring quads between `poly` and `ceilingFrameOpenPolygon` (an inward offset);
  - a vertical inner riser;
  - a lip riser.
- `planeMesh` only makes horizontal faces, and `MeshData` carries per-vertex normals.

**Height readers**
- `ceilingElevationAt(room, x, z)` (`ceilingAreas.ts:216`) returns `h − elevation` inside an area, else the frame
  rule, else `h`.
- Callers that take the **minimum over a footprint's centre and corners**:
  - `validation.ts:442`
  - `wallReproject.ts:97`
  - `mountRules.ts` (LV-5c)
  - `captureChecks.ts:142` (samples)
  - `structures.ts:322` (hanging-wall drop check over points)
- Web: `editor.store.ts`, `buildPlacedItem.ts`, `PlacedItemMesh.tsx`, `MountSwitch.tsx`, `FamilyOptionsSection.tsx`
  read it at a point.

**Rendering:** `RoomShell.tsx:358-366` maps `droppedCeilingTops/Risers` and `ceilingFrameTops/Risers` to geometries
with the ceiling material.

**Validation:** `validateCeilingAreas` checks the range, headroom (`h − elevation ≥ 1.80`) and the raised-floor overlap
using `elevation`. That is the largest drop, so it stays correct for slopes as long as `elevation` keeps meaning "lowest
point".

## 2. Model (additive, optional, no `schemaVersion` bump)

```ts
// scene-schema
export const CeilingTransitionSchema = z.discriminatedUnion('kind', [
  /** Inclined face of horizontal width `run` (m), inside the outline, along every free edge; flat remainder at full drop. */
  z.object({ kind: z.literal('CHAMFER'), run: z.number().finite().positive() }),
  /** One plane from the free edge (full height) down to the farthest point of the region (full drop). Split areas and the frame only. */
  z.object({ kind: z.literal('FULL') }),
]);
CeilingAreaSchema  = AreaBaseSchema.extend({ split: CeilingSplitSchema.optional(), transition: CeilingTransitionSchema.optional() });
CeilingFrameSchema = z.object({ width, elevation, transition: CeilingTransitionSchema.optional() });
```

The **document** never stores `null`. The API accepts `transition: null` as the "clear" signal and deletes the key
before the zod parse (§4). The engine therefore only sees an object or `undefined`.

### Meaning

- **Absent:** a vertical riser, as today. Mesh output for existing rooms is byte-identical.
- **The outline is the line where the ceiling starts to drop**, its upper edge. This is what the LV-5c line already
  draws.
  - The slope lies **inside** the outline, so the outline, split, bounding box and server re-derive are unchanged.
  - `elevation` stays the **largest drop**, so headroom, range and overlap checks are unchanged.
- **Free edges** are the outline edges, or parts of them, that do not lie on a room wall. They are the same intervals
  the riser code already computes (`extrude.ts:594-617`). Extract that code into one shared helper,
  `freeEdgeIntervals(poly, outline)`, used by risers, slopes and the plan view.
- **CHAMFER:**
  - Every free edge gets an inclined band of horizontal width `run`, from `y = h` at the edge to `y = h − elevation`
    at the inner offset line.
  - Wall edges get no band.
  - The flat remainder is `offsetPolygonPerEdge(outline, d[])`, with `d = run` on free edges and `d = 0` on wall
    edges. This is a **new** helper:
    - each vertex is the exact intersection of its two adjacent offset lines;
    - there is no mitre cap. The existing `offsetPolygon` caps mitres at 2× (`offset.ts:15,45-48`), which would make
      band quads non-planar.
  - Each band is one planar quad: edge `A,B` at `h`, and its offset counterparts `A',B'` at `h − e`. This holds because
    `A'` and `B'` lie on the offset line of `A,B`.
  - **Partly-free edges are rejected in v1.** An outline edge that lies partly on a wall and partly free would need a
    vertical end-cap triangle and a notched flat polygon. CHAMFER on such an area gives `CEILING_TRANSITION_INVALID`.
    The common cases are unaffected: a split chord from wall to wall, or a rectangle flush with walls or free in the
    room.
- **FULL:**
  - For a **split** area, the free boundary is the cut segment. The ceiling is one plane:
    `y(p) = h − elevation · d(p) / dMax`.
    - `d` is the **signed** perpendicular distance from `p` to the infinite step line, positive on the `side`.
    - `dMax` is the largest `d` over the region's vertices.
    - Every region vertex must have `d ≥ −1e-6`. Otherwise, as in some concave rooms, part of the region would go
      above `h`, and the result is `CEILING_TRANSITION_INVALID`.
  - For the **frame**, the ring quads slope from `h − elevation` at the wall to `h` at the open centre's edge. They
    use the exact (uncapped) inset, so each quad is planar.
  - With a transition, the frame uses `offsetPolygonPerEdge(poly, width)`, not the capped `offsetPolygon`. If an exact
    corner is longer than its adjacent edges, or the inset is not simple, the result is `CEILING_TRANSITION_INVALID`.
    This happens in rooms with a corner sharper than about 60°. The legacy frame path (no transition) is unchanged.
  - **FULL is rejected** for rectangle and free-polygon areas (`CEILING_TRANSITION_INVALID`): with several free edges
    it is a hip roof, which is out of scope.
- **Frame + CHAMFER:**
  - The inner riser becomes an inclined band of width `run`, inside the ring, from the open centre's edge (`y = h`)
    outward to `h − elevation`.
  - The flat ring is the remaining `width − run`.
  - The lip riser is unchanged.

### Validation (`validateCeilingAreas`, new code `CEILING_TRANSITION_INVALID`)

- **CHAMFER:**
  - `run ≥ 0.02` m;
  - the flat remainder must exist and must be valid. All of these must hold:
    - no edge direction is flipped (as in `ceilingFrameOpenPolygon`);
    - `validatePolygon(flat)` reports no issues;
    - the area is ≥ 0.05 m²;
    - `footprintInsidePolygon(flat, outline)`;
    - no exact mitre is longer than its adjacent edges;
  - no outline edge is partly free;
  - for the frame, `run < width`;
  - the face angle `atan(elevation / run)` is between 5° and 85°. Outside that range, use a vertical riser or a
    flatter area.
- **FULL:**
  - allowed only on a split area or the frame;
  - for a split:
    - every region vertex has `d ≥ −1e-6`;
    - `dMax ≥ 0.10` m;
    - the angle `atan(elevation / dMax)` is ≥ 2°.
- The angle limits are 5–85° for CHAMFER and ≥ 2° for FULL. For example, a 15 cm drop allows a chamfer run of at most
  about 1.7 m. The UI error says so (§5).
- Headroom and overlap checks are unchanged. They already use the largest drop.

## 3. One surface model shared by geometry and heights

New pure module `packages/scene-engine/src/ceilingSurface.ts`:

```ts
/** A planar ceiling face in room coordinates: outline (x,z) + y per vertex (all vertices coplanar). */
export interface CeilingFace { outline: Vec2[]; y: number[]; source: 'AREA' | 'FRAME'; areaId?: string; kind: 'FLAT' | 'SLOPE' }
/** Faces lower than the main ceiling: dropped areas (flat + slope faces) then the frame. Main ceiling (h) is implicit. */
export function ceilingFaces(room: CeilingRoomLike): CeilingFace[];
```

- **`ceilingElevationAt`** becomes the **minimum** over every face that contains the point, each evaluated on its
  plane, and `h` when no face contains it.
  - Where an area and the frame overlap, both meshes are drawn, so the visible ceiling is the lower one.
  - **Behaviour change:** this replaces "area wins over frame" (`ceilingAreas.ts:224-232`). Document it and test it.
- **Rooms without a transition** take the legacy point test. The inclusive rectangle test and the outline
  `pointInPolygon` keep their current boundary behaviour. Point results are identical, except where an area overlaps
  the frame (above).
- **`extrude.ts`:**
  - `droppedCeilingTops` / `ceilingFrameTops` keep their flat faces.
  - Inclined faces go into the **same arrays**: `RoomShell` already renders them with the ceiling material, so no
    new web wiring is needed.
  - They are built by a new `polygonMesh(outline, y[], normal)`, a triangulated planar polygon with a per-face normal
    pointing into the room (downward).
  - For edges with an inclined face, vertical risers are no longer emitted.
- **Footprint minimum.** A chamfered area is a pit in the height field, so the minimum over a footprint can lie
  inside it. Add the shared helper `minCeilingOverFootprint(room, corners)`:
  - for each face, clip the footprint to the face and take the face's plane value at the clip vertices;
  - the result is the minimum of those values, or `h` when the footprint touches no face;
  - it never samples `ceilingElevationAt` on a face boundary, so riser discontinuities cannot pick the wrong side.
- **Footprint minimum users:**
  - `validation.ts:442`, `wallReproject.ts:97`, `mountRules.ts` and `captureChecks.ts` switch to it.
  - For `captureChecks.ts:124-145`, the flat-remainder and frame-ring boundaries are added to its cut polygons.
  - `structures.ts:322` adds the face boundaries to its sample points.
  - **Validation changes slightly even without a transition:** a footprint that straddles a thin flat area while
    every corner sits outside it is now caught. This is a fix; list it in the commit.
- **Ceiling items use the footprint minimum everywhere.** In the web, `PlacedItemMesh.tsx:174,500`, `MountSwitch.tsx:100`
  and `buildPlacedItem.ts:85` move from the centre point to the helper (m2). Under a slope an item then hangs from its
  lowest corner and never pokes through.

## 4. Server (`rooms.service.ts`)

- `transition` is a scalar description, so the origin shift and the split re-derive need nothing new.
- **Stale-client guard:** a **separate pass** after `keepStoredCeilingSteps` (`rooms.service.ts:963-977`). That
  function returns early for split/polygon payloads (l.967) and matches only split areas (l.970), so it cannot carry
  this rule.
  - **Areas (rev 3):** an incoming area **without a `transition` key** keeps the stored `transition` when a stored
    area has the same `id`. Nothing else is compared.
    - A missing key means the client does not know about slopes, so it cannot have meant to remove one.
    - Rev 2 also required the bounding box to match within 1 mm. The 2026-11-10 audit showed that this loses the slope:
      the web editor rounds rectangle fields to whole centimetres on every save, so a millimetre-precise area never
      matched.
    - Shape and `elevation` may differ. The incoming values win and the result is validated. If the slope no longer
      fits, the save returns 400 `CEILING_TRANSITION_INVALID` rather than silently dropping the slope.
  - **Frame (rev 3):** a frame object without a `transition` key keeps the stored frame's transition. `width` and
    `elevation` are not compared, for the same reason.
  - **LV-5c step guard, same audit:** `keepStoredCeilingSteps` compares the bounding rectangle within 1 mm, so a stale
    tab that sends the rectangle rounded to centimetres loses the step. Each rectangle field now also matches when the
    incoming value equals the stored value rounded to the centimetre. The stored area is tried in both frames (as
    stored, and shifted by the incoming polygon's minimum corner), and the matching one supplies `polygon`/`split`.
    - `ceilingFrame: null` still means "remove the frame" (l.718).
    - `transition: null` inside the frame means "vertical riser".
  - **`null` handling:** `transition: null` is removed before the zod parse, next to the
    `ceilingFrameInput === null` handling (l.718), so it is never stored.
  - The new web editor always sends the key, as the value or `null`.
- **DTO / OpenAPI:**
  - The DTO fields are `@Allow() unknown` (`room.dto.ts:231,243,339,350`), so zod decides. Without the schema change
    it would strip the key.
  - Add `transition` to `CEILING_AREA_ITEM_SCHEMA` and to the frame object (`room.dto.ts:37-62,233-243`).
  - Regenerate `api-client`.
- Forward-only, as in LV-5c: an older API strips the key.

## 5. Editor

### Web `DimensionsTab` "Tavan"

- A **"Geçiş"** segmented control under each dropped area and under the frame:
  - "Dik" (the default);
  - "Eğimli" (CHAMFER);
  - "Tamamen eğimli" (FULL). It is shown only for a step-line area ("Çapraz basamak") and for the frame.
- **Eğimli:**
  - the field **"Eğim genişliği (cm)"**: the horizontal run, measured on the floor under the inclined face;
  - next to it, a read-only angle: "≈ 35°".
- **Tamamen eğimli:** a read-only line, "Tavan bu çizgiden en uzak noktaya doğru {{drop}} cm alçalır (≈ {{angle}}°)".
- **The line semantics in the copy:**
  - LV-5c's "Basamak çizgisinin iki ucuna dokun." gains the hint "Eğimli geçişte, tavanın alçalmaya başladığı çizgi".
  - "Tavan ne kadar alçalıyor (cm)" means the lowest point.
- **Errors (`CEILING_TRANSITION_INVALID`):**
  - "Eğim genişliği bu alana sığmıyor";
  - "Eğim açısı çok dik ya da çok yatık: dik geçiş seç ya da ölçüleri kontrol et".
- **Server errors must be visible in every mode (audit 2026-11-10):**
  - A frame's `CEILING_TRANSITION_INVALID` has no `areaId`. Today `DimensionsTab` sorts server issues by the
    `CEILING_FRAME` code prefix, so this one lands with the area issues, which frame mode does not render: the save
    fails with no message. Route an issue without `areaId` to the frame, and show it in frame mode.
  - Add Turkish and English texts for `CEILING_TRANSITION_INVALID`; today the raw English server message shows.
  - The client-side precheck (`validateCeilingAreas`) runs on the draft **with** its transition, so most errors appear
    before the save.
- **Draft round-trip:**
  - `parseStep`, `parseAreaDraft`, `draftFromCeilingArea` and the frame draft (`toFrameDraft`) carry `transition`.
    Today they rebuild areas from scratch (`DimensionsTab.tsx:138-159`) and would drop it.
  - Saving always sends the key: the value, or `null` for "Dik".
  - Switching between rectangle, step and frame resets a FULL that the new mode does not allow.
- **The angle error explains the limit:** "Bu alçalma için eğim genişliği en fazla {{max}} cm olabilir".

### Plan views

- **`FloorPlanView` (web):**
  - the outline as today;
  - for CHAMFER, the inner kink line dashed and a light hatch on the inclined band;
  - for FULL, a gradient hatch from the line;
  - the kink line comes from the engine's `ceilingFaces`, not from a separate computation.
- **Mobile `FloorPlanCanvas`:** draws the outline only. Accepted, as in LV-5c.

### 3D

- The inclined faces render with the ceiling material. `RoomShell` draws them double-sided and fades them in the
  top-down view, through the same arrays.
  - The normals are per-face, pointing downward.
  - UVs stay plan `[x,z]`, so the texture is stretched by 1/cos(angle) on slopes. Accepted.
- Ceiling-mounted items under a slope hang vertically and are not tilted. Their height and validation use the
  footprint minimum (§3).
- **Accepted v1 limitation:** wall-side consumers (windows, curtain rails, wall lights, `wallMount.ts`) keep using the
  flat ceiling height. Under a FULL slope the ceiling at the wall varies, but they are not checked against it. Flat
  drops behave the same today.
- **Accepted v1 limitation:** columns and interior walls keep their full-height prisms. They poke into the slope's
  hidden side, the same as they do into a flat dropped ceiling today.

## 6. Detection (later)

- Not part of this milestone.
- In LV-0b, the down-facing depth bins of the owner's living room show the step as a spread over several bins.
- LV-1 records the angle distribution of down-facing normals per region. LV-5b/LV-5c-d then propose `CHAMFER` (a band
  of a consistent tilt between two flat levels) or `FULL`. The user confirms.

## 7. Acceptance case: the owner's home

The owner tapes:
- which room;
- the two wall points where the slope **starts at the ceiling** (cm from a named corner);
- the lower side;
- the horizontal run of the slope (cm on the floor below it, with a plumb or laser);
- the drop to the lowest point;
- whether it is chamfered (flat part after the slope) or fully sloped.

Results go in `LV-5c-validation.md` (§LV-5e). Acceptance:
- the drawn ceiling matches the tape within 1 cm at the line, the kink and the low side;
- 3D shows one inclined face.

## 8. Milestones

| ID | Content |
|---|---|
| **LV-5e-m1a** | Schema (`transition` on area and frame); `freeEdgeIntervals` extraction; `offsetPolygonPerEdge`; CHAMFER on rectangle, polygon and split areas (rejecting partly-free edges); validation `CEILING_TRANSITION_INVALID`; extrude inclined faces. Announce the shared-schema change to the RoomPlan and M9 windows before the commit. |
| **LV-5e-m1b** | `ceilingSurface.ts` (faces, `ceilingElevationAt` as the minimum over faces, `minCeilingOverFootprint` per-face clip); switch the engine readers listed in §3. |
| **LV-5e-m1c** | Frame CHAMFER and FULL (exact inset), FULL on split (sign check). |
| **LV-5e-m1d** | API: the null-strip, the separate stale-guard pass for areas and the frame, DTO/OpenAPI, `api-client` regen, e2e. |
| **LV-5e-m2** | Web: the "Geçiş" control, copy and errors (visible in frame mode too); the draft round-trip; `FloorPlanView` kink line and hatch from `ceilingFaces`; ceiling-item readers use the footprint minimum, including `editor.store.ts` `lowestCeilingOver` and its centre-only reads, so placement and validation agree. |

## 9. Tests

**scene-schema**
- Old documents parse unchanged.
- `transition` round-trips on area and frame.
- `null` is rejected by the schema. The API strips it before parsing (§4).

**scene-engine**
- Byte-identical `extrudeRoom` output and identical `ceilingElevationAt` for rooms without a transition. Use a fixture
  set: rect area, split, frame, polygon.
- **CHAMFER, rectangle area in the middle of the room:**
  - 4 inclined quads plus a flat centre;
  - total projected area equals the outline area;
  - the face normals point down and inward;
  - `ceilingElevationAt` at the edge is `h`, at `run/2` is `h − e/2`, in the centre is `h − e`.
- **CHAMFER, area against a wall:** no band on the wall edge; the flat part touches the wall.
- **CHAMFER, split (diagonal):** one band along the cut segment.
- **CHAMFER, run too wide:** `CEILING_TRANSITION_INVALID`. Angle limits are checked too.
- **Acute junction:** a 20° split junction gives exact, planar quads.
- **A partly-free edge:** rejected.
- **A frame in a room with a corner sharper than 60°:** rejected with a transition. Without a transition, output is
  unchanged.
- **FULL in an L-shaped room:** a split whose region has vertices with `d < 0` is rejected.
- **Area over frame:** `ceilingElevationAt` returns the minimum.
- **Boundary points:** `x == area.x` gives the same result as before for rooms without a transition.
- **FULL, split:**
  - linear height along the normal of the line;
  - the lowest point equals `h − e` at the farthest vertex;
  - FULL on a rectangle area is rejected.
- **Frame CHAMFER and frame FULL:**
  - the ring heights;
  - the open centre is at `h`;
  - the area-over-frame priority.
- **`minCeilingOverFootprint`:** a long thin footprint crossing the chamfer kink with every corner on the slope returns
  `h − e`, not a corner value.
- **validation, wallReproject and mountRules:** an item under a slope uses the footprint minimum.

**API e2e (`keyif_roomplan_e2e`)**
- `transition` is saved and returned.
- An old-client payload without the key keeps the stored transition. Two variants: an LV-5c payload with
  `split`+`polygon`, and a rectangle payload.
- An old client that changes `elevation` so the angle fails gets 400 `CEILING_TRANSITION_INVALID`.
- `null` clears it, and the stored document has no `transition` key.
- Frame: `ceilingFrame: null` removes the frame; `transition: null` keeps the frame with a vertical riser.
- An invalid run returns 400.

**Web**
- Choosing "Eğimli" with a run saves `transition`.
- Changing only the ceiling height keeps it.
- "Dik" sends `null`.
- The FULL option is hidden for a rectangle area.
- The plan shows the kink line.

**Manual**
- The owner's room (§7), on web desktop and in the phone WebView.

## 10. Rollout

- API and web deploy together, then mobile. Mobile only renders the outline.
- No migration. Forward-only (§4).
