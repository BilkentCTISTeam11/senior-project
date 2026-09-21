/**
 * FR-ROOM-04: floor polygon + ceiling height → watertight floor / wall / ceiling geometry.
 * Output is renderer-agnostic (positions/normals/uvs/indices) so three.js, RealityKit or a
 * server-side check can consume it (NFR-MNT-01).
 */
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { offsetPolygon } from './offset';
import { ensureCounterClockwise, wallsOf } from './polygon';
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

export interface RoomGeometry {
  floor: MeshData;
  ceiling: MeshData;
  walls: WallMesh[];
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
  const walls: WallMesh[] = wallsOf(poly).map((w) => {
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
    const outerStart = outerPolygon[w.index]!;
    const outerEnd = outerPolygon[(w.index + 1) % outerPolygon.length]!;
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
      uvs: new Float32Array([0, 0, w.length, 0, w.length, h, 0, h]),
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
