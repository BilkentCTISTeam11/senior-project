# LV-5c — Diagonal ceiling step (spec)

Status: rev 2, 2026-11-02 (architect review applied).

Owner request, via the Katalog v2 window, 2026-11-01: ceiling steps that do not run parallel to a wall must be
drawable in the app. The owner's own home has one: a ceiling step running diagonally across a room.

- Part of the LV plan (`LV-00-plan.md`).
- Implemented by Claude sub-agents, not Codex.
- ClickUp: LV list, task "Çapraz tavan basamağı".

## 1. Problem (verified in code, HEAD dd76053d)

### What a ceiling area can express today

- `CeilingAreaSchema = RaisedAreaSchema` (`packages/scene-schema/src/index.ts:185-197`): one **axis-aligned rectangle**
  `{id, x, z, width, depth, elevation}`.
- `validateCeilingAreas` (`packages/scene-engine/src/ceilingAreas.ts:72`):
  - allows at most one area;
  - checks the area is inside the room via `raisedAreaCorners` (l.87);
  - checks overlap with raised floors via `rectanglesOverlap` (l.110).
- `ceilingFrame` is an inset band. It cannot express "one side of a line is lower".
- A diagonal step cannot be represented. A rectangle approximation is wrong by a whole triangle.

### Readers that assume a rectangle

All of these must switch to the new outline helper:
- `ceilingElevationAt` (`ceilingAreas.ts:150`)
- `captureChecks.ts:124`
- `extrude.ts:612`
- `ceilingAreas.ts:87,110`
- `mountRules.ts:94` (samples the item centre only)
- `FloorPlanView.tsx:101`
- `FloorPlanCanvas.tsx:408` (mobile)
- `DimensionsTab.tsx`
- OpenAPI: `room.dto.ts:190-200,465-476`, plus a regenerated `api-client`

### Readers that need no edits

These go through `ceilingElevationAt` and follow automatically once it changes:
- `editor.store.ts:651,809,874,2023,2110,2425,2465`
- `buildPlacedItem.ts:85`
- `PlacedItemMesh.tsx:174,500`
- `MountSwitch.tsx:100`
- `FamilyOptionsSection.tsx:44`
- `elevation.ts`
- `validation.ts:437-438` (already takes the minimum over the corners)
- `sharing.views.ts:34` passes the areas through.

## 2. Model

```ts
// scene-schema, additive, optional (no schemaVersion bump)
const AreaBaseSchema = z.object({
  id, x, z, width, depth, elevation,                 // unchanged; x/z/width/depth = bounding rectangle when polygon set
  /** Outline in room coordinates, CCW, simple, 3–64 vertices. LV-4 later uses it for raised areas too. */
  polygon: z.array(Vec2Schema).min(3).max(64).optional(),
});
export const RaisedAreaSchema = AreaBaseSchema;      // polygon accepted only once LV-4 lands (validator rejects before)
export const CeilingSplitSchema = z.object({
  /** Two points on the step line, room coordinates (CON-07). */
  a: Vec2Schema,
  b: Vec2Schema,
  /** Which side drops: sign of cross(b − a, p − a) for points p in the lower region. */
  side: z.union([z.literal(1), z.literal(-1)]),
});
export const CeilingAreaSchema = AreaBaseSchema.extend({ split: CeilingSplitSchema.optional() });
```

### Semantics

The helper `deriveSplitRegion(floorPolygon, split)` lives in scene-engine and is shared by the web and the API. It
returns either the region polygon or an error. The rules:

1. **Find the cut segment.** Intersect the infinite line through `a` and `b` with `floorPolygon`. Keep the **maximal
   interior segment that contains the midpoint of a–b**. If the midpoint is outside the room, the result is
   `CEILING_SPLIT_INVALID`.
2. **Find the dropped region.** Split the room along that segment only. The dropped region is the **single piece**
   adjacent to the segment on the `side` sign. Other pieces of a non-convex room that the infinite line would also cut
   stay at full height.
3. **Store it.** `polygon` is that region and x/z/width/depth are its bounding rectangle. Both are always recomputed by
   the server; client values are never trusted.

### Wall edits

- `a` and `b` are room-space points. They stay fixed through rectangle resize, free wall-length edits and
  vertex-count changes, the same way raised areas do today.
- After any `floorPolygon` change, the server re-derives the region.
- If the cut segment no longer exists, the save is rejected with `CEILING_SPLIT_INVALID`. The editor must then show
  "Çapraz basamak artık odaya sığmıyor" and offer move or remove; it is never silently dropped.
- This replaces the earlier `(wallIndex, offset)` anchors. Openings are not re-anchored on the server (they are kept
  verbatim, `rooms.service.ts:265-267`), and they are client-remapped only when the vertex count is unchanged
  (`wallSpans.ts:40-45`). So wall anchors would have had no defined rule.

### Other area types

- **Without `split`:** `polygon` is a free outline (LV-5b detection output) and is shifted rigidly.
- **With neither field:** the area is the existing rectangle.
- **Raised areas:** a `polygon` on a raised area is rejected by `validateRaisedAreas` (`RAISED_POLYGON_UNSUPPORTED`)
  until LV-4.

### Count

Still one dropped ceiling area per room, plus the frame. Raising the count is LV-5b's editor-owner decision.

### Outline helper and validation

- **`ceilingAreaOutline(area)`** returns `polygon ?? rectangle corners`. Every reader in §1 uses it.
- **Point checks:** `ceilingElevationAt` uses `pointInPolygon` on it.
- **Ceiling-mount checks:** `mountRules.ts:94` takes the **minimum ceiling elevation over the item's footprint corners**
  (as `validation.ts` does), so an item straddling the diagonal is checked against the lower side.
- **Polygon checks:** simple, area ≥ 0.05 m², inside `floorPolygon` checked against the true outline (not the bounding
  box).
- **Split checks:**
  - `deriveSplitRegion` succeeds;
  - both pieces of the room are ≥ 0.05 m²;
  - `|b − a|` ≥ 0.10 m.
- **Drop and headroom:** as today.
- **Overlap with raised floors:** polygon ∩ rectangle, replacing `rectanglesOverlap`.
- **New issue codes:** `CEILING_POLYGON_INVALID`, `CEILING_SPLIT_INVALID`.

### Server (`rooms.service.ts`)

- **`buildDocument`** (l.676-680) and **`shiftIntoNewFrame`** (l.259-264) shift `polygon` vertices and `split.a/b`
  together with x/z, rounded the same way.
- **Re-derive** the split region **after the shift, before `validateCeilingAreas`**. Templates and capture go
  through `buildDocument`, so they are covered.
- **Stale-client guard:** an old web tab or old draft sends an area with the same `id` and the same bounding rectangle
  (±1 mm) as a stored split area, but without `split`/`polygon`. The server then keeps the stored `split`/`polygon`. Any
  other difference counts as a user edit and the incoming rectangle wins.
- **Forward-only:** an older API's `z.object` strips the new keys on the next write. Rolling the API back after
  diagonal steps exist loses them. Recorded as accepted.

### Geometry (`extrude.ts`)

Feed `ceilingAreaOutline` into the existing dropped-area path (`extrude.ts:612-645`):
- `planeMesh` already triangulates (l.305);
- riser portions lying on walls are already dropped.

Result: an underside at `ceilingHeight − elevation` plus one vertical face along the diagonal. Walls are unchanged.
Test the case where the diagonal crosses the `ceilingFrame` band: the positioned area wins (`ceilingAreas.ts:155`).

## 3. Editor

### Web: DimensionsTab "Tavan"

- New choice **"Çapraz basamak"** next to the rectangle area and the frame.
- Input:
  1. Tap two points in the plan (snap to walls and corners, and show the cm distance from the nearest corner, editable).
  2. Tap the side that drops (both sides are highlighted).
  3. Drop height in cm.
- The plan shows the line and the shaded lower side. 3D shows the soffit.
- **The draft must round-trip `split`/`polygon`.** Today `save` always rebuilds `ceilingAreas` from the rectangle
  draft (`DimensionsTab.tsx:165,231-241,259`). Without this fix, renaming the room or changing the ceiling height would
  turn the step into its bounding rectangle. The draft carries the full area, and the rectangle fields are edited only
  for rectangle areas.
- Turkish copy:
  - "Çapraz basamak"
  - "Basamak çizgisinin iki ucuna dokun."
  - "Alçak taraf"
  - "Tavan ne kadar alçalıyor (cm)"
  - "Çapraz basamak artık odaya sığmıyor"

### Mobile

`FloorPlanCanvas.tsx` renders the outline only. Editing happens in the web editor (the WebView on the phone).

**Accepted limitation:** old mobile builds render the bounding rectangle in their plan sketch. For a corner-to-corner
diagonal that is the whole room. They never send `ceilingAreas` in a PATCH (`homeCapture.api.ts:72`), so no data is
lost.

## 4. Capture (later; depends on LV-0a/0b, LV-1, LV-2)

- A ceiling region from the LV extractor whose free boundary is one straight, non-axis segment becomes a `split`
  candidate:
  - the line fit RMS must be within the calibrated limit;
  - `a` and `b` are the segment's end points;
  - the drop comes from the region elevation.
- The candidate is confirmed or corrected in the review screen.
- A rotated RoomPlan `bulkhead`/`storage` box is only a hint ("Tavanda çapraz bir basamak var mı?"). It is never
  turned into a step.

## 5. Owner's home as the acceptance case

- Permission: the existing one covers the owner's own home videos and JSONs only (Drive Senior-Project/json and
  /video), kept outside the repo, with only the needed frames, deleted afterwards.
- Needed from the owner or those frames:
  - which room;
  - the two points where the step line meets the walls (cm from a named corner);
  - which side is lower;
  - the drop in cm.
- Recorded in `LV-5c-validation.md`. Acceptance: the drawn room matches the tape within 1 cm.

## 6. Milestones

| ID | Content | Depends on |
|---|---|---|
| LV-5c-m1 | Schema (base + split), `deriveSplitRegion`, `ceilingAreaOutline`, validation, `ceilingElevationAt`, mountRules, captureChecks, extrude; API shift/re-derive/stale guard, OpenAPI regen | none of LV-0; announce the shared-schema change to the RoomPlan/editor and M9 windows before commit |
| LV-5c-m2 | Web "Çapraz basamak" tool and draft round-trip; FloorPlanView; mobile FloorPlanCanvas render | m1 |
| LV-5c-d | Detection → `split` candidate | LV-0a/0b gate, LV-1, LV-2 (ceiling) |

## 7. Tests

**scene-schema**
- Old documents parse unchanged.
- `split` and `polygon` round-trip.

**scene-engine**
- `deriveSplitRegion` on:
  - a rectangle;
  - an L-shape where the line crosses only one arm;
  - an L-shape where the infinite line would cut two pieces (only the segment containing the midpoint counts);
  - a midpoint outside the room;
  - a degenerate split.
- Validation codes, including `CEILING_AREA_OUTSIDE` for an L-shaped room and `RAISED_POLYGON_UNSUPPORTED`.
- Headroom where the region overlaps a raised floor.
- `ceilingElevationAt` on both sides of the line.
- mountRules: an item straddling the line.
- extrude: one diagonal face, and the underside area equals the polygon area.
- The frame band crossed by the diagonal.

**API e2e (`keyif_roomplan_e2e`)**
- A client polygon is replaced by the derived one.
- An invalid split gives 400.
- The origin shift moves the polygon and the split.
- After a wall resize the region is re-derived; a resize that leaves the line outside the room gives 400.
- Stale-client rectangle without `split` keeps the split.

**Web**
- Two taps, side, height → saved split.
- Changing only the ceiling height keeps the split.
- Plan render.

**Mobile**
- `FloorPlanCanvas` renders the outline.

**Manual**
- The owner's room (§5), on web desktop and in the phone WebView.

## 8. Rollout

- API and web deploy together, then the mobile app.
- No migration. Forward-only (§2 server).
