/**
 * FR-ROOM-04: floor polygon + ceiling height → watertight floor / wall / ceiling geometry.
 * Output is renderer-agnostic (positions/normals/uvs/indices) so three.js, RealityKit or a
 * server-side check can consume it (NFR-MNT-01).
 */
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise, signedArea, wallsOf } from './polygon';
import { raisedAreaCorners } from './raisedAreas';

/** Fixed wall body thickness in metres. It grows outwards from the authored room polygon. */
export const WALL_THICKNESS = 0.1;

export interface MeshData {
  positions: Float32Array; // xyz triples
  normals: Float32Array;
  uvs: Float32Array; // uv pairs, metres (tile textures at 1 m)
  indices: Uint32Array;
}

export interface WallMesh extends MeshData {
  wallIndex: number;
  length: number;
  /** Exterior vertical face. */
  outer: MeshData;
  /** Horizontal top face joining the inner and outer wall faces. */
  cap: MeshData;
  /**
   * The wall body's cross-section at its start and end, on the mitre plane it shares with its
   * neighbour. Faces outward along the wall (away from the body), so it is hidden inside a
   * neighbouring wall and becomes the solid end of the wall once that neighbour fades away.
   */
  startCap: MeshData;
  endCap: MeshData;
}

/**
 * The block of wall body at a convex corner of the room, outside the two inner faces. It is kept apart
 * from the walls so it can go with whichever neighbour fades: if it stayed attached to one wall, that
 * wall would keep a diagonal stub sticking out past the fading wall's inner plane. Split along the
 * mitre plane in two halves so each half keeps its own wall's colour.
 */
export interface CornerMesh {
  /** Polygon vertex the block sits on (the start of `nextWall`). */
  vertexIndex: number;
  prevWall: number;
  nextWall: number;
  /** Half that continues the previous wall (its outer plane, its colour). */
  prev: MeshData;
  /** Half that continues the next wall. */
  next: MeshData;
}

export interface RoomGeometry {
  floor: MeshData;
  ceiling: MeshData;
  walls: WallMesh[];
  /** One block per convex corner; concave corners stay mitred inside the two walls. */
  corners: CornerMesh[];
  raisedTops: MeshData[];
  raisedRisers: MeshData[];
  /** Metres. */
  area: number;
  perimeter: number;
}

/** Ear-clipping triangulation for a simple polygon (CCW). Returns index triples into `poly`. */
export function triangulate(poly: readonly Vec2[]): number[] {
  const n = poly.length;
  if (n < 3) return [];
  const idx = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  const cross = (a: Vec2, b: Vec2, c: Vec2) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) =>
    cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10_000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length]!;
      const i1 = idx[i]!;
      const i2 = idx[(i + 1) % idx.length]!;
      const a = poly[i0]!,
        b = poly[i1]!,
        c = poly[i2]!;
      if (cross(a, b, c) <= 1e-9) continue; // reflex vertex
      let ear = true;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (inside(poly[j]!, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      out.push(i0, i1, i2);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate input; return what we have
  }
  if (idx.length === 3) out.push(idx[0]!, idx[1]!, idx[2]!);
  return out;
}

function planeMesh(poly: readonly Vec2[], y: number, up: boolean): MeshData {
  const tris = triangulate(poly);
  const positions = new Float32Array(poly.length * 3);
  const normals = new Float32Array(poly.length * 3);
  const uvs = new Float32Array(poly.length * 2);
  poly.forEach(([x, z], i) => {
    positions.set([x, y, z], i * 3);
    normals.set([0, up ? 1 : -1, 0], i * 3);
    uvs.set([x, z], i * 2);
  });
  // Floor faces up (+Y): with CCW-in-(x,z) winding the triangle normal points −Y, so flip for the floor.
  const indices = new Uint32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    if (up) indices.set([tris[i]!, tris[i + 2]!, tris[i + 1]!], i);
    else indices.set([tris[i]!, tris[i + 1]!, tris[i + 2]!], i);
  }
  return { positions, normals, uvs, indices };
}

/**
 * Extrudes the room. The authored polygon is the inner face of a fixed-thickness wall body;
 * openings are not cut (they are drawn as overlays in the editor) which keeps the shell watertight.
 */
export function extrudeRoom(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'> &
    Partial<Pick<RoomDocument, 'raisedAreas'>>,
  wallThickness = WALL_THICKNESS,
): RoomGeometry {
  const poly = ensureCounterClockwise(room.floorPolygon);
  const h = room.ceilingHeight;
  const outerPolygon = offsetPolygon(poly, wallThickness);
  const wallList = wallsOf(poly);
  const count = wallList.length;
  const orientation = signedArea(poly) >= 0 ? 1 : -1;
  // A vertex is convex when the boundary turns the same way as the polygon winds.
  const convex = wallList.map((after, v) => {
    const before = wallList[(v - 1 + count) % count]!;
    return (before.dir[0] * after.dir[1] - before.dir[1] * after.dir[0]) * orientation > 1e-9;
  });
  const outwardOf = (w: { inwardNormal: Vec2 }): Vec2 => [-w.inwardNormal[0], -w.inwardNormal[1]];
  /**
   * Where a wall's outer face ends at a vertex. At a convex corner the wall stops square, on the line
   * through its inner corner (the corner block covers the rest); at a concave corner the two walls
   * still meet on the mitre plane, which lies behind the neighbour's inner face.
   */
  const outerEndAt = (vertex: number, inner: Vec2, outward: Vec2): Vec2 =>
    convex[vertex]
      ? [inner[0] + outward[0] * wallThickness, inner[1] + outward[1] * wallThickness]
      : outerPolygon[vertex]!;
  const walls: WallMesh[] = wallList.map((w) => {
    const [sx, sz] = w.start;
    const [ex, ez] = w.end;
    const [nx, nz] = w.inwardNormal;
    const positions = new Float32Array([sx, 0, sz, ex, 0, ez, ex, h, ez, sx, h, sz]);
    const normals = new Float32Array([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz]);
    const uvs = new Float32Array([0, 0, w.length, 0, w.length, h, 0, h]);
    // Inward-facing: viewed from inside the room the quad must wind CCW. (The outer quad below faces
    // the other way, hence its opposite order; a wrong one flips the shading normal of the
    // double-sided wall material, so lamps and the sun would light the wall from behind.)
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
    const outerStart = outerEndAt(w.index, w.start, outwardOf(w));
    const outerEnd = outerEndAt((w.index + 1) % count, w.end, outwardOf(w));
    const outerLength = Math.hypot(outerEnd[0] - outerStart[0], outerEnd[1] - outerStart[1]);
    const [osx, osz] = outerStart;
    const [oex, oez] = outerEnd;
    const outerNormal: Vec2 = [-nx, -nz];
    const outer: MeshData = {
      positions: new Float32Array([osx, 0, osz, oex, 0, oez, oex, h, oez, osx, h, osz]),
      normals: new Float32Array([
        outerNormal[0],
        0,
        outerNormal[1],
        outerNormal[0],
        0,
        outerNormal[1],
        outerNormal[0],
        0,
        outerNormal[1],
        outerNormal[0],
        0,
        outerNormal[1],
      ]),
      uvs: new Float32Array([0, 0, outerLength, 0, outerLength, h, 0, h]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    };
    const cap: MeshData = {
      positions: new Float32Array([sx, h, sz, ex, h, ez, oex, h, oez, osx, h, osz]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, w.length, 0, w.length, wallThickness, 0, wallThickness]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const startCap = crossSection([sx, sz], outerStart, h, [-w.dir[0], -w.dir[1]]);
    const endCap = crossSection([ex, ez], outerEnd, h, w.dir);
    return {
      wallIndex: w.index,
      length: w.length,
      positions,
      normals,
      uvs,
      indices,
      outer,
      cap,
      startCap,
      endCap,
    };
  });
  const corners: CornerMesh[] = [];
  wallList.forEach((next, v) => {
    if (!convex[v]) return;
    const prev = wallList[(v - 1 + count) % count]!;
    const corner = poly[v]!;
    const prevOut = outwardOf(prev);
    const nextOut = outwardOf(next);
    const prevEdge: Vec2 = [
      corner[0] + prevOut[0] * wallThickness,
      corner[1] + prevOut[1] * wallThickness,
    ];
    const nextEdge: Vec2 = [
      corner[0] + nextOut[0] * wallThickness,
      corner[1] + nextOut[1] * wallThickness,
    ];
    const tip = outerPolygon[v]!;
    corners.push({
      vertexIndex: v,
      prevWall: prev.index,
      nextWall: next.index,
      prev: wedge(corner, prevEdge, tip, h, prevOut),
      next: wedge(corner, tip, nextEdge, h, nextOut),
    });
  });
  const area =
    Math.abs(
      poly.reduce((s, [x1, z1], i) => {
        const [x2, z2] = poly[(i + 1) % poly.length]!;
        return s + x1 * z2 - x2 * z1;
      }, 0),
    ) / 2;
  const raisedTops: MeshData[] = [];
  const raisedRisers: MeshData[] = [];
  for (const raised of room.raisedAreas ?? []) {
    const corners = raisedAreaCorners(raised);
    raisedTops.push(planeMesh(corners, raised.elevation, true));
    for (let i = 0; i < corners.length; i++) {
      const start = corners[i]!;
      const end = corners[(i + 1) % corners.length]!;
      const dx = end[0] - start[0];
      const dz = end[1] - start[1];
      const length = Math.hypot(dx, dz);
      const dir: Vec2 = [dx / length, dz / length];
      // Omit only the portions of this edge that coincide with a room wall.
      const covered = wallsOf(poly)
        .flatMap((wall): { from: number; to: number }[] => {
          const crossStart = dx * (wall.start[1] - start[1]) - dz * (wall.start[0] - start[0]);
          const crossEnd = dx * (wall.end[1] - start[1]) - dz * (wall.end[0] - start[0]);
          if (Math.abs(crossStart) > 1e-6 || Math.abs(crossEnd) > 1e-6) return [];
          const t0 = (wall.start[0] - start[0]) * dir[0] + (wall.start[1] - start[1]) * dir[1];
          const t1 = (wall.end[0] - start[0]) * dir[0] + (wall.end[1] - start[1]) * dir[1];
          const from = Math.max(0, Math.min(t0, t1));
          const to = Math.min(length, Math.max(t0, t1));
          return to - from > 1e-6 ? [{ from, to }] : [];
        })
        .sort((a, b) => a.from - b.from);
      let cursor = 0;
      for (const interval of covered) {
        if (interval.from > cursor + 1e-6) {
          raisedRisers.push(riserMesh(start, dir, cursor, interval.from, raised.elevation));
        }
        cursor = Math.max(cursor, interval.to);
      }
      if (length > cursor + 1e-6) {
        raisedRisers.push(riserMesh(start, dir, cursor, length, raised.elevation));
      }
    }
  }
  return {
    floor: planeMesh(poly, 0, true),
    ceiling: planeMesh(poly, h, false),
    walls,
    corners,
    raisedTops,
    raisedRisers,
    area,
    perimeter: walls.reduce((s, w) => s + w.length, 0),
  };
}

/**
 * The vertical quad from an inner wall corner to its outer (mitre) corner, wound so that its front
 * face looks along `outward` (a direction in the floor plane pointing away from the wall body).
 */
function crossSection(inner: Vec2, outer: Vec2, height: number, outward: Vec2): MeshData {
  const positions = new Float32Array([
    inner[0], 0, inner[1],
    inner[0], height, inner[1],
    outer[0], height, outer[1],
    outer[0], 0, outer[1],
  ]);
  // Normal of triangle (0, 1, 2): (0, h, 0) × (dx, h, dz) = (h·dz, 0, -h·dx), horizontal.
  const dx = outer[0] - inner[0];
  const dz = outer[1] - inner[1];
  const facing = dz * outward[0] - dx * outward[1] >= 0;
  const length = Math.hypot(dx, dz) || 1;
  const nx = ((facing ? 1 : -1) * dz) / length;
  const nz = ((facing ? 1 : -1) * -dx) / length;
  return {
    positions,
    normals: new Float32Array([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz]),
    uvs: new Float32Array([0, 0, 0, height, length, height, length, 0]),
    indices: new Uint32Array(facing ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]),
  };
}

/**
 * One half of a corner block: the triangle a → b → c on top (a is the inner corner) and the
 * vertical outer face over the edge b → c, which lies in the plane of the wall it continues and faces
 * `outward`. Both are wound to face the way their normals say.
 */
function wedge(a: Vec2, b: Vec2, c: Vec2, height: number, outward: Vec2): MeshData {
  const topUp = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0;
  const dx = c[0] - b[0];
  const dz = c[1] - b[1];
  const sideOut = -dz * outward[0] + dx * outward[1] >= 0;
  const length = Math.hypot(dx, dz);
  return {
    positions: new Float32Array([
      a[0], height, a[1],
      b[0], height, b[1],
      c[0], height, c[1],
      b[0], 0, b[1],
      c[0], 0, c[1],
      c[0], height, c[1],
      b[0], height, b[1],
    ]),
    normals: new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0,
      outward[0], 0, outward[1], outward[0], 0, outward[1],
      outward[0], 0, outward[1], outward[0], 0, outward[1],
    ]),
    uvs: new Float32Array([
      a[0], a[1], b[0], b[1], c[0], c[1],
      0, 0, length, 0, length, height, 0, height,
    ]),
    indices: new Uint32Array([
      ...(topUp ? [0, 1, 2] : [0, 2, 1]),
      ...(sideOut ? [3, 4, 5, 3, 5, 6] : [3, 5, 4, 3, 6, 5]),
    ]),
  };
}

function riserMesh(start: Vec2, dir: Vec2, from: number, to: number, height: number): MeshData {
  const x0 = start[0] + dir[0] * from;
  const z0 = start[1] + dir[1] * from;
  const x1 = start[0] + dir[0] * to;
  const z1 = start[1] + dir[1] * to;
  const normal: Vec2 = [dir[1], -dir[0]]; // outward from the raised rectangle
  return {
    positions: new Float32Array([x0, 0, z0, x1, 0, z1, x1, height, z1, x0, height, z0]),
    normals: new Float32Array([
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
      normal[0],
      0,
      normal[1],
    ]),
    uvs: new Float32Array([from, 0, to, 0, to, height, from, height]),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
  };
}
