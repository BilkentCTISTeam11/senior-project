/**
 * FR-ROOM-04: floor polygon + ceiling height → watertight floor / wall / ceiling geometry.
 * Output is renderer-agnostic (positions/normals/uvs/indices) so three.js, RealityKit or a
 * server-side check can consume it (NFR-MNT-01).
 */
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { ensureCounterClockwise, wallsOf } from './polygon';

export interface MeshData {
  positions: Float32Array; // xyz triples
  normals: Float32Array;
  uvs: Float32Array; // uv pairs, metres (tile textures at 1 m)
  indices: Uint32Array;
}

export interface WallMesh extends MeshData {
  wallIndex: number;
  length: number;
}

export interface RoomGeometry {
  floor: MeshData;
  ceiling: MeshData;
  walls: WallMesh[];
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
  const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) =>
    cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10_000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length]!;
      const i1 = idx[i]!;
      const i2 = idx[(i + 1) % idx.length]!;
      const a = poly[i0]!, b = poly[i1]!, c = poly[i2]!;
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
 * Extrudes the room. Walls are single quads facing inward; openings are not cut
 * (they are drawn as overlays in the editor) which keeps the shell watertight.
 */
export function extrudeRoom(room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>): RoomGeometry {
  const poly = ensureCounterClockwise(room.floorPolygon);
  const h = room.ceilingHeight;
  const walls: WallMesh[] = wallsOf(poly).map((w) => {
    const [sx, sz] = w.start;
    const [ex, ez] = w.end;
    const [nx, nz] = w.inwardNormal;
    const positions = new Float32Array([sx, 0, sz, ex, 0, ez, ex, h, ez, sx, h, sz]);
    const normals = new Float32Array([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz]);
    const uvs = new Float32Array([0, 0, w.length, 0, w.length, h, 0, h]);
    // Inward-facing: viewed from inside the room the quad must wind CCW.
    const indices = new Uint32Array([0, 2, 1, 0, 3, 2]);
    return { wallIndex: w.index, length: w.length, positions, normals, uvs, indices };
  });
  const area = Math.abs(poly.reduce((s, [x1, z1], i) => {
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    return s + x1 * z2 - x2 * z1;
  }, 0)) / 2;
  return {
    floor: planeMesh(poly, 0, true),
    ceiling: planeMesh(poly, h, false),
    walls,
    area,
    perimeter: walls.reduce((s, w) => s + w.length, 0),
  };
}
