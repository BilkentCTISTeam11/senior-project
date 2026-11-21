import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildParametricBox, normalizeGlb, readGlb, writeGlb } from '../../glb.js';
import { sha256 } from '../contracts.js';
import { Document } from '@gltf-transform/core';
import { measure, repairV2, runCase, type EvalCase } from './harness.js';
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
          measure: { tolerance: 0.01, truthArea: 5, candidateArea: 3, coverage: { ...facing, all: 0.615 }, meanGap: { ...facing, back: 0.23, all: 0.1 }, truthAreaByFacing: area, excessArea: 0.125, excessShare: 0.04, sizeRatio: [1, 0.5, null] } },
        { name: 'v1', outcome: 'no-strategy', detail: 'MIRROR_UNCERTAIN', operations: [], topology: null, measure: null },
      ],
      seconds: { partial: 1, analyse: 1, repair: 0, measure: 1 },
    };
    const lines = evalTable([entry]).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('| Product | Arc | Candidate | All | Front | Back | Left | Right | Top | Bottom | Back gap cm | Excess m² | W × D × H | Open edges | Loops | Branched | Outcome |');
    expect(lines[2]).toBe('| abo-box | 180° (yaw 30°) | unrepaired | 62 | 100 | 0 | 98 | 97 | – | 0 | 23.0 | 0.13 | 1.00 × 0.50 × – | 40 | 1 | 0 | as-is |');
    expect(lines[3]).toBe('| abo-box | 180° (yaw 30°) | v1 | – | – | – | – | – | – | – | – | – | – | – | – | – | no-strategy: MIRROR_UNCERTAIN |');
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

  const DECLARED = { width: 1.0, depth: 0.5, height: 1.2 };
  /**
   * A box of the declared size as a grid mesh, front at +Z, without the named faces. `yaw` turns it about Y (degrees),
   * `ragged` pulls the points of its back edge forwards by up to that many metres, `deeper` and `wider` scale its depth
   * and width, `n` is the number of cells along each face, `bulge` bows its sides outwards by that many metres (so its
   * footprint has edges a few degrees off its sides), `divider` adds a free-standing sheet inside it that reaches 3 cm
   * behind the back plane, with cells of that size.
   */
  const gridBox = async (without: readonly string[], { yaw = 0, ragged = 0, deeper = 1, wider = 1, n = 8, bulge = 0, divider = 0 } = {}): Promise<Buffer> => {
    const w = DECLARED.width * wider;
    const h = DECLARED.height;
    const d = DECLARED.depth * deeper;
    const positions: number[] = [];
    const indices: number[] = [];
    // origin, the two edge vectors; the cross product of the edges points out of the box.
    const faces: Record<string, [number[], number[], number[]]> = {
      front: [[-w / 2, 0, d / 2], [w, 0, 0], [0, h, 0]],
      back: [[w / 2, 0, -d / 2], [-w, 0, 0], [0, h, 0]],
      right: [[w / 2, 0, d / 2], [0, 0, -d], [0, h, 0]],
      left: [[-w / 2, 0, -d / 2], [0, 0, d], [0, h, 0]],
      top: [[-w / 2, h, d / 2], [w, 0, 0], [0, 0, -d]],
      bottom: [[-w / 2, 0, -d / 2], [w, 0, 0], [0, 0, d]],
    };
    const turn = (yaw * Math.PI) / 180;
    for (const [name, [origin, u, v]] of Object.entries(faces)) {
      if (without.includes(name)) continue;
      const base = positions.length / 3;
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const p = [0, 1, 2].map((axis) => origin[axis]! + (u[axis]! * i) / n + (v[axis]! * j) / n);
        if (ragged && Math.abs(p[2]! + d / 2) < 1e-9) p[2] = p[2]! + ragged * (0.5 + 0.5 * Math.sin(37 * p[0]! + 91 * p[1]!));
        if (bulge && Math.abs(Math.abs(p[0]!) - w / 2) < 1e-9) p[0] = p[0]! + Math.sign(p[0]!) * bulge * (1 - (2 * p[2]! / d) ** 2);
        positions.push(p[0]! * Math.cos(turn) + p[2]! * Math.sin(turn), p[1]!, -p[0]! * Math.sin(turn) + p[2]! * Math.cos(turn));
      }
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const a = base + j * (n + 1) + i;
        indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
      }
    }
    if (divider) {
      const [z0, z1, y0, y1] = [-d / 2 - 0.03, 0, 0.2, h - 0.2];
      const columns = Math.round((z1 - z0) / divider);
      const rows = Math.round((y1 - y0) / divider);
      const base = positions.length / 3;
      for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
        const [x, y, z] = [0.1, y0 + ((y1 - y0) * j) / rows, z0 + ((z1 - z0) * i) / columns];
        positions.push(x * Math.cos(turn) + z * Math.sin(turn), y, -x * Math.sin(turn) + z * Math.cos(turn));
      }
      for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
        const a = base + j * (columns + 1) + i;
        indices.push(a, a + 1, a + columns + 2, a, a + columns + 2, a + columns + 1);
      }
    }
    const doc = new Document();
    const buffer = doc.createBuffer();
    const primitive = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))
      .setMaterial(doc.createMaterial('body').setBaseColorFactor([0.5, 0.4, 0.3, 1]));
    doc.getRoot().setDefaultScene(doc.createScene('scene').addChild(doc.createNode('box').setMesh(doc.createMesh('box').addPrimitive(primitive))));
    return writeGlb(doc);
  };
  const degrees = (radians: number) => (radians * 180) / Math.PI;

  it('turns a box without a back to the declared footprint and closes the back with a panel', async () => {
    const truth = await gridBox([]);
    for (const yaw of [0, 30, -70, 180]) {
      const scan = await gridBox(['back'], { yaw, ragged: 0.03 });
      const ran = await repairV2(scan, DECLARED, run);
      expect(ran.analysed.operations, `yaw ${yaw}: ${ran.analysed.skipReasons.map((r) => r.code).join(',')}`).toEqual(['cap_back']);
      expect(ran.rejection, `yaw ${yaw}`).toBeNull();
      // The repair undoes the turn: the scan and the repaired model differ by the scan's own yaw.
      const turned = yaw + degrees(ran.metrics!.yaw);
      expect(Math.abs(((turned + 540) % 360) - 180), `yaw ${yaw}`).toBeLessThan(1);
      expect(ran.after).toMatchObject({ boundaryEdgeCount: 0, nonManifoldEdgeCount: 0 });
      const before = await measure(truth, scan, yaw, run);
      const after = await measure(truth, ran.repaired!, 0, run);
      expect(before.coverage.back, `yaw ${yaw}`).toBeLessThan(0.2);
      expect(after.coverage.back, `yaw ${yaw}`).toBeGreaterThan(0.95);
      expect(after.coverage.all, `yaw ${yaw}`).toBeGreaterThan(0.95);
      // The panel is the back: at most the ragged strip lies away from the ground truth.
      expect(after.excessArea, `yaw ${yaw}`).toBeLessThan(0.05);
    }
  }, 900_000);

  it('takes the turn from the footprint, not from the declared width', async () => {
    // 3 % narrower and 10 % shallower than declared, sides bowed by 8 mm: a turn of two degrees more would make the
    // width match the declared one.
    const truth = await gridBox([], { wider: 0.97, deeper: 0.9, bulge: 0.008 });
    for (const yaw of [20, -35]) {
      const ran = await repairV2(await gridBox(['back'], { yaw, wider: 0.97, deeper: 0.9, bulge: 0.008 }), DECLARED, run);
      expect(ran.analysed.operations, `yaw ${yaw}`).toEqual(['cap_back']);
      expect(Math.abs(yaw + degrees(ran.analysed.alignment!.yaw)), `yaw ${yaw}`).toBeLessThan(0.2);
      expect(ran.rejection, `yaw ${yaw}`).toBeNull();
      // Measured where the model stands: a skewed model would lose its front.
      const after = await measure(truth, ran.repaired!, 0, run);
      for (const side of ['front', 'left', 'right', 'top'] as const) expect(after.coverage[side], `yaw ${yaw} ${side}`).toBeGreaterThan(0.95);
    }
  }, 900_000);

  it('closes the seam on a finely tessellated rim, also when the panel is on the scan\'s own back', async () => {
    // 64 cells a side: rim points are closer together than the outline's merge distance. 6 % deeper than declared:
    // the panel goes on the ring's own plane.
    for (const options of [{ n: 64 }, { n: 64, deeper: 1.06 }, { n: 64, deeper: 1.06, yaw: 25 }]) {
      const ran = await repairV2(await gridBox(['back'], options), DECLARED, run);
      expect(ran.rejection, JSON.stringify(options)).toBeNull();
      expect(ran.after, JSON.stringify(options)).toMatchObject({ boundaryEdgeCount: 0, branchedBoundaryCount: 0, nonManifoldEdgeCount: 0 });
    }
  }, 900_000);

  it('refuses a panel that passes through the product, however fine the scan', async () => {
    for (const cell of [0.07, 0.005]) {
      const ran = await repairV2(await gridBox(['back'], { divider: cell }), DECLARED, run);
      expect(ran.repaired, `cells of ${cell} m`).toBeNull();
      expect(ran.metrics!.warnings.map((warning) => warning.code), `cells of ${cell} m`).toContain('LOOP_SKIPPED_OVERLAP');
    }
  }, 900_000);

  it('does not guess between two openings, and says when the front is taken from one', async () => {
    const both = await repairV2(await gridBox(['back', 'front']), DECLARED, run);
    expect(both.analysed.alignment).toMatchObject({ uncertain: true, rivalOpening: true });
    expect(both.analysed.operations).toEqual([]);
    // A scan without its FRONT cannot be told from one without its back: the opening is taken for the back and the
    // model comes out back to front. The report says the front came from the opening; a hint (07b-2) must decide.
    const front = await repairV2(await gridBox(['front']), DECLARED, run);
    expect(front.analysed.alignment).toMatchObject({ uncertain: false, opening: true, rivalOpening: false });
    expect(Math.abs(Math.abs(degrees(front.analysed.alignment!.yaw)) - 180)).toBeLessThan(0.5);
  }, 900_000);

  it('never puts the panel in front of the ring, and leaves what it cannot close', async () => {
    // 6 % deeper than declared: the panel goes on the scan's own back, not 3 cm inside it.
    const deep = await repairV2(await gridBox(['back'], { deeper: 1.06 }), DECLARED, run);
    expect(deep.analysed.operations).toEqual(['cap_back']);
    expect(deep.rejection).toBeNull();
    expect(deep.after!.bounds.depth).toBeCloseTo(0.53, 2);
    // Far deeper than declared: no turn fits the footprint, nothing is done.
    const tooDeep = await repairV2(await gridBox(['back'], { deeper: 1.3 }), DECLARED, run);
    expect(tooDeep.analysed.alignment).toMatchObject({ uncertain: true });
    expect(tooDeep.analysed.operations).toEqual([]);
    // A complete box: nothing to do.
    const closed = await repairV2(await gridBox([]), DECLARED, run);
    expect(closed.analysed).toMatchObject({ openBack: null, operations: [] });
  }, 900_000);

  it('closes a missing back and bottom together: the sweep along the floor is the bottom', async () => {
    const truth = await gridBox([]);
    for (const [label, options] of [['straight', {}], ['ragged', { ragged: 0.03 }], ['turned', { yaw: 40, ragged: 0.03 }]] as const) {
      const scan = await gridBox(['back', 'bottom'], options);
      const ran = await repairV2(scan, DECLARED, run);
      expect(ran.analysed.operations, label).toEqual(['cap_back']);
      expect(ran.rejection, label).toBeNull();
      const after = await measure(truth, ran.repaired!, 0, run);
      for (const side of ['front', 'back', 'left', 'right', 'top', 'bottom'] as const) expect(after.coverage[side], `${label} ${side}`).toBeGreaterThan(0.95);
      expect(after.excessArea, label).toBeLessThan(0.05);
      expect(ran.after!.bounds.depth, label).toBeCloseTo(0.5, 2);
    }
    // Known limit: an edge that runs exactly front to back has a sweep of no area, so a seam of no width stays along
    // the sides' bottom edges of these exact boxes. The surface is complete (coverage above); a scan's edges wander.
    const straight = await repairV2(await gridBox(['back', 'bottom']), DECLARED, run);
    expect(straight.after!.boundaryEdgeCount).toBeLessThan(straight.analysed.boundaryEdgeCount / 2);
    expect(straight.after).toMatchObject({ branchedBoundaryCount: 0, nonManifoldEdgeCount: 0 });
    // A missing side is not a missing back: the footprint says the opening is at a side, front and back cannot be
    // told apart, and nothing is closed.
    const side = await repairV2(await gridBox(['left']), DECLARED, run);
    expect(side.analysed.operations).toEqual([]);
    expect(side.analysed.skipReasons.map((reason) => reason.code)).toContain('ALIGNMENT_UNCERTAIN');
  }, 900_000);

  it('measures a turned partial in the ground truth\'s frame', async () => {
    const straight = (await runCase('box', await box(), 180, 0, run)).result.candidates[0]!.measure!;
    const turned = (await runCase('box', await box(), 180, 30, run)).result.candidates[0]!.measure!;
    expect(turned.coverage.front).toBeGreaterThan(0.9);
    expect(turned.coverage.back).toBeLessThan(0.1);
    expect(Math.abs(turned.coverage.all! - straight.coverage.all!)).toBeLessThan(0.01);
  }, 600_000);
});
