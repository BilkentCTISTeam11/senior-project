/** OC-11 floor removal with real Blender (docs/tasks/capture/OC-11-floor-removal.md). Opt-in, no DB/storage:
 *   RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker test src/repair/floor.integration.test.ts
 *
 * 1. Synthetic (always, when enabled): fixtures/generate_floor_fixtures.py builds seven small GLBs; the production chain runs
 *    on each: normalise -> analyse v2 with the floor measured -> select -> repair -> normalise -> validate -> re-analyse ->
 *    gate -> the six review renders.
 * 2. A real scan (optional, never committed): FLOOR_REMOVAL_SCAN=/absolute/model.glb (a fused floor expected) and/or
 *    FLOOR_REMOVAL_SCAN_NEGATIVE=/absolute/model.glb (none expected); FLOOR_REMOVAL_SCAN_DECLARED='{"width":..,"depth":..,"height":..}'
 *    (default the owner's chair, 0.60 x 0.75 x 0.87 m). The six before/after review renders, the analyses and the metrics go to
 *    FLOOR_REMOVAL_EVIDENCE_DIR (default: a temp directory); no model file is written. Nothing is approved, stored or promoted.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { VIEWS, type AnalysisReportV2, type DeclaredSize } from './contracts.js';
import { assertRepairQualityV2, detectFusedFloor } from './heuristic.js';

const execFileAsync = promisify(execFile);
const enabled = process.env.RUN_BLENDER_REPAIR_INTEGRATION === '1';
const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const normalised = async (bytes: Buffer): Promise<Buffer> => writeGlb(await normalizeGlb(await readGlb(bytes)));

async function sixImages(images: Record<string, Buffer>): Promise<void> {
  expect(Object.keys(images)).toEqual([...VIEWS]);
  for (const view of VIEWS) {
    const { data, info } = await sharp(images[view]!).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height], view).toEqual([256, 256]);
    let min = 255; let max = 0;
    for (const v of data) { if (v < min) min = v; if (v > max) max = v; }
    expect(max - min, `${view} render is blank`).toBeGreaterThan(8);
  }
}

type Outcome = { before: AnalysisReportV2; after?: AnalysisReportV2; metrics?: unknown };
/** The production chain of a root and, when the floor is selected, of its child; renders and reports go to `evidence`. */
async function run(name: string, bytes: Buffer, declared: DeclaredSize, evidence: string): Promise<Outcome> {
  const [{ analyseScanV2 }, { repairScanV2 }, { renderScan }] = await Promise.all([import('./analyse.js'), import('./repair.js'), import('./render.js')]);
  const input = await normalised(bytes);
  const before = await analyseScanV2(input, declared, undefined, { floor: true });
  await writeFile(join(evidence, `${name}-before.json`), JSON.stringify(before, null, 1));
  if (!before.operations.includes('remove_floor')) return { before };
  const repaired = await repairScanV2(input, before);
  expect(repaired.metrics.operations).toEqual(['remove_floor']);
  const output = await normalised(repaired.glb);
  expect(validateGlb(await inspectGlb(await readGlb(output)), output.length, DEFAULT_ASSET_BUDGET, declared)).toEqual([]);
  const after = await analyseScanV2(output, declared, undefined, { floor: true });
  assertRepairQualityV2(before, after);
  // The review pair in one frame, as processRepair makes it.
  const min = before.bounds.min.map((v, i) => Math.min(v, after.bounds.min[i]!)) as [number, number, number];
  const max = before.bounds.max.map((v, i) => Math.max(v, after.bounds.max[i]!)) as [number, number, number];
  const frame = { min, max, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] };
  const pair = { before: await renderScan(input, frame), after: await renderScan(output, frame) };
  for (const [phase, images] of Object.entries(pair)) {
    await sixImages(images);
    for (const view of VIEWS) await writeFile(join(evidence, `${name}-${phase}-${view}.png`), images[view]);
  }
  await writeFile(join(evidence, `${name}-after.json`), JSON.stringify(after, null, 1));
  await writeFile(join(evidence, `${name}-metrics.json`), JSON.stringify(repaired.metrics, null, 1));
  return { before, after, metrics: repaired.metrics };
}

describe.skipIf(!enabled)('OC-11 floor removal on synthetic meshes (Blender)', () => {
  const files = new Map<string, Buffer>();
  let evidence = '';
  beforeAll(async () => {
    expect(process.env.BLENDER_MODE, 'run with BLENDER_MODE=local').toBe('local');
    const dir = await mkdtemp(join(tmpdir(), 'keyif-floor-fixtures-'));
    evidence = await mkdtemp(join(tmpdir(), 'keyif-floor-evidence-'));
    const { stdout } = await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', here('fixtures/generate_floor_fixtures.py'), '--', dir],
      { timeout: 240_000, maxBuffer: 32 * 1024 * 1024 });
    for (const [, name] of stdout.matchAll(/KEYIF_FLOOR_FIXTURE (\S+) \d+/g)) files.set(name!, await readFile(join(dir, `${name}.glb`)));
    expect([...files.keys()]).toEqual(['sled_on_slab', 'sled_on_open_slab', 'sled_on_open_slab_seat_hole', 'sled', 'plinth_cabinet', 'rug', 'base_plate_table']);
    console.info('Floor removal evidence directory:', evidence);
  }, 300_000);

  it('a slab fused under a sled is detected and removed; the child passes the gate', async () => {
    const declared = { width: 0.5, depth: 0.55, height: 0.85 };
    const { before, after, metrics } = await run('sled_on_slab', files.get('sled_on_slab')!, declared, evidence);
    expect(before.strategy.strategy).toBe('remove_floor');
    const layer = before.fusedFloor!.layer!;
    expect(layer.top).toBeGreaterThan(0.015); expect(layer.top).toBeLessThan(0.03);
    expect(layer.area).toBeGreaterThan(0.15);
    expect(after!.boundaryEdgeCount).toBe(0);
    // The runners and the crossbar (radius 15 mm, axis 25 mm up, so their undersides 10 mm up) are closed round again:
    // the model stands on their undersides, not on the cut at 26 mm, and no level strip is left.
    expect(metrics).toMatchObject({ floor: { capLoops: 3, roundLoops: 3, flatLoops: 0 } });
    expect((metrics as { floor: { medianRadius: number } }).floor.medianRadius).toBeCloseTo(0.015, 3);
    expect(before.bounds.height - after!.bounds.height).toBeCloseTo(0.010, 2);
    expect(after!.fusedFloor!.flatBottom!.width).toBeLessThan(0.006);
    expect(detectFusedFloor(after!).detected).toBe(false);
  }, 600_000);

  it('2026-11-26: a slab cut open at its front edge (all open edges below the cut) is measured, removed, and the child is closed', async () => {
    const declared = { width: 0.5, depth: 0.55, height: 0.85 };
    const { before, after, metrics } = await run('sled_on_open_slab', files.get('sled_on_open_slab')!, declared, evidence);
    expect(before.boundaryEdgeCount).toBeGreaterThan(0);
    expect(before.fusedFloor!.openTop!).toBeLessThan(before.fusedFloor!.layer!.cut);
    expect(before.strategy.strategy).toBe('remove_floor');
    expect(after!.boundaryEdgeCount).toBe(0);
    expect(metrics).toMatchObject({ floor: { roundLoops: 3 } });
    expect(detectFusedFloor(after!).detected).toBe(false);
  }, 600_000);

  it('an open edge far above the floor band (a hole in the seat): the floor is not measured, nothing changes', async () => {
    const declared = { width: 0.5, depth: 0.55, height: 0.85 };
    const { before } = await run('sled_on_open_slab_seat_hole', files.get('sled_on_open_slab_seat_hole')!, declared, evidence);
    expect(before.fusedFloor).toMatchObject({ measured: false, reason: 'FLOOR_OPEN_MESH' });
    expect(before.fusedFloor!.openTop!).toBeGreaterThan(0.4);
    expect(before.operations).not.toContain('remove_floor');
  }, 600_000);

  it.each([
    ['sled', { width: 0.5, depth: 0.55, height: 0.85 }, ['FLOOR_SMALL']],
    ['plinth_cabinet', { width: 0.6, depth: 0.4, height: 0.9 }, ['FLOOR_NO_LAYER']],
    ['rug', { width: 1.6, depth: 1.0, height: 0.012 }, ['FLOOR_NOTHING_ABOVE']],
    ['base_plate_table', { width: 0.7, depth: 0.7, height: 0.73 }, ['FLOOR_FLAT_UNDERSIDE']],
  ])('%s: no fused floor, nothing changes', async (name, declared, reasons) => {
    const { before } = await run(name, files.get(name)!, declared, evidence);
    expect(before.operations).not.toContain('remove_floor');
    expect(detectFusedFloor(before).reasons).toEqual(expect.arrayContaining(reasons));
  }, 600_000);
});

const declaredScan = (): DeclaredSize => JSON.parse(process.env.FLOOR_REMOVAL_SCAN_DECLARED ?? '{"width":0.6,"depth":0.75,"height":0.87}') as DeclaredSize;
const scanEvidence = async (): Promise<string> => {
  const dir = process.env.FLOOR_REMOVAL_EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), 'keyif-floor-scan-'));
  await mkdir(dir, { recursive: true });
  return dir;
};

describe.skipIf(!enabled || !process.env.FLOOR_REMOVAL_SCAN)('OC-11 floor removal on a real scan with a fused floor', () => {
  it('detects and removes it; the child passes the gate', async () => {
    const evidence = await scanEvidence();
    const { before, after, metrics } = await run('scan', await readFile(process.env.FLOOR_REMOVAL_SCAN!), declaredScan(), evidence);
    console.info('Floor removal on the scan:', JSON.stringify({ evidence, floor: before.fusedFloor, metrics,
      triangles: [before.triangleCount, after?.triangleCount], bounds: [before.bounds, after?.bounds] }));
    expect(before.strategy.strategy).toBe('remove_floor');
    expect(after!.boundaryEdgeCount).toBe(before.boundaryEdgeCount);
    expect((metrics as { floor: { roundLoops: number } }).floor.roundLoops).toBeGreaterThan(0);
  }, 900_000);
});

describe.skipIf(!enabled || !process.env.FLOOR_REMOVAL_SCAN_NEGATIVE)('OC-11 floor removal on a real scan without one', () => {
  it('finds no fused floor and changes nothing', async () => {
    const evidence = await scanEvidence();
    const { before } = await run('negative', await readFile(process.env.FLOOR_REMOVAL_SCAN_NEGATIVE!), declaredScan(), evidence);
    console.info('Floor check on the negative scan:', JSON.stringify({ floor: before.fusedFloor, decision: detectFusedFloor(before) }));
    expect(before.operations).not.toContain('remove_floor');
  }, 900_000);
});
