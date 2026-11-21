/** OC-11 slice 3: T3 part replacement (`replace_tube`, tube.py through refine.py) with real Blender. Opt-in, no DB/storage:
 *   RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker test src/repair/tube.integration.test.ts
 *
 * 1. Synthetic (always, when enabled): fixtures/generate_tube_fixtures.py builds a straight tube with a melted blob, the same
 *    tube broken with a gap, a pair of bent sled runners each with a blob on the runner, a tapered leg with a blob, a tube
 *    whose radius jumps at random (too noisy) and a tube whose blob runs to its free end (no kept end beyond it). Each runs as
 *    the worker runs it (refine.py through the Blender workspace, then normalise and the step checks); the fitted tube is
 *    compared with the true one (radius within 2 mm, centreline within 3 mm).
 * 2. A real scan (optional, never committed): PART_REPLACE_SCAN=/absolute/model.glb, PART_REPLACE_DECLARED (default the
 *    owner's chair of 2026-11-16, 0.60 x 0.75 x 0.87 m), PART_REPLACE_EVIDENCE_DIR (outputs: c0's six 512 px views to locate
 *    by hand, and with PART_REPLACE_LOCATE=/absolute/locate.json, a hand-written list of replace_tube operations
 *    `[{ id, part, material, regions: [{ view, box: [x0, y0, x1, y1] }] }]` on those views, the before/after views, the
 *    metrics and the step checks). c0 is made as PREPARE makes it: slice 1's floor removal when the scan has a fused floor.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { computeBounds, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { VIEWS, VIEW_DIRECTIONS, type DeclaredSize, type View } from './contracts.js';
import { refineStepChecks, TUBE_LIMITS } from './refine-checks.js';
import type { RefineMetrics, RefineRegion, RefineTubeMaterial } from './refine-contracts.js';

const execFileAsync = promisify(execFile);
const enabled = process.env.RUN_BLENDER_REPAIR_INTEGRATION === '1';
const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const normalised = async (bytes: Buffer): Promise<Buffer> => writeGlb(await normalizeGlb(await readGlb(bytes)));
type V3 = [number, number, number];
type Frame = { min: number[]; max: number[]; width: number; height: number; depth: number };
async function frameOf(bytes: Buffer): Promise<Frame> {
  const { min, max } = computeBounds(await readGlb(bytes));
  return { min, max, width: max[0]! - min[0]!, height: max[1]! - min[1]!, depth: max[2]! - min[2]! };
}
const sub = (a: readonly number[], b: readonly number[]) => a.map((v, i) => v - b[i]!);
const add = (a: readonly number[], b: readonly number[]) => a.map((v, i) => v + b[i]!) as V3;
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const unit = (a: number[]) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
/** render.py's camera (as refine.py reads it): a glTF point to its place on a view, fractions from the left and the top. */
function project(frame: Frame, view: View, point: readonly number[]): [number, number] {
  const centre = frame.min.map((v, i) => (v + frame.max[i]!) / 2);
  const scale = Math.max(frame.width, frame.height, frame.depth, 0.01) * 1.15;
  const backward = [...VIEW_DIRECTIONS[view]];
  const up = view === 'top' || view === 'bottom' ? [0, 0, -1] : [0, 1, 0];
  const right = unit(cross(up, backward));
  const imageUp = unit(cross(backward, right));
  const offset = sub(point, centre);
  return [0.5 + dot(offset, right) / scale, 0.5 - dot(offset, imageUp) / scale];
}
/** A region on `view` around the given points (each grown by `grow` m on every axis), clamped to the render. */
function regionAround(frame: Frame, view: View, points: readonly V3[], grow = 0.02): RefineRegion {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of points) {
    for (const d of [[grow, grow, grow], [-grow, -grow, -grow], [grow, -grow, grow], [-grow, grow, -grow]] as V3[]) {
      const [x, y] = project(frame, view, add(p, d));
      xs.push(x); ys.push(y);
    }
  }
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return { view, box: [clamp(Math.min(...xs)), clamp(Math.min(...ys)), clamp(Math.max(...xs)), clamp(Math.max(...ys))] };
}
/** Distance from a point to a polyline. */
function toPath(point: readonly number[], path: readonly V3[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!; const b = path[i + 1]!;
    const ab = sub(b, a); const len2 = dot(ab, ab);
    const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(point, a), ab) / len2)) : 0;
    best = Math.min(best, Math.hypot(...sub(point, a.map((v, k) => v + t * ab[k]!))));
  }
  return best;
}
const line = (a: V3, b: V3, n = 60): V3[] => Array.from({ length: n + 1 }, (_, i) => a.map((v, k) => v + ((b[k]! - v) * i) / n) as V3);
function sledPath(z: number): V3[] {
  const R = 0.012;
  const bend: V3[] = Array.from({ length: 31 }, (_, i) => {
    const angle = -Math.PI / 2 + (Math.PI / 2) * (i / 30);
    return [0.15 + 0.06 * Math.cos(angle), R + 0.06 + 0.06 * Math.sin(angle), z];
  });
  return [...line([-0.25, R, z], [0.15, R, z]), ...bend, ...line([0.21, R + 0.06, z], [0.21, 0.45, z])];
}

type Op = { id: string; part: string; material: RefineTubeMaterial; regions: RefineRegion[] };
async function replace(glb: Buffer, ops: readonly Op[]) {
  const { applyRefineT1 } = await import('./refine.js');
  const frame = await frameOf(glb);
  const result = await applyRefineT1(glb, ops.map((o) => ({ ...o, op: 'replace_tube' as const })), frame, null);
  return { frame, metrics: result.metrics, out: await normalised(result.glb) };
}
const byId = (metrics: RefineMetrics) => Object.fromEntries(metrics.operations.map((o) => [o.id, o]));
/** With PART_REPLACE_EVIDENCE_DIR, each synthetic outcome is written there as well (the console is quiet for passing tests). */
async function record(name: string, value: unknown): Promise<void> {
  console.info(name, JSON.stringify(value));
  const dir = process.env.PART_REPLACE_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `synthetic-${name}.json`), JSON.stringify(value, null, 1));
}
/** The step checks; `declared` defaults to the result's own size (a synthetic product's true size is the sound tube's). */
async function checksOf(base: Frame, out: Buffer, metrics: RefineMetrics, declared?: DeclaredSize) {
  const candidate = await frameOf(out);
  const size = declared ?? { width: candidate.width, depth: candidate.depth, height: candidate.height };
  return refineStepChecks({ declared: size, base, candidate, metrics, baseExtent: base,
    issues: validateGlb(await inspectGlb(await readGlb(out)), out.length, DEFAULT_ASSET_BUDGET, size),
    removed: metrics.operations.filter((o) => o.status === 'APPLIED' && o.extent).map((o) => o.extent!) });
}

describe.skipIf(!enabled)('OC-11 slice 3 part replacement on synthetic tubes (Blender)', () => {
  const files = new Map<string, Buffer>();
  /** Each fixture's translation by normalizeGlb (raw glTF -> normalised), to move the true paths along. */
  const shifts = new Map<string, V3>();
  beforeAll(async () => {
    expect(process.env.BLENDER_MODE, 'run with BLENDER_MODE=local').toBe('local');
    const dir = await mkdtemp(join(tmpdir(), 'keyif-tube-fixtures-'));
    const { stdout } = await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', here('fixtures/generate_tube_fixtures.py'), '--', dir],
      { timeout: 300_000, maxBuffer: 32 * 1024 * 1024 });
    for (const [, name] of stdout.matchAll(/KEYIF_TUBE_FIXTURE (\S+)/g)) {
      const raw = await readFile(join(dir, `${name}.glb`));
      const f = await frameOf(raw);
      shifts.set(name!, [-(f.min[0]! + f.max[0]!) / 2, -f.min[1]!, -(f.min[2]! + f.max[2]!) / 2]);
      files.set(name!, await normalised(raw));
    }
    expect([...files.keys()]).toEqual(['straight_blob', 'straight_gap', 'sled', 'tapered_leg', 'beaded', 'end_blob', 'noisy_chrome', 'noisy_rough', 'bracket',
      'sled_swollen', 'swollen_alone', 'crossing']);
  }, 400_000);
  const moved = (name: string, path: readonly V3[]) => path.map((p) => add(p, shifts.get(name)!));

  it('a straight tube with a melted blob: the blob is replaced by a tube fitted to the sound parts; the refusals', async () => {
    const glb = files.get('straight_blob')!;
    const frame = await frameOf(glb);
    const truth = moved('straight_blob', line([-0.3, 0.4, 0], [0.3, 0.4, 0]));
    const span = moved('straight_blob', line([-0.15, 0.4, 0], [0.15, 0.4, 0], 6));
    const corner = moved('straight_blob', [[0.2, 0.6, 0.15]]);
    const { metrics, out } = await replace(glb, [
      { id: 'o1', part: 'RAIL', material: 'metal_chrome', regions: [regionAround(frame, 'front', span), regionAround(frame, 'top', span)] },
      // front and back look along one axis: no 3D box.
      { id: 'o2', part: 'RAIL', material: 'scan', regions: [regionAround(frame, 'front', span), regionAround(frame, 'back', span)] },
      // A corner of the block: no cross-section there is a circle.
      { id: 'o3', part: 'LEG', material: 'scan', regions: [regionAround(frame, 'front', corner, 0.04), regionAround(frame, 'top', corner, 0.04)] },
    ]);
    const ops = byId(metrics);
    await record('straight_blob', ops);
    expect(ops.o1).toMatchObject({ status: 'APPLIED', code: null, colour: 'METAL_CHROME' });
    expect(ops.o2).toMatchObject({ status: 'REFUSED', code: 'REGION_NOT_3D' });
    expect(ops.o3).toMatchObject({ status: 'REFUSED', code: 'NOT_TUBULAR' });
    const fit = ops.o1!.fit!;
    expect(Math.abs(fit.radius! - 0.012)).toBeLessThan(0.002);
    expect(fit.bridges).toBeGreaterThanOrEqual(1);
    expect(fit.bridged!).toBeGreaterThan(0.04);
    for (const p of fit.centreline!) expect(toPath(p, truth)).toBeLessThan(0.003);
    expect(fit.envelopeShare!).toBeGreaterThanOrEqual(TUBE_LIMITS.minEnvelopeShare);
    expect(metrics.after.boundaryEdges).toBeLessThanOrEqual(metrics.before.boundaryEdges);
    expect(metrics.after.nonManifoldEdges).toBeLessThanOrEqual(metrics.before.nonManifoldEdges);
    const checks = await checksOf(frame, out, metrics);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    // Fitted again on the result, the tube is sound end to end: nothing left to bridge, the same radius.
    const again = await replace(out, [{ id: 'o1', part: 'RAIL', material: 'scan', regions: [regionAround(frame, 'front', span), regionAround(frame, 'top', span)] }]);
    const refit = byId(again.metrics).o1!.fit!;
    await record('straight_blob_refit', refit);
    expect(refit.bridges).toBe(0);
    expect(Math.abs(refit.radius! - 0.012)).toBeLessThan(0.002);
  }, 900_000);

  it('a broken tube: the gap is bridged between the kept ends, the two pieces become one', async () => {
    const glb = files.get('straight_gap')!;
    const frame = await frameOf(glb);
    const truth = moved('straight_gap', line([-0.3, 0.4, 0], [0.3, 0.4, 0]));
    const span = moved('straight_gap', line([-0.12, 0.4, 0], [0.12, 0.4, 0], 6));
    const { metrics, out } = await replace(glb, [
      { id: 'o1', part: 'RAIL', material: 'scan', regions: [regionAround(frame, 'front', span), regionAround(frame, 'top', span)] },
    ]);
    const op = byId(metrics).o1!;
    await record('straight_gap', op);
    expect(op).toMatchObject({ status: 'APPLIED', colour: 'COLOUR_OWN' });
    expect(op.fit!.gap!).toBeGreaterThan(0.025);
    expect(op.fit!.gap!).toBeLessThanOrEqual(TUBE_LIMITS.maxGap);
    expect(Math.abs(op.fit!.radius! - 0.012)).toBeLessThan(0.002);
    for (const p of op.fit!.centreline!) expect(toPath(p, truth)).toBeLessThan(0.003);
    expect(metrics.after.components).toBe(metrics.before.components - 1);
    expect(metrics.after.boundaryEdges).toBe(0);
    expect((await checksOf(frame, out, metrics)).filter((c) => !c.ok)).toEqual([]);
  }, 900_000);

  it('a pair of bent sled runners: each blob replaced through the bend, the twins agree', async () => {
    const glb = files.get('sled')!;
    const frame = await frameOf(glb);
    const ops: Op[] = [-0.2, 0.2].map((z, i) => {
      const span = moved('sled', sledPath(z).filter((p) => p[0] > -0.2 && p[1] < 0.15));
      return { id: `o${i + 1}`, part: 'SLED_RUNNER', material: 'metal_chrome' as const, regions: [regionAround(frame, 'front', span), regionAround(frame, 'top', span)] };
    });
    const { metrics, out } = await replace(glb, ops);
    const results = byId(metrics);
    for (const [i, z] of [-0.2, 0.2].entries()) {
      const op = results[`o${i + 1}`]!;
      await record(`sled_o${i + 1}`, op);
      expect(op).toMatchObject({ status: 'APPLIED', code: null });
      expect(Math.abs(op.fit!.radius! - 0.012)).toBeLessThan(0.002);
      expect(op.fit!.twinRadius).toBeDefined();
      const truth = moved('sled', sledPath(z));
      for (const p of op.fit!.centreline!) expect(toPath(p, truth)).toBeLessThan(0.003);
      // It followed the runner round the bend (the box reaches 15 cm up).
      expect(Math.max(...op.fit!.centreline!.map((p) => p[1]))).toBeGreaterThan(0.08 + shifts.get('sled')![1]);
    }
    expect((await checksOf(frame, out, metrics)).filter((c) => !c.ok)).toEqual([]);
  }, 900_000);

  it('a tapered leg with a blob: one taper fitted, centred on the leg', async () => {
    const glb = files.get('tapered_leg')!;
    const frame = await frameOf(glb);
    const span = moved('tapered_leg', line([0, 0.06, 0], [0, 0.4, 0], 8));
    const { metrics, out } = await replace(glb, [
      { id: 'o1', part: 'LEG', material: 'scan', regions: [regionAround(frame, 'front', span), regionAround(frame, 'left', span)] },
    ]);
    const op = byId(metrics).o1!;
    await record('tapered_leg', op);
    expect(op).toMatchObject({ status: 'APPLIED' });
    // 10 mm at y = 0.02 to 15 mm at y = 0.44: 11.9 mm per metre.
    expect(Math.abs(op.fit!.taper!)).toBeGreaterThan(0.008);
    expect(Math.abs(op.fit!.taper!)).toBeLessThan(0.016);
    const truth = moved('tapered_leg', line([0, 0.02, 0], [0, 0.44, 0]));
    for (const p of op.fit!.centreline!) expect(toPath(p, truth)).toBeLessThan(0.003);
    expect((await checksOf(frame, out, metrics)).filter((c) => !c.ok)).toEqual([]);
  }, 900_000);

  it('refuses a fit too noisy to trust and a blob with no kept tube beyond it', async () => {
    for (const [name, code] of [['beaded', 'FIT_TOO_NOISY'], ['end_blob', 'NO_GOOD_ENDS']] as const) {
      const glb = files.get(name)!;
      const frame = await frameOf(glb);
      const span = moved(name, name === 'beaded' ? line([-0.2, 0.4, 0], [0.2, 0.4, 0], 6) : line([0.15, 0.4, 0], [0.3, 0.4, 0], 6));
      const { metrics } = await replace(glb, [{ id: 'o1', part: 'RAIL', material: 'scan', regions: [regionAround(frame, 'front', span), regionAround(frame, 'top', span)] }]);
      const op = byId(metrics).o1!;
      await record(name, op);
      expect(op).toMatchObject({ status: 'REFUSED', code });
      expect(metrics.sourceFaces.removed).toBe(0);
    }
  }, 900_000);
});

describe.skipIf(!enabled)('OC-11 slice 3 review and rule 38 on synthetic tubes (Blender)', () => {
  const files = new Map<string, Buffer>();
  const shifts = new Map<string, V3>();
  beforeAll(async () => {
    expect(process.env.BLENDER_MODE, 'run with BLENDER_MODE=local').toBe('local');
    const dir = await mkdtemp(join(tmpdir(), 'keyif-tube-fixtures-'));
    const { stdout } = await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', here('fixtures/generate_tube_fixtures.py'), '--', dir],
      { timeout: 300_000, maxBuffer: 32 * 1024 * 1024 });
    for (const [, name] of stdout.matchAll(/KEYIF_TUBE_FIXTURE (\S+)/g)) {
      const raw = await readFile(join(dir, `${name}.glb`));
      const f = await frameOf(raw);
      shifts.set(name!, [-(f.min[0]! + f.max[0]!) / 2, -f.min[1]!, -(f.min[2]! + f.max[2]!) / 2]);
      files.set(name!, await normalised(raw));
    }
  }, 400_000);
  const moved = (name: string, path: readonly V3[]) => path.map((p) => add(p, shifts.get(name)!));
  const along = (name: string, from: V3, to: V3) => moved(name, line(from, to, 6));
  const ops = (frame: Frame, span: readonly V3[], part = 'RAIL', views: [View, View] = ['front', 'top']): Op[] =>
    [{ id: 'o1', part, material: 'scan', regions: [regionAround(frame, views[0], span), regionAround(frame, views[1], span)] }];

  it('noisy chrome (sections at about 1 mm rms) is replaced under the 2 mm slice limit; rough chrome (about 3 mm) is not', async () => {
    const glb = files.get('noisy_chrome')!;
    const frame = await frameOf(glb);
    const { metrics, out } = await replace(glb, ops(frame, along('noisy_chrome', [-0.15, 0.4, 0], [0.15, 0.4, 0])));
    const op = byId(metrics).o1!;
    await record('noisy_chrome', op);
    expect(op).toMatchObject({ status: 'APPLIED' });
    expect(Math.abs(op.fit!.radius! - 0.012)).toBeLessThan(0.0015);
    expect(op.fit!.rmsKept!).toBeLessThanOrEqual(TUBE_LIMITS.sliceRms);
    for (const p of op.fit!.centreline!) expect(toPath(p, moved('noisy_chrome', line([-0.3, 0.4, 0], [0.3, 0.4, 0])))).toBeLessThan(0.003);
    expect((await checksOf(frame, out, metrics)).filter((c) => !c.ok)).toEqual([]);
    const rough = files.get('noisy_rough')!;
    const roughFrame = await frameOf(rough);
    const refused = byId((await replace(rough, ops(roughFrame, along('noisy_rough', [-0.15, 0.4, 0], [0.15, 0.4, 0])))).metrics).o1!;
    await record('noisy_rough', refused);
    expect(refused.status).toBe('REFUSED');
    expect(['NOT_TUBULAR', 'FIT_TOO_NOISY', 'COVERAGE_TOO_LOW', 'NO_GOOD_ENDS']).toContain(refused.code);
  }, 900_000);

  it('a bridge over a bracket is refused (its detail would be deleted)', async () => {
    const glb = files.get('bracket')!;
    const frame = await frameOf(glb);
    const { metrics } = await replace(glb, ops(frame, along('bracket', [-0.12, 0.4, 0], [0.12, 0.4, 0])));
    const op = byId(metrics).o1!;
    await record('bracket', op);
    expect(op).toMatchObject({ status: 'REFUSED', code: 'DETAIL_IN_SPAN' });
    expect(op.fit!.details).toBeGreaterThan(0);
    expect(metrics.sourceFaces.removed).toBe(0);
  }, 900_000);

  it('rule 38: a runner swollen up to the bend takes the radius of the same tube\'s sound upright, through the bend', async () => {
    const glb = files.get('sled_swollen')!;
    const frame = await frameOf(glb);
    const span = moved('sled_swollen', sledPath(0).filter((p) => p[0] > -0.2 && p[0] < 0.12 && p[1] < 0.05));
    const { metrics, out } = await replace(glb, [{ id: 'o1', part: 'SLED_RUNNER', material: 'metal_chrome', regions: [regionAround(frame, 'front', span, 0.025), regionAround(frame, 'top', span, 0.025)] }]);
    const op = byId(metrics).o1!;
    await record('sled_swollen', op);
    expect(op).toMatchObject({ status: 'APPLIED', code: null });
    expect(op.fit).toMatchObject({ mode: 'SOUND_PART' });
    expect(Math.abs(op.fit!.radius! - 0.012)).toBeLessThan(0.0015);
    // The sound part is beyond the region: on the bend or the upright.
    const at = op.fit!.soundPart!.at;
    expect(at[0] > 0.13 + shifts.get('sled_swollen')![0] || at[1] > 0.03 + shifts.get('sled_swollen')![1]).toBe(true);
    for (const p of op.fit!.centreline!) expect(toPath(p, moved('sled_swollen', sledPath(0)))).toBeLessThan(0.003);
    expect(op.fit!.envelopeShare!).toBeGreaterThanOrEqual(TUBE_LIMITS.minEnvelopeShare);
    expect((await checksOf(frame, out, metrics)).filter((c) => !c.ok)).toEqual([]);
  }, 900_000);

  it('rule 38 refuses a swollen tube with no sound part anywhere; a crossing tube is never passed through', async () => {
    const alone = files.get('swollen_alone')!;
    const aloneFrame = await frameOf(alone);
    const refused = byId((await replace(alone, ops(aloneFrame, along('swollen_alone', [-0.15, 0.4, 0], [0.15, 0.4, 0])))).metrics).o1!;
    await record('swollen_alone', refused);
    expect(refused.status).toBe('REFUSED');
    expect(refused.fit!.soundPartRefusal ?? refused.code).toBe('NO_SOUND_PART');
    const crossing = files.get('crossing')!;
    const crossingFrame = await frameOf(crossing);
    const result = await replace(crossing, ops(crossingFrame, along('crossing', [-0.15, 0.4, 0], [0.15, 0.4, 0])));
    const op = byId(result.metrics).o1!;
    await record('crossing', op);
    if (op.status === 'APPLIED') {
      expect(op.fit!.crossings).toBe(0);
      const x0 = shifts.get('crossing')![0];
      for (const p of op.fit!.centreline!) expect(Math.abs(p[0] - x0)).toBeGreaterThan(0.012);
    } else expect(['PASSES_THROUGH', 'CUT_NOT_CLEAN', 'DETAIL_IN_SPAN']).toContain(op.code);
  }, 900_000);
});

const declaredScan = (): DeclaredSize => JSON.parse(process.env.PART_REPLACE_DECLARED ?? '{"width":0.6,"depth":0.75,"height":0.87}') as DeclaredSize;

describe.skipIf(!enabled || !process.env.PART_REPLACE_SCAN)('OC-11 slice 3 part replacement on a real scan', () => {
  it('c0 as PREPARE makes it, its views, and the hand-located tubes replaced', async () => {
    const [{ analyseScanV2 }, { repairScanV2 }, { renderCandidate }] = await Promise.all([import('./analyse.js'), import('./repair.js'), import('./refine.js')]);
    const evidence = process.env.PART_REPLACE_EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), 'keyif-part-replace-'));
    await mkdir(evidence, { recursive: true });
    const declared = declaredScan();
    const root = await normalised(await readFile(process.env.PART_REPLACE_SCAN!));
    const analysis = await analyseScanV2(root, declared, undefined, { floor: true });
    let c0 = root;
    if (analysis.operations.includes('remove_floor')) c0 = await normalised((await repairScanV2(root, analysis)).glb);
    const c0Frame = await frameOf(c0);
    const views = await renderCandidate(c0, c0Frame);
    for (const view of VIEWS) await writeFile(join(evidence, `c0-${view}.png`), views[view]);
    await writeFile(join(evidence, 'c0-frame.json'), JSON.stringify(c0Frame, null, 1));
    console.info('Part replacement evidence directory:', evidence, 'c0 operations:', analysis.operations);
    if (!process.env.PART_REPLACE_LOCATE) return;
    const located = JSON.parse(await readFile(process.env.PART_REPLACE_LOCATE, 'utf8')) as Op[];
    const started = Date.now();
    const { metrics, out } = await replace(c0, located);
    const seconds = (Date.now() - started) / 1000;
    const checks = await checksOf(c0Frame, out, metrics, declared);
    const outFrame = await frameOf(out);
    // Before and after in one frame, 512 px, six views.
    const min = c0Frame.min.map((v, i) => Math.min(v, outFrame.min[i]!));
    const max = c0Frame.max.map((v, i) => Math.max(v, outFrame.max[i]!));
    const frame = { min, max, width: max[0]! - min[0]!, height: max[1]! - min[1]!, depth: max[2]! - min[2]! };
    const before = await renderCandidate(c0, frame as never);
    const after = await renderCandidate(out, frame as never);
    for (const view of VIEWS) {
      await writeFile(join(evidence, `before-${view}.png`), before[view]);
      await writeFile(join(evidence, `after-${view}.png`), after[view]);
    }
    await writeFile(join(evidence, 'metrics.json'), JSON.stringify({ seconds, metrics, checks, c0Frame, outFrame }, null, 1));
    console.info('Part replacement on the scan:', JSON.stringify({ seconds, operations: metrics.operations.map((o) => ({ id: o.id, status: o.status, code: o.code, colour: o.colour, fit: o.fit && { ...o.fit, centreline: undefined } })),
      before: metrics.before, after: metrics.after, failed: checks.filter((c) => !c.ok) }));
  }, 1_800_000);
});
