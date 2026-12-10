import { BufferAttribute, BufferGeometry } from 'three';
import type { StairLightGeometry } from '@keyif/scene-engine';
import { QuadBuilder } from './wallTreatmentMeshes';

/** CV3-11 §4.7: every step light of the room's stairs as two geometries (home frame): the lit strips and spots, and the wash. */
export function stairLightGeometry(lights: readonly StairLightGeometry[]): { lit: BufferGeometry | null; wash: BufferGeometry | null } {
  const lit: QuadBuilder[] = [];
  const wash: QuadBuilder[] = [];
  for (const light of lights) {
    for (const run of light.runs) {
      const q = new QuadBuilder({ start: run.frame.origin, dir: run.frame.dir, inwardNormal: run.frame.normal });
      q.box(run.box);
      lit.push(q);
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
  return { lit: merge(lit), wash: merge(wash) };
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
  g.setIndex(indices);
  return g;
}
