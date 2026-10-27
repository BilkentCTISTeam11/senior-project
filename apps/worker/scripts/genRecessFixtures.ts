/** Offline owned meshes only (CV2-09a2). No environment, network, pipeline, asset download or storage. */
import { Document } from '@gltf-transform/core';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { computeHeightMap } from '../src/glb';

export const recessFixturePath = new URL(
  '../../../packages/scene-engine/src/fixtures/recess-support.json',
  import.meta.url,
);

/** A 2.0 x 0.6 m worktop about 0.9 m high: the shape recess roots really have. */
const WIDTH = 2;
const DEPTH = 0.6;

export function generateRecessFixtures() {
  const top = 0.9;
  // [x0, z0, x1, z1, y]: flat top patches in the model's normalised X/Z frame.
  const patches: Record<string, number[][]> = {
    counter: [[-1, -0.3, 1, 0.3, top]],
    // A back upstand lip 6 mm above the worktop (0.90625 is exact in float32): inside the 2 cm
    // flatness, so the supported top is the raster's 0.907.
    'counter-lipped': [
      [-1, -0.3, 1, 0.3, top],
      [-1, -0.3, 1, -0.27, 0.90625],
    ],
    // A worktop that already has a rectangular opening (a hob/sink cut) in the middle.
    'counter-precut': [
      [-1, -0.3, -0.3, 0.3, top],
      [0.3, -0.3, 1, 0.3, top],
      [-0.3, -0.3, 0.3, -0.12, top],
      [-0.3, 0.12, 0.3, 0.3, top],
    ],
    // A shorter left unit and a taller right unit side by side: two units, 6 cm apart in height.
    'counter-two-heights': [
      [-1, -0.3, 0, 0.3, 0.84],
      [0, -0.3, 1, 0.3, top],
    ],
  };
  const fixtures = Object.entries(patches).map(([name, rectangles]) => {
    const positions: number[] = [];
    for (const [x0, z0, x1, z1, y] of rectangles as [number, number, number, number, number][]) {
      positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1);
    }
    // An owned vertical side at the left edge establishes bottom zero without filling the top view;
    // it is as tall as the patch it carries, so it never raises a column above its own top.
    const wall = Math.min(...rectangles.filter((r) => r[0] === -1).map((r) => r[4]!));
    positions.push(-1, 0, -0.3, -1, wall, -0.3, -1, wall, 0.3, -1, 0, -0.3, -1, wall, 0.3, -1, 0, 0.3);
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
      // Measured bounds: the tallest patch, as the worker would record them.
      dimensions: { width: WIDTH, depth: DEPTH, height: Math.max(...rectangles.map((r) => r[4]!)) },
      meshSha256: createHash('sha256').update(new Uint8Array(array.buffer)).digest('hex'),
      heightMap: computeHeightMap(doc, 16),
    };
  });
  return {
    provenance: {
      generator: 'apps/worker/scripts/genRecessFixtures.ts',
      raster: 'apps/worker/src/glb.ts::computeHeightMap',
      ownership: 'Original Renoda test meshes, CC0',
      units: 'metres',
      n: 16,
      note: 'Worktop-shaped roots for the CV2-09a2 recess engine; cells and heights are the production worker raster.',
    },
    fixtures,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  writeFileSync(recessFixturePath, `${JSON.stringify(generateRecessFixtures(), null, 2)}\n`);
