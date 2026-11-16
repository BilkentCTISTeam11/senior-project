/** OC-11 slice 2a: the refinement layer's worker pieces without Blender (the Blender workspace is mocked). */
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const workspace = vi.hoisted(() => vi.fn());
vi.mock('../convert.js', () => ({
  blenderWorkspace: workspace,
  ConversionError: class extends Error { constructor(message: string, readonly code = 'CONVERSION_FAILED') { super(message); } },
}));
import { applyRefineT1, renderCandidate, REPAIR_MAIN_MARKER, repairDefinitions, sideDownRotation, turnSideDown, withGrid } from './refine.js';
import { checksPassed, refineStepChecks } from './refine-checks.js';
import { refinePlanSchema } from './refine-contracts.js';
import { VIEWS } from './contracts.js';

beforeEach(() => { workspace.mockReset(); });
const frame = { min: [-0.25, 0, -0.25], max: [0.25, 0.5, 0.25], width: 0.5, height: 0.5, depth: 0.5 };
const metrics = (change: Record<string, unknown> = {}) => ({
  schemaVersion: 1, kind: 'refine-t1', operations: [{ id: 'o1', op: 'close_hole', status: 'APPLIED', code: null, targets: [], addedFaces: 20, removedFaces: 0, addedArea: 0.01, removedArea: 0 }],
  before: { faces: 100, boundaryEdges: 8, nonManifoldEdges: 0, components: 1, surfaceArea: 1.5 },
  after: { faces: 120, boundaryEdges: 0, nonManifoldEdges: 0, components: 1, surfaceArea: 1.51 },
  sourceFaces: { before: 100, removed: 0, after: 100 }, ...change,
});

describe('refine.py through the workspace', () => {
  it('runs analyse.py, repair.py\'s definitions only, then refine.py, with one JSON argument of fixed keys', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify(metrics())) });
    const result = await applyRefineT1(Buffer.from('in'), [{ id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] }], frame, 'back');
    const [, from, python, outputs, args] = workspace.mock.calls[0]!;
    expect([from, outputs]).toEqual(['glb', ['model.glb', 'metrics.json']]);
    expect(JSON.parse(args[0])).toEqual({ operations: [], surfaceArea: 0, refine: { frame, closedSide: 'back', ops: [{ id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] }] } });
    expect(python).not.toContain(REPAIR_MAIN_MARKER);
    expect(python.indexOf('def neighbour_colour(')).toBeLessThan(python.indexOf("REFINE = report['refine']"));
    expect(python).not.toContain('def remove_floor(');
    expect(result.metrics.operations[0]!.status).toBe('APPLIED');
  });
  it('repair.py\'s main section starts at its marker, exactly once', async () => {
    const source = await readFile(new URL('./repair.py', import.meta.url), 'utf8');
    const definitions = repairDefinitions(source);
    expect(definitions).toContain('src, dst, encoded_report = sys.argv');
    expect(definitions).not.toContain('applied_yaw = 0.0');
    expect(() => repairDefinitions(source + REPAIR_MAIN_MARKER)).toThrow();
    expect(() => repairDefinitions('nothing')).toThrow();
  });
  it('refuses metrics of another shape', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify({ ...metrics(), kind: 'other' })) });
    await expect(applyRefineT1(Buffer.from('in'), [], frame, null)).rejects.toThrow();
  });
});

describe('the candidate\'s views', () => {
  it('renders at 768 px (a size the runner admits) and stores 512 px with a grid, under the API\'s 512 KiB', async () => {
    const png = await sharp({ create: { width: 768, height: 768, channels: 3, background: { r: 40, g: 40, b: 40 } } }).png().toBuffer();
    workspace.mockResolvedValue(Object.fromEntries(VIEWS.map((v) => [`${v}.png`, png])));
    const views = await renderCandidate(Buffer.from('glb'), frame);
    const [, , , outputs, args, , limits] = workspace.mock.calls[0]!;
    expect(outputs).toEqual(VIEWS.map((v) => `${v}.png`));
    expect([JSON.parse(args[0]), args[1]]).toEqual([frame, '768']);
    expect(limits).toEqual({ pngSize: 768 });
    for (const view of VIEWS) {
      const meta = await sharp(views[view]).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([512, 512, 'png']);
    }
  });
  it('a busy view falls back to a palette under the cap', async () => {
    const noise = Buffer.alloc(768 * 768 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const png = await sharp(noise, { raw: { width: 768, height: 768, channels: 3 } }).png().toBuffer();
    expect((await withGrid(png)).length).toBeLessThanOrEqual(480 * 1024);
  });
});

describe('the wall slab\'s turn', () => {
  const rotate = ([x, y, z, w]: number[], v: number[]) => {
    // q v q* for a unit quaternion.
    const [vx, vy, vz] = v as [number, number, number];
    const ix = w! * vx + y! * vz - z! * vy, iy = w! * vy + z! * vx - x! * vz, iz = w! * vz + x! * vy - y! * vx, iw = -x! * vx - y! * vy - z! * vz;
    return [ix * w! + iw * -x! + iy * -z! - iz * -y!, iy * w! + iw * -y! + iz * -x! - ix * -z!, iz * w! + iw * -z! + ix * -y! - iy * -x!].map((n) => Math.round(n * 1e9) / 1e9 + 0);
  };
  it.each([['back', [0, 0, 1]], ['front', [0, 0, -1]], ['left', [-1, 0, 0]], ['right', [1, 0, 0]]] as const)('%s faces down after the turn', (side, outward) => {
    expect(rotate(sideDownRotation(side), [...outward])).toEqual([0, -1, 0]);
  });
  it('the declared size turns with it', async () => {
    const { Document } = await import('@gltf-transform/core');
    const doc = new Document();
    doc.getRoot().setDefaultScene(doc.createScene('scene').addChild(doc.createNode('part')));
    doc.createBuffer();
    const glb = await (await import('../glb.js')).writeGlb(doc);
    const declared = { width: 0.5, depth: 0.55, height: 0.85 };
    expect((await turnSideDown(glb, 'left', declared)).declared).toEqual({ width: 0.85, depth: 0.55, height: 0.5 });
    expect((await turnSideDown(glb, 'back', declared)).declared).toEqual({ width: 0.5, depth: 0.85, height: 0.55 });
  });
});

describe('the step checks (R6.2)', () => {
  const declared = { width: 0.5, depth: 0.5, height: 0.5 };
  const size = { width: 0.5, depth: 0.5, height: 0.5 };
  it('a clean step passes', () => {
    expect(checksPassed(refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: metrics() as never }))).toBe(true);
  });
  it.each([
    ['validation issues', { issues: [{ code: 'SCALE_MISMATCH', message: '' }] }, 'SIZE_VALID'],
    ['further from the declared size', { candidate: { ...size, height: 0.49 } }, 'SIZE_NOT_FURTHER'],
    ['grown by more than 2 cm', { candidate: { ...size, width: 0.53 }, declared: { width: 0.6, depth: 0.5, height: 0.5 } }, 'BOUNDS_VS_INPUT'],
    ['more open edges', { metrics: metrics({ after: { faces: 120, boundaryEdges: 9, nonManifoldEdges: 0, components: 1, surfaceArea: 1.5 } }) }, 'WATERTIGHT_NOT_WORSE'],
    ['a source face removed that no removal names', { metrics: metrics({ sourceFaces: { before: 100, removed: 0, after: 99 } }) }, 'FACES_OUTSIDE_UNCHANGED'],
    ['nothing applied', { metrics: metrics({ operations: [] }) }, 'SOMETHING_APPLIED'],
  ])('fails on %s', (_name, change, code) => {
    const checks = refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: metrics() as never, ...change as never });
    expect(checks.filter((c) => !c.ok).map((c) => c.code)).toEqual([code]);
  });
  it('a removed piece that set a bound explains the shrink on that axis; one inside the bounds does not', () => {
    const base = { width: 0.5, depth: 0.66, height: 0.5 };
    const candidate = { width: 0.5, depth: 0.5, height: 0.5 };
    const extent = { min: [-0.25, 0, -0.25], max: [0.25, 0.5, 0.41] };
    const ok = refineStepChecks({ declared, base, candidate, issues: [], removed: [{ min: [-0.01, 0.24, 0.39], max: [0.01, 0.26, 0.41] }], baseExtent: extent });
    expect(ok.find((c) => c.code === 'BOUNDS_VS_INPUT')!.ok).toBe(true);
    const inside = refineStepChecks({ declared, base, candidate, issues: [], removed: [{ min: [-0.01, 0.24, 0.1], max: [0.01, 0.26, 0.12] }], baseExtent: extent });
    expect(inside.find((c) => c.code === 'BOUNDS_VS_INPUT')!.ok).toBe(false);
  });
});

describe('the plan the worker reads', () => {
  const op = { id: 'o1', op: 'close_hole', findingId: 'f1', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [2], regions: [{ view: 'front', box: [0.1, 0.1, 0.2, 0.2] }] };
  it('parses the API\'s plan-v1', () => {
    expect(refinePlanSchema.safeParse({ version: 'plan-v1', tier: 'T1', ops: [op] }).success).toBe(true);
  });
  it.each([
    ['an unknown op', { ops: [{ ...op, op: 'smooth_region' }] }],
    ['a floor beside another op', { ops: [{ ...op, op: 'remove_floor', regions: [] }, { ...op, id: 'o2' }] }],
    ['a wall slab without a vertical side', { ops: [{ ...op, op: 'remove_wall_slab', side: 'top' }] }],
    ['an unordered box', { ops: [{ ...op, regions: [{ view: 'front', box: [0.3, 0.1, 0.2, 0.2] }] }] }],
    ['an extra key', { ops: [{ ...op, note: 'x' }] }],
    ['five ops', { ops: [1, 2, 3, 4, 5].map((i) => ({ ...op, id: `o${i}` })) }],
  ])('refuses %s', (_name, change) => {
    expect(refinePlanSchema.safeParse({ version: 'plan-v1', tier: 'T1', ...change }).success).toBe(false);
  });
});
