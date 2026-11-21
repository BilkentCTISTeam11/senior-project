import { ShapeUtils, Vector2 } from 'three';
import {
  axisPoint, differenceMulti, interiorWallAxis, offsetRing, structureBottom, structureCorners, unionMulti, WALL_THICKNESS,
  type MeshData, type MultiPoly2, type SharedWallBody, type WallSegment,
} from '@keyif/scene-engine';
import type { RoomOpening, RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';

/**
 * The solid top of the cut walls in the home overview (owner, 2026-11-10: "the walls are shortened but they look hollow inside").
 * The level and room stages clip a room's walls with a plane at a low height; the clip leaves the wall bodies open, so you
 * look into them. This module builds the flat cross-section to lay on the cut: pure, in the room's own frame (x, z) at height 0
 * (the scene sets the mesh's y from the animated cut), no three.js scene objects.
 *
 * Where the walls sit (`extrude.ts`): the authored polygon is the INNER face and the body grows OUTWARD by `WALL_THICKNESS`
 * (mitred corners, `offsetPolygon`, the same mitres `offsetRing` builds). So the perimeter band is the polygon grown by the wall
 * thickness minus the polygon. Doors and windows are holes through the wall; at a given cut height the wall body is open there
 * when the opening spans that height (`sill < cut < sill + height`): a door always, a window only when its sill is below the cut.
 * Interior walls and columns (`structures`) are footprints from the floor (or from `structureBottom` for a hanging wall) to the
 * ceiling; they are capped when the cut passes through them, with their own door/window gaps.
 */
const EPS = 1e-6;
/** The gap rectangles reach this far into the room, so a gap never leaves a hairline of band at the inner face. */
const GAP_INWARD = 0.02;

export interface WallCapDoc {
  openings: readonly Pick<RoomOpening, 'wallIndex' | 'offset' | 'width' | 'sillHeight' | 'height'>[];
  structures: readonly RoomStructure[];
  structureOpenings: readonly Pick<StructureOpening, 'structureId' | 'offset' | 'width' | 'sillHeight' | 'height'>[];
  /**
   * P3-3f: the intervals of the room's own walls that a shared body replaces (`sharedWallSkips`; `u` along the wall, `y` above the
   * room's floor). The body draws its own cap there, so the room's band is left out over them (no sliver of cap enters the neighbour).
   */
  skips?: readonly { wallIndex: number; u0: number; u1: number; y0: number; y1: number; corners?: boolean }[];
}

/** True when an opening is a hole through the wall at the height `cut` (its span contains the cut). */
export function opensAt(o: { sillHeight: number; height: number }, cut: number): boolean {
  return o.sillHeight < cut - EPS && o.sillHeight + o.height > cut + EPS;
}

/** A rectangle along a straight wall face: `along` metres from `start` along `dir`, from `back` to `front` metres across (positive = along `normal`). */
function rect(start: Vec2, dir: Vec2, normal: Vec2, u0: number, u1: number, back: number, front: number): MultiPoly2 {
  const at = (u: number, v: number): Vec2 => [start[0] + dir[0] * u + normal[0] * v, start[1] + dir[1] * u + normal[1] * v];
  return [[[at(u0, back), at(u1, back), at(u1, front), at(u0, front)]]];
}

/**
 * The cross-section of the room's walls at the height `cut` (metres above the room's floor): perimeter band, door gaps and
 * interior walls. Empty array when there is nothing to cap (or the boolean ops fail on a malformed polygon).
 */
export function wallCapShape(room: { walls: readonly WallSegment[]; height: number }, doc: WallCapDoc, cut: number, thickness = WALL_THICKNESS): MultiPoly2 {
  if (room.walls.length < 3 || !(cut > 0) || !(cut < room.height - EPS)) return [];
  try {
    const polygon = room.walls.map((w) => [w.start[0], w.start[1]] as Vec2);
    // Perimeter: the grown polygon minus the room, minus the gaps (rectangles across the wall body).
    const gaps: MultiPoly2[] = [];
    for (const o of doc.openings) {
      const w = room.walls[o.wallIndex];
      if (!w || !opensAt(o, cut)) continue;
      const u0 = Math.max(0, Math.min(w.length, o.offset));
      const u1 = Math.max(u0, Math.min(w.length, o.offset + o.width));
      if (u1 - u0 < EPS) continue;
      const outward: Vec2 = [-w.inwardNormal[0], -w.inwardNormal[1]];
      gaps.push(rect(w.start, w.dir, outward, u0, u1, -GAP_INWARD, thickness * 2));
    }
    for (const k of doc.skips ?? []) {
      const w = room.walls[k.wallIndex];
      if (!w || !(cut > k.y0 + EPS) || !(cut < k.y1 - EPS)) continue;
      const u0 = Math.max(0, Math.min(w.length, k.u0));
      const u1 = Math.max(u0, Math.min(w.length, k.u1));
      if (u1 - u0 < EPS) continue;
      const outward: Vec2 = [-w.inwardNormal[0], -w.inwardNormal[1]];
      gaps.push(rect(w.start, w.dir, outward, u0, u1, -GAP_INWARD, thickness * 2));
      // E31: a wall that stands at full height up to its end takes its corner with it (the corner block is drawn with the wall):
      // no cap is left inside the corner, where it would show through the wall when it fades.
      if (k.corners && u0 < 1e-3) gaps.push(rect(w.start, w.dir, outward, -thickness * 2, 0, 0, thickness * 2));
      if (k.corners && u1 > w.length - 1e-3) gaps.push(rect(w.start, w.dir, outward, w.length, w.length + thickness * 2, 0, thickness * 2));
    }
    const band = differenceMulti(offsetRing(polygon, thickness), [[polygon]], ...gaps);
    const pieces: MultiPoly2[] = [band];
    // Interior walls and columns the cut passes through (a hanging wall whose underside is above the cut is clipped away whole).
    for (const s of doc.structures) {
      if (structureBottom(s, room.height) >= cut - EPS) continue;
      const footprint: MultiPoly2 = [[structureCorners(s)]];
      const holes: MultiPoly2[] = [];
      if (s.kind === 'WALL') {
        const axis = interiorWallAxis(s);
        for (const o of doc.structureOpenings) {
          if (o.structureId !== s.id || !opensAt(o, cut)) continue;
          const u0 = Math.max(0, Math.min(axis.length, o.offset));
          const u1 = Math.max(u0, Math.min(axis.length, o.offset + o.width));
          if (u1 - u0 < EPS) continue;
          holes.push(rect(axisPoint(axis, 0, 0), axis.dir, axis.normal, u0, u1, -(axis.thickness / 2 + GAP_INWARD), axis.thickness / 2 + GAP_INWARD));
        }
      }
      pieces.push(holes.length > 0 ? differenceMulti(footprint, ...holes) : footprint);
    }
    return pieces.length > 1 ? unionMulti(pieces) : band;
  } catch {
    return [];
  }
}

/** Flat horizontal mesh (y = 0, normals up, UVs = x / z) of a multi-polygon; holes triangulated. Null when it is empty. */
export function wallCapMesh(shape: MultiPoly2): MeshData | null {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const poly of shape) {
    const [outer, ...holes] = poly;
    if (!outer || outer.length < 3) continue;
    const contour = outer.map((p) => new Vector2(p[0], p[1]));
    const holeRings = holes.map((h) => h.map((p) => new Vector2(p[0], p[1])));
    const faces = ShapeUtils.triangulateShape(contour, holeRings);
    const base = positions.length / 3;
    for (const p of [...contour, ...holeRings.flat()]) positions.push(p.x, 0, p.y);
    for (const f of faces) indices.push(base + f[0]!, base + f[1]!, base + f[2]!);
  }
  if (indices.length === 0) return null;
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    normals[i * 3 + 1] = 1;
    uvs[i * 2] = positions[i * 3]!;
    uvs[i * 2 + 1] = positions[i * 3 + 2]!;
  }
  return { positions: Float32Array.from(positions), normals, uvs, indices: Uint32Array.from(indices) };
}

/** The cap mesh of a room at the cut height `cut`, or null when there is nothing to draw. */
export function wallCapFor(room: { walls: readonly WallSegment[]; height: number }, doc: WallCapDoc, cut: number): MeshData | null {
  return wallCapMesh(wallCapShape(room, doc, cut));
}

/**
 * P3-3f: the cross-section of a shared wall body at the home-frame height `cut` (its flat shape in home x/z): the quad between the
 * two inner faces minus its openings that are open at that height (the same rule as the rooms' own gaps, over the body's full
 * thickness). Empty when the cut is outside the body's height range or the boolean ops fail.
 */
export function bodyCapShape(body: SharedWallBody, cut: number): MultiPoly2 {
  if (!(cut > body.yMin + EPS) || !(cut < body.yMax - EPS)) return [];
  try {
    const [a0, a1, b1, b0] = body.polygon;
    const len = body.u1 - body.u0;
    if (!(len > EPS)) return [];
    const lerp = (p: Vec2, q: Vec2, t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const A = (u: number): Vec2 => lerp(a0, a1, (u - body.u0) / len);
    const B = (u: number): Vec2 => lerp(b0, b1, (u - body.u0) / len);
    // A gap reaches a little past both faces so it never leaves a hairline of cap.
    const toward = (u: number): Vec2 => {
      const p = A(u), q = B(u);
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
    };
    const gaps: MultiPoly2[] = [];
    for (const o of body.openings) {
      if (!opensAt({ sillHeight: o.y0, height: o.y1 - o.y0 }, cut)) continue;
      const u0 = Math.max(body.u0, o.u0), u1 = Math.min(body.u1, o.u1);
      if (u1 - u0 < EPS) continue;
      const n0 = toward(u0), n1 = toward(u1);
      const p0 = A(u0), p1 = A(u1), q0 = B(u0), q1 = B(u1);
      gaps.push([[[
        [p0[0] - n0[0] * GAP_INWARD, p0[1] - n0[1] * GAP_INWARD],
        [p1[0] - n1[0] * GAP_INWARD, p1[1] - n1[1] * GAP_INWARD],
        [q1[0] + n1[0] * GAP_INWARD, q1[1] + n1[1] * GAP_INWARD],
        [q0[0] + n0[0] * GAP_INWARD, q0[1] + n0[1] * GAP_INWARD],
      ]]]);
    }
    const whole: MultiPoly2 = [[[a0, a1, b1, b0]]];
    return gaps.length > 0 ? differenceMulti(whole, ...gaps) : whole;
  } catch {
    return [];
  }
}

/** The cap mesh of a shared wall body at the home-frame height `cut` (flat at y = 0, home x/z), or null when there is nothing to draw. */
export function bodyCapFor(body: SharedWallBody, cut: number): MeshData | null {
  return wallCapMesh(bodyCapShape(body, cut));
}
