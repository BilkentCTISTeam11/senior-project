/** OC-11 slice 2a: the refinement layer's T1 operations with real Blender. Opt-in, no DB/storage:
 *   RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker test src/repair/refine.integration.test.ts
 *
 * fixtures/generate_refine_fixtures.py builds a box with a hole in its front, an open tube end on its right and a loose
 * speck behind it; fixtures/generate_floor_fixtures.py's sled on a fused slab, turned so the slab is a wall on its left.
 * Each operation runs as the worker runs it (refine.py through the Blender workspace, then normalise, the step checks and
 * the 512 px views); the wall slab through `applyFloorLike` (slice 1's floor removal on the turned candidate).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ASSET_BUDGET } from '@keyif/jobs';
import { computeBounds, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb } from '../glb.js';
import { VIEWS, VIEW_DIRECTIONS, type View } from './contracts.js';
import { checksPassed, refineStepChecks } from './refine-checks.js';

const execFileAsync = promisify(execFile);
const enabled = process.env.RUN_BLENDER_REPAIR_INTEGRATION === '1';
const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const normalised = async (bytes: Buffer): Promise<Buffer> => writeGlb(await normalizeGlb(await readGlb(bytes)));
type Frame = { min: number[]; max: number[]; width: number; height: number; depth: number };
async function frameOf(bytes: Buffer): Promise<Frame> {
  const { min, max } = computeBounds(await readGlb(bytes));
  return { min, max, width: max[0]! - min[0]!, height: max[1]! - min[1]!, depth: max[2]! - min[2]! };
}
const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]!);
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const unit = (a: number[]) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
/** render.py's camera (as refine.py reads it): a glTF point to its place on a view, fractions from the left and the top. */
function project(frame: Frame, view: View, point: number[]): [number, number] {
  const centre = frame.min.map((v, i) => (v + frame.max[i]!) / 2);
  const scale = Math.max(frame.width, frame.height, frame.depth, 0.01) * 1.15;
  const backward = [...VIEW_DIRECTIONS[view]];
  const up = view === 'top' || view === 'bottom' ? [0, 0, -1] : [0, 1, 0];
  const right = unit(cross(up, backward));
  const imageUp = unit(cross(backward, right));
  const offset = sub(point, centre);
  return [0.5 + dot(offset, right) / scale, 0.5 - dot(offset, imageUp) / scale];
}
function boxAround(frame: Frame, view: View, point: number[], half = 0.04): [number, number, number, number] {
  const [x, y] = project(frame, view, point);
  return [Math.max(0, x - half), Math.max(0, y - half), Math.min(1, x + half), Math.min(1, y + half)];
}

describe.skipIf(!enabled)('OC-11 slice 2a refinement T1 operations (Blender)', () => {
  let body = Buffer.alloc(0);
  let cloud = Buffer.alloc(0);
  let plates = Buffer.alloc(0);
  let sledOnSlab = Buffer.alloc(0);
  beforeAll(async () => {
    expect(process.env.BLENDER_MODE, 'run with BLENDER_MODE=local').toBe('local');
    const dir = await mkdtemp(join(tmpdir(), 'keyif-refine-fixtures-'));
    await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', here('fixtures/generate_refine_fixtures.py'), '--', dir],
      { timeout: 240_000, maxBuffer: 32 * 1024 * 1024 });
    body = await normalised(await readFile(join(dir, 'body_with_faults.glb')));
    cloud = await normalised(await readFile(join(dir, 'debris_cloud.glb')));
    plates = await normalised(await readFile(join(dir, 'box_with_plates.glb')));
    await execFileAsync('blender', ['--background', '--python-exit-code', '1', '--python', here('fixtures/generate_floor_fixtures.py'), '--', dir],
      { timeout: 240_000, maxBuffer: 32 * 1024 * 1024 });
    sledOnSlab = await readFile(join(dir, 'sled_on_slab.glb'));
  }, 600_000);

  it('removes the inner speck without AI but keeps the one that sets a bound, closes the front hole, caps the tube end', async () => {
    const { applyRefineT1, renderCandidate } = await import('./refine.js');
    const frame = await frameOf(body);
    // About the product's own size (box and tube); the loose speck behind it makes the scan deeper.
    const declared = { width: 0.7, depth: 0.55, height: 0.5 };

    const debris = await applyRefineT1(body, [{ id: 'd1', op: 'remove_debris', regions: [] }], frame, null);
    expect(debris.metrics.operations[0]).toMatchObject({ op: 'remove_debris', status: 'APPLIED', targetCount: 1 });
    expect(debris.metrics.operations[0]!.targets).toHaveLength(1);
    expect(debris.metrics.operations[0]!.targets[0]!.centroid[2]).toBeCloseTo(frame.min[2]! + 0.25 + 0.30, 2);
    expect(debris.metrics.operations[0]!.removedFaces).toBeGreaterThan(0);
    const c0 = await normalised(debris.glb);
    const c0Frame = await frameOf(c0);
    // Rule 19: without a cited frame the speck that sets the back bound stays; the size is the input's.
    expect(c0Frame.depth).toBeCloseTo(frame.depth, 3);
    // PREPARE's checks: strict bounds (no removed piece explains a shrink).
    const debrisChecks = refineStepChecks({ declared, base: frame, candidate: c0Frame,
      issues: validateGlb(await inspectGlb(await readGlb(c0)), c0.length, DEFAULT_ASSET_BUDGET, declared), metrics: debris.metrics });
    expect(debrisChecks.filter((c) => !c.ok)).toEqual([]);
    expect(checksPassed(debrisChecks)).toBe(true);
    // With the closed side named at the back, even the inner speck (behind the box) stays.
    const suspect = await applyRefineT1(body, [{ id: 'd1', op: 'remove_debris', regions: [] }], frame, 'back');
    expect(suspect.metrics.operations[0]).toMatchObject({ status: 'REFUSED' });
    expect(['SETS_BOUND', 'ON_SUSPECT_SIDE']).toContain(suspect.metrics.operations[0]!.code);
    expect(suspect.metrics.sourceFaces.removed).toBe(0);

    // In c0 (normalised: centred on x and z, standing on y = 0) the box's left face is min x, its front face min z, and the
    // tube's open end max x, at the box's middle depth (the kept speck makes the frame deeper behind it).
    const hole = [c0Frame.min[0]! + 0.25, 0.25, c0Frame.min[2]!];
    const tubeEnd = [c0Frame.max[0]!, 0.25, c0Frame.min[2]! + 0.25];
    const result = await applyRefineT1(c0, [
      { id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: boxAround(c0Frame, 'front', hole, 0.08) }] },
      { id: 'o2', op: 'cap_tube_end', regions: [{ view: 'right', box: boxAround(c0Frame, 'right', tubeEnd) }] },
      { id: 'o3', op: 'close_hole', regions: [{ view: 'back', box: [0.4, 0.4, 0.6, 0.6] }] },
    ], c0Frame, null);
    const byId = Object.fromEntries(result.metrics.operations.map((o) => [o.id, o]));
    expect(byId.o1).toMatchObject({ status: 'APPLIED', code: null });
    expect(byId.o2).toMatchObject({ status: 'APPLIED', code: null });
    // Nothing is open on the back: the region names no loop there.
    expect(byId.o3).toMatchObject({ status: 'REFUSED', code: 'NO_TARGET' });
    expect(result.metrics.before.boundaryEdges).toBeGreaterThan(0);
    expect(result.metrics.after.boundaryEdges).toBe(0);
    expect(result.metrics.sourceFaces.after).toBe(result.metrics.sourceFaces.before);
    const c1 = await normalised(result.glb);
    const c1Frame = await frameOf(c1);
    const checks = refineStepChecks({ declared, base: c0Frame, candidate: c1Frame,
      issues: validateGlb(await inspectGlb(await readGlb(c1)), c1.length, DEFAULT_ASSET_BUDGET, declared), metrics: result.metrics });
    expect(checks.filter((c) => !c.ok)).toEqual([]);

    const views = await renderCandidate(c1, c1Frame);
    for (const view of VIEWS) {
      const meta = await sharp(views[view]).metadata();
      expect([meta.width, meta.height, meta.format], view).toEqual([512, 512, 'png']);
      expect(views[view].length).toBeLessThanOrEqual(480 * 1024);
    }

    // The bound-setting speck, located with a frame (remove_piece): a box that covers only part of it is refused; a box
    // around all of it removes it, and the step checks accept the shrink of the axis its extent reached.
    const speck = [(c1Frame.min[0]! + 0.25), 0.25, c1Frame.max[2]! - 0.01];
    const [cx, cy] = project(c1Frame, 'back', speck);
    const partly = await applyRefineT1(c1, [{ id: 'o1', op: 'remove_piece', regions: [{ view: 'back', box: [cx - 0.1, cy - 0.1, cx - 0.015, cy + 0.1] }] }], c1Frame, null);
    expect(partly.metrics.operations[0]).toMatchObject({ status: 'REFUSED', code: 'PARTLY_IN_REGION' });
    const whole = await applyRefineT1(c1, [{ id: 'o1', op: 'remove_piece', regions: [{ view: 'back', box: boxAround(c1Frame, 'back', speck, 0.05) }] }], c1Frame, null);
    expect(whole.metrics.operations[0]).toMatchObject({ status: 'APPLIED', targetCount: 1 });
    const c2 = await normalised(whole.glb);
    const c2Frame = await frameOf(c2);
    expect(c2Frame.depth).toBeCloseTo(0.5, 2);
    const extent = whole.metrics.operations[0]!.extent!;
    const pieceChecks = refineStepChecks({ declared, base: c1Frame, candidate: c2Frame,
      issues: validateGlb(await inspectGlb(await readGlb(c2)), c2.length, DEFAULT_ASSET_BUDGET, declared), metrics: whole.metrics,
      removed: [extent], baseExtent: c1Frame });
    expect(pieceChecks.filter((c) => !c.ok)).toEqual([]);
  }, 900_000);

  it('more than 64 loose specks: all removed, 64 listed with the count and their extent, and the metrics parse', async () => {
    const { applyRefineT1 } = await import('./refine.js');
    const frame = await frameOf(cloud);
    const result = await applyRefineT1(cloud, [{ id: 'd1', op: 'remove_debris', regions: [] }], frame, null);
    const op = result.metrics.operations[0]!;
    expect(op).toMatchObject({ status: 'APPLIED', targetCount: 70 });
    expect(op.targets).toHaveLength(64);
    expect(result.metrics.sourceFaces.removed).toBe(op.removedFaces);
    expect(op.extent!.min[0]).toBeGreaterThan(frame.min[0]!);
    expect(op.extent!.max[0]).toBeLessThan(frame.max[0]!);
    const out = await frameOf(await normalised(result.glb));
    expect(out.width).toBeCloseTo(frame.width, 3);
  }, 600_000);

  it('a step removes at most 5 % of the surface: the second plate of two is refused', async () => {
    const { applyRefineT1 } = await import('./refine.js');
    const frame = await frameOf(plates);
    const x = frame.max[0]!;
    const z = (frame.min[2]! + frame.max[2]!) / 2;
    const plateBox = (low: number): [number, number, number, number] => {
      const corners = [[x, low, z - 0.1], [x, low + 0.2, z + 0.1]].map((p) => project(frame, 'right', p));
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      return [Math.min(...xs) - 0.02, Math.min(...ys) - 0.02, Math.max(...xs) + 0.02, Math.max(...ys) + 0.02];
    };
    const result = await applyRefineT1(plates, [
      { id: 'o1', op: 'remove_piece', regions: [{ view: 'right', box: plateBox(0.02) }] },
      { id: 'o2', op: 'remove_piece', regions: [{ view: 'right', box: plateBox(0.28) }] },
    ], frame, null);
    const byId = Object.fromEntries(result.metrics.operations.map((o) => [o.id, o]));
    expect(byId.o1).toMatchObject({ status: 'APPLIED', targetCount: 1 });
    expect(byId.o2).toMatchObject({ status: 'REFUSED', code: 'REMOVAL_TOO_LARGE' });
    expect(result.metrics.sourceFaces.removed).toBe(byId.o1!.removedFaces);
    expect(byId.o2!.removedFaces).toBe(0);
  }, 600_000);

  it('never acts on the suspected closed side, and never on the largest component', async () => {
    const { applyRefineT1 } = await import('./refine.js');
    const frame = await frameOf(body);
    const centre = frame.min.map((v, i) => (v + frame.max[i]!) / 2);
    const front = [centre[0]! - 0.1, 0.25, frame.min[2]!];
    const result = await applyRefineT1(body, [
      { id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: boxAround(frame, 'front', front, 0.12) }] },
      { id: 'o2', op: 'remove_piece', regions: [{ view: 'front', box: [0.05, 0.05, 0.95, 0.95] }] },
    ], frame, 'front');
    const byId = Object.fromEntries(result.metrics.operations.map((o) => [o.id, o]));
    expect(byId.o1).toMatchObject({ status: 'REFUSED', code: 'ON_SUSPECT_SIDE' });
    expect(byId.o2!.status).toBe('REFUSED');
    expect(result.metrics.sourceFaces.removed).toBe(0);
  }, 600_000);

  it('a wall slab (the floor fixture turned so its slab is on the left) is removed through slice 1\'s floor removal', async () => {
    const { turnBack } = await import('./refine.js');
    const { applyFloorLike } = await import('../refine-jobs.js');
    // The sled stands on its slab; turned the other way round, the slab becomes a sheet on its left side.
    const wall = await normalised(await turnBack(await normalised(sledOnSlab), 'left'));
    const before = await frameOf(wall);
    const declared = { width: 0.85, depth: 0.55, height: 0.5 };
    const outcome = await applyFloorLike(wall, { id: 'o1', op: 'remove_wall_slab', findingId: 'f1', code: 'SURROUNDINGS_FUSED', part: 'WALL', action: 'REMOVE_SURROUNDINGS', frames: [2],
      regions: [{ view: 'left', box: [0.1, 0.1, 0.4, 0.9] }], side: 'left' }, declared, AbortSignal.timeout(600_000));
    expect(outcome.code).toBeNull();
    const after = await frameOf(outcome.glb!);
    // The slab is gone from the left (the width shrinks by about the slab's height above the runners' undersides) and nothing
    // else changes size.
    expect(before.width - after.width).toBeGreaterThan(0.005);
    expect(before.width - after.width).toBeLessThan(0.05);
    expect(after.height).toBeCloseTo(before.height, 2);
    expect(after.depth).toBeCloseTo(before.depth, 2);
  }, 900_000);
});
