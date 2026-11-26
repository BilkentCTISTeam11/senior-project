/**
 * OC-12 S5b: the fit on a RECORDED input (opt-in, nothing committed): a stored scan mesh sampled as a metric point cloud.
 *   FIT_RECORDED_GLB=/absolute/model.glb FIT_RECORDED_DECLARED='{"width":0.6,"depth":0.75,"height":0.87}' \
 *   FIT_RECORDED_TEMPLATE=cantilever_chair FIT_RECORDED_CUT=0.03 pnpm --filter @keyif/worker exec vitest run src/photo-model/fit-recorded.test.ts
 * The mesh stands in for the LiDAR cloud the S4 screen will record: its points are sampled from the surface (area
 * weighted). `FIT_RECORDED_CUT` (m) drops a fused floor slab under that height (the owner's 2026-11-16 chair: 23.4 mm,
 * OC-11-floor-removal.md). It reports the fit; it asserts only that it ran and stayed within the template's bounds.
 * It prints the §12.4 metrics: (a) RMS, median and `boundSaturated`; (b) the per-axis difference from the declared size.
 * FIT_RECORDED_TEMPLATE picks any registered template; FIT_RECORDED_MAX_EVALUATIONS overrides the evaluation cap.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { FIT_TEMPLATE_IDS, fit, toProductFrame, type FitSize, type FitTemplateId, type FitVec3 } from '@keyif/photo-model';
import { readGlb } from '../glb.js';

const path = process.env.FIT_RECORDED_GLB;

/** Area-weighted samples of every triangle of the scene, in world coordinates. */
async function sampleSurface(file: string, count: number): Promise<FitVec3[]> {
  const doc = await readGlb(await readFile(file));
  const tris: [FitVec3, FitVec3, FitVec3, number][] = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    const world = (p: ArrayLike<number>): FitVec3 => ({
      x: m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]!,
      y: m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]!,
      z: m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + m[14]!,
    });
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const idx = prim.getIndices();
      const n = idx ? idx.getCount() : pos.getCount();
      const at = (i: number) => world(pos.getElement(idx ? idx.getScalar(i) : i, [0, 0, 0]));
      for (let i = 0; i + 2 < n; i += 3) {
        const a = at(i), b = at(i + 1), c = at(i + 2);
        const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
        const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (area > 0) tris.push([a, b, c, area]);
      }
    }
  }
  const total = tris.reduce((s, t) => s + t[3], 0);
  let state = 12345;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
  const out: FitVec3[] = [];
  for (const [a, b, c, area] of tris) {
    const k = Math.floor((area / total) * count + rand());
    for (let j = 0; j < k; j++) {
      let r1 = rand(), r2 = rand();
      if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
      out.push({ x: a.x + r1 * (b.x - a.x) + r2 * (c.x - a.x), y: a.y + r1 * (b.y - a.y) + r2 * (c.y - a.y), z: a.z + r1 * (b.z - a.z) + r2 * (c.z - a.z) });
    }
  }
  return out;
}

describe.skipIf(!path)('OC-12 S5b: the fit on a recorded scan mesh', () => {
  it('samples, removes the floor, turns into the product frame and fits', async () => {
    const declared = JSON.parse(process.env.FIT_RECORDED_DECLARED ?? '{"width":0.6,"depth":0.75,"height":0.87}') as FitSize;
    const template = (process.env.FIT_RECORDED_TEMPLATE ?? 'cantilever_chair') as FitTemplateId;
    if (!(FIT_TEMPLATE_IDS as readonly string[]).includes(template)) throw new Error(`FIT_RECORDED_TEMPLATE must be one of ${FIT_TEMPLATE_IDS.join(', ')}`);
    const cut = Number(process.env.FIT_RECORDED_CUT ?? '0');
    const maxEvaluations = process.env.FIT_RECORDED_MAX_EVALUATIONS ? Number(process.env.FIT_RECORDED_MAX_EVALUATIONS) : undefined;
    const all = await sampleSurface(path!, 20_000);
    const lowest = Math.min(...all.map((p) => p.y));
    const kept = all.filter((p) => p.y - lowest > cut);
    // No cameras recorded with the mesh: the declared width alone sets the front's axis (its sign is arbitrary here).
    const cloud = toProductFrame(kept, lowest + cut, [], declared);
    // FIT_RECORDED_DUMP=/absolute/cloud.json writes the product-frame cloud as [[x, y, z], ...] for a look outside the test.
    if (process.env.FIT_RECORDED_DUMP) await writeFile(process.env.FIT_RECORDED_DUMP, JSON.stringify(cloud.points.map((p) => [p.x, p.y, p.z])));
    const materialHints = { runner: 'chrome', upright: 'chrome', bend: 'chrome', arm: 'chrome', seat: 'fabric', back: 'fabric' };
    const t0 = performance.now();
    const report = fit(template, { declared, points: cloud.points, opts: { materialHints, ...(maxEvaluations ? { maxEvaluations } : {}) } });
    const ms = Math.round(performance.now() - t0);
    const mm = (v: number) => (v * 1000).toFixed(1);
    const axes = ['width', 'depth', 'height'] as const;
    console.info(`[fit-recorded] ${template} points=${cloud.points.length} cut=${cut} declared=${JSON.stringify(declared)}`);
    console.info(`[fit-recorded] (a) rms=${mm(report.residualRms ?? 0)} mm; median=${mm(report.residualMedian ?? 0)} mm; mean=${mm(report.residualMean ?? 0)} mm; ` +
      `boundSaturated=[${report.boundSaturated.join(',')}]`);
    console.info(`[fit-recorded] (b) fitted − declared: ${axes.map((a) => `${a[0]}=${mm(report.size[a].difference)} mm (${(100 * report.size[a].relative).toFixed(1)} %)`).join(' ')}; ` +
      `fitted w=${mm(report.size.width.fitted)} d=${mm(report.size.depth.fitted)} h=${mm(report.size.height.fitted)} mm; ` +
      `sources=${axes.map((a) => report.size[a].source).join('/')}; points extent w=${mm(report.size.width.points ?? 0)} d=${mm(report.size.depth.points ?? 0)}`);
    console.info(`[fit-recorded] params=${JSON.stringify(Object.fromEntries(Object.entries(report.params).map(([k, v]) => [k, Number(v.toFixed(4))])))}; ` +
      `unseen=[${report.unseen.join(',')}]; disagrees=${report.declaredDisagrees}; evals=${report.evaluations}/${report.maxEvaluations}; ms=${ms}`);
    expect(report.pointCount).toBeGreaterThan(1000);
    expect(report.evaluations).toBeGreaterThan(0);
  }, 300_000);
});
