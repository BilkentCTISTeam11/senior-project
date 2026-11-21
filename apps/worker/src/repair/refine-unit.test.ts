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
import { MATERIAL_LOOKS } from '@keyif/scene-engine/blueprint';
import { checksPassed, extentInRegions, refineStepChecks, TUBE_LIMITS } from './refine-checks.js';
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
  it('runs analyse.py, floor.py, repair.py\'s definitions only, tube.py, then refine.py, with one JSON argument of fixed keys', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify(metrics())) });
    const result = await applyRefineT1(Buffer.from('in'), [{ id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] }], frame, 'back');
    const [, from, python, outputs, args] = workspace.mock.calls[0]!;
    expect([from, outputs]).toEqual(['glb', ['model.glb', 'metrics.json']]);
    // The chrome look is scene-engine's own `metal_chrome` (never a copy of its numbers).
    expect(JSON.parse(args[0])).toEqual({ operations: [], surfaceArea: 0, refine: { frame, closedSide: 'back', tubeLimits: { ...TUBE_LIMITS },
      chrome: { metallic: MATERIAL_LOOKS.metal_chrome.metallic, roughness: MATERIAL_LOOKS.metal_chrome.roughness },
      ops: [{ id: 'o1', op: 'close_hole', regions: [{ view: 'front', box: [0.4, 0.4, 0.6, 0.6] }] }] } });
    expect(python).not.toContain(REPAIR_MAIN_MARKER);
    expect(python.indexOf('def neighbour_colour(')).toBeLessThan(python.indexOf("REFINE = report['refine']"));
    // floor.py only defines its functions (tube.py reuses its circle fit); refine.py never calls `remove_floor`.
    expect(python.indexOf('def floor_fit_circle(')).toBeLessThan(python.indexOf('def tube_replace('));
    expect(python.indexOf('def tube_replace(')).toBeLessThan(python.indexOf("REFINE = report['refine']"));
    expect(python.slice(python.indexOf("REFINE = report['refine']"))).not.toContain('remove_floor(');
    expect(result.metrics.operations[0]!.status).toBe('APPLIED');
  });
  it('a replace_tube carries its part kind and material', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify(metrics({ kind: 'refine-t3', operations: [] }))) });
    const regions = [{ view: 'left' as const, box: [0.2, 0.8, 0.8, 0.95] as [number, number, number, number] }, { view: 'bottom' as const, box: [0.7, 0.2, 0.85, 0.8] as [number, number, number, number] }];
    await applyRefineT1(Buffer.from('in'), [{ id: 'o1', op: 'replace_tube', regions, part: 'SLED_RUNNER', material: 'metal_chrome' }], frame, null);
    expect(JSON.parse(workspace.mock.calls[0]![4][0]).refine.ops[0]).toEqual({ id: 'o1', op: 'replace_tube', regions, part: 'SLED_RUNNER', material: 'metal_chrome' });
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

describe('the step checks of a replaced tube (slice 3)', () => {
  const declared = { width: 0.5, depth: 0.5, height: 0.5 };
  const size = { width: 0.5, depth: 0.5, height: 0.5 };
  const fit = {
    slices: 50, kept: 45, coverage: 0.9, rmsKept: 0.0012, radius: 0.012, radiusSpread: 0.001, gap: 0, cutLoops: 2, mode: 'SOUND_ENDS', details: 0,
    joins: [{ step: 0.0005, max: 0.001, vertices: 24, penetration: 0.002, band: 0.012, radius: 0.012 }, { step: 0.0008, max: 0.002, vertices: 24, penetration: 0.002, band: 0.01, radius: 0.012 }],
    crossings: 0, insideFaces: 0, envelopeShare: 1, removedOutsideRegion: 0, removedExtent: { min: [0.2, 0, -0.2], max: [0.3, 0.03, 0.2] },
  };
  const tube = (change: Record<string, unknown> = {}) => metrics({ kind: 'refine-t3', operations: [{ id: 'o1', op: 'replace_tube', status: 'APPLIED', code: null, targets: [],
    addedFaces: 2000, removedFaces: 900, addedArea: 0.02, removedArea: 0.02, fit: { ...fit, ...change } }],
  before: { faces: 1000, boundaryEdges: 0, nonManifoldEdges: 0, components: 1, surfaceArea: 1.4 },
  after: { faces: 2100, boundaryEdges: 0, nonManifoldEdges: 0, components: 1, surfaceArea: 1.4 }, sourceFaces: { before: 1000, removed: 900, after: 100 } });
  const failed = (m: unknown) => refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: m as never }).filter((c) => !c.ok).map((c) => c.code);
  it('a good replacement passes every check, the tube checks included', () => {
    const checks = refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: tube() as never });
    expect(checks.map((c) => c.code)).toEqual(expect.arrayContaining(['TUBE_FIT', 'TUBE_ENVELOPE', 'TUBE_JOINS', 'TUBE_CLEAR', 'TUBE_IN_REGION', 'TUBE_REMOVAL_SHARE']));
    expect(checksPassed(checks)).toBe(true);
  });
  it.each([
    ['a fit residual over 3 mm', { rmsKept: 0.0031 }, 'TUBE_FIT'],
    ['radii that disagree', { radiusSpread: TUBE_LIMITS.radiusSpread + 0.001 }, 'TUBE_FIT'],
    ['too few kept sections', { coverage: 0.39 }, 'TUBE_FIT'],
    ['the new tube outside the old one', { envelopeShare: 0.9 }, 'TUBE_ENVELOPE'],
    ['a gap too long to bridge', { gap: 0.07 }, 'TUBE_ENVELOPE'],
    ['a join that does not meet the tube', { joins: [{ ...fit.joins[0], step: 0.004, max: 0.006 }, fit.joins[1]] }, 'TUBE_JOINS'],
    ['one join vertex far off the tube', { joins: [{ ...fit.joins[0], max: 0.009 }, fit.joins[1]] }, 'TUBE_JOINS'],
    ['a join that reaches more than one radius into the kept surface', { joins: [fit.joins[0], { ...fit.joins[1], penetration: 0.013 }] }, 'TUBE_JOINS'],
    ['a part passed through (body or zipper band)', { crossings: 3 }, 'TUBE_CLEAR'],
    ['kept faces left inside it', { insideFaces: 1 }, 'TUBE_CLEAR'],
    ['a detail (bracket, weld, glide) in the span', { details: 2 }, 'TUBE_CLEAR'],
    ['a face removed outside the region', { removedOutsideRegion: 1 }, 'TUBE_IN_REGION'],
    ['rule 38: a sound part too short', { mode: 'SOUND_PART', soundPart: { radius: 0.012, rms: 0.001, spread: 0.001, sections: 7, distance: 0.1, at: [0, 0, 0] }, endRatios: [1, 1] }, 'TUBE_FIT'],
    ['rule 38: an end swollen past 1.5 x', { mode: 'SOUND_PART', soundPart: { radius: 0.012, rms: 0.001, spread: 0.001, sections: 20, distance: 0.1, at: [0, 0, 0] }, endRatios: [1.6, 1] }, 'TUBE_FIT'],
    ['rule 38: a radius not the sound part\'s', { mode: 'SOUND_PART', radius: 0.013, soundPart: { radius: 0.012, rms: 0.001, spread: 0.001, sections: 20, distance: 0.1, at: [0, 0, 0] }, endRatios: [1, 1] }, 'TUBE_FIT'],
  ])('fails on %s', (_name, change, code) => {
    expect(failed(tube(change))).toEqual([code]);
  });
  it('rule 38: a sound-part fit with a long, tight sound part and ends within 1.5 x passes', () => {
    expect(failed(tube({ mode: 'SOUND_PART', kept: 2, coverage: 1, soundPart: { radius: 0.012, rms: 0.001, spread: 0.001, sections: 51, distance: 0.04, at: [0, 0, 0] }, endRatios: [1.32, 1.12] }))).toEqual([]);
  });
  it('the 25 % limit is per scan: the run\'s earlier replaced surface counts', () => {
    const checks = (prior: number) => refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: tube() as never, tube: { priorRemoved: prior, scanSurface: 1.4 } });
    expect(checks(0.3).find((c) => c.code === 'TUBE_REMOVAL_SHARE')!.ok).toBe(true);
    expect(checks(0.34).find((c) => c.code === 'TUBE_REMOVAL_SHARE')!.ok).toBe(false);
  });
  it('TUBE_IN_REGION projects the removal\'s extent into every cited region', () => {
    const frame = { min: [-0.3, 0, -0.3], max: [0.3, 0.6, 0.3], width: 0.6, height: 0.6, depth: 0.6 };
    // Scale 0.69: on the front view (mirrored) x = 0.2..0.3 is 0.21..0.07 and y = 0..0.03 is 0.93..0.89; on the top view
    // x is 0.79..0.93 and z = -0.2..0.2 is 0.21..0.79.
    const inside = { o1: [{ view: 'front', box: [0.05, 0.87, 0.23, 0.95] }, { view: 'top', box: [0.77, 0.19, 0.95, 0.81] }] };
    const run = (regions: Record<string, { view: string; box: number[] }[]>) =>
      refineStepChecks({ declared, base: size, candidate: size, issues: [], metrics: tube() as never, tube: { regions, frame } }).find((c) => c.code === 'TUBE_IN_REGION')!.ok;
    expect(run(inside)).toBe(true);
    expect(run({ o1: [inside.o1[0]!, { view: 'top', box: [0.77, 0.3, 0.95, 0.81] }] })).toBe(false);
    expect(extentInRegions({ min: [0.2, 0, -0.2], max: [0.3, 0.03, 0.2] }, [{ view: 'left', box: [0.2, 0.9, 0.8, 1] }], frame)).toBe(true);
  });
  it('more than a quarter of the surface replaced fails', () => {
    const m = tube();
    m.operations[0]!.removedArea = 0.4;
    expect(failed(m)).toEqual(['TUBE_REMOVAL_SHARE']);
  });
});

describe('the plan the worker reads', () => {
  const op = { id: 'o1', op: 'close_hole', findingId: 'f1', code: 'HOLE', part: 'BACK', action: 'CLOSE_OPENING', frames: [2], regions: [{ view: 'front', box: [0.1, 0.1, 0.2, 0.2] }] };
  it('parses the API\'s plan-v1', () => {
    expect(refinePlanSchema.safeParse({ version: 'plan-v1', tier: 'T1', ops: [op] }).success).toBe(true);
  });
  const tube = { ...op, op: 'replace_tube', code: 'MELTED_SURFACE', part: 'SLED_RUNNER', action: 'REPLACE_PART', material: 'metal_chrome',
    regions: [{ view: 'left', box: [0.2, 0.8, 0.8, 0.95] }, { view: 'bottom', box: [0.7, 0.2, 0.85, 0.8] }] };
  it('parses the API\'s plan-v2: a T1 step and a T3 step', () => {
    expect(refinePlanSchema.safeParse({ version: 'plan-v2', tier: 'T1', ops: [op] }).success).toBe(true);
    expect(refinePlanSchema.safeParse({ version: 'plan-v2', tier: 'T3', ops: [tube] }).success).toBe(true);
  });
  it.each([
    ['a T3 op in plan-v1', { version: 'plan-v1', tier: 'T3', ops: [tube] }],
    ['tiers mixed in one step', { version: 'plan-v2', tier: 'T3', ops: [tube, { ...op, id: 'o2' }] }],
    ['a T1 step with a T3 op', { version: 'plan-v2', tier: 'T1', ops: [tube] }],
    ['a tube without a material', { version: 'plan-v2', tier: 'T3', ops: [{ ...tube, material: undefined }] }],
    ['a tube located in one view', { version: 'plan-v2', tier: 'T3', ops: [{ ...tube, regions: [tube.regions[0]] }] }],
    ['a tube in two views along one axis', { version: 'plan-v2', tier: 'T3', ops: [{ ...tube, regions: [tube.regions[0], { view: 'right', box: [0.2, 0.8, 0.8, 0.95] }] }] }],
  ])('refuses %s', (_name, plan) => {
    expect(refinePlanSchema.safeParse(plan).success).toBe(false);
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
