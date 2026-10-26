/** Offline owned meshes only. No environment, network, pipeline, asset download or storage. */
import { Document } from '@gltf-transform/core';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { computeHeightMap } from '../src/glb';

export const surfaceFixturePath = new URL(
  '../../../packages/scene-engine/src/fixtures/surface-support.json',
  import.meta.url,
);

export function generateSurfaceFixtures() {
  const patches = {
    table: [[-1, -1, 1, 1, 1]],
    shelf: [
      [-1, -1, 1, 1, 0.5],
      [-1, -1, 1, -0.75, 1],
    ],
    uneven: [
      [-1, -1, 0, 1, 0.75],
      [0, -1, 1, 1, 1],
    ],
    holed: [
      [-1, -1, 1, -0.5, 1],
      [-1, 0.5, 1, 1, 1],
      [-1, -0.5, -0.5, 0.5, 1],
      [0.5, -0.5, 1, 0.5, 1],
    ],
  };
  const fixtures = Object.entries(patches).map(([name, rectangles]) => {
    const positions: number[] = [];
    for (const [x0, z0, x1, z1, y] of rectangles as [number, number, number, number, number][]) {
      positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1);
    }
    // An owned vertical side establishes bottom zero without filling a centre hole in top view.
    positions.push(-1, 0, -1, -1, 1, -1, -1, 1, 1, -1, 0, -1, -1, 1, 1, -1, 0, 1);
    const doc = new Document();
    const buffer = doc.createBuffer();
    const array = new Float32Array(positions);
    const accessor = doc.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer);
    const mesh = doc
      .createMesh(name)
      .addPrimitive(doc.createPrimitive().setAttribute('POSITION', accessor));
    doc.createScene().addChild(doc.createNode(name).setMesh(mesh));
    return {
      name,
      dimensions: { width: 2, depth: 2, height: 1 },
      meshSha256: createHash('sha256').update(new Uint8Array(array.buffer)).digest('hex'),
      heightMap: computeHeightMap(doc, 16),
    };
  });
  return {
    provenance: {
      generator: 'apps/worker/scripts/genSurfaceFixtures.ts',
      raster: 'apps/worker/src/glb.ts::computeHeightMap',
      ownership: 'Original Renoda test meshes, CC0',
      units: 'metres',
      n: 16,
      note: 'Conservative triangle-AABB raster; shelf centre differs from bounds, holed centre stays null.',
    },
    fixtures,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  writeFileSync(surfaceFixturePath, `${JSON.stringify(generateSurfaceFixtures(), null, 2)}\n`);
