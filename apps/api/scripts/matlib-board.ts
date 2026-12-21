/**
 * OC-30 step 1 (spec S9): a QA board of library materials, through the same f4 path a product takes. Up to six materials in a
 * row, each on a sphere, a 0.24 m panel and a slab, every material at its row's default colour (`NO_REGION`). No database, no
 * bucket: the rows and maps come from a library export (`matlib-export.ts`). Render the GLB with the worker's own path:
 *   apps/worker/scripts/oc27-refinish-glb.ts <out>/build.glb <out>/render --size 1.8,0.3,0.45 --render
 *
 *   pnpm --filter @keyif/api exec tsx scripts/matlib-board.ts <library-export> <out-dir> <slug> [<slug> ...]   (at most 6)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { PHOTO_MODEL_GLB_MAX_BYTES } from '@keyif/jobs/photo-model';
import { finishAgentGlb } from '../src/photo-model/agent-finish';
import { fileLibraryResolver } from '../src/photo-model/library-store';

export const BOARD_SIZE = { width: 1.8, depth: 0.3, height: 0.45 } as const;

function sphere(r: number, c: [number, number, number]) {
  const P: number[] = [], N: number[] = [], I: number[] = []; const U = 48, V = 24;
  for (let v = 0; v <= V; v++) for (let u = 0; u <= U; u++) {
    const t = (v / V) * Math.PI, p = (u / U) * 2 * Math.PI; const n = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
    N.push(...n); P.push(c[0] + r * n[0]!, c[1] + r * n[1]!, c[2] + r * n[2]!);
  }
  for (let v = 0; v < V; v++) for (let u = 0; u < U; u++) { const a = v * (U + 1) + u, b = a + U + 1; I.push(a, b, a + 1, a + 1, b, b + 1); }
  return { P, N, I };
}
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const P: number[] = [], N: number[] = [], I: number[] = [];
  const f = (n: number[], c: number[][]) => { const o = P.length / 3; for (const p of c) { P.push(...p); N.push(...n); } I.push(o, o + 1, o + 2, o, o + 2, o + 3); };
  f([0, 0, 1], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]); f([0, 0, -1], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]);
  f([1, 0, 0], [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]); f([-1, 0, 0], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]);
  f([0, 1, 0], [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]]); f([0, -1, 0], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]);
  return { P, N, I };
}

async function main(): Promise<number> {
  const [exportDir, outDir, ...slugs] = process.argv.slice(2);
  if (!exportDir || !outDir || slugs.length === 0 || slugs.length > 6) { console.error('usage: matlib-board.ts <library-export> <out-dir> <slug> [... up to 6]'); return 2; }
  const resolver = fileLibraryResolver(resolve(exportDir));
  const doc = new Document(); const buffer = doc.createBuffer(); const scene = doc.createScene();
  slugs.forEach((slug, i) => {
    const cx = (i - 2.5) * 0.3;
    const material = doc.createMaterial(slug).setBaseColorFactor([0.5, 0.5, 0.5, 1]).setRoughnessFactor(0.6).setMetallicFactor(0);
    for (const [part, g] of [['ball', sphere(0.085, [cx, 0.03 + 0.085 + 0.25, -0.02])], ['slab', box(cx - 0.12, 0, -0.12, cx + 0.12, 0.03, 0.12)], ['panel', box(cx - 0.12, 0.03, -0.02, cx + 0.12, 0.25, -0.008)]] as const) {
      const prim = doc.createPrimitive()
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.P)).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.N)).setBuffer(buffer))
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(g.I)).setBuffer(buffer)).setMaterial(material);
      scene.addChild(doc.createNode(`${slug}-${part}`).setMesh(doc.createMesh(`${slug}-${part}`).addPrimitive(prim)));
    }
  });
  const glb = await new NodeIO().registerExtensions(ALL_EXTENSIONS).writeBinary(doc);
  const out = await finishAgentGlb({
    glb, swatches: [], maxBytes: PHOTO_MODEL_GLB_MAX_BYTES, finish: 'f4', libraryVersion: resolver.libraryVersion,
    library: resolver.resolve(slugs.map((slug) => ({ material: slug, slug }))),
  });
  mkdirSync(resolve(outDir), { recursive: true });
  writeFileSync(join(resolve(outDir), 'build.glb'), out.glb);
  writeFileSync(join(resolve(outDir), 'finish-report.json'), `${JSON.stringify({ slugs, size: BOARD_SIZE, report: out.report }, null, 1)}\n`);
  console.log(JSON.stringify({ out: outDir, bytes: out.glb.byteLength, error: out.report.error, rung: out.report.library?.rung }));
  return out.report.error ? 1 : 0;
}

main().then((code) => process.exit(code), (error: unknown) => { console.error((error as Error).message); process.exit(2); });
