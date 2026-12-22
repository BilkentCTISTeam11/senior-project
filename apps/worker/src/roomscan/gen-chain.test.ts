import { describe, expect, it } from 'vitest';
import { pointMetrics } from './geometry-metrics';
import { genChainConfig, LEGACY_CHAIN, matchPolicy } from './gen-config';
import { type GenView, rankGenViews, runGenChain, viewValue } from './gen-chain';
import { type BenchObject, loadBench } from './__fixtures__/bench-fixture';

/** The recorded fal outputs stand in for the generator: no network, no FAL_KEY, no cost. `today-*` is today's call (cut crop, no pointmap). */
function recorded(o: BenchObject, variant: 'today' | 'correct', log: GenView[] = []) {
  return async (view: GenView) => {
    log.push(view);
    if (view.kind !== 'GEN') throw new Error('a MATCH crop reached the generator');
    const tags = Object.keys(o.raw).filter((t) => t.endsWith(`-gen${view.index}`));
    const tag = tags.find((t) => t.startsWith(variant)) ?? tags.find((t) => !t.startsWith('today'));
    return tag ? o.raw[tag]! : null;
  };
}
const byCls = (objs: BenchObject[], cls: string) => objs.find((o) => o.cls === cls)!;
const chamfer = (p: Float64Array, o: BenchObject) => pointMetrics(p, o.gt).chamfer;
const DEFAULTS = genChainConfig({});
const CELLS = { hullCells: 64 };

describe('RS-03 generation chain (recorded SAM 3D outputs)', () => {
  it('config: new defaults, legacy rollback restores today exactly, bad values refuse', () => {
    expect(DEFAULTS).toEqual({ align: 'measured', views: 'auto', qaMaxResidual: 0.1, hullFallback: 'depth' });
    expect(genChainConfig({ ROOMSCAN_GEN_ALIGN: 'legacy', ROOMSCAN_GEN_VIEWS: '4' })).toEqual(LEGACY_CHAIN);
    expect(genChainConfig({ ROOMSCAN_GEN_VIEWS: '2', ROOMSCAN_HULL_FALLBACK: 'always' })).toMatchObject({ views: 2, hullFallback: 'always' });
    expect(() => genChainConfig({ ROOMSCAN_GEN_VIEWS: '9' })).toThrow();
    expect(() => genChainConfig({ ROOMSCAN_GEN_ALIGN: 'new' })).toThrow();
    // The rollback still works when another switch carries a bad value.
    expect(genChainConfig({ ROOMSCAN_GEN_ALIGN: 'legacy', ROOMSCAN_GEN_VIEWS: '9' })).toEqual(LEGACY_CHAIN);
    expect(matchPolicy({})).toBe('ask');
    expect(matchPolicy({ ROOMSCAN_MATCH_POLICY: 'threshold' })).toBe('threshold');
  });

  it('views: GEN only (M9 bug 4), best value first, zero-value views dropped', () => {
    const meta = { cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], intrinsics: { fx: 1, fy: 1, cx: 0, cy: 0, width: 1, height: 1 } };
    const views: GenView[] = [
      { index: 0, kind: 'GEN', meta: { ...meta, sharpness: 0.5, visibility: 0.5 } },
      { index: 1, kind: 'MATCH', meta: { ...meta, sharpness: 1, visibility: 1 } },
      { index: 2, kind: 'GEN', meta: { ...meta, score: 0.9, sharpness: 1, visibility: 0.5 } },
      { index: 3, kind: 'GEN', meta: { ...meta, sharpness: 1, visibility: 0 } },
      { index: 4, kind: 'GEN', meta: { ...meta, sharpness: 0.5, visibility: 0.5 } },
    ];
    expect(viewValue(views[0]!.meta)).toBe(0.25);
    expect(rankGenViews(views).map((v) => v.index)).toEqual([2, 0, 4]);
    // As fullplan.py: a missing score counts as 1, missing sharpness/visibility as 0 (the M9 tool skips such an object too).
    expect(viewValue({ ...meta, sharpness: 0.5, visibility: 0.5 })).toBe(0.25);
    expect(rankGenViews([{ index: 7, kind: 'GEN', meta }])).toEqual([]);
  });

  it('with depth (auto = best of 4): four calls, the lowest residual wins and is never worse than the single best view', async () => {
    for (const o of loadBench({ depth: true })) {
      const log: GenView[] = [];
      const four = await runGenChain({ category: o.cls, box: o.box, views: o.views }, recorded(o, 'correct', log), DEFAULTS, CELLS);
      const one = await runGenChain({ category: o.cls, box: o.box, views: o.views }, recorded(o, 'correct'), { ...DEFAULTS, views: 1 }, CELLS);
      expect(four.kind).toBe('generated');
      expect(four.calls).toBe(4);
      expect(log.map((v) => v.index).sort()).toEqual([0, 1, 2, 3]);
      if (four.kind !== 'generated' || one.kind !== 'generated') throw new Error('expected generated');
      expect(four.measuredSource).toBe('hull+depth');
      expect(four.align.residual!).toBeLessThanOrEqual(one.align.residual! + 1e-12);
      expect(one.calls).toBe(1);
    }
    // The bed is where best-of-4 pays in the bench (one view's call misses the far side).
    const bed = byCls(loadBench({ depth: true }), 'bed');
    const four = await runGenChain({ category: 'bed', box: bed.box, views: bed.views }, recorded(bed, 'correct'), DEFAULTS, CELLS);
    const one = await runGenChain({ category: 'bed', box: bed.box, views: bed.views }, recorded(bed, 'correct'), { ...DEFAULTS, views: 1 }, CELLS);
    if (four.kind !== 'generated' || one.kind !== 'generated') throw new Error('expected generated');
    expect(chamfer(four.align.world, bed)).toBeLessThan(chamfer(one.align.world, bed));
  });

  it('without depth (production today): auto sends one view; the measured yaw still beats legacy (the table: bin-centre yaw puts it a quarter turn off)', async () => {
    let measured = 0, legacy = 0;
    for (const o of loadBench()) {
      const r = await runGenChain({ category: o.cls, box: o.box, views: o.views }, recorded(o, 'today'), DEFAULTS, CELLS);
      const l = await runGenChain({ category: o.cls, box: o.box, views: o.views }, recorded(o, 'today'), LEGACY_CHAIN, CELLS);
      if (r.kind !== 'generated' || l.kind !== 'generated') throw new Error('expected generated');
      expect(r.calls).toBe(1);
      expect(r.measuredSource).toBe('hull');
      expect(l.calls).toBe(1);
      expect(l.align.mode).toBe('legacy');
      expect(l.viewIndex).toBe(r.viewIndex);
      measured += chamfer(r.align.world, o);
      legacy += chamfer(l.align.world, o);
    }
    expect(measured).toBeLessThan(legacy);
  });

  it('fallbacks: generator failure -> hull (with depth) -> box; unsafe classes and missing depth go to the box', async () => {
    const objs = loadBench({ depth: true });
    const failing = async () => null;
    const chair = byCls(objs, 'chair');
    const r = await runGenChain({ category: 'chair', box: chair.box, views: chair.views }, failing, DEFAULTS, CELLS);
    expect(r).toMatchObject({ kind: 'hull', reason: 'GENERATOR_FAILED', calls: 4, measuredSource: 'hull+depth' });
    if (r.kind === 'hull') expect(chamfer(r.hull.points, chair)).toBeLessThan(0.06);
    const throwing = async () => { throw new Error('fal 422'); };
    expect((await runGenChain({ category: 'chair', box: chair.box, views: chair.views }, throwing, DEFAULTS, CELLS)).kind).toBe('hull');
    const lamp = byCls(objs, 'lamp');
    expect(await runGenChain({ category: 'lamp', box: lamp.box, views: lamp.views }, failing, DEFAULTS, CELLS)).toMatchObject({ kind: 'box', hullRejected: 'HULL_UNSAFE_CATEGORY' });
    const noDepth = byCls(loadBench(), 'chair');
    expect(await runGenChain({ category: 'chair', box: noDepth.box, views: noDepth.views }, failing, DEFAULTS, CELLS)).toMatchObject({ kind: 'box', hullRejected: 'HULL_NEEDS_DEPTH', calls: 1 });
    expect((await runGenChain({ category: 'chair', box: noDepth.box, views: noDepth.views }, failing, { ...DEFAULTS, hullFallback: 'always' }, CELLS)).kind).toBe('hull');
    expect(await runGenChain({ category: 'chair', box: chair.box, views: chair.views }, failing, LEGACY_CHAIN, CELLS)).toMatchObject({ kind: 'box', reason: 'GENERATOR_FAILED', calls: 1 });
    expect(await runGenChain({ category: 'chair', box: chair.box, views: [] }, failing, DEFAULTS, CELLS)).toMatchObject({ kind: 'box', reason: 'NO_GEN_VIEW', calls: 0 });
  });

  it('QA: a placed mesh too far from the measured points is rejected (provisional threshold), the chain falls back', async () => {
    const chair = byCls(loadBench({ depth: true }), 'chair');
    const r = await runGenChain({ category: 'chair', box: chair.box, views: chair.views }, recorded(chair, 'correct'), { ...DEFAULTS, qaMaxResidual: 0.001 }, CELLS);
    expect(r).toMatchObject({ kind: 'hull', reason: 'QA_REJECTED' });
    expect(r.attempts.every((a) => a.status === 'qa_rejected')).toBe(true);
    // Legacy has no QA: the same mesh is taken.
    expect((await runGenChain({ category: 'chair', box: chair.box, views: chair.views }, recorded(chair, 'today'), LEGACY_CHAIN, CELLS)).kind).toBe('generated');
  });

  it('views without masks: no measured points, so the measured mode places with the legacy rule and says so', async () => {
    const o = byCls(loadBench(), 'chair');
    const bare = o.views.map(({ mask: _m, ...v }) => v);
    const r = await runGenChain({ category: 'chair', box: o.box, views: bare }, recorded(o, 'today'), { ...DEFAULTS, views: 4 }, CELLS);
    // Nothing to choose by: one paid call even when 4 are configured.
    expect(r).toMatchObject({ kind: 'generated', alignFallback: true, measuredSource: null, calls: 1 });
    // The azimuth comes from the pose in the saved box frame (M9 bug 1), not from the metadata.
    if (r.kind === 'generated') expect(r.align).toMatchObject({ mode: 'legacy', azimuth: { source: 'pose' } });
    const rollback = await runGenChain({ category: 'chair', box: o.box, views: bare }, recorded(o, 'today'), LEGACY_CHAIN, CELLS);
    if (rollback.kind === 'generated') expect(rollback.align.azimuth!.source).toBe('meta');
  });
});
