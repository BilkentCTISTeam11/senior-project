import type { LayoutInput } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { chooseWarning, warningPoint, type CalibrationRow } from '../../../test/live/eval/capacity-calibrate';
import { cellPairKey, simulateCompact, type Footprints } from '../../../test/live/eval/compact-sim';
import { behaviourEnv } from '../../../test/live/eval/config-hash';
import type { LayoutCaptureFile } from '../../../test/live/eval/layout-capture';
import { candidateFootprints } from '../../../test/live/eval/run-cell';

/** AI-07 E10e-c (spec 4.6.4): the eval-only tooling of compact-first A3. */

const offer = (id: string, w: number, d: number, price: number) => ({ id, dimsM: [w, d, 0.8] as [number, number, number], price });

describe('AI-07 E10e-c candidateFootprints', () => {
  it('counts, median and minimum footprint per slot, and the offered ids in order', () => {
    const f = candidateFootprints({
      tight: true, applied: true, usableFloorM2: 10, floorItems: 4, plannedFloorItems: 6,
      slots: [{ slotId: 's1', category: 'kanepe', offered: [offer('a', 2, 1, 10), offer('b', 1, 1, 20), offer('c', 1.5, 1, 30)].map((o) => ({ ...o, anchorType: 'FLOOR' as const, allowedAnchors: ['FLOOR' as const] })) }],
    });
    expect(f.slots[0]).toMatchObject({ count: 3, medianM2: 1.5, minM2: 1 });
    expect(f.slots[0]!.offered.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(candidateFootprints({ tight: false, applied: true, usableFloorM2: 30, floorItems: 12, plannedFloorItems: 4, slots: [] }).slots).toEqual([]);
  });
});

describe('AI-07 E10e-c simulateCompact (same-rank substitution)', () => {
  const capture = {
    briefId: 'b1', templateKey: 'studio', repeat: 1,
    proposal: { requestSlots: { r1: { slotId: 's1', category: 'kanepe' }, r2: { slotId: 's2', category: 'hali' }, r3: { slotId: 's1', category: 'kanepe' } } },
  } as unknown as LayoutCaptureFile;
  const dims = (id: string, w: number, d: number) => ({ productId: id, width: w, depth: d, height: 0.8, anchorType: 'FLOOR' as const, categorySlug: 'kanepe' });
  const input = {
    requests: [{ itemId: 'r1', productId: 'big', anchor: 'FLOOR' }, { itemId: 'r2', productId: 'rug', anchor: 'FLOOR' }, { itemId: 'r3', productId: 'gone', anchor: 'FLOOR' }],
    products: new Map([['big', dims('big', 2, 1)], ['rug', dims('rug', 2, 2)], ['gone', dims('gone', 2, 1)]]),
  } as unknown as LayoutInput;
  const fp = (tight: boolean, applied: boolean, offered: ReturnType<typeof offer>[]): Footprints => ({
    tight, applied, usableFloorM2: 10, floorItems: 4, plannedFloorItems: 6, slots: [{ slotId: 's1', category: 'kanepe', count: offered.length, medianM2: null, minM2: null, offered }],
  });
  const key = cellPairKey(capture);
  const off = fp(true, false, [offer('big', 2, 1, 100), offer('mid', 1.6, 1, 150)]);
  const on = fp(true, true, [offer('small', 1.2, 1, 180), offer('big', 2, 1, 100)]);

  it('replaces the chosen product by the one at the same rank of the on list; unknown products and other slots stay', () => {
    const sim = simulateCompact(capture, input, { off: new Map([[key, off]]), on: new Map([[key, on]]) });
    expect(sim).toMatchObject({ tight: true, eligible: 2, unranked: 1, beforeM2: 4, afterM2: 3.2 });
    expect(sim.substitutions).toEqual([{ itemId: 'r1', category: 'kanepe', rank: 0, from: 'big', to: 'small', fromM2: 2, toM2: 1.2, fromPrice: 100, toPrice: 180 }]);
    expect(sim.input.requests.map((r) => r.productId)).toEqual(['small', 'rug', 'gone']);
    expect(sim.input.products.get('small')).toMatchObject({ width: 1.2, depth: 1, anchorType: 'FLOOR', categorySlug: 'kanepe' });
    expect(input.requests[0]!.productId).toBe('big'); // not mutated
  });

  it('a shorter on list takes its last product; a room that is not tight, or an off-arm run, changes nothing', () => {
    const offLong = fp(true, false, [offer('x', 1, 1, 1), offer('big', 2, 1, 100)]);
    const onShort = fp(true, true, [offer('small', 1.2, 1, 180)]);
    expect(simulateCompact(capture, input, { off: new Map([[key, offLong]]), on: new Map([[key, onShort]]) }).substitutions[0]).toMatchObject({ rank: 1, to: 'small' });
    expect(simulateCompact(capture, input, { off: new Map([[key, off]]), on: new Map([[key, fp(false, true, on.slots[0]!.offered)]]) }).input).toBe(input);
    expect(simulateCompact(capture, input, { off: new Map([[key, off]]), on: new Map([[key, fp(true, false, on.slots[0]!.offered)]]) }).input).toBe(input);
    expect(simulateCompact(capture, input, { off: new Map(), on: new Map() }).input).toBe(input);
  });
});

describe('AI-07 E10e-c warning re-fit and config', () => {
  let n = 0;
  const row = (set: 'core' | 'hard', usable: number, requested: number, planned: number, proxy = false, corpus: 'e9e' | 'e9c0' = 'e9c0'): CalibrationRow => ({
    corpus, runId: 'r', cellKey: `k${n++}`, briefId: 'b', templateKey: `t${n % 3}`, repeat: 1, set, usableFloorM2: usable, band: '8-12', planned, proxy, requested,
  });

  it('warningPoint scores "requested > N" against the judge and the proxy; chooseWarning keeps core firing <= 15%', () => {
    const hard = [row('hard', 10, 6, 6, true), row('hard', 10, 2, 2), row('hard', 20, 3, 3)];
    const core = Array.from({ length: 20 }, (_, i) => row('core', 20, i < 2 ? 9 : 3, 3));
    const judged = [{ cellKey: hard[0]!.cellKey, cramped: true }, { cellKey: hard[1]!.cellKey, cramped: false }, { cellKey: hard[2]!.cellKey, cramped: false }];
    const p = warningPoint([...hard, ...core], judged, 2.5); // N = 4 at 10 m², 8 at 20 m²
    expect(p.judge).toMatchObject({ tp: 1, fp: 0, fn: 0, tn: 2, balancedAccuracy: 1 });
    expect(p.share.core).toBeCloseTo(0.1);
    expect(p.tightCore12).toBe(0);
    const loose = warningPoint([...hard, ...core], judged, 1);
    expect(chooseWarning([loose, p])).toMatchObject({ point: { a: 2.5 }, tightFloorM2: 12 });
    const over = Array.from({ length: 10 }, () => row('core', 20, 9, 9));
    expect(chooseWarning([warningPoint([...hard, ...over], judged, 2.5)]).point).toBeNull();
  });

  it('AI_EVAL_COMPACT enters the behaviour env only when set, so earlier config hashes stay', () => {
    expect(behaviourEnv({})).toEqual({ AI_EVAL_MODE: '', AI_EVAL_REUSE_BRIEF: '', AI_MODEL: '' });
    expect(behaviourEnv({ AI_EVAL_COMPACT: 'off' })).toMatchObject({ AI_EVAL_COMPACT: 'off' });
  });
});
