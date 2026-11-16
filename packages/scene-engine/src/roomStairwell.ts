import pc from 'polygon-clipping';
import { homeToSpace, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { CEILING_EDGE_THICKNESS, WALL_THICKNESS, type MeshData } from './extrude';
import type { HomeStair } from './homeStairs';
import { ceilingFaces, type CeilingRoomLike } from './ceilingSurface';
import { boxesApart, boxOf, cutRoomFloor, roomBox, stairwellOpening, stairwellWarn } from './stairwell';

/**
 * P3-6i: the stairwell openings of a home as seen from one room, and the cuts they make (pure).
 *
 * `stairwellRingsFor` is the single ring computation shared by the dollhouse (`homeDollhouse`) and the single-room view
 * (`roomStairView`). `applyStairwellCut` and `cutCeilingForStairwell` wrap `cutRoomFloor` for the editor's `extrudeRoom`
 * result; nothing here edits `stairwell.ts` or `extrude.ts`.
 */

const finite = (n: number) => Number.isFinite(n);

/** What the ring computation needs from a space: level, home-frame transform, floor polygon (room frame). */
export interface StairwellSpace {
  levelId: string;
  x: number;
  z: number;
  rotationY: number;
  elevation: number;
  room: { floorPolygon: readonly Vec2[] };
}

/**
 * The stairwell openings that cut this room's floor, in the room frame (rings, counter-clockwise). Only stairs with a
 * layout and params whose upper level is the space's level count. The opening is measured at the room's own floor height
 * `floorY` (the stored one when equal to the stair's `upperY`, else re-derived with the well's `exclude`), and rooms whose
 * home-frame box is more than 10 cm from the opening's box are skipped before any clipping. Rings are NOT clipped to the
 * room polygon (`cutRoomFloor` does that).
 */
export function stairwellRingsFor(space: StairwellSpace, floorY: number, stairs: readonly HomeStair[]): Vec2[][] {
  const rings: Vec2[][] = [];
  for (const s of stairs) {
    if (!s.layout || !s.params || s.upperLevelId === null) continue;
    if (s.upperLevelId !== space.levelId) continue;
    const o = floorY === s.upperY ? s.stairwell : stairwellOpening(s.layout, floorY, { exclude: s.well?.exclude ?? [] });
    if (boxesApart(boxOf(o.flat()), roomBox(space))) continue;
    for (const ring of o) rings.push(ring.map((p) => homeToSpace(space, p) as Vec2));
  }
  return rings;
}

/** The `extrudeRoom` parts the floor cut replaces. */
export interface CuttableRoomGeometry {
  floor: MeshData;
  floorBottom: MeshData;
  raisedTops: MeshData[];
  raisedRisers: MeshData[];
  /** LV-8c: optional so older callers still type-check; clipped by the cut when present. */
  raisedWallCaps?: MeshData[];
}
/** The room fields the floor cut reads: the polygon and the room's LIVE raised areas (the ones the geometry was extruded from). */
export interface CuttableRoom {
  floorPolygon: readonly Vec2[];
  raisedAreas?: readonly RaisedArea[];
}

/**
 * Cuts the stairwell out of an `extrudeRoom` result: `floor`, `floorBottom`, `raisedTops` and `raisedRisers` are replaced
 * and `floorHoleSides` (the cut edges, y 0 to -WALL_THICKNESS, normals into the hole) is added. Returns `geometry`
 * ITSELF (same object) when there are no rings, when the openings miss the room, or on any failure (dev warning), so
 * callers can compare identities. The input is never mutated.
 */
export function applyStairwellCut<G extends CuttableRoomGeometry>(
  geometry: G,
  room: CuttableRoom,
  floorRings: readonly (readonly Vec2[])[],
): G & { floorHoleSides?: MeshData } {
  if (floorRings.length === 0) return geometry;
  let cut;
  try {
    cut = cutRoomFloor({
      floorPolygon: room.floorPolygon.map((p) => [p[0], p[1]] as Vec2),
      opening: floorRings,
      raisedAreas: [...(room.raisedAreas ?? [])] as never,
      raisedTops: geometry.raisedTops,
      raisedRisers: geometry.raisedRisers,
      ...(geometry.raisedWallCaps ? { raisedWallCaps: geometry.raisedWallCaps } : {}),
    });
  } catch (e) {
    stairwellWarn('floor cut failed; the floor stays uncut', e);
    return geometry;
  }
  if (!cut || cut.failed) return geometry; // a failed cut was warned about inside `cutRoomFloor`; the identity of `geometry` is the report here
  const ok = [cut.floor, cut.floorBottom, cut.floorHoleSides, ...cut.raisedTops, ...cut.raisedRisers, ...(cut.raisedWallCaps ?? [])].every((m) => m.positions.every(finite));
  if (!ok) return geometry;
  return {
    ...geometry,
    floor: cut.floor,
    floorBottom: cut.floorBottom,
    raisedTops: cut.raisedTops,
    raisedRisers: cut.raisedRisers,
    ...(cut.raisedWallCaps ? { raisedWallCaps: cut.raisedWallCaps } : {}),
    floorHoleSides: cut.floorHoleSides,
  };
}

/** The ring's overlap area with any outline above `minArea` m². Rings and outlines may wind either way. */
export function ringsOverlapOutlines(
  rings: readonly (readonly Vec2[])[],
  outlines: readonly (readonly Vec2[])[],
  minArea = 1e-6,
): boolean {
  for (const outline of outlines) {
    if (outline.length < 3) continue;
    for (const ring of rings) {
      if (ring.length < 3) continue;
      const hit = pc.intersection([toRing(outline)], [toRing(ring)]);
      let area = 0;
      for (const poly of hit) poly.forEach((r, i) => (area += (i === 0 ? 1 : -1) * Math.abs(shoelace(r))));
      if (area > minArea) return true;
    }
  }
  return false;
}

const toRing = (r: readonly Vec2[]): [number, number][] => r.map((p) => [p[0], p[1]] as [number, number]);
function shoelace(r: readonly (readonly number[])[]): number {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    s += a[0]! * b[1]! - b[0]! * a[1]!;
  }
  return s / 2;
}

const lift = (m: MeshData, dy: number): MeshData => {
  const positions = new Float32Array(m.positions);
  for (let i = 1; i < positions.length; i += 3) positions[i] = positions[i]! + dy;
  return { positions, normals: new Float32Array(m.normals), uvs: new Float32Array(m.uvs), indices: new Uint32Array(m.indices) };
};

/** The room fields the ceiling cut reads (a `RoomDocument` satisfies it). */
export type CeilingCutRoom = CeilingRoomLike;

export interface CeilingStairwellCut {
  /** The flat main ceiling plane at `ceilingHeight` with the hole cut out (faces down, like `RoomGeometry.ceiling`). */
  ceiling: MeshData;
  /** The slab's top over the room, `ceilingHeight + CEILING_EDGE_THICKNESS`, with the hole cut out (faces up, no wall strips). */
  slabTop: MeshData;
  /** The cut edges of the hole, from `ceilingHeight` to the slab top, normals into the hole. */
  holeSides: MeshData;
}

/**
 * The ceiling of a room whose upper neighbour's stair comes up through it: the flat main ceiling and slab top cut by the
 * `ceilingRings` (room frame), plus the hole's side strip lifted to the slab (`ceilingHeight` .. `+ WALL_THICKNESS`).
 * ALL OR NOTHING: returns null (leave the ceiling uncut, dev warning) when there are no rings, when any lowered ceiling face
 * (dropped area, its slope, the ceiling frame and its transition) overlaps a ring, when the openings miss the room, or on
 * failure. Recess holes are the caller's check (`ringsOverlapOutlines` with the hole outlines). The input is not mutated.
 */
export function cutCeilingForStairwell(
  room: CeilingCutRoom,
  ceilingRings: readonly (readonly Vec2[])[],
): CeilingStairwellCut | null {
  if (ceilingRings.length === 0) return null;
  try {
    // CV2-23 C0b decision (review R2): this is a cut/mesh fact, so it keeps the mesh-only `ceilingFaces`; a ceiling
    // member does NOT refuse a stairwell cut in C0b (behaviour unchanged). Revisit with the member schema (C6).
    const faces = ceilingFaces(room);
    // LV-8b: a ring's faces are its region triangles, so a stairwell inside a hole of the ring does not meet the soffit.
    if (ringsOverlapOutlines(ceilingRings, faces.map((f) => f.outline))) {
      stairwellWarn('a dropped ceiling area, frame or slope meets the stairwell; the ceiling stays uncut');
      return null;
    }
    const cut = cutRoomFloor({
      floorPolygon: room.floorPolygon.map((p) => [p[0], p[1]] as Vec2),
      opening: ceilingRings,
      raisedAreas: [],
      raisedTops: [],
      raisedRisers: [],
    });
    if (!cut || cut.failed) return null;
    const h = room.ceilingHeight;
    // The cut floor (y 0, up) becomes the slab top, the underside (y -WT, down) the ceiling plane, the sides span the slab.
    const result: CeilingStairwellCut = {
      ceiling: lift(cut.floorBottom, h + WALL_THICKNESS),
      slabTop: lift(cut.floor, h + CEILING_EDGE_THICKNESS),
      holeSides: lift(cut.floorHoleSides, h + CEILING_EDGE_THICKNESS),
    };
    if (![result.ceiling, result.slabTop, result.holeSides].every((m) => m.positions.every(finite))) return null;
    return result;
  } catch (e) {
    stairwellWarn('ceiling cut failed; the ceiling stays uncut', e);
    return null;
  }
}
