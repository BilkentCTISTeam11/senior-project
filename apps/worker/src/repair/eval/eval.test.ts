import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildParametricBox, normalizeGlb, readGlb, writeGlb } from '../../glb.js';
import { sha256 } from '../contracts.js';
import { runCase, type EvalCase } from './harness.js';
import { evalTable, parseEvalArgs } from './table.js';

describe('OC-07 evaluation arguments and table', () => {
  it('reads directories, arcs, yaw, products and the sheet switch', () => {
    expect(parseEvalArgs(['data', 'out'])).toEqual({ dataDir: 'data', outDir: 'out', arcs: [180], yaw: 0, products: null, sheets: false });
    expect(parseEvalArgs(['data', '--arc', '180,245,270', 'out', '--yaw', '-30', '--products', 'abo-sofa, abo-bed', '--sheets'])).toEqual({
      dataDir: 'data', outDir: 'out', arcs: [180, 245, 270], yaw: -30, products: ['abo-sofa', 'abo-bed'], sheets: true,
    });
  });

  it('refuses what it cannot run', () => {
    for (const argv of [['data'], ['a', 'b', 'c'], ['a', 'b', '--arc', '0'], ['a', 'b', '--arc', '400'], ['a', 'b', '--arc', 'wide'], ['a', 'b', '--yaw', '720'], ['a', 'b', '--products', '../x'], ['a', 'b', '--fast']]) {
      expect(() => parseEvalArgs(argv), argv.join(' ')).toThrow();
    }
  });

  it('prints one row per candidate, with a dash where nothing was measured', () => {
    const facing = { front: 1, back: 0, left: 0.98, right: 0.97, top: null, bottom: 0.004 };
    const area = { front: 1, back: 1, left: 1, right: 1, top: 0, bottom: 1 };
    const entry: EvalCase = {
      product: 'abo-box', arc: 180, yaw: 30,
      partial: { arc: 180, yaw: 30, cameras: 39, voxel: 0.008, skinTriangles: 10, keptTriangles: 6, branchedBefore: 3, branchedAfter: 0, tidyPasses: 2, droppedComponents: 0, droppedArea: 0, skinArea: area, keptArea: area, skinSize: [1, 0.5, 1.2], partialSize: [1, 0.5, 1.2] },
      candidates: [
        { name: 'unrepaired', outcome: 'as-is', detail: '', operations: [], topology: { triangles: 6, boundaryEdges: 40, loops: 1, branched: 0, nonManifold: 0 },
          measure: { tolerance: 0.01, truthArea: 5, candidateArea: 3, coverage: { ...facing, all: 0.615 }, meanGap: { ...facing, all: 0.1 }, truthAreaByFacing: area, excessArea: 0.125, excessShare: 0.04, sizeRatio: [1, 0.5, null] } },
        { name: 'v1', outcome: 'no-strategy', detail: 'MIRROR_UNCERTAIN', operations: [], topology: null, measure: null },
      ],
      seconds: { partial: 1, analyse: 1, repair: 0, measure: 1 },
    };
    const lines = evalTable([entry]).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('| Product | Arc | Candidate | All | Front | Back | Left | Right | Top | Bottom | Excess m² | W × D × H | Open edges | Loops | Branched | Outcome |');
    expect(lines[2]).toBe('| abo-box | 180° (yaw 30°) | unrepaired | 62 | 100 | 0 | 98 | 97 | – | 0 | 0.13 | 1.00 × 0.50 × – | 40 | 1 | 0 | as-is |');
    expect(lines[3]).toBe('| abo-box | 180° (yaw 30°) | v1 | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |');
  });
});

/**
 * Needs a local Blender on PATH:
 *   KEYIF_BLENDER_IT=1 pnpm --filter @keyif/worker exec vitest run src/repair/eval/eval.test.ts
 */
describe.skipIf(process.env.KEYIF_BLENDER_IT !== '1')('OC-07 evaluation harness in Blender', () => {
  const run = { tmpRoot: join(tmpdir(), 'keyif-repair-eval-test') };
  const box = async () => writeGlb(await normalizeGlb(await readGlb(await buildParametricBox({ width: 1.0, depth: 0.5, height: 1.2 }))));

  it('cuts a box to what a half orbit sees: no back, no bottom, a clean boundary', async () => {
    const out = await runCase('box', await box(), 180, 0, run);
    const { partial, candidates } = out.result;
    expect(partial.cameras).toBe(39);
    expect(partial.branchedAfter).toBe(0);
    expect(partial.skinSize.map((value) => Math.round(value * 100) / 100)).toEqual([1, 0.5, 1.2]);
    const unrepaired = candidates[0]!;
    expect(unrepaired.topology).toMatchObject({ branched: 0, nonManifold: 0 });
    expect(unrepaired.topology!.boundaryEdges).toBeGreaterThan(0);
    const coverage = unrepaired.measure!.coverage;
    for (const side of ['front', 'left', 'right', 'top'] as const) expect(coverage[side], side).toBeGreaterThan(0.9);
    for (const side of ['back', 'bottom'] as const) expect(coverage[side], side).toBeLessThan(0.1);
    // What is left is all ground truth: nothing of the partial lies away from it.
    expect(unrepaired.measure!.excessArea).toBeLessThan(0.01);
    // The same input gives the same partial scan.
    const again = await runCase('box', await box(), 180, 0, run);
    expect(sha256(again.partial)).toBe(sha256(out.partial));
  }, 600_000);

  it('measures a turned partial in the ground truth\'s frame', async () => {
    const straight = (await runCase('box', await box(), 180, 0, run)).result.candidates[0]!.measure!;
    const turned = (await runCase('box', await box(), 180, 30, run)).result.candidates[0]!.measure!;
    expect(turned.coverage.front).toBeGreaterThan(0.9);
    expect(turned.coverage.back).toBeLessThan(0.1);
    expect(Math.abs(turned.coverage.all! - straight.coverage.all!)).toBeLessThan(0.01);
  }, 600_000);
});
