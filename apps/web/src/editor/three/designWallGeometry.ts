import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { Vec2 } from '@keyif/scene-schema';
import type { Rect } from '../designWalls/wallFrame';

/** Overlay distance in front of the surface it paints (a finish quad on a wall face): clear of z-fighting at editor distances. */
export const DESIGN_WALL_LIFT = 0.003;

export interface WallFrameLike {
  start: Vec2;
  dir: Vec2;
  inwardNormal: Vec2;
}

const finish = (positions: number[], normals: number[], uvs: number[]): BufferGeometry => {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(positions.length / 3 === 0 ? [] : Array.from({ length: (positions.length / 12) * 6 }, (_, i) => Math.floor(i / 6) * 4 + [0, 1, 2, 0, 2, 3][i % 6]!));
  return g;
};

/**
 * One quad per rectangle on a wall, `depth` metres into the room from the wall's inner face (the lift of an overlay, or a lining's protrusion plus the
 * lift), facing the room. UVs are metres along the wall and up, like the wall's own face. Pure.
 */
export function wallQuadsGeometry(wall: WallFrameLike, rects: readonly Rect[], depth: number): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const [nx, nz] = wall.inwardNormal;
  const at = (u: number, y: number): [number, number, number] => [wall.start[0] + wall.dir[0] * u + nx * depth, y, wall.start[1] + wall.dir[1] * u + nz * depth];
  for (const r of rects) {
    positions.push(...at(r.u0, r.y0), ...at(r.u1, r.y0), ...at(r.u1, r.y1), ...at(r.u0, r.y1));
    for (let i = 0; i < 4; i++) normals.push(nx, 0, nz);
    uvs.push(r.u0, r.y0, r.u1, r.y0, r.u1, r.y1, r.u0, r.y1);
  }
  // Counter-clockwise seen from the room: start -> end along the wall is dir, up is +y, and the inward normal = up x dir for the engine's wall frame.
  return finishWinding(finish(positions, normals, uvs), wall);
}

/** The wall frame's handedness decides which winding faces the room: flip the index when the quad's geometric normal points away from `inwardNormal`. */
function finishWinding(g: BufferGeometry, wall: WallFrameLike): BufferGeometry {
  const pos = g.getAttribute('position');
  if (pos.count < 4) return g;
  const e1: [number, number, number] = [pos.getX(1) - pos.getX(0), pos.getY(1) - pos.getY(0), pos.getZ(1) - pos.getZ(0)];
  const e2: [number, number, number] = [pos.getX(2) - pos.getX(0), pos.getY(2) - pos.getY(0), pos.getZ(2) - pos.getZ(0)];
  const cross: [number, number, number] = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  if (cross[0] * wall.inwardNormal[0] + cross[2] * wall.inwardNormal[1] >= 0) return g;
  g.setIndex(Array.from({ length: (pos.count / 4) * 6 }, (_, i) => Math.floor(i / 6) * 4 + [0, 2, 1, 0, 3, 2][i % 6]!));
  return g;
}

/**
 * A prism over a convex footprint from `y0` to `y1`: the side faces (outward normals) and the top (and the bottom when `bottom`). The joinery
 * box and the returns of a partial lining. Pure; footprints are the engine's (counter-clockwise, room frame).
 */
export function prismGeometry(footprint: readonly Vec2[], y0: number, y1: number, bottom = false): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const cx = footprint.reduce((a, p) => a + p[0], 0) / footprint.length;
  const cz = footprint.reduce((a, p) => a + p[1], 0) / footprint.length;
  const quad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], n: [number, number, number], uv: number[]) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; i++) normals.push(...n);
    uvs.push(...uv);
    const cr: [number, number, number] = [
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    ];
    const forward = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] >= 0;
    indices.push(...(forward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((i) => base + i));
  };
  footprint.forEach((p, i) => {
    const q = footprint[(i + 1) % footprint.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-9) return;
    let nx = (q[1] - p[1]) / len;
    let nz = -(q[0] - p[0]) / len;
    const mx = (p[0] + q[0]) / 2 - cx;
    const mz = (p[1] + q[1]) / 2 - cz;
    if (nx * mx + nz * mz < 0) {
      nx = -nx;
      nz = -nz;
    }
    quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], [nx, 0, nz], [0, y0, len, y0, len, y1, 0, y1]);
  });
  const ring = (y: number, n: [number, number, number]) => {
    // Footprints are quadrilaterals (a lining or a box): one quad, wound by the same normal rule.
    if (footprint.length !== 4) return;
    const [a, b, c, d] = footprint as [Vec2, Vec2, Vec2, Vec2];
    quad([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [d[0], y, d[1]], n, [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]);
  };
  ring(y1, [0, 1, 0]);
  if (bottom) ring(y0, [0, -1, 0]);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}
