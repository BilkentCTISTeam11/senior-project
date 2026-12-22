import { BufferAttribute, BufferGeometry } from 'three';
import { wallsOf, type LightRun, type RoomStairView, type StairLightGeometry } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { LineMesh, LinePart } from './lightLineMeshes';
import { QuadBuilder } from './wallTreatmentMeshes';

/** A wall spot this near a room wall's face, and looking out of it, is mounted on that wall. */
const ON_WALL = 0.15;

/** The room wall (index) a wall spot is mounted on, or null. The run is in the home frame; `view` maps it into the room's. */
export function spotWall(run: LightRun, view: RoomStairView['frame'], floorPolygon: readonly Vec2[]): number | null {
  const c = Math.cos(view.rotationY);
  const s = Math.sin(view.rotationY);
  // Three's turn about +Y, on plan (x, z).
  const turn = ([x, z]: Vec2): Vec2 => [x * c + z * s, -x * s + z * c];
  const [ox, oz] = turn(run.frame.origin);
  const at: Vec2 = [ox + view.position[0], oz + view.position[2]];
  const normal = turn(run.frame.normal);
  const wall = wallsOf(floorPolygon as Vec2[]).find((w) => {
    const rel: Vec2 = [at[0] - w.start[0], at[1] - w.start[1]];
    const along = rel[0] * w.dir[0] + rel[1] * w.dir[1];
    const off = rel[0] * w.inwardNormal[0] + rel[1] * w.inwardNormal[1];
    return normal[0] * w.inwardNormal[0] + normal[1] * w.inwardNormal[1] > 0.9 && Math.abs(off) <= ON_WALL && along >= -ON_WALL && along <= w.length + ON_WALL;
  });
  return wall?.index ?? null;
}

/**
 * CV3-11 §4.7: every step light of the room's stairs as two geometries (home frame): the lit strips and spots, and the wash. `spots` is `lit`
 * with the index ranges of the wall spots `wallOf` puts on a room wall, so `showShell` can hide them with it (null: none to hide).
 */
export function stairLightGeometry(
  lights: readonly StairLightGeometry[],
  wallOf?: (run: LightRun) => number | null,
): { lit: BufferGeometry | null; wash: BufferGeometry | null; spots: LineMesh | null } {
  const lit: QuadBuilder[] = [];
  const wash: QuadBuilder[] = [];
  const parts: LinePart[] = [];
  let count = 0;
  for (const light of lights) {
    for (const run of light.runs) {
      const q = new QuadBuilder({ start: run.frame.origin, dir: run.frame.dir, inwardNormal: run.frame.normal });
      q.box(run.box);
      lit.push(q);
      const on = light.mode === 'WALL_SPOT' ? (wallOf?.(run) ?? null) : null;
      if (on !== null) parts.push({ on, start: count, count: q.indices.length });
      count += q.indices.length;
    }
    for (const corners of light.washes) {
      const q = new QuadBuilder({ start: [0, 0], dir: [1, 0], inwardNormal: [0, 1] });
      // v 0 (bright) is the strip's edge.
      q.quad(corners, [0, 1, 0], [
        [0.5, 0],
        [0.5, 0],
        [0.5, 1],
        [0.5, 1],
      ]);
      wash.push(q);
    }
  }
  const geometry = merge(lit);
  const spots = geometry && parts.length ? { geometry, parts, index: new Uint32Array(geometry.index!.array) } : null;
  return { lit: geometry, wash: merge(wash), spots };
}

function merge(parts: readonly QuadBuilder[]): BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const q of parts) {
    const base = positions.length / 3;
    positions.push(...q.positions);
    normals.push(...q.normals);
    uvs.push(...q.uvs);
    indices.push(...q.indices.map((i) => base + i));
  }
  if (!indices.length) return null;
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
  return g;
}
