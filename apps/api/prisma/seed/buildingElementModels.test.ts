import { NodeIO, type Document } from '@gltf-transform/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GLASS_OPACITY, buildingElementModels } from './buildingElementModels';

type Vec3 = [number, number, number];

interface Triangle {
  mesh: string;
  a: Vec3;
  b: Vec3;
  c: Vec3;
}

/** World-space triangles of every mesh in the default scene (nodes here are flat, no rotation). */
function triangles(doc: Document): Triangle[] {
  const out: Triangle[] = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION')!;
      const idx = prim.getIndices()!;
      const at = (i: number): Vec3 => {
        const [x, y, z] = pos.getElement(idx.getScalar(i), [0, 0, 0]) as Vec3;
        return [
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14],
        ];
      };
      for (let i = 0; i < idx.getCount(); i += 3) {
        out.push({ mesh: mesh.getName(), a: at(i), b: at(i + 1), c: at(i + 2) });
      }
    }
  }
  return out;
}

/** Meshes hit by a ray along Z through (x, y) — a 2D point-in-triangle test on the XY projection. */
function hitsAt(tris: Triangle[], x: number, y: number): Set<string> {
  const hit = new Set<string>();
  for (const { mesh, a, b, c } of tris) {
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < 1e-12) continue; // edge-on (side faces)
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    const e = 1e-9;
    if (u >= -e && v >= -e && u + v <= 1 + e) hit.add(mesh);
  }
  return hit;
}

function bounds(tris: Triangle[], filter: (mesh: string) => boolean = () => true) {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) {
    if (!filter(t.mesh)) continue;
    for (const p of [t.a, t.b, t.c]) {
      for (const k of [0, 1, 2] as const) {
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
  }
  return { min, max };
}

const isGlass = (name: string) => name.includes('Glass');
const io = new NodeIO();
const committed = (file: string) =>
  readFileSync(resolve(__dirname, '../../../../seed/assets/models', file));

describe('building element seed GLBs', () => {
  const glazed = buildingElementModels.filter((m) => m.glazed);

  it('covers every seeded window and glazed door', () => {
    expect(glazed.map((m) => m.file).sort()).toEqual([
      'door-glazed.glb',
      'window-double.glb',
      'window-grid.glb',
      'window-single.glb',
    ]);
  });

  it('keeps the committed GLBs in sync with the generator', async () => {
    for (const model of buildingElementModels) {
      const generated = await io.writeBinary(model.build());
      expect(
        Buffer.from(generated).equals(committed(model.file)),
        `${model.file} is stale: run \`pnpm --filter @keyif/api generate:building-elements\` and commit the GLBs`,
      ).toBe(true);
    }
  });

  it('matches each product size declared in seed/catalog.json', () => {
    const catalog = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    ) as {
      products: { asset?: { file: string }; width: number; height: number; depth: number }[];
    };
    for (const model of buildingElementModels) {
      const products = catalog.products.filter((p) => p.asset?.file === model.file);
      expect(products.length, model.file).toBeGreaterThan(0);
      for (const { width, height, depth } of products) {
        expect({ width, height, depth }, model.file).toEqual(model.size);
      }
    }
  });

  for (const model of glazed) {
    describe(model.file, () => {
      const load = () => io.readBinary(new Uint8Array(committed(model.file)));

      it('keeps the declared bottom-centred bounds', async () => {
        const { min, max } = bounds(triangles(await load()));
        const { width, height, depth } = model.size;
        const expected: { min: Vec3; max: Vec3 } = {
          min: [-width / 2, 0, -depth / 2],
          max: [width / 2, height, depth / 2],
        };
        for (const k of [0, 1, 2] as const) {
          expect(min[k]).toBeCloseTo(expected.min[k], 5);
          expect(max[k]).toBeCloseTo(expected.max[k], 5);
        }
      });

      it('names glass meshes/materials "Glass" with a transparent BLEND material', async () => {
        const doc = await load();
        const glassMeshes = doc
          .getRoot()
          .listMeshes()
          .filter((m) => isGlass(m.getName()));
        expect(glassMeshes.length).toBeGreaterThan(0);
        for (const mesh of glassMeshes) {
          for (const prim of mesh.listPrimitives()) {
            const material = prim.getMaterial()!;
            expect(material.getName()).toContain('Glass');
            expect(material.getAlphaMode()).toBe('BLEND');
            expect(material.getAlpha()).toBeCloseTo(GLASS_OPACITY, 5);
          }
        }
        // Nothing opaque is named or textured as glass.
        for (const mesh of doc.getRoot().listMeshes()) {
          if (isGlass(mesh.getName())) continue;
          for (const prim of mesh.listPrimitives()) {
            expect(prim.getMaterial()!.getAlphaMode()).toBe('OPAQUE');
          }
        }
      });

      it('leaves a real hole in the frame: the glass shows through', async () => {
        const doc = await load();
        const tris = triangles(doc);
        const glassNames = [...new Set(tris.map((t) => t.mesh).filter(isGlass))];
        for (const name of glassNames) {
          const { min, max } = bounds(tris, (m) => m === name);
          // Nothing but glass at the pane centre, except thin glazing bars on the grid window.
          const centre = hitsAt(tris, (min[0] + max[0]) / 2, (min[1] + max[1]) / 2);
          expect(centre.has(name), name).toBe(true);
          for (const mesh of centre)
            expect(mesh === name || mesh.startsWith('Grid'), mesh).toBe(true);
          // Over a 21 × 21 sample of the pane, at least 85 % of rays hit glass only.
          let clear = 0;
          const n = 21;
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              const x = min[0] + ((max[0] - min[0]) * (i + 0.5)) / n;
              const y = min[1] + ((max[1] - min[1]) * (j + 0.5)) / n;
              const hits = hitsAt(tris, x, y);
              if ([...hits].every(isGlass)) clear++;
            }
          }
          expect(clear / (n * n), name).toBeGreaterThan(0.85);
        }
      });
    });
  }
});
