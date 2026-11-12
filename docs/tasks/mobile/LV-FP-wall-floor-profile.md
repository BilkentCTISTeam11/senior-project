# LV-FP — Floor profile along walls and structures (geometry interface for stepped/sloped skirting)

Status: rev 2, 2026-11-02 (architect review applied).

Requested by the Katalog v2 window on 2026-11-01. Skirting (ClickUp z8tj1hpght, owned by Katalog v2) must follow
stairs, sloped floors and step edges. This spec defines only the **geometry interface**. Skirting presets, profiles,
materials and the `baseboardGeometry` changes belong to Katalog v2.

## 1. Current state (verified, HEAD dd76053d)

- **Room walls:** `baseboardGeometry` (`packages/scene-engine/src/extrude.ts:1027`) draws every strip from `y = 0`
  (`baseboardSegment`, l.1176). It cuts only where `sillHeight <= 1e-6` (l.1037). The `room` it receives contains only
  `floorPolygon`/`openings`.
- **Structures:** `structureBaseboards` (l.1088) does the same around columns and interior walls.
- **Raised areas are ignored:**
  - where one touches a wall, the skirting runs hidden inside the platform;
  - along its riser there is none.
- **Floor height:** `floorElevationAt` (`raisedAreas.ts:63`) gives the absolute height above base floor 0 (a box test).
  The home model's level offset lives outside the room, so 0 is the correct reference.
- **Floor sources today:** raised areas only. Validation allows one, an axis rectangle (`raisedAreas.ts:29`). There is
  no ramp schema. Stairs are a home connection (`ConnectionKind.STAIR`) with empty params until P3-6.
- **Raised risers:** `extrude.ts:574-607` already computes them minus the parts lying on walls.

## 2. Interface (scene-engine, pure, derived; nothing stored)

```ts
export type FloorSpan =
  | { kind: 'FLAT'; s0: number; s1: number; y: number; sourceId?: string }
  /** Zero-length vertical jump at s; dy > 0 = up when walking from s = 0 towards s = length. */
  | { kind: 'STEP'; s: number; y0: number; y1: number; sourceId?: string }
  /** Ramp; slope = dy/ds. No source yet. */
  | { kind: 'SLOPE'; s0: number; s1: number; y0: number; y1: number; slope: number; sourceId?: string }
  /** Stair run along the line: treads are FLAT/STEP pairs inside; pitch line from first to last nosing. No source yet. */
  | { kind: 'STAIR'; s0: number; s1: number; y0: number; y1: number; slope: number; treads: Array<{ s0: number; s1: number; y: number }>; sourceId?: string }
  /** Floor not defined here (segment outside the room polygon): no skirting. */
  | { kind: 'UNKNOWN'; s0: number; s1: number };

export interface FloorProfile {
  length: number;
  /** Ordered by s, covering [0, length] without gaps; STEP spans sit between the spans they join. */
  spans: FloorSpan[];
}

/** Core: floor height along the plan segment a→b, sampled just on the `inward` side (1 mm). */
export function floorProfileAlong(room: FloorSourcesLike, a: Vec2, b: Vec2, inward: Vec2): FloorProfile;
/** Room wall i, inner face. */
export function wallFloorProfile(room: FloorSourcesLike, wallIndex: number): FloorProfile;
/** One face of a structure outline (column / interior wall), outer side, same face order as structureBaseboards. */
export function structureFaceFloorProfile(room: FloorSourcesLike, structureId: string, faceIndex: number): FloorProfile;
/** Free riser edges of raised areas (not on a wall): the shared extraction now inside extrude.ts:574-607. */
export function stepEdges(room: FloorSourcesLike): Array<{ a: Vec2; b: Vec2; yLow: number; yHigh: number; sourceId: string }>;
```

`FloorSourcesLike = Pick<RoomDocument, 'floorPolygon' | 'raisedAreas' | 'structures'>`. Ramps and stairs are added
when their schemas exist.

### Computation

- The profile is computed **analytically**: the a→b segment is intersected with each raised-area outline (rectangle
  now, LV-4 polygon later, through one outline helper). There is no sampling on a grid, and it does not depend on the
  `floorElevationAt` box test.
- Overlapping sources take the highest y, matching `floorElevationAt`.
- `extrude.ts` raised risers and `stepEdges` share one extraction, so the two cannot drift apart.

## 3. Contract for the skirting side (Katalog v2 implements)

| Span | What the skirting does |
|---|---|
| FLAT | Strip sits at span y |
| STEP | Strip ends; a vertical return or mitred upturn joins the levels (preset). Default: a vertical return |
| SLOPE / STAIR | Raked strip parallel to `slope` or stepped along `treads` (preset). Default: stepped |
| UNKNOWN | No strip |

- **Openings:** the cut rule becomes `sillHeight <= y(s) + ε` (sills are measured from base floor 0). Otherwise a door
  that opens onto a platform keeps its strip.
- **Corners:**
  - When the adjacent walls' y at the shared vertex are equal, the corner post works as today.
  - When they differ, there is **no corner post**, and each strip gets an end cap (the `hasPrevious`/`hasNext` logic,
    `extrude.ts:1056`). A post that took the higher y would float.
- **Signature:** `baseboardGeometry`/`structureBaseboards` widen their `Pick` to include `raisedAreas`/`structures`.
  Callers in `RoomShell.tsx` and the editor store pass the room.
- **Regression:** a room with no raised areas gives one FLAT span at 0 per wall, and baseboard output stays
  byte-identical to today.

## 4. Tests (scene-engine, LV-owned)

- No raised areas: a single FLAT 0 span, plus the byte-identical baseboard regression above (run by Katalog v2 once they
  consume it).
- A raised area against a wall: FLAT 0, STEP up, FLAT e, STEP down, FLAT 0 at exact offsets. Also a platform covering a
  wall end and a corner.
- A raised area not touching the wall: the profile is flat, and `stepEdges` returns its 4 edges.
- A column standing on a platform: the structure face profiles are FLAT e.
- Rotated rooms, non-convex polygons, and a wall segment leaving the polygon (UNKNOWN).
- `stepEdges` equals the riser segments that `extrudeRoom` emits.

## 5. Ownership and order

- LV owns `floorProfileAlong` and its wrappers, `stepEdges`, the shared riser extraction refactor and the tests above.
  This is milestone LV-FP, done by Claude sub-agents, with no LV-0 dependency.
- Katalog v2 (z8tj1hpght) consumes the profiles in `baseboardGeometry`/`structureBaseboards`, owns the opening-cut and
  corner rules above, and owns the presets.
- The SLOPE source (ramps; no schema owner yet) and the STAIR source (P3-6) plug in later without changing the
  interface.
